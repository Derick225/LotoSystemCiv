import { AlgoWeights, DrawResult } from '../../types';
import { AlgoKey } from '../../shared/prediction.types';
import { packHistory } from '../workers/zeroCopy';
import { get, set } from 'idb-keyval';
import { logger } from '../../utils/logger';
import { normalizeDrawName } from '../../constants';
import {
  normalizeWeights,
  evaluateAlgoEmpiricalProof,
  computeEmpiricalBayesProofCredibility,
} from './weightsManager';

export const applyMetaLearning = async (
  weights: AlgoWeights,
  history: DrawResult[],
  drawName?: string
): Promise<AlgoWeights> => {
  const dynamicWeights = { ...weights };
  try {
    const { getLocalForensicReports } = await import('../postPredictionAnalysisService');
    let forensicReports = (await getLocalForensicReports()) || [];
    if (drawName) {
      const targetNorm = normalizeDrawName(drawName);
      forensicReports = forensicReports.filter((r) => normalizeDrawName(r.drawName) === targetNorm);
    }

    const entropyWindow =
      forensicReports.length > 0
        ? Math.abs(
            forensicReports.reduce((acc, r) => acc + (r.shannon_entropy || 0), 0) /
              forensicReports.length
          )
        : 1;
    const windowSize = Math.max(
      5,
      Math.floor(Math.sqrt(forensicReports.length) * (1.0 + entropyWindow / Math.log2(90)))
    );
    const recentReports = forensicReports.slice(0, windowSize);

    if (recentReports.length > 0) {
      const dynamicHalfLife = Math.max(1, Math.floor(windowSize / 2));
      const algosList = Object.keys(dynamicWeights) as AlgoKey[];
      const numAlgos = algosList.length || 1;

      const kalmanStates: Record<AlgoKey, { x: number; P: number }> = {} as any;
      algosList.forEach((algo) => {
        kalmanStates[algo] = { x: 1.0, P: 1.0 };
      });

      const predictionsMap = new Map<string, any>();
      try {
        const feedbackIndexStr = await get('feedback_index_map');
        if (feedbackIndexStr) {
          const indexObj =
            typeof feedbackIndexStr === 'string' ? JSON.parse(feedbackIndexStr) : feedbackIndexStr;
          Object.keys(indexObj).forEach((id) => {
            predictionsMap.set(id, indexObj[id]);
          });
        } else {
          const { keys: idbKeys } = await import('idb-keyval');
          const allKeys = await idbKeys();
          const histKeys = allKeys.filter((k) => typeof k === 'string' && k.startsWith('pred_'));
          const newIndexObj: Record<string, any> = {};
          for (const k of histKeys) {
            const itemStr = await get(k as string);
            if (itemStr) {
              try {
                const item = typeof itemStr === 'string' ? JSON.parse(itemStr) : itemStr;
                if (item && item.id) {
                  predictionsMap.set(item.id, item);
                  if (item.feedback) {
                    newIndexObj[item.id] = { id: item.id, feedback: item.feedback };
                  }
                }
              } catch (parseErr) {
                logger.warn(
                  { key: k, error: parseErr instanceof Error ? parseErr.message : String(parseErr) },
                  '[WeightsManager] Erreur parsing item prediction'
                );
              }
            }
          }
          if (Object.keys(newIndexObj).length > 0) {
            await set('feedback_index_map', JSON.stringify(newIndexObj));
          }
        }
      } catch (indexErr) {
        logger.warn(
          { error: indexErr instanceof Error ? indexErr.message : String(indexErr) },
          '[WeightsManager] Erreur reconstruction index feedback'
        );
      }

      const chronologicalReports = [...recentReports].reverse();

      chronologicalReports.forEach((report, index) => {
        if (report.isBlackSwan) return;

        const originalIndexInRecent = recentReports.length - 1 - index;
        const timeDecay = Math.pow(0.5, originalIndexInRecent / dynamicHalfLife);
        const brierNormalized = Math.max(0, Math.min(1.0, report.brier_score || 0.5));
        const ufiPenalty =
          report.unifiedIntegrityIndex !== undefined
            ? Math.max(0, (100 - report.unifiedIntegrityIndex) / 100)
            : 0;
        const baseR = Math.max(
          1.0 / (2.0 * numAlgos),
          brierNormalized + ufiPenalty * (1.0 / Math.sqrt(numAlgos))
        );
        const finalR = baseR / (timeDecay + Number.EPSILON);
        const Q = 1.0 / (numAlgos * numAlgos) / Math.sqrt(recentReports.length + 1);

        algosList.forEach((algo) => {
          const state = kalmanStates[algo];
          const P_pred = state.P + Q;
          let z_t = 1.0;

          if (report.proposedAdjustments && report.proposedAdjustments.length > 0) {
            const adj = report.proposedAdjustments.find((a) => a.algo === algo);
            if (adj) {
              const shockFactor =
                1.0 + (1.0 / numAlgos) * (1.0 - Math.exp(-Math.abs(adj.proposedWeightChange)));
              z_t += adj.proposedWeightChange * shockFactor;
            }
          }

          if (report.counterfactuals && report.counterfactuals.length > 0) {
            report.counterfactuals.forEach((cf) => {
              if (cf.action === 'OPTIMAL_DNA' && cf.optimalWeightsDistribution) {
                const optW = cf.optimalWeightsDistribution[algo];
                if (typeof optW === 'number' && weights[algo] > 0) {
                  const multiplier = optW / weights[algo];
                  z_t += (multiplier - 1.0) * (1.0 / 2.0);
                }
              } else if (cf.action === 'SYNERGY' && cf.algo) {
                const parts = cf.algo.split('+').map((a) => a.trim() as AlgoKey);
                if (parts.includes(algo)) {
                  z_t += (cf.rankImprovement || 0) / Math.max(1.0, recentReports.length);
                }
              } else if (cf.algo === algo) {
                const modifier = cf.action === 'BOOST' || cf.action === 'ISOLATE' ? 1.0 : -1.0;
                z_t += modifier * ((cf.rankImprovement || 0) / Math.max(1.0, recentReports.length));
              }
            });
          }

          if (report.kl_divergence && report.kl_divergence > 0) {
            const maxKL = Math.log(90.0);
            const klImpact = 1.0 - Math.exp(-(report.kl_divergence / maxKL));
            const normalizedImpact = klImpact / numAlgos;
            if (algo === AlgoKey.FREQUENCY) z_t -= normalizedImpact;
            if (algo === AlgoKey.GAPS) z_t += normalizedImpact;
            if (algo === AlgoKey.AFFINITY) z_t += normalizedImpact;
          }

          if (report.shannon_entropy && report.shannon_entropy > 0 && algo === AlgoKey.MARKOV) {
            const maxEntropy = Math.log2(90.0);
            const entropyImpact = 1.0 - Math.exp(-(report.shannon_entropy / maxEntropy));
            z_t += entropyImpact / numAlgos;
          }

          if (report.predictionId) {
            const pred = predictionsMap.get(report.predictionId);
            if (pred && pred.feedback && pred.feedback.userRating) {
              const rating = pred.feedback.userRating;
              const adj = report.proposedAdjustments?.find((a) => a.algo === algo);
              const changeMagnitude = adj
                ? Math.abs(adj.proposedWeightChange)
                : 1.0 / numAlgos;

              if (rating === 'Visionnaire') {
                const isContrib = adj && adj.proposedWeightChange > 0;
                z_t += changeMagnitude * (isContrib ? 1.0 : 1.0 / 2.0);
              } else if (rating === 'Incohérente') {
                const isOffender = adj && adj.proposedWeightChange < 0;
                z_t -= changeMagnitude * (isOffender ? 1.0 : 1.0 / 2.0);
              }
            }
          }

          const scale = Math.log(90.0);
          z_t = scale * Math.tanh(Math.max(Number.EPSILON, z_t) / scale);

          const rawK = P_pred / (P_pred + finalR);
          const innovation = z_t - state.x;
          const gamma = Math.max(Number.EPSILON, P_pred);
          const resilienceFactor = 1.0 / (1.0 + Math.pow(innovation / gamma, 2));
          const K = rawK * resilienceFactor;

          state.x = state.x + K * innovation;
          state.P = (1.0 - K) * P_pred;
        });
      });

      const proofMap = evaluateAlgoEmpiricalProof(drawName || 'default', history);
      const minDampFloor = 1.0 / Math.sqrt(Math.max(2, numAlgos));
      algosList.forEach((algo) => {
        const proof = proofMap[algo];
        const cred = computeEmpiricalBayesProofCredibility(proof);
        const z = proof
          ? Number.isFinite(proof.rankZScore)
            ? (proof.rankZScore as number)
            : proof.proofScore
          : 0;
        let factor = kalmanStates[algo].x;

        if (factor > 1.0) {
          factor = 1.0 + (factor - 1.0) * cred;
        }
        if (z < 0) {
          const dampener = Math.max(minDampFloor, 1.0 / (1.0 + Math.exp(-2.0 * z)));
          factor *= dampener + cred * (1.0 - dampener);
        }

        dynamicWeights[algo] *= factor;
      });

      return normalizeWeights(dynamicWeights);
    }
  } catch (e) {
    logger.warn({ err: e }, 'Erreur Meta-Learning, fallback vers les poids normalisés.');
  }

  if (history.length < 20) return normalizeWeights(dynamicWeights);

  return new Promise((resolve) => {
    try {
      const worker = new Worker(
        new URL('../workers/metaLearning.worker.ts?worker', import.meta.url),
        { type: 'module' }
      );
      const timeoutMs = 15000;
      const timer = setTimeout(() => {
        logger.warn(`Meta-Learning Worker Timeout (${timeoutMs}ms), falling back`);
        worker.terminate();
        resolve(normalizeWeights(dynamicWeights));
      }, timeoutMs);

      worker.onmessage = (event) => {
        clearTimeout(timer);
        const { type, bestConfig, error } = event.data;
        if (type === 'SUCCESS' && bestConfig) resolve(bestConfig);
        else {
          logger.warn({ err: error }, 'Worker error during meta-learning fallback');
          resolve(normalizeWeights(dynamicWeights));
        }
        worker.terminate();
      };
      worker.onerror = (e) => {
        clearTimeout(timer);
        logger.warn({ err: e.message }, 'Worker execution error');
        resolve(normalizeWeights(dynamicWeights));
        worker.terminate();
      };

      const historyLite = history.map((h) => ({
        gagnants: h.gagnants,
        machine: h.machine || [],
        date: h.date || '',
      }));

      const packed = packHistory(historyLite);
      const transferList: Transferable[] = [];
      if (
        packed.historyBuffer &&
        (typeof SharedArrayBuffer === 'undefined' ||
          !(packed.historyBuffer instanceof SharedArrayBuffer))
      ) {
        transferList.push(packed.historyBuffer);
      }
      worker.postMessage(
        {
          dynamicWeights,
          historyBuffer: packed.historyBuffer,
          drawCount: packed.drawCount,
          winningCount: packed.winningCount,
          totalCols: packed.totalCols,
        },
        transferList
      );
    } catch (err) {
      logger.warn({ err }, 'Failed to spawn meta-learning worker');
      resolve(normalizeWeights(dynamicWeights));
    }
  });
};

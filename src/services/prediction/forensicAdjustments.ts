import { DrawResult, ForensicReport } from "../../types";
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from "../../shared/prediction.types";
import { logger } from "../../utils/logger";
import { getLocalForensicReports } from "../postPredictionAnalysisService";
import { detectGameRegime } from "../mathService";
import { ScoredNumber } from "./scoringEngine";
import { getMedian, getStdDev } from "./microSgd";
import { parseStrictTimestampMs } from "../../utils/dateUtils";
import { normalizeDrawName } from "../../config/networks";
import { drawHasMachineNumbers } from "../../constants";
import type { PredictionRuntimeContext } from "./predictionOrchestratorCore";

/**
 * Application des ajustements forensiques / Scénario D
 */
export const applyForensicAdjustments = async (
  drawName: string,
  history: DrawResult[],
  gameRegimeInfo: { regime: string; hurst: number; entropy: number; volatility: number; weylDiscrepancy: number; chaosDimension: number; },
  _skipTraining: boolean,
  isForensicOptimized: boolean,
  preloadedForensicReports: ForensicReport[] | undefined,
  algoBreakdowns: Record<number, Record<string, number>>,
  _stdDevScore: number,
  _medianScore: number,
): Promise<{
  recentReports: ForensicReport[];
  proximityScores: Record<number, number>;
  missedScores: Record<number, number>;
  driftScores: Record<number, number>;
  dynamicWeightModifiers: Record<number, Partial<Record<string, number>>>;
  oracleDriftMap: Record<string, number>;
}> => {
  const proximityScores: Record<number, number> = {};
  const missedScores: Record<number, number> = {};
  const driftScores: Record<number, number> = {};
  const dynamicWeightModifiers: Record<number, Partial<Record<string, number>>> = {};
  const oracleDriftMap: Record<string, number> = {};

  // Si l'optimisation Forensic est désactivée, neutralisation absolue immédiate
  if (!isForensicOptimized) {
    return {
      recentReports: [],
      proximityScores,
      missedScores,
      driftScores,
      dynamicWeightModifiers,
      oracleDriftMap,
    };
  }

  let reports = preloadedForensicReports;
  if (!reports) {
    try {
      reports = await getLocalForensicReports();
    } catch (e) {
      logger.warn(e, "[forensicAdjustments] Échec du chargement des rapports forensiques locaux.");
    }
  }

  // Garde anti-fuite (causalité) fail-closed (B.1) :
  // Si l'historique n'a aucune date valide ou si la date du rapport est invalide/manquante,
  // le rapport est rejeté afin d'éviter toute fuite future en cas de champ inparsable.
  const validHistoryTimestamps = (history || [])
    .map(d => parseStrictTimestampMs(d.date))
    .filter((ts): ts is number => ts !== null);
  const causalCutoff = validHistoryTimestamps.length > 0
    ? Math.max(...validHistoryTimestamps)
    : 0;

  const canonicalDrawName = normalizeDrawName(drawName);
  const recentReports = causalCutoff > 0
    ? (reports || []).filter(r => {
        if (!r || normalizeDrawName(r.drawName) !== canonicalDrawName) return false;
        const repTs = parseStrictTimestampMs(r.date);
        return repTs !== null && repTs <= causalCutoff;
      })
    : [];

  if (recentReports.length === 0) {
    logger.debug("[forensicAdjustments] Scénario D : Rapport forensique indisponible pour ce tirage. Ajustements neutralisés.");
    return {
      recentReports: [],
      proximityScores,
      missedScores,
      driftScores,
      dynamicWeightModifiers,
      oracleDriftMap,
    };
  }

  const hasMachine = drawHasMachineNumbers(drawName, history);
  const isEligibleAlgo = (algo: string): algo is AlgoKey => {
    const key = algo as AlgoKey;
    if (RETIRED_ALGO_WEIGHT_KEYS.has(key)) return false;
    if (key === AlgoKey.MACHINE_TRANSFER && !hasMachine) return false;
    return true;
  };

  const getReportTimeMs = (r: ForensicReport): number => {
    const dateMs = parseStrictTimestampMs(r.date);
    if (dateMs !== null) return dateMs;
    const tsMs = r.timestamp ? new Date(r.timestamp).getTime() : NaN;
    return Number.isFinite(tsMs) ? tsMs : 0;
  };

  const sortedReports = [...recentReports].sort((a, b) => {
    const diff = getReportTimeMs(b) - getReportTimeMs(a);
    if (diff !== 0) return diff;
    const tA = a.timestamp ? new Date(a.timestamp).getTime() : 0;
    const tB = b.timestamp ? new Date(b.timestamp).getTime() : 0;
    return (Number.isFinite(tB) ? tB : 0) - (Number.isFinite(tA) ? tA : 0);
  }).slice(0, 5);

  const entropy = gameRegimeInfo?.entropy || 0.5;
  const volatility = (gameRegimeInfo?.volatility || 50.0) / 100.0;
  const prudenceFactor = Math.exp(-(entropy + volatility));

  // Age decay half-life derived from the number of reports used:
  // lambda = log(2) / numReports ensures the oldest report has weight ~0.5 of the newest
  const numReports = sortedReports.length || 1;
  const decayLambda = Math.log(2) / numReports;

  sortedReports.forEach((report, index) => {
    const ageDecay = Math.exp(-decayLambda * index) * prudenceFactor;

    if (report.missedOpportunities) {
      report.missedOpportunities.forEach(opp => {
        const num = opp.number;
        if (num >= 1 && num <= 90) {
          const w = opp.continuousWeight !== undefined ? opp.continuousWeight : 0.5;
          missedScores[num] = (missedScores[num] || 0) + w * ageDecay;
          
          if (opp.bestAlgo && isEligibleAlgo(opp.bestAlgo)) {
            const algoKey = opp.bestAlgo;
            if (!dynamicWeightModifiers[num]) dynamicWeightModifiers[num] = {};
            const numAlgos = Object.keys(AlgoKey).length || 1;
            dynamicWeightModifiers[num][algoKey] = (dynamicWeightModifiers[num][algoKey] || 0) + (1.0 / numAlgos) * ageDecay;
          }
        }
      });
    }

    if (report.nearMisses) {
      report.nearMisses.forEach(miss => {
        const actual = miss.actual;
        if (actual >= 1 && actual <= 90) {
          // Variance continue de l'erreur spatio-topologique dérivée de la distance observée
          const sigma = Math.max(1.0, miss.distance);
          const twoSigmaSq = 2.0 * sigma * sigma;
          const numAlgos = Object.keys(AlgoKey).length || 1;

          // Diffusion d'une onde Gaussienne continue sur le tore cyclique Z/90Z
          for (let n = 1; n <= 90; n++) {
            const rawDiff = Math.abs(n - actual);
            const cyclicDist = Math.min(rawDiff, 90 - rawDiff);
            const gaussianKernel = Math.exp(-(cyclicDist * cyclicDist) / twoSigmaSq);

            // Seuil d'évanescence machine (1e-4) pour éliminer les résidus négligeables sans discontinuité perçue
            if (gaussianKernel > 1e-4) {
              const continuousBoost = gaussianKernel * ageDecay;
              proximityScores[n] = (proximityScores[n] || 0) + continuousBoost;

              // Si un algorithme précis est identifié à l'origine du quasi-succès (near-miss),
              // modulation continue de ses poids sur les zones d'onde de résonance
              if (miss.algo && isEligibleAlgo(miss.algo)) {
                const algoKey = miss.algo;
                if (!dynamicWeightModifiers[n]) dynamicWeightModifiers[n] = {};
                dynamicWeightModifiers[n][algoKey] =
                  (dynamicWeightModifiers[n][algoKey] || 0) + (continuousBoost / numAlgos);
              }
            }
          }
        }
      });
    }

    if (report.algorithmicDrift) {
      report.algorithmicDrift.forEach(drift => {
        if (!drift.algo || !isEligibleAlgo(drift.algo)) return;
        const algo = drift.algo;
        const rawScore = Number.isFinite(drift.driftScore) ? Math.max(0, drift.driftScore) : 0;
        if (rawScore === 0) return;
        // Normalisation continue de l'échelle [0..100] d'autopsyEngine vers [0, 1)
        // afin d'éviter l'explosion exponentielle dans scoringEngine (exp(weightModifier)).
        const score = Math.tanh(rawScore / 100.0);
        const factor = drift.direction === 'underestimating' ? 1.0 : -1.0;

        oracleDriftMap[algo] = (oracleDriftMap[algo] || 0) + factor * score * ageDecay;

        const breakdownNums = Object.keys(algoBreakdowns).map(Number);
        if (breakdownNums.length > 0) {
          for (const num of breakdownNums) {
            const breakdownVal = algoBreakdowns[num]?.[algo] || 0;
            if (breakdownVal > 0) {
              driftScores[num] = (driftScores[num] || 0) + factor * score * (breakdownVal / 100.0) * ageDecay;
            }
            if (!dynamicWeightModifiers[num]) dynamicWeightModifiers[num] = {};
            const numAlgos2 = Object.keys(AlgoKey).length || 1;
            dynamicWeightModifiers[num][algo] = (dynamicWeightModifiers[num][algo] || 0) + factor * score * (1.0 / numAlgos2) * ageDecay;
          }
        }
      });
    }
  });

  return {
    recentReports: sortedReports,
    proximityScores,
    missedScores,
    driftScores,
    dynamicWeightModifiers,
    oracleDriftMap,
  };
};

export const hasNonZeroScoreMap = (map?: Record<number, number>): boolean => {
  if (!map) return false;
  for (const key in map) {
    const val = map[key];
    if (typeof val === "number" && Number.isFinite(val) && val !== 0) {
      return true;
    }
  }
  return false;
};

export const hasNonZeroDynamicModifiers = (
  mods?: Record<number, Partial<Record<string, number>>>
): boolean => {
  if (!mods) return false;
  for (const numKey in mods) {
    const perAlgo = mods[numKey];
    if (!perAlgo) continue;
    for (const algoKey in perAlgo) {
      const val = perAlgo[algoKey];
      if (typeof val === "number" && Number.isFinite(val) && val !== 0) {
        return true;
      }
    }
  }
  return false;
};

export const hasNonZeroForensicAdjustments = (forensicAdjustments: {
  proximityScores?: Record<number, number>;
  missedScores?: Record<number, number>;
  driftScores?: Record<number, number>;
  dynamicWeightModifiers?: Record<number, Partial<Record<string, number>>>;
}): boolean =>
  hasNonZeroScoreMap(forensicAdjustments.proximityScores) ||
  hasNonZeroScoreMap(forensicAdjustments.missedScores) ||
  hasNonZeroScoreMap(forensicAdjustments.driftScores) ||
  hasNonZeroDynamicModifiers(forensicAdjustments.dynamicWeightModifiers);

export const resolveForensicAdjustments = async (
  context: PredictionRuntimeContext,
  baseScores: ScoredNumber[]
): Promise<{
  recentReports: ForensicReport[];
  proximityScores: Record<number, number>;
  missedScores: Record<number, number>;
  driftScores: Record<number, number>;
  dynamicWeightModifiers: Record<number, Partial<Record<string, number>>>;
  oracleDriftMap: Record<string, number>;
}> => {
  // Fast-path neutre : évite le calcul de médiane, écart-type et detectGameRegime quand l'optimisation forensique est inactive
  if (!context.isForensicOptimized) {
    return {
      recentReports: [],
      proximityScores: {},
      missedScores: {},
      driftScores: {},
      dynamicWeightModifiers: {},
      oracleDriftMap: {},
    };
  }

  const algoBreakdowns: Record<number, Record<string, number>> = {};
  baseScores.forEach(curr => {
    algoBreakdowns[curr.num] = curr.breakdown;
  });

  const allScores = baseScores.map(s => s.score);
  const medianScore = getMedian(allScores);
  const stdDevScore = getStdDev(allScores, medianScore);

  const gameRegimeInfo = detectGameRegime(context.history);

  return await applyForensicAdjustments(
    context.drawName,
    context.history,
    gameRegimeInfo,
    context.skipTraining,
    context.isForensicOptimized,
    context.preloadedForensicReports,
    algoBreakdowns,
    stdDevScore,
    medianScore
  );
};

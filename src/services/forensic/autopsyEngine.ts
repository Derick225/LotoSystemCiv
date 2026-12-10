import type {
  ForensicReport,
  ForensicEvidence,
  ScoreBreakdown,
  CounterfactualResult,
  SpectralDeviation,
  AlgoWeights,
  DrawResult,
  ForensicActionableAdjustment,
  ForensicFailureMode,
  SeverityLevel,
  ForensicConfidence,
} from "../../types";
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from "../../shared/prediction.types";
import { drawHasMachineNumbers } from "../../config/networks";
import { toCanonicalIsoDate } from "../drawScheduleExceptionService";
import { getAlgoWeights } from "../prediction/predictionFacade";
import { normalizeWeights, getDefaultWeights } from "../prediction/weightsManager";
import {
  isSyntheticBreakdownKey,
  verifyFrozenBallGeneSnapshotHash,
  type FrozenBallGeneSnapshot,
} from "../prediction/snapshotFreezeService";
import { analyzeAll90BallsGeneAttribution } from "./geneAttributionAnalyzer";
import {
  DOMAIN_SIZE,
  DRAW_PICK_SIZE,
  projectScoresToCoherentMarginals,
} from "../../../supabase/functions/_shared/forensic-learning-engine.ts";
import { fetchResults } from "../lotteryService";
import { generateAutopsyAnalysis } from "../geminiService";
import { analyzeForManipulation } from "../forensicAuditService";
import { parseDateSafely } from "../../utils/dateUtils";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import { getDeterministicUUID } from "../../utils/mathUtils";
import { runCounterfactualSimulation } from "./counterfactualEngine";

export interface ForensicAnalysisOptions {
  frozenWeights?: Record<string, number>;
  frozenSnapshot?: FrozenBallGeneSnapshot | null;
  drawResultVersion?: number;
  candidateNumbers?: number[];
}

/**
 * Calcule la probabilité binomiale cumulée P(X >= k) pour X ~ B(n, p)
 * Utilisé pour déterminer la signification statistique de l'accord des algorithmes.
 */
const binomialPValue = (n: number, p: number, k: number): number => {
  if (k <= 0) return 1.0;
  if (k > n) return 0.0;

  const nCr = (nVal: number, rVal: number): number => {
    if (rVal < 0 || rVal > nVal) return 0;
    if (rVal === 0 || rVal === nVal) return 1;
    let r = rVal;
    if (r > nVal / 2) r = nVal - r;
    let res = 1;
    for (let i = 1; i <= r; i++) {
      res = (res * (nVal - r + i)) / i;
    }
    return res;
  };

  let sum = 0;
  for (let j = k; j <= n; j++) {
    sum += nCr(n, j) * Math.pow(p, j) * Math.pow(1 - p, n - j);
  }
  return Math.min(1.0, Math.max(0.0, sum));
};

// ============================================================================
// MOTEUR D'AUTOPSIE MATHÉMATIQUE (ZÉRO NOMBRE MAGIQUE, ZÉRO FUITE TEMPORELLE)
// ============================================================================

export const runForensicAutopsy = (
  drawName: string,
  date: string,
  predictedNumbers: number[],
  actualWinningNumbers: number[],
  predictionBreakdown?: Record<number, ScoreBreakdown>,
  predictionId?: string,
  drawResultId?: string,
  skipLLM: boolean = false,
  fullHistory?: DrawResult[],
  options?: ForensicAnalysisOptions
) => performForensicAnalysis(
  drawName,
  date,
  predictedNumbers,
  actualWinningNumbers,
  predictionBreakdown,
  predictionId,
  drawResultId,
  skipLLM,
  fullHistory,
  options
);

export const performForensicAnalysis = async (
  drawName: string,
  date: string,
  predictedNumbers: number[],
  actualWinningNumbers: number[],
  predictionBreakdown?: Record<number, ScoreBreakdown>,
  predictionId?: string,
  drawResultId?: string,
  skipLLM: boolean = false,
  fullHistory?: DrawResult[],
  options?: ForensicAnalysisOptions
): Promise<ForensicReport> => {
  const matches: ForensicEvidence[] = [];
  const actualSet = new Set(actualWinningNumbers);
  const algoImpacts: Record<string, number> = {};
  const leakageFlags = new Set<string>();

  if (!fullHistory) {
    const { data } = await fetchResults(drawName);
    fullHistory = purifyHistoryForDraw(drawName, data);
  }

  const targetIsoDate = toCanonicalIsoDate(date);
  const targetMs = parseDateSafely(date).getTime();

  const resultRef = fullHistory.find(
    (d) =>
      (drawResultId && d.id === drawResultId) ||
      d.date === date ||
      toCanonicalIsoDate(d.date) === targetIsoDate
  );
  const machineNumbers = resultRef?.machine || [];
  const machineSet = new Set(machineNumbers);
  const resolvedDrawResultVersion =
    options?.drawResultVersion ?? resultRef?.version ?? 1;

  // Filtrage temporel strict : exclure le tirage cible ET tout tirage futur (date > targetDate)
  let blockedFutureDrawsCount = 0;
  const priorHistory = fullHistory.filter((h) => {
    if (resultRef && h.id === resultRef.id) return false;
    if (drawResultId && h.id === drawResultId) return false;
    const hIso = toCanonicalIsoDate(h.date);
    if (hIso === targetIsoDate) return false;
    if (Number.isFinite(targetMs)) {
      const hMs = parseDateSafely(h.date).getTime();
      if (Number.isFinite(hMs) && hMs > targetMs) {
        blockedFutureDrawsCount++;
        return false;
      }
    }
    return true;
  });

  if (blockedFutureDrawsCount > 0) {
    leakageFlags.add(`FUTURE_HISTORY_LEAK_BLOCKED:${blockedFutureDrawsCount}`);
  }

  // Récupération de l'instantané pré-tirage figé et des poids exacts figés au moment t-1
  let resolvedSnapshot: FrozenBallGeneSnapshot | null = options?.frozenSnapshot ?? null;
  let storedPredictionWeights: Record<string, number> | undefined = options?.frozenWeights;
  let storedCandidateNumbers: number[] = options?.candidateNumbers || [];
  let antiConsensusActive = false;
  let challengedTargets: number[] = [];

  if (predictionId) {
    try {
      const { getPredictionHistoryAsync, getPredictionSnapshotById } =
        await import("../predictionHistoryService");
      if (!resolvedSnapshot) {
        resolvedSnapshot = await getPredictionSnapshotById(predictionId);
      }
      const historyItems = await getPredictionHistoryAsync(drawName);
      const matched = historyItems.find((item) => item.id === predictionId);
      if (matched?.prediction) {
        antiConsensusActive = matched.prediction.adversarialApplied || false;
        challengedTargets = matched.prediction.challengedNumbers || [];
        if (storedCandidateNumbers.length === 0 && Array.isArray(matched.prediction.candidates)) {
          storedCandidateNumbers = matched.prediction.candidates;
        }
        if (!storedPredictionWeights && matched.prediction.walkForwardCalibration?.channelWeights) {
          storedPredictionWeights = matched.prediction.walkForwardCalibration.channelWeights;
        }
      }
    } catch (e) {
      console.warn("Failed to retrieve prediction/snapshot for forensic loop check", e);
    }
  }

  let snapshotHashVerified: boolean | null = null;
  if (resolvedSnapshot?.pre_draw_hash) {
    const hashCheck = await verifyFrozenBallGeneSnapshotHash(resolvedSnapshot);
    snapshotHashVerified = hashCheck.verified;
    if (!hashCheck.verified) {
      leakageFlags.add("PRE_DRAW_HASH_MISMATCH");
    }
  } else if (!resolvedSnapshot) {
    leakageFlags.add("NO_PRE_DRAW_SNAPSHOT_FOUND");
  }

  // Résolution déterministe des poids d'inférence pré-tirage (pas les poids courants post-tirage !)
  const hasMachineHistory = drawHasMachineNumbers(drawName, priorHistory);
  const liveWeights: AlgoWeights = await getAlgoWeights(drawName).catch(() => getDefaultWeights());
  let rawWeightsSource: Record<string, number>;
  if (storedPredictionWeights && Object.keys(storedPredictionWeights).length > 0) {
    rawWeightsSource = storedPredictionWeights;
  } else if (resolvedSnapshot?.decision_dna && Object.keys(resolvedSnapshot.decision_dna).length > 0) {
    rawWeightsSource = resolvedSnapshot.decision_dna;
  } else {
    rawWeightsSource = liveWeights as Record<string, number>;
    leakageFlags.add("NO_FROZEN_WEIGHTS_USING_LIVE");
  }

  const filteredWeightsInput: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawWeightsSource)) {
    if (isSyntheticBreakdownKey(k)) continue;
    if (RETIRED_ALGO_WEIGHT_KEYS.has(k as AlgoKey)) {
      filteredWeightsInput[k] = 0;
      continue;
    }
    if (!hasMachineHistory && k.toLowerCase().includes("machine")) {
      filteredWeightsInput[k] = 0;
      continue;
    }
    filteredWeightsInput[k] = typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
  }
  const baseWeights: AlgoWeights = normalizeWeights(filteredWeightsInput as AlgoWeights);

  // Vérifier si les poids actuels ont dérivé par rapport aux poids pré-tirage figés
  if (!leakageFlags.has("NO_FROZEN_WEIGHTS_USING_LIVE")) {
    const liveNorm = normalizeWeights(liveWeights);
    let maxWeightDiff = 0;
    for (const k of Object.keys(baseWeights)) {
      const diff = Math.abs(
        (baseWeights[k as AlgoKey] ?? 0) - (liveNorm[k as AlgoKey] ?? 0)
      );
      if (diff > maxWeightDiff) maxWeightDiff = diff;
    }
    if (maxWeightDiff > 0.01) {
      leakageFlags.add("PROTECTED_FROM_LIVE_WEIGHT_DRIFT");
    }
  }

  // Reconstituer un breakdown propre (sans clés synthétiques score/total ni machine fantôme)
  const sanitizedBreakdown: Record<number, ScoreBreakdown> | undefined = predictionBreakdown
    ? (() => {
        const clean: Record<number, ScoreBreakdown> = {};
        for (let b = 1; b <= DOMAIN_SIZE; b++) {
          const row = predictionBreakdown[b] as Record<string, number> | undefined;
          if (!row) continue;
          const outRow: Record<string, number> = {};
          for (const [k, val] of Object.entries(row)) {
            if (typeof val !== "number" || !Number.isFinite(val)) continue;
            if (isSyntheticBreakdownKey(k)) {
              leakageFlags.add("SYNTHETIC_KEYS_EXCLUDED");
              continue;
            }
            if (RETIRED_ALGO_WEIGHT_KEYS.has(k as AlgoKey)) continue;
            if (!hasMachineHistory && k.toLowerCase().includes("machine")) continue;
            outRow[k] = val;
          }
          clean[b] = outRow as ScoreBreakdown;
        }
        return clean;
      })()
    : resolvedSnapshot?.ball_gene_matrix && resolvedSnapshot?.gene_keys
      ? (() => {
          const clean: Record<number, ScoreBreakdown> = {};
          const keys = resolvedSnapshot.gene_keys!;
          resolvedSnapshot.ball_gene_matrix!.forEach((row, idx) => {
            const outRow: Record<string, number> = {};
            keys.forEach((k, col) => {
              if (!isSyntheticBreakdownKey(k) && (hasMachineHistory || !k.toLowerCase().includes("machine"))) {
                outRow[k] = Number(((row[col] ?? 0) * 100).toFixed(4));
              }
            });
            clean[idx + 1] = outRow as ScoreBreakdown;
          });
          return clean;
        })()
      : undefined;

  // 1. Unification Forensic & Intégrité (UFI) sur historique strictement antérieur
  const UFI_Data = analyzeForManipulation(actualWinningNumbers, priorHistory);
  const driftTolerance = UFI_Data.idealAlgorithmicDriftTolerance;

  const getReverse = (n: number) => {
    const rev = parseInt(n.toString().split("").reverse().join(""));
    return rev >= 1 && rev <= 90 && rev !== n ? rev : null;
  };

  // 2. Analyse Balistique des Hits et Écarts (Voisin circulaire ±1 sur Z/90Z dédupliqué par gagnant)
  const claimedVoisinWinners = new Set<number>(
    predictedNumbers.filter((p) => actualSet.has(p))
  );
  predictedNumbers.forEach((pred) => {
    if (actualSet.has(pred)) {
      matches.push({
        predicted: pred,
        actual: pred,
        errorType: "Hit",
        delta: "Direct",
      });
    } else {
      let found = false;
      if (!found && machineSet.has(pred)) {
        matches.push({
          predicted: pred,
          actual: pred,
          errorType: "Machine",
          delta: "Shift",
          suggestedCorrection:
            "Fuite Thermique : Le signal était exact mais la vélocité l'a poussé dans la Machine.",
        });
        found = true;
      }
      const minus1 = pred > 1 ? pred - 1 : 90;
      const plus1 = pred < 90 ? pred + 1 : 1;
      if (!found && actualSet.has(minus1) && !claimedVoisinWinners.has(minus1)) {
        claimedVoisinWinners.add(minus1);
        matches.push({
          predicted: pred,
          actual: minus1,
          errorType: "Voisin",
          delta: "-1",
          suggestedCorrection:
            "Ajustement Mineur (diagnostique uniquement) : Adjacence circulaire -1.",
        });
        found = true;
      } else if (!found && actualSet.has(plus1) && !claimedVoisinWinners.has(plus1)) {
        claimedVoisinWinners.add(plus1);
        matches.push({
          predicted: pred,
          actual: plus1,
          errorType: "Voisin",
          delta: "+1",
          suggestedCorrection:
            "Ajustement Mineur (diagnostique uniquement) : Adjacence circulaire +1.",
        });
        found = true;
      }
      if (!found) {
        const mirror = 91 - pred;
        if (actualSet.has(mirror)) {
          matches.push({
            predicted: pred,
            actual: mirror,
            errorType: "Miroir",
            delta: "Inv",
            suggestedCorrection:
              "Symétrie Structurelle (diagnostique uniquement) : Effet miroir détecté.",
          });
          found = true;
        }
      }
      if (!found) {
        const reverse = getReverse(pred);
        if (reverse && actualSet.has(reverse)) {
          matches.push({
            predicted: pred,
            actual: reverse,
            errorType: "Shadow",
            delta: "Flip",
            suggestedCorrection:
              "Anomalie Numérologique (diagnostique uniquement) : Inversion de pattern.",
          });
          found = true;
        }
      }
      if (!found) {
        matches.push({
          predicted: pred,
          actual: null,
          errorType: "None",
          delta: "??",
        });
      }
    }
  });

  // Pré-calcul de la moyenne et de l'écart-type par gène sur les 90 boules (standardisation Z inter-boules sans biais d'échelle)
  const geneDistributionStats: Record<string, { mean: number; std: number; maxRaw: number }> = {};
  if (sanitizedBreakdown) {
    const geneKeySet = new Set<string>();
    for (let b = 1; b <= DOMAIN_SIZE; b++) {
      const row = sanitizedBreakdown[b] as Record<string, number> | undefined;
      if (!row) continue;
      for (const k of Object.keys(row)) geneKeySet.add(k);
    }
    for (const gKey of geneKeySet) {
      const vals: number[] = [];
      let maxRaw = 0;
      for (let b = 1; b <= DOMAIN_SIZE; b++) {
        const v = (sanitizedBreakdown[b] as Record<string, number> | undefined)?.[gKey];
        if (typeof v === "number" && Number.isFinite(v)) {
          vals.push(v);
          if (v > maxRaw) maxRaw = v;
        }
      }
      if (vals.length > 0) {
        const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
        const variance = vals.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / vals.length;
        geneDistributionStats[gKey] = {
          mean,
          std: Math.sqrt(Math.max(0, variance)),
          maxRaw,
        };
      }
    }
  }

  // 3. Identification des occasions manquées (uniquement sur exact hits manqués, standardisé par Z-score inter-boules)
  const missed: {
    number: number;
    reason: string;
    zScore?: number;
    continuousWeight?: number;
    bestAlgo?: string;
  }[] = [];

  if (sanitizedBreakdown) {
    actualWinningNumbers.forEach((win) => {
      const isExactHit = predictedNumbers.includes(win);
      const scores = sanitizedBreakdown[win] as Record<string, number> | undefined;
      if (scores) {
        const standardized = Object.entries(scores)
          .filter(([, v]) => typeof v === "number" && Number.isFinite(v))
          .map(([algo, val]) => {
            const st = geneDistributionStats[algo];
            const z = st && st.std > 1e-12 ? (val - st.mean) / st.std : 0;
            const normVal = st && st.maxRaw > 1.0001 ? val / 100.0 : val;
            return { algo, rawVal: val, normVal, zScore: z };
          })
          .sort((a, b) => b.zScore - a.zScore || b.normVal - a.normVal || a.algo.localeCompare(b.algo));

        const bestAlgo = standardized[0];
        if (bestAlgo) {
          const zScore = bestAlgo.zScore;
          const continuousWeight = 1.0 / (1.0 + Math.exp(-zScore));

          algoImpacts[bestAlgo.algo] =
            (algoImpacts[bestAlgo.algo] || 0) + Math.max(0, bestAlgo.normVal * 100) * continuousWeight;

          if (!isExactHit) {
            const certaintyPercent = (continuousWeight * 100).toFixed(1);
            missed.push({
              number: win,
              reason: `Signal de perte détecté sur ${bestAlgo.algo} (Z=${zScore.toFixed(2)}, Certitude=${certaintyPercent}%). Activée proportionnellement via CDF logistique.`,
              zScore,
              continuousWeight,
              bestAlgo: bestAlgo.algo,
            });
          }
        } else if (!isExactHit) {
          missed.push({
            number: win,
            reason: "Aucune donnée spectrale continue capturée.",
            zScore: 0,
            continuousWeight: 0.5,
          });
        }
      } else if (!isExactHit) {
        missed.push({
          number: win,
          reason: "Aucune donnée spectrale capturée.",
          zScore: 0,
          continuousWeight: 0.5,
        });
      }
    });
  }

  // 4. Calcul de la divergence des scores
  const scoreDivergence: { algo: string; impact: number }[] = [];
  const maxImpact = Math.max(Number.EPSILON, ...Object.values(algoImpacts));
  Object.entries(algoImpacts).forEach(([algo, val]) => {
    if (val > 0) {
      scoreDivergence.push({
        algo,
        impact: Math.round((val / maxImpact) * 100),
      });
    }
  });

  // 5. Calcul de la déviation spectrale pondérée & métriques propres sur marginales cohérentes (Σ p_n = 5)
  const spectralDeviations: SpectralDeviation[] = [];
  let squaredErrorSum = 0;
  let validPoints = 0;
  let shannonEntropy: number | undefined;
  const allScores: { number: number; score: number }[] = [];

  const activeBreakdown = sanitizedBreakdown;
  const rawEnsemble90 = new Float64Array(DOMAIN_SIZE);
  let hasFrozenEnsemble =
    Array.isArray(resolvedSnapshot?.ball_ensemble_scores) &&
    resolvedSnapshot!.ball_ensemble_scores!.length === DOMAIN_SIZE;

  if (hasFrozenEnsemble) {
    for (let i = 0; i < DOMAIN_SIZE; i++) {
      rawEnsemble90[i] = Math.max(0, Math.min(1, resolvedSnapshot!.ball_ensemble_scores![i] ?? 0));
    }
  } else if (activeBreakdown) {
    for (let i = 1; i <= DOMAIN_SIZE; i++) {
      const scores = activeBreakdown[i] as Record<string, number> | undefined;
      if (!scores) continue;
      let wSum = 0;
      let weightedScoreSum = 0;
      let fallbackSum = 0;
      let fallbackCount = 0;
      for (const [k, v] of Object.entries(scores)) {
        if (typeof v !== "number" || !Number.isFinite(v)) continue;
        const st = geneDistributionStats[k];
        const normVal = st && st.maxRaw > 1.0001 ? Math.max(0, Math.min(1, v / 100.0)) : Math.max(0, Math.min(1, v));
        const w = Math.max(0, Number((baseWeights as Record<string, number>)[k] ?? 0));
        if (w > 0) {
          weightedScoreSum += w * normVal;
          wSum += w;
        }
        fallbackSum += normVal;
        fallbackCount++;
      }
      rawEnsemble90[i - 1] =
        wSum > 1e-12
          ? weightedScoreSum / wSum
          : fallbackCount > 0
            ? fallbackSum / fallbackCount
            : 0;
    }
  }

  let brier_score: number | undefined;
  if (hasFrozenEnsemble || (activeBreakdown && Object.keys(activeBreakdown).length > 0)) {
    const coherentMarginals =
      Array.isArray(resolvedSnapshot?.ball_calibrated_probs) &&
      resolvedSnapshot!.ball_calibrated_probs!.length === DOMAIN_SIZE
        ? resolvedSnapshot!.ball_calibrated_probs!
        : projectScoresToCoherentMarginals(Array.from(rawEnsemble90), DRAW_PICK_SIZE);

    let brierSum = 0;
    for (let i = 1; i <= DOMAIN_SIZE; i++) {
      const hasRow = hasFrozenEnsemble || Boolean(activeBreakdown?.[i]);
      if (!hasRow) continue;
      const predictedScore100 = rawEnsemble90[i - 1] * 100.0;
      allScores.push({ number: i, score: predictedScore100 });

      const isActual = actualSet.has(i) ? 100 : 0;
      const delta = predictedScore100 - isActual;
      squaredErrorSum += delta * delta;
      validPoints++;

      const pPredicted = Math.max(0, Math.min(1, coherentMarginals[i - 1] ?? DRAW_PICK_SIZE / DOMAIN_SIZE));
      const pActual = actualSet.has(i) ? 1 : 0;
      brierSum += Math.pow(pPredicted - pActual, 2);

      if (
        actualSet.has(i) ||
        (predictedNumbers.includes(i) && Math.abs(delta) > 50)
      ) {
        spectralDeviations.push({
          number: i,
          predictedEnergy: Math.round(predictedScore100),
          actualEnergy: isActual,
          delta: Math.round(delta),
        });
      }
    }
    if (validPoints > 0) {
      brier_score = brierSum / validPoints;
    }
  }

  const rmse =
    validPoints > 0 ? Math.sqrt(squaredErrorSum / validPoints) : undefined;

  let z_scores: { number: number; z: number }[] = [];
  let kl_divergence: number | undefined;

  if (allScores.length > 0) {
    const sumScores = allScores.reduce((acc, s) => acc + s.score, 0) || 1;
    const meanScore = sumScores / allScores.length;
    const stdDevScore =
      Math.sqrt(
        allScores.reduce(
          (acc, s) => acc + Math.pow(s.score - meanScore, 2),
          0,
        ) / allScores.length,
      ) || Number.EPSILON;

    allScores.forEach((s) => {
      const p = s.score / sumScores;
      if (p > 0) shannonEntropy = (shannonEntropy ?? 0) - p * Math.log2(p);

      if (actualSet.has(s.number)) {
        z_scores.push({
          number: s.number,
          z: (s.score - meanScore) / stdDevScore,
        });
      }
      const epsilon = Number.EPSILON;
      const pActual = actualSet.has(s.number)
        ? 1 / Math.max(1, actualWinningNumbers.length)
        : 0;
      if (pActual > 0) {
        kl_divergence =
          (kl_divergence ?? 0) + pActual * Math.log2(pActual / (p + epsilon));
      }
    });
  }

  // 6. Simulation Contrefactuelle basée sur les poids pré-tirage figés (`baseWeights`)
  let counterfactuals: CounterfactualResult[] = [];
  let continuousTopologicalLoss = 1.0;
  let wassersteinLoss = 1.0;
  if (activeBreakdown) {
    const simulationResult = runCounterfactualSimulation(
      baseWeights,
      activeBreakdown,
      actualWinningNumbers,
      driftTolerance,
    );
    counterfactuals = simulationResult.counterfactuals;
    continuousTopologicalLoss = simulationResult.baselineLoss;
    if (simulationResult.baselineWassersteinLoss !== undefined) {
      wassersteinLoss = simulationResult.baselineWassersteinLoss;
    }
  }

  // 7. Dérive algorithmique stricte sur gagnants vs non-gagnants (les near-misses ne biaisent pas les poids)
  const algorithmicDrift: {
    algo: string;
    driftScore: number;
    direction: "overestimating" | "underestimating";
  }[] = [];
  const nearMisses: {
    predicted: number;
    actual: number;
    distance: number;
    algo?: string;
    errorType?: string;
  }[] = [];
  const missedSignals: {
    pattern: string;
    type: string;
    significance: number;
  }[] = [];

  const algoOverestimation: Record<string, number[]> = {};
  const algoUnderestimation: Record<string, number[]> = {};
  const predictedSet = new Set(predictedNumbers);

  if (activeBreakdown) {
    for (let i = 1; i <= DOMAIN_SIZE; i++) {
      const scores = activeBreakdown[i] as Record<string, number> | undefined;
      if (!scores) continue;

      const isActualWinner = actualSet.has(i) ? 1.0 : 0.0;
      const isPredicted = predictedSet.has(i) ? 1.0 : 0.0;

      Object.entries(scores).forEach(([algo, rawScore]) => {
        if (typeof rawScore !== "number" || !Number.isFinite(rawScore)) return;
        const st = geneDistributionStats[algo];
        const numScore100 =
          st && st.maxRaw > 1.0001
            ? Math.max(0, Math.min(100, rawScore))
            : Math.max(0, Math.min(100, rawScore * 100));

        // Sous-estimation : vraie boule gagnante non prédite et sous-scorée
        const underPenalty = isActualWinner * (1.0 - isPredicted) * (100.0 - numScore100);
        if (underPenalty > Number.EPSILON) {
          if (!algoUnderestimation[algo]) algoUnderestimation[algo] = [];
          algoUnderestimation[algo].push(underPenalty);
        }

        // Surestimation : boule prédite non gagnante et sur-scorée
        const overPenalty = isPredicted * (1.0 - isActualWinner) * numScore100;
        if (overPenalty > Number.EPSILON) {
          if (!algoOverestimation[algo]) algoOverestimation[algo] = [];
          algoOverestimation[algo].push(overPenalty);
        }
      });
    }

    const algoStats: Record<string, { mean: number; std: number }> = {};
    Object.keys(baseWeights || {}).forEach((algo) => {
      if (!hasMachineHistory && algo.toLowerCase().includes("machine")) return;
      const over = algoOverestimation[algo] || [];
      const under = algoUnderestimation[algo] || [];
      const all = [...over, ...under];

      if (all.length > 0) {
        const mean = all.reduce((a, b) => a + b, 0) / all.length;
        const std =
          Math.sqrt(
            all.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / all.length,
          ) || Number.EPSILON;
        algoStats[algo] = { mean, std };
      } else {
        const expectedUniformMean = 50.0;
        const expectedUniformStd = 100.0 / Math.sqrt(12.0);
        algoStats[algo] = { mean: expectedUniformMean, std: expectedUniformStd };
      }

      const overAvg =
        over.length > 0 ? over.reduce((a, b) => a + b, 0) / over.length : 0;
      const underAvg =
        under.length > 0 ? under.reduce((a, b) => a + b, 0) / under.length : 0;

      const zOver = (overAvg - algoStats[algo].mean) / algoStats[algo].std;
      const zUnder = (underAvg - algoStats[algo].mean) / algoStats[algo].std;

      const sigmoidK = 2.0;
      const overDriftWeight = 1.0 / (1.0 + Math.exp(-sigmoidK * (zOver - 1.0)));
      const underDriftWeight = 1.0 / (1.0 + Math.exp(-sigmoidK * (zUnder - 1.0)));

      if (over.length > 0 && overDriftWeight > Number.EPSILON) {
        algorithmicDrift.push({
          algo,
          driftScore: overAvg * overDriftWeight,
          direction: "overestimating",
        });
      }
      if (under.length > 0 && underDriftWeight > Number.EPSILON) {
        algorithmicDrift.push({
          algo,
          driftScore: underAvg * underDriftWeight,
          direction: "underestimating",
        });
      }
    });
  }

  matches
    .filter((m) => m.errorType === "Voisin")
    .forEach((m) => {
      if (m.actual) {
        nearMisses.push({
          predicted: m.predicted,
          actual: m.actual,
          distance: 1,
          errorType: m.errorType,
        });
      }
    });

  if (missed.length > 0) {
    const decadesMissed = missed.map((m) => Math.floor(m.number / 10));
    const evensMissed = missed.filter((m) => m.number % 2 === 0).length;
    const decadeCounts = decadesMissed.reduce(
      (acc, val) => {
        acc[val] = (acc[val] || 0) + 1;
        return acc;
      },
      {} as Record<number, number>,
    );

    const expectedSignificance = 100.0 / 5.0;
    Object.entries(decadeCounts).forEach(([decade, count]) => {
      if (count >= 2)
        missedSignals.push({
          pattern: `Décade ${decade}0s`,
          type: "Zone aveugle",
          significance: count * expectedSignificance,
        });
    });
    if (evensMissed >= 3)
      missedSignals.push({
        pattern: `Nombres Pairs`,
        type: "Biais de parité",
        significance: 3 * expectedSignificance,
      });
    if (missed.length - evensMissed >= 3)
      missedSignals.push({
        pattern: `Nombres Impairs`,
        type: "Biais de parité",
        significance: 3 * expectedSignificance,
      });
  }

  // 8. Audit génique complet sur les 90 boules (5 gagnantes vs 85 non-gagnantes)
  const geneAutopsy = analyzeAll90BallsGeneAttribution({
    actualWinners: actualWinningNumbers,
    predictedNumbers,
    candidateNumbers: storedCandidateNumbers,
    frozenMatrix: resolvedSnapshot?.ball_gene_matrix ?? null,
    frozenGeneKeys: resolvedSnapshot?.gene_keys ?? null,
    frozenEnsembleScores: resolvedSnapshot?.ball_ensemble_scores ?? null,
    frozenCalibratedProbs: resolvedSnapshot?.ball_calibrated_probs ?? null,
    breakdown: activeBreakdown,
    decisionDna: baseWeights as Record<string, number>,
    hasMachineHistory,
    snapshotHashVerified,
    leakageFlags: Array.from(leakageFlags),
  });

  // 9. XAI - Autopsie Littéraire (définition canonique : exactHits Top-5 et Voisin circulaire ±1)
  const exactHitsCount = matches.filter((m) => m.errorType === "Hit").length;
  const nearMissesCount = matches.filter((m) => m.errorType === "Voisin").length;
  let machineHits = 0;
  predictedNumbers.forEach((n) => {
    if (machineNumbers.includes(n)) machineHits++;
  });

  let aiAutopsy = null;
  if (!skipLLM) {
    aiAutopsy = await generateAutopsyAnalysis(
      drawName,
      predictedNumbers,
      actualWinningNumbers,
      machineNumbers,
      exactHitsCount,
      nearMissesCount,
      machineHits,
      rmse,
      spectralDeviations,
    );
  }

  // 10. Proposed Weight Adjustments based on anomalies
  const proposedAdjustments: {
    algo: string;
    proposedWeightChange: number;
    reason: string;
  }[] = [];

  algorithmicDrift.forEach((drift) => {
    const adjustment = (drift.driftScore / 100.0) * driftTolerance;
    const driftCompensationRate = 1.0 - Math.exp(-driftTolerance);
    if (drift.direction === "overestimating") {
      proposedAdjustments.push({
        algo: drift.algo,
        proposedWeightChange: -parseFloat((adjustment * driftCompensationRate).toFixed(4)),
        reason: `Dérive algorithmique (surestimation Z>${1.0}). Réduction calibrée à -${(adjustment * driftCompensationRate * 100).toFixed(1)}% via UFI.`,
      });
    } else {
      proposedAdjustments.push({
        algo: drift.algo,
        proposedWeightChange: parseFloat((adjustment * driftCompensationRate).toFixed(4)),
        reason: `Dérive algorithmique (sous-estimation Z>${1.0}). Augmentation calibrée à +${(adjustment * driftCompensationRate * 100).toFixed(1)}% via UFI.`,
      });
    }
  });

  // Calcul du DNA XAP pour les numéros gagnants à partir du breakdown assaini et des poids figés
  let winningXAP: import("../training/DNAOptimizer").XAPExplanation[] = [];
  if (activeBreakdown && Object.keys(baseWeights).length > 0) {
    const { DNAOptimizer } = await import("../training/DNAOptimizer");
    const algoKeys = Object.keys(baseWeights).filter(
      (k) => hasMachineHistory || !k.toLowerCase().includes("machine")
    ) as AlgoKey[];
    const optimizer = new DNAOptimizer(algoKeys);
    const numAlgos = optimizer.getNumAlgos();
    const dnaMatrix = actualWinningNumbers.map((num) => {
      const bdown = activeBreakdown[num] || {};
      const vec = new Float32Array(numAlgos);
      algoKeys.forEach((k, i) => {
        vec[i] = (bdown as Record<string, number>)[k] || 0;
      });
      return vec;
    });

    let diversitySum = 0;
    let pairs = 0;
    for (let i = 0; i < dnaMatrix.length; i++) {
      for (let j = i + 1; j < dnaMatrix.length; j++) {
        diversitySum += optimizer.calculateCosineDistance(dnaMatrix[i], dnaMatrix[j]);
        pairs++;
      }
    }
    const diversityScore = pairs > 0 ? diversitySum / pairs : 0;

    const synergyVector = new Float32Array(numAlgos);
    if (dnaMatrix.length > 0) {
      for (let a = 0; a < numAlgos; a++) {
        let sum = 0;
        for (let k = 0; k < dnaMatrix.length; k++) {
          sum += dnaMatrix[k][a] || 0;
        }
        synergyVector[a] = sum / dnaMatrix.length;
      }
    }

    winningXAP = optimizer.generateXAP(
      {
        numbers: actualWinningNumbers,
        dnaMatrix,
        synergyVector,
        distance: 0,
        diversityScore,
      },
      actualWinningNumbers,
    );

    try {
      const nonWinningVectors: Float32Array[] = [];
      for (let num = 1; num <= DOMAIN_SIZE; num++) {
        if (actualSet.has(num)) continue;
        const bdown = activeBreakdown[num];
        if (!bdown) continue;
        const vec = new Float32Array(numAlgos);
        algoKeys.forEach((k, i) => {
          vec[i] = (bdown as Record<string, number>)[k] || 0;
        });
        nonWinningVectors.push(vec);
      }
      const dnaCalibrations = optimizer.calibrateDNAFromWinningComposition(
        baseWeights,
        winningXAP,
        nonWinningVectors,
      );
      dnaCalibrations.forEach((adj) => {
        proposedAdjustments.push(adj);
      });
    } catch (err) {
      console.warn("[DNA Calibration Injection Error]:", err);
    }
  }

  let consensusStrength = 0;
  if (activeBreakdown && Object.keys(baseWeights).length > 0) {
    const keyAlgos = Object.keys(baseWeights).filter(
      (k) => hasMachineHistory || !k.toLowerCase().includes("machine")
    );
    const numAlgos = Math.max(1, keyAlgos.length);

    const algoRecommendations: Record<string, Set<number>> = {};
    keyAlgos.forEach(algo => {
      const scored: { num: number; s: number }[] = [];
      for (let i = 1; i <= DOMAIN_SIZE; i++) {
        const bdMap = activeBreakdown as Record<number, Record<string, number>>;
        const score = bdMap[i]?.[algo] || bdMap[i]?.[algo.toUpperCase()] || 0;
        scored.push({ num: i, s: score });
      }
      scored.sort((a, b) => b.s - a.s);
      algoRecommendations[algo] = new Set(scored.slice(0, 18).map(x => x.num));
    });

    let totalSurprisal = 0;
    let counted = 0;

    predictedNumbers.forEach(num => {
      let successes = 0;
      keyAlgos.forEach(algo => {
        if (algoRecommendations[algo]?.has(num)) {
          successes++;
        }
      });

      const pVal = binomialPValue(numAlgos, 0.2, successes);
      const surprisal = -Math.log2(Math.max(Number.EPSILON, pVal));
      totalSurprisal += surprisal;
      counted++;
    });

    const avgSurprisal = counted > 0 ? totalSurprisal / counted : 0;
    const maxPossibleSurprisal = -numAlgos * Math.log2(0.2);
    consensusStrength = Math.min(100, Math.max(10, Math.round((avgSurprisal / (maxPossibleSurprisal || 1)) * 100)));
  } else {
    consensusStrength = 10;
  }

  const maxPossibleEntropy = Math.log2(DOMAIN_SIZE);
  const entropyRatio = shannonEntropy
    ? shannonEntropy / maxPossibleEntropy
    : 0;

  const chaosPenalty = entropyRatio;
  const rawOrbiting = consensusStrength * (1.0 - chaosPenalty * 0.5);

  let dnaOrbitingIndex = Math.min(100, Math.max(5, Math.round(rawOrbiting)));

  if (antiConsensusActive) {
    const antiConsensusDamping = 1.0 - 0.5 * entropyRatio;
    dnaOrbitingIndex = Math.round(dnaOrbitingIndex * antiConsensusDamping);
  }

  // Hash déterministe pour l'ID (invariant par rapport au contenu afin que les mises à jour tardives réconcilient le même rapport)
  const seed = `${drawName}_${date}_${predictionId || ""}_${drawResultId || ""}`;
  let hashVal = 0;
  for (let i = 0; i < seed.length; i++) {
    hashVal = (hashVal << 5) - hashVal + seed.charCodeAt(i);
    hashVal |= 0;
  }
  const deterministicId = getDeterministicUUID(`forensic_${Math.abs(hashVal)}`);

  // Divergence et efficacité calculées exclusivement sur les hits exacts (near-misses strictement diagnostiques)
  const divergenceMetric = Math.max(0, Math.min(100, Math.round((1.0 - exactHitsCount / 5) * 100)));

  // ============================================================================
  // SYSTÈME D'ATTRIBUTION CAUSALE AUTOMATISÉE & RAPPORT D'AMÉLIORATION ACTIONNABLE
  // ============================================================================
  const drawAnomalyScore = Math.max(0, Math.min(100, Math.round(100.0 - (UFI_Data.unifiedIntegrityIndex ?? 100.0))));
  const hitEffectiveness = exactHitsCount / 5.0;
  const brierPenaltyFactor =
    brier_score === undefined
      ? 1.0
      : (1.0 + Math.min(1.0, brier_score * 15.0)) / 2.0;
  const modelMissScore = Math.min(100, Math.max(0, Math.round((1.0 - Math.min(1.0, hitEffectiveness)) * 100.0 * brierPenaltyFactor)));

  const structuralQualityScore = Math.max(0, Math.min(100, Math.round(
    100.0 * Math.exp(-0.5 * (Math.max(0, continuousTopologicalLoss) + Math.max(0, wassersteinLoss)))
  )));

  const postMortemStabilityScore = Math.max(0, Math.min(100, Math.round(
    (structuralQualityScore * 0.5) + ((100.0 - modelMissScore) * 0.5)
  )));

  const dominantCauses: string[] = [];
  const warnings: string[] = [];

  const cuspBifurcationActive = UFI_Data.catastropheControlParams?.regime === "BIFURCATION_ACTIVE";
  const entropyCollapseMeasured = UFI_Data.entropyCollapse === true;
  const topologicalBreak = cuspBifurcationActive || entropyCollapseMeasured;

  if (drawAnomalyScore >= 65 || (UFI_Data.riggedProbability && UFI_Data.riggedProbability > 0.6)) {
    dominantCauses.push("Anomalie structurelle du tirage : rupture des distributions standard (UFI bas, biais stochastique)");
  }
  if (topologicalBreak) {
    dominantCauses.push(
      `Effondrement entropique ou saut de catastrophe topologique (changement de régime dynamique) : ${
        cuspBifurcationActive
          ? `bifurcation active (Δ = ${UFI_Data.catastropheControlParams?.discriminant.toFixed(2)})`
          : "effondrement entropique signalé par l'audit"
      }`,
    );
  }
  if (brier_score !== undefined && brier_score > 0.08) {
    dominantCauses.push("Surconfiance de l'ensemble d'inférence : probabilités disproportionnées par rapport aux réalisations");
  }
  if (continuousTopologicalLoss > 1.05) {
    dominantCauses.push("Déficit de calibration marginale : perte Log-Loss supérieure à la référence uniforme");
  }

  const severeDrifts = algorithmicDrift.filter(d => Math.abs(d.driftScore) >= 1.5);
  if (severeDrifts.length > 0) {
    dominantCauses.push(`Dérive algorithmique prononcée sur les estimateurs : ${severeDrifts.slice(0, 3).map(d => `${d.algo} (${d.direction})`).join(", ")}`);
  }
  if (dominantCauses.length === 0) {
    if (exactHitsCount >= 3) {
      dominantCauses.push("Convergence prédictive réussie : alignement cohérent des sous-modèles");
    } else {
      dominantCauses.push("Fluctuation stochastique normale : dispersion dans les limites prévues par le bruit hypergéométrique");
    }
  }

  let failureMode: ForensicFailureMode = "normalnoise";
  if (drawAnomalyScore >= 70) {
    failureMode = "anomalousdraw";
  } else if (topologicalBreak) {
    failureMode = "regimebreak";
  } else if (severeDrifts.some(d => d.algo.toLowerCase().includes("momentum") || d.algo.toLowerCase().includes("freq"))) {
    failureMode = "recentoverfit";
  } else if (continuousTopologicalLoss > 1.08) {
    failureMode = "structuralmisalignment";
  } else if (brier_score !== undefined && brier_score > 0.08) {
    failureMode = "overconfidence";
  } else {
    failureMode = "normalnoise";
  }

  let severity: SeverityLevel = "low";
  if (modelMissScore > 80 && drawAnomalyScore < 40) {
    severity = "critical";
    warnings.push("Alerte critique : échec du modèle sur un tirage statistiquement normal.");
  } else if (modelMissScore > 65) {
    severity = "high";
  } else if (modelMissScore > 35) {
    severity = "medium";
  } else {
    severity = "low";
  }

  if (geneAutopsy.leakageFlags.includes("PRE_DRAW_HASH_MISMATCH")) {
    warnings.push("Alerte intégrité : le hash pré-tirage du snapshot ne correspond pas à la matrice de gènes enregistrée.");
  }

  const confidenceReasons: string[] = [];
  if (exactHitsCount > 0 || nearMisses.length > 0) confidenceReasons.push(`${exactHitsCount} hits et ${nearMisses.length} near-misses analysés.`);
  if (counterfactuals.length > 0) confidenceReasons.push(`${counterfactuals.length} simulations contrefactuelles résolues.`);
  confidenceReasons.push(`Audit complet ${geneAutopsy.evaluatedBallsCount}/90 boules · AUC ensemble ${(geneAutopsy.ensembleRocAuc * 100).toFixed(1)}%.`);
  confidenceReasons.push(`UFI du tirage: ${(UFI_Data.unifiedIntegrityIndex ?? 100).toFixed(1)}/100.`);

  const forensicConfidence: ForensicConfidence = {
    level: counterfactuals.length >= 3 && geneAutopsy.evaluatedBallsCount === DOMAIN_SIZE ? "high" : "medium",
    reasons: confidenceReasons,
  };

  const recommendedAdjustments: ForensicActionableAdjustment[] = [];
  proposedAdjustments.forEach(adj => {
    const magnitude = Math.abs(adj.proposedWeightChange || 0);
    if (magnitude > 0.001) {
      recommendedAdjustments.push({
        target: adj.algo,
        action: (adj.proposedWeightChange || 0) > 0 ? "increase" : "decrease",
        magnitude: parseFloat(magnitude.toFixed(4)),
        reason: adj.reason,
      });
    }
  });

  if (recommendedAdjustments.length === 0 && failureMode === "overconfidence") {
    recommendedAdjustments.push({
      target: "ENSEMBLE_CONFIDENCE",
      action: "stabilize",
      magnitude: 0.05,
      reason: "Amortissement de la calibration softmax post-mortem",
    });
  }

  const frozenWeightsRecord: Record<string, number> = {};
  for (const [k, v] of Object.entries(baseWeights)) {
    frozenWeightsRecord[k] = Number((Number(v) || 0).toFixed(6));
  }

  return {
    id: deterministicId,
    drawName,
    date,
    timestamp: parseDateSafely(date).toISOString(),
    combo: [...actualWinningNumbers].sort((a, b) => a - b),
    predictionId,
    drawResultId,
    drawResultVersion: resolvedDrawResultVersion,
    matches,
    missedOpportunities: missed,
    scoreDivergence: scoreDivergence
      .sort((a, b) => b.impact - a.impact)
      .slice(0, 5),
    spectralDeviations: spectralDeviations.sort((a, b) => a.delta - b.delta),
    rmse,
    kl_divergence,
    wassersteinLoss,
    brier_score,
    shannon_entropy: shannonEntropy,
    continuousTopologicalLoss,
    divergenceMetric,
    drawAnomalyScore,
    modelMissScore,
    structuralQualityScore,
    postMortemStabilityScore,
    failureMode,
    verdict: failureMode,
    severity,
    forensicConfidence,
    dominantCauses,
    recommendedAdjustments,
    warnings,
    entropyCollapse: UFI_Data.entropyCollapse,
    benfordCompliance: UFI_Data.benfordCompliance,
    suspicionScore: UFI_Data.suspicionScore,
    riggedProbability: UFI_Data.riggedProbability,
    unifiedIntegrityIndex: UFI_Data.unifiedIntegrityIndex,
    idealAlgorithmicDriftTolerance: UFI_Data.idealAlgorithmicDriftTolerance,
    evidenceLogs: UFI_Data.evidenceLogs,
    indicators: UFI_Data.indicators,
    z_scores,
    counterfactuals,
    algorithmicDrift,
    nearMisses,
    missedSignals,
    proposedAdjustments,
    aiAnalysis: aiAutopsy?.analysis,
    recommendations: aiAutopsy?.recommendations,
    isBlackSwan:
      aiAutopsy?.isBlackSwan ??
      (cuspBifurcationActive || UFI_Data.isChaoticRegime === true),
    modelUsed: aiAutopsy
      ? "Nexus Forensic Engine (autopsie hypergéométrique locale)"
      : "Nexus Forensic Engine (mesures de base, autopsie désactivée)",
    dnaOrbitingIndex,
    consensusStrength,
    antiConsensusActive,
    challengedTargets,
    topologicalTensionIndex: UFI_Data.topologicalTensionIndex,
    catastropheControlParams: UFI_Data.catastropheControlParams,
    winningXAP,
    geneAutopsy,
    frozenWeightsUsed: frozenWeightsRecord,
    snapshotHashVerified,
    leakageFlags: geneAutopsy.leakageFlags,
    geneScoresSource:
      geneAutopsy.dataSource === "FROZEN_PRE_DRAW_MATRIX"
        ? "FROZEN_PRE_DRAW_MATRIX"
        : "PREDICTION_BREAKDOWN",
  };
};

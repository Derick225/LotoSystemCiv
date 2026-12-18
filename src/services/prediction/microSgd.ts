import { DrawResult, AlgoWeights } from "../../types";
import { AlgoKey } from "../../shared/prediction.types";
import { EnhancedMetrics } from "./metrics.types";
import { logger } from "../../utils/logger";
import {
  normalizeWeights,
  evaluateAlgoEmpiricalProof,
  computeEmpiricalBayesProofCredibility,
} from "./weightsManager";
import { extractFeatures } from "./featureExtractor";
import {
  calculateScores,
  precomputeScoringStepData,
  scoreFromPrecomputedStep,
  type PrecomputedScoreStep,
} from "./scoringEngine";
import { computeAdvancedMetrics } from "./advancedMetricsCalculator";
import { calculateFractalIndex } from "../mathService";

// ============================================================================
// CONFIGURATION EXPLICITE (Zéro Nombre Magique)
// ============================================================================
export const TUNING = {
  DEFAULT_SGD_LEARNING_RATE: 0.015,
  DEFAULT_HAWKES_DECAY: 0.15,
  FORENSIC_DAMPING_CENTER: 2.5,
  FORENSIC_DAMPING_SLOPE: 1.5,
  FORENSIC_MAX_BOOST: 1.5,
  BACKPROP_LEARNING_RATE: 0.05,
  ALIGNMENT_MIN: 10,
  ALIGNMENT_MAX: 99,
} as const;

export const getMedian = (arr: number[]): number => {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

export const getStdDev = (arr: number[], mean: number): number => {
  if (arr.length === 0) return 1;
  return Math.sqrt(arr.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / arr.length) || 1;
};

/**
 * Hash déterministe du contenu réel des tirages (FNV-1a 32 bits)
 * Inclut la date, les numéros gagnants ET les numéros machine pour éviter
 * toute collision "même longueur + même date" ou mise à jour de numéros machine.
 */
export const hashHistoryContent = (history: DrawResult[]): string => {
  let h = 0x811c9dc5;
  for (const d of history) {
    const s = `${d.date}|${(d.gagnants || []).join(",")}|${(d.machine || []).join(",")}`;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  }
  return (h >>> 0).toString(16);
};

const hashHistoryStepKey = (history: DrawResult[]): string => {
  let h = 0x811c9dc5;
  for (const d of history) {
    const s = `${d.drawName || ""}|${d.date}|${(d.gagnants || []).join(",")}|${(d.machine || []).join(",")}`;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  }
  return `${history.length}_${(h >>> 0).toString(16)}`;
};

const MAX_MICRO_SGD_STEP_CACHE_ENTRIES = 150;
const MICRO_SGD_STEP_CACHE = new Map<string, PrecomputedScoreStep>();

const getCachedStepData = (key: string): PrecomputedScoreStep | undefined => {
  const hit = MICRO_SGD_STEP_CACHE.get(key);
  if (!hit) return undefined;
  MICRO_SGD_STEP_CACHE.delete(key);
  MICRO_SGD_STEP_CACHE.set(key, hit);
  return hit;
};

const setCachedStepData = (key: string, step: PrecomputedScoreStep): void => {
  if (MICRO_SGD_STEP_CACHE.has(key)) {
    MICRO_SGD_STEP_CACHE.delete(key);
  } else if (MICRO_SGD_STEP_CACHE.size >= MAX_MICRO_SGD_STEP_CACHE_ENTRIES) {
    const oldestKey = MICRO_SGD_STEP_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      MICRO_SGD_STEP_CACHE.delete(oldestKey);
    }
  }
  MICRO_SGD_STEP_CACHE.set(key, step);
};

export const clearMicroSgdStepCache = (): void => {
  MICRO_SGD_STEP_CACHE.clear();
};

type AlgoBundle = EnhancedMetrics;

export const buildAlgoBundle = async (
  subHistory: DrawResult[],
  drawName: string,
  useSpatioTemporalHawkes: boolean,
): Promise<AlgoBundle> => {
  return await computeAdvancedMetrics(subHistory, drawName, {}, useSpatioTemporalHawkes);
};

export interface MicroSgdOptions {
  useFastScoring?: boolean;
}

/**
 * Micro-ajustement continu des poids par descente de gradient (SGD)
 * Intègre la mémoire longue de Hurst H et la régularisation entropique L2
 */
export const applyDeterministicMicroSgd = async (
  drawName: string,
  weights: AlgoWeights,
  history: DrawResult[],
  entropyValue: number,
  learningRateOverride: number | undefined,
  useSpatioTemporalHawkes: boolean,
  hurstOverride?: number,
  options?: MicroSgdOptions,
): Promise<AlgoWeights> => {
  let adjustedWeights = { ...weights };
  const useFastScoring = options?.useFastScoring !== false;

  // Guard 1: Ne l'exécuter que si history.length >= 25
  if (history.length < 25) {
    return adjustedWeights;
  }

  // K adaptatif : plus de tirages de validation = gradient moins bruité.
  // Borne haute à 15 pour éviter un coût O(K × 60 × 90) prohibitif.
  const K = Math.min(15, Math.max(5, Math.floor(Math.sqrt(history.length))), history.length - 1);
  if (K <= 0) return adjustedWeights;

  const baseEta = learningRateOverride !== undefined ? learningRateOverride : TUNING.DEFAULT_SGD_LEARNING_RATE;
  const safeEntropy = (typeof entropyValue === 'number' && !isNaN(entropyValue)) ? entropyValue : 0.5;

  // Modulation continue par la mémoire de Hurst (Hurst Memory Dynamic)
  const rawHurst = hurstOverride !== undefined ? hurstOverride : calculateFractalIndex(history);
  const safeHurst = Number.isFinite(rawHurst) ? Math.max(0.01, Math.min(0.99, rawHurst)) : 0.5;
  const hurstFactor = Math.exp(Math.max(-1.0, Math.min(1.0, safeHurst - 0.5)));

  // Taux d'apprentissage régularisé par entropie et persistance Hurst
  const eta = baseEta * hurstFactor * (1.0 - Math.pow(safeEntropy, 2.0));

  // Preuve empirique calculée UNE SEULE FOIS sur history.slice(K) — le sous-ensemble stable
  // antérieur à toutes les K cibles SGD. Calculer proofMap à l'intérieur de la boucle sur
  // chaque subHistory différent coûtait O(K × evalDepth × 90) sans gain de précision :
  // la preuve est une propriété structurelle de l'algorithme sur le tirage, pas une quantité
  // qui change à chaque pas de gradient. history.slice(K) est strictement causal (aucune
  // des K cibles n'y figure) et fournit le plus grand échantillon disponible pour l'estimation.
  const stableProofHistory = history.slice(K);
  const proofMap = stableProofHistory.length >= 5
    ? evaluateAlgoEmpiricalProof(drawName, stableProofHistory)
    : null;
  const proofHash = stableProofHistory.length >= 5 ? hashHistoryStepKey(stableProofHistory) : "none";

  // Pré-calcul des hashes de sous-historiques hors boucle pour éviter O(K × N) hachages
  const subHistoryHashes: string[] = new Array(K);
  for (let t = K - 1; t >= 0; t--) {
    const rawSub = history.slice(t + 1);
    const sub = rawSub.slice(0, Math.min(60, rawSub.length));
    subHistoryHashes[t] = useFastScoring
      ? hashHistoryStepKey(sub)
      : `${sub.length}_${hashHistoryContent(sub)}`;
  }

  // Cache des bundles d'algos par hash de sous-historique
  const bundleCache = new Map<string, AlgoBundle>();
  let failedDraws = 0;
  let attempted = 0;

  for (let t = K - 1; t >= 0; t--) {
    const targetDraw = history[t];
    const rawSubHistory = history.slice(t + 1);
    if (rawSubHistory.length < 5) continue;

    // Fenêtre temporelle locale dynamique pour l'estimation rapide et déterministe du gradient
    const subHistory = rawSubHistory.slice(0, Math.min(60, rawSubHistory.length));

    const gagnants = targetDraw.gagnants;
    if (!gagnants || gagnants.length === 0) continue;
    attempted++;

    try {
      const subHash = subHistoryHashes[t];
      let scoredNumbers;

      if (useFastScoring) {
        const stepCacheKey = `${drawName}__${useSpatioTemporalHawkes ? 1 : 0}__${subHash}__${proofHash}`;
        let stepData = getCachedStepData(stepCacheKey);
        if (!stepData) {
          let subMetrics = bundleCache.get(subHash);
          if (!subMetrics) {
            subMetrics = await buildAlgoBundle(subHistory, drawName, false);
            bundleCache.set(subHash, subMetrics);
          }
          const subFeatures = await extractFeatures(drawName, subHistory);
          const metricsForStep: EnhancedMetrics = {
            ...subMetrics,
            ...(proofMap ? { empiricalProofMap: proofMap } : {}),
          };
          stepData = precomputeScoringStepData(subFeatures, metricsForStep, subHistory, drawName);
          setCachedStepData(stepCacheKey, stepData);
        }
        scoredNumbers = scoreFromPrecomputedStep(stepData, adjustedWeights, 0.90, {
          skipLogLinearSimplex: true,
          skipShapNormalization: true,
          readonlyBreakdown: true,
        });
      } else {
        // Chemin non optimisé (référence de parité exacte)
        let subMetrics = bundleCache.get(subHash);
        if (!subMetrics) {
          subMetrics = await buildAlgoBundle(subHistory, drawName, false);
          bundleCache.set(subHash, subMetrics);
        }
        const subFeatures = await extractFeatures(drawName, subHistory);
        const metricsForStep: EnhancedMetrics = {
          ...subMetrics,
          ...(proofMap ? { empiricalProofMap: proofMap } : {}),
        };
        scoredNumbers = calculateScores(subFeatures, adjustedWeights, metricsForStep, subHistory, 0.90, drawName);
      }

      // Normalisation Z-score
      const subScores = scoredNumbers.map(s => s.score);
      const subMedian = getMedian(subScores);
      const subStd = getStdDev(subScores, subMedian);

      const probs: Record<number, number> = {};
      scoredNumbers.forEach(s => {
        const z = (s.score - subMedian) / (subStd + Number.EPSILON);
        probs[s.num] = 1.0 / (1.0 + Math.exp(-z));
      });

      // Standardisation centrée-réduite par canal + filtrage des gènes à variance nulle (C_ia constant)
      const gradients: Record<string, number> = {};
      const algoKeys = Object.keys(adjustedWeights);
      const algoStats: Record<string, { mean: number; std: number }> = {};

      algoKeys.forEach(algo => {
        gradients[algo] = 0;
        let sumC = 0;
        for (let idx = 0; idx < scoredNumbers.length; idx++) {
          sumC += (scoredNumbers[idx].breakdown?.[algo as AlgoKey] as number) || 0;
        }
        const meanC = sumC / Math.max(1, scoredNumbers.length);
        let varC = 0;
        for (let idx = 0; idx < scoredNumbers.length; idx++) {
          const val = (scoredNumbers[idx].breakdown?.[algo as AlgoKey] as number) || 0;
          const d = val - meanC;
          varC += d * d;
        }
        const stdC = Math.sqrt(varC / Math.max(1, scoredNumbers.length));
        algoStats[algo] = { mean: meanC, std: stdC };
      });

      scoredNumbers.forEach(s => {
        const isWinner = gagnants.includes(s.num);
        const y_i = isWinner ? 1.0 : 0.0;
        const p_i = probs[s.num];
        const diff = p_i - y_i;
        // Gradient hybride LogLoss + Brier : (p - y) * [1 + p(1-p)] normalisé par 90
        const ds_factor = (diff * (1.0 + p_i * (1.0 - p_i))) / 90.0;

        algoKeys.forEach(algo => {
          const st = algoStats[algo];
          if (!st || st.std <= 1e-6) return; // Aucun apprentissage sur un gène plat constant
          const rawC = (s.breakdown?.[algo as AlgoKey] as number) || 0;
          const zAlgo = (rawC - st.mean) / st.std;
          gradients[algo] += ds_factor * zAlgo;
        });
      });

      // Pas de gradient + projection sur le simplexe avec rétrécissement continu Empirical-Bayes
      const numAlgos = Object.keys(adjustedWeights).length || 1;
      const dampFloor = 1.0 / Math.sqrt(Math.max(2, numAlgos));
      algoKeys.forEach(algo => {
        const key = algo as AlgoKey;
        const oldWeight = adjustedWeights[key] || 0;
        const proof = proofMap?.[key];
        const cred = computeEmpiricalBayesProofCredibility(proof);

        let newWeight = Math.max(0, oldWeight - eta * gradients[algo]);

        // Variation clamp derived from information theory:
        // At max entropy (safeEntropy=1), allow wider variation (more exploration).
        // At min entropy (safeEntropy=0), restrict variation (exploit stable signal).
        const variationBase = 1.0 / (2.0 * numAlgos);
        const variationMax = 1.0 / Math.sqrt(numAlgos);
        const variationClamp = variationBase + (variationMax - variationBase) * safeEntropy;
        const minW = oldWeight * (1.0 - variationClamp);
        const maxW = oldWeight * (1.0 + variationClamp);
        newWeight = Math.max(minW, Math.min(maxW, newWeight));

        // Modulation continue C^∞ par crédibilité Empirical-Bayes :
        // toute hausse au-dessus d'oldWeight est pondérée par cred ∈ [0, 1].
        if (newWeight > oldWeight) {
          newWeight = oldWeight + (newWeight - oldWeight) * cred;
        }
        // Amortissement continu lorsque sous-performance sous H0
        const z = proof
          ? (Number.isFinite(proof.rankZScore) ? (proof.rankZScore as number) : proof.proofScore)
          : 0;
        if (z < 0) {
          const negDamp = Math.max(dampFloor, 1.0 / (1.0 + Math.exp(-2.0 * z)));
          newWeight = newWeight * (negDamp + cred * (1.0 - negDamp));
        }

        adjustedWeights[key] = newWeight;
      });
      adjustedWeights = normalizeWeights(adjustedWeights);

    } catch (e) {
      failedDraws++;
      logger.debug({ err: e, t }, "[microSgd] SGD: échec sur un tirage");
    }
  }

  const dynamicFailureTolerance = 0.15 + 0.20 * safeEntropy;
  if (attempted > 0 && failedDraws / attempted > dynamicFailureTolerance) {
    logger.warn(
      { failedDraws, attempted, rate: failedDraws / attempted, threshold: dynamicFailureTolerance },
      "[microSgd] SGD: Taux d'échec supérieur au seuil dynamique de sécurité. Annulation de l'ajustement."
    );
    return weights;
  }

  return adjustedWeights;
};

import { DrawResult } from "../../types";
import { PredictiveHyperparameters } from "./hyperParameterTuner";
import { EnhancedMetrics } from "./metrics.types";
import {
  calculatePoissonScores, calculateBayesianScore, calculateTemporalScores,
  calculateDigitalRootAnalysis, calculateResistanceScores, calculateGapVelocityScores,
  calculateLeaderSuccession, calculateAiIntuition, calculateFractalResonance,
  calculateSpatialHotSpots, calculateCoOccurrenceScores, calculateAnomalyScores,
  calculateHawkesExcitation, calculateTopologicalLyapunov
} from "../advancedMathService";
import { calculateSpatioTemporalHawkes } from "../../utils/engine/hawkesEngine";
import { deriveSeedFromHistory } from "../../utils/deterministicSeed";

export const DEFAULT_HAWKES_DECAY = 0.15;

const metricsCache = new Map<string, EnhancedMetrics>();
// LRU limit augmentée : le SGD avec K=15 génère jusqu'à 15 clés distinctes par tirage
const METRICS_CACHE_MAX_SIZE = 200;

/**
 * Calcul parallèle et mémoïsé des métriques algorithmiques avancées.
 * Évite les recalculs redondants lors des passes SGD et des pipelines de prédiction.
 */
export const computeAdvancedMetrics = async (
  localHistoryContext: DrawResult[],
  drawName: string,
  hyperparameters: Partial<PredictiveHyperparameters> = {},
  useSpatioTemporalHawkes: boolean = false,
  metrics?: EnhancedMetrics,
): Promise<EnhancedMetrics> => {
  const cacheHistory = useSpatioTemporalHawkes
    ? localHistoryContext.map((draw) => ({
        date: `${draw.date ?? ""}|${(draw.machine || []).join(",")}`,
        gagnants: draw.gagnants,
      }))
    : localHistoryContext;
  const cacheKey = `${drawName}_${localHistoryContext.length}_${useSpatioTemporalHawkes}_${deriveSeedFromHistory(cacheHistory)}`;
  if (!metrics && Object.keys(hyperparameters).length === 0) {
    const cached = metricsCache.get(cacheKey);
    if (cached) return cached;
  }

  const [
    poissonScores, bayesScores, temporalScores, digitalRootScores,
    resistanceScores, gapVelocityScores, leaderSuccessionScores,
    aiIntuitionScores, fractalResonanceScores, spatialHotSpots,
    symbioticClusterScores, anomalyScores, hawkesExcitationScores,
    topologicalLyapunovScores
  ] = await Promise.all([
    Promise.resolve().then(() => calculatePoissonScores(localHistoryContext)),
    Promise.resolve().then(() => calculateBayesianScore(localHistoryContext, hyperparameters.bayesWindowRatio)),
    Promise.resolve().then(() => calculateTemporalScores(localHistoryContext)),
    Promise.resolve().then(() => calculateDigitalRootAnalysis(localHistoryContext)),
    Promise.resolve().then(() => calculateResistanceScores(localHistoryContext)),
    Promise.resolve().then(() => calculateGapVelocityScores(localHistoryContext)),
    Promise.resolve().then(() => calculateLeaderSuccession(localHistoryContext)),
    Promise.resolve().then(() => calculateAiIntuition(localHistoryContext, (metrics || {}) as Record<string, unknown>)),
    Promise.resolve().then(() => calculateFractalResonance(localHistoryContext)),
    Promise.resolve().then(() => calculateSpatialHotSpots(localHistoryContext, 0.5, hyperparameters.spatialSigma)),
    Promise.resolve().then(() => calculateCoOccurrenceScores(localHistoryContext)),
    Promise.resolve().then(() => calculateAnomalyScores(localHistoryContext)),
    Promise.resolve().then(() => useSpatioTemporalHawkes
      ? calculateSpatioTemporalHawkes(localHistoryContext, drawName)
      : calculateHawkesExcitation(localHistoryContext)
    ),
    Promise.resolve().then(() => calculateTopologicalLyapunov(localHistoryContext, hyperparameters.lyapunovHorizon))
  ]);

  for (const k in gapVelocityScores) {
    gapVelocityScores[k] *= (hyperparameters.gapVelocityWeight || 1.0);
  }
  for (const k in hawkesExcitationScores) {
    hawkesExcitationScores[k] *= ((hyperparameters.hawkesDecay || DEFAULT_HAWKES_DECAY) / DEFAULT_HAWKES_DECAY);
  }

  const result: EnhancedMetrics = {
    ...metrics,
    poisson: poissonScores,
    bayes: bayesScores,
    temporal: temporalScores,
    digitalRoot: digitalRootScores,
    resistance: resistanceScores,
    gapVelocity: gapVelocityScores,
    leaderSuccession: leaderSuccessionScores,
    aiIntuition: aiIntuitionScores,
    fractalResonance: fractalResonanceScores,
    spatial: spatialHotSpots,
    symbioticClusters: symbioticClusterScores,
    anomaly: anomalyScores,
    hawkesExcitation: hawkesExcitationScores,
    topologicalLyapunov: topologicalLyapunovScores
  };

  if (!metrics && Object.keys(hyperparameters).length === 0) {
    if (metricsCache.size >= METRICS_CACHE_MAX_SIZE) {
      // Suppression des 10 entrées les plus anciennes (batch eviction plus efficace que 1 par 1)
      const keysToDelete = Array.from(metricsCache.keys()).slice(0, 10);
      keysToDelete.forEach(k => metricsCache.delete(k));
    }
    metricsCache.set(cacheKey, result);
  }

  return result;
};

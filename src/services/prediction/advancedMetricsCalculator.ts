import { DrawResult, type FractalMetric } from "../../types";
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
import { calculateDnaSieveWeights } from "../temporalAnalysisService";
import { deriveSeedFromHistory } from "../../utils/deterministicSeed";
import { runSpectral, runContinuousWaveletTransformAnalysis, runFractal } from "../math/core";
import { calculateVolatility } from "../mathService";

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

  const hasValidSpectral = Array.isArray(metrics?.spectral) && metrics.spectral.length > 0;
  const hasValidWavelet = Array.isArray(metrics?.wavelet) && metrics.wavelet.length > 0;
  const hasValidFractal = Array.isArray(metrics?.fractal) && metrics.fractal.length > 0;
  const hasValidVolatility =
    typeof metrics?.volatility === "number" ||
    (Boolean(metrics?.volatility) && typeof (metrics?.volatility as { score?: number })?.score === "number");

  const resolvedSpectral = hasValidSpectral
    ? metrics!.spectral!
    : runSpectral(localHistoryContext);

  const aiMetricsInput: Record<string, unknown> = {
    ...(metrics || {}),
    spectral: resolvedSpectral,
  };

  const [
    poissonScores, bayesScores, temporalScores, digitalRootScores,
    resistanceScores, gapVelocityScores, leaderSuccessionScores,
    aiIntuitionScores, fractalResonanceScores, spatialHotSpots,
    symbioticClusterScores, anomalyScores, hawkesExcitationScores,
    topologicalLyapunovScores, dnaSievePrior, waveletScores, fractalScores, volatilityMetric
  ] = await Promise.all([
    Promise.resolve().then(() => calculatePoissonScores(localHistoryContext)),
    Promise.resolve().then(() => calculateBayesianScore(localHistoryContext, hyperparameters.bayesWindowRatio)),
    Promise.resolve().then(() => calculateTemporalScores(localHistoryContext)),
    Promise.resolve().then(() => calculateDigitalRootAnalysis(localHistoryContext)),
    Promise.resolve().then(() => calculateResistanceScores(localHistoryContext)),
    Promise.resolve().then(() => calculateGapVelocityScores(localHistoryContext)),
    Promise.resolve().then(() => calculateLeaderSuccession(localHistoryContext)),
    Promise.resolve().then(() => calculateAiIntuition(localHistoryContext, aiMetricsInput)),
    Promise.resolve().then(() => calculateFractalResonance(localHistoryContext)),
    Promise.resolve().then(() => calculateSpatialHotSpots(localHistoryContext, 0.5, hyperparameters.spatialSigma)),
    Promise.resolve().then(() => calculateCoOccurrenceScores(localHistoryContext)),
    Promise.resolve().then(() => calculateAnomalyScores(localHistoryContext)),
    Promise.resolve().then(() => useSpatioTemporalHawkes
      ? calculateSpatioTemporalHawkes(localHistoryContext, drawName)
      : calculateHawkesExcitation(localHistoryContext)
    ),
    Promise.resolve().then(() => calculateTopologicalLyapunov(localHistoryContext, hyperparameters.lyapunovHorizon)),
    Promise.resolve().then(() => calculateDnaSieveWeights(localHistoryContext, undefined, drawName)),
    Promise.resolve().then(() => hasValidWavelet ? (metrics!.wavelet as any[]) : runContinuousWaveletTransformAnalysis(localHistoryContext)),
    Promise.resolve().then(() => hasValidFractal ? metrics!.fractal! : (runFractal(localHistoryContext) as FractalMetric[])),
    Promise.resolve().then(() => hasValidVolatility ? metrics!.volatility! : calculateVolatility(localHistoryContext)),
  ]);

  for (const k in gapVelocityScores) {
    gapVelocityScores[k] *= (hyperparameters.gapVelocityWeight || 1.0);
  }
  for (const k in hawkesExcitationScores) {
    hawkesExcitationScores[k] *= ((hyperparameters.hawkesDecay || DEFAULT_HAWKES_DECAY) / DEFAULT_HAWKES_DECAY);
  }

  const snr = (dnaSievePrior.stdDevDna || 0.1) / (dnaSievePrior.meanDna || 1.0);
  const sieveIntensitySNR = parseFloat(Math.min(99.9, Math.max(10.0, snr * 250)).toFixed(1));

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
    anomalyDetection: anomalyScores,
    hawkesExcitation: hawkesExcitationScores,
    topologicalLyapunov: topologicalLyapunovScores,
    spectral: resolvedSpectral,
    wavelet: waveletScores,
    fractal: fractalScores,
    volatility: volatilityMetric,
    dnaSieve: {
      multipliers: dnaSievePrior.multipliers,
      affinityPercent: dnaSievePrior.affinityPercent,
      dominantAlgos: dnaSievePrior.dominantAlgos,
      compositeDna: dnaSievePrior.compositeDna,
      dnaConcordanceMean: dnaSievePrior.dnaConcordanceMean,
      entropyBits: dnaSievePrior.entropyBits,
      sieveIntensitySNR
    }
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

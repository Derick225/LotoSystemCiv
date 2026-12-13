import { packHistory } from '../workers/zeroCopy';
import { DrawResult, Prediction, AlgoWeights, SymbioticContext, ForensicReport, MarginalRuptureVector, ConformalRuptureMeta } from "../../types";
import { AlgoKey, DEFAULT_ALGO_WEIGHTS, PredictionStrategy, classifyAlgoChannelType, ScoreBreakdown } from "../../shared/prediction.types";
import { getAlgoWeights, normalizeWeights, computeChronologicalAlgoReinforcement } from "./weightsManager";
import { extractFeatures, ExtractedFeatures } from "./featureExtractor";
import { calculateScores, applyPCADenoising, ScoredNumber } from "./scoringEngine";
import {
  generateCombination,
  computeAdaptiveOutsiderQuota,
  computeConformalCandidateSet,
  type CombinationStrategyOptions,
} from "./combinationGenerator";
import { computeHybridRegimeWeightsHpc } from "../wasm/lotoEngineBridge";
import { driftDetector } from "./conceptDriftDetector";
import { generateEmpiricalCalibration } from "./ticketAnalysisService";
import { PredictiveHyperparameters, getTunedHyperparameters } from "./hyperParameterTuner";
import { logger } from "../../utils/logger";
import { EnhancedMetrics } from "./metrics.types";
import { initializeLcgForDraw } from "../../utils/mathUtils";
import { detectGameRegime, calculateThermodynamicRegime, calculateShannonEntropy, calculateStatisticalBounds } from "../mathService";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import { globalCache, CACHE_TTL } from "../cache/CacheService";
import { getPrimaryInterDrawFamily, drawHasMachineNumbers, getDrawNetworkId, INTER_DRAW_NETWORKS, areDrawsInSameNetwork, normalizeDrawName } from "../../constants";
import { getLocalForensicReports } from "../postPredictionAnalysisService";

// Split module imports
import { TUNING, applyDeterministicMicroSgd, hashHistoryContent, getMedian, getStdDev } from "./microSgd";
import { resolveForensicAdjustments } from "./forensicAdjustments";
import { getStoreStateSafely, handleScenarioADegradedPrediction, tryCloudPrediction } from "./predictionScenarios";
import { finalizePredictionPayload } from "./predictionFinalize";
import { SHRINKAGE_CALIBRATION } from "./calibrationConstants";
import { calculatePoissonScores, calculateBayesianScore, calculateTemporalScores, calculateDigitalRootAnalysis, calculateResistanceScores, calculateGapVelocityScores, calculateLeaderSuccession, calculateAiIntuition, calculateFractalResonance, calculateSpatialHotSpots, calculateCoOccurrenceScores, calculateAnomalyScores, calculateHawkesExcitation, calculateTopologicalLyapunov } from '../advancedMathService';
import { calculateSpatioTemporalHawkes } from '../../utils/engine/hawkesEngine';
import {
  resolveLiveEpigenomeGuidance,
  blendWeightsWithEpigenome,
  type LiveEpigenomeGuidance,
} from './epigenomeLiveAdapter';
import { getModelDnaHistory, type ModelDnaRecord } from './modelDnaKnowledgeBase';
import { computePatternConvergenceSignal } from './patternDiscoveryService';

const TICKET_SIZE = 5;

/**
 * Interface unifiée de contexte d'exécution pour le moteur de prédiction
 */
export interface PredictionRuntimeContext {
  drawName: string;
  rawHistory: DrawResult[];
  history: DrawResult[];
  temporalDepth: number;
  validTemporalDepth: number;
  weightsToUse?: AlgoWeights;
  metrics?: EnhancedMetrics;
  symbioticContext?: SymbioticContext;
  skipTraining: boolean;
  adversarialMode: boolean;
  forcedOutsiderCount?: number | null;
  isForensicOptimized: boolean;
  useSpatioTemporalHawkes: boolean;
  useCloudEngine?: boolean;
  predictionStrategy?: PredictionStrategy;
  pipelineMode?: 'full' | 'simplified' | 'degraded';
  onProgress?: (progress: number, message: string) => void;
  preloadedForensicReports?: ForensicReport[];
  preloadedDnaLineage?: ModelDnaRecord[];
  epigenomeGuidance?: LiveEpigenomeGuidance | null;
  networkHistories?: Record<string, DrawResult[]>;
  contentHash: string;
}

const MAX_SIBLING_NETWORK_DRAWS = 60;

/**
 * Collecte de façon strictement étanche (AGENTS.md) les historiques des tirages frères
 * du MÊME réseau fermé ('hebdomadaire' ou 'quotidien') déjà disponibles dans rawHistory ou L1/L2 cache.
 */
const collectSyncSameNetworkHistories = (
  drawName: string,
  rawHistory?: DrawResult[]
): Record<string, DrawResult[]> | undefined => {
  const networkId = getDrawNetworkId(drawName);
  if (!networkId) return undefined;
  const networkConfig = INTER_DRAW_NETWORKS[networkId];
  if (!networkConfig) return undefined;

  const targetNorm = normalizeDrawName(drawName);
  const groupedFromRaw = new Map<string, DrawResult[]>();

  if (Array.isArray(rawHistory) && rawHistory.length > 0) {
    for (const d of rawHistory) {
      if (!d?.drawName) continue;
      if (!areDrawsInSameNetwork(drawName, d.drawName)) continue;
      const sibNorm = normalizeDrawName(d.drawName);
      if (!sibNorm || sibNorm === targetNorm) continue;
      const arr = groupedFromRaw.get(sibNorm) || [];
      arr.push(d);
      groupedFromRaw.set(sibNorm, arr);
    }
  }

  const out: Record<string, DrawResult[]> = {};
  for (const sibName of networkConfig.drawNames) {
    const sibNorm = normalizeDrawName(sibName);
    if (!sibNorm || sibNorm === targetNorm) continue;
    let sibHist = groupedFromRaw.get(sibNorm);
    if (!sibHist || sibHist.length === 0) {
      const sibKey = globalCache.generateKey('history', sibName);
      sibHist = globalCache.getSync<DrawResult[]>(sibKey, sibName) || undefined;
    }
    if (sibHist && sibHist.length > 0) {
      const purified = purifyHistoryForDraw(sibName, sibHist).slice(0, MAX_SIBLING_NETWORK_DRAWS);
      if (purified.length > 0) {
        out[sibName] = purified;
      }
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
};

const preloadAsyncSameNetworkHistories = async (
  drawName: string,
  existing?: Record<string, DrawResult[]>
): Promise<Record<string, DrawResult[]> | undefined> => {
  const networkId = getDrawNetworkId(drawName);
  if (!networkId) return existing;
  const networkConfig = INTER_DRAW_NETWORKS[networkId];
  if (!networkConfig) return existing;

  const targetNorm = normalizeDrawName(drawName);
  const out: Record<string, DrawResult[]> = { ...(existing || {}) };
  const missingNames = networkConfig.drawNames.filter((sibName) => {
    const sibNorm = normalizeDrawName(sibName);
    return sibNorm && sibNorm !== targetNorm && (!out[sibName] || out[sibName].length === 0);
  });

  if (missingNames.length > 0) {
    const loaded = await Promise.all(
      missingNames.map(async (sibName) => {
        try {
          const sibKey = globalCache.generateKey('history', sibName);
          const hist = await globalCache.get<DrawResult[]>(sibKey, sibName);
          if (Array.isArray(hist) && hist.length > 0) {
            return [sibName, purifyHistoryForDraw(sibName, hist).slice(0, MAX_SIBLING_NETWORK_DRAWS)] as const;
          }
        } catch {
          // Silenced cache miss
        }
        return [sibName, [] as DrawResult[]] as const;
      })
    );
    for (const [sibName, purified] of loaded) {
      if (purified.length > 0 && areDrawsInSameNetwork(drawName, sibName)) {
        out[sibName] = purified;
      }
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
};

/**
 * Mesure continue de l'excursion de régime thermodynamique ∈ [0, 1) à partir de
 * l'exposant de Hurst, de l'entropie de Shannon normalisée et de la volatilité.
 * Zéro nombre magique, 100% déterministe et différentiable.
 */
export const computeContinuousRegimeExcursion = (
  boundedHistory: DrawResult[],
  thermoInput?: { hurst: number; entropy: number; volatility: number }
): { hurst: number; entropy: number; volatility: number; excursion: number } => {
  const thermo = thermoInput || calculateThermodynamicRegime(boundedHistory);
  const hurst = Number.isFinite(thermo.hurst) ? Math.max(0.05, Math.min(0.95, thermo.hurst)) : 0.5;
  const entropy = Number.isFinite(thermo.entropy) ? Math.max(0.0, Math.min(1.0, thermo.entropy)) : 0.5;
  const volatility = Number.isFinite(thermo.volatility) ? Math.max(0.0, thermo.volatility) : 0.0;
  const excursion = Math.tanh(
    Math.hypot(2.0 * (hurst - 0.5), entropy, Math.min(1.0, volatility / 100.0))
  );
  return { hurst, entropy, volatility, excursion };
};

/**
 * Construit le contexte d'exécution d'une prédiction
 */
export const buildPredictionRequestContext = (
  drawName: string,
  rawHistory: DrawResult[],
  temporalDepth: number,
  weightsToUse?: AlgoWeights,
  metrics?: EnhancedMetrics,
  symbioticContext?: SymbioticContext,
  skipTraining: boolean = false,
  adversarialMode: boolean = false,
  forcedOutsiderCount?: number | null,
  isForensicOptimized: boolean = false,
  onProgress?: (progress: number, message: string) => void,
  preloadedForensicReports?: ForensicReport[],
  useSpatioTemporalHawkesOverride?: boolean,
  useCloudEngineOverride?: boolean,
  predictionStrategy: PredictionStrategy = 'optimal_selection',
  preloadedDnaLineage?: ModelDnaRecord[],
  networkHistories?: Record<string, DrawResult[]>,
): PredictionRuntimeContext => {
  const history = purifyHistoryForDraw(drawName, rawHistory);
  const contentHash = hashHistoryContent(history);
  const validTemporalDepth = Math.max(5, Math.min(temporalDepth, history.length));
  
  const storeDefaults = getStoreStateSafely();
  const useSpatioTemporalHawkes = useSpatioTemporalHawkesOverride ?? storeDefaults.useSpatioTemporalHawkes;
  const useCloudEngine = useCloudEngineOverride ?? storeDefaults.useCloudEngine;
  const resolvedNetworkHistories =
    networkHistories && Object.keys(networkHistories).length > 0
      ? networkHistories
      : collectSyncSameNetworkHistories(drawName, rawHistory);

  return {
    drawName,
    rawHistory,
    history,
    temporalDepth,
    validTemporalDepth,
    weightsToUse,
    metrics,
    symbioticContext,
    skipTraining,
    adversarialMode,
    forcedOutsiderCount,
    isForensicOptimized,
    useSpatioTemporalHawkes,
    useCloudEngine,
    predictionStrategy,
    onProgress,
    preloadedForensicReports,
    preloadedDnaLineage,
    networkHistories: resolvedNetworkHistories,
    contentHash,
  };
};

/**
 * Yielding function to keep the main thread fluid
 */
export const yieldToUi = async () => {
  if (typeof window !== 'undefined') {
    await new Promise(r => setTimeout(r, 0));
  }
};

/**
 * Calcul parallèle des métriques avancées
 */
import { computeAdvancedMetrics } from "./advancedMetricsCalculator";
export { computeAdvancedMetrics };

/**
 * Pipeline local modulaire de prédiction
 */
export const runLocalPredictionPipeline = async (context: PredictionRuntimeContext): Promise<Prediction> => {
  context.pipelineMode = 'full';
  context.onProgress?.(5, "Initialisation de l'ADN algorithmique...");
  initializeLcgForDraw(context.drawName);
  await yieldToUi();

  context.onProgress?.(10, "Optimisation des hyperparamètres...");
  const weights = await resolvePredictionWeights(context);
  await yieldToUi();

  context.onProgress?.(30, "Calcul des métriques avancées...");
  const advancedMetrics = await computeAdvancedMetricsBundle(context);
  await yieldToUi();

  context.onProgress?.(50, "Extraction des descripteurs de caractéristiques...");
  const features = await extractPredictionFeatures(context);
  await yieldToUi();

  context.onProgress?.(70, "Évaluation et scoring des numéros...");
  const baseScores = scorePredictionNumbers(context, features, weights, advancedMetrics);
  await yieldToUi();

  context.onProgress?.(80, "Résolution des ajustements forensiques...");
  const forensicAdjustments = await resolveForensicAdjustments(context, baseScores);
  await yieldToUi();

  context.onProgress?.(85, "Double Aveugle : Alignement avec les rapports d'autopsie...");
  const { rescored, enhancedMetrics } = rescoreWithAdjustments(context, features, weights, advancedMetrics, forensicAdjustments);
  await yieldToUi();

  context.onProgress?.(90, "Désensibilisation au bruit (PCA)...");
  const denoised = await applyPredictionDenoising(context, rescored, weights, enhancedMetrics);
  await yieldToUi();

  context.onProgress?.(95, "Formulation finale et sélection des combinaisons...");
  const { selection, candidates, marginalRuptureVectors, conformalMeta, shrinkageApplied, shrinkageFactor } =
    await selectPredictionNumbers(context, denoised, features, enhancedMetrics);
  await yieldToUi();

  context.onProgress?.(100, "Convergence de l'ADN algorithmique atteinte !");
  return await finalizePredictionPayload(
    context,
    denoised,
    selection,
    candidates,
    weights,
    enhancedMetrics,
    features,
    shrinkageApplied,
    shrinkageFactor,
    marginalRuptureVectors,
    conformalMeta
  );
};

/**
 * Pipeline local simplifié (Scénario de secours extrême)
 */
export const runLocalSimplifiedPipeline = async (context: PredictionRuntimeContext): Promise<Prediction> => {
  context.pipelineMode = 'simplified';
  context.onProgress?.(10, "Lancement du pipeline Local Simplifié...");
  await yieldToUi();
  initializeLcgForDraw(context.drawName);

  const weights = normalizeWeights(context.weightsToUse || (await getAlgoWeights(context.drawName)));

  context.onProgress?.(30, "Calcul des métriques essentielles...");
  await yieldToUi();
  const subHistory = context.history.slice(0, context.validTemporalDepth);
  const statisticalBounds = calculateStatisticalBounds(subHistory);
  
  const advancedMetrics: EnhancedMetrics = {
    statisticalBounds,
    ...(context.networkHistories ? { networkHistories: context.networkHistories } : {}),
    frequencies: subHistory.reduce((acc, draw) => {
      draw.gagnants.forEach(num => {
        acc[num] = (acc[num] || 0) + 1;
      });
      return acc;
    }, {} as Record<number, number>)
  };

  context.onProgress?.(55, "Extraction des descripteurs de caractéristiques essentiels...");
  await yieldToUi();
  const features = await extractPredictionFeatures(context);

  context.onProgress?.(75, "Évaluation essentielle des numéros...");
  await yieldToUi();
  const baseScores = calculateScores(
    features,
    weights,
    advancedMetrics,
    subHistory
  );

  context.onProgress?.(90, "Formulation finale et sélection (Mode Secours)...");
  await yieldToUi();
  const { selection, candidates, marginalRuptureVectors, conformalMeta, shrinkageApplied, shrinkageFactor } =
    await selectPredictionNumbers(context, baseScores, features, advancedMetrics);

  context.onProgress?.(100, "Calcul de secours achevé avec succès !");
  await yieldToUi();
  return await finalizePredictionPayload(
    context,
    baseScores,
    selection,
    candidates,
    weights,
    advancedMetrics,
    features,
    shrinkageApplied,
    shrinkageFactor,
    marginalRuptureVectors,
    conformalMeta
  );
};

export const resolvePredictionWeights = async (context: PredictionRuntimeContext): Promise<AlgoWeights> => {
  const boundedHistory = context.history.slice(0, context.validTemporalDepth);
  // 1. Poids de base (soit forcés, soit entraînés pour ce tirage, soit égaux par défaut)
  const initialWeights = context.weightsToUse || (await getAlgoWeights(context.drawName));

  // 2. Renforcement chronologique basé sur l'analyse de l'historique et des subsistances du tirage sélectionné
  let weights = computeChronologicalAlgoReinforcement(
    context.drawName,
    boundedHistory,
    initialWeights
  );
  
  // 3. Entraînement continu Micro-SGD propre au tirage actif (sur l'historique causal borné, sans altération des poids persistés)
  if (!context.skipTraining && boundedHistory.length >= 10) {
    const currentEntropyResult = calculateShannonEntropy(boundedHistory);
    const currentEntropy = currentEntropyResult.normalized;
    weights = await applyDeterministicMicroSgd(
      context.drawName,
      weights,
      boundedHistory,
      currentEntropy,
      undefined,
      context.useSpatioTemporalHawkes
    );
  }

  // 3bis. Stratégie Inférence Hybride : couplage continu aux poids de régime fractal/spectral HPC
  if (context.predictionStrategy === 'hybrid_inference' && boundedHistory.length >= 5) {
    const regimeStats = computeContinuousRegimeExcursion(boundedHistory);
    const weightKeys = Object.keys(initialWeights) as AlgoKey[];
    const baseArr = new Float64Array(
      weightKeys.map((k) => Number((initialWeights as Record<string, number>)[k]) || 0)
    );
    const channelTypes = new Int32Array(weightKeys.map((k) => classifyAlgoChannelType(k)));
    const hpcRes = computeHybridRegimeWeightsHpc({
      baseWeights: baseArr,
      channelTypes,
      hurst: regimeStats.hurst,
      entropyNorm: regimeStats.entropy,
      volatilityNorm: Math.min(1.0, regimeStats.volatility / 100.0),
      historyDepth: boundedHistory.length,
    });

    const normalizedChron = normalizeWeights(weights);
    const blended = { ...normalizedChron } as AlgoWeights;
    const alpha = regimeStats.excursion;
    weightKeys.forEach((k, idx) => {
      const chronW = Number((normalizedChron as Record<string, number>)[k]) || 0;
      const hybridW = Number(hpcRes.optimizedWeights[idx]);
      const safeHybridW = Number.isFinite(hybridW) ? hybridW : chronW;
      (blended as Record<string, number>)[k] = (1.0 - alpha) * chronW + alpha * safeHybridW;
    });
    weights = blended;
  }

  // 4. Règle d'or : Les noms de tirage qui n'ont pas de numéro machines ne doivent pas avoir l'algorithme "Transfert Machine"
  const hasMachine = drawHasMachineNumbers(context.drawName, boundedHistory);
  if (!hasMachine) {
    (weights as any)[AlgoKey.MACHINE_TRANSFER] = 0.0;
  }
  const baseNormalized = normalizeWeights(weights);

  // 5. Régulation causale EpiGenome-SQ (Empirical-Bayes + épistasie causale + détections d'intégrité)
  const epiGuidance = await resolveLiveEpigenomeGuidance({
    drawName: context.drawName,
    history: boundedHistory,
    baseWeights: baseNormalized,
    preloadedForensicReports: context.preloadedForensicReports,
    preloadedDnaLineage: context.preloadedDnaLineage,
  });
  context.epigenomeGuidance = epiGuidance;

  return blendWeightsWithEpigenome(baseNormalized, epiGuidance, hasMachine);
};

export const computeAdvancedMetricsBundle = async (context: PredictionRuntimeContext): Promise<EnhancedMetrics> => {
  const hyperparams = await getTunedHyperparameters(context.drawName);
  const computed = await computeAdvancedMetrics(
    context.history.slice(0, context.validTemporalDepth),
    context.drawName,
    { hawkesDecay: hyperparams.hawkesDecay, gapVelocityWeight: hyperparams.gapVelocityWeight },
    context.useSpatioTemporalHawkes,
    context.metrics
  );
  if (context.epigenomeGuidance?.scoringContext) {
    computed.epigenomeContext = context.epigenomeGuidance.scoringContext;
  }
  if (context.networkHistories && Object.keys(context.networkHistories).length > 0) {
    computed.networkHistories = context.networkHistories;
  }
  return computed;
};

export const extractPredictionFeatures = async (context: PredictionRuntimeContext) => {
  return await extractFeatures(
    context.drawName,
    context.history.slice(0, context.validTemporalDepth),
    context.validTemporalDepth
  );
};

export const scorePredictionNumbers = (
  context: PredictionRuntimeContext,
  features: ExtractedFeatures,
  weights: AlgoWeights,
  advancedMetrics: EnhancedMetrics
) => {
  return calculateScores(
    features,
    weights,
    advancedMetrics,
    context.history.slice(0, context.validTemporalDepth),
    0.90,
    context.drawName
  );
};

export const rescoreWithAdjustments = (
  context: PredictionRuntimeContext,
  features: ExtractedFeatures,
  weights: AlgoWeights,
  advancedMetrics: EnhancedMetrics,
  forensicAdjustments: {
    recentReports: ForensicReport[];
    proximityScores: Record<number, number>;
    missedScores: Record<number, number>;
    driftScores: Record<number, number>;
    dynamicWeightModifiers: Record<number, Partial<Record<string, number>>>;
    oracleDriftMap: Record<string, number>;
  }
): { rescored: ScoredNumber[]; enhancedMetrics: EnhancedMetrics } => {
  const boundedHistory = context.history.slice(0, context.validTemporalDepth);
  const mergedModifiers: Record<number, Partial<Record<string, number>>> = {};
  for (const [k, v] of Object.entries(forensicAdjustments.dynamicWeightModifiers || {})) {
    mergedModifiers[Number(k)] = { ...(v || {}) };
  }

  // Signal multi-cycles Stouffer (rétracté par crédibilité EB FDR -> neutre 0 sous bruit pur)
  const patternSignal = computePatternConvergenceSignal(context.drawName, boundedHistory);
  if (patternSignal.maxCredibility > 0) {
    const channelNorm = Math.max(1, Object.keys(AlgoKey).length);
    for (let n = 1; n <= 90; n++) {
      const mod = patternSignal.modifiersByBall[n] || 0;
      if (mod !== 0) {
        if (!mergedModifiers[n]) mergedModifiers[n] = {};
        const delta = mod / Math.sqrt(channelNorm);
        mergedModifiers[n][AlgoKey.SEQUENCE_PATTERN] =
          (mergedModifiers[n][AlgoKey.SEQUENCE_PATTERN] || 0) + delta;
        mergedModifiers[n][AlgoKey.AFFINITY] =
          (mergedModifiers[n][AlgoKey.AFFINITY] || 0) + delta;
      }
    }
  }

  const enhancedMetrics: EnhancedMetrics = {
    ...advancedMetrics,
    proximityDiagnostic: forensicAdjustments.proximityScores,
    missedModulator: forensicAdjustments.missedScores,
    driftCorrection: forensicAdjustments.driftScores,
    symbioticClusters: {},
    entropyRegime: {},
    anomalyDetection: (advancedMetrics.anomaly as Record<number, number> | undefined) || {},
    symbioticContext: context.symbioticContext,
    dynamicWeightModifiers: mergedModifiers,
    epigenomeContext:
      advancedMetrics.epigenomeContext ?? context.epigenomeGuidance?.scoringContext ?? null,
  };

  const rescored = calculateScores(
    features,
    weights,
    enhancedMetrics,
    boundedHistory,
    0.90,
    context.drawName
  );

  return { rescored, enhancedMetrics };
};

export const applyPredictionDenoising = async (
  context: PredictionRuntimeContext,
  rescored: ScoredNumber[],
  weights: AlgoWeights,
  enhancedMetrics: EnhancedMetrics
): Promise<ScoredNumber[]> => {
  let regimePreservationFactor = 0.0;
  if (context.predictionStrategy === 'hybrid_inference') {
    const boundedHistory = context.history.slice(0, context.validTemporalDepth);
    const { excursion } = computeContinuousRegimeExcursion(boundedHistory);
    regimePreservationFactor = excursion / Math.SQRT2;
  }
  return await applyPCADenoising(rescored, weights, enhancedMetrics, 0.90, regimePreservationFactor);
};

export const selectPredictionNumbers = async (
  context: PredictionRuntimeContext,
  denoisedScores: ScoredNumber[],
  features: ExtractedFeatures,
  enhancedMetrics?: EnhancedMetrics
): Promise<{
  selection: number[];
  candidates: number[];
  marginalRuptureVectors: MarginalRuptureVector[];
  conformalMeta: ConformalRuptureMeta;
  shrinkageApplied: boolean;
  shrinkageFactor: number;
}> => {
  const sortedScores = [...denoisedScores].sort((a, b) => b.score - a.score);
  
  // --- CALIBRAGE DIFFÉRENTIABLE DU FACTEUR DE SHRINKAGE (ZÉRO NOMBRE MAGIQUE) ---
  // Calcul continu de la dispersion (moyenne, écart-type et coefficient de variation) sur l'ensemble des 90 numéros
  const nScores = sortedScores.length;
  let sumScores = 0;
  for (let i = 0; i < nScores; i++) {
    sumScores += sortedScores[i].score;
  }
  const meanScore = sumScores / Math.max(1, nScores);
  
  let sumSqDiff = 0;
  for (let i = 0; i < nScores; i++) {
    sumSqDiff += Math.pow(sortedScores[i].score - meanScore, 2);
  }
  const stdDevScore = Math.sqrt(sumSqDiff / Math.max(1, nScores));
  const cvScore = stdDevScore / (meanScore + 1e-6);

  // Fonction sigmoïdale continue de shrinkage : le facteur varie entre FACTOR_FLOOR et 1.00
  // selon la clarté du signal (CV des scores). Lorsque les scores sont plats/indécis (faible
  // CV), le facteur se contracte continûment vers FACTOR_FLOOR.
  // Constantes centralisées et documentées dans calibrationConstants.SHRINKAGE_CALIBRATION.
  const shrinkageSigmoid = 1.0 / (1.0 + Math.exp(-SHRINKAGE_CALIBRATION.SIGMOID_STEEPNESS * (cvScore - SHRINKAGE_CALIBRATION.CV_MIDPOINT)));
  const shrinkageFactor = parseFloat((SHRINKAGE_CALIBRATION.FACTOR_FLOOR + SHRINKAGE_CALIBRATION.FACTOR_SPAN * shrinkageSigmoid).toFixed(4));
  const shrinkageApplied = shrinkageFactor < SHRINKAGE_CALIBRATION.APPLIED_THRESHOLD;

  if (shrinkageApplied) {
    logger.info(
      { meanScore: parseFloat(meanScore.toFixed(2)), stdDevScore: parseFloat(stdDevScore.toFixed(2)), cvScore: parseFloat(cvScore.toFixed(4)), shrinkageFactor },
      "[predictionOrchestrator] Instabilité/Tension des scores détectée. Application d'un shrinkage continu différentiable."
    );
    // Vrai shrinkage empirique de James-Stein vers la moyenne : s' = μ + f · (s - μ)
    sortedScores.forEach(s => {
      s.score = meanScore + shrinkageFactor * (s.score - meanScore);
    });
    sortedScores.sort((a, b) => b.score - a.score);
  }

  // --- DÉTECTION DYNAMIQUE DU RÉGIME DE JEU (RÉGULATION THERMODYNAMIQUE & DIVERGENCE JENSEN-SHANNON / WASSERSTEIN) ---
  const boundedHistory = context.validTemporalDepth 
    ? context.history.slice(0, context.validTemporalDepth)
    : context.history;
  const thermoRegime = calculateThermodynamicRegime(boundedHistory);
  const structuralDrift = driftDetector.evaluateStructuralDrift(boundedHistory, context.drawName);
  const empiricalCalibration = generateEmpiricalCalibration(
    boundedHistory, 
    thermoRegime.hurst, 
    thermoRegime.entropy
  );
  
  const regimeStats = computeContinuousRegimeExcursion(boundedHistory, thermoRegime);
  const effectiveDriftConfidencePct = Math.max(
    structuralDrift.confidence,
    context.epigenomeGuidance?.epigenomeDriftConfidencePct ?? 0
  );
  const baseAdaptiveOutsiders = computeAdaptiveOutsiderQuota(
    thermoRegime.continuousOutsiderCount,
    thermoRegime.entropy,
    thermoRegime.hurst,
    effectiveDriftConfidencePct
  );

  const outsiderCount =
    typeof context.forcedOutsiderCount === "number" && Number.isFinite(context.forcedOutsiderCount)
      ? Math.max(0, Math.min(TICKET_SIZE, Math.round(context.forcedOutsiderCount)))
      : context.predictionStrategy === 'hybrid_inference'
        ? parseFloat(
            Math.min(
              TICKET_SIZE - 1,
              baseAdaptiveOutsiders * (1.0 + regimeStats.excursion / Math.sqrt(TICKET_SIZE))
            ).toFixed(4)
          )
        : baseAdaptiveOutsiders;

  const regimeStateNormalized = Math.max(0, Math.min(1,
    (thermoRegime.thermodynamicIndex + thermoRegime.entropy + thermoRegime.volatility / 100.0) / 3.0
  ));

  const strategyOptions: CombinationStrategyOptions | undefined =
    context.predictionStrategy === 'hybrid_inference'
      ? {
          strategy: 'hybrid_inference',
          equilibriumGain: Math.exp(-regimeStats.excursion / Math.sqrt(TICKET_SIZE)),
          diversityGain: 1.0 + regimeStats.excursion,
          outsiderPenaltyGain: 1.0 + regimeStats.excursion / Math.SQRT2,
          explorationBoost: 1.0 + regimeStats.excursion,
          strategyTag: 'hybrid_inference',
        }
      : undefined;

  const selection = await generateCombination(
    sortedScores,
    features.affinityMap,
    empiricalCalibration,
    outsiderCount,
    boundedHistory[0]?.gagnants,
    regimeStateNormalized,
    thermoRegime.hurst,
    strategyOptions
  );

  const breakdownsMap = new Map<number, ScoreBreakdown>();
  sortedScores.forEach((s) => {
    if (s.breakdown) breakdownsMap.set(s.num, s.breakdown);
  });

  const conformalSet = computeConformalCandidateSet(
    sortedScores,
    selection,
    thermoRegime.entropy,
    thermoRegime.hurst,
    effectiveDriftConfidencePct,
    {
      affinityMap: features.affinityMap,
      gapsMap: features.gapsMap,
      hawkesMap: enhancedMetrics?.hawkes as Record<number, number> | undefined,
      breakdownsMap,
    }
  );
  const candidates = conformalSet.candidates;

  return {
    selection,
    candidates,
    marginalRuptureVectors: conformalSet.candidateDetails,
    conformalMeta: conformalSet.meta,
    shrinkageApplied,
    shrinkageFactor,
  };
};

/**
 * Generates a short, fast FNV-1a hash of weights to avoid long JSON.stringify keys
 */
export const hashWeights = (weights?: AlgoWeights): string => {
  if (!weights) return "def";
  const keys = Object.keys(weights).sort();
  let h = 0x811c9dc5;
  for (const k of keys) {
    const val = (weights as Record<string, number>)[k];
    if (val !== undefined && val !== 0) {
      const s = `${k}:${Math.round(val * 10000)}`;
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
      }
    }
  }
  return (h >>> 0).toString(16);
};

interface PendingWorkerTask {
  resolve: (result: Prediction) => void;
  reject: (err: Error) => void;
  timeoutId: ReturnType<typeof setTimeout>;
  onProgress?: (progress: number, message: string) => void;
}

let activePredictionWorker: Worker | null = null;
const pendingWorkerTasks = new Map<string, PendingWorkerTask>();

let workerTaskSequence = 0;
const getOrCreatePredictionWorker = (): Worker => {
  if (!activePredictionWorker) {
    activePredictionWorker = new Worker(
      new URL("../workers/prediction.worker.ts", import.meta.url),
      { type: "module" }
    );

    activePredictionWorker.onmessage = (e: MessageEvent) => {
      const { taskId, success, result, error, isProgress, progress, message } = e.data;
      const pending = pendingWorkerTasks.get(taskId);
      if (!pending) return;

      if (isProgress) {
        pending.onProgress?.(progress, message);
        return;
      }

      clearTimeout(pending.timeoutId);
      pendingWorkerTasks.delete(taskId);

      if (success) {
        pending.resolve(result);
      } else {
        pending.reject(new Error(error || "Erreur inconnue du worker de prédiction"));
      }
    };

    activePredictionWorker.onerror = (err: ErrorEvent | Event) => {
      const errorMsg = (err as ErrorEvent)?.message || "Web Worker de prédiction a rencontré une erreur fatale";
      logger.error(
        { 
          message: (err as ErrorEvent)?.message,
          filename: (err as ErrorEvent)?.filename,
          lineno: (err as ErrorEvent)?.lineno,
          colno: (err as ErrorEvent)?.colno,
          type: err.type,
        },
        "[predictionOrchestrator] Web Worker error, réinitialisation de l'instance de worker"
      );
      for (const [, pending] of pendingWorkerTasks.entries()) {
        clearTimeout(pending.timeoutId);
        pending.reject(new Error(errorMsg));
      }
      pendingWorkerTasks.clear();
      if (activePredictionWorker) {
        activePredictionWorker.terminate();
        activePredictionWorker = null;
      }
    };
  }
  return activePredictionWorker;
};

const runLocalPredictionViaWorker = async (
  context: PredictionRuntimeContext
): Promise<Prediction> => {
  if (typeof Worker !== "undefined") {
    // Pré-résolution sur le thread principal pour éviter tout accès IDB/Réseau bloquant dans le Web Worker
    const [resolvedWeights, resolvedReports, resolvedLineage, resolvedNetworkHistories] = await Promise.all([
      context.weightsToUse ? Promise.resolve(context.weightsToUse) : getAlgoWeights(context.drawName),
      context.preloadedForensicReports
        ? Promise.resolve(context.preloadedForensicReports)
        : getLocalForensicReports().catch(() => [] as ForensicReport[]),
      context.preloadedDnaLineage
        ? Promise.resolve(context.preloadedDnaLineage)
        : getModelDnaHistory(context.drawName, 40).catch(() => [] as ModelDnaRecord[]),
      preloadAsyncSameNetworkHistories(context.drawName, context.networkHistories),
    ]);

    return new Promise<Prediction>((resolve, reject) => {
      try {
        const worker = getOrCreatePredictionWorker();
        workerTaskSequence = (workerTaskSequence + 1) % 1000000;
        const taskId = `MASTER_${Date.now()}_${workerTaskSequence}`;

        const timeoutId = setTimeout(() => {
          pendingWorkerTasks.delete(taskId);
          if (activePredictionWorker) {
            activePredictionWorker.terminate();
            activePredictionWorker = null;
          }
          reject(new Error("Timeout du Web Worker de prédiction locale"));
        // Timeout adaptatif : base 30s + 100ms par tirage, plafonné à 90s
        }, Math.min(90000, 30000 + context.history.length * 100));

        pendingWorkerTasks.set(taskId, {
          resolve,
          reject,
          timeoutId,
          onProgress: context.onProgress,
        });

        const packed = packHistory(context.history as any);
        const payload = {
          taskId,
          type: "master",
          drawName: context.drawName,
          historyBuffer: packed.historyBuffer,
          drawCount: packed.drawCount,
          winningCount: packed.winningCount,
          totalCols: packed.totalCols,
          dates: packed.dates,
          drawNames: packed.drawNames,
          ids: packed.ids,
          temporalDepth: context.temporalDepth,
          weightsToUse: resolvedWeights,
          metrics: context.metrics,
          symbioticContext: context.symbioticContext,
          skipTraining: context.skipTraining,
          adversarialMode: context.adversarialMode,
          forcedOutsiderCount: context.forcedOutsiderCount,
          isForensicOptimized: context.isForensicOptimized,
          useSpatioTemporalHawkes: context.useSpatioTemporalHawkes ?? true,
          preloadedForensicReports: resolvedReports,
          preloadedDnaLineage: resolvedLineage,
          networkHistories: resolvedNetworkHistories,
          predictionStrategy: context.predictionStrategy ?? 'optimal_selection'
        };

        try {
          const transferList: Transferable[] = [];
          if (packed.historyBuffer && (typeof SharedArrayBuffer === 'undefined' || !(packed.historyBuffer instanceof SharedArrayBuffer))) {
            transferList.push(packed.historyBuffer);
          }
          worker.postMessage(payload, transferList);
        } catch (cloneErr) {
          // Fallback sans transfert direct d'ArrayBuffer si déjà détaché
          worker.postMessage({
            ...payload,
            historyBuffer: undefined,
            history: context.history,
          });
        }
      } catch (workerError) {
        reject(workerError);
      }
    });
  } else {
    throw new Error("Web Worker non supporté dans cet environnement");
  }
};

export const generateMasterPrediction = async (
  drawName: string,
  rawHistory: DrawResult[],
  temporalDepth: number,
  weightsToUse?: AlgoWeights,
  metrics?: EnhancedMetrics,
  symbioticContext?: SymbioticContext,
  skipTraining: boolean = false,
  adversarialMode: boolean = false,
  forcedOutsiderCount?: number | null,
  isForensicOptimized: boolean = false,
  onProgress?: (progress: number, message: string) => void,
  preloadedForensicReports?: ForensicReport[],
  useSpatioTemporalHawkesOverride?: boolean,
  useCloudEngineOverride?: boolean,
  predictionStrategy: PredictionStrategy = 'optimal_selection',
): Promise<Prediction> => {
  const context = buildPredictionRequestContext(
    drawName,
    rawHistory,
    temporalDepth,
    weightsToUse,
    metrics,
    symbioticContext,
    skipTraining,
    adversarialMode,
    forcedOutsiderCount,
    isForensicOptimized,
    onProgress,
    preloadedForensicReports,
    useSpatioTemporalHawkesOverride,
    useCloudEngineOverride,
    predictionStrategy
  );

  // ZÉRO DONNÉE SIMULÉE : Refus strict du calcul si aucun tirage réel n'est disponible
  if (context.history.length === 0) {
    throw new Error(`Inférence refusée pour '${context.drawName}' : aucun tirage réel n'est disponible en base locale. Synchronisation requise.`);
  }

  // SCÉNARIO A — Dataset insuffisant (Moins de 12 tirages)
  if (context.history.length < 12) {
    return handleScenarioADegradedPrediction(context);
  }

  const weightsHash = hashWeights(context.weightsToUse);
  const family = getPrimaryInterDrawFamily(context.drawName);
  const familyId = family ? family.id : "isolated";
  const engineType = context.useCloudEngine ? "cloud" : "oracle_base";
  const resolvedStrategy = context.predictionStrategy ?? 'optimal_selection';
  const resolvedOutsiderKey =
    typeof context.forcedOutsiderCount === "number" && Number.isFinite(context.forcedOutsiderCount)
      ? Math.max(0, Math.min(TICKET_SIZE, Math.round(context.forcedOutsiderCount)))
      : "auto";
  const keyParams = `${engineType}_strat_${resolvedStrategy}_fam_${familyId}_${context.history.length}_${context.contentHash}_w_${weightsHash}_adv_${context.adversarialMode}_outsider_${resolvedOutsiderKey}_depth_${context.temporalDepth}_forensic_${context.isForensicOptimized}_hawkes_${context.useSpatioTemporalHawkes}`;
  const cacheKey = globalCache.generateKey('prediction', context.drawName, keyParams);

  return globalCache.getOrCompute(
    cacheKey,
    async () => {
      // PHASE 1 — Moteur Local 100% Client (Rust WASM / Web Worker)
      // Conforme à l'architecture Supabase DB Pure (Zéro calcul distant)
      try {
        context.onProgress?.(25, "Lancement du pipeline Local Complet...");
        if (typeof Worker !== "undefined") {
          try {
            return await runLocalPredictionViaWorker(context);
          } catch (workerErr) {
            logger.error(
              { drawName: context.drawName, error: workerErr instanceof Error ? workerErr.message : String(workerErr) },
              "[predictionOrchestrator] Échec du Web Worker de prédiction locale. AUCUN basculement sur le thread principal pour éviter les freezes."
            );
            throw workerErr;
          }
        } else {
            logger.warn("[predictionOrchestrator] Web Workers non supportés, passage direct au Local Simplifié.");
            throw new Error("Web Workers non supportés");
        }
      } catch (e) {
        logger.error(
          { drawName: context.drawName, error: e instanceof Error ? e.message : String(e) },
          "[predictionOrchestrator] Échec analytique du Local Complet. Tentative de secours via Local Simplifié."
        );
      }

      // PHASE 3 — Local Simplifié
      try {
        context.onProgress?.(60, "Exécution du pipeline Local Simplifié (Mode Secours)...");
        return await runLocalSimplifiedPipeline(context);
      } catch (e) {
        logger.error(
          { drawName: context.drawName, error: e instanceof Error ? e.message : String(e) },
          "[predictionOrchestrator] Échec critique du Local Simplifié. Repli final sur la Réponse Prudente Dégradée."
        );
      }

      // PHASE 4 — Réponse Prudente Dégradée
      return handleScenarioADegradedPrediction(context);
    },
    CACHE_TTL.MEDIUM,
    context.drawName
  );
};

/**
 * Version rétro-compatible de l'orchestration locale pure (exécutée par les Web Workers)
 */
export const generateMasterPredictionCore = async (
  drawName: string,
  history: DrawResult[],
  temporalDepth: number,
  weightsToUse?: AlgoWeights,
  metrics?: EnhancedMetrics,
  symbioticContext?: SymbioticContext,
  skipTraining: boolean = false,
  adversarialMode: boolean = false,
  forcedOutsiderCount?: number | null,
  isForensicOptimized: boolean = false,
  useSpatioTemporalHawkes: boolean = true,
  onProgress?: (progress: number, message: string) => void,
  preloadedForensicReports?: ForensicReport[],
  predictionStrategy: PredictionStrategy = 'optimal_selection',
  preloadedDnaLineage?: ModelDnaRecord[],
  networkHistories?: Record<string, DrawResult[]>,
): Promise<Prediction> => {
  const context = buildPredictionRequestContext(
    drawName,
    history,
    temporalDepth,
    weightsToUse,
    metrics,
    symbioticContext,
    skipTraining,
    adversarialMode,
    forcedOutsiderCount,
    isForensicOptimized,
    onProgress,
    preloadedForensicReports,
    undefined,
    undefined,
    predictionStrategy,
    preloadedDnaLineage,
    networkHistories
  );
  context.useSpatioTemporalHawkes = useSpatioTemporalHawkes;

  if (context.history.length === 0) {
    throw new Error(`Inférence refusée pour '${context.drawName}' : aucun tirage réel n'est disponible en base locale. Synchronisation requise.`);
  }

  if (context.history.length < 12) {
    return handleScenarioADegradedPrediction(context);
  }

  return await runLocalPredictionPipeline(context);
};

export {
  runNativePredictionHpc,
  runNative25GenePredictionHpc,
  analyzeDrawHistoryHpc,
  generateDiversifiedPortfolioHpc,
  type NativePredictionResultHpc,
  type Native25GenePredictionResultHpc,
  type PriorAnalysisReportHpc,
  type PredictionPortfolioHpc,
} from "../wasm/lotoEngineBridge";

/**
 * Exécute l'inférence ultra-rapide 100% native Rust Core (WASM / Miroir 25 gènes).
 * Respecte strictement la règle zéro-machine (Fortune Thursday) et l'intégralité des 25 poids.
 */
export const runNativeRustPrediction = async (
  drawName: string,
  history: DrawResult[],
  weights?: AlgoWeights
): Promise<import("../wasm/lotoEngineBridge").Native25GenePredictionResultHpc> => {
  const winCols = 5;
  const flatWinners = new Uint8Array(history.length * winCols);
  const flatMachine = new Uint8Array(history.length * winCols);
  let hasMachineHistory = false;

  for (let d = 0; d < history.length; d++) {
    const g = history[d].gagnants || [];
    const m = history[d].machine || [];
    const offset = d * winCols;
    for (let c = 0; c < winCols; c++) {
      flatWinners[offset + c] = g[c] || 0;
      const macVal = m[c] || 0;
      flatMachine[offset + c] = macVal;
      if (macVal > 0) hasMachineHistory = true;
    }
  }

  const resolvedWeights = weights || (await getAlgoWeights(drawName));
  const { runNative25GenePredictionHpc } = await import("../wasm/lotoEngineBridge");
  return runNative25GenePredictionHpc({
    drawName,
    flatWinners,
    flatMachine: hasMachineHistory ? flatMachine : undefined,
    numDraws: history.length,
    weights: resolvedWeights,
    hasMachineHistory,
  });
};

import { packHistory } from '../workers/zeroCopy';
import { DrawResult, Prediction, AlgoWeights, SymbioticContext, ForensicReport, MarginalRuptureVector, ConformalRuptureMeta } from "../../types";
import { AlgoKey, DEFAULT_ALGO_WEIGHTS, PredictionStrategy, RETIRED_ALGO_WEIGHT_KEYS, classifyAlgoChannelType, ScoreBreakdown } from "../../shared/prediction.types";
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
import { drawHasMachineNumbers } from "../../constants";
import { getLocalForensicReports } from "../postPredictionAnalysisService";

// Split module imports
import { TUNING, applyDeterministicMicroSgd, hashHistoryContent, getMedian, getStdDev } from "./microSgd";
import {
  resolveForensicAdjustments,
  hasNonZeroForensicAdjustments,
  hasNonZeroDynamicModifiers,
} from "./forensicAdjustments";
import { getStoreStateSafely, handleScenarioADegradedPrediction, tryCloudPrediction } from "./predictionScenarios";
import {
  calibrateAndShrinkBeforeSelection,
  computeContinuousRegimeExcursion,
  finalizePredictionPayload,
  precalibrateWeightsWithOofStacking,
  blendRankingScoresWithCalibratedProbability,
  type PreSelectionCalibrationResult,
} from "./predictionFinalize";
export { computeContinuousRegimeExcursion };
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

export const TICKET_SIZE = 5;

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
  contentHash: string;
}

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
): PredictionRuntimeContext => {
  const history = purifyHistoryForDraw(drawName, rawHistory);
  const contentHash = hashHistoryContent(history);
  const validTemporalDepth = Math.max(5, Math.min(temporalDepth, history.length));
  
  const storeDefaults = getStoreStateSafely();
  const useSpatioTemporalHawkes = useSpatioTemporalHawkesOverride ?? storeDefaults.useSpatioTemporalHawkes;
  const useCloudEngine = useCloudEngineOverride ?? storeDefaults.useCloudEngine;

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
  const baseWeights = await resolvePredictionWeights(context);
  await yieldToUi();

  context.onProgress?.(20, "Calibration OOF & pondération bayésienne des 24 canaux...");
  const boundedHistory = context.history.slice(0, context.validTemporalDepth);
  const oofPrecal = precalibrateWeightsWithOofStacking(context.drawName, boundedHistory, baseWeights);
  const weights = oofPrecal.tunedWeights;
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
  const { rescored, enhancedMetrics } = rescoreWithAdjustments(
    context,
    features,
    weights,
    advancedMetrics,
    forensicAdjustments,
    baseScores
  );
  await yieldToUi();

  context.onProgress?.(88, "Désensibilisation au bruit (PCA)...");
  const denoised = await applyPredictionDenoising(context, rescored, weights, enhancedMetrics);
  await yieldToUi();

  context.onProgress?.(92, "Calibration Platt & Shrinkage Empirical-Bayes...");
  const calibration = await calibrateAndShrinkBeforeSelection(context, denoised, weights, oofPrecal);
  await yieldToUi();

  context.onProgress?.(96, "Formulation finale et sélection des combinaisons...");
  const { selection, candidates, marginalRuptureVectors, conformalMeta, shrinkageApplied, shrinkageFactor } =
    await selectPredictionNumbers(context, calibration.calibratedScores, features, enhancedMetrics, calibration);
  await yieldToUi();

  context.onProgress?.(100, "Convergence de l'ADN algorithmique atteinte !");
  return await finalizePredictionPayload(
    context,
    calibration.calibratedScores,
    selection,
    candidates,
    weights,
    enhancedMetrics,
    features,
    shrinkageApplied,
    shrinkageFactor,
    marginalRuptureVectors,
    conformalMeta,
    calibration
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

  const baseWeights = normalizeWeights(context.weightsToUse || (await getAlgoWeights(context.drawName)));

  context.onProgress?.(30, "Calcul des métriques essentielles...");
  await yieldToUi();
  const subHistory = context.history.slice(0, context.validTemporalDepth);
  const oofPrecal = precalibrateWeightsWithOofStacking(context.drawName, subHistory, baseWeights);
  const weights = oofPrecal.tunedWeights;
  const statisticalBounds = calculateStatisticalBounds(subHistory);
  
  const advancedMetrics: EnhancedMetrics = {
    statisticalBounds,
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

  context.onProgress?.(85, "Calibration Platt & Shrinkage Empirical-Bayes...");
  await yieldToUi();
  const calibration = await calibrateAndShrinkBeforeSelection(context, baseScores, weights, oofPrecal);

  context.onProgress?.(92, "Formulation finale et sélection (Mode Secours)...");
  await yieldToUi();
  const { selection, candidates, marginalRuptureVectors, conformalMeta, shrinkageApplied, shrinkageFactor } =
    await selectPredictionNumbers(context, calibration.calibratedScores, features, advancedMetrics, calibration);

  context.onProgress?.(100, "Calcul de secours achevé avec succès !");
  await yieldToUi();
  return await finalizePredictionPayload(
    context,
    calibration.calibratedScores,
    selection,
    candidates,
    weights,
    advancedMetrics,
    features,
    shrinkageApplied,
    shrinkageFactor,
    marginalRuptureVectors,
    conformalMeta,
    calibration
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

  // 3bis. Règle d'or vérifiée AVANT l'allocation de régime hybride :
  // exclure les clés retirées et MACHINE_TRANSFER (si tirage sans machine) pour éviter
  // toute résurrection via floorW ou distorsion de l'horizon effectif k * ln(90).
  const hasMachine = drawHasMachineNumbers(context.drawName, boundedHistory);

  // 3ter. Stratégie Inférence Hybride : couplage continu aux poids de régime fractal/spectral HPC
  if (context.predictionStrategy === 'hybrid_inference' && boundedHistory.length >= 5) {
    const regimeStats = computeContinuousRegimeExcursion(boundedHistory);
    const retiredSet = new Set<string>(RETIRED_ALGO_WEIGHT_KEYS);
    const rawChronFiltered = { ...weights } as Record<string, number>;
    for (const rk of RETIRED_ALGO_WEIGHT_KEYS) rawChronFiltered[rk] = 0.0;
    if (!hasMachine) rawChronFiltered[AlgoKey.MACHINE_TRANSFER] = 0.0;
    const normalizedChron = normalizeWeights(rawChronFiltered as AlgoWeights);

    const activeWeightKeys = (Object.keys(initialWeights) as AlgoKey[]).filter(
      (k) => !retiredSet.has(k) && (hasMachine || k !== AlgoKey.MACHINE_TRANSFER)
    );
    const rawBaseSum = activeWeightKeys.reduce(
      (acc, k) => acc + Math.max(0, Number((initialWeights as Record<string, number>)[k]) || 0),
      0
    );
    const baseArr = new Float64Array(
      activeWeightKeys.map((k) => {
        if (rawBaseSum > 0) {
          return Math.max(0, Number((initialWeights as Record<string, number>)[k]) || 0) / rawBaseSum;
        }
        return Math.max(0, Number((normalizedChron as Record<string, number>)[k]) || 0);
      })
    );
    const channelTypes = new Int32Array(activeWeightKeys.map((k) => classifyAlgoChannelType(k)));
    const hpcRes = computeHybridRegimeWeightsHpc({
      baseWeights: baseArr,
      channelTypes,
      hurst: regimeStats.hurst,
      entropyNorm: regimeStats.entropy,
      volatilityNorm: Math.min(1.0, regimeStats.volatility / 100.0),
      historyDepth: boundedHistory.length,
    });

    const blended = { ...normalizedChron } as AlgoWeights;
    const alpha = regimeStats.excursion;
    activeWeightKeys.forEach((k, idx) => {
      const chronW = Number((normalizedChron as Record<string, number>)[k]) || 0;
      const hybridW = Number(hpcRes.optimizedWeights[idx]);
      const safeHybridW = Number.isFinite(hybridW) ? hybridW : chronW;
      (blended as Record<string, number>)[k] = (1.0 - alpha) * chronW + alpha * safeHybridW;
    });
    for (const rk of RETIRED_ALGO_WEIGHT_KEYS) (blended as Record<string, number>)[rk] = 0.0;
    if (!hasMachine) (blended as Record<string, number>)[AlgoKey.MACHINE_TRANSFER] = 0.0;
    weights = blended;
  }

  // 4. Règle d'or : Les noms de tirage qui n'ont pas de numéro machines ne doivent pas avoir l'algorithme "Transfert Machine"
  if (!hasMachine) {
    weights = { ...weights, [AlgoKey.MACHINE_TRANSFER]: 0.0 };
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
  const anomalyDetection =
    computed.anomalyDetection ??
    (computed.anomaly as Record<number, number> | undefined) ??
    {};
  const epigenomeContext =
    computed.epigenomeContext ?? context.epigenomeGuidance?.scoringContext ?? null;
  if (
    computed.anomalyDetection !== anomalyDetection ||
    (computed.epigenomeContext ?? null) !== epigenomeContext
  ) {
    return {
      ...computed,
      anomalyDetection,
      epigenomeContext,
    };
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
  },
  baseScores?: ScoredNumber[]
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

  const anomalyDetection =
    advancedMetrics.anomalyDetection ??
    (advancedMetrics.anomaly as Record<number, number> | undefined) ??
    {};
  const epigenomeContext =
    advancedMetrics.epigenomeContext ?? context.epigenomeGuidance?.scoringContext ?? null;

  const enhancedMetrics: EnhancedMetrics = {
    ...advancedMetrics,
    proximityDiagnostic: forensicAdjustments.proximityScores,
    missedModulator: forensicAdjustments.missedScores,
    driftCorrection: forensicAdjustments.driftScores,
    symbioticClusters: {},
    entropyRegime: {},
    anomalyDetection,
    symbioticContext: context.symbioticContext,
    dynamicWeightModifiers: mergedModifiers,
    epigenomeContext,
  };

  // Court-circuit sans perte mathématique : lorsque ni l'ajustement forensique ni la
  // convergence multi-cycles n'introduisent de delta et que anomalyDetection/epigenomeContext
  // étaient déjà alignés lors du premier scoring, calculateScores est déterministiquement identique.
  const canReuseBaseScores =
    Array.isArray(baseScores) &&
    baseScores.length > 0 &&
    !hasNonZeroForensicAdjustments(forensicAdjustments) &&
    !hasNonZeroDynamicModifiers(mergedModifiers) &&
    advancedMetrics.anomalyDetection === anomalyDetection &&
    (advancedMetrics.epigenomeContext ?? null) === epigenomeContext;

  const rescored = canReuseBaseScores
    ? baseScores
    : calculateScores(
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
  enhancedMetrics?: EnhancedMetrics,
  precomputedCalibration?: PreSelectionCalibrationResult
): Promise<{
  selection: number[];
  candidates: number[];
  marginalRuptureVectors: MarginalRuptureVector[];
  conformalMeta: ConformalRuptureMeta;
  shrinkageApplied: boolean;
  shrinkageFactor: number;
}> => {
  let sortedScores: ScoredNumber[];
  let shrinkageApplied: boolean;
  let shrinkageFactor: number;

  if (precomputedCalibration) {
    sortedScores = blendRankingScoresWithCalibratedProbability(
      precomputedCalibration.calibratedScores,
      precomputedCalibration.probabilityVector,
      precomputedCalibration.skillEstimate.shrinkage
    );
    shrinkageApplied = precomputedCalibration.shrinkageApplied;
    shrinkageFactor = precomputedCalibration.shrinkageFactor;
  } else {
    sortedScores = [...denoisedScores].sort((a, b) => b.score - a.score);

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
    const cvScore = stdDevScore / (Math.abs(meanScore) + 1e-6);

    const shrinkageSigmoid = 1.0 / (1.0 + Math.exp(-SHRINKAGE_CALIBRATION.SIGMOID_STEEPNESS * (cvScore - SHRINKAGE_CALIBRATION.CV_MIDPOINT)));
    shrinkageFactor = parseFloat((SHRINKAGE_CALIBRATION.FACTOR_FLOOR + SHRINKAGE_CALIBRATION.FACTOR_SPAN * shrinkageSigmoid).toFixed(4));
    shrinkageApplied = shrinkageFactor < SHRINKAGE_CALIBRATION.APPLIED_THRESHOLD;

    if (shrinkageApplied) {
      logger.info(
        { meanScore: parseFloat(meanScore.toFixed(2)), stdDevScore: parseFloat(stdDevScore.toFixed(2)), cvScore: parseFloat(cvScore.toFixed(4)), shrinkageFactor },
        "[predictionOrchestrator] Instabilité/Tension des scores détectée. Application d'un shrinkage continu différentiable."
      );
      sortedScores.forEach(s => {
        s.score = meanScore + shrinkageFactor * (s.score - meanScore);
      });
      sortedScores.sort((a, b) => b.score - a.score);
    }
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

  const evidenceRetention = Math.max(
    0.0,
    Math.min(1.0, precomputedCalibration?.skillEstimate.shrinkage ?? 0.0)
  );
  // Lorsque le skill out-of-fold λ est prouvé (λ > 0), on atténue continûment le quota
  // automatique d'outsiders par (1 - λ)² afin d'éviter de forcer des numéros froids (p < 5/90)
  // au détriment des attracteurs calibrés. À λ = 0, le comportement reste strictement inchangé.
  const skillAttenuatedOutsiders = parseFloat(
    (baseAdaptiveOutsiders * Math.pow(1.0 - evidenceRetention, 2.0)).toFixed(4)
  );

  const outsiderCount =
    typeof context.forcedOutsiderCount === "number" && Number.isFinite(context.forcedOutsiderCount)
      ? Math.max(0, Math.min(TICKET_SIZE, Math.round(context.forcedOutsiderCount)))
      : context.predictionStrategy === 'hybrid_inference'
        ? parseFloat(
            Math.min(
              TICKET_SIZE - 1,
              skillAttenuatedOutsiders * (1.0 + regimeStats.excursion / Math.sqrt(TICKET_SIZE))
            ).toFixed(4)
          )
        : skillAttenuatedOutsiders;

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
          skillShrinkage: evidenceRetention,
        }
      : evidenceRetention > 0
        ? {
            strategy: 'optimal_selection',
            skillShrinkage: evidenceRetention,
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
    preloadedDnaLineage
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

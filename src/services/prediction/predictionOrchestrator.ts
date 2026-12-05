import { packHistory } from '../workers/zeroCopy';
import { DrawResult, Prediction, AlgoWeights, SymbioticContext, ForensicReport, MarginalRuptureVector, ConformalRuptureMeta } from "../../types";
import { AlgoKey, DEFAULT_ALGO_WEIGHTS, PredictionStrategy, classifyAlgoChannelType, ScoreBreakdown, MACRO_FAMILY_DEFINITIONS, RETIRED_ALGO_WEIGHT_KEYS } from "../../shared/prediction.types";
import { getChromosomalArm, CANONICAL_LABELS_MAP } from "../../shared/algorithmRegistry";
import { getAlgoWeights, normalizeWeights, computeChronologicalAlgoReinforcement, adjustWeightsForRegime, evaluateAlgoEmpiricalProof, computeEmpiricalBayesProofCredibility, type AlgoProofMetric } from "./weightsManager";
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
import { EnhancedMetrics, GenomicRuntimeContext } from "./metrics.types";
import type { EpistaticCoupling } from "./dnaGeneSequenceService";
import { initializeLcgForDraw } from "../../utils/mathUtils";
import { detectGameRegime, calculateThermodynamicRegime, calculateShannonEntropy, calculateStatisticalBounds } from "../mathService";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import { globalCache, CACHE_TTL } from "../cache/CacheService";
import { getPrimaryInterDrawFamily, drawHasMachineNumbers } from "../../constants";
import { getLocalForensicReports } from "../postPredictionAnalysisService";

// Split module imports
import { TUNING, applyDeterministicMicroSgd, hashHistoryContent, getMedian, getStdDev } from "./microSgd";
import { resolveForensicAdjustments } from "./forensicAdjustments";
import { getStoreStateSafely, handleScenarioADegradedPrediction, tryCloudPrediction } from "./predictionScenarios";
import { finalizePredictionPayload } from "./predictionFinalize";
import { SHRINKAGE_CALIBRATION } from "./calibrationConstants";
import { calculatePoissonScores, calculateBayesianScore, calculateTemporalScores, calculateDigitalRootAnalysis, calculateResistanceScores, calculateGapVelocityScores, calculateLeaderSuccession, calculateAiIntuition, calculateFractalResonance, calculateSpatialHotSpots, calculateCoOccurrenceScores, calculateAnomalyScores, calculateHawkesExcitation, calculateTopologicalLyapunov } from '../advancedMathService';
import { calculateSpatioTemporalHawkes } from '../../utils/engine/hawkesEngine';
import { calculateDnaSieveWeights } from '../temporalAnalysisService';
import { getPersistedInertiaCalibration, DEFAULT_INERTIA_CALIBRATION } from './systemInertiaEngine';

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
  forcedOutsiderCount?: number;
  isForensicOptimized: boolean;
  useSpatioTemporalHawkes: boolean;
  useCloudEngine?: boolean;
  predictionStrategy?: PredictionStrategy;
  pipelineMode?: 'full' | 'simplified' | 'degraded';
  onProgress?: (progress: number, message: string) => void;
  preloadedForensicReports?: ForensicReport[];
  contentHash: string;
}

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
  forcedOutsiderCount?: number,
  isForensicOptimized: boolean = false,
  onProgress?: (progress: number, message: string) => void,
  preloadedForensicReports?: ForensicReport[],
  useSpatioTemporalHawkesOverride?: boolean,
  useCloudEngineOverride?: boolean,
  predictionStrategy: PredictionStrategy = 'optimal_selection',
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

  context.onProgress?.(93, "Profilage télémétrique de l'ADN Algorithmique actif (gènes purs)...");
  const { sievedScores, dnaSieveMetrics } = applyPredictionDnaSieve(context, denoised, weights);
  await yieldToUi();

  context.onProgress?.(95, "Formulation finale et sélection des combinaisons...");
  const { selection, candidates, marginalRuptureVectors, conformalMeta, shrinkageApplied, shrinkageFactor } =
    await selectPredictionNumbers(context, sievedScores, features, enhancedMetrics);
  await yieldToUi();

  context.onProgress?.(100, "Convergence de l'ADN algorithmique atteinte !");
  return await finalizePredictionPayload(
    context,
    sievedScores,
    selection,
    candidates,
    weights,
    enhancedMetrics,
    features,
    shrinkageApplied,
    shrinkageFactor,
    dnaSieveMetrics,
    marginalRuptureVectors,
    conformalMeta
  );
};

const synthesizeCausalEpistaticCouplings = (
  proofMap: Partial<Record<string, AlgoProofMetric>> | undefined,
  hasMachine: boolean
): EpistaticCoupling[] => {
  if (!proofMap) return [];
  const rankedProven = (Object.values(AlgoKey) as AlgoKey[])
    .filter(
      (k) =>
        !RETIRED_ALGO_WEIGHT_KEYS.has(k) &&
        (hasMachine || k !== AlgoKey.MACHINE_TRANSFER) &&
        proofMap[k] !== undefined
    )
    .map((k) => ({
      key: k,
      cred: computeEmpiricalBayesProofCredibility(proofMap[k]),
      arm: getChromosomalArm(k),
    }))
    .filter((entry) => entry.cred > 1e-6)
    .sort((a, b) => b.cred - a.cred || a.key.localeCompare(b.key))
    .slice(0, 10);

  const couplings: EpistaticCoupling[] = [];
  for (let i = 0; i < rankedProven.length; i++) {
    for (let j = i + 1; j < rankedProven.length; j++) {
      const a = rankedProven[i];
      const b = rankedProven[j];
      if (a.arm === b.arm) continue;
      const strength = Number((Math.sqrt(a.cred * b.cred) * Math.SQRT1_2).toFixed(4));
      if (strength <= 1e-6) continue;
      couplings.push({
        geneA: a.key,
        geneB: b.key,
        labelA: CANONICAL_LABELS_MAP[a.key] || a.key,
        labelB: CANONICAL_LABELS_MAP[b.key] || b.key,
        couplingStrength: strength,
        classification: 'SYNERGISTIC_AMPLIFIER',
        evidenceSources: 1,
      });
    }
  }
  return couplings;
};

/**
 * Pipeline local simplifié (Scénario de secours extrême)
 */
export const runLocalSimplifiedPipeline = async (context: PredictionRuntimeContext): Promise<Prediction> => {
  context.pipelineMode = 'simplified';
  context.onProgress?.(10, "Lancement du pipeline Local Simplifié...");
  await yieldToUi();
  initializeLcgForDraw(context.drawName);

  const subHistory = context.history.slice(0, context.validTemporalDepth);
  const hasMachine = drawHasMachineNumbers(context.drawName, subHistory);
  const rawWeights = { ...(context.weightsToUse || (await getAlgoWeights(context.drawName))) };
  if (!hasMachine) {
    (rawWeights as Record<string, number>)[AlgoKey.MACHINE_TRANSFER] = 0;
  }
  const weights = normalizeWeights(rawWeights);

  context.onProgress?.(30, "Calcul des métriques essentielles...");
  await yieldToUi();
  const statisticalBounds = calculateStatisticalBounds(subHistory);
  let resolvedProofMap = context.metrics?.proofMap;
  if (!resolvedProofMap && subHistory.length >= 12) {
    try {
      resolvedProofMap = evaluateAlgoEmpiricalProof(context.drawName, subHistory);
    } catch {
      resolvedProofMap = undefined;
    }
  }
  const existingGenomic = context.metrics?.genomicContext;
  const resolvedGenomicContext: GenomicRuntimeContext = existingGenomic
    ? {
        ...existingGenomic,
        epistaticCouplings:
          existingGenomic.epistaticCouplings && existingGenomic.epistaticCouplings.length > 0
            ? existingGenomic.epistaticCouplings
            : synthesizeCausalEpistaticCouplings(resolvedProofMap, hasMachine),
      }
    : {
        inoculationMode: 'AUTO_PROOF_GUARD',
        epistaticCouplings: synthesizeCausalEpistaticCouplings(resolvedProofMap, hasMachine),
      };
  
  const advancedMetrics: EnhancedMetrics = {
    statisticalBounds,
    proofMap: resolvedProofMap,
    genomicContext: resolvedGenomicContext,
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
    subHistory,
    0.90,
    context.drawName
  );

  context.onProgress?.(85, "Profilage de l'ADN Algorithmique (gènes purs)...");
  await yieldToUi();
  const { sievedScores, dnaSieveMetrics } = applyPredictionDnaSieve(context, baseScores, weights);

  context.onProgress?.(90, "Formulation finale et sélection (Mode Secours)...");
  await yieldToUi();
  const { selection, candidates, marginalRuptureVectors, conformalMeta, shrinkageApplied, shrinkageFactor } =
    await selectPredictionNumbers(context, sievedScores, features, advancedMetrics);

  context.onProgress?.(100, "Calcul de secours achevé avec succès !");
  await yieldToUi();
  return await finalizePredictionPayload(
    context,
    sievedScores,
    selection,
    candidates,
    weights,
    advancedMetrics,
    features,
    shrinkageApplied,
    shrinkageFactor,
    dnaSieveMetrics,
    marginalRuptureVectors,
    conformalMeta
  );
};

export const resolvePredictionWeights = async (context: PredictionRuntimeContext): Promise<AlgoWeights> => {
  const boundedHistory = context.history.slice(0, context.validTemporalDepth);
  const hasMachine = drawHasMachineNumbers(context.drawName, boundedHistory);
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

  // 3a. Régulation thermodynamique conditionnée par la preuve empirique Empirical-Bayes OOS
  let proofMap = context.metrics?.proofMap as Partial<Record<AlgoKey, AlgoProofMetric>> | undefined;
  if (!proofMap && boundedHistory.length >= 12) {
    try {
      proofMap = evaluateAlgoEmpiricalProof(context.drawName, boundedHistory);
    } catch {
      proofMap = undefined;
    }
  }
  const proofStrengthMap: Record<string, number> = {};
  if (proofMap) {
    (Object.keys(proofMap) as AlgoKey[]).forEach((k) => {
      proofStrengthMap[k] = computeEmpiricalBayesProofCredibility(proofMap![k]);
    });
  }
  if (boundedHistory.length >= 5) {
    const regimeInfo = detectGameRegime(boundedHistory);
    weights = adjustWeightsForRegime(
      weights,
      regimeInfo,
      Object.keys(proofStrengthMap).length > 0 ? proofStrengthMap : undefined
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

  // 3ter. Ancrage continu de l'inoculation génomique utilisateur (presets, gènes & codons sélectionnés)
  const genomicCtx = context.metrics?.genomicContext;
  if (genomicCtx?.inoculatedWeights && genomicCtx.inoculationMode !== 'AUTO_PROOF_GUARD') {
    const normalizedLive = normalizeWeights(weights);
    const sanitizedInoc = { ...genomicCtx.inoculatedWeights };
    if (!hasMachine) {
      (sanitizedInoc as Record<string, number>)[AlgoKey.MACHINE_TRANSFER] = 0.0;
    }
    RETIRED_ALGO_WEIGHT_KEYS.forEach((rk) => {
      (sanitizedInoc as Record<string, number>)[rk] = 0.0;
    });
    const normalizedInoc = normalizeWeights(sanitizedInoc);
    const selectedSet = new Set<AlgoKey>(genomicCtx.selectedGeneKeys || []);
    const activeDim = Math.max(
      1,
      Object.values(normalizedInoc).filter((v) => (Number(v) || 0) > 0).length
    );
    const selGain = 1.0 + 1.0 / Math.sqrt(activeDim);
    const alphaInoc = Math.SQRT1_2;
    const anchored = { ...normalizedLive } as AlgoWeights;
    (Object.keys(normalizedLive) as AlgoKey[]).forEach((k) => {
      const wLive = Number((normalizedLive as Record<string, number>)[k]) || 0;
      const wInoc = Number((normalizedInoc as Record<string, number>)[k]) || 0;
      const blendedW = (1.0 - alphaInoc) * wLive + alphaInoc * wInoc;
      (anchored as Record<string, number>)[k] = selectedSet.has(k) ? blendedW * selGain : blendedW;
    });
    weights = anchored;
  }

  // 4. Règle d'or : Les noms de tirage qui n'ont pas de numéro machines ne doivent pas avoir l'algorithme "Transfert Machine"
  if (!hasMachine) {
    (weights as any)[AlgoKey.MACHINE_TRANSFER] = 0.0;
  }

  return normalizeWeights(weights);
};

export const computeAdvancedMetricsBundle = async (context: PredictionRuntimeContext): Promise<EnhancedMetrics> => {
  const hyperparams = await getTunedHyperparameters(context.drawName);
  const boundedHistory = context.history.slice(0, context.validTemporalDepth);
  const baseMetrics = await computeAdvancedMetrics(
    boundedHistory,
    context.drawName,
    { hawkesDecay: hyperparams.hawkesDecay, gapVelocityWeight: hyperparams.gapVelocityWeight },
    context.useSpatioTemporalHawkes,
    context.metrics
  );

  let resolvedProofMap = (baseMetrics.proofMap || context.metrics?.proofMap) as
    | Partial<Record<AlgoKey | string, AlgoProofMetric>>
    | undefined;
  if (!resolvedProofMap && boundedHistory.length >= 12) {
    try {
      resolvedProofMap = evaluateAlgoEmpiricalProof(context.drawName, boundedHistory);
    } catch {
      resolvedProofMap = undefined;
    }
  }

  const hasMachine = drawHasMachineNumbers(context.drawName, boundedHistory);
  const existingGenomic = context.metrics?.genomicContext || baseMetrics.genomicContext;
  const resolvedGenomicContext: GenomicRuntimeContext = existingGenomic
    ? {
        ...existingGenomic,
        epistaticCouplings:
          existingGenomic.epistaticCouplings && existingGenomic.epistaticCouplings.length > 0
            ? existingGenomic.epistaticCouplings
            : synthesizeCausalEpistaticCouplings(resolvedProofMap, hasMachine),
      }
    : {
        inoculationMode: 'AUTO_PROOF_GUARD',
        epistaticCouplings: synthesizeCausalEpistaticCouplings(resolvedProofMap, hasMachine),
      };

  return {
    ...baseMetrics,
    proofMap: resolvedProofMap,
    genomicContext: resolvedGenomicContext,
  };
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
  const enhancedMetrics: EnhancedMetrics = {
    ...advancedMetrics,
    proximityDiagnostic: forensicAdjustments.proximityScores,
    missedModulator: forensicAdjustments.missedScores,
    driftCorrection: forensicAdjustments.driftScores,
    symbioticClusters: {},
    entropyRegime: {},
    anomalyDetection: (advancedMetrics.anomaly as Record<number, number> | undefined) || {},
    symbioticContext: context.symbioticContext,
    dynamicWeightModifiers: forensicAdjustments.dynamicWeightModifiers,
  };

  const rescored = calculateScores(
    features,
    weights,
    enhancedMetrics,
    context.history.slice(0, context.validTemporalDepth),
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

/**
 * Applique le Tamis de l'ADN Algorithmique Actuel (DnaSieve)
 * Modulation différentiable continue par les poids et résonances dominantes
 * Couplé directement avec le Radar Macro-Algorithmique et la sélection
 * (ZÉRO NOMBRE MAGIQUE, 100% CONTINU & DÉTERMINISTE).
 */
export const applyPredictionDnaSieve = (
  context: PredictionRuntimeContext,
  scores: ScoredNumber[],
  weights: AlgoWeights
): {
  sievedScores: ScoredNumber[];
  dnaSieveMetrics: {
    dominantAlgos: string[];
    dnaConcordanceMean: number;
    multipliers: Record<number, number>;
    affinityPercent: Record<number, number>;
    entropyBits: number;
    sieveIntensitySNR: number;
    elitesCount: number;
    shadowsCount: number;
    retentionRatePct: number;
    macroFamilies: {
      familyKey: string;
      familyName: string;
      currentWeightPct: number;
      sieveEnergyPct: number;
    }[];
  };
} => {
  const dnaReport = calculateDnaSieveWeights(
    context.history,
    weights,
    context.drawName
  );
  const { multipliers, affinityPercent, dominantAlgos, entropyBits, meanDna, stdDevDna } = dnaReport;

  let sumAffinity = 0;
  let elitesCount = 0;
  let shadowsCount = 0;
  const multipliersRecord: Record<number, number> = {};
  const affinityRecord: Record<number, number> = {};

  // CV de l'ADN (σ/μ). Un σ MESURÉ à 0 (multipliers uniformes = signal nul) doit donner snr=0
  // (inertie pure) au lieu du 0.1 fabriqué ; μ ne peut être nul (multipliers > 0), garde de division seule.
  const safeStdDevDna = typeof stdDevDna === "number" && Number.isFinite(stdDevDna) ? stdDevDna : 0;
  const safeMeanDna = typeof meanDna === "number" && meanDna > 1e-9 ? meanDna : 1.0;
  const snr = safeStdDevDna / safeMeanDna;

  // Mode gènes purs : le tamis ADN n'altère plus les scores ni les probabilités calculés par les
  // véritables gènes AlgoKey (zéro double-comptage, zéro distorsion post-hoc).
  // L'inertie et la télémétrie restent exposées en lecture seule pour le Radar Macro et l'intégrité NexusEngine.
  const inertiaCalib = context.drawName
    ? getPersistedInertiaCalibration(context.drawName)
    : DEFAULT_INERTIA_CALIBRATION;
  void inertiaCalib;

  const sievedScores = scores.map(sn => {
    const num = sn.num;
    const dnaMult = multipliers[num] ?? 1.0;
    const dnaAff = affinityPercent[num] ?? 50.0;
    sumAffinity += dnaAff;

    const dominanceProbability = 1.0 / (1.0 + Math.exp(-Math.PI * (dnaMult - 1.0)));
    if (dominanceProbability > 0.6) elitesCount += dominanceProbability;
    else if (dominanceProbability < 0.4) shadowsCount += (1.0 - dominanceProbability);

    multipliersRecord[num] = parseFloat(dnaMult.toFixed(3));
    affinityRecord[num] = Math.round(dnaAff);

    return {
      ...sn,
      score: sn.score,
      breakdown: {
        ...sn.breakdown
      }
    };
  });

  const dnaConcordanceMean = Math.round(sumAffinity / Math.max(1, scores.length));
  const logisticSnr = 1.0 / (1.0 + Math.exp(-snr * Math.PI * 2.0));
  const sieveIntensitySNR = parseFloat((10.0 + 90.0 * (logisticSnr - 0.5) * 2.0).toFixed(1));
  const retentionRatePct = parseFloat(((elitesCount / 90) * 100).toFixed(1));

  // Dérivation vectorielle des 6 macro-familles pour le Radar Algorithmique (25 canaux canoniques)
  const totalWeightsSum = Object.values(weights).reduce((acc, v) => acc + (typeof v === 'number' ? v : 0), 0) || 1.0;

  const macroFamilies = MACRO_FAMILY_DEFINITIONS.map(fam => {
    let famWeightSum = 0;
    fam.algos.forEach(algo => {
      famWeightSum += (weights as Record<string, number>)[algo] || 0;
    });
    const currentWeightPct = parseFloat(((famWeightSum / totalWeightsSum) * 100).toFixed(1));
    
    // Énergie du tamisage dérivée continûment de la concordance ADN via tangente hyperbolique
    const concordanceRatio = dnaConcordanceMean / 100.0;
    const continuousEnergy = currentWeightPct * (1.0 + Math.tanh(concordanceRatio - 0.5));
    const sieveEnergyPct = parseFloat(
      (5.0 + 95.0 * Math.tanh(continuousEnergy / 100.0)).toFixed(1)
    );

    return {
      familyKey: fam.key,
      familyName: fam.name,
      currentWeightPct,
      sieveEnergyPct
    };
  });

  return {
    sievedScores,
    dnaSieveMetrics: {
      dominantAlgos,
      dnaConcordanceMean,
      multipliers: multipliersRecord,
      affinityPercent: affinityRecord,
      entropyBits: entropyBits || 0,
      sieveIntensitySNR,
      elitesCount,
      shadowsCount,
      retentionRatePct,
      macroFamilies
    }
  };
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
  const baseAdaptiveOutsiders = computeAdaptiveOutsiderQuota(
    thermoRegime.continuousOutsiderCount,
    thermoRegime.entropy,
    thermoRegime.hurst,
    structuralDrift.confidence
  );

  const outsiderCount = context.forcedOutsiderCount !== undefined
    ? context.forcedOutsiderCount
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
    structuralDrift.confidence,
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
    const resolvedWeights = context.weightsToUse || (await getAlgoWeights(context.drawName));
    const resolvedReports = (context.isForensicOptimized && !context.preloadedForensicReports)
      ? await getLocalForensicReports()
      : context.preloadedForensicReports;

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
  forcedOutsiderCount?: number,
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
  const gCtx = context.metrics?.genomicContext;
  const genomicSig = gCtx
    ? `${gCtx.inoculationMode}_${gCtx.activePresetId || 'none'}_${(gCtx.selectedGeneKeys || []).slice().sort().join(',')}_${(gCtx.selectedCodonIds || []).slice().sort().join(',')}_${gCtx.sequenceSignature || ''}`
    : 'std';
  const keyParams = `${engineType}_strat_${resolvedStrategy}_fam_${familyId}_${context.history.length}_${context.contentHash}_w_${weightsHash}_gen_${genomicSig}_adv_${context.adversarialMode}_outsider_${context.forcedOutsiderCount ?? "none"}_depth_${context.temporalDepth}_forensic_${context.isForensicOptimized}`;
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
  forcedOutsiderCount?: number,
  isForensicOptimized: boolean = false,
  useSpatioTemporalHawkes: boolean = true,
  onProgress?: (progress: number, message: string) => void,
  preloadedForensicReports?: ForensicReport[],
  predictionStrategy: PredictionStrategy = 'optimal_selection',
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
    predictionStrategy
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
  analyzeDrawHistoryHpc,
  generateDiversifiedPortfolioHpc,
  type NativePredictionResultHpc,
  type PriorAnalysisReportHpc,
  type PredictionPortfolioHpc,
} from "../wasm/lotoEngineBridge";

/**
 * Exécute l'inférence ultra-rapide 100% native Rust Core (WASM).
 * 0 ms de latence réseau, zéro allocation superflue.
 */
export const runNativeRustPrediction = async (
  drawName: string,
  history: DrawResult[],
  weights?: AlgoWeights
): Promise<import("../wasm/lotoEngineBridge").NativePredictionResultHpc> => {
  const winCols = 5;
  const flat = new Uint8Array(history.length * winCols);
  for (let d = 0; d < history.length; d++) {
    const g = history[d].gagnants || [];
    const offset = d * winCols;
    for (let c = 0; c < winCols; c++) {
      flat[offset + c] = g[c] || 0;
    }
  }

  const { runNativePredictionHpc } = await import("../wasm/lotoEngineBridge");
  return runNativePredictionHpc({
    flatWinners: flat,
    numDraws: history.length,
    frequencyWeight: weights?.frequency ?? DEFAULT_ALGO_WEIGHTS[AlgoKey.FREQUENCY],
    gapWeight: weights?.gap ?? DEFAULT_ALGO_WEIGHTS[AlgoKey.GAPS],
    markovWeight: weights?.markov ?? DEFAULT_ALGO_WEIGHTS[AlgoKey.MARKOV],
    hurstWeight: weights?.fractal ?? DEFAULT_ALGO_WEIGHTS[AlgoKey.FRACTAL],
  });
};

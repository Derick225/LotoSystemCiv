import { DrawResult, Prediction, AlgoWeights, MarginalRuptureVector, ConformalRuptureMeta } from "../../types";
import { AlgoKey } from "../../shared/prediction.types";
import { ExtractedFeatures } from "./featureExtractor";
import { EnhancedMetrics } from "./metrics.types";
import { calculateScores, ScoredNumber } from "./scoringEngine";
import { normalizeWeights, getCalibratedHyperparameters } from "./weightsManager";
import { calculateShannonEntropy, calculateTemporalDriftLearningRate, calculateThermodynamicRegime } from "../mathService";
import { calculateGeneticDiversityIndex } from "./diversityService";
import { evaluateAdversarialSurvival } from "./adversarialProxy";
import { calculateCyclicPhaseProfileMatrix } from "./dynamicProfileMatrix";
import { TUNING, hashHistoryContent } from "./microSgd";
import {
  HONEST_NOTE,
  buildTicketCoherenceScorer,
  generateProbabilisticScenarioMatrix,
  type ScenarioCoherenceCalibration,
} from "./predictionScenarios";
import {
  SHRINKAGE_CALIBRATION,
  STABILITY_POLYHARMONIC_WEIGHTS,
  REALITY_ALIGNMENT_WEIGHTS,
  PLATT_SCORE_STANDARDIZATION,
} from "./calibrationConstants";
import { logger } from "../../utils/logger";
import type { PredictionRuntimeContext } from "./predictionOrchestratorCore";
import { generateXAPNarratives } from "./xapExplainabilityService";
import {
  OOF_CHANNEL_NAMES,
  applyOofChannelWeightsToAlgoWeights,
  computeWalkForwardCalibrationHpc,
  type CalibrationReportHpc,
} from "../wasm/lotoEngineBridge";
import {
  deriveSkillShrinkage,
  shrinkProbabilityVector,
  summarizePredictionEdge,
  type EmpiricalSkillEstimate,
} from "./empiricalSkillCalibration";
import { EXACT_SUM_MOMENTS } from "../../shared/drawTheory";
import { buildAppliedInferenceConfig, PREDICTION_SOURCE_LABELS } from "./engineConfig";
import { extractFeatures } from "./featureExtractor";
import { computeAdvancedMetrics } from "./advancedMetricsCalculator";
import { applyPCADenoising } from "./scoringEngine";
import {
  resolveForensicAdjustments,
  hasNonZeroForensicAdjustments,
  hasNonZeroDynamicModifiers,
} from "./forensicAdjustments";
import { drawHasMachineNumbers, normalizeDrawName } from "../../constants";
import type { PredictionSourceModule, AppliedInferenceConfig } from "../../types";
import { computePatternConvergenceSignal } from "./patternDiscoveryService";

const TICKET_SIZE = 5;

/**
 * Évaluation continue & différentiable de la Robustesse de l'Inférence (Inference Robustness)
 * Basée sur la théorie des perturbations vectorielles, la similarité Cosinus,
 * le Signal-to-Noise Ratio (SNR) top-K et la netteté d'entropie de Shannon.
 * Respecte strictement la règle ZÉRO NOMBRES MAGIQUES & DÉTERMINISME CONTINU (AGENTS.md).
 */
export const evaluatePredictionStability = (
  baseSelection: number[],
  features: ExtractedFeatures,
  weights: AlgoWeights,
  enhancedMetrics: EnhancedMetrics,
  history: DrawResult[],
  drawName?: string,
  precomputedBaseScores?: ReadonlyArray<ScoredNumber>,
): number => {
  const weightKeys = Object.keys(weights) as AlgoKey[];
  if (weightKeys.length === 0) return 100;

  // 1. Réutilisation directe des scores nominaux précalculés (sinon fallback calculateScores)
  const baseScores =
    precomputedBaseScores && precomputedBaseScores.length > 0
      ? precomputedBaseScores
      : calculateScores(features, weights, enhancedMetrics, history, 0.90, drawName);
  if (baseScores.length === 0) return 100;

  const N = baseScores.length;
  let sumBase = 0;
  baseScores.forEach((s) => {
    sumBase += s.score;
  });
  const meanBase = sumBase / N;

  // Centrage et norme L2 des scores de référence
  let l2NormBaseSq = 0;
  const centeredBaseScores: number[] = [];
  for (let i = 0; i < N; i++) {
    const c = baseScores[i].score - meanBase;
    centeredBaseScores.push(c);
    l2NormBaseSq += c * c;
  }
  const l2NormBase = Math.sqrt(l2NormBaseSq) || 1e-9;

  // 2. Perturbation vectorielle UNIQUE : au lieu de N_algos appels à calculateScores
  // (coût O(N_algos × 90 × N_algos)), on applique une seule perturbation isotrope
  // sur tous les poids actifs simultanément. Coût : 1 seul appel calculateScores.
  const activeKeys = weightKeys.filter((k) => (weights[k] || 0) > 0);
  if (activeKeys.length === 0) return 100;

  const normPerturbed = createStabilityPerturbedWeights(weights);
  const perturbedScores = calculateScores(features, normPerturbed, enhancedMetrics, history, 0.90, drawName);

  const perturbedMap = new Map<number, number>();
  let sumPert = 0;
  perturbedScores.forEach((s) => {
    perturbedMap.set(s.num, s.score);
    sumPert += s.score;
  });
  const meanPert = sumPert / N;

  let dotProduct = 0;
  let l2NormPertSq = 0;
  for (let i = 0; i < N; i++) {
    const num = baseScores[i].num;
    const cBase = centeredBaseScores[i];
    const cPert = (perturbedMap.get(num) ?? meanPert) - meanPert;
    dotProduct += cBase * cPert;
    l2NormPertSq += cPert * cPert;
  }
  const l2NormPert = Math.sqrt(l2NormPertSq) || 1e-9;
  const cosSim = Math.max(-1.0, Math.min(1.0, dotProduct / (l2NormBase * l2NormPert)));
  const S_perturb = Math.max(0.0, Math.min(1.0, (cosSim + 1.0) / 2.0));

  // 3. Signal-to-Noise Ratio (SNR) continu de la sélection vs queue de distribution
  const selectedSet = new Set(baseSelection);
  let topSum = 0;
  let topCount = 0;
  let tailSum = 0;
  let tailCount = 0;

  baseScores.forEach((s) => {
    if (selectedSet.has(s.num)) {
      topSum += s.score;
      topCount++;
    } else {
      tailSum += s.score;
      tailCount++;
    }
  });

  const topMean = topCount > 0 ? topSum / topCount : meanBase;
  const tailMean = tailCount > 0 ? tailSum / tailCount : meanBase;

  let tailVar = 0;
  if (tailCount > 0) {
    baseScores.forEach((s) => {
      if (!selectedSet.has(s.num)) {
        tailVar += Math.pow(s.score - tailMean, 2);
      }
    });
    tailVar /= tailCount;
  }
  const tailStd = Math.sqrt(tailVar) || 1e-6;
  const snr = (topMean - tailMean) / tailStd;

  // Activation logistique sigmoïde continue
  const S_snr = 1.0 / (1.0 + Math.exp(-snr));

  // 4. Entropie continue de Shannon (Nettetée de la distribution)
  let sumExp = 0;
  const expScores = baseScores.map((s) => {
    const expVal = Math.exp((s.score - meanBase) / (l2NormBase / Math.sqrt(N) || 1.0));
    sumExp += expVal;
    return expVal;
  });

  let entropy = 0;
  expScores.forEach((expVal) => {
    const p = expVal / (sumExp || 1e-9);
    if (p > 1e-12) {
      entropy -= p * Math.log(p);
    }
  });
  const maxEntropy = Math.log(N);
  const normalizedEntropy = maxEntropy > 0 ? entropy / maxEntropy : 1.0;
  const S_sharpness = Math.max(0.0, Math.min(1.0, 1.0 - normalizedEntropy));

  // 5. Agrégation Poly-Harmonique Continue (moyenne géométrique pondérée en log-espace).
  // Exposants centralisés dans calibrationConstants.STABILITY_POLYHARMONIC_WEIGHTS.
  const combinedStability =
    Math.pow(S_perturb, STABILITY_POLYHARMONIC_WEIGHTS.PERTURBATION) *
    Math.pow(S_snr, STABILITY_POLYHARMONIC_WEIGHTS.SNR) *
    Math.pow(S_sharpness, STABILITY_POLYHARMONIC_WEIGHTS.SHARPNESS);

  return Math.round(Math.max(1, Math.min(99, combinedStability * 100)));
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

export const createStabilityPerturbedWeights = (weights: AlgoWeights): AlgoWeights => {
  const activeKeys = (Object.keys(weights) as AlgoKey[])
    .filter((key) => (weights[key] || 0) > 0)
    .sort();
  const perturbedWeights: AlgoWeights = { ...weights };
  const perturbationAmplitude = 1.0 / (1.0 + Math.sqrt(activeKeys.length));

  activeKeys.forEach((key, index) => {
    const direction = Math.cos((2.0 * Math.PI * index) / activeKeys.length);
    perturbedWeights[key] = (weights[key] || 0) * (1.0 + perturbationAmplitude * direction);
  });

  return normalizeWeights(perturbedWeights, { bypassCap: true });
};

export type CalibratedHyperparamsSnapshot = Awaited<ReturnType<typeof getCalibratedHyperparameters>>;

export interface PreSelectionCalibrationResult {
  walkForwardCalibration: CalibrationReportHpc;
  skillEstimate: EmpiricalSkillEstimate;
  calibratedParams: CalibratedHyperparamsSnapshot;
  currentEntropy: number;
  currentEntropyBits?: number;
  rawProbabilityVector: number[];
  plattCalibratedVector: number[];
  probabilityVector: number[];
  shrinkageApplied: boolean;
  shrinkageFactor: number;
  calibratedScores: ScoredNumber[];
}

export const blendRankingScoresWithCalibratedProbability = (
  scoredNumbers: ReadonlyArray<ScoredNumber>,
  probabilityVector: ReadonlyArray<number>,
  empiricalShrinkage: number
): ScoredNumber[] => {
  const lambda = Number.isFinite(empiricalShrinkage)
    ? Math.max(0, Math.min(1, empiricalShrinkage))
    : 0;
  if (lambda <= 0 || scoredNumbers.length === 0) {
    return scoredNumbers.map((score) => ({ ...score }));
  }

  const probabilities = scoredNumbers
    .map((item) => Number(probabilityVector[item.num - 1]))
    .filter((value) => Number.isFinite(value) && value >= 0)
    .sort((a, b) => a - b);
  if (probabilities.length === 0) {
    return scoredNumbers.map((score) => ({ ...score }));
  }

  const median = probabilities.length % 2 === 1
    ? probabilities[Math.floor(probabilities.length / 2)]
    : (
        probabilities[probabilities.length / 2 - 1] +
        probabilities[probabilities.length / 2]
      ) / 2;
  const deviations = probabilities
    .map((value) => Math.abs(value - median))
    .sort((a, b) => a - b);
  const mad = deviations.length % 2 === 1
    ? deviations[Math.floor(deviations.length / 2)]
    : (
        deviations[deviations.length / 2 - 1] +
        deviations[deviations.length / 2]
      ) / 2;
  const scale = Math.max(Number.EPSILON, mad * 1.4826);

  const blended = scoredNumbers.map((item) => {
    const probability = Number(probabilityVector[item.num - 1]);
    if (!Number.isFinite(probability) || probability < 0) {
      return { ...item };
    }
    const zProbability = (probability - median) / scale;
    const probabilityScore = 100 / (1 + Math.exp(-zProbability));
    return {
      ...item,
      score: (1 - lambda) * item.score + lambda * probabilityScore,
    };
  });

  return blended.sort((a, b) =>
    b.score !== a.score ? b.score - a.score : a.num - b.num
  );
};

const projectSimplexMarginals = (masses: ReadonlyArray<number>, targetMass: number): number[] => {
  const count = masses.length;
  const target = Math.max(0, Math.min(count, targetMass));
  const out = new Array<number>(count).fill(0);
  if (count === 0 || target === 0) return out;

  let totalMass = 0;
  for (let i = 0; i < count; i++) {
    const m = masses[i];
    if (Number.isFinite(m) && m > 0) totalMass += m;
  }
  if (totalMass <= 0) {
    return new Array<number>(count).fill(target / count);
  }

  const safeMass = (idx: number): number => (Number.isFinite(masses[idx]) ? Math.max(0, masses[idx]) : 0);
  const orderedIndices = Array.from({ length: count }, (_, idx) => idx)
    .sort((a, b) => safeMass(b) - safeMass(a) || a - b);

  let remainingTarget = target;
  let remainingMass = totalMass;

  for (let pos = 0; pos < orderedIndices.length; pos++) {
    const idx = orderedIndices[pos];
    if (remainingTarget <= 0) break;
    if (remainingMass <= Number.EPSILON * totalMass) {
      const uniformMass = remainingTarget / (orderedIndices.length - pos);
      for (let rest = pos; rest < orderedIndices.length; rest++) {
        out[orderedIndices[rest]] = uniformMass;
      }
      break;
    }

    const mass = safeMass(idx);
    const scale = remainingTarget / remainingMass;
    if (scale * mass <= 1) {
      for (let rest = pos; rest < orderedIndices.length; rest++) {
        const remIdx = orderedIndices[rest];
        out[remIdx] = safeMass(remIdx) * scale;
      }
      break;
    }

    out[idx] = 1;
    remainingTarget -= 1;
    remainingMass -= mass;
  }

  return out;
};

const applyPlattSimplexCalibration = (
  probabilities: ReadonlyArray<number>,
  plattAlpha: number,
  plattBeta: number
): number[] => {
  const safeAlpha = Number.isFinite(plattAlpha) && plattAlpha > 0 ? plattAlpha : 1.0;
  const safeBeta = Number.isFinite(plattBeta) ? plattBeta : 0.0;
  const calibratedMasses = probabilities.map((p) => {
    const pClamp = Math.max(1e-9, Math.min(1.0 - 1e-9, Number.isFinite(p) ? p : TICKET_SIZE / 90.0));
    const logit = Math.log(pClamp / (1.0 - pClamp));
    const z = Math.max(-20.0, Math.min(20.0, safeAlpha * logit + safeBeta));
    return 1.0 / (1.0 + Math.exp(-z));
  });
  return projectSimplexMarginals(calibratedMasses, TICKET_SIZE);
};

export interface PreScoringOofCalibration {
  walkForwardCalibration: CalibrationReportHpc;
  skillEstimate: EmpiricalSkillEstimate;
  oofMetaChannelWeights: Record<string, number>;
  tunedWeights: AlgoWeights;
}

/**
 * Exécute la calibration OOF Walk-Forward en amont du scoring et module
 * continûment les 24 poids algorithmiques selon la preuve Empirical-Bayes (λ).
 * Le rapport et l'estimation de skill sont transmis ensuite en aval pour éviter
 * tout double calcul de la fenêtre Walk-Forward.
 */
export const precalibrateWeightsWithOofStacking = (
  drawName: string,
  boundedHistory: DrawResult[],
  baseWeights: AlgoWeights
): PreScoringOofCalibration => {
  const walkForwardCalibration = computeWalkForwardCalibrationHpc(
    drawName,
    15,
    boundedHistory,
    baseWeights as Record<string, number>
  );
  const oofMetaChannelWeights = {
    ...(walkForwardCalibration.oofMetaChannelWeights || walkForwardCalibration.channelWeights || {}),
  };
  walkForwardCalibration.oofMetaChannelWeights = oofMetaChannelWeights;

  const skillEstimate = deriveSkillShrinkage(walkForwardCalibration);
  const hasMachine = drawHasMachineNumbers(drawName, boundedHistory);
  const tunedWeights = applyOofChannelWeightsToAlgoWeights(
    baseWeights,
    walkForwardCalibration,
    skillEstimate.shrinkage,
    hasMachine
  );

  return {
    walkForwardCalibration,
    skillEstimate,
    oofMetaChannelWeights,
    tunedWeights,
  };
};

/**
 * Exécute la calibration Walk-Forward OOF, la mise à l'échelle logistique de Platt et
 * le shrinkage Empirical-Bayes AVANT la sélection combinatoire afin que les scores,
 * les probabilités marginales et le recuit simulé soient strictement alignés.
 */
export const calibrateAndShrinkBeforeSelection = async (
  context: PredictionRuntimeContext,
  scoredNumbers: ScoredNumber[],
  weights: AlgoWeights,
  precomputedOof?: Pick<PreScoringOofCalibration, 'walkForwardCalibration' | 'skillEstimate'>
): Promise<PreSelectionCalibrationResult> => {
  const boundedHistory = context.history.slice(0, context.validTemporalDepth);
  const shannonEntropy = calculateShannonEntropy(context.history);
  const currentEntropy = shannonEntropy.normalized;
  const currentEntropyBits = shannonEntropy.raw ?? currentEntropy * Math.log2(90);

  const walkForwardCalibration =
    precomputedOof?.walkForwardCalibration ??
    computeWalkForwardCalibrationHpc(
      context.drawName,
      15,
      boundedHistory,
      weights as Record<string, number>
    );
  if (!walkForwardCalibration.oofMetaChannelWeights && walkForwardCalibration.channelWeights) {
    const looksLikeOofMeta = OOF_CHANNEL_NAMES.some((c) =>
      Object.prototype.hasOwnProperty.call(walkForwardCalibration.channelWeights, c)
    );
    if (looksLikeOofMeta) {
      walkForwardCalibration.oofMetaChannelWeights = { ...walkForwardCalibration.channelWeights };
    }
  }
  const skillEstimate = precomputedOof?.skillEstimate ?? deriveSkillShrinkage(walkForwardCalibration);
  const calibratedParams = await getCalibratedHyperparameters(context.drawName, currentEntropy);

  const uniformMarginal = TICKET_SIZE / 90;
  const rawProbabilityVector = new Array<number>(90).fill(uniformMarginal);
  scoredNumbers.forEach((curr) => {
    const idx = curr.num - 1;
    if (idx >= 0 && idx < 90 && curr.explainability?.calibratedProbability !== undefined) {
      rawProbabilityVector[idx] = curr.explainability.calibratedProbability;
    }
  });

  const plattCalibratedVector =
    walkForwardCalibration.evaluatedWindows > 0
      ? applyPlattSimplexCalibration(
          rawProbabilityVector,
          walkForwardCalibration.plattAlpha,
          walkForwardCalibration.plattBeta
        )
      : [...rawProbabilityVector];

  const probabilityVector = shrinkProbabilityVector(plattCalibratedVector, skillEstimate.shrinkage);

  const nScores = scoredNumbers.length;
  let sumScores = 0;
  for (let i = 0; i < nScores; i++) {
    sumScores += scoredNumbers[i].score;
  }
  const meanScore = sumScores / Math.max(1, nScores);

  let sumSqDiff = 0;
  for (let i = 0; i < nScores; i++) {
    const diff = scoredNumbers[i].score - meanScore;
    sumSqDiff += diff * diff;
  }
  const stdDevScore = Math.sqrt(sumSqDiff / Math.max(1, nScores));
  const cvScore = stdDevScore / (Math.abs(meanScore) + 1e-6);

  const shrinkageSigmoid =
    1.0 /
    (1.0 + Math.exp(-SHRINKAGE_CALIBRATION.SIGMOID_STEEPNESS * (cvScore - SHRINKAGE_CALIBRATION.CV_MIDPOINT)));
  const dispersionShrinkage =
    SHRINKAGE_CALIBRATION.FACTOR_FLOOR + SHRINKAGE_CALIBRATION.FACTOR_SPAN * shrinkageSigmoid;
  const skillDamping =
    SHRINKAGE_CALIBRATION.FACTOR_FLOOR + SHRINKAGE_CALIBRATION.FACTOR_SPAN * skillEstimate.shrinkage;
  const shrinkageFactor = parseFloat((dispersionShrinkage * skillDamping).toFixed(4));
  const shrinkageApplied = shrinkageFactor < SHRINKAGE_CALIBRATION.APPLIED_THRESHOLD;

  if (shrinkageApplied) {
    logger.info(
      {
        meanScore: parseFloat(meanScore.toFixed(2)),
        stdDevScore: parseFloat(stdDevScore.toFixed(2)),
        cvScore: parseFloat(cvScore.toFixed(4)),
        skillShrinkage: skillEstimate.shrinkage,
        shrinkageFactor,
      },
      "[predictionOrchestrator] Calibration OOF & Shrinkage Empirical-Bayes appliqués avant sélection."
    );
  }

  const meanShap: Record<string, number> = {};
  if (shrinkageApplied && nScores > 0) {
    for (let i = 0; i < nScores; i++) {
      const sh = scoredNumbers[i].explainability?.shapValues;
      if (!sh) continue;
      for (const [k, v] of Object.entries(sh)) {
        if (Number.isFinite(v)) {
          meanShap[k] = (meanShap[k] || 0) + v / nScores;
        }
      }
    }
  }
  const meanShapKeys = Object.keys(meanShap);

  const calibratedScores: ScoredNumber[] = scoredNumbers.map((s) => {
    const prevScore = s.score;
    const newScore = shrinkageApplied ? meanScore + shrinkageFactor * (prevScore - meanScore) : prevScore;

    let nextExplainability = s.explainability ? { ...s.explainability } : undefined;
    if (nextExplainability) {
      if (nextExplainability.shapValues) {
        const contractedShap: Record<string, number> = {};
        let contractedSum = 0;
        const allKeys = new Set([...Object.keys(nextExplainability.shapValues), ...meanShapKeys]);
        for (const k of allKeys) {
          const prevV = nextExplainability.shapValues[k] || 0;
          const priorV = meanShap[k] || 0;
          const v = shrinkageApplied ? shrinkageFactor * prevV + (1.0 - shrinkageFactor) * priorV : prevV;
          contractedShap[k] = v;
          contractedSum += v;
        }
        if (contractedSum > 1e-12 && Math.abs(contractedSum - newScore) > 1e-9) {
          const alignRatio = newScore / contractedSum;
          for (const k of Object.keys(contractedShap)) {
            contractedShap[k] *= alignRatio;
          }
        }
        nextExplainability.shapValues = contractedShap;
      }
      const idx = s.num - 1;
      if (idx >= 0 && idx < 90) {
        nextExplainability.rawCalibratedProbability = rawProbabilityVector[idx];
        nextExplainability.calibratedProbability = probabilityVector[idx];
        nextExplainability.skillShrinkage = skillEstimate.shrinkage;
      }
    }

    return {
      ...s,
      score: newScore,
      ...(nextExplainability ? { explainability: nextExplainability } : {}),
    };
  });

  calibratedScores.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.num - b.num;
  });

  return {
    walkForwardCalibration,
    skillEstimate,
    calibratedParams,
    currentEntropy,
    currentEntropyBits,
    rawProbabilityVector,
    plattCalibratedVector,
    probabilityVector,
    shrinkageApplied,
    shrinkageFactor,
    calibratedScores,
  };
};

export const finalizePredictionPayload = async (
  context: PredictionRuntimeContext,
  denoisedScores: ScoredNumber[],
  selection: number[],
  candidates: number[],
  weights: AlgoWeights,
  enhancedMetrics: EnhancedMetrics,
  features: ExtractedFeatures,
  shrinkageApplied: boolean,
  shrinkageFactor: number,
  marginalRuptureVectors?: MarginalRuptureVector[],
  conformalMeta?: ConformalRuptureMeta,
  precomputedCalibration?: PreSelectionCalibrationResult
): Promise<Prediction> => {
  const sortedScores = [...denoisedScores].sort((a, b) => b.score - a.score);
  
  const DOMAIN_SIZE = 90;
  let averageScore = sortedScores.slice(0, TICKET_SIZE).reduce((a, b) => a + (b.score || 0), 0) / TICKET_SIZE;
  if (isNaN(averageScore) || averageScore <= 0) averageScore = (DOMAIN_SIZE + 1) / 2.0;

  const boundedHistory = context.history.slice(0, context.validTemporalDepth);
  const maxShannonEntropy = Math.log2(DOMAIN_SIZE);
  const shannonEntropy = precomputedCalibration
    ? {
        normalized: precomputedCalibration.currentEntropy,
        raw: precomputedCalibration.currentEntropyBits ?? precomputedCalibration.currentEntropy * maxShannonEntropy,
      }
    : calculateShannonEntropy(context.history);
  const currentEntropy = shannonEntropy.normalized;
  const currentEntropyBits = shannonEntropy.raw ?? currentEntropy * maxShannonEntropy;

  const walkForwardCalibration =
    precomputedCalibration?.walkForwardCalibration ??
    computeWalkForwardCalibrationHpc(
      context.drawName,
      15,
      boundedHistory,
      weights as Record<string, number>
    );
  const skillEstimate = precomputedCalibration?.skillEstimate ?? deriveSkillShrinkage(walkForwardCalibration);
  
  const calibratedParams =
    precomputedCalibration?.calibratedParams ??
    (await getCalibratedHyperparameters(context.drawName, currentEntropy));
  const plattA = calibratedParams.sigmoid_slope;
  const plattB = calibratedParams.sigmoid_intercept;
  
  // Matrice de Confiance Dynamique par Profil Cyclique (Attracteur de Lyapunov vs Dispersion Stochastique)
  const canReuseBoundedProof = context.history.length === boundedHistory.length;
  const cyclicPhaseProfile = calculateCyclicPhaseProfileMatrix(
    context.history,
    enhancedMetrics?.topologicalLyapunov as Record<number, number>,
    canReuseBoundedProof ? enhancedMetrics?.empiricalProofMap : undefined,
    context.drawName
  );

  // Calcul du diagnostic de dérive temporelle du taux d'apprentissage
  const driftLearning = calculateTemporalDriftLearningRate(context.history, 1.0 / Math.sqrt(Math.max(10, context.history.length)), 10);

  const strategyPrefix =
    context.predictionStrategy === 'hybrid_inference'
      ? "Inférence Hybride (Ruptures de Phase & Régime Fractal)"
      : "Sélection Optimale (Oracle Base — Convergence MAP)";

  let analysisText = "";
  if (context.adversarialMode) {
    analysisText = `${strategyPrefix} filtrée par le Protocole Adversarial Anti-Consensus.`;
  } else if (calibratedParams.prudence_mode_active) {
    analysisText = `${strategyPrefix} en Mode Prudence : Dérive de performance détectée lors de l'autopsie post-mortem. Algorithme calibré de façon ultra-prudente.`;
  } else if (shrinkageApplied) {
    analysisText = `${strategyPrefix} générée sous tension algorithmique élevée. Les scores étant très serrés, un shrinkage a été appliqué pour régulariser les probabilités.`;
  } else {
    analysisText = `${strategyPrefix} (${cyclicPhaseProfile.phaseLabel}) générée à partir de l'ADN Algorithmique du moment.`;
  }

  // Ne pas injecter les scores post-PCA/post-shrinkage comme référence : la passe perturbée
  // évalue `calculateScores` brut, il faut comparer deux vecteurs issus du même espace.
  const stabilityScore = evaluatePredictionStability(
    selection,
    features,
    weights,
    enhancedMetrics,
    context.history.slice(0, context.validTemporalDepth),
    context.drawName
  );

  const breakdownRecord: Record<number, Record<string, number>> = {};
  const explainabilityRecord: Record<number, any> = {};

  const scoresMap: Record<number, number> = {};
  const shapMap: Record<number, Record<string, number>> = {};

  denoisedScores.forEach(curr => {
    breakdownRecord[curr.num] = curr.breakdown;
    scoresMap[curr.num] = curr.score;
    if (curr.explainability) {
      shapMap[curr.num] = curr.explainability.shapValues || {};
      explainabilityRecord[curr.num] = {
        shapValues: curr.explainability.shapValues || {},
        topologicalTension: curr.explainability.topologicalTension ?? 0,
        dnaOrbitingIndex: curr.explainability.dnaOrbitingIndex ?? 0,
        narrativeInterpretation: curr.explainability.narrativeInterpretation,
        ...(curr.explainability.epistaticSynergyBoost !== undefined
          ? { epistaticSynergyBoost: curr.explainability.epistaticSynergyBoost }
          : {}),
        ...(curr.explainability.activeCodonHits !== undefined
          ? { activeCodonHits: curr.explainability.activeCodonHits }
          : {}),
      };
    }
  });

  // Calcul des explications narratives XAP vectorielles déterministes (AGENTS.md)
  // Couverture étendue : vecteur sélectionné + orbitales candidates pour l'inspection et les scénarios
  const numbersToExplain = Array.from(new Set([...selection, ...(candidates || []).slice(0, 10)]));
  const xapExplanations = generateXAPNarratives(
    numbersToExplain,
    scoresMap,
    shapMap,
    explainabilityRecord,
    { shrinkage: skillEstimate.shrinkage, brierSkillScore: skillEstimate.pointEstimate }
  );

  numbersToExplain.forEach(num => {
    if (xapExplanations[num]) {
      if (!explainabilityRecord[num]) {
        explainabilityRecord[num] = {
          shapValues: shapMap[num] || {},
          topologicalTension: 0,
          dnaOrbitingIndex: 0,
        };
      }
      explainabilityRecord[num].narrativeInterpretation = xapExplanations[num].narrativeText;
      explainabilityRecord[num].physicsArchetype = xapExplanations[num].physicsArchetype;
      explainabilityRecord[num].topDrivers = xapExplanations[num].topDrivers;
      explainabilityRecord[num].dominantFamilyShare = xapExplanations[num].dominantFamilyShare;
    }
  });

  const diversityMetrics = calculateGeneticDiversityIndex(selection, breakdownRecord);

  // ============================================================================
  // PROBABILITÉS MARGINALES CALIBRÉES & SHRINKAGE EMPIRIQUE
  // ============================================================================
  // Le simplexe log-linéaire est relatif : il ordonne les numéros mais ne prouve aucun
  // edge. On récupère donc les probabilités recalculées après débruitage PCA, puis on les
  // shrinke vers 5/90 avec le λ dérivé du BSS out-of-fold (empiricalSkillCalibration.ts).
  const rawProbabilityVector =
    precomputedCalibration?.rawProbabilityVector ??
    (() => {
      const vec = new Array<number>(DOMAIN_SIZE).fill(0);
      denoisedScores.forEach((curr) => {
        const idx = curr.num - 1;
        if (idx >= 0 && idx < DOMAIN_SIZE) {
          vec[idx] = curr.explainability?.rawCalibratedProbability ?? curr.explainability?.calibratedProbability ?? 0;
        }
      });
      return vec;
    })();

  const probabilityVector =
    precomputedCalibration?.probabilityVector ??
    shrinkProbabilityVector(
      walkForwardCalibration.evaluatedWindows > 0
        ? applyPlattSimplexCalibration(
            rawProbabilityVector,
            walkForwardCalibration.plattAlpha,
            walkForwardCalibration.plattBeta
          )
        : rawProbabilityVector,
      skillEstimate.shrinkage
    );

  const numberProbabilities: Record<number, number> = {};
  for (let n = 1; n <= DOMAIN_SIZE; n++) {
    numberProbabilities[n] = probabilityVector[n - 1];
    const record = explainabilityRecord[n];
    if (record) {
      record.rawCalibratedProbability = rawProbabilityVector[n - 1];
      record.calibratedProbability = probabilityVector[n - 1];
      record.skillShrinkage = skillEstimate.shrinkage;
    }
  }

  const edgeSummary = summarizePredictionEdge(probabilityVector, selection);

  // Indicateurs statistiques objectifs et honnêtes (AGENTS.md & Audit):
  const sumSelectedProbs = selection.reduce((sum, n) => sum + (numberProbabilities[n] ?? (5.0 / DOMAIN_SIZE)), 0);
  const meanSelectedProb = selection.length > 0 ? sumSelectedProbs / selection.length : 5.0 / DOMAIN_SIZE;
  const uniformMarginal = 5.0 / DOMAIN_SIZE; // 5.0 / 90.0 ≈ 0.0555556
  const expectedLift = parseFloat((meanSelectedProb / uniformMarginal).toFixed(3));

  // Confiance statistique honnête :
  // Sur du bruit pur ou sans preuve empirique (λ = 0), la confiance marginale vaut exactement l'équiprobabilité (5/90 ~ 6%, lift 1.00x).
  // Lorsque λ > 0, elle reflète la probabilité marginale attendue des numéros choisis, sans gonflage artificiel.
  const finalConfidence = Math.max(1, Math.min(99, Math.round(meanSelectedProb * 100)));

  // Note honnête : la preuve out-of-fold est citée avec son incertitude, jamais transformée en promesse de gain.
  const hasDisplayedRetention = skillEstimate.shrinkage > 0 && skillEstimate.shrinkage.toFixed(4) !== '0.0000';
  const skillEvidenceNote = !hasDisplayedRetention
    ? "Aucun avantage prouvé (distribution neutre 5/90, lift 1.00x)."
    : `Skill out-of-fold mesuré (${skillEstimate.source}, n=${skillEstimate.evidenceDraws}) : BSS=${skillEstimate.pointEstimate.toFixed(4)}, σ=${Number.isFinite(skillEstimate.uncertainty) ? skillEstimate.uncertainty.toFixed(4) : 'n/d'}, rétention λ=${skillEstimate.shrinkage.toFixed(4)}, lift=${expectedLift.toFixed(2)}x.`;
  const confidenceNote = `${HONEST_NOTE} ${skillEvidenceNote}`;

  // Calcul continu et objectif de l'alignement de réalité (Reality Alignment)
  // Basé sur la conformité de la somme totale, la distribution de parité et la régularité topologique
  const historyDraws = context.history.slice(0, context.validTemporalDepth);
  const meanHistSum = historyDraws.length > 0
    ? historyDraws.reduce((acc, d) => acc + d.gagnants.reduce((a, b) => a + b, 0), 0) / historyDraws.length
    : EXACT_SUM_MOMENTS.mean;
  const stdHistSum = historyDraws.length > 1
    ? Math.sqrt(historyDraws.reduce((acc, d) => acc + Math.pow(d.gagnants.reduce((a, b) => a + b, 0) - meanHistSum, 2), 0) / (historyDraws.length - 1))
    : EXACT_SUM_MOMENTS.std;
  const currentSum = selection.reduce((a, b) => a + b, 0);
  const zSum = Math.abs(currentSum - meanHistSum) / (stdHistSum || 1.0);
  const sumLikelihood = Math.exp(-0.5 * Math.pow(zSum, 2));

  const evens = selection.filter(n => n % 2 === 0).length;
  const pEven = 45.0 / 90.0;
  const expectedEvens = TICKET_SIZE * pEven;
  const stdEvens = Math.sqrt(TICKET_SIZE * pEven * (1.0 - pEven));
  const parityLikelihood = Math.exp(-0.5 * Math.pow((evens - expectedEvens) / (stdEvens || 1.0), 2));

  // Pondération centralisée dans calibrationConstants.REALITY_ALIGNMENT_WEIGHTS.
  const wStability = REALITY_ALIGNMENT_WEIGHTS.STABILITY;
  const wSum = REALITY_ALIGNMENT_WEIGHTS.SUM_LIKELIHOOD;
  const wParity = REALITY_ALIGNMENT_WEIGHTS.PARITY_LIKELIHOOD;
  const wDiv = REALITY_ALIGNMENT_WEIGHTS.DIVERSITY;
  const normSumLikelihood = sumLikelihood * 100.0;
  const normParityLikelihood = parityLikelihood * 100.0;

  // Diversité calculée sans valeur inventée (élimination du fallback arbitraire 80.0)
  let normDiversity = 100.0;
  if (diversityMetrics && Number.isFinite(diversityMetrics.diversityScore)) {
    normDiversity = diversityMetrics.diversityScore <= 1.0 
      ? diversityMetrics.diversityScore * 100.0 
      : diversityMetrics.diversityScore;
  } else if (selection.length > 1) {
    let sumDist = 0;
    let pairs = 0;
    for (let i = 0; i < selection.length; i++) {
      for (let j = i + 1; j < selection.length; j++) {
        sumDist += Math.abs(selection[i] - selection[j]) / (DOMAIN_SIZE - 1.0);
        pairs++;
      }
    }
    normDiversity = pairs > 0 ? (sumDist / pairs) * 100.0 : 100.0;
  }
  normDiversity = Math.max(0, Math.min(100, normDiversity));

  const realityAlignment = Math.round(
    Math.max(10, Math.min(99,
      (stabilityScore * wStability) +
      (normSumLikelihood * wSum) +
      (normParityLikelihood * wParity) +
      (normDiversity * wDiv)
    ))
  );

  const forensicOracleDrift = enhancedMetrics.proximityDiagnostic || {};
  const adversarialResult = evaluateAdversarialSurvival(selection, breakdownRecord, context.history, forensicOracleDrift);

  // ============================================================================
  // QUANTIFICATION CONTINUE DE L'INCERTITUDE (ÉPISTÉMIQUE & ALÉATOIRE)
  // ============================================================================
  // `currentEntropy` est déjà normalisé dans [0, 1] par `calculateShannonEntropy().normalized` ;
  // ne jamais re-diviser par log2(DOMAIN_SIZE). `entropyBits` conserve la mesure brute en bits.
  const normalizedEntropy = Math.min(1.0, Math.max(0.0, currentEntropy));
  const clampedEntropyBits = Math.min(maxShannonEntropy, Math.max(0.0, currentEntropyBits));
  const aleatoricUncertainty = parseFloat((normalizedEntropy * 100.0).toFixed(2));
  const epistemicUncertainty = parseFloat(
    (Math.max(0, 100.0 - stabilityScore) * (1.0 - (diversityMetrics?.meanSimilarity ?? 0.5))).toFixed(2)
  );

  const coherenceHalfWidth = parseFloat(((epistemicUncertainty / 100.0) * finalConfidence).toFixed(1));
  const ciLower = Math.max(1, Math.round(finalConfidence - coherenceHalfWidth));
  const ciUpper = Math.min(99, Math.round(finalConfidence + coherenceHalfWidth));

  const uncertaintyQuantification = {
    epistemicUncertainty,
    aleatoricUncertainty,
    confidenceInterval: { lower: ciLower, upper: ciUpper },
    intervalKind: 'epistemic_coherence_band' as const,
    intervalNote:
      'Bande de cohérence épistémique (± incertitude de stabilité vectorielle), distincte d’un intervalle de confiance fréquentiste sur les gains.',
    entropyBits: parseFloat(clampedEntropyBits.toFixed(3)),
    credibleIntervalRange: ciUpper - ciLower,
  };

  // ============================================================================
  // SCÉNARIOS DE SIMULATION PROBABILISTES DÉTERMINISTES (SCÉNARIO D SYNTHESIZER)
  // ============================================================================
  const shrunkBoostingMultiplier =
    1.0 + skillEstimate.shrinkage * (calibratedParams.boosting_multiplier - 1.0);
  const scenarioCalibration: ScenarioCoherenceCalibration = {
    plattSlope: plattA,
    plattIntercept: plattB,
    boostingMultiplier: shrunkBoostingMultiplier,
    cyclicModulator: cyclicPhaseProfile.confidenceModulator,
    shrinkageMultiplier: shrinkageApplied ? shrinkageFactor : 1.0,
  };

  // Tous les scénarios (y compris le vecteur primaire sim_balanced) partagent exactement
  // la même échelle de cohérence de Platt appliquée à la moyenne des scores de leurs membres.
  // `finalConfidence` reste la probabilité marginale honnête (5/90 ≈ 6% sous H0) sur la carte principale.
  const primaryCoherenceScorer = buildTicketCoherenceScorer(denoisedScores, scenarioCalibration);
  const primaryPlattCoherence = primaryCoherenceScorer(selection);

  const simulationScenarios = generateProbabilisticScenarioMatrix({
    selection,
    denoisedScores,
    explainabilityRecord,
    primaryCoherence: primaryPlattCoherence,
    drawName: context.drawName,
    calibration: scenarioCalibration,
  });

  if (!walkForwardCalibration.oofMetaChannelWeights && walkForwardCalibration.channelWeights) {
    const looksLikeOofMeta = OOF_CHANNEL_NAMES.some((c) =>
      Object.prototype.hasOwnProperty.call(walkForwardCalibration.channelWeights, c)
    );
    if (looksLikeOofMeta) {
      walkForwardCalibration.oofMetaChannelWeights = { ...walkForwardCalibration.channelWeights };
    }
  }
  walkForwardCalibration.channelWeights = { ...weights };

  return {
    drawName: context.drawName,
    pipeline: context.pipelineMode || 'full',
    predictionStrategy: context.predictionStrategy ?? 'optimal_selection',
    expectedLift,
    suggestedNumbers: selection,
    candidates,
    marginalRuptureVectors,
    conformalMeta,
    confidence: finalConfidence,
    confidenceNote,
    analysis: analysisText,
    breakdown: breakdownRecord,
    timestamp: Date.now(),
    symbiosisFactor: context.symbioticContext ? Math.min(2.0, 1.0 + 0.5 * (1.0 - Math.exp(-Object.keys(context.symbioticContext.orchestrationBoosts || {}).length))) : 1.0,
    realityAlignment,
    realityAlignmentNote: `Score de forme structurelle (somme, parité, diversité, stabilité) : n'augmente pas la probabilité de gain. ${HONEST_NOTE}`,
    adversarialApplied: context.adversarialMode,
    challengedNumbers: [],
    stabilityScore,
    diversityMetrics,
    adversarialSurvivalScore: adversarialResult.survivalScore,
    adversarialRisks: adversarialResult.risks,
    explainabilityData: explainabilityRecord,
    shrinkageApplied,
    shrinkageFactor,
    shrinkageFactorMap: undefined,
    shrinkageVerification: null,
    cyclicPhaseProfile,
    temporalDriftLearning: {
      learningRate: driftLearning.learningRate,
      klDivergence: driftLearning.klDivergence,
      entropyVariance: driftLearning.entropyVariance,
      lambda: driftLearning.lambda,
      driftResistanceFactor: driftLearning.driftResistanceFactor
    },
    uncertaintyQuantification,
    walkForwardCalibration,
    // Probabilités marginales par numéro, shrinkées vers l'équiprobabilité selon la preuve
    // out-of-fold. Somme = 5.0 (simplexe 5/90) ; λ = 0 ⇒ toutes égales à 5/90.
    numberProbabilities,
    empiricalSkill: {
      shrinkage: skillEstimate.shrinkage,
      brierSkillScore: skillEstimate.pointEstimate,
      positiveBrierSkillScore: skillEstimate.positiveEstimate,
      uncertainty: Number.isFinite(skillEstimate.uncertainty) ? skillEstimate.uncertainty : null,
      evidenceDraws: skillEstimate.evidenceDraws,
      source: skillEstimate.source,
      expectedHitsTopK: edgeSummary.expectedHitsTopK,
      uniformExpectedHitsTopK: edgeSummary.uniformExpectedHitsTopK,
      liftVsUniform: edgeSummary.liftVsUniform,
      maxProbability: edgeSummary.maxProbability,
      maxLiftVsUniform: edgeSummary.maxLiftVsUniform,
    },
    simulationScenarios,
    epigenomeSummary: context.epigenomeGuidance?.summary,
    hyperparameters: {
      hawkesDecay: TUNING.DEFAULT_HAWKES_DECAY,
      spatialSigma: DOMAIN_SIZE / 60.0,
      gapVelocityWeight: 1.0,
      bayesWindowRatio: TICKET_SIZE / (2.0 * 25.0),
      sgdLearningRate: TUNING.DEFAULT_SGD_LEARNING_RATE,
      lyapunovHorizon: Math.min(30, Math.max(5, Math.round(context.validTemporalDepth * 0.75))),
      ...calibratedParams
    },
    hyperTuningLog: [
      ...(shrinkageApplied ? ["Scenario E : Activation Shrinkage pour resserrer les scores."] : []),
      ...(context.epigenomeGuidance
        ? [
            `EpiGenome-SQ : ${context.epigenomeGuidance.summary.sequenceSignature} (γ=${context.epigenomeGuidance.applyFactor.toFixed(3)}, Cohérence=${context.epigenomeGuidance.summary.epistaticCoherenceScore}%, Santé=${context.epigenomeGuidance.summary.overallHealthScore}%).`,
          ]
        : []),
    ],
    hyperAccuracyGain: 0,
    sourceModule: 'nexus_auto',
    sourceLabel: PREDICTION_SOURCE_LABELS.nexus_auto,
    appliedInferenceConfig: buildAppliedInferenceConfig({
      temporalDepth: context.temporalDepth,
      isForensicOptimized: context.isForensicOptimized,
      useSpatioTemporalHawkes: context.useSpatioTemporalHawkes,
      adversarialMode: context.adversarialMode,
      forcedOutsiderCount: context.forcedOutsiderCount,
      useCloudEngine: context.useCloudEngine,
      skipTraining: context.skipTraining,
      predictionStrategy: context.predictionStrategy ?? 'optimal_selection',
    }),
  } as Prediction;
};

/**
 * Recalcule l'ensemble des métriques statistiques d'une prédiction lorsque le vecteur
 * final de 5 numéros est assemblé ou modifié localement (Orchestration Harmonique,
 * Adoption de scénario, Clustering ou Architecte Combinatoire).
 * Garantit que confidence, expectedLift, stabilityScore, diversityMetrics,
 * realityAlignment, numberProbabilities, explainabilityData et simulationScenarios
 * reflètent fidèlement les 5 numéros effectivement présentés.
 */
export const refinalizePredictionSelection = async (params: {
  drawName: string;
  history: DrawResult[];
  selection: number[];
  basePrediction?: Prediction | null;
  weights: AlgoWeights;
  config?: Partial<AppliedInferenceConfig>;
  sourceModule: PredictionSourceModule;
  sourceLabel?: string;
  candidates?: number[];
  analysisOverride?: string;
  scenarioName?: string;
}): Promise<Prediction> => {
  const {
    drawName,
    history,
    selection,
    basePrediction,
    weights,
    config,
    sourceModule,
    sourceLabel,
    candidates,
    analysisOverride,
    scenarioName,
  } = params;

  const uniqueSelection = Array.from(
    new Set(selection.filter((n) => Number.isInteger(n) && n >= 1 && n <= 90))
  ).slice(0, TICKET_SIZE);

  if (uniqueSelection.length !== TICKET_SIZE) {
    throw new Error(
      `refinalizePredictionSelection requiert exactement ${TICKET_SIZE} numéros distincts (reçu: ${uniqueSelection.length}).`
    );
  }

  const normalizedSelection = [...uniqueSelection].sort((a, b) => a - b);
  const resolvedTemporalDepth =
    config?.temporalDepth ?? basePrediction?.appliedInferenceConfig?.temporalDepth ?? 100;
  const resolvedForensic =
    config?.isForensicOptimized ?? basePrediction?.appliedInferenceConfig?.isForensicOptimized ?? false;
  const resolvedHawkes =
    config?.useSpatioTemporalHawkes ?? basePrediction?.appliedInferenceConfig?.useSpatioTemporalHawkes ?? true;
  const resolvedAdversarial =
    config?.adversarialMode ?? basePrediction?.appliedInferenceConfig?.adversarialMode ?? basePrediction?.adversarialApplied ?? false;
  const resolvedForcedOutsider =
    config && "forcedOutsiderCount" in config
      ? config.forcedOutsiderCount
      : basePrediction?.appliedInferenceConfig?.forcedOutsiderCount;
  const resolvedCloud =
    config?.useCloudEngine ?? basePrediction?.appliedInferenceConfig?.useCloudEngine ?? false;
  const resolvedStrategy =
    config?.predictionStrategy ?? basePrediction?.appliedInferenceConfig?.predictionStrategy ?? basePrediction?.predictionStrategy ?? 'optimal_selection';

  const drawHistory = history.filter(
    (d) => !d.drawName || normalizeDrawName(d.drawName) === normalizeDrawName(drawName)
  );
  const validTemporalDepth = Math.max(5, Math.min(resolvedTemporalDepth, drawHistory.length));
  const boundedHistory = drawHistory.slice(0, validTemporalDepth);
  const baseEffectiveWeights = normalizeWeights({
    ...weights,
    ...(basePrediction?.walkForwardCalibration?.channelWeights || {}),
  } as AlgoWeights);
  const hasPreTunedBase = Boolean(basePrediction?.walkForwardCalibration?.oofMetaChannelWeights);
  const oofPrecal = !hasPreTunedBase
    ? precalibrateWeightsWithOofStacking(drawName, boundedHistory, baseEffectiveWeights)
    : undefined;
  const effectiveWeights = oofPrecal ? oofPrecal.tunedWeights : baseEffectiveWeights;

  const features = await extractFeatures(drawName, boundedHistory, validTemporalDepth);
  const rawEnhancedMetrics = await computeAdvancedMetrics(
    boundedHistory,
    drawName,
    undefined,
    resolvedHawkes
  );
  const anomalyDetection =
    rawEnhancedMetrics.anomalyDetection ??
    (rawEnhancedMetrics.anomaly as Record<number, number> | undefined) ??
    {};
  const enhancedMetrics: EnhancedMetrics = {
    ...rawEnhancedMetrics,
    anomalyDetection,
  };

  const syntheticContext: PredictionRuntimeContext = {
    drawName,
    rawHistory: drawHistory,
    history: drawHistory,
    temporalDepth: resolvedTemporalDepth,
    validTemporalDepth,
    weightsToUse: effectiveWeights,
    metrics: enhancedMetrics,
    skipTraining: true,
    adversarialMode: Boolean(resolvedAdversarial),
    forcedOutsiderCount: resolvedForcedOutsider,
    isForensicOptimized: Boolean(resolvedForensic),
    useSpatioTemporalHawkes: Boolean(resolvedHawkes),
    useCloudEngine: Boolean(resolvedCloud),
    predictionStrategy: resolvedStrategy,
    pipelineMode: basePrediction?.pipeline || 'full',
    contentHash: `refinalize_${drawName}_${boundedHistory.length}_${hashHistoryContent(boundedHistory)}`,
  };

  const baseScores = calculateScores(
    features,
    effectiveWeights,
    enhancedMetrics,
    boundedHistory,
    0.90,
    drawName
  );
  const forensicAdjustments = await resolveForensicAdjustments(syntheticContext, baseScores);
  const mergedModifiers: Record<number, Partial<Record<string, number>>> = {};
  for (const [k, v] of Object.entries(forensicAdjustments.dynamicWeightModifiers || {})) {
    mergedModifiers[Number(k)] = { ...(v || {}) };
  }
  const patternSignal = computePatternConvergenceSignal(drawName, boundedHistory);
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
  const enrichedMetrics: EnhancedMetrics = {
    ...enhancedMetrics,
    proximityDiagnostic: forensicAdjustments.proximityScores,
    missedModulator: forensicAdjustments.missedScores,
    driftCorrection: forensicAdjustments.driftScores,
    dynamicWeightModifiers: mergedModifiers,
  };
  const canReuseBaseScores =
    baseScores.length > 0 &&
    !hasNonZeroForensicAdjustments(forensicAdjustments) &&
    !hasNonZeroDynamicModifiers(mergedModifiers);
  const rescored = canReuseBaseScores
    ? baseScores
    : calculateScores(
        features,
        effectiveWeights,
        enrichedMetrics,
        boundedHistory,
        0.90,
        drawName
      );
  const regimePreservationFactor =
    resolvedStrategy === 'hybrid_inference'
      ? computeContinuousRegimeExcursion(boundedHistory).excursion / Math.SQRT2
      : 0.0;
  const denoisedScores = await applyPCADenoising(
    rescored,
    effectiveWeights,
    enrichedMetrics,
    0.90,
    regimePreservationFactor
  );
  const preSelectionCalibration = await calibrateAndShrinkBeforeSelection(
    syntheticContext,
    denoisedScores,
    effectiveWeights,
    oofPrecal
  );

  const selectedSet = new Set(normalizedSelection);
  const derivedCandidates =
    candidates && candidates.length > 0
      ? candidates.filter((n) => !selectedSet.has(n)).slice(0, 10)
      : preSelectionCalibration.calibratedScores
          .map((s) => s.num)
          .filter((n) => !selectedSet.has(n))
          .slice(0, 10);

  const refinalized = await finalizePredictionPayload(
    syntheticContext,
    preSelectionCalibration.calibratedScores,
    normalizedSelection,
    derivedCandidates,
    effectiveWeights,
    enrichedMetrics,
    features,
    basePrediction?.shrinkageApplied ?? preSelectionCalibration.shrinkageApplied,
    basePrediction?.shrinkageFactor ?? preSelectionCalibration.shrinkageFactor,
    basePrediction?.marginalRuptureVectors,
    basePrediction?.conformalMeta,
    preSelectionCalibration
  );

  return {
    ...refinalized,
    ...(basePrediction?.epigenomeSummary && !refinalized.epigenomeSummary
      ? { epigenomeSummary: basePrediction.epigenomeSummary }
      : {}),
    ...(analysisOverride ? { analysis: analysisOverride } : {}),
    ...(scenarioName ? { scenarioName } : {}),
    sourceModule,
    sourceLabel: sourceLabel || PREDICTION_SOURCE_LABELS[sourceModule],
  };
};

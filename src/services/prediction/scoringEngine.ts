import { AlgoWeights, ScoreBreakdown, AlgoKey } from "../../shared/prediction.types";
import {
  computeMicroDnaSpectralPowers,
  createMicroDnaContext,
  type PrecomputedMicroDnaContext,
} from "./microDnaService";
import { sigmoid } from "./deterministicCore";
import { ExtractedFeatures } from "./featureExtractor";
import { denoiseFeaturesKernelPCA_wrapper } from "../mathService";
import type { DrawResult } from "../../types";
import { algorithmRegistry, AlgorithmContext, getAlgorithmsForContext } from "./algorithmRegistry";
import './coreAlgorithms';
import { EnhancedMetrics } from './metrics.types';
import { normalizeWeights, computeEmpiricalBayesProofCredibility } from "./weightsManager";
import { resolveWeightsWithExpertBiasDecay } from "./expertBiasService";
import { logger } from "../../utils/logger";
import { calculateCyclicPhaseProfileMatrix } from "./dynamicProfileMatrix";
import { parseDateSafely } from "../../utils/dateUtils";
import { deriveSeedFromHistory } from "../../utils/deterministicSeed";
import { drawHasMachineNumbers, computeMachineCoverage } from "../../constants";
import { computeTensorFusion25DHpc } from "../wasm/lotoEngineBridge";
import type { EpigenomeScoringContext } from "./epigenomeLiveAdapter";

export interface ScoredNumber {
  num: number;
  score: number;
  breakdown: ScoreBreakdown;
  explainability?: {
    shapValues: Record<string, number>; // Contribution of each algo to the final score (0-100)
    topologicalTension: number;
    dnaOrbitingIndex: number;
    narrativeInterpretation?: string;
    // Poids effectif figé par (numéro, algo) tel qu'appliqué dans la passe nominale : intègre déjà
    // les modifiers dynamiques, la phase cyclique, la résonance Micro-ADN et la mise à zéro des algos
    // en échec. Le re-score PCA le réutilise pour garantir une pondération IDENTIQUE entre les deux passes.
    effectiveWeights?: Record<string, number>;
    calibratedProbability?: number;
    rawCalibratedProbability?: number;
    skillShrinkage?: number;
    logLinearLogit?: number;
    epistaticSynergyBoost?: number;
    activeCodonHits?: number;
  };
}

const LOGISTIC_APPROX_FACTOR = 1.702; // Constante mathématique fondamentale (Minimax CDF Normale)

const getMedian = (arr: number[]): number => {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

const getMAD = (arr: number[], median: number): number => {
  if (arr.length === 0) return 0;
  const absDeviations = arr.map(v => Math.abs(v - median));
  const mad = getMedian(absDeviations);
  return mad * 1.4826; // Facteur de consistance pour distribution normale
};

const getModifiedZScore = (
  val: number,
  median: number,
  mad: number,
  fallbackScale: number = 0
): number => {
  if (mad > 1e-6) {
    return (0.6745 * (val - median)) / mad;
  }
  if (fallbackScale > 1e-6) {
    return (val - median) / fallbackScale;
  }
  return 0;
};

/**
 * Décorrélation informationnelle anti-colinéarité entre les algorithmes actifs :
 * Calcule la matrice de corrélation de Pearson instantanée R (K x K) sur les 90 numéros
 * et pondère continûment chaque algorithme par son unicité informationnelle :
 *   w_k^{eff} = w_k / (1 + \sum_{j \neq k} w_j * \max(0, r_{k,j})^2)
 * Les algorithmes redondants partagent leur masse tandis que les détecteurs orthogonaux
 * conservent 100 % de leur pouvoir discriminant.
 */
export const computeOrthogonalUniquenessWeights = (
  algoValues: Record<string, number[]>,
  weights: AlgoWeights,
  failedAlgos: Set<string> = new Set()
): AlgoWeights => {
  const activeKeys = (Object.keys(weights) as AlgoKey[]).filter(
    (k) => !failedAlgos.has(k) && (Number(weights[k]) || 0) > 0 && (algoValues[k]?.length || 0) > 1
  );

  if (activeKeys.length <= 1) {
    return { ...weights };
  }

  // Standardisation centrée-réduite de chaque vecteur de scores sur [1..N]
  const standardized: Record<string, Float64Array> = {};
  const validSignalKeys: AlgoKey[] = [];

  for (const key of activeKeys) {
    const vals = algoValues[key];
    const n = vals.length;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += vals[i];
    const mean = sum / n;

    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const d = vals[i] - mean;
      sumSq += d * d;
    }
    const std = Math.sqrt(sumSq / n);
    if (std > 1e-6) {
      const normVec = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        normVec[i] = (vals[i] - mean) / std;
      }
      standardized[key] = normVec;
      validSignalKeys.push(key);
    }
  }

  if (validSignalKeys.length === 0) {
    return { ...weights };
  }

  // Calcul de la pénalité continue de colinéarité positive pour chaque algorithme
  // Tout gène à variance nulle (std <= 1e-6, ex: 50.0 constant sur 90 boules) reçoit un poids effectif strictement nul.
  const rawAdjusted: AlgoWeights = { ...weights };
  let totalOriginalMass = 0;
  let totalAdjustedMass = 0;

  for (const keyK of activeKeys) {
    const wK = Number(weights[keyK]) || 0;
    totalOriginalMass += wK;
    const vecK = standardized[keyK];
    if (!vecK) {
      rawAdjusted[keyK] = 0;
      continue;
    }

    const n = vecK.length;
    let redundancySum = 0;
    for (const keyJ of validSignalKeys) {
      if (keyJ === keyK) continue;
      const wJ = Number(weights[keyJ]) || 0;
      if (wJ <= 0) continue;
      const vecJ = standardized[keyJ];
      let dot = 0;
      for (let i = 0; i < n; i++) {
        dot += vecK[i] * vecJ[i];
      }
      const rKJ = Math.max(-1.0, Math.min(1.0, dot / n));
      if (rKJ > 0) {
        redundancySum += wJ * (rKJ * rKJ);
      }
    }

    const uniquenessFactor = 1.0 / (1.0 + redundancySum);
    const wEff = wK * uniquenessFactor;
    rawAdjusted[keyK] = wEff;
    totalAdjustedMass += wEff;
  }

  // Conservation exacte de la masse totale sur le simplexe
  if (totalAdjustedMass > 1e-9 && totalOriginalMass > 0) {
    const scale = totalOriginalMass / totalAdjustedMass;
    for (const keyK of activeKeys) {
      rawAdjusted[keyK] = (Number(rawAdjusted[keyK]) || 0) * scale;
    }
  }

  return rawAdjusted;
};

export interface SimplexFusionResult {
  probabilities: Float64Array;
  logits: Float64Array;
}

const projectCappedSimplex = (
  rawMasses: Float64Array,
  targetMass: number
): Float64Array => {
  const count = rawMasses.length;
  const target = Math.max(0, Math.min(count, targetMass));
  const probabilities = new Float64Array(count);
  if (count === 0 || target === 0) return probabilities;

  let totalMass = 0;
  for (let i = 0; i < count; i++) {
    const mass = rawMasses[i];
    if (Number.isFinite(mass) && mass > 0) totalMass += mass;
  }
  if (totalMass <= 0) {
    probabilities.fill(target / count);
    return probabilities;
  }

  const safeMass = (index: number): number =>
    Number.isFinite(rawMasses[index]) ? Math.max(0, rawMasses[index]) : 0;
  const orderedIndices = Array.from({ length: count }, (_, index) => index)
    .sort((a, b) => safeMass(b) - safeMass(a) || a - b);
  let remainingTarget = target;
  let remainingMass = totalMass;

  for (let position = 0; position < orderedIndices.length; position++) {
    const index = orderedIndices[position];
    if (remainingTarget <= 0) break;
    if (remainingMass <= Number.EPSILON * totalMass) {
      const uniformMass = remainingTarget / (orderedIndices.length - position);
      for (let rest = position; rest < orderedIndices.length; rest++) {
        probabilities[orderedIndices[rest]] = uniformMass;
      }
      break;
    }

    const mass = safeMass(index);
    const scale = remainingTarget / remainingMass;
    if (scale * mass <= 1) {
      for (let rest = position; rest < orderedIndices.length; rest++) {
        const remainingIndex = orderedIndices[rest];
        probabilities[remainingIndex] = safeMass(remainingIndex) * scale;
      }
      break;
    }

    probabilities[index] = 1;
    remainingTarget -= 1;
    remainingMass -= mass;
  }

  const residual = target - probabilities.reduce((sum, probability) => sum + probability, 0);
  if (residual !== 0) {
    const adjustIndex = orderedIndices.find((index) =>
      residual > 0 ? probabilities[index] < 1 : probabilities[index] > 0
    );
    if (adjustIndex !== undefined) {
      probabilities[adjustIndex] = Math.max(
        0,
        Math.min(1, probabilities[adjustIndex] + residual)
      );
    }
  }

  return probabilities;
};

/**
 * Fusionne K canaux de scores selon le méta-modèle log-linéaire sur le simplexe marginal :
 * logit(p_n) = sum_k w_k * logit(s_{k,n}) + beta_0
 * Contrainte fondamentale : Sum_{n=1}^{90} p_n = 5.0
 */
export const fuseChannelsLogLinearSimplex = (
  channelScores: Record<string, number[]>,
  weights: AlgoWeights
): SimplexFusionResult => {
  const TOTAL_NUMBERS = 90;
  const NUMBERS_PER_DRAW = 5.0;
  const uniformBaseRate = NUMBERS_PER_DRAW / TOTAL_NUMBERS;

  const activeKeys = Object.keys(channelScores).filter((k) => {
    const w = (weights as any)[k];
    const arr = channelScores[k];
    return typeof w === "number" && w > 0 && Array.isArray(arr) && arr.length >= TOTAL_NUMBERS;
  });

  let totalWeight = 0;
  for (const k of activeKeys) {
    totalWeight += (weights as any)[k] || 0;
  }

  const logits = new Float64Array(TOTAL_NUMBERS + 1);
  let maxLogit = -Infinity;

  for (let n = 1; n <= TOTAL_NUMBERS; n++) {
    let accLogOdds = 0;
    if (totalWeight > 0) {
      for (const k of activeKeys) {
        const wNorm = ((weights as any)[k] || 0) / totalWeight;
        const scores = channelScores[k];
        const rawVal = scores.length === 91 ? scores[n] : scores[n - 1];
        const sVal = Math.max(1e-12, Number(rawVal) || 0);
        const odds = Math.max(1e-12, sVal / uniformBaseRate);
        accLogOdds += wNorm * Math.log(odds);
      }
    }
    logits[n] = accLogOdds;
    if (accLogOdds > maxLogit) {
      maxLogit = accLogOdds;
    }
  }

  let sumExp = 0;
  const expZ = new Float64Array(TOTAL_NUMBERS + 1);
  for (let n = 1; n <= TOTAL_NUMBERS; n++) {
    const e = Math.exp(logits[n] - maxLogit);
    expZ[n] = e;
    sumExp += e;
  }

  const normalizedProbabilities =
    sumExp > 1e-12
      ? projectCappedSimplex(expZ.slice(1), NUMBERS_PER_DRAW)
      : new Float64Array(TOTAL_NUMBERS).fill(uniformBaseRate);
  const probabilities = new Float64Array(TOTAL_NUMBERS + 1);
  for (let n = 1; n <= TOTAL_NUMBERS; n++) {
    probabilities[n] = normalizedProbabilities[n - 1];
  }

  return { probabilities, logits };
};

/**
 * Projection des scores de canaux sur le simplexe marginal (Σ p_n = K = 5) par stacking
 * log-linéaire. Isolée afin d'être rejouée après toute transformation des features —
 * notamment le débruitage PCA. Sans ce rejeu, `calibratedProbability` restait figée sur la
 * passe nominale et ne correspondait plus au classement final exporté.
 */
export const applyLogLinearSimplexProbabilities = (masterScores: ScoredNumber[]): void => {
  if (masterScores.length === 0) return;
  const uniformBaseRate = 5.0 / 90.0;

  const activeChannels = new Set<string>();
  masterScores.forEach((m) => {
    Object.keys(m.explainability?.effectiveWeights || {}).forEach((k) => activeChannels.add(k));
  });

  const robustStats: Record<string, { median: number; mad: number; std: number }> = {};
  activeChannels.forEach((k) => {
    const vals = masterScores.map((m) => Number(m.breakdown[k as AlgoKey]) || 0);
    const median = getMedian(vals);
    const mean = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
    const variance = vals.reduce((a, b) => a + (b - mean) * (b - mean), 0) / Math.max(1, vals.length);
    robustStats[k] = { median, mad: getMAD(vals, median), std: Math.sqrt(variance) };
  });

  // Bornage symétrique dérivé du domaine combinatoire N = 90 (eps = 1/90) :
  // garantit un log-odds strictement symétrique ∈ (-ln(89), +ln(89)) sans falaise à -27.63
  // lorsqu'un canal isolé diverge fortement ou présente un MAD nul.
  const domainEps = 1.0 / 90.0;
  const domainSpan = 1.0 - 2.0 * domainEps;

  const logits = new Float64Array(masterScores.length);
  let maxLogit = -Infinity;

  masterScores.forEach((m, idx) => {
    let weightedLogOdds = 0;
    let totalWeight = 0;
    const effWeights = m.explainability?.effectiveWeights || {};
    Object.keys(effWeights).forEach((k) => {
      const w = effWeights[k] || 0;
      const stats = robustStats[k];
      if (w > 0 && stats) {
        const val = Number(m.breakdown[k as AlgoKey]) || 0;
        const robustZ = getModifiedZScore(val, stats.median, stats.mad, stats.std);
        const squashed = 1.0 / (1.0 + Math.exp(-LOGISTIC_APPROX_FACTOR * robustZ));
        const pSym = domainEps + domainSpan * squashed;
        weightedLogOdds += w * Math.log(pSym / (1.0 - pSym));
        totalWeight += w;
      }
    });

    const fallbackLogit = m.score > 0
      ? Math.log(Math.max(1e-12, (m.score / 100.0) / uniformBaseRate))
      : 0;
    const baseLogit = totalWeight > 0 ? weightedLogOdds / totalWeight : fallbackLogit;
    const epiBoost = m.explainability?.epistaticSynergyBoost ?? 0;
    const epiLogitDelta =
      epiBoost !== 0 && m.score > 1e-9
        ? Math.tanh(epiBoost / Math.max(1e-6, m.score))
        : 0;
    logits[idx] = baseLogit + epiLogitDelta;
    if (logits[idx] > maxLogit) maxLogit = logits[idx];
  });

  let sumExp = 0;
  const expZ = new Float64Array(masterScores.length);
  for (let i = 0; i < masterScores.length; i++) {
    const e = Math.exp(logits[i] - maxLogit);
    expZ[i] = e;
    sumExp += e;
  }

  const probabilities =
    sumExp > 1e-12
      ? projectCappedSimplex(expZ, 5.0)
      : new Float64Array(masterScores.length).fill(uniformBaseRate);

  masterScores.forEach((m, idx) => {
    const p = probabilities[idx];
    if (m.explainability) {
      m.explainability.calibratedProbability = p;
      m.explainability.logLinearLogit = logits[idx];
    }
  });
};

/**
 * Modulation épistasique du 2ème ordre centrée (zéro biais global) :
 *   Δ_epi(n) = Σ_{(A,B)} c_{AB} √(w_A(n)·w_B(n)) (a_{A,n}·a_{B,n} - ā_A·ā_B)
 * Atténuée continûment par γ_epi et H / √5 sans nombres magiques.
 */
const applyEpistaticSecondOrderModulation = (
  masterScores: ScoredNumber[],
  activationsByKey: Record<string, Float64Array>,
  epigenomeCtx: EpigenomeScoringContext | null | undefined,
  hurstExponent: number
): void => {
  if (!epigenomeCtx || epigenomeCtx.applyFactor <= 0 || masterScores.length === 0) {
    return;
  }
  const N = masterScores.length;
  const gamma = Math.max(0, Math.min(1, epigenomeCtx.applyFactor));
  const H = Number.isFinite(hurstExponent) ? Math.min(1, Math.max(0.05, hurstExponent)) : 0.5;
  const scaleH = H / Math.sqrt(5);

  const keyMeans: Record<string, number> = {};
  const activeCouplings = epigenomeCtx.couplings.filter(
    (c) => Math.abs(c.couplingStrength) > 0 && activationsByKey[c.geneA] && activationsByKey[c.geneB]
  );

  if (activeCouplings.length > 0) {
    for (const key of Object.keys(activationsByKey)) {
      const vec = activationsByKey[key];
      let sum = 0;
      for (let i = 0; i < N; i++) sum += vec[i];
      keyMeans[key] = sum / N;
    }
  }

  const rawDeltas = new Float64Array(N);
  for (const coupling of activeCouplings) {
    const vecA = activationsByKey[coupling.geneA];
    const vecB = activationsByKey[coupling.geneB];
    const meanA = keyMeans[coupling.geneA] ?? 0.5;
    const meanB = keyMeans[coupling.geneB] ?? 0.5;
    const cStr = coupling.couplingStrength;

    for (let i = 0; i < N; i++) {
      const effW = masterScores[i].explainability?.effectiveWeights;
      const wA = effW?.[coupling.geneA] ?? 0;
      const wB = effW?.[coupling.geneB] ?? 0;
      if (wA <= 0 || wB <= 0) continue;
      const centeredInteraction = vecA[i] * vecB[i] - meanA * meanB;
      rawDeltas[i] += cStr * Math.sqrt(wA * wB) * centeredInteraction;
    }
  }

  for (let i = 0; i < N; i++) {
    const item = masterScores[i];
    const baseScore = Math.max(1e-6, item.score);
    const boost = baseScore * scaleH * Math.tanh((gamma * rawDeltas[i]) / baseScore);
    item.score = Math.max(1e-9, item.score + boost);

    let codonHits = 0;
    for (const codon of epigenomeCtx.codons) {
      if (codon.genes.length === 0) continue;
      const allCoActive = codon.genes.every((g) => (activationsByKey[g]?.[i] ?? 0) > 0.5);
      if (allCoActive) codonHits++;
    }

    if (item.explainability) {
      item.explainability.epistaticSynergyBoost = parseFloat(boost.toFixed(6));
      item.explainability.activeCodonHits = codonHits;
    }
  }
};

export interface PrecomputedScoreStep {
  drawName?: string;
  history: DrawResult[];
  hasMachine: boolean;
  machineCoverage: number;
  failedAlgos: Set<string>;
  rawBreakdowns: Record<number, ScoreBreakdown>;
  algoValues: Record<string, number[]>;
  algoRobustStats: Record<string, { median: number; mad: number }>;
  squashedByAlgo: Record<string, Float64Array>;
  channelBreakdownStats: Record<string, { mean: number; std: number }>;
  microDnaCtx: PrecomputedMicroDnaContext | null;
  hurstExponent: number;
  cyclicProfile: ReturnType<typeof calculateCyclicPhaseProfileMatrix>;
  dynamicWeightModifiers?: Record<number, Partial<Record<string, number>>>;
  proofMap?: Record<string, unknown>;
  topologicalTension?: Record<number, number>;
  epigenomeContext?: EpigenomeScoringContext | null;
}

export interface ScoreFromStepOptions {
  skipLogLinearSimplex?: boolean;
  skipShapNormalization?: boolean;
  readonlyBreakdown?: boolean;
}

/**
 * Pré-calcule l'ensemble des descripteurs indépendants des poids algorithmiques
 * (évaluations des 24 plugins, médiane/MAD, activations logistiques, contexte Micro-ADN et profil cyclique)
 * afin d'être réutilisé sans recalcul lors des itérations Micro-SGD ou recherches de poids.
 */
export const precomputeScoringStepData = (
  features: ExtractedFeatures,
  advancedMetrics: EnhancedMetrics,
  history: DrawResult[],
  drawName?: string,
  baseWeightsHint?: AlgoWeights
): PrecomputedScoreStep => {
  const N = 90;
  const resolvedDrawName = drawName || (history.length > 0 ? history[0].drawName : undefined);
  const weightHint = baseWeightsHint || ({} as AlgoWeights);
  const context: AlgorithmContext = {
    features,
    advancedMetrics,
    history,
    drawName: resolvedDrawName,
    weights: { ...weightHint },
    algoWeights: { ...weightHint },
    statisticalBounds: advancedMetrics.statisticalBounds || {
      median: 0,
      q1: 0,
      q3: 0,
      variance: 0,
      kurtosis: 0,
      skewness: 0,
      shannonEntropy: 0,
      hurstExponent: 0.5,
    },
    deterministicSeed: deriveSeedFromHistory(history),
    maxFreq: Math.max(1, ...Array.from(features.freqMap || [])),
    maxMarkov: Math.max(0.001, ...Array.from(features.markovMap || [])),
    maxMachineTransfer: Math.max(0.001, ...Array.from(features.machineTransferMap || [])),
  } as AlgorithmContext;

  const hasMachine = drawHasMachineNumbers(context.drawName, history);
  const activePlugins = getAlgorithmsForContext(context);

  context.pluginCache = {};
  activePlugins.forEach((plugin) => {
    try {
      if (typeof plugin.precompute === "function") {
        plugin.precompute(context);
      }
    } catch (e) {
      logger.error({ err: e }, `[PRECOMPUTE ERROR] Failed to precompute for plugin ${plugin.key}`);
    }
  });

  const failedAlgos = new Set<string>();
  const machineCoverage = computeMachineCoverage(context.drawName, history);
  const rawBreakdowns: Record<number, ScoreBreakdown> = {};
  const algoValues: Record<string, number[]> = {};
  Object.values(AlgoKey).forEach((k) => {
    algoValues[k] = [];
  });

  for (let i = 1; i <= N; i++) {
    const num = i;
    rawBreakdowns[num] = {} as ScoreBreakdown;
    if (!hasMachine) {
      rawBreakdowns[num][AlgoKey.MACHINE_TRANSFER] = 0;
    }
    activePlugins.forEach((plugin) => {
      try {
        const res = plugin.evaluate(num, context);
        const val = res.score;
        if (typeof val !== "number" || isNaN(val) || !isFinite(val)) {
          throw new Error(`Valeur non numérique: ${val}`);
        }
        rawBreakdowns[num][plugin.key] = val;
        if (!failedAlgos.has(plugin.key)) algoValues[plugin.key].push(val);
      } catch (_err) {
        failedAlgos.add(plugin.key);
        rawBreakdowns[num][plugin.key] = 0;
      }
    });
  }

  const algoRobustStats: Record<string, { median: number; mad: number }> = {};
  const squashedByAlgo: Record<string, Float64Array> = {};
  const channelBreakdownStats: Record<string, { mean: number; std: number }> = {};

  Object.values(AlgoKey).forEach((k) => {
    let sumC = 0;
    for (let num = 1; num <= N; num++) {
      sumC += Number(rawBreakdowns[num][k]) || 0;
    }
    const meanC = sumC / N;
    let varC = 0;
    for (let num = 1; num <= N; num++) {
      const d = (Number(rawBreakdowns[num][k]) || 0) - meanC;
      varC += d * d;
    }
    channelBreakdownStats[k] = { mean: meanC, std: Math.sqrt(varC / N) };

    if (failedAlgos.has(k)) return;
    const vals = algoValues[k];
    if (!vals || vals.length === 0) return;
    const median = getMedian(vals);
    const mad = getMAD(vals, median);
    algoRobustStats[k] = { median, mad };

    const stdC = channelBreakdownStats[k].std;
    const squashedVec = new Float64Array(N + 1);
    for (let num = 1; num <= N; num++) {
      const val = Number(rawBreakdowns[num][k]) || 0;
      const robustZ = getModifiedZScore(val, median, mad, stdC);
      squashedVec[num] = 1.0 / (1.0 + Math.exp(-LOGISTIC_APPROX_FACTOR * robustZ));
    }
    squashedByAlgo[k] = squashedVec;
  });

  const targetDrawName = history[0]?.drawName || "ALL";
  const microDnaCtx = history.length > 0 ? createMicroDnaContext(targetDrawName, history) : null;

  const rawHurst = context.statisticalBounds?.hurstExponent;
  const hurstExponent = Number.isFinite(rawHurst)
    ? Math.min(1, Math.max(0, rawHurst as number))
    : 0.5;

  const cyclicProfile = calculateCyclicPhaseProfileMatrix(
    history,
    advancedMetrics?.topologicalLyapunov as Record<number, number>,
    advancedMetrics?.empiricalProofMap,
    context.drawName
  );

  const proofSource =
    ((context as Record<string, unknown>).proofMap as Record<string, unknown> | undefined) ||
    ((context as Record<string, unknown>).proofMetrics as Record<string, unknown> | undefined);

  return {
    drawName: context.drawName,
    history,
    hasMachine,
    machineCoverage,
    failedAlgos,
    rawBreakdowns,
    algoValues,
    algoRobustStats,
    squashedByAlgo,
    channelBreakdownStats,
    microDnaCtx,
    hurstExponent,
    cyclicProfile,
    dynamicWeightModifiers: advancedMetrics.dynamicWeightModifiers,
    proofMap: proofSource,
    topologicalTension: advancedMetrics.topologicalTension as Record<number, number> | undefined,
    epigenomeContext: advancedMetrics.epigenomeContext,
  };
};

/**
 * Évalue les scores des 90 numéros pour un vecteur de poids donné à partir d'un état pré-calculé.
 */
export const scoreFromPrecomputedStep = (
  step: PrecomputedScoreStep,
  weights: AlgoWeights,
  confidenceLevel: number = 0.90,
  options?: ScoreFromStepOptions
): ScoredNumber[] => {
  const N = 90;
  const {
    drawName,
    history,
    hasMachine,
    machineCoverage,
    failedAlgos,
    rawBreakdowns,
    algoValues,
    algoRobustStats,
    squashedByAlgo,
    microDnaCtx,
    hurstExponent: H,
    cyclicProfile,
  } = step;

  const resolvedWeights = resolveWeightsWithExpertBiasDecay(
    drawName,
    weights,
    history.length,
    history
  );
  let effectiveWeights = { ...resolvedWeights };

  if (!hasMachine || machineCoverage <= 0) {
    effectiveWeights[AlgoKey.MACHINE_TRANSFER] = 0;
    effectiveWeights = normalizeWeights(effectiveWeights);
  } else if (machineCoverage < 1) {
    effectiveWeights[AlgoKey.MACHINE_TRANSFER] =
      (Number(effectiveWeights[AlgoKey.MACHINE_TRANSFER]) || 0) * machineCoverage;
    effectiveWeights = normalizeWeights(effectiveWeights);
  }

  if (failedAlgos.size > 0) {
    let sumFailedWeights = 0;
    let sumActiveWeights = 0;
    Object.keys(effectiveWeights).forEach((k) => {
      const key = k as AlgoKey;
      if (failedAlgos.has(key)) {
        sumFailedWeights += Number(effectiveWeights[key]) || 0;
        effectiveWeights[key] = 0;
      } else {
        sumActiveWeights += Number(effectiveWeights[key]) || 0;
      }
    });

    if (sumFailedWeights > 0 && sumActiveWeights > 0) {
      Object.keys(effectiveWeights).forEach((k) => {
        const key = k as AlgoKey;
        if (!failedAlgos.has(key)) {
          const propShare = (Number(effectiveWeights[key]) || 0) / sumActiveWeights;
          effectiveWeights[key] += sumFailedWeights * propShare;
        }
      });
      effectiveWeights = normalizeWeights(effectiveWeights);
      logger.warn(`[Dynamic Fallback] Redistribution de ${sumFailedWeights.toFixed(4)} sur les algos sains.`);
    }
  }

  // Étape 3.2 : Décorrélation anti-colinéarité entre algorithmes actifs
  effectiveWeights = computeOrthogonalUniquenessWeights(algoValues, effectiveWeights, failedAlgos);

  // Étape 3.5 : Calcul vectorisé du profilage spectral Micro-ADN
  const microDnaPowers = microDnaCtx
    ? computeMicroDnaSpectralPowers(microDnaCtx, effectiveWeights as Record<string, number>)
    : null;

  const RESONANCE_BASE = 1.0;
  const RESONANCE_AMPLITUDE_MAX = Math.max(0, H);

  const effectiveWeightKeys = Object.keys(effectiveWeights) as AlgoKey[];
  const baseWeightArr = new Float64Array(effectiveWeightKeys.length);
  const cyclicModifierArr = new Float64Array(effectiveWeightKeys.length);
  const cyclicExpArr = new Float64Array(effectiveWeightKeys.length);
  const credibilityArr = new Float64Array(effectiveWeightKeys.length);
  const algoHealthyArr = new Uint8Array(effectiveWeightKeys.length);
  const nominalActivationsByKey: Record<string, Float64Array> = {};

  for (let a = 0; a < effectiveWeightKeys.length; a++) {
    const key = effectiveWeightKeys[a];
    baseWeightArr[a] = Number(effectiveWeights[key]) || 0;
    const cMod = cyclicProfile.algoWeightModifiers[key] || 0.0;
    cyclicModifierArr[a] = cMod;
    cyclicExpArr[a] = Math.exp(cMod);
    const proofMetric = step.proofMap?.[key];
    credibilityArr[a] = proofMetric ? computeEmpiricalBayesProofCredibility(proofMetric as any) : 1.0;
    algoHealthyArr[a] = !failedAlgos.has(key) && algoRobustStats[key] ? 1 : 0;
    nominalActivationsByKey[key] = new Float64Array(N);
  }

  const dynMods = step.dynamicWeightModifiers;
  const readonlyBreakdown = Boolean(options?.readonlyBreakdown);
  const skipShap = Boolean(options?.skipShapNormalization);
  const masterScores: ScoredNumber[] = new Array(N);

  for (let i = 1; i <= N; i++) {
    const num = i;
    const breakdown = readonlyBreakdown ? rawBreakdowns[num] : { ...rawBreakdowns[num] };
    let finalScore = 0;
    const shapValues: Record<string, number> = {};
    const effectiveWeightsPerNum: Record<string, number> = {};
    const numDynMods = dynMods?.[num];

    const microDnaPower = microDnaPowers ? microDnaPowers[num] : NaN;
    const microDnaResonanceModulator = Number.isFinite(microDnaPower)
      ? RESONANCE_BASE + sigmoid(microDnaPower, RESONANCE_BASE, 0.5) * RESONANCE_AMPLITUDE_MAX
      : RESONANCE_BASE;

    for (let a = 0; a < effectiveWeightKeys.length; a++) {
      const key = effectiveWeightKeys[a];
      let baseWeight = baseWeightArr[a];

      if (numDynMods) {
        const rawWeightModifier = numDynMods[key] || 0;
        if (rawWeightModifier !== 0) {
          const weightModifier =
            rawWeightModifier > 0 ? rawWeightModifier * credibilityArr[a] : rawWeightModifier;
          baseWeight *= Math.exp(weightModifier + cyclicModifierArr[a]);
        } else {
          baseWeight *= cyclicExpArr[a];
        }
      } else {
        baseWeight *= cyclicExpArr[a];
      }

      baseWeight *= microDnaResonanceModulator;

      if (baseWeight > 0 && algoHealthyArr[a]) {
        const squashed = squashedByAlgo[key][num];
        const contribution = squashed * baseWeight;
        finalScore += contribution;
        shapValues[key] = contribution;
        effectiveWeightsPerNum[key] = baseWeight;
        nominalActivationsByKey[key][i - 1] = squashed;
      } else {
        shapValues[key] = 0;
        effectiveWeightsPerNum[key] = 0;
        nominalActivationsByKey[key][i - 1] = 0.5;
      }
    }

    const dnaOrbitingIndex = (microDnaPowers ? microDnaPowers[num] : 0) || 0;
    const topologicalTension = step.topologicalTension?.[num] || 0;

    masterScores[i - 1] = {
      num,
      score: isNaN(finalScore) ? 0 : finalScore,
      breakdown,
      explainability: {
        shapValues,
        topologicalTension,
        dnaOrbitingIndex,
        effectiveWeights: effectiveWeightsPerNum,
      },
    };
  }

  applyEpistaticSecondOrderModulation(
    masterScores,
    nominalActivationsByKey,
    step.epigenomeContext,
    H
  );

  if (!options?.skipLogLinearSimplex) {
    applyLogLinearSimplexProbabilities(masterScores);
  }

  const allScores = masterScores.map((m) => m.score).sort((a, b) => a - b);
  const alpha = Math.max(0.01, Math.min(0.5, 1.0 - confidenceLevel));
  const pLowIndex = Math.floor(allScores.length * (alpha / 2.0));
  const pHighIndex = Math.floor(allScores.length * (1.0 - alpha / 2.0));

  const absMin = allScores[0] ?? 0;
  const absMax = allScores[allScores.length - 1] ?? 1;
  const minS = allScores[pLowIndex] !== undefined ? allScores[pLowIndex] : absMin;
  const maxS = allScores[pHighIndex] !== undefined ? allScores[pHighIndex] : absMax;
  const range = Math.max(Number.EPSILON, maxS - minS);
  const tailBand = (alpha / 2.0) * 100.0;
  const bulkSpan = 100.0 - 2.0 * tailBand;

  for (let i = 0; i < masterScores.length; i++) {
    const m = masterScores[i];
    let normalized: number;
    if (m.score <= minS) {
      const lowRange = Math.max(Number.EPSILON, minS - absMin);
      normalized = minS > absMin ? tailBand * ((m.score - absMin) / lowRange) : tailBand;
    } else if (m.score <= maxS) {
      normalized = tailBand + ((m.score - minS) / range) * bulkSpan;
    } else {
      const highRange = Math.max(Number.EPSILON, absMax - maxS);
      normalized = 100.0 - tailBand + tailBand * ((m.score - maxS) / highRange);
    }
    m.score = Math.max(0, Math.min(100, normalized));

    if (!skipShap && m.explainability) {
      let totalShap = 0;
      const sh = m.explainability.shapValues;
      const shKeys = Object.keys(sh);
      for (let sIdx = 0; sIdx < shKeys.length; sIdx++) {
        totalShap += sh[shKeys[sIdx]];
      }
      if (totalShap > 0) {
        for (let sIdx = 0; sIdx < shKeys.length; sIdx++) {
          const sk = shKeys[sIdx];
          sh[sk] = (sh[sk] / totalShap) * m.score;
        }
      }
    }
  }

  return masterScores.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.num - b.num;
  });
};

export const calculateScores = (
  features: ExtractedFeatures,
  weights: AlgoWeights,
  advancedMetrics: EnhancedMetrics,
  history: DrawResult[],
  confidenceLevel: number = 0.90, // Paramètre mathématique au lieu de 0.05/0.95 en dur
  drawName?: string
): ScoredNumber[] => {
  const step = precomputeScoringStepData(features, advancedMetrics, history, drawName, weights);
  return scoreFromPrecomputedStep(step, weights, confidenceLevel);
};

export const applyPCADenoising = async (
  masterScores: ScoredNumber[],
  weights: AlgoWeights,
  enhancedMetrics?: EnhancedMetrics,
  confidenceLevel: number = 0.90,
  regimePreservationFactor: number = 0.0
): Promise<ScoredNumber[]> => {
  const clampedPreservation = Math.max(
    0.0,
    Math.min(0.95, Number.isFinite(regimePreservationFactor) ? regimePreservationFactor : 0.0)
  );
  const featureKeys = Object.keys(weights) as Array<AlgoKey>;
  try {
    const featureMatrix = masterScores.map((item) => featureKeys.map((k) => Number(item.breakdown[k]) || 0));
    const varThreshold = enhancedMetrics?.pcaVarianceThreshold as number | undefined;
    const denoisedMatrix = denoiseFeaturesKernelPCA_wrapper(featureMatrix, undefined, varThreshold);
    
    if (denoisedMatrix && denoisedMatrix.length === masterScores.length) {
      let mse = 0;
      let maxVal = 0;
      
      for(let i = 0; i < featureMatrix.length; i++){
        for(let j = 0; j < featureMatrix[i].length; j++) {
          const diff = featureMatrix[i][j] - (denoisedMatrix[i][j] || featureMatrix[i][j]);
          mse += diff * diff;
          if (Math.abs(featureMatrix[i][j]) > maxVal) maxVal = Math.abs(featureMatrix[i][j]);
        }
      }
      
      const totalElements = Math.max(1, featureMatrix.length * featureMatrix[0].length);
      const relativeMSE = mse / (totalElements * Math.max(Number.EPSILON, Math.pow(maxVal, 2)));

      // Facteur de dimensionalité corrigé (suppression de la division arbitraire par 2.0)
      const dimensionalityFactor = featureKeys.length;
      const pcaConfidence = Math.exp(-relativeMSE * Math.max(1, dimensionalityFactor));

      // Pré-calcul des médianes et MAD robustes par feature avant dénoising pour préserver les signaux rares (outsiders)
      const preDenoiseStats = featureKeys.map((_, fIdx) => {
        const colVals = featureMatrix.map(row => row[fIdx]);
        const med = getMedian(colVals);
        const mad = getMAD(colVals, med);
        return { median: med, mad };
      });

      // Quantile critique continu dérivé analytiquement de confidenceLevel via l'inverse de la CDF logistique-normale
      const safeAlpha = Math.max(1e-4, Math.min(0.5, 1.0 - confidenceLevel));
      const zCrit = Math.max(1.0, -Math.log((safeAlpha / 2.0) / (1.0 - safeAlpha / 2.0)) / LOGISTIC_APPROX_FACTOR);

      masterScores.forEach((item, idx) => {
        // Calcul de l'isolation multivariée de l'échantillon dans l'espace du noyau RBF :
        // Un outsider fort sur une dimension s'isole dans le noyau RBF isotrope, ce qui nécessite de protéger ses autres composantes contre un rappel vers la moyenne globale.
        let maxSampleZSq = 0;
        for (let f = 0; f < featureKeys.length; f++) {
          const { median: medF, mad: madF } = preDenoiseStats[f];
          const zF = madF > 1e-6 ? getModifiedZScore(featureMatrix[idx][f], medF, madF) : 0;
          if (zF * zF > maxSampleZSq) maxSampleZSq = zF * zF;
        }

        featureKeys.forEach((key, fIdx) => {
          const rawVal = featureMatrix[idx][fIdx];
          if (
            key === AlgoKey.MACHINE_TRANSFER &&
            rawVal === 0 &&
            (item.explainability?.effectiveWeights?.[key] ?? 1) === 0
          ) {
            item.breakdown[key] = 0;
            return;
          }
          const dval = Number(denoisedMatrix[idx]?.[fIdx]);
          const cleanDVal = isNaN(dval) ? rawVal : dval;

          // Porte de préservation continue de Huber-Wiener :
          // Combine la déviation locale de la feature et l'isolation multivariée dans le noyau RBF.
          const { median: colMed, mad: colMad } = preDenoiseStats[fIdx];
          const zLocal = colMad > 1e-6 ? getModifiedZScore(rawVal, colMed, colMad) : 0;
          const effectiveZSq = 0.5 * (zLocal * zLocal + maxSampleZSq);
          const noiseGate = Math.exp(-effectiveZSq / (2.0 * zCrit * zCrit));
          const effectiveBlend = pcaConfidence * noiseGate * (1.0 - clampedPreservation);

          const blended = rawVal + effectiveBlend * (cleanDVal - rawVal);
          // La reconstruction PCA (régression linéaire dans un sous-espace réduit) peut
          // dépasser l'intervalle [0, 100] que chaque algorithme garantit pourtant en sortie
          // (confirmé empiriquement : gap_sequence et derived_neighbor ressortaient parfois
          // négatifs après ce blend, alors que leur sortie brute était toujours dans [0, 100]).
          item.breakdown[key] = Math.max(0, Math.min(100, blended));
        });
      });
      
      // Recalcul des scores avec les features fondées sur des lois statistiques exactes
      masterScores.forEach(m => {
          m.score = 0; // Reset
          if (m.explainability) {
             m.explainability.shapValues = {};
          }
      });
      
      const pcaActivationsByKey: Record<string, Float64Array> = {};
      featureKeys.forEach((k) => {
        const vals = masterScores.map((m) => Number(m.breakdown[k]) || 0);
        const median = getMedian(vals);
        const mad = getMAD(vals, median);
        const mean = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
        const std = Math.sqrt(vals.reduce((a, b) => a + (b - mean) * (b - mean), 0) / Math.max(1, vals.length));
        const actVec = new Float64Array(masterScores.length);

        masterScores.forEach((m, mIdx) => {
          const val = Number(m.breakdown[k]) || 0;
          // Réutilise le poids effectif figé par la passe nominale (modifiers dynamiques + phase
          // cyclique + résonance Micro-ADN + algos en échec mis à zéro). Sans cela, la passe PCA
          // appliquait une pondération différente (uniquement Math.exp(weightModifier)), ce qui
          // modifiait silencieusement le classement entre les deux passes. Repli sur le poids brut
          // si la passe nominale n'a pas été exécutée pour ce numéro.
          const weight = m.explainability?.effectiveWeights?.[k] ?? (Number(weights[k]) || 0);

          if (weight > 0) {
            const robustZ = getModifiedZScore(val, median, mad, std);
            // Approximation Logistique Continue de la CDF (sans if/else binaires)
            const squashed = 1.0 / (1.0 + Math.exp(-LOGISTIC_APPROX_FACTOR * robustZ));
            const contribution = squashed * weight;
            m.score += contribution;
            actVec[mIdx] = squashed;
            if (m.explainability) {
              m.explainability.shapValues[k] = contribution;
            }
          } else {
            actVec[mIdx] = 0.5;
          }
        });
        pcaActivationsByKey[k] = actVec;
      });

      const pcaHurst = Number.isFinite(enhancedMetrics?.statisticalBounds?.hurstExponent)
        ? (enhancedMetrics!.statisticalBounds!.hurstExponent as number)
        : 0.5;
      applyEpistaticSecondOrderModulation(
        masterScores,
        pcaActivationsByKey,
        enhancedMetrics?.epigenomeContext,
        pcaHurst
      );

      // Les probabilités calibrées doivent refléter les features débruitées, pas la passe
      // nominale : sinon le simplex exporté contredit le classement final.
      applyLogLinearSimplexProbabilities(masterScores);
    }
  } catch (e) {
    logger.warn({ err: e }, "PCA Denoising échoué, conservation des scores bruts.");
  }

  // Normalisation finale robuste avec le même niveau de confiance et préservation stricte de l'ordre de la queue supérieure
  const allScoresPCA = masterScores.map(m => m.score).sort((a, b) => a - b);
  const alpha = Math.max(0.01, Math.min(0.5, 1.0 - confidenceLevel));
  const pLowIndex = Math.floor(allScoresPCA.length * (alpha / 2.0));  
  const pHighIndex = Math.floor(allScoresPCA.length * (1.0 - (alpha / 2.0)));
  
  const absMinPCA = allScoresPCA[0] ?? 0;
  const absMaxPCA = allScoresPCA[allScoresPCA.length - 1] ?? 1;
  const minS = allScoresPCA[pLowIndex] !== undefined ? allScoresPCA[pLowIndex] : absMinPCA;
  const maxS = allScoresPCA[pHighIndex] !== undefined ? allScoresPCA[pHighIndex] : absMaxPCA;
  const range = Math.max(Number.EPSILON, maxS - minS);
  const tailBand = (alpha / 2.0) * 100.0;
  const bulkSpan = 100.0 - 2.0 * tailBand;

  masterScores.forEach((m) => {
    let normalized: number;
    if (m.score <= minS) {
      const lowRange = Math.max(Number.EPSILON, minS - absMinPCA);
      normalized = minS > absMinPCA ? tailBand * ((m.score - absMinPCA) / lowRange) : tailBand;
    } else if (m.score <= maxS) {
      normalized = tailBand + ((m.score - minS) / range) * bulkSpan;
    } else {
      const highRange = Math.max(Number.EPSILON, absMaxPCA - maxS);
      normalized = (100.0 - tailBand) + tailBand * ((m.score - maxS) / highRange);
    }
    m.score = Math.max(0, Math.min(100, normalized));
    
    // Normalize SHAP values to represent percentage of the final score contribution
    const totalShap = Object.values(m.explainability?.shapValues || {}).reduce((a, b) => a + b, 0);
    if (totalShap > 0 && m.explainability) {
        Object.keys(m.explainability.shapValues).forEach(k => {
            m.explainability!.shapValues[k] = (m.explainability!.shapValues[k] / totalShap) * m.score;
        });
    }
  });

  return masterScores.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.num - b.num;
  });
};

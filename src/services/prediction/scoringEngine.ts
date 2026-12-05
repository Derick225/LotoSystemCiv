import { AlgoWeights, ScoreBreakdown, AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from "../../shared/prediction.types";
import { calculateMicroDNAPerNumber, createMicroDnaContext } from "./microDnaService";
import { sigmoid } from "./deterministicCore";
import { ExtractedFeatures } from "./featureExtractor";
import { denoiseFeaturesKernelPCA_wrapper } from "../mathService";
import type { DrawResult } from "../../types";
import { algorithmRegistry, AlgorithmContext, getAlgorithmsForContext } from "./algorithmRegistry";
import './coreAlgorithms';
import { EnhancedMetrics, GenomicRuntimeContext } from './metrics.types';
import { normalizeWeights, computeEmpiricalBayesProofCredibility, type AlgoProofMetric } from "./weightsManager";
import { resolveWeightsWithExpertBiasDecay } from "./expertBiasService";
import { logger } from "../../utils/logger";
import { calculateCyclicPhaseProfileMatrix } from "./dynamicProfileMatrix";
import { parseDateSafely } from "../../utils/dateUtils";
import { deriveSeedFromHistory } from "../../utils/deterministicSeed";
import { drawHasMachineNumbers } from "../../constants";
import { computeTensorFusion25DHpc } from "../wasm/lotoEngineBridge";

export interface ScoredNumber {
  num: number;
  score: number;
  breakdown: ScoreBreakdown;
  explainability?: {
    shapValues: Record<string, number>; // Contribution of each algo to the final score (0-100)
    topologicalTension: number;
    dnaOrbitingIndex: number;
    epistaticBoost?: number;
    promoterCodons?: string[];
    narrativeInterpretation?: string;
    // Poids effectif figé par (numéro, algo) tel qu'appliqué dans la passe nominale : intègre déjà
    // les modifiers dynamiques, la phase cyclique, la résonance Micro-ADN et la mise à zéro des algos
    // en échec. Le re-score PCA le réutilise pour garantir une pondération IDENTIQUE entre les deux passes.
    effectiveWeights?: Record<string, number>;
    calibratedProbability?: number;
    logLinearLogit?: number;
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

const getModifiedZScore = (val: number, median: number, mad: number): number => {
  return (0.6745 * (val - median)) / (mad + Number.EPSILON);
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

  if (validSignalKeys.length <= 1) {
    return { ...weights };
  }

  // Calcul de la pénalité continue de colinéarité positive pour chaque algorithme
  const rawAdjusted: AlgoWeights = { ...weights };
  let totalOriginalMass = 0;
  let totalAdjustedMass = 0;

  for (const keyK of activeKeys) {
    const wK = Number(weights[keyK]) || 0;
    totalOriginalMass += wK;
    const vecK = standardized[keyK];
    if (!vecK) {
      rawAdjusted[keyK] = wK;
      totalAdjustedMass += wK;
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

  const probabilities = new Float64Array(TOTAL_NUMBERS + 1);
  if (sumExp > 1e-12) {
    for (let n = 1; n <= TOTAL_NUMBERS; n++) {
      probabilities[n] = Math.min(1.0, Math.max(0.0, (expZ[n] / sumExp) * NUMBERS_PER_DRAW));
    }
  } else {
    for (let n = 1; n <= TOTAL_NUMBERS; n++) {
      probabilities[n] = uniformBaseRate;
    }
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

  const robustStats: Record<string, { median: number; mad: number }> = {};
  activeChannels.forEach((k) => {
    const vals = masterScores.map((m) => Number(m.breakdown[k as AlgoKey]) || 0);
    const median = getMedian(vals);
    robustStats[k] = { median, mad: getMAD(vals, median) };
  });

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
        const robustZ = getModifiedZScore(val, stats.median, stats.mad);
        const squashed = 1.0 / (1.0 + Math.exp(-LOGISTIC_APPROX_FACTOR * robustZ));
        const odds = Math.max(1e-12, squashed / uniformBaseRate);
        weightedLogOdds += w * Math.log(odds);
        totalWeight += w;
      }
    });

    const fallbackLogit = m.score > 0
      ? Math.log(Math.max(1e-12, (m.score / 100.0) / uniformBaseRate))
      : 0;
    const epistaticShift =
      totalWeight > 0 && Number.isFinite(m.explainability?.epistaticBoost)
        ? ((m.explainability!.epistaticBoost as number) / totalWeight) * LOGISTIC_APPROX_FACTOR
        : 0;
    logits[idx] = (totalWeight > 0 ? weightedLogOdds / totalWeight : fallbackLogit) + epistaticShift;
    if (logits[idx] > maxLogit) maxLogit = logits[idx];
  });

  let sumExp = 0;
  const expZ = new Float64Array(masterScores.length);
  for (let i = 0; i < masterScores.length; i++) {
    const e = Math.exp(logits[i] - maxLogit);
    expZ[i] = e;
    sumExp += e;
  }

  masterScores.forEach((m, idx) => {
    const p = sumExp > 1e-12
      ? Math.min(1.0, Math.max(0.0, (expZ[idx] / sumExp) * 5.0))
      : uniformBaseRate;
    if (m.explainability) {
      m.explainability.calibratedProbability = p;
      m.explainability.logLinearLogit = logits[idx];
    }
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
  const N = 90;
  const resolvedDrawName = drawName || (history.length > 0 ? history[0].drawName : undefined);
  const hasMachine = drawHasMachineNumbers(resolvedDrawName, history);
  const context: AlgorithmContext = {
    features,
    advancedMetrics,
    history,
    drawName: resolvedDrawName,
    weights: { ...weights },
    algoWeights: { ...weights },
    statisticalBounds: advancedMetrics.statisticalBounds || { median: 0, q1: 0, q3: 0, variance: 0, kurtosis: 0, skewness: 0, shannonEntropy: 0, hurstExponent: 0.5 },
    deterministicSeed: deriveSeedFromHistory(history, hasMachine),
    maxFreq: Math.max(1, ...Array.from(features.freqMap || [])),
    maxMarkov: Math.max(0.001, ...Array.from(features.markovMap || [])),
    maxMachineTransfer: hasMachine ? Math.max(0.001, ...Array.from(features.machineTransferMap || [])) : 0.001
  };

  // Filtrage strict : les noms de tirage qui n'ont pas de numéro machines ne doivent pas avoir l'algorithme "Transfert Machine"
  const activePlugins = getAlgorithmsForContext(context);

  // PRÉCALCUL DE RENDEMENT PHÉNOMÉNAL POUR TOUS LES PLUGINS UNIFIÉS APPLICABLES (Séparation des responsabilités & Optimisation temporelle)
  context.pluginCache = {};
  activePlugins.forEach(plugin => {
    try {
      if (typeof plugin.precompute === 'function') {
        plugin.precompute(context);
      }
    } catch (e) {
      logger.error({ err: e }, `[PRECOMPUTE ERROR] Failed to precompute for plugin ${plugin.key}`);
    }
  });

  const failedAlgos = new Set<string>();
  const resolvedWeights = resolveWeightsWithExpertBiasDecay(
    context.drawName,
    weights,
    history.length,
    history
  );
  let effectiveWeights = { ...resolvedWeights };

  // Exclusion absolue de MACHINE_TRANSFER si le tirage est sans machine
  if (!hasMachine) {
    effectiveWeights[AlgoKey.MACHINE_TRANSFER] = 0;
    effectiveWeights = normalizeWeights(effectiveWeights);
  }

  const rawBreakdowns: Record<number, ScoreBreakdown> = {};
  const algoValues: Record<string, number[]> = {};
  Object.values(AlgoKey).forEach(k => { algoValues[k] = []; });

  // Étape 1 & 2 : Évaluation brute avec résilience
  for (let i = 1; i <= N; i++) {
    const num = i;
    rawBreakdowns[num] = {} as ScoreBreakdown;
    if (!hasMachine) {
      rawBreakdowns[num][AlgoKey.MACHINE_TRANSFER] = 0;
    }
    activePlugins.forEach(plugin => {
      try {
        const res = plugin.evaluate(num, context);
        const val = res.score;
        if (typeof val !== 'number' || isNaN(val) || !isFinite(val)) throw new Error(`Valeur non numérique: ${val}`);
        rawBreakdowns[num][plugin.key] = val;
        if (!failedAlgos.has(plugin.key)) algoValues[plugin.key].push(val);
      } catch (err) {
        failedAlgos.add(plugin.key);
        rawBreakdowns[num][plugin.key] = 0;
      }
    });
  }

  if (failedAlgos.size > 0) {
    let sumFailedWeights = 0;
    let sumActiveWeights = 0;
    Object.keys(effectiveWeights).forEach(k => {
      const key = k as AlgoKey;
      if (failedAlgos.has(key)) {
        sumFailedWeights += Number(effectiveWeights[key]) || 0;
        effectiveWeights[key] = 0;
      } else {
        sumActiveWeights += Number(effectiveWeights[key]) || 0;
      }
    });

    if (sumFailedWeights > 0 && sumActiveWeights > 0) {
      Object.keys(effectiveWeights).forEach(k => {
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

  // Étape 3 : Calcul des statistiques robustes (Médiane & MAD) par algo sain
  const algoRobustStats: Record<string, { median: number; mad: number }> = {};
  Object.keys(algoValues).forEach(k => {
    if (failedAlgos.has(k)) return;
    const vals = algoValues[k];
    if (!vals || vals.length === 0) return;
    algoRobustStats[k] = { median: getMedian(vals), mad: getMAD(vals, getMedian(vals)) };
  });

  // Étape 3.2 : Décorrélation anti-colinéarité entre algorithmes actifs
  effectiveWeights = computeOrthogonalUniquenessWeights(algoValues, effectiveWeights, failedAlgos);

  // Étape 3.5 : Pré-calcul du Profilage Micro-ADN pour Modulation Comportementale Continue
  const targetDrawName = history[0]?.drawName || "ALL";
  const microDnaCache: Record<number, number> = {};
  if (history.length > 0) {
    const microDnaCtx = createMicroDnaContext(targetDrawName, history);
    for (let i = 1; i <= N; i++) {
        // Extraction du code comportemental du numéro pour l'injection via son spectralPower avec contexte pré-calculé
        const microDna = calculateMicroDNAPerNumber(targetDrawName, i, history, effectiveWeights as Record<string, number>, microDnaCtx);
        microDnaCache[i] = microDna.spectralPower;
    }
  }

  // Constantes d'activation mathématique dérivées de la théorie
  const RESONANCE_BASE = 1.0;
  
  // L'amplitude de résonance est déduite de l'exposant de Hurst (mémoire longue).
  // H absent → 0.5 (nul brownien, convention du moteur) ; une valeur MESURÉE est bornée à [0,1]
  // au lieu d'être écrasée par la truthiness (H=0 mesuré devenait 0.5).
  const rawHurst = context.statisticalBounds?.hurstExponent;
  const H = Number.isFinite(rawHurst) ? Math.min(1, Math.max(0, rawHurst as number)) : 0.5;
  const RESONANCE_AMPLITUDE_MAX = Math.max(0, H);

  // Matrice de profil cyclique (Attracteur Périodique vs Dispersion Stochastique)
  const cyclicProfile = calculateCyclicPhaseProfileMatrix(
    history,
    context.advancedMetrics?.topologicalLyapunov as Record<number, number>
  );

  interface PreparedEpistaticPair {
    geneA: AlgoKey;
    geneB: AlgoKey;
    couplingStrength: number;
    selBoost: number;
    credProductSqrt: number;
  }

  const prepareEpistaticPairs = (
    robustStats: Record<string, { median: number; mad: number }>,
    proofMapArg: Partial<Record<string, AlgoProofMetric>> | undefined,
    genomicContext: GenomicRuntimeContext | undefined,
    machineEnabled: boolean
  ): {
    pairs: PreparedEpistaticPair[];
    selectedCodonIds: Set<string>;
  } => {
    const selectedGeneSet = new Set<AlgoKey>(genomicContext?.selectedGeneKeys || []);
    const selectedCodonIds = new Set<string>(genomicContext?.selectedCodonIds || []);
    const selectedCodonPairs = new Set<string>();
    (genomicContext?.codons || []).forEach((c) => {
      if (!selectedCodonIds.has(c.id)) return;
      for (let a = 0; a < c.genes.length; a++) {
        for (let b = a + 1; b < c.genes.length; b++) {
          selectedCodonPairs.add(`${c.genes[a]}|${c.genes[b]}`);
          selectedCodonPairs.add(`${c.genes[b]}|${c.genes[a]}`);
        }
      }
    });

    const pairMap = new Map<string, { geneA: AlgoKey; geneB: AlgoKey; strength: number }>();
    const pushPair = (geneA: AlgoKey, geneB: AlgoKey, strength: number) => {
      if (geneA === geneB || !Number.isFinite(strength) || Math.abs(strength) <= 1e-6) return;
      if (RETIRED_ALGO_WEIGHT_KEYS.has(geneA) || RETIRED_ALGO_WEIGHT_KEYS.has(geneB)) return;
      if (!machineEnabled && (geneA === AlgoKey.MACHINE_TRANSFER || geneB === AlgoKey.MACHINE_TRANSFER)) return;
      if (!robustStats[geneA] || !robustStats[geneB]) return;
      const canonicalKey = geneA < geneB ? `${geneA}|${geneB}` : `${geneB}|${geneA}`;
      const existing = pairMap.get(canonicalKey);
      if (!existing || Math.abs(strength) > Math.abs(existing.strength)) {
        pairMap.set(canonicalKey, {
          geneA: geneA < geneB ? geneA : geneB,
          geneB: geneA < geneB ? geneB : geneA,
          strength: Math.max(-1, Math.min(1, strength)),
        });
      }
    };

    (genomicContext?.epistaticCouplings || []).forEach((c) => {
      pushPair(c.geneA, c.geneB, c.couplingStrength);
    });
    (genomicContext?.codons || []).forEach((c) => {
      const lift = Number.isFinite(c.synergyLift) ? c.synergyLift : 0;
      if (lift === 0) return;
      for (let a = 0; a < c.genes.length; a++) {
        for (let b = a + 1; b < c.genes.length; b++) {
          const pairId = c.genes[a] < c.genes[b]
            ? `${c.genes[a]}|${c.genes[b]}`
            : `${c.genes[b]}|${c.genes[a]}`;
          if (!pairMap.has(pairId)) {
            pushPair(c.genes[a], c.genes[b], Math.tanh(lift));
          }
        }
      }
    });

    const pairs: PreparedEpistaticPair[] = [];
    pairMap.forEach(({ geneA, geneB, strength }) => {
      const credA = proofMapArg?.[geneA] ? computeEmpiricalBayesProofCredibility(proofMapArg[geneA]) : 1.0;
      const credB = proofMapArg?.[geneB] ? computeEmpiricalBayesProofCredibility(proofMapArg[geneB]) : 1.0;
      const credProductSqrt = Math.sqrt(Math.max(0, credA) * Math.max(0, credB));
      if (credProductSqrt <= 1e-9) return;
      const selGenesInPair = (selectedGeneSet.has(geneA) ? 1 : 0) + (selectedGeneSet.has(geneB) ? 1 : 0);
      const inSelectedCodon = selectedCodonPairs.has(`${geneA}|${geneB}`) ? 1 : 0;
      const selBoost =
        (1.0 + inSelectedCodon * Math.SQRT1_2) *
        (1.0 + (selGenesInPair / 2.0) * Math.SQRT1_2);
      pairs.push({ geneA, geneB, couplingStrength: strength, selBoost, credProductSqrt });
    });

    return { pairs, selectedCodonIds };
  };

  const evaluateNumberEpistasis = (
    breakdown: ScoreBreakdown,
    effWeights: Record<string, number>,
    robustStats: Record<string, { median: number; mad: number }>,
    pairs: PreparedEpistaticPair[],
    genomicContext: GenomicRuntimeContext | undefined,
    selectedCodonIds: Set<string>,
    shapValues: Record<string, number>,
    machineEnabled: boolean
  ): { epistaticBoost: number; promoterCodons: string[] } => {
    let totalEffWeight = 0;
    for (const k of Object.keys(effWeights)) {
      const w = Number(effWeights[k]) || 0;
      if (w > 0) totalEffWeight += w;
    }

    const zCache: Record<string, number> = {};
    const getZ = (k: string): number => {
      if (zCache[k] !== undefined) return zCache[k];
      const st = robustStats[k];
      const z = st ? getModifiedZScore(Number(breakdown[k as AlgoKey]) || 0, st.median, st.mad) : 0;
      zCache[k] = z;
      return z;
    };

    let rawSynergySum = 0;
    let activePairs = 0;
    for (let p = 0; p < pairs.length; p++) {
      const pair = pairs[p];
      const wA = Number(effWeights[pair.geneA]) || 0;
      const wB = Number(effWeights[pair.geneB]) || 0;
      if (wA <= 0 || wB <= 0) continue;

      const tA = Math.tanh(getZ(pair.geneA) * Math.SQRT1_2);
      const tB = Math.tanh(getZ(pair.geneB) * Math.SQRT1_2);
      const coActivation = tA * tB * Math.tanh(tA + tB);
      const pairTerm =
        pair.couplingStrength *
        pair.selBoost *
        pair.credProductSqrt *
        Math.sqrt(wA * wB) *
        coActivation;
      rawSynergySum += pairTerm;
      activePairs++;

      if (pairTerm > 0 && shapValues) {
        const halfBoost = 0.5 * pairTerm / Math.sqrt(Math.max(1, pairs.length));
        shapValues[pair.geneA] = (shapValues[pair.geneA] || 0) + halfBoost;
        shapValues[pair.geneB] = (shapValues[pair.geneB] || 0) + halfBoost;
      }
    }

    const epistaticBoost =
      activePairs > 0 && totalEffWeight > 1e-9
        ? totalEffWeight * Math.tanh((rawSynergySum / totalEffWeight) / Math.sqrt(activePairs))
        : 0;

    const promoted: Array<{ label: string; strength: number }> = [];
    (genomicContext?.codons || []).forEach((c) => {
      if (!machineEnabled && c.genes.includes(AlgoKey.MACHINE_TRANSFER)) return;
      if (c.genes.some((g) => (Number(effWeights[g]) || 0) <= 0 || !robustStats[g])) return;
      const zs = c.genes.map((g) => getZ(g));
      if (zs.length > 0 && zs.every((z) => z > 0)) {
        const meanZ = zs.reduce((a, b) => a + b, 0) / zs.length;
        const selGain = 1.0 + (selectedCodonIds.has(c.id) ? Math.SQRT1_2 : 0);
        promoted.push({
          label: c.labels.join(' ⊕ '),
          strength: meanZ * selGain,
        });
      }
    });
    promoted.sort((a, b) => b.strength - a.strength || a.label.localeCompare(b.label));

    return {
      epistaticBoost: Number.isFinite(epistaticBoost) ? epistaticBoost : 0,
      promoterCodons: promoted.slice(0, 3).map((p) => p.label),
    };
  };

  const resolvedProofMap =
    (context.advancedMetrics?.proofMap as Partial<Record<string, AlgoProofMetric>> | undefined) ||
    ((context as any).proofMap as Partial<Record<string, AlgoProofMetric>> | undefined) ||
    ((context as any).proofMetrics as Partial<Record<string, AlgoProofMetric>> | undefined);
  const genomicRuntimeCtx = context.advancedMetrics?.genomicContext;
  const preparedEpistasis = prepareEpistaticPairs(
    algoRobustStats,
    resolvedProofMap,
    genomicRuntimeCtx,
    hasMachine
  );

  // Étape 4 : Z-Score Robuste, Sigmoïde Logistique, Résonance Micro-ADN & Épistasie Codonique
  const masterScores: ScoredNumber[] = [];
  for (let i = 1; i <= N; i++) {
    const num = i;
    const breakdown = rawBreakdowns[num];
    let finalScore = 0;
    const shapValues: Record<string, number> = {};
    const effectiveWeightsPerNum: Record<string, number> = {};
    
    // Gradient multiplicatif de résonance continue selon le Micro-ADN du numéro.
    // Présence testée par finite (pas par truthiness) : une puissance spectrale MESURÉE de 0
    // alimente la sigmoïde au lieu d'être traitée comme une absence.
    const microDnaPower = microDnaCache[num];
    const microDnaResonanceModulator = Number.isFinite(microDnaPower)
        ? RESONANCE_BASE + (sigmoid(microDnaPower, RESONANCE_BASE, 0.5) * RESONANCE_AMPLITUDE_MAX)
        : RESONANCE_BASE;

    Object.keys(effectiveWeights).forEach((k) => {
      const key = k as AlgoKey;
      let baseWeight = Number(effectiveWeights[key]) || 0;
      const rawWeightModifier = context.advancedMetrics?.dynamicWeightModifiers?.[num]?.[key] || 0;
      const proofMetric = resolvedProofMap?.[key];
      const credibility = proofMetric ? computeEmpiricalBayesProofCredibility(proofMetric) : 1.0;
      const weightModifier = rawWeightModifier > 0
        ? rawWeightModifier * credibility
        : rawWeightModifier;
      const cyclicModifier = cyclicProfile.algoWeightModifiers[key] || 0.0;
      
      // La base prend l'Exponentielle de manière continue (modifiers + phase cyclique)
      baseWeight *= Math.exp(weightModifier + cyclicModifier);
      
      // On multiplie par la résonance du Micro-ADN local pour ce numéro
      baseWeight *= microDnaResonanceModulator;

      const val = Number(breakdown[key]) || 0;
      if (baseWeight > 0 && !failedAlgos.has(key) && algoRobustStats[key]) {
        const stats = algoRobustStats[key];
        const robustZ = getModifiedZScore(val, stats.median, stats.mad);
        const squashed = 1.0 / (1.0 + Math.exp(-LOGISTIC_APPROX_FACTOR * robustZ)); // CDF Logistique standard de la loi Normale
        const contribution = squashed * baseWeight;
        finalScore += contribution;
        shapValues[key] = contribution;
        effectiveWeightsPerNum[key] = baseWeight;
      } else {
        shapValues[key] = 0;
        effectiveWeightsPerNum[key] = 0;
      }
    });

    const { epistaticBoost, promoterCodons } = evaluateNumberEpistasis(
      breakdown,
      effectiveWeightsPerNum,
      algoRobustStats,
      preparedEpistasis.pairs,
      genomicRuntimeCtx,
      preparedEpistasis.selectedCodonIds,
      shapValues,
      hasMachine
    );
    finalScore += epistaticBoost;

    // Extract topology tension and dna index
    const dnaOrbitingIndex = microDnaCache[num] || 0;
    const topologicalTension = context.advancedMetrics?.topologicalTension?.[num] || 0;

    masterScores.push({ 
        num, 
        score: isNaN(finalScore) ? 0 : finalScore, 
        breakdown,
        explainability: {
            shapValues,
            topologicalTension,
            dnaOrbitingIndex,
            epistaticBoost,
            promoterCodons: promoterCodons.length > 0 ? promoterCodons : undefined,
            effectiveWeights: effectiveWeightsPerNum
        }
    });
  }

  // Projection sur le Simplexe Marginal (Sum_{n=1}^{90} p_n = 5.0) via Stacking Log-Linéaire
  applyLogLinearSimplexProbabilities(masterScores);

  // Étape 5 : Normalisation Finale Robuste (Percentiles Dynamiques avec préservation stricte de l'ordre de la queue supérieure)
  const allScores = masterScores.map(m => m.score).sort((a, b) => a - b);
  const alpha = Math.max(0.01, Math.min(0.5, 1.0 - confidenceLevel));
  const pLowIndex = Math.floor(allScores.length * (alpha / 2.0));
  const pHighIndex = Math.floor(allScores.length * (1.0 - (alpha / 2.0)));
  
  const absMin = allScores[0] ?? 0;
  const absMax = allScores[allScores.length - 1] ?? 1;
  const minS = allScores[pLowIndex] !== undefined ? allScores[pLowIndex] : absMin;
  const maxS = allScores[pHighIndex] !== undefined ? allScores[pHighIndex] : absMax;
  const range = Math.max(Number.EPSILON, maxS - minS);
  const tailBand = (alpha / 2.0) * 100.0;
  const bulkSpan = 100.0 - 2.0 * tailBand;

  masterScores.forEach((m) => {
    let normalized: number;
    if (m.score <= minS) {
      const lowRange = Math.max(Number.EPSILON, minS - absMin);
      normalized = minS > absMin ? tailBand * ((m.score - absMin) / lowRange) : tailBand;
    } else if (m.score <= maxS) {
      normalized = tailBand + ((m.score - minS) / range) * bulkSpan;
    } else {
      const highRange = Math.max(Number.EPSILON, absMax - maxS);
      normalized = (100.0 - tailBand) + tailBand * ((m.score - maxS) / highRange);
    }
    m.score = Math.max(0, Math.min(100, normalized));
    
    // Normalize SHAP values to represent percentage of the final score contribution (0-100 sum roughly)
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
      const denoisedRobustStats: Record<string, { median: number; mad: number }> = {};
      masterScores.forEach(m => {
          m.score = 0; // Reset
          if (m.explainability) {
             m.explainability.shapValues = {};
          }
      });
      
      featureKeys.forEach(k => {
        const vals = masterScores.map(m => Number(m.breakdown[k]) || 0);
        const median = getMedian(vals);
        const mad = getMAD(vals, median);
        denoisedRobustStats[k] = { median, mad };
        
        masterScores.forEach(m => {
          const val = Number(m.breakdown[k]) || 0;
          // Réutilise le poids effectif figé par la passe nominale (modifiers dynamiques + phase
          // cyclique + résonance Micro-ADN + algos en échec mis à zéro). Sans cela, la passe PCA
          // appliquait une pondération différente (uniquement Math.exp(weightModifier)), ce qui
          // modifiait silencieusement le classement entre les deux passes. Repli sur le poids brut
          // si la passe nominale n'a pas été exécutée pour ce numéro.
          const weight = m.explainability?.effectiveWeights?.[k] ?? (Number(weights[k]) || 0);

          if (weight > 0) {
            const robustZ = getModifiedZScore(val, median, mad);
            // Approximation Logistique Continue de la CDF (sans if/else binaires)
            const squashed = 1.0 / (1.0 + Math.exp(-LOGISTIC_APPROX_FACTOR * robustZ)); 
            const contribution = squashed * weight;
            m.score += contribution;
            if (m.explainability) {
               m.explainability.shapValues[k] = contribution;
            }
          }
        });
      });

      // Ré-application du Champ de Synergie Épistasique sur les features débruitées PCA
      const pcaGenomicCtx = enhancedMetrics?.genomicContext;
      const pcaProofMap = enhancedMetrics?.proofMap as Partial<Record<string, AlgoProofMetric>> | undefined;
      const pcaMachineEnabled = masterScores.some(
        (m) => (m.explainability?.effectiveWeights?.[AlgoKey.MACHINE_TRANSFER] ?? (Number(weights[AlgoKey.MACHINE_TRANSFER]) || 0)) > 0
      );
      if (pcaGenomicCtx && ((pcaGenomicCtx.epistaticCouplings?.length || 0) > 0 || (pcaGenomicCtx.codons?.length || 0) > 0)) {
        const selectedGeneSet = new Set<AlgoKey>(pcaGenomicCtx.selectedGeneKeys || []);
        const selectedCodonIds = new Set<string>(pcaGenomicCtx.selectedCodonIds || []);
        const selectedCodonPairs = new Set<string>();
        (pcaGenomicCtx.codons || []).forEach((c) => {
          if (!selectedCodonIds.has(c.id)) return;
          for (let a = 0; a < c.genes.length; a++) {
            for (let b = a + 1; b < c.genes.length; b++) {
              selectedCodonPairs.add(`${c.genes[a]}|${c.genes[b]}`);
              selectedCodonPairs.add(`${c.genes[b]}|${c.genes[a]}`);
            }
          }
        });

        const pairMap = new Map<string, { geneA: AlgoKey; geneB: AlgoKey; strength: number }>();
        const pushPair = (geneA: AlgoKey, geneB: AlgoKey, strength: number) => {
          if (geneA === geneB || !Number.isFinite(strength) || Math.abs(strength) <= 1e-6) return;
          if (RETIRED_ALGO_WEIGHT_KEYS.has(geneA) || RETIRED_ALGO_WEIGHT_KEYS.has(geneB)) return;
          if (!pcaMachineEnabled && (geneA === AlgoKey.MACHINE_TRANSFER || geneB === AlgoKey.MACHINE_TRANSFER)) return;
          if (!denoisedRobustStats[geneA] || !denoisedRobustStats[geneB]) return;
          const canonicalKey = geneA < geneB ? `${geneA}|${geneB}` : `${geneB}|${geneA}`;
          const existing = pairMap.get(canonicalKey);
          if (!existing || Math.abs(strength) > Math.abs(existing.strength)) {
            pairMap.set(canonicalKey, {
              geneA: geneA < geneB ? geneA : geneB,
              geneB: geneA < geneB ? geneB : geneA,
              strength: Math.max(-1, Math.min(1, strength)),
            });
          }
        };
        (pcaGenomicCtx.epistaticCouplings || []).forEach((c) => pushPair(c.geneA, c.geneB, c.couplingStrength));
        (pcaGenomicCtx.codons || []).forEach((c) => {
          const lift = Number.isFinite(c.synergyLift) ? c.synergyLift : 0;
          if (lift === 0) return;
          for (let a = 0; a < c.genes.length; a++) {
            for (let b = a + 1; b < c.genes.length; b++) {
              const cid = c.genes[a] < c.genes[b] ? `${c.genes[a]}|${c.genes[b]}` : `${c.genes[b]}|${c.genes[a]}`;
              if (!pairMap.has(cid)) pushPair(c.genes[a], c.genes[b], Math.tanh(lift));
            }
          }
        });

        const pcaPairs: Array<{ geneA: AlgoKey; geneB: AlgoKey; strength: number; selBoost: number; credSqrt: number }> = [];
        pairMap.forEach(({ geneA, geneB, strength }) => {
          const credA = pcaProofMap?.[geneA] ? computeEmpiricalBayesProofCredibility(pcaProofMap[geneA]) : 1.0;
          const credB = pcaProofMap?.[geneB] ? computeEmpiricalBayesProofCredibility(pcaProofMap[geneB]) : 1.0;
          const credSqrt = Math.sqrt(Math.max(0, credA) * Math.max(0, credB));
          if (credSqrt <= 1e-9) return;
          const selGenesInPair = (selectedGeneSet.has(geneA) ? 1 : 0) + (selectedGeneSet.has(geneB) ? 1 : 0);
          const inSelectedCodon = selectedCodonPairs.has(`${geneA}|${geneB}`) ? 1 : 0;
          const selBoost = (1.0 + inSelectedCodon * Math.SQRT1_2) * (1.0 + (selGenesInPair / 2.0) * Math.SQRT1_2);
          pcaPairs.push({ geneA, geneB, strength, selBoost, credSqrt });
        });

        masterScores.forEach((m) => {
          const effWeights = m.explainability?.effectiveWeights || (weights as Record<string, number>);
          let totalW = 0;
          for (const k of featureKeys) {
            totalW += Number(effWeights[k]) || 0;
          }
          let rawSum = 0;
          let activePairs = 0;
          for (const pair of pcaPairs) {
            const wA = Number(effWeights[pair.geneA]) || 0;
            const wB = Number(effWeights[pair.geneB]) || 0;
            if (wA <= 0 || wB <= 0) continue;
            const stA = denoisedRobustStats[pair.geneA];
            const stB = denoisedRobustStats[pair.geneB];
            const tA = Math.tanh(getModifiedZScore(Number(m.breakdown[pair.geneA]) || 0, stA.median, stA.mad) * Math.SQRT1_2);
            const tB = Math.tanh(getModifiedZScore(Number(m.breakdown[pair.geneB]) || 0, stB.median, stB.mad) * Math.SQRT1_2);
            const coAct = tA * tB * Math.tanh(tA + tB);
            const term = pair.strength * pair.selBoost * pair.credSqrt * Math.sqrt(wA * wB) * coAct;
            rawSum += term;
            activePairs++;
            if (term > 0 && m.explainability) {
              const halfB = 0.5 * term / Math.sqrt(Math.max(1, pcaPairs.length));
              m.explainability.shapValues[pair.geneA] = (m.explainability.shapValues[pair.geneA] || 0) + halfB;
              m.explainability.shapValues[pair.geneB] = (m.explainability.shapValues[pair.geneB] || 0) + halfB;
            }
          }
          const pcaBoost = activePairs > 0 && totalW > 1e-9
            ? totalW * Math.tanh((rawSum / totalW) / Math.sqrt(activePairs))
            : 0;
          m.score += pcaBoost;

          const promoted: Array<{ label: string; strength: number }> = [];
          (pcaGenomicCtx.codons || []).forEach((c) => {
            if (!pcaMachineEnabled && c.genes.includes(AlgoKey.MACHINE_TRANSFER)) return;
            if (c.genes.some((g) => (Number(effWeights[g]) || 0) <= 0 || !denoisedRobustStats[g])) return;
            const zs = c.genes.map((g) => {
              const st = denoisedRobustStats[g];
              return getModifiedZScore(Number(m.breakdown[g]) || 0, st.median, st.mad);
            });
            if (zs.length > 0 && zs.every((z) => z > 0)) {
              const meanZ = zs.reduce((a, b) => a + b, 0) / zs.length;
              const selGain = 1.0 + (selectedCodonIds.has(c.id) ? Math.SQRT1_2 : 0);
              promoted.push({ label: c.labels.join(' ⊕ '), strength: meanZ * selGain });
            }
          });
          promoted.sort((a, b) => b.strength - a.strength || a.label.localeCompare(b.label));
          if (m.explainability) {
            m.explainability.epistaticBoost = pcaBoost;
            m.explainability.promoterCodons = promoted.length > 0 ? promoted.slice(0, 3).map((p) => p.label) : undefined;
          }
        });
      }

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

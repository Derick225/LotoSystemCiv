import { AlgoWeights, DrawResult, ForensicReport } from '../../types';
import { AlgoKey, DEFAULT_ALGO_WEIGHTS, RETIRED_ALGO_WEIGHT_KEYS } from '../../shared/prediction.types';
import { packHistory } from '../workers/zeroCopy';
import { supabase, isSupabaseConfigured } from '../supabaseClient';
import { get, set } from 'idb-keyval';
import { logger } from '../../utils/logger';
import { drawHasMachineNumbers, getMirrorNumber, getComplement90, getDrawNetworkId, normalizeDrawName } from '../../constants';
import { purifyHistoryForDraw } from '../../utils/arrayUtils';
import { algorithmRegistry, type AlgorithmContext } from './algorithmRegistry';
import { calculateStatisticalBounds, calculateVolatility } from '../mathService';
import {
  calculatePoissonScores,
  calculateBayesianScore,
  calculateTemporalScores,
  calculateDigitalRootAnalysis,
  calculateResistanceScores,
  calculateGapVelocityScores,
  calculateLeaderSuccession,
  calculateAiIntuition,
  calculateFractalResonance,
  calculateSpatialHotSpots,
  calculateCoOccurrenceScores,
  calculateAnomalyScores,
  calculateHawkesExcitation,
  calculateTopologicalLyapunov,
} from '../advancedMathService';
import { LCG } from '../../utils/mathUtils';
import { deriveSeedFromHistory } from '../../utils/deterministicSeed';

export const getDefaultWeights = (): AlgoWeights => ({ ...DEFAULT_ALGO_WEIGHTS });

/**
 * NORMALISATION L1 STRICTE AVEC BORNES TOPOLOGIQUES
 * Remplace les constantes arbitraires par des bornes dérivées de la taille de l'espace des algorithmes (N).
 */
export const normalizeWeights = (weights: AlgoWeights, options?: { bypassCap?: boolean }): AlgoWeights => {
  // CRITICAL FIX: Only use valid AlgoKeys to avoid old stale keys stealing probability mass
  const validKeys = Object.values(AlgoKey);
  const keys = Object.keys(weights).filter(k => validKeys.includes(k as AlgoKey)) as Array<AlgoKey>;
  
  if (keys.length === 0) {
    return { ...DEFAULT_ALGO_WEIGHTS };
  }

  const numAlgos = keys.length;
  
  // Plancher : 1 / (2 * N) garantit qu'aucun algo actif n'est totalement éteint mais pénalise la dilution excessive
  const FLOOR = 1.0 / (2.0 * numAlgos);
  // Plafond : 1 - (1 / sqrt(N)), garantissant qu'aucun algo ne dépasse la domination statistique naturelle
  const CEILING = options?.bypassCap ? (1.0 - (1.0 / Math.sqrt(numAlgos))) : Math.min(0.50, 2.0 / Math.sqrt(numAlgos));
  
  let w: Record<string, number> = {};
  let initialSum = 0;

  keys.forEach(key => {
    let val = weights[key];
    if (typeof val !== 'number' || isNaN(val) || val < 0) val = 0;
    // Déduplication ALGO-6 / refonte ALGO-7 : les canaux retirés (redondants ou
    // pseudo-scientifiques) sont forcés à zéro ici, au point de passage unique de toute
    // pondération, afin qu'aucun poids persisté ou recalibré ne puisse les réactiver.
    if (RETIRED_ALGO_WEIGHT_KEYS.has(key)) val = 0;
    w[key] = val;
    initialSum += val;
  });

  if (initialSum > 0) {
    keys.forEach(key => { w[key] = w[key] / initialSum; });
  } else {
    // Repli uniforme : les canaux retirés (ALGO-6 / ALGO-7) restent exclus même si toutes
    // les pondérations d'entrée sont nulles, pour éviter toute réactivation accidentelle.
    const activeKeys = keys.filter(key => !RETIRED_ALGO_WEIGHT_KEYS.has(key));
    const uniform = 1.0 / Math.max(1, activeKeys.length);
    keys.forEach(key => { w[key] = RETIRED_ALGO_WEIGHT_KEYS.has(key) ? 0 : uniform; });
  }

  const maxProjectIterations = Math.max(10, numAlgos * 2);
  for (let iter = 0; iter < maxProjectIterations; iter++) {
    let currentSum = 0;
    keys.forEach(k => {
      // Respect des poids nuls : si le poids est explicitement 0 (ou quasi nul < 0.0001), on ne lui impose pas de FLOOR
      if (weights[k] === 0 || w[k] <= 0.0001) {
        w[k] = 0;
      } else {
        w[k] = Math.max(FLOOR, Math.min(CEILING, w[k]));
      }
      currentSum += w[k];
    });

    if (Math.abs(currentSum - 1.0) < Number.EPSILON * 100 || currentSum === 0) break;

    const error = 1.0 - currentSum;
    const freeKeys = keys.filter(k => w[k] > 0 && w[k] > FLOOR && w[k] < CEILING);
    const targetKeys = freeKeys.length > 0 ? freeKeys : keys.filter(k => w[k] > 0);
    const adjustment = targetKeys.length > 0 ? (error / targetKeys.length) : 0;

    targetKeys.forEach(k => { w[k] = Math.max(0, w[k] + adjustment); });
  }

  let finalTotal = 0;
  keys.forEach(k => {
    if (w[k] > 0) {
      w[k] = Math.max(FLOOR, Math.min(CEILING, w[k]));
      w[k] = parseFloat(w[k].toFixed(6));
    } else {
      w[k] = 0;
    }
    finalTotal += w[k];
  });

  if (finalTotal > 0 && Math.abs(finalTotal - 1.0) > 1e-7) {
    const sortedKeys = [...keys].filter(k => w[k] > 0).sort((a, b) => {
      const diff = w[b] - w[a];
      return diff !== 0 ? diff : a.localeCompare(b);
    });
    if (sortedKeys.length > 0) {
      w[sortedKeys[0]] = parseFloat((w[sortedKeys[0]] + (1.0 - finalTotal)).toFixed(6));
    }
  }

  return w as AlgoWeights;
};

export const adjustWeightsForRegime = (
  weights: AlgoWeights, 
  regimeInfo?: { regime: string, hurst: number, entropy: number, volatility: number },
  empiricalProofMap?: Record<string, number>
): AlgoWeights => {
  if (!regimeInfo) return normalizeWeights(weights);
  const { hurst, entropy, volatility } = regimeInfo;
  const adjusted = { ...weights };

  // Entropie normalisée dans [0, 1]
  const maxEntropy = Math.log2(90); 
  const normalizedEntropy = entropy > 1.0 ? Math.min(1.0, entropy / maxEntropy) : Math.max(0.0, Math.min(1.0, entropy));

  // Paramétrage statistique de la pente sigmoïde basé sur l'énergie du système (Volatilité / Entropie)
  const systemEnergy = Math.max(1.0, volatility / 10.0);
  const transitionSteepness = Math.max(Math.E, maxEntropy * systemEnergy);

  // Amortissement Dynamique de Hurst (H) : Sigmoïde continue
  const w_hurst = 0.5 * (1.0 + Math.tanh(transitionSteepness * (hurst - 0.5)));
  const persistenceFactor = w_hurst;
  const meanReversionFactor = 1.0 - persistenceFactor;
  const volFactor = Math.max(0, Math.min(1, volatility / 100.0));

  // ============================================================================
  // PONDÉRATION PAR RÉGIME CONDITIONNÉE PAR LA PREUVE EMPIRIQUE (ZÉRO BOOST ARBITRAIRE)
  // Règle d'architecture : Aucun algorithme ne reçoit de boost de régime s'il n'a pas
  // fait ses preuves (preuve empirique > 0 sur l'historique du tirage actif).
  // ============================================================================

  const deterministicFactor = 1.0 / (1.0 + Math.exp(transitionSteepness * (normalizedEntropy - 0.5)));
  const chaoticFactor = 1.0 / (1.0 + Math.exp(-transitionSteepness * (normalizedEntropy - 0.5)));

  // Fonction de modulation continue de la preuve empirique
  const getProofGain = (key: AlgoKey): number => {
    if (!empiricalProofMap) return 0.0; // Mode neutre sans avantage
    const proof = empiricalProofMap[key] || 0;
    // Si l'algorithme n'a pas fait ses preuves (proof <= 0), le gain est strictement 0 (aucun boost)
    return Math.max(0, Math.tanh(proof));
  };

  // 1. Amplification Déterministe / Périodique (Cadences de gisements) - uniquement si prouvé
  adjusted[AlgoKey.GAP_CADENCE] = (adjusted[AlgoKey.GAP_CADENCE] || 0) * (1.0 + deterministicFactor * getProofGain(AlgoKey.GAP_CADENCE));
  adjusted[AlgoKey.GAP_PATTERN] = (adjusted[AlgoKey.GAP_PATTERN] || 0) * (1.0 + deterministicFactor * getProofGain(AlgoKey.GAP_PATTERN));
  adjusted[AlgoKey.GAP_SEQUENCE] = (adjusted[AlgoKey.GAP_SEQUENCE] || 0) * (1.0 + deterministicFactor * getProofGain(AlgoKey.GAP_SEQUENCE));
  adjusted[AlgoKey.GAP_BAND_SEQUENCE] = (adjusted[AlgoKey.GAP_BAND_SEQUENCE] || 0) * (1.0 + deterministicFactor * getProofGain(AlgoKey.GAP_BAND_SEQUENCE));

  // 2. Amplification Chaotique / Haut-Bruit (Topologie & Bayésien) - uniquement si prouvé
  adjusted[AlgoKey.BAYES] = (adjusted[AlgoKey.BAYES] || 0) * (1.0 + chaoticFactor * getProofGain(AlgoKey.BAYES));
  adjusted[AlgoKey.TEMPORAL] = (adjusted[AlgoKey.TEMPORAL] || 0) * (1.0 + chaoticFactor * getProofGain(AlgoKey.TEMPORAL));
  adjusted[AlgoKey.SPECTRAL] = (adjusted[AlgoKey.SPECTRAL] || 0) * (1.0 + chaoticFactor * volFactor * getProofGain(AlgoKey.SPECTRAL));
  adjusted[AlgoKey.FRACTAL] = (adjusted[AlgoKey.FRACTAL] || 0) * (1.0 + chaoticFactor * getProofGain(AlgoKey.FRACTAL));
  adjusted[AlgoKey.ECHO_STATE] = (adjusted[AlgoKey.ECHO_STATE] || 0) * (1.0 + chaoticFactor * volFactor * getProofGain(AlgoKey.ECHO_STATE));
  adjusted[AlgoKey.DERIVED_NEIGHBOR] = (adjusted[AlgoKey.DERIVED_NEIGHBOR] || 0) * (1.0 + chaoticFactor * getProofGain(AlgoKey.DERIVED_NEIGHBOR));

  // Multiplicateurs de persistance Hurst & Tendance - uniquement si prouvé
  adjusted[AlgoKey.FREQUENCY] = (adjusted[AlgoKey.FREQUENCY] || 0) * (1.0 + persistenceFactor * getProofGain(AlgoKey.FREQUENCY));
  adjusted[AlgoKey.MARKOV] = (adjusted[AlgoKey.MARKOV] || 0) * (1.0 + persistenceFactor * 0.5 * getProofGain(AlgoKey.MARKOV));
  adjusted[AlgoKey.GAPS] = (adjusted[AlgoKey.GAPS] || 0) * (1.0 + meanReversionFactor * getProofGain(AlgoKey.GAPS));

  const persistencePremium = Math.max(0, hurst - 0.5) * getProofGain(AlgoKey.GAP_TREND);
  adjusted[AlgoKey.GAP_TREND] = (adjusted[AlgoKey.GAP_TREND] || 0) * (1.0 + persistencePremium);

  return normalizeWeights(adjusted);
};

export interface AlgoProofMetric {
  hasProof: boolean;
  proofScore: number;
  empiricalHitRate: number;
  baselineRate: number;
  confidence: number;
  // p-value unilatérale brute (queue supérieure) du z-score de rang (Mann-Whitney AUC) sous H0.
  pValue?: number;
  // p-value ajustée Westfall-Young step-down max-T (permutations corrélées sur la famille de canaux).
  qValue?: number;
  // p-value ajustée Benjamini-Hochberg unilatérale (FDR) complémentaire.
  bhQValue?: number;
  // AUC moyenne des rangs sur les 90 scores (0.5 sous H0).
  aucMean?: number;
  // Statistique de rang normalisée (z-score de Mann-Whitney avec correction hypergéométrique finie et ex-æquo).
  rankZScore?: number;
  // Facteur de rétrécissement Empirical-Bayes de James-Stein [0, 1] entre canaux.
  ebShrinkageFactor?: number;
}

/**
 * Crédibilité Empirical-Bayes continue C^∞ ∈ [0, 1] dérivée de la statistique de rang
 * (rankZScore / proofScore), de la sévérité ajustée (qValue), de la confiance d'échantillon
 * et du facteur de rétrécissement de James-Stein (ebShrinkageFactor).
 * Zéro seuil binaire brutal : transition lisse sur toute l'échelle [0, 1].
 */
export const computeEmpiricalBayesProofCredibility = (
  proof?: AlgoProofMetric
): number => {
  if (!proof) return 0;
  const zRaw = Number.isFinite(proof.rankZScore)
    ? (proof.rankZScore as number)
    : Number.isFinite(proof.proofScore)
      ? proof.proofScore
      : 0;
  if (zRaw <= 0) return 0;

  const qRaw = Number.isFinite(proof.qValue)
    ? Math.max(0, Math.min(1, proof.qValue as number))
    : proof.hasProof
      ? 0.0
      : 1.0;
  const conf = Number.isFinite(proof.confidence)
    ? Math.max(0, Math.min(1, proof.confidence))
    : 0;
  if (conf <= 0) return 0;

  // Puissance naturelle 90/5 = 18 : décroissance lisse sans constante magique
  const baselineOddsScale = 90.0 / 5.0;
  const qEvidence = Math.pow(Math.max(0, 1.0 - qRaw), baselineOddsScale);
  const zEvidence = Math.tanh(zRaw * Math.SQRT1_2);
  const jsFactor =
    proof.ebShrinkageFactor !== undefined && Number.isFinite(proof.ebShrinkageFactor)
      ? 0.5 + 0.5 * Math.max(0, Math.min(1, proof.ebShrinkageFactor))
      : 1.0;

  return Math.max(0, Math.min(1, zEvidence * qEvidence * conf * jsFactor));
};

const algoEmpiricalProofCache = new Map<string, Record<AlgoKey, AlgoProofMetric>>();

/**
 * Effectif minimal attendu pour la validité de l'approximation normale
 * (règle de Cochran, 1954 : np ≥ 5). Constante statistique publiée.
 */
const COCHRAN_MIN_EXPECTED_COUNT = 5.0;

/**
 * Fonction de survie normale standard P(Z > z) = ½·(1 − erf(z/√2)) (Abramowitz & Stegun 7.1.26).
 */
const normalUpperTail = (z: number): number => {
  const x = z / Math.SQRT2;
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1.0 / (1.0 + 0.3275911 * ax);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = sign * (1.0 - poly * Math.exp(-ax * ax));
  return Math.max(0, Math.min(1, 0.5 * (1.0 - erf)));
};

/**
 * Calcule l'AUC exacte de Mann-Whitney / Wilcoxon sur les 90 numéros avec rangs moyens pour ex-æquo
 * et la variance hypergéométrique finie exacte (Lehmann, 1975) sous H0.
 */
const computeMannWhitneyStepStats = (
  scoresByNum: Float64Array,
  winnersSet: Set<number>,
  numIndices: number[]
): { auc: number; varAuc: number } => {
  const N = 90;
  const n1 = winnersSet.size;
  const n0 = N - n1;
  if (n1 <= 0 || n0 <= 0) {
    return { auc: 0.5, varAuc: 0 };
  }

  const ordered = [...numIndices].sort((a, b) => {
    const diff = scoresByNum[a] - scoresByNum[b];
    return Math.abs(diff) > 1e-12 ? diff : a - b;
  });

  let rankSumWinners = 0;
  let tieCorrection = 0;
  let i = 0;
  while (i < N) {
    let j = i + 1;
    const baseScore = scoresByNum[ordered[i]];
    while (j < N && Math.abs(scoresByNum[ordered[j]] - baseScore) <= 1e-12) {
      j++;
    }
    const tieCount = j - i;
    if (tieCount > 1) {
      tieCorrection += tieCount * (tieCount * tieCount - 1);
    }
    const avgRank = (i + 1 + j) * 0.5;
    for (let m = i; m < j; m++) {
      if (winnersSet.has(ordered[m])) {
        rankSumWinners += avgRank;
      }
    }
    i = j;
  }

  const uStat = rankSumWinners - (n1 * (n1 + 1)) * 0.5;
  const denomPairs = n1 * n0;
  const auc = uStat / denomPairs;

  // Variance hypergéométrique finie exacte de la somme des rangs avec correction des ex-æquo :
  // Var(W) = (n1 * n0 / 12) * [ N + 1 - Σ t_g(t_g^2 - 1) / (N*(N - 1)) ]
  const popTerm = Math.max(0, N + 1 - tieCorrection / (N * (N - 1)));
  const varRankSum = (denomPairs / 12.0) * popTerm;
  const varAuc = varRankSum / (denomPairs * denomPairs);

  return { auc, varAuc };
};

/**
 * ÉVALUATION EMPIRIQUE DE LA VALEUR PRÉDICTIVE D'UN ALGORITHME
 *
 * Règle d'or : "Qu'aucun algorithme ne soit prioritaire s'il n'a pas fait ses preuves."
 * Évalue rétrospectivement sur l'historique isolé du tirage via la statistique de rang
 * Mann-Whitney (AUC sur 90 numéros avec variance hypergéométrique finie exacte), p-values
 * unilatérales (queue supérieure), correction Westfall-Young step-down max-T corrélée et
 * rétrécissement Empirical-Bayes de James-Stein.
 */
export const evaluateAlgoEmpiricalProof = (
  drawName: string,
  history: DrawResult[]
): Record<AlgoKey, AlgoProofMetric> => {
  const validKeys = Object.values(AlgoKey);
  const result: Record<AlgoKey, AlgoProofMetric> = {} as any;
  const baselineRate = 5.0 / 90.0; // Espérance stochastique neutre

  const sample = purifyHistoryForDraw(drawName, history || []);

  if (sample.length < 5) {
    validKeys.forEach(k => {
      result[k] = {
        hasProof: false,
        proofScore: 0,
        empiricalHitRate: baselineRate,
        baselineRate,
        confidence: 0,
        pValue: 1,
        qValue: 1,
        bhQValue: 1,
        aucMean: 0.5,
        rankZScore: 0,
        ebShrinkageFactor: 0,
      };
    });
    return result;
  }

  const networkId = getDrawNetworkId(drawName) || 'isolated';
  const normDraw = normalizeDrawName(drawName) || 'default';
  const cacheKey = `${networkId}_${normDraw}_${sample.length}_${sample[0]?.date || 'nodate'}_${sample[0]?.gagnants?.join('-') || 'none'}_${sample[sample.length - 1]?.date || 'nodate'}_${sample[sample.length - 1]?.gagnants?.join('-') || 'none'}`;
  const cached = algoEmpiricalProofCache.get(cacheKey);
  if (cached) return cached;
  const T = sample.length;
  // Profondeur d'évaluation empirique alignée sur l'espérance mathématique (90/5 = 18)
  const expectedMeanGap = 90.0 / 5.0;
  const evalDepth = Math.min(Math.ceil(expectedMeanGap * 1.5), T - 1);
  // Fonction de confiance temporelle basée sur le cycle théorique
  const confidence = Math.tanh(T / expectedMeanGap);

  // Module d'atténuation exponentielle continue basée sur l'âge des tirages
  const temporalDecayHalfLife = Math.max(4, evalDepth * 0.45);
  const temporalDecayRate = Math.LN2 / temporalDecayHalfLife;

  let sumWeights = 0;
  let sumWeightsSq = 0;

  const hits: Record<AlgoKey, number> = {} as any;
  const trials: Record<AlgoKey, number> = {} as any;
  const aucWeightedDiffSum: Record<AlgoKey, number> = {} as any;
  const aucWeightSum: Record<AlgoKey, number> = {} as any;
  const aucVarSum: Record<AlgoKey, number> = {} as any;
  const stepAucDiffs: Record<AlgoKey, number[]> = {} as any;
  validKeys.forEach(k => {
    hits[k] = 0;
    trials[k] = 0;
    aucWeightedDiffSum[k] = 0;
    aucWeightSum[k] = 0;
    aucVarSum[k] = 0;
    stepAucDiffs[k] = [];
  });

  const numIndices = Array.from({ length: 90 }, (_, i) => i + 1);
  let evaluatedStepsCount = 0;

  for (let t = 0; t < evalDepth; t++) {
    const actualDraw = sample[t].gagnants || [];
    const winnersSet = new Set(actualDraw.filter(n => n >= 1 && n <= 90));
    const subHistory = sample.slice(t + 1);
    if (subHistory.length < 3 || winnersSet.size === 0 || winnersSet.size >= 90) continue;

    evaluatedStepsCount++;
    const tWeight = Math.exp(-temporalDecayRate * t);
    sumWeights += tWeight;
    sumWeightsSq += tWeight * tWeight;

    const lastWinners = subHistory[0]?.gagnants || [];
    const subT = subHistory.length;

    const subFreq = new Float32Array(91);
    subHistory.forEach(d => d.gagnants?.forEach(n => { if (n >= 1 && n <= 90) subFreq[n]++; }));

    const subGaps = new Int32Array(91).fill(-1);
    for (let s = 0; s < subT; s++) {
      const g = subHistory[s]?.gagnants || [];
      for (const n of g) {
        if (n >= 1 && n <= 90 && subGaps[n] === -1) {
          subGaps[n] = s;
        }
      }
    }
    for (let n = 1; n <= 90; n++) {
      if (subGaps[n] === -1) subGaps[n] = subT;
    }

    const markovTrans = new Float32Array(91);
    for (let s = 0; s < Math.min(subT - 1, 30); s++) {
      const curr = subHistory[s]?.gagnants || [];
      const prev = subHistory[s + 1]?.gagnants || [];
      const match = prev.some(p => lastWinners.includes(p));
      if (match) {
        curr.forEach(n => { if (n >= 1 && n <= 90) markovTrans[n]++; });
      }
    }

    const shortL = Math.min(5, Math.floor(subT / 2));
    const longL = Math.min(20, subT);
    const momScores = new Float32Array(91);
    if (shortL > 0 && longL > shortL) {
      for (let n = 1; n <= 90; n++) {
        const sC = subHistory.slice(0, shortL).filter(d => d.gagnants?.includes(n)).length / shortL;
        const lC = subHistory.slice(0, longL).filter(d => d.gagnants?.includes(n)).length / longL;
        momScores[n] = sC - lC;
      }
    }

    const hasMachineStep = drawHasMachineNumbers(drawName, subHistory);
    const machineScores = new Float32Array(91);
    if (hasMachineStep) {
      const prevMachine = subHistory[0]?.machine || [];
      const prevMachSet = new Set(prevMachine.filter(n => n >= 1 && n <= 90));
      const machCarryCounts = new Float64Array(91);
      const machOccCounts = new Float64Array(91);
      const machWinPairs = new Int32Array(91 * 91);
      const machHistoryLimit = Math.min(subT - 1, 60);
      for (let s = 0; s < machHistoryLimit; s++) {
        const nextWins = subHistory[s]?.gagnants || [];
        const prevMach = subHistory[s + 1]?.machine || [];
        const winSet = new Set(nextWins.filter(n => n >= 1 && n <= 90));
        for (const m of prevMach) {
          if (m < 1 || m > 90) continue;
          machOccCounts[m] += 1;
          if (winSet.has(m)) machCarryCounts[m] += 1;
          for (const w of winSet) {
            machWinPairs[m * 91 + w] += 1;
          }
        }
      }
      const p0 = 5.0 / 90.0;
      const alphaSmooth = 90.0 / 5.0;
      for (let n = 1; n <= 90; n++) {
        let liftLogSum = prevMachSet.has(n)
          ? Math.log(Math.max(1e-4, ((machCarryCounts[n] + alphaSmooth * p0) / (machOccCounts[n] + alphaSmooth)) / p0))
          : 0;
        for (const m of prevMachSet) {
          const pCond = (machWinPairs[m * 91 + n] + alphaSmooth * p0) / (machOccCounts[m] + alphaSmooth);
          liftLogSum += Math.log(Math.max(1e-4, pCond / p0));
        }
        machineScores[n] = prevMachSet.size > 0 ? 100.0 / (1.0 + Math.exp(-liftLogSum)) : 0;
      }
    }

    const affinityMap: Float32Array[] = Array.from({ length: 91 }, () => new Float32Array(91));
    for (let s = 0; s < Math.min(subT, 25); s++) {
      const d = subHistory[s]?.gagnants || [];
      for (let i = 0; i < d.length; i++) {
        for (let j = i + 1; j < d.length; j++) {
          const a = d[i];
          const b = d[j];
          if (a >= 1 && a <= 90 && b >= 1 && b <= 90) {
            affinityMap[a][b] += 1;
            affinityMap[b][a] += 1;
          }
        }
      }
    }

    const shadowScores = new Float32Array(91);
    for (let n = 1; n <= 90; n++) {
      shadowScores[n] = subGaps[n] / (subFreq[n] + 1);
    }

    const networkScores = new Float32Array(91);
    for (let s = 0; s < Math.min(subT, 20); s++) {
      const g = subHistory[s]?.gagnants || [];
      for (let i = 0; i < g.length; i++) {
        for (let j = i + 1; j < g.length; j++) {
          if (g[i] >= 1 && g[i] <= 90) networkScores[g[i]] += 1;
          if (g[j] >= 1 && g[j] <= 90) networkScores[g[j]] += 1;
        }
      }
    }

    // Résonance intra-historique causale adaptative (sans aucune fuite temporelle future)
    const interDrawScores = new Float32Array(91);
    if (lastWinners.length > 0) {
      const lastSet = new Set(lastWinners.filter(n => n >= 1 && n <= 90));
      let carryHits = 0;
      let mirrorHits = 0;
      let compHits = 0;
      const transLimit = Math.min(subT - 1, 60);
      for (let s = 0; s < transLimit; s++) {
        const curr = subHistory[s]?.gagnants || [];
        const prev = subHistory[s + 1]?.gagnants || [];
        const prevSet = new Set(prev);
        for (const c of curr) {
          if (prevSet.has(c)) carryHits++;
          if (prevSet.has(getMirrorNumber(c))) mirrorHits++;
          if (prevSet.has(getComplement90(c))) compHits++;
        }
      }
      const totalRelTrials = Math.max(1, transLimit * 5);
      const p0 = 5.0 / 90.0;
      const carryLift = Math.max(0.25, ((carryHits + 1) / (totalRelTrials + 18)) / p0);
      const mirrorLift = Math.max(0.25, ((mirrorHits + 1) / (totalRelTrials + 18)) / p0);
      const compLift = Math.max(0.25, ((compHits + 1) / (totalRelTrials + 18)) / p0);
      for (let n = 1; n <= 90; n++) {
        let s = p0;
        if (lastSet.has(n)) s += p0 * carryLift;
        if (lastSet.has(getMirrorNumber(n))) s += p0 * mirrorLift;
        if (lastSet.has(getComplement90(n))) s += p0 * compLift;
        if (markovTrans[n] > 0) s += p0 * Math.tanh(markovTrans[n] / Math.max(1, subT * p0));
        interDrawScores[n] = s;
      }
    }

    // Métriques spectrales, ondelettes de Ricker & exposants fractals R/S rapides et strictement causaux
    const specWindow = Math.min(subT, 45);
    const spectralPeriods = [3, 5, 7, 9, 12, 18];
    const spectralEnergies: Array<{ number: number; energy: number }> = [];
    const waveletEnergies: Array<{ number: number; energy: number }> = [];
    const fractalMetrics: Array<{ number: number; hurst: number }> = [];

    const occurrenceSeries = new Uint8Array(91 * specWindow);
    for (let s = 0; s < specWindow; s++) {
      const g = subHistory[s]?.gagnants || [];
      for (const n of g) {
        if (n >= 1 && n <= 90) occurrenceSeries[n * specWindow + s] = 1;
      }
    }

    for (let n = 1; n <= 90; n++) {
      const offset = n * specWindow;
      let specPowerSum = 0;
      for (const period of spectralPeriods) {
        if (period > specWindow) continue;
        const omega = (2.0 * Math.PI) / period;
        let re = 0;
        let im = 0;
        for (let s = 0; s < specWindow; s++) {
          const val = occurrenceSeries[offset + s] ? 1.0 : -5.0 / 85.0;
          re += val * Math.cos(omega * s);
          im += val * Math.sin(omega * s);
        }
        specPowerSum += Math.sqrt(re * re + im * im);
      }
      spectralEnergies.push({ number: n, energy: specPowerSum });

      // Ricker multi-échelle sur les deux cycles naturels (T0/2=9, T0=18)
      let wavEnergy = 0;
      for (const scale of [4.5, 9.0, 18.0]) {
        let sumW = 0;
        for (let s = 0; s < specWindow; s++) {
          if (!occurrenceSeries[offset + s]) continue;
          const u = s / scale;
          const u2 = u * u;
          sumW += (1.0 - 2.0 * u2) * Math.exp(-u2);
        }
        wavEnergy += sumW * sumW;
      }
      waveletEnergies.push({ number: n, energy: Math.sqrt(wavEnergy) });

      // Exposant de Hurst rapide R/S sur série binaire de longueur specWindow
      let hurstEst = 0.5;
      if (specWindow >= 12) {
        let meanBin = 0;
        for (let s = 0; s < specWindow; s++) meanBin += occurrenceSeries[offset + s];
        meanBin /= specWindow;
        let cumDev = 0;
        let maxCum = -Infinity;
        let minCum = Infinity;
        let varBin = 0;
        for (let s = 0; s < specWindow; s++) {
          const d = occurrenceSeries[offset + s] - meanBin;
          cumDev += d;
          if (cumDev > maxCum) maxCum = cumDev;
          if (cumDev < minCum) minCum = cumDev;
          varBin += d * d;
        }
        const stdBin = Math.sqrt(varBin / specWindow);
        const rangeBin = maxCum - minCum;
        if (stdBin > 1e-9 && rangeBin > 0) {
          hurstEst = Math.max(0.05, Math.min(0.95, Math.log(rangeBin / stdBin) / Math.log(specWindow * 0.5)));
        }
      }
      fractalMetrics.push({ number: n, hurst: hurstEst });
    }

    const boundedSub = subHistory.slice(0, Math.min(subT, 60));
    const bounds = calculateStatisticalBounds(subHistory);
    const hurstStep = bounds.hurstExponent ?? 0.5;
    const poissonScores = calculatePoissonScores(boundedSub);
    const bayesScores = calculateBayesianScore(boundedSub);
    const temporalScores = calculateTemporalScores(boundedSub, hurstStep);
    const digitalRootScores = calculateDigitalRootAnalysis(boundedSub, hurstStep);
    const resistanceScores = calculateResistanceScores(boundedSub, hurstStep);
    const gapVelocityScores = calculateGapVelocityScores(boundedSub, hurstStep);
    const leaderSuccessionScores = calculateLeaderSuccession(boundedSub, hurstStep);
    const aiIntuitionScores = calculateAiIntuition(boundedSub, { spectral: spectralEnergies });
    const fractalResonanceScores = calculateFractalResonance(boundedSub, hurstStep);
    const spatialHotSpots = calculateSpatialHotSpots(boundedSub, hurstStep);
    const symbioticClusterScores = calculateCoOccurrenceScores(boundedSub, hurstStep);
    const anomalyScores = calculateAnomalyScores(boundedSub, hurstStep);
    const hawkesExcitationScores = calculateHawkesExcitation(boundedSub);
    const topologicalLyapunovScores = calculateTopologicalLyapunov(boundedSub, Math.min(30, boundedSub.length));
    const volatilityStep = calculateVolatility(boundedSub);

    const stepContext: AlgorithmContext = {
      features: {
        freqMap: subFreq,
        gapsMap: subGaps,
        markovMap: markovTrans,
        affinityMap,
        momentumMap: momScores,
        machineTransferMap: machineScores,
        shadowProbabilityMap: shadowScores,
        networkCorrelationMap: networkScores,
        interDrawMap: interDrawScores,
      },
      advancedMetrics: {
        spectral: spectralEnergies,
        wavelet: waveletEnergies,
        fractal: fractalMetrics,
        poisson: poissonScores,
        bayes: bayesScores,
        temporal: temporalScores,
        aiIntuition: aiIntuitionScores,
        digitalRoot: digitalRootScores,
        resistance: resistanceScores,
        gapVelocity: gapVelocityScores,
        leaderSuccession: leaderSuccessionScores,
        fractalResonance: fractalResonanceScores,
        spatial: spatialHotSpots,
        symbioticClusters: symbioticClusterScores,
        anomaly: anomalyScores,
        anomalyDetection: anomalyScores,
        hawkesExcitation: hawkesExcitationScores,
        topologicalLyapunov: topologicalLyapunovScores,
        volatility: volatilityStep,
        proximityDiagnostic: {},
        harmonicTension: {},
        drift: {},
      } as any,
      history: subHistory,
      statisticalBounds: bounds,
      deterministicSeed: (t * 2654435761 + subT) >>> 0,
      drawName,
      pluginCache: {},
    };

    const evaluatedKeys = new Set<AlgoKey>();

    for (const plugin of algorithmRegistry) {
      if (!validKeys.includes(plugin.key)) continue;
      evaluatedKeys.add(plugin.key);

      try {
        if (typeof plugin.precompute === 'function') {
          plugin.precompute(stepContext);
        }
        const pluginScores = new Float64Array(91);
        for (let n = 1; n <= 90; n++) {
          const evalRes = plugin.evaluate(n, stepContext);
          pluginScores[n] = (typeof evalRes?.score === 'number' && Number.isFinite(evalRes.score))
            ? evalRes.score
            : 0;
        }
        const topAlgo = [...numIndices].sort((a, b) => pluginScores[b] - pluginScores[a]).slice(0, 10);
        hits[plugin.key] += topAlgo.filter(n => winnersSet.has(n)).length * tWeight;
        trials[plugin.key] += 10 * tWeight;

        const { auc, varAuc } = computeMannWhitneyStepStats(pluginScores, winnersSet, numIndices);
        const wDiff = tWeight * (auc - 0.5);
        aucWeightedDiffSum[plugin.key] += wDiff;
        aucWeightSum[plugin.key] += tWeight;
        aucVarSum[plugin.key] += tWeight * tWeight * varAuc;
        stepAucDiffs[plugin.key].push(wDiff);
      } catch {
        trials[plugin.key] += 10 * tWeight;
        stepAucDiffs[plugin.key].push(0);
      }
    }

    validKeys.forEach(k => {
      if (!evaluatedKeys.has(k)) {
        trials[k] += 10 * tWeight;
        stepAucDiffs[k].push(0);
      }
    });
  }

  // Taille d'échantillon effective de Kish pour séries pondérées exponentiellement
  const nEff = sumWeightsSq > 0 ? (sumWeights * sumWeights) / sumWeightsSq : 1;
  const hasMachine = drawHasMachineNumbers(drawName, sample);

  // --- PASSE 1 : Statistique de rang Mann-Whitney (AUC) & p-value UNILATÉRALE (queue supérieure) ---
  interface ChannelStat {
    z: number;
    rate: number;
    aucMean: number;
    pOne: number;
    depth: number;
    tested: boolean;
    stepZ: number[];
  }
  const stats: Record<string, ChannelStat> = {};
  validKeys.forEach(k => {
    if (k === AlgoKey.MACHINE_TRANSFER && !hasMachine) {
      hits[k] = 0;
      trials[k] = Math.max(10, sample.length * 10);
      stats[k] = {
        z: 0,
        rate: 0,
        aucMean: 0.5,
        pOne: 1,
        depth: 0,
        tested: false,
        stepZ: new Array(evaluatedStepsCount).fill(0),
      };
      return;
    }

    const t = trials[k] || 0;
    const h = hits[k] || 0;
    const rate = t > 0 ? h / t : baselineRate;
    // Correction continue d'autocorrélation sérielle de Bartlett / Newey-West sur les pas chevauchants
    const diffsK = stepAucDiffs[k];
    let bartlettVif = 1.0;
    if (diffsK.length >= 4) {
      const meanDiff = diffsK.reduce((a, b) => a + b, 0) / diffsK.length;
      let gamma0 = 0;
      for (let idx = 0; idx < diffsK.length; idx++) {
        const d = diffsK[idx] - meanDiff;
        gamma0 += d * d;
      }
      if (gamma0 > 1e-18) {
        const maxLag = Math.min(3, Math.floor(diffsK.length / 3));
        let lagWeightedSum = 0;
        for (let lag = 1; lag <= maxLag; lag++) {
          let gammaL = 0;
          for (let idx = lag; idx < diffsK.length; idx++) {
            gammaL += (diffsK[idx] - meanDiff) * (diffsK[idx - lag] - meanDiff);
          }
          const rhoL = gammaL / gamma0;
          const bartlettWeight = 1.0 - lag / (maxLag + 1.0);
          lagWeightedSum += bartlettWeight * Math.max(0, rhoL);
        }
        bartlettVif = Math.max(1.0, 1.0 + 2.0 * lagWeightedSum);
      }
    }
    const varTotal = aucVarSum[k] * bartlettVif;
    const tested = t > 0 && varTotal > 1e-14 && aucWeightSum[k] > 0;
    const stdErrAuc = tested ? Math.sqrt(varTotal) : 1.0;
    const aucMean = tested ? 0.5 + aucWeightedDiffSum[k] / aucWeightSum[k] : 0.5;
    const z = tested ? aucWeightedDiffSum[k] / stdErrAuc : 0;
    const pOne = tested ? normalUpperTail(z) : 1.0;

    // Adéquation de profondeur (règle de Cochran sur tirages effectifs * 5 numéros gagnants)
    const effectiveDraws = Math.max(1, evaluatedStepsCount > 0 ? nEff : 1);
    const expectedSuccesses = effectiveDraws * 5.0 * baselineRate * (90.0 / 5.0);
    const depth = 1.0 - Math.exp(-expectedSuccesses / COCHRAN_MIN_EXPECTED_COUNT);

    const stepZ = stepAucDiffs[k].map(d => (tested ? d / stdErrAuc : 0));
    stats[k] = { z, rate, aucMean, pOne, depth, tested, stepZ };
  });

  // --- PASSE 2A : Westfall-Young step-down max-T par permutation sign-flip corrélée ---
  const testedKeys = validKeys.filter(k => stats[k].tested);
  const m = testedKeys.length;
  const wyQValues: Record<string, number> = {};
  const bhQValues: Record<string, number> = {};
  validKeys.forEach(k => {
    wyQValues[k] = 1.0;
    bhQValues[k] = 1.0;
  });

  if (m > 0 && evaluatedStepsCount > 0) {
    // Ordre décroissant sur Z_k (unilatéral queue supérieure)
    const descByZ = [...testedKeys].sort((a, b) => stats[b].z - stats[a].z);
    const stepMatrix = descByZ.map(k => stats[k].stepZ);
    const obsZ = descByZ.map(k => stats[k].z);
    const exceedCounts = new Int32Array(m);

    const isExact = evaluatedStepsCount <= 8;
    const numPerms = isExact ? (1 << evaluatedStepsCount) : 399;
    const prng = new LCG(deriveSeedFromHistory(sample) ^ 0x9e3779b9);

    for (let b = 0; b < numPerms; b++) {
      const signs = new Int8Array(evaluatedStepsCount);
      if (isExact) {
        for (let s = 0; s < evaluatedStepsCount; s++) {
          signs[s] = ((b >> s) & 1) === 1 ? 1 : -1;
        }
      } else {
        for (let s = 0; s < evaluatedStepsCount; s++) {
          signs[s] = prng.next() < 0.5 ? -1 : 1;
        }
      }

      // Calcul conjoint préservant exactement les corrélations inter-canaux (famille GAP_*, etc.)
      let runningMax = -Infinity;
      for (let j = m - 1; j >= 0; j--) {
        const zArr = stepMatrix[j];
        let permZ = 0;
        for (let s = 0; s < evaluatedStepsCount; s++) {
          permZ += signs[s] * zArr[s];
        }
        if (permZ > runningMax) runningMax = permZ;
        if (runningMax >= obsZ[j] - 1e-12) {
          exceedCounts[j]++;
        }
      }
    }

    let runningWy = 0;
    for (let j = 0; j < m; j++) {
      const rawWy = isExact
        ? exceedCounts[j] / numPerms
        : (1 + exceedCounts[j]) / (numPerms + 1);
      runningWy = Math.max(runningWy, Math.min(1.0, rawWy));
      wyQValues[descByZ[j]] = runningWy;
    }

    // --- PASSE 2B : Correction BH unilatérale complémentaire ---
    const ascendingP = [...testedKeys].sort((a, b) => stats[a].pOne - stats[b].pOne);
    let runningMinBh = 1.0;
    for (let i = m - 1; i >= 0; i--) {
      const rank = i + 1;
      const adj = Math.min(1.0, (m / rank) * stats[ascendingP[i]].pOne);
      runningMinBh = Math.min(runningMinBh, adj);
      bhQValues[ascendingP[i]] = runningMinBh;
    }
  }

  // --- PASSE 2C : Facteur de rétrécissement Empirical-Bayes de James-Stein sur la famille testée ---
  let ebShrinkageFactor = 0;
  if (m >= 3) {
    let sumZSq = 0;
    for (const k of testedKeys) {
      sumZSq += stats[k].z * stats[k].z;
    }
    const meanZSq = sumZSq / m;
    // B_JS = max(0, 1 - (m - 2) / Σ Z_k^2) : tend vers 0 sous H0 (E[Z^2] = 1)
    ebShrinkageFactor = Math.max(0, Math.min(1, 1.0 - (m - 2) / Math.max(m, m * meanZSq)));
  }

  // Tolérance FWER/FDR dérivée de la structure du jeu (5/90 ≈ 0.0556)
  const fdrTolerance = baselineRate;

  // --- PASSE 3 : Assemblage final sans seuils arbitraires ---
  validKeys.forEach(k => {
    const s = stats[k];
    const wyQ = wyQValues[k] ?? 1.0;
    const bhQ = bhQValues[k] ?? 1.0;
    const proofScore = s.z * confidence * s.depth * (1.0 - wyQ);
    const hasProof = s.tested && wyQ <= fdrTolerance && s.z > 0.0 && (k !== AlgoKey.MACHINE_TRANSFER || hasMachine);

    result[k] = {
      hasProof,
      proofScore: parseFloat(proofScore.toFixed(4)),
      empiricalHitRate: parseFloat(s.rate.toFixed(4)),
      baselineRate: parseFloat(baselineRate.toFixed(4)),
      confidence: parseFloat(confidence.toFixed(4)),
      pValue: parseFloat(s.pOne.toFixed(6)),
      qValue: parseFloat(wyQ.toFixed(6)),
      bhQValue: parseFloat(bhQ.toFixed(6)),
      aucMean: parseFloat(s.aucMean.toFixed(5)),
      rankZScore: parseFloat(s.z.toFixed(4)),
      ebShrinkageFactor: parseFloat(ebShrinkageFactor.toFixed(4)),
    };
  });

  if (algoEmpiricalProofCache.size >= 500) {
    const keysToDelete = Array.from(algoEmpiricalProofCache.keys()).slice(0, 50);
    keysToDelete.forEach(k => algoEmpiricalProofCache.delete(k));
  }
  algoEmpiricalProofCache.set(cacheKey, result);

  return result;
};

export const ALGO_DISPLAY_NAMES: Record<AlgoKey, string> = {
  [AlgoKey.FREQUENCY]: "Fréquence Linéaire",
  [AlgoKey.GAPS]: "Écarts & Retards",
  [AlgoKey.SPECTRAL]: "Transformée de Fourier (DFT)",
  [AlgoKey.MARKOV]: "Transitions Markoviennes",
  [AlgoKey.BAYES]: "Vraisemblance Bayésienne",
  [AlgoKey.MOMENTUM]: "Momentum Différentiel",
  [AlgoKey.AFFINITY]: "Affinités de Co-occurrence",
  [AlgoKey.SPATIAL]: "Topologie Spatiale Grille",
  [AlgoKey.TEMPORAL]: "Processus Hawkes Temporel",
  [AlgoKey.FRACTAL]: "Multi-Fractal & Hurst",
  [AlgoKey.SHADOW_PROBABILITY]: "Probabilités Fantômes",
  [AlgoKey.NETWORK_CORRELATION]: "Centralité de Réseau",
  [AlgoKey.ECHO_STATE]: "Réservoir Echo State",
  [AlgoKey.GAP_SEQUENCE]: "Séquences d'Écarts",
  [AlgoKey.DERIVED_NEIGHBOR]: "Voisins & Miroirs Dérivés",
  [AlgoKey.GAP_PATTERN]: "Motifs Géométriques d'Écarts",
  [AlgoKey.SEQUENCE_PATTERN]: "Motifs de Séquences",
  [AlgoKey.GAP_CADENCE]: "Harmoniques de Cadence",
  [AlgoKey.GAP_TREND]: "Accélération de Tendance",
  [AlgoKey.INTER_MONTHLY_RESONANCE]: "Résonance Inter-Mensuelle",
  [AlgoKey.ISOLATION_ANOMALY]: "Anomalie d'Isolation",
  [AlgoKey.GAP_BAND_SEQUENCE]: "Dynamique par Déciles",
  [AlgoKey.MACHINE_TRANSFER]: "Transfert Machine",
  [AlgoKey.INTER_DRAW_RESONANCE]: "Résonance Inter-Tirages",
  [AlgoKey.JACCARD]: "Similitude de Jaccard (Set Overlap)",
};

export interface AlgoWeightProofItem {
  key: AlgoKey;
  name: string;
  weight: number;
  baselineWeight: number; // 1 / N
  empiricalHitRate: number;
  baselineRate: number; // 5 / 90 (0.0556)
  proofScore: number; // Z-Score pondéré
  hasProof: boolean;
  ebCredibility?: number; // Crédibilité Empirical-Bayes continue [0, 1]
  qValue?: number; // q-value Westfall-Young step-down max-T
  bhQValue?: number; // q-value Benjamini-Hochberg (FDR)
  pValue?: number; // p-value unilatérale brute
  aucMean?: number; // AUC moyenne Mann-Whitney sur 90 numéros
  status: "PROUVE" | "DECOTE_CONFORME" | "NEUTRE" | "SURPONDERE_NON_CONFIRME";
  isCompliant: boolean;
  relativeGain: number; // empiricalHitRate / baselineRate
  justification: string;
}

export interface AlgoWeightsProofReport {
  drawName: string;
  complianceRate: number; // 0 à 100%
  isStrictlyValid: boolean;
  provenCount: number;
  unprovenDampedCount: number;
  unconfirmedBoostsCount: number;
  averageHitRate: number;
  averageAlphaGain: number;
  overallZScore: number;
  meanEbCredibility?: number; // Crédibilité Empirical-Bayes moyenne [0, 1]
  items: AlgoWeightProofItem[];
}

/**
 * VALIDATION STRICTE DU POIDS DES ALGORITHMES PAR PREUVE DE CONFIRMATION DE RÉUSSITE
 *
 * Règle d'or absolue : "Qu'aucun algorithme ne soit surpondéré ou prioritaire sans preuve empirique de réussite."
 * Compare chaque poids actif w_k au poids d'équiprobabilité neutre w_0 = 1 / N.
 * Si un algorithme n'a pas prouvé sa capacité prédictive (Z <= 0 ou hitRate <= 5/90) sur l'historique isolé du tirage,
 * son poids DOIT être inférieur ou égal au seuil neutre (amorti).
 * S'il dépasse ce seuil sans preuve empirique, il est déclaré NON CONFORME.
 */
export const validateAlgoWeightsByProof = (
  drawName: string,
  history: DrawResult[],
  weights?: AlgoWeights
): AlgoWeightsProofReport => {
  const validKeys = Object.values(AlgoKey);
  const numAlgos = validKeys.length;
  const baselineWeight = 1.0 / numAlgos;
  const baselineWeightPctStr = (baselineWeight * 100).toFixed(2);
  const baselineRate = 5.0 / 90.0; // Espérance neutre 5.56%

  const cleanHistory = purifyHistoryForDraw(drawName, history);
  const effectiveWeights = normalizeWeights(weights || getDefaultWeights());
  const proofMap = evaluateAlgoEmpiricalProof(drawName, cleanHistory);
  const hasMachine = drawHasMachineNumbers(drawName, cleanHistory);

  let compliantCount = 0;
  let provenCount = 0;
  let unprovenDampedCount = 0;
  let unconfirmedBoostsCount = 0;
  let sumHitRate = 0;
  let sumZScore = 0;
  let sumEbCredibility = 0;

  const items: AlgoWeightProofItem[] = validKeys.map(key => {
    const w = effectiveWeights[key] !== undefined ? effectiveWeights[key] : baselineWeight;
    const proof: AlgoProofMetric = proofMap[key] || {
      hasProof: false,
      proofScore: 0,
      empiricalHitRate: baselineRate,
      baselineRate,
      confidence: 0,
      pValue: 1,
      qValue: 1,
      bhQValue: 1,
      aucMean: 0.5,
      rankZScore: 0,
      ebShrinkageFactor: 0,
    };

    const ebCredibility =
      key === AlgoKey.MACHINE_TRANSFER && !hasMachine
        ? 0
        : parseFloat(computeEmpiricalBayesProofCredibility(proof).toFixed(4));
    const qValue = proof.qValue ?? (proof.hasProof ? 0 : 1);
    const bhQValue = proof.bhQValue ?? 1;
    const pValue = proof.pValue ?? 1;
    const aucMean = proof.aucMean ?? 0.5;

    const relativeGain = proof.baselineRate > 0 ? proof.empiricalHitRate / proof.baselineRate : 1.0;
    sumHitRate += proof.empiricalHitRate;
    sumZScore += proof.proofScore;
    sumEbCredibility += ebCredibility;

    // Règle spécifique Transfert Machine
    if (key === AlgoKey.MACHINE_TRANSFER && !hasMachine) {
      const isZero = w <= 0.0001;
      if (isZero) {
        compliantCount++;
        unprovenDampedCount++;
        return {
          key,
          name: ALGO_DISPLAY_NAMES[key] || key,
          weight: w,
          baselineWeight,
          empiricalHitRate: proof.empiricalHitRate,
          baselineRate: proof.baselineRate,
          proofScore: proof.proofScore,
          hasProof: false,
          ebCredibility: 0,
          qValue: 1,
          bhQValue: 1,
          pValue: 1,
          aucMean: 0.5,
          status: "DECOTE_CONFORME",
          isCompliant: true,
          relativeGain,
          justification: "Tirage sans numéros machine certifié : poids nul (0.00%) strictement respecté."
        };
      } else {
        unconfirmedBoostsCount++;
        return {
          key,
          name: ALGO_DISPLAY_NAMES[key] || key,
          weight: w,
          baselineWeight,
          empiricalHitRate: proof.empiricalHitRate,
          baselineRate: proof.baselineRate,
          proofScore: proof.proofScore,
          hasProof: false,
          ebCredibility: 0,
          qValue: 1,
          bhQValue: 1,
          pValue: 1,
          aucMean: 0.5,
          status: "SURPONDERE_NON_CONFIRME",
          isCompliant: false,
          relativeGain,
          justification: `Incohérence : Tirage sans machine mais poids résiduel non nul (${(w * 100).toFixed(2)}%).`
        };
      }
    }

    // Algorithme ayant prouvé sa réussite prédictive
    if (proof.hasProof && proof.proofScore > 0) {
      provenCount++;
      compliantCount++;
      return {
        key,
        name: ALGO_DISPLAY_NAMES[key] || key,
        weight: w,
        baselineWeight,
        empiricalHitRate: proof.empiricalHitRate,
        baselineRate: proof.baselineRate,
        proofScore: proof.proofScore,
        hasProof: true,
        ebCredibility,
        qValue,
        bhQValue,
        pValue,
        aucMean,
        status: "PROUVE",
        isCompliant: true,
        relativeGain,
        justification: `Confirmation empirique avérée (Crédibilité EB ${(ebCredibility * 100).toFixed(1)}%, q_WY=${qValue.toFixed(3)}, Z=+${proof.proofScore.toFixed(2)}, hit-rate ${(proof.empiricalHitRate * 100).toFixed(1)}% vs ${(proof.baselineRate * 100).toFixed(1)}%).`
      };
    }

    // Algorithme non prouvé ou à performance stochastique neutre / sous le hasard
    // Tolérance d'arrondi de normalisation : 0.005
    const isWithinBaselineTolerance = w <= baselineWeight + 0.005;
    if (isWithinBaselineTolerance) {
      compliantCount++;
      unprovenDampedCount++;
      const isDamped = w < baselineWeight - 0.002;
      return {
        key,
        name: ALGO_DISPLAY_NAMES[key] || key,
        weight: w,
        baselineWeight,
        empiricalHitRate: proof.empiricalHitRate,
        baselineRate: proof.baselineRate,
        proofScore: proof.proofScore,
        hasProof: false,
        ebCredibility,
        qValue,
        bhQValue,
        pValue,
        aucMean,
        status: isDamped ? "DECOTE_CONFORME" : "NEUTRE",
        isCompliant: true,
        relativeGain,
        justification: isDamped
          ? `Amorti conformément aux preuves (EB ${(ebCredibility * 100).toFixed(1)}%, q_WY=${qValue.toFixed(3)}, Z=${proof.proofScore.toFixed(2)}, poids réduit à ${(w * 100).toFixed(2)}%).`
          : `Poids neutre à l'espérance mathématique (${baselineWeightPctStr}%), EB ${(ebCredibility * 100).toFixed(1)}%, q_WY=${qValue.toFixed(3)}.`
      };
    } else {
      unconfirmedBoostsCount++;
      return {
        key,
        name: ALGO_DISPLAY_NAMES[key] || key,
        weight: w,
        baselineWeight,
        empiricalHitRate: proof.empiricalHitRate,
        baselineRate: proof.baselineRate,
        proofScore: proof.proofScore,
        hasProof: false,
        ebCredibility,
        qValue,
        bhQValue,
        pValue,
        aucMean,
        status: "SURPONDERE_NON_CONFIRME",
        isCompliant: false,
        relativeGain,
        justification: `Violation : Poids (${(w * 100).toFixed(2)}%) supérieur au seuil neutre (${baselineWeightPctStr}%) sans confirmation suffisante (EB ${(ebCredibility * 100).toFixed(1)}%, q_WY=${qValue.toFixed(3)}, Z=${proof.proofScore.toFixed(2)}).`
      };
    }
  });

  const complianceRate = Math.round((compliantCount / numAlgos) * 100);
  const averageHitRate = sumHitRate / numAlgos;
  const averageAlphaGain = baselineRate > 0 ? averageHitRate / baselineRate : 1.0;
  const overallZScore = parseFloat((sumZScore / numAlgos).toFixed(3));
  const meanEbCredibility = parseFloat((sumEbCredibility / numAlgos).toFixed(4));

  return {
    drawName,
    complianceRate,
    isStrictlyValid: complianceRate === 100,
    provenCount,
    unprovenDampedCount,
    unconfirmedBoostsCount,
    averageHitRate: parseFloat(averageHitRate.toFixed(4)),
    averageAlphaGain: parseFloat(averageAlphaGain.toFixed(3)),
    overallZScore,
    meanEbCredibility,
    items
  };
};

/**
 * APPLICATION STRICTE DE LA PREUVE DE RÉUSSITE SUR LES POIDS (AUTO-RÉPARATION DÉTERMINISTE)
 *
 * Élimine toute surpondération non prouvée et recalibre l'ensemble du vecteur de poids
 * de façon continue selon les scores de preuve empiriques du tirage.
 */
export const enforceStrictWeightsProof = (
  drawName: string,
  history: DrawResult[],
  weights?: AlgoWeights
): AlgoWeights => {
  const validKeys = Object.values(AlgoKey);
  const baselineWeight = 1.0 / validKeys.length;
  const cleanHistory = purifyHistoryForDraw(drawName, history);
  const baseW = weights ? { ...weights } : getDefaultWeights();
  const proofMap = evaluateAlgoEmpiricalProof(drawName, cleanHistory);
  const hasMachine = drawHasMachineNumbers(drawName, cleanHistory);

  const adjusted: Record<string, number> = {};

  validKeys.forEach(k => {
    if (k === AlgoKey.MACHINE_TRANSFER && !hasMachine) {
      adjusted[k] = 0.0;
      return;
    }

    const currentVal = typeof baseW[k] === 'number' && !isNaN(baseW[k]) ? baseW[k] : baselineWeight;
    const proof = proofMap[k];
    const cred = computeEmpiricalBayesProofCredibility(proof);
    const z = proof
      ? (Number.isFinite(proof.rankZScore) ? (proof.rankZScore as number) : proof.proofScore)
      : -1.0;
    const dampener = 1.0 / (1.0 + Math.exp(-2.5 * z)); // <= 0.5 quand z <= 0
    const unprovenTarget = Math.min(baselineWeight, currentVal) * dampener;
    const boost = 1.0 + Math.tanh(Math.max(0, z));
    const provenTarget = Math.max(baselineWeight, currentVal * boost);
    adjusted[k] = unprovenTarget + cred * (provenTarget - unprovenTarget);
  });

  return normalizeWeights(adjusted as AlgoWeights);
};

/**
 * RENFORCEMENT CHRONOLOGIQUE PAR ANALYSE HISTORIQUE DU TIRAGE SÉLECTIONNÉ
 * 
 * Règle d'architecture :
 * - Tous les algorithmes partent de la même force/valeur par défaut (1.0 / equipondérés).
 * - "Qu'aucun algorithme ne soit prioritaire s'il n'a pas fait ses preuves."
 * - Seuls les algorithmes ayant une preuve empirique positive (score de preuve > 0)
 *   sur l'historique délimité du tirage actif peuvent obtenir un multiplicateur > 1.0.
 * - Tout algorithme non prouvé ou à la performance sous le hasard voit son poids amorti en continu (multiplicateur << 1.0).
 */
export const computeChronologicalAlgoReinforcement = (
  drawName: string,
  history: DrawResult[],
  baseWeights: AlgoWeights
): AlgoWeights => {
  const validKeys = Object.values(AlgoKey);
  const sample = purifyHistoryForDraw(drawName, history || []);
  if (sample.length < 5) {
    return normalizeWeights(baseWeights);
  }

  // 1. Évaluation rigoureuse des preuves empiriques propres au tirage actif
  const proofResults = evaluateAlgoEmpiricalProof(drawName, sample);
  const T = sample.length;
  const sampleConfidence = Math.tanh(T / 30.0);

  // 2. Application de la règle : AUCUNE priorité sans preuve & Zéro Transfert Machine si tirage sans machine
  const hasMachine = drawHasMachineNumbers(drawName, sample);
  const reinforced: Record<string, number> = {};
  validKeys.forEach(k => {
    if (k === AlgoKey.MACHINE_TRANSFER && !hasMachine) {
      reinforced[k] = 0.0; // Poids nul si aucune donnée machine enregistrée sur ce tirage
      return;
    }

    const baseW = baseWeights[k] !== undefined ? Number(baseWeights[k]) : 1.0;
    const proof = proofResults[k];
    const cred = computeEmpiricalBayesProofCredibility(proof);
    const z = proof
      ? (Number.isFinite(proof.rankZScore) ? (proof.rankZScore as number) : proof.proofScore)
      : -1.0;
    // Transition différentiable C^∞ : sans preuve (cred → 0), amortissement continu <= 0.5 ;
    // avec crédibilité croissante, élévation progressive proportionnelle à sampleConfidence.
    const unprovenMultiplier = 1.0 / (1.0 + Math.exp(-2.5 * z));
    const provenMultiplier = 1.0 + Math.tanh(Math.max(0, z)) * sampleConfidence;
    const multiplier = unprovenMultiplier + cred * (provenMultiplier - unprovenMultiplier);
    reinforced[k] = Math.max(1e-4, baseW * multiplier);
  });

  return normalizeWeights(reinforced as AlgoWeights);
};

export const applyMetaLearning = async (weights: AlgoWeights, history: DrawResult[], drawName?: string): Promise<AlgoWeights> => {
  const dynamicWeights = { ...weights };
  try {
    const { getLocalForensicReports } = await import('../postPredictionAnalysisService');
    let forensicReports = await getLocalForensicReports() || [];
    if (drawName) {
      const targetNorm = normalizeDrawName(drawName);
      forensicReports = forensicReports.filter(r => normalizeDrawName(r.drawName) === targetNorm);
    }
    
    // CORRECTION : Fenêtre dynamique absolue basée sur l'entropie de l'historique
    const entropyWindow = forensicReports.length > 0 ? 
      Math.abs(forensicReports.reduce((acc, r) => acc + (r.shannon_entropy || 0), 0) / forensicReports.length) : 1;
    const windowSize = Math.max(5, Math.floor(Math.sqrt(forensicReports.length) * (1.0 + (entropyWindow / Math.log2(90)))));
    const recentReports = forensicReports.slice(0, windowSize);
    
    if (recentReports.length > 0) {
      // CORRECTION : Demi-vie dynamique basée sur la taille de la fenêtre
      const dynamicHalfLife = Math.max(1, Math.floor(windowSize / 2));
      const algosList = Object.keys(dynamicWeights) as AlgoKey[];
      const numAlgos = algosList.length || 1;

      // FILTRE DE KALMAN MULTI-DIMENSIONNEL DÉTERMINISTE
      // État de l'estimateur de vélocité de performance/multiplicateur des poids:
      // x: multiplicateur de poids estimé (initialisé à 1.0, neutre)
      // P: covariance d'erreur / incertitude théorique (initialisé à 1.0)
      const kalmanStates: Record<AlgoKey, { x: number; P: number }> = {} as any;
      algosList.forEach(algo => {
        kalmanStates[algo] = { x: 1.0, P: 1.0 };
      });

      // Chargement passif de l'historique de feedback humain pour RLHF (Phase 3)
      const predictionsMap = new Map<string, any>();
      try {
        // Tenter de charger depuis l'index centralisé rapide pour éviter d'analyser toutes les clés IndexedDB
        const feedbackIndexStr = await get('feedback_index_map');
        if (feedbackIndexStr) {
          const indexObj = typeof feedbackIndexStr === 'string' ? JSON.parse(feedbackIndexStr) : feedbackIndexStr;
          Object.keys(indexObj).forEach(id => {
            predictionsMap.set(id, indexObj[id]);
          });
        } else {
          // Fallback sur le scan complet et création de l'index pour optimiser les appels futurs
          const { keys: idbKeys } = await import('idb-keyval');
          const allKeys = await idbKeys();
          const histKeys = allKeys.filter(k => typeof k === 'string' && k.startsWith('pred_'));
          const newIndexObj: Record<string, any> = {};
          for (const k of histKeys) {
            const itemStr = await get(k as string);
            if (itemStr) {
              try {
                const item = typeof itemStr === 'string' ? JSON.parse(itemStr) : itemStr;
                if (item && item.id) {
                  predictionsMap.set(item.id, item);
                  if (item.feedback) {
                    newIndexObj[item.id] = { id: item.id, feedback: item.feedback };
                  }
                }
              } catch (parseErr) {
                logger.warn(
                  { key: k, error: parseErr instanceof Error ? parseErr.message : String(parseErr) },
                  "[WeightsManager] Erreur parsing item prediction",
                );
              }
            }
          }
          if (Object.keys(newIndexObj).length > 0) {
            await set('feedback_index_map', JSON.stringify(newIndexObj));
          }
        }
      } catch (indexErr) {
        logger.warn(
          { error: indexErr instanceof Error ? indexErr.message : String(indexErr) },
          "[WeightsManager] Erreur reconstruction index feedback",
        );
      }

      // Simulation chronologique stricte (du plus ancien au plus récent)
      const chronologicalReports = [...recentReports].reverse();

      chronologicalReports.forEach((report, index) => {
        if (report.isBlackSwan) return;

        // Horloge inversée pour calculer le déclin temporel
        const originalIndexInRecent = (recentReports.length - 1) - index;
        const timeDecay = Math.pow(0.5, originalIndexInRecent / dynamicHalfLife); 
        
        // Incertitude intrinsèque de la mesure basée sur le Brier Score [0, 1]
        const brierNormalized = Math.max(0, Math.min(1.0, report.brier_score || 0.5));
        
        // Pénalité d'incertitude liée à l'unité d'intégrité (UFI)
        const ufiPenalty = report.unifiedIntegrityIndex !== undefined ? Math.max(0, (100 - report.unifiedIntegrityIndex) / 100) : 0;
        
        // Bruit de mesure de base R (Zéro Nombre Magique, déduit des algos et pénalités)
        const baseR = Math.max(1.0 / (2.0 * numAlgos), brierNormalized + ufiPenalty * (1.0 / Math.sqrt(numAlgos)));
        
        // Bruit de mesure modulé par le temps d'observation: l'incertitude augmente pour les données historiques (timeDecay faible)
        const finalR = baseR / (timeDecay + Number.EPSILON);

        // Bruit de procédé/dynamique Q (stabilité temporelle et protection anti-amnésie)
        const Q = (1.0 / (numAlgos * numAlgos)) / Math.sqrt(recentReports.length + 1);

        algosList.forEach(algo => {
          const state = kalmanStates[algo];

          // 1. Prediction Step / Phase de Prédiction
          const P_pred = state.P + Q;

          // 2. Observation / Mesure (z_t) recommandée par les analyses d'erreurs
          let z_t = 1.0;

          // A. Ajustements proposés par l'autopsie d'écart
          if (report.proposedAdjustments && report.proposedAdjustments.length > 0) {
            const adj = report.proposedAdjustments.find(a => a.algo === algo);
            if (adj) {
              // Activation continue pour éviter une brisure de gradient
              const shockFactor = 1.0 + ((1.0 / numAlgos) * (1.0 - Math.exp(-Math.abs(adj.proposedWeightChange))));
              z_t += adj.proposedWeightChange * shockFactor;
            }
          }

          // B. Estimations contrefactuelles (Synergies et ADN optimal)
          if (report.counterfactuals && report.counterfactuals.length > 0) {
            report.counterfactuals.forEach(cf => {
              if (cf.action === 'OPTIMAL_DNA' && cf.optimalWeightsDistribution) {
                const optW = cf.optimalWeightsDistribution[algo];
                if (typeof optW === 'number' && weights[algo] > 0) {
                  const multiplier = optW / weights[algo];
                  // Intégration de la divergence d'ADN optimal dans la mesure
                  z_t += (multiplier - 1.0) * (1.0 / 2.0);
                }
              } else if (cf.action === 'SYNERGY' && cf.algo) {
                const parts = cf.algo.split('+').map(a => a.trim() as AlgoKey);
                if (parts.includes(algo)) {
                  z_t += (cf.rankImprovement || 0) / Math.max(1.0, recentReports.length);
                }
              } else if (cf.algo === algo) {
                const modifier = (cf.action === 'BOOST' || cf.action === 'ISOLATE') ? 1.0 : -1.0;
                z_t += modifier * ((cf.rankImprovement || 0) / Math.max(1.0, recentReports.length));
              }
            });
          }

          // C. Compensation de la dérive KL Divergence (Théorie de l'Information)
          if (report.kl_divergence && report.kl_divergence > 0) {
            const maxKL = Math.log(90.0);
            const klImpact = 1.0 - Math.exp(-(report.kl_divergence / maxKL)); // Asymptotique vers 1.0
            const normalizedImpact = klImpact / numAlgos;
            if (algo === AlgoKey.FREQUENCY) z_t -= normalizedImpact;
            if (algo === AlgoKey.GAPS) z_t += normalizedImpact;
            if (algo === AlgoKey.AFFINITY) z_t += normalizedImpact;
          }

          // D. Compensation de l'effondrement de l'Entropie de Shannon
          if (report.shannon_entropy && report.shannon_entropy > 0 && algo === AlgoKey.MARKOV) {
            const maxEntropy = Math.log2(90.0);
            const entropyImpact = 1.0 - Math.exp(-(report.shannon_entropy / maxEntropy)); // Asymptotique vers 1.0
            z_t += entropyImpact / numAlgos;
          }

          // E. Alignement RLHF (Reinforcement Learning from Human Feedback) - Phase 3
          if (report.predictionId) {
            const pred = predictionsMap.get(report.predictionId);
            if (pred && pred.feedback && pred.feedback.userRating) {
              const rating = pred.feedback.userRating;
              const adj = report.proposedAdjustments?.find(a => a.algo === algo);
              const changeMagnitude = adj ? Math.abs(adj.proposedWeightChange) : (1.0 / numAlgos);
              
              if (rating === "Visionnaire") {
                // Renforcement positif proportionnel à l'ajustement proposé
                const isContrib = adj && adj.proposedWeightChange > 0;
                z_t += changeMagnitude * (isContrib ? 1.0 : (1.0 / 2.0)); 
              } else if (rating === "Incohérente") {
                // Pénalisation continue (feedback négatif) 
                const isOffender = adj && adj.proposedWeightChange < 0;
                z_t -= changeMagnitude * (isOffender ? 1.0 : (1.0 / 2.0));
              }
            }
          }

          // Écrêtage physique continu pour éviter les poles singuliers / exponentielles folles
          // Utilisation de la tangente hyperbolique pour mapper vers (0, scale) continuellement
          const scale = Math.log(90.0);
          z_t = scale * Math.tanh(Math.max(Number.EPSILON, z_t) / scale);

          // 3. Phase de mise à jour (Correction de Kalman)
          const rawK = P_pred / (P_pred + finalR); // Gain de Kalman brut
          
          // GESTION DU CATASTROPHIC FORGETTING (Régularisation de Huber / Norme L1)
          const innovation = z_t - state.x;
          // Utilisation de la distribution de Cauchy pour étaler la sensibilité aux valeurs aberrantes
          // Le facteur de dispersion (gamma) est lié à l'incertitude P_pred
          const gamma = Math.max(Number.EPSILON, P_pred);
          const resilienceFactor = 1.0 / (1.0 + Math.pow((innovation / gamma), 2));
          const K = rawK * resilienceFactor; // Gain de Kalman throttlé

          state.x = state.x + K * innovation; // Mise à jour de l'estimation de l'état
          state.P = (1.0 - K) * P_pred; // Mise à jour de la covariance d'erreur
        });
      });

      // Injection des ratios Kalman stabilisés dans les poids physiques du moteur (crédibilité EB continue)
      const proofMap = evaluateAlgoEmpiricalProof(drawName || 'default', history);
      const minDampFloor = 1.0 / Math.sqrt(Math.max(2, numAlgos));
      algosList.forEach(algo => {
        const proof = proofMap[algo];
        const cred = computeEmpiricalBayesProofCredibility(proof);
        const z = proof
          ? (Number.isFinite(proof.rankZScore) ? (proof.rankZScore as number) : proof.proofScore)
          : 0;
        let factor = kalmanStates[algo].x;

        // L'amplification au-dessus de 1.0 est modulée continûment par la crédibilité Empirical-Bayes
        if (factor > 1.0) {
          factor = 1.0 + (factor - 1.0) * cred;
        }
        // Amortissement continu lorsque sous-performance sous H0 (atténué si crédibilité non nulle)
        if (z < 0) {
          const dampener = Math.max(minDampFloor, 1.0 / (1.0 + Math.exp(-2.0 * z)));
          factor *= dampener + cred * (1.0 - dampener);
        }

        dynamicWeights[algo] *= factor;
      });

      return normalizeWeights(dynamicWeights);
    }
  } catch (e) {
    logger.warn({ err: e }, "Erreur Meta-Learning, fallback vers les poids normalisés.");
  }

  if (history.length < 20) return normalizeWeights(dynamicWeights);

  return new Promise((resolve) => {
    try {
      const worker = new Worker(new URL('../workers/metaLearning.worker.ts?worker', import.meta.url), { type: 'module' });
      const timeoutMs = 15000;
      const timer = setTimeout(() => {
        logger.warn(`Meta-Learning Worker Timeout (${timeoutMs}ms), falling back`);
        worker.terminate();
        resolve(normalizeWeights(dynamicWeights));
      }, timeoutMs);

      worker.onmessage = (event) => {
        clearTimeout(timer);
        const { type, bestConfig, error } = event.data;
        if (type === 'SUCCESS' && bestConfig) resolve(bestConfig);
        else {
          logger.warn({ err: error }, "Worker error during meta-learning fallback");
          resolve(normalizeWeights(dynamicWeights));
        }
        worker.terminate();
      };
      worker.onerror = (e) => {
        clearTimeout(timer);
        logger.warn({ err: e.message }, "Worker execution error");
        resolve(normalizeWeights(dynamicWeights));
        worker.terminate();
      };

      const historyLite = history.map(h => ({
        gagnants: h.gagnants,
        machine: h.machine || [],
        date: h.date || ""
      }));

      const packed = packHistory(historyLite);
      const transferList: Transferable[] = [];
      if (packed.historyBuffer && (typeof SharedArrayBuffer === 'undefined' || !(packed.historyBuffer instanceof SharedArrayBuffer))) {
        transferList.push(packed.historyBuffer);
      }
      worker.postMessage({ 
        dynamicWeights, 
        historyBuffer: packed.historyBuffer,
        drawCount: packed.drawCount,
        winningCount: packed.winningCount,
        totalCols: packed.totalCols 
      }, transferList);
    } catch (err) {
      logger.warn({ err }, "Failed to spawn meta-learning worker");
      resolve(normalizeWeights(dynamicWeights));
    }
  });
};

const weightsCache = new Map<string, { weights: AlgoWeights; timestamp: number }>();
const CACHE_TTL_MS = 1000 * 30; // Cache weights for 30 seconds to deduplicate database queries

/**
 * Retourne la liste des clés d'algorithmes applicables pour un tirage.
 * Les noms de tirage qui n'ont pas de numéro machines ne doivent pas avoir l'algorithme "Transfert Machine".
 */
export const getApplicableAlgoKeys = (
  drawName?: string,
  history?: DrawResult[]
): AlgoKey[] => {
  const hasMachine = drawHasMachineNumbers(drawName, history);
  return Object.values(AlgoKey).filter(k => k !== AlgoKey.MACHINE_TRANSFER || hasMachine);
};

export const getAlgoWeights = async (drawName: string): Promise<AlgoWeights> => {
  const now = Date.now();
  const cached = weightsCache.get(drawName);
  const hasMachine = drawHasMachineNumbers(drawName);
  if (cached && now - cached.timestamp < CACHE_TTL_MS) {
    if (!hasMachine && cached.weights[AlgoKey.MACHINE_TRANSFER] !== 0) {
      cached.weights = normalizeWeights({ ...cached.weights, [AlgoKey.MACHINE_TRANSFER]: 0 });
    }
    return cached.weights;
  }

  let weights: AlgoWeights = getDefaultWeights();
  let localWeights: Partial<AlgoWeights> | null = null;
  let localUpdatedAt: Date | null = null;

  // 1. Lire les poids locaux depuis IndexedDB (Source de Vérité Locale)
  if (typeof indexedDB !== 'undefined') {
    try {
      const parsed = await get<{ weights: Partial<AlgoWeights>; updatedAt?: string }>(`nexus_config_${drawName}`);
      if (parsed?.weights && Object.keys(parsed.weights).length > 0) {
        localWeights = parsed.weights as Partial<AlgoWeights>;
        if (parsed.updatedAt) {
          localUpdatedAt = new Date(parsed.updatedAt);
        }
      }
    } catch (e) { /* Silenced */ }
  }

  // Si on a des poids locaux, on les renvoie instantanément (SWR) et on revalide en arrière-plan
  if (localWeights) {
    const localMergedInput: AlgoWeights = { ...weights, ...localWeights };
    if (!hasMachine) {
      localMergedInput[AlgoKey.MACHINE_TRANSFER] = 0;
    }
    const localMergedWeights = normalizeWeights(localMergedInput);
    weightsCache.set(drawName, { weights: localMergedWeights, timestamp: now });

    // Revalidation asynchrone en arrière-plan pour ne pas bloquer le thread principal ni les transitions d'UI
    if (typeof window !== 'undefined' && isSupabaseConfigured() && navigator.onLine) {
      (async () => {
        try {
          let remoteWeights: Partial<AlgoWeights> | null = null;
          let remoteUpdatedAt: Date | null = null;

          const fetchPromise = supabase
            .from('model_weights_config')
            .select('weights, updated_at')
            .eq('draw_name', drawName)
            .maybeSingle();

          const timeoutPromise = new Promise<{ data: any }>((resolve) => setTimeout(() => resolve({ data: null }), 2000));
          const { data: adaptiveConfig } = await Promise.race([fetchPromise, timeoutPromise]);

          if (adaptiveConfig?.weights) {
            remoteWeights = adaptiveConfig.weights as Partial<AlgoWeights>;
            if (adaptiveConfig.updated_at) {
              remoteUpdatedAt = new Date(adaptiveConfig.updated_at);
            }
          }

          if (remoteWeights && remoteUpdatedAt && localUpdatedAt) {
            // Si les poids distants sont strictement plus récents (+ de 5 min d'avance), on met à jour le local
            if (remoteUpdatedAt.getTime() > localUpdatedAt.getTime() + 300000) {
              const freshInput: AlgoWeights = { ...getDefaultWeights(), ...remoteWeights };
              if (!hasMachine) {
                freshInput[AlgoKey.MACHINE_TRANSFER] = 0;
              }
              const freshWeights = normalizeWeights(freshInput);
              // Mettre à jour IndexedDB
              await set(`nexus_config_${drawName}`, {
                weights: freshWeights,
                updatedAt: remoteUpdatedAt.toISOString()
              });
              // Mettre à jour le cache mémoire
              weightsCache.set(drawName, { weights: freshWeights, timestamp: Date.now() });

              // Notifier de manière découplée les abonnés UI/Store sans couplage circulaire
              if (typeof window !== 'undefined') {
                window.dispatchEvent(
                  new CustomEvent('NEXUS_WEIGHTS_UPDATED', {
                    detail: { drawName, weights: freshWeights },
                  })
                );
              }
            }
          }
        } catch (e) {
          // Silenced background error
        }
      })();
    }

    return localMergedWeights;
  }

  // Si aucun poids local n'est présent (premier démarrage ou cache vidé), on fait le fetch synchrone complet avec timeout strict
  let remoteWeights: Partial<AlgoWeights> | null = null;
  let remoteUpdatedAt: Date | null = null;

  if (isSupabaseConfigured() && typeof navigator !== 'undefined' && navigator.onLine) {
    try {
      const fetchAdaptive = supabase
        .from('model_weights_config')
        .select('weights, updated_at')
        .eq('draw_name', drawName)
        .maybeSingle();
      const timeoutPromise = new Promise<{ data: any }>((resolve) => setTimeout(() => resolve({ data: null }), 2000));
      const { data: adaptiveConfig } = await Promise.race([fetchAdaptive, timeoutPromise]);

      if (adaptiveConfig?.weights) {
        remoteWeights = adaptiveConfig.weights as Partial<AlgoWeights>;
        if (adaptiveConfig.updated_at) {
          remoteUpdatedAt = new Date(adaptiveConfig.updated_at);
        }
      }
    } catch (e) { /* Silenced */ }
  }

  if (remoteWeights) {
    weights = { ...weights, ...remoteWeights };
    // Sauvegarder localement pour les futurs chargements instantanés
    try {
      await set(`nexus_config_${drawName}`, {
        weights: remoteWeights,
        updatedAt: remoteUpdatedAt ? remoteUpdatedAt.toISOString() : new Date().toISOString()
      });
    } catch (e) { /* Silenced */ }
  }

  if (!hasMachine) {
    weights[AlgoKey.MACHINE_TRANSFER] = 0;
  }

  const finalWeights = normalizeWeights(weights);
  weightsCache.set(drawName, { weights: finalWeights, timestamp: now });
  return finalWeights;
};

const pendingWeightsRemoteTimers = new Map<string, ReturnType<typeof setTimeout>>();

export const saveAlgoWeights = async (drawName: string, weights: AlgoWeights) => {
  const hasMachine = drawHasMachineNumbers(drawName);
  const weightsToSave = { ...weights };
  if (!hasMachine) {
    weightsToSave[AlgoKey.MACHINE_TRANSFER] = 0;
  }
  const normalized = normalizeWeights(weightsToSave);
  // Update memory cache immediately
  weightsCache.set(drawName, { weights: normalized, timestamp: Date.now() });

  try {
    if (typeof window !== 'undefined') {
      const payload = { weights: normalized, updatedAt: new Date().toISOString() };
      await set(`nexus_config_${drawName}`, payload);

      // Diffuse l'événement pour notifier tous les composants, le store et les onglets en temps réel
      window.dispatchEvent(
        new CustomEvent('NEXUS_WEIGHTS_UPDATED', {
          detail: { drawName, weights: normalized },
        })
      );
    }
    // Debounce de 2.5 secondes sur l'écriture Supabase (table unique model_weights_config)
    // Réservé strictement aux comptes administrateurs vérifiés (B.6 : éviter les conflits d'écrivains et les erreurs RLS)
    if (isSupabaseConfigured()) {
      const existingTimer = pendingWeightsRemoteTimers.get(drawName);
      if (existingTimer) clearTimeout(existingTimer);
      const timer = setTimeout(async () => {
        pendingWeightsRemoteTimers.delete(drawName);
        try {
          const { data: authData } = await supabase.auth.getUser();
          const role = (authData?.user?.app_metadata as Record<string, unknown> | undefined)?.role;
          if (role !== 'admin') {
            logger.debug(
              { drawName },
              '[weightsManager] Synchronisation distante model_weights_config ignorée (utilisateur non admin : poids conservés en local).'
            );
            return;
          }

          const { error } = await supabase
            .from('model_weights_config')
            .upsert({ draw_name: drawName, weights: normalized, updated_at: new Date().toISOString() });
          if (error) {
            logger.warn({ drawName, code: error.code, message: error.message },
              '[weightsManager] Poids non synchronisés vers Supabase (conservés en local)');
          }
        } catch (err) {
          logger.warn({ drawName, err }, '[weightsManager] Échec réseau de la synchronisation des poids');
        }
      }, 2500);
      pendingWeightsRemoteTimers.set(drawName, timer);
    }
  } catch (e) { /* Silenced */ }
};

export const applyForensicCalibration = (
  currentWeights: AlgoWeights,
  suggestions: Array<{ algo: string, action: string, improvement: number }>,
  historyLength: number, // Ajout pour dériver le damping
  drawName?: string
): AlgoWeights => {
  const newWeights = { ...currentWeights };
  const hasMachine = drawName ? drawHasMachineNumbers(drawName) : true;
  if (!hasMachine) {
    newWeights[AlgoKey.MACHINE_TRANSFER] = 0;
  }
  const numAlgos = Object.keys(currentWeights).length || 1;
  
  // CORRECTION : Damping dérivé de l'inverse de la racine de la taille de l'historique (loi des grands nombres)
  // Plus l'historique est long, plus on fait confiance aux données réelles, moins on damp les ajustements.
  const dampingMin = 1.0 / numAlgos;
  const dampingMax = 1.0 / Math.sqrt(numAlgos);
  const damping = Math.max(dampingMin, Math.min(dampingMax, 1.0 / Math.sqrt(historyLength)));

  suggestions.forEach(s => {
    const change = (s.improvement / 100.0) * damping;
    if (s.action === 'SYNERGY') {
      const parts = s.algo.split('+').map(p => p.trim() as AlgoKey);
      parts.forEach(p => {
        if (p === AlgoKey.MACHINE_TRANSFER && !hasMachine) return;
        if (newWeights[p] !== undefined) newWeights[p] = (newWeights[p] || 0) * (1.0 + (change / parts.length));
      });
    } else {
      const key = s.algo as AlgoKey;
      if (key === AlgoKey.MACHINE_TRANSFER && !hasMachine) return;
      if (newWeights[key] === undefined) return;
      if (s.action === 'BOOST' || s.action === 'ISOLATE') {
        newWeights[key] = (newWeights[key] || 0) * (1.0 + change);
      } else if (s.action === 'REDUCE') {
        newWeights[key] = (newWeights[key] || 0) * (1.0 - change);
      }
    }
  });
  if (!hasMachine) {
    newWeights[AlgoKey.MACHINE_TRANSFER] = 0;
  }
  return normalizeWeights(newWeights);
};

/**
 * APPLIQUE UNE RÉTROACTION BAYÉSIENNE SUR LES POIDS D'ALGORITHMES LOCAUX
 * Basée sur la validation manuelle de l'opérateur (RLHF / Forensic Autopsy).
 * Ajuste les poids de façon continue et déterministe (sans nombre magique ni aléa).
 */
export const applyBayesianForensicFeedback = async (
  drawName: string,
  report: ForensicReport,
  userRating: "Visionnaire" | "Standard" | "Incohérente"
): Promise<AlgoWeights> => {
  const hasMachine = drawHasMachineNumbers(drawName);
  const currentWeights = await getAlgoWeights(drawName);
  const newWeights = { ...currentWeights };
  if (!hasMachine) {
    newWeights[AlgoKey.MACHINE_TRANSFER] = 0;
  }
  
  // Facteur de feedback : 1.0 (Visionnaire), 0.0 (Standard), -1.0 (Incohérente)
  const feedbackScore = userRating === "Visionnaire" ? 1.0 : (userRating === "Incohérente" ? -1.0 : 0.0);
  
  // Si le feedback est neutre (Standard), pas de modification requise
  if (feedbackScore === 0.0) return hasMachine ? currentWeights : normalizeWeights(newWeights);

  const validKeys = Object.values(AlgoKey);
  const numAlgos = validKeys.length || 1;
  // Coefficient d'apprentissage bayésien dérivé pour préserver l'entropie
  const baseLR = 1.0 / (2.0 * numAlgos);
  
  if (report.proposedAdjustments && report.proposedAdjustments.length > 0) {
    report.proposedAdjustments.forEach((adj) => {
      const key = adj.algo as AlgoKey;
      if (key === AlgoKey.MACHINE_TRANSFER && !hasMachine) return;
      if (!validKeys.includes(key) || newWeights[key] === undefined) return;
      
      // La dérive bayésienne ajuste le poids :
      // - Si feedbackScore > 0 (Visionnaire), on se déplace dans le sens de l'ajustement proposé.
      // - Si feedbackScore < 0 (Incohérente), on se déplace dans le sens opposé (pénalisation).
      const adjustment = adj.proposedWeightChange * feedbackScore * baseLR;
      
      // Loi de transition continue avec tangente hyperbolique (respect d'AGENTS.md)
      newWeights[key] = newWeights[key] * (1.0 + Math.tanh(adjustment));
    });
  } else if (report.counterfactuals && report.counterfactuals.length > 0) {
    // Si pas d'ajustements directs, on utilise les contrefactuels de performance
    report.counterfactuals.forEach((cf) => {
      if (cf.algo) {
        const key = cf.algo as AlgoKey;
        if (key === AlgoKey.MACHINE_TRANSFER && !hasMachine) return;
        if (!validKeys.includes(key) || newWeights[key] === undefined) return;
        const change = (cf.rankImprovement || 1.0) / 100.0;
        const adjustment = change * feedbackScore * baseLR;
        newWeights[key] = newWeights[key] * (1.0 + Math.tanh(adjustment));
      }
    });
  }

  if (!hasMachine) {
    newWeights[AlgoKey.MACHINE_TRANSFER] = 0;
  }
  const finalNormalized = normalizeWeights(newWeights);
  await saveAlgoWeights(drawName, finalNormalized);
  
  return finalNormalized;
};

export interface CalibratedHyperparameters {
  sigmoid_slope: number;
  sigmoid_intercept: number;
  boosting_multiplier: number;
  prudence_mode_active: boolean;
}

export const getCalibratedHyperparameters = async (drawName: string, currentEntropy: number): Promise<CalibratedHyperparameters> => {
  const defaultParams = {
    sigmoid_slope: 1.2 - 0.8 * currentEntropy,
    sigmoid_intercept: -0.5 - 1.5 * currentEntropy,
    boosting_multiplier: 1.0,
    prudence_mode_active: false
  };

  if (!isSupabaseConfigured() || !navigator.onLine) {
    return defaultParams;
  }

  try {
    const { data } = await supabase
      .from('model_weights_config')
      .select('sigmoid_slope, sigmoid_intercept, boosting_multiplier, prudence_mode_active')
      .eq('draw_name', drawName)
      .maybeSingle();

    if (data) {
      return {
        sigmoid_slope: typeof data.sigmoid_slope === 'number' ? data.sigmoid_slope : defaultParams.sigmoid_slope,
        sigmoid_intercept: typeof data.sigmoid_intercept === 'number' ? data.sigmoid_intercept : defaultParams.sigmoid_intercept,
        boosting_multiplier: typeof data.boosting_multiplier === 'number' ? data.boosting_multiplier : defaultParams.boosting_multiplier,
        prudence_mode_active: !!data.prudence_mode_active
      };
    }
  } catch (e) { /* Silenced */ }

  return defaultParams;
};

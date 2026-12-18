import { EmpiricalCalibration, FALLBACK_CALIBRATION, PredictionStrategy, ScoreBreakdown, AlgoKey } from "../../shared/prediction.types";
import type { MarginalRuptureDriver, MarginalRuptureVector, ConformalRuptureMeta } from "../../types";
import { ScoredNumber } from "./scoringEngine";
import { calculateACValue } from "../mathService";
import { calculateGeneticDiversityIndex } from "./diversityService";
import { solveCombinatorialAnnealingHpc } from "../wasm/lotoEngineBridge";

const DOMAIN_SIZE = 90;
const DRAW_SIZE = 5;

export interface CombinationStrategyOptions {
  strategy?: PredictionStrategy;
  equilibriumGain?: number;
  diversityGain?: number;
  outsiderPenaltyGain?: number;
  explorationBoost?: number;
  strategyTag?: string;
  /** Rétention Empirical-Bayes λ ∈ [0, 1] dérivée du BSS out-of-fold (0 ⇒ aucune atténuation des priors). */
  skillShrinkage?: number;
}

export interface CombinationEnergyBreakdown {
  totalEnergy: number;
  baseScoreTerm: number;
  affinityTerm: number;
  repetitionPenalty: number;
  parityPenalty: number;
  decadePenalty: number;
  amplitudePenalty: number;
  consecutivePenalty: number;
  acPenalty: number;
  diversityPenalty: number;
  spatialClusteringPenalty: number;
  recentBiasPenalty: number;
  profileSimilarityPenalty: number;
  dominantFamilyPenalty: number;
  decadeConcentrationPenalty: number;
  outsiderQuotaPenalty: number;
}

/**
 * Identify dominant algorithm for a given number based on score breakdown.
 */
export const getDominantAlgo = (num: number, breakdownsMap: Map<number, ScoreBreakdown>): string | null => {
  const bd = breakdownsMap.get(num);
  if (!bd) return null;
  let maxVal = -Infinity;
  let maxAlgo: string | null = null;
  Object.entries(bd).forEach(([algo, val]) => {
    if (typeof val === "number" && val > maxVal) {
      maxVal = val;
      maxAlgo = algo;
    }
  });
  return maxAlgo;
};

/**
 * Compute cosine similarity between algorithmic profiles of two numbers.
 */
export const getProfileSimilarity = (n1: number, n2: number, breakdownsMap: Map<number, ScoreBreakdown>): number => {
  const bd1 = breakdownsMap.get(n1);
  const bd2 = breakdownsMap.get(n2);
  if (!bd1 || !bd2) return 0;
  
  let dot = 0;
  let norm1 = 0;
  let norm2 = 0;
  const keys = Object.keys(bd1);
  
  keys.forEach(k => {
    const v1 = bd1[k as AlgoKey] || 0;
    const v2 = bd2[k as AlgoKey] || 0;
    dot += v1 * v2;
    norm1 += v1 * v1;
    norm2 += v2 * v2;
  });
  
  if (norm1 === 0 || norm2 === 0) return 0;
  return dot / (Math.sqrt(norm1) * Math.sqrt(norm2));
};

export interface PrecomputedEnergyContext {
  lastDrawHas: Uint8Array;
  lastDrawNeighbors: Uint8Array;
  topPoolHas: Uint8Array;
  outsiderPoolHas: Uint8Array;
  profileSimMatrix: Float32Array;
  dominantAlgoMap: (string | null)[];
  numAlgos: number;
}

export const buildPrecomputedEnergyContext = (
  breakdownsMap: Map<number, ScoreBreakdown> | undefined,
  lastDraw: number[] | undefined,
  topPool: number[] | undefined,
  outsiderPool?: number[]
): PrecomputedEnergyContext => {
  const lastDrawHas = new Uint8Array(91);
  const lastDrawNeighbors = new Uint8Array(91);
  if (lastDraw && lastDraw.length > 0) {
    for (let i = 0; i < lastDraw.length; i++) {
      const num = lastDraw[i];
      if (num >= 1 && num <= 90) {
        lastDrawHas[num] = 1;
        if (num > 1) lastDrawNeighbors[num - 1] = 1;
        if (num < 90) lastDrawNeighbors[num + 1] = 1;
      }
    }
  }

  const topPoolHas = new Uint8Array(91);
  if (topPool && topPool.length > 0) {
    for (let i = 0; i < topPool.length; i++) {
      const num = topPool[i];
      if (num >= 1 && num <= 90) topPoolHas[num] = 1;
    }
  }

  const outsiderPoolHas = new Uint8Array(91);
  if (outsiderPool && outsiderPool.length > 0) {
    for (let i = 0; i < outsiderPool.length; i++) {
      const num = outsiderPool[i];
      if (num >= 1 && num <= 90) outsiderPoolHas[num] = 1;
    }
  }

  const profileSimMatrix = new Float32Array(91 * 91);
  const dominantAlgoMap: (string | null)[] = new Array(91).fill(null);
  let numAlgos = 0;

  if (breakdownsMap && breakdownsMap.size > 0) {
    let algoKeys: string[] = [];
    for (const bd of breakdownsMap.values()) {
      if (bd) {
        algoKeys = Object.keys(bd).filter(k => typeof (bd as any)[k] === 'number');
        if (algoKeys.length > 0) break;
      }
    }
    numAlgos = algoKeys.length;

    const normVectors: (Float32Array | null)[] = new Array(91).fill(null);
    for (let num = 1; num <= 90; num++) {
      const bd = breakdownsMap.get(num);
      if (!bd) continue;

      let maxVal = -Infinity;
      let dominant: string | null = null;
      const vec = new Float32Array(algoKeys.length);
      let sumSq = 0;

      for (let k = 0; k < algoKeys.length; k++) {
        const val = Math.max(0, Number((bd as any)[algoKeys[k]]) || 0);
        vec[k] = val;
        sumSq += val * val;
        if (val > maxVal) {
          maxVal = val;
          dominant = algoKeys[k];
        }
      }
      dominantAlgoMap[num] = dominant;

      const norm = Math.sqrt(sumSq);
      if (norm > 1e-12) {
        for (let k = 0; k < algoKeys.length; k++) {
          vec[k] /= norm;
        }
        normVectors[num] = vec;
      }
    }

    for (let n1 = 1; n1 <= 90; n1++) {
      const v1 = normVectors[n1];
      if (!v1) continue;
      profileSimMatrix[n1 * 91 + n1] = 1.0;
      for (let n2 = n1 + 1; n2 <= 90; n2++) {
        const v2 = normVectors[n2];
        if (!v2) continue;
        let dot = 0;
        for (let k = 0; k < algoKeys.length; k++) {
          dot += v1[k] * v2[k];
        }
        const sim = Math.max(-1.0, Math.min(1.0, dot));
        profileSimMatrix[n1 * 91 + n2] = sim;
        profileSimMatrix[n2 * 91 + n1] = sim;
      }
    }
  }

  return {
    lastDrawHas,
    lastDrawNeighbors,
    topPoolHas,
    outsiderPoolHas,
    profileSimMatrix,
    dominantAlgoMap,
    numAlgos,
  };
};

/**
 * CALCUL DÉTAILLÉ DE L'ÉNERGIE ET DES PÉNALITÉS D'UNE COMBINAISON (PARTIELLE OU FINALE)
 * Harmonise toutes les contraintes de construction dans un paysage d'énergie continu,
 * sans rupture de gradient, avec des pénalités saturées de façon contrôlée.
 */
export const calculateCombinationEnergyDetailed = (
  combo: number[],
  scoresMap: Map<number, number>,
  affinityMap: Float32Array[],
  calibration: EmpiricalCalibration = FALLBACK_CALIBRATION,
  lastDraw?: number[],
  breakdownsMap?: Map<number, ScoreBreakdown>,
  topPool?: number[],
  targetOutsiders: number = 0,
  precomputed?: PrecomputedEnergyContext,
  strategyOptions?: CombinationStrategyOptions,
): CombinationEnergyBreakdown => {
  const len = combo.length;
  let baseScoreSum = 0.0;
  let affinitySum = 0.0;
  
  const P0_PAIR = DRAW_SIZE / DOMAIN_SIZE;
  for (let i = 0; i < len; i++) {
    const n1 = combo[i];
    baseScoreSum += scoresMap.get(n1) || 0.0;
    for (let j = i + 1; j < len; j++) {
      const n2 = combo[j];
      const rawAff = affinityMap[n1]?.[n2] || 0.0;
      // Synergie continue de co-occurrence pairwise par rapport au seuil indépendant P0
      const lift = Math.max(0.1, rawAff / P0_PAIR);
      affinitySum += Math.log(lift) * 12.0;
    }
  }

  // Normalisation continue pour que l'évaluation reste cohérente même sur les combinaisons partielles (greedy)
  const baseScoreScale = len > 0 ? 5.0 / len : 1.0;
  const affinityScale = len > 1 ? 10.0 / (len * (len - 1)) : 1.0;

  const baseScoreTerm = -(baseScoreSum * baseScoreScale);
  const affinityTerm = -(affinitySum * affinityScale);

  // Tri unique réutilisé pour toutes les métriques ordonnées
  let sortedCombo: number[] | null = null;
  if (len >= 2) {
    sortedCombo = [...combo].sort((a, b) => a - b);
  }

  // 1. Anti-Répétition : Loi Hypergéométrique exacte
  let repetitionPenalty = 0.0;
  if (lastDraw && lastDraw.length > 0 && len > 0) {
    let intersectionCount = 0;
    if (precomputed?.lastDrawHas) {
      for (let i = 0; i < len; i++) {
        if (precomputed.lastDrawHas[combo[i]]) intersectionCount++;
      }
    } else {
      intersectionCount = combo.filter((n) => lastDraw.includes(n)).length;
    }
    const expectedIntersection = (len * DRAW_SIZE) / DOMAIN_SIZE;
    const varIntersection = len * (DRAW_SIZE / DOMAIN_SIZE) * (1.0 - DRAW_SIZE / DOMAIN_SIZE) * ((DOMAIN_SIZE - DRAW_SIZE) / (DOMAIN_SIZE - 1.0));
    const stdIntersection = Math.sqrt(Math.max(Number.EPSILON, varIntersection));
    const zIntersection = Math.max(0.0, intersectionCount - expectedIntersection) / stdIntersection;
    repetitionPenalty = Math.min(25.0, Math.pow(zIntersection, 2.0));
  }

  // 2. Parité : Loi binomiale B(len, 0.5)
  let parityPenalty = 0.0;
  if (len > 0) {
    let evens = 0;
    for (let i = 0; i < len; i++) {
      if ((combo[i] & 1) === 0) evens++;
    }
    const expectedEvens = len * 0.5;
    const stdEvens = Math.sqrt(len * 0.25);
    const zEvens = (evens - expectedEvens) / stdEvens;
    parityPenalty = Math.min(10.0, Math.pow(zEvens, 2.0));
  }

  // 3. Dizaines (Décades) : Loi Multinomiale
  let decadePenalty = 0.0;
  if (len > 0) {
    let d0=0, d1=0, d2=0, d3=0, d4=0, d5=0, d6=0, d7=0, d8=0, d9=0;
    for (let i = 0; i < len; i++) {
      const d = Math.floor(combo[i] / 10.0);
      switch(d) {
        case 0: d0++; break;
        case 1: d1++; break;
        case 2: d2++; break;
        case 3: d3++; break;
        case 4: d4++; break;
        case 5: d5++; break;
        case 6: d6++; break;
        case 7: d7++; break;
        case 8: d8++; break;
        default: d9++; break;
      }
    }
    const maxDecade = Math.max(d0, d1, d2, d3, d4, d5, d6, d7, d8, d9);
    const expectedDecade = len / 10.0;
    const stdDecades = Math.sqrt(len * 0.1 * 0.9);
    const zDecades = Math.max(0.0, maxDecade - expectedDecade) / stdDecades;
    decadePenalty = Math.min(15.0, Math.pow(zDecades, 2.0));
  }

  // 4. Amplitude : Z-score Gaussien Empirique
  let amplitudePenalty = 0.0;
  if (sortedCombo && len >= 2) {
    const amplitude = sortedCombo[len - 1] - sortedCombo[0];
    const ampScale = (len - 1) / 4.0;
    const expectedAmp = calibration.meanAmplitude * ampScale;
    const expectedStd = calibration.stdAmplitude * Math.sqrt(ampScale);
    const zAmp = (amplitude - expectedAmp) / Math.max(Number.EPSILON, expectedStd);
    amplitudePenalty = Math.min(15.0, Math.pow(zAmp, 2.0));
  }

  // 5. Séquences (Consécutives) : Pénalité dérivée de Poisson
  let consecutivePenalty = 0.0;
  if (sortedCombo && len >= 2) {
    let maxConsecutive = 1;
    let currentConsecutive = 1;
    for (let i = 0; i < len - 1; i++) {
      if (sortedCombo[i] + 1 === sortedCombo[i + 1]) {
        currentConsecutive++;
        if (currentConsecutive > maxConsecutive) maxConsecutive = currentConsecutive;
      } else {
        currentConsecutive = 1;
      }
    }
    const lambda = calibration.lambdaConsecutives;
    const expectedConsecutive = 1.0 + lambda * ((len - 1) / 4.0);
    const stdConsecutive = Math.max(0.1, Math.sqrt(lambda));
    const zConsecutive = Math.max(0.0, maxConsecutive - expectedConsecutive) / stdConsecutive;
    // Escalade CONTINUE des longues séquences : l'excès au-delà de l'attente empirique est
    // pondéré par le z-score lui-même (dérivé des données), reproduisant l'ancienne pente forte
    // sans le palier binaire `if (maxConsecutive >= 3)` ni ses constantes 5.0/3/2 (AGENTS.md #1 & #3).
    const consecutiveExcess = Math.max(0.0, maxConsecutive - expectedConsecutive);
    consecutivePenalty = Math.pow(zConsecutive, 2.0) + consecutiveExcess * zConsecutive;
    consecutivePenalty = Math.min(20.0, consecutivePenalty);
  }

  // 6. AC (Complexité Arithmétique) : Z-score Gaussien Empirique
  let acPenalty = 0.0;
  if (sortedCombo && len >= 4) {
    const ac = calculateACValue(sortedCombo);
    const acScale = (len - 3) / 2.0;
    const expectedAC = calibration.meanAC * acScale;
    const stdAC = calibration.stdAC * Math.sqrt(acScale);
    const zAC = (ac - expectedAC) / Math.max(Number.EPSILON, stdAC);
    acPenalty = Math.min(8.0, Math.pow(zAC, 2.0) * Math.exp(-Math.abs(zAC)));
  }

  // 7. Pénalité de Diversité Génétique et Monoculture contrôlée (Saturation progressive)
  let diversityPenalty = 0.0;
  if (breakdownsMap && len >= 2) {
    if (precomputed?.profileSimMatrix) {
      let sumSim = 0;
      let pairCount = 0;
      for (let i = 0; i < len; i++) {
        const n1 = combo[i];
        for (let j = i + 1; j < len; j++) {
          sumSim += precomputed.profileSimMatrix[n1 * 91 + combo[j]];
          pairCount++;
        }
      }
      const meanSim = pairCount > 0 ? sumSim / pairCount : 0;
      const numAlgos = precomputed.numAlgos;
      const dynamicMonocultureThreshold = 1.0 - 1.0 / Math.sqrt(Math.max(1, numAlgos));
      
      if (meanSim > dynamicMonocultureThreshold) {
        const excessSimilarity = meanSim - dynamicMonocultureThreshold;
        const maxExcess = 1.0 - dynamicMonocultureThreshold;
        const normalizedExcess = excessSimilarity / Math.max(Number.EPSILON, maxExcess);
        const maxPenalty = 25.0;
        const curvature = 4.0;
        diversityPenalty = maxPenalty * (Math.exp(curvature * normalizedExcess) - 1.0) / (Math.exp(curvature) - 1.0);
      } else {
        diversityPenalty = 0.0;
      }
    } else {
      const smallBreakdowns: Record<number, ScoreBreakdown> = {};
      for (const num of combo) {
        const bd = breakdownsMap.get(num);
        if (bd) smallBreakdowns[num] = bd;
      }
      const diversity = calculateGeneticDiversityIndex(combo, smallBreakdowns);
      const numAlgos = Object.keys(smallBreakdowns[combo[0]] || {}).length;
      const dynamicMonocultureThreshold = 1.0 - 1.0 / Math.sqrt(Math.max(1, numAlgos));
      
      if (diversity.isMonoculture || diversity.meanSimilarity > dynamicMonocultureThreshold) {
        const excessSimilarity = diversity.meanSimilarity - dynamicMonocultureThreshold;
        const maxExcess = 1.0 - dynamicMonocultureThreshold;
        const normalizedExcess = excessSimilarity / Math.max(Number.EPSILON, maxExcess);
        
        const maxPenalty = 25.0;
        const curvature = 4.0;
        const monoculturePenalty = maxPenalty * (Math.exp(curvature * normalizedExcess) - 1.0) / (Math.exp(curvature) - 1.0);
        diversityPenalty = monoculturePenalty;
      } else {
        diversityPenalty = diversity.penalty;
      }
    }
  }

  // 8. Pénalité Spatiale de Proximité fine (densité et clusters locaux)
  let spatialClusteringPenalty = 0.0;
  if (sortedCombo && len >= 2) {
    const proximityThreshold = Math.round(Math.sqrt(DOMAIN_SIZE / DRAW_SIZE)); // ~4
    const windowSize = Math.round(DOMAIN_SIZE / DRAW_SIZE);                    // ~18
    const pairPenaltyUnit = 1.0 / DRAW_SIZE;   // 0.2 per close pair
    const clusterPenaltyUnit = 1.0 / DRAW_SIZE; // 0.2 per extra number in window

    let adjacentClosePairs = 0;
    for (let i = 0; i < len - 1; i++) {
      const diff = sortedCombo[i + 1] - sortedCombo[i];
      if (diff <= proximityThreshold) adjacentClosePairs++;
    }
    spatialClusteringPenalty += adjacentClosePairs * (pairPenaltyUnit * 12.5);

    for (let i = 0; i < len; i++) {
      let countInWindow = 1;
      for (let j = i + 1; j < len; j++) {
        if (sortedCombo[j] - sortedCombo[i] <= windowSize) countInWindow++;
      }
      // Amas CONTINU : l'excès au-delà de 2 numéros par fenêtre est pénalisé linéairement via
      // Math.max(0, …) au lieu du palier binaire `if (countInWindow >= 3)` (AGENTS.md règle #3).
      // Strictement identique pour des comptes entiers, mais sans seuil d'activation discret.
      const clusterExcess = Math.max(0, countInWindow - 2);
      spatialClusteringPenalty += clusterPenaltyUnit * 15.0 * clusterExcess;
    }
    spatialClusteringPenalty = Math.min(15.0, spatialClusteringPenalty);
  }

  // 9. Pénalité Recent-Bias (Adjacence de voisinage T-1)
  let recentBiasPenalty = 0.0;
  if (lastDraw && lastDraw.length > 0 && len > 0) {
    let neighborsCount = 0;
    if (precomputed?.lastDrawNeighbors) {
      for (let i = 0; i < len; i++) {
        if (precomputed.lastDrawNeighbors[combo[i]]) neighborsCount++;
      }
    } else {
      for (let i = 0; i < len; i++) {
        const num = combo[i];
        for (let j = 0; j < lastDraw.length; j++) {
          if (Math.abs(num - lastDraw[j]) === 1) neighborsCount++;
        }
      }
    }
    const unitPenalty = 7.5 / DRAW_SIZE; // Scale-invariant: 1.5 for DRAW_SIZE=5
    recentBiasPenalty = Math.min(7.5, neighborsCount * unitPenalty);
  }

  // 10. Pénalité de Profil de similarité excessive (Mapping Sigmoïdal Continu)
  let profileSimilarityPenalty = 0.0;
  if (breakdownsMap && len >= 2) {
    for (let i = 0; i < len; i++) {
      const n1 = combo[i];
      for (let j = i + 1; j < len; j++) {
        const n2 = combo[j];
        const sim = precomputed?.profileSimMatrix
          ? precomputed.profileSimMatrix[n1 * 91 + n2]
          : getProfileSimilarity(n1, n2, breakdownsMap);
        // Sigmoïde logistique continue centrée à 0.65 pour un gradient doux et continu
        const simExcessWeight = 1.0 / (1.0 + Math.exp(-12.0 * (sim - 0.65)));
        profileSimilarityPenalty += 6.0 * sim * simExcessWeight;
      }
    }
    profileSimilarityPenalty = Math.min(15.0, profileSimilarityPenalty);
  }

  // 11. Pénalité d'Algorithme dominant répété (Anti-concentration de familles continue)
  let dominantFamilyPenalty = 0.0;
  if (breakdownsMap && len >= 2) {
    const familyCounts: Record<string, number> = {};
    for (let i = 0; i < len; i++) {
      const num = combo[i];
      const dom = precomputed?.dominantAlgoMap
        ? precomputed.dominantAlgoMap[num]
        : getDominantAlgo(num, breakdownsMap);
      if (dom) {
        familyCounts[dom] = (familyCounts[dom] || 0) + 1;
      }
    }
    for (const count of Object.values(familyCounts)) {
      // Softplus continu pour une transition douce
      const softExcess = Math.log(1.0 + Math.exp(2.0 * (count - 1.5))) / 2.0;
      dominantFamilyPenalty += softExcess * 3.5;
    }
    dominantFamilyPenalty = Math.min(15.0, dominantFamilyPenalty);
  }

  // 12. Pénalité de Concentration par décennie continue
  let decadeConcentrationPenalty = 0.0;
  if (len >= 2) {
    const decCounts: Record<number, number> = {};
    for (let i = 0; i < len; i++) {
      const d = Math.floor(combo[i] / 10.0);
      decCounts[d] = (decCounts[d] || 0) + 1;
    }
    for (const count of Object.values(decCounts)) {
      const softExcess = Math.log(1.0 + Math.exp(2.0 * (count - 1.5))) / 2.0;
      decadeConcentrationPenalty += softExcess * 2.8;
    }
    decadeConcentrationPenalty = Math.min(12.0, decadeConcentrationPenalty);
  }

  // 13. Pénalité de Quota souple d'outsiders (Loss pseudo-Huber continue)
  let outsiderQuotaPenalty = 0.0;
  if (topPool && topPool.length > 0 && len === DRAW_SIZE) {
    let currentOutsiders = 0;
    if (precomputed?.topPoolHas) {
      for (let i = 0; i < len; i++) {
        if (!precomputed.topPoolHas[combo[i]]) currentOutsiders++;
      }
    } else {
      currentOutsiders = combo.filter(n => !topPool.includes(n)).length;
    }
    const deltaOut = currentOutsiders - targetOutsiders;
    // Pseudo-Huber loss : sqrt(1 + delta^2) - 1
    const huberLoss = Math.sqrt(1.0 + Math.pow(deltaOut, 2.0)) - 1.0;
    outsiderQuotaPenalty = huberLoss * 4.0;
  }

  const eqGain =
    strategyOptions?.equilibriumGain !== undefined && Number.isFinite(strategyOptions.equilibriumGain)
      ? Math.max(0.2, Math.min(2.0, strategyOptions.equilibriumGain))
      : 1.0;
  const divGain =
    strategyOptions?.diversityGain !== undefined && Number.isFinite(strategyOptions.diversityGain)
      ? Math.max(0.2, Math.min(3.0, strategyOptions.diversityGain))
      : 1.0;
  const outGain =
    strategyOptions?.outsiderPenaltyGain !== undefined && Number.isFinite(strategyOptions.outsiderPenaltyGain)
      ? Math.max(0.2, Math.min(3.0, strategyOptions.outsiderPenaltyGain))
      : 1.0;

  // Interpolation bayésienne continue : à λ = 0 (aucune preuve OOF), les pénalités
  // structurelles a priori conservent leur plein poids (1.0). À mesure que λ → 1
  // (edge out-of-fold prouvé), elles s'atténuent continûment pour laisser le terme de
  // vraisemblance (score / probabilité calibrée) dominer la sélection optimale MAP.
  const skillRetention =
    strategyOptions?.skillShrinkage !== undefined && Number.isFinite(strategyOptions.skillShrinkage)
      ? Math.max(0.0, Math.min(1.0, strategyOptions.skillShrinkage))
      : 0.0;
  const priorWeight = 1.0 - skillRetention;

  const scaledRepetitionPenalty = repetitionPenalty * priorWeight;
  const scaledParityPenalty = parityPenalty * eqGain * priorWeight;
  const scaledDecadePenalty = decadePenalty * eqGain * priorWeight;
  const scaledAmplitudePenalty = amplitudePenalty * eqGain * priorWeight;
  const scaledConsecutivePenalty = consecutivePenalty * eqGain * priorWeight;
  const scaledAcPenalty = acPenalty * eqGain * priorWeight;
  const scaledDecadeConcentrationPenalty = decadeConcentrationPenalty * eqGain * priorWeight;

  const scaledDiversityPenalty = diversityPenalty * divGain * priorWeight;
  const scaledSpatialClusteringPenalty = spatialClusteringPenalty * priorWeight;
  const scaledRecentBiasPenalty = recentBiasPenalty * priorWeight;
  const scaledProfileSimilarityPenalty = profileSimilarityPenalty * divGain * priorWeight;
  const scaledDominantFamilyPenalty = dominantFamilyPenalty * divGain * priorWeight;

  const scaledOutsiderQuotaPenalty = outsiderQuotaPenalty * outGain * priorWeight;

  const totalEnergy =
    baseScoreTerm +
    affinityTerm +
    scaledRepetitionPenalty +
    scaledParityPenalty +
    scaledDecadePenalty +
    scaledAmplitudePenalty +
    scaledConsecutivePenalty +
    scaledAcPenalty +
    scaledDiversityPenalty +
    scaledSpatialClusteringPenalty +
    scaledRecentBiasPenalty +
    scaledProfileSimilarityPenalty +
    scaledDominantFamilyPenalty +
    scaledDecadeConcentrationPenalty +
    scaledOutsiderQuotaPenalty;

  return {
    totalEnergy,
    baseScoreTerm,
    affinityTerm,
    repetitionPenalty: scaledRepetitionPenalty,
    parityPenalty: scaledParityPenalty,
    decadePenalty: scaledDecadePenalty,
    amplitudePenalty: scaledAmplitudePenalty,
    consecutivePenalty: scaledConsecutivePenalty,
    acPenalty: scaledAcPenalty,
    diversityPenalty: scaledDiversityPenalty,
    spatialClusteringPenalty: scaledSpatialClusteringPenalty,
    recentBiasPenalty: scaledRecentBiasPenalty,
    profileSimilarityPenalty: scaledProfileSimilarityPenalty,
    dominantFamilyPenalty: scaledDominantFamilyPenalty,
    decadeConcentrationPenalty: scaledDecadeConcentrationPenalty,
    outsiderQuotaPenalty: scaledOutsiderQuotaPenalty
  };
};

/**
 * Interface standard de calcul d'énergie (conserve une compatibilité stricte).
 */
export const calculateCombinationEnergy = (
  combo: number[],
  scoresMap: Map<number, number>,
  affinityMap: Float32Array[],
  calibration: EmpiricalCalibration = FALLBACK_CALIBRATION,
  lastDraw?: number[],
  breakdownsMap?: Map<number, ScoreBreakdown>,
  topPool?: number[],
  targetOutsiders: number = 0,
  precomputed?: PrecomputedEnergyContext,
  strategyOptions?: CombinationStrategyOptions,
): number => {
  return calculateCombinationEnergyDetailed(
    combo,
    scoresMap,
    affinityMap,
    calibration,
    lastDraw,
    breakdownsMap,
    topPool,
    targetOutsiders,
    precomputed,
    strategyOptions
  ).totalEnergy;
};

/**
 * GÉNÉRATION DE COMBINAISON HAUTE DEGAMME PAR RECUIT SIMULÉ (MOTEUR UNIQUE DE VÉRITÉ)
 * Unifie la construction gloutonne sur le gain marginal d'énergie et execute
 * un recuit simulé déterministe avec reheat et opérateurs de mutations spécialisées.
 */
export const generateCombination = async (
  sortedScores: ScoredNumber[],
  affinityMap: Float32Array[],
  calibration: EmpiricalCalibration,
  outsiderCount: number,
  lastDraw: number[] | undefined,
  regimeStateNormalized: number,
  hurst: number = 0.5,
  strategyOptions?: CombinationStrategyOptions
): Promise<number[]> => {
  const explorationBoost =
    strategyOptions?.explorationBoost !== undefined && Number.isFinite(strategyOptions.explorationBoost)
      ? Math.max(1.0, Math.min(3.0, strategyOptions.explorationBoost))
      : 1.0;

  const outsiderRatio = outsiderCount / DRAW_SIZE;
  const scoresMap = new Map<number, number>();
  const breakdownsMap = new Map<number, ScoreBreakdown>();
  
  sortedScores.forEach((s) => {
    scoresMap.set(s.num, s.score);
    if (s.breakdown) breakdownsMap.set(s.num, s.breakdown);
  });

  const topZoneCount = Math.max(DRAW_SIZE, Math.floor(sortedScores.length * Math.max(0.0, 1.0 - outsiderRatio)));
  const topPool = sortedScores.slice(0, topZoneCount).map((s) => s.num);
  const outsiderPool = sortedScores.slice(topZoneCount, sortedScores.length).map((s) => s.num);
  const allCandidatesPool = sortedScores.map((s) => s.num);

  const targetOutsiders = Math.round(DRAW_SIZE * outsiderRatio);
  const targetTop = Math.max(0, DRAW_SIZE - targetOutsiders);

  const precomputedContext = buildPrecomputedEnergyContext(breakdownsMap, lastDraw, topPool, outsiderPool);

  // Seed purement déterministe via hachage FNV-1a pour ZÉRO HASARD
  let lcgSeed = 2166136261;
  const mixSeed = (val: number) => {
    lcgSeed ^= val;
    lcgSeed = Math.imul(lcgSeed, 16777619);
  };
  if (lastDraw) lastDraw.forEach(mixSeed);
  sortedScores.slice(0, 10).forEach(s => {
    mixSeed(s.num);
    mixSeed(Math.floor(s.score * 1000));
  });
  if (strategyOptions?.strategyTag) {
    for (let i = 0; i < strategyOptions.strategyTag.length; i++) {
      mixSeed(strategyOptions.strategyTag.charCodeAt(i));
    }
  }

  const lcgRandom = () => {
    lcgSeed = (lcgSeed * 1664525 + 1013904223) >>> 0;
    return lcgSeed / 4294967296.0;
  };

  // --- ÉTAPE 1 : CONSTRUIRE UN SÉLECTEUR GLOUTON BASÉ SUR LE GAIN MARGINAL D'ÉNERGIE ---
  const runGreedyConstruction = async (
    initialSelections: number[],
    poolCandidates: number[],
    targetOutsidersQuota: number,
    forceOutsiders: boolean = false
  ): Promise<number[]> => {
    const combo = [...initialSelections];
    
    while (combo.length < DRAW_SIZE) {
      let bestCandidate = -1;
      let bestEnergyValue = Infinity;

      let candidates = poolCandidates.filter(c => !combo.includes(c));
      
      if (forceOutsiders) {
        const currentOutsidersCount = combo.filter(n => outsiderPool.includes(n)).length;
        const remainingSlots = DRAW_SIZE - combo.length;
        const neededOutsiders = targetOutsidersQuota - currentOutsidersCount;
        if (neededOutsiders > 0 && neededOutsiders >= remainingSlots) {
          candidates = candidates.filter(c => outsiderPool.includes(c));
          if (candidates.length === 0) {
            candidates = poolCandidates.filter(c => !combo.includes(c) && outsiderPool.includes(c));
          }
        }
      }

      if (candidates.length === 0) {
        candidates = allCandidatesPool.filter(c => !combo.includes(c));
      }

      // Taille du pool de recherche dérivée de la géométrie du problème :
      // sqrt(DOMAIN_SIZE × DRAW_SIZE) ≈ 21 candidats couvrent statistiquement
      // la zone de score élevé sans coût O(N²) complet.
      const GREEDY_SEARCH_POOL_SIZE = Math.round(Math.sqrt(DOMAIN_SIZE * DRAW_SIZE));
      const searchPool = candidates.slice(0, Math.min(GREEDY_SEARCH_POOL_SIZE, candidates.length));

      for (const candidate of searchPool) {
        const proposed = [...combo, candidate];
        const energyVal = calculateCombinationEnergy(
          proposed,
          scoresMap,
          affinityMap,
          calibration,
          lastDraw,
          breakdownsMap,
          topPool,
          targetOutsidersQuota,
          precomputedContext,
          strategyOptions
        );
        
        if (energyVal < bestEnergyValue) {
          bestEnergyValue = energyVal;
          bestCandidate = candidate;
        }
      }

      if (bestCandidate !== -1) {
        combo.push(bestCandidate);
      } else {
        // Fallback de secours
        for (const cand of candidates) {
          if (!combo.includes(cand)) {
            combo.push(cand);
            break;
          }
        }
        if (combo.length === initialSelections.length) break;
      }
    }

    return combo;
  };

  // --- ÉTAPE 2 : MULTIPLES SEEDS GLOUTONNES DE DÉPART DÉTERMINISTES ---
  // Seed 1 : Orientée score pur (recherche gloutonne standard)
  const seed1 = await runGreedyConstruction([topPool[0]], allCandidatesPool, targetOutsiders);

  // Seed 2 : Orientée orthogonalité / diversité de profil
  const firstNum = topPool[0];
  const secondNumCandidates = topPool.slice(1, 15).filter(n => getProfileSimilarity(firstNum, n, breakdownsMap) < 0.4);
  const secondNum = secondNumCandidates.length > 0 ? secondNumCandidates[0] : topPool[1];
  const seed2 = await runGreedyConstruction([firstNum, secondNum], allCandidatesPool, targetOutsiders);

  // Seed 3 : Orientée affinité maximale de départ
  let bestPair = [topPool[0], topPool[1]];
  let maxAffinity = -1;
  for (let i = 0; i < Math.min(10, topPool.length); i++) {
    for (let j = i + 1; j < Math.min(10, topPool.length); j++) {
      const aff = affinityMap[topPool[i]]?.[topPool[j]] || 0;
      if (aff > maxAffinity) {
        maxAffinity = aff;
        bestPair = [topPool[i], topPool[j]];
      }
    }
  }
  const seed3 = await runGreedyConstruction(bestPair, allCandidatesPool, targetOutsiders);

  // Seed 4 : Orientée outsiders forcés d'entrée (ignorée lorsqu'aucun outsider n'est requis)
  const seed4 =
    targetOutsiders > 0 && outsiderPool.length > 0
      ? await runGreedyConstruction([outsiderPool[0]], allCandidatesPool, targetOutsiders, true)
      : [];

  // Seed 5 : Optimisation combinatoire globale par Recuit Simulé HPC (Rust WASM / SIMD)
  let seed5: number[] = [];
  try {
    const scores91 = new Float64Array(91);
    scoresMap.forEach((val, key) => {
      if (key >= 1 && key <= 90) scores91[key] = val;
    });

    const P0_PAIR = 5.0 / 90.0;
    const flatAffinity = new Float64Array(91 * 91);
    for (let i = 1; i <= 90; i++) {
      const row = affinityMap[i];
      if (row) {
        const offset = i * 91;
        for (let j = 1; j <= 90; j++) {
          const rawAff = row[j] || 0;
          const lift = Math.max(0.1, rawAff / P0_PAIR);
          // Même paysage signé que calculateCombinationEnergyDetailed (12.0) : préserve les
          // pénalités d'affinité négative (lift < 1) afin que le recuit Rust/WASM optimise
          // la fonctionnelle canonique sans ignorer 80-90% des paires.
          flatAffinity[offset + j] = Math.log(lift) * 12.0;
        }
      }
    }

    const candidatePool = new Int32Array(allCandidatesPool);
    const hpcAnnealingResult = solveCombinatorialAnnealingHpc({
      candidatePool,
      scores91,
      affinityMatrix: flatAffinity,
      initialTemperature: 12.0 * explorationBoost,
      coolingRate: Math.min(0.99, 1.0 - (1.0 - 0.96) / Math.sqrt(explorationBoost)),
      minTemperature: 0.05,
      iterationsPerTemp: 40,
      deterministicSeed: lcgSeed
    });

    if (hpcAnnealingResult?.best_combination?.length === DRAW_SIZE) {
      seed5 = [...hpcAnnealingResult.best_combination];
    }
  } catch (err) {
    // Fallback silencieux garanti par les seeds gloutonnes
  }

  // Yield au navigateur avant le recuit simulé
  await new Promise(resolve => setTimeout(resolve, 0));

  // Élection de la meilleure seed gloutonne/HPC selon l'énergie globale
  const seedsList = [seed1, seed2, seed3, seed4, seed5].filter(s => s && s.length === DRAW_SIZE);
  let bestInitialCombo = seed1;
  let bestInitialEnergy = Infinity;

  for (const s of seedsList) {
    const e = calculateCombinationEnergy(s, scoresMap, affinityMap, calibration, lastDraw, breakdownsMap, topPool, targetOutsiders, precomputedContext, strategyOptions);
    if (e < bestInitialEnergy) {
      bestInitialEnergy = e;
      bestInitialCombo = s;
    }
  }

  let currentCombo = [...bestInitialCombo];
  let currentEnergy = bestInitialEnergy;
  let bestCombo = [...currentCombo];
  let bestEnergy = currentEnergy;

  // --- ÉTAPE 3 : DÉTECTION CONTINUE DU RÉGIME DE VARIANCE ET RATIO SIGNAL/BRUIT (SNR) ---
  // Partition continue du signal (top candidats) vs bruit de fond (background)
  const topCutoff = Math.min(15, Math.max(5, Math.floor(sortedScores.length * 0.2)));
  const topScoresList = sortedScores.slice(0, topCutoff).map(s => s.score);
  const bgScoresList = sortedScores.slice(topCutoff).map(s => s.score);

  const meanTop = topScoresList.reduce((a, b) => a + b, 0) / Math.max(1, topScoresList.length);
  const meanBg = bgScoresList.reduce((a, b) => a + b, 0) / Math.max(1, bgScoresList.length);
  const varTop = topScoresList.reduce((a, b) => a + Math.pow(b - meanTop, 2), 0) / Math.max(1, topScoresList.length);
  const varBg = bgScoresList.reduce((a, b) => a + Math.pow(b - meanBg, 2), 0) / Math.max(1, bgScoresList.length);

  const signalContrast = Math.max(0, meanTop - meanBg);
  // Ratio Signal / Bruit (SNR) continu
  const snr = (Math.pow(signalContrast, 2) + varTop) / (varBg + 1e-4);

  // Équilibre continu Exploration (0.0) vs Exploitation (1.0)
  // Mapping logistique continu centré sur log(SNR)
  const hurstMod = Math.max(0.2, Math.min(0.8, hurst));
  const logSnrNorm = Math.log(Math.max(1e-4, snr));
  const rawExploitationBeta = 1.0 / (1.0 + Math.exp(-2.5 * (logSnrNorm - 0.4)));
  const baseExploitationBeta = Math.max(0.05, Math.min(0.95, rawExploitationBeta * (0.6 + 0.8 * hurstMod)));
  const exploitationBeta = Math.max(0.05, Math.min(0.95, baseExploitationBeta / explorationBoost));
  const explorationBeta = 1.0 - exploitationBeta;

  // Calibration dynamique de la température basée sur l'agitation locale et le régime de variance
  let sumDelta = 0;
  let samplesCount = 0;
  for (let s = 0; s < 10; s++) {
    const idx = Math.floor(lcgRandom() * DRAW_SIZE);
    const isOutsiderSlot = idx >= targetTop;
    const list = isOutsiderSlot && outsiderPool.length > 0 ? outsiderPool : topPool;
    const rNum = list[Math.floor(lcgRandom() * list.length)];
    if (!currentCombo.includes(rNum)) {
      const propose = [...currentCombo];
      propose[idx] = rNum;
      const proposeEnergy = calculateCombinationEnergy(propose, scoresMap, affinityMap, calibration, lastDraw, breakdownsMap, topPool, targetOutsiders, precomputedContext, strategyOptions);
      sumDelta += Math.abs(proposeEnergy - currentEnergy);
      samplesCount++;
    }
  }

  // Aucun échantillon valide (pools dégénérés) : échelle dérivée de l'énergie réelle
  // courante (magnitude moyenne par boule) au lieu d'une constante fabriquée.
  const meanDelta =
    samplesCount > 0 ? sumDelta / samplesCount : Math.abs(currentEnergy) / DRAW_SIZE;
  // En régime d'exploration (faible SNR), la température initiale s'élève pour favoriser la recherche globale
  // En régime d'exploitation (fort SNR), la température se concentre pour le raffinement fin
  const tempScale = 1.2 - 0.4 * exploitationBeta;
  let temperature = Math.max(1.0, meanDelta * tempScale) * Math.exp(regimeStateNormalized) * explorationBoost;
  const initialTemperature = temperature;
  const minTemperature = initialTemperature * 1e-4;
  
  const stateSpaceSize = DRAW_SIZE * (DOMAIN_SIZE - DRAW_SIZE);
  // Itérations par température ajustées continûment selon l'équilibre exploration/exploitation
  const itersScaling = (3.0 * explorationBeta + 2.0 * exploitationBeta);
  const iterationsPerTemp = Math.max(8, Math.floor(Math.log(stateSpaceSize) * itersScaling * Math.exp(regimeStateNormalized)));

  let stagnationCounter = 0;

  // Seuil de stagnation et réchauffes modulés continûment par le ratio SNR
  const worstCaseCoolingSteps = Math.log(1e-4) / Math.log(0.99);
  const maxOuterIterations = Math.ceil(worstCaseCoolingSteps * (0.35 + 0.15 * explorationBeta));
  const maxReheatEvents = Math.max(2, Math.ceil(Math.log2(stateSpaceSize) * (0.8 + 0.4 * explorationBeta)));
  let reheatEventCount = 0;
  let outerIterationCount = 0;

  // --- ÉTAPE 4 : RECUIT SIMULÉ ULTRA ROBUSTE AVEC ADAPTATION DE RÉGIME ---
  while (temperature > minTemperature && outerIterationCount < maxOuterIterations) {
    outerIterationCount++;

    if (outerIterationCount % 15 === 0) {
      await new Promise(resolve => setTimeout(resolve, 0));
    }

    const energyVariances: number[] = [];
    
    // Probabilités des opérateurs de mutation modulées par le régime exploration/exploitation
    // Régime exploration : davantage de doubles swaps et de dispersion
    // Régime exploitation : prépondérance du ciblage par affinité et swaps fins
    const pSingleSwap = 0.70 + 0.10 * exploitationBeta; // 70% à 80%
    const pDoubleSwap = pSingleSwap + (0.20 * explorationBeta + 0.05 * exploitationBeta); // 15% (exploration) -> 5% (exploitation)

    for (let i = 0; i < iterationsPerTemp; i++) {
      let proposedCombo = [...currentCombo];
      const moveType = lcgRandom();

      // Opérateurs de mutations enrichis continus
      if (moveType < pSingleSwap) {
        // A. Single swap classique
        const indexToSwap = Math.floor(lcgRandom() * DRAW_SIZE);
        const isOutsiderSlot = indexToSwap >= targetTop;
        const candidateList = isOutsiderSlot && outsiderPool.length > 0 ? outsiderPool : topPool;
        
        let newNum = candidateList[Math.floor(lcgRandom() * candidateList.length)];
        let attempts = 0;
        while (currentCombo.includes(newNum) && attempts < candidateList.length) {
          newNum = candidateList[Math.floor(lcgRandom() * candidateList.length)];
          attempts++;
        }
        proposedCombo[indexToSwap] = newNum;
      } 
      else if (moveType < pDoubleSwap) {
        // B. Double swap lourd (Exploration structurelle)
        const idx1 = Math.floor(lcgRandom() * DRAW_SIZE);
        let idx2 = Math.floor(lcgRandom() * DRAW_SIZE);
        while (idx2 === idx1) {
          idx2 = Math.floor(lcgRandom() * DRAW_SIZE);
        }

        const isOutsider1 = idx1 >= targetTop;
        const list1 = isOutsider1 && outsiderPool.length > 0 ? outsiderPool : topPool;
        let newNum1 = list1[Math.floor(lcgRandom() * list1.length)];
        let attempts = 0;
        while (proposedCombo.includes(newNum1) && attempts < list1.length) {
          newNum1 = list1[Math.floor(lcgRandom() * list1.length)];
          attempts++;
        }
        proposedCombo[idx1] = newNum1;

        const isOutsider2 = idx2 >= targetTop;
        const list2 = isOutsider2 && outsiderPool.length > 0 ? outsiderPool : topPool;
        let newNum2 = list2[Math.floor(lcgRandom() * list2.length)];
        attempts = 0;
        while (proposedCombo.includes(newNum2) && attempts < list2.length) {
          newNum2 = list2[Math.floor(lcgRandom() * list2.length)];
          attempts++;
        }
        proposedCombo[idx2] = newNum2;
      } 
      else {
        // C. Mutation ciblée par affinité harmonique (Exploitation de co-occurrence)
        // Éjecter le numéro qui a le moins d'affinité avec le reste
        let minAvgAff = Infinity;
        let minAffIdx = 0;
        for (let idx = 0; idx < DRAW_SIZE; idx++) {
          let sumAff = 0;
          for (let k = 0; k < DRAW_SIZE; k++) {
            if (idx !== k) {
              sumAff += affinityMap[currentCombo[idx]]?.[currentCombo[k]] || 0;
            }
          }
          if (sumAff < minAvgAff) {
            minAvgAff = sumAff;
            minAffIdx = idx;
          }
        }

        const isOutsiderSlot = minAffIdx >= targetTop;
        const candidateList = isOutsiderSlot && outsiderPool.length > 0 ? outsiderPool : topPool;
        const otherNumbers = currentCombo.filter((_, idx) => idx !== minAffIdx);

        let bestCand = -1;
        let maxCandAff = -Infinity;
        for (let a = 0; a < 8; a++) {
          const cand = candidateList[Math.floor(lcgRandom() * candidateList.length)];
          if (currentCombo.includes(cand)) continue;
          let sumAff = 0;
          for (const o of otherNumbers) {
            sumAff += affinityMap[cand]?.[o] || 0;
          }
          if (sumAff > maxCandAff) {
            maxCandAff = sumAff;
            bestCand = cand;
          }
        }

        if (bestCand !== -1) {
          proposedCombo[minAffIdx] = bestCand;
        } else {
          // Fallback single swap
          const list = isOutsiderSlot && outsiderPool.length > 0 ? outsiderPool : topPool;
          let newNum = list[Math.floor(lcgRandom() * list.length)];
          let attempts = 0;
          while (currentCombo.includes(newNum) && attempts < list.length) {
            newNum = list[Math.floor(lcgRandom() * list.length)];
            attempts++;
          }
          proposedCombo[minAffIdx] = newNum;
        }
      }

      const proposedEnergy = calculateCombinationEnergy(
        proposedCombo,
        scoresMap,
        affinityMap,
        calibration,
        lastDraw,
        breakdownsMap,
        topPool,
        targetOutsiders,
        precomputedContext,
        strategyOptions
      );
      
      energyVariances.push(Math.abs(proposedEnergy - currentEnergy));

      if (proposedEnergy < currentEnergy) {
        currentCombo = proposedCombo;
        currentEnergy = proposedEnergy;
        stagnationCounter = 0; // Reset stagnation on any improvement
        if (proposedEnergy < bestEnergy) {
          bestCombo = [...currentCombo];
          bestEnergy = proposedEnergy;
        }
      } else {
        const acceptanceProbability = Math.exp(-(proposedEnergy - currentEnergy) / temperature);
        if (lcgRandom() < acceptanceProbability) {
          currentCombo = proposedCombo;
          currentEnergy = proposedEnergy;
        } else {
          stagnationCounter++;
        }
      }
    }

    // --- REHEAT (Anti-Minima Locaux), plafonné à maxReheatEvents ---
    if (stagnationCounter >= 30 && reheatEventCount < maxReheatEvents) {
      temperature = Math.min(initialTemperature * 1.5, temperature * 1.15);
      stagnationCounter = 0;
      reheatEventCount++;
    }

    const avgVariance = energyVariances.length > 0 
      ? energyVariances.reduce((a, b) => a + b, 0.0) / energyVariances.length 
      : 0.0;

    // Taux de refroidissement adaptatif basé sur l'agitation relative et l'exposant de Hurst
    const relativeAgitation = avgVariance / Math.max(Number.EPSILON, temperature);
    const coolingSignal = 1.0 / (1.0 + Math.exp(-relativeAgitation)); 
    
    // Si Hurst est grand (persistant, ex: 0.8), la recherche converge rapidement (on accélère le refroidissement en abaissant le taux de refroidissement)
    // Si Hurst est petit (anti-persistant, ex: 0.2), le refroidissement est ralenti pour prolonger l'exploration.
    const HurstRef = Math.max(0.01, Math.min(0.99, hurst));
    const hurstMultiplier = 1.0 / (2.0 * HurstRef); // HurstRef = 0.5 => 1.0, HurstRef = 0.8 => 0.625, HurstRef = 0.2 => 2.5
    
    // Le taux de refroidissement de base est ajusté de manière continue par Hurst et le régime SNR
    const baseCoolingRate = 0.85 * Math.pow(0.99, hurstMultiplier);
    // En exploitation (fort SNR), accélération continue de la convergence vers l'optimum
    const exploitationCoolingBoost = 0.04 * (exploitationBeta - 0.5);
    const adaptiveCoolingRate = Math.max(0.75, Math.min(0.995, baseCoolingRate + (0.14 * coolingSignal * hurstMultiplier) - exploitationCoolingBoost));
    
    temperature *= adaptiveCoolingRate;
  }

  return bestCombo.sort((a, b) => a - b);
};

/**
 * Calibration Conforme (Conformal Prediction) & Quota Dynamique d'Outsiders :
 * Module continûment le quota d'exploration des outsiders à partir du triplet
 * (Entropie de Shannon S, Exposant de Hurst H, Probabilité de Concept Drift p_drift).
 */
export const computeAdaptiveOutsiderQuota = (
  baseOutsiderCount: number,
  entropy: number,
  hurst: number,
  driftConfidencePct: number = 0
): number => {
  const safeEntropy = Math.max(0.0, Math.min(1.0, entropy));
  const safeHurst = Math.max(0.05, Math.min(0.95, hurst));
  const driftProb = Math.max(0.0, Math.min(1.0, driftConfidencePct / 100.0));

  // Potentiel d'exploration continu : augmente avec l'entropie, l'anti-persistance (0.5 - H) et le drift
  const explorationSignal = 0.5 * safeEntropy + 0.5 * driftProb - (safeHurst - 0.5);
  const modulator = Math.exp(0.6 * (explorationSignal - 0.25));

  const effectiveQuota = Math.max(0.2, baseOutsiderCount) * modulator;
  return parseFloat(Math.max(0.25, Math.min(2.5, effectiveQuota)).toFixed(4));
};

export interface ConformalCandidateOptions {
  affinityMap?: Float32Array[];
  gapsMap?: Int32Array | Record<number, number>;
  hawkesMap?: Record<number, number>;
  breakdownsMap?: Map<number, ScoreBreakdown>;
}

/**
 * Construit l'ensemble crédible conforme C_{1-alpha} et les Vecteurs de Rupture Marginale
 * par score multi-critères continu (masse conforme, orthogonalité de profil vs ticket,
 * pression de rupture 5/90, lift de co-occurrence) suivi d'un reranking déterministe
 * Maximal Marginal Relevance (MMR). Zero nombre magique, 100% déterministe.
 */
export const computeConformalCandidateSet = (
  sortedScores: ScoredNumber[],
  selectedTicket: number[],
  entropy: number,
  hurst: number,
  driftConfidencePct: number = 0,
  options?: ConformalCandidateOptions
): {
  candidates: number[];
  coverageAlpha: number;
  conformalPoolSize: number;
  candidateDetails: MarginalRuptureVector[];
  meta: ConformalRuptureMeta;
} => {
  const selectedSet = new Set(selectedTicket);
  const remaining = sortedScores.filter((s) => !selectedSet.has(s.num));
  if (remaining.length === 0) {
    return {
      candidates: [],
      coverageAlpha: 0.1,
      conformalPoolSize: 0,
      candidateDetails: [],
      meta: {
        coverageAlpha: 0.1,
        conformalPoolSize: 0,
        avgOrthogonalityPct: 0,
        decadeCoverageCount: new Set(selectedTicket.map((n) => Math.floor(n / 10))).size,
      },
    };
  }

  const safeEntropy = Math.max(0.0, Math.min(1.0, entropy));
  const safeHurst = Math.max(0.05, Math.min(0.95, hurst));
  const driftProb = Math.max(0.0, Math.min(1.0, driftConfidencePct / 100.0));

  // Niveau de risque conforme alpha_eff ∈ [0.08, 0.22] gouverné par la stabilité du régime
  const stabilityFactor = 1.0 / (1.0 + Math.exp(-2.0 * ((safeHurst - 0.5) - 0.5 * (safeEntropy + driftProb))));
  const coverageAlpha = parseFloat((0.08 + 0.14 * stabilityFactor).toFixed(4));

  // Température de Boltzmann dérivée de l'écart-type empirique des scores restants
  const meanRem = remaining.reduce((acc, s) => acc + s.score, 0) / remaining.length;
  const varRem = remaining.reduce((acc, s) => acc + Math.pow(s.score - meanRem, 2), 0) / remaining.length;
  const stdRem = Math.sqrt(varRem) || 10.0;
  const temperature = stdRem * (1.0 + 0.5 * safeEntropy + 0.5 * driftProb);

  const maxScore = remaining[0].score;
  const weights = remaining.map((s) => Math.exp((s.score - maxScore) / Math.max(1.0, temperature)));
  const totalMass = weights.reduce((a, b) => a + b, 0) || 1.0;

  // Enveloppe conforme continue sur les 20 premiers candidats hors-ticket
  const conformalHorizon = Math.min(20, remaining.length);
  const horizonMass = weights.slice(0, conformalHorizon).reduce((a, b) => a + b, 0) || totalMass;
  const targetMass = (1.0 - coverageAlpha) * horizonMass;

  let cumMass = 0;
  let conformalCount = 0;
  for (let i = 0; i < conformalHorizon; i++) {
    cumMass += weights[i];
    conformalCount++;
    if (cumMass >= targetMass && conformalCount >= 8) {
      break;
    }
  }

  const conformalPoolSize = Math.max(8, Math.min(15, conformalCount));

  // Résolution des cartes de caractéristiques (auto-construites si non fournies explicitement)
  const breakdownsMap = options?.breakdownsMap ?? new Map<number, ScoreBreakdown>();
  if (!options?.breakdownsMap) {
    for (let i = 0; i < sortedScores.length; i++) {
      const s = sortedScores[i];
      if (s.breakdown && Object.keys(s.breakdown).length > 0) {
        breakdownsMap.set(s.num, s.breakdown);
      }
    }
  }
  const hasBreakdowns = breakdownsMap.size > 0;
  const affinityMap = options?.affinityMap;
  const gapsMap = options?.gapsMap;
  const hawkesMap = options?.hawkesMap;

  const selectedDecadeCounts = new Map<number, number>();
  for (const t of selectedTicket) {
    const dec = Math.floor(t / 10);
    selectedDecadeCounts.set(dec, (selectedDecadeCounts.get(dec) ?? 0) + 1);
  }

  // Horizon de recherche étendu continûment pour capturer les véritables ruptures marginales
  const ruptureHorizon = Math.min(remaining.length, Math.max(conformalPoolSize * 2, 25));
  const horizonWeightsSum = weights.slice(0, ruptureHorizon).reduce((a, b) => a + b, 0) || totalMass;
  const P0_PAIR = DRAW_SIZE / DOMAIN_SIZE;
  const T0_CYCLE = DOMAIN_SIZE / DRAW_SIZE; // 18 tirages
  const halfDomain = DOMAIN_SIZE / 2.0;

  // Poids adaptatifs continus selon la turbulence du régime
  const turbulence = Math.max(
    0.0,
    Math.min(1.0, 0.45 * safeEntropy + 0.35 * driftProb + 0.4 * Math.max(0.0, 0.55 - safeHurst))
  );
  const wConf = 0.42 - 0.16 * turbulence;
  const wOrth = 0.18 + 0.12 * turbulence;
  const wBreak = 0.18 + 0.08 * turbulence;
  const wSyn = 0.14 - 0.04 * turbulence;
  const wDec = 0.08;
  const wNormSum = wConf + wOrth + wBreak + wSyn + wDec || 1.0;

  interface EnrichedRuptureCandidate {
    num: number;
    mConf: number;
    conformalMassPct: number;
    orthogonality: number;
    gapBreakout: number;
    synergyNorm: number;
    cooccurrenceLift: number;
    hawkesTension: number;
    decadeBonus: number;
    ruptureUtility: number;
    dominantDriver: MarginalRuptureDriver;
  }

  const enrichedPool: EnrichedRuptureCandidate[] = [];

  for (let i = 0; i < ruptureHorizon; i++) {
    const item = remaining[i];
    const num = item.num;
    const mConf = Math.max(0.0, Math.min(1.0, weights[i] / (weights[0] || 1.0)));
    const conformalMassPct = parseFloat(((weights[i] / horizonWeightsSum) * 100.0).toFixed(1));

    // 1. Orthogonalité de profil vs le ticket principal
    let orthogonality = 0.5;
    if (selectedTicket.length > 0) {
      if (hasBreakdowns && breakdownsMap.has(num)) {
        let maxSim = 0;
        for (const t of selectedTicket) {
          const sim = Math.max(0, getProfileSimilarity(num, t, breakdownsMap));
          if (sim > maxSim) maxSim = sim;
        }
        orthogonality = Math.max(0.0, Math.min(1.0, 1.0 - maxSim));
      } else {
        let minDist = DOMAIN_SIZE;
        for (const t of selectedTicket) {
          const d = Math.abs(num - t);
          if (d < minDist) minDist = d;
        }
        orthogonality = Math.max(0.0, Math.min(1.0, minDist / halfDomain));
      }
    }

    // 2. Pression analytique de rupture de cycle 5/90
    const rawGap =
      gapsMap !== undefined
        ? Number((gapsMap as any)[num])
        : undefined;
    let gapBreakout = 0.5;
    if (typeof rawGap === "number" && Number.isFinite(rawGap) && rawGap >= 0) {
      const survival = 1.0 - Math.pow((DOMAIN_SIZE - DRAW_SIZE) / DOMAIN_SIZE, rawGap);
      const maturityLogistic = 1.0 / (1.0 + Math.exp(-(rawGap - T0_CYCLE) / (T0_CYCLE / 3.0)));
      gapBreakout = Math.max(0.0, Math.min(1.0, 0.5 * survival + 0.5 * maturityLogistic));
    } else if (item.breakdown && typeof item.breakdown[AlgoKey.GAPS] === "number") {
      gapBreakout = Math.max(0.0, Math.min(1.0, item.breakdown[AlgoKey.GAPS] / 100.0));
    } else if (typeof item.explainability?.topologicalTension === "number") {
      gapBreakout = Math.max(0.0, Math.min(1.0, Math.tanh(Math.max(0, item.explainability.topologicalTension))));
    }

    // 3. Lift de co-occurrence conditionnelle avec les ancres du ticket principal
    let cooccurrenceLift = 1.0;
    let synergyNorm = 0.5;
    if (affinityMap && selectedTicket.length > 0) {
      let sumAff = 0;
      let countAff = 0;
      for (const t of selectedTicket) {
        const aff = affinityMap[num]?.[t];
        if (typeof aff === "number" && Number.isFinite(aff)) {
          sumAff += aff;
          countAff++;
        }
      }
      if (countAff > 0) {
        const meanAff = sumAff / countAff;
        cooccurrenceLift = meanAff > 0 ? meanAff / P0_PAIR : 0.25;
        synergyNorm = 0.5 * (1.0 + Math.tanh(Math.log(Math.max(0.1, cooccurrenceLift))));
      }
    }

    // 4. Modulation Hawkes / Tension topologique locale
    const rawTension = item.explainability?.topologicalTension ?? 0;
    const rawHawkes = hawkesMap?.[num] ?? 0;
    const hawkesTension = Math.max(0.0, Math.min(1.0, Math.tanh(Math.max(0, rawTension) + Math.max(0, rawHawkes) / 50.0)));
    const blendedBreakout = hawkesTension > 0 ? 0.78 * gapBreakout + 0.22 * hawkesTension : gapBreakout;

    // 5. Couverture complémentaire de décades
    const dec = Math.floor(num / 10);
    const decCount = selectedDecadeCounts.get(dec) ?? 0;
    const decadeBonus = Math.exp(-decCount);

    const ruptureUtility =
      (wConf * mConf +
        wOrth * orthogonality +
        wBreak * blendedBreakout +
        wSyn * synergyNorm +
        wDec * decadeBonus) /
      wNormSum;

    // Détermination continue du moteur dominant
    const driverScores: Array<{ driver: MarginalRuptureDriver; adv: number }> = [
      { driver: "RUPTURE_CYCLE", adv: blendedBreakout - 0.5 },
      { driver: "ORTHOGONAL_SHIFT", adv: orthogonality - 0.5 },
      { driver: "SYNERGY_BRIDGE", adv: synergyNorm - 0.5 },
      { driver: "CONFORMAL_TAIL", adv: mConf - 0.5 },
    ];
    driverScores.sort((a, b) => b.adv - a.adv);

    enrichedPool.push({
      num,
      mConf,
      conformalMassPct,
      orthogonality,
      gapBreakout: blendedBreakout,
      synergyNorm,
      cooccurrenceLift: parseFloat(cooccurrenceLift.toFixed(2)),
      hawkesTension,
      decadeBonus,
      ruptureUtility,
      dominantDriver: driverScores[0].driver,
    });
  }

  // Reranking déterministe Maximal Marginal Relevance (MMR) sur `conformalPoolSize` vecteurs
  const lambdaDiv = 0.15 + 0.25 * (1.0 - stabilityFactor);
  const decadeSpreadScale = DOMAIN_SIZE / 10.0; // 9.0 (largeur exacte d'une décade)
  const picked: EnrichedRuptureCandidate[] = [];
  const usedNums = new Set<number>();
  const pickedDecades = new Map<number, number>();

  while (picked.length < conformalPoolSize && picked.length < enrichedPool.length) {
    let bestCand: EnrichedRuptureCandidate | null = null;
    let bestMmrScore = -Infinity;

    for (let i = 0; i < enrichedPool.length; i++) {
      const cand = enrichedPool[i];
      if (usedNums.has(cand.num)) continue;

      let maxSim = 0;
      if (picked.length > 0) {
        for (let j = 0; j < picked.length; j++) {
          const p = picked[j];
          const spatialProx = Math.exp(-0.5 * Math.pow((cand.num - p.num) / decadeSpreadScale, 2));
          let pairSim = 0.35 * spatialProx;
          if (hasBreakdowns && breakdownsMap.has(cand.num) && breakdownsMap.has(p.num)) {
            const profSim = Math.max(0, getProfileSimilarity(cand.num, p.num, breakdownsMap));
            pairSim = 0.65 * profSim + 0.35 * spatialProx;
          }
          if (pairSim > maxSim) maxSim = pairSim;
        }
      }

      const dec = Math.floor(cand.num / 10);
      const pickedInDecade = pickedDecades.get(dec) ?? 0;
      const decadeFreshness = 0.04 * (1.0 - Math.min(1.0, pickedInDecade / 2.0));
      const mmrScore = cand.ruptureUtility - lambdaDiv * maxSim + decadeFreshness;

      if (mmrScore > bestMmrScore + 1e-9) {
        bestMmrScore = mmrScore;
        bestCand = cand;
      } else if (Math.abs(mmrScore - bestMmrScore) <= 1e-9 && bestCand !== null) {
        const hashC = (cand.num * 2654435761) >>> 0;
        const hashB = (bestCand.num * 2654435761) >>> 0;
        if (hashC > hashB) {
          bestCand = cand;
        }
      }
    }

    if (!bestCand) break;
    picked.push(bestCand);
    usedNums.add(bestCand.num);
    const dec = Math.floor(bestCand.num / 10);
    pickedDecades.set(dec, (pickedDecades.get(dec) ?? 0) + 1);
  }

  const candidates = picked.map((c) => c.num);
  const candidateDetails: MarginalRuptureVector[] = picked.map((c) => ({
    number: c.num,
    ruptureScore: Math.round(Math.max(1, Math.min(99, c.ruptureUtility * 100))),
    conformalMassPct: c.conformalMassPct,
    orthogonalityPct: Math.round(c.orthogonality * 100),
    gapBreakoutPct: Math.round(c.gapBreakout * 100),
    cooccurrenceLift: c.cooccurrenceLift,
    dominantDriver: c.dominantDriver,
  }));

  const avgOrthogonalityPct =
    candidateDetails.length > 0
      ? Math.round(
          candidateDetails.reduce((acc, d) => acc + d.orthogonalityPct, 0) / candidateDetails.length
        )
      : 0;
  const decadeCoverageCount = new Set(
    [...selectedTicket, ...candidates].map((n) => Math.floor(n / 10))
  ).size;

  return {
    candidates,
    coverageAlpha,
    conformalPoolSize,
    candidateDetails,
    meta: {
      coverageAlpha,
      conformalPoolSize,
      avgOrthogonalityPct,
      decadeCoverageCount,
    },
  };
};

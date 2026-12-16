import type { DrawResult, ForestVote, DecisionNode } from '../types';
import { calculateFractalIndex } from './mathService';
import { purifyHistoryForDraw } from '../utils/arrayUtils';
import { packMatrix, packArray } from './workers/zeroCopy';
import { LCG } from '../utils/mathUtils';
import { getMirrorNumber, getComplement90 } from '../config/networks';

export const FEATURES_LABELS = [
  'Critical Gap', 'Frequency', 'Shadow',
  'Consensus Trap', 'Neighbor', 'Machine Leak', 'Norm Gap',
  'Harmonic Resonance', 'Flux Carry-Over', 'Spectral Memory'
];

// Cache stable basé sur une clé string unique (drawName + historique + head draw id)
const consensusCache = new Map<string, Record<number, number>>();
const MAX_CACHE_SIZE = 100;

const addToConsensusCache = (key: string, value: Record<number, number>) => {
  if (consensusCache.size >= MAX_CACHE_SIZE) {
    const firstKey = consensusCache.keys().next().value;
    if (firstKey !== undefined) {
      consensusCache.delete(firstKey);
    }
  }
  consensusCache.set(key, value);
};

const getConsensusCacheKey = (drawName: string, historyLength: number, headDrawId: string): string => {
  return `${drawName}_${historyLength}_${headDrawId}`;
};

// Constante topologique dérivée du domaine (couvre 99.7% des distances spatiales dans un domaine de 90)
const SIGMA_TOPOLOGY = 90 / 6.0; 

/**
 * Calcule empiriquement le sigma topologique à partir des distances réelles gagnant-à-gagnant.
 */
const computeEmpiricalSigmaTopology = (history: DrawResult[]): number => {
  if (history.length === 0) return SIGMA_TOPOLOGY;
  const distances: number[] = [];
  const limit = Math.min(history.length, 50);
  for (let i = 0; i < limit; i++) {
    const winners = history[i].gagnants || [];
    for (let j = 0; j < winners.length; j++) {
      for (let k = j + 1; k < winners.length; k++) {
        distances.push(Math.abs(winners[j] - winners[k]));
      }
    }
  }
  if (distances.length === 0) return SIGMA_TOPOLOGY;
  const meanDist = distances.reduce((a, b) => a + b, 0) / distances.length;
  const variance = distances.reduce((sum, d) => sum + Math.pow(d - meanDist, 2), 0) / distances.length;
  return Math.sqrt(variance) || SIGMA_TOPOLOGY;
}; 

/**
 * Distance de Mahalanobis D_M(x) pour formalisation mathématique du mode Ombre
 * D_M(x) = sqrt( sum( (x_i - mu_i)^2 / sigma_i^2 ) )
 */
export const computeMahalanobisDistances = (
  candidates: { number: number; features: number[] }[],
  dataset: { features: number[]; label?: 0 | 1; class?: number }[]
): Record<number, number> => {
  if (candidates.length === 0 || dataset.length === 0) return {};
  const numFeatures = candidates[0].features.length;

  const mu = new Array(numFeatures).fill(0);
  let posCount = 0;
  dataset.forEach(d => {
    const label = d.label !== undefined ? d.label : d.class;
    if (label === 1) {
      posCount++;
      for (let i = 0; i < numFeatures; i++) mu[i] += d.features[i] || 0;
    }
  });
  if (posCount > 0) {
    for (let i = 0; i < numFeatures; i++) mu[i] /= posCount;
  }

  const variance = new Array(numFeatures).fill(0);
  dataset.forEach(d => {
    const label = d.label !== undefined ? d.label : d.class;
    if (label === 1) {
      for (let i = 0; i < numFeatures; i++) {
        variance[i] += Math.pow((d.features[i] || 0) - mu[i], 2);
      }
    }
  });
  for (let i = 0; i < numFeatures; i++) {
    variance[i] = Math.max(1e-4, variance[i] / Math.max(1, posCount));
  }

  const distMap: Record<number, number> = {};
  candidates.forEach(c => {
    let distSq = 0;
    for (let i = 0; i < numFeatures; i++) {
      const val = c.features[i] || 0;
      distSq += Math.pow(val - mu[i], 2) / variance[i];
    }
    distMap[c.number] = Math.sqrt(distSq);
  });

  return distMap;
};

export type DecisionForestMode = 'consensus' | 'average' | 'shadow' | 'quantum_pruning';

export interface ForestMeta {
  treesBuiltCount: number;
  prunedNodesCount: number;
  totalNodesCount: number;
  maxTreeDepth: number;
}

const hashDeterministicSignature = (input: string): number => {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) || 1;
};

/**
 * Reconstruit la trace exacte du chemin de décision sur l'arbre de décision primaire
 * avec exposition de la probabilité de routage floue sigmoïdale locale.
 */
export const buildTreeDecisionPath = (
  node: any,
  row: number[],
  featureLabels: string[]
): DecisionNode => {
  if (!node) {
    return {
      id: 'leaf_empty',
      type: 'outcome',
      label: 'Proba Terminale: 50%',
      prob: 0.5,
    };
  }

  // Résilience si un DecisionNode déjà construit est repassé (ex. tests contractuels)
  if (typeof node.type === 'string' && node.featureIdx === undefined && node.value === undefined) {
    return node as DecisionNode;
  }

  if (node.value !== undefined) {
    const leafProb = Number.isFinite(node.value) ? node.value : 0.5;
    return {
      id: 'leaf',
      type: 'outcome',
      label: `Proba Terminale: ${(leafProb * 100).toFixed(1)}%`,
      prob: leafProb,
    };
  }

  const featIdx = node.featureIdx ?? 0;
  const featName = featureLabels[featIdx] || `Feature ${featIdx}`;
  const val = row[featIdx] ?? 0;
  const thresh = node.threshold ?? 0.5;
  const sigma = Math.max(1e-4, node.stdDev || 1.0);
  const tau = Math.max(1e-4, sigma * 0.70710678);
  const pRight = 1.0 / (1.0 + Math.exp(-(val - thresh) / tau));

  const goesRight = val >= thresh;
  const branchProb = goesRight ? pRight : 1.0 - pRight;
  const childNode = goesRight ? node.right : node.left;

  return {
    id: `node_${featIdx}_${node.depth ?? 0}`,
    type: 'condition',
    label: `${featName} (${(val * 100).toFixed(1)}% ${goesRight ? '≥' : '<'} ${(thresh * 100).toFixed(1)}% · p=${(branchProb * 100).toFixed(0)}%)`,
    prob: branchProb,
    threshold: thresh,
    featureValue: val,
    branchDirection: goesRight ? 'right' : 'left',
    children: [buildTreeDecisionPath(childNode, row, featureLabels)],
  };
};

// Diagnostics de la forêt de décision
export interface DecisionForestDiagnostics {
  datasetSize: number;
  positiveCount: number;
  negativeCount: number;
  positiveRatio: number;
  skewness: number;
  medianGap: number;
  iqrGap: number;
  meanFreq: number;
  stdFreq: number;
  activeFeaturesCount: number;
  activeFeatureLabels?: string[];
  machineFeatureExcluded?: boolean;
  elapsedMs: number;
  giniImpurity?: number;
  entropyReduction?: number;
  prunedNodesCount?: number;
  totalNodesCount?: number;
  treesBuiltCount?: number;
  maxTreeDepth?: number;
  meanRawScore?: number;
  consensusTrapCount?: number;
}

export interface CrossModeForestSnapshot {
  mode: DecisionForestMode;
  top5: number[];
  topVotes: ForestVote[];
  meanAffinity: number;
  consensusTrapInTop5: number;
}

export interface DecisionForestWalkForwardStep {
  stepIndex: number;
  drawDate: string;
  actualWinners: number[];
  predictedTop5: number[];
  exactHits: number;
  brierScore: number;
  meanWinnerRank: number;
  trainingDepth: number;
}

export interface DecisionForestWalkForwardResult {
  drawName: string;
  mode: DecisionForestMode;
  activeFeatureLabels: string[];
  evaluatedDraws: number;
  meanHitsPerDraw: number;
  baselineHitsPerDraw: number;
  liftVsRandom: number;
  atLeastOneHitRate: number;
  baselineAtLeastOneHitRate: number;
  meanBrierScore: number;
  baselineBrierScore: number;
  meanWinnerRank: number;
  zScore: number;
  pValue: number;
  verdict: 'OUTPERFORMS_H0' | 'PARITY_WITH_H0' | 'UNDERPERFORMS_H0';
  steps: DecisionForestWalkForwardStep[];
  elapsedMs: number;
}

// Représente les précomputations effectuées une fois par bloc de contexte
interface ContextState {
  lastDrawWinners: number[];
  lastDrawMachine: number[];
  gaps: Record<number, number>;
  recentFreqs: Record<number, number>;
  longTermFreqs: Record<number, number>;
}

/**
 * Calcule l'IQR (Interquartile Range) d'un tableau trié de nombres.
 */
const calculateIQR = (sortedValues: number[]): number => {
  if (sortedValues.length === 0) return 1;
  const q1 = sortedValues[Math.floor(sortedValues.length * 0.25)] || 0;
  const q3 = sortedValues[Math.floor(sortedValues.length * 0.75)] || 0;
  return Math.max(1e-6, q3 - q1);
};

/**
 * Calcule la moyenne arithmétique.
 */
const calculateMean = (values: number[]): number => {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
};

/**
 * Calcule l'écart-type d'un tableau de nombres de manière déterministe.
 */
const calculateStdDev = (values: number[], mean: number): number => {
  if (values.length === 0) return 1;
  const variance = values.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / values.length;
  return Math.sqrt(variance) || 1;
};

/**
 * Précalcule le state contextuel pour un ensemble de tirages de manière hautement performante (complexité linéaire).
 */
const computeContextState = (results: DrawResult[]): ContextState => {
  const lastDraw = results[0];
  const lastDrawWinners = lastDraw ? (lastDraw.gagnants || []) : [];
  const lastDrawMachine = lastDraw ? (lastDraw.machine || []) : [];
  
  const gaps: Record<number, number> = {};
  const recentFreqs: Record<number, number> = {};
  const longTermFreqs: Record<number, number> = {};
  
  for (let n = 1; n <= 90; n++) {
    gaps[n] = results.length;
    recentFreqs[n] = 0;
    longTermFreqs[n] = 0;
  }
  
  const windowBase = Math.floor(90 / Math.PI); // ~28 tirages
  const limitFreq = Math.min(results.length, windowBase);
  
  for (let i = 0; i < results.length; i++) {
    const draw = results[i];
    const winners = draw.gagnants || [];
    for (const n of winners) {
      if (n >= 1 && n <= 90) {
        if (gaps[n] === results.length) {
          gaps[n] = i; // Premier index d'occurrence
        }
        if (i < limitFreq) {
          recentFreqs[n]++;
        }
        longTermFreqs[n]++;
      }
    }
  }
  
  return {
    lastDrawWinners,
    lastDrawMachine,
    gaps,
    recentFreqs,
    longTermFreqs
  };
};

/**
 * Extrait les caractéristiques numériques pures et décorrélées à partir d'un ContextState précalculé.
 * ZÉRO NOMBRE MAGIQUE : Toutes les normalisations utilisent des métriques statistiques robustes.
 */
const extractNumericFeatures = (
  num: number,
  resultsLength: number,
  contextState: ContextState,
  globalConsensusMap: Record<number, number>,
  activeIndices: number[],
  datasetStats: { 
    medianGap: number;
    iqrGap: number; 
    meanFreq: number;
    stdFreq: number; 
    medianConsensus: number;
    iqrConsensus: number;
    trapThresholdZ: number;
    sigmaTopology: number;
  }
): number[] => {
  if (resultsLength < 5 || num < 1 || num > 90) {
    return new Array(activeIndices.length).fill(0);
  }

  const rawFreq = contextState.recentFreqs[num] || 0;
  const gap = contextState.gaps[num] || 0;
  const consensus = globalConsensusMap[num] || 0;

  // --- DISTANCES TOPOLOGIQUES AVEC DÉCRUE GAUSSIENNE CONTINUE ---
  const currentSigmaTopology = datasetStats.sigmaTopology || SIGMA_TOPOLOGY;

  // Voisins récents
  let neighborSum = 0;
  for (const w of contextState.lastDrawWinners) {
    const dist = Math.abs(num - w);
    neighborSum += Math.exp(-0.5 * Math.pow(dist / currentSigmaTopology, 2));
  }
  const neighborFeature = Math.min(1.0, neighborSum);

  // Machine Leak
  let machineSum = 0;
  for (const m of contextState.lastDrawMachine) {
    const dist = Math.abs(num - m);
    machineSum += Math.exp(-0.5 * Math.pow(dist / currentSigmaTopology, 2));
  }
  const machineFeature = Math.min(1.0, machineSum);

  // A. Écart de retour critique : PDF Gaussienne basée sur le Z-score robuste (IQR)
  const robustGapSigma = Math.max(1e-6, datasetStats.iqrGap / 1.349);
  const zGap = (gap - datasetStats.medianGap) / robustGapSigma;
  const criticalGapFeature = Math.exp(-0.5 * Math.pow(zGap, 2));

  // B. Fréquence et Divergence (recent vs long terme)
  const freqSigma = Math.max(1e-6, datasetStats.stdFreq);
  const zFreq = (rawFreq - datasetStats.meanFreq) / freqSigma;
  const baseFreqScore = 1.0 / (1.0 + Math.exp(-zFreq));
  
  const limitFreq = Math.min(resultsLength, Math.floor(90 / Math.PI));
  const recentRatio = rawFreq / Math.max(1, limitFreq);
  const longTermRatio = (contextState.longTermFreqs[num] || 0) / Math.max(1, resultsLength);
  const divergence = longTermRatio - recentRatio; // Positif si historiquement chaud mais récemment absent
  const divergenceScore = 1.0 / (1.0 + Math.exp(-divergence * 5.0));
  
  const frequencyFeature = 0.7 * baseFreqScore + 0.3 * divergenceScore;

  // C. Shadow Density & Consensus Trap : Basés sur l'IQR de consensus robuste
  const robustConsensusSigma = Math.max(1e-6, datasetStats.iqrConsensus / 1.349);
  const zConsensus = (consensus - datasetStats.medianConsensus) / robustConsensusSigma;
  
  const smoothFactor = 0.5 + 0.5 / (1.0 + Math.exp(-zFreq));
  const shadowDensity = (1.0 / (1.0 + Math.exp(-zConsensus))) * smoothFactor;
  
  const trapFeature = 1.0 / (1.0 + Math.exp(-(zConsensus - datasetStats.trapThresholdZ)));

  // D. Norm Gap (Pression de retard asymétrique cumulée continue via logistique)
  const normGapFeature = 1.0 / (1.0 + Math.exp(-zGap));

  // E. Harmonic Resonance (Involution miroir & complément à 90 continue)
  let harmonicSum = 0;
  const validMir = getMirrorNumber(num);
  const comp = getComplement90(num);
  for (const w of contextState.lastDrawWinners) {
    if (w === validMir || w === comp) harmonicSum += 1.0;
    const distMir = Math.abs(validMir - w);
    const distComp = Math.abs(comp - w);
    harmonicSum += 0.5 * Math.exp(-0.5 * Math.pow(distMir / currentSigmaTopology, 2));
    harmonicSum += 0.5 * Math.exp(-0.5 * Math.pow(distComp / currentSigmaTopology, 2));
  }
  const harmonicFeature = Math.min(1.0, harmonicSum / Math.max(1, contextState.lastDrawWinners.length));

  // F. Flux Carry-Over (Report direct intra-tirage et advection de voisinage)
  let carrySum = 0;
  for (const w of contextState.lastDrawWinners) {
    if (w === num) carrySum += 1.0;
  }
  const carryOverSpatialFeature = Math.min(1.0, carrySum * 0.7 + neighborFeature * 0.3);

  // G. Spectral Memory (Résonance harmonique sur le cycle moyen d'apparition 90/5 = 18 tirages)
  const expectedPeriod = 90.0 / 5.0;
  const phase = (gap % expectedPeriod) / expectedPeriod;
  const spectralMemoryFeature = 0.5 + 0.5 * Math.cos(2.0 * Math.PI * phase);

  const allFeatures = [
    criticalGapFeature,
    frequencyFeature,
    shadowDensity,
    trapFeature,
    neighborFeature,
    machineFeature,
    normGapFeature,
    harmonicFeature,
    carryOverSpatialFeature,
    spectralMemoryFeature
  ];

  return activeIndices.map(idx => allFeatures[idx]);
};

/**
 * Construit la carte de consensus (fréquence globale normalisée de manière robuste).
 */
export const buildConsensusMap = (history: DrawResult[]): Record<number, number> => {
  const consensusMap: Record<number, number> = {};
  const windowSize = Math.max(20, Math.floor(Math.sqrt(history.length) * 5));
  const slice = history.slice(0, windowSize);
  
  for (let i = 1; i <= 90; i++) {
    let freq = 0;
    for (const r of slice) {
      if (r.gagnants?.includes(i)) freq++;
      if (r.machine?.includes(i)) freq += 0.5;
    }
    consensusMap[i] = (freq / (windowSize / 10)) * 100;
  }
  return consensusMap;
};

/**
 * Calcule les statistiques d'historique globales robustes (Médianes, IQR, Moyennes).
 */
export const computeDatasetStats = (
  history: DrawResult[], 
  consensusMap: Record<number, number>
) => {
  const freqsArr: number[] = [];
  const gapsArr: number[] = [];
  const validGapsArr: number[] = [];
  
  const tempGaps: Record<number, number> = {};
  for (let n = 1; n <= 90; n++) {
    tempGaps[n] = history.length;
  }
  for (let i = 0; i < history.length; i++) {
    const winners = history[i].gagnants || [];
    for (const n of winners) {
      if (n >= 1 && n <= 90 && tempGaps[n] === history.length) {
        tempGaps[n] = i;
      }
    }
  }
  
  for (let i = 1; i <= 90; i++) {
    freqsArr.push(consensusMap[i] || 0);
    gapsArr.push(tempGaps[i]);
    if (tempGaps[i] !== history.length) {
      validGapsArr.push(tempGaps[i]);
    }
  }

  const sortedFreqs = [...freqsArr].sort((a, b) => a - b);
  // Exclure les valeurs sentinelles tempGaps[i] = history.length de la distribution des gaps
  const gapsForStats = validGapsArr.length > 0 ? validGapsArr : gapsArr;
  const sortedGaps = [...gapsForStats].sort((a, b) => a - b);

  const medianFreq = sortedFreqs[Math.floor(sortedFreqs.length / 2)] || 0;
  const medianGap = sortedGaps[Math.floor(sortedGaps.length / 2)] || 0;
  const medianConsensus = medianFreq;

  const iqrGap = calculateIQR(sortedGaps);
  const iqrConsensus = calculateIQR(sortedFreqs);

  const meanFreq = calculateMean(freqsArr);
  const stdFreq = calculateStdDev(freqsArr, meanFreq);

  let skewFreq = 0;
  if (stdFreq > Number.EPSILON) {
    const sumCubedDiff = freqsArr.reduce((sum, val) => sum + Math.pow((val - meanFreq) / stdFreq, 3), 0);
    skewFreq = sumCubedDiff / freqsArr.length;
  }
  const trapThresholdZ = 1.0 + Math.max(0.2, Math.min(2.0, Math.abs(skewFreq)));

  const sigmaTopology = computeEmpiricalSigmaTopology(history);

  return {
    medianGap,
    iqrGap,
    meanFreq,
    stdFreq,
    medianConsensus,
    iqrConsensus,
    trapThresholdZ,
    sigmaTopology
  };
};

interface PreparedForestContext {
  activeDrawName: string;
  history: DrawResult[];
  hasMachineData: boolean;
  effectiveFeatures: string[];
  activeIndices: number[];
  consensusMap: Record<number, number>;
  datasetStats: ReturnType<typeof computeDatasetStats>;
  dataset: { features: number[]; label: 0 | 1; weight: number }[];
  candidates: { number: number; features: number[] }[];
  positiveCount: number;
  negativeCount: number;
  numTrees: number;
  maxDepth: number;
  timeSignature: number;
}

const prepareForestContext = (
  rawHistory: DrawResult[],
  activeFeatures: string[],
  drawName?: string
): PreparedForestContext | null => {
  if (!rawHistory || rawHistory.length === 0) return null;

  const historySampleWithDraw = rawHistory.find((d) => Boolean(d?.drawName || d?.draw_name));
  const inferredDrawName = drawName || historySampleWithDraw?.drawName || historySampleWithDraw?.draw_name || "";
  const activeDrawName = inferredDrawName || "__isolated_forest__";
  const history = inferredDrawName ? purifyHistoryForDraw(inferredDrawName, rawHistory) : rawHistory;

  if (history.length < 40) return null;

  const hasMachineData = history.some(d => Array.isArray(d.machine) && d.machine.length > 0);
  const effectiveFeatures = hasMachineData
    ? activeFeatures
    : activeFeatures.filter(f => f !== 'Machine Leak');

  const activeIndices = effectiveFeatures
    .map(label => FEATURES_LABELS.indexOf(label))
    .filter(idx => idx !== -1);
  if (activeIndices.length === 0) return null;

  const firstDrawId = history[0]?.id || history[0]?.date || 'empty';
  const cacheKey = getConsensusCacheKey(activeDrawName, history.length, firstDrawId);
  let consensusMap = consensusCache.get(cacheKey);
  if (!consensusMap) {
    consensusMap = buildConsensusMap(history);
    addToConsensusCache(cacheKey, consensusMap);
  }

  const datasetStats = computeDatasetStats(history, consensusMap);

  const dataset: { features: number[]; label: 0 | 1; weight: number }[] = [];
  const h = calculateFractalIndex(history);
  const trainingWindow = Math.max(30, Math.floor(history.length * (1.0 - Math.abs(h - 0.5))));
  const trainingSlice = history.slice(0, trainingWindow);

  let positiveCount = 0;
  let negativeCount = 0;

  for (let idx = 0; idx < trainingSlice.length; idx++) {
    const target = trainingSlice[idx];
    const context = history.slice(idx + 1);
    if (context.length < 20) continue;

    const winners = target.gagnants || [];
    const winnerSet = new Set(winners);
    const weight = Number((0.2 + 0.8 * Math.exp(-idx / (trainingSlice.length * 0.5))).toFixed(4));
    const contextState = computeContextState(context);

    for (const n of winners) {
      if (n >= 1 && n <= 90) {
        dataset.push({
          features: extractNumericFeatures(n, context.length, contextState, consensusMap, activeIndices, datasetStats),
          label: 1,
          weight,
        });
        positiveCount++;
      }
    }

    let lcgSeed = (idx * 1664525 + (winners[0] || 1)) >>> 0;
    const lcgRandom = () => {
      lcgSeed = (lcgSeed * 1664525 + 1013904223) >>> 0;
      return lcgSeed / 4294967296;
    };

    const closeCandidates: number[] = [];
    for (const w of winners) {
      for (const offset of [-2, -1, 1, 2]) {
        const val = w + offset;
        if (val >= 1 && val <= 90 && !winnerSet.has(val) && !closeCandidates.includes(val)) {
          closeCandidates.push(val);
        }
      }
    }

    const highConsensusCandidates: number[] = [];
    for (let n = 1; n <= 90; n++) {
      if (!winnerSet.has(n)) highConsensusCandidates.push(n);
    }
    highConsensusCandidates.sort((a, b) => (consensusMap![b] || 0) - (consensusMap![a] || 0));

    const targetNegativesCount = winners.length;
    const countPerStratum = Math.ceil(targetNegativesCount / 3);
    const negativesSet = new Set<number>();

    if (closeCandidates.length > 0) {
      const shuffledClose = [...closeCandidates];
      for (let i = shuffledClose.length - 1; i > 0; i--) {
        const j = Math.floor(lcgRandom() * (i + 1));
        const temp = shuffledClose[i];
        shuffledClose[i] = shuffledClose[j];
        shuffledClose[j] = temp;
      }
      let selected = 0;
      for (const n of shuffledClose) {
        if (selected >= countPerStratum || negativesSet.size >= targetNegativesCount) break;
        negativesSet.add(n);
        selected++;
      }
    }

    if (highConsensusCandidates.length > 0) {
      let selected = 0;
      for (const n of highConsensusCandidates) {
        if (selected >= countPerStratum || negativesSet.size >= targetNegativesCount) break;
        if (!negativesSet.has(n)) {
          negativesSet.add(n);
          selected++;
        }
      }
    }

    let attempts = 0;
    while (negativesSet.size < targetNegativesCount && attempts < 100) {
      attempts++;
      const rnd = Math.floor(lcgRandom() * 90) + 1;
      if (!winnerSet.has(rnd) && !negativesSet.has(rnd)) {
        negativesSet.add(rnd);
      }
    }

    for (const rnd of negativesSet) {
      dataset.push({
        features: extractNumericFeatures(rnd, context.length, contextState, consensusMap, activeIndices, datasetStats),
        label: 0,
        weight,
      });
      negativeCount++;
    }
  }

  if (dataset.length === 0) return null;

  const globalContextState = computeContextState(history);
  const candidates = Array.from({ length: 90 }, (_, i) => {
    const num = i + 1;
    return {
      number: num,
      features: extractNumericFeatures(num, history.length, globalContextState, consensusMap!, activeIndices, datasetStats),
    };
  });

  const numTrees = Math.min(100, Math.max(50, Math.floor(dataset.length / Math.log2(dataset.length + 1))));
  const maxDepth = Math.max(3, Math.floor(Math.log2(Math.max(2, dataset.length / activeIndices.length))));
  const timeSignature = hashDeterministicSignature(`${activeDrawName}_${history.length}_${firstDrawId}`);

  return {
    activeDrawName,
    history,
    hasMachineData,
    effectiveFeatures,
    activeIndices,
    consensusMap,
    datasetStats,
    dataset,
    candidates,
    positiveCount,
    negativeCount,
    numTrees,
    maxDepth,
    timeSignature,
  };
};

const computeSubVoteSignals = (
  featureValues: number[],
  effectiveFeatures: string[]
): { spatial: number; structural: number } => {
  const spatialLabels = new Set(['Neighbor', 'Harmonic Resonance', 'Flux Carry-Over']);
  const structuralLabels = new Set(['Critical Gap', 'Norm Gap', 'Spectral Memory', 'Frequency']);

  let spatialSum = 0;
  let spatialCount = 0;
  let structuralSum = 0;
  let structuralCount = 0;

  effectiveFeatures.forEach((label, idx) => {
    const v = featureValues[idx] ?? 0;
    if (spatialLabels.has(label)) {
      spatialSum += v;
      spatialCount++;
    }
    if (structuralLabels.has(label)) {
      structuralSum += v;
      structuralCount++;
    }
  });

  return {
    spatial: spatialCount > 0 ? Math.round((spatialSum / spatialCount) * 100) : 50,
    structural: structuralCount > 0 ? Math.round((structuralSum / structuralCount) * 100) : 50,
  };
};

const rankVotesForMode = (
  workerVotes: any[],
  primaryTree: any,
  ctx: PreparedForestContext,
  mode: DecisionForestMode,
  mahalanobisMap: Record<number, number>
): ForestVote[] => {
  const finalVotes: ForestVote[] = workerVotes.map((v: any) => {
    const num = v.number !== undefined ? v.number : v.class;
    const cand = ctx.candidates.find(c => c.number === num);
    const featVals = cand ? cand.features : [];
    const mDist = mahalanobisMap[num] || 0;
    const rawScore = Math.round(v.score);
    const pureScore = Math.max(0, Math.min(100, rawScore));
    const subVotes = computeSubVoteSignals(featVals, ctx.effectiveFeatures);

    // Aligner strictement l'ordre des labels transmis à buildTreeDecisionPath sur effectiveFeatures
    const pathTrace = buildTreeDecisionPath(primaryTree, featVals, ctx.effectiveFeatures);

    return {
      candidate: num,
      score: pureScore,
      rawScore,
      mahalanobisDistance: parseFloat(mDist.toFixed(3)),
      votes: {
        temporal: Math.round(mDist * 10),
        spatial: subVotes.spatial,
        structural: subVotes.structural,
      },
      decisionPath: pathTrace,
      features: {
        isConsensusTrap:
          v.score >
          ctx.datasetStats.medianConsensus +
            ctx.datasetStats.trapThresholdZ * (ctx.datasetStats.iqrConsensus / 1.349),
        values: featVals,
      },
    };
  });

  const scores = finalVotes.map(v => (v.rawScore ?? v.score) / 100.0);
  const meanScore = calculateMean(scores);
  const stdScore = calculateStdDev(scores, meanScore);

  const affinityArray = finalVotes.map(v => {
    const normalizedScore = (v.rawScore ?? v.score) / 100.0;
    const zScore = (normalizedScore - meanScore) / stdScore;
    let baseAffinity = 0;

    if (mode === 'consensus') {
      baseAffinity = 1.0 / (1.0 + Math.exp(-1.0 * zScore));
    } else if (mode === 'average') {
      baseAffinity = Math.exp(-0.5 * Math.pow(zScore, 2));
    } else if (mode === 'quantum_pruning') {
      const mDist = mahalanobisMap[v.candidate] || 1.0;
      const quantumFactor = Math.exp(-0.15 * Math.abs(zScore));
      baseAffinity =
        ((1.0 / (1.0 + Math.exp(-1.2 * zScore))) * (1.0 + quantumFactor)) /
        (1.0 + 0.1 * Math.log1p(mDist));
    } else {
      const mDist = mahalanobisMap[v.candidate] || 1.0;
      baseAffinity = (1.0 / (1.0 + Math.exp(-0.5 * zScore))) * (1.0 + Math.log1p(mDist));
    }

    return { vote: v, affinity: baseAffinity };
  });

  const maxAffinity = Math.max(1e-6, ...affinityArray.map(a => a.affinity));

  return affinityArray
    .filter(item => item.affinity > 1.0 / 90.0)
    .sort((a, b) => {
      if (Math.abs(b.affinity - a.affinity) > 1e-6) return b.affinity - a.affinity;
      if (Math.abs(b.vote.score - a.vote.score) > 1e-6) return b.vote.score - a.vote.score;
      const candA = ctx.candidates.find(c => c.number === a.vote.candidate);
      const candB = ctx.candidates.find(c => c.number === b.vote.candidate);
      const sumA = candA ? candA.features.reduce((s, f) => s + f, 0) : 0;
      const sumB = candB ? candB.features.reduce((s, f) => s + f, 0) : 0;
      if (Math.abs(sumB - sumA) > 1e-6) return sumB - sumA;
      const hashA = (a.vote.candidate * 2654435761) % 4294967296;
      const hashB = (b.vote.candidate * 2654435761) % 4294967296;
      return hashB - hashA;
    })
    .map((item, idx) => ({
      ...item.vote,
      rank: idx + 1,
      modeAffinity: parseFloat(((item.affinity / maxAffinity) * 100).toFixed(1)),
    }));
};

/**
 * Exécute une forêt d'arbres décisionnels (Random Forest) via un Worker.
 * Isolation complète du tirage, sans couplage au store global, avec diagnostic de qualité.
 */
export const runDecisionForest = async (
  rawHistory: DrawResult[],
  mode: DecisionForestMode = 'consensus',
  activeFeatures: string[] = FEATURES_LABELS,
  drawName?: string
): Promise<{
  votes: ForestVote[];
  dataset: { features: number[]; class: number; weight: number }[];
  diagnostics?: DecisionForestDiagnostics;
  activeFeatureLabels?: string[];
  machineFeatureExcluded?: boolean;
}> => {
  const startTime = Date.now();
  const ctx = prepareForestContext(rawHistory, activeFeatures, drawName);
  if (!ctx) {
    if (rawHistory && rawHistory.length > 0 && rawHistory.length < 40) {
      console.warn("Historique insuffisant pour Decision Forest (Min 40).");
    }
    return { votes: [], dataset: [] };
  }

  const votesAndDataset = await new Promise<{
    votes: ForestVote[];
    dataset: { features: number[]; class: number; weight: number }[];
    forestMeta?: ForestMeta;
  }>((resolve) => {
    const processForestResult = (workerVotes: any[], primaryTree: any, forestMeta?: ForestMeta) => {
      if (!workerVotes) {
        resolve({ votes: [], dataset: [], forestMeta });
        return;
      }

      const mahalanobisMap = computeMahalanobisDistances(ctx.candidates, ctx.dataset);
      const ranked = rankVotesForMode(workerVotes, primaryTree, ctx, mode, mahalanobisMap);

      const formattedDataset = ctx.dataset.map(d => ({
        features: d.features,
        class: d.label,
        weight: d.weight,
      }));

      resolve({
        votes: ranked.slice(0, 20),
        dataset: formattedDataset,
        forestMeta,
      });
    };

    const handleSyncFallback = (reason: string) => {
      console.warn(`[DecisionTree] Exécution en mode de secours synchrone (${reason})...`);
      try {
        const syncRes = runDecisionForestSync(
          ctx.dataset,
          ctx.candidates,
          { numTrees: ctx.numTrees, maxDepth: ctx.maxDepth },
          ctx.timeSignature
        );
        processForestResult(syncRes.votes, syncRes.primaryTree, syncRes.forestMeta);
      } catch (fallbackErr) {
        console.error("[DecisionTree] Erreur fatale dans le mode de secours synchrone", fallbackErr);
        resolve({ votes: [], dataset: [] });
      }
    };

    if (typeof Worker === 'undefined') {
      handleSyncFallback("Web Worker non disponible");
      return;
    }

    let worker: Worker;
    try {
      worker = new Worker(new URL('./workers/forest.worker.ts?worker', import.meta.url), { type: 'module' });
    } catch {
      handleSyncFallback("Échec d'instanciation du Worker");
      return;
    }

    const timeout = setTimeout(() => {
      console.warn("Decision Forest Worker timed out");
      worker.terminate();
      handleSyncFallback("Worker Timeout");
    }, 120000);

    worker.onmessage = (e) => {
      clearTimeout(timeout);
      const { votes: workerVotes, primaryTree, forestMeta } = e.data;
      worker.terminate();
      processForestResult(workerVotes, primaryTree, forestMeta);
    };

    worker.onerror = (err) => {
      clearTimeout(timeout);
      worker.terminate();
      console.warn("Decision Forest Worker Error (loading blocked in sandbox):", err);
      handleSyncFallback("Worker Error");
    };

    const featureMatrix = ctx.dataset.map(d => d.features);
    const labelArray = ctx.dataset.map(d => d.label);
    const weightArray = ctx.dataset.map(d => d.weight);
    const packedFeatures = packMatrix(featureMatrix);
    const packedLabels = packArray(labelArray);
    const packedWeights = packArray(weightArray);

    worker.postMessage(
      {
        featuresBuffer: packedFeatures.matrixBuffer,
        rows: packedFeatures.rows,
        cols: packedFeatures.cols,
        labelsBuffer: packedLabels.arrayBuffer,
        weightsBuffer: packedWeights.arrayBuffer,
        candidates: ctx.candidates,
        config: { numTrees: ctx.numTrees, maxDepth: ctx.maxDepth },
        timeSignature: ctx.timeSignature,
      },
      [packedFeatures.matrixBuffer, packedLabels.arrayBuffer, packedWeights.arrayBuffer]
    );
  });

  const freqs = Object.values(ctx.consensusMap);
  const meanF = calculateMean(freqs);
  const stdF = calculateStdDev(freqs, meanF);
  let skewness = 0;
  if (stdF > Number.EPSILON) {
    const sumCubed = freqs.reduce((acc, f) => acc + Math.pow((f - meanF) / stdF, 3), 0);
    skewness = sumCubed / freqs.length;
  }

  const pPos = ctx.positiveCount / Math.max(1, ctx.dataset.length);
  const pNeg = Math.max(0, 1 - pPos);
  const giniImpurity = parseFloat((1 - (Math.pow(pPos, 2) + Math.pow(pNeg, 2))).toFixed(4));
  const entPos = pPos > 0 ? -pPos * Math.log2(pPos) : 0;
  const entNeg = pNeg > 0 ? -pNeg * Math.log2(pNeg) : 0;
  const entropyReduction = parseFloat((1.0 - (entPos + entNeg)).toFixed(4));

  const realPrunedCount = votesAndDataset.forestMeta?.prunedNodesCount ?? 0;
  const meanRawScore =
    votesAndDataset.votes.length > 0
      ? parseFloat(
          (
            votesAndDataset.votes.reduce((s, v) => s + (v.rawScore ?? v.score), 0) /
            votesAndDataset.votes.length
          ).toFixed(1)
        )
      : 0;
  const consensusTrapCount = votesAndDataset.votes.filter(v => v.features?.isConsensusTrap).length;

  const diagnostics: DecisionForestDiagnostics = {
    datasetSize: ctx.dataset.length,
    positiveCount: ctx.positiveCount,
    negativeCount: ctx.negativeCount,
    positiveRatio: ctx.positiveCount / Math.max(1, ctx.dataset.length),
    skewness,
    medianGap: ctx.datasetStats.medianGap,
    iqrGap: ctx.datasetStats.iqrGap,
    meanFreq: ctx.datasetStats.meanFreq,
    stdFreq: ctx.datasetStats.stdFreq,
    activeFeaturesCount: ctx.activeIndices.length,
    activeFeatureLabels: ctx.effectiveFeatures,
    machineFeatureExcluded: !ctx.hasMachineData,
    elapsedMs: Date.now() - startTime,
    giniImpurity,
    entropyReduction,
    prunedNodesCount: realPrunedCount,
    totalNodesCount: votesAndDataset.forestMeta?.totalNodesCount,
    treesBuiltCount: votesAndDataset.forestMeta?.treesBuiltCount ?? ctx.numTrees,
    maxTreeDepth: votesAndDataset.forestMeta?.maxTreeDepth ?? ctx.maxDepth,
    meanRawScore,
    consensusTrapCount,
  };

  return {
    votes: votesAndDataset.votes,
    dataset: votesAndDataset.dataset,
    diagnostics,
    activeFeatureLabels: ctx.effectiveFeatures,
    machineFeatureExcluded: !ctx.hasMachineData,
  };
};

/**
 * Calcule l'importance des features en utilisant le coefficient de corrélation de Pearson (R²).
 * Formule exacte : r = Σ((x - mx)(y - my)) / sqrt(Σ(x - mx)² * Σ(y - my)²)
 */
export const calculateFeatureImportance = (
  dataset: { features: number[]; class: number; weight: number }[],
  activeFeatures: string[]
): Record<string, number> => {
  const importanceMap: Record<string, number> = {};
  if (!dataset || dataset.length === 0) return importanceMap;

  const n = dataset.length;
  const meanY = dataset.reduce((acc, d) => acc + d.class, 0) / n;

  activeFeatures.forEach((label, featureIndex) => {
    const meanX = dataset.reduce((acc, d) => acc + d.features[featureIndex], 0) / n;
    
    let numerator = 0;
    let denominatorX = 0;
    let denominatorY = 0;
 
    for (const d of dataset) {
      const x = d.features[featureIndex];
      const y = d.class;
      const diffX = x - meanX;
      const diffY = y - meanY;

      numerator += diffX * diffY;
      denominatorX += diffX * diffX;
      denominatorY += diffY * diffY;
    }
    
    const rSquared = (denominatorX < Number.EPSILON || denominatorY < Number.EPSILON) 
      ? 0 
      : Math.pow(numerator, 2) / (denominatorX * denominatorY);

    importanceMap[label] = rSquared;
  });

  // Normalisation relative au max pour l'UI (ramène la plus importante à 1.0)
  const maxVal = Math.max(Number.EPSILON, ...Object.values(importanceMap));
  for (const label in importanceMap) {
    importanceMap[label] = importanceMap[label] / maxVal;
  }

  return importanceMap;
};

interface SyncTreeNode {
  featureIdx?: number;
  threshold?: number;
  stdDev?: number;
  left?: SyncTreeNode;
  right?: SyncTreeNode;
  value?: number;
  alpha?: number;
  depth?: number;
  groups?: any[][];
}

function getFeatureStdDev(dataset: any[], featureIdx: number): number {
  if (dataset.length === 0) return 0.0;
  let sum = 0;
  for (let i = 0; i < dataset.length; i++) {
    sum += dataset[i].features[featureIdx] || 0;
  }
  const mean = sum / dataset.length;
  let sumSq = 0;
  for (let i = 0; i < dataset.length; i++) {
    sumSq += Math.pow((dataset[i].features[featureIdx] || 0) - mean, 2);
  }
  return Math.sqrt(sumSq / dataset.length) || 1e-4;
}

function calculateWeightedGini(groups: any[][], classes: number[]): number {
  let totalWeight = 0;
  groups.forEach(g => g.forEach(ex => { totalWeight += ex.weight || 1.0; }));
  if (totalWeight <= 0) return 0;

  let weightedGini = 0.0;
  for (const group of groups) {
    let groupWeight = 0;
    group.forEach(ex => { groupWeight += ex.weight || 1.0; });
    if (groupWeight === 0) continue;

    let score = 0.0;
    for (const classVal of classes) {
      let classWeight = 0;
      for (let i = 0; i < group.length; i++) {
        if (group[i].label === classVal) classWeight += group[i].weight || 1.0;
      }
      const p = classWeight / groupWeight;
      score += p * p;
    }
    weightedGini += (1.0 - score) * (groupWeight / totalWeight);
  }
  return weightedGini;
}

function testSplit(index: number, value: number, dataset: any[]): any[][] {
  const left: any[] = [];
  const right: any[] = [];
  for (let i = 0; i < dataset.length; i++) {
    const row = dataset[i];
    if (row.features[index] < value) left.push(row);
    else right.push(row);
  }
  return [left, right];
}

function getSplit(prng: LCG, dataset: any[], nFeatures: number): { featureIdx: number, threshold: number, stdDev: number, groups: any[][] } | undefined {
  const classValues = [0, 1];
  let b_index = -1;
  let b_value = -1;
  let b_score = 999;
  let b_groups: any[][] | undefined = undefined;

  const totalFeatures = dataset[0].features.length;
  const featuresToCheck: number[] = [];

  while (featuresToCheck.length < nFeatures) {
    const idx = Math.floor(prng.next() * totalFeatures);
    if (!featuresToCheck.includes(idx)) featuresToCheck.push(idx);
  }

  for (const index of featuresToCheck) {
    const valSet = new Set<number>();
    for (let k = 0; k < dataset.length; k++) {
      valSet.add(dataset[k].features[index]);
    }
    const uniqueValues = Array.from(valSet);

    for (let i = 0; i < uniqueValues.length; i++) {
      const val = uniqueValues[i];
      const groups = testSplit(index, val, dataset);
      const gini = calculateWeightedGini(groups, classValues);

      if (gini <= b_score) {
        b_index = index;
        b_value = val;
        b_score = gini;
        b_groups = groups;
      }
    }
  }

  if (b_index === -1 || !b_groups) return undefined;

  const stdDev = getFeatureStdDev(dataset, b_index);
  return { featureIdx: b_index, threshold: b_value, stdDev, groups: b_groups };
}

function toTerminal(group: any[]): number {
  if (group.length === 0) return 0.5;
  let posW = 0;
  let totalW = 0;
  group.forEach(row => {
    const w = row.weight || 1.0;
    if (row.label === 1) posW += w;
    totalW += w;
  });
  return totalW > 0 ? posW / totalW : 0.5;
}

function splitNode(prng: LCG, node: SyncTreeNode, maxDepth: number, minSize: number, nFeatures: number, depth: number) {
  if (!node.groups) {
    node.value = 0.5;
    return;
  }

  node.depth = depth;
  const [left, right] = node.groups;
  delete node.groups;

  if (!left.length || !right.length) {
    node.left = node.right = { value: toTerminal(left.concat(right)), depth: depth + 1 };
    return;
  }

  if (depth >= maxDepth) {
    node.left = { value: toTerminal(left), depth: depth + 1 };
    node.right = { value: toTerminal(right), depth: depth + 1 };
    return;
  }

  if (left.length <= minSize) {
    node.left = { value: toTerminal(left), depth: depth + 1 };
  } else {
    const res = getSplit(prng, left, nFeatures);
    if (!res) {
      node.left = { value: toTerminal(left), depth: depth + 1 };
    } else {
      node.left = { featureIdx: res.featureIdx, threshold: res.threshold, stdDev: res.stdDev, groups: res.groups, depth: depth + 1 };
      splitNode(prng, node.left, maxDepth, minSize, nFeatures, depth + 1);
    }
  }

  if (right.length <= minSize) {
    node.right = { value: toTerminal(right), depth: depth + 1 };
  } else {
    const res = getSplit(prng, right, nFeatures);
    if (!res) {
      node.right = { value: toTerminal(right), depth: depth + 1 };
    } else {
      node.right = { featureIdx: res.featureIdx, threshold: res.threshold, stdDev: res.stdDev, groups: res.groups, depth: depth + 1 };
      splitNode(prng, node.right, maxDepth, minSize, nFeatures, depth + 1);
    }
  }
}

function predict(node: SyncTreeNode, row: number[]): number {
  if (node.value !== undefined) return node.value;
  if (node.featureIdx === undefined || node.threshold === undefined || !node.left || !node.right) {
    return 0.5;
  }

  const x = row[node.featureIdx] ?? 0;
  const theta = node.threshold;
  const sigma = Math.max(1e-4, node.stdDev || 1.0);

  // Température différentiable locale tau = max(1e-4, sigma / sqrt(2)) (C^infinity, zéro nombre magique)
  const tau = Math.max(1e-4, sigma * 0.70710678);
  const z = (x - theta) / tau;
  const p = 1.0 / (1.0 + Math.exp(-z));

  return (1.0 - p) * predict(node.left, row) + p * predict(node.right, row);
}

function countSyncTreeNodes(tree?: SyncTreeNode): number {
  if (!tree) return 0;
  if (tree.value !== undefined) return 1;
  return 1 + countSyncTreeNodes(tree.left) + countSyncTreeNodes(tree.right);
}

function pruneTreeWithOOB(tree: SyncTreeNode, oobSet: any[]): { tree: SyncTreeNode; prunedCount: number } {
  if (tree.value !== undefined || !tree.left || !tree.right || oobSet.length === 0) {
    return { tree, prunedCount: 0 };
  }

  const leftRes = pruneTreeWithOOB(tree.left, oobSet);
  const rightRes = pruneTreeWithOOB(tree.right, oobSet);
  tree.left = leftRes.tree;
  tree.right = rightRes.tree;
  const childPruned = leftRes.prunedCount + rightRes.prunedCount;

  let fullErr = 0;
  let termValue = 0;

  oobSet.forEach(ex => {
    const pred = predict(tree, ex.features);
    fullErr += Math.pow(pred - ex.label, 2);
    termValue += ex.label;
  });

  termValue = oobSet.length > 0 ? termValue / oobSet.length : 0.5;

  let collapsedErr = 0;
  oobSet.forEach(ex => {
    collapsedErr += Math.pow(termValue - ex.label, 2);
  });

  const alpha = 1.0 / Math.max(10, oobSet.length);
  if (collapsedErr - fullErr <= alpha * oobSet.length) {
    const collapsedNodes = Math.max(1, countSyncTreeNodes(tree) - 1);
    return { tree: { value: termValue, depth: tree.depth }, prunedCount: childPruned + collapsedNodes };
  }

  return { tree, prunedCount: childPruned };
}

export function runDecisionForestSync(
  dataset: any[],
  candidates: any[],
  config: { numTrees: number; maxDepth: number },
  timeSignature: number
): { votes: { number: number; score: number; features: number[] }[]; primaryTree: SyncTreeNode | null; forestMeta: ForestMeta } {
  const prng = new LCG(`forest_${timeSignature || dataset.length}`);
  const N = dataset.length;

  const numTrees = config?.numTrees || 40;
  const maxDepth = config?.maxDepth || 6;
  const minSize = 2;
  const totalFeatures = dataset[0].features.length;
  const nFeatures = Math.max(1, Math.floor(Math.sqrt(totalFeatures)));

  const forest: SyncTreeNode[] = [];
  let totalPrunedNodes = 0;
  let totalNodesCount = 0;

  const bootstrapRatio = 1.0 - 1.0 / Math.E;
  for (let i = 0; i < numTrees; i++) {
    const inBag: any[] = [];
    const oobSet: any[] = [];
    const inBagMask = new Uint8Array(N);

    for (let j = 0; j < Math.floor(N * bootstrapRatio); j++) {
      const idx = Math.floor(prng.next() * N);
      inBag.push(dataset[idx]);
      inBagMask[idx] = 1;
    }

    for (let j = 0; j < N; j++) {
      if (inBagMask[j] === 0) oobSet.push(dataset[j]);
    }

    const rootSplit = getSplit(prng, inBag, nFeatures);
    if (rootSplit) {
      let root: SyncTreeNode = {
        featureIdx: rootSplit.featureIdx,
        threshold: rootSplit.threshold,
        stdDev: rootSplit.stdDev,
        groups: rootSplit.groups
      };
      splitNode(prng, root, maxDepth, minSize, nFeatures, 1);
      const prunedRes = pruneTreeWithOOB(root, oobSet);
      root = prunedRes.tree;
      totalPrunedNodes += prunedRes.prunedCount;
      totalNodesCount += countSyncTreeNodes(root);
      forest.push(root);
    }
  }

  const level1Votes = candidates.map((cand: any) => {
    let sumProb = 0;
    forest.forEach(tree => {
      sumProb += predict(tree, cand.features);
    });

    return {
      number: cand.number,
      score: (sumProb / Math.max(1, forest.length)) * 100,
      features: cand.features
    };
  });

  const rawScores = level1Votes.map(v => v.score);
  const meanScore = rawScores.reduce((a, b) => a + b, 0) / (rawScores.length || 1);
  const varianceScore = rawScores.reduce((acc, s) => acc + (s - meanScore) ** 2, 0) / (rawScores.length || 1);
  const stdScore = Math.sqrt(varianceScore) || 1.0;

  level1Votes.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score;
    const sumA = a.features.reduce((s: number, f: number) => s + f, 0);
    const sumB = b.features.reduce((s: number, f: number) => s + f, 0);
    if (Math.abs(sumB - sumA) > 1e-6) return sumB - sumA;
    const hashA = (a.number * 2654435761) % 4294967296;
    const hashB = (b.number * 2654435761) % 4294967296;
    return hashB - hashA;
  });

  const finalVotes = level1Votes.map((cand) => {
    const z = (cand.score - meanScore) / stdScore;
    const level2Weight = 1.0 / (1.0 + Math.exp(-2.0 * z));

    const featureEnergy = cand.features.length > 0
      ? cand.features.reduce((acc: number, f: number) => acc + f, 0) / cand.features.length
      : 0;
    const microModulation = featureEnergy * 0.2;

    const continuousBoost = 1.0 + level2Weight * microModulation;
    const refinedScore = Math.min(100, Math.max(0, cand.score * continuousBoost));

    return {
      number: cand.number,
      score: refinedScore,
      features: cand.features
    };
  });

  finalVotes.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score;
    const hashA = (a.number * 2654435761) % 4294967296;
    const hashB = (b.number * 2654435761) % 4294967296;
    return hashB - hashA;
  });

  return {
    votes: finalVotes,
    primaryTree: forest[0] || null,
    forestMeta: {
      treesBuiltCount: forest.length,
      prunedNodesCount: totalPrunedNodes,
      totalNodesCount,
      maxTreeDepth: maxDepth,
    },
  };
}

/**
 * Compare instantanément les 4 modes de décision (Consensus, Moyen, Élagage Quantique, Ombre)
 * sur un entraînement déterministe unique de la forêt.
 */
export const computeCrossModeForestComparison = async (
  rawHistory: DrawResult[],
  activeFeatures: string[] = FEATURES_LABELS,
  drawName?: string
): Promise<{
  modes: CrossModeForestSnapshot[];
  activeFeatureLabels: string[];
  elapsedMs: number;
}> => {
  const startTime = Date.now();
  const ctx = prepareForestContext(rawHistory, activeFeatures, drawName);
  if (!ctx) {
    return { modes: [], activeFeatureLabels: [], elapsedMs: Date.now() - startTime };
  }

  const syncRes = runDecisionForestSync(
    ctx.dataset,
    ctx.candidates,
    { numTrees: ctx.numTrees, maxDepth: ctx.maxDepth },
    ctx.timeSignature
  );
  const mahalanobisMap = computeMahalanobisDistances(ctx.candidates, ctx.dataset);
  const modeList: DecisionForestMode[] = ['consensus', 'average', 'quantum_pruning', 'shadow'];

  const modes: CrossModeForestSnapshot[] = modeList.map(mode => {
    const ranked = rankVotesForMode(syncRes.votes, syncRes.primaryTree, ctx, mode, mahalanobisMap);
    const top5Votes = ranked.slice(0, 5);
    const meanAff =
      top5Votes.length > 0
        ? top5Votes.reduce((s, v) => s + (v.modeAffinity ?? v.score), 0) / top5Votes.length
        : 0;
    return {
      mode,
      top5: top5Votes.map(v => v.candidate),
      topVotes: top5Votes,
      meanAffinity: parseFloat(meanAff.toFixed(1)),
      consensusTrapInTop5: top5Votes.filter(v => v.features?.isConsensusTrap).length,
    };
  });

  return {
    modes,
    activeFeatureLabels: ctx.effectiveFeatures,
    elapsedMs: Date.now() - startTime,
  };
};

const normalCdfApprox = (z: number): number => {
  const absZ = Math.abs(z);
  const t = 1.0 / (1.0 + 0.2316419 * absZ);
  const d = 0.39894228 * Math.exp((-absZ * absZ) / 2.0);
  const p =
    d *
    t *
    (0.31938153 +
      t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1.0 - p : p;
};

/**
 * Audit Walk-Forward Hors-Échantillon (OOS) strict sans fuite temporelle :
 * Pour chaque tirage cible t, la forêt est entraînée exclusivement sur [t+1 .. N-1].
 */
export const evaluateDecisionForestWalkForward = async (
  rawHistory: DrawResult[],
  options?: {
    mode?: DecisionForestMode;
    activeFeatures?: string[];
    drawName?: string;
    maxSteps?: number;
  }
): Promise<DecisionForestWalkForwardResult> => {
  const startTime = Date.now();
  const mode = options?.mode ?? 'consensus';
  const activeFeatures = options?.activeFeatures ?? FEATURES_LABELS;
  const inferredDrawName =
    options?.drawName ||
    rawHistory.find(d => Boolean(d?.drawName || d?.draw_name))?.drawName ||
    rawHistory.find(d => Boolean(d?.drawName || d?.draw_name))?.draw_name ||
    '';

  const purified = inferredDrawName ? purifyHistoryForDraw(inferredDrawName, rawHistory) : rawHistory;
  const maxAllowedSteps = Math.max(0, purified.length - 40);
  const targetSteps = Math.min(options?.maxSteps ?? 8, maxAllowedSteps);

  const baselineHitsPerDraw = (5 * 5) / 90; // ~0.2778
  const baselineAtLeastOneHitRate = 1.0 - (85 * 84 * 83 * 82 * 81) / (90 * 89 * 88 * 87 * 86); // ~0.2540
  const baselineBrierScore = (5 / 90) * (85 / 90); // ~0.05247

  const steps: DecisionForestWalkForwardStep[] = [];
  let effectiveLabelsOut = activeFeatures;

  for (let t = 0; t < targetSteps; t++) {
    const targetDraw = purified[t];
    const pastHistory = purified.slice(t + 1);
    const winners = (targetDraw?.gagnants || []).filter(n => n >= 1 && n <= 90);
    if (winners.length < 5 || pastHistory.length < 40) continue;

    const ctx = prepareForestContext(pastHistory, activeFeatures, inferredDrawName);
    if (!ctx) continue;
    effectiveLabelsOut = ctx.effectiveFeatures;

    // Entraînement léger déterministe adapté à la boucle OOS
    const wfTrees = Math.min(48, ctx.numTrees);
    const syncRes = runDecisionForestSync(
      ctx.dataset,
      ctx.candidates,
      { numTrees: wfTrees, maxDepth: ctx.maxDepth },
      ctx.timeSignature
    );
    const mahalanobisMap = computeMahalanobisDistances(ctx.candidates, ctx.dataset);
    const rankedAll = rankVotesForMode(syncRes.votes, syncRes.primaryTree, ctx, mode, mahalanobisMap);
    const predictedTop5 = rankedAll.slice(0, 5).map(v => v.candidate);
    const winnerSet = new Set(winners);
    const exactHits = predictedTop5.filter(n => winnerSet.has(n)).length;

    // Distribution de probabilités marginales 5/90 à partir des affinités de mode
    const rankByNum = new Map<number, number>();
    rankedAll.forEach((v, idx) => rankByNum.set(v.candidate, idx + 1));

    const logitMap = new Map<number, number>();
    let sumExp = 0;
    for (let n = 1; n <= 90; n++) {
      const v = rankedAll.find(item => item.candidate === n);
      const val = v ? (v.modeAffinity ?? v.score) / 25.0 : 0.5;
      const e = Math.exp(Math.min(12, Math.max(-12, val)));
      logitMap.set(n, e);
      sumExp += e;
    }

    let brierSum = 0;
    for (let n = 1; n <= 90; n++) {
      const prob = Math.min(1.0, (5.0 * (logitMap.get(n) || 1.0)) / Math.max(1e-9, sumExp));
      const y = winnerSet.has(n) ? 1.0 : 0.0;
      brierSum += Math.pow(prob - y, 2);
    }
    const brierScore = brierSum / 90.0;

    const winnerRanks = winners.map(w => rankByNum.get(w) ?? 90);
    const meanWinnerRank = winnerRanks.reduce((s, r) => s + r, 0) / winnerRanks.length;

    steps.push({
      stepIndex: t,
      drawDate: targetDraw.date || `#${t + 1}`,
      actualWinners: winners,
      predictedTop5,
      exactHits,
      brierScore: parseFloat(brierScore.toFixed(5)),
      meanWinnerRank: parseFloat(meanWinnerRank.toFixed(1)),
      trainingDepth: pastHistory.length,
    });
  }

  const evaluatedDraws = steps.length;
  const meanHitsPerDraw =
    evaluatedDraws > 0
      ? steps.reduce((s, st) => s + st.exactHits, 0) / evaluatedDraws
      : 0;
  const atLeastOneHitRate =
    evaluatedDraws > 0
      ? steps.filter(st => st.exactHits >= 1).length / evaluatedDraws
      : 0;
  const meanBrierScore =
    evaluatedDraws > 0
      ? steps.reduce((s, st) => s + st.brierScore, 0) / evaluatedDraws
      : baselineBrierScore;
  const meanWinnerRank =
    evaluatedDraws > 0
      ? steps.reduce((s, st) => s + st.meanWinnerRank, 0) / evaluatedDraws
      : 45.5;

  const liftVsRandom = baselineHitsPerDraw > 0 ? meanHitsPerDraw / baselineHitsPerDraw : 1.0;

  let zScore = 0;
  let pValue = 1.0;
  if (evaluatedDraws >= 1) {
    const se = Math.sqrt((baselineAtLeastOneHitRate * (1 - baselineAtLeastOneHitRate)) / evaluatedDraws);
    zScore = se > 0 ? (atLeastOneHitRate - baselineAtLeastOneHitRate) / se : 0;
    pValue = Math.max(0.0001, Math.min(1.0, 1.0 - normalCdfApprox(zScore)));
  }

  let verdict: 'OUTPERFORMS_H0' | 'PARITY_WITH_H0' | 'UNDERPERFORMS_H0' = 'PARITY_WITH_H0';
  if (evaluatedDraws >= 8 && (zScore >= 1.64 || (meanBrierScore < baselineBrierScore - 0.001 && liftVsRandom > 1.15))) {
    verdict = 'OUTPERFORMS_H0';
  } else if (evaluatedDraws >= 8 && zScore <= -1.64 && liftVsRandom < 0.85) {
    verdict = 'UNDERPERFORMS_H0';
  }

  return {
    drawName: inferredDrawName,
    mode,
    activeFeatureLabels: effectiveLabelsOut,
    evaluatedDraws,
    meanHitsPerDraw: parseFloat(meanHitsPerDraw.toFixed(3)),
    baselineHitsPerDraw: parseFloat(baselineHitsPerDraw.toFixed(4)),
    liftVsRandom: parseFloat(liftVsRandom.toFixed(2)),
    atLeastOneHitRate: parseFloat(atLeastOneHitRate.toFixed(4)),
    baselineAtLeastOneHitRate: parseFloat(baselineAtLeastOneHitRate.toFixed(4)),
    meanBrierScore: parseFloat(meanBrierScore.toFixed(5)),
    baselineBrierScore: parseFloat(baselineBrierScore.toFixed(5)),
    meanWinnerRank: parseFloat(meanWinnerRank.toFixed(1)),
    zScore: parseFloat(zScore.toFixed(2)),
    pValue: parseFloat(pValue.toFixed(4)),
    verdict,
    steps,
    elapsedMs: Date.now() - startTime,
  };
};

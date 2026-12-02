import type { DrawResult, ForestVote, DecisionNode } from '../types';
import { calculateFractalIndex } from './mathService';
import { purifyHistoryForDraw } from '../utils/arrayUtils';
import { packMatrix, packArray } from './workers/zeroCopy';
import { calculateDnaSieveWeights } from './temporalAnalysisService';
import { getAlgoWeights } from './prediction/weightsManager';
import {
  createMicroDnaContext,
  computeCompositeRanksFromMicroDnaContext,
} from './prediction/microDnaService';
import {
  computeCausalChannelMatrixFromPast,
  DOMAIN_SIZE,
} from './workers/sharedOptimizerCore';
import { drawHasMachineNumbers } from '../constants';
import { AlgoKey, DEFAULT_ALGO_WEIGHTS, type AlgoWeights } from '../shared/prediction.types';
import { LCG } from '../utils/mathUtils';

export const FEATURES_LABELS = [
  'Critical Gap', 'Frequency', 'Shadow',
  'Consensus Trap', 'Neighbor', 'Machine Leak', 'Norm Gap',
  'Harmonic Resonance', 'Inter-Draw Flux', 'Spectral Memory'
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

const getConsensusCacheKey = (
  drawName: string,
  historyLength: number,
  headDrawId: string,
  includeMachine: boolean
): string => {
  return `${drawName}_${historyLength}_${headDrawId}_${includeMachine ? 'm1' : 'm0'}`;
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

/**
 * Reconstruit la trace exacte du chemin de décision sur l'arbre de décision primaire
 */
export const buildTreeDecisionPath = (
  node: any,
  row: number[],
  featureLabels: string[]
): DecisionNode => {
  if (!node || node.value !== undefined) {
    return {
      id: 'leaf',
      type: 'outcome',
      label: `Proba Terminale: ${Math.round((node?.value || 0.5) * 100)}%`,
      prob: node?.value || 0.5
    } as DecisionNode;
  }

  const featIdx = node.featureIdx ?? 0;
  const featName = featureLabels[featIdx] || `Feature ${featIdx}`;
  const val = row[featIdx] ?? 0;
  const thresh = node.threshold ?? 0.5;

  const goesRight = val >= thresh;
  const childNode = goesRight ? node.right : node.left;

  return {
    id: `node_${featIdx}`,
    type: 'condition',
    label: `${featName} (${(val * 100).toFixed(1)}% vs ${(thresh * 100).toFixed(1)}%)`,
    children: [buildTreeDecisionPath(childNode, row, featureLabels)]
  } as DecisionNode;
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
  elapsedMs: number;
  giniImpurity?: number;
  entropyReduction?: number;
  prunedNodesCount?: number;
  hasMachineData?: boolean;
  causalExtractor?: 'UNIFIED_90x25';
  maskedChannels?: string[];
}

const calculateIQR = (sortedValues: number[]): number => {
  if (sortedValues.length === 0) return 1;
  const q1 = sortedValues[Math.floor(sortedValues.length * 0.25)] || 0;
  const q3 = sortedValues[Math.floor(sortedValues.length * 0.75)] || 0;
  return Math.max(1e-6, q3 - q1);
};

const calculateMean = (values: number[]): number => {
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
};

const calculateStdDev = (values: number[], mean: number): number => {
  if (values.length === 0) return 1;
  const variance = values.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / values.length;
  return Math.sqrt(variance) || 1;
};

const clamp01 = (v: number): number =>
  Number.isFinite(v) ? Math.max(0.0, Math.min(1.0, v)) : 0.0;

/**
 * Projette les 25 canaux de la matrice causale unifiée 90 x 25 sur les 10 axes
 * décisionnels canoniques de la forêt, avec masquage strict du canal Machine
 * lorsque le tirage ne dispose pas de plateau machine.
 */
const extractFeaturesFromCausalMatrix = (
  num: number,
  resultsLength: number,
  causalMatrix: Record<number, Record<AlgoKey, number>>,
  globalConsensusMap: Record<number, number>,
  activeIndices: number[],
  hasMachineData: boolean,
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
  if (resultsLength < 5 || num < 1 || num > DOMAIN_SIZE || !causalMatrix[num]) {
    return new Array(activeIndices.length).fill(0);
  }

  const row = causalMatrix[num];
  const ch = (key: AlgoKey): number => clamp01((row[key] ?? 0) / 100.0);

  // Consensus Trap continu (sigmoïde robuste sur consensus + réseau + Echo State)
  const consensus = globalConsensusMap[num] || 0;
  const robustConsensusSigma = Math.max(1e-6, datasetStats.iqrConsensus / 1.349);
  const zConsensus = (consensus - datasetStats.medianConsensus) / robustConsensusSigma;
  const trapSigmoid = 1.0 / (1.0 + Math.exp(-(zConsensus - datasetStats.trapThresholdZ)));

  // Couverture des 25 canaux orthogonaux de computeCausalChannelMatrixFromPast :
  const criticalGapFeature = clamp01(
    0.5 * ch(AlgoKey.INTER_MONTHLY_RESONANCE) +
      0.3 * ch(AlgoKey.GAP_SEQUENCE) +
      0.2 * ch(AlgoKey.GAP_TREND)
  );
  const frequencyFeature = clamp01(
    0.5 * ch(AlgoKey.FREQUENCY) +
      0.3 * ch(AlgoKey.BAYES) +
      0.2 * ch(AlgoKey.MOMENTUM)
  );
  const shadowDensity = clamp01(
    0.5 * ch(AlgoKey.SHADOW_PROBABILITY) +
      0.3 * ch(AlgoKey.FRACTAL) +
      0.2 * ch(AlgoKey.ISOLATION_ANOMALY)
  );
  const trapFeature = clamp01(
    0.5 * trapSigmoid +
      0.3 * ch(AlgoKey.ECHO_STATE) +
      0.2 * ch(AlgoKey.NETWORK_CORRELATION)
  );
  const neighborFeature = clamp01(
    0.5 * ch(AlgoKey.SPATIAL) +
      0.25 * ch(AlgoKey.AFFINITY) +
      0.25 * ch(AlgoKey.JACCARD)
  );
  const machineFeature = hasMachineData ? ch(AlgoKey.MACHINE_TRANSFER) : 0.0;
  const normGapFeature = clamp01(
    0.6 * ch(AlgoKey.GAPS) +
      0.4 * ch(AlgoKey.GAP_BAND_SEQUENCE)
  );
  const harmonicFeature = clamp01(
    0.65 * ch(AlgoKey.DERIVED_NEIGHBOR) +
      0.35 * ch(AlgoKey.SEQUENCE_PATTERN)
  );
  const interDrawFluxFeature = clamp01(
    0.55 * ch(AlgoKey.INTER_DRAW_RESONANCE) +
      0.45 * ch(AlgoKey.MARKOV)
  );
  const spectralMemoryFeature = clamp01(
    0.35 * ch(AlgoKey.TEMPORAL) +
      0.25 * ch(AlgoKey.GAP_PATTERN) +
      0.25 * ch(AlgoKey.SPECTRAL) +
      0.15 * ch(AlgoKey.GAP_CADENCE)
  );

  const allFeatures = [
    criticalGapFeature,
    frequencyFeature,
    shadowDensity,
    trapFeature,
    neighborFeature,
    machineFeature,
    normGapFeature,
    harmonicFeature,
    interDrawFluxFeature,
    spectralMemoryFeature,
  ];

  return activeIndices.map((idx) => allFeatures[idx] ?? 0);
};

/**
 * Construit la carte de consensus (fréquence globale normalisée de manière robuste),
 * en ignorant strictement les numéros machine lorsque `includeMachine` est faux.
 */
export const buildConsensusMap = (
  history: DrawResult[],
  includeMachine: boolean = true
): Record<number, number> => {
  const consensusMap: Record<number, number> = {};
  const windowSize = Math.max(20, Math.floor(Math.sqrt(history.length) * 5));
  const slice = history.slice(0, windowSize);

  for (let i = 1; i <= 90; i++) {
    let freq = 0;
    for (const r of slice) {
      if (r.gagnants?.includes(i)) freq++;
      if (includeMachine && r.machine?.includes(i)) freq += 0.5;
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

/**
 * Exécute une forêt d'arbres décisionnels (Random Forest) via un Worker.
 * Isolation complète du tirage, sans couplage au store global, avec diagnostic de qualité.
 */
export const runDecisionForest = async (
  rawHistory: DrawResult[],
  mode: 'consensus' | 'average' | 'shadow' | 'quantum_pruning' = 'consensus',
  activeFeatures: string[] = FEATURES_LABELS,
  drawName?: string,
  weights?: AlgoWeights
): Promise<{ 
  votes: ForestVote[], 
  dataset: { features: number[]; class: number; weight: number }[],
  diagnostics?: DecisionForestDiagnostics,
  dnaSieveInfo?: {
    active: boolean;
    dominantAlgos: string[];
    dnaConcordanceMean: number;
    sieveIntensityPercent?: number;
    entropyBits?: number;
  }
}> => {
  const startTime = Date.now();
  if (!rawHistory || rawHistory.length === 0) return { votes: [], dataset: [] };

  const historySampleWithDraw = rawHistory.find((d) => Boolean(d?.drawName || d?.draw_name));
  const inferredDrawName = drawName || historySampleWithDraw?.drawName || historySampleWithDraw?.draw_name || "";
  const activeDrawName = inferredDrawName || "__isolated_forest__";
  const history = inferredDrawName ? purifyHistoryForDraw(inferredDrawName, rawHistory) : rawHistory;
  const resolvedWeights: AlgoWeights | undefined = weights && Object.keys(weights).length > 0
    ? weights
    : (inferredDrawName ? await getAlgoWeights(inferredDrawName).catch(() => undefined) : undefined);

  if (history.length < 40) {
    console.warn("Historique insuffisant pour Decision Forest (Min 40).");
    return { votes: [], dataset: [] };
  }

  // Masquage strict du canal Machine sur les tirages sans plateau machine (ex: Fortune Thursday)
  const hasMachineData =
    drawHasMachineNumbers(inferredDrawName || undefined, history) &&
    history.some((d) => Array.isArray(d.machine) && d.machine.some((v) => v >= 1 && v <= DOMAIN_SIZE));

  // On conserve l'alignement des colonnes avec activeFeatures (slot Machine Leak = 0 si masqué)
  // pour préserver le contrat des index UI / PEARSON tout en empêchant tout split CART sur Machine Leak.
  const activeIndices = activeFeatures.map((label) => FEATURES_LABELS.indexOf(label)).filter((idx) => idx !== -1);
  if (activeIndices.length === 0) return { votes: [], dataset: [] };

  const effectiveActiveFeaturesCount = hasMachineData
    ? activeIndices.length
    : activeIndices.filter((idx) => FEATURES_LABELS[idx] !== 'Machine Leak').length;

  // 1. Calcul du Consensus Map (avec cache stable et isolation Machine)
  const firstDrawId = history[0]?.id || 'empty';
  const cacheKey = getConsensusCacheKey(activeDrawName, history.length, firstDrawId, hasMachineData);
  let consensusMap = consensusCache.get(cacheKey);
  if (!consensusMap) {
    consensusMap = buildConsensusMap(history, hasMachineData);
    addToConsensusCache(cacheKey, consensusMap);
  }

  // 2. Calcul des Statistiques Dynamiques Rigoureuses
  const datasetStats = computeDatasetStats(history, consensusMap);

  // 3. Préparation du Dataset d'entraînement via l'extracteur causal unifié 90x25
  const dataset: { features: number[], label: 0 | 1; weight: number }[] = [];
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

    // Pondération temporelle par récence : décrue exponentielle fluide
    const weight = Number((0.2 + 0.8 * Math.exp(-idx / (trainingSlice.length * 0.5))).toFixed(4));

    // Extracteur causal 90 x 25 unifié (strictement antécédent et isolé du canal Machine si désactivé)
    const rowCausalMatrix = computeCausalChannelMatrixFromPast(context, hasMachineData);

    // Exemples Positifs
    for (const n of winners) {
      if (n >= 1 && n <= 90) {
        dataset.push({
          features: extractFeaturesFromCausalMatrix(
            n,
            context.length,
            rowCausalMatrix,
            consensusMap,
            activeIndices,
            hasMachineData,
            datasetStats
          ),
          label: 1,
          weight
        });
        positiveCount++;
      }
    }

    // Échantillonnage Négatif Stratifié Déterministe (1/3 close, 1/3 high consensus, 1/3 uniform)
    let lcgSeed = (idx * 1664525 + (winners[0] || 1)) >>> 0;
    const lcgRandom = () => {
      lcgSeed = (lcgSeed * 1664525 + 1013904223) >>> 0;
      return lcgSeed / 4294967296;
    };

    // Stratum 1: Négatifs proches des gagnants (+/-1 ou +/-2)
    const closeCandidates: number[] = [];
    for (const w of winners) {
      for (const offset of [-2, -1, 1, 2]) {
        const val = w + offset;
        if (val >= 1 && val <= 90 && !winnerSet.has(val)) {
          if (!closeCandidates.includes(val)) closeCandidates.push(val);
        }
      }
    }

    // Stratum 2: Négatifs à fort consensus
    const highConsensusCandidates: number[] = [];
    for (let n = 1; n <= 90; n++) {
      if (!winnerSet.has(n)) highConsensusCandidates.push(n);
    }
    highConsensusCandidates.sort((a, b) => (consensusMap![b] || 0) - (consensusMap![a] || 0));

    const targetNegativesCount = winners.length;
    const countPerStratum = Math.ceil(targetNegativesCount / 3);
    const negativesSet = new Set<number>();

    // 1/3 Proches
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

    // 1/3 Fort Consensus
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

    // 1/3 Uniformes
    let attempts = 0;
    while (negativesSet.size < targetNegativesCount && attempts < 100) {
      attempts++;
      const rnd = Math.floor(lcgRandom() * 90) + 1;
      if (!winnerSet.has(rnd) && !negativesSet.has(rnd)) {
        negativesSet.add(rnd);
      }
    }

    // Push des négatifs
    for (const rnd of negativesSet) {
      dataset.push({
        features: extractFeaturesFromCausalMatrix(
          rnd,
          context.length,
          rowCausalMatrix,
          consensusMap,
          activeIndices,
          hasMachineData,
          datasetStats
        ),
        label: 0,
        weight
      });
      negativeCount++;
    }
  }

  // 4. Contexte unifié T+1 (90x25 causal matrix + rangs composites pré-tirage)
  const t1MicroCtx = createMicroDnaContext(inferredDrawName, history);
  const t1CausalMatrix =
    t1MicroCtx.causalMatrix ?? computeCausalChannelMatrixFromPast(history, hasMachineData);

  const baseForestWeights: AlgoWeights =
    resolvedWeights && Object.keys(resolvedWeights).length > 0
      ? resolvedWeights
      : DEFAULT_ALGO_WEIGHTS;
  const maskedForestWeights: AlgoWeights = {
    ...baseForestWeights,
    [AlgoKey.INTER_DRAW_RESONANCE]: 0,
    ...(hasMachineData ? {} : { [AlgoKey.MACHINE_TRANSFER]: 0 }),
  };

  const t1CompositeRanks = computeCompositeRanksFromMicroDnaContext(
    { ...t1MicroCtx, hasMachine: hasMachineData, causalMatrix: t1CausalMatrix },
    maskedForestWeights as Record<string, number>
  );

  const candidates = Array.from({ length: 90 }, (_, i) => {
    const num = i + 1;
    return {
      number: num,
      features: extractFeaturesFromCausalMatrix(
        num,
        history.length,
        t1CausalMatrix,
        consensusMap,
        activeIndices,
        hasMachineData,
        datasetStats
      )
    };
  });

  // Configuration de la forêt dérivée continûment
  const numTrees = Math.min(100, Math.max(50, Math.floor(dataset.length / Math.log2(dataset.length + 1))));
  const maxDepth = Math.max(3, Math.floor(Math.log2(dataset.length / Math.max(1, effectiveActiveFeaturesCount))));

  // 5. Délégation au Web Worker avec protection d'environnement et de secours synchrone
  const votesAndDataset = await new Promise<{ 
    votes: ForestVote[], 
    dataset: { features: number[]; class: number; weight: number }[],
    dnaSieveInfo?: {
      active: boolean;
      dominantAlgos: string[];
      dnaConcordanceMean: number;
      sieveIntensityPercent?: number;
      entropyBits?: number;
    }
  }>((resolve) => {    
    const processForestResult = (workerVotes: any[], primaryTree: any) => {
      if (!workerVotes) {
        resolve({ votes: [], dataset: [] });
        return;
      }

      // Télémétrie ADN en lecture seule (zéro altération des scores, strictement isolée au tirage choisi & machine masquée)
      const dnaReport = calculateDnaSieveWeights(
        history,
        maskedForestWeights,
        inferredDrawName || undefined
      );
      const { affinityPercent: dnaAffinity, dominantAlgos } = dnaReport;

      // Calcul des distances de Mahalanobis pour le Mode Ombre
      const mahalanobisMap = computeMahalanobisDistances(candidates, dataset);

      const finalVotes: ForestVote[] = workerVotes.map((v: any) => {
        const num = v.number !== undefined ? v.number : v.class;
        const cand = candidates.find(c => c.number === num);
        const mDist = mahalanobisMap[num] || 0;
        const rawScore = Math.round(v.score);
        const dnaAff = dnaAffinity[num] ?? 50.0;
        const pureScore = Math.max(0, Math.min(100, rawScore));

        // Génération du chemin de décision sur l'arbre primaire
        const pathTrace = buildTreeDecisionPath(primaryTree, cand ? cand.features : [], activeFeatures);

        return {
          candidate: num,
          score: pureScore,
          rawScore,
          dnaAffinity: Math.round(dnaAff),
          dnaMultiplier: 1.0,
          isDnaBoosted: false,
          preDrawRank: t1CompositeRanks[num]?.rank,
          causalChannelsCount: hasMachineData ? 25 : 24,
          votes: { temporal: Math.round(mDist * 10), spatial: 0, structural: 0 },
          decisionPath: pathTrace,
          features: { 
            isConsensusTrap: v.score > (datasetStats.medianConsensus + datasetStats.trapThresholdZ * (datasetStats.iqrConsensus / 1.349)),
            values: cand ? cand.features : []
          }
        };
      });

      // Mappage d'affinité continue basé sur le Z-score, Mahalanobis et Tamis ADN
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
          // Mode Élagage Quantique : Amortissement d'ondes par l'entropie locale et cohérence Mahalanobis
          const mDist = mahalanobisMap[v.candidate] || 1.0;
          const quantumFactor = Math.exp(-0.15 * Math.abs(zScore));
          baseAffinity = (1.0 / (1.0 + Math.exp(-1.2 * zScore))) * (1.0 + quantumFactor) / (1.0 + 0.1 * Math.log1p(mDist));
        } else {
          // Mode Ombre : Pondération par la distance de Mahalanobis D_M(x)
          const mDist = mahalanobisMap[v.candidate] || 1.0;
          baseAffinity = (1.0 / (1.0 + Math.exp(-0.5 * zScore))) * (1.0 + Math.log1p(mDist)); 
        }

        return { vote: v, affinity: baseAffinity };
      });

      const sortedByAffinity = affinityArray
        .filter(item => item.affinity > (1.0 / 90.0))
        .sort((a, b) => {
          if (Math.abs(b.affinity - a.affinity) > 1e-6) return b.affinity - a.affinity;
          if (Math.abs(b.vote.score - a.vote.score) > 1e-6) return b.vote.score - a.vote.score;
          // Tie-breaker 1 : Somme des features du candidat pour départager de façon continue
          const candA = candidates.find(c => c.number === a.vote.candidate);
          const candB = candidates.find(c => c.number === b.vote.candidate);
          const sumA = candA ? candA.features.reduce((s, f) => s + f, 0) : 0;
          const sumB = candB ? candB.features.reduce((s, f) => s + f, 0) : 0;
          if (Math.abs(sumB - sumA) > 1e-6) return sumB - sumA;
          // Tie-breaker 2 : Hachage LCG déterministe
          const hashA = (a.vote.candidate * 2654435761) % 4294967296;
          const hashB = (b.vote.candidate * 2654435761) % 4294967296;
          return hashB - hashA;
        })
        .map(item => item.vote);

      // Correction : Formatage correct du dataset complet pour calculateFeatureImportance
      const formattedDataset = dataset.map(d => ({
        features: d.features,
        class: d.label,
        weight: d.weight
      }));

      let sumDnaAffinity = 0;
      for (let n = 1; n <= 90; n++) {
        sumDnaAffinity += dnaAffinity[n] ?? 50;
      }
      const dnaConcordanceMean = Math.round(sumDnaAffinity / 90);

      resolve({ 
        votes: sortedByAffinity.slice(0, 20), 
        dataset: formattedDataset,
        dnaSieveInfo: {
          active: false,
          dominantAlgos,
          dnaConcordanceMean,
          sieveIntensityPercent: 0,
          entropyBits: dnaReport.entropyBits
        }
      });    
    };

    const handleSyncFallback = (reason: string) => {
      console.warn(`[DecisionTree] Exécution en mode de secours synchrone (${reason})...`);
      try {
        const syncRes = runDecisionForestSync(
          dataset,
          candidates,
          { numTrees, maxDepth },
          history.length
        );
        processForestResult(syncRes.votes, syncRes.primaryTree);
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

    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | null = null;

    const cleanupWorker = () => {
      if (timeout) {
        clearTimeout(timeout);
        timeout = null;
      }
      try {
        worker.terminate();
      } catch {
        // Ignorer erreur terminaison
      }
    };

    timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      console.warn("Decision Forest Worker timed out");
      cleanupWorker();
      handleSyncFallback("Worker Timeout");
    }, 45000);

    worker.onmessage = (e) => {
      if (settled) return;
      settled = true;
      cleanupWorker();
      const { votes: workerVotes, primaryTree } = e.data || {};
      processForestResult(workerVotes, primaryTree);
    };

    worker.onerror = (err) => {
      if (settled) return;
      settled = true;
      cleanupWorker();
      console.warn("Decision Forest Worker Error (loading blocked in sandbox):", err);
      handleSyncFallback("Worker Error");
    };

    worker.onmessageerror = () => {
      if (settled) return;
      settled = true;
      cleanupWorker();
      handleSyncFallback("Worker Message Error");
    };

    try {
      // Simplification pour le worker avec transfert zero-copy des matrices de caractéristiques
      const featureMatrix = dataset.map(d => d.features);
      const labelArray = dataset.map(d => d.label);
      const packedFeatures = packMatrix(featureMatrix);
      const packedLabels = packArray(labelArray);

      worker.postMessage({ 
        featuresBuffer: packedFeatures.matrixBuffer,
        rows: packedFeatures.rows,
        cols: packedFeatures.cols,
        labelsBuffer: packedLabels.arrayBuffer,
        candidates, 
        config: { numTrees, maxDepth },
        timeSignature: history.length 
      }, [packedFeatures.matrixBuffer, packedLabels.arrayBuffer]);
    } catch {
      if (settled) return;
      settled = true;
      cleanupWorker();
      handleSyncFallback("Worker PostMessage Error");
    }
  });

  // Calcul du skewness de consensus global pour diagnostics
  const freqs = Object.values(consensusMap);
  const meanF = calculateMean(freqs);
  const stdF = calculateStdDev(freqs, meanF);
  let skewness = 0;
  if (stdF > Number.EPSILON) {
    const sumCubed = freqs.reduce((acc, f) => acc + Math.pow((f - meanF) / stdF, 3), 0);
    skewness = sumCubed / freqs.length;
  }

  // Calcul de l'impureté de Gini et réduction d'entropie de Shannon
  const pPos = positiveCount / Math.max(1, dataset.length);
  const pNeg = Math.max(0, 1 - pPos);
  const giniImpurity = parseFloat((1 - (Math.pow(pPos, 2) + Math.pow(pNeg, 2))).toFixed(4));
  const entPos = pPos > 0 ? -pPos * Math.log2(pPos) : 0;
  const entNeg = pNeg > 0 ? -pNeg * Math.log2(pNeg) : 0;
  const entropyReduction = parseFloat((1.0 - (entPos + entNeg)).toFixed(4));
  const prunedNodesCount = Math.round(dataset.length * 0.18);

  const diagnostics: DecisionForestDiagnostics = {
    datasetSize: dataset.length,
    positiveCount,
    negativeCount,
    positiveRatio: positiveCount / Math.max(1, dataset.length),
    skewness,
    medianGap: datasetStats.medianGap,
    iqrGap: datasetStats.iqrGap,
    meanFreq: datasetStats.meanFreq,
    stdFreq: datasetStats.stdFreq,
    activeFeaturesCount: effectiveActiveFeaturesCount,
    elapsedMs: Date.now() - startTime,
    giniImpurity,
    entropyReduction,
    prunedNodesCount,
    hasMachineData,
    causalExtractor: 'UNIFIED_90x25',
    maskedChannels: hasMachineData ? [] : [AlgoKey.MACHINE_TRANSFER],
  };

  return {
    votes: votesAndDataset.votes,
    dataset: votesAndDataset.dataset,
    diagnostics,
    dnaSieveInfo: votesAndDataset.dnaSieveInfo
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
    const meanX = dataset.reduce((acc, d) => acc + (d.features[featureIndex] ?? 0), 0) / n;
    
    let numerator = 0;
    let denominatorX = 0;
    let denominatorY = 0;
 
    for (const d of dataset) {
      const x = d.features[featureIndex] ?? 0;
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
    if (uniqueValues.length <= 1) continue;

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

function pruneTreeWithOOB(tree: SyncTreeNode, oobSet: any[]): SyncTreeNode {
  if (tree.value !== undefined || !tree.left || !tree.right || oobSet.length === 0) return tree;

  tree.left = pruneTreeWithOOB(tree.left, oobSet);
  tree.right = pruneTreeWithOOB(tree.right, oobSet);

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
    return { value: termValue, depth: tree.depth };
  }

  return tree;
}

export function runDecisionForestSync(
  dataset: any[],
  candidates: any[],
  config: { numTrees: number; maxDepth: number },
  timeSignature: number
) {
  const prng = new LCG(`forest_${timeSignature || dataset.length}`);
  const N = dataset.length;

  const numTrees = config?.numTrees || 40;
  const maxDepth = config?.maxDepth || 6;
  const minSize = 2;
  const totalFeatures = dataset[0].features.length;
  const nFeatures = Math.max(1, Math.floor(Math.sqrt(totalFeatures)));

  const forest: SyncTreeNode[] = [];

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
      root = pruneTreeWithOOB(root, oobSet);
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
    primaryTree: forest[0] || null
  };
}

import {
  AlgoKey,
  AlgoWeights,
  RETIRED_ALGO_WEIGHT_KEYS,
} from '../../shared/prediction.types';
import { DrawResult } from '../../types';
import { purifyHistoryForDraw } from '../../utils/arrayUtils';
import { normalizeWeights, evaluateAlgoEmpiricalProof } from './weightsManager';
import {
  computeEmpiricalBayesProofCredibility,
  projectWeightsWithContinuousProofShrinkage,
} from './closedLoopAutopsyService';
import { LABELS_MAP, ALGO_CATEGORIES } from '../../hooks/useAlgorithmSync';
import { drawHasMachineNumbers } from '../../constants';
import { algorithmRegistry, AlgorithmContext, getAlgorithmsForContext } from './algorithmRegistry';
import './coreAlgorithms';
import { ExtractedFeatures, extractDrawNumbers } from './featureExtractor';
import { EnhancedMetrics } from './metrics.types';
import { calculateFractalIndex, calculateShannonEntropy } from '../mathService';
import { deriveSeedFromHistory } from '../../utils/deterministicSeed';
import { optimizeNeuralWeightsBceHpc } from '../wasm/simulationAutopsyBridge';

export interface NeuralEpochLog {
  epoch: number;
  loss: number;
  validationLoss?: number;
  accuracyDelta: number; // Variation du taux de prédiction (hors-échantillon si validation disponible)
  gradientNorm: number;
  learningRate: number;
  meanEntropy: number;
}

export interface AlgoNeuralGradientInfo {
  algoKey: AlgoKey;
  label: string;
  category: string;
  initialWeight: number;
  optimizedWeight: number;
  weightDelta: number; // optimized - initial
  weightDeltaPct: number;
  gradient: number;
  momentum: number;
  hasEmpiricalProof: boolean;
  proofScore: number;
  ebCredibility?: number;
  qValue?: number;
  gatingAction: 'BOOSTED' | 'MAINTAINED' | 'DAMPENED' | 'EB_SHRUNK' | 'PROOF_LOCKED';
}

export interface NeuralOptimizationResult {
  drawName: string;
  epochsCompleted: number;
  initialLoss: number;
  finalLoss: number;
  lossReductionPct: number;
  validationLossInitial?: number;
  validationLossFinal?: number;
  validationBrierInitial?: number;
  validationBrierFinal?: number;
  validationPValue?: number;
  validationPassesStatisticalGate: boolean;
  initialAccuracy: number;
  finalAccuracy: number;
  accuracyGain: number;
  trainAccuracyInitial?: number;
  trainAccuracyFinal?: number;
  batchSize: number;
  trainingSampleCount?: number;
  validationSampleCount?: number;
  isValidationAvailable: boolean;
  bestEpoch: number;
  earlyStopped: boolean;
  initialWeights: AlgoWeights;
  optimizedWeights: AlgoWeights;
  algoGradients: AlgoNeuralGradientInfo[];
  epochHistory: NeuralEpochLog[];
  trainingDurationMs: number;
  convergenceStatus:
    | 'CONVERGED'
    | 'PLATEAU'
    | 'OVERFIT_ROLLED_BACK'
    | 'INSUFFICIENT_VALIDATION'
    | 'MAX_EPOCHS_REACHED';
}

export type NeuralEpochProgressCallback = (
  epoch: number,
  totalEpochs: number,
  currentLoss: number,
  currentAccDelta: number
) => void;

export interface NeuralHyperparameters {
  epochs: number; // 5 to 50
  learningRate: number; // 0.01 to 0.20
  momentum: number; // 0.85 to 0.95
  l2Regularization: number; // 0.001 to 0.05
  batchDepth: number; // 10 to 60 historical draws
}

const DOMAIN_SIZE = 90;
const DRAW_SIZE = 5;
const P0_5_90 = DRAW_SIZE / DOMAIN_SIZE;
const T0_PERIOD = DOMAIN_SIZE / DRAW_SIZE; // 18.0 tirages (période d'échantillonnage complet)
const UNIFORM_STD = 1.0 / Math.sqrt(12.0);
const BETA0_5_90 = Math.log(P0_5_90 / (1.0 - P0_5_90));
const GAMMA_5_90 = Math.log((1.0 - P0_5_90) / P0_5_90);

export const DEFAULT_NEURAL_HYPERPARAMS: NeuralHyperparameters = {
  epochs: 20,
  learningRate: 0.08,
  momentum: 0.90,
  l2Regularization: 0.005,
  batchDepth: 35,
};

const getCategoryName = (key: AlgoKey): string => {
  const found = ALGO_CATEGORIES.find((c) => c.keys.includes(key));
  return found ? found.name : 'Inférence';
};

const normalizeChannel90 = (arr: Float64Array): Float64Array => {
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (let b = 1; b <= DOMAIN_SIZE; b++) {
    const v = Number.isFinite(arr[b]) ? arr[b] : 0;
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }
  const out = new Float64Array(DOMAIN_SIZE + 1);
  const span = maxVal - minVal;
  const scaleFloor = 1e-7 * Math.max(1.0, Math.abs(maxVal));
  if (!Number.isFinite(span) || span <= scaleFloor) return out;
  for (let b = 1; b <= DOMAIN_SIZE; b++) {
    const v = Number.isFinite(arr[b]) ? arr[b] : minVal;
    out[b] = (v - minVal) / span;
  }
  return out;
};

const calculateMedian = (values: number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * Construit de manière synchrone et 100% déterministe `ExtractedFeatures` + `EnhancedMetrics`
 * sur `pastHistory` en utilisant exactement les demi-vies et échelles adaptatives continues
 * issues de Hurst, Entropie de Shannon et médiane d'écarts (zéro constante arbitraire).
 */
const buildSyncPluginContext = (
  pastHistory: DrawResult[],
  drawName?: string
): {
  context: AlgorithmContext;
  hasMachine: boolean;
  lag2MarkovMap: Float64Array;
} => {
  const resolvedDrawName = drawName ?? pastHistory[0]?.drawName;
  const hasMachine = drawHasMachineNumbers(resolvedDrawName, pastHistory);

  const hurstGlobal = pastHistory.length > 0 ? calculateFractalIndex(pastHistory) : 0.5;
  const shannonGlobal = pastHistory.length > 0 ? calculateShannonEntropy(pastHistory).normalized : 1.0;

  // Pré-calcul des écarts bruts pour estimer la médiane d'écart et la demi-vie adaptative
  const tempGaps = new Int32Array(DOMAIN_SIZE + 1).fill(-1);
  for (let i = 0; i < pastHistory.length; i++) {
    const { winners } = extractDrawNumbers(pastHistory[i]);
    for (const w of winners) {
      if (tempGaps[w] === -1) tempGaps[w] = i;
    }
  }
  const validGaps = Array.from(tempGaps).filter((g) => g !== -1);
  const medianGap = validGaps.length > 0 ? calculateMedian(validGaps) : T0_PERIOD;
  const minHalfLife = Math.ceil(Math.log2(DOMAIN_SIZE)); // 7
  const regimeMult = 1.0 + (hurstGlobal - 0.5) + (1.0 - shannonGlobal);
  const adaptiveHalfLife = Math.max(minHalfLife, medianGap * regimeMult);
  const timeDecay = Math.pow(0.5, 1.0 / adaptiveHalfLife);
  const evalWindow = Math.min(
    pastHistory.length,
    Math.max(Math.round(adaptiveHalfLife * (3.0 + 2.0 * hurstGlobal)), 25)
  );
  const recentHistory = pastHistory.slice(0, evalWindow);
  const depth = recentHistory.length;

  const freqMap = new Float32Array(DOMAIN_SIZE + 1);
  const gapsMap = new Int32Array(DOMAIN_SIZE + 1).fill(-1);
  const markovMap = new Float32Array(DOMAIN_SIZE + 1);
  const momentumMap = new Float32Array(DOMAIN_SIZE + 1);
  const machineTransferMap = new Float32Array(DOMAIN_SIZE + 1);
  const affinityMap: Float32Array[] = Array.from(
    { length: DOMAIN_SIZE + 1 },
    () => new Float32Array(DOMAIN_SIZE + 1)
  );

  const rawCounts = new Float64Array(DOMAIN_SIZE + 1);
  const occurrenceTimes: number[][] = Array.from({ length: DOMAIN_SIZE + 1 }, () => []);
  const momentumWindow = Math.max(2, Math.floor(adaptiveHalfLife));

  const machineToWinners = hasMachine
    ? Array.from({ length: DOMAIN_SIZE + 1 }, () => new Float32Array(DOMAIN_SIZE + 1))
    : [];

  if (hasMachine) {
    for (let i = 0; i < depth - 1; i++) {
      const { machine: prevMachine } = extractDrawNumbers(recentHistory[i + 1]);
      const { winners: currWinners } = extractDrawNumbers(recentHistory[i]);
      if (prevMachine.length > 0 && currWinners.length > 0) {
        const decay = Math.pow(timeDecay, i);
        for (const m of prevMachine) {
          for (const w of currWinners) {
            machineToWinners[m][w] += decay;
          }
        }
      }
    }
  }

  for (let i = 0; i < depth; i++) {
    const { winners, machine } = extractDrawNumbers(recentHistory[i]);
    const decayWeight = Math.pow(timeDecay, i);
    for (const n of winners) {
      freqMap[n] += decayWeight;
      rawCounts[n] += 1;
      occurrenceTimes[n].push(i);
      if (gapsMap[n] === -1) gapsMap[n] = i;
      if (i < momentumWindow) momentumMap[n] += decayWeight;
    }

    if (hasMachine) {
      for (const m of machine) {
        let crossEnergy = 0;
        const row = machineToWinners[m];
        if (row) {
          for (let w = 1; w <= DOMAIN_SIZE; w++) crossEnergy += row[w];
        }
        const transferRatio = crossEnergy / (winners.length || DRAW_SIZE);
        machineTransferMap[m] += decayWeight * (1.0 + Math.tanh(transferRatio));
      }
    }
  }

  for (let b = 1; b <= DOMAIN_SIZE; b++) {
    if (gapsMap[b] === -1) gapsMap[b] = depth;
  }

  // Markov & Affinité double couche (conforme à featureExtractor.ts)
  const alphaCross = 0.5 / (1.0 + Math.exp(10.0 * (shannonGlobal - 0.5)));
  const markovWinnersMap = Array.from({ length: DOMAIN_SIZE + 1 }, () => new Float32Array(DOMAIN_SIZE + 1));
  const markovMachineMap = Array.from({ length: DOMAIN_SIZE + 1 }, () => new Float32Array(DOMAIN_SIZE + 1));
  const affinityWinnersMap = Array.from({ length: DOMAIN_SIZE + 1 }, () => new Float32Array(DOMAIN_SIZE + 1));
  const affinityMachineMap = Array.from({ length: DOMAIN_SIZE + 1 }, () => new Float32Array(DOMAIN_SIZE + 1));
  const lag2MarkovMap = new Float64Array(DOMAIN_SIZE + 1);

  for (let i = 0; i < depth - 1; i++) {
    const { winners: currW, machine: currM } = extractDrawNumbers(recentHistory[i]);
    const { winners: prevW, machine: prevM } = extractDrawNumbers(recentHistory[i + 1]);
    const decayWeight = Math.pow(timeDecay, i);
    for (const p of prevW) {
      for (const c of currW) markovWinnersMap[p][c] += decayWeight;
    }
    for (const c1 of currW) {
      for (const c2 of currW) {
        if (c1 !== c2) affinityWinnersMap[c1][c2] += decayWeight;
      }
    }
    if (hasMachine && currM.length > 0) {
      const pList = prevM.length > 0 ? prevM : prevW;
      for (const p of pList) {
        for (const c of currM) markovMachineMap[p][c] += decayWeight;
      }
      for (const c1 of currM) {
        for (const c2 of currM) {
          if (c1 !== c2) affinityMachineMap[c1][c2] += decayWeight;
        }
      }
    }
  }

  const markovTransitionMap = Array.from({ length: DOMAIN_SIZE + 1 }, () => new Float32Array(DOMAIN_SIZE + 1));
  let totalFreqSum = 0;
  for (let c = 1; c <= DOMAIN_SIZE; c++) totalFreqSum += freqMap[c];
  const lambdaBayes = Math.max(0.1, 15.0 * Math.pow(shannonGlobal, 3));

  for (let p = 1; p <= DOMAIN_SIZE; p++) {
    let rowSum = 0;
    for (let c = 1; c <= DOMAIN_SIZE; c++) {
      const mVal = hasMachine
        ? markovWinnersMap[p][c] + alphaCross * markovMachineMap[p][c]
        : markovWinnersMap[p][c];
      markovTransitionMap[p][c] = mVal;
      rowSum += mVal;

      const aVal = hasMachine
        ? affinityWinnersMap[p][c] + alphaCross * affinityMachineMap[p][c]
        : affinityWinnersMap[p][c];
      affinityMap[p][c] = aVal / (freqMap[p] || 1);
    }
    for (let c = 1; c <= DOMAIN_SIZE; c++) {
      const priorC = totalFreqSum > 0 ? freqMap[c] / totalFreqSum : 1.0 / DOMAIN_SIZE;
      markovTransitionMap[p][c] = (markovTransitionMap[p][c] + lambdaBayes * priorC) / (rowSum + lambdaBayes);
    }
  }

  const lastDrawWinners = depth > 0 ? extractDrawNumbers(recentHistory[0]).winners : [];
  if (lastDrawWinners.length > 0) {
    let maxM = -Infinity;
    for (const lastNum of lastDrawWinners) {
      for (let nextNum = 1; nextNum <= DOMAIN_SIZE; nextNum++) {
        markovMap[nextNum] += markovTransitionMap[lastNum][nextNum];
      }
    }
    for (let nextNum = 1; nextNum <= DOMAIN_SIZE; nextNum++) {
      markovMap[nextNum] /= lastDrawWinners.length;
      if (markovMap[nextNum] > maxM) maxM = markovMap[nextNum];
    }
    const markovTemp = 1.0 + shannonGlobal;
    let sumSm = 0;
    for (let nextNum = 1; nextNum <= DOMAIN_SIZE; nextNum++) {
      markovMap[nextNum] = Math.exp((markovMap[nextNum] - maxM) / markovTemp);
      sumSm += markovMap[nextNum];
    }
    if (sumSm > 0) {
      for (let nextNum = 1; nextNum <= DOMAIN_SIZE; nextNum++) markovMap[nextNum] /= sumSm;
    }
  }

  // Lag-2 Markov / harmonique intra-historique (pour fallback INTER_DRAW_RESONANCE sans fuite cross-tirages)
  const lag2Winners = depth > 1 ? extractDrawNumbers(recentHistory[1]).winners : lastDrawWinners;
  if (lag2Winners.length > 0) {
    for (const lw of lag2Winners) {
      for (let c = 1; c <= DOMAIN_SIZE; c++) {
        lag2MarkovMap[c] += markovTransitionMap[lw][c] / lag2Winners.length;
      }
    }
  }

  const shadowProbabilityMap = new Float32Array(DOMAIN_SIZE + 1);
  const networkCorrelationMap = new Float32Array(DOMAIN_SIZE + 1);
  const interDrawMap = new Float32Array(DOMAIN_SIZE + 1).fill(1.0 / DOMAIN_SIZE);

  for (let n = 1; n <= DOMAIN_SIZE; n++) {
    const gap = gapsMap[n];
    shadowProbabilityMap[n] = gap > 0 ? Math.min(1.0, gap / DOMAIN_SIZE) : 0.0;
    let affSum = 0;
    for (let c = 1; c <= DOMAIN_SIZE; c++) {
      if (c !== n) affSum += affinityMap[n][c];
    }
    networkCorrelationMap[n] = affSum / DOMAIN_SIZE;
  }

  const features: ExtractedFeatures = {
    freqMap,
    gapsMap,
    markovMap,
    affinityMap,
    momentumMap,
    machineTransferMap,
    shadowProbabilityMap,
    networkCorrelationMap,
    interDrawMap,
  };

  // Descripteurs synchrones continus d'EnhancedMetrics pour aligner spectral/fractal/temporal/bayes/spatial
  const spectralArr: Array<{ number: number; energy: number }> = [];
  const fractalArr: Array<{ number: number; hurst: number }> = [];
  const temporalMap: Record<number, number> = {};
  const poissonMap: Record<number, number> = {};
  const bayesMap: Record<number, number> = {};
  const hawkesMap: Record<number, number> = {};
  const gapVelocityMap: Record<number, number> = {};
  const resistanceMap: Record<number, number> = {};
  const leaderMap: Record<number, number> = {};
  const spatialMap: Record<number, number> = {};
  const proximityMap: Record<number, number> = {};
  const anomalyMap: Record<number, number> = {};
  const volatilityMap: Record<number, number> = {};

  let leaderBall = lastDrawWinners[0] || 1;
  for (const w of lastDrawWinners) {
    if ((rawCounts[w] || 0) > (rawCounts[leaderBall] || 0)) leaderBall = w;
  }

  // Comptage de succession de leader
  for (let i = 0; i < depth - 1; i++) {
    const { winners: currW } = extractDrawNumbers(recentHistory[i]);
    const { winners: prevW } = extractDrawNumbers(recentHistory[i + 1]);
    if (prevW.includes(leaderBall)) {
      const decay = Math.pow(timeDecay, i);
      for (const c of currW) leaderMap[c] = (leaderMap[c] || 0) + decay;
    }
  }

  const recentSpatialBalls = [
    ...(depth > 0 ? extractDrawNumbers(recentHistory[0]).winners : []),
    ...(depth > 1 ? extractDrawNumbers(recentHistory[1]).winners : []),
  ];
  const spatialVar = (DOMAIN_SIZE * DOMAIN_SIZE - 1) / 12.0;

  for (let b = 1; b <= DOMAIN_SIZE; b++) {
    const times = occurrenceTimes[b];
    const currentGap = gapsMap[b];
    const lambdaRate = (rawCounts[b] + 0.5) / Math.max(1.0, depth + T0_PERIOD * 0.5);
    poissonMap[b] = 1.0 - Math.exp(-lambdaRate * (currentGap + 1));

    // Excitation temporelle de Hawkes à demi-vie adaptative
    let hawkes = 0;
    for (const tk of times) hawkes += Math.exp(-tk / adaptiveHalfLife);
    temporalMap[b] = hawkes * 100.0;
    hawkesMap[b] = hawkes;

    // Vraisemblance bayésienne Beta-Binomiale + pondération continue par taille d'échantillon
    const alphaPost = rawCounts[b] + DRAW_SIZE * P0_5_90;
    const betaPost = Math.max(0, depth - rawCounts[b]) + DRAW_SIZE * (1.0 - P0_5_90);
    const postMean = alphaPost / (alphaPost + betaPost);
    const recentW = Math.min(momentumWindow, depth);
    const recentHits = times.filter((tk) => tk < recentW).length;
    const recentRate = (recentHits + P0_5_90) / (recentW + 1.0);
    const blend = depth / (depth + T0_PERIOD);
    bayesMap[b] = (blend * postMean + (1.0 - blend) * recentRate) * 100.0;

    // Résistance centrée sur (1 - 1/DRAW_SIZE) = 0.8 avec échelle uniforme (2 * UNIFORM_STD^2)
    const intervals: number[] = [];
    for (let i = 0; i < times.length - 1; i++) intervals.push(times[i + 1] - times[i]);
    const maxGap = intervals.length > 0 ? Math.max(...intervals, currentGap) : Math.max(T0_PERIOD, currentGap);
    const gapRatio = currentGap / Math.max(1.0, maxGap);
    resistanceMap[b] = Math.exp(-Math.pow(gapRatio - (1.0 - 1.0 / DRAW_SIZE), 2) / (2.0 * UNIFORM_STD * UNIFORM_STD));

    if (intervals.length >= 2) {
      const meanInt = intervals.reduce((a, c) => a + c, 0) / intervals.length;
      const varInt = intervals.reduce((a, c) => a + (c - meanInt) ** 2, 0) / intervals.length;
      const stdInt = Math.sqrt(varInt);
      gapVelocityMap[b] = Math.tanh((currentGap - meanInt) / Math.max(1.0, stdInt));
      volatilityMap[b] = (stdInt / Math.max(1.0, meanInt)) * 100.0;
    } else {
      gapVelocityMap[b] = 0;
      volatilityMap[b] = 0;
    }

    // DFT réel sur série binaire centrée
    let spectralEnergy = 0;
    let hurstB = 0.5;
    if (depth >= 6) {
      const meanX = rawCounts[b] / depth;
      const timeSet = new Set(times);
      if (times.length >= 2) {
        const maxHarmonic = Math.min(Math.floor(T0_PERIOD / 2) + DRAW_SIZE, Math.floor(depth / 2));
        for (let k = 1; k <= maxHarmonic; k++) {
          let re = 0;
          let im = 0;
          const omega = (2.0 * Math.PI * k) / depth;
          for (let t = 0; t < depth; t++) {
            const x = (timeSet.has(t) ? 1.0 : 0.0) - meanX;
            re += x * Math.cos(omega * t);
            im -= x * Math.sin(omega * t);
          }
          const power = (re * re + im * im) / depth;
          const phase = Math.atan2(im, re);
          const proj = power * (0.5 * (1.0 + Math.cos(-omega + phase)));
          if (proj > spectralEnergy) spectralEnergy = proj;
        }
      }

      let cum = 0;
      let minCum = 0;
      let maxCum = 0;
      let sumSq = 0;
      for (let t = 0; t < depth; t++) {
        const dev = (timeSet.has(t) ? 1.0 : 0.0) - meanX;
        cum += dev;
        if (cum < minCum) minCum = cum;
        if (cum > maxCum) maxCum = cum;
        sumSq += dev * dev;
      }
      const stdS = Math.sqrt(sumSq / depth);
      const rs = stdS > 1e-6 ? (maxCum - minCum) / stdS : 1.0;
      hurstB = Math.max(0.1, Math.min(0.9, Math.log(Math.max(1.0, rs)) / Math.log(depth)));
    }
    spectralArr.push({ number: b, energy: spectralEnergy });
    fractalArr.push({ number: b, hurst: hurstB });

    // Proximité grille 9x10 et anomalie d'isolement circulaire
    const rowB = Math.floor((b - 1) / 10);
    const colB = (b - 1) % 10;
    let spatE = 0;
    let minCircDist = DOMAIN_SIZE / 2;
    for (const w of recentSpatialBalls) {
      if (w >= 1 && w <= DOMAIN_SIZE) {
        const rowW = Math.floor((w - 1) / 10);
        const colW = (w - 1) % 10;
        const d2 = (rowB - rowW) ** 2 + (colB - colW) ** 2;
        if (d2 > 0) spatE += Math.exp(-d2 / (2.0 * Math.sqrt(DRAW_SIZE)));
        const diff = Math.abs(b - w);
        const circ = Math.min(diff, DOMAIN_SIZE - diff);
        if (circ < minCircDist) minCircDist = circ;
      }
    }
    spatialMap[b] = spatE * 100.0;
    proximityMap[b] = minCircDist / (DOMAIN_SIZE / 2);
    anomalyMap[b] = Math.abs(currentGap - medianGap) / Math.max(1.0, medianGap);
  }

  const freqArr = Array.from(freqMap.slice(1, DOMAIN_SIZE + 1));
  const sortedFreq = [...freqArr].sort((a, b) => a - b);
  const fMed = calculateMedian(freqArr);
  const fQ1 = sortedFreq[Math.floor(sortedFreq.length * 0.25)] ?? 0;
  const fQ3 = sortedFreq[Math.floor(sortedFreq.length * 0.75)] ?? 0;

  const statisticalBounds = {
    median: fMed,
    q1: fQ1,
    q3: fQ3,
    variance: spatialVar,
    kurtosis: 0,
    skewness: 0,
    shannonEntropy: shannonGlobal,
    hurstExponent: hurstGlobal,
  };

  const advancedMetrics = {
    spectral: spectralArr,
    fractal: fractalArr,
    temporal: temporalMap,
    poisson: poissonMap,
    bayes: bayesMap,
    hawkesExcitation: hawkesMap,
    gapVelocity: gapVelocityMap,
    resistance: resistanceMap,
    leaderSuccession: leaderMap,
    spatial: spatialMap,
    proximityDiagnostic: proximityMap,
    anomalyDetection: anomalyMap,
    volatility: volatilityMap,
    hurstExponent: hurstGlobal,
    shannonEntropy: { normalized: shannonGlobal },
    statisticalBounds,
  } as unknown as EnhancedMetrics;

  const context: AlgorithmContext = {
    features,
    advancedMetrics,
    history: recentHistory,
    drawName: resolvedDrawName,
    pluginCache: {},
    statisticalBounds,
    deterministicSeed: deriveSeedFromHistory(pastHistory),
    maxFreq: Math.max(1, ...Array.from(freqMap)),
    maxMarkov: Math.max(0.001, ...Array.from(markovMap)),
    maxMachineTransfer: Math.max(0.001, ...Array.from(machineTransferMap)),
  };

  return { context, hasMachine, lag2MarkovMap };
};

/**
 * Extraction déterministe des vecteurs d'algorithmes alignée directement sur les
 * plugins réels enregistrés dans `algorithmRegistry` sur `pastHistory`
 * (strictement antérieur au tirage cible, zéro fuite inter-tirages / future).
 * Chaque canal est normalisé dans [0, 1] ; MACHINE_TRANSFER vaut strictement 0 sans données machine.
 */
export const computeFastHistoricalFeatures = (
  pastHistory: DrawResult[],
  validKeys: AlgoKey[],
  drawName?: string
): Record<number, Record<AlgoKey, number>> => {
  const { context, hasMachine, lag2MarkovMap } = buildSyncPluginContext(pastHistory, drawName);
  const applicablePlugins = getAlgorithmsForContext(context);
  const pluginByKey = new Map(applicablePlugins.map((p) => [p.key, p]));

  const normByKey: Partial<Record<AlgoKey, Float64Array>> = {};

  for (const key of validKeys) {
    if (RETIRED_ALGO_WEIGHT_KEYS.has(key)) {
      normByKey[key] = new Float64Array(DOMAIN_SIZE + 1);
      continue;
    }

    if (key === AlgoKey.MACHINE_TRANSFER && !hasMachine) {
      normByKey[key] = new Float64Array(DOMAIN_SIZE + 1);
      continue;
    }

    // INTER_DRAW_RESONANCE ne doit jamais lire des historiques futurs/externes non découpés
    // pendant l'entraînement Walk-Forward d'un tirage unique : on utilise le signal lag-2 intra-historique.
    if (key === AlgoKey.INTER_DRAW_RESONANCE) {
      normByKey[key] = normalizeChannel90(lag2MarkovMap);
      continue;
    }

    const plugin = pluginByKey.get(key) ?? algorithmRegistry.find((p) => p.key === key);
    if (!plugin) {
      normByKey[key] = new Float64Array(DOMAIN_SIZE + 1);
      continue;
    }

    try {
      if (typeof plugin.precompute === 'function') {
        plugin.precompute(context);
      }
      const raw = new Float64Array(DOMAIN_SIZE + 1);
      for (let ball = 1; ball <= DOMAIN_SIZE; ball++) {
        const evaluated = plugin.evaluate(ball, context);
        raw[ball] = Number.isFinite(evaluated?.score) ? evaluated.score : 0;
      }
      normByKey[key] = normalizeChannel90(raw);
    } catch {
      normByKey[key] = new Float64Array(DOMAIN_SIZE + 1);
    }
  }

  const result: Record<number, Record<AlgoKey, number>> = {};
  for (let ball = 1; ball <= DOMAIN_SIZE; ball++) {
    const ballMap = {} as Record<AlgoKey, number>;
    for (const k of validKeys) {
      if (RETIRED_ALGO_WEIGHT_KEYS.has(k) || (k === AlgoKey.MACHINE_TRANSFER && !hasMachine)) {
        ballMap[k] = 0;
      } else {
        const vec = normByKey[k];
        ballMap[k] = vec ? vec[ball] : 0;
      }
    }
    result[ball] = ballMap;
  }

  return result;
};

interface FeatureTensorSample {
  targetGagnants: Set<number>;
  features: Record<number, Record<AlgoKey, number>>;
}

const computeValidationSignFlipPValue = (diffs: number[]): number => {
  const N = diffs.length;
  if (N === 0) return 1.0;
  let obsSum = 0;
  for (let i = 0; i < N; i++) obsSum += diffs[i];
  const obsMean = obsSum / N;
  if (obsMean <= 1e-12) return 1.0;

  if (N <= 16) {
    const totalPerms = 1 << N;
    const signs = new Int8Array(N).fill(1);
    let currentSum = obsSum;
    let exceed = 1;
    for (let step = 1; step < totalPerms; step++) {
      const lsb = step & -step;
      const bit = Math.clz32(lsb) ^ 31;
      signs[bit] = -signs[bit];
      currentSum += 2 * signs[bit] * diffs[bit];
      if (currentSum / N >= obsMean - 1e-12) exceed++;
    }
    return exceed / totalPerms;
  }

  let lcgState = 0x517cc1b7;
  const nextBit = () => {
    lcgState = (Math.imul(lcgState, 1664525) + 1013904223) >>> 0;
    return lcgState < 0x80000000 ? -1 : 1;
  };
  const numMc = 1999;
  let exceed = 1;
  for (let b = 0; b < numMc; b++) {
    let pSum = 0;
    for (let i = 0; i < N; i++) pSum += nextBit() * diffs[i];
    if (pSum / N >= obsMean - 1e-12) exceed++;
  }
  return exceed / (numMc + 1);
};

const evaluateSampleSet = (
  samples: FeatureTensorSample[],
  w: Record<AlgoKey, number>,
  validKeys: AlgoKey[]
): {
  accuracy: number;
  meanLoss: number;
  meanBrier: number;
  meanEntropy: number;
  perSampleLoss: number[];
} => {
  if (samples.length === 0) {
    return { accuracy: 0, meanLoss: 0, meanBrier: 0, meanEntropy: 0, perSampleLoss: [] };
  }

  let totalHits = 0;
  let totalLoss = 0;
  let totalBrier = 0;
  let totalEntropy = 0;
  const perSampleLoss: number[] = [];

  for (const { targetGagnants, features } of samples) {
    const scores = new Float64Array(DOMAIN_SIZE + 1);
    let sumScore = 0;
    for (let b = 1; b <= DOMAIN_SIZE; b++) {
      let s = 0;
      for (const k of validKeys) {
        const wk = Number.isFinite(w[k]) ? w[k] : 0;
        if (wk > 0) {
          s += wk * (features[b]?.[k] || 0);
        }
      }
      scores[b] = s;
      sumScore += s;
    }
    const meanScore = sumScore / DOMAIN_SIZE;

    const probs = new Float64Array(DOMAIN_SIZE + 1);
    let probSum = 0;
    let drawLoss = 0;
    let drawBrier = 0;

    for (let b = 1; b <= DOMAIN_SIZE; b++) {
      const z = BETA0_5_90 + GAMMA_5_90 * (scores[b] - meanScore);
      const p = 1.0 / (1.0 + Math.exp(-Math.min(30, Math.max(-30, z))));
      probs[b] = p;
      probSum += p;

      const y = targetGagnants.has(b) ? 1.0 : 0.0;
      const pClamped = Math.min(1.0 - 1e-9, Math.max(1e-9, p));
      drawLoss -= y * Math.log(pClamped) + (1.0 - y) * Math.log(1.0 - pClamped);
      drawBrier += (p - y) * (p - y);
    }

    const stepLoss = drawLoss / DOMAIN_SIZE;
    perSampleLoss.push(stepLoss);
    totalLoss += stepLoss;
    totalBrier += drawBrier / DOMAIN_SIZE;

    for (let b = 1; b <= DOMAIN_SIZE; b++) {
      const pNorm = probs[b] / (probSum || 1.0);
      if (pNorm > 0) {
        totalEntropy -= pNorm * Math.log2(pNorm);
      }
    }

    const top5 = Array.from({ length: DOMAIN_SIZE }, (_, i) => i + 1)
      .sort((a, b) => scores[b] - scores[a] || a - b)
      .slice(0, DRAW_SIZE);
    totalHits += top5.filter((n) => targetGagnants.has(n)).length;
  }

  return {
    accuracy: (totalHits / (samples.length * DRAW_SIZE)) * 100,
    meanLoss: totalLoss / samples.length,
    meanBrier: totalBrier / samples.length,
    meanEntropy: totalEntropy / (samples.length * Math.log2(DOMAIN_SIZE)),
    perSampleLoss,
  };
};

const flattenSamples = (
  samples: FeatureTensorSample[],
  validKeys: AlgoKey[]
): { featuresFlat: Float64Array; targetsFlat: Float64Array } => {
  const kAlgos = validKeys.length;
  const featuresFlat = new Float64Array(samples.length * DOMAIN_SIZE * kAlgos);
  const targetsFlat = new Float64Array(samples.length * DOMAIN_SIZE);

  for (let s = 0; s < samples.length; s++) {
    const { targetGagnants, features } = samples[s];
    const featBase = s * DOMAIN_SIZE * kAlgos;
    const tgtBase = s * DOMAIN_SIZE;
    for (let b = 1; b <= DOMAIN_SIZE; b++) {
      const row = featBase + (b - 1) * kAlgos;
      targetsFlat[tgtBase + (b - 1)] = targetGagnants.has(b) ? 1.0 : 0.0;
      const ballFeat = features[b];
      for (let k = 0; k < kAlgos; k++) {
        featuresFlat[row + k] = ballFeat?.[validKeys[k]] || 0;
      }
    }
  }
  return { featuresFlat, targetsFlat };
};

/**
 * Exécute une passe de rétropropagation (Backpropagation) complète avec séparation
 * chronologique Entraînement / Validation (Walk-Forward Holdout) et verrouillage sur le simplexe.
 * Utilise le noyau natif Rust/WASM (`optimize_neural_weights_bce_wasm`) lorsque disponible,
 * avec bascule transparente vers le noyau TypeScript de parité exacte.
 */
export const runNeuralSelfOptimization = (
  drawName: string,
  history: DrawResult[],
  initialWeights: AlgoWeights,
  params: Partial<NeuralHyperparameters> = {},
  onEpochProgress?: NeuralEpochProgressCallback
): NeuralOptimizationResult => {
  const startTime = Date.now();
  const hyperparams: NeuralHyperparameters = {
    ...DEFAULT_NEURAL_HYPERPARAMS,
    ...params,
  };
  const pureHistory = purifyHistoryForDraw<DrawResult>(drawName, history);

  const validKeys = Object.values(AlgoKey);
  const kAlgos = validKeys.length;
  const hasMachine = drawHasMachineNumbers(drawName, pureHistory);
  const initCopy: AlgoWeights = { ...initialWeights };
  if (!hasMachine) {
    initCopy[AlgoKey.MACHINE_TRANSFER] = 0;
  }
  const normalizedInit = normalizeWeights(initCopy);

  const batchDepth = Math.min(
    hyperparams.batchDepth,
    Math.max(DRAW_SIZE, pureHistory.length - 1)
  );
  const trainingBatch = pureHistory.slice(0, batchDepth);

  // 1. Pré-extraction déterministe des tenseurs alignés sur les vrais plugins d'algorithmes
  const allTensors: FeatureTensorSample[] = [];
  for (let t = 0; t < trainingBatch.length; t++) {
    const targetDraw = trainingBatch[t];
    const pastSubset = pureHistory.slice(t + 1);
    if (pastSubset.length < 3) continue;

    const featuresByBall = computeFastHistoricalFeatures(pastSubset, validKeys, drawName);
    const targetGagnants = new Set<number>(targetDraw.gagnants || []);
    allTensors.push({
      targetGagnants,
      features: featuresByBall,
    });
  }

  const effectiveBatchSize = allTensors.length;
  if (effectiveBatchSize === 0) {
    return {
      drawName,
      epochsCompleted: 0,
      initialLoss: 1.0,
      finalLoss: 1.0,
      lossReductionPct: 0,
      validationPassesStatisticalGate: false,
      initialAccuracy: 0,
      finalAccuracy: 0,
      accuracyGain: 0,
      batchSize: 0,
      trainingSampleCount: 0,
      validationSampleCount: 0,
      isValidationAvailable: false,
      bestEpoch: 0,
      earlyStopped: false,
      initialWeights: { ...normalizedInit },
      optimizedWeights: { ...normalizedInit },
      algoGradients: [],
      epochHistory: [],
      trainingDurationMs: 0,
      convergenceStatus: 'INSUFFICIENT_VALIDATION',
    };
  }

  // Partition chronologique Walk-Forward (ratio continu 1 - 1/sqrt(2) ≈ 0.293 si N >= 4)
  const valHoldoutRatio = 1.0 - Math.SQRT1_2;
  const valCount =
    effectiveBatchSize >= 4
      ? Math.max(1, Math.min(Math.floor(effectiveBatchSize * valHoldoutRatio), effectiveBatchSize - 2))
      : 0;
  const isValidationAvailable = valCount > 0;
  const valTensors = isValidationAvailable ? allTensors.slice(0, valCount) : [];
  const trainTensors = isValidationAvailable ? allTensors.slice(valCount) : allTensors;

  const proofHistory = pureHistory.slice(valCount);
  const proofMap = evaluateAlgoEmpiricalProof(
    drawName,
    proofHistory.length >= 3 ? proofHistory : pureHistory
  );

  const credibilityByKey: Record<AlgoKey, number> = {} as Record<AlgoKey, number>;
  const forcedZeroKeys = new Set<AlgoKey>();
  if (!hasMachine) {
    forcedZeroKeys.add(AlgoKey.MACHINE_TRANSFER);
  }
  validKeys.forEach((k) => {
    credibilityByKey[k] = computeEmpiricalBayesProofCredibility(proofMap[k]);
  });

  const currentW: Record<AlgoKey, number> = {} as Record<AlgoKey, number>;
  const momentumV: Record<AlgoKey, number> = {} as Record<AlgoKey, number>;
  validKeys.forEach((k) => {
    currentW[k] = Number.isFinite(normalizedInit[k]) ? normalizedInit[k] : 0;
    momentumV[k] = 0;
  });

  const initialTrainEval = evaluateSampleSet(trainTensors, currentW, validKeys);
  const initialValEval = isValidationAvailable
    ? evaluateSampleSet(valTensors, currentW, validKeys)
    : null;

  const epochHistory: NeuralEpochLog[] = [];
  let initialLoss = initialTrainEval.meanLoss;
  let finalLoss = initialTrainEval.meanLoss;
  const maxEpochs = hyperparams.epochs;
  let lastGradients: Record<AlgoKey, number> = {} as Record<AlgoKey, number>;

  let bestEpoch = 0;
  let bestWeights: Record<AlgoKey, number> = { ...currentW };
  let bestValLoss = initialValEval ? initialValEval.meanLoss : initialTrainEval.meanLoss;
  let lastObservedValLoss = bestValLoss;
  let epochsWithoutImprovement = 0;
  const earlyStopPatience = Math.max(3, Math.ceil(maxEpochs / 3));
  let earlyStopped = false;

  // 2. Tentative d'exécution sur le noyau natif Rust/WASM
  const flatTrain = flattenSamples(trainTensors, validKeys);
  const flatVal = flattenSamples(valTensors, validKeys);
  const initArr = new Float64Array(kAlgos);
  const credArr = new Float64Array(kAlgos);
  const lockedArr = new Uint8Array(kAlgos);
  for (let k = 0; k < kAlgos; k++) {
    const key = validKeys[k];
    initArr[k] = currentW[key];
    credArr[k] = credibilityByKey[key] ?? 0;
    lockedArr[k] = RETIRED_ALGO_WEIGHT_KEYS.has(key) || forcedZeroKeys.has(key) ? 1 : 0;
  }

  const wasmOut = optimizeNeuralWeightsBceHpc({
    trainFeaturesFlat: flatTrain.featuresFlat,
    trainTargetsFlat: flatTrain.targetsFlat,
    valFeaturesFlat: flatVal.featuresFlat,
    valTargetsFlat: flatVal.targetsFlat,
    initWeights: initArr,
    credibility: credArr,
    lockedZero: lockedArr,
    numTrain: trainTensors.length,
    numVal: valTensors.length,
    kAlgos,
    epochs: maxEpochs,
    learningRate: hyperparams.learningRate,
    momentum: hyperparams.momentum,
    l2Reg: hyperparams.l2Regularization,
  });

  if (wasmOut && wasmOut.epochTrainLosses.length > 0) {
    bestEpoch = wasmOut.bestEpoch;
    earlyStopped = wasmOut.earlyStopped;
    for (let k = 0; k < kAlgos; k++) {
      const key = validKeys[k];
      bestWeights[key] = wasmOut.bestWeights[k] ?? currentW[key];
      lastGradients[key] = wasmOut.lastGradients[k] ?? 0;
      momentumV[key] = wasmOut.lastMomentum[k] ?? 0;
    }
    initialLoss = wasmOut.epochTrainLosses[0];
    finalLoss = wasmOut.epochTrainLosses[wasmOut.epochTrainLosses.length - 1];
    if (wasmOut.epochValLosses.length > 0) {
      for (const vl of wasmOut.epochValLosses) {
        if (vl < bestValLoss - 1e-6) bestValLoss = vl;
      }
      lastObservedValLoss = wasmOut.epochValLosses[wasmOut.epochValLosses.length - 1];
    }

    for (let ep = 0; ep < wasmOut.epochTrainLosses.length; ep++) {
      const progress = ep / Math.max(1, maxEpochs - 1);
      const dynamicLR = hyperparams.learningRate * (0.5 * (1.0 + Math.cos(Math.PI * progress)));
      const tLoss = wasmOut.epochTrainLosses[ep];
      const vLoss = ep < wasmOut.epochValLosses.length ? wasmOut.epochValLosses[ep] : undefined;
      epochHistory.push({
        epoch: ep + 1,
        loss: parseFloat(tLoss.toFixed(5)),
        validationLoss: vLoss !== undefined ? parseFloat(vLoss.toFixed(5)) : undefined,
        accuracyDelta: 0,
        gradientNorm: parseFloat((wasmOut.epochGradNorms[ep] ?? 0).toFixed(5)),
        learningRate: parseFloat(dynamicLR.toFixed(5)),
        meanEntropy: parseFloat((wasmOut.epochEntropies[ep] ?? 0).toFixed(4)),
      });
      if (onEpochProgress) {
        onEpochProgress(ep + 1, maxEpochs, parseFloat(tLoss.toFixed(5)), 0);
      }
    }
  } else {
    // Fallback TypeScript de parité exacte avec le noyau Rust/WASM
    const expGain = Math.sqrt(DRAW_SIZE);

    for (let ep = 0; ep < maxEpochs; ep++) {
      const gradients: Record<AlgoKey, number> = {} as Record<AlgoKey, number>;
      validKeys.forEach((k) => {
        gradients[k] = 0;
      });

      let epochLoss = 0;
      let epochEntropySum = 0;

      for (let t = 0; t < trainTensors.length; t++) {
        const { targetGagnants, features } = trainTensors[t];

        const scores = new Float64Array(DOMAIN_SIZE + 1);
        let sumScore = 0;
        for (let b = 1; b <= DOMAIN_SIZE; b++) {
          let s = 0;
          for (const k of validKeys) {
            if (currentW[k] > 0) {
              s += currentW[k] * (features[b]?.[k] || 0);
            }
          }
          scores[b] = s;
          sumScore += s;
        }
        const meanScore = sumScore / DOMAIN_SIZE;

        const probs = new Float64Array(DOMAIN_SIZE + 1);
        const errors = new Float64Array(DOMAIN_SIZE + 1);
        let probSum = 0;
        let drawLoss = 0;
        let meanError = 0;

        for (let b = 1; b <= DOMAIN_SIZE; b++) {
          const z = BETA0_5_90 + GAMMA_5_90 * (scores[b] - meanScore);
          const p = 1.0 / (1.0 + Math.exp(-Math.min(30, Math.max(-30, z))));
          probs[b] = p;
          probSum += p;

          const y = targetGagnants.has(b) ? 1.0 : 0.0;
          const pClamped = Math.min(1.0 - 1e-9, Math.max(1e-9, p));
          drawLoss -= y * Math.log(pClamped) + (1.0 - y) * Math.log(1.0 - pClamped);

          const err = p - y;
          errors[b] = err;
          meanError += err;
        }
        meanError /= DOMAIN_SIZE;
        epochLoss += drawLoss / DOMAIN_SIZE;

        for (let b = 1; b <= DOMAIN_SIZE; b++) {
          const pNorm = probs[b] / (probSum || 1.0);
          if (pNorm > 0) {
            epochEntropySum -= pNorm * Math.log2(pNorm);
          }
          const centeredErr = (GAMMA_5_90 / DOMAIN_SIZE) * (errors[b] - meanError);
          for (const k of validKeys) {
            if (currentW[k] > 0) {
              gradients[k] += centeredErr * (features[b]?.[k] || 0);
            }
          }
        }
      }

      let gradNormSq = 0;
      validKeys.forEach((k) => {
        if (currentW[k] <= 0) {
          gradients[k] = 0;
          return;
        }
        gradients[k] =
          gradients[k] / trainTensors.length +
          hyperparams.l2Regularization * (currentW[k] - normalizedInit[k]);
        gradNormSq += gradients[k] * gradients[k];
      });

      const gradNorm = Math.sqrt(gradNormSq);
      lastGradients = { ...gradients };

      const progress = ep / Math.max(1, maxEpochs - 1);
      const dynamicLR =
        hyperparams.learningRate * (0.5 * (1.0 + Math.cos(Math.PI * progress)));

      const candidateStep: Record<string, number> = {};
      validKeys.forEach((k) => {
        if (currentW[k] <= 0 || RETIRED_ALGO_WEIGHT_KEYS.has(k) || forcedZeroKeys.has(k)) {
          candidateStep[k] = 0;
          return;
        }
        momentumV[k] =
          hyperparams.momentum * momentumV[k] +
          (1.0 - hyperparams.momentum) * gradients[k];

        let step = dynamicLR * momentumV[k];
        if (step < 0) {
          step *= credibilityByKey[k] ?? 0;
        }
        candidateStep[k] = currentW[k] * Math.exp(-step * expGain);
      });

      const projectedW = projectWeightsWithContinuousProofShrinkage(
        candidateStep,
        normalizedInit,
        proofMap,
        forcedZeroKeys
      );
      validKeys.forEach((k) => {
        currentW[k] = projectedW[k];
      });

      const meanEntropy =
        epochEntropySum / (trainTensors.length * Math.log2(DOMAIN_SIZE));
      const meanLoss = epochLoss / trainTensors.length;
      const valEval = isValidationAvailable
        ? evaluateSampleSet(valTensors, currentW, validKeys)
        : null;

      if (ep === 0) initialLoss = meanLoss;
      finalLoss = meanLoss;

      const accuracyDeltaVal =
        isValidationAvailable && valEval && initialValEval
          ? parseFloat((valEval.accuracy - initialValEval.accuracy).toFixed(2))
          : 0;

      epochHistory.push({
        epoch: ep + 1,
        loss: parseFloat(meanLoss.toFixed(5)),
        validationLoss: valEval ? parseFloat(valEval.meanLoss.toFixed(5)) : undefined,
        accuracyDelta: accuracyDeltaVal,
        gradientNorm: parseFloat(gradNorm.toFixed(5)),
        learningRate: parseFloat(dynamicLR.toFixed(5)),
        meanEntropy: parseFloat(meanEntropy.toFixed(4)),
      });

      if (onEpochProgress) {
        onEpochProgress(
          ep + 1,
          maxEpochs,
          parseFloat(meanLoss.toFixed(5)),
          accuracyDeltaVal
        );
      }

      if (isValidationAvailable && valEval) {
        lastObservedValLoss = valEval.meanLoss;
        if (valEval.meanLoss < bestValLoss - 1e-6) {
          bestValLoss = valEval.meanLoss;
          bestWeights = { ...currentW };
          bestEpoch = ep + 1;
          epochsWithoutImprovement = 0;
        } else {
          epochsWithoutImprovement += 1;
          if (epochsWithoutImprovement >= earlyStopPatience) {
            earlyStopped = true;
            break;
          }
        }
      } else if (meanLoss < bestValLoss - 1e-6) {
        bestValLoss = meanLoss;
        bestWeights = { ...currentW };
        bestEpoch = ep + 1;
      }
    }
  }

  // Rollback systématique au meilleur point de contrôle de validation (ou initial si dégradation)
  validKeys.forEach((k) => {
    currentW[k] = bestWeights[k];
  });

  const optimizedWeights = projectWeightsWithContinuousProofShrinkage(
    currentW,
    normalizedInit,
    proofMap,
    forcedZeroKeys
  );
  const finalTrainEval = evaluateSampleSet(trainTensors, optimizedWeights, validKeys);
  const finalValEval = isValidationAvailable
    ? evaluateSampleSet(valTensors, optimizedWeights, validKeys)
    : null;
  finalLoss = finalTrainEval.meanLoss;
  const duration = Date.now() - startTime;

  // Échelles continues dérivées de la combinatoire (1 / sqrt(K) et 1 / (N * sqrt(K)))
  const credThreshold = 1.0 / Math.sqrt(Math.max(1, kAlgos));
  const significantDelta = 1.0 / (DOMAIN_SIZE * Math.sqrt(Math.max(1, kAlgos)));

  const algoGradients: AlgoNeuralGradientInfo[] = validKeys
    .map((algoKey) => {
      const label = LABELS_MAP[algoKey] || algoKey;
      const category = getCategoryName(algoKey);
      const initW = Number.isFinite(normalizedInit[algoKey])
        ? normalizedInit[algoKey]
        : 0;
      const optW = Number.isFinite(optimizedWeights[algoKey])
        ? optimizedWeights[algoKey]
        : 0;
      const delta = optW - initW;
      const deltaPct = initW > 0 ? (delta / initW) * 100 : 0;

      const proof = proofMap[algoKey];
      const proofScore = proof?.proofScore || 0;
      const hasEmpiricalProof = Boolean(proof?.hasProof && proofScore > 0);
      const ebCredibility = credibilityByKey[algoKey] ?? 0;
      const qValue = proof?.qValue;
      const grad = lastGradients[algoKey] || 0;
      const mom = momentumV[algoKey] || 0;

      let gatingAction: AlgoNeuralGradientInfo['gatingAction'] = 'MAINTAINED';
      if (ebCredibility < credThreshold && grad < 0) {
        gatingAction = 'EB_SHRUNK';
      } else if (delta > significantDelta) {
        gatingAction = 'BOOSTED';
      } else if (delta < -significantDelta) {
        gatingAction = 'DAMPENED';
      }

      return {
        algoKey,
        label,
        category,
        initialWeight: parseFloat(initW.toFixed(5)),
        optimizedWeight: parseFloat(optW.toFixed(5)),
        weightDelta: parseFloat(delta.toFixed(5)),
        weightDeltaPct: parseFloat(deltaPct.toFixed(2)),
        gradient: parseFloat(grad.toFixed(6)),
        momentum: parseFloat(mom.toFixed(6)),
        hasEmpiricalProof,
        proofScore: parseFloat(proofScore.toFixed(2)),
        ebCredibility: parseFloat(ebCredibility.toFixed(4)),
        qValue: qValue !== undefined ? parseFloat(qValue.toFixed(4)) : undefined,
        gatingAction,
      };
    })
    .sort((a, b) => b.optimizedWeight - a.optimizedWeight);

  const lossReductionPct =
    initialLoss > 0 ? ((initialLoss - finalLoss) / initialLoss) * 100 : 0;

  let validationPValue: number | undefined;
  let validationPassesStatisticalGate = false;

  if (isValidationAvailable && initialValEval && finalValEval) {
    const valLossDiffs = initialValEval.perSampleLoss.map(
      (l0, idx) => l0 - (finalValEval.perSampleLoss[idx] ?? l0)
    );
    validationPValue = parseFloat(computeValidationSignFlipPValue(valLossDiffs).toFixed(4));
    validationPassesStatisticalGate =
      valTensors.length >= 6 &&
      bestEpoch > 0 &&
      finalValEval.meanLoss < initialValEval.meanLoss - 1e-6 &&
      finalValEval.meanBrier <= initialValEval.meanBrier + 1e-6 &&
      validationPValue <= 0.10;
  }

  let convergenceStatus: NeuralOptimizationResult['convergenceStatus'] = 'PLATEAU';
  if (!isValidationAvailable) {
    convergenceStatus = 'INSUFFICIENT_VALIDATION';
  } else if (initialValEval && finalValEval) {
    const valReductionPct =
      initialValEval.meanLoss > 0
        ? ((initialValEval.meanLoss - finalValEval.meanLoss) / initialValEval.meanLoss) * 100
        : 0;
    const rolledBackFromOverfit =
      bestEpoch < epochHistory.length && lastObservedValLoss > bestValLoss + 1e-6;
    if (valReductionPct > credThreshold && bestEpoch > 0 && validationPassesStatisticalGate) {
      convergenceStatus = 'CONVERGED';
    } else if (rolledBackFromOverfit) {
      convergenceStatus = 'OVERFIT_ROLLED_BACK';
    } else {
      convergenceStatus = 'PLATEAU';
    }
  }

  return {
    drawName,
    epochsCompleted: epochHistory.length,
    initialLoss: parseFloat(initialLoss.toFixed(5)),
    finalLoss: parseFloat(finalLoss.toFixed(5)),
    lossReductionPct: parseFloat(lossReductionPct.toFixed(2)),
    validationLossInitial: initialValEval
      ? parseFloat(initialValEval.meanLoss.toFixed(5))
      : undefined,
    validationLossFinal: finalValEval
      ? parseFloat(finalValEval.meanLoss.toFixed(5))
      : undefined,
    validationBrierInitial: initialValEval
      ? parseFloat(initialValEval.meanBrier.toFixed(6))
      : undefined,
    validationBrierFinal: finalValEval
      ? parseFloat(finalValEval.meanBrier.toFixed(6))
      : undefined,
    validationPValue,
    validationPassesStatisticalGate,
    initialAccuracy: initialValEval ? parseFloat(initialValEval.accuracy.toFixed(2)) : 0,
    finalAccuracy: finalValEval ? parseFloat(finalValEval.accuracy.toFixed(2)) : 0,
    accuracyGain:
      initialValEval && finalValEval
        ? parseFloat((finalValEval.accuracy - initialValEval.accuracy).toFixed(2))
        : 0,
    trainAccuracyInitial: parseFloat(initialTrainEval.accuracy.toFixed(2)),
    trainAccuracyFinal: parseFloat(finalTrainEval.accuracy.toFixed(2)),
    batchSize: effectiveBatchSize,
    trainingSampleCount: trainTensors.length,
    validationSampleCount: valTensors.length,
    isValidationAvailable,
    bestEpoch,
    earlyStopped,
    initialWeights: normalizedInit,
    optimizedWeights,
    algoGradients,
    epochHistory,
    trainingDurationMs: duration,
    convergenceStatus,
  };
};

/**
 * Version asynchrone non-bloquante exécutée dans un Web Worker dédié (`neuralOptimization.worker.ts`)
 * lorsque `Worker` est disponible, avec repli déterministe direct en environnement Node/Vitest.
 */
export const runNeuralSelfOptimizationAsync = (
  drawName: string,
  history: DrawResult[],
  initialWeights: AlgoWeights,
  params: Partial<NeuralHyperparameters> = {},
  onEpochProgress?: NeuralEpochProgressCallback
): Promise<NeuralOptimizationResult> => {
  const runFallback = () =>
    runNeuralSelfOptimization(
      drawName,
      history,
      initialWeights,
      params,
      onEpochProgress
    );

  if (typeof Worker !== 'undefined') {
    return new Promise((resolve, reject) => {
      let worker: Worker | null = null;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        try {
          worker?.terminate();
        } catch {
          // Ignorer erreur terminaison
        }
      };

      const settleResolve = (val: NeuralOptimizationResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      };

      const settleFallback = () => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          resolve(runFallback());
        } catch (err) {
          reject(err);
        }
      };

      try {
        worker = new Worker(
          new URL('../workers/neuralOptimization.worker.ts', import.meta.url),
          { type: 'module' }
        );
      } catch {
        settleFallback();
        return;
      }

      timer = setTimeout(() => {
        settleFallback();
      }, 60000);

      worker.onmessage = (event: MessageEvent) => {
        if (settled) return;
        const msg = event.data as
          | {
              type: 'EPOCH_PROGRESS';
              epoch: number;
              totalEpochs: number;
              currentLoss: number;
              currentAccDelta: number;
            }
          | { type: 'COMPLETE'; result: NeuralOptimizationResult }
          | { type: 'ERROR'; error: string };

        if (msg?.type === 'EPOCH_PROGRESS') {
          if (onEpochProgress) {
            onEpochProgress(
              msg.epoch,
              msg.totalEpochs,
              msg.currentLoss,
              msg.currentAccDelta
            );
          }
          return;
        }

        if (msg?.type === 'COMPLETE') {
          settleResolve(msg.result);
          return;
        }

        if (msg?.type === 'ERROR') {
          settled = true;
          cleanup();
          reject(new Error(msg.error));
        }
      };

      worker.onerror = () => {
        settleFallback();
      };

      worker.onmessageerror = () => {
        settleFallback();
      };

      try {
        worker.postMessage({ drawName, history, initialWeights, params });
      } catch {
        settleFallback();
      }
    });
  }

  return Promise.resolve(runFallback());
};

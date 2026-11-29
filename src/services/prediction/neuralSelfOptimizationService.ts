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
  for (let b = 1; b <= 90; b++) {
    const v = Number.isFinite(arr[b]) ? arr[b] : 0;
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }
  const out = new Float64Array(91);
  const span = maxVal - minVal;
  const scaleFloor = 1e-7 * Math.max(1.0, Math.abs(maxVal));
  if (!Number.isFinite(span) || span <= scaleFloor) return out;
  for (let b = 1; b <= 90; b++) {
    const v = Number.isFinite(arr[b]) ? arr[b] : minVal;
    out[b] = (v - minVal) / span;
  }
  return out;
};

const getGapBinIndex = (gap: number): number => {
  if (gap <= 0) return 0;
  if (gap <= 3) return 1;
  if (gap <= 7) return 2;
  if (gap <= 14) return 3;
  if (gap <= 24) return 4;
  if (gap <= 39) return 5;
  return 6;
};

const getMirrorBall = (n: number): number => {
  if (n < 10) return n * 10 <= 90 ? n * 10 : n;
  const rev = Number(String(n).split('').reverse().join(''));
  return Number.isFinite(rev) && rev >= 1 && rev <= 90 ? rev : n;
};

/**
 * Extraction déterministe de descripteurs historiques distincts et spécifiques
 * à chacun des sous-algorithmes actifs sur `pastHistory` (strictement antérieur au tirage cible).
 * Chaque canal est normalisé dans [0, 1] ; les canaux retirés (ALGO-6/7) et MACHINE_TRANSFER
 * sans données machine valent strictement 0.
 */
export const computeFastHistoricalFeatures = (
  pastHistory: DrawResult[],
  validKeys: AlgoKey[],
  drawName?: string
): Record<number, Record<AlgoKey, number>> => {
  const depth = Math.min(pastHistory.length, 45);
  const resolvedDrawName = drawName ?? pastHistory[0]?.drawName;
  const hasMachine = drawHasMachineNumbers(resolvedDrawName, pastHistory);

  // Tableaux bruts par canal (1..90)
  const rawFreq = new Float64Array(91);
  const rawGaps = new Float64Array(91);
  const rawGapCadence = new Float64Array(91);
  const rawGapTrend = new Float64Array(91);
  const rawGapBandSeq = new Float64Array(91);
  const rawMarkov = new Float64Array(91);
  const rawBayes = new Float64Array(91);
  const rawMomentum = new Float64Array(91);
  const rawSpectral = new Float64Array(91);
  const rawFractal = new Float64Array(91);
  const rawTemporal = new Float64Array(91);
  const rawSpatial = new Float64Array(91);
  const rawAffinity = new Float64Array(91);
  const rawCohort = new Float64Array(91);
  const rawPoisson = new Float64Array(91);
  const rawResistance = new Float64Array(91);
  const rawLeaderSucc = new Float64Array(91);
  const rawMachineTransfer = new Float64Array(91);
  const rawIsolation = new Float64Array(91);
  const rawShadow = new Float64Array(91);
  const rawInterMonthly = new Float64Array(91);
  const rawInterDraw = new Float64Array(91);
  const rawJaccard = new Float64Array(91);
  const rawEchoState = new Float64Array(91);
  const rawGapSequence = new Float64Array(91);
  const rawGapPattern = new Float64Array(91);
  const rawSequencePattern = new Float64Array(91);
  const rawDerivedNeighbor = new Float64Array(91);
  const rawNetwork = new Float64Array(91);

  const occurrenceTimes: number[][] = Array.from({ length: 91 }, () => []);
  const counts = new Float64Array(91);
  const shortEma = new Float64Array(91);
  const longEma = new Float64Array(91);
  const coocMatrix = Array.from({ length: 91 }, () => new Float32Array(91));

  // 1. Parcours temporel des occurrences
  for (let t = 0; t < depth; t++) {
    const winners = pastHistory[t]?.gagnants || [];
    const wDecay = Math.exp(-t / 14.0);
    const wShort = Math.exp(-t / 4.0);
    const wLong = Math.exp(-t / 18.0);

    for (let i = 0; i < winners.length; i++) {
      const n = winners[i];
      if (n >= 1 && n <= 90) {
        counts[n] += 1;
        rawFreq[n] += wDecay;
        shortEma[n] += wShort;
        longEma[n] += wLong;
        occurrenceTimes[n].push(t);

        for (let j = i + 1; j < winners.length; j++) {
          const m = winners[j];
          if (m >= 1 && m <= 90) {
            coocMatrix[n][m] += wDecay;
            coocMatrix[m][n] += wDecay;
          }
        }
      }
    }
  }

  // 2. Écarts courants, Cadences, Tendances d'écarts, Poisson, Résistance, Hawkes, Spectral, Fractal
  const pNull = 5.0 / 90.0;
  const currentGaps = new Int32Array(91);

  for (let b = 1; b <= 90; b++) {
    const times = occurrenceTimes[b];
    const currentGap = times.length > 0 ? times[0] : depth;
    currentGaps[b] = currentGap;

    // GAPS : Pression géométrique de renouvellement
    rawGaps[b] = 1.0 - Math.pow(1.0 - pNull, currentGap + 1);

    // Intervalles inter-apparitions
    const intervals: number[] = [];
    for (let i = 0; i < times.length - 1; i++) {
      intervals.push(times[i + 1] - times[i]);
    }

    if (intervals.length >= 2) {
      const meanInt = intervals.reduce((a, c) => a + c, 0) / intervals.length;
      const varInt =
        intervals.reduce((a, c) => a + (c - meanInt) ** 2, 0) / intervals.length;
      const stdInt = Math.sqrt(varInt);
      const cv = stdInt / Math.max(1.0, meanInt);
      const proximity = Math.exp(-Math.pow(currentGap - meanInt, 2) / (2 * Math.max(1.0, varInt + 1.0)));
      rawGapCadence[b] = proximity / (1.0 + cv);
      // Tendance d'écart (accélération entre les 2 derniers intervalles)
      const deltaInt = intervals[0] - intervals[1];
      rawGapTrend[b] = 0.5 * (1.0 + Math.tanh(-deltaInt / Math.max(1.0, meanInt)));
    } else if (intervals.length === 1) {
      const meanInt = intervals[0];
      rawGapCadence[b] = Math.exp(-Math.abs(currentGap - meanInt) / Math.max(2.0, meanInt));
      rawGapTrend[b] = 0.5;
    } else {
      rawGapCadence[b] = 0.0;
      rawGapTrend[b] = 0.0;
    }

    // POISSON : Probabilité cumulée de renouvellement avec taux empirique lissé
    const lambdaRate = (counts[b] + 0.5) / Math.max(1.0, depth + 9.0);
    rawPoisson[b] = 1.0 - Math.exp(-lambdaRate * (currentGap + 1));

    // RESISTANCE : Proximité continue au plafond historique d'écart de la boule b
    const maxHistoricalGap =
      intervals.length > 0 ? Math.max(...intervals, currentGap) : Math.max(18, currentGap);
    const gapRatio = currentGap / Math.max(1.0, maxHistoricalGap);
    rawResistance[b] = Math.exp(-Math.pow(gapRatio - 0.85, 2) / 0.18);

    // TEMPORAL (Hawkes) : Somme d'auto-excitation exponentielle sur les occurrences
    let hawkes = 0;
    for (const tk of times) {
      hawkes += Math.exp(-tk / 8.0);
    }
    rawTemporal[b] = hawkes;

    // MOMENTUM : Oscillateur court terme vs long terme
    rawMomentum[b] = shortEma[b] / 4.0 - 0.5 * (longEma[b] / 18.0);

    // BAYES : Moyenne a posteriori Beta-Binomiale modulée par la vraisemblance récente
    const alphaPost = counts[b] + 5.0 * pNull;
    const betaPost = Math.max(0, depth - counts[b]) + 5.0 * (1.0 - pNull);
    const postMean = alphaPost / (alphaPost + betaPost);
    const recentHits = times.filter((tk) => tk < Math.min(8, depth)).length;
    const recentRate = (recentHits + pNull) / (Math.min(8, depth) + 1.0);
    rawBayes[b] = 0.6 * postMean + 0.4 * recentRate;

    // SPECTRAL : Périodogramme DFT réel sur la série binaire d'occurrences x_b(t) (t = 0..depth-1)
    if (depth >= 6 && times.length >= 2) {
      const meanX = counts[b] / depth;
      let maxPower = 0;
      let bestProjection = 0;
      const maxHarmonic = Math.min(12, Math.floor(depth / 2));
      const timeSet = new Set(times);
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
        if (power > maxPower) {
          maxPower = power;
          const phase = Math.atan2(im, re);
          // Projection de phase à t = -1 (prochain tirage)
          bestProjection = power * (0.5 * (1.0 + Math.cos(-omega + phase)));
        }
      }
      rawSpectral[b] = bestProjection;
    }

    // FRACTAL : Statistique R/S (Rescaled Range) locale sur la série centrée d'apparitions de la boule b
    if (depth >= 6) {
      const meanX = counts[b] / depth;
      const timeSet = new Set(times);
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
      const rangeR = maxCum - minCum;
      const stdS = Math.sqrt(sumSq / depth);
      const rs = stdS > 1e-6 ? rangeR / stdS : 1.0;
      const hurstLocal = Math.max(0.1, Math.min(0.9, Math.log(Math.max(1.0, rs)) / Math.log(depth)));
      // Persistance combinée à l'état récent
      const recentSignal = times.length > 0 && times[0] <= 3 ? 1.0 : 0.3;
      rawFractal[b] = hurstLocal * recentSignal;
    }

    // INTER_MONTHLY_RESONANCE : Résonance périodique aux lags hebdomadaires/mensuels (4, 8, 12)
    let periodicEcho = 0;
    const timeSet = new Set(times);
    for (const cycleLag of [4, 8, 12, 16]) {
      if (cycleLag <= depth && timeSet.has(cycleLag - 1)) {
        periodicEcho += Math.exp(-cycleLag / 16.0);
      }
    }
    rawInterMonthly[b] = periodicEcho;
  }

  // 3. Transitions de Markov (t+1 -> t), Affinité de co-occurrence, Transfert Machine, Shadow, Leader
  const lastDrawWinners = pastHistory[0]?.gagnants || [];
  const lastDrawMachine = pastHistory[0]?.machine || [];
  const lastWinnersSet = new Set(lastDrawWinners);

  // Leader du dernier tirage (numéro de pastHistory[0] ayant la plus forte fréquence historique)
  let leaderBall = lastDrawWinners[0] || 1;
  for (const w of lastDrawWinners) {
    if ((counts[w] || 0) > (counts[leaderBall] || 0)) {
      leaderBall = w;
    }
  }

  for (let t = 0; t < depth - 1; t++) {
    const currWinners = pastHistory[t]?.gagnants || [];
    const prevWinners = pastHistory[t + 1]?.gagnants || [];
    const prevMachine = pastHistory[t + 1]?.machine || [];
    const decay = Math.exp(-t / 15.0);

    // Transitions depuis les numéros présents dans lastDrawWinners
    let matchingPrevCount = 0;
    let hasLeaderInPrev = false;
    let shadowTriggerCount = 0;

    for (const p of prevWinners) {
      if (lastWinnersSet.has(p)) matchingPrevCount++;
      if (p === leaderBall) hasLeaderInPrev = true;
      const comp = 91 - p;
      const mir = getMirrorBall(p);
      if (lastWinnersSet.has(comp) || lastWinnersSet.has(mir)) {
        shadowTriggerCount++;
      }
    }

    if (matchingPrevCount > 0) {
      for (const c of currWinners) {
        if (c >= 1 && c <= 90) {
          rawMarkov[c] += decay * (matchingPrevCount / Math.max(1, lastDrawWinners.length));
        }
      }
    }

    if (hasLeaderInPrev) {
      for (const c of currWinners) {
        if (c >= 1 && c <= 90) {
          rawLeaderSucc[c] += decay;
        }
      }
    }

    if (shadowTriggerCount > 0) {
      for (const c of currWinners) {
        if (c >= 1 && c <= 90) {
          rawShadow[c] += decay * (shadowTriggerCount / 5.0);
        }
      }
    }

    // Transfert Machine : P(c in gagnants_t | m in machine_{t+1}) évalué sur lastDrawMachine
    if (hasMachine && lastDrawMachine.length > 0 && prevMachine.length > 0) {
      const lastMachineSet = new Set(lastDrawMachine);
      let machineOverlap = 0;
      for (const m of prevMachine) {
        if (lastMachineSet.has(m)) machineOverlap++;
      }
      if (machineOverlap > 0) {
        for (const c of currWinners) {
          if (c >= 1 && c <= 90) {
            rawMachineTransfer[c] += decay * (machineOverlap / lastDrawMachine.length);
          }
        }
      }
    }
  }

  // Affinité intra-tirage avec les numéros du dernier tirage
  for (let t = 0; t < depth; t++) {
    const winners = pastHistory[t]?.gagnants || [];
    const decay = Math.exp(-t / 16.0);
    let overlap = 0;
    for (const w of winners) {
      if (lastWinnersSet.has(w)) overlap++;
    }
    if (overlap > 0) {
      for (const w of winners) {
        if (w >= 1 && w <= 90 && !lastWinnersSet.has(w)) {
          rawAffinity[w] += decay * (overlap / 5.0);
        }
      }
    }
  }

  // 4. Séquences d'écarts par tranches (GAP_BAND_SEQUENCE) : transition de tranches t+1 -> t
  const binTransition = Array.from({ length: 7 }, () => new Float64Array(7).fill(1.0 / 7.0));
  if (depth >= 4) {
    for (let t = 0; t < Math.min(depth - 2, 20); t++) {
      const winnersT = pastHistory[t]?.gagnants || [];
      const winnersPrev = pastHistory[t + 1]?.gagnants || [];
      const historyAfterPrev = pastHistory.slice(t + 2);
      const historyAfterT = pastHistory.slice(t + 1);

      const prevBins: number[] = [];
      for (const w of winnersPrev) {
        let g = historyAfterPrev.length;
        for (let k = 0; k < historyAfterPrev.length; k++) {
          if ((historyAfterPrev[k]?.gagnants || []).includes(w)) {
            g = k;
            break;
          }
        }
        prevBins.push(getGapBinIndex(g));
      }

      for (const w of winnersT) {
        let g = historyAfterT.length;
        for (let k = 0; k < historyAfterT.length; k++) {
          if ((historyAfterT[k]?.gagnants || []).includes(w)) {
            g = k;
            break;
          }
        }
        const targetBin = getGapBinIndex(g);
        for (const pb of prevBins) {
          binTransition[pb][targetBin] += 1.0;
        }
      }
    }
  }

  const lastDrawBins: number[] = [];
  if (depth >= 2) {
    const afterLast = pastHistory.slice(1);
    for (const w of lastDrawWinners) {
      let g = afterLast.length;
      for (let k = 0; k < afterLast.length; k++) {
        if ((afterLast[k]?.gagnants || []).includes(w)) {
          g = k;
          break;
        }
      }
      lastDrawBins.push(getGapBinIndex(g));
    }
  }

  for (let b = 1; b <= 90; b++) {
    const binB = getGapBinIndex(currentGaps[b]);
    let transScore = 0;
    for (const lb of lastDrawBins) {
      transScore += binTransition[lb][binB];
    }
    rawGapBandSeq[b] = transScore;
  }

  // 5. SPATIAL (grille 9x10), COHORT (dizaines + finales), ISOLATION_ANOMALY, INTER_DRAW_RESONANCE
  const decadeMass = new Float64Array(9);
  const finaleMass = new Float64Array(10);
  for (let t = 0; t < Math.min(depth, 12); t++) {
    const wDecay = Math.exp(-t / 5.0);
    for (const w of pastHistory[t]?.gagnants || []) {
      if (w >= 1 && w <= 90) {
        decadeMass[Math.floor((w - 1) / 10)] += wDecay;
        finaleMass[w % 10] += wDecay;
      }
    }
  }

  const recentSpatialBalls = [
    ...(pastHistory[0]?.gagnants || []),
    ...(pastHistory[1]?.gagnants || []),
  ];

  for (let b = 1; b <= 90; b++) {
    const rowB = Math.floor((b - 1) / 10);
    const colB = (b - 1) % 10;

    // SPATIAL : Diffusion gaussienne sur la grille 9x10
    let spatialEnergy = 0;
    for (const w of recentSpatialBalls) {
      if (w >= 1 && w <= 90) {
        const rowW = Math.floor((w - 1) / 10);
        const colW = (w - 1) % 10;
        const distSq = (rowB - rowW) ** 2 + (colB - colW) ** 2;
        if (distSq > 0) {
          spatialEnergy += Math.exp(-distSq / 3.0);
        }
      }
    }
    rawSpatial[b] = spatialEnergy;

    // COHORT : Énergie combinée de la dizaine et de la finale
    rawCohort[b] = 0.65 * decadeMass[rowB] + 0.35 * finaleMass[b % 10];

    // ISOLATION_ANOMALY : Distance circulaire minimale aux boules récentes
    let minCircDist = 45;
    for (const w of recentSpatialBalls) {
      const diff = Math.abs(b - w);
      const circ = Math.min(diff, 90 - diff);
      if (circ < minCircDist) minCircDist = circ;
    }
    rawIsolation[b] = minCircDist / 45.0;

    // INTER_DRAW_RESONANCE : Résonance croisée à lag-2 et voisinage harmonique
    rawInterDraw[b] = 0.5 * rawMarkov[b] + 0.5 * rawAffinity[b];

    // JACCARD : Indice d'intersection et recouvrement d'ensembles avec le dernier tirage
    let jaccardNumSum = 0;
    let jaccardCount = 0;
    for (const lw of lastDrawWinners) {
      if (lw >= 1 && lw <= 90 && lw !== b) {
        const cooc = coocMatrix[lw]?.[b] || 0;
        const union = (counts[lw] || 0) + (counts[b] || 0) - cooc;
        if (union > 0) {
          jaccardNumSum += (cooc + 1.0) / (union + 2.0);
          jaccardCount++;
        }
      }
    }
    rawJaccard[b] = jaccardCount > 0 ? jaccardNumSum / jaccardCount : 0.0;

    // NETWORK_CORRELATION : Degré et centralité dans le graphe de co-occurrence
    let networkDeg = 0;
    for (let c = 1; c <= 90; c++) {
      if (c !== b) networkDeg += coocMatrix[b]?.[c] || 0;
    }
    rawNetwork[b] = networkDeg / 90.0;

    // DERIVED_NEIGHBOR : Diffusion topologique (+-1 voisin circulaire, miroir 91-b, complément 90-b)
    let derivedEnergy = 0;
    for (const lw of lastDrawWinners) {
      const circDist = Math.min(Math.abs(b - lw), 90 - Math.abs(b - lw));
      if (circDist <= 2) derivedEnergy += Math.exp(-circDist);
      const mirror = getMirrorBall(lw);
      if (b === mirror) derivedEnergy += 1.5;
      const comp = 91 - lw;
      if (b === comp) derivedEnergy += 1.2;
    }
    rawDerivedNeighbor[b] = derivedEnergy;

    // ECHO_STATE : Résonance dynamique oscillatoire du réservoir
    let echoVal = 0;
    for (let t = 0; t < Math.min(depth, 10); t++) {
      if ((pastHistory[t]?.gagnants || []).includes(b)) {
        const theta = (2.0 * Math.PI * (t + 1) * b) / 90.0;
        echoVal += Math.exp(-t / 4.0) * (Math.cos(theta) + 1.0);
      }
    }
    rawEchoState[b] = echoVal;

    // GAP_PATTERN : Processus de Hawkes auto-excité sur les événements d'écart
    let hawkesExcitation = 0;
    for (let t = 0; t < Math.min(depth, 15); t++) {
      if ((pastHistory[t]?.gagnants || []).includes(b)) {
        hawkesExcitation += Math.exp(-0.15 * (t + 1));
      }
    }
    rawGapPattern[b] = 1.0 / (1.0 + Math.exp(-2.0 * hawkesExcitation));

    // GAP_SEQUENCE : Champ moyen d'Ising sur l'écart courant vs espérance
    const gapDev = currentGaps[b] - (90.0 / 5.0);
    rawGapSequence[b] = 1.0 / (1.0 + Math.exp(-0.2 * gapDev));

    // SEQUENCE_PATTERN : Entropie et régularité des intervalles de tirages
    let intervalVar = 0;
    const intervalsB = occurrenceTimes[b] || [];
    if (intervalsB.length >= 2) {
      let sumD = 0;
      for (let k = 0; k < intervalsB.length - 1; k++) {
        const delta = intervalsB[k + 1] - intervalsB[k];
        sumD += Math.abs(delta - 18.0);
      }
      intervalVar = sumD / (intervalsB.length - 1);
    }
    rawSequencePattern[b] = 1.0 / (1.0 + intervalVar / 18.0);
  }

  // Normalisation [0, 1] individuelle de chaque canal actif
  const normByKey: Partial<Record<AlgoKey, Float64Array>> = {
    [AlgoKey.FREQUENCY]: normalizeChannel90(rawFreq),
    [AlgoKey.GAPS]: normalizeChannel90(rawGaps),
    [AlgoKey.GAP_CADENCE]: normalizeChannel90(rawGapCadence),
    [AlgoKey.GAP_TREND]: normalizeChannel90(rawGapTrend),
    [AlgoKey.GAP_BAND_SEQUENCE]: normalizeChannel90(rawGapBandSeq),
    [AlgoKey.MARKOV]: normalizeChannel90(rawMarkov),
    [AlgoKey.BAYES]: normalizeChannel90(rawBayes),
    [AlgoKey.MOMENTUM]: normalizeChannel90(rawMomentum),
    [AlgoKey.SPECTRAL]: normalizeChannel90(rawSpectral),
    [AlgoKey.FRACTAL]: normalizeChannel90(rawFractal),
    [AlgoKey.TEMPORAL]: normalizeChannel90(rawTemporal),
    [AlgoKey.SPATIAL]: normalizeChannel90(rawSpatial),
    [AlgoKey.AFFINITY]: normalizeChannel90(rawAffinity),
    [AlgoKey.MACHINE_TRANSFER]: hasMachine
      ? normalizeChannel90(rawMachineTransfer)
      : new Float64Array(91),
    [AlgoKey.ISOLATION_ANOMALY]: normalizeChannel90(rawIsolation),
    [AlgoKey.SHADOW_PROBABILITY]: normalizeChannel90(rawShadow),
    [AlgoKey.INTER_MONTHLY_RESONANCE]: normalizeChannel90(rawInterMonthly),
    [AlgoKey.INTER_DRAW_RESONANCE]: normalizeChannel90(rawInterDraw),
    [AlgoKey.JACCARD]: normalizeChannel90(rawJaccard),
    [AlgoKey.NETWORK_CORRELATION]: normalizeChannel90(rawNetwork),
    [AlgoKey.DERIVED_NEIGHBOR]: normalizeChannel90(rawDerivedNeighbor),
    [AlgoKey.ECHO_STATE]: normalizeChannel90(rawEchoState),
    [AlgoKey.GAP_PATTERN]: normalizeChannel90(rawGapPattern),
    [AlgoKey.GAP_SEQUENCE]: normalizeChannel90(rawGapSequence),
    [AlgoKey.SEQUENCE_PATTERN]: normalizeChannel90(rawSequencePattern),
  };

  const result: Record<number, Record<AlgoKey, number>> = {};
  for (let ball = 1; ball <= 90; ball++) {
    const ballMap = {} as Record<AlgoKey, number>;
    validKeys.forEach((k) => {
      if (RETIRED_ALGO_WEIGHT_KEYS.has(k)) {
        ballMap[k] = 0;
        return;
      }
      const vec = normByKey[k];
      ballMap[k] = vec ? vec[ball] : 0;
    });
    result[ball] = ballMap;
  }

  return result;
};

interface FeatureTensorSample {
  targetGagnants: Set<number>;
  features: Record<number, Record<AlgoKey, number>>;
}

const P0_5_90 = 5.0 / 90.0;
const BETA0_5_90 = Math.log(P0_5_90 / (1.0 - P0_5_90));
const GAMMA_5_90 = Math.log((1.0 - P0_5_90) / P0_5_90);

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
    const scores = new Float64Array(91);
    let sumScore = 0;
    for (let b = 1; b <= 90; b++) {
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
    const meanScore = sumScore / 90.0;

    const probs = new Float64Array(91);
    let probSum = 0;
    let drawLoss = 0;
    let drawBrier = 0;

    for (let b = 1; b <= 90; b++) {
      const z = BETA0_5_90 + GAMMA_5_90 * (scores[b] - meanScore);
      const p = 1.0 / (1.0 + Math.exp(-Math.min(30, Math.max(-30, z))));
      probs[b] = p;
      probSum += p;

      const y = targetGagnants.has(b) ? 1.0 : 0.0;
      const pClamped = Math.min(1.0 - 1e-9, Math.max(1e-9, p));
      drawLoss -= y * Math.log(pClamped) + (1.0 - y) * Math.log(1.0 - pClamped);
      drawBrier += (p - y) * (p - y);
    }

    const stepLoss = drawLoss / 90.0;
    perSampleLoss.push(stepLoss);
    totalLoss += stepLoss;
    totalBrier += drawBrier / 90.0;

    for (let b = 1; b <= 90; b++) {
      const pNorm = probs[b] / (probSum || 1.0);
      if (pNorm > 0) {
        totalEntropy -= pNorm * Math.log2(pNorm);
      }
    }

    const top5 = Array.from({ length: 90 }, (_, i) => i + 1)
      .sort((a, b) => scores[b] - scores[a] || a - b)
      .slice(0, 5);
    totalHits += top5.filter((n) => targetGagnants.has(n)).length;
  }

  return {
    accuracy: (totalHits / (samples.length * 5)) * 100,
    meanLoss: totalLoss / samples.length,
    meanBrier: totalBrier / samples.length,
    meanEntropy: totalEntropy / (samples.length * Math.log2(90)),
    perSampleLoss,
  };
};

/**
 * Exécute une passe de rétropropagation (Backpropagation) complète avec séparation
 * chronologique Entraînement / Validation (Walk-Forward Holdout) et verrouillage sur le simplexe.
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
  const hasMachine = drawHasMachineNumbers(drawName, pureHistory);
  const initCopy: AlgoWeights = { ...initialWeights };
  if (!hasMachine) {
    initCopy[AlgoKey.MACHINE_TRANSFER] = 0;
  }
  const normalizedInit = normalizeWeights(initCopy);

  const batchDepth = Math.min(
    hyperparams.batchDepth,
    Math.max(5, pureHistory.length - 1)
  );
  const trainingBatch = pureHistory.slice(0, batchDepth);

  // 1. Pré-extraction déterministe des tenseurs de features historiques F[t][ball][algo]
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

  // Partition chronologique Walk-Forward :
  // - `valTensors` : les tirages les plus récents (indices 0..valCount-1, hors-échantillon)
  // - `trainTensors` : les tirages antérieurs (indices valCount..N-1)
  // Si effectiveBatchSize < 4, aucune validation fiable n'est disponible : valTensors reste vide (jamais d'aliasing avec train).
  const valCount =
    effectiveBatchSize >= 4
      ? Math.max(1, Math.min(Math.floor(effectiveBatchSize * 0.3), effectiveBatchSize - 2))
      : 0;
  const isValidationAvailable = valCount > 0;
  const valTensors = isValidationAvailable ? allTensors.slice(0, valCount) : [];
  const trainTensors = isValidationAvailable ? allTensors.slice(valCount) : allTensors;

  // Preuve empirique évaluée sans fuite temporelle sur la fenêtre d'entraînement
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

  // 2. Initialisation des vecteurs de poids (respect strict des poids nuls)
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

  for (let ep = 0; ep < maxEpochs; ep++) {
    const gradients: Record<AlgoKey, number> = {} as Record<AlgoKey, number>;
    validKeys.forEach((k) => {
      gradients[k] = 0;
    });

    let epochLoss = 0;
    let epochEntropySum = 0;

    for (let t = 0; t < trainTensors.length; t++) {
      const { targetGagnants, features } = trainTensors[t];

      const scores = new Float64Array(91);
      let sumScore = 0;
      for (let b = 1; b <= 90; b++) {
        let s = 0;
        for (const k of validKeys) {
          if (currentW[k] > 0) {
            s += currentW[k] * (features[b]?.[k] || 0);
          }
        }
        scores[b] = s;
        sumScore += s;
      }
      const meanScore = sumScore / 90.0;

      const probs = new Float64Array(91);
      const errors = new Float64Array(91);
      let probSum = 0;
      let drawLoss = 0;
      let meanError = 0;

      for (let b = 1; b <= 90; b++) {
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
      meanError /= 90.0;
      epochLoss += drawLoss / 90.0;

      for (let b = 1; b <= 90; b++) {
        const pNorm = probs[b] / (probSum || 1.0);
        if (pNorm > 0) {
          epochEntropySum -= pNorm * Math.log2(pNorm);
        }
        const centeredErr = (GAMMA_5_90 / 90.0) * (errors[b] - meanError);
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
      // Régulation continue C^∞ Empirical-Bayes sur les impulsions haussières (step < 0)
      if (step < 0) {
        step *= credibilityByKey[k] ?? 0;
      }
      candidateStep[k] = currentW[k] * Math.exp(-step * 2.5);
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
      epochEntropySum / (trainTensors.length * Math.log2(90));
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

  // Rollback systématique au meilleur point de contrôle de validation (ou initial si dégradation continue)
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
      if (ebCredibility < 0.25 && grad < 0) {
        gatingAction = 'EB_SHRUNK';
      } else if (delta > 0.002) {
        gatingAction = 'BOOSTED';
      } else if (delta < -0.002) {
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
    if (valReductionPct > 0.25 && bestEpoch > 0 && validationPassesStatisticalGate) {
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
  if (typeof Worker !== 'undefined') {
    return new Promise((resolve, reject) => {
      let worker: Worker | null = null;
      try {
        worker = new Worker(
          new URL('../workers/neuralOptimization.worker.ts', import.meta.url),
          { type: 'module' }
        );
      } catch {
        resolve(
          runNeuralSelfOptimization(
            drawName,
            history,
            initialWeights,
            params,
            onEpochProgress
          )
        );
        return;
      }

      worker.onmessage = (event: MessageEvent) => {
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

        if (msg.type === 'EPOCH_PROGRESS') {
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

        if (msg.type === 'COMPLETE') {
          worker?.terminate();
          resolve(msg.result);
          return;
        }

        if (msg.type === 'ERROR') {
          worker?.terminate();
          reject(new Error(msg.error));
        }
      };

      worker.onerror = () => {
        worker?.terminate();
        resolve(
          runNeuralSelfOptimization(
            drawName,
            history,
            initialWeights,
            params,
            onEpochProgress
          )
        );
      };

      worker.postMessage({ drawName, history, initialWeights, params });
    });
  }

  const result = runNeuralSelfOptimization(
    drawName,
    history,
    initialWeights,
    params,
    onEpochProgress
  );
  return Promise.resolve(result);
};

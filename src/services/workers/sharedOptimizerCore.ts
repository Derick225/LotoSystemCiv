import {
  AlgoKey,
  RETIRED_ALGO_WEIGHT_KEYS,
} from '../../shared/prediction.types';
import { getComplement90, getMirrorNumber } from '../../config/networks';
import { LCG } from '../../utils/mathUtils';
import { AdaptiveCoeffs, computeAdaptiveCoeffs } from './zeroCopy';

export const DOMAIN_SIZE = 90;
export const DRAW_SIZE = 5;
export const P0_5_90 = DRAW_SIZE / DOMAIN_SIZE; // 1/18
export const T0_CYCLE = DOMAIN_SIZE / DRAW_SIZE; // 18.0
export const GRID_DIAG = Math.sqrt(8 * 8 + 9 * 9); // diagonale exacte de la grille 9x10
export const VALIDATION_FRACTION = DRAW_SIZE / T0_CYCLE; // 5/18 ≈ 0.2778

export interface DrawResultLite {
  id?: string;
  date?: string;
  gagnants: number[];
  machine?: number[];
}

export interface OptimizerWeightMap {
  [key: string]: number | undefined;
}

export interface TensorContext {
  drawId: string;
  targetWinners: number[];
  topologicalProximity?: Record<number, number>;
  matrix: Record<number, Record<AlgoKey, number>>;
}

const clamp = (val: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, val));

/**
 * Normalisation L1 canonique sur le simplexe avec bornes continues dérivées de l'entropie
 * et masquage strict des canaux désactivés/retirés.
 */
export const normalizeSimplexWeights = <T extends OptimizerWeightMap>(
  w: T,
  entropy: number = 0.5,
  forcedZeroKeys: ReadonlySet<string> = RETIRED_ALGO_WEIGHT_KEYS
): T => {
  const keys = Object.keys(w);
  const activeKeys = keys.filter((k) => !forcedZeroKeys.has(k));
  const normalized: OptimizerWeightMap = { ...w };

  for (const k of keys) {
    if (forcedZeroKeys.has(k)) {
      normalized[k] = 0;
    }
  }

  if (activeKeys.length === 0) {
    return normalized as T;
  }

  const numKeys = activeKeys.length;
  const total = activeKeys.reduce((acc, k) => {
    const v = Number(w[k]);
    return acc + (Number.isFinite(v) ? Math.abs(v) : 0);
  }, 0);

  if (total <= 0) {
    const uni = parseFloat((1.0 / numKeys).toFixed(6));
    for (const k of activeKeys) {
      normalized[k] = uni;
    }
    return normalized as T;
  }

  const safeEntropy = clamp(Number.isFinite(entropy) ? entropy : 0.5, 0.05, 1.0);
  const uniformWeight = 1.0 / numKeys;
  const floor = Math.max(1e-6, uniformWeight * Math.exp(-safeEntropy));
  const ceiling = Math.min(0.9, uniformWeight * Math.exp(safeEntropy));

  for (const k of activeKeys) {
    const raw = Number(normalized[k]);
    const safeRaw = Number.isFinite(raw) ? Math.abs(raw) : 0;
    const bounded = clamp(safeRaw / total, floor, ceiling);
    normalized[k] = parseFloat(bounded.toFixed(6));
  }

  let currentSum = activeKeys.reduce((acc, k) => acc + (normalized[k] || 0), 0);
  if (currentSum > 0 && Math.abs(currentSum - 1.0) > 1e-6) {
    // Renormalisation proportionnelle puis ajustement déterministe du résidu sur le poids maximal
    for (const k of activeKeys) {
      normalized[k] = parseFloat(((normalized[k] || 0) / currentSum).toFixed(6));
    }
    currentSum = activeKeys.reduce((acc, k) => acc + (normalized[k] || 0), 0);
    const residual = 1.0 - currentSum;
    let anchorKey = activeKeys[0];
    let maxVal = -Infinity;
    for (const k of activeKeys) {
      if ((normalized[k] || 0) > maxVal) {
        maxVal = normalized[k] || 0;
        anchorKey = k;
      }
    }
    normalized[anchorKey] = parseFloat(
      Math.max(floor, (normalized[anchorKey] || 0) + residual).toFixed(6)
    );
  }

  return normalized as T;
};

/**
 * Échantillon gaussien déterministe (Box-Muller via LCG).
 */
export const randomGaussian = (
  prng: LCG,
  mean: number = 0,
  stdev: number = 1
): number => {
  const u = Math.max(1e-12, 1.0 - prng.next());
  const v = prng.next();
  const z = Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  return z * stdev + mean;
};

/**
 * Résolveur de système linéaire Ax = B par élimination de Gauss avec pivotement partiel.
 */
export const solveGaussianLinearSystem = (A: number[][], B: number[]): number[] => {
  const n = B.length;
  const a = A.map((row) => [...row]);
  const b = [...B];

  for (let i = 0; i < n; i++) {
    let maxEl = Math.abs(a[i][i]);
    let maxRow = i;
    for (let k = i + 1; k < n; k++) {
      const val = Math.abs(a[k][i]);
      if (val > maxEl) {
        maxEl = val;
        maxRow = k;
      }
    }

    const tempRow = a[maxRow];
    a[maxRow] = a[i];
    a[i] = tempRow;
    const tempVal = b[maxRow];
    b[maxRow] = b[i];
    b[i] = tempVal;

    const pivot = Math.abs(a[i][i]) > 1e-12 ? a[i][i] : 1e-12;
    for (let k = i + 1; k < n; k++) {
      const factor = a[k][i] / pivot;
      for (let j = i; j < n; j++) {
        a[k][j] -= factor * a[i][j];
      }
      b[k] -= factor * b[i];
    }
  }

  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = 0;
    for (let k = i + 1; k < n; k++) {
      sum += a[i][k] * x[k];
    }
    const diag = Math.abs(a[i][i]) > 1e-12 ? a[i][i] : 1e-12;
    x[i] = (b[i] - sum) / diag;
  }
  return x;
};

/**
 * Calcule la matrice causale 90 x 25 des canaux algorithmiques à partir d'un historique strictement antécédent.
 * Utilisé de manière unifiée par les workers d'optimisation et par l'extraction Micro-ADN.
 */
export const computeCausalChannelMatrixFromPast = (
  subPast: DrawResultLite[],
  hasMachine: boolean = true
): Record<number, Record<AlgoKey, number>> => {
  const lenPast = Math.max(1, subPast.length);
  const hawkesDecay = Math.LN2 / T0_CYCLE;
  const recencyDecay = 1.0 / T0_CYCLE;
  const maxScan = Math.min(subPast.length, T0_CYCLE * 10);

  const freq = new Float64Array(DOMAIN_SIZE + 1);
  const shortFreq = new Float64Array(DOMAIN_SIZE + 1);
  const machineFreq = new Float64Array(DOMAIN_SIZE + 1);
  const machineWinCooc = new Float64Array(DOMAIN_SIZE + 1);
  const lastGap = new Int32Array(DOMAIN_SIZE + 1).fill(lenPast);
  const prevGap = new Int32Array(DOMAIN_SIZE + 1).fill(lenPast);
  const seenCount = new Int32Array(DOMAIN_SIZE + 1);
  const momentum = new Float64Array(DOMAIN_SIZE + 1);
  const hawkes = new Float64Array(DOMAIN_SIZE + 1);
  const pairCooc = new Float64Array((DOMAIN_SIZE + 1) * (DOMAIN_SIZE + 1));
  const decileShort = new Float64Array(10);
  const decileLong = new Float64Array(10);

  // Historique d'apparition et d'écarts par numéro (ordre chronologique inversé -> reconstruit)
  const hitIndices: number[][] = Array.from({ length: DOMAIN_SIZE + 1 }, () => []);
  const specCap = Math.min(subPast.length, T0_CYCLE * 4);
  const harmonicPeriods = [3, 5, 7, 9, 12, T0_CYCLE];
  const cosAcc = harmonicPeriods.map(() => new Float64Array(DOMAIN_SIZE + 1));
  const sinAcc = harmonicPeriods.map(() => new Float64Array(DOMAIN_SIZE + 1));

  // Traces de réservoir multi-échelles (Echo State causal déterministe sans matrice aléatoire)
  const esnScales = [DRAW_SIZE, DRAW_SIZE * 2, T0_CYCLE];
  const esnPrevTrace = new Float64Array(esnScales.length);
  const esnWinnerTraces = esnScales.map(() => new Float64Array(DOMAIN_SIZE + 1));

  // Taux empiriques d'auto-report, miroir et complément sur subPast uniquement (zéro fuite inter-tirages)
  let selfRepeatSum = 0;
  let selfMirrorSum = 0;
  let selfCompSum = 0;
  let selfTransPairs = 0;

  for (let k = 0; k < maxScan; k++) {
    const winners = subPast[k]?.gagnants || [];
    const machines = subPast[k]?.machine || [];
    const wDecayMom = Math.exp(-k * recencyDecay);
    const wDecayHawkes = Math.exp(-(k + 1) * hawkesDecay);
    const inShort = k < T0_CYCLE;

    if (k === 0) {
      for (let sIdx = 0; sIdx < esnScales.length; sIdx++) {
        esnPrevTrace[sIdx] = 0;
      }
    }

    // Mesure de transitions consécutives (k -> k-1) à l'intérieur de subPast
    if (k + 1 < maxScan) {
      const olderWinners = subPast[k + 1]?.gagnants || [];
      if (olderWinners.length > 0 && winners.length > 0) {
        const curSet = new Set(winners);
        selfTransPairs++;
        for (const ow of olderWinners) {
          if (ow < 1 || ow > DOMAIN_SIZE) continue;
          if (curSet.has(ow)) selfRepeatSum++;
          const mir = getMirrorNumber(ow);
          if (mir !== ow && curSet.has(mir)) selfMirrorSum++;
          const comp = getComplement90(ow);
          if (comp !== ow && curSet.has(comp)) selfCompSum++;
        }
      }
    }

    for (let a = 0; a < winners.length; a++) {
      const u = winners[a];
      if (u < 1 || u > DOMAIN_SIZE) continue;
      freq[u]++;
      if (inShort) shortFreq[u]++;
      momentum[u] += wDecayMom;
      hawkes[u] += wDecayHawkes;

      const decileIdx = Math.min(8, Math.floor((u - 1) / 10));
      decileLong[decileIdx]++;
      if (inShort) decileShort[decileIdx]++;

      hitIndices[u].push(k);
      if (seenCount[u] === 0) {
        lastGap[u] = k;
      } else if (seenCount[u] === 1) {
        prevGap[u] = k - lastGap[u];
      }
      seenCount[u]++;

      if (k < specCap) {
        for (let pIdx = 0; pIdx < harmonicPeriods.length; pIdx++) {
          const theta = (2.0 * Math.PI * k) / harmonicPeriods[pIdx];
          cosAcc[pIdx][u] += Math.cos(theta);
          sinAcc[pIdx][u] += Math.sin(theta);
        }
      }

      for (let sIdx = 0; sIdx < esnScales.length; sIdx++) {
        const wEsn = Math.exp(-k / esnScales[sIdx]);
        esnWinnerTraces[sIdx][u] += wEsn;
        if (k <= esnScales[sIdx]) {
          esnPrevTrace[sIdx] += wEsn * ((u - 45.5) / 45.5);
        }
      }

      for (let b = a + 1; b < winners.length; b++) {
        const v = winners[b];
        if (v >= 1 && v <= DOMAIN_SIZE) {
          pairCooc[u * (DOMAIN_SIZE + 1) + v]++;
          pairCooc[v * (DOMAIN_SIZE + 1) + u]++;
        }
      }
    }

    if (hasMachine && machines.length > 0) {
      for (const m of machines) {
        if (m >= 1 && m <= DOMAIN_SIZE) {
          machineFreq[m]++;
          if (k > 0) {
            const nextDrawWinners = subPast[k - 1]?.gagnants || [];
            if (nextDrawWinners.includes(m)) {
              machineWinCooc[m]++;
            }
          }
        }
      }
    }
  }

  // Compléter freq pour l'éventuel historique au-delà de maxScan
  for (let k = maxScan; k < subPast.length; k++) {
    const winners = subPast[k]?.gagnants || [];
    for (const u of winners) {
      if (u >= 1 && u <= DOMAIN_SIZE) {
        freq[u]++;
        if (seenCount[u] === 0) {
          lastGap[u] = k;
        } else if (seenCount[u] === 1) {
          prevGap[u] = k - lastGap[u];
        }
        seenCount[u]++;
      }
    }
    if (hasMachine) {
      const machines = subPast[k]?.machine || [];
      for (const m of machines) {
        if (m >= 1 && m <= DOMAIN_SIZE) machineFreq[m]++;
      }
    }
  }

  const prevDraw = subPast[0]?.gagnants || [];
  const prevSet = new Set(prevDraw.filter((n) => n >= 1 && n <= DOMAIN_SIZE));
  const prevMachineSet = new Set(
    hasMachine ? (subPast[0]?.machine || []).filter((n) => n >= 1 && n <= DOMAIN_SIZE) : []
  );
  const maxFreq = Math.max(1, ...Array.from(freq));
  const maxMom = Math.max(1e-6, ...Array.from(momentum));
  const maxHawkes = Math.max(1e-6, ...Array.from(hawkes));

  // Pré-calcul vectoriel DFT multi-harmonique, R/S Hurst & Bandt-Pompe d=3 pour les 90 numéros
  const rawSpectral = new Float64Array(DOMAIN_SIZE + 1);
  const rawSeqKl = new Float64Array(DOMAIN_SIZE + 1);
  const rawFractalH = new Float64Array(DOMAIN_SIZE + 1);
  const rawGapDev = new Float64Array(DOMAIN_SIZE + 1);
  const rawFreqDev = new Float64Array(DOMAIN_SIZE + 1);
  const rawCadence = new Float64Array(DOMAIN_SIZE + 1);

  const shortLen = Math.max(1, Math.min(lenPast, T0_CYCLE));
  const permIndex = (a: number, b: number, c: number): number => {
    if (a <= b && b <= c) return 0;
    if (a <= c && c < b) return 1;
    if (b < a && a <= c) return 2;
    if (b <= c && c < a) return 3;
    if (c < a && a <= b) return 4;
    return 5;
  };
  const maxPermEntropy = Math.log(6);

  // Statistiques globales d'écart pour l'anomalie d'isolation (Gauss-Markov)
  let sumOpenGap = 0;
  for (let n = 1; n <= DOMAIN_SIZE; n++) sumOpenGap += lastGap[n];
  const meanOpenGap = sumOpenGap / DOMAIN_SIZE;
  let varOpenGap = 0;
  for (let n = 1; n <= DOMAIN_SIZE; n++) {
    const d = lastGap[n] - meanOpenGap;
    varOpenGap += d * d;
  }
  const stdOpenGap = Math.sqrt(varOpenGap / DOMAIN_SIZE) || 1.0;

  for (let n = 1; n <= DOMAIN_SIZE; n++) {
    // 1. DFT multi-harmonique réelle sur subPast
    let power = 0;
    for (let pIdx = 0; pIdx < harmonicPeriods.length; pIdx++) {
      const re = cosAcc[pIdx][n];
      const im = sinAcc[pIdx][n];
      power += (re * re + im * im) / Math.max(1, specCap);
    }
    rawSpectral[n] = power;

    // 2. Série d'écarts réelle de n (du plus ancien au plus récent)
    const idxList = hitIndices[n];
    const gapsChrono: number[] = [];
    for (let j = idxList.length - 1; j > 0; j--) {
      gapsChrono.push(idxList[j] - idxList[j - 1]);
    }
    gapsChrono.push(lastGap[n]);

    // Cadence empirique lissée vers T0_CYCLE + Tukey fence & CV
    const mGaps = gapsChrono.length;
    const avgEmpGap = mGaps > 0 ? gapsChrono.reduce((a, b) => a + b, 0) / mGaps : T0_CYCLE;
    const smoothedCadence = (mGaps * avgEmpGap + T0_CYCLE) / (mGaps + 1.0);
    let gapVar = 0;
    for (let j = 0; j < mGaps; j++) {
      const d = gapsChrono[j] - avgEmpGap;
      gapVar += d * d;
    }
    const gapStd = mGaps > 1 ? Math.sqrt(gapVar / mGaps) : T0_CYCLE / Math.sqrt(DRAW_SIZE);
    const cvGap = gapStd / Math.max(1.0, smoothedCadence);
    const cadencePrecision = 1.0 / (1.0 + cvGap);
    const sortedG = [...gapsChrono].sort((a, b) => a - b);
    const q1G = sortedG[Math.floor(mGaps * 0.25)] ?? avgEmpGap;
    const q3G = sortedG[Math.floor(mGaps * 0.75)] ?? avgEmpGap;
    const tukeyFence = q3G + 1.5 * Math.max(1.0, q3G - q1G);
    const distToCadence = (lastGap[n] - smoothedCadence) / Math.max(2.0, gapStd);
    const readiness = Math.exp(-0.5 * distToCadence * distToCadence);
    const hazard = 1.0 / (1.0 + Math.exp(-(lastGap[n] - tukeyFence) / Math.max(1.0, gapStd)));
    rawCadence[n] = 100.0 * (0.6 * readiness * cadencePrecision + 0.4 * hazard);

    // 3. Entropie de permutation de Bandt-Pompe d=3
    if (mGaps >= 4) {
      const pCounts = new Float64Array(6);
      const triplets = mGaps - 2;
      for (let t = 0; t < triplets; t++) {
        pCounts[permIndex(gapsChrono[t], gapsChrono[t + 1], gapsChrono[t + 2])]++;
      }
      let hPerm = 0;
      const lap = 1.0 / 6.0;
      for (let p = 0; p < 6; p++) {
        const prob = (pCounts[p] + lap) / (triplets + 6.0 * lap);
        hPerm -= prob * Math.log(prob);
      }
      rawSeqKl[n] = Math.max(0, maxPermEntropy - hPerm);
    } else {
      rawSeqKl[n] = 0;
    }

    // 4. Exposant de Hurst local / persistance multi-échelle sur les écarts & fréquence récente
    if (mGaps >= 6) {
      const half = Math.floor(mGaps / 2);
      const meanAll = avgEmpGap;
      let devCum = 0;
      let maxCum = -Infinity;
      let minCum = Infinity;
      let sq = 0;
      for (let j = 0; j < mGaps; j++) {
        const d = gapsChrono[j] - meanAll;
        devCum += d;
        if (devCum > maxCum) maxCum = devCum;
        if (devCum < minCum) minCum = devCum;
        sq += d * d;
      }
      const rFull = maxCum - minCum;
      const sFull = Math.sqrt(sq / mGaps) || 1e-6;
      const rsFull = rFull / sFull;

      let devHalf = 0;
      let maxHalf = -Infinity;
      let minHalf = Infinity;
      let sqHalf = 0;
      const sliceMean = gapsChrono.slice(0, half).reduce((a, b) => a + b, 0) / Math.max(1, half);
      for (let j = 0; j < half; j++) {
        const d = gapsChrono[j] - sliceMean;
        devHalf += d;
        if (devHalf > maxHalf) maxHalf = devHalf;
        if (devHalf < minHalf) minHalf = devHalf;
        sqHalf += d * d;
      }
      const rsHalf = (maxHalf - minHalf) / (Math.sqrt(sqHalf / Math.max(1, half)) || 1e-6);
      const hurstEst =
        rsHalf > 1e-6 && rsFull > 1e-6 && mGaps > half
          ? Math.log(rsFull / rsHalf) / Math.log(mGaps / Math.max(1, half))
          : 0.5;
      rawFractalH[n] = Math.max(0.05, Math.min(0.95, hurstEst));
    } else {
      // Régularisation continue sur le ratio fréquence courte / longue (tendance vs retour)
      const shortP = shortFreq[n] / shortLen;
      const longP = freq[n] / lenPast;
      rawFractalH[n] = 0.5 + 0.35 * Math.tanh((shortP - longP) * T0_CYCLE);
    }

    // 5. Composantes d'anomalie d'isolation (écart standardisé + rareté fréquentielle)
    rawGapDev[n] = Math.abs(lastGap[n] - meanOpenGap) / stdOpenGap;
    rawFreqDev[n] = Math.abs(freq[n] / lenPast - P0_5_90) / Math.sqrt(P0_5_90 * (1.0 - P0_5_90) / lenPast);
  }

  // Normalisation robuste inter-numéros (médiane / MAD) pour SPECTRAL et SEQUENCE_PATTERN
  const robustStats = (arr: Float64Array): { median: number; mad: number } => {
    const vals = Array.from(arr.subarray(1, DOMAIN_SIZE + 1)).sort((a, b) => a - b);
    const med = vals[Math.floor(vals.length / 2)] || 0;
    const devs = vals.map((v) => Math.abs(v - med)).sort((a, b) => a - b);
    const mad = Math.max(1e-6, (devs[Math.floor(devs.length / 2)] || 0) * 1.4826);
    return { median: med, mad };
  };
  const specStats = robustStats(rawSpectral);
  const seqStats = robustStats(rawSeqKl);

  // Variances pour fusion MVUE Gauss-Markov d'ISOLATION_ANOMALY
  const varArr = (arr: Float64Array): number => {
    let m = 0;
    for (let i = 1; i <= DOMAIN_SIZE; i++) m += arr[i];
    m /= DOMAIN_SIZE;
    let v = 0;
    for (let i = 1; i <= DOMAIN_SIZE; i++) v += (arr[i] - m) * (arr[i] - m);
    return Math.max(1e-9, v / DOMAIN_SIZE);
  };
  const varGapDev = varArr(rawGapDev);
  const varFreqDev = varArr(rawFreqDev);
  const wIsoGap = 1.0 / varGapDev;
  const wIsoFreq = 1.0 / varFreqDev;

  // Taux empiriques lissés pour INTER_DRAW_RESONANCE (uniquement calculés sur subPast)
  const expectedCarryObs = selfTransPairs * DRAW_SIZE * P0_5_90;
  const repeatRateFactor =
    selfTransPairs > 0
      ? (selfRepeatSum + T0_CYCLE * P0_5_90) / (expectedCarryObs + T0_CYCLE * P0_5_90)
      : 1.0;
  const mirrorRateFactor =
    selfTransPairs > 0
      ? (selfMirrorSum + T0_CYCLE * P0_5_90) / (expectedCarryObs + T0_CYCLE * P0_5_90)
      : 1.0;
  const compRateFactor =
    selfTransPairs > 0
      ? (selfCompSum + T0_CYCLE * P0_5_90) / (expectedCarryObs + T0_CYCLE * P0_5_90)
      : 1.0;

  const sigmaCircular = DOMAIN_SIZE / 6.0; // 15.0 (couverture 3-sigma sur l'anneau)
  const twoSigmaSq = 2.0 * sigmaCircular * sigmaCircular;

  const matrix: Record<number, Record<AlgoKey, number>> = {};

  for (let n = 1; n <= DOMAIN_SIZE; n++) {
    const gap = lastGap[n];
    const freqPct = (freq[n] / maxFreq) * 100.0;
    const gapSurvival = (1.0 - Math.pow(1.0 - P0_5_90, gap)) * 100.0;
    const momPct = (momentum[n] / maxMom) * 100.0;
    const bayesPosterior =
      ((freq[n] + 1.0) / (lenPast + T0_CYCLE)) * T0_CYCLE * 50.0;

    let markovAcc = 0;
    let affAcc = 0;
    let jaccardAcc = 0;
    let jaccardCnt = 0;
    let minGridDist = GRID_DIAG;
    let symmetryAcc = 0;
    let shadowKernelSum = 0;
    let interSelfSignal = 0;

    const rowN = Math.floor((n - 1) / 10);
    const colN = (n - 1) % 10;
    const mirN = getMirrorNumber(n);
    const compN = getComplement90(n);

    for (const pw of prevSet) {
      const cooc = pairCooc[pw * (DOMAIN_SIZE + 1) + n];
      markovAcc += (cooc + 1.0) / (freq[pw] + T0_CYCLE);
      affAcc += cooc / (lenPast * P0_5_90 + 1.0);
      const union = freq[pw] + freq[n] - cooc;
      if (union > 0) {
        jaccardAcc += (cooc + 1.0) / (union + 2.0);
        jaccardCnt++;
      }

      const rowP = Math.floor((pw - 1) / 10);
      const colP = (pw - 1) % 10;
      const dGrid = Math.sqrt((rowN - rowP) ** 2 + (colN - colP) ** 2);
      if (dGrid < minGridDist) minGridDist = dGrid;
      const dLin = Math.abs(n - pw);
      const dCirc = Math.min(dLin, DOMAIN_SIZE - dLin);
      shadowKernelSum += Math.exp(-(dCirc * dCirc) / twoSigmaSq);

      if (dLin === 1) symmetryAcc += 40;
      if (pw === compN) symmetryAcc += 50;
      if (mirN >= 1 && mirN <= DOMAIN_SIZE && pw === mirN) symmetryAcc += 45;

      if (pw === n) interSelfSignal += 50.0 * repeatRateFactor;
      if (pw === compN && compN !== n) interSelfSignal += 35.0 * compRateFactor;
      if (pw === mirN && mirN !== n) interSelfSignal += 35.0 * mirrorRateFactor;
    }

    const normMarkov = prevSet.size > 0 ? (markovAcc / prevSet.size) * 100.0 * T0_CYCLE * 0.5 : 50.0;
    const normAffinity = prevSet.size > 0 ? Math.min(100.0, (affAcc / prevSet.size) * 40.0) : 50.0;
    const normJaccard = jaccardCnt > 0 ? (jaccardAcc / jaccardCnt) * 100.0 : 50.0;
    const spatialScore = Math.exp(-minGridDist / (GRID_DIAG / DRAW_SIZE)) * 100.0;
    const hawkesScore = (hawkes[n] / maxHawkes) * 100.0;

    // Spectrale DFT multi-harmonique réelle normalisée via sigmoïde logistique robuste
    const zSpec = (rawSpectral[n] - specStats.median) / specStats.mad;
    const spectralVal = 100.0 / (1.0 + Math.exp(-1.702 * zSpec));

    // Ondelette Ricker multi-échelle sur les périodes physiques T0/2, T0, 2*T0
    const rickerScales = [T0_CYCLE * 0.5, T0_CYCLE, T0_CYCLE * 2.0];
    let rickerSum = 0;
    for (const sc of rickerScales) {
      const uR = (gap - sc) / (sc * 0.5);
      rickerSum += (1.0 - uR * uR) * Math.exp(-0.5 * uR * uR);
    }
    const rickerMean = rickerSum / rickerScales.length;
    const rickerScore = ((rickerMean + 0.5) / 1.5) * 100.0;

    let netDeg = 0;
    for (let c = 1; c <= DOMAIN_SIZE; c++) netDeg += pairCooc[n * (DOMAIN_SIZE + 1) + c];
    const networkScore = Math.min(100.0, (netDeg / (lenPast * DRAW_SIZE + 1.0)) * 100.0);

    const gapDrift = prevGap[n] > 0 ? Math.tanh((gap - prevGap[n]) / T0_CYCLE) : 0;
    const trendScore = 50.0 + 45.0 * gapDrift;
    const isingVal = 100.0 / (1.0 + Math.exp(-(gap - T0_CYCLE) / (T0_CYCLE / DRAW_SIZE)));

    const zSeq = (rawSeqKl[n] - seqStats.median) / seqStats.mad;
    const seqPatternScore = 100.0 / (1.0 + Math.exp(-1.702 * zSeq));

    const fractalScore = clamp(50.0 + 50.0 * Math.tanh((rawFractalH[n] - 0.5) * 4.0), 0, 100);
    const shadowScore = prevSet.size > 0 ? clamp((shadowKernelSum / prevSet.size) * 100.0, 0, 100) : 50.0;

    // Echo State déterministe : alignement cosinus multi-échelles des traces de réservoir
    let dotEsn = 0;
    let magNum = 0;
    let magPrev = 0;
    for (let sIdx = 0; sIdx < esnScales.length; sIdx++) {
      const traceN = esnWinnerTraces[sIdx][n];
      const traceP = Math.abs(esnPrevTrace[sIdx]) + 1.0 / esnScales[sIdx];
      dotEsn += traceN * traceP;
      magNum += traceN * traceN;
      magPrev += traceP * traceP;
    }
    const esnSim = dotEsn / (Math.sqrt(magNum * magPrev) + 1e-9);
    const echoScore = clamp(50.0 + 50.0 * Math.tanh((esnSim - 0.5) * Math.E), 0, 100);

    // Anomalie d'isolation par MVUE Gauss-Markov (variance inverse)
    const isoFused = (rawGapDev[n] * wIsoGap + rawFreqDev[n] * wIsoFreq) / (wIsoGap + wIsoFreq);
    const isoScore = clamp(100.0 * Math.tanh(isoFused / Math.E), 0, 100);

    // Dynamique par déciles (GAP_BAND_SEQUENCE) : impulsion récente de la dizaine + Ising + survie
    const decileIdx = Math.min(8, Math.floor((n - 1) / 10));
    const decileShortRate = decileShort[decileIdx] / Math.max(1, shortLen * DRAW_SIZE);
    const decileLongRate = decileLong[decileIdx] / Math.max(1, maxScan * DRAW_SIZE);
    const decileMomentum = 50.0 + 50.0 * Math.tanh((decileShortRate - decileLongRate) * T0_CYCLE);
    const gapBandScore = clamp((gapSurvival + isingVal + decileMomentum) / 3.0, 0, 100);

    const machScore = hasMachine
      ? clamp(
          (prevMachineSet.has(n) ? 55.0 : 0.0) +
            ((machineWinCooc[n] + 0.5) / (machineFreq[n] + T0_CYCLE)) * 45.0 * T0_CYCLE * P0_5_90 * 2.0,
          0,
          100
        )
      : 0.0;

    const interDrawScore = clamp(
      50.0 * Math.tanh(interSelfSignal / 50.0) + 0.5 * clamp(normMarkov, 0, 100),
      0,
      100
    );

    matrix[n] = {
      [AlgoKey.FREQUENCY]: freqPct,
      [AlgoKey.GAPS]: gapSurvival,
      [AlgoKey.SPECTRAL]: clamp(spectralVal, 0, 100),
      [AlgoKey.MARKOV]: Math.min(100.0, normMarkov),
      [AlgoKey.BAYES]: Math.min(100.0, bayesPosterior),
      [AlgoKey.MOMENTUM]: momPct,
      [AlgoKey.AFFINITY]: normAffinity,
      [AlgoKey.SPATIAL]: spatialScore,
      [AlgoKey.TEMPORAL]: 0.5 * momPct + 0.5 * hawkesScore,
      [AlgoKey.FRACTAL]: fractalScore,
      [AlgoKey.SHADOW_PROBABILITY]: shadowScore,
      [AlgoKey.NETWORK_CORRELATION]: networkScore,
      [AlgoKey.ECHO_STATE]: echoScore,
      [AlgoKey.GAP_SEQUENCE]: isingVal,
      [AlgoKey.DERIVED_NEIGHBOR]: Math.min(100.0, symmetryAcc),
      [AlgoKey.GAP_PATTERN]: hawkesScore,
      [AlgoKey.SEQUENCE_PATTERN]: clamp(seqPatternScore, 0, 100),
      [AlgoKey.GAP_CADENCE]: clamp(rawCadence[n], 0, 100),
      [AlgoKey.GAP_TREND]: clamp(trendScore, 0, 100),
      [AlgoKey.INTER_MONTHLY_RESONANCE]: clamp(rickerScore, 0, 100),
      [AlgoKey.ISOLATION_ANOMALY]: isoScore,
      [AlgoKey.GAP_BAND_SEQUENCE]: gapBandScore,
      [AlgoKey.MACHINE_TRANSFER]: machScore,
      [AlgoKey.INTER_DRAW_RESONANCE]: interDrawScore,
      [AlgoKey.JACCARD]: normJaccard,
    };
  }

  return matrix;
};

/**
 * Construit de manière strictement causale les tenseurs multi-canaux 90 x 25 à partir d'un historique brut.
 * Garantit qu'aucun worker (Genetic, Bayesian, SA, PSO) n'évalue sur un tenseur vide ou sur 2 canaux seulement.
 */
export const buildMultiChannelTensorsFromHistory = (
  history: DrawResultLite[],
  depth: number,
  hasMachine: boolean = true
): TensorContext[] => {
  if (!Array.isArray(history) || history.length < 6) return [];

  const maxSteps = Math.min(history.length - 5, Math.max(1, depth));
  const tensors: TensorContext[] = [];

  for (let i = 0; i < maxSteps; i++) {
    const targetWinners = (history[i]?.gagnants || []).filter(
      (n) => n >= 1 && n <= DOMAIN_SIZE
    );
    if (targetWinners.length === 0) continue;

    const past = history.slice(i + 1);
    const contextSize = Math.min(
      past.length,
      Math.max(T0_CYCLE, Math.floor(past.length * (1.0 - VALIDATION_FRACTION)))
    );
    const subPast = past.slice(0, contextSize);
    const matrix = computeCausalChannelMatrixFromPast(subPast, hasMachine);

    tensors.push({
      drawId: history[i]?.id || `draw_${i}`,
      targetWinners,
      matrix,
    });
  }

  return tensors;
};

const evaluateTensorSubset = (
  w: OptimizerWeightMap,
  tensors: TensorContext[],
  coeffs: AdaptiveCoeffs,
  hurst: number
): number => {
  if (tensors.length === 0) return 0;

  const keys = Object.keys(w).filter((k) => (w[k] ?? 0) > 0) as AlgoKey[];
  let totalFitness = 0;

  for (const tensor of tensors) {
    const scores: { num: number; score: number }[] = [];
    const allScores: number[] = [];

    for (let num = 1; num <= DOMAIN_SIZE; num++) {
      const metrics = tensor.matrix[num];
      if (!metrics) continue;
      let sum = 0;
      for (const k of keys) {
        sum += (metrics[k] || 0) * (w[k] || 0);
      }
      allScores.push(sum);
      scores.push({ num, score: sum });
    }

    if (allScores.length === 0) continue;

    const sortedVals = [...allScores].sort((a, b) => a - b);
    const median = sortedVals[Math.floor(sortedVals.length / 2)];
    const mean = allScores.reduce((a, b) => a + b, 0) / allScores.length;
    const variance =
      allScores.reduce((a, b) => a + (b - mean) * (b - mean), 0) / allScores.length;
    const stdDev = Math.sqrt(variance) || 1e-6;
    const slope = 1.0 / stdDev;

    for (const s of scores) {
      const z = (s.score - median) / stdDev;
      s.score = 100.0 / (1.0 + Math.exp(-slope * z));
    }

    scores.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.num - b.num));
    const top5 = scores.slice(0, DRAW_SIZE).map((s) => s.num);
    const top10 = scores.slice(0, DRAW_SIZE * 2).map((s) => s.num);

    // Similarité topologique continue (sans constante magique arbitraire)
    let totalContinLoss = 0;
    const linScale = 1.0 / DRAW_SIZE;
    const gridScale = 1.0 / (GRID_DIAG / DRAW_SIZE);

    for (const wVal of tensor.targetWinners) {
      let maxSimForWinner = 1e-9;
      const rowW = Math.floor((wVal - 1) / 10);
      const colW = (wVal - 1) % 10;
      const compW = getComplement90(wVal);

      for (const p of top5) {
        let sim = 0.0;
        if (p === wVal) {
          sim = 1.0;
        } else {
          const linSim = Math.exp(-linScale * Math.abs(p - wVal)) * coeffs.cLinear;
          const rowP = Math.floor((p - 1) / 10);
          const colP = (p - 1) % 10;
          const gridDist = Math.sqrt((rowP - rowW) ** 2 + (colP - colW) ** 2);
          const gridSim = Math.exp(-gridScale * gridDist) * coeffs.cGrid;

          let mirrorSim = 0.0;
          if (p === compW) mirrorSim = coeffs.cMirror;
          const mirP = getMirrorNumber(p);
          if (mirP >= 1 && mirP <= DOMAIN_SIZE && mirP === wVal) {
            mirrorSim = Math.max(mirrorSim, coeffs.cMirror * 0.9);
          }

          const harmonicSim = p % 10 === wVal % 10 ? coeffs.cHarmonic : 0.0;
          const decadeSim = rowP === rowW ? coeffs.cDecade : 0.0;

          sim = Math.max(linSim, gridSim, mirrorSim, harmonicSim, decadeSim);
        }
        if (sim > maxSimForWinner) maxSimForWinner = sim;
      }
      totalContinLoss += 1.0 - maxSimForWinner;
    }

    const targetSize = tensor.targetWinners.length || DRAW_SIZE;
    const globalSimilarityScore = targetSize - totalContinLoss;

    let top10Energy = 0;
    if (tensor.topologicalProximity) {
      top10.forEach((p, idx) => {
        const prox = tensor.topologicalProximity![p] || 0;
        const rankWeight = Math.exp(-idx / DRAW_SIZE);
        top10Energy += Math.tanh(prox * rankWeight);
      });
    } else {
      for (const wVal of tensor.targetWinners) {
        let nodeEnergy = 0;
        top10.forEach((p, idx) => {
          const rankWeight = Math.exp(-idx / DRAW_SIZE);
          const proximity = Math.exp(-Math.abs(p - wVal) / T0_CYCLE);
          nodeEnergy += proximity * rankWeight;
        });
        top10Energy += Math.tanh(nodeEnergy);
      }
    }

    // Score de Brier calibré par dichotomie sur le simplexe sum(p) = DRAW_SIZE
    const scoreByNum = new Float64Array(DOMAIN_SIZE + 1);
    for (const s of scores) scoreByNum[s.num] = s.score / 10.0;

    let lo = -50.0;
    let hi = 50.0;
    let cShift = 0.0;
    for (let iter = 0; iter < 12; iter++) {
      cShift = 0.5 * (lo + hi);
      let sumP = 0;
      for (let n = 1; n <= DOMAIN_SIZE; n++) {
        sumP += 1.0 / (1.0 + Math.exp(-(scoreByNum[n] - cShift)));
      }
      if (sumP > DRAW_SIZE) lo = cShift;
      else hi = cShift;
    }

    const winnerSet = new Set(tensor.targetWinners);
    let brierSum = 0;
    for (let n = 1; n <= DOMAIN_SIZE; n++) {
      const pCal = 1.0 / (1.0 + Math.exp(-(scoreByNum[n] - cShift)));
      const y = winnerSet.has(n) ? 1.0 : 0.0;
      const diff = pCal - y;
      brierSum += diff * diff;
    }
    const meanBrier = brierSum / DOMAIN_SIZE;

    const hWeight = clamp(hurst, 0.1, 0.9);
    const simTerm = globalSimilarityScore * (1.0 + globalSimilarityScore / targetSize);
    const calPenalty = (1.0 - hWeight) * meanBrier * DOMAIN_SIZE;

    totalFitness += simTerm + top10Energy - calPenalty;
  }

  return totalFitness / tensors.length;
};

/**
 * Évaluation unifiée Walk-Forward Train/Validation avec régularisation d'entropie
 * et pénalisation continue du surapprentissage entre train et validation.
 */
export const evaluateWalkForwardTensorFitness = (
  w: OptimizerWeightMap,
  tensors: TensorContext[],
  coeffs?: AdaptiveCoeffs,
  hurst: number = 0.5,
  entropy: number = 0.5
): number => {
  if (!tensors || tensors.length === 0) return 0;

  const activeCoeffs = coeffs || computeAdaptiveCoeffs(tensors);
  const safeHurst = clamp(Number.isFinite(hurst) ? hurst : 0.5, 0.05, 0.95);
  const safeEntropy = clamp(Number.isFinite(entropy) ? entropy : 0.5, 0.05, 0.95);

  // Entropie de Shannon des poids pour éviter la dégénérescence mono-canal
  const activeVals = Object.values(w)
    .map((v) => Number(v) || 0)
    .filter((v) => v > 1e-9);
  const sumW = activeVals.reduce((a, b) => a + b, 0) || 1.0;
  let wEntropy = 0;
  for (const v of activeVals) {
    const p = v / sumW;
    wEntropy -= p * Math.log2(p);
  }
  const normWeightEntropy =
    activeVals.length > 1 ? wEntropy / Math.log2(activeVals.length) : 0;

  const numTensors = tensors.length;
  const trainRatio =
    1.0 -
    VALIDATION_FRACTION *
      (1.0 - Math.exp(-Math.max(0, numTensors - 1) * VALIDATION_FRACTION));
  const splitIndex = Math.floor(numTensors * trainRatio);

  let coreScore: number;
  if (splitIndex > 0 && splitIndex < numTensors) {
    const trainTensors = tensors.slice(0, splitIndex);
    const valTensors = tensors.slice(splitIndex);
    const fitTrain = evaluateTensorSubset(w, trainTensors, activeCoeffs, safeHurst);
    const fitVal = evaluateTensorSubset(w, valTensors, activeCoeffs, safeHurst);
    const valWeight = 1.0 - safeHurst;
    const overfitCoeff = 0.5 * safeEntropy + P0_5_90;
    coreScore =
      fitTrain +
      valWeight * fitVal -
      overfitCoeff * Math.abs(fitTrain - fitVal);
  } else {
    coreScore = evaluateTensorSubset(w, tensors, activeCoeffs, safeHurst);
  }

  // Bonus doux d'entropie pondéré par le régime chaotique
  return coreScore + safeEntropy * normWeightEntropy;
};

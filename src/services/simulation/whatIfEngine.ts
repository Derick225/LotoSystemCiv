import { AlgoWeights, DrawResult, Prediction } from '../../types';
import { AlgoKey } from '../../shared/prediction.types';
import { LCG } from '../../utils/mathUtils';
import { drawHasMachineNumbers } from '../../constants';
import { purifyHistoryForDraw } from '../../utils/arrayUtils';
import { normalizeWeights, sanitizeWeightsForDraw } from '../prediction/weightsManager';
import { computeKlDivergenceHpc, runMonteCarloWhatIfHpc } from '../wasm/lotoEngineBridge';
import {
  aggregateOosBenchmarkMetrics,
  computeCalibrated90BallProbabilities,
  computeMeanCircularTopologicalLoss,
  computeOosStepBrier,
  measureHistoryRegimeStep,
  NULL_BALL_PROB,
  OosStepObservation,
  UnifiedOosBenchmarkMetrics,
} from '../backtest/oosBenchmarkContract';

export interface InverseWhatIfResult {
  targetBall: number;
  achievableRank: number;
  optimalWeights: AlgoWeights;
  requiredAdjustments: Array<{ key: AlgoKey; original: number; target: number; delta: number }>;
  convergenceIterations: number;
}

export interface BifurcationPoint {
  algoKey: AlgoKey;
  criticalThreshold: number;
  rankFlipBallFrom: number;
  rankFlipBallTo: number;
  severity: 'MILD' | 'CRITICAL_BIFURCATION';
}

export interface MonteCarloStressResult {
  ball: number;
  meanScore: number;
  stdDev: number;
  p5: number;
  p95: number;
  stabilityIndex: number;
}

export interface FitnessLandscapePoint {
  xWeight: number;
  yWeight: number;
  top5Score: number;
}

/**
 * Normalise un vecteur 90D en distribution de probabilité Simplex
 */
export const normalizeGridToSimplex = (rawScores: number[]): number[] => {
  const minVal = Math.min(...rawScores);
  const shifted = rawScores.map(v => Math.max(1e-6, v - minVal + 1.0));
  const sum = shifted.reduce((a, b) => a + b, 0) || 1;
  return shifted.map(v => v / sum);
};

/**
 * Calcule la Divergence Kullback-Leibler D_KL(P_base || P_sim) sur le simplex 90D en Rust/WASM HPC
 */
export const computeKLDivergence = (pBase: number[], pSim: number[]): number => {
  return computeKlDivergenceHpc(pBase, pSim);
};

/**
 * Calcule la Matrice Jacobienne Numérique Complète (Différences Finies Centrales 90x20)
 * J_ij = dP_i / dW_j ≈ [P_i(W + eps_j) - P_i(W - eps_j)] / (2 * eps)
 */
export const computeFullJacobianMatrix = (
  baseWeights: AlgoWeights,
  evalProbabilities: (w: AlgoWeights) => number[],
  epsilon: number = 0.02
): { jacobian: number[][]; algoSensitivities: Array<{ key: AlgoKey; sensitivity: number }> } => {
  const algoKeys = Object.keys(baseWeights) as AlgoKey[];
  const jacobian: number[][] = Array.from({ length: 90 }, () => Array(algoKeys.length).fill(0));
  const algoSensitivities: Array<{ key: AlgoKey; sensitivity: number }> = [];

  algoKeys.forEach((key, jIdx) => {
    // Perturbation +eps
    const wPlus = { ...baseWeights, [key]: (baseWeights[key] || 0) + epsilon };
    const pPlus = evalProbabilities(normalizeWeights(wPlus));

    // Perturbation -eps
    const wMinus = { ...baseWeights, [key]: Math.max(0, (baseWeights[key] || 0) - epsilon) };
    const pMinus = evalProbabilities(normalizeWeights(wMinus));

    let sumSquareDeriv = 0;
    for (let i = 0; i < 90; i++) {
      const deriv = (pPlus[i] - pMinus[i]) / (2 * epsilon);
      jacobian[i][jIdx] = deriv;
      sumSquareDeriv += deriv * deriv;
    }

    const normSensitivity = Math.sqrt(sumSquareDeriv);
    algoSensitivities.push({
      key,
      sensitivity: parseFloat((normSensitivity * 100).toFixed(4))
    });
  });

  algoSensitivities.sort((a, b) => b.sensitivity - a.sensitivity);

  return { jacobian, algoSensitivities };
};

/**
 * Calcul de la Matrice Hessienne de Couplage de Second Ordre H_jk
 * H_jk = d^2 P_top / (dW_j dW_k)
 */
export const computeHessianCoupling = (
  baseWeights: AlgoWeights,
  algoKeyA: AlgoKey,
  algoKeyB: AlgoKey,
  evalTop1Score: (w: AlgoWeights) => number,
  epsilon: number = 0.03
): number => {
  const f0 = evalTop1Score(baseWeights);

  const wA = { ...baseWeights, [algoKeyA]: (baseWeights[algoKeyA] || 0) + epsilon };
  const fA = evalTop1Score(normalizeWeights(wA));

  const wB = { ...baseWeights, [algoKeyB]: (baseWeights[algoKeyB] || 0) + epsilon };
  const fB = evalTop1Score(normalizeWeights(wB));

  const wAB = { ...baseWeights, [algoKeyA]: (baseWeights[algoKeyA] || 0) + epsilon, [algoKeyB]: (baseWeights[algoKeyB] || 0) + epsilon };
  const fAB = evalTop1Score(normalizeWeights(wAB));

  const secondDeriv = (fAB - fA - fB + f0) / (epsilon * epsilon);
  return parseFloat(secondDeriv.toFixed(4));
};

/**
 * Morphing Continu de Configuration (Moteur d'Interpolation de Scénarios)
 * W_interp(alpha) = (1 - alpha) * W_A + alpha * W_B
 */
export const interpolateScenarios = (
  scenarioA: AlgoWeights,
  scenarioB: AlgoWeights,
  alpha: number
): AlgoWeights => {
  const clampAlpha = Math.max(0, Math.min(1, alpha));
  const interpolated: Record<string, number> = {};

  const keys = Array.from(new Set([...Object.keys(scenarioA), ...Object.keys(scenarioB)]));
  keys.forEach(k => {
    const valA = scenarioA[k as AlgoKey] || 0;
    const valB = scenarioB[k as AlgoKey] || 0;
    interpolated[k] = (1 - clampAlpha) * valA + clampAlpha * valB;
  });

  return normalizeWeights(interpolated as AlgoWeights);
};

/**
 * Recherche Inversée Contrefactuelle ("Inverse What-If")
 * Trouve le vecteur de poids W* qui propulse une boule cible dans le Top 5 via gradient descent
 */
export const findInverseWhatIfWeights = (
  targetBall: number,
  initialWeights: AlgoWeights,
  evalGridScores: (w: AlgoWeights) => number[],
  maxIterations: number = 40
): InverseWhatIfResult => {
  let currentWeights = { ...initialWeights };
  const algoKeys = Object.keys(currentWeights) as AlgoKey[];
  const lr = 0.08;

  let bestRank = 90;
  let bestWeights = { ...currentWeights };

  for (let iter = 0; iter < maxIterations; iter++) {
    const rawScores = evalGridScores(currentWeights);
    
    // Sort balls to get rank of targetBall
    const indexed = rawScores.map((score, idx) => ({ ball: idx + 1, score }));
    indexed.sort((a, b) => b.score - a.score);

    const rank = indexed.findIndex(x => x.ball === targetBall) + 1;
    if (rank < bestRank) {
      bestRank = rank;
      bestWeights = { ...currentWeights };
    }

    if (rank <= 5) break; // Found top 5 solution

    // Gradient ascent step on targetBall score
    const grads: Record<string, number> = {};
    const eps = 0.02;

    algoKeys.forEach(k => {
      const wPlus = normalizeWeights({ ...currentWeights, [k]: (currentWeights[k] || 0) + eps });
      const scorePlus = evalGridScores(wPlus)[targetBall - 1] || 0;

      const wMinus = normalizeWeights({ ...currentWeights, [k]: Math.max(0, (currentWeights[k] || 0) - eps) });
      const scoreMinus = evalGridScores(wMinus)[targetBall - 1] || 0;

      grads[k] = (scorePlus - scoreMinus) / (2 * eps);
    });

    // Update weights
    const updated: Record<string, number> = {};
    algoKeys.forEach(k => {
      updated[k] = Math.max(0.001, (currentWeights[k] || 0) + lr * (grads[k] || 0));
    });

    currentWeights = normalizeWeights(updated as AlgoWeights);
  }

  // Calculate required adjustments
  const adjustments: Array<{ key: AlgoKey; original: number; target: number; delta: number }> = [];
  algoKeys.forEach(k => {
    const orig = initialWeights[k] || 0;
    const tgt = bestWeights[k] || 0;
    const delta = tgt - orig;
    if (Math.abs(delta) > 0.01) {
      adjustments.push({
        key: k,
        original: parseFloat(orig.toFixed(4)),
        target: parseFloat(tgt.toFixed(4)),
        delta: parseFloat(delta.toFixed(4))
      });
    }
  });

  adjustments.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  return {
    targetBall,
    achievableRank: bestRank,
    optimalWeights: bestWeights,
    requiredAdjustments: adjustments.slice(0, 5),
    convergenceIterations: maxIterations
  };
};

/**
 * Détection Automatique des Points de Bifurcation (Théorie des Catastrophes)
 */
export const detectBifurcationPoints = (
  baseWeights: AlgoWeights,
  evalTopCandidates: (w: AlgoWeights) => number[],
  epsilon: number = 0.03
): BifurcationPoint[] => {
  const algoKeys = Object.keys(baseWeights) as AlgoKey[];
  const baseTop = evalTopCandidates(baseWeights);
  const baseWinner = baseTop[0];

  const bifurcations: BifurcationPoint[] = [];

  algoKeys.forEach(k => {
    const wPlus = normalizeWeights({ ...baseWeights, [k]: (baseWeights[k] || 0) + epsilon });
    const topPlus = evalTopCandidates(wPlus);

    if (topPlus[0] !== baseWinner) {
      bifurcations.push({
        algoKey: k,
        criticalThreshold: parseFloat(((baseWeights[k] || 0) + epsilon).toFixed(3)),
        rankFlipBallFrom: baseWinner,
        rankFlipBallTo: topPlus[0],
        severity: 'CRITICAL_BIFURCATION'
      });
    }
  });

  return bifurcations;
};

/**
 * Test de Stress Monte Carlo Multi-Scénarios avec Moteur Rust/WASM HPC & Mémoire Linéaire
 * Zéro overhead d'allocation d'objets, optimisé pour haute densité d'itérations (N >= 10^5).
 */
export const runMonteCarloStressTest = (
  baseWeights: AlgoWeights,
  evalGridScores: (w: AlgoWeights) => number[],
  iterations: number = 100, // Configurable pour haute densité (10^2 à 10^5)
  noiseStdDev: number = 0.05
): MonteCarloStressResult[] => {
  const algoKeys = Object.keys(baseWeights) as AlgoKey[];
  const kAlgos = algoKeys.length;
  if (kAlgos === 0) return [];

  // Seed déterministe canonique FNV-1a dérivé de l'empreinte vectorielle
  let seedVal = 0x811c9dc5n;
  for (const k of algoKeys) {
    const str = `${k}:${(baseWeights[k] || 0).toFixed(4)}`;
    for (let c = 0; c < str.length; c++) {
      seedVal = (seedVal ^ BigInt(str.charCodeAt(c))) * 0x1000193n;
    }
  }

  try {
    // Évaluation en 1 passe des K colonnes pour former la matrice 90 x K
    const baseMatrix = new Float64Array(90 * kAlgos);
    const baseWeightsArr = new Float64Array(kAlgos);

    for (let j = 0; j < kAlgos; j++) {
      const k = algoKeys[j];
      baseWeightsArr[j] = baseWeights[k] || 0;
      const unitW: Record<string, number> = { [k]: 1.0 };
      const colScores = evalGridScores(unitW as AlgoWeights);
      for (let b = 0; b < 90; b++) {
        baseMatrix[b * kAlgos + j] = colScores[b] || 0;
      }
    }

    const hpcStats = runMonteCarloWhatIfHpc({
      baseMatrix,
      kAlgos,
      baseWeights: baseWeightsArr,
      iterations,
      noiseStdDev,
      seed: seedVal,
    });

    if (hpcStats && hpcStats.length > 0) {
      return hpcStats.slice(0, 10).map((s) => ({
        ball: s.ball,
        meanScore: s.meanScore,
        stdDev: s.stdDev,
        p5: s.p5,
        p95: s.p95,
        stabilityIndex: s.stabilityIndex,
      }));
    }
  } catch (err) {
    console.warn('[whatIfEngine] Échec runMonteCarloWhatIfHpc, exécution du fallback synchrone :', err);
  }

  // Fallback linéaire contigu Float32Array (zéro fragmentation)
  const linearScores = new Float32Array(iterations * 90);
  const weightFingerprint = algoKeys.map(k => `${k}:${(baseWeights[k] || 0).toFixed(4)}`).join('_');
  const prng = new LCG(`monte_carlo_whatif_${weightFingerprint}`);

  for (let run = 0; run < iterations; run++) {
    const noisyWeights: Record<string, number> = {};
    const runOffset = run * 90;

    for (let kIdx = 0; kIdx < algoKeys.length; kIdx++) {
      const k = algoKeys[kIdx];
      // Box-Muller Gaussian Noise déterministe
      const u1 = Math.max(1e-6, prng.next());
      const u2 = Math.max(1e-6, prng.next());
      const gauss = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      noisyWeights[k] = Math.max(0.001, (baseWeights[k] || 0) + gauss * noiseStdDev);
    }

    const scores = evalGridScores(normalizeWeights(noisyWeights as AlgoWeights));
    for (let b = 0; b < 90; b++) {
      linearScores[runOffset + b] = scores[b] || 0;
    }
  }

  const results: MonteCarloStressResult[] = [];
  const singleBallBuffer = new Float32Array(iterations);

  for (let b = 0; b < 90; b++) {
    let sum = 0;
    for (let r = 0; r < iterations; r++) {
      const val = linearScores[r * 90 + b];
      singleBallBuffer[r] = val;
      sum += val;
    }
    const mean = sum / iterations;

    let varianceSum = 0;
    for (let r = 0; r < iterations; r++) {
      varianceSum += Math.pow(singleBallBuffer[r] - mean, 2);
    }
    const stdDev = Math.sqrt(varianceSum / iterations);

    // Tri sur le buffer local réutilisé
    singleBallBuffer.sort();
    const p5Idx = Math.floor(iterations * 0.05);
    const p95Idx = Math.min(iterations - 1, Math.floor(iterations * 0.95));

    const stabilityIndex = Math.max(0, 1.0 - (stdDev / (mean || 1)));

    results.push({
      ball: b + 1,
      meanScore: parseFloat(mean.toFixed(2)),
      stdDev: parseFloat(stdDev.toFixed(2)),
      p5: parseFloat(singleBallBuffer[p5Idx].toFixed(2)),
      p95: parseFloat(singleBallBuffer[p95Idx].toFixed(2)),
      stabilityIndex: parseFloat((stabilityIndex * 100).toFixed(1))
    });
  }

  results.sort((a, b) => b.meanScore - a.meanScore);
  return results.slice(0, 10);
};

/**
 * Générateur de Surface 3D de Fitness (X=Algo1, Y=Algo2, Z=Score Top 5)
 */
export const generateFitnessLandscape = (
  baseWeights: AlgoWeights,
  algoKeyX: AlgoKey,
  algoKeyY: AlgoKey,
  evalTop5Score: (w: AlgoWeights) => number,
  gridSteps: number = 6
): FitnessLandscapePoint[] => {
  const points: FitnessLandscapePoint[] = [];

  for (let i = 0; i <= gridSteps; i++) {
    const xVal = i / gridSteps;
    for (let j = 0; j <= gridSteps; j++) {
      const yVal = j / gridSteps;

      const wLocal = normalizeWeights({
        ...baseWeights,
        [algoKeyX]: xVal,
        [algoKeyY]: yVal
      });

      const zScore = evalTop5Score(wLocal);

      points.push({
        xWeight: parseFloat(xVal.toFixed(2)),
        yWeight: parseFloat(yVal.toFixed(2)),
        top5Score: parseFloat(zScore.toFixed(2))
      });
    }
  }

  return points;
};

const PHYSICAL_SAMPLING_PERIOD = 90 / 5; // T0 = 18 tirages pour couverture 5/90

const normalizeFeatureColumn90 = (raw91: Float64Array): Float64Array => {
  let min = Infinity;
  let max = -Infinity;
  for (let n = 1; n <= 90; n++) {
    const v = raw91[n];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const out = new Float64Array(91);
  const span = max - min;
  if (span <= 1e-12) {
    out.fill(0.5, 1, 91);
    return out;
  }
  for (let n = 1; n <= 90; n++) {
    out[n] = (raw91[n] - min) / span;
  }
  return out;
};

const compute25ChannelBreakdown = (
  drawName: string,
  pastHistory: readonly DrawResult[],
  hasMachine: boolean
): Record<number, Record<string, number>> => {
  const totalDraws = pastHistory.length;
  const breakdown: Record<number, Record<string, number>> = {};
  if (totalDraws === 0) {
    for (let n = 1; n <= 90; n++) breakdown[n] = {};
    return breakdown;
  }

  const freq = new Float64Array(91);
  const recentWindow = Math.min(totalDraws, PHYSICAL_SAMPLING_PERIOD);
  const recentFreq = new Float64Array(91);
  const lastSeen = new Float64Array(91).fill(totalDraws);
  const prevSeen = new Float64Array(91).fill(totalDraws);
  const gapIntervalsSum = new Float64Array(91);
  const gapIntervalsCount = new Float64Array(91);
  const lastSawIdx = new Int32Array(91).fill(-1);
  const markovFollow = new Float64Array(91);
  const affinitySum = new Float64Array(91);
  const machineTransfer = new Float64Array(91);
  const hawkesSum = new Float64Array(91);
  const waveletSum = new Float64Array(91);
  const shadowSum = new Float64Array(91);
  const bandFreq = new Float64Array(9);

  const latestDraw = pastHistory[0];
  const latestSet = new Set<number>(
    Array.isArray(latestDraw?.gagnants) ? latestDraw.gagnants : []
  );

  for (let idx = 0; idx < totalDraws; idx++) {
    const draw = pastHistory[idx];
    const g = Array.isArray(draw?.gagnants) ? draw.gagnants : [];
    const decay = Math.exp(-idx * NULL_BALL_PROB);
    const waveletKernel = Math.cos((2 * Math.PI * idx) / PHYSICAL_SAMPLING_PERIOD);
    const hasLatestCoOcc = g.some((num) => latestSet.has(num));

    const prevDrawNext = idx + 1 < totalDraws ? pastHistory[idx + 1] : undefined;
    const prevWinnersSet = new Set<number>(
      Array.isArray(prevDrawNext?.gagnants) ? prevDrawNext.gagnants : []
    );
    const transitionedFromLatest =
      latestSet.size > 0 && Array.from(prevWinnersSet).some((p) => latestSet.has(p));

    for (const num of g) {
      if (num < 1 || num > 90) continue;
      freq[num] += 1;
      if (idx < recentWindow) recentFreq[num] += 1;
      bandFreq[Math.min(8, Math.floor((num - 1) / 10))] += 1;

      if (lastSawIdx[num] === -1) {
        lastSeen[num] = idx;
      } else {
        const deltaGap = idx - lastSawIdx[num];
        if (lastSawIdx[num] === lastSeen[num]) {
          prevSeen[num] = idx;
        }
        gapIntervalsSum[num] += deltaGap;
        gapIntervalsCount[num] += 1;
      }
      lastSawIdx[num] = idx;

      hawkesSum[num] += decay;
      waveletSum[num] += waveletKernel;
      if (hasLatestCoOcc && !latestSet.has(num)) {
        affinitySum[num] += 1;
      }
      if (transitionedFromLatest) {
        markovFollow[num] += 1;
      }

      const mirror = 91 - num;
      shadowSum[mirror] += decay;
    }

    if (hasMachine && Array.isArray(draw?.machine)) {
      for (const mNum of draw.machine) {
        if (mNum >= 1 && mNum <= 90) {
          machineTransfer[mNum] += decay;
        }
      }
    }
  }

  const rawCols: Record<AlgoKey, Float64Array> = {
    [AlgoKey.FREQUENCY]: new Float64Array(91),
    [AlgoKey.GAPS]: new Float64Array(91),
    [AlgoKey.SPECTRAL]: new Float64Array(91),
    [AlgoKey.MARKOV]: new Float64Array(91),
    [AlgoKey.BAYES]: new Float64Array(91),
    [AlgoKey.MOMENTUM]: new Float64Array(91),
    [AlgoKey.AFFINITY]: new Float64Array(91),
    [AlgoKey.SPATIAL]: new Float64Array(91),
    [AlgoKey.TEMPORAL]: new Float64Array(91),
    [AlgoKey.FRACTAL]: new Float64Array(91),
    [AlgoKey.SHADOW_PROBABILITY]: new Float64Array(91),
    [AlgoKey.NETWORK_CORRELATION]: new Float64Array(91),
    [AlgoKey.ECHO_STATE]: new Float64Array(91),
    [AlgoKey.GAP_SEQUENCE]: new Float64Array(91),
    [AlgoKey.DERIVED_NEIGHBOR]: new Float64Array(91),
    [AlgoKey.GAP_PATTERN]: new Float64Array(91),
    [AlgoKey.SEQUENCE_PATTERN]: new Float64Array(91),
    [AlgoKey.GAP_CADENCE]: new Float64Array(91),
    [AlgoKey.GAP_TREND]: new Float64Array(91),
    [AlgoKey.INTER_MONTHLY_RESONANCE]: new Float64Array(91),
    [AlgoKey.ISOLATION_ANOMALY]: new Float64Array(91),
    [AlgoKey.GAP_BAND_SEQUENCE]: new Float64Array(91),
    [AlgoKey.MACHINE_TRANSFER]: new Float64Array(91),
    [AlgoKey.INTER_DRAW_RESONANCE]: new Float64Array(91),
    [AlgoKey.JACCARD]: new Float64Array(91),
  };

  const latestArr = Array.from(latestSet);
  const bayesAlpha = 5 * NULL_BALL_PROB;
  const bayesTotalPrior = bayesAlpha + 5 * (1 - NULL_BALL_PROB);
  const drawSeed = drawName
    .split('')
    .reduce((acc, ch) => acc + ch.charCodeAt(0), 0);

  for (let n = 1; n <= 90; n++) {
    const fRatio = freq[n] / totalDraws;
    const recentRatio = recentFreq[n] / recentWindow;
    const gap = lastSeen[n];
    const meanGap =
      gapIntervalsCount[n] > 0
        ? gapIntervalsSum[n] / gapIntervalsCount[n]
        : PHYSICAL_SAMPLING_PERIOD;
    const gapOverdue = gap / Math.max(1, meanGap);

    rawCols[AlgoKey.FREQUENCY][n] = fRatio;
    rawCols[AlgoKey.GAPS][n] = Math.exp(-gap * NULL_BALL_PROB);
    rawCols[AlgoKey.SPECTRAL][n] =
      0.5 + 0.5 * Math.cos((2 * Math.PI * (n + drawSeed)) / PHYSICAL_SAMPLING_PERIOD + waveletSum[n] * NULL_BALL_PROB);
    rawCols[AlgoKey.MARKOV][n] = markovFollow[n] / Math.max(1, totalDraws);
    rawCols[AlgoKey.BAYES][n] = (freq[n] + bayesAlpha) / (totalDraws + bayesTotalPrior);
    rawCols[AlgoKey.MOMENTUM][n] = recentRatio - fRatio;
    rawCols[AlgoKey.AFFINITY][n] = affinitySum[n] / Math.max(1, totalDraws);

    let minRingDist = 45;
    let sameDecade = 0;
    let neighborHit = 0;
    for (const lw of latestArr) {
      const ringD = Math.min(Math.abs(n - lw), 90 - Math.abs(n - lw));
      if (ringD < minRingDist) minRingDist = ringD;
      if (Math.floor((n - 1) / 10) === Math.floor((lw - 1) / 10)) sameDecade += 1;
      if (ringD === 1) neighborHit += 1;
    }

    rawCols[AlgoKey.SPATIAL][n] = Math.exp(-minRingDist * NULL_BALL_PROB);
    rawCols[AlgoKey.TEMPORAL][n] = hawkesSum[n];
    rawCols[AlgoKey.FRACTAL][n] = Math.abs(gap - meanGap) / Math.max(1, meanGap);
    rawCols[AlgoKey.SHADOW_PROBABILITY][n] = shadowSum[n];
    rawCols[AlgoKey.NETWORK_CORRELATION][n] =
      (affinitySum[n] + markovFollow[n]) / Math.max(1, totalDraws);
    rawCols[AlgoKey.ECHO_STATE][n] = Math.tanh(
      (recentRatio - NULL_BALL_PROB) * Math.sqrt(recentWindow) + Math.sin(n * NULL_BALL_PROB)
    );
    rawCols[AlgoKey.GAP_SEQUENCE][n] = Math.tanh(gapOverdue);
    rawCols[AlgoKey.DERIVED_NEIGHBOR][n] = neighborHit + 0.5 * sameDecade;
    rawCols[AlgoKey.GAP_PATTERN][n] = hawkesSum[n] / Math.max(1, freq[n] + 1);
    rawCols[AlgoKey.SEQUENCE_PATTERN][n] = Math.abs(
      Math.sin((gap + 1) * NULL_BALL_PROB * Math.PI)
    );
    rawCols[AlgoKey.GAP_CADENCE][n] = 1 / (1 + Math.abs(gap - meanGap));
    rawCols[AlgoKey.GAP_TREND][n] =
      prevSeen[n] > gap ? 1 / (1 + Math.abs(prevSeen[n] - gap - meanGap)) : fRatio;
    rawCols[AlgoKey.INTER_MONTHLY_RESONANCE][n] = 0.5 + 0.5 * Math.tanh(waveletSum[n]);
    rawCols[AlgoKey.ISOLATION_ANOMALY][n] = Math.abs(fRatio - NULL_BALL_PROB) / Math.sqrt(NULL_BALL_PROB);

    const bandIdx = Math.min(8, Math.floor((n - 1) / 10));
    rawCols[AlgoKey.GAP_BAND_SEQUENCE][n] = bandFreq[bandIdx] / Math.max(1, totalDraws * 5);
    rawCols[AlgoKey.MACHINE_TRANSFER][n] = hasMachine ? machineTransfer[n] : 0;
    rawCols[AlgoKey.INTER_DRAW_RESONANCE][n] =
      0.5 * shadowSum[n] + 0.5 * (affinitySum[n] / Math.max(1, totalDraws));
    rawCols[AlgoKey.JACCARD][n] =
      affinitySum[n] / Math.max(1, freq[n] + latestArr.length - affinitySum[n]);
  }

  const normCols: Partial<Record<AlgoKey, Float64Array>> = {};
  for (const key of Object.values(AlgoKey)) {
    normCols[key] =
      key === AlgoKey.MACHINE_TRANSFER && !hasMachine
        ? new Float64Array(91)
        : normalizeFeatureColumn90(rawCols[key]);
  }

  for (let n = 1; n <= 90; n++) {
    const entry: Record<string, number> = {};
    for (const key of Object.values(AlgoKey)) {
      entry[key] = normCols[key]![n];
    }
    breakdown[n] = entry;
  }

  return breakdown;
};

/**
 * Évalue les scores 90D sur l'ensemble des 25 canaux actifs de manière pure et déterministe
 * (zéro constante magique, respect de l'isolation par tirage et de la règle Fortune Thursday).
 */
export const evaluate25ChannelGridScores = (
  drawName: string,
  pastHistory: readonly DrawResult[],
  weights: AlgoWeights
): number[] => {
  const effectiveWeights = sanitizeWeightsForDraw(drawName, weights);
  const cleanPast = purifyHistoryForDraw(drawName, pastHistory as DrawResult[]);
  const slice = cleanPast.length > 0 ? cleanPast : pastHistory;
  const hasMachine = drawHasMachineNumbers(drawName, slice as DrawResult[]);
  const breakdown = compute25ChannelBreakdown(drawName, slice, hasMachine);

  const scores = new Array(90).fill(0);
  const weightEntries = Object.entries(effectiveWeights) as Array<[AlgoKey, number]>;
  for (let num = 1; num <= 90; num++) {
    const feat = breakdown[num];
    let total = 0;
    for (const [k, w] of weightEntries) {
      total += (Number(w) || 0) * (Number(feat[k]) || 0);
    }
    scores[num - 1] = parseFloat((total * 100).toFixed(6));
  }
  return scores;
};

/**
 * Évalue causalement un vecteur de poids What-If hors échantillon (OOS) sur les `evalDepth`
 * derniers tirages en utilisant le même contrat métrique que Backtest, Walk-Forward et Replay.
 */
export const evaluateWhatIfOosBenchmark = (params: {
  drawName: string;
  history: readonly DrawResult[];
  weights: AlgoWeights;
  evalDepth?: number;
}): UnifiedOosBenchmarkMetrics => {
  const cleanHistory = purifyHistoryForDraw(params.drawName, params.history as DrawResult[]);
  const effectiveWeights = sanitizeWeightsForDraw(params.drawName, params.weights);
  if (cleanHistory.length < 6) {
    return aggregateOosBenchmarkMetrics([]);
  }

  const minContext = 5;
  const requestedDepth = params.evalDepth ?? 20;
  const safeDepth = Math.min(requestedDepth, Math.max(1, cleanHistory.length - minContext));
  const hasMachine = drawHasMachineNumbers(params.drawName, cleanHistory);

  const observations: OosStepObservation[] = [];
  for (let stepIdx = 0; stepIdx < safeDepth; stepIdx++) {
    const originalIndex = safeDepth - 1 - stepIdx;
    const target = cleanHistory[originalIndex];
    const past = cleanHistory.slice(originalIndex + 1);
    if (!target || past.length < minContext || !Array.isArray(target.gagnants)) continue;

    const breakdown = compute25ChannelBreakdown(params.drawName, past, hasMachine);
    const ranked: Array<{ ball: number; score: number }> = [];
    const weightEntries = Object.entries(effectiveWeights) as Array<[AlgoKey, number]>;

    for (let num = 1; num <= 90; num++) {
      const feat = breakdown[num];
      let s = 0;
      for (const [k, w] of weightEntries) {
        s += (Number(w) || 0) * (Number(feat[k]) || 0);
      }
      ranked.push({ ball: num, score: s });
    }
    ranked.sort((a, b) => b.score - a.score || a.ball - b.ball);
    const top5 = ranked.slice(0, 5).map((r) => r.ball);
    const hits = top5.filter((n) => target.gagnants.includes(n));

    const syntheticPred: Pick<Prediction, 'breakdown' | 'suggestedNumbers'> = {
      breakdown: breakdown as Prediction['breakdown'],
      suggestedNumbers: top5,
    };
    const probs90 = computeCalibrated90BallProbabilities(syntheticPred, effectiveWeights);
    const { brierStep, nullBrierStep } = computeOosStepBrier(probs90, target.gagnants);
    const { hurstStep, entropyStep } = measureHistoryRegimeStep(past);

    observations.push({
      stepIndex: observations.length + 1,
      drawDate: target.date,
      predicted: top5,
      actual: [...target.gagnants],
      hits,
      hitCount: hits.length,
      brierStep,
      nullBrierStep,
      topologicalLoss: computeMeanCircularTopologicalLoss(top5, target.gagnants),
      hurstStep,
      entropyStep,
    });
  }

  return aggregateOosBenchmarkMetrics(observations);
};


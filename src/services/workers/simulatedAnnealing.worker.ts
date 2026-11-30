import { LCG } from '../../utils/mathUtils';
import { unpackHistory, computeAdaptiveCoeffs } from './zeroCopy';
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from '../../shared/prediction.types';
import { drawHasMachineNumbers } from '../../config/networks';
import {
  buildMultiChannelTensorsFromHistory,
  evaluateWalkForwardTensorFitness,
  normalizeSimplexWeights,
  randomGaussian,
  type OptimizerWeightMap,
} from './sharedOptimizerCore';

export {};

type AlgoWeights = OptimizerWeightMap;

const ctx = self as unknown as Worker;

const perturbWeights = (
  prng: LCG,
  w: AlgoWeights,
  temperatureRatio: number,
  stepSize: number,
  entropy: number,
  forcedZeroKeys: ReadonlySet<string>
): AlgoWeights => {
  const perturbed: AlgoWeights = { ...w };
  const keys = Object.keys(perturbed);

  for (const k of keys) {
    if (forcedZeroKeys.has(k)) {
      perturbed[k] = 0;
      continue;
    }
    const noise = randomGaussian(prng, 0, stepSize * temperatureRatio);
    const currentVal = perturbed[k] || 0;
    perturbed[k] = Math.max(0, currentVal + noise);
  }

  return normalizeSimplexWeights(perturbed, entropy, forcedZeroKeys);
};

ctx.onmessage = (e) => {
  if (e.data.type === 'start') {
    const {
      drawName,
      baseWeights,
      config,
      history,
      historyBuffer,
      drawCount,
      winningCount,
      totalCols,
      regimeMetrics,
      timeSignature,
    } = e.data.payload;

    const hist = historyBuffer
      ? unpackHistory(historyBuffer, drawCount, winningCount, totalCols)
      : unpackHistory(history);
    const hasMachine = drawName
      ? drawHasMachineNumbers(drawName, hist)
      : hist.some((d) => Array.isArray(d.machine) && d.machine.length > 0);
    const forcedZeroKeys = new Set<string>(RETIRED_ALGO_WEIGHT_KEYS);
    if (!hasMachine) {
      forcedZeroKeys.add(AlgoKey.MACHINE_TRANSFER);
    }

    const Hurst = Math.max(0.05, Math.min(0.95, regimeMetrics?.hurst ?? config.regimeMetrics?.hurst ?? 0.5));
    const Entropy = Math.max(0.05, Math.min(0.95, regimeMetrics?.entropy ?? config.regimeMetrics?.entropy ?? 0.5));

    const prng = new LCG(`sa_${timeSignature || drawName}_${config.maxIterations || 150}`);
    const activeKeyCount = Math.max(1, Object.keys(baseWeights).filter((k) => !forcedZeroKeys.has(k)).length);
    const MAX_ITERATIONS = config.maxIterations || Math.max(50, Math.ceil(activeKeyCount * Math.sqrt(hist.length) * 0.8));
    const historyDepth = config.historyDepth || Math.max(20, Math.floor(hist.length * 0.5));

    const tensors = buildMultiChannelTensorsFromHistory(hist, historyDepth, hasMachine);
    const coeffs = computeAdaptiveCoeffs(tensors);
    const evaluateWeights = (w: AlgoWeights): number =>
      evaluateWalkForwardTensorFitness(w, tensors, coeffs, Hurst, Entropy);

    const baseNormalized = normalizeSimplexWeights(baseWeights, Entropy, forcedZeroKeys);
    const baseScore = evaluateWeights(baseNormalized);
    let currentWeights = { ...baseNormalized };
    let currentScore = baseScore;
    let bestWeights = { ...currentWeights };
    let bestScore = currentScore;

    const probeScores: number[] = [];
    const stepSize = 1.0 / activeKeyCount;
    for (let i = 0; i < 20; i++) {
      const probe = perturbWeights(prng, currentWeights, 1.0, stepSize, Entropy, forcedZeroKeys);
      probeScores.push(evaluateWeights(probe));
    }

    const meanProbe = probeScores.reduce((a, b) => a + b, 0) / Math.max(1, probeScores.length);
    const varianceProbe =
      probeScores.reduce((a, b) => a + Math.pow(b - meanProbe, 2), 0) / Math.max(1, probeScores.length);
    const stdDevProbe = Math.sqrt(varianceProbe) || 1.0;

    const T_max = stdDevProbe * (1.0 + Entropy);
    const T_min = 1e-4 * T_max;
    const adaptiveIterations = MAX_ITERATIONS * (1.0 / (2.0 * Hurst));
    const alpha = Math.pow(T_min / T_max, 1.0 / Math.max(1, adaptiveIterations));
    let T = T_max;

    let acceptedCount = 0;
    let improvementCount = 0;

    for (let iter = 0; iter < MAX_ITERATIONS; iter++) {
      const tempRatio = T / T_max;
      const candidate = perturbWeights(prng, currentWeights, tempRatio, stepSize, Entropy, forcedZeroKeys);
      const candidateScore = evaluateWeights(candidate);
      const deltaE = -(candidateScore - currentScore);

      if (deltaE < 0) {
        currentWeights = candidate;
        currentScore = candidateScore;
        acceptedCount++;
        if (candidateScore > bestScore) {
          bestWeights = { ...candidate };
          bestScore = candidateScore;
          improvementCount++;
        }
      } else {
        const P = Math.exp(-deltaE / Math.max(1e-12, T));
        if (prng.next() < P) {
          currentWeights = candidate;
          currentScore = candidateScore;
          acceptedCount++;
        }
      }

      T *= alpha;

      ctx.postMessage({
        type: 'progress',
        data: {
          iteration: iter + 1,
          totalIterations: MAX_ITERATIONS,
          progress: Math.round(((iter + 1) / MAX_ITERATIONS) * 100),
          bestScore,
          currentScore,
          temperature: T,
          acceptedCount,
          improvementCount,
        },
      });
    }

    ctx.postMessage({
      type: 'result',
      data: {
        bestWeights,
        bestScore,
        improvement: bestScore - baseScore,
        iterations: MAX_ITERATIONS,
      },
    });
  }
};

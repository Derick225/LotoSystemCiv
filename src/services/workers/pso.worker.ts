import { AlgoWeights, AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from '../../shared/prediction.types';
import { LCG } from '../../utils/mathUtils';
import { computeAdaptiveCoeffs } from './zeroCopy';
import {
  evaluateWalkForwardTensorFitness,
  normalizeSimplexWeights,
  type TensorContext,
} from './sharedOptimizerCore';

export {};

interface WorkerConfig {
  populationSize: number;
  maxGenerations: number;
  mutationRate: number;
  hurst: number;
  entropy: number;
}

const ctx = self as unknown as Worker;

ctx.onmessage = (e) => {
  const { type, payload } = e.data;
  if (type === 'start') {
    const { tensors, baseWeights, config, timeSignature } = payload as {
      tensors: TensorContext[];
      baseWeights: AlgoWeights;
      config: WorkerConfig;
      timeSignature: string;
    };

    const coeffs = computeAdaptiveCoeffs(tensors);
    const prng = new LCG(`pso_${timeSignature}_${config.populationSize}`);
    const forcedZeroKeys = new Set<string>(RETIRED_ALGO_WEIGHT_KEYS);
    const keys = (Object.keys(baseWeights) as AlgoKey[]).filter((k) => !forcedZeroKeys.has(k));
    const M = Math.max(1, keys.length);

    const Hurst = Math.max(0.05, Math.min(0.95, config.hurst));
    const Entropy = Math.max(0.05, Math.min(0.95, config.entropy));
    const w_base = Math.tanh(Hurst);

    const evaluateWeights = (w: AlgoWeights): number =>
      evaluateWalkForwardTensorFitness(w, tensors, coeffs, Hurst, Entropy);

    interface Particle {
      position: AlgoWeights;
      velocity: Record<AlgoKey, number>;
      bestPosition: AlgoWeights;
      bestFitness: number;
      fitness: number;
    }

    const particles: Particle[] = [];
    let globalBestPosition = normalizeSimplexWeights(baseWeights, Entropy, forcedZeroKeys);
    let globalBestFitness = evaluateWeights(globalBestPosition);

    for (let i = 0; i < config.populationSize; i++) {
      let pos = i === 0 ? { ...globalBestPosition } : { ...baseWeights };

      if (i > 0) {
        const uniformWeight = 1.0 / M;
        keys.forEach((k) => {
          const noise = (prng.next() - 0.5) * uniformWeight * 2 * Entropy;
          pos[k] = Math.max(
            uniformWeight * Math.exp(-Entropy),
            Math.min(uniformWeight * Math.exp(Entropy), (pos[k] || 0) + noise)
          );
        });
        pos = normalizeSimplexWeights(pos, Entropy, forcedZeroKeys);
      }

      const vel: Record<AlgoKey, number> = {} as any;
      keys.forEach((k) => {
        vel[k] = (prng.next() - 0.5) * (1.0 / M) * 0.1 * (1.0 - Hurst);
      });

      const fit = evaluateWeights(pos);
      particles.push({ position: pos, velocity: vel, bestPosition: { ...pos }, bestFitness: fit, fitness: fit });

      if (fit > globalBestFitness) {
        globalBestFitness = fit;
        globalBestPosition = { ...pos };
      }
    }

    let staleCount = 0;
    const earlyStopThreshold = Math.ceil(Math.sqrt(config.maxGenerations));
    const fitnessHistory: number[] = [];

    for (let gen = 0; gen < config.maxGenerations; gen++) {
      const ratioProgress = gen / config.maxGenerations;
      const omega = w_base * Math.exp(-Entropy * ratioProgress);
      const c1 = 2.0 * (1.0 - Hurst) * (1.0 + Math.tanh(Entropy));
      const c2 = 2.0 * Hurst * (2.0 - Math.tanh(Entropy));

      let generationBestFitness = -Infinity;

      for (let pIdx = 0; pIdx < particles.length; pIdx++) {
        const p = particles[pIdx];
        const newPos = { ...p.position };
        const newVel = { ...p.velocity };

        keys.forEach((k) => {
          const r1 = prng.next();
          const r2 = prng.next();
          const cognitiveTerm = c1 * r1 * ((p.bestPosition[k] || 0) - (p.position[k] || 0));
          const socialTerm = c2 * r2 * ((globalBestPosition[k] || 0) - (p.position[k] || 0));

          newVel[k] = omega * (p.velocity[k] || 0) + cognitiveTerm + socialTerm;
          const maxV = (1.0 / M) * (1.0 + Entropy);
          newVel[k] = Math.max(-maxV, Math.min(maxV, newVel[k]));
          newPos[k] = (p.position[k] || 0) + newVel[k];
        });

        p.position = normalizeSimplexWeights(newPos, Entropy, forcedZeroKeys);
        p.velocity = newVel;

        const fit = evaluateWeights(p.position);
        p.fitness = fit;

        if (fit > generationBestFitness) generationBestFitness = fit;

        if (fit > p.bestFitness) {
          p.bestFitness = fit;
          p.bestPosition = { ...p.position };
        }

        if (fit > globalBestFitness) {
          globalBestFitness = fit;
          globalBestPosition = { ...p.position };
          staleCount = 0;
        }
      }

      fitnessHistory.push(globalBestFitness);
      const windowSize = Math.min(10, fitnessHistory.length);
      const recentFitness = fitnessHistory.slice(-windowSize);
      const recentMean = recentFitness.reduce((a, b) => a + b, 0) / windowSize;
      const recentVar = recentFitness.reduce((a, b) => a + Math.pow(b - recentMean, 2), 0) / windowSize;

      if (recentVar < 1e-6 || staleCount > earlyStopThreshold) {
        break;
      }

      if (generationBestFitness <= globalBestFitness) {
        staleCount++;
      }

      if (gen % 5 === 0) {
        ctx.postMessage({
          type: 'progress',
          data: { gen: gen + 1, bestFitness: globalBestFitness, bestGenome: globalBestPosition, diversity: recentVar },
        });
      }
    }

    ctx.postMessage({ type: 'result', data: { bestWeights: globalBestPosition, fitness: globalBestFitness } });
  }
};

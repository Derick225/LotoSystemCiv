import { AlgoKey, AlgoWeights, RETIRED_ALGO_WEIGHT_KEYS } from '../../shared/prediction.types';
import { LCG } from '../../utils/mathUtils';
import { computeAdaptiveCoeffs } from './zeroCopy';
import {
  DOMAIN_SIZE,
  evaluateWalkForwardTensorFitness,
  normalizeSimplexWeights,
  type TensorContext,
} from './sharedOptimizerCore';

export interface TensorWorkerConfig {
  populationSize: number;
  maxGenerations: number;
  mutationRate: number;
  hurst: number;
  entropy: number;
}

export interface TensorEvolutionProgress {
  gen: number;
  bestFitness: number;
  bestGenome: AlgoWeights;
}

export interface TensorEvolutionResult {
  bestWeights: AlgoWeights;
  fitness: number;
  generationsRun: number;
}

const clamp = (value: number, lo: number, hi: number): number =>
  Math.max(lo, Math.min(hi, value));

const FORCED_ZERO_KEYS = new Set<string>(RETIRED_ALGO_WEIGHT_KEYS);

const arithmeticCrossover = (
  prng: LCG,
  p1: AlgoWeights,
  p2: AlgoWeights,
  activeKeys: AlgoKey[],
  entropy: number
): AlgoWeights => {
  const child = { ...p1 } as AlgoWeights;
  for (const k of activeKeys) {
    const alpha = prng.next();
    child[k] = (p1[k] || 0) * alpha + (p2[k] || 0) * (1.0 - alpha);
  }
  return normalizeSimplexWeights(child, entropy, FORCED_ZERO_KEYS);
};

const mutateWeights = (
  prng: LCG,
  w: AlgoWeights,
  activeKeys: AlgoKey[],
  mutationRate: number,
  entropy: number
): AlgoWeights => {
  const mutant = { ...w } as AlgoWeights;
  const numKeys = Math.max(1, activeKeys.length);
  const uniformWeight = 1.0 / numKeys;
  const safeEntropy = clamp(Number.isFinite(entropy) ? entropy : 0.5, 0.05, 0.95);
  const safeRate = clamp(Number.isFinite(mutationRate) ? mutationRate : 1.0 / numKeys, 0.0, 1.0);
  const lowBound = uniformWeight * Math.exp(-safeEntropy);
  const highBound = uniformWeight * Math.exp(safeEntropy);

  for (const k of activeKeys) {
    if (prng.next() < safeRate) {
      const noise = (prng.next() - 0.5) * uniformWeight * Math.exp(safeEntropy);
      mutant[k] = clamp((mutant[k] || 0) + noise, lowBound, highBound);
    }
  }
  return normalizeSimplexWeights(mutant, safeEntropy, FORCED_ZERO_KEYS);
};

/**
 * Exécute l'optimisation évolutionnaire déterministe des poids de tenseurs
 * sur le simplexe canonique en réutilisant l'évaluateur Walk-Forward partagé.
 */
export const runTensorEvolution = (params: {
  tensors: TensorContext[];
  baseWeights: AlgoWeights;
  config: TensorWorkerConfig;
  timeSignature: string;
  onProgress?: (progress: TensorEvolutionProgress) => void;
}): TensorEvolutionResult => {
  const { tensors, baseWeights, config, timeSignature, onProgress } = params;
  const popSize = Math.max(1, Math.floor(Number(config.populationSize) || 1));
  const maxGen = Math.max(1, Math.floor(Number(config.maxGenerations) || 1));
  const hurst = clamp(Number.isFinite(config.hurst) ? config.hurst : 0.5, 0.05, 0.95);
  const entropy = clamp(Number.isFinite(config.entropy) ? config.entropy : 0.5, 0.05, 0.95);
  const mutationRate = clamp(
    Number.isFinite(config.mutationRate) ? config.mutationRate : 1.0 / Math.max(1, Object.keys(baseWeights).length),
    0.0,
    1.0
  );

  const coeffs = computeAdaptiveCoeffs(tensors);
  const prng = new LCG(`tensor_${timeSignature}_${popSize}`);
  const activeKeys = (Object.keys(baseWeights) as AlgoKey[]).filter(
    (k) => !FORCED_ZERO_KEYS.has(k)
  );

  const evaluate = (w: AlgoWeights): number =>
    evaluateWalkForwardTensorFitness(w, tensors, coeffs, hurst, entropy);

  const canonicalBase = normalizeSimplexWeights(baseWeights, entropy, FORCED_ZERO_KEYS);
  if (popSize === 1 || activeKeys.length === 0) {
    const fitness = evaluate(canonicalBase);
    onProgress?.({ gen: 1, bestFitness: fitness, bestGenome: canonicalBase });
    return { bestWeights: canonicalBase, fitness, generationsRun: 1 };
  }

  let population: { weights: AlgoWeights; fitness: number }[] = [];
  for (let i = 0; i < popSize; i++) {
    const w =
      i === 0
        ? canonicalBase
        : mutateWeights(prng, canonicalBase, activeKeys, mutationRate, entropy);
    population.push({ weights: w, fitness: evaluate(w) });
  }
  population.sort((a, b) => (b.fitness !== a.fitness ? b.fitness - a.fitness : 0));

  let bestFitness = population[0].fitness;
  let staleCount = 0;
  let generationsRun = 0;

  // Borne d'arrêt anticipé dérivée continûment du nombre de générations et de l'entropie
  const earlyStopThreshold = Math.max(
    2,
    Math.ceil(Math.sqrt(maxGen) * (1.0 + entropy))
  );
  // Ratio d'élitisme continu C^∞ borné à [1, popSize]
  const rawElite = Math.floor(popSize * (1.0 - entropy) * (1.0 / Math.E));
  const eliteCount = clamp(rawElite, 1, Math.max(1, Math.floor(popSize / 2)));
  const poolLimit = Math.max(1, Math.floor(popSize / 2));
  const tournamentSize = Math.max(
    2,
    Math.round(2.0 + Math.sqrt(DOMAIN_SIZE / 18.0) * (1.0 - entropy))
  );

  for (let gen = 0; gen < maxGen; gen++) {
    generationsRun = gen + 1;
    const nextGen: { weights: AlgoWeights; fitness: number }[] = [];

    for (let i = 0; i < eliteCount; i++) {
      nextGen.push({
        weights: { ...population[i].weights },
        fitness: population[i].fitness,
      });
    }

    const selectParent = (): AlgoWeights => {
      let bestIdx = 0;
      let bestFit = -Infinity;
      for (let t = 0; t < tournamentSize; t++) {
        const idx = Math.min(poolLimit - 1, Math.floor(prng.next() * poolLimit));
        if (population[idx].fitness > bestFit) {
          bestFit = population[idx].fitness;
          bestIdx = idx;
        }
      }
      return population[bestIdx].weights;
    };

    while (nextGen.length < popSize) {
      const p1 = selectParent();
      const p2 = selectParent();
      const child = arithmeticCrossover(prng, p1, p2, activeKeys, entropy);
      const mutant = mutateWeights(prng, child, activeKeys, mutationRate, entropy);
      nextGen.push({ weights: mutant, fitness: evaluate(mutant) });
    }

    population = nextGen;
    population.sort((a, b) => (b.fitness !== a.fitness ? b.fitness - a.fitness : 0));

    if (population[0].fitness > bestFitness) {
      bestFitness = population[0].fitness;
      staleCount = 0;
    } else {
      staleCount++;
    }

    onProgress?.({
      gen: generationsRun,
      bestFitness: population[0].fitness,
      bestGenome: population[0].weights,
    });

    if (staleCount > earlyStopThreshold) break;
  }

  return {
    bestWeights: population[0].weights,
    fitness: population[0].fitness,
    generationsRun,
  };
};

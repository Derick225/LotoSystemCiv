import { LCG } from '../../utils/mathUtils';
import { unpackHistory, computeAdaptiveCoeffs } from './zeroCopy';
import { drawHasMachineNumbers } from '../../config/networks';
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from '../../shared/prediction.types';
import {
  buildMultiChannelTensorsFromHistory,
  evaluateWalkForwardTensorFitness,
  normalizeSimplexWeights,
  randomGaussian,
  type OptimizerWeightMap,
} from './sharedOptimizerCore';

export {};

type AlgoWeights = OptimizerWeightMap;
interface AdaptiveRules { criticalZoneMin: number; criticalZoneMax: number; }
interface Individual { weights: AlgoWeights; fitness: number; hasScore?: boolean; }

const ctx = self as unknown as Worker;

const euclideanDistance = (w1: AlgoWeights, w2: AlgoWeights): number => {
  const keys = Array.from(new Set([...Object.keys(w1), ...Object.keys(w2)]));
  let sumSq = 0;
  for (const k of keys) {
    const d = (w1[k] || 0) - (w2[k] || 0);
    sumSq += d * d;
  }
  return Math.sqrt(sumSq);
};

const calculateDiversity = (population: Individual[]): number => {
  if (population.length < 2) return 0;
  const best = population[0].weights;
  let totalDist = 0;
  for (let i = 1; i < population.length; i++) {
    totalDist += euclideanDistance(best, population[i].weights);
  }
  return totalDist / (population.length - 1);
};

const arithmeticCrossover = (
  prng: LCG,
  p1: AlgoWeights,
  p2: AlgoWeights,
  entropy: number,
  forcedZeroKeys: ReadonlySet<string>
): AlgoWeights => {
  const child: AlgoWeights = {};
  const keys = Array.from(new Set([...Object.keys(p1), ...Object.keys(p2)]));
  for (const k of keys) {
    if (forcedZeroKeys.has(k)) {
      child[k] = 0;
      continue;
    }
    const alpha = prng.next();
    child[k] = (p1[k] || 0) * alpha + (p2[k] || 0) * (1 - alpha);
  }
  return normalizeSimplexWeights(child, entropy, forcedZeroKeys);
};

const mutateGaussian = (
  prng: LCG,
  w: AlgoWeights,
  sigma: number,
  rate: number,
  entropy: number,
  forcedZeroKeys: ReadonlySet<string>
): AlgoWeights => {
  const mutant: AlgoWeights = { ...w };
  const keys = Object.keys(mutant);
  const activeCount = Math.max(1, keys.filter((k) => !forcedZeroKeys.has(k)).length);
  const uniformWeight = 1.0 / activeCount;

  for (const k of keys) {
    if (forcedZeroKeys.has(k)) {
      mutant[k] = 0;
      continue;
    }
    if (prng.next() < rate) {
      const noise = randomGaussian(prng, 0, sigma);
      const currentVal = mutant[k] || 0;
      mutant[k] = Math.max(uniformWeight * Math.exp(-entropy), currentVal + noise);
    }
  }
  return normalizeSimplexWeights(mutant, entropy, forcedZeroKeys);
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

    const Hurst = Math.max(0.05, Math.min(0.95, config.regimeMetrics?.hurst ?? 0.5));
    const Entropy = Math.max(0.05, Math.min(0.95, config.regimeMetrics?.entropy ?? 0.5));

    const sanitizedBaseWeights = normalizeSimplexWeights(baseWeights, Entropy, forcedZeroKeys);

    // Extraction unique des tenseurs causaux 25 canaux + coefficients adaptatifs empiriques
    const tensors = buildMultiChannelTensorsFromHistory(hist, config.historyDepth || 40, hasMachine);
    const coeffs = computeAdaptiveCoeffs(tensors);

    const evaluateWeights = (weights: AlgoWeights): number =>
      evaluateWalkForwardTensorFitness(weights, tensors, coeffs, Hurst, Entropy);

    const prng = new LCG(`genetic_${timeSignature || drawName}_${config.populationSize || 40}`);
    const POPSIZE = config.populationSize || 40;
    const MAX_GENERATIONS = config.maxGenerations || 40;
    const INITIAL_MUTATION_RATE = config.mutationRate || 0.2;
    const ELITISM_COUNT = config.eliteSize || Math.max(2, Math.floor(POPSIZE * 0.10));
    const EARLY_STOP_PATIENCE = config.earlyStopGenerations || Math.max(3, Math.floor(MAX_GENERATIONS * 0.15));

    const targetDiversity = 0.01 + Entropy * 0.10;

    let population: Individual[] = Array.from({ length: POPSIZE }, (_, i) => ({
      weights:
        i === 0
          ? sanitizedBaseWeights
          : mutateGaussian(prng, sanitizedBaseWeights, Entropy, Entropy + 0.1, Entropy, forcedZeroKeys),
      fitness: 0,
      hasScore: false,
    }));

    let stagnationCount = 0;
    let lastBestFitness = -Infinity;

    for (let gen = 0; gen < MAX_GENERATIONS; gen++) {
      for (const ind of population) {
        if (!ind.hasScore) {
          ind.fitness = evaluateWeights(ind.weights);
          ind.hasScore = true;
        }
      }

      population.sort((a, b) => b.fitness - a.fitness);

      const currentBest = population[0];
      const currentAvg = population.reduce((a, b) => a + b.fitness, 0) / POPSIZE;
      const diversity = calculateDiversity(population);

      if (currentBest.fitness > lastBestFitness + 1e-9) {
        lastBestFitness = currentBest.fitness;
        stagnationCount = 0;
      } else {
        stagnationCount++;
      }

      ctx.postMessage({
        type: 'progress',
        data: {
          gen: gen + 1,
          bestFitness: currentBest.fitness,
          avgFitness: currentAvg,
          diversity,
          stagnation: stagnationCount,
          bestGenome: currentBest.weights,
        },
      });

      if (stagnationCount >= EARLY_STOP_PATIENCE) break;

      const coolingSchedule = 1.0 - Math.pow(gen / MAX_GENERATIONS, 1.0 / (1.0 + Entropy));
      const baseSigma = Entropy * coolingSchedule;
      const transitionGain = 10.0 + (1.0 - Hurst) * 40.0;
      const diversityFactor = 1.0 / (1.0 + Math.exp(transitionGain * (diversity - targetDiversity)));
      const maxSigma = Math.max(0.6, Entropy + 0.3);
      const maxMutation = Math.min(0.9, INITIAL_MUTATION_RATE + 0.4);

      const currentSigma = baseSigma + (maxSigma - baseSigma) * diversityFactor;
      const currentMutationRate =
        INITIAL_MUTATION_RATE + (maxMutation - INITIAL_MUTATION_RATE) * diversityFactor;

      const nextGen: Individual[] = [];
      for (let i = 0; i < ELITISM_COUNT; i++) {
        nextGen.push({ ...population[i] });
      }

      while (nextGen.length < POPSIZE) {
        const tournamentSize = Math.max(2, Math.floor(2.0 + 3.0 * (1.0 - Entropy)));
        const selectParent = () => {
          let best = population[Math.floor(prng.next() * POPSIZE)];
          for (let k = 1; k < tournamentSize; k++) {
            const contender = population[Math.floor(prng.next() * POPSIZE)];
            if (contender.fitness > best.fitness) best = contender;
          }
          return best;
        };

        const p1 = selectParent();
        const p2 = selectParent();
        let childWeights = arithmeticCrossover(prng, p1.weights, p2.weights, Entropy, forcedZeroKeys);
        childWeights = mutateGaussian(
          prng,
          childWeights,
          currentSigma,
          currentMutationRate,
          Entropy,
          forcedZeroKeys
        );
        nextGen.push({ weights: childWeights, fitness: 0, hasScore: false });
      }
      population = nextGen;
    }

    ctx.postMessage({
      type: 'result',
      data: { bestChromosome: { weights: population[0].weights, fitness: population[0].fitness } },
    });
  }
};


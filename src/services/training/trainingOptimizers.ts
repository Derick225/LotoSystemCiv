import { AlgoWeights } from "../../types";
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from "../../shared/prediction.types";
import { evaluateGenomeFitness } from "./trainingEvaluation";
import { normalizeWeights } from "../prediction/weightsManager";
import { runContinuousGradientOptimizer } from "./trainingContinuousGradient";
import {
  normalizeSimplexWeights,
  solveGaussianLinearSystem,
} from "../workers/sharedOptimizerCore";

export { runContinuousGradientOptimizer };

const getMaskedKeys = (
  currentWeights: AlgoWeights,
  algoKeys: AlgoKey[]
): Set<string> => {
  const masked = new Set<string>(RETIRED_ALGO_WEIGHT_KEYS);
  if (currentWeights[AlgoKey.MACHINE_TRANSFER] === 0) {
    masked.add(AlgoKey.MACHINE_TRANSFER);
  }
  for (const k of algoKeys) {
    if (RETIRED_ALGO_WEIGHT_KEYS.has(k)) {
      masked.add(k);
    }
  }
  return masked;
};

const getActiveAlgoKeys = (
  algoKeys: AlgoKey[],
  maskedKeys: ReadonlySet<string>
): AlgoKey[] => {
  const active = algoKeys.filter((k) => !maskedKeys.has(k));
  return active.length > 0 ? active : algoKeys.filter((k) => !RETIRED_ALGO_WEIGHT_KEYS.has(k));
};

const projectWeightsToSimplex = (
  raw: Record<string, number>,
  maskedKeys: ReadonlySet<string>,
  entropy: number
): AlgoWeights => {
  const withAllKeys: Record<string, number> = { ...raw };
  for (const mk of maskedKeys) {
    withAllKeys[mk] = 0;
  }
  const simplex = normalizeSimplexWeights(withAllKeys, entropy, maskedKeys);
  return normalizeWeights(simplex as AlgoWeights);
};

const sampleSimplexWeights = (
  algoKeys: AlgoKey[],
  maskedKeys: ReadonlySet<string>,
  rand: () => number,
  entropy: number
): AlgoWeights => {
  const w: Record<string, number> = {};
  for (const k of algoKeys) {
    w[k] = maskedKeys.has(k) ? 0 : Math.max(1e-6, rand());
  }
  return projectWeightsToSimplex(w, maskedKeys, entropy);
};

const computeSimplexDiversity = (weights: AlgoWeights): number => {
  const sumSq = Object.values(weights).reduce(
    (sum, w) => sum + (Number.isFinite(w) ? w * w : 0),
    0
  );
  return Math.max(0, 1.0 - sumSq);
};

/**
 * Algorithme Évolutif de Convergence Darwinienne Adaptatif.
 * Paramètres dérivés continûment de la persistance (Hurst) et du chaos (Entropie).
 */
export const runGeneticOptimizer = async (
  currentWeights: AlgoWeights,
  breakdownsByDraw: Record<number, Record<number, Partial<Record<AlgoKey, number>>>>,
  actualWinnersByDraw: Record<number, number[]>,
  hurstExponent: number,
  entropy: number,
  algoKeys: AlgoKey[],
  generations: number,
  rand: () => number,
  onTelemetry?: (data: any) => void,
  abortSignal?: AbortSignal
): Promise<AlgoWeights> => {
  const maskedKeys = getMaskedKeys(currentWeights, algoKeys);
  const activeKeys = getActiveAlgoKeys(algoKeys, maskedKeys);
  const popSize = Math.round(20 + 20 * entropy);

  // Taux et amplitude de mutation continûment adaptés (AGENTS.md)
  const mutationRate = 0.1 * (1.0 + entropy);
  const mutationAmplitude = 0.05 * (1.5 - hurstExponent);
  const elitistsCount = Math.max(2, Math.round(popSize * 0.2 * hurstExponent));

  let population: AlgoWeights[] = [
    projectWeightsToSimplex(currentWeights as Record<string, number>, maskedKeys, entropy),
    ...Array.from({ length: popSize - 1 }, () =>
      sampleSimplexWeights(algoKeys, maskedKeys, rand, entropy)
    ),
  ];

  let bestGenome = { ...population[0] };

  for (let gen = 1; gen <= generations; gen++) {
    if (abortSignal?.aborted) {
      throw new DOMException("Optimisation interrompue par l'utilisateur.", "AbortError");
    }
    const evaluated = population
      .map((genome) => ({
        genome,
        eval: evaluateGenomeFitness(
          genome,
          breakdownsByDraw,
          actualWinnersByDraw,
          hurstExponent,
          activeKeys
        ),
      }))
      .sort((a, b) => b.eval.fitness - a.eval.fitness);

    const bestOfGen = evaluated[0];
    bestGenome = bestOfGen.genome;

    if (onTelemetry) {
      onTelemetry({
        gen,
        bestFitness: parseFloat(bestOfGen.eval.fitness.toFixed(3)),
        avgFitness: parseFloat(
          (
            evaluated.reduce((acc, x) => acc + x.eval.fitness, 0) / popSize
          ).toFixed(3)
        ),
        diversity: computeSimplexDiversity(bestGenome),
        bestGenome,
        source: "genetic",
      });
    }

    const survivors = evaluated.slice(0, elitistsCount).map((x) => x.genome);
    const nextPop: AlgoWeights[] = [...survivors];

    while (nextPop.length < popSize) {
      const idx1 = Math.floor(rand() * survivors.length) % survivors.length;
      const idx2 = Math.floor(rand() * survivors.length) % survivors.length;
      const parent1 = survivors[idx1] || bestGenome;
      const parent2 = survivors[idx2] || bestGenome;

      const child: Record<string, number> = {};
      const beta = rand();
      for (const k of algoKeys) {
        if (maskedKeys.has(k)) {
          child[k] = 0;
          continue;
        }
        let val = (parent1[k] || 0) * beta + (parent2[k] || 0) * (1.0 - beta);
        if (rand() < mutationRate) {
          val += (rand() - 0.5) * mutationAmplitude;
        }
        child[k] = Math.max(0, val);
      }

      nextPop.push(projectWeightsToSimplex(child, maskedKeys, entropy));
    }
    population = nextPop;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  return projectWeightsToSimplex(bestGenome as Record<string, number>, maskedKeys, entropy);
};

/**
 * Particle Swarm Optimization Adaptatif (Swarm Cybernétique de Simplexe).
 * Paramètres dérivés continûment de la persistance (Hurst) et du chaos (Entropie).
 */
export const runPSOOptimizer = async (
  currentWeights: AlgoWeights,
  breakdownsByDraw: Record<number, Record<number, Partial<Record<AlgoKey, number>>>>,
  actualWinnersByDraw: Record<number, number[]>,
  hurstExponent: number,
  entropy: number,
  algoKeys: AlgoKey[],
  generations: number,
  rand: () => number,
  onTelemetry?: (data: any) => void,
  abortSignal?: AbortSignal
): Promise<AlgoWeights> => {
  const maskedKeys = getMaskedKeys(currentWeights, algoKeys);
  const activeKeys = getActiveAlgoKeys(algoKeys, maskedKeys);
  const swarmSize = Math.round(20 + 20 * entropy);
  const M = Math.max(1, activeKeys.length);

  const particles = Array.from({ length: swarmSize }, () => {
    const pos = sampleSimplexWeights(algoKeys, maskedKeys, rand, entropy);
    const vel: Record<string, number> = {};
    for (const k of algoKeys) {
      vel[k] = maskedKeys.has(k)
        ? 0
        : (rand() - 0.5) * (1.0 / M) * 0.1 * (1.0 - hurstExponent);
    }
    return {
      position: pos,
      velocity: vel,
      bestPosition: pos,
      bestFitness: -Infinity,
    };
  });

  let gBestPosition = projectWeightsToSimplex(
    currentWeights as Record<string, number>,
    maskedKeys,
    entropy
  );
  let gBestFitness = -Infinity;

  const w_base = Math.tanh(hurstExponent);

  for (let gen = 1; gen <= generations; gen++) {
    if (abortSignal?.aborted) {
      throw new DOMException("Optimisation interrompue par l'utilisateur.", "AbortError");
    }
    const ratioProgress = gen / Math.max(1, generations);
    let fitnessSum = 0;

    for (let i = 0; i < swarmSize; i++) {
      const p = particles[i];
      const evalResult = evaluateGenomeFitness(
        p.position,
        breakdownsByDraw,
        actualWinnersByDraw,
        hurstExponent,
        activeKeys
      );
      fitnessSum += evalResult.fitness;

      if (evalResult.fitness > p.bestFitness) {
        p.bestFitness = evalResult.fitness;
        p.bestPosition = { ...p.position };
      }

      if (evalResult.fitness > gBestFitness) {
        gBestFitness = evalResult.fitness;
        gBestPosition = { ...p.position };
      }
    }

    const omega = w_base * Math.exp(-entropy * ratioProgress);
    const c1 = 2.0 * (1.0 - hurstExponent) * (1.0 + Math.tanh(entropy));
    const c2 = 2.0 * hurstExponent * (2.0 - Math.tanh(entropy));
    const maxV = (1.0 / M) * (1.0 + entropy);

    for (let i = 0; i < swarmSize; i++) {
      const p = particles[i];
      const nextPos: Record<string, number> = {};
      for (const k of algoKeys) {
        if (maskedKeys.has(k)) {
          p.velocity[k] = 0;
          nextPos[k] = 0;
          continue;
        }
        const r1 = rand();
        const r2 = rand();
        p.velocity[k] =
          omega * p.velocity[k] +
          c1 * r1 * ((p.bestPosition[k] || 0) - (p.position[k] || 0)) +
          c2 * r2 * ((gBestPosition[k] || 0) - (p.position[k] || 0));
        p.velocity[k] = Math.max(-maxV, Math.min(maxV, p.velocity[k]));
        nextPos[k] = Math.max(0, (p.position[k] || 0) + p.velocity[k]);
      }
      p.position = projectWeightsToSimplex(nextPos, maskedKeys, entropy);
    }

    if (onTelemetry) {
      onTelemetry({
        gen,
        bestFitness: parseFloat(gBestFitness.toFixed(3)),
        avgFitness: parseFloat((fitnessSum / swarmSize).toFixed(3)),
        diversity: computeSimplexDiversity(gBestPosition),
        bestGenome: gBestPosition,
        source: "pso",
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  return projectWeightsToSimplex(gBestPosition as Record<string, number>, maskedKeys, entropy);
};

/**
 * Optimiseur Bayésien par Surrogate Model RBF et Fonction d'Acquisition UCB.
 * Construit un émulateur stochastique par Processus Gaussien (Kriging déterministe)
 * et sélectionne analytiquement les points à évaluer pour maximiser le gain.
 */
export const runBayesianOptimizer = async (
  currentWeights: AlgoWeights,
  breakdownsByDraw: Record<number, Record<number, Partial<Record<AlgoKey, number>>>>,
  actualWinnersByDraw: Record<number, number[]>,
  hurstExponent: number,
  entropy: number,
  algoKeys: AlgoKey[],
  generations: number,
  rand: () => number,
  onTelemetry?: (data: any) => void,
  abortSignal?: AbortSignal
): Promise<AlgoWeights> => {
  const maskedKeys = getMaskedKeys(currentWeights, algoKeys);
  const activeKeys = getActiveAlgoKeys(algoKeys, maskedKeys);
  const normCurrent = projectWeightsToSimplex(
    currentWeights as Record<string, number>,
    maskedKeys,
    entropy
  );
  const samples: { x: AlgoWeights; y: number }[] = [];

  const evalPoint = (w: AlgoWeights) => {
    const ev = evaluateGenomeFitness(
      w,
      breakdownsByDraw,
      actualWinnersByDraw,
      hurstExponent,
      activeKeys
    );
    return ev.fitness;
  };

  samples.push({ x: normCurrent, y: evalPoint(normCurrent) });

  const numInitialSamples = Math.max(5, Math.ceil(Math.sqrt(Math.max(1, activeKeys.length))));
  for (let sIdx = 1; sIdx <= numInitialSamples; sIdx++) {
    if (abortSignal?.aborted) {
      throw new DOMException("Optimisation interrompue par l'utilisateur.", "AbortError");
    }
    const perturbed: Record<string, number> = {};
    for (const k of algoKeys) {
      if (maskedKeys.has(k)) {
        perturbed[k] = 0;
        continue;
      }
      const noise = (rand() - 0.5) * 0.15 * (1.0 + entropy);
      perturbed[k] = Math.max(0, (normCurrent[k] || 0) + noise);
    }
    const normP = projectWeightsToSimplex(perturbed, maskedKeys, entropy);
    samples.push({ x: normP, y: evalPoint(normP) });
  }

  let bestGenome = { ...normCurrent };
  let bestFitness = samples[0].y;
  for (const s of samples) {
    if (s.y > bestFitness) {
      bestFitness = s.y;
      bestGenome = s.x;
    }
  }

  const gamma = 1.0;
  const lambda = 1e-4;
  const numCandidates = Math.max(40, activeKeys.length * 4);

  for (let iter = 1; iter <= generations; iter++) {
    if (abortSignal?.aborted) {
      throw new DOMException("Optimisation interrompue par l'utilisateur.", "AbortError");
    }
    const numSamples = samples.length;

    const Phi: number[][] = Array.from({ length: numSamples + 1 }, () =>
      new Array(numSamples + 1).fill(0)
    );
    const targetY = new Array(numSamples + 1).fill(0);

    for (let i = 0; i < numSamples; i++) {
      for (let j = 0; j < numSamples; j++) {
        let distSq = 0;
        for (const k of activeKeys) {
          const diff = (samples[i].x[k] || 0) - (samples[j].x[k] || 0);
          distSq += diff * diff;
        }
        Phi[i][j] = Math.exp(-gamma * distSq) + (i === j ? lambda : 0);
      }
      Phi[i][numSamples] = 1.0;
      Phi[numSamples][i] = 1.0;
      targetY[i] = samples[i].y;
    }
    Phi[numSamples][numSamples] = 0.0;
    targetY[numSamples] = 0.0;

    const coefs = solveGaussianLinearSystem(Phi, targetY);

    const getPrediction = (x: AlgoWeights): { mean: number; std: number } => {
      let mean = coefs[numSamples];
      const kVector = new Array(numSamples).fill(0);
      for (let i = 0; i < numSamples; i++) {
        let distSq = 0;
        for (const k of activeKeys) {
          const diff = (x[k] || 0) - (samples[i].x[k] || 0);
          distSq += diff * diff;
        }
        const phiVal = Math.exp(-gamma * distSq);
        kVector[i] = phiVal;
        mean += coefs[i] * phiVal;
      }

      const v = solveGaussianLinearSystem(Phi, [...kVector, 0]);
      let kTv = 0;
      for (let i = 0; i < numSamples; i++) {
        kTv += kVector[i] * v[i];
      }
      const variance = Math.max(1e-6, 1.0 - kTv);
      return { mean, std: Math.sqrt(variance) };
    };

    let bestUCB = -Infinity;
    let bestCandidate = { ...normCurrent };
    const betaAcquisition = 2.0 * Math.exp(-iter / Math.max(1, generations));

    for (let c = 0; c < numCandidates; c++) {
      const candidate: Record<string, number> = {};
      for (const k of algoKeys) {
        if (maskedKeys.has(k)) {
          candidate[k] = 0;
          continue;
        }
        const noise = (rand() - 0.5) * 0.3 * (1.5 - hurstExponent);
        candidate[k] = Math.max(0, (bestGenome[k] || 0) + noise);
      }
      const normC = projectWeightsToSimplex(candidate, maskedKeys, entropy);
      const pred = getPrediction(normC);
      const ucbVal = pred.mean + betaAcquisition * pred.std;

      if (ucbVal > bestUCB) {
        bestUCB = ucbVal;
        bestCandidate = normC;
      }
    }

    const realFitness = evalPoint(bestCandidate);
    samples.push({ x: bestCandidate, y: realFitness });

    if (realFitness > bestFitness) {
      bestFitness = realFitness;
      bestGenome = { ...bestCandidate };
    }

    if (onTelemetry) {
      onTelemetry({
        gen: iter,
        bestFitness: parseFloat(bestFitness.toFixed(3)),
        avgFitness: parseFloat(
          (samples.reduce((sum, s) => sum + s.y, 0) / samples.length).toFixed(3)
        ),
        diversity: computeSimplexDiversity(bestGenome),
        bestGenome,
        source: "bayesian",
      });
    }

    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  return projectWeightsToSimplex(bestGenome as Record<string, number>, maskedKeys, entropy);
};

/**
 * Omni-Méta Blending (PSO + Darwin + Kriging + Descente Continue fusionnés via Softargmax).
 */
export const runMetaOptimizer = async (
  currentWeights: AlgoWeights,
  breakdownsByDraw: Record<number, Record<number, Partial<Record<AlgoKey, number>>>>,
  actualWinnersByDraw: Record<number, number[]>,
  hurstExponent: number,
  entropy: number,
  algoKeys: AlgoKey[],
  generations: number,
  rand: () => number,
  onTelemetry?: (data: any) => void,
  abortSignal?: AbortSignal
): Promise<AlgoWeights> => {
  const maskedKeys = getMaskedKeys(currentWeights, algoKeys);
  const activeKeys = getActiveAlgoKeys(algoKeys, maskedKeys);
  const metaGenerations = Math.max(3, Math.floor(generations / 4));

  let emittedGen = 0;
  const forwardTelemetry = onTelemetry
    ? (data: any) => {
        emittedGen += 1;
        onTelemetry({
          ...data,
          gen: emittedGen,
        });
      }
    : undefined;

  const geneticWeights = await runGeneticOptimizer(
    currentWeights,
    breakdownsByDraw,
    actualWinnersByDraw,
    hurstExponent,
    entropy,
    algoKeys,
    metaGenerations,
    rand,
    forwardTelemetry,
    abortSignal
  );

  const psoWeights = await runPSOOptimizer(
    currentWeights,
    breakdownsByDraw,
    actualWinnersByDraw,
    hurstExponent,
    entropy,
    algoKeys,
    metaGenerations,
    rand,
    forwardTelemetry,
    abortSignal
  );

  const bayesianWeights = await runBayesianOptimizer(
    currentWeights,
    breakdownsByDraw,
    actualWinnersByDraw,
    hurstExponent,
    entropy,
    algoKeys,
    metaGenerations,
    rand,
    forwardTelemetry,
    abortSignal
  );

  const gradientWeights = await runContinuousGradientOptimizer(
    currentWeights,
    breakdownsByDraw,
    actualWinnersByDraw,
    hurstExponent,
    entropy,
    activeKeys,
    metaGenerations,
    rand,
    forwardTelemetry,
    abortSignal
  );

  const evalGen = evaluateGenomeFitness(
    geneticWeights,
    breakdownsByDraw,
    actualWinnersByDraw,
    hurstExponent,
    activeKeys
  );
  const evalPso = evaluateGenomeFitness(
    psoWeights,
    breakdownsByDraw,
    actualWinnersByDraw,
    hurstExponent,
    activeKeys
  );
  const evalBayes = evaluateGenomeFitness(
    bayesianWeights,
    breakdownsByDraw,
    actualWinnersByDraw,
    hurstExponent,
    activeKeys
  );
  const evalGrad = evaluateGenomeFitness(
    gradientWeights,
    breakdownsByDraw,
    actualWinnersByDraw,
    hurstExponent,
    activeKeys
  );

  // Softargmax continu sur les fitness réelles des 4 solveurs
  const maxFitness = Math.max(
    evalGen.fitness,
    evalPso.fitness,
    evalBayes.fitness,
    evalGrad.fitness
  );
  const expGen = Math.exp(evalGen.fitness - maxFitness);
  const expPso = Math.exp(evalPso.fitness - maxFitness);
  const expBayes = Math.exp(evalBayes.fitness - maxFitness);
  const expGrad = Math.exp(evalGrad.fitness - maxFitness);
  const sumExp = expGen + expPso + expBayes + expGrad || 1;

  const wGen = expGen / sumExp;
  const wPso = expPso / sumExp;
  const wBayes = expBayes / sumExp;
  const wGrad = expGrad / sumExp;

  const blended: Record<string, number> = {};
  for (const k of algoKeys) {
    blended[k] = maskedKeys.has(k)
      ? 0
      : (geneticWeights[k] || 0) * wGen +
        (psoWeights[k] || 0) * wPso +
        (bayesianWeights[k] || 0) * wBayes +
        (gradientWeights[k] || 0) * wGrad;
  }

  const bestWeights = projectWeightsToSimplex(blended, maskedKeys, entropy);

  if (onTelemetry) {
    const bestEval = evaluateGenomeFitness(
      bestWeights,
      breakdownsByDraw,
      actualWinnersByDraw,
      hurstExponent,
      activeKeys
    );
    const ensembleMeanFitness =
      (evalGen.fitness + evalPso.fitness + evalBayes.fitness + evalGrad.fitness) / 4;
    onTelemetry({
      gen: emittedGen + 1,
      bestFitness: parseFloat(bestEval.fitness.toFixed(3)),
      avgFitness: parseFloat(ensembleMeanFitness.toFixed(3)),
      diversity: computeSimplexDiversity(bestWeights),
      bestGenome: bestWeights,
      source: "meta",
    });
  }

  return bestWeights;
};

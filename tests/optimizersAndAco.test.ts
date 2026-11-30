import { describe, expect, it } from "vitest";
import {
  AlgoKey,
  DEFAULT_ALGO_WEIGHTS,
  RETIRED_ALGO_WEIGHT_KEYS,
} from "../src/shared/prediction.types";
import { AlgoWeights, DrawResult } from "../src/types";
import { LCG } from "../src/utils/mathUtils";
import {
  buildMultiChannelTensorsFromHistory,
  evaluateWalkForwardTensorFitness,
  normalizeSimplexWeights,
  solveGaussianLinearSystem,
} from "../src/services/workers/sharedOptimizerCore";
import {
  runBayesianOptimizer,
  runGeneticOptimizer,
  runMetaOptimizer,
  runPSOOptimizer,
} from "../src/services/training/trainingOptimizers";
import { runAntColonyOptimization } from "../src/services/acoService";

const buildSyntheticHistory = (count: number, withMachine = true): DrawResult[] => {
  const rng = new LCG(20261130);
  const history: DrawResult[] = [];
  for (let i = 0; i < count; i++) {
    const winSet = new Set<number>();
    while (winSet.size < 5) {
      winSet.add(1 + Math.floor(rng.next() * 90));
    }
    const machSet = new Set<number>();
    if (withMachine) {
      while (machSet.size < 5) {
        const candidate = 1 + Math.floor(rng.next() * 90);
        if (!winSet.has(candidate)) machSet.add(candidate);
      }
    }
    const day = String((i % 28) + 1).padStart(2, "0");
    const month = String(((Math.floor(i / 28) % 12) + 1)).padStart(2, "0");
    history.push({
      id: `draw_${i}`,
      drawName: "NATIONAL",
      date: `${day}/${month}/2026`,
      gagnants: Array.from(winSet).sort((a, b) => a - b),
      machine: withMachine ? Array.from(machSet).sort((a, b) => a - b) : [],
    });
  }
  return history;
};

const buildBreakdowns = (
  history: DrawResult[],
  algoKeys: AlgoKey[]
): {
  breakdownsByDraw: Record<number, Record<number, Partial<Record<AlgoKey, number>>>>;
  actualWinnersByDraw: Record<number, number[]>;
} => {
  const tensors = buildMultiChannelTensorsFromHistory(history, 12, true);
  const breakdownsByDraw: Record<
    number,
    Record<number, Partial<Record<AlgoKey, number>>>
  > = {};
  const actualWinnersByDraw: Record<number, number[]> = {};

  tensors.forEach((tensor, idx) => {
    actualWinnersByDraw[idx] = tensor.targetWinners;
    const drawMap: Record<number, Partial<Record<AlgoKey, number>>> = {};
    for (let num = 1; num <= 90; num++) {
      const entry: Partial<Record<AlgoKey, number>> = {};
      for (const k of algoKeys) {
        entry[k] = tensor.matrix[num]?.[k] ?? 0;
      }
      drawMap[num] = entry;
    }
    breakdownsByDraw[idx] = drawMap;
  });

  return { breakdownsByDraw, actualWinnersByDraw };
};

describe("sharedOptimizerCore", () => {
  const allAlgoKeys = Object.values(AlgoKey);

  it("construit des tenseurs causaux complets sur les 25 AlgoKey et masque MACHINE_TRANSFER si hasMachine=false", () => {
    const history = buildSyntheticHistory(30, false);
    const tensorsNoMachine = buildMultiChannelTensorsFromHistory(history, 8, false);
    expect(tensorsNoMachine.length).toBe(8);

    const firstMatrix = tensorsNoMachine[0].matrix[1];
    for (const k of allAlgoKeys) {
      expect(typeof firstMatrix[k]).toBe("number");
      expect(Number.isFinite(firstMatrix[k])).toBe(true);
    }

    for (let n = 1; n <= 90; n++) {
      expect(tensorsNoMachine[0].matrix[n][AlgoKey.MACHINE_TRANSFER]).toBe(0);
    }

    const historyWithMachine = buildSyntheticHistory(30, true);
    const tensorsWithMachine = buildMultiChannelTensorsFromHistory(
      historyWithMachine,
      8,
      true
    );
    const machineSum = Array.from({ length: 90 }, (_, i) => i + 1).reduce(
      (acc, n) => acc + tensorsWithMachine[0].matrix[n][AlgoKey.MACHINE_TRANSFER],
      0
    );
    expect(machineSum).toBeGreaterThan(0);
  });

  it("normalise les poids sur le simplexe à somme 1.0 et force à 0 les clés masquées", () => {
    const raw: Record<string, number> = { ...DEFAULT_ALGO_WEIGHTS };
    const forcedZero = new Set<string>([
      ...RETIRED_ALGO_WEIGHT_KEYS,
      AlgoKey.MACHINE_TRANSFER,
    ]);
    const normalized = normalizeSimplexWeights(raw, 0.5, forcedZero);

    expect(normalized[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    const sum = Object.entries(normalized)
      .filter(([k]) => !forcedZero.has(k))
      .reduce((acc, [, v]) => acc + (v ?? 0), 0);
    expect(sum).toBeCloseTo(1.0, 5);
  });

  it("évalue la fitness walk-forward de manière 100% déterministe et finie", () => {
    const history = buildSyntheticHistory(32, true);
    const tensors = buildMultiChannelTensorsFromHistory(history, 10, true);
    const w = normalizeSimplexWeights({ ...DEFAULT_ALGO_WEIGHTS }, 0.5);

    const f1 = evaluateWalkForwardTensorFitness(w, tensors, undefined, 0.55, 0.45);
    const f2 = evaluateWalkForwardTensorFitness(w, tensors, undefined, 0.55, 0.45);

    expect(Number.isFinite(f1)).toBe(true);
    expect(f1).toBe(f2);
  });

  it("résout un système linéaire bien conditionné via solveGaussianLinearSystem", () => {
    const A = [
      [2, 1, -1],
      [-3, -1, 2],
      [-2, 1, 2],
    ];
    const B = [8, -11, -3];
    const x = solveGaussianLinearSystem(A, B);
    expect(x[0]).toBeCloseTo(2, 6);
    expect(x[1]).toBeCloseTo(3, 6);
    expect(x[2]).toBeCloseTo(-1, 6);
  });
});

describe("trainingOptimizers", () => {
  const algoKeys = Object.values(AlgoKey);
  const history = buildSyntheticHistory(24, true);
  const { breakdownsByDraw, actualWinnersByDraw } = buildBreakdowns(
    history,
    algoKeys
  );

  it("exécute runGeneticOptimizer, runPSOOptimizer et runBayesianOptimizer de manière 100% déterministe et respecte le masquage MACHINE_TRANSFER=0", async () => {
    const maskedStart: AlgoWeights = {
      ...DEFAULT_ALGO_WEIGHTS,
      [AlgoKey.MACHINE_TRANSFER]: 0,
    };

    const gRng1 = new LCG(777);
    const gRng2 = new LCG(777);
    const gen1 = await runGeneticOptimizer(
      maskedStart,
      breakdownsByDraw,
      actualWinnersByDraw,
      0.55,
      0.45,
      algoKeys,
      4,
      () => gRng1.next()
    );
    const gen2 = await runGeneticOptimizer(
      maskedStart,
      breakdownsByDraw,
      actualWinnersByDraw,
      0.55,
      0.45,
      algoKeys,
      4,
      () => gRng2.next()
    );
    expect(gen1).toEqual(gen2);
    expect(gen1[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    expect(Object.values(gen1).reduce((a, b) => a + b, 0)).toBeCloseTo(1.0, 4);

    const pRng1 = new LCG(888);
    const pRng2 = new LCG(888);
    const pso1 = await runPSOOptimizer(
      maskedStart,
      breakdownsByDraw,
      actualWinnersByDraw,
      0.55,
      0.45,
      algoKeys,
      4,
      () => pRng1.next()
    );
    const pso2 = await runPSOOptimizer(
      maskedStart,
      breakdownsByDraw,
      actualWinnersByDraw,
      0.55,
      0.45,
      algoKeys,
      4,
      () => pRng2.next()
    );
    expect(pso1).toEqual(pso2);
    expect(pso1[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    expect(Object.values(pso1).reduce((a, b) => a + b, 0)).toBeCloseTo(1.0, 4);

    const bRng1 = new LCG(999);
    const bRng2 = new LCG(999);
    const bay1 = await runBayesianOptimizer(
      maskedStart,
      breakdownsByDraw,
      actualWinnersByDraw,
      0.55,
      0.45,
      algoKeys,
      4,
      () => bRng1.next()
    );
    const bay2 = await runBayesianOptimizer(
      maskedStart,
      breakdownsByDraw,
      actualWinnersByDraw,
      0.55,
      0.45,
      algoKeys,
      4,
      () => bRng2.next()
    );
    expect(bay1).toEqual(bay2);
    expect(bay1[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    expect(Object.values(bay1).reduce((a, b) => a + b, 0)).toBeCloseTo(1.0, 4);
  });

  it("runMetaOptimizer agrège la télémétrie réelle des sous-solveurs sans boucle d'attente factice", async () => {
    const telemetry: Array<{ gen: number; source: string; bestFitness: number }> = [];
    const maskedStart: AlgoWeights = {
      ...DEFAULT_ALGO_WEIGHTS,
      [AlgoKey.MACHINE_TRANSFER]: 0,
    };
    const t0 = performance.now();
    const meta1 = await runMetaOptimizer(
      maskedStart,
      breakdownsByDraw,
      actualWinnersByDraw,
      0.55,
      0.45,
      algoKeys,
      12,
      () => new LCG(1234).next(),
      (event) => telemetry.push(event)
    );
    const elapsed = performance.now() - t0;

    // Pas de busy sleep artificiel
    expect(elapsed).toBeLessThan(3000);
    expect(meta1[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    expect(Object.values(meta1).reduce((a, b) => a + b, 0)).toBeCloseTo(1.0, 4);

    expect(telemetry.length).toBeGreaterThanOrEqual(4);
    const last = telemetry[telemetry.length - 1];
    expect(last.source).toBe("meta");
    expect(Number.isFinite(last.bestFitness)).toBe(true);
    // Vérifie la séquence strictement croissante des numéros de génération
    for (let i = 1; i < telemetry.length; i++) {
      expect(telemetry[i].gen).toBeGreaterThan(telemetry[i - 1].gen);
    }
  });
});

describe("acoService", () => {
  it("produit un résultat 100% déterministe et valide en mode fallback (< 15 tirages)", async () => {
    const shortHistory = buildSyntheticHistory(10, true);
    const res1 = await runAntColonyOptimization(shortHistory, null, 2000, "NATIONAL");
    const res2 = await runAntColonyOptimization(shortHistory, null, 2000, "NATIONAL");

    expect(res1.length).toBeGreaterThanOrEqual(1);
    expect(res1).toEqual(res2);

    const best = res1[0];
    expect(best.numbers).toHaveLength(5);
    expect(new Set(best.numbers).size).toBe(5);
    best.numbers.forEach((n) => {
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(90);
    });
    expect(best.confidence).toBeGreaterThanOrEqual(1);
    expect(best.confidence).toBeLessThanOrEqual(99);
    expect(best.isOracleBiased).toBe(false);
  });

  it("applique un alignement contextuel Oracle borné continûment sans saut > 99", async () => {
    const history = buildSyntheticHistory(24, true);
    const baseRes = await runAntColonyOptimization(history, null, 3000, "NATIONAL");
    const baseNumbers = baseRes[0].numbers;

    const partialRes = await runAntColonyOptimization(
      history,
      {
        targets: baseNumbers.slice(0, 2),
        drawName: "NATIONAL",
      },
      3000,
      "NATIONAL"
    );

    const fullRes = await runAntColonyOptimization(
      history,
      {
        targets: baseNumbers,
        drawName: "NATIONAL",
      },
      3000,
      "NATIONAL"
    );

    expect(baseRes[0].isOracleBiased).toBe(false);
    expect(partialRes[0].isOracleBiased).toBe(true);
    expect(fullRes[0].isOracleBiased).toBe(true);
    expect(partialRes[0].confidence).toBeGreaterThanOrEqual(baseRes[0].confidence);
    expect(fullRes[0].confidence).toBeGreaterThanOrEqual(partialRes[0].confidence);
    expect(fullRes[0].confidence).toBeLessThanOrEqual(99);
  });
});

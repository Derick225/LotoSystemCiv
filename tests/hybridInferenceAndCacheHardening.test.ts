import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AlgoWeights, DrawResult, Prediction } from "../src/types";
import {
  AlgoKey,
  DEFAULT_ALGO_WEIGHTS,
  RETIRED_ALGO_WEIGHT_KEYS,
} from "../src/shared/prediction.types";
import {
  buildPredictionRequestContext,
  computeContinuousRegimeExcursion,
  generateMasterPredictionCore,
  resolvePredictionWeights,
} from "../src/services/prediction/predictionOrchestratorCore";
import { refinalizePredictionSelection } from "../src/services/prediction/predictionFinalize";
import * as scoringEngine from "../src/services/prediction/scoringEngine";
import * as lotoEngineBridge from "../src/services/wasm/lotoEngineBridge";
import { calculateShannonEntropy } from "../src/services/mathService";
import { advancedStatsService } from "../src/services/advancedStatsService";
import { hashHistoryContent } from "../src/services/prediction/microSgd";
import { globalCache } from "../src/services/cache/CacheService";
import { LCG } from "../src/utils/mathUtils";

const DOMAIN_SIZE = 90;
const TICKET_SIZE = 5;
const UNIFORM_PROB = TICKET_SIZE / DOMAIN_SIZE;

function makeDeterministicDraws(
  drawName: string,
  count: number,
  seed: string,
  withMachine: boolean
): DrawResult[] {
  const lcg = new LCG(seed);
  const draws: DrawResult[] = [];
  for (let i = 0; i < count; i++) {
    const winSet = new Set<number>();
    while (winSet.size < TICKET_SIZE) {
      winSet.add(1 + Math.floor(lcg.next() * DOMAIN_SIZE));
    }
    const gagnants = Array.from(winSet).sort((a, b) => a - b);

    let machine: number[] | undefined;
    if (withMachine) {
      const mSet = new Set<number>();
      while (mSet.size < TICKET_SIZE) {
        mSet.add(1 + Math.floor(lcg.next() * DOMAIN_SIZE));
      }
      machine = Array.from(mSet).sort((a, b) => a - b);
    }

    const day = String(((count - i) % 28) + 1).padStart(2, "0");
    const month = String((Math.floor((count - i) / 28) % 12) + 1).padStart(2, "0");
    const year = 2025 - Math.floor((count - i) / 336);
    draws.push({
      id: `draw_${drawName}_${i}`,
      date: `${day}/${month}/${year}`,
      drawName,
      gagnants,
      ...(machine ? { machine } : {}),
    });
  }
  return draws;
}

function makeBiasedDraws(drawName: string, count: number, hotBalls: number[]): DrawResult[] {
  const lcg = new LCG(`hybrid_biased_${drawName}`);
  const draws: DrawResult[] = [];
  for (let i = 0; i < count; i++) {
    const winSet = new Set<number>();
    for (const h of hotBalls) {
      if (lcg.next() < 0.72) winSet.add(h);
    }
    while (winSet.size < TICKET_SIZE) {
      winSet.add(1 + Math.floor(lcg.next() * DOMAIN_SIZE));
    }
    const gagnants = Array.from(winSet).sort((a, b) => a - b);
    const day = String(((count - i) % 28) + 1).padStart(2, "0");
    const month = String((Math.floor((count - i) / 28) % 12) + 1).padStart(2, "0");
    draws.push({
      id: `hbiased_${drawName}_${i}`,
      date: `${day}/${month}/2025`,
      drawName,
      gagnants,
      machine: [1, 2, 3, 4, 5],
    });
  }
  return draws;
}

function stripVolatileFields(p: Prediction) {
  const { timestamp: _ts, ...rest } = p;
  return rest;
}

function assertHardTicketInvariants(p: Prediction) {
  expect(p.suggestedNumbers).toHaveLength(TICKET_SIZE);
  expect(new Set(p.suggestedNumbers).size).toBe(TICKET_SIZE);
  expect(p.suggestedNumbers).toEqual([...p.suggestedNumbers].sort((a, b) => a - b));
  for (const n of p.suggestedNumbers) {
    expect(Number.isInteger(n)).toBe(true);
    expect(n).toBeGreaterThanOrEqual(1);
    expect(n).toBeLessThanOrEqual(DOMAIN_SIZE);
  }

  expect(p.candidates.length).toBeGreaterThan(0);
  expect(new Set(p.candidates).size).toBe(p.candidates.length);
  const selSet = new Set(p.suggestedNumbers);
  for (const c of p.candidates) {
    expect(Number.isInteger(c)).toBe(true);
    expect(c).toBeGreaterThanOrEqual(1);
    expect(c).toBeLessThanOrEqual(DOMAIN_SIZE);
    expect(selSet.has(c)).toBe(false);
  }

  expect(Number.isFinite(p.confidence)).toBe(true);
  expect(p.confidence).toBeGreaterThanOrEqual(1);
  expect(p.confidence).toBeLessThanOrEqual(99);
  expect(Number.isFinite(p.expectedLift)).toBe(true);
  expect(Number.isFinite(p.stabilityScore)).toBe(true);
  expect(Number.isFinite(p.realityAlignment)).toBe(true);
}

describe("Point 1 — Durcissement des caches advancedStats & training", () => {
  beforeEach(async () => {
    await globalCache.clearAll();
  });

  it("advancedStatsService isole le cache par contenu purifié (pas uniquement par longueur)", async () => {
    const base = makeDeterministicDraws("SIKA", 24, "adv_stats_base", true);
    const modifiedWinners = base.map((d, idx) =>
      idx === 0 ? { ...d, gagnants: [1, 2, 3, 4, 5] } : d
    );
    const modifiedMachine = base.map((d, idx) =>
      idx === 0 ? { ...d, machine: [10, 20, 30, 40, 50] } : d
    );
    const foreignDraw: DrawResult = {
      id: "foreign_1",
      date: "15/05/2025",
      drawName: "FORTUNE THURSDAY",
      gagnants: [81, 82, 83, 84, 85],
    };

    const sBase = await advancedStatsService.computeAdvancedStats("SIKA", base);
    const sWin = await advancedStatsService.computeAdvancedStats("SIKA", modifiedWinners);
    const sMach = await advancedStatsService.computeAdvancedStats("SIKA", modifiedMachine);
    const sMixed = await advancedStatsService.computeAdvancedStats("SIKA", [...base, foreignDraw]);

    expect(sBase.totalDraws).toBe(24);
    expect(sWin.totalDraws).toBe(24);
    expect(sWin).not.toEqual(sBase);
    expect(sMach.totalDraws).toBe(24);
    // Vérifie que la clé machine est bien distincte (pas de hit sur le même objet)
    expect(hashHistoryContent(modifiedMachine)).not.toBe(hashHistoryContent(base));
    expect(sMach).not.toBe(sBase);
    // Isolation de tirage : le tirage étranger ne pollue pas totalDraws
    expect(sMixed.totalDraws).toBe(24);
    expect(sMixed).toEqual(sBase);
  });

  it("trainingService : les clés neural_dna et loop_simulation varient dès qu'un tirage ancien change", async () => {
    const getSpy = vi.spyOn(globalCache, "get");
    try {
      const base = makeDeterministicDraws("SIKA", 20, "train_cache_base", true);
      const editedOlder = base.map((d, idx) =>
        idx === 10 ? { ...d, gagnants: [1, 2, 3, 4, 5] } : d
      );
      const editedMachine = base.map((d, idx) =>
        idx === 0 ? { ...d, machine: [86, 87, 88, 89, 90] } : d
      );
      const { runLoopSimulation } = await import("../src/services/trainingService");

      // Pré-peuple le cache pour que les appels suivants n'exécutent pas de worker lourd
      const abort = new AbortController();
      abort.abort();
      await runLoopSimulation("SIKA", base, 2, { ...DEFAULT_ALGO_WEIGHTS }, undefined, abort.signal).catch(() => {});
      await runLoopSimulation("SIKA", editedOlder, 2, { ...DEFAULT_ALGO_WEIGHTS }, undefined, abort.signal).catch(() => {});
      await runLoopSimulation("SIKA", editedMachine, 2, { ...DEFAULT_ALGO_WEIGHTS }, undefined, abort.signal).catch(() => {});

      const loopKeys = getSpy.mock.calls
        .map((c) => String(c[0]))
        .filter((k) => k.includes("loop_simulation"));
      expect(loopKeys.length).toBe(3);
      expect(new Set(loopKeys).size).toBe(3);
    } finally {
      getSpy.mockRestore();
    }
  });
});

describe("Point 2 — Audit complet de la stratégie hybrid_inference", () => {
  const sikaNoise = makeDeterministicDraws("SIKA", 60, "hybrid_sika_noise_v1", true);
  const fortuneNoise = makeDeterministicDraws("FORTUNE THURSDAY", 60, "hybrid_fortune_noise_v1", false);
  const sikaBiased = makeBiasedDraws("SIKA", 60, [7, 14, 21, 35, 42]);

  beforeEach(async () => {
    await globalCache.clearAll();
  });

  it("1. Déterminisme strict & zéro Math.random() sur hybrid_inference", async () => {
    const spy = vi.spyOn(Math, "random");
    try {
      const p1 = await generateMasterPredictionCore(
        "SIKA",
        sikaNoise,
        50,
        { ...DEFAULT_ALGO_WEIGHTS },
        undefined,
        undefined,
        false,
        false,
        null,
        false,
        true,
        undefined,
        [],
        "hybrid_inference",
        []
      );
      const p2 = await generateMasterPredictionCore(
        "SIKA",
        sikaNoise,
        50,
        { ...DEFAULT_ALGO_WEIGHTS },
        undefined,
        undefined,
        false,
        false,
        null,
        false,
        true,
        undefined,
        [],
        "hybrid_inference",
        []
      );

      expect(spy).not.toHaveBeenCalled();
      expect(stripVolatileFields(p1)).toEqual(stripVolatileFields(p2));
      assertHardTicketInvariants(p1);
      expect(p1.pipeline).toBe("full");
      expect(p1.predictionStrategy).toBe("hybrid_inference");
      expect(p1.analysis).toContain("Inférence Hybride");
    } finally {
      spy.mockRestore();
    }
  });

  it("2. Simplexe marginal, alignement confidence / expectedLift / empiricalSkill & unités d'entropie", async () => {
    const shannon = calculateShannonEntropy(sikaNoise);
    const p = await generateMasterPredictionCore(
      "SIKA",
      sikaNoise,
      50,
      { ...DEFAULT_ALGO_WEIGHTS },
      undefined,
      undefined,
      false,
      false,
      null,
      false,
      true,
      undefined,
      [],
      "hybrid_inference",
      []
    );

    const probs = p.numberProbabilities!;
    expect(probs).toBeDefined();
    let mass = 0;
    for (let n = 1; n <= DOMAIN_SIZE; n++) {
      const pn = probs[n];
      expect(Number.isFinite(pn)).toBe(true);
      expect(pn).toBeGreaterThanOrEqual(0);
      expect(pn).toBeLessThanOrEqual(1);
      mass += pn;
    }
    expect(mass).toBeCloseTo(TICKET_SIZE, 6);

    const meanSelProb = p.suggestedNumbers.reduce((acc, n) => acc + probs[n], 0) / TICKET_SIZE;
    expect(p.confidence).toBe(Math.max(1, Math.min(99, Math.round(meanSelProb * 100))));
    expect(p.expectedLift).toBeCloseTo(meanSelProb / UNIFORM_PROB, 3);
    expect(p.empiricalSkill?.liftVsUniform).toBeCloseTo(meanSelProb / UNIFORM_PROB, 3);

    // Cohérence des scénarios sur l'échelle Platt
    const scenarios = p.simulationScenarios || [];
    expect(scenarios.length).toBe(5);
    const primary = scenarios.find((s) => s.scenarioId === "sim_balanced")!;
    const others = scenarios
      .filter((s) => s.scenarioId !== "sim_balanced" && s.coherenceScore !== null)
      .map((s) => s.coherenceScore as number);
    const meanOthers = others.reduce((a, b) => a + b, 0) / Math.max(1, others.length);
    expect(primary.coherenceScore).not.toBeNull();
    expect(Math.abs(meanOthers - primary.coherenceScore!)).toBeLessThanOrEqual(8);

    // Unités d'entropie (zéro double division)
    const uq = p.uncertaintyQuantification!;
    expect(uq.aleatoricUncertainty).toBeCloseTo(shannon.normalized * 100, 1);
    expect(uq.entropyBits).toBeCloseTo(shannon.raw!, 2);
  });

  it("3. FORTUNE THURSDAY & clés retirées : aucune fuite via floorW dans computeHybridRegimeWeightsHpc", async () => {
    const skewed: AlgoWeights = {
      ...DEFAULT_ALGO_WEIGHTS,
      [AlgoKey.MACHINE_TRANSFER]: 0.35,
    };
    for (const rk of RETIRED_ALGO_WEIGHT_KEYS) {
      skewed[rk] = 0.1;
    }

    const hpcSpy = vi.spyOn(lotoEngineBridge, "computeHybridRegimeWeightsHpc");
    try {
      const ctx = buildPredictionRequestContext(
        "FORTUNE THURSDAY",
        fortuneNoise,
        50,
        skewed,
        undefined,
        undefined,
        false,
        false,
        null,
        false,
        undefined,
        undefined,
        true,
        false,
        "hybrid_inference",
        []
      );
      const resolved = await resolvePredictionWeights(ctx);

      expect(hpcSpy).toHaveBeenCalledTimes(1);
      const callArgs = hpcSpy.mock.calls[0][0];
      const expectedActiveCount = Object.keys(skewed).filter(
        (k) =>
          !RETIRED_ALGO_WEIGHT_KEYS.has(k as AlgoKey) &&
          k !== AlgoKey.MACHINE_TRANSFER
      ).length;
      // L'allocation hybride ne reçoit STRICTEMENT que les canaux actifs (aucune clé retirée ni MACHINE_TRANSFER)
      expect(callArgs.baseWeights.length).toBe(expectedActiveCount);
      expect(callArgs.channelTypes.length).toBe(expectedActiveCount);
      const baseSum = Array.from(callArgs.baseWeights).reduce((a, b) => a + b, 0);
      expect(baseSum).toBeCloseTo(1.0, 6);

      expect(resolved[AlgoKey.MACHINE_TRANSFER]).toBe(0);
      for (const rk of RETIRED_ALGO_WEIGHT_KEYS) {
        expect(resolved[rk] ?? 0).toBe(0);
      }
      const total = Object.values(resolved).reduce((a, b) => a + (b || 0), 0);
      expect(total).toBeCloseTo(1.0, 5);
    } finally {
      hpcSpy.mockRestore();
    }

    // Bout-en-bout : aucune contribution machine_transfer dans breakdown
    const p = await generateMasterPredictionCore(
      "FORTUNE THURSDAY",
      fortuneNoise,
      50,
      skewed,
      undefined,
      undefined,
      false,
      false,
      null,
      false,
      true,
      undefined,
      [],
      "hybrid_inference",
      []
    );
    assertHardTicketInvariants(p);
    expect(p.walkForwardCalibration?.channelWeights?.[AlgoKey.MACHINE_TRANSFER] ?? 0).toBe(0);
    for (const num of p.suggestedNumbers) {
      expect(p.breakdown[num]?.[AlgoKey.MACHINE_TRANSFER] ?? 0).toBe(0);
    }
  });

  it("4. Signal fort biaisé ([7,14,21,35,42]) : détection et ranking MAP en hybrid_inference", async () => {
    const p = await generateMasterPredictionCore(
      "SIKA",
      sikaBiased,
      50,
      { ...DEFAULT_ALGO_WEIGHTS },
      undefined,
      undefined,
      false,
      false,
      null,
      false,
      true,
      undefined,
      [],
      "hybrid_inference",
      []
    );

    assertHardTicketInvariants(p);
    const hot = new Set([7, 14, 21, 35, 42]);
    const hitsInMap = p.suggestedNumbers.filter((n) => hot.has(n));
    expect(hitsInMap.length).toBe(5);
    for (const n of p.suggestedNumbers) {
      expect(p.numberProbabilities![n]).toBeGreaterThan(UNIFORM_PROB);
    }
  });

  it("5. Cas limites : 0 tirage (refus), 11 tirages (Scénario A dégradé), frontière 11→12 & forcedOutsiderCount", async () => {
    await expect(
      generateMasterPredictionCore(
        "SIKA",
        [],
        50,
        { ...DEFAULT_ALGO_WEIGHTS },
        undefined,
        undefined,
        false,
        false,
        null,
        false,
        true,
        undefined,
        [],
        "hybrid_inference",
        []
      )
    ).rejects.toThrow();

    const p11 = await generateMasterPredictionCore(
      "SIKA",
      sikaNoise.slice(0, 11),
      50,
      { ...DEFAULT_ALGO_WEIGHTS },
      undefined,
      undefined,
      false,
      false,
      null,
      false,
      true,
      undefined,
      [],
      "hybrid_inference",
      []
    );
    const p12 = await generateMasterPredictionCore(
      "SIKA",
      sikaNoise.slice(0, 12),
      50,
      { ...DEFAULT_ALGO_WEIGHTS },
      undefined,
      undefined,
      false,
      false,
      null,
      false,
      true,
      undefined,
      [],
      "hybrid_inference",
      []
    );

    assertHardTicketInvariants(p11);
    assertHardTicketInvariants(p12);
    expect(p11.pipeline).toBe("degraded");
    expect(p12.pipeline).toBe("full");
    expect(p11.predictionStrategy).toBe("hybrid_inference");
    expect(p12.predictionStrategy).toBe("hybrid_inference");
    expect(p11.confidence).toBe(6);
    expect(p11.expectedLift).toBe(1.0);
    expect(p11.simulationScenarios?.every((s) => s.coherenceScore === null)).toBe(true);

    for (const quota of [0, 2, 5]) {
      const pq = await generateMasterPredictionCore(
        "SIKA",
        sikaNoise,
        50,
        { ...DEFAULT_ALGO_WEIGHTS },
        undefined,
        undefined,
        false,
        false,
        quota,
        false,
        true,
        undefined,
        [],
        "hybrid_inference",
        []
      );
      assertHardTicketInvariants(pq);
    }
  });

  it("6. Parité refinalizePredictionSelection sur hybrid_inference (regimePreservationFactor transmis à PCA)", async () => {
    const pFull = await generateMasterPredictionCore(
      "SIKA",
      sikaNoise,
      50,
      { ...DEFAULT_ALGO_WEIGHTS },
      undefined,
      undefined,
      false,
      false,
      null,
      false,
      true,
      undefined,
      [],
      "hybrid_inference",
      []
    );

    const expectedFactor = computeContinuousRegimeExcursion(sikaNoise.slice(0, 50)).excursion / Math.SQRT2;
    const pcaSpy = vi.spyOn(scoringEngine, "applyPCADenoising");
    try {
      const pRefinalized = await refinalizePredictionSelection({
        drawName: "SIKA",
        history: sikaNoise,
        selection: pFull.suggestedNumbers,
        basePrediction: pFull,
        weights: { ...DEFAULT_ALGO_WEIGHTS },
        sourceModule: "oracle_base",
        candidates: pFull.candidates,
      });

      expect(pcaSpy).toHaveBeenCalled();
      const passedFactor = pcaSpy.mock.calls[0][4];
      expect(passedFactor).toBeCloseTo(expectedFactor, 6);
      expect(passedFactor).toBeGreaterThan(0);

      assertHardTicketInvariants(pRefinalized);
      expect(pRefinalized.predictionStrategy).toBe("hybrid_inference");
      expect(pRefinalized.suggestedNumbers).toEqual(pFull.suggestedNumbers);
      expect(pRefinalized.confidence).toBe(pFull.confidence);
      expect(pRefinalized.expectedLift).toBe(pFull.expectedLift);
      expect(pRefinalized.realityAlignment).toBe(pFull.realityAlignment);
    } finally {
      pcaSpy.mockRestore();
    }
  });
});

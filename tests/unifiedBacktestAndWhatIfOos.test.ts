import { describe, it, expect, beforeEach } from "vitest";
import { ACTIVE_ALGO_COUNT, AlgoKey } from "../src/shared/prediction.types";
import { DrawResult } from "../src/types";
import { getDefaultWeights, normalizeWeights } from "../src/services/prediction/weightsManager";
import {
  aggregateOosBenchmarkMetrics,
  buildUnifiedForensicFromSimulationScenario,
  computeCalibrated90BallProbabilities,
  computeMeanCircularTopologicalLoss,
  computeOosStepBrier,
  consumePendingReplayScenario,
  consumePendingWhatIfScenario,
  createSimulationScenarioRecord,
  deleteSimulationScenario,
  extractSimulationScenarioFromImportedForensic,
  listSimulationScenarios,
  NULL_BALL_PROB,
  NULL_BRIER_5_90,
  NULL_EXPECTED_HITS_TOP5,
  saveSimulationScenario,
  setPendingReplayScenario,
  setPendingWhatIfScenario,
} from "../src/services/backtest/oosBenchmarkContract";
import {
  evaluate25ChannelGridScores,
  evaluateWhatIfOosBenchmark,
} from "../src/services/simulation/whatIfEngine";
import { ALGO_SEQUENCE } from "../src/components/tabs/whatIf/whatIfUtils";
import { runSimulationCore } from "../src/services/simulationCore";
import { BacktestingFramework } from "../src/services/backtest/framework";

const buildHistory = (
  drawName: string,
  count: number,
  withMachine: boolean = false
): DrawResult[] =>
  Array.from({ length: count }, (_, i) => {
    const base = (i * 7) % 90;
    const pick = (offset: number) => ((base + offset) % 90) + 1;
    const nums = Array.from(new Set([pick(1), pick(12), pick(29), pick(47), pick(68)]));
    let cursor = 1;
    while (nums.length < 5) {
      if (!nums.includes(cursor)) nums.push(cursor);
      cursor++;
    }
    return {
      id: `${drawName}-${i}`,
      drawName,
      date: `2026-04-${String(Math.max(1, 28 - (i % 28))).padStart(2, "0")}`,
      gagnants: nums.sort((a, b) => a - b),
      machine: withMachine ? [pick(3), pick(19), pick(37), pick(55), pick(79)] : [],
    };
  });

describe("Contrat OOS Unifié, Coffre des Scénarios & What-If 25 Canaux", () => {
  beforeEach(() => {
    const existing = listSimulationScenarios("NATIONAL");
    for (const r of existing) {
      deleteSimulationScenario("NATIONAL", r.id);
    }
  });

  it("1. Vérifie les constantes théoriques exactes 5/90 et le Brier Skill nul sous H0 uniforme", () => {
    expect(NULL_BALL_PROB).toBeCloseTo(5 / 90, 10);
    expect(NULL_EXPECTED_HITS_TOP5).toBeCloseTo(25 / 90, 10);
    expect(NULL_BRIER_5_90).toBeCloseTo((5 / 90) * (85 / 90), 10);

    const uniformProbs = computeCalibrated90BallProbabilities(undefined, getDefaultWeights());
    const { brierStep, nullBrierStep } = computeOosStepBrier(uniformProbs, [3, 14, 27, 52, 81]);
    expect(brierStep).toBeCloseTo(nullBrierStep, 10);
    expect(brierStep).toBeCloseTo(NULL_BRIER_5_90, 10);

    const agg = aggregateOosBenchmarkMetrics([
      {
        stepIndex: 1,
        drawDate: "2026-04-20",
        predicted: [1, 2, 3, 4, 5],
        actual: [3, 14, 27, 52, 81],
        hits: [3],
        hitCount: 1,
        brierStep,
        nullBrierStep,
        topologicalLoss: computeMeanCircularTopologicalLoss([1, 2, 3, 4, 5], [3, 14, 27, 52, 81]),
        hurstStep: 0.52,
        entropyStep: 0.96,
      },
    ]);

    expect(agg.brierSkillPct).toBeCloseTo(0, 4);
    expect(agg.hitLift).toBeCloseTo(1 / NULL_EXPECTED_HITS_TOP5, 3);
    expect(agg.regimeStabilityPct).toBeGreaterThan(0);
    expect(agg.regimeStabilityPct).toBeLessThanOrEqual(100);
    expect(agg.binomialPValue).toBeGreaterThanOrEqual(0);
    expect(agg.binomialPValue).toBeLessThanOrEqual(1);
  });

  it("2. ALGO_SEQUENCE couvre les 25 canaux actifs et evaluate25ChannelGridScores respecte la règle machine", () => {
    expect(ALGO_SEQUENCE.length).toBe(ACTIVE_ALGO_COUNT);
    expect(new Set(ALGO_SEQUENCE).size).toBe(ACTIVE_ALGO_COUNT);

    const histFort = buildHistory("FORTUNE THURSDAY", 30, false);
    const defaultWeights = getDefaultWeights();

    const scoresA = evaluate25ChannelGridScores("FORTUNE THURSDAY", histFort, defaultWeights);
    const scoresB = evaluate25ChannelGridScores("FORTUNE THURSDAY", histFort, defaultWeights);
    expect(scoresA.length).toBe(90);
    expect(scoresA).toEqual(scoresB);

    // Sur FORTUNE THURSDAY sans machine, faire varier uniquement MACHINE_TRANSFER ne doit rien changer
    const tweaked = normalizeWeights({
      ...defaultWeights,
      [AlgoKey.MACHINE_TRANSFER]: 0.99,
    });
    const scoresTweaked = evaluate25ChannelGridScores("FORTUNE THURSDAY", histFort, tweaked);
    expect(scoresTweaked).toEqual(scoresA);
  });

  it("3. evaluateWhatIfOosBenchmark calcule de vraies métriques OOS causales déterministes", () => {
    const history = buildHistory("NATIONAL", 32, true);
    const w1 = getDefaultWeights();
    const w2 = normalizeWeights({ ...w1, [AlgoKey.SPECTRAL]: 0.45, [AlgoKey.MARKOV]: 0.25 });

    const oos1 = evaluateWhatIfOosBenchmark({ drawName: "NATIONAL", history, weights: w1, evalDepth: 12 });
    const oos1Repeat = evaluateWhatIfOosBenchmark({
      drawName: "NATIONAL",
      history,
      weights: w1,
      evalDepth: 12,
    });
    const oos2 = evaluateWhatIfOosBenchmark({ drawName: "NATIONAL", history, weights: w2, evalDepth: 12 });

    expect(oos1.evaluatedDraws).toBe(12);
    expect(oos1).toEqual(oos1Repeat);
    expect(oos2.evaluatedDraws).toBe(12);
    expect(oos2.steps.length).toBe(12);
    expect(Number.isFinite(oos2.brierSkillPct)).toBe(true);
    expect(Number.isFinite(oos2.hitLift)).toBe(true);
  });

  it("4. Coffre des Scénarios, Round-Trip JSON Forensique et Handoff Replay / What-If sans perte", () => {
    const history = buildHistory("NATIONAL", 30, true);
    const weights = getDefaultWeights();
    const oosMetrics = evaluateWhatIfOosBenchmark({
      drawName: "NATIONAL",
      history,
      weights,
      evalDepth: 10,
    });

    const record = createSimulationScenarioRecord({
      sourceModule: "what_if",
      label: "Scénario Test Unifié",
      drawName: "NATIONAL",
      weights,
      engineConfig: {
        temporalDepth: 100,
        isForensicOptimized: false,
        useSpatioTemporalHawkes: false,
        adversarialMode: false,
        forcedOutsiderCount: 1,
      },
      simulationParams: {
        depth: 10,
        strategy: "FLAT",
        initialBankroll: 50000,
        unitBet: 200,
        payoutModel: "STANDARD",
      },
      oosMetrics,
    });

    saveSimulationScenario(record);
    expect(listSimulationScenarios("NATIONAL").length).toBe(1);

    const forensic = buildUnifiedForensicFromSimulationScenario(record, history);
    const restored = extractSimulationScenarioFromImportedForensic(forensic);
    expect(restored.id).toBe(record.id);
    expect(restored.oosMetrics.hitLift).toBe(record.oosMetrics.hitLift);
    expect(restored.oosMetrics.brierSkillPct).toBe(record.oosMetrics.brierSkillPct);
    expect(restored.oosMetrics.steps.length).toBe(10);

    setPendingReplayScenario(restored);
    expect(consumePendingReplayScenario("ESPOIR")).toBeNull();
    expect(consumePendingReplayScenario("NATIONAL")?.id).toBe(record.id);
    expect(consumePendingReplayScenario("NATIONAL")).toBeNull();

    setPendingWhatIfScenario(restored);
    expect(consumePendingWhatIfScenario("NATIONAL")?.id).toBe(record.id);
  });

  it("5. runSimulationCore et BacktestingFramework.runWalkForward exposent le contrat oosContract unifié", async () => {
    const history = buildHistory("NATIONAL", 24, true);
    const weights = getDefaultWeights();

    const coreReport = await runSimulationCore({
      drawName: "NATIONAL",
      history,
      weights,
      depth: 4,
      strategy: "FLAT",
      initialBankroll: 50000,
      unitBet: 200,
    });

    expect(coreReport.oosContract).toBeDefined();
    expect(coreReport.oosContract?.evaluatedDraws).toBe(4);
    expect(coreReport.oosContract?.steps.length).toBe(4);

    const wf = await BacktestingFramework.runWalkForward(
      "NATIONAL",
      history,
      weights,
      4,
      "FLAT",
      50000,
      200
    );

    for (const modelKey of [
      "Baseline Random",
      "Frequency Only",
      "Full Hybrid",
      "Adversarial Defensive",
    ]) {
      const m = wf[modelKey];
      expect(m).toBeDefined();
      expect(m.oosContract).toBeDefined();
      expect(m.oosContract?.evaluatedDraws).toBe(4);
      expect(typeof m.hitLift).toBe("number");
      expect(typeof m.brierSkillPct).toBe("number");
      expect(typeof m.regimeStabilityPct).toBe("number");
      expect(m.regimeLabel).toBeDefined();
    }
  });
});

import { describe, it, expect } from "vitest";
import type { DrawResult } from "../src/types";
import { AlgoKey } from "../src/shared/prediction.types";
import { getDefaultWeights } from "../src/services/prediction/weightsManager";
import { runDeepPythonAnalysis } from "../src/services/pythonAnalystService";
import {
  computeFastHistoricalFeatures,
  runNeuralSelfOptimization,
} from "../src/services/prediction/neuralSelfOptimizationService";

function buildSyntheticDrawHistory(
  drawName: string,
  count: number,
  withMachine = true
): DrawResult[] {
  const draws: DrawResult[] = [];
  for (let i = 0; i < count; i++) {
    const picked = new Set<number>();
    let cur = ((i * 11 + 3) % 90) + 1;
    while (picked.size < 5) {
      picked.add(cur);
      cur = ((cur + 17 + (i % 7)) % 90) + 1;
    }
    const gagnants = Array.from(picked).sort((a, b) => a - b);

    const machinePicked = new Set<number>();
    if (withMachine) {
      let m = ((i * 13 + 7) % 90) + 1;
      while (machinePicked.size < 5) {
        if (!picked.has(m)) machinePicked.add(m);
        m = ((m + 19) % 90) + 1;
      }
    }

    draws.push({
      id: `${drawName}-${i}`,
      drawName,
      date: `2026-10-${String((i % 28) + 1).padStart(2, "0")}`,
      gagnants,
      machine: Array.from(machinePicked).sort((a, b) => a - b),
    });
  }
  return draws;
}

describe("Deep Kernel Cleanup & Neural Plugin Alignment", () => {
  it("runDeepPythonAnalysis est 100% déterministe, isolé par tirage et sans cellules factices Python/MCMC", async () => {
    const targetHistory = buildSyntheticDrawHistory("NATIONAL", 30, false);
    const pollutedHistory = [
      ...targetHistory,
      ...buildSyntheticDrawHistory("ESPOIR", 20, true),
    ];

    for (const mode of ["DeepKernel", "XGBoost", "ARIMA"] as const) {
      const r1 = await runDeepPythonAnalysis("NATIONAL", targetHistory, mode);
      const r2 = await runDeepPythonAnalysis("NATIONAL", pollutedHistory, mode);

      expect(r1.findings.result_vector).toEqual(r2.findings.result_vector);
      expect(r1.findings.confidence_score).toBe(r2.findings.confidence_score);
      expect(r1.findings.p_value).toBe(r2.findings.p_value);
      expect(r1.distribution).toEqual(r2.distribution);
      expect(r1.script).toBe("");
      expect(r1.cells.some((c) => c.type === "code")).toBe(false);
      expect(r1.findings.confidence_score).toBeGreaterThanOrEqual(6);
      expect(r1.findings.confidence_score).toBeLessThanOrEqual(95);
    }
  });

  it("computeFastHistoricalFeatures aligne les signaux des plugins réels et respecte l'isolation machine", () => {
    const historyNoMachine = buildSyntheticDrawHistory("REVEIL", 35, false);
    const validKeys = Object.values(AlgoKey);
    const features = computeFastHistoricalFeatures(historyNoMachine, validKeys, "REVEIL");

    const spectralVec = Array.from({ length: 90 }, (_, i) => features[i + 1][AlgoKey.SPECTRAL]);
    const temporalVec = Array.from({ length: 90 }, (_, i) => features[i + 1][AlgoKey.TEMPORAL]);
    const machineVec = Array.from({ length: 90 }, (_, i) => features[i + 1][AlgoKey.MACHINE_TRANSFER]);

    expect(spectralVec.some((v, idx) => Math.abs(v - temporalVec[idx]) > 1e-6)).toBe(true);
    expect(machineVec.every((v) => v === 0)).toBe(true);

    const baseWeights = getDefaultWeights();
    const opt1 = runNeuralSelfOptimization("REVEIL", historyNoMachine, baseWeights, {
      epochs: 8,
      batchDepth: 25,
    });
    const opt2 = runNeuralSelfOptimization("REVEIL", historyNoMachine, baseWeights, {
      epochs: 8,
      batchDepth: 25,
    });

    expect(opt1.optimizedWeights).toEqual(opt2.optimizedWeights);
    expect(opt1.initialLoss).toBeGreaterThan(0.05);
    expect(opt1.initialLoss).toBeLessThan(0.6);
    expect(opt1.optimizedWeights[AlgoKey.MACHINE_TRANSFER]).toBe(0);

    const sumW = Object.values(opt1.optimizedWeights).reduce((a, b) => a + b, 0);
    expect(sumW).toBeCloseTo(1.0, 5);
  });
});

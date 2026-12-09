import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { DrawResult, Prediction } from "../src/types";
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from "../src/shared/prediction.types";
import { getDefaultWeights } from "../src/services/prediction/weightsManager";
import {
  NULL_BRIER_5_90,
  NULL_EXPECTED_HITS_TOP5,
} from "../src/services/backtest/oosBenchmarkContract";
import {
  applyQuantumWeightRelaxation,
  buildOracleNumberChannelMatrix,
  evaluateOracleBaseWalkForwardOos,
} from "../src/services/backtest/moduleOosValidators";

function buildIsolatedDrawHistory(
  drawName: string,
  count: number,
  includeMachine: boolean
): DrawResult[] {
  const draws: DrawResult[] = [];
  for (let i = 0; i < count; i++) {
    const winSet = new Set<number>();
    let k = 0;
    while (winSet.size < 5) {
      const val = ((i * 11 + k * 17 + 7) % 90) + 1;
      winSet.add(val);
      k++;
    }
    const gagnants = Array.from(winSet).sort((a, b) => a - b);

    let machine: number[] | undefined;
    if (includeMachine) {
      const machSet = new Set<number>();
      let m = 0;
      while (machSet.size < 5) {
        const val = ((i * 13 + m * 19 + 3) % 90) + 1;
        machSet.add(val);
        m++;
      }
      machine = Array.from(machSet).sort((a, b) => a - b);
    }

    const day = String((i % 28) + 1).padStart(2, "0");
    const month = String((Math.floor(i / 28) % 12) + 1).padStart(2, "0");
    draws.push({
      id: `real_${drawName}_${i}`,
      date: `${day}/${month}/2025`,
      drawName,
      gagnants,
      ...(machine ? { machine } : {}),
    });
  }
  return draws;
}

describe("Oracle Base (Déterministe & XAP) — Overhaul OOS, Matrice & Gouvernance", () => {
  const sikaHistory = buildIsolatedDrawHistory("SIKA", 36, true);
  const fortuneHistory = buildIsolatedDrawHistory("FORTUNE THURSDAY", 36, false);
  const baseWeights = getDefaultWeights();

  it("évalue Oracle Base en Walk-Forward OOS de manière 100% déterministe et causale contre H0", async () => {
    const epiWeights = {
      ...baseWeights,
      [AlgoKey.SPECTRAL]: (baseWeights[AlgoKey.SPECTRAL] || 0.05) * 1.4,
      [AlgoKey.MARKOV]: (baseWeights[AlgoKey.MARKOV] || 0.05) * 1.3,
    };

    const res1 = await evaluateOracleBaseWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      weights: baseWeights,
      temporalDepth: 25,
      quantumMode: false,
      epigenomeWeights: epiWeights,
      depth: 8,
    });
    const res2 = await evaluateOracleBaseWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      weights: baseWeights,
      temporalDepth: 25,
      quantumMode: false,
      epigenomeWeights: epiWeights,
      depth: 8,
    });

    expect(res1.activeMetrics.evaluatedDraws).toBe(8);
    expect(res1.uniformPriorMetrics.evaluatedDraws).toBe(8);
    expect(res1.epigenomeMetrics?.evaluatedDraws).toBe(8);
    expect(res1.activeMetrics.expectedHitsNull).toBeCloseTo(
      NULL_EXPECTED_HITS_TOP5,
      3
    );
    expect(res1.activeMetrics.brierNull).toBeCloseTo(NULL_BRIER_5_90, 4);
    expect(res1).toEqual(res2);

    for (const step of res1.activeMetrics.steps) {
      expect(step.predicted).toHaveLength(5);
      for (const n of step.predicted) {
        expect(Number.isInteger(n)).toBe(true);
        expect(n).toBeGreaterThanOrEqual(1);
        expect(n).toBeLessThanOrEqual(90);
      }
      expect(step.actual).toHaveLength(5);
      expect(step.brierStep).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(step.hurstStep)).toBe(true);
    }
  });

  it("applique la relaxation thermique Quantique et force machine_transfer = 0 pour FORTUNE THURSDAY", async () => {
    const skewed = {
      ...baseWeights,
      [AlgoKey.SPECTRAL]: 0.5,
      [AlgoKey.MACHINE_TRANSFER]: 0.2,
    };

    const relaxed = applyQuantumWeightRelaxation(skewed, 1.2, false);
    expect(relaxed[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    // La relaxation augmente l'uniformité (réduit le pic dominant vs poids brut normalisé)
    expect(relaxed[AlgoKey.SPECTRAL]).toBeLessThan(0.5);

    const fortuneOos = await evaluateOracleBaseWalkForwardOos({
      drawName: "FORTUNE THURSDAY",
      history: fortuneHistory,
      weights: skewed,
      quantumMode: true,
      resolvedNoiseLevel: 1.0,
      depth: 6,
    });

    expect(fortuneOos.effectiveWeights[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    expect(fortuneOos.activeMetrics.evaluatedDraws).toBe(6);
  });

  it("construit la matrice 15×12 Numéro × Canal sans canaux retirés et avec intensités bornées", () => {
    const mockPred: Prediction = {
      drawName: "SIKA",
      timestamp: 1764590400000,
      suggestedNumbers: [7, 14, 28, 42, 63],
      candidates: [3, 9, 19, 25, 34, 48, 55, 67, 74, 81, 88],
      confidence: 62,
      analysis: "Test XAP",
      breakdown: {
        7: {
          [AlgoKey.SPECTRAL]: 84,
          [AlgoKey.MARKOV]: 72,
          [AlgoKey.GAPS]: 61,
        },
        14: {
          [AlgoKey.SPECTRAL]: 42,
          [AlgoKey.MARKOV]: 68,
          [AlgoKey.GAPS]: 55,
        },
      },
    };

    const matrix = buildOracleNumberChannelMatrix(mockPred, baseWeights, undefined, 15, 12);

    expect(matrix.numbers.length).toBeLessThanOrEqual(15);
    expect(matrix.numbers.slice(0, 5).map((n) => n.role)).toEqual([
      "MAP",
      "MAP",
      "MAP",
      "MAP",
      "MAP",
    ]);
    expect(matrix.channels.length).toBeGreaterThan(0);
    expect(matrix.channels.length).toBeLessThanOrEqual(12);
    for (const ch of matrix.channels) {
      expect(RETIRED_ALGO_WEIGHT_KEYS.has(ch.key as AlgoKey)).toBe(false);
    }
    expect(matrix.cells).toHaveLength(matrix.numbers.length);
    for (const row of matrix.cells) {
      expect(row).toHaveLength(matrix.channels.length);
      for (const cell of row) {
        expect(cell.intensity).toBeGreaterThanOrEqual(0);
        expect(cell.intensity).toBeLessThanOrEqual(1);
        expect(Number.isFinite(cell.shapleyPct)).toBe(true);
      }
    }
  });

  it("garantit la pureté architecturale : zéro saveAlgoWeights, zéro useNexusStore dans validators, zéro Math.random", () => {
    const uiAndHookFiles = [
      "src/components/tabs/PredictionTab.tsx",
      "src/hooks/usePredictionGenerator.ts",
      "src/components/prediction/OracleScenarioMatrixDeck.tsx",
      "src/components/prediction/PredictionVectorPortfolio.tsx",
      "src/components/prediction/XAPTransparencyPanel.tsx",
      "src/components/prediction/PredictionFeatureLab.tsx",
      "src/components/prediction/PredictiveCalibrationAnalyticsDashboard.tsx",
      "src/components/NeuralHeatmapGrid.tsx",
      "src/components/ExplainabilityDrawer.tsx",
    ];

    for (const rel of uiAndHookFiles) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      expect(content).not.toContain("saveAlgoWeights");
      expect(content).not.toMatch(/\bMath\.random\s*\(/);
    }

    const validatorsContent = fs.readFileSync(
      path.resolve(process.cwd(), "src/services/backtest/moduleOosValidators.ts"),
      "utf8"
    );
    expect(validatorsContent).not.toContain("useNexusStore");
    expect(validatorsContent).not.toMatch(/\bMath\.random\s*\(/);
  });
});

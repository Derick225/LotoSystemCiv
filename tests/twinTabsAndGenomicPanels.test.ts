import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { DrawResult } from "../src/types";
import { getDefaultWeights } from "../src/services/prediction/weightsManager";
import { NULL_BRIER_5_90, NULL_EXPECTED_HITS_TOP5 } from "../src/services/backtest/oosBenchmarkContract";
import {
  CLUSTER_KINDS,
  buildMachineTransferInteractiveMatrix,
  buildOrchestrationLinkMatrix,
  buildPoolPairCoverageMatrix,
  classifyNumbersIntoClustersDeterministic,
  computeClusterTransitionMatrix,
  evaluateClusteringWalkForwardOos,
  evaluateCombinationsWalkForwardOos,
  evaluateDriftCalibrationWalkForwardOos,
  evaluateFusionWalkForwardOos,
  evaluateMachineTransferWalkForwardOos,
  evaluateOrchestrationWalkForwardOos,
} from "../src/services/backtest/moduleOosValidators";

function buildDeterministicDraws(
  drawName: string,
  count: number,
  includeMachine: boolean,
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
    const month = String(((Math.floor(i / 28) % 12) + 1)).padStart(2, "0");
    draws.push({
      id: `sim_${drawName}_${i}`,
      date: `${day}/${month}/2025`,
      drawName,
      gagnants,
      ...(machine ? { machine } : {}),
    });
  }
  return draws;
}

describe("Twin Tabs & Genomic Panels — Validateurs OOS & Matrices", () => {
  const sikaHistory = buildDeterministicDraws("SIKA", 40, true);
  const fortuneHistory = buildDeterministicDraws("FORTUNE THURSDAY", 40, false);
  const baseWeights = getDefaultWeights();

  it("évalue Orchestration en Walk-Forward OOS de manière déterministe et contre H0", () => {
    const res1 = evaluateOrchestrationWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      weights: baseWeights,
      depth: 12,
    });
    const res2 = evaluateOrchestrationWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      weights: baseWeights,
      depth: 12,
    });

    expect(res1.evaluatedDraws).toBe(12);
    expect(res1).toEqual(res2);
    expect(res1.expectedHitsNull).toBeCloseTo(NULL_EXPECTED_HITS_TOP5, 4);
    expect(res1.brierNull).toBeCloseTo(NULL_BRIER_5_90, 4);
    expect(Number.isFinite(res1.hitLift)).toBe(true);
    expect(Number.isFinite(res1.brierSkillPct)).toBe(true);

    const matrix = buildOrchestrationLinkMatrix(
      sikaHistory[0].gagnants,
      [
        { number: sikaHistory[0].gagnants[0], score: 82 },
        { number: 91 - sikaHistory[0].gagnants[0], score: 75 },
        { number: Math.min(90, sikaHistory[0].gagnants[1] + 1), score: 70 },
      ],
      undefined,
      sikaHistory,
    );
    expect(matrix.sources.length).toBe(5);
    expect(matrix.targets.length).toBe(3);
    expect(matrix.cells[0][0].linkType).toBe("Inertie");
    expect(matrix.cells[0][1].linkType).toBe("Miroir");
  });

  it("évalue Combinaisons (3 stratégies) et construit une matrice de couverture symétrique", () => {
    const combo = evaluateCombinationsWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      weights: baseWeights,
      poolSize: 7,
      guarantee: 3,
      depth: 8,
    });

    expect(combo.metricsByStrategy.nexus_simplex.evaluatedDraws).toBe(8);
    expect(combo.metricsByStrategy.entropy_optimal.evaluatedDraws).toBe(8);
    expect(combo.metricsByStrategy.reduced.evaluatedDraws).toBe(8);
    expect(combo.meanTicketsByStrategy.nexus_simplex).toBeGreaterThan(0);

    const pool = [5, 12, 23, 34, 45, 56];
    const tickets = [
      { numbers: [5, 12, 23, 34, 45] },
      { numbers: [5, 12, 23, 34, 56] },
    ];
    const cov = buildPoolPairCoverageMatrix(pool, tickets);
    expect(cov.pool).toEqual(pool);
    expect(cov.counts[0][1]).toBe(2);
    expect(cov.counts[1][0]).toBe(2);
    expect(cov.counts[4][5]).toBe(0);
    expect(cov.totalPossiblePairs).toBe(15);
    expect(cov.coveredPairsCount).toBe(14);
  });

  it("évalue Clustering en OOS et normalise chaque ligne de la matrice Markov 4×4 à ~100%", () => {
    const members = classifyNumbersIntoClustersDeterministic(sikaHistory);
    expect(members.length).toBe(90);

    const trans = computeClusterTransitionMatrix("SIKA", sikaHistory, 15);
    expect(trans.evaluatedSteps).toBe(15);
    for (const from of CLUSTER_KINDS) {
      const rowSum = CLUSTER_KINDS.reduce(
        (acc, to) => acc + trans.cells[from][to].probabilityPct,
        0,
      );
      if (rowSum > 0) {
        expect(rowSum).toBeGreaterThan(99.5);
        expect(rowSum).toBeLessThan(100.5);
      }
    }

    const cluOos = evaluateClusteringWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      depth: 12,
    });
    expect(cluOos.rankedClusters.length).toBe(4);
    expect(cluOos.rankedClusters[0].metrics.evaluatedDraws).toBe(12);
  });

  it("respecte le verrou sans-machine sur FORTUNE THURSDAY et évalue SIKA avec matrice L1/L2/L3+", () => {
    const fortuneMatrix = buildMachineTransferInteractiveMatrix(
      "FORTUNE THURSDAY",
      fortuneHistory,
    );
    const fortuneOos = evaluateMachineTransferWalkForwardOos({
      drawName: "FORTUNE THURSDAY",
      history: fortuneHistory,
      depth: 12,
    });
    expect(fortuneMatrix.hasMachineData).toBe(false);
    expect(fortuneOos.hasMachineData).toBe(false);
    expect(fortuneOos.metrics.evaluatedDraws).toBe(0);

    const sikaMatrix = buildMachineTransferInteractiveMatrix("SIKA", sikaHistory);
    const sikaOos = evaluateMachineTransferWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      depth: 12,
    });
    expect(sikaMatrix.hasMachineData).toBe(true);
    expect(sikaMatrix.machineNumbers.length).toBeGreaterThan(0);
    expect(sikaMatrix.winnerCandidates.length).toBe(10);
    expect(sikaOos.hasMachineData).toBe(true);
    expect(sikaOos.metrics.evaluatedDraws).toBe(12);
  });

  it("évalue Fusion Tripartite et Prévisualisation Dérive ADN en OOS sans mutation globale", () => {
    const fusionOos = evaluateFusionWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      weights: baseWeights,
      biases: { logic: 1.0, physics: 1.2, intuition: 0.9 },
      fusionMethod: "quantum_bayesian",
      depth: 10,
    });
    expect(fusionOos.evaluatedDraws).toBe(10);
    expect(Number.isFinite(fusionOos.brierSkillPct)).toBe(true);

    const driftPreview = evaluateDriftCalibrationWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      baselineWeights: baseWeights,
      calibratedWeights: baseWeights,
      epigenomeWeights: baseWeights,
      depth: 10,
    });
    expect(driftPreview.baselineMetrics.evaluatedDraws).toBe(10);
    expect(driftPreview.hitLiftDelta).toBe(0);
    expect(driftPreview.brierSkillDeltaPct).toBe(0);
  });

  it("préserve la gouvernance transactionnelle : aucun saveAlgoWeights dans les panneaux admin/génomiques", () => {
    const files = [
      "src/components/admin/ModelFusionPanel.tsx",
      "src/components/admin/DnaPerformanceDriftPanel.tsx",
      "src/components/genomic/DnaGeneSequencerPanel.tsx",
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), "utf-8");
      expect(content.includes("saveAlgoWeights")).toBe(false);
    }
  });
});

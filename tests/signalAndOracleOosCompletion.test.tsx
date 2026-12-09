import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { DrawResult } from "../src/types";
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from "../src/shared/prediction.types";
import { getDefaultWeights } from "../src/services/prediction/weightsManager";
import { DEFAULT_INERTIA_CALIBRATION } from "../src/services/prediction/systemInertiaEngine";
import {
  aggregateOosBenchmarkMetrics,
  NULL_BRIER_5_90,
  NULL_EXPECTED_HITS_TOP5,
} from "../src/services/backtest/oosBenchmarkContract";
import {
  evaluateIaNeuroVectorWalkForwardOos,
  evaluateInertiaCyberneticWalkForwardOos,
  evaluateInterDrawWalkForwardOos,
  evaluateNeuralGraphWalkForwardOos,
  evaluateSignalDomainWalkForwardOos,
  type SignalOosDomain,
} from "../src/services/backtest/moduleOosValidators";
import { SignalOosBenchmarkPanel } from "../src/components/tabs/backtest/SignalOosBenchmarkPanel";
import { OosBenchmarkContractStrip } from "../src/components/tabs/backtest/OosBenchmarkContractStrip";
import { ToastProvider } from "../src/components/ui/Toast";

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

describe("Complétion OOS · Oracle 3ème Pilier, Signaux, Topologie & Pureté Console", () => {
  const sikaHistory = buildIsolatedDrawHistory("SIKA", 34, true);
  const fortuneHistory = buildIsolatedDrawHistory("FORTUNE THURSDAY", 34, false);
  const baseWeights = getDefaultWeights();

  it("évalue IA Neuro-Vector HPC en Walk-Forward OOS de manière déterministe et respecte FORTUNE THURSDAY sans machine", async () => {
    const epiWeights = {
      ...baseWeights,
      [AlgoKey.ECHO_STATE]: (baseWeights[AlgoKey.ECHO_STATE] || 0.04) * 1.5,
      [AlgoKey.BAYES]: (baseWeights[AlgoKey.BAYES] || 0.04) * 1.3,
    };

    const res1 = await evaluateIaNeuroVectorWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      weights: baseWeights,
      temporalDepth: 25,
      epigenomeWeights: epiWeights,
      depth: 6,
    });
    const res2 = await evaluateIaNeuroVectorWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      weights: baseWeights,
      temporalDepth: 25,
      epigenomeWeights: epiWeights,
      depth: 6,
    });

    expect(res1).toEqual(res2);
    expect(res1.activeMetrics.evaluatedDraws).toBe(6);
    expect(res1.uniformPriorMetrics.evaluatedDraws).toBe(6);
    expect(res1.epigenomeMetrics?.evaluatedDraws).toBe(6);
    expect(res1.activeMetrics.expectedHitsNull).toBeCloseTo(NULL_EXPECTED_HITS_TOP5, 3);
    expect(res1.activeMetrics.brierNull).toBeCloseTo(NULL_BRIER_5_90, 4);

    for (const step of res1.activeMetrics.steps) {
      expect(step.predicted).toHaveLength(5);
      for (const n of step.predicted) {
        expect(Number.isInteger(n)).toBe(true);
        expect(n).toBeGreaterThanOrEqual(1);
        expect(n).toBeLessThanOrEqual(90);
      }
    }

    const fortuneRes = await evaluateIaNeuroVectorWalkForwardOos({
      drawName: "FORTUNE THURSDAY",
      history: fortuneHistory,
      weights: { ...baseWeights, [AlgoKey.MACHINE_TRANSFER]: 0.25 },
      depth: 5,
    });
    expect(fortuneRes.effectiveWeights[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    expect(fortuneRes.activeMetrics.evaluatedDraws).toBe(5);
  });

  it("évalue l'Inertie & Hyperparamètres en Walk-Forward OOS avec sensibilité déterministe aux modificateurs", async () => {
    const resA1 = await evaluateInertiaCyberneticWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      modifiers: DEFAULT_INERTIA_CALIBRATION,
      weights: baseWeights,
      depth: 6,
    });
    const resA2 = await evaluateInertiaCyberneticWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      modifiers: DEFAULT_INERTIA_CALIBRATION,
      weights: baseWeights,
      depth: 6,
    });
    const resB = await evaluateInertiaCyberneticWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      modifiers: {
        ...DEFAULT_INERTIA_CALIBRATION,
        dampingRatio: 0.25,
        viscosityGain: 1.9,
        massGain: 1.4,
        jaccardGain: 1.6,
      },
      weights: baseWeights,
      depth: 6,
    });

    expect(resA1).toEqual(resA2);
    expect(resA1.activeMetrics.evaluatedDraws).toBe(6);
    expect(resA1.uniformPriorMetrics.evaluatedDraws).toBe(6);
    expect(resA1.activeMetrics.steps).toHaveLength(6);
    expect(Number.isFinite(resB.hitLiftDeltaVsPrior)).toBe(true);
    expect(Number.isFinite(resB.brierSkillDeltaVsPriorPct)).toBe(true);
  });

  it("évalue Inter-Tirages et Graphe Neuronal d'Affinité en Walk-Forward OOS déterministe", async () => {
    const inter1 = await evaluateInterDrawWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      weights: baseWeights,
      depth: 6,
    });
    const inter2 = await evaluateInterDrawWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      weights: baseWeights,
      depth: 6,
    });
    expect(inter1).toEqual(inter2);
    expect(inter1.activeMetrics.evaluatedDraws).toBe(6);
    expect(inter1.effectiveWeights[AlgoKey.INTER_DRAW_RESONANCE]).toBeGreaterThan(0);

    const graph1 = await evaluateNeuralGraphWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      weights: baseWeights,
      depth: 6,
    });
    const graph2 = await evaluateNeuralGraphWalkForwardOos({
      drawName: "SIKA",
      history: sikaHistory,
      weights: baseWeights,
      depth: 6,
    });
    expect(graph1).toEqual(graph2);
    expect(graph1.activeMetrics.evaluatedDraws).toBe(6);
    expect(graph1.effectiveWeights[AlgoKey.NETWORK_CORRELATION]).toBeGreaterThan(0);
  });

  it("couvre les 5 domaines Signaux & Topologie (patterns, gaps, spectral, fractal, spatial) en OOS déterministe", async () => {
    const domains: Array<Exclude<SignalOosDomain, "interdraw" | "neural_graph">> = [
      "patterns",
      "gaps",
      "spectral",
      "fractal",
      "spatial",
    ];

    for (const domain of domains) {
      const r1 = await evaluateSignalDomainWalkForwardOos({
        domain,
        drawName: "FORTUNE THURSDAY",
        history: fortuneHistory,
        weights: { ...baseWeights, [AlgoKey.MACHINE_TRANSFER]: 0.3 },
        temporalDepth: 25,
        depth: 5,
      });
      const r2 = await evaluateSignalDomainWalkForwardOos({
        domain,
        drawName: "FORTUNE THURSDAY",
        history: fortuneHistory,
        weights: { ...baseWeights, [AlgoKey.MACHINE_TRANSFER]: 0.3 },
        temporalDepth: 25,
        depth: 5,
      });

      expect(r1).toEqual(r2);
      expect(r1.activeMetrics.evaluatedDraws).toBe(5);
      expect(r1.effectiveWeights[AlgoKey.MACHINE_TRANSFER]).toBe(0);
      for (const k of RETIRED_ALGO_WEIGHT_KEYS) {
        expect(r1.effectiveWeights[k] || 0).toBe(0);
      }
    }
  });

  it("rend SignalOosBenchmarkPanel et OosBenchmarkContractStrip en HTML statique sans erreur React", () => {
    const panelHtml = renderToStaticMarkup(
      <ToastProvider>
        <SignalOosBenchmarkPanel
          drawName="SIKA"
          domain="spectral"
          title="Audit Walk-Forward · Spectre FFT & Ondelettes Continues (CWT)"
          subtitle="Comparaison OOS contre H₀ uniforme."
          strategySlug="SPECTRAL_CWT_OOS"
        />
      </ToastProvider>
    );

    expect(panelHtml).toContain("Audit Causal Hors Échantillon");
    expect(panelHtml).toContain("Spectre FFT &amp; Ondelettes");
    expect(panelHtml).toContain("10T");
    expect(panelHtml).toContain("20T");
    expect(panelHtml).toContain("30T");
    expect(panelHtml).toContain("Lancer Audit OOS");

    const sampleMetrics = aggregateOosBenchmarkMetrics([
      {
        stepIndex: 1,
        drawDate: "01/05/2025",
        predicted: [5, 12, 23, 44, 71],
        actual: [5, 19, 31, 44, 80],
        hits: [5, 44],
        hitCount: 2,
        brierStep: 0.0512,
        nullBrierStep: NULL_BRIER_5_90,
        topologicalLoss: 1.4,
        hurstStep: 0.512,
        entropyStep: 0.94,
      },
    ]);

    const stripHtml = renderToStaticMarkup(
      <OosBenchmarkContractStrip
        metrics={sampleMetrics}
        baselineMetrics={sampleMetrics}
        title="Validation Walk-Forward · Test UI"
        sourceLabel="Spectre FFT"
        onSaveScenario={() => {}}
        onExportJSON={() => {}}
        onExportPDF={() => {}}
        onOpenWhatIf={() => {}}
      />
    );

    expect(stripHtml).toContain("CONTRAT OOS UNIFIÉ");
    expect(stripHtml).toContain("Validation Walk-Forward · Test UI");
    expect(stripHtml).toContain("Sauver Scénario");
    expect(stripHtml).toContain("JSON");
    expect(stripHtml).toContain("PDF");
    expect(stripHtml).toContain("What-If");
  });

  it("garantit la pureté console & zéro anti-pattern sur tous les composants modernisés", () => {
    const purifiedComponents = [
      "src/components/tabs/IAPredictionTab.tsx",
      "src/components/tabs/iaPrediction/IAPredictionBacktestPanel.tsx",
      "src/components/tabs/iaPrediction/IAPredictionInferencePanel.tsx",
      "src/components/tabs/iaPrediction/IAPredictionForensicLogPanel.tsx",
      "src/components/tabs/InertiaOptimizerTab.tsx",
      "src/components/tabs/SpectralTab.tsx",
      "src/components/tabs/FractalTab.tsx",
      "src/components/tabs/SpatialTab.tsx",
      "src/components/tabs/PatternDiscoveryTab.tsx",
      "src/components/tabs/GapPatternTab.tsx",
      "src/components/tabs/InterDrawRelationsTab.tsx",
      "src/components/tabs/NeuralArchitectureTab.tsx",
      "src/components/tabs/backtest/SignalOosBenchmarkPanel.tsx",
      "src/components/interdraw/InterDrawNetworkMatrixView.tsx",
      "src/components/interdraw/InterDrawCooccurrenceView.tsx",
    ];

    for (const rel of purifiedComponents) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      expect(content).not.toContain("saveAlgoWeights");
      expect(content).not.toMatch(/\bMath\.random\s*\(/);
      expect(content).not.toContain("animate-pulse");
      expect(content).not.toContain("animate-bounce");
      expect(content).not.toMatch(/\b(?:slate-850|slate-250|indigo-250|emerald-550|rose-350)\b/);
    }
  });
});

import { describe, it, expect } from "vitest";
import {
  DEFAULT_UNIFIED_ENGINE_CONFIG,
  postureToForcedOutsiderCount,
  resolveUnifiedEngineConfig,
  toEngineOutsiderQuota,
} from "../src/services/prediction/engineConfig";
import { useNexusStore } from "../src/store/useNexusStore";
import { saveFeatureFlags } from "../src/services/prediction/featureFlags";
import {
  generateMasterPredictionCore,
  refinalizePredictionSelection,
} from "../src/services/prediction/predictionFacade";
import { verifyPredictionDnaGeneIntegrity } from "../src/components/NexusEngine";
import { AlgoKey, DEFAULT_ALGO_WEIGHTS } from "../src/shared/prediction.types";
import type { AlgoWeights, DrawResult, Prediction } from "../src/types";

const buildHistory = (
  drawName: string,
  count: number,
  includeMachine: boolean,
): DrawResult[] => {
  const history: DrawResult[] = [];
  for (let i = 0; i < count; i++) {
    const nums = new Set<number>();
    let step = 0;
    while (nums.size < 5) {
      nums.add(((i * 13 + step * 19 + 5) % 90) + 1);
      step++;
    }
    const gagnants = Array.from(nums).sort((a, b) => a - b);
    const machine = includeMachine
      ? Array.from({ length: 5 }, (_, mIdx) => ((i * 7 + mIdx * 11 + 2) % 90) + 1)
      : undefined;
    const day = ((i % 28) + 1).toString().padStart(2, "0");
    const month = ((Math.floor(i / 28) % 12) + 1).toString().padStart(2, "0");
    history.push({
      id: `${drawName.toLowerCase().replace(/\s+/g, "_")}_${i}`,
      drawName,
      date: `${day}/${month}/2025`,
      gagnants,
      ...(machine ? { machine } : {}),
    });
  }
  return history;
};

describe("Unification des paramètres d'inférence et cycle de vie de la prédiction active", () => {
  it("prend en charge l'option Auto (null) et synchronise posture stratégique / adversarialMode dans le store", async () => {
    expect(postureToForcedOutsiderCount("auto")).toBeNull();
    expect(postureToForcedOutsiderCount("safe")).toBe(0);
    expect(postureToForcedOutsiderCount("balance")).toBe(1);
    expect(postureToForcedOutsiderCount("growth")).toBe(2);
    expect(toEngineOutsiderQuota(null)).toBeUndefined();
    expect(toEngineOutsiderQuota(2)).toBe(2);

    const resolved = resolveUnifiedEngineConfig(
      { forcedOutsiderCount: null, adversarialMode: true, temporalDepth: 45 },
      DEFAULT_UNIFIED_ENGINE_CONFIG,
    );
    expect(resolved.forcedOutsiderCount).toBeNull();
    expect(resolved.adversarialMode).toBe(true);
    expect(resolved.temporalDepth).toBe(45);

    const store = useNexusStore.getState();
    store.setStrategicPosture("auto");
    expect(useNexusStore.getState().activeStrategicPosture).toBe("auto");
    expect(useNexusStore.getState().forcedOutsiderCount).toBeNull();

    store.setForcedOutsiderCount(2);
    expect(useNexusStore.getState().activeStrategicPosture).toBe("growth");
    expect(useNexusStore.getState().forcedOutsiderCount).toBe(2);

    store.setForcedOutsiderCount(null);
    expect(useNexusStore.getState().activeStrategicPosture).toBe("auto");
    expect(useNexusStore.getState().forcedOutsiderCount).toBeNull();

    await saveFeatureFlags({ adversarialMode: true });
    expect(useNexusStore.getState().adversarialMode).toBe(true);

    await saveFeatureFlags({ adversarialMode: false });
    expect(useNexusStore.getState().adversarialMode).toBe(false);
  });

  it("enrichit et isole lastPrediction via setActivePrediction (sourceModule & sourceLabel)", () => {
    const store = useNexusStore.getState();
    store.setDrawName("National");

    const pred: Prediction = {
      drawName: "National",
      suggestedNumbers: [3, 14, 27, 52, 78],
      candidates: [8, 19, 44],
      confidence: 68,
      analysis: "Test actif",
      breakdown: {},
      timestamp: Date.now(),
    };

    store.setActivePrediction(pred, {
      sourceModule: "ia_hybride",
      sourceLabel: "IA Hybride HPC",
    });

    const stored = useNexusStore.getState().lastPrediction;
    expect(stored?.sourceModule).toBe("ia_hybride");
    expect(stored?.sourceLabel).toBe("IA Hybride HPC");
    expect(stored?.drawName).toBe("National");

    // Rejette une écriture provenant d'un autre tirage
    store.setActivePrediction(
      { ...pred, drawName: "Espoir", suggestedNumbers: [1, 2, 3, 4, 5] },
      { sourceModule: "orchestration" },
    );
    expect(useNexusStore.getState().lastPrediction?.drawName).toBe("National");
    expect(useNexusStore.getState().lastPrediction?.suggestedNumbers).toEqual([
      3, 14, 27, 52, 78,
    ]);
  });

  it("valide dans NexusEngine une prédiction produite avec adversarialMode=true et forcedOutsiderCount=2 sans faux écart", async () => {
    const drawName = "National";
    const history = buildHistory(drawName, 20, true);
    const weights: AlgoWeights = { ...DEFAULT_ALGO_WEIGHTS };

    const pred = await generateMasterPredictionCore(
      drawName,
      history,
      20,
      weights,
      undefined,
      undefined,
      true,
      true,
      2,
      true,
      true,
      undefined,
      undefined,
      "hybrid_inference",
    );

    expect(pred.appliedInferenceConfig?.adversarialMode).toBe(true);
    expect(pred.appliedInferenceConfig?.forcedOutsiderCount).toBe(2);
    expect(pred.appliedInferenceConfig?.isForensicOptimized).toBe(true);
    expect(pred.appliedInferenceConfig?.useSpatioTemporalHawkes).toBe(true);

    // Même si l'appelant d'audit passe des paramètres différents, appliedInferenceConfig prime
    const report = await verifyPredictionDnaGeneIntegrity({
      prediction: pred,
      drawName,
      history,
      weights,
      temporalDepth: 12,
      adversarialMode: false,
      forcedOutsiderCount: 0,
      isForensicOptimized: false,
      useSpatioTemporalHawkes: false,
      predictionStrategy: "optimal_selection",
      skipTraining: true,
      recomputeBaseline: true,
    });

    expect(report.valid).toBe(true);
    expect(report.status).toBe("VERIFIED");
    expect(report.discrepancyReasons).toEqual([]);
  });

  it("recalibre intégralement les métriques d'un ticket réassemblé via refinalizePredictionSelection et respecte l'audit d'intégrité", async () => {
    const drawName = "Fortune Thursday";
    const history = buildHistory(drawName, 22, false);
    const weights: AlgoWeights = { ...DEFAULT_ALGO_WEIGHTS };

    const basePred = await generateMasterPredictionCore(
      drawName,
      history,
      22,
      weights,
      undefined,
      undefined,
      true,
      false,
      1,
      false,
      true,
      undefined,
      undefined,
      "optimal_selection",
    );

    const customSelection = [4, 19, 37, 61, 84];
    const refinalized = await refinalizePredictionSelection({
      drawName,
      history,
      selection: customSelection,
      basePrediction: basePred,
      weights,
      config: {
        temporalDepth: 22,
        isForensicOptimized: false,
        useSpatioTemporalHawkes: true,
        adversarialMode: false,
        forcedOutsiderCount: 1,
      },
      sourceModule: "orchestration",
      sourceLabel: "Orchestration Harmonique",
    });

    expect(refinalized.suggestedNumbers).toEqual(customSelection);
    expect(refinalized.sourceModule).toBe("orchestration");
    expect(refinalized.sourceLabel).toBe("Orchestration Harmonique");
    expect(refinalized.appliedInferenceConfig?.temporalDepth).toBe(22);
    expect(typeof refinalized.confidence).toBe("number");
    expect(typeof refinalized.expectedLift).toBe("number");
    expect(typeof refinalized.stabilityScore).toBe("number");
    expect(typeof refinalized.realityAlignment).toBe("number");
    expect(refinalized.diversityMetrics).toBeDefined();
    expect(refinalized.explainabilityData).toBeDefined();

    // Simplexe 5/90 intact : sum(p_n) == 5.0
    const probSum = Object.values(refinalized.numberProbabilities || {}).reduce(
      (acc, v) => acc + v,
      0,
    );
    expect(Math.abs(probSum - 5.0)).toBeLessThan(1e-3);

    // Chaque numéro du ticket possède sa décomposition et son explication
    for (const n of customSelection) {
      expect(refinalized.breakdown?.[n]).toBeDefined();
      expect(refinalized.explainabilityData?.[n]).toBeDefined();
    }

    // L'audit d'intégrité accepte la prédiction dérivée sans faux écart de checksum
    const okReport = await verifyPredictionDnaGeneIntegrity({
      prediction: refinalized,
      drawName,
      history,
      weights,
      recomputeBaseline: true,
    });
    expect(okReport.valid).toBe(true);
    expect(okReport.discrepancyReasons).toEqual([]);

    // L'audit continue de bloquer une violation d'invariant sur un module dérivé
    const badDerived: Prediction = {
      ...refinalized,
      walkForwardCalibration: refinalized.walkForwardCalibration
        ? {
            ...refinalized.walkForwardCalibration,
            channelWeights: {
              ...(refinalized.walkForwardCalibration.channelWeights || {}),
              [AlgoKey.MACHINE_TRANSFER]: 0.15,
            },
          }
        : undefined,
    };
    const badReport = await verifyPredictionDnaGeneIntegrity({
      prediction: badDerived,
      drawName,
      history,
      weights,
    });
    expect(badReport.valid).toBe(false);
    expect(badReport.status).toBe("INVARIANT_VIOLATION");
  });
});

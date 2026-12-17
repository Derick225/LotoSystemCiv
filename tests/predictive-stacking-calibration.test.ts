import { describe, it, expect } from "vitest";
import {
  ALGO_TO_OOF_CHANNEL_MAP,
  applyOofChannelWeightsToAlgoWeights,
  buildPriorChannelWeights,
  computeStackedChannelWeightsHpc,
  computeWalkForwardCalibrationHpc,
  initializeLotoEngineWasm,
  OOF_CHANNEL_NAMES,
  CalibrationReportHpc,
} from "../src/services/wasm/lotoEngineBridge";
import {
  fuseChannelsLogLinearSimplex,
  calculateScores,
  precomputeScoringStepData,
  scoreFromPrecomputedStep,
} from "../src/services/prediction/scoringEngine";
import {
  calculateMicroDNAPerNumber,
  computeMicroDnaSpectralPowers,
  createMicroDnaContext,
} from "../src/services/prediction/microDnaService";
import {
  applyDeterministicMicroSgd,
  clearMicroSgdStepCache,
} from "../src/services/prediction/microSgd";
import {
  clearAlgoEmpiricalProofCache,
  evaluateAlgoEmpiricalProof,
} from "../src/services/prediction/weightsManager";
import {
  calibrateAndShrinkBeforeSelection,
  evaluatePredictionStability,
  blendRankingScoresWithCalibratedProbability,
} from "../src/services/prediction/predictionFinalize";
import {
  buildPredictionRequestContext,
  computeAdvancedMetricsBundle,
  rescoreWithAdjustments,
  runLocalPredictionPipeline,
  scorePredictionNumbers,
} from "../src/services/prediction/predictionOrchestratorCore";
import { resolveForensicAdjustments } from "../src/services/prediction/forensicAdjustments";
import { AlgoKey, DEFAULT_ALGO_WEIGHTS, AlgoWeights } from "../src/shared/prediction.types";
import { ExtractedFeatures } from "../src/services/prediction/featureExtractor";
import { EnhancedMetrics } from "../src/services/prediction/metrics.types";
import { DrawResult } from "../src/types";

describe("Stacking Dense des 18 Canaux & Simplexe Bayésien (AGENTS.md)", () => {
  it("fusionne le ranking brut avec les marginals calibrés selon la preuve empirique", () => {
    const scored = [
      { num: 7, score: 80, breakdown: {} as any },
      { num: 14, score: 70, breakdown: {} as any },
      { num: 21, score: 60, breakdown: {} as any },
      { num: 28, score: 50, breakdown: {} as any },
    ];
    const probabilities = new Array<number>(90).fill(5 / 90);
    probabilities[6] = 0.2;
    probabilities[13] = 0.1;

    const neutral = blendRankingScoresWithCalibratedProbability(scored, probabilities, 0);
    expect(neutral.map((item) => item.score)).toEqual([80, 70, 60, 50]);

    const calibrated = blendRankingScoresWithCalibratedProbability(scored, probabilities, 1);
    expect(calibrated[0].num).toBe(7);
    expect(calibrated[0].score).not.toBe(80);
    expect(calibrated.every((item) => Number.isFinite(item.score))).toBe(true);

    const repeated = blendRankingScoresWithCalibratedProbability(scored, probabilities, 1);
    expect(repeated.map((item) => [item.num, item.score])).toEqual(
      calibrated.map((item) => [item.num, item.score])
    );
  });

  it("garantit la convergence stricte sur le simplexe (Sum w_k = 1.0 et w_k >= 0)", () => {
    const numChannels = 18;
    const numSamples = 20;
    const stride = 91;

    // Simulation déterministe d'échantillons OOF et de cibles
    const oofFlat = new Float64Array(numSamples * numChannels * stride);
    const targetsFlat = new Float64Array(numSamples * stride);

    for (let s = 0; s < numSamples; s++) {
      // 5 numéros gagnants par tirage
      for (let w = 1; w <= 5; w++) {
        const winningNum = ((s * 7 + w * 13) % 90) + 1;
        targetsFlat[s * stride + winningNum] = 1.0;
      }

      for (let k = 0; k < numChannels; k++) {
        const kBase = s * numChannels * stride + k * stride;
        for (let n = 1; n <= 90; n++) {
          // Score continu centré autour de 5.0 / 90.0
          const signal = targetsFlat[s * stride + n] === 1.0 ? 0.08 : 0.04;
          oofFlat[kBase + n] = signal + ((n % 5) * 0.002);
        }
      }
    }

    const weights = computeStackedChannelWeightsHpc(oofFlat, targetsFlat, numChannels, numSamples);

    expect(weights.length).toBe(numChannels);

    let sum = 0;
    for (let k = 0; k < numChannels; k++) {
      expect(weights[k]).toBeGreaterThanOrEqual(0.0);
      expect(Number.isFinite(weights[k])).toBe(true);
      sum += weights[k];
    }

    // Conservation de la masse probabiliste sur le simplexe à 1e-6 près
    expect(Math.abs(sum - 1.0)).toBeLessThan(1e-5);
  });

  it("garantit que la fusion log-linéaire projette exactement sur le simplexe marginal (Sum p_n = 5.0)", () => {
    const channelScores: Record<string, number[]> = {};
    const weights: AlgoWeights = { ...DEFAULT_ALGO_WEIGHTS };

    // Initialisation déterministe de 18 canaux pour 90 numéros
    const activeKeys = [
      AlgoKey.FREQUENCY,
      AlgoKey.GAPS,
      AlgoKey.SPECTRAL,
      AlgoKey.MARKOV,
      AlgoKey.BAYES,
      AlgoKey.MOMENTUM,
      AlgoKey.AFFINITY,
      AlgoKey.SPATIAL,
      AlgoKey.TEMPORAL,
      AlgoKey.FRACTAL,
      AlgoKey.SHADOW_PROBABILITY,
      AlgoKey.NETWORK_CORRELATION,
      AlgoKey.ECHO_STATE,
      AlgoKey.DERIVED_NEIGHBOR,
      AlgoKey.GAP_CADENCE,
      AlgoKey.GAP_TREND,
      AlgoKey.ISOLATION_ANOMALY,
      AlgoKey.GAP_BAND_SEQUENCE,
    ];

    activeKeys.forEach((key, kIdx) => {
      channelScores[key] = [];
      for (let n = 1; n <= 90; n++) {
        // Score brut entre 10 et 90
        const val = 10.0 + ((n * 17 + kIdx * 31) % 80);
        channelScores[key].push(val);
      }
    });

    const result = fuseChannelsLogLinearSimplex(channelScores, weights);

    expect(result.probabilities.length).toBe(91);

    let sumP = 0;
    for (let n = 1; n <= 90; n++) {
      const p = result.probabilities[n];
      expect(p).toBeGreaterThanOrEqual(0.0);
      expect(p).toBeLessThanOrEqual(1.0);
      sumP += p;
    }

    // La somme des probabilités marginales sur 90 numéros doit être égale à 5.0 (taille d'un tirage)
    expect(Math.abs(sumP - 5.0)).toBeLessThan(1e-5);
  });

  it("redistribue l'excédent quand des marges concentrées atteignent la borne p=1", () => {
    const scores = Array(90).fill(1e-12);
    scores[0] = 1;
    scores[1] = 1;
    scores[2] = 1;

    const result = fuseChannelsLogLinearSimplex(
      { [AlgoKey.BAYES]: scores },
      { ...DEFAULT_ALGO_WEIGHTS, [AlgoKey.BAYES]: 1 }
    );
    const probabilities = Array.from(result.probabilities.slice(1));

    expect(probabilities.every((probability) => probability >= 0 && probability <= 1)).toBe(true);
    expect(probabilities.reduce((sum, probability) => sum + probability, 0)).toBeCloseTo(5, 10);
    expect(probabilities.slice(0, 3)).toEqual([1, 1, 1]);
  });

  it("calibre rigoureusement le Brier Score et le Brier Skill Score comparé au hasard", () => {
    const uniformBenchmark = (5.0 * 85.0) / (90.0 * 90.0); // 0.0524691358...

    // Pour un historique vide ou insuffisant, BSS doit être neutre (0.0) et BS égal à la référence
    const emptyReport = computeWalkForwardCalibrationHpc("TEST_EMPTY", 10);
    expect(emptyReport.brierScore).toBeCloseTo(uniformBenchmark, 4);
    expect(emptyReport.brierSkillScore).toBe(0.0);
    expect(emptyReport.decileCalibration.length).toBe(10);
    expect(emptyReport.ece).toBeGreaterThanOrEqual(0.0);
  });

  it("intègre les probabilités calibrées et logits dans calculateScores sans briser le classement", () => {
    const features: ExtractedFeatures = {
      freqMap: new Float32Array(91),
      gapsMap: new Int32Array(91),
      markovMap: new Float32Array(91),
      affinityMap: Array.from({ length: 91 }, () => new Float32Array(91)),
      momentumMap: new Float32Array(91),
      machineTransferMap: new Float32Array(91),
      shadowProbabilityMap: new Float32Array(91),
      networkCorrelationMap: new Float32Array(91),
    };
    features.freqMap[1] = 10;
    features.freqMap[2] = 5;
    features.gapsMap[1] = 2;
    features.gapsMap[2] = 8;

    const weights: AlgoWeights = { ...DEFAULT_ALGO_WEIGHTS };
    const advancedMetrics: EnhancedMetrics = {
      shannonEntropy: 0.95,
      hurstExponent: 0.55,
      spectralPower: {},
      topologicalTension: {},
      statisticalBounds: {
        median: 45,
        q1: 22.5,
        q3: 67.5,
        variance: 10,
        kurtosis: 0,
        skewness: 0,
        shannonEntropy: 0.95,
        hurstExponent: 0.55,
      },
    };

    const mockHistory: DrawResult[] = [
      {
        id: "1",
        drawName: "TEST_DRAW",
        date: "2026-01-01",
        gagnants: [1, 2, 3, 4, 5],
        machine: [],
      },
      {
        id: "2",
        drawName: "TEST_DRAW",
        date: "2026-01-02",
        gagnants: [6, 7, 8, 9, 10],
        machine: [],
      },
    ];

    const scored = calculateScores(features, weights, advancedMetrics, mockHistory, 0.90, "TEST_DRAW");

    expect(scored.length).toBe(90);
    // Vérifie que chaque numéro dispose de sa probabilité marginale sur simplexe
    let sumCalibP = 0;
    scored.forEach((s) => {
      expect(s.explainability?.calibratedProbability).toBeDefined();
      expect(s.explainability!.calibratedProbability).toBeGreaterThan(0.0);
      sumCalibP += s.explainability!.calibratedProbability!;
    });

    // Sum p_n = 5.0 à tolérance numérique près
    expect(Math.abs(sumCalibP - 5.0)).toBeLessThan(1e-4);
  });

  it("calcule 10 déciles quantiles peuplés, un holdout gelé et un block-bootstrap déterministe sur dates DD/MM/YYYY", () => {
    const history: DrawResult[] = [];
    let state = 133742 >>> 0;
    const nextLcg = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };

    // 35 tirages triés du plus récent (index 0) au plus ancien (index 34) au format DD/MM/YYYY
    for (let i = 0; i < 35; i++) {
      const winners = new Set<number>();
      winners.add(((35 - i) % 10) + 1);
      while (winners.size < 5) {
        winners.add(Math.floor(nextLcg() * 90) + 1);
      }
      const d = new Date(Date.UTC(2025, 0, 35 - i));
      const dateStr = `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
      history.push({
        id: `WF-${i}`,
        drawName: "FORTUNE THURSDAY",
        date: dateStr,
        gagnants: Array.from(winners).sort((a, b) => a - b),
        machine: [],
      });
    }

    const repA = computeWalkForwardCalibrationHpc("FORTUNE THURSDAY", 15, history);
    const repB = computeWalkForwardCalibrationHpc("FORTUNE THURSDAY", 15, history);

    expect(repA).toEqual(repB);
    expect(repA.evaluatedWindows).toBe(15);
    expect(repA.holdoutDraws).toBeGreaterThanOrEqual(5);
    expect(repA.holdoutBrierSkillScore).toBeGreaterThanOrEqual(-1.0);
    expect(repA.holdoutBrierSkillScore).toBeLessThanOrEqual(1.0);
    expect(repA.blockBootstrapBssStd).toBeGreaterThan(0);
    expect(repA.logLoss).toBeGreaterThan(0);

    // Chaque décile D1..D10 doit être réellement peuplé et ordonné de manière monotone
    expect(repA.decileCalibration).toHaveLength(10);
    let totalCount = 0;
    for (let i = 0; i < 10; i++) {
      expect(repA.decileCalibration[i].count).toBeGreaterThan(0);
      totalCount += repA.decileCalibration[i].count;
      if (i > 0) {
        expect(repA.decileCalibration[i].meanPredicted).toBeGreaterThanOrEqual(
          repA.decileCalibration[i - 1].meanPredicted
        );
      }
    }
    expect(totalCount).toBe(repA.evaluatedWindows * 90);
  });

  it("préserve strictement les poids nuls (ex: MACHINE_TRANSFER = 0) et couvre les 24 canaux actifs dans le dashboard", async () => {
    const {
      CHANNELS_CATALOG,
      buildChannelSimplexRows,
      computeReliabilityAxisScale,
    } = await import("../src/components/prediction/PredictiveCalibrationAnalyticsDashboard");
    const { ACTIVE_ALGO_COUNT } = await import("../src/shared/prediction.types");

    const activeKeys = Object.values(AlgoKey);
    expect(activeKeys.length).toBe(ACTIVE_ALGO_COUNT);
    activeKeys.forEach((k) => {
      expect(CHANNELS_CATALOG[k]).toBeDefined();
      expect(CHANNELS_CATALOG[k].formula.length).toBeGreaterThan(1);
    });

    const weights: Record<string, number> = {};
    activeKeys.forEach((k) => {
      weights[k] = k === AlgoKey.MACHINE_TRANSFER ? 0 : 1 / (activeKeys.length - 1);
    });

    const { rows, hasExplicitWeights } = buildChannelSimplexRows(weights);
    expect(hasExplicitWeights).toBe(true);
    expect(rows).toHaveLength(ACTIVE_ALGO_COUNT);

    const machineRow = rows.find((r) => r.key === AlgoKey.MACHINE_TRANSFER)!;
    expect(machineRow.rawWeight).toBe(0);
    expect(machineRow.simplexWeight).toBe(0);
    expect(machineRow.percentage).toBe("0.00");
    expect(machineRow.isActive).toBe(false);

    const sumSimplex = rows.reduce((acc, r) => acc + r.simplexWeight, 0);
    expect(sumSimplex).toBeCloseTo(1.0, 6);

    const scale = computeReliabilityAxisScale([
      { decile: 1, meanPredicted: 0.032, meanObserved: 0.025, count: 135 },
      { decile: 10, meanPredicted: 0.094, meanObserved: 0.112, count: 135 },
    ]);
    expect(scale.axisMax).toBeGreaterThanOrEqual(0.12);
    expect(scale.ticks[0]).toBe(0);
    expect(scale.ticks[4]).toBeCloseTo(scale.axisMax, 6);
  });

  it("mappe exhaustivement les 24 AlgoKey vers les 8 méta-canaux OOF sans oubli ni double-comptage", () => {
    const allAlgoKeys = Object.values(AlgoKey);
    expect(allAlgoKeys).toHaveLength(24);
    const validChannels = new Set<string>(OOF_CHANNEL_NAMES);

    // Chaque AlgoKey doit pointer vers un méta-canal OOF valide et faire réagir buildPriorChannelWeights
    allAlgoKeys.forEach((algoKey) => {
      const targetChannel = ALGO_TO_OOF_CHANNEL_MAP[algoKey];
      expect(validChannels.has(targetChannel)).toBe(true);

      const prior = buildPriorChannelWeights({ [algoKey]: 1.0 });
      const targetIdx = OOF_CHANNEL_NAMES.indexOf(targetChannel);
      // 0.75 * 1.0 + 0.25 * (1/8) = 0.78125
      expect(prior[targetIdx]).toBeCloseTo(0.78125, 6);
      const sumPrior = Array.from(prior).reduce((a, b) => a + b, 0);
      expect(sumPrior).toBeCloseTo(1.0, 6);
    });

    // Aucun double-comptage pour 'gap', 'markov' et 'spatial' qui existent à la fois dans AlgoKey et OOF_CHANNEL_NAMES
    const overlapTest = buildPriorChannelWeights({
      [AlgoKey.GAPS]: 0.5,
      [AlgoKey.FREQUENCY]: 0.5,
    });
    expect(overlapTest[OOF_CHANNEL_NAMES.indexOf("gap")]).toBeCloseTo(
      overlapTest[OOF_CHANNEL_NAMES.indexOf("freq")],
      6
    );
  });

  it("exécute calibration OOF + Platt + shrinkage Empirical-Bayes AVANT la sélection combinatoire", async () => {
    const history: DrawResult[] = [];
    for (let i = 0; i < 24; i++) {
      const base = (i * 3) % 80;
      history.push({
        id: `PRE-${i}`,
        drawName: "NATIONAL",
        date: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
        gagnants: [base + 1, base + 2, base + 3, base + 4, base + 5],
        machine: [],
      });
    }

    const features: ExtractedFeatures = {
      freqMap: new Float32Array(91).fill(2),
      gapsMap: new Int32Array(91).fill(5),
      markovMap: new Float32Array(91).fill(0.1),
      affinityMap: Array.from({ length: 91 }, () => new Float32Array(91).fill(0.05)),
      momentumMap: new Float32Array(91).fill(0.5),
      machineTransferMap: new Float32Array(91).fill(0),
      shadowProbabilityMap: new Float32Array(91).fill(0.1),
      networkCorrelationMap: new Float32Array(91).fill(0.1),
    };
    features.freqMap[7] = 18;
    features.gapsMap[7] = 1;

    const metrics: EnhancedMetrics = {
      shannonEntropy: 0.92,
      hurstExponent: 0.55,
      statisticalBounds: {
        median: 45,
        q1: 22.5,
        q3: 67.5,
        variance: 12,
        kurtosis: 0,
        skewness: 0,
        shannonEntropy: 0.92,
        hurstExponent: 0.55,
      },
    };

    const scored = calculateScores(features, { ...DEFAULT_ALGO_WEIGHTS }, metrics, history, 0.90, "NATIONAL");
    const ctx = buildPredictionRequestContext("NATIONAL", history, 24);
    const cal = await calibrateAndShrinkBeforeSelection(ctx, scored, { ...DEFAULT_ALGO_WEIGHTS });

    expect(cal.calibratedScores).toHaveLength(90);
    expect(cal.probabilityVector).toHaveLength(90);
    const probSum = cal.probabilityVector.reduce((a, b) => a + b, 0);
    expect(probSum).toBeCloseTo(5.0, 5);

    // Cohérence entre scores calibrés, probabilités attachées et somme SHAP
    for (const s of cal.calibratedScores) {
      expect(s.explainability?.calibratedProbability).toBeCloseTo(cal.probabilityVector[s.num - 1], 8);
      expect(s.explainability?.skillShrinkage).toBe(cal.skillEstimate.shrinkage);
      const shapSum = Object.values(s.explainability?.shapValues || {}).reduce((a, b) => a + b, 0);
      expect(shapSum).toBeCloseTo(s.score, 6);
    }
  });

  it("délègue le stacking L2 à stack_channel_weights_wasm quand WASM est initialisé", async () => {
    const wasmReady = await initializeLotoEngineWasm();
    const numChannels = 8;
    const numSamples = 14;
    const stride = 91;
    const oofFlat = new Float64Array(numSamples * numChannels * stride);
    const targetsFlat = new Float64Array(numSamples * stride);

    for (let s = 0; s < numSamples; s++) {
      for (let w = 1; w <= 5; w++) {
        targetsFlat[s * stride + w] = 1.0;
      }
      for (let k = 0; k < numChannels; k++) {
        const base = s * numChannels * stride + k * stride;
        for (let n = 1; n <= 90; n++) {
          if (k === 0) {
            oofFlat[base + n] = n <= 5 ? 0.45 : 0.03235;
          } else {
            oofFlat[base + n] = 5.0 / 90.0;
          }
        }
      }
    }

    const weights = computeStackedChannelWeightsHpc(oofFlat, targetsFlat, numChannels, numSamples);
    expect(wasmReady).toBe(true);
    expect(weights.length).toBe(numChannels);
    const sum = Array.from(weights).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1.0, 6);
    // Le canal informatif [0] doit dominer les canaux uniformes
    expect(weights[0]).toBeGreaterThan(weights[1]);
  });

  it("ferme la boucle OOF → 24 gènes continûment selon λ et préserve oofMetaChannelWeights", async () => {
    const uniformWeights: AlgoWeights = { ...DEFAULT_ALGO_WEIGHTS };
    const report: CalibrationReportHpc = {
      brierScore: 0.05,
      brierSkillScore: 0.04,
      plattAlpha: 1.0,
      plattBeta: 0.0,
      empiricalReliabilityScore: 55,
      evaluatedWindows: 15,
      calibrationQualityLabel: "CALIBRATION_STOCHASTIQUE_STABLE",
      logLoss: 0.2,
      ece: 0.01,
      liftVsRandom: 1.1,
      meanHits: 0.3,
      holdoutBrierSkillScore: 0.04,
      holdoutDraws: 5,
      blockBootstrapBssMean: 0.04,
      blockBootstrapBssStd: 0.01,
      decileCalibration: [],
      channelWeights: {
        freq: 0.40,
        gap: 0.05,
        mom: 0.10,
        markov: 0.10,
        coocc: 0.10,
        spatial: 0.10,
        harmonic: 0.10,
        machine_bayes: 0.05,
      },
    };

    // Sous λ = 0 : identité stricte (avec MACHINE_TRANSFER = 0 si sans machine)
    const zeroLambda = applyOofChannelWeightsToAlgoWeights(uniformWeights, report, 0, false);
    expect(zeroLambda[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    expect(zeroLambda[AlgoKey.FREQUENCY]).toBeCloseTo(1 / 23, 8);
    expect(zeroLambda[AlgoKey.GAP_TREND]).toBeCloseTo(1 / 23, 8);

    // Sous λ > 0 : le canal `freq` surperformant amplifie `FREQUENCY` par rapport aux canaux `gap`
    const positiveLambda = applyOofChannelWeightsToAlgoWeights(uniformWeights, report, 0.8, false);
    const total = Object.values(positiveLambda).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(1.0, 8);
    expect(positiveLambda[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    expect(positiveLambda[AlgoKey.FREQUENCY]).toBeGreaterThan(positiveLambda[AlgoKey.GAP_TREND]);

    // Pipeline complet : vérifie la coexistence de channelWeights (24 gènes) et oofMetaChannelWeights (8 canaux OOF)
    const history: DrawResult[] = [];
    for (let i = 0; i < 24; i++) {
      const base = (i * 5) % 85;
      history.push({
        id: `LOOP-${i}`,
        drawName: "NATIONAL",
        date: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
        gagnants: [base + 1, base + 2, base + 3, base + 4, base + 5],
        machine: [],
      });
    }
    const ctx = buildPredictionRequestContext("NATIONAL", history, 24, undefined, undefined, undefined, true);
    const pred = await runLocalPredictionPipeline(ctx);
    expect(pred.walkForwardCalibration?.oofMetaChannelWeights).toBeDefined();
    expect(Object.keys(pred.walkForwardCalibration?.oofMetaChannelWeights || {})).toEqual(
      expect.arrayContaining([...OOF_CHANNEL_NAMES])
    );
    expect(pred.walkForwardCalibration?.channelWeights?.[AlgoKey.FREQUENCY]).toBeGreaterThanOrEqual(0);
  });

  it("réutilise les scores précalculés dans evaluatePredictionStability avec parité exacte", () => {
    const history: DrawResult[] = [];
    for (let i = 0; i < 16; i++) {
      const base = (i * 4) % 80;
      history.push({
        id: `STAB-${i}`,
        drawName: "NATIONAL",
        date: `2026-02-${String((i % 28) + 1).padStart(2, "0")}`,
        gagnants: [base + 1, base + 2, base + 3, base + 4, base + 5],
        machine: [],
      });
    }
    const features: ExtractedFeatures = {
      freqMap: new Float32Array(91).fill(3),
      gapsMap: new Int32Array(91).fill(4),
      markovMap: new Float32Array(91).fill(0.1),
      affinityMap: Array.from({ length: 91 }, () => new Float32Array(91).fill(0.05)),
      momentumMap: new Float32Array(91).fill(0.4),
      machineTransferMap: new Float32Array(91).fill(0),
      shadowProbabilityMap: new Float32Array(91).fill(0.1),
      networkCorrelationMap: new Float32Array(91).fill(0.1),
    };
    features.freqMap[12] = 15;
    const metrics: EnhancedMetrics = {
      shannonEntropy: 0.9,
      hurstExponent: 0.52,
      statisticalBounds: {
        median: 45,
        q1: 22.5,
        q3: 67.5,
        variance: 10,
        kurtosis: 0,
        skewness: 0,
        shannonEntropy: 0.9,
        hurstExponent: 0.52,
      },
    };
    const weights: AlgoWeights = { ...DEFAULT_ALGO_WEIGHTS };
    const scores = calculateScores(features, weights, metrics, history, 0.90, "NATIONAL");
    const selection = scores.slice(0, 5).map((s) => s.num);

    const direct = evaluatePredictionStability(selection, features, weights, metrics, history, "NATIONAL");
    const cached = evaluatePredictionStability(selection, features, weights, metrics, history, "NATIONAL", scores);
    expect(cached).toBe(direct);
  });

  it("court-circuite le re-scoring redondant quand forensique et pattern sont neutres tout en préservant la parité exacte", async () => {
    const history: DrawResult[] = [];
    for (let i = 0; i < 16; i++) {
      const base = (i * 5) % 85;
      history.push({
        id: `RESCORE-${i}`,
        drawName: "NATIONAL",
        date: `2026-03-${String((i % 28) + 1).padStart(2, "0")}`,
        gagnants: [base + 1, base + 2, base + 3, base + 4, base + 5],
        machine: [],
      });
    }

    const features: ExtractedFeatures = {
      freqMap: new Float32Array(91).fill(2),
      gapsMap: new Int32Array(91).fill(5),
      markovMap: new Float32Array(91).fill(0.1),
      affinityMap: Array.from({ length: 91 }, () => new Float32Array(91).fill(0.05)),
      momentumMap: new Float32Array(91).fill(0.4),
      machineTransferMap: new Float32Array(91).fill(0),
      shadowProbabilityMap: new Float32Array(91).fill(0.1),
      networkCorrelationMap: new Float32Array(91).fill(0.1),
    };
    features.freqMap[19] = 16;

    const weights: AlgoWeights = { ...DEFAULT_ALGO_WEIGHTS };
    const ctx = buildPredictionRequestContext(
      "NATIONAL",
      history,
      16,
      weights,
      undefined,
      undefined,
      true,
      false,
      null,
      false
    );
    const metrics = await computeAdvancedMetricsBundle(ctx);
    const baseScores = scorePredictionNumbers(ctx, features, weights, metrics);
    const emptyForensic = await resolveForensicAdjustments(ctx, baseScores);

    const reused = rescoreWithAdjustments(ctx, features, weights, metrics, emptyForensic, baseScores);
    const full = rescoreWithAdjustments(ctx, features, weights, metrics, emptyForensic);

    expect(reused.rescored).toBe(baseScores);
    expect(reused.rescored).toEqual(full.rescored);

    // Dès qu'un ajustement forensique non nul est présent, le re-scoring est effectivement recalculé
    const modified = rescoreWithAdjustments(
      ctx,
      features,
      weights,
      metrics,
      {
        ...emptyForensic,
        dynamicWeightModifiers: { 19: { [AlgoKey.FREQUENCY]: 0.9 } },
      },
      baseScores
    );
    expect(modified.rescored).not.toBe(baseScores);
    expect(modified.rescored.length).toBe(90);
  });

  it("expose les 8 méta-canaux OOF, leurs priors et le gain effectif modulé par λ dans le dashboard", async () => {
    const {
      OOF_META_CHANNELS_CATALOG,
      buildOofMetaChannelRows,
      buildChannelSimplexRows,
    } = await import("../src/components/prediction/PredictiveCalibrationAnalyticsDashboard");
    const { ACTIVE_ALGO_COUNT } = await import("../src/shared/prediction.types");

    // Vérifie la couverture exacte des 24 gènes par les 8 méta-canaux OOF du catalogue
    const mappedGenes = OOF_CHANNEL_NAMES.flatMap(
      (ch) => OOF_META_CHANNELS_CATALOG[ch].mappedAlgoKeys
    );
    expect(mappedGenes).toHaveLength(ACTIVE_ALGO_COUNT);
    expect(new Set(mappedGenes).size).toBe(ACTIVE_ALGO_COUNT);

    // Vérifie le rattachement OOF sur les lignes 24 canaux
    const { rows: algoRows } = buildChannelSimplexRows(DEFAULT_ALGO_WEIGHTS);
    expect(algoRows[0].oofChannel).toBeDefined();
    expect(algoRows[0].oofChannelLabel.length).toBeGreaterThan(2);

    const oofWeights: Record<string, number> = {
      freq: 0.40,
      gap: 0.05,
      mom: 0.10,
      markov: 0.10,
      coocc: 0.10,
      spatial: 0.10,
      harmonic: 0.10,
      machine_bayes: 0.05,
    };

    // λ = 0 : gain neutre 1.0 pour tous les canaux même avec poids OOF hétérogènes
    const zeroLambda = buildOofMetaChannelRows(oofWeights, DEFAULT_ALGO_WEIGHTS, 0);
    expect(zeroLambda.hasLearnedWeights).toBe(true);
    expect(zeroLambda.rows).toHaveLength(OOF_CHANNEL_NAMES.length);
    zeroLambda.rows.forEach((r) => {
      expect(r.effectiveGain).toBeCloseTo(1.0, 8);
    });
    expect(zeroLambda.rows[0].channel).toBe("freq");
    expect(zeroLambda.rows[0].learnedWeight).toBeCloseTo(0.40, 6);

    // λ = 0.8 : amplifie les canaux surperformants (w_oof > w_prior) et amortit les sous-performants
    const activeLambda = buildOofMetaChannelRows(oofWeights, DEFAULT_ALGO_WEIGHTS, 0.8);
    const freqRow = activeLambda.rows.find((r) => r.channel === "freq")!;
    const gapRow = activeLambda.rows.find((r) => r.channel === "gap")!;
    expect(freqRow.deltaPct!).toBeGreaterThan(0);
    expect(gapRow.deltaPct!).toBeLessThan(0);
    expect(freqRow.effectiveGain).toBeGreaterThan(1.0);
    expect(gapRow.effectiveGain).toBeLessThan(1.0);

    // Sans poids OOF appris : repli propre
    const fallback = buildOofMetaChannelRows(undefined, DEFAULT_ALGO_WEIGHTS, 0.5);
    expect(fallback.hasLearnedWeights).toBe(false);
    fallback.rows.forEach((r) => {
      expect(r.learnedWeight).toBeNull();
      expect(r.deltaPct).toBeNull();
      expect(r.effectiveGain).toBe(1.0);
    });
  });

  it("prouve la parité bit-à-bit de Micro-DNA, precomputeScoringStepData et Micro-SGD rapide/caché vs référence", async () => {
    const history: DrawResult[] = [];
    for (let i = 0; i < 36; i++) {
      const base = (i * 7) % 80;
      history.push({
        id: `SGD-${i}`,
        drawName: "SIKA",
        date: `${String((i % 28) + 1).padStart(2, "0")}/03/2026`,
        gagnants: [base + 1, base + 2, base + 3, base + 4, base + 5],
        machine: [((base + 11) % 90) + 1, ((base + 23) % 90) + 1, ((base + 37) % 90) + 1, ((base + 49) % 90) + 1, ((base + 61) % 90) + 1],
      });
    }

    // 1. Parité bit-à-bit computeMicroDnaSpectralPowers vs calculateMicroDNAPerNumber
    const microCtx = createMicroDnaContext("SIKA", history);
    const dnaWeights = DEFAULT_ALGO_WEIGHTS as Record<string, number>;
    const fastPowers = computeMicroDnaSpectralPowers(microCtx, dnaWeights);
    for (let n = 1; n <= 90; n++) {
      const scalar = calculateMicroDNAPerNumber("SIKA", n, history, dnaWeights, microCtx);
      expect(fastPowers[n]).toBe(scalar.spectralPower);
    }

    // 2. Parité bit-à-bit scoreFromPrecomputedStep(precomputeScoringStepData) vs calculateScores
    const features: ExtractedFeatures = {
      freqMap: new Float32Array(91).fill(2),
      gapsMap: new Int32Array(91).fill(5),
      markovMap: new Float32Array(91).fill(0.1),
      affinityMap: Array.from({ length: 91 }, () => new Float32Array(91).fill(0.05)),
      momentumMap: new Float32Array(91).fill(0.4),
      machineTransferMap: new Float32Array(91).fill(0.15),
      shadowProbabilityMap: new Float32Array(91).fill(0.1),
      networkCorrelationMap: new Float32Array(91).fill(0.1),
    };
    features.freqMap[17] = 14;
    features.gapsMap[17] = 1;
    const metrics: EnhancedMetrics = {
      shannonEntropy: 0.91,
      hurstExponent: 0.56,
      statisticalBounds: {
        median: 45,
        q1: 22.5,
        q3: 67.5,
        variance: 11,
        kurtosis: 0,
        skewness: 0,
        shannonEntropy: 0.91,
        hurstExponent: 0.56,
      },
    };
    const weights: AlgoWeights = { ...DEFAULT_ALGO_WEIGHTS };
    const baselineScores = calculateScores(features, weights, metrics, history, 0.90, "SIKA");
    const precomputedStep = precomputeScoringStepData(features, metrics, history, "SIKA", weights);
    const fastStepScores = scoreFromPrecomputedStep(precomputedStep, weights, 0.90);
    expect(fastStepScores).toEqual(baselineScores);

    // 3. Parité bit-à-bit applyDeterministicMicroSgd: référence non cachée vs fast cold vs fast warm
    clearMicroSgdStepCache();
    const sgdBaseline = await applyDeterministicMicroSgd("SIKA", weights, history, 0.91, undefined, false, 0.56, {
      useFastScoring: false,
    });
    const sgdFastCold = await applyDeterministicMicroSgd("SIKA", weights, history, 0.91, undefined, false, 0.56, {
      useFastScoring: true,
    });
    const sgdFastWarm = await applyDeterministicMicroSgd("SIKA", weights, history, 0.91, undefined, false, 0.56, {
      useFastScoring: true,
    });

    expect(sgdFastCold).toEqual(sgdBaseline);
    expect(sgdFastWarm).toEqual(sgdBaseline);

    // 4. Isolation du cache vis-à-vis des numéros machine
    const alteredMachineHistory = history.map((d, idx) =>
      idx === 10
        ? { ...d, machine: [90, 89, 88, 87, 86] }
        : d
    );
    const alteredBaseline = await applyDeterministicMicroSgd("SIKA", weights, alteredMachineHistory, 0.91, undefined, false, 0.56, {
      useFastScoring: false,
    });
    const alteredFast = await applyDeterministicMicroSgd("SIKA", weights, alteredMachineHistory, 0.91, undefined, false, 0.56, {
      useFastScoring: true,
    });
    expect(alteredFast).toEqual(alteredBaseline);
  });

  it("isole le cache d'evaluateAlgoEmpiricalProof sur tirages intermédiaires et machine tout en réutilisant les buffers à l'identique", () => {
    const history: DrawResult[] = [];
    for (let i = 0; i < 28; i++) {
      const base = (i * 6) % 80;
      history.push({
        id: `PROOF-${i}`,
        drawName: "NATIONAL",
        date: `${String((i % 28) + 1).padStart(2, "0")}/04/2026`,
        gagnants: [base + 1, base + 2, base + 3, base + 4, base + 5],
        machine: [
          ((base + 10) % 90) + 1,
          ((base + 22) % 90) + 1,
          ((base + 34) % 90) + 1,
          ((base + 46) % 90) + 1,
          ((base + 58) % 90) + 1,
        ],
      });
    }

    clearAlgoEmpiricalProofCache();
    const cold = evaluateAlgoEmpiricalProof("NATIONAL", history);
    const warm = evaluateAlgoEmpiricalProof("NATIONAL", history);
    expect(warm).toEqual(cold);

    // 1. Modifier uniquement un tirage intermédiaire (gagnants[2]), en conservant exactement [0] et [last]
    const modifiedMidWinners = history.map((d, idx) =>
      idx === 2 ? { ...d, gagnants: [71, 72, 73, 74, 75] } : d
    );
    const resMidWinners = evaluateAlgoEmpiricalProof("NATIONAL", modifiedMidWinners);
    expect(resMidWinners).not.toEqual(cold);

    // Vérifie la parité stricte cold vs warm après invalidation par clé FNV-1a
    clearAlgoEmpiricalProofCache();
    const resMidWinnersCold = evaluateAlgoEmpiricalProof("NATIONAL", modifiedMidWinners);
    expect(resMidWinners).toEqual(resMidWinnersCold);

    // 2. Modifier uniquement le vecteur `machine` d'un tirage intermédiaire [2] affectant MACHINE_TRANSFER à t=1
    clearAlgoEmpiricalProofCache();
    const baselineRecomputed = evaluateAlgoEmpiricalProof("NATIONAL", history);
    // Remplacement des boules machine de subHistory[0] à t=1 par exactement les gagnants de sample[1] ([7..11])
    const modifiedMidMachine = history.map((d, idx) =>
      idx === 2 ? { ...d, machine: [...history[1].gagnants] } : d
    );
    // Avec le bug précédent (premier/dernier uniquement sans machine), ceci aurait frappé le cache stale !
    const resMidMachineWarm = evaluateAlgoEmpiricalProof("NATIONAL", modifiedMidMachine);
    expect(resMidMachineWarm[AlgoKey.MACHINE_TRANSFER]).not.toEqual(
      baselineRecomputed[AlgoKey.MACHINE_TRANSFER]
    );
  });
});


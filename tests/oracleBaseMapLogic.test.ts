import { describe, expect, it, vi } from "vitest";
import type { AlgoWeights, DrawResult, Prediction } from "../src/types";
import { AlgoKey, DEFAULT_ALGO_WEIGHTS } from "../src/shared/prediction.types";
import {
  buildPredictionRequestContext,
  generateMasterPredictionCore,
  runLocalSimplifiedPipeline,
} from "../src/services/prediction/predictionOrchestratorCore";
import {
  refinalizePredictionSelection,
  evaluatePredictionStability,
  createStabilityPerturbedWeights,
} from "../src/services/prediction/predictionFinalize";
import {
  calculateCombinationEnergyDetailed,
  generateCombination,
} from "../src/services/prediction/combinationGenerator";
import { calculateShannonEntropy } from "../src/services/mathService";
import { extractFeatures } from "../src/services/prediction/featureExtractor";
import { calculateScores, applyPCADenoising } from "../src/services/prediction/scoringEngine";
import { computeAdvancedMetrics } from "../src/services/prediction/advancedMetricsCalculator";
import { generateEmpiricalCalibration } from "../src/services/prediction/ticketAnalysisService";
import { applyQuantumWeightRelaxation } from "../src/services/backtest/moduleOosValidators";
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
  const lcg = new LCG(`biased_${drawName}`);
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
      id: `biased_${drawName}_${i}`,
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
  const sorted = [...p.suggestedNumbers].sort((a, b) => a - b);
  expect(p.suggestedNumbers).toEqual(sorted);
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

describe("Audit & vérification logique — Vecteur Formulé · Oracle Base · Sélection Optimale MAP", () => {
  const sikaNoise = makeDeterministicDraws("SIKA", 60, "sika_noise_v1", true);
  const fortuneNoise = makeDeterministicDraws("FORTUNE THURSDAY", 60, "fortune_noise_v1", false);
  const sikaBiased = makeBiasedDraws("SIKA", 60, [7, 14, 21, 35, 42]);

  it("1. Déterminisme strict & zéro appel à Math.random() sur deux exécutions identiques", async () => {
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
        "optimal_selection",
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
        "optimal_selection",
        []
      );

      expect(spy).not.toHaveBeenCalled();
      expect(stripVolatileFields(p1)).toEqual(stripVolatileFields(p2));
      assertHardTicketInvariants(p1);
      expect(p1.pipeline).toBe("full");
      expect(p1.predictionStrategy).toBe("optimal_selection");
      expect(p1.analysis).toContain("Sélection Optimale (Oracle Base — Convergence MAP)");
    } finally {
      spy.mockRestore();
    }
  });

  it("2. Simplexe marginal, alignement confidence / expectedLift / empiricalSkill", async () => {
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
      "optimal_selection",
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

    const meanSelProb =
      p.suggestedNumbers.reduce((acc, n) => acc + probs[n], 0) / TICKET_SIZE;
    expect(p.confidence).toBe(Math.max(1, Math.min(99, Math.round(meanSelProb * 100))));
    expect(p.expectedLift).toBeCloseTo(meanSelProb / UNIFORM_PROB, 3);
    expect(p.empiricalSkill?.liftVsUniform).toBeCloseTo(meanSelProb / UNIFORM_PROB, 3);

    // Sur bruit i.i.d., vérifier la calibration Empirical-Bayes
    console.log("[AUDIT-2 NOISE]", {
      suggested: p.suggestedNumbers,
      confidence: p.confidence,
      expectedLift: p.expectedLift,
      shrinkage: p.empiricalSkill?.shrinkage,
      bss: p.empiricalSkill?.brierSkillScore,
      source: p.empiricalSkill?.source,
      evaluatedWindows: p.walkForwardCalibration?.evaluatedWindows,
      holdoutDraws: p.walkForwardCalibration?.holdoutDraws,
      meanSelProb,
    });
  });

  it("3. Cohérence des scénarios : comparaison d'échelle entre sim_balanced et scénarios 2–5", async () => {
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
      "optimal_selection",
      []
    );

    const scenarios = p.simulationScenarios || [];
    expect(scenarios.length).toBe(5);
    for (const sc of scenarios) {
      expect(sc.ticket).toHaveLength(TICKET_SIZE);
      expect(new Set(sc.ticket).size).toBe(TICKET_SIZE);
      for (const n of sc.ticket) {
        expect(n).toBeGreaterThanOrEqual(1);
        expect(n).toBeLessThanOrEqual(DOMAIN_SIZE);
      }
    }

    const summary = scenarios.map((s) => ({
      id: s.scenarioId,
      ticket: s.ticket,
      coherenceScore: s.coherenceScore,
    }));
    console.log("[AUDIT-3 SCENARIOS]", summary);

    // Tous les scénarios (y compris sim_balanced) doivent partager l'échelle de cohérence Platt
    const primary = scenarios.find((s) => s.scenarioId === "sim_balanced")!;
    const others = scenarios
      .filter((s) => s.scenarioId !== "sim_balanced" && s.coherenceScore !== null)
      .map((s) => s.coherenceScore as number);
    const meanOthers = others.reduce((a, b) => a + b, 0) / Math.max(1, others.length);
    expect(primary.coherenceScore).not.toBeNull();
    expect(primary.coherenceScore!).toBeGreaterThan(p.confidence);
    expect(Math.abs(meanOthers - primary.coherenceScore!)).toBeLessThanOrEqual(8);
    console.log("[AUDIT-3 SCALE GAP]", {
      primaryCoherence: primary.coherenceScore,
      meanOthersCoherence: parseFloat(meanOthers.toFixed(1)),
      delta: parseFloat((meanOthers - (primary.coherenceScore ?? 0)).toFixed(1)),
    });
  });

  it("4. Unités d'entropie & aleatoricUncertainty (détection double normalisation)", async () => {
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
      "optimal_selection",
      []
    );

    const uq = p.uncertaintyQuantification!;
    console.log("[AUDIT-4 ENTROPY]", {
      shannonRawBits: shannon.raw,
      shannonNormalized: shannon.normalized,
      maxBits: Math.log2(DOMAIN_SIZE),
      reportedEntropyBits: uq.entropyBits,
      reportedAleatoricPct: uq.aleatoricUncertainty,
      expectedAleatoricPct: parseFloat((shannon.normalized * 100).toFixed(2)),
    });

    // Vérification stricte : zéro double normalisation et vrais bits de Shannon
    expect(shannon.normalized).toBeGreaterThan(0.85);
    expect(shannon.raw!).toBeGreaterThan(5.5);
    expect(uq.aleatoricUncertainty).toBeCloseTo(shannon.normalized * 100, 1);
    expect(uq.entropyBits).toBeCloseTo(shannon.raw!, 2);
  });

  it("5. Isolation stricte FORTUNE THURSDAY (machine_transfer = 0) y compris après quantum relaxation", async () => {
    const skewed: AlgoWeights = {
      ...DEFAULT_ALGO_WEIGHTS,
      [AlgoKey.MACHINE_TRANSFER]: 0.35,
    };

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
      "optimal_selection",
      []
    );

    assertHardTicketInvariants(p);
    expect(p.walkForwardCalibration?.channelWeights?.[AlgoKey.MACHINE_TRANSFER] ?? 0).toBe(0);
    for (const num of p.suggestedNumbers) {
      expect(p.breakdown[num]?.[AlgoKey.MACHINE_TRANSFER] ?? 0).toBe(0);
    }

    const relaxed = applyQuantumWeightRelaxation(skewed, 1.5, false);
    expect(relaxed[AlgoKey.MACHINE_TRANSFER]).toBe(0);

    // Comparaison avec la formule de usePredictionGenerator (mixingFactor = min(0.8, noise * 0.15))
    const numAllKeys = Object.keys(skewed).length;
    const naiveUniform = 1.0 / numAllKeys;
    const mixing = Math.min(0.8, 1.5 * 0.15);
    const naiveMachineWeight = 0.35 * (1 - mixing) + naiveUniform * mixing;
    console.log("[AUDIT-5 MACHINE ISOLATION]", {
      oracleBaseChannelWeight: p.walkForwardCalibration?.channelWeights?.[AlgoKey.MACHINE_TRANSFER],
      oosQuantumRelaxedMachineWeight: relaxed[AlgoKey.MACHINE_TRANSFER],
      hookNaiveQuantumMachineWeightBeforePipeline: parseFloat(naiveMachineWeight.toFixed(4)),
    });
  });

  it("6. Signal fort biaisé ([7,14,21,35,42]) : capacité de détection et ranking MAP", async () => {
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
      "optimal_selection",
      []
    );

    assertHardTicketInvariants(p);
    const hot = new Set([7, 14, 21, 35, 42]);
    const hitsInMap = p.suggestedNumbers.filter((n) => hot.has(n));
    const hitsInCandidates = p.candidates.filter((n) => hot.has(n));
    const top10ByProb = Object.entries(p.numberProbabilities!)
      .map(([n, prob]) => ({ num: Number(n), prob }))
      .sort((a, b) => b.prob - a.prob)
      .slice(0, 10);

    console.log("[AUDIT-6 BIASED SIGNAL]", {
      suggested: p.suggestedNumbers,
      hitsInMap,
      hitsInCandidates,
      confidence: p.confidence,
      expectedLift: p.expectedLift,
      shrinkage: p.empiricalSkill?.shrinkage,
      bss: p.empiricalSkill?.brierSkillScore,
      top5Probs: top10ByProb.slice(0, 5),
      selectedProbs: p.suggestedNumbers.map((n) => ({ num: n, prob: p.numberProbabilities![n] })),
    });

    // Avec 72% de présence par boule chaude (et même après exécution sur sikaNoise),
    // le moteur MAP doit retenir les 5 boules chaudes au lieu de forcer des boules froides.
    expect(hitsInMap.length).toBe(5);
    for (const n of p.suggestedNumbers) {
      expect(p.numberProbabilities![n]).toBeGreaterThan(UNIFORM_PROB);
    }
  });

  it("7. Cas limites : 0 tirage (refus), 5–11 tirages (Scénario A dégradé), et discontinuité de confiance 11→12 tirages", async () => {
    await expect(
      generateMasterPredictionCore("SIKA", [], 50, { ...DEFAULT_ALGO_WEIGHTS })
    ).rejects.toThrow();

    const short11 = sikaNoise.slice(0, 11);
    const full12 = sikaNoise.slice(0, 12);

    const p11 = await generateMasterPredictionCore(
      "SIKA",
      short11,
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
      "optimal_selection",
      []
    );
    const p12 = await generateMasterPredictionCore(
      "SIKA",
      full12,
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
      "optimal_selection",
      []
    );

    assertHardTicketInvariants(p11);
    assertHardTicketInvariants(p12);
    expect(p11.pipeline).toBe("degraded");
    expect(p12.pipeline).toBe("full");
    expect(p11.confidence).toBe(p12.confidence);
    expect(p11.expectedLift).toBe(1.0);
    expect(p11.numberProbabilities).toBeDefined();
    expect(p11.empiricalSkill?.shrinkage).toBe(0);
    const p11Mass = Object.values(p11.numberProbabilities!).reduce((a, b) => a + b, 0);
    expect(p11Mass).toBeCloseTo(TICKET_SIZE, 6);
    expect(p11.simulationScenarios?.every((s) => s.coherenceScore === null)).toBe(true);
    expect(p11.uncertaintyQuantification!.entropyBits).toBeGreaterThan(4.5);
    expect(p12.uncertaintyQuantification!.entropyBits).toBeGreaterThan(4.5);
    expect(p12.uncertaintyQuantification!.aleatoricUncertainty).toBeGreaterThan(70);

    console.log("[AUDIT-7 BOUNDARY 11->12]", {
      p11Pipeline: p11.pipeline,
      p11Confidence: p11.confidence,
      p11Aleatoric: p11.uncertaintyQuantification?.aleatoricUncertainty,
      p11EntropyBits: p11.uncertaintyQuantification?.entropyBits,
      p11HasNumberProbs: Boolean(p11.numberProbabilities),
      p12Pipeline: p12.pipeline,
      p12Confidence: p12.confidence,
      p12Aleatoric: p12.uncertaintyQuantification?.aleatoricUncertainty,
      p12EntropyBits: p12.uncertaintyQuantification?.entropyBits,
    });
  });

  it("8. Pipeline simplifié (secours) & refinalizePredictionSelection (parité)", async () => {
    const ctx = buildPredictionRequestContext("SIKA", sikaNoise, 50, { ...DEFAULT_ALGO_WEIGHTS });
    const pSimple = await runLocalSimplifiedPipeline(ctx);
    assertHardTicketInvariants(pSimple);
    expect(pSimple.pipeline).toBe("simplified");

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
      "optimal_selection",
      []
    );
    const pRefinalized = await refinalizePredictionSelection({
      drawName: "SIKA",
      history: sikaNoise,
      selection: pFull.suggestedNumbers,
      basePrediction: pFull,
      weights: { ...DEFAULT_ALGO_WEIGHTS },
      sourceModule: "oracle_base",
      candidates: pFull.candidates,
    });

    assertHardTicketInvariants(pRefinalized);
    expect(pRefinalized.suggestedNumbers).toEqual(pFull.suggestedNumbers);
    expect(pRefinalized.confidence).toBe(pFull.confidence);
    expect(pRefinalized.expectedLift).toBe(pFull.expectedLift);
    expect(pRefinalized.realityAlignment).toBe(pFull.realityAlignment);

    console.log("[AUDIT-8 REFINALIZE & SIMPLIFIED]", {
      full: { sel: pFull.suggestedNumbers, conf: pFull.confidence, stab: pFull.stabilityScore, ra: pFull.realityAlignment },
      refinalized: { sel: pRefinalized.suggestedNumbers, conf: pRefinalized.confidence, stab: pRefinalized.stabilityScore, ra: pRefinalized.realityAlignment },
      simplified: { sel: pSimple.suggestedNumbers, conf: pSimple.confidence, stab: pSimple.stabilityScore, ra: pSimple.realityAlignment },
    });
  });

  it("9. forcedOutsiderCount (0, 2, 5) : respect de la contrainte & absence de doublons", async () => {
    for (const quota of [0, 2, 5]) {
      const p = await generateMasterPredictionCore(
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
        "optimal_selection",
        []
      );
      assertHardTicketInvariants(p);
      console.log(`[AUDIT-9 OUTSIDER=${quota}]`, {
        suggested: p.suggestedNumbers,
        confidence: p.confidence,
        stability: p.stabilityScore,
      });
    }
  });

  it("10. evaluatePredictionStability : écart entre scores bruts vs PCA/shrinkage", async () => {
    const bounded = sikaNoise.slice(0, 50);
    const features = await extractFeatures("SIKA", bounded, 50);
    const metrics = await computeAdvancedMetrics(bounded, "SIKA");
    const weights = { ...DEFAULT_ALGO_WEIGHTS };
    const rawScores = calculateScores(features, weights, metrics, bounded, 0.9, "SIKA");
    const denoisedScores = await applyPCADenoising(
      rawScores.map((s) => ({ ...s, breakdown: { ...s.breakdown }, explainability: s.explainability ? { ...s.explainability } : undefined })),
      weights,
      metrics,
      0.9
    );
    const top5 = denoisedScores.slice(0, 5).map((s) => s.num);

    const stabRaw = evaluatePredictionStability(top5, features, weights, metrics, bounded, "SIKA", rawScores);
    const stabDenoised = evaluatePredictionStability(top5, features, weights, metrics, bounded, "SIKA", denoisedScores);
    const perturbed = createStabilityPerturbedWeights(weights);
    const pertSum = Object.values(perturbed).reduce((a, b) => a + (b || 0), 0);

    console.log("[AUDIT-10 STABILITY]", {
      stabWithRawBase: stabRaw,
      stabWithDenoisedBase: stabDenoised,
      diff: stabDenoised - stabRaw,
      perturbedWeightsSum: parseFloat(pertSum.toFixed(6)),
    });
    expect(pertSum).toBeCloseTo(1.0, 5);
  });

  it("11. Paysage d'énergie combinatoire : unicité, réactivité au score et cohérence MAP", async () => {
    const bounded = sikaNoise.slice(0, 50);
    const features = await extractFeatures("SIKA", bounded, 50);
    const metrics = await computeAdvancedMetrics(bounded, "SIKA");
    const scores = calculateScores(features, { ...DEFAULT_ALGO_WEIGHTS }, metrics, bounded, 0.9, "SIKA");
    const cal = generateEmpiricalCalibration(bounded, 0.5, 0.98);

    const scoresMap = new Map(scores.map((s) => [s.num, s.score]));
    const breakdownsMap = new Map(scores.map((s) => [s.num, s.breakdown]));
    const top5 = scores.slice(0, 5).map((s) => s.num);
    const bottom5 = scores.slice(-5).map((s) => s.num);

    const eTop = calculateCombinationEnergyDetailed(top5, scoresMap, features.affinityMap, cal, bounded[0].gagnants, breakdownsMap);
    const eBottom = calculateCombinationEnergyDetailed(bottom5, scoresMap, features.affinityMap, cal, bounded[0].gagnants, breakdownsMap);

    const mapCombo = await generateCombination(scores, features.affinityMap, cal, 0, bounded[0].gagnants, 0.5, 0.5);
    const eMap = calculateCombinationEnergyDetailed(mapCombo, scoresMap, features.affinityMap, cal, bounded[0].gagnants, breakdownsMap);

    console.log("[AUDIT-11 ENERGY LANDSCAPE]", {
      top5,
      eTopTotal: parseFloat(eTop.totalEnergy.toFixed(2)),
      bottom5,
      eBottomTotal: parseFloat(eBottom.totalEnergy.toFixed(2)),
      mapCombo,
      eMapTotal: parseFloat(eMap.totalEnergy.toFixed(2)),
      mapBaseTerm: parseFloat(eMap.baseScoreTerm.toFixed(2)),
      mapAffinityTerm: parseFloat(eMap.affinityTerm.toFixed(2)),
      topVsMapPenalties: {
        topDiversity: parseFloat(eTop.diversityPenalty.toFixed(2)),
        mapDiversity: parseFloat(eMap.diversityPenalty.toFixed(2)),
        topProfileSim: parseFloat(eTop.profileSimilarityPenalty.toFixed(2)),
        mapProfileSim: parseFloat(eMap.profileSimilarityPenalty.toFixed(2)),
      },
    });

    expect(eTop.totalEnergy).toBeLessThan(eBottom.totalEnergy);
    expect(eMap.totalEnergy).toBeLessThanOrEqual(eBottom.totalEnergy);
    expect(mapCombo).toHaveLength(TICKET_SIZE);
    expect(new Set(mapCombo).size).toBe(TICKET_SIZE);

    // Vérifier aussi les affinités négatives (lift < 1) ignorées par seed5 WASM
    let negLiftPairs = 0;
    const P0_PAIR = TICKET_SIZE / DOMAIN_SIZE;
    for (let i = 1; i <= DOMAIN_SIZE; i++) {
      for (let j = i + 1; j <= DOMAIN_SIZE; j++) {
        const aff = features.affinityMap[i]?.[j] || 0;
        if (Math.log(Math.max(0.1, aff / P0_PAIR)) * 12 < 0) negLiftPairs++;
      }
    }
    console.log("[AUDIT-11 NEGATIVE LIFT PAIRS]", { negLiftPairs, totalPairs: (90 * 89) / 2 });
  });
});

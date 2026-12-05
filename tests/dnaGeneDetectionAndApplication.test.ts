import { describe, it, expect } from 'vitest';
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS, type AlgoWeights } from '../src/shared/prediction.types';
import { CANONICAL_ALGO_DEFINITIONS } from '../src/shared/algorithmRegistry';
import type { DrawResult } from '../src/types';
import { computeCausalChannelMatrixFromPast } from '../src/services/workers/sharedOptimizerCore';
import { evaluateAlgoEmpiricalProof, getDefaultWeights, normalizeWeights } from '../src/services/prediction/weightsManager';
import { computeChannelAttribution } from '../src/services/prediction/channelAttributionService';
import { runGenomicAudit } from '../src/services/training/genomicAuditService';
import { calculateScores, applyPCADenoising } from '../src/services/prediction/scoringEngine';
import { extractFeatures } from '../src/services/prediction/featureExtractor';
import { computeAdvancedMetrics } from '../src/services/prediction/advancedMetricsCalculator';
import { generateMasterPredictionCore } from '../src/services/prediction/predictionOrchestrator';
import { detectAndSynthesizeGenomicProfile, applyGenomicInoculation } from '../src/services/prediction/genomicPipelineService';

const makeStructuredHistory = (
  drawName: string,
  count: number,
  withMachine: boolean,
  anchorStride: number = 17
): DrawResult[] => {
  return Array.from({ length: count }, (_, idx) => {
    const nums = new Set<number>();
    // Mix deterministic recurrent hot numbers + rotating harmonic cadence
    if (idx % 2 === 0) {
      nums.add(7);
      nums.add(23);
    }
    let cursor = (idx * anchorStride + 11) % 90;
    while (nums.size < 5) {
      nums.add((cursor % 90) + 1);
      cursor += 13 + (idx % 5);
    }
    const day = String((idx % 28) + 1).padStart(2, '0');
    const month = String((Math.floor(idx / 28) % 12) + 1).padStart(2, '0');
    const year = 2024 + Math.floor(idx / 336);
    const prevWinners = nums;
    const machineNums = withMachine
      ? Array.from(prevWinners).map((v) => ((v + 1) % 90) + 1)
      : [];
    return {
      id: `${drawName}-${idx}`,
      drawName,
      date: `${day}/${month}/${year}`,
      gagnants: Array.from(nums).sort((a, b) => a - b),
      machine: machineNums,
      version: 1,
    };
  });
};

describe('DNA Gene Detection Precision & Pre-Prediction Application', () => {
  it('emits non-constant deterministic signals across all 25 canonical AlgoKeys and masks MACHINE_TRANSFER when absent', () => {
    const historyNoMachine = makeStructuredHistory('Fortune Thursday', 36, false);
    const matA = computeCausalChannelMatrixFromPast(historyNoMachine, false);
    const matB = computeCausalChannelMatrixFromPast(historyNoMachine, false);

    expect(matA).toEqual(matB);

    const activeCanonical = CANONICAL_ALGO_DEFINITIONS
      .map((d) => d.key)
      .filter((k) => !RETIRED_ALGO_WEIGHT_KEYS.has(k));
    expect(activeCanonical.length).toBe(25);

    const previouslyStarved: AlgoKey[] = [
      AlgoKey.TEMPORAL,
      AlgoKey.BAYES,
      AlgoKey.SPECTRAL,
      AlgoKey.FRACTAL,
      AlgoKey.ISOLATION_ANOMALY,
      AlgoKey.GAP_CADENCE,
      AlgoKey.SEQUENCE_PATTERN,
    ];

    previouslyStarved.forEach((key) => {
      const vals = Array.from({ length: 90 }, (_, i) => matA[i + 1][key] ?? 0);
      const minV = Math.min(...vals);
      const maxV = Math.max(...vals);
      expect(maxV - minV).toBeGreaterThan(0.5);
    });

    for (let n = 1; n <= 90; n++) {
      expect(matA[n][AlgoKey.MACHINE_TRANSFER]).toBe(0);
    }

    const historyWithMachine = makeStructuredHistory('National', 36, true);
    const matMach = computeCausalChannelMatrixFromPast(historyWithMachine, true);
    const machVals = Array.from({ length: 90 }, (_, i) => matMach[i + 1][AlgoKey.MACHINE_TRANSFER] ?? 0);
    expect(Math.max(...machVals)).toBeGreaterThan(0);
  });

  it('evaluates empirical proof without signal starvation on Bayesian/Spectral/Fractal/Temporal/Anomaly genes', () => {
    const history = makeStructuredHistory('Fortune Thursday', 32, false);
    const proofA = evaluateAlgoEmpiricalProof('Fortune Thursday', history);
    const proofB = evaluateAlgoEmpiricalProof('Fortune Thursday', history);

    expect(proofA).toEqual(proofB);
    expect(proofA[AlgoKey.MACHINE_TRANSFER].hasProof).toBe(false);
    expect(proofA[AlgoKey.MACHINE_TRANSFER].empiricalHitRate).toBe(0);

    // Previously starved channels must exhibit genuine spread away from flat 0.5 AUC
    const inspected: AlgoKey[] = [AlgoKey.TEMPORAL, AlgoKey.BAYES, AlgoKey.SPECTRAL, AlgoKey.FRACTAL, AlgoKey.ISOLATION_ANOMALY];
    const nonTrivialCount = inspected.filter(
      (k) => Math.abs((proofA[k]?.aucMean ?? 0.5) - 0.5) > 1e-4
    ).length;
    expect(nonTrivialCount).toBeGreaterThanOrEqual(4);
  });

  it('discovers dormant-gene marginal AUC and winner contrast when weight is zero while keeping ablation zeroed', () => {
    const zeroedWeights: AlgoWeights = { ...getDefaultWeights(), [AlgoKey.SPECTRAL]: 0 };
    const normWeights = normalizeWeights(zeroedWeights);
    normWeights[AlgoKey.SPECTRAL] = 0;

    const channelKeys = Object.values(AlgoKey).filter((k) => !RETIRED_ALGO_WEIGHT_KEYS.has(k));
    const algoScores: Record<string, Float32Array> = {};
    channelKeys.forEach((k) => {
      const arr = new Float32Array(91);
      for (let num = 1; num <= 90; num++) {
        const isWinner = num <= 5;
        arr[num] = k === AlgoKey.SPECTRAL
          ? (isWinner ? 0.95 : 0.15)
          : 0.50 + (((num * 7) % 13) - 6) / 100.0;
      }
      algoScores[k] = arr;
    });

    const report = computeChannelAttribution({
      channelKeys,
      algoScores,
      weights: normWeights as Record<string, number>,
      actualWinners: [1, 2, 3, 4, 5],
      top5Predicted: [6, 7, 8, 9, 10],
    });

    const spectralRow = report.find((c) => c.key === AlgoKey.SPECTRAL);
    expect(spectralRow).toBeDefined();
    expect(spectralRow!.deltaHitsTop5Ablation).toBe(0);
    expect(spectralRow!.deltaBrierAblation).toBe(0);
    expect(spectralRow!.channelAuc).toBeGreaterThan(0.9);
    expect(spectralRow!.marginalWinnerContrast).toBeGreaterThan(0);
    expect(spectralRow!.marginalLogLossGain).toBeGreaterThan(0);
  });

  it('runs deterministic genomic audit with Mann-Whitney AUC and strict Machine silencing', async () => {
    const history = makeStructuredHistory('Fortune Thursday', 28, false);
    const weights = getDefaultWeights();
    const auditA = await runGenomicAudit('Fortune Thursday', history, weights);
    const auditB = await runGenomicAudit('Fortune Thursday', history, weights);

    expect(auditA.genomicHarmonyIndex).toBe(auditB.genomicHarmonyIndex);
    expect(auditA.recommendedWeights).toEqual(auditB.recommendedWeights);
    expect(auditA.recommendedWeights[AlgoKey.MACHINE_TRANSFER]).toBe(0);

    const machGene = auditA.allGenes.find((g) => g.key === AlgoKey.MACHINE_TRANSFER);
    expect(machGene).toBeDefined();
    expect(machGene!.recommendedWeight).toBe(0);
    expect(machGene!.resonanceScore).toBe(0);
    expect(machGene!.totalHits).toBe(0);
  });

  it('applies Epistatic Codon Synergy consistently across calculateScores, applyPCADenoising, and full prediction pipeline', async () => {
    const history = makeStructuredHistory('Fortune Thursday', 28, false);
    const features = await extractFeatures('Fortune Thursday', history, history.length);
    const baseWeights = getDefaultWeights();
    baseWeights[AlgoKey.MACHINE_TRANSFER] = 0;
    const weights = normalizeWeights(baseWeights);
    const advMetrics = await computeAdvancedMetrics(history, 'Fortune Thursday');

    const baselineScored = calculateScores(features, weights, advMetrics, history, 0.9, 'Fortune Thursday');

    const topBreakNum = baselineScored[0].num;
    const genomicMetrics = {
      ...advMetrics,
      genomicContext: {
        inoculationMode: 'CODON_LOCK' as const,
        selectedGeneKeys: [AlgoKey.FREQUENCY, AlgoKey.BAYES],
        selectedCodonIds: ['CODON_FREQ_BAYES'],
        epistaticCouplings: [
          {
            geneA: AlgoKey.FREQUENCY,
            geneB: AlgoKey.BAYES,
            labelA: 'Fréquence',
            labelB: 'Bayésien',
            couplingStrength: 0.85,
            classification: 'SYNERGISTIC_AMPLIFIER' as const,
            evidenceSources: 3,
          },
        ],
        codons: [
          {
            id: 'CODON_FREQ_BAYES',
            genes: [AlgoKey.FREQUENCY, AlgoKey.BAYES],
            labels: ['Fréquence', 'Bayésien'],
            arm: 'STOCHASTIC_INFERENCE' as const,
            cohesionScore: 88,
            combinedWeight: 0.25,
            synergyLift: 0.85,
            description: 'Codon test',
          },
        ],
      },
    };

    const epistaticScored = calculateScores(features, weights, genomicMetrics, history, 0.9, 'Fortune Thursday');
    const anyBoost = epistaticScored.some((s) => Math.abs(s.explainability?.epistaticBoost || 0) > 1e-6);
    expect(anyBoost).toBe(true);

    const denoised = await applyPCADenoising(epistaticScored, weights, genomicMetrics, 0.9);
    const denoisedByNum = denoised.find((d) => d.num === topBreakNum);
    expect(denoisedByNum).toBeDefined();
    expect(Number.isFinite(denoisedByNum!.explainability?.epistaticBoost)).toBe(true);
    const shapTotal = Object.values(denoisedByNum!.explainability?.shapValues || {}).reduce((a, b) => a + b, 0);
    expect(shapTotal).toBeCloseTo(denoisedByNum!.score, 6);

    // End-to-end prediction core with genomic profile inoculation
    const profile = await detectAndSynthesizeGenomicProfile('Fortune Thursday', history, weights);
    const boostedProfile = applyGenomicInoculation(profile, {
      mode: 'GENE_BOOST',
      selectedGeneKeys: [AlgoKey.SPECTRAL, AlgoKey.TEMPORAL],
    });

    const predAuto = await generateMasterPredictionCore(
      'Fortune Thursday',
      history,
      history.length,
      profile.appliedWeights,
      {
        genomicContext: {
          inoculationMode: profile.inoculationMode,
          activePresetId: profile.activePresetId,
          selectedGeneKeys: profile.selectedGeneKeys,
          selectedCodonIds: profile.selectedCodonIds,
          inoculatedWeights: profile.appliedWeights,
          codons: profile.codons,
          epistaticCouplings: profile.epistaticCouplings,
          sequenceSignature: profile.sequenceSignature,
        },
      }
    );

    const predBoost = await generateMasterPredictionCore(
      'Fortune Thursday',
      history,
      history.length,
      boostedProfile.appliedWeights,
      {
        genomicContext: {
          inoculationMode: boostedProfile.inoculationMode,
          activePresetId: boostedProfile.activePresetId,
          selectedGeneKeys: boostedProfile.selectedGeneKeys,
          selectedCodonIds: boostedProfile.selectedCodonIds,
          inoculatedWeights: boostedProfile.appliedWeights,
          codons: boostedProfile.codons,
          epistaticCouplings: boostedProfile.epistaticCouplings,
          sequenceSignature: boostedProfile.sequenceSignature,
        },
      }
    );

    expect(predAuto.walkForwardCalibration?.channelWeights?.[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    expect(predBoost.walkForwardCalibration?.channelWeights?.[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    expect(predBoost.walkForwardCalibration?.channelWeights?.[AlgoKey.SPECTRAL]).toBeGreaterThan(
      predAuto.walkForwardCalibration?.channelWeights?.[AlgoKey.SPECTRAL] ?? 0
    );
    expect(predBoost.genomicProfileSignature).toBe(boostedProfile.sequenceSignature);
    expect(predBoost.ballTraceability).toBeDefined();
    expect(Object.keys(predBoost.ballTraceability || {}).length).toBeGreaterThanOrEqual(5);
  });
});

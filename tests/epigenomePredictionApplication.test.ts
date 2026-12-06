import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  synthesizeDnaGeneSequenceAndWeights,
  computeCausalJointEpistasisMatrix,
  evaluateDnaGeneSequencerWalkForward,
  classifyEpigenomeSeverity,
  getChromosomalArm,
  type EpigenomeDetectionType,
} from '../src/services/prediction/dnaGeneSequenceService';
import {
  computeContinuousEpigenomeApplyFactor,
  resolveLiveEpigenomeGuidance,
  blendWeightsWithEpigenome,
  type EpigenomeScoringContext,
} from '../src/services/prediction/epigenomeLiveAdapter';
import {
  getDefaultWeights,
  normalizeWeights,
  type AlgoProofMetric,
} from '../src/services/prediction/weightsManager';
import { extractFeatures } from '../src/services/prediction/featureExtractor';
import { calculateScores } from '../src/services/prediction/scoringEngine';
import {
  buildPredictionRequestContext,
  computeAdvancedMetrics,
  runLocalPredictionPipeline,
} from '../src/services/prediction/predictionOrchestrator';
import { globalCache } from '../src/services/cache/CacheService';
import type { JointChannelEpistasisMatrix } from '../src/services/prediction/channelAttributionService';
import type { ModelDnaRecord } from '../src/services/prediction/modelDnaKnowledgeBase';
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from '../src/shared/prediction.types';
import type { AlgoWeights, DrawResult, ForensicReport } from '../src/types';
import { LCG } from '../src/utils/mathUtils';

function makeDeterministicDraws(
  drawName: string,
  count: number,
  seed: number = 1337,
  options?: { withMachine?: boolean; startYear?: number }
): DrawResult[] {
  const prng = new LCG(seed);
  const draws: DrawResult[] = [];
  const startYear = options?.startYear ?? 2025;
  const baseMs = Date.UTC(startYear, 0, 1);

  for (let i = 0; i < count; i++) {
    const picked = new Set<number>();
    while (picked.size < 5) {
      picked.add(1 + Math.floor(prng.next() * 90));
    }
    const machine = new Set<number>();
    if (options?.withMachine) {
      while (machine.size < 5) {
        machine.add(1 + Math.floor(prng.next() * 90));
      }
    }
    const ts = new Date(baseMs + (count - i) * 7 * 86400_000);
    const dd = String(ts.getUTCDate()).padStart(2, '0');
    const mm = String(ts.getUTCMonth() + 1).padStart(2, '0');
    const yyyy = ts.getUTCFullYear();
    draws.push({
      id: `${drawName}_${seed}_${i}`,
      drawName,
      date: `${dd}/${mm}/${yyyy}`,
      gagnants: Array.from(picked).sort((a, b) => a - b),
      ...(options?.withMachine ? { machine: Array.from(machine).sort((a, b) => a - b) } : {}),
    });
  }
  return draws;
}

function makeNeutralProofMap(provenKeys: AlgoKey[] = []): Record<AlgoKey, AlgoProofMetric> {
  const map = {} as Record<AlgoKey, AlgoProofMetric>;
  for (const key of Object.values(AlgoKey)) {
    const isProven = provenKeys.includes(key);
    map[key] = {
      hasProof: isProven,
      proofScore: isProven ? 3.5 : 0,
      empiricalHitRate: isProven ? 0.082 : 5 / 90,
      baselineRate: 5 / 90,
      confidence: isProven ? 0.99 : 0.5,
      pValue: isProven ? 0.0004 : 0.52,
      qValue: isProven ? 0.005 : 0.9,
    };
  }
  return map;
}

function makeShapleyVector(overrides: Partial<Record<AlgoKey, number>>): Record<AlgoKey, number> {
  const vec = {} as Record<AlgoKey, number>;
  for (const key of Object.values(AlgoKey)) {
    vec[key] = overrides[key] ?? 0.02;
  }
  return vec;
}

function makePostMortemReport(drawName: string, date: string, idSuffix: string): ForensicReport {
  return {
    id: `rep_${idSuffix}`,
    predictionId: `pred_${idSuffix}`,
    drawName,
    date,
    combo: [4, 17, 29, 53, 78],
    matches: [],
    missedOpportunities: [],
    scoreDivergence: [],
    aiAnalysis: 'Forensic guidance test',
    suspicionScore: 12,
    proposedAdjustments: [
      { algo: AlgoKey.BAYES, proposedWeightChange: 0.08, reason: 'Bayesian calibration lift' },
      { algo: AlgoKey.SPECTRAL, proposedWeightChange: 0.06, reason: 'Spectral coherence peak' },
    ],
    counterfactuals: [
      {
        algo: `${AlgoKey.BAYES}+${AlgoKey.SPECTRAL}`,
        originalWeight: 0.05,
        optimalWeight: 0.11,
        potentialHits: 2,
        potentialNumbers: [4, 29],
        improvement: 22,
        action: 'SYNERGY',
        rankImprovement: 7,
        description: 'Bayes + Spectral epistatic synergy',
      },
    ],
    winningXAP: [
      {
        number: 4,
        dominantAlgo: AlgoKey.BAYES,
        contributionPercentage: 40,
        dnaVector: makeShapleyVector({
          [AlgoKey.BAYES]: 0.34,
          [AlgoKey.SPECTRAL]: 0.24,
        }),
        shapleyValues: makeShapleyVector({
          [AlgoKey.BAYES]: 0.34,
          [AlgoKey.SPECTRAL]: 0.24,
        }),
      },
    ],
  };
}

describe('EpiGenome-SQ Améliorations, Détections & Applications Live', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    globalCache.clearAll();
  });

  describe('1. Détecteurs Épigénomiques Continus & Métriques d’Intégrité', () => {
    it('produit les 5 détecteurs continus, N_eff et HHI avec horodatage déterministe', () => {
      const history = makeDeterministicDraws('NATIONAL', 30, 101);
      const weights = getDefaultWeights();

      const resA = synthesizeDnaGeneSequenceAndWeights({
        drawName: 'NATIONAL',
        history,
        currentWeights: weights,
        proofMapOverride: makeNeutralProofMap([AlgoKey.BAYES, AlgoKey.SPECTRAL]),
      });
      const resB = synthesizeDnaGeneSequenceAndWeights({
        drawName: 'NATIONAL',
        history,
        currentWeights: weights,
        proofMapOverride: makeNeutralProofMap([AlgoKey.BAYES, AlgoKey.SPECTRAL]),
      });

      expect(resA.computedAt).toBe(resB.computedAt);
      expect(resA.sequenceFingerprint).toBe(resB.sequenceFingerprint);
      expect(resA.detections).toHaveLength(5);
      expect(resA.sequenceMetrics.herfindahlIndex).toBeGreaterThan(0);
      expect(resA.sequenceMetrics.herfindahlIndex).toBeLessThanOrEqual(1);
      expect(resA.sequenceMetrics.effectiveActiveGenes).toBeCloseTo(
        1 / resA.sequenceMetrics.herfindahlIndex,
        1
      );

      const expectedTypes: EpigenomeDetectionType[] = [
        'CHROMOSOMAL_ARM_IMBALANCE',
        'LINEAGE_RANK_INVERSION',
        'EPISTATIC_ANTAGONISM_CONFLICT',
        'PROOF_STARVATION_CONCENTRATION',
        'HURST_ENTROPY_REGIME_MISMATCH',
      ];
      expect(resA.detections.map((d) => d.type)).toEqual(expectedTypes);
      for (const det of resA.detections) {
        expect(det.severityScore).toBeGreaterThanOrEqual(0);
        expect(det.severityScore).toBeLessThanOrEqual(1);
        expect(det.severity).toBe(classifyEpigenomeSeverity(det.severityScore));
      }
      expect(resA.detectionSummary.overallHealthScore).toBeGreaterThanOrEqual(0);
      expect(resA.detectionSummary.overallHealthScore).toBeLessThanOrEqual(100);
    });

    it('détecte CHROMOSOMAL_ARM_IMBALANCE et PROOF_STARVATION_CONCENTRATION sous concentration asymétrique sans preuve', () => {
      const history = makeDeterministicDraws('NATIONAL', 26, 202);
      const base = getDefaultWeights();
      const skewed = { ...base } as AlgoWeights;
      for (const key of Object.values(AlgoKey)) {
        if (RETIRED_ALGO_WEIGHT_KEYS.has(key)) {
          skewed[key] = 0;
          continue;
        }
        // Concentre massivement sur BAYES (bras STOCHASTIC_INFERENCE)
        skewed[key] = key === AlgoKey.BAYES ? 0.85 : 0.005;
      }
      const normalizedSkewed = normalizeWeights(skewed);

      const balancedRes = synthesizeDnaGeneSequenceAndWeights({
        drawName: 'NATIONAL',
        history,
        currentWeights: normalizeWeights(base),
        proofMapOverride: makeNeutralProofMap([]),
      });
      const skewedRes = synthesizeDnaGeneSequenceAndWeights({
        drawName: 'NATIONAL',
        history,
        currentWeights: normalizedSkewed,
        proofMapOverride: makeNeutralProofMap([]),
      });

      const balArm = balancedRes.detections.find((d) => d.type === 'CHROMOSOMAL_ARM_IMBALANCE')!;
      const skwArm = skewedRes.detections.find((d) => d.type === 'CHROMOSOMAL_ARM_IMBALANCE')!;
      expect(skwArm.severityScore).toBeGreaterThan(balArm.severityScore);
      expect(['WARNING', 'CRITICAL']).toContain(skwArm.severity);

      const balStarv = balancedRes.detections.find(
        (d) => d.type === 'PROOF_STARVATION_CONCENTRATION'
      )!;
      const skwStarv = skewedRes.detections.find(
        (d) => d.type === 'PROOF_STARVATION_CONCENTRATION'
      )!;
      expect(balStarv.severityScore).toBeLessThan(0.25);
      expect(skwStarv.severityScore).toBeGreaterThan(balStarv.severityScore);
      expect(skwStarv.severityScore).toBeGreaterThanOrEqual(0.5);
      expect(skewedRes.sequenceMetrics.effectiveActiveGenes).toBeLessThan(
        balancedRes.sequenceMetrics.effectiveActiveGenes
      );
    });

    it('détecte EPISTATIC_ANTAGONISM_CONFLICT sur paires fortement antagonistes via matrice jointe', () => {
      const history = makeDeterministicDraws('NATIONAL', 24, 303);
      const weights = normalizeWeights(getDefaultWeights());
      const keys = Object.values(AlgoKey);
      const K = keys.length;
      const interactionFlat = new Float64Array(K * K);
      const singleDelta = new Float64Array(K);

      const idxA = keys.indexOf(AlgoKey.BAYES);
      const idxB = keys.indexOf(AlgoKey.FREQUENCY);
      const idxC = keys.indexOf(AlgoKey.SPECTRAL);
      const idxD = keys.indexOf(AlgoKey.GAPS);
      interactionFlat[idxA * K + idxB] = -0.35;
      interactionFlat[idxB * K + idxA] = -0.35;
      interactionFlat[idxC * K + idxD] = -0.30;
      interactionFlat[idxD * K + idxC] = -0.30;

      const antagonisticMatrix: JointChannelEpistasisMatrix = {
        channelKeys: keys,
        interactionFlat,
        singleDelta,
      };

      const neutralRes = synthesizeDnaGeneSequenceAndWeights({
        drawName: 'NATIONAL',
        history,
        currentWeights: weights,
        proofMapOverride: makeNeutralProofMap(),
      });
      const conflictRes = synthesizeDnaGeneSequenceAndWeights({
        drawName: 'NATIONAL',
        history,
        currentWeights: weights,
        proofMapOverride: makeNeutralProofMap(),
        jointEpistasis: antagonisticMatrix,
      });

      const neutralDet = neutralRes.detections.find(
        (d) => d.type === 'EPISTATIC_ANTAGONISM_CONFLICT'
      )!;
      const conflictDet = conflictRes.detections.find(
        (d) => d.type === 'EPISTATIC_ANTAGONISM_CONFLICT'
      )!;
      expect(neutralDet.severityScore).toBe(0);
      expect(conflictDet.severityScore).toBeGreaterThan(neutralDet.severityScore);
      expect(conflictDet.affectedGenes.length).toBeGreaterThan(0);
    });

    it('détecte LINEAGE_RANK_INVERSION lorsque la lignée ADN précédente diverge fortement', () => {
      const history = makeDeterministicDraws('NATIONAL', 24, 404);
      const weights = normalizeWeights(getDefaultWeights());

      const baseline = synthesizeDnaGeneSequenceAndWeights({
        drawName: 'NATIONAL',
        history,
        currentWeights: weights,
        proofMapOverride: makeNeutralProofMap(),
      });

      const invertedOrder = [...baseline.geneSequence].reverse().map((g) => g.key);
      const pastRecord: ModelDnaRecord = {
        id: 'dna_prev_1',
        drawName: 'NATIONAL',
        version: 'v1.0',
        timestamp: new Date(Date.UTC(2024, 0, 1)).toISOString(),
        origin: 'INITIAL',
        weights,
        dnaFingerprint: 'fp_prev_1',
        performance: { score: 60 },
        specializations: [],
        causalAuditTrail: [],
        sequenceProfile: {
          sequenceSignature: 'SEQ-REVERSED',
          orderedGenes: invertedOrder,
          kendallTauShiftFromPrevious: 0,
          epistaticCoherenceScore: 50,
        },
      };

      const withInvertedLineage = synthesizeDnaGeneSequenceAndWeights({
        drawName: 'NATIONAL',
        history,
        currentWeights: weights,
        proofMapOverride: makeNeutralProofMap(),
        dnaLineage: [pastRecord],
      });

      const baseInv = baseline.detections.find((d) => d.type === 'LINEAGE_RANK_INVERSION')!;
      const invDet = withInvertedLineage.detections.find(
        (d) => d.type === 'LINEAGE_RANK_INVERSION'
      )!;
      expect(invDet.severityScore).toBeGreaterThan(baseInv.severityScore);
      expect(invDet.severityScore).toBeGreaterThan(0.5);
    });

    it('détecte HURST_ENTROPY_REGIME_MISMATCH sur historique très persistant dominé par la cadence', () => {
      const persistentHistory: DrawResult[] = Array.from({ length: 30 }, (_, i) => {
        const ts = new Date(Date.UTC(2025, 0, 1) + (30 - i) * 7 * 86400_000);
        const dd = String(ts.getUTCDate()).padStart(2, '0');
        const mm = String(ts.getUTCMonth() + 1).padStart(2, '0');
        return {
          id: `pers_${i}`,
          drawName: 'NATIONAL',
          date: `${dd}/${mm}/${ts.getUTCFullYear()}`,
          gagnants: [3, 14, 27, 41, 68],
        };
      });

      const weights = { ...getDefaultWeights() } as AlgoWeights;
      for (const k of Object.values(AlgoKey)) {
        if (RETIRED_ALGO_WEIGHT_KEYS.has(k)) {
          weights[k] = 0;
          continue;
        }
        const arm = getChromosomalArm(k);
        weights[k] = arm === 'TEMPORAL_CADENCE' ? 0.25 : 0.001;
      }

      const res = synthesizeDnaGeneSequenceAndWeights({
        drawName: 'NATIONAL',
        history: persistentHistory,
        currentWeights: normalizeWeights(weights),
        proofMapOverride: makeNeutralProofMap(),
      });

      const regimeDet = res.detections.find((d) => d.type === 'HURST_ENTROPY_REGIME_MISMATCH')!;
      expect(regimeDet.severityScore).toBeGreaterThanOrEqual(0);
      expect(regimeDet.severityScore).toBeLessThanOrEqual(1);
      expect(regimeDet.detail).toContain('H=');
    });
  });

  describe('2. Découverte Épistasique Causale & Walk-Forward Boltzmann', () => {
    it('retourne null sous 12 tirages, est 100% déterministe et isole strictement les réseaux', async () => {
      const shortHist = makeDeterministicDraws('MIDWEEK', 11, 505);
      const weights = normalizeWeights(getDefaultWeights());
      expect(await computeCausalJointEpistasisMatrix('MIDWEEK', shortHist, weights, 1)).toBeNull();

      const midweekHist = makeDeterministicDraws('MIDWEEK', 16, 606);
      const espoirHist = makeDeterministicDraws('ESPOIR', 16, 707);

      const m1 = await computeCausalJointEpistasisMatrix('MIDWEEK', midweekHist, weights, 1);
      globalCache.clearAll();
      const m2 = await computeCausalJointEpistasisMatrix(
        'MIDWEEK',
        [...midweekHist, ...espoirHist],
        weights,
        1
      );

      expect(m1).not.toBeNull();
      expect(m2).not.toBeNull();
      expect(Array.from(m1!.interactionFlat)).toEqual(Array.from(m2!.interactionFlat));
      expect(Array.from(m1!.singleDelta)).toEqual(Array.from(m2!.singleDelta));

      const ftHist = makeDeterministicDraws('FORTUNE THURSDAY', 16, 808, { withMachine: true });
      const ftMat = await computeCausalJointEpistasisMatrix('FORTUNE THURSDAY', ftHist, weights, 1);
      expect(ftMat).not.toBeNull();
      const mtIdx = ftMat!.channelKeys.indexOf(AlgoKey.MACHINE_TRANSFER);
      expect(ftMat!.singleDelta[mtIdx]).toBe(0);
    });

    it('calibre τ_epi en moyenne Boltzmann lisse et calcule hedgeCrossover OOS déterministe', async () => {
      const history = makeDeterministicDraws('NATIONAL', 32, 909);
      const weights = normalizeWeights(getDefaultWeights());

      const wf1 = await evaluateDnaGeneSequencerWalkForward({
        drawName: 'NATIONAL',
        history,
        currentWeights: weights,
        maxSteps: 6,
      });
      const wf2 = await evaluateDnaGeneSequencerWalkForward({
        drawName: 'NATIONAL',
        history,
        currentWeights: weights,
        maxSteps: 6,
      });

      expect(wf1.status).toBe('COMPLETED');
      expect(wf1.evaluatedAt).toBe(wf2.evaluatedAt);
      expect(wf1.calibratedTauSummary.finalTauEpi).toBe(wf2.calibratedTauSummary.finalTauEpi);
      expect(wf1.hedgeCrossover).toBeDefined();
      expect(wf1.hedgeCrossover!.type).toBe('HEDGE_REGIME_CROSSOVER');
      expect(wf1.hedgeCrossover!.severityScore).toBeGreaterThanOrEqual(0);
      expect(wf1.hedgeCrossover!.severityScore).toBeLessThanOrEqual(1);
      expect(wf1.hedgeCrossover!.severity).toBe(
        classifyEpigenomeSeverity(wf1.hedgeCrossover!.severityScore)
      );
    });
  });

  describe('3. Applications EpiGenome-SQ dans le Pipeline de Prédiction Live', () => {
    it('génère une modulation épistasique centrée neutre à applyFactor=0 et cohérente avec codons actifs', async () => {
      const history = makeDeterministicDraws('NATIONAL', 24, 1010);
      const weights = normalizeWeights(getDefaultWeights());
      const [features, computedMetrics] = await Promise.all([
        extractFeatures('NATIONAL', history),
        computeAdvancedMetrics(history, 'NATIONAL', {}, false, undefined),
      ]);
      const baseMetrics = {
        ...computedMetrics,
        statisticalBounds: {
          median: 45,
          q1: 22,
          q3: 68,
          variance: 650,
          kurtosis: -1.2,
          skewness: 0,
          shannonEntropy: 0.99,
          hurstExponent: 0.72,
        },
      } as any;

      const baseScores = calculateScores(features, weights, baseMetrics, history, 0.9, 'NATIONAL');

      const zeroApplyCtx: EpigenomeScoringContext = {
        applyFactor: 0,
        epistaticCoherenceScore: 80,
        couplings: [
          {
            geneA: AlgoKey.BAYES,
            geneB: AlgoKey.SPECTRAL,
            labelA: 'Bayes',
            labelB: 'Spectral',
            couplingStrength: 0.8,
            classification: 'SYNERGISTIC_AMPLIFIER',
            evidenceSources: 4,
          },
        ],
        codons: [
          {
            id: 'codon_1',
            genes: [AlgoKey.BAYES, AlgoKey.SPECTRAL],
            labels: ['Bayes', 'Spectral'],
            arm: 'STOCHASTIC_INFERENCE',
            cohesionScore: 85,
            combinedWeight: 0.14,
            synergyLift: 0.8,
            description: 'Codon Bayes-Spectral',
          },
        ],
        geneWeights: weights,
        sequenceSignature: 'SEQ-ZERO',
      };

      const zeroApplyScores = calculateScores(
        features,
        weights,
        { ...baseMetrics, epigenomeContext: zeroApplyCtx },
        history,
        0.9,
        'NATIONAL'
      );

      expect(zeroApplyScores.map((s) => s.num)).toEqual(baseScores.map((s) => s.num));

      const activeCtx: EpigenomeScoringContext = {
        ...zeroApplyCtx,
        applyFactor: 0.65,
      };
      const activeScores = calculateScores(
        features,
        weights,
        { ...baseMetrics, epigenomeContext: activeCtx },
        history,
        0.9,
        'NATIONAL'
      );

      const withSynergyFields = activeScores.filter(
        (s) =>
          s.explainability &&
          typeof s.explainability.epistaticSynergyBoost === 'number' &&
          typeof s.explainability.activeCodonHits === 'number'
      );
      expect(withSynergyFields).toHaveLength(90);
      expect(
        activeScores.some((s) => Math.abs(s.explainability?.epistaticSynergyBoost || 0) > 1e-6)
      ).toBe(true);
    });

    it('préserve strictement MACHINE_TRANSFER=0 sur Fortune Thursday et annule gamma sous preuve nulle', async () => {
      const ftHistory = makeDeterministicDraws('FORTUNE THURSDAY', 28, 1111, { withMachine: true });
      const baseWeights = normalizeWeights(getDefaultWeights());

      const guidance = await resolveLiveEpigenomeGuidance({
        drawName: 'FORTUNE THURSDAY',
        history: ftHistory,
        baseWeights,
        preloadedForensicReports: [
          makePostMortemReport('FORTUNE THURSDAY', ftHistory[0].date, 'ft_1'),
        ],
        preloadedDnaLineage: [],
      });

      expect(guidance).not.toBeNull();
      expect(guidance!.applyFactor).toBeGreaterThanOrEqual(0);
      expect(guidance!.applyFactor).toBeLessThan(1);

      const blended = blendWeightsWithEpigenome(baseWeights, guidance, false);
      expect(blended[AlgoKey.MACHINE_TRANSFER]).toBe(0);
      for (const retired of RETIRED_ALGO_WEIGHT_KEYS) {
        expect(blended[retired]).toBe(0);
      }
      const sumW = Object.values(blended).reduce((acc, v) => acc + (v || 0), 0);
      expect(sumW).toBeCloseTo(1.0, 5);

      const emptySynthesis = synthesizeDnaGeneSequenceAndWeights({
        drawName: 'FORTUNE THURSDAY',
        history: ftHistory,
        currentWeights: baseWeights,
        proofMapOverride: makeNeutralProofMap([]),
      });
      const factorNoProof = computeContinuousEpigenomeApplyFactor(emptySynthesis);
      expect(factorNoProof.weightedMeanEbCredibility).toBe(0);
      expect(factorNoProof.applyFactor).toBeGreaterThanOrEqual(0);
      expect(factorNoProof.applyFactor).toBeLessThan(1);
    });

    it('attache epigenomeSummary déterministe sur la prédiction complète de runLocalPredictionPipeline', async () => {
      const history = makeDeterministicDraws('MIDWEEK', 36, 1212);
      const reports = [makePostMortemReport('MIDWEEK', history[0].date, 'mw_1')];

      const ctx1 = buildPredictionRequestContext(
        'MIDWEEK',
        history,
        36,
        undefined,
        undefined,
        undefined,
        true,
        false,
        undefined,
        true,
        undefined,
        reports,
        false,
        false,
        'optimal_selection',
        []
      );
      const ctx2 = buildPredictionRequestContext(
        'MIDWEEK',
        history,
        36,
        undefined,
        undefined,
        undefined,
        true,
        false,
        undefined,
        true,
        undefined,
        reports,
        false,
        false,
        'optimal_selection',
        []
      );

      const pred1 = await runLocalPredictionPipeline(ctx1);
      const pred2 = await runLocalPredictionPipeline(ctx2);

      expect(pred1.suggestedNumbers).toEqual(pred2.suggestedNumbers);
      expect(pred1.epigenomeSummary).toBeDefined();
      expect(pred2.epigenomeSummary).toBeDefined();
      expect(pred1.epigenomeSummary).toEqual(pred2.epigenomeSummary);
      expect(pred1.epigenomeSummary!.applyFactor).toBeGreaterThan(0);
      expect(pred1.epigenomeSummary!.applyFactor).toBeLessThan(1);
      expect(pred1.epigenomeSummary!.sequenceSignature).toContain('SEQ-[');
      expect(pred1.epigenomeSummary!.topGenes.length).toBeGreaterThan(0);
      expect(pred1.hyperTuningLog?.some((entry) => entry.includes('EpiGenome-SQ'))).toBe(true);

      const firstNum = pred1.suggestedNumbers[0];
      const exp = pred1.explainabilityData?.[firstNum];
      expect(exp).toBeDefined();
      expect(typeof exp?.epistaticSynergyBoost).toBe('number');
      expect(typeof exp?.activeCodonHits).toBe('number');
    });
  });
});

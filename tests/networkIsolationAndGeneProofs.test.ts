import { describe, it, expect, beforeEach } from 'vitest';
import {
  ALL_DRAWS,
  DRAW_SCHEDULE,
  resolveCanonicalOfficialDrawName,
} from '../src/constants';
import {
  appendSingleDrawToStore,
  clearStoreTimeline,
  getStoreDrawCount,
} from '../src/services/wasm/inMemoryStoreBridge';
import { globalCache } from '../src/services/cache/CacheService';
import { algorithmRegistry, type AlgorithmContext } from '../src/services/prediction/algorithmRegistry';
import '../src/services/prediction/algorithms';
import { extractFeatures } from '../src/services/prediction/featureExtractor';
import {
  buildPredictionRequestContext,
  computeAdvancedMetrics,
  runLocalPredictionPipeline,
} from '../src/services/prediction/predictionOrchestrator';
import { calculateStatisticalBounds } from '../src/services/mathService';
import { deriveSeedFromHistory } from '../src/utils/deterministicSeed';
import {
  synthesizeDnaGeneSequenceAndWeights,
  classifyEpigenomeSeverity,
} from '../src/services/prediction/dnaGeneSequenceService';
import { resolveLiveEpigenomeGuidance } from '../src/services/prediction/epigenomeLiveAdapter';
import {
  getDefaultWeights,
  normalizeWeights,
  type AlgoProofMetric,
} from '../src/services/prediction/weightsManager';
import type { JointChannelEpistasisMatrix } from '../src/services/prediction/channelAttributionService';
import type { ModelDnaRecord } from '../src/services/prediction/modelDnaKnowledgeBase';
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from '../src/shared/prediction.types';
import type { AlgoWeights, DrawResult } from '../src/types';
import { LCG } from '../src/utils/mathUtils';

function makeHistory(
  drawName: string,
  count: number,
  seed: number,
  options?: { withMachine?: boolean; startDayOffset?: number; year?: number }
): DrawResult[] {
  const prng = new LCG(seed);
  const year = options?.year ?? 2025;
  const startOffset = options?.startDayOffset ?? 0;
  const baseMs = Date.UTC(year, 0, 1);
  const draws: DrawResult[] = [];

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
    const ts = new Date(baseMs + (count - i + startOffset) * 86400_000);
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

async function buildAlgoContext(
  drawName: string,
  history: DrawResult[],
  weights: AlgoWeights,
  extra?: Partial<AlgorithmContext>
): Promise<AlgorithmContext> {
  const [features, advancedMetrics] = await Promise.all([
    extractFeatures(drawName, history),
    computeAdvancedMetrics(history, drawName, {}, false, undefined),
  ]);
  const bounds = calculateStatisticalBounds(history);
  return {
    features,
    advancedMetrics,
    history,
    weights: { ...weights },
    algoWeights: { ...weights },
    statisticalBounds: bounds,
    deterministicSeed: deriveSeedFromHistory(history),
    drawName,
    pluginCache: {},
    ...extra,
  };
}

function makeProofMap(overrides?: Partial<Record<AlgoKey, AlgoProofMetric>>): Record<AlgoKey, AlgoProofMetric> {
  const map = {} as Record<AlgoKey, AlgoProofMetric>;
  for (const key of Object.values(AlgoKey)) {
    map[key] = {
      hasProof: false,
      proofScore: 0,
      empiricalHitRate: 5 / 90,
      baselineRate: 5 / 90,
      confidence: 0.75,
      pValue: 0.5,
      qValue: 0.85,
      bhQValue: 0.85,
      aucMean: 0.5,
      rankZScore: 0,
      ebShrinkageFactor: 0.4,
      ...overrides?.[key],
    };
  }
  return map;
}

describe('Audit Isolation Par Tirage (28 Tirages, 24 Gènes Actifs) & Preuves par Gène', () => {
  beforeEach(() => {
    globalCache.clearAll();
  });

  describe('1. Audit des 28 tirages officiels & isolation du store en mémoire', () => {
    it('mappe les 28 tirages officiels sans doublon dans ALL_DRAWS et DRAW_SCHEDULE', () => {
      expect(ALL_DRAWS).toHaveLength(28);
      const uniqueNames = new Set(ALL_DRAWS.map((s) => s.name));
      expect(uniqueNames.size).toBe(28);

      for (const dayTimes of Object.values(DRAW_SCHEDULE)) {
        for (const name of Object.values(dayTimes)) {
          expect(uniqueNames.has(name)).toBe(true);
          expect(resolveCanonicalOfficialDrawName(name)).toBe(name);
        }
      }
    });

    it('isole strictement les timelines du store WASM et les clés de cache par tirage', () => {
      clearStoreTimeline('NATIONAL');
      clearStoreTimeline('ESPOIR');
      clearStoreTimeline('MONDAY SPECIAL');

      const natHist = makeHistory('National', 12, 101);
      const espHist = makeHistory('Espoir', 8, 101);
      const monHist = makeHistory('Monday Special', 5, 202);

      natHist.forEach((d, idx) =>
        appendSingleDrawToStore('NATIONAL', 1735689600 + idx * 86400, d.gagnants, d.machine || [])
      );
      espHist.forEach((d, idx) =>
        appendSingleDrawToStore('ESPOIR', 1735689600 + idx * 86400, d.gagnants, d.machine || [])
      );
      monHist.forEach((d, idx) =>
        appendSingleDrawToStore('MONDAY SPECIAL', 1735689600 + idx * 86400, d.gagnants, d.machine || [])
      );

      expect(getStoreDrawCount('NATIONAL')).toBe(12);
      expect(getStoreDrawCount('ESPOIR')).toBe(8);
      expect(getStoreDrawCount('MONDAY SPECIAL')).toBe(5);

      expect(globalCache.generateKey('history', 'Fortune')).not.toBe(
        globalCache.generateKey('history', 'Fortune Thursday')
      );
    });
  });

  describe('2. Isolation hermétique : les 24 algorithmes restent bit-à-bit invariants quand le cache des autres tirages change', () => {
    it('laisse tous les plugins invariants lorsque des tirages tiers sont chargés en cache', async () => {
      const weights = normalizeWeights(getDefaultWeights());
      const fortuneHist = makeHistory('Fortune', 24, 303, { withMachine: true });

      const ctxEmpty = await buildAlgoContext('Fortune', fortuneHist, weights);
      const scoresEmpty = new Map<AlgoKey, number[]>();
      for (const plugin of algorithmRegistry) {
        plugin.precompute?.(ctxEmpty);
        scoresEmpty.set(
          plugin.key,
          Array.from({ length: 90 }, (_, idx) => plugin.evaluate(idx + 1, ctxEmpty).score)
        );
      }

      const predHist = makeHistory('Premiere Heure', 24, 404, { withMachine: true });
      const espoirHist = makeHistory('Espoir', 24, 505, { withMachine: true });
      const nationalHist = makeHistory('National', 24, 606, { withMachine: true });

      await globalCache.set(globalCache.generateKey('history', 'Premiere Heure'), predHist, 3600, 'Premiere Heure');
      await globalCache.set(globalCache.generateKey('history', 'Espoir'), espoirHist, 3600, 'Espoir');
      await globalCache.set(globalCache.generateKey('history', 'National'), nationalHist, 3600, 'National');

      const ctxPopulated = await buildAlgoContext('Fortune', fortuneHist, weights);

      for (const plugin of algorithmRegistry) {
        plugin.precompute?.(ctxPopulated);
        const popScores = Array.from({ length: 90 }, (_, idx) => plugin.evaluate(idx + 1, ctxPopulated).score);
        const baseScores = scoresEmpty.get(plugin.key)!;
        expect(popScores).toEqual(baseScores);
      }
    });
  });

  describe('3. Validations par Preuves & Détections Continues par Gène', () => {
    it('classifie les 5 statuts de preuve empirique et calcule geneProofOverview avec rigueur', () => {
      const ftHistory = makeHistory('FORTUNE THURSDAY', 26, 111, { withMachine: true });
      const weights = normalizeWeights(getDefaultWeights());

      const proofMap = makeProofMap({
        [AlgoKey.BAYES]: {
          hasProof: true,
          proofScore: 3.4,
          rankZScore: 3.4,
          empiricalHitRate: 0.088,
          baselineRate: 5 / 90,
          confidence: 0.99,
          pValue: 0.00034,
          bhQValue: 0.004,
          qValue: 0.008,
          aucMean: 0.545,
          ebShrinkageFactor: 0.68,
        },
        [AlgoKey.SPECTRAL]: {
          hasProof: false,
          proofScore: 1.9,
          rankZScore: 1.95,
          empiricalHitRate: 0.071,
          baselineRate: 5 / 90,
          confidence: 0.95,
          pValue: 0.025,
          bhQValue: 0.048,
          qValue: 0.28,
          aucMean: 0.522,
          ebShrinkageFactor: 0.68,
        },
        [AlgoKey.FREQUENCY]: {
          hasProof: false,
          proofScore: -2.1,
          rankZScore: -2.1,
          empiricalHitRate: 0.036,
          baselineRate: 5 / 90,
          confidence: 0.95,
          pValue: 0.982,
          bhQValue: 0.99,
          qValue: 1.0,
          aucMean: 0.465,
          ebShrinkageFactor: 0.68,
        },
      });

      const res1 = synthesizeDnaGeneSequenceAndWeights({
        drawName: 'FORTUNE THURSDAY',
        history: ftHistory,
        currentWeights: weights,
        proofMapOverride: proofMap,
      });
      const res2 = synthesizeDnaGeneSequenceAndWeights({
        drawName: 'FORTUNE THURSDAY',
        history: ftHistory,
        currentWeights: weights,
        proofMapOverride: proofMap,
      });

      expect(res1.geneProofOverview).toEqual(res2.geneProofOverview);
      const ov = res1.geneProofOverview;
      expect(
        ov.validatedWyCount +
          ov.emergingFdrCount +
          ov.neutralH0Count +
          ov.underperformingCount +
          ov.excludedCount
      ).toBe(res1.geneSequence.length);

      const bayesNode = res1.geneSequence.find((g) => g.key === AlgoKey.BAYES)!;
      const spectralNode = res1.geneSequence.find((g) => g.key === AlgoKey.SPECTRAL)!;
      const freqNode = res1.geneSequence.find((g) => g.key === AlgoKey.FREQUENCY)!;
      const gapsNode = res1.geneSequence.find((g) => g.key === AlgoKey.GAPS)!;
      const mtNode = res1.geneSequence.find((g) => g.key === AlgoKey.MACHINE_TRANSFER)!;

      expect(bayesNode.proofValidation.status).toBe('VALIDATED_WY');
      expect(bayesNode.proofValidation.proofStrengthScore).toBeGreaterThan(
        spectralNode.proofValidation.proofStrengthScore
      );
      expect(bayesNode.proofValidation.liftRatio).toBeGreaterThan(1.4);

      expect(spectralNode.proofValidation.status).toBe('EMERGING_FDR');
      expect(spectralNode.proofValidation.proofStrengthScore).toBeGreaterThan(
        gapsNode.proofValidation.proofStrengthScore
      );

      expect(gapsNode.proofValidation.status).toBe('NEUTRAL_H0');
      expect(freqNode.proofValidation.status).toBe('UNDERPERFORMING');
      expect(freqNode.proofValidation.liftRatio).toBeLessThan(1.0);

      // Fortune Thursday : MACHINE_TRANSFER strictement exclu sans fausses données ni fausses alertes
      expect(mtNode.proofValidation.status).toBe('EXCLUDED_NO_DATA');
      expect(mtNode.proofValidation.proofStrengthScore).toBe(0);
      expect(mtNode.geneDetections).toHaveLength(0);
      expect(mtNode.geneIntegrityStatus).toBe('NOMINAL');
    });

    it('déclenche les 4 détecteurs continus par gène (OVERWEIGHT_UNPROVEN, HIGH_ANTAGONISM_BURDEN, GENERATIONAL_INSTABILITY, SIGNAL_UNDERUTILIZED)', () => {
      const history = makeHistory('NATIONAL', 26, 222);
      const base = getDefaultWeights();
      const skewed = { ...base } as AlgoWeights;
      for (const k of Object.values(AlgoKey)) {
        if (RETIRED_ALGO_WEIGHT_KEYS.has(k)) {
          skewed[k] = 0;
        } else if (k === AlgoKey.FREQUENCY) {
          skewed[k] = 0.65; // Surpondéré sans preuve + sous-performant
        } else if (k === AlgoKey.BAYES) {
          skewed[k] = 0.002; // Sous-utilisé malgré preuve forte
        } else {
          skewed[k] = 0.015;
        }
      }
      const normalizedSkewed = normalizeWeights(skewed);

      const proofMap = makeProofMap({
        [AlgoKey.FREQUENCY]: {
          hasProof: false,
          proofScore: -2.0,
          rankZScore: -2.0,
          empiricalHitRate: 0.035,
          baselineRate: 5 / 90,
          confidence: 0.95,
          pValue: 0.977,
          bhQValue: 0.99,
          qValue: 1.0,
          aucMean: 0.468,
        },
        [AlgoKey.BAYES]: {
          hasProof: true,
          proofScore: 3.6,
          rankZScore: 3.6,
          empiricalHitRate: 0.095,
          baselineRate: 5 / 90,
          confidence: 0.99,
          pValue: 0.0002,
          bhQValue: 0.002,
          qValue: 0.005,
          aucMean: 0.555,
          ebShrinkageFactor: 0.72,
        },
      });

      const keys = Object.values(AlgoKey);
      const K = keys.length;
      const interactionFlat = new Float64Array(K * K);
      const singleDelta = new Float64Array(K);
      const idxFreq = keys.indexOf(AlgoKey.FREQUENCY);
      const idxGaps = keys.indexOf(AlgoKey.GAPS);
      interactionFlat[idxFreq * K + idxGaps] = -0.45;
      interactionFlat[idxGaps * K + idxFreq] = -0.45;

      const jointEpistasis: JointChannelEpistasisMatrix = {
        channelKeys: keys,
        interactionFlat,
        singleDelta,
      };

      const shiftedLineageWeights = normalizeWeights({
        ...base,
        [AlgoKey.FREQUENCY]: 0.55,
      });

      const pastLineage: ModelDnaRecord[] = [
        {
          id: 'lin_1',
          drawName: 'NATIONAL',
          version: 'v1',
          timestamp: new Date(Date.UTC(2024, 5, 1)).toISOString(),
          origin: 'INITIAL',
          weights: normalizeWeights(base),
          dnaFingerprint: 'fp1',
          performance: { score: 50 },
          specializations: [],
          causalAuditTrail: [],
        },
        {
          id: 'lin_2',
          drawName: 'NATIONAL',
          version: 'v2',
          timestamp: new Date(Date.UTC(2024, 6, 1)).toISOString(),
          origin: 'HYPERPARAM_TUNER',
          weights: shiftedLineageWeights,
          dnaFingerprint: 'fp2',
          performance: { score: 52 },
          specializations: [],
          causalAuditTrail: [],
        },
      ];

      const res = synthesizeDnaGeneSequenceAndWeights({
        drawName: 'NATIONAL',
        history,
        currentWeights: normalizedSkewed,
        proofMapOverride: proofMap,
        jointEpistasis,
        dnaLineage: pastLineage,
      });

      const freqNode = res.geneSequence.find((g) => g.key === AlgoKey.FREQUENCY)!;
      const bayesNode = res.geneSequence.find((g) => g.key === AlgoKey.BAYES)!;

      const freqOverweight = freqNode.geneDetections.find((d) => d.type === 'OVERWEIGHT_UNPROVEN')!;
      const freqAntag = freqNode.geneDetections.find((d) => d.type === 'HIGH_ANTAGONISM_BURDEN')!;
      const freqInstab = freqNode.geneDetections.find((d) => d.type === 'GENERATIONAL_INSTABILITY')!;
      const bayesUnder = bayesNode.geneDetections.find((d) => d.type === 'SIGNAL_UNDERUTILIZED')!;

      const gapsNode = res.geneSequence.find((g) => g.key === AlgoKey.GAPS)!;
      const gapsUnder = gapsNode.geneDetections.find((d) => d.type === 'SIGNAL_UNDERUTILIZED')!;

      expect(freqOverweight.severityScore).toBeGreaterThan(0.5);
      expect(freqAntag.severityScore).toBeGreaterThan(0.25);
      expect(freqInstab.severityScore).toBeGreaterThan(0);
      expect(bayesUnder.severityScore).toBeGreaterThan(0.05);
      expect(bayesUnder.severityScore).toBeGreaterThan(gapsUnder.severityScore);

      for (const node of res.geneSequence) {
        expect(node.geneMaxSeverityScore).toBeGreaterThanOrEqual(0);
        expect(node.geneMaxSeverityScore).toBeLessThanOrEqual(1);
        expect(node.geneIntegrityStatus).toBe(classifyEpigenomeSeverity(node.geneMaxSeverityScore));
        expect(node.proofValidation.weightProofAlignment).toBeGreaterThanOrEqual(-1);
        expect(node.proofValidation.weightProofAlignment).toBeLessThanOrEqual(1);
      }

      expect(res.geneProofOverview.flaggedGenesCount).toBeGreaterThan(0);
      expect(res.geneProofOverview.flaggedGeneKeys).toContain(AlgoKey.FREQUENCY);
    });

    it('propage geneProofOverview et les statuts par gène dans resolveLiveEpigenomeGuidance et runLocalPredictionPipeline', async () => {
      const history = makeHistory('MIDWEEK', 30, 333);
      const weights = normalizeWeights(getDefaultWeights());

      const guidance = await resolveLiveEpigenomeGuidance({
        drawName: 'MIDWEEK',
        history,
        baseWeights: weights,
        preloadedForensicReports: [],
        preloadedDnaLineage: [],
      });

      expect(guidance).not.toBeNull();
      expect(guidance!.summary.geneProofOverview).toBeDefined();
      expect(guidance!.summary.topGenes.length).toBeGreaterThan(0);
      for (const tg of guidance!.summary.topGenes) {
        expect(tg.proofStatus).toBeDefined();
        expect(typeof tg.proofStrengthScore).toBe('number');
        expect(typeof tg.aucMean).toBe('number');
        expect(tg.integrityStatus).toBeDefined();
      }

      const ctx = buildPredictionRequestContext(
        'MIDWEEK',
        history,
        30,
        undefined,
        undefined,
        undefined,
        true,
        false,
        undefined,
        true,
        undefined,
        [],
        false,
        false,
        'optimal_selection',
        []
      );
      const pred = await runLocalPredictionPipeline(ctx);
      expect(pred.epigenomeSummary?.geneProofOverview).toBeDefined();
      expect(pred.epigenomeSummary!.topGenes[0].proofStatus).toBeDefined();
    });
  });
});

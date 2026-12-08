import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AlgoKey, ACTIVE_ALGO_COUNT, DEFAULT_ALGO_WEIGHTS } from '../src/shared/prediction.types';
import type { AlgoWeights, DrawResult, ForensicReport } from '../src/types';
import { LABELS_MAP } from '../src/hooks/useAlgorithmSync';
import {
  areWeightsEquivalent,
  getAlgoWeights,
  getDefaultWeights,
  normalizeWeights,
  applyBayesianForensicFeedback,
} from '../src/services/prediction/weightsManager';
import { applyOptimizedWeights } from '../src/services/prediction/optimizationController';
import {
  getModelDnaHistory,
  rollbackToModelDnaVersion,
} from '../src/services/prediction/modelDnaKnowledgeBase';
import { globalCache, CACHE_TTL } from '../src/services/cache/CacheService';
import { useNexusStore } from '../src/store/useNexusStore';
import { resolveLiveEpigenomeGuidance } from '../src/services/prediction/epigenomeLiveAdapter';
import {
  buildAllChannelGovernanceRows,
  computeWeightDistributionStats,
} from '../src/components/tabs/strategicSynthesisHelpers';

function buildDeterministicHistory(drawName: string, count: number, withMachine: boolean): DrawResult[] {
  let seed = 918273645;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const draws: DrawResult[] = [];
  for (let i = 0; i < count; i++) {
    const picked = new Set<number>();
    while (picked.size < 5) {
      picked.add(1 + Math.floor(nextRand() * 90));
    }
    const mach = new Set<number>();
    if (withMachine) {
      while (mach.size < 5) {
        mach.add(1 + Math.floor(nextRand() * 90));
      }
    }
    const day = 28 - (i % 28);
    const month = 1 + Math.floor(i / 28);
    draws.push({
      id: `${drawName}_gov_${i}`,
      drawName,
      date: `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/2026`,
      gagnants: Array.from(picked).sort((a, b) => a - b),
      machine: Array.from(mach).sort((a, b) => a - b),
    });
  }
  return draws;
}

describe('Gouvernance unifiée des poids (Transaction, ADN, Cache, Zustand) & 25 canaux Synthèse Stratégique', () => {
  beforeEach(async () => {
    await globalCache.clearAll();
  });

  it('garantit la couverture exacte des 25 AlgoKey dans LABELS_MAP et areWeightsEquivalent indépendant de l’ordre des clés', () => {
    const keys = Object.values(AlgoKey);
    expect(keys).toHaveLength(ACTIVE_ALGO_COUNT);
    expect(ACTIVE_ALGO_COUNT).toBe(25);

    for (const k of keys) {
      expect(typeof LABELS_MAP[k]).toBe('string');
      expect(LABELS_MAP[k].trim().length).toBeGreaterThan(0);
    }

    const base = normalizeWeights(DEFAULT_ALGO_WEIGHTS);
    const reversed: Record<string, number> = {};
    [...keys].reverse().forEach((k) => {
      reversed[k] = base[k];
    });
    expect(areWeightsEquivalent(base, reversed as AlgoWeights)).toBe(true);
  });

  it('exécute atomiquement sanitisation Fortune Thursday, ADN, invalidation ciblée du cache et sync Zustand sans toucher history/interdraw', async () => {
    const drawName = 'Fortune Thursday';
    const history = buildDeterministicHistory(drawName, 24, false);
    useNexusStore.setState({ drawName, currentDrawName: drawName, history, globalWeights: getDefaultWeights() });

    const predKey = globalCache.generateKey('prediction', drawName, 'test_sig');
    const epiKey = globalCache.generateKey('epigenome_live', drawName, 'test_sig');
    const epiEpKey = globalCache.generateKey('epigenome_epistasis', drawName, 'test_sig');
    const histKey = globalCache.generateKey('history', drawName);
    const interKey = globalCache.getInterDrawKey('hebdomadaire', drawName, 'matrix');
    const otherDrawPredKey = globalCache.generateKey('prediction', 'NATIONAL', 'test_sig');

    await globalCache.set(predKey, { ok: true }, CACHE_TTL.MEDIUM, drawName);
    await globalCache.set(epiKey, { ok: true }, CACHE_TTL.MEDIUM, drawName);
    await globalCache.set(epiEpKey, { ok: true }, CACHE_TTL.MEDIUM, drawName);
    await globalCache.set(histKey, history, CACHE_TTL.HISTORY, drawName);
    await globalCache.set(interKey, { intact: true }, CACHE_TTL.MEDIUM, drawName);
    await globalCache.set(otherDrawPredKey, { intact: true }, CACHE_TTL.MEDIUM, 'NATIONAL');

    const corruptedTarget: AlgoWeights = {
      ...getDefaultWeights(),
      [AlgoKey.MACHINE_TRANSFER]: 0.38,
      [AlgoKey.SPECTRAL]: 0.14,
    };

    const res = await applyOptimizedWeights({
      drawName,
      weights: corruptedTarget,
      origin: 'MANUAL_CALIBRATION',
      allowCriticalDrift: true,
      history,
      reason: 'Test transaction unifiée',
    });

    // 1. Sanitisation Fortune Thursday + normalisation L1
    expect(res.appliedWeights[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    const total = Object.values(res.appliedWeights).reduce((acc, v) => acc + (v || 0), 0);
    expect(total).toBeCloseTo(1, 5);

    // 2. Store Zustand synchronisé automatiquement
    expect(areWeightsEquivalent(useNexusStore.getState().globalWeights, res.appliedWeights)).toBe(true);

    // 3. Lignée ADN archivée avec la même configuration
    const lineage = await getModelDnaHistory(drawName, 10);
    expect(lineage.some((r) => r.dnaFingerprint === res.fingerprint)).toBe(true);

    // 4. Invalidation ciblée uniquement des caches dépendants des poids pour ce tirage
    expect(res.invalidatedCacheCount).toBeGreaterThanOrEqual(3);
    expect(globalCache.getSync(predKey, drawName)).toBeNull();
    expect(globalCache.getSync(epiKey, drawName)).toBeNull();
    expect(globalCache.getSync(epiEpKey, drawName)).toBeNull();
    expect(globalCache.getSync(histKey, drawName)).not.toBeNull();
    expect(globalCache.getSync(interKey, drawName)).not.toBeNull();
    expect(globalCache.getSync(otherDrawPredKey, 'NATIONAL')).not.toBeNull();
  });

  it('préserve la non-pollution en mode rétroactif et route updateGlobalWeights, rollback et feedback bayésien par la transaction', async () => {
    const drawName = 'NATIONAL';
    const history = buildDeterministicHistory(drawName, 24, true);
    const initial = normalizeWeights({ ...getDefaultWeights(), [AlgoKey.MARKOV]: 0.16 });

    useNexusStore.setState({ drawName, currentDrawName: drawName, history });
    await useNexusStore.getState().updateGlobalWeights(initial, drawName);
    const liveAfterInit = await getAlgoWeights(drawName);
    expect(areWeightsEquivalent(useNexusStore.getState().globalWeights, liveAfterInit)).toBe(true);

    const lineageBeforeRetro = await getModelDnaHistory(drawName, 20);
    expect(lineageBeforeRetro.length).toBeGreaterThanOrEqual(1);

    // Cache live placé avant un appel rétroactif
    const livePredKey = globalCache.generateKey('prediction', drawName, 'retro_guard');
    await globalCache.set(livePredKey, { preserved: true }, CACHE_TTL.MEDIUM, drawName);

    const retroWeights = normalizeWeights({ ...getDefaultWeights(), [AlgoKey.FRACTAL]: 0.28 });
    await applyOptimizedWeights({
      drawName,
      weights: retroWeights,
      origin: 'FORENSIC_AUTOPSY',
      allowCriticalDrift: true,
      isRetroactive: true,
      history,
      reason: 'Autopsie passée isolée',
    });

    // Le mode rétroactif ne modifie NI les poids live, NI le store, NI le cache live
    expect(areWeightsEquivalent(useNexusStore.getState().globalWeights, liveAfterInit)).toBe(true);
    expect(globalCache.getSync(livePredKey, drawName)).not.toBeNull();

    // Feedback bayésien RLHF passe par la passerelle et journalise dans ModelDnaKnowledgeBase
    const mockReport = {
      id: 'fb_rep_1',
      drawName,
      date: '28/01/2026',
      proposedAdjustments: [
        { algo: AlgoKey.SPECTRAL, proposedWeightChange: 0.2, reason: 'Boost spectral test' },
      ],
    } as unknown as ForensicReport;

    const afterFeedback = await applyBayesianForensicFeedback(drawName, mockReport, 'Visionnaire');
    expect(areWeightsEquivalent(useNexusStore.getState().globalWeights, afterFeedback)).toBe(true);
    expect(globalCache.getSync(livePredKey, drawName)).toBeNull();

    // Rollback vers la version initiale re-synchronise le store et invalide le cache
    const targetV = lineageBeforeRetro[0];
    const rolled = await rollbackToModelDnaVersion(drawName, targetV.id);
    expect(rolled).not.toBeNull();
    expect(areWeightsEquivalent(useNexusStore.getState().globalWeights, targetV.weights)).toBe(true);
  });

  it('construit la gouvernance complète des 25 canaux et compare poids de base vs régulation live EpiGenome-SQ', async () => {
    const drawName = 'Fortune Thursday';
    const history = buildDeterministicHistory(drawName, 28, false);
    const baseWeights = normalizeWeights({
      ...getDefaultWeights(),
      [AlgoKey.MACHINE_TRANSFER]: 0,
      [AlgoKey.SPECTRAL]: 0.12,
    });

    const guidance = await resolveLiveEpigenomeGuidance({
      drawName,
      history,
      baseWeights,
    });
    expect(guidance).not.toBeNull();
    expect(guidance!.applyFactor).toBeGreaterThanOrEqual(0);
    expect(guidance!.applyFactor).toBeLessThan(1);

    const governance = buildAllChannelGovernanceRows({
      drawName,
      baseWeights,
      guidance,
      hasMachine: false,
    });

    expect(governance.rows).toHaveLength(ACTIVE_ALGO_COUNT);
    expect(governance.totalChannelsCount).toBe(25);
    expect(governance.activeChannelsCount).toBe(24);

    const machineRow = governance.rows.find((r) => r.key === AlgoKey.MACHINE_TRANSFER);
    expect(machineRow).toBeDefined();
    expect(machineRow!.isLockedZero).toBe(true);
    expect(machineRow!.baseWeightPct).toBe(0);
    expect(machineRow!.regulatedWeightPct).toBe(0);

    const stats = computeWeightDistributionStats(governance.regulatedNormalized);
    expect(stats).not.toBeNull();
    expect(stats!.count).toBe(24);
    expect(stats!.entropyNormalized).toBeGreaterThan(0);
  });

  it('préserve chaque version ADN et permet le rollback même lors de transactions exécutées dans la même milliseconde', async () => {
    const drawName = 'AKWABA';
    const history = buildDeterministicHistory(drawName, 20, true);
    const w1 = normalizeWeights({ ...getDefaultWeights(), [AlgoKey.MARKOV]: 0.14 });
    const w2 = normalizeWeights({ ...getDefaultWeights(), [AlgoKey.SPECTRAL]: 0.18 });
    const w3 = normalizeWeights({ ...getDefaultWeights(), [AlgoKey.FRACTAL]: 0.22 });

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1765219758000);
    try {
      useNexusStore.setState({ drawName, currentDrawName: drawName, history });
      const res1 = await applyOptimizedWeights({
        drawName,
        weights: w1,
        origin: 'MANUAL_CALIBRATION',
        allowCriticalDrift: true,
        history,
        reason: 'Tx same-ms #1',
      });
      const res2 = await applyOptimizedWeights({
        drawName,
        weights: w2,
        origin: 'FORENSIC_AUTOPSY',
        allowCriticalDrift: true,
        isRetroactive: true,
        history,
        reason: 'Tx same-ms #2',
      });
      const res3 = await applyOptimizedWeights({
        drawName,
        weights: w3,
        origin: 'SGD_CYBERNETIC',
        allowCriticalDrift: true,
        history,
        reason: 'Tx same-ms #3',
      });

      expect(res1.dnaRecord.version).not.toBe(res2.dnaRecord.version);
      expect(res2.dnaRecord.version).not.toBe(res3.dnaRecord.version);

      const lineage = await getModelDnaHistory(drawName, 20);
      expect(lineage.some((r) => r.id === res1.dnaRecord.id)).toBe(true);
      expect(lineage.some((r) => r.id === res2.dnaRecord.id)).toBe(true);
      expect(lineage.some((r) => r.id === res3.dnaRecord.id)).toBe(true);

      const rolled = await rollbackToModelDnaVersion(drawName, res1.dnaRecord.id);
      expect(rolled).not.toBeNull();
      expect(areWeightsEquivalent(useNexusStore.getState().globalWeights, res1.appliedWeights)).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

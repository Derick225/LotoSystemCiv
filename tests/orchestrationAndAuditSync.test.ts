import { describe, it, expect } from 'vitest';
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from '../src/shared/prediction.types';
import { LABELS_MAP } from '../src/hooks/useAlgorithmSync';
import { ALGO_REGISTRY } from '../src/components/prediction/NeuralWeightsAuditDashboard';
import { CATEGORY_META } from '../src/components/prediction/dnaHistory/dnaHistoryUtils';
import {
  calculateDnaPerformanceDrift,
} from '../src/services/prediction/dnaAuditLogService';
import { applyOptimizedWeights } from '../src/services/prediction/optimizationController';
import { getDefaultWeights } from '../src/services/prediction/weightsManager';
import {
  runOrchestrationPipeline,
  calculateOrchestrationScores,
  getFullOrchestrationAnalysis,
} from '../src/services/orchestrationService';
import type { AlgoWeights, DrawResult } from '../src/types';

const makeHistory = (drawName: string, count: number, withMachine: boolean): DrawResult[] => {
  const draws: DrawResult[] = [];
  let seed = 133791;
  const nextInt = (max: number) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed % max) + 1;
  };

  for (let i = 0; i < count; i++) {
    const gSet = new Set<number>();
    while (gSet.size < 5) gSet.add(nextInt(90));
    const gagnants = Array.from(gSet).sort((a, b) => a - b);

    const machine: number[] = [];
    if (withMachine) {
      const mSet = new Set<number>();
      while (mSet.size < 5) {
        const cand = nextInt(90);
        if (!gSet.has(cand)) mSet.add(cand);
      }
      machine.push(...Array.from(mSet).sort((a, b) => a - b));
    }

    const d = new Date(Date.UTC(2025, 0, count - i));
    draws.push({
      id: `${drawName}-${i}`,
      drawName,
      date: `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`,
      gagnants,
      machine,
      version: 1,
    });
  }
  return draws;
};

describe('Synchronisation NeuralWeightsAuditDashboard & Référentiel Central', () => {
  it('couvre exactement tous les AlgoKey actifs sans doublon et aligne chaque libellé sur LABELS_MAP', () => {
    const expectedActive = Object.values(AlgoKey).filter(
      (k) => !RETIRED_ALGO_WEIGHT_KEYS.has(k)
    );
    const registryKeys = ALGO_REGISTRY.map((m) => m.key);

    expect(new Set(registryKeys).size).toBe(expectedActive.length);
    expect(registryKeys.length).toBe(expectedActive.length);

    expectedActive.forEach((key) => {
      const meta = ALGO_REGISTRY.find((m) => m.key === key);
      expect(meta, `Clé manquante dans ALGO_REGISTRY: ${key}`).toBeDefined();
      expect(meta!.label).toBe(LABELS_MAP[key]);
      expect(meta!.formula.length).toBeGreaterThan(4);
      expect(meta!.description.length).toBeGreaterThan(10);
    });
  });

  it('aligne les canaux réingéniés (Wavelets Cycle 18, Hawkes, Ising, Bandt-Pompe, Gauss-Markov)', () => {
    const byKey = Object.fromEntries(ALGO_REGISTRY.map((m) => [m.key, m]));

    expect(byKey[AlgoKey.INTER_MONTHLY_RESONANCE].label).toBe(
      'Ondelettes Multi-Échelles (Cycle 18)'
    );
    expect(byKey[AlgoKey.INTER_MONTHLY_RESONANCE].description.toLowerCase()).not.toContain('calendaire');
    expect(byKey[AlgoKey.INTER_MONTHLY_RESONANCE].formula).toContain('Ricker');

    expect(byKey[AlgoKey.GAP_PATTERN].label).toContain('Hawkes');
    expect(byKey[AlgoKey.GAP_PATTERN].description.toLowerCase()).toContain('processus ponctuel');

    expect(byKey[AlgoKey.GAP_SEQUENCE].label).toContain('Ising');
    expect(byKey[AlgoKey.GAP_SEQUENCE].description.toLowerCase()).toContain('spin');

    expect(byKey[AlgoKey.SEQUENCE_PATTERN].label).toContain('Permutation');
    expect(byKey[AlgoKey.SEQUENCE_PATTERN].description).toContain('Bandt-Pompe');

    expect(byKey[AlgoKey.ISOLATION_ANOMALY].description).toContain('Gauss-Markov');
  });
});

describe('Orchestrateur Stochastique — Continuité, Alignement L1 & Isolation', () => {
  it('est 100% déterministe et produit des scores/indicateurs bornés', async () => {
    const history = makeHistory('National', 35, true);
    const weights = getDefaultWeights();

    const p1 = runOrchestrationPipeline(history, weights);
    const p2 = runOrchestrationPipeline(history, weights);
    expect(p1).not.toBeNull();
    expect(p1!.scores).toEqual(p2!.scores);
    expect(p1!.top5).toEqual(p2!.top5);
    expect(p1!.stabilityScore).toBeGreaterThanOrEqual(1 / 90);
    expect(p1!.stabilityScore).toBeLessThanOrEqual(1);
    expect(p1!.spreadFactor).toBeGreaterThanOrEqual(0);
    expect(p1!.spreadFactor).toBeLessThan(1);

    const analysis = await getFullOrchestrationAnalysis('National', history, weights);
    expect(analysis.topCandidates.length).toBe(18);
  });

  it('annule strictement machineTransfer sur Fortune Thursday même si poids MACHINE_TRANSFER forcé', () => {
    const thursdayHistory = makeHistory('Fortune Thursday', 30, false);
    const weightsA: AlgoWeights = { ...getDefaultWeights(), [AlgoKey.MACHINE_TRANSFER]: 0 };
    const weightsB: AlgoWeights = { ...getDefaultWeights(), [AlgoKey.MACHINE_TRANSFER]: 500 };

    const scoresA = calculateOrchestrationScores(thursdayHistory, undefined, weightsA);
    const scoresB = calculateOrchestrationScores(thursdayHistory, undefined, weightsB);
    expect(scoresA).toEqual(scoresB);

    const pipe = runOrchestrationPipeline(thursdayHistory, weightsB);
    expect(pipe).not.toBeNull();
    for (let num = 1; num <= 90; num++) {
      expect(pipe!.rawFeatures[num].machineTransfer).toBe(0);
    }
  });

  it('répercute fidèlement les changements de poids L1 sur les scores d’orchestration', () => {
    const history = makeHistory('National', 35, true);
    const markovHeavy = { ...getDefaultWeights() };
    const gapHeavy = { ...getDefaultWeights() };
    Object.values(AlgoKey).forEach((k) => {
      markovHeavy[k] = 0.01;
      gapHeavy[k] = 0.01;
    });
    markovHeavy[AlgoKey.MARKOV] = 10;
    gapHeavy[AlgoKey.GAPS] = 10;

    const pipeMarkov = runOrchestrationPipeline(history, markovHeavy)!;
    const pipeGap = runOrchestrationPipeline(history, gapHeavy)!;
    const diffs = Array.from({ length: 90 }, (_, i) => i + 1).filter(
      (n) => pipeMarkov.scores[n] !== pipeGap.scores[n]
    );
    expect(diffs.length).toBeGreaterThan(20);
  });
});

describe('Dérive ADN & Calibration Kalman cohérente avec Rétro-Audit', () => {
  it('produit des attributions complètes (preDrawRank, algoDeltas, CATEGORY_META) et applique Kalman', async () => {
    const history = makeHistory('Fortune Thursday', 25, false);
    const baseWeights = getDefaultWeights();
    const report = await calculateDnaPerformanceDrift('Fortune Thursday', history, baseWeights);

    expect(report.winningNumbersAttribution.length).toBe(5);
    report.winningNumbersAttribution.forEach((attr) => {
      expect(attr.preDrawRank).toBeGreaterThanOrEqual(1);
      expect(attr.preDrawRank).toBeLessThanOrEqual(90);
      expect(attr.algoDeltas).toBeDefined();
      expect(typeof attr.algoDeltas?.[attr.dominantAlgo]).toBe('number');
      expect(CATEGORY_META[attr.causalCategory]).toBeDefined();
    });

    const adjusted: AlgoWeights = { ...baseWeights };
    report.recommendedDnaAdjustments.forEach((adj) => {
      adjusted[adj.algoKey as AlgoKey] = adj.recommendedWeight;
    });

    const optRes = await applyOptimizedWeights({
      drawName: 'Fortune Thursday',
      weights: adjusted,
      origin: 'HYPERPARAM_TUNER',
      useKalmanSmoothing: true,
      history,
      reason: 'Test Drift Kalman',
    });

    expect(optRes.appliedWeights[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    const sum = Object.values(optRes.appliedWeights).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 3);
  });
});

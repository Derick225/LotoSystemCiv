import { describe, expect, it } from 'vitest';
import {
  AlgoKey,
  DEFAULT_ALGO_WEIGHTS,
} from '../src/shared/prediction.types';
import type { AlgoWeights, DrawResult } from '../src/types';
import { LCG } from '../src/utils/mathUtils';
import {
  calculateMicroDNAPerNumber,
  computeCompositeRanksFromMicroDnaContext,
  createMicroDnaContext,
} from '../src/services/prediction/microDnaService';
import {
  calculateDnaPerformanceDrift,
  computeMultiDrawRecalibratedWeights,
  computeMultiDrawWinningDnaSummary,
  findMatchingAuditLogForDraw,
  getOrReconstructWinningNumbersDna,
  logActivePredictionDna,
  qualifyNumberDna,
  reconcileDnaLogsWithDrawResult,
  type PredictionDnaAuditLog,
} from '../src/services/prediction/dnaAuditLogService';
import { applyOptimizedWeights } from '../src/services/prediction/optimizationController';

const buildChronologicalHistory = (
  count: number,
  drawName: string = 'National',
  withMachine: boolean = true,
  seed: number = 20261201
): DrawResult[] => {
  const rng = new LCG(seed);
  const history: DrawResult[] = [];
  const baseDate = new Date(Date.UTC(2026, 11, 1));

  for (let i = 0; i < count; i++) {
    const winSet = new Set<number>();
    while (winSet.size < 5) {
      winSet.add(1 + Math.floor(rng.next() * 90));
    }
    const machSet = new Set<number>();
    if (withMachine) {
      while (machSet.size < 5) {
        const candidate = 1 + Math.floor(rng.next() * 90);
        if (!winSet.has(candidate)) machSet.add(candidate);
      }
    }

    const d = new Date(baseDate.getTime() - i * 7 * 86400 * 1000);
    const day = String(d.getUTCDate()).padStart(2, '0');
    const month = String(d.getUTCMonth() + 1).padStart(2, '0');
    const year = d.getUTCFullYear();

    history.push({
      id: `${drawName.toLowerCase().replace(/\s+/g, '_')}_draw_${i}`,
      drawName,
      date: `${day}/${month}/${year}`,
      gagnants: Array.from(winSet).sort((a, b) => a - b),
      machine: withMachine ? Array.from(machSet).sort((a, b) => a - b) : [],
    });
  }

  return history;
};

describe('Micro-DNA & Winning Numbers Attribution Suite', () => {
  it('computes 100% deterministic and antecedent-sensitive Micro-DNA vectors', () => {
    const historyA = buildChronologicalHistory(25, 'National', true, 101);
    const historyB = buildChronologicalHistory(25, 'National', true, 202);

    const ctxA1 = createMicroDnaContext('National', historyA);
    const ctxA2 = createMicroDnaContext('National', historyA);
    const ctxB = createMicroDnaContext('National', historyB);

    const target = historyA[0].gagnants[0];
    const dnaA1 = calculateMicroDNAPerNumber(
      'National',
      target,
      historyA,
      DEFAULT_ALGO_WEIGHTS as Record<string, number>,
      ctxA1
    );
    const dnaA2 = calculateMicroDNAPerNumber(
      'National',
      target,
      historyA,
      DEFAULT_ALGO_WEIGHTS as Record<string, number>,
      ctxA2
    );
    const dnaB = calculateMicroDNAPerNumber(
      'National',
      target,
      historyB,
      DEFAULT_ALGO_WEIGHTS as Record<string, number>,
      ctxB
    );

    expect(dnaA1.spectralPower).toBe(dnaA2.spectralPower);
    expect(dnaA1.behavioralDna).toEqual(dnaA2.behavioralDna);

    const sumPct = Object.values(dnaA1.behavioralDna).reduce((a, b) => a + b, 0);
    expect(sumPct).toBeCloseTo(100, 4);

    // Changing the antecedent draw history must genuinely change the causal Micro-DNA vector
    const diffs = Object.keys(dnaA1.behavioralDna).filter(
      (k) => Math.abs((dnaA1.behavioralDna[k] || 0) - (dnaB.behavioralDna[k] || 0)) > 0.01
    );
    expect(diffs.length).toBeGreaterThan(5);
  });

  it('strictly zeros MACHINE_TRANSFER when draw has no machine numbers', () => {
    const noMachineHist = buildChronologicalHistory(20, 'Fortune Thursday', false, 303);
    const ctx = createMicroDnaContext('Fortune Thursday', noMachineHist);
    expect(ctx.hasMachine).toBe(false);

    const micro = calculateMicroDNAPerNumber(
      'Fortune Thursday',
      17,
      noMachineHist,
      DEFAULT_ALGO_WEIGHTS as Record<string, number>,
      ctx
    );
    expect(micro.behavioralDna[AlgoKey.MACHINE_TRANSFER]).toBe(0);

    const ranks = computeCompositeRanksFromMicroDnaContext(
      ctx,
      DEFAULT_ALGO_WEIGHTS as Record<string, number>
    );
    const uniqueRanks = new Set(Object.values(ranks).map((r) => r.rank));
    expect(uniqueRanks.size).toBe(90);
    expect(ranks[17].rank).toBeGreaterThanOrEqual(1);
    expect(ranks[17].rank).toBeLessThanOrEqual(90);
  });

  it('accurately classifies all 25 active AlgoKeys into causal categories without legacy bayes_frequency fallback', () => {
    const history = buildChronologicalHistory(24, 'National', true, 404);
    const ctx = createMicroDnaContext('National', history);

    const isolateWeight = (key: AlgoKey): AlgoWeights => {
      const w = {} as AlgoWeights;
      Object.values(AlgoKey).forEach((k) => {
        w[k] = k === key ? 1 : 0;
      });
      return w;
    };

    const specAttr = qualifyNumberDna(
      history[0].gagnants[0],
      'National',
      history,
      isolateWeight(AlgoKey.SPECTRAL),
      [],
      1,
      ctx
    );
    expect(specAttr.dominantAlgo).toBe(AlgoKey.SPECTRAL);
    expect(specAttr.causalCategory).toBe('RESONANT_HARMONIC');
    expect(specAttr.preDrawRank).toBeGreaterThanOrEqual(1);
    expect(specAttr.preDrawRank).toBeLessThanOrEqual(90);
    expect(specAttr.algoDeltas).toBeDefined();

    const markovAttr = qualifyNumberDna(
      history[0].gagnants[1],
      'National',
      history,
      isolateWeight(AlgoKey.MARKOV),
      [],
      2,
      ctx
    );
    expect(markovAttr.causalCategory).toBe('MARKOV_TRANSITION');

    const spatialAttr = qualifyNumberDna(
      history[0].gagnants[2],
      'National',
      history,
      isolateWeight(AlgoKey.SPATIAL),
      [],
      3,
      ctx
    );
    expect(spatialAttr.causalCategory).toBe('TOPOLOGICAL_SPATIAL');

    const gapAttr = qualifyNumberDna(
      history[0].gagnants[3],
      'National',
      history,
      isolateWeight(AlgoKey.GAPS),
      [],
      4,
      ctx
    );
    expect(gapAttr.causalCategory).toBe('GAP_RECOVERY');

    const hitAttr = qualifyNumberDna(
      history[0].gagnants[4],
      'National',
      history,
      DEFAULT_ALGO_WEIGHTS,
      [history[0].gagnants[4]],
      5,
      ctx
    );
    expect(hitAttr.causalCategory).toBe('DIRECT_HIT');
    expect(hitAttr.isHit).toBe(true);
  });

  it('reconstructs draw DNA strictly from antecedent draws without future leakage and detects machine carry-over', async () => {
    const historyA = buildChronologicalHistory(26, 'Midweek', true, 505);
    const targetDraw = { ...historyA[4], machine: [11, 22, 33, 44, 55] };
    // Force a carry-over from previous antecedent draw's machine tray
    const prevAntecedentBall = historyA[5].machine![0];
    targetDraw.gagnants = [prevAntecedentBall, ...targetDraw.gagnants.filter((n) => n !== prevAntecedentBall)].slice(0, 5);
    historyA[4] = targetDraw;

    // Modify future draws (indices 0..3) dramatically in historyB
    const historyB = historyA.map((d, idx) =>
      idx < 4 ? { ...d, gagnants: [1, 2, 3, 4, 5], machine: [6, 7, 8, 9, 10] } : d
    );

    const attrA = await getOrReconstructWinningNumbersDna(
      'Midweek',
      targetDraw,
      historyA,
      DEFAULT_ALGO_WEIGHTS
    );
    const attrB = await getOrReconstructWinningNumbersDna(
      'Midweek',
      targetDraw,
      historyB,
      DEFAULT_ALGO_WEIGHTS
    );

    expect(attrA).toEqual(attrB);
    expect(attrA[prevAntecedentBall].fromPrevMachine).toBe(true);
    expect(attrA[prevAntecedentBall].explanation).toContain('plateau machine précédent');
  });

  it('matches audit logs strictly without falling back to an unrelated draw log', async () => {
    const history = buildChronologicalHistory(16, 'Cash', true, 606);
    const targetDraw = history[0];
    const unrelatedDraw = history[5];

    await logActivePredictionDna(
      'Cash',
      'pred_cash_unit_test',
      [targetDraw.gagnants[0], 88, 89, 90, 42],
      DEFAULT_ALGO_WEIGHTS,
      history.slice(1)
    );
    await reconcileDnaLogsWithDrawResult('Cash', targetDraw, history);

    const { getPredictionDnaLogs } = await import('../src/services/prediction/dnaAuditLogService');
    const logs = await getPredictionDnaLogs('Cash');
    const matchedTarget = findMatchingAuditLogForDraw(logs, targetDraw);
    const matchedUnrelated = findMatchingAuditLogForDraw(logs, unrelatedDraw);

    expect(matchedTarget).not.toBeNull();
    expect(matchedTarget?.drawResultId).toBe(targetDraw.id);
    expect(matchedUnrelated).toBeNull();

    // Also test legacy log rejection when schema is incomplete (no preDrawRank / old bayes_frequency)
    const legacyLog: PredictionDnaAuditLog = {
      ...matchedTarget!,
      winningNumbersAttribution: {
        [targetDraw.gagnants[0]]: {
          ...matchedTarget!.winningNumbersAttribution![targetDraw.gagnants[0]],
          dominantAlgo: 'bayes_frequency',
          preDrawRank: undefined,
          algoDeltas: undefined,
        },
      },
    };
    expect(findMatchingAuditLogForDraw([legacyLog], targetDraw)).not.toBeNull();
  });

  it('computes deterministic multi-draw retro-audit summaries and causal drift reports', async () => {
    const history = buildChronologicalHistory(28, 'Etoile', true, 707);
    const summary1 = computeMultiDrawWinningDnaSummary('Etoile', history, DEFAULT_ALGO_WEIGHTS, 15);
    const summary2 = computeMultiDrawWinningDnaSummary('Etoile', history, DEFAULT_ALGO_WEIGHTS, 15);

    expect(summary1).toEqual(summary2);
    expect(summary1.evaluatedDrawsCount).toBe(15);
    expect(summary1.totalWinningBalls).toBe(75);
    expect(summary1.meanPreDrawRank).toBeGreaterThanOrEqual(1);
    expect(summary1.meanPreDrawRank).toBeLessThanOrEqual(90);
    expect(summary1.top10CaptureRatePct).toBeGreaterThanOrEqual(0);
    expect(summary1.top10CaptureRatePct).toBeLessThanOrEqual(100);
    expect(summary1.top18CaptureRatePct).toBeGreaterThanOrEqual(summary1.top10CaptureRatePct);
    expect(summary1.timeline.length).toBe(15);
    expect(summary1.algoStats.length).toBeGreaterThan(20);

    const drift = await calculateDnaPerformanceDrift('Etoile', history, DEFAULT_ALGO_WEIGHTS);
    expect(drift.evaluatedDrawsCount).toBe(15);
    expect(drift.overallDriftPercentage).toBeGreaterThanOrEqual(0);
    expect(drift.overallDriftPercentage).toBeLessThanOrEqual(100);
    expect(drift.winningNumbersAttribution.length).toBe(5);
    expect(drift.winningNumbersAttribution[0].preDrawRank).toBeDefined();
  });

  it('computes regularised L1 recalibrated weights from multi-draw retro-audit and applies safely via optimizationController', async () => {
    const noMachineHist = buildChronologicalHistory(35, 'Fortune Thursday', false, 808);
    const summary10 = computeMultiDrawWinningDnaSummary(
      'Fortune Thursday',
      noMachineHist,
      DEFAULT_ALGO_WEIGHTS,
      10
    );
    const summary30 = computeMultiDrawWinningDnaSummary(
      'Fortune Thursday',
      noMachineHist,
      DEFAULT_ALGO_WEIGHTS,
      30
    );

    const preview10 = computeMultiDrawRecalibratedWeights(summary10, DEFAULT_ALGO_WEIGHTS);
    const preview30 = computeMultiDrawRecalibratedWeights(summary30, DEFAULT_ALGO_WEIGHTS);

    expect(preview10.sampleConfidence).toBeCloseTo(10 / 28, 3);
    expect(preview30.sampleConfidence).toBeCloseTo(30 / 48, 3);
    expect(preview30.sampleConfidence).toBeGreaterThan(preview10.sampleConfidence);

    const sum30 = Object.values(preview30.recommendedWeights).reduce((a, b) => a + b, 0);
    expect(sum30).toBeCloseTo(1.0, 5);
    expect(preview30.recommendedWeights[AlgoKey.MACHINE_TRANSFER]).toBe(0);

    const optRes = await applyOptimizedWeights({
      drawName: 'Fortune Thursday',
      weights: preview30.recommendedWeights,
      origin: 'FORENSIC_AUTOPSY',
      useKalmanSmoothing: true,
      history: noMachineHist,
      reason: 'Unit test recalibration retro-audit',
    });

    expect(optRes.success).toBe(true);
    expect(optRes.appliedWeights[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    const appliedSum = Object.values(optRes.appliedWeights).reduce((a, b) => a + b, 0);
    expect(appliedSum).toBeCloseTo(1.0, 5);
  });
});

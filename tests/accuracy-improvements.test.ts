import { describe, it, expect } from 'vitest';
import {
  computeMachineCoverage,
  areDrawsInSameNetwork,
} from '../src/config/networks';
import { computeOrthogonalUniquenessWeights } from '../src/services/prediction/scoringEngine';
import { gapTrendPlugin } from '../src/services/prediction/algorithms/gapTrend';
import { interDrawResonancePlugin } from '../src/services/prediction/algorithms/interDrawResonance';
import { resolveTargetDrawDateIso } from '../src/services/prediction/snapshotFreezeService';
import { computeWalkForwardCalibrationHpc } from '../src/services/wasm/calibrationStackingBridge';
import {
  computeCautiousAggregatedWeightUpdate,
  computeCounterfactualGeneAttributions,
  getCanonicalNetworkIdServer,
  getSameNetworkDrawNamesServer,
  DOMAIN_SIZE,
} from '../supabase/functions/_shared/forensic-learning-engine.ts';
import { AlgoKey, DEFAULT_ALGO_WEIGHTS, AlgoWeights } from '../src/shared/prediction.types';
import type { AlgorithmContext } from '../src/services/prediction/algorithmRegistry';
import type { DrawResult } from '../src/types';

function makeDraws(count: number, drawName: string, withMachine = true, seedOffset = 0): DrawResult[] {
  let state = (1337 + seedOffset * 7919) >>> 0;
  const nextRand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const out: DrawResult[] = [];
  for (let i = 0; i < count; i++) {
    const pool = Array.from({ length: 90 }, (_, k) => k + 1);
    const gagnants: number[] = [];
    for (let j = 0; j < 5; j++) {
      gagnants.push(pool.splice(Math.floor(nextRand() * pool.length), 1)[0]);
    }
    gagnants.sort((a, b) => a - b);

    const machine: number[] = [];
    if (withMachine) {
      for (let j = 0; j < 5; j++) {
        machine.push(pool.splice(Math.floor(nextRand() * pool.length), 1)[0]);
      }
      machine.sort((a, b) => a - b);
    }

    const d = new Date(Date.UTC(2026, 5, 1) - i * 86400_000);
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const yyyy = d.getUTCFullYear();
    out.push({
      id: `${drawName}_${i}`,
      drawName,
      date: `${dd}/${mm}/${yyyy}`,
      gagnants,
      machine,
    });
  }
  return out;
}

function makeMinimalAlgorithmContext(history: DrawResult[], drawName: string, extra?: Record<string, unknown>): AlgorithmContext {
  return {
    drawName,
    history,
    features: {} as AlgorithmContext['features'],
    advancedMetrics: {} as AlgorithmContext['advancedMetrics'],
    pluginCache: {},
    deterministicSeed: 424242,
    statisticalBounds: {
      median: 5,
      q1: 2,
      q3: 8,
      variance: 4,
      kurtosis: 3,
      skewness: 0,
      shannonEntropy: Math.log2(90) * 0.9,
      hurstExponent: 0.55,
    },
    ...(extra ?? {}),
  };
}

describe('Améliorations de Précision, Calibration, Contexte Réseau & Hygiène Causale', () => {
  it('1. Zero-variance genes receive 0 weight when active non-flat genes exist, and all-constant preserves weights', () => {
    const weights: AlgoWeights = {
      ...DEFAULT_ALGO_WEIGHTS,
      [AlgoKey.FREQUENCY]: 0.4,
      [AlgoKey.GAPS]: 0.4,
      [AlgoKey.GAP_TREND]: 0.2,
    };
    const activeVecA = Array.from({ length: 90 }, (_, i) => (i + 1) * 0.9);
    const activeVecB = Array.from({ length: 90 }, (_, i) => ((i * 7) % 90) + 1);
    const flatVec = new Array<number>(90).fill(50.0);

    const adjusted = computeOrthogonalUniquenessWeights(
      {
        [AlgoKey.FREQUENCY]: activeVecA,
        [AlgoKey.GAPS]: activeVecB,
        [AlgoKey.GAP_TREND]: flatVec,
      },
      weights
    );

    expect(adjusted[AlgoKey.GAP_TREND]).toBe(0);
    expect(adjusted[AlgoKey.FREQUENCY]).toBeGreaterThan(0);
    expect(adjusted[AlgoKey.GAPS]).toBeGreaterThan(0);

    // Fallback: if all channels are constant, do not wipe out weights
    const allConstant = computeOrthogonalUniquenessWeights(
      {
        [AlgoKey.FREQUENCY]: flatVec,
        [AlgoKey.GAPS]: flatVec,
      },
      { [AlgoKey.FREQUENCY]: 0.5, [AlgoKey.GAPS]: 0.5 } as AlgoWeights
    );
    expect(allConstant[AlgoKey.FREQUENCY]).toBe(0.5);
    expect(allConstant[AlgoKey.GAPS]).toBe(0.5);
  });

  it('2. gapTrendPlugin produces continuous Empirical-Bayes hazard scores for 2..5 appearances and neutral 50 for < 2', () => {
    const history: DrawResult[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `gt_${idx}`,
      drawName: 'NATIONAL',
      date: `0${Math.min(9, idx + 1)}/06/2026`,
      // Number 10 appears 3 times (idxs 0, 5, 11 => 2 gaps), Number 25 appears 2 times (idxs 1, 10 => 1 gap), Number 77 appears 1 time
      gagnants: idx === 0 ? [10, 1, 2, 3, 4]
        : idx === 1 ? [25, 1, 2, 3, 4]
        : idx === 5 ? [10, 1, 2, 3, 4]
        : idx === 10 ? [25, 1, 2, 3, 4]
        : idx === 11 ? [10, 1, 2, 3, 4]
        : [1, 2, 3, 4, 5],
      machine: [],
    }));

    const ctx = makeMinimalAlgorithmContext(history, 'NATIONAL');
    gapTrendPlugin.precompute!(ctx);

    const singleAppearance = gapTrendPlugin.evaluate(77, ctx);
    const twoAppearances = gapTrendPlugin.evaluate(25, ctx);
    const threeAppearances = gapTrendPlugin.evaluate(10, ctx);

    expect(singleAppearance.score).toBe(50);
    expect(twoAppearances.score).toBeGreaterThan(0);
    expect(twoAppearances.score).toBeLessThan(100);
    expect(twoAppearances.score).not.toBe(50);
    expect(threeAppearances.score).toBeGreaterThan(0);
    expect(threeAppearances.score).toBeLessThan(100);
    expect(threeAppearances.score).not.toBe(50);
  });

  it('3. interDrawResonancePlugin uses ctx.networkHistories with strict 2-network isolation', () => {
    const fridayHistory = makeDraws(12, 'FRIDAY BONANZA', true, 1);
    const nationalHistory = makeDraws(12, 'NATIONAL', true, 2);
    const espoirHistory = makeDraws(12, 'ESPOIR', true, 3); // Different network (quotidien)

    // Predecessor of NATIONAL is FRIDAY BONANZA; ESPOIR must NEVER bleed into NATIONAL
    const ctxWithNetwork = makeMinimalAlgorithmContext(nationalHistory, 'NATIONAL', {
      networkHistories: {
        'FRIDAY BONANZA': fridayHistory,
        ESPOIR: espoirHistory,
      },
    });
    interDrawResonancePlugin.precompute!(ctxWithNetwork);
    const scores = Array.from({ length: 90 }, (_, i) => interDrawResonancePlugin.evaluate(i + 1, ctxWithNetwork).score);
    const uniqueScores = new Set(scores.map((s) => Number(s.toFixed(4))));
    expect(uniqueScores.size).toBeGreaterThan(5);

    // Cross-network only: ESPOIR alone cannot feed NATIONAL (falls back safely inside hebdomadaire)
    expect(areDrawsInSameNetwork('NATIONAL', 'ESPOIR')).toBe(false);
    expect(areDrawsInSameNetwork('NATIONAL', 'FRIDAY BONANZA')).toBe(true);
    expect(getCanonicalNetworkIdServer('NATIONAL')).toBe('hebdomadaire');
    expect(getCanonicalNetworkIdServer('ESPOIR')).toBe('quotidien');
    expect(getSameNetworkDrawNamesServer('NATIONAL')).toHaveLength(6);
    expect(getSameNetworkDrawNamesServer('ESPOIR')).toHaveLength(22);
  });

  it('4. computeMachineCoverage returns [0, 1] strictly isolated to drawName (0 for Fortune Thursday)', () => {
    const fullMachine = makeDraws(10, 'NATIONAL', true, 10);
    const noMachine = makeDraws(10, 'NATIONAL', false, 13);
    const halfMachine = [
      ...makeDraws(5, 'NATIONAL', true, 11),
      ...makeDraws(5, 'NATIONAL', false, 12),
    ];
    expect(computeMachineCoverage('NATIONAL', fullMachine)).toBeCloseTo(1.0, 6);
    expect(computeMachineCoverage('NATIONAL', halfMachine)).toBeCloseTo(0.5, 6);
    expect(computeMachineCoverage('NATIONAL', noMachine)).toBe(0);
    expect(computeMachineCoverage('FORTUNE THURSDAY', fullMachine)).toBe(0);
    expect(computeMachineCoverage('FORTUNE THURSDAY', [])).toBe(0);
  });

  it('5. resolveTargetDrawDateIso enforces causal date invariant created_at <= target_date 23:59:59 UTC across timestamps', () => {
    // Late evening timestamp (23:50 UTC) for multiple scheduled draws
    const testTimestamps = [
      Date.UTC(2026, 6, 6, 23, 55, 0),
      Date.UTC(2026, 6, 7, 0, 5, 0),
      Date.UTC(2026, 6, 11, 18, 30, 0),
    ];
    for (const ts of testTimestamps) {
      for (const draw of ['NATIONAL', 'ESPOIR', 'FORTUNE THURSDAY', 'UNKNOWN_DRAW']) {
        const targetIso = resolveTargetDrawDateIso(draw, ts);
        const [y, m, d] = targetIso.split('-').map(Number);
        const endUtc = Date.UTC(y, m - 1, d, 23, 59, 59, 999);
        expect(ts).toBeLessThanOrEqual(endUtc);
      }
    }
  });

  it('6. 8-channel OOF stacking & server intra-network Empirical-Bayes pooling preserve invariance', () => {
    const timeline = makeDraws(32, 'NATIONAL', true, 99)
      .slice()
      .reverse()
      .map((d) => ({
        date: d.date,
        gagnants: d.gagnants,
        machine: d.machine || [],
      }));

    const calib = computeWalkForwardCalibrationHpc('NATIONAL', 15, timeline, { ...DEFAULT_ALGO_WEIGHTS });
    expect(calib.evaluatedWindows).toBeGreaterThan(0);
    expect(Number.isFinite(calib.brierScore)).toBe(true);
    expect(Number.isFinite(calib.brierSkillScore)).toBe(true);
    expect(calib.decileCalibration).toHaveLength(10);

    // Server counterfactual ablation ignores zero-variance flat genes & intra-network pool lifts cold sample safely
    const winners = [3, 17, 33, 58, 82];
    const winSet = new Set(winners);
    const attrs = computeCounterfactualGeneAttributions({
      channelKeys: ['good', 'bad', 'flat'],
      geneScores: {
        good: Array.from({ length: DOMAIN_SIZE }, (_, i) => (winSet.has(i + 1) ? 0.9 : 0.1)),
        bad: Array.from({ length: DOMAIN_SIZE }, (_, i) => (winSet.has(i + 1) ? 0.05 : 0.7)),
        flat: new Array<number>(DOMAIN_SIZE).fill(0.5),
      },
      weights: { good: 0.4, bad: 0.4, flat: 0.2 },
      actualWinners: winners,
    });
    const flatAttr = attrs.find((a) => a.key === 'flat')!;
    expect(flatAttr.counterfactualScore).toBe(0);

    const smallPool = Array.from({ length: 10 }, () => ({
      exactHits: 2,
      brierScore: 0.041,
      logLoss: 0.175,
      ece: 0.015,
    }));
    const cautiousPooled = computeCautiousAggregatedWeightUpdate({
      currentWeights: { good: 0.4, bad: 0.4, flat: 0.2 },
      drawAttributionsWindow: [attrs],
      windowMetrics: [{ exactHits: 2, brierScore: 0.042, logLoss: 0.18, ece: 0.02 }],
      networkPoolMetrics: smallPool,
    });
    expect(cautiousPooled.audit.networkPoolingActive).toBe(true);
    expect(cautiousPooled.audit.prudenceModeActive).toBe(true);

    const strongPool = Array.from({ length: 32 }, () => ({
      exactHits: 2,
      brierScore: 0.041,
      logLoss: 0.175,
      ece: 0.015,
    }));
    const pooledUpdate = computeCautiousAggregatedWeightUpdate({
      currentWeights: { good: 0.4, bad: 0.4, flat: 0.2 },
      drawAttributionsWindow: [attrs],
      windowMetrics: [{ exactHits: 2, brierScore: 0.042, logLoss: 0.18, ece: 0.02 }],
      networkPoolMetrics: strongPool,
    });
    expect(pooledUpdate.audit.networkPoolingActive).toBe(true);
    expect(pooledUpdate.audit.effectiveSampleSize).toBeGreaterThanOrEqual(18);
    expect(pooledUpdate.audit.prudenceModeActive).toBe(false);
    expect(pooledUpdate.updatedWeights.good).toBeGreaterThan(pooledUpdate.updatedWeights.bad);
  });
});

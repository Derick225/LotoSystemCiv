import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { AlgoKey } from '../src/shared/prediction.types';
import { DrawResult, AlgoWeights } from '../src/types';
import { getDefaultWeights } from '../src/services/prediction/weightsManager';
import { wasmHpcWorkerPool } from '../src/services/wasm/wasmHpcWorkerPool';
import {
  computeEpigenomeMatrixHpc,
  computeEpigenomeMatrixAsync,
  computeSequenceOrderMetricsHpc,
  computeSequenceOrderMetricsAsync,
  scoreEpigenomeWalkForwardStepHpc,
  scoreEpigenomeWalkForwardStepAsync,
  computeHedgeFixedShareStepHpc,
  computeHedgeFixedShareStepAsync,
  computeKlDivergenceHpc,
  computeKlDivergenceAsync,
  runMonteCarloWhatIfHpc,
  runMonteCarloWhatIfAsync,
  runFinancialSimulationHpc,
  runFinancialSimulationAsync,
  computeClosedLoopAutopsyHpc,
  computeClosedLoopAutopsyAsync,
  optimizeNeuralWeightsBceHpc,
  optimizeNeuralWeightsBceAsync,
  computeGapRangeAnalysisHpc,
  computeGapRangeAnalysisAsync,
  computeGapRangeWalkForwardHpc,
  computeGapRangeWalkForwardAsync,
  mineCyclePatternsHpc,
  mineCyclePatternsAsync,
} from '../src/services/wasm/lotoEngineBridge';
import {
  computeKLDivergence,
  computeKLDivergenceAsync,
  runMonteCarloStressTest,
  runMonteCarloStressTestAsync,
} from '../src/services/simulation/whatIfEngine';
import { gapRangeSequenceService } from '../src/services/prediction/gapRangeSequenceService';
import { patternDiscoveryService } from '../src/services/prediction/patternDiscoveryService';
import {
  synthesizeDnaGeneSequenceAndWeights,
  synthesizeDnaGeneSequenceAndWeightsAsync,
} from '../src/services/prediction/dnaGeneSequenceService';

const ROOT = process.cwd();

function readProjectFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function createDeterministicHistory(
  count: number,
  drawName: string = 'NATIONAL',
  seedInit: number = 0x20261203
): DrawResult[] {
  let state = BigInt(seedInit);
  const a = 6364136223846793005n;
  const c = 1442695040888963407n;
  const mask = (1n << 64n) - 1n;

  const chrono: DrawResult[] = [];
  const startMs = Date.UTC(2024, 0, 1);

  for (let t = 0; t < count; t++) {
    const pool = Array.from({ length: 90 }, (_, i) => i + 1);
    const g: number[] = [];
    for (let k = 0; k < 5; k++) {
      state = (state * a + c) & mask;
      const idx = Number((state >> 32n) % BigInt(pool.length));
      g.push(pool[idx]);
      pool.splice(idx, 1);
    }
    g.sort((x, y) => x - y);
    const iso = new Date(startMs + t * 86400_000).toISOString().slice(0, 10);
    chrono.push({
      id: `prio-draw-${t}`,
      drawName,
      date: iso,
      gagnants: g,
      machine: [],
    });
  }

  return chrono.reverse();
}

function flattenHistoryChrono(historyNewestFirst: DrawResult[]): Int32Array {
  const chrono = [...historyNewestFirst].reverse();
  const flat = new Int32Array(chrono.length * 5);
  for (let t = 0; t < chrono.length; t++) {
    for (let col = 0; col < 5; col++) {
      flat[t * 5 + col] = chrono[t].gagnants[col] ?? 0;
    }
  }
  return flat;
}

describe('Priority Remediation Suite (Rust Isolation + Edge Auth/25-Algo + Worker Pool)', () => {
  describe('Priority 1 — Rust Hebdomadaire (6 tirages) & Blocage Inter-Réseaux', () => {
    it('defines all 6 canonical weekly draws and network isolation guards in in_memory_store.rs', () => {
      const rs = readProjectFile('crates/loto-engine/src/in_memory_store.rs');

      const expectedWeekly = [
        'MONDAY SPECIAL',
        'LUCKY TUESDAY',
        'MIDWEEK',
        'FORTUNE THURSDAY',
        'FRIDAY BONANZA',
        'NATIONAL',
      ];
      for (const name of expectedWeekly) {
        expect(rs).toContain(`"${name}"`);
      }

      expect(rs).toContain('pub const WEEKLY_DRAWS: [&str; 6]');
      expect(rs).toContain('pub fn normalize_draw_key');
      expect(rs).toContain('pub fn classify_network_id');
      expect(rs).toContain('verify_same_network');
      expect(rs).toContain('"hebdomadaire"');
      expect(rs).toContain('"quotidien"');
    });
  });

  describe('Priority 2 — Edge Functions Session Guards & 25 Canonical AlgoKeys', () => {
    it('keeps _shared/algo-keys.ts aligned 1-to-1 with src/shared/prediction.types.ts', async () => {
      const sharedAlgoSrc = readProjectFile('supabase/functions/_shared/algo-keys.ts');
      const canonicalKeys = Object.values(AlgoKey);
      expect(canonicalKeys.length).toBe(25);
      for (const k of canonicalKeys) {
        expect(sharedAlgoSrc).toContain(`'${k}'`);
      }

      const mod = await import('../supabase/functions/_shared/algo-keys');
      expect(mod.CANONICAL_ALGO_KEYS.length).toBe(25);
      expect([...mod.CANONICAL_ALGO_KEYS]).toEqual(canonicalKeys);
      const norm = mod.normalizeCanonicalWeights(
        { machine_bias: 0.4, wavelet: 0.6 },
        { includeMachine: true }
      );
      expect(Object.keys(norm).length).toBe(25);
      expect(norm.machine_transfer).toBeGreaterThan(0);
      expect(norm.inter_monthly_resonance).toBeGreaterThan(0);
    });

    it('enforces requireEdgeSession across all protected Edge handlers and removes bogus keys/validatedData bug', () => {
      const handlersWithAuth = [
        'supabase/functions/nexus-api/handlers/hybrid-prediction.ts',
        'supabase/functions/nexus-api/handlers/analyze-drift.ts',
        'supabase/functions/nexus-api/handlers/optimize-weights.ts',
        'supabase/functions/nexus-api/handlers/predict-elite.ts',
        'supabase/functions/nexus-api/handlers/ask-oracle.ts',
        'supabase/functions/nexus-api/handlers/init-payment.ts',
        'supabase/functions/nexus-api/handlers/run-ml-models.ts',
        'supabase/functions/nexus-api/handlers/run-simulation.ts',
      ];

      for (const rel of handlersWithAuth) {
        const src = readProjectFile(rel);
        expect(src).toContain('requireEdgeSession(');
      }

      const predictEliteSrc = readProjectFile(
        'supabase/functions/nexus-api/handlers/predict-elite.ts'
      );
      expect(predictEliteSrc).not.toContain('validatedData');
      expect(predictEliteSrc).toContain('CANONICAL_ALGO_METADATA');
      expect(predictEliteSrc).toContain('normalizeCanonicalWeights');

      const analyzeDriftSrc = readProjectFile(
        'supabase/functions/nexus-api/handlers/analyze-drift.ts'
      );
      expect(analyzeDriftSrc).not.toContain("'wavelet'");
      expect(analyzeDriftSrc).toContain('normalizeCanonicalWeights');

      const initPaymentSrc = readProjectFile(
        'supabase/functions/nexus-api/handlers/init-payment.ts'
      );
      expect(initPaymentSrc).toContain('status: 403');
      expect(initPaymentSrc).toContain('auth.user.id !== userId');
    });
  });

  describe('Priority 3 — Offloaded Worker Pool Tasks & Async Bridge/Service Parity', () => {
    it('executes all 12 newly offloaded bridge tasks deterministically without detaching caller TypedArrays', async () => {
      const history = createDeterministicHistory(45, 'NATIONAL', 0x55443322);
      const flat = flattenHistoryChrono(history);

      // 1-4: Epigenome tasks
      const k = 4;
      const rawEpistasisFlat = new Float64Array(k * k).fill(0.05);
      const epistasisSamplesFlat = new Float64Array(k * k).fill(3);
      const lineageWeightsFlat = new Float64Array([0.25, 0.25, 0.25, 0.25, 0.3, 0.2, 0.3, 0.2]);
      const initialWeights = new Float64Array([0.25, 0.25, 0.25, 0.25]);
      const armIds = new Uint8Array([0, 1, 2, 3]);
      const proofCredibilities = new Float64Array([0.2, 0.5, 0.8, 0.1]);
      const proofScores = new Float64Array([0.4, 1.5, 2.2, 0.1]);
      const baseAnalysisSignals = new Float64Array([0.1, -0.05, 0.2, 0.0]);
      const forcedZeroFlags = new Uint8Array([0, 0, 0, 0]);

      const epiInput = {
        rawEpistasisFlat,
        epistasisSamplesFlat,
        lineageWeightsFlat,
        numLineage: 2,
        initialWeights,
        armIds,
        proofCredibilities,
        proofScores,
        baseAnalysisSignals,
        forcedZeroFlags,
        numGenes: k,
        hurst: 0.52,
        entropyNorm: 0.96,
        totalEvidenceUnits: 12,
      };
      const epiSync = computeEpigenomeMatrixHpc(epiInput);
      const epiAsync = await computeEpigenomeMatrixAsync(epiInput);
      expect(epiAsync.rawTargetWeights).toEqual(epiSync.rawTargetWeights);
      expect(epiInput.rawEpistasisFlat.length).toBe(k * k); // Caller buffer not detached

      const seqA = new Uint32Array([1, 2, 3, 4]);
      const seqB = new Uint32Array([2, 1, 4, 3]);
      expect(await computeSequenceOrderMetricsAsync(seqA, seqB)).toEqual(
        computeSequenceOrderMetricsHpc(seqA, seqB)
      );
      expect(seqA.length).toBe(4);

      const pluginScoresFlat = new Float64Array(k * 90);
      for (let i = 0; i < pluginScoresFlat.length; i++) {
        pluginScoresFlat[i] = ((i * 17) % 100) / 100;
      }
      const wfStepIn = {
        pluginScoresFlat,
        epiWeights: initialWeights,
        baseWeights: initialWeights,
        numGenes: k,
        actualWinners: new Uint8Array([5, 19, 37, 61, 82]),
        tauEpi: 1.0,
        tauBase: 1.0,
      };
      const wfStepSync = scoreEpigenomeWalkForwardStepHpc(wfStepIn);
      const wfStepAsync = await scoreEpigenomeWalkForwardStepAsync(wfStepIn);
      expect(wfStepAsync.brierEpi).toBeCloseTo(wfStepSync.brierEpi, 10);
      expect(wfStepIn.pluginScoresFlat.length).toBe(k * 90);

      const hedgeIn = {
        currentWeights: initialWeights,
        channelLosses: new Float64Array([0.2, 0.3, 0.15, 0.4]),
        priorWeights: initialWeights,
        forcedZeroFlags,
        horizonT: 12,
      };
      const hedgeSync = computeHedgeFixedShareStepHpc(hedgeIn);
      const hedgeAsync = await computeHedgeFixedShareStepAsync(hedgeIn);
      expect(Array.from(hedgeAsync.weights)).toEqual(Array.from(hedgeSync.weights));

      // 5-9: Simulation & Autopsy tasks
      const pBase = new Float64Array(90).fill(1 / 90);
      const pSim = new Float64Array(90).map((_, idx) => (idx < 45 ? 1.5 / 90 : 0.5 / 90));
      expect(await computeKlDivergenceAsync(pBase, pSim)).toBeCloseTo(
        computeKlDivergenceHpc(pBase, pSim),
        10
      );
      expect(pBase.length).toBe(90);

      const mcParams = {
        baseMatrix: pluginScoresFlat,
        kAlgos: k,
        baseWeights: initialWeights,
        iterations: 15,
        noiseStdDev: 0.05,
        seed: 0x12345678n,
      };
      const mcSync = runMonteCarloWhatIfHpc(mcParams);
      const mcAsync = await runMonteCarloWhatIfAsync(mcParams);
      expect(mcAsync.slice(0, 10)).toEqual(mcSync.slice(0, 10));

      const finParams = {
        hitsHistory: new Int32Array([0, 1, 0, 2, 1, 0, 1]),
        confidences: new Float64Array([60, 75, 55, 82, 70, 62, 68]),
        multipliers: new Float64Array([0, 2, 0, 12, 2, 0, 2]),
        strategyCode: 3,
        initialBankroll: 10000,
        unitBet: 500,
      };
      expect(await runFinancialSimulationAsync(finParams)).toEqual(
        runFinancialSimulationHpc(finParams)
      );

      const autParams = {
        predictedNumbers: new Int32Array([5, 19, 37, 61, 82]),
        actualWinners: new Int32Array([5, 20, 37, 65, 88]),
        currentWeights: initialWeights,
        algoContributionsFlat: new Float64Array(k * 90).fill(0.25),
        numAlgos: k,
        historyDepth: 45,
      };
      const autSync = computeClosedLoopAutopsyHpc(autParams);
      const autAsync = await computeClosedLoopAutopsyAsync(autParams);
      expect(autAsync.brierScore).toBeCloseTo(autSync.brierScore, 10);
      expect(Array.from(autAsync.updatedWeights)).toEqual(Array.from(autSync.updatedWeights));

      const bceParams = {
        trainFeaturesFlat: new Float64Array(2 * 90 * k).fill(0.1),
        trainTargetsFlat: new Float64Array(2 * 90).fill(0),
        valFeaturesFlat: new Float64Array(1 * 90 * k).fill(0.1),
        valTargetsFlat: new Float64Array(1 * 90).fill(0),
        initWeights: initialWeights,
        credibility: proofCredibilities,
        lockedZero: forcedZeroFlags,
        numTrain: 2,
        numVal: 1,
        kAlgos: k,
        epochs: 2,
        learningRate: 0.01,
        momentum: 0.5,
        l2Reg: 0.001,
      };
      expect(await optimizeNeuralWeightsBceAsync(bceParams)).toEqual(
        optimizeNeuralWeightsBceHpc(bceParams)
      );

      // 10-12: Gap Range & Pattern Mining tasks
      const gapSync = computeGapRangeAnalysisHpc(flat, history.length, 5);
      const gapAsync = await computeGapRangeAnalysisAsync(flat, history.length, 5);
      expect(Array.from(gapAsync.optimalFive)).toEqual(Array.from(gapSync.optimalFive));
      expect(Array.from(gapAsync.reserveTwo)).toEqual(Array.from(gapSync.reserveTwo));
      expect(flat.length).toBe(history.length * 5);

      const wfGapSync = computeGapRangeWalkForwardHpc(flat, history.length, 5, 12);
      const wfGapAsync = await computeGapRangeWalkForwardAsync(flat, history.length, 5, 12);
      expect(wfGapAsync.evalCount).toBe(wfGapSync.evalCount);
      expect(wfGapAsync.meanBrierScore).toBeCloseTo(wfGapSync.meanBrierScore, 10);

      const mineSync = mineCyclePatternsHpc(flat, history.length, 5, 10, 0, true);
      const mineAsync = await mineCyclePatternsAsync(flat, history.length, 5, 10, 0, true);
      expect(mineAsync.totalCycles).toBe(mineSync.totalCycles);
      expect(Array.from(mineAsync.pairCycleSupports)).toEqual(Array.from(mineSync.pairCycleSupports));

      // Verify pool exposes all async methods cleanly
      expect(typeof wasmHpcWorkerPool.computeGapRangeAnalysisHpcAsync).toBe('function');
    });

    it('matches synchronous results across async service wrappers (whatIfEngine, gapRangeSequence, patternDiscovery, dnaGeneSequence)', async () => {
      const history = createDeterministicHistory(42, 'NATIONAL', 0x778899aa);
      const weights: AlgoWeights = getDefaultWeights();

      // whatIfEngine async parity
      const pA = Array.from({ length: 90 }, () => 1 / 90);
      const pB = Array.from({ length: 90 }, (_, i) => (i < 45 ? 1.2 / 90 : 0.8 / 90));
      expect(await computeKLDivergenceAsync(pA, pB)).toBeCloseTo(computeKLDivergence(pA, pB), 10);

      const evalGrid = (w: AlgoWeights) => {
        const sum = Object.values(w).reduce((acc, v) => acc + (v || 0), 0) || 1;
        return Array.from({ length: 90 }, (_, i) => ((i % 7) + 1) / (10 * sum));
      };
      expect(await runMonteCarloStressTestAsync(weights, evalGrid, 12, 0.04)).toEqual(
        runMonteCarloStressTest(weights, evalGrid, 12, 0.04)
      );

      // gapRangeSequenceService async parity
      const syncGap = gapRangeSequenceService.analyzeGapRangeSequences('NATIONAL', history);
      const asyncGap = await gapRangeSequenceService.analyzeGapRangeSequencesAsync(
        'NATIONAL',
        history
      );
      expect(asyncGap.selectionSynthesis.optimalFive).toEqual(syncGap.selectionSynthesis.optimalFive);
      expect(asyncGap.selectionSynthesis.reserveTwo).toEqual(syncGap.selectionSynthesis.reserveTwo);
      expect(asyncGap.topPredictedBins).toEqual(syncGap.topPredictedBins);

      const syncWf = gapRangeSequenceService.evaluateGapRangeWalkForward('NATIONAL', history, 12);
      const asyncWf = await gapRangeSequenceService.evaluateGapRangeWalkForwardAsync(
        'NATIONAL',
        history,
        12
      );
      expect(asyncWf.evalCount).toBe(syncWf.evalCount);
      expect(asyncWf.meanBrierScore).toBeCloseTo(syncWf.meanBrierScore, 10);

      // patternDiscoveryService async parity
      const syncPat = patternDiscoveryService.discoverPatterns('NATIONAL', history, {
        cycleLength: 10,
      });
      const asyncPat = await patternDiscoveryService.discoverPatternsAsync('NATIONAL', history, {
        cycleLength: 10,
      });
      expect(asyncPat.totalCycles).toBe(syncPat.totalCycles);
      expect(asyncPat.recommendedSelection?.optimalFive).toEqual(
        syncPat.recommendedSelection?.optimalFive
      );

      // dnaGeneSequenceService async parity
      const syncDna = synthesizeDnaGeneSequenceAndWeights({
        drawName: 'NATIONAL',
        history,
        currentWeights: weights,
      });
      const asyncDna = await synthesizeDnaGeneSequenceAndWeightsAsync({
        drawName: 'NATIONAL',
        history,
        currentWeights: weights,
      });
      expect(asyncDna.optimizedWeights).toEqual(syncDna.optimizedWeights);
      expect(asyncDna.sequenceMetrics.sequenceSignature).toBe(
        syncDna.sequenceMetrics.sequenceSignature
      );
    });
  });
});

import { describe, it, expect, beforeAll } from 'vitest';
import { wasmHpcWorkerPool } from '../src/services/wasm/wasmHpcWorkerPool';
import { calculateSpatialMetricsAsync, getBarycenterTrajectoryAsync } from '../src/services/spatialService';
import type { DrawResult } from '../src/types';
import {
  initLotoEngineWasm,
  computeKlDivergenceHpc,
  computeSequenceOrderMetricsHpc,
  computeGapRangeAnalysisHpc,
  computeGapRangeWalkForwardHpc,
  mineCyclePatternsHpc,
  optimizeNeuralWeightsBceHpc,
} from '../src/services/wasm/lotoEngineBridge';
import { AlgoKey, TOTAL_ALGO_COUNT, ACTIVE_ALGO_COUNT } from '../src/shared/prediction.types';
import { CANONICAL_ALGO_KEYS } from '../supabase/functions/_shared/forensic-learning-engine';
import { computeKLDivergenceAsync, runMonteCarloStressTestAsync } from '../src/services/simulation/whatIfEngine';
import { patternDiscoveryService } from '../src/services/prediction/patternDiscoveryService';
import { gapRangeSequenceService } from '../src/services/prediction/gapRangeSequenceService';
import {
  synthesizeDnaGeneSequenceAndWeights,
  synthesizeDnaGeneSequenceAndWeightsAsync,
} from '../src/services/prediction/dnaGeneSequenceService';
import { getDefaultWeights } from '../src/services/prediction/weightsManager';

function buildDeterministicDraws(count: number, drawName: string = 'MONDAY SPECIAL'): DrawResult[] {
  const draws: DrawResult[] = [];
  for (let i = 0; i < count; i++) {
    const base = (i * 11 + 3) % 90;
    const nums = [0, 1, 2, 3, 4].map((k) => ((base + k * 17) % 90) + 1);
    draws.push({
      id: `wf_${i}`,
      drawName,
      date: `${String(28 - (i % 28)).padStart(2, '0')}/${String(1 + (Math.floor(i / 28) % 12)).padStart(2, '0')}/2025`,
      gagnants: nums,
    });
  }
  return draws;
}

describe('Chantier B: Web Worker WASM Dédié & Pool HPC 60 FPS', () => {
  beforeAll(async () => {
    await initLotoEngineWasm();
  });

  describe('Métriques du Pool & Robustesse Déterministe', () => {
    it('initializes the pool and provides operational metrics', () => {
      const metrics = wasmHpcWorkerPool.getMetrics();
      expect(metrics).toBeDefined();
      expect(typeof metrics.workerActive).toBe('boolean');
      expect(typeof metrics.totalTasksExecuted).toBe('number');
      expect(typeof metrics.fallbackCount).toBe('number');
      expect(typeof metrics.pendingTasks).toBe('number');
    });

    it('executes a PING task without throwing', async () => {
      const res = await wasmHpcWorkerPool.executeTask<{ status: string; timestamp: number }>('PING');
      expect(res).toBeDefined();
      expect(res.status).toMatch(/^PONG/);
      expect(res.timestamp).toBeGreaterThan(0);
    });
  });

  describe('Calculs Spatiaux Asynchrones Hors Thread Principal', () => {
    it('computes spatial grid densities, gravity wells and entropy asynchronously', async () => {
      const flat = new Int32Array([
        5, 15, 25, 35, 45,
        10, 20, 30, 40, 50,
        1, 2, 3, 4, 5,
      ]);
      const result = await wasmHpcWorkerPool.computeSpatialGridAsync(flat, 3);

      expect(result).toBeDefined();
      expect(result.gridDensity).toHaveLength(90);
      expect(result.gravityPulls).toHaveLength(90);
      expect(result.entropy).toBeGreaterThan(0);
      expect(result.entropy).toBeLessThanOrEqual(1.0);
      expect(result.barycenterX).toBeGreaterThanOrEqual(0);
      expect(result.barycenterX).toBeLessThanOrEqual(10);
      expect(result.barycenterY).toBeGreaterThanOrEqual(0);
      expect(result.barycenterY).toBeLessThanOrEqual(9);
      expect(result.densityThreshold).toBeGreaterThan(0);

      // Verify non-zero density at drawn indices
      expect(result.gridDensity[4]).toBeGreaterThan(0); // number 5 (idx 4)
      expect(result.gridDensity[14]).toBeGreaterThan(0); // number 15 (idx 14)
    });

    it('computes barycenter trajectories over slices asynchronously', async () => {
      const mockDraws = [
        { gagnants: [10, 20, 30, 40, 50], date: '2026-01-01' },
        { gagnants: [60, 70, 80, 85, 90], date: '2026-01-02' },
      ];
      const traj = await wasmHpcWorkerPool.computeBarycenterTrajectoryAsync(mockDraws, 2);

      expect(traj).toHaveLength(2);
      expect(traj[0].drawIndex).toBe(0);
      expect(traj[1].drawIndex).toBe(1);
      expect(traj[0].x).toBeGreaterThanOrEqual(0);
      expect(traj[0].y).toBeGreaterThanOrEqual(0);
    });
  });

  describe('Corrélations de Pearson Asynchrones (Zéro Allocation)', () => {
    it('computes Pearson correlation asynchronously with exact precision', async () => {
      const x = [1, 2, 3, 4, 5, 6, 7, 8];
      const y = [2, 4, 6, 8, 10, 12, 14, 16];
      const r = await wasmHpcWorkerPool.computePearsonCorrelationAsync(x, y);

      expect(r).not.toBeNull();
      expect(r!).toBeCloseTo(1.0, 4);
    });

    it('handles zero-variance vectors safely without NaN', async () => {
      const x = [4, 4, 4, 4];
      const y = [1, 2, 3, 4];
      const r = await wasmHpcWorkerPool.computePearsonCorrelationAsync(x, y);

      expect(r).toBeNull();
    });

    it('computes full correlation matrix asynchronously', async () => {
      const scores = {
        markov: [0.2, 0.4, 0.6, 0.8],
        hurst: [0.8, 0.6, 0.4, 0.2],
      };
      const keys = ['markov', 'hurst'] as const;
      const { matrix, average } = await wasmHpcWorkerPool.computePearsonMatrixAsync(scores, keys);

      expect(matrix.markov.markov).toBeCloseTo(1.0, 4);
      expect(matrix.hurst.hurst).toBeCloseTo(1.0, 4);
      expect(matrix.markov.hurst).toBeCloseTo(-1.0, 4);
      expect(average).toBeGreaterThanOrEqual(0);
    });
  });

  describe('Intégration de Haut Niveau dans spatialService (60 FPS)', () => {
    it('calculates full spatial metrics asynchronously with clusters and gravity wells', async () => {
      const mockHistory: DrawResult[] = [
        {
          id: 'd-1',
          date: '2026-01-01',
          drawName: 'Akwaba',
          gagnants: [12, 24, 36, 48, 60],
          machine: [2, 4, 6, 8, 10],
        },
        {
          id: 'd-2',
          date: '2026-01-02',
          drawName: 'Akwaba',
          gagnants: [1, 11, 21, 31, 41],
          machine: [],
        },
      ];

      const metrics = await calculateSpatialMetricsAsync(mockHistory);

      expect(metrics).toBeDefined();
      expect(metrics.gridDensity).toHaveLength(91);
      expect(metrics.barycenter.x).toBeGreaterThanOrEqual(0);
      expect(metrics.barycenter.y).toBeGreaterThanOrEqual(0);
      expect(Array.isArray(metrics.advancedClusters)).toBe(true);
      expect(Array.isArray(metrics.gravityWells)).toBe(true);
    });

    it('computes trajectory asynchronously with getBarycenterTrajectoryAsync', async () => {
      const mockHistory: DrawResult[] = [
        {
          id: 'd-1',
          date: '2026-01-01',
          drawName: 'Akwaba',
          gagnants: [10, 20, 30, 40, 50],
        },
      ];
      const traj = await getBarycenterTrajectoryAsync(mockHistory, 5);
      expect(traj).toHaveLength(1);
      expect(traj[0].x).toBeGreaterThanOrEqual(0);
      expect(traj[0].y).toBeGreaterThanOrEqual(0);
    });
  });

  describe('Alignement Canonique des 25 AlgoKey', () => {
    it('maintains exact 1:1 parity between frontend AlgoKey enum and edge forensic-learning-engine', () => {
      const enumKeys = Object.values(AlgoKey);
      expect(TOTAL_ALGO_COUNT).toBe(25);
      expect(ACTIVE_ALGO_COUNT).toBe(25);
      expect(enumKeys).toHaveLength(25);
      expect(CANONICAL_ALGO_KEYS).toHaveLength(25);
      expect(new Set(CANONICAL_ALGO_KEYS)).toEqual(new Set(enumKeys));
    });
  });

  describe('Déport Worker Pool: epigenomeBridge, simulationAutopsyBridge & gapRangePatternBridge', () => {
    it('offloads epigenomeBridge matrix, order metrics, walk-forward step, and hedge step safely', async () => {
      const K = 4;
      const rawEpistasisFlat = new Float64Array(K * K);
      rawEpistasisFlat[1] = 0.25;
      rawEpistasisFlat[K] = 0.25;
      const epistasisSamplesFlat = new Float64Array(K * K).fill(3);
      const lineageWeightsFlat = new Float64Array([0.25, 0.25, 0.25, 0.25]);
      const initialWeights = new Float64Array([0.25, 0.25, 0.25, 0.25]);
      const armIds = new Uint8Array([0, 1, 2, 3]);
      const proofCredibilities = new Float64Array([0.6, 0.4, 0.2, 0.1]);
      const proofScores = new Float64Array([2.5, 1.5, 0.8, 0.3]);
      const baseAnalysisSignals = new Float64Array([0.3, -0.1, 0.2, 0.0]);
      const forcedZeroFlags = new Uint8Array([0, 0, 0, 0]);

      const matrixRes = await wasmHpcWorkerPool.computeEpigenomeMatrixHpcAsync({
        rawEpistasisFlat,
        epistasisSamplesFlat,
        lineageWeightsFlat,
        numLineage: 1,
        initialWeights,
        armIds,
        proofCredibilities,
        proofScores,
        baseAnalysisSignals,
        forcedZeroFlags,
        numGenes: K,
        hurst: 0.52,
        entropyNorm: 0.91,
        totalEvidenceUnits: 8,
      });

      expect(matrixRes.rawTargetWeights).toHaveLength(K);
      // Verify caller buffers are not neutered
      expect(rawEpistasisFlat.byteLength).toBe(K * K * 8);
      expect(initialWeights.byteLength).toBe(K * 8);

      const orderAsync = await wasmHpcWorkerPool.computeSequenceOrderMetricsHpcAsync([0, 1, 2, 3], [1, 0, 3, 2]);
      const orderSync = computeSequenceOrderMetricsHpc([0, 1, 2, 3], [1, 0, 3, 2]);
      expect(orderAsync.kendallTau).toBeCloseTo(orderSync.kendallTau, 6);
      expect(orderAsync.spearmanFootrule).toBeCloseTo(orderSync.spearmanFootrule, 6);

      const pluginScoresFlat = new Float64Array(K * 90).fill(0.5);
      const actualWinners = new Uint8Array([5, 18, 33, 52, 77]);
      const wfStep = await wasmHpcWorkerPool.scoreEpigenomeWalkForwardStepHpcAsync({
        pluginScoresFlat,
        epiWeights: initialWeights,
        baseWeights: initialWeights,
        numGenes: K,
        actualWinners,
        tauEpi: 1.0,
        tauBase: 1.0,
      });
      expect(wfStep.top5Epi).toHaveLength(5);
      expect(pluginScoresFlat.byteLength).toBe(K * 90 * 8);

      const hedgeRes = await wasmHpcWorkerPool.computeHedgeFixedShareStepHpcAsync({
        currentWeights: initialWeights,
        channelLosses: new Float64Array([0.1, 0.3, 0.5, 0.8]),
        priorWeights: initialWeights,
        forcedZeroFlags,
        horizonT: 10,
      });
      expect(hedgeRes.weights).toHaveLength(K);
      const sumW = hedgeRes.weights.reduce((a, b) => a + b, 0);
      expect(sumW).toBeCloseTo(1.0, 4);
    });

    it('offloads simulationAutopsyBridge kernels (MonteCarlo WhatIf, KL, Financial, ClosedLoop, NeuralBCE)', async () => {
      const kAlgos = 4;
      const baseMatrix = new Float64Array(90 * kAlgos);
      for (let i = 0; i < baseMatrix.length; i++) {
        baseMatrix[i] = ((i * 7) % 100) / 100;
      }
      const baseWeights = new Float64Array([0.25, 0.25, 0.25, 0.25]);

      const mcStats = await wasmHpcWorkerPool.runMonteCarloWhatIfHpcAsync({
        baseMatrix,
        kAlgos,
        baseWeights,
        iterations: 40,
        noiseStdDev: 0.05,
        seed: 42n,
      });
      expect(mcStats.length).toBeGreaterThan(0);
      expect(baseMatrix.byteLength).toBe(90 * kAlgos * 8);

      const pBase = Array.from({ length: 90 }, () => 1 / 90);
      const pSim = Array.from({ length: 90 }, (_, idx) => (idx < 10 ? 0.02 : 0.8 / 80));
      const klAsync = await wasmHpcWorkerPool.computeKlDivergenceHpcAsync(pBase, pSim);
      const klSync = computeKlDivergenceHpc(pBase, pSim);
      expect(klAsync).toBeCloseTo(klSync, 6);

      const hitsHistory = new Int32Array([1, 2, 0, 3]);
      const confidences = new Float64Array([0.7, 0.8, 0.6, 0.9]);
      const multipliers = new Float64Array([1.0, 1.0, 1.0, 1.0]);
      const finRes = await wasmHpcWorkerPool.runFinancialSimulationHpcAsync({
        hitsHistory,
        confidences,
        multipliers,
        strategyCode: 0,
        initialBankroll: 50000,
        unitBet: 100,
      });
      expect(finRes).toBeDefined();
      expect(finRes.balances).toHaveLength(4);
      expect(hitsHistory.byteLength).toBe(4 * 4);

      const predictedNumbers = new Int32Array([3, 14, 29, 44, 80]);
      const actualWinnersAut = new Int32Array([3, 14, 29, 44, 81]);
      const algoContributionsFlat = new Float64Array(kAlgos * 5).fill(0.5);
      const autopsyRes = await wasmHpcWorkerPool.computeClosedLoopAutopsyHpcAsync({
        predictedNumbers,
        actualWinners: actualWinnersAut,
        currentWeights: baseWeights,
        algoContributionsFlat,
        numAlgos: kAlgos,
        historyDepth: 40,
      });
      expect(autopsyRes.updatedWeights).toHaveLength(kAlgos);
      expect(autopsyRes.exactHits).toBe(4);
      expect(predictedNumbers.byteLength).toBe(5 * 4);

      const bceParams = {
        trainFeaturesFlat: new Float64Array(90 * kAlgos).fill(0.5),
        trainTargetsFlat: new Float64Array(90).map((_, idx) => (idx < 5 ? 1 : 0)),
        valFeaturesFlat: new Float64Array(0),
        valTargetsFlat: new Float64Array(0),
        initWeights: baseWeights,
        credibility: new Float64Array(kAlgos).fill(0.5),
        lockedZero: new Uint8Array(kAlgos),
        numTrain: 1,
        numVal: 0,
        kAlgos,
        epochs: 4,
        learningRate: 0.05,
        momentum: 0.5,
        l2Reg: 0.001,
      };
      const bceSync = optimizeNeuralWeightsBceHpc(bceParams);
      const bceRes = await wasmHpcWorkerPool.optimizeNeuralWeightsBceHpcAsync(bceParams);
      if (bceSync === null) {
        expect(bceRes).toBeNull();
      } else {
        expect(bceRes).not.toBeNull();
        expect(bceRes!.bestWeights).toHaveLength(kAlgos);
      }
    });

    it('offloads gapRangePatternBridge kernels and service/UI async methods seamlessly', async () => {
      const draws = buildDeterministicDraws(48, 'MONDAY SPECIAL');
      const cols = 5;
      const flat = new Int32Array(draws.length * cols);
      draws.forEach((d, idx) => {
        d.gagnants.slice(0, cols).forEach((n, c) => {
          flat[idx * cols + c] = n;
        });
      });

      const [gapAsync, wfAsync, mineAsync] = await Promise.all([
        wasmHpcWorkerPool.computeGapRangeAnalysisHpcAsync(flat, draws.length, cols),
        wasmHpcWorkerPool.computeGapRangeWalkForwardHpcAsync(flat, draws.length, cols, 20),
        wasmHpcWorkerPool.mineCyclePatternsHpcAsync(flat, draws.length, cols, 10, 0, true),
      ]);

      const gapSync = computeGapRangeAnalysisHpc(flat, draws.length, cols);
      const wfSync = computeGapRangeWalkForwardHpc(flat, draws.length, cols, 20);
      const mineSync = mineCyclePatternsHpc(flat, draws.length, cols, 10, 0, true);

      expect(gapAsync.totalAnalyzedDraws).toBe(gapSync.totalAnalyzedDraws);
      expect(wfAsync.evalCount).toBe(wfSync.evalCount);
      expect(mineAsync.totalCycles).toBe(mineSync.totalCycles);
      expect(flat.byteLength).toBe(draws.length * cols * 4);

      const [patAsync, grWfAsync, grScoresAsync, epiSync, epiAsync, klServiceAsync, mcServiceAsync] =
        await Promise.all([
          patternDiscoveryService.discoverPatternsAsync('MONDAY SPECIAL', draws, { cycleLength: 10 }),
          gapRangeSequenceService.evaluateGapRangeWalkForwardAsync('MONDAY SPECIAL', draws, 20),
          gapRangeSequenceService.getBallScoresFromGapSequencesAsync('MONDAY SPECIAL', draws),
          Promise.resolve(
            synthesizeDnaGeneSequenceAndWeights({
              drawName: 'MONDAY SPECIAL',
              history: draws,
              currentWeights: getDefaultWeights(),
            })
          ),
          synthesizeDnaGeneSequenceAndWeightsAsync({
            drawName: 'MONDAY SPECIAL',
            history: draws,
            currentWeights: getDefaultWeights(),
          }),
          computeKLDivergenceAsync(
            Array.from({ length: 90 }, () => 1 / 90),
            Array.from({ length: 90 }, () => 1 / 90)
          ),
          runMonteCarloStressTestAsync(
            getDefaultWeights(),
            () => Array.from({ length: 90 }, (_, idx) => (idx % 10) + 1),
            20,
            0.05
          ),
        ]);

      expect(patAsync.totalCycles).toBeGreaterThan(0);
      expect(grWfAsync.isOutOfSample).toBe(true);
      expect(Object.keys(grScoresAsync)).toHaveLength(90);
      expect(epiAsync.sequenceFingerprint).toBe(epiSync.sequenceFingerprint);
      expect(klServiceAsync).toBeCloseTo(0, 6);
      expect(mcServiceAsync).toHaveLength(10);
    });
  });
});


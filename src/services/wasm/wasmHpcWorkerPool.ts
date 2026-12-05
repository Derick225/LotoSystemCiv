/**
 * GESTIONNAIRE ET POOL DE WORKERS DÉDIÉS RUST / WASM HPC (60 FPS GARANTI)
 * LotoPro Platinum Elite v12.0
 * 
 * Assure la délégation hors thread principal (UI) des calculs lourds :
 * - Grille spatiale & champs de gravité newtoniens
 * - Trajectoire dynamique de barycentre (Time Travel)
 * - Matrices de corrélation de Pearson
 * - Exposants de Lyapunov, FFT spectrale, processus de Hawkes, Markov et Recuit
 * 
 * Respecte strictement AGENTS.md :
 * - 100% déterministe
 * - Zéro blocage d'interface utilisateur (60 FPS préservé)
 * - Fallback transparent et robuste si les Web Workers ne sont pas supportés
 */

import {
  computeSpatialGridHpc,
  computeBarycenterTrajectoryHpc,
  computePearsonCorrelationHpc,
  computePearsonCorrelationMatrixHpc,
  computeTopologicalLyapunovHpc,
  solveCombinatorialAnnealingHpc,
  computeCrossHawkesKernelHpc,
  computeMarkovTransitionHpc,
  computeCooccurrenceTensorHpc,
  computeRobustHurstHpc,
  computeFftPowerSpectrumHpc,
  computeTensorScoreHpc,
  computeTopologicalProximityVectorHpc,
  WasmLyapunovResult,
} from './lotoEngineBridge';
import {
  computeEpigenomeMatrixHpc,
  computeSequenceOrderMetricsHpc,
  scoreEpigenomeWalkForwardStepHpc,
  computeHedgeFixedShareStepHpc,
  type EpigenomeMatrixHpcInput,
  type EpigenomeMatrixHpcOutput,
  type SequenceOrderMetricsHpcResult,
  type EpigenomeWalkForwardStepHpcInput,
  type EpigenomeWalkForwardStepHpcOutput,
  type HedgeFixedShareStepHpcInput,
  type HedgeFixedShareStepHpcOutput,
} from './epigenomeBridge';
import {
  runMonteCarloWhatIfHpc,
  computeKlDivergenceHpc,
  runFinancialSimulationHpc,
  computeClosedLoopAutopsyHpc,
  optimizeNeuralWeightsBceHpc,
  type MonteCarloBallStatHpc,
  type FinancialSimulationHpcResult,
  type ClosedLoopAutopsyHpcResult,
  type NeuralBceOptimizationHpcResult,
} from './simulationAutopsyBridge';
import {
  computeGapRangeAnalysisHpc,
  computeGapRangeWalkForwardHpc,
  mineCyclePatternsHpc,
  type GapRangeAnalysisHpcResult,
  type GapRangeWalkForwardHpcResult,
  type PatternMiningHpcResult,
} from './gapRangePatternBridge';
import { collectTransferables } from '../workers/zeroCopy';
import { logger } from '../../utils/logger';

export interface SpatialGridHpcResult {
  gridDensity: Float64Array;
  gravityPulls: Float64Array;
  barycenterX: number;
  barycenterY: number;
  entropy: number;
  densityThreshold: number;
}

export interface BarycenterPointHpc {
  x: number;
  y: number;
  drawIndex: number;
  date?: string;
}

interface WasmHpcWorkerPayload {
  flatDraws?: Int32Array | number[];
  numDraws?: number;
  results?: { gagnants: number[]; date?: string }[];
  limit?: number;
  x?: Float64Array | number[];
  y?: Float64Array | number[];
  algoScores?: Record<string, number[] | Float64Array>;
  keys?: readonly string[];
  historyDraws?: Int32Array | number[];
  winCols?: number;
  horizonLimit?: number;
  numStates?: number;
  predDrawsFlat?: Int32Array | number[];
  targetDrawsFlat?: Int32Array | number[];
  activePredNumbers?: number[];
  signal?: number[] | Float64Array;
  winners?: number[] | Int32Array;
  featuresFlat?: Float64Array | number[];
  weights?: Float64Array | number[];
  numNumbers?: number;
  numFeatures?: number;
  // Pass-through parameters for combinatorial annealing & cross-Hawkes
  scores?: Float64Array | number[];
  cooccurrences?: Int32Array | number[];
  maxCombSize?: number;
  numIterations?: number;
  initialTemp?: number;
  alpha?: number;
  beta?: number;
  decayRate?: number;
  [key: string]: unknown;
}

class WasmHpcWorkerPool {
  private worker: Worker | null = null;
  private isReady: boolean = false;
  private pendingCallbacks: Map<
    string,
    {
      resolve: (val: unknown) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  > = new Map();
  private taskCounter: number = 0;
  private totalTasksExecuted: number = 0;
  private fallbackCount: number = 0;

  constructor() {
    this.initWorker();
  }

  private initWorker(): void {
    if (typeof Worker === 'undefined') {
      this.isReady = false;
      return;
    }

    try {
      if (this.worker) {
        try {
          this.worker.terminate();
        } catch {
          // ignore
        }
      }

      // Initialisation du Worker dédié via Vite URL worker
      this.worker = new Worker(
        new URL('../workers/wasmHpc.worker.ts?worker', import.meta.url),
        { type: 'module' }
      );

      this.worker.onmessage = (e: MessageEvent<{ taskId?: string; success?: boolean; result?: unknown; error?: string }>) => {
        const { taskId, success, result, error } = e.data || {};
        if (!taskId) return;
        const pending = this.pendingCallbacks.get(taskId);
        if (pending) {
          clearTimeout(pending.timer);
          this.pendingCallbacks.delete(taskId);
          this.totalTasksExecuted++;
          if (success) {
            pending.resolve(result);
          } else {
            pending.reject(new Error(error || 'Erreur inconnue dans le WasmHpcWorker'));
          }
        }
      };

      this.worker.onerror = (err) => {
        logger.warn(
          { error: err?.message ?? String(err) },
          '[WasmHpcWorkerPool] Erreur sur le worker dédié, repli sur le pont direct',
        );
        this.isReady = false;
        // Purge et rejet des tâches en attente
        for (const [, pending] of Array.from(this.pendingCallbacks.entries())) {
          clearTimeout(pending.timer);
          pending.reject(new Error("Le Web Worker WASM HPC s'est arrêté inopinément."));
        }
        this.pendingCallbacks.clear();
      };

      this.isReady = true;
    } catch (err) {
      logger.warn(
        { error: err instanceof Error ? err.message : String(err) },
        "[WasmHpcWorkerPool] Impossible d'instancier le Web Worker (mode dégradé actif)",
      );
      this.isReady = false;
      this.worker = null;
    }
  }

  /**
   * Vérifie si le Web Worker en arrière-plan est opérationnel.
   */
  public isWorkerOperational(): boolean {
    return this.isReady && this.worker !== null;
  }

  /**
   * Récupère les métriques d'exécution du pool.
   */
  public getMetrics(): {
    workerActive: boolean;
    totalTasksExecuted: number;
    fallbackCount: number;
    pendingTasks: number;
  } {
    return {
      workerActive: this.isWorkerOperational(),
      totalTasksExecuted: this.totalTasksExecuted,
      fallbackCount: this.fallbackCount,
      pendingTasks: this.pendingCallbacks.size,
    };
  }

  /**
   * Exécute une tâche arbitraire sur le worker avec basculement automatique sans crash
   * et transfert de mémoire zéro-copie.
   */
  public async executeTask<T>(
    task: string,
    payload: WasmHpcWorkerPayload = {},
    transferables: Transferable[] = []
  ): Promise<T> {
    if (!this.isWorkerOperational()) {
      return this.executeSyncFallback<T>(task, payload);
    }

    return new Promise<T>((resolve, reject) => {
      this.taskCounter++;
      const taskId = `hpc_${task}_${Date.now()}_${this.taskCounter}`;

      // Timeout de garde-fou (8 secondes)
      const timer = setTimeout(() => {
        if (this.pendingCallbacks.has(taskId)) {
          this.pendingCallbacks.delete(taskId);
          this.fallbackCount++;
          // En cas de timeout du worker, tenter le fallback synchrone
          try {
            const fallbackResult = this.executeSyncFallback<T>(task, payload);
            resolve(fallbackResult);
          } catch {
            reject(new Error(`Timeout du Worker WASM pour la tâche ${task}`));
          }
        }
      }, 8000);

      this.pendingCallbacks.set(taskId, {
        resolve: (val: unknown) => resolve(val as T),
        reject,
        timer,
      });

      // Extraire automatiquement les TypedArray buffers s'ils n'ont pas été spécifiés
      if (transferables.length === 0 && payload && typeof payload === 'object') {
        collectTransferables(payload, transferables);
      }

      try {
        this.worker!.postMessage(
          {
            taskId,
            task,
            payload,
          },
          transferables
        );
      } catch {
        // En cas d'échec de clonage Transferable, retenter sans transferables ou exécuter en fallback
        try {
          this.worker!.postMessage({ taskId, task, payload });
        } catch {
          clearTimeout(timer);
          this.pendingCallbacks.delete(taskId);
          this.fallbackCount++;
          resolve(this.executeSyncFallback<T>(task, payload));
        }
      }
    });
  }

  /**
   * Fallback synchrone déterministe via lotoEngineBridge en cas d'absence de Worker.
   */
  private executeSyncFallback<T>(task: string, p: WasmHpcWorkerPayload): Promise<T> | T {
    this.fallbackCount++;
    const runTask = (): unknown => {
      switch (task) {
        case 'PING':
          return { status: 'PONG_FALLBACK', timestamp: Date.now() };

        case 'SPATIAL_GRID_HPC': {
          const flatDraws = p.flatDraws instanceof Int32Array
            ? p.flatDraws
            : new Int32Array(p.flatDraws || []);
          const numDraws = p.numDraws || Math.floor(flatDraws.length / 5);
          const spatial = computeSpatialGridHpc(flatDraws, numDraws);
          return {
            gridDensity: spatial.gridDensity,
            gravityPulls: spatial.gravityPulls,
            barycenterX: spatial.barycenterX,
            barycenterY: spatial.barycenterY,
            entropy: spatial.entropy,
            densityThreshold: spatial.densityThreshold,
          };
        }

        case 'BARYCENTER_TRAJECTORY_HPC':
          return computeBarycenterTrajectoryHpc(p.results || [], p.limit || 20);

        case 'PEARSON_CORRELATION_HPC': {
          const x = p.x instanceof Float64Array ? p.x : new Float64Array(p.x || []);
          const y = p.y instanceof Float64Array ? p.y : new Float64Array(p.y || []);
          return computePearsonCorrelationHpc(x, y);
        }

        case 'PEARSON_MATRIX_HPC':
          return computePearsonCorrelationMatrixHpc(p.algoScores || {}, p.keys || []);

        case 'TOPOLOGICAL_LYAPUNOV_HPC':
          return computeTopologicalLyapunovHpc(
            p.historyDraws || [],
            p.numDraws || 0,
            p.winCols || 5,
            p.horizonLimit || 30
          );

        case 'COMBINATORIAL_ANNEALING_HPC':
          return solveCombinatorialAnnealingHpc(p as Parameters<typeof solveCombinatorialAnnealingHpc>[0]);

        case 'CROSS_HAWKES_HPC':
          return computeCrossHawkesKernelHpc(p as Parameters<typeof computeCrossHawkesKernelHpc>[0]);

        case 'MARKOV_TRANSITIONS_HPC':
          return computeMarkovTransitionHpc(
            p.historyDraws instanceof Int32Array ? p.historyDraws : new Int32Array(p.historyDraws || []),
            p.numDraws || 0,
            p.winCols || 5,
            p.numStates || 90
          );

        case 'COOCCURRENCE_TENSOR_HPC':
          return computeCooccurrenceTensorHpc(
            p.predDrawsFlat instanceof Int32Array ? p.predDrawsFlat : new Int32Array(p.predDrawsFlat || []),
            p.targetDrawsFlat instanceof Int32Array ? p.targetDrawsFlat : new Int32Array(p.targetDrawsFlat || []),
            p.numDraws || 0,
            p.winCols || 5,
            p.activePredNumbers || []
          );

        case 'HURST_HPC':
          return computeRobustHurstHpc(p.signal || []);

        case 'SPECTRAL_FFT_HPC':
          return computeFftPowerSpectrumHpc(p.signal || []);

        case 'TOPOLOGICAL_PROXIMITY_HPC': {
          const winners = p.winners instanceof Int32Array ? p.winners : (p.winners || []);
          return computeTopologicalProximityVectorHpc(winners);
        }

        case 'TENSOR_SCORE_HPC': {
          const feat = p.featuresFlat instanceof Float64Array ? p.featuresFlat : new Float64Array(p.featuresFlat || []);
          const w = p.weights instanceof Float64Array ? p.weights : new Float64Array(p.weights || []);
          return computeTensorScoreHpc(feat, w, p.numNumbers || 90, p.numFeatures || 1);
        }

        case 'EPIGENOME_MATRIX_HPC':
          return computeEpigenomeMatrixHpc(p as unknown as EpigenomeMatrixHpcInput);

        case 'SEQUENCE_ORDER_METRICS_HPC':
          return computeSequenceOrderMetricsHpc(
            (p.seqA as Uint32Array | number[]) || [],
            (p.seqB as Uint32Array | number[]) || []
          );

        case 'EPIGENOME_WALK_FORWARD_STEP_HPC':
          return scoreEpigenomeWalkForwardStepHpc(p as unknown as EpigenomeWalkForwardStepHpcInput);

        case 'HEDGE_FIXED_SHARE_STEP_HPC':
          return computeHedgeFixedShareStepHpc(p as unknown as HedgeFixedShareStepHpcInput);

        case 'MONTE_CARLO_WHATIF_HPC':
          return runMonteCarloWhatIfHpc(p as unknown as Parameters<typeof runMonteCarloWhatIfHpc>[0]);

        case 'KL_DIVERGENCE_HPC':
          return computeKlDivergenceHpc(
            (p.pBase as Float64Array | number[]) || [],
            (p.pSim as Float64Array | number[]) || []
          );

        case 'FINANCIAL_SIMULATION_HPC':
          return runFinancialSimulationHpc(p as unknown as Parameters<typeof runFinancialSimulationHpc>[0]);

        case 'CLOSED_LOOP_AUTOPSY_HPC':
          return computeClosedLoopAutopsyHpc(p as unknown as Parameters<typeof computeClosedLoopAutopsyHpc>[0]);

        case 'NEURAL_BCE_OPT_HPC':
          return optimizeNeuralWeightsBceHpc(p as unknown as Parameters<typeof optimizeNeuralWeightsBceHpc>[0]);

        case 'GAP_RANGE_ANALYSIS_HPC': {
          const flat = p.chronoDrawsFlat instanceof Int32Array
            ? p.chronoDrawsFlat
            : new Int32Array((p.chronoDrawsFlat as number[]) || []);
          return computeGapRangeAnalysisHpc(flat, p.numDraws || 0, p.winCols || 5);
        }

        case 'GAP_RANGE_WALK_FORWARD_HPC': {
          const flat = p.chronoDrawsFlat instanceof Int32Array
            ? p.chronoDrawsFlat
            : new Int32Array((p.chronoDrawsFlat as number[]) || []);
          return computeGapRangeWalkForwardHpc(
            flat,
            p.numDraws || 0,
            p.winCols || 5,
            (p.windowSize as number) || 30
          );
        }

        case 'MINE_CYCLE_PATTERNS_HPC': {
          const flat = p.chronoDrawsFlat instanceof Int32Array
            ? p.chronoDrawsFlat
            : new Int32Array((p.chronoDrawsFlat as number[]) || []);
          return mineCyclePatternsHpc(
            flat,
            p.numDraws || 0,
            p.winCols || 5,
            (p.cycleLengthRaw as number) || 10,
            (p.minSupportOverride as number) ?? 0,
            p.includeTransitions !== false
          );
        }

        default:
          throw new Error(`Fallback inconnu pour la tâche: ${task}`);
      }
    };
    return runTask() as T;
  }

  // --- API SPÉCIALISÉES HAUTE PERFORMANCE (HPC) ---

  /**
   * 1. Calcul asynchrone hors thread principal de la grille spatiale 5/90 et des puits newtoniens
   */
  public async computeSpatialGridAsync(
    flatDraws: Int32Array | number[],
    numDraws: number
  ): Promise<SpatialGridHpcResult> {
    const inputArr = flatDraws instanceof Int32Array ? flatDraws : new Int32Array(flatDraws);
    return this.executeTask<SpatialGridHpcResult>('SPATIAL_GRID_HPC', {
      flatDraws: inputArr,
      numDraws,
    });
  }

  /**
   * 2. Calcul asynchrone de la trajectoire barycentrique (Time Travel Replay)
   */
  public async computeBarycenterTrajectoryAsync(
    results: { gagnants: number[]; date?: string }[],
    limit: number = 20
  ): Promise<BarycenterPointHpc[]> {
    return this.executeTask<BarycenterPointHpc[]>('BARYCENTER_TRAJECTORY_HPC', {
      results,
      limit,
    });
  }

  /**
   * 3. Calcul asynchrone de la corrélation de Pearson
   */
  public async computePearsonCorrelationAsync(
    x: Float64Array | number[],
    y: Float64Array | number[]
  ): Promise<number | null> {
    return this.executeTask<number | null>('PEARSON_CORRELATION_HPC', { x, y });
  }

  /**
   * 4. Calcul asynchrone de la matrice de corrélation de Pearson complète
   */
  public async computePearsonMatrixAsync(
    algoScores: Record<string, number[] | Float64Array>,
    keys: readonly string[]
  ): Promise<{ matrix: Record<string, Record<string, number | null>>; average: number }> {
    return this.executeTask<{ matrix: Record<string, Record<string, number | null>>; average: number }>(
      'PEARSON_MATRIX_HPC',
      { algoScores, keys }
    );
  }

  /**
   * 5. Calcul asynchrone de Lyapunov (Chaos & Stabilité topologique)
   */
  public async computeLyapunovAsync(
    historyDraws: Int32Array | number[],
    numDraws: number,
    winCols: number = 5,
    horizonLimit: number = 30
  ): Promise<WasmLyapunovResult> {
    return this.executeTask<WasmLyapunovResult>('TOPOLOGICAL_LYAPUNOV_HPC', {
      historyDraws,
      numDraws,
      winCols,
      horizonLimit,
    });
  }

  /**
   * 6. Calcul asynchrone de la proximité topologique vectorisée 1-90
   */
  public async computeTopologicalProximityAsync(
    winners: number[] | Int32Array
  ): Promise<Float64Array> {
    const arr = winners instanceof Int32Array ? winners : new Int32Array(winners);
    return this.executeTask<Float64Array>('TOPOLOGICAL_PROXIMITY_HPC', { winners: arr });
  }

  /**
   * 7. Scoring tensoriel matriciel vectorisé en Rust/WASM (90 x F * F x 1)
   */
  public async computeTensorScoreAsync(
    featuresFlat: Float64Array | number[],
    weights: Float64Array | number[],
    numNumbers: number = 90,
    numFeatures: number
  ): Promise<Float64Array> {
    const feat = featuresFlat instanceof Float64Array ? featuresFlat : new Float64Array(featuresFlat);
    const w = weights instanceof Float64Array ? weights : new Float64Array(weights);
    return this.executeTask<Float64Array>('TENSOR_SCORE_HPC', {
      featuresFlat: feat,
      weights: w,
      numNumbers,
      numFeatures,
    });
  }

  // --- 8–11. PONT ÉPIGÉNOME & ORDRE SÉQUENTIEL ADN (HORS THREAD UI) ---

  public async computeEpigenomeMatrixHpcAsync(
    input: EpigenomeMatrixHpcInput
  ): Promise<EpigenomeMatrixHpcOutput> {
    return this.executeTask<EpigenomeMatrixHpcOutput>('EPIGENOME_MATRIX_HPC', {
      rawEpistasisFlat: input.rawEpistasisFlat.slice(),
      epistasisSamplesFlat: input.epistasisSamplesFlat.slice(),
      lineageWeightsFlat: input.lineageWeightsFlat.slice(),
      numLineage: input.numLineage,
      initialWeights: input.initialWeights.slice(),
      armIds: input.armIds.slice(),
      proofFlags: input.proofFlags ? input.proofFlags.slice() : undefined,
      proofCredibilities: input.proofCredibilities ? input.proofCredibilities.slice() : undefined,
      proofScores: input.proofScores.slice(),
      baseAnalysisSignals: input.baseAnalysisSignals.slice(),
      forcedZeroFlags: input.forcedZeroFlags.slice(),
      numGenes: input.numGenes,
      hurst: input.hurst,
      entropyNorm: input.entropyNorm,
      totalEvidenceUnits: input.totalEvidenceUnits,
    });
  }

  public async computeSequenceOrderMetricsHpcAsync(
    seqA: Uint32Array | number[],
    seqB: Uint32Array | number[]
  ): Promise<SequenceOrderMetricsHpcResult> {
    return this.executeTask<SequenceOrderMetricsHpcResult>('SEQUENCE_ORDER_METRICS_HPC', {
      seqA: Uint32Array.from(seqA),
      seqB: Uint32Array.from(seqB),
    });
  }

  public async scoreEpigenomeWalkForwardStepHpcAsync(
    input: EpigenomeWalkForwardStepHpcInput
  ): Promise<EpigenomeWalkForwardStepHpcOutput> {
    return this.executeTask<EpigenomeWalkForwardStepHpcOutput>('EPIGENOME_WALK_FORWARD_STEP_HPC', {
      pluginScoresFlat: input.pluginScoresFlat.slice(),
      epiWeights: input.epiWeights.slice(),
      baseWeights: input.baseWeights.slice(),
      numGenes: input.numGenes,
      actualWinners: input.actualWinners.slice(),
      tauEpi: input.tauEpi,
      tauBase: input.tauBase,
    });
  }

  public async computeHedgeFixedShareStepHpcAsync(
    input: HedgeFixedShareStepHpcInput
  ): Promise<HedgeFixedShareStepHpcOutput> {
    return this.executeTask<HedgeFixedShareStepHpcOutput>('HEDGE_FIXED_SHARE_STEP_HPC', {
      currentWeights: input.currentWeights.slice(),
      channelLosses: input.channelLosses.slice(),
      priorWeights: input.priorWeights.slice(),
      forcedZeroFlags: input.forcedZeroFlags.slice(),
      horizonT: input.horizonT,
    });
  }

  // --- 12–16. PONT SIMULATION WHAT-IF, FINANCE & AUTOPSIE (HORS THREAD UI) ---

  public async runMonteCarloWhatIfHpcAsync(params: {
    baseMatrix: Float64Array | number[];
    kAlgos: number;
    baseWeights: Float64Array | number[];
    iterations?: number;
    noiseStdDev?: number;
    seed?: number | bigint;
  }): Promise<MonteCarloBallStatHpc[]> {
    return this.executeTask<MonteCarloBallStatHpc[]>('MONTE_CARLO_WHATIF_HPC', {
      baseMatrix: new Float64Array(params.baseMatrix),
      kAlgos: params.kAlgos,
      baseWeights: new Float64Array(params.baseWeights),
      iterations: params.iterations,
      noiseStdDev: params.noiseStdDev,
      seed: params.seed,
    });
  }

  public async computeKlDivergenceHpcAsync(
    pBase: Float64Array | number[],
    pSim: Float64Array | number[]
  ): Promise<number> {
    return this.executeTask<number>('KL_DIVERGENCE_HPC', {
      pBase: new Float64Array(pBase),
      pSim: new Float64Array(pSim),
    });
  }

  public async runFinancialSimulationHpcAsync(params: {
    hitsHistory: Int32Array | number[];
    confidences: Float64Array | number[];
    multipliers: Float64Array | number[];
    strategyCode: number;
    initialBankroll: number;
    unitBet: number;
  }): Promise<FinancialSimulationHpcResult> {
    return this.executeTask<FinancialSimulationHpcResult>('FINANCIAL_SIMULATION_HPC', {
      hitsHistory: new Int32Array(params.hitsHistory),
      confidences: new Float64Array(params.confidences),
      multipliers: new Float64Array(params.multipliers),
      strategyCode: params.strategyCode,
      initialBankroll: params.initialBankroll,
      unitBet: params.unitBet,
    });
  }

  public async computeClosedLoopAutopsyHpcAsync(params: {
    predictedNumbers: Int32Array | number[];
    actualWinners: Int32Array | number[];
    currentWeights: Float64Array | number[];
    algoContributionsFlat: Float64Array | number[];
    numAlgos: number;
    historyDepth: number;
  }): Promise<ClosedLoopAutopsyHpcResult> {
    return this.executeTask<ClosedLoopAutopsyHpcResult>('CLOSED_LOOP_AUTOPSY_HPC', {
      predictedNumbers: new Int32Array(params.predictedNumbers),
      actualWinners: new Int32Array(params.actualWinners),
      currentWeights: new Float64Array(params.currentWeights),
      algoContributionsFlat: new Float64Array(params.algoContributionsFlat),
      numAlgos: params.numAlgos,
      historyDepth: params.historyDepth,
    });
  }

  public async optimizeNeuralWeightsBceHpcAsync(params: {
    trainFeaturesFlat: Float64Array;
    trainTargetsFlat: Float64Array;
    valFeaturesFlat: Float64Array;
    valTargetsFlat: Float64Array;
    initWeights: Float64Array;
    credibility: Float64Array;
    lockedZero: Uint8Array;
    numTrain: number;
    numVal: number;
    kAlgos: number;
    epochs: number;
    learningRate: number;
    momentum: number;
    l2Reg: number;
  }): Promise<NeuralBceOptimizationHpcResult | null> {
    return this.executeTask<NeuralBceOptimizationHpcResult | null>('NEURAL_BCE_OPT_HPC', {
      trainFeaturesFlat: params.trainFeaturesFlat.slice(),
      trainTargetsFlat: params.trainTargetsFlat.slice(),
      valFeaturesFlat: params.valFeaturesFlat.slice(),
      valTargetsFlat: params.valTargetsFlat.slice(),
      initWeights: params.initWeights.slice(),
      credibility: params.credibility.slice(),
      lockedZero: params.lockedZero.slice(),
      numTrain: params.numTrain,
      numVal: params.numVal,
      kAlgos: params.kAlgos,
      epochs: params.epochs,
      learningRate: params.learningRate,
      momentum: params.momentum,
      l2Reg: params.l2Reg,
    });
  }

  // --- 17–19. PONT SÉQUENCES D'ÉCARTS & EXTRACTION COMBINATOIRE (HORS THREAD UI) ---

  public async computeGapRangeAnalysisHpcAsync(
    chronoDrawsFlat: Int32Array | number[],
    numDraws: number,
    winCols: number = 5
  ): Promise<GapRangeAnalysisHpcResult> {
    return this.executeTask<GapRangeAnalysisHpcResult>('GAP_RANGE_ANALYSIS_HPC', {
      chronoDrawsFlat: new Int32Array(chronoDrawsFlat),
      numDraws,
      winCols,
    });
  }

  public async computeGapRangeWalkForwardHpcAsync(
    chronoDrawsFlat: Int32Array | number[],
    numDraws: number,
    winCols: number = 5,
    windowSize: number = 30
  ): Promise<GapRangeWalkForwardHpcResult> {
    return this.executeTask<GapRangeWalkForwardHpcResult>('GAP_RANGE_WALK_FORWARD_HPC', {
      chronoDrawsFlat: new Int32Array(chronoDrawsFlat),
      numDraws,
      winCols,
      windowSize,
    });
  }

  public async mineCyclePatternsHpcAsync(
    chronoDrawsFlat: Int32Array | number[],
    numDraws: number,
    winCols: number,
    cycleLengthRaw: number,
    minSupportOverride: number = 0,
    includeTransitions: boolean = true
  ): Promise<PatternMiningHpcResult> {
    return this.executeTask<PatternMiningHpcResult>('MINE_CYCLE_PATTERNS_HPC', {
      chronoDrawsFlat: new Int32Array(chronoDrawsFlat),
      numDraws,
      winCols,
      cycleLengthRaw,
      minSupportOverride,
      includeTransitions,
    });
  }
}

export const wasmHpcWorkerPool = new WasmHpcWorkerPool();

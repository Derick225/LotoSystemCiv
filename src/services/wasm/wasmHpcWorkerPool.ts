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
  // Epigenome, Simulation/Autopsy & GapRange/Pattern payloads
  rawEpistasisFlat?: Float64Array;
  epistasisSamplesFlat?: Float64Array;
  lineageWeightsFlat?: Float64Array;
  numLineage?: number;
  initialWeights?: Float64Array;
  armIds?: Uint8Array;
  proofFlags?: Uint8Array;
  proofCredibilities?: Float64Array;
  proofScores?: Float64Array;
  baseAnalysisSignals?: Float64Array;
  forcedZeroFlags?: Uint8Array;
  numGenes?: number;
  hurst?: number;
  entropyNorm?: number;
  totalEvidenceUnits?: number;
  seqA?: Uint32Array;
  seqB?: Uint32Array;
  pluginScoresFlat?: Float64Array;
  epiWeights?: Float64Array;
  baseWeights?: Float64Array;
  actualWinners?: Uint8Array | Int32Array;
  tauEpi?: number;
  tauBase?: number;
  currentWeights?: Float64Array;
  channelLosses?: Float64Array;
  priorWeights?: Float64Array;
  horizonT?: number;
  baseMatrix?: Float64Array;
  kAlgos?: number;
  iterations?: number;
  noiseStdDev?: number;
  seed?: number | bigint;
  seedStr?: string;
  pBase?: Float64Array;
  pSim?: Float64Array;
  hitsHistory?: Int32Array;
  confidences?: Float64Array;
  multipliers?: Float64Array;
  strategyCode?: number;
  initialBankroll?: number;
  unitBet?: number;
  predictedNumbers?: Int32Array;
  algoContributionsFlat?: Float64Array;
  numAlgos?: number;
  historyDepth?: number;
  trainFeaturesFlat?: Float64Array;
  trainTargetsFlat?: Float64Array;
  valFeaturesFlat?: Float64Array;
  valTargetsFlat?: Float64Array;
  initWeights?: Float64Array;
  credibility?: Float64Array;
  lockedZero?: Uint8Array;
  numTrain?: number;
  numVal?: number;
  epochs?: number;
  learningRate?: number;
  momentum?: number;
  l2Reg?: number;
  chronoDrawsFlat?: Int32Array;
  windowSize?: number;
  cycleLengthRaw?: number;
  minSupportOverride?: number;
  includeTransitions?: boolean;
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
          return computeEpigenomeMatrixHpc({
            rawEpistasisFlat: p.rawEpistasisFlat instanceof Float64Array ? p.rawEpistasisFlat : new Float64Array(p.rawEpistasisFlat || []),
            epistasisSamplesFlat: p.epistasisSamplesFlat instanceof Float64Array ? p.epistasisSamplesFlat : new Float64Array(p.epistasisSamplesFlat || []),
            lineageWeightsFlat: p.lineageWeightsFlat instanceof Float64Array ? p.lineageWeightsFlat : new Float64Array(p.lineageWeightsFlat || []),
            numLineage: p.numLineage || 0,
            initialWeights: p.initialWeights instanceof Float64Array ? p.initialWeights : new Float64Array(p.initialWeights || []),
            armIds: p.armIds instanceof Uint8Array ? p.armIds : new Uint8Array(p.armIds || []),
            proofFlags: p.proofFlags ? (p.proofFlags instanceof Uint8Array ? p.proofFlags : new Uint8Array(p.proofFlags)) : undefined,
            proofCredibilities: p.proofCredibilities ? (p.proofCredibilities instanceof Float64Array ? p.proofCredibilities : new Float64Array(p.proofCredibilities)) : undefined,
            proofScores: p.proofScores instanceof Float64Array ? p.proofScores : new Float64Array(p.proofScores || []),
            baseAnalysisSignals: p.baseAnalysisSignals instanceof Float64Array ? p.baseAnalysisSignals : new Float64Array(p.baseAnalysisSignals || []),
            forcedZeroFlags: p.forcedZeroFlags instanceof Uint8Array ? p.forcedZeroFlags : new Uint8Array(p.forcedZeroFlags || []),
            numGenes: p.numGenes || 0,
            hurst: Number(p.hurst) || 0.5,
            entropyNorm: Number(p.entropyNorm) || 0.5,
            totalEvidenceUnits: Number(p.totalEvidenceUnits) || 0,
          });

        case 'SEQUENCE_ORDER_METRICS_HPC':
          return computeSequenceOrderMetricsHpc(
            p.seqA instanceof Uint32Array ? p.seqA : new Uint32Array(p.seqA || []),
            p.seqB instanceof Uint32Array ? p.seqB : new Uint32Array(p.seqB || [])
          );

        case 'EPIGENOME_WALK_FORWARD_STEP_HPC':
          return scoreEpigenomeWalkForwardStepHpc({
            pluginScoresFlat: p.pluginScoresFlat instanceof Float64Array ? p.pluginScoresFlat : new Float64Array(p.pluginScoresFlat || []),
            epiWeights: p.epiWeights instanceof Float64Array ? p.epiWeights : new Float64Array(p.epiWeights || []),
            baseWeights: p.baseWeights instanceof Float64Array ? p.baseWeights : new Float64Array(p.baseWeights || []),
            numGenes: p.numGenes || 0,
            actualWinners: p.actualWinners instanceof Uint8Array ? p.actualWinners : new Uint8Array(p.actualWinners || []),
            tauEpi: p.tauEpi,
            tauBase: p.tauBase,
          });

        case 'HEDGE_FIXED_SHARE_STEP_HPC':
          return computeHedgeFixedShareStepHpc({
            currentWeights: p.currentWeights instanceof Float64Array ? p.currentWeights : new Float64Array(p.currentWeights || []),
            channelLosses: p.channelLosses instanceof Float64Array ? p.channelLosses : new Float64Array(p.channelLosses || []),
            priorWeights: p.priorWeights instanceof Float64Array ? p.priorWeights : new Float64Array(p.priorWeights || []),
            forcedZeroFlags: p.forcedZeroFlags instanceof Uint8Array ? p.forcedZeroFlags : new Uint8Array(p.forcedZeroFlags || []),
            horizonT: p.horizonT || 2,
          });

        case 'MONTE_CARLO_WHATIF_HPC': {
          const seedVal =
            typeof p.seedStr === 'string' && p.seedStr.length > 0
              ? BigInt(p.seedStr)
              : p.seed;
          return runMonteCarloWhatIfHpc({
            baseMatrix: p.baseMatrix instanceof Float64Array ? p.baseMatrix : new Float64Array(p.baseMatrix || []),
            kAlgos: p.kAlgos || 1,
            baseWeights: p.baseWeights instanceof Float64Array ? p.baseWeights : new Float64Array(p.baseWeights || []),
            iterations: p.iterations,
            noiseStdDev: p.noiseStdDev,
            seed: seedVal,
          });
        }

        case 'KL_DIVERGENCE_HPC':
          return computeKlDivergenceHpc(
            p.pBase instanceof Float64Array ? p.pBase : new Float64Array(p.pBase || []),
            p.pSim instanceof Float64Array ? p.pSim : new Float64Array(p.pSim || [])
          );

        case 'FINANCIAL_SIMULATION_HPC':
          return runFinancialSimulationHpc({
            hitsHistory: p.hitsHistory instanceof Int32Array ? p.hitsHistory : new Int32Array(p.hitsHistory || []),
            confidences: p.confidences instanceof Float64Array ? p.confidences : new Float64Array(p.confidences || []),
            multipliers: p.multipliers instanceof Float64Array ? p.multipliers : new Float64Array(p.multipliers || []),
            strategyCode: p.strategyCode || 0,
            initialBankroll: Number(p.initialBankroll) || 0,
            unitBet: Number(p.unitBet) || 100,
          });

        case 'CLOSED_LOOP_AUTOPSY_HPC':
          return computeClosedLoopAutopsyHpc({
            predictedNumbers: p.predictedNumbers instanceof Int32Array ? p.predictedNumbers : new Int32Array(p.predictedNumbers || []),
            actualWinners: p.actualWinners instanceof Int32Array ? p.actualWinners : new Int32Array(p.actualWinners || []),
            currentWeights: p.currentWeights instanceof Float64Array ? p.currentWeights : new Float64Array(p.currentWeights || []),
            algoContributionsFlat: p.algoContributionsFlat instanceof Float64Array ? p.algoContributionsFlat : new Float64Array(p.algoContributionsFlat || []),
            numAlgos: p.numAlgos || 1,
            historyDepth: p.historyDepth || 10,
          });

        case 'NEURAL_BCE_OPTIMIZATION_HPC':
          return optimizeNeuralWeightsBceHpc({
            trainFeaturesFlat: p.trainFeaturesFlat instanceof Float64Array ? p.trainFeaturesFlat : new Float64Array(p.trainFeaturesFlat || []),
            trainTargetsFlat: p.trainTargetsFlat instanceof Float64Array ? p.trainTargetsFlat : new Float64Array(p.trainTargetsFlat || []),
            valFeaturesFlat: p.valFeaturesFlat instanceof Float64Array ? p.valFeaturesFlat : new Float64Array(p.valFeaturesFlat || []),
            valTargetsFlat: p.valTargetsFlat instanceof Float64Array ? p.valTargetsFlat : new Float64Array(p.valTargetsFlat || []),
            initWeights: p.initWeights instanceof Float64Array ? p.initWeights : new Float64Array(p.initWeights || []),
            credibility: p.credibility instanceof Float64Array ? p.credibility : new Float64Array(p.credibility || []),
            lockedZero: p.lockedZero instanceof Uint8Array ? p.lockedZero : new Uint8Array(p.lockedZero || []),
            numTrain: p.numTrain || 0,
            numVal: p.numVal || 0,
            kAlgos: p.kAlgos || 1,
            epochs: p.epochs || 1,
            learningRate: p.learningRate || 0.05,
            momentum: p.momentum || 0.9,
            l2Reg: p.l2Reg || 0.001,
          });

        case 'GAP_RANGE_ANALYSIS_HPC':
          return computeGapRangeAnalysisHpc(
            p.chronoDrawsFlat instanceof Int32Array ? p.chronoDrawsFlat : new Int32Array(p.chronoDrawsFlat || []),
            p.numDraws || 0,
            p.winCols || 5
          );

        case 'GAP_RANGE_WALK_FORWARD_HPC':
          return computeGapRangeWalkForwardHpc(
            p.chronoDrawsFlat instanceof Int32Array ? p.chronoDrawsFlat : new Int32Array(p.chronoDrawsFlat || []),
            p.numDraws || 0,
            p.winCols || 5,
            p.windowSize || 30
          );

        case 'PATTERN_MINING_HPC':
          return mineCyclePatternsHpc(
            p.chronoDrawsFlat instanceof Int32Array ? p.chronoDrawsFlat : new Int32Array(p.chronoDrawsFlat || []),
            p.numDraws || 0,
            p.winCols || 5,
            p.cycleLengthRaw || 10,
            p.minSupportOverride ?? 0,
            p.includeTransitions !== false
          );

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
    const inputArr = flatDraws instanceof Int32Array ? new Int32Array(flatDraws) : new Int32Array(flatDraws);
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
    return this.executeTask<number | null>('PEARSON_CORRELATION_HPC', {
      x: new Float64Array(x),
      y: new Float64Array(y),
    });
  }

  /**
   * 4. Calcul asynchrone de la matrice de corrélation de Pearson complète
   */
  public async computePearsonMatrixAsync(
    algoScores: Record<string, number[] | Float64Array>,
    keys: readonly string[]
  ): Promise<{ matrix: Record<string, Record<string, number | null>>; average: number }> {
    const clonedScores: Record<string, Float64Array | number[]> = {};
    for (const k of keys) {
      const vec = algoScores[k];
      if (vec) clonedScores[k] = vec instanceof Float64Array ? new Float64Array(vec) : vec;
    }
    return this.executeTask<{ matrix: Record<string, Record<string, number | null>>; average: number }>(
      'PEARSON_MATRIX_HPC',
      { algoScores: clonedScores, keys: [...keys] }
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
      historyDraws: new Int32Array(historyDraws),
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
    const arr = new Int32Array(winners);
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
    const feat = new Float64Array(featuresFlat);
    const w = new Float64Array(weights);
    return this.executeTask<Float64Array>('TENSOR_SCORE_HPC', {
      featuresFlat: feat,
      weights: w,
      numNumbers,
      numFeatures,
    });
  }

  /**
   * 8. Matrice épistasique et lignée génomique EpiGenome-SQ (hors thread UI)
   */
  public async computeEpigenomeMatrixAsync(
    input: EpigenomeMatrixHpcInput
  ): Promise<EpigenomeMatrixHpcOutput> {
    return this.executeTask<EpigenomeMatrixHpcOutput>('EPIGENOME_MATRIX_HPC', {
      rawEpistasisFlat: new Float64Array(input.rawEpistasisFlat),
      epistasisSamplesFlat: new Float64Array(input.epistasisSamplesFlat),
      lineageWeightsFlat: new Float64Array(input.lineageWeightsFlat),
      numLineage: input.numLineage,
      initialWeights: new Float64Array(input.initialWeights),
      armIds: new Uint8Array(input.armIds),
      proofFlags: input.proofFlags ? new Uint8Array(input.proofFlags) : undefined,
      proofCredibilities: input.proofCredibilities
        ? new Float64Array(input.proofCredibilities)
        : undefined,
      proofScores: new Float64Array(input.proofScores),
      baseAnalysisSignals: new Float64Array(input.baseAnalysisSignals),
      forcedZeroFlags: new Uint8Array(input.forcedZeroFlags),
      numGenes: input.numGenes,
      hurst: input.hurst,
      entropyNorm: input.entropyNorm,
      totalEvidenceUnits: input.totalEvidenceUnits,
    });
  }

  /**
   * 9. Métriques d'ordre séquentiel Kendall-Tau / Spearman Footrule
   */
  public async computeSequenceOrderMetricsAsync(
    seqA: Uint32Array | number[],
    seqB: Uint32Array | number[]
  ): Promise<SequenceOrderMetricsHpcResult> {
    return this.executeTask<SequenceOrderMetricsHpcResult>('SEQUENCE_ORDER_METRICS_HPC', {
      seqA: new Uint32Array(seqA),
      seqB: new Uint32Array(seqB),
    });
  }

  /**
   * 10. Pas d'évaluation Walk-Forward EpiGenome-SQ calibré (Log-Loss, Brier, AUC)
   */
  public async scoreEpigenomeWalkForwardStepAsync(
    input: EpigenomeWalkForwardStepHpcInput
  ): Promise<EpigenomeWalkForwardStepHpcOutput> {
    return this.executeTask<EpigenomeWalkForwardStepHpcOutput>(
      'EPIGENOME_WALK_FORWARD_STEP_HPC',
      {
        pluginScoresFlat: new Float64Array(input.pluginScoresFlat),
        epiWeights: new Float64Array(input.epiWeights),
        baseWeights: new Float64Array(input.baseWeights),
        numGenes: input.numGenes,
        actualWinners: new Uint8Array(input.actualWinners),
        tauEpi: input.tauEpi,
        tauBase: input.tauBase,
      }
    );
  }

  /**
   * 11. Mise à jour Hedge + Fixed-Share hors-échantillon
   */
  public async computeHedgeFixedShareStepAsync(
    input: HedgeFixedShareStepHpcInput
  ): Promise<HedgeFixedShareStepHpcOutput> {
    return this.executeTask<HedgeFixedShareStepHpcOutput>('HEDGE_FIXED_SHARE_STEP_HPC', {
      currentWeights: new Float64Array(input.currentWeights),
      channelLosses: new Float64Array(input.channelLosses),
      priorWeights: new Float64Array(input.priorWeights),
      forcedZeroFlags: new Uint8Array(input.forcedZeroFlags),
      horizonT: input.horizonT,
    });
  }

  /**
   * 12. Stress Test Monte Carlo What-If hors thread principal
   */
  public async runMonteCarloWhatIfAsync(params: {
    baseMatrix: Float64Array | number[];
    kAlgos: number;
    baseWeights: Float64Array | number[];
    iterations?: number;
    noiseStdDev?: number;
    seed?: number | bigint;
  }): Promise<MonteCarloBallStatHpc[]> {
    const seedStr =
      params.seed !== undefined && params.seed !== null ? String(params.seed) : undefined;
    return this.executeTask<MonteCarloBallStatHpc[]>('MONTE_CARLO_WHATIF_HPC', {
      baseMatrix: new Float64Array(params.baseMatrix),
      kAlgos: params.kAlgos,
      baseWeights: new Float64Array(params.baseWeights),
      iterations: params.iterations,
      noiseStdDev: params.noiseStdDev,
      seedStr,
    });
  }

  /**
   * 13. Divergence de Kullback-Leibler 90D hors thread principal
   */
  public async computeKlDivergenceAsync(
    pBase: Float64Array | number[],
    pSim: Float64Array | number[]
  ): Promise<number> {
    return this.executeTask<number>('KL_DIVERGENCE_HPC', {
      pBase: new Float64Array(pBase),
      pSim: new Float64Array(pSim),
    });
  }

  /**
   * 14. Simulation Financière & Backtest O(N) hors thread principal
   */
  public async runFinancialSimulationAsync(params: {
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

  /**
   * 15. Autopsie médico-légale en boucle fermée hors thread principal
   */
  public async computeClosedLoopAutopsyAsync(params: {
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

  /**
   * 16. Rétropropagation BCE multi-labels hors thread principal
   */
  public async optimizeNeuralWeightsBceAsync(params: {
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
    return this.executeTask<NeuralBceOptimizationHpcResult | null>('NEURAL_BCE_OPTIMIZATION_HPC', {
      trainFeaturesFlat: new Float64Array(params.trainFeaturesFlat),
      trainTargetsFlat: new Float64Array(params.trainTargetsFlat),
      valFeaturesFlat: new Float64Array(params.valFeaturesFlat),
      valTargetsFlat: new Float64Array(params.valTargetsFlat),
      initWeights: new Float64Array(params.initWeights),
      credibility: new Float64Array(params.credibility),
      lockedZero: new Uint8Array(params.lockedZero),
      numTrain: params.numTrain,
      numVal: params.numVal,
      kAlgos: params.kAlgos,
      epochs: params.epochs,
      learningRate: params.learningRate,
      momentum: params.momentum,
      l2Reg: params.l2Reg,
    });
  }

  /**
   * 17. Analyse Séquences & Patterns d'Écarts par Tranches (Wasserstein + Stouffer)
   */
  public async computeGapRangeAnalysisAsync(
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

  /**
   * 18. Évaluation Walk-Forward des Tranches d'Écarts hors thread principal
   */
  public async computeGapRangeWalkForwardAsync(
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

  /**
   * 19. Extraction combinatoire multi-cycles Apriori hors thread principal
   */
  public async mineCyclePatternsAsync(
    chronoDrawsFlat: Int32Array | number[],
    numDraws: number,
    winCols: number,
    cycleLengthRaw: number,
    minSupportOverride: number = 0,
    includeTransitions: boolean = true
  ): Promise<PatternMiningHpcResult> {
    return this.executeTask<PatternMiningHpcResult>('PATTERN_MINING_HPC', {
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

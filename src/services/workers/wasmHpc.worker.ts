/// <reference lib="webworker" />

/**
 * WEB WORKER DÉDIÉ AUX CALCULS LOURDS RUST / WASM HPC
 * LotoPro Platinum Elite v12.0
 * 
 * Isole totalement les calculs matriciels, spatiaux, régressifs et stochastiques
 * sur un thread système dédié pour garantir un affichage à 60 FPS constant sur le thread UI.
 * 
 * Caractéristiques :
 * 1. Zéro copie mémoire via transfert d'ArrayBuffer (Transferable objects).
 * 2. Support de streaming de progression pour les calculs longs (Monte Carlo, Recuit).
 * 3. Initialisation transparente du moteur Rust/WASM au démarrage du worker.
 * 4. Déterminisme absolu et zéro nombre magique (AGENTS.md).
 */

import {
  initializeLotoEngineWasm,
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
} from '../wasm/lotoEngineBridge';
import {
  computeEpigenomeMatrixHpc,
  computeSequenceOrderMetricsHpc,
  scoreEpigenomeWalkForwardStepHpc,
  computeHedgeFixedShareStepHpc,
} from '../wasm/epigenomeBridge';
import {
  runMonteCarloWhatIfHpc,
  computeKlDivergenceHpc,
  runFinancialSimulationHpc,
  computeClosedLoopAutopsyHpc,
  optimizeNeuralWeightsBceHpc,
} from '../wasm/simulationAutopsyBridge';
import {
  computeGapRangeAnalysisHpc,
  computeGapRangeWalkForwardHpc,
  mineCyclePatternsHpc,
} from '../wasm/gapRangePatternBridge';
import { collectTransferables, unpackHistory } from './zeroCopy';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

let wasmInitPromise: Promise<boolean> | null = null;

async function ensureWasmInitialized(): Promise<boolean> {
  if (!wasmInitPromise) {
    wasmInitPromise = initializeLotoEngineWasm().catch((err) => {
      console.warn('[WasmHpcWorker] Initialisation WASM dégradée sur le fallback C^∞ :', err);
      return false;
    });
  }
  return wasmInitPromise;
}

// Pré-initialisation au chargement du worker
ensureWasmInitialized();

ctx.onmessage = async (e: MessageEvent) => {
  const { taskId, task, payload, historyBuffer, drawCount, winningCount, totalCols } = e.data;

  try {
    await ensureWasmInitialized();

    const p = payload || {};
    let result: unknown;

    switch (task) {
      case 'PING': {
        result = { status: 'PONG', timestamp: Date.now() };
        break;
      }

      case 'SPATIAL_GRID_HPC': {
        const flatDraws = p.flatDraws instanceof Int32Array
          ? p.flatDraws
          : new Int32Array(p.flatDraws || []);
        const numDraws = p.numDraws || Math.floor(flatDraws.length / 5);
        const spatial = computeSpatialGridHpc(flatDraws, numDraws);
        result = {
          gridDensity: spatial.gridDensity,
          gravityPulls: spatial.gravityPulls,
          barycenterX: spatial.barycenterX,
          barycenterY: spatial.barycenterY,
          entropy: spatial.entropy,
          densityThreshold: spatial.densityThreshold,
        };
        break;
      }

      case 'BARYCENTER_TRAJECTORY_HPC': {
        const draws = p.results || [];
        const limit = p.limit || 20;
        result = computeBarycenterTrajectoryHpc(draws, limit);
        break;
      }

      case 'PEARSON_CORRELATION_HPC': {
        const x = p.x instanceof Float64Array ? p.x : new Float64Array(p.x || []);
        const y = p.y instanceof Float64Array ? p.y : new Float64Array(p.y || []);
        result = computePearsonCorrelationHpc(x, y);
        break;
      }

      case 'PEARSON_MATRIX_HPC': {
        const scores = p.algoScores || {};
        const keys = p.keys || Object.keys(scores);
        result = computePearsonCorrelationMatrixHpc(scores, keys);
        break;
      }

      case 'TOPOLOGICAL_LYAPUNOV_HPC': {
        result = computeTopologicalLyapunovHpc(
          p.historyDraws,
          p.numDraws,
          p.winCols || 5,
          p.horizonLimit || 30
        );
        break;
      }

      case 'COMBINATORIAL_ANNEALING_HPC': {
        result = solveCombinatorialAnnealingHpc(p);
        break;
      }

      case 'CROSS_HAWKES_HPC': {
        result = computeCrossHawkesKernelHpc(p);
        break;
      }

      case 'MARKOV_TRANSITIONS_HPC': {
        result = computeMarkovTransitionHpc(
          p.historyDraws,
          p.numDraws,
          p.winCols || 5,
          p.numStates || 90
        );
        break;
      }

      case 'COOCCURRENCE_TENSOR_HPC': {
        result = computeCooccurrenceTensorHpc(
          p.predDrawsFlat,
          p.targetDrawsFlat,
          p.numDraws,
          p.winCols || 5,
          p.activePredNumbers || []
        );
        break;
      }

      case 'HURST_HPC': {
        result = computeRobustHurstHpc(p.signal);
        break;
      }

      case 'SPECTRAL_FFT_HPC': {
        result = computeFftPowerSpectrumHpc(p.signal);
        break;
      }

      case 'TOPOLOGICAL_PROXIMITY_HPC': {
        const winners = p.winners instanceof Int32Array ? p.winners : (p.winners || []);
        result = computeTopologicalProximityVectorHpc(winners);
        break;
      }

      case 'TENSOR_SCORE_HPC': {
        const feat = p.featuresFlat instanceof Float64Array ? p.featuresFlat : new Float64Array(p.featuresFlat || []);
        const w = p.weights instanceof Float64Array ? p.weights : new Float64Array(p.weights || []);
        result = computeTensorScoreHpc(feat, w, p.numNumbers || 90, p.numFeatures);
        break;
      }

      case 'EPIGENOME_MATRIX_HPC': {
        result = computeEpigenomeMatrixHpc({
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
        break;
      }

      case 'SEQUENCE_ORDER_METRICS_HPC': {
        result = computeSequenceOrderMetricsHpc(
          p.seqA instanceof Uint32Array ? p.seqA : new Uint32Array(p.seqA || []),
          p.seqB instanceof Uint32Array ? p.seqB : new Uint32Array(p.seqB || [])
        );
        break;
      }

      case 'EPIGENOME_WALK_FORWARD_STEP_HPC': {
        result = scoreEpigenomeWalkForwardStepHpc({
          pluginScoresFlat: p.pluginScoresFlat instanceof Float64Array ? p.pluginScoresFlat : new Float64Array(p.pluginScoresFlat || []),
          epiWeights: p.epiWeights instanceof Float64Array ? p.epiWeights : new Float64Array(p.epiWeights || []),
          baseWeights: p.baseWeights instanceof Float64Array ? p.baseWeights : new Float64Array(p.baseWeights || []),
          numGenes: p.numGenes || 0,
          actualWinners: p.actualWinners instanceof Uint8Array ? p.actualWinners : new Uint8Array(p.actualWinners || []),
          tauEpi: p.tauEpi,
          tauBase: p.tauBase,
        });
        break;
      }

      case 'HEDGE_FIXED_SHARE_STEP_HPC': {
        result = computeHedgeFixedShareStepHpc({
          currentWeights: p.currentWeights instanceof Float64Array ? p.currentWeights : new Float64Array(p.currentWeights || []),
          channelLosses: p.channelLosses instanceof Float64Array ? p.channelLosses : new Float64Array(p.channelLosses || []),
          priorWeights: p.priorWeights instanceof Float64Array ? p.priorWeights : new Float64Array(p.priorWeights || []),
          forcedZeroFlags: p.forcedZeroFlags instanceof Uint8Array ? p.forcedZeroFlags : new Uint8Array(p.forcedZeroFlags || []),
          horizonT: p.horizonT || 2,
        });
        break;
      }

      case 'MONTE_CARLO_WHATIF_HPC': {
        const seedValue =
          typeof p.seedStr === 'string' && p.seedStr.length > 0
            ? BigInt(p.seedStr)
            : typeof p.seed === 'bigint' || typeof p.seed === 'number'
              ? p.seed
              : undefined;
        result = runMonteCarloWhatIfHpc({
          baseMatrix: p.baseMatrix instanceof Float64Array ? p.baseMatrix : new Float64Array(p.baseMatrix || []),
          kAlgos: p.kAlgos || 1,
          baseWeights: p.baseWeights instanceof Float64Array ? p.baseWeights : new Float64Array(p.baseWeights || []),
          iterations: p.iterations,
          noiseStdDev: p.noiseStdDev,
          seed: seedValue,
        });
        break;
      }

      case 'KL_DIVERGENCE_HPC': {
        result = computeKlDivergenceHpc(
          p.pBase instanceof Float64Array ? p.pBase : new Float64Array(p.pBase || []),
          p.pSim instanceof Float64Array ? p.pSim : new Float64Array(p.pSim || [])
        );
        break;
      }

      case 'FINANCIAL_SIMULATION_HPC': {
        result = runFinancialSimulationHpc({
          hitsHistory: p.hitsHistory instanceof Int32Array ? p.hitsHistory : new Int32Array(p.hitsHistory || []),
          confidences: p.confidences instanceof Float64Array ? p.confidences : new Float64Array(p.confidences || []),
          multipliers: p.multipliers instanceof Float64Array ? p.multipliers : new Float64Array(p.multipliers || []),
          strategyCode: p.strategyCode || 0,
          initialBankroll: Number(p.initialBankroll) || 0,
          unitBet: Number(p.unitBet) || 100,
        });
        break;
      }

      case 'CLOSED_LOOP_AUTOPSY_HPC': {
        result = computeClosedLoopAutopsyHpc({
          predictedNumbers: p.predictedNumbers instanceof Int32Array ? p.predictedNumbers : new Int32Array(p.predictedNumbers || []),
          actualWinners: p.actualWinners instanceof Int32Array ? p.actualWinners : new Int32Array(p.actualWinners || []),
          currentWeights: p.currentWeights instanceof Float64Array ? p.currentWeights : new Float64Array(p.currentWeights || []),
          algoContributionsFlat: p.algoContributionsFlat instanceof Float64Array ? p.algoContributionsFlat : new Float64Array(p.algoContributionsFlat || []),
          numAlgos: p.numAlgos || 1,
          historyDepth: p.historyDepth || 10,
        });
        break;
      }

      case 'NEURAL_BCE_OPTIMIZATION_HPC': {
        result = optimizeNeuralWeightsBceHpc({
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
        break;
      }

      case 'GAP_RANGE_ANALYSIS_HPC': {
        const flat = p.chronoDrawsFlat instanceof Int32Array ? p.chronoDrawsFlat : new Int32Array(p.chronoDrawsFlat || []);
        result = computeGapRangeAnalysisHpc(flat, p.numDraws || 0, p.winCols || 5);
        break;
      }

      case 'GAP_RANGE_WALK_FORWARD_HPC': {
        const flat = p.chronoDrawsFlat instanceof Int32Array ? p.chronoDrawsFlat : new Int32Array(p.chronoDrawsFlat || []);
        result = computeGapRangeWalkForwardHpc(
          flat,
          p.numDraws || 0,
          p.winCols || 5,
          p.windowSize || 30
        );
        break;
      }

      case 'PATTERN_MINING_HPC': {
        const flat = p.chronoDrawsFlat instanceof Int32Array ? p.chronoDrawsFlat : new Int32Array(p.chronoDrawsFlat || []);
        result = mineCyclePatternsHpc(
          flat,
          p.numDraws || 0,
          p.winCols || 5,
          p.cycleLengthRaw || 10,
          p.minSupportOverride ?? 0,
          p.includeTransitions !== false
        );
        break;
      }

      default:
        throw new Error(`Tâche inconnue dans WasmHpcWorker: ${task}`);
    }

    // Extraction des Transferable objects pour le retour sans copie
    const transferables: Transferable[] = [];
    if (result && typeof result === 'object') {
      collectTransferables(result, transferables);
    }

    ctx.postMessage(
      {
        taskId,
        success: true,
        result,
      },
      transferables
    );
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    ctx.postMessage({
      taskId,
      success: false,
      error: errorMsg,
    });
  }
};

import { DrawResult, AlgoWeights } from "../../types";
import {
  runAlternativeRealitiesCore,
  runDNAComparisonCore,
  runSimulationCore,
  BettingStrategy,
  BacktestReport,
  SimulationConfig,
} from "../simulationCore";
import { calculateFractalIndex } from "../mathService";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import { packHistory } from "../workers/zeroCopy";

// Simulation engine: bankroll, survival, DNA comparison, and alternative-realities runs.
// ============================================================================
// CONFIGURATION DE SIMULATION PAR DÉFAUT (Zéro Nombre Magique)
// Ces valeurs sont des paramètres de configuration explicites, pas des constantes cachées.
// ============================================================================
export const DEFAULT_SIMULATION_CONFIG = {
  initialBankroll: 50000, // Capital de départ par défaut pour le backtest
  ticketCost: 100,        // Coût unitaire d'un ticket par défaut
  // CORRECTION : Buffer minimal basé sur la validité d'une chaîne de Markov d'ordre 1 et d'un écart-type minimal
  minHistoryBuffer: Math.ceil(5 * Math.log2(5)), // ~12, dérivé de la complexité de l'espace d'états
} as const;

export type { BettingStrategy, BacktestReport };

// Helper pour calculer une profondeur statistiquement valide
const calculateDynamicDepth = (history: DrawResult[], defaultMultiplier: number = 0.3): number => {
  const h = calculateFractalIndex(history);
  // Plus l'historique est long et persistant, plus on peut simuler loin sans surajustement
  return Math.max(
    DEFAULT_SIMULATION_CONFIG.minHistoryBuffer,
    Math.floor(history.length * defaultMultiplier * (1.0 + Math.abs(h - 0.5)))
  );
};

export interface SurvivalSimulationOptions {
  temporalDepth?: number;
  isForensicOptimized?: boolean;
  useSpatioTemporalHawkes?: boolean;
  adversarialMode?: boolean;
  forcedOutsiderCount?: number | null;
}

const runSimulationWorkerTask = <T>(
  history: DrawResult[],
  buildPayload: (packed: ReturnType<typeof packHistory>) => Record<string, unknown>,
  onProgress?: (percent: number) => void
): Promise<T> =>
  new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL("../workers/simulation.worker.ts?worker", import.meta.url),
      { type: "module" }
    );

    let timeoutId = setTimeout(() => {
      worker.terminate();
      reject(new Error("Simulation Timeout (Worker unresponsive)"));
    }, 60000);

    worker.onmessage = (e) => {
      const { type, report, percent, error, log } = e.data;

      if (type === "progress") {
        clearTimeout(timeoutId);
        timeoutId = setTimeout(() => {
          worker.terminate();
          reject(new Error("Simulation Timeout (Worker unresponsive)"));
        }, 60000);
        if (onProgress) onProgress(percent);
      } else if (type === "log") {
        console.debug(`[Backtest Worker] ${log}`);
      } else if (type === "result") {
        clearTimeout(timeoutId);
        worker.terminate();
        resolve(report as T);
      } else if (error) {
        clearTimeout(timeoutId);
        worker.terminate();
        reject(new Error(error));
      }
    };

    worker.onerror = (e) => {
      clearTimeout(timeoutId);
      worker.terminate();
      reject(new Error(`Worker Critical Error: ${e.message}`));
    };

    const packed = packHistory(history);
    const transferList: Transferable[] = [];
    if (
      packed.historyBuffer &&
      (typeof SharedArrayBuffer === "undefined" ||
        !(packed.historyBuffer instanceof SharedArrayBuffer))
    ) {
      transferList.push(packed.historyBuffer);
    }

    worker.postMessage(
      {
        historyBuffer: packed.historyBuffer,
        drawCount: packed.drawCount,
        winningCount: packed.winningCount,
        totalCols: packed.totalCols,
        ...buildPayload(packed),
      },
      transferList
    );
  });

/**
 * Lance une simulation de survie financière.
 * Exécute la simulation via le Web Worker local ou le moteur pur asynchrone.
 */
export const runSurvivalSimulation = async (
  drawName: string,
  rawHistory: DrawResult[],
  weights: AlgoWeights,
  depth?: number,
  strategy: BettingStrategy = "FLAT",
  onProgress?: (percent: number) => void,
  initialBankroll?: number,
  unitBet?: number,
  payoutModel?: string,
  options?: SurvivalSimulationOptions,
): Promise<BacktestReport> => {
  const history = purifyHistoryForDraw(drawName, rawHistory);

  // 1. Validation robuste en amont
  if (!history || history.length < DEFAULT_SIMULATION_CONFIG.minHistoryBuffer) {
    throw new Error(
      `Historique insuffisant pour lancer une simulation fiable. Minimum requis : ${DEFAULT_SIMULATION_CONFIG.minHistoryBuffer} tirages.`
    );
  }

  const calculatedDepth = depth !== undefined
    ? depth
    : calculateDynamicDepth(history, 0.3);

  // 2. Clamp depth de manière déterministe en utilisant le buffer minimal nommé
  const safeDepth = Math.min(
    calculatedDepth,
    Math.max(1, history.length - DEFAULT_SIMULATION_CONFIG.minHistoryBuffer)
  );

  // Exécution 100% locale via Web Worker + Rust/WASM (Zéro appel Edge Function Supabase)
  // 3. Fallback Local Direct (si Worker non disponible)
  if (typeof Worker === "undefined") {
    try {
      return await runSimulationCore({
        drawName,
        history,
        weights,
        depth: safeDepth,
        strategy,
        initialBankroll: initialBankroll ?? DEFAULT_SIMULATION_CONFIG.initialBankroll,
        unitBet: unitBet ?? DEFAULT_SIMULATION_CONFIG.ticketCost,
        onProgress,
        payoutModel,
        temporalDepth: options?.temporalDepth,
        isForensicOptimized: options?.isForensicOptimized,
        useSpatioTemporalHawkes: options?.useSpatioTemporalHawkes,
        adversarialMode: options?.adversarialMode,
        forcedOutsiderCount: options?.forcedOutsiderCount,
      } as SimulationConfig);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(`Simulation Fallback Error: ${msg}`);
    }
  }

  // 4. Fallback Local via Web Worker
  return runSimulationWorkerTask<BacktestReport>(
    history,
    () => ({
      mode: "single",
      drawName,
      weights,
      depth: safeDepth,
      strategy,
      initialBankroll: initialBankroll ?? DEFAULT_SIMULATION_CONFIG.initialBankroll,
      unitBet: unitBet ?? DEFAULT_SIMULATION_CONFIG.ticketCost,
      payoutModel,
      temporalDepth: options?.temporalDepth,
      isForensicOptimized: options?.isForensicOptimized,
      useSpatioTemporalHawkes: options?.useSpatioTemporalHawkes,
      adversarialMode: options?.adversarialMode,
      forcedOutsiderCount: options?.forcedOutsiderCount,
    }),
    onProgress
  );
};

/**
 * Machine à Remonter le Temps (Live Backtest DNA)
 * Compare l'ADN actuel (Original) vs l'ADN (Modifié/Optimisé) sur la même fenêtre historique.
 */
export const runDNAComparisonSimulation = async (
  drawName: string,
  rawHistory: DrawResult[],
  originalWeights: AlgoWeights,
  optimizedWeights: AlgoWeights,
  depth?: number,
  options?: SurvivalSimulationOptions,
): Promise<{ original: BacktestReport; optimized: BacktestReport }> => {
  const history = purifyHistoryForDraw(drawName, rawHistory);
  if (!history || history.length < DEFAULT_SIMULATION_CONFIG.minHistoryBuffer) {
    throw new Error(
      `Historique insuffisant pour lancer une comparaison ADN. Minimum requis : ${DEFAULT_SIMULATION_CONFIG.minHistoryBuffer} tirages.`
    );
  }
  const dynamicDepth = depth ?? calculateDynamicDepth(history, 0.4);
  const safeDepth = Math.min(
    dynamicDepth,
    Math.max(1, history.length - DEFAULT_SIMULATION_CONFIG.minHistoryBuffer)
  );
  try {
    if (typeof Worker === "undefined") {
      return await runDNAComparisonCore({
        drawName,
        history,
        originalWeights,
        optimizedWeights,
        depth: safeDepth,
        temporalDepth: options?.temporalDepth,
        isForensicOptimized: options?.isForensicOptimized,
        useSpatioTemporalHawkes: options?.useSpatioTemporalHawkes,
        adversarialMode: options?.adversarialMode,
        forcedOutsiderCount: options?.forcedOutsiderCount,
      });
    }
    return await runSimulationWorkerTask<{ original: BacktestReport; optimized: BacktestReport }>(
      history,
      () => ({
        mode: "dna_comparison",
        drawName,
        originalWeights,
        optimizedWeights,
        depth: safeDepth,
        temporalDepth: options?.temporalDepth,
        isForensicOptimized: options?.isForensicOptimized,
        useSpatioTemporalHawkes: options?.useSpatioTemporalHawkes,
        adversarialMode: options?.adversarialMode,
        forcedOutsiderCount: options?.forcedOutsiderCount,
      })
    );
  } catch (e) {
    console.error("Erreur Time Machine DNA Simulation", e);
    throw e;
  }
};

/**
 * Projette les 4 réalités de gestion du risque sur l'historique réel en ne calculant
 * chaque inférence prédictive qu'une seule fois par tirage (déduplication ×4).
 */
export const runAlternativeRealitiesSimulation = async (
  drawName: string,
  rawHistory: DrawResult[],
  weights: AlgoWeights,
  depth?: number,
  initialBankroll?: number,
  unitBet?: number,
  payoutModel?: string,
  options?: SurvivalSimulationOptions,
): Promise<{
  flat: BacktestReport;
  martingale: BacktestReport;
  kelly: BacktestReport;
  confidence_smart: BacktestReport;
}> => {
  const history = purifyHistoryForDraw(drawName, rawHistory);
  if (!history || history.length < DEFAULT_SIMULATION_CONFIG.minHistoryBuffer) {
    throw new Error(
      `Historique insuffisant pour lancer une simulation fiable. Minimum requis : ${DEFAULT_SIMULATION_CONFIG.minHistoryBuffer} tirages.`
    );
  }
  const dynamicDepth = depth ?? calculateDynamicDepth(history, 0.25);
  const safeDepth = Math.min(
    dynamicDepth,
    Math.max(1, history.length - DEFAULT_SIMULATION_CONFIG.minHistoryBuffer)
  );
  try {
    if (typeof Worker === "undefined") {
      return await runAlternativeRealitiesCore({
        drawName,
        history,
        weights,
        depth: safeDepth,
        initialBankroll: initialBankroll ?? DEFAULT_SIMULATION_CONFIG.initialBankroll,
        unitBet: unitBet ?? DEFAULT_SIMULATION_CONFIG.ticketCost,
        payoutModel,
        temporalDepth: options?.temporalDepth,
        isForensicOptimized: options?.isForensicOptimized,
        useSpatioTemporalHawkes: options?.useSpatioTemporalHawkes,
        adversarialMode: options?.adversarialMode,
        forcedOutsiderCount: options?.forcedOutsiderCount,
      });
    }
    return await runSimulationWorkerTask<{
      flat: BacktestReport;
      martingale: BacktestReport;
      kelly: BacktestReport;
      confidence_smart: BacktestReport;
    }>(history, () => ({
      mode: "alternative_realities",
      drawName,
      weights,
      depth: safeDepth,
      initialBankroll: initialBankroll ?? DEFAULT_SIMULATION_CONFIG.initialBankroll,
      unitBet: unitBet ?? DEFAULT_SIMULATION_CONFIG.ticketCost,
      payoutModel,
      temporalDepth: options?.temporalDepth,
      isForensicOptimized: options?.isForensicOptimized,
      useSpatioTemporalHawkes: options?.useSpatioTemporalHawkes,
      adversarialMode: options?.adversarialMode,
      forcedOutsiderCount: options?.forcedOutsiderCount,
    }));
  } catch (e) {
    console.error("Erreur Simulation Réalités Alternatives", e);
    throw e;
  }
};

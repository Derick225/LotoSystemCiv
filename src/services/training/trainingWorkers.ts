import type { DrawResult, ForensicReport } from "../../types";
import { logger } from "../../utils/logger";
import { packHistory } from "../workers/zeroCopy";

// Processus Parallèles : Gestionnaire Global de Workers
const activeWorkersMap = new Map<string, Set<Worker>>();

export const registerActiveWorker = (drawName: string, worker: Worker): void => {
  if (!activeWorkersMap.has(drawName)) {
    activeWorkersMap.set(drawName, new Set());
  }
  activeWorkersMap.get(drawName)!.add(worker);
};

export const unregisterActiveWorker = (drawName: string, worker: Worker): void => {
  const workers = activeWorkersMap.get(drawName);
  if (workers) {
    workers.delete(worker);
    if (workers.size === 0) {
      activeWorkersMap.delete(drawName);
    }
  }
};

export const terminateActiveWorkers = (drawName: string): void => {
  const workers = activeWorkersMap.get(drawName);
  if (workers) {
    logger.info(`[Process Manager] Interruption de ${workers.size} workers d'arrière-plan actifs pour ${drawName}.`);
    for (const worker of workers) {
      try {
        worker.terminate();
      } catch (err) {
        logger.error(
          { drawName, error: err instanceof Error ? err.message : String(err) },
          "[Process Manager] Échec de la coupure d'un worker",
        );
      }
    }
    activeWorkersMap.delete(drawName);
  }
};

/**
 * Exécute de manière robuste le worker forensic avec un timeout configurable,
 * un typage strict et une gestion correcte des ressources pour éviter les fuites de workers.
 */
export const runForensicWorker = async (
  drawName: string,
  actualWinners: number[],
  history: DrawResult[],
  timeoutMs: number = 15000
): Promise<ForensicReport> => {
  return new Promise<ForensicReport>((resolve) => {
    let worker: Worker;
    const fallbackReport = (idType: string): ForensicReport => ({
      id: `${idType}-${drawName}-${Date.now()}`,
      drawName,
      date: history[0]?.date || "",
      matches: [],
      missedOpportunities: [],
      scoreDivergence: [],
      catastropheControlParams: { a: 0, b: 0, discriminant: 0, regime: "STABLE_MONOSTABLE" }
    });

    try {
      worker = new Worker(
        new URL("../workers/forensic.worker.ts?worker", import.meta.url),
        { type: "module" }
      );
    } catch (err) {
      logger.warn(`[Process Manager] Impossible d'initialiser le worker forensic. Fallback non bloquant.`);
      return resolve(fallbackReport("fallback"));
    }

    registerActiveWorker(drawName, worker);

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      unregisterActiveWorker(drawName, worker);
      try {
        worker.terminate();
      } catch {
        // Ignorer erreur terminaison
      }
    };

    const settle = (report: ForensicReport) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(report);
    };

    timer = setTimeout(() => {
      logger.warn(`[Process Manager] Le worker forensic pour ${drawName} a expiré après ${timeoutMs}ms.`);
      settle(fallbackReport("timeout"));
    }, timeoutMs);

    worker.onmessage = (e) => {
      if (e.data?.success) {
        settle(e.data.result);
      } else {
        logger.error(`[Process Manager] Erreur du worker forensic: ${e.data?.error}`);
        settle(fallbackReport("error"));
      }
    };

    worker.onerror = (err) => {
      logger.error(
        { drawName, error: err?.message ?? String(err) },
        "[Process Manager] Erreur d'exécution du worker forensic",
      );
      settle(fallbackReport("error-runtime"));
    };

    worker.onmessageerror = () => {
      logger.error({ drawName }, "[Process Manager] Erreur désérialisation worker forensic");
      settle(fallbackReport("error-message"));
    };

    try {
      const packed = packHistory(history);
      worker.postMessage({ 
        actualWinners, 
        historyBuffer: packed.historyBuffer,
        drawCount: packed.drawCount,
        winningCount: packed.winningCount,
        totalCols: packed.totalCols 
      }, [packed.historyBuffer]);
    } catch (postErr) {
      logger.error(
        { drawName, error: postErr instanceof Error ? postErr.message : String(postErr) },
        "[Process Manager] Échec d'envoi des données au worker forensic",
      );
      settle(fallbackReport("error-post"));
    }
  });
};

/**
 * Exécute de manière asynchrone le worker de backtest avec enregistrement global de processus.
 */
export const runBacktestWorker = async <T = unknown>(
  drawName: string,
  purifiedHistory: DrawResult[],
  sampleSize: number,
  onProgress?: (progress: number) => void,
  customWeights?: unknown,
  skipTraining: boolean = true,
  options?: {
    temporalDepth?: number;
    isForensicOptimized?: boolean;
    useSpatioTemporalHawkes?: boolean;
  },
  timeoutMs: number = 60000,
): Promise<T> => {
  return new Promise<T>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(
        new URL("../workers/backtest.worker.ts?worker", import.meta.url),
        { type: "module" }
      );
    } catch (err) {
      return reject(new Error(`Impossible de démarrer le worker de backtest: ${err}`));
    }

    registerActiveWorker(drawName, worker);

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      unregisterActiveWorker(drawName, worker);
      try {
        worker.terminate();
      } catch {
        // Ignorer erreur terminaison
      }
    };

    const settleResolve = (val: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const settleReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    timer = setTimeout(() => {
      settleReject(new Error(`Le worker de backtest pour ${drawName} a expiré après ${timeoutMs}ms.`));
    }, timeoutMs);

    worker.onmessage = (e) => {
      if (settled) return;
      if (e.data?.type === "progress" && onProgress) {
        onProgress(e.data.percent);
      } else if (e.data?.type === "result") {
        settleResolve(e.data.report);
      } else if (e.data?.type === "error") {
        settleReject(new Error(e.data.error));
      }
    };

    worker.onerror = (err) => {
      settleReject(err);
    };

    worker.onmessageerror = () => {
      settleReject(new Error(`Erreur de désérialisation du worker de backtest pour ${drawName}.`));
    };

    try {
      const packed = packHistory(purifiedHistory);
      worker.postMessage({ 
        drawName, 
        historyBuffer: packed.historyBuffer,
        drawCount: packed.drawCount,
        winningCount: packed.winningCount,
        totalCols: packed.totalCols,
        sampleSize, 
        customWeights,
        skipTraining,
        options
      }, [packed.historyBuffer]);
    } catch (postErr) {
      settleReject(postErr);
    }
  });
};

import { packHistory } from '../workers/zeroCopy';
import { DrawResult, Prediction, AlgoWeights, SymbioticContext, ForensicReport } from '../../types';
import { PredictionStrategy } from '../../shared/prediction.types';
import { getAlgoWeights, getPreloadedCalibratedHyperparametersForWorker } from './weightsManager';
import { getTunedHyperparameters } from './hyperParameterTuner';
import { logger } from '../../utils/logger';
import { EnhancedMetrics } from './metrics.types';
import { globalCache, CACHE_TTL } from '../cache/CacheService';
import { getLocalForensicReports } from '../postPredictionAnalysisService';
import { handleScenarioADegradedPrediction } from './predictionScenarios';
import { getModelDnaHistory, type ModelDnaRecord } from './modelDnaKnowledgeBase';
import {
  TICKET_SIZE,
  buildPredictionRequestContext,
  runLocalSimplifiedPipeline,
  hashWeights,
  type PredictionRuntimeContext,
} from './predictionOrchestratorCore';

import { createPredictionWorker } from '../workers/predictionWorkerFactory';

export * from './predictionOrchestratorCore';

interface PendingWorkerTask {
  resolve: (result: Prediction) => void;
  reject: (err: Error) => void;
  timeoutId: ReturnType<typeof setTimeout>;
  maxCeilingTimeoutId: ReturnType<typeof setTimeout>;
  refreshTimeout: () => void;
  onProgress?: (progress: number, message: string) => void;
}

let activePredictionWorker: Worker | null = null;
const pendingWorkerTasks = new Map<string, PendingWorkerTask>();

const rejectAllPendingWorkerTasks = (reason: string): void => {
  for (const [, pending] of pendingWorkerTasks.entries()) {
    clearTimeout(pending.timeoutId);
    clearTimeout(pending.maxCeilingTimeoutId);
    pending.reject(new Error(reason));
  }
  pendingWorkerTasks.clear();
  if (activePredictionWorker) {
    activePredictionWorker.terminate();
    activePredictionWorker = null;
  }
};

let workerTaskSequence = 0;
const getOrCreatePredictionWorker = (): Worker => {
  if (!activePredictionWorker) {
    activePredictionWorker = createPredictionWorker();

    activePredictionWorker.onmessage = (e: MessageEvent) => {
      const { taskId, success, result, error, isProgress, progress, message } = e.data;
      const pending = pendingWorkerTasks.get(taskId);
      if (!pending) return;

      if (isProgress) {
        pending.refreshTimeout();
        pending.onProgress?.(progress, message);
        return;
      }

      clearTimeout(pending.timeoutId);
      clearTimeout(pending.maxCeilingTimeoutId);
      pendingWorkerTasks.delete(taskId);

      if (success) {
        pending.resolve(result);
      } else {
        pending.reject(new Error(error || "Erreur inconnue du worker de prédiction"));
      }
    };

    activePredictionWorker.onerror = (err: ErrorEvent | Event) => {
      const errorMsg = (err as ErrorEvent)?.message || "Web Worker de prédiction a rencontré une erreur fatale";
      logger.error(
        { 
          message: (err as ErrorEvent)?.message,
          filename: (err as ErrorEvent)?.filename,
          lineno: (err as ErrorEvent)?.lineno,
          colno: (err as ErrorEvent)?.colno,
          type: err.type,
        },
        "[predictionOrchestrator] Web Worker error, réinitialisation de l'instance de worker"
      );
      rejectAllPendingWorkerTasks(errorMsg);
    };
  }
  return activePredictionWorker;
};

const runLocalPredictionViaWorker = async (
  context: PredictionRuntimeContext
): Promise<Prediction> => {
  if (typeof Worker !== "undefined") {
    // Pré-résolution sur le thread principal pour éviter tout accès IDB/Réseau/localStorage bloquant dans le Web Worker
    const [
      resolvedWeights,
      resolvedReports,
      resolvedLineage,
      resolvedTunedHyperparams,
      resolvedCalibratedHyperparams,
    ] = await Promise.all([
      context.weightsToUse ? Promise.resolve(context.weightsToUse) : getAlgoWeights(context.drawName),
      context.preloadedForensicReports
        ? Promise.resolve(context.preloadedForensicReports)
        : getLocalForensicReports().catch(() => [] as ForensicReport[]),
      context.preloadedDnaLineage
        ? Promise.resolve(context.preloadedDnaLineage)
        : getModelDnaHistory(context.drawName, 40).catch(() => [] as ModelDnaRecord[]),
      getTunedHyperparameters(context.drawName).catch(() => undefined),
      getPreloadedCalibratedHyperparametersForWorker(context.drawName).catch(() => undefined),
    ]);

    return new Promise<Prediction>((resolve, reject) => {
      try {
        const worker = getOrCreatePredictionWorker();
        workerTaskSequence = (workerTaskSequence + 1) % 1000000;
        const taskId = `MASTER_${Date.now()}_${workerTaskSequence}`;

        // Timeout adaptatif d'inactivité (réinitialisé à chaque heartbeat isProgress) + plafond absolu à 180s
        const inactivityMs = Math.min(90000, 30000 + context.history.length * 100);
        const maxCeilingMs = 180000;

        const onTimeoutTriggered = () => {
          if (!pendingWorkerTasks.has(taskId)) return;
          rejectAllPendingWorkerTasks("Timeout du Web Worker de prédiction locale");
        };

        const taskEntry: PendingWorkerTask = {
          resolve,
          reject,
          timeoutId: setTimeout(onTimeoutTriggered, inactivityMs),
          maxCeilingTimeoutId: setTimeout(onTimeoutTriggered, maxCeilingMs),
          refreshTimeout: () => {
            if (!pendingWorkerTasks.has(taskId)) return;
            clearTimeout(taskEntry.timeoutId);
            taskEntry.timeoutId = setTimeout(onTimeoutTriggered, inactivityMs);
          },
          onProgress: context.onProgress,
        };

        pendingWorkerTasks.set(taskId, taskEntry);

        const packed = packHistory(context.history as any);
        const payload = {
          taskId,
          type: "master",
          drawName: context.drawName,
          historyBuffer: packed.historyBuffer,
          drawCount: packed.drawCount,
          winningCount: packed.winningCount,
          totalCols: packed.totalCols,
          dates: packed.dates,
          drawNames: packed.drawNames,
          ids: packed.ids,
          temporalDepth: context.temporalDepth,
          weightsToUse: resolvedWeights,
          metrics: context.metrics,
          symbioticContext: context.symbioticContext,
          skipTraining: context.skipTraining,
          adversarialMode: context.adversarialMode,
          forcedOutsiderCount: context.forcedOutsiderCount,
          isForensicOptimized: context.isForensicOptimized,
          useSpatioTemporalHawkes: context.useSpatioTemporalHawkes ?? true,
          preloadedForensicReports: resolvedReports,
          preloadedDnaLineage: resolvedLineage,
          preloadedTunedHyperparams: resolvedTunedHyperparams,
          preloadedCalibratedHyperparams: resolvedCalibratedHyperparams,
          predictionStrategy: context.predictionStrategy ?? 'optimal_selection'
        };

        try {
          const transferList: Transferable[] = [];
          if (packed.historyBuffer && (typeof SharedArrayBuffer === 'undefined' || !(packed.historyBuffer instanceof SharedArrayBuffer))) {
            transferList.push(packed.historyBuffer);
          }
          worker.postMessage(payload, transferList);
        } catch (cloneErr) {
          // Fallback sans transfert direct d'ArrayBuffer si déjà détaché
          worker.postMessage({
            ...payload,
            historyBuffer: undefined,
            history: context.history,
          });
        }
      } catch (workerError) {
        reject(workerError);
      }
    });
  } else {
    throw new Error("Web Worker non supporté dans cet environnement");
  }
};

export const generateMasterPrediction = async (
  drawName: string,
  rawHistory: DrawResult[],
  temporalDepth: number,
  weightsToUse?: AlgoWeights,
  metrics?: EnhancedMetrics,
  symbioticContext?: SymbioticContext,
  skipTraining: boolean = false,
  adversarialMode: boolean = false,
  forcedOutsiderCount?: number | null,
  isForensicOptimized: boolean = false,
  onProgress?: (progress: number, message: string) => void,
  preloadedForensicReports?: ForensicReport[],
  useSpatioTemporalHawkesOverride?: boolean,
  useCloudEngineOverride?: boolean,
  predictionStrategy: PredictionStrategy = 'optimal_selection',
): Promise<Prediction> => {
  const context = buildPredictionRequestContext(
    drawName,
    rawHistory,
    temporalDepth,
    weightsToUse,
    metrics,
    symbioticContext,
    skipTraining,
    adversarialMode,
    forcedOutsiderCount,
    isForensicOptimized,
    onProgress,
    preloadedForensicReports,
    useSpatioTemporalHawkesOverride,
    useCloudEngineOverride,
    predictionStrategy
  );

  // ZÉRO DONNÉE SIMULÉE : Refus strict du calcul si aucun tirage réel n'est disponible
  if (context.history.length === 0) {
    throw new Error(`Inférence refusée pour '${context.drawName}' : aucun tirage réel n'est disponible en base locale. Synchronisation requise.`);
  }

  // SCÉNARIO A — Dataset insuffisant (Moins de 12 tirages)
  if (context.history.length < 12) {
    return handleScenarioADegradedPrediction(context);
  }

  const weightsHash = hashWeights(context.weightsToUse);
  const engineType = context.useCloudEngine ? "cloud" : "oracle_base";
  const resolvedStrategy = context.predictionStrategy ?? 'optimal_selection';
  const resolvedOutsiderKey =
    typeof context.forcedOutsiderCount === "number" && Number.isFinite(context.forcedOutsiderCount)
      ? Math.max(0, Math.min(TICKET_SIZE, Math.round(context.forcedOutsiderCount)))
      : "auto";
  const hashString = (input: string): string => {
    let h = 0x811c9dc5;
    for (let i = 0; i < input.length; i++) {
      h ^= input.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  };
  const symbioticHash = context.symbioticContext
    ? hashString(JSON.stringify(context.symbioticContext))
    : "none";
  const reportsHash = context.preloadedForensicReports
    ? `${context.preloadedForensicReports.length}_${hashString(
        JSON.stringify(
          context.preloadedForensicReports.map((r) => [
            r.id ?? "",
            r.predictionId ?? "",
            r.drawName ?? "",
            r.date ?? "",
            r.matches?.length ?? 0,
            r.forensicScore ?? null,
            r.divergenceMetric ?? null,
            r.rmse ?? null,
            r.brier_score ?? null,
            r.isBlackSwan ? 1 : 0,
          ])
        )
      )}`
    : "auto";
  const lineageHash = context.preloadedDnaLineage
    ? `${context.preloadedDnaLineage.length}_${hashString(
        JSON.stringify(
          context.preloadedDnaLineage.map((d) => [
            d.id ?? "",
            d.version ?? "",
            d.timestamp ?? "",
            d.dnaFingerprint ?? "",
            d.performance?.score ?? null,
            d.performance?.brierScore ?? null,
          ])
        )
      )}`
    : "auto";
  const keyParams = `${engineType}_strat_${resolvedStrategy}_${context.history.length}_${context.contentHash}_w_${weightsHash}_skip_${context.skipTraining}_sym_${symbioticHash}_rep_${reportsHash}_lin_${lineageHash}_adv_${context.adversarialMode}_outsider_${resolvedOutsiderKey}_depth_${context.temporalDepth}_forensic_${context.isForensicOptimized}_hawkes_${context.useSpatioTemporalHawkes}`;
  const cacheKey = globalCache.generateKey('prediction', context.drawName, keyParams);

  return globalCache.getOrCompute(
    cacheKey,
    async () => {
      // PHASE 1 — Moteur Local 100% Client (Rust WASM / Web Worker)
      // Conforme à l'architecture Supabase DB Pure (Zéro calcul distant)
      try {
        context.onProgress?.(25, "Lancement du pipeline Local Complet...");
        if (typeof Worker !== "undefined") {
          try {
            return await runLocalPredictionViaWorker(context);
          } catch (workerErr) {
            logger.error(
              { drawName: context.drawName, error: workerErr instanceof Error ? workerErr.message : String(workerErr) },
              "[predictionOrchestrator] Échec du Web Worker de prédiction locale. AUCUN basculement sur le thread principal pour éviter les freezes."
            );
            throw workerErr;
          }
        } else {
            logger.warn("[predictionOrchestrator] Web Workers non supportés, passage direct au Local Simplifié.");
            throw new Error("Web Workers non supportés");
        }
      } catch (e) {
        logger.error(
          { drawName: context.drawName, error: e instanceof Error ? e.message : String(e) },
          "[predictionOrchestrator] Échec analytique du Local Complet. Tentative de secours via Local Simplifié."
        );
      }

      // PHASE 3 — Local Simplifié
      try {
        context.onProgress?.(60, "Exécution du pipeline Local Simplifié (Mode Secours)...");
        return await runLocalSimplifiedPipeline(context);
      } catch (e) {
        logger.error(
          { drawName: context.drawName, error: e instanceof Error ? e.message : String(e) },
          "[predictionOrchestrator] Échec critique du Local Simplifié. Repli final sur la Réponse Prudente Dégradée."
        );
      }

      // PHASE 4 — Réponse Prudente Dégradée
      return handleScenarioADegradedPrediction(context);
    },
    CACHE_TTL.MEDIUM,
    context.drawName
  );
};

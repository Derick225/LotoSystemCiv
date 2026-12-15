import type { DrawResult, SymbioticContext, Prediction, PlatinumResult, PlatinumUserOptions } from '../types';
import type { EnhancedMetrics } from './prediction/metrics.types';
import { getLocalForensicReports } from './postPredictionAnalysisService';
import { getTunedHyperparameters } from './prediction/hyperParameterTuner';
import { getPreloadedCalibratedHyperparametersForWorker } from './prediction/weightsManager';
import {
  generatePlatinumPredictionCore,
  evaluatePlatinumWalkForwardCore,
  autoCalibratePlatinumOptionsCore,
  type PlatinumRuntimeOptions,
  type PlatinumWalkForwardParams,
  type PlatinumWalkForwardEvaluation,
  type PlatinumAutoCalibrateParams,
  type PlatinumAutoCalibrationReport,
} from './metaAnalystCore';

import { createPredictionWorker } from './workers/predictionWorkerFactory';

export * from './metaAnalystCore';

export async function generatePlatinumPrediction(
    drawName: string,
    history: DrawResult[],
    metrics?: EnhancedMetrics,
    userOptions?: PlatinumUserOptions | null,
    symbioticContext?: SymbioticContext | null,
    _basePrediction?: Prediction,
    onProgress?: (progress: number, message: string) => void,
    runtimeOptions?: PlatinumRuntimeOptions,
): Promise<PlatinumResult> {
    const temporalDepth = runtimeOptions?.temporalDepth ?? 100;
    const useSpatioTemporalHawkes = runtimeOptions?.useSpatioTemporalHawkes ?? true;
    const customWeights = runtimeOptions?.weights;
    const isForensicOptimized = runtimeOptions?.isForensicOptimized ?? false;
    const adversarialMode = runtimeOptions?.adversarialMode ?? false;
    const forcedOutsiderCount = runtimeOptions?.forcedOutsiderCount;

    if (typeof Worker !== 'undefined') {
        try {
            const [forensicReports, preloadedTunedHyperparams, preloadedCalibratedHyperparams] = await Promise.all([
                getLocalForensicReports().catch(() => []),
                getTunedHyperparameters(drawName).catch(() => undefined),
                getPreloadedCalibratedHyperparametersForWorker(drawName).catch(() => undefined),
            ]);

            return await new Promise<PlatinumResult>((resolve, reject) => {
                const worker = createPredictionWorker();
                const inactivityMs = 90000;
                const maxCeilingMs = 180000;

                const triggerTimeout = () => {
                    clearTimeout(timeoutId);
                    clearTimeout(maxCeilingTimeoutId);
                    worker.terminate();
                    reject(new Error("Timeout du Web Worker de prédiction locale Platinum"));
                };

                let timeoutId = setTimeout(triggerTimeout, inactivityMs);
                const maxCeilingTimeoutId = setTimeout(triggerTimeout, maxCeilingMs);

                worker.onmessage = (e: MessageEvent) => {
                    const { success, result, error, isProgress, progress, message } = e.data;
                    if (isProgress) {
                        clearTimeout(timeoutId);
                        timeoutId = setTimeout(triggerTimeout, inactivityMs);
                        onProgress?.(progress, message);
                        return;
                    }
                    clearTimeout(timeoutId);
                    clearTimeout(maxCeilingTimeoutId);
                    if (success) {
                        resolve(result);
                    } else {
                        reject(new Error(error || "Erreur inconnue du worker de prédiction Platinum"));
                    }
                    worker.terminate();
                };

                worker.onerror = (err) => {
                    clearTimeout(timeoutId);
                    clearTimeout(maxCeilingTimeoutId);
                    reject(err);
                    worker.terminate();
                };

                worker.postMessage({
                    taskId: `PLATINUM_${Date.now()}`,
                    type: 'platinum',
                    drawName,
                    history,
                    metrics,
                    userOptions,
                    symbioticContext,
                    _basePrediction,
                    temporalDepth,
                    useSpatioTemporalHawkes,
                    isForensicOptimized,
                    adversarialMode,
                    forcedOutsiderCount,
                    weightsToUse: customWeights,
                    preloadedForensicReports: forensicReports || [],
                    preloadedTunedHyperparams,
                    preloadedCalibratedHyperparams,
                });
            });
        } catch (workerError) {
            console.warn("[WORKER PLATINUM] Échec du worker Platinum. Fallback sur le thread principal.", workerError);
        }
    }

    return generatePlatinumPredictionCore(
        drawName,
        history,
        metrics,
        userOptions,
        symbioticContext,
        _basePrediction,
        onProgress,
        temporalDepth,
        useSpatioTemporalHawkes,
        undefined,
        customWeights,
        isForensicOptimized,
        adversarialMode,
        forcedOutsiderCount
    );
}


function runPlatinumWorkerTask<T>(
    taskType: 'platinum_walk_forward' | 'platinum_auto_calibrate',
    payload: Record<string, unknown>,
    onProgress?: (progress: number, message: string) => void
): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const worker = createPredictionWorker();
        const inactivityMs = 90000;
        const maxCeilingMs = 180000;

        const triggerTimeout = () => {
            clearTimeout(timeoutId);
            clearTimeout(maxCeilingTimeoutId);
            worker.terminate();
            reject(new Error(`Timeout du Web Worker pour ${taskType}`));
        };

        let timeoutId = setTimeout(triggerTimeout, inactivityMs);
        const maxCeilingTimeoutId = setTimeout(triggerTimeout, maxCeilingMs);

        worker.onmessage = (e: MessageEvent) => {
            const { success, result, error, isProgress, progress, message } = e.data || {};
            if (isProgress) {
                clearTimeout(timeoutId);
                timeoutId = setTimeout(triggerTimeout, inactivityMs);
                onProgress?.(progress, message);
                return;
            }
            clearTimeout(timeoutId);
            clearTimeout(maxCeilingTimeoutId);
            if (success) {
                resolve(result as T);
            } else {
                reject(new Error(error || `Erreur Web Worker (${taskType})`));
            }
            worker.terminate();
        };

        worker.onerror = (err) => {
            clearTimeout(timeoutId);
            clearTimeout(maxCeilingTimeoutId);
            reject(err);
            worker.terminate();
        };

        worker.postMessage({
            taskId: `${taskType.toUpperCase()}_${Date.now()}`,
            type: taskType,
            ...payload,
        });
    });
}


/**
 * Évaluateur Walk-Forward OOS strict délégué au Web Worker + Store Rust en RAM.
 */
export async function evaluatePlatinumWalkForward(
    params: PlatinumWalkForwardParams
): Promise<PlatinumWalkForwardEvaluation> {
    if (typeof Worker !== 'undefined' && params.useWorker !== false) {
        try {
            return await runPlatinumWorkerTask<PlatinumWalkForwardEvaluation>(
                'platinum_walk_forward',
                {
                    drawName: params.drawName,
                    history: params.history,
                    userOptions: params.userOptions,
                    symbioticContext: params.symbioticContext,
                    runtimeOptions: params.runtimeOptions,
                    steps: params.steps,
                    preferWasmBatch: params.preferWasmBatch,
                },
                params.onProgress
            );
        } catch (workerErr) {
            console.warn("[WORKER WALK-FORWARD] Repli sur le noyau local :", workerErr);
        }
    }

    return evaluatePlatinumWalkForwardCore(params);
}


/**
 * Auto-calibrateur OOS déterministe des hyperparamètres opérationnels Platinum.
 * Délégué hors thread principal au Web Worker + store Rust en RAM.
 */
export async function autoCalibratePlatinumOptions(
    params: PlatinumAutoCalibrateParams
): Promise<PlatinumAutoCalibrationReport> {
    if (typeof Worker !== 'undefined' && params.useWorker !== false) {
        try {
            return await runPlatinumWorkerTask<PlatinumAutoCalibrationReport>(
                'platinum_auto_calibrate',
                {
                    drawName: params.drawName,
                    history: params.history,
                    currentOptions: params.currentOptions,
                    symbioticContext: params.symbioticContext,
                    runtimeOptions: params.runtimeOptions,
                    folds: params.folds,
                    preferWasmBatch: params.preferWasmBatch,
                },
                params.onProgress
            );
        } catch (workerErr) {
            console.warn("[WORKER AUTO-CALIBRATION] Repli sur le noyau local :", workerErr);
        }
    }

    return autoCalibratePlatinumOptionsCore(params);
}

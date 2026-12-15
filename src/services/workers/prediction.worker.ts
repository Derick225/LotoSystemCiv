/// <reference lib="webworker" />

import { generateMasterPredictionCore } from "../prediction/predictionOrchestratorCore";
import {
  generatePlatinumPredictionCore,
  evaluatePlatinumWalkForwardCore,
  autoCalibratePlatinumOptionsCore,
} from "../metaAnalystCore";
import { initializeLotoEngineWasm } from "../wasm/lotoEngineBridge";
import { unpackHistory } from "./zeroCopy";
import { seedTunedHyperparametersCache } from "../prediction/hyperParameterTuner";
import { seedCalibratedHyperparametersForWorker } from "../prediction/weightsManager";
import { globalCache, CACHE_TTL } from "../cache/CacheService";

self.onmessage = async (e: MessageEvent) => {
  const {
    taskId,
    type,
    drawName,
    history: rawHistory,
    historyBuffer,
    drawCount,
    winningCount,
    totalCols,
    dates,
    drawNames,
    ids,
    temporalDepth,
    weightsToUse,
    metrics,
    symbioticContext,
    skipTraining,
    adversarialMode,
    forcedOutsiderCount,
    isForensicOptimized,
    useSpatioTemporalHawkes,
    preloadedForensicReports,
    preloadedDnaLineage,
    networkHistories,
    preloadedTunedHyperparams,
    preloadedCalibratedHyperparams,
    userOptions,
    runtimeOptions,
    steps,
    folds,
    currentOptions,
    preferWasmBatch,
    _basePrediction,
    predictionStrategy
  } = e.data;

  const history = historyBuffer
    ? unpackHistory(historyBuffer, drawCount, winningCount, totalCols, dates, drawNames, ids)
    : (Array.isArray(rawHistory) ? rawHistory : []);

  try {
    await initializeLotoEngineWasm().catch(() => false);
    if (drawName) {
      seedTunedHyperparametersCache(drawName, preloadedTunedHyperparams);
      seedCalibratedHyperparametersForWorker(drawName, preloadedCalibratedHyperparams);
    }
    if (networkHistories && typeof networkHistories === 'object') {
      for (const [sibName, sibHist] of Object.entries(networkHistories)) {
        if (Array.isArray(sibHist) && sibHist.length > 0) {
          globalCache.seedMemoryCache(
            globalCache.generateKey('history', sibName),
            sibHist,
            CACHE_TTL.MEDIUM,
            sibName
          );
        }
      }
    }

    if (type === 'platinum_walk_forward') {
      const result = await evaluatePlatinumWalkForwardCore({
        drawName,
        history,
        userOptions,
        symbioticContext,
        runtimeOptions,
        steps,
        preferWasmBatch,
        onProgress: (progress: number, message: string) => {
          self.postMessage({ taskId, isProgress: true, progress, message });
        },
      });
      self.postMessage({ taskId, success: true, result });
    } else if (type === 'platinum_auto_calibrate') {
      const result = await autoCalibratePlatinumOptionsCore({
        drawName,
        history,
        currentOptions,
        symbioticContext,
        runtimeOptions,
        folds,
        preferWasmBatch,
        onProgress: (progress: number, message: string) => {
          self.postMessage({ taskId, isProgress: true, progress, message });
        },
      });
      self.postMessage({ taskId, success: true, result });
    } else if (type === 'platinum') {
      const result = await generatePlatinumPredictionCore(
        drawName,
        history,
        metrics,
        userOptions,
        symbioticContext,
        _basePrediction,
        (progress: number, message: string) => {
          self.postMessage({ taskId, isProgress: true, progress, message });
        },
        temporalDepth,
        useSpatioTemporalHawkes,
        preloadedForensicReports,
        weightsToUse,
        isForensicOptimized,
        adversarialMode,
        forcedOutsiderCount
      );
      self.postMessage({ taskId, success: true, result });
    } else {
      const result = await generateMasterPredictionCore(
        drawName,
        history,
        temporalDepth,
        weightsToUse,
        metrics,
        symbioticContext,
        skipTraining,
        adversarialMode,
        forcedOutsiderCount,
        isForensicOptimized,
        useSpatioTemporalHawkes,
        (progress: number, message: string) => {
          self.postMessage({ taskId, isProgress: true, progress, message });
        },
        preloadedForensicReports,
        predictionStrategy,
        preloadedDnaLineage,
        networkHistories
      );
      self.postMessage({ taskId, success: true, result });
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    self.postMessage({ taskId, success: false, error: message });
  }
};

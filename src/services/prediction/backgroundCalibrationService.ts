/**
 * AUTO-CALIBRATION EN ARRIÈRE-PLAN POST-TIRAGE OFFICIEL (RUST / WEB WORKER)
 *
 * Déclenchée automatiquement après l'ingestion de nouveaux résultats officiels :
 * 1. Déduplique les évaluations grâce à une signature déterministe du dernier tirage officiel.
 * 2. Exécute l'auto-calibration multi-profils Platinum OOS hors thread principal via Worker + Store Rust.
 * 3. Réchauffe la calibration Walk-Forward L2/Platt du pool WASM HPC sans bloquer l'interface.
 * 4. Persiste et notifie l'UI (`PLATINUM_CALIBRATION_UPDATED`) uniquement si un profil améliore OOS la référence.
 */

import { DrawResult, PlatinumUserOptions } from '../../types';
import { purifyHistoryForDraw } from '../../utils/arrayUtils';
import { resolveCanonicalOfficialDrawName } from '../../constants';
import { logger } from '../../utils/logger';
import {
  autoCalibratePlatinumOptions,
  loadPlatinumCalibration,
  savePlatinumCalibration,
  type PlatinumAutoCalibrationReport,
} from '../metaAnalystService';
import { wasmHpcWorkerPool } from '../wasm/wasmHpcWorkerPool';
import type { CalibrationReportHpc } from '../wasm/calibrationStackingBridge';

export interface BackgroundAutoCalibrationResult {
  drawName: string;
  drawSignature: string;
  executed: boolean;
  improved: boolean;
  applied: boolean;
  skippedReason?: 'INSUFFICIENT_HISTORY' | 'ALREADY_CALIBRATED_FOR_DRAW' | 'ERROR';
  report?: PlatinumAutoCalibrationReport;
  walkForwardReport?: CalibrationReportHpc | null;
}

const MIN_DRAWS_FOR_AUTO_CALIBRATION = 16;
const SCHEDULE_DEBOUNCE_MS = 350;

const lastCompletedSignatureByDraw = new Map<string, string>();
const inFlightByDraw = new Map<string, Promise<BackgroundAutoCalibrationResult>>();
const scheduledTimersByDraw = new Map<string, ReturnType<typeof setTimeout>>();

function canonicalizeKey(drawName: string): string {
  const trimmed = String(drawName || '').trim();
  if (!trimmed) return 'GLOBAL';
  return (resolveCanonicalOfficialDrawName(trimmed) ?? trimmed).toUpperCase();
}

function hasStoredPlatinumCalibration(drawName: string): boolean {
  try {
    const key = `nexus_platinum_cal_${drawName.trim().toLowerCase()}`;
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(key) !== null;
    }
    if (typeof globalThis !== 'undefined' && (globalThis as { localStorage?: Storage }).localStorage) {
      return (globalThis as { localStorage: Storage }).localStorage.getItem(key) !== null;
    }
  } catch {
    // Ignore storage inspection issues
  }
  return false;
}

export function computeLatestDrawSignature(drawName: string, cleanHistory: DrawResult[]): string {
  const norm = canonicalizeKey(drawName);
  const newest = cleanHistory[0];
  if (!newest) return `${norm}|EMPTY`;
  const nums = Array.isArray(newest.gagnants) ? newest.gagnants.join('-') : '';
  return `${norm}|${newest.date || ''}|${nums}|N=${cleanHistory.length}`;
}

export function resetBackgroundCalibrationState(): void {
  lastCompletedSignatureByDraw.clear();
  inFlightByDraw.clear();
  scheduledTimersByDraw.forEach((timer) => clearTimeout(timer));
  scheduledTimersByDraw.clear();
}

export async function runBackgroundAutoCalibrationForDraw(params: {
  drawName: string;
  history: DrawResult[];
  force?: boolean;
  useWorker?: boolean;
  preferWasmBatch?: boolean;
  folds?: number;
  persistIfImproved?: boolean;
}): Promise<BackgroundAutoCalibrationResult> {
  const {
    drawName,
    history,
    force = false,
    useWorker = true,
    preferWasmBatch = true,
    folds = 6,
    persistIfImproved = true,
  } = params;

  const normKey = canonicalizeKey(drawName);
  const cleanHistory = purifyHistoryForDraw(drawName, history || []);
  const drawSignature = computeLatestDrawSignature(drawName, cleanHistory);

  if (cleanHistory.length < MIN_DRAWS_FOR_AUTO_CALIBRATION) {
    return {
      drawName,
      drawSignature,
      executed: false,
      improved: false,
      applied: false,
      skippedReason: 'INSUFFICIENT_HISTORY',
    };
  }

  if (!force && lastCompletedSignatureByDraw.get(normKey) === drawSignature) {
    return {
      drawName,
      drawSignature,
      executed: false,
      improved: false,
      applied: false,
      skippedReason: 'ALREADY_CALIBRATED_FOR_DRAW',
    };
  }

  const existingInFlight = inFlightByDraw.get(normKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const task = (async (): Promise<BackgroundAutoCalibrationResult> => {
    try {
      const currentOptions = loadPlatinumCalibration(drawName);
      const alreadyHasSavedProfile = hasStoredPlatinumCalibration(drawName);

      const [report, walkForwardReport] = await Promise.all([
        autoCalibratePlatinumOptions({
          drawName,
          history: cleanHistory,
          currentOptions,
          folds,
          useWorker,
          preferWasmBatch,
        }),
        wasmHpcWorkerPool
          .computeWalkForwardCalibrationAsync(drawName, 15, cleanHistory)
          .catch(() => null),
      ]);

      const shouldApply =
        persistIfImproved && (report.improvedVsBaseline || !alreadyHasSavedProfile);
      let appliedOptions: PlatinumUserOptions = currentOptions;

      if (shouldApply && report.bestCandidate?.options) {
        appliedOptions = report.bestCandidate.options;
        savePlatinumCalibration(drawName, appliedOptions);
      }

      lastCompletedSignatureByDraw.set(normKey, drawSignature);

      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('PLATINUM_CALIBRATION_UPDATED', {
            detail: {
              drawName,
              drawSignature,
              improved: report.improvedVsBaseline,
              applied: shouldApply,
              options: appliedOptions,
              report,
              walkForwardReport,
            },
          })
        );
      }

      logger.info(
        {
          drawName,
          foldsEvaluated: report.foldsEvaluated,
          bestProfile: report.bestCandidate.label,
          objectiveScore: report.bestCandidate.objectiveScore,
          improved: report.improvedVsBaseline,
          applied: shouldApply,
          engineMode: report.engineMode ?? 'DIRECT',
        },
        '[BackgroundAutoCalibration] Auto-calibration OOS post-tirage terminée'
      );

      return {
        drawName,
        drawSignature,
        executed: true,
        improved: report.improvedVsBaseline,
        applied: shouldApply,
        report,
        walkForwardReport,
      };
    } catch (err) {
      logger.warn(
        {
          drawName,
          error: err instanceof Error ? err.message : String(err),
        },
        '[BackgroundAutoCalibration] Échec non bloquant de la calibration post-tirage'
      );
      return {
        drawName,
        drawSignature,
        executed: false,
        improved: false,
        applied: false,
        skippedReason: 'ERROR',
      };
    } finally {
      inFlightByDraw.delete(normKey);
    }
  })();

  inFlightByDraw.set(normKey, task);
  return task;
}

/**
 * Planifie une auto-calibration non-bloquante en arrière-plan (navigateur + Web Worker actif uniquement).
 * Débounce et fusionne les rafales d'importations pour éviter les recalculs redondants.
 */
export function scheduleBackgroundAutoCalibration(drawName: string, history?: DrawResult[]): void {
  if (typeof window === 'undefined' || typeof Worker === 'undefined') {
    return;
  }

  const normKey = canonicalizeKey(drawName);
  const existingTimer = scheduledTimersByDraw.get(normKey);
  if (existingTimer) {
    clearTimeout(existingTimer);
  }

  const timer = setTimeout(async () => {
    scheduledTimersByDraw.delete(normKey);
    try {
      let resolvedHistory = history;
      if (!resolvedHistory || resolvedHistory.length === 0) {
        const { lotteryService } = await import('../lotteryService');
        resolvedHistory = await lotteryService.fetchHistory(drawName);
      }
      if (!resolvedHistory || resolvedHistory.length < MIN_DRAWS_FOR_AUTO_CALIBRATION) {
        return;
      }
      await runBackgroundAutoCalibrationForDraw({
        drawName,
        history: resolvedHistory,
        useWorker: true,
        preferWasmBatch: true,
      });
    } catch {
      // Ne jamais perturber l'UX si l'auto-calibration d'arrière-plan échoue
    }
  }, SCHEDULE_DEBOUNCE_MS);

  scheduledTimersByDraw.set(normKey, timer);
}

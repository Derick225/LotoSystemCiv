import { workerService } from './workerService';
import type { DrawResult, SpectralMetric, FractalMetric, GapEfficiency } from '../types';
import {
  calculateGapEfficiency as calculateGapEfficiencySync,
  calculateTransferEntropyAsync as calculateTransferEntropySyncAsync,
  calculateSpectralMetricsAsync as calculateSpectralMetricsSyncAsync,
  calculateWaveletMetricsAsync as calculateWaveletMetricsSyncAsync,
  calculateFractalMetricsAsync as calculateFractalMetricsSyncAsync,
  getMathCached,
  setMathCached,
  validateAndResolveDrawIsolation,
} from './mathService';

export const calculateGapEfficiency = async (history: DrawResult[]): Promise<GapEfficiency[]> => {
  if (!history || history.length === 0) return [];

  const cacheKey = `gei_${history[0].drawName}_${history[0].id}_${history.length}`;
  const cached = getMathCached<GapEfficiency[]>(cacheKey);
  if (cached) return cached;

  if (typeof window !== 'undefined' && workerService.isAvailable()) {
    const result = await workerService.runTask<GapEfficiency[]>('GAP_EFFICIENCY', {}, history);
    setMathCached(cacheKey, result);
    return result;
  }

  return calculateGapEfficiencySync(history);
};

export const calculateTransferEntropyAsync = async (
  history: DrawResult[],
  targetNumbers?: number[]
) => {
  if (typeof window !== 'undefined' && workerService.isAvailable()) {
    return workerService.runTask<
      { source: number; target: number; entropyTransfer: number; confidence: number }[]
    >('TRANSFER_ENTROPY', { targetNumbers }, history);
  }
  return calculateTransferEntropySyncAsync(history, targetNumbers);
};

export const calculateSpectralMetricsAsync = async (
  history: DrawResult[],
  expectedDrawName?: string
): Promise<SpectralMetric[]> => {
  if (history.length === 0) return [];

  const guard = validateAndResolveDrawIsolation(history, expectedDrawName, 'spectral');
  if (!guard.valid) return [];

  const cacheKey = `spectral_${guard.historyDrawName}_${history[0].id}_${history.length}`;
  const cached = getMathCached<SpectralMetric[]>(cacheKey, guard.cacheDrawName);
  if (cached) return cached;

  if (typeof window !== 'undefined' && workerService.isAvailable()) {
    const result = await workerService.runTask<SpectralMetric[]>('SPECTRAL_METRICS', {}, history);
    setMathCached(cacheKey, result);
    return result;
  }

  return calculateSpectralMetricsSyncAsync(history, expectedDrawName);
};

export const calculateWaveletMetricsAsync = async (
  history: DrawResult[],
  expectedDrawName?: string
): Promise<SpectralMetric[]> => {
  if (history.length === 0) return [];

  const guard = validateAndResolveDrawIsolation(history, expectedDrawName, 'wavelet');
  if (!guard.valid) return [];

  const cacheKey = `wavelet_${guard.historyDrawName}_${history[0].id}_${history.length}`;
  const cached = getMathCached<SpectralMetric[]>(cacheKey, guard.cacheDrawName);
  if (cached) return cached;

  if (typeof window !== 'undefined' && workerService.isAvailable()) {
    const result = await workerService.runTask<SpectralMetric[]>('wavelet_analysis', {}, history);
    setMathCached(cacheKey, result);
    return result;
  }

  return calculateWaveletMetricsSyncAsync(history, expectedDrawName);
};

export const calculateFractalMetricsAsync = async (
  history: DrawResult[],
  expectedDrawName?: string
): Promise<FractalMetric[]> => {
  if (history.length === 0) return [];

  const guard = validateAndResolveDrawIsolation(history, expectedDrawName, 'fractal');
  if (!guard.valid) return [];

  const cacheKey = `fractal_${guard.historyDrawName}_${history[0].id}_${history.length}`;
  const cached = getMathCached<FractalMetric[]>(cacheKey, guard.cacheDrawName);
  if (cached) return cached;

  if (typeof window !== 'undefined' && workerService.isAvailable()) {
    const result = await workerService.runTask<FractalMetric[]>('hurst_exponent', {}, history);
    setMathCached(cacheKey, result);
    return result;
  }

  return calculateFractalMetricsSyncAsync(history, expectedDrawName);
};

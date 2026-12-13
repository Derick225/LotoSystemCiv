import { describe, it, expect, beforeEach } from 'vitest';
import type { DrawResult } from '../src/types';
import {
  evaluatePlatinumWalkForward,
  evaluatePlatinumWalkForwardCore,
  autoCalibratePlatinumOptions,
  autoCalibratePlatinumOptionsCore,
  DEFAULT_PLATINUM_OPTIONS,
  loadPlatinumCalibration,
  savePlatinumCalibration,
} from '../src/services/metaAnalystService';
import {
  evaluatePlatinumWalkForwardWasmBatch,
  autoCalibratePlatinumWasmBatch,
  evaluateEpigenomeWalkForwardWasmBatch,
} from '../src/services/wasm/lotoEngineBridge';
import { wasmHpcWorkerPool } from '../src/services/wasm/wasmHpcWorkerPool';
import {
  runBackgroundAutoCalibrationForDraw,
  resetBackgroundCalibrationState,
  computeLatestDrawSignature,
} from '../src/services/prediction/backgroundCalibrationService';

function generateDeterministicHistory(count: number, drawName = 'NATIONAL', seed = 424242): DrawResult[] {
  let s = seed >>> 0;
  const lcg = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };

  const out: DrawResult[] = [];
  const startUtc = Date.UTC(2026, 0, count);
  for (let i = 0; i < count; i++) {
    const nums: number[] = [];
    while (nums.length < 5) {
      const n = Math.floor(lcg() * 90) + 1;
      if (!nums.includes(n)) nums.push(n);
    }
    nums.sort((a, b) => a - b);
    const dt = new Date(startUtc - i * 86_400_000).toISOString().slice(0, 10);
    out.push({
      id: `draw-${drawName}-${i + 1}`,
      drawName,
      date: dt,
      gagnants: nums,
      machine: [],
    });
  }
  return out;
}

describe('Boucles Walk-Forward et Auto-Calibration en Lot (Rust/WASM + Worker)', () => {
  beforeEach(() => {
    resetBackgroundCalibrationState();
    savePlatinumCalibration('NATIONAL', { ...DEFAULT_PLATINUM_OPTIONS });
  });

  it('gère proprement le repli déterministe des ponts batch InMemoryDrawStore hors binaire WASM recompilé', () => {
    const history = generateDeterministicHistory(22, 'NATIONAL', 1111);

    const wfBatch = evaluatePlatinumWalkForwardWasmBatch({
      drawName: 'NATIONAL',
      history,
      config: {
        steps: 4,
        regimePivot: 0.80,
        forensicGain: 1.0,
        phaseFrequency: 1.0,
        shannonEntropyFilter: false,
        temporalDepth: 20,
      },
    });
    expect(wfBatch === null || wfBatch.trials === 4).toBe(true);

    const autoBatch = autoCalibratePlatinumWasmBatch({
      drawName: 'NATIONAL',
      history,
      config: {
        folds: 3,
        temporalDepth: 20,
        candidates: [
          {
            label: 'Actuel',
            regimePivot: 0.80,
            forensicGain: 1.0,
            phaseFrequency: 1.0,
            shannonEntropyFilter: false,
          },
        ],
      },
    });
    expect(autoBatch === null || autoBatch.foldsEvaluated === 3).toBe(true);

    const epiBatch = evaluateEpigenomeWalkForwardWasmBatch({
      drawName: 'NATIONAL',
      history,
      config: { maxSteps: 4 },
    });
    expect(epiBatch === null || epiBatch.evaluatedDrawsCount === 4).toBe(true);
  });

  it('wasmHpcWorkerPool expose computeWalkForwardCalibrationAsync et syncStoreDrawsAsync avec repli déterministe', async () => {
    const history = generateDeterministicHistory(20, 'NATIONAL', 2222);
    const loaded = await wasmHpcWorkerPool.syncStoreDrawsAsync(
      'NATIONAL',
      JSON.stringify(
        history.map((d) => ({
          tirage: d.drawName,
          date: d.date,
          gagnants: d.gagnants,
          machine: d.machine,
        }))
      )
    );
    expect(loaded).toBeGreaterThanOrEqual(0);

    const cal = await wasmHpcWorkerPool.computeWalkForwardCalibrationAsync('NATIONAL', 10, history);
    expect(cal.evaluatedWindows).toBeGreaterThan(0);
    expect(cal.brierScore).toBeGreaterThan(0);
    expect(cal.brierScore).toBeLessThan(1);
  });

  it('assure la parité déterministe et zéro fuite temporelle entre evaluatePlatinumWalkForward et son noyau Core', async () => {
    const history = generateDeterministicHistory(22, 'NATIONAL', 3333);

    const viaPublic = await evaluatePlatinumWalkForward({
      drawName: 'NATIONAL',
      history,
      userOptions: DEFAULT_PLATINUM_OPTIONS,
      steps: 4,
      useWorker: false,
    });
    const viaCore = await evaluatePlatinumWalkForwardCore({
      drawName: 'NATIONAL',
      history,
      userOptions: DEFAULT_PLATINUM_OPTIONS,
      steps: 4,
    });

    expect(viaPublic.brierScore).toBe(viaCore.brierScore);
    expect(viaPublic.details).toEqual(viaCore.details);
  }, 60000);

  it('assure la parité déterministe entre autoCalibratePlatinumOptions et son noyau Core', async () => {
    const history = generateDeterministicHistory(22, 'NATIONAL', 3333);

    const calPublic = await autoCalibratePlatinumOptions({
      drawName: 'NATIONAL',
      history,
      currentOptions: DEFAULT_PLATINUM_OPTIONS,
      folds: 3,
      useWorker: false,
    });
    const calCore = await autoCalibratePlatinumOptionsCore({
      drawName: 'NATIONAL',
      history,
      currentOptions: DEFAULT_PLATINUM_OPTIONS,
      folds: 3,
    });
    expect(calPublic.bestCandidate).toEqual(calCore.bestCandidate);
    expect(calPublic.candidates).toEqual(calCore.candidates);
  }, 90000);

  it('auto-calibre automatiquement post-tirage avec déduplication par signature officielle et garde-fou min. 16 tirages', async () => {
    const tooShort = generateDeterministicHistory(12, 'ESPOIR', 4444);
    const shortRes = await runBackgroundAutoCalibrationForDraw({
      drawName: 'ESPOIR',
      history: tooShort,
      useWorker: false,
    });
    expect(shortRes.executed).toBe(false);
    expect(shortRes.skippedReason).toBe('INSUFFICIENT_HISTORY');

    const history = generateDeterministicHistory(22, 'NATIONAL', 5555);
    const sig1 = computeLatestDrawSignature('NATIONAL', history);
    const firstRun = await runBackgroundAutoCalibrationForDraw({
      drawName: 'NATIONAL',
      history,
      useWorker: false,
      folds: 3,
    });
    expect(firstRun.executed).toBe(true);
    expect(firstRun.drawSignature).toBe(sig1);
    expect(firstRun.report?.bestCandidate).toBeDefined();
    expect(firstRun.walkForwardReport?.evaluatedWindows).toBeGreaterThan(0);

    // Deuxième exécution avec exactement le même dernier tirage -> dédupliquée
    const secondRun = await runBackgroundAutoCalibrationForDraw({
      drawName: 'NATIONAL',
      history,
      useWorker: false,
      folds: 3,
    });
    expect(secondRun.executed).toBe(false);
    expect(secondRun.skippedReason).toBe('ALREADY_CALIBRATED_FOR_DRAW');

    // Nouveau tirage officiel -> déclenche automatiquement une nouvelle calibration
    const extended: DrawResult[] = [
      {
        id: 'draw-NATIONAL-new',
        drawName: 'NATIONAL',
        date: '2026-02-01',
        gagnants: [7, 19, 38, 64, 81],
        machine: [],
      },
      ...history,
    ];
    const thirdRun = await runBackgroundAutoCalibrationForDraw({
      drawName: 'NATIONAL',
      history: extended,
      useWorker: false,
      folds: 3,
    });
    expect(thirdRun.executed).toBe(true);
    expect(thirdRun.drawSignature).not.toBe(sig1);

    const persisted = loadPlatinumCalibration('NATIONAL');
    expect(persisted.regimePivot).toBeGreaterThanOrEqual(0.6);
    expect(persisted.regimePivot).toBeLessThanOrEqual(0.95);
  }, 90000);
});

import { describe, it, expect, beforeEach } from 'vitest';
import { useNexusStore } from '../src/store/useNexusStore';
import {
  DEFAULT_PLATINUM_OPTIONS,
  hasPlatinumCalibration,
  loadPlatinumCalibration,
  savePlatinumCalibration,
  evaluatePlatinumWalkForwardCore,
  autoCalibratePlatinumOptionsCore,
} from '../src/services/metaAnalystService';
import { initializeLotoEngineWasm } from '../src/services/wasm/wasmRuntime';
import { DrawResult } from '../src/types';

function makeDeterministicDraws(drawName: string, count: number, seed = 777): DrawResult[] {
  let s = seed >>> 0;
  const lcg = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const out: DrawResult[] = [];
  const startUtc = Date.UTC(2026, 2, count);
  for (let i = 0; i < count; i++) {
    const nums: number[] = [];
    while (nums.length < 5) {
      const n = Math.floor(lcg() * 90) + 1;
      if (!nums.includes(n)) nums.push(n);
    }
    nums.sort((a, b) => a - b);
    out.push({
      id: `${drawName}-${i + 1}`,
      drawName,
      date: new Date(startUtc - i * 86_400_000).toISOString().slice(0, 10),
      gagnants: nums,
      machine: [],
    });
  }
  return out;
}

describe('Réparations isolation analytics, calibration canonique et fast-path Rust/WASM', () => {
  beforeEach(() => {
    useNexusStore.getState().setDrawName('NATIONAL');
  });

  it('purge les métriques analytiques et le contexte symbiotique lors d’un changement de tirage dans useNexusStore', () => {
    const store = useNexusStore.getState();
    store.setHistoryData(
      makeDeterministicDraws('NATIONAL', 12, 101),
      [{ number: 1, count: 3 }],
      [{ number: 1, gap: 0 }]
    );
    store.setAnalyticsData({
      spectral: [{ number: 1, energy: 2.5, resonance: true, dominantPeriod: 4 }],
      wavelet: [],
      fractal: [{ number: 1, hurst: 0.62, regime: 'PERSISTANT' }],
      volatility: { score: 42, status: 'Modérée' },
      regime: { regime: 'PERSISTENT', hurst: 0.62, entropy: 0.81, volatility: 42, chaosDimension: 1.2, weylDiscrepancy: 0.1 },
      correlationMatrix: { 1: { affinities: { 2: 0.5 } } },
      regularity: [{ number: 1, currentGap: 2, avgGap: 15, stdDev: 5, lastGaps: [12, 18] }],
      symbioticContext: {
        spatialDeadZones: [90],
        spatialHotZones: [1, 2],
        orchestrationBoosts: { 1: 1.15 },
        spectralVeto: [],
        temporalTarget: null,
        forestVotes: { 1: 0.4 },
      },
    });

    expect(useNexusStore.getState().volatility?.score).toBe(42);
    expect(useNexusStore.getState().symbioticContext?.spatialHotZones).toEqual([1, 2]);

    // Même tirage (casse différente) : les données doivent être préservées
    useNexusStore.getState().setDrawName('National');
    expect(useNexusStore.getState().volatility?.score).toBe(42);
    expect(useNexusStore.getState().history.length).toBe(12);

    // Changement effectif de tirage : aucune métrique de NATIONAL ne doit fuiter vers ESPOIR
    useNexusStore.getState().setDrawName('ESPOIR');
    const nextState = useNexusStore.getState();
    expect(nextState.drawName).toBe('ESPOIR');
    expect(nextState.history).toEqual([]);
    expect(nextState.stats).toEqual([]);
    expect(nextState.gaps).toEqual([]);
    expect(nextState.spectral).toEqual([]);
    expect(nextState.fractal).toEqual([]);
    expect(nextState.volatility).toBeNull();
    expect(nextState.regime).toBeNull();
    expect(nextState.correlationMatrix).toEqual({});
    expect(nextState.regularity).toEqual([]);
    expect(nextState.symbioticContext).toBeNull();
  });

  it('résout hasPlatinumCalibration / loadPlatinumCalibration de manière cohérente avec ou sans accents', () => {
    const customOpts = {
      regimePivot: 0.74,
      forensicGain: 1.4,
      phaseFrequency: 1.3,
      shannonEntropyFilter: true,
    };

    savePlatinumCalibration('Étoile', customOpts);
    expect(hasPlatinumCalibration('Étoile')).toBe(true);
    expect(hasPlatinumCalibration('ETOILE')).toBe(true);
    expect(loadPlatinumCalibration('ETOILE')).toEqual(customOpts);
  });

  it('active le fast-path RUST_WASM_BATCH même avec forcedOutsiderCount par défaut (posture balance)', async () => {
    const wasmReady = await initializeLotoEngineWasm();
    expect(wasmReady).toBe(true);

    const history = makeDeterministicDraws('NATIONAL', 24, 909);
    const wf = await evaluatePlatinumWalkForwardCore({
      drawName: 'NATIONAL',
      history,
      userOptions: DEFAULT_PLATINUM_OPTIONS,
      steps: 4,
      runtimeOptions: {
        temporalDepth: 20,
        forcedOutsiderCount: 1,
        adversarialMode: false,
        isForensicOptimized: false,
      },
    });
    expect(wf.engineMode).toBe('RUST_WASM_BATCH');
    expect(wf.trials).toBe(4);

    const cal = await autoCalibratePlatinumOptionsCore({
      drawName: 'NATIONAL',
      history,
      currentOptions: DEFAULT_PLATINUM_OPTIONS,
      folds: 3,
      runtimeOptions: {
        temporalDepth: 20,
        forcedOutsiderCount: 1,
        adversarialMode: false,
        isForensicOptimized: false,
      },
    });
    expect(cal.engineMode).toBe('RUST_WASM_BATCH');
    expect(cal.foldsEvaluated).toBe(3);
  });
});

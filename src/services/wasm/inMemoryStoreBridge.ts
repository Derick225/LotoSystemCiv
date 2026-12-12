/**
 * PONT IN-MEMORY DRAW STORE (RUST / WASM + FALLBACK DÉTERMINISTE)
 * Maintient l'historique complet en RAM contiguë avec masques u128 et dénombrement en O(1).
 */
import { logger } from '../../utils/logger';
import {
  resolveCanonicalOfficialDrawName,
  isDrawWithoutMachine,
  getDrawFullTimestamp,
} from '../../config/networks';
import {
  getWasmModuleInstance,
  isLotoEngineWasmReady,
  recordWasmFallback,
} from './wasmRuntime';

let wasmStoreInstance: any = null;

const toCanonicalStoreKey = (drawName?: string | null): string => {
  const raw = String(drawName || '').trim();
  if (!raw) return 'GLOBAL';
  return (resolveCanonicalOfficialDrawName(raw) ?? raw).toUpperCase();
};

export interface FallbackDraw {
  timestamp: number;
  winners: number[];
  machine: number[];
  mask: bigint;
}

export interface FallbackTimeline {
  history: FallbackDraw[];
  frequencies: Int32Array;
  currentGaps: Int32Array;
  maxGaps: Int32Array;
  seenDraws: Set<string>;
}

const fallbackStoreTimelines = new Map<string, FallbackTimeline>();

export function getFallbackTimeline(normName: string): FallbackTimeline | undefined {
  return fallbackStoreTimelines.get(toCanonicalStoreKey(normName));
}

export function getOrCreateNativeStoreInstance(): any {
  const StoreCtor = getWasmModuleInstance()?.InMemoryDrawStore as (new () => any) | undefined;
  if (isLotoEngineWasmReady() && StoreCtor) {
    if (!wasmStoreInstance) {
      try {
        wasmStoreInstance = new StoreCtor();
      } catch (e) {
        logger.error(
          { error: e instanceof Error ? e.message : String(e) },
          '[LOTO-ENGINE] Erreur instanciation InMemoryDrawStore WASM',
        );
      }
    }
    return wasmStoreInstance;
  }
  return null;
}

export function clearStoreTimeline(drawName: string): void {
  const normName = toCanonicalStoreKey(drawName);
  const store = getOrCreateNativeStoreInstance();
  if (store && typeof store.clear_draw === 'function') {
    try {
      store.clear_draw(normName);
    } catch {}
  }
  fallbackStoreTimelines.delete(normName);
}

export function clearAndReloadStore(jsonPayload: string, drawName: string): number {
  clearStoreTimeline(drawName);
  return bootstrapStoreFromJson(jsonPayload);
}

export function bootstrapStoreFromJson(jsonPayload: string): number {
  const store = getOrCreateNativeStoreInstance();
  if (store && typeof store.bootstrap_json === 'function') {
    try {
      return store.bootstrap_json(jsonPayload);
    } catch (e) {
      recordWasmFallback('bootstrap_json', e);
    }
  }

  // Fallback déterministe JS pur
  try {
    const rawList = JSON.parse(jsonPayload);
    if (!Array.isArray(rawList)) return 0;

    let count = 0;
    for (const raw of rawList) {
      if (!raw || !Array.isArray(raw.gagnants) || raw.gagnants.length < 5) continue;
      const rawDrawName = String(raw.tirage || raw.draw_name || 'GLOBAL').trim();
      const canonicalDraw = resolveCanonicalOfficialDrawName(rawDrawName) ?? rawDrawName;
      const normKey = toCanonicalStoreKey(canonicalDraw);

      let tsSec = 0;
      if (typeof raw.timestamp === 'number' && Number.isFinite(raw.timestamp)) {
        tsSec = raw.timestamp > 10_000_000_000 ? Math.floor(raw.timestamp / 1000) : Math.floor(raw.timestamp);
      } else if (typeof raw.date === 'string' && raw.date.trim()) {
        tsSec = Math.floor(getDrawFullTimestamp(raw.date, canonicalDraw) / 1000);
      }

      const cleanMachine =
        !isDrawWithoutMachine(canonicalDraw) && Array.isArray(raw.machine)
          ? raw.machine.slice(0, 5)
          : [];

      const inserted = appendSingleDrawToStore(
        normKey,
        tsSec,
        raw.gagnants.slice(0, 5),
        cleanMachine
      );
      if (inserted) count++;
    }
    return count;
  } catch (err) {
    logger.error(
      { error: err instanceof Error ? err.message : String(err) },
      '[LOTO-ENGINE] Erreur bootstrap fallback JSON',
    );
    return 0;
  }
}

export function appendSingleDrawToStore(
  drawName: string,
  timestamp: number,
  winners: number[],
  machine: number[] = []
): boolean {
  const normName = toCanonicalStoreKey(drawName);
  const effectiveMachine = isDrawWithoutMachine(normName) ? [] : machine;
  // Normalisation stricte de l'horodatage en secondes POSIX
  const tsSec = timestamp > 10_000_000_000 ? Math.floor(timestamp / 1000) : Math.floor(timestamp);

  const store = getOrCreateNativeStoreInstance();
  if (store && typeof store.append_single_draw === 'function') {
    try {
      return store.append_single_draw(
        normName,
        BigInt(tsSec || 0),
        new Uint8Array(winners.slice(0, 5)),
        new Uint8Array(effectiveMachine.slice(0, 5))
      );
    } catch (e) {
      recordWasmFallback('append_single_draw', e);
    }
  }

  // Fallback Store
  let timeline = fallbackStoreTimelines.get(normName);
  if (!timeline) {
    timeline = {
      history: [],
      frequencies: new Int32Array(91),
      currentGaps: new Int32Array(91),
      maxGaps: new Int32Array(91),
      seenDraws: new Set<string>(),
    };
    fallbackStoreTimelines.set(normName, timeline);
  }

  let mask = 0n;
  for (const w of winners) {
    if (w >= 1 && w <= 90) {
      mask |= 1n << BigInt(w);
    }
  }

  // Dédoublonnage strict par clé composite déterministe
  const compositeKey = `${tsSec}_${mask.toString()}`;
  if (timeline.seenDraws.has(compositeKey)) {
    return false; // Idempotence garantie : déjà présent, no-op
  }
  timeline.seenDraws.add(compositeKey);

  timeline.history.push({
    timestamp: tsSec,
    winners: [...winners].sort((a, b) => a - b),
    machine: [...effectiveMachine].sort((a, b) => a - b),
    mask,
  });

  // Mise à jour continue O(1) des fréquences et des retards
  for (let n = 1; n <= 90; n++) {
    const isWinner = (mask & (1n << BigInt(n))) !== 0n;
    if (isWinner) {
      timeline.frequencies[n]++;
      if (timeline.currentGaps[n] > timeline.maxGaps[n]) {
        timeline.maxGaps[n] = timeline.currentGaps[n];
      }
      timeline.currentGaps[n] = 0;
    } else {
      timeline.currentGaps[n]++;
    }
  }

  return true;
}

export function getStoreFrequencies(drawName: string): Int32Array {
  const normName = toCanonicalStoreKey(drawName);
  const store = getOrCreateNativeStoreInstance();
  if (store && typeof store.get_frequencies === 'function') {
    try {
      const freqs = store.get_frequencies(normName);
      if (freqs && freqs.length > 0) return new Int32Array(freqs);
    } catch (e) {
      recordWasmFallback('get_frequencies', e);
    }
  }

  const timeline = fallbackStoreTimelines.get(normName);
  if (timeline) {
    return new Int32Array(timeline.frequencies);
  }
  return new Int32Array(91);
}

export function getStoreCurrentGaps(drawName: string): Int32Array {
  const normName = toCanonicalStoreKey(drawName);
  const store = getOrCreateNativeStoreInstance();
  if (store && typeof store.get_current_gaps === 'function') {
    try {
      const gaps = store.get_current_gaps(normName);
      if (gaps && gaps.length > 0) return new Int32Array(gaps);
    } catch (e) {
      recordWasmFallback('get_current_gaps', e);
    }
  }

  const timeline = fallbackStoreTimelines.get(normName);
  if (timeline) {
    return new Int32Array(timeline.currentGaps);
  }
  return new Int32Array(91);
}

export function getStoreDrawCount(drawName: string): number {
  const normName = toCanonicalStoreKey(drawName);
  const store = getOrCreateNativeStoreInstance();
  if (store && typeof store.get_draw_count === 'function') {
    try {
      return store.get_draw_count(normName);
    } catch {
      // Basculer vers fallback
    }
  }

  const timeline = fallbackStoreTimelines.get(normName);
  return timeline ? timeline.history.length : 0;
}

export interface StoreTelemetry {
  drawName: string;
  drawCount: number;
  isWasmNative: boolean;
  mode: 'RUST_WASM' | 'SIMD_FALLBACK';
  estimatedMemoryBytes: number;
  frequencyCheckSum: number;
}

export function getStoreTelemetry(drawName: string): StoreTelemetry {
  const normName = toCanonicalStoreKey(drawName);
  const count = getStoreDrawCount(normName);
  const freqs = getStoreFrequencies(normName);
  let checkSum = 0;
  for (let i = 1; i <= 90; i++) {
    checkSum += freqs[i];
  }
  const isWasm = isLotoEngineWasmReady();
  const bytesPerDraw = 48;
  const fixedTableBytes = 91 * 4 * 3;
  const estimatedMemoryBytes = fixedTableBytes + (count * bytesPerDraw);

  return {
    drawName: normName,
    drawCount: count,
    isWasmNative: isWasm,
    mode: isWasm ? 'RUST_WASM' : 'SIMD_FALLBACK',
    estimatedMemoryBytes,
    frequencyCheckSum: checkSum,
  };
}

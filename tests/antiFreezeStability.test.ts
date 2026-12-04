import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { DrawResult } from '../src/types';

vi.mock('../src/services/lotteryService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/lotteryService')>();
  return {
    ...actual,
    fetchResults: vi.fn(),
    syncHistoryToRustStore: vi.fn(),
  };
});

vi.mock('../src/services/prediction/weightsManager', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/prediction/weightsManager')>();
  return {
    ...actual,
    getAlgoWeights: vi.fn().mockResolvedValue({}),
  };
});

const buildSampleHistory = (count: number, drawName = 'NATIONAL'): DrawResult[] => {
  const rows: DrawResult[] = [];
  for (let i = 0; i < count; i++) {
    rows.push({
      id: `${drawName}-${i}`,
      drawName,
      date: `${String((i % 28) + 1).padStart(2, '0')}/01/2025`,
      gagnants: [
        ((i * 3) % 90) + 1,
        ((i * 3 + 7) % 90) + 1,
        ((i * 3 + 19) % 90) + 1,
        ((i * 3 + 31) % 90) + 1,
        ((i * 3 + 47) % 90) + 1,
      ],
      machine: [],
    });
  }
  return rows;
};

describe('Anti-Freeze Worker & Store Concurrency Hardening', () => {
  const originalWorker = globalThis.Worker;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.Worker = originalWorker;
  });

  it('epigenomeWalkForwardLauncher falls back cleanly if Worker.postMessage throws', async () => {
    const terminatedSpy = vi.fn();
    globalThis.Worker = class ThrowingPostWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: Event) => void) | null = null;
      onmessageerror: ((e: MessageEvent) => void) | null = null;
      postMessage() {
        throw new Error('DataCloneError mock');
      }
      terminate() {
        terminatedSpy();
      }
    } as unknown as typeof Worker;

    const { evaluateDnaGeneSequencerWalkForwardAsync } = await import(
      '../src/services/prediction/epigenomeWalkForwardLauncher'
    );
    const { getDefaultWeights } = await import('../src/services/prediction/weightsManager');

    const history = buildSampleHistory(16, 'NATIONAL');
    const result = await evaluateDnaGeneSequencerWalkForwardAsync({
      drawName: 'NATIONAL',
      history,
      currentWeights: getDefaultWeights(),
      forensicReports: [],
      autopsyReports: [],
      dnaLineage: [],
      maxSteps: 4,
    });

    expect(terminatedSpy).toHaveBeenCalledTimes(1);
    expect(result).toBeDefined();
    expect(typeof result.verdict).toBe('string');
  });

  it('runNeuralSelfOptimizationAsync falls back cleanly if Worker.postMessage throws', async () => {
    const terminatedSpy = vi.fn();
    globalThis.Worker = class ThrowingPostWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: Event) => void) | null = null;
      onmessageerror: ((e: MessageEvent) => void) | null = null;
      postMessage() {
        throw new Error('Clone throw mock');
      }
      terminate() {
        terminatedSpy();
      }
    } as unknown as typeof Worker;

    const { runNeuralSelfOptimizationAsync } = await import(
      '../src/services/prediction/neuralSelfOptimizationService'
    );
    const { getDefaultWeights } = await import('../src/services/prediction/weightsManager');

    const history = buildSampleHistory(18, 'MONDAY SPECIAL');
    const res = await runNeuralSelfOptimizationAsync(
      'MONDAY SPECIAL',
      history,
      getDefaultWeights(),
      { epochs: 2 }
    );

    expect(terminatedSpy).toHaveBeenCalledTimes(1);
    expect(res).toBeDefined();
    expect(res.optimizedWeights).toBeDefined();
  });

  it('trainingWorkers settles cleanly without hanging when postMessage throws or times out', async () => {
    const terminatedSpy = vi.fn();
    globalThis.Worker = class StallingOrThrowingWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: Event) => void) | null = null;
      onmessageerror: ((e: MessageEvent) => void) | null = null;
      postMessage() {
        throw new Error('Transferable failure');
      }
      terminate() {
        terminatedSpy();
      }
    } as unknown as typeof Worker;

    const { runForensicWorker, runBacktestWorker } = await import(
      '../src/services/training/trainingWorkers'
    );
    const history = buildSampleHistory(12, 'REVEIL');

    const forensicRes = await runForensicWorker('REVEIL', [1, 2, 3, 4, 5], history, 50);
    expect(forensicRes.id).toContain('error-post-REVEIL');

    await expect(
      runBacktestWorker('REVEIL', history, 5, undefined, undefined, true, undefined, 50)
    ).rejects.toThrow(/Transferable failure/);

    expect(terminatedSpy).toHaveBeenCalledTimes(2);
  });

  it('workerService falls back cleanly to main thread when Worker throws during dispatch', async () => {
    globalThis.Worker = class FailingWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: Event) => void) | null = null;
      postMessage() {
        throw new Error('Worker postMessage failure');
      }
      terminate() {}
    } as unknown as typeof Worker;

    const { workerService } = await import('../src/services/workerService');
    (workerService as any).localWorker = new globalThis.Worker('fake');
    (workerService as any).workerReady = true;

    const result = await workerService.runTask<number>(
      'PEARSON_CORRELATION_HPC',
      { x: [1, 2, 3, 4, 5], y: [2, 4, 6, 8, 10] },
      []
    );

    expect((workerService as any).callbacks.size).toBe(0);
    expect(typeof result === 'number' || result === null).toBe(true);
  });

  it('useNexusStore.refreshData ignores stale out-of-order responses from a previous draw', async () => {
    const { fetchResults } = await import('../src/services/lotteryService');
    const fetchMock = vi.mocked(fetchResults);

    let resolveSlowA!: (val: { data: DrawResult[] }) => void;
    let resolveFastB!: (val: { data: DrawResult[] }) => void;

    const histA = buildSampleHistory(8, 'MONDAY SPECIAL');
    const histB = buildSampleHistory(12, 'LUCKY TUESDAY');

    fetchMock
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveSlowA = res;
          }) as any
      )
      .mockImplementationOnce(
        () =>
          new Promise((res) => {
            resolveFastB = res;
          }) as any
      );

    const { useNexusStore } = await import('../src/store/useNexusStore');

    const pA = useNexusStore.getState().refreshData('MONDAY SPECIAL', false);
    const pB = useNexusStore.getState().refreshData('LUCKY TUESDAY', false);

    resolveFastB({ data: histB });
    await pB;

    expect(useNexusStore.getState().drawName).toBe('LUCKY TUESDAY');
    expect(useNexusStore.getState().history).toHaveLength(12);
    expect(useNexusStore.getState().loading).toBe(false);

    // Draw A resolves late: must NOT overwrite LUCKY TUESDAY history or loading
    resolveSlowA({ data: histA });
    await pA;

    expect(useNexusStore.getState().drawName).toBe('LUCKY TUESDAY');
    expect(useNexusStore.getState().history).toHaveLength(12);
    expect(useNexusStore.getState().history[0].drawName).toBe('LUCKY TUESDAY');
    expect(useNexusStore.getState().loading).toBe(false);
  });
});

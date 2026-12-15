import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { packHistory, unpackHistory } from '../src/services/workers/zeroCopy';
import { calculateCyclicPhaseProfileMatrix } from '../src/services/prediction/dynamicProfileMatrix';
import { evaluateAlgoEmpiricalProof } from '../src/services/prediction/weightsManager';
import { DrawResult } from '../src/types';

function makeDeterministicDraw(idx: number, drawName = 'La Matinale', withMachine = false): DrawResult {
  const base = (idx * 17) % 90;
  const nums = new Set<number>();
  let k = 0;
  while (nums.size < 5) {
    nums.add(((base + k * 19 + idx * 3) % 90) + 1);
    k++;
  }
  const gagnants = Array.from(nums).sort((a, b) => a - b);

  let machine: number[] | undefined;
  if (withMachine) {
    const mNums = new Set<number>();
    let mk = 0;
    while (mNums.size < 5) {
      mNums.add(((base + 41 + mk * 13 + idx * 5) % 90) + 1);
      mk++;
    }
    machine = Array.from(mNums).sort((a, b) => a - b);
  }

  return {
    id: `draw-${idx}`,
    drawName,
    date: `2026-01-${String((idx % 28) + 1).padStart(2, '0')}`,
    gagnants,
    ...(machine ? { machine } : {}),
  };
}

describe('Zero-Copy packHistory / unpackHistory & DynamicProfileMatrix parity', () => {
  it('preserves machine numbers on later draws even when history[0] has no machine numbers, without injecting zeroes', () => {
    const history: DrawResult[] = [
      { id: 'd0', drawName: 'La Matinale', date: '2026-02-02', gagnants: [3, 14, 27, 55, 88] },
      { id: 'd1', drawName: 'La Matinale', date: '2026-02-01', gagnants: [1, 9, 22, 44, 71], machine: [12, 34, 56, 78, 90] },
      { id: 'd2', drawName: 'La Matinale', date: '2026-01-31', gagnants: [5, 18, 33, 62, 81], machine: [] },
    ];

    const packed = packHistory(history);
    expect(packed.winningCount).toBe(5);
    expect(packed.totalCols).toBe(10);

    const unpacked = unpackHistory(
      packed.historyBuffer as ArrayBuffer,
      packed.drawCount,
      packed.winningCount,
      packed.totalCols,
      packed.dates,
      packed.drawNames,
      packed.ids
    );

    expect(unpacked).toHaveLength(3);
    expect(unpacked[0].gagnants).toEqual([3, 14, 27, 55, 88]);
    expect(unpacked[0].machine).toBeUndefined();
    expect(unpacked[1].gagnants).toEqual([1, 9, 22, 44, 71]);
    expect(unpacked[1].machine).toEqual([12, 34, 56, 78, 90]);
    expect(unpacked[2].machine).toBeUndefined();
  });

  it('calculateCyclicPhaseProfileMatrix produces identical results with precomputedProofMap', () => {
    const history: DrawResult[] = Array.from({ length: 48 }, (_, i) =>
      makeDeterministicDraw(i, 'La Matinale', i % 2 === 1)
    );

    const directMatrix = calculateCyclicPhaseProfileMatrix(history, undefined, undefined, 'La Matinale');
    const precomputedProof = evaluateAlgoEmpiricalProof('La Matinale', history);
    const precomputedMatrix = calculateCyclicPhaseProfileMatrix(history, undefined, precomputedProof, 'La Matinale');

    expect(precomputedMatrix.phase).toBe(directMatrix.phase);
    expect(precomputedMatrix.phaseLabel).toBe(directMatrix.phaseLabel);
    expect(precomputedMatrix.dominantMacroFamily).toBe(directMatrix.dominantMacroFamily);
    expect(precomputedMatrix.algoWeightModifiers).toEqual(directMatrix.algoWeightModifiers);
    expect(precomputedMatrix.confidenceModulator).toBe(directMatrix.confidenceModulator);
  });
});

describe('Prediction Web Worker heartbeat & multi-task timeout cleanup', () => {
  const originalWorker = globalThis.Worker;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalWorker === undefined) {
      delete (globalThis as Record<string, unknown>).Worker;
    } else {
      globalThis.Worker = originalWorker;
    }
    vi.restoreAllMocks();
  });

  it('refreshes inactivity timeout on isProgress heartbeats and rejects all concurrent tasks when worker stalls', async () => {
    const createdWorkers: Array<{
      onmessage: ((e: MessageEvent) => void) | null;
      onerror: ((e: Event) => void) | null;
      postMessage: ReturnType<typeof vi.fn>;
      terminate: ReturnType<typeof vi.fn>;
    }> = [];

    (globalThis as Record<string, unknown>).Worker = function MockWorker() {
      return {};
    };

    vi.doMock('../src/services/workers/predictionWorkerFactory', () => ({
      createPredictionWorker: () => {
        const w = {
          onmessage: null as ((e: MessageEvent) => void) | null,
          onerror: null as ((e: Event) => void) | null,
          postMessage: vi.fn(),
          terminate: vi.fn(),
        };
        createdWorkers.push(w);
        return w as unknown as Worker;
      },
    }));

    const orchestratorCore = await import('../src/services/prediction/predictionOrchestratorCore');
    const fallbackSpy = vi
      .spyOn(orchestratorCore, 'runLocalSimplifiedPipeline')
      .mockRejectedValue(new Error('FALLBACK_STOPPED_FOR_TEST'));

    const { generateMasterPrediction } = await import('../src/services/prediction/predictionOrchestrator');
    const { DEFAULT_ALGO_WEIGHTS } = await import('../src/shared/prediction.types');

    const history1 = Array.from({ length: 20 }, (_, i) => makeDeterministicDraw(i, 'La Matinale'));
    const progressEvents: number[] = [];

    // 1. Heartbeat test: 20 draws => inactivity timeout = 32_000 ms. Send heartbeats at 20s and 40s, then succeed at 55s.
    const p1 = generateMasterPrediction(
      'La Matinale',
      history1,
      20,
      { ...DEFAULT_ALGO_WEIGHTS },
      undefined,
      undefined,
      false,
      false,
      null,
      false,
      (p) => progressEvents.push(p)
    );

    // Flush main-thread Promise.all preloading
    await vi.advanceTimersByTimeAsync(10);
    expect(createdWorkers).toHaveLength(1);
    const worker1 = createdWorkers[0];
    expect(worker1.postMessage).toHaveBeenCalledTimes(1);
    const task1Payload = worker1.postMessage.mock.calls[0][0] as { taskId: string };

    await vi.advanceTimersByTimeAsync(20000);
    worker1.onmessage?.({
      data: { taskId: task1Payload.taskId, isProgress: true, progress: 50, message: 'heartbeat 1' },
    } as MessageEvent);

    await vi.advanceTimersByTimeAsync(20000);
    expect(worker1.terminate).not.toHaveBeenCalled();
    worker1.onmessage?.({
      data: { taskId: task1Payload.taskId, isProgress: true, progress: 80, message: 'heartbeat 2' },
    } as MessageEvent);

    await vi.advanceTimersByTimeAsync(15000);
    expect(worker1.terminate).not.toHaveBeenCalled();

    const mockPred = {
      id: 'pred-ok',
      drawName: 'La Matinale',
      date: '2026-02-03',
      suggestedNumbers: [1, 2, 3, 4, 5],
      confidence: 80,
      modelUsed: 'Local Complet (Worker)',
    };
    worker1.onmessage?.({
      data: { taskId: task1Payload.taskId, success: true, result: mockPred },
    } as MessageEvent);

    const res1 = await p1;
    expect(res1.suggestedNumbers).toEqual([1, 2, 3, 4, 5]);
    expect(progressEvents).toContain(50);
    expect(progressEvents).toContain(80);
    expect(fallbackSpy).not.toHaveBeenCalled();

    // 2. Concurrent tasks stall test: start 2 tasks on the same worker, let timeout fire, verify BOTH unblock & terminate is called.
    const historyA = Array.from({ length: 20 }, (_, i) => makeDeterministicDraw(i + 5, 'Reveil'));
    const historyB = Array.from({ length: 20 }, (_, i) => makeDeterministicDraw(i + 9, 'Etoile'));

    const pA = generateMasterPrediction('Reveil', historyA, 20, { ...DEFAULT_ALGO_WEIGHTS });
    const pB = generateMasterPrediction('Etoile', historyB, 20, { ...DEFAULT_ALGO_WEIGHTS });

    await vi.advanceTimersByTimeAsync(10);
    expect(worker1.postMessage).toHaveBeenCalledTimes(3);

    // Advance past 32s inactivity window without any heartbeats
    await vi.advanceTimersByTimeAsync(33000);

    const [outA, outB] = await Promise.all([pA, pB]);
    expect(worker1.terminate).toHaveBeenCalledTimes(1);
    expect(fallbackSpy).toHaveBeenCalledTimes(2);
    expect(outA.suggestedNumbers).toHaveLength(5);
    expect(outB.suggestedNumbers).toHaveLength(5);
  });
});

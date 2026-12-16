import { describe, it, expect } from 'vitest';
import {
  computeCooccurrenceTensorHpc,
  computeCrossHawkesKernelHpc,
  computeRobustHurstHpc,
} from '../src/services/wasm/lotoEngineBridge';

describe('Vérification & Validation des noyaux mathématiques HPC', () => {
  const mockPairedPairs = [
    { predWinners: [5, 12, 28, 45, 78], targetWinners: [12, 33, 45, 60, 89] },
    { predWinners: [10, 20, 30, 40, 50], targetWinners: [10, 22, 33, 44, 55] },
    { predWinners: [1, 2, 3, 4, 5], targetWinners: [2, 14, 25, 36, 47] },
    { predWinners: [7, 17, 27, 37, 47], targetWinners: [8, 18, 28, 38, 48] },
    { predWinners: [9, 19, 29, 39, 49], targetWinners: [9, 19, 30, 40, 50] },
    { predWinners: [15, 25, 35, 45, 55], targetWinners: [16, 26, 36, 46, 56] },
    { predWinners: [3, 13, 23, 33, 43], targetWinners: [4, 14, 24, 34, 44] },
  ];

  it('Recommandation 1 : Accélération WASM pour le tenseur de cooccurrences', () => {
    const numDraws = mockPairedPairs.length;
    const predFlat = new Int32Array(numDraws * 5);
    const targetFlat = new Int32Array(numDraws * 5);
    for (let d = 0; d < numDraws; d++) {
      for (let c = 0; c < 5; c++) {
        predFlat[d * 5 + c] = mockPairedPairs[d].predWinners[c];
        targetFlat[d * 5 + c] = mockPairedPairs[d].targetWinners[c];
      }
    }

    const tensorRes = computeCooccurrenceTensorHpc(
      predFlat,
      targetFlat,
      numDraws,
      5,
      [5, 12, 28, 45, 78]
    );

    expect(tensorRes.targetPairHits.length).toBe(4005);
    expect(tensorRes.conditionedPairHits.length).toBe(4005);
    expect(tensorRes.dyadMatrix.length).toBe(91 * 91);
    expect(tensorRes.totalPairsEvaluated).toBeGreaterThan(0);
  });

  it('Recommandation 2 : Expansion rémanente continue du Noyau de Hawkes via Hurst', () => {
    const persistentSignal = new Float64Array([1, 2, 4, 7, 11, 16, 22, 29, 37, 46]);
    const hurst = computeRobustHurstHpc(persistentSignal);
    expect(hurst).toBeGreaterThan(0);
    expect(hurst).toBeLessThan(1.0);

    const predDraws = new Int32Array([5, 12, 28, 45, 78, 10, 20, 30, 40, 50]);
    const baseline = new Float64Array(91).fill(1 / 90);
    const coupling = new Float64Array(91 * 91);
    coupling[5 * 91 + 12] = 0.6;

    const slowDecay = computeCrossHawkesKernelHpc({
      predOccurrences: predDraws,
      lagCount: 2,
      winCols: 5,
      targetBaseline: baseline,
      couplingMatrix: coupling,
      betaDecay: 0.1,
    });
    const fastDecay = computeCrossHawkesKernelHpc({
      predOccurrences: predDraws,
      lagCount: 2,
      winCols: 5,
      targetBaseline: baseline,
      couplingMatrix: coupling,
      betaDecay: 0.6,
    });

    expect(slowDecay.total_energy).toBeGreaterThan(0);
    expect(fastDecay.total_energy).toBeGreaterThan(0);
  });
});

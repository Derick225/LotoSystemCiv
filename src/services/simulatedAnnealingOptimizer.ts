import { fetchResults } from './lotteryService';
import type { AlgoWeights } from '../types';
import { DEFAULT_ALGO_WEIGHTS } from '../shared/prediction.types';
import { calculateFractalIndex, calculateShannonEntropy } from './mathService'; 
import { purifyHistoryForDraw } from '../utils/arrayUtils'; 
import { packHistory } from './workers/zeroCopy'; 

export interface SimulatedAnnealingConfig {
    maxIterations: number;
    historyDepth: number;
}

export const runSimulatedAnnealingOptimization = async (
  drawName: string,
  baseWeights: AlgoWeights,
  options?: Partial<SimulatedAnnealingConfig>,
  onProgress?: (data: { progress: number; bestScore: number; currentScore: number; temperature: number }) => void
): Promise<{ bestWeights: AlgoWeights; improvement: number; finalScore: number; iterations: number }> => {
  const { data: rawHistory } = await fetchResults(drawName);  
  const fullHistory = purifyHistoryForDraw(drawName, rawHistory);
  
  if (fullHistory.length < 5) {
    throw new Error(`Historique insuffisant pour le recuit simulé (minimum absolu de 5 tirages requis).`);
  }

  // Garantie des 25 canaux algorithmiques actifs si incomplet
  const fullBaseWeights: AlgoWeights = { ...DEFAULT_ALGO_WEIGHTS, ...(baseWeights || {}) };

  // Métriques de régime stochastique déterministes
  const hurst = calculateFractalIndex(fullHistory);
  const entropy = calculateShannonEntropy(fullHistory.slice(0, Math.min(100, fullHistory.length))).normalized;

  const numWeights = Object.keys(fullBaseWeights).length;
  const maxIterations = options?.maxIterations || Math.max(80, Math.ceil(numWeights * Math.sqrt(fullHistory.length) * 1.2));
  const historyDepth = options?.historyDepth || Math.max(20, Math.floor(fullHistory.length * 0.5));

  const historyLite = fullHistory.map(h => ({ 
    gagnants: h.gagnants, 
    machine: h.machine || [] 
  }));

  return new Promise((resolve, reject) => {
    if (typeof Worker === 'undefined') {
      console.warn("Web Worker non disponible, fallback déterministe vers les poids de base.");
      resolve({ 
        bestWeights: baseWeights,
        improvement: 0,
        finalScore: 0,
        iterations: 0
      });
      return;
    }

    let worker: Worker;
    try {
      worker = new Worker(new URL('./workers/simulatedAnnealing.worker.ts?worker', import.meta.url), { type: 'module' });
    } catch (initErr) {
      reject(new Error(`Échec initialisation Worker de Recuit Simulé: ${initErr}`));
      return;
    }

    const timeoutMs = 45000;
    let settled = false;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = null;
      }
      try {
        worker.terminate();
      } catch {
        // Ignorer erreur terminaison
      }
    };

    const settleResolve = (val: { bestWeights: AlgoWeights; improvement: number; finalScore: number; iterations: number }) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const settleReject = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    timeoutTimer = setTimeout(() => {
      settleReject(new Error(`Simulated Annealing Worker Timeout (${timeoutMs}ms)`));
    }, timeoutMs);

    worker.onmessage = (e) => {
      if (settled) return;
      const { type, data, message } = e.data || {};
      if (type === 'progress') {
        if (onProgress) {
          onProgress({
            progress: data.progress,
            bestScore: data.bestScore,
            currentScore: data.currentScore,
            temperature: data.temperature
          });
        }
      } else if (type === 'result') {
        settleResolve({
          bestWeights: data.bestWeights,
          improvement: data.improvement,
          finalScore: data.bestScore,
          iterations: data.iterations
        });
      } else if (type === 'error') {
        settleReject(new Error(message || "Erreur inconnue dans le Simulated Annealing Worker"));
      }
    };

    worker.onerror = (err) => {
      settleReject(new Error(`Échec de l'exécution du Worker de Recuit Simulé: ${err?.message || "erreur worker"}`));
    };

    worker.onmessageerror = () => {
      settleReject(new Error("Erreur de désérialisation du Worker de Recuit Simulé"));
    };

    try {
      const packed = packHistory(historyLite);
      const transferList: Transferable[] = [];
      if (packed.historyBuffer && (typeof SharedArrayBuffer === 'undefined' || !(packed.historyBuffer instanceof SharedArrayBuffer))) {
        transferList.push(packed.historyBuffer);
      }
      worker.postMessage({ 
        type: 'start', 
        payload: { 
          drawName, 
          baseWeights: fullBaseWeights,
          config: {
            maxIterations,
            historyDepth
          },
          historyBuffer: packed.historyBuffer,
          drawCount: packed.drawCount,
          winningCount: packed.winningCount,
          totalCols: packed.totalCols,
          regimeMetrics: { hurst, entropy },
          timeSignature: `${drawName}_${fullHistory.length}`
        }
      }, transferList);
    } catch (postErr) {
      settleReject(new Error(`Échec d'envoi vers le Worker de Recuit Simulé: ${postErr instanceof Error ? postErr.message : String(postErr)}`));
    }
  });
};

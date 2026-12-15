import {
  runNeuralSelfOptimization,
  type NeuralHyperparameters,
  type NeuralEpochProgressCallback,
  type NeuralOptimizationResult,
} from './neuralSelfOptimizationCore';
import type { AlgoWeights, DrawResult } from '../../types';

export * from './neuralSelfOptimizationCore';

/**
 * Version asynchrone non-bloquante exécutée dans un Web Worker dédié (`neuralOptimization.worker.ts`)
 * lorsque `Worker` est disponible, avec repli déterministe direct en environnement Node/Vitest.
 */
export const runNeuralSelfOptimizationAsync = (
  drawName: string,
  history: DrawResult[],
  initialWeights: AlgoWeights,
  params: Partial<NeuralHyperparameters> = {},
  onEpochProgress?: NeuralEpochProgressCallback
): Promise<NeuralOptimizationResult> => {
  if (typeof Worker !== 'undefined') {
    return new Promise((resolve, reject) => {
      let worker: Worker | null = null;
      try {
        worker = new Worker(
          new URL('../workers/neuralOptimization.worker.ts', import.meta.url),
          { type: 'module' }
        );
      } catch {
        resolve(
          runNeuralSelfOptimization(
            drawName,
            history,
            initialWeights,
            params,
            onEpochProgress
          )
        );
        return;
      }

      worker.onmessage = (event: MessageEvent) => {
        const msg = event.data as
          | {
              type: 'EPOCH_PROGRESS';
              epoch: number;
              totalEpochs: number;
              currentLoss: number;
              currentAccDelta: number;
            }
          | { type: 'COMPLETE'; result: NeuralOptimizationResult }
          | { type: 'ERROR'; error: string };

        if (msg.type === 'EPOCH_PROGRESS') {
          if (onEpochProgress) {
            onEpochProgress(
              msg.epoch,
              msg.totalEpochs,
              msg.currentLoss,
              msg.currentAccDelta
            );
          }
          return;
        }

        if (msg.type === 'COMPLETE') {
          worker?.terminate();
          resolve(msg.result);
          return;
        }

        if (msg.type === 'ERROR') {
          worker?.terminate();
          reject(new Error(msg.error));
        }
      };

      worker.onerror = () => {
        worker?.terminate();
        resolve(
          runNeuralSelfOptimization(
            drawName,
            history,
            initialWeights,
            params,
            onEpochProgress
          )
        );
      };

      worker.postMessage({ drawName, history, initialWeights, params });
    });
  }

  const result = runNeuralSelfOptimization(
    drawName,
    history,
    initialWeights,
    params,
    onEpochProgress
  );
  return Promise.resolve(result);
};

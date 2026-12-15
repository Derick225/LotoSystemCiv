/**
 * Fabrique centralisée pour `prediction.worker.ts` afin d'éviter que Vite/Rollup
 * ne recompile plusieurs sous-graphes identiques lors du build de production.
 */
export function createPredictionWorker(): Worker {
  return new Worker(new URL('./prediction.worker.ts', import.meta.url), {
    type: 'module',
  });
}

import {
  evaluateDnaGeneSequencerWalkForwardCore,
  type DnaGeneWalkForwardInput,
  type DnaGeneWalkForwardResult,
} from './dnaGeneSequenceService';

/**
 * Lanceur non-bloquant dédié au Walk-Forward d'EpiGenome-SQ.
 * Isolé dans un module client séparé pour éviter toute boucle d'importation Worker sous Vite.
 */
export async function evaluateDnaGeneSequencerWalkForwardAsync(
  input: DnaGeneWalkForwardInput
): Promise<DnaGeneWalkForwardResult> {
  if (typeof Worker !== 'undefined' && input.useWorker !== false) {
    try {
      return await new Promise<DnaGeneWalkForwardResult>((resolve, reject) => {
        let worker: Worker | null = null;
        try {
          worker = new Worker(
            new URL('../workers/epigenomeWalkForward.worker.ts', import.meta.url),
            { type: 'module' }
          );
        } catch (err) {
          reject(err);
          return;
        }

        worker.onmessage = (
          event: MessageEvent<
            | { type: 'COMPLETE'; result: DnaGeneWalkForwardResult }
            | { type: 'ERROR'; error: string }
          >
        ) => {
          worker?.terminate();
          if (event.data.type === 'COMPLETE') {
            resolve(event.data.result);
          } else {
            reject(new Error(event.data.error));
          }
        };

        worker.onerror = (err) => {
          worker?.terminate();
          reject(err);
        };

        worker.postMessage({
          drawName: input.drawName,
          history: input.history,
          currentWeights: input.currentWeights,
          forensicReports: input.forensicReports,
          autopsyReports: input.autopsyReports,
          dnaLineage: input.dnaLineage,
          maxSteps: input.maxSteps,
        });
      });
    } catch {
      // Repli déterministe transparent si Worker indisponible
    }
  }

  return evaluateDnaGeneSequencerWalkForwardCore(input);
}

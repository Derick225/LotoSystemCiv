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
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;

        const cleanup = () => {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          try {
            worker?.terminate();
          } catch {
            // Ignorer erreur terminaison
          }
        };

        const settleResolve = (val: DnaGeneWalkForwardResult) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(val);
        };

        const settleReject = (err: unknown) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        };

        try {
          worker = new Worker(
            new URL('../workers/epigenomeWalkForward.worker.ts', import.meta.url),
            { type: 'module' }
          );
        } catch (err) {
          settleReject(err);
          return;
        }

        timer = setTimeout(() => {
          settleReject(new Error('Timeout Walk-Forward EpiGenome-SQ'));
        }, 45000);

        worker.onmessage = (
          event: MessageEvent<
            | { type: 'COMPLETE'; result: DnaGeneWalkForwardResult }
            | { type: 'ERROR'; error: string }
          >
        ) => {
          if (event.data?.type === 'COMPLETE') {
            settleResolve(event.data.result);
          } else {
            settleReject(new Error(event.data?.error || 'Erreur Walk-Forward Worker'));
          }
        };

        worker.onerror = (err) => {
          settleReject(err);
        };

        worker.onmessageerror = () => {
          settleReject(new Error('Erreur de désérialisation Walk-Forward Worker'));
        };

        try {
          worker.postMessage({
            drawName: input.drawName,
            history: input.history,
            currentWeights: input.currentWeights,
            forensicReports: input.forensicReports,
            autopsyReports: input.autopsyReports,
            dnaLineage: input.dnaLineage,
            maxSteps: input.maxSteps,
          });
        } catch (postErr) {
          settleReject(postErr);
        }
      });
    } catch {
      // Repli déterministe transparent si Worker indisponible ou bloqué
    }
  }

  return evaluateDnaGeneSequencerWalkForwardCore(input);
}

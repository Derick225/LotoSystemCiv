import {
  evaluateDnaGeneSequencerWalkForwardCore,
  type DnaGeneWalkForwardInput,
} from '../prediction/dnaGeneSequenceService';
import {
  initializeLotoEngineWasm,
  clearAndReloadStore,
} from '../wasm/lotoEngineBridge';

self.onmessage = async (event: MessageEvent<DnaGeneWalkForwardInput>) => {
  try {
    await initializeLotoEngineWasm().catch(() => false);
    if (Array.isArray(event.data?.history) && event.data.history.length > 0 && event.data.drawName) {
      try {
        clearAndReloadStore(
          JSON.stringify(
            event.data.history.map((d) => ({
              tirage: event.data.drawName,
              draw_name: event.data.drawName,
              date: d.date,
              gagnants: d.gagnants,
              machine: d.machine,
            }))
          ),
          event.data.drawName
        );
      } catch {
        // Fallback sans blocage si le store local est vide
      }
    }

    const result = await evaluateDnaGeneSequencerWalkForwardCore({
      ...event.data,
      useWorker: false,
    });
    self.postMessage({ type: 'COMPLETE', result });
  } catch (error) {
    self.postMessage({
      type: 'ERROR',
      error:
        error instanceof Error
          ? error.message
          : 'Unknown EpiGenome-SQ Walk-Forward Worker Error',
    });
  }
};

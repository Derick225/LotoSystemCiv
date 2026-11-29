import {
  evaluateDnaGeneSequencerWalkForwardCore,
  type DnaGeneWalkForwardInput,
} from '../prediction/dnaGeneSequenceService';

self.onmessage = async (event: MessageEvent<DnaGeneWalkForwardInput>) => {
  try {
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

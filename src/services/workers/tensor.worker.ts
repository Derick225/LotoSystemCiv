import { AlgoWeights } from '../../shared/prediction.types';
import { type TensorContext } from './sharedOptimizerCore';
import { runTensorEvolution, type TensorWorkerConfig } from './tensorOptimizer';

export {};

const ctx = self as unknown as Worker;

ctx.onmessage = (e) => {
  const { type, payload } = e.data;
  if (type === 'start') {
    const { tensors, baseWeights, config, timeSignature } = payload as {
      tensors: TensorContext[];
      baseWeights: AlgoWeights;
      config: TensorWorkerConfig;
      timeSignature: string;
    };

    const result = runTensorEvolution({
      tensors,
      baseWeights,
      config,
      timeSignature,
      onProgress: (progress) => {
        ctx.postMessage({
          type: 'progress',
          data: progress,
        });
      },
    });

    ctx.postMessage({
      type: 'result',
      data: {
        bestWeights: result.bestWeights,
        fitness: result.fitness,
      },
    });
  }
};

import { AlgoWeights, AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from '../../shared/prediction.types';
import { LCG } from '../../utils/mathUtils';
import { unpackHistory, computeAdaptiveCoeffs } from './zeroCopy';
import { drawHasMachineNumbers } from '../../config/networks';
import {
  buildMultiChannelTensorsFromHistory,
  evaluateWalkForwardTensorFitness,
  normalizeSimplexWeights,
  type TensorContext,
} from './sharedOptimizerCore';

export {};

interface BayesianWorkerConfig {
    initialSamples: number;
    bayesianIterations: number;
    gamma: number;
    historyDepth: number;
}

class MultivariateGaussianKDE {
    private keys: string[];
    private points: Record<string, number>[];
    private d: number;
    private mean: Float64Array;
    private L: Float64Array[]; 
    private logDetH: number; 
    private piTerm: number; 

    constructor(keys: string[], dataset: Record<string, number>[]) {
        this.keys = keys;
        this.points = dataset;
        this.d = keys.length;
        
        this.mean = new Float64Array(this.d);
        for (let i = 0; i < this.d; i++) {
            let sum = 0;
            for (const pt of dataset) {
                sum += pt[this.keys[i]] || 0;
            }
            this.mean[i] = sum / Math.max(1, dataset.length);
        }

        const cov = Array.from({ length: this.d }, () => new Float64Array(this.d));
        for (let i = 0; i < this.d; i++) {
            for (let j = 0; j < this.d; j++) {
                let sum = 0;
                for (const pt of dataset) {
                    const devI = (pt[this.keys[i]] || 0) - this.mean[i];
                    const devJ = (pt[this.keys[j]] || 0) - this.mean[j];
                    sum += devI * devJ;
                }
                cov[i][j] = sum / Math.max(1, dataset.length - 1);
            }
        }

        let diagSum = 0;
        for (let i = 0; i < this.d; i++) {
            diagSum += cov[i][i];
        }
        const avgVar = diagSum / Math.max(1, this.d);
        const lambda = Math.max(1e-5, (1.0 / (this.d + 1.0)) * avgVar);
        for (let i = 0; i < this.d; i++) {
            cov[i][i] += lambda;
        }

        const n = Math.max(1, dataset.length);
        const hScaling = Math.pow(n, -2 / (this.d + 4));
        const H = Array.from({ length: this.d }, () => new Float64Array(this.d));
        for (let i = 0; i < this.d; i++) {
            for (let j = 0; j < this.d; j++) {
                H[i][j] = hScaling * cov[i][j];
            }
        }

        this.L = Array.from({ length: this.d }, () => new Float64Array(this.d));
        for (let i = 0; i < this.d; i++) {
            for (let j = 0; j <= i; j++) {
                let sum = 0;
                for (let k = 0; k < j; k++) {
                    sum += this.L[i][k] * this.L[j][k];
                }

                if (i === j) {
                    this.L[i][j] = Math.sqrt(Math.max(1e-9, H[i][i] - sum));
                } else {
                    this.L[i][j] = (H[i][j] - sum) / this.L[j][j];
                }
            }
        }

        let logLiiSum = 0;
        for (let i = 0; i < this.d; i++) {
            logLiiSum += Math.log(this.L[i][i]);
        }
        this.logDetH = 2 * logLiiSum;
        this.piTerm = -(this.d / 2) * Math.log(2 * Math.PI);
    }

    public evaluate(x: Record<string, number>): number {
        let densitySum = 0;
        const n = Math.max(1, this.points.length);

        for (const pt of this.points) {
            const y = new Float64Array(this.d);
            for (let i = 0; i < this.d; i++) {
                y[i] = (x[this.keys[i]] || 0) - (pt[this.keys[i]] || 0);
            }

            const w = new Float64Array(this.d);
            for (let i = 0; i < this.d; i++) {
                let sum = 0;
                for (let j = 0; j < i; j++) {
                    sum += this.L[i][j] * w[j];
                }
                w[i] = (y[i] - sum) / this.L[i][i];
            }

            let mahalanobisSq = 0;
            for (let i = 0; i < this.d; i++) {
                mahalanobisSq += w[i] * w[i];
            }

            const logDensity = this.piTerm - 0.5 * this.logDetH - 0.5 * mahalanobisSq;
            densitySum += Math.exp(logDensity);
        }

        return Math.max(1e-15, densitySum / n);
    }

    public sample(prng: LCG): Record<string, number> {
        const idx = Math.floor(prng.next() * this.points.length);
        const center = this.points[idx];

        const z = new Float64Array(this.d);
        for (let i = 0; i < this.d; i += 2) {
            const [z0, z1] = this.boxMullerPair(prng);
            z[i] = z0;
            if (i + 1 < this.d) {
                z[i + 1] = z1;
            }
        }

        const sample: Record<string, number> = {};
        for (let i = 0; i < this.d; i++) {
            let offset = 0;
            for (let j = 0; j <= i; j++) {
                offset += this.L[i][j] * z[j];
            }
            sample[this.keys[i]] = Math.max(0, Math.min(1, (center[this.keys[i]] || 0) + offset));
        }

        return sample;
    }

    private boxMullerPair(prng: LCG): [number, number] {
        let u = 0, v = 0;
        while (u === 0) u = prng.next();
        while (v === 0) v = prng.next();
        const r = Math.sqrt(-2.0 * Math.log(u));
        const theta = 2.0 * Math.PI * v;
        return [r * Math.cos(theta), r * Math.sin(theta)];
    }
}

const ctx = self as unknown as Worker;

ctx.onmessage = async (e) => {
    try {
        const { type, payload } = e.data;
        
        if (type === 'start') {
            const {
                drawName,
                tensors,
                history,
                historyBuffer,
                drawCount,
                winningCount,
                totalCols,
                currentWeights,
                config,
                regimeMetrics,
                memoryObservations,
                timeSignature
            } = payload as {
                drawName?: string;
                tensors?: TensorContext[];
                history?: any[];
                historyBuffer?: ArrayBuffer;
                drawCount?: number;
                winningCount?: number;
                totalCols?: number;
                currentWeights: AlgoWeights;
                config: BayesianWorkerConfig;
                regimeMetrics?: { hurst?: number; entropy?: number };
                memoryObservations?: { weights: AlgoWeights; score: number }[];
                timeSignature: string;
            };
            const hist = historyBuffer ? unpackHistory(historyBuffer, drawCount, winningCount, totalCols) : (history ? unpackHistory(history) : []);
            const hasMachine = drawName
                ? drawHasMachineNumbers(drawName, hist)
                : hist.some((d) => Array.isArray(d.machine) && d.machine.length > 0);
            const forcedZeroKeys = new Set<string>(RETIRED_ALGO_WEIGHT_KEYS);
            if (!hasMachine) {
                forcedZeroKeys.add(AlgoKey.MACHINE_TRANSFER);
            }

            const hurst = Math.max(0.05, Math.min(0.95, regimeMetrics?.hurst ?? 0.5));
            const entropy = Math.max(0.05, Math.min(0.95, regimeMetrics?.entropy ?? 0.5));
            const sanitizedCurrentWeights = normalizeSimplexWeights(currentWeights, entropy, forcedZeroKeys);
            
            const activeTensors: TensorContext[] =
                tensors && tensors.length > 0
                    ? tensors
                    : buildMultiChannelTensorsFromHistory(hist, config.historyDepth || 40, hasMachine);
            const coeffs = computeAdaptiveCoeffs(activeTensors);
            const evaluateWeights = (w: AlgoWeights): number =>
                evaluateWalkForwardTensorFitness(w, activeTensors, coeffs, hurst, entropy);

            const prng = new LCG(`bayesian_${timeSignature}_${config.initialSamples}`);
            const typedConfig = config as BayesianWorkerConfig;
            const keys = Object.values(AlgoKey).filter(
                (k) => currentWeights[k as AlgoKey] !== undefined && !forcedZeroKeys.has(k)
            );
            
            let progressCount = 0;
            const totalSteps = typedConfig.initialSamples + typedConfig.bayesianIterations;
            
            const baselineScore = evaluateWeights(sanitizedCurrentWeights);
            
            const updateProgress = (best: number) => {
                progressCount++;
                ctx.postMessage({ type: 'progress', data: { gen: progressCount, progress: Math.round((progressCount / totalSteps) * 100), bestScore: best }});
            };

            const observations: { weights: AlgoWeights; score: number }[] = memoryObservations 
                ? memoryObservations.map(o => {
                    const sanitizedMemWeights = normalizeSimplexWeights(o.weights, entropy, forcedZeroKeys);
                    return {
                        weights: sanitizedMemWeights,
                        score: evaluateWeights(sanitizedMemWeights)
                    };
                })
                : [];
            
            const remainingInitialSamples = Math.max(0, typedConfig.initialSamples - observations.length);
            for (let i = 0; i < remainingInitialSamples; i++) {
                const randomWeights: AlgoWeights = {} as AlgoWeights;
                forcedZeroKeys.forEach((zk) => {
                    randomWeights[zk as AlgoKey] = 0;
                });
                for (const key of keys) {
                    const weight = sanitizedCurrentWeights[key as AlgoKey] || 0;
                    const replaceFactor = prng.next();
                    const scaleFactor = Math.cos(prng.next() * Math.PI / 2.0);
                    randomWeights[key as AlgoKey] = (weight * scaleFactor) * (1 - replaceFactor) + prng.next() * replaceFactor;
                }
                
                const normWeights = normalizeSimplexWeights(randomWeights, entropy, forcedZeroKeys);
                const score = evaluateWeights(normWeights);
                observations.push({ weights: normWeights, score });
                
                const currentBest = Math.max(...observations.map(o => o.score), baselineScore);
                updateProgress(currentBest);
            }

            // Quantile TPE borné strictement dans [0.1, 0.45] pour garantir goodObs >= 2 et badObs >= 2
            const safeGamma = Math.max(0.1, Math.min(0.45, typedConfig.gamma));

            for (let i = 0; i < typedConfig.bayesianIterations; i++) {
                observations.sort((a, b) => b.score - a.score);
                
                const maxSplit = Math.max(2, observations.length - 2);
                const splitIndex = Math.min(maxSplit, Math.max(2, Math.floor(observations.length * safeGamma)));
                const goodObs = observations.slice(0, splitIndex);
                const badObs = observations.slice(splitIndex);

                let bestCandidate: AlgoWeights | null = null;
                if (goodObs.length >= 2 && badObs.length >= 2) {
                    const goodKDE = new MultivariateGaussianKDE(keys as string[], goodObs.map(o => o.weights as Record<string, number>));
                    const badKDE = new MultivariateGaussianKDE(keys as string[], badObs.map(o => o.weights as Record<string, number>));

                    let maxRatio = -Infinity;
                    const numCandidates = Math.max(keys.length, Math.ceil(Math.sqrt(observations.length) * 4));
                    for (let c = 0; c < numCandidates; c++) {
                        const cand = goodKDE.sample(prng) as AlgoWeights;
                        const l_x = goodKDE.evaluate(cand as any);
                        const g_x = badKDE.evaluate(cand as any);
                        const ratioScore = Math.log((l_x + 1e-12) / (g_x + 1e-12));
                        if (ratioScore > maxRatio) {
                            maxRatio = ratioScore;
                            bestCandidate = cand;
                        }
                    }
                }

                if (bestCandidate) {
                    forcedZeroKeys.forEach((zk) => {
                        bestCandidate![zk as AlgoKey] = 0;
                    });
                    const normCandidate = normalizeSimplexWeights(bestCandidate, entropy, forcedZeroKeys);
                    const score = evaluateWeights(normCandidate);
                    observations.push({ weights: normCandidate, score });
                }
                
                const currentBest = Math.max(...observations.map(o => o.score), baselineScore);
                updateProgress(currentBest);
            }

            observations.sort((a, b) => b.score - a.score);
            const bestObs = observations[0];
            const improvement = bestObs ? bestObs.score - baselineScore : 0;

            ctx.postMessage({
                type: 'result',
                data: {
                    bestWeights: bestObs && improvement > 0 ? bestObs.weights : sanitizedCurrentWeights,
                    improvement,
                    finalScore: bestObs ? Math.max(bestObs.score, baselineScore) : baselineScore,
                    iterations: totalSteps,
                    observations
                }
            });
        }
    } catch (e: unknown) {
        ctx.postMessage({ type: 'error', message: (e instanceof Error ? e.message : String(e)) || 'Worker error' });
    }
};

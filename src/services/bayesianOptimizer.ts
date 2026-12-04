import { AlgoWeights } from '../shared/prediction.types';
import { fetchResults } from './lotteryService';
import { getAlgoWeights } from './prediction/predictionFacade';
import { calculateFractalIndex, calculateShannonEntropy } from './mathService';
import { getBayesianMemoryAsync, saveBayesianMemoryAsync } from './prediction/bayesianMemory';
import { purifyHistoryForDraw } from '../utils/arrayUtils';
import { packHistory } from './workers/zeroCopy';

export interface BayesianConfig {
    initialSamples: number;
    bayesianIterations: number;
    gamma: number;
    historyDepth: number;
}

export const runBayesianOptimization = async (
    drawName: string,
    options?: Partial<BayesianConfig>,
    onProgress?: (progress: number, bestScore: number) => void
): Promise<{ bestWeights: AlgoWeights; improvement: number; finalScore: number; iterations: number }> => {
    
    const { data: rawHistory } = await fetchResults(drawName);
    const fullHistory = purifyHistoryForDraw(drawName, rawHistory);
    
    // Dynamic sampling/validation threshold based on the fractal dimension (Hurst exponent)
    if (fullHistory.length < 5) {
        throw new Error(`Historique insuffisant pour la calibration bayésienne (minimum absolu de 5 tirages requis).`);
    }
    const h = calculateFractalIndex(fullHistory);
    const minHistoryRequired = Math.ceil(30 * ((1 + Math.abs(h)) / (1 - Math.abs(h) + Number.EPSILON)));
    if (fullHistory.length < minHistoryRequired) {
        console.debug(`[Bayesian] Sample size (${fullHistory.length}) below recommended ${minHistoryRequired}, proceeding with available history.`);
    }

    const currentWeights = await getAlgoWeights(drawName);
    const numFeatures = Object.keys(currentWeights).length;
    const entropy = calculateShannonEntropy(fullHistory.slice(0, 100)).normalized;

    // Paramètres continus dérivés de la dimensionnalité et de l'entropie de Shannon
    const dynamicConfig: BayesianConfig = {
        // Initial samples proportionnels à l'espace des descripteurs
        initialSamples: Math.max(numFeatures, Math.ceil(numFeatures * (1.0 + entropy))),
        // Iterations scale with sqrt of history depth
        bayesianIterations: Math.ceil(Math.sqrt(fullHistory.length) * 2),
        // Gamma TPE (quantile des meilleures observations) borné dans [0.15, 0.40] selon l'entropie
        gamma: parseFloat((0.15 + 0.25 * (1.0 - entropy)).toFixed(4)),
        // Safe historical depth calculated via signal persistence and state space scale
        historyDepth: Math.max(numFeatures, Math.floor(fullHistory.length * (1.0 - Math.abs(h - 0.5))))
    };

    const config = { ...dynamicConfig, ...options };

    return new Promise((resolve, reject) => {
        if (typeof Worker === 'undefined') {
            console.warn("Bayesian Worker not available, returning base weights.");
            resolve({
                bestWeights: currentWeights,
                improvement: 0,
                finalScore: 0,
                iterations: 0
            });
            return;
        }

        let worker: Worker;
        try {
            worker = new Worker(new URL('./workers/bayesian.worker.ts?worker', import.meta.url), { type: 'module' });
        } catch (initErr) {
            reject(new Error(`Échec initialisation Worker Bayésien: ${initErr}`));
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
            settleReject(new Error(`Bayesian Optimizer Timeout (${timeoutMs}ms)`));
        }, timeoutMs);

        worker.onmessage = (e) => {
            if (settled) return;
            const { type, data, message } = e.data || {};

            if (type === 'progress') {
                if (onProgress) onProgress(data.progress, data.bestScore);
            } else if (type === 'result') {
                if (data.observations) {
                    saveBayesianMemoryAsync(drawName, data.observations).then(() => {
                        settleResolve(data);
                    }).catch((err) => {
                        console.error("Failed to save bayesian memory:", err);
                        settleResolve(data);
                    });
                } else {
                    settleResolve(data);
                }
            } else if (type === 'error') {
                settleReject(new Error(message || "Erreur inconnue dans l'optimiseur Bayésien"));
            }
        };

        worker.onerror = (err: any) => {
            settleReject(new Error(err?.message || "Échec de l'optimiseur Bayésien"));
        };

        worker.onmessageerror = () => {
            settleReject(new Error("Erreur de désérialisation du Worker Bayésien"));
        };

        const historyLite = fullHistory.map(h => ({
            gagnants: h.gagnants,
            machine: h.machine || [],
            date: h.date || ""
        }));

        getBayesianMemoryAsync(drawName).then((memoryObservations) => {
            if (settled) return;
            const packed = packHistory(historyLite);
            const transferList: Transferable[] = [];
            if (packed.historyBuffer && (typeof SharedArrayBuffer === 'undefined' || !(packed.historyBuffer instanceof SharedArrayBuffer))) {
                transferList.push(packed.historyBuffer);
            }
            worker.postMessage({
                type: 'start',
                payload: {
                    drawName,
                    historyBuffer: packed.historyBuffer,
                    drawCount: packed.drawCount,
                    winningCount: packed.winningCount,
                    totalCols: packed.totalCols,
                    currentWeights,
                    config,
                    regimeMetrics: { hurst: h, entropy },
                    memoryObservations,
                    timeSignature: `${drawName}_${fullHistory.length}`
                }
            }, transferList);
        }).catch((err) => {
            settleReject(new Error(`Failed to dispatch bayesian worker: ${err?.message || String(err)}`));
        });
    });
};

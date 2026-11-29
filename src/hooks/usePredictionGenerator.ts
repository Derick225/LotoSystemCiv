import { useState, useCallback, useMemo, useRef, useEffect, useDeferredValue } from 'react';
import { useNexusStore } from '../store/useNexusStore';
import { generateMasterPrediction, getStrategyName, getAlgoWeights, normalizeWeights, generateEmpiricalCalibration } from '../services/prediction/predictionFacade';
import { savePredictionToHistory, getLatestPredictionForDraw } from '../services/predictionHistoryService';
import { calculateShannonEntropy, detectGameRegime, calculateVolatility } from '../services/mathService';
import { getLocalForensicReports } from '../services/postPredictionAnalysisService';
import { DEFAULT_ALGO_WEIGHTS, AlgoKey } from '../shared/prediction.types';
import { DNAOptimizer } from '../services/training/DNAOptimizer';
import { useFeatureFlags } from '../services/prediction/featureFlags';
import { useToast } from '../components/ui/Toast';
import { audioEngine } from '../utils/audioEngine';

import { packHistory } from '../services/workers/zeroCopy';
import { purifyHistoryForDraw } from '../utils/arrayUtils';
import { normalizeDrawName } from '../constants';
import { Prediction } from '../types';
import { AlgoWeights } from '../types';

export const usePredictionGenerator = (drawName: string) => {
    const { showToast } = useToast();
    const rawHistory = useNexusStore(state => state.history);
    const history = useDeferredValue(rawHistory);
    const temporalDepth = useNexusStore(state => state.temporalDepth);
    const setLastPrediction = useNexusStore(state => state.setLastPrediction);
    const setEmpiricalCalibration = useNexusStore(state => state.setEmpiricalCalibration);
    const globalWeights = useNexusStore(state => state.globalWeights);
    const updateGlobalWeights = useNexusStore(state => state.updateGlobalWeights);
    const spectral = useNexusStore(state => state.spectral);
    const correlationMatrix = useNexusStore(state => state.correlationMatrix);
    const regularity = useNexusStore(state => state.regularity);
    const volatility = useNexusStore(state => state.volatility);
    const symbioticContext = useNexusStore(state => state.symbioticContext);
    const fractal = useNexusStore(state => state.fractal);
    const isForensicOptimized = useNexusStore(state => state.isForensicOptimized);
    const useSpatioTemporalHawkes = useNexusStore(state => state.useSpatioTemporalHawkes);

    const [isComputing, setIsComputing] = useState(false);
    const [computingStep, setComputingStep] = useState<string>("");
    const [computingProgress, setComputingProgress] = useState<number>(0);
    const [activeDNA, setActiveDNA] = useState<string>("Standard");
    const [quantumMode, setQuantumMode] = useState(false);
    const { flags } = useFeatureFlags();
    const [chaosIndex, setChaosIndex] = useState(0);
    const lastInferenceStateRef = useRef<string | null>(null);

    const [isOptimizing, setIsOptimizing] = useState(false);
    const [optimizedWeights, setOptimizedWeights] = useState<AlgoWeights | null>(null);
    const [previousWeights, setPreviousWeights] = useState<AlgoWeights | null>(null);

    const storeDrawName = useNexusStore(state => state.drawName);
    const regime = useNexusStore(state => state.regime);

    // Strict Draw Isolation: purify history for active draw
    const activeHistory = useMemo(() => {
        if (!drawName) return [];
        return purifyHistoryForDraw(drawName, history);
    }, [drawName, history]);

    const isIsolated = useMemo(() => {
        if (!drawName) return false;
        if (storeDrawName && normalizeDrawName(storeDrawName) !== normalizeDrawName(drawName)) {
            return false;
        }
        return true;
    }, [drawName, storeDrawName]);

    const activeSpectral = useMemo(() => {
        return spectral;
    }, [spectral]);

    const activeCorrelationMatrix = useMemo(() => {
        return correlationMatrix;
    }, [correlationMatrix]);

    const activeRegularity = useMemo(() => {
        return regularity;
    }, [regularity]);

    // Volatilité : métrique analytics si chargée, sinon MESURÉE localement sur l'historique isolé
    // du tirage (écart-type des sommes ramené à son espérance théorique exacte
    // Var = k(N²−1)/12 · (N−k)/(N−1)). Aucune valeur de repli inventée : historique vide ⇒ score 0.
    const activeVolatility = useMemo(() => {
        if (volatility) return volatility;
        return calculateVolatility(activeHistory);
    }, [volatility, activeHistory]);

    const activeSymbioticContext = useMemo(() => {
        return symbioticContext;
    }, [symbioticContext]);

    const activeFractal = useMemo(() => {
        return fractal;
    }, [fractal]);

    const activeRegime = useMemo(() => {
        return regime;
    }, [regime]);

    const currentEntropy = useMemo(() => {
        return activeRegime?.entropy || (activeHistory.length > 0 ? calculateShannonEntropy(activeHistory.slice(0, 10)).normalized : 0);
    }, [activeRegime, activeHistory]);

    const resolvedLearningRate = useMemo(() => {
        return Math.max(0.01, Math.min(0.2, 0.15 * (1.0 - currentEntropy) + 0.01));
    }, [currentEntropy]);

    const resolvedNoiseLevel = useMemo(() => {
        const volScore = activeVolatility.score;
        return Math.max(0.1, Math.min(3.0, (volScore / 50.0) * currentEntropy * 1.5 + 0.2));
    }, [currentEntropy, activeVolatility]);

    const resolvedMcIterations = useMemo(() => {
        return Math.max(10, Math.min(100, Math.round(20 + 80 * currentEntropy)));
    }, [currentEntropy]);

    // Régime de jeu : mesure analytics si disponible, sinon mesure locale déterministe (Hurst,
    // entropie, volatilité, discrépance de Weyl, dimension de chaos) sur l'historique isolé du
    // tirage. Aucun seuil inventé, aucune constante de repli.
    const localRegime = useMemo(() => {
        if (activeHistory.length < 10) return null;
        return detectGameRegime(activeHistory);
    }, [activeHistory]);

    const gameRegimeInfo = activeRegime ?? localRegime;
    const [chaoticRatio, setChaoticRatio] = useState(0);
    useEffect(() => {
        let active = true;
        const fetchReports = async () => {
            try {
                const rawReports = await getLocalForensicReports();
                if (!rawReports || !active) return;
                const reports = rawReports.filter(r => r.drawName === drawName);
                if (reports.length > 0) {
                    const windowSize = Math.min(10, reports.length);
                    const swans = reports.slice(0, windowSize).filter(r => r.isBlackSwan).length;
                    setChaoticRatio(swans / windowSize);
                } else {
                    setChaoticRatio(0);
                }
            } catch (err) {
                console.warn("[Oracle Base] Reports validation bypassed (local fallback mode active):", err);
            }
        };
        fetchReports();
        return () => { active = false; };
    }, [drawName]);

    useEffect(() => {
        // Indice de chaos continu (0-1) : sigmoïdes sans palier, aucune valeur inventée.
        // Si la volatilité n'est pas mesurable (historique vide), son terme s'abstient au lieu
        // d'être remplacé par une constante neutre qui forcerait artificiellement le diagnostic.
        const hasVolatility = activeVolatility.score > 0;
        const sChaosRatio = 1.0 / (1.0 + Math.exp(-8.0 * (chaoticRatio - 0.20)));
        const sVolatility = 1.0 / (1.0 + Math.exp(-0.1 * (activeVolatility.score - 75.0)));
        const chaosIndex = hasVolatility
            ? 0.5 * sChaosRatio + 0.5 * sVolatility
            : sChaosRatio;
        setChaosIndex(chaosIndex);
    }, [chaoticRatio, activeVolatility]);

    useEffect(() => {
        let isMounted = true;
        const currentPred = useNexusStore.getState().lastPrediction;
        const predMismatched =
            !currentPred ||
            (Boolean(currentPred.drawName) &&
                normalizeDrawName(currentPred.drawName!) !== normalizeDrawName(drawName));

        // Ne réinitialiser que si la prédiction active ne correspond pas au tirage courant
        if (predMismatched) {
            lastInferenceStateRef.current = null;
            if (currentPred) {
                setLastPrediction(null);
            }

            // Chargement instantané de la dernière prédiction en cache local (Offline Fallback & Restauration Instantanée)
            if (drawName) {
                getLatestPredictionForDraw(drawName).then((cached) => {
                    if (!isMounted) return;
                    const activeStoreDraw = useNexusStore.getState().drawName;
                    if (activeStoreDraw && normalizeDrawName(activeStoreDraw) !== normalizeDrawName(drawName)) {
                        return;
                    }
                    if (cached && (!cached.drawName || normalizeDrawName(cached.drawName) === normalizeDrawName(drawName))) {
                        setLastPrediction(cached);
                    } else {
                        setLastPrediction(null);
                    }
                }).catch(e => {
                    console.warn("[Oracle Base] Erreur lecture cache prédiction:", e);
                });
            }
        }

        return () => {
            isMounted = false;
        };
    }, [drawName, setLastPrediction]);

    // Synchronisation automatique de la calibration empirique temporelle du tirage actif
    useEffect(() => {
        if (activeHistory && activeHistory.length >= 5) {
            const hurstValues = fractal
                .map((f) => f.hurst)
                .filter((h) => Number.isFinite(h));
            // Hurst moyen des seules mesures valides ; absent ⇒ la fonction applique
            // son défaut documenté (0.5, marche aléatoire sans mémoire) au lieu d'injecter
            // ici une pseudo-mesure par entrée manquante.
            const hurst = hurstValues.length > 0
                ? hurstValues.reduce((acc, h) => acc + h, 0) / hurstValues.length
                : undefined;
            const calibration = generateEmpiricalCalibration(activeHistory, hurst, currentEntropy);
            setEmpiricalCalibration(calibration);
        }
    }, [activeHistory, fractal, currentEntropy, setEmpiricalCalibration]);

    useEffect(() => {
        if (globalWeights) setActiveDNA(getStrategyName(globalWeights));
    }, [globalWeights]);

    const resolveWeights = useCallback(async (forcedWeights?: AlgoWeights | null): Promise<AlgoWeights> => {
        let specificWeights = forcedWeights || (Object.keys(globalWeights || {}).length > 0 ? { ...globalWeights } as AlgoWeights : null);
        if (!specificWeights) {
            try {
                specificWeights = await getAlgoWeights(drawName);
            } catch (err) {
                console.warn("[Oracle Base] Using local weights library because server was unreachable:", err);
                specificWeights = DEFAULT_ALGO_WEIGHTS;
            }
        }
        return specificWeights;
    }, [drawName, globalWeights]);

    const runInference = useCallback(async (forcedWeights?: AlgoWeights) => {
        if (!isIsolated) {
            audioEngine.play('error');
            console.error(`[StrictDrawIsolationGuard] Rejected runInference: active draw "${drawName}" is not synchronized with store draw "${storeDrawName}".`);
            showToast("Garde d'isolation active : Les données ne correspondent pas au tirage actif.", "error");
            return;
        }
        if (activeHistory.length === 0) {
            audioEngine.play('error');
            showToast(`Calcul refusé : aucun tirage réel n'est disponible pour ${drawName}. Synchronisation requise.`, "error");
            return;
        }
        if (activeHistory.length < 5) {
            audioEngine.play('error');
            showToast(`Historique réel insuffisant pour ${drawName} (${activeHistory.length}/5 tirages réels minimum requis).`, "error");
            return;
        }
        audioEngine.play('loading');
        setIsComputing(true);
        setComputingStep("Convergence Vectorielle en cours...");

        let specificWeights = await resolveWeights(forcedWeights);

        if (quantumMode) {
            // Mode Quantique (Exploratoire) : au lieu de booster arbitrairement 4 algorithmes,
            // on augmente l'entropie globale de la distribution des poids (relaxation thermique).
            // Les poids se rapprochent de l'uniformité proportionnellement à la volatilité (resolvedNoiseLevel).
            const mixingFactor = Math.min(0.8, resolvedNoiseLevel * 0.15); 
            const numAlgos = Object.keys(specificWeights).length;
            const uniformWeight = 1.0 / (numAlgos || 1);
            
            const smoothedWeights = {} as AlgoWeights;
            Object.keys(specificWeights).forEach((k) => {
                const key = k as keyof AlgoWeights;
                const original = specificWeights![key] || 0;
                // Combinaison convexe entre le poids optimisé et le poids uniforme
                smoothedWeights[key] = original * (1 - mixingFactor) + uniformWeight * mixingFactor;
            });
            specificWeights = normalizeWeights(smoothedWeights);
        }

        if (!forcedWeights) {
            setPreviousWeights(null);
            setOptimizedWeights(null);
            setActiveDNA(quantumMode ? `Quantum ${getStrategyName(specificWeights!)}` : getStrategyName(globalWeights as AlgoWeights));
        }

        try {
            const metrics = { spectral: activeSpectral, correlationMatrix: activeCorrelationMatrix, regularity: activeRegularity, volatility: activeVolatility, fractal: activeFractal };
            const res = await generateMasterPrediction(
                drawName,
                activeHistory,
                temporalDepth,
                specificWeights!,
                metrics,
                activeSymbioticContext || undefined,
                false,
                flags.adversarialMode,
                undefined,
                isForensicOptimized,
                (progress, step) => {
                    setComputingProgress(progress);
                    setComputingStep(step);
                },
                undefined,
                useSpatioTemporalHawkes,
                false, // Pure Local Execution (Zéro Cloud) pour Oracle Base
                'optimal_selection'
            );
            
            const activeStoreDraw = useNexusStore.getState().drawName;
            if (!activeStoreDraw || normalizeDrawName(activeStoreDraw) === normalizeDrawName(drawName)) {
                setLastPrediction(res);
            }
            
            try {
                await savePredictionToHistory(drawName, res, undefined, metrics, activeHistory);
            } catch (dbErr) {
                console.warn("[Oracle Base] Local execution success: Prediction not committed to distant repository (network isolated).", dbErr);
            }
            
            if (!forcedWeights) {
                audioEngine.play('success');
                showToast("Prédiction générée via l'ADN actif.", "success");
            }
        } catch (e: any) {
            console.error("[Oracle Base Inference Engine Error]:", e);
            audioEngine.play('error');
            showToast("Erreur d'inférence (Mode secouru actif).", "error");
        } finally {
            setIsComputing(false);
            setComputingStep("");
        }
    }, [isIsolated, storeDrawName, drawName, activeHistory, activeSpectral, activeCorrelationMatrix, activeRegularity, activeVolatility, activeFractal, activeSymbioticContext, globalWeights, quantumMode, flags.adversarialMode, resolvedNoiseLevel, setLastPrediction, showToast]);



    const runMonteCarlo = useCallback(async () => {
        if (!isIsolated) {
            audioEngine.play('error');
            console.error(`[StrictDrawIsolationGuard] Rejected runMonteCarlo: active draw "${drawName}" is not synchronized with store draw "${storeDrawName}".`);
            showToast("Garde d'isolation active : Les données ne correspondent pas au tirage actif.", "error");
            return;
        }
        if (activeHistory.length === 0) {
            audioEngine.play('error');
            showToast(`Calcul refusé : aucun tirage réel n'est disponible pour ${drawName}. Synchronisation requise.`, "error");
            return;
        }
        if (activeHistory.length < 10) {
            audioEngine.play('error');
            showToast(`Historique réel insuffisant pour le calcul MCMC (${activeHistory.length}/10 tirages réels minimum requis).`, "error");
            return;
        }
        audioEngine.play('scan');
        setIsComputing(true);
        setComputingStep(`Monte-Carlo Déterministe (${resolvedMcIterations} runs)...`);

        try {
            let specificWeights = await resolveWeights();
            const metrics = { spectral: activeSpectral, correlationMatrix: activeCorrelationMatrix, regularity: activeRegularity, volatility: activeVolatility, fractal: activeFractal };
            
            const packed = packHistory(activeHistory);
            
            const worker = new Worker(new URL('../services/workers/prediction.worker.ts', import.meta.url), { type: 'module' });
            
            const aggregatedPred: Prediction = await new Promise((resolve, reject) => {
                const timeoutId = setTimeout(() => {
                    worker.terminate();
                    reject(new Error("Timeout du Web Worker MCMC"));
                }, 120000);

                worker.onmessage = (e: MessageEvent) => {
                    const { success, result, error, isProgress, progress, message } = e.data;
                    if (isProgress) {
                        setComputingProgress(progress);
                        setComputingStep(message);
                        return;
                    }
                    clearTimeout(timeoutId);
                    if (success) {
                        resolve(result);
                    } else {
                        reject(new Error(error || "Erreur MCMC Worker"));
                    }
                    worker.terminate();
                };

                worker.onerror = (err) => {
                    clearTimeout(timeoutId);
                    reject(err);
                    worker.terminate();
                };

                worker.postMessage({
                    taskId: `MCMC_${Date.now()}`,
                    type: 'mcmc',
                    drawName,
                    historyBuffer: packed.historyBuffer,
                    drawCount: packed.drawCount,
                    winningCount: packed.winningCount,
                    totalCols: packed.totalCols,
                    dates: packed.dates,
                    drawNames: packed.drawNames,
                    ids: packed.ids,
                    temporalDepth: temporalDepth || 10,
                    weightsToUse: specificWeights,
                    metrics,
                    symbioticContext: activeSymbioticContext || undefined,
                    adversarialMode: flags.adversarialMode,
                    isForensicOptimized,
                    resolvedMcIterations,
                    resolvedNoiseLevel,
                    resolvedLearningRate
                }, [packed.historyBuffer]);
            });

            const activeStoreDraw = useNexusStore.getState().drawName;
            if (!activeStoreDraw || normalizeDrawName(activeStoreDraw) === normalizeDrawName(drawName)) {
                setLastPrediction(aggregatedPred);
            }
            
            try {
                await savePredictionToHistory(drawName, aggregatedPred, undefined, metrics, activeHistory);
            } catch (dbErr) {
                console.warn("[Oracle MC] Local fallback success:", dbErr);
            }
            
            setActiveDNA("Monte-Carlo (MCMC)");
            audioEngine.play("success");
            showToast(`Convergence MC achevée avec succès.`, "success");

        } catch (e: any) {
            console.error("Monte Carlo Failed:", e);
            audioEngine.play("error");
            showToast("Échec du process stochastique MCMC.", "error");
        } finally {
            setIsComputing(false);
            setComputingStep("");
        }
    }, [isIsolated, storeDrawName, activeHistory, drawName, resolvedMcIterations, resolvedNoiseLevel, resolvedLearningRate, flags.adversarialMode, activeSpectral, activeCorrelationMatrix, activeRegularity, activeVolatility, activeFractal, activeSymbioticContext, globalWeights, currentEntropy, setLastPrediction, showToast, isForensicOptimized]);

    const handleOptimizeWeights = async () => {
        // Self-learning optimization retired
        showToast("L'Auto-apprentissage a été désactivé.", "info");
    };

    return {
        isComputing,
        computingStep,
        computingProgress,
        activeDNA,
        quantumMode,
        setQuantumMode,
        chaosIndex,
        isOptimizing,
        optimizedWeights,
        previousWeights,
        currentEntropy,
        resolvedLearningRate,
        resolvedNoiseLevel,
        resolvedMcIterations,
        gameRegimeInfo,
        // Volatilité mesurée (analytics si chargée, sinon calcul local déterministe sur
        // l'historique isolé du tirage) : toujours un nombre réel, jamais une constante de repli.
        volatilityScore: activeVolatility.score,
        activeHistory,
        runInference,
        runMonteCarlo,
        handleOptimizeWeights
    };
};

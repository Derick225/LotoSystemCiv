import { useState, useCallback, useMemo, useRef, useEffect, useDeferredValue } from 'react';
import { useNexusStore, useUnifiedEngineConfig } from '../store/useNexusStore';
import { generateMasterPrediction, getStrategyName, getAlgoWeights, normalizeWeights, generateEmpiricalCalibration } from '../services/prediction/predictionFacade';
import { PREDICTION_SOURCE_LABELS, toEngineOutsiderQuota, buildAppliedInferenceConfig } from '../services/prediction/engineConfig';
import { savePredictionToHistory, getLatestPredictionForDraw } from '../services/predictionHistoryService';
import { calculateShannonEntropy, detectGameRegime, calculateVolatility } from '../services/mathService';
import { getLocalForensicReports } from '../services/postPredictionAnalysisService';
import { resolveLiveEpigenomeGuidance, blendWeightsWithEpigenome, type LiveEpigenomeGuidance } from '../services/prediction/epigenomeLiveAdapter';
import { applyOptimizedWeights } from '../services/prediction/optimizationController';
import { DEFAULT_ALGO_WEIGHTS } from '../shared/prediction.types';
import { useToast } from '../components/ui/Toast';
import { audioEngine } from '../utils/audioEngine';

import { purifyHistoryForDraw } from '../utils/arrayUtils';
import { drawHasMachineNumbers, normalizeDrawName } from '../constants';
import { Prediction, AlgoWeights } from '../types';

export const usePredictionGenerator = (drawName: string) => {
    const { showToast } = useToast();
    const rawHistory = useNexusStore(state => state.history);
    const history = useDeferredValue(rawHistory);
    const unifiedConfig = useUnifiedEngineConfig();
    const {
        temporalDepth,
        isForensicOptimized,
        useSpatioTemporalHawkes,
        adversarialMode,
        forcedOutsiderCount,
    } = unifiedConfig;
    const setLastPrediction = useNexusStore(state => state.setLastPrediction);
    const setActivePrediction = useNexusStore(state => state.setActivePrediction);
    const setEmpiricalCalibration = useNexusStore(state => state.setEmpiricalCalibration);
    const globalWeights = useNexusStore(state => state.globalWeights);
    const spectral = useNexusStore(state => state.spectral);
    const correlationMatrix = useNexusStore(state => state.correlationMatrix);
    const regularity = useNexusStore(state => state.regularity);
    const volatility = useNexusStore(state => state.volatility);
    const symbioticContext = useNexusStore(state => state.symbioticContext);
    const fractal = useNexusStore(state => state.fractal);

    const [isComputing, setIsComputing] = useState(false);
    const [computingStep, setComputingStep] = useState<string>("");
    const [computingProgress, setComputingProgress] = useState<number>(0);
    const [activeDNA, setActiveDNA] = useState<string>("Standard");
    const [quantumMode, setQuantumMode] = useState(false);
    const [chaosIndex, setChaosIndex] = useState(0);
    const lastInferenceStateRef = useRef<string | null>(null);

    const [isOptimizing, setIsOptimizing] = useState(false);
    const [optimizedWeights, setOptimizedWeights] = useState<AlgoWeights | null>(null);
    const [previousWeights, setPreviousWeights] = useState<AlgoWeights | null>(null);
    const [liveEpigenomeGuidance, setLiveEpigenomeGuidance] = useState<LiveEpigenomeGuidance | null>(null);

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
        return isIsolated ? spectral : [];
    }, [isIsolated, spectral]);

    const activeCorrelationMatrix = useMemo(() => {
        return isIsolated ? correlationMatrix : {};
    }, [isIsolated, correlationMatrix]);

    const activeRegularity = useMemo(() => {
        return isIsolated ? regularity : [];
    }, [isIsolated, regularity]);

    // Volatilité : métrique analytics si chargée et isolée au tirage, sinon MESURÉE localement sur l'historique isolé
    // du tirage (écart-type des sommes ramené à son espérance théorique exacte
    // Var = k(N²−1)/12 · (N−k)/(N−1)). Aucune valeur de repli inventée : historique vide ⇒ score 0.
    const activeVolatility = useMemo(() => {
        if (isIsolated && volatility) return volatility;
        return calculateVolatility(activeHistory);
    }, [isIsolated, volatility, activeHistory]);

    const activeSymbioticContext = useMemo(() => {
        return isIsolated ? symbioticContext : null;
    }, [isIsolated, symbioticContext]);

    const activeFractal = useMemo(() => {
        return isIsolated ? fractal : [];
    }, [isIsolated, fractal]);

    const activeRegime = useMemo(() => {
        return isIsolated ? regime : null;
    }, [isIsolated, regime]);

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
                const targetNorm = normalizeDrawName(drawName);
                const reports = rawReports.filter(
                    r => r.drawName && normalizeDrawName(r.drawName) === targetNorm
                );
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
            const hurstValues = activeFractal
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
    }, [activeHistory, activeFractal, currentEntropy, setEmpiricalCalibration]);

    useEffect(() => {
        if (globalWeights) setActiveDNA(getStrategyName(globalWeights));
    }, [globalWeights]);

    // Résolution causale continue de la régulation EpiGenome-SQ pour le tirage isolé
    useEffect(() => {
        let active = true;
        if (!drawName || activeHistory.length < 5) {
            setLiveEpigenomeGuidance(null);
            return;
        }
        const baseW = (Object.keys(globalWeights || {}).length > 0 ? globalWeights : DEFAULT_ALGO_WEIGHTS) as AlgoWeights;
        resolveLiveEpigenomeGuidance({
            drawName,
            history: activeHistory,
            baseWeights: baseW,
        })
            .then((guidance) => {
                if (active) setLiveEpigenomeGuidance(guidance);
            })
            .catch(() => {
                if (active) setLiveEpigenomeGuidance(null);
            });
        return () => {
            active = false;
        };
    }, [drawName, activeHistory, globalWeights]);

    const epigenomeBlendedWeights = useMemo<AlgoWeights | null>(() => {
        if (!liveEpigenomeGuidance) return null;
        const baseW = (Object.keys(globalWeights || {}).length > 0 ? globalWeights : DEFAULT_ALGO_WEIGHTS) as AlgoWeights;
        const hasMachine = drawHasMachineNumbers(drawName, activeHistory);
        return blendWeightsWithEpigenome(baseW, liveEpigenomeGuidance, hasMachine);
    }, [liveEpigenomeGuidance, globalWeights, drawName, activeHistory]);

    const resolveWeights = useCallback(async (forcedWeights?: AlgoWeights | null): Promise<AlgoWeights> => {
        const latestStoreState = useNexusStore.getState();
        const storeWeights =
            !latestStoreState.drawName || normalizeDrawName(latestStoreState.drawName) === normalizeDrawName(drawName)
                ? latestStoreState.globalWeights
                : globalWeights;
        let specificWeights = forcedWeights || (Object.keys(storeWeights || {}).length > 0 ? { ...storeWeights } as AlgoWeights : null);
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
        setComputingProgress(0);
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
            setActiveDNA(quantumMode ? `Quantum ${getStrategyName(specificWeights!)}` : getStrategyName(specificWeights!));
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
                adversarialMode,
                toEngineOutsiderQuota(forcedOutsiderCount),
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

            const taggedPrediction: Prediction = {
                ...res,
                drawName,
                sourceModule: 'oracle_base',
                sourceLabel: PREDICTION_SOURCE_LABELS.oracle_base,
                appliedInferenceConfig: buildAppliedInferenceConfig({
                    temporalDepth,
                    isForensicOptimized,
                    useSpatioTemporalHawkes,
                    adversarialMode,
                    forcedOutsiderCount,
                    useCloudEngine: false,
                    predictionStrategy: 'optimal_selection',
                }),
            };
            
            const activeStoreDraw = useNexusStore.getState().drawName;
            if (!activeStoreDraw || normalizeDrawName(activeStoreDraw) === normalizeDrawName(drawName)) {
                setActivePrediction(taggedPrediction, {
                    sourceModule: 'oracle_base',
                    sourceLabel: PREDICTION_SOURCE_LABELS.oracle_base,
                });
            }
            
            try {
                await savePredictionToHistory(drawName, taggedPrediction, undefined, metrics, activeHistory);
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
            setComputingProgress(0);
        }
    }, [isIsolated, storeDrawName, drawName, activeHistory, temporalDepth, isForensicOptimized, useSpatioTemporalHawkes, adversarialMode, forcedOutsiderCount, activeSpectral, activeCorrelationMatrix, activeRegularity, activeVolatility, activeFractal, activeSymbioticContext, globalWeights, quantumMode, resolvedNoiseLevel, resolveWeights, setActivePrediction, showToast]);

    const applyEpigenomeCalibrationAndRun = useCallback(async () => {
        if (!isIsolated || activeHistory.length < 5) {
            audioEngine.play('error');
            showToast("Historique réel insuffisant pour calibrer EpiGenome-SQ.", "error");
            return;
        }
        setIsOptimizing(true);
        audioEngine.play('loading');
        try {
            const baseW = await resolveWeights();
            const guidance = liveEpigenomeGuidance || await resolveLiveEpigenomeGuidance({
                drawName,
                history: activeHistory,
                baseWeights: baseW,
            });
            if (!guidance) {
                showToast("Guidage EpiGenome-SQ indisponible pour cet historique.", "info");
                return;
            }
            const hasMachine = drawHasMachineNumbers(drawName, activeHistory);
            const targetWeights = blendWeightsWithEpigenome(baseW, guidance, hasMachine);
            setPreviousWeights(baseW);
            setOptimizedWeights(targetWeights);

            await applyOptimizedWeights({
                drawName,
                weights: targetWeights,
                origin: "MANUAL_CALIBRATION",
                allowCriticalDrift: true,
                history: activeHistory,
                causalAuditTrail: [
                    `Régulation EpiGenome-SQ appliquée depuis Oracle Base (${drawName})`,
                    `Signature ADN : ${guidance.summary.sequenceSignature} · γ=${(guidance.applyFactor * 100).toFixed(1)}%`,
                ],
                reason: "Calibration déterministe EpiGenome-SQ (Oracle Base)",
            });

            showToast(
                `Régulation EpiGenome-SQ appliquée (γ=${(guidance.applyFactor * 100).toFixed(1)}%). Relance de l'inférence...`,
                "success"
            );
            await runInference(targetWeights);
        } catch (err) {
            console.error("[Oracle Base EpiGenome Calibration Error]:", err);
            audioEngine.play('error');
            showToast("Échec de l'application EpiGenome-SQ.", "error");
        } finally {
            setIsOptimizing(false);
        }
    }, [isIsolated, activeHistory, resolveWeights, liveEpigenomeGuidance, drawName, runInference, showToast]);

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
        liveEpigenomeGuidance,
        epigenomeBlendedWeights,
        currentEntropy,
        resolvedLearningRate,
        resolvedNoiseLevel,
        gameRegimeInfo,
        volatilityScore: activeVolatility.score,
        activeHistory,
        runInference,
        applyEpigenomeCalibrationAndRun,
        handleOptimizeWeights: applyEpigenomeCalibrationAndRun,
    };
};

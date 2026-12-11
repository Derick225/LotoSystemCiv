import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import {
  evolveNeuralDNA,
  terminateActiveWorkers,
  runComparativeBenchmarkSimulation,
  applyOnlineLearning,
  runForensicTrainingStep,
  calculatePositionalDNAProfiles,
  isTrainingAbortError,
  type ComparativeBenchmarkResult,
  type EvolutionResult,
  type EvolutionTelemetryPoint,
} from "../../services/trainingService";
import {
  normalizeWeights,
  sanitizeWeightsForDraw,
  getAlgoWeights,
  hashWeights,
  evaluateAlgoEmpiricalProof,
  computeEmpiricalBayesProofCredibility,
} from "../../services/prediction/predictionFacade";
import { applyOptimizedWeights } from "../../services/prediction/optimizationController";
import {
  getModelDnaHistory,
  rollbackToModelDnaVersion,
  type ModelDnaOrigin,
  type ModelDnaRecord,
} from "../../services/prediction/modelDnaKnowledgeBase";
import {
  evaluateNetworkWalkForward,
  type DnaGeneWalkForwardResult,
  type NetworkWalkForwardResult,
} from "../../services/prediction/dnaGeneSequenceService";
import { evaluateDnaGeneSequencerWalkForwardAsync } from "../../services/prediction/epigenomeWalkForwardLauncher";
import { formatForcedOutsiderLabel } from "../../services/prediction/engineConfig";
import {
  drawHasMachineNumbers,
  getDrawNetworkId,
  INTER_DRAW_NETWORKS,
} from "../../constants";
import { fetchResults, LOTTERY_CONSTANTS } from "../../services/lotteryService";
import { useNexusStore, useUnifiedEngineConfig } from "../../store/useNexusStore";
import { useToast } from "../ui/Toast";
import { audioEngine } from "../../utils/audioEngine";
import {
  BrainCircuit,
  Activity,
  Download,
  Upload,
  LineChart,
  Sparkles,
  Zap,
  RotateCw,
  History,
  Radio,
  SlidersHorizontal,
  ShieldAlert,
  CheckCircle2,
  Database,
} from "lucide-react";
import { NeuralFeedbackPanel } from "../NeuralFeedbackPanel";
import { TrainingEvolutionDrawer } from "../TrainingEvolutionDrawer";
import type { AlgoWeights, DrawResult, TrainingReport } from "../../types";
import { ExportService } from "../../services/exportService";
import {
  AlgoKey,
  ACTIVE_ALGO_COUNT,
  DEFAULT_ALGO_WEIGHTS,
  RETIRED_ALGO_WEIGHT_KEYS,
} from "../../shared/prediction.types";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import {
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Legend,
} from "recharts";
import {
  CALIBRATION_PRESETS,
  formatAlgoLabel,
  OptimizerType,
  PresetStrategy,
  SOLVER_OPTIONS,
  SubTabType,
} from "./training/trainingConstants";
import { TrainingConfigPanel } from "./training/TrainingConfigPanel";
import {
  DifferentialGeneItem,
  OosFoldItem,
  TrainingDiagnosticsSection,
} from "./training/TrainingDiagnosticsSection";
import { TrainingPositionalSection } from "./training/TrainingPositionalSection";
import { TrainingConformalSection } from "./training/TrainingConformalSection";
import {
  TrainingFineTuneModal,
  TrainingResetConfirmModal,
} from "./training/TrainingModals";

export const TrainingTab: React.FC<{ drawName: string }> = ({ drawName }) => {
  const { showToast } = useToast();
  const history = useNexusStore((state) => state.history);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const engineConfig = useUnifiedEngineConfig();

  const [activeSubTab, setActiveSubTab] = useState<SubTabType>("training");

  const [generations, setGenerations] = useState(60);
  const [sampleSize, setSampleSize] = useState(100);
  const [optimizerType, setOptimizerType] = useState<OptimizerType>("meta");
  const [preset, setPreset] = useState<PresetStrategy>("BALANCED");
  const [bypassCache, setBypassCache] = useState(false);

  const [status, setStatus] = useState<"idle" | "running" | "completed">("idle");
  const [logs, setLogs] = useState<string[]>([]);
  const [evolutionData, setEvolutionData] = useState<EvolutionTelemetryPoint[]>([]);

  const [originalWeights, setOriginalWeights] = useState<AlgoWeights>(() =>
    globalWeights && Object.keys(globalWeights).length > 0
      ? globalWeights
      : DEFAULT_ALGO_WEIGHTS
  );
  const [liveWeights, setLiveWeights] = useState<AlgoWeights>(() =>
    globalWeights && Object.keys(globalWeights).length > 0
      ? globalWeights
      : DEFAULT_ALGO_WEIGHTS
  );
  const [candidateOrigin, setCandidateOrigin] = useState<ModelDnaOrigin>("GENETIC_EVOLUTION");

  const [finalReport, setFinalReport] = useState<TrainingReport | null>(null);
  const [lastEvolution, setLastEvolution] = useState<EvolutionResult | null>(null);

  const [isEvolutionDrawerOpen, setIsEvolutionDrawerOpen] = useState(false);
  const [isFineTuningOpen, setIsFineTuningOpen] = useState(false);
  const [fineTuningWeights, setFineTuningWeights] = useState<AlgoWeights>(() =>
    globalWeights && Object.keys(globalWeights).length > 0
      ? globalWeights
      : DEFAULT_ALGO_WEIGHTS
  );

  const [benchmarkWindow, setBenchmarkWindow] = useState(50);
  const [isBenchmarking, setIsBenchmarking] = useState(false);
  const [benchmarkResult, setBenchmarkResult] = useState<ComparativeBenchmarkResult | null>(
    null
  );

  const [isOnlineLearning, setIsOnlineLearning] = useState(false);
  const [isForensicStepping, setIsForensicStepping] = useState(false);

  const [conformalWfResult, setConformalWfResult] =
    useState<DnaGeneWalkForwardResult | null>(null);
  const [isRunningConformalWf, setIsRunningConformalWf] = useState(false);
  const [networkWfResult, setNetworkWfResult] =
    useState<NetworkWalkForwardResult | null>(null);
  const [isRunningNetworkWf, setIsRunningNetworkWf] = useState(false);

  const [dnaLineage, setDnaLineage] = useState<ModelDnaRecord[]>([]);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);

  const [localHistory, setLocalHistory] = useState<DrawResult[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState<boolean>(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);

  const terminalEndRef = useRef<HTMLDivElement>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const loadLineage = useCallback(async () => {
    try {
      const records = await getModelDnaHistory(drawName, 8);
      setDnaLineage(records);
    } catch {
      setDnaLineage([]);
    }
  }, [drawName]);

  useEffect(() => {
    if (globalWeights && Object.keys(globalWeights).length > 0) {
      setOriginalWeights(globalWeights);
      if (status !== "running") {
        setLiveWeights(globalWeights);
        setFineTuningWeights(globalWeights);
      }
    }
  }, [globalWeights, status]);

  useEffect(() => {
    let isMounted = true;
    const syncDrawData = async () => {
      setIsLoadingHistory(true);
      try {
        const { data } = await fetchResults(drawName);
        if (isMounted && data && Array.isArray(data) && data.length > 0) {
          setLocalHistory(data);
          const currentStoreHistory = useNexusStore.getState().history;
          const purifiedStore = purifyHistoryForDraw(drawName, currentStoreHistory);
          if (purifiedStore.length < 15 && data.length >= 15) {
            useNexusStore.setState({ history: data, drawName });
          }
        }
      } catch (err) {
        console.warn("[TrainingTab] Impossible de synchroniser l'historique :", err);
      } finally {
        if (isMounted) setIsLoadingHistory(false);
      }
    };
    syncDrawData();
    return () => {
      isMounted = false;
    };
  }, [drawName]);

  const cleanHistory = useMemo(() => {
    const rawSource = localHistory.length > 0 ? localHistory : history;
    const purified = purifyHistoryForDraw(drawName, rawSource);
    if (purified.length === 0 && localHistory.length > 0) {
      return localHistory;
    }
    return purified;
  }, [drawName, localHistory, history]);

  const hasMachineNumbers = useMemo(
    () => drawHasMachineNumbers(drawName, cleanHistory),
    [drawName, cleanHistory]
  );

  const networkId = getDrawNetworkId(drawName);

  useEffect(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    terminateActiveWorkers(drawName);

    setStatus("idle");
    setEvolutionData([]);
    setFinalReport(null);
    setLastEvolution(null);
    setBenchmarkResult(null);
    setConformalWfResult(null);
    setNetworkWfResult(null);

    let isMounted = true;
    const loadWeightsAndLineage = async () => {
      const weights = await getAlgoWeights(drawName);
      if (isMounted) {
        setOriginalWeights(weights);
        setLiveWeights(weights);
        setFineTuningWeights(weights);
      }
      await loadLineage();
    };
    loadWeightsAndLineage();

    return () => {
      isMounted = false;
      abortControllerRef.current?.abort();
      terminateActiveWorkers(drawName);
    };
  }, [drawName, loadLineage]);

  useEffect(() => {
    if (cleanHistory.length > 0) {
      setSampleSize((prev) =>
        Math.max(15, Math.min(prev, Math.max(15, cleanHistory.length - 2)))
      );
    }
  }, [cleanHistory]);

  useEffect(() => {
    if (terminalEndRef.current) {
      terminalEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs]);

  const addLog = useCallback((msg: string) => {
    setLogs((prev) => [...prev.slice(-80), `[${new Date().toLocaleTimeString()}] ${msg}`]);
  }, []);

  const hasPendingGenomeChanges = useMemo(
    () => hashWeights(liveWeights) !== hashWeights(originalWeights),
    [liveWeights, originalWeights]
  );

  const applyPreset = (selectedPreset: Exclude<PresetStrategy, "CUSTOM">) => {
    const def =
      CALIBRATION_PRESETS.find((p) => p.id === selectedPreset) ?? CALIBRATION_PRESETS[0];
    setPreset(def.id);
    setGenerations(def.generations);
    setOptimizerType(def.defaultOptimizer);

    const maxSample = Math.max(15, cleanHistory.length - 2);
    const computedSample =
      cleanHistory.length > 0
        ? Math.max(15, Math.min(maxSample, Math.round(maxSample * def.historyFraction)))
        : sampleSize;
    if (cleanHistory.length > 0) {
      setSampleSize(computedSample);
    }

    const solverLabel =
      SOLVER_OPTIONS.find((s) => s.id === def.defaultOptimizer)?.label ?? def.defaultOptimizer;
    audioEngine.play("click");
    addLog(
      `Profil activé : ${def.label} (${def.generations} gén., ${computedSample} tirages, solveur ${solverLabel})`
    );
  };

  const ensureEffectiveHistory = async (minDraws: number): Promise<DrawResult[]> => {
    let effectiveHistory = cleanHistory;
    if (effectiveHistory.length < minDraws) {
      try {
        const { data } = await fetchResults(drawName, true);
        if (data && Array.isArray(data) && data.length >= minDraws) {
          const purified = purifyHistoryForDraw(drawName, data);
          effectiveHistory = purified.length >= minDraws ? purified : data;
          setLocalHistory(effectiveHistory);
          useNexusStore.setState({ history: effectiveHistory, drawName });
        }
      } catch (e) {
        console.warn("[TrainingTab] Erreur lors du fetch d'urgence :", e);
      }
    }
    return effectiveHistory;
  };

  const handleRunConformalCalibration = async (
    historyOverride?: DrawResult[],
    weightsOverride?: AlgoWeights,
    silent = false
  ) => {
    const sourceHistory =
      historyOverride && historyOverride.length > 0 ? historyOverride : cleanHistory;
    if (sourceHistory.length < 11) {
      if (!silent) {
        showToast(
          `Minimum 11 tirages isolés requis pour la calibration conforme (${sourceHistory.length}/11).`,
          "error"
        );
      }
      return;
    }

    setIsRunningConformalWf(true);
    if (!silent) {
      audioEngine.play("scan");
    }
    try {
      const { getLocalForensicReports } = await import(
        "../../services/postPredictionAnalysisService"
      );
      const allReports = await getLocalForensicReports().catch(() => []);
      const wfRes = await evaluateDnaGeneSequencerWalkForwardAsync({
        drawName,
        history: sourceHistory,
        currentWeights: weightsOverride ?? liveWeights,
        forensicReports: allReports,
      });
      setConformalWfResult(wfRes);
      if (wfRes.status === "COMPLETED") {
        addLog(
          `Calibration conforme (${wfRes.evaluatedDrawsCount} tirages OOS) : ` +
            `Top-5 [${wfRes.conformalSummary.globalInterval.lower.toFixed(2)} ; ${wfRes.conformalSummary.globalInterval.upper.toFixed(2)}] ` +
            `(cov. ${(wfRes.conformalSummary.adaptiveCoverage * 100).toFixed(1)}%) | ` +
            `ECE ${wfRes.conformalSummary.eceBeforeCalibration.toFixed(4)} → ${wfRes.conformalSummary.eceAfterLooCalibration.toFixed(4)} | ` +
            `Verdict : ${wfRes.verdict}`
        );
        if (!silent) {
          audioEngine.play("success");
          showToast("Calibration conforme par régime calculée.", "success");
        }
      } else if (!silent) {
        showToast(wfRes.summaryText, "info");
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Erreur de calibration conforme";
      if (!silent) {
        showToast(msg, "error");
      }
    } finally {
      setIsRunningConformalWf(false);
    }
  };

  const startTraining = async () => {
    const effectiveHistory = await ensureEffectiveHistory(15);

    if (effectiveHistory.length < 15) {
      showToast(
        `Un minimum de 15 tirages réels est exigé pour entraîner le réseau (${effectiveHistory.length} trouvé(s)).`,
        "error"
      );
      audioEngine.play("error");
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setStatus("running");
    setEvolutionData([]);
    setLastEvolution(null);
    setCandidateOrigin("GENETIC_EVOLUTION");
    addLog(
      `Évolution lancée (${optimizerType.toUpperCase()} · ${generations} gén. · ${Math.min(sampleSize, effectiveHistory.length)} tir. · prof=${engineConfig.temporalDepth})`
    );
    addLog(
      `Isolement strict : ${drawName} (réseau ${networkId ?? "isolé"}) | Hawkes=${engineConfig.useSpatioTemporalHawkes ? "ON" : "OFF"} | Forensique=${engineConfig.isForensicOptimized ? "ON" : "OFF"}`
    );
    audioEngine.play("scan");

    try {
      const result = await evolveNeuralDNA(
        drawName,
        {
          generations,
          sampleSize: Math.min(sampleSize, effectiveHistory.length),
          optimizerType,
          history: effectiveHistory,
          baseWeights: originalWeights,
          engineConfig,
          abortSignal: controller.signal,
          bypassCache,
        },
        (data) => {
          if (typeof data?.message === "string") {
            addLog(data.message);
            return;
          }

          if (
            typeof data?.gen !== "number" ||
            typeof data?.bestFitness !== "number" ||
            !data.bestGenome
          ) {
            return;
          }

          setEvolutionData((prev) => [
            ...prev,
            {
              gen: data.gen as number,
              bestFitness: data.bestFitness as number,
              avgFitness: typeof data.avgFitness === "number" ? data.avgFitness : undefined,
              diversity: typeof data.diversity === "number" ? data.diversity : undefined,
              bestGenome: data.bestGenome,
              source: typeof data.source === "string" ? data.source : optimizerType,
            },
          ]);
          setLiveWeights(sanitizeWeightsForDraw(drawName, data.bestGenome, effectiveHistory));

          if (data.gen % 5 === 0 || data.gen === 1) {
            addLog(
              `Gén. ${data.gen}/${generations} | Fitness ${data.bestFitness.toFixed(3)}` +
                (typeof data.diversity === "number"
                  ? ` | Diversité ${(data.diversity * 100).toFixed(1)}%`
                  : "")
            );
          }
        }
      );

      if (controller.signal.aborted) return;

      if (result.fromCache && Array.isArray(result.telemetryHistory) && result.telemetryHistory.length > 0) {
        setEvolutionData(result.telemetryHistory);
      }

      const safeBest = sanitizeWeightsForDraw(drawName, result.bestWeights, effectiveHistory);
      setFinalReport(result.report);
      setLastEvolution(result);
      setLiveWeights(safeBest);
      setFineTuningWeights(safeBest);
      setStatus("completed");

      const genStateLabel =
        result.isGeneralizable === true
          ? "Holdout validé"
          : result.isGeneralizable === false
          ? "Surapprentissage atténué par blending"
          : "Holdout insuffisant (non vérifiable)";

      addLog(
        `Convergence achevée (${result.fromCache ? "cache déterministe" : "calcul frais"}) | ` +
          `Score ${result.baselineReport?.score.toFixed(1) ?? "n/d"} → ${result.report.score.toFixed(1)}/100 ` +
          `(${result.improvement >= 0 ? "+" : ""}${result.improvement.toFixed(2)} pts)`
      );
      addLog(
        `Généralisation : ${genStateLabel}` +
          (result.overfittingRatio != null ? ` | Ratio Train/Holdout=${result.overfittingRatio.toFixed(3)}` : "") +
          (result.generalizationDetails
            ? ` | Bootstrap p=${result.generalizationDetails.bootstrapPValue.toFixed(3)}`
            : "")
      );

      audioEngine.play("success");
      void handleRunConformalCalibration(effectiveHistory, safeBest, true);
    } catch (e: unknown) {
      if (isTrainingAbortError(e) || controller.signal.aborted) {
        setStatus("idle");
        setLiveWeights(originalWeights);
        setFineTuningWeights(originalWeights);
        addLog("Optimisation interrompue proprement ; génome restauré à la baseline.");
        return;
      }
      console.error(e);
      setStatus("idle");
      const msg = e instanceof Error ? e.message : "Erreur inconnue";
      addLog(`Échec de l'optimisation : ${msg}`);
      showToast("Échec de l'entraînement.", "error");
      audioEngine.play("error");
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  };

  const stopTraining = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    terminateActiveWorkers(drawName);
    setStatus("idle");
    setLiveWeights(originalWeights);
    setFineTuningWeights(originalWeights);
    addLog("Interruption demandée par l'opérateur — arrêt des calculs et restauration baseline.");
    audioEngine.play("click");
  };

  const applyWeights = async (allowParityOverride = false) => {
    if (status === "running") return;

    const hasMeasuredScore = Boolean(finalReport || benchmarkResult);
    if (!hasMeasuredScore) {
      addLog(
        "Publication bloquée : mesurez d'abord ce génome (Évolution ou Benchmark Comparatif)."
      );
      showToast(
        "Lancez une évolution ou un benchmark comparatif avant de publier.",
        "error"
      );
      audioEngine.play("error");
      return;
    }

    audioEngine.play("scan");
    addLog("Vérification Walk-Forward hors-échantillon avant publication...");

    const safeWeights = sanitizeWeightsForDraw(drawName, liveWeights, cleanHistory);
    let wfRes = conformalWfResult;
    if (
      !wfRes ||
      wfRes.status !== "COMPLETED" ||
      hashWeights(safeWeights) !== hashWeights(liveWeights)
    ) {
      try {
        const { getLocalForensicReports } = await import(
          "../../services/postPredictionAnalysisService"
        );
        const allReports = await getLocalForensicReports().catch(() => []);
        wfRes = await evaluateDnaGeneSequencerWalkForwardAsync({
          drawName,
          history: cleanHistory,
          currentWeights: safeWeights,
          forensicReports: allReports,
        });
        setConformalWfResult(wfRes);
      } catch (err) {
        console.warn("[TrainingTab] Walk-Forward verification error:", err);
      }
    }

    const verdict = wfRes?.verdict ?? "INSUFFICIENT_DATA";
    const isOutperforming = wfRes?.status === "COMPLETED" && verdict === "OUTPERFORMS_BASELINE";
    const isParityOverrideAllowed =
      allowParityOverride &&
      wfRes?.status === "COMPLETED" &&
      verdict === "PARITY_WITH_BASELINE";

    if (!isOutperforming && !isParityOverrideAllowed) {
      addLog(
        `Publication refusée : verdict Walk-Forward "${verdict}".` +
          (verdict === "PARITY_WITH_BASELINE"
            ? " Utilisez la publication explicite sous parité OOS si vous souhaitez tout de même valider ce génome."
            : " Aucun gain hors-échantillon démontré.")
      );
      showToast(
        verdict === "UNDERPERFORMS_BASELINE"
          ? "Publication bloquée : ce génome sous-performe la baseline en Walk-Forward OOS."
          : `Publication en attente : verdict OOS "${verdict}".`,
        verdict === "UNDERPERFORMS_BASELINE" ? "error" : "info"
      );
      return;
    }

    const activeReport = finalReport ?? benchmarkResult?.candidate.report;
    const perfScore =
      finalReport?.score ?? benchmarkResult?.candidate.efficiencyScore;
    const perfHits =
      finalReport?.averageHits ?? benchmarkResult?.candidate.averageHits;

    const response = await applyOptimizedWeights({
      drawName,
      weights: safeWeights,
      origin: candidateOrigin,
      allowCriticalDrift: false,
      walkForwardVerdict: verdict,
      history: cleanHistory,
      performance: {
        score: perfScore,
        relativeGain: lastEvolution?.relativeGainPct ?? undefined,
        brierScore:
          finalReport?.brier_score ?? benchmarkResult?.candidate.brierScore,
        hitRate:
          perfHits != null
            ? (perfHits / LOTTERY_CONSTANTS.NUMBERS_PER_DRAW) * 100
            : undefined,
      },
      causalAuditTrail: [
        `Publication génome (${candidateOrigin}) sur ${drawName} (${optimizerType.toUpperCase()})`,
        activeReport
          ? `Score backtest mesuré : ${activeReport.score.toFixed(1)}/100`
          : "Score comparatif validé",
        `Verdict Walk-Forward OOS : ${verdict} (N=${wfRes?.evaluatedDrawsCount ?? 0})`,
        isParityOverrideAllowed
          ? "[Dérogation opérateur] Publication explicite sous parité statistique OOS"
          : "[Validation stricte] Gain hors-échantillon vérifié",
      ],
      reason: isParityOverrideAllowed
        ? "Publication opérateur validée sous parité statistique OOS"
        : "Publication du génome optimisé validé hors-échantillon",
    });

    setOriginalWeights(response.appliedWeights);
    setLiveWeights(response.appliedWeights);
    setFineTuningWeights(response.appliedWeights);
    await loadLineage();
    addLog(response.message);
    showToast("ADN publié et synchronisé avec succès !", "success");
    audioEngine.play("success");
  };

  const handleRunOnlineLearning = async () => {
    const effectiveHistory = await ensureEffectiveHistory(2);
    if (effectiveHistory.length < 2) {
      showToast("Minimum 2 tirages réels requis pour le pas Online Learning.", "error");
      return;
    }
    setIsOnlineLearning(true);
    audioEngine.play("scan");
    addLog("Exécution du pas Online Learning (SGD adaptatif Lyapunov + Filtre de Kalman)...");
    try {
      const updated = await applyOnlineLearning(
        drawName,
        effectiveHistory,
        undefined,
        engineConfig.temporalDepth
      );
      setOriginalWeights(updated);
      setLiveWeights(updated);
      setFineTuningWeights(updated);
      setCandidateOrigin("SGD_CYBERNETIC");
      await loadLineage();
      addLog("Pas Online Learning appliqué : poids lissés par Kalman et archivés dans l'ADN.");
      showToast("Mise à jour Online Learning appliquée !", "success");
      audioEngine.play("success");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Erreur Online Learning";
      addLog(`Échec Online Learning : ${msg}`);
      showToast(msg, "error");
      audioEngine.play("error");
    } finally {
      setIsOnlineLearning(false);
    }
  };

  const handleRunForensicStep = async () => {
    const effectiveHistory = await ensureEffectiveHistory(2);
    if (effectiveHistory.length < 2) {
      showToast("Minimum 2 tirages réels requis pour l'audit forensique.", "error");
      return;
    }
    setIsForensicStepping(true);
    audioEngine.play("scan");
    addLog("Analyse forensique du dernier tirage (worker + pont d'apprentissage)...");
    try {
      const { learningSession, updatedWeights } = await runForensicTrainingStep(
        drawName,
        effectiveHistory
      );
      const safeCandidate = sanitizeWeightsForDraw(drawName, updatedWeights, effectiveHistory);
      setLiveWeights(safeCandidate);
      setFineTuningWeights(safeCandidate);
      setCandidateOrigin("FORENSIC_AUTOPSY");
      const regimeLabel =
        learningSession?.regime ??
        learningSession?.catastropheControlParams?.regime ??
        "STABLE";
      addLog(
        `Génome candidat forensique chargé (régime ${regimeLabel}). Comparez via Benchmark ou évaluez en OOS avant publication.`
      );
      showToast("Génome candidat forensique chargé pour audit.", "info");
      audioEngine.play("success");
      void handleRunConformalCalibration(effectiveHistory, safeCandidate, true);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Erreur pas forensique";
      addLog(`Échec audit forensique : ${msg}`);
      showToast(msg, "error");
      audioEngine.play("error");
    } finally {
      setIsForensicStepping(false);
    }
  };

  const handleRollbackDna = async (recordId: string) => {
    setRollingBackId(recordId);
    audioEngine.play("scan");
    try {
      const restored = await rollbackToModelDnaVersion(drawName, recordId);
      if (!restored) {
        showToast("Version ADN introuvable pour ce tirage.", "error");
        return;
      }
      setOriginalWeights(restored.weights);
      setLiveWeights(restored.weights);
      setFineTuningWeights(restored.weights);
      await loadLineage();
      addLog(`Rollback exécuté vers ${restored.version} (${restored.dnaFingerprint}).`);
      showToast(`ADN restauré (${restored.dnaFingerprint.slice(0, 12)})`, "success");
      audioEngine.play("success");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Erreur lors du rollback ADN";
      showToast(msg, "error");
      audioEngine.play("error");
    } finally {
      setRollingBackId(null);
    }
  };

  const confirmResetToDefault = async () => {
    setShowResetConfirm(false);
    audioEngine.play("click");
    const defaultNormalized = sanitizeWeightsForDraw(
      drawName,
      DEFAULT_ALGO_WEIGHTS,
      cleanHistory
    );
    const response = await applyOptimizedWeights({
      drawName,
      weights: defaultNormalized,
      origin: "MANUAL_CALIBRATION",
      allowCriticalDrift: true,
      history: cleanHistory,
      causalAuditTrail: [`Réinitialisation aux poids canoniques par défaut sur ${drawName}`],
      reason: "Réinitialisation manuelle de l'ADN algorithmique",
    });

    setOriginalWeights(response.appliedWeights);
    setLiveWeights(response.appliedWeights);
    setFineTuningWeights(response.appliedWeights);
    setFinalReport(null);
    setLastEvolution(null);
    setBenchmarkResult(null);
    await loadLineage();
    addLog(response.message);
    showToast("Poids réinitialisés aux valeurs par défaut", "success");
    audioEngine.play("success");
  };

  const handleExportDNA = () => {
    audioEngine.play("click");
    ExportService.exportDNA(liveWeights, drawName);
    showToast("Profil ADN exporté en JSON avec succès", "success");
  };

  const handleImportDNA = async () => {
    try {
      audioEngine.play("click");
      const importedWeights = await ExportService.importDNA();
      const sanitized = sanitizeWeightsForDraw(drawName, importedWeights, cleanHistory);
      const response = await applyOptimizedWeights({
        drawName,
        weights: sanitized,
        origin: "MANUAL_CALIBRATION",
        allowCriticalDrift: false,
        history: cleanHistory,
        causalAuditTrail: [`Profil ADN externe importé (fichier JSON) sur ${drawName}`],
        reason: "Import manuel d'un profil ADN externe",
      });

      setOriginalWeights(response.appliedWeights);
      setLiveWeights(response.appliedWeights);
      setFineTuningWeights(response.appliedWeights);
      await loadLineage();
      addLog(response.message);
      showToast("Profil ADN importé et activé !", "success");
      audioEngine.play("success");
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Erreur lors de l'importation de l'ADN";
      showToast(msg, "error");
    }
  };

  const handleRunBenchmark = async () => {
    const effectiveHistory = await ensureEffectiveHistory(10);

    if (effectiveHistory.length < 10) {
      showToast(
        `Historique insuffisant pour le benchmark (${effectiveHistory.length}/10 tirages).`,
        "error"
      );
      return;
    }

    setIsBenchmarking(true);
    audioEngine.play("scan");
    const win = Math.min(benchmarkWindow, effectiveHistory.length - 2);
    addLog(
      `Benchmark comparatif lancé sur ${win} tirages (${hasPendingGenomeChanges ? "Baseline vs Candidat" : "Baseline active"})...`
    );
    try {
      const result = await runComparativeBenchmarkSimulation(
        drawName,
        effectiveHistory,
        originalWeights,
        liveWeights,
        win,
        engineConfig
      );
      setBenchmarkResult(result);
      if (!finalReport) {
        setFinalReport(result.candidate.report);
      }
      addLog(
        `Benchmark (${result.sampleSize} tir.) : Score ${result.candidate.efficiencyScore.toFixed(1)}/100` +
          (result.weightsChanged
            ? ` (${result.scoreDelta >= 0 ? "+" : ""}${result.scoreDelta.toFixed(2)} vs baseline ${result.baseline.efficiencyScore.toFixed(1)})`
            : "") +
          ` | Moy. ${result.candidate.averageHits.toFixed(2)}/5 | Brier ${result.candidate.brierScore?.toFixed(3) ?? "n/d"}`
      );
      showToast("Benchmark comparatif terminé !", "success");
      audioEngine.play("success");
    } catch (err: unknown) {
      console.error(err);
      showToast("Erreur lors du benchmark comparatif", "error");
      audioEngine.play("error");
    } finally {
      setIsBenchmarking(false);
    }
  };

  const handleRunNetworkWalkForward = async () => {
    if (!networkId) {
      showToast(
        `Tirage "${drawName}" hors réseau officiel LONACI : walk-forward réseau désactivé (isolation stricte).`,
        "info"
      );
      return;
    }
    setIsRunningNetworkWf(true);
    audioEngine.play("scan");
    try {
      const drawNames = INTER_DRAW_NETWORKS[networkId].drawNames;
      const entries = await Promise.all(
        drawNames.map(async (name): Promise<[string, DrawResult[]]> => {
          try {
            const res = await fetchResults(name);
            if (res.data && res.data.length > 0) return [name, res.data];
          } catch {
            // fallback sur cleanHistory si correspondant
          }
          return [name, name.toLowerCase() === drawName.toLowerCase() ? cleanHistory : []];
        })
      );
      const historyByDraw = Object.fromEntries(entries);
      const { getLocalForensicReports } = await import(
        "../../services/postPredictionAnalysisService"
      );
      const allReports = await getLocalForensicReports().catch(() => []);
      const netRes = await evaluateNetworkWalkForward({
        networkId,
        history: cleanHistory,
        historyByDraw,
        forensicReports: allReports,
      });
      setNetworkWfResult(netRes);
      audioEngine.play("success");
      showToast(
        `Walk-Forward réseau ${networkId} : N=${netRes.totalOosDrawsCount} pas OOS (${netRes.drawsEvaluated.length} tirage(s)), p=${netRes.permutationTest.pValueTwoSided.toFixed(3)}.`,
        netRes.totalOosDrawsCount > 0 ? "success" : "info"
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Erreur d'évaluation réseau";
      showToast(msg, "error");
    } finally {
      setIsRunningNetworkWf(false);
    }
  };

  const handleNudgeGene = (key: string, value: number) => {
    if (key === AlgoKey.MACHINE_TRANSFER && !hasMachineNumbers) return;
    const updated = { ...fineTuningWeights, [key]: Math.max(0.001, value) };
    setFineTuningWeights(sanitizeWeightsForDraw(drawName, updated, cleanHistory));
  };

  const handlePreviewFineTunedWeights = () => {
    const sanitized = sanitizeWeightsForDraw(drawName, fineTuningWeights, cleanHistory);
    setLiveWeights(sanitized);
    setCandidateOrigin("MANUAL_CALIBRATION");
    setIsFineTuningOpen(false);
    addLog("Calibrage manuel chargé en génome candidat — évaluez via Benchmark ou OOS.");
    showToast("Calibrage manuel chargé en candidat pour benchmark.", "info");
  };

  const handleApplyFineTunedWeights = async () => {
    audioEngine.play("scan");
    const sanitized = sanitizeWeightsForDraw(drawName, fineTuningWeights, cleanHistory);
    const response = await applyOptimizedWeights({
      drawName,
      weights: sanitized,
      origin: "MANUAL_CALIBRATION",
      allowCriticalDrift: false,
      history: cleanHistory,
      causalAuditTrail: [`Calibrage manuel des poids appliqué sur ${drawName}`],
      reason: "Ajustement fin manuel des gènes de l'ADN",
    });

    setOriginalWeights(response.appliedWeights);
    setLiveWeights(response.appliedWeights);
    setFineTuningWeights(response.appliedWeights);
    setIsFineTuningOpen(false);
    await loadLineage();
    addLog(response.message);
    showToast("Ajustements manuels publiés avec succès !", "success");
    audioEngine.play("success");
  };

  const algoProofs = useMemo(
    () => evaluateAlgoEmpiricalProof(drawName, cleanHistory),
    [drawName, cleanHistory]
  );

  const positionalProfiles = useMemo(
    () => calculatePositionalDNAProfiles(cleanHistory, liveWeights),
    [cleanHistory, liveWeights]
  );

  const differentialGenome: DifferentialGeneItem[] = useMemo(() => {
    const keys = (Object.keys(liveWeights) as AlgoKey[]).filter(
      (k) => !RETIRED_ALGO_WEIGHT_KEYS.has(k)
    );
    return keys
      .map((key) => {
        const original = (originalWeights as Record<string, number>)[key] || 0;
        const current = (liveWeights as Record<string, number>)[key] || 0;
        const delta = current - original;
        const deltaPercent = original > 0 ? (delta / original) * 100 : 0;
        const proof = algoProofs[key];
        const ebCredPct = Number(
          (computeEmpiricalBayesProofCredibility(proof) * 100).toFixed(1)
        );
        const qValue = proof?.qValue ?? 1;
        const aucMean = proof?.aucMean ?? 0.5;
        return {
          key,
          label: formatAlgoLabel(key),
          original: Number((original * 100).toFixed(2)),
          current: Number((current * 100).toFixed(2)),
          delta: Number((delta * 100).toFixed(2)),
          deltaPercent: Number(deltaPercent.toFixed(1)),
          absDelta: Math.abs(delta),
          hasProof: proof?.hasProof || false,
          proofScore: proof?.proofScore || 0,
          ebCredPct,
          qValue,
          aucMean,
          isDisabledForDraw: key === AlgoKey.MACHINE_TRANSFER && !hasMachineNumbers,
        };
      })
      .sort((a, b) => b.current - a.current);
  }, [liveWeights, originalWeights, algoProofs, hasMachineNumbers]);

  const lastMetrics = evolutionData[evolutionData.length - 1];

  const randomBaselineHitRatePct =
    (LOTTERY_CONSTANTS.NUMBERS_PER_DRAW / LOTTERY_CONSTANTS.TOTAL_NUMBERS) * 100;

  const oosFolds: OosFoldItem[] = useMemo(() => {
    const results = finalReport?.history ?? [];
    if (results.length === 0) return [];

    const chronological = [...results].reverse();
    const foldCount = Math.min(5, chronological.length);
    const foldSize = Math.floor(chronological.length / foldCount);

    return Array.from({ length: foldCount }, (_, idx) => {
      const start = idx * foldSize;
      const end = idx === foldCount - 1 ? chronological.length : start + foldSize;
      const block = chronological.slice(start, end);
      const meanHits = block.reduce((sum, r) => sum + r.hitCount, 0) / (block.length || 1);
      return {
        index: idx + 1,
        drawCount: block.length,
        meanHits: Number(meanHits.toFixed(3)),
        hitRatePct: Number(((meanHits / LOTTERY_CONSTANTS.NUMBERS_PER_DRAW) * 100).toFixed(2)),
      };
    });
  }, [finalReport]);

  const canOfferParityPublish =
    hasPendingGenomeChanges &&
    conformalWfResult?.status === "COMPLETED" &&
    conformalWfResult.verdict === "PARITY_WITH_BASELINE";

  return (
    <div className="w-full text-slate-200 font-sans pb-20 space-y-5">
      {/* Top Telemetry Ribbon & Console Header */}
      <div className="bg-slate-950/90 p-5 md:p-6 rounded-xl border border-slate-800 space-y-4">
        <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
              <span className="inline-flex items-center gap-1.5 text-cyan-400 font-semibold">
                <BrainCircuit size={14} /> Calibration Déterministe & Génome ADN
              </span>
              <span className="text-slate-600">|</span>
              <span
                className={
                  status === "running"
                    ? "text-cyan-300"
                    : hasPendingGenomeChanges
                    ? "text-amber-300"
                    : "text-emerald-400"
                }
              >
                {status === "running"
                  ? "● Optimisation en cours"
                  : hasPendingGenomeChanges
                  ? "● Candidat en attente de publication"
                  : "● Synchronisé avec Production"}
              </span>
            </div>

            <h2 className="text-xl md:text-2xl font-semibold text-white tracking-tight">
              Entraînement Continu & Calibration —{" "}
              <span className="text-emerald-400">{drawName}</span>
            </h2>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono text-slate-400 tabular-nums">
              <span>
                Réseau{" "}
                <strong className="text-slate-200 uppercase">
                  {networkId ?? "ISOLÉ"}
                </strong>{" "}
                ({networkId ? INTER_DRAW_NETWORKS[networkId].drawNames.length : 1})
              </span>
              <span className="text-slate-700">·</span>
              <span className={cleanHistory.length >= 15 ? "text-slate-200" : "text-amber-400"}>
                {isLoadingHistory
                  ? "Synchronisation..."
                  : `${cleanHistory.length} tirages isolés`}
              </span>
              <span className="text-slate-700">·</span>
              <span>Profondeur {engineConfig.temporalDepth}</span>
              <span className="text-slate-700">·</span>
              <span>{formatForcedOutsiderLabel(engineConfig.forcedOutsiderCount)}</span>
              {!hasMachineNumbers && (
                <>
                  <span className="text-slate-700">·</span>
                  <span className="text-amber-300">Sans machine (Transfert=0%)</span>
                </>
              )}
            </div>
          </div>

          {/* Global Action Toolbar */}
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setIsEvolutionDrawerOpen(true)}
              className="px-3 py-2 bg-slate-900 hover:bg-slate-800 text-slate-200 rounded-lg text-xs font-medium transition-colors border border-slate-700 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              title="Consulter l'historique d'évolution et la lignée ADN"
            >
              <History size={14} className="text-cyan-400" />
              <span>Lignage ADN</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setFineTuningWeights(liveWeights);
                setIsFineTuningOpen(true);
              }}
              className="px-3 py-2 bg-slate-900 hover:bg-slate-800 text-slate-200 rounded-lg text-xs font-medium transition-colors border border-slate-700 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              title={`Ajustement fin manuel des ${ACTIVE_ALGO_COUNT} canaux de l'ADN`}
            >
              <SlidersHorizontal size={14} className="text-emerald-400" />
              <span>Ajustement Fin</span>
            </button>

            <button
              type="button"
              onClick={handleExportDNA}
              className="p-2 bg-slate-900 hover:bg-slate-800 text-slate-300 rounded-lg transition-colors border border-slate-700 cursor-pointer"
              title="Exporter l'ADN actif en JSON"
            >
              <Download size={14} />
            </button>

            <button
              type="button"
              onClick={handleImportDNA}
              className="p-2 bg-slate-900 hover:bg-slate-800 text-slate-300 rounded-lg transition-colors border border-slate-700 cursor-pointer"
              title="Importer un profil ADN JSON"
            >
              <Upload size={14} />
            </button>

            <button
              type="button"
              onClick={() => setShowResetConfirm(true)}
              className="p-2 bg-slate-900 hover:bg-rose-950/50 text-slate-300 hover:text-rose-300 rounded-lg transition-colors border border-slate-700 hover:border-rose-500/40 cursor-pointer"
              title="Réinitialiser aux poids canoniques par défaut"
            >
              <RotateCw size={14} />
            </button>
          </div>
        </div>

        {/* Sub-Tabs Navigation */}
        <div className="flex items-center gap-2 pt-3 border-t border-slate-800/80 overflow-x-auto custom-scrollbar">
          {[
            { id: "training", label: "Entraînement Continu & Calibration", icon: Zap },
            { id: "feedback", label: "Feedback Neuronal Post-Tirage", icon: Radio },
          ].map((tab) => {
            const Icon = tab.icon;
            const isActive = activeSubTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  audioEngine.play("click");
                  setActiveSubTab(tab.id as SubTabType);
                }}
                className={`px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer border ${
                  isActive
                    ? "bg-indigo-600/20 border-indigo-400 text-white"
                    : "bg-slate-900/50 border-slate-800 text-slate-400 hover:text-slate-200"
                }`}
              >
                <Icon size={13} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* VIEW 1: ASYMMETRIC SPLIT CONSOLE */}
      {activeSubTab === "training" && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <TrainingConfigPanel
            preset={preset}
            status={status}
            generations={generations}
            sampleSize={sampleSize}
            maxHistoryLength={cleanHistory.length}
            optimizerType={optimizerType}
            bypassCache={bypassCache}
            hasPendingGenomeChanges={hasPendingGenomeChanges}
            isOnlineLearning={isOnlineLearning}
            isForensicStepping={isForensicStepping}
            isBenchmarking={isBenchmarking}
            benchmarkWindow={benchmarkWindow}
            benchmarkResult={benchmarkResult}
            dnaLineage={dnaLineage}
            rollingBackId={rollingBackId}
            lastMetrics={lastMetrics}
            onApplyPreset={applyPreset}
            onGenerationsChange={(val) => {
              setGenerations(val);
              setPreset("CUSTOM");
            }}
            onSampleSizeChange={(val) => {
              setSampleSize(val);
              setPreset("CUSTOM");
            }}
            onOptimizerChange={(opt) => {
              setOptimizerType(opt);
              setPreset("CUSTOM");
            }}
            onBypassCacheChange={setBypassCache}
            onStartTraining={startTraining}
            onStopTraining={stopTraining}
            onRunOnlineLearning={handleRunOnlineLearning}
            onRunForensicStep={handleRunForensicStep}
            onBenchmarkWindowChange={setBenchmarkWindow}
            onRunBenchmark={handleRunBenchmark}
            onRollbackDna={handleRollbackDna}
          />

          {/* Right Stage: Telemetry, Generalization, Positional DNA, Diagnostics & Conformal */}
          <div className="lg:col-span-8 space-y-5">
            {/* Evolution & Generalization KPI Strip + Publication Gate */}
            {(lastEvolution || hasPendingGenomeChanges) && (
              <div className="bg-slate-950/90 p-5 rounded-xl border border-slate-800 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
                  <div>
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200 flex items-center gap-2">
                      {lastEvolution?.isGeneralizable === false ? (
                        <ShieldAlert size={14} className="text-amber-400" />
                      ) : (
                        <CheckCircle2 size={14} className="text-emerald-400" />
                      )}
                      Bilan de Synthèse & Validation de Publication
                    </h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      {lastEvolution?.fromCache
                        ? "Restauré à l'identique depuis le cache déterministe (poids + configuration)"
                        : hasPendingGenomeChanges
                        ? "Un génome candidat diffère de la production active"
                        : "Génome synchronisé avec le registre actif"}
                    </p>
                  </div>

                  {hasPendingGenomeChanges && status !== "running" && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void applyWeights(false)}
                        className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Sparkles size={13} /> Sauvegarder dans le Modèle
                      </button>

                      {canOfferParityPublish && (
                        <button
                          type="button"
                          onClick={() => void applyWeights(true)}
                          className="px-3 py-2 bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/50 text-amber-200 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
                        >
                          Publier (Parité OOS)
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {lastEvolution && (
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs font-mono tabular-nums">
                    <div className="p-3 rounded-lg bg-slate-900/60 border border-slate-800">
                      <span className="text-[10px] text-slate-400 block">
                        Backtest (Base → Évolué)
                      </span>
                      <span className="text-sm font-bold text-white mt-0.5 block">
                        {lastEvolution.baselineReport?.score.toFixed(1) ?? "n/d"} →{" "}
                        {lastEvolution.report.score.toFixed(1)}
                      </span>
                      <span
                        className={`text-[11px] ${
                          lastEvolution.improvement >= 0 ? "text-emerald-400" : "text-rose-400"
                        }`}
                      >
                        {lastEvolution.improvement >= 0 ? "+" : ""}
                        {lastEvolution.improvement.toFixed(2)} pts
                        {lastEvolution.relativeGainPct != null
                          ? ` (${lastEvolution.relativeGainPct >= 0 ? "+" : ""}${lastEvolution.relativeGainPct.toFixed(1)}%)`
                          : ""}
                      </span>
                    </div>

                    <div className="p-3 rounded-lg bg-slate-900/60 border border-slate-800">
                      <span className="text-[10px] text-slate-400 block">
                        Généralisation Holdout
                      </span>
                      <span
                        className={`text-sm font-bold mt-0.5 block ${
                          lastEvolution.isGeneralizable === true
                            ? "text-emerald-400"
                            : lastEvolution.isGeneralizable === false
                            ? "text-amber-400"
                            : "text-slate-300"
                        }`}
                      >
                        {lastEvolution.isGeneralizable === true
                          ? "Validé OOS"
                          : lastEvolution.isGeneralizable === false
                          ? "Atténué (Surapp.)"
                          : "Non vérifiable"}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {lastEvolution.generalizationDetails
                          ? `Holdout ${lastEvolution.generalizationDetails.holdoutScore?.toFixed(1) ?? "n/d"} · p=${lastEvolution.generalizationDetails.bootstrapPValue.toFixed(3)}`
                          : "Échantillon court"}
                      </span>
                    </div>

                    <div className="p-3 rounded-lg bg-slate-900/60 border border-slate-800">
                      <span className="text-[10px] text-slate-400 block">
                        Ratio & Rejet Sigmoïde
                      </span>
                      <span className="text-sm font-bold text-cyan-300 mt-0.5 block">
                        {lastEvolution.overfittingRatio != null
                          ? `${lastEvolution.overfittingRatio.toFixed(3)}x`
                          : "n/d"}
                      </span>
                      <span className="text-[11px] text-slate-400">
                        {lastEvolution.generalizationDetails
                          ? `Rejet ${(lastEvolution.generalizationDetails.rejectionProbability * 100).toFixed(1)}% · d=${lastEvolution.generalizationDetails.bootstrapEffectSize.toFixed(2)}`
                          : "Sans holdout"}
                      </span>
                    </div>

                    <div className="p-3 rounded-lg bg-slate-900/60 border border-slate-800">
                      <span className="text-[10px] text-slate-400 block">
                        Qualité Ranking & Régime
                      </span>
                      <span className="text-sm font-bold text-white mt-0.5 block">
                        MRR {lastEvolution.report.mrr?.toFixed(3) ?? "n/d"} · Brier{" "}
                        {lastEvolution.report.brier_score?.toFixed(3) ?? "n/d"}
                      </span>
                      <span className="text-[11px] text-slate-400 truncate block">
                        {lastEvolution.regimeContext
                          ? `H=${lastEvolution.regimeContext.hurstExponent.toFixed(2)} · S=${lastEvolution.regimeContext.entropy.toFixed(2)}`
                          : lastEvolution.report.stabilityLabel}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Convergence Trajectory Chart */}
            <div className="bg-slate-950/80 p-5 rounded-xl border border-slate-800 space-y-4">
              <div className="flex flex-wrap justify-between items-center gap-2 pb-2.5 border-b border-slate-800/80">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200 flex items-center gap-2">
                    <LineChart size={15} className="text-cyan-400" /> Trajectoire de Convergence & Diversité Génétique
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    Fitness multi-objectif brute et diversité de population (1 − Σw²) génération par génération
                  </p>
                </div>

                {lastEvolution?.fromCache && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-mono text-cyan-300">
                    <Database size={12} /> Rejoué depuis cache déterministe
                  </span>
                )}
              </div>

              <div className="h-64 w-full">
                {evolutionData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart
                      data={evolutionData}
                      margin={{ top: 10, right: 10, left: -16, bottom: 0 }}
                    >
                      <defs>
                        <linearGradient id="fitGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#818cf8" stopOpacity={0.35} />
                          <stop offset="95%" stopColor="#818cf8" stopOpacity={0} />
                        </linearGradient>
                        <linearGradient id="divGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#06b6d4" stopOpacity={0.25} />
                          <stop offset="95%" stopColor="#06b6d4" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid
                        strokeDasharray="3 3"
                        vertical={false}
                        stroke="#1e293b"
                        opacity={0.7}
                      />
                      <XAxis dataKey="gen" tick={{ fill: "#94a3b8", fontSize: 11 }} />
                      <YAxis
                        yAxisId="left"
                        tick={{ fill: "#818cf8", fontSize: 11 }}
                        domain={["auto", "auto"]}
                      />
                      <YAxis
                        yAxisId="right"
                        orientation="right"
                        tick={{ fill: "#06b6d4", fontSize: 11 }}
                        domain={[0, 1]}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#020617",
                          borderColor: "#334155",
                          fontSize: "11px",
                          borderRadius: "8px",
                        }}
                        itemStyle={{ color: "#e2e8f0" }}
                        formatter={(value: any, name: any) => {
                          if (name === "Diversité Génétique" && typeof value === "number") {
                            return [`${(value * 100).toFixed(1)}%`, name];
                          }
                          return [value, name];
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: "11px" }} />
                      <Area
                        yAxisId="left"
                        type="monotone"
                        name="Fitness (meilleur génome)"
                        dataKey="bestFitness"
                        stroke="#818cf8"
                        strokeWidth={2}
                        fillOpacity={1}
                        fill="url(#fitGrad)"
                      />
                      <Line
                        yAxisId="left"
                        type="monotone"
                        name="Fitness (moyenne population)"
                        dataKey="avgFitness"
                        stroke="#c084fc"
                        strokeWidth={1.5}
                        strokeDasharray="4 3"
                        dot={false}
                        connectNulls
                      />
                      <Area
                        yAxisId="right"
                        type="monotone"
                        name="Diversité Génétique"
                        dataKey="diversity"
                        stroke="#06b6d4"
                        strokeWidth={1.5}
                        fillOpacity={1}
                        fill="url(#divGrad)"
                      />
                    </ComposedChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center text-slate-400 text-xs gap-2 border border-dashed border-slate-800 rounded-lg">
                    <Activity size={20} className="text-slate-500" />
                    <span>
                      En attente d'exécution — cliquez sur « Lancer l'Évolution » pour tracer la convergence.
                    </span>
                  </div>
                )}
              </div>
            </div>

            <TrainingPositionalSection
              positionalProfiles={positionalProfiles}
              liveWeights={liveWeights}
              history={cleanHistory}
            />

            <TrainingDiagnosticsSection
              differentialGenome={differentialGenome}
              logs={logs}
              isTrainingRunning={status === "running"}
              terminalEndRef={terminalEndRef}
              finalReport={finalReport}
              oosFolds={oosFolds}
              randomBaselineHitRatePct={randomBaselineHitRatePct}
              onOpenFineTuning={() => {
                setFineTuningWeights(liveWeights);
                setIsFineTuningOpen(true);
              }}
              onClearLogs={() => setLogs([])}
            />

            <TrainingConformalSection
              drawName={drawName}
              cleanHistoryLength={cleanHistory.length}
              conformalWfResult={conformalWfResult}
              isRunningConformalWf={isRunningConformalWf}
              networkWfResult={networkWfResult}
              isRunningNetworkWf={isRunningNetworkWf}
              onRunConformalCalibration={() => void handleRunConformalCalibration()}
              onRunNetworkWalkForward={() => void handleRunNetworkWalkForward()}
            />
          </div>
        </div>
      )}

      {/* VIEW 2: NEURAL FEEDBACK & CALIBRATION */}
      {activeSubTab === "feedback" && <NeuralFeedbackPanel drawName={drawName} />}

      <TrainingFineTuneModal
        isOpen={isFineTuningOpen}
        drawName={drawName}
        hasMachineNumbers={hasMachineNumbers}
        fineTuningWeights={fineTuningWeights}
        originalWeights={originalWeights}
        onClose={() => setIsFineTuningOpen(false)}
        onNudgeGene={handleNudgeGene}
        onResetLocal={() => setFineTuningWeights(originalWeights)}
        onPreviewLive={handlePreviewFineTunedWeights}
        onApply={() => void handleApplyFineTunedWeights()}
      />

      <TrainingEvolutionDrawer
        isOpen={isEvolutionDrawerOpen}
        onClose={() => setIsEvolutionDrawerOpen(false)}
        drawName={drawName}
      />

      <TrainingResetConfirmModal
        isOpen={showResetConfirm}
        drawName={drawName}
        onCancel={() => setShowResetConfirm(false)}
        onConfirm={() => void confirmResetToDefault()}
      />
    </div>
  );
};

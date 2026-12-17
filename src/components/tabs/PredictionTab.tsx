import React, { useState, useCallback, useMemo, useEffect } from "react";
import { useNexusStore, useUnifiedEngineConfig } from "../../store/useNexusStore";
import { NumberBall } from "../NumberBall";
import { TicketXRay } from "../TicketXRay";
import { useToast } from "../ui/Toast";
import { NeuralHeatmapGrid } from "../NeuralHeatmapGrid";
import { usePredictionGenerator } from "../../hooks/usePredictionGenerator";
import { useSession } from "../../hooks/useAuth";
import { ExplainabilityDrawer } from "../ExplainabilityDrawer";
import { audioEngine } from "../../utils/audioEngine";
import { TrainingEvolutionDrawer } from "../TrainingEvolutionDrawer";
import { PredictionFeatureLab } from "../prediction/PredictionFeatureLab";
import { PredictionNetworkDiagnostic } from "../prediction/PredictionNetworkDiagnostic";
import { PredictionComputationOverlay } from "../prediction/PredictionComputationOverlay";
import { GapRangeSequenceWidget } from "../prediction/GapRangeSequenceWidget";
import { PredictionVectorPortfolio } from "../prediction/PredictionVectorPortfolio";
import { XAPTransparencyPanel } from "../prediction/XAPTransparencyPanel";
import {
  PredictiveCalibrationAnalyticsDashboard,
  buildOofMetaChannelRows,
} from "../prediction/PredictiveCalibrationAnalyticsDashboard";
import { NeuralWeightsAuditDashboard } from "../prediction/NeuralWeightsAuditDashboard";
import { OracleScenarioMatrixDeck } from "../prediction/OracleScenarioMatrixDeck";
import { OosBenchmarkContractStrip } from "./backtest/OosBenchmarkContractStrip";
import { exportService, generateUnifiedForensicScenarioPDF } from "../../services/exportService";
import { evaluateAlgoEmpiricalProof } from "../../services/prediction/weightsManager";
import { refinalizePredictionSelection } from "../../services/prediction/predictionFinalize";
import { PREDICTION_SOURCE_LABELS } from "../../services/prediction/engineConfig";
import { saveTicket } from "../../services/userPreferencesService";
import {
  evaluateOracleBaseWalkForwardOos,
  type OracleBaseOosComparison,
} from "../../services/backtest/moduleOosValidators";
import {
  buildUnifiedForensicFromSimulationScenario,
  createSimulationScenarioRecord,
  saveSimulationScenario,
  setPendingWhatIfScenario,
} from "../../services/backtest/oosBenchmarkContract";
import { exportUnifiedScenarioToJSON } from "../../services/forensic/forensicProofStandard";
import {
  drawHasMachineNumbers,
  normalizeDrawName,
} from "../../constants";
import {
  ACTIVE_ALGO_COUNT,
  DEFAULT_ALGO_WEIGHTS,
  RETIRED_ALGO_WEIGHT_KEYS,
  TOTAL_ALGO_COUNT,
} from "../../shared/prediction.types";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import { AlgoWeights, Prediction } from "../../types";
import {
  Activity,
  Target,
  RefreshCw,
  AlertTriangle,
  BrainCircuit,
  Atom,
  Dna,
  ShieldCheck,
  TrendingUp,
  Cpu,
  WifiOff,
  FileText,
  Sliders,
  Layers,
  ShieldAlert,
  BookmarkPlus,
  Copy,
  Check,
  Eye,
  BarChart3,
  Grid,
  Play,
  Sparkles,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";

type OracleConsoleSubView =
  | "scenarios"
  | "xap_matrix"
  | "oos_bench"
  | "calibration"
  | "gaps";

export const PredictionTab = React.memo<{ drawName: string }>(({ drawName }) => {
  const { showToast } = useToast();

  const rawHistory = useNexusStore((state) => state.history);
  const history = React.useDeferredValue(rawHistory);
  const rawLastPrediction = useNexusStore((state) => state.lastPrediction);
  const lastPrediction = React.useDeferredValue(rawLastPrediction);
  const setActivePrediction = useNexusStore((state) => state.setActivePrediction);
  const setInspectingNumber = useNexusStore((state) => state.setInspectingNumber);
  const navigateToModule = useNexusStore((state) => state.navigateToModule);
  const engineConfig = useUnifiedEngineConfig();

  // Isolation stricte de la prédiction au nom du tirage actif (ZÉRO POLLUTION INTER-TIRAGES)
  const activePrediction = useMemo(() => {
    if (
      lastPrediction &&
      (!lastPrediction.drawName ||
        normalizeDrawName(lastPrediction.drawName) === normalizeDrawName(drawName))
    ) {
      return lastPrediction;
    }
    return null;
  }, [lastPrediction, drawName]);

  const nexusLoading = useNexusStore((state) => state.loading);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const refreshData = useNexusStore((state) => state.refreshData);

  const [showCyberFlags, setShowCyberFlags] = useState(false);
  const [isTrainingDashboardOpen, setIsTrainingDashboardOpen] = useState(false);
  const [isAuditDashboardOpen, setIsAuditDashboardOpen] = useState(false);
  const [isExportingForensicPDF, setIsExportingForensicPDF] = useState(false);
  const [activeConsoleView, setActiveConsoleView] =
    useState<OracleConsoleSubView>("scenarios");
  const [showTicketXRay, setShowTicketXRay] = useState(false);
  const [copiedTicket, setCopiedTicket] = useState(false);
  const [isSavingTicket, setIsSavingTicket] = useState(false);

  // Banc Walk-Forward OOS dédié à Oracle Base
  const [oosDepth, setOosDepth] = useState<12 | 20 | 30>(20);
  const [compareEpigenomeOos, setCompareEpigenomeOos] = useState(true);
  const [isEvaluatingOos, setIsEvaluatingOos] = useState(false);
  const [oosComparison, setOosComparison] = useState<OracleBaseOosComparison | null>(
    null
  );
  const [oosSavedNotice, setOosSavedNotice] = useState(false);

  const { session } = useSession();

  const [networkState, setNetworkState] = useState<{
    isOffline: boolean;
    checkingConnection: boolean;
    authStatus: "checking" | "authenticated" | "anonymous" | "error";
    userEmail: string | null;
    networkDiagnosticMessage: string;
  }>({
    isOffline: typeof navigator !== "undefined" ? !navigator.onLine : false,
    checkingConnection: false,
    authStatus: session?.user ? "authenticated" : "anonymous",
    userEmail: session?.user?.email ?? null,
    networkDiagnosticMessage:
      "Moteur connecté aux relais stochastiques locaux & distants.",
  });

  useEffect(() => {
    setNetworkState((prev) => ({
      ...prev,
      authStatus: session?.user ? "authenticated" : "anonymous",
      userEmail: session?.user?.email ?? null,
    }));
  }, [session]);

  const {
    isComputing,
    computingStep,
    computingProgress,
    activeDNA,
    quantumMode,
    setQuantumMode,
    chaosIndex,
    isOptimizing,
    optimizedWeights,
    liveEpigenomeGuidance,
    epigenomeBlendedWeights,
    currentEntropy,
    resolvedLearningRate,
    resolvedNoiseLevel,
    gameRegimeInfo,
    volatilityScore,
    activeHistory,
    runInference,
    applyEpigenomeCalibrationAndRun,
  } = usePredictionGenerator(drawName);

  // Réinitialiser les résultats OOS si le tirage change pour éviter toute fuite visuelle
  useEffect(() => {
    setOosComparison(null);
    setOosSavedNotice(false);
  }, [drawName]);

  useEffect(() => {
    const handleOnline = () => {
      setNetworkState((prev) => ({
        ...prev,
        isOffline: false,
        networkDiagnosticMessage:
          "Moteur connecté aux relais stochastiques distants.",
      }));
    };
    const handleOffline = () => {
      setNetworkState((prev) => ({
        ...prev,
        isOffline: true,
        networkDiagnosticMessage:
          "Mode hors-ligne : utilisation du moteur cybernétique autonome local (100% In-Browser).",
      }));
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  const formatPct = (value?: number | null) =>
    typeof value === "number" && Number.isFinite(value) ? `${value}%` : "n/d";
  const clampPct = (value?: number | null) =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.max(0, Math.min(100, value))
      : 0;

  // Adoption d'un scénario ou vecteur alternatif comme vecteur principal recalibré
  const handleAdoptScenarioTicket = useCallback(
    (numbers: number[], scenarioName: string) => {
      if (!activePrediction) return;
      const adoptedNums = [...numbers].sort((a, b) => a - b);
      const remainingCandidates = (activePrediction.candidates || []).filter(
        (c) => !adoptedNums.includes(c)
      );

      const matchingScenario = (activePrediction.simulationScenarios || []).find(
        (s) => s.scenarioName === scenarioName || s.scenarioId === scenarioName
      );
      const scenarioConfidence =
        typeof matchingScenario?.coherenceScore === "number" &&
        Number.isFinite(matchingScenario.coherenceScore)
          ? matchingScenario.coherenceScore
          : activePrediction.confidence;

      const baseAnalysis = (activePrediction.analysis || "")
        .replace(/\s*\[Scénario Actif\s*:[^\]]+\]/g, "")
        .trim();
      const analysisOverride = `${baseAnalysis} [Scénario Actif : ${scenarioName}]`.trim();
      const sourceLabel = `${PREDICTION_SOURCE_LABELS.scenario_adopted} · ${scenarioName}`;
      const sample =
        activeHistory.length > 0
          ? activeHistory
          : purifyHistoryForDraw(drawName, history);

      void (async () => {
        let updatedPrediction: Prediction;
        if (sample.length >= 5) {
          try {
            updatedPrediction = await refinalizePredictionSelection({
              drawName,
              history: sample,
              selection: adoptedNums,
              basePrediction: activePrediction,
              weights: {
                ...globalWeights,
                ...(optimizedWeights || {}),
                ...(activePrediction.walkForwardCalibration?.channelWeights || {}),
              } as AlgoWeights,
              config: engineConfig,
              sourceModule: "scenario_adopted",
              sourceLabel,
              candidates: remainingCandidates,
              analysisOverride,
              scenarioName,
            });
          } catch (err) {
            console.warn(
              "Re-finalisation scénario adopté ignorée, repli local:",
              err
            );
            updatedPrediction = {
              ...activePrediction,
              drawName: activePrediction.drawName || drawName,
              suggestedNumbers: adoptedNums,
              candidates: remainingCandidates,
              confidence: scenarioConfidence,
              scenarioName,
              sourceModule: "scenario_adopted",
              sourceLabel,
              analysis: analysisOverride,
            };
          }
        } else {
          updatedPrediction = {
            ...activePrediction,
            drawName: activePrediction.drawName || drawName,
            suggestedNumbers: adoptedNums,
            candidates: remainingCandidates,
            confidence: scenarioConfidence,
            scenarioName,
            sourceModule: "scenario_adopted",
            sourceLabel,
            analysis: analysisOverride,
          };
        }

        setActivePrediction(updatedPrediction, {
          sourceModule: "scenario_adopted",
          sourceLabel,
        });
        audioEngine.play("success");
        showToast(`Vecteur « ${scenarioName} » adopté et recalibré.`, "success");
      })();
    },
    [
      activePrediction,
      activeHistory,
      drawName,
      history,
      optimizedWeights,
      globalWeights,
      engineConfig,
      setActivePrediction,
      showToast,
    ]
  );

  const handleSavePrimaryTicket = useCallback(async () => {
    if (!activePrediction?.suggestedNumbers?.length) return;
    setIsSavingTicket(true);
    try {
      audioEngine.play("success");
      await saveTicket({
        drawName,
        numbers: [...activePrediction.suggestedNumbers].sort((a, b) => a - b),
        strategy:
          activePrediction.scenarioName
            ? `Oracle Base · ${activePrediction.scenarioName}`
            : `Oracle Base (${activePrediction.confidence}%)`,
      });
      showToast(
        `Ticket [${activePrediction.suggestedNumbers.join(" - ")}] enregistré au Portefeuille.`,
        "success"
      );
    } catch {
      showToast("Impossible d'enregistrer le ticket.", "error");
    } finally {
      setIsSavingTicket(false);
    }
  }, [activePrediction, drawName, showToast]);

  const handleCopyPrimaryTicket = useCallback(() => {
    if (!activePrediction?.suggestedNumbers?.length) return;
    audioEngine.play("click");
    const text = activePrediction.suggestedNumbers.join(" - ");
    navigator.clipboard.writeText(text);
    setCopiedTicket(true);
    showToast(`Ticket copié : ${text}`, "success");
    setTimeout(() => setCopiedTicket(false), 1800);
  }, [activePrediction, showToast]);

  const handleTriggerForensicReport = useCallback(async () => {
    audioEngine.play("click");
    if (!activePrediction) {
      showToast(
        "Veuillez d'abord générer une prédiction pour exporter le rapport forensic.",
        "info"
      );
      return;
    }

    setIsExportingForensicPDF(true);
    try {
      const sample =
        activeHistory.length > 0
          ? activeHistory
          : purifyHistoryForDraw(drawName, history);
      const hasMachineData = drawHasMachineNumbers(drawName, sample);
      const proofs = evaluateAlgoEmpiricalProof(drawName, sample);

      await exportService.generateForensicStochasticReportPDF({
        drawName,
        suggestedNumbers: activePrediction.suggestedNumbers,
        candidates: activePrediction.candidates,
        confidence: activePrediction.confidence,
        stabilityScore: activePrediction.stabilityScore,
        realityAlignment: activePrediction.realityAlignment,
        currentEntropy,
        gameRegimeInfo: gameRegimeInfo
          ? {
              regime: gameRegimeInfo.regime,
              hurst: gameRegimeInfo.hurst,
              chaosDimension: gameRegimeInfo.chaosDimension,
              weylDiscrepancy: gameRegimeInfo.weylDiscrepancy,
              entropy: currentEntropy,
              volatility: volatilityScore,
            }
          : undefined,
        resolvedNoiseLevel,
        resolvedLearningRate,
        appliedWeights: (activePrediction.walkForwardCalibration?.channelWeights ||
          optimizedWeights ||
          globalWeights) as Record<string, number>,
        empiricalProofs: proofs as any,
        breakdown: activePrediction.breakdown as any,
        analysis: activePrediction.analysis,
        hasMachineData,
      });

      showToast("Rapport Forensic exporté avec succès (PDF).", "success");
    } catch (error) {
      console.error("Forensic export failed:", error);
      showToast("Erreur lors de la génération du rapport forensic.", "error");
    } finally {
      setIsExportingForensicPDF(false);
    }
  }, [
    activePrediction,
    drawName,
    history,
    activeHistory,
    currentEntropy,
    gameRegimeInfo,
    volatilityScore,
    resolvedNoiseLevel,
    resolvedLearningRate,
    optimizedWeights,
    globalWeights,
    showToast,
  ]);

  // Validation Walk-Forward OOS dédiée Oracle Base
  const handleRunOracleOos = useCallback(async () => {
    const sample =
      activeHistory.length > 0
        ? activeHistory
        : purifyHistoryForDraw(drawName, history);
    if (sample.length < 10) {
      showToast(
        "Au moins 10 tirages réels purifiés sont requis pour l'évaluation OOS.",
        "info"
      );
      return;
    }
    setIsEvaluatingOos(true);
    setOosSavedNotice(false);
    audioEngine.play("loading");
    try {
      const baseW = {
        ...DEFAULT_ALGO_WEIGHTS,
        ...(optimizedWeights || globalWeights || {}),
      } as AlgoWeights;
      const comparison = await evaluateOracleBaseWalkForwardOos({
        drawName,
        history: sample,
        weights: baseW,
        temporalDepth: engineConfig.temporalDepth,
        quantumMode,
        resolvedNoiseLevel,
        epigenomeWeights:
          compareEpigenomeOos && epigenomeBlendedWeights
            ? epigenomeBlendedWeights
            : null,
        depth: oosDepth,
      });
      setOosComparison(comparison);
      audioEngine.play("success");
      showToast(
        `Validation OOS complétée sur ${comparison.activeMetrics.evaluatedDraws} tirages.`,
        "success"
      );
    } catch (err) {
      console.error("[Oracle Base OOS Error]:", err);
      audioEngine.play("error");
      showToast("Erreur lors de l'évaluation Walk-Forward OOS.", "error");
    } finally {
      setIsEvaluatingOos(false);
    }
  }, [
    activeHistory,
    drawName,
    history,
    optimizedWeights,
    globalWeights,
    engineConfig.temporalDepth,
    quantumMode,
    resolvedNoiseLevel,
    compareEpigenomeOos,
    epigenomeBlendedWeights,
    oosDepth,
    showToast,
  ]);

  const buildOracleScenarioRecord = useCallback(() => {
    if (!oosComparison) return null;
    return createSimulationScenarioRecord({
      sourceModule: "walk_forward",
      label: `Oracle Base${quantumMode ? " Quantique" : ""} · W=${engineConfig.temporalDepth} · ${oosComparison.activeMetrics.evaluatedDraws} OOS`,
      drawName,
      weights: oosComparison.effectiveWeights,
      engineConfig: {
        temporalDepth: engineConfig.temporalDepth,
        isForensicOptimized: engineConfig.isForensicOptimized,
        useSpatioTemporalHawkes: engineConfig.useSpatioTemporalHawkes,
        adversarialMode: engineConfig.adversarialMode,
        forcedOutsiderCount: engineConfig.forcedOutsiderCount,
      },
      simulationParams: {
        depth: oosComparison.activeMetrics.evaluatedDraws,
        strategy: quantumMode ? "ORACLE_QUANTUM" : "ORACLE_BASE",
        initialBankroll: 50000,
        unitBet: 200,
        payoutModel: "STANDARD",
      },
      oosMetrics: oosComparison.activeMetrics,
    });
  }, [oosComparison, quantumMode, engineConfig, drawName]);

  const handleSaveOracleScenario = useCallback(() => {
    const rec = buildOracleScenarioRecord();
    if (!rec) return;
    saveSimulationScenario(rec);
    setOosSavedNotice(true);
    audioEngine.play("success");
    showToast(`Scénario « ${rec.label} » archivé dans le Coffre Unifié.`, "success");
  }, [buildOracleScenarioRecord, showToast]);

  const handleExportOracleOosJSON = useCallback(() => {
    const rec = buildOracleScenarioRecord();
    if (!rec) return;
    audioEngine.play("click");
    exportUnifiedScenarioToJSON(
      buildUnifiedForensicFromSimulationScenario(rec, activeHistory)
    );
    showToast("Benchmark Oracle Base OOS exporté en JSON.", "success");
  }, [buildOracleScenarioRecord, activeHistory, showToast]);

  const handleExportOracleOosPDF = useCallback(async () => {
    const rec = buildOracleScenarioRecord();
    if (!rec) return;
    try {
      audioEngine.play("click");
      await generateUnifiedForensicScenarioPDF(
        buildUnifiedForensicFromSimulationScenario(rec, activeHistory)
      );
      showToast("Rapport OOS Oracle Base exporté en PDF.", "success");
    } catch (err: any) {
      showToast("Erreur export PDF : " + (err?.message || "inconnue"), "error");
    }
  }, [buildOracleScenarioRecord, activeHistory, showToast]);

  const handleOpenOracleWhatIf = useCallback(() => {
    const rec = buildOracleScenarioRecord();
    if (!rec) return;
    audioEngine.play("click");
    setPendingWhatIfScenario(rec);
    navigateToModule("Simulation", "what_if");
  }, [buildOracleScenarioRecord, navigateToModule]);

  const checkNetworkAndAuth = useCallback(async () => {
    setNetworkState((prev) => ({ ...prev, checkingConnection: true }));
    const online = typeof navigator !== "undefined" ? navigator.onLine : true;
    setNetworkState((prev) => ({
      ...prev,
      isOffline: !online,
      checkingConnection: false,
      authStatus: session?.user ? "authenticated" : "anonymous",
      userEmail: session?.user?.email ?? null,
      networkDiagnosticMessage: online
        ? "Moteur connecté aux relais stochastiques distants."
        : "Mode hors-ligne : utilisation du moteur cybernétique autonome local (100% In-Browser).",
    }));
  }, [session]);

  // Décompte réel des canaux actifs vs retirés (zéro machine si tirage sans machine)
  const effectiveActiveAlgosCount = useMemo(() => {
    const hasMachine = drawHasMachineNumbers(drawName, activeHistory);
    return hasMachine ? ACTIVE_ALGO_COUNT : ACTIVE_ALGO_COUNT - 1;
  }, [drawName, activeHistory]);

  if (nexusLoading && history.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[360px] gap-4 bg-slate-950 border border-slate-800 rounded-2xl p-8">
        <Cpu className="text-indigo-400 animate-spin" size={28} />
        <p className="text-xs font-mono uppercase tracking-widest text-slate-400">
          Initialisation Oracle Base · {drawName}
        </p>
      </div>
    );
  }

  return (
    <div className="w-full mx-auto space-y-5 pb-20">
      {/* Alerte mode hors-ligne si applicable */}
      {networkState.isOffline && (
        <div className="bg-rose-950/20 border border-rose-500/30 text-rose-300 px-4 py-3 rounded-xl text-xs flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-center sm:text-left">
            <WifiOff size={15} className="shrink-0 text-rose-400" />
            <span>
              Mode hors-ligne actif : calcul exécuté localement par le moteur déterministe 100% In-Browser.
            </span>
          </div>
          <button
            type="button"
            onClick={checkNetworkAndAuth}
            disabled={networkState.checkingConnection}
            className="text-[11px] font-mono font-bold uppercase tracking-wider bg-slate-950 hover:bg-slate-800 px-3 py-1.5 rounded-lg border border-rose-500/30 transition-colors shrink-0 inline-flex items-center gap-1.5 text-rose-300 cursor-pointer"
          >
            <RefreshCw
              size={11}
              className={networkState.checkingConnection ? "animate-spin" : ""}
            />
            <span>Tester</span>
          </button>
        </div>
      )}

      {/* BARRE DE COMMANDE & TÉLÉMÉTRIE PERSISTANTE (Toujours accessible) */}
      <section className="bg-slate-950/95 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          {/* Identité & Métadonnées unboxed */}
          <div className="flex items-start sm:items-center gap-3.5 min-w-0">
            <div className="p-2.5 rounded-xl bg-indigo-950/60 border border-indigo-500/30 text-indigo-400 shrink-0">
              <Target size={22} />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400 tabular-nums">
                <span className="text-indigo-400 font-bold uppercase">
                  ● Oracle Base · Déterministe & XAP
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-white font-semibold">{drawName}</span>
                <span aria-hidden="true">·</span>
                <span>{activeHistory.length} tirages réels</span>
                <span aria-hidden="true">·</span>
                <span>{effectiveActiveAlgosCount} canaux</span>
                {gameRegimeInfo && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-cyan-300">
                      H = {gameRegimeInfo.hurst.toFixed(3)}
                    </span>
                  </>
                )}
                {activePrediction?.scenarioName && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-emerald-400 font-bold">
                      Scénario : {activePrediction.scenarioName}
                    </span>
                  </>
                )}
              </div>
              <h2 className="text-lg sm:text-xl font-black text-white uppercase tracking-tight truncate">
                {activePrediction
                  ? `Convergence Absolue — ${activeDNA}`
                  : "Poste d'Inférence Déterministe 5/90"}
              </h2>
            </div>
          </div>

          {/* Contrôles permanents du moteur */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                audioEngine.play("click");
                setQuantumMode(!quantumMode);
              }}
              className={`px-3 py-2 rounded-xl border text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                quantumMode
                  ? "bg-indigo-600/25 border-indigo-500/60 text-indigo-200"
                  : "bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800 hover:text-white"
              }`}
              title="Relaxation thermique continue des poids vers l'entropie maximale proportionnelle au bruit mesuré"
            >
              <Atom size={14} className={quantumMode ? "text-indigo-300" : ""} />
              <span>Quantique {quantumMode ? "ON" : "OFF"}</span>
            </button>

            <button
              type="button"
              onClick={applyEpigenomeCalibrationAndRun}
              disabled={isOptimizing || isComputing || activeHistory.length < 5}
              className="px-3 py-2 rounded-xl border border-cyan-500/40 bg-cyan-950/30 hover:bg-cyan-900/40 text-cyan-300 text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
              title="Appliquer la régulation continue EpiGenome-SQ (génétique + séquençage + épistasie) par transaction canonique et relancer l'inférence"
            >
              <Dna size={14} className={isOptimizing ? "animate-spin" : ""} />
              <span>
                {isOptimizing
                  ? "Régulation..."
                  : liveEpigenomeGuidance
                    ? `EpiGenome γ=${(liveEpigenomeGuidance.applyFactor * 100).toFixed(0)}%`
                    : "Calibrer EpiGenome"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                audioEngine.play("click");
                setShowCyberFlags(!showCyberFlags);
              }}
              className={`px-3 py-2 rounded-xl border text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                showCyberFlags
                  ? "bg-amber-600/20 border-amber-500/50 text-amber-300"
                  : "bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800 hover:text-white"
              }`}
            >
              <Sliders size={14} />
              <span>Paramètres (W={engineConfig.temporalDepth})</span>
            </button>

            <button
              type="button"
              onClick={() => setIsTrainingDashboardOpen(true)}
              className="px-3 py-2 rounded-xl border border-slate-800 bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              title="Inspecter l'historique d'évolution des poids ADN"
            >
              <TrendingUp size={14} className="text-emerald-400" />
              <span className="hidden sm:inline">Évolution</span>
            </button>

            <button
              type="button"
              onClick={() => setIsAuditDashboardOpen(true)}
              className="px-3 py-2 rounded-xl border border-slate-800 bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              title="Auditer et recalibrer manuellement les poids algorithmiques"
            >
              <BrainCircuit size={14} className="text-indigo-400" />
              <span className="hidden sm:inline">Audit Poids</span>
            </button>

            {activePrediction && (
              <button
                type="button"
                onClick={handleTriggerForensicReport}
                disabled={isExportingForensicPDF || isComputing}
                className="px-3 py-2 rounded-xl border border-indigo-500/30 bg-indigo-950/40 hover:bg-indigo-900/50 text-indigo-300 text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-50"
                title="Exporter le rapport forensic stochastique en PDF"
              >
                <FileText size={14} />
                <span className="hidden md:inline">
                  {isExportingForensicPDF ? "Export..." : "PDF Forensic"}
                </span>
              </button>
            )}

            <button
              type="button"
              onClick={() => runInference()}
              disabled={isComputing || activeHistory.length < 5}
              className="px-4 py-2 rounded-xl border border-indigo-400/50 bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45 disabled:cursor-not-allowed"
            >
              <RefreshCw size={14} className={isComputing ? "animate-spin" : ""} />
              <span>
                {isComputing
                  ? "Calcul..."
                  : activePrediction
                    ? "Relancer"
                    : "Lancer l'Inférence"}
              </span>
            </button>
          </div>
        </div>

        {/* Panneau Paramètres Causaux Inline (toujours accessible) */}
        <PredictionFeatureLab
          showCyberFlags={showCyberFlags}
          setShowCyberFlags={setShowCyberFlags}
        />
      </section>

      {/* OVERLAY DE CALCUL SI AUCUNE PRÉDICTION ENCORE */}
      {isComputing && !activePrediction && (
        <PredictionComputationOverlay
          isComputing={isComputing}
          computingStep={computingStep}
          historyLength={activeHistory.length}
          progress={computingProgress}
        />
      )}

      {/* ÉTAT INITIAL / EMPTY STATE */}
      {!activePrediction && !isComputing && (
        <section className="bg-slate-950/95 border border-slate-800 rounded-2xl p-6 sm:p-10 space-y-6">
          <div className="max-w-2xl mx-auto text-center space-y-3">
            <h3 className="text-2xl font-black text-white uppercase tracking-tight">
              Moteur Prédictif {effectiveActiveAlgosCount} Canaux · Isolation Stricte
            </h3>
            <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
              Pipeline 100% déterministe sur les données réelles de{" "}
              <strong className="text-white">{drawName}</strong> ({effectiveActiveAlgosCount}/
              {TOTAL_ALGO_COUNT} canaux actifs
              {RETIRED_ALGO_WEIGHT_KEYS.size > 0
                ? `, ${RETIRED_ALGO_WEIGHT_KEYS.size} retirés`
                : ""}
              {effectiveActiveAlgosCount < ACTIVE_ALGO_COUNT
                ? ", canal machine neutralisé"
                : ""}) : inférence bayésienne,
              analyses spectrales FFT, champs d&apos;Ising, processus de Hawkes,
              attributions Shapley et calibration Out-Of-Fold contre l&apos;hypothèse
              nulle 5/90.
            </p>
          </div>

          <PredictionNetworkDiagnostic
            networkState={networkState}
            checkNetworkAndAuth={checkNetworkAndAuth}
          />

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 max-w-4xl mx-auto">
            <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1.5">
              <div className="text-[10px] font-mono uppercase tracking-wider text-indigo-400 font-bold">
                Exécution Locale & Workers
              </div>
              <div className="text-sm font-black text-white font-mono tabular-nums">
                {effectiveActiveAlgosCount} canaux actifs · W={engineConfig.temporalDepth}
              </div>
              <p className="text-[11px] text-slate-400">
                Markov, Poisson, Hawkes, FFT, Lyapunov, Entropie, Résidus ESN.
              </p>
            </div>

            <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1.5">
              <div className="text-[10px] font-mono uppercase tracking-wider text-amber-400 font-bold">
                Isolation Hermétique Par Tirage
              </div>
              <div className="text-sm font-black text-white truncate">
                Tirage Isolé ({drawName})
              </div>
              <p className="text-[11px] text-slate-400">
                Zéro fuite inter-tirages · Historique strictement cloisonné.
              </p>
            </div>

            <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1.5">
              <div className="text-[10px] font-mono uppercase tracking-wider text-cyan-400 font-bold">
                Régulation EpiGenome-SQ
              </div>
              <div className="text-sm font-black text-white font-mono tabular-nums">
                {liveEpigenomeGuidance
                  ? `γ = ${(liveEpigenomeGuidance.applyFactor * 100).toFixed(1)}% · ${liveEpigenomeGuidance.summary.overallHealthScore.toFixed(0)}%`
                  : "En attente d'historique (≥ 5)"}
              </div>
              <p className="text-[11px] text-slate-400 truncate">
                {liveEpigenomeGuidance
                  ? liveEpigenomeGuidance.summary.sequenceSignature
                  : "Séquençage ADN en ligne"}
              </p>
            </div>
          </div>

          {activeHistory.length === 0 ? (
            <div className="max-w-lg mx-auto p-5 rounded-xl bg-amber-950/20 border border-amber-500/30 text-center space-y-3">
              <div className="inline-flex items-center gap-2 text-xs font-mono font-bold uppercase tracking-wider text-amber-300">
                <ShieldAlert size={16} />
                <span>Tirages réels requis (0 en base)</span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Aucune inférence n&apos;est formulée sur des données synthétiques.
                Synchronisez les tirages officiels pour{" "}
                <strong className="text-white">{drawName}</strong>.
              </p>
              <button
                type="button"
                onClick={() => refreshData(drawName, true)}
                className="w-full py-3 px-4 bg-amber-600 hover:bg-amber-500 text-white font-mono font-bold text-xs uppercase tracking-wider rounded-xl inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <RefreshCw size={14} />
                <span>Synchroniser les tirages réels</span>
              </button>
            </div>
          ) : (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                onClick={() => runInference()}
                disabled={isComputing || activeHistory.length < 5}
                className="px-8 py-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 border border-indigo-400/50 text-white font-mono font-bold text-xs uppercase tracking-widest inline-flex items-center gap-2.5 transition-colors cursor-pointer disabled:opacity-50"
              >
                <Activity size={16} />
                <span>Lancer la génération Oracle Base</span>
              </button>
            </div>
          )}
        </section>
      )}

      {/* WORKBENCH ACTIF LORSQU'UNE PRÉDICTION EXISTE */}
      <div className="relative">
        {isComputing && activePrediction && (
          <div className="absolute inset-0 z-40 bg-slate-950/80 backdrop-blur-sm rounded-2xl flex items-center justify-center p-4">
            <div className="w-full max-w-xl">
              <PredictionComputationOverlay
                isComputing={isComputing}
                computingStep={computingStep}
                historyLength={activeHistory.length}
                progress={computingProgress}
              />
            </div>
          </div>
        )}

        {activePrediction && (
          <div className="space-y-6">
            {/* STAGE SUPÉRIEUR : Vecteur Formulé (8 col) + Topologie & Diagnostic (4 col) */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* GAUCHE : Vecteur Formulé MAP + Orbitales + Actions Ticket */}
              <div className="lg:col-span-8 bg-slate-950/95 border border-slate-800 rounded-2xl p-6 sm:p-7 flex flex-col justify-between space-y-6">
                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 border-b border-slate-800/80 pb-4">
                  <div className="space-y-1">
                    <div className="text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-indigo-400 flex items-center gap-1.5">
                      <Sparkles size={12} />
                      <span>
                        Vecteur Formulé ·{" "}
                        {activePrediction.sourceLabel ||
                          (activePrediction.sourceModule
                            ? PREDICTION_SOURCE_LABELS[activePrediction.sourceModule]
                            : "Oracle Base")}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <h3 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
                        Sélection Optimale MAP
                      </h3>
                      {chaosIndex > 0 && (
                        <div
                          className="bg-amber-950/40 border border-amber-500/30 text-amber-400 p-1.5 rounded-lg"
                          style={{ opacity: 0.35 + 0.65 * chaosIndex }}
                          title={`Indice de chaos continu : ${(chaosIndex * 100).toFixed(1)}%`}
                        >
                          <AlertTriangle size={16} />
                        </div>
                      )}
                    </div>
                    {activePrediction.appliedInferenceConfig && (
                      <div className="text-[10px] font-mono text-slate-400 tabular-nums">
                        W={activePrediction.appliedInferenceConfig.temporalDepth} ·
                        Outsiders=
                        {activePrediction.appliedInferenceConfig.forcedOutsiderCount ??
                          "Auto"}
                        {activePrediction.appliedInferenceConfig.isForensicOptimized
                          ? " · Forensic"
                          : ""}
                        {activePrediction.appliedInferenceConfig.useSpatioTemporalHawkes
                          ? " · Hawkes"
                          : ""}
                        {activePrediction.appliedInferenceConfig.adversarialMode
                          ? " · Anti-Leurres"
                          : ""}
                        {quantumMode ? " · Quantique" : ""}
                      </div>
                    )}
                  </div>

                  <div
                    className="px-4 py-2.5 bg-slate-900 border border-slate-800 rounded-xl flex items-center gap-3 shrink-0"
                    aria-label={`Moyenne marginale estimée : ${activePrediction.confidence} %. Ce score n'est pas la probabilité de gain du ticket.`}
                  >
                    <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                      Moyenne marginale estimée
                    </span>
                    <span className="text-2xl font-black font-mono tabular-nums text-indigo-400">
                      {activePrediction.confidence}%
                    </span>
                  </div>
                </div>
                <p className="text-xs text-slate-500 leading-relaxed">
                  Cette valeur résume les scores marginaux moyens des numéros
                  retenus; elle ne représente pas la probabilité que le ticket
                  complet gagne.
                </p>

                {/* Boules MAP Principales (clic -> inspecte dans XAP) */}
                <div className="flex flex-wrap gap-3 sm:gap-5 justify-center items-center py-4">
                  {activePrediction.suggestedNumbers.map((num, i) => (
                    <motion.button
                      type="button"
                      key={num}
                      initial={{ scale: 0.85, opacity: 0 }}
                      animate={{ scale: 1, opacity: 1 }}
                      transition={{ delay: i * 0.05 }}
                      onClick={() => {
                        audioEngine.play("click");
                        setInspectingNumber(num);
                      }}
                      className="cursor-pointer group flex flex-col items-center gap-1"
                      title={`Inspecter l'attribution XAP du numéro #${num}`}
                    >
                      <NumberBall number={num} size="xl" isAttractor />
                      <span className="text-[9px] font-mono text-slate-500 group-hover:text-cyan-400 transition-colors">
                        XAP #{num}
                      </span>
                    </motion.button>
                  ))}
                </div>

                {/* Orbitales Secondaires (cliquables) */}
                {activePrediction.candidates.length > 0 && (
                  <div className="pt-4 border-t border-slate-800/80 space-y-2.5">
                    <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wider text-slate-400">
                      <span className="flex items-center gap-1.5">
                        <Atom size={12} className="text-cyan-400" />
                        Orbitales Secondaires (Top 10 Périphériques)
                      </span>
                      <span>Cliquer une boule pour ouvrir l&apos;attribution XAP</span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {activePrediction.candidates.slice(0, 10).map((num) => (
                        <button
                          type="button"
                          key={num}
                          onClick={() => {
                            audioEngine.play("click");
                            setInspectingNumber(num);
                          }}
                          className="cursor-pointer hover:scale-105 transition-transform"
                          title={`Inspecter la boule orbitale #${num}`}
                        >
                          <NumberBall number={num} size="sm" glow={false} />
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Barre d'action directe du ticket */}
                <div className="pt-4 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSavePrimaryTicket}
                      disabled={isSavingTicket}
                      className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <BookmarkPlus size={14} />
                      <span>
                        {isSavingTicket ? "Sauvegarde..." : "Sauver Ticket"}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={handleCopyPrimaryTicket}
                      className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      {copiedTicket ? (
                        <>
                          <Check size={14} className="text-emerald-400" />
                          <span className="text-emerald-400">Copié</span>
                        </>
                      ) : (
                        <>
                          <Copy size={14} />
                          <span>Copier</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        audioEngine.play("click");
                        setShowTicketXRay(!showTicketXRay);
                      }}
                      className={`px-3.5 py-2 rounded-xl border text-xs font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                        showTicketXRay
                          ? "bg-cyan-600/20 border-cyan-500/50 text-cyan-300"
                          : "bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300"
                      }`}
                    >
                      <Eye size={14} />
                      <span>X-Ray Ticket</span>
                    </button>
                  </div>

                  <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                    {activePrediction.suggestedNumbers.join(" · ")}
                  </span>
                </div>

                {showTicketXRay && (
                  <div className="pt-2">
                    <TicketXRay
                      numbers={activePrediction.suggestedNumbers}
                      score={activePrediction.confidence}
                      showTitle={true}
                    />
                  </div>
                )}
              </div>

              {/* DROITE : Topologie & Diagnostic Cybernétique */}
              <div className="lg:col-span-4 space-y-4">
                <div className="bg-slate-950/95 border border-slate-800 rounded-2xl p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h4 className="text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-slate-400 flex items-center gap-1.5">
                      <Activity size={13} className="text-indigo-400" />
                      Topologie de Décision
                    </h4>
                  </div>

                  <div className="grid grid-cols-2 gap-3 pb-3 border-b border-slate-800/80">
                    <div>
                      <div className="text-2xl font-black font-mono tabular-nums text-indigo-400">
                        {activePrediction.confidence}%
                      </div>
                      <div className="text-[10px] font-mono uppercase text-slate-500">
                        Moyenne marginale estimée
                      </div>
                    </div>
                    <div className="border-l border-slate-800 pl-3">
                      <div className="text-2xl font-black font-mono tabular-nums text-emerald-400">
                        {formatPct(activePrediction.realityAlignment)}
                      </div>
                      <div className="text-[10px] font-mono uppercase text-slate-500">
                        Alignement ADN Réel
                      </div>
                    </div>
                  </div>

                  <p className="text-xs text-slate-400 leading-relaxed">
                    {activePrediction.analysis}
                  </p>
                </div>

                <div className="bg-slate-950/95 border border-slate-800 rounded-2xl p-5 space-y-3.5">
                  <h4 className="text-[10px] font-mono font-bold uppercase tracking-[0.18em] text-slate-400 flex items-center gap-1.5">
                    <BrainCircuit size={13} className="text-indigo-400" />
                    Diagnostic Cybernétique
                  </h4>

                  <div>
                    <div className="flex justify-between items-center text-xs mb-1">
                      <span className="text-slate-400">Robustesse Inférence</span>
                      <span className="font-mono font-bold text-indigo-400 tabular-nums">
                        {formatPct(activePrediction.stabilityScore)}
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-slate-900 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-indigo-500 transition-all duration-500"
                        style={{ width: `${clampPct(activePrediction.stabilityScore)}%` }}
                      />
                    </div>
                  </div>

                  {activePrediction.diversityMetrics && (
                    <div>
                      <div className="flex justify-between items-center text-xs mb-1">
                        <span className="text-slate-400">Diversité Génétique</span>
                        <span className="font-mono font-bold text-emerald-400 tabular-nums">
                          {(
                            activePrediction.diversityMetrics.diversityScore * 100
                          ).toFixed(1)}
                          %
                        </span>
                      </div>
                      <div className="w-full h-1.5 bg-slate-900 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-emerald-500 transition-all duration-500"
                          style={{
                            width: `${
                              activePrediction.diversityMetrics.diversityScore * 100
                            }%`,
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {activePrediction.walkForwardCalibration && (
                    <div className="pt-2.5 border-t border-slate-800/80 space-y-1 text-[11px] font-mono tabular-nums">
                      <div className="flex justify-between items-center">
                        <span className="text-slate-400 font-sans flex items-center gap-1">
                          <ShieldCheck size={12} className="text-emerald-400" />
                          Brier Skill (OOF)
                        </span>
                        <span
                          className={`font-bold ${
                            activePrediction.walkForwardCalibration.brierSkillScore >= 0
                              ? "text-emerald-400"
                              : "text-amber-400"
                          }`}
                        >
                          {activePrediction.walkForwardCalibration.brierSkillScore > 0
                            ? "+"
                            : ""}
                          {(
                            activePrediction.walkForwardCalibration.brierSkillScore * 100
                          ).toFixed(2)}
                          %
                        </span>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-slate-500 font-sans">Brier OOF</span>
                        <span className="text-slate-300">
                          {activePrediction.walkForwardCalibration.brierScore.toFixed(4)}
                        </span>
                      </div>
                      <div className="flex justify-between items-center">
                        <span className="text-slate-500 font-sans">Fiabilité</span>
                        <span className="text-indigo-300">
                          {activePrediction.walkForwardCalibration.empiricalReliabilityScore.toFixed(
                            1
                          )}
                          %
                        </span>
                      </div>
                    </div>
                  )}

                  {activePrediction.empiricalSkill && (
                    <div className="pt-2.5 border-t border-slate-800/80 space-y-1 text-[11px] font-mono tabular-nums">
                      <div className="flex justify-between items-center">
                        <span className="text-slate-400 font-sans">
                          Signal vs Loi 5/90
                        </span>
                        <span
                          className={`font-bold ${
                            activePrediction.empiricalSkill.shrinkage >= 0.15
                              ? "text-emerald-400"
                              : activePrediction.empiricalSkill.shrinkage > 0.02
                                ? "text-cyan-400"
                                : "text-amber-400"
                          }`}
                        >
                          λ={(activePrediction.empiricalSkill.shrinkage * 100).toFixed(1)}% ·
                          ×{activePrediction.empiricalSkill.liftVsUniform.toFixed(2)}
                        </span>
                      </div>
                      {activePrediction.walkForwardCalibration?.oofMetaChannelWeights && (() => {
                        const oofSummary = buildOofMetaChannelRows(
                          activePrediction.walkForwardCalibration.oofMetaChannelWeights,
                          activePrediction.walkForwardCalibration.channelWeights,
                          activePrediction.empiricalSkill.shrinkage
                        );
                        const topOof = oofSummary.rows[0];
                        if (!oofSummary.hasLearnedWeights || !topOof || topOof.learnedWeight === null) {
                          return null;
                        }
                        return (
                          <div className="flex justify-between items-center text-[10px] text-slate-400">
                            <span className="font-sans truncate pr-2">Méta-canal OOF leader</span>
                            <span className="text-cyan-300 font-semibold shrink-0">
                              {topOof.label} ({(topOof.learnedWeight * 100).toFixed(1)}%)
                            </span>
                          </div>
                        );
                      })()}
                    </div>
                  )}

                  {activePrediction.epigenomeSummary && (
                    <div className="pt-2.5 border-t border-slate-800/80 space-y-1 text-[11px] font-mono tabular-nums">
                      <div className="flex justify-between items-center">
                        <span className="text-slate-400 font-sans flex items-center gap-1">
                          <Dna size={12} className="text-cyan-400" />
                          EpiGenome-SQ
                        </span>
                        <span className="text-cyan-300 font-bold">
                          γ={(activePrediction.epigenomeSummary.applyFactor * 100).toFixed(1)}% ·
                          {activePrediction.epigenomeSummary.overallHealthScore.toFixed(0)}%
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-400 truncate">
                        {activePrediction.epigenomeSummary.sequenceSignature}
                      </div>
                      {activePrediction.epigenomeSummary.geneProofOverview && (
                        <div className="flex justify-between text-[10px] text-slate-400">
                          <span>
                            {
                              activePrediction.epigenomeSummary.geneProofOverview
                                .validatedWyCount
                            }{" "}
                            WY /{" "}
                            {
                              activePrediction.epigenomeSummary.geneProofOverview
                                .emergingFdrCount
                            }{" "}
                            FDR
                          </span>
                          <span
                            className={
                              activePrediction.epigenomeSummary.geneProofOverview
                                .flaggedGenesCount > 0
                                ? "text-amber-400"
                                : "text-emerald-400"
                            }
                          >
                            {
                              activePrediction.epigenomeSummary.geneProofOverview
                                .flaggedGenesCount
                            }{" "}
                            alerte(s)
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="pt-2.5 border-t border-slate-800/80 flex justify-between items-center text-[11px] font-mono text-slate-400 tabular-nums">
                    <span>α = {resolvedLearningRate.toFixed(4)}</span>
                    <span>σ = {resolvedNoiseLevel.toFixed(3)} V</span>
                    <span>Chaos = {(chaosIndex * 100).toFixed(0)}%</span>
                  </div>
                </div>
              </div>
            </div>

            {/* BARRE D'ONGLETS CONSOLE SEGMENTS (Workflow modulaire & net) */}
            <nav
              aria-label="Vues Oracle Base"
              className="flex flex-wrap gap-1.5 bg-slate-950 p-1.5 rounded-2xl border border-slate-800"
            >
              {(
                [
                  {
                    id: "scenarios",
                    label: "Scénarios & Portefeuille",
                    icon: <Layers size={14} />,
                  },
                  {
                    id: "xap_matrix",
                    label: "XAP & Matrice Tensorielle 90 Boules",
                    icon: <Grid size={14} />,
                  },
                  {
                    id: "oos_bench",
                    label: "Validation Walk-Forward OOS",
                    icon: <BarChart3 size={14} />,
                  },
                  {
                    id: "calibration",
                    label: "Calibration & Simplexe",
                    icon: <ShieldCheck size={14} />,
                  },
                  {
                    id: "gaps",
                    label: "Séquences d'Écarts",
                    icon: <TrendingUp size={14} />,
                  },
                ] as const
              ).map((tab) => {
                const isActive = activeConsoleView === tab.id;
                return (
                  <button
                    type="button"
                    key={tab.id}
                    onClick={() => {
                      audioEngine.play("click");
                      setActiveConsoleView(tab.id);
                    }}
                    className={`px-3.5 py-2 rounded-xl text-xs font-mono font-bold uppercase tracking-wider inline-flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap ${
                      isActive
                        ? "bg-indigo-600 text-white border border-indigo-400/40"
                        : "text-slate-400 hover:text-white hover:bg-slate-900 border border-transparent"
                    }`}
                  >
                    {tab.icon}
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </nav>

            {/* VUE 1 : SCÉNARIOS & PORTEFEUILLE STRATÉGIQUE */}
            {activeConsoleView === "scenarios" && (
              <div className="space-y-6">
                <OracleScenarioMatrixDeck
                  prediction={activePrediction}
                  drawName={drawName}
                  onAdoptTicket={handleAdoptScenarioTicket}
                />

                <PredictionVectorPortfolio
                  prediction={activePrediction}
                  history={activeHistory}
                  drawName={drawName}
                  onAdoptVector={handleAdoptScenarioTicket}
                />
              </div>
            )}

            {/* VUE 2 : TRANSPARENCE XAP + MATRICE TENSORIELLE + CARTE THERMIQUE 90 BOULES */}
            {activeConsoleView === "xap_matrix" && (
              <div className="space-y-6">
                <XAPTransparencyPanel
                  prediction={activePrediction}
                  drawName={drawName}
                  gameRegimeInfo={gameRegimeInfo}
                  resolvedNoiseLevel={resolvedNoiseLevel}
                  resolvedLearningRate={resolvedLearningRate}
                />

                <div className="bg-slate-950/95 border border-slate-800 rounded-2xl p-6 sm:p-7">
                  <NeuralHeatmapGrid
                    breakdown={activePrediction.breakdown}
                    suggestedNumbers={activePrediction.suggestedNumbers}
                    onSelectNumber={(num) => setInspectingNumber(num)}
                  />
                </div>
              </div>
            )}

            {/* VUE 3 : VALIDATION WALK-FORWARD OOS CAUSALE & HANDOFF WHAT-IF */}
            {activeConsoleView === "oos_bench" && (
              <section className="bg-slate-950/95 border border-slate-800 rounded-2xl p-6 sm:p-7 space-y-6">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800 pb-4">
                  <div className="space-y-1">
                    <div className="text-[10px] font-mono font-bold uppercase tracking-wider text-cyan-400">
                      ● Validation Hors-Échantillon Causale (Zéro Fuite Future)
                    </div>
                    <h3 className="text-lg font-black text-white uppercase tracking-tight">
                      Banc Walk-Forward Oracle Base vs Prior Uniforme & EpiGenome-SQ
                    </h3>
                    <p className="text-xs text-slate-400">
                      Ré-inférence causale pas-à-pas sur les tirages passés purifiés de{" "}
                      <strong className="text-white">{drawName}</strong> (W=
                      {engineConfig.temporalDepth}
                      {quantumMode ? ", relaxation Quantique active" : ""}).
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <div className="flex items-center bg-slate-900 border border-slate-800 rounded-xl p-1">
                      {([12, 20, 30] as const).map((d) => (
                        <button
                          type="button"
                          key={d}
                          onClick={() => setOosDepth(d)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold transition-colors cursor-pointer ${
                            oosDepth === d
                              ? "bg-indigo-600 text-white"
                              : "text-slate-400 hover:text-white"
                          }`}
                        >
                          {d}T
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => setCompareEpigenomeOos(!compareEpigenomeOos)}
                      className={`px-3 py-2 rounded-xl border text-[11px] font-mono font-bold transition-colors cursor-pointer ${
                        compareEpigenomeOos
                          ? "bg-cyan-950/40 border-cyan-500/40 text-cyan-300"
                          : "bg-slate-900 border-slate-800 text-slate-400"
                      }`}
                    >
                      Comparateur EpiGenome {compareEpigenomeOos ? "ON" : "OFF"}
                    </button>

                    <button
                      type="button"
                      onClick={handleRunOracleOos}
                      disabled={isEvaluatingOos || activeHistory.length < 10}
                      className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 border border-indigo-400/50 text-white text-xs font-mono font-bold uppercase tracking-wider inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {isEvaluatingOos ? (
                        <RefreshCw size={14} className="animate-spin" />
                      ) : (
                        <Play size={14} />
                      )}
                      <span>
                        {isEvaluatingOos
                          ? "Évaluation Causale..."
                          : "Lancer Validation OOS"}
                      </span>
                    </button>
                  </div>
                </div>

                {!oosComparison && !isEvaluatingOos && (
                  <div className="p-6 rounded-xl bg-slate-900/60 border border-slate-800 text-center space-y-2">
                    <p className="text-xs text-slate-300">
                      Cliquez sur <strong className="text-white">Lancer Validation OOS</strong>{" "}
                      pour mesurer le Lift Top-5 réel, le Brier Skill Score et la stabilité de
                      régime de vos poids actifs face au Prior uniforme et à la régulation
                      EpiGenome-SQ sur les {oosDepth} derniers tirages.
                    </p>
                  </div>
                )}

                {oosComparison && (
                  <div className="space-y-6">
                    {/* Table comparative */}
                    <div className="overflow-x-auto rounded-xl border border-slate-800">
                      <table className="w-full text-left text-xs font-mono tabular-nums">
                        <thead className="bg-slate-900 text-slate-400 border-b border-slate-800 uppercase text-[10px]">
                          <tr>
                            <th className="py-2.5 px-3">Configuration Évaluée</th>
                            <th className="py-2.5 px-3">Hits / Tirage</th>
                            <th className="py-2.5 px-3">Hit Lift vs H0</th>
                            <th className="py-2.5 px-3">Brier Score</th>
                            <th className="py-2.5 px-3">Brier Skill %</th>
                            <th className="py-2.5 px-3">Stabilité</th>
                            <th className="py-2.5 px-3 text-right">p-value</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-900 text-slate-200">
                          {[
                            {
                              label: `Config Oracle Active${quantumMode ? " (Quantique)" : ""}`,
                              metrics: oosComparison.activeMetrics,
                              highlight: true,
                            },
                            {
                              label: `Prior Équipondéré (Baseline ${ACTIVE_ALGO_COUNT} Canaux)`,
                              metrics: oosComparison.uniformPriorMetrics,
                              highlight: false,
                            },
                            ...(oosComparison.epigenomeMetrics
                              ? [
                                  {
                                    label: "Régulation EpiGenome-SQ Live",
                                    metrics: oosComparison.epigenomeMetrics,
                                    highlight: false,
                                  },
                                ]
                              : []),
                          ].map((row) => (
                            <tr
                              key={row.label}
                              className={
                                row.highlight
                                  ? "bg-indigo-950/30 text-white"
                                  : "hover:bg-slate-900/50"
                              }
                            >
                              <td className="py-2.5 px-3 font-sans font-bold">
                                {row.highlight ? "● " : ""}
                                {row.label}
                              </td>
                              <td className="py-2.5 px-3">
                                {row.metrics.meanHitsPerDraw.toFixed(3)}
                              </td>
                              <td
                                className={`py-2.5 px-3 font-bold ${
                                  row.metrics.hitLift >= 1
                                    ? "text-emerald-400"
                                    : "text-rose-400"
                                }`}
                              >
                                {row.metrics.hitLift.toFixed(2)}x
                              </td>
                              <td className="py-2.5 px-3">
                                {row.metrics.brierScore.toFixed(5)}
                              </td>
                              <td
                                className={`py-2.5 px-3 font-bold ${
                                  row.metrics.brierSkillPct >= 0
                                    ? "text-emerald-400"
                                    : "text-amber-400"
                                }`}
                              >
                                {row.metrics.brierSkillPct >= 0 ? "+" : ""}
                                {row.metrics.brierSkillPct.toFixed(2)}%
                              </td>
                              <td className="py-2.5 px-3 text-cyan-300">
                                {row.metrics.regimeStabilityPct.toFixed(1)}%
                              </td>
                              <td className="py-2.5 px-3 text-right text-slate-400">
                                {row.metrics.binomialPValue.toFixed(4)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Contrat OOS Unifié + Export + What-If */}
                    <OosBenchmarkContractStrip
                      metrics={oosComparison.activeMetrics}
                      baselineMetrics={oosComparison.uniformPriorMetrics}
                      title={`Contrat OOS — Oracle Base (${drawName})`}
                      subtitle={`Δ Lift vs Prior : ${oosComparison.hitLiftDeltaVsPrior >= 0 ? "+" : ""}${oosComparison.hitLiftDeltaVsPrior.toFixed(4)}x · Δ Brier Skill : ${oosComparison.brierSkillDeltaVsPriorPct >= 0 ? "+" : ""}${oosComparison.brierSkillDeltaVsPriorPct.toFixed(2)}%`}
                      sourceLabel={quantumMode ? "Oracle Quantique" : "Oracle Base"}
                      onSaveScenario={handleSaveOracleScenario}
                      onExportJSON={handleExportOracleOosJSON}
                      onExportPDF={handleExportOracleOosPDF}
                      onOpenWhatIf={handleOpenOracleWhatIf}
                      savedNotice={oosSavedNotice}
                    />

                    {/* Journal pas-à-pas OOS */}
                    {oosComparison.activeMetrics.steps.length > 0 && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-slate-400">
                          <span>Journal Walk-Forward Pas-à-Pas (Top 5 vs Réel)</span>
                          <span>
                            {oosComparison.activeMetrics.steps.length} pas causaux
                          </span>
                        </div>
                        <div className="overflow-x-auto max-h-72 rounded-xl border border-slate-800">
                          <table className="w-full text-left text-[11px] font-mono tabular-nums">
                            <thead className="bg-slate-900 text-slate-400 border-b border-slate-800 sticky top-0">
                              <tr>
                                <th className="py-2 px-3">#</th>
                                <th className="py-2 px-3">Date</th>
                                <th className="py-2 px-3">Prédit Top-5</th>
                                <th className="py-2 px-3">Tirage Réel</th>
                                <th className="py-2 px-3 text-right">Hits</th>
                                <th className="py-2 px-3 text-right">Brier</th>
                                <th className="py-2 px-3 text-right">Perte Circ.</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-900 text-slate-300">
                              {oosComparison.activeMetrics.steps.map((s) => (
                                <tr
                                  key={s.stepIndex}
                                  className="hover:bg-slate-900/50"
                                >
                                  <td className="py-2 px-3 text-slate-500">
                                    {s.stepIndex}
                                  </td>
                                  <td className="py-2 px-3">{s.drawDate}</td>
                                  <td className="py-2 px-3 text-indigo-300">
                                    {s.predicted.map((n) => (
                                      <span
                                        key={n}
                                        className={`inline-block mr-1.5 ${
                                          s.hits.includes(n)
                                            ? "text-emerald-400 font-black underline"
                                            : ""
                                        }`}
                                      >
                                        {n}
                                      </span>
                                    ))}
                                  </td>
                                  <td className="py-2 px-3 text-slate-400">
                                    {s.actual.join(" · ")}
                                  </td>
                                  <td
                                    className={`py-2 px-3 text-right font-bold ${
                                      s.hitCount > 0
                                        ? "text-emerald-400"
                                        : "text-slate-500"
                                    }`}
                                  >
                                    {s.hitCount}/5
                                  </td>
                                  <td className="py-2 px-3 text-right">
                                    {s.brierStep.toFixed(5)}
                                  </td>
                                  <td className="py-2 px-3 text-right text-cyan-300">
                                    {s.topologicalLoss.toFixed(2)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}

            {/* VUE 4 : CALIBRATION & SIMPLEXE */}
            {activeConsoleView === "calibration" && (
              <PredictiveCalibrationAnalyticsDashboard
                prediction={activePrediction}
                drawName={drawName}
              />
            )}

            {/* VUE 5 : SÉQUENCES D'ÉCARTS */}
            {activeConsoleView === "gaps" && (
              <GapRangeSequenceWidget drawName={drawName} />
            )}
          </div>
        )}
      </div>

      <ExplainabilityDrawer />
      <TrainingEvolutionDrawer
        isOpen={isTrainingDashboardOpen}
        onClose={() => setIsTrainingDashboardOpen(false)}
        drawName={drawName}
      />

      {/* Modal Dashboard d'Audit des Poids Neuronaux */}
      <AnimatePresence>
        {isAuditDashboardOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 overflow-y-auto"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 20 }}
              className="w-full max-w-5xl my-auto"
            >
              <NeuralWeightsAuditDashboard
                isModal={true}
                onClose={() => setIsAuditDashboardOpen(false)}
                onApplySuccess={(appliedWeights) => {
                  setIsAuditDashboardOpen(false);
                  runInference(appliedWeights);
                }}
              />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

export default PredictionTab;

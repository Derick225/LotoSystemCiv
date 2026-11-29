import React, { useState, useEffect, useRef, useMemo } from "react";
import {
  evolveNeuralDNA,
  terminateActiveWorkers,
  runAutomatedBacktestSimulation,
} from "../../services/trainingService";
import {
  normalizeWeights,
  getAlgoWeights,
  evaluateAlgoEmpiricalProof,
  computeEmpiricalBayesProofCredibility,
} from "../../services/prediction/predictionFacade";
import { applyOptimizedWeights } from "../../services/prediction/optimizationController";
import {
  evaluateNetworkWalkForward,
  type DnaGeneWalkForwardResult,
  type NetworkWalkForwardResult,
} from "../../services/prediction/dnaGeneSequenceService";
import { evaluateDnaGeneSequencerWalkForwardAsync } from "../../services/prediction/epigenomeWalkForwardLauncher";
import { getDrawNetworkId, INTER_DRAW_NETWORKS } from "../../constants";
import { fetchResults, LOTTERY_CONSTANTS } from "../../services/lotteryService";
import { useNexusStore } from "../../store/useNexusStore";
import { useToast } from "../ui/Toast";
import { audioEngine } from "../../utils/audioEngine";
import {
  BrainCircuit,
  Play,
  Square,
  Activity,
  Cpu,
  Download,
  Upload,
  RefreshCw,
  LineChart,
  Sparkles,
  Sliders,
  ShieldCheck,
  Zap,
  TrendingUp,
  BarChart3,
  Layers,
  CheckCircle2,
  AlertTriangle,
  RotateCw,
  History,
  Radio,
  SlidersHorizontal,
  X,
  Target,
} from "lucide-react";
import { NeuralFeedbackPanel } from "../NeuralFeedbackPanel";
import { TrainingEvolutionDrawer } from "../TrainingEvolutionDrawer";
import type { AlgoWeights, DrawResult, TrainingReport } from "../../types";
import { ExportService } from "../../services/exportService";
import { AlgoKey, DEFAULT_ALGO_WEIGHTS } from "../../shared/prediction.types";
import { LABELS_MAP } from "../../hooks/useAlgorithmSync";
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

// Utility for formatting labels strictly to avoid wrapping
const formatLabel = (key: string) => LABELS_MAP[key as AlgoKey] || key;

type OptimizerType = "meta" | "pso" | "genetic" | "bayesian" | "gradient";
type PresetStrategy =
  | "BALANCED"
  | "CONSERVATIVE"
  | "DEEP_EXPLORATION"
  | "RAPID_ADAPTATION"
  | "CUSTOM";
type SubTabType = "training" | "feedback";

const CALIBRATION_PRESETS: Array<{
  id: Exclude<PresetStrategy, "CUSTOM">;
  label: string;
  scopeLabel: string;
  generations: number;
  historyFraction: number;
  defaultOptimizer: OptimizerType;
  icon: typeof Sparkles;
}> = [
  {
    id: "BALANCED",
    label: "Équilibré",
    scopeLabel: "60 gén. · 2/3 hist.",
    generations: 60,
    historyFraction: 2 / 3,
    defaultOptimizer: "meta",
    icon: Sparkles,
  },
  {
    id: "CONSERVATIVE",
    label: "Anti-Surapprentissage",
    scopeLabel: "40 gén. · Max hist.",
    generations: 40,
    historyFraction: 1,
    defaultOptimizer: "bayesian",
    icon: ShieldCheck,
  },
  {
    id: "DEEP_EXPLORATION",
    label: "Exploration Profonde",
    scopeLabel: "120 gén. · 1/2 hist.",
    generations: 120,
    historyFraction: 0.5,
    defaultOptimizer: "genetic",
    icon: Activity,
  },
  {
    id: "RAPID_ADAPTATION",
    label: "Capture Récente",
    scopeLabel: "80 gén. · 1/3 hist.",
    generations: 80,
    historyFraction: 1 / 3,
    defaultOptimizer: "gradient",
    icon: Zap,
  },
];

const SOLVER_OPTIONS: Array<{
  id: OptimizerType;
  label: string;
  detail: string;
}> = [
  {
    id: "meta",
    label: "Omni",
    detail: "Fusion Softargmax des 4 solveurs mathématiques",
  },
  {
    id: "gradient",
    label: "Descente",
    detail: "Descente continue sur le simplexe avec régularisation",
  },
  {
    id: "pso",
    label: "Essaim PSO",
    detail: "Essaim particulaire à inertie pilotée par Hurst",
  },
  {
    id: "genetic",
    label: "Génétique",
    detail: "Évolution élitiste par croisement arithmétique",
  },
  {
    id: "bayesian",
    label: "Kriging",
    detail: "Processus Gaussien RBF & acquisition UCB",
  },
];

export const TrainingTab: React.FC<{ drawName: string }> = ({ drawName }) => {
  const { showToast } = useToast();
  const refreshData = useNexusStore((state) => state.refreshData);
  const history = useNexusStore((state) => state.history);
  const globalWeights = useNexusStore((state) => state.globalWeights);

  // Active Sub-Tab Navigation
  const [activeSubTab, setActiveSubTab] = useState<SubTabType>("training");

  // Core Config
  const [generations, setGenerations] = useState(60);
  const [sampleSize, setSampleSize] = useState(100);
  const [optimizerType, setOptimizerType] = useState<OptimizerType>("meta");
  const [preset, setPreset] = useState<PresetStrategy>("BALANCED");
  
  // State
  const [status, setStatus] = useState<"idle" | "running" | "completed">("idle");
  const [logs, setLogs] = useState<string[]>([]);
  const [evolutionData, setEvolutionData] = useState<Array<{ 
    gen: number; 
    bestFitness: number; 
    avgFitness?: number;
    diversity?: number; 
    bestGenome: AlgoWeights;
  }>>([]);
  
  const [originalWeights, setOriginalWeights] = useState<AlgoWeights>(() => {
    return globalWeights && Object.keys(globalWeights).length > 0 ? globalWeights : DEFAULT_ALGO_WEIGHTS;
  });
  const [liveWeights, setLiveWeights] = useState<AlgoWeights>(() => {
    return globalWeights && Object.keys(globalWeights).length > 0 ? globalWeights : DEFAULT_ALGO_WEIGHTS;
  });
  const [finalReport, setFinalReport] = useState<TrainingReport | null>(null);
  // Mesures réelles du dernier entraînement (aucune valeur inventée) :
  // improvement = écart de score backtest avant/après (points 0-100),
  // relativeGainPct = gain relatif mesuré (null si non mesurable → "n/d").
  const [lastEvolution, setLastEvolution] = useState<{
    improvement: number;
    relativeGainPct: number | null;
  } | null>(null);

  // Modals & Drawers State
  const [isEvolutionDrawerOpen, setIsEvolutionDrawerOpen] = useState(false);
  const [isFineTuningOpen, setIsFineTuningOpen] = useState(false);
  const [fineTuningWeights, setFineTuningWeights] = useState<AlgoWeights>(() => {
    return globalWeights && Object.keys(globalWeights).length > 0 ? globalWeights : DEFAULT_ALGO_WEIGHTS;
  });
  const [isBenchmarking, setIsBenchmarking] = useState(false);
  const [benchmarkResult, setBenchmarkResult] = useState<{
    score: number;
    averageHits: number;
    hitDistribution: { zero: number; one: number; two: number; three: number; four: number; five: number };
  } | null>(null);
  const [conformalWfResult, setConformalWfResult] = useState<DnaGeneWalkForwardResult | null>(null);
  const [isRunningConformalWf, setIsRunningConformalWf] = useState(false);
  const [networkWfResult, setNetworkWfResult] = useState<NetworkWalkForwardResult | null>(null);
  const [isRunningNetworkWf, setIsRunningNetworkWf] = useState(false);

  // Dedicated Draw-Specific History State
  const [localHistory, setLocalHistory] = useState<any[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState<boolean>(false);

  // Ref for terminal auto-scroll
  const terminalEndRef = useRef<HTMLDivElement>(null);

  // Synchronisation dynamique avec les poids globaux du tirage actif
  useEffect(() => {
    if (globalWeights && Object.keys(globalWeights).length > 0) {
      setOriginalWeights(globalWeights);
      if (status !== "running") {
        setLiveWeights(globalWeights);
        setFineTuningWeights(globalWeights);
      }
    }
  }, [globalWeights, status]);

  // Synchronisation stricte de l'historique isolé pour ce tirage
  useEffect(() => {
    let isMounted = true;
    const syncDrawData = async () => {
      setIsLoadingHistory(true);
      try {
        const { fetchResults } = await import("../../services/lotteryService");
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

  useEffect(() => {
    setConformalWfResult(null);
    setNetworkWfResult(null);
    let isMounted = true;
    const loadWeights = async () => {
      const weights = await getAlgoWeights(drawName);
      if (isMounted) {
        setOriginalWeights(weights);
        setLiveWeights(weights);
        setFineTuningWeights(weights);
      }
    };
    loadWeights();
    return () => {
      isMounted = false;
    };
  }, [drawName]);

  useEffect(() => {
    if (cleanHistory.length > 0) {
      setSampleSize((prev) => Math.max(15, Math.min(prev, Math.max(15, cleanHistory.length - 2))));
    }
  }, [cleanHistory]);

  useEffect(() => {
    if (terminalEndRef.current) {
      terminalEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [logs]);

  const addLog = (msg: string) => {
    setLogs((prev) => [...prev.slice(-60), `[${new Date().toLocaleTimeString()}] ${msg}`]);
  };

  // Preset Handler — configure l'objectif de calibration (générations + fenêtre d'historique + solveur recommandé)
  const applyPreset = (selectedPreset: Exclude<PresetStrategy, "CUSTOM">) => {
    const def = CALIBRATION_PRESETS.find((p) => p.id === selectedPreset) ?? CALIBRATION_PRESETS[0];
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
      `Profil activé : ${def.label} (${def.generations} gén., ${computedSample} tirages, solveur ${solverLabel})`,
    );
  };

  const startTraining = async () => {
    let effectiveHistory = cleanHistory;

    // Tentative de récupération directe d'urgence si le tableau local n'est pas encore saturé
    if (effectiveHistory.length < 15) {
      try {
        const { fetchResults } = await import("../../services/lotteryService");
        const { data } = await fetchResults(drawName, true);
        if (data && Array.isArray(data) && data.length >= 15) {
          const purified = purifyHistoryForDraw(drawName, data);
          effectiveHistory = purified.length >= 15 ? purified : data;
          setLocalHistory(effectiveHistory);
          useNexusStore.setState({ history: effectiveHistory, drawName });
        }
      } catch (e) {
        console.warn("[TrainingTab] Erreur lors du fetch d'urgence :", e);
      }
    }

    if (effectiveHistory.length < 15) {
      showToast(
        `Un minimum de 15 tirages réels est exigé pour entraîner le réseau (${effectiveHistory.length} trouvé(s)).`,
        "error"
      );
      audioEngine.play("error");
      return;
    }

    setStatus("running");
    setEvolutionData([]);
    setLastEvolution(null);
    setLogs([]);
    addLog(`Démarrage de l'optimiseur : ${optimizerType.toUpperCase()}`);
    addLog(`Isolement strict du tirage : ${drawName} (Zéro contamination inter-tirages)`);
    addLog(`Échantillon historique délimité : ${Math.min(sampleSize, effectiveHistory.length)} tirages (Total disponible: ${effectiveHistory.length})`);
    addLog(`Calcul du gradient & fonction de perte multi-têtes...`);
    audioEngine.play("scan");

    try {
      const result = await evolveNeuralDNA(
        drawName,
        {
          generations,
          sampleSize: Math.min(sampleSize, effectiveHistory.length),
          optimizerType,
          history: effectiveHistory,
        },
        (data) => {
          // Événement purement informationnel (ex. résultat servi depuis le cache :
          // aucune génération n'a été exécutée, donc aucune courbe n'est rejouée).
          if (typeof data?.message === "string") {
            addLog(data.message);
            return;
          }

          // Télémétrie réelle de l'optimiseur : seules les mesures effectivement
          // émises sont tracées (pas de métriques de perte synthétiques).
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
            },
          ]);
          setLiveWeights(normalizeWeights(data.bestGenome));

          if (data.gen % 5 === 0 || data.gen === 1) {
            addLog(
              `Génération ${data.gen}/${generations} | Fitness : ${data.bestFitness.toFixed(3)}` +
                (typeof data.diversity === "number"
                  ? ` | Diversité : ${(data.diversity * 100).toFixed(1)}%`
                  : "")
            );
          }
        }
      );

      if (result.report) {
        setFinalReport(result.report);
        setLastEvolution({
          improvement: result.improvement,
          relativeGainPct: result.relativeGainPct ?? null,
        });
        setLiveWeights(normalizeWeights(result.bestWeights));
        setFineTuningWeights(normalizeWeights(result.bestWeights));
        setStatus("completed");
        addLog(`Convergence globale atteinte ! Meilleur génome synthétisé avec succès.`);
        addLog(
          `Écart de score backtest (avant/après) : ${result.improvement >= 0 ? "+" : ""}${result.improvement.toFixed(2)} points (0-100)` +
            (result.relativeGainPct != null ? ` | Gain relatif : ${result.relativeGainPct >= 0 ? "+" : ""}${result.relativeGainPct.toFixed(2)}%` : " | Gain relatif : n/d")
        );
        audioEngine.play("success");
        void handleRunConformalCalibration(effectiveHistory, normalizeWeights(result.bestWeights), true);
      }
    } catch (e: any) {
      console.error(e);
      setStatus("idle");
      addLog(`Échec de l'optimisation : ${e.message}`);
      showToast("Échec de l'entraînement.", "error");
      audioEngine.play("error");
    }
  };

  const stopTraining = () => {
    terminateActiveWorkers(drawName);
    setStatus("idle");
    addLog("Processus d'apprentissage interrompu par l'utilisateur.");
    audioEngine.play("click");
  };

  const applyWeights = async () => {
    if (status === "running") return;
    if (!finalReport) {
      addLog("Application bloquée : aucun backtest mesuré pour ce génome (n/d).");
      showToast(
        "Impossible de sauvegarder : lancez d'abord une évolution avec backtest mesuré.",
        "error"
      );
      audioEngine.play("error");
      return;
    }

    audioEngine.play("scan");
    addLog("Vérification Walk-Forward hors-échantillon avant persistance du génome...");

    const safeWeights = normalizeWeights(liveWeights);
    let wfRes = conformalWfResult;
    if (!wfRes || wfRes.status !== "COMPLETED") {
      try {
        const { getLocalForensicReports } = await import("../../services/postPredictionAnalysisService");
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

    if (!wfRes || wfRes.status !== "COMPLETED" || wfRes.verdict !== "OUTPERFORMS_BASELINE") {
      const verdictLabel = wfRes?.verdict ?? "INSUFFICIENT_DATA";
      addLog(
        `Persistance bloquée : le verdict Walk-Forward (${verdictLabel}) ne démontre aucun avantage statistique hors-échantillon.`
      );
      showToast(
        `Sauvegarde bloquée : verdict Walk-Forward "${verdictLabel}" (avantage OOS non vérifié).`,
        "info"
      );
      return;
    }

    const response = await applyOptimizedWeights({
      drawName,
      weights: safeWeights,
      origin: "GENETIC_EVOLUTION",
      allowCriticalDrift: false,
      walkForwardVerdict: wfRes.verdict,
      history: cleanHistory,
      performance: {
        score: finalReport.score,
        relativeGain: lastEvolution?.relativeGainPct ?? undefined,
        hitRate:
          finalReport.averageHits != null
            ? (finalReport.averageHits / LOTTERY_CONSTANTS.NUMBERS_PER_DRAW) * 100
            : undefined,
      },
      causalAuditTrail: [
        `Optimisation génomique exécutée (${optimizerType.toUpperCase()}) sur ${drawName}`,
        `Générations: ${generations}, Échantillon: ${sampleSize} tirages`,
        `Score backtest mesuré: ${finalReport.score.toFixed(1)}/100`,
        `Verdict Walk-Forward vérifié: ${wfRes.verdict} (N=${wfRes.evaluatedDrawsCount})`,
      ],
      reason: "Application du meilleur génome issu de l'entraînement",
    });
    await refreshData(drawName, true);

    setOriginalWeights(response.appliedWeights);
    addLog(response.message);
    showToast("ADN mis à jour avec succès !", "success");
    audioEngine.play("success");
  };

  const [showResetConfirm, setShowResetConfirm] = useState(false);

  // Reset Weights to Canonical Defaults
  const handleResetToDefault = () => {
    setShowResetConfirm(true);
  };

  const confirmResetToDefault = async () => {
    setShowResetConfirm(false);
    audioEngine.play("click");
    const defaultNormalized = normalizeWeights(DEFAULT_ALGO_WEIGHTS);
    const response = await applyOptimizedWeights({
      drawName,
      weights: defaultNormalized,
      origin: "MANUAL_CALIBRATION",
      allowCriticalDrift: true,
      history: cleanHistory,
      causalAuditTrail: [`Réinitialisation aux poids canoniques par défaut sur ${drawName}`],
      reason: "Réinitialisation manuelle de l'ADN algorithmique",
    });
    await refreshData(drawName, true);

    setOriginalWeights(response.appliedWeights);
    setLiveWeights(response.appliedWeights);
    setFineTuningWeights(response.appliedWeights);
    addLog(response.message);
    showToast("Poids réinitialisés aux valeurs par défaut", "success");
    audioEngine.play("success");
  };

  // Export DNA JSON
  const handleExportDNA = () => {
    audioEngine.play("click");
    ExportService.exportDNA(liveWeights, drawName);
    showToast("Profil ADN exporté en JSON avec succès", "success");
  };

  // Import DNA JSON
  const handleImportDNA = async () => {
    try {
      audioEngine.play("click");
      const importedWeights = await ExportService.importDNA();
      const normalized = normalizeWeights(importedWeights);
      const response = await applyOptimizedWeights({
        drawName,
        weights: normalized,
        origin: "MANUAL_CALIBRATION",
        allowCriticalDrift: false,
        history: cleanHistory,
        causalAuditTrail: [`Profil ADN externe importé (fichier JSON) sur ${drawName}`],
        reason: "Import manuel d'un profil ADN externe",
      });
      await refreshData(drawName, true);

      setOriginalWeights(response.appliedWeights);
      setLiveWeights(response.appliedWeights);
      setFineTuningWeights(response.appliedWeights);
      addLog(response.message);
      showToast("Profil ADN importé et activé !", "success");
      audioEngine.play("success");
    } catch (e: any) {
      showToast(e.message || "Erreur lors de l'importation de l'ADN", "error");
    }
  };

  // Instant Automated Benchmark Runner
  const handleRunBenchmark = async () => {
    let effectiveHistory = cleanHistory;
    if (effectiveHistory.length < 10) {
      try {
        const { fetchResults } = await import("../../services/lotteryService");
        const { data } = await fetchResults(drawName, true);
        if (data && Array.isArray(data) && data.length >= 10) {
          const purified = purifyHistoryForDraw(drawName, data);
          effectiveHistory = purified.length >= 10 ? purified : data;
          setLocalHistory(effectiveHistory);
        }
      } catch (e) {
        console.warn("[TrainingTab] Erreur lors du fetch pour benchmark :", e);
      }
    }

    if (effectiveHistory.length < 10) {
      showToast(`Historique insuffisant pour le benchmark rapide (${effectiveHistory.length}/10 tirages).`, "error");
      return;
    }
    setIsBenchmarking(true);
    audioEngine.play("scan");
    addLog("Lancement du benchmark rapide sur le jeu de données délimité...");
    try {
      const result = await runAutomatedBacktestSimulation(
        drawName,
        effectiveHistory,
        Math.min(50, effectiveHistory.length - 2)
      );
      setBenchmarkResult({
        score: result.efficiencyScore,
        averageHits: result.averageHits,
        hitDistribution: result.hitDistribution,
      });
      addLog(`Benchmark terminé : Score ${result.efficiencyScore.toFixed(1)}/100 | Moyenne Hits ${result.averageHits.toFixed(2)}/5`);
      showToast("Benchmark terminé avec succès !", "success");
      audioEngine.play("success");
    } catch (err: any) {
      console.error(err);
      showToast("Erreur lors du benchmark rapide", "error");
    } finally {
      setIsBenchmarking(false);
    }
  };

  // Calibration Conforme & Intervalles par Régime (EpiGenome-SQ OOS)
  const handleRunConformalCalibration = async (
    historyOverride?: any[],
    weightsOverride?: AlgoWeights,
    silent = false
  ) => {
    const sourceHistory = historyOverride && historyOverride.length > 0 ? historyOverride : cleanHistory;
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
      const { getLocalForensicReports } = await import("../../services/postPredictionAnalysisService");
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
            `Intervalle Top-5 [${wfRes.conformalSummary.globalInterval.lower.toFixed(2)} ; ${wfRes.conformalSummary.globalInterval.upper.toFixed(2)}] ` +
            `(cov. ${(wfRes.conformalSummary.adaptiveCoverage * 100).toFixed(1)}%) | ` +
            `ECE ${wfRes.conformalSummary.eceBeforeCalibration.toFixed(4)} → ${wfRes.conformalSummary.eceAfterLooCalibration.toFixed(4)}`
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

  const handleRunNetworkWalkForward = async () => {
    setIsRunningNetworkWf(true);
    audioEngine.play("scan");
    try {
      const networkId = getDrawNetworkId(drawName) ?? "hebdomadaire";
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
      const { getLocalForensicReports } = await import("../../services/postPredictionAnalysisService");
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

  // Fine-Tuning Slider Nudge Handler
  const handleNudgeGene = (key: string, value: number) => {
    const updated = { ...fineTuningWeights, [key]: Math.max(0.001, value) };
    const normalized = normalizeWeights(updated);
    setFineTuningWeights(normalized);
  };

  // Save Fine-Tuned Weights
  const handleApplyFineTunedWeights = async () => {
    audioEngine.play("scan");
    const normalized = normalizeWeights(fineTuningWeights);
    const response = await applyOptimizedWeights({
      drawName,
      weights: normalized,
      origin: "MANUAL_CALIBRATION",
      allowCriticalDrift: false,
      history: cleanHistory,
      causalAuditTrail: [`Calibrage manuel des poids appliqué sur ${drawName}`],
      reason: "Ajustement fin manuel des gènes de l'ADN",
    });
    await refreshData(drawName, true);

    setOriginalWeights(response.appliedWeights);
    setLiveWeights(response.appliedWeights);
    setIsFineTuningOpen(false);
    addLog(response.message);
    showToast("Ajustements manuels appliqués avec succès !", "success");
    audioEngine.play("success");
  };

  // Évaluation continue de la preuve empirique pour le tirage actif
  const algoProofs = useMemo(() => {
    return evaluateAlgoEmpiricalProof(drawName, cleanHistory);
  }, [drawName, cleanHistory]);

  // Differential Genome Calculations (Live vs Original)
  const differentialGenome = Object.keys(liveWeights).map((key) => {
    const original = (originalWeights as any)[key] || 0;
    const current = (liveWeights as any)[key] || 0;
    const delta = current - original;
    const deltaPercent = original > 0 ? (delta / original) * 100 : 0;
    const proof = algoProofs[key as AlgoKey];
    const ebCredPct = Number((computeEmpiricalBayesProofCredibility(proof) * 100).toFixed(1));
    const qValue = proof?.qValue ?? 1;
    const aucMean = proof?.aucMean ?? 0.5;
    return {
      key,
      label: formatLabel(key),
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
    };
  }).sort((a, b) => b.current - a.current);

  // Dernières mesures réellement émises par l'optimiseur (n/d si absentes)
  const lastMetrics = evolutionData[evolutionData.length - 1];

  // Référence théorique uniforme : probabilité moyenne de toucher un numéro gagnant
  const randomBaselineHitRatePct = (LOTTERY_CONSTANTS.NUMBERS_PER_DRAW / LOTTERY_CONSTANTS.TOTAL_NUMBERS) * 100;

  // Plis hors-échantillon construits sur les résultats réels du backtest walk-forward
  // (chaque prédiction n'utilise que les tirages antérieurs : aucune fuite temporelle).
  const oosFolds = useMemo(() => {
    const results = finalReport?.history ?? [];
    if (results.length === 0) return [];

    // history[0] = tirage testé le plus récent → on remet en ordre chronologique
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

  return (
    <div className="w-full text-slate-300 font-sans pb-24 animate-fade-in space-y-8">
      {/* Header & Sub-Navigation Tabs */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-slate-900/80 p-6 md:p-8 rounded-3xl border border-slate-800 shadow-2xl">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="p-2 bg-indigo-500/10 text-indigo-400 rounded-xl border border-indigo-500/20">
              <BrainCircuit size={18} />
            </span>
            <span className="text-[10px] font-black uppercase tracking-[0.25em] text-indigo-400">
              Apprentissage Cybernétique & Optimisation Déterministe
            </span>
          </div>
          <h2 className="text-2xl md:text-3xl font-black text-white uppercase tracking-tight">
            Entraînement du Réseau & Ajustement des Poids
          </h2>
          <div className="flex items-center gap-3 text-xs text-slate-400 mt-1 flex-wrap">
            <span>
              Tirage actif isolé : <strong className="text-emerald-400">{drawName}</strong>
            </span>
            <span className="text-slate-600">•</span>
            <span className="flex items-center gap-1.5 font-mono">
              <span className={`w-2 h-2 rounded-full ${cleanHistory.length >= 15 ? 'bg-emerald-400' : 'bg-amber-400 animate-pulse'}`} />
              <strong className={cleanHistory.length >= 15 ? 'text-white' : 'text-amber-400'}>
                {isLoadingHistory ? 'Chargement...' : `${cleanHistory.length} tirages disponibles`}
              </strong>
            </span>
            <span className="text-slate-600">•</span>
            <span>Zéro nombre magique</span>
          </div>
        </div>

        {/* Global Action Tools */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => setIsEvolutionDrawerOpen(true)}
            className="px-3.5 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition-all border border-slate-700 flex items-center gap-1.5 cursor-pointer"
            title="Consulter l'historique d'évolution et télémétrie"
          >
            <History size={14} className="text-indigo-400" />
            <span className="hidden sm:inline">Historique</span>
          </button>

          <button
            onClick={() => setIsFineTuningOpen(true)}
            className="px-3.5 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition-all border border-slate-700 flex items-center gap-1.5 cursor-pointer"
            title="Ajustement fin manuel des 17 gènes de l'ADN"
          >
            <SlidersHorizontal size={14} className="text-emerald-400" />
            <span className="hidden sm:inline">Ajustement Fin</span>
          </button>

          <button
            onClick={handleExportDNA}
            className="px-3 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition-all border border-slate-700 flex items-center gap-1 cursor-pointer"
            title="Exporter l'ADN actif en JSON"
          >
            <Download size={14} />
          </button>

          <button
            onClick={handleImportDNA}
            className="px-3 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition-all border border-slate-700 flex items-center gap-1 cursor-pointer"
            title="Importer un profil ADN"
          >
            <Upload size={14} />
          </button>

          <button
            onClick={handleResetToDefault}
            className="p-2.5 bg-slate-800 hover:bg-rose-900/30 text-slate-400 hover:text-rose-400 rounded-xl transition-all border border-slate-700 cursor-pointer"
            title="Réinitialiser aux poids canoniques par défaut"
          >
            <RotateCw size={14} />
          </button>
        </div>
      </div>

      {/* SUB-TABS NAVIGATION PILLS */}
      <div className="flex items-center gap-2 border-b border-slate-800 pb-3 overflow-x-auto custom-scrollbar">
        {[
          { id: "training", label: "Entraînement Continu & Calibration", icon: Zap },
          { id: "feedback", label: "Feedback Neuronal & Calibrage", icon: Radio },
        ].map((tab) => {
          const Icon = tab.icon;
          const isActive = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => {
                audioEngine.play("click");
                setActiveSubTab(tab.id as SubTabType);
              }}
              className={`px-4 py-2.5 rounded-2xl text-xs font-black uppercase tracking-wider flex items-center gap-2 transition-all whitespace-nowrap cursor-pointer ${
                isActive
                  ? "bg-indigo-600 text-white shadow-md shadow-indigo-600/20"
                  : "bg-slate-900/60 text-slate-400 hover:text-white border border-slate-800"
              }`}
            >
              <Icon size={14} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* VIEW 1: CONTINUOUS GRADIENT & STANDARD TRAINING */}
      {activeSubTab === "training" && (
        <div className="space-y-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            
            {/* Left Column: Configuration & Controls */}
            <div className="lg:col-span-4 space-y-6">
              
              <div className="bg-slate-900/60 p-6 rounded-3xl border border-slate-800 space-y-6 shadow-xl">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-black uppercase tracking-widest text-slate-400 flex items-center gap-2">
                    <Sliders size={14} className="text-indigo-400" /> Profils de Calibration
                  </h3>
                  <span className="text-[11px] font-medium text-emerald-400 whitespace-nowrap">
                    {preset === "CUSTOM" ? "Personnalisé · Déterministe" : "Déterministe"}
                  </span>
                </div>

                {/* Calibration Strategy Selector (Objectif & Fenêtre temporelle) */}
                <div className="grid grid-cols-2 gap-2">
                  {CALIBRATION_PRESETS.map((p) => {
                    const Icon = p.icon;
                    const isActive = preset === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => applyPreset(p.id)}
                        disabled={status === "running"}
                        className={`p-3 rounded-2xl border text-left flex flex-col justify-between gap-1.5 transition-all cursor-pointer ${
                          isActive
                            ? "bg-indigo-600/20 border-indigo-500 text-white shadow-lg"
                            : "bg-slate-950/60 border-slate-800 text-slate-400 hover:border-slate-700"
                        }`}
                      >
                        <div className="flex justify-between items-center gap-1">
                          <span className="text-[10px] font-black uppercase tracking-wider truncate">
                            {p.label}
                          </span>
                          <Icon size={12} className={`shrink-0 ${isActive ? "text-indigo-400" : "text-slate-500"}`} />
                        </div>
                        <span className="text-[10px] font-mono tabular-nums text-slate-500">
                          {p.scopeLabel}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Sliders Configuration */}
                <div className="space-y-6 pt-4 border-t border-slate-800/80">
                  {/* Slider Generations */}
                  <div className="space-y-2">
                    <div className="flex justify-between items-end">
                      <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Générations</span>
                      <span className="text-sm font-black text-indigo-400 font-mono tabular-nums">{generations}</span>
                    </div>
                    <input
                      type="range"
                      min="10"
                      max="300"
                      step="10"
                      value={generations}
                      onChange={(e) => {
                        setGenerations(Number(e.target.value));
                        setPreset("CUSTOM");
                      }}
                      disabled={status === "running"}
                      className="w-full h-1.5 bg-slate-800 rounded-full appearance-none cursor-pointer accent-indigo-500"
                    />
                  </div>

                  {/* Slider Sample Size */}
                  <div className="space-y-2">
                    <div className="flex justify-between items-end">
                      <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">Échantillon Rétrospectif</span>
                      <span className="text-sm font-black text-emerald-400 font-mono tabular-nums">{sampleSize} tirages</span>
                    </div>
                    <input
                      type="range"
                      min="15"
                      max={Math.max(15, cleanHistory.length)}
                      step="1"
                      value={sampleSize}
                      onChange={(e) => {
                        setSampleSize(Number(e.target.value));
                        setPreset("CUSTOM");
                      }}
                      disabled={status === "running"}
                      className="w-full h-1.5 bg-slate-800 rounded-full appearance-none cursor-pointer accent-indigo-500"
                    />
                  </div>

                  {/* Solveur Mathématique */}
                  <div className="space-y-2 pt-2 border-t border-slate-800/60">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                        Moteur d'Optimisation
                      </span>
                      <span className="text-[10px] font-mono text-slate-500">Solveur</span>
                    </div>
                    <div className="grid grid-cols-6 gap-1.5">
                      {SOLVER_OPTIONS.map((opt, idx) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            audioEngine.play("click");
                            setOptimizerType(opt.id);
                            setPreset("CUSTOM");
                          }}
                          disabled={status === "running"}
                          className={`${
                            idx < 3 ? "col-span-2" : "col-span-3"
                          } py-2 px-3 text-[10px] font-black uppercase tracking-wider rounded-xl transition-all cursor-pointer whitespace-nowrap ${
                            optimizerType === opt.id
                              ? "bg-indigo-600 text-white shadow-md"
                              : "bg-slate-950/60 text-slate-400 hover:bg-slate-800"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] text-slate-500 leading-snug pt-0.5">
                      {SOLVER_OPTIONS.find((opt) => opt.id === optimizerType)?.detail}
                    </p>
                  </div>
                </div>

                {/* Launch / Stop Button */}
                <div className="pt-4 border-t border-slate-800">
                  {status === "idle" || status === "completed" ? (
                    <button
                      onClick={startTraining}
                      className="w-full flex items-center justify-center gap-3 py-4 bg-indigo-600 hover:bg-indigo-500 text-white rounded-2xl text-xs font-black uppercase tracking-widest shadow-xl shadow-indigo-600/20 transition-all active:scale-95 cursor-pointer"
                    >
                      <Play size={16} className="fill-current" /> Lancer l'Évolution
                    </button>
                  ) : (
                    <button
                      onClick={stopTraining}
                      className="w-full flex items-center justify-center gap-3 py-4 bg-rose-600 hover:bg-rose-500 text-white rounded-2xl text-xs font-black uppercase tracking-widest shadow-xl shadow-rose-600/20 transition-all active:scale-95 cursor-pointer"
                    >
                      <Square size={16} className="fill-current" /> Interrompre
                    </button>
                  )}
                </div>
              </div>

              {/* Quick Benchmark Card */}
              <div className="bg-slate-900/60 p-5 rounded-3xl border border-slate-800 space-y-3">
                <div className="flex justify-between items-center">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <Target size={13} className="text-emerald-400" /> Benchmark Rapide (50 tirages)
                  </span>
                  <button
                    onClick={handleRunBenchmark}
                    disabled={isBenchmarking}
                    className="px-3 py-1 bg-slate-800 hover:bg-slate-700 text-emerald-400 text-[10px] font-bold rounded-lg transition-all border border-slate-700 cursor-pointer disabled:opacity-50"
                  >
                    {isBenchmarking ? "Calcul..." : "Tester"}
                  </button>
                </div>

                {benchmarkResult && (
                  <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-800/80 text-center">
                    <div className="p-2.5 bg-slate-950/60 rounded-xl border border-slate-800">
                      <span className="text-[9px] text-slate-500 block uppercase">Score Global</span>
                      <span className="text-base font-black text-emerald-400 font-mono">
                        {benchmarkResult.score.toFixed(1)}/100
                      </span>
                    </div>
                    <div className="p-2.5 bg-slate-950/60 rounded-xl border border-slate-800">
                      <span className="text-[9px] text-slate-500 block uppercase">Moyenne Hits</span>
                      <span className="text-base font-black text-indigo-400 font-mono">
                        {benchmarkResult.averageHits.toFixed(2)}/5
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Quick Metrics Badge — mesures réelles émises par l'optimiseur */}
              {lastMetrics && (
                <div className="grid grid-cols-2 gap-3">
                  <div className="p-4 bg-slate-900/60 border border-slate-800 rounded-2xl">
                    <span className="text-[9px] font-black uppercase text-slate-400 block">Fitness Moyenne (Population)</span>
                    <span
                      className="text-lg font-black font-mono text-indigo-400"
                      title="Score multi-objectif brut de la population à la dernière génération (échelle de fitness, pas un pourcentage)"
                    >
                      {lastMetrics.avgFitness != null ? lastMetrics.avgFitness.toFixed(3) : "n/d"}
                    </span>
                  </div>
                  <div className="p-4 bg-slate-900/60 border border-slate-800 rounded-2xl">
                    <span className="text-[9px] font-black uppercase text-slate-400 block">Diversité Génétique</span>
                    <span
                      className="text-lg font-black font-mono text-cyan-400"
                      title="Indice de diversité de la population (1 − Σw²) à la dernière génération"
                    >
                      {lastMetrics.diversity != null ? `${(lastMetrics.diversity * 100).toFixed(1)}%` : "n/d"}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Right Column: Visualization & Diagnostic Matrix */}
            <div className="lg:col-span-8 space-y-6">
              
              {/* Dual-Metric Trajectory Chart: Fitness vs Diversity */}
              <div className="bg-slate-900/60 p-6 md:p-8 rounded-3xl border border-slate-800 shadow-xl space-y-4">
                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2">
                  <div>
                    <h3 className="text-sm font-black uppercase tracking-wider text-white flex items-center gap-2">
                      <LineChart size={16} className="text-indigo-400" /> Trajectoire de Convergence & Diversité Génétique
                    </h3>
                    <p className="text-[10px] text-slate-400 mt-0.5">
                      Télémétrie réelle de l'optimiseur : fitness multi-objectif (échelle brute) et diversité de la population
                    </p>
                  </div>

                  {status === "completed" && (
                    <button
                      onClick={applyWeights}
                      className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all flex items-center gap-1.5 shadow-lg shadow-emerald-600/20 cursor-pointer"
                    >
                      <Sparkles size={13} /> Sauvegarder dans le Modèle
                    </button>
                  )}
                </div>

                <div className="h-64 w-full">
                  {evolutionData.length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={evolutionData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                        <defs>
                          <linearGradient id="fitGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#818cf8" stopOpacity={0.4}/>
                            <stop offset="95%" stopColor="#818cf8" stopOpacity={0}/>
                          </linearGradient>
                          <linearGradient id="divGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#06b6d4" stopOpacity={0.3}/>
                            <stop offset="95%" stopColor="#06b6d4" stopOpacity={0}/>
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#1e293b" opacity={0.5} />
                        <XAxis dataKey="gen" tick={{ fill: '#64748b', fontSize: 10 }} />
                        <YAxis yAxisId="left" tick={{ fill: '#818cf8', fontSize: 10 }} domain={['auto', 'auto']} />
                        <YAxis yAxisId="right" orientation="right" tick={{ fill: '#06b6d4', fontSize: 10 }} domain={[0, 1]} />
                        <Tooltip 
                          contentStyle={{ backgroundColor: '#0f172a', borderColor: '#334155', fontSize: '11px', borderRadius: '12px' }}
                          itemStyle={{ color: '#c7d2fe' }}
                          formatter={(value: any, name: any) => {
                            if (name === "Diversité Génétique" && typeof value === "number") {
                              return [`${(value * 100).toFixed(1)}%`, name];
                            }
                            return [value, name];
                          }}
                        />
                        <Legend wrapperStyle={{ fontSize: '10px' }} />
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
                    <div className="w-full h-full flex flex-col items-center justify-center text-slate-500 text-xs font-bold uppercase tracking-widest gap-2">
                      <Activity size={24} className="text-slate-600 animate-pulse" />
                      Prêt pour l'entraînement. Cliquez sur "Lancer l'Évolution".
                    </div>
                  )}
                </div>
              </div>

              {/* Differential Genome Breakdown & Terminal */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                
                {/* Differential Genome Shifts */}
                <div className="bg-slate-900/60 p-6 rounded-3xl border border-slate-800 space-y-4">
                  <div className="flex justify-between items-center">
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-300">
                      Génome Différentiel (ΔW)
                    </h4>
                    <span className="text-[9px] font-mono text-slate-400 uppercase">
                      Live vs Initial
                    </span>
                  </div>

                  <div className="space-y-2.5 max-h-72 overflow-y-auto custom-scrollbar pr-1">
                    {differentialGenome.slice(0, 10).map((gene) => {
                      const isPositive = gene.delta > 0;
                      const isNeutral = gene.delta === 0;
                      return (
                        <div
                          key={gene.key}
                          className="p-2.5 rounded-2xl bg-slate-950/60 border border-slate-800/80 hover:border-indigo-500/40 transition-all flex items-center justify-between"
                        >
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-1.5">
                              <span className="text-xs font-bold text-slate-300 block truncate max-w-[130px]">
                                {gene.label}
                              </span>
                              <span
                                className={`text-[8px] font-mono px-1.5 py-0.5 rounded border ${
                                  gene.ebCredPct >= 50
                                    ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20"
                                    : gene.ebCredPct > 0
                                    ? "bg-cyan-500/10 text-cyan-300 border-cyan-500/20"
                                    : "bg-slate-800 text-slate-400 border-slate-700"
                                }`}
                                title={`Crédibilité Empirical-Bayes : ${gene.ebCredPct.toFixed(1)}% | q-value Westfall-Young : ${gene.qValue.toFixed(4)} | Score Z : ${gene.proofScore >= 0 ? `+${gene.proofScore}` : gene.proofScore} | AUC : ${(gene.aucMean * 100).toFixed(1)}%`}
                              >
                                EB {gene.ebCredPct.toFixed(1)}% · q={gene.qValue.toFixed(3)}
                              </span>
                            </div>
                            <span className="text-[10px] font-mono text-slate-500">
                              Initial : {gene.original}% ➔ Actuel : <strong className="text-white">{gene.current}%</strong>
                            </span>
                          </div>

                          <div className="text-right">
                            <span
                              className={`text-xs font-mono font-black px-2 py-0.5 rounded-lg border ${
                                isPositive
                                  ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/20"
                                  : isNeutral
                                  ? "text-slate-400 bg-slate-800/50 border-slate-700"
                                  : "text-rose-400 bg-rose-500/10 border-rose-500/20"
                              }`}
                            >
                              {isPositive ? `+${gene.delta}%` : `${gene.delta}%`}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Cybernetic Terminal */}
                <div className="bg-slate-900/60 p-6 rounded-3xl border border-slate-800 flex flex-col justify-between space-y-3">
                  <div className="flex justify-between items-center">
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-300">
                      Journal Cybernétique & Gradients
                    </h4>
                    <span className="text-[9px] font-mono text-emerald-400 flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" /> TTY Live
                    </span>
                  </div>

                  <div className="flex-1 bg-slate-950 rounded-2xl border border-slate-900 p-4 font-mono text-[10px] overflow-y-auto max-h-72 space-y-1.5 custom-scrollbar">
                    {logs.length === 0 ? (
                      <span className="text-slate-600">Console en attente de flux d'optimisation...</span>
                    ) : (
                      logs.map((log, idx) => (
                        <div key={idx} className="text-emerald-400/90 leading-relaxed break-words">
                          {log}
                        </div>
                      ))
                    )}
                    <div ref={terminalEndRef} />
                  </div>
                </div>
              </div>

              {/* OOS Generalization & Stability Matrix */}
              <div className="bg-slate-900/40 p-6 rounded-3xl border border-slate-800/80 space-y-4">
                <div className="flex justify-between items-center flex-wrap gap-2">
                  <div>
                    <h4 className="text-xs font-black uppercase tracking-wider text-white">
                      Matrice Hors-Échantillon (OOS Walk-Forward)
                    </h4>
                    <p className="text-[10px] text-slate-400">
                      Tranches temporelles contiguës du backtest — chaque prédiction n'utilise que les tirages antérieurs
                    </p>
                  </div>
                  <span
                    className="text-xs font-mono font-bold text-emerald-400"
                    title="Indice de stabilité dérivé de la variance des performances par fenêtre glissante (1/(1+σ), borné à (0,1]) — ce n'est pas un pourcentage"
                  >
                    Stabilité : {finalReport ? `${finalReport.stabilityScore.toFixed(3)} (indice 0-1)` : "n/d"}
                  </span>
                </div>

                {oosFolds.length > 0 ? (
                  <>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                      {oosFolds.map((fold) => (
                        <div key={fold.index} className="bg-slate-950/80 rounded-2xl p-3.5 border border-slate-800 flex flex-col justify-between gap-2">
                          <div className="flex justify-between items-center">
                            <span className="text-[9px] font-black text-slate-400 uppercase tracking-wider">Fold {fold.index} (OOS)</span>
                            <span className="text-[9px] font-mono text-slate-500">{fold.drawCount} tirages</span>
                          </div>
                          <span className="text-base font-black text-white font-mono">{fold.hitRatePct.toFixed(1)}%</span>
                          <span className="text-[9px] font-mono text-slate-500">{fold.meanHits.toFixed(2)}/5 numéros captés en moyenne</span>
                          <div className="relative w-full h-1 bg-slate-800 rounded-full overflow-hidden">
                            <div className="h-full bg-indigo-500 rounded-full" style={{ width: `${Math.min(100, fold.hitRatePct)}%` }} />
                            <div
                              className="absolute top-0 h-full w-0.5 bg-emerald-400"
                              style={{ left: `${randomBaselineHitRatePct}%` }}
                              title={`Référence uniforme (hasard pur) : ${randomBaselineHitRatePct.toFixed(2)}%`}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                    <p className="text-[10px] text-slate-500 font-mono">
                      Trait vert = référence uniforme (hasard pur) : {randomBaselineHitRatePct.toFixed(2)}% (5 numéros joués sur 90).
                    </p>
                  </>
                ) : (
                  <div className="text-center py-6 text-slate-500 text-xs font-bold uppercase tracking-widest">
                    n/d — aucun backtest mesuré pour l'instant. Lancez une évolution pour générer la matrice.
                  </div>
                )}
              </div>

              {/* Conformal Calibration & Regime Prediction Intervals */}
              <div className="bg-slate-900/40 p-6 rounded-3xl border border-slate-800/80 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/70 pb-3">
                  <div>
                    <h4 className="text-xs font-black uppercase tracking-wider text-white flex items-center gap-2">
                      <ShieldCheck size={14} className="text-cyan-400" />
                      Calibration Conforme & Intervalles par Régime (EpiGenome-SQ OOS)
                    </h4>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Couverture distribution-free 1 − 1/√(n+1) sur résidus hors-échantillon · calibration monotone PAVA + Hermite LOO
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => void handleRunConformalCalibration()}
                      disabled={isRunningConformalWf || isRunningNetworkWf || cleanHistory.length < 11}
                      className="px-3.5 py-1.5 rounded-xl bg-cyan-600/90 hover:bg-cyan-500 disabled:opacity-40 text-white text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw size={12} className={isRunningConformalWf ? "animate-spin" : ""} />
                      {isRunningConformalWf
                        ? "Évaluation..."
                        : conformalWfResult
                        ? "Actualiser"
                        : "Évaluer calibration conforme"}
                    </button>

                    <button
                      onClick={() => void handleRunNetworkWalkForward()}
                      disabled={isRunningNetworkWf || isRunningConformalWf}
                      className="px-3.5 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 disabled:opacity-40 text-cyan-300 border border-cyan-500/40 text-xs font-semibold transition-all flex items-center gap-1.5 cursor-pointer"
                    >
                      <Activity size={12} className={isRunningNetworkWf ? "animate-spin" : ""} />
                      {isRunningNetworkWf
                        ? "Réseau..."
                        : `Walk-Forward Réseau (${getDrawNetworkId(drawName) === "quotidien" ? "22" : "6"})`}
                    </button>
                  </div>
                </div>

                {conformalWfResult && conformalWfResult.status === "COMPLETED" ? (
                  <div className="space-y-4">
                    {/* Verdict statistique permutation & comparaison Hedge */}
                    <div className="flex flex-wrap items-center justify-between gap-2 py-2 px-3 bg-slate-950/60 border border-slate-800/70 rounded-xl text-xs font-mono tabular-nums">
                      <span className="text-slate-300">
                        Permutation (N={conformalWfResult.permutationTest.sampleSize}) : p={conformalWfResult.permutationTest.pValueTwoSided.toFixed(3)} · p₁={conformalWfResult.permutationTest.pValueOneSidedPositive.toFixed(3)} · IC95% [{conformalWfResult.permutationTest.ciLower95 >= 0 ? "+" : ""}{conformalWfResult.permutationTest.ciLower95.toFixed(3)} ; {conformalWfResult.permutationTest.ciUpper95 >= 0 ? "+" : ""}{conformalWfResult.permutationTest.ciUpper95.toFixed(3)}] ({conformalWfResult.permutationTest.exactEnumeration ? "Exact 2^N" : "MC seedé"})
                      </span>
                      <span
                        className={
                          conformalWfResult.verdict === "OUTPERFORMS_BASELINE"
                            ? "text-emerald-400 font-semibold"
                            : conformalWfResult.verdict === "UNDERPERFORMS_BASELINE"
                            ? "text-amber-400 font-semibold"
                            : "text-slate-400"
                        }
                      >
                        {conformalWfResult.verdict === "OUTPERFORMS_BASELINE"
                          ? "Gain vérifié vs Baseline"
                          : conformalWfResult.verdict === "UNDERPERFORMS_BASELINE"
                          ? "Sous la Baseline"
                          : "Parité statistique"}
                      </span>
                    </div>

                    {/* Métriques globales sans surcharge de pilules */}
                    <div className="grid grid-cols-2 lg:grid-cols-5 gap-4 py-2 border-b border-slate-800/60 tabular-nums">
                      <div>
                        <div className="text-[11px] text-slate-400">Intervalle Conforme Top-5</div>
                        <div className="text-base font-bold text-white font-mono mt-0.5">
                          [{conformalWfResult.conformalSummary.globalInterval.lower.toFixed(2)} ; {conformalWfResult.conformalSummary.globalInterval.upper.toFixed(2)}]
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          Centre {conformalWfResult.conformalSummary.globalInterval.center.toFixed(2)} · Couv. {(conformalWfResult.conformalSummary.adaptiveCoverage * 100).toFixed(1)}%
                        </div>
                      </div>

                      <div>
                        <div className="text-[11px] text-slate-400">ECE Brute → LOO Calibrée</div>
                        <div className="text-base font-bold text-cyan-300 font-mono mt-0.5">
                          {conformalWfResult.conformalSummary.eceBeforeCalibration.toFixed(4)} → {conformalWfResult.conformalSummary.eceAfterLooCalibration.toFixed(4)}
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          Gain ECE {conformalWfResult.conformalSummary.calibrationDeltaEce >= 0 ? "+" : ""}{(conformalWfResult.conformalSummary.calibrationDeltaEce * 100).toFixed(2)}%
                        </div>
                      </div>

                      <div>
                        <div className="text-[11px] text-slate-400">Brier OOS (EpiGenome / Base)</div>
                        <div className="text-base font-bold text-white font-mono mt-0.5">
                          {conformalWfResult.meanBrierEpigenome.toFixed(5)} / {conformalWfResult.meanBrierBaseline.toFixed(5)}
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          H0 = {conformalWfResult.h0BrierScore.toFixed(5)} · n = {conformalWfResult.evaluatedDrawsCount}
                        </div>
                      </div>

                      <div>
                        <div className="text-[11px] text-slate-400">Log-Loss &amp; AUC (5/90)</div>
                        <div className="text-base font-bold text-white font-mono mt-0.5">
                          {conformalWfResult.meanLogLossEpigenome.toFixed(4)} · {conformalWfResult.meanAucEpigenome.toFixed(3)}
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          Base LL {conformalWfResult.meanLogLossBaseline.toFixed(4)} · τ={conformalWfResult.calibratedTauSummary.finalTauEpi.toFixed(2)}
                        </div>
                      </div>

                      <div>
                        <div className="text-[11px] text-slate-400">BSS vs Base / Hedge</div>
                        <div
                          className={`text-base font-bold font-mono mt-0.5 ${
                            conformalWfResult.brierSkillScoreVsBaseline >= 0
                              ? "text-emerald-400"
                              : "text-amber-400"
                          }`}
                        >
                          {conformalWfResult.brierSkillScoreVsBaseline >= 0 ? "+" : ""}
                          {(conformalWfResult.brierSkillScoreVsBaseline * 100).toFixed(2)}%
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          Hedge {conformalWfResult.hedgeComparison.meanHitsTop5Hedge.toFixed(2)} hits · BSS {(conformalWfResult.hedgeComparison.brierSkillScoreVsBaseline * 100).toFixed(2)}%
                        </div>
                      </div>
                    </div>

                    {/* Ventilation par Régime Stochastique */}
                    {conformalWfResult.conformalSummary.regimeProfiles.length > 0 && (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs tabular-nums">
                          <thead>
                            <tr className="border-b border-slate-800 text-[10px] uppercase tracking-wider text-slate-400">
                              <th className="py-2 pr-3">Régime (Hurst moyen)</th>
                              <th className="py-2 px-3 text-right">Pas OOS</th>
                              <th className="py-2 px-3 text-right">Intervalle Top-5</th>
                              <th className="py-2 px-3 text-right">Couverture</th>
                              <th className="py-2 px-3 text-right">Brier Epi / Base</th>
                              <th className="py-2 px-3 text-right">BSS</th>
                              <th className="py-2 pl-3 text-right">ECE</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/60 font-mono">
                            {conformalWfResult.conformalSummary.regimeProfiles.map((prof) => (
                              <tr key={prof.regime} className="hover:bg-slate-950/40">
                                <td className="py-2 pr-3 font-sans font-semibold text-slate-200">
                                  {prof.regime}
                                  <span className="ml-2 text-[10px] font-mono font-normal text-slate-500">
                                    H={prof.meanHurst.toFixed(3)}
                                  </span>
                                </td>
                                <td className="py-2 px-3 text-right text-slate-300">{prof.stepsCount}</td>
                                <td className="py-2 px-3 text-right text-white">
                                  [{prof.conformalInterval.lower.toFixed(2)} ; {prof.conformalInterval.upper.toFixed(2)}]
                                </td>
                                <td className="py-2 px-3 text-right text-cyan-300">
                                  {(prof.conformalInterval.coverage * 100).toFixed(1)}%
                                </td>
                                <td className="py-2 px-3 text-right text-slate-300">
                                  {prof.meanBrierEpigenome.toFixed(5)} / {prof.meanBrierBaseline.toFixed(5)}
                                </td>
                                <td
                                  className={`py-2 px-3 text-right font-semibold ${
                                    prof.brierSkillScoreVsBaseline >= 0
                                      ? "text-emerald-400"
                                      : "text-amber-400"
                                  }`}
                                >
                                  {prof.brierSkillScoreVsBaseline >= 0 ? "+" : ""}
                                  {(prof.brierSkillScoreVsBaseline * 100).toFixed(2)}%
                                </td>
                                <td className="py-2 pl-3 text-right text-slate-300">
                                  {prof.eceBeforeCalibration.toFixed(4)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="text-center py-5 text-slate-500 text-xs">
                    {cleanHistory.length < 11
                      ? `Minimum 11 tirages isolés requis sur ${drawName} (${cleanHistory.length}/11).`
                      : conformalWfResult?.status === "INSUFFICIENT_DATA"
                      ? conformalWfResult.summaryText
                      : "Cliquez sur « Évaluer calibration conforme » ou lancez une évolution pour calculer les intervalles de prédiction et le Brier hors-échantillon par régime."}
                  </div>
                )}

                {networkWfResult && (
                  <div className="pt-3 border-t border-slate-800/70 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                      <span className="text-slate-300">
                        Agrégation Réseau <span className="text-cyan-400 uppercase font-semibold">{networkWfResult.networkId}</span>{" "}
                        (évaluation seule · {networkWfResult.drawsEvaluated.length} tirage(s), N={networkWfResult.totalOosDrawsCount} pas OOS)
                      </span>
                      <span
                        className={
                          networkWfResult.verdict === "OUTPERFORMS_BASELINE"
                            ? "text-emerald-400 font-semibold"
                            : networkWfResult.verdict === "UNDERPERFORMS_BASELINE"
                            ? "text-amber-400 font-semibold"
                            : "text-slate-400"
                        }
                      >
                        {networkWfResult.verdict === "OUTPERFORMS_BASELINE"
                          ? "Gain réseau vérifié"
                          : networkWfResult.verdict === "UNDERPERFORMS_BASELINE"
                          ? "Sous la Baseline"
                          : networkWfResult.verdict === "PARITY_WITH_BASELINE"
                          ? "Parité statistique"
                          : "Données réseau insuffisantes"}
                      </span>
                    </div>
                    {networkWfResult.totalOosDrawsCount > 0 && (
                      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 py-2 px-3 bg-slate-950/50 border border-slate-800/70 rounded-xl text-[11px] font-mono tabular-nums text-slate-300">
                        <div>
                          <span className="text-slate-500 block">Permutation N={networkWfResult.permutationTest.sampleSize}</span>
                          p={networkWfResult.permutationTest.pValueTwoSided.toFixed(3)} · p₁={networkWfResult.permutationTest.pValueOneSidedPositive.toFixed(3)}
                        </div>
                        <div>
                          <span className="text-slate-500 block">IC95% ΔHits ({networkWfResult.permutationTest.exactEnumeration ? "Exact 2^N" : "MC seedé"})</span>
                          [{networkWfResult.permutationTest.ciLower95 >= 0 ? "+" : ""}{networkWfResult.permutationTest.ciLower95.toFixed(3)} ; {networkWfResult.permutationTest.ciUpper95 >= 0 ? "+" : ""}{networkWfResult.permutationTest.ciUpper95.toFixed(3)}]
                        </div>
                        <div>
                          <span className="text-slate-500 block">Hits Top-5 / BSS</span>
                          {networkWfResult.meanHitsTop5Epigenome.toFixed(3)} vs {networkWfResult.meanHitsTop5Baseline.toFixed(3)} ({networkWfResult.brierSkillScoreVsBaseline >= 0 ? "+" : ""}{(networkWfResult.brierSkillScoreVsBaseline * 100).toFixed(2)}%)
                        </div>
                        <div>
                          <span className="text-slate-500 block">LogLoss / AUC Réseau</span>
                          {networkWfResult.meanLogLossEpigenome.toFixed(4)} · AUC {networkWfResult.meanAucEpigenome.toFixed(3)}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

            </div>
          </div>
        </div>
      )}

      {/* VIEW 2: NEURAL FEEDBACK & CALIBRATION */}
      {activeSubTab === "feedback" && (
        <NeuralFeedbackPanel drawName={drawName} />
      )}

      {/* MODAL: MANUAL DNA FINE-TUNER */}
      {isFineTuningOpen && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-md z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-3xl max-w-2xl w-full max-h-[85vh] flex flex-col shadow-2xl overflow-hidden animate-scale-in">
            {/* Header */}
            <div className="p-6 border-b border-slate-800 flex justify-between items-center">
              <div>
                <h3 className="text-lg font-black text-white uppercase tracking-tight flex items-center gap-2">
                  <SlidersHorizontal size={18} className="text-emerald-400" />
                  Ajustement Fin Manuel de l'ADN
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Calibrez individuellement les 17 gènes avec renormalisation automatique à 100%.
                </p>
              </div>
              <button
                onClick={() => setIsFineTuningOpen(false)}
                className="p-2 text-slate-400 hover:text-white rounded-xl hover:bg-slate-800 transition-all cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Sliders list */}
            <div className="flex-1 overflow-y-auto p-6 space-y-4 custom-scrollbar">
              {Object.keys(fineTuningWeights).map((key) => {
                const currentVal = (fineTuningWeights as any)[key] || 0;
                const percentVal = (currentVal * 100).toFixed(1);
                return (
                  <div key={key} className="space-y-1.5 p-3 rounded-2xl bg-slate-950/60 border border-slate-800/80">
                    <div className="flex justify-between items-center text-xs">
                      <span className="font-bold text-slate-300">{formatLabel(key)}</span>
                      <span className="font-mono font-black text-emerald-400">{percentVal}%</span>
                    </div>
                    <input
                      type="range"
                      min="0.001"
                      max="0.5"
                      step="0.005"
                      value={currentVal}
                      onChange={(e) => handleNudgeGene(key, parseFloat(e.target.value))}
                      className="w-full h-1.5 bg-slate-800 rounded-full appearance-none cursor-pointer accent-emerald-500"
                    />
                  </div>
                );
              })}
            </div>

            {/* Footer actions */}
            <div className="p-6 border-t border-slate-800 bg-slate-950/80 flex justify-between items-center gap-3">
              <button
                onClick={() => setFineTuningWeights(originalWeights)}
                className="px-4 py-2.5 text-xs font-bold text-slate-400 hover:text-white rounded-xl border border-slate-800 hover:bg-slate-800 transition-all cursor-pointer"
              >
                Rétablir Initial
              </button>
              <button
                onClick={handleApplyFineTunedWeights}
                className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-black uppercase tracking-wider rounded-xl shadow-lg shadow-emerald-600/20 transition-all cursor-pointer"
              >
                Appliquer les Poids au Modèle
              </button>
            </div>
          </div>
        </div>
      )}

      {/* DRAWER: EVOLUTION HISTORY & TELEMETRY */}
      <TrainingEvolutionDrawer
        isOpen={isEvolutionDrawerOpen}
        onClose={() => setIsEvolutionDrawerOpen(false)}
        drawName={drawName}
      />

      {showResetConfirm && (
        <div className="fixed inset-0 z-[250] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fade-in" onClick={() => setShowResetConfirm(false)}>
          <div className="bg-slate-900 border border-slate-700 rounded-3xl p-6 max-w-md w-full shadow-2xl space-y-4" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-3">
              <span className="p-2.5 rounded-xl bg-amber-500/10 text-amber-400">
                <AlertTriangle size={20} />
              </span>
              <h3 className="text-sm font-black text-white uppercase tracking-wider">Réinitialiser l'ADN</h3>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              Réinitialiser l'ADN algorithmique aux valeurs canoniques par défaut pour {drawName} ?
            </p>
            <div className="flex items-center gap-3 justify-end pt-2">
              <button
                onClick={() => setShowResetConfirm(false)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition-all border border-slate-700 cursor-pointer"
              >
                Annuler
              </button>
              <button
                onClick={confirmResetToDefault}
                className="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-xl text-xs font-black uppercase tracking-wider transition-all shadow-lg shadow-amber-600/30 cursor-pointer active:scale-95"
              >
                Réinitialiser
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

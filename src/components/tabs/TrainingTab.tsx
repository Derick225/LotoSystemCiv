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
} from "lucide-react";
import { NeuralFeedbackPanel } from "../NeuralFeedbackPanel";
import { TrainingEvolutionDrawer } from "../TrainingEvolutionDrawer";
import type { AlgoWeights, DrawResult, TrainingReport } from "../../types";
import { ExportService } from "../../services/exportService";
import { AlgoKey, DEFAULT_ALGO_WEIGHTS } from "../../shared/prediction.types";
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
import { TrainingConformalSection } from "./training/TrainingConformalSection";
import {
  TrainingFineTuneModal,
  TrainingResetConfirmModal,
} from "./training/TrainingModals";

export const TrainingTab: React.FC<{ drawName: string }> = ({ drawName }) => {
  const { showToast } = useToast();
  const refreshData = useNexusStore((state) => state.refreshData);
  const history = useNexusStore((state) => state.history);
  const globalWeights = useNexusStore((state) => state.globalWeights);

  const [activeSubTab, setActiveSubTab] = useState<SubTabType>("training");

  const [generations, setGenerations] = useState(60);
  const [sampleSize, setSampleSize] = useState(100);
  const [optimizerType, setOptimizerType] = useState<OptimizerType>("meta");
  const [preset, setPreset] = useState<PresetStrategy>("BALANCED");

  const [status, setStatus] = useState<"idle" | "running" | "completed">("idle");
  const [logs, setLogs] = useState<string[]>([]);
  const [evolutionData, setEvolutionData] = useState<
    Array<{
      gen: number;
      bestFitness: number;
      avgFitness?: number;
      diversity?: number;
      bestGenome: AlgoWeights;
    }>
  >([]);

  const [originalWeights, setOriginalWeights] = useState<AlgoWeights>(() => {
    return globalWeights && Object.keys(globalWeights).length > 0
      ? globalWeights
      : DEFAULT_ALGO_WEIGHTS;
  });
  const [liveWeights, setLiveWeights] = useState<AlgoWeights>(() => {
    return globalWeights && Object.keys(globalWeights).length > 0
      ? globalWeights
      : DEFAULT_ALGO_WEIGHTS;
  });
  const [finalReport, setFinalReport] = useState<TrainingReport | null>(null);
  const [lastEvolution, setLastEvolution] = useState<{
    improvement: number;
    relativeGainPct: number | null;
  } | null>(null);

  const [isEvolutionDrawerOpen, setIsEvolutionDrawerOpen] = useState(false);
  const [isFineTuningOpen, setIsFineTuningOpen] = useState(false);
  const [fineTuningWeights, setFineTuningWeights] = useState<AlgoWeights>(() => {
    return globalWeights && Object.keys(globalWeights).length > 0
      ? globalWeights
      : DEFAULT_ALGO_WEIGHTS;
  });
  const [isBenchmarking, setIsBenchmarking] = useState(false);
  const [benchmarkResult, setBenchmarkResult] = useState<{
    score: number;
    averageHits: number;
    hitDistribution: {
      zero: number;
      one: number;
      two: number;
      three: number;
      four: number;
      five: number;
    };
  } | null>(null);
  const [conformalWfResult, setConformalWfResult] =
    useState<DnaGeneWalkForwardResult | null>(null);
  const [isRunningConformalWf, setIsRunningConformalWf] = useState(false);
  const [networkWfResult, setNetworkWfResult] =
    useState<NetworkWalkForwardResult | null>(null);
  const [isRunningNetworkWf, setIsRunningNetworkWf] = useState(false);

  const [localHistory, setLocalHistory] = useState<DrawResult[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState<boolean>(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);

  const terminalEndRef = useRef<HTMLDivElement>(null);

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

  const addLog = (msg: string) => {
    setLogs((prev) => [...prev.slice(-60), `[${new Date().toLocaleTimeString()}] ${msg}`]);
  };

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

  const startTraining = async () => {
    let effectiveHistory = cleanHistory;

    if (effectiveHistory.length < 15) {
      try {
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
    addLog(
      `Échantillon historique délimité : ${Math.min(sampleSize, effectiveHistory.length)} tirages (Total disponible: ${effectiveHistory.length})`
    );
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
            (result.relativeGainPct != null
              ? ` | Gain relatif : ${result.relativeGainPct >= 0 ? "+" : ""}${result.relativeGainPct.toFixed(2)}%`
              : " | Gain relatif : n/d")
        );
        audioEngine.play("success");
        void handleRunConformalCalibration(
          effectiveHistory,
          normalizeWeights(result.bestWeights),
          true
        );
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

  const handleExportDNA = () => {
    audioEngine.play("click");
    ExportService.exportDNA(liveWeights, drawName);
    showToast("Profil ADN exporté en JSON avec succès", "success");
  };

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

  const handleRunBenchmark = async () => {
    let effectiveHistory = cleanHistory;
    if (effectiveHistory.length < 10) {
      try {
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
      showToast(
        `Historique insuffisant pour le benchmark rapide (${effectiveHistory.length}/10 tirages).`,
        "error"
      );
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
      addLog(
        `Benchmark terminé : Score ${result.efficiencyScore.toFixed(1)}/100 | Moyenne Hits ${result.averageHits.toFixed(2)}/5`
      );
      showToast("Benchmark terminé avec succès !", "success");
      audioEngine.play("success");
    } catch (err: any) {
      console.error(err);
      showToast("Erreur lors du benchmark rapide", "error");
    } finally {
      setIsBenchmarking(false);
    }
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
    const updated = { ...fineTuningWeights, [key]: Math.max(0.001, value) };
    setFineTuningWeights(normalizeWeights(updated));
  };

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

  const algoProofs = useMemo(() => {
    return evaluateAlgoEmpiricalProof(drawName, cleanHistory);
  }, [drawName, cleanHistory]);

  const differentialGenome: DifferentialGeneItem[] = Object.keys(liveWeights)
    .map((key) => {
      const original = (originalWeights as Record<string, number>)[key] || 0;
      const current = (liveWeights as Record<string, number>)[key] || 0;
      const delta = current - original;
      const deltaPercent = original > 0 ? (delta / original) * 100 : 0;
      const proof = algoProofs[key as AlgoKey];
      const ebCredPct = Number((computeEmpiricalBayesProofCredibility(proof) * 100).toFixed(1));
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
      };
    })
    .sort((a, b) => b.current - a.current);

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
              <span
                className={`w-2 h-2 rounded-full ${
                  cleanHistory.length >= 15 ? "bg-emerald-400" : "bg-amber-400 animate-pulse"
                }`}
              />
              <strong className={cleanHistory.length >= 15 ? "text-white" : "text-amber-400"}>
                {isLoadingHistory ? "Chargement..." : `${cleanHistory.length} tirages disponibles`}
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
            className="px-3.5 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition-all border border-slate-700 flex items-center gap-1 cursor-pointer"
            title="Exporter l'ADN actif en JSON"
          >
            <Download size={14} />
          </button>

          <button
            onClick={handleImportDNA}
            className="px-3.5 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-bold transition-all border border-slate-700 flex items-center gap-1 cursor-pointer"
            title="Importer un profil ADN"
          >
            <Upload size={14} />
          </button>

          <button
            onClick={() => setShowResetConfirm(true)}
            className="p-2.5 bg-slate-800 hover:bg-rose-900/30 text-slate-400 hover:text-rose-400 rounded-xl transition-all border border-slate-700 cursor-pointer"
            title="Réinitialiser aux poids canoniques par défaut"
          >
            <RotateCw size={14} />
          </button>
        </div>
      </div>

      {/* SUB-TABS NAVIGATION */}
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
            <TrainingConfigPanel
              preset={preset}
              status={status}
              generations={generations}
              sampleSize={sampleSize}
              maxHistoryLength={cleanHistory.length}
              optimizerType={optimizerType}
              isBenchmarking={isBenchmarking}
              benchmarkResult={benchmarkResult}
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
              onStartTraining={startTraining}
              onStopTraining={stopTraining}
              onRunBenchmark={handleRunBenchmark}
            />

            {/* Right Column: Visualization & Diagnostic Matrix */}
            <div className="lg:col-span-8 space-y-6">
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
                      <ComposedChart
                        data={evolutionData}
                        margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
                      >
                        <defs>
                          <linearGradient id="fitGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#818cf8" stopOpacity={0.4} />
                            <stop offset="95%" stopColor="#818cf8" stopOpacity={0} />
                          </linearGradient>
                          <linearGradient id="divGrad" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#06b6d4" stopOpacity={0.3} />
                            <stop offset="95%" stopColor="#06b6d4" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid
                          strokeDasharray="3 3"
                          vertical={false}
                          stroke="#1e293b"
                          opacity={0.5}
                        />
                        <XAxis dataKey="gen" tick={{ fill: "#64748b", fontSize: 10 }} />
                        <YAxis
                          yAxisId="left"
                          tick={{ fill: "#818cf8", fontSize: 10 }}
                          domain={["auto", "auto"]}
                        />
                        <YAxis
                          yAxisId="right"
                          orientation="right"
                          tick={{ fill: "#06b6d4", fontSize: 10 }}
                          domain={[0, 1]}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: "#0f172a",
                            borderColor: "#334155",
                            fontSize: "11px",
                            borderRadius: "12px",
                          }}
                          itemStyle={{ color: "#c7d2fe" }}
                          formatter={(value: any, name: any) => {
                            if (name === "Diversité Génétique" && typeof value === "number") {
                              return [`${(value * 100).toFixed(1)}%`, name];
                            }
                            return [value, name];
                          }}
                        />
                        <Legend wrapperStyle={{ fontSize: "10px" }} />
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

              <TrainingDiagnosticsSection
                differentialGenome={differentialGenome}
                logs={logs}
                terminalEndRef={terminalEndRef}
                finalReport={finalReport}
                oosFolds={oosFolds}
                randomBaselineHitRatePct={randomBaselineHitRatePct}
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
        </div>
      )}

      {/* VIEW 2: NEURAL FEEDBACK & CALIBRATION */}
      {activeSubTab === "feedback" && <NeuralFeedbackPanel drawName={drawName} />}

      <TrainingFineTuneModal
        isOpen={isFineTuningOpen}
        fineTuningWeights={fineTuningWeights}
        originalWeights={originalWeights}
        onClose={() => setIsFineTuningOpen(false)}
        onNudgeGene={handleNudgeGene}
        onResetLocal={() => setFineTuningWeights(originalWeights)}
        onApply={handleApplyFineTunedWeights}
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
        onConfirm={confirmResetToDefault}
      />
    </div>
  );
};

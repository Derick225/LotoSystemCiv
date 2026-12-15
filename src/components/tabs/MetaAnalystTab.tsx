import React, { useState, useEffect, useMemo, useCallback, useRef } from "react";
import {
  generatePlatinumPrediction,
  savePlatinumHistory,
  getPlatinumHistory,
  loadPlatinumCalibration,
  savePlatinumCalibration,
  DEFAULT_PLATINUM_OPTIONS,
  evaluatePlatinumWalkForward,
  autoCalibratePlatinumOptions,
  type PlatinumAutoCalibrationReport,
} from "../../services/metaAnalystService";
import { savePredictionToHistory } from "../../services/predictionHistoryService";
import { binomialUpperTail } from "../../utils/mathUtils";
import {
  saveTicket,
  getFusionConfig,
  saveFusionConfig,
} from "../../services/userPreferencesService";
import { useNexusStore, useUnifiedEngineConfig } from "../../store/useNexusStore";
import {
  toEngineOutsiderQuota,
  PREDICTION_SOURCE_LABELS,
} from "../../services/prediction/engineConfig";
import { refinalizePredictionSelection } from "../../services/prediction/predictionFinalize";
import { normalizeDrawName } from "../../constants";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import type {
  PlatinumResult,
  PlatinumScenario,
  PlatinumUserOptions,
  Prediction,
} from "../../types";
import { AlgoKey, ScoreBreakdown } from "../../shared/prediction.types";
import { useToast } from "../ui/Toast";
import { PredictionComputationOverlay } from "../prediction/PredictionComputationOverlay";
import { DnaGeneSequencerPanel } from "../genomic/DnaGeneSequencerPanel";
import { PlatinumDecisionStudio } from "../analysis/PlatinumDecisionStudio";
import {
  Layers,
  Zap,
  RefreshCw,
  Sliders,
  Dna,
  Scale,
  Download,
} from "lucide-react";
import { audioEngine } from "../../utils/audioEngine";
import {
  BacktestResultsState,
  NEUTRAL_FDR_TOLERANCE,
  NULL_PROB_AT_LEAST_2,
} from "./metaAnalyst/metaAnalystHelpers";
import { ScenariosOverviewSection } from "./metaAnalyst/ScenariosOverviewSection";
import { MetaBacktestCalibrationSection } from "./metaAnalyst/MetaBacktestCalibrationSection";

interface MetaAnalystTabProps {
  drawName: string;
}

const DEPTH_PRESETS = [
  { label: "Auto (100)", value: 100 },
  { label: "60T", value: 60 },
  { label: "160T", value: 160 },
  { label: "Max", value: 0 },
];

export const MetaAnalystTab: React.FC<MetaAnalystTabProps> = ({ drawName }) => {
  const { showToast } = useToast();

  const rawHistory = useNexusStore((state) => state.history);
  const history = React.useDeferredValue(rawHistory);
  const nexusLoading = useNexusStore((state) => state.loading);
  const spectral = useNexusStore((state) => state.spectral);
  const fractal = useNexusStore((state) => state.fractal);
  const volatility = useNexusStore((state) => state.volatility);
  const regularity = useNexusStore((state) => state.regularity);
  const symbioticContext = useNexusStore((state) => state.symbioticContext);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const lastPrediction = useNexusStore((state) => state.lastPrediction);
  const setActivePrediction = useNexusStore((state) => state.setActivePrediction);
  const setInspectingNumber = useNexusStore(
    (state) => state.setInspectingNumber
  );
  const setTemporalDepth = useNexusStore((state) => state.setTemporalDepth);
  const setUseSpatioTemporalHawkes = useNexusStore(
    (state) => state.setUseSpatioTemporalHawkes
  );
  const setAdversarialMode = useNexusStore((state) => state.setAdversarialMode);
  const setForensicOptimized = useNexusStore(
    (state) => state.setForensicOptimized
  );
  const activeStrategicPosture = useNexusStore(
    (state) => state.activeStrategicPosture
  );
  const setStrategicPosture = useNexusStore(
    (state) => state.setStrategicPosture
  );
  const engineConfig = useUnifiedEngineConfig();

  const activeStorePrediction =
    lastPrediction &&
    (!lastPrediction.drawName ||
      normalizeDrawName(lastPrediction.drawName) === normalizeDrawName(drawName))
      ? lastPrediction
      : null;

  const [result, setResult] = useState<PlatinumResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string | null>(
    null
  );
  const [morphPairOverride, setMorphPairOverride] = useState<{
    sourceId: string;
    targetId: string;
  } | null>(null);
  const [activeView, setActiveView] = useState<
    "SCENARIOS" | "GENOME" | "DECISION" | "BACKTEST"
  >("SCENARIOS");
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  // Persisted Operational Calibration Parameters per drawName
  const [regimePivot, setRegimePivot] = useState<number>(() =>
    loadPlatinumCalibration(drawName).regimePivot
  );
  const [forensicGain, setForensicGain] = useState<number>(() =>
    loadPlatinumCalibration(drawName).forensicGain
  );
  const [phaseFrequency, setPhaseFrequency] = useState<number>(() =>
    loadPlatinumCalibration(drawName).phaseFrequency
  );
  const [shannonEntropyFilter, setShannonEntropyFilter] = useState<boolean>(
    () => loadPlatinumCalibration(drawName).shannonEntropyFilter
  );

  // Walk-Forward OOS & Auto-Calibration state
  const [walkForwardSteps, setWalkForwardSteps] = useState<number>(8);
  const [isBacktesting, setIsBacktesting] = useState<boolean>(false);
  const [isAutoCalibrating, setIsAutoCalibrating] = useState<boolean>(false);
  const [loadingStep, setLoadingStep] = useState<string>("");
  const [loadingProgress, setLoadingProgress] = useState<number>(0);
  const [backtestResults, setBacktestResults] =
    useState<BacktestResultsState | null>(null);
  const [autoCalReport, setAutoCalReport] =
    useState<PlatinumAutoCalibrationReport | null>(null);

  const syncedDrawRef = useRef<string>(drawName);

  // Recharger calibration & historique Platinum quand drawName change
  useEffect(() => {
    const saved = loadPlatinumCalibration(drawName);
    setRegimePivot(saved.regimePivot);
    setForensicGain(saved.forensicGain);
    setPhaseFrequency(saved.phaseFrequency);
    setShannonEntropyFilter(saved.shannonEntropyFilter);
    syncedDrawRef.current = drawName;
    setBacktestResults(null);
    setAutoCalReport(null);
    setMorphPairOverride(null);

    let isMounted = true;
    const fetchHistory = async () => {
      const hist = await getPlatinumHistory(drawName);
      if (isMounted) {
        if (hist.length > 0) {
          setResult(hist[0]);
          setSelectedScenarioId(hist[0].scenarios[0]?.id || "alpha");
        } else {
          setResult(null);
          setSelectedScenarioId(null);
        }
      }
    };
    fetchHistory();

    const handleBackgroundCalibrationUpdate = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          drawName?: string;
          options?: PlatinumUserOptions;
          report?: PlatinumAutoCalibrationReport;
        }>
      ).detail;
      if (
        !detail?.drawName ||
        normalizeDrawName(detail.drawName) !== normalizeDrawName(drawName)
      ) {
        return;
      }
      if (detail.options) {
        setRegimePivot(detail.options.regimePivot);
        setForensicGain(detail.options.forensicGain);
        setPhaseFrequency(detail.options.phaseFrequency);
        setShannonEntropyFilter(detail.options.shannonEntropyFilter);
      }
      if (detail.report) {
        setAutoCalReport(detail.report);
      }
    };

    window.addEventListener(
      "PLATINUM_CALIBRATION_UPDATED",
      handleBackgroundCalibrationUpdate
    );
    return () => {
      isMounted = false;
      window.removeEventListener(
        "PLATINUM_CALIBRATION_UPDATED",
        handleBackgroundCalibrationUpdate
      );
    };
  }, [drawName]);

  // Persister les ajustements de calibration en localStorage + FusionConfig (uniquement après synchronisation du tirage)
  useEffect(() => {
    if (normalizeDrawName(syncedDrawRef.current) !== normalizeDrawName(drawName)) {
      return;
    }
    const opts: PlatinumUserOptions = {
      regimePivot,
      forensicGain,
      phaseFrequency,
      shannonEntropyFilter,
    };
    savePlatinumCalibration(drawName, opts);
    const prevFusion = getFusionConfig();
    saveFusionConfig({
      ...prevFusion,
      stability: Number(((regimePivot - 0.6) / 0.35).toFixed(2)),
      chaos: Number((forensicGain / 3.0).toFixed(2)),
      harmony: Number((phaseFrequency / 2.0).toFixed(2)),
    });
  }, [
    drawName,
    regimePivot,
    forensicGain,
    phaseFrequency,
    shannonEntropyFilter,
  ]);

  const handleScenarioClick = React.useCallback((id: string) => {
    audioEngine.play("click");
    setSelectedScenarioId(id);
  }, []);

  const buildScenarioPrediction = useCallback(
    async (
      scenario: PlatinumScenario,
      sourceResult: PlatinumResult | null = result
    ): Promise<Prediction> => {
      const sourceLabel = `${PREDICTION_SOURCE_LABELS.meta_platinum} · ${scenario.name}`;
      const scenarioTitle = `Platinum ${scenario.name}`;

      const scopedHistory = purifyHistoryForDraw(drawName, history);
      if (scopedHistory.length >= 5) {
        try {
          return await refinalizePredictionSelection({
            drawName,
            history: scopedHistory,
            selection: scenario.numbers,
            weights: globalWeights,
            config: engineConfig,
            sourceModule: "meta_platinum",
            sourceLabel,
            candidates: scenario.numbers,
            analysisOverride: scenario.description,
            scenarioName: scenarioTitle,
          });
        } catch (err) {
          console.warn("Re-finalisation Platinum ignorée, repli local:", err);
        }
      }

      const breakdown: Record<number, ScoreBreakdown> = {};
      const safeScenarioNums = Array.isArray(scenario?.numbers)
        ? scenario.numbers
        : [];
      const channels = Object.entries(sourceResult?.channelScores ?? {}) as [
        AlgoKey,
        number[],
      ][];
      if (channels.length > 0) {
        safeScenarioNums.forEach((num) => {
          const entry: ScoreBreakdown = {};
          channels.forEach(([key, values]) => {
            const v = values?.[num];
            if (typeof v === "number") entry[key] = Number(v.toFixed(2));
          });
          breakdown[num] = entry;
        });
      }

      return {
        drawName,
        suggestedNumbers: scenario.numbers,
        candidates: scenario.numbers,
        confidence: sourceResult?.confidence ?? 50,
        analysis: scenario.description,
        breakdown,
        scenarioName: scenarioTitle,
        sourceModule: "meta_platinum",
        sourceLabel,
        appliedInferenceConfig: { ...engineConfig },
        timestamp: Date.now(),
      };
    },
    [drawName, history, globalWeights, engineConfig, result]
  );

  const runAnalysisWithOptions = async (
    overrideOpts?: PlatinumUserOptions
  ) => {
    audioEngine.play("click");
    if (history.length < 15) {
      audioEngine.play("error");
      showToast("Dataset insuffisant pour la convergence (min. 15 tirages).", "error");
      return;
    }
    setLoadingProgress(0);
    setLoadingStep("Calibrage des tenseurs probabilistes...");
    setLoading(true);
    audioEngine.play("loading");

    const optsToUse = overrideOpts || {
      regimePivot,
      forensicGain,
      phaseFrequency,
      shannonEntropyFilter,
    };

    try {
      const effectiveDepth =
        engineConfig.temporalDepth === 0
          ? history.length
          : engineConfig.temporalDepth;
      const outsiderQuota = toEngineOutsiderQuota(
        engineConfig.forcedOutsiderCount
      );
      const data = await generatePlatinumPrediction(
        drawName,
        history,
        { spectral, fractal, volatility: volatility ?? undefined },
        optsToUse,
        symbioticContext,
        undefined,
        (progress, message) => {
          setLoadingProgress(progress);
          setLoadingStep(message);
        },
        {
          temporalDepth: effectiveDepth,
          useSpatioTemporalHawkes: engineConfig.useSpatioTemporalHawkes,
          weights: globalWeights,
          isForensicOptimized: engineConfig.isForensicOptimized,
          adversarialMode: engineConfig.adversarialMode,
          forcedOutsiderCount: outsiderQuota ?? null,
        }
      );

      setResult(data);
      setSelectedScenarioId(data.scenarios[0]?.id || "alpha");
      await savePlatinumHistory(data);

      const primaryScenario =
        data.scenarios.find((s) => s.id === "alpha") || data.scenarios[0];
      if (primaryScenario) {
        try {
          const activePred = await buildScenarioPrediction(primaryScenario, data);
          setActivePrediction(activePred, {
            sourceModule: "meta_platinum",
            sourceLabel: `${PREDICTION_SOURCE_LABELS.meta_platinum} · ${primaryScenario.name}`,
          });
        } catch (err) {
          console.warn(
            "Impossible de promouvoir le scénario principal Platinum:",
            err
          );
        }
      }

      audioEngine.play("success");
      showToast("Convergence Multi-Scénarios atteinte.", "success");
    } catch (e: unknown) {
      audioEngine.play("error");
      showToast(
        "Erreur Hyper-Convergence : " +
          (e instanceof Error ? e.message : String(e)),
        "error"
      );
    } finally {
      setLoading(false);
    }
  };

  const runAnalysis = () => runAnalysisWithOptions();

  const runBacktest = async () => {
    audioEngine.play("click");
    if (history.length < 15) {
      showToast(
        "Dataset insuffisant pour un Walk-Forward OOS (min. 15 tirages requis).",
        "error"
      );
      return;
    }
    setIsBacktesting(true);
    setLoadingProgress(0);
    setLoadingStep("Initialisation du Walk-Forward OOS Platinum...");
    audioEngine.play("loading");

    try {
      const effectiveDepth =
        engineConfig.temporalDepth === 0
          ? history.length
          : engineConfig.temporalDepth;
      const evaluation = await evaluatePlatinumWalkForward({
        drawName,
        history,
        userOptions: {
          regimePivot,
          forensicGain,
          phaseFrequency,
          shannonEntropyFilter,
        },
        steps: walkForwardSteps,
        runtimeOptions: {
          temporalDepth: effectiveDepth,
          useSpatioTemporalHawkes: engineConfig.useSpatioTemporalHawkes,
          weights: globalWeights,
          isForensicOptimized: engineConfig.isForensicOptimized,
          adversarialMode: engineConfig.adversarialMode,
          forcedOutsiderCount:
            toEngineOutsiderQuota(engineConfig.forcedOutsiderCount) ?? null,
        },
        onProgress: (p, msg) => {
          setLoadingProgress(p);
          setLoadingStep(msg);
        },
      });

      setBacktestResults(evaluation);
      showToast(
        `Walk-Forward OOS complété (${evaluation.trials} pas · Brier Skill ${
          evaluation.brierSkillPct >= 0 ? "+" : ""
        }${evaluation.brierSkillPct.toFixed(2)}%).`,
        "success"
      );
      audioEngine.play("success");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast("Le Walk-Forward OOS a échoué : " + msg, "error");
      audioEngine.play("error");
    } finally {
      setIsBacktesting(false);
    }
  };

  const runAutoCalibrate = async () => {
    audioEngine.play("click");
    if (history.length < 16) {
      showToast(
        "Dataset insuffisant pour l'auto-calibration OOS (min. 16 tirages requis).",
        "error"
      );
      return;
    }
    setIsAutoCalibrating(true);
    setLoadingProgress(0);
    setLoadingStep("Évaluation multi-profils Walk-Forward OOS...");
    audioEngine.play("loading");

    try {
      const effectiveDepth =
        engineConfig.temporalDepth === 0
          ? history.length
          : engineConfig.temporalDepth;
      const report = await autoCalibratePlatinumOptions({
        drawName,
        history,
        currentOptions: {
          regimePivot,
          forensicGain,
          phaseFrequency,
          shannonEntropyFilter,
        },
        folds: Math.min(6, walkForwardSteps),
        runtimeOptions: {
          temporalDepth: effectiveDepth,
          useSpatioTemporalHawkes: engineConfig.useSpatioTemporalHawkes,
          weights: globalWeights,
          isForensicOptimized: engineConfig.isForensicOptimized,
          adversarialMode: engineConfig.adversarialMode,
          forcedOutsiderCount:
            toEngineOutsiderQuota(engineConfig.forcedOutsiderCount) ?? null,
        },
        onProgress: (p, msg) => {
          setLoadingProgress(p);
          setLoadingStep(msg);
        },
      });
      setAutoCalReport(report);
      showToast(
        `Auto-calibration terminée : « ${report.bestCandidate.label} » en tête.`,
        "success"
      );
      audioEngine.play("success");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast("Échec auto-calibration : " + msg, "error");
      audioEngine.play("error");
    } finally {
      setIsAutoCalibrating(false);
    }
  };

  const handleApplyCandidateOptions = async (
    opts: PlatinumUserOptions,
    label: string
  ) => {
    audioEngine.play("click");
    setRegimePivot(opts.regimePivot);
    setForensicGain(opts.forensicGain);
    setPhaseFrequency(opts.phaseFrequency);
    setShannonEntropyFilter(opts.shannonEntropyFilter);
    showToast(`Profil « ${label} » appliqué — lancement du re-scan...`, "info");
    await runAnalysisWithOptions(opts);
  };

  const handleResetDefaults = () => {
    audioEngine.play("click");
    setRegimePivot(DEFAULT_PLATINUM_OPTIONS.regimePivot);
    setForensicGain(DEFAULT_PLATINUM_OPTIONS.forensicGain);
    setPhaseFrequency(DEFAULT_PLATINUM_OPTIONS.phaseFrequency);
    setShannonEntropyFilter(DEFAULT_PLATINUM_OPTIONS.shannonEntropyFilter);
    showToast("Paramètres opérationnels réinitialisés aux valeurs canoniques.", "info");
  };

  const handleActivateScenario = async (scenario: PlatinumScenario) => {
    audioEngine.play("click");
    try {
      const pred = await buildScenarioPrediction(scenario);
      setActivePrediction(pred, {
        sourceModule: "meta_platinum",
        sourceLabel: `${PREDICTION_SOURCE_LABELS.meta_platinum} · ${scenario.name}`,
      });
      audioEngine.play("success");
      showToast(
        `Scénario « ${scenario.name} » défini comme prédiction active.`,
        "success"
      );
    } catch (err) {
      audioEngine.play("error");
      showToast(
        "Impossible d'activer ce scénario : " +
          (err instanceof Error ? err.message : String(err)),
        "error"
      );
    }
  };

  const handleActivateMorphedTicket = async (
    numbers: number[],
    dominantName: string,
    alpha: number
  ) => {
    const sourceLabel = `${PREDICTION_SOURCE_LABELS.meta_platinum} · ${dominantName}`;
    const scenarioTitle = `Platinum Morphing (α=${alpha.toFixed(2)})`;
    const pred = await refinalizePredictionSelection({
      drawName,
      history,
      selection: numbers,
      weights: globalWeights,
      config: engineConfig,
      sourceModule: "meta_platinum",
      sourceLabel,
      candidates: numbers,
      analysisOverride: `Combinaison issue du Morphing Continu Platinum (${dominantName}, α=${alpha.toFixed(
        2
      )})`,
      scenarioName: scenarioTitle,
    });
    setActivePrediction(pred, {
      sourceModule: "meta_platinum",
      sourceLabel,
    });
    showToast(
      `Ticket morphé (${numbers.join(" - ")}) promu en prédiction active.`,
      "success"
    );
  };

  const handleSave = async (scenario: PlatinumScenario) => {
    audioEngine.play("click");
    await saveTicket({
      numbers: scenario.numbers,
      drawName,
      strategy: `Platinum ${scenario.name}`,
    });

    if (result) {
      const predictionObj = await buildScenarioPrediction(scenario);
      const scopedHistory = purifyHistoryForDraw(drawName, history);
      await savePredictionToHistory(drawName, predictionObj, undefined, {
        spectral,
        fractal,
        volatility: volatility ?? undefined,
        regularity,
      }, scopedHistory);
    }

    audioEngine.play("success");
    showToast("Vecteur sécurisé dans vos tickets et l'historique.", "success");
  };

  const handleExportScenario = async (scenario: PlatinumScenario) => {
    audioEngine.play("click");
    const ticketElement = document.getElementById(
      `scenario-xray-${scenario.id}`
    );
    if (!ticketElement) return;

    try {
      const { default: html2canvas } = await import("html2canvas");
      const canvas = await html2canvas(ticketElement, {
        backgroundColor: "#0f172a",
        scale: 2,
        logging: false,
      });

      const image = canvas.toDataURL("image/png");
      const link = document.createElement("a");
      link.href = image;
      link.download = `LotoPro_Platinum_${scenario.name}_${drawName}_${
        new Date().toISOString().split("T")[0]
      }.png`;
      link.click();

      showToast("Rayon-X exporté en PNG.", "success");
      audioEngine.play("success");
    } catch (e) {
      console.error("Export error:", e);
      showToast("Erreur lors de l'export PNG.", "error");
      audioEngine.play("error");
    }
  };

  const handleExportSnapshotJson = () => {
    if (!result) return;
    audioEngine.play("click");
    const payload = {
      exportedAt: new Date().toISOString(),
      drawName,
      engineConfig,
      calibrationOptions: {
        regimePivot,
        forensicGain,
        phaseFrequency,
        shannonEntropyFilter,
      },
      platinumResult: result,
      walkForwardEvaluation: backtestResults,
      autoCalibrationReport: autoCalReport,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `Platinum_Snapshot_${drawName.replace(/\s+/g, "_")}_${
      new Date().toISOString().split("T")[0]
    }.json`;
    link.click();
    URL.revokeObjectURL(url);
    showToast("Snapshot JSON Platinum téléchargé.", "success");
  };

  const handleMorphPair = useCallback(
    (srcId: string, tgtId: string) => {
      audioEngine.play("click");
      setSelectedScenarioId(srcId);
      setMorphPairOverride({ sourceId: srcId, targetId: tgtId });
      setActiveView("DECISION");
    },
    []
  );

  const spectrumData = useMemo(() => {
    if (!result) return [];
    return Array.from({ length: 90 }, (_, i) => ({
      n: i + 1,
      v: Math.round(result.consensusVector[i + 1]),
    }));
  }, [result]);

  const spectrumMax = useMemo(
    () => Math.max(1, ...spectrumData.map((e) => e.v)),
    [spectrumData]
  );
  const spectrumMean = useMemo(
    () =>
      spectrumData.length > 0
        ? spectrumData.reduce((acc, e) => acc + e.v, 0) / spectrumData.length
        : 0,
    [spectrumData]
  );

  const backtestVerdict = useMemo(() => {
    if (!backtestResults) return null;
    const entries = Object.values(backtestResults.scenariosStats);
    const tested = entries.filter(
      (s) => typeof s.qValue === "number" && typeof s.pValue === "number"
    );
    if (tested.length === 0) {
      return {
        testedCount: 0,
        rejected: [] as string[],
        minQ: null as number | null,
      };
    }
    const rejected = tested
      .filter((s) => (s.qValue as number) <= NEUTRAL_FDR_TOLERANCE)
      .map((s) => s.name);
    const minQ = Math.min(...tested.map((s) => s.qValue as number));
    return { testedCount: tested.length, rejected, minQ };
  }, [backtestResults]);

  const selectedScenario = result?.scenarios.find(
    (s) => s.id === selectedScenarioId
  );

  const initialDataLoad = nexusLoading && history.length === 0;
  const isInferring =
    loading || isBacktesting || isAutoCalibrating || initialDataLoad;

  return (
    <div className="space-y-5 pb-16 w-full overflow-hidden">
      <PredictionComputationOverlay
        isComputing={isInferring}
        computingStep={
          loadingStep ||
          (isBacktesting
            ? "Walk-Forward OOS Platinum..."
            : isAutoCalibrating
              ? "Auto-calibration OOS..."
              : initialDataLoad
                ? "Chargement de l'historique du tirage..."
                : "Fusion des tenseurs probabilistes...")
        }
        historyLength={history.length}
        progress={loadingProgress}
      />

      {/* 0. RUBAN TÉLÉMÉTRIQUE & NAVIGATION */}
      <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Onglets de sous-vue */}
          <div className="flex items-center gap-1 overflow-x-auto bg-slate-900 p-1 rounded-lg border border-slate-800">
            <button
              onClick={() => {
                audioEngine.play("click");
                setActiveView("SCENARIOS");
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === "SCENARIOS"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Layers size={13} />
              <span>Multi-Scénarios &amp; Spectre</span>
            </button>

            <button
              onClick={() => {
                audioEngine.play("click");
                setActiveView("DECISION");
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === "DECISION"
                  ? "bg-emerald-600 text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Scale size={13} />
              <span>Studio Décisionnel &amp; Kelly</span>
            </button>

            <button
              onClick={() => {
                audioEngine.play("click");
                setActiveView("GENOME");
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === "GENOME"
                  ? "bg-cyan-600 text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Dna size={13} />
              <span>ADN Algorithmique</span>
            </button>

            <button
              onClick={() => {
                audioEngine.play("click");
                setActiveView("BACKTEST");
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeView === "BACKTEST"
                  ? "bg-amber-600 text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <Sliders size={13} />
              <span>Calibration &amp; Walk-Forward</span>
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {result && (
              <button
                onClick={handleExportSnapshotJson}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 text-xs font-medium border border-slate-700 transition-colors cursor-pointer whitespace-nowrap"
                title="Exporter l'état complet Platinum en JSON"
              >
                <Download size={12} />
                <span>JSON</span>
              </button>
            )}
            <button
              onClick={runAnalysis}
              className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                result
                  ? "bg-slate-900 hover:bg-slate-800 text-indigo-300 border border-indigo-500/40"
                  : "bg-indigo-600 hover:bg-indigo-500 text-white"
              }`}
            >
              {result ? <RefreshCw size={12} /> : <Zap size={12} />}
              <span>{result ? "Re-Scan" : "Lancer Inférence"}</span>
            </button>
          </div>
        </div>

        {/* Barre unifiée de paramètres d'inférence synchronisée au Store */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800/80 text-xs font-mono">
          <div className="flex flex-wrap items-center gap-3">
            {/* Profondeur temporelle */}
            <div className="flex items-center gap-1.5">
              <span className="text-slate-400">Profondeur :</span>
              <div className="flex items-center gap-0.5 bg-slate-900 border border-slate-800 rounded-md p-0.5">
                {DEPTH_PRESETS.map((preset) => {
                  const isActive = engineConfig.temporalDepth === preset.value;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        audioEngine.play("click");
                        setTemporalDepth(preset.value);
                      }}
                      className={`px-2 py-0.5 rounded text-[11px] cursor-pointer transition-colors ${
                        isActive
                          ? "bg-indigo-600 text-white font-semibold"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Posture Outsiders */}
            <div className="flex items-center gap-1.5">
              <span className="text-slate-400">Outsiders :</span>
              <div className="flex items-center gap-0.5 bg-slate-900 border border-slate-800 rounded-md p-0.5">
                {(
                  [
                    { label: "Auto", posture: "auto" },
                    { label: "0", posture: "safe" },
                    { label: "1", posture: "balance" },
                    { label: "2", posture: "growth" },
                  ] as const
                ).map((item) => {
                  const isActive = activeStrategicPosture === item.posture;
                  return (
                    <button
                      key={item.posture}
                      type="button"
                      onClick={() => {
                        audioEngine.play("click");
                        setStrategicPosture(item.posture);
                      }}
                      className={`px-2 py-0.5 rounded text-[11px] cursor-pointer transition-colors ${
                        isActive
                          ? "bg-cyan-600 text-white font-semibold"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Commutateurs Moteur */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                audioEngine.play("click");
                setUseSpatioTemporalHawkes(
                  !engineConfig.useSpatioTemporalHawkes
                );
              }}
              className={`px-2 py-1 rounded border text-[11px] cursor-pointer transition-colors ${
                engineConfig.useSpatioTemporalHawkes
                  ? "bg-cyan-950/50 border-cyan-500/40 text-cyan-300"
                  : "bg-slate-900 border-slate-800 text-slate-500"
              }`}
            >
              {engineConfig.useSpatioTemporalHawkes ? "●" : "○"} Hawkes 2D
            </button>

            <button
              type="button"
              onClick={() => {
                audioEngine.play("click");
                setForensicOptimized(!engineConfig.isForensicOptimized);
              }}
              className={`px-2 py-1 rounded border text-[11px] cursor-pointer transition-colors ${
                engineConfig.isForensicOptimized
                  ? "bg-indigo-950/50 border-indigo-500/40 text-indigo-300"
                  : "bg-slate-900 border-slate-800 text-slate-500"
              }`}
            >
              {engineConfig.isForensicOptimized ? "●" : "○"} Autopsie Live
            </button>

            <button
              type="button"
              onClick={() => {
                audioEngine.play("click");
                setAdversarialMode(!engineConfig.adversarialMode);
              }}
              className={`px-2 py-1 rounded border text-[11px] cursor-pointer transition-colors ${
                engineConfig.adversarialMode
                  ? "bg-amber-950/50 border-amber-500/40 text-amber-300"
                  : "bg-slate-900 border-slate-800 text-slate-500"
              }`}
            >
              {engineConfig.adversarialMode ? "●" : "○"} Adversarial
            </button>
          </div>
        </div>
      </div>

      {/* VUE 1: MULTI-SCÉNARIOS & SPECTRE */}
      {activeView === "SCENARIOS" && (
        <ScenariosOverviewSection
          drawName={drawName}
          result={result}
          isInferring={isInferring}
          selectedScenarioId={selectedScenarioId}
          selectedScenario={selectedScenario}
          hoveredIndex={hoveredIndex}
          spectrumData={spectrumData}
          spectrumMax={spectrumMax}
          spectrumMean={spectrumMean}
          onSetHoveredIndex={setHoveredIndex}
          onRunAnalysis={runAnalysis}
          onSelectScenario={handleScenarioClick}
          onSaveScenario={handleSave}
          onActivateScenario={handleActivateScenario}
          activeStoreScenarioName={activeStorePrediction?.scenarioName ?? null}
          onExportScenario={handleExportScenario}
          onSwitchToGenome={() => setActiveView("GENOME")}
          onMorphPair={handleMorphPair}
          onInspectBall={(n) => {
            audioEngine.play("click");
            setInspectingNumber(n);
          }}
        />
      )}

      {/* VUE 2: STUDIO DÉCISIONNEL & KELLY */}
      {activeView === "DECISION" && (
        <div className="space-y-4">
          {!result ? (
            <div className="flex flex-col items-center justify-center min-h-[380px] p-8 text-center bg-slate-950 rounded-xl border border-slate-800">
              <div className="p-4 bg-slate-900 rounded-xl mb-5 border border-slate-800">
                <Scale size={40} className="text-emerald-400" />
              </div>
              <h3 className="text-lg font-bold text-white uppercase tracking-wider mb-2">
                Studio Décisionnel &amp; Dimensionnement Kelly
              </h3>
              <p className="text-slate-400 max-w-md text-xs leading-relaxed mb-6">
                Initialisez l'inférence multi-scénarios pour activer le
                morphing continu, la promotion en prédiction active, le mode
                Rafale et le bordereau officiel.
              </p>
              <button
                onClick={runAnalysis}
                className="px-6 py-3 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg font-semibold text-xs uppercase tracking-wider transition-colors flex items-center gap-2 cursor-pointer"
              >
                <Zap size={14} /> Initialiser l'Inférence Multi-Scénarios
              </button>
            </div>
          ) : (
            <PlatinumDecisionStudio
              result={result}
              drawName={drawName}
              selectedScenarioId={
                morphPairOverride?.sourceId || selectedScenarioId
              }
              targetScenarioId={morphPairOverride?.targetId ?? null}
              onSelectScenarioId={handleScenarioClick}
              onActivateMorphedTicket={handleActivateMorphedTicket}
              activeStoreNumbers={activeStorePrediction?.suggestedNumbers ?? null}
            />
          )}
        </div>
      )}

      {/* VUE 3: ADN ALGORITHMIQUE */}
      {activeView === "GENOME" && (
        <div className="space-y-4">
          <div className="p-4 bg-slate-950 rounded-xl border border-slate-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white uppercase tracking-wider flex items-center gap-2">
                <Dna className="text-cyan-400" size={15} />
                <span>Séquence Génomique — {drawName}</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Régulation EpiGenome-SQ en direct et preuves statistiques par
                gène algorithmique.
              </p>
            </div>
            {!result ? (
              <button
                onClick={runAnalysis}
                className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Zap size={12} /> Lancer Inférence Scénarios
              </button>
            ) : (
              <span className="text-xs font-mono text-emerald-400">
                ● Scénarios synchronisés ({result.scenarios.length})
              </span>
            )}
          </div>

          <DnaGeneSequencerPanel drawName={drawName} />
        </div>
      )}

      {/* VUE 4: CALIBRATION & WALK-FORWARD OOS */}
      {activeView === "BACKTEST" && (
        <MetaBacktestCalibrationSection
          regimePivot={regimePivot}
          forensicGain={forensicGain}
          phaseFrequency={phaseFrequency}
          shannonEntropyFilter={shannonEntropyFilter}
          walkForwardSteps={walkForwardSteps}
          isBacktesting={isBacktesting}
          isAutoCalibrating={isAutoCalibrating}
          backtestResults={backtestResults}
          backtestVerdict={backtestVerdict}
          autoCalReport={autoCalReport}
          onChangeRegimePivot={setRegimePivot}
          onChangeForensicGain={setForensicGain}
          onChangePhaseFrequency={setPhaseFrequency}
          onToggleShannonFilter={() =>
            setShannonEntropyFilter((prev) => !prev)
          }
          onChangeWalkForwardSteps={setWalkForwardSteps}
          onResetDefaults={handleResetDefaults}
          onRunAutoCalibrate={runAutoCalibrate}
          onApplyCandidateOptions={handleApplyCandidateOptions}
          onRunBacktest={runBacktest}
          onRunAnalysis={runAnalysis}
          onClearBacktest={() => setBacktestResults(null)}
        />
      )}
    </div>
  );
};

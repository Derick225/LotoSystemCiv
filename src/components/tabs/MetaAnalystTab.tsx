import React, { useState, useEffect, useMemo } from "react";
import {
  generatePlatinumPrediction,
  savePlatinumHistory,
  getPlatinumHistory,
} from "../../services/metaAnalystService";
import { savePredictionToHistory } from "../../services/predictionHistoryService";
import { binomialUpperTail, benjaminiHochberg } from "../../utils/mathUtils";
import { saveTicket } from "../../services/userPreferencesService";
import { useNexusStore, useNexusActiveGenomicProfile } from "../../store/useNexusStore";
import type { PlatinumResult, PlatinumScenario, Prediction } from "../../types";
import { AlgoKey, ScoreBreakdown } from "../../shared/prediction.types";
import { useToast } from "../ui/Toast";
import { PredictionComputationOverlay } from "../prediction/PredictionComputationOverlay";
import { GenomicInoculationBar } from "../prediction/GenomicInoculationBar";
import { UnifiedDnaSieveRadar } from "../genomic/UnifiedDnaSieveRadar";
import { PlatinumDecisionStudio } from "../analysis/PlatinumDecisionStudio";
import { Layers, Zap, RefreshCw, Sliders, Dna, Scale } from "lucide-react";
import { audioEngine } from "../../utils/audioEngine";
import {
  BacktestResultsState,
  NEUTRAL_FDR_TOLERANCE,
  NULL_EXPECTED_HITS,
  NULL_PROB_AT_LEAST_2,
  ScenarioBacktestStat,
} from "./metaAnalyst/metaAnalystHelpers";
import { ScenariosOverviewSection } from "./metaAnalyst/ScenariosOverviewSection";
import { MetaBacktestCalibrationSection } from "./metaAnalyst/MetaBacktestCalibrationSection";

interface MetaAnalystTabProps {
  drawName: string;
}

export const MetaAnalystTab: React.FC<MetaAnalystTabProps> = ({ drawName }) => {
  const { showToast } = useToast();

  // Optimisation des sélecteurs pour éviter les re-renders inutiles
  const rawHistory = useNexusStore((state) => state.history);
  const history = React.useDeferredValue(rawHistory);
  const nexusLoading = useNexusStore((state) => state.loading);
  const spectral = useNexusStore((state) => state.spectral);
  const fractal = useNexusStore((state) => state.fractal);
  const volatility = useNexusStore((state) => state.volatility);
  const regularity = useNexusStore((state) => state.regularity);
  const symbioticContext = useNexusStore((state) => state.symbioticContext);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const activeGenomicProfile = useNexusActiveGenomicProfile(drawName);
  const effectiveWeights = activeGenomicProfile?.appliedWeights || globalWeights;
  const temporalDepth = useNexusStore((state) => state.temporalDepth);
  const useSpatioTemporalHawkes = useNexusStore(
    (state) => state.useSpatioTemporalHawkes
  );

  const [result, setResult] = useState<PlatinumResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string | null>(
    null
  );
  const [activeView, setActiveView] = useState<
    "SCENARIOS" | "GENOME" | "DECISION" | "BACKTEST"
  >("SCENARIOS");
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);

  // Advanced Operational Calibration Parameters
  const [regimePivot, setRegimePivot] = useState<number>(0.8);
  const [forensicGain, setForensicGain] = useState<number>(1.0);
  const [phaseFrequency, setPhaseFrequency] = useState<number>(1.0);
  const [shannonEntropyFilter, setShannonEntropyFilter] =
    useState<boolean>(false);

  // Backtesting Simulator state
  const [isBacktesting, setIsBacktesting] = useState<boolean>(false);
  const [loadingStep, setLoadingStep] = useState<string>("");
  const [loadingProgress, setLoadingProgress] = useState<number>(0);
  const [backtestResults, setBacktestResults] =
    useState<BacktestResultsState | null>(null);

  const handleScenarioClick = React.useCallback((id: string) => {
    audioEngine.play("click");
    setSelectedScenarioId(id);
  }, []);

  // PERSISTENCE EFFECT: Load last result on mount or when drawName changes
  useEffect(() => {
    let isMounted = true;
    const fetchHistory = async () => {
      const hist = await getPlatinumHistory(drawName);
      if (isMounted) {
        if (hist.length > 0) {
          setResult(hist[0]);
          setSelectedScenarioId("alpha");
        } else {
          setResult(null);
          setSelectedScenarioId(null);
        }
      }
    };
    fetchHistory();
    return () => {
      isMounted = false;
    };
  }, [drawName]);

  const runAnalysis = async () => {
    audioEngine.play("click");
    if (history.length < 15) {
      audioEngine.play("error");
      showToast("Dataset insuffisant pour la convergence.", "error");
      return;
    }
    setLoadingProgress(0);
    setLoadingStep("Calibrage du réseau de neurones artificiels...");
    setLoading(true);
    audioEngine.play("loading");

    try {
      const data = await generatePlatinumPrediction(
        drawName,
        history,
        { spectral, fractal, volatility: volatility ?? undefined },
        { regimePivot, forensicGain, phaseFrequency, shannonEntropyFilter },
        symbioticContext,
        undefined,
        (progress, message) => {
          setLoadingProgress(progress);
          setLoadingStep(message);
        },
        {
          temporalDepth,
          useSpatioTemporalHawkes,
          weights: effectiveWeights,
        }
      );

      setResult(data);
      setSelectedScenarioId("alpha");
      savePlatinumHistory(data);
      audioEngine.play("success");
      showToast("Convergence Tensorielle atteinte.", "success");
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

  const runBacktest = async () => {
    audioEngine.play("click");
    if (history.length < 18) {
      showToast(
        "Dataset insuffisant pour un backtest rétroactif (min. 18 tirages requis).",
        "error"
      );
      return;
    }
    setIsBacktesting(true);
    setLoadingProgress(0);
    setLoadingStep("Initialisation du rétro-audit temporel...");
    audioEngine.play("loading");

    try {
      const trialsCount = Math.min(8, history.length - 10);
      const detailsList: BacktestResultsState["details"] = [];
      const scenarioAccumulator: Record<
        string,
        { name: string; totalHits: number; ge2: number }
      > = {
        alpha: { name: "Alpha Core", totalHits: 0, ge2: 0 },
        beta: { name: "Beta Flow", totalHits: 0, ge2: 0 },
        gamma: { name: "Gamma Burst", totalHits: 0, ge2: 0 },
        delta: { name: "Delta Convergence", totalHits: 0, ge2: 0 },
        epsilon: { name: "Epsilon Forensic", totalHits: 0, ge2: 0 },
        zeta: { name: "Zeta Adversarial", totalHits: 0, ge2: 0 },
      };

      for (let j = trialsCount; j >= 1; j--) {
        await new Promise((resolve) => setTimeout(resolve, 0));

        const targetDraw = history[j - 1];
        const historicalWindow = history.slice(j);

        const pred = await generatePlatinumPrediction(
          drawName,
          historicalWindow,
          { spectral, fractal, volatility: volatility ?? undefined },
          { regimePivot, forensicGain, phaseFrequency, shannonEntropyFilter },
          symbioticContext,
          undefined,
          (progress, message) => {
            const trialIndex = trialsCount - j;
            const totalProgress = Math.round(
              ((trialIndex + progress / 100) / trialsCount) * 100
            );
            setLoadingProgress(totalProgress);
            setLoadingStep(
              `Backtest rétroactif ${trialIndex + 1}/${trialsCount} : ${message}`
            );
          },
          {
            temporalDepth,
            useSpatioTemporalHawkes,
            weights: effectiveWeights,
          }
        );

        const winners = new Set(
          Array.isArray(targetDraw?.gagnants) ? targetDraw.gagnants : []
        );
        const stepHits: Record<string, number> = {};

        (pred?.scenarios || []).forEach((s) => {
          if (!s) return;
          const sNums = Array.isArray(s.numbers) ? s.numbers : [];
          const hits = sNums.filter((num) => winners.has(num)).length;
          stepHits[s.id] = hits;

          if (scenarioAccumulator[s.id]) {
            scenarioAccumulator[s.id].name = s.name;
            scenarioAccumulator[s.id].totalHits += hits;
            if (hits >= 2) {
              scenarioAccumulator[s.id].ge2 += 1;
            }
          }
        });

        detailsList.push({
          drawDate: targetDraw.date || `Tirage rétroactif -${j}`,
          actualWinners: targetDraw.gagnants,
          scenarioHits: stepHits,
        });
      }

      const stats: Record<string, ScenarioBacktestStat> = {};
      let maxTotalHits = -1;
      let bestScen = "Alpha Core";

      const rawPValues: Record<string, number> = {};

      Object.keys(scenarioAccumulator).forEach((id) => {
        const item = scenarioAccumulator[id];
        rawPValues[id] = binomialUpperTail(
          item.ge2,
          trialsCount,
          NULL_PROB_AT_LEAST_2
        );

        if (item.totalHits > maxTotalHits) {
          maxTotalHits = item.totalHits;
          bestScen = item.name;
        }
      });

      const qValues = benjaminiHochberg(rawPValues);

      Object.keys(scenarioAccumulator).forEach((id) => {
        const item = scenarioAccumulator[id];
        const meanHits = item.totalHits / trialsCount;
        const p = rawPValues[id];
        const q = qValues[id];

        stats[id] = {
          name: item.name,
          meanHits: Number(meanHits.toFixed(2)),
          expectedHits: Number(NULL_EXPECTED_HITS.toFixed(2)),
          ge2Count: item.ge2,
          ge2Rate: Number(((item.ge2 / trialsCount) * 100).toFixed(1)),
          nullGe2Rate: Number((NULL_PROB_AT_LEAST_2 * 100).toFixed(2)),
          totalHits: item.totalHits,
          pValue: Number.isFinite(p) ? Number(p.toFixed(4)) : null,
          qValue: Number.isFinite(q) ? Number(q.toFixed(4)) : null,
        };
      });

      setBacktestResults({
        trials: trialsCount,
        scenariosStats: stats,
        details: detailsList,
        bestScenario: bestScen,
      });

      showToast(
        `Rétro-audit complété sur ${trialsCount} cycles de test stochastique.`,
        "success"
      );
      audioEngine.play("success");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast("L'audit rétroactif a échoué : " + msg, "error");
      audioEngine.play("error");
    } finally {
      setIsBacktesting(false);
    }
  };

  const handleSave = async (scenario: PlatinumScenario) => {
    audioEngine.play("click");
    await saveTicket({
      numbers: scenario.numbers,
      drawName,
      strategy: `Platinum ${scenario.name}`,
    });

    if (result) {
      const breakdown: Record<number, ScoreBreakdown> = {};
      const safeScenarioNums = Array.isArray(scenario?.numbers)
        ? scenario.numbers
        : [];
      const channels = Object.entries(result.channelScores ?? {}) as [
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

      const predictionObj: Prediction = {
        suggestedNumbers: scenario.numbers,
        candidates: scenario.numbers,
        confidence: result.confidence,
        analysis: scenario.description,
        breakdown,
        scenarioName: `Platinum ${scenario.name}`,
        timestamp: Date.now(),
      };
      await savePredictionToHistory(drawName, predictionObj, undefined, {
        spectral,
        fractal,
        volatility: volatility ?? undefined,
        regularity,
      });
    }

    audioEngine.play("success");
    showToast("Vecteur sécurisé et autopsié.", "success");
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
      link.download = `NexusPro_Platinum_${scenario.name}_${drawName}_${
        new Date().toISOString().split("T")[0]
      }.png`;
      link.click();

      showToast("Analyse exportée avec succès !", "success");
      audioEngine.play("success");
    } catch (e) {
      console.error("Export error:", e);
      showToast("Erreur lors de l'export.", "error");
      audioEngine.play("error");
    }
  };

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
  const isInferring = loading || isBacktesting || initialDataLoad;

  return (
    <div className="space-y-6 animate-fade-in pb-20 w-full overflow-hidden">
      <PredictionComputationOverlay
        isComputing={isInferring}
        computingStep={
          loadingStep ||
          (isBacktesting
            ? "Rétro-audit temporel..."
            : initialDataLoad
              ? "Chargement de l'historique du tirage..."
              : "Fusion des tenseurs probabilistes...")
        }
        historyLength={history.length}
        progress={loadingProgress}
      />

      {/* 0. WORKSTATION SUB-NAVIGATION */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-2 bg-slate-900/80 backdrop-blur-md rounded-2xl border border-white/5">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          <button
            onClick={() => {
              audioEngine.play("click");
              setActiveView("SCENARIOS");
            }}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-black uppercase tracking-wider transition-all ${
              activeView === "SCENARIOS"
                ? "bg-indigo-600 text-white shadow-lg shadow-indigo-600/30"
                : "text-slate-400 hover:text-white hover:bg-slate-800/60"
            }`}
          >
            <Layers size={14} />
            <span>Multi-Scénarios & Spectre</span>
          </button>

          <button
            onClick={() => {
              audioEngine.play("click");
              setActiveView("GENOME");
            }}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-black uppercase tracking-wider transition-all ${
              activeView === "GENOME"
                ? "bg-violet-600 text-white shadow-lg shadow-violet-600/30"
                : "text-slate-400 hover:text-white hover:bg-slate-800/60"
            }`}
          >
            <Dna size={14} />
            <span>Génome &amp; Radar ADN</span>
            <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-violet-400/20 text-violet-200">
              Direct
            </span>
          </button>

          <button
            onClick={() => {
              audioEngine.play("click");
              setActiveView("DECISION");
            }}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-black uppercase tracking-wider transition-all ${
              activeView === "DECISION"
                ? "bg-emerald-600 text-white shadow-lg shadow-emerald-600/30"
                : "text-slate-400 hover:text-white hover:bg-slate-800/60"
            }`}
          >
            <Scale size={14} />
            <span>Studio Décisionnel & Kelly</span>
          </button>

          <button
            onClick={() => {
              audioEngine.play("click");
              setActiveView("BACKTEST");
            }}
            className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-black uppercase tracking-wider transition-all ${
              activeView === "BACKTEST"
                ? "bg-amber-600 text-white shadow-lg shadow-amber-600/30"
                : "text-slate-400 hover:text-white hover:bg-slate-800/60"
            }`}
          >
            <Sliders size={14} />
            <span>Calibration & Rétro-Audit</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          {result ? (
            <button
              onClick={runAnalysis}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-indigo-400 text-[10px] font-black uppercase tracking-widest border border-white/5 transition-all active:scale-95"
            >
              <RefreshCw size={12} />
              Re-Scan
            </button>
          ) : (
            <button
              onClick={runAnalysis}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-[10px] font-black uppercase tracking-widest transition-all active:scale-95 shadow-md shadow-indigo-600/30"
            >
              <Zap size={12} />
              Lancer Inférence
            </button>
          )}
        </div>
      </div>

      <GenomicInoculationBar
        drawName={drawName}
        isComputing={isInferring}
        onAfterInoculate={() => runAnalysis()}
        compact
      />

      {/* VIEW 1: MULTI-SCÉNARIOS & SPECTRE */}
      {activeView === "SCENARIOS" && (
        <ScenariosOverviewSection
          drawName={drawName}
          history={history}
          activeGenomicProfile={activeGenomicProfile}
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
          onExportScenario={handleExportScenario}
          onSwitchToGenome={() => setActiveView("GENOME")}
        />
      )}

      {/* VIEW 2: GÉNOME & RADAR ADN */}
      {activeView === "GENOME" && (
        <div className="space-y-4">
          <div className="p-4 bg-slate-900/60 rounded-2xl border border-white/5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-black text-white uppercase tracking-wider flex items-center gap-2">
                <Dna className="text-violet-400" size={16} />
                Autopsie Génomique &amp; Radar ADN — {drawName}
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Exploration déterministe autonome : accessible en continu avant ou
                après inférence des scénarios.
              </p>
            </div>
            {!result ? (
              <button
                onClick={runAnalysis}
                className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-[10px] font-black uppercase tracking-widest transition-all active:scale-95 flex items-center gap-1.5 shadow-md shadow-indigo-600/20"
              >
                <Zap size={12} /> Lancer Inférence Scénarios
              </button>
            ) : (
              <span className="text-[10px] font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-1 rounded-lg">
                Scénarios Synchronisés ({result.scenarios.length})
              </span>
            )}
          </div>

          <UnifiedDnaSieveRadar
            drawName={drawName}
            initialViewMode="RADAR"
            scenarios={result?.scenarios}
            selectedScenarioId={selectedScenarioId}
            onSelectScenarioId={handleScenarioClick}
          />
        </div>
      )}

      {/* VIEW 3: STUDIO DÉCISIONNEL & KELLY */}
      {activeView === "DECISION" && (
        <div className="space-y-4">
          {!result ? (
            <div className="flex flex-col items-center justify-center min-h-[400px] p-8 text-center bg-slate-900/50 rounded-3xl border border-white/5">
              <div className="p-5 bg-slate-900 rounded-full shadow-2xl mb-6 border border-white/5">
                <Scale size={48} className="text-emerald-400" />
              </div>
              <h3 className="text-xl font-black text-white uppercase tracking-wider mb-2">
                Studio Décisionnel &amp; Dimensionnement Kelly
              </h3>
              <p className="text-slate-400 max-w-md text-xs font-medium leading-relaxed mb-6">
                Le Studio requiert un résultat d'inférence multi-scénarios pour
                activer le morphing continu $(\alpha \in [0, 1])$, le calcul
                d'espérance mathématique (EV) et l'allocation Kelly fractionnaire
                selon les cotes officielles LONACI.
              </p>
              <button
                onClick={runAnalysis}
                className="px-8 py-4 bg-emerald-600 hover:bg-emerald-500 text-white rounded-2xl font-black text-xs uppercase tracking-widest shadow-xl shadow-emerald-600/20 transition-all active:scale-95 flex items-center gap-2"
              >
                <Zap size={14} /> Initialiser l'Inférence Multi-Scénarios
              </button>
            </div>
          ) : (
            <PlatinumDecisionStudio
              result={result}
              drawName={drawName}
              selectedScenarioId={selectedScenarioId}
              onSelectScenarioId={handleScenarioClick}
            />
          )}
        </div>
      )}

      {/* VIEW 4: CALIBRATION & RÉTRO-AUDIT */}
      {activeView === "BACKTEST" && (
        <MetaBacktestCalibrationSection
          regimePivot={regimePivot}
          forensicGain={forensicGain}
          phaseFrequency={phaseFrequency}
          shannonEntropyFilter={shannonEntropyFilter}
          isBacktesting={isBacktesting}
          backtestResults={backtestResults}
          backtestVerdict={backtestVerdict}
          onChangeRegimePivot={setRegimePivot}
          onChangeForensicGain={setForensicGain}
          onChangePhaseFrequency={setPhaseFrequency}
          onToggleShannonFilter={() =>
            setShannonEntropyFilter((prev) => !prev)
          }
          onRunBacktest={runBacktest}
          onRunAnalysis={runAnalysis}
          onClearBacktest={() => setBacktestResults(null)}
        />
      )}
    </div>
  );
};

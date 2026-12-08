import React, { useState, useRef, useEffect, useCallback } from "react";
import {
  BacktestingFramework,
  WalkForwardMetric,
  MonteCarloResult,
} from "../../../services/backtest/framework";
import { BettingStrategy } from "../../../services/backtest/engine";
import { useUnifiedEngineConfig } from "../../../store/useNexusStore";
import { Play, RefreshCw, Activity, Dna } from "lucide-react";
import {
  ResponsiveContainer,
  CartesianGrid,
  XAxis,
  YAxis,
  Tooltip,
  Legend,
  LineChart,
  Line,
  BarChart,
  Bar,
  AreaChart,
  Area,
} from "recharts";
import { audioEngine } from "../../../utils/audioEngine";
import { OosBenchmarkContractStrip } from "./OosBenchmarkContractStrip";
import {
  buildUnifiedForensicFromSimulationScenario,
  createSimulationScenarioRecord,
  saveSimulationScenario,
  setPendingReplayScenario,
  setPendingWhatIfScenario,
  UnifiedSimulationScenarioRecord,
} from "../../../services/backtest/oosBenchmarkContract";
import { exportUnifiedScenarioToJSON } from "../../../services/forensic/forensicProofStandard";
import { generateUnifiedForensicScenarioPDF } from "../../../services/exportService";
import { useToast } from "../../ui/Toast";
import { AlgoKey } from "../../../shared/prediction.types";
import { getDefaultWeights } from "../../../services/prediction/weightsManager";
import { AlgoWeights } from "../../../types";

interface WalkForwardTabProps {
  drawName: string;
  history: any[];
  globalWeights: any;
}

export const WalkForwardTab: React.FC<WalkForwardTabProps> = React.memo(
  ({ drawName, history, globalWeights }) => {
    const engineConfig = useUnifiedEngineConfig();
    const {
      temporalDepth,
      isForensicOptimized,
      useSpatioTemporalHawkes,
      adversarialMode,
      forcedOutsiderCount,
    } = engineConfig;
    const { showToast } = useToast();

    const [wfResults, setWfResults] = useState<Record<string, WalkForwardMetric> | null>(null);
    const [selectedModel, setSelectedModel] = useState<string>("Full Hybrid");
    const [wfRunning, setWfRunning] = useState(false);
    const [wfProgress, setWfProgress] = useState(0);
    const [savedNotice, setSavedNotice] = useState(false);

    const [mcResults, setMcResults] = useState<MonteCarloResult | null>(null);
    const [mcRunning, setMcRunning] = useState(false);

    const [strategy, setStrategy] = useState<BettingStrategy>("FLAT");
    const [depth, setDepth] = useState<number>(50);
    const [initialBankroll, setInitialBankroll] = useState<number>(50000);
    const [unitBet, setUnitBet] = useState<number>(200);
    const [payoutModel, setPayoutModel] = useState<string>("LEGACY");

    const isMounted = useRef(true);
    useEffect(() => {
      isMounted.current = true;
      return () => {
        isMounted.current = false;
      };
    }, []);

    const handleRunWalkForward = useCallback(async () => {
      if (history.length < 10) return;
      audioEngine.play("click");
      setWfRunning(true);
      setWfResults(null);
      setMcResults(null);
      setSavedNotice(false);
      setWfProgress(0);

      try {
        const results = await BacktestingFramework.runWalkForward(
          drawName,
          history,
          globalWeights,
          depth,
          strategy === "CONFIDENCE_SMART" ? "FLAT" : (strategy as any),
          initialBankroll,
          unitBet,
          (p) => {
            if (isMounted.current) setWfProgress(p);
          },
          payoutModel,
          {
            temporalDepth,
            isForensicOptimized,
            useSpatioTemporalHawkes,
            adversarialMode,
            forcedOutsiderCount,
          }
        );

        if (isMounted.current) {
          audioEngine.play("success");
          setWfResults(results);
          setSelectedModel("Full Hybrid");
          setWfRunning(false);
          setWfProgress(100);
        }
      } catch (e) {
        console.error(e);
        audioEngine.play("error");
        if (isMounted.current) setWfRunning(false);
      }
    }, [
      drawName,
      history,
      globalWeights,
      depth,
      strategy,
      initialBankroll,
      unitBet,
      payoutModel,
      temporalDepth,
      isForensicOptimized,
      useSpatioTemporalHawkes,
      adversarialMode,
      forcedOutsiderCount,
    ]);

    const handleRunMonteCarlo = useCallback(() => {
      audioEngine.play("click");
      setMcRunning(true);
      setMcResults(null);

      setTimeout(() => {
        try {
          const results = BacktestingFramework.runMonteCarlo({
            runs: 1000,
            depth,
            initialBankroll,
            unitBet,
            strategyWeights: globalWeights,
          });

          if (isMounted.current) {
            audioEngine.play("success");
            setMcResults(results);
            setMcRunning(false);
          }
        } catch (e) {
          console.error(e);
          audioEngine.play("error");
          if (isMounted.current) setMcRunning(false);
        }
      }, 80);
    }, [depth, initialBankroll, unitBet, globalWeights]);

    const resolveWeightsForModel = useCallback(
      (modelName: string): AlgoWeights => {
        if (modelName === "Frequency Only") {
          const w = { ...getDefaultWeights() } as Record<string, number>;
          Object.keys(w).forEach((k) => {
            w[k] = k === AlgoKey.FREQUENCY ? 1 : 0;
          });
          return w as AlgoWeights;
        }
        return globalWeights;
      },
      [globalWeights]
    );

    const activeMetric = wfResults
      ? wfResults[selectedModel] || wfResults["Full Hybrid"] || Object.values(wfResults)[0]
      : null;

    const buildScenarioRecord = useCallback((): UnifiedSimulationScenarioRecord | null => {
      if (!activeMetric?.oosContract) return null;
      const netProfit = activeMetric.finalBankroll - activeMetric.initBankroll;
      const winCount =
        (activeMetric.totalHits[2] || 0) +
        (activeMetric.totalHits[3] || 0) +
        (activeMetric.totalHits[4] || 0) +
        (activeMetric.totalHits[5] || 0);
      return createSimulationScenarioRecord({
        sourceModule: "walk_forward",
        label: `Walk-Forward · ${activeMetric.strategyName} (${activeMetric.totalDraws} tirages)`,
        drawName,
        weights: resolveWeightsForModel(activeMetric.strategyName),
        engineConfig: {
          ...engineConfig,
          adversarialMode:
            activeMetric.strategyName === "Adversarial Defensive"
              ? true
              : engineConfig.adversarialMode,
        },
        simulationParams: {
          depth: activeMetric.totalDraws,
          strategy,
          initialBankroll,
          unitBet,
          payoutModel,
        },
        oosMetrics: activeMetric.oosContract,
        financialSummary: {
          netProfit,
          roi: activeMetric.roi,
          maxDrawdown: activeMetric.maxDrawdown,
          winRate:
            activeMetric.totalDraws > 0 ? (winCount / activeMetric.totalDraws) * 100 : 0,
          sharpeRatio: 0,
        },
      });
    }, [
      activeMetric,
      drawName,
      resolveWeightsForModel,
      engineConfig,
      strategy,
      initialBankroll,
      unitBet,
      payoutModel,
    ]);

    const handleSaveScenario = () => {
      const rec = buildScenarioRecord();
      if (!rec) return;
      saveSimulationScenario(rec);
      setSavedNotice(true);
      audioEngine.play("success");
      showToast(`Scénario "${rec.label}" archivé dans le Coffre Unifié.`, "success");
    };

    const handleExportJSON = () => {
      const rec = buildScenarioRecord();
      if (!rec) return;
      audioEngine.play("click");
      exportUnifiedScenarioToJSON(buildUnifiedForensicFromSimulationScenario(rec, history));
      showToast("Scénario Walk-Forward exporté en JSON.", "success");
    };

    const handleExportPDF = async () => {
      const rec = buildScenarioRecord();
      if (!rec) return;
      try {
        audioEngine.play("click");
        await generateUnifiedForensicScenarioPDF(
          buildUnifiedForensicFromSimulationScenario(rec, history)
        );
        showToast("Rapport Walk-Forward OOS exporté en PDF.", "success");
      } catch (err: any) {
        showToast("Erreur export PDF : " + err?.message, "error");
      }
    };

    return (
      <div className="space-y-6 w-full">
        {/* Walk Forward Controller */}
        <div className="bg-slate-950/95 p-6 md:p-8 rounded-2xl border border-slate-800 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
            <div className="flex items-center gap-3">
              <div className="p-3 bg-indigo-950/70 rounded-xl border border-indigo-500/30 text-indigo-400">
                <Dna size={24} />
              </div>
              <div>
                <h3 className="text-xl md:text-2xl font-black text-white uppercase tracking-tight">
                  Validation Walk-Forward Continue
                </h3>
                <p className="text-slate-400 text-xs mt-0.5">
                  Fenêtre glissante causale stricte N → N+1 sur{" "}
                  <strong className="text-emerald-400">{drawName}</strong> · Comparatif 4 modèles
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono font-bold uppercase shrink-0">
              <span className="px-2.5 py-1 bg-slate-900 border border-emerald-500/30 text-emerald-400 rounded-lg">
                ● Entraînement ≤ t / Test t+1
              </span>
              <span className="px-2.5 py-1 bg-slate-900 border border-indigo-500/30 text-indigo-300 rounded-lg">
                4 Modèles Comparés
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 bg-slate-900/60 p-5 rounded-xl border border-slate-800">
            <div>
              <label
                htmlFor="wf-depth"
                className="block text-[10px] font-mono font-bold uppercase text-indigo-400 tracking-wider mb-1.5"
              >
                Profondeur (Tirages)
              </label>
              <select
                id="wf-depth"
                value={depth}
                onChange={(e) => {
                  audioEngine.play("click");
                  setDepth(Number(e.target.value));
                }}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
              >
                <option value={20}>20 derniers tirages</option>
                <option value={50}>50 derniers tirages (Std)</option>
                <option value={100}>100 derniers tirages (Max)</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="wf-strategy"
                className="block text-[10px] font-mono font-bold uppercase text-indigo-400 tracking-wider mb-1.5"
              >
                Régime de Mises
              </label>
              <select
                id="wf-strategy"
                value={strategy}
                onChange={(e) => {
                  audioEngine.play("click");
                  setStrategy(e.target.value as BettingStrategy);
                }}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
              >
                <option value="FLAT">Mise Plate (Std)</option>
                <option value="MARTINGALE">Martingale</option>
                <option value="KELLY">Kelly Scientifique</option>
              </select>
            </div>

            <div>
              <label
                htmlFor="wf-bankroll"
                className="block text-[10px] font-mono font-bold uppercase text-indigo-400 tracking-wider mb-1.5"
              >
                Capital Initial (F)
              </label>
              <input
                id="wf-bankroll"
                type="number"
                step={5000}
                min={1000}
                value={initialBankroll}
                onChange={(e) => setInitialBankroll(Math.max(1000, Number(e.target.value)))}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono tabular-nums text-slate-200 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <label
                htmlFor="wf-unitbet"
                className="block text-[10px] font-mono font-bold uppercase text-indigo-400 tracking-wider mb-1.5"
              >
                Mise Unitaire (F)
              </label>
              <input
                id="wf-unitbet"
                type="number"
                step={50}
                min={50}
                value={unitBet}
                onChange={(e) => setUnitBet(Math.max(50, Number(e.target.value)))}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono tabular-nums text-slate-200 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div>
              <label
                htmlFor="wf-payout"
                className="block text-[10px] font-mono font-bold uppercase text-indigo-400 tracking-wider mb-1.5"
              >
                Barème Gains
              </label>
              <select
                id="wf-payout"
                value={payoutModel}
                onChange={(e) => {
                  audioEngine.play("click");
                  setPayoutModel(e.target.value);
                }}
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
              >
                <option value="LEGACY">Classique</option>
                <option value="STANDARD">LONACI Standard</option>
                <option value="DOUBLE_CHANCE">Double Chance</option>
                <option value="DOUBLE_CHANCE_MACHINE">Double Chance Machine</option>
              </select>
            </div>
          </div>

          <div className="max-w-md mx-auto">
            <button
              type="button"
              onClick={handleRunWalkForward}
              disabled={wfRunning}
              className="w-full py-3.5 px-6 bg-indigo-600 hover:bg-indigo-500 text-white border border-indigo-400/50 rounded-xl font-mono font-bold uppercase text-xs tracking-[0.18em] flex items-center justify-center gap-2.5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
            >
              {wfRunning ? (
                <RefreshCw className="animate-spin text-white" size={16} />
              ) : (
                <Play size={16} className="fill-current" />
              )}
              <span>
                {wfRunning
                  ? `Exécution Forensique glissante ${wfProgress}%`
                  : "Lancer le Walk-Forward"}
              </span>
            </button>
          </div>
        </div>

        {wfResults && (
          <div className="space-y-6">
            {activeMetric?.oosContract && (
              <OosBenchmarkContractStrip
                metrics={activeMetric.oosContract}
                title={`Contrat OOS — Modèle ${activeMetric.strategyName} (${drawName})`}
                subtitle="Sélectionnez n'importe quelle carte modèle ci-dessous pour inspecter et rejouer son contrat OOS."
                sourceLabel="Walk-Forward & MC"
                onSaveScenario={handleSaveScenario}
                onExportJSON={handleExportJSON}
                onExportPDF={handleExportPDF}
                onOpenReplay={() => {
                  const rec = buildScenarioRecord();
                  if (rec) setPendingReplayScenario(rec);
                }}
                onOpenWhatIf={() => {
                  const rec = buildScenarioRecord();
                  if (rec) setPendingWhatIfScenario(rec);
                }}
                savedNotice={savedNotice}
              />
            )}

            {/* 4 Models Cards Comparative Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {Object.values(wfResults).map((metric) => {
                const isProfitable = metric.finalBankroll >= metric.initBankroll;
                const isSelected = selectedModel === metric.strategyName;
                const oos = metric.oosContract;
                return (
                  <div
                    key={metric.strategyName}
                    onClick={() => {
                      audioEngine.play("click");
                      setSelectedModel(metric.strategyName);
                      setSavedNotice(false);
                    }}
                    className={`p-5 rounded-2xl border bg-slate-950 flex flex-col justify-between transition-colors cursor-pointer font-mono tabular-nums ${
                      isSelected
                        ? "border-indigo-400 bg-indigo-950/20"
                        : "border-slate-800 hover:border-slate-700"
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between mb-4">
                        <div>
                          <div className="text-[9px] font-bold uppercase text-slate-400 tracking-wider">
                            {isSelected ? "● MODÈLE ACTIF (CONTRAT OOS)" : "Modèle de Test"}
                          </div>
                          <h4 className="text-lg font-black text-white uppercase tracking-tight">
                            {metric.strategyName}
                          </h4>
                        </div>
                        <span
                          className={`text-[10px] font-bold uppercase px-2.5 py-1 rounded border ${
                            isProfitable
                              ? "bg-emerald-950/60 text-emerald-400 border-emerald-500/30"
                              : "bg-rose-950/60 text-rose-400 border-rose-500/30"
                          }`}
                        >
                          {metric.roi >= 0 ? "+" : ""}
                          {metric.roi}% ROI
                        </span>
                      </div>

                      {/* Unified Financial & OOS Grid */}
                      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 mb-5">
                        <div className="bg-slate-900/70 p-2.5 rounded-lg border border-slate-800 text-center">
                          <span className="text-[8px] font-bold uppercase text-slate-500 block">
                            Solde
                          </span>
                          <div className="text-xs font-black text-white">
                            {metric.finalBankroll.toLocaleString()} F
                          </div>
                        </div>
                        <div className="bg-slate-900/70 p-2.5 rounded-lg border border-slate-800 text-center">
                          <span className="text-[8px] font-bold uppercase text-slate-500 block">
                            DD Max
                          </span>
                          <div className="text-xs font-black text-rose-400">
                            -{metric.maxDrawdown}%
                          </div>
                        </div>
                        <div className="bg-slate-900/70 p-2.5 rounded-lg border border-slate-800 text-center">
                          <span className="text-[8px] font-bold uppercase text-slate-500 block">
                            Hit Lift
                          </span>
                          <div
                            className={`text-xs font-black ${
                              (oos?.hitLift ?? 1) >= 1 ? "text-emerald-400" : "text-rose-400"
                            }`}
                          >
                            {oos ? `${oos.hitLift.toFixed(2)}x` : "n/d"}
                          </div>
                        </div>
                        <div className="bg-slate-900/70 p-2.5 rounded-lg border border-slate-800 text-center">
                          <span className="text-[8px] font-bold uppercase text-slate-500 block">
                            Brier Skill
                          </span>
                          <div
                            className={`text-xs font-black ${
                              (oos?.brierSkillPct ?? 0) >= 0
                                ? "text-emerald-400"
                                : "text-amber-400"
                            }`}
                          >
                            {oos
                              ? `${oos.brierSkillPct >= 0 ? "+" : ""}${oos.brierSkillPct.toFixed(2)}%`
                              : "n/d"}
                          </div>
                        </div>
                        <div className="bg-slate-900/70 p-2.5 rounded-lg border border-slate-800 text-center">
                          <span className="text-[8px] font-bold uppercase text-slate-500 block">
                            Stabilité
                          </span>
                          <div className="text-xs font-black text-indigo-300">
                            {oos ? `${oos.regimeStabilityPct.toFixed(1)}%` : "n/d"}
                          </div>
                        </div>
                        <div className="bg-slate-900/70 p-2.5 rounded-lg border border-slate-800 text-center">
                          <span className="text-[8px] font-bold uppercase text-slate-500 block">
                            Brier
                          </span>
                          <div className="text-xs font-black text-cyan-300">
                            {metric.brierScore}
                          </div>
                        </div>
                      </div>

                      {/* Hits Distributions */}
                      <div className="mb-4">
                        <div className="text-[9px] font-bold uppercase text-indigo-400 tracking-wider mb-2">
                          Répartition des Hits (Tirages gagnés)
                        </div>
                        <div className="grid grid-cols-5 gap-1.5">
                          {[1, 2, 3, 4, 5].map((k) => {
                            const count = metric.totalHits[k as 1 | 2 | 3 | 4 | 5] || 0;
                            return (
                              <div
                                key={k}
                                className="bg-slate-900 border border-slate-800 rounded-lg p-2 text-center"
                              >
                                <div className="text-[8px] font-bold text-slate-500">{k}★</div>
                                <div className="text-xs font-black text-white">{count}</div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-slate-800 grid grid-cols-3 gap-2 text-[10px]">
                      <div>
                        <span className="text-slate-500 block">UFI Moyen</span>
                        <span className="font-bold text-slate-300">{metric.avgUFI} / 100</span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Régime</span>
                        <span className="font-bold text-indigo-300">
                          {oos?.regimeLabel || "n/d"}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-slate-500 block">Anomalies UFI</span>
                        <span
                          className={`font-bold ${
                            metric.blackSwanCount > 0 ? "text-amber-400" : "text-slate-400"
                          }`}
                        >
                          {metric.blackSwanCount} Cygnes Noirs
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Multiline Capital Curve Chart */}
            <div className="bg-slate-950 p-6 rounded-2xl border border-slate-800 h-96">
              <h4 className="text-xs font-mono font-bold text-slate-300 uppercase tracking-wider mb-5 flex items-center gap-2">
                <Activity size={14} className="text-indigo-400" /> Courbes Comparatives de Capital
                (Walk-Forward)
              </h4>
              <div className="w-full h-80">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart
                    data={(() => {
                      const hybridHist = wfResults["Full Hybrid"]?.history || [];
                      return hybridHist.map((entry, idx) => ({
                        date: entry.date,
                        "Baseline Random": wfResults["Baseline Random"]?.history[idx]?.balance || 0,
                        "Frequency Only": wfResults["Frequency Only"]?.history[idx]?.balance || 0,
                        "Full Hybrid": wfResults["Full Hybrid"]?.history[idx]?.balance || 0,
                        "Adversarial Defensive":
                          wfResults["Adversarial Defensive"]?.history[idx]?.balance || 0,
                      }));
                    })()}
                    margin={{ top: 10, right: 10, left: 10, bottom: 10 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" opacity={0.08} />
                    <XAxis dataKey="date" hide />
                    <YAxis stroke="#475569" fontSize={10} domain={["auto", "auto"]} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "#020617",
                        border: "1px solid #1e293b",
                        borderRadius: "10px",
                        fontSize: "10px",
                      }}
                    />
                    <Legend
                      wrapperStyle={{
                        fontSize: "9px",
                        textTransform: "uppercase",
                        fontWeight: "bold",
                      }}
                    />
                    <Line
                      type="monotone"
                      strokeWidth={1.5}
                      dataKey="Baseline Random"
                      stroke="#64748b"
                      dot={false}
                    />
                    <Line
                      type="monotone"
                      strokeWidth={1.5}
                      dataKey="Frequency Only"
                      stroke="#f59e0b"
                      dot={false}
                    />
                    <Line
                      type="monotone"
                      strokeWidth={3}
                      dataKey="Full Hybrid"
                      stroke="#6366f1"
                      dot={false}
                    />
                    <Line
                      type="monotone"
                      strokeWidth={3}
                      dataKey="Adversarial Defensive"
                      stroke="#10b981"
                      dot={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* Calibration Curve and Monte Carlo Chart */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="bg-slate-950 p-6 rounded-2xl border border-slate-800 h-96 flex flex-col justify-between">
                <div>
                  <h4 className="text-xs font-mono font-bold text-slate-300 uppercase tracking-wider mb-1.5 flex items-center gap-2">
                    <Activity size={14} className="text-indigo-400" /> Calibration Probabiliste (
                    {activeMetric?.strategyName || "Full Hybrid"})
                  </h4>
                  <p className="text-[11px] text-slate-500 mb-4">
                    Compare la probabilité estimée du modèle avec le taux réel observé par tranche.
                  </p>
                </div>
                <div className="w-full h-64">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={activeMetric?.calibrationCurve || []}
                      margin={{ top: 10, right: 10, left: 10, bottom: 10 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" opacity={0.08} />
                      <XAxis dataKey="label" stroke="#475569" fontSize={9} />
                      <YAxis stroke="#475569" fontSize={9} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#020617",
                          border: "1px solid #1e293b",
                          fontSize: "10px",
                          borderRadius: "10px",
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: "9px" }} />
                      <Bar
                        name="Attendu (Théorique)"
                        dataKey="expectedProb"
                        fill="#312e81"
                        radius={[4, 4, 0, 0]}
                      />
                      <Bar
                        name="Réel Constaté"
                        dataKey="actualRate"
                        fill="#4f46e5"
                        radius={[4, 4, 0, 0]}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="bg-slate-950 p-6 rounded-2xl border border-slate-800 h-96 flex flex-col justify-between">
                <div>
                  <h4 className="text-xs font-mono font-bold text-slate-300 uppercase tracking-wider mb-1.5 flex items-center gap-2">
                    <Activity size={14} className="text-emerald-400" /> Stress-Test de Ruine Monte
                    Carlo (1000 Runs)
                  </h4>
                  <p className="text-[11px] text-slate-500 mb-4">
                    1 000 trajectoires hypergéométriques déterministes 5/90 pour borner le drawdown
                    maximal absolu.
                  </p>
                </div>

                {!mcResults ? (
                  <div className="flex-1 flex flex-col items-center justify-center p-6 text-center">
                    <button
                      type="button"
                      onClick={handleRunMonteCarlo}
                      disabled={mcRunning}
                      className="px-6 py-3.5 bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-400/40 rounded-xl font-mono font-bold text-xs uppercase tracking-wider transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {mcRunning ? "Stress-Test en cours..." : "Calculer le Risque de Faillite"}
                    </button>
                  </div>
                ) : (
                  <div className="flex-1 flex flex-col justify-between mt-2 font-mono tabular-nums">
                    <div className="grid grid-cols-3 gap-3 mb-4 bg-slate-900/70 p-3.5 rounded-xl border border-slate-800">
                      <div className="text-center">
                        <span className="text-[9px] font-bold text-slate-500 uppercase block">
                          Risque de Ruine
                        </span>
                        <div
                          className={`text-sm font-black ${
                            mcResults.ruinRisk > 10 ? "text-rose-400" : "text-emerald-400"
                          }`}
                        >
                          {mcResults.ruinRisk}%
                        </div>
                      </div>
                      <div className="text-center">
                        <span className="text-[9px] font-bold text-slate-500 uppercase block">
                          Capital Médian
                        </span>
                        <div className="text-sm font-black text-indigo-400">
                          {Math.round(mcResults.medianFinalBalance).toLocaleString()} F
                        </div>
                      </div>
                      <div className="text-center">
                        <span className="text-[9px] font-bold text-slate-500 uppercase block">
                          Ratio Sharpe
                        </span>
                        <div className="text-sm font-black text-amber-400">
                          {mcResults.expectedSharpe}
                        </div>
                      </div>
                    </div>

                    <div className="text-[10px] font-bold text-slate-400 uppercase flex justify-between px-1 mb-2">
                      <span>P5: {Math.round(mcResults.p5).toLocaleString()} F</span>
                      <span>P95: {Math.round(mcResults.p95).toLocaleString()} F</span>
                    </div>

                    <div className="w-full h-32">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart
                          data={mcResults.trajectorySamples[0].map((_, stepIdx) => ({
                            name: stepIdx,
                            path0: mcResults.trajectorySamples[0]?.[stepIdx] || 0,
                            path1: mcResults.trajectorySamples[1]?.[stepIdx] || 0,
                            path2: mcResults.trajectorySamples[2]?.[stepIdx] || 0,
                            path3: mcResults.trajectorySamples[3]?.[stepIdx] || 0,
                          }))}
                        >
                          <CartesianGrid strokeDasharray="3 3" opacity={0.05} />
                          <Area
                            type="monotone"
                            dataKey="path0"
                            stroke="#a78bfa"
                            fill="#a78bfa"
                            fillOpacity={0.08}
                            dot={false}
                          />
                          <Area
                            type="monotone"
                            dataKey="path1"
                            stroke="#34d399"
                            fill="#34d399"
                            fillOpacity={0.08}
                            dot={false}
                          />
                          <Area
                            type="monotone"
                            dataKey="path2"
                            stroke="#60a5fa"
                            fill="#60a5fa"
                            fillOpacity={0.08}
                            dot={false}
                          />
                          <Area
                            type="monotone"
                            dataKey="path3"
                            stroke="#fbbf24"
                            fill="#fbbf24"
                            fillOpacity={0.08}
                            dot={false}
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }
);

import React, { useState, useMemo, useCallback } from "react";
import { useNexusStore, useUnifiedEngineConfig } from "../../store/useNexusStore";
import {
  runAlternativeRealitiesSimulation,
  BacktestReport,
} from "../../services/backtest/engine";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Legend,
} from "recharts";
import { TrendingUp, Scale, Zap, Trophy, RefreshCw } from "lucide-react";
import { audioEngine } from "../../utils/audioEngine";
import { OosBenchmarkContractStrip } from "./backtest/OosBenchmarkContractStrip";
import {
  buildUnifiedForensicFromSimulationScenario,
  createSimulationScenarioRecord,
  saveSimulationScenario,
  setPendingReplayScenario,
  setPendingWhatIfScenario,
  UnifiedSimulationScenarioRecord,
} from "../../services/backtest/oosBenchmarkContract";
import { exportUnifiedScenarioToJSON } from "../../services/forensic/forensicProofStandard";
import { generateUnifiedForensicScenarioPDF } from "../../services/exportService";
import { useToast } from "../ui/Toast";

const chartMargin = { top: 10, right: 0, left: 0, bottom: 0 };
const tooltipStyle = {
  borderRadius: "10px",
  border: "1px solid #1e293b",
  backgroundColor: "#0f172a",
  color: "#fff",
  fontSize: "11px",
};
const legendStyle = {
  fontSize: "10px",
  fontWeight: "bold" as const,
  paddingTop: "16px",
};

type RealityKey = "flat" | "martingale" | "kelly" | "confidence_smart";

export const ParallelSimulationTab: React.FC = React.memo(() => {
  const history = useNexusStore((state) => state.history);
  const drawName = useNexusStore((state) => state.drawName);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const engineConfig = useUnifiedEngineConfig();
  const {
    temporalDepth,
    isForensicOptimized,
    useSpatioTemporalHawkes,
    adversarialMode,
    forcedOutsiderCount,
  } = engineConfig;
  const { showToast } = useToast();

  const [reports, setReports] = useState<Record<RealityKey, BacktestReport> | null>(null);
  const [selectedStrategy, setSelectedStrategy] = useState<RealityKey>("confidence_smart");
  const [loading, setLoading] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const [depth, setDepth] = useState<number>(60);
  const [initialBankroll, setInitialBankroll] = useState<number>(50000);
  const [unitBet, setUnitBet] = useState<number>(200);
  const [payoutModel, setPayoutModel] = useState<string>("LEGACY");

  const handleRun = useCallback(async () => {
    if (history.length < 10) return;
    audioEngine.play("click");
    setLoading(true);
    setSavedNotice(false);
    try {
      const results = await runAlternativeRealitiesSimulation(
        drawName,
        history,
        globalWeights,
        depth,
        initialBankroll,
        unitBet,
        payoutModel,
        {
          temporalDepth,
          isForensicOptimized,
          useSpatioTemporalHawkes,
          adversarialMode,
          forcedOutsiderCount,
        }
      );
      audioEngine.play("success");
      setReports(results);
      const entries = Object.entries(results) as Array<[RealityKey, BacktestReport]>;
      entries.sort((a, b) => b[1].netProfit - a[1].netProfit);
      setSelectedStrategy(entries[0][0]);
    } catch (e) {
      console.error(e);
      audioEngine.play("error");
    } finally {
      setLoading(false);
    }
  }, [
    drawName,
    history,
    globalWeights,
    depth,
    initialBankroll,
    unitBet,
    payoutModel,
    temporalDepth,
    isForensicOptimized,
    useSpatioTemporalHawkes,
    adversarialMode,
    forcedOutsiderCount,
  ]);

  const bestStrategy = useMemo(() => {
    if (!reports) return null;
    const strategies = Object.entries(reports) as Array<[RealityKey, BacktestReport]>;
    return strategies.sort((a, b) => b[1].netProfit - a[1].netProfit)[0];
  }, [reports]);

  const activeReport = reports ? reports[selectedStrategy] || bestStrategy?.[1] || null : null;

  const chartData = useMemo(() => {
    return reports
      ? (reports.flat?.history || []).map((h: { date: string; balance: number }, i: number) => ({
          date: h.date,
          "Mise Plate": h.balance,
          Martingale: reports.martingale?.history[i]?.balance || 0,
          Kelly: reports.kelly?.history[i]?.balance || 0,
          "IA Prédictive": reports.confidence_smart?.history[i]?.balance || 0,
        }))
      : [];
  }, [reports]);

  const getStrategyLabel = (key: string) => {
    switch (key) {
      case "flat":
        return "Mise Plate (Prudent)";
      case "martingale":
        return "Martingale (Spéculatif)";
      case "kelly":
        return "Critère de Kelly (Scientifique)";
      case "confidence_smart":
        return "IA Prédictive (Adaptatif)";
      default:
        return key;
    }
  };

  const buildScenarioRecord = useCallback((): UnifiedSimulationScenarioRecord | null => {
    if (!activeReport?.oosContract) return null;
    return createSimulationScenarioRecord({
      sourceModule: "comparative_vortex",
      label: `Vortex · ${getStrategyLabel(selectedStrategy)} (${activeReport.totalDraws} tirages)`,
      drawName,
      weights: globalWeights,
      engineConfig,
      simulationParams: {
        depth: activeReport.totalDraws,
        strategy: activeReport.strategy,
        initialBankroll,
        unitBet,
        payoutModel,
      },
      oosMetrics: activeReport.oosContract,
      financialSummary: {
        netProfit: activeReport.netProfit,
        roi: activeReport.roi,
        maxDrawdown: activeReport.maxDrawdown,
        winRate: activeReport.winRate,
        sharpeRatio: activeReport.sharpeRatio,
        sortinoRatio: activeReport.sortinoRatio,
      },
    });
  }, [
    activeReport,
    selectedStrategy,
    drawName,
    globalWeights,
    engineConfig,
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
    showToast("Scénario Comparateur exporté en JSON.", "success");
  };

  const handleExportPDF = async () => {
    const rec = buildScenarioRecord();
    if (!rec) return;
    try {
      audioEngine.play("click");
      await generateUnifiedForensicScenarioPDF(
        buildUnifiedForensicFromSimulationScenario(rec, history)
      );
      showToast("Rapport Comparateur OOS exporté en PDF.", "success");
    } catch (err: any) {
      showToast("Erreur export PDF : " + err?.message, "error");
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-slate-950/95 p-6 rounded-2xl border border-slate-800 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800/80 pb-4">
          <div>
            <h3 className="text-xl md:text-2xl font-black text-white uppercase tracking-tight flex items-center gap-2.5">
              <TrendingUp size={20} className="text-indigo-400" />
              <span>Comparateur Stratégique 4 Réalités</span>
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              Évalue simultanément 4 politiques de mise sur le même historique causale de{" "}
              <strong className="text-emerald-400">{drawName}</strong> sous métriques OOS unifiées.
            </p>
          </div>
          <span className="text-[10px] font-mono font-bold uppercase text-cyan-300 border border-slate-800 bg-slate-900 px-3 py-1.5 rounded-lg shrink-0">
            ● 4 Univers Parallèles
          </span>
        </div>

        {/* Configuration Inputs */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 bg-slate-900/60 p-5 rounded-xl border border-slate-800">
          <div>
            <label
              htmlFor="parallel-depth"
              className="block text-[10px] font-mono font-bold uppercase text-indigo-400 tracking-wider mb-1.5"
            >
              Profondeur Historique
            </label>
            <select
              id="parallel-depth"
              value={depth}
              onChange={(e) => {
                audioEngine.play("click");
                setDepth(Number(e.target.value));
              }}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs font-mono text-slate-200 focus:outline-none focus:border-indigo-500"
            >
              <option value={30}>30 Tirages (Rapide)</option>
              <option value={60}>60 Tirages (Standard)</option>
              <option value={100}>100 Tirages (Profond)</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="parallel-bankroll"
              className="block text-[10px] font-mono font-bold uppercase text-indigo-400 tracking-wider mb-1.5"
            >
              Capital de Départ (F)
            </label>
            <input
              id="parallel-bankroll"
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
              htmlFor="parallel-unitbet"
              className="block text-[10px] font-mono font-bold uppercase text-indigo-400 tracking-wider mb-1.5"
            >
              Mise de Base (F)
            </label>
            <input
              id="parallel-unitbet"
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
              htmlFor="parallel-payout"
              className="block text-[10px] font-mono font-bold uppercase text-indigo-400 tracking-wider mb-1.5"
            >
              Barème de Gains
            </label>
            <select
              id="parallel-payout"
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

        <div className="flex justify-center">
          <button
            type="button"
            onClick={handleRun}
            disabled={loading}
            className="px-8 py-3.5 bg-slate-100 hover:bg-white text-slate-950 border border-slate-200 rounded-xl font-mono font-bold uppercase text-xs tracking-widest flex items-center justify-center gap-2.5 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {loading ? (
              <RefreshCw className="animate-spin text-indigo-600" size={16} />
            ) : (
              <Zap className="text-amber-600" size={16} />
            )}
            <span>{loading ? "Calcul des 4 trajectoires..." : "Lancer Comparatif 4 Réalités"}</span>
          </button>
        </div>
      </div>

      {reports && (
        <div className="space-y-6">
          {activeReport?.oosContract && (
            <OosBenchmarkContractStrip
              metrics={activeReport.oosContract}
              title={`Contrat OOS — ${getStrategyLabel(selectedStrategy)} (${drawName})`}
              subtitle="Cliquez sur l'une des 4 cartes de stratégie ci-dessous pour inspecter et exporter son scénario."
              sourceLabel="Comparateur Stratégique"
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

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 bg-slate-950 p-6 rounded-2xl border border-slate-800 space-y-4">
              <h4 className="text-xs font-mono font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2">
                <Scale size={14} className="text-indigo-400" /> Trajectoires Comparées de Capital
              </h4>
              <div className="h-[360px] w-full">
                {chartData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chartData} margin={chartMargin}>
                      <defs>
                        <linearGradient id="colorFlat" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#94a3b8" stopOpacity={0.15} />
                          <stop offset="95%" stopColor="#94a3b8" stopOpacity={0} />
                        </linearGradient>
                        <linearGradient id="colorMartingale" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#f43f5e" stopOpacity={0.15} />
                          <stop offset="95%" stopColor="#f43f5e" stopOpacity={0} />
                        </linearGradient>
                        <linearGradient id="colorKelly" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#fbbf24" stopOpacity={0.15} />
                          <stop offset="95%" stopColor="#fbbf24" stopOpacity={0} />
                        </linearGradient>
                        <linearGradient id="colorConfidenceSmart" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#6366f1" stopOpacity={0.2} />
                          <stop offset="95%" stopColor="#6366f1" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.1} />
                      <XAxis dataKey="date" hide />
                      <YAxis hide domain={["auto", "auto"]} />
                      <Tooltip contentStyle={tooltipStyle} />
                      <Legend iconType="circle" wrapperStyle={legendStyle} />
                      <Area
                        type="monotone"
                        dataKey="Mise Plate"
                        stroke="#94a3b8"
                        fill="url(#colorFlat)"
                        strokeWidth={2}
                      />
                      <Area
                        type="monotone"
                        dataKey="Martingale"
                        stroke="#f43f5e"
                        fill="url(#colorMartingale)"
                        strokeWidth={2}
                      />
                      <Area
                        type="monotone"
                        dataKey="Kelly"
                        stroke="#fbbf24"
                        fill="url(#colorKelly)"
                        strokeWidth={2}
                      />
                      <Area
                        type="monotone"
                        dataKey="IA Prédictive"
                        stroke="#6366f1"
                        fill="url(#colorConfidenceSmart)"
                        strokeWidth={3}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                ) : (
                  <span className="text-slate-500 text-xs">Données insuffisantes.</span>
                )}
              </div>
            </div>

            <div className="lg:col-span-5 space-y-3">
              {(Object.entries(reports) as Array<[RealityKey, BacktestReport]>).map(
                ([strat, rep]) => {
                  const isBest = bestStrategy && bestStrategy[0] === strat;
                  const isSelected = selectedStrategy === strat;
                  const oos = rep.oosContract;
                  return (
                    <button
                      type="button"
                      key={strat}
                      onClick={() => {
                        audioEngine.play("click");
                        setSelectedStrategy(strat);
                        setSavedNotice(false);
                      }}
                      className={`w-full text-left p-4 rounded-xl border transition-colors cursor-pointer font-mono tabular-nums space-y-2.5 ${
                        isSelected
                          ? "bg-indigo-950/70 border-indigo-400"
                          : "bg-slate-950 border-slate-800 hover:border-slate-700"
                      }`}
                    >
                      <div className="flex justify-between items-center gap-2">
                        <div>
                          <span className="text-[9px] uppercase tracking-wider text-slate-400 block">
                            {isBest ? "★ DOMINANTE FINANCIÈRE" : "POLITIQUE DE MISE"}
                          </span>
                          <span className="text-sm font-black text-white">
                            {getStrategyLabel(strat)}
                          </span>
                        </div>
                        <div className="text-right">
                          <span
                            className={`text-base font-black ${
                              rep.netProfit >= 0 ? "text-emerald-400" : "text-rose-400"
                            }`}
                          >
                            {rep.netProfit > 0 ? "+" : ""}
                            {rep.netProfit.toLocaleString()} F
                          </span>
                          {isBest && <Trophy size={13} className="inline ml-1.5 text-amber-400" />}
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-2 text-[10px] pt-2 border-t border-slate-800/80 text-slate-300">
                        <div>
                          <span className="text-slate-500 block">ROI / DD</span>
                          <strong>
                            {rep.roi.toFixed(1)}% / -{rep.maxDrawdown}%
                          </strong>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Hit Lift</span>
                          <strong
                            className={
                              (oos?.hitLift ?? 1) >= 1 ? "text-emerald-400" : "text-rose-400"
                            }
                          >
                            {oos ? `${oos.hitLift.toFixed(2)}x` : "n/d"}
                          </strong>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Brier Skill</span>
                          <strong
                            className={
                              (oos?.brierSkillPct ?? 0) >= 0
                                ? "text-emerald-400"
                                : "text-amber-400"
                            }
                          >
                            {oos
                              ? `${oos.brierSkillPct >= 0 ? "+" : ""}${oos.brierSkillPct.toFixed(2)}%`
                              : "n/d"}
                          </strong>
                        </div>
                      </div>
                    </button>
                  );
                }
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

ParallelSimulationTab.displayName = "ParallelSimulationTab";

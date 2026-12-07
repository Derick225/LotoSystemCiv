import React, { useState, useEffect } from "react";
import { useNexusStore } from "../../store/useNexusStore";
import {
  Activity,
  TrendingUp,
  Dna,
  Repeat,
  Sliders,
} from "lucide-react";
import { ParallelSimulationTab } from "./ParallelSimulationTab";
import { DeterministicReplayInspector } from "../DeterministicReplayInspector";
import { WhatIfSimulatorTab } from "./WhatIfSimulatorTab";
import { SingleBacktestTab } from "./backtest/SingleBacktestTab";
import { WalkForwardTab } from "./backtest/WalkForwardTab";
import { KellyCalculator } from "../KellyCalculator";
import { BankrollRiskMonitor } from "../BankrollRiskMonitor";
import { audioEngine } from "../../utils/audioEngine";
import { ShieldCheck, Scale } from "lucide-react";
import { PREDICTION_SOURCE_LABELS } from "../../services/prediction/engineConfig";
import { normalizeDrawName } from "../../constants";

export const SimulationTab: React.FC<{ drawName: string }> = React.memo(
  ({ drawName }) => {
    const history = useNexusStore((state) => state.history);
    const globalWeights = useNexusStore((state) => state.globalWeights);
    const nexusLoading = useNexusStore((state) => state.loading);
    const activeSubTab = useNexusStore((state) => state.activeSubTab);
    const lastPrediction = useNexusStore((state) => state.lastPrediction);
    const activePrediction =
      lastPrediction &&
      (!lastPrediction.drawName ||
        normalizeDrawName(lastPrediction.drawName) === normalizeDrawName(drawName))
        ? lastPrediction
        : null;
    const activeSourceLabel = activePrediction
      ? activePrediction.sourceLabel ||
        (activePrediction.sourceModule
          ? PREDICTION_SOURCE_LABELS[activePrediction.sourceModule]
          : PREDICTION_SOURCE_LABELS.oracle_base)
      : undefined;
    const [mode, setMode] = useState<
      "single" | "comparative" | "walkforward" | "replay" | "whatif" | "kelly"
    >("single");

    useEffect(() => {
      const handleSubNav = (e: CustomEvent<{ subTab: string }>) => {
        const sub = (e.detail?.subTab || "").toLowerCase();
        if (sub === "comparative" || sub === "compare") setMode("comparative");
        else if (sub === "walkforward" || sub === "walk_forward" || sub === "mc") setMode("walkforward");
        else if (sub === "replay" || sub === "deterministic") setMode("replay");
        else if (sub === "whatif" || sub === "what_if") setMode("whatif");
        else if (sub === "kelly" || sub === "bankroll" || sub === "budget") setMode("kelly");
        else if (sub === "single" || sub === "standard") setMode("single");
      };

      window.addEventListener("NAVIGATE_SUB_SIMULATION" as any, handleSubNav);
      return () => window.removeEventListener("NAVIGATE_SUB_SIMULATION" as any, handleSubNav);
    }, []);

    useEffect(() => {
      if (!activeSubTab) return;
      const sub = activeSubTab.toLowerCase();
      if (sub === "comparative" || sub === "compare") setMode("comparative");
      else if (sub === "walkforward" || sub === "walk_forward" || sub === "mc") setMode("walkforward");
      else if (sub === "replay" || sub === "deterministic") setMode("replay");
      else if (sub === "whatif" || sub === "what_if") setMode("whatif");
      else if (sub === "kelly" || sub === "bankroll" || sub === "budget") setMode("kelly");
      else if (sub === "single" || sub === "standard") setMode("single");
    }, [activeSubTab]);

    if (nexusLoading) {
      return (
        <div className="flex flex-col items-center justify-center min-h-[400px] gap-6 animate-pulse">
          <Activity className="text-indigo-500 animate-spin" size={48} />
          <p className="text-xs font-black uppercase tracking-[0.3em] text-slate-400">
            Synchronisation Temporelle...
          </p>
        </div>
      );
    }

    return (
      <div className="space-y-8 animate-fade-in pb-16 w-full">
        {/* Mode Switcher */}
        <div className="flex justify-center mb-4">
          <div className="flex bg-slate-900 p-1.5 rounded-2xl border border-slate-800 shadow-inner overflow-x-auto max-w-full">
            <button
              onClick={() => {
                audioEngine.play("click");
                setMode("single");
              }}
              className={`px-6 py-3 rounded-xl text-[10px] font-black uppercase transition-all flex items-center gap-2 shrink-0 ${
                mode === "single"
                  ? "bg-white text-slate-900 shadow-lg"
                  : "text-slate-500 hover:text-white"
              }`}
            >
              <Activity size={14} /> Backtest Standard
            </button>
            <button
              onClick={() => {
                audioEngine.play("click");
                setMode("comparative");
              }}
              className={`px-6 py-3 rounded-xl text-[10px] font-black uppercase transition-all flex items-center gap-2 shrink-0 ${
                mode === "comparative"
                  ? "bg-indigo-600 text-white shadow-lg"
                  : "text-slate-500 hover:text-white"
              }`}
            >
              <TrendingUp size={14} /> Comparateur Stratégique
            </button>
            <button
              onClick={() => {
                audioEngine.play("click");
                setMode("walkforward");
              }}
              className={`px-6 py-3 rounded-xl text-[10px] font-black uppercase transition-all flex items-center gap-2 shrink-0 ${
                mode === "walkforward"
                  ? "bg-indigo-600 text-white shadow-lg"
                  : "text-slate-500 hover:text-white"
              }`}
            >
              <Dna size={14} /> Walk-Forward & MC
            </button>
            <button
              onClick={() => {
                audioEngine.play("click");
                setMode("replay");
              }}
              className={`px-6 py-3 rounded-xl text-[10px] font-black uppercase transition-all flex items-center gap-2 shrink-0 ${
                mode === "replay"
                  ? "bg-indigo-600 text-white shadow-lg"
                  : "text-slate-500 hover:text-white"
              }`}
            >
              <Repeat size={14} /> Replay Déterministe
            </button>
            <button
              onClick={() => {
                audioEngine.play("click");
                setMode("whatif");
              }}
              className={`px-6 py-3 rounded-xl text-[10px] font-black uppercase transition-all flex items-center gap-2 shrink-0 ${
                mode === "whatif"
                  ? "bg-indigo-600 text-white shadow-lg"
                  : "text-slate-500 hover:text-white"
              }`}
            >
              <Sliders size={14} /> Simulateur What-If
            </button>
            <button
              onClick={() => {
                audioEngine.play("click");
                setMode("kelly");
              }}
              className={`px-6 py-3 rounded-xl text-[10px] font-black uppercase transition-all flex items-center gap-2 shrink-0 ${
                mode === "kelly"
                  ? "bg-emerald-600 text-white shadow-lg"
                  : "text-slate-500 hover:text-white"
              }`}
            >
              <Scale size={14} /> Bankroll & Kelly
            </button>
          </div>
        </div>

        {/* Tab Content Router */}
        <div className="relative space-y-6">
          {(mode === "replay" || mode === "whatif" || mode === "kelly") &&
            activePrediction && (
              <div className="px-4 py-2.5 rounded-xl bg-slate-900/90 border border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-300">
                <div className="flex items-center gap-2">
                  <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
                  <span className="text-slate-400">Prédiction active :</span>
                  <strong className="text-white">{activeSourceLabel}</strong>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-emerald-300 font-bold">
                    [{activePrediction.suggestedNumbers.join(" · ")}]
                  </span>
                  <span className="text-slate-400">
                    Conf. <strong className="text-white">{activePrediction.confidence}%</strong>
                  </span>
                </div>
              </div>
            )}

          {mode === "single" && (
            <div className="animate-slide-up">
              <SingleBacktestTab
                drawName={drawName}
                history={history}
                globalWeights={globalWeights}
              />
            </div>
          )}

          {mode === "comparative" && (
            <div className="animate-slide-up">
              <ParallelSimulationTab />
            </div>
          )}

          {mode === "walkforward" && (
            <div className="animate-slide-up">
              <WalkForwardTab
                drawName={drawName}
                history={history}
                globalWeights={globalWeights}
              />
            </div>
          )}

          {mode === "replay" && (
            <div className="animate-slide-up">
              <DeterministicReplayInspector drawName={drawName} />
            </div>
          )}

          {mode === "whatif" && (
            <div className="animate-slide-up">
              <WhatIfSimulatorTab drawName={drawName} />
            </div>
          )}

          {mode === "kelly" && (
            <div className="animate-slide-up space-y-8">
              <BankrollRiskMonitor currentDrawName={drawName} />
              <KellyCalculator
                confidence={activePrediction?.confidence ?? 50}
                drawName={drawName}
                recommendedNumbers={activePrediction?.suggestedNumbers}
                empiricalSkill={activePrediction?.empiricalSkill}
                sourceLabel={activeSourceLabel}
              />
            </div>
          )}
        </div>
      </div>
    );
  }
);

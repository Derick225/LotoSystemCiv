import React from "react";
import { Play, Sliders, Square, Target } from "lucide-react";
import { audioEngine } from "../../../utils/audioEngine";
import {
  CALIBRATION_PRESETS,
  OptimizerType,
  PresetStrategy,
  SOLVER_OPTIONS,
} from "./trainingConstants";

interface BenchmarkResult {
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
}

interface TrainingConfigPanelProps {
  preset: PresetStrategy;
  status: "idle" | "running" | "completed";
  generations: number;
  sampleSize: number;
  maxHistoryLength: number;
  optimizerType: OptimizerType;
  isBenchmarking: boolean;
  benchmarkResult: BenchmarkResult | null;
  lastMetrics?: {
    avgFitness?: number;
    diversity?: number;
  };
  onApplyPreset: (selected: Exclude<PresetStrategy, "CUSTOM">) => void;
  onGenerationsChange: (val: number) => void;
  onSampleSizeChange: (val: number) => void;
  onOptimizerChange: (opt: OptimizerType) => void;
  onStartTraining: () => void;
  onStopTraining: () => void;
  onRunBenchmark: () => void;
}

export const TrainingConfigPanel: React.FC<TrainingConfigPanelProps> = ({
  preset,
  status,
  generations,
  sampleSize,
  maxHistoryLength,
  optimizerType,
  isBenchmarking,
  benchmarkResult,
  lastMetrics,
  onApplyPreset,
  onGenerationsChange,
  onSampleSizeChange,
  onOptimizerChange,
  onStartTraining,
  onStopTraining,
  onRunBenchmark,
}) => {
  return (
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

        {/* Calibration Strategy Selector */}
        <div className="grid grid-cols-2 gap-2">
          {CALIBRATION_PRESETS.map((p) => {
            const Icon = p.icon;
            const isActive = preset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => onApplyPreset(p.id)}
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
                  <Icon
                    size={12}
                    className={`shrink-0 ${isActive ? "text-indigo-400" : "text-slate-500"}`}
                  />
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
          <div className="space-y-2">
            <div className="flex justify-between items-end">
              <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                Générations
              </span>
              <span className="text-sm font-black text-indigo-400 font-mono tabular-nums">
                {generations}
              </span>
            </div>
            <input
              type="range"
              min="10"
              max="300"
              step="10"
              value={generations}
              onChange={(e) => onGenerationsChange(Number(e.target.value))}
              disabled={status === "running"}
              className="w-full h-1.5 bg-slate-800 rounded-full appearance-none cursor-pointer accent-indigo-500"
            />
          </div>

          <div className="space-y-2">
            <div className="flex justify-between items-end">
              <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                Échantillon Rétrospectif
              </span>
              <span className="text-sm font-black text-emerald-400 font-mono tabular-nums">
                {sampleSize} tirages
              </span>
            </div>
            <input
              type="range"
              min="15"
              max={Math.max(15, maxHistoryLength)}
              step="1"
              value={sampleSize}
              onChange={(e) => onSampleSizeChange(Number(e.target.value))}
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
                    onOptimizerChange(opt.id);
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
              onClick={onStartTraining}
              className="w-full flex items-center justify-center gap-3 py-4 bg-indigo-600 hover:bg-indigo-500 text-white rounded-2xl text-xs font-black uppercase tracking-widest shadow-xl shadow-indigo-600/20 transition-all active:scale-95 cursor-pointer"
            >
              <Play size={16} className="fill-current" /> Lancer l'Évolution
            </button>
          ) : (
            <button
              onClick={onStopTraining}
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
            onClick={onRunBenchmark}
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

      {/* Quick Metrics Badge */}
      {lastMetrics && (
        <div className="grid grid-cols-2 gap-3">
          <div className="p-4 bg-slate-900/60 border border-slate-800 rounded-2xl">
            <span className="text-[9px] font-black uppercase text-slate-400 block">
              Fitness Moyenne (Population)
            </span>
            <span
              className="text-lg font-black font-mono text-indigo-400"
              title="Score multi-objectif brut de la population à la dernière génération (échelle de fitness, pas un pourcentage)"
            >
              {lastMetrics.avgFitness != null ? lastMetrics.avgFitness.toFixed(3) : "n/d"}
            </span>
          </div>
          <div className="p-4 bg-slate-900/60 border border-slate-800 rounded-2xl">
            <span className="text-[9px] font-black uppercase text-slate-400 block">
              Diversité Génétique
            </span>
            <span
              className="text-lg font-black font-mono text-cyan-400"
              title="Indice de diversité de la population (1 − Σw²) à la dernière génération"
            >
              {lastMetrics.diversity != null
                ? `${(lastMetrics.diversity * 100).toFixed(1)}%`
                : "n/d"}
            </span>
          </div>
        </div>
      )}
    </div>
  );
};

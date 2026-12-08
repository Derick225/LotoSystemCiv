import React from "react";
import {
  Activity,
  Cpu,
  History,
  Play,
  RotateCcw,
  Sliders,
  Square,
  Target,
  Zap,
} from "lucide-react";
import { audioEngine } from "../../../utils/audioEngine";
import type { ComparativeBenchmarkResult } from "../../../services/trainingService";
import type { ModelDnaRecord } from "../../../services/prediction/modelDnaKnowledgeBase";
import {
  BENCHMARK_WINDOW_OPTIONS,
  CALIBRATION_PRESETS,
  OptimizerType,
  PresetStrategy,
  SOLVER_OPTIONS,
} from "./trainingConstants";

interface TrainingConfigPanelProps {
  preset: PresetStrategy;
  status: "idle" | "running" | "completed";
  generations: number;
  sampleSize: number;
  maxHistoryLength: number;
  optimizerType: OptimizerType;
  bypassCache: boolean;
  hasPendingGenomeChanges: boolean;
  isOnlineLearning: boolean;
  isForensicStepping: boolean;
  isBenchmarking: boolean;
  benchmarkWindow: number;
  benchmarkResult: ComparativeBenchmarkResult | null;
  dnaLineage: ModelDnaRecord[];
  rollingBackId: string | null;
  lastMetrics?: {
    avgFitness?: number;
    diversity?: number;
  };
  onApplyPreset: (selected: Exclude<PresetStrategy, "CUSTOM">) => void;
  onGenerationsChange: (val: number) => void;
  onSampleSizeChange: (val: number) => void;
  onOptimizerChange: (opt: OptimizerType) => void;
  onBypassCacheChange: (bypass: boolean) => void;
  onStartTraining: () => void;
  onStopTraining: () => void;
  onRunOnlineLearning: () => void;
  onRunForensicStep: () => void;
  onBenchmarkWindowChange: (size: number) => void;
  onRunBenchmark: () => void;
  onRollbackDna: (recordId: string) => void;
}

const ORIGIN_SHORT_LABELS: Record<string, string> = {
  INITIAL: "Initial",
  SGD_CYBERNETIC: "Online SGD",
  FORENSIC_AUTOPSY: "Autopsie",
  GENETIC_EVOLUTION: "Évolution",
  HYPERPARAM_TUNER: "Tuner",
  MANUAL_CALIBRATION: "Manuel",
  EXPERT_BIASES: "Biais",
};

export const TrainingConfigPanel: React.FC<TrainingConfigPanelProps> = ({
  preset,
  status,
  generations,
  sampleSize,
  maxHistoryLength,
  optimizerType,
  bypassCache,
  hasPendingGenomeChanges,
  isOnlineLearning,
  isForensicStepping,
  isBenchmarking,
  benchmarkWindow,
  benchmarkResult,
  dnaLineage,
  rollingBackId,
  lastMetrics,
  onApplyPreset,
  onGenerationsChange,
  onSampleSizeChange,
  onOptimizerChange,
  onBypassCacheChange,
  onStartTraining,
  onStopTraining,
  onRunOnlineLearning,
  onRunForensicStep,
  onBenchmarkWindowChange,
  onRunBenchmark,
  onRollbackDna,
}) => {
  const isBusy = status === "running";
  const canRunIncremental = !isBusy && !isOnlineLearning && !isForensicStepping && maxHistoryLength >= 2;

  return (
    <div className="lg:col-span-4 space-y-4">
      {/* 1. Optimization Control Rail */}
      <div className="bg-slate-950/80 p-5 rounded-xl border border-slate-800 space-y-5">
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-800/80">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200 flex items-center gap-2">
            <Sliders size={14} className="text-cyan-400" /> Configuration Solveur
          </h3>
          <span className="text-[11px] font-mono text-emerald-400 whitespace-nowrap">
            {preset === "CUSTOM" ? "● Personnalisé" : "● Déterministe"}
          </span>
        </div>

        {/* Presets */}
        <div className="grid grid-cols-2 gap-2">
          {CALIBRATION_PRESETS.map((p) => {
            const Icon = p.icon;
            const isActive = preset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => onApplyPreset(p.id)}
                disabled={isBusy}
                className={`p-2.5 rounded-lg border text-left flex flex-col justify-between gap-1 transition-colors cursor-pointer disabled:opacity-50 ${
                  isActive
                    ? "bg-cyan-500/10 border-cyan-500/60 text-white"
                    : "bg-slate-900/50 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                }`}
              >
                <div className="flex justify-between items-center gap-1">
                  <span className="text-[11px] font-semibold truncate">{p.label}</span>
                  <Icon
                    size={12}
                    className={`shrink-0 ${isActive ? "text-cyan-400" : "text-slate-500"}`}
                  />
                </div>
                <span className="text-[10px] font-mono tabular-nums text-slate-400">
                  {p.scopeLabel}
                </span>
              </button>
            );
          })}
        </div>

        {/* Sliders */}
        <div className="space-y-4 pt-3 border-t border-slate-800/70">
          <div className="space-y-1.5">
            <div className="flex justify-between items-baseline">
              <span className="text-[11px] font-medium text-slate-300">Générations</span>
              <span className="text-xs font-semibold text-cyan-300 font-mono tabular-nums">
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
              disabled={isBusy}
              className="w-full h-1.5 bg-slate-800 rounded-full appearance-none cursor-pointer accent-cyan-400"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between items-baseline">
              <span className="text-[11px] font-medium text-slate-300">
                Échantillon Rétrospectif
              </span>
              <span className="text-xs font-semibold text-emerald-400 font-mono tabular-nums">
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
              disabled={isBusy}
              className="w-full h-1.5 bg-slate-800 rounded-full appearance-none cursor-pointer accent-emerald-400"
            />
          </div>
        </div>

        {/* Solver Selector */}
        <div className="space-y-2 pt-3 border-t border-slate-800/70">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-slate-300">Solveur Mathématique</span>
            <span className="text-[10px] font-mono text-slate-500">Simplexe L1</span>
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
                disabled={isBusy}
                className={`${
                  idx < 3 ? "col-span-2" : "col-span-3"
                } py-1.5 px-2.5 text-[11px] font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50 ${
                  optimizerType === opt.id
                    ? "bg-indigo-600/20 border-indigo-400 text-white"
                    : "bg-slate-900/50 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <p className="text-[11px] text-slate-400 leading-snug">
            {SOLVER_OPTIONS.find((opt) => opt.id === optimizerType)?.detail}
          </p>
        </div>

        {/* Cache bypass toggle + Run/Abort */}
        <div className="space-y-3 pt-3 border-t border-slate-800/70">
          <label className="flex items-center justify-between gap-2 text-[11px] text-slate-400 cursor-pointer select-none">
            <span>Forcer recalcul intégral (ignorer cache)</span>
            <input
              type="checkbox"
              checked={bypassCache}
              disabled={isBusy}
              onChange={(e) => onBypassCacheChange(e.target.checked)}
              className="rounded border-slate-700 bg-slate-900 text-cyan-500 focus:ring-cyan-500/40"
            />
          </label>

          {!isBusy ? (
            <button
              type="button"
              onClick={onStartTraining}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-semibold tracking-wide transition-colors cursor-pointer whitespace-nowrap"
            >
              <Play size={14} className="fill-current" /> Lancer l'Évolution
            </button>
          ) : (
            <button
              type="button"
              onClick={onStopTraining}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-xs font-semibold tracking-wide transition-colors cursor-pointer whitespace-nowrap"
            >
              <Square size={14} className="fill-current" /> Interrompre immédiatement
            </button>
          )}
        </div>
      </div>

      {/* 2. Incremental Continuous Learning Steps */}
      <div className="bg-slate-950/80 p-5 rounded-xl border border-slate-800 space-y-3">
        <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-200 flex items-center gap-2">
            <Zap size={14} className="text-emerald-400" /> Apprentissage Incrémental
          </span>
          <span className="text-[10px] font-mono text-slate-500">Dernier tirage</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2">
          <button
            type="button"
            onClick={onRunOnlineLearning}
            disabled={!canRunIncremental}
            className="w-full px-3 py-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 text-xs font-medium transition-colors flex items-center justify-between gap-2 cursor-pointer disabled:opacity-40"
            title="Exécute une mise à jour SGD continue avec taux adaptatif (Lyapunov) et filtre de Kalman"
          >
            <span className="flex items-center gap-2 truncate">
              <Cpu size={13} className="shrink-0" />
              {isOnlineLearning ? "Apprentissage SGD..." : "Pas Online (SGD + Kalman)"}
            </span>
            <span className="text-[10px] font-mono text-emerald-400/80 whitespace-nowrap">
              Applique
            </span>
          </button>

          <button
            type="button"
            onClick={onRunForensicStep}
            disabled={!canRunIncremental}
            className="w-full px-3 py-2 rounded-lg border border-slate-700 bg-slate-900/70 hover:border-cyan-500/50 text-cyan-300 text-xs font-medium transition-colors flex items-center justify-between gap-2 cursor-pointer disabled:opacity-40"
            title="Analyse le dernier tirage via le worker forensic et charge le génome candidat pour audit avant sauvegarde"
          >
            <span className="flex items-center gap-2 truncate">
              <Activity size={13} className="shrink-0" />
              {isForensicStepping ? "Audit Forensique..." : "Pas Forensique (Candidat)"}
            </span>
            <span className="text-[10px] font-mono text-cyan-400/80 whitespace-nowrap">
              Prévisualise
            </span>
          </button>
        </div>
      </div>

      {/* 3. Comparative Before/After Benchmark */}
      <div className="bg-slate-950/80 p-5 rounded-xl border border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
            <Target size={14} className="text-emerald-400" /> Benchmark Comparatif
          </span>
          <div className="flex items-center gap-1.5">
            <select
              value={benchmarkWindow}
              onChange={(e) => onBenchmarkWindowChange(Number(e.target.value))}
              disabled={isBenchmarking}
              className="px-2 py-1 text-[11px] font-mono rounded-md bg-slate-900 border border-slate-700 text-slate-200"
              aria-label="Fenêtre du benchmark"
            >
              {BENCHMARK_WINDOW_OPTIONS.map((win) => (
                <option key={win} value={win}>
                  {win} tir.
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={onRunBenchmark}
              disabled={isBenchmarking || maxHistoryLength < 10}
              className="px-3 py-1 bg-slate-900 hover:bg-slate-800 text-emerald-400 text-[11px] font-semibold rounded-md transition-colors border border-emerald-500/40 cursor-pointer disabled:opacity-40 whitespace-nowrap"
            >
              {isBenchmarking ? "Calcul..." : hasPendingGenomeChanges ? "Comparer" : "Tester"}
            </button>
          </div>
        </div>

        {benchmarkResult ? (
          <div className="space-y-3 text-xs tabular-nums">
            <div className="grid grid-cols-3 gap-2 font-mono">
              <div className="p-2.5 rounded-lg bg-slate-900/60 border border-slate-800">
                <span className="text-[10px] text-slate-400 block">Score (0-100)</span>
                <span className="text-sm font-bold text-white">
                  {benchmarkResult.candidate.efficiencyScore.toFixed(1)}
                </span>
                {benchmarkResult.weightsChanged && (
                  <span
                    className={`block text-[10px] ${
                      benchmarkResult.scoreDelta >= 0 ? "text-emerald-400" : "text-rose-400"
                    }`}
                  >
                    {benchmarkResult.scoreDelta >= 0 ? "+" : ""}
                    {benchmarkResult.scoreDelta.toFixed(2)} vs base
                  </span>
                )}
              </div>

              <div className="p-2.5 rounded-lg bg-slate-900/60 border border-slate-800">
                <span className="text-[10px] text-slate-400 block">Hits / 5</span>
                <span className="text-sm font-bold text-cyan-300">
                  {benchmarkResult.candidate.averageHits.toFixed(2)}
                </span>
                {benchmarkResult.weightsChanged && (
                  <span
                    className={`block text-[10px] ${
                      benchmarkResult.hitsDelta >= 0 ? "text-emerald-400" : "text-rose-400"
                    }`}
                  >
                    {benchmarkResult.hitsDelta >= 0 ? "+" : ""}
                    {benchmarkResult.hitsDelta.toFixed(3)}
                  </span>
                )}
              </div>

              <div className="p-2.5 rounded-lg bg-slate-900/60 border border-slate-800">
                <span className="text-[10px] text-slate-400 block">Brier</span>
                <span className="text-sm font-bold text-slate-200">
                  {benchmarkResult.candidate.brierScore != null
                    ? benchmarkResult.candidate.brierScore.toFixed(3)
                    : "n/d"}
                </span>
                {benchmarkResult.weightsChanged && benchmarkResult.brierDelta != null && (
                  <span
                    className={`block text-[10px] ${
                      benchmarkResult.brierDelta <= 0 ? "text-emerald-400" : "text-amber-400"
                    }`}
                  >
                    {benchmarkResult.brierDelta > 0 ? "+" : ""}
                    {benchmarkResult.brierDelta.toFixed(4)}
                  </span>
                )}
              </div>
            </div>

            {/* Hit Distribution (0-5) */}
            <div className="pt-2 border-t border-slate-800/70">
              <div className="flex justify-between text-[10px] font-mono text-slate-400 mb-1.5">
                <span>Distribution Hits ({benchmarkResult.sampleSize} tirages)</span>
                <span>
                  MRR {benchmarkResult.candidate.mrr?.toFixed(3) ?? "n/d"} · Stab{" "}
                  {benchmarkResult.candidate.stabilityScore.toFixed(2)}
                </span>
              </div>
              <div className="grid grid-cols-6 gap-1 font-mono text-center text-[10px]">
                {(
                  [
                    ["0", benchmarkResult.candidate.hitDistribution.zero],
                    ["1", benchmarkResult.candidate.hitDistribution.one],
                    ["2", benchmarkResult.candidate.hitDistribution.two],
                    ["3", benchmarkResult.candidate.hitDistribution.three],
                    ["4", benchmarkResult.candidate.hitDistribution.four],
                    ["5", benchmarkResult.candidate.hitDistribution.five],
                  ] as const
                ).map(([label, count]) => (
                  <div
                    key={label}
                    className="py-1 rounded bg-slate-900/80 border border-slate-800 text-slate-300"
                  >
                    <span className="block text-[9px] text-slate-500">{label}h</span>
                    <span className="font-semibold text-white">{count}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <p className="text-[11px] text-slate-400 leading-relaxed">
            Évalue la configuration {hasPendingGenomeChanges ? "candidate face à la baseline" : "active"} sur les{" "}
            {Math.min(benchmarkWindow, Math.max(0, maxHistoryLength - 2))} derniers tirages réels.
          </p>
        )}
      </div>

      {/* 4. Population Snapshot & Quick DNA Rollback */}
      {lastMetrics && (
        <div className="grid grid-cols-2 gap-3 font-mono tabular-nums">
          <div className="p-3.5 bg-slate-950/80 border border-slate-800 rounded-xl">
            <span className="text-[10px] text-slate-400 block">Fitness Moyenne</span>
            <span className="text-base font-bold text-indigo-300">
              {lastMetrics.avgFitness != null ? lastMetrics.avgFitness.toFixed(3) : "n/d"}
            </span>
          </div>
          <div className="p-3.5 bg-slate-950/80 border border-slate-800 rounded-xl">
            <span className="text-[10px] text-slate-400 block">Diversité (1 − Σw²)</span>
            <span className="text-base font-bold text-cyan-300">
              {lastMetrics.diversity != null
                ? `${(lastMetrics.diversity * 100).toFixed(1)}%`
                : "n/d"}
            </span>
          </div>
        </div>
      )}

      {dnaLineage.length > 0 && (
        <div className="bg-slate-950/80 p-5 rounded-xl border border-slate-800 space-y-3">
          <div className="flex items-center justify-between pb-2 border-b border-slate-800/80">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
              <History size={14} className="text-indigo-400" /> Versions ADN ({dnaLineage.length})
            </span>
            <span className="text-[10px] font-mono text-slate-500">Rollback direct</span>
          </div>
          <div className="space-y-1.5 max-h-48 overflow-y-auto custom-scrollbar pr-1">
            {dnaLineage.slice(0, 6).map((rec, idx) => {
              const isRollingBack = rollingBackId === rec.id;
              return (
                <div
                  key={rec.id}
                  className="px-2.5 py-2 rounded-lg bg-slate-900/50 border border-slate-800/80 flex items-center justify-between gap-2 text-[11px]"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 font-mono">
                      <span className="text-slate-200 font-semibold truncate">
                        {ORIGIN_SHORT_LABELS[rec.origin] || rec.origin}
                      </span>
                      {idx === 0 && (
                        <span className="text-[10px] text-emerald-400 whitespace-nowrap">
                          ● Actuel
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] font-mono text-slate-500 block truncate">
                      {rec.dnaFingerprint.slice(0, 14)} ·{" "}
                      {typeof rec.performance?.score === "number"
                        ? `${rec.performance.score.toFixed(1)} pts`
                        : "non scoré"}
                    </span>
                  </div>
                  {idx > 0 && (
                    <button
                      type="button"
                      disabled={isBusy || isRollingBack}
                      onClick={() => onRollbackDna(rec.id)}
                      className="px-2 py-1 rounded border border-slate-700 hover:border-amber-500/50 text-slate-300 hover:text-amber-300 text-[10px] font-medium flex items-center gap-1 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                      title={`Restaurer la version ${rec.version}`}
                    >
                      <RotateCcw size={10} />
                      {isRollingBack ? "..." : "Restaurer"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

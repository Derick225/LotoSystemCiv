import React from "react";
import { Activity, Compass, Search, Sparkles, Zap } from "lucide-react";
import type {
  InverseWhatIfResult,
  MonteCarloStressResult,
} from "../../../services/simulation/whatIfEngine";

interface CounterfactualStressSectionProps {
  inverseTargetBall: number;
  inverseResult: InverseWhatIfResult | null;
  isCalculatingInverse: boolean;
  mcResults: MonteCarloStressResult[];
  isMonteCarloRunning: boolean;
  labels: Record<string, string>;
  onChangeTargetBall: (ball: number) => void;
  onRunInverse: () => void;
  onApplyInverseWeights: () => void;
  onRunMonteCarlo: () => void;
}

export const CounterfactualStressSection: React.FC<CounterfactualStressSectionProps> = ({
  inverseTargetBall,
  inverseResult,
  isCalculatingInverse,
  mcResults,
  isMonteCarloRunning,
  labels,
  onChangeTargetBall,
  onRunInverse,
  onApplyInverseWeights,
  onRunMonteCarlo,
}) => {
  return (
    <>
      <div className="bg-slate-950/95 border border-slate-800 rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div>
            <h3 className="font-mono font-bold text-white text-xs uppercase tracking-wider flex items-center gap-2">
              <Search size={15} className="text-indigo-400 shrink-0" />
              <span>Recherche Inversée Contrefactuelle (Inverse What-If)</span>
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Estime le vecteur de poids W* qui propulse un numéro cible dans le Top 5 par gradient
              sur les 25 canaux.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 font-mono">
            <label className="text-xs font-bold text-slate-300">Numéro Cible :</label>
            <input
              type="number"
              min="1"
              max="90"
              value={inverseTargetBall}
              onChange={(e) =>
                onChangeTargetBall(
                  Math.max(1, Math.min(90, parseInt(e.target.value, 10) || 1))
                )
              }
              className="w-16 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-center font-mono font-bold text-indigo-300 text-sm tabular-nums"
            />
          </div>

          <button
            type="button"
            onClick={onRunInverse}
            disabled={isCalculatingInverse}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white border border-indigo-400/40 rounded-lg text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Sparkles size={13} />
            <span>
              {isCalculatingInverse ? "Calcul Gradient..." : "Résoudre Poids Optimaux"}
            </span>
          </button>

          {inverseResult && (
            <button
              type="button"
              onClick={onApplyInverseWeights}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-400/40 rounded-lg text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Zap size={13} />
              <span>Appliquer W*</span>
            </button>
          )}
        </div>

        {inverseResult && (
          <div className="bg-slate-900/70 p-4 rounded-xl border border-indigo-500/30 space-y-2.5 font-mono text-xs tabular-nums">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <span className="text-slate-400">
                Cible N°{inverseResult.targetBall} :
              </span>
              <span className="text-emerald-400 font-bold">
                Rang atteint : #{inverseResult.achievableRank}
              </span>
            </div>
            <div className="space-y-1 text-[11px]">
              <span className="text-indigo-300 font-bold block mb-1">
                Ajustements majeurs requis :
              </span>
              {inverseResult.requiredAdjustments.map((adj) => (
                <div key={adj.key} className="flex justify-between text-slate-300">
                  <span>{labels[adj.key] || adj.key}</span>
                  <span className={adj.delta > 0 ? "text-emerald-400" : "text-rose-400"}>
                    {(adj.original * 100).toFixed(1)}% → {(adj.target * 100).toFixed(1)}% (
                    {adj.delta > 0 ? "+" : ""}
                    {(adj.delta * 100).toFixed(1)}%)
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="bg-slate-950/95 border border-slate-800 rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <div>
            <h3 className="font-mono font-bold text-white text-xs uppercase tracking-wider flex items-center gap-2">
              <Compass size={15} className="text-emerald-400 shrink-0" />
              <span>Stress-Test Monte Carlo Multi-Scénarios (WASM HPC)</span>
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Perturbations gaussiennes déterministes N(0, σ²) pour mesurer la stabilité p5–p95.
            </p>
          </div>
          <button
            type="button"
            onClick={onRunMonteCarlo}
            disabled={isMonteCarloRunning}
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-400/40 rounded-lg text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Activity size={13} />
            <span>
              {isMonteCarloRunning ? "Simulation..." : "Lancer Stress (120 Runs)"}
            </span>
          </button>
        </div>

        {mcResults.length > 0 && (
          <div className="space-y-2 font-mono text-xs tabular-nums">
            <div className="grid grid-cols-5 text-[10px] text-slate-500 uppercase font-bold border-b border-slate-800 pb-1.5">
              <span>Boule</span>
              <span>Score Moy.</span>
              <span>Écart-type σ</span>
              <span>Bande [p5–p95]</span>
              <span>Stabilité</span>
            </div>
            {mcResults.slice(0, 5).map((res) => (
              <div
                key={res.ball}
                className="grid grid-cols-5 text-slate-300 py-1.5 border-b border-slate-900 items-center"
              >
                <span className="font-bold text-indigo-400">N°{res.ball}</span>
                <span>{res.meanScore}</span>
                <span className="text-amber-400">±{res.stdDev}</span>
                <span className="text-slate-400">
                  [{res.p5}–{res.p95}]
                </span>
                <span className="text-emerald-400 font-bold">{res.stabilityIndex}%</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
};

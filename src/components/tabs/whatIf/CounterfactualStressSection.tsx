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
      <div className="bg-slate-900/90 border border-indigo-500/30 rounded-3xl p-6 shadow-xl space-y-4">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div>
            <h3 className="font-bold text-white text-sm flex items-center gap-2">
              <Search size={16} className="text-indigo-400" /> Recherche Inversée Contrefactuelle
              ("Inverse What-If")
            </h3>
            <p className="text-[11px] text-slate-400">
              Trouve le vecteur de poids optimal W* pour propulser un numéro cible dans le Top 5
              via Gradient Descent (L-BFGS)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <label className="text-xs font-bold text-slate-300">Numéro Cible :</label>
            <input
              type="number"
              min="1"
              max="90"
              value={inverseTargetBall}
              onChange={(e) =>
                onChangeTargetBall(
                  Math.max(1, Math.min(90, parseInt(e.target.value) || 1))
                )
              }
              className="w-16 bg-slate-950 border border-indigo-500/40 rounded-xl px-2.5 py-1.5 text-center font-mono font-bold text-indigo-300 text-sm"
            />
          </div>

          <button
            onClick={onRunInverse}
            disabled={isCalculatingInverse}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-2 transition-all cursor-pointer shadow-lg disabled:opacity-50"
          >
            <Sparkles size={14} />
            {isCalculatingInverse ? "Calcul L-BFGS..." : "Résoudre Combinaison Optimale"}
          </button>

          {inverseResult && (
            <button
              onClick={onApplyInverseWeights}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-2 transition-all cursor-pointer shadow-lg"
            >
              <Zap size={14} /> Appliquer les Poids Optimaux
            </button>
          )}
        </div>

        {inverseResult && (
          <div className="bg-slate-950 p-4 rounded-2xl border border-indigo-500/30 space-y-3 font-mono text-xs">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2">
              <span className="text-slate-400">
                Résultat Optimisation (N°{inverseResult.targetBall}) :
              </span>
              <span className="text-emerald-400 font-bold">
                Rang Atteint : #{inverseResult.achievableRank}
              </span>
            </div>
            <div className="space-y-1 text-[11px]">
              <span className="text-indigo-300 font-bold block mb-1">
                Ajustements Requis Majeurs :
              </span>
              {inverseResult.requiredAdjustments.map((adj) => (
                <div key={adj.key} className="flex justify-between text-slate-300">
                  <span>{labels[adj.key] || adj.key}</span>
                  <span className={adj.delta > 0 ? "text-emerald-400" : "text-rose-400"}>
                    {(adj.original * 100).toFixed(1)}% ➔ {(adj.target * 100).toFixed(1)}% (
                    {adj.delta > 0 ? "+" : ""}
                    {(adj.delta * 100).toFixed(1)}%)
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="bg-slate-900/90 border border-slate-800 rounded-3xl p-6 shadow-xl space-y-4">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div>
            <h3 className="font-bold text-white text-sm flex items-center gap-2">
              <Compass size={16} className="text-emerald-400" /> Test de Stress Monte Carlo
              Multi-Scénarios (Bandes de Confiance)
            </h3>
            <p className="text-[11px] text-slate-400">
              Pannes stochastiques gaussiennes N(0, σ²) pour évaluer les bandes de tolérance p5-p95
            </p>
          </div>
          <button
            onClick={onRunMonteCarlo}
            disabled={isMonteCarloRunning}
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50"
          >
            <Activity size={14} />
            {isMonteCarloRunning ? "Simulation..." : "Lancer Monte Carlo (120 Runs)"}
          </button>
        </div>

        {mcResults.length > 0 && (
          <div className="space-y-2 font-mono text-xs">
            <div className="grid grid-cols-5 text-[10px] text-slate-500 uppercase font-bold border-b border-slate-800 pb-1">
              <span>Boule</span>
              <span>Score Moyen</span>
              <span>Écart-type σ</span>
              <span>Bande [p5 - p95]</span>
              <span>Stabilité</span>
            </div>
            {mcResults.slice(0, 5).map((res) => (
              <div
                key={res.ball}
                className="grid grid-cols-5 text-slate-300 py-1 border-b border-slate-900 items-center"
              >
                <span className="font-bold text-indigo-400">N°{res.ball}</span>
                <span>{res.meanScore}</span>
                <span className="text-amber-400">±{res.stdDev}</span>
                <span className="text-slate-400">
                  [{res.p5} - {res.p95}]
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

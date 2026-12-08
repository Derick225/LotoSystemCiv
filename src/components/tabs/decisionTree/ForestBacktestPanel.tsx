import React from "react";
import {
  Activity,
  GitCompare,
  Play,
  RotateCw,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
} from "lucide-react";
import type {
  CrossModeForestSnapshot,
  DecisionForestMode,
  DecisionForestWalkForwardResult,
} from "../../../services/decisionTreeService";
import { FOREST_MODES } from "./decisionTreeConstants";
import { NumberBall } from "../../NumberBall";

interface ForestBacktestPanelProps {
  activeMode: DecisionForestMode;
  onSelectMode: (mode: DecisionForestMode) => void;
  onApplyTicket: (numbers: number[], modeLabel: string) => void;
  crossModeData: CrossModeForestSnapshot[] | null;
  crossModeElapsedMs: number | null;
  isComparingModes: boolean;
  onRunCrossModeComparison: () => void;
  walkForwardResult: DecisionForestWalkForwardResult | null;
  isRunningWalkForward: boolean;
  wfSteps: number;
  maxWfSteps: number;
  onChangeWfSteps: (steps: number) => void;
  onRunWalkForward: () => void;
}

export const ForestBacktestPanel: React.FC<ForestBacktestPanelProps> = ({
  activeMode,
  onSelectMode,
  onApplyTicket,
  crossModeData,
  crossModeElapsedMs,
  isComparingModes,
  onRunCrossModeComparison,
  walkForwardResult,
  isRunningWalkForward,
  wfSteps,
  maxWfSteps,
  onChangeWfSteps,
  onRunWalkForward,
}) => {
  const verdictMeta =
    walkForwardResult?.verdict === "OUTPERFORMS_H0"
      ? {
          label: "SURPASSE H0",
          cls: "text-emerald-300 bg-emerald-500/15 border-emerald-500/35",
          icon: <CheckCircle2 size={13} className="text-emerald-400" />,
        }
      : walkForwardResult?.verdict === "UNDERPERFORMS_H0"
        ? {
            label: "SOUS H0",
            cls: "text-rose-300 bg-rose-500/15 border-rose-500/35",
            icon: <AlertTriangle size={13} className="text-rose-400" />,
          }
        : {
            label: "PARITÉ H0",
            cls: "text-amber-300 bg-amber-500/15 border-amber-500/35",
            icon: <ShieldCheck size={13} className="text-amber-400" />,
          };

  return (
    <div className="space-y-6">
      {/* Matrice Comparative 4 Modes */}
      <div className="bg-slate-900/75 rounded-2xl border border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-xs font-bold uppercase tracking-widest text-slate-200 flex items-center gap-2">
              <GitCompare size={14} className="text-sky-400" />
              Matrice Comparative Multi-Modes (Top-5 par Stratégie)
            </h4>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Compare les 4 projections continues issues du même ensemble d'arbres entraînés.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {crossModeElapsedMs !== null && (
              <span className="text-[10px] font-mono tabular-nums text-slate-400 bg-slate-950 border border-slate-800 px-2 py-1 rounded">
                {crossModeElapsedMs} ms
              </span>
            )}
            <button
              onClick={onRunCrossModeComparison}
              disabled={isComparingModes}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              {isComparingModes ? (
                <RotateCw size={13} className="animate-spin" />
              ) : (
                <GitCompare size={13} className="text-sky-400" />
              )}
              Scanner les 4 Modes
            </button>
          </div>
        </div>

        {crossModeData && crossModeData.length > 0 ? (
          <div className="grid md:grid-cols-2 gap-3">
            {crossModeData.map((snap) => {
              const meta = FOREST_MODES[snap.mode];
              const isActive = snap.mode === activeMode;
              return (
                <div
                  key={snap.mode}
                  className={`p-4 rounded-xl border transition-colors ${
                    isActive
                      ? `bg-slate-950 ${meta.accentBorder}`
                      : "bg-slate-950/70 border-slate-800 hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <div>
                      <div className={`text-xs font-bold ${meta.accentText}`}>
                        {meta.label}
                      </div>
                      <div className="text-[10px] font-mono text-slate-500">
                        Affinité moy. {snap.meanAffinity}% · Pièges: {snap.consensusTrapInTop5}/5
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {!isActive && (
                        <button
                          onClick={() => onSelectMode(snap.mode)}
                          className="px-2 py-1 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-[10px] font-semibold text-slate-300"
                        >
                          Basculer
                        </button>
                      )}
                      <button
                        onClick={() => onApplyTicket(snap.top5, meta.shortLabel)}
                        className="px-2 py-1 rounded border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-[10px] font-semibold text-emerald-300"
                      >
                        Charger Top-5
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {snap.top5.map((num) => (
                      <NumberBall key={num} number={num} size="sm" selected={isActive} />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="p-4 rounded-xl border border-dashed border-slate-800 bg-slate-950/50 text-xs text-slate-400">
            Lancez le scan multi-modes pour comparer instantanément les tickets Top-5 des modes Consensus, Médian, Élagage Quantique et Ombre D_M(x).
          </div>
        )}
      </div>

      {/* Audit Walk-Forward OOS */}
      <div className="bg-slate-900/75 rounded-2xl border border-slate-800 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-xs font-bold uppercase tracking-widest text-slate-200 flex items-center gap-2">
              <Activity size={14} className="text-emerald-400" />
              Validation Walk-Forward Hors-Échantillon (Anti-Fuite Strict)
            </h4>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Chaque pas t est entraîné exclusivement sur [t+1..N-1] et comparé au tirage réel t face au hasard uniforme H0 (25.40% ≥1 hit).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={wfSteps}
              onChange={(e) => onChangeWfSteps(Number(e.target.value))}
              disabled={isRunningWalkForward || maxWfSteps < 1}
              aria-label="Nombre de tirages Walk-Forward"
              className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-200"
            >
              {[5, 8, 12, 16]
                .filter((v) => v <= Math.max(5, maxWfSteps))
                .map((v) => (
                  <option key={v} value={v}>
                    {v} pas OOS
                  </option>
                ))}
            </select>
            <button
              onClick={onRunWalkForward}
              disabled={isRunningWalkForward || maxWfSteps < 1}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              {isRunningWalkForward ? (
                <RotateCw size={13} className="animate-spin" />
              ) : (
                <Play size={13} />
              )}
              Exécuter Audit OOS
            </button>
          </div>
        </div>

        {walkForwardResult ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">
                  Verdict Statistique
                </div>
                <div className={`mt-1.5 inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-xs font-mono font-bold ${verdictMeta.cls}`}>
                  {verdictMeta.icon}
                  {verdictMeta.label}
                </div>
                <div className="text-[10px] font-mono text-slate-500 mt-1 tabular-nums">
                  Z={walkForwardResult.zScore} · p={walkForwardResult.pValue}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">
                  Hits / Tirage (Top-5)
                </div>
                <div className="text-lg font-mono font-bold text-white tabular-nums mt-0.5">
                  {walkForwardResult.meanHitsPerDraw.toFixed(3)}
                </div>
                <div className="text-[10px] font-mono text-slate-400 tabular-nums">
                  H0: {walkForwardResult.baselineHitsPerDraw.toFixed(3)} · Lift ×{walkForwardResult.liftVsRandom.toFixed(2)}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">
                  Taux ≥ 1 Hit
                </div>
                <div className="text-lg font-mono font-bold text-emerald-400 tabular-nums mt-0.5">
                  {(walkForwardResult.atLeastOneHitRate * 100).toFixed(1)}%
                </div>
                <div className="text-[10px] font-mono text-slate-400 tabular-nums">
                  H0 uniforme: {(walkForwardResult.baselineAtLeastOneHitRate * 100).toFixed(1)}%
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">
                  Score de Brier (90)
                </div>
                <div className="text-lg font-mono font-bold text-sky-400 tabular-nums mt-0.5">
                  {walkForwardResult.meanBrierScore.toFixed(5)}
                </div>
                <div className="text-[10px] font-mono text-slate-400 tabular-nums">
                  H0: {walkForwardResult.baselineBrierScore.toFixed(5)} (↓ mieux)
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">
                  Rang Moyen Gagnants
                </div>
                <div className="text-lg font-mono font-bold text-violet-300 tabular-nums mt-0.5">
                  #{walkForwardResult.meanWinnerRank.toFixed(1)}
                </div>
                <div className="text-[10px] font-mono text-slate-400 tabular-nums">
                  H0: #45.5 · {walkForwardResult.evaluatedDraws} tirages ({walkForwardResult.elapsedMs}ms)
                </div>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950">
              <table className="w-full text-left font-mono text-xs tabular-nums">
                <thead className="bg-slate-900/90 text-[10px] uppercase text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="px-3 py-2">Date (t)</th>
                    <th className="px-3 py-2">Train</th>
                    <th className="px-3 py-2">Top-5 Forêt</th>
                    <th className="px-3 py-2">Gagnants Réels</th>
                    <th className="px-3 py-2 text-right">Hits</th>
                    <th className="px-3 py-2 text-right">Brier</th>
                    <th className="px-3 py-2 text-right">Rang Moy.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {walkForwardResult.steps.map((st) => {
                    const winnerSet = new Set(st.actualWinners);
                    return (
                      <tr key={st.stepIndex} className="hover:bg-slate-900/40">
                        <td className="px-3 py-2 text-slate-300">{st.drawDate}</td>
                        <td className="px-3 py-2 text-slate-500">{st.trainingDepth}</td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap gap-1">
                            {st.predictedTop5.map((n) => (
                              <span
                                key={n}
                                className={`px-1.5 py-0.5 rounded border text-[11px] font-bold ${
                                  winnerSet.has(n)
                                    ? "bg-emerald-500/20 border-emerald-500/50 text-emerald-300"
                                    : "bg-slate-900 border-slate-800 text-slate-300"
                                }`}
                              >
                                {n}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-slate-400">
                          {st.actualWinners.join(" · ")}
                        </td>
                        <td className="px-3 py-2 text-right font-bold">
                          <span
                            className={
                              st.exactHits > 0 ? "text-emerald-400" : "text-slate-500"
                            }
                          >
                            {st.exactHits}/5
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right text-slate-300">
                          {st.brierScore.toFixed(4)}
                        </td>
                        <td className="px-3 py-2 text-right text-slate-300">
                          #{st.meanWinnerRank.toFixed(1)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="p-4 rounded-xl border border-dashed border-slate-800 bg-slate-950/50 text-xs text-slate-400">
            Exécutez l'audit Walk-Forward OOS pour mesurer les hits réels, le Brier score et le lift hors-échantillon du mode actif avec la matrice de signaux sélectionnée.
          </div>
        )}
      </div>
    </div>
  );
};

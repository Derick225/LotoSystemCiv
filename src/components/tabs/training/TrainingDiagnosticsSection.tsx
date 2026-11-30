import React from "react";
import type { TrainingReport } from "../../../types";

export interface DifferentialGeneItem {
  key: string;
  label: string;
  original: number;
  current: number;
  delta: number;
  deltaPercent: number;
  absDelta: number;
  hasProof: boolean;
  proofScore: number;
  ebCredPct: number;
  qValue: number;
  aucMean: number;
}

export interface OosFoldItem {
  index: number;
  drawCount: number;
  meanHits: number;
  hitRatePct: number;
}

interface TrainingDiagnosticsSectionProps {
  differentialGenome: DifferentialGeneItem[];
  logs: string[];
  terminalEndRef: React.RefObject<HTMLDivElement | null>;
  finalReport: TrainingReport | null;
  oosFolds: OosFoldItem[];
  randomBaselineHitRatePct: number;
}

export const TrainingDiagnosticsSection: React.FC<TrainingDiagnosticsSectionProps> = ({
  differentialGenome,
  logs,
  terminalEndRef,
  finalReport,
  oosFolds,
  randomBaselineHitRatePct,
}) => {
  return (
    <>
      {/* Differential Genome Breakdown & Terminal */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-slate-900/60 p-6 rounded-3xl border border-slate-800 space-y-4">
          <div className="flex justify-between items-center">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-300">
              Génome Différentiel (ΔW)
            </h4>
            <span className="text-[9px] font-mono text-slate-400 uppercase">
              Live vs Initial
            </span>
          </div>

          <div className="space-y-2.5 max-h-72 overflow-y-auto custom-scrollbar pr-1">
            {differentialGenome.slice(0, 10).map((gene) => {
              const isPositive = gene.delta > 0;
              const isNeutral = gene.delta === 0;
              return (
                <div
                  key={gene.key}
                  className="p-2.5 rounded-2xl bg-slate-950/60 border border-slate-800/80 hover:border-indigo-500/40 transition-all flex items-center justify-between"
                >
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold text-slate-300 block truncate max-w-[130px]">
                        {gene.label}
                      </span>
                      <span
                        className={`text-[8px] font-mono px-1.5 py-0.5 rounded border ${
                          gene.ebCredPct >= 50
                            ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20"
                            : gene.ebCredPct > 0
                            ? "bg-cyan-500/10 text-cyan-300 border-cyan-500/20"
                            : "bg-slate-800 text-slate-400 border-slate-700"
                        }`}
                        title={`Crédibilité Empirical-Bayes : ${gene.ebCredPct.toFixed(1)}% | q-value Westfall-Young : ${gene.qValue.toFixed(4)} | Score Z : ${gene.proofScore >= 0 ? `+${gene.proofScore}` : gene.proofScore} | AUC : ${(gene.aucMean * 100).toFixed(1)}%`}
                      >
                        EB {gene.ebCredPct.toFixed(1)}% · q={gene.qValue.toFixed(3)}
                      </span>
                    </div>
                    <span className="text-[10px] font-mono text-slate-500">
                      Initial : {gene.original}% ➔ Actuel :{" "}
                      <strong className="text-white">{gene.current}%</strong>
                    </span>
                  </div>

                  <div className="text-right">
                    <span
                      className={`text-xs font-mono font-black px-2 py-0.5 rounded-lg border ${
                        isPositive
                          ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/20"
                          : isNeutral
                          ? "text-slate-400 bg-slate-800/50 border-slate-700"
                          : "text-rose-400 bg-rose-500/10 border-rose-500/20"
                      }`}
                    >
                      {isPositive ? `+${gene.delta}%` : `${gene.delta}%`}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Cybernetic Terminal */}
        <div className="bg-slate-900/60 p-6 rounded-3xl border border-slate-800 flex flex-col justify-between space-y-3">
          <div className="flex justify-between items-center">
            <h4 className="text-xs font-black uppercase tracking-wider text-slate-300">
              Journal Cybernétique & Gradients
            </h4>
            <span className="text-[9px] font-mono text-emerald-400 flex items-center gap-1">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" /> TTY Live
            </span>
          </div>

          <div className="flex-1 bg-slate-950 rounded-2xl border border-slate-900 p-4 font-mono text-[10px] overflow-y-auto max-h-72 space-y-1.5 custom-scrollbar">
            {logs.length === 0 ? (
              <span className="text-slate-600">
                Console en attente de flux d'optimisation...
              </span>
            ) : (
              logs.map((log, idx) => (
                <div key={idx} className="text-emerald-400/90 leading-relaxed break-words">
                  {log}
                </div>
              ))
            )}
            <div ref={terminalEndRef} />
          </div>
        </div>
      </div>

      {/* OOS Generalization & Stability Matrix */}
      <div className="bg-slate-900/40 p-6 rounded-3xl border border-slate-800/80 space-y-4">
        <div className="flex justify-between items-center flex-wrap gap-2">
          <div>
            <h4 className="text-xs font-black uppercase tracking-wider text-white">
              Matrice Hors-Échantillon (OOS Walk-Forward)
            </h4>
            <p className="text-[10px] text-slate-400">
              Tranches temporelles contiguës du backtest — chaque prédiction n'utilise que les tirages antérieurs
            </p>
          </div>
          <span
            className="text-xs font-mono font-bold text-emerald-400"
            title="Indice de stabilité dérivé de la variance des performances par fenêtre glissante (1/(1+σ), borné à (0,1]) — ce n'est pas un pourcentage"
          >
            Stabilité :{" "}
            {finalReport ? `${finalReport.stabilityScore.toFixed(3)} (indice 0-1)` : "n/d"}
          </span>
        </div>

        {oosFolds.length > 0 ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              {oosFolds.map((fold) => (
                <div
                  key={fold.index}
                  className="bg-slate-950/80 rounded-2xl p-3.5 border border-slate-800 flex flex-col justify-between gap-2"
                >
                  <div className="flex justify-between items-center">
                    <span className="text-[9px] font-black text-slate-400 uppercase tracking-wider">
                      Fold {fold.index} (OOS)
                    </span>
                    <span className="text-[9px] font-mono text-slate-500">
                      {fold.drawCount} tirages
                    </span>
                  </div>
                  <span className="text-base font-black text-white font-mono">
                    {fold.hitRatePct.toFixed(1)}%
                  </span>
                  <span className="text-[9px] font-mono text-slate-500">
                    {fold.meanHits.toFixed(2)}/5 numéros captés en moyenne
                  </span>
                  <div className="relative w-full h-1 bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-indigo-500 rounded-full"
                      style={{ width: `${Math.min(100, fold.hitRatePct)}%` }}
                    />
                    <div
                      className="absolute top-0 h-full w-0.5 bg-emerald-400"
                      style={{ left: `${randomBaselineHitRatePct}%` }}
                      title={`Référence uniforme (hasard pur) : ${randomBaselineHitRatePct.toFixed(2)}%`}
                    />
                  </div>
                </div>
              ))}
            </div>
            <p className="text-[10px] text-slate-500 font-mono">
              Trait vert = référence uniforme (hasard pur) :{" "}
              {randomBaselineHitRatePct.toFixed(2)}% (5 numéros joués sur 90).
            </p>
          </>
        ) : (
          <div className="text-center py-6 text-slate-500 text-xs font-bold uppercase tracking-widest">
            n/d — aucun backtest mesuré pour l'instant. Lancez une évolution pour générer la matrice.
          </div>
        )}
      </div>
    </>
  );
};

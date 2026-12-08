import React, { useMemo, useState } from "react";
import { Search, SlidersHorizontal, Trash2 } from "lucide-react";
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
  isDisabledForDraw?: boolean;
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
  isTrainingRunning: boolean;
  terminalEndRef: React.RefObject<HTMLDivElement | null>;
  finalReport: TrainingReport | null;
  oosFolds: OosFoldItem[];
  randomBaselineHitRatePct: number;
  onOpenFineTuning: () => void;
  onClearLogs: () => void;
}

type GeneFilterMode = "ALL" | "CHANGED" | "PROVEN";

export const TrainingDiagnosticsSection: React.FC<TrainingDiagnosticsSectionProps> = ({
  differentialGenome,
  logs,
  isTrainingRunning,
  terminalEndRef,
  finalReport,
  oosFolds,
  randomBaselineHitRatePct,
  onOpenFineTuning,
  onClearLogs,
}) => {
  const [geneQuery, setGeneQuery] = useState("");
  const [geneFilter, setGeneFilter] = useState<GeneFilterMode>("ALL");

  const filteredGenes = useMemo(() => {
    const q = geneQuery.trim().toLowerCase();
    return differentialGenome.filter((gene) => {
      if (geneFilter === "CHANGED" && Math.abs(gene.delta) < 0.01) return false;
      if (geneFilter === "PROVEN" && !gene.hasProof && gene.ebCredPct < 20) return false;
      if (!q) return true;
      return (
        gene.label.toLowerCase().includes(q) || gene.key.toLowerCase().includes(q)
      );
    });
  }, [differentialGenome, geneFilter, geneQuery]);

  const changedCount = useMemo(
    () => differentialGenome.filter((g) => Math.abs(g.delta) >= 0.01).length,
    [differentialGenome]
  );

  return (
    <>
      {/* Differential Genome Breakdown & Terminal */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-slate-950/80 p-5 rounded-xl border border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-800/80">
            <div>
              <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
                Génome Différentiel ({differentialGenome.length} canaux)
              </h4>
              <span className="text-[11px] font-mono text-slate-400">
                {changedCount} modifié(s) vs baseline persistée
              </span>
            </div>
            <button
              type="button"
              onClick={onOpenFineTuning}
              className="px-2.5 py-1 rounded-md border border-slate-700 hover:border-emerald-500/50 text-emerald-300 text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap"
            >
              <SlidersHorizontal size={12} /> Ajuster
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[140px]">
              <Search
                size={12}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500"
              />
              <input
                type="text"
                value={geneQuery}
                onChange={(e) => setGeneQuery(e.target.value)}
                placeholder="Filtrer un gène..."
                className="w-full pl-7 pr-2.5 py-1.5 text-[11px] rounded-lg bg-slate-900 border border-slate-800 text-slate-200 placeholder-slate-500 focus:outline-none focus:border-cyan-500/60"
              />
            </div>
            <div className="flex items-center gap-1 text-[10px] font-mono">
              {(
                [
                  ["ALL", "Tous"],
                  ["CHANGED", "Δ≠0"],
                  ["PROVEN", "Preuve"],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setGeneFilter(mode)}
                  className={`px-2 py-1 rounded border cursor-pointer whitespace-nowrap ${
                    geneFilter === mode
                      ? "bg-cyan-500/15 border-cyan-500/50 text-cyan-200"
                      : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5 max-h-72 overflow-y-auto custom-scrollbar pr-1 tabular-nums">
            {filteredGenes.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500">
                Aucun canal ne correspond à ce filtre.
              </div>
            ) : (
              filteredGenes.map((gene) => {
                const isPositive = gene.delta > 0;
                const isNeutral = Math.abs(gene.delta) < 0.01;
                return (
                  <div
                    key={gene.key}
                    className="px-3 py-2 rounded-lg bg-slate-900/50 border border-slate-800/80 hover:border-slate-700 transition-colors flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-medium text-slate-200 truncate max-w-[160px]">
                          {gene.label}
                        </span>
                        {gene.isDisabledForDraw ? (
                          <span className="text-[10px] font-mono text-slate-500">
                            ● Désactivé (sans machine)
                          </span>
                        ) : (
                          <span
                            className={`text-[10px] font-mono ${
                              gene.ebCredPct >= 50
                                ? "text-emerald-400"
                                : gene.ebCredPct > 0
                                ? "text-cyan-300"
                                : "text-slate-500"
                            }`}
                            title={`Crédibilité Empirical-Bayes : ${gene.ebCredPct.toFixed(1)}% | q-value Westfall-Young : ${gene.qValue.toFixed(4)} | Score Z : ${gene.proofScore >= 0 ? `+${gene.proofScore}` : gene.proofScore} | AUC : ${(gene.aucMean * 100).toFixed(1)}%`}
                          >
                            EB {gene.ebCredPct.toFixed(0)}% · q={gene.qValue.toFixed(2)} · AUC{" "}
                            {(gene.aucMean * 100).toFixed(1)}%
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] font-mono text-slate-400 block">
                        Base {gene.original.toFixed(2)}% ➔ Live{" "}
                        <strong className="text-white">{gene.current.toFixed(2)}%</strong>
                      </span>
                    </div>

                    <span
                      className={`text-xs font-mono font-semibold shrink-0 ${
                        isPositive
                          ? "text-emerald-400"
                          : isNeutral
                          ? "text-slate-500"
                          : "text-rose-400"
                      }`}
                    >
                      {isPositive ? `+${gene.delta.toFixed(2)}%` : `${gene.delta.toFixed(2)}%`}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Cybernetic Terminal */}
        <div className="bg-slate-950/80 p-5 rounded-xl border border-slate-800 flex flex-col justify-between space-y-3">
          <div className="flex justify-between items-center pb-2.5 border-b border-slate-800/80">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Journal Cybernétique & Gradients
            </h4>
            <div className="flex items-center gap-2">
              <span
                className={`text-[11px] font-mono ${
                  isTrainingRunning ? "text-cyan-300" : "text-emerald-400"
                }`}
              >
                {isTrainingRunning ? "● Optimisation" : "● TTY Prêt"}
              </span>
              {logs.length > 0 && (
                <button
                  type="button"
                  onClick={onClearLogs}
                  className="p-1 text-slate-500 hover:text-slate-200 rounded transition-colors cursor-pointer"
                  title="Effacer la console"
                >
                  <Trash2 size={12} />
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 bg-slate-900/60 rounded-lg border border-slate-800/90 p-3.5 font-mono text-[11px] overflow-y-auto max-h-80 space-y-1 custom-scrollbar">
            {logs.length === 0 ? (
              <span className="text-slate-500">
                Console prête — lancez une évolution, un pas SGD/Forensique ou un benchmark.
              </span>
            ) : (
              logs.map((log, idx) => (
                <div key={idx} className="text-emerald-300/90 leading-relaxed break-words">
                  {log}
                </div>
              ))
            )}
            <div ref={terminalEndRef} />
          </div>
        </div>
      </div>

      {/* OOS Generalization & Stability Matrix */}
      <div className="bg-slate-950/80 p-5 rounded-xl border border-slate-800 space-y-4">
        <div className="flex justify-between items-center flex-wrap gap-2 pb-2.5 border-b border-slate-800/80">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
              Matrice Hors-Échantillon (OOS Walk-Forward)
            </h4>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Tranches temporelles contiguës — chaque prédiction n'utilise que les tirages antérieurs
            </p>
          </div>
          <span
            className="text-xs font-mono font-semibold text-emerald-400 tabular-nums"
            title="Indice de stabilité dérivé de la variance des performances par fenêtre glissante (1/(1+σ), borné à (0,1])"
          >
            Stabilité :{" "}
            {finalReport ? `${finalReport.stabilityScore.toFixed(3)} (0-1)` : "n/d"}
          </span>
        </div>

        {oosFolds.length > 0 ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 tabular-nums">
              {oosFolds.map((fold) => (
                <div
                  key={fold.index}
                  className="bg-slate-900/60 rounded-lg p-3 border border-slate-800 flex flex-col justify-between gap-1.5"
                >
                  <div className="flex justify-between items-center text-[10px] font-mono">
                    <span className="font-semibold text-slate-300">Fold {fold.index}</span>
                    <span className="text-slate-500">{fold.drawCount} tir.</span>
                  </div>
                  <span className="text-base font-bold text-white font-mono">
                    {fold.hitRatePct.toFixed(1)}%
                  </span>
                  <span className="text-[10px] font-mono text-slate-400">
                    {fold.meanHits.toFixed(2)} / 5 hits moy.
                  </span>
                  <div className="relative w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-indigo-400 rounded-full"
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
            <p className="text-[11px] text-slate-400 font-mono">
              Repère vert = référence uniforme ({randomBaselineHitRatePct.toFixed(2)}% pour 5 numéros / 90).
            </p>
          </>
        ) : (
          <div className="text-center py-5 text-slate-500 text-xs">
            Aucun fold OOS mesuré — lancez une évolution ou un benchmark pour générer la matrice.
          </div>
        )}
      </div>
    </>
  );
};

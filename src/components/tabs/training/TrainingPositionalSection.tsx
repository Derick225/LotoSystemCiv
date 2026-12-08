import React from "react";
import { Layers } from "lucide-react";
import type { AlgoKey } from "../../../shared/prediction.types";
import type { AlgoWeights, DrawResult } from "../../../types";
import { formatAlgoLabel } from "./trainingConstants";

interface TrainingPositionalSectionProps {
  positionalProfiles: Record<number, Record<AlgoKey, number>>;
  liveWeights: AlgoWeights;
  history: DrawResult[];
}

export const TrainingPositionalSection: React.FC<TrainingPositionalSectionProps> = ({
  positionalProfiles,
  liveWeights,
  history,
}) => {
  const sample = history.slice(0, Math.min(100, history.length));
  const positions = [0, 1, 2, 3, 4];

  if (history.length === 0 || Object.keys(positionalProfiles).length === 0) {
    return (
      <div className="bg-slate-950/80 p-5 rounded-xl border border-slate-800 text-center text-xs text-slate-500">
        Aucun profil positionnel disponible — chargez au moins un tirage réel.
      </div>
    );
  }

  return (
    <div className="bg-slate-950/80 p-5 rounded-xl border border-slate-800 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800/80">
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-200 flex items-center gap-2">
            <Layers size={14} className="text-cyan-400" />
            Profils Positionnels ADN (P1 – P5)
          </h4>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Modulation continue par position triée (variance, autocorrélation et entropie sur{" "}
            {sample.length} tirage(s))
          </p>
        </div>
        <span className="text-[11px] font-mono text-slate-400">
          Zéro paramètre arbitraire
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 tabular-nums">
        {positions.map((pos) => {
          const slotWeights = positionalProfiles[pos] || {};
          const slotVals = sample
            .map((d) => [...(d.gagnants || [])].sort((a, b) => a - b)[pos])
            .filter((v): v is number => typeof v === "number" && Number.isFinite(v));

          const meanVal =
            slotVals.length > 0
              ? slotVals.reduce((a, b) => a + b, 0) / slotVals.length
              : null;
          const stdDev =
            meanVal !== null && slotVals.length > 0
              ? Math.sqrt(
                  slotVals.reduce((sum, v) => sum + Math.pow(v - meanVal, 2), 0) /
                    slotVals.length
                )
              : null;

          const topGenes = (Object.entries(slotWeights) as Array<[AlgoKey, number]>)
            .filter(([, w]) => w > 0)
            .sort(([, a], [, b]) => b - a)
            .slice(0, 4);

          return (
            <div
              key={pos}
              className="p-3 rounded-lg bg-slate-900/50 border border-slate-800/90 space-y-2.5 flex flex-col justify-between"
            >
              <div className="flex items-baseline justify-between border-b border-slate-800/70 pb-1.5">
                <span className="text-xs font-semibold font-mono text-cyan-300">
                  Pos. {pos + 1}
                </span>
                <span className="text-[10px] font-mono text-slate-400">
                  {meanVal !== null
                    ? `μ=${meanVal.toFixed(1)} ±${stdDev?.toFixed(1) ?? "0"}`
                    : "n/d"}
                </span>
              </div>

              <div className="space-y-1.5">
                {topGenes.map(([geneKey, slotW]) => {
                  const baseW = (liveWeights as Record<string, number>)[geneKey] || 0;
                  const diffPct = (slotW - baseW) * 100;
                  return (
                    <div key={geneKey} className="text-[11px]">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-slate-300 truncate max-w-[110px]">
                          {formatAlgoLabel(geneKey)}
                        </span>
                        <span className="font-mono text-white font-semibold">
                          {(slotW * 100).toFixed(1)}%
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[10px] font-mono text-slate-500">
                        <div className="flex-1 h-1 bg-slate-800 rounded-full overflow-hidden mr-2">
                          <div
                            className="h-full bg-cyan-400"
                            style={{ width: `${Math.min(100, slotW * 320)}%` }}
                          />
                        </div>
                        <span
                          className={
                            diffPct > 0.05
                              ? "text-emerald-400"
                              : diffPct < -0.05
                              ? "text-amber-400"
                              : "text-slate-500"
                          }
                        >
                          {diffPct >= 0 ? "+" : ""}
                          {diffPct.toFixed(1)}%
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

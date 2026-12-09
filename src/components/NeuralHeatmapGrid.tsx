import React, { useMemo, useState } from "react";
import type { ScoreBreakdown } from "../types";
import { Activity, Zap } from "lucide-react";
import { useNexusStore } from "../store/useNexusStore";
import { LABELS_MAP } from "../hooks/useAlgorithmSync";

interface NeuralHeatmapGridProps {
  breakdown?: Record<number, ScoreBreakdown>;
  suggestedNumbers: number[];
  candidates?: number[];
  onSelectNumber?: (num: number) => void;
}

type GridFilterMode = "all" | "top20" | "map";

export const NeuralHeatmapGrid: React.FC<NeuralHeatmapGridProps> = React.memo(
  ({ breakdown, suggestedNumbers, candidates = [], onSelectNumber }) => {
    const inspectingNumber = useNexusStore((state) => state.inspectingNumber);
    const setInspectingNumber = useNexusStore(
      (state) => state.setInspectingNumber
    );
    const setHoveredNumber = useNexusStore((state) => state.setHoveredNumber);
    const [filterMode, setFilterMode] = useState<GridFilterMode>("all");

    const { grid, maxIntensity, top20Set } = useMemo(() => {
      const cells = Array.from({ length: 90 }, (_, i) => {
        const num = i + 1;
        const scores = breakdown?.[num];
        if (!scores) {
          return {
            num,
            intensity: 0,
            topAlgoKey: "",
            topAlgo: "n/d",
            scored: false,
          };
        }

        let sum = 0;
        let count = 0;
        Object.values(scores).forEach((val) => {
          if (typeof val === "number" && Number.isFinite(val)) {
            sum += val;
            count++;
          }
        });
        if (count === 0) {
          return {
            num,
            intensity: 0,
            topAlgoKey: "",
            topAlgo: "n/d",
            scored: false,
          };
        }
        const avg = sum / count;

        let maxScore = -Infinity;
        let topAlgoKey = "";
        Object.entries(scores).forEach(([key, val]) => {
          if (typeof val === "number" && val > maxScore) {
            maxScore = val;
            topAlgoKey = key;
          }
        });

        const friendlyLabel =
          (LABELS_MAP as Record<string, string>)[topAlgoKey] ||
          topAlgoKey ||
          "Consensus";

        return {
          num,
          intensity: avg,
          topAlgoKey,
          topAlgo: friendlyLabel,
          scored: true,
        };
      });

      const maxVal = cells.reduce((m, c) => Math.max(m, c.intensity), 0);
      const top20 = new Set(
        [...cells]
          .sort((a, b) => b.intensity - a.intensity || a.num - b.num)
          .slice(0, 20)
          .map((c) => c.num)
      );

      return { grid: cells, maxIntensity: maxVal, top20Set: top20 };
    }, [breakdown]);

    const suggestedSet = useMemo(
      () => new Set(suggestedNumbers),
      [suggestedNumbers]
    );
    const candidateSet = useMemo(() => new Set(candidates), [candidates]);

    const handleCellClick = (num: number) => {
      setInspectingNumber(num);
      onSelectNumber?.(num);
    };

    return (
      <div className="bg-slate-950 rounded-2xl border border-slate-800 p-5 md:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800/80 pb-4">
          <div className="space-y-1">
            <h4 className="text-sm font-bold text-white tracking-tight flex items-center gap-2">
              <Activity className="text-cyan-400" size={16} />
              <span>Matrice Tensorielle 1–90</span>
            </h4>
            <p className="text-xs text-slate-400">
              Intensité consensus sur les 90 numéros · Cliquer sur une cellule pour ouvrir l'attribution XAP
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg self-start sm:self-auto">
            {(
              [
                { id: "all", label: "Tous (90)" },
                { id: "top20", label: "Top 20" },
                { id: "map", label: "MAP (5)" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterMode(tab.id)}
                className={`px-3 py-1.5 text-xs font-mono font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  filterMode === tab.id
                    ? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/40"
                    : "text-slate-400 hover:text-slate-200 border border-transparent"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-10 gap-1.5 sm:gap-2">
          {grid.map((cell) => {
            const isSuggested = suggestedSet.has(cell.num);
            const isCandidate = !isSuggested && candidateSet.has(cell.num);
            const isSelected = inspectingNumber === cell.num;
            const colorIntensity =
              maxIntensity > 0 ? cell.intensity / maxIntensity : 0;

            const isDimmed =
              (filterMode === "map" && !isSuggested) ||
              (filterMode === "top20" && !top20Set.has(cell.num));

            return (
              <button
                key={cell.num}
                type="button"
                onClick={() => handleCellClick(cell.num)}
                onMouseEnter={() => setHoveredNumber(cell.num)}
                onMouseLeave={() => setHoveredNumber(null)}
                className={`aspect-square rounded-lg flex flex-col items-center justify-center font-mono tabular-nums transition-all duration-150 relative group border cursor-pointer ${
                  isSelected
                    ? "ring-2 ring-cyan-400 border-cyan-300 text-white z-20 scale-105"
                    : isSuggested
                      ? "bg-indigo-600 text-white border-indigo-400 z-10 font-bold"
                      : isCandidate
                        ? "text-cyan-200 border-cyan-500/40 font-semibold hover:border-cyan-400"
                        : "text-slate-300 border-slate-800 hover:border-slate-500 hover:text-white"
                } ${isDimmed ? "opacity-20" : "opacity-100"}`}
                style={
                  !isSuggested
                    ? {
                        backgroundColor: `rgba(14, 116, 144, ${
                          0.06 + colorIntensity * 0.38
                        })`,
                      }
                    : undefined
                }
              >
                <span className="text-[11px] sm:text-xs font-bold leading-none">
                  {cell.num}
                </span>
                {cell.scored && (
                  <span className="hidden md:block text-[8px] text-slate-300/80 mt-0.5 leading-none">
                    {cell.intensity.toFixed(0)}
                  </span>
                )}

                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 hidden group-hover:block z-50 pointer-events-none">
                  <div className="bg-slate-900 text-white p-3 rounded-xl shadow-2xl min-w-[175px] border border-slate-700 text-left">
                    <div className="flex justify-between items-center mb-1.5">
                      <span className="text-[10px] font-mono font-bold text-cyan-400">
                        N°{cell.num}{" "}
                        {isSuggested
                          ? "· MAP"
                          : isCandidate
                            ? "· Orbitale"
                            : ""}
                      </span>
                      <Zap size={10} className="text-amber-400" />
                    </div>
                    <div className="space-y-1 text-[11px] font-mono tabular-nums">
                      <div className="flex justify-between">
                        <span className="text-slate-400">Consensus</span>
                        <span className="font-bold text-white">
                          {cell.scored ? cell.intensity.toFixed(1) : "n/d"}
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-400">Dominant</span>
                        <span className="text-indigo-300 truncate max-w-[95px]">
                          {cell.topAlgo}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-800/80 pt-3 text-xs text-slate-400">
          <div className="flex flex-wrap items-center gap-4">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 rounded bg-indigo-600 border border-indigo-400 inline-block" />
              <span>MAP Prioritaire ({suggestedNumbers.length})</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 rounded bg-cyan-800/70 border border-cyan-500/40 inline-block" />
              <span>Orbitales & Haute Pression</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 rounded bg-slate-900 border border-slate-800 inline-block" />
              <span>Bruit de Fond</span>
            </span>
          </div>
          {inspectingNumber && (
            <span className="font-mono text-cyan-300">
              Inspecté : N°{inspectingNumber}
            </span>
          )}
        </div>
      </div>
    );
  }
);

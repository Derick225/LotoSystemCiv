import React from "react";
import { Cpu, Lock, RefreshCw } from "lucide-react";
import { AlgoWeights } from "../../../types";
import { AlgoKey } from "../../../shared/prediction.types";
import { ALGO_SEQUENCE, ALGO_SLIDER_CATEGORIES } from "./whatIfUtils";

interface WeightSlidersPanelProps {
  customWeights: AlgoWeights;
  labels: Record<string, string>;
  hasMachine?: boolean;
  onWeightChange: (key: string, value: number) => void;
  onReset: () => void;
}

export const WeightSlidersPanel: React.FC<WeightSlidersPanelProps> = ({
  customWeights,
  labels,
  hasMachine = true,
  onWeightChange,
  onReset,
}) => {
  return (
    <div className="lg:col-span-4 space-y-4 bg-slate-950/95 border border-slate-800 rounded-2xl p-5">
      <div className="flex items-center justify-between border-b border-slate-800 pb-3">
        <h3 className="font-mono font-bold text-slate-200 flex items-center gap-2 text-xs uppercase tracking-wider">
          <Cpu size={15} className="text-indigo-400 shrink-0" />
          <span>Sliders Continus ({ALGO_SEQUENCE.length} Canaux)</span>
        </h3>
        <button
          type="button"
          onClick={onReset}
          className="text-[10px] font-mono font-bold uppercase text-slate-400 hover:text-indigo-300 flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw size={11} /> Reset
        </button>
      </div>

      <div className="space-y-5 max-h-[640px] overflow-y-auto pr-2 custom-scrollbar">
        {ALGO_SLIDER_CATEGORIES.map((cat) => (
          <div
            key={cat.name}
            className="space-y-3 border-b border-slate-800/80 pb-3.5 last:border-0"
          >
            <h4 className="text-[10px] font-mono font-bold text-indigo-400 uppercase tracking-widest">
              {cat.name} ({cat.keys.length})
            </h4>
            <div className="space-y-3">
              {cat.keys.map((key) => {
                const isMachineLocked = key === AlgoKey.MACHINE_TRANSFER && !hasMachine;
                const val = isMachineLocked ? 0 : customWeights[key] || 0;
                const label = labels[key] || key;
                return (
                  <div key={key} className="space-y-1">
                    <div className="flex justify-between items-center text-xs font-mono tabular-nums">
                      <span
                        className={`font-semibold text-[11px] flex items-center gap-1.5 ${
                          isMachineLocked ? "text-slate-500" : "text-slate-300"
                        }`}
                      >
                        <span>{label}</span>
                        {isMachineLocked && (
                          <span
                            className="inline-flex items-center gap-1 text-[9px] text-amber-400"
                            title="Tirage sans boules Machine : canal verrouillé à 0%"
                          >
                            <Lock size={10} /> 0%
                          </span>
                        )}
                      </span>
                      <span
                        className={`font-bold ${
                          isMachineLocked ? "text-slate-600" : "text-indigo-400"
                        }`}
                      >
                        {(val * 100).toFixed(1)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.01"
                      value={val}
                      disabled={isMachineLocked}
                      onChange={(e) =>
                        onWeightChange(key as AlgoKey, parseFloat(e.target.value))
                      }
                      className="w-full accent-indigo-500 h-1.5 bg-slate-900 rounded cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed"
                    />
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

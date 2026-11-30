import React from "react";
import { Cpu, RefreshCw } from "lucide-react";
import { AlgoWeights } from "../../../types";
import { AlgoKey } from "../../../shared/prediction.types";
import { ALGO_SLIDER_CATEGORIES } from "./whatIfUtils";

interface WeightSlidersPanelProps {
  customWeights: AlgoWeights;
  labels: Record<string, string>;
  onWeightChange: (key: string, value: number) => void;
  onReset: () => void;
}

export const WeightSlidersPanel: React.FC<WeightSlidersPanelProps> = ({
  customWeights,
  labels,
  onWeightChange,
  onReset,
}) => {
  return (
    <div className="lg:col-span-4 space-y-4 bg-slate-900/90 border border-slate-800 rounded-3xl p-5 shadow-xl">
      <div className="flex items-center justify-between border-b border-slate-800 pb-3">
        <h3 className="font-bold text-slate-200 flex items-center gap-2 text-sm">
          <Cpu size={16} className="text-indigo-400" /> Sliders Continu (20 Algos)
        </h3>
        <button
          onClick={onReset}
          className="text-[10px] text-slate-400 hover:text-indigo-400 flex items-center gap-1 cursor-pointer"
        >
          <RefreshCw size={12} /> Reset
        </button>
      </div>

      <div className="space-y-5 max-h-[620px] overflow-y-auto pr-2 custom-scrollbar">
        {ALGO_SLIDER_CATEGORIES.map((cat) => (
          <div
            key={cat.name}
            className="space-y-3 border-b border-slate-800/80 pb-3.5 last:border-0"
          >
            <h4 className="text-[10px] font-black text-indigo-400 uppercase tracking-widest">
              {cat.name}
            </h4>
            <div className="space-y-3">
              {cat.keys.map((key) => {
                const val = customWeights[key] || 0;
                const label = labels[key] || key;
                return (
                  <div key={key} className="space-y-1">
                    <div className="flex justify-between text-xs font-medium">
                      <span className="text-slate-300 font-semibold text-[11px]">
                        {label}
                      </span>
                      <span className="text-indigo-400 font-mono font-bold">
                        {(val * 100).toFixed(1)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.01"
                      value={val}
                      onChange={(e) =>
                        onWeightChange(key as AlgoKey, parseFloat(e.target.value))
                      }
                      className="w-full accent-indigo-500 h-1.5 bg-slate-950 rounded cursor-pointer"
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

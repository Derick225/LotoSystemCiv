import React, { useMemo } from "react";
import { DrawResult } from "../types";
import { Gauge, Compass, Activity, Sparkles } from "lucide-react";
import { useNexusStore } from "../store/useNexusStore";
import { computeTopologicalLyapunovHpc } from "../services/wasm/lotoEngineBridge";

interface ChaosAttractorProps {
  history: DrawResult[];
}

export const ChaosAttractor: React.FC<ChaosAttractorProps> = ({ history }) => {
  const regime = useNexusStore((state) => state.regime);

  const weylDiscrepancy = regime?.weylDiscrepancy;
  const chaosDimension = regime?.chaosDimension;

  const lyapMetrics = useMemo(() => {
    if (!history || history.length < 12) {
      return null;
    }
    const numDraws = Math.min(60, history.length);
    const flatDraws = new Int32Array(numDraws * 5);
    for (let d = 0; d < numDraws; d++) {
      const g = history[d].gagnants;
      for (let c = 0; c < 5; c++) {
        flatDraws[d * 5 + c] = g[c] ?? 0;
      }
    }
    return computeTopologicalLyapunovHpc(flatDraws, numDraws, 5, 25);
  }, [history]);

  return (
    <div className="bg-slate-950 rounded-3xl border border-slate-800 shadow-2xl relative overflow-hidden p-6">
      {/* Advanced Chaos Invariant Indicators */}
      <div className="grid grid-cols-2 gap-3">
        <div className="bg-slate-900/50 border border-slate-900 p-3 rounded-2xl flex items-center gap-3">
          <div className="p-2 bg-indigo-500/10 rounded-xl text-indigo-400">
            <Compass size={16} />
          </div>
          <div>
            <div className="text-[8px] font-black text-slate-500 uppercase tracking-widest leading-none">
              Discrépance Weyl (W)
            </div>
            <div className="text-xs font-black font-mono text-slate-200 mt-1">
              {typeof weylDiscrepancy === "number" && Number.isFinite(weylDiscrepancy)
                ? weylDiscrepancy.toFixed(4)
                : "n/d"}
            </div>
          </div>
        </div>

        <div className="bg-slate-900/50 border border-slate-900 p-3 rounded-2xl flex items-center gap-3">
          <div className="p-2 bg-violet-500/10 rounded-xl text-violet-400">
            <Activity size={16} />
          </div>
          <div>
            <div className="text-[8px] font-black text-slate-500 uppercase tracking-widest leading-none">
              Dimension GP (ν)
            </div>
            <div className="text-xs font-black font-mono text-slate-200 mt-1">
              {typeof chaosDimension === "number" && Number.isFinite(chaosDimension)
                ? chaosDimension.toFixed(3)
                : "n/d"}
            </div>
          </div>
        </div>

        <div className="bg-slate-900/50 border border-slate-900 p-3 rounded-2xl flex items-center gap-3">
          <div className="p-2 bg-rose-500/10 rounded-xl text-rose-400">
            <Sparkles size={16} />
          </div>
          <div>
            <div className="text-[8px] font-black text-slate-500 uppercase tracking-widest leading-none">
              Lyapunov λ (HPC)
            </div>
            <div className="text-xs font-black font-mono text-slate-200 mt-1">
              {lyapMetrics
                ? lyapMetrics.lyapunov_exponent > 0
                  ? `+${lyapMetrics.lyapunov_exponent.toFixed(4)}`
                  : lyapMetrics.lyapunov_exponent.toFixed(4)
                : "n/d"}
            </div>
          </div>
        </div>

        <div className="bg-slate-900/50 border border-slate-900 p-3 rounded-2xl flex items-center gap-3">
          <div className="p-2 bg-amber-500/10 rounded-xl text-amber-400">
            <Gauge size={16} />
          </div>
          <div>
            <div className="text-[8px] font-black text-slate-500 uppercase tracking-widest leading-none">
              Entropie Topo (h)
            </div>
            <div className="text-xs font-black font-mono text-slate-200 mt-1">
              {lyapMetrics ? lyapMetrics.topological_entropy.toFixed(3) : "n/d"}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

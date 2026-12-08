import React from "react";
import { BarChart2, Network, Zap } from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { NumberBall } from "../../NumberBall";
import { AlgoWeights } from "../../../types";
import { AlgoKey } from "../../../shared/prediction.types";
import { ALGO_SEQUENCE } from "./whatIfUtils";

interface SensitivityAndCouplingGridProps {
  isSimulating: boolean;
  klDivergence: number;
  suggested: number[];
  chartData: Array<{ num: number; score: number }>;
  jacobianSensitivities: Array<{ name: string; sensitivity: number }>;
  hessianAlgoA: AlgoKey;
  hessianAlgoB: AlgoKey;
  hessianCouplingVal: number;
  globalWeights: AlgoWeights;
  labels: Record<string, string>;
  onChangeHessianAlgoA: (key: AlgoKey) => void;
  onChangeHessianAlgoB: (key: AlgoKey) => void;
}

export const SensitivityAndCouplingGrid: React.FC<SensitivityAndCouplingGridProps> = ({
  isSimulating,
  klDivergence,
  suggested,
  chartData,
  jacobianSensitivities,
  hessianAlgoA,
  hessianAlgoB,
  hessianCouplingVal,
  globalWeights,
  labels,
  onChangeHessianAlgoA,
  onChangeHessianAlgoB,
}) => {
  const channelCount = Math.max(ALGO_SEQUENCE.length, Object.keys(globalWeights || {}).length);

  return (
    <>
      <div className="bg-slate-950/95 border border-slate-800 rounded-2xl p-6 relative">
        {isSimulating && (
          <div className="absolute inset-0 bg-slate-950/70 backdrop-blur-sm z-10 flex items-center justify-center rounded-2xl">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-400" />
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 mb-5 border-b border-slate-800 pb-3">
          <h3 className="font-mono font-bold text-white flex items-center gap-2 text-xs uppercase tracking-wider">
            <BarChart2 size={16} className="text-emerald-400 shrink-0" />
            <span>Top 10 Attracteurs — Impact Contrefactuel</span>
          </h3>

          <div className="flex items-center gap-2 text-xs font-mono tabular-nums">
            <span className="text-slate-400">Divergence KL :</span>
            <span
              className={`font-bold px-2.5 py-1 rounded border ${
                klDivergence < 0.05
                  ? "bg-emerald-950/60 text-emerald-300 border-emerald-500/30"
                  : klDivergence < 0.15
                  ? "bg-amber-950/60 text-amber-300 border-amber-500/30"
                  : "bg-rose-950/60 text-rose-300 border-rose-500/30"
              }`}
            >
              {klDivergence.toFixed(4)}{" "}
              {klDivergence < 0.05
                ? "(STABLE)"
                : klDivergence < 0.15
                ? "(TRANSITION)"
                : "(DÉVIATION)"}
            </span>
          </div>
        </div>

        <div className="space-y-5">
          <div className="flex flex-wrap gap-3 justify-center py-1">
            {suggested.map((n) => (
              <NumberBall key={n} number={n} size="lg" isAttractor={true} />
            ))}
          </div>

          <div className="h-52 w-full pt-2">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                <CartesianGrid
                  strokeDasharray="3 3"
                  vertical={false}
                  stroke="#334155"
                  opacity={0.2}
                />
                <XAxis
                  dataKey="num"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 11, fill: "#94a3b8" }}
                />
                <YAxis
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 10, fill: "#64748b" }}
                />
                <Tooltip
                  cursor={{ fill: "rgba(99, 102, 241, 0.1)" }}
                  contentStyle={{
                    borderRadius: "10px",
                    border: "1px solid #1e293b",
                    backgroundColor: "#0f172a",
                    color: "#fff",
                  }}
                />
                <Bar dataKey="score" radius={[4, 4, 0, 0]}>
                  {chartData.map((data) => (
                    <Cell
                      key={data.num}
                      fill={suggested.includes(data.num) ? "#10b981" : "#6366f1"}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <div className="bg-slate-950/95 border border-slate-800 rounded-2xl p-5 space-y-3">
          <h4 className="text-xs font-mono font-bold text-indigo-400 uppercase tracking-wider flex items-center gap-2 border-b border-slate-800 pb-2">
            <Network size={14} /> Dérivées Jacobiennes J_ij (90×{channelCount})
          </h4>
          <p className="text-[11px] text-slate-400">
            Gradients de sensibilité les plus élevés sur le simplexe 90D
          </p>

          <div className="h-44 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={jacobianSensitivities}
                margin={{ top: 10, right: 0, left: -20, bottom: 0 }}
              >
                <defs>
                  <linearGradient id="colorSensitivity" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#8b5cf6" stopOpacity={0.35} />
                    <stop offset="95%" stopColor="#8b5cf6" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis
                  dataKey="name"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 9, fill: "#94a3b8" }}
                />
                <YAxis axisLine={false} tickLine={false} tick={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "#0f172a",
                    borderColor: "#334155",
                    borderRadius: "8px",
                    fontSize: "10px",
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="sensitivity"
                  stroke="#8b5cf6"
                  strokeWidth={2}
                  fill="url(#colorSensitivity)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-slate-950/95 border border-slate-800 rounded-2xl p-5 space-y-3">
          <h4 className="text-xs font-mono font-bold text-amber-400 uppercase tracking-wider flex items-center gap-2 border-b border-slate-800 pb-2">
            <Zap size={14} /> Couplage de 2nd Ordre (Hessienne H_jk)
          </h4>
          <p className="text-[11px] text-slate-400">
            Synergies et antagonismes quadratiques entre canaux
          </p>

          <div className="space-y-3 pt-1 font-mono">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[9px] text-slate-500 uppercase font-bold block mb-1">
                  Canal A
                </label>
                <select
                  value={hessianAlgoA}
                  onChange={(e) => onChangeHessianAlgoA(e.target.value as AlgoKey)}
                  className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                >
                  {ALGO_SEQUENCE.map((k) => (
                    <option key={k} value={k}>
                      {labels[k] || k}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[9px] text-slate-500 uppercase font-bold block mb-1">
                  Canal B
                </label>
                <select
                  value={hessianAlgoB}
                  onChange={(e) => onChangeHessianAlgoB(e.target.value as AlgoKey)}
                  className="w-full bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
                >
                  {ALGO_SEQUENCE.map((k) => (
                    <option key={k} value={k}>
                      {labels[k] || k}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="bg-slate-900/70 p-3 rounded-lg border border-slate-800 flex items-center justify-between tabular-nums">
              <span className="text-xs text-slate-400">Dérivée Seconde H_AB :</span>
              <span
                className={`text-sm font-bold ${
                  hessianCouplingVal >= 0 ? "text-emerald-400" : "text-rose-400"
                }`}
              >
                {hessianCouplingVal > 0 ? "+" : ""}
                {hessianCouplingVal.toFixed(4)}
              </span>
            </div>
          </div>
        </div>
      </div>
    </>
  );
};

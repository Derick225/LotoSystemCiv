import React from "react";
import { Sparkles } from "lucide-react";
import { ACTIVE_ALGO_COUNT, AlgoKey } from "../../../shared/prediction.types";

interface BezierModulatorSectionProps {
  bezierCP: { x1: number; y1: number; x2: number; y2: number };
  activePreset: string;
  baselineEfficiency: number;
  currentEfficiency: number;
  partialDerivatives: Array<{ name: string; key: AlgoKey; value: number }>;
  onStartDragCP: (cp: 1 | 2) => void;
  onApplyPreset: (presetName: string) => void;
}

export const BezierModulatorSection: React.FC<BezierModulatorSectionProps> = ({
  bezierCP,
  activePreset,
  baselineEfficiency,
  currentEfficiency,
  partialDerivatives,
  onStartDragCP,
  onApplyPreset,
}) => {
  const deltaEff = currentEfficiency - baselineEfficiency;

  return (
    <div className="grid grid-cols-1 md:grid-cols-12 gap-6 bg-slate-950/95 border border-slate-800 p-6 rounded-2xl">
      <div className="md:col-span-5 flex flex-col items-center justify-between bg-slate-900/60 p-4 rounded-xl border border-slate-800">
        <div className="w-full flex justify-between items-center mb-3 gap-2">
          <span className="text-[10px] font-mono font-bold text-indigo-400 uppercase tracking-wider">
            Canvas de Bézier Interactif
          </span>
          <span className="text-[10px] font-mono tabular-nums text-slate-400">
            P1({bezierCP.x1.toFixed(2)},{bezierCP.y1.toFixed(2)}) · P2(
            {bezierCP.x2.toFixed(2)},{bezierCP.y2.toFixed(2)})
          </span>
        </div>

        <div className="relative w-full aspect-square max-w-[230px] bg-slate-950 rounded-xl border border-slate-800 flex items-center justify-center p-2">
          <svg
            id="bezier-svg"
            viewBox="0 0 240 240"
            className="w-full h-full overflow-visible select-none"
          >
            <line
              x1="20"
              y1="75"
              x2="220"
              y2="75"
              stroke="#1e293b"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <line x1="20" y1="120" x2="220" y2="120" stroke="#334155" strokeWidth="1" />
            <line
              x1="20"
              y1="175"
              x2="220"
              y2="175"
              stroke="#1e293b"
              strokeWidth="1"
              strokeDasharray="3 3"
            />

            <line
              x1="75"
              y1="20"
              x2="75"
              y2="220"
              stroke="#1e293b"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <line x1="120" y1="20" x2="120" y2="220" stroke="#334155" strokeWidth="1" />
            <line
              x1="175"
              y1="20"
              x2="175"
              y2="220"
              stroke="#1e293b"
              strokeWidth="1"
              strokeDasharray="3 3"
            />

            <text x="25" y="215" fill="#64748b" fontSize="9" fontWeight="bold">
              Fréquentiel
            </text>
            <text x="172" y="35" fill="#64748b" fontSize="9" fontWeight="bold">
              Inter-Tirages
            </text>

            <line
              x1="20"
              y1="220"
              x2={20 + bezierCP.x1 * 200}
              y2={220 - bezierCP.y1 * 200}
              stroke="#818cf8"
              strokeWidth="1.5"
              strokeDasharray="4 4"
            />
            <line
              x1="220"
              y1="20"
              x2={20 + bezierCP.x2 * 200}
              y2={220 - bezierCP.y2 * 200}
              stroke="#c084fc"
              strokeWidth="1.5"
              strokeDasharray="4 4"
            />

            <path
              d={`M 20 220 C ${20 + bezierCP.x1 * 200} ${220 - bezierCP.y1 * 200}, ${
                20 + bezierCP.x2 * 200
              } ${220 - bezierCP.y2 * 200}, 220 20`}
              fill="none"
              stroke="url(#bezierGradient)"
              strokeWidth="3.5"
            />

            <defs>
              <linearGradient id="bezierGradient" x1="0%" y1="100%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#6366f1" />
                <stop offset="100%" stopColor="#a855f7" />
              </linearGradient>
            </defs>

            <circle
              cx={20 + bezierCP.x1 * 200}
              cy={220 - bezierCP.y1 * 200}
              r="9"
              fill="#818cf8"
              stroke="#ffffff"
              strokeWidth="2"
              className="cursor-grab active:cursor-grabbing"
              onMouseDown={() => onStartDragCP(1)}
              onTouchStart={() => onStartDragCP(1)}
            />

            <circle
              cx={20 + bezierCP.x2 * 200}
              cy={220 - bezierCP.y2 * 200}
              r="9"
              fill="#c084fc"
              stroke="#ffffff"
              strokeWidth="2"
              className="cursor-grab active:cursor-grabbing"
              onMouseDown={() => onStartDragCP(2)}
              onTouchStart={() => onStartDragCP(2)}
            />
          </svg>
        </div>
        <p className="text-[10px] font-mono text-slate-400 text-center mt-3">
          Glissez P1 ou P2 pour moduler continûment les {ACTIVE_ALGO_COUNT} canaux.
        </p>
      </div>

      <div className="md:col-span-7 flex flex-col justify-between space-y-4">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-indigo-400 shrink-0" />
            <h3 className="text-sm font-black uppercase tracking-wide text-white">
              Modulation Cybernétique de Bézier ({ACTIVE_ALGO_COUNT} Canaux)
            </h3>
          </div>
          <p className="text-xs text-slate-400 mt-1 leading-relaxed">
            Étalement continu différentiable sur la séquence complète des {ACTIVE_ALGO_COUNT}{" "}
            algorithmes actifs, du fréquentiel classique aux réseaux topologiques et inter-tirages.
          </p>
        </div>

        <div className="space-y-2">
          <span className="text-[10px] font-mono font-bold text-slate-400 uppercase tracking-wider block">
            Profils Prédéfinis
          </span>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {[
              { id: "linear", label: "Linéaire Flat" },
              { id: "ease-in-out", label: "S-Curve" },
              { id: "low-boost", label: "Fréquentiel" },
              { id: "high-boost", label: "Topologique" },
            ].map((preset) => (
              <button
                type="button"
                key={preset.id}
                onClick={() => onApplyPreset(preset.id)}
                className={`px-3 py-2 text-[11px] font-mono font-bold rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activePreset === preset.id
                    ? "bg-indigo-950/80 text-indigo-200 border-indigo-400"
                    : "bg-slate-900/70 text-slate-400 border-slate-800 hover:text-white"
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="bg-slate-900/60 border border-slate-800 p-4 rounded-xl grid grid-cols-1 sm:grid-cols-3 gap-4 items-center font-mono tabular-nums">
          <div className="space-y-1">
            <span className="text-[10px] font-bold text-slate-400 uppercase block">
              Hit Rate OOS Base
            </span>
            <div className="text-2xl font-black text-slate-200">
              {baselineEfficiency.toFixed(1)}%
            </div>
          </div>

          <div className="space-y-1 border-t sm:border-t-0 sm:border-l border-slate-800 pt-2 sm:pt-0 sm:pl-4">
            <span className="text-[10px] font-bold text-slate-400 uppercase block">
              Hit Rate What-If
            </span>
            <div className="text-2xl font-black text-indigo-400">
              {currentEfficiency.toFixed(1)}%
            </div>
          </div>

          <div className="space-y-1 border-t sm:border-t-0 sm:border-l border-slate-800 pt-2 sm:pt-0 sm:pl-4">
            <span className="text-[10px] font-bold text-slate-400 uppercase block">
              Écart Performance
            </span>
            <div>
              {deltaEff >= 0 ? (
                <span className="inline-flex items-center px-2.5 py-1 rounded text-xs font-black bg-emerald-950/70 text-emerald-300 border border-emerald-500/30">
                  ▲ +{deltaEff.toFixed(1)}%
                </span>
              ) : (
                <span className="inline-flex items-center px-2.5 py-1 rounded text-xs font-black bg-rose-950/70 text-rose-300 border border-rose-500/30">
                  ▼ {deltaEff.toFixed(1)}%
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex justify-between items-center text-[10px] font-mono">
            <span className="font-bold text-slate-400 uppercase tracking-wider">
              Sensibilité Locale ∂Lift / ∂W (ε = 0.05)
            </span>
            <span className="text-slate-500">Top 4 canaux maîtres</span>
          </div>

          <div className="grid grid-cols-2 gap-3 font-mono tabular-nums">
            {partialDerivatives.map((deriv) => {
              const isPositive = deriv.value >= 0;
              return (
                <div
                  key={deriv.key}
                  className="bg-slate-900/60 border border-slate-800 p-2.5 rounded-lg flex flex-col justify-between space-y-1.5"
                >
                  <div className="flex justify-between items-center text-[11px] font-bold text-slate-300 gap-2">
                    <span className="truncate">{deriv.name}</span>
                    <span className={isPositive ? "text-emerald-400" : "text-rose-400"}>
                      {isPositive ? "+" : ""}
                      {deriv.value.toFixed(2)}
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-slate-950 rounded overflow-hidden relative border border-slate-800">
                    <div
                      className={`absolute top-0 h-full transition-all duration-300 ${
                        isPositive ? "bg-emerald-500 left-1/2" : "bg-rose-500 right-1/2"
                      }`}
                      style={{
                        width: `${Math.min(50, Math.abs(deriv.value) * 100)}%`,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

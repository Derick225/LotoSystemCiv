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
  return (
    <div className="grid grid-cols-1 md:grid-cols-12 gap-6 bg-slate-900/90 border border-slate-800 p-6 rounded-3xl backdrop-blur-md shadow-2xl">
      <div className="md:col-span-5 flex flex-col items-center justify-between bg-slate-950/40 p-4 rounded-2xl border border-slate-800/80">
        <div className="w-full flex justify-between items-center mb-3">
          <span className="text-[11px] font-black text-indigo-400 uppercase tracking-widest">
            Canvas de Bézier Interactif
          </span>
          <span className="text-[10px] font-mono text-slate-500">
            P1: ({bezierCP.x1.toFixed(2)}, {bezierCP.y1.toFixed(2)}) | P2: ({bezierCP.x2.toFixed(2)},{" "}
            {bezierCP.y2.toFixed(2)})
          </span>
        </div>

        <div className="relative w-full aspect-square max-w-[240px] bg-slate-950 rounded-xl border border-slate-800 flex items-center justify-center p-2">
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

            <text x="25" y="215" fill="#475569" fontSize="9" fontWeight="bold">
              Fréquentiel
            </text>
            <text x="185" y="35" fill="#475569" fontSize="9" fontWeight="bold">
              Profond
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
              d={`M 20 220 C ${20 + bezierCP.x1 * 200} ${220 - bezierCP.y1 * 200}, ${20 + bezierCP.x2 * 200} ${220 - bezierCP.y2 * 200}, 220 20`}
              fill="none"
              stroke="url(#bezierGradient)"
              strokeWidth="4"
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
              r="10"
              fill="#818cf8"
              stroke="#ffffff"
              strokeWidth="2.5"
              className="cursor-grab active:cursor-grabbing hover:scale-125 transition-transform"
              onMouseDown={() => onStartDragCP(1)}
              onTouchStart={() => onStartDragCP(1)}
            />

            <circle
              cx={20 + bezierCP.x2 * 200}
              cy={220 - bezierCP.y2 * 200}
              r="10"
              fill="#c084fc"
              stroke="#ffffff"
              strokeWidth="2.5"
              className="cursor-grab active:cursor-grabbing hover:scale-125 transition-transform"
              onMouseDown={() => onStartDragCP(2)}
              onTouchStart={() => onStartDragCP(2)}
            />
          </svg>
        </div>
        <p className="text-[10px] text-slate-500 text-center mt-3 leading-relaxed">
          Glissez les deux poignées colorées pour modifier continuement la courbure cybernétique.
        </p>
      </div>

      <div className="md:col-span-7 flex flex-col justify-between space-y-4">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="size-5 text-indigo-400 shrink-0" />
            <h3 className="text-base font-black text-white">Modulation Cybernétique de Bézier</h3>
          </div>
          <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
            Ce système applique un étalement continu non-linéaire sur les {ACTIVE_ALGO_COUNT}{" "}
            algorithmes actifs en séquence (du fréquentiel classique au deep learning).
          </p>
        </div>

        <div className="space-y-2">
          <span className="text-[10px] font-black text-slate-500 uppercase tracking-wider block">
            Profils Prédéfinis
          </span>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {[
              { id: "linear", label: "Linéaire Flat" },
              { id: "ease-in-out", label: "Ease In-Out S-Curve" },
              { id: "low-boost", label: "Structurel (Basse)" },
              { id: "high-boost", label: "Profond (Haute)" },
            ].map((preset) => (
              <button
                key={preset.id}
                onClick={() => onApplyPreset(preset.id)}
                className={`px-3 py-2 text-xs font-bold rounded-xl border transition-all cursor-pointer ${
                  activePreset === preset.id
                    ? "bg-indigo-600/30 text-indigo-300 border-indigo-500"
                    : "bg-slate-950/40 text-slate-400 border-slate-800/80 hover:bg-slate-950/80"
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="bg-slate-950/40 border border-slate-800/80 p-4 rounded-2xl grid grid-cols-1 sm:grid-cols-3 gap-4 items-center">
          <div className="space-y-1">
            <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
              Efficacité Baseline (Global)
            </span>
            <div className="text-2xl font-black text-slate-300">{baselineEfficiency}%</div>
          </div>

          <div className="space-y-1 border-t sm:border-t-0 sm:border-l border-slate-800/80 sm:pl-4">
            <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
              Efficacité Courante (What-If)
            </span>
            <div className="text-2xl font-black text-indigo-400">{currentEfficiency}%</div>
          </div>

          <div className="space-y-1 border-t sm:border-t-0 sm:border-l border-slate-800/80 sm:pl-4">
            <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
              Écart de Performance
            </span>
            <div className="flex items-center gap-1.5">
              {currentEfficiency - baselineEfficiency >= 0 ? (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-lg text-xs font-black bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                  ▲ +{(currentEfficiency - baselineEfficiency).toFixed(1)}%
                </span>
              ) : (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-lg text-xs font-black bg-rose-500/20 text-rose-300 border border-rose-500/30">
                  ▼ {(currentEfficiency - baselineEfficiency).toFixed(1)}%
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex justify-between items-center">
            <span className="text-[10px] font-black text-slate-500 uppercase tracking-wider">
              Sensibilité de l'Efficacité (Dérivées Partielles ∂E / ∂W)
            </span>
            <span className="text-[9px] font-mono text-slate-400">ε = 0.05</span>
          </div>

          <div className="grid grid-cols-2 gap-3">
            {partialDerivatives.map((deriv) => {
              const isPositive = deriv.value >= 0;
              return (
                <div
                  key={deriv.key}
                  className="bg-slate-950/20 border border-slate-800/50 p-2.5 rounded-xl flex flex-col justify-between space-y-1"
                >
                  <div className="flex justify-between items-center text-[11px] font-bold text-slate-300">
                    <span>{deriv.name}</span>
                    <span className={isPositive ? "text-emerald-400" : "text-rose-400"}>
                      {isPositive ? "+" : ""}
                      {deriv.value.toFixed(2)}
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-slate-900 rounded-full overflow-hidden relative">
                    <div
                      className={`absolute top-0 h-full rounded-full transition-all duration-300 ${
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

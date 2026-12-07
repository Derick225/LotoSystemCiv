import React from "react";
import { motion } from "framer-motion";
import { Dna, Save, Target } from "lucide-react";
import type { PlatinumScenario } from "../../../types";
import { NumberBall } from "../../NumberBall";

interface ScenarioCardProps {
  scenario: PlatinumScenario;
  isSelected: boolean;
  isActiveInStore?: boolean;
  onClick: () => void;
  onSave: () => void;
  onActivate?: () => void;
}

export const ScenarioCard = React.memo<ScenarioCardProps>(
  ({ scenario, isSelected, isActiveInStore = false, onClick, onSave, onActivate }) => {
    return (
      <motion.div
        layout
        onClick={onClick}
        whileHover={{ y: -4 }}
        className={`
          relative p-5 rounded-2xl border cursor-pointer overflow-hidden flex flex-col justify-between h-full transition-all duration-300
          ${
            isSelected
              ? "bg-slate-800 border-white/20 shadow-2xl ring-1 ring-white/10"
              : "bg-slate-900/50 border-white/5 hover:bg-slate-800/50 hover:border-white/10"
          }
        `}
      >
        {isSelected && (
          <div
            className="absolute top-0 left-0 w-full h-1"
            style={{ backgroundColor: scenario.color }}
          />
        )}

        <div>
          <div className="flex justify-between items-start mb-3">
            <span
              className="text-[10px] font-black uppercase tracking-widest px-2 py-1 rounded-md"
              style={{
                color: scenario.color,
                backgroundColor: `${scenario.color}15`,
              }}
            >
              Rang {scenario.risk}
            </span>
            <span className="text-xs font-bold text-white flex items-baseline gap-1 font-mono tabular-nums">
              {scenario.relativeIndex.toFixed(0)}
              <span className="text-[9px] font-mono text-slate-500 uppercase tracking-wider">
                densité
              </span>
            </span>
          </div>

          <h3 className="text-lg font-black text-white uppercase tracking-tight mb-1">
            {scenario.name}
          </h3>
          <p className="text-[10px] text-slate-400 font-medium leading-relaxed mb-3">
            {scenario.description}
          </p>

          {(typeof scenario.regimeFit === "number" ||
            typeof scenario.portfolioDiversityPct === "number" ||
            scenario.strategyLiftHint) && (
            <div className="mb-3 px-2.5 py-2 rounded-xl bg-slate-950/60 border border-slate-800/80 space-y-1">
              <div className="flex items-center justify-between text-[10px] font-mono tabular-nums">
                {typeof scenario.regimeFit === "number" && (
                  <span className="text-slate-300">
                    Fit régime{" "}
                    <strong className="text-white">{scenario.regimeFit}%</strong>
                  </span>
                )}
                {typeof scenario.portfolioDiversityPct === "number" && (
                  <span className="text-slate-300">
                    Div{" "}
                    <strong className="text-cyan-300">
                      {scenario.portfolioDiversityPct}%
                    </strong>
                  </span>
                )}
              </div>
              {scenario.strategyLiftHint && (
                <p className="text-[9px] text-slate-400 leading-snug">
                  {scenario.strategyLiftHint}
                </p>
              )}
            </div>
          )}

          {scenario.genomicProfile && (
            <div className="p-2.5 rounded-xl bg-slate-950/70 border border-slate-800 text-[9px] space-y-1">
              <div className="font-bold text-slate-300 flex items-center gap-1.5">
                <Dna size={12} className="text-indigo-400 shrink-0" />
                <span className="truncate">{scenario.genomicProfile.focus}</span>
              </div>
              <div className="flex flex-wrap gap-1 pt-1">
                {scenario.genomicProfile.mrrBoost && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 font-mono font-bold tabular-nums">
                    MRR +{(scenario.genomicProfile.mrrBoost * 100 - 100).toFixed(0)}%
                  </span>
                )}
                {scenario.genomicProfile.entropyRegimeAdaptive && (
                  <span className="px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-400 font-mono font-bold">
                    Haute Entropie
                  </span>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="mt-6 space-y-4">
          <div className="flex justify-between gap-1">
            {scenario.numbers.map((n) => (
              <NumberBall key={n} number={n} size="sm" />
            ))}
          </div>

          {isSelected && (
            <div className={onActivate ? "grid grid-cols-2 gap-2" : "block"}>
              {onActivate && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onActivate();
                  }}
                  className={`w-full py-2.5 rounded-lg text-[10px] font-black uppercase tracking-wider border transition-all active:scale-95 flex items-center justify-center gap-1.5 ${
                    isActiveInStore
                      ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                      : "bg-slate-900 border-white/15 text-slate-200 hover:border-white/30 hover:bg-slate-700"
                  }`}
                >
                  <Target size={12} /> {isActiveInStore ? "Actif" : "Activer"}
                </button>
              )}
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onSave();
                }}
                className="w-full py-2.5 rounded-lg text-[10px] font-black uppercase tracking-widest text-white shadow-lg transition-all active:scale-95 flex items-center justify-center gap-1.5"
                style={{ backgroundColor: scenario.color }}
              >
                <Save size={12} /> Sauvegarder
              </button>
            </div>
          )}
        </div>
      </motion.div>
    );
  }
);

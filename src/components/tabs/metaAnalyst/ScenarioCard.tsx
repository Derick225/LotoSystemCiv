import React from "react";
import { Dna, Save, Target, Sliders } from "lucide-react";
import type { PlatinumScenario } from "../../../types";
import { NumberBall } from "../../NumberBall";

interface ScenarioCardProps {
  scenario: PlatinumScenario;
  markowitzWeightPct?: number;
  isSelected: boolean;
  isActiveInStore?: boolean;
  onClick: () => void;
  onSave: () => void;
  onActivate?: () => void;
  onSendToMorph?: () => void;
}

export const ScenarioCard = React.memo<ScenarioCardProps>(
  ({
    scenario,
    markowitzWeightPct,
    isSelected,
    isActiveInStore = false,
    onClick,
    onSave,
    onActivate,
    onSendToMorph,
  }) => {
    const struct = scenario.structuralMetrics;

    return (
      <div
        onClick={onClick}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onClick();
          }
        }}
        className={`relative p-5 rounded-xl border cursor-pointer flex flex-col justify-between h-full transition-colors ${
          isSelected
            ? "bg-slate-900 border-indigo-400/70"
            : "bg-slate-950 border-slate-800 hover:border-slate-700"
        }`}
      >
        {isSelected && (
          <div
            className="absolute top-0 left-0 right-0 h-0.5 rounded-t-xl"
            style={{ backgroundColor: scenario.color }}
          />
        )}

        <div className="space-y-3">
          {/* Ligne de métadonnées non encadrée */}
          <div className="flex justify-between items-center text-xs font-mono tabular-nums">
            <div className="flex items-center gap-2">
              <span
                className="inline-block w-2 h-2 rounded-sm shrink-0"
                style={{ backgroundColor: scenario.color }}
              />
              <span
                className="font-bold uppercase tracking-wider"
                style={{ color: scenario.color }}
              >
                Rang {scenario.risk}
              </span>
              {typeof markowitzWeightPct === "number" && (
                <>
                  <span className="text-slate-600" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-indigo-300 font-semibold">
                    Simplexe {markowitzWeightPct.toFixed(1)}%
                  </span>
                </>
              )}
            </div>
            <span className="font-bold text-white">
              {scenario.relativeIndex.toFixed(0)}
              <span className="text-[11px] font-normal text-slate-400 ml-1">
                /100
              </span>
            </span>
          </div>

          <div>
            <h3 className="text-base font-bold text-white tracking-tight flex items-center justify-between gap-2">
              <span>{scenario.name}</span>
              {isActiveInStore && (
                <span className="text-[11px] font-mono text-emerald-400">
                  ● Actif
                </span>
              )}
            </h3>
            <p className="text-xs text-slate-400 leading-relaxed mt-1">
              {scenario.description}
            </p>
          </div>

          {/* Télémétrie régime / diversité / empreinte structurelle */}
          <div className="py-2.5 px-3 rounded-lg bg-slate-900/70 border border-slate-800/80 space-y-1.5 text-xs font-mono tabular-nums">
            <div className="flex items-center justify-between text-slate-300">
              {typeof scenario.regimeFit === "number" && (
                <span>
                  Fit régime{" "}
                  <strong className="text-white">{scenario.regimeFit}%</strong>
                </span>
              )}
              {typeof scenario.portfolioDiversityPct === "number" && (
                <span>
                  Div{" "}
                  <strong className="text-cyan-300">
                    {scenario.portfolioDiversityPct}%
                  </strong>
                </span>
              )}
              {struct && (
                <span>
                  Top10{" "}
                  <strong className="text-emerald-400">
                    {struct.top10OverlapCount}/5
                  </strong>
                </span>
              )}
            </div>

            {struct && (
              <div className="flex items-center justify-between text-[11px] text-slate-400 border-t border-slate-800/80 pt-1.5">
                <span>Σ {struct.sum}</span>
                <span>
                  {struct.evenCount}P/{struct.oddCount}I
                </span>
                <span>Amp {struct.amplitude}</span>
                <span>Éc. {struct.avgGap}</span>
              </div>
            )}

            {scenario.strategyLiftHint && (
              <div className="text-[11px] text-slate-400 truncate">
                {scenario.strategyLiftHint}
              </div>
            )}
          </div>

          {scenario.genomicProfile && (
            <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
              <Dna size={12} className="text-indigo-400 shrink-0" />
              <span className="truncate">{scenario.genomicProfile.focus}</span>
            </div>
          )}
        </div>

        <div className="mt-5 space-y-3 pt-3 border-t border-slate-800/80">
          <div className="flex justify-between gap-1">
            {scenario.numbers.map((n) => (
              <NumberBall key={n} number={n} size="sm" />
            ))}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {onActivate && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onActivate();
                }}
                className={`flex-1 py-2 px-2.5 rounded-lg text-xs font-semibold border transition-colors flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer ${
                  isActiveInStore
                    ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                    : "bg-slate-900 border-slate-700 text-slate-200 hover:bg-slate-800"
                }`}
              >
                <Target size={12} />
                <span>{isActiveInStore ? "Actif" : "Activer"}</span>
              </button>
            )}

            {onSendToMorph && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onSendToMorph();
                }}
                className="py-2 px-2.5 rounded-lg text-xs font-medium border border-slate-700 bg-slate-900 text-slate-300 hover:text-white hover:bg-slate-800 transition-colors flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
                title="Ouvrir dans le Studio de Morphing & Kelly"
              >
                <Sliders size={12} />
                <span>Studio</span>
              </button>
            )}

            <button
              onClick={(e) => {
                e.stopPropagation();
                onSave();
              }}
              className="flex-1 py-2 px-2.5 rounded-lg text-xs font-semibold text-white transition-opacity hover:opacity-90 flex items-center justify-center gap-1 whitespace-nowrap cursor-pointer"
              style={{ backgroundColor: scenario.color }}
            >
              <Save size={12} />
              <span>Sauvegarder</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
);

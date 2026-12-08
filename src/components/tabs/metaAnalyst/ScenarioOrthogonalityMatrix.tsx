import React, { useState, useMemo } from "react";
import { GitCompare, ArrowRight } from "lucide-react";
import type { PlatinumScenario, ScenarioOverlapMatrix } from "../../../types";

interface ScenarioOrthogonalityMatrixProps {
  scenarios: PlatinumScenario[];
  overlapMatrix?: ScenarioOverlapMatrix;
  selectedScenarioId: string | null;
  onSelectScenario: (id: string) => void;
  onMorphPair?: (sourceId: string, targetId: string) => void;
}

export const ScenarioOrthogonalityMatrix: React.FC<
  ScenarioOrthogonalityMatrixProps
> = ({
  scenarios,
  overlapMatrix,
  selectedScenarioId,
  onSelectScenario,
  onMorphPair,
}) => {
  const [hoveredPair, setHoveredPair] = useState<[number, number] | null>(null);

  const computed = useMemo<ScenarioOverlapMatrix>(() => {
    if (
      overlapMatrix &&
      overlapMatrix.ids.length === scenarios.length &&
      overlapMatrix.jaccardPct.length === scenarios.length
    ) {
      return overlapMatrix;
    }
    const ids = scenarios.map((s) => s.id);
    const names = scenarios.map((s) => s.name);
    const colors = scenarios.map((s) => s.color);
    const jaccardPct: number[][] = [];
    const sharedCounts: number[][] = [];
    for (let i = 0; i < scenarios.length; i++) {
      const setA = new Set(scenarios[i].numbers);
      const jRow: number[] = [];
      const sRow: number[] = [];
      for (let j = 0; j < scenarios.length; j++) {
        const setB = new Set(scenarios[j].numbers);
        let inter = 0;
        setA.forEach((n) => {
          if (setB.has(n)) inter++;
        });
        const union = setA.size + setB.size - inter;
        sRow.push(inter);
        jRow.push(union > 0 ? Math.round((inter / union) * 100) : 0);
      }
      jaccardPct.push(jRow);
      sharedCounts.push(sRow);
    }
    return { ids, names, colors, jaccardPct, sharedCounts };
  }, [scenarios, overlapMatrix]);

  if (scenarios.length < 2) return null;

  const shortName = (name: string) => name.split(" ")[0];

  const hoveredInfo = useMemo(() => {
    if (!hoveredPair) return null;
    const [i, j] = hoveredPair;
    const scenA = scenarios[i];
    const scenB = scenarios[j];
    if (!scenA || !scenB) return null;
    const setB = new Set(scenB.numbers);
    const shared = scenA.numbers.filter((n) => setB.has(n));
    return {
      aName: scenA.name,
      bName: scenB.name,
      aId: scenA.id,
      bId: scenB.id,
      shared,
      jaccard: computed.jaccardPct[i][j],
    };
  }, [hoveredPair, scenarios, computed]);

  const meanOffDiagonalJaccard = useMemo(() => {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < computed.jaccardPct.length; i++) {
      for (let j = i + 1; j < computed.jaccardPct.length; j++) {
        sum += computed.jaccardPct[i][j];
        count++;
      }
    }
    return count > 0 ? Math.round(sum / count) : 0;
  }, [computed]);

  return (
    <div className="bg-slate-950 border border-slate-800 rounded-xl p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold text-cyan-400">
            <GitCompare size={14} />
            <span>Matrice d'Orthogonalité &amp; Recouvrement 6×6</span>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Similarité de Jaccard et boules partagées entre scénarios. Cliquez une
            paire pour interpoler dans le Studio Décisionnel.
          </p>
        </div>

        <div className="flex items-center gap-3 text-xs font-mono tabular-nums text-slate-400 shrink-0">
          <span>
            Recouvrement moyen :{" "}
            <strong className="text-slate-200">{meanOffDiagonalJaccard}%</strong>
          </span>
          <span aria-hidden="true">·</span>
          <span>
            Orthogonalité :{" "}
            <strong className="text-emerald-400">
              {100 - meanOffDiagonalJaccard}%
            </strong>
          </span>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-1 text-xs font-mono tabular-nums">
          <thead>
            <tr>
              <th className="text-left text-[11px] font-medium text-slate-500 px-2 py-1">
                Scénario
              </th>
              {computed.names.map((name, j) => (
                <th
                  key={computed.ids[j]}
                  className="text-center text-[11px] font-semibold text-slate-300 px-2 py-1 whitespace-nowrap"
                >
                  {shortName(name)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {computed.names.map((rowName, i) => {
              const rowSelected = selectedScenarioId === computed.ids[i];
              return (
                <tr key={computed.ids[i]}>
                  <td className="pr-2 py-1 whitespace-nowrap">
                    <button
                      onClick={() => onSelectScenario(computed.ids[i])}
                      className={`text-left text-xs font-semibold transition-colors cursor-pointer flex items-center gap-1.5 ${
                        rowSelected
                          ? "text-white"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      <span
                        className="inline-block w-2 h-2 rounded-sm shrink-0"
                        style={{ backgroundColor: computed.colors[i] }}
                      />
                      <span>{shortName(rowName)}</span>
                    </button>
                  </td>
                  {computed.names.map((_, j) => {
                    const shared = computed.sharedCounts[i][j];
                    const jPct = computed.jaccardPct[i][j];
                    const isDiag = i === j;
                    const intensity = isDiag ? 0 : Math.min(1, jPct / 65);
                    return (
                      <td key={`${i}-${j}`}>
                        <button
                          type="button"
                          onMouseEnter={() => setHoveredPair([i, j])}
                          onMouseLeave={() => setHoveredPair(null)}
                          onClick={() => {
                            if (isDiag) {
                              onSelectScenario(computed.ids[i]);
                            } else if (onMorphPair) {
                              onMorphPair(computed.ids[i], computed.ids[j]);
                            } else {
                              onSelectScenario(computed.ids[j]);
                            }
                          }}
                          className={`w-full py-2 px-2 rounded-md border text-center transition-colors cursor-pointer ${
                            isDiag
                              ? "bg-slate-900/90 border-slate-800 text-slate-500"
                              : "border-slate-800/80 hover:border-cyan-400/60 text-slate-100"
                          }`}
                          style={
                            isDiag
                              ? undefined
                              : {
                                  backgroundColor:
                                    shared === 0
                                      ? "rgba(16, 185, 129, 0.08)"
                                      : `rgba(99, 102, 241, ${(
                                          0.12 +
                                          intensity * 0.42
                                        ).toFixed(2)})`,
                                }
                          }
                          title={
                            isDiag
                              ? `${rowName}`
                              : `${rowName} ↔ ${computed.names[j]} : ${shared}/5 boules (${jPct}%)`
                          }
                        >
                          {isDiag ? (
                            <span>—</span>
                          ) : (
                            <span className="flex flex-col leading-tight">
                              <span className="font-bold">{shared}/5</span>
                              <span className="text-[10px] text-slate-400">
                                {jPct}%
                              </span>
                            </span>
                          )}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Pied d'inspection & Légende discrète */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80 text-xs font-mono text-slate-400">
        {hoveredInfo ? (
          <div className="flex flex-wrap items-center gap-2 text-slate-200">
            <span>
              {hoveredInfo.aName} ↔ {hoveredInfo.bName} :{" "}
              <strong className="text-cyan-300">
                {hoveredInfo.shared.length}/5
              </strong>{" "}
              ({hoveredInfo.jaccard}%)
            </span>
            {hoveredInfo.shared.length > 0 && (
              <span className="text-slate-400">
                · Commun(s) :{" "}
                <strong className="text-slate-200">
                  {hoveredInfo.shared.join(", ")}
                </strong>
              </span>
            )}
            {hoveredInfo.aId !== hoveredInfo.bId && onMorphPair && (
              <span className="text-indigo-400 inline-flex items-center gap-1">
                <ArrowRight size={11} /> Cliquer pour morpher
              </span>
            )}
          </div>
        ) : (
          <span>
            Vert = 0 recouvrement (orthogonalité pure) · Indigo = partage
            croissant
          </span>
        )}
      </div>
    </div>
  );
};

import React, { useMemo } from "react";
import {
  Activity,
  AlertCircle,
  BarChart3,
  Fingerprint,
  Layers,
  Radio,
  RefreshCw,
  Share2,
  ShieldCheck,
  Zap,
  Target,
} from "lucide-react";
import {
  Bar,
  BarChart,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
} from "recharts";
import type { PlatinumResult, PlatinumScenario } from "../../../types";
import { PlatinumStochasticModelCard } from "../../analysis/PlatinumStochasticModelCard";
import { TicketXRay } from "../../TicketXRay";
import { NumberBall } from "../../NumberBall";
import { ScenarioCard } from "./ScenarioCard";
import { ScenarioOrthogonalityMatrix } from "./ScenarioOrthogonalityMatrix";
import { metricHue, regimeTint } from "./metaAnalystHelpers";

interface ScenariosOverviewSectionProps {
  drawName: string;
  result: PlatinumResult | null;
  isInferring: boolean;
  selectedScenarioId: string | null;
  selectedScenario: PlatinumScenario | undefined;
  hoveredIndex: number | null;
  spectrumData: Array<{ n: number; v: number }>;
  spectrumMax: number;
  spectrumMean: number;
  onSetHoveredIndex: (idx: number | null) => void;
  onRunAnalysis: () => void;
  onSelectScenario: (id: string) => void;
  onSaveScenario: (scenario: PlatinumScenario) => void;
  onActivateScenario?: (scenario: PlatinumScenario) => void;
  activeStoreScenarioName?: string | null;
  onExportScenario: (scenario: PlatinumScenario) => void;
  onSwitchToGenome: () => void;
  onMorphPair?: (sourceId: string, targetId: string) => void;
  onInspectBall?: (ball: number) => void;
}

export const ScenariosOverviewSection: React.FC<ScenariosOverviewSectionProps> = ({
  drawName,
  result,
  isInferring,
  selectedScenarioId,
  selectedScenario,
  hoveredIndex,
  spectrumData,
  spectrumMax,
  spectrumMean,
  onSetHoveredIndex,
  onRunAnalysis,
  onSelectScenario,
  onSaveScenario,
  onActivateScenario,
  activeStoreScenarioName,
  onExportScenario,
  onSwitchToGenome,
  onMorphPair,
  onInspectBall,
}) => {
  const markowitzById = useMemo(() => {
    const map = new Map<string, number>();
    result?.markowitzPortfolio?.allocations.forEach((a) => {
      map.set(a.id, a.markowitzWeight * 100);
    });
    return map;
  }, [result]);

  const top10Anchors = useMemo(() => {
    if (result?.consensusTop10 && result.consensusTop10.length > 0) {
      return result.consensusTop10;
    }
    if (!result) return [];
    const entries = Array.from({ length: 90 }, (_, idx) => {
      const n = idx + 1;
      return {
        number: n,
        score: Math.round(result.consensusVector[n] ?? 0),
        inScenarios: result.scenarios
          .filter((s) => s.numbers.includes(n))
          .map((s) => s.id),
      };
    });
    entries.sort((a, b) => b.score - a.score || a.number - b.number);
    return entries.slice(0, 10);
  }, [result]);

  const distinctCoveredCount = useMemo(() => {
    if (!result) return 0;
    return new Set(result.scenarios.flatMap((s) => s.numbers)).size;
  }, [result]);

  return (
    <>
      {!result && !isInferring && (
        <div className="flex flex-col items-center justify-center min-h-[420px] p-8 text-center bg-slate-950 rounded-xl border border-slate-800">
          <div className="p-5 bg-slate-900 rounded-xl mb-6 border border-slate-800">
            <Layers size={48} className="text-indigo-400" />
          </div>
          <h2 className="text-2xl md:text-3xl font-bold text-white tracking-tight mb-3">
            Synthèse Multi-Scénarios Platinum
          </h2>
          <p className="text-slate-400 max-w-md text-sm leading-relaxed mb-5">
            Activez le moteur de fusion tensorielle pour générer un spectre
            unifié sur 90 boules et 6 scénarios stratégiques calibrés pour{" "}
            <strong className="text-slate-200">{drawName}</strong>.
          </p>
          <p className="text-slate-500 max-w-md text-xs leading-relaxed mb-6">
            Vous pouvez également inspecter la séquence génomique dès
            maintenant dans{" "}
            <button
              onClick={onSwitchToGenome}
              className="text-cyan-400 font-semibold underline hover:text-cyan-300 cursor-pointer"
            >
              ADN algorithmique
            </button>
            .
          </p>
          <button
            onClick={onRunAnalysis}
            className="px-7 py-3.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg font-semibold text-xs uppercase tracking-wider transition-colors flex items-center gap-2 cursor-pointer"
          >
            <Zap size={15} />
            <span>Initialiser l'Inférence Platinum</span>
          </button>
        </div>
      )}

      {result && (
        <div className="space-y-6">
          {/* 1. RUBAN DE TÉLÉMÉTRIE PRINCIPAL */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-stretch">
            <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 flex flex-col justify-between">
              <span className="text-xs font-medium text-slate-400 flex items-center justify-between">
                <span>Cohérence Globale</span>
                <ShieldCheck size={14} className="text-emerald-400" />
              </span>
              <div className="mt-2 text-2xl font-mono tabular-nums font-bold text-white flex items-center gap-2">
                <span>{result.coherence}</span>
                <span className="text-xs font-normal text-slate-400">/ 100</span>
                <Activity
                  size={15}
                  style={{ color: metricHue(result.coherence) }}
                />
              </div>
              <span className="text-xs font-mono tabular-nums text-slate-400 mt-1">
                {typeof result.entropy === "number"
                  ? `Entropie H = ${result.entropy.toFixed(4)} bit`
                  : "H = n/d"}
              </span>
            </div>

            <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 flex flex-col justify-between">
              <span className="text-xs font-medium text-slate-400 flex items-center justify-between">
                <span>Régime Kalman EKF</span>
                <span className="text-xs font-mono tabular-nums text-slate-400">
                  {typeof result.regimeProbabilities?.stable === "number"
                    ? `S ${result.regimeProbabilities.stable}%`
                    : "n/d"}
                </span>
              </span>
              <div
                className="mt-2 text-xl font-bold uppercase font-mono"
                style={{ color: regimeTint(result.regimeProbabilities) }}
              >
                {result.regime}
              </div>
              {result.regimeProbabilities && (
                <div className="w-full bg-slate-800 h-1.5 rounded-sm overflow-hidden flex mt-2">
                  <div
                    className="bg-emerald-500 h-full"
                    style={{ width: `${result.regimeProbabilities.stable}%` }}
                    title={`Stable : ${result.regimeProbabilities.stable}%`}
                  />
                  <div
                    className="bg-amber-500 h-full"
                    style={{
                      width: `${result.regimeProbabilities.transition}%`,
                    }}
                    title={`Transition : ${result.regimeProbabilities.transition}%`}
                  />
                  <div
                    className="bg-rose-500 h-full"
                    style={{ width: `${result.regimeProbabilities.chaotic}%` }}
                    title={`Chaotique : ${result.regimeProbabilities.chaotic}%`}
                  />
                </div>
              )}
            </div>

            <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 flex flex-col justify-between">
              <span className="text-xs font-medium text-slate-400 flex items-center justify-between">
                <span>Couverture Portefeuille</span>
                <Target size={14} className="text-cyan-400" />
              </span>
              <div className="mt-2 text-2xl font-mono tabular-nums font-bold text-cyan-300">
                {distinctCoveredCount}
                <span className="text-xs font-normal text-slate-400 ml-1">
                  / 90 boules
                </span>
              </div>
              <span className="text-xs font-mono text-slate-400 mt-1 truncate">
                {activeStoreScenarioName
                  ? `● Actif : ${activeStoreScenarioName}`
                  : "○ Aucune sélection promue"}
              </span>
            </div>

            <button
              onClick={onRunAnalysis}
              className="bg-indigo-600 hover:bg-indigo-500 rounded-xl p-4 flex flex-col items-center justify-center text-white transition-colors group cursor-pointer"
            >
              <RefreshCw
                size={18}
                className="mb-1.5 group-hover:rotate-180 transition-transform duration-300"
              />
              <span className="text-xs font-bold uppercase tracking-wider">
                Re-Scan Déterministe
              </span>
              {result.appliedOptions && (
                <span className="text-[11px] font-mono text-indigo-100/80 mt-0.5 tabular-nums">
                  N = {result.appliedOptions.temporalDepth} · φ ={" "}
                  {result.appliedOptions.phaseFrequency.toFixed(1)}
                </span>
              )}
            </button>
          </div>

          {/* 2. HYPER-SPECTRE HARMONIQUE + TOP-10 CONSENSUS ANCHORS */}
          <div className="bg-slate-950 p-5 sm:p-6 rounded-xl border border-slate-800 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold text-indigo-400 flex items-center gap-1.5">
                  <BarChart3 size={14} />
                  <span>
                    Hyper-Spectre Harmonique (Densité Relative 1–90)
                  </span>
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Les barres colorées indiquent les 5 boules du scénario
                  sélectionné ({selectedScenario?.name || "Alpha"}).
                </p>
              </div>
              {hoveredIndex !== null && (
                <div className="text-xs font-mono tabular-nums text-slate-200 bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-lg">
                  Boule {hoveredIndex} · Densité{" "}
                  <strong
                    style={{
                      color: metricHue(
                        spectrumData[hoveredIndex - 1]?.v ?? 0
                      ),
                    }}
                  >
                    {spectrumData[hoveredIndex - 1]?.v ?? "n/d"} / 100
                  </strong>
                </div>
              )}
            </div>

            <div className="h-56 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={spectrumData}
                  onMouseMove={(e) => {
                    if (typeof e.activeTooltipIndex === "number") {
                      onSetHoveredIndex(e.activeTooltipIndex + 1);
                    }
                  }}
                  onMouseLeave={() => onSetHoveredIndex(null)}
                >
                  <Tooltip
                    formatter={(val: number) => [`${val} / 100`, "Densité"]}
                    labelFormatter={(label) => `Boule ${Number(label) + 1}`}
                    contentStyle={{
                      backgroundColor: "#0f172a",
                      borderColor: "#334155",
                      fontSize: "12px",
                    }}
                  />
                  <Bar dataKey="v" radius={[2, 2, 0, 0]} animationDuration={600}>
                    {spectrumData.map((entry, index) => (
                      <Cell
                        key={`cell-${index}`}
                        fill={
                          selectedScenario?.numbers.includes(entry.n)
                            ? selectedScenario.color
                            : "#818cf8"
                        }
                        fillOpacity={0.25 + 0.75 * (entry.v / spectrumMax)}
                      />
                    ))}
                  </Bar>
                  <ReferenceLine
                    y={spectrumMean}
                    stroke="#475569"
                    strokeDasharray="3 3"
                    label={{
                      value: `moy. ${spectrumMean.toFixed(1)}`,
                      position: "insideTopRight",
                      fill: "#94a3b8",
                      fontSize: 10,
                    }}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-500 px-1">
              <span>1</span>
              <span>10</span>
              <span>20</span>
              <span>30</span>
              <span>40</span>
              <span>50</span>
              <span>60</span>
              <span>70</span>
              <span>80</span>
              <span>90</span>
            </div>

            {/* Top-10 Consensus Anchors */}
            {top10Anchors.length > 0 && (
              <div className="pt-4 border-t border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span className="font-semibold text-slate-300">
                    Top-10 Consensus Vectoriel &amp; Présence Multi-Scénarios
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">
                    Cliquez une boule pour inspecter sa signature
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-10 gap-2">
                  {top10Anchors.map((item) => {
                    const inSelected = selectedScenario?.numbers.includes(
                      item.number
                    );
                    return (
                      <button
                        type="button"
                        key={item.number}
                        onClick={() => onInspectBall?.(item.number)}
                        className={`p-2 rounded-lg border text-center transition-colors cursor-pointer flex flex-col items-center gap-1 ${
                          inSelected
                            ? "bg-slate-900 border-indigo-400/70"
                            : "bg-slate-900/50 border-slate-800 hover:border-slate-700"
                        }`}
                        title={`Boule ${item.number} · Score ${item.score}/100 · Présente dans ${item.inScenarios.length} scénario(s)`}
                      >
                        <NumberBall
                          number={item.number}
                          size="xs"
                          isAttractor={inSelected}
                        />
                        <span className="text-[11px] font-mono tabular-nums text-slate-200 font-bold">
                          {item.score}
                        </span>
                        <span className="text-[10px] font-mono tabular-nums text-cyan-400">
                          {item.inScenarios.length}/6 sc.
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* 3. MODÈLES STOCHASTIQUES (MARKOWITZ / HAWKES 2D / KALMAN EKF) */}
          <PlatinumStochasticModelCard
            markowitz={result.markowitzPortfolio}
            kalman={result.kalmanRegimeState}
            hawkes={result.spatioTemporalHawkes}
            selectedScenarioId={selectedScenarioId}
            onSelectScenarioId={onSelectScenario}
          />

          {/* 4. LES 6 SCÉNARIOS STRATÉGIQUES */}
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <Radio className="text-indigo-400" size={18} />
                <div>
                  <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                    6 Scénarios Stratégiques Platinum
                  </h3>
                  <p className="text-xs text-slate-400">
                    Combinaisons optimisées sur le profil spectral et structurel
                    pour {drawName}.
                  </p>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 items-stretch">
              {result.scenarios.map((scenario) => (
                <ScenarioCard
                  key={scenario.id}
                  scenario={scenario}
                  markowitzWeightPct={markowitzById.get(scenario.id)}
                  isSelected={selectedScenarioId === scenario.id}
                  isActiveInStore={Boolean(
                    activeStoreScenarioName &&
                      activeStoreScenarioName === `Platinum ${scenario.name}`
                  )}
                  onClick={() => onSelectScenario(scenario.id)}
                  onSave={() => onSaveScenario(scenario)}
                  onActivate={
                    onActivateScenario
                      ? () => onActivateScenario(scenario)
                      : undefined
                  }
                  onSendToMorph={
                    onMorphPair
                      ? () => {
                          const alt =
                            result.scenarios.find(
                              (other) => other.id !== scenario.id
                            ) || scenario;
                          onMorphPair(scenario.id, alt.id);
                        }
                      : undefined
                  }
                />
              ))}
            </div>
          </div>

          {/* 5. MATRICE D'ORTHOGONALITÉ 6×6 */}
          <ScenarioOrthogonalityMatrix
            scenarios={result.scenarios}
            overlapMatrix={result.scenarioOverlapMatrix}
            selectedScenarioId={selectedScenarioId}
            onSelectScenario={onSelectScenario}
            onMorphPair={onMorphPair}
          />

          {/* 6. RAYON-X APPROFONDI DU SCÉNARIO SÉLECTIONNÉ */}
          {selectedScenario && (
            <div
              id={`scenario-xray-${selectedScenario.id}`}
              className="bg-slate-950 rounded-xl p-5 sm:p-6 border border-slate-800 space-y-5"
            >
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div className="flex items-center gap-2.5">
                  <Fingerprint className="text-indigo-400" size={18} />
                  <h4 className="text-sm font-bold text-white uppercase tracking-wider">
                    Rayon-X : {selectedScenario.name}
                  </h4>
                </div>
                <button
                  onClick={() => onExportScenario(selectedScenario)}
                  data-html2canvas-ignore
                  className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 rounded-lg font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Share2 size={13} />
                  <span>Exporter PNG</span>
                </button>
              </div>

              <TicketXRay
                numbers={selectedScenario.numbers}
                score={selectedScenario.relativeIndex}
                showTitle={false}
              />

              <div className="flex items-start gap-2.5 p-3.5 bg-slate-900/70 rounded-lg border border-slate-800 text-xs text-slate-400">
                <AlertCircle
                  size={15}
                  className="text-indigo-400 shrink-0 mt-0.5"
                />
                <p className="leading-relaxed">
                  Scénario optimisé pour un régime{" "}
                  <strong className="text-slate-200">{result.regime}</strong> ·
                  Cohérence{" "}
                  <strong className="text-slate-200">{result.coherence}/100</strong>{" "}
                  · Un tirage équitable 5/90 demeure équiprobable quel que soit
                  l'algorithme.
                </p>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
};

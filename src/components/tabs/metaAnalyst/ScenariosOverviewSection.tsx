import React from "react";
import {
  Activity,
  AlertCircle,
  BarChart3,
  Dna,
  Fingerprint,
  Layers,
  Radio,
  RefreshCw,
  Share2,
  ShieldCheck,
  Zap,
} from "lucide-react";
import {
  Bar,
  BarChart,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
} from "recharts";
import { AnimatePresence, motion } from "framer-motion";
import type { DrawResult, PlatinumResult, PlatinumScenario, Prediction } from "../../../types";
import type { ActiveGenomicProfile } from "../../../shared/genomic.types";
import { ACTIVE_ALGO_COUNT, type AlgoKey, type ScoreBreakdown } from "../../../shared/prediction.types";
import { PlatinumStochasticModelCard } from "../../analysis/PlatinumStochasticModelCard";
import { TicketXRay } from "../../TicketXRay";
import { BallGeneTraceabilityDeck } from "../../prediction/BallGeneTraceabilityDeck";
import { ScenarioCard } from "./ScenarioCard";
import { metricHue, regimeTint } from "./metaAnalystHelpers";

interface ScenariosOverviewSectionProps {
  drawName: string;
  history: DrawResult[];
  activeGenomicProfile?: ActiveGenomicProfile | null;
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
  onExportScenario: (scenario: PlatinumScenario) => void;
  onSwitchToGenome: () => void;
}

export const ScenariosOverviewSection: React.FC<ScenariosOverviewSectionProps> = ({
  drawName,
  history,
  activeGenomicProfile,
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
  onExportScenario,
  onSwitchToGenome,
}) => {
  const scenarioPredictionProxy = React.useMemo<Prediction | null>(() => {
    if (!result || !selectedScenario) return null;
    const breakdown: Record<number, ScoreBreakdown> = {};
    const channels = Object.entries(result.channelScores ?? {}) as [AlgoKey, number[]][];
    if (channels.length > 0) {
      (selectedScenario.numbers || []).forEach((num) => {
        const entry: ScoreBreakdown = {};
        channels.forEach(([key, values]) => {
          const v = values?.[num];
          if (typeof v === "number" && Number.isFinite(v)) {
            entry[key] = Number(v.toFixed(2));
          }
        });
        breakdown[num] = entry;
      });
    }
    return {
      drawName,
      suggestedNumbers: selectedScenario.numbers,
      candidates: [],
      confidence: result.confidence,
      analysis: selectedScenario.description,
      breakdown,
      genomicProfileSignature: activeGenomicProfile?.sequenceSignature,
      scenarioName: selectedScenario.name,
      timestamp: result.timestamp || Date.now(),
    };
  }, [result, selectedScenario, drawName, activeGenomicProfile]);
  return (
    <>
      {!result && !isInferring && (
        <div className="flex flex-col items-center justify-center min-h-[480px] p-8 text-center bg-slate-900/50 rounded-3xl border border-white/5">
          <div className="p-6 bg-slate-900 rounded-full shadow-2xl mb-8 border border-white/5">
            <Layers size={64} className="text-indigo-400" />
          </div>
          <h2 className="text-3xl md:text-5xl font-black text-white tracking-tighter mb-4">
            Nexus <span className="text-indigo-500">Platinum</span>
          </h2>
          <p className="text-slate-400 max-w-md text-sm font-medium leading-relaxed mb-6">
            Activez le moteur de fusion tensorielle pour générer un spectre de probabilité
            unifié à partir de tous les modèles disponibles.
          </p>
          <p className="text-slate-500 max-w-md text-xs leading-relaxed mb-8">
            Astuce : Vous pouvez explorer l'autopsie génomique et le radar des {ACTIVE_ALGO_COUNT} gènes
            dès maintenant dans l'onglet{" "}
            <button
              onClick={onSwitchToGenome}
              className="text-violet-400 font-bold underline hover:text-violet-300"
            >
              Génome &amp; Radar ADN
            </button>
            , sans attendre l'inférence.
          </p>
          <button
            onClick={onRunAnalysis}
            className="px-10 py-5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-2xl font-black text-xs uppercase tracking-[0.2em] shadow-xl shadow-indigo-600/20 transition-all active:scale-95 flex items-center gap-3 group"
          >
            <Zap
              size={18}
              className="group-hover:text-yellow-300 transition-colors"
            />{" "}
            Initialiser le Système
          </button>
        </div>
      )}

      {result && (
        <div className="space-y-6">
          {/* MISSION CONTROL HEADER */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="bg-slate-900 p-4 rounded-3xl border border-white/5 flex flex-col justify-between">
              <span className="text-xs font-black text-slate-500 uppercase tracking-widest flex items-center justify-between">
                <span>Cohérence</span>
                <ShieldCheck size={14} className="text-emerald-400" />
              </span>
              <div className="mt-2 text-2xl font-black text-white flex items-center gap-2">
                {result.coherence}
                <Activity size={16} style={{ color: metricHue(result.coherence) }} />
              </div>
              <span className="text-[9px] font-mono text-slate-500 mt-1">
                {typeof result.entropy === "number"
                  ? `H = ${result.entropy.toFixed(3)} bit/sym`
                  : "H = n/d"}
              </span>
            </div>

            <div className="bg-slate-900 p-4 rounded-3xl border border-white/5 flex flex-col justify-between">
              <span className="text-xs font-black text-slate-500 uppercase tracking-widest flex items-center justify-between">
                <span>ADN Algorithmique Actif</span>
                <Dna size={14} className="text-violet-400" />
              </span>
              <div className="mt-2 text-2xl font-black text-violet-400 flex items-baseline gap-1">
                {typeof result.dnaSieveInfo?.dnaConcordanceMean === "number"
                  ? result.dnaSieveInfo.dnaConcordanceMean
                  : "n/d"}
                {typeof result.dnaSieveInfo?.dnaConcordanceMean === "number" && (
                  <span className="text-[9px] font-mono text-slate-500 uppercase tracking-wider">
                    indice
                  </span>
                )}
              </div>
              <span className="text-[9px] font-mono text-slate-400 mt-1 truncate">
                Dominants :{" "}
                {result.dnaSieveInfo?.dominantAlgos?.length
                  ? result.dnaSieveInfo.dominantAlgos.slice(0, 2).join(" • ")
                  : `${ACTIVE_ALGO_COUNT} gènes actifs`}
              </span>
            </div>

            <div className="bg-slate-900 p-4 rounded-3xl border border-white/5 flex flex-col justify-between">
              <span className="text-xs font-black text-slate-500 uppercase tracking-widest flex items-center justify-between">
                <span>Régime</span>
                <span className="text-[9px] font-mono text-slate-400">
                  {typeof result.regimeProbabilities?.stable === "number"
                    ? `${result.regimeProbabilities.stable}% S`
                    : "n/d"}
                </span>
              </span>
              <div
                className="mt-2 text-xl font-black uppercase"
                style={{ color: regimeTint(result.regimeProbabilities) }}
              >
                {result.regime}
              </div>
              {result.regimeProbabilities && (
                <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden flex mt-2">
                  <div
                    className="bg-emerald-500 h-full"
                    style={{ width: `${result.regimeProbabilities.stable}%` }}
                    title={`Stable: ${result.regimeProbabilities.stable}%`}
                  />
                  <div
                    className="bg-amber-500 h-full"
                    style={{ width: `${result.regimeProbabilities.transition}%` }}
                    title={`Transition: ${result.regimeProbabilities.transition}%`}
                  />
                  <div
                    className="bg-rose-500 h-full"
                    style={{ width: `${result.regimeProbabilities.chaotic}%` }}
                    title={`Chaotique: ${result.regimeProbabilities.chaotic}%`}
                  />
                </div>
              )}
            </div>

            <button
              onClick={onRunAnalysis}
              className="bg-indigo-600 hover:bg-indigo-500 rounded-3xl p-4 flex flex-col items-center justify-center text-white transition-colors group shadow-lg shadow-indigo-600/20 active:scale-95"
            >
              <RefreshCw
                size={20}
                className="mb-1 group-hover:rotate-180 transition-transform duration-300"
              />
              <span className="text-xs font-black uppercase tracking-widest">
                Re-Scan Déterministe
              </span>
            </button>
          </div>

          {/* HYPER-SPECTRUM CHART */}
          <div className="bg-slate-900/40 backdrop-blur-xl p-8 md:p-10 rounded-[2rem] border border-slate-850 shadow-2xl relative overflow-hidden group">
            <div className="flex justify-between items-center mb-8 px-2">
              <div>
                <h3 className="text-[10px] font-black text-indigo-400 uppercase tracking-[0.2em] mb-2 flex items-center gap-2">
                  <BarChart3 className="text-indigo-400" size={12} /> Densité Relative
                  (100 = numéro le mieux classé)
                </h3>
                <span className="text-2xl sm:text-3xl font-black text-white tracking-tighter">
                  Hyper-Spectre Harmonique
                </span>
              </div>
              {hoveredIndex !== null && (
                <div className="flex items-center gap-2.5 bg-indigo-500/10 px-4 py-1.5 rounded-full border border-indigo-500/20 shadow-inner animate-fade-in">
                  <span className="text-[10px] font-bold text-indigo-300 uppercase tracking-wider">
                    Numéro {hoveredIndex}
                  </span>
                  <span
                    className="text-sm font-black"
                    style={{ color: metricHue(spectrumData[hoveredIndex - 1]?.v ?? 0) }}
                  >
                    {spectrumData[hoveredIndex - 1]?.v ?? "n/d"}
                  </span>
                </div>
              )}
            </div>

            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={spectrumData}
                  onMouseMove={(e) => {
                    if (e.activeTooltipIndex !== undefined) {
                      onSetHoveredIndex(e.activeTooltipIndex + 1);
                    }
                  }}
                  onMouseLeave={() => onSetHoveredIndex(null)}
                >
                  <defs>
                    <linearGradient id="spectrumBar" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#818cf8" />
                      <stop offset="100%" stopColor="#4f46e5" stopOpacity={0.4} />
                    </linearGradient>
                  </defs>
                  <Tooltip />
                  <Bar dataKey="v" radius={[2, 2, 0, 0]} animationDuration={1500}>
                    {spectrumData.map((entry, index) => (
                      <Cell
                        key={`cell-${index}`}
                        fill={
                          selectedScenario?.numbers.includes(entry.n)
                            ? selectedScenario.color
                            : "#818cf8"
                        }
                        fillOpacity={0.25 + 0.75 * (entry.v / spectrumMax)}
                        className="transition-all duration-300"
                      />
                    ))}
                  </Bar>
                  <ReferenceLine
                    y={spectrumMean}
                    stroke="#475569"
                    strokeDasharray="3 3"
                    label={{
                      value: `moyenne ${spectrumMean.toFixed(1)}`,
                      position: "insideTopRight",
                      fill: "#64748b",
                      fontSize: 10,
                    }}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>

            <div className="flex justify-between text-xs font-mono text-slate-600 px-1 mt-2">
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
          </div>

          {/* STOCHASTIC MODELS */}
          <PlatinumStochasticModelCard
            markowitz={result.markowitzPortfolio}
            kalman={result.kalmanRegimeState}
            hawkes={result.spatioTemporalHawkes}
            selectedScenarioId={selectedScenarioId}
            onSelectScenarioId={onSelectScenario}
          />

          {/* SCENARIOS SECTION */}
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Radio className="text-indigo-400" size={22} />
                <div>
                  <h3 className="text-base font-black text-white uppercase tracking-wider">
                    6 Scénarios Stratégiques Platinum
                  </h3>
                  <p className="text-xs text-slate-400">
                    Vecteurs d'inférence pondérés pour le tirage {drawName}. Sélectionnez
                    un scénario pour rayon-X ou morphing.
                  </p>
                </div>
              </div>
              <div className="text-right font-mono text-[11px] text-slate-300 bg-slate-900/70 border border-slate-800 rounded-xl px-3 py-1.5 shrink-0">
                Couverture portefeuille :{" "}
                <strong className="text-cyan-300">
                  {new Set(result.scenarios.flatMap((s) => s.numbers)).size}/90
                </strong>{" "}
                boules distinctes
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {result.scenarios.map((scenario) => (
                <ScenarioCard
                  key={scenario.id}
                  scenario={scenario}
                  isSelected={selectedScenarioId === scenario.id}
                  onClick={() => onSelectScenario(scenario.id)}
                  onSave={() => onSaveScenario(scenario)}
                />
              ))}
            </div>
          </div>

          {/* DEEP INSPECTION */}
          <AnimatePresence>
            {selectedScenario && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                className="overflow-hidden"
              >
                <div
                  id={`scenario-xray-${selectedScenario.id}`}
                  className="bg-white dark:bg-slate-900 rounded-[2rem] p-8 md:p-10 border border-slate-200/60 dark:border-slate-800 shadow-xl shadow-slate-200/20 dark:shadow-none relative"
                >
                  <div className="flex items-center justify-between mb-6">
                    <div className="flex items-center gap-3">
                      <Fingerprint className="text-slate-400" size={20} />
                      <h4 className="text-sm font-black text-slate-800 dark:text-white uppercase tracking-widest">
                        Rayon-X : {selectedScenario.name}
                      </h4>
                    </div>
                    <button
                      onClick={() => onExportScenario(selectedScenario)}
                      data-html2canvas-ignore
                      className="px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-600 dark:text-slate-300 rounded-xl font-black text-[10px] uppercase tracking-widest flex items-center gap-2 transition-colors"
                    >
                      <Share2 size={14} /> Exporter
                    </button>
                  </div>

                  <TicketXRay
                    numbers={selectedScenario.numbers}
                    score={selectedScenario.relativeIndex}
                    showTitle={false}
                  />

                  {scenarioPredictionProxy && (
                    <div className="mt-6">
                      <BallGeneTraceabilityDeck
                        prediction={scenarioPredictionProxy}
                        drawName={drawName}
                        history={history}
                        numbersOverride={selectedScenario.numbers}
                        title={`Traçabilité Génique · ${selectedScenario.name}`}
                        compact
                      />
                    </div>
                  )}

                  <div className="mt-6 flex items-start gap-3 p-4 bg-slate-50 dark:bg-slate-900 rounded-2xl border border-slate-100 dark:border-slate-800">
                    <AlertCircle
                      size={16}
                      className="text-indigo-500 shrink-0 mt-0.5"
                    />
                    <p className="text-[10px] text-slate-500 font-medium leading-relaxed">
                      Ce scénario est optimisé pour un régime{" "}
                      <strong>{result.regime}</strong>. Indice de cohérence globale :{" "}
                      <strong>{result.coherence}</strong> / 100 (entropie inverse du
                      vecteur de consensus). Un tirage équitable reste équiprobable quel
                      que soit le scénario.
                    </p>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}
    </>
  );
};

import React from "react";
import {
  Activity,
  CheckCircle2,
  Cpu,
  History,
  RefreshCw,
  Sliders,
  Zap,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import type { PlatinumAutoCalibrationReport } from "../../../services/metaAnalystService";
import type { PlatinumUserOptions } from "../../../types";
import { audioEngine } from "../../../utils/audioEngine";
import {
  BacktestResultsState,
  BacktestVerdictSummary,
  NEUTRAL_FDR_TOLERANCE,
  NULL_EXPECTED_HITS,
  NULL_PROB_AT_LEAST_2,
} from "./metaAnalystHelpers";

interface MetaBacktestCalibrationSectionProps {
  regimePivot: number;
  forensicGain: number;
  phaseFrequency: number;
  shannonEntropyFilter: boolean;
  walkForwardSteps: number;
  isBacktesting: boolean;
  isAutoCalibrating: boolean;
  backtestResults: BacktestResultsState | null;
  backtestVerdict: BacktestVerdictSummary | null;
  autoCalReport: PlatinumAutoCalibrationReport | null;
  onChangeRegimePivot: (val: number) => void;
  onChangeForensicGain: (val: number) => void;
  onChangePhaseFrequency: (val: number) => void;
  onToggleShannonFilter: () => void;
  onChangeWalkForwardSteps: (steps: number) => void;
  onResetDefaults: () => void;
  onRunAutoCalibrate: () => void;
  onApplyCandidateOptions: (opts: PlatinumUserOptions, label: string) => void;
  onRunBacktest: () => void;
  onRunAnalysis: () => void;
  onClearBacktest: () => void;
}

const WINDOW_OPTIONS = [5, 8, 12, 16];

export const MetaBacktestCalibrationSection: React.FC<
  MetaBacktestCalibrationSectionProps
> = ({
  regimePivot,
  forensicGain,
  phaseFrequency,
  shannonEntropyFilter,
  walkForwardSteps,
  isBacktesting,
  isAutoCalibrating,
  backtestResults,
  backtestVerdict,
  autoCalReport,
  onChangeRegimePivot,
  onChangeForensicGain,
  onChangePhaseFrequency,
  onToggleShannonFilter,
  onChangeWalkForwardSteps,
  onResetDefaults,
  onRunAutoCalibrate,
  onApplyCandidateOptions,
  onRunBacktest,
  onRunAnalysis,
  onClearBacktest,
}) => {
  return (
    <div className="space-y-6">
      <div
        id="platinum-calibration-panel"
        className="bg-slate-950 rounded-xl p-5 sm:p-6 border border-slate-800 space-y-6"
      >
        {/* Header & Actions */}
        <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 border-b border-slate-800 pb-4">
          <div>
            <h3 className="text-sm font-bold text-white uppercase tracking-wider flex items-center gap-2">
              <Sliders size={15} className="text-amber-400" />
              <span>Calibration Continue &amp; Walk-Forward OOS</span>
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              Ajustez les hyperparamètres persistés pour ce tirage, évaluez
              hors-échantillon sans fuite temporelle ou lancez l'auto-calibrateur
              OOS.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 rounded-lg p-1 text-xs font-mono">
              <span className="text-slate-400 px-2">Pas OOS :</span>
              {WINDOW_OPTIONS.map((step) => (
                <button
                  key={step}
                  type="button"
                  onClick={() => {
                    audioEngine.play("click");
                    onChangeWalkForwardSteps(step);
                  }}
                  className={`px-2 py-1 rounded-md transition-colors cursor-pointer ${
                    walkForwardSteps === step
                      ? "bg-indigo-600 text-white font-bold"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {step}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={onResetDefaults}
              className="px-3 py-2 bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-700 text-xs font-medium rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              title="Revenir aux valeurs canoniques par défaut"
            >
              <RotateCcw size={12} />
              <span>Défauts</span>
            </button>

            <button
              type="button"
              onClick={onRunAutoCalibrate}
              disabled={isAutoCalibrating || isBacktesting}
              className="px-3.5 py-2 bg-cyan-600/20 hover:bg-cyan-600/30 text-cyan-200 border border-cyan-500/40 text-xs font-semibold rounded-lg transition-colors disabled:opacity-50 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              {isAutoCalibrating ? (
                <>
                  <RefreshCw size={12} className="animate-spin" />
                  <span>Auto-Calibration...</span>
                </>
              ) : (
                <>
                  <Sparkles size={12} />
                  <span>Auto-Calibrer OOS</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onRunBacktest}
              disabled={isBacktesting || isAutoCalibrating}
              className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 text-xs font-semibold rounded-lg transition-colors disabled:opacity-50 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              {isBacktesting ? (
                <>
                  <RefreshCw size={12} className="animate-spin" />
                  <span>Walk-Forward...</span>
                </>
              ) : (
                <>
                  <History size={12} className="text-amber-400" />
                  <span>Walk-Forward ({walkForwardSteps}T)</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onRunAnalysis}
              className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Zap size={12} />
              <span>Appliquer &amp; Re-Scanner</span>
            </button>
          </div>
        </div>

        {/* Sliders Hyperparamètres */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex justify-between items-center text-xs font-medium">
                <span className="text-slate-300 flex items-center gap-1.5">
                  <Cpu size={13} className="text-indigo-400" /> Seuil Pivot de
                  Régime (EKF)
                </span>
                <span className="text-indigo-300 font-mono tabular-nums font-bold">
                  {regimePivot.toFixed(2)}
                </span>
              </div>
              <input
                type="range"
                min="0.60"
                max="0.95"
                step="0.01"
                value={regimePivot}
                onChange={(e) => onChangeRegimePivot(Number(e.target.value))}
                className="w-full accent-indigo-500 bg-slate-800 h-1.5 rounded-lg cursor-pointer"
              />
              <p className="text-[11px] text-slate-500 leading-normal">
                Point d'inflexion logistique entre régimes ordonnés et
                turbulents dans le filtre de Kalman.
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between items-center text-xs font-medium">
                <span className="text-slate-300 flex items-center gap-1.5">
                  <History size={13} className="text-cyan-400" /> Gain Rétroactif
                  Forensic (Epsilon)
                </span>
                <span className="text-cyan-300 font-mono tabular-nums font-bold">
                  {forensicGain.toFixed(1)}×
                </span>
              </div>
              <input
                type="range"
                min="0.1"
                max="3.0"
                step="0.1"
                value={forensicGain}
                onChange={(e) => onChangeForensicGain(Number(e.target.value))}
                className="w-full accent-cyan-500 bg-slate-800 h-1.5 rounded-lg cursor-pointer"
              />
              <p className="text-[11px] text-slate-500 leading-normal">
                Amplification causale des dérives d'algorithmes mesurées sur les
                autopsies antérieures du tirage.
              </p>
            </div>
          </div>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex justify-between items-center text-xs font-medium">
                <span className="text-slate-300 flex items-center gap-1.5">
                  <Activity size={13} className="text-rose-400" /> Phase
                  Trigonométrique (Beta &amp; Orthogonalité)
                </span>
                <span className="text-rose-300 font-mono tabular-nums font-bold">
                  {phaseFrequency.toFixed(1)} rad
                </span>
              </div>
              <input
                type="range"
                min="0.2"
                max="2.0"
                step="0.1"
                value={phaseFrequency}
                onChange={(e) => onChangePhaseFrequency(Number(e.target.value))}
                className="w-full accent-rose-500 bg-slate-800 h-1.5 rounded-lg cursor-pointer"
              />
              <p className="text-[11px] text-slate-500 leading-normal">
                Répulsion inter-scénarios et fréquence d'enveloppe orbitale
                (période 18 tirages).
              </p>
            </div>

            <div className="flex items-center justify-between p-3.5 bg-slate-900/70 rounded-lg border border-slate-800">
              <div>
                <span className="text-xs font-semibold text-slate-200 block">
                  Filtre Différentiable de Shannon
                </span>
                <span className="text-[11px] text-slate-400 mt-0.5 block leading-normal">
                  Amortit continûment par sigmoïde les signaux sous la moyenne
                  du consensus.
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  audioEngine.play("click");
                  onToggleShannonFilter();
                }}
                aria-pressed={shannonEntropyFilter}
                className={`px-3 py-1.5 rounded-md text-xs font-mono font-semibold border transition-colors cursor-pointer shrink-0 ${
                  shannonEntropyFilter
                    ? "bg-indigo-600 border-indigo-400 text-white"
                    : "bg-slate-950 border-slate-700 text-slate-400 hover:text-slate-200"
                }`}
              >
                {shannonEntropyFilter ? "● Actif" : "○ Neutre"}
              </button>
            </div>
          </div>
        </div>

        {/* RÉSULTATS AUTO-CALIBRATION OOS */}
        {autoCalReport && (
          <div className="bg-slate-900/70 rounded-xl p-4 sm:p-5 border border-cyan-500/30 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
              <div>
                <div className="text-xs font-bold text-cyan-400">
                  Comparatif Multi-Profils Auto-Calibration OOS (
                  {autoCalReport.foldsEvaluated} plis causaux)
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Meilleur profil détecté :{" "}
                  <strong className="text-white">
                    {autoCalReport.bestCandidate.label}
                  </strong>{" "}
                  (Brier Skill{" "}
                  <span className="font-mono">
                    {autoCalReport.bestCandidate.brierSkillPct >= 0 ? "+" : ""}
                    {autoCalReport.bestCandidate.brierSkillPct.toFixed(2)}%
                  </span>
                  )
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  onApplyCandidateOptions(
                    autoCalReport.bestCandidate.options,
                    autoCalReport.bestCandidate.label
                  )
                }
                className="px-3 py-1.5 bg-cyan-600 hover:bg-cyan-500 text-white rounded-md text-xs font-semibold cursor-pointer"
              >
                Appliquer le Profil Gagnant
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs font-mono tabular-nums text-left">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800">
                    <th className="py-2 pr-3">Profil</th>
                    <th className="py-2 px-2">Paramètres</th>
                    <th className="py-2 px-2 text-right">Brier OOS</th>
                    <th className="py-2 px-2 text-right">Skill %</th>
                    <th className="py-2 px-2 text-right">Top-5 Moy.</th>
                    <th className="py-2 px-2 text-right">Couv. ≥2</th>
                    <th className="py-2 pl-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {autoCalReport.candidates.map((cand, i) => (
                    <tr
                      key={`${cand.label}-${i}`}
                      className={i === 0 ? "bg-cyan-950/20" : ""}
                    >
                      <td className="py-2 pr-3 font-sans font-semibold text-slate-200">
                        {i === 0 ? "▲ " : ""}
                        {cand.label}
                      </td>
                      <td className="py-2 px-2 text-slate-400">
                        p={cand.options.regimePivot.toFixed(2)} · g=
                        {cand.options.forensicGain.toFixed(1)} · φ=
                        {cand.options.phaseFrequency.toFixed(1)} ·{" "}
                        {cand.options.shannonEntropyFilter ? "Sh:ON" : "Sh:OFF"}
                      </td>
                      <td className="py-2 px-2 text-right text-slate-200">
                        {cand.brierScore.toFixed(5)}
                      </td>
                      <td
                        className={`py-2 px-2 text-right font-semibold ${
                          cand.brierSkillPct > 0
                            ? "text-emerald-400"
                            : "text-slate-400"
                        }`}
                      >
                        {cand.brierSkillPct >= 0 ? "+" : ""}
                        {cand.brierSkillPct.toFixed(2)}%
                      </td>
                      <td className="py-2 px-2 text-right text-slate-200">
                        {cand.consensusMeanHits.toFixed(2)}/5
                      </td>
                      <td className="py-2 px-2 text-right text-indigo-300">
                        {cand.portfolioGe2Rate.toFixed(1)}%
                      </td>
                      <td className="py-2 pl-2 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            onApplyCandidateOptions(cand.options, cand.label)
                          }
                          className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded text-[11px] cursor-pointer"
                        >
                          Appliquer
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TABLEAU DE BORD WALK-FORWARD OOS */}
        {backtestResults && (
          <div className="bg-slate-900/70 rounded-xl p-5 border border-slate-800 space-y-5">
            <div className="flex justify-between items-center border-b border-slate-800 pb-3">
              <div>
                <h4 className="text-xs font-bold text-indigo-400 uppercase tracking-wider flex items-center gap-1.5">
                  <CheckCircle2 size={13} />
                  <span>
                    Audit Walk-Forward OOS ({backtestResults.trials} tirages
                    causaux)
                  </span>
                </h4>
                <p className="text-xs text-slate-400 mt-0.5">
                  Historique strictement antérieur à chaque tirage cible (aucune
                  fuite temporelle).
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  audioEngine.play("click");
                  onClearBacktest();
                }}
                className="text-slate-400 hover:text-slate-200 text-xs font-mono cursor-pointer"
              >
                Effacer
              </button>
            </div>

            {/* 4 KPIs globaux : Brier, Consensus Top-5, Couverture Portefeuille, Diversité */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 font-mono tabular-nums">
              <div className="bg-slate-950 border border-slate-800 rounded-lg p-3">
                <span className="text-[11px] text-slate-400 block">
                  Score Brier Probabiliste
                </span>
                <span className="text-base font-bold text-white">
                  {backtestResults.brierScore.toFixed(5)}
                </span>
                <span
                  className={`text-[11px] block ${
                    backtestResults.brierSkillPct > 0
                      ? "text-emerald-400"
                      : "text-slate-400"
                  }`}
                >
                  Skill {backtestResults.brierSkillPct >= 0 ? "+" : ""}
                  {backtestResults.brierSkillPct.toFixed(2)}% vs H₀ (
                  {backtestResults.nullBrierScore.toFixed(5)})
                </span>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-lg p-3">
                <span className="text-[11px] text-slate-400 block">
                  Consensus Top-5 (OOS)
                </span>
                <span className="text-base font-bold text-cyan-300">
                  {backtestResults.consensusStats.meanHits.toFixed(2)} / 5
                </span>
                <span className="text-[11px] text-slate-400 block">
                  Lift ×{backtestResults.consensusStats.liftRatio.toFixed(2)} · ≥2
                  bons : {backtestResults.consensusStats.ge2Rate}%
                </span>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-lg p-3">
                <span className="text-[11px] text-slate-400 block">
                  Portefeuille Union (≥2 bons)
                </span>
                <span className="text-base font-bold text-emerald-400">
                  {backtestResults.portfolioUnionStats.ge2Rate}%
                </span>
                <span className="text-[11px] text-slate-400 block">
                  {backtestResults.portfolioUnionStats.ge2Count}/
                  {backtestResults.trials} tirages couverts
                </span>
              </div>

              <div className="bg-slate-950 border border-slate-800 rounded-lg p-3">
                <span className="text-[11px] text-slate-400 block">
                  Couverture Moyenne 6 Scénarios
                </span>
                <span className="text-base font-bold text-indigo-300">
                  {backtestResults.portfolioUnionStats.avgDistinctCoverage}/90
                </span>
                <span className="text-[11px] text-slate-400 block">
                  Dominant : {backtestResults.bestScenario}
                </span>
              </div>
            </div>

            {/* Grille des 6 Scénarios */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {Object.entries(backtestResults.scenariosStats).map(
                ([id, stats]) => (
                  <div
                    key={id}
                    className="p-3.5 bg-slate-950 rounded-lg border border-slate-800 space-y-2 font-mono tabular-nums"
                  >
                    <div className="flex justify-between items-center">
                      <span className="text-xs font-sans font-bold text-white">
                        {stats.name}
                      </span>
                      <span className="text-xs text-slate-400">
                        ≥2 bons :{" "}
                        <strong className="text-emerald-400">
                          {stats.ge2Rate}%
                        </strong>
                      </span>
                    </div>
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-slate-400">
                        <span>Hits moyens</span>
                        <span className="text-slate-200">
                          {stats.meanHits} / 5 (H₀ {stats.expectedHits})
                        </span>
                      </div>
                      <div className="relative w-full bg-slate-800 h-1.5 rounded-sm overflow-hidden">
                        <div
                          className="h-full bg-indigo-500"
                          style={{ width: `${(stats.meanHits / 5) * 100}%` }}
                        />
                        <div
                          className="absolute top-0 h-full w-px bg-slate-300/80"
                          style={{
                            left: `${(stats.expectedHits / 5) * 100}%`,
                          }}
                          title={`Espérance équitable : ${stats.expectedHits}`}
                        />
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-400 flex justify-between">
                      <span>Total : {stats.totalHits} hits</span>
                      <span>
                        {stats.pValue === null || stats.qValue === null ? (
                          "n/d"
                        ) : (
                          <>
                            p={stats.pValue.toFixed(3)} · q=
                            <strong
                              className={
                                stats.qValue <= NEUTRAL_FDR_TOLERANCE
                                  ? "text-emerald-400"
                                  : "text-slate-300"
                              }
                            >
                              {stats.qValue.toFixed(3)}
                            </strong>
                          </>
                        )}
                      </span>
                    </div>
                  </div>
                )
              )}
            </div>

            {/* Tableau Pas-à-Pas Historique (details précédemment non affiché) */}
            {backtestResults.details.length > 0 && (
              <div className="bg-slate-950 border border-slate-800 rounded-lg overflow-hidden">
                <div className="px-4 py-2.5 border-b border-slate-800 text-xs font-semibold text-slate-300">
                  Journal Pas-à-Pas OOS ({backtestResults.details.length}{" "}
                  tirages réels)
                </div>
                <div className="overflow-x-auto max-h-60 overflow-y-auto">
                  <table className="w-full text-xs font-mono tabular-nums text-left">
                    <thead className="bg-slate-900/90 text-slate-400 border-b border-slate-800 sticky top-0">
                      <tr>
                        <th className="py-2 px-3">Pas</th>
                        <th className="py-2 px-3">Date</th>
                        <th className="py-2 px-3">Tirage Réel</th>
                        <th className="py-2 px-3 text-right">Consensus</th>
                        <th className="py-2 px-3 text-right">Meilleur Scén.</th>
                        <th className="py-2 px-3 text-right">Brier</th>
                        <th className="py-2 px-3 text-right">Couv.</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {backtestResults.details.map((row) => (
                        <tr key={row.stepIndex} className="hover:bg-slate-900/50">
                          <td className="py-2 px-3 text-slate-500">
                            #{row.stepIndex}
                          </td>
                          <td className="py-2 px-3 text-slate-300">
                            {row.drawDate}
                          </td>
                          <td className="py-2 px-3 text-slate-200">
                            {row.actualWinners.join(" · ")}
                          </td>
                          <td
                            className={`py-2 px-3 text-right font-bold ${
                              row.consensusHits >= 2
                                ? "text-emerald-400"
                                : row.consensusHits === 1
                                ? "text-cyan-300"
                                : "text-slate-500"
                            }`}
                          >
                            {row.consensusHits}/5
                          </td>
                          <td
                            className={`py-2 px-3 text-right ${
                              row.bestScenarioHits >= 2
                                ? "text-emerald-400 font-bold"
                                : "text-slate-300"
                            }`}
                          >
                            {row.bestScenarioId} ({row.bestScenarioHits}/5)
                          </td>
                          <td className="py-2 px-3 text-right text-slate-400">
                            {row.brierScore.toFixed(4)}
                          </td>
                          <td className="py-2 px-3 text-right text-slate-400">
                            {row.distinctPortfolioBalls}/90
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Verdict Statistique FDR */}
            <div className="p-3.5 bg-slate-950 rounded-lg border border-slate-800 text-xs text-slate-400 leading-relaxed font-mono">
              Référence hypergéométrique 5/90 : {NULL_EXPECTED_HITS.toFixed(2)}{" "}
              hit(s)/tirage · {(NULL_PROB_AT_LEAST_2 * 100).toFixed(2)}% à ≥2
              bons.{" "}
              {backtestVerdict === null || backtestVerdict.testedCount === 0 ? (
                <>Échantillon insuffisant pour trancher.</>
              ) : backtestVerdict.rejected.length === 0 ? (
                <>
                  Test binomial exact + correction FDR : q_min ={" "}
                  {backtestVerdict.minQ?.toFixed(3)} (&gt;{" "}
                  {(NEUTRAL_FDR_TOLERANCE * 100).toFixed(2)}%). Aucun scénario ne
                  dépasse significativement le hasard sur cette fenêtre.
                </>
              ) : (
                <>
                  {backtestVerdict.rejected.join(", ")} passe(nt) sous la
                  tolérance FDR ({(NEUTRAL_FDR_TOLERANCE * 100).toFixed(2)}%). À
                  confirmer sur un horizon plus long.
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

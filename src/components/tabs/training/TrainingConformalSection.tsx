import React from "react";
import { Activity, RefreshCw, ShieldCheck } from "lucide-react";
import type {
  DnaGeneWalkForwardResult,
  NetworkWalkForwardResult,
} from "../../../services/prediction/dnaGeneSequenceService";
import { getDrawNetworkId } from "../../../constants";

interface TrainingConformalSectionProps {
  drawName: string;
  cleanHistoryLength: number;
  conformalWfResult: DnaGeneWalkForwardResult | null;
  isRunningConformalWf: boolean;
  networkWfResult: NetworkWalkForwardResult | null;
  isRunningNetworkWf: boolean;
  onRunConformalCalibration: () => void;
  onRunNetworkWalkForward: () => void;
}

export const TrainingConformalSection: React.FC<TrainingConformalSectionProps> = ({
  drawName,
  cleanHistoryLength,
  conformalWfResult,
  isRunningConformalWf,
  networkWfResult,
  isRunningNetworkWf,
  onRunConformalCalibration,
  onRunNetworkWalkForward,
}) => {
  const networkId = getDrawNetworkId(drawName);
  const networkSize = networkId === "quotidien" ? 22 : networkId === "hebdomadaire" ? 6 : 1;

  return (
    <div className="bg-slate-950/80 p-5 rounded-xl border border-slate-800 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-200 flex items-center gap-2">
            <ShieldCheck size={14} className="text-cyan-400" />
            Calibration Conforme & Intervalles par Régime (EpiGenome-SQ OOS)
          </h4>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Couverture distribution-free 1 − 1/√(n+1) · calibration monotone PAVA + Hermite LOO ·{" "}
            {networkId ? `réseau ${networkId} (${networkSize} tirages)` : "tirage isolé (hors réseau LONACI)"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onRunConformalCalibration}
            disabled={isRunningConformalWf || isRunningNetworkWf || cleanHistoryLength < 11}
            className="px-3 py-1.5 rounded-lg bg-cyan-600/90 hover:bg-cyan-500 disabled:opacity-40 text-white text-xs font-medium transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw size={12} className={isRunningConformalWf ? "animate-spin" : ""} />
            {isRunningConformalWf
              ? "Évaluation..."
              : conformalWfResult
              ? "Actualiser OOS"
              : "Évaluer calibration conforme"}
          </button>

          <button
            type="button"
            onClick={onRunNetworkWalkForward}
            disabled={!networkId || isRunningNetworkWf || isRunningConformalWf}
            className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-40 text-cyan-300 border border-cyan-500/40 text-xs font-medium transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Activity size={12} className={isRunningNetworkWf ? "animate-spin" : ""} />
            {isRunningNetworkWf
              ? "Réseau..."
              : networkId
              ? `Walk-Forward Réseau (${networkSize})`
              : "Réseau isolé"}
          </button>
        </div>
      </div>

      {conformalWfResult && conformalWfResult.status === "COMPLETED" ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 py-2 px-3 bg-slate-900/60 border border-slate-800 rounded-lg text-xs font-mono tabular-nums">
            <span className="text-slate-300">
              Permutation (N={conformalWfResult.permutationTest.sampleSize}) : p={conformalWfResult.permutationTest.pValueTwoSided.toFixed(3)} · p₁={conformalWfResult.permutationTest.pValueOneSidedPositive.toFixed(3)} · IC95% [{conformalWfResult.permutationTest.ciLower95 >= 0 ? "+" : ""}{conformalWfResult.permutationTest.ciLower95.toFixed(3)} ; {conformalWfResult.permutationTest.ciUpper95 >= 0 ? "+" : ""}{conformalWfResult.permutationTest.ciUpper95.toFixed(3)}] ({conformalWfResult.permutationTest.exactEnumeration ? "Exact 2^N" : "MC seedé"})
            </span>
            <span
              className={
                conformalWfResult.verdict === "OUTPERFORMS_BASELINE"
                  ? "text-emerald-400 font-semibold"
                  : conformalWfResult.verdict === "UNDERPERFORMS_BASELINE"
                  ? "text-amber-400 font-semibold"
                  : "text-slate-300"
              }
            >
              {conformalWfResult.verdict === "OUTPERFORMS_BASELINE"
                ? "● Gain vérifié vs Baseline"
                : conformalWfResult.verdict === "UNDERPERFORMS_BASELINE"
                ? "● Sous la Baseline"
                : "● Parité statistique"}
            </span>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-5 gap-4 py-2 border-b border-slate-800/70 tabular-nums">
            <div>
              <div className="text-[11px] text-slate-400">Intervalle Conforme Top-5</div>
              <div className="text-base font-bold text-white font-mono mt-0.5">
                [{conformalWfResult.conformalSummary.globalInterval.lower.toFixed(2)} ; {conformalWfResult.conformalSummary.globalInterval.upper.toFixed(2)}]
              </div>
              <div className="text-[11px] text-slate-400 font-mono">
                Centre {conformalWfResult.conformalSummary.globalInterval.center.toFixed(2)} · Couv. {(conformalWfResult.conformalSummary.adaptiveCoverage * 100).toFixed(1)}%
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-400">ECE Brute → LOO Calibrée</div>
              <div className="text-base font-bold text-cyan-300 font-mono mt-0.5">
                {conformalWfResult.conformalSummary.eceBeforeCalibration.toFixed(4)} → {conformalWfResult.conformalSummary.eceAfterLooCalibration.toFixed(4)}
              </div>
              <div className="text-[11px] text-slate-400 font-mono">
                Gain ECE {conformalWfResult.conformalSummary.calibrationDeltaEce >= 0 ? "+" : ""}{(conformalWfResult.conformalSummary.calibrationDeltaEce * 100).toFixed(2)}%
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-400">Brier OOS (EpiGenome / Base)</div>
              <div className="text-base font-bold text-white font-mono mt-0.5">
                {conformalWfResult.meanBrierEpigenome.toFixed(5)} / {conformalWfResult.meanBrierBaseline.toFixed(5)}
              </div>
              <div className="text-[11px] text-slate-400 font-mono">
                H0 = {conformalWfResult.h0BrierScore.toFixed(5)} · n = {conformalWfResult.evaluatedDrawsCount}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-400">Log-Loss &amp; AUC (5/90)</div>
              <div className="text-base font-bold text-white font-mono mt-0.5">
                {conformalWfResult.meanLogLossEpigenome.toFixed(4)} · {conformalWfResult.meanAucEpigenome.toFixed(3)}
              </div>
              <div className="text-[11px] text-slate-400 font-mono">
                Base LL {conformalWfResult.meanLogLossBaseline.toFixed(4)} · τ={conformalWfResult.calibratedTauSummary.finalTauEpi.toFixed(2)}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-400">BSS vs Base / Hedge</div>
              <div
                className={`text-base font-bold font-mono mt-0.5 ${
                  conformalWfResult.brierSkillScoreVsBaseline >= 0
                    ? "text-emerald-400"
                    : "text-amber-400"
                }`}
              >
                {conformalWfResult.brierSkillScoreVsBaseline >= 0 ? "+" : ""}
                {(conformalWfResult.brierSkillScoreVsBaseline * 100).toFixed(2)}%
              </div>
              <div className="text-[11px] text-slate-400 font-mono">
                Hedge {conformalWfResult.hedgeComparison.meanHitsTop5Hedge.toFixed(2)} hits · BSS {(conformalWfResult.hedgeComparison.brierSkillScoreVsBaseline * 100).toFixed(2)}%
              </div>
            </div>
          </div>

          {conformalWfResult.conformalSummary.regimeProfiles.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] text-slate-400">
                    <th className="py-2 pr-3 font-medium">Régime (Hurst moyen)</th>
                    <th className="py-2 px-3 text-right font-medium">Pas OOS</th>
                    <th className="py-2 px-3 text-right font-medium">Intervalle Top-5</th>
                    <th className="py-2 px-3 text-right font-medium">Couverture</th>
                    <th className="py-2 px-3 text-right font-medium">Brier Epi / Base</th>
                    <th className="py-2 px-3 text-right font-medium">BSS</th>
                    <th className="py-2 pl-3 text-right font-medium">ECE</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70 font-mono">
                  {conformalWfResult.conformalSummary.regimeProfiles.map((prof) => (
                    <tr key={prof.regime} className="hover:bg-slate-900/40">
                      <td className="py-2 pr-3 font-sans font-medium text-slate-200">
                        {prof.regime}
                        <span className="ml-2 text-[11px] font-mono font-normal text-slate-400">
                          H={prof.meanHurst.toFixed(3)}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right text-slate-300">{prof.stepsCount}</td>
                      <td className="py-2 px-3 text-right text-white">
                        [{prof.conformalInterval.lower.toFixed(2)} ; {prof.conformalInterval.upper.toFixed(2)}]
                      </td>
                      <td className="py-2 px-3 text-right text-cyan-300">
                        {(prof.conformalInterval.coverage * 100).toFixed(1)}%
                      </td>
                      <td className="py-2 px-3 text-right text-slate-300">
                        {prof.meanBrierEpigenome.toFixed(5)} / {prof.meanBrierBaseline.toFixed(5)}
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-semibold ${
                          prof.brierSkillScoreVsBaseline >= 0
                            ? "text-emerald-400"
                            : "text-amber-400"
                        }`}
                      >
                        {prof.brierSkillScoreVsBaseline >= 0 ? "+" : ""}
                        {(prof.brierSkillScoreVsBaseline * 100).toFixed(2)}%
                      </td>
                      <td className="py-2 pl-3 text-right text-slate-300">
                        {prof.eceBeforeCalibration.toFixed(4)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="text-center py-5 text-slate-400 text-xs">
          {cleanHistoryLength < 11
            ? `Minimum 11 tirages isolés requis sur ${drawName} (${cleanHistoryLength}/11).`
            : conformalWfResult?.status === "INSUFFICIENT_DATA"
            ? conformalWfResult.summaryText
            : "Cliquez sur « Évaluer calibration conforme » ou lancez une évolution pour calculer les intervalles de prédiction et le Brier hors-échantillon par régime."}
        </div>
      )}

      {networkWfResult && (
        <div className="pt-3 border-t border-slate-800/80 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
            <span className="text-slate-300">
              Agrégation Réseau{" "}
              <span className="text-cyan-400 uppercase font-semibold">
                {networkWfResult.networkId}
              </span>{" "}
              (étanche · {networkWfResult.drawsEvaluated.length} tirage(s), N={networkWfResult.totalOosDrawsCount} pas OOS)
            </span>
            <span
              className={
                networkWfResult.verdict === "OUTPERFORMS_BASELINE"
                  ? "text-emerald-400 font-semibold"
                  : networkWfResult.verdict === "UNDERPERFORMS_BASELINE"
                  ? "text-amber-400 font-semibold"
                  : "text-slate-300"
              }
            >
              {networkWfResult.verdict === "OUTPERFORMS_BASELINE"
                ? "● Gain réseau vérifié"
                : networkWfResult.verdict === "UNDERPERFORMS_BASELINE"
                ? "● Sous la Baseline"
                : networkWfResult.verdict === "PARITY_WITH_BASELINE"
                ? "● Parité statistique"
                : "● Données réseau insuffisantes"}
            </span>
          </div>
          {networkWfResult.totalOosDrawsCount > 0 && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 py-2.5 px-3 bg-slate-900/60 border border-slate-800 rounded-lg text-[11px] font-mono tabular-nums text-slate-300">
              <div>
                <span className="text-slate-400 block">
                  Permutation N={networkWfResult.permutationTest.sampleSize}
                </span>
                p={networkWfResult.permutationTest.pValueTwoSided.toFixed(3)} · p₁={networkWfResult.permutationTest.pValueOneSidedPositive.toFixed(3)}
              </div>
              <div>
                <span className="text-slate-400 block">
                  IC95% ΔHits ({networkWfResult.permutationTest.exactEnumeration ? "Exact 2^N" : "MC seedé"})
                </span>
                [{networkWfResult.permutationTest.ciLower95 >= 0 ? "+" : ""}{networkWfResult.permutationTest.ciLower95.toFixed(3)} ; {networkWfResult.permutationTest.ciUpper95 >= 0 ? "+" : ""}{networkWfResult.permutationTest.ciUpper95.toFixed(3)}]
              </div>
              <div>
                <span className="text-slate-400 block">Hits Top-5 / BSS</span>
                {networkWfResult.meanHitsTop5Epigenome.toFixed(3)} vs {networkWfResult.meanHitsTop5Baseline.toFixed(3)} ({networkWfResult.brierSkillScoreVsBaseline >= 0 ? "+" : ""}{(networkWfResult.brierSkillScoreVsBaseline * 100).toFixed(2)}%)
              </div>
              <div>
                <span className="text-slate-400 block">LogLoss / AUC Réseau</span>
                {networkWfResult.meanLogLossEpigenome.toFixed(4)} · AUC {networkWfResult.meanAucEpigenome.toFixed(3)}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

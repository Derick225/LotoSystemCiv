import React from "react";
import {
  BookmarkPlus,
  Download,
  FileText,
  Repeat,
  Sliders,
  ShieldCheck,
} from "lucide-react";
import type { UnifiedOosBenchmarkMetrics } from "../../../services/backtest/oosBenchmarkContract";

export interface OosBenchmarkContractStripProps {
  metrics: UnifiedOosBenchmarkMetrics;
  baselineMetrics?: UnifiedOosBenchmarkMetrics | null;
  title?: string;
  subtitle?: string;
  sourceLabel?: string;
  onSaveScenario?: () => void;
  onExportJSON?: () => void;
  onExportPDF?: () => void;
  onOpenReplay?: () => void;
  onOpenWhatIf?: () => void;
  savedNotice?: boolean;
}

export const OosBenchmarkContractStrip: React.FC<OosBenchmarkContractStripProps> =
  React.memo(
    ({
      metrics,
      baselineMetrics,
      title = "Contrat Métrique Hors Échantillon (OOS 5/90)",
      subtitle,
      sourceLabel,
      onSaveScenario,
      onExportJSON,
      onExportPDF,
      onOpenReplay,
      onOpenWhatIf,
      savedNotice = false,
    }) => {
      const liftPositive = metrics.hitLift >= 1;
      const skillPositive = metrics.brierSkillPct >= 0;
      const significantP = metrics.binomialPValue <= 0.05;

      const liftDeltaVsBase = baselineMetrics
        ? metrics.hitLift - baselineMetrics.hitLift
        : null;
      const skillDeltaVsBase = baselineMetrics
        ? metrics.brierSkillPct - baselineMetrics.brierSkillPct
        : null;
      const stabilityDeltaVsBase = baselineMetrics
        ? metrics.regimeStabilityPct - baselineMetrics.regimeStabilityPct
        : null;

      return (
        <section className="bg-slate-950/95 border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-800/80 pb-3.5">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono uppercase tracking-wider">
                <span className="inline-flex items-center gap-1.5 text-cyan-400 font-bold">
                  <ShieldCheck size={13} className="shrink-0" />
                  <span>● CONTRAT OOS UNIFIÉ</span>
                </span>
                {sourceLabel && (
                  <span className="px-2 py-0.5 bg-slate-900 border border-slate-800 rounded text-slate-300">
                    {sourceLabel}
                  </span>
                )}
                <span className="text-slate-500 tabular-nums">
                  N = {metrics.evaluatedDraws} tirages OOS
                </span>
              </div>
              <h4 className="text-sm font-black uppercase tracking-wide text-white truncate">
                {title}
              </h4>
              {subtitle && (
                <p className="text-[11px] text-slate-400 leading-snug">{subtitle}</p>
              )}
            </div>

            {(onSaveScenario ||
              onExportJSON ||
              onExportPDF ||
              onOpenReplay ||
              onOpenWhatIf) && (
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {onSaveScenario && (
                  <button
                    type="button"
                    onClick={onSaveScenario}
                    className={`px-3 py-1.5 rounded-lg border text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      savedNotice
                        ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                        : "bg-slate-900 hover:bg-slate-800 text-emerald-300 border-emerald-500/30"
                    }`}
                  >
                    <BookmarkPlus size={13} className="shrink-0" />
                    <span>{savedNotice ? "Archivé ✓" : "Sauver Scénario"}</span>
                  </button>
                )}

                {onExportJSON && (
                  <button
                    type="button"
                    onClick={onExportJSON}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-slate-700 text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                  >
                    <Download size={13} className="shrink-0" />
                    <span>JSON</span>
                  </button>
                )}

                {onExportPDF && (
                  <button
                    type="button"
                    onClick={onExportPDF}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-fuchsia-300 border border-slate-700 text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                  >
                    <FileText size={13} className="shrink-0" />
                    <span>PDF</span>
                  </button>
                )}

                {onOpenReplay && (
                  <button
                    type="button"
                    onClick={onOpenReplay}
                    className="px-3 py-1.5 rounded-lg bg-indigo-950/70 hover:bg-indigo-900/70 text-indigo-200 border border-indigo-500/40 text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                  >
                    <Repeat size={13} className="shrink-0" />
                    <span>Rejouer</span>
                  </button>
                )}

                {onOpenWhatIf && (
                  <button
                    type="button"
                    onClick={onOpenWhatIf}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-amber-300 border border-amber-500/30 text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                  >
                    <Sliders size={13} className="shrink-0" />
                    <span>Charger What-If</span>
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 font-mono tabular-nums">
            <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-3.5 space-y-1.5">
              <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
                <span>Hit Lift vs H₀</span>
                <span className={liftPositive ? "text-emerald-400" : "text-rose-400"}>
                  {liftPositive ? "▲ SUP H₀" : "▼ SOUS H₀"}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span
                  className={`text-2xl font-black ${
                    liftPositive ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  {metrics.hitLift.toFixed(2)}x
                </span>
                <span className="text-[11px] text-slate-300">
                  {metrics.hitLiftDeltaPct >= 0 ? "+" : ""}
                  {metrics.hitLiftDeltaPct.toFixed(1)}%
                </span>
              </div>
              <div className="text-[10px] text-slate-400 flex items-center justify-between border-t border-slate-800/80 pt-1.5">
                <span>
                  Moy {metrics.meanHitsPerDraw.toFixed(3)} / H₀ {metrics.expectedHitsNull.toFixed(3)}
                </span>
                <span>≥1: {metrics.atLeastOneHitRatePct.toFixed(1)}%</span>
              </div>
              {liftDeltaVsBase !== null && (
                <div className="text-[10px] text-cyan-300">
                  Δ vs Base : {liftDeltaVsBase >= 0 ? "+" : ""}
                  {liftDeltaVsBase.toFixed(2)}x
                </div>
              )}
            </div>

            <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-3.5 space-y-1.5">
              <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
                <span>Brier Skill Score</span>
                <span className={skillPositive ? "text-emerald-400" : "text-amber-400"}>
                  {skillPositive ? "● CALIBRÉ" : "▲ DÉRIVE"}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span
                  className={`text-2xl font-black ${
                    skillPositive ? "text-emerald-400" : "text-amber-400"
                  }`}
                >
                  {metrics.brierSkillPct >= 0 ? "+" : ""}
                  {metrics.brierSkillPct.toFixed(2)}%
                </span>
                <span className="text-[11px] text-slate-300">
                  BS {metrics.brierScore.toFixed(5)}
                </span>
              </div>
              <div className="text-[10px] text-slate-400 flex items-center justify-between border-t border-slate-800/80 pt-1.5">
                <span>Null H₀ : {metrics.brierNull.toFixed(5)}</span>
                <span>≥2: {metrics.atLeastTwoHitsRatePct.toFixed(1)}%</span>
              </div>
              {skillDeltaVsBase !== null && (
                <div className="text-[10px] text-cyan-300">
                  Δ Skill vs Base : {skillDeltaVsBase >= 0 ? "+" : ""}
                  {skillDeltaVsBase.toFixed(2)}%
                </div>
              )}
            </div>

            <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-3.5 space-y-1.5">
              <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
                <span>Stabilité de Régime</span>
                <span className="text-indigo-300">● {metrics.regimeLabel}</span>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-2xl font-black text-indigo-300">
                  {metrics.regimeStabilityPct.toFixed(1)}%
                </span>
                <span className="text-[11px] text-slate-300">
                  H = {metrics.meanHurst.toFixed(3)}
                </span>
              </div>
              <div className="text-[10px] text-slate-400 flex items-center justify-between border-t border-slate-800/80 pt-1.5">
                <span>Entropie : {metrics.meanEntropy.toFixed(4)}</span>
                <span>Cycle T₀ = 18</span>
              </div>
              {stabilityDeltaVsBase !== null && (
                <div className="text-[10px] text-cyan-300">
                  Δ Stabilité : {stabilityDeltaVsBase >= 0 ? "+" : ""}
                  {stabilityDeltaVsBase.toFixed(1)}%
                </div>
              )}
            </div>

            <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-3.5 space-y-1.5">
              <div className="flex items-center justify-between text-[10px] uppercase tracking-wider text-slate-400">
                <span>Géodésie & Test Binomial</span>
                <span className={significantP ? "text-emerald-400" : "text-slate-400"}>
                  {significantP ? "● p ≤ 0.05" : "● H₀ COMPATIBLE"}
                </span>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-2xl font-black text-cyan-300">
                  {metrics.meanTopologicalLoss.toFixed(2)}
                </span>
                <span className="text-[11px] text-slate-300">
                  p = {metrics.binomialPValue.toFixed(4)}
                </span>
              </div>
              <div className="text-[10px] text-slate-400 flex items-center justify-between border-t border-slate-800/80 pt-1.5">
                <span>Perte circ. mod 90</span>
                <span>Zéro fuite futur</span>
              </div>
            </div>
          </div>
        </section>
      );
    }
  );

OosBenchmarkContractStrip.displayName = "OosBenchmarkContractStrip";

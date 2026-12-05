import React, { useMemo, useState } from "react";
import { Dna, Layers, ArrowUpRight, ArrowDownRight, Sparkles } from "lucide-react";
import type { DrawResult, Prediction } from "../../types";
import type { BallGeneTraceability } from "../../shared/genomic.types";
import {
  CHROMOSOMAL_ARM_SHORT_LABELS,
  ChromosomalArm,
} from "../../shared/algorithmRegistry";
import { buildBallTraceabilityMap } from "../../services/prediction/ballTraceabilityService";
import {
  useNexusActiveGenomicProfile,
  useNexusStore,
} from "../../store/useNexusStore";
import { NumberBall } from "../NumberBall";
import { audioEngine } from "../../utils/audioEngine";

interface BallGeneTraceabilityDeckProps {
  prediction: Prediction;
  drawName: string;
  history: DrawResult[];
  numbersOverride?: number[];
  title?: string;
  compact?: boolean;
}

const ARM_COLOR_MAP: Record<ChromosomalArm, { bg: string; text: string }> = {
  STOCHASTIC_INFERENCE: {
    bg: "bg-cyan-500",
    text: "text-cyan-700 dark:text-cyan-400",
  },
  TEMPORAL_CADENCE: {
    bg: "bg-amber-500",
    text: "text-amber-700 dark:text-amber-400",
  },
  SPECTRAL_FRACTAL: {
    bg: "bg-indigo-500",
    text: "text-indigo-700 dark:text-indigo-400",
  },
  TOPOLOGICAL_TRANSFER: {
    bg: "bg-emerald-500",
    text: "text-emerald-700 dark:text-emerald-400",
  },
};

export const BallGeneTraceabilityDeck: React.FC<BallGeneTraceabilityDeckProps> = ({
  prediction,
  drawName,
  history,
  numbersOverride,
  title = "Traçabilité Génique par Boule Prédite",
  compact = false,
}) => {
  const globalWeights = useNexusStore((s) => s.globalWeights);
  const setInspectingNumber = useNexusStore((s) => s.setInspectingNumber);
  const activeGenomicProfile = useNexusActiveGenomicProfile(drawName);

  const [scope, setScope] = useState<"primary" | "candidates">("primary");

  const primaryNumbers = useMemo(
    () =>
      numbersOverride && numbersOverride.length > 0
        ? numbersOverride
        : prediction.suggestedNumbers || [],
    [numbersOverride, prediction.suggestedNumbers],
  );

  const peripheralNumbers = useMemo(
    () => (prediction.candidates || []).slice(0, 5),
    [prediction.candidates],
  );

  const activeNumbers =
    scope === "candidates" && peripheralNumbers.length > 0 && !numbersOverride
      ? peripheralNumbers
      : primaryNumbers;

  const promotedKeySet = useMemo(
    () => new Set(activeGenomicProfile?.selectedGeneKeys || []),
    [activeGenomicProfile?.selectedGeneKeys],
  );

  const traceabilityMap = useMemo<Record<number, BallGeneTraceability>>(() => {
    const existing = prediction.ballTraceability || {};
    const missing = activeNumbers.filter((n) => !existing[n]);
    if (missing.length === 0) return existing;

    const computed = buildBallTraceabilityMap({
      drawName,
      history,
      weights: activeGenomicProfile?.appliedWeights || globalWeights,
      numbersToTrace: missing,
      selectedNumbers: primaryNumbers,
      prediction,
      genomicProfile: activeGenomicProfile,
    });
    return { ...existing, ...computed };
  }, [
    prediction,
    activeNumbers,
    primaryNumbers,
    drawName,
    history,
    activeGenomicProfile,
    globalWeights,
  ]);

  if (activeNumbers.length === 0) return null;

  return (
    <section
      aria-label="Traçabilité génique complète des boules"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 md:p-6 space-y-5 shadow-sm text-left"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3.5">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 text-xs font-bold text-cyan-700 dark:text-cyan-400">
            <Dna size={15} />
            <span>{title}</span>
            {prediction.genomicProfileSignature && (
              <>
                <span className="text-slate-300 dark:text-slate-700">·</span>
                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                  {prediction.genomicProfileSignature}
                </span>
              </>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Rang pré-tirage (#r/90), probabilité calibrée vs 5/90, gènes promoteurs/répresseurs et empreinte des 4 bras chromosomiques.
          </p>
        </div>

        {!compact && !numbersOverride && peripheralNumbers.length > 0 && (
          <div className="inline-flex bg-slate-100 dark:bg-slate-950 p-1 rounded-xl border border-slate-200 dark:border-slate-800 shrink-0">
            <button
              type="button"
              onClick={() => {
                audioEngine.play("click");
                setScope("primary");
              }}
              className={`px-3 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                scope === "primary"
                  ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm"
                  : "text-slate-500 dark:text-slate-400"
              }`}
            >
              Vecteur Principal ({primaryNumbers.length})
            </button>
            <button
              type="button"
              onClick={() => {
                audioEngine.play("click");
                setScope("candidates");
              }}
              className={`px-3 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                scope === "candidates"
                  ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm"
                  : "text-slate-500 dark:text-slate-400"
              }`}
            >
              Orbitales Top 5
            </button>
          </div>
        )}
      </div>

      <div
        className={`grid grid-cols-1 ${
          compact ? "md:grid-cols-2 xl:grid-cols-5" : "md:grid-cols-2 xl:grid-cols-5"
        } gap-4`}
      >
        {activeNumbers.map((num) => {
          const trace = traceabilityMap[num];
          if (!trace) return null;

          const topPromoter = trace.promotingGenes[0];
          const isPromotedByInoculation = Boolean(
            topPromoter && promotedKeySet.has(topPromoter.algoKey),
          );
          const armTotal = Math.max(
            1e-6,
            (Object.values(trace.armContributions) as number[]).reduce(
              (a, b) => a + b,
              0,
            ),
          );

          return (
            <div
              key={num}
              onClick={() => {
                audioEngine.play("click");
                setInspectingNumber(num);
              }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setInspectingNumber(num);
                }
              }}
              className="bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 hover:border-cyan-500/70 rounded-xl p-3.5 flex flex-col justify-between gap-3 transition-colors cursor-pointer"
            >
              {/* Header Boule + Rang + Proba */}
              <div className="flex items-start justify-between gap-2">
                <NumberBall
                  number={num}
                  size="sm"
                  preDrawRank={trace.preDrawRank}
                  isPromotedByInoculation={isPromotedByInoculation}
                />

                <div className="text-right font-mono tabular-nums space-y-0.5">
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    #{trace.preDrawRank}
                    <span className="text-[10px] font-normal text-slate-400">
                      {" "}
                      / 90
                    </span>
                  </div>
                  <div className="text-[11px] font-semibold text-cyan-700 dark:text-cyan-400">
                    {(trace.calibratedProbability * 100).toFixed(2)}%{" "}
                    <span className="text-slate-400 font-normal">
                      (×{trace.liftVsUniform.toFixed(2)})
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400">
                    {trace.historicalWinCount} sorties · Score {trace.compositeScore.toFixed(1)}
                  </div>
                </div>
              </div>

              {trace.fromMachineTransfer && (
                <div className="text-[10px] font-semibold text-amber-700 dark:text-amber-400 flex items-center gap-1">
                  <Sparkles size={11} />
                  <span>Relais Machine T-1 actif</span>
                </div>
              )}

              {/* Barre des 4 Bras Chromosomiques */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <Layers size={10} /> Bras ADN
                  </span>
                  <span className="font-mono tabular-nums">
                    {topPromoter ? CHROMOSOMAL_ARM_SHORT_LABELS[topPromoter.chromosomalArm] : ""}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full overflow-hidden flex bg-slate-200 dark:bg-slate-800">
                  {(Object.keys(trace.armContributions) as ChromosomalArm[]).map((arm) => {
                    const pct = (trace.armContributions[arm] / armTotal) * 100;
                    if (pct <= 0.5) return null;
                    return (
                      <div
                        key={arm}
                        className={ARM_COLOR_MAP[arm].bg}
                        style={{ width: `${pct}%` }}
                        title={`${CHROMOSOMAL_ARM_SHORT_LABELS[arm]} : ${pct.toFixed(1)}%`}
                      />
                    );
                  })}
                </div>
              </div>

              {/* Top Gènes Promoteurs */}
              <div className="space-y-1.5 pt-2 border-t border-slate-200/80 dark:border-slate-800/80">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Gènes Promoteurs
                </div>
                <div className="space-y-1">
                  {trace.promotingGenes.slice(0, compact ? 2 : 3).map((gene) => {
                    const deltaPositive = gene.deltaVsNeutralPct >= 0;
                    const highlighted = promotedKeySet.has(gene.algoKey);
                    return (
                      <div
                        key={gene.algoKey}
                        className="flex items-center justify-between gap-1.5 text-[11px] tabular-nums"
                      >
                        <span
                          className={`truncate ${
                            highlighted
                              ? "font-bold text-cyan-700 dark:text-cyan-300"
                              : "font-medium text-slate-800 dark:text-slate-200"
                          }`}
                          title={`${gene.label} · L1=${gene.activeWeightPct.toFixed(1)}% · Score=${gene.channelScore}`}
                        >
                          {gene.shortLabel}
                        </span>
                        <span className="font-mono text-[10px] text-slate-600 dark:text-slate-400 shrink-0 inline-flex items-center gap-1">
                          <span title="Part SHAP">{gene.shapSharePct.toFixed(1)}%</span>
                          <span className="text-slate-400">/</span>
                          <span title="Poids L1 actif">{gene.activeWeightPct.toFixed(1)}%</span>
                          <span
                            className={
                              deltaPositive
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-slate-400"
                            }
                            title="Écart vs part neutre"
                          >
                            {deltaPositive ? (
                              <ArrowUpRight size={10} className="inline" />
                            ) : (
                              <ArrowDownRight size={10} className="inline" />
                            )}
                            {gene.deltaVsNeutralPct >= 0 ? "+" : ""}
                            {gene.deltaVsNeutralPct.toFixed(1)}%
                          </span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Codon Épistasique ou Gène Répresseur */}
              {(trace.epistaticCodonMatches.length > 0 || trace.repressingGenes.length > 0) && (
                <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800/80 space-y-1 text-[10px]">
                  {trace.epistaticCodonMatches.length > 0 && (
                    <div
                      className="text-emerald-700 dark:text-emerald-400 font-medium truncate"
                      title={trace.epistaticCodonMatches.join(" · ")}
                    >
                      Codon : {trace.epistaticCodonMatches[0]}
                    </div>
                  )}
                  {trace.repressingGenes.length > 0 && (
                    <div className="text-slate-500 dark:text-slate-400 font-mono truncate tabular-nums">
                      Frein : {trace.repressingGenes[0].shortLabel} (Z={trace.repressingGenes[0].channelZ.toFixed(2)})
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};

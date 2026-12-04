import React, { useMemo } from "react";
import { Dna, ShieldCheck, RotateCcw, ArrowRight, RefreshCw } from "lucide-react";
import {
  useNexusActiveGenomicProfile,
  useNexusGenomicLoadingForDraw,
  useNexusActions,
  useNexusStore,
} from "../../store/useNexusStore";
import { buildBaselineGenomicProfile } from "../../services/prediction/genomicPipelineService";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import { audioEngine } from "../../utils/audioEngine";

interface GenomicExpressionRibbonProps {
  drawName: string;
  activeMainTab: string;
}

export const GenomicExpressionRibbon: React.FC<GenomicExpressionRibbonProps> = ({
  drawName,
  activeMainTab,
}) => {
  const storedProfile = useNexusActiveGenomicProfile(drawName);
  const isLoading = useNexusGenomicLoadingForDraw(drawName);
  const history = useNexusStore((s) => s.history);
  const globalWeights = useNexusStore((s) => s.globalWeights);
  const {
    resetGenomicProfileToAuto,
    refreshGenomicProfile,
    navigateToModule,
  } = useNexusActions();

  const profile = useMemo(() => {
    if (storedProfile) return storedProfile;
    const pureHistory = purifyHistoryForDraw(drawName, history || []);
    return buildBaselineGenomicProfile(drawName, pureHistory, globalWeights);
  }, [storedProfile, drawName, history, globalWeights]);

  const topPromoters = useMemo(
    () => profile.geneNodes.filter((g) => !g.isSilenced).slice(0, 3),
    [profile.geneNodes],
  );

  const isManual = profile.inoculationMode !== "AUTO_PROOF_GUARD";
  const verdictTone =
    profile.proofGuard.verdict === "VALIDATED_OOS"
      ? "text-emerald-600 dark:text-emerald-400"
      : profile.proofGuard.verdict === "KALMAN_DAMPED"
        ? "text-amber-600 dark:text-amber-400"
        : profile.proofGuard.verdict === "MANUAL_INOCULATION"
          ? "text-cyan-600 dark:text-cyan-400"
          : "text-slate-600 dark:text-slate-400";

  return (
    <div
      className="bg-white/90 dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 rounded-xl px-4 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 text-xs shadow-sm"
      aria-label="Ruban d'expression génomique actif"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 min-w-0">
        <span className="inline-flex items-center gap-1.5 font-semibold text-cyan-700 dark:text-cyan-400 shrink-0">
          <Dna size={14} />
          <span>ADN Actif</span>
        </span>

        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
          ·
        </span>

        <span
          className="font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-200 truncate max-w-[230px]"
          title={profile.sequenceSignature}
        >
          {profile.sequenceSignature}
        </span>

        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
          ·
        </span>

        <span className={`inline-flex items-center gap-1 font-medium ${verdictTone}`}>
          <ShieldCheck size={13} />
          <span>{profile.proofGuard.verdictLabel}</span>
        </span>

        <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
          /
        </span>

        <span className="font-mono text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
          λ={profile.proofGuard.retentionLambda.toFixed(3)} · Dérive {profile.driftSummary.overallDriftPct.toFixed(1)}% · BSS{" "}
          {profile.proofGuard.oosBrierSkillScore >= 0 ? "+" : ""}
          {(profile.proofGuard.oosBrierSkillScore * 100).toFixed(2)}%
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between lg:justify-end gap-3 shrink-0">
        <div className="hidden xl:flex items-center gap-2 font-mono text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
          <span className="text-slate-400 dark:text-slate-500">Promoteurs :</span>
          {topPromoters.map((g, idx) => (
            <React.Fragment key={g.key}>
              {idx > 0 && <span className="text-slate-300 dark:text-slate-700">/</span>}
              <span className="text-slate-800 dark:text-slate-200">
                {g.shortLabel} {g.appliedWeightPct.toFixed(1)}%
              </span>
            </React.Fragment>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {isManual && (
            <button
              type="button"
              onClick={() => {
                audioEngine.play("click");
                resetGenomicProfileToAuto(drawName);
              }}
              className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-[11px] font-medium inline-flex items-center gap-1 transition-colors cursor-pointer"
              title="Rétablir le vecteur prouvé hors-échantillon (Auto-OOS)"
            >
              <RotateCcw size={11} />
              <span>Auto-OOS</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              audioEngine.play("click");
              refreshGenomicProfile(drawName, { force: true });
            }}
            disabled={isLoading}
            className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer disabled:opacity-50"
            title="Synchroniser la détection génomique"
          >
            <RefreshCw size={12} className={isLoading ? "animate-spin text-cyan-500" : ""} />
          </button>

          {activeMainTab !== "Genes" && (
            <button
              type="button"
              onClick={() => {
                audioEngine.play("click");
                navigateToModule("Genes", "synth");
              }}
              className="px-2.5 py-1 rounded-lg bg-cyan-50 hover:bg-cyan-100 dark:bg-cyan-950/50 dark:hover:bg-cyan-900/60 text-cyan-700 dark:text-cyan-300 border border-cyan-200 dark:border-cyan-800/60 text-[11px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer"
            >
              <span>Gènes ADN</span>
              <ArrowRight size={11} />
            </button>
          )}

          {activeMainTab !== "Predictions" && (
            <button
              type="button"
              onClick={() => {
                audioEngine.play("click");
                navigateToModule("Predictions", "prediction");
              }}
              className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer"
            >
              <span>Prédire</span>
              <ArrowRight size={11} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

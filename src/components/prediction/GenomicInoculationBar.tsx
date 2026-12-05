import React, { useMemo } from "react";
import { Dna, RotateCcw, ArrowRight, Check, Plus, Play, ShieldCheck } from "lucide-react";
import {
  useNexusActiveGenomicProfile,
  useNexusGenomicLoadingForDraw,
  useNexusActions,
  useNexusStore,
} from "../../store/useNexusStore";
import {
  buildBaselineGenomicProfile,
  GENOMIC_PRESET_DEFINITIONS,
} from "../../services/prediction/genomicPipelineService";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import { AlgoKey, AlgoWeights } from "../../shared/prediction.types";
import { audioEngine } from "../../utils/audioEngine";
import { useToast } from "../ui/Toast";

interface GenomicInoculationBarProps {
  drawName: string;
  isComputing?: boolean;
  onAfterInoculate?: (weights: AlgoWeights) => void;
  compact?: boolean;
}

export const GenomicInoculationBar: React.FC<GenomicInoculationBarProps> = ({
  drawName,
  isComputing = false,
  onAfterInoculate,
  compact = false,
}) => {
  const { showToast } = useToast();
  const storedProfile = useNexusActiveGenomicProfile(drawName);
  const isLoading = useNexusGenomicLoadingForDraw(drawName);
  const history = useNexusStore((s) => s.history);
  const globalWeights = useNexusStore((s) => s.globalWeights);
  const {
    inoculateGenomicProfile,
    resetGenomicProfileToAuto,
    navigateToModule,
  } = useNexusActions();

  const pureHistory = useMemo(
    () => purifyHistoryForDraw(drawName, history || []),
    [drawName, history],
  );

  const profile = useMemo(() => {
    if (storedProfile) return storedProfile;
    return buildBaselineGenomicProfile(drawName, pureHistory, globalWeights);
  }, [storedProfile, drawName, pureHistory, globalWeights]);

  const topGenes = useMemo(
    () => profile.geneNodes.filter((g) => !g.isSilenced).slice(0, 5),
    [profile.geneNodes],
  );

  const topCodons = useMemo(
    () => profile.codons.slice(0, 2),
    [profile.codons],
  );

  const selectedGenesSet = useMemo(
    () => new Set(profile.selectedGeneKeys),
    [profile.selectedGeneKeys],
  );
  const selectedCodonsSet = useMemo(
    () => new Set(profile.selectedCodonIds),
    [profile.selectedCodonIds],
  );

  const isManual = profile.inoculationMode !== "AUTO_PROOF_GUARD";

  const handleSelectPreset = (presetId: (typeof GENOMIC_PRESET_DEFINITIONS)[number]["id"]) => {
    audioEngine.play("click");
    if (presetId === "AUTO_OOS") {
      const next = resetGenomicProfileToAuto(drawName);
      showToast("Vecteur Auto-OOS Proof-Guard rétabli.", "info");
      if (next && onAfterInoculate) {
        onAfterInoculate(next.appliedWeights);
      }
      return;
    }
    const next = inoculateGenomicProfile({
      drawName,
      mode: "GENE_BOOST",
      presetId,
    });
    const presetLabel = GENOMIC_PRESET_DEFINITIONS.find((p) => p.id === presetId)?.label || presetId;
    showToast(`Profil génique « ${presetLabel} » inoculé sur L1.`, "success");
    if (next && onAfterInoculate) {
      onAfterInoculate(next.appliedWeights);
    }
  };

  const handleToggleGene = (key: AlgoKey, label: string) => {
    audioEngine.play("click");
    const nextSet = new Set(profile.selectedGeneKeys);
    if (nextSet.has(key)) {
      nextSet.delete(key);
    } else {
      nextSet.add(key);
    }
    if (nextSet.size === 0 && profile.selectedCodonIds.length === 0) {
      resetGenomicProfileToAuto(drawName);
      showToast("Gène retiré · retour au vecteur Auto-OOS.", "info");
      return;
    }
    const next = inoculateGenomicProfile({
      drawName,
      mode: "GENE_BOOST",
      presetId: profile.activePresetId !== "AUTO_OOS" ? profile.activePresetId : undefined,
      selectedGeneKeys: Array.from(nextSet),
      selectedCodonIds: profile.selectedCodonIds,
    });
    showToast(
      nextSet.has(key)
        ? `Gène ${label} inoculé sur les futures prédictions.`
        : `Gène ${label} relâché.`,
      "success",
    );
    if (next && onAfterInoculate) {
      onAfterInoculate(next.appliedWeights);
    }
  };

  const handleToggleCodon = (codonId: string, label: string) => {
    audioEngine.play("click");
    const nextSet = new Set(profile.selectedCodonIds);
    if (nextSet.has(codonId)) {
      nextSet.delete(codonId);
    } else {
      nextSet.add(codonId);
    }
    if (nextSet.size === 0 && profile.selectedGeneKeys.length === 0) {
      resetGenomicProfileToAuto(drawName);
      showToast("Codon retiré · vecteur Auto-OOS rétabli.", "info");
      return;
    }
    const next = inoculateGenomicProfile({
      drawName,
      mode: "CODON_LOCK",
      selectedGeneKeys: profile.selectedGeneKeys,
      selectedCodonIds: Array.from(nextSet),
    });
    showToast(`Codon ${label} modulé sur le simplexe L1.`, "success");
    if (next && onAfterInoculate) {
      onAfterInoculate(next.appliedWeights);
    }
  };

  return (
    <section
      aria-label="Inoculation génique directe sur la prédiction"
      className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3.5 shadow-sm text-left"
    >
      {/* En-tête de la barre d'inoculation */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 border-b border-slate-100 dark:border-slate-800 pb-3">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold text-cyan-700 dark:text-cyan-400">
            <Dna size={14} />
            <span>Application Génique Directe</span>
          </span>
          <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
            ·
          </span>
          <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300 truncate max-w-[240px]">
            {profile.sequenceSignature}
          </span>
          <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
            ·
          </span>
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 dark:text-emerald-400 tabular-nums">
            <ShieldCheck size={12} />
            <span>
              {profile.proofGuard.verdictLabel} (λ={profile.proofGuard.retentionLambda.toFixed(3)})
            </span>
          </span>
          {!profile.hasMachine && (
            <>
              <span className="text-slate-300 dark:text-slate-700" aria-hidden="true">
                ·
              </span>
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                Machine masqué (0%)
              </span>
            </>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isManual && (
            <button
              type="button"
              onClick={() => handleSelectPreset("AUTO_OOS")}
              disabled={isComputing}
              className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <RotateCcw size={11} />
              <span>Rétablir Auto-OOS</span>
            </button>
          )}

          {onAfterInoculate && (
            <button
              type="button"
              onClick={() => onAfterInoculate(profile.appliedWeights)}
              disabled={isComputing || isLoading || pureHistory.length < 5}
              className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
            >
              <Play size={11} />
              <span>{isComputing ? "Calcul..." : "Projeter avec cet ADN"}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              audioEngine.play("click");
              navigateToModule("Genes", "synth");
            }}
            className="px-2.5 py-1.5 rounded-lg bg-cyan-50 hover:bg-cyan-100 dark:bg-cyan-950/50 dark:hover:bg-cyan-900/60 text-cyan-700 dark:text-cyan-300 border border-cyan-200 dark:border-cyan-800/60 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
          >
            <span>Matrice 25 Gènes</span>
            <ArrowRight size={11} />
          </button>
        </div>
      </div>

      {/* Ligne 1 : Préréglages Proof-Guard / Signatures géniques */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mr-1">
          Signature L1 :
        </span>
        {GENOMIC_PRESET_DEFINITIONS.map((preset) => {
          const isActive =
            profile.activePresetId === preset.id &&
            (preset.id === "AUTO_OOS"
              ? profile.inoculationMode === "AUTO_PROOF_GUARD"
              : true);
          return (
            <button
              key={preset.id}
              type="button"
              onClick={() => handleSelectPreset(preset.id)}
              disabled={isComputing}
              title={preset.shortDesc}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer disabled:opacity-50 ${
                isActive
                  ? "bg-cyan-600 border-cyan-600 text-white"
                  : "bg-slate-50 hover:bg-slate-100 dark:bg-slate-950/60 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300"
              }`}
            >
              {preset.label}
            </button>
          );
        })}
      </div>

      {/* Ligne 2 : Top Gènes Promoteurs & Codons Synergiques */}
      {!compact && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
            Promoteurs détectés :
          </span>
          {topGenes.map((g) => {
            const active = selectedGenesSet.has(g.key);
            return (
              <button
                key={g.key}
                type="button"
                onClick={() => handleToggleGene(g.key, g.shortLabel)}
                disabled={isComputing}
                title={`${g.label} · Rang pré-tirage moy. #${g.preDrawMeanWinRank.toFixed(1)}/90 · Lift ${g.preDrawAttributionLift.toFixed(2)}x`}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-mono tabular-nums border inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 ${
                  active
                    ? "bg-indigo-600 border-indigo-600 text-white font-semibold"
                    : "bg-slate-50 hover:bg-slate-100 dark:bg-slate-950/60 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200"
                }`}
              >
                {active ? <Check size={11} /> : <Plus size={11} className="text-cyan-600 dark:text-cyan-400" />}
                <span className="font-sans font-semibold">{g.shortLabel}</span>
                <span className="opacity-85">{g.appliedWeightPct.toFixed(1)}%</span>
              </button>
            );
          })}

          {topCodons.map((codon) => {
            const active = selectedCodonsSet.has(codon.id);
            const label = codon.labels.join(" ⊕ ");
            return (
              <button
                key={codon.id}
                type="button"
                onClick={() => handleToggleCodon(codon.id, label)}
                disabled={isComputing}
                title={`Codon épistasique · Cohésion ${codon.cohesionScore}% · Lift +${(codon.synergyLift * 100).toFixed(1)}%`}
                className={`px-2.5 py-1 rounded-lg text-[11px] border inline-flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 ${
                  active
                    ? "bg-emerald-600 border-emerald-600 text-white font-semibold"
                    : "bg-emerald-50/70 hover:bg-emerald-100 dark:bg-emerald-950/30 dark:hover:bg-emerald-900/40 border-emerald-200 dark:border-emerald-800/50 text-emerald-800 dark:text-emerald-300"
                }`}
              >
                <span>{label}</span>
                <span className="font-mono text-[10px] opacity-80 tabular-nums">
                  {codon.cohesionScore}%
                </span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
};

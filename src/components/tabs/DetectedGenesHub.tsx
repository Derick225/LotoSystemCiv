import React, { useState, useEffect, useMemo, Suspense } from "react";
import {
  Dna,
  ShieldCheck,
  RefreshCw,
  ArrowRight,
  RotateCcw,
  Plus,
  Check,
  ArrowUpDown,
  Search,
  Microscope,
  Radar,
  Activity,
} from "lucide-react";
import {
  useNexusStore,
  useNexusActiveGenomicProfile,
  useNexusGenomicLoadingForDraw,
  useNexusActions,
} from "../../store/useNexusStore";
import {
  buildBaselineGenomicProfile,
  GENOMIC_PRESET_DEFINITIONS,
} from "../../services/prediction/genomicPipelineService";
import {
  CHROMOSOMAL_ARM_SHORT_LABELS,
  ChromosomalArm,
} from "../../shared/algorithmRegistry";
import { AlgoKey } from "../../shared/prediction.types";
import type { AlgoWeights } from "../../types";
import type { MultiLayerGeneDetection } from "../../shared/genomic.types";
import type { GeneExpressionState } from "../../services/prediction/dnaGeneSequenceService";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import { audioEngine } from "../../utils/audioEngine";
import { useToast } from "../ui/Toast";
import { lazyWithRetry } from "../../utils/lazyWithRetry";
import { LocalErrorBoundary } from "../ui/LocalErrorBoundary";

const DnaGeneSequencerPanel = lazyWithRetry(
  () =>
    import("../genomic/DnaGeneSequencerPanel").then((m) => ({
      default: m.DnaGeneSequencerPanel,
    })),
  "DnaGeneSequencerPanel",
);
const UnifiedDnaSieveRadar = lazyWithRetry(
  () =>
    import("../genomic/UnifiedDnaSieveRadar").then((m) => ({
      default: m.UnifiedDnaSieveRadar,
    })),
  "UnifiedDnaSieveRadar",
);
const DrawDnaHistoryViewer = lazyWithRetry(
  () => import("../prediction/DrawDnaHistoryViewer"),
  "DrawDnaHistoryViewer",
);
const DnaPerformanceDriftPanel = lazyWithRetry(
  () => import("../admin/DnaPerformanceDriftPanel"),
  "DnaPerformanceDriftPanel",
);
const ForensicHub = lazyWithRetry(
  () => import("./ForensicHub").then((m) => ({ default: m.ForensicHub })),
  "ForensicHub",
);

type GenesSubTab = "synth" | "sequencer" | "history_dna" | "forensic";
type GeneSortCol =
  | "rank"
  | "appliedWeightPct"
  | "preDrawMeanWinRank"
  | "preDrawAttributionLift"
  | "ebCredibility"
  | "kalmanDriftDelta";

const ARM_BAR_COLORS: Record<ChromosomalArm, string> = {
  STOCHASTIC_INFERENCE: "bg-cyan-500",
  TEMPORAL_CADENCE: "bg-amber-500",
  SPECTRAL_FRACTAL: "bg-indigo-500",
  TOPOLOGICAL_TRANSFER: "bg-emerald-500",
};

const ARM_TEXT_COLORS: Record<ChromosomalArm, string> = {
  STOCHASTIC_INFERENCE: "text-cyan-700 dark:text-cyan-400",
  TEMPORAL_CADENCE: "text-amber-700 dark:text-amber-400",
  SPECTRAL_FRACTAL: "text-indigo-700 dark:text-indigo-400",
  TOPOLOGICAL_TRANSFER: "text-emerald-700 dark:text-emerald-400",
};

const EXPRESSION_META: Record<
  GeneExpressionState,
  { label: string; glyph: string; tone: string }
> = {
  DOMINANT: {
    label: "Dominant",
    glyph: "▲",
    tone: "text-emerald-700 dark:text-emerald-400",
  },
  CO_EXPRESSIVE: {
    label: "Co-expressif",
    glyph: "●",
    tone: "text-cyan-700 dark:text-cyan-400",
  },
  HOMEOSTATIC: {
    label: "Homéostatique",
    glyph: "◆",
    tone: "text-slate-600 dark:text-slate-300",
  },
  REPRESSED: {
    label: "Réprimé",
    glyph: "▼",
    tone: "text-amber-700 dark:text-amber-400",
  },
  SILENCED: {
    label: "Neutralisé",
    glyph: "×",
    tone: "text-slate-400 dark:text-slate-500",
  },
};

const SubLoader = () => (
  <div className="py-20 flex flex-col items-center justify-center gap-3 border border-slate-200 dark:border-slate-800 rounded-2xl bg-white/50 dark:bg-slate-900/40">
    <RefreshCw size={20} className="animate-spin text-cyan-500" />
    <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
      Chargement du module génomique...
    </span>
  </div>
);

export const DetectedGenesHub: React.FC<{ drawName: string }> = ({ drawName }) => {
  const { showToast } = useToast();
  const history = useNexusStore((s) => s.history);
  const globalWeights = useNexusStore((s) => s.globalWeights);
  const activeSubTab = useNexusStore((s) => s.activeSubTab);
  const storedProfile = useNexusActiveGenomicProfile(drawName);
  const isLoading = useNexusGenomicLoadingForDraw(drawName);

  const {
    refreshGenomicProfile,
    inoculateGenomicProfile,
    resetGenomicProfileToAuto,
    applyProvenGenomicWeightsToEngine,
    navigateToModule,
    updateGlobalWeights,
  } = useNexusActions();

  const [subTab, setSubTab] = useState<GenesSubTab>("synth");
  const [sequencerMode, setSequencerMode] = useState<"sq" | "sieve">("sq");
  const [historyMode, setHistoryMode] = useState<"history_dna" | "drift">("history_dna");
  const [forensicInitialTab, setForensicInitialTab] = useState<string>("audits");
  const [forensicInitialSub, setForensicInitialSub] = useState<string | undefined>(undefined);

  const [armFilter, setArmFilter] = useState<"ALL" | ChromosomalArm>("ALL");
  const [stateFilter, setStateFilter] = useState<"ALL" | GeneExpressionState>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [sortCol, setSortCol] = useState<GeneSortCol>("rank");
  const [sortAsc, setSortAsc] = useState(true);
  const [isRecalibrating, setIsRecalibrating] = useState(false);

  const pureHistory = useMemo(
    () => purifyHistoryForDraw(drawName, history || []),
    [drawName, history],
  );

  const profile = useMemo(() => {
    if (storedProfile) return storedProfile;
    return buildBaselineGenomicProfile(drawName, pureHistory, globalWeights);
  }, [storedProfile, drawName, pureHistory, globalWeights]);

  // Synchronisation automatique de la détection multi-couche si seule la baseline existe
  useEffect(() => {
    if (!drawName || drawName === "ALL" || pureHistory.length < 5) return;
    if (storedProfile && !storedProfile.isFallbackBaseline) return;
    const t = setTimeout(() => {
      refreshGenomicProfile(drawName).catch(() => {});
    }, 30);
    return () => clearTimeout(t);
  }, [drawName, pureHistory.length, storedProfile, refreshGenomicProfile]);

  // Routage des sous-onglets depuis navigateToModule
  useEffect(() => {
    if (!activeSubTab) return;
    const sub = activeSubTab.toUpperCase();
    if (sub === "SYNTH" || sub === "DETECTED") {
      setSubTab("synth");
    } else if (
      sub === "SEQUENCER" ||
      sub === "GENE_SEQUENCER" ||
      sub === "EPIGENOME" ||
      sub === "DNA"
    ) {
      setSubTab("sequencer");
      setSequencerMode("sq");
    } else if (sub === "SIEVE_RADAR" || sub === "RADAR") {
      setSubTab("sequencer");
      setSequencerMode("sieve");
    } else if (
      sub === "HISTORY_DNA" ||
      sub === "DNA_HISTORY" ||
      sub === "DNAHISTORY" ||
      sub === "WINNING_DNA" ||
      sub === "DNA_TIRAGES"
    ) {
      setSubTab("history_dna");
      setHistoryMode("history_dna");
    } else if (sub === "DRIFT" || sub === "DNA_DRIFT" || sub === "DRIFT_HEATMAP") {
      setSubTab("history_dna");
      setHistoryMode("drift");
    } else if (
      sub === "FORENSIC" ||
      sub === "AUDIT" ||
      sub === "AUDITS" ||
      sub === "AUTOPSY" ||
      sub === "CLOSEDLOOP" ||
      sub === "FORENSIC_LOGS" ||
      sub === "LOGS" ||
      sub === "TIMEMACHINE"
    ) {
      setSubTab("forensic");
      if (sub === "AUTOPSY" || sub === "CLOSEDLOOP") {
        setForensicInitialTab("closedloop");
        setForensicInitialSub("AUTOPSY");
      } else if (sub === "FORENSIC_LOGS" || sub === "LOGS") {
        setForensicInitialTab("audits");
        setForensicInitialSub("FORENSIC_LOGS");
      } else if (sub === "TIMEMACHINE") {
        setForensicInitialTab("timemachine");
        setForensicInitialSub("TIMEMACHINE");
      } else {
        setForensicInitialTab("audits");
        setForensicInitialSub(undefined);
      }
    }
  }, [activeSubTab]);

  const handleSort = (col: GeneSortCol) => {
    if (sortCol === col) {
      setSortAsc((p) => !p);
    } else {
      setSortCol(col);
      setSortAsc(col === "rank" || col === "preDrawMeanWinRank");
    }
  };

  const filteredGenes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = profile.geneNodes.filter((g) => {
      if (armFilter !== "ALL" && g.chromosomalArm !== armFilter) return false;
      if (stateFilter !== "ALL" && g.expressionState !== stateFilter) return false;
      if (q) {
        const hit =
          g.label.toLowerCase().includes(q) ||
          g.shortLabel.toLowerCase().includes(q) ||
          g.key.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      const va = Number(a[sortCol]) || 0;
      const vb = Number(b[sortCol]) || 0;
      return sortAsc ? va - vb : vb - va;
    });
  }, [profile.geneNodes, armFilter, stateFilter, searchQuery, sortCol, sortAsc]);

  const selectedGenesSet = useMemo(
    () => new Set(profile.selectedGeneKeys),
    [profile.selectedGeneKeys],
  );
  const selectedCodonsSet = useMemo(
    () => new Set(profile.selectedCodonIds),
    [profile.selectedCodonIds],
  );

  const toggleGeneInoculation = (node: MultiLayerGeneDetection) => {
    if (node.isSilenced) return;
    audioEngine.play("click");
    const next = new Set(profile.selectedGeneKeys);
    if (next.has(node.key)) {
      next.delete(node.key);
    } else {
      next.add(node.key);
    }
    if (next.size === 0 && profile.selectedCodonIds.length === 0) {
      resetGenomicProfileToAuto(drawName);
      showToast("Retour au vecteur prouvé Auto-OOS.", "info");
      return;
    }
    inoculateGenomicProfile({
      drawName,
      mode: "GENE_BOOST",
      presetId: profile.activePresetId !== "AUTO_OOS" ? profile.activePresetId : undefined,
      selectedGeneKeys: Array.from(next),
      selectedCodonIds: profile.selectedCodonIds,
    });
  };

  const toggleCodonInoculation = (codonId: string) => {
    audioEngine.play("click");
    const next = new Set(profile.selectedCodonIds);
    if (next.has(codonId)) {
      next.delete(codonId);
    } else {
      next.add(codonId);
    }
    if (next.size === 0 && profile.selectedGeneKeys.length === 0) {
      resetGenomicProfileToAuto(drawName);
      showToast("Codon retiré · vecteur Auto-OOS rétabli.", "info");
      return;
    }
    inoculateGenomicProfile({
      drawName,
      mode: "CODON_LOCK",
      selectedGeneKeys: profile.selectedGeneKeys,
      selectedCodonIds: Array.from(next),
    });
    showToast("Inoculation du codon épistasique appliquée sur le simplexe L1.", "success");
  };

  const handleProofGuardRecalibrate = async () => {
    setIsRecalibrating(true);
    audioEngine.play("scan");
    try {
      const updated = await refreshGenomicProfile(drawName, {
        applyWeightsThroughProofGuard: true,
        force: true,
      });
      audioEngine.play("success");
      showToast(
        updated
          ? `Calibration Proof-Guard appliquée (${updated.sequenceSignature} · λ=${updated.proofGuard.retentionLambda.toFixed(3)}).`
          : "Calibration génomique terminée.",
        "success",
      );
    } catch {
      showToast("Erreur lors de la calibration Proof-Guard.", "error");
    } finally {
      setIsRecalibrating(false);
    }
  };

  const handleApplyToPredictions = async () => {
    audioEngine.play("success");
    await applyProvenGenomicWeightsToEngine(drawName);
    showToast("Gènes actifs projetés vers le moteur de prédictions.", "success");
    navigateToModule("Predictions", "prediction");
  };

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Navigation des 4 vues Génomiques */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto max-w-full">
          {[
            { id: "synth" as GenesSubTab, label: "Détection & Inoculation", icon: Dna },
            { id: "sequencer" as GenesSubTab, label: "Séquenceur & Crible 1–90", icon: Radar },
            { id: "history_dna" as GenesSubTab, label: "Rétro-Audit & Dérive", icon: Activity },
            { id: "forensic" as GenesSubTab, label: "Autopsies & Journaux", icon: Microscope },
          ].map((item) => {
            const Icon = item.icon;
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  audioEngine.play("click");
                  setSubTab(item.id);
                }}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm"
                    : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                }`}
              >
                <Icon size={14} className={active ? "text-cyan-600 dark:text-cyan-400" : ""} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleProofGuardRecalibrate}
            disabled={isRecalibrating || isLoading || pureHistory.length < 5}
            className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-semibold inline-flex items-center gap-2 border border-slate-700 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={13} className={isRecalibrating || isLoading ? "animate-spin text-cyan-400" : "text-cyan-400"} />
            <span>Recalibrer &amp; Appliquer (Proof-Guard)</span>
          </button>

          <button
            type="button"
            onClick={handleApplyToPredictions}
            className="px-3.5 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <span>Projeter sur Prédictions</span>
            <ArrowRight size={13} />
          </button>
        </div>
      </div>

      {/* VUE 1 : DÉTECTION MULTI-COUCHE & INOCULATION */}
      {subTab === "synth" && (
        <div className="space-y-6">
          {/* 4 KPI Scientifiques */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-1">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Rétention Proof-Guard OOS
              </div>
              <div className="text-2xl font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                λ = {profile.proofGuard.retentionLambda.toFixed(3)}
              </div>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                BSS {profile.proofGuard.oosBrierSkillScore >= 0 ? "+" : ""}
                {(profile.proofGuard.oosBrierSkillScore * 100).toFixed(2)}% · p={profile.proofGuard.pValue.toFixed(3)}
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-1">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Rang Pré-Tirage Moyen
              </div>
              <div className="text-2xl font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                #{profile.driftSummary.meanPreDrawWinnerRank.toFixed(1)}
                <span className="text-xs font-normal text-slate-400"> / 90</span>
              </div>
              <div className="text-[11px] font-mono text-cyan-600 dark:text-cyan-400 tabular-nums">
                Capture Top-18 : {profile.driftSummary.top18CaptureRatePct.toFixed(1)}% ({profile.driftSummary.evaluatedDraws} tirages)
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-1">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Dérive &amp; Lissage Kalman
              </div>
              <div className="text-2xl font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                {profile.driftSummary.overallDriftPct.toFixed(1)}%
              </div>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                KL {profile.driftSummary.klDivergence.toFixed(3)} nats · d={profile.proofGuard.dampingFactor.toFixed(2)}
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-1">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Mode Génique Actif
              </div>
              <div className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-1.5 mt-1">
                <ShieldCheck size={16} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="truncate">{profile.proofGuard.verdictLabel}</span>
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate" title={profile.proofGuard.reason}>
                {profile.hasMachine ? "Machine couplé" : "Sans plateau Machine"} · q_min={profile.proofGuard.qValueMin.toFixed(3)}
              </div>
            </div>
          </div>

          {/* Layout Asymétrique 30% Filtres & Codons / 70% Matrice des 25 Gènes */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Colonne Gauche (4 cols) */}
            <aside className="lg:col-span-4 space-y-5">
              {/* 4 Bras Chromosomiques */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                    4 Bras Chromosomiques
                  </h4>
                  {armFilter !== "ALL" && (
                    <button
                      type="button"
                      onClick={() => setArmFilter("ALL")}
                      className="text-[11px] font-medium text-cyan-600 dark:text-cyan-400 cursor-pointer"
                    >
                      Tout voir
                    </button>
                  )}
                </div>
                <div className="space-y-2">
                  {(Object.keys(profile.armDistribution) as ChromosomalArm[]).map((arm) => {
                    const info = profile.armDistribution[arm];
                    const active = armFilter === arm;
                    return (
                      <button
                        key={arm}
                        type="button"
                        onClick={() => {
                          audioEngine.play("click");
                          setArmFilter(active ? "ALL" : arm);
                        }}
                        className={`w-full text-left p-2.5 rounded-xl border transition-colors cursor-pointer ${
                          active
                            ? "bg-cyan-50 dark:bg-slate-800 border-cyan-500"
                            : "bg-slate-50 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700"
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs font-medium">
                          <span className={ARM_TEXT_COLORS[arm]}>
                            {CHROMOSOMAL_ARM_SHORT_LABELS[arm]}
                          </span>
                          <span className="font-mono text-slate-700 dark:text-slate-200 tabular-nums">
                            {(info.weightShare * 100).toFixed(1)}%
                          </span>
                        </div>
                        <div className="w-full h-1.5 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden mt-1.5">
                          <div
                            className={`h-full ${ARM_BAR_COLORS[arm]}`}
                            style={{ width: `${Math.min(100, Math.max(2, info.weightShare * 100))}%` }}
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Profils d'Inoculation Rapide */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                    Inoculation Génique Rapide
                  </h4>
                  {profile.inoculationMode !== "AUTO_PROOF_GUARD" && (
                    <button
                      type="button"
                      onClick={() => {
                        audioEngine.play("click");
                        resetGenomicProfileToAuto(drawName);
                      }}
                      className="text-[11px] font-medium text-slate-600 dark:text-slate-300 hover:text-cyan-500 inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw size={11} /> Auto-OOS
                    </button>
                  )}
                </div>
                <div className="space-y-1.5">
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
                        onClick={() => {
                          audioEngine.play("click");
                          if (preset.id === "AUTO_OOS") {
                            resetGenomicProfileToAuto(drawName);
                          } else {
                            inoculateGenomicProfile({
                              drawName,
                              mode: "GENE_BOOST",
                              presetId: preset.id,
                            });
                          }
                        }}
                        className={`w-full text-left p-2.5 rounded-xl border transition-colors cursor-pointer ${
                          isActive
                            ? "bg-cyan-50 dark:bg-cyan-950/40 border-cyan-500/70"
                            : "bg-slate-50 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-900 dark:text-white">
                          <span>{preset.label}</span>
                          {isActive && <Check size={13} className="text-cyan-600 dark:text-cyan-400 shrink-0" />}
                        </div>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                          {preset.shortDesc}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Codons Épistasiques Détectés */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                    Codons Synergiques ({profile.codons.length})
                  </h4>
                  <span className="text-[11px] font-mono text-slate-400">CLR · OOS</span>
                </div>
                {profile.codons.length === 0 ? (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Aucun codon épistasique saillant sur cet historique. Recalibrez ou enrichissez les autopsies pour détecter des synergies.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {profile.codons.slice(0, 6).map((codon) => {
                      const active = selectedCodonsSet.has(codon.id);
                      return (
                        <div
                          key={codon.id}
                          className={`p-3 rounded-xl border transition-colors space-y-2 ${
                            active
                              ? "bg-cyan-50 dark:bg-cyan-950/30 border-cyan-500"
                              : "bg-slate-50 dark:bg-slate-950/60 border-slate-200 dark:border-slate-800"
                          }`}
                        >
                          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
                            <span className={ARM_TEXT_COLORS[codon.arm]}>
                              {CHROMOSOMAL_ARM_SHORT_LABELS[codon.arm]}
                            </span>
                            <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                              Cohésion {codon.cohesionScore}%
                            </span>
                          </div>
                          <div className="text-xs font-semibold text-slate-900 dark:text-white">
                            {codon.labels.join(" ⊕ ")}
                          </div>
                          <div className="flex items-center justify-between pt-1">
                            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                              Masse {(codon.combinedWeight * 100).toFixed(1)}% · Lift +{(codon.synergyLift * 100).toFixed(1)}%
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleCodonInoculation(codon.id)}
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer transition-colors ${
                                active
                                  ? "bg-cyan-600 text-white"
                                  : "bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-cyan-500"
                              }`}
                            >
                              {active ? "Codon Actif" : "Inoculer Codon"}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </aside>

            {/* Zone Centrale (8 cols) : Tableau Causal des 25 Gènes */}
            <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    Registre Causal des 25 Gènes ({filteredGenes.length} / {profile.geneNodes.length})
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Activez ou modulez un gène pour l&apos;inoculer continûment sur le simplexe L1 des futures prédictions.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Rechercher un gène..."
                      className="pl-8 pr-3 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-cyan-500"
                    />
                  </div>

                  <select
                    value={stateFilter}
                    onChange={(e) => setStateFilter(e.target.value as "ALL" | GeneExpressionState)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-200 focus:outline-none focus:border-cyan-500"
                  >
                    <option value="ALL">Tous états</option>
                    <option value="DOMINANT">Dominants</option>
                    <option value="CO_EXPRESSIVE">Co-expressifs</option>
                    <option value="HOMEOSTATIC">Homéostatiques</option>
                    <option value="REPRESSED">Réprimés</option>
                    <option value="SILENCED">Neutralisés</option>
                  </select>
                </div>
              </div>

              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-[11px] font-mono text-slate-500 dark:text-slate-400 uppercase">
                      <th className="py-2.5 px-3">
                        <button type="button" onClick={() => handleSort("rank")} className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer">
                          Rang <ArrowUpDown size={11} />
                        </button>
                      </th>
                      <th className="py-2.5 px-3">Gène Algorithmique</th>
                      <th className="py-2.5 px-3 text-right">
                        <button type="button" onClick={() => handleSort("appliedWeightPct")} className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer">
                          Poids L1 <ArrowUpDown size={11} />
                        </button>
                      </th>
                      <th className="py-2.5 px-3 text-right">
                        <button type="button" onClick={() => handleSort("preDrawMeanWinRank")} className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer">
                          Rang Pré-Tirage <ArrowUpDown size={11} />
                        </button>
                      </th>
                      <th className="py-2.5 px-3 text-right">
                        <button type="button" onClick={() => handleSort("preDrawAttributionLift")} className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer">
                          Lift <ArrowUpDown size={11} />
                        </button>
                      </th>
                      <th className="py-2.5 px-3 text-right">
                        <button type="button" onClick={() => handleSort("ebCredibility")} className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer">
                          EB / WY <ArrowUpDown size={11} />
                        </button>
                      </th>
                      <th className="py-2.5 px-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {filteredGenes.map((node) => {
                      const exp = EXPRESSION_META[node.expressionState];
                      const isInoculated = selectedGenesSet.has(node.key);
                      const weightChanged = Math.abs(node.appliedWeightPct - node.provenWeightPct) >= 0.05;
                      return (
                        <tr
                          key={node.key}
                          className={`transition-colors ${
                            node.isSilenced
                              ? "opacity-55 bg-slate-50/50 dark:bg-slate-950/30"
                              : isInoculated
                                ? "bg-cyan-50/70 dark:bg-cyan-950/25"
                                : "hover:bg-slate-50 dark:hover:bg-slate-950/40"
                          }`}
                        >
                          <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            #{node.rank}
                          </td>
                          <td className="py-2.5 px-3 min-w-[200px]">
                            <div className="font-semibold text-slate-900 dark:text-white">
                              {node.label}
                            </div>
                            <div className="flex items-center gap-2 text-[11px]">
                              <span className={ARM_TEXT_COLORS[node.chromosomalArm]}>
                                {CHROMOSOMAL_ARM_SHORT_LABELS[node.chromosomalArm]}
                              </span>
                              <span className="text-slate-300 dark:text-slate-700">·</span>
                              <span className={exp.tone}>
                                {exp.glyph} {exp.label}
                              </span>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                            <div className="font-bold text-slate-900 dark:text-white">
                              {node.appliedWeightPct.toFixed(2)}%
                            </div>
                            {weightChanged && (
                              <div className="text-[10px] text-cyan-600 dark:text-cyan-400">
                                prouvé {node.provenWeightPct.toFixed(2)}%
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                            #{node.preDrawMeanWinRank.toFixed(1)}/90
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                            <span
                              className={
                                node.preDrawAttributionLift >= 1.1
                                  ? "text-emerald-600 dark:text-emerald-400 font-semibold"
                                  : node.preDrawAttributionLift < 0.9
                                    ? "text-amber-600 dark:text-amber-400"
                                    : "text-slate-600 dark:text-slate-300"
                              }
                            >
                              {node.preDrawAttributionLift.toFixed(2)}x
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {(node.ebCredibility * 100).toFixed(0)}% · Z={node.oosProofZ.toFixed(2)}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            {node.isSilenced ? (
                              <span className="text-[11px] font-mono text-slate-400">
                                {node.key === AlgoKey.MACHINE_TRANSFER && !profile.hasMachine
                                  ? "Sans Machine"
                                  : "Silencieux"}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => toggleGeneInoculation(node)}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 transition-colors cursor-pointer ${
                                  isInoculated
                                    ? "bg-cyan-600 text-white"
                                    : "bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700"
                                }`}
                              >
                                {isInoculated ? <Check size={11} /> : <Plus size={11} />}
                                <span>{isInoculated ? "Actif" : "Inoculer"}</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* VUE 2 : SÉQUENCEUR EPIGENOME-SQ & CRIBLE 1-90 */}
      {subTab === "sequencer" && (
        <div className="space-y-4">
          <div className="flex items-center gap-2 bg-slate-100 dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-800 w-max">
            <button
              type="button"
              onClick={() => setSequencerMode("sq")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                sequencerMode === "sq"
                  ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm"
                  : "text-slate-500 dark:text-slate-400"
              }`}
            >
              Séquenceur Épistasique (EpiGenome-SQ)
            </button>
            <button
              type="button"
              onClick={() => setSequencerMode("sieve")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                sequencerMode === "sieve"
                  ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm"
                  : "text-slate-500 dark:text-slate-400"
              }`}
            >
              Crible ADN Boules (1–90)
            </button>
          </div>
          <LocalErrorBoundary name="SequencerView">
            <Suspense fallback={<SubLoader />}>
              {sequencerMode === "sq" ? (
                <DnaGeneSequencerPanel drawName={drawName} />
              ) : (
                <UnifiedDnaSieveRadar drawName={drawName} sieveOnly />
              )}
            </Suspense>
          </LocalErrorBoundary>
        </div>
      )}

      {/* VUE 3 : RÉTRO-AUDIT GAGNANTS & DÉRIVE KALMAN */}
      {subTab === "history_dna" && (
        <div className="space-y-4">
          <div className="flex items-center gap-2 bg-slate-100 dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-800 w-max">
            <button
              type="button"
              onClick={() => setHistoryMode("history_dna")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                historyMode === "history_dna"
                  ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm"
                  : "text-slate-500 dark:text-slate-400"
              }`}
            >
              ADN Gagnants par Tirage &amp; Rétro-Audit
            </button>
            <button
              type="button"
              onClick={() => setHistoryMode("drift")}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                historyMode === "drift"
                  ? "bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm"
                  : "text-slate-500 dark:text-slate-400"
              }`}
            >
              Dérive de Performance &amp; Kalman
            </button>
          </div>
          <LocalErrorBoundary name="HistoryDnaView">
            <Suspense fallback={<SubLoader />}>
              {historyMode === "history_dna" ? (
                <DrawDnaHistoryViewer drawName={drawName} history={history} />
              ) : (
                <DnaPerformanceDriftPanel
                  drawName={drawName}
                  history={history}
                  activeWeights={profile.appliedWeights}
                  onWeightsUpdated={async (w: AlgoWeights) => {
                    await updateGlobalWeights(w, drawName);
                    await refreshGenomicProfile(drawName, { force: true });
                  }}
                />
              )}
            </Suspense>
          </LocalErrorBoundary>
        </div>
      )}

      {/* VUE 4 : AUTOPSIES, BOUCLE FERMÉE & JOURNAUX */}
      {subTab === "forensic" && (
        <LocalErrorBoundary name="ForensicView">
          <Suspense fallback={<SubLoader />}>
            <ForensicHub
              drawName={drawName}
              initialTab={forensicInitialTab}
              initialSubView={forensicInitialSub}
            />
          </Suspense>
        </LocalErrorBoundary>
      )}
    </div>
  );
};

export default DetectedGenesHub;

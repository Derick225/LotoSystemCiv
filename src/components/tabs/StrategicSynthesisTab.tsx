import React, { useState, useEffect, useMemo } from "react";
import { useNexusStore } from "../../store/useNexusStore";
import { generateGlobalForensicSynthesis } from "../../services/geminiService";
import { getLocalForensicReports } from "../../services/postPredictionAnalysisService";
import {
  drawHasMachineNumbers,
  getPrimaryInterDrawFamily,
  isDrawInInterDrawFamily,
} from "../../constants";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import { ForensicReport } from "../../types";
import { LABELS_MAP } from "../../hooks/useAlgorithmSync";
import { ACTIVE_ALGO_COUNT, AlgoKey } from "../../shared/prediction.types";
import {
  formatForcedOutsiderLabel,
  PREDICTION_SOURCE_LABELS,
} from "../../services/prediction/engineConfig";
import {
  resolveLiveEpigenomeGuidance,
  type LiveEpigenomeGuidance,
} from "../../services/prediction/epigenomeLiveAdapter";
import type {
  DnaGeneProofStatus,
  EpigenomeDetectionSeverity,
} from "../../services/prediction/dnaGeneSequenceService";
import {
  buildAllChannelGovernanceRows,
  computeWeightDistributionStats,
} from "./strategicSynthesisHelpers";
import {
  BrainCircuit,
  Zap,
  Compass,
  RefreshCw,
  CheckCircle2,
  Info,
  Sliders,
  Layers,
  LineChart,
  ShieldAlert,
  Calendar,
  Dna,
  ArrowUpRight,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { audioEngine } from "../../utils/audioEngine";
import { useToast } from "../ui/Toast";
import {
  ResponsiveContainer,
  RadarChart,
  PolarGrid,
  PolarAngleAxis,
  PolarRadiusAxis,
  Radar,
  Tooltip,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Legend,
} from "recharts";

const PROOF_META: Record<
  DnaGeneProofStatus,
  { label: string; glyph: string; toneClass: string }
> = {
  VALIDATED_WY: { label: "Validé WY", glyph: "●", toneClass: "text-emerald-400" },
  EMERGING_FDR: { label: "Émergent FDR", glyph: "◆", toneClass: "text-cyan-400" },
  NEUTRAL_H0: { label: "Neutre H0", glyph: "·", toneClass: "text-slate-400" },
  UNDERPERFORMING: { label: "Sous H0", glyph: "▲", toneClass: "text-amber-400" },
  EXCLUDED_NO_DATA: { label: "Exclu", glyph: "✖", toneClass: "text-slate-500" },
};

const INTEGRITY_META: Record<
  EpigenomeDetectionSeverity,
  { label: string; glyph: string; toneClass: string }
> = {
  NOMINAL: { label: "Nominal", glyph: "●", toneClass: "text-emerald-400" },
  WATCH: { label: "Vigilance", glyph: "◆", toneClass: "text-cyan-400" },
  WARNING: { label: "Alerte", glyph: "▲", toneClass: "text-amber-400" },
  CRITICAL: { label: "Critique", glyph: "✖", toneClass: "text-rose-400" },
};

export const StrategicSynthesisTab: React.FC<{ drawName: string }> = ({
  drawName,
}) => {
  const { showToast } = useToast();
  const rawHistory = useNexusStore((state) => state.history);
  const lastPrediction = useNexusStore((state) => state.lastPrediction);
  const globalRegime = useNexusStore((state) => state.regime);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const activePolicy = useNexusStore((state) => state.activeStrategicPosture);
  const setStrategicPosture = useNexusStore((state) => state.setStrategicPosture);
  const forcedOutsiderCount = useNexusStore((state) => state.forcedOutsiderCount);
  const navigateToModule = useNexusStore((state) => state.navigateToModule);

  const history = useMemo(
    () => purifyHistoryForDraw(drawName, rawHistory),
    [drawName, rawHistory],
  );
  const hasMachine = useMemo(
    () => drawHasMachineNumbers(drawName, history),
    [drawName, history],
  );

  const [epigenomeGuidance, setEpigenomeGuidance] =
    useState<LiveEpigenomeGuidance | null>(null);
  const [epigenomeLoading, setEpigenomeLoading] = useState(false);
  const [channelFilter, setChannelFilter] = useState<
    "ALL" | "MODULATED" | "PROVEN" | "FLAGGED"
  >("ALL");

  useEffect(() => {
    let active = true;
    if (!drawName || history.length < 5) {
      setEpigenomeGuidance(null);
      return;
    }
    setEpigenomeLoading(true);
    resolveLiveEpigenomeGuidance({
      drawName,
      history,
      baseWeights: globalWeights,
    })
      .then((res) => {
        if (active) setEpigenomeGuidance(res);
      })
      .catch(() => {
        if (active) setEpigenomeGuidance(null);
      })
      .finally(() => {
        if (active) setEpigenomeLoading(false);
      });
    return () => {
      active = false;
    };
  }, [drawName, history, globalWeights]);

  const [synthesis, setSynthesis] = useState<{
    synthesis: string;
    focalPoints: string[];
    overallCalibration: string;
    // Origine du texte : synthèse consolidée des autopsies locales vs composition directe.
    source: "local_forensic" | "local";
  } | null>(null);
  const [loading, setLoading] = useState(false);

  // States for simple and precise dataset tracking
  const [reports, setReports] = useState<ForensicReport[]>([]);
  const [allReports, setAllReports] = useState<ForensicReport[]>([]);
  const [selectedMetric, setSelectedMetric] = useState<
    "entropy" | "brier"
  >("entropy");

  useEffect(() => {
    const family = getPrimaryInterDrawFamily(drawName);
    const fetchReports = async () => {
      const rawReports = (await getLocalForensicReports()) || [];
      // ISOLATION INTER-FAMILLES (AGENTS.md) : l'agrégat affiché (courbes, compteurs) ne
      // croise JAMAIS deux familles étanches. Hors-famille => périmètre réduit au tirage actif.
      const scopedReports = family
        ? rawReports.filter((r) => isDrawInInterDrawFamily(r.drawName, family.id))
        : rawReports.filter((r) => r.drawName === drawName);
      setAllReports(scopedReports);
      setReports(rawReports.filter((r) => r.drawName === drawName));
    };
    fetchReports();
  }, [drawName]);

  // Prédiction affichable : uniquement si elle appartient au tirage actif (ou si elle n'est
  // pas étiquetée). Aucune valeur de secours n'est fabriquée : sans prédiction, l'UI le dit.
  const activePrediction = useMemo(() => {
    if (
      lastPrediction &&
      (!lastPrediction.drawName || lastPrediction.drawName === drawName)
    ) {
      return lastPrediction;
    }
    return null;
  }, [lastPrediction, drawName]);

  // Contrefactuel RÉEL : extrait du rapport forensic le plus récent du tirage (ou de sa famille)
  // qui en contient. L'énoncé what-if n'est plus rédigé à la main — il est reconstruit à partir
  // des champs mesurés par le moteur (canal, poids avant/après, numéros capturés, gain).
  const latestCounterfactual = useMemo(() => {
    const source = reports.length > 0 ? reports : allReports;
    if (source.length === 0) return null;
    const sorted = [...source].sort(
      (a, b) =>
        new Date(b.timestamp || b.date || 0).getTime() -
        new Date(a.timestamp || a.date || 0).getTime(),
    );
    for (const report of sorted) {
      const cf = (report.counterfactuals || [])
        .filter(
          (c) =>
            typeof c.improvement === "number" && Number.isFinite(c.improvement),
        )
        .sort((a, b) => b.improvement - a.improvement)[0];
      if (cf) return { cf, report };
    }
    return null;
  }, [reports, allReports]);

  const runAnalysis = async () => {
    if (history.length < 15) {
      showToast(
        "Dataset insuffisant pour une synthèse stratégique (Min 15 tirages).",
        "error",
      );
      return;
    }

    audioEngine.play("scan");
    setLoading(true);
    try {
      // Consolidation locale déterministe à partir des rapports médico-légaux persistés
      const result = await generateGlobalForensicSynthesis(reports);
      if (result) {
        setSynthesis({ ...result, source: "local_forensic" });
        audioEngine.play("success");
        showToast("Synthèse Stratégique générée.", "success");
      } else {
        // Composition locale déterministe : elle ne reformule QUE des grandeurs réellement
        // mesurées (posture active, régime, distribution des poids d'ADN, contrefactuel
        // persisté). Les anciens énoncés (« les couches de Fourier et le filtre bayésien
        // convergent », « résidus asymétriques détectés sur les tirages récents ») affirmaient
        // des mesures qui n'avaient pas été faites : ils sont supprimés.
        const hurst =
          typeof globalRegime?.hurst === "number" &&
          Number.isFinite(globalRegime.hurst)
            ? globalRegime.hurst
            : null;
        const entropy =
          typeof globalRegime?.entropy === "number" &&
          Number.isFinite(globalRegime.entropy)
            ? globalRegime.entropy
            : null;
        const regimeLabel = globalRegime?.regime ?? null;
        const cf = latestCounterfactual?.cf ?? null;

        const regimeSentence =
          regimeLabel === null
            ? `Aucun régime n'est classé pour ${drawName} : l'historique de ce tirage n'est pas encore suffisant pour une mesure.`
            : `Le régime classé est ${regimeLabel.toUpperCase()}, mesuré sur ${history.length} tirages de ce périmètre, avec ${
                hurst === null
                  ? "un exposant de Hurst indisponible"
                  : `un exposant de Hurst H = ${hurst.toFixed(3)}, soit un écart de ${(Math.abs(hurst - 0.5) * 2).toFixed(3)} à la marche aléatoire (H = 0.500)`
              }${
                entropy === null
                  ? ""
                  : ` et une entropie de ${entropy.toFixed(3)}`
              }.`;

        const weightSentence = weightStats
          ? `La masse de poids se répartit sur ${weightStats.count} canaux avec une entropie normalisée de ${weightStats.entropyNormalized.toFixed(3)} (${weightStats.effectiveChannels.toFixed(1)} canaux effectifs) ; le canal dominant est ${weightStats.dominant.name.replace(/_/g, " ")} à ${(weightStats.dominant.share * 100).toFixed(1)}% de la masse, contre ${(weightStats.uniformShare * 100).toFixed(1)}% en répartition uniforme.`
          : `La distribution des poids d'ADN n'est pas disponible pour ce tirage : aucune concentration ne peut être évaluée.`;

        const focalPoints: string[] = [];
        if (weightStats) {
          focalPoints.push(
            `Concentration ${weightStats.dominant.name.replace(/_/g, " ")} : ${(weightStats.dominant.share * 100).toFixed(1)}% de la masse contre ${(weightStats.uniformShare * 100).toFixed(1)}% attendus en uniforme`,
          );
          focalPoints.push(
            `Diversification effective : ${weightStats.effectiveChannels.toFixed(1)} canaux porteurs sur ${weightStats.count}, ${weightStats.underWeighted} sous la part uniforme`,
          );
        } else {
          focalPoints.push(
            "Poids d'ADN indisponibles : lancez une analyse pour alimenter la distribution",
          );
        }
        focalPoints.push(
          hurst === null
            ? "Exposant de Hurst non mesuré : aucune déviation de régime ne peut être revendiquée"
            : `Régime ${regimeLabel ?? "non classé"} : H = ${hurst.toFixed(3)}, écart de ${(Math.abs(hurst - 0.5) * 2).toFixed(3)} à la marche aléatoire`,
        );
        focalPoints.push(
          cf
            ? `Contrefactuel mesuré — ${cf.algo.replace(/_/g, " ")} : poids ${cf.originalWeight.toFixed(3)} → ${cf.optimalWeight.toFixed(3)}, ${cf.improvement.toFixed(2)} pts de rappel supplémentaires`
            : "Aucun contrefactuel persisté dans ce périmètre : aucun scénario what-if n'est simulé",
        );

        setSynthesis({
          synthesis: `Le système Nexus opère en posture de [${activePolicy.toUpperCase()}] (« ${policyDetails[activePolicy].title} »). ${regimeSentence} ${weightSentence} Cette composition est produite localement à partir des mesures ci-dessus : aucun modèle cloud n'a répondu et aucun énoncé non mesuré n'y est ajouté.`,
          focalPoints,
          overallCalibration: policyDetails[activePolicy].title,
          source: "local",
        });
        showToast("Synthèse locale déterministe générée (sans modèle cloud).", "info");
      }
    } catch (e) {
      showToast("Échec de la synthèse IA.", "error");
    } finally {
      setLoading(false);
    }
  };

  // Descriptions des postures stratégiques alignées sur le quota d'outsiders unifié :
  // Auto = null (thermodynamique adaptatif), Safe = 0, Équilibre = 1, Spéculatif = 2.
  const policyDetails = {
    auto: {
      title: "Auto (Thermodynamique)",
      desc: "Quota d'outsiders piloté automatiquement par l'entropie de Shannon, l'exposant de Hurst et la confiance de dérive EpiGenome-SQ du tirage actif.",
    },
    balance: {
      title: "Équilibre Cognitif",
      desc: "Poids équilibrés avec 1 outsider forcé. Calibre l'appareil prédictif sur l'équilibre géométrique, l'entropie globale et les transitions de Markov.",
    },
    safe: {
      title: "Préservation de Capital",
      desc: "Aversion stricte au risque (0 outsider forcé). Privilégie la convergence fréquentielle et bayésienne à variance minimale.",
    },
    growth: {
      title: "Exploration Spectrale",
      desc: "Exploration active des singularités (2 outsiders forcés). Accentue la couverture des écarts longs et des déviations harmoniques.",
    },
  };

  // Performance Trend Tracker Chart Data.
  // SÉRIES 100% RÉELLES : chaque point provient d'un rapport forensic persisté. Les métriques
  // absentes restent `null` (trou dans la courbe) au lieu d'être remplacées par une valeur
  // inventée. Aucune série synthétique n'est générée : sans données, on l'affiche explicitement.
  const chartData = useMemo(() => {
    return [...allReports].slice(-10).map((r, i) => ({
      name: r.drawName || `T-${allReports.length - 1 - i}`,
      entropy: typeof r.shannon_entropy === "number" ? r.shannon_entropy : null,
      brier: typeof r.brier_score === "number" ? r.brier_score : null,
    }));
  }, [allReports]);

  const hasChartData = useMemo(
    () =>
      chartData.some(
        (d) => d.entropy !== null || d.brier !== null,
      ),
    [chartData],
  );

  const channelGovernance = useMemo(
    () =>
      buildAllChannelGovernanceRows({
        drawName,
        baseWeights: globalWeights,
        guidance: epigenomeGuidance,
        hasMachine,
      }),
    [drawName, globalWeights, epigenomeGuidance, hasMachine],
  );

  // Statistiques réelles de la distribution des poids d'ADN (base persistée + régulé live)
  const weightStats = useMemo(
    () => computeWeightDistributionStats(channelGovernance.baseNormalized),
    [channelGovernance.baseNormalized],
  );
  const regulatedStats = useMemo(
    () => computeWeightDistributionStats(channelGovernance.regulatedNormalized),
    [channelGovernance.regulatedNormalized],
  );

  const filteredChannels = useMemo(() => {
    const rows = channelGovernance.rows;
    if (channelFilter === "MODULATED") {
      return rows.filter((r) => Math.abs(r.deltaPct) >= 0.01);
    }
    if (channelFilter === "PROVEN") {
      return rows.filter(
        (r) =>
          r.proofStatus === "VALIDATED_WY" || r.proofStatus === "EMERGING_FDR",
      );
    }
    if (channelFilter === "FLAGGED") {
      return rows.filter(
        (r) =>
          r.integrityStatus === "WARNING" ||
          r.integrityStatus === "CRITICAL" ||
          r.proofStatus === "UNDERPERFORMING" ||
          r.isLockedZero,
      );
    }
    return rows;
  }, [channelGovernance.rows, channelFilter]);

  // Active recalibration checkpoints — chaque valeur affichée est dérivée des poids réels,
  // du régime mesuré ou de la politique active. Les anciens libellés inventés
  // ("λ = 2.45", "Gain +15%", "Window 30", "Variance Z") ont été retirés.
  const systemDirectives = useMemo(() => {
    const list: {
      algo: string;
      metric: string;
      type: string;
      description: string;
      severity: number | null;
    }[] = [];

    if (weightStats) {
      list.push({
        algo: weightStats.dominant.name.replace(/_/g, " "),
        metric: `${(weightStats.dominant.share * 100).toFixed(1)}%`,
        type: "CONCENTRATION_MAJEURE",
        description: `Canal dominant de l'ADN algorithmique : ${(weightStats.dominant.share * 100).toFixed(1)}% de la masse de poids, pour ${(weightStats.uniformShare * 100).toFixed(1)}% attendus en répartition uniforme.`,
        severity: weightStats.concentration,
      });

      list.push({
        algo: "Couverture de l'ADN",
        metric: `${weightStats.effectiveChannels.toFixed(1)} / ${weightStats.count}`,
        type: "DIVERSIFICATION_EFFECTIVE",
        description: `${weightStats.count - weightStats.underWeighted} canaux au-dessus de la part uniforme (${(weightStats.uniformShare * 100).toFixed(1)}%). Entropie normalisée de la distribution : ${weightStats.entropyNormalized.toFixed(3)}.`,
        severity: 1 - weightStats.entropyNormalized,
      });
    }

    const hurst = globalRegime?.hurst;
    if (typeof hurst === "number" && Number.isFinite(hurst)) {
      // Écart continu à la marche aléatoire (H = 0.5) : 0 = pur hasard, 1 = dynamique
      // totalement persistante ou totalement moyenne-réversive.
      const persistence = Math.min(1, Math.abs(hurst - 0.5) * 2);
      list.push({
        algo: "Régime Stochastique",
        metric: `H = ${hurst.toFixed(3)}`,
        type: persistence >= 0.5 ? "DERIVE_PERSISTANTE" : "PROCHE_MARCHE_ALEATOIRE",
        description:
          hurst > 0.5
            ? `Exposant de Hurst supérieur à 0.5 : persistance mesurée sur l'historique de la famille active.`
            : `Exposant de Hurst inférieur à 0.5 : retour à la moyenne mesuré sur l'historique de la famille active.`,
        severity: persistence,
      });
    }

    const postureLabel =
      activePolicy === "auto"
        ? "Auto (Thermodynamique)"
        : activePolicy === "safe"
          ? "Préservation"
          : activePolicy === "growth"
            ? "Spéculatif"
            : "Équilibre";
    list.push({
      algo: `Posture ${postureLabel}`,
      metric: formatForcedOutsiderLabel(forcedOutsiderCount),
      type: "ORIENTATION_POSTURALE",
      description: policyDetails[activePolicy].desc,
      severity:
        forcedOutsiderCount === null || forcedOutsiderCount === undefined
          ? null
          : Math.min(1, forcedOutsiderCount / 4),
    });

    return list;
  }, [weightStats, globalRegime, activePolicy, forcedOutsiderCount]);

  // Radar Data — Couvre les 25 canaux canoniques (LABELS_MAP) et compare poids base vs régulé EpiGenome-SQ
  const radarData = useMemo(() => {
    if (!weightStats) return [];
    const activeRows = channelGovernance.rows.filter(
      (row) => row.baseWeight > 0 || row.regulatedWeight > 0,
    );
    const maxVal = Math.max(
      1,
      ...activeRows.slice(0, 8).flatMap((r) => [r.baseWeightPct, r.regulatedWeightPct]),
    );
    const domainCeiling = Math.ceil(maxVal * 1.15);
    return activeRows.slice(0, 8).map((row) => ({
      subject:
        (LABELS_MAP[row.key] || row.label).length > 18
          ? `${(LABELS_MAP[row.key] || row.label).slice(0, 16)}…`
          : LABELS_MAP[row.key] || row.label,
      fullLabel: LABELS_MAP[row.key] || row.label,
      base: row.baseWeightPct,
      regulated: row.regulatedWeightPct,
      fullMark: domainCeiling,
    }));
  }, [channelGovernance.rows, weightStats]);


  return (
    <div className="space-y-8 animate-fade-in pb-20">
      {/* Executive Strategic Header */}
      <div className="bg-slate-900 rounded-3xl p-8 md:p-10 border border-slate-800 shadow-2xl relative overflow-hidden group">
        <div className="absolute top-0 right-0 w-96 h-96 bg-indigo-500/10 rounded-full blur-[100px] -mr-32 -mt-32"></div>
        <div className="absolute bottom-0 left-0 w-64 h-64 bg-emerald-500/5 rounded-full blur-[80px] -ml-20 -mb-20"></div>

        <div className="relative z-10 flex flex-col lg:flex-row justify-between items-stretch gap-8">
          <div className="flex-1 space-y-6 flex flex-col justify-between">
            <div>
              <div className="inline-flex items-center gap-2 text-indigo-300 mb-3">
                <BrainCircuit size={14} className="text-indigo-400" />
                <span className="text-[10px] font-mono font-bold tracking-widest uppercase">
                  Decision Boardroom · {ACTIVE_ALGO_COUNT} Canaux · EpiGenome-SQ Live
                </span>
              </div>

              <h2 className="text-4xl md:text-5xl font-black text-white tracking-tighter leading-none mb-4">
                Synthèse{" "}
                <span className="text-transparent bg-clip-text bg-gradient-to-r from-indigo-400 to-emerald-400">
                  Stratégique IA
                </span>
              </h2>
              <p className="text-slate-400 max-w-xl text-sm font-medium leading-relaxed">
                Croisez l'audit macro-forensic, la posture structurelle et les
                dérives locales du flux stochastique afin d'ajuster
                l'orientation du moteur d'équilibrage Nexus.
              </p>
            </div>

            {/* Interactive Posturing Policy Tool */}
            <div className="bg-black/45 p-4 rounded-2xl border border-slate-800 flex flex-col gap-3 max-w-xl">
              <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest flex items-center gap-1.5">
                <Sliders size={12} className="text-indigo-400" /> Choisir la
                Posture Executive
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {(["auto", "balance", "safe", "growth"] as const).map((p) => (
                  <button
                    key={p}
                    onClick={() => {
                      audioEngine.play("click");
                      setStrategicPosture(p);
                    }}
                    className={`px-3 py-2.5 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all border cursor-pointer ${
                      activePolicy === p
                        ? "bg-indigo-600 border-indigo-400 text-white shadow-lg"
                        : "bg-slate-900 border-slate-800 text-slate-400 hover:text-white hover:bg-slate-800"
                    }`}
                  >
                    {p === "auto"
                      ? "Auto (Θ)"
                      : p === "balance"
                        ? "Équilibre"
                        : p === "safe"
                          ? "Préservation"
                          : "Spéculatif"}
                  </button>
                ))}
              </div>
              <div className="mt-2.5 flex items-center justify-between text-[10px] font-mono bg-slate-950/70 px-3 py-1.5 rounded-xl border border-white/5">
                <span className="text-slate-400">Paramètre d'Inférence Actif :</span>
                <span className="text-emerald-400 font-bold tabular-nums">
                  {formatForcedOutsiderLabel(forcedOutsiderCount)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-col justify-between items-center bg-black/40 p-6 rounded-2xl border border-slate-850 min-w-[280px] text-center">
            <div className="space-y-2">
              <span className="text-[9px] font-black tracking-widest text-rose-500 uppercase flex items-center justify-center gap-1">
                <Layers size={12} /> Fusion de Posture
              </span>
              <div className="text-2xl font-black text-white uppercase">
                {policyDetails[activePolicy].title}
              </div>
              <p className="text-[11px] text-slate-500 max-w-[240px] leading-normal mx-auto">
                {policyDetails[activePolicy].desc}
              </p>
            </div>

            <button
              onClick={runAnalysis}
              disabled={loading}
              className="w-full mt-6 group relative px-6 py-4 bg-white hover:bg-indigo-50 text-slate-900 rounded-xl font-bold text-xs transition-all transform active:scale-95 disabled:opacity-50 flex items-center justify-center gap-2 border border-white/50"
            >
              {loading ? (
                <RefreshCw className="animate-spin text-indigo-600" size={16} />
              ) : (
                <Zap
                  size={16}
                  className="text-indigo-600 group-hover:scale-110 transition-transform"
                />
              )}
              <span className="font-black uppercase tracking-widest">
                {loading ? "Briefing en cours..." : "Générer la Synthèse"}
              </span>
            </button>
          </div>
        </div>
      </div>

      {/* Strategic Analytics Grid */}
      <div className="grid lg:grid-cols-12 gap-8">
        {/* Left Side: System Metrics & Diagnostics */}
        <div className="lg:col-span-8 flex flex-col gap-6">
          {/* Interactive Stability Trend Chart */}
          <div className="bg-white dark:bg-slate-900 p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-xl space-y-4">
            <div className="flex flex-col sm:flex-row justify-between sm:items-center gap-4">
              <div>
                <h3 className="text-sm font-black text-slate-800 dark:text-white uppercase tracking-wider flex items-center gap-2">
                  <LineChart size={16} className="text-indigo-500" /> Évolution
                  & Stabilité du Moteur
                </h3>
                <p className="text-[10px] text-slate-400 uppercase tracking-widest font-bold mt-1">
                  Supervision de l'Indicateur Stochastique Global
                </p>
              </div>

              <div className="flex bg-slate-100 dark:bg-slate-950 p-1 rounded-xl border border-slate-200 dark:border-slate-800 text-[10px] font-bold">
                <button
                  onClick={() => setSelectedMetric("entropy")}
                  className={`px-3 py-1.5 rounded-lg transition-all ${selectedMetric === "entropy" ? "bg-indigo-500 text-white shadow" : "text-slate-500 hover:text-slate-300"}`}
                >
                  Entropie
                </button>
                <button
                  onClick={() => setSelectedMetric("brier")}
                  className={`px-3 py-1.5 rounded-lg transition-all ${selectedMetric === "brier" ? "bg-indigo-500 text-white shadow" : "text-slate-500 hover:text-slate-300"}`}
                >
                  Score de Brier
                </button>
              </div>
            </div>

            {!hasChartData ? (
              <div className="h-64 w-full flex flex-col items-center justify-center text-center gap-2 bg-slate-50 dark:bg-slate-950/40 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
                <Info size={22} className="text-slate-400" />
                <span className="text-[11px] font-black text-slate-500 uppercase tracking-widest">
                  Historique forensic insuffisant
                </span>
                <p className="text-[10px] text-slate-400 max-w-sm leading-relaxed">
                  Aucune métrique d'audit persistée pour la famille «{" "}
                  {getPrimaryInterDrawFamily(drawName)?.name ||
                    "Hors-Famille (Tirage Isolé)"}
                  ». Les courbes s'affichent uniquement à partir de mesures
                  réelles — aucune tendance n'est extrapolée.
                </p>
              </div>
            ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={chartData}
                  margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="metricGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#6366f1" stopOpacity={0.4} />
                      <stop
                        offset="95%"
                        stopColor="#6366f1"
                        stopOpacity={0.0}
                      />
                    </linearGradient>
                    <linearGradient id="brierGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.2} />
                      <stop
                        offset="95%"
                        stopColor="#10b981"
                        stopOpacity={0.0}
                      />
                    </linearGradient>
                  </defs>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke="#334155"
                    opacity={0.15}
                  />
                  <XAxis
                    dataKey="name"
                    tick={{ fill: "#64748b", fontSize: 9, fontWeight: "bold" }}
                    stroke="#475569"
                  />
                  <YAxis
                    tick={{ fill: "#64748b", fontSize: 9 }}
                    stroke="#475569"
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#0f172a",
                      borderRadius: "12px",
                      borderColor: "#1e293b",
                      color: "#fff",
                      fontSize: "11px",
                    }}
                  />
                  <Legend
                    wrapperStyle={{ fontSize: "10px", paddingTop: "10px" }}
                  />
                  {selectedMetric === "entropy" && (
                    <Area
                      name="Entropie de Shannon (indice normalisé)"
                      type="monotone"
                      dataKey="entropy"
                      stroke="#f59e0b"
                      strokeWidth={2.5}
                      fillOpacity={0.1}
                      fill="#f59e0b"
                      connectNulls={false}
                    />
                  )}
                  {selectedMetric === "brier" && (
                    <Area
                      name="Score de Brier (bas = meilleur)"
                      type="monotone"
                      dataKey="brier"
                      stroke="#10b981"
                      strokeWidth={2.5}
                      fillOpacity={1}
                      fill="url(#brierGrad)"
                      connectNulls={false}
                    />
                  )}
                </AreaChart>
              </ResponsiveContainer>
            </div>
            )}
          </div>

          {/* Matrice de Synthèse Stratégique Unifiée */}
          <div className="bg-slate-900/90 p-6 rounded-3xl border border-indigo-500/30 shadow-2xl space-y-4">
            <div className="flex justify-between items-center">
              <div>
                <h4 className="text-xs font-black text-indigo-400 uppercase tracking-widest flex items-center gap-2">
                  <Layers size={14} /> Matrice de Convergence Multi-Canaux
                </h4>
                <p className="text-[10px] text-slate-400">
                  Scores bruts par canal de la prédiction active (Markov ·
                  Bayésien · Spectral), tels que calculés par le moteur
                </p>
              </div>
              <span className="text-[10px] font-mono px-2.5 py-1 bg-indigo-500/10 text-indigo-300 border border-indigo-500/20 rounded-md font-bold tabular-nums">
                {activePrediction
                  ? `Origine : ${
                      activePrediction.sourceLabel ||
                      (activePrediction.sourceModule
                        ? PREDICTION_SOURCE_LABELS[activePrediction.sourceModule]
                        : undefined) ||
                      activePrediction.scenarioName ||
                      "Oracle Base"
                    }`
                  : "Aucune prédiction active"}
              </span>
            </div>

            <div className="overflow-x-auto custom-scrollbar">
              <table className="w-full text-left text-[11px] font-mono">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-500 uppercase text-[9px]">
                    <th className="py-2 px-3">Boule</th>
                    <th className="py-2 px-3">Chaînes de Markov</th>
                    <th className="py-2 px-3">Inférence Bayésienne</th>
                    <th className="py-2 px-3">Analyse Spectrale FFT</th>
                    <th className="py-2 px-3 text-right">Accord Global</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50">
                  {activePrediction ? (
                    activePrediction.suggestedNumbers
                      .slice(0, 5)
                      .map((num: number) => {
                        // Scores RÉELS lus dans le breakdown par canal de la prédiction
                        // active. Un canal absent est affiché "—" et exclu de la moyenne :
                        // aucune valeur de remplacement n'est inventée.
                        const raw = activePrediction.breakdown?.[num];
                        const channels = [
                          { key: "markov", value: raw?.markov },
                          { key: "bayes", value: raw?.bayes },
                          { key: "spectral", value: raw?.spectral },
                        ] as const;
                        const present = channels
                          .map((c) => c.value)
                          .filter(
                            (v): v is number =>
                              typeof v === "number" && Number.isFinite(v),
                          );
                        const accord =
                          present.length > 0
                            ? present.reduce((acc, v) => acc + v, 0) /
                              present.length
                            : null;

                        return (
                          <tr
                            key={num}
                            className="hover:bg-slate-800/30 transition-colors"
                          >
                            <td className="py-2.5 px-3 font-black text-amber-400 flex items-center gap-2">
                              <span className="w-6 h-6 rounded-full bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-[10px]">
                                {num}
                              </span>
                            </td>
                            {channels.map((c) => (
                              <td
                                key={c.key}
                                className="py-2.5 px-3 font-bold text-slate-300 tabular-nums"
                              >
                                {typeof c.value === "number" &&
                                Number.isFinite(c.value)
                                  ? c.value.toFixed(1)
                                  : "—"}
                              </td>
                            ))}
                            <td className="py-2.5 px-3 text-right">
                              <span className="px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-bold text-[10px] tabular-nums">
                                {accord === null
                                  ? "Données absentes"
                                  : `${accord.toFixed(1)} Accord`}
                              </span>
                            </td>
                          </tr>
                        );
                      })
                  ) : (
                    <tr>
                      <td
                        colSpan={5}
                        className="py-6 px-3 text-center text-[10px] text-slate-400 italic leading-relaxed"
                      >
                        Aucune prédiction active pour « {drawName} ». Les scores
                        par canal s'affichent après une génération dans Oracle
                        Base — aucune valeur n'est simulée ici.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Dynamic Adaptive Action Directives */}
          <div className="bg-white dark:bg-slate-900 p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-xl space-y-4">
            <div className="flex justify-between items-center">
              <div>
                <h4 className="text-xs font-black text-rose-500 uppercase tracking-widest flex items-center gap-1.5">
                  <ShieldAlert size={14} /> Directives Correctives IA
                  Recommandées
                </h4>
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest mt-0.5">
                  Priorités de ajustements pour restaurer la précision
                </p>
              </div>
              <span className="text-[10px] px-2.5 py-1 bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800/80 rounded-xl font-mono text-slate-500 font-bold">
                {systemDirectives.length} Tâches détectées
              </span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              {systemDirectives.map((cmd, i) => {
                // Sévérité continue : la teinte interpole linéairement du vert (0) au rouge (1).
                // Aucun seuil binaire : une directive qualitative reste neutre (severity null).
                const hue = cmd.severity === null ? 220 : (1 - cmd.severity) * 150;
                return (
                  <div
                    key={i}
                    className="bg-slate-50 dark:bg-slate-950/65 p-4 rounded-2xl border border-slate-100 dark:border-slate-850 flex items-start gap-4 hover:border-indigo-500/30 transition-all group"
                  >
                    <div
                      className="p-2 rounded-xl text-[9px] font-black shrink-0 border flex flex-col items-center justify-center min-w-[68px] gap-0.5 tabular-nums"
                      style={{
                        color: `hsl(${hue} 75% 58%)`,
                        borderColor: `hsl(${hue} 75% 58% / 0.25)`,
                        backgroundColor: `hsl(${hue} 75% 58% / 0.1)`,
                      }}
                    >
                      <span className="uppercase tracking-wider opacity-70">
                        {cmd.severity === null ? "Info" : "Sévérité"}
                      </span>
                      {cmd.severity !== null && (
                        <span>{cmd.severity.toFixed(2)}</span>
                      )}
                    </div>
                    <div className="space-y-1">
                      <div className="flex justify-between items-center">
                        <span className="text-xs font-black text-slate-800 dark:text-slate-200 capitalize">
                          {cmd.algo}
                        </span>
                        <span className="text-[9px] font-mono font-bold text-indigo-500 bg-indigo-500/10 px-1.5 py-0.5 rounded">
                          {cmd.metric}
                        </span>
                      </div>
                      <div className="text-[9px] font-black tracking-widest text-slate-400 uppercase">
                        {cmd.type}
                      </div>
                      <p className="text-[11px] text-slate-500 leading-normal">
                        {cmd.description}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right Side: Local Deterministic Decision Narrative Output */}
        <div className="lg:col-span-4 flex flex-col gap-6">
          {/* DNA Balance Quick-Check (Base persistée vs Régulation Live EpiGenome-SQ) */}
          <div className="bg-slate-900 p-6 rounded-3xl border border-slate-800 shadow-xl space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-xs font-black text-slate-400 uppercase tracking-widest flex items-center gap-2">
                <Compass size={14} className="text-indigo-500" /> Équilibre DNA
              </h4>
              <span className="text-[10px] font-mono tabular-nums text-emerald-400">
                {epigenomeGuidance
                  ? `γ_epi ${(epigenomeGuidance.applyFactor * 100).toFixed(1)}%`
                  : epigenomeLoading
                    ? "Calcul…"
                    : "Base"}
              </span>
            </div>

            <div className="h-52 w-full">
              {radarData.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <RadarChart
                    cx="50%"
                    cy="50%"
                    outerRadius="74%"
                    data={radarData}
                  >
                    <PolarGrid stroke="#334155" />
                    <PolarAngleAxis
                      dataKey="subject"
                      tick={{
                        fill: "#94a3b8",
                        fontSize: 8,
                        fontWeight: "bold",
                      }}
                    />
                    <PolarRadiusAxis
                      angle={30}
                      domain={[0, radarData[0]?.fullMark ?? 20]}
                      tick={false}
                      axisLine={false}
                    />
                    <Radar
                      name="Base persistée (%)"
                      dataKey="base"
                      stroke="#6366f1"
                      strokeWidth={1.5}
                      fill="#6366f1"
                      fillOpacity={0.22}
                    />
                    {epigenomeGuidance && (
                      <Radar
                        name="EpiGenome-SQ Live (%)"
                        dataKey="regulated"
                        stroke="#10b981"
                        strokeWidth={2}
                        fill="#10b981"
                        fillOpacity={0.25}
                      />
                    )}
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "#0f172a",
                        borderColor: "#1e293b",
                        borderRadius: "8px",
                        fontSize: "11px",
                        color: "#e2e8f0",
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: "10px" }} />
                  </RadarChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex items-center justify-center text-slate-500 italic text-[10px]">
                  Attente calibration...
                </div>
              )}
            </div>

            <div className="pt-2 border-t border-slate-800 space-y-1.5">
              <div className="flex justify-between items-center text-[10px] text-slate-500 font-bold uppercase">
                <span title="Indice HHI normalisé du profil de poids : 0% = canaux équipondérés, 100% = un canal absorbe toute la masse.">
                  Concentration (Base → Live)
                </span>
                <span
                  className="font-mono tabular-nums font-black"
                  style={{
                    color: weightStats
                      ? `hsl(${(1 - weightStats.concentration) * 150} 75% 58%)`
                      : undefined,
                  }}
                >
                  {weightStats
                    ? `${(weightStats.concentration * 100).toFixed(1)}%${
                        regulatedStats && epigenomeGuidance
                          ? ` → ${(regulatedStats.concentration * 100).toFixed(1)}%`
                          : ""
                      }`
                    : "INDISPONIBLE"}
                </span>
              </div>
              {weightStats && (
                <div className="h-1.5 w-full bg-slate-800 rounded-sm overflow-hidden">
                  <div
                    className="h-full transition-all duration-500"
                    style={{
                      width: `${(regulatedStats ?? weightStats).concentration * 100}%`,
                      backgroundColor: `hsl(${(1 - (regulatedStats ?? weightStats).concentration) * 150} 75% 55%)`,
                    }}
                  />
                </div>
              )}
            </div>
          </div>

          {/* Interactive Real-Time Briefing Console */}
          <div className="flex-1 flex flex-col justify-between glass-card neural-border border-slate-200 dark:border-slate-800 rounded-3xl p-6 shadow-xl relative overflow-hidden">
            <AnimatePresence mode="wait">
              {loading ? (
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="h-full flex flex-col items-center justify-center text-center py-12"
                >
                  <div className="w-16 h-16 mb-6 relative">
                    <div className="absolute inset-0 border-4 border-indigo-500/10 rounded-full"></div>
                    <div className="absolute inset-0 border-4 border-t-indigo-500 rounded-full animate-spin"></div>
                    <BrainCircuit
                      className="absolute inset-0 m-auto text-indigo-500 animate-pulse"
                      size={24}
                    />
                  </div>
                  <h4 className="text-xs font-black text-slate-800 dark:text-white uppercase tracking-widest mb-1.5">
                    Analyse Factorielle
                  </h4>
                  <p className="text-[11px] text-slate-400 max-w-[200px] leading-relaxed mx-auto">
                    Exploration gloutonne des résidus harmoniques pour le tirage{" "}
                    {drawName}...
                  </p>
                </motion.div>
              ) : synthesis ? (
                <motion.div
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className="space-y-6 flex flex-col h-full justify-between"
                >
                  <div className="space-y-4">
                    <div className="flex justify-between items-start">
                      <div>
                        <h4 className="text-xs font-black text-slate-800 dark:text-white uppercase tracking-wide">
                          Rapport Décisionnel
                        </h4>
                        <span className="text-[9px] font-black text-indigo-500 uppercase tracking-widest block mt-0.5">
                          Posturale : {synthesis.overallCalibration}
                        </span>
                      </div>
                      <span
                        className={`text-[9px] border px-2 py-0.5 rounded-lg font-bold uppercase tracking-wider ${
                          synthesis.source === "local_forensic"
                            ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20"
                            : "bg-sky-500/10 text-sky-400 border-sky-500/20"
                        }`}
                      >
                        {synthesis.source === "local_forensic"
                          ? "Synthèse Autopsies (Locale)"
                          : "Composition Locale"}
                      </span>
                    </div>

                    <div className="bg-slate-50 dark:bg-slate-950 p-4 rounded-2xl border border-slate-100 dark:border-slate-850 relative">
                      <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed font-serif italic text-justify">
                        "{synthesis.synthesis}"
                      </p>
                    </div>

                    {/* Explication Contrefactuelle (What-If) — adossée au rapport forensic réel */}
                    <div className="bg-amber-500/10 border border-amber-500/30 p-3.5 rounded-2xl space-y-1.5">
                      <span className="text-[10px] font-black uppercase text-amber-400 flex items-center gap-1.5 tracking-wider">
                        <Zap size={12} /> Explication Contrefactuelle (Analyse
                        What-If)
                      </span>
                      {latestCounterfactual ? (
                        <>
                          <p className="text-[11px] text-amber-200/90 leading-relaxed italic">
                            « Poids{" "}
                            <span className="font-black not-italic">
                              {latestCounterfactual.cf.originalWeight.toFixed(3)}
                            </span>{" "}
                            →{" "}
                            <span className="font-black not-italic">
                              {latestCounterfactual.cf.optimalWeight.toFixed(3)}
                            </span>{" "}
                            sur{" "}
                            <span className="font-black not-italic">
                              {latestCounterfactual.cf.algo.replace(/_/g, " ")}
                            </span>
                            {latestCounterfactual.cf.action
                              ? ` (${latestCounterfactual.cf.action.replace(/_/g, " ").toLowerCase()})`
                              : ""}
                            :{" "}
                            {typeof latestCounterfactual.cf.improvement ===
                            "number"
                              ? `${latestCounterfactual.cf.improvement.toFixed(2)} pts de rappel supplémentaires`
                              : "gain non chiffré"}
                            {latestCounterfactual.cf.potentialHits > 0
                              ? `, ${latestCounterfactual.cf.potentialHits} numéro(s) capturé(s) en plus`
                              : ""}
                            {latestCounterfactual.cf.potentialNumbers?.length
                              ? ` [${latestCounterfactual.cf.potentialNumbers
                                  .slice(0, 5)
                                  .join(" · ")}]`
                              : ""}
                            . »
                          </p>
                          <span className="block text-[9px] text-amber-500/70 font-bold uppercase tracking-wider">
                            Source : rapport forensic du{" "}
                            {latestCounterfactual.report.date ||
                              latestCounterfactual.report.timestamp ||
                              "—"}{" "}
                            · {latestCounterfactual.report.drawName}
                          </span>
                        </>
                      ) : (
                        <p className="text-[11px] text-amber-200/70 leading-relaxed italic">
                          Aucun contrefactuel disponible pour ce périmètre :
                          l'analyse what-if est produite par le rapport forensic
                          après comparaison d'une prédiction aux résultats
                          réels. Aucun scénario n'est simulé ici.
                        </p>
                      )}
                    </div>

                    <div className="space-y-2">
                      <span className="text-[10px] font-black text-slate-400 uppercase tracking-wider block">
                        Piliers IA préconisés :
                      </span>
                      {synthesis.focalPoints.map((pt, i) => (
                        <div
                          key={i}
                          className="flex items-center gap-2.5 p-2 bg-slate-50/70 dark:bg-slate-950/40 rounded-xl border border-slate-100 dark:border-slate-850"
                        >
                          <span className="w-5 h-5 rounded-full bg-indigo-500 text-white text-[10px] font-black flex items-center justify-center">
                            {i + 1}
                          </span>
                          <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                            {pt}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="pt-4 border-t border-slate-100 dark:border-slate-850 flex gap-2">
                    <button
                      onClick={() => setSynthesis(null)}
                      className="flex-1 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-[10px] font-black uppercase tracking-widest text-slate-400 hover:text-white hover:bg-slate-800 transition-all"
                    >
                      Reset
                    </button>
                    <button
                      onClick={() => {
                        audioEngine.play("success");
                        showToast(
                          "Directives intégrées avec succès.",
                          "success",
                        );
                      }}
                      className="flex-2 bg-slate-900 dark:bg-white text-white dark:text-slate-900 font-bold text-[10px] uppercase tracking-widest py-2.5 rounded-xl hover:opacity-90 transition-all flex items-center justify-center gap-1.5"
                    >
                      <CheckCircle2 size={12} /> Appliquer le Plan
                    </button>
                  </div>
                </motion.div>
              ) : (
                <div className="py-12 flex flex-col items-center justify-center text-center h-full opacity-65">
                  <Compass
                    size={44}
                    className="text-indigo-500 animate-pulse mb-6"
                  />
                  <h4 className="text-xs font-black text-slate-500 uppercase tracking-widest">
                    En attente d'orientation
                  </h4>
                  <p className="text-[10px] text-slate-400 mt-2 max-w-[200px] leading-relaxed mx-auto">
                    Choisissez votre posture de calibration puis générez la
                    synthèse pour obtenir des directives stratégiques
                    personnalisées.
                  </p>
                </div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      {/* Gouvernance des 25 Canaux Actifs & Régulation Live EpiGenome-SQ */}
      <section className="bg-slate-900 rounded-2xl border border-slate-800 p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2 text-xs font-black text-white uppercase tracking-wider">
              <Dna size={15} className="text-emerald-400" />
              Gouvernance des {ACTIVE_ALGO_COUNT} Canaux Actifs &amp; Régulation Live EpiGenome-SQ
            </div>
            <p className="text-[11px] text-slate-400">
              Comparaison exhaustive des poids persistés (ADN de base) et des poids régulés en inférence par EpiGenome-SQ sur « {drawName} ».
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => navigateToModule("Forensic", "dna")}
              className="px-3 py-1.5 bg-slate-950 hover:bg-slate-800 text-slate-200 border border-slate-700 rounded-lg text-[11px] font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              Ouvrir Séquenceur ADN <ArrowUpRight size={13} className="text-emerald-400" />
            </button>
          </div>
        </div>

        {/* Bandeau Télémétrie Live EpiGenome-SQ */}
        <div className="grid grid-cols-2 lg:grid-cols-5 border border-slate-800 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-800 bg-slate-950/60">
          <div className="p-3.5 space-y-0.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Canaux actifs
            </div>
            <div className="text-sm font-mono tabular-nums font-bold text-white">
              {channelGovernance.activeChannelsCount} / {channelGovernance.totalChannelsCount}
              {!hasMachine && (
                <span className="ml-1.5 text-[10px] text-amber-400 font-normal">
                  · Machine 0%
                </span>
              )}
            </div>
          </div>

          <div className="p-3.5 space-y-0.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Facteur γ_epi
            </div>
            <div className="text-sm font-mono tabular-nums font-bold text-emerald-400">
              {epigenomeGuidance
                ? `${(epigenomeGuidance.applyFactor * 100).toFixed(2)}%`
                : epigenomeLoading
                  ? "Calcul…"
                  : "0.00% (≥5 tirages requis)"}
            </div>
          </div>

          <div className="p-3.5 space-y-0.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Écart max base vs live
            </div>
            <div className="text-sm font-mono tabular-nums font-bold text-cyan-400">
              ±{channelGovernance.maxAbsDeltaPct.toFixed(2)} pts
            </div>
          </div>

          <div className="p-3.5 space-y-0.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Preuves par gène
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-200 pt-0.5">
              {epigenomeGuidance?.summary.geneProofOverview ? (
                <>
                  <span className="text-emerald-400">
                    ● {epigenomeGuidance.summary.geneProofOverview.validatedWyCount} WY
                  </span>
                  {" · "}
                  <span className="text-cyan-400">
                    ◆ {epigenomeGuidance.summary.geneProofOverview.emergingFdrCount} FDR
                  </span>
                  {" · "}
                  <span className="text-amber-400">
                    ▲ {epigenomeGuidance.summary.geneProofOverview.flaggedGenesCount}
                  </span>
                </>
              ) : (
                <span className="text-slate-500">Indisponible</span>
              )}
            </div>
          </div>

          <div className="p-3.5 space-y-0.5 col-span-2 lg:col-span-1">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Signature &amp; Santé
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-200 truncate pt-0.5">
              {epigenomeGuidance
                ? `${epigenomeGuidance.summary.sequenceSignature} · ${epigenomeGuidance.summary.overallHealthScore}/100`
                : "Aucune séquence active"}
            </div>
          </div>
        </div>

        {/* Filtres de vue des canaux */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 bg-slate-950 p-1 rounded-lg border border-slate-800 text-[11px] font-bold">
            {(
              [
                { id: "ALL", label: `Tous (${channelGovernance.rows.length})` },
                { id: "MODULATED", label: "Régulés (Δ ≠ 0)" },
                { id: "PROVEN", label: "Prouvés (WY / FDR)" },
                { id: "FLAGGED", label: "Alertes & Verrouillés" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setChannelFilter(tab.id)}
                className={`px-2.5 py-1 rounded-md transition-colors cursor-pointer ${
                  channelFilter === tab.id
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {epigenomeGuidance && (
            <div className="text-[11px] font-mono tabular-nums text-slate-400">
              Cohérence épistasique {epigenomeGuidance.summary.epistaticCoherenceScore}% · Vigilance dérive {epigenomeGuidance.epigenomeDriftConfidencePct.toFixed(1)}%
            </div>
          )}
        </div>

        {/* Table exhaustive des 25 canaux */}
        <div className="overflow-x-auto border border-slate-800 rounded-xl">
          <table className="w-full text-left text-[11px] font-mono">
            <thead className="bg-slate-950 border-b border-slate-800 text-[10px] uppercase text-slate-400">
              <tr>
                <th className="py-2.5 px-3">#</th>
                <th className="py-2.5 px-3">Canal ({ACTIVE_ALGO_COUNT})</th>
                <th className="py-2.5 px-3 text-right">Base persistée</th>
                <th className="py-2.5 px-3 text-right">EpiGenome Live</th>
                <th className="py-2.5 px-3 text-right">Δ Régulation</th>
                <th className="py-2.5 px-3 text-right">Crédibilité EB</th>
                <th className="py-2.5 px-3">Preuve gène</th>
                <th className="py-2.5 px-3 text-right">Intégrité</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {filteredChannels.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="py-6 px-3 text-center text-slate-500 font-sans"
                  >
                    Aucun canal ne correspond au filtre sélectionné.
                  </td>
                </tr>
              ) : (
                filteredChannels.map((row) => {
                  const proofMeta = row.proofStatus
                    ? PROOF_META[row.proofStatus]
                    : null;
                  const integrityMeta = row.integrityStatus
                    ? INTEGRITY_META[row.integrityStatus]
                    : null;
                  const deltaClass =
                    row.deltaPct > 0.01
                      ? "text-emerald-400"
                      : row.deltaPct < -0.01
                        ? "text-amber-400"
                        : "text-slate-500";
                  return (
                    <tr
                      key={row.key}
                      className="hover:bg-slate-800/30 transition-colors"
                    >
                      <td className="py-2 px-3 tabular-nums text-slate-500">
                        {row.rank}
                      </td>
                      <td className="py-2 px-3 font-sans">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-slate-200">
                            {row.label}
                          </span>
                          <span className="text-[10px] font-mono text-slate-500">
                            {row.key}
                          </span>
                        </div>
                        {row.lockReason && (
                          <div className="text-[10px] text-amber-400">
                            {row.lockReason}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums text-slate-300">
                        {row.baseWeightPct.toFixed(2)}%
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums font-bold text-white">
                        {row.regulatedWeightPct.toFixed(2)}%
                      </td>
                      <td className={`py-2 px-3 text-right tabular-nums ${deltaClass}`}>
                        {row.deltaPct > 0 ? `+${row.deltaPct.toFixed(2)}%` : `${row.deltaPct.toFixed(2)}%`}
                      </td>
                      <td className="py-2 px-3 text-right tabular-nums text-slate-300">
                        {row.ebCredPct !== null ? `${row.ebCredPct.toFixed(1)}%` : "—"}
                      </td>
                      <td className="py-2 px-3 font-sans">
                        {proofMeta ? (
                          <span className={proofMeta.toneClass}>
                            {proofMeta.glyph} {proofMeta.label}
                            {row.aucMean !== null ? (
                              <span className="ml-1.5 font-mono tabular-nums text-slate-500">
                                (AUC {row.aucMean.toFixed(2)})
                              </span>
                            ) : null}
                          </span>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right font-sans">
                        {integrityMeta ? (
                          <span className={integrityMeta.toneClass}>
                            {integrityMeta.glyph} {integrityMeta.label}
                          </span>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Micro-insights Footnote */}
      <div className="bg-slate-100/30 dark:bg-slate-950/30 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2 text-slate-500">
          <Calendar size={14} />
          <span className="text-[10px] font-bold uppercase">
            Tirage sous analyse : {drawName}
          </span>
        </div>
        <div className="flex items-center gap-4 text-[10px] font-mono text-slate-400">
          <span>
            <span className="text-indigo-400">●</span> Base ADN persistée
          </span>
          <span>
            <span className="text-emerald-400">◆</span> Régulation EpiGenome-SQ Live
          </span>
        </div>
      </div>
    </div>
  );
};

import React, { useState, useEffect, useMemo } from "react";
import {
  calculateRegularity,
  performKMeansClusteringAsync,
  calculateACValue,
  calculateCorrelationMatrixAsync,
  calculateSuccessionMatrixAsync,
} from "../../services/mathService";
import {
  addToWatchlist,
  removeFromWatchlist,
  isInWatchlist,
  saveTicket,
} from "../../services/userPreferencesService";
import { savePredictionToHistory } from "../../services/predictionHistoryService";
import { AlgoKey } from "../../shared/prediction.types";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import type {
  ClusterPoint,
  ClusterSummary,
  NumberRegularity,
  Prediction,
  ScoreBreakdown,
} from "../../types";
import {
  CLUSTER_KINDS,
  evaluateClusteringWalkForwardOos,
  type ClusterKind,
} from "../../services/backtest/moduleOosValidators";
import { OosBenchmarkContractStrip } from "./backtest/OosBenchmarkContractStrip";
import {
  ScatterChart,
  Scatter,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
  ReferenceArea,
} from "recharts";
import { NumberBall } from "../NumberBall";
import { useToast } from "../ui/Toast";
import {
  Brain,
  Star,
  Activity,
  Info,
  Network,
  Zap,
  Clock,
  UserCheck,
  Ticket,
  GitMerge,
  Link,
  RefreshCw,
  Grid,
} from "lucide-react";
import { useNexusStore, useUnifiedEngineConfig } from "../../store/useNexusStore";
import { refinalizePredictionSelection } from "../../services/prediction/predictionFinalize";
import { PREDICTION_SOURCE_LABELS } from "../../services/prediction/engineConfig";
import { audioEngine } from "../../utils/audioEngine";

interface ClusteringTabProps {
  drawName: string;
}

const CLUSTER_CONFIG: Record<
  ClusterKind,
  ClusterSummary & { advice: string; metaphor: string }
> = {
  Sprinter: {
    type: "Sprinter",
    count: 0,
    description: "Sortent souvent en ce moment.",
    color: "#10b981",
    icon: "⚡",
    metaphor: "Forme Explosive",
    advice: "À jouer en priorité (Tendance chaude)",
  },
  Marathonien: {
    type: "Marathonien",
    count: 0,
    description: "Réguliers toute l'année.",
    color: "#3b82f6",
    icon: "🏃",
    metaphor: "Endurance Fiable",
    advice: "Idéal comme base ou pivot",
  },
  Dormeur: {
    type: "Dormeur",
    count: 0,
    description: "Absents depuis longtemps.",
    color: "#f43f5e",
    icon: "💤",
    metaphor: "Réveil Imminent ?",
    advice: "Risqué mais gros potentiel (Écart)",
  },
  Neutre: {
    type: "Neutre",
    count: 0,
    description: "Comportement standard.",
    color: "#94a3b8",
    icon: "●",
    metaphor: "Bruit de Fond",
    advice: "Utiliser pour compléter",
  },
};

export const ClusteringTab: React.FC<ClusteringTabProps> = ({ drawName }) => {
  const { showToast } = useToast();
  const history = useNexusStore((state) => state.history);
  const nexusLoading = useNexusStore((state) => state.loading);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const setActivePrediction = useNexusStore((state) => state.setActivePrediction);
  const engineConfig = useUnifiedEngineConfig();

  const [points, setPoints] = useState<ClusterPoint[]>([]);
  const [summary, setSummary] = useState<
    Array<ClusterSummary & { advice: string; metaphor: string }>
  >([]);
  const [regularity, setRegularity] = useState<NumberRegularity[]>([]);
  const [markovData, setMarkovData] = useState<{
    matrix: Record<number, Record<number, number>>;
    totals: Record<number, number>;
  } | null>(null);
  const [correlationData, setCorrelationData] = useState<Record<
    number,
    { affinities: Record<number, number> }
  > | null>(null);

  const [selectedPoint, setSelectedPoint] = useState<ClusterPoint | null>(null);
  const [activeFilter, setActiveFilter] = useState<ClusterKind | null>(null);
  const [calculating, setCalculating] = useState(false);

  // Nouveaux contrôles console OOS & Matrice de transition 4×4
  const [oosDepth, setOosDepth] = useState<15 | 25 | 40>(25);
  const [selectedOosCluster, setSelectedOosCluster] =
    useState<ClusterKind>("Sprinter");
  const [selectedTransition, setSelectedTransition] = useState<{
    from: ClusterKind;
    to: ClusterKind;
  } | null>(null);

  useEffect(() => {
    if (history.length > 20) {
      setCalculating(true);

      Promise.all([
        calculateRegularity(history),
        performKMeansClusteringAsync(history),
        calculateSuccessionMatrixAsync(history),
        calculateCorrelationMatrixAsync(history, drawName),
      ])
        .then(([regData, kMeansPoints, markovMap, corrMap]) => {
          setRegularity(regData);
          setPoints(kMeansPoints);
          setMarkovData(markovMap);
          setCorrelationData(corrMap);

          const counts: Record<string, number> = {};
          CLUSTER_KINDS.forEach((k) => (counts[k] = 0));
          (kMeansPoints || []).forEach((p) => {
            if (p && counts[p.cluster] !== undefined) counts[p.cluster]++;
          });

          const summaryArray = CLUSTER_KINDS.map((k) => ({
            ...CLUSTER_CONFIG[k],
            count: counts[k] || 0,
          }));

          setSummary(summaryArray);
          setCalculating(false);
        })
        .catch((e) => {
          console.error("Cluster Calc Error", e);
          setCalculating(false);
        });
    }
  }, [history, drawName]);

  const clusteringOos = useMemo(() => {
    if (history.length < 10) return null;
    return evaluateClusteringWalkForwardOos({
      drawName,
      history,
      depth: oosDepth,
    });
  }, [drawName, history, oosDepth]);

  const filteredPoints = useMemo(() => {
    if (!activeFilter) return points;
    return points.filter((p) => p.cluster === activeFilter);
  }, [points, activeFilter]);

  const numberProfile = useMemo(() => {
    if (!selectedPoint) return null;
    const reg = regularity.find((r) => r.number === selectedPoint.number);
    const config = CLUSTER_CONFIG[selectedPoint.cluster as ClusterKind];

    const maxForm = points.reduce((m, p) => Math.max(m, p.y), 0);
    const maxGapAll = points.reduce((m, p) => Math.max(m, p.x), 0);
    const formScore = maxForm > 0 ? (selectedPoint.y / maxForm) * 100 : 0;
    const gapScore = maxGapAll > 0 ? (selectedPoint.x / maxGapAll) * 100 : 0;

    return {
      ...selectedPoint,
      ...reg,
      config,
      scores: { form: formScore, gap: gapScore },
    };
  }, [selectedPoint, regularity, points]);

  const handleToggleWatchlist = (num: number) => {
    audioEngine.play("click");
    if (isInWatchlist(num)) {
      removeFromWatchlist(num);
      showToast(`N°${num} retiré des favoris.`, "info");
    } else {
      if (addToWatchlist(num)) {
        audioEngine.play("success");
        showToast(`N°${num} ajouté aux favoris !`, "success");
      } else {
        audioEngine.play("error");
        showToast("Limite de favoris atteinte.", "error");
      }
    }
  };

  const handleGenerateFromCluster = async (clusterType: ClusterKind) => {
    audioEngine.play("click");
    const clusterPoints = points.filter((p) => p.cluster === clusterType);
    if (clusterPoints.length < 5) {
      audioEngine.play("error");
      showToast(
        `Pas assez de ${clusterType}s pour générer un ticket (Min 5).`,
        "error",
      );
      return;
    }

    const pool = clusterPoints.map((p) => p.number);
    let bestTicket: number[] = [];
    let bestAC = -1;

    const deterministicPool = [...clusterPoints].sort(
      (a, b) => b.y - a.y || a.x - b.x,
    );

    for (let i = 0; i <= deterministicPool.length - 5; i++) {
      const candidate = deterministicPool
        .slice(i, i + 5)
        .map((p) => p.number)
        .sort((a, b) => a - b);
      const ac = calculateACValue(candidate);
      if (ac > bestAC) {
        bestAC = ac;
        bestTicket = candidate;
      }
    }

    if (bestTicket.length === 5) {
      await saveTicket({
        numbers: bestTicket,
        drawName,
        strategy: `Cluster ${clusterType}`,
      });

      const maxForm = clusterPoints.reduce((m, p) => Math.max(m, p.y), 0) || 1;
      const maxGap = clusterPoints.reduce((m, p) => Math.max(m, p.x), 0) || 1;
      const breakdown: Record<number, ScoreBreakdown> = {};
      let scoreSum = 0;
      bestTicket.forEach((num) => {
        const pt = clusterPoints.find((p) => p.number === num);
        const freqScore = pt ? Math.round((pt.y / maxForm) * 100) : 0;
        const gapScore = pt ? Math.round((pt.x / maxGap) * 100) : 0;
        scoreSum += (freqScore + gapScore) / 2;
        breakdown[num] = {
          [AlgoKey.FREQUENCY]: freqScore,
          [AlgoKey.GAPS]: gapScore,
        };
      });

      const scopedHistory = purifyHistoryForDraw(drawName, history);
      const sourceLabel = `${PREDICTION_SOURCE_LABELS.clustering} · ${clusterType}`;
      let predictionObj: Prediction = {
        drawName,
        suggestedNumbers: bestTicket,
        candidates: bestTicket,
        confidence:
          bestTicket.length > 0
            ? Math.round(scoreSum / bestTicket.length)
            : 0,
        analysis: `Cluster Generation (${clusterType})`,
        breakdown,
        sourceModule: "clustering",
        sourceLabel,
        appliedInferenceConfig: { ...engineConfig },
        timestamp: Date.now(),
      };

      if (scopedHistory.length >= 5) {
        try {
          predictionObj = await refinalizePredictionSelection({
            drawName,
            history: scopedHistory,
            selection: bestTicket,
            weights: globalWeights,
            config: engineConfig,
            sourceModule: "clustering",
            sourceLabel,
            candidates: pool.filter((n) => !bestTicket.includes(n)).slice(0, 10),
            analysisOverride: `Profils & Clustering (${clusterType}, AC:${bestAC})`,
          });
        } catch (err) {
          console.warn("Re-finalisation Clustering ignorée, repli local:", err);
        }
      }

      await savePredictionToHistory(drawName, predictionObj, undefined, undefined, scopedHistory);
      setActivePrediction(predictionObj, {
        sourceModule: "clustering",
        sourceLabel,
      });

      audioEngine.play("success");
      showToast(
        `Ticket ${clusterType} généré, activé et autopsié (AC:${bestAC}).`,
        "success",
      );
    }
  };

  if (nexusLoading || calculating || history.length === 0)
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-4 bg-slate-950/95 rounded-2xl border border-slate-800">
        <RefreshCw className="animate-spin text-cyan-400" size={32} />
        <p className="font-bold text-cyan-400 text-xs font-mono uppercase tracking-[0.25em]">
          Profilage & Transition Markov 4×4 ({drawName})...
        </p>
      </div>
    );

  return (
    <div className="space-y-6 animate-fade-in pb-20">
      {/* PROFILS COMPORTEMENTAUX */}
      <section className="bg-slate-950/95 border border-slate-800 rounded-2xl p-5 md:p-6 space-y-4">
        <div className="flex flex-wrap justify-between items-center gap-3 border-b border-slate-800 pb-3.5">
          <div>
            <div className="text-[10px] font-mono uppercase tracking-wider text-cyan-400 font-bold mb-1">
              ● SEGMENTATION K-MEANS DÉTERMINISTE · {drawName}
            </div>
            <h3 className="text-xl font-black text-white uppercase tracking-tight flex items-center gap-2.5">
              <UserCheck className="text-indigo-400" size={20} />
              <span>Profils Comportementaux</span>
            </h3>
          </div>
          {activeFilter && (
            <button
              type="button"
              onClick={() => setActiveFilter(null)}
              className="text-[11px] font-mono font-bold text-cyan-300 bg-slate-900 border border-slate-700 px-3 py-1.5 rounded-lg hover:border-cyan-400 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              Afficher les 90 numéros
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {summary.map((s) => {
            const cType = s.type as ClusterKind;
            const isFiltered = activeFilter === cType;
            const captureStat =
              clusteringOos?.transitionMatrix.winnerCaptureLift[cType];
            return (
              <div
                key={s.type}
                onClick={() => {
                  audioEngine.play("click");
                  setActiveFilter(isFiltered ? null : cType);
                  setSelectedOosCluster(cType);
                  setSelectedPoint(null);
                }}
                className={`p-4 rounded-xl border transition-colors relative overflow-hidden text-left cursor-pointer ${
                  isFiltered
                    ? "bg-indigo-950/50 border-cyan-400"
                    : "bg-slate-900/70 border-slate-800 hover:border-slate-600"
                }`}
              >
                <div className="flex justify-between items-start mb-2">
                  <span className="text-lg">{s.icon}</span>
                  <span className="text-xl font-mono font-black text-white tabular-nums">
                    {s.count}
                  </span>
                </div>
                <div className="mb-3 space-y-0.5">
                  <div
                    className="text-xs font-mono font-black uppercase tracking-wide"
                    style={{ color: s.color }}
                  >
                    {s.type}s
                  </div>
                  <div className="text-[11px] text-slate-400 leading-tight">
                    {s.metaphor}
                  </div>
                  {captureStat && (
                    <div className="text-[10px] font-mono text-slate-400 tabular-nums pt-1">
                      Capture Lift :{" "}
                      <strong
                        className={
                          captureStat.lift >= 1
                            ? "text-emerald-400"
                            : "text-amber-400"
                        }
                      >
                        {captureStat.lift.toFixed(2)}x
                      </strong>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleGenerateFromCluster(cType);
                  }}
                  className="w-full py-2 rounded-lg text-[11px] font-mono font-bold uppercase flex items-center justify-center gap-1.5 bg-slate-950 border border-slate-700 text-slate-200 hover:border-indigo-400 hover:text-white whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                >
                  <Ticket size={12} />
                  <span>Générer Top-5</span>
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* VALIDATION WALK-FORWARD HORS ÉCHANTILLON & MATRICE DE TRANSITION 4×4 */}
      {clusteringOos && (
        <div className="space-y-6">
          <section className="bg-slate-950/95 border border-slate-800 rounded-2xl p-5 md:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
              <div>
                <h4 className="text-sm font-black uppercase tracking-wide text-white">
                  Benchmark Walk-Forward OOS par Profil & Capture des Gagnants
                </h4>
                <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                  Classement causal des 4 profils face à H₀. Cliquez sur une ligne pour inspecter son contrat OOS.
                </p>
              </div>
              <div className="inline-flex bg-slate-900 border border-slate-800 rounded-lg p-1 gap-1">
                {([15, 25, 40] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setOosDepth(d)}
                    className={`px-2.5 py-1 rounded text-[11px] font-mono font-bold uppercase whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      oosDepth === d
                        ? "bg-indigo-600 text-white"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    {d} pas OOS
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse font-mono tabular-nums text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-[10px] text-slate-400 uppercase">
                    <th className="py-2 px-3">Rang / Profil</th>
                    <th className="py-2 px-3">Hit Lift vs H₀</th>
                    <th className="py-2 px-3">Brier Skill</th>
                    <th className="py-2 px-3">Part Gagnants Capturée</th>
                    <th className="py-2 px-3">Capture Lift</th>
                    <th className="py-2 px-3">p-value</th>
                  </tr>
                </thead>
                <tbody>
                  {clusteringOos.rankedClusters.map(({ cluster, metrics }, idx) => {
                    const cap =
                      clusteringOos.transitionMatrix.winnerCaptureLift[cluster];
                    const selected = selectedOosCluster === cluster;
                    return (
                      <tr
                        key={cluster}
                        onClick={() => setSelectedOosCluster(cluster)}
                        className={`border-b border-slate-900 cursor-pointer transition-colors ${
                          selected
                            ? "bg-indigo-950/40 text-white"
                            : "hover:bg-slate-900/60 text-slate-300"
                        }`}
                      >
                        <td className="py-2.5 px-3 font-bold">
                          <span className="text-slate-500 mr-2">#{idx + 1}</span>
                          <span style={{ color: CLUSTER_CONFIG[cluster].color }}>
                            ● {cluster}
                          </span>
                        </td>
                        <td
                          className={`py-2.5 px-3 font-bold ${
                            metrics.hitLift >= 1
                              ? "text-emerald-400"
                              : "text-rose-400"
                          }`}
                        >
                          {metrics.hitLift.toFixed(2)}x
                        </td>
                        <td
                          className={`py-2.5 px-3 font-bold ${
                            metrics.brierSkillPct >= 0
                              ? "text-emerald-400"
                              : "text-amber-400"
                          }`}
                        >
                          {metrics.brierSkillPct >= 0 ? "+" : ""}
                          {metrics.brierSkillPct.toFixed(2)}%
                        </td>
                        <td className="py-2.5 px-3 text-cyan-300">
                          {cap.captureRatePct.toFixed(1)}%
                        </td>
                        <td
                          className={`py-2.5 px-3 font-bold ${
                            cap.lift >= 1 ? "text-emerald-400" : "text-slate-400"
                          }`}
                        >
                          {cap.lift.toFixed(2)}x
                        </td>
                        <td className="py-2.5 px-3 text-slate-400">
                          {metrics.binomialPValue.toFixed(4)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <OosBenchmarkContractStrip
              metrics={clusteringOos.metricsByCluster[selectedOosCluster]}
              title={`Contrat OOS — Cluster ${selectedOosCluster}`}
              subtitle="Validation causale des 5 numéros les plus actifs du cluster sélectionné face au modèle nul H₀ (5/90)."
              sourceLabel={`Profil ${selectedOosCluster} · ${oosDepth} pas`}
            />
          </section>

          {/* MATRICE INTERACTIVE DE TRANSITION MARKOV 4 × 4 */}
          <section className="bg-slate-950/95 border border-slate-800 rounded-2xl p-5 md:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3.5">
              <div>
                <h4 className="text-sm font-black uppercase tracking-wide text-white flex items-center gap-2">
                  <Grid size={15} className="text-cyan-400" />
                  <span>Matrice de Transition Comportementale 4 × 4 (État t → t+1)</span>
                </h4>
                <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                  Probabilité conditionnelle de mutation inter-tirage et Lift vs probabilité marginale. Cliquez une cellule pour inspecter ou filtrer.
                </p>
              </div>
              <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                {clusteringOos.transitionMatrix.evaluatedSteps} transitions analysées
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse font-mono tabular-nums text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-[10px] text-slate-400 uppercase">
                    <th className="py-2 px-3 text-left">De (t) \ Vers (t+1)</th>
                    {CLUSTER_KINDS.map((c2) => (
                      <th key={c2} className="py-2 px-3 text-center">
                        <span style={{ color: CLUSTER_CONFIG[c2].color }}>
                          {c2}
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {CLUSTER_KINDS.map((c1) => (
                    <tr key={c1} className="border-b border-slate-900">
                      <td className="py-2 px-3 font-bold">
                        <span style={{ color: CLUSTER_CONFIG[c1].color }}>
                          ● {c1}
                        </span>
                      </td>
                      {CLUSTER_KINDS.map((c2) => {
                        const cell =
                          clusteringOos.transitionMatrix.cells[c1][c2];
                        const isSelected =
                          selectedTransition?.from === c1 &&
                          selectedTransition?.to === c2;
                        const hot = cell.liftVsMarginal >= 1.15;
                        return (
                          <td key={c2} className="p-1 text-center">
                            <button
                              type="button"
                              onClick={() => {
                                audioEngine.play("click");
                                setSelectedTransition(
                                  isSelected ? null : { from: c1, to: c2 },
                                );
                              }}
                              className={`w-full py-2 px-2 rounded-lg border transition-colors cursor-pointer ${
                                isSelected
                                  ? "bg-cyan-500/25 border-cyan-400 text-white"
                                  : hot
                                    ? "bg-emerald-950/50 border-emerald-500/30 text-emerald-300 hover:border-cyan-400"
                                    : "bg-slate-900/80 border-slate-800 text-slate-300 hover:border-slate-600"
                              }`}
                            >
                              <div className="font-black">
                                {cell.probabilityPct.toFixed(1)}%
                              </div>
                              <div className="text-[10px] text-slate-400">
                                Lift {cell.liftVsMarginal.toFixed(2)}x
                              </div>
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {selectedTransition && (
              <div className="bg-slate-900/80 border border-cyan-500/30 rounded-xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4 font-mono text-xs">
                {(() => {
                  const cell =
                    clusteringOos.transitionMatrix.cells[
                      selectedTransition.from
                    ][selectedTransition.to];
                  return (
                    <>
                      <div className="space-y-1">
                        <div className="text-[10px] text-cyan-400 uppercase font-bold">
                          Transition Sélectionnée
                        </div>
                        <div className="text-sm font-black text-white">
                          {cell.from} → {cell.to} :{" "}
                          <span className="text-emerald-400">
                            {cell.probabilityPct.toFixed(1)}%
                          </span>{" "}
                          ({cell.count} transitions observées · Lift{" "}
                          {cell.liftVsMarginal.toFixed(2)}x)
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setActiveFilter(cell.from);
                            setSelectedOosCluster(cell.from);
                          }}
                          className="px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-200 hover:border-cyan-400 text-[11px] font-bold uppercase whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Filtrer {cell.from} sur carte
                        </button>
                        <button
                          type="button"
                          onClick={() => handleGenerateFromCluster(cell.to)}
                          className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-bold uppercase whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Ticket Cible {cell.to}
                        </button>
                      </div>
                    </>
                  );
                })()}
              </div>
            )}
          </section>
        </div>
      )}

      {/* SCATTER CHART & FICHE JOUEUR */}
      <div className="grid lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-slate-950/95 rounded-2xl p-6 border border-slate-800 h-[450px] relative">
          <div className="flex items-center justify-between mb-2">
            <h4 className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
              <Network size={14} className="text-indigo-400" />
              <span>Carte des Positions (Écart × Fréquence)</span>
            </h4>
            <span className="text-[10px] font-mono text-slate-500">
              Cliquez un point pour inspecter
            </span>
          </div>

          <ResponsiveContainer width="100%" height="88%">
            <ScatterChart margin={{ top: 20, right: 20, bottom: 20, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
              <XAxis
                type="number"
                dataKey="x"
                name="Retard"
                label={{
                  value: "Retard (Nbre de tirages)",
                  position: "insideBottom",
                  offset: -5,
                  fontSize: 10,
                  fill: "#94a3b8",
                }}
                tick={{ fontSize: 10, fill: "#94a3b8" }}
                axisLine={{ stroke: "#334155" }}
                tickLine={false}
              />
              <YAxis
                type="number"
                dataKey="y"
                name="Fréquence"
                label={{
                  value: "Fréquence Récente",
                  angle: -90,
                  position: "insideLeft",
                  style: {
                    textAnchor: "middle",
                    fontSize: 10,
                    fill: "#94a3b8",
                  },
                }}
                tick={{ fontSize: 10, fill: "#94a3b8" }}
                axisLine={{ stroke: "#334155" }}
                tickLine={false}
              />
              <Tooltip
                content={({ active, payload }) => {
                  if (active && payload && payload.length) {
                    const p = payload[0].payload as ClusterPoint;
                    const cfg = CLUSTER_CONFIG[p.cluster as ClusterKind];
                    return (
                      <div className="bg-slate-950 text-white p-3 rounded-xl text-xs font-mono border border-slate-700">
                        <div className="font-black mb-1">Numéro {p.number}</div>
                        <div style={{ color: cfg?.color || "#94a3b8" }}>
                          {p.cluster}
                        </div>
                        <div className="text-slate-400">
                          Écart: {p.x} | Freq: {p.y}
                        </div>
                      </div>
                    );
                  }
                  return null;
                }}
              />
              <ReferenceArea
                x1={20}
                fill="#f43f5e"
                fillOpacity={0.05}
                label={{
                  value: "ZONE DE RETARD",
                  position: "insideTopRight",
                  fontSize: 9,
                  fill: "#fda4af",
                }}
              />
              <ReferenceArea
                y1={4}
                fill="#10b981"
                fillOpacity={0.05}
                label={{
                  value: "ZONE CHAUDE",
                  position: "insideTopLeft",
                  fontSize: 9,
                  fill: "#6ee7b7",
                }}
              />

              <Scatter
                name="Numéros"
                data={filteredPoints}
                onClick={(p) => {
                  audioEngine.play("click");
                  setSelectedPoint(p.payload);
                }}
                animationDuration={500}
              >
                {filteredPoints.map((p, index) => (
                  <Cell
                    key={`cell-${index}`}
                    fill={
                      CLUSTER_CONFIG[p.cluster as ClusterKind]?.color ||
                      "#94a3b8"
                    }
                    strokeWidth={selectedPoint?.number === p.number ? 3 : 0}
                    stroke="#ffffff"
                  />
                ))}
              </Scatter>
            </ScatterChart>
          </ResponsiveContainer>
        </div>

        <div className="h-full">
          {numberProfile ? (
            <div className="bg-slate-950/95 text-white p-6 rounded-2xl border border-slate-800 h-full flex flex-col relative overflow-hidden">
              <div className="flex flex-col items-center text-center flex-1">
                <div className="mb-3">
                  <NumberBall number={numberProfile.number} size="xl" />
                </div>
                <h4 className="text-xl font-black text-white">
                  {numberProfile.config?.type}
                </h4>
                <p className="text-xs font-mono text-slate-400 mt-0.5">
                  {numberProfile.config?.metaphor}
                </p>

                <div className="mt-5 w-full space-y-3 font-mono tabular-nums">
                  <div className="space-y-1">
                    <div className="flex justify-between text-[10px] font-bold uppercase text-slate-400">
                      <span>Forme (Fréquence)</span>
                      <span className="text-emerald-400">
                        {Math.round(numberProfile.scores.form)}/100
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-slate-800 rounded-sm overflow-hidden">
                      <div
                        className="h-full bg-emerald-500 transition-all duration-300"
                        style={{ width: `${numberProfile.scores.form}%` }}
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-[10px] font-bold uppercase text-slate-400">
                      <span>Pression (Retard)</span>
                      <span className="text-rose-400">
                        {Math.round(numberProfile.scores.gap)}/100
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-slate-800 rounded-sm overflow-hidden">
                      <div
                        className="h-full bg-rose-500 transition-all duration-300"
                        style={{ width: `${numberProfile.scores.gap}%` }}
                      />
                    </div>
                  </div>
                </div>

                {/* SECTION MARKOV ET CORRELATION */}
                <div className="mt-5 w-full grid grid-cols-2 gap-2.5 font-mono tabular-nums">
                  {markovData && markovData.matrix[numberProfile.number] && (
                    <div className="bg-slate-900/70 p-3 rounded-xl border border-slate-800 text-left">
                      <div className="flex items-center gap-1.5 text-indigo-400 text-[9px] font-bold uppercase tracking-wider mb-2 border-b border-slate-800 pb-1">
                        <GitMerge size={10} /> Markov T+1
                      </div>
                      <div className="space-y-1">
                        {Object.entries(markovData.matrix[numberProfile.number])
                          .sort(([, a], [, b]) => b - a)
                          .slice(0, 3)
                          .map(([nextNum, score]) => {
                            const srcTotal =
                              markovData.totals[numberProfile.number];
                            const prob =
                              typeof srcTotal === "number" && srcTotal > 0
                                ? (score / (5 * srcTotal)) * 100
                                : null;
                            return (
                              <div
                                key={nextNum}
                                className="flex justify-between items-center text-[10px]"
                              >
                                <span className="text-slate-300">
                                  Avant{" "}
                                  <strong className="text-indigo-300">
                                    {nextNum}
                                  </strong>
                                </span>
                                {prob !== null && (
                                  <span className="text-indigo-400">
                                    {prob.toFixed(1)}%
                                  </span>
                                )}
                              </div>
                            );
                          })}
                      </div>
                    </div>
                  )}

                  {correlationData &&
                    correlationData[numberProfile.number]?.affinities && (
                      <div className="bg-slate-900/70 p-3 rounded-xl border border-slate-800 text-left">
                        <div className="flex items-center gap-1.5 text-cyan-400 text-[9px] font-bold uppercase tracking-wider mb-2 border-b border-slate-800 pb-1">
                          <Link size={10} /> Affinités
                        </div>
                        <div className="space-y-1">
                          {Object.entries(
                            correlationData[numberProfile.number].affinities,
                          )
                            .sort(([, a], [, b]) => b - a)
                            .slice(0, 3)
                            .map(([corrNum, score]) => (
                              <div
                                key={corrNum}
                                className="flex justify-between items-center text-[10px]"
                              >
                                <span className="text-slate-300">
                                  Avec{" "}
                                  <strong className="text-cyan-300">
                                    {corrNum}
                                  </strong>
                                </span>
                                <span className="text-cyan-400">
                                  {(score * 100).toFixed(1)}%
                                </span>
                              </div>
                            ))}
                        </div>
                      </div>
                    )}
                </div>

                <div className="mt-4 p-3.5 bg-slate-900/70 rounded-xl border border-slate-800 w-full text-left">
                  <div className="flex items-center gap-1.5 mb-1 text-amber-400 text-[10px] font-mono font-bold uppercase tracking-wider">
                    <Brain size={12} /> Conseil Stratégique
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    {numberProfile.config?.advice}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => handleToggleWatchlist(numberProfile.number)}
                  className={`mt-4 w-full py-3 rounded-xl font-mono font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                    isInWatchlist(numberProfile.number)
                      ? "bg-amber-500 text-slate-950 hover:bg-amber-400"
                      : "bg-indigo-600 text-white hover:bg-indigo-500"
                  }`}
                >
                  <Star
                    size={14}
                    className={
                      isInWatchlist(numberProfile.number) ? "fill-current" : ""
                    }
                  />
                  <span>
                    {isInWatchlist(numberProfile.number)
                      ? "Suivi Actif ✓"
                      : "Ajouter aux Favoris"}
                  </span>
                </button>
              </div>
            </div>
          ) : (
            <div className="h-full bg-slate-950/95 rounded-2xl border border-dashed border-slate-800 flex flex-col items-center justify-center p-8 text-center">
              <Info size={32} className="text-slate-500 mb-3" />
              <p className="text-xs font-mono text-slate-400">
                Sélectionnez un point sur la carte pour inspecter son profil K-Means, Markov et corrélations.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

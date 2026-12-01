import React, { useState, useEffect, useCallback } from "react";
import { AlgoWeights, DrawResult } from "../../types";
import { useNexusStore } from "../../store/useNexusStore";
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Cpu,
  Dna,
  Layers,
  RefreshCw,
  Scale,
  Sparkles,
  TrendingDown,
  ShieldCheck,
  Sliders,
} from "lucide-react";
import {
  calculateDnaPerformanceDrift,
  type DnaPerformanceDriftReport,
} from "../../services/prediction/dnaAuditLogService";
import { CATEGORY_META } from "../prediction/dnaHistory/dnaHistoryUtils";
import { NumberBall } from "../NumberBall";
import { audioEngine } from "../../utils/audioEngine";
import { useToast } from "../ui/Toast";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";

interface DnaPerformanceDriftPanelProps {
  drawName: string;
  history: DrawResult[];
  activeWeights: AlgoWeights;
  onWeightsUpdated?: (newWeights: AlgoWeights) => void;
}

const DRIFT_STATUS_META: Record<
  "OPTIMAL" | "OVER_WEIGHTED" | "UNDER_WEIGHTED" | "DIVERGENT",
  { label: string; badgeClass: string }
> = {
  OPTIMAL: {
    label: "Équilibré",
    badgeClass: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
  OVER_WEIGHTED: {
    label: "Surpondéré",
    badgeClass: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  },
  UNDER_WEIGHTED: {
    label: "Sous-pondéré",
    badgeClass: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  },
  DIVERGENT: {
    label: "Divergent",
    badgeClass: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  },
};

export const DnaPerformanceDriftPanel: React.FC<DnaPerformanceDriftPanelProps> = ({
  drawName,
  history,
  activeWeights,
  onWeightsUpdated,
}) => {
  const { showToast } = useToast();
  const updateGlobalWeights = useNexusStore((state) => state.updateGlobalWeights);

  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<DnaPerformanceDriftReport | null>(null);
  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [applyingFix, setApplyingFix] = useState(false);

  const runDriftEvaluation = useCallback(async () => {
    setLoading(true);
    try {
      const cleanHistory = purifyHistoryForDraw(drawName, history);
      const res = await calculateDnaPerformanceDrift(drawName, cleanHistory, activeWeights);
      setReport(res);
    } catch (err) {
      console.error("[DnaDriftPanel] Erreur d'évaluation:", err);
      showToast("Erreur lors du calcul de la dérive ADN", "error");
    } finally {
      setLoading(false);
    }
  }, [drawName, history, activeWeights, showToast]);

  useEffect(() => {
    runDriftEvaluation();
  }, [runDriftEvaluation]);

  const handleApplyAdjustments = async () => {
    if (!report || !Array.isArray(report.recommendedDnaAdjustments) || report.recommendedDnaAdjustments.length === 0) return;
    setApplyingFix(true);
    try {
      audioEngine.play("success");
      const updatedWeights: AlgoWeights = { ...activeWeights };
      (report.recommendedDnaAdjustments || []).forEach((adj) => {
        if (adj && adj.algoKey) {
          (updatedWeights as Record<string, number>)[adj.algoKey] = adj.recommendedWeight;
        }
      });

      const { applyOptimizedWeights } = await import("../../services/prediction/optimizationController");
      // Aucun score prédictif n'est mesuré ici : la dérive, son erreur
      // quadratique et le taux d'attribution ne sont pas des performances de
      // prédiction. Les champs de performance restent donc absents (n/d).
      const optResult = await applyOptimizedWeights({
        drawName,
        weights: updatedWeights,
        origin: "HYPERPARAM_TUNER",
        useKalmanSmoothing: true,
        causalAuditTrail: [
          `Compensation de dérive ADN avec lissage de Kalman appliquée sur ${drawName}`,
          `Dérive globale mesurée: ${(report.overallDriftPercentage || 0).toFixed(1)}%`,
          `Erreur quadratique de dérive: ${(report.brierScore || 0).toFixed(4)} | Divergence KL: ${(report.klDivergence || 0).toFixed(2)} nats`,
          `Recalibration continue: ${report.recommendedDnaAdjustments.length} algorithmes évalués, ${(report.algorithmDriftBreakdown || []).filter((a) => a.status !== "OPTIMAL").length} hors bande typique`,
        ],
        reason: `Régulation Dérive ADN + Kalman (${(report.overallDriftPercentage || 0).toFixed(1)}%)`,
        history,
      });

      await updateGlobalWeights(optResult.appliedWeights, drawName);
      if (onWeightsUpdated) {
        onWeightsUpdated(optResult.appliedWeights);
      }
      showToast(
        optResult.wasDamped
          ? `Calibration ADN avec lissage de Kalman appliquée (amortissement Δ=${(optResult.driftDelta * 100).toFixed(1)}%).`
          : `Calibration ADN avec lissage de Kalman appliquée (${optResult.fingerprint}).`,
        optResult.wasDamped ? "warning" : "success"
      );
      runDriftEvaluation();
    } catch (err) {
      console.error("[DnaDriftPanel] Erreur d'application:", err);
      showToast("Échec de l'application des ajustements", "error");
    } finally {
      setApplyingFix(false);
    }
  };

  const filteredAlgorithms = (report?.algorithmDriftBreakdown || []).filter((algo) => {
    if (filterStatus === "all") return true;
    return algo.status === filterStatus;
  });

  return (
    <div className="space-y-6 text-slate-100 font-sans">
      {/* 1. Header & Quick Actions */}
      <div className="bg-slate-900 border border-slate-800 p-6 rounded-3xl flex flex-col lg:flex-row justify-between items-start lg:items-center gap-6 shadow-xl relative overflow-hidden">
        <div className="space-y-1.5 z-10">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-amber-400">
              <Activity size={13} />
              Surveillance Post-Tirage
            </span>
            <span className="text-slate-700">•</span>
            <span className="text-[11px] font-mono text-slate-400">
              Tirage actif : <strong className="text-slate-200">{drawName}</strong>
            </span>
          </div>
          <h3 className="text-xl md:text-3xl font-black uppercase tracking-tight text-white flex items-center gap-3">
            Dérive de Performance ADN
          </h3>
          <p className="text-xs text-slate-400 max-w-2xl">
            Mesure différentiable de l'écart entre le profil ADN injecté par le moteur neural et la
            réalité statistique observée lors des tirages réels.
          </p>
        </div>

        <div className="flex items-center gap-3 z-10">
          <button
            onClick={() => {
              audioEngine.play("click");
              runDriftEvaluation();
            }}
            disabled={loading}
            className="flex items-center gap-2 px-4 py-2.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-xl text-xs font-bold text-slate-200 transition-all cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
            <span>Recalculer la Dérive</span>
          </button>

          {report && report.recommendedDnaAdjustments.length > 0 && (
            <button
              onClick={handleApplyAdjustments}
              disabled={applyingFix}
              className="flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs uppercase tracking-wider rounded-xl shadow-lg shadow-emerald-950/40 transition-all cursor-pointer disabled:opacity-50"
            >
              <Sparkles size={14} />
              <span>{applyingFix ? "Calibration Kalman…" : "Calibrer (Kalman)"}</span>
            </button>
          )}
        </div>
      </div>

      {/* 2. Key Metrics Grid */}
      {report && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Métrique 1: Dérive Globale */}
          <div className="bg-slate-900 border border-slate-800 p-5 rounded-2xl space-y-1">
            <div className="flex items-center justify-between text-[10px] font-black uppercase tracking-wider text-slate-400">
              <span>Dérive Globale</span>
              <TrendingDown size={14} className="text-amber-400" />
            </div>
            <div className="flex items-baseline gap-2 tabular-nums">
              <span
                className={`text-2xl md:text-3xl font-black font-mono ${
                  report.overallDriftPercentage < 20
                    ? "text-emerald-400"
                    : report.overallDriftPercentage < 40
                    ? "text-amber-400"
                    : "text-rose-400"
                }`}
              >
                {report.overallDriftPercentage}%
              </span>
              <span className="text-xs text-slate-500">dispersion</span>
            </div>
            <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden mt-2">
              <div
                className={`h-full rounded-full ${
                  report.overallDriftPercentage < 20
                    ? "bg-emerald-500"
                    : report.overallDriftPercentage < 40
                    ? "bg-amber-500"
                    : "bg-rose-500"
                }`}
                style={{ width: `${Math.min(100, report.overallDriftPercentage)}%` }}
              />
            </div>
          </div>

          {/* Métrique 2: KL Divergence */}
          <div className="bg-slate-900 border border-slate-800 p-5 rounded-2xl space-y-1">
            <div className="flex items-center justify-between text-[10px] font-black uppercase tracking-wider text-slate-400">
              <span>Divergence de Kullback</span>
              <Cpu size={14} className="text-purple-400" />
            </div>
            <div className="flex items-baseline gap-2 tabular-nums">
              <span className="text-2xl md:text-3xl font-black font-mono text-purple-400">
                {report.klDivergence}
              </span>
              <span className="text-xs text-slate-500">nats</span>
            </div>
            <p className="text-[10px] text-slate-500 truncate">
              Entropie relative du paysage tensoriel
            </p>
          </div>

          {/* Métrique 3: Brier Quadratic Score */}
          <div className="bg-slate-900 border border-slate-800 p-5 rounded-2xl space-y-1">
            <div className="flex items-center justify-between text-[10px] font-black uppercase tracking-wider text-slate-400">
              <span>Score de Brier (Erreur)</span>
              <Scale size={14} className="text-sky-400" />
            </div>
            <div className="flex items-baseline gap-2 tabular-nums">
              <span className="text-2xl md:text-3xl font-black font-mono text-sky-400">
                {report.brierScore}
              </span>
              <span className="text-xs text-slate-500">EQM</span>
            </div>
            <p className="text-[10px] text-slate-500 truncate">
              Mesure d'erreur continue objective
            </p>
          </div>

          {/* Métrique 4: Échantillon Évalué */}
          <div className="bg-slate-900 border border-slate-800 p-5 rounded-2xl space-y-1">
            <div className="flex items-center justify-between text-[10px] font-black uppercase tracking-wider text-slate-400">
              <span>Échantillon Évalué</span>
              <Layers size={14} className="text-emerald-400" />
            </div>
            <div className="flex items-baseline gap-2 tabular-nums">
              <span className="text-2xl md:text-3xl font-black font-mono text-emerald-400">
                {report.evaluatedDrawsCount}
              </span>
              <span className="text-xs text-slate-500">tirages passés</span>
            </div>
            <p className="text-[10px] text-slate-500 truncate">
              Dernier tirage analysé : {report.lastDrawDate || "N/A"}
            </p>
          </div>
        </div>
      )}

      {/* 3. Attribution ADN des Numéros du Dernier Tirage */}
      {report && report.winningNumbersAttribution.length > 0 && (
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Dna size={16} className="text-purple-400" />
              <h4 className="text-sm font-black uppercase tracking-wider text-white">
                ADN Rétrospectif des Numéros Gagnants (Dernier Tirage)
              </h4>
            </div>
            <span className="text-xs font-mono text-slate-400">
              Tirage du {report.lastDrawDate}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {report.winningNumbersAttribution.map((attr) => {
              const catMeta = CATEGORY_META[attr.causalCategory] || CATEGORY_META.NOISE_ATTRIBUTED;
              const CatIcon = catMeta.icon;
              const domDelta = attr.algoDeltas?.[attr.dominantAlgo];
              const hasDelta = typeof domDelta === "number" && Number.isFinite(domDelta);
              const preDrawRank =
                typeof attr.preDrawRank === "number" && Number.isFinite(attr.preDrawRank)
                  ? `#${attr.preDrawRank} / 90`
                  : "#— / 90";

              return (
                <div
                  key={attr.number}
                  className="bg-slate-950 border border-slate-800 p-3.5 rounded-2xl flex flex-col justify-between gap-2.5 hover:border-slate-700 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <NumberBall number={attr.number} size="md" />
                    <div className="text-right font-mono tabular-nums space-y-0.5">
                      <div className="text-[11px] font-bold text-slate-200" title="Rang pré-tirage anté-résultat">
                        Rang {preDrawRank}
                      </div>
                      <div className="text-[10px] text-purple-300 font-semibold">
                        Part {attr.dominantWeight.toFixed(1)}%
                      </div>
                      {hasDelta && (
                        <div
                          className={`text-[10px] font-bold ${
                            domDelta > 0.05
                              ? "text-emerald-400"
                              : domDelta < -0.05
                              ? "text-rose-400"
                              : "text-slate-400"
                          }`}
                          title="Écart entre activation pré-tirage et poids actif du canal dominant"
                        >
                          Δ {domDelta >= 0 ? "+" : ""}
                          {domDelta.toFixed(1)}%
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="text-xs font-bold text-white truncate" title={attr.dominantAlgoLabel}>
                      {attr.dominantAlgoLabel}
                    </div>
                    <div className={`flex items-center gap-1.5 text-[11px] font-medium ${catMeta.accent}`}>
                      <CatIcon size={12} className="shrink-0" />
                      <span className="truncate">{catMeta.label}</span>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-slate-400">
                    <span>Spectre {attr.spectralPower.toFixed(1)}%</span>
                    {attr.fromPrevMachine ? (
                      <span className="text-amber-300 font-semibold">Report machine n-1</span>
                    ) : attr.inMachineTray ? (
                      <span className="text-cyan-300 font-semibold">En machine</span>
                    ) : (
                      <span className="text-slate-500">Tirage pur</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 4. Table des Dérives Algorithmiques avec Filtres */}
      {report && (
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 space-y-5">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
            <div>
              <h4 className="text-base font-black uppercase tracking-wider text-white flex items-center gap-2">
                <Sliders size={16} className="text-indigo-400" />
                Matrice de Dérive par Moteur Algorithmique
              </h4>
              <p className="text-xs text-slate-400 mt-0.5">
                Comparaison du poids injecté (wᵢ) et de l'utilité empirique réelle (uᵢ).
              </p>
            </div>

            {/* Filter Chips */}
            <div className="flex flex-wrap items-center gap-1.5 bg-slate-950 p-1 rounded-xl border border-slate-800">
              {[
                { id: "all", label: "Tous" },
                { id: "DIVERGENT", label: "Divergents" },
                { id: "OVER_WEIGHTED", label: "Surpondérés" },
                { id: "UNDER_WEIGHTED", label: "Sous-pondérés" },
                { id: "OPTIMAL", label: "Équilibrés" },
              ].map((f) => (
                <button
                  key={f.id}
                  onClick={() => setFilterStatus(f.id)}
                  className={`px-3 py-1 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                    filterStatus === f.id
                      ? "bg-indigo-600 text-white shadow-sm"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400 font-mono text-[10px] uppercase">
                  <th className="py-3 px-3">Algorithme</th>
                  <th className="py-3 px-3 text-right">Poids Injecté (w)</th>
                  <th className="py-3 px-3 text-right">Utilité Réelle (u)</th>
                  <th className="py-3 px-3 text-right">Écart (Δ)</th>
                  <th className="py-3 px-3 text-center">Statut</th>
                  <th className="py-3 px-3 text-right">Dominances</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono tabular-nums">
                {filteredAlgorithms.map((algo) => {
                  const statusMeta = DRIFT_STATUS_META[algo.status] || DRIFT_STATUS_META.OPTIMAL;

                  return (
                    <tr
                      key={algo.algoKey}
                      className="hover:bg-slate-800/40 transition-colors duration-150"
                    >
                      <td className="py-3 px-3 font-sans font-semibold text-white">
                        {algo.label}
                      </td>
                      <td className="py-3 px-3 text-right text-slate-300">
                        {(algo.injectedWeight * 100).toFixed(1)}%
                      </td>
                      <td className="py-3 px-3 text-right text-indigo-400 font-bold">
                        {(algo.empiricalUtility * 100).toFixed(1)}%
                      </td>
                      <td className="py-3 px-3 text-right">
                        <span
                          className={`inline-flex items-center justify-end gap-1 font-bold ${
                            algo.driftDelta > 0
                              ? "text-amber-400"
                              : algo.driftDelta < 0
                              ? "text-sky-400"
                              : "text-slate-400"
                          }`}
                        >
                          {algo.driftDelta > 0 ? (
                            <ArrowUpRight size={12} />
                          ) : (
                            <ArrowDownRight size={12} />
                          )}
                          {Math.abs(algo.driftDelta * 100).toFixed(1)}%
                        </span>
                      </td>
                      <td className="py-3 px-3 text-center font-sans">
                        <span
                          className={`inline-block px-2.5 py-0.5 rounded-md text-[10px] font-bold border ${statusMeta.badgeClass}`}
                        >
                          {statusMeta.label}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-right text-slate-300 font-bold">
                        {algo.hitContributionCount}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 5. Causal Conclusions & Adjustments */}
      {report && report.causalSummary.length > 0 && (
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 space-y-4">
          <div className="flex items-center gap-2 text-indigo-400">
            <ShieldCheck size={18} />
            <h4 className="text-sm font-black uppercase tracking-wider text-white">
              Synthèse & Recommandations de Calibration Déterministe
            </h4>
          </div>

          <div className="space-y-2">
            {report.causalSummary.map((text, idx) => (
              <div
                key={idx}
                className="p-3 bg-slate-950 rounded-xl border border-slate-800 text-xs text-slate-300 flex items-start gap-2.5"
              >
                <span className="text-indigo-400 font-bold mt-0.5">•</span>
                <span>{text}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
export default DnaPerformanceDriftPanel;

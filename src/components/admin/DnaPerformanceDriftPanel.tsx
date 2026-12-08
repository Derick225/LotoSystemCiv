import React, { useState, useEffect, useCallback, useMemo } from "react";
import { AlgoWeights, DrawResult } from "../../types";
import {
  ArrowDownRight,
  ArrowUpRight,
  Check,
  RefreshCw,
  Search,
  ShieldCheck,
} from "lucide-react";
import {
  calculateDnaPerformanceDrift,
  type DnaPerformanceDriftReport,
} from "../../services/prediction/dnaAuditLogService";
import {
  blendWeightsWithEpigenome,
  resolveLiveEpigenomeGuidance,
  type LiveEpigenomeGuidance,
} from "../../services/prediction/epigenomeLiveAdapter";
import { buildAllChannelGovernanceRows } from "../tabs/strategicSynthesisHelpers";
import {
  drawHasMachineNumbers,
  getDrawNetworkId,
  INTER_DRAW_NETWORKS,
} from "../../constants";
import type { DnaGeneProofStatus } from "../../services/prediction/dnaGeneSequenceService";
import { AlgoKey } from "../../shared/prediction.types";
import { NumberBall } from "../NumberBall";
import { audioEngine } from "../../utils/audioEngine";
import { useToast } from "../ui/Toast";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import { evaluateDriftCalibrationWalkForwardOos } from "../../services/backtest/moduleOosValidators";
import { OosBenchmarkContractStrip } from "../tabs/backtest/OosBenchmarkContractStrip";
import { normalizeWeights } from "../../services/prediction/weightsManager";

interface DnaPerformanceDriftPanelProps {
  drawName: string;
  history: DrawResult[];
  activeWeights: AlgoWeights;
  onWeightsUpdated?: (newWeights: AlgoWeights) => void;
}

const DRIFT_STATUS_META: Record<
  string,
  { label: string; glyph: string; toneClass: string }
> = {
  OPTIMAL: { label: "Optimal", glyph: "●", toneClass: "text-emerald-400" },
  UNDER_WEIGHTED: {
    label: "Sous-pondéré",
    glyph: "◆",
    toneClass: "text-cyan-400",
  },
  OVER_WEIGHTED: {
    label: "Surpondéré",
    glyph: "▲",
    toneClass: "text-amber-400",
  },
  DIVERGENT: { label: "Divergent", glyph: "✖", toneClass: "text-rose-400" },
};

const PROOF_STATUS_META: Record<
  DnaGeneProofStatus,
  { label: string; glyph: string; toneClass: string }
> = {
  VALIDATED_WY: { label: "Validé WY", glyph: "●", toneClass: "text-emerald-400" },
  EMERGING_FDR: { label: "Émergent FDR", glyph: "◆", toneClass: "text-cyan-400" },
  NEUTRAL_H0: { label: "Neutre H0", glyph: "·", toneClass: "text-slate-400" },
  UNDERPERFORMING: {
    label: "Sous H0",
    glyph: "▲",
    toneClass: "text-amber-400",
  },
  EXCLUDED_NO_DATA: {
    label: "Exclu",
    glyph: "✖",
    toneClass: "text-slate-500",
  },
};

export const DnaPerformanceDriftPanel: React.FC<
  DnaPerformanceDriftPanelProps
> = ({ drawName, history, activeWeights, onWeightsUpdated }) => {
  const { showToast } = useToast();

  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<DnaPerformanceDriftReport | null>(null);
  const [liveGuidance, setLiveGuidance] =
    useState<LiveEpigenomeGuidance | null>(null);
  const [filterStatus, setFilterStatus] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [applyingFix, setApplyingFix] = useState(false);
  const [oosDepth, setOosDepth] = useState<15 | 20 | 30>(20);
  const [activeOosCurve, setActiveOosCurve] = useState<
    "proposed" | "baseline" | "epigenome"
  >("proposed");
  const [selectedCrossCell, setSelectedCrossCell] = useState<{
    driftStatus: string;
    proofStatus: DnaGeneProofStatus;
  } | null>(null);

  const cleanHistory = useMemo(
    () => purifyHistoryForDraw(drawName, history),
    [drawName, history]
  );

  const hasMachine = useMemo(
    () => drawHasMachineNumbers(drawName, cleanHistory),
    [drawName, cleanHistory]
  );

  const networkId = useMemo(() => getDrawNetworkId(drawName), [drawName]);
  const networkLabel = useMemo(() => {
    if (!networkId) return "Isolé";
    const count = INTER_DRAW_NETWORKS[networkId].drawNames.length;
    return `${networkId === "hebdomadaire" ? "Hebdomadaire" : "Quotidien"} (${count})`;
  }, [networkId]);

  const runDriftEvaluation = useCallback(async () => {
    setLoading(true);
    try {
      const [res, guidance] = await Promise.all([
        calculateDnaPerformanceDrift(drawName, cleanHistory, activeWeights),
        resolveLiveEpigenomeGuidance({
          drawName,
          history: cleanHistory,
          baseWeights: activeWeights,
        }),
      ]);
      setReport(res);
      setLiveGuidance(guidance);
    } catch (err) {
      console.error("[DnaDriftPanel] Erreur d'évaluation:", err);
      showToast("Erreur lors du calcul de la dérive ADN", "error");
    } finally {
      setLoading(false);
    }
  }, [drawName, cleanHistory, activeWeights, showToast]);

  useEffect(() => {
    runDriftEvaluation();
  }, [runDriftEvaluation]);

  const governance = useMemo(
    () =>
      buildAllChannelGovernanceRows({
        drawName,
        baseWeights: activeWeights,
        guidance: liveGuidance,
        hasMachine,
      }),
    [drawName, activeWeights, liveGuidance, hasMachine]
  );

  const governanceByKey = useMemo(
    () => new Map(governance.rows.map((r) => [r.key, r])),
    [governance.rows]
  );

  const proposedCalibratedWeights = useMemo<AlgoWeights>(() => {
    const next: AlgoWeights = { ...activeWeights };
    if (report?.recommendedDnaAdjustments) {
      report.recommendedDnaAdjustments.forEach((adj) => {
        if (adj && adj.algoKey) {
          if (adj.algoKey === AlgoKey.MACHINE_TRANSFER && !hasMachine) {
            next[AlgoKey.MACHINE_TRANSFER] = 0;
          } else {
            (next as Record<string, number>)[adj.algoKey] =
              adj.recommendedWeight;
          }
        }
      });
    }
    return normalizeWeights(next);
  }, [activeWeights, report, hasMachine]);

  const liveEpigenomeWeights = useMemo<AlgoWeights | null>(() => {
    if (!liveGuidance) return null;
    return blendWeightsWithEpigenome(activeWeights, liveGuidance, hasMachine);
  }, [activeWeights, liveGuidance, hasMachine]);

  const driftOosPreview = useMemo(() => {
    if (!report || cleanHistory.length < 10) return null;
    return evaluateDriftCalibrationWalkForwardOos({
      drawName,
      history: cleanHistory,
      baselineWeights: activeWeights,
      calibratedWeights: proposedCalibratedWeights,
      epigenomeWeights: liveEpigenomeWeights,
      depth: oosDepth,
    });
  }, [
    report,
    cleanHistory,
    drawName,
    activeWeights,
    proposedCalibratedWeights,
    liveEpigenomeWeights,
    oosDepth,
  ]);

  const crossMatrixCounts = useMemo(() => {
    const driftKeys = [
      "OPTIMAL",
      "UNDER_WEIGHTED",
      "OVER_WEIGHTED",
      "DIVERGENT",
    ] as const;
    const proofKeys: DnaGeneProofStatus[] = [
      "VALIDATED_WY",
      "EMERGING_FDR",
      "NEUTRAL_H0",
      "UNDERPERFORMING",
      "EXCLUDED_NO_DATA",
    ];
    const grid: Record<string, Record<DnaGeneProofStatus, number>> = {};
    for (const d of driftKeys) {
      grid[d] = {
        VALIDATED_WY: 0,
        EMERGING_FDR: 0,
        NEUTRAL_H0: 0,
        UNDERPERFORMING: 0,
        EXCLUDED_NO_DATA: 0,
      };
    }
    for (const algo of report?.algorithmDriftBreakdown || []) {
      const gov = governanceByKey.get(algo.algoKey as AlgoKey);
      const pStatus: DnaGeneProofStatus = gov?.proofStatus ?? "NEUTRAL_H0";
      if (grid[algo.status]) {
        grid[algo.status][pStatus] = (grid[algo.status][pStatus] || 0) + 1;
      }
    }
    return { driftKeys, proofKeys, grid };
  }, [report, governanceByKey]);

  const handleApplyAdjustments = async () => {
    if (
      !report ||
      !Array.isArray(report.recommendedDnaAdjustments) ||
      report.recommendedDnaAdjustments.length === 0
    ) {
      return;
    }
    setApplyingFix(true);
    try {
      audioEngine.play("success");
      const updatedWeights: AlgoWeights = { ...activeWeights };
      report.recommendedDnaAdjustments.forEach((adj) => {
        if (adj && adj.algoKey) {
          if (adj.algoKey === AlgoKey.MACHINE_TRANSFER && !hasMachine) {
            updatedWeights[AlgoKey.MACHINE_TRANSFER] = 0;
          } else {
            (updatedWeights as Record<string, number>)[adj.algoKey] =
              adj.recommendedWeight;
          }
        }
      });

      const { applyOptimizedWeights } = await import(
        "../../services/prediction/optimizationController"
      );
      const optResult = await applyOptimizedWeights({
        drawName,
        weights: updatedWeights,
        origin: "HYPERPARAM_TUNER",
        causalAuditTrail: [
          `Compensation de dérive ADN appliquée sur ${drawName}`,
          `Dérive globale mesurée: ${(report.overallDriftPercentage || 0).toFixed(1)}%`,
          `Erreur quadratique de dérive: ${(report.brierScore || 0).toFixed(4)} | Divergence KL: ${(report.klDivergence || 0).toFixed(2)} nats`,
          `Recalibration continue: ${report.recommendedDnaAdjustments.length} algorithmes évalués, ${(report.algorithmDriftBreakdown || []).filter((a) => a.status !== "OPTIMAL").length} hors bande typique`,
        ],
        reason: `Régulation Dérive ADN (${(report.overallDriftPercentage || 0).toFixed(1)}%)`,
        history: cleanHistory,
      });

      if (onWeightsUpdated) {
        onWeightsUpdated(optResult.appliedWeights);
      }
      showToast(
        optResult.wasDamped
          ? `Ajustements ADN appliqués avec amortissement continu (Δ=${(optResult.driftDelta * 100).toFixed(1)}%).`
          : "Ajustements de calibration ADN appliqués via le contrôleur unifié.",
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

  const filteredAlgorithms = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return (report?.algorithmDriftBreakdown || []).filter((algo) => {
      const gov = governanceByKey.get(algo.algoKey as AlgoKey);
      if (selectedCrossCell) {
        const pStatus = gov?.proofStatus ?? "NEUTRAL_H0";
        if (
          algo.status !== selectedCrossCell.driftStatus ||
          pStatus !== selectedCrossCell.proofStatus
        ) {
          return false;
        }
      } else if (filterStatus === "PROVEN") {
        if (
          !gov ||
          (gov.proofStatus !== "VALIDATED_WY" &&
            gov.proofStatus !== "EMERGING_FDR")
        ) {
          return false;
        }
      } else if (filterStatus !== "all" && algo.status !== filterStatus) {
        return false;
      }

      if (q) {
        const hitLabel = algo.label.toLowerCase().includes(q);
        const hitKey = algo.algoKey.toLowerCase().includes(q);
        if (!hitLabel && !hitKey) return false;
      }
      return true;
    });
  }, [report, filterStatus, searchQuery, governanceByKey, selectedCrossCell]);

  const statusCounts = useMemo(() => {
    const list = report?.algorithmDriftBreakdown || [];
    let divergent = 0;
    let over = 0;
    let under = 0;
    let optimal = 0;
    let proven = 0;
    for (const a of list) {
      if (a.status === "DIVERGENT") divergent++;
      else if (a.status === "OVER_WEIGHTED") over++;
      else if (a.status === "UNDER_WEIGHTED") under++;
      else if (a.status === "OPTIMAL") optimal++;
      const gov = governanceByKey.get(a.algoKey as AlgoKey);
      if (
        gov &&
        (gov.proofStatus === "VALIDATED_WY" ||
          gov.proofStatus === "EMERGING_FDR")
      ) {
        proven++;
      }
    }
    return { total: list.length, divergent, over, under, optimal, proven };
  }, [report, governanceByKey]);

  return (
    <div className="space-y-5 text-slate-100">
      {/* 1. Console Telemetry Header */}
      <section className="bg-slate-950/90 border border-slate-800 rounded-2xl p-5 flex flex-col lg:flex-row justify-between items-start lg:items-center gap-5">
        <div className="space-y-1.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-slate-400">
            <span className="text-cyan-400 font-semibold">
              Surveillance Post-Tirage &amp; Dérive ADN
            </span>
            <span aria-hidden="true">·</span>
            <span className="text-slate-200">{drawName}</span>
            <span aria-hidden="true">·</span>
            <span>Réseau {networkLabel}</span>
            {liveGuidance && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-400 tabular-nums">
                  γ_epi {(liveGuidance.applyFactor * 100).toFixed(1)}%
                </span>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  {governance.activeChannelsCount}/{governance.totalChannelsCount} canaux actifs
                </span>
              </>
            )}
          </div>
          <h3 className="text-xl font-bold tracking-tight text-white">
            Dérive de Performance ADN vs Régulation Live EpiGenome-SQ
          </h3>
          <p className="text-xs text-slate-400 max-w-3xl leading-relaxed">
            Compare les poids persistés wᵢ, la régulation épigénomique active γ_epi, l&apos;utilité empirique observée uᵢ et la validation statistique par gène (Mann-Whitney / Westfall-Young).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            onClick={() => {
              audioEngine.play("click");
              runDriftEvaluation();
            }}
            disabled={loading}
            className="px-4 py-2 bg-slate-900 hover:bg-slate-800 border border-slate-700 rounded-xl text-xs font-semibold text-slate-200 flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={14} className={loading ? "animate-spin text-cyan-400" : ""} />
            <span>Recalculer la dérive</span>
          </button>

          {report && report.recommendedDnaAdjustments.length > 0 && (
            <button
              onClick={handleApplyAdjustments}
              disabled={applyingFix || loading}
              className="px-4 py-2 bg-cyan-600 hover:bg-cyan-500 text-white font-semibold text-xs rounded-xl flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              {applyingFix ? (
                <RefreshCw size={14} className="animate-spin" />
              ) : (
                <Check size={14} />
              )}
              <span>
                {applyingFix ? "Calibration..." : "Calibrer les poids ADN"}
              </span>
            </button>
          )}
        </div>
      </section>

      {/* 2. KPI Strip (4 Metrics + EpiGenome Live Coherence) */}
      {report && (
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="bg-slate-950/80 border border-slate-800 p-4 rounded-xl space-y-1.5">
            <div className="text-[11px] font-medium text-slate-400">
              Drift Global Neural
            </div>
            <div className="flex items-baseline gap-1.5 font-mono tabular-nums">
              <span
                className={`text-2xl font-bold ${
                  report.overallDriftPercentage < 20
                    ? "text-emerald-400"
                    : report.overallDriftPercentage < 40
                      ? "text-amber-400"
                      : "text-rose-400"
                }`}
              >
                {report.overallDriftPercentage.toFixed(1)}
              </span>
              <span className="text-xs text-slate-400">% dispersion</span>
            </div>
            <div className="w-full bg-slate-800 h-1 rounded-full overflow-hidden">
              <div
                className={`h-full ${
                  report.overallDriftPercentage < 20
                    ? "bg-emerald-500"
                    : report.overallDriftPercentage < 40
                      ? "bg-amber-500"
                      : "bg-rose-500"
                }`}
                style={{
                  width: `${Math.min(100, Math.max(2, report.overallDriftPercentage))}%`,
                }}
              />
            </div>
          </div>

          <div className="bg-slate-950/80 border border-slate-800 p-4 rounded-xl space-y-1.5">
            <div className="text-[11px] font-medium text-slate-400">
              Divergence KL
            </div>
            <div className="flex items-baseline gap-1.5 font-mono tabular-nums">
              <span className="text-2xl font-bold text-cyan-400">
                {report.klDivergence.toFixed(3)}
              </span>
              <span className="text-xs text-slate-400">nats</span>
            </div>
            <div className="text-[11px] text-slate-500 truncate">
              Entropie relative du paysage
            </div>
          </div>

          <div className="bg-slate-950/80 border border-slate-800 p-4 rounded-xl space-y-1.5">
            <div className="text-[11px] font-medium text-slate-400">
              Brier Score (MSE)
            </div>
            <div className="flex items-baseline gap-1.5 font-mono tabular-nums">
              <span className="text-2xl font-bold text-white">
                {report.brierScore.toFixed(4)}
              </span>
              <span className="text-xs text-slate-400">quad.</span>
            </div>
            <div className="text-[11px] text-slate-500 truncate">
              Erreur continue objective
            </div>
          </div>

          <div className="bg-slate-950/80 border border-slate-800 p-4 rounded-xl space-y-1.5">
            <div className="text-[11px] font-medium text-slate-400">
              Échantillon &amp; Dernier Tirage
            </div>
            <div className="flex items-baseline gap-1.5 font-mono tabular-nums">
              <span className="text-2xl font-bold text-emerald-400">
                {report.evaluatedDrawsCount}
              </span>
              <span className="text-xs text-slate-400">tirages</span>
            </div>
            <div className="text-[11px] font-mono text-slate-500 truncate tabular-nums">
              Dernier : {report.lastDrawDate || "n/d"}
            </div>
          </div>

          <div className="bg-slate-950/80 border border-slate-800 p-4 rounded-xl space-y-1.5">
            <div className="text-[11px] font-medium text-slate-400">
              Régulation EpiGenome-SQ
            </div>
            <div className="flex items-baseline gap-1.5 font-mono tabular-nums">
              <span className="text-2xl font-bold text-white">
                {liveGuidance
                  ? (liveGuidance.applyFactor * 100).toFixed(1)
                  : "0.0"}
              </span>
              <span className="text-xs text-cyan-400">% γ_epi</span>
            </div>
            <div className="text-[11px] font-mono text-slate-400 truncate tabular-nums">
              {liveGuidance
                ? `${liveGuidance.synthesis.geneProofOverview.validatedWyCount} WY · ${liveGuidance.synthesis.geneProofOverview.emergingFdrCount} FDR · Δmax ${governance.maxAbsDeltaPct.toFixed(2)}%`
                : "En attente d'historique ≥ 5"}
            </div>
          </div>
        </section>
      )}

      {/* 3. Attribution ADN des Numéros du Dernier Tirage */}
      {report && report.winningNumbersAttribution.length > 0 && (
        <section className="bg-slate-950/90 border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-white">
              Attribution ADN Rétrospective des Numéros Gagnants
            </h4>
            <span className="text-xs font-mono text-slate-400 tabular-nums">
              Tirage du {report.lastDrawDate}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {report.winningNumbersAttribution.map((attr) => (
              <div
                key={attr.number}
                className="bg-slate-900/70 border border-slate-800 p-3.5 rounded-xl space-y-2"
              >
                <div className="flex items-center justify-between">
                  <NumberBall number={attr.number} size="md" />
                  <span className="text-xs font-mono text-cyan-400 font-semibold tabular-nums">
                    {attr.dominantWeight.toFixed(1)}%
                  </span>
                </div>
                <div>
                  <div
                    className="text-xs font-semibold text-white truncate"
                    title={attr.dominantAlgoLabel}
                  >
                    {attr.dominantAlgoLabel}
                  </div>
                  <div className="text-[11px] text-slate-400 truncate mt-0.5">
                    {attr.causalCategory}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 3b. Prévisualisation Walk-Forward OOS avant Calibration */}
      {driftOosPreview && (
        <section className="bg-slate-950/90 border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
            <div>
              <h4 className="text-sm font-semibold text-white">
                Prévisualisation Walk-Forward OOS avant Calibration (Base vs Proposition Dérive vs EpiGenome-SQ)
              </h4>
              <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                Δ Hit Lift :{" "}
                <strong
                  className={
                    driftOosPreview.hitLiftDelta >= 0
                      ? "text-emerald-400"
                      : "text-amber-400"
                  }
                >
                  {driftOosPreview.hitLiftDelta >= 0 ? "+" : ""}
                  {driftOosPreview.hitLiftDelta.toFixed(3)}x
                </strong>{" "}
                · Δ Brier Skill :{" "}
                <strong
                  className={
                    driftOosPreview.brierSkillDeltaPct >= 0
                      ? "text-emerald-400"
                      : "text-amber-400"
                  }
                >
                  {driftOosPreview.brierSkillDeltaPct >= 0 ? "+" : ""}
                  {driftOosPreview.brierSkillDeltaPct.toFixed(2)}%
                </strong>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div className="inline-flex bg-slate-900 border border-slate-800 rounded-lg p-1 gap-1">
                {(
                  [
                    { id: "proposed", label: "Proposition Dérive" },
                    { id: "baseline", label: "Base Actuelle" },
                    ...(driftOosPreview.epigenomeMetrics
                      ? [{ id: "epigenome", label: "Live EpiGenome-SQ" }]
                      : []),
                  ] as const
                ).map((curve) => (
                  <button
                    key={curve.id}
                    type="button"
                    onClick={() =>
                      setActiveOosCurve(
                        curve.id as "proposed" | "baseline" | "epigenome"
                      )
                    }
                    className={`px-2.5 py-1 rounded text-[11px] font-mono font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      activeOosCurve === curve.id
                        ? "bg-cyan-600 text-white"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    {curve.label}
                  </button>
                ))}
              </div>

              <div className="inline-flex bg-slate-900 border border-slate-800 rounded-lg p-1 gap-1">
                {([15, 20, 30] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setOosDepth(d)}
                    className={`px-2.5 py-1 rounded text-[11px] font-mono font-bold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      oosDepth === d
                        ? "bg-indigo-600 text-white"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    {d} pas
                  </button>
                ))}
              </div>
            </div>
          </div>

          <OosBenchmarkContractStrip
            metrics={
              activeOosCurve === "baseline"
                ? driftOosPreview.baselineMetrics
                : activeOosCurve === "epigenome" &&
                    driftOosPreview.epigenomeMetrics
                  ? driftOosPreview.epigenomeMetrics
                  : driftOosPreview.calibratedMetrics
            }
            baselineMetrics={
              activeOosCurve === "baseline"
                ? null
                : driftOosPreview.baselineMetrics
            }
            title={`Simulation Causale — ${
              activeOosCurve === "baseline"
                ? "Poids Base Actuels"
                : activeOosCurve === "epigenome"
                  ? "Régulation Live EpiGenome-SQ"
                  : "Proposition Calibrée Anti-Dérive"
            }`}
            sourceLabel={`Dérive OOS · ${oosDepth} tirages`}
          />
        </section>
      )}

      {/* 3c. Matrice Croisée Interactive Dérive × Preuve Empirique (4 × 5) */}
      {report && (
        <section className="bg-slate-950/90 border border-slate-800 rounded-2xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-semibold text-white">
                Matrice Croisée Interactive : Statut Dérive × Preuve Statistique (WY / FDR)
              </h4>
              <p className="text-xs text-slate-400">
                Cliquez sur une cellule pour filtrer le registre des 25 canaux sur cette intersection exacte.
              </p>
            </div>
            {selectedCrossCell && (
              <button
                type="button"
                onClick={() => setSelectedCrossCell(null)}
                className="px-3 py-1.5 rounded-lg bg-cyan-500/20 border border-cyan-500/40 text-cyan-300 text-xs font-mono font-semibold whitespace-nowrap shrink-0 cursor-pointer"
              >
                Réinitialiser filtre croisé ({DRIFT_STATUS_META[selectedCrossCell.driftStatus]?.label} ×{" "}
                {PROOF_STATUS_META[selectedCrossCell.proofStatus]?.label})
              </button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse font-mono tabular-nums text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[10px] text-slate-400 uppercase">
                  <th className="py-2 px-3 text-left">Dérive \ Preuve</th>
                  {crossMatrixCounts.proofKeys.map((pk) => (
                    <th key={pk} className="py-2 px-2 text-center">
                      <span className={PROOF_STATUS_META[pk].toneClass}>
                        {PROOF_STATUS_META[pk].glyph} {PROOF_STATUS_META[pk].label}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {crossMatrixCounts.driftKeys.map((dk) => {
                  const dMeta = DRIFT_STATUS_META[dk];
                  return (
                    <tr key={dk} className="border-b border-slate-900">
                      <td className={`py-2 px-3 font-semibold ${dMeta.toneClass}`}>
                        {dMeta.glyph} {dMeta.label}
                      </td>
                      {crossMatrixCounts.proofKeys.map((pk) => {
                        const cnt = crossMatrixCounts.grid[dk][pk];
                        const isSelected =
                          selectedCrossCell?.driftStatus === dk &&
                          selectedCrossCell?.proofStatus === pk;
                        return (
                          <td key={pk} className="p-1 text-center">
                            <button
                              type="button"
                              disabled={cnt === 0}
                              onClick={() =>
                                setSelectedCrossCell(
                                  isSelected
                                    ? null
                                    : { driftStatus: dk, proofStatus: pk }
                                )
                              }
                              className={`w-full py-1.5 px-2 rounded border text-xs font-bold transition-colors ${
                                cnt === 0
                                  ? "bg-slate-950 border-slate-900 text-slate-700 cursor-default"
                                  : isSelected
                                    ? "bg-cyan-500/25 border-cyan-400 text-white cursor-pointer"
                                    : "bg-slate-900 border-slate-800 text-slate-200 hover:border-cyan-400 cursor-pointer"
                              }`}
                            >
                              {cnt}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 4. Matrice Complète des Dérives & Preuves EpiGenome-SQ */}
      {report && (
        <section className="bg-slate-950/90 border border-slate-800 rounded-2xl p-5 space-y-4">
          <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4">
            <div>
              <h4 className="text-base font-semibold text-white">
                Matrice de Dérive &amp; Preuves par Gène ({filteredAlgorithms.length} / {statusCounts.total})
              </h4>
              <p className="text-xs text-slate-400 mt-0.5">
                Poids persisté wᵢ, poids régulé en direct par EpiGenome-SQ, utilité empirique uᵢ, écart Δ et test de rang Mann-Whitney.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 w-full xl:w-auto">
              <div className="relative flex-1 sm:flex-initial">
                <Search
                  size={13}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filtrer un canal..."
                  className="w-full sm:w-48 pl-8 pr-3 py-1.5 bg-slate-900 border border-slate-800 rounded-lg text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
                {[
                  { id: "all", label: `Tous (${statusCounts.total})` },
                  { id: "DIVERGENT", label: `Divergents (${statusCounts.divergent})` },
                  { id: "OVER_WEIGHTED", label: `Surpondérés (${statusCounts.over})` },
                  { id: "UNDER_WEIGHTED", label: `Sous-pondérés (${statusCounts.under})` },
                  { id: "OPTIMAL", label: `Optimaux (${statusCounts.optimal})` },
                  { id: "PROVEN", label: `Prouvés WY/FDR (${statusCounts.proven})` },
                ].map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setFilterStatus(f.id)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      filterStatus === f.id
                        ? "bg-cyan-600 text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-800 rounded-xl">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-900/90 border-b border-slate-800 text-slate-400 font-mono text-[11px] uppercase tracking-wider">
                  <th className="py-2.5 px-3">Canal Algorithmique</th>
                  <th className="py-2.5 px-3 text-right">Base wᵢ</th>
                  <th className="py-2.5 px-3 text-right">Live EpiGenome-SQ</th>
                  <th className="py-2.5 px-3 text-right">Utilité uᵢ</th>
                  <th className="py-2.5 px-3 text-right">Écart Δ</th>
                  <th className="py-2.5 px-3">Preuve &amp; Crédibilité</th>
                  <th className="py-2.5 px-3">Statut Dérive</th>
                  <th className="py-2.5 px-3 text-right">Hits</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                {filteredAlgorithms.map((algo) => {
                  const gov = governanceByKey.get(algo.algoKey as AlgoKey);
                  const isLockedMachine = gov?.isLockedZero === true;
                  const driftMeta = DRIFT_STATUS_META[algo.status] || {
                    label: algo.status,
                    glyph: "·",
                    toneClass: "text-slate-400",
                  };
                  const proofMeta =
                    gov?.proofStatus != null
                      ? PROOF_STATUS_META[gov.proofStatus]
                      : null;

                  return (
                    <tr
                      key={algo.algoKey}
                      className={`transition-colors ${
                        isLockedMachine
                          ? "opacity-55 bg-slate-950/40"
                          : "hover:bg-slate-900/60"
                      }`}
                    >
                      <td className="py-2.5 px-3 font-sans">
                        <div className="font-semibold text-white">
                          {algo.label}
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {algo.algoKey}
                          {isLockedMachine ? " · Verrouillé 0% (sans machine)" : ""}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 text-right text-slate-300">
                        {(algo.injectedWeight * 100).toFixed(2)}%
                      </td>

                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        {gov ? (
                          <div>
                            <span className="text-white font-semibold">
                              {gov.regulatedWeightPct.toFixed(2)}%
                            </span>
                            <span
                              className={`ml-1.5 text-[11px] ${
                                gov.deltaPct > 0.01
                                  ? "text-emerald-400"
                                  : gov.deltaPct < -0.01
                                    ? "text-amber-400"
                                    : "text-slate-500"
                              }`}
                            >
                              ({gov.deltaPct >= 0 ? "+" : ""}
                              {gov.deltaPct.toFixed(2)}%)
                            </span>
                          </div>
                        ) : (
                          <span className="text-slate-500">n/d</span>
                        )}
                      </td>

                      <td className="py-2.5 px-3 text-right text-cyan-400 font-semibold">
                        {(algo.empiricalUtility * 100).toFixed(2)}%
                      </td>

                      <td className="py-2.5 px-3 text-right">
                        <span
                          className={`inline-flex items-center justify-end gap-1 font-semibold ${
                            algo.driftDelta > 0
                              ? "text-amber-400"
                              : algo.driftDelta < 0
                                ? "text-cyan-400"
                                : "text-slate-400"
                          }`}
                        >
                          {algo.driftDelta > 0 ? (
                            <ArrowUpRight size={12} />
                          ) : (
                            <ArrowDownRight size={12} />
                          )}
                          {(Math.abs(algo.driftDelta) * 100).toFixed(2)}%
                        </span>
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {proofMeta && gov ? (
                          <div className="space-y-0.5">
                            <div className={`font-medium ${proofMeta.toneClass}`}>
                              {proofMeta.glyph} {proofMeta.label}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              EB {gov.ebCredPct != null ? `${gov.ebCredPct.toFixed(0)}%` : "n/d"} · AUC{" "}
                              {gov.aucMean != null ? `${(gov.aucMean * 100).toFixed(1)}%` : "n/d"}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-500">En attente</span>
                        )}
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span className={`font-semibold ${driftMeta.toneClass}`}>
                          {driftMeta.glyph} {driftMeta.label}
                        </span>
                      </td>

                      <td className="py-2.5 px-3 text-right text-slate-200 font-semibold">
                        {algo.hitContributionCount}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 5. Causal Conclusions & Adjustments */}
      {report && report.causalSummary.length > 0 && (
        <section className="bg-slate-950/90 border border-slate-800 rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2 text-cyan-400">
            <ShieldCheck size={16} />
            <h4 className="text-sm font-semibold text-white">
              Synthèse &amp; Recommandations de Calibration Déterministe
            </h4>
          </div>

          <ul className="space-y-1.5 text-xs text-slate-300 font-mono">
            {report.causalSummary.map((text, idx) => (
              <li
                key={idx}
                className="p-2.5 bg-slate-900/70 rounded-lg border border-slate-800/80 leading-relaxed"
              >
                {idx + 1}. {text}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};

export default DnaPerformanceDriftPanel;

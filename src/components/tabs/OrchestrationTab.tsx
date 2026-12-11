import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  getFullOrchestrationAnalysis,
  analyzeShortTermMimicry,
} from "../../services/orchestrationService";
import {
  buildOrchestrationLinkMatrix,
  evaluateOrchestrationWalkForwardOos,
  type OrchestrationLinkCell,
  type OrchestrationLinkType,
} from "../../services/backtest/moduleOosValidators";
import { OosBenchmarkContractStrip } from "./backtest/OosBenchmarkContractStrip";
import { useNexusStore, useUnifiedEngineConfig } from "../../store/useNexusStore";
import {
  toEngineOutsiderQuota,
  PREDICTION_SOURCE_LABELS,
} from "../../services/prediction/engineConfig";
import { normalizeDrawName } from "../../constants";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import type {
  OrchestrationMetrics,
  DrawResult,
  MimicryMetric,
  ScoreComposition,
  Prediction,
} from "../../types";
import { savePredictionToHistory } from "../../services/predictionHistoryService";
import { NumberBall } from "../NumberBall";
import { OrchestrationRadar } from "../OrchestrationRadar";
import {
  Activity,
  Layers,
  Zap,
  Target,
  Binary,
  Copy,
  Wand2,
  Save,
  Share2,
  Workflow,
  Network,
  Grid,
  RefreshCw,
} from "lucide-react";
import { saveTicket } from "../../services/userPreferencesService";
import { useToast } from "../ui/Toast";
import { TicketXRay } from "../TicketXRay";
import { audioEngine } from "../../utils/audioEngine";

interface OrchestrationTabProps {
  drawName: string;
}

const LINK_BADGE_COLORS: Record<OrchestrationLinkType, string> = {
  Inertie: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
  Voisin: "bg-blue-500/20 text-blue-300 border-blue-500/40",
  Miroir: "bg-fuchsia-500/20 text-fuchsia-300 border-fuchsia-500/40",
  Shadow: "bg-amber-500/20 text-amber-300 border-amber-500/40",
  Markov: "bg-indigo-500/20 text-indigo-300 border-indigo-500/40",
  Neutre: "bg-slate-900/80 text-slate-500 border-slate-800/80",
};

const LINK_SHORT_LABEL: Record<OrchestrationLinkType, string> = {
  Inertie: "INE",
  Voisin: "VOI",
  Miroir: "MIR",
  Shadow: "SHD",
  Markov: "MKV",
  Neutre: "·",
};

// --- COMPOSANT VECTOR FLOW CHART ---
const VectorFlowChart: React.FC<{
  prevDraw: number[];
  candidates: number[];
}> = ({ prevDraw, candidates }) => {
  const [hoveredNode, setHoveredNode] = useState<{
    id: number;
    type: "src" | "tgt";
  } | null>(null);
  const safeCandidates = Array.isArray(candidates) ? candidates : [];
  const safePrevDraw = Array.isArray(prevDraw) ? prevDraw : [];
  const topCands = safeCandidates.slice(0, 8);

  const links = useMemo(() => {
    const l: {
      src: number;
      tgt: number;
      type: string;
      color: string;
      strength: number;
    }[] = [];
    safePrevDraw.forEach((src) => {
      topCands.forEach((tgt) => {
        let type = "";
        let color = "";
        let strength = 0;

        if (src === tgt) {
          type = "Inertie";
          color = "#10b981";
          strength = 3;
        } else if (Math.abs(src - tgt) === 1) {
          type = "Voisin";
          color = "#3b82f6";
          strength = 1.5;
        } else if (src === 91 - tgt) {
          type = "Miroir";
          color = "#ec4899";
          strength = 2;
        } else if (
          src.toString().split("").reverse().join("") === tgt.toString() &&
          src > 10
        ) {
          type = "Shadow";
          color = "#f59e0b";
          strength = 2;
        }

        if (type) l.push({ src, tgt, type, color, strength });
      });
    });
    return l;
  }, [safePrevDraw, topCands]);

  const isLinkActive = (src: number, tgt: number) => {
    if (!hoveredNode) return true;
    if (hoveredNode.type === "src" && hoveredNode.id === src) return true;
    if (hoveredNode.type === "tgt" && hoveredNode.id === tgt) return true;
    return false;
  };

  return (
    <div className="bg-slate-950 text-white p-5 md:p-7 rounded-xl border border-slate-800/80 overflow-hidden relative min-h-[430px] flex flex-col justify-between group select-none">
      <div className="absolute top-0 bottom-0 left-24 right-24 border-x border-dashed border-slate-800/60" />

      <div className="flex justify-between items-stretch relative z-10 h-full gap-6">
        {/* SOURCE COLUMN (T-1) */}
        <div className="flex flex-col justify-around items-center w-24 py-3 relative z-20">
          <div className="text-[10px] font-mono uppercase font-bold text-slate-400 tracking-wider bg-slate-900 px-2.5 py-1 rounded-lg border border-slate-800 mb-2">
            T-1 Source
          </div>
          {safePrevDraw.map((n) => {
            const isActive = hoveredNode
              ? (hoveredNode.type === "src" && hoveredNode.id === n) ||
                links.some(
                  (l) =>
                    l.src === n &&
                    l.tgt ===
                      (hoveredNode.type === "tgt" ? hoveredNode.id : -1),
                )
              : true;
            return (
              <div
                key={`src-${n}`}
                className={`transition-all duration-300 transform ${
                  isActive ? "scale-105 opacity-100" : "scale-90 opacity-20"
                }`}
                onMouseEnter={() => setHoveredNode({ id: n, type: "src" })}
                onMouseLeave={() => setHoveredNode(null)}
              >
                <NumberBall number={n} size="md" />
              </div>
            );
          })}
        </div>

        {/* SVG CONNECTIONS LAYER */}
        <div className="flex-1 relative">
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            className="absolute inset-0 w-full h-full pointer-events-none"
            style={{ overflow: "visible" }}
          >
            {links.map((link, i) => {
              const sIdx = safePrevDraw.indexOf(link.src);
              const tIdx = topCands.indexOf(link.tgt);
              if (sIdx === -1 || tIdx === -1) return null;

              const isActive = isLinkActive(link.src, link.tgt);
              if (!isActive && hoveredNode) return null;

              const sY = ((sIdx + 0.5) / Math.max(1, safePrevDraw.length)) * 100;
              const tY = ((tIdx + 0.5) / Math.max(1, topCands.length)) * 100;

              return (
                <path
                  key={i}
                  d={`M 0 ${sY} C 40 ${sY}, 60 ${tY}, 100 ${tY}`}
                  fill="none"
                  stroke={link.color}
                  strokeWidth={isActive ? link.strength * 2 : 1}
                  strokeOpacity={isActive ? 0.8 : 0.15}
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                  strokeDasharray={isActive ? "4 8" : "none"}
                />
              );
            })}
          </svg>

          {hoveredNode &&
            links.map((link, i) => {
              const isActive = isLinkActive(link.src, link.tgt);
              if (!isActive) return null;
              const sIdx = safePrevDraw.indexOf(link.src);
              const tIdx = topCands.indexOf(link.tgt);
              const topPos =
                ((sIdx + tIdx + 1) / (safePrevDraw.length + topCands.length)) *
                100;

              return (
                <div
                  key={`lbl-${i}`}
                  className="absolute left-1/2 -translate-x-1/2 transition-all duration-300 pointer-events-none z-30"
                  style={{ top: `${topPos}%` }}
                >
                  <span
                    className="text-[10px] font-mono font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-slate-900 border border-slate-700"
                    style={{ color: link.color }}
                  >
                    {link.type}
                  </span>
                </div>
              );
            })}
        </div>

        {/* TARGET COLUMN (Predictions) */}
        <div className="flex flex-col justify-around items-center w-24 py-3 relative z-20">
          <div className="text-[10px] font-mono uppercase font-bold text-indigo-300 tracking-wider bg-slate-900 px-2.5 py-1 rounded-lg border border-indigo-500/30 mb-2">
            IA Cibles
          </div>
          {topCands.map((n) => {
            const isActive = hoveredNode
              ? (hoveredNode.type === "tgt" && hoveredNode.id === n) ||
                links.some(
                  (l) =>
                    l.tgt === n &&
                    l.src ===
                      (hoveredNode.type === "src" ? hoveredNode.id : -1),
                )
              : true;
            return (
              <div
                key={`tgt-${n}`}
                className={`cursor-pointer transition-all duration-300 transform ${
                  isActive ? "scale-110 opacity-100 z-10" : "scale-90 opacity-20"
                }`}
                onMouseEnter={() => setHoveredNode({ id: n, type: "tgt" })}
                onMouseLeave={() => setHoveredNode(null)}
                onClick={() => useNexusStore.getState().setInspectingNumber(n)}
              >
                <NumberBall
                  number={n}
                  size="md"
                  selected={hoveredNode?.id === n && hoveredNode?.type === "tgt"}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

const MimicryCard: React.FC<{ mimicry: MimicryMetric[] }> = ({ mimicry }) => {
  return (
    <div className="bg-slate-950/95 p-5 rounded-2xl border border-slate-800 h-full flex flex-col">
      <div className="flex items-center justify-between border-b border-slate-800 pb-3 mb-4">
        <h4 className="text-xs font-mono font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2">
          <Copy size={15} className="text-amber-400" />
          <span>Mimétisme Séquentiel</span>
        </h4>
        <span className="text-[10px] font-mono text-slate-500 tabular-nums">
          {mimicry.length} signaux
        </span>
      </div>

      {mimicry.length === 0 ? (
        <div className="text-center text-xs font-mono text-slate-500 py-8 my-auto">
          Aucun pattern de répétition immédiate détecté sur T, T-1, T-2.
        </div>
      ) : (
        <div className="space-y-2.5 flex-1 overflow-y-auto custom-scrollbar max-h-[290px] pr-1">
          {mimicry.slice(0, 5).map((m) => (
            <div
              key={m.number}
              className="flex items-center justify-between p-3 rounded-xl bg-slate-900/70 border border-slate-800 hover:border-amber-500/40 transition-colors"
            >
              <div className="flex items-center gap-3">
                <NumberBall number={m.number} size="sm" />
                <div>
                  <div className="text-[11px] font-mono font-bold text-slate-200 uppercase">
                    {m.type}
                  </div>
                  <div className="text-[10px] font-mono text-slate-500">
                    Source: {m.sourceDraw}
                  </div>
                </div>
              </div>
              <div className="flex flex-col items-end font-mono tabular-nums">
                <span
                  className={`text-sm font-black ${
                    m.score >= 50 ? "text-emerald-400" : "text-indigo-400"
                  }`}
                >
                  {m.score} pts
                </span>
                <div className="h-1 w-14 bg-slate-800 rounded-sm mt-1 overflow-hidden">
                  <div
                    className={`h-full ${
                      m.score >= 50 ? "bg-emerald-500" : "bg-indigo-500"
                    }`}
                    style={{ width: `${Math.min(100, m.score)}%` }}
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const OrchestrationTab: React.FC<OrchestrationTabProps> = ({
  drawName,
}) => {
  const history = useNexusStore((state) => state.history);
  const nexusLoading = useNexusStore((state) => state.loading);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const lastPrediction = useNexusStore((state) => state.lastPrediction);
  const setActivePrediction = useNexusStore((state) => state.setActivePrediction);
  const engineConfig = useUnifiedEngineConfig();
  const { showToast } = useToast();

  const [metrics, setMetrics] = useState<
    | (OrchestrationMetrics & {
        candidatesDetails?: Record<number, ScoreComposition>;
      })
    | null
  >(null);
  const [prevDraw, setPrevDraw] = useState<DrawResult | null>(null);
  const [mimicryData, setMimicryData] = useState<MimicryMetric[]>([]);
  const [loading, setLoading] = useState(true);
  const [generatedTicket, setGeneratedTicket] = useState<number[] | null>(null);
  const [currentPrediction, setCurrentPrediction] =
    useState<Prediction | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);

  // Nouveaux contrôles console OOS & Matrice interactive
  const [oosDepth, setOosDepth] = useState<15 | 30 | 50>(30);
  const [selectedLinkCell, setSelectedLinkCell] =
    useState<OrchestrationLinkCell | null>(null);

  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    const load = async () => {
      setLoading(true);
      try {
        if (history.length > 2 && isMounted.current) {
          const validHistory = history.filter(
            (d) => d && Array.isArray(d.gagnants) && d.gagnants.length > 0,
          );
          if (validHistory.length < 3) {
            setLoading(false);
            return;
          }
          const [res, mim] = await Promise.all([
            getFullOrchestrationAnalysis(drawName, validHistory, globalWeights),
            Promise.resolve(analyzeShortTermMimicry(validHistory)),
          ]);

          if (isMounted.current) {
            setMetrics(res);
            setMimicryData(mim);
            setPrevDraw(validHistory[0]);
            setSelectedLinkCell(null);
          }
        }
      } catch (e) {
        console.error(e);
      } finally {
        if (isMounted.current) setLoading(false);
      }
    };
    load();
    return () => {
      isMounted.current = false;
    };
  }, [drawName, history, globalWeights]);

  const oosMetrics = useMemo(() => {
    if (history.length < 10) return null;
    return evaluateOrchestrationWalkForwardOos({
      drawName,
      history,
      weights: globalWeights,
      depth: oosDepth,
    });
  }, [drawName, history, globalWeights, oosDepth]);

  const linkMatrix = useMemo(() => {
    if (!prevDraw || !metrics) return null;
    return buildOrchestrationLinkMatrix(
      prevDraw.gagnants,
      metrics.topCandidates,
      metrics.candidatesDetails,
      history,
    );
  }, [prevDraw, metrics, history]);

  const selectedTargetAxis = useMemo(() => {
    if (!selectedLinkCell || !linkMatrix) return null;
    return (
      linkMatrix.axisBreakdown.find(
        (b) => b.number === selectedLinkCell.target,
      ) ?? null
    );
  }, [selectedLinkCell, linkMatrix]);

  const handleGenerateTicket = async () => {
    audioEngine.play("click");
    if (!metrics || metrics.topCandidates.length < 5) return;

    setIsGenerating(true);
    setGeneratedTicket(null);
    setCurrentPrediction(null);

    try {
      const ticketNumbers = metrics.topCandidates
        .slice(0, 5)
        .map((c) => c.number)
        .sort((a, b) => a - b);

      const scopedHistory = purifyHistoryForDraw(drawName, history);
      const { generateMasterPrediction, refinalizePredictionSelection } =
        await import("../../services/prediction/predictionFacade");
      const prediction = await generateMasterPrediction(
        drawName,
        scopedHistory,
        engineConfig.temporalDepth,
        globalWeights,
        undefined,
        undefined,
        false,
        engineConfig.adversarialMode,
        toEngineOutsiderQuota(engineConfig.forcedOutsiderCount),
        engineConfig.isForensicOptimized,
        undefined,
        undefined,
        engineConfig.useSpatioTemporalHawkes,
        engineConfig.useCloudEngine,
      );

      let harmonizedPrediction: Prediction;
      try {
        harmonizedPrediction = await refinalizePredictionSelection({
          drawName,
          history: scopedHistory,
          selection: ticketNumbers,
          basePrediction: prediction,
          weights: globalWeights,
          config: engineConfig,
          sourceModule: "orchestration",
          sourceLabel: PREDICTION_SOURCE_LABELS.orchestration,
          candidates: metrics.topCandidates.map((c) => c.number),
        });
      } catch (refinalizeErr) {
        console.warn("Re-finalisation Orchestration ignorée, repli local:", refinalizeErr);
        harmonizedPrediction = {
          ...prediction,
          drawName,
          suggestedNumbers: ticketNumbers,
          candidates: metrics.topCandidates
            .map((c) => c.number)
            .filter((n) => !ticketNumbers.includes(n))
            .slice(0, 10),
          sourceModule: "orchestration",
          sourceLabel: PREDICTION_SOURCE_LABELS.orchestration,
          appliedInferenceConfig: { ...engineConfig },
        };
      }

      setGeneratedTicket(ticketNumbers);
      setCurrentPrediction(harmonizedPrediction);
      setActivePrediction(harmonizedPrediction, {
        sourceModule: "orchestration",
        sourceLabel: PREDICTION_SOURCE_LABELS.orchestration,
      });
      audioEngine.play("success");
      showToast(
        "Synthèse Harmonique terminée et définie comme prédiction active.",
        "success",
      );
    } catch (e) {
      console.error(e);
      showToast("Erreur lors de la génération.", "error");
    } finally {
      setIsGenerating(false);
    }
  };

  const handlePromoteToActive = () => {
    audioEngine.play("click");
    if (!currentPrediction) return;
    setActivePrediction(currentPrediction, {
      sourceModule: "orchestration",
      sourceLabel: PREDICTION_SOURCE_LABELS.orchestration,
    });
    audioEngine.play("success");
    showToast("Ticket d'orchestration défini comme prédiction active.", "success");
  };

  const handleSaveTicket = async () => {
    audioEngine.play("click");
    if (!generatedTicket || !currentPrediction) return;

    await saveTicket({
      numbers: generatedTicket,
      drawName,
      strategy: "Orchestration Elite",
    });
    const scopedHistory = purifyHistoryForDraw(drawName, history);
    await savePredictionToHistory(drawName, {
      ...currentPrediction,
      drawName,
      sourceModule: currentPrediction.sourceModule || "orchestration",
      sourceLabel:
        currentPrediction.sourceLabel || PREDICTION_SOURCE_LABELS.orchestration,
    }, undefined, undefined, scopedHistory);

    audioEngine.play("success");
    showToast("Ticket sauvegardé et autopsié.", "success");
  };

  const handleExportTicket = async () => {
    audioEngine.play("click");
    const ticketElement = document.getElementById("generated-ticket-view");
    if (!ticketElement) return;

    try {
      const { default: html2canvas } = await import("html2canvas");
      const canvas = await html2canvas(ticketElement, {
        backgroundColor: "#020617",
        scale: 2,
        logging: false,
      });

      const image = canvas.toDataURL("image/png");
      const link = document.createElement("a");
      link.href = image;
      link.download = `NexusPro_Ticket_${drawName}_${new Date().toISOString().split("T")[0]}.png`;
      link.click();

      showToast("Ticket exporté avec succès !", "success");
      audioEngine.play("success");
    } catch (e) {
      console.error("Export error:", e);
      showToast("Erreur lors de l'export.", "error");
      audioEngine.play("error");
    }
  };

  if (!metrics && (nexusLoading || loading))
    return (
      <div className="bg-slate-950/95 border border-slate-800 rounded-2xl flex flex-col items-center justify-center p-24 gap-4">
        <RefreshCw className="text-cyan-400 animate-spin" size={32} />
        <p className="font-mono font-bold text-cyan-400 uppercase tracking-[0.25em] text-xs">
          Triangulation Vectorielle Walk-Forward (ADN Actif)...
        </p>
      </div>
    );

  if (!metrics)
    return (
      <div className="bg-slate-950/95 border border-slate-800 rounded-2xl p-16 text-center font-mono text-xs text-slate-400">
        Historique insuffisant pour l'orchestration ({drawName}).
      </div>
    );

  const stabilityScore =
    typeof metrics.stabilityScore === "number" &&
    Number.isFinite(metrics.stabilityScore)
      ? metrics.stabilityScore
      : null;
  const spreadFactor =
    typeof metrics.spreadFactor === "number" &&
    Number.isFinite(metrics.spreadFactor)
      ? metrics.spreadFactor
      : null;
  const regimeConfidence =
    typeof metrics.regimeDiagnostic?.confidenceInRegime === "number" &&
    Number.isFinite(metrics.regimeDiagnostic.confidenceInRegime)
      ? metrics.regimeDiagnostic.confidenceInRegime
      : null;

  return (
    <div className="space-y-6 animate-fade-in pb-20 w-full overflow-hidden">
      {/* HERO CONSOLE */}
      <section className="bg-slate-950/95 border border-slate-800 rounded-2xl p-6 md:p-8 relative overflow-hidden">
        <div className="flex flex-col xl:flex-row justify-between items-stretch gap-6">
          <div className="flex-1 flex flex-col justify-between space-y-4">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono uppercase tracking-wider text-cyan-400 font-bold">
                <Share2 size={13} />
                <span>● INTERCONNEXION TEMPORELLE · {drawName}</span>
              </div>
              <h3 className="text-2xl md:text-4xl font-black text-white tracking-tight">
                Orchestration <span className="text-indigo-400">Flux</span>
              </h3>
            </div>
            <p className="text-slate-400 text-xs md:text-sm max-w-2xl leading-relaxed border-l-2 border-indigo-500/40 pl-4">
              {metrics.narrativeLesson}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 xl:min-w-[540px] font-mono tabular-nums">
            <div className="bg-slate-900/70 p-4 rounded-xl border border-slate-800 flex flex-col justify-between">
              <span className="text-[10px] font-bold text-indigo-300 uppercase tracking-wider">
                Lift OOS ({oosDepth} tir.)
              </span>
              <div className="text-2xl font-black text-white my-1.5">
                {oosMetrics ? `${oosMetrics.hitLift.toFixed(2)}x` : "n/d"}
              </div>
              <span className="text-[10px] text-slate-400">
                Top10 court terme : {metrics.backtestAccuracy}%
              </span>
            </div>

            <div className="bg-slate-900/70 p-4 rounded-xl border border-slate-800 flex flex-col justify-between">
              <span className="text-[10px] font-bold text-emerald-400 uppercase tracking-wider">
                Stabilité Gate
              </span>
              <div className="text-2xl font-black text-white my-1.5">
                {stabilityScore === null
                  ? "n/d"
                  : `${Math.round(stabilityScore * 100)}%`}
              </div>
              <span className="text-[10px] text-slate-400">
                {spreadFactor === null
                  ? "Lissage n/d"
                  : `Lissage ${(spreadFactor * 100).toFixed(1)}%`}
              </span>
            </div>

            <div className="bg-slate-900/70 p-4 rounded-xl border border-slate-800 flex flex-col justify-between">
              <span className="text-[10px] font-bold text-rose-400 uppercase tracking-wider">
                Régime Actif
              </span>
              <div className="text-xl font-black text-white capitalize my-1.5">
                {metrics.regimeDiagnostic?.regime ?? "n/d"}
              </div>
              <span className="text-[10px] text-slate-400">
                {regimeConfidence === null
                  ? "Confiance n/d"
                  : `Conf. ${Math.round(regimeConfidence * 100)}%`}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* BANC DE VALIDATION WALK-FORWARD HORS ÉCHANTILLON (CONTRE H0) */}
      {oosMetrics && oosMetrics.evaluatedDraws > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
              ● Profondeur causale Walk-Forward (strictement sans fuite future)
            </span>
            <div className="inline-flex bg-slate-950 border border-slate-800 rounded-lg p-1 gap-1">
              {([15, 30, 50] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setOosDepth(d)}
                  className={`px-3 py-1 rounded text-[11px] font-mono font-bold uppercase whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    oosDepth === d
                      ? "bg-indigo-600 text-white"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  {d} tirages
                </button>
              ))}
            </div>
          </div>
          <OosBenchmarkContractStrip
            metrics={oosMetrics}
            title={`Validation Walk-Forward Orchestration — ${drawName}`}
            subtitle="Évaluation causale tirage après tirage du Top-5 Orchestration contre la référence uniforme H₀ (p₀ = 5/90, Brier Null = 0.05247)."
            sourceLabel={`ADN Actif · ${oosDepth} pas`}
          />
        </div>
      )}

      {/* FLOW CHART & ANALYSIS */}
      <div className="grid lg:grid-cols-12 gap-6">
        {prevDraw && (
          <div className="lg:col-span-8">
            <div className="bg-slate-950/95 p-4 rounded-2xl border border-slate-800 space-y-3">
              <div className="px-2 flex items-center justify-between">
                <h4 className="text-xs font-mono font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2">
                  <Zap size={15} className="text-indigo-400" />
                  <span>Flux d'Influence Directe (T-1 ➜ IA)</span>
                </h4>
                <span className="text-[10px] font-mono text-slate-500">
                  Survoler ou cliquer un nœud
                </span>
              </div>
              <VectorFlowChart
                prevDraw={prevDraw.gagnants}
                candidates={metrics.topCandidates.map((c) => c.number)}
              />
            </div>
          </div>
        )}

        <div className="lg:col-span-4 flex flex-col gap-6">
          <div className="flex-1">
            <MimicryCard mimicry={mimicryData} />
          </div>
          <div className="bg-slate-950/95 p-5 rounded-2xl border border-slate-800">
            <h4 className="text-xs font-mono font-bold text-slate-300 uppercase tracking-wider mb-3 flex items-center gap-2">
              <Activity size={15} className="text-rose-400" />
              <span>Radar Menaces</span>
            </h4>
            <div className="h-48">
              <OrchestrationRadar drawName={drawName} />
            </div>
          </div>
        </div>
      </div>

      {/* MATRICE INTERACTIVE SOURCE (T-1) × CIBLES (IA TOP-10) */}
      {linkMatrix && linkMatrix.sources.length > 0 && (
        <section className="bg-slate-950/95 border border-slate-800 rounded-2xl p-5 md:p-6 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
            <div>
              <h4 className="text-sm font-black uppercase tracking-wide text-white flex items-center gap-2">
                <Grid size={16} className="text-cyan-400" />
                <span>Matrice Vectorielle T-1 × Candidats IA (Top 10)</span>
              </h4>
              <p className="text-[11px] text-slate-400 font-mono mt-0.5">
                Cliquez sur une cellule pour auditer le type de couplage (Inertie, Voisin, Miroir, Shadow, Markov) et la décomposition 4 axes du candidat cible.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono">
              <span className="text-emerald-300">● INE: Identique</span>
              <span className="text-blue-300">● VOI: ±1</span>
              <span className="text-fuchsia-300">● MIR: 91−n</span>
              <span className="text-amber-300">● SHD: Inversion</span>
              <span className="text-indigo-300">● MKV: Empirique</span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse font-mono tabular-nums text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-[10px] text-slate-400 uppercase">
                  <th className="py-2 px-2 text-left">T-1 \ IA</th>
                  {linkMatrix.targets.map((tgt) => (
                    <th key={tgt} className="py-2 px-1.5 text-center">
                      <button
                        type="button"
                        onClick={() =>
                          useNexusStore.getState().setInspectingNumber(tgt)
                        }
                        className="px-2 py-1 rounded bg-slate-900 border border-slate-700 text-indigo-300 hover:border-cyan-400 cursor-pointer"
                        title={`Inspecter le numéro ${tgt}`}
                      >
                        {String(tgt).padStart(2, "0")}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {linkMatrix.cells.map((row, rIdx) => {
                  const srcNum = linkMatrix.sources[rIdx];
                  return (
                    <tr
                      key={srcNum}
                      className="border-b border-slate-900 last:border-b-0"
                    >
                      <td className="py-2 px-2 font-bold text-slate-200">
                        <span className="inline-block px-2 py-1 rounded bg-slate-900 border border-slate-800">
                          {String(srcNum).padStart(2, "0")}
                        </span>
                      </td>
                      {row.map((cell) => {
                        const isSelected =
                          selectedLinkCell?.source === cell.source &&
                          selectedLinkCell?.target === cell.target;
                        return (
                          <td key={cell.target} className="p-1 text-center">
                            <button
                              type="button"
                              onClick={() => {
                                audioEngine.play("click");
                                setSelectedLinkCell(isSelected ? null : cell);
                              }}
                              className={`w-full py-1.5 px-1 rounded border text-[10px] font-bold transition-colors cursor-pointer ${
                                LINK_BADGE_COLORS[cell.linkType]
                              } ${
                                isSelected
                                  ? "ring-2 ring-cyan-400 border-cyan-400"
                                  : "hover:border-slate-500"
                              }`}
                              title={`${cell.source} → ${cell.target} · ${cell.linkType} (${cell.markovTransitions} Markov)`}
                            >
                              <div>{LINK_SHORT_LABEL[cell.linkType]}</div>
                              <div className="text-[9px] opacity-80">
                                {cell.markovTransitions > 0
                                  ? `×${cell.markovTransitions}`
                                  : "—"}
                              </div>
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

          {selectedLinkCell && (
            <div className="bg-slate-900/80 border border-cyan-500/30 rounded-xl p-4 grid grid-cols-1 md:grid-cols-3 gap-4 font-mono text-xs">
              <div className="space-y-1">
                <div className="text-[10px] text-cyan-400 uppercase font-bold">
                  Couplage Sélectionné
                </div>
                <div className="text-base font-black text-white">
                  {String(selectedLinkCell.source).padStart(2, "0")} →{" "}
                  {String(selectedLinkCell.target).padStart(2, "0")} ·{" "}
                  <span className="text-indigo-300">
                    {selectedLinkCell.linkType}
                  </span>
                </div>
                <div className="text-[11px] text-slate-400">
                  Transitions Markov historiques :{" "}
                  <strong className="text-white">
                    {selectedLinkCell.markovTransitions}
                  </strong>{" "}
                  · Intensité {(selectedLinkCell.intensity * 100).toFixed(0)}%
                </div>
              </div>

              {selectedTargetAxis && (
                <div className="md:col-span-2 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                  <div className="bg-slate-950 p-2.5 rounded-lg border border-slate-800">
                    <span className="text-slate-400 block text-[10px]">
                      Markov
                    </span>
                    <span className="text-indigo-300 font-bold">
                      {selectedTargetAxis.markov.toFixed(1)}
                    </span>
                  </div>
                  <div className="bg-slate-950 p-2.5 rounded-lg border border-slate-800">
                    <span className="text-slate-400 block text-[10px]">
                      Structure
                    </span>
                    <span className="text-emerald-300 font-bold">
                      {selectedTargetAxis.structural.toFixed(1)}
                    </span>
                  </div>
                  <div className="bg-slate-950 p-2.5 rounded-lg border border-slate-800">
                    <span className="text-slate-400 block text-[10px]">
                      Machine
                    </span>
                    <span className="text-amber-300 font-bold">
                      {selectedTargetAxis.machine.toFixed(1)}
                    </span>
                  </div>
                  <div className="bg-slate-950 p-2.5 rounded-lg border border-slate-800">
                    <span className="text-slate-400 block text-[10px]">
                      Tendance
                    </span>
                    <span className="text-rose-300 font-bold">
                      {selectedTargetAxis.trend.toFixed(1)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* CANDIDATES GRID WITH DNA BREAKDOWN */}
      <section className="bg-slate-950/95 p-6 md:p-7 rounded-2xl border border-slate-800 overflow-hidden">
        <div className="flex items-center justify-between gap-4 mb-6 border-b border-slate-800 pb-4">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-indigo-950/80 border border-indigo-500/30 text-indigo-400 rounded-xl">
              <Target size={20} />
            </div>
            <div>
              <h4 className="text-base md:text-lg font-black text-white uppercase tracking-tight">
                Vecteurs de Convergence
              </h4>
              <p className="text-[10px] font-mono text-slate-400 uppercase tracking-wider">
                Décomposition ADN du Signal (Top 10)
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
          {metrics.topCandidates.slice(0, 10).map((cand, idx) => {
            const details = metrics.candidatesDetails?.[cand.number] ?? {
              markov: 0,
              structural: 0,
              machine: 0,
              trend: 0,
            };
            const channels = [
              details.markov,
              details.structural,
              details.machine,
              details.trend,
            ];
            const localTotal = channels.reduce((acc, v) => acc + v, 0);
            const share = (value: number) =>
              localTotal > 0 ? (value / localTotal) * 100 : 0;

            const pMarkov = share(details.markov);
            const pStruct = share(details.structural);
            const pMachine = share(details.machine);
            const pTrend = share(details.trend);

            const uniformShare = 100 / channels.length;
            const shareTint = (p: number) =>
              Math.min(1, Math.max(0.2, (p - uniformShare / 2) / uniformShare));

            return (
              <div
                key={cand.number}
                onClick={() =>
                  useNexusStore.getState().setInspectingNumber(cand.number)
                }
                className="bg-slate-900/70 border border-slate-800 p-4 rounded-xl hover:border-indigo-500/60 transition-colors cursor-pointer relative overflow-hidden"
              >
                <div className="absolute top-3 right-3 text-[10px] font-mono font-bold text-slate-500 tabular-nums">
                  #{idx + 1}
                </div>
                <div className="flex justify-center mb-3">
                  <NumberBall
                    number={cand.number}
                    size="md"
                    isAttractor={idx < 3}
                  />
                </div>

                <div className="space-y-1.5 mb-3 font-mono tabular-nums">
                  <div className="h-1.5 w-full bg-slate-800 rounded-sm overflow-hidden flex">
                    <div
                      style={{ width: `${pMarkov}%` }}
                      className="bg-indigo-500"
                      title="Markov"
                    />
                    <div
                      style={{ width: `${pStruct}%` }}
                      className="bg-emerald-500"
                      title="Structure"
                    />
                    <div
                      style={{ width: `${pMachine}%` }}
                      className="bg-amber-500"
                      title="Machine"
                    />
                    <div
                      style={{ width: `${pTrend}%` }}
                      className="bg-rose-500"
                      title="Tendance"
                    />
                  </div>
                  <div className="flex justify-between text-[10px] font-bold uppercase text-slate-400">
                    <span>ADN</span>
                    <span className="text-slate-200">{cand.score} pts</span>
                  </div>
                </div>

                <div className="space-y-1 font-mono text-[10px] tabular-nums">
                  <div
                    className="font-bold text-indigo-400 flex items-center justify-between"
                    style={{ opacity: shareTint(pMarkov) }}
                  >
                    <span className="flex items-center gap-1">
                      <Workflow size={9} /> Markov
                    </span>
                    <span>{pMarkov.toFixed(0)}%</span>
                  </div>
                  <div
                    className="font-bold text-emerald-400 flex items-center justify-between"
                    style={{ opacity: shareTint(pStruct) }}
                  >
                    <span className="flex items-center gap-1">
                      <Layers size={9} /> Symétrie
                    </span>
                    <span>{pStruct.toFixed(0)}%</span>
                  </div>
                  <div
                    className="font-bold text-amber-400 flex items-center justify-between"
                    style={{ opacity: shareTint(pMachine) }}
                  >
                    <span className="flex items-center gap-1">
                      <Binary size={9} /> Machine
                    </span>
                    <span>{pMachine.toFixed(0)}%</span>
                  </div>
                  <div
                    className="font-bold text-rose-400 flex items-center justify-between"
                    style={{ opacity: shareTint(pTrend) }}
                  >
                    <span className="flex items-center gap-1">
                      <Activity size={9} /> Tendance
                    </span>
                    <span>{pTrend.toFixed(0)}%</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* SYNTHESIS & GENERATOR */}
      <section className="bg-slate-950/95 p-6 md:p-7 rounded-2xl border border-slate-800 relative overflow-hidden">
        <div className="flex flex-col lg:flex-row items-center justify-between gap-6">
          <div className="max-w-lg">
            <h4 className="text-xl font-black text-white uppercase tracking-tight flex items-center gap-2.5 mb-1.5">
              <Wand2 className="text-emerald-400" size={20} />
              <span>Synthèse Harmonique</span>
            </h4>
            <p className="text-slate-400 text-xs leading-relaxed">
              Générez un ticket recalibré respectant les scores d'orchestration et la cohérence géométrique (AC, Spread) puis activez-le dans le store global.
            </p>
          </div>

          <button
            type="button"
            onClick={handleGenerateTicket}
            disabled={isGenerating}
            className={`px-6 py-3.5 rounded-xl font-mono font-bold text-xs uppercase tracking-wider flex justify-center items-center gap-2.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              isGenerating
                ? "bg-slate-800 text-slate-400 cursor-not-allowed border border-slate-700"
                : "bg-emerald-600 hover:bg-emerald-500 text-white"
            }`}
          >
            {isGenerating ? (
              <>
                <RefreshCw size={16} className="animate-spin" />
                <span>Analyse en cours...</span>
              </>
            ) : (
              <>
                <Wand2 size={16} />
                <span>Générer Le Ticket</span>
              </>
            )}
          </button>
        </div>

        {generatedTicket && !isGenerating && (
          <div className="mt-8 pt-8 border-t border-slate-800">
            <div
              id="generated-ticket-view"
              className="bg-slate-900/70 rounded-2xl p-6 border border-emerald-500/30 flex flex-col items-center gap-6"
            >
              <div className="w-full flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-300 border-b border-slate-800 pb-3">
                <span>
                  Source :{" "}
                  <strong className="text-emerald-400">
                    {currentPrediction?.sourceLabel ||
                      PREDICTION_SOURCE_LABELS.orchestration}
                  </strong>
                </span>
                <span>
                  Confiance recalibrée :{" "}
                  <strong className="text-white">
                    {typeof currentPrediction?.confidence === "number"
                      ? `${currentPrediction.confidence}%`
                      : "n/d"}
                  </strong>
                  {typeof currentPrediction?.expectedLift === "number"
                    ? ` · Lift ${currentPrediction.expectedLift.toFixed(2)}×`
                    : ""}
                </span>
              </div>

              <div className="flex gap-4 scale-110">
                {generatedTicket.map((n) => (
                  <NumberBall key={n} number={n} size="md" isAttractor />
                ))}
              </div>

              <div
                className="flex flex-wrap justify-center gap-3"
                data-html2canvas-ignore
              >
                {(() => {
                  const isActiveInStore =
                    Boolean(lastPrediction) &&
                    (!lastPrediction!.drawName ||
                      normalizeDrawName(lastPrediction!.drawName) ===
                        normalizeDrawName(drawName)) &&
                    lastPrediction!.sourceModule === "orchestration" &&
                    lastPrediction!.suggestedNumbers.length ===
                      generatedTicket.length &&
                    generatedTicket.every((n) =>
                      lastPrediction!.suggestedNumbers.includes(n),
                    );
                  return (
                    <button
                      type="button"
                      onClick={handlePromoteToActive}
                      className={`px-5 py-2.5 rounded-lg font-mono font-bold text-[11px] uppercase tracking-wider flex items-center gap-2 border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                        isActiveInStore
                          ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-300"
                          : "bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-200"
                      }`}
                    >
                      <Target size={14} />
                      <span>
                        {isActiveInStore
                          ? "Prédiction Active ✓"
                          : "Définir Active"}
                      </span>
                    </button>
                  );
                })()}
                <button
                  type="button"
                  onClick={handleSaveTicket}
                  className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg font-mono font-bold text-[11px] uppercase tracking-wider flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                >
                  <Save size={14} />
                  <span>Sauvegarder</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportTicket}
                  className="px-5 py-2.5 bg-slate-800 hover:bg-slate-700 text-white rounded-lg font-mono font-bold text-[11px] uppercase tracking-wider flex items-center gap-2 border border-slate-700 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                >
                  <Share2 size={14} />
                  <span>Exporter PNG</span>
                </button>
              </div>

              <div className="w-full max-w-2xl">
                <TicketXRay
                  numbers={generatedTicket}
                  score={currentPrediction?.confidence ?? metrics.globalScore}
                  showTitle={false}
                />
              </div>

              {currentPrediction?.xapExp &&
                currentPrediction.xapExp.length > 0 && (
                  <div className="w-full bg-slate-950/90 rounded-xl p-5 border border-slate-800">
                    <h4 className="text-[10px] font-mono font-bold tracking-wider text-slate-400 uppercase mb-4 flex items-center justify-center gap-2">
                      <Network size={14} className="text-indigo-400" />
                      <span>Attribution XAP (Orchestra)</span>
                    </h4>
                    <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
                      {currentPrediction.xapExp.map((xap) => (
                        <div
                          key={xap.number}
                          className="bg-slate-900 rounded-xl p-3 border border-slate-800 flex flex-col items-center text-center font-mono tabular-nums"
                        >
                          <div className="w-8 h-8 rounded-lg bg-slate-950 flex items-center justify-center text-slate-200 font-bold mb-2 border border-slate-800">
                            {xap.number}
                          </div>
                          <span
                            className="text-[10px] uppercase font-bold text-indigo-400 mb-1 leading-tight line-clamp-1"
                            title={xap.dominantAlgo}
                          >
                            {xap.dominantAlgo}
                          </span>
                          <div className="w-full bg-slate-950 h-1 rounded-sm overflow-hidden mb-1 mt-1">
                            <div
                              className="bg-indigo-500 h-full"
                              style={{
                                width: `${xap.contributionPercentage}%`,
                              }}
                            />
                          </div>
                          <span className="text-[9px] text-slate-500">
                            {xap.contributionPercentage.toFixed(1)}% force
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};

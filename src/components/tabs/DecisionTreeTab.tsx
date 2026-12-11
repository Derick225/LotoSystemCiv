import React, { useState, useEffect, useCallback, useMemo } from "react";
import {
  runDecisionForest,
  calculateFeatureImportance,
  computeCrossModeForestComparison,
  evaluateDecisionForestWalkForward,
  FEATURES_LABELS,
  type DecisionForestMode,
  type DecisionForestDiagnostics,
  type CrossModeForestSnapshot,
  type DecisionForestWalkForwardResult,
} from "../../services/decisionTreeService";
import { refinalizePredictionSelection } from "../../services/prediction/predictionFinalize";
import { PREDICTION_SOURCE_LABELS } from "../../services/prediction/engineConfig";
import { savePredictionToHistory } from "../../services/predictionHistoryService";
import { getDrawNetworkId, INTER_DRAW_NETWORKS } from "../../constants";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import type { ForestVote } from "../../types";
import { NumberBall } from "../NumberBall";
import { useToast } from "../ui/Toast";
import { useNexusStore, useUnifiedEngineConfig } from "../../store/useNexusStore";
import {
  Vote,
  Users,
  BrainCircuit,
  Ghost,
  EyeOff,
  ShieldCheck,
  Scale,
  RotateCw,
  Search,
  AlertTriangle,
  Sparkles,
  CheckSquare,
  Square,
  SlidersHorizontal,
  Send,
  Layers,
  Lock,
} from "lucide-react";
import { audioEngine } from "../../utils/audioEngine";
import {
  FEATURE_DESCRIPTORS,
  FOREST_MODES,
  buildCandidateQuantitativeSummary,
} from "./decisionTree/decisionTreeConstants";
import { DecisionPathExplorer } from "./decisionTree/DecisionPathExplorer";
import { ForestBacktestPanel } from "./decisionTree/ForestBacktestPanel";

interface DecisionTreeTabProps {
  drawName: string;
}

type DepthPreset = "auto" | "60" | "100" | "160" | "max";

export const DecisionTreeTab: React.FC<DecisionTreeTabProps> = ({ drawName }) => {
  const { showToast } = useToast();
  const history = useNexusStore((state) => state.history);
  const nexusLoading = useNexusStore((state) => state.loading);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const setActivePrediction = useNexusStore((state) => state.setActivePrediction);
  const engineConfig = useUnifiedEngineConfig();

  const purifiedHistory = useMemo(
    () => purifyHistoryForDraw(drawName, history),
    [drawName, history]
  );

  const hasMachineData = useMemo(
    () => purifiedHistory.some((d) => Array.isArray(d.machine) && d.machine.length > 0),
    [purifiedHistory]
  );

  const networkId = useMemo(() => getDrawNetworkId(drawName), [drawName]);
  const networkMeta = networkId ? INTER_DRAW_NETWORKS[networkId] : null;

  const [depthPreset, setDepthPreset] = useState<DepthPreset>("auto");
  const effectiveDepth = useMemo(() => {
    const total = purifiedHistory.length;
    if (total === 0) return 0;
    if (depthPreset === "max") return total;
    const requested =
      depthPreset === "auto"
        ? Math.max(40, engineConfig.temporalDepth || 100)
        : Number(depthPreset);
    return Math.min(total, Math.max(40, requested));
  }, [depthPreset, engineConfig.temporalDepth, purifiedHistory.length]);

  const scopedHistory = useMemo(
    () =>
      purifiedHistory.length >= 40
        ? purifiedHistory.slice(0, effectiveDepth)
        : purifiedHistory,
    [purifiedHistory, effectiveDepth]
  );

  const [filterMode, setFilterMode] = useState<DecisionForestMode>("consensus");
  const [selectedFeatures, setSelectedFeatures] = useState<string[]>(FEATURES_LABELS);
  const [candidates, setCandidates] = useState<ForestVote[]>([]);
  const [selectedCandidate, setSelectedCandidate] = useState<ForestVote | null>(null);
  const [diagnostics, setDiagnostics] = useState<DecisionForestDiagnostics | null>(null);
  const [activeFeatureLabels, setActiveFeatureLabels] = useState<string[]>(FEATURES_LABELS);
  const [globalImportance, setGlobalImportance] = useState<Record<string, number>>({});
  const [localLoading, setLocalLoading] = useState(true);

  const [candidateSearch, setCandidateSearch] = useState("");
  const [hideConsensusTraps, setHideConsensusTraps] = useState(false);

  const [customTicket, setCustomTicket] = useState<number[] | null>(null);
  const [isPromotingTicket, setIsPromotingTicket] = useState(false);

  const [crossModeData, setCrossModeData] = useState<CrossModeForestSnapshot[] | null>(null);
  const [crossModeElapsedMs, setCrossModeElapsedMs] = useState<number | null>(null);
  const [isComparingModes, setIsComparingModes] = useState(false);

  const [wfSteps, setWfSteps] = useState(8);
  const [walkForwardResult, setWalkForwardResult] =
    useState<DecisionForestWalkForwardResult | null>(null);
  const [isRunningWalkForward, setIsRunningWalkForward] = useState(false);

  const maxWfSteps = Math.max(0, scopedHistory.length - 40);

  const loadForest = useCallback(async () => {
    if (scopedHistory.length < 40) {
      setCandidates([]);
      setSelectedCandidate(null);
      setDiagnostics(null);
      setLocalLoading(false);
      return;
    }

    setLocalLoading(true);
    try {
      const result = await runDecisionForest(
        scopedHistory,
        filterMode,
        selectedFeatures,
        drawName
      );
      const effectiveLabels =
        result.activeFeatureLabels ||
        result.diagnostics?.activeFeatureLabels ||
        (hasMachineData
          ? selectedFeatures
          : selectedFeatures.filter((f) => f !== "Machine Leak"));

      setCandidates(result.votes);
      setDiagnostics(result.diagnostics || null);
      setActiveFeatureLabels(effectiveLabels);
      setCustomTicket(null);

      if (result.votes.length > 0) {
        setSelectedCandidate((prev) => {
          if (prev) {
            const kept = result.votes.find((v) => v.candidate === prev.candidate);
            if (kept) return kept;
          }
          return result.votes[0];
        });
        const impMap = calculateFeatureImportance(result.dataset, effectiveLabels);
        setGlobalImportance(impMap);
      } else {
        setSelectedCandidate(null);
        setGlobalImportance({});
      }
    } catch {
      showToast("Calcul de la forêt décisionnelle échoué", "error");
    } finally {
      setLocalLoading(false);
    }
  }, [scopedHistory, filterMode, selectedFeatures, drawName, hasMachineData, showToast]);

  useEffect(() => {
    setCrossModeData(null);
    setWalkForwardResult(null);
    loadForest();
  }, [loadForest]);

  const handleToggleFeature = (featName: string) => {
    if (featName === "Machine Leak" && !hasMachineData) return;

    setSelectedFeatures((prev) => {
      const exists = prev.includes(featName);
      if (exists) {
        const next = prev.filter((f) => f !== featName);
        const nextEffective = hasMachineData
          ? next
          : next.filter((f) => f !== "Machine Leak");
        if (nextEffective.length === 0) {
          showToast("Au moins 1 signal actif est requis pour la forêt.", "info");
          return prev;
        }
        return next;
      }
      return FEATURES_LABELS.filter((f) => f === featName || prev.includes(f));
    });
    audioEngine.play("click");
  };

  const handlePresetFeatures = (preset: "all" | "no_machine" | "top_r2") => {
    audioEngine.play("click");
    if (preset === "all") {
      setSelectedFeatures(FEATURES_LABELS);
      return;
    }
    if (preset === "no_machine") {
      setSelectedFeatures(FEATURES_LABELS.filter((f) => f !== "Machine Leak"));
      return;
    }
    const ranked = Object.entries(globalImportance)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name]) => name);
    if (ranked.length > 0) {
      setSelectedFeatures(FEATURES_LABELS.filter((f) => ranked.includes(f)));
    }
  };

  const defaultTop5 = useMemo(
    () => candidates.slice(0, 5).map((c) => c.candidate),
    [candidates]
  );

  const activeTicket = useMemo(() => {
    if (customTicket && customTicket.length === 5) return customTicket;
    return defaultTop5;
  }, [customTicket, defaultTop5]);

  const handleToggleTicketNumber = (num: number) => {
    audioEngine.play("click");
    const base = customTicket ? [...customTicket] : [...defaultTop5];
    if (base.includes(num)) {
      if (base.length <= 1) return;
      setCustomTicket(base.filter((n) => n !== num));
      return;
    }
    if (base.length >= 5) {
      showToast("Retirez un numéro du ticket avant d'en ajouter un autre (max 5).", "info");
      return;
    }
    setCustomTicket([...base, num].sort((a, b) => a - b));
  };

  const handlePromoteTicket = async () => {
    const ticket = (customTicket ?? defaultTop5).slice(0, 5);
    if (ticket.length !== 5) {
      showToast("Sélectionnez exactement 5 numéros pour activer la prédiction.", "info");
      return;
    }
    setIsPromotingTicket(true);
    try {
      const modeMeta = FOREST_MODES[filterMode];
      const sourceLabel = `${PREDICTION_SOURCE_LABELS.decision_forest} · ${modeMeta.shortLabel}`;
      const remainingCandidates = candidates
        .map((v) => v.candidate)
        .filter((n) => !ticket.includes(n))
        .slice(0, 10);

      const finalized = await refinalizePredictionSelection({
        drawName,
        history: purifiedHistory,
        selection: ticket,
        weights: globalWeights,
        config: {
          ...engineConfig,
          temporalDepth: effectiveDepth || engineConfig.temporalDepth,
        },
        sourceModule: "decision_forest",
        sourceLabel,
        candidates: remainingCandidates,
        analysisOverride: `Forêt Décisionnelle Floue (${modeMeta.label}, ${activeFeatureLabels.length} signaux actifs, ${diagnostics?.treesBuiltCount ?? 0} arbres OOB)`,
      });

      await savePredictionToHistory(drawName, finalized, undefined, undefined, purifiedHistory);
      setActivePrediction(finalized, {
        sourceModule: "decision_forest",
        sourceLabel,
      });
      audioEngine.play("success");
      showToast(`Ticket Forêt (${ticket.join(" · ")}) promu en Prédiction Active.`, "success");
    } catch {
      showToast("Impossible de promouvoir le ticket en Prédiction Active.", "error");
    } finally {
      setIsPromotingTicket(false);
    }
  };

  const handleRunCrossMode = async () => {
    if (scopedHistory.length < 40) return;
    setIsComparingModes(true);
    audioEngine.play("click");
    try {
      const res = await computeCrossModeForestComparison(
        scopedHistory,
        selectedFeatures,
        drawName
      );
      setCrossModeData(res.modes);
      setCrossModeElapsedMs(res.elapsedMs);
    } catch {
      showToast("Comparaison multi-modes échouée.", "error");
    } finally {
      setIsComparingModes(false);
    }
  };

  const handleRunWalkForward = async () => {
    if (maxWfSteps < 1) {
      showToast("Au moins 41 tirages sont nécessaires pour un audit Walk-Forward OOS.", "info");
      return;
    }
    setIsRunningWalkForward(true);
    audioEngine.play("click");
    try {
      const res = await evaluateDecisionForestWalkForward(scopedHistory, {
        mode: filterMode,
        activeFeatures: selectedFeatures,
        drawName,
        maxSteps: Math.min(wfSteps, maxWfSteps),
      });
      setWalkForwardResult(res);
      audioEngine.play("success");
    } catch {
      showToast("L'audit Walk-Forward OOS a échoué.", "error");
    } finally {
      setIsRunningWalkForward(false);
    }
  };

  const filteredCandidates = useMemo(() => {
    const query = candidateSearch.trim();
    return candidates.filter((c) => {
      if (hideConsensusTraps && c.features?.isConsensusTrap) return false;
      if (query && !String(c.candidate).includes(query)) return false;
      return true;
    });
  }, [candidates, candidateSearch, hideConsensusTraps]);

  const activeFeatureIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    activeFeatureLabels.forEach((lbl, idx) => map.set(lbl, idx));
    return map;
  }, [activeFeatureLabels]);

  const modeMeta = FOREST_MODES[filterMode];

  if (
    nexusLoading ||
    (localLoading && candidates.length === 0 && purifiedHistory.length >= 40)
  ) {
    return (
      <div className="flex flex-col items-center justify-center p-16 gap-5 bg-slate-950/90 rounded-2xl border border-slate-800">
        <RotateCw className="text-emerald-400 w-10 h-10 animate-spin" />
        <div className="text-center space-y-1">
          <p className="font-mono font-bold text-emerald-400 uppercase tracking-widest text-xs">
            Entraînement Fuzzy Random Forest OOB...
          </p>
          <p className="text-xs text-slate-400">
            Construction déterministe des arbres, calcul D_M(x) et élagage Out-of-Bag
          </p>
        </div>
      </div>
    );
  }

  if (purifiedHistory.length < 40) {
    return (
      <div className="flex flex-col items-center justify-center p-12 text-center bg-slate-950/90 rounded-2xl border border-slate-800 gap-4">
        <BrainCircuit className="text-amber-400 w-12 h-12" />
        <h3 className="text-lg font-bold text-white">
          Historique insuffisant pour Arbres de Décision & Forêts
        </h3>
        <p className="text-slate-400 text-sm max-w-md">
          Le module Fuzzy Random Forest nécessite au minimum{" "}
          <span className="text-amber-400 font-mono font-bold">40 tirages</span>{" "}
          purifiés pour calibrer les bifurcations continues et l'élagage OOB.
        </p>
        <div className="px-4 py-2 bg-slate-900 rounded-lg border border-slate-800 font-mono text-xs text-slate-300 tabular-nums">
          {drawName} : {purifiedHistory.length} / 40 tirages disponibles
        </div>
      </div>
    );
  }

  const workingTicket = customTicket ?? defaultTop5;
  const ticketReady = workingTicket.length === 5;

  return (
    <div className="space-y-6 pb-16">
      {/* Top Telemetry Ribbon */}
      <div className="bg-slate-950/90 rounded-2xl border border-slate-800 p-5 space-y-4">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-mono uppercase tracking-wider px-2 py-0.5 rounded border border-slate-700 bg-slate-900 text-slate-200">
                {drawName}
              </span>
              {networkMeta && (
                <span className="text-[11px] font-mono px-2 py-0.5 rounded border border-indigo-500/30 bg-indigo-500/10 text-indigo-300">
                  {networkMeta.shortName} ({networkMeta.drawNames.length} tirages) · Isolation stricte
                </span>
              )}
              {!hasMachineData && (
                <span className="text-[11px] font-mono px-2 py-0.5 rounded border border-amber-500/30 bg-amber-500/10 text-amber-300 inline-flex items-center gap-1">
                  <Lock size={11} /> Sans Machine : Machine Leak verrouillé
                </span>
              )}
            </div>
            <h2 className="text-2xl md:text-3xl font-bold text-white tracking-tight flex items-center gap-2.5">
              <BrainCircuit className={modeMeta.accentText} size={26} />
              <span>Forêt Décisionnelle Floue</span>
              <span className={`text-lg font-mono ${modeMeta.accentText}`}>
                · {modeMeta.shortLabel}
              </span>
            </h2>
            <p className="text-xs text-slate-400">
              {modeMeta.description}{" "}
              <span className="font-mono text-slate-500">[{modeMeta.formulaNote}]</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5">
              <Layers size={13} className="text-slate-400" />
              <span className="text-[11px] text-slate-400">Profondeur</span>
              <select
                value={depthPreset}
                onChange={(e) => setDepthPreset(e.target.value as DepthPreset)}
                aria-label="Profondeur d'historique de la forêt"
                className="bg-transparent text-xs font-mono font-bold text-white focus:outline-none"
              >
                <option value="auto" className="bg-slate-950">
                  Auto ({Math.min(purifiedHistory.length, Math.max(40, engineConfig.temporalDepth))})
                </option>
                {purifiedHistory.length >= 60 && (
                  <option value="60" className="bg-slate-950">60 tirages</option>
                )}
                {purifiedHistory.length >= 100 && (
                  <option value="100" className="bg-slate-950">100 tirages</option>
                )}
                {purifiedHistory.length >= 160 && (
                  <option value="160" className="bg-slate-950">160 tirages</option>
                )}
                <option value="max" className="bg-slate-950">
                  Max ({purifiedHistory.length})
                </option>
              </select>
            </div>

            <button
              onClick={() => {
                audioEngine.play("click");
                loadForest();
              }}
              disabled={localLoading}
              className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-100 text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <RotateCw size={13} className={localLoading ? "animate-spin" : ""} />
              Recalculer
            </button>
          </div>
        </div>

        {/* Real Diagnostics Strip */}
        {diagnostics && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 pt-3 border-t border-slate-800/80 font-mono tabular-nums">
            <div className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase">Forêt × Prof.</div>
              <div className="text-sm font-bold text-white mt-0.5">
                {diagnostics.treesBuiltCount ?? 0} arbres · d≤{diagnostics.maxTreeDepth ?? 0}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase">Élagage OOB Réel</div>
              <div className="text-sm font-bold text-emerald-400 mt-0.5">
                {diagnostics.prunedNodesCount ?? 0} / {diagnostics.totalNodesCount ?? 0} nœuds
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase">Dataset (Pos/Neg)</div>
              <div className="text-sm font-bold text-white mt-0.5">
                {diagnostics.datasetSize} ({diagnostics.positiveCount}+ / {diagnostics.negativeCount}-)
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase">Gini / ΔH Shannon</div>
              <div className="text-sm font-bold text-sky-300 mt-0.5">
                {diagnostics.giniImpurity?.toFixed(3) ?? "n/d"} / {diagnostics.entropyReduction?.toFixed(3) ?? "n/d"}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase">Signaux / Pièges</div>
              <div className="text-sm font-bold text-amber-300 mt-0.5">
                {diagnostics.activeFeaturesCount} actifs · {diagnostics.consensusTrapCount ?? 0} pièges
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-[10px] text-slate-400 uppercase">Médiane Gap / Lat.</div>
              <div className="text-sm font-bold text-slate-200 mt-0.5">
                {diagnostics.medianGap}t (IQR {diagnostics.iqrGap.toFixed(1)}) · {diagnostics.elapsedMs}ms
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Main Split Console */}
      <div className="grid lg:grid-cols-12 gap-6 items-start">
        {/* Left Rail: Modes + Feature Matrix + 20 Candidates */}
        <div className="lg:col-span-4 space-y-5">
          {/* 4-Mode Selector */}
          <div className="bg-slate-950/90 rounded-2xl border border-slate-800 p-4 space-y-3">
            <div className="text-[11px] font-mono uppercase tracking-widest text-slate-400">
              Stratégie d'Affinité Continue
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(Object.keys(FOREST_MODES) as DecisionForestMode[]).map((mKey) => {
                const meta = FOREST_MODES[mKey];
                const isActive = filterMode === mKey;
                const Icon =
                  mKey === "consensus"
                    ? ShieldCheck
                    : mKey === "average"
                      ? Scale
                      : mKey === "quantum_pruning"
                        ? BrainCircuit
                        : EyeOff;
                return (
                  <button
                    key={mKey}
                    onClick={() => {
                      audioEngine.play("click");
                      setFilterMode(mKey);
                    }}
                    className={`p-2.5 rounded-xl border text-left transition-colors ${
                      isActive
                        ? `${meta.accentBg} ${meta.accentBorder} text-white`
                        : "bg-slate-900/70 border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700"
                    }`}
                  >
                    <div className={`flex items-center gap-1.5 text-xs font-bold ${isActive ? meta.accentText : ""}`}>
                      <Icon size={13} />
                      <span>{meta.shortLabel}</span>
                    </div>
                    <div className="text-[10px] text-slate-500 mt-0.5 truncate">
                      {meta.formulaNote}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Interactive 10-Feature Matrix */}
          <div className="bg-slate-950/90 rounded-2xl border border-slate-800 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] font-mono uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
                <SlidersHorizontal size={12} className="text-indigo-400" />
                Matrice des 10 Signaux ({activeFeatureLabels.length}/10)
              </div>
              <div className="flex items-center gap-1">
                <button
                  onClick={() => handlePresetFeatures("all")}
                  className="px-1.5 py-0.5 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-[10px] text-slate-300"
                >
                  Toutes
                </button>
                <button
                  onClick={() => handlePresetFeatures("top_r2")}
                  className="px-1.5 py-0.5 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-[10px] text-slate-300"
                >
                  Top 5 R²
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              {FEATURES_LABELS.map((featName) => {
                const locked = featName === "Machine Leak" && !hasMachineData;
                const checked = !locked && selectedFeatures.includes(featName);
                const r2Val = globalImportance[featName] ?? 0;
                const r2Pct = Math.round(r2Val * 100);
                const descriptor = FEATURE_DESCRIPTORS[featName];

                return (
                  <button
                    key={featName}
                    type="button"
                    onClick={() => handleToggleFeature(featName)}
                    disabled={locked}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border text-left transition-colors ${
                      locked
                        ? "bg-slate-900/30 border-slate-800/60 text-slate-500 cursor-not-allowed"
                        : checked
                          ? "bg-slate-900/90 border-slate-700 text-slate-100 hover:border-slate-600"
                          : "bg-slate-950 border-slate-800/70 text-slate-500 hover:text-slate-300"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {locked ? (
                        <Lock size={13} className="text-amber-400 shrink-0" />
                      ) : checked ? (
                        <CheckSquare size={13} className="text-emerald-400 shrink-0" />
                      ) : (
                        <Square size={13} className="text-slate-600 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate">{featName}</div>
                        <div className="text-[10px] text-slate-500 truncate">
                          {locked ? "Verrouillé (sans Machine)" : descriptor?.shortLabel}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <div className="w-12 h-1.5 bg-slate-800 rounded overflow-hidden">
                        <div
                          className={`h-full ${checked ? "bg-indigo-400" : "bg-slate-700"}`}
                          style={{ width: `${checked ? r2Pct : 0}%` }}
                        />
                      </div>
                      <span className="text-[10px] font-mono tabular-nums w-8 text-right text-slate-400">
                        {checked ? `${r2Pct}%` : "OFF"}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 20 Ranked Candidates Explorer */}
          <div className="bg-slate-950/90 rounded-2xl border border-slate-800 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[11px] font-mono uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
                <Vote size={12} className={modeMeta.accentText} />
                Élite Classée ({filteredCandidates.length}/{candidates.length})
              </div>
              <button
                onClick={() => setHideConsensusTraps((v) => !v)}
                className={`px-2 py-0.5 rounded border text-[10px] font-mono ${
                  hideConsensusTraps
                    ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                    : "border-slate-700 bg-slate-900 text-slate-400"
                }`}
              >
                {hideConsensusTraps ? "Pièges masqués" : "Exclure pièges"}
              </button>
            </div>

            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-2.5 text-slate-500" />
              <input
                type="text"
                value={candidateSearch}
                onChange={(e) => setCandidateSearch(e.target.value)}
                placeholder="Filtrer un numéro (1-90)..."
                className="w-full bg-slate-900 border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-slate-600"
              />
            </div>

            <div className="space-y-1.5 max-h-[520px] overflow-y-auto custom-scrollbar pr-1">
              {filteredCandidates.map((c, idx) => {
                const isSelected = selectedCandidate?.candidate === c.candidate;
                const inTicket = workingTicket.includes(c.candidate);
                const mDist = c.mahalanobisDistance ?? (c.votes?.temporal ?? 0) / 10;

                return (
                  <div
                    key={c.candidate}
                    className={`flex items-center justify-between gap-2 p-2.5 rounded-xl border transition-colors ${
                      isSelected
                        ? `${modeMeta.accentBg} ${modeMeta.accentBorder}`
                        : "bg-slate-900/60 border-slate-800/80 hover:border-slate-700"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        audioEngine.play("click");
                        setSelectedCandidate(c);
                      }}
                      className="flex items-center gap-2.5 min-w-0 flex-1 text-left"
                    >
                      <span className="text-[10px] font-mono text-slate-400 w-5 shrink-0 tabular-nums">
                        #{c.rank ?? idx + 1}
                      </span>
                      <NumberBall number={c.candidate} size="sm" selected={isSelected} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-bold text-xs text-white tabular-nums">
                            N°{c.candidate}
                          </span>
                          {c.features?.isConsensusTrap && (
                            <span className="text-[9px] font-mono px-1 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-amber-300">
                              PIÈGE
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] font-mono text-slate-400 tabular-nums">
                          Aff. {c.modeAffinity ?? c.score}% · Brute {c.rawScore ?? c.score}% · D_M {mDist.toFixed(2)}
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleToggleTicketNumber(c.candidate)}
                      title={inTicket ? "Retirer du ticket Top-5" : "Ajouter au ticket Top-5"}
                      className={`px-2 py-1 rounded border text-[10px] font-mono font-bold shrink-0 ${
                        inTicket
                          ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-300"
                          : "bg-slate-950 border-slate-700 text-slate-400 hover:text-white"
                      }`}
                    >
                      {inTicket ? "✓ T5" : "+ T5"}
                    </button>
                  </div>
                );
              })}

              {filteredCandidates.length === 0 && (
                <div className="text-center py-8 text-xs text-slate-500">
                  Aucun candidat ne correspond au filtre actif.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Main Analytical Stage */}
        <div className="lg:col-span-8 space-y-6">
          {/* Top-5 Projected Ticket & Session Promotion */}
          <div className="bg-slate-950/90 rounded-2xl border border-slate-800 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-mono uppercase tracking-widest text-slate-400 flex items-center gap-1.5">
                  <Sparkles size={13} className="text-emerald-400" />
                  Ticket Forêt Projeté ({customTicket ? "Personnalisé" : `Top-5 ${modeMeta.shortLabel}`})
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Sélectionnez les 5 numéros ou ajustez depuis la liste des 20 élites puis activez la prédiction de session.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {customTicket && (
                  <button
                    onClick={() => {
                      audioEngine.play("click");
                      setCustomTicket(null);
                    }}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-slate-300"
                  >
                    Réinitialiser Top-5
                  </button>
                )}
                <button
                  onClick={handlePromoteTicket}
                  disabled={!ticketReady || isPromotingTicket}
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  {isPromotingTicket ? (
                    <RotateCw size={13} className="animate-spin" />
                  ) : (
                    <Send size={13} />
                  )}
                  Définir en Prédiction Active
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              {workingTicket.map((num) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => {
                    const found = candidates.find((c) => c.candidate === num);
                    if (found) setSelectedCandidate(found);
                  }}
                  className="flex flex-col items-center gap-1 group"
                >
                  <NumberBall
                    number={num}
                    size="md"
                    selected={selectedCandidate?.candidate === num}
                  />
                </button>
              ))}
              {!ticketReady && (
                <span className="text-xs font-mono text-amber-300">
                  {workingTicket.length}/5 sélectionnés — complétez jusqu'à 5 boules.
                </span>
              )}
            </div>
          </div>

          {/* Selected Candidate Deep-Dive */}
          {selectedCandidate ? (
            <>
              <div className="bg-slate-950/90 rounded-2xl border border-slate-800 p-5 space-y-4">
                <div className="flex flex-col md:flex-row items-center md:items-start gap-6">
                  <div className="flex flex-col items-center gap-2 shrink-0">
                    <span className="text-[10px] font-mono uppercase tracking-widest px-2.5 py-0.5 rounded border border-slate-700 bg-slate-900 text-slate-300">
                      Rang #{selectedCandidate.rank ?? 1}
                    </span>
                    <NumberBall number={selectedCandidate.candidate} size="xl" isAttractor />
                  </div>

                  <div className="flex-1 w-full space-y-4">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 font-mono tabular-nums">
                      <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800">
                        <div className="text-[10px] text-slate-400 uppercase">Affinité Mode</div>
                        <div className={`text-2xl font-bold mt-0.5 ${modeMeta.accentText}`}>
                          {selectedCandidate.modeAffinity ?? selectedCandidate.score}%
                        </div>
                      </div>
                      <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800">
                        <div className="text-[10px] text-slate-400 uppercase">Score Forêt Brute</div>
                        <div className="text-2xl font-bold text-white mt-0.5">
                          {selectedCandidate.rawScore ?? selectedCandidate.score}%
                        </div>
                      </div>
                      <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800">
                        <div className="text-[10px] text-slate-400 uppercase">Mahalanobis D_M(x)</div>
                        <div className="text-2xl font-bold text-rose-300 mt-0.5">
                          {(selectedCandidate.mahalanobisDistance ?? (selectedCandidate.votes?.temporal ?? 0) / 10).toFixed(2)}
                        </div>
                      </div>
                      <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800">
                        <div className="text-[10px] text-slate-400 uppercase">Spatial / Struct.</div>
                        <div className="text-lg font-bold text-sky-300 mt-1">
                          {selectedCandidate.votes?.spatial ?? 50}% / {selectedCandidate.votes?.structural ?? 50}%
                        </div>
                      </div>
                    </div>

                    {selectedCandidate.features?.isConsensusTrap && (
                      <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-amber-500/35 bg-amber-500/10 text-amber-200 text-xs">
                        <AlertTriangle size={14} className="text-amber-400 shrink-0" />
                        <span>
                          Alerte Piège Consensus : ce numéro dépasse le seuil Z adaptatif de sur-cotation historique.
                        </span>
                      </div>
                    )}

                    <div className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 text-xs text-slate-200 leading-relaxed">
                      <div className="text-[10px] font-mono uppercase tracking-widest text-slate-400 mb-1 flex items-center gap-1.5">
                        <Users size={12} className={modeMeta.accentText} />
                        Diagnostic Quantitatif Déterministe
                      </div>
                      {buildCandidateQuantitativeSummary(
                        selectedCandidate,
                        activeFeatureLabels,
                        filterMode
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Fuzzy Decision Path */}
              {selectedCandidate.decisionPath && (
                <DecisionPathExplorer
                  node={selectedCandidate.decisionPath}
                  candidateNumber={selectedCandidate.candidate}
                />
              )}

              {/* 10-Signal Inference Vector Grid (strictly index-aligned on activeFeatureLabels) */}
              <div className="bg-slate-950/90 rounded-2xl border border-slate-800 p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-bold uppercase tracking-widest text-slate-200 flex items-center gap-2">
                    <BrainCircuit size={14} className="text-emerald-400" />
                    Vecteur d'Inférence des 10 Signaux — N°{selectedCandidate.candidate}
                  </h4>
                  <span className="text-[10px] font-mono text-slate-400">
                    Indexation stricte sur {activeFeatureLabels.length} signaux actifs
                  </span>
                </div>

                <div className="grid sm:grid-cols-2 gap-3">
                  {FEATURES_LABELS.map((featName) => {
                    const activeIdx = activeFeatureIndexMap.get(featName);
                    const isActive = activeIdx !== undefined;
                    const lockedByDraw = featName === "Machine Leak" && !hasMachineData;
                    const val = isActive
                      ? selectedCandidate.features.values?.[activeIdx] ?? 0
                      : 0;
                    const percent = Math.round(val * 100);
                    const descriptor = FEATURE_DESCRIPTORS[featName];
                    const r2Rel = Math.round((globalImportance[featName] ?? 0) * 100);

                    if (!isActive) {
                      return (
                        <div
                          key={featName}
                          className="p-3.5 rounded-xl bg-slate-900/35 border border-slate-800/70 flex flex-col justify-between gap-2 opacity-70"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-slate-400">
                              {featName}
                            </span>
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-slate-700 bg-slate-950 text-slate-400">
                              {lockedByDraw ? "SANS MACHINE" : "EXCLUS"}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-500">
                            {lockedByDraw
                              ? "Ce tirage ne publie pas de boules Machine : signal exclu automatiquement."
                              : "Signal désactivé manuellement dans la matrice à gauche."}
                          </p>
                        </div>
                      );
                    }

                    const isHigh = val >= 0.65;
                    const isTrapAlert = featName === "Consensus Trap" && val >= 0.5;
                    const badgeCls = isTrapAlert
                      ? "bg-amber-500/15 text-amber-300 border-amber-500/35"
                      : isHigh
                        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35"
                        : "bg-slate-800 text-slate-300 border-slate-700";

                    return (
                      <div
                        key={featName}
                        className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-800 flex flex-col justify-between gap-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-slate-100 truncate">
                              {featName}
                            </div>
                            <div className="text-[10px] font-mono text-slate-500">
                              {descriptor?.axis} · R² relatif {r2Rel}%
                            </div>
                          </div>
                          <span
                            className={`text-xs font-mono font-bold tabular-nums px-2 py-0.5 rounded border shrink-0 ${badgeCls}`}
                          >
                            {percent}%
                          </span>
                        </div>

                        <div className="h-1.5 w-full bg-slate-950 rounded overflow-hidden">
                          <div
                            className={`h-full ${
                              isTrapAlert
                                ? "bg-amber-400"
                                : isHigh
                                  ? "bg-emerald-400"
                                  : "bg-indigo-400"
                            }`}
                            style={{ width: `${percent}%` }}
                          />
                        </div>

                        <p className="text-[11px] text-slate-400 leading-snug">
                          {isHigh ? descriptor?.highReading : descriptor?.lowReading}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          ) : (
            <div className="flex flex-col items-center justify-center bg-slate-950/90 rounded-2xl border border-slate-800 p-10 text-center text-slate-400">
              <Ghost size={32} className="mb-2 text-slate-600" />
              <p className="text-xs font-mono uppercase tracking-widest">
                Sélectionnez un candidat pour inspecter son chemin décisionnel
              </p>
            </div>
          )}

          {/* Multi-Mode Comparison & Walk-Forward OOS Panel */}
          <ForestBacktestPanel
            activeMode={filterMode}
            onSelectMode={(m) => {
              audioEngine.play("click");
              setFilterMode(m);
            }}
            onApplyTicket={(nums, label) => {
              if (nums.length === 5) {
                setCustomTicket([...nums].sort((a, b) => a - b));
                audioEngine.play("success");
                showToast(`Top-5 (${label}) chargé dans le constructeur de ticket.`, "info");
              }
            }}
            crossModeData={crossModeData}
            crossModeElapsedMs={crossModeElapsedMs}
            isComparingModes={isComparingModes}
            onRunCrossModeComparison={handleRunCrossMode}
            walkForwardResult={walkForwardResult}
            isRunningWalkForward={isRunningWalkForward}
            wfSteps={wfSteps}
            maxWfSteps={maxWfSteps}
            onChangeWfSteps={setWfSteps}
            onRunWalkForward={handleRunWalkForward}
          />
        </div>
      </div>
    </div>
  );
};

import React, { useState, useEffect, useMemo, useCallback } from "react";
import {
  Dna,
  Sliders,
  History,
  RefreshCw,
  Save,
  RotateCcw,
  Search,
  Activity,
  Lock,
  Unlock,
  Layers,
  Scale,
  Scan,
  Flame,
  Microscope,
  AlertTriangle,
} from "lucide-react";
import { useNexusStore } from "../../store/useNexusStore";
import { useToast } from "../ui/Toast";
import { audioEngine } from "../../utils/audioEngine";
import { NumberBall } from "../NumberBall";
import {
  ACTIVE_ALGO_COUNT,
  AlgoKey,
  RETIRED_ALGO_WEIGHT_KEYS,
} from "../../shared/prediction.types";
import { LABELS_MAP } from "../../hooks/useAlgorithmSync";
import {
  drawHasMachineNumbers,
  getDrawNetworkId,
  INTER_DRAW_NETWORKS,
} from "../../constants";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import type { AlgoWeights } from "../../types";
import {
  getAlgoWeights,
  normalizeWeights,
  getDefaultWeights,
  applyForensicCalibration,
} from "../../services/prediction/weightsManager";
import {
  getModelDnaHistory,
  recordModelDnaVersion,
  getModelEvolutionLineage,
  extractSpecializations,
  computeModelDnaFingerprint,
  ModelDnaRecord,
  ModelEvolutionLineage,
} from "../../services/prediction/modelDnaKnowledgeBase";
import { applyOptimizedWeights } from "../../services/prediction/optimizationController";
import {
  runSystematicDnaAudit,
  DnaAuditReport,
} from "../../services/prediction/dnaAuditService";
import { computeSubAlgorithmDivergenceCorrelations } from "../../services/prediction/algorithmDivergenceCorrelationService";
import {
  resolveLiveEpigenomeGuidance,
  type LiveEpigenomeGuidance,
} from "../../services/prediction/epigenomeLiveAdapter";
import type { DnaGeneProofStatus } from "../../services/prediction/dnaGeneSequenceService";
import { buildAllChannelGovernanceRows } from "../tabs/strategicSynthesisHelpers";
import { calculateFusion } from "../../services/fusionService";
import { runBayesianOptimization } from "../../services/bayesianOptimizer";
import { runSimulatedAnnealingOptimization } from "../../services/simulatedAnnealingOptimizer";
import { getLocalForensicReports } from "../../services/postPredictionAnalysisService";
import { DnaPerformanceDriftPanel } from "./DnaPerformanceDriftPanel";
import { ConfirmModal } from "../ui/ConfirmModal";
import { evaluateFusionWalkForwardOos } from "../../services/backtest/moduleOosValidators";
import { OosBenchmarkContractStrip } from "../tabs/backtest/OosBenchmarkContractStrip";

export type ActiveViewTab =
  | "weights"
  | "dna_lineage"
  | "tripartite_fusion"
  | "dna_drift";

interface ModelFusionPanelProps {
  selectedDrawName: string;
  initialTab?: ActiveViewTab;
}

const CATEGORY_MAP: Record<string, { label: string; keys: AlgoKey[] }> = {
  core: {
    label: "Noyau & Fréquentiel",
    keys: [
      AlgoKey.FREQUENCY,
      AlgoKey.GAPS,
      AlgoKey.GAP_TREND,
      AlgoKey.GAP_CADENCE,
      AlgoKey.GAP_SEQUENCE,
      AlgoKey.GAP_BAND_SEQUENCE,
    ],
  },
  physics: {
    label: "Physique & Espaces",
    keys: [
      AlgoKey.SPECTRAL,
      AlgoKey.FRACTAL,
      AlgoKey.SPATIAL,
      AlgoKey.DERIVED_NEIGHBOR,
      AlgoKey.SHADOW_PROBABILITY,
    ],
  },
  bayesian: {
    label: "Bayésien & Markov",
    keys: [
      AlgoKey.BAYES,
      AlgoKey.MARKOV,
      AlgoKey.AFFINITY,
      AlgoKey.TEMPORAL,
      AlgoKey.ECHO_STATE,
      AlgoKey.NETWORK_CORRELATION,
      AlgoKey.JACCARD,
    ],
  },
  meta: {
    label: "Méta-Modèles & Réseaux",
    keys: [
      AlgoKey.MOMENTUM,
      AlgoKey.SEQUENCE_PATTERN,
      AlgoKey.GAP_PATTERN,
      AlgoKey.MACHINE_TRANSFER,
      AlgoKey.ISOLATION_ANOMALY,
      AlgoKey.INTER_MONTHLY_RESONANCE,
      AlgoKey.INTER_DRAW_RESONANCE,
    ],
  },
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

export const ModelFusionPanel: React.FC<ModelFusionPanelProps> = ({
  selectedDrawName,
  initialTab,
}) => {
  const { showToast } = useToast();

  // Nexus Store
  const activeDrawName = useNexusStore((state) => state.drawName);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const refreshData = useNexusStore((state) => state.refreshData);
  const history = useNexusStore((state) => state.history);
  const spectral = useNexusStore((state) => state.spectral);
  const lastPrediction = useNexusStore((state) => state.lastPrediction);
  const temporalDepth = useNexusStore((state) => state.temporalDepth);
  const setTemporalDepth = useNexusStore((state) => state.setTemporalDepth);

  // Local State
  const [activeTab, setActiveTab] = useState<ActiveViewTab>(
    initialTab || "weights"
  );

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);

  const [weights, setWeights] = useState<AlgoWeights>({} as AlgoWeights);
  const [lockedKeys, setLockedKeys] = useState<Set<AlgoKey>>(new Set());
  const [isSaving, setIsSaving] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isOrthogonalizing, setIsOrthogonalizing] = useState(false);
  const [isDirty, setIsDirty] = useState(false);

  // Auto-Tuning state
  const [isCalibratingBayes, setIsCalibratingBayes] = useState(false);
  const [bayesProgress, setBayesProgress] = useState<{
    progress: number;
    score: number;
  } | null>(null);
  const [isAnnealing, setIsAnnealing] = useState(false);
  const [annealingProgress, setAnnealingProgress] = useState<{
    progress: number;
    bestScore: number;
    currentScore: number;
    temperature: number;
  } | null>(null);

  // Search, Filter & View Mode for Weights Matrix
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [matrixViewMode, setMatrixViewMode] = useState<"cards" | "governance">(
    "cards"
  );

  // DNA Lineage, Audit & Live EpiGenome-SQ
  const [dnaHistory, setDnaHistory] = useState<ModelDnaRecord[]>([]);
  const [lineage, setLineage] = useState<ModelEvolutionLineage | null>(null);
  const [auditReport, setAuditReport] = useState<DnaAuditReport | null>(null);
  const [liveGuidance, setLiveGuidance] =
    useState<LiveEpigenomeGuidance | null>(null);
  const [snapshotTag, setSnapshotTag] = useState("");
  const [isTakingSnapshot, setIsTakingSnapshot] = useState(false);
  const [recordToRollback, setRecordToRollback] =
    useState<ModelDnaRecord | null>(null);

  // Tripartite Fusion Interactive State
  const [fusionBiases, setFusionBiases] = useState({
    logic: 1.0,
    physics: 1.0,
    intuition: 1.0,
  });
  const [fusionMethod, setFusionMethod] = useState<
    "map" | "balanced" | "harmonic_consensus" | "quantum_bayesian"
  >("quantum_bayesian");
  const [fusionOosDepth, setFusionOosDepth] = useState<12 | 18 | 25>(18);
  const [selectedKalmanCell, setSelectedKalmanCell] = useState<{
    row: "logic" | "physics" | "intuition";
    col: "logic" | "physics" | "intuition";
  } | null>(null);

  const canonicalWeights = useMemo(() => getDefaultWeights(), []);

  const cleanHistory = useMemo(
    () => purifyHistoryForDraw(selectedDrawName, history),
    [selectedDrawName, history]
  );

  const hasMachineData = useMemo(
    () => drawHasMachineNumbers(selectedDrawName, cleanHistory),
    [selectedDrawName, cleanHistory]
  );

  const networkId = useMemo(
    () => getDrawNetworkId(selectedDrawName),
    [selectedDrawName]
  );
  const networkLabel = useMemo(() => {
    if (!networkId) return "Isolé";
    const count = INTER_DRAW_NETWORKS[networkId].drawNames.length;
    return `${networkId === "hebdomadaire" ? "Hebdomadaire" : "Quotidien"} (${count})`;
  }, [networkId]);

  const sanitizeWeightsForDraw = useCallback(
    (w: AlgoWeights): AlgoWeights => {
      if (hasMachineData) return w;
      const cleaned = { ...w, [AlgoKey.MACHINE_TRANSFER]: 0 };
      return normalizeWeights(cleaned);
    },
    [hasMachineData]
  );

  // 1. Load weights, lineage, audit and live EpiGenome-SQ guidance
  const loadData = useCallback(async () => {
    setIsLoading(true);
    try {
      const rawLoadedWeights = await getAlgoWeights(selectedDrawName);
      const loadedWeights = sanitizeWeightsForDraw(rawLoadedWeights);
      const [historyList, evoLineage, audit, guidance] = await Promise.all([
        getModelDnaHistory(selectedDrawName, 30),
        getModelEvolutionLineage(selectedDrawName),
        runSystematicDnaAudit(selectedDrawName, cleanHistory, loadedWeights),
        resolveLiveEpigenomeGuidance({
          drawName: selectedDrawName,
          history: cleanHistory,
          baseWeights: loadedWeights,
        }),
      ]);

      setWeights(loadedWeights);
      setDnaHistory(historyList);
      setLineage(evoLineage);
      setAuditReport(audit);
      setLiveGuidance(guidance);
      setIsDirty(false);
    } catch (e) {
      console.error("[ModelFusionPanel] Erreur de chargement:", e);
      showToast("Erreur lors de la lecture des paramètres de fusion", "error");
    } finally {
      setIsLoading(false);
    }
  }, [selectedDrawName, cleanHistory, showToast, sanitizeWeightsForDraw]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Real-time synchronization when store changes on active draw
  useEffect(() => {
    if (
      !isDirty &&
      selectedDrawName === activeDrawName &&
      globalWeights &&
      Object.keys(globalWeights).length > 0
    ) {
      setWeights(sanitizeWeightsForDraw(globalWeights));
    }
  }, [
    globalWeights,
    selectedDrawName,
    activeDrawName,
    isDirty,
    sanitizeWeightsForDraw,
  ]);

  // Refresh live EpiGenome preview smoothly when weights are edited locally
  useEffect(() => {
    if (!weights || Object.keys(weights).length === 0 || cleanHistory.length < 5) {
      return;
    }
    let cancelled = false;
    resolveLiveEpigenomeGuidance({
      drawName: selectedDrawName,
      history: cleanHistory,
      baseWeights: weights,
    })
      .then((g) => {
        if (!cancelled) setLiveGuidance(g);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedDrawName, cleanHistory, weights]);

  const governance = useMemo(
    () =>
      buildAllChannelGovernanceRows({
        drawName: selectedDrawName,
        baseWeights:
          weights && Object.keys(weights).length > 0
            ? weights
            : canonicalWeights,
        guidance: liveGuidance,
        hasMachine: hasMachineData,
      }),
    [selectedDrawName, weights, canonicalWeights, liveGuidance, hasMachineData]
  );

  const governanceByKey = useMemo(
    () => new Map(governance.rows.map((r) => [r.key, r])),
    [governance.rows]
  );

  // Compute live DNA fingerprint
  const currentFingerprint = useMemo(() => {
    if (!weights || Object.keys(weights).length === 0) return "DNA-INIT";
    return computeModelDnaFingerprint(selectedDrawName, weights);
  }, [selectedDrawName, weights]);

  // Compute total active weight sum
  const totalWeightSum = useMemo(() => {
    const vals = Object.values(weights) as number[];
    return vals.reduce((acc, v) => acc + (Number(v) || 0), 0);
  }, [weights]);

  const criticalThreshold = useMemo<number | null>(() => {
    return auditReport?.criticalDriftThreshold ?? null;
  }, [auditReport]);

  const handleWeightChange = (key: AlgoKey, newWeight: number) => {
    audioEngine.play("click");
    if (key === AlgoKey.MACHINE_TRANSFER && !hasMachineData) {
      setWeights((prev) => ({
        ...prev,
        [AlgoKey.MACHINE_TRANSFER]: 0,
      }));
      showToast(
        "Transfert Machine verrouillé à 0 % : ce tirage ne comporte pas de numéro machine.",
        "info"
      );
      return;
    }
    const clamped = Math.max(0, parseFloat(newWeight.toFixed(5)));
    setWeights((prev) => ({
      ...prev,
      [key]: clamped,
    }));
    setIsDirty(true);
  };

  const toggleLock = (key: AlgoKey) => {
    if (key === AlgoKey.MACHINE_TRANSFER && !hasMachineData) return;
    audioEngine.play("click");
    setLockedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleAutoNormalize = () => {
    audioEngine.play("click");
    if (totalWeightSum === 0) return;
    const inputWeights = hasMachineData
      ? weights
      : { ...weights, [AlgoKey.MACHINE_TRANSFER]: 0 };
    const normalized = normalizeWeights(inputWeights);
    setWeights(normalized);
    setIsDirty(true);
    showToast("Norme L1 normalisée à 1.0000", "info");
  };

  const handleResetToCanonical = () => {
    audioEngine.play("click");
    setWeights(sanitizeWeightsForDraw({ ...canonicalWeights }));
    setLockedKeys(new Set());
    setIsDirty(true);
    showToast("Matrice restaurée aux poids canoniques par défaut", "info");
  };

  const handleAntiRedundancyAlignment = async () => {
    audioEngine.play("scan");
    setIsOrthogonalizing(true);
    try {
      const heatmap = await computeSubAlgorithmDivergenceCorrelations(
        selectedDrawName,
        cleanHistory,
        weights
      );

      const positiveSum = new Map<AlgoKey, number>();
      const pairCount = new Map<AlgoKey, number>();
      for (const cross of heatmap.crossCorrelations) {
        const r = Number.isFinite(cross.crossErrorCorrelation)
          ? cross.crossErrorCorrelation
          : 0;
        for (const key of [cross.algoA, cross.algoB]) {
          positiveSum.set(key, (positiveSum.get(key) || 0) + Math.max(0, r));
          pairCount.set(key, (pairCount.get(key) || 0) + 1);
        }
      }

      const adjusted: AlgoWeights = { ...weights };
      if (!hasMachineData) {
        adjusted[AlgoKey.MACHINE_TRANSFER] = 0;
      }
      let totalDamping = 0;
      let maxCoDrift = 0;
      positiveSum.forEach((sum, key) => {
        if (!hasMachineData && key === AlgoKey.MACHINE_TRANSFER) return;
        const pairs = pairCount.get(key) || 0;
        if (pairs === 0) return;
        const rhoPlus = sum / pairs;
        if (rhoPlus > maxCoDrift) maxCoDrift = rhoPlus;
        const current = Number(adjusted[key]) || 0;
        const next = current * (1 - rhoPlus);
        totalDamping += current - next;
        adjusted[key] = next;
      });

      if (totalDamping <= 1e-9) {
        showToast(
          "Aucune co-dérive mesurable entre sous-algorithmes — poids inchangés.",
          "info"
        );
        return;
      }

      const reNormalized = normalizeWeights(adjusted);
      setWeights(reNormalized);
      setIsDirty(true);
      showToast(
        `Orthogonalisation appliquée — co-dérive max : ${(maxCoDrift * 100).toFixed(1)}%`,
        "success"
      );
    } catch (e) {
      console.error(
        "[ModelFusionPanel] Erreur orthogonalisation anti-redondance:",
        e
      );
      showToast("Erreur lors de l'analyse de co-dérive", "error");
    } finally {
      setIsOrthogonalizing(false);
    }
  };

  const blendWeightMatrices = (
    base: AlgoWeights,
    target: AlgoWeights,
    alpha: number
  ): AlgoWeights => {
    const keys = new Set([...Object.keys(base), ...Object.keys(target)]);
    const merged: Record<string, number> = {};
    keys.forEach((k) => {
      const b = Number((base as Record<string, number>)[k]) || 0;
      const t = Number((target as Record<string, number>)[k]) || 0;
      merged[k] = b + alpha * (t - b);
    });
    return normalizeWeights(merged as AlgoWeights);
  };

  const computeTrustAlpha = (
    finalScore: number,
    improvement: number
  ): number => {
    const baselineEnergy =
      improvement > 0 ? finalScore - improvement : finalScore;
    if (
      !Number.isFinite(baselineEnergy) ||
      Math.abs(baselineEnergy) < Number.EPSILON
    ) {
      return 0;
    }
    return Math.max(0, Math.tanh(improvement / Math.abs(baselineEnergy)));
  };

  const handleBayesianOptimization = async () => {
    audioEngine.play("scan");
    if (cleanHistory.length < 25) {
      audioEngine.play("error");
      showToast(
        "Historique insuffisant pour l'optimisation Bayésienne (Min 25).",
        "error"
      );
      return;
    }
    setIsCalibratingBayes(true);
    setBayesProgress({ progress: 0, score: 0 });
    showToast("Calibration Bayésienne TPE en cours...", "info");
    try {
      const result = await runBayesianOptimization(
        selectedDrawName,
        { initialSamples: 10, bayesianIterations: 20 },
        (progress, best) => setBayesProgress({ progress, score: best })
      );
      const alpha = computeTrustAlpha(result.finalScore, result.improvement);
      if (alpha > 0) {
        const appliedTarget = blendWeightMatrices(
          normalizeWeights(weights),
          result.bestWeights,
          alpha
        );
        const optResult = await applyOptimizedWeights({
          drawName: selectedDrawName,
          weights: appliedTarget,
          origin: "HYPERPARAM_TUNER",
          causalAuditTrail: [
            `Optimisation Bayésienne (TPE) — Confiance α=${(alpha * 100).toFixed(1)}%`,
            `Gain d'énergie objective mesuré: ${result.improvement >= 0 ? "+" : ""}${result.improvement.toFixed(2)}`,
          ],
          reason: `Optimisation Bayésienne TPE (ΔÉnergie ${result.improvement >= 0 ? "+" : ""}${result.improvement.toFixed(2)}, α=${(alpha * 100).toFixed(1)}%)`,
          history: cleanHistory,
        });
        setWeights(optResult.appliedWeights);
        if (selectedDrawName === activeDrawName) {
          await refreshData(selectedDrawName, true);
        }
        const historyList = await getModelDnaHistory(selectedDrawName, 30);
        setDnaHistory(historyList);
        setIsDirty(false);
        audioEngine.play("success");
        showToast(
          optResult.wasDamped
            ? `TPE appliqué avec amortissement (Δ=${(optResult.driftDelta * 100).toFixed(1)}%, α=${(alpha * 100).toFixed(1)}%).`
            : `Optimisation Bayésienne appliquée (α=${(alpha * 100).toFixed(1)}%, ΔÉnergie +${result.improvement.toFixed(2)}).`,
          optResult.wasDamped ? "warning" : "success"
        );
      } else {
        audioEngine.play("error");
        showToast(
          "Aucun gain d'énergie mesuré par TPE : matrice inchangée.",
          "info"
        );
      }
    } catch (e: unknown) {
      audioEngine.play("error");
      showToast(
        (e instanceof Error ? e.message : String(e)) ||
          "Erreur lors de l'optimisation.",
        "error"
      );
    } finally {
      setIsCalibratingBayes(false);
      setBayesProgress(null);
    }
  };

  const handleSimulatedAnnealing = async () => {
    if (!selectedDrawName) return;
    if (cleanHistory.length < 5) {
      showToast("Historique de tirages insuffisant (min 5 requis).", "error");
      return;
    }
    setIsAnnealing(true);
    setAnnealingProgress({
      progress: 0,
      bestScore: 0,
      currentScore: 0,
      temperature: 0,
    });
    showToast("Optimisation par Recuit Simulé déterministe lancée...", "info");
    try {
      const result = await runSimulatedAnnealingOptimization(
        selectedDrawName,
        weights,
        { historyDepth: temporalDepth },
        (prog) => setAnnealingProgress(prog)
      );
      const alpha = computeTrustAlpha(result.finalScore, result.improvement);
      if (alpha > 0) {
        const appliedTarget = blendWeightMatrices(
          normalizeWeights(weights),
          result.bestWeights,
          alpha
        );
        const optResult = await applyOptimizedWeights({
          drawName: selectedDrawName,
          weights: appliedTarget,
          origin: "HYPERPARAM_TUNER",
          causalAuditTrail: [
            `Recuit Simulé déterministe — Confiance α=${(alpha * 100).toFixed(1)}%`,
            `Gain d'énergie objective mesuré: ${result.improvement >= 0 ? "+" : ""}${result.improvement.toFixed(2)}`,
          ],
          reason: `Recuit Simulé (ΔÉnergie ${result.improvement >= 0 ? "+" : ""}${result.improvement.toFixed(2)}, α=${(alpha * 100).toFixed(1)}%)`,
          history: cleanHistory,
        });
        setWeights(optResult.appliedWeights);
        if (selectedDrawName === activeDrawName) {
          await refreshData(selectedDrawName, true);
        }
        const historyList = await getModelDnaHistory(selectedDrawName, 30);
        setDnaHistory(historyList);
        setIsDirty(false);
        audioEngine.play("success");
        showToast(
          optResult.wasDamped
            ? `Recuit Simulé appliqué avec amortissement (Δ=${(optResult.driftDelta * 100).toFixed(1)}%, α=${(alpha * 100).toFixed(1)}%).`
            : `Recuit Simulé appliqué (α=${(alpha * 100).toFixed(1)}%, ΔÉnergie +${result.improvement.toFixed(2)}).`,
          optResult.wasDamped ? "warning" : "success"
        );
      } else {
        audioEngine.play("error");
        showToast(
          "Aucun gain d'énergie mesuré par le recuit : matrice inchangée.",
          "info"
        );
      }
    } catch (e: unknown) {
      audioEngine.play("error");
      showToast(
        (e instanceof Error ? e.message : String(e)) ||
          "Erreur lors du recuit.",
        "error"
      );
    } finally {
      setIsAnnealing(false);
      setAnnealingProgress(null);
    }
  };

  const handleApplyForensicPatches = async () => {
    audioEngine.play("scan");
    try {
      const reports = await getLocalForensicReports();
      const insights: Record<string, { action: string; improvement: number }> =
        {};
      (Array.isArray(reports) ? reports : []).slice(0, 5).forEach((r) => {
        if (!r || !Array.isArray(r.counterfactuals)) return;
        r.counterfactuals.forEach((cf) => {
          if (cf && cf.algo && cf.action && cf.rankImprovement !== undefined) {
            if (
              !insights[cf.algo] ||
              cf.rankImprovement > (insights[cf.algo].improvement || 0)
            ) {
              insights[cf.algo] = {
                action: cf.action,
                improvement: cf.rankImprovement,
              };
            }
          }
        });
      });
      const suggestions = Object.entries(insights).map(([algo, data]) => ({
        algo,
        action: data.action,
        improvement: data.improvement,
      }));
      if (suggestions.length === 0) {
        showToast("Aucun patch Forensic disponible pour le moment.", "info");
        return;
      }
      const calibrated = sanitizeWeightsForDraw(
        applyForensicCalibration(
          weights,
          suggestions,
          cleanHistory.length,
          selectedDrawName
        )
      );
      setWeights(calibrated);
      setIsDirty(true);
      audioEngine.play("success");
      showToast(
        `Patch Forensic appliqué (${suggestions.length} facteurs) — enregistrez pour persister.`,
        "success"
      );
    } catch {
      showToast("Erreur lors du chargement des correctifs Forensic", "error");
    }
  };

  const handleSaveWeights = async () => {
    audioEngine.play("success");
    setIsSaving(true);
    try {
      const sanitized = sanitizeWeightsForDraw(weights);
      const optResult = await applyOptimizedWeights({
        drawName: selectedDrawName,
        weights: sanitized,
        origin: "MANUAL_CALIBRATION",
        performance: {
          score: auditReport?.coherenceScore,
        },
        causalAuditTrail: [
          `Calibration manuelle depuis le panneau de Fusion de Modèles Admin.`,
        ],
        reason: `Fusion de Modèles Admin (${selectedDrawName})`,
        allowCriticalDrift: false,
        history: cleanHistory,
      });

      if (selectedDrawName === activeDrawName) {
        await refreshData(selectedDrawName, true);
      }

      setWeights(optResult.appliedWeights);
      setIsDirty(false);
      showToast(
        `Poids de fusion enregistrés pour ${selectedDrawName} (${optResult.fingerprint})`,
        "success"
      );
      const historyList = await getModelDnaHistory(selectedDrawName, 30);
      setDnaHistory(historyList);
    } catch (e) {
      console.error(e);
      showToast("Erreur lors de la sauvegarde des poids", "error");
    } finally {
      setIsSaving(false);
    }
  };

  const handleCreateSnapshot = async () => {
    if (!snapshotTag.trim()) {
      showToast("Veuillez saisir un libellé pour l'instantané ADN", "info");
      return;
    }
    if (!auditReport) {
      showToast(
        "Audit ADN indisponible — impossible d'enregistrer un score mesuré.",
        "info"
      );
      return;
    }
    audioEngine.play("click");
    setIsTakingSnapshot(true);
    try {
      const normalized = sanitizeWeightsForDraw(normalizeWeights(weights));
      await recordModelDnaVersion({
        drawName: selectedDrawName,
        origin: "HYPERPARAM_TUNER",
        version: snapshotTag.trim(),
        weights: normalized,
        performance: {
          score: auditReport.coherenceScore,
        },
        causalAuditTrail: [
          `Instantané ADN [${snapshotTag.trim()}] enregistré manuellement.`,
        ],
      });

      const updatedHistory = await getModelDnaHistory(selectedDrawName, 30);
      setDnaHistory(updatedHistory);
      setSnapshotTag("");
      showToast(`Snapshot ADN "${snapshotTag.trim()}" enregistré`, "success");
    } catch {
      showToast("Erreur lors de l'enregistrement de l'instantané", "error");
    } finally {
      setIsTakingSnapshot(false);
    }
  };

  const handleRollbackVersion = (record: ModelDnaRecord) => {
    audioEngine.play("click");
    setRecordToRollback(record);
  };

  const executeRollback = async (record: ModelDnaRecord) => {
    setRecordToRollback(null);
    audioEngine.play("scan");
    try {
      const sanitizedRecordWeights = sanitizeWeightsForDraw(record.weights);
      const optResult = await applyOptimizedWeights({
        drawName: selectedDrawName,
        weights: sanitizedRecordWeights,
        origin: "MANUAL_CALIBRATION",
        performance: record.performance,
        causalAuditTrail: [
          `Rollback vers la version ADN ${record.version} (${record.timestamp})`,
        ],
        reason: `Restauration ADN ${record.version}`,
        allowCriticalDrift: true,
        history: cleanHistory,
      });

      setWeights(optResult.appliedWeights);
      setIsDirty(false);

      if (selectedDrawName === activeDrawName) {
        await refreshData(selectedDrawName, true);
      }

      showToast(
        `Restauration de la version ADN ${record.version} effectuée`,
        "success"
      );
    } catch {
      showToast("Erreur lors de la restauration", "error");
    }
  };

  const fusionSimulation = useMemo(() => {
    if (
      !cleanHistory ||
      cleanHistory.length === 0 ||
      !weights ||
      Object.keys(weights).length === 0
    ) {
      return null;
    }
    try {
      return calculateFusion(
        cleanHistory,
        [],
        spectral || [],
        lastPrediction,
        weights,
        fusionBiases,
        fusionMethod,
        selectedDrawName
      );
    } catch (e) {
      console.warn("[ModelFusionPanel] Erreur simulation fusion:", e);
      return null;
    }
  }, [
    cleanHistory,
    spectral,
    lastPrediction,
    weights,
    fusionBiases,
    fusionMethod,
    selectedDrawName,
  ]);

  const fusionOosMetrics = useMemo(() => {
    if (
      activeTab !== "tripartite_fusion" ||
      cleanHistory.length < 10 ||
      !weights ||
      Object.keys(weights).length === 0
    ) {
      return null;
    }
    return evaluateFusionWalkForwardOos({
      drawName: selectedDrawName,
      history: cleanHistory,
      weights,
      biases: fusionBiases,
      fusionMethod,
      depth: fusionOosDepth,
    });
  }, [
    activeTab,
    cleanHistory,
    weights,
    selectedDrawName,
    fusionBiases,
    fusionMethod,
    fusionOosDepth,
  ]);

  const activeAlgoKeys = useMemo(
    () =>
      Object.values(AlgoKey).filter(
        (key) => !RETIRED_ALGO_WEIGHT_KEYS.has(key)
      ),
    []
  );

  const filteredAlgos = useMemo(() => {
    return activeAlgoKeys
      .filter((key) => {
        const gov = governanceByKey.get(key);
        if (selectedCategory === "proven") {
          if (
            !gov ||
            (gov.proofStatus !== "VALIDATED_WY" &&
              gov.proofStatus !== "EMERGING_FDR")
          ) {
            return false;
          }
        } else if (selectedCategory !== "all") {
          const cat = CATEGORY_MAP[selectedCategory];
          if (!cat || !cat.keys.includes(key)) return false;
        }
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          const label = (LABELS_MAP[key] || key).toLowerCase();
          const k = key.toLowerCase();
          if (!label.includes(q) && !k.includes(q)) return false;
        }
        return true;
      })
      .map((key) => {
        const activeW = Number(weights[key]) || 0;
        const canonW = Number(canonicalWeights[key]) || 0;
        const delta = Math.abs(activeW - canonW);
        const isLocked = lockedKeys.has(key);
        const isDrifted =
          criticalThreshold != null && delta > criticalThreshold;
        const gov = governanceByKey.get(key);
        return {
          key,
          label: LABELS_MAP[key] || key,
          activeW,
          canonW,
          delta,
          isLocked,
          isDrifted,
          gov,
        };
      })
      .sort((a, b) => b.activeW - a.activeW);
  }, [
    activeAlgoKeys,
    weights,
    canonicalWeights,
    lockedKeys,
    selectedCategory,
    searchQuery,
    criticalThreshold,
    governanceByKey,
  ]);

  const provenCount = useMemo(
    () =>
      governance.rows.filter(
        (r) =>
          r.proofStatus === "VALIDATED_WY" || r.proofStatus === "EMERGING_FDR"
      ).length,
    [governance.rows]
  );

  const specializations = useMemo(() => {
    if (!weights || Object.keys(weights).length === 0) return [];
    return extractSpecializations(weights).slice(0, 8);
  }, [weights]);

  return (
    <div className="space-y-6 w-full text-slate-100">
      {/* 1. CONSOLE HEADER & GOVERNANCE RIBBON */}
      <section className="bg-slate-950/90 border border-slate-800 rounded-2xl p-5 space-y-5">
        <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center gap-5">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-slate-400">
              <span className="text-cyan-400 font-semibold">
                Gouvernance ADN &amp; Fusion Multi-Capteurs
              </span>
              <span aria-hidden="true">·</span>
              <span className="text-slate-200">{selectedDrawName}</span>
              <span aria-hidden="true">·</span>
              <span>Réseau {networkLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {governance.activeChannelsCount}/{ACTIVE_ALGO_COUNT} canaux actifs
              </span>
              <span aria-hidden="true">·</span>
              <span
                className={isDirty ? "text-amber-400 font-semibold" : "text-emerald-400 font-semibold"}
              >
                {isDirty ? "▲ Candidat local non publié" : "● Synchronisé"}
              </span>
            </div>
            <h2 className="text-xl font-bold text-white tracking-tight">
              Modèles, Matrice de Poids &amp; Régulation Live EpiGenome-SQ
            </h2>
            <p className="text-xs text-slate-400 max-w-3xl leading-relaxed">
              Contrôle unifié des poids persistés via le contrôleur transactionnel, inspection de la modulation épigénomique live γ_epi et lignée causale isolée par tirage.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              onClick={handleSaveWeights}
              disabled={isSaving || !isDirty}
              className={`px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isDirty
                  ? "bg-cyan-600 hover:bg-cyan-500 text-white"
                  : "bg-slate-900 border border-slate-800 text-slate-500 cursor-not-allowed"
              }`}
            >
              <Save size={14} />
              {isSaving
                ? "Publication..."
                : isDirty
                  ? "Publier les poids"
                  : "Poids synchronisés"}
            </button>
          </div>
        </div>

        {/* 4 Telemetry Metrics */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-4 border-t border-slate-800/80">
          <div className="p-3.5 bg-slate-900/70 border border-slate-800 rounded-xl space-y-1">
            <div className="text-[11px] text-slate-400">Empreinte ADN Active</div>
            <div className="text-sm font-mono font-bold text-cyan-400 truncate tabular-nums">
              {currentFingerprint}
            </div>
            <div className="text-[11px] font-mono text-slate-500 tabular-nums">
              {lineage?.totalGenerations ?? dnaHistory.length} générations tracées
            </div>
          </div>

          <div className="p-3.5 bg-slate-900/70 border border-slate-800 rounded-xl space-y-1">
            <div className="text-[11px] text-slate-400">Cohérence &amp; Norme L1</div>
            <div className="text-lg font-mono font-bold text-white tabular-nums">
              {auditReport?.coherenceScore != null
                ? `${auditReport.coherenceScore}%`
                : "n/d"}
              <span
                className={`text-xs ml-2 font-normal ${
                  Math.abs(totalWeightSum - 1.0) < 0.001
                    ? "text-emerald-400"
                    : "text-amber-400"
                }`}
              >
                Σ = {totalWeightSum.toFixed(4)}
              </span>
            </div>
            <div className="text-[11px] font-mono text-slate-500 tabular-nums">
              Seuil critique τ ={" "}
              {criticalThreshold != null
                ? `${(criticalThreshold * 100).toFixed(2)}%`
                : "n/d"}
            </div>
          </div>

          <div className="p-3.5 bg-slate-900/70 border border-slate-800 rounded-xl space-y-1">
            <div className="text-[11px] text-slate-400">
              Régulation Live EpiGenome-SQ
            </div>
            <div className="text-lg font-mono font-bold text-white tabular-nums">
              {liveGuidance
                ? `${(liveGuidance.applyFactor * 100).toFixed(1)}%`
                : "0.0%"}
              <span className="text-xs text-cyan-400 font-normal ml-1.5">
                γ_epi
              </span>
            </div>
            <div className="text-[11px] font-mono text-slate-400 tabular-nums">
              {liveGuidance
                ? `${provenCount}/${ACTIVE_ALGO_COUNT} gènes prouvés · Δmax ${governance.maxAbsDeltaPct.toFixed(2)}%`
                : "Historique ≥ 5 requis"}
            </div>
          </div>

          <div className="p-3.5 bg-slate-900/70 border border-slate-800 rounded-xl space-y-1">
            <div className="text-[11px] text-slate-400">Canal Machine &amp; Historique</div>
            <div className="text-lg font-mono font-bold text-white tabular-nums">
              {cleanHistory.length}
              <span className="text-xs text-slate-400 font-normal ml-1.5">
                tirages réels
              </span>
            </div>
            <div className="text-[11px] font-mono text-slate-400">
              {hasMachineData
                ? "● Canal machine actif"
                : "· Tirage sans machine (0 % fixe)"}
            </div>
          </div>
        </div>

        {/* Global Action Toolbar */}
        <div className="pt-4 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleAutoNormalize}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-800 flex items-center gap-1.5 transition-colors cursor-pointer"
              title="Normalise la somme des poids à 1.0"
            >
              <Scale size={13} className="text-cyan-400" />
              Normaliser L1
            </button>
            <button
              onClick={handleAntiRedundancyAlignment}
              disabled={isOrthogonalizing}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-800 flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              title="Amortit les poids selon la corrélation d'erreur mesurée"
            >
              <RefreshCw
                size={13}
                className={`text-indigo-400 ${isOrthogonalizing ? "animate-spin" : ""}`}
              />
              {isOrthogonalizing ? "Analyse..." : "Dé-redondance"}
            </button>
            <button
              onClick={handleApplyForensicPatches}
              disabled={isCalibratingBayes || isAnnealing}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-800 flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              title="Appliquer les suggestions contre-factuelles issues des autopsies Forensic"
            >
              <Microscope size={13} className="text-amber-400" />
              Patch Forensic
            </button>
            <button
              onClick={handleBayesianOptimization}
              disabled={isCalibratingBayes || isAnnealing}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-700 hover:bg-emerald-600 text-white flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              title="Optimisation Bayésienne TPE déterministe"
            >
              {isCalibratingBayes && bayesProgress !== null ? (
                <RefreshCw size={13} className="animate-spin" />
              ) : (
                <Scan size={13} />
              )}
              {isCalibratingBayes && bayesProgress !== null
                ? `TPE ${bayesProgress.progress}%`
                : "Bayes-Tune"}
            </button>
            <button
              onClick={handleSimulatedAnnealing}
              disabled={isCalibratingBayes || isAnnealing}
              className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-600 hover:bg-amber-500 text-white flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
              title="Optimisation par Recuit Simulé déterministe"
            >
              {isAnnealing && annealingProgress !== null ? (
                <RefreshCw size={13} className="animate-spin" />
              ) : (
                <Flame size={13} />
              )}
              {isAnnealing && annealingProgress !== null
                ? `SA ${annealingProgress.progress}%`
                : "SA-Tune"}
            </button>
            <button
              onClick={handleResetToCanonical}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <RotateCcw size={13} className="text-amber-400" />
              Reset canonique
            </button>
            <button
              onClick={loadData}
              disabled={isLoading}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                size={13}
                className={isLoading ? "animate-spin text-cyan-400" : ""}
              />
              Recharger
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
            <div className="flex items-center gap-2 px-3 py-1.5 bg-slate-900 border border-slate-800 rounded-lg">
              <span className="text-[11px] font-mono text-slate-400 whitespace-nowrap">
                Profondeur
              </span>
              <input
                type="range"
                min="10"
                max="500"
                step="10"
                value={temporalDepth || 100}
                onChange={(e) => setTemporalDepth(Number(e.target.value))}
                className="w-20 h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer accent-cyan-500"
              />
              <span className="text-xs font-mono text-cyan-400 tabular-nums whitespace-nowrap">
                {temporalDepth}
              </span>
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              <input
                type="text"
                placeholder="Tag snapshot (ex: Calib_v2)"
                value={snapshotTag}
                onChange={(e) => setSnapshotTag(e.target.value)}
                className="px-3 py-1.5 bg-slate-900 border border-slate-800 rounded-lg text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-500 w-full sm:w-44"
              />
              <button
                onClick={handleCreateSnapshot}
                disabled={
                  isTakingSnapshot || !snapshotTag.trim() || !auditReport
                }
                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 disabled:bg-slate-900 disabled:text-slate-600 border border-slate-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Dna size={13} className="text-cyan-400" />
                Créer snapshot
              </button>
            </div>
          </div>
        </div>

        {bayesProgress && (
          <div className="pt-3 border-t border-slate-800/60">
            <div className="flex justify-between text-xs font-mono text-emerald-400 mb-1.5 tabular-nums">
              <span>Optimisation Bayésienne TPE</span>
              <span>Énergie interne : {bayesProgress.score.toFixed(2)}</span>
            </div>
            <div className="h-1 bg-slate-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-emerald-500 transition-all duration-300"
                style={{ width: `${bayesProgress.progress}%` }}
              />
            </div>
          </div>
        )}

        {annealingProgress && (
          <div className="pt-3 border-t border-slate-800/60">
            <div className="flex justify-between text-xs font-mono text-amber-400 mb-1.5 tabular-nums">
              <span>Recuit Simulé Déterministe</span>
              <span>
                T = {annealingProgress.temperature.toFixed(4)} · Énergie ={" "}
                {annealingProgress.bestScore.toFixed(2)}
              </span>
            </div>
            <div className="h-1 bg-slate-800 rounded-full overflow-hidden">
              <div
                className="h-full bg-amber-500 transition-all duration-300"
                style={{ width: `${annealingProgress.progress}%` }}
              />
            </div>
          </div>
        )}
      </section>

      {/* 2. SUB-TABS NAVIGATION */}
      <div className="flex bg-slate-950/90 p-1 rounded-xl border border-slate-800 w-max max-w-full overflow-x-auto gap-1">
        {[
          {
            id: "weights" as ActiveViewTab,
            label: "Matrice des Moteurs",
            icon: Sliders,
          },
          {
            id: "dna_lineage" as ActiveViewTab,
            label: "Lignée & Historique ADN",
            icon: History,
          },
          {
            id: "tripartite_fusion" as ActiveViewTab,
            label: "Fusion Multi-Capteurs",
            icon: Layers,
          },
          {
            id: "dna_drift" as ActiveViewTab,
            label: "Surveillance & Dérive",
            icon: Activity,
          },
        ].map((t) => {
          const Icon = t.icon;
          const isActive = activeTab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => {
                audioEngine.play("click");
                setActiveTab(t.id);
              }}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer ${
                isActive
                  ? "bg-slate-800 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Icon size={14} className={isActive ? "text-cyan-400" : ""} />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: WEIGHTS MATRIX & LIVE EPIGENOME GOVERNANCE */}
      {activeTab === "weights" && (
        <div className="space-y-4">
          {/* Controls bar */}
          <div className="bg-slate-950/90 border border-slate-800 p-4 rounded-2xl flex flex-col xl:flex-row justify-between items-stretch xl:items-center gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                onClick={() => setSelectedCategory("all")}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedCategory === "all"
                    ? "bg-cyan-600 text-white"
                    : "bg-slate-900 text-slate-400 hover:text-white border border-slate-800"
                }`}
              >
                Tous ({activeAlgoKeys.length})
              </button>
              <button
                onClick={() => setSelectedCategory("proven")}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedCategory === "proven"
                    ? "bg-cyan-600 text-white"
                    : "bg-slate-900 text-slate-400 hover:text-white border border-slate-800"
                }`}
              >
                Prouvés WY/FDR ({provenCount})
              </button>
              {Object.entries(CATEGORY_MAP).map(([catKey, cat]) => (
                <button
                  key={catKey}
                  onClick={() => setSelectedCategory(catKey)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    selectedCategory === catKey
                      ? "bg-cyan-600 text-white"
                      : "bg-slate-900 text-slate-400 hover:text-white border border-slate-800"
                  }`}
                >
                  {cat.label} ({cat.keys.length})
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg">
                <button
                  onClick={() => setMatrixViewMode("cards")}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    matrixViewMode === "cards"
                      ? "bg-slate-800 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Éditeur Poids
                </button>
                <button
                  onClick={() => setMatrixViewMode("governance")}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    matrixViewMode === "governance"
                      ? "bg-slate-800 text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Tableau Base vs EpiGenome
                </button>
              </div>

              <div className="relative flex-1 sm:w-56">
                <Search
                  size={13}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500"
                />
                <input
                  type="text"
                  placeholder="Filtrer algorithme..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full pl-8 pr-3 py-1.5 bg-slate-900 border border-slate-800 rounded-lg text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
                />
              </div>
            </div>
          </div>

          {matrixViewMode === "governance" ? (
            <div className="bg-slate-950/90 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-900/90 border-b border-slate-800 text-slate-400 font-mono text-[11px] uppercase tracking-wider">
                      <th className="py-2.5 px-3">Canal</th>
                      <th className="py-2.5 px-3 text-right">Base Persistée</th>
                      <th className="py-2.5 px-3 text-right">Live EpiGenome-SQ</th>
                      <th className="py-2.5 px-3 text-right">Δ Live</th>
                      <th className="py-2.5 px-3 text-right">Crédibilité EB</th>
                      <th className="py-2.5 px-3 text-right">AUC</th>
                      <th className="py-2.5 px-3">Preuve Empirique</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 font-mono tabular-nums">
                    {filteredAlgos.map((algo) => {
                      const gov = algo.gov;
                      const isDisabled = gov?.isLockedZero === true;
                      const proofMeta =
                        gov?.proofStatus != null
                          ? PROOF_STATUS_META[gov.proofStatus]
                          : null;
                      return (
                        <tr
                          key={algo.key}
                          className={
                            isDisabled
                              ? "opacity-55 bg-slate-950/40"
                              : "hover:bg-slate-900/60"
                          }
                        >
                          <td className="py-2.5 px-3 font-sans">
                            <div className="font-semibold text-white">
                              {algo.label}
                            </div>
                            <div className="text-[11px] font-mono text-slate-500">
                              {algo.key}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right text-slate-300">
                            {(algo.activeW * 100).toFixed(2)}%
                          </td>
                          <td className="py-2.5 px-3 text-right text-white font-semibold">
                            {gov ? `${gov.regulatedWeightPct.toFixed(2)}%` : "n/d"}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-semibold ${
                              (gov?.deltaPct ?? 0) > 0.01
                                ? "text-emerald-400"
                                : (gov?.deltaPct ?? 0) < -0.01
                                  ? "text-amber-400"
                                  : "text-slate-400"
                            }`}
                          >
                            {gov
                              ? `${gov.deltaPct >= 0 ? "+" : ""}${gov.deltaPct.toFixed(2)}%`
                              : "0.00%"}
                          </td>
                          <td className="py-2.5 px-3 text-right text-slate-300">
                            {gov?.ebCredPct != null
                              ? `${gov.ebCredPct.toFixed(1)}%`
                              : "n/d"}
                          </td>
                          <td className="py-2.5 px-3 text-right text-slate-300">
                            {gov?.aucMean != null
                              ? `${(gov.aucMean * 100).toFixed(1)}%`
                              : "n/d"}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {isDisabled ? (
                              <span className="text-slate-500">
                                ✖ Verrouillé 0% (sans machine)
                              </span>
                            ) : proofMeta ? (
                              <span className={proofMeta.toneClass}>
                                {proofMeta.glyph} {proofMeta.label}
                              </span>
                            ) : (
                              <span className="text-slate-500">En attente</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {filteredAlgos.map((algo) => {
                const isMachineDisabled =
                  algo.key === AlgoKey.MACHINE_TRANSFER && !hasMachineData;
                const effectiveW = isMachineDisabled ? 0 : algo.activeW;
                const effectiveCanonW = isMachineDisabled ? 0 : algo.canonW;
                const weightPercent = (effectiveW * 100).toFixed(2);
                const canonPercent = (effectiveCanonW * 100).toFixed(2);
                const deltaPercent = (algo.delta * 100).toFixed(2);
                const gov = algo.gov;
                const proofMeta =
                  gov?.proofStatus != null
                    ? PROOF_STATUS_META[gov.proofStatus]
                    : null;

                return (
                  <div
                    key={algo.key}
                    className={`p-4 rounded-xl border transition-colors ${
                      isMachineDisabled
                        ? "bg-slate-950/40 border-slate-800/60 opacity-60"
                        : algo.isLocked
                          ? "bg-slate-950/90 border-cyan-500/60"
                          : algo.isDrifted
                            ? "bg-slate-950/90 border-amber-500/50"
                            : "bg-slate-950/90 border-slate-800"
                    }`}
                  >
                    <div className="flex justify-between items-start gap-2 mb-3">
                      <div className="min-w-0">
                        <h4 className="text-sm font-semibold text-white flex items-center gap-1.5 truncate">
                          <span className="truncate">{algo.label}</span>
                          {algo.isLocked && !isMachineDisabled && (
                            <Lock size={12} className="text-cyan-400 shrink-0" />
                          )}
                        </h4>
                        <div className="text-[11px] font-mono text-slate-500 truncate">
                          {algo.key}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() => toggleLock(algo.key)}
                          disabled={isMachineDisabled}
                          className={`p-1.5 rounded-lg text-xs transition-colors ${
                            isMachineDisabled
                              ? "bg-slate-900 text-slate-600 cursor-not-allowed"
                              : algo.isLocked
                                ? "bg-cyan-950 text-cyan-400 border border-cyan-700 cursor-pointer"
                                : "bg-slate-900 text-slate-400 hover:text-white border border-slate-800 cursor-pointer"
                          }`}
                          title={
                            isMachineDisabled
                              ? "Désactivé (sans machine)"
                              : algo.isLocked
                                ? "Déverrouiller"
                                : "Verrouiller"
                          }
                        >
                          {algo.isLocked ? (
                            <Lock size={13} />
                          ) : (
                            <Unlock size={13} />
                          )}
                        </button>

                        <span
                          className={`text-[11px] font-mono font-semibold tabular-nums ${
                            isMachineDisabled
                              ? "text-slate-500"
                              : algo.isDrifted
                                ? "text-amber-400"
                                : "text-emerald-400"
                          }`}
                        >
                          {isMachineDisabled
                            ? "· 0% fixe"
                            : algo.isDrifted
                              ? `▲ Δ${deltaPercent}%`
                              : "● Aligné"}
                        </span>
                      </div>
                    </div>

                    {/* Live EpiGenome-SQ & Proof Micro-Bar */}
                    {!isMachineDisabled && gov && (
                      <div className="mb-3 px-2.5 py-1.5 bg-slate-900/70 border border-slate-800/80 rounded-lg flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums">
                        <span className="text-slate-300">
                          Epi:{" "}
                          <strong className="text-white">
                            {gov.regulatedWeightPct.toFixed(2)}%
                          </strong>{" "}
                          <span
                            className={
                              gov.deltaPct > 0.01
                                ? "text-emerald-400"
                                : gov.deltaPct < -0.01
                                  ? "text-amber-400"
                                  : "text-slate-500"
                            }
                          >
                            ({gov.deltaPct >= 0 ? "+" : ""}
                            {gov.deltaPct.toFixed(2)}%)
                          </span>
                        </span>
                        {proofMeta && (
                          <span className={proofMeta.toneClass}>
                            {proofMeta.glyph} {proofMeta.label} · AUC{" "}
                            {gov.aucMean != null
                              ? `${(gov.aucMean * 100).toFixed(0)}%`
                              : "n/d"}
                          </span>
                        )}
                      </div>
                    )}

                    {/* Slider Control */}
                    <div className="space-y-2">
                      <div className="flex justify-between text-xs font-mono tabular-nums">
                        <span className="text-slate-400">
                          Base :{" "}
                          <span className="text-white font-semibold">
                            {weightPercent}%
                          </span>
                        </span>
                        <span className="text-slate-500">
                          Canon : {canonPercent}%
                        </span>
                      </div>

                      <input
                        type="range"
                        min="0"
                        max="0.4"
                        step="0.001"
                        value={effectiveW}
                        disabled={isMachineDisabled}
                        onChange={(e) =>
                          handleWeightChange(
                            algo.key,
                            parseFloat(e.target.value)
                          )
                        }
                        className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-cyan-500 disabled:opacity-40 disabled:cursor-not-allowed"
                      />

                      <div className="flex justify-between items-center pt-1.5">
                        <div className="flex gap-1">
                          <button
                            disabled={isMachineDisabled}
                            onClick={() =>
                              handleWeightChange(algo.key, effectiveW - 0.01)
                            }
                            className="px-2 py-0.5 bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white rounded text-[11px] font-mono cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            -0.01
                          </button>
                          <button
                            disabled={isMachineDisabled}
                            onClick={() =>
                              handleWeightChange(algo.key, effectiveW + 0.01)
                            }
                            className="px-2 py-0.5 bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white rounded text-[11px] font-mono cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            +0.01
                          </button>
                        </div>

                        <button
                          disabled={isMachineDisabled}
                          onClick={() =>
                            handleWeightChange(algo.key, effectiveCanonW)
                          }
                          className="text-[11px] text-slate-400 hover:text-cyan-400 font-mono transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          Reset ({canonPercent}%)
                        </button>
                      </div>

                      {isMachineDisabled && (
                        <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-amber-400/90">
                          <AlertTriangle size={11} />
                          <span>
                            Désactivé (aucun numéro machine sur ce tirage).
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: DNA KNOWLEDGE BASE & AUDIT */}
      {activeTab === "dna_lineage" && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3.5">
            <div className="bg-slate-950/90 border border-slate-800 p-4 rounded-xl space-y-1">
              <div className="text-[11px] text-slate-400">
                Générations Traçables
              </div>
              <div className="text-2xl font-mono font-bold text-white tabular-nums">
                {lineage?.totalGenerations || dnaHistory.length}
              </div>
              <div className="text-[11px] text-slate-500">
                Historique isolé de {selectedDrawName}
              </div>
            </div>

            <div className="bg-slate-950/90 border border-slate-800 p-4 rounded-xl space-y-1">
              <div className="text-[11px] text-slate-400">
                Indice de Stabilité
              </div>
              <div className="text-2xl font-mono font-bold text-emerald-400 tabular-nums">
                {lineage?.stabilityIndex != null
                  ? `${lineage.stabilityIndex}%`
                  : "n/d"}
              </div>
              <div className="text-[11px] text-slate-500">
                Variance continue des poids
              </div>
            </div>

            <div className="bg-slate-950/90 border border-slate-800 p-4 rounded-xl space-y-1">
              <div className="text-[11px] text-slate-400">
                Seuil de Dérive Critique
              </div>
              <div className="text-2xl font-mono font-bold text-cyan-400 tabular-nums">
                {criticalThreshold != null
                  ? `${(criticalThreshold * 100).toFixed(2)}%`
                  : "n/d"}
              </div>
              <div className="text-[11px] text-slate-500">
                Dérivé de l&apos;entropie &amp; variance
              </div>
            </div>

            <div className="bg-slate-950/90 border border-slate-800 p-4 rounded-xl space-y-1">
              <div className="text-[11px] text-slate-400">Canal Dominant</div>
              <div className="text-lg font-bold text-white truncate">
                {specializations.length > 0
                  ? LABELS_MAP[specializations[0].algoKey as AlgoKey] ||
                    specializations[0].algoKey
                  : "n/d"}
              </div>
              <div className="text-[11px] font-mono text-slate-400 tabular-nums">
                Impact :{" "}
                {specializations.length > 0
                  ? specializations[0].impactScore
                  : "n/d"}
              </div>
            </div>
          </div>

          {/* Dominant Specializations */}
          <div className="bg-slate-950/90 border border-slate-800 p-5 rounded-2xl space-y-4">
            <h3 className="text-sm font-semibold text-white">
              Spécialisations Génomiques Dominantes
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {specializations.map((spec, i) => (
                <div
                  key={spec.algoKey}
                  className="bg-slate-900/70 p-3.5 rounded-xl border border-slate-800 flex justify-between items-center gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-100 truncate">
                      #{i + 1}{" "}
                      {LABELS_MAP[spec.algoKey as AlgoKey] || spec.algoKey}
                    </div>
                    <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                      Poids : {(spec.weight * 100).toFixed(2)}%
                    </div>
                  </div>
                  <span
                    className={`text-xs font-mono font-semibold tabular-nums shrink-0 ${
                      spec.deltaFromCanonical >= 0
                        ? "text-emerald-400"
                        : "text-amber-400"
                    }`}
                  >
                    {spec.deltaFromCanonical >= 0 ? "+" : ""}
                    {(spec.deltaFromCanonical * 100).toFixed(2)}%
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* DNA History Timeline */}
          <div className="bg-slate-950/90 border border-slate-800 p-5 rounded-2xl space-y-4">
            <h3 className="text-sm font-semibold text-white">
              Historique des Versions ADN &amp; Rollback
            </h3>

            {dnaHistory.length === 0 ? (
              <div className="py-10 text-center text-slate-500 text-xs">
                Aucun historique ADN archivé pour ce tirage. Créez un instantané ci-dessus.
              </div>
            ) : (
              <div className="divide-y divide-slate-800">
                {dnaHistory.map((record) => (
                  <div
                    key={record.id}
                    className="py-3.5 flex flex-col md:flex-row justify-between items-start md:items-center gap-4 hover:bg-slate-900/40 px-2 rounded-lg transition-colors"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                        <span className="font-sans font-semibold text-white">
                          {record.version}
                        </span>
                        <span aria-hidden="true" className="text-slate-600">
                          ·
                        </span>
                        <span className="text-cyan-400">{record.origin}</span>
                        <span aria-hidden="true" className="text-slate-600">
                          ·
                        </span>
                        <span className="text-slate-400">
                          {record.dnaFingerprint}
                        </span>
                      </div>
                      <p className="text-xs text-slate-400">
                        {record.causalAuditTrail?.[0] || "Version enregistrée."}
                      </p>
                      <span className="text-[11px] text-slate-500 font-mono tabular-nums">
                        {new Date(record.timestamp).toLocaleString("fr-FR")}
                      </span>
                    </div>

                    <div className="flex items-center gap-4 shrink-0">
                      <div className="text-right font-mono tabular-nums">
                        <div className="text-[11px] text-slate-500">
                          Score Mesuré
                        </div>
                        <div className="text-xs font-semibold text-emerald-400">
                          {record.performance?.score != null
                            ? `${record.performance.score}%`
                            : "n/d"}
                        </div>
                      </div>

                      <button
                        onClick={() => handleRollbackVersion(record)}
                        className="px-3 py-1.5 bg-slate-900 hover:bg-cyan-600 text-slate-200 hover:text-white rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 cursor-pointer border border-slate-700"
                      >
                        <RotateCcw size={13} />
                        Restaurer
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: TRIPARTITE MULTI-SENSOR FUSION */}
      {activeTab === "tripartite_fusion" && (
        <div className="space-y-5">
          <div className="bg-slate-950/90 border border-slate-800 p-5 rounded-2xl space-y-5">
            <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
              <div>
                <h3 className="text-base font-semibold text-white">
                  Moteur de Fusion Multi-Capteurs Tripartite
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Filtrage de Kalman tensoriel par inverse-variance et consensus multi-modèles.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-900 rounded-lg border border-slate-800">
                {(
                  [
                    { id: "quantum_bayesian", label: "Symbiose Quantique" },
                    { id: "harmonic_consensus", label: "Consensus Harmonique" },
                    { id: "balanced", label: "Anti-Surpondération" },
                    { id: "map", label: "MAP Neutre" },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    onClick={() => {
                      audioEngine.play("click");
                      setFusionMethod(m.id);
                    }}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      fusionMethod === m.id
                        ? "bg-cyan-600 text-white"
                        : "text-slate-400 hover:text-white"
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 3 Sensor Sliders */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-slate-900/70 p-4 rounded-xl border border-slate-800 space-y-2.5">
                <div className="flex justify-between items-center text-xs">
                  <span className="font-semibold text-white">
                    Axe Logique (Analytique)
                  </span>
                  <span className="font-mono font-bold text-emerald-400 tabular-nums">
                    {fusionBiases.logic.toFixed(2)}×
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  EMA adaptatif, écarts dynamiques et régression continue
                </p>
                <input
                  type="range"
                  min="0.2"
                  max="3.0"
                  step="0.1"
                  value={fusionBiases.logic}
                  onChange={(e) =>
                    setFusionBiases((prev) => ({
                      ...prev,
                      logic: parseFloat(e.target.value),
                    }))
                  }
                  className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-emerald-500"
                />
              </div>

              <div className="bg-slate-900/70 p-4 rounded-xl border border-slate-800 space-y-2.5">
                <div className="flex justify-between items-center text-xs">
                  <span className="font-semibold text-white">
                    Axe Physique (Spectral &amp; Fractal)
                  </span>
                  <span className="font-mono font-bold text-cyan-400 tabular-nums">
                    {fusionBiases.physics.toFixed(2)}×
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  Spectre FFT, exposant de Hurst et résonance spatiale
                </p>
                <input
                  type="range"
                  min="0.2"
                  max="3.0"
                  step="0.1"
                  value={fusionBiases.physics}
                  onChange={(e) =>
                    setFusionBiases((prev) => ({
                      ...prev,
                      physics: parseFloat(e.target.value),
                    }))
                  }
                  className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-cyan-500"
                />
              </div>

              <div className="bg-slate-900/70 p-4 rounded-xl border border-slate-800 space-y-2.5">
                <div className="flex justify-between items-center text-xs">
                  <span className="font-semibold text-white">
                    Axe Intuition (Graph &amp; ADN)
                  </span>
                  <span className="font-mono font-bold text-indigo-400 tabular-nums">
                    {fusionBiases.intuition.toFixed(2)}×
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  Graphes markoviens, corrélation et rétroaction ADN
                </p>
                <input
                  type="range"
                  min="0.2"
                  max="3.0"
                  step="0.1"
                  value={fusionBiases.intuition}
                  onChange={(e) =>
                    setFusionBiases((prev) => ({
                      ...prev,
                      intuition: parseFloat(e.target.value),
                    }))
                  }
                  className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500"
                />
              </div>
            </div>
          </div>

          {fusionSimulation && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              <div className="lg:col-span-2 bg-slate-950/90 border border-slate-800 p-5 rounded-2xl space-y-4">
                <div className="flex flex-wrap justify-between items-center gap-3">
                  <div>
                    <h4 className="text-sm font-semibold text-white">
                      Ticket Synthétique Fusionné (Top 5)
                    </h4>
                    <span className="text-xs text-slate-400">
                      Projection déterministe immédiate sur l&apos;historique isolé
                    </span>
                  </div>

                  <div className="flex items-center gap-5 font-mono tabular-nums">
                    <div className="text-right">
                      <div className="text-[11px] text-slate-500">Confiance</div>
                      <div className="text-sm font-bold text-emerald-400">
                        {fusionSimulation.confidence}%
                      </div>
                    </div>
                    <div className="text-right">
                      <div className="text-[11px] text-slate-500">Entropie</div>
                      <div className="text-sm font-bold text-cyan-400">
                        {fusionSimulation.entropy}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="p-5 bg-slate-900/70 rounded-xl border border-slate-800 flex justify-center items-center gap-4 sm:gap-6 flex-wrap">
                  {fusionSimulation.finalTicket.map((num) => (
                    <div
                      key={num}
                      className="flex flex-col items-center gap-1.5"
                    >
                      <NumberBall number={num} size="lg" glow={true} />
                      <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                        N°{num}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-medium text-slate-400">
                    Faisceau de Convergence (Top 15 Candidats)
                  </div>
                  <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                    {fusionSimulation.convergedNumbers.map((cn) => (
                      <div
                        key={cn.number}
                        className="p-2 bg-slate-900/70 rounded-lg border border-slate-800 flex items-center justify-between"
                      >
                        <div className="flex items-center gap-2">
                          <NumberBall number={cn.number} size="xs" />
                          <span className="text-xs font-semibold text-white tabular-nums">
                            {cn.number}
                          </span>
                        </div>
                        <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                          {cn.score.toFixed(1)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="bg-slate-950/90 border border-slate-800 p-5 rounded-2xl space-y-4">
                <h4 className="text-sm font-semibold text-white">
                  Métriques &amp; Tenseur de Kalman
                </h4>

                <div className="space-y-2.5 font-mono tabular-nums text-xs">
                  <div className="bg-slate-900/70 p-3 rounded-lg border border-slate-800 flex justify-between items-center">
                    <span className="font-sans text-slate-400">
                      Cohérence Inter-Capteurs
                    </span>
                    <span className="font-bold text-emerald-400">
                      {fusionSimulation.coherenceIndex}%
                    </span>
                  </div>

                  <div className="bg-slate-900/70 p-3 rounded-lg border border-slate-800 flex justify-between items-center">
                    <span className="font-sans text-slate-400">
                      Information de Fisher
                    </span>
                    <span className="font-bold text-cyan-400">
                      {Number.isFinite(
                        fusionSimulation.crossCovariance.fisherGain
                      )
                        ? fusionSimulation.crossCovariance.fisherGain.toFixed(3)
                        : "n/d"}
                    </span>
                  </div>

                  <div className="bg-slate-900/70 p-3 rounded-lg border border-slate-800 flex justify-between items-center">
                    <span className="font-sans text-slate-400">
                      Orthogonalisation
                    </span>
                    <span
                      className={`font-semibold ${
                        fusionSimulation.orthogonalizationApplied
                          ? "text-emerald-400"
                          : "text-slate-400"
                      }`}
                    >
                      {fusionSimulation.orthogonalizationApplied
                        ? "● Dé-redondé"
                        : "· Neutre"}
                    </span>
                  </div>

                  <div className="pt-2 border-t border-slate-800 space-y-2">
                    <div className="font-sans text-[11px] text-slate-400">
                      Gains de Kalman Répartis
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="p-2 bg-slate-900/70 rounded-lg border border-slate-800">
                        <div className="font-sans text-[10px] text-slate-500">
                          Logique
                        </div>
                        <div className="font-bold text-emerald-400">
                          {Number.isFinite(fusionSimulation.kalmanGains.logic)
                            ? fusionSimulation.kalmanGains.logic.toFixed(3)
                            : "n/d"}
                        </div>
                      </div>
                      <div className="p-2 bg-slate-900/70 rounded-lg border border-slate-800">
                        <div className="font-sans text-[10px] text-slate-500">
                          Physique
                        </div>
                        <div className="font-bold text-cyan-400">
                          {Number.isFinite(
                            fusionSimulation.kalmanGains.physics
                          )
                            ? fusionSimulation.kalmanGains.physics.toFixed(3)
                            : "n/d"}
                        </div>
                      </div>
                      <div className="p-2 bg-slate-900/70 rounded-lg border border-slate-800">
                        <div className="font-sans text-[10px] text-slate-500">
                          Intuition
                        </div>
                        <div className="font-bold text-indigo-400">
                          {Number.isFinite(
                            fusionSimulation.kalmanGains.intuition
                          )
                            ? fusionSimulation.kalmanGains.intuition.toFixed(3)
                            : "n/d"}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Matrice Interactive Cross-Covariance & Redondance 3×3 */}
          {fusionSimulation && (
            <div className="bg-slate-950/90 border border-slate-800 p-5 rounded-2xl space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                <div>
                  <h4 className="text-sm font-semibold text-white">
                    Matrice Interactive Cross-Covariance &amp; Redondance Kalman (3 × 3)
                  </h4>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Diagonale = variance de capteur &amp; gain de Kalman ; hors-diagonale = covariance croisée &amp; pénalité d&apos;orthogonalisation. Cliquez une cellule.
                  </p>
                </div>
                {liveGuidance && (
                  <span className="text-xs font-mono text-cyan-400 tabular-nums">
                    γ_epi {(liveGuidance.applyFactor * 100).toFixed(1)}% · Δmax{" "}
                    {governance.maxAbsDeltaPct.toFixed(2)}%
                  </span>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse font-mono tabular-nums text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-[11px] text-slate-400 uppercase">
                      <th className="py-2 px-3 text-left">Capteur \ Capteur</th>
                      <th className="py-2 px-3 text-center text-emerald-400">
                        Logique
                      </th>
                      <th className="py-2 px-3 text-center text-cyan-400">
                        Physique
                      </th>
                      <th className="py-2 px-3 text-center text-indigo-400">
                        Intuition
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {(
                      [
                        { id: "logic", label: "Logique" },
                        { id: "physics", label: "Physique" },
                        { id: "intuition", label: "Intuition" },
                      ] as const
                    ).map((rowAxis) => (
                      <tr key={rowAxis.id} className="border-b border-slate-900">
                        <td className="py-2 px-3 font-semibold text-slate-200">
                          {rowAxis.label}
                        </td>
                        {(["logic", "physics", "intuition"] as const).map(
                          (colAxis) => {
                            const isDiag = rowAxis.id === colAxis;
                            const isSelected =
                              selectedKalmanCell?.row === rowAxis.id &&
                              selectedKalmanCell?.col === colAxis;

                            let mainVal = 0;
                            let subVal = "";
                            if (isDiag) {
                              mainVal = fusionSimulation.variances[rowAxis.id];
                              subVal = `K=${fusionSimulation.kalmanGains[rowAxis.id].toFixed(3)}`;
                            } else {
                              const pairKey = [rowAxis.id, colAxis]
                                .sort()
                                .join("_");
                              if (pairKey === "logic_physics") {
                                mainVal =
                                  fusionSimulation.crossCovariance.covLP;
                                subVal = `Pen ${(fusionSimulation.redundancyPenalty.logicPhysics * 100).toFixed(1)}%`;
                              } else if (pairKey === "intuition_logic") {
                                mainVal =
                                  fusionSimulation.crossCovariance.covLI;
                                subVal = `Pen ${(fusionSimulation.redundancyPenalty.logicIntuition * 100).toFixed(1)}%`;
                              } else {
                                mainVal =
                                  fusionSimulation.crossCovariance.covPI;
                                subVal = `Pen ${(fusionSimulation.redundancyPenalty.physicsIntuition * 100).toFixed(1)}%`;
                              }
                            }

                            return (
                              <td key={colAxis} className="p-1 text-center">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSelectedKalmanCell(
                                      isSelected
                                        ? null
                                        : { row: rowAxis.id, col: colAxis }
                                    )
                                  }
                                  className={`w-full py-2 px-2 rounded-lg border transition-colors cursor-pointer ${
                                    isSelected
                                      ? "bg-cyan-500/25 border-cyan-400 text-white"
                                      : isDiag
                                        ? "bg-slate-900 border-slate-700 text-cyan-300 hover:border-cyan-400"
                                        : "bg-slate-900/60 border-slate-800 text-slate-200 hover:border-slate-600"
                                  }`}
                                >
                                  <div className="font-bold">
                                    {Number.isFinite(mainVal)
                                      ? mainVal.toFixed(3)
                                      : "n/d"}
                                  </div>
                                  <div className="text-[10px] text-slate-400">
                                    {subVal}
                                  </div>
                                </button>
                              </td>
                            );
                          }
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {selectedKalmanCell && (
                <div className="p-3.5 bg-slate-900/80 border border-cyan-500/30 rounded-xl text-xs font-mono text-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    Cellule inspectée :{" "}
                    <strong className="text-cyan-300 uppercase">
                      {selectedKalmanCell.row} × {selectedKalmanCell.col}
                    </strong>
                  </span>
                  <span>
                    {selectedKalmanCell.row === selectedKalmanCell.col
                      ? `Variance σ² = ${fusionSimulation.variances[selectedKalmanCell.row].toFixed(4)} · Gain Kalman = ${fusionSimulation.kalmanGains[selectedKalmanCell.row].toFixed(4)} · Biais = ${fusionBiases[selectedKalmanCell.row].toFixed(2)}×`
                      : `Information de Fisher globale = ${fusionSimulation.crossCovariance.fisherGain.toFixed(3)} · Cohérence = ${fusionSimulation.coherenceIndex}%`}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Validation Walk-Forward OOS Tripartite */}
          {fusionOosMetrics && fusionOosMetrics.evaluatedDraws > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <span className="text-xs font-mono text-slate-400">
                  ● Validation Walk-Forward causale de la configuration Fusion Tripartite
                </span>
                <div className="inline-flex bg-slate-900 border border-slate-800 rounded-lg p-1 gap-1">
                  {([12, 18, 25] as const).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setFusionOosDepth(d)}
                      className={`px-2.5 py-1 rounded text-[11px] font-mono font-bold uppercase whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                        fusionOosDepth === d
                          ? "bg-cyan-600 text-white"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      {d} pas OOS
                    </button>
                  ))}
                </div>
              </div>
              <OosBenchmarkContractStrip
                metrics={fusionOosMetrics}
                title={`Contrat OOS Fusion Tripartite (${fusionMethod}) — ${selectedDrawName}`}
                subtitle={`Biais actifs : Logique ${fusionBiases.logic.toFixed(1)}× · Physique ${fusionBiases.physics.toFixed(1)}× · Intuition ${fusionBiases.intuition.toFixed(1)}× vs H₀ (5/90).`}
                sourceLabel={`Fusion · ${fusionOosDepth} pas`}
              />
            </div>
          )}
        </div>
      )}

      {/* TAB 4: DNA PERFORMANCE DRIFT */}
      {activeTab === "dna_drift" && (
        <DnaPerformanceDriftPanel
          drawName={selectedDrawName}
          history={cleanHistory}
          activeWeights={weights}
          onWeightsUpdated={(newWeights) => {
            setWeights(newWeights);
            setIsDirty(false);
          }}
        />
      )}

      <ConfirmModal
        isOpen={recordToRollback !== null}
        title="Restauration Version ADN"
        message={
          recordToRollback
            ? `Voulez-vous restaurer la version ADN « ${recordToRollback.version} » (${recordToRollback.timestamp}) ? Les poids actifs de ${selectedDrawName} seront mis à jour via le contrôleur transactionnel.`
            : ""
        }
        confirmLabel="Restaurer cet instantané"
        cancelLabel="Annuler"
        variant="warning"
        onConfirm={() => {
          if (recordToRollback) executeRollback(recordToRollback);
        }}
        onCancel={() => setRecordToRollback(null)}
      />
    </div>
  );
};

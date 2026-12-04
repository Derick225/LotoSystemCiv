import React, { useState, useMemo, useEffect } from "react";
import { useNexusStore } from "../../store/useNexusStore";
import {
  AlgoKey,
  DEFAULT_ALGO_WEIGHTS,
  RETIRED_ALGO_WEIGHT_KEYS,
} from "../../shared/prediction.types";
import { LABELS_MAP } from "../../hooks/useAlgorithmSync";
import {
  evaluateAlgoEmpiricalProof,
  computeChronologicalAlgoReinforcement,
  normalizeWeights,
  computeEmpiricalBayesProofCredibility,
} from "../../services/prediction/weightsManager";
import { exportService } from "../../services/exportService";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import { drawHasMachineNumbers } from "../../constants";
import { useToast } from "../ui/Toast";
import { audioEngine } from "../../utils/audioEngine";
import {
  Sliders,
  RotateCcw,
  Check,
  Download,
  Lock,
  Unlock,
  AlertTriangle,
  X,
  Sparkles,
  FileText,
} from "lucide-react";

interface NeuralWeightsAuditDashboardProps {
  onClose?: () => void;
  onApplySuccess?: () => void;
  isModal?: boolean;
}

export interface AuditLayerMeta {
  key: AlgoKey;
  label: string;
  category: "temp_freq" | "gaps_cadence" | "markov_point" | "chaos_bayes" | "transient_machine";
  categoryLabel: string;
  description: string;
  formula: string;
}

const RAW_ALGO_REGISTRY: AuditLayerMeta[] = [
  // 1. Temporelle & Fréquence
  {
    key: AlgoKey.FREQUENCY,
    label: LABELS_MAP[AlgoKey.FREQUENCY],
    category: "temp_freq",
    categoryLabel: "Couche 1 : Temporelle & Fréquentielle",
    description: "Distribution de fréquence historique régularisée par lissage bayésien de Laplace (a priori 5/90).",
    formula: "P(n) = (Count(n) + 1) / (N + 90)",
  },
  {
    key: AlgoKey.TEMPORAL,
    label: LABELS_MAP[AlgoKey.TEMPORAL],
    category: "temp_freq",
    categoryLabel: "Couche 1 : Temporelle & Fréquentielle",
    description: "Dynamique court/moyen terme par décroissance exponentielle calibrée sur la demi-vie empirique.",
    formula: "M_t = lambda * M_{t-1} + (1 - lambda) * X_t",
  },
  {
    key: AlgoKey.SPECTRAL,
    label: LABELS_MAP[AlgoKey.SPECTRAL],
    category: "temp_freq",
    categoryLabel: "Couche 1 : Temporelle & Fréquentielle",
    description: "Détection des périodicités latentes et résonances cycliques via transformée spectrale discrète.",
    formula: "X(k) = sum(x_n * exp(-i 2pi k n / N))",
  },
  {
    key: AlgoKey.INTER_MONTHLY_RESONANCE,
    label: LABELS_MAP[AlgoKey.INTER_MONTHLY_RESONANCE],
    category: "temp_freq",
    categoryLabel: "Couche 1 : Temporelle & Fréquentielle",
    description: "Transformée en ondelettes continues de Ricker calée sur les harmoniques physiques du boulier 5/90 (T₀ = 18 tirages).",
    formula: "W_i(s) = sum_t x_i(t) * psi_Ricker(t / s), s ∈ {9, 18, 36, 54, 72}",
  },

  // 2. Écarts & Cadences
  {
    key: AlgoKey.GAPS,
    label: LABELS_MAP[AlgoKey.GAPS],
    category: "gaps_cadence",
    categoryLabel: "Couche 2 : Dynamique d'Écarts & Cadences",
    description: "Tension stochastique accumulée par l'absence temporelle et réversion continue vers l'écart attendu.",
    formula: "Ecart_t(n) = t - last_seen(n)",
  },
  {
    key: AlgoKey.GAP_CADENCE,
    label: LABELS_MAP[AlgoKey.GAP_CADENCE],
    category: "gaps_cadence",
    categoryLabel: "Couche 2 : Dynamique d'Écarts & Cadences",
    description: "Régularité de cadence cyclique mesurée par le rapport moyenne/dispersion des écarts observés.",
    formula: "Cadence(n) = mean(Delta Gap_n) / std(Delta Gap_n)",
  },
  {
    key: AlgoKey.GAP_BAND_SEQUENCE,
    label: LABELS_MAP[AlgoKey.GAP_BAND_SEQUENCE],
    category: "gaps_cadence",
    categoryLabel: "Couche 2 : Dynamique d'Écarts & Cadences",
    description: "Transitions markoviennes entre bandes quantiles d'écarts (court, médian, étendu).",
    formula: "P(Bande_t = b | Bande_{t-1} = b')",
  },
  {
    key: AlgoKey.GAP_TREND,
    label: LABELS_MAP[AlgoKey.GAP_TREND],
    category: "gaps_cadence",
    categoryLabel: "Couche 2 : Dynamique d'Écarts & Cadences",
    description: "Lissage exponentiel double (Holt) mesurant la dérive et l'accélération de la série d'écarts.",
    formula: "Grad(Gap) = alpha * d(Gap)/dt + (1 - alpha) * b_{t-1}",
  },

  // 3. Markov, Hawkes & Transitions
  {
    key: AlgoKey.GAP_PATTERN,
    label: LABELS_MAP[AlgoKey.GAP_PATTERN],
    category: "markov_point",
    categoryLabel: "Couche 3 : Transitions & Processus de Hawkes",
    description: "Processus ponctuel discret multivarié : auto-excitation alpha_ii et contagion croisée alpha_ij avec décroissance calibrée sur la médiane d'écart.",
    formula: "lambda_i(t) = 5/90 + sum_{j,s<t} alpha_ij * exp(-beta * (t - s))",
  },
  {
    key: AlgoKey.MARKOV,
    label: LABELS_MAP[AlgoKey.MARKOV],
    category: "markov_point",
    categoryLabel: "Couche 3 : Transitions & Processus de Hawkes",
    description: "Matrices de transition stochastique conditionnelle lissées entre tirages successifs.",
    formula: "P(X_t = j | X_{t-1} = i) = N_{ij} / sum(N_{ik})",
  },
  {
    key: AlgoKey.MOMENTUM,
    label: LABELS_MAP[AlgoKey.MOMENTUM],
    category: "markov_point",
    categoryLabel: "Couche 3 : Transitions & Processus de Hawkes",
    description: "Différentiel continu de vélocité d'apparition entre fenêtres courte et longue.",
    formula: "Mom(n) = Freq_courte(n) - Freq_longue(n)",
  },
  {
    key: AlgoKey.AFFINITY,
    label: LABELS_MAP[AlgoKey.AFFINITY],
    category: "markov_point",
    categoryLabel: "Couche 3 : Transitions & Processus de Hawkes",
    description: "Taux d'apparition conjointe et élévation mutuelle (Lift bivarié normalisé).",
    formula: "Aff(i, j) = P(i ∩ j) / (P(i) * P(j))",
  },
  {
    key: AlgoKey.INTER_DRAW_RESONANCE,
    label: LABELS_MAP[AlgoKey.INTER_DRAW_RESONANCE],
    category: "markov_point",
    categoryLabel: "Couche 3 : Transitions & Processus de Hawkes",
    description: "Transitions de Markov et corrélations continues intra-réseau (strictement cloisonnées entre Hebdomadaire et Quotidien).",
    formula: "Res(A, B) = Cov(D_A, D_B) / (sigma_A * sigma_B)",
  },
  {
    key: AlgoKey.JACCARD,
    label: LABELS_MAP[AlgoKey.JACCARD],
    category: "markov_point",
    categoryLabel: "Couche 3 : Transitions & Processus de Hawkes",
    description: "Coefficient de similitude d'ensembles mesurant la récurrence structurelle des états de tirage.",
    formula: "J(A, B) = |A ∩ B| / |A ∪ B|",
  },

  // 4. Chaos, Entropie, Ising & Topologie
  {
    key: AlgoKey.GAP_SEQUENCE,
    label: LABELS_MAP[AlgoKey.GAP_SEQUENCE],
    category: "chaos_bayes",
    categoryLabel: "Couche 4 : Chaos, Entropie & Physique Statistique",
    description: "Hamiltonien de spin sur graphe de corrélation mutuelle : estime l'aimantation locale sous l'effet du champ moyen du réseau.",
    formula: "m_i = tanh((h_i + sum_j J_ij * m_j) / T)",
  },
  {
    key: AlgoKey.SEQUENCE_PATTERN,
    label: LABELS_MAP[AlgoKey.SEQUENCE_PATTERN],
    category: "chaos_bayes",
    categoryLabel: "Couche 4 : Chaos, Entropie & Physique Statistique",
    description: "Entropie de permutation ordinale de Bandt-Pompe (ordre d=3) sur les écarts et divergence KL par rapport au bruit blanc.",
    formula: "H_p = -sum P(pi) ln P(pi) / ln(6), D_KL(P || U)",
  },
  {
    key: AlgoKey.BAYES,
    label: LABELS_MAP[AlgoKey.BAYES],
    category: "chaos_bayes",
    categoryLabel: "Couche 4 : Chaos, Entropie & Physique Statistique",
    description: "Actualisation continue de la densité a posteriori à partir du prior combinatoire exact 5/90.",
    formula: "P(theta | D) = P(D | theta) * P(theta) / P(D)",
  },
  {
    key: AlgoKey.FRACTAL,
    label: LABELS_MAP[AlgoKey.FRACTAL],
    category: "chaos_bayes",
    categoryLabel: "Couche 4 : Chaos, Entropie & Physique Statistique",
    description: "Auto-similarité multi-échelles et estimation de persistance par l'exposant de Hurst (H).",
    formula: "H = log(R / S) / log(N)",
  },
  {
    key: AlgoKey.ECHO_STATE,
    label: LABELS_MAP[AlgoKey.ECHO_STATE],
    category: "chaos_bayes",
    categoryLabel: "Couche 4 : Chaos, Entropie & Physique Statistique",
    description: "Réservoir récurrent déterministe capturant les dynamiques non-linéaires de trajectoire.",
    formula: "h_t = tanh(W_in * u_t + W_res * h_{t-1})",
  },
  {
    key: AlgoKey.DERIVED_NEIGHBOR,
    label: LABELS_MAP[AlgoKey.DERIVED_NEIGHBOR],
    category: "chaos_bayes",
    categoryLabel: "Couche 4 : Chaos, Entropie & Physique Statistique",
    description: "Symétries modulaires et harmoniques immédiates (voisins n±1, miroirs décimaux, compléments à 91).",
    formula: "Vois(n) = {n-1, n+1, 91-n, Miroir(n)}",
  },
  {
    key: AlgoKey.SPATIAL,
    label: LABELS_MAP[AlgoKey.SPATIAL],
    category: "chaos_bayes",
    categoryLabel: "Couche 4 : Chaos, Entropie & Physique Statistique",
    description: "Répartition géométrique sur la matrice 10x9 et équilibre barycentrique des dizaines et terminaisons.",
    formula: "Dist_Euclidienne(Pos_i, Pos_j)",
  },
  {
    key: AlgoKey.SHADOW_PROBABILITY,
    label: LABELS_MAP[AlgoKey.SHADOW_PROBABILITY],
    category: "chaos_bayes",
    categoryLabel: "Couche 4 : Chaos, Entropie & Physique Statistique",
    description: "Potentiel résiduel d'attraction sur les zones de sous-densité relative du boulier.",
    formula: "Shadow(n) = 1.0 - Densite_voisinage(n)",
  },
  {
    key: AlgoKey.NETWORK_CORRELATION,
    label: LABELS_MAP[AlgoKey.NETWORK_CORRELATION],
    category: "chaos_bayes",
    categoryLabel: "Couche 4 : Chaos, Entropie & Physique Statistique",
    description: "Centralité spectrale et vecteurs propres du Laplacien sur le graphe de co-occurrences.",
    formula: "L = D - A, L * v = lambda * v",
  },

  // 5. Transitoires & Machine Transfer
  {
    key: AlgoKey.MACHINE_TRANSFER,
    label: LABELS_MAP[AlgoKey.MACHINE_TRANSFER],
    category: "transient_machine",
    categoryLabel: "Couche 5 : Transitoires & Machine Transfer",
    description: "Transition cinématique entre numéros machine précédents et gagnants actuels (strictement annulé si aucun plateau machine n'existe).",
    formula: "P(Gagnant_t = n | Machine_{t-1} = n) * 1_{hasMachine}",
  },
  {
    key: AlgoKey.ISOLATION_ANOMALY,
    label: LABELS_MAP[AlgoKey.ISOLATION_ANOMALY],
    category: "transient_machine",
    categoryLabel: "Couche 5 : Transitoires & Machine Transfer",
    description: "Fusion optimale de Gauss-Markov par pondération inverse de la variance entre score d'anomalie et écart.",
    formula: "F(n) = (A(n)/var_A + G(n)/var_G) / (1/var_A + 1/var_G)",
  },
];

export const ALGO_REGISTRY: AuditLayerMeta[] = RAW_ALGO_REGISTRY.filter(
  (meta) => !RETIRED_ALGO_WEIGHT_KEYS.has(meta.key)
);

// Comptages dérivés du registre actif (jamais codés en dur : ils suivent le registre).
const CATEGORY_COUNTS: Record<AuditLayerMeta["category"], number> = ALGO_REGISTRY.reduce(
  (acc, m) => {
    acc[m.category] = (acc[m.category] || 0) + 1;
    return acc;
  },
  {} as Record<AuditLayerMeta["category"], number>
);
const TOTAL_LAYER_COUNT = ALGO_REGISTRY.length;

export const NeuralWeightsAuditDashboard: React.FC<NeuralWeightsAuditDashboardProps> = ({
  onClose,
  onApplySuccess,
  isModal = false,
}) => {
  const { showToast } = useToast();
  const drawName = useNexusStore((state) => state.drawName);
  const history = useNexusStore((state) => state.history);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const updateGlobalWeights = useNexusStore((state) => state.updateGlobalWeights);
  const regime = useNexusStore((state) => state.regime);
  const lastPrediction = useNexusStore((state) => state.lastPrediction);

  // Local editable weights state (unnormalized raw values)
  const [localWeights, setLocalWeights] = useState<Record<string, number>>(() => {
    const initial: Record<string, number> = {};
    const source = globalWeights || DEFAULT_ALGO_WEIGHTS;
    ALGO_REGISTRY.forEach((meta) => {
      const candidate = (source as Record<string, number>)[meta.key];
      initial[meta.key] =
        typeof candidate === "number" && Number.isFinite(candidate)
          ? candidate
          : DEFAULT_ALGO_WEIGHTS[meta.key] ?? 1.0;
    });
    return initial;
  });

  // Check if active history contains machine draws
  // ISOLATION TIRAGE : seul l'historique isolé du tirage actif est consulté. Sans
  // repli sur l'historique complet (qui mélangerait des tirages étrangers), comme
  // dans evaluateAlgoEmpiricalProof.
  const isolatedHistory = useMemo(() => {
    return purifyHistoryForDraw(drawName, history);
  }, [history, drawName]);

  const hasMachineDataInHistory = useMemo(() => {
    return drawHasMachineNumbers(drawName, isolatedHistory);
  }, [drawName, isolatedHistory]);

  // Synchronisation continue dès que les poids globaux du tirage changent dans l'application
  useEffect(() => {
    if (globalWeights && Object.keys(globalWeights).length > 0) {
      const next: Record<string, number> = {};
      ALGO_REGISTRY.forEach((meta) => {
        if (meta.key === AlgoKey.MACHINE_TRANSFER && !hasMachineDataInHistory) {
          next[meta.key] = 0.0;
        } else {
          const candidate = (globalWeights as Record<string, number>)[meta.key];
          next[meta.key] =
            typeof candidate === "number" && Number.isFinite(candidate)
              ? candidate
              : DEFAULT_ALGO_WEIGHTS[meta.key] ?? 1.0;
        }
      });
      setLocalWeights(next);
    }
  }, [globalWeights, hasMachineDataInHistory]);

  // Locked weights state (pinned while normalizing others)
  const [lockedKeys, setLockedKeys] = useState<Record<string, boolean>>({});
  const [activeCategory, setActiveCategory] = useState<string>("all");
  const [isExportingPDF, setIsExportingPDF] = useState(false);

  // Empirical Proofs & Standard Deviations evaluation on active draw history
  const empiricalProofs = useMemo(() => {
    try {
      return evaluateAlgoEmpiricalProof(drawName, isolatedHistory);
    } catch (e) {
      console.error("Error evaluating empirical proofs:", e);
      return {} as any;
    }
  }, [drawName, isolatedHistory]);

  // Normalized percentages of local weights
  const normalizedPercentages = useMemo(() => {
    const rawSum = Object.values(localWeights).reduce((a, b) => a + (Math.max(0, Number(b)) || 0), 0);
    const result: Record<string, number> = {};
    ALGO_REGISTRY.forEach((meta) => {
      const val = Math.max(0, Number(localWeights[meta.key]) || 0);
      // Somme nulle (tous poids à 0) : aucune répartition proportionnelle n'existe —
      // on affiche 0% plutôt qu'une distribution uniforme fabriquée. Le moteur
      // normalisateur appliquera de lui-même son plancher 1/(2N).
      result[meta.key] = rawSum > 0 ? (val / rawSum) * 100 : 0;
    });
    return result;
  }, [localWeights]);

  // Shannon Entropy of the weight distribution
  const weightEntropy = useMemo(() => {
    let ent = 0;
    const totalPcts = Object.values(normalizedPercentages);
    totalPcts.forEach((pct) => {
      const p = pct / 100.0;
      if (p > 1e-6) {
        ent -= p * Math.log2(p);
      }
    });
    const maxEnt = Math.log2(totalPcts.length || 1);
    return {
      raw: ent,
      normalized: maxEnt > 0 ? ent / maxEnt : 1.0,
    };
  }, [normalizedPercentages]);

  // Écart type du taux de succès : σ = (hit-rate − baseline) / Z, inversion exacte du z-score
  // déjà calculé par le moteur d'épreuve empirique (aucun effectif d'essais n'est inventé ici).
  // Indéterminé (n/d) lorsque Z = 0, c'est-à-dire lorsque le taux mesuré égale exactement le hasard.
  const stdDevMap = useMemo(() => {
    const map: Record<string, number | undefined> = {};
    ALGO_REGISTRY.forEach((meta) => {
      const proof = empiricalProofs[meta.key];
      const z = proof?.proofScore;
      if (!proof || typeof z !== "number" || !Number.isFinite(z) || Math.abs(z) < Number.EPSILON) {
        map[meta.key] = undefined;
        return;
      }
      const sigma = (proof.empiricalHitRate - proof.baselineRate) / z;
      map[meta.key] = sigma > 0 ? sigma : undefined;
    });
    return map;
  }, [empiricalProofs]);

  // Handle single weight change with auto-constraint
  const handleWeightChange = (key: AlgoKey, newRawVal: number) => {
    audioEngine.play("click");
    let safeVal = Math.max(0, Math.min(100, newRawVal));

    // Special safety constraint for machine_transfer if no machine data
    if (key === AlgoKey.MACHINE_TRANSFER && !hasMachineDataInHistory) {
      safeVal = 0.0;
      showToast(
        `${LABELS_MAP[AlgoKey.MACHINE_TRANSFER]} forcé à 0% : aucune donnée machine dans l'historique de ce tirage.`,
        "info"
      );
    }

    setLocalWeights((prev) => ({
      ...prev,
      [key]: safeVal,
    }));
  };

  const toggleLock = (key: AlgoKey) => {
    audioEngine.play("click");
    setLockedKeys((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  // Auto-optimize weights using empirical reinforcement from active history
  const handleAutoOptimize = () => {
    audioEngine.play("click");
    try {
      const optimized = computeChronologicalAlgoReinforcement(drawName, isolatedHistory, localWeights as any);
      const newWeights: Record<string, number> = {};
      ALGO_REGISTRY.forEach((meta) => {
        if (meta.key === AlgoKey.MACHINE_TRANSFER && !hasMachineDataInHistory) {
          newWeights[meta.key] = 0.0;
        } else if (lockedKeys[meta.key]) {
          newWeights[meta.key] = localWeights[meta.key];
        } else {
          // Canal absent du génome optimisé : on conserve le poids courant plutôt que d'inventer 1.0.
          newWeights[meta.key] = (optimized as any)[meta.key] ?? localWeights[meta.key] ?? 0;
        }
      });
      setLocalWeights(newWeights);
      showToast("Auto-calibration empirique appliquée avec succès.", "success");
    } catch (e) {
      console.error(e);
      showToast("Erreur lors de l'optimisation empirique.", "error");
    }
  };

  // Reset to default equiponderated weights
  const handleResetDefaults = () => {
    audioEngine.play("click");
    const def: Record<string, number> = {};
    ALGO_REGISTRY.forEach((meta) => {
      if (meta.key === AlgoKey.MACHINE_TRANSFER && !hasMachineDataInHistory) {
        def[meta.key] = 0.0;
      } else {
        def[meta.key] = DEFAULT_ALGO_WEIGHTS[meta.key] ?? 1.0;
      }
    });
    setLocalWeights(def);
    setLockedKeys({});
    showToast("Poids réinitialisés aux valeurs déterministes par défaut.", "info");
  };

  // Save and apply to global store
  const handleApplyToEngine = async () => {
    audioEngine.play("click");
    try {
      const safeLocalWeights: Record<string, number> = { ...localWeights };
      if (!hasMachineDataInHistory) {
        safeLocalWeights[AlgoKey.MACHINE_TRANSFER] = 0.0;
      }
      // Normalise L1 according to AGENTS.md
      const normalized = normalizeWeights(safeLocalWeights as any);

      // Strict constraint: nullify machine_transfer if no data
      if (!hasMachineDataInHistory) {
        (normalized as any)[AlgoKey.MACHINE_TRANSFER] = 0.0;
      }

      await updateGlobalWeights(normalized, drawName);
      showToast(`Poids neuronaux appliqués et persistés pour "${drawName}".`, "success");
      if (onApplySuccess) onApplySuccess();
      if (onClose && isModal) onClose();
    } catch (e) {
      console.error(e);
      showToast("Échec de l'application des poids neuronaux.", "error");
    }
  };

  // Generate and download Stochastic Forensic Report PDF
  const handleExportForensicPDF = async () => {
    audioEngine.play("click");
    // Un rapport forensic est indexé sur un ticket réel : sans prédiction courante, rien n'est inventé.
    if (!lastPrediction || !lastPrediction.suggestedNumbers?.length) {
      showToast("Aucune prédiction courante : lancez une inférence avant d'exporter le rapport forensic.", "error");
      return;
    }
    setIsExportingPDF(true);
    try {
      // Seules les grandeurs réellement mesurées sont transmises ; le moteur PDF imprime « n/d »
      // pour tout champ absent. Aucun ticket, score ou paramètre de remplissage n'est fabriqué ici.
      const measuredRegime = (() => {
        if (!regime) return undefined;
        const info: {
          regime?: string;
          hurst?: number;
          chaosDimension?: number;
          weylDiscrepancy?: number;
          entropy?: number;
          volatility?: number;
        } = {};
        if (typeof regime.regime === "string" && regime.regime.length > 0) info.regime = regime.regime;
        if (typeof regime.hurst === "number") info.hurst = regime.hurst;
        if (typeof regime.chaosDimension === "number") info.chaosDimension = regime.chaosDimension;
        if (typeof regime.weylDiscrepancy === "number") info.weylDiscrepancy = regime.weylDiscrepancy;
        if (typeof regime.entropy === "number") info.entropy = regime.entropy;
        if (typeof regime.volatility === "number") info.volatility = regime.volatility;
        return Object.keys(info).length > 0 ? info : undefined;
      })();

      await exportService.generateForensicStochasticReportPDF({
        drawName,
        suggestedNumbers: lastPrediction.suggestedNumbers,
        candidates: lastPrediction.candidates,
        confidence: lastPrediction.confidence,
        stabilityScore: lastPrediction.stabilityScore,
        realityAlignment: lastPrediction.realityAlignment,
        currentEntropy: typeof regime?.entropy === "number" ? regime.entropy : undefined,
        gameRegimeInfo: measuredRegime,
        appliedWeights: localWeights,
        empiricalProofs: empiricalProofs as any,
        hasMachineData: hasMachineDataInHistory,
      });

      showToast("Rapport Forensic Stochastique exporté en PDF.", "success");
    } catch (e) {
      console.error("PDF export error:", e);
      showToast("Erreur lors de la génération du PDF Forensic.", "error");
    } finally {
      setIsExportingPDF(false);
    }
  };

  // Export DNA JSON
  const handleExportJSON = () => {
    audioEngine.play("click");
    const exportData = {
      drawName,
      timestamp: new Date().toISOString(),
      rawWeights: localWeights,
      normalizedPercentages,
      empiricalProofs,
      entropy: weightEntropy,
      hasMachineDataInHistory,
    };
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Neural_Weights_Audit_${drawName.replace(/\s+/g, "_")}_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("Profil ADN des poids exporté en JSON.", "success");
  };

  // Filtered layers based on active category
  const filteredLayers = useMemo(() => {
    if (activeCategory === "all") return ALGO_REGISTRY;
    return ALGO_REGISTRY.filter((m) => m.category === activeCategory);
  }, [activeCategory]);

  return (
    <div className={`bg-slate-900 text-slate-100 rounded-3xl border border-indigo-500/20 shadow-2xl overflow-hidden backdrop-blur-xl relative ${isModal ? "p-4 sm:p-6 max-w-5xl w-full max-h-[90vh] flex flex-col" : "p-6"}`}>
      {/* Background Ambience */}
      <div className="absolute -top-32 -right-32 w-96 h-96 bg-indigo-600/10 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-32 -left-32 w-96 h-96 bg-purple-600/10 rounded-full blur-3xl pointer-events-none" />

      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 pb-5 border-b border-slate-800 relative z-10 shrink-0">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <div className="p-2 rounded-xl bg-indigo-500/20 text-indigo-400 border border-indigo-500/30">
              <Sliders size={20} />
            </div>
            <h2 className="text-base sm:text-lg font-black tracking-wide uppercase text-white flex items-center gap-2">
              Tableau de Bord d'Audit des Poids Neuronaux
            </h2>
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-indigo-500/10 text-indigo-300 border border-indigo-500/30">
              {drawName || "Tirage Actif"}
            </span>
          </div>
          <p className="text-xs text-slate-400 font-medium">
            Inspection médico-légale et ajustement empirique des pondérations et écarts types (σ) par couche stochastique.
          </p>
        </div>

        <div className="flex items-center gap-2 w-full md:w-auto justify-end">
          <button
            onClick={handleExportForensicPDF}
            disabled={isExportingPDF}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition-all shadow-lg shadow-indigo-600/20 border border-indigo-400/30 disabled:opacity-50"
            title="Exporter le rapport complet de l'analyse stochastique en PDF"
          >
            <FileText size={14} />
            <span>{isExportingPDF ? "Exportation..." : "Rapport Forensic (PDF)"}</span>
          </button>

          <button
            onClick={handleExportJSON}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition-colors border border-slate-700"
            title="Exporter la configuration JSON"
          >
            <Download size={13} />
            <span className="hidden sm:inline">JSON</span>
          </button>

          {isModal && onClose && (
            <button
              onClick={onClose}
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white transition-colors ml-1"
            >
              <X size={18} />
            </button>
          )}
        </div>
      </div>

      {/* Top Metric Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 py-4 border-b border-slate-800/80 relative z-10 shrink-0">
        <div className="bg-slate-950/60 p-3 rounded-2xl border border-slate-800">
          <span className="text-[10px] uppercase font-bold text-slate-500 block mb-1">Total L1 Normalisé</span>
          <div className="flex items-baseline gap-1.5">
            <span className="text-lg font-black text-indigo-400 font-mono">100.0%</span>
            <span className="text-[10px] text-slate-500">({ALGO_REGISTRY.length} couches)</span>
          </div>
        </div>

        <div className="bg-slate-950/60 p-3 rounded-2xl border border-slate-800">
          <span className="text-[10px] uppercase font-bold text-slate-500 block mb-1">Entropie de Shannon</span>
          <div className="flex items-baseline gap-1.5">
            <span className="text-lg font-black text-purple-400 font-mono">{weightEntropy.normalized.toFixed(3)}</span>
            <span className="text-[10px] text-slate-500">/ 1.000</span>
          </div>
        </div>

        <div className="bg-slate-950/60 p-3 rounded-2xl border border-slate-800">
          <span className="text-[10px] uppercase font-bold text-slate-500 block mb-1">Crédibilité EB Moyenne</span>
          {(() => {
            const creds = ALGO_REGISTRY.map((m) => computeEmpiricalBayesProofCredibility(empiricalProofs[m.key]));
            const meanPct = creds.length > 0 ? (creds.reduce((a, b) => a + b, 0) / creds.length) * 100 : 0;
            const activeSig = creds.filter((c) => c > 0).length;
            const wyCount = Object.values(empiricalProofs).filter((p: any) => p?.hasProof).length;
            return (
              <div className="flex items-baseline gap-1.5">
                <span className="text-lg font-black text-emerald-400 font-mono">
                  {meanPct.toFixed(1)}%
                </span>
                <span className="text-[10px] text-slate-500">
                  ({activeSig}/{ALGO_REGISTRY.length} actives · {wyCount} WY)
                </span>
              </div>
            );
          })()}
        </div>


        <div className="bg-slate-950/60 p-3 rounded-2xl border border-slate-800">
          <span className="text-[10px] uppercase font-bold text-slate-500 block mb-1">Module Machine Transfer</span>
          <div className="flex items-center gap-1.5 mt-0.5">
            <div className={`w-2 h-2 rounded-full ${hasMachineDataInHistory ? "bg-emerald-500" : "bg-slate-600"}`} />
            <span className={`text-xs font-bold font-mono ${hasMachineDataInHistory ? "text-emerald-400" : "text-slate-400"}`}>
              {hasMachineDataInHistory ? "Actif & Couplé" : "Désactivé (0%)"}
            </span>
          </div>
        </div>
      </div>

      {/* Category Tabs */}
      <div className="flex flex-wrap gap-2 py-3 border-b border-slate-800/80 relative z-10 shrink-0">
        {[
          { id: "all", label: `Toutes les Couches (${TOTAL_LAYER_COUNT})` },
          { id: "temp_freq", label: `1. Temporelle & Fréquence (${CATEGORY_COUNTS["temp_freq"] || 0})` },
          { id: "gaps_cadence", label: `2. Écarts & Cadences (${CATEGORY_COUNTS["gaps_cadence"] || 0})` },
          { id: "markov_point", label: `3. Markov & Hawkes (${CATEGORY_COUNTS["markov_point"] || 0})` },
          { id: "chaos_bayes", label: `4. Chaos, Entropie & Ising (${CATEGORY_COUNTS["chaos_bayes"] || 0})` },
          { id: "transient_machine", label: `5. Machine & Isolation (${CATEGORY_COUNTS["transient_machine"] || 0})` },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => {
              audioEngine.play("click");
              setActiveCategory(tab.id);
            }}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              activeCategory === tab.id
                ? "bg-indigo-600 text-white shadow-md shadow-indigo-600/20"
                : "bg-slate-950/50 text-slate-400 hover:text-slate-200 border border-slate-800/80"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Layers List Scrollable Area */}
      <div className="overflow-y-auto space-y-3 py-4 pr-1 relative z-10 flex-1 min-h-[300px]">
        {filteredLayers.map((meta) => {
          const rawVal = Number(localWeights[meta.key] ?? 0);
          const pct = normalizedPercentages[meta.key] || 0;
          const isLocked = lockedKeys[meta.key] || false;
          const proof = empiricalProofs[meta.key];
          const sigma = stdDevMap[meta.key];
          const isMachineTransfer = meta.key === AlgoKey.MACHINE_TRANSFER;
          const isMachineDisabled = isMachineTransfer && !hasMachineDataInHistory;

          return (
            <div
              key={meta.key}
              className={`p-4 rounded-2xl border transition-all ${
                isMachineDisabled
                  ? "bg-slate-950/40 border-slate-800/50 opacity-60"
                  : isLocked
                  ? "bg-indigo-950/20 border-indigo-500/40 shadow-sm"
                  : "bg-slate-950/70 border-slate-800 hover:border-slate-700"
              }`}
            >
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 mb-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <button
                    onClick={() => toggleLock(meta.key)}
                    disabled={isMachineDisabled}
                    className={`p-1.5 mt-0.5 rounded-lg border transition-colors shrink-0 ${
                      isLocked
                        ? "bg-indigo-500/20 border-indigo-500/40 text-indigo-400"
                        : "bg-slate-900 border-slate-800 text-slate-500 hover:text-slate-300"
                    }`}
                    title={isLocked ? "Déverrouiller le poids" : "Verrouiller le poids lors de la normalisation"}
                  >
                    {isLocked ? <Lock size={13} /> : <Unlock size={13} />}
                  </button>

                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-white">{meta.label}</span>
                      <span className="text-[10px] font-mono text-slate-500">
                        {meta.categoryLabel}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      {meta.description}
                    </p>
                    <p className="text-[10px] font-mono text-indigo-300/80 mt-1 truncate" title={meta.formula}>
                      {meta.formula}
                    </p>
                  </div>
                </div>

                {/* Empirical Proof Badge */}
                <div className="flex items-center gap-3">
                  {(() => {
                    const ebCredPct = computeEmpiricalBayesProofCredibility(proof) * 100;
                    const qVal = proof?.qValue;
                    const credColor =
                      ebCredPct >= 50
                        ? "text-emerald-400 font-bold"
                        : ebCredPct > 0
                        ? "text-cyan-300 font-semibold"
                        : "text-slate-400";
                    return (
                      <div className="text-right">
                        <div className="text-[10px] font-mono text-slate-400 flex items-center gap-1.5 justify-end">
                          <span>σ = {typeof sigma === "number" ? sigma.toFixed(4) : "n/d"}</span>
                          <span>•</span>
                          <span className={credColor}>
                            EB {ebCredPct.toFixed(1)}%
                          </span>
                          <span>•</span>
                          <span className={ebCredPct >= 50 ? "text-emerald-400 font-bold" : ebCredPct > 0 ? "text-cyan-300" : "text-slate-400"}>
                            Z = {proof ? (proof.proofScore >= 0 ? `+${proof.proofScore.toFixed(2)}` : proof.proofScore.toFixed(2)) : "n/d"}
                          </span>
                        </div>
                        <div className="text-[9px] text-slate-500">
                          {proof
                            ? `q(WY): ${typeof qVal === "number" ? qVal.toFixed(3) : "n/d"} • Hits: ${(proof.empiricalHitRate * 100).toFixed(1)}% (base ${(proof.baselineRate * 100).toFixed(1)}%)`
                            : "q(WY): n/d • Hits: n/d"}
                        </div>
                      </div>
                    );
                  })()}

                  <div className="w-16 text-right">
                    <span className="text-sm font-black font-mono text-indigo-400">
                      {pct.toFixed(2)}%
                    </span>
                  </div>
                </div>
              </div>

              {/* Slider & Quick Input */}
              <div className="flex items-center gap-4 pt-1">
                <input
                  type="range"
                  min="0"
                  max="10"
                  step="0.05"
                  value={rawVal}
                  disabled={isLocked || isMachineDisabled}
                  onChange={(e) => handleWeightChange(meta.key, parseFloat(e.target.value))}
                  className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500 disabled:opacity-30 disabled:cursor-not-allowed"
                />

                <div className="flex items-center gap-1 shrink-0">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    value={rawVal.toFixed(2)}
                    disabled={isLocked || isMachineDisabled}
                    onChange={(e) => handleWeightChange(meta.key, parseFloat(e.target.value) || 0)}
                    className="w-16 px-2 py-1 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono font-bold text-center text-white focus:border-indigo-500 focus:outline-none disabled:opacity-30"
                  />
                  <span className="text-xs text-slate-500">pts</span>
                </div>
              </div>

              {/* Formula & Status Footer */}
              {isMachineDisabled && (
                <div className="mt-2 flex items-center gap-1.5 text-[11px] text-amber-400/90 font-medium">
                  <AlertTriangle size={12} />
                  <span>Module désactivé (poids = 0) car aucune colonne 'machine' n'existe dans l'historique de ce tirage.</span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Actions Footer */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-4 border-t border-slate-800 relative z-10 shrink-0">
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <button
            onClick={handleAutoOptimize}
            className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-bold transition-all border border-slate-700"
            title="Calculer les poids optimaux par méta-apprentissage sur l'historique isolé"
          >
            <Sparkles size={14} className="text-amber-400" />
            <span>Auto-Calibration Empirique</span>
          </button>

          <button
            onClick={handleResetDefaults}
            className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-slate-200 text-xs font-semibold transition-colors border border-slate-700"
            title="Rétablir les poids équipondérés initiaux"
          >
            <RotateCcw size={13} />
            <span>Défauts</span>
          </button>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
          {isModal && onClose && (
            <button
              onClick={onClose}
              className="flex-1 sm:flex-none px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold transition-colors"
            >
              Annuler
            </button>
          )}

          <button
            onClick={handleApplyToEngine}
            className="flex-1 sm:flex-none flex items-center justify-center gap-1.5 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-all shadow-lg shadow-emerald-600/30 border border-emerald-400/40"
          >
            <Check size={14} />
            <span>Appliquer & Enregistrer</span>
          </button>
        </div>
      </div>
    </div>
  );
};

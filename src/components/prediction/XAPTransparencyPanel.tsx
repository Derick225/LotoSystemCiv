import React, { useState, useMemo, useCallback, useEffect } from "react";
import { useNexusStore } from "../../store/useNexusStore";
import { Prediction } from "../../types";
import { NumberBall } from "../NumberBall";
import {
  BrainCircuit,
  Sparkles,
  Network,
  Atom,
  ShieldAlert,
  Activity,
  Zap,
  Layers,
  GitMerge,
  BarChart3,
  Flame,
  Info,
  Copy,
  FileText,
  Sliders,
  Grid,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from "recharts";
import { useToast } from "../ui/Toast";
import { NeuralWeightsAuditDashboard } from "./NeuralWeightsAuditDashboard";
import { exportService } from "../../services/exportService";
import { evaluateAlgoEmpiricalProof } from "../../services/prediction/weightsManager";
import {
  buildOracleNumberChannelMatrix,
  type OracleMatrixCell,
} from "../../services/backtest/moduleOosValidators";
import { audioEngine } from "../../utils/audioEngine";
import { ACTIVE_ALGO_COUNT, AlgoKey } from "../../shared/prediction.types";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import { drawHasMachineNumbers } from "../../constants";

interface XAPTransparencyPanelProps {
  prediction: Prediction;
  drawName: string;
  gameRegimeInfo?: any;
  resolvedNoiseLevel?: number;
  resolvedLearningRate?: number;
}

type XAPTab =
  | "number_breakdown"
  | "tensor_matrix"
  | "neural_weights"
  | "stochastic_factors"
  | "synergy_matrix";

const LABELS_FRIENDLY: Record<string, string> = {
  [AlgoKey.FREQUENCY]: "Fréquence Classique",
  [AlgoKey.GAPS]: "Théorie des Écarts",
  [AlgoKey.MARKOV]: "Chaînes de Markov",
  [AlgoKey.SPECTRAL]: "Analyse Spectrale FFT",
  [AlgoKey.BAYES]: "Inférence Bayésienne",
  [AlgoKey.MOMENTUM]: "Momentum Cinétique",
  [AlgoKey.AFFINITY]: "Affinité Fréquentielle",
  [AlgoKey.SPATIAL]: "Topologie Spatiale 9x10",
  [AlgoKey.TEMPORAL]: "Décroissance Temporelle",
  [AlgoKey.FRACTAL]: "Dimensions Fractales (Hurst)",
  [AlgoKey.SHADOW_PROBABILITY]: "Probabilité Ombre / Réfraction",
  [AlgoKey.NETWORK_CORRELATION]: "Corrélation de Réseau",
  [AlgoKey.ECHO_STATE]: "Réseau Echo State (ESN)",
  [AlgoKey.GAP_SEQUENCE]: "Champ Moyen d'Ising (Spins)",
  [AlgoKey.DERIVED_NEIGHBOR]: "Voisinage Topologique & Miroir",
  [AlgoKey.GAP_PATTERN]: "Excitation Hawkes (Processus Ponctuel)",
  [AlgoKey.SEQUENCE_PATTERN]: "Entropie de Permutation Locale",
  [AlgoKey.GAP_CADENCE]: "Stabilité de Cadence d'Écarts",
  [AlgoKey.GAP_TREND]: "Tendance et Accélération d'Écarts",
  [AlgoKey.INTER_MONTHLY_RESONANCE]: "Ondelettes Ricker (Cycles 18)",
  [AlgoKey.ISOLATION_ANOMALY]: "Anomalie d'Isolation (Espace d'États)",
  [AlgoKey.GAP_BAND_SEQUENCE]: "Transitions de Bandes d'Écarts",
  [AlgoKey.MACHINE_TRANSFER]: "Transfert Machine ➔ Gagnants",
  [AlgoKey.INTER_DRAW_RESONANCE]: "Résonance Inter-Tirages Hermétique",
  [AlgoKey.JACCARD]: "Similitude d'Ensembles (Jaccard)",
  quantum: "Interférence Quantique",
  hawkes: "Auto-Excitation Hawkes",
  harmonic: "Résonance Harmonique",
  entropy: "Entropie de Shannon",
  machine: "Transfert Machine",
  machineTransfer: "Transfert Machine",
  stochastic: "Stochastique de Poisson",
};

export const XAPTransparencyPanel: React.FC<XAPTransparencyPanelProps> = ({
  prediction,
  drawName,
  gameRegimeInfo,
  resolvedNoiseLevel,
  resolvedLearningRate,
}) => {
  const { showToast } = useToast();
  const inspectingNumber = useNexusStore((state) => state.inspectingNumber);
  const setInspectingNumber = useNexusStore((state) => state.setInspectingNumber);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const history = useNexusStore((state) => state.history);

  const [activeTab, setActiveTab] = useState<XAPTab>("number_breakdown");
  const [isAuditModalOpen, setIsAuditModalOpen] = useState(false);
  const [isExportingForensicPDF, setIsExportingForensicPDF] = useState(false);
  const [selectedMatrixCell, setSelectedMatrixCell] =
    useState<OracleMatrixCell | null>(null);

  const purifiedHistory = useMemo(
    () => purifyHistoryForDraw(drawName, history),
    [drawName, history]
  );

  const empiricalProofs = useMemo(() => {
    if (purifiedHistory.length < 10) return undefined;
    return evaluateAlgoEmpiricalProof(drawName, purifiedHistory);
  }, [drawName, purifiedHistory]);

  const tensorMatrix = useMemo(
    () =>
      buildOracleNumberChannelMatrix(
        prediction,
        globalWeights,
        empiricalProofs,
        15,
        12
      ),
    [prediction, globalWeights, empiricalProofs]
  );

  const measuredEntropy = useMemo(() => {
    const fromContext = prediction.regimeContext?.entropy;
    if (typeof fromContext === "number") return fromContext;
    return typeof gameRegimeInfo?.entropy === "number"
      ? gameRegimeInfo.entropy
      : undefined;
  }, [prediction.regimeContext, gameRegimeInfo]);

  const measuredRegime = useMemo(() => {
    if (!gameRegimeInfo) return undefined;
    const info: {
      regime?: string;
      hurst?: number;
      chaosDimension?: number;
      weylDiscrepancy?: number;
      entropy?: number;
      volatility?: number;
    } = {};
    if (
      typeof gameRegimeInfo.regime === "string" &&
      gameRegimeInfo.regime.length > 0
    ) {
      info.regime = gameRegimeInfo.regime;
    }
    if (typeof gameRegimeInfo.hurst === "number") info.hurst = gameRegimeInfo.hurst;
    if (typeof gameRegimeInfo.chaosDimension === "number")
      info.chaosDimension = gameRegimeInfo.chaosDimension;
    if (typeof gameRegimeInfo.weylDiscrepancy === "number")
      info.weylDiscrepancy = gameRegimeInfo.weylDiscrepancy;
    if (typeof gameRegimeInfo.entropy === "number")
      info.entropy = gameRegimeInfo.entropy;
    if (typeof gameRegimeInfo.volatility === "number")
      info.volatility = gameRegimeInfo.volatility;
    return Object.keys(info).length > 0 ? info : undefined;
  }, [gameRegimeInfo]);

  const handleExportForensicReport = async () => {
    audioEngine.play("click");
    setIsExportingForensicPDF(true);
    try {
      const hasMachineData = drawHasMachineNumbers(drawName, purifiedHistory);
      const proofs = evaluateAlgoEmpiricalProof(drawName, purifiedHistory);

      await exportService.generateForensicStochasticReportPDF({
        drawName,
        suggestedNumbers: prediction.suggestedNumbers,
        candidates: prediction.candidates,
        confidence: prediction.confidence,
        stabilityScore: prediction.stabilityScore,
        realityAlignment: prediction.realityAlignment,
        currentEntropy: measuredEntropy,
        gameRegimeInfo: measuredRegime,
        resolvedNoiseLevel,
        resolvedLearningRate,
        appliedWeights: ((prediction as any).aiWeights ||
          (prediction as any).weights ||
          globalWeights) as Record<string, number>,
        empiricalProofs: proofs as any,
        breakdown: prediction.breakdown as any,
        analysis: prediction.analysis,
        hasMachineData,
      });

      showToast("Rapport Forensic exporté avec succès (PDF).", "success");
    } catch (error) {
      console.error("Forensic PDF export error:", error);
      showToast("Erreur lors de la génération du rapport forensic.", "error");
    } finally {
      setIsExportingForensicPDF(false);
    }
  };

  const [selectedNum, setSelectedNum] = useState<number>(
    prediction.suggestedNumbers[0] || 1
  );

  useEffect(() => {
    if (inspectingNumber) {
      setSelectedNum(inspectingNumber);
    }
  }, [inspectingNumber]);

  const buildXAPFor = useCallback(
    (num: number) => {
      const xapList = prediction.xapExp || [];
      const found = xapList.find((x) => x.number === num);
      if (found) return found;

      const breakdown = prediction.breakdown?.[num] || {};
      const explainExtra = prediction.explainabilityData?.[num] || {};
      const shapValues = explainExtra.shapValues || breakdown;

      const entries = Object.entries(shapValues);
      let maxVal = -Infinity;
      let dominantKey = "spectral";
      let total = 0;
      entries.forEach(([k, v]) => {
        const numVal = Math.max(0, Number(v) || 0);
        total += numVal;
        if (numVal > maxVal) {
          maxVal = numVal;
          dominantKey = k;
        }
      });

      const shapleyPct: Record<string, number> = {};
      entries.forEach(([k, v]) => {
        const numVal = Math.max(0, Number(v) || 0);
        shapleyPct[k] = total > 0 ? (numVal / total) * 100 : 0;
      });

      let compositionEntropy = 0;
      let compositionGini = 0;
      const uniformShare = entries.length > 0 ? 1.0 / entries.length : 0;
      if (total > 0) {
        let entropySum = 0;
        let diffSum = 0;
        entries.forEach(([, vi]) => {
          const valI = Math.max(0, Number(vi) || 0);
          const p = valI / total;
          if (p > Number.EPSILON) entropySum -= p * Math.log2(p);
          entries.forEach(([, vj]) => {
            diffSum += Math.abs(valI - Math.max(0, Number(vj) || 0));
          });
        });
        const maxEnt = Math.log2(entries.length || 1) || 1.0;
        compositionEntropy = entropySum / maxEnt;
        compositionGini = diffSum / (2.0 * entries.length * total);
      }

      return {
        number: num,
        dominantAlgo: entries.length > 0 ? (dominantKey as any) : null,
        contributionPercentage: total > 0 ? (maxVal / total) * 100 : 0,
        dnaVector: shapValues as any,
        compositionEntropy,
        compositionGini,
        synergyAlgos: entries
          .filter(
            ([, v]) =>
              Math.max(0, Number(v) || 0) / Math.max(Number.EPSILON, total) >
              uniformShare
          )
          .map(([k]) => k as any),
        shapleyValues: shapleyPct as any,
      };
    },
    [prediction]
  );

  const currentNumberXAP = useMemo(
    () => buildXAPFor(selectedNum),
    [buildXAPFor, selectedNum]
  );

  const currentExplainData = useMemo(() => {
    return prediction.explainabilityData?.[selectedNum] || null;
  }, [prediction.explainabilityData, selectedNum]);

  const shapleyChartData = useMemo(() => {
    const rawShapley = currentNumberXAP?.shapleyValues;
    const shapleyValues: Record<string, number> =
      rawShapley && Object.keys(rawShapley).length > 0
        ? rawShapley
        : (() => {
            const breakdown = prediction.breakdown?.[selectedNum] || {};
            const total =
              Object.values(breakdown).reduce((a, b) => a + (Number(b) || 0), 0) ||
              1;
            return Object.fromEntries(
              Object.entries(breakdown).map(([algo, val]) => [
                algo,
                Math.max(0, ((Number(val) || 0) / total) * 100),
              ])
            );
          })();

    return Object.entries(shapleyValues)
      .map(([algo, val]) => ({
        algo: LABELS_FRIENDLY[algo] || algo,
        key: algo,
        val: Math.max(0, Number(val) || 0),
      }))
      .sort((a, b) => b.val - a.val)
      .slice(0, 7);
  }, [currentNumberXAP, prediction.breakdown, selectedNum]);

  const neuralWeightsData = useMemo(() => {
    const sourceWeights = prediction.aiWeights || globalWeights || {};
    const totalMass =
      Object.values(sourceWeights).reduce(
        (s, v) => s + Math.max(0, Number(v) || 0),
        0
      ) || 1.0;

    const entries = Object.entries(sourceWeights).map(([k, v]) => {
      const w = Math.max(0, Number(v) || 0);
      return {
        key: k,
        label: LABELS_FRIENDLY[k] || k,
        weight: w,
        percentage: (w / totalMass) * 100,
      };
    });

    entries.sort((a, b) => b.weight - a.weight);

    let entropySum = 0;
    entries.forEach((e) => {
      const p = e.weight / totalMass;
      if (p > Number.EPSILON) {
        entropySum -= p * Math.log2(p);
      }
    });
    const maxEnt = Math.log2(entries.length || 1) || 1.0;
    const normalizedEntropy = maxEnt > 0 ? entropySum / maxEnt : 1.0;

    return {
      entries,
      normalizedEntropy,
      activeModelsCount: entries.filter((e) => e.weight > 0).length,
    };
  }, [prediction.aiWeights, globalWeights]);

  const stochasticFactors = useMemo(() => {
    const H =
      typeof gameRegimeInfo?.hurst === "number" ? gameRegimeInfo.hurst : null;
    const weylDiscrepancy =
      typeof gameRegimeInfo?.weylDiscrepancy === "number"
        ? gameRegimeInfo.weylDiscrepancy
        : null;
    const histEntropy =
      typeof gameRegimeInfo?.entropy === "number"
        ? gameRegimeInfo.entropy
        : null;
    const sigma =
      typeof resolvedNoiseLevel === "number" ? resolvedNoiseLevel : null;

    const sampleN = Math.max(1, Math.min(history.length, 200));
    const uncertaintyMargin = 1.0 / Math.sqrt(sampleN);
    const SIGMA_MAX = 3.0;

    const gWeights = (globalWeights || {}) as Record<string, number>;
    const totalWeightsSum = Object.values(gWeights).reduce((a, b) => a + b, 0);

    const shareOfMass = (raw: number) =>
      totalWeightsSum > 0 ? (raw / totalWeightsSum) * 100 : null;
    const rawHawkes =
      gWeights["gap_pattern"] ?? gWeights["hawkes"] ?? gWeights["temporal"] ?? 0;
    const rawMachine =
      gWeights["machine_transfer"] ??
      gWeights["machineTransfer"] ??
      gWeights["machine"] ??
      0;
    const hawkesShare = shareOfMass(rawHawkes);
    const machineShare = shareOfMass(rawMachine);
    const hurstDeviation = H === null ? null : Math.abs(H - 0.5);

    return [
      {
        id: "hurst",
        name: "Mémoire Temporelle de Hurst (H)",
        value: H === null ? null : H.toFixed(4),
        forcePct:
          hurstDeviation === null
            ? null
            : Math.min(100, Math.round(hurstDeviation * 200)),
        status:
          hurstDeviation === null
            ? "Exposant de Hurst non mesuré sur cet historique"
            : hurstDeviation <= uncertaintyMargin
              ? `Marche aléatoire : |H − 0.5| = ${hurstDeviation.toFixed(4)} ≤ 1/√N (${uncertaintyMargin.toFixed(4)})`
              : H !== null && H > 0.5
                ? `Persistance : |H − 0.5| = ${hurstDeviation.toFixed(4)} > 1/√N (${uncertaintyMargin.toFixed(4)})`
                : `Réversion : |H − 0.5| = ${hurstDeviation.toFixed(4)} > 1/√N (${uncertaintyMargin.toFixed(4)})`,
        description:
          "Quantifie l'autocorrélation asymptotique des séries d'écarts temporels.",
        color: "text-indigo-400",
        barColor: "bg-indigo-500",
      },
      {
        id: "thermal",
        name: "Bruit Thermique de Recuit (σ)",
        value: sigma === null ? null : `${sigma.toFixed(3)} V`,
        forcePct:
          sigma === null
            ? null
            : Math.min(100, Math.round((sigma / SIGMA_MAX) * 100)),
        status:
          sigma === null
            ? "Niveau de bruit non résolu"
            : `Température : ${((sigma / SIGMA_MAX) * 100).toFixed(1)}% de σ_max = ${SIGMA_MAX.toFixed(1)}`,
        description:
          "Contrôle la relaxation d'entropie pour éviter les minima locaux.",
        color: "text-amber-400",
        barColor: "bg-amber-500",
      },
      {
        id: "hawkes",
        name: "Intensité Auto-Excitatrice (Hawkes)",
        value: hawkesShare === null ? null : `${hawkesShare.toFixed(1)}%`,
        forcePct:
          hawkesShare === null ? null : Math.min(100, Math.round(hawkesShare)),
        status:
          hawkesShare === null
            ? "Masse de poids nulle"
            : rawHawkes <= 0
              ? "Canal Hawkes non alimenté"
              : `${hawkesShare.toFixed(1)}% du simplexe des ${ACTIVE_ALGO_COUNT} canaux`,
        description:
          "Modélise les grappes d'apparition via un noyau de Poisson exponentiel.",
        color: "text-rose-400",
        barColor: "bg-rose-500",
      },
      {
        id: "machine",
        name: "Transfert Machine ➔ Gagnants",
        value: machineShare === null ? null : `${machineShare.toFixed(1)}%`,
        forcePct:
          machineShare === null
            ? null
            : Math.min(100, Math.round(machineShare)),
        status:
          machineShare === null
            ? "Masse de poids nulle"
            : rawMachine <= 0
              ? "Canal machine désactivé sur ce tirage"
              : `${machineShare.toFixed(1)}% du simplexe actif`,
        description:
          "Couplage cinématique continu entre boules machine et gagnantes.",
        color: "text-emerald-400",
        barColor: "bg-emerald-500",
      },
      {
        id: "weyl",
        name: "Régularité de Weyl (Uniformité)",
        value:
          weylDiscrepancy === null ? null : `D = ${weylDiscrepancy.toFixed(4)}`,
        forcePct:
          weylDiscrepancy === null
            ? null
            : Math.min(
                100,
                Math.round(Math.max(0, 1 - weylDiscrepancy) * 100)
              ),
        status:
          weylDiscrepancy === null
            ? "Discrépance non mesurée"
            : `Équirépartition ${(Math.max(0, 1 - weylDiscrepancy) * 100).toFixed(1)}%`,
        description:
          "Mesure la discrépance géométrique pour la complétude spatiale.",
        color: "text-cyan-400",
        barColor: "bg-cyan-500",
      },
      {
        id: "entropy",
        name: "Dispersion Entropique (Shannon)",
        value: histEntropy === null ? null : `H = ${histEntropy.toFixed(4)}`,
        forcePct:
          histEntropy === null
            ? null
            : Math.min(100, Math.round(histEntropy * 100)),
        status:
          histEntropy === null
            ? "Entropie non mesurée"
            : `${(histEntropy * 100).toFixed(1)}% de l'entropie maximale`,
        description:
          "Mesure continue de l'étalement informationnel du paysage d'inférence.",
        color: "text-indigo-300",
        barColor: "bg-indigo-400",
      },
    ];
  }, [gameRegimeInfo, resolvedNoiseLevel, globalWeights, history]);

  const archetypeInfo = useMemo(() => {
    const arch = currentExplainData?.physicsArchetype as string | undefined;
    if (!arch) {
      return {
        title: "Archétype Non Classé",
        color: "text-slate-400",
        icon: <Atom size={14} className="text-slate-400" />,
        desc: "Aucun archétype physique explicite émis par le moteur pour ce numéro.",
      };
    }
    switch (arch) {
      case "Cycle Harmonique":
        return {
          title: "Cycle Harmonique",
          color: "text-cyan-400",
          icon: <Activity size={14} className="text-cyan-400" />,
          desc: "Alimenté par des périodicités fréquentielles strictes et cohérence FFT.",
        };
      case "Persistance Fractale":
        return {
          title: "Persistance Fractale",
          color: "text-indigo-400",
          icon: <Layers size={14} className="text-indigo-400" />,
          desc: "Exposant de Hurst supérieur à la référence de marche aléatoire (H = 0.50).",
        };
      case "Transfert Machine":
        return {
          title: "Transfert Machine",
          color: "text-emerald-400",
          icon: <Zap size={14} className="text-emerald-400" />,
          desc: "Propulsé par le couplage cinématique entre boules machine et gagnantes.",
        };
      case "Attracteur Chaotique":
        return {
          title: "Attracteur Chaotique",
          color: "text-amber-400",
          icon: <Flame size={14} className="text-amber-400" />,
          desc: "Positionné sur un attracteur non-linéaire dans l'espace des phases.",
        };
      default:
        return {
          title: arch,
          color: "text-indigo-300",
          icon: <Atom size={14} className="text-indigo-400" />,
          desc: "Archétype physique renvoyé par le moteur d'inférence.",
        };
    }
  }, [currentExplainData]);

  const handleCopyXAP = () => {
    const summary = `--- RAPPORT TRANSPARENCE XAP (${drawName}) ---
Numéro Analysé: ${selectedNum}
Archétype Physique: ${archetypeInfo.title}
Top Drivers (Valeurs Shapley):
${shapleyChartData.map((d) => `  • ${d.algo}: ${d.val.toFixed(1)}%`).join("\n")}
Tension Topologique: ${typeof currentExplainData?.topologicalTension === "number" ? currentExplainData.topologicalTension.toFixed(2) : "n/d"}
Indice d'Orbitale ADN: ${typeof currentExplainData?.dnaOrbitingIndex === "number" ? currentExplainData.dnaOrbitingIndex.toFixed(4) : "n/d"}
Explication Narrative: ${currentExplainData?.narrativeInterpretation || "n/d"}
---------------------------------------------`;

    navigator.clipboard.writeText(summary);
    showToast("Rapport XAP copié dans le presse-papier.", "success");
  };

  return (
    <section className="bg-slate-950/95 rounded-2xl p-6 sm:p-7 border border-slate-800 text-white space-y-6">
      {/* Header Bar */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 pb-4 border-b border-slate-800">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono uppercase tracking-wider text-slate-400">
            <span className="text-indigo-400 font-bold inline-flex items-center gap-1.5">
              <BrainCircuit size={14} />
              eXplainable Attribution Prediction (XAP)
            </span>
            <span aria-hidden="true">·</span>
            <span>{drawName}</span>
            <span aria-hidden="true">·</span>
            <span className="text-emerald-400 tabular-nums">
              Robustesse :{" "}
              {typeof prediction.stabilityScore === "number"
                ? `${prediction.stabilityScore}%`
                : "n/d"}
            </span>
          </div>
          <h3 className="text-lg sm:text-xl font-black uppercase tracking-tight text-white">
            Panneau XAP Transparency & Matrice Tensorielle
          </h3>
          <p className="text-xs text-slate-400">
            Décomposition analytique des poids neuronaux, valeurs de Shapley et
            matrice interactive 15×12 Numéro × Canal.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setIsAuditModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-200 text-xs font-mono font-bold transition-colors border border-slate-700 cursor-pointer"
          >
            <Sliders size={13} className="text-indigo-400" />
            <span>Audit Poids</span>
          </button>

          <button
            type="button"
            onClick={handleExportForensicReport}
            disabled={isExportingForensicPDF}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-indigo-300 text-xs font-mono font-bold transition-colors border border-indigo-500/30 disabled:opacity-50 cursor-pointer"
          >
            <FileText size={13} className="text-indigo-400" />
            <span>{isExportingForensicPDF ? "Export..." : "PDF Forensic"}</span>
          </button>

          <button
            type="button"
            onClick={handleCopyXAP}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 text-xs font-mono font-bold transition-colors border border-slate-700 cursor-pointer"
          >
            <Copy size={12} />
            <span className="hidden sm:inline">Copier XAP</span>
          </button>
        </div>
      </div>

      {/* Interactive Tabs */}
      <div className="flex flex-wrap gap-1.5 bg-slate-900/70 p-1.5 rounded-xl border border-slate-800">
        {(
          [
            {
              id: "number_breakdown",
              label: "Attribution (SHAP)",
              icon: <Sparkles size={13} />,
            },
            {
              id: "tensor_matrix",
              label: `Matrice ${tensorMatrix.numbers.length}×${tensorMatrix.channels.length}`,
              icon: <Grid size={13} />,
            },
            {
              id: "neural_weights",
              label: `Poids (${neuralWeightsData.activeModelsCount})`,
              icon: <Network size={13} />,
            },
            {
              id: "stochastic_factors",
              label: "Facteurs & Régime",
              icon: <Flame size={13} />,
            },
            {
              id: "synergy_matrix",
              label: "Co-Synergie",
              icon: <GitMerge size={13} />,
            },
          ] as const
        ).map((tab) => (
          <button
            type="button"
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-mono font-bold transition-colors cursor-pointer ${
              activeTab === tab.id
                ? "bg-indigo-600 text-white"
                : "text-slate-400 hover:text-white hover:bg-slate-800"
            }`}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      {/* TAB 1: ATTRIBUTION PAR NUMÉRO */}
      {activeTab === "number_breakdown" && (
        <div className="space-y-6">
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-mono text-slate-400">
              <span className="uppercase tracking-wider font-bold">
                Sélectionner une boule (1–90 cliquables depuis la Heatmap) :
              </span>
              <span className="text-cyan-400 font-bold tabular-nums">
                Boule Inspectée : #{selectedNum}
              </span>
            </div>
            <div className="flex flex-wrap gap-2.5 items-center bg-slate-900/70 p-3 rounded-xl border border-slate-800">
              <span className="text-[10px] font-mono uppercase font-bold text-slate-500 px-1">
                MAP :
              </span>
              {prediction.suggestedNumbers.map((num) => {
                const isSelected = num === selectedNum;
                return (
                  <button
                    type="button"
                    key={num}
                    onClick={() => {
                      setSelectedNum(num);
                      setInspectingNumber(num);
                    }}
                    className={`cursor-pointer transition-transform ${
                      isSelected
                        ? "scale-110 ring-2 ring-cyan-400 ring-offset-2 ring-offset-slate-950 rounded-full"
                        : "opacity-80 hover:opacity-100"
                    }`}
                  >
                    <NumberBall number={num} size="md" />
                  </button>
                );
              })}

              {prediction.candidates?.length > 0 && (
                <>
                  <div className="w-px h-6 bg-slate-800 mx-1" />
                  <span className="text-[10px] font-mono uppercase font-bold text-slate-500 px-1">
                    Orbitales :
                  </span>
                  {prediction.candidates.slice(0, 6).map((num) => {
                    const isSelected = num === selectedNum;
                    return (
                      <button
                        type="button"
                        key={num}
                        onClick={() => {
                          setSelectedNum(num);
                          setInspectingNumber(num);
                        }}
                        className={`cursor-pointer transition-transform ${
                          isSelected
                            ? "scale-110 ring-2 ring-indigo-400 ring-offset-2 ring-offset-slate-950 rounded-full"
                            : "opacity-65 hover:opacity-100"
                        }`}
                      >
                        <NumberBall number={num} size="sm" />
                      </button>
                    );
                  })}
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 bg-slate-900/80 rounded-xl p-5 border border-slate-800 space-y-4">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                  <BarChart3 size={14} className="text-indigo-400" />
                  Valeurs de Shapley · Boule #{selectedNum}
                </h4>
                <span className="text-[10px] font-mono text-slate-500">
                  Contribution marginale
                </span>
              </div>

              <div className="h-64 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={shapleyChartData}
                    layout="vertical"
                    margin={{ top: 5, right: 24, left: 10, bottom: 5 }}
                  >
                    <XAxis
                      type="number"
                      domain={[0, "dataMax + 5"]}
                      tick={{ fill: "#64748b", fontSize: 10 }}
                      unit="%"
                    />
                    <YAxis
                      dataKey="algo"
                      type="category"
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: "#94a3b8", fontSize: 10 }}
                      width={135}
                    />
                    <Tooltip
                      cursor={{ fill: "rgba(255,255,255,0.04)" }}
                      content={({ active, payload }) => {
                        if (active && payload && payload.length) {
                          const data = payload[0].payload;
                          return (
                            <div className="bg-slate-950 border border-slate-700 p-2.5 rounded-lg text-xs font-mono space-y-1">
                              <div className="font-bold text-indigo-300">
                                {data.algo}
                              </div>
                              <div className="text-slate-300">
                                Contribution : {data.val.toFixed(2)}%
                              </div>
                            </div>
                          );
                        }
                        return null;
                      }}
                    />
                    <Bar dataKey="val" radius={[0, 4, 4, 0]}>
                      {shapleyChartData.map((_entry, index) => (
                        <Cell
                          key={`cell-${index}`}
                          fill={
                            index === 0
                              ? "#6366f1"
                              : index === 1
                                ? "#22d3ee"
                                : index === 2
                                  ? "#818cf8"
                                  : "#475569"
                          }
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="lg:col-span-5 space-y-4">
              <div className="bg-slate-900/80 rounded-xl p-5 border border-slate-800 space-y-2.5">
                <div className="flex items-center justify-between text-xs font-mono">
                  <span className="text-[10px] uppercase tracking-wider text-slate-500 font-bold">
                    Archétype Physique
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 font-bold ${archetypeInfo.color}`}
                  >
                    {archetypeInfo.icon}
                    <span>{archetypeInfo.title}</span>
                  </span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  {archetypeInfo.desc}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="bg-slate-900/80 rounded-xl p-4 border border-slate-800 space-y-1">
                  <div className="flex items-center gap-1.5 text-slate-400 text-[10px] font-mono font-bold uppercase">
                    <ShieldAlert size={12} className="text-indigo-400" />
                    Tension
                  </div>
                  <div className="text-2xl font-black font-mono text-indigo-400 tabular-nums">
                    {typeof currentExplainData?.topologicalTension === "number"
                      ? currentExplainData.topologicalTension.toFixed(2)
                      : "n/d"}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    Stabilité topologique
                  </div>
                </div>

                <div className="bg-slate-900/80 rounded-xl p-4 border border-slate-800 space-y-1">
                  <div className="flex items-center gap-1.5 text-slate-400 text-[10px] font-mono font-bold uppercase">
                    <Atom size={12} className="text-emerald-400" />
                    Résonance ADN
                  </div>
                  <div className="text-2xl font-black font-mono text-emerald-400 tabular-nums">
                    {typeof currentExplainData?.dnaOrbitingIndex === "number"
                      ? currentExplainData.dnaOrbitingIndex.toFixed(4)
                      : "n/d"}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    Alignement spectral
                  </div>
                </div>
              </div>

              <div className="bg-slate-900/80 rounded-xl p-4 border border-slate-800 space-y-1.5">
                <div className="text-[10px] font-mono font-bold uppercase tracking-wider text-indigo-400 flex items-center gap-1.5">
                  <Sparkles size={12} />
                  <span>Synthèse Déterministe</span>
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  {currentExplainData?.narrativeInterpretation ||
                    `Canal dominant mesuré pour la boule #${selectedNum} : ${
                      shapleyChartData[0]?.algo || "aucun"
                    }${
                      shapleyChartData[0]
                        ? ` (${shapleyChartData[0].val.toFixed(1)}% des valeurs de Shapley)`
                        : ""
                    }.`}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2 (NOUVEAU) : MATRICE INTERACTIVE NUMÉRO × CANAL */}
      {activeTab === "tensor_matrix" && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-400">
            <span>
              Tenseur complet des {tensorMatrix.numbers.length} boules (MAP +
              Orbitales) × {tensorMatrix.channels.length} canaux dominants. Cliquez
              une cellule pour inspecter le score exact, Shapley et la preuve
              statistique Westfall-Young.
            </span>
            <span className="font-mono text-[11px] text-cyan-300 shrink-0 tabular-nums">
              {tensorMatrix.numbers.filter((n) => n.role === "MAP").length} MAP ·{" "}
              {tensorMatrix.numbers.filter((n) => n.role === "ORBITALE").length}{" "}
              Orbitales
            </span>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900/60">
            <table className="w-full text-left text-[11px] font-mono tabular-nums border-collapse">
              <thead className="bg-slate-950 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-3 sticky left-0 bg-slate-950 z-10 border-r border-slate-800">
                    Boule
                  </th>
                  <th className="py-2.5 px-2.5 text-right border-r border-slate-800">
                    Cons.
                  </th>
                  {tensorMatrix.channels.map((ch) => (
                    <th
                      key={ch.key}
                      className="py-2 px-2 text-center min-w-[74px]"
                      title={`${LABELS_FRIENDLY[ch.key] || ch.key} · Poids ${ch.weightPct.toFixed(1)}%`}
                    >
                      <div className="text-[10px] text-slate-200 truncate max-w-[72px]">
                        {(LABELS_FRIENDLY[ch.key] || ch.key)
                          .split(" ")[0]
                          .slice(0, 9)}
                      </div>
                      <div className="text-[9px] text-indigo-400">
                        {ch.weightPct.toFixed(1)}%
                        {ch.hasWyProof ? " ★" : ""}
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {tensorMatrix.numbers.map((numInfo, rowIdx) => (
                  <tr key={numInfo.number} className="hover:bg-slate-900/90">
                    <td className="py-2 px-3 sticky left-0 bg-slate-950 z-10 border-r border-slate-800">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedNum(numInfo.number);
                          setInspectingNumber(numInfo.number);
                        }}
                        className="inline-flex items-center gap-2 cursor-pointer"
                      >
                        <span
                          className={`font-black text-xs ${
                            numInfo.role === "MAP"
                              ? "text-emerald-400"
                              : "text-cyan-300"
                          }`}
                        >
                          #{String(numInfo.number).padStart(2, "0")}
                        </span>
                        <span className="text-[9px] text-slate-500">
                          {numInfo.role}
                        </span>
                      </button>
                    </td>
                    <td className="py-2 px-2.5 text-right font-bold text-slate-200 border-r border-slate-800">
                      {numInfo.consensusScore.toFixed(1)}
                    </td>
                    {tensorMatrix.cells[rowIdx].map((cell) => {
                      const isCellSelected =
                        selectedMatrixCell?.number === cell.number &&
                        selectedMatrixCell?.channelKey === cell.channelKey;
                      const alpha = Math.max(0.08, Math.min(0.85, cell.intensity));
                      return (
                        <td key={cell.channelKey} className="p-1 text-center">
                          <button
                            type="button"
                            onClick={() => {
                              audioEngine.play("click");
                              setSelectedMatrixCell(cell);
                              setSelectedNum(cell.number);
                              setInspectingNumber(cell.number);
                            }}
                            style={{
                              backgroundColor: `rgba(79, 70, 229, ${alpha.toFixed(2)})`,
                            }}
                            className={`w-full py-1.5 px-1 rounded text-[10px] font-bold transition-colors cursor-pointer ${
                              isCellSelected
                                ? "ring-2 ring-cyan-400 text-white"
                                : cell.intensity >= 0.65
                                  ? "text-white"
                                  : "text-slate-200"
                            }`}
                          >
                            {cell.rawScore.toFixed(0)}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {selectedMatrixCell && (
            <div className="p-4 rounded-xl bg-slate-900 border border-cyan-500/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-mono tabular-nums">
              <div className="space-y-1">
                <div className="text-cyan-300 font-bold">
                  Cellule #{selectedMatrixCell.number} ×{" "}
                  {LABELS_FRIENDLY[selectedMatrixCell.channelKey] ||
                    selectedMatrixCell.channelKey}
                </div>
                <div className="text-slate-300">
                  Score brut :{" "}
                  <strong className="text-white">
                    {selectedMatrixCell.rawScore.toFixed(1)}/100
                  </strong>{" "}
                  · Shapley :{" "}
                  <strong className="text-indigo-300">
                    {selectedMatrixCell.shapleyPct.toFixed(1)}%
                  </strong>{" "}
                  · Intensité relative :{" "}
                  <strong className="text-emerald-400">
                    {(selectedMatrixCell.intensity * 100).toFixed(0)}%
                  </strong>
                </div>
              </div>
              {(() => {
                const ch = tensorMatrix.channels.find(
                  (c) => c.key === selectedMatrixCell.channelKey
                );
                if (!ch) return null;
                return (
                  <div className="text-[11px] text-slate-400">
                    Poids simplexe :{" "}
                    <strong className="text-white">
                      {ch.weightPct.toFixed(2)}%
                    </strong>{" "}
                    · Preuve WY Z ={" "}
                    <strong className="text-cyan-300">
                      {ch.proofZ !== null ? ch.proofZ.toFixed(2) : "n/d"}
                    </strong>{" "}
                    · q ={" "}
                    <strong className="text-slate-200">
                      {ch.qValue !== null ? ch.qValue.toFixed(4) : "n/d"}
                    </strong>
                  </div>
                );
              })()}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: POIDS NEURONAUX & MODÈLES */}
      {activeTab === "neural_weights" && (
        <div className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-slate-900/80 rounded-xl p-4 border border-slate-800 space-y-1">
              <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-400">
                Canaux Actifs / {ACTIVE_ALGO_COUNT}
              </span>
              <div className="text-2xl font-black font-mono text-indigo-400 tabular-nums">
                {neuralWeightsData.activeModelsCount} / {ACTIVE_ALGO_COUNT}
              </div>
              <p className="text-[11px] text-slate-400">
                Masse de poids strictement positive
              </p>
            </div>

            <div className="bg-slate-900/80 rounded-xl p-4 border border-slate-800 space-y-1">
              <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-400">
                Entropie des Poids H(W)
              </span>
              <div className="text-2xl font-black font-mono text-emerald-400 tabular-nums">
                {neuralWeightsData.normalizedEntropy.toFixed(4)}
              </div>
              <p className="text-[11px] text-slate-400">
                Dispersion {(neuralWeightsData.normalizedEntropy * 100).toFixed(1)}%
              </p>
            </div>

            <div className="bg-slate-900/80 rounded-xl p-4 border border-slate-800 space-y-1">
              <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-slate-400">
                Taux de Régularisation (α)
              </span>
              <div className="text-2xl font-black font-mono text-amber-400 tabular-nums">
                {typeof resolvedLearningRate === "number"
                  ? resolvedLearningRate.toFixed(4)
                  : "n/d"}
              </div>
              <p className="text-[11px] text-slate-400">
                Gradient déterministe adaptatif
              </p>
            </div>
          </div>

          <div className="bg-slate-900/80 rounded-xl p-5 border border-slate-800 space-y-4">
            <h4 className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
              <Network size={14} className="text-indigo-400" />
              Distribution Complète des {neuralWeightsData.entries.length} Poids
            </h4>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-3">
              {neuralWeightsData.entries.map((item, idx) => {
                const isTop3 = idx < 3;
                return (
                  <div key={item.key} className="space-y-1">
                    <div className="flex justify-between items-center text-xs">
                      <span
                        className={`font-semibold flex items-center gap-1.5 ${
                          isTop3 ? "text-indigo-300 font-bold" : "text-slate-400"
                        }`}
                      >
                        <span className="font-mono text-[10px] text-slate-500">
                          #{idx + 1}
                        </span>
                        {item.label}
                      </span>
                      <span className="font-mono font-bold text-slate-200 tabular-nums">
                        {item.percentage.toFixed(1)}%
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-slate-950 rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all duration-500 ${
                          isTop3 ? "bg-indigo-500" : "bg-slate-600"
                        }`}
                        style={{ width: `${Math.max(2, item.percentage)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="pt-4 border-t border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-4">
              <span className="text-[11px] text-slate-400">
                Auditez ou recalibrez les poids du tirage via le contrôleur transactionnel.
              </span>
              <button
                type="button"
                onClick={() => setIsAuditModalOpen(true)}
                className="flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-mono font-bold transition-colors shrink-0 cursor-pointer"
              >
                <Sliders size={14} />
                <span>Auditer les Poids</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: FACTEURS STOCHASTIQUES & PHYSIQUES */}
      {activeTab === "stochastic_factors" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {stochasticFactors.map((factor) => (
              <div
                key={factor.id}
                className="bg-slate-900/80 rounded-xl p-4 border border-slate-800 flex flex-col justify-between space-y-3"
              >
                <div className="space-y-1.5">
                  <div className="flex justify-between items-start gap-2">
                    <span className="text-xs font-bold text-slate-200">
                      {factor.name}
                    </span>
                    <span
                      className={`text-xs font-black font-mono tabular-nums ${
                        factor.value === null ? "text-slate-500" : factor.color
                      }`}
                    >
                      {factor.value ?? "n/d"}
                    </span>
                  </div>
                  <div className="text-[10px] font-mono text-cyan-300">
                    {factor.status}
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    {factor.description}
                  </p>
                </div>

                <div className="space-y-1 pt-2 border-t border-slate-800">
                  <div className="flex justify-between text-[10px] text-slate-500 font-mono tabular-nums">
                    <span>Impact :</span>
                    <span className="text-slate-300 font-bold">
                      {factor.forcePct === null ? "n/d" : `${factor.forcePct}%`}
                    </span>
                  </div>
                  <div className="w-full h-1.5 bg-slate-950 rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-all duration-500 ${
                        factor.forcePct === null ? "bg-slate-700" : factor.barColor
                      }`}
                      style={{ width: `${factor.forcePct ?? 0}%` }}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="bg-slate-900/70 p-4 rounded-xl border border-slate-800 flex items-start gap-3 text-xs text-slate-400">
            <Info size={15} className="text-indigo-400 shrink-0 mt-0.5" />
            <span>
              <strong className="text-slate-200">
                Gouvernance Déterministe (AGENTS.md) :
              </strong>{" "}
              Toutes les dynamiques stochastiques sont reproductibles via des LCGs
              seedés canoniquement et des métriques statistiques continues.
            </span>
          </div>
        </div>
      )}

      {/* TAB 5: MATRICE DE CO-SYNERGIE */}
      {activeTab === "synergy_matrix" && (
        <div className="bg-slate-900/80 rounded-xl p-5 border border-slate-800 space-y-4">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-mono font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
              <GitMerge size={14} className="text-indigo-400" />
              Synergie Multi-Algorithmique des 5 Boules MAP
            </h4>
            <span className="text-[10px] font-mono text-slate-500">
              Canaux au-dessus de 1/n
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
            {prediction.suggestedNumbers.map((num) => {
              const xap = buildXAPFor(num);
              const synAlgos = xap?.synergyAlgos ?? [];

              return (
                <div
                  key={num}
                  className="bg-slate-950 p-4 rounded-xl border border-slate-800 space-y-2.5"
                >
                  <div className="flex items-center gap-2.5">
                    <NumberBall number={num} size="sm" />
                    <div>
                      <div className="text-xs font-black text-white font-mono">
                        Boule #{num}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        Dominant :{" "}
                        <span className="text-indigo-400 font-bold">
                          {xap?.dominantAlgo
                            ? LABELS_FRIENDLY[xap.dominantAlgo] || xap.dominantAlgo
                            : "n/d"}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1 pt-2 border-t border-slate-800">
                    <span className="text-[9px] font-mono uppercase font-bold text-slate-500 block">
                      En Co-Synergie :
                    </span>
                    <div className="flex flex-wrap gap-1.5 text-[10px] font-mono text-indigo-300">
                      {synAlgos.length === 0 ? (
                        <span className="text-slate-500 italic">
                          Aucun canal &gt; 1/n
                        </span>
                      ) : (
                        synAlgos
                          .map((algo) => LABELS_FRIENDLY[algo] || algo)
                          .join(" · ")
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Modal Audit des Poids */}
      <AnimatePresence>
        {isAuditModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 overflow-y-auto"
          >
            <motion.div
              initial={{ scale: 0.95, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.95, opacity: 0, y: 20 }}
              className="w-full max-w-5xl my-auto"
            >
              <NeuralWeightsAuditDashboard
                isModal={true}
                onClose={() => setIsAuditModalOpen(false)}
                onApplySuccess={() => {
                  setIsAuditModalOpen(false);
                }}
              />
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
};

export default XAPTransparencyPanel;

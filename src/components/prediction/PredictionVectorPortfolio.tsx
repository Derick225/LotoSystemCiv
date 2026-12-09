import React, { useState, useMemo } from "react";
import { NumberBall } from "../NumberBall";
import { TicketXRay } from "../TicketXRay";
import { Prediction, DrawResult } from "../../types";
import { useToast } from "../ui/Toast";
import { audioEngine } from "../../utils/audioEngine";
import { saveTicket } from "../../services/userPreferencesService";
import { motion, AnimatePresence } from "framer-motion";
import { useNexusStore } from "../../store/useNexusStore";
import {
  AlgoKey,
  AlgoWeights,
  DEFAULT_ALGO_WEIGHTS,
} from "../../shared/prediction.types";
import { combinations } from "../../utils/mathUtils";
import {
  Sparkles,
  Shield,
  Zap,
  Activity,
  Copy,
  Check,
  Download,
  Sliders,
  Scale,
  Waves,
  Eye,
  PieChart as PieChartIcon,
  Layers,
  CheckCircle2,
  BookmarkPlus,
} from "lucide-react";

interface PredictionVectorPortfolioProps {
  prediction: Prediction;
  history: DrawResult[];
  drawName: string;
  onAdoptVector?: (numbers: number[], label: string) => void;
}

const ANTIFRAGILE_CHANNELS: readonly AlgoKey[] = [
  AlgoKey.GAPS,
  AlgoKey.ISOLATION_ANOMALY,
  AlgoKey.MOMENTUM,
];
const HARMONIC_CHANNELS: readonly AlgoKey[] = [
  AlgoKey.SPECTRAL,
  AlgoKey.MARKOV,
  AlgoKey.INTER_MONTHLY_RESONANCE,
  AlgoKey.ECHO_STATE,
];

const BREAKDOWN_ALIASES: Partial<Record<AlgoKey, string>> = {
  [AlgoKey.GAPS]: "gaps",
};

const exactSplitProfile = (
  k: number,
  classSize: number,
  otherSize: number,
  draws: number
) => {
  const total = combinations(classSize + otherSize, draws);
  if (total <= 0) return null;
  const probability =
    (combinations(classSize, k) * combinations(otherSize, draws - k)) / total;
  let maxProbability = 0;
  const lower = Math.max(0, draws - otherSize);
  const upper = Math.min(draws, classSize);
  for (let i = lower; i <= upper; i++) {
    const p =
      (combinations(classSize, i) * combinations(otherSize, draws - i)) / total;
    if (p > maxProbability) maxProbability = p;
  }
  return { probability, isModal: Math.abs(probability - maxProbability) < 1e-12 };
};

export const PredictionVectorPortfolio: React.FC<
  PredictionVectorPortfolioProps
> = ({ prediction, history, drawName, onAdoptVector }) => {
  const { showToast } = useToast();
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [selectedVectorTab, setSelectedVectorTab] = useState<
    "primary" | "antifragile" | "harmonic"
  >("primary");
  const [inspectedNum, setInspectedNum] = useState<number | null>(null);
  const [showXRay, setShowXRay] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const rawWeights = useNexusStore((state) => state.globalWeights);
  const weights = useMemo<AlgoWeights>(
    () => ({ ...DEFAULT_ALGO_WEIGHTS, ...(rawWeights || {}) }),
    [rawWeights]
  );

  const weightedChannelMean = (
    bd: Record<string, number> | undefined,
    channels: readonly AlgoKey[]
  ): number | null => {
    if (!bd) return null;
    let acc = 0;
    let weightSum = 0;
    for (const key of channels) {
      const w = weights[key];
      if (!Number.isFinite(w) || w <= 0) continue;
      const alias = BREAKDOWN_ALIASES[key];
      const raw = Number(bd[key] ?? (alias ? bd[alias] : undefined) ?? NaN);
      if (!Number.isFinite(raw)) continue;
      acc += w * raw;
      weightSum += w;
    }
    return weightSum > 0 ? acc / weightSum : null;
  };

  const ALL_CHANNELS = useMemo(() => Object.values(AlgoKey), []);

  const breakdownMap = useMemo(
    () => (prediction.breakdown || {}) as Record<string, Record<string, number>>,
    [prediction.breakdown]
  );

  const aggregateScore = (
    nums: number[],
    channels: readonly AlgoKey[]
  ): number | null => {
    if (!nums || nums.length === 0) return null;
    let total = 0;
    let counted = 0;
    for (const num of nums) {
      const value = weightedChannelMean(
        breakdownMap[num] as Record<string, number> | undefined,
        channels
      );
      if (value === null) continue;
      total += value;
      counted++;
    }
    return counted > 0 ? total / counted : null;
  };

  const vectors = useMemo(() => {
    const primary = prediction.suggestedNumbers || [];
    const candidates = prediction.candidates || [];

    const scoredOutsiders = candidates
      .filter((n) => !primary.includes(n))
      .map((num) => ({
        num,
        score:
          weightedChannelMean(
            breakdownMap[num] as Record<string, number> | undefined,
            ANTIFRAGILE_CHANNELS
          ) ?? -Infinity,
      }))
      .sort((a, b) => b.score - a.score || a.num - b.num);

    const antifragile = [
      ...primary.slice(0, 2),
      ...scoredOutsiders.slice(0, 3).map((s) => s.num),
    ].sort((a, b) => a - b);

    const scoredHarmonic = candidates
      .filter((n) => !primary.slice(0, 3).includes(n))
      .map((num) => ({
        num,
        score:
          weightedChannelMean(
            breakdownMap[num] as Record<string, number> | undefined,
            HARMONIC_CHANNELS
          ) ?? -Infinity,
      }))
      .sort((a, b) => b.score - a.score || a.num - b.num);

    const harmonic = [
      ...primary.slice(2, 4),
      ...scoredHarmonic.slice(0, 3).map((s) => s.num),
    ].sort((a, b) => a - b);

    const primaryNumbers = primary;
    const antifragileNumbers = antifragile.length === 5 ? antifragile : primary;
    const harmonicNumbers = harmonic.length === 5 ? harmonic : primary;

    return {
      primary: {
        id: "primary" as const,
        title: "Vecteur Maximum a Posteriori (MAP)",
        subtitle: "Attracteur principal issu du consensus algorithmique global",
        badge: "Consensus Optimal",
        numbers: primaryNumbers,
        aggregateScore: aggregateScore(primaryNumbers, ALL_CHANNELS),
        engineConfidence: prediction.confidence,
        strategy: "Consensus Bayésien & Débruitage PCA",
      },
      antifragile: {
        id: "antifragile" as const,
        title: "Vecteur Anti-Fragile (Rupture Stochastique)",
        subtitle:
          "Exploration des saturations d'écarts et asymétries de phase",
        badge: "Asymétrie Écart",
        numbers: antifragileNumbers,
        aggregateScore: aggregateScore(antifragileNumbers, ALL_CHANNELS),
        channelScore: aggregateScore(antifragileNumbers, ANTIFRAGILE_CHANNELS),
        engineConfidence: null,
        strategy: "Convergence d'Outsiders & Résidus d'Isolation",
      },
      harmonic: {
        id: "harmonic" as const,
        title: "Vecteur Résonance Spectrale & Markov",
        subtitle: "Harmoniques de Fourier et matrices de transition d'état",
        badge: "Cyclicité Spectrale",
        numbers: harmonicNumbers,
        aggregateScore: aggregateScore(harmonicNumbers, ALL_CHANNELS),
        channelScore: aggregateScore(harmonicNumbers, HARMONIC_CHANNELS),
        engineConfidence: null,
        strategy: "Décomposition FFT & Résonance Inter-Mensuelle",
      },
    };
  }, [prediction, weights, ALL_CHANNELS]);

  const activeVector = vectors[selectedVectorTab];

  const vectorMetrics = useMemo(() => {
    const nums = activeVector.numbers || [];
    if (nums.length === 0) return null;

    let poolSize = 0;
    for (const draw of history) {
      for (const n of draw.gagnants || []) if (n > poolSize) poolSize = n;
    }
    for (const n of nums) if (n > poolSize) poolSize = n;
    for (const key of Object.keys(prediction.breakdown || {})) {
      const n = Number(key);
      if (Number.isFinite(n) && n > poolSize) poolSize = n;
    }
    if (poolSize <= 0) return null;

    const ticketSize = nums.length;
    const sum = nums.reduce((acc, n) => acc + n, 0);
    const theoreticalExpectedSum = (ticketSize * (poolSize + 1)) / 2;
    const sumDeviationPercent = (
      ((sum - theoreticalExpectedSum) / theoreticalExpectedSum) *
      100
    ).toFixed(1);

    const evenCount = nums.filter((n) => n % 2 === 0).length;
    const oddCount = ticketSize - evenCount;

    const midpoint = Math.ceil(poolSize / 2);
    const lowCount = nums.filter((n) => n <= midpoint).length;
    const highCount = ticketSize - lowCount;

    const evenPool = Math.floor(poolSize / 2);
    const parityProfile = exactSplitProfile(
      evenCount,
      evenPool,
      poolSize - evenPool,
      ticketSize
    );
    const rangeProfile = exactSplitProfile(
      lowCount,
      midpoint,
      poolSize - midpoint,
      ticketSize
    );

    const sorted = [...nums].sort((a, b) => a - b);
    let minGap = Number.POSITIVE_INFINITY;
    let totalInterGaps = 0;
    for (let i = 0; i < sorted.length - 1; i++) {
      const g = sorted[i + 1] - sorted[i];
      if (g < minGap) minGap = g;
      totalInterGaps += g;
    }
    const meanInterGap =
      sorted.length > 1
        ? (totalInterGaps / (sorted.length - 1)).toFixed(1)
        : null;

    const decadeCount = Math.ceil(poolSize / 10);
    const decadeBuckets = new Array(decadeCount).fill(0);
    nums.forEach((n) => {
      const idx = Math.min(decadeCount - 1, Math.floor((n - 1) / 10));
      decadeBuckets[idx]++;
    });
    let decEntropy = 0;
    decadeBuckets.forEach((c) => {
      if (c > 0) {
        const p = c / nums.length;
        decEntropy -= p * Math.log2(p);
      }
    });
    const maxDecEntropy = Math.log2(Math.min(nums.length, decadeCount));
    const normalizedEntropy =
      maxDecEntropy > 0 ? Math.round((decEntropy / maxDecEntropy) * 100) : null;

    return {
      poolSize,
      ticketSize,
      sum,
      theoreticalExpectedSum,
      sumDeviationPercent,
      evenCount,
      oddCount,
      lowCount,
      highCount,
      midpoint,
      parityProfile,
      rangeProfile,
      minGap: Number.isFinite(minGap) ? minGap : null,
      meanInterGap,
      normalizedEntropy,
    };
  }, [activeVector, history, prediction.breakdown]);

  const handleCopyVector = (nums: number[], index: number) => {
    audioEngine.play("click");
    const text = nums.join(" - ");
    navigator.clipboard.writeText(text);
    setCopiedIndex(index);
    showToast(`Ticket copié dans le presse-papier : ${text}`, "success");
    setTimeout(() => setCopiedIndex(null), 2000);
  };

  const handleSaveActiveVector = async () => {
    if (!activeVector.numbers.length) return;
    setIsSaving(true);
    try {
      audioEngine.play("success");
      await saveTicket({
        drawName,
        numbers: [...activeVector.numbers].sort((a, b) => a - b),
        strategy: `Portefeuille · ${activeVector.badge}`,
      });
      showToast(
        `Vecteur ${activeVector.badge} [${activeVector.numbers.join(" - ")}] enregistré au Portefeuille.`,
        "success"
      );
    } catch {
      showToast("Impossible d'enregistrer ce vecteur.", "error");
    } finally {
      setIsSaving(false);
    }
  };

  const handleExportJSON = () => {
    audioEngine.play("click");
    const exportData = {
      drawName,
      timestamp: new Date().toISOString(),
      predictionSummary: {
        confidence: prediction.confidence,
        realityAlignment: prediction.realityAlignment ?? null,
        strategy: prediction.analysis,
      },
      vectors: {
        primary: vectors.primary.numbers,
        antifragile: vectors.antifragile.numbers,
        harmonic: vectors.harmonic.numbers,
      },
      vectorAggregateScores: {
        primary: vectors.primary.aggregateScore,
        antifragile: vectors.antifragile.aggregateScore,
        harmonic: vectors.harmonic.aggregateScore,
      },
      vectorTopologicalMetrics: vectorMetrics,
      breakdown: prediction.breakdown,
    };

    const blob = new Blob([JSON.stringify(exportData, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nexus_prediction_portfolio_${drawName.toLowerCase().replace(/\s+/g, "_")}_${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast("Fiche Stratégique du Portefeuille exportée en JSON.", "success");
  };

  return (
    <section className="bg-slate-950/95 rounded-2xl p-6 sm:p-7 border border-slate-800 space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 border-b border-slate-800 pb-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-indigo-400 font-mono text-[10px] uppercase tracking-widest font-bold">
            <Layers className="size-3.5" />
            <span>Portefeuille Stratégique Multi-Vecteurs · {drawName}</span>
          </div>
          <h3 className="text-lg sm:text-xl font-black text-white uppercase tracking-tight">
            Décomposition Topologique & Couverture de Phase
          </h3>
          <p className="text-xs text-slate-400">
            Diversification du risque stochastique par formulation de vecteurs orthogonaux.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleSaveActiveVector}
            disabled={isSaving}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-mono font-bold uppercase tracking-wider transition-colors cursor-pointer disabled:opacity-50"
          >
            <BookmarkPlus className="size-3.5" />
            <span>{isSaving ? "Sauvegarde..." : "Sauver Ticket"}</span>
          </button>

          {onAdoptVector && (
            <button
              type="button"
              onClick={() => {
                audioEngine.play("success");
                onAdoptVector(activeVector.numbers, activeVector.badge);
              }}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 border border-indigo-400/50 text-white text-xs font-mono font-bold uppercase tracking-wider transition-colors cursor-pointer"
            >
              <CheckCircle2 className="size-3.5" />
              <span>Adopter ce Vecteur</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowXRay(!showXRay)}
            className={`flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-mono font-bold uppercase tracking-wider transition-colors cursor-pointer ${
              showXRay
                ? "bg-cyan-600/20 border-cyan-500/50 text-cyan-300"
                : "bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300"
            }`}
          >
            <Eye className="size-3.5" />
            <span>X-Ray</span>
          </button>

          <button
            type="button"
            onClick={() => handleCopyVector(activeVector.numbers, 99)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-200 text-xs font-mono font-bold transition-colors border border-slate-700 cursor-pointer"
          >
            {copiedIndex === 99 ? (
              <>
                <Check className="size-3.5 text-emerald-400" />
                <span className="text-emerald-400">Copié</span>
              </>
            ) : (
              <>
                <Copy className="size-3.5" />
                <span>Copier</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleExportJSON}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-cyan-300 text-xs font-mono font-bold transition-colors border border-slate-700 cursor-pointer"
          >
            <Download className="size-3.5" />
            <span className="hidden sm:inline">JSON</span>
          </button>
        </div>
      </div>

      {/* Sélecteur des 3 vecteurs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {(
          [
            {
              key: "primary",
              label: "Consensus Optimal (MAP)",
              icon: Sparkles,
              tag: "Rang 1",
            },
            {
              key: "antifragile",
              label: "Anti-Fragile (Outsiders)",
              icon: Shield,
              tag: "Exploration",
            },
            {
              key: "harmonic",
              label: "Résonance & Markov",
              icon: Waves,
              tag: "Cyclicité",
            },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const isSelected = selectedVectorTab === tab.key;
          const vec = vectors[tab.key];

          return (
            <button
              type="button"
              key={tab.key}
              onClick={() => {
                audioEngine.play("click");
                setSelectedVectorTab(tab.key);
              }}
              className={`flex flex-col p-4 rounded-xl border text-left transition-colors cursor-pointer ${
                isSelected
                  ? "bg-indigo-950/35 border-indigo-500/70"
                  : "bg-slate-900/70 border-slate-800 hover:border-slate-700"
              }`}
            >
              <div className="flex items-center justify-between w-full mb-2">
                <span
                  className={`flex items-center gap-1.5 text-xs font-black uppercase tracking-wider ${
                    isSelected ? "text-indigo-300" : "text-slate-300"
                  }`}
                >
                  <Icon className="size-4 text-indigo-400" />
                  <span>{tab.label}</span>
                </span>
                <span className="text-[10px] font-mono text-slate-400 uppercase">
                  {tab.tag}
                </span>
              </div>
              <div className="flex items-center gap-2 mt-auto font-mono text-xs tabular-nums">
                <span className="text-slate-400">Score agrégé :</span>
                <span className="font-bold text-white">
                  {vec.aggregateScore === null
                    ? "n/d"
                    : `${vec.aggregateScore.toFixed(1)}/100`}
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Contenu du Vecteur Actif */}
      <AnimatePresence mode="wait">
        <motion.div
          key={selectedVectorTab}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.18 }}
          className="bg-slate-900/80 rounded-xl p-5 sm:p-6 border border-slate-800 space-y-6"
        >
          <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
            <div className="space-y-1">
              <h4 className="text-base font-black text-white">
                {activeVector.title}
              </h4>
              <p className="text-xs text-slate-400">{activeVector.subtitle}</p>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-[11px] font-mono text-slate-400 tabular-nums">
                <span>
                  Score agrégé :{" "}
                  <strong className="text-white">
                    {activeVector.aggregateScore === null
                      ? "n/d"
                      : activeVector.aggregateScore.toFixed(1)}
                  </strong>
                </span>
                {"channelScore" in activeVector && (
                  <span>
                    Score stratégie :{" "}
                    <strong className="text-cyan-300">
                      {activeVector.channelScore === null
                        ? "n/d"
                        : activeVector.channelScore.toFixed(1)}
                    </strong>
                  </span>
                )}
                {activeVector.engineConfidence !== null && (
                  <span>
                    Confiance moteur :{" "}
                    <strong className="text-indigo-300">
                      {activeVector.engineConfidence}%
                    </strong>
                  </span>
                )}
              </div>
            </div>
            <div className="text-[11px] font-mono text-slate-300">
              Stratégie :{" "}
              <span className="text-indigo-400 font-bold">
                {activeVector.strategy}
              </span>
            </div>
          </div>

          {/* Boules */}
          <div className="flex flex-wrap gap-4 md:gap-6 justify-center items-center py-3">
            {activeVector.numbers.map((num, i) => (
              <motion.button
                type="button"
                key={`${selectedVectorTab}-${num}`}
                initial={{ scale: 0.85, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ delay: i * 0.04 }}
                onClick={() => {
                  audioEngine.play("click");
                  setInspectedNum(inspectedNum === num ? null : num);
                }}
                className="cursor-pointer group flex flex-col items-center gap-1.5"
              >
                <NumberBall
                  number={num}
                  size="lg"
                  isAttractor={selectedVectorTab === "primary"}
                />
                <span className="text-[9px] font-mono font-bold text-slate-400 group-hover:text-cyan-400 transition-colors">
                  {inspectedNum === num ? "Masquer" : "Détails"}
                </span>
              </motion.button>
            ))}
          </div>

          {showXRay && (
            <TicketXRay
              numbers={activeVector.numbers}
              score={
                activeVector.engineConfidence ??
                Math.round(activeVector.aggregateScore ?? 50)
              }
              showTitle={true}
            />
          )}

          {inspectedNum && prediction.breakdown?.[inspectedNum] && (
            <div className="bg-slate-950 rounded-xl p-4 border border-indigo-500/40 space-y-3">
              <div className="flex justify-between items-center">
                <span className="text-xs font-mono font-bold text-white">
                  Attribution Algorithmique · Boule #{inspectedNum}
                </span>
                <button
                  type="button"
                  onClick={() => setInspectedNum(null)}
                  className="text-xs font-mono text-slate-400 hover:text-white cursor-pointer"
                >
                  Fermer
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                {Object.entries(prediction.breakdown[inspectedNum])
                  .sort((a, b) => b[1] - a[1])
                  .slice(0, 8)
                  .map(([algo, score]) => (
                    <div
                      key={algo}
                      className="bg-slate-900 p-2.5 rounded-lg border border-slate-800"
                    >
                      <div className="text-[10px] font-mono text-slate-400 uppercase truncate">
                        {algo.replace(/_/g, " ")}
                      </div>
                      <div className="text-xs font-mono font-black text-indigo-400 tabular-nums mt-0.5">
                        {Number(score).toFixed(1)}%
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {vectorMetrics && (
            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-3 pt-2">
              <div className="bg-slate-950 p-3.5 rounded-xl border border-slate-800 space-y-1">
                <div className="text-[10px] font-mono font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                  <Scale className="size-3 text-indigo-400" /> Somme Ticket
                </div>
                <div className="flex items-baseline gap-2 font-mono tabular-nums">
                  <span className="text-lg font-black text-white">
                    {vectorMetrics.sum}
                  </span>
                  <span className="text-[10px] text-slate-400">
                    (
                    {Number(vectorMetrics.sumDeviationPercent) > 0
                      ? `+${vectorMetrics.sumDeviationPercent}`
                      : vectorMetrics.sumDeviationPercent}
                    %)
                  </span>
                </div>
                <div className="text-[10px] text-slate-500 font-mono">
                  E[S] = {vectorMetrics.theoreticalExpectedSum}
                </div>
              </div>

              <div className="bg-slate-950 p-3.5 rounded-xl border border-slate-800 space-y-1">
                <div className="text-[10px] font-mono font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                  <Sliders className="size-3 text-emerald-400" /> Parité
                </div>
                <div className="text-lg font-black font-mono text-white tabular-nums">
                  {vectorMetrics.evenCount}P / {vectorMetrics.oddCount}I
                </div>
                <div className="text-[10px] text-slate-500 font-mono">
                  {vectorMetrics.parityProfile === null
                    ? "n/d"
                    : `P=${(vectorMetrics.parityProfile.probability * 100).toFixed(1)}%${
                        vectorMetrics.parityProfile.isModal ? " (modal)" : ""
                      }`}
                </div>
              </div>

              <div className="bg-slate-950 p-3.5 rounded-xl border border-slate-800 space-y-1">
                <div className="text-[10px] font-mono font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                  <Activity className="size-3 text-cyan-400" /> Bas / Haut
                </div>
                <div className="text-lg font-black font-mono text-white tabular-nums">
                  {vectorMetrics.lowCount}B / {vectorMetrics.highCount}H
                </div>
                <div className="text-[10px] text-slate-500 font-mono">
                  [1-{vectorMetrics.midpoint}] · [
                  {vectorMetrics.midpoint + 1}-{vectorMetrics.poolSize}]
                </div>
              </div>

              <div className="bg-slate-950 p-3.5 rounded-xl border border-slate-800 space-y-1">
                <div className="text-[10px] font-mono font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                  <Zap className="size-3 text-amber-400" /> Dispersion Δ
                </div>
                <div className="text-lg font-black font-mono text-white tabular-nums">
                  Δ {vectorMetrics.meanInterGap ?? "n/d"}
                </div>
                <div className="text-[10px] text-slate-500 font-mono">
                  Écart min :{" "}
                  {vectorMetrics.minGap === null
                    ? "n/d"
                    : `${vectorMetrics.minGap}`}
                </div>
              </div>

              <div className="bg-slate-950 p-3.5 rounded-xl border border-slate-800 space-y-1">
                <div className="text-[10px] font-mono font-bold text-slate-400 uppercase tracking-wider flex items-center gap-1">
                  <PieChartIcon className="size-3 text-cyan-400" /> Entropie 10z
                </div>
                <div className="text-lg font-black font-mono text-white tabular-nums">
                  {vectorMetrics.normalizedEntropy === null
                    ? "n/d"
                    : `${vectorMetrics.normalizedEntropy}%`}
                </div>
                <div className="text-[10px] text-slate-500 font-mono">
                  Couverture dizaines
                </div>
              </div>
            </div>
          )}
        </motion.div>
      </AnimatePresence>
    </section>
  );
};

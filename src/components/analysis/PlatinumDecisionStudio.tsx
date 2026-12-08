import React, { useState, useMemo, useEffect } from "react";
import {
  Scale,
  Sliders,
  DollarSign,
  Copy,
  Check,
  Save,
  ShieldCheck,
  FileText,
  Clock,
  Flame,
  Compass,
  Target,
  Activity,
} from "lucide-react";
import { NumberBall } from "../NumberBall";
import { PlatinumResult } from "../../types";
import { LOTO_PAYOUTS } from "../../config/engine";
import { ALL_DRAWS, DRAW_SCHEDULE } from "../../config/networks";
import { saveTicket, getBankroll } from "../../services/userPreferencesService";
import {
  recordBetExpense,
  computeDailySpendingMetrics,
  DailySpendingMetrics,
} from "../../services/bankrollBudgetService";
import { useToast } from "../ui/Toast";
import { audioEngine } from "../../utils/audioEngine";
import {
  LonaciReceiptData,
  LonaciDrawBurstItem,
  generateReceiptSecurityHash,
  generateLonaciTicketReference,
} from "../../services/lonaciReceiptPdfService";
import { LonaciReceiptModal } from "./LonaciReceiptModal";
import { computeHypergeometricNullProbability } from "../KellyCalculator";

interface PlatinumDecisionStudioProps {
  result: PlatinumResult;
  drawName: string;
  selectedScenarioId?: string | null;
  targetScenarioId?: string | null;
  onSelectScenarioId?: (id: string) => void;
  onActivateMorphedTicket?: (
    numbers: number[],
    dominantName: string,
    alpha: number
  ) => Promise<void>;
  activeStoreNumbers?: number[] | null;
}

export type BurstStrategyType = "EQUAL" | "DECAY" | "MARTINGALE";

export const PlatinumDecisionStudio: React.FC<PlatinumDecisionStudioProps> = ({
  result,
  drawName,
  selectedScenarioId,
  targetScenarioId,
  onSelectScenarioId,
  onActivateMorphedTicket,
  activeStoreNumbers,
}) => {
  const { showToast } = useToast();

  // 1. Morphing State synchronized with parent scenarios and selection
  const scenarios = result.scenarios;
  const [sourceId, setSourceId] = useState<string>(
    selectedScenarioId || scenarios[0]?.id || ""
  );
  const [targetId, setTargetId] = useState<string>(
    targetScenarioId ||
      scenarios.find((s) => s.id !== (selectedScenarioId || scenarios[0]?.id))
        ?.id ||
      scenarios[1]?.id ||
      scenarios[0]?.id ||
      ""
  );
  const [morphAlpha, setMorphAlpha] = useState<number>(0.5);

  useEffect(() => {
    if (scenarios.length === 0) return;
    const validIds = new Set(scenarios.map((s) => s.id));
    if (selectedScenarioId && validIds.has(selectedScenarioId)) {
      setSourceId(selectedScenarioId);
      if (
        targetScenarioId &&
        validIds.has(targetScenarioId) &&
        targetScenarioId !== selectedScenarioId
      ) {
        setTargetId(targetScenarioId);
      } else if (targetId === selectedScenarioId || !validIds.has(targetId)) {
        const alt = scenarios.find((s) => s.id !== selectedScenarioId);
        if (alt) setTargetId(alt.id);
      }
    } else if (!validIds.has(sourceId)) {
      setSourceId(scenarios[0].id);
    }
    if (!validIds.has(targetId)) {
      const alt = scenarios.find((s) => s.id !== sourceId) || scenarios[0];
      setTargetId(alt.id);
    }
  }, [scenarios, selectedScenarioId, targetScenarioId]);

  // 2. Mode Rafale Multi-Tirages State
  const [playMode, setPlayMode] = useState<"SINGLE" | "BURST">("SINGLE");
  const [burstStrategy, setBurstStrategy] = useState<BurstStrategyType>("EQUAL");

  const defaultBurstDraws = useMemo(() => {
    let currentDay = "Lundi";
    for (const [day, slots] of Object.entries(DRAW_SCHEDULE)) {
      if (
        Object.values(slots).some(
          (name) => name.toLowerCase() === drawName.toLowerCase()
        )
      ) {
        currentDay = day;
        break;
      }
    }
    const daySlots = DRAW_SCHEDULE[currentDay] || DRAW_SCHEDULE["Lundi"];
    return Object.entries(daySlots).map(([time, name]) => ({
      name,
      time,
      day: currentDay,
    }));
  }, [drawName]);

  const [selectedBurstDraws, setSelectedBurstDraws] = useState<
    Array<{ name: string; time: string; day?: string }>
  >(defaultBurstDraws);

  useEffect(() => {
    setSelectedBurstDraws(defaultBurstDraws);
  }, [defaultBurstDraws]);

  // 3. Kelly, Bankroll réel & Budget Damping State
  const [bankroll, setBankroll] = useState<number>(() => getBankroll());
  const [dailyMetrics, setDailyMetrics] = useState<DailySpendingMetrics>(() =>
    computeDailySpendingMetrics()
  );
  const [applyBudgetDamping, setApplyBudgetDamping] = useState<boolean>(true);
  const [betType, setBetType] = useState<string>("2N");
  const [gameMode, setGameMode] = useState<
    "STANDARD" | "DOUBLE_CHANCE" | "DOUBLE_CHANCE_MACHINE"
  >("STANDARD");
  const [copied, setCopied] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [isActivating, setIsActivating] = useState<boolean>(false);

  // Sync bankroll & daily spending metrics cleanly
  useEffect(() => {
    const syncBudget = () => {
      setBankroll(getBankroll());
      setDailyMetrics(computeDailySpendingMetrics());
    };
    syncBudget();
    if (typeof window !== "undefined") {
      window.addEventListener("BANKROLL_BUDGET_UPDATED", syncBudget);
      return () =>
        window.removeEventListener("BANKROLL_BUDGET_UPDATED", syncBudget);
    }
    return undefined;
  }, []);

  // 4. Modal Bordereau LONACI State
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState<boolean>(false);
  const [receiptModalData, setReceiptModalData] =
    useState<LonaciReceiptData | null>(null);

  const scenarioA = useMemo(
    () => scenarios.find((s) => s.id === sourceId) || scenarios[0],
    [scenarios, sourceId]
  );
  const scenarioB = useMemo(
    () => scenarios.find((s) => s.id === targetId) || scenarios[1] || scenarios[0],
    [scenarios, targetId]
  );

  // Calcul du Morphing Continu pondéré par l'énergie réelle consensusVector[n]
  const morphedResult = useMemo(() => {
    if (!scenarioA || !scenarioB) return null;
    const boundedAlpha = Math.max(0, Math.min(1, morphAlpha));
    const scoreMap = new Map<number, number>();
    const setA = new Set(scenarioA.numbers);
    const setB = new Set(scenarioB.numbers);
    const sharedAnchors = scenarioA.numbers.filter((n) => setB.has(n));

    const latentWeight = (n: number) => {
      const vecScore = result.consensusVector[n] ?? 50;
      return 0.5 + Math.max(0, Math.min(100, vecScore)) / 200.0;
    };

    scenarioA.numbers.forEach((n) => {
      scoreMap.set(
        n,
        (scoreMap.get(n) || 0) + (1.0 - boundedAlpha) * latentWeight(n)
      );
    });

    scenarioB.numbers.forEach((n) => {
      scoreMap.set(n, (scoreMap.get(n) || 0) + boundedAlpha * latentWeight(n));
    });

    const sorted = Array.from(scoreMap.entries())
      .sort(
        (a, b) =>
          b[1] - a[1] ||
          (result.consensusVector[b[0]] ?? 0) -
            (result.consensusVector[a[0]] ?? 0) ||
          a[0] - b[0]
      )
      .map(([num]) => num);

    const ticket = sorted.slice(0, 5).sort((a, b) => a - b);
    const relativeIndex = Math.round(
      (1 - boundedAlpha) * scenarioA.relativeIndex +
        boundedAlpha * scenarioB.relativeIndex
    );
    const dominantName =
      boundedAlpha <= 0.05
        ? scenarioA.name
        : boundedAlpha >= 0.95
        ? scenarioB.name
        : `Mix ${((1 - boundedAlpha) * 100).toFixed(0)}% ${scenarioA.name} + ${(
            boundedAlpha * 100
          ).toFixed(0)}% ${scenarioB.name}`;

    // Structural summary of morphed ticket
    const sum = ticket.reduce((acc, n) => acc + n, 0);
    const evenCount = ticket.filter((n) => (n & 1) === 0).length;
    const amplitude =
      ticket.length > 1 ? ticket[ticket.length - 1] - ticket[0] : 0;

    return {
      ticket,
      relativeIndex,
      dominantName,
      sharedAnchors,
      inA: ticket.filter((n) => setA.has(n)).length,
      inB: ticket.filter((n) => setB.has(n)).length,
      sum,
      evenCount,
      oddCount: ticket.length - evenCount,
      amplitude,
    };
  }, [scenarioA, scenarioB, morphAlpha, result.consensusVector]);

  // Kelly Optimal Allocation + Budget Risk Damping
  const kellyMetrics = useMemo(() => {
    const portfolioKelly = result.markowitzPortfolio?.globalKellyLeverage ?? 0.0;
    const hasProvenEdge = result.markowitzPortfolio?.hasProvenEdge ?? false;
    const damping = applyBudgetDamping ? dailyMetrics.kellyFractionDamping : 1.0;
    const rawOptimal = hasProvenEdge
      ? Math.min(0.20, Math.max(0.0, portfolioKelly))
      : 0.0;
    const optimalFraction = rawOptimal * damping;
    const recommendedStake =
      optimalFraction > 0
        ? Math.max(100, Math.round((bankroll * optimalFraction) / 100) * 100)
        : 0;

    const payoutTable = LOTO_PAYOUTS[gameMode];
    let odds = 240;
    let label = "2 Numéros";

    if (betType in payoutTable.SIMPLE) {
      const p = payoutTable.SIMPLE[betType as keyof typeof payoutTable.SIMPLE];
      odds = p.odds;
      label = p.label;
    } else if (betType in payoutTable.TURBO) {
      const p = payoutTable.TURBO[betType as keyof typeof payoutTable.TURBO];
      odds = p.odds;
      label = p.label;
    }

    const kOrder =
      betType === "1N"
        ? 1
        : betType === "3N" || betType === "T3"
        ? 3
        : betType === "4N"
        ? 4
        : betType === "5N"
        ? 5
        : 2;
    const potentialGain = recommendedStake * odds;
    const nullProb = computeHypergeometricNullProbability(kOrder);
    const nullEvRatio = odds * nullProb - 1.0;
    const expectedValue = potentialGain * nullProb - recommendedStake;

    return {
      optimalFraction,
      rawOptimal,
      dampingApplied: damping,
      recommendedStake,
      odds,
      label,
      potentialGain,
      nullProb,
      nullEvPct: Number((nullEvRatio * 100).toFixed(1)),
      expectedValue,
      hasProvenEdge,
    };
  }, [
    bankroll,
    betType,
    gameMode,
    result.markowitzPortfolio,
    applyBudgetDamping,
    dailyMetrics.kellyFractionDamping,
  ]);

  // Modélisation Mathématique de la Rafale Multi-Tirages
  const burstCalculations = useMemo(() => {
    const drawsCount = Math.max(1, selectedBurstDraws.length);
    const totalBurstBudget = kellyMetrics.hasProvenEdge
      ? Math.max(
          100 * drawsCount,
          Math.round((bankroll * kellyMetrics.optimalFraction) / 100) * 100
        )
      : 0;

    let entropy = 0.65;
    const allocs = result.markowitzPortfolio?.allocations;
    if (allocs && allocs.length > 1) {
      let ent = 0.0;
      for (const a of allocs) {
        if (a.markowitzWeight > 0) {
          ent -= a.markowitzWeight * Math.log2(a.markowitzWeight);
        }
      }
      const maxEnt = Math.log2(allocs.length);
      if (maxEnt > 0) {
        entropy = Math.max(0.1, Math.min(0.99, ent / maxEnt));
      }
    }

    const items: LonaciDrawBurstItem[] = [];
    let sumWeights = 0.0;
    const weights: number[] = [];

    if (burstStrategy === "EQUAL") {
      for (let i = 0; i < drawsCount; i++) {
        weights.push(1.0 / drawsCount);
      }
    } else if (burstStrategy === "DECAY") {
      const lambda = 0.2 + 0.6 * entropy;
      for (let i = 0; i < drawsCount; i++) {
        const w = Math.exp(-lambda * i);
        weights.push(w);
        sumWeights += w;
      }
      for (let i = 0; i < drawsCount; i++) {
        weights[i] /= sumWeights;
      }
    } else {
      let cumLoss = 0;
      const baseStake =
        totalBurstBudget > 0
          ? Math.max(
              100,
              Math.round(totalBurstBudget / (drawsCount * 1.8) / 100) * 100
            )
          : 0;
      const ceiling = Math.round(bankroll * 0.15);

      for (let i = 0; i < drawsCount; i++) {
        if (i === 0) {
          weights.push(baseStake);
          cumLoss += baseStake;
        } else {
          const needed = (cumLoss + baseStake) / Math.max(1, kellyMetrics.odds - 1);
          const stake =
            baseStake > 0
              ? Math.min(
                  ceiling,
                  Math.max(baseStake, Math.round(needed / 100) * 100)
                )
              : 0;
          weights.push(stake);
          cumLoss += stake;
        }
      }
    }

    let totalStakeSum = 0;
    let maxPotentialWin = 0;

    for (let i = 0; i < drawsCount; i++) {
      const draw = selectedBurstDraws[i];
      let stake = 0;
      if (burstStrategy === "MARTINGALE") {
        stake = weights[i];
      } else {
        stake =
          totalBurstBudget > 0
            ? Math.max(100, Math.round((totalBurstBudget * weights[i]) / 100) * 100)
            : 0;
      }
      const potentialWin = stake * kellyMetrics.odds;
      totalStakeSum += stake;
      if (potentialWin > maxPotentialWin) {
        maxPotentialWin = potentialWin;
      }

      items.push({
        name: draw.name,
        time: draw.time,
        day: draw.day,
        stake,
        potentialWin,
      });
    }

    return {
      items,
      totalStake: totalStakeSum,
      maxPotentialWin,
      drawsCount,
      averageStake: Math.round(totalStakeSum / drawsCount),
    };
  }, [
    selectedBurstDraws,
    bankroll,
    kellyMetrics.optimalFraction,
    kellyMetrics.odds,
    kellyMetrics.hasProvenEdge,
    burstStrategy,
    result.markowitzPortfolio,
  ]);

  const activeTicketNumbers = morphedResult?.ticket || scenarioA?.numbers || [];

  const isMorphedActiveInStore = useMemo(() => {
    if (!activeStoreNumbers || activeStoreNumbers.length !== activeTicketNumbers.length)
      return false;
    const setA = new Set(activeStoreNumbers);
    return activeTicketNumbers.every((n) => setA.has(n));
  }, [activeStoreNumbers, activeTicketNumbers]);

  const handleCopyTicket = () => {
    audioEngine.play("click");
    const text = activeTicketNumbers.join(" - ");
    navigator.clipboard.writeText(text);
    setCopied(true);
    showToast(`Ticket copié : ${text}`, "success");
    setTimeout(() => setCopied(false), 2500);
  };

  const handleActivateComposed = async () => {
    if (!onActivateMorphedTicket || activeTicketNumbers.length !== 5) return;
    setIsActivating(true);
    audioEngine.play("click");
    try {
      await onActivateMorphedTicket(
        activeTicketNumbers,
        morphedResult?.dominantName || "Morphing Hybride",
        morphAlpha
      );
      audioEngine.play("success");
    } catch (e) {
      audioEngine.play("error");
      showToast("Erreur lors de la promotion du ticket composé.", "error");
    } finally {
      setIsActivating(false);
    }
  };

  const handleAdoptTicket = async () => {
    try {
      setIsSaving(true);
      audioEngine.play("click");

      if (playMode === "SINGLE") {
        await saveTicket({
          numbers: activeTicketNumbers,
          strategy: `Platinum Studio : ${morphedResult?.dominantName || "Hybride"} (α=${morphAlpha.toFixed(2)}) | Kelly: ${kellyMetrics.recommendedStake} FCFA`,
          drawName,
        });
        showToast(`Ticket adopté pour ${drawName} !`, "success");
      } else {
        for (const item of burstCalculations.items) {
          await saveTicket({
            numbers: activeTicketNumbers,
            strategy: `Rafale LONACI (${burstStrategy}) : ${item.name} (${item.time}) | Mise: ${item.stake} FCFA`,
            drawName: item.name,
          });
        }
        showToast(
          `Rafale de ${burstCalculations.items.length} tirages adoptée avec succès !`,
          "success"
        );
      }
      setBankroll(getBankroll());
      setDailyMetrics(computeDailySpendingMetrics());
      audioEngine.play("success");
    } catch (e) {
      console.error(e);
      showToast("Erreur lors de l'adoption du ticket", "error");
    } finally {
      setIsSaving(false);
    }
  };

  const handleRecordExpense = async () => {
    try {
      audioEngine.play("click");
      if (!kellyMetrics.hasProvenEdge || kellyMetrics.recommendedStake === 0) {
        showToast(
          "Simulation théorique : Aucune mise d'argent enregistrée car E[R] ≤ 0 (Critère de Kelly = 0%).",
          "info"
        );
        return;
      }
      if (playMode === "SINGLE") {
        recordBetExpense({
          amount: kellyMetrics.recommendedStake,
          drawName,
          betType,
          gameMode,
          numbers: activeTicketNumbers,
          potentialWin: kellyMetrics.potentialGain,
        });
        showToast(
          `Mise de ${kellyMetrics.recommendedStake.toLocaleString()} FCFA enregistrée.`,
          "success"
        );
      } else {
        for (const item of burstCalculations.items) {
          recordBetExpense({
            amount: item.stake,
            drawName: item.name,
            betType,
            gameMode,
            numbers: activeTicketNumbers,
            potentialWin: item.potentialWin,
          });
        }
        showToast(
          `Rafale de ${burstCalculations.items.length} tirages (${burstCalculations.totalStake.toLocaleString()} FCFA) enregistrée.`,
          "success"
        );
      }
      setBankroll(getBankroll());
      setDailyMetrics(computeDailySpendingMetrics());
      audioEngine.play("success");
    } catch {
      showToast("Erreur d'enregistrement", "error");
    }
  };

  const handleOpenReceiptModal = async () => {
    audioEngine.play("click");
    const timestamp = Date.now();
    const d = new Date(timestamp);
    const dateFormatted = `${String(d.getDate()).padStart(2, "0")}/${String(
      d.getMonth() + 1
    ).padStart(2, "0")}/${d.getFullYear()} à ${String(d.getHours()).padStart(
      2,
      "0"
    )}:${String(d.getMinutes()).padStart(2, "0")}`;

    const isBurst = playMode === "BURST";
    const targetDrawNames = isBurst
      ? burstCalculations.items.map((i) => `${i.name} (${i.time})`)
      : [`${drawName}`];

    const ticketId = generateLonaciTicketReference(drawName, timestamp);
    const terminalId = "LONACI-ABJ-TRM-8492";

    const payload: LonaciReceiptData = {
      ticketId,
      terminalId,
      timestamp,
      date: dateFormatted,
      drawNames: targetDrawNames,
      burstItems: isBurst ? burstCalculations.items : undefined,
      gameMode,
      betType,
      betTypeLabel: kellyMetrics.label,
      numbers: activeTicketNumbers,
      odds: kellyMetrics.odds,
      stakePerDraw: isBurst
        ? burstCalculations.averageStake
        : kellyMetrics.recommendedStake,
      totalStake: isBurst
        ? burstCalculations.totalStake
        : kellyMetrics.recommendedStake,
      potentialWin: isBurst
        ? burstCalculations.maxPotentialWin
        : kellyMetrics.potentialGain,
      burstStrategy: isBurst
        ? `Rafale Multi-Tirages (${burstStrategy})`
        : "Tirage Unique",
      dominantStrategy: morphedResult?.dominantName || "Platinum Hybride",
      densityIndex: morphedResult?.relativeIndex || 75,
    };

    const hash = await generateReceiptSecurityHash(payload);
    payload.securityHash = hash;

    setReceiptModalData(payload);
    setIsReceiptModalOpen(true);
  };

  const toggleBurstDraw = (draw: { name: string; time: string; day?: string }) => {
    audioEngine.play("click");
    setSelectedBurstDraws((prev) => {
      const exists = prev.some((d) => d.name === draw.name);
      if (exists) {
        if (prev.length <= 1) {
          showToast("Au moins 1 tirage requis dans la rafale.", "warning");
          return prev;
        }
        return prev.filter((d) => d.name !== draw.name);
      }
      return [...prev, draw];
    });
  };

  const applyPreset = (presetType: "DAY" | "PRIMETIME" | "WEEKLY_HEBDO") => {
    audioEngine.play("click");
    if (presetType === "DAY") {
      setSelectedBurstDraws(defaultBurstDraws);
      showToast(
        `Rafale Journée Complète appliquée (${defaultBurstDraws.length} tirages)`,
        "info"
      );
    } else if (presetType === "PRIMETIME") {
      const prime = defaultBurstDraws.filter(
        (d) => d.time === "13:00" || d.time === "19:55"
      );
      setSelectedBurstDraws(
        prime.length > 0 ? prime : defaultBurstDraws.slice(0, 2)
      );
      showToast("Rafale Prime Time appliquée (13:00 & 19:55)", "info");
    } else {
      const hebdo = [
        { name: "Monday Special", time: "19:55", day: "Lundi" },
        { name: "Lucky Tuesday", time: "19:55", day: "Mardi" },
        { name: "Midweek", time: "19:55", day: "Mercredi" },
        { name: "Fortune Thursday", time: "19:55", day: "Jeudi" },
        { name: "Friday Bonanza", time: "19:55", day: "Vendredi" },
        { name: "National", time: "19:55", day: "Samedi" },
      ];
      setSelectedBurstDraws(hebdo);
      showToast(
        "Rafale Réseau Hebdomadaire appliquée (6 tirages 19:55)",
        "info"
      );
    }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      {/* 1. EN-TÊTE STUDIO & TICKET COMPOSÉ */}
      <div className="bg-slate-950 border border-slate-800 rounded-xl p-5 sm:p-6">
        <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 border-b border-slate-800 pb-4">
          <div>
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <Scale size={14} className="text-indigo-400" />
              <span className="font-semibold text-slate-200">
                Studio Décisionnel &amp; Allocation
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{drawName}</span>
            </div>
            <h3 className="text-lg font-bold text-white mt-1">
              Morphing Continu par Énergie Latente, Rafale &amp; Bordereau
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Interpolation différentiable pondérée par le vecteur de consensus,
              promotion en prédiction active et dimensionnement Kelly réel.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onActivateMorphedTicket && (
              <button
                onClick={handleActivateComposed}
                disabled={isActivating}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer border ${
                  isMorphedActiveInStore
                    ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                    : "bg-cyan-600/20 hover:bg-cyan-600/30 border-cyan-500/40 text-cyan-200"
                }`}
              >
                <Target size={13} />
                <span>
                  {isMorphedActiveInStore
                    ? "Prédiction Active"
                    : "Définir en Prédiction Active"}
                </span>
              </button>
            )}

            <button
              onClick={handleOpenReceiptModal}
              className="px-3.5 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold rounded-lg text-xs transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileText size={13} />
              <span>Bordereau PDF</span>
            </button>

            <button
              onClick={handleCopyTicket}
              className="px-3 py-2 bg-slate-900 hover:bg-slate-800 text-slate-200 border border-slate-700 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copied ? (
                <Check size={13} className="text-emerald-400" />
              ) : (
                <Copy size={13} />
              )}
              <span>{copied ? "Copié" : "Copier"}</span>
            </button>

            <button
              onClick={handleAdoptTicket}
              disabled={isSaving}
              className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Save size={13} />
              <span>
                {playMode === "BURST"
                  ? `Adopter Rafale (${burstCalculations.drawsCount})`
                  : "Sauvegarder Ticket"}
              </span>
            </button>
          </div>
        </div>

        {/* Visualisation du Ticket Composé + Métriques Structurelles */}
        <div className="pt-5 flex flex-col items-center justify-center space-y-4">
          <div className="text-center text-xs text-slate-400 font-mono tabular-nums">
            <span className="text-slate-300 font-semibold">
              {morphedResult?.dominantName}
            </span>
            <span className="mx-2 text-slate-600">·</span>
            <span>α = {(morphAlpha * 100).toFixed(0)}%</span>
            {morphedResult && (
              <>
                <span className="mx-2 text-slate-600">·</span>
                <span>
                  Ancres communes : {morphedResult.sharedAnchors.length}/5
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap gap-3 sm:gap-4 justify-center items-center py-1">
            {activeTicketNumbers.map((num) => (
              <div key={num} className="flex flex-col items-center gap-1">
                <NumberBall number={num} size="lg" isAttractor />
                <span className="text-[10px] font-mono tabular-nums text-slate-400">
                  {Math.round(result.consensusVector[num] ?? 0)} pts
                </span>
              </div>
            ))}
          </div>

          {morphedResult && (
            <div className="flex flex-wrap items-center justify-center gap-4 text-xs font-mono tabular-nums text-slate-400 pt-1">
              <span>
                Densité{" "}
                <strong className="text-emerald-400">
                  {morphedResult.relativeIndex}/100
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Somme <strong className="text-slate-200">{morphedResult.sum}</strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Parité{" "}
                <strong className="text-slate-200">
                  {morphedResult.evenCount}P / {morphedResult.oddCount}I
                </strong>
              </span>
              <span aria-hidden="true">·</span>
              <span>
                Amplitude{" "}
                <strong className="text-slate-200">{morphedResult.amplitude}</strong>
              </span>
            </div>
          )}
        </div>
      </div>

      {/* 2. SÉLECTEUR TIRAGE UNIQUE vs RAFALE MULTI-TIRAGES */}
      <div className="bg-slate-900 p-1 rounded-lg border border-slate-800 flex items-center gap-1 max-w-md mx-auto">
        <button
          onClick={() => {
            audioEngine.play("click");
            setPlayMode("SINGLE");
          }}
          className={`flex-1 py-2 px-3 rounded-md text-xs font-semibold transition-colors cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap ${
            playMode === "SINGLE"
              ? "bg-indigo-600 text-white"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          <Compass size={14} />
          <span>Tirage Unique ({drawName})</span>
        </button>

        <button
          onClick={() => {
            audioEngine.play("click");
            setPlayMode("BURST");
          }}
          className={`flex-1 py-2 px-3 rounded-md text-xs font-semibold transition-colors cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap ${
            playMode === "BURST"
              ? "bg-amber-500 text-slate-950"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          <Flame size={14} />
          <span>Mode Rafale ({selectedBurstDraws.length})</span>
        </button>
      </div>

      {/* SECTION RAFALE MULTI-TIRAGES */}
      {playMode === "BURST" && (
        <div className="bg-slate-950 border border-amber-500/30 rounded-xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 border-b border-slate-800 pb-4">
            <div>
              <div className="flex items-center gap-2 text-amber-400 text-xs font-semibold">
                <Flame size={14} />
                <span>Séquenceur Rafale Multi-Tirages LONACI</span>
              </div>
              <p className="text-xs text-slate-400 mt-1">
                Répartition fractionnaire continue sur les tirages programmés
                avec plafond anti-ruine.
              </p>
            </div>

            <div className="flex items-center gap-1.5">
              <span className="text-xs text-slate-500 mr-1">Préréglages :</span>
              <button
                onClick={() => applyPreset("DAY")}
                className="px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-slate-300 rounded-md text-xs font-medium border border-slate-800 cursor-pointer whitespace-nowrap"
              >
                Journée
              </button>
              <button
                onClick={() => applyPreset("PRIMETIME")}
                className="px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-slate-300 rounded-md text-xs font-medium border border-slate-800 cursor-pointer whitespace-nowrap"
              >
                Prime 13h/20h
              </button>
              <button
                onClick={() => applyPreset("WEEKLY_HEBDO")}
                className="px-2.5 py-1 bg-slate-900 hover:bg-slate-800 text-slate-300 rounded-md text-xs font-medium border border-slate-800 cursor-pointer whitespace-nowrap"
              >
                Hebdo (6)
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-slate-300">
                Allocation mathématique continue
              </div>
              <button
                onClick={() => {
                  audioEngine.play("click");
                  setBurstStrategy("EQUAL");
                }}
                className={`w-full p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                  burstStrategy === "EQUAL"
                    ? "bg-amber-500/10 border-amber-500/50 text-white"
                    : "bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200"
                }`}
              >
                <div className="text-xs font-semibold text-amber-400">
                  1. Répartition Équirépartie
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  Mise uniforme sur chaque tirage sélectionné (w = 1/M).
                </div>
              </button>

              <button
                onClick={() => {
                  audioEngine.play("click");
                  setBurstStrategy("DECAY");
                }}
                className={`w-full p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                  burstStrategy === "DECAY"
                    ? "bg-amber-500/10 border-amber-500/50 text-white"
                    : "bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200"
                }`}
              >
                <div className="text-xs font-semibold text-amber-400">
                  2. Décroissance par Entropie
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  Poids dégressifs exponentiels guidés par l'entropie du
                  portefeuille.
                </div>
              </button>

              <button
                onClick={() => {
                  audioEngine.play("click");
                  setBurstStrategy("MARTINGALE");
                }}
                className={`w-full p-3 rounded-lg border text-left transition-colors cursor-pointer ${
                  burstStrategy === "MARTINGALE"
                    ? "bg-amber-500/10 border-amber-500/50 text-white"
                    : "bg-slate-900/60 border-slate-800 text-slate-400 hover:text-slate-200"
                }`}
              >
                <div className="text-xs font-semibold text-amber-400">
                  3. Recouvrement Plafonné (≤ 15%)
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5">
                  Progression bornée par plafond strict de protection du capital.
                </div>
              </button>
            </div>

            <div className="lg:col-span-2 space-y-4">
              <div className="text-xs font-semibold text-slate-300">
                Tirages sélectionnés ({selectedBurstDraws.length})
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pr-1">
                {ALL_DRAWS.map((draw) => {
                  const isSelected = selectedBurstDraws.some(
                    (d) => d.name === draw.name
                  );
                  return (
                    <button
                      key={`${draw.day}-${draw.name}`}
                      onClick={() => toggleBurstDraw(draw)}
                      className={`px-2.5 py-1.5 rounded-md text-xs font-mono transition-colors flex items-center gap-1.5 cursor-pointer border whitespace-nowrap ${
                        isSelected
                          ? "bg-amber-500/15 border-amber-500/50 text-amber-300"
                          : "bg-slate-900 border-slate-800 text-slate-500 hover:text-slate-300"
                      }`}
                    >
                      <Clock size={11} />
                      <span>{draw.name}</span>
                      <span className="text-[10px] opacity-75">
                        {draw.time}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="bg-slate-900/70 rounded-lg border border-slate-800 overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-900 border-b border-slate-800 flex justify-between items-center text-xs font-mono tabular-nums">
                  <span className="font-semibold text-slate-300">
                    Séquence ({burstCalculations.drawsCount} tirages)
                  </span>
                  <span className="text-amber-400 font-bold">
                    Total : {burstCalculations.totalStake.toLocaleString()} FCFA
                  </span>
                </div>

                <div className="divide-y divide-slate-800/70 max-h-44 overflow-y-auto">
                  {burstCalculations.items.map((item, idx) => (
                    <div
                      key={`${item.name}-${idx}`}
                      className="px-4 py-2 flex items-center justify-between text-xs font-mono tabular-nums"
                    >
                      <div className="flex items-center gap-2">
                        <span className="text-slate-500 w-5">{idx + 1}.</span>
                        <span className="font-semibold text-slate-200">
                          {item.name}
                        </span>
                        <span className="text-slate-500">{item.time}</span>
                      </div>
                      <div className="flex items-center gap-5">
                        <span className="text-slate-300">
                          {item.stake.toLocaleString()} F
                        </span>
                        <span className="text-emerald-400 min-w-20 text-right">
                          {item.potentialWin.toLocaleString()} F
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="px-4 py-2.5 bg-slate-900 border-t border-slate-800 flex flex-wrap justify-between items-center gap-3 text-xs font-mono tabular-nums">
                  <span className="text-slate-400">
                    Gain Max :{" "}
                    <strong className="text-emerald-400">
                      {burstCalculations.maxPotentialWin.toLocaleString()} FCFA
                    </strong>
                  </span>
                  <button
                    onClick={handleRecordExpense}
                    className="px-3 py-1.5 bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/40 rounded-md text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
                  >
                    <DollarSign size={13} />
                    <span>Enregistrer la Rafale</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. STUDIO DE MORPHING & DIMENSIONNEMENT KELLY */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Gauche : Morphing Continu */}
        <div className="bg-slate-950 border border-slate-800 rounded-xl p-5 sm:p-6 space-y-5 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <span className="text-xs font-bold text-indigo-400 flex items-center gap-1.5">
                <Sliders size={14} /> Morphing Continu entre Scénarios
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-300">
                α = {(morphAlpha * 100).toFixed(0)}%
              </span>
            </div>

            <p className="text-xs text-slate-400 leading-relaxed">
              Interpolez deux scénarios selon l'énergie réelle du vecteur de
              consensus. Cliquez un scénario ci-dessous pour le charger dans le
              pôle A.
            </p>

            {/* Accès rapide aux 6 scénarios */}
            <div className="flex flex-wrap gap-1.5">
              {scenarios.map((s) => {
                const isA = s.id === sourceId;
                const isB = s.id === targetId;
                return (
                  <button
                    key={s.id}
                    onClick={() => {
                      audioEngine.play("click");
                      setSourceId(s.id);
                      onSelectScenarioId?.(s.id);
                    }}
                    className={`px-2.5 py-1 rounded-md text-xs font-mono border transition-colors cursor-pointer whitespace-nowrap ${
                      isA
                        ? "bg-indigo-600/25 border-indigo-400 text-white"
                        : isB
                        ? "bg-emerald-600/20 border-emerald-500/50 text-emerald-200"
                        : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {s.name}
                    {isA ? " (A)" : isB ? " (B)" : ""}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-400 block">
                  Pôle Source A (0%)
                </label>
                <select
                  value={sourceId}
                  onChange={(e) => {
                    setSourceId(e.target.value);
                    onSelectScenarioId?.(e.target.value);
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-slate-200 font-medium focus:ring-1 focus:ring-indigo-500"
                >
                  {scenarios.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-400 block">
                  Pôle Cible B (100%)
                </label>
                <select
                  value={targetId}
                  onChange={(e) => setTargetId(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-slate-200 font-medium focus:ring-1 focus:ring-indigo-500"
                >
                  {scenarios.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-2 pt-1">
              <div className="flex justify-between items-center text-xs font-mono text-slate-400">
                <span className="text-indigo-300 font-semibold">
                  {scenarioA?.name} ({morphedResult?.inA ?? 0}/5)
                </span>
                <span className="text-emerald-300 font-semibold">
                  {scenarioB?.name} ({morphedResult?.inB ?? 0}/5)
                </span>
              </div>
              <input
                type="range"
                min="0"
                max="1"
                step="0.01"
                value={morphAlpha}
                onChange={(e) => setMorphAlpha(parseFloat(e.target.value))}
                className="w-full accent-indigo-500 bg-slate-800 h-2 rounded-lg cursor-pointer"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 pt-2 text-xs">
            <div className="p-3 bg-slate-900/70 rounded-lg border border-slate-800 space-y-1">
              <div className="text-slate-200 font-semibold truncate">
                {scenarioA?.name}
              </div>
              <div className="text-xs text-slate-400 font-mono tabular-nums">
                {scenarioA?.numbers.join(" · ")}
              </div>
            </div>
            <div className="p-3 bg-slate-900/70 rounded-lg border border-slate-800 space-y-1">
              <div className="text-slate-200 font-semibold truncate">
                {scenarioB?.name}
              </div>
              <div className="text-xs text-slate-400 font-mono tabular-nums">
                {scenarioB?.numbers.join(" · ")}
              </div>
            </div>
          </div>
        </div>

        {/* Droite : Kelly & Budget Damping Réel */}
        <div className="bg-slate-950 border border-slate-800 rounded-xl p-5 sm:p-6 space-y-5 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <span className="text-xs font-bold text-emerald-400 flex items-center gap-1.5">
                <DollarSign size={14} /> Dimensionnement Kelly &amp; Risque Réel
              </span>
              <span className="text-xs font-mono tabular-nums text-slate-300">
                Levier : {(kellyMetrics.optimalFraction * 100).toFixed(2)}%
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-400 block">
                  Bankroll active (FCFA)
                </label>
                <input
                  type="number"
                  step="5000"
                  min="1000"
                  value={bankroll}
                  onChange={(e) =>
                    setBankroll(Math.max(500, parseInt(e.target.value, 10) || 0))
                  }
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-slate-100 font-mono font-semibold tabular-nums focus:ring-1 focus:ring-emerald-500"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-400 block">
                  Formule LONACI
                </label>
                <select
                  value={gameMode}
                  onChange={(e) =>
                    setGameMode(
                      e.target.value as
                        | "STANDARD"
                        | "DOUBLE_CHANCE"
                        | "DOUBLE_CHANCE_MACHINE"
                    )
                  }
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-slate-100 font-medium focus:ring-1 focus:ring-emerald-500"
                >
                  <option value="STANDARD">Standard</option>
                  <option value="DOUBLE_CHANCE">Double Chance</option>
                  <option value="DOUBLE_CHANCE_MACHINE">
                    Double Chance Machine
                  </option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-400 block">
                  Type de Pari
                </label>
                <select
                  value={betType}
                  onChange={(e) => setBetType(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-slate-100 font-medium focus:ring-1 focus:ring-emerald-500"
                >
                  <option value="1N">1 Numéro (1N)</option>
                  <option value="2N">2 Numéros (2N)</option>
                  <option value="3N">3 Numéros (3N)</option>
                  <option value="4N">4 Numéros (4N)</option>
                  <option value="5N">5 Numéros (5N)</option>
                  <option value="T2">Turbo 2 (T2)</option>
                  <option value="T3">Turbo 3 (T3)</option>
                </select>
              </div>
            </div>

            {/* Télémétrie Budget & Amortissement Quotidien */}
            <div className="p-3 bg-slate-900/70 border border-slate-800 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums">
              <div className="flex items-center gap-3 text-slate-400">
                <Activity size={13} className="text-cyan-400" />
                <span>
                  Dépense jour :{" "}
                  <strong className="text-slate-200">
                    {dailyMetrics.todaySpending.toLocaleString()} F
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Amort. Kelly :{" "}
                  <strong className="text-cyan-300">
                    ×{dailyMetrics.kellyFractionDamping.toFixed(2)}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  EV nulle (H0) :{" "}
                  <strong className="text-amber-300">
                    {kellyMetrics.nullEvPct}%
                  </strong>
                </span>
              </div>
              <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyBudgetDamping}
                  onChange={(e) => setApplyBudgetDamping(e.target.checked)}
                  className="accent-cyan-500"
                />
                <span>Frein budget</span>
              </label>
            </div>

            {!kellyMetrics.hasProvenEdge && (
              <div className="bg-amber-950/25 border border-amber-500/30 rounded-lg p-3 space-y-1 text-xs text-amber-200">
                <div className="flex items-center gap-2 font-semibold text-amber-300">
                  <ShieldCheck size={15} className="shrink-0" />
                  <span>
                    ● Avantage statistique hors-échantillon non prouvé (E[R] ≤ 0)
                  </span>
                </div>
                <p className="text-[11px] text-slate-300 leading-relaxed">
                  Sans preuve empirique out-of-fold, le critère de Kelly
                  prescrit <strong>0 FCFA</strong>. Les poids de Markowitz
                  mesurent uniquement la diversification entre scénarios.
                </p>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 font-mono tabular-nums">
              <div className="bg-slate-900 p-3.5 rounded-lg border border-slate-800 space-y-1">
                <span className="text-xs text-slate-400 block">
                  Mise Recommandée
                </span>
                <span
                  className={`text-lg font-bold ${
                    kellyMetrics.recommendedStake > 0
                      ? "text-emerald-400"
                      : "text-slate-300"
                  }`}
                >
                  {kellyMetrics.recommendedStake.toLocaleString()} FCFA
                </span>
                <span className="text-[11px] text-slate-500 block">
                  {kellyMetrics.recommendedStake > 0
                    ? `${(kellyMetrics.optimalFraction * 100).toFixed(2)}% du capital`
                    : "0.0% (Simulation théorique)"}
                </span>
              </div>

              <div className="bg-slate-900 p-3.5 rounded-lg border border-slate-800 space-y-1">
                <span className="text-xs text-slate-400 block">
                  Gain Potentiel ({kellyMetrics.odds}×)
                </span>
                <span className="text-lg font-bold text-indigo-300">
                  {kellyMetrics.potentialGain.toLocaleString()} FCFA
                </span>
                <span className="text-[11px] text-slate-500 block">
                  {kellyMetrics.label} · p₀ ={" "}
                  {(kellyMetrics.nullProb * 100).toFixed(2)}%
                </span>
              </div>
            </div>
          </div>

          <div className="flex gap-2">
            <button
              onClick={handleRecordExpense}
              className="flex-1 py-2.5 bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/40 rounded-lg text-xs font-semibold transition-colors flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
            >
              <DollarSign size={14} />
              <span>
                Enregistrer {playMode === "BURST" ? "la Rafale" : "la Mise"}
              </span>
            </button>

            <button
              onClick={handleOpenReceiptModal}
              className="px-3.5 py-2.5 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/40 rounded-lg text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
              title="Aperçu & Impression Bordereau LONACI"
            >
              <FileText size={14} />
              <span>Bordereau</span>
            </button>
          </div>
        </div>
      </div>

      <LonaciReceiptModal
        isOpen={isReceiptModalOpen}
        onClose={() => setIsReceiptModalOpen(false)}
        receiptData={receiptModalData}
      />
    </div>
  );
};

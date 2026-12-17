import React, { useState, useEffect, useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  generateAbbreviatedWheel,
  generateFullWheel,
  type WheelDiagnostics,
} from "../../services/combinatoricsService";
import { calculateACValue } from "../../services/mathService";
import { runAntColonyOptimization } from "../../services/acoService";
import { filterDiverseCombinations } from "../../services/prediction/diversityService";
import { getUniqueSortedNumbers, purifyHistoryForDraw } from "../../utils/arrayUtils";
import { saveTicket } from "../../services/userPreferencesService";
import { savePredictionToHistory } from "../../services/predictionHistoryService";
import type { Prediction, AntColonyPath } from "../../types";
import { useToast } from "../ui/Toast";
import { useNexusStore, useUnifiedEngineConfig } from "../../store/useNexusStore";
import { refinalizePredictionSelection } from "../../services/prediction/predictionFinalize";
import { PREDICTION_SOURCE_LABELS } from "../../services/prediction/engineConfig";
import { AlgoKey } from "../../shared/prediction.types";
import { normalizeDrawName } from "../../constants";
import {
  buildPoolPairCoverageMatrix,
  evaluateCombinationsWalkForwardOos,
  type WheelStrategyKey,
} from "../../services/backtest/moduleOosValidators";
import { OosBenchmarkContractStrip } from "./backtest/OosBenchmarkContractStrip";
import {
  Calculator,
  Zap,
  Terminal,
  Network,
  Edit3,
  Cpu,
  Save,
  Lock,
  Unlock,
  Layers,
  ShieldCheck,
  RefreshCw,
  Target,
  Grid,
  X,
} from "lucide-react";
import { TicketXRay } from "../TicketXRay";
import { PatternSequencer } from "../PatternSequencer";
import { audioEngine } from "../../utils/audioEngine";

interface CombinationsTabProps {
  drawName: string;
}

interface GeneratedTicket {
  id: string;
  numbers: number[];
  nexusScore: number;
  sum: number;
  ac: number;
  parity: string;
}

const WHEEL_STRATEGY_LABELS: Record<WheelStrategyKey, string> = {
  nexus_simplex: "Nexus Simplex 25D",
  entropy_optimal: "Entropique Optimal",
  reduced: "Système Réduit",
};

export const CombinationsTab: React.FC<CombinationsTabProps> = ({
  drawName,
}) => {
  const { showToast } = useToast();
  const history = useNexusStore((state) => state.history);
  const spectral = useNexusStore((state) => state.spectral);
  const vocalContext = useNexusStore((state) => state.vocalContext);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const nexusLoading = useNexusStore((state) => state.loading);

  const lastPrediction = useNexusStore((state) => state.lastPrediction);
  const setActivePrediction = useNexusStore((state) => state.setActivePrediction);
  const pendingCombinationPool = useNexusStore(
    (state) => state.pendingCombinationPool,
  );
  const setPendingCombinationPool = useNexusStore(
    (state) => state.setPendingCombinationPool,
  );
  const engineConfig = useUnifiedEngineConfig();

  const [mode, setMode] = useState<"auto" | "manual">("auto");
  const [inputs, setInputs] = useState<{ val: string; isBanker: boolean }[]>(() =>
    Array.from({ length: 12 }, () => ({ val: "", isBanker: false })),
  );
  const [systemType, setSystemType] = useState<
    "full" | "reduced" | "entropy_optimal" | "nexus_simplex"
  >("nexus_simplex");
  const [guarantee, setGuarantee] = useState<3 | 4 | 5>(3);

  const [minSum] = useState(100);
  const [maxSum] = useState(250);
  const [useHarmonicFilter, setUseHarmonicFilter] = useState(true);

  const [generatedTickets, setGeneratedTickets] = useState<GeneratedTicket[]>(
    [],
  );
  const [wheelDiagnostics, setWheelDiagnostics] =
    useState<WheelDiagnostics | null>(null);
  const [acoPaths, setAcoPaths] = useState<AntColonyPath[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [genProgress, setGenProgress] = useState(0);
  const [logs, setLogs] = useState<string[]>([]);
  const [expandedTicketId, setExpandedTicketId] = useState<string | null>(null);

  // Nouveaux états console OOS & Matrice de couverture des paires
  const [oosDepth, setOosDepth] = useState<12 | 18 | 25>(18);
  const [activeOosStrategy, setActiveOosStrategy] =
    useState<WheelStrategyKey>("nexus_simplex");
  const [selectedPairFilter, setSelectedPairFilter] = useState<{
    a: number;
    b: number;
  } | null>(null);

  const parentRef = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(1);

  useEffect(() => {
    const updateColumns = () => {
      setColumns(window.innerWidth >= 768 ? 2 : 1);
    };
    updateColumns();
    window.addEventListener("resize", updateColumns);
    return () => window.removeEventListener("resize", updateColumns);
  }, []);

  const currentPool = useMemo(() => {
    const rawPool = inputs
      .filter((i) => i.val !== "")
      .map((i) => Number(i.val));
    return getUniqueSortedNumbers(rawPool);
  }, [inputs]);

  const displayedTickets = useMemo(() => {
    if (!selectedPairFilter) return generatedTickets;
    return generatedTickets.filter(
      (t) =>
        t.numbers.includes(selectedPairFilter.a) &&
        t.numbers.includes(selectedPairFilter.b),
    );
  }, [generatedTickets, selectedPairFilter]);

  const pairCoverageMatrix = useMemo(() => {
    if (generatedTickets.length === 0 || currentPool.length < 5) return null;
    return buildPoolPairCoverageMatrix(currentPool, generatedTickets);
  }, [currentPool, generatedTickets]);

  const comboOos = useMemo(() => {
    if (history.length < 12) return null;
    const benchPoolSize =
      currentPool.length >= 6 && currentPool.length <= 9
        ? currentPool.length
        : 8;
    return evaluateCombinationsWalkForwardOos({
      drawName,
      history,
      weights: globalWeights,
      poolSize: benchPoolSize,
      guarantee,
      depth: oosDepth,
    });
  }, [drawName, history, globalWeights, currentPool.length, guarantee, oosDepth]);

  const ticketRows = useMemo(() => {
    const rows: GeneratedTicket[][] = [];
    for (let i = 0; i < displayedTickets.length; i += columns) {
      rows.push(displayedTickets.slice(i, i + columns));
    }
    return rows;
  }, [displayedTickets, columns]);

  const rowVirtualizer = useVirtualizer({
    count: ticketRows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => (columns === 1 ? 155 : 175),
    overscan: 5,
  });

  useEffect(() => {
    if (!pendingCombinationPool) return;
    if (
      pendingCombinationPool.drawName &&
      normalizeDrawName(pendingCombinationPool.drawName) !==
        normalizeDrawName(drawName)
    ) {
      return;
    }

    const mergedPool = getUniqueSortedNumbers([
      ...pendingCombinationPool.primary,
      ...pendingCombinationPool.secondary,
    ]).slice(0, 12);

    if (mergedPool.length > 0) {
      const nextInputs = Array.from({ length: 12 }, (_, idx) => ({
        val: idx < mergedPool.length ? String(mergedPool[idx]) : "",
        isBanker: false,
      }));
      setMode("auto");
      setSystemType("nexus_simplex");
      setInputs(nextInputs);
      setSelectedPairFilter(null);
      setLogs((prev) => [
        `> Pool importé (${mergedPool.length} numéros) : ${pendingCombinationPool.sourceLabel || "Transfert inter-modules"}`,
        ...prev,
      ].slice(0, 6));
      showToast(
        `${mergedPool.length} numéros chargés dans le Réducteur Simplex (${pendingCombinationPool.sourceLabel || "Inertie"}).`,
        "success",
      );
    }
    setPendingCombinationPool(null);
  }, [pendingCombinationPool, drawName, setPendingCombinationPool, showToast]);

  useEffect(() => {
    if (history.length > 20) loadAco();
  }, [drawName, history, vocalContext]);

  const loadAco = async () => {
    try {
      const paths = await runAntColonyOptimization(
        history,
        vocalContext,
        undefined,
        drawName,
      );
      setAcoPaths(paths);
    } catch (e) {
      console.error(e);
    }
  };

  const addLog = (msg: string) =>
    setLogs((prev) => [`> ${msg}`, ...prev].slice(0, 6));

  const handleInputChange = (idx: number, value: string) => {
    const newInputs = [...inputs];
    newInputs[idx] = { ...newInputs[idx], val: value };
    setInputs(newInputs);
    setSelectedPairFilter(null);
  };

  const toggleBanker = (idx: number) => {
    const newInputs = [...inputs];
    if (!newInputs[idx].val) return;
    newInputs[idx] = { ...newInputs[idx], isBanker: !newInputs[idx].isBanker };
    setInputs(newInputs);
  };

  const handleGenerate = async () => {
    audioEngine.play("click");
    const rawPool = inputs
      .filter((i) => i.val !== "")
      .map((i) => Number(i.val));
    const bankers = inputs
      .filter((i) => i.val !== "" && i.isBanker)
      .map((i) => Number(i.val));

    const pool = getUniqueSortedNumbers(rawPool);
    const uniqueBankers = getUniqueSortedNumbers(bankers);

    if (pool.length < 5) {
      audioEngine.play("error");
      showToast("Min 5 numéros requis dans le pool.", "error");
      return;
    }
    if (uniqueBankers.length > 4) {
      audioEngine.play("error");
      showToast("Trop de bases (Max 4).", "error");
      return;
    }
    if (minSum >= maxSum) {
      audioEngine.play("error");
      showToast("Plage de Somme invalide.", "error");
      return;
    }

    audioEngine.play("loading");
    setIsGenerating(true);
    setSelectedPairFilter(null);
    setLogs([
      "Initialisation Architecte Combinatoire...",
      `Pool: ${pool.length} | Bases: ${uniqueBankers.length}`,
    ]);
    setGenProgress(0);
    setGeneratedTickets([]);

    try {
      let baseTickets: number[][] = [];

      if (systemType === "full") {
        if (pool.length > 14) {
          audioEngine.play("error");
          showToast(
            "Max 14 numéros pour Système Intégral (Protection Mémoire)",
            "error",
          );
          setIsGenerating(false);
          return;
        }
        baseTickets = generateFullWheel(pool, 5);
        setWheelDiagnostics(null);
      } else {
        const wheelMode =
          systemType === "nexus_simplex"
            ? "nexus_simplex"
            : systemType === "entropy_optimal"
              ? "entropy_optimal"
              : "reduced";

        const marginalProbMap: Record<number, number> = {};
        if (lastPrediction?.explainabilityData) {
          for (let n = 1; n <= 90; n++) {
            const exp = lastPrediction.explainabilityData[n];
            if (typeof exp?.calibratedProbability === "number") {
              marginalProbMap[n] = exp.calibratedProbability;
            }
          }
        }

        if (
          Object.keys(marginalProbMap).length === 0 &&
          lastPrediction?.breakdown
        ) {
          const sums: number[] = new Array(91).fill(0);
          let grandSum = 0;
          for (let n = 1; n <= 90; n++) {
            const bd = lastPrediction.breakdown[n];
            if (bd) {
              const s = Object.values(bd).reduce(
                (acc: number, v: unknown) => acc + (Number(v) || 0),
                0,
              );
              sums[n] = s;
              grandSum += s;
            }
          }
          if (grandSum > 0) {
            for (let n = 1; n <= 90; n++) {
              marginalProbMap[n] = (sums[n] / grandSum) * 5.0;
            }
          }
        }

        if (uniqueBankers.length > 0) {
          const subPool = pool.filter((n) => !uniqueBankers.includes(n));
          const subSize = Math.max(1, 5 - uniqueBankers.length);
          const effectiveSubG =
            guarantee === 5
              ? subSize
              : Math.max(
                  1,
                  Math.min(subSize, Math.max(2, guarantee - uniqueBankers.length)),
                );
          const { tickets: subTickets, diagnostics } = generateAbbreviatedWheel(
            subPool,
            [],
            subSize,
            effectiveSubG,
            wheelMode,
            marginalProbMap,
          );
          baseTickets = subTickets.map((t) =>
            [...uniqueBankers, ...t].sort((a, b) => a - b),
          );
          setWheelDiagnostics({
            ...diagnostics,
            totalPoolSize: pool.length,
            ticketSize: 5,
            requestedGuarantee: guarantee,
            bankersCount: uniqueBankers.length,
            effectiveSubGuarantee: effectiveSubG,
            conditionalGuaranteeLabel: `${effectiveSubG}/${subSize} hors bases (${guarantee}/5 si les ${uniqueBankers.length} base(s) sortent)`,
            conditionalGuaranteeDisclaimer: `Couverture conditionnelle : la garantie ${guarantee}/5 exige que les ${uniqueBankers.length} base(s) fixes sortent ET que le reste du pool couvre ${effectiveSubG} numéros gagnants. Sans les bases, la garantie effective sur le sous-pool devient ${effectiveSubG}/${subSize} (max(2, ${guarantee} − ${uniqueBankers.length})).`,
          });
        } else {
          const { tickets, diagnostics } = generateAbbreviatedWheel(
            pool,
            [],
            5,
            guarantee,
            wheelMode,
            marginalProbMap,
          );
          baseTickets = tickets;
          setWheelDiagnostics(diagnostics);
        }
      }

      addLog(`${baseTickets.length} structures brutes assemblées.`);

      const spectralCache: Record<number, number> = {};
      pool.forEach((n) => {
        spectralCache[n] = spectral.find((s) => s.number === n)?.energy || 0;
      });

      const wSpectral = (globalWeights.spectral || 0.15) * 4;
      const wChaos = (globalWeights.bayes || 0.1) * 3;

      let output: GeneratedTicket[] = [];
      const CHUNK_SIZE = 500;

      for (let i = 0; i < baseTickets.length; i += CHUNK_SIZE) {
        const chunk = baseTickets.slice(i, i + CHUNK_SIZE);

        const processedChunk = chunk
          .map((t) => {
            const sum = t.reduce((a, b) => a + b, 0);
            const avgEnergy =
              t.reduce((acc, n) => acc + (spectralCache[n] || 0), 0) / 5;
            let harmonicPass = 1.0;
            if (useHarmonicFilter) {
              harmonicPass = 1 / (1 + Math.exp(-0.25 * (avgEnergy - 30)));
              const pruneThreshold = Math.exp(-3.0);
              if (harmonicPass < pruneThreshold) return null;
            }

            const ac = calculateACValue(t);
            const odds = t.filter((n) => n % 2 !== 0).length;

            let nexusScore = avgEnergy * wSpectral + ac * 10 * wChaos;
            const oddsFactor = Math.exp(-0.4 * Math.pow(odds - 2.5, 2));
            nexusScore += 22 * oddsFactor;

            nexusScore = Math.min(
              100,
              Math.round(
                (nexusScore * harmonicPass) / (wSpectral + wChaos + 0.5),
              ),
            );

            let hashVal = 0;
            for (let x = 0; x < t.length; x++) {
              hashVal = (hashVal << 5) - hashVal + t[x];
              hashVal |= 0;
            }
            const deterministicId = `ticket_${Math.abs(hashVal)}_${sum}`;

            return {
              id: deterministicId,
              numbers: t,
              nexusScore,
              sum,
              ac,
              parity: `${odds}I/${5 - odds}P`,
            } as GeneratedTicket;
          })
          .filter((t): t is GeneratedTicket => t !== null);

        output = [...output, ...processedChunk];
        setGenProgress(
          Math.round(((i + CHUNK_SIZE) / baseTickets.length) * 100),
        );

        await new Promise((resolve) => requestAnimationFrame(resolve));
      }

      output.sort((a, b) => b.nexusScore - a.nexusScore);
      const diverseOutput = filterDiverseCombinations(output);
      setGeneratedTickets(diverseOutput);

      addLog(
        `Optimisation terminée : ${diverseOutput.length} tickets valides après filtre de diversité de Shannon.`,
      );
      audioEngine.play("success");
      showToast(
        `${diverseOutput.length} tickets uniques générés et filtrés pour diversité de Shannon.`,
        "success",
      );
    } catch (e: unknown) {
      console.error(e);
      audioEngine.play("error");
      showToast(
        "Erreur critique : " + (e instanceof Error ? e.message : String(e)),
        "error",
      );
    } finally {
      setIsGenerating(false);
      setGenProgress(100);
    }
  };

  const buildCombinationPrediction = async (
    t: GeneratedTicket,
  ): Promise<Prediction> => {
    const sourceLabel = `${PREDICTION_SOURCE_LABELS.combinations} · AC ${t.ac}`;
    const scopedHistory = purifyHistoryForDraw(drawName, history);
    if (scopedHistory.length >= 5) {
      try {
        return await refinalizePredictionSelection({
          drawName,
          history: scopedHistory,
          selection: t.numbers,
          basePrediction: lastPrediction,
          weights: globalWeights,
          config: engineConfig,
          sourceModule: "combinations",
          sourceLabel,
          analysisOverride: `Architecte Combinatoire v3 (Score ${t.nexusScore}, AC ${t.ac}, Σ ${t.sum}, ${t.parity})`,
        });
      } catch (err) {
        console.warn("Re-finalisation combinatoire ignorée, repli local:", err);
      }
    }

    const breakdown: Record<number, Record<string, number>> = {};
    (t?.numbers || []).forEach((num) => {
      breakdown[num] = {
        [AlgoKey.NETWORK_CORRELATION]: t.nexusScore,
        [AlgoKey.FRACTAL]: t.ac * 10,
        [AlgoKey.SPECTRAL]: t.sum / 5,
      };
    });

    return {
      drawName,
      suggestedNumbers: t.numbers,
      candidates: t.numbers,
      confidence: t.nexusScore,
      analysis: `Architecte v3 (Score ${t.nexusScore})`,
      breakdown,
      sourceModule: "combinations",
      sourceLabel,
      appliedInferenceConfig: { ...engineConfig },
      timestamp: Date.now(),
    };
  };

  const handleActivateTicket = async (t: GeneratedTicket) => {
    audioEngine.play("click");
    try {
      const pred = await buildCombinationPrediction(t);
      setActivePrediction(pred, {
        sourceModule: "combinations",
        sourceLabel: `${PREDICTION_SOURCE_LABELS.combinations} · AC ${t.ac}`,
      });
      audioEngine.play("success");
      showToast("Combinaison définie comme prédiction active.", "success");
    } catch (err) {
      audioEngine.play("error");
      showToast(
        "Erreur d'activation : " +
          (err instanceof Error ? err.message : String(err)),
        "error",
      );
    }
  };

  const handleSaveTicket = async (t: GeneratedTicket) => {
    audioEngine.play("click");
    await saveTicket({
      numbers: t.numbers,
      drawName,
      strategy: `Architecte v3 (Score ${t.nexusScore})`,
    });

    const predictionObj = await buildCombinationPrediction(t);
    const scopedHistory = purifyHistoryForDraw(drawName, history);
    await savePredictionToHistory(drawName, predictionObj, undefined, undefined, scopedHistory);

    audioEngine.play("success");
    showToast("Ticket sauvegardé et autopsié.", "success");
  };

  const handleApplyAco = (numbers: number[]) => {
    audioEngine.play("click");
    const newInputs = inputs.map(() => ({ val: "", isBanker: false }));
    (numbers || []).forEach((n, idx) => {
      if (idx < newInputs.length) newInputs[idx].val = n.toString();
    });
    setInputs(newInputs);
    setSelectedPairFilter(null);
    audioEngine.play("success");
    showToast("Chemin ACO injecté dans le pool.", "info");
  };

  return (
    <div className="space-y-6 animate-fade-in pb-24 w-full overflow-hidden">
      {/* Mode Switcher */}
      <div className="flex justify-center">
        <div className="bg-slate-950 p-1 rounded-xl border border-slate-800 inline-flex gap-1">
          <button
            type="button"
            onClick={() => {
              audioEngine.play("click");
              setMode("auto");
            }}
            className={`px-5 py-2.5 rounded-lg text-[11px] font-mono font-bold uppercase flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              mode === "auto"
                ? "bg-indigo-600 text-white"
                : "text-slate-400 hover:text-white"
            }`}
          >
            <Zap size={14} />
            <span>Architecte Auto</span>
          </button>
          <button
            type="button"
            onClick={() => {
              audioEngine.play("click");
              setMode("manual");
            }}
            className={`px-5 py-2.5 rounded-lg text-[11px] font-mono font-bold uppercase flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              mode === "manual"
                ? "bg-indigo-600 text-white"
                : "text-slate-400 hover:text-white"
            }`}
          >
            <Edit3 size={14} />
            <span>Séquenceur Manuel</span>
          </button>
        </div>
      </div>

      {mode === "manual" ? (
        <PatternSequencer drawName={drawName} />
      ) : (
        <>
          {/* Header / Console */}
          <section className="bg-slate-950/95 text-white p-6 md:p-7 rounded-2xl border border-slate-800">
            <div className="grid lg:grid-cols-3 gap-6">
              <div className="lg:col-span-2 space-y-6">
                <div>
                  <div className="flex items-center gap-2 text-[10px] font-mono font-bold uppercase tracking-wider text-cyan-400 mb-1.5">
                    <Calculator size={13} />
                    <span>● ARCHITECTE COMBINATOIRE · {drawName}</span>
                  </div>
                  <h2 className="text-2xl md:text-4xl font-black text-white tracking-tight">
                    Studio de{" "}
                    <span className="text-indigo-400">Wheeling & Synthèse</span>
                  </h2>
                  <p className="text-xs text-slate-400 mt-1.5 font-mono flex items-center gap-2">
                    <Cpu size={12} className="text-emerald-400" />
                    <span>
                      Moteur Combinatoire :{" "}
                      {nexusLoading ? "Initialisation..." : "Opérationnel"}
                    </span>
                  </p>
                </div>

                {/* ACO Suggestions */}
                <div className="space-y-2.5">
                  <h4 className="text-[10px] font-mono font-bold text-slate-400 uppercase tracking-wider flex items-center gap-2">
                    <Network size={12} className="text-indigo-400" />
                    <span>Suggestions ACO (Fourmis Déterministes)</span>
                  </h4>
                  <div className="flex flex-wrap gap-2.5">
                    {acoPaths.slice(0, 3).map((path, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => handleApplyAco(path.numbers)}
                        className="bg-slate-900 border border-slate-800 px-3.5 py-2.5 rounded-xl hover:border-indigo-500 transition-colors flex items-center gap-2.5 cursor-pointer"
                      >
                        <span className="text-[10px] font-mono font-bold text-indigo-400">
                          #{i + 1}
                        </span>
                        <div className="flex gap-1 font-mono tabular-nums">
                          {path.numbers.map((n) => (
                            <span
                              key={n}
                              className="w-6 h-6 rounded bg-slate-950 border border-slate-800 flex items-center justify-center text-xs font-bold text-slate-200"
                            >
                              {n}
                            </span>
                          ))}
                        </div>
                      </button>
                    ))}
                    {acoPaths.length === 0 && (
                      <div className="text-xs font-mono text-slate-500">
                        Calcul ACO en attente (historique min. 21 tirages)...
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Console Logs */}
              <div className="bg-slate-900/70 p-4 rounded-xl border border-slate-800 flex flex-col justify-between min-h-[180px]">
                <div className="flex items-center gap-2 mb-3 border-b border-slate-800 pb-2">
                  <Terminal size={13} className="text-emerald-400" />
                  <span className="text-[10px] font-mono font-bold uppercase text-slate-400 tracking-wider">
                    Journal Combinatoire
                  </span>
                </div>
                <div className="space-y-1 flex-1 font-mono text-[11px] text-emerald-400/90 overflow-y-auto max-h-[120px] custom-scrollbar">
                  {logs.length === 0 ? (
                    <div className="text-slate-500">
                      &gt; Prêt pour génération wheeling & filtre Shannon.
                    </div>
                  ) : (
                    logs.map((log, i) => (
                      <div
                        key={i}
                        className={i === 0 ? "text-emerald-300 font-bold" : ""}
                      >
                        {log}
                      </div>
                    ))
                  )}
                </div>
                {isGenerating && (
                  <div className="mt-3 font-mono tabular-nums">
                    <div className="flex justify-between text-[10px] text-slate-400 mb-1">
                      <span>Traitement</span>
                      <span>{genProgress}%</span>
                    </div>
                    <div className="h-1 w-full bg-slate-800 rounded-sm overflow-hidden">
                      <div
                        className="h-full bg-indigo-500 transition-all duration-100"
                        style={{ width: `${genProgress}%` }}
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* BENCHMARK WALK-FORWARD OOS DES STRATÉGIES DE WHEELING */}
          {comboOos && (
            <section className="bg-slate-950/95 border border-slate-800 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
                <div>
                  <h4 className="text-sm font-black uppercase tracking-wide text-white">
                    Comparateur Walk-Forward Hors Échantillon des Stratégies de Wheeling
                  </h4>
                  <p className="text-[11px] text-slate-400 font-mono mt-0.5">
                    Cliquez sur une stratégie pour inspecter son contrat métrique OOS complet contre H₀ (5/90).
                  </p>
                </div>
                <div className="inline-flex bg-slate-900 border border-slate-800 rounded-lg p-1 gap-1">
                  {([12, 18, 25] as const).map((d) => (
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
                      <th className="py-2 px-3">Stratégie</th>
                      <th className="py-2 px-3">Moy. Tickets</th>
                      <th className="py-2 px-3">Taux ≥2 Hits (Wheel)</th>
                      <th className="py-2 px-3">Hit Lift Top1</th>
                      <th className="py-2 px-3">Brier Skill vs H₀</th>
                      <th className="py-2 px-3">p-value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(
                      [
                        "nexus_simplex",
                        "entropy_optimal",
                        "reduced",
                      ] as WheelStrategyKey[]
                    ).map((strat) => {
                      const m = comboOos.metricsByStrategy[strat];
                      const selected = activeOosStrategy === strat;
                      return (
                        <tr
                          key={strat}
                          onClick={() => setActiveOosStrategy(strat)}
                          className={`border-b border-slate-900 cursor-pointer transition-colors ${
                            selected
                              ? "bg-indigo-950/40 text-white"
                              : "hover:bg-slate-900/60 text-slate-300"
                          }`}
                        >
                          <td className="py-2.5 px-3 font-bold">
                            {selected ? "● " : ""}
                            {WHEEL_STRATEGY_LABELS[strat]}
                          </td>
                          <td className="py-2.5 px-3">
                            {comboOos.meanTicketsByStrategy[strat].toFixed(1)}
                          </td>
                          <td className="py-2.5 px-3 text-cyan-300">
                            {comboOos.bestTicketHitRateByStrategy[strat].toFixed(
                              1,
                            )}
                            %
                          </td>
                          <td
                            className={`py-2.5 px-3 font-bold ${
                              m.hitLift >= 1 ? "text-emerald-400" : "text-rose-400"
                            }`}
                          >
                            {m.hitLift.toFixed(2)}x
                          </td>
                          <td
                            className={`py-2.5 px-3 font-bold ${
                              m.brierSkillPct >= 0
                                ? "text-emerald-400"
                                : "text-amber-400"
                            }`}
                          >
                            {m.brierSkillPct >= 0 ? "+" : ""}
                            {m.brierSkillPct.toFixed(2)}%
                          </td>
                          <td className="py-2.5 px-3 text-slate-400">
                            {m.binomialPValue.toFixed(4)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <OosBenchmarkContractStrip
                metrics={comboOos.metricsByStrategy[activeOosStrategy]}
                title={`Contrat OOS — ${WHEEL_STRATEGY_LABELS[activeOosStrategy]}`}
                subtitle={`Validation causale sur ${oosDepth} tirages avec garantie ${Math.min(3, guarantee)}/5 et densité de couverture pondérée.`}
                sourceLabel={WHEEL_STRATEGY_LABELS[activeOosStrategy]}
              />
            </section>
          )}

          {/* Configuration Panel */}
          <section className="bg-slate-950/95 p-6 md:p-7 rounded-2xl border border-slate-800">
            <div className="grid md:grid-cols-2 gap-8">
              {/* LEFT: Pool & Bankers */}
              <div className="space-y-4">
                <div className="flex justify-between items-center border-b border-slate-800 pb-2.5">
                  <h4 className="text-[11px] font-mono font-bold text-slate-300 uppercase tracking-wider">
                    Pool de Numéros
                  </h4>
                  <span className="text-[11px] font-mono font-bold text-cyan-400 tabular-nums">
                    {inputs.filter((i) => i.val).length} / 12 saisies
                  </span>
                </div>

                <div className="grid grid-cols-4 sm:grid-cols-6 gap-3">
                  {inputs.map((input, idx) => (
                    <div key={idx} className="relative group">
                      <input
                        type="number"
                        value={input.val}
                        onChange={(e) => handleInputChange(idx, e.target.value)}
                        className={`w-full aspect-square text-center font-mono font-black text-base rounded-xl border outline-none transition-colors tabular-nums ${
                          input.isBanker
                            ? "bg-amber-950/40 border-amber-500/70 text-amber-300"
                            : "bg-slate-900 border-slate-800 text-white focus:border-indigo-500"
                        }`}
                        placeholder="?"
                      />
                      {input.val && (
                        <button
                          type="button"
                          onClick={() => toggleBanker(idx)}
                          className={`absolute -top-1.5 -right-1.5 p-1 rounded border transition-colors cursor-pointer ${
                            input.isBanker
                              ? "bg-amber-500 border-amber-400 text-slate-950"
                              : "bg-slate-800 border-slate-700 text-slate-400 hover:text-amber-300"
                          }`}
                          title={
                            input.isBanker
                              ? "Base (Verrouillé)"
                              : "Définir comme Base"
                          }
                        >
                          {input.isBanker ? (
                            <Lock size={10} />
                          ) : (
                            <Unlock size={10} />
                          )}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                <p className="text-[11px] font-mono text-slate-400">
                  <Lock size={11} className="inline mb-0.5 mr-1 text-amber-400" />
                  Cliquez sur le cadenas pour verrouiller une base fixe dans chaque ticket.
                </p>
              </div>

              {/* RIGHT: System Settings */}
              <div className="space-y-5 flex flex-col justify-between">
                <div className="space-y-4">
                  <div className="flex flex-col gap-4">
                    <div className="space-y-2">
                      <label className="text-[10px] font-mono font-bold text-slate-400 uppercase tracking-wider block">
                        Algorithme de Couverture
                      </label>
                      <div className="grid grid-cols-2 sm:grid-cols-4 bg-slate-900 border border-slate-800 p-1 rounded-xl gap-1">
                        <button
                          type="button"
                          onClick={() => setSystemType("nexus_simplex")}
                          className={`py-2 px-2 text-[10px] font-mono font-bold rounded-lg whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                            systemType === "nexus_simplex"
                              ? "bg-indigo-600 text-white"
                              : "text-slate-400 hover:text-white"
                          }`}
                        >
                          Nexus 25D
                        </button>
                        <button
                          type="button"
                          onClick={() => setSystemType("entropy_optimal")}
                          className={`py-2 px-2 text-[10px] font-mono font-bold rounded-lg whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                            systemType === "entropy_optimal"
                              ? "bg-indigo-600 text-white"
                              : "text-slate-400 hover:text-white"
                          }`}
                        >
                          Entropique
                        </button>
                        <button
                          type="button"
                          onClick={() => setSystemType("reduced")}
                          className={`py-2 px-2 text-[10px] font-mono font-bold rounded-lg whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                            systemType === "reduced"
                              ? "bg-slate-800 text-white border border-slate-700"
                              : "text-slate-400 hover:text-white"
                          }`}
                        >
                          Réduit
                        </button>
                        <button
                          type="button"
                          onClick={() => setSystemType("full")}
                          className={`py-2 px-2 text-[10px] font-mono font-bold rounded-lg whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                            systemType === "full"
                              ? "bg-slate-800 text-white border border-slate-700"
                              : "text-slate-400 hover:text-white"
                          }`}
                        >
                          Intégral
                        </button>
                      </div>
                    </div>

                    {systemType !== "full" && (
                      <div className="space-y-2">
                        <label className="text-[10px] font-mono font-bold text-slate-400 uppercase tracking-wider block">
                          Garantie Combinatoire
                        </label>
                        <div className="flex bg-slate-900 border border-slate-800 p-1 rounded-xl gap-1">
                          {[3, 4, 5].map((g) => (
                            <button
                              key={g}
                              type="button"
                              onClick={() => setGuarantee(g as 3 | 4 | 5)}
                              className={`flex-1 py-2 text-xs font-mono font-bold rounded-lg cursor-pointer transition-colors ${
                                guarantee === g
                                  ? "bg-emerald-600/20 text-emerald-300 border border-emerald-500/40"
                                  : "text-slate-400 hover:text-white"
                              }`}
                            >
                              {g}/5
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="p-3.5 bg-slate-900/70 rounded-xl border border-slate-800 flex items-center justify-between">
                    <span className="text-[10px] font-mono font-bold text-slate-300 uppercase flex items-center gap-2">
                      <Layers size={12} className="text-indigo-400" />
                      <span>Filtre Harmonique Sigmoïde</span>
                    </span>
                    <label className="flex items-center gap-2 cursor-pointer text-xs font-mono text-slate-300">
                      <input
                        type="checkbox"
                        checked={useHarmonicFilter}
                        onChange={(e) => setUseHarmonicFilter(e.target.checked)}
                        className="accent-indigo-500"
                      />
                      <span>{useHarmonicFilter ? "Actif" : "Inactif"}</span>
                    </label>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleGenerate}
                  disabled={isGenerating}
                  className="w-full py-3.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl font-mono font-bold text-xs uppercase tracking-wider transition-colors disabled:opacity-50 flex items-center justify-center gap-2.5 cursor-pointer"
                >
                  {isGenerating ? (
                    <RefreshCw className="animate-spin" size={16} />
                  ) : (
                    <Zap size={16} />
                  )}
                  <span>
                    {isGenerating ? "Calcul en cours..." : "Lancer Génération"}
                  </span>
                </button>
              </div>
            </div>
          </section>

          {/* Results Area */}
          {generatedTickets.length > 0 && (
            <div className="space-y-5">
              {/* Wheel Diagnostics Bar */}
              {wheelDiagnostics && (
                <div className="bg-slate-950/95 p-5 rounded-2xl border border-slate-800 grid grid-cols-2 md:grid-cols-4 gap-3 text-xs font-mono tabular-nums text-white">
                  <div className="bg-slate-900/70 p-3.5 rounded-xl border border-slate-800">
                    <div className="text-[10px] text-slate-400 uppercase font-bold">
                      Efficacité Schönheim
                    </div>
                    <div className="text-sm font-black text-indigo-400 mt-1">
                      {wheelDiagnostics.generatedTicketsCount} /{" "}
                      {wheelDiagnostics.schonheimLowerBound}{" "}
                      <span className="text-[10px] text-slate-500 font-normal">
                        (Borne Inf.)
                      </span>
                    </div>
                  </div>

                  <div className="bg-slate-900/70 p-3.5 rounded-xl border border-slate-800">
                    <div className="text-[10px] text-slate-400 uppercase font-bold">
                      Couverture Scénarios
                    </div>
                    <div className="text-sm font-black text-emerald-400 mt-1">
                      {wheelDiagnostics.coverageRatio}%{" "}
                      <span className="text-[10px] text-slate-500 font-normal">
                        ({wheelDiagnostics.coveredScenariosCount}/
                        {wheelDiagnostics.scenariosCount})
                      </span>
                    </div>
                  </div>

                  <div className="bg-slate-900/70 p-3.5 rounded-xl border border-slate-800">
                    <div className="text-[10px] text-slate-400 uppercase font-bold">
                      Compression
                    </div>
                    <div className="text-sm font-black text-fuchsia-400 mt-1">
                      {wheelDiagnostics.compressionRatio}%{" "}
                      <span className="text-[10px] text-slate-500 font-normal">
                        vs {wheelDiagnostics.totalCombinationsFull}
                      </span>
                    </div>
                  </div>

                  <div className="bg-slate-900/70 p-3.5 rounded-xl border border-slate-800">
                    <div className="text-[10px] text-slate-400 uppercase font-bold">
                      Dispersion Entropique
                    </div>
                    <div className="text-sm font-black text-amber-400 mt-1">
                      {wheelDiagnostics.meanEntropy.toFixed(3)}{" "}
                      <span className="text-[10px] text-slate-500 font-normal">
                        Shannon H
                      </span>
                    </div>
                  </div>

                  <div className="bg-slate-900/70 p-3.5 rounded-xl border border-amber-500/30">
                    <div className="text-[10px] text-amber-300 uppercase font-bold">
                      Garantie Conditionnelle
                    </div>
                    <div className="text-xs font-black text-amber-400 mt-1 leading-snug">
                      {wheelDiagnostics.conditionalGuaranteeLabel}
                    </div>
                  </div>

                  {typeof wheelDiagnostics.simplexExpectation === "number" && (
                    <div className="bg-indigo-950/40 p-3.5 rounded-xl border border-indigo-500/30">
                      <div className="text-[10px] text-indigo-300 uppercase font-bold">
                        Espérance Simplex 25D
                      </div>
                      <div className="text-sm font-black text-indigo-300 mt-1">
                        {wheelDiagnostics.simplexExpectation.toFixed(2)}{" "}
                        <span className="text-[10px] text-slate-400 font-normal">
                          (Moy:{" "}
                          {wheelDiagnostics.averageTicketScore?.toFixed(2) ??
                            "n/d"}
                          /ticket)
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="col-span-2 md:col-span-4 text-[11px] font-sans text-slate-300 bg-slate-900/60 px-3.5 py-2.5 rounded-xl border border-slate-800">
                    {wheelDiagnostics.conditionalGuaranteeDisclaimer}
                  </div>
                </div>
              )}

              {/* MATRICE INTERACTIVE DE COUVERTURE DES PAIRES N × N */}
              {pairCoverageMatrix && pairCoverageMatrix.pool.length > 0 && (
                <section className="bg-slate-950/95 border border-slate-800 rounded-2xl p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
                    <div>
                      <h4 className="text-sm font-black uppercase tracking-wide text-white flex items-center gap-2">
                        <Grid size={15} className="text-cyan-400" />
                        <span>
                          Matrice de Couverture des Paires ({pairCoverageMatrix.coveredPairsCount}/
                          {pairCoverageMatrix.totalPossiblePairs} ·{" "}
                          {pairCoverageMatrix.pairCoveragePct.toFixed(1)}%)
                        </span>
                      </h4>
                      <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                        Cliquez sur une cellule (a, b) pour filtrer les tickets contenant cette paire (diagonale = occurrences du numéro).
                      </p>
                    </div>
                    {selectedPairFilter && (
                      <button
                        type="button"
                        onClick={() => setSelectedPairFilter(null)}
                        className="px-3 py-1.5 rounded-lg bg-cyan-500/20 border border-cyan-500/40 text-cyan-300 text-[11px] font-mono font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <X size={12} />
                        <span>
                          Filtre :{" "}
                          {selectedPairFilter.a === selectedPairFilter.b
                            ? `N° ${selectedPairFilter.a}`
                            : `Paire (${selectedPairFilter.a}, ${selectedPairFilter.b})`}
                        </span>
                      </button>
                    )}
                  </div>

                  <div className="overflow-x-auto">
                    <table className="border-collapse font-mono tabular-nums text-[11px]">
                      <thead>
                        <tr className="border-b border-slate-800 text-slate-400">
                          <th className="p-1.5 text-left">N°</th>
                          {pairCoverageMatrix.pool.map((num) => (
                            <th key={num} className="p-1.5 text-center min-w-[36px]">
                              {String(num).padStart(2, "0")}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {pairCoverageMatrix.pool.map((rowNum, rIdx) => (
                          <tr key={rowNum} className="border-b border-slate-900">
                            <td className="p-1.5 font-bold text-slate-300">
                              {String(rowNum).padStart(2, "0")}
                            </td>
                            {pairCoverageMatrix.pool.map((colNum, cIdx) => {
                              const cnt = pairCoverageMatrix.counts[rIdx][cIdx];
                              const isDiag = rIdx === cIdx;
                              const isSelected =
                                selectedPairFilter !== null &&
                                ((selectedPairFilter.a === rowNum &&
                                  selectedPairFilter.b === colNum) ||
                                  (selectedPairFilter.a === colNum &&
                                    selectedPairFilter.b === rowNum));
                              const ratio =
                                pairCoverageMatrix.maxCount > 0
                                  ? cnt / pairCoverageMatrix.maxCount
                                  : 0;
                              return (
                                <td key={colNum} className="p-0.5 text-center">
                                  <button
                                    type="button"
                                    disabled={cnt === 0}
                                    onClick={() => {
                                      audioEngine.play("click");
                                      setSelectedPairFilter(
                                        isSelected
                                          ? null
                                          : { a: rowNum, b: colNum },
                                      );
                                    }}
                                    className={`w-full py-1 px-1 rounded border text-[10px] font-bold transition-colors ${
                                      cnt === 0
                                        ? "bg-slate-950 border-slate-900 text-slate-700 cursor-default"
                                        : isSelected
                                          ? "bg-cyan-500/30 border-cyan-400 text-white cursor-pointer"
                                          : isDiag
                                            ? "bg-indigo-950/60 border-indigo-500/40 text-indigo-300 hover:border-cyan-400 cursor-pointer"
                                            : ratio >= 0.5
                                              ? "bg-emerald-950/60 border-emerald-500/30 text-emerald-300 hover:border-cyan-400 cursor-pointer"
                                              : "bg-slate-900 border-slate-800 text-slate-300 hover:border-cyan-400 cursor-pointer"
                                    }`}
                                    title={
                                      isDiag
                                        ? `${rowNum} : ${cnt} tickets`
                                        : `Paire (${rowNum}, ${colNum}) : ${cnt} tickets`
                                    }
                                  >
                                    {cnt}
                                  </button>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}

              <div className="flex items-center justify-between px-1">
                <h4 className="text-xs font-mono font-bold text-slate-300 uppercase tracking-wider flex items-center gap-2">
                  <ShieldCheck size={14} className="text-emerald-400" />
                  <span>Résultats Optimisés (Filtre Shannon)</span>
                </h4>
                <span className="text-xs font-mono font-bold text-cyan-300 tabular-nums">
                  {displayedTickets.length} / {generatedTickets.length} combinaisons
                </span>
              </div>

              <div
                ref={parentRef}
                className="max-h-[650px] overflow-y-auto overflow-x-hidden rounded-2xl p-1 custom-scrollbar"
                style={{ contain: "strict" }}
              >
                <div
                  style={{
                    height: `${rowVirtualizer.getTotalSize()}px`,
                    width: "100%",
                    position: "relative",
                  }}
                >
                  {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                    const rowTickets = ticketRows[virtualRow.index];
                    return (
                      <div
                        key={virtualRow.key}
                        data-index={virtualRow.index}
                        ref={rowVirtualizer.measureElement}
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          width: "100%",
                          transform: `translateY(${virtualRow.start}px)`,
                        }}
                        className="pb-3.5"
                      >
                        <div
                          className={`grid gap-3.5 ${
                            columns > 1 ? "grid-cols-2" : "grid-cols-1"
                          }`}
                        >
                          {rowTickets.map((t) => (
                            <div
                              key={t.id}
                              onClick={() => {
                                audioEngine.play("click");
                                setExpandedTicketId(
                                  expandedTicketId === t.id ? null : t.id,
                                );
                              }}
                              className={`bg-slate-950/95 p-4 rounded-xl border cursor-pointer transition-colors relative overflow-hidden ${
                                expandedTicketId === t.id
                                  ? "border-indigo-500"
                                  : "border-slate-800 hover:border-slate-600"
                              }`}
                            >
                              <div className="flex justify-between items-center gap-2">
                                <div className="flex items-center gap-3">
                                  <div
                                    className={`w-9 h-9 rounded-lg flex items-center justify-center text-xs font-mono font-black border tabular-nums ${
                                      t.nexusScore > 80
                                        ? "bg-emerald-950/60 text-emerald-300 border-emerald-500/40"
                                        : "bg-slate-900 text-slate-300 border-slate-700"
                                    }`}
                                  >
                                    {t.nexusScore}
                                  </div>
                                  <div className="flex gap-1.5 flex-wrap font-mono tabular-nums">
                                    {t.numbers.map((n) => (
                                      <span
                                        key={n}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          useNexusStore
                                            .getState()
                                            .setInspectingNumber(n);
                                        }}
                                        className="w-8 h-8 rounded-lg bg-slate-900 border border-slate-700 flex items-center justify-center text-xs font-bold text-slate-200 hover:border-cyan-400 transition-colors cursor-pointer"
                                      >
                                        {n}
                                      </span>
                                    ))}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  {(() => {
                                    const activeSameDraw =
                                      lastPrediction &&
                                      (!lastPrediction.drawName ||
                                        normalizeDrawName(
                                          lastPrediction.drawName,
                                        ) === normalizeDrawName(drawName));
                                    const isActive =
                                      Boolean(activeSameDraw) &&
                                      lastPrediction!.suggestedNumbers.length ===
                                        t.numbers.length &&
                                      t.numbers.every((n) =>
                                        lastPrediction!.suggestedNumbers.includes(
                                          n,
                                        ),
                                      );
                                    return (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          handleActivateTicket(t);
                                        }}
                                        title={
                                          isActive
                                            ? "Prédiction active dans le store"
                                            : "Définir comme prédiction active"
                                        }
                                        className={`p-2 rounded-lg border transition-colors cursor-pointer ${
                                          isActive
                                            ? "bg-emerald-500/20 border-emerald-500/40 text-emerald-300"
                                            : "bg-slate-900 border-slate-700 text-slate-400 hover:text-emerald-300"
                                        }`}
                                      >
                                        <Target size={14} />
                                      </button>
                                    );
                                  })()}
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleSaveTicket(t);
                                    }}
                                    title="Sauvegarder et autopsier"
                                    className="p-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-400 hover:text-indigo-300 hover:border-indigo-500/40 transition-colors cursor-pointer"
                                  >
                                    <Save size={14} />
                                  </button>
                                </div>
                              </div>

                              <div className="flex gap-4 mt-2.5 pl-12 text-[11px] font-mono text-slate-400 tabular-nums">
                                <span>∑ {t.sum}</span>
                                <span>AC {t.ac}</span>
                                <span>{t.parity}</span>
                              </div>

                              {expandedTicketId === t.id && (
                                <div className="mt-4 pt-4 border-t border-slate-800">
                                  <TicketXRay
                                    numbers={t.numbers}
                                    score={t.nexusScore}
                                    showTitle={false}
                                  />
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};

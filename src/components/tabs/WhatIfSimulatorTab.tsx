import React, { useState, useEffect, useMemo, useCallback } from "react";
import { useNexusStore, useUnifiedEngineConfig } from "../../store/useNexusStore";
import { generateMasterPrediction } from "../../services/prediction/predictionFacade";
import {
  PREDICTION_SOURCE_LABELS,
  toEngineOutsiderQuota,
} from "../../services/prediction/engineConfig";
import { Prediction, AlgoWeights } from "../../types";
import { AlgoKey } from "../../shared/prediction.types";
import {
  Sliders,
  Save,
  GitMerge,
  AlertTriangle,
  Zap,
  CheckCircle2,
} from "lucide-react";
import { debounce } from "lodash";
import { useToast } from "../ui/Toast";
import { audioEngine } from "../../utils/audioEngine";
import { useAlgorithmSync } from "../../hooks/useAlgorithmSync";
import {
  computeFullJacobianMatrix,
  computeKLDivergence,
  normalizeGridToSimplex,
  interpolateScenarios,
  findInverseWhatIfWeights,
  detectBifurcationPoints,
  runMonteCarloStressTest,
  computeHessianCoupling,
  evaluate25ChannelGridScores,
  evaluateWhatIfOosBenchmark,
  InverseWhatIfResult,
  BifurcationPoint,
  MonteCarloStressResult,
} from "../../services/simulation/whatIfEngine";
import { applyBezierToWeights } from "./whatIf/whatIfUtils";
import { BezierModulatorSection } from "./whatIf/BezierModulatorSection";
import { WeightSlidersPanel } from "./whatIf/WeightSlidersPanel";
import { SensitivityAndCouplingGrid } from "./whatIf/SensitivityAndCouplingGrid";
import { CounterfactualStressSection } from "./whatIf/CounterfactualStressSection";
import { OosBenchmarkContractStrip } from "./backtest/OosBenchmarkContractStrip";
import {
  buildUnifiedForensicFromSimulationScenario,
  consumePendingWhatIfScenario,
  createSimulationScenarioRecord,
  saveSimulationScenario,
  setPendingReplayScenario,
  UnifiedSimulationScenarioRecord,
} from "../../services/backtest/oosBenchmarkContract";
import { exportUnifiedScenarioToJSON } from "../../services/forensic/forensicProofStandard";
import { generateUnifiedForensicScenarioPDF } from "../../services/exportService";
import { applyOptimizedWeights } from "../../services/prediction/optimizationController";
import { sanitizeWeightsForDraw } from "../../services/prediction/weightsManager";
import { drawHasMachineNumbers } from "../../constants";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";

export const WhatIfSimulatorTab: React.FC<{ drawName: string }> = ({ drawName }) => {
  const history = useNexusStore((state) => state.history);
  const setActivePrediction = useNexusStore((state) => state.setActivePrediction);
  const { weights: globalWeights, labels: LABELS } = useAlgorithmSync();
  const engineConfig = useUnifiedEngineConfig();
  const {
    temporalDepth,
    isForensicOptimized,
    useSpatioTemporalHawkes,
    adversarialMode,
    forcedOutsiderCount,
  } = engineConfig;

  const cleanHistory = useMemo(
    () => purifyHistoryForDraw(drawName, history),
    [drawName, history]
  );
  const hasMachine = useMemo(
    () => drawHasMachineNumbers(drawName, cleanHistory),
    [drawName, cleanHistory]
  );

  const [customWeights, setCustomWeights] = useState<AlgoWeights>(() =>
    sanitizeWeightsForDraw(drawName, globalWeights)
  );
  const [evalDepth, setEvalDepth] = useState<number>(20);
  const [basePrediction, setBasePrediction] = useState<Prediction | null>(null);
  const [simPrediction, setSimPrediction] = useState<Prediction | null>(null);
  const [isSimulating, setIsSimulating] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [isApplyingWeights, setIsApplyingWeights] = useState(false);
  const { showToast } = useToast();

  // Scenarios & Morphing
  const [scenarios, setScenarios] = useState<Record<string, AlgoWeights>>({});
  const scenarioAKey = "Stable";
  const scenarioBKey = "Chaotique";
  const [morphAlpha, setMorphAlpha] = useState<number>(0.0);

  // Advanced Math Metrics States
  const [jacobianSensitivities, setJacobianSensitivities] = useState<
    Array<{ name: string; sensitivity: number }>
  >([]);
  const [klDivergence, setKlDivergence] = useState<number>(0.0);
  const [bifurcations, setBifurcations] = useState<BifurcationPoint[]>([]);

  // Inverse What-If & Monte Carlo
  const [inverseTargetBall, setInverseTargetBall] = useState<number>(77);
  const [inverseResult, setInverseResult] = useState<InverseWhatIfResult | null>(null);
  const [isCalculatingInverse, setIsCalculatingInverse] = useState<boolean>(false);
  const [mcResults, setMcResults] = useState<MonteCarloStressResult[]>([]);
  const [isMonteCarloRunning, setIsMonteCarloRunning] = useState<boolean>(false);

  // 2nd Order Hessian Coupling State
  const [hessianAlgoA, setHessianAlgoA] = useState<AlgoKey>(AlgoKey.GAP_TREND);
  const [hessianAlgoB, setHessianAlgoB] = useState<AlgoKey>(AlgoKey.MARKOV);
  const [hessianCouplingVal, setHessianCouplingVal] = useState<number>(0);

  // Bezier Modulator States
  const [bezierCP, setBezierCP] = useState({
    x1: 0.35,
    y1: 0.15,
    x2: 0.65,
    y2: 0.85,
  });
  const [activePreset, setActivePreset] = useState<string>("linear");
  const [isDraggingCP, setIsDraggingCP] = useState<1 | 2 | null>(null);

  useEffect(() => {
    setCustomWeights(sanitizeWeightsForDraw(drawName, globalWeights));
  }, [drawName, globalWeights]);

  // Initial Base Prediction
  useEffect(() => {
    let isMounted = true;
    const loadBase = async () => {
      try {
        const base = await generateMasterPrediction(
          drawName,
          cleanHistory,
          temporalDepth,
          sanitizeWeightsForDraw(drawName, globalWeights),
          undefined,
          undefined,
          true,
          adversarialMode,
          toEngineOutsiderQuota(forcedOutsiderCount),
          isForensicOptimized,
          undefined,
          undefined,
          useSpatioTemporalHawkes
        );
        if (isMounted) {
          setBasePrediction(base);
          setSimPrediction(base);
        }
      } catch (err) {
        console.error("Error loading base prediction:", err);
      }
    };
    void loadBase();
    return () => {
      isMounted = false;
    };
  }, [
    drawName,
    cleanHistory,
    temporalDepth,
    isForensicOptimized,
    useSpatioTemporalHawkes,
    adversarialMode,
    forcedOutsiderCount,
    globalWeights,
  ]);

  const evalGridScores = useCallback(
    (w: AlgoWeights): number[] => evaluate25ChannelGridScores(drawName, cleanHistory, w),
    [drawName, cleanHistory]
  );

  // Main Simulation Handler
  const runSimulation = useCallback(
    async (rawWeights: AlgoWeights) => {
      const weights = sanitizeWeightsForDraw(drawName, rawWeights);
      setIsSimulating(true);
      setSavedNotice(false);
      try {
        const pred = await generateMasterPrediction(
          drawName,
          cleanHistory,
          temporalDepth,
          weights,
          undefined,
          undefined,
          true,
          adversarialMode,
          toEngineOutsiderQuota(forcedOutsiderCount),
          isForensicOptimized,
          undefined,
          undefined,
          useSpatioTemporalHawkes
        );
        setSimPrediction(pred);

        const evalProbabilities = (w: AlgoWeights) =>
          normalizeGridToSimplex(evalGridScores(w));
        const { algoSensitivities } = computeFullJacobianMatrix(
          weights,
          evalProbabilities,
          0.02
        );

        setJacobianSensitivities(
          algoSensitivities.slice(0, 6).map((s) => ({
            name: LABELS[s.key] || s.key,
            sensitivity: s.sensitivity,
          }))
        );

        if (basePrediction) {
          const pBase = normalizeGridToSimplex(evalGridScores(globalWeights));
          const pSim = normalizeGridToSimplex(evalGridScores(weights));
          setKlDivergence(computeKLDivergence(pBase, pSim));
        }

        const evalTopCandidates = (w: AlgoWeights) => {
          const sc = evalGridScores(w);
          const indexed = sc.map((val, idx) => ({ ball: idx + 1, val }));
          indexed.sort((a, b) => b.val - a.val);
          return indexed.map((x) => x.ball);
        };
        setBifurcations(detectBifurcationPoints(weights, evalTopCandidates, 0.03));

        const evalTop1Score = (w: AlgoWeights) => Math.max(...evalGridScores(w));
        setHessianCouplingVal(
          computeHessianCoupling(weights, hessianAlgoA, hessianAlgoB, evalTop1Score, 0.03)
        );
      } catch (error) {
        console.error("Simulation error:", error);
        showToast("Erreur lors de la simulation What-If.", "error");
      } finally {
        setIsSimulating(false);
      }
    },
    [
      drawName,
      cleanHistory,
      temporalDepth,
      isForensicOptimized,
      useSpatioTemporalHawkes,
      adversarialMode,
      forcedOutsiderCount,
      evalGridScores,
      LABELS,
      basePrediction,
      globalWeights,
      hessianAlgoA,
      hessianAlgoB,
      showToast,
    ]
  );

  // Consume cross-tab What-If handoff intents from Backtest / Walk-Forward / Replay / Vault
  useEffect(() => {
    const applyPending = (rec: UnifiedSimulationScenarioRecord | null) => {
      if (!rec) return;
      const sanitized = sanitizeWeightsForDraw(drawName, rec.weights);
      setCustomWeights(sanitized);
      if (rec.simulationParams?.depth) {
        setEvalDepth(Math.max(10, Math.min(100, rec.simulationParams.depth)));
      }
      void runSimulation(sanitized);
      showToast(`Scénario "${rec.label}" chargé dans What-If.`, "info");
    };

    applyPending(consumePendingWhatIfScenario(drawName));
    const handleReady = () => applyPending(consumePendingWhatIfScenario(drawName));
    window.addEventListener("NEXUS_WHATIF_SCENARIO_READY", handleReady);
    return () => {
      window.removeEventListener("NEXUS_WHATIF_SCENARIO_READY", handleReady);
    };
  }, [drawName, runSimulation, showToast]);

  const debouncedRunSimulation = useMemo(
    () => debounce((w: AlgoWeights) => runSimulation(w), 250),
    [runSimulation]
  );

  useEffect(() => {
    return () => {
      debouncedRunSimulation.cancel();
    };
  }, [debouncedRunSimulation]);

  // Real Causal 24-Channel Out-Of-Sample Benchmark Contract (Baseline vs Counterfactual)
  const baselineOos = useMemo(
    () =>
      evaluateWhatIfOosBenchmark({
        drawName,
        history: cleanHistory,
        weights: globalWeights,
        evalDepth,
      }),
    [drawName, cleanHistory, globalWeights, evalDepth]
  );

  const counterfactualOos = useMemo(
    () =>
      evaluateWhatIfOosBenchmark({
        drawName,
        history: cleanHistory,
        weights: customWeights,
        evalDepth,
      }),
    [drawName, cleanHistory, customWeights, evalDepth]
  );

  const partialDerivatives = useMemo(() => {
    if (cleanHistory.length < 6) return [];
    const curHitRate = counterfactualOos.atLeastOneHitRatePct;
    const coreAlgos = [
      AlgoKey.FREQUENCY,
      AlgoKey.GAPS,
      AlgoKey.SPECTRAL,
      AlgoKey.MARKOV,
    ];
    const eps = 0.05;

    return coreAlgos.map((key) => {
      const perturbed = sanitizeWeightsForDraw(drawName, {
        ...customWeights,
        [key]: (customWeights[key] || 0) + eps,
      });
      const perturbedOos = evaluateWhatIfOosBenchmark({
        drawName,
        history: cleanHistory,
        weights: perturbed,
        evalDepth: Math.min(evalDepth, 15),
      });
      const deriv = (perturbedOos.atLeastOneHitRatePct - curHitRate) / eps;
      return {
        name: LABELS[key] || key,
        key,
        value: parseFloat((deriv / 100).toFixed(2)),
      };
    });
  }, [cleanHistory, counterfactualOos.atLeastOneHitRatePct, drawName, customWeights, evalDepth, LABELS]);

  // Bezier dragging listeners
  useEffect(() => {
    if (isDraggingCP === null) return;

    const handleWindowMouseMove = (e: MouseEvent) => {
      const svgEl = document.getElementById("bezier-svg");
      if (!svgEl) return;
      const rect = svgEl.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const y = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / rect.height));

      setBezierCP((prev) => {
        const updated = { ...prev };
        if (isDraggingCP === 1) {
          updated.x1 = parseFloat(x.toFixed(3));
          updated.y1 = parseFloat(y.toFixed(3));
        } else {
          updated.x2 = parseFloat(x.toFixed(3));
          updated.y2 = parseFloat(y.toFixed(3));
        }

        const modulated = applyBezierToWeights(
          globalWeights,
          updated.x1,
          updated.y1,
          updated.x2,
          updated.y2,
          drawName,
          hasMachine
        );
        setCustomWeights(modulated);
        debouncedRunSimulation(modulated);
        return updated;
      });
      setActivePreset("custom");
    };

    const handleWindowMouseUp = () => setIsDraggingCP(null);
    window.addEventListener("mousemove", handleWindowMouseMove);
    window.addEventListener("mouseup", handleWindowMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleWindowMouseMove);
      window.removeEventListener("mouseup", handleWindowMouseUp);
    };
  }, [isDraggingCP, globalWeights, drawName, hasMachine, debouncedRunSimulation]);

  useEffect(() => {
    if (isDraggingCP === null) return;

    const handleWindowTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 0) return;
      const svgEl = document.getElementById("bezier-svg");
      if (!svgEl) return;
      const rect = svgEl.getBoundingClientRect();
      const touch = e.touches[0];
      const x = Math.max(0, Math.min(1, (touch.clientX - rect.left) / rect.width));
      const y = Math.max(0, Math.min(1, 1 - (touch.clientY - rect.top) / rect.height));

      setBezierCP((prev) => {
        const updated = { ...prev };
        if (isDraggingCP === 1) {
          updated.x1 = parseFloat(x.toFixed(3));
          updated.y1 = parseFloat(y.toFixed(3));
        } else {
          updated.x2 = parseFloat(x.toFixed(3));
          updated.y2 = parseFloat(y.toFixed(3));
        }

        const modulated = applyBezierToWeights(
          globalWeights,
          updated.x1,
          updated.y1,
          updated.x2,
          updated.y2,
          drawName,
          hasMachine
        );
        setCustomWeights(modulated);
        debouncedRunSimulation(modulated);
        return updated;
      });
      setActivePreset("custom");
    };

    const handleWindowTouchEnd = () => setIsDraggingCP(null);
    window.addEventListener("touchmove", handleWindowTouchMove, { passive: false });
    window.addEventListener("touchend", handleWindowTouchEnd);
    return () => {
      window.removeEventListener("touchmove", handleWindowTouchMove);
      window.removeEventListener("touchend", handleWindowTouchEnd);
    };
  }, [isDraggingCP, globalWeights, drawName, hasMachine, debouncedRunSimulation]);

  const applyPreset = (presetName: string) => {
    setActivePreset(presetName);
    let cp = { x1: 0.35, y1: 0.15, x2: 0.65, y2: 0.85 };
    if (presetName === "linear") {
      cp = { x1: 0.25, y1: 0.25, x2: 0.75, y2: 0.75 };
    } else if (presetName === "ease-in-out") {
      cp = { x1: 0.42, y1: 0.0, x2: 0.58, y2: 1.0 };
    } else if (presetName === "low-boost") {
      cp = { x1: 0.05, y1: 0.95, x2: 0.15, y2: 0.95 };
    } else if (presetName === "high-boost") {
      cp = { x1: 0.85, y1: 0.05, x2: 0.95, y2: 0.05 };
    }
    setBezierCP(cp);
    const modulated = applyBezierToWeights(
      globalWeights,
      cp.x1,
      cp.y1,
      cp.x2,
      cp.y2,
      drawName,
      hasMachine
    );
    setCustomWeights(modulated);
    debouncedRunSimulation(modulated);
  };

  const handleWeightChange = (key: string, value: number) => {
    const newWeights = sanitizeWeightsForDraw(drawName, { ...customWeights, [key]: value });
    setCustomWeights(newWeights);
    debouncedRunSimulation(newWeights);
  };

  const handleSaveMorphSlot = (name: string) => {
    if (!name) return;
    setScenarios((prev) => ({ ...prev, [name]: customWeights }));
    showToast(`Point d'ancrage "${name}" mémorisé pour interpolation α.`, "success");
    audioEngine.play("success");
  };

  const handleMorphChange = (newAlpha: number) => {
    setMorphAlpha(newAlpha);
    const wA = scenarios[scenarioAKey] || globalWeights;
    const wB = scenarios[scenarioBKey] || globalWeights;
    const interpolated = sanitizeWeightsForDraw(
      drawName,
      interpolateScenarios(wA, wB, newAlpha)
    );
    setCustomWeights(interpolated);
    debouncedRunSimulation(interpolated);
  };

  const handleRunInverseWhatIf = () => {
    setIsCalculatingInverse(true);
    audioEngine.play("click");

    setTimeout(() => {
      const result = findInverseWhatIfWeights(inverseTargetBall, customWeights, evalGridScores, 40);
      setInverseResult(result);
      setIsCalculatingInverse(false);
      showToast(
        `Inverse What-If résolu pour N°${inverseTargetBall} (Rang atteint : #${result.achievableRank})`,
        "success"
      );
      audioEngine.play("success");
    }, 150);
  };

  const handleApplyInverseWeights = () => {
    if (!inverseResult) return;
    const sanitized = sanitizeWeightsForDraw(drawName, inverseResult.optimalWeights);
    setCustomWeights(sanitized);
    void runSimulation(sanitized);
    showToast(`Poids optimaux W* appliqués pour le N°${inverseTargetBall}.`, "info");
  };

  const handleRunMonteCarlo = () => {
    setIsMonteCarloRunning(true);
    audioEngine.play("click");

    setTimeout(() => {
      const results = runMonteCarloStressTest(customWeights, evalGridScores, 120, 0.05);
      setMcResults(results);
      setIsMonteCarloRunning(false);
      showToast("Stress-Test Monte Carlo achevé (120 itérations déterministes).", "success");
      audioEngine.play("success");
    }, 150);
  };

  const buildWhatIfRecord = useCallback((): UnifiedSimulationScenarioRecord => {
    return createSimulationScenarioRecord({
      sourceModule: "what_if",
      label: `What-If (${activePreset}) · N=${counterfactualOos.evaluatedDraws}`,
      drawName,
      weights: customWeights,
      engineConfig,
      simulationParams: {
        depth: evalDepth,
        strategy: "FLAT",
        initialBankroll: 50000,
        unitBet: 200,
        payoutModel: "LEGACY",
      },
      oosMetrics: counterfactualOos,
    });
  }, [activePreset, counterfactualOos, drawName, customWeights, engineConfig, evalDepth]);

  const handleSaveVaultScenario = () => {
    const rec = buildWhatIfRecord();
    saveSimulationScenario(rec);
    setSavedNotice(true);
    audioEngine.play("success");
    showToast(`Scénario What-If archivé dans le Coffre Unifié.`, "success");
  };

  const handleExportJSON = () => {
    const rec = buildWhatIfRecord();
    audioEngine.play("click");
    exportUnifiedScenarioToJSON(buildUnifiedForensicFromSimulationScenario(rec, cleanHistory));
    showToast("Scénario What-If exporté en JSON.", "success");
  };

  const handleExportPDF = async () => {
    const rec = buildWhatIfRecord();
    try {
      audioEngine.play("click");
      await generateUnifiedForensicScenarioPDF(
        buildUnifiedForensicFromSimulationScenario(rec, cleanHistory)
      );
      showToast("Rapport What-If OOS exporté en PDF.", "success");
    } catch (err: any) {
      showToast("Erreur export PDF : " + err?.message, "error");
    }
  };

  const handleCommitWeightsTransaction = async () => {
    setIsApplyingWeights(true);
    audioEngine.play("click");
    try {
      const res = await applyOptimizedWeights({
        drawName,
        weights: customWeights,
        origin: "FORENSIC_AUTOPSY",
        history: cleanHistory,
        performance: {
          brierScore: counterfactualOos.brierScore,
          topologicalLoss: counterfactualOos.meanTopologicalLoss,
          hitRate: counterfactualOos.atLeastOneHitRatePct / 100,
        },
        regimeContext: {
          regime: counterfactualOos.regimeLabel,
          hurst: counterfactualOos.meanHurst,
          entropy: counterfactualOos.meanEntropy,
        },
        causalAuditTrail: [
          `Validation contrefactuelle What-If (${activePreset}) sur ${counterfactualOos.evaluatedDraws} tirages`,
          `Hit Lift vs H0 : ${counterfactualOos.hitLift.toFixed(2)}x · Brier Skill : ${counterfactualOos.brierSkillPct.toFixed(2)}%`,
        ],
        reason: `Déploiement What-If (${activePreset})`,
        allowCriticalDrift: false,
      });
      audioEngine.play("success");
      showToast(`Poids appliqués et archivés (ADN ${res.fingerprint}).`, "success");
    } catch (err: any) {
      audioEngine.play("error");
      showToast(err?.message || "Erreur lors du déploiement des poids.", "error");
    } finally {
      setIsApplyingWeights(false);
    }
  };

  const handleSetActivePrediction = () => {
    if (!simPrediction) return;
    audioEngine.play("success");
    setActivePrediction(
      { ...simPrediction, drawName },
      {
        sourceModule: "what_if",
        sourceLabel: `${PREDICTION_SOURCE_LABELS.what_if} · Lift ${counterfactualOos.hitLift.toFixed(2)}x`,
      }
    );
    showToast(`Prédiction What-If [${simPrediction.suggestedNumbers.join("·")}] définie comme active.`, "success");
  };

  const suggested = simPrediction?.suggestedNumbers || [];
  const chartData = useMemo(() => {
    if (!simPrediction) return [];
    return simPrediction.candidates.slice(0, 10).map((num, i) => ({
      num,
      score: 100 - i * 5,
    }));
  }, [simPrediction]);

  return (
    <div className="space-y-6 max-w-7xl mx-auto text-slate-100">
      {/* Header Console */}
      <div className="bg-slate-950/95 border border-slate-800 p-5 rounded-2xl flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg md:text-xl font-black uppercase tracking-tight text-white flex items-center gap-2.5">
            <Sliders className="text-amber-400 size-5 shrink-0" />
            <span>Simulateur What-If Continu 24 Canaux ({drawName})</span>
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Inférence différentiable sur l'ensemble des 24 algorithmes actifs, évaluation OOS
            causale (Hit Lift & Brier Skill) et déploiement transactionnel.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-1.5 font-mono text-[11px] bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5">
            <span className="text-slate-400">Fenêtre OOS:</span>
            <select
              value={evalDepth}
              onChange={(e) => setEvalDepth(Number(e.target.value))}
              className="bg-transparent text-white font-bold focus:outline-none cursor-pointer"
            >
              <option value={15} className="bg-slate-950">15 tirages</option>
              <option value={20} className="bg-slate-950">20 tirages</option>
              <option value={35} className="bg-slate-950">35 tirages</option>
              <option value={50} className="bg-slate-950">50 tirages</option>
            </select>
          </div>

          <button
            type="button"
            onClick={() => handleSaveMorphSlot("Stable")}
            className="px-3 py-1.5 text-[11px] font-mono font-bold bg-slate-900 hover:bg-slate-800 text-emerald-300 border border-emerald-500/30 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Save size={13} /> Ancrer A
          </button>
          <button
            type="button"
            onClick={() => handleSaveMorphSlot("Chaotique")}
            className="px-3 py-1.5 text-[11px] font-mono font-bold bg-slate-900 hover:bg-slate-800 text-rose-300 border border-rose-500/30 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Save size={13} /> Ancrer B
          </button>
          <button
            type="button"
            onClick={handleSetActivePrediction}
            disabled={!simPrediction}
            className="px-3 py-1.5 text-[11px] font-mono font-bold bg-indigo-950/70 hover:bg-indigo-900/70 text-indigo-200 border border-indigo-500/40 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
          >
            <CheckCircle2 size={13} /> Activer Prédiction
          </button>
          <button
            type="button"
            onClick={() => void handleCommitWeightsTransaction()}
            disabled={isApplyingWeights}
            className="px-3 py-1.5 text-[11px] font-mono font-bold bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-400/40 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <Zap size={13} /> {isApplyingWeights ? "Transaction..." : "Appliquer Poids"}
          </button>
        </div>
      </div>

      {/* Unified OOS Contract Comparison: Baseline vs Counterfactual */}
      <OosBenchmarkContractStrip
        metrics={counterfactualOos}
        baselineMetrics={baselineOos}
        title={`Contrat OOS Contrefactuel vs Baseline (${drawName})`}
        subtitle="Mesure causale pas-à-pas sur les 24 canaux actifs : Hit Lift, Brier Skill % et Stabilité de régime comparés aux poids globaux."
        sourceLabel="Simulateur What-If"
        onSaveScenario={handleSaveVaultScenario}
        onExportJSON={handleExportJSON}
        onExportPDF={handleExportPDF}
        onOpenReplay={() => setPendingReplayScenario(buildWhatIfRecord())}
        savedNotice={savedNotice}
      />

      {/* Scenario Morphing Slider */}
      <div className="bg-slate-950/95 border border-slate-800 p-5 rounded-2xl space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
          <span className="font-bold text-indigo-400 uppercase tracking-wider flex items-center gap-2">
            <GitMerge size={15} /> Morphing Continu entre Ancres (α ∈ [0, 1])
          </span>
          <span className="text-emerald-400 font-bold bg-slate-900 px-2.5 py-1 rounded border border-slate-800 tabular-nums">
            α = {(morphAlpha * 100).toFixed(0)}% [{scenarioAKey} → {scenarioBKey}]
          </span>
        </div>

        <div className="flex items-center gap-4">
          <span className="text-xs font-mono font-bold text-slate-400 w-24 text-right truncate">
            {scenarioAKey}
          </span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={morphAlpha}
            onChange={(e) => handleMorphChange(parseFloat(e.target.value))}
            className="w-full h-2 bg-slate-900 rounded appearance-none cursor-pointer accent-indigo-500"
          />
          <span className="text-xs font-mono font-bold text-slate-400 w-24 truncate">
            {scenarioBKey}
          </span>
        </div>
      </div>

      <BezierModulatorSection
        bezierCP={bezierCP}
        activePreset={activePreset}
        baselineEfficiency={baselineOos.atLeastOneHitRatePct}
        currentEfficiency={counterfactualOos.atLeastOneHitRatePct}
        partialDerivatives={partialDerivatives}
        onStartDragCP={setIsDraggingCP}
        onApplyPreset={applyPreset}
      />

      {bifurcations.length > 0 && (
        <div className="bg-amber-950/50 border border-amber-500/40 p-4 rounded-xl flex items-start gap-3 text-amber-200 text-xs">
          <AlertTriangle className="size-5 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <span className="font-mono font-bold text-amber-300 uppercase tracking-wider block text-[11px]">
              ▲ Point de Bifurcation Détecté (Bascule d'Attracteur)
            </span>
            <p className="text-[11px] leading-relaxed text-amber-100/90">
              Une variation différentielle sur{" "}
              <strong className="text-amber-300">
                {LABELS[bifurcations[0].algoKey] || bifurcations[0].algoKey}
              </strong>{" "}
              bascule l'attracteur dominant du N°{bifurcations[0].rankFlipBallFrom} vers le N°
              {bifurcations[0].rankFlipBallTo}.
            </p>
          </div>
        </div>
      )}

      <div className="grid lg:grid-cols-12 gap-6">
        <WeightSlidersPanel
          customWeights={customWeights}
          labels={LABELS}
          hasMachine={hasMachine}
          onWeightChange={handleWeightChange}
          onReset={() => {
            const reset = sanitizeWeightsForDraw(drawName, globalWeights);
            setCustomWeights(reset);
            void runSimulation(reset);
          }}
        />

        <div className="lg:col-span-8 space-y-6">
          <SensitivityAndCouplingGrid
            isSimulating={isSimulating}
            klDivergence={klDivergence}
            suggested={suggested}
            chartData={chartData}
            jacobianSensitivities={jacobianSensitivities}
            hessianAlgoA={hessianAlgoA}
            hessianAlgoB={hessianAlgoB}
            hessianCouplingVal={hessianCouplingVal}
            globalWeights={customWeights}
            labels={LABELS}
            onChangeHessianAlgoA={setHessianAlgoA}
            onChangeHessianAlgoB={setHessianAlgoB}
          />

          <CounterfactualStressSection
            inverseTargetBall={inverseTargetBall}
            inverseResult={inverseResult}
            isCalculatingInverse={isCalculatingInverse}
            mcResults={mcResults}
            isMonteCarloRunning={isMonteCarloRunning}
            labels={LABELS}
            onChangeTargetBall={setInverseTargetBall}
            onRunInverse={handleRunInverseWhatIf}
            onApplyInverseWeights={handleApplyInverseWeights}
            onRunMonteCarlo={handleRunMonteCarlo}
          />
        </div>
      </div>
    </div>
  );
};

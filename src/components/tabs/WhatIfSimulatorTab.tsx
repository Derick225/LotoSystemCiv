import React, { useState, useEffect, useMemo, useCallback } from "react";
import { useNexusStore } from "../../store/useNexusStore";
import { generateMasterPrediction } from "../../services/prediction/predictionFacade";
import { Prediction, AlgoWeights } from "../../types";
import { AlgoKey } from "../../shared/prediction.types";
import {
  Sliders,
  Save,
  GitMerge,
  AlertTriangle,
} from "lucide-react";
import { debounce } from "lodash";
import { useToast } from "../ui/Toast";
import { audioEngine } from "../../utils/audioEngine";
import { useAlgorithmSync } from "../../hooks/useAlgorithmSync";
import {
  computeFullJacobianMatrix,
  computeKLDivergenceAsync,
  normalizeGridToSimplex,
  interpolateScenarios,
  findInverseWhatIfWeights,
  detectBifurcationPoints,
  runMonteCarloStressTestAsync,
  computeHessianCoupling,
  InverseWhatIfResult,
  BifurcationPoint,
  MonteCarloStressResult,
} from "../../services/simulation/whatIfEngine";
import { applyBezierToWeights } from "./whatIf/whatIfUtils";
import { BezierModulatorSection } from "./whatIf/BezierModulatorSection";
import { WeightSlidersPanel } from "./whatIf/WeightSlidersPanel";
import { SensitivityAndCouplingGrid } from "./whatIf/SensitivityAndCouplingGrid";
import { CounterfactualStressSection } from "./whatIf/CounterfactualStressSection";

export const WhatIfSimulatorTab: React.FC<{ drawName: string }> = ({
  drawName,
}) => {
  const history = useNexusStore((state) => state.history);
  const { weights: globalWeights, labels: LABELS } = useAlgorithmSync();
  const temporalDepth = useNexusStore((state) => state.temporalDepth);

  const [customWeights, setCustomWeights] =
    useState<AlgoWeights>(globalWeights);
  const [basePrediction, setBasePrediction] = useState<Prediction | null>(null);
  const [simPrediction, setSimPrediction] = useState<Prediction | null>(null);
  const [isSimulating, setIsSimulating] = useState(false);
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

  // Inverse What-If State
  const [inverseTargetBall, setInverseTargetBall] = useState<number>(77);
  const [inverseResult, setInverseResult] =
    useState<InverseWhatIfResult | null>(null);
  const [isCalculatingInverse, setIsCalculatingInverse] =
    useState<boolean>(false);

  // Monte Carlo Stress Test
  const [mcResults, setMcResults] = useState<MonteCarloStressResult[]>([]);
  const [isMonteCarloRunning, setIsMonteCarloRunning] =
    useState<boolean>(false);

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

  // Mini-Backtest Metrics State
  const [baselineEfficiency, setBaselineEfficiency] = useState<number>(0);
  const [currentEfficiency, setCurrentEfficiency] = useState<number>(0);
  const [partialDerivatives, setPartialDerivatives] = useState<
    Array<{ name: string; key: AlgoKey; value: number }>
  >([]);

  useEffect(() => {
    setCustomWeights(globalWeights);
  }, [globalWeights]);

  // Initial Base Prediction
  useEffect(() => {
    let isMounted = true;
    const loadBase = async () => {
      try {
        const base = await generateMasterPrediction(
          drawName,
          history,
          temporalDepth,
          globalWeights,
          undefined,
          undefined,
          true,
        );
        if (isMounted) {
          setBasePrediction(base);
          setSimPrediction(base);
        }
      } catch (err) {
        console.error("Error loading base prediction:", err);
      }
    };
    loadBase();
    return () => {
      isMounted = false;
    };
  }, [drawName, history, temporalDepth, globalWeights]);

  // Function to evaluate grid scores across all 25 canonical AlgoKeys for a specific history slice
  const evalGridScoresForHistory = useCallback(
    (w: AlgoWeights, histSlice: typeof history): number[] => {
      const scores = new Array(90).fill(0);
      const keys = Object.values(AlgoKey);
      const totalDraws = Math.max(1, histSlice.length);
      const scaleT0 = 18;
      const shortWin = Math.max(1, Math.min(5, totalDraws));
      const midWin = Math.max(1, Math.min(scaleT0, totalDraws));

      const freqMap = new Int32Array(91);
      const shortFreq = new Int32Array(91);
      const midFreq = new Int32Array(91);
      const lastSeen = new Int32Array(91).fill(totalDraws);
      const coOccur = new Int32Array(91);
      const markovHits = new Int32Array(91);

      const lastWinners = (histSlice[0]?.gagnants || []).filter((n) => n >= 1 && n <= 90);
      const lastMachine = (histSlice[0]?.machine || []).filter((n) => n >= 1 && n <= 90);
      const hasMachine = histSlice.some((d) => Array.isArray(d.machine) && d.machine.length > 0);
      const lastSet = new Set(lastWinners);
      const lastMachSet = new Set(lastMachine);

      for (let idx = 0; idx < histSlice.length; idx++) {
        const g = histSlice[idx]?.gagnants;
        if (!Array.isArray(g)) continue;
        const prev = histSlice[idx + 1]?.gagnants;
        const prevHasLast = Array.isArray(prev) && prev.some((p) => lastSet.has(p));
        let hasLastInCurr = false;
        for (const n of g) {
          if (n >= 1 && n <= 90) {
            freqMap[n]++;
            if (idx < shortWin) shortFreq[n]++;
            if (idx < midWin) midFreq[n]++;
            if (idx < lastSeen[n]) lastSeen[n] = idx;
            if (lastSet.has(n)) hasLastInCurr = true;
            if (prevHasLast) markovHits[n]++;
          }
        }
        if (hasLastInCurr) {
          for (const n of g) {
            if (n >= 1 && n <= 90 && !lastSet.has(n)) coOccur[n]++;
          }
        }
      }

      const omega = (2 * Math.PI) / Math.max(3, Math.floor(totalDraws / 3));
      const omega18 = (2 * Math.PI) / scaleT0;
      const specDepth = Math.min(histSlice.length, scaleT0 * 2);

      for (let num = 1; num <= 90; num++) {
        const fRatio = freqMap[num] / totalDraws;
        const gVal = lastSeen[num];
        const gapDecay = Math.exp(-gVal / scaleT0);
        const momVal = Math.max(0, Math.min(1, 0.5 + (shortFreq[num] / shortWin - fRatio)));
        const trendVal = Math.max(0, Math.min(1, 0.5 + (midFreq[num] / midWin - fRatio)));
        const markovVal = markovHits[num] / Math.max(1, totalDraws - 1);
        const expectedGap = totalDraws / Math.max(1, freqMap[num]);
        const bayesVal = fRatio / (1.0 + Math.abs(gVal - expectedGap) / scaleT0);
        const affVal = coOccur[num] / Math.max(1, totalDraws);
        const jaccardVal = coOccur[num] / (freqMap[num] + lastWinners.length + 1);

        const row = Math.floor((num - 1) / 10);
        const col = (num - 1) % 10;
        let minGrid = 10;
        let shadowAcc = 0;
        for (const lw of lastWinners) {
          const lr = Math.floor((lw - 1) / 10);
          const lc = (lw - 1) % 10;
          const dist = Math.hypot(row - lr, col - lc);
          if (dist < minGrid) minGrid = dist;
          shadowAcc += Math.exp(-(dist * dist) / scaleT0);
        }
        const spatialVal = lastWinners.length > 0 ? Math.exp(-minGrid / Math.sqrt(scaleT0)) : 5 / 90;
        const shadowVal = lastWinners.length > 0 ? shadowAcc / lastWinners.length : 5 / 90;

        let re = 0;
        let im = 0;
        let wav18 = 0;
        for (let s = 0; s < specDepth; s++) {
          if (histSlice[s]?.gagnants?.includes(num)) {
            re += Math.cos(omega * s);
            im += Math.sin(omega * s);
            wav18 += Math.cos(omega18 * s) * Math.exp(-s / scaleT0);
          }
        }
        const spectralVal = specDepth > 0 ? Math.hypot(re, im) / specDepth : 0.5;
        const waveletVal = 0.5 + 0.5 * Math.tanh(wav18);
        const mir91 = 91 - num;
        const neighborHit = lastWinners.some((lw) => Math.abs(lw - num) === 1 || lw === mir91) ? 1 : 0;
        const fractalVal = Math.exp(-Math.abs(shortFreq[num] / shortWin - fRatio));

        let s = 0;
        for (const k of keys) {
          const rawW = w[k] ?? 0;
          const weightVal = !hasMachine && k === AlgoKey.MACHINE_TRANSFER ? 0 : rawW;
          if (weightVal <= 0) continue;

          let featVal = 0;
          switch (k) {
            case AlgoKey.FREQUENCY: featVal = fRatio * 5; break;
            case AlgoKey.GAPS: featVal = gapDecay; break;
            case AlgoKey.SPECTRAL: featVal = spectralVal; break;
            case AlgoKey.MARKOV: featVal = markovVal; break;
            case AlgoKey.BAYES: featVal = bayesVal; break;
            case AlgoKey.MOMENTUM: featVal = momVal; break;
            case AlgoKey.AFFINITY: featVal = affVal; break;
            case AlgoKey.SPATIAL: featVal = spatialVal; break;
            case AlgoKey.TEMPORAL: featVal = 0.5 * gapDecay + 0.5 * momVal; break;
            case AlgoKey.FRACTAL: featVal = fractalVal; break;
            case AlgoKey.SHADOW_PROBABILITY: featVal = shadowVal; break;
            case AlgoKey.NETWORK_CORRELATION: featVal = 0.5 * affVal + 0.5 * shadowVal; break;
            case AlgoKey.ECHO_STATE: featVal = 0.5 * markovVal + 0.5 * trendVal; break;
            case AlgoKey.GAP_SEQUENCE: featVal = 0.5 * spatialVal + 0.5 * shadowVal; break;
            case AlgoKey.DERIVED_NEIGHBOR: featVal = 0.5 * spatialVal + 0.5 * neighborHit; break;
            case AlgoKey.GAP_PATTERN: featVal = 0.5 * momVal + 0.5 * gapDecay; break;
            case AlgoKey.SEQUENCE_PATTERN: featVal = 0.5 * fractalVal + 0.5 * trendVal; break;
            case AlgoKey.GAP_CADENCE: featVal = 0.5 * bayesVal + 0.5 * waveletVal; break;
            case AlgoKey.GAP_TREND: featVal = trendVal; break;
            case AlgoKey.INTER_MONTHLY_RESONANCE: featVal = waveletVal; break;
            case AlgoKey.ISOLATION_ANOMALY: featVal = Math.abs(shortFreq[num] / shortWin - fRatio); break;
            case AlgoKey.GAP_BAND_SEQUENCE: featVal = 0.5 * gapDecay + 0.5 * bayesVal; break;
            case AlgoKey.MACHINE_TRANSFER: featVal = hasMachine && lastMachSet.has(num) ? 1.0 : 0.0; break;
            case AlgoKey.INTER_DRAW_RESONANCE: featVal = 0.6 * markovVal + 0.4 * (lastWinners.includes(mir91) ? 1 : spectralVal); break;
            case AlgoKey.JACCARD: featVal = jaccardVal; break;
          }
          s += weightVal * (featVal * 100);
        }
        scores[num - 1] = Math.max(1.0, s);
      }
      return scores;
    },
    [],
  );

  const evalGridScores = useCallback(
    (w: AlgoWeights): number[] => {
      return evalGridScoresForHistory(w, history);
    },
    [history, evalGridScoresForHistory],
  );

  // Main Simulation Handler
  const runSimulation = useCallback(
    async (weights: AlgoWeights) => {
      setIsSimulating(true);
      try {
        const pred = await generateMasterPrediction(
          drawName,
          history,
          temporalDepth,
          weights,
          undefined,
          undefined,
          true,
        );
        setSimPrediction(pred);

        // 1. Compute Full Jacobian Matrix (Central Differences)
        const evalProbabilities = (w: AlgoWeights) =>
          normalizeGridToSimplex(evalGridScores(w));
        const { algoSensitivities } = computeFullJacobianMatrix(
          weights,
          evalProbabilities,
          0.02,
        );

        const formattedSensitivities = algoSensitivities
          .slice(0, 6)
          .map((s) => ({
            name: LABELS[s.key] || s.key,
            sensitivity: s.sensitivity,
          }));
        setJacobianSensitivities(formattedSensitivities);

        // 2. Compute KL Divergence (Stability) via WASM Worker Pool
        if (basePrediction) {
          const pBase = normalizeGridToSimplex(evalGridScores(globalWeights));
          const pSim = normalizeGridToSimplex(evalGridScores(weights));
          const kl = await computeKLDivergenceAsync(pBase, pSim);
          setKlDivergence(kl);
        }

        // 3. Detect Bifurcation Points (Catastrophe Theory)
        const evalTopCandidates = (w: AlgoWeights) => {
          const sc = evalGridScores(w);
          const indexed = sc.map((val, idx) => ({ ball: idx + 1, val }));
          indexed.sort((a, b) => b.val - a.val);
          return indexed.map((x) => x.ball);
        };
        const bifurcs = detectBifurcationPoints(
          weights,
          evalTopCandidates,
          0.03,
        );
        setBifurcations(bifurcs);

        // 4. Compute 2nd Order Hessian Coupling
        const evalTop1Score = (w: AlgoWeights) => {
          const sc = evalGridScores(w);
          return Math.max(...sc);
        };
        const hessVal = computeHessianCoupling(
          weights,
          hessianAlgoA,
          hessianAlgoB,
          evalTop1Score,
          0.03,
        );
        setHessianCouplingVal(hessVal);
      } catch (error) {
        console.error("Simulation error:", error);
        showToast("Erreur lors de la simulation", "error");
      } finally {
        setIsSimulating(false);
      }
    },
    [
      drawName,
      history,
      temporalDepth,
      evalGridScores,
      LABELS,
      basePrediction,
      globalWeights,
      hessianAlgoA,
      hessianAlgoB,
      showToast,
    ],
  );

  const debouncedRunSimulation = useMemo(
    () => debounce((w: AlgoWeights) => runSimulation(w), 250),
    [runSimulation],
  );

  useEffect(() => {
    return () => {
      debouncedRunSimulation.cancel();
    };
  }, [debouncedRunSimulation]);

  // Mini-Backtest over the last 15 draws
  const runMiniBacktest = useCallback(
    (w: AlgoWeights): number => {
      if (history.length < 5) return 0;
      const N = Math.min(15, history.length - 1);
      let successSum = 0;
      let count = 0;

      for (let d = 0; d < N; d++) {
        const targetDraw = history[d];
        const histSlice = history.slice(d + 1);
        if (histSlice.length < 5) continue;

        const rawScores = evalGridScoresForHistory(w, histSlice);

        const indexed = rawScores.map((score, idx) => ({
          ball: idx + 1,
          score,
        }));
        indexed.sort((a, b) => b.score - a.score);
        const top10 = indexed.slice(0, 10).map((x) => x.ball);

        if (Array.isArray(targetDraw.gagnants)) {
          const hits = targetDraw.gagnants.filter((num) =>
            top10.includes(num),
          ).length;
          successSum += hits / targetDraw.gagnants.length;
          count++;
        }
      }
      return count > 0 ? (successSum / count) * 100 : 0;
    },
    [history, evalGridScoresForHistory],
  );

  // Dragging event listeners effect for the Bezier Editor
  useEffect(() => {
    if (isDraggingCP === null) return;

    const handleWindowMouseMove = (e: MouseEvent) => {
      const svgEl = document.getElementById("bezier-svg");
      if (!svgEl) return;
      const rect = svgEl.getBoundingClientRect();
      const x = Math.max(
        0,
        Math.min(1, (e.clientX - rect.left) / rect.width),
      );
      const y = Math.max(
        0,
        Math.min(1, 1 - (e.clientY - rect.top) / rect.height),
      );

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
        );
        setCustomWeights(modulated);
        debouncedRunSimulation(modulated);
        return updated;
      });
      setActivePreset("custom");
    };

    const handleWindowMouseUp = () => {
      setIsDraggingCP(null);
    };

    window.addEventListener("mousemove", handleWindowMouseMove);
    window.addEventListener("mouseup", handleWindowMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleWindowMouseMove);
      window.removeEventListener("mouseup", handleWindowMouseUp);
    };
  }, [isDraggingCP, globalWeights, debouncedRunSimulation]);

  useEffect(() => {
    if (isDraggingCP === null) return;

    const handleWindowTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 0) return;
      const svgEl = document.getElementById("bezier-svg");
      if (!svgEl) return;
      const rect = svgEl.getBoundingClientRect();
      const touch = e.touches[0];
      const x = Math.max(
        0,
        Math.min(1, (touch.clientX - rect.left) / rect.width),
      );
      const y = Math.max(
        0,
        Math.min(1, 1 - (touch.clientY - rect.top) / rect.height),
      );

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
        );
        setCustomWeights(modulated);
        debouncedRunSimulation(modulated);
        return updated;
      });
      setActivePreset("custom");
    };

    const handleWindowTouchEnd = () => {
      setIsDraggingCP(null);
    };

    window.addEventListener("touchmove", handleWindowTouchMove, {
      passive: false,
    });
    window.addEventListener("touchend", handleWindowTouchEnd);
    return () => {
      window.removeEventListener("touchmove", handleWindowTouchMove);
      window.removeEventListener("touchend", handleWindowTouchEnd);
    };
  }, [isDraggingCP, globalWeights, debouncedRunSimulation]);

  // Compute baseline mini-backtest efficiency
  useEffect(() => {
    if (history.length >= 5) {
      const baseEff = runMiniBacktest(globalWeights);
      setBaselineEfficiency(parseFloat(baseEff.toFixed(1)));
    }
  }, [history, globalWeights, runMiniBacktest]);

  // Compute current efficiency and partial derivatives
  useEffect(() => {
    if (history.length >= 5) {
      const curEff = runMiniBacktest(customWeights);
      setCurrentEfficiency(parseFloat(curEff.toFixed(1)));

      const coreAlgos = [
        AlgoKey.FREQUENCY,
        AlgoKey.GAPS,
        AlgoKey.SPECTRAL,
        AlgoKey.MARKOV,
      ];
      const eps = 0.05;

      const derivs = coreAlgos.map((key) => {
        const perturbedWeights = {
          ...customWeights,
          [key]: (customWeights[key] || 0) + eps,
        };
        const sum =
          Object.values(perturbedWeights).reduce((a, b) => a + b, 0) || 1;
        const normalizedPerturbed: Record<string, number> = {};
        Object.keys(perturbedWeights).forEach((k) => {
          normalizedPerturbed[k] = (perturbedWeights[k as AlgoKey] || 0) / sum;
        });

        const perturbedEff = runMiniBacktest(
          normalizedPerturbed as AlgoWeights,
        );
        const deriv = (perturbedEff - curEff) / eps;

        return {
          name: LABELS[key] || key,
          key,
          value: parseFloat(deriv.toFixed(2)),
        };
      });

      setPartialDerivatives(derivs);
    }
  }, [history, customWeights, runMiniBacktest, LABELS]);

  // Bezier preset application helper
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
    );
    setCustomWeights(modulated);
    debouncedRunSimulation(modulated);
  };

  const handleWeightChange = (key: string, value: number) => {
    const newWeights = { ...customWeights, [key]: value };
    setCustomWeights(newWeights);
    debouncedRunSimulation(newWeights);
  };

  // Scenario Management & Morphing
  const handleSaveScenario = (name: string) => {
    if (!name) return;
    setScenarios((prev) => ({ ...prev, [name]: customWeights }));
    showToast(`Scénario "${name}" sauvegardé avec succès`, "success");
    audioEngine.play("success");
  };

  const handleMorphChange = (newAlpha: number) => {
    setMorphAlpha(newAlpha);
    const wA = scenarios[scenarioAKey] || globalWeights;
    const wB = scenarios[scenarioBKey] || globalWeights;
    const interpolated = interpolateScenarios(wA, wB, newAlpha);
    setCustomWeights(interpolated);
    debouncedRunSimulation(interpolated);
  };

  // Inverse What-If Solver Trigger
  const handleRunInverseWhatIf = () => {
    setIsCalculatingInverse(true);
    audioEngine.play("click");

    setTimeout(() => {
      const result = findInverseWhatIfWeights(
        inverseTargetBall,
        customWeights,
        evalGridScores,
        40,
      );
      setInverseResult(result);
      setIsCalculatingInverse(false);
      showToast(
        `Inverse What-If résolu pour N°${inverseTargetBall} (Rang atteint : #${result.achievableRank})`,
        "success",
      );
      audioEngine.play("success");
    }, 300);
  };

  // Apply Inverse Weights
  const handleApplyInverseWeights = () => {
    if (!inverseResult) return;
    setCustomWeights(inverseResult.optimalWeights);
    void runSimulation(inverseResult.optimalWeights);
    showToast(
      `Poids optimaux appliqués pour le N°${inverseTargetBall}`,
      "info",
    );
  };

  // Monte Carlo Stress Test Trigger (non-blocking via WASM Worker Pool)
  const handleRunMonteCarlo = async () => {
    setIsMonteCarloRunning(true);
    audioEngine.play("click");

    try {
      const results = await runMonteCarloStressTestAsync(
        customWeights,
        evalGridScores,
        120,
        0.05,
      );
      setMcResults(results);
      showToast(
        "Test de stress Monte Carlo achevé (120 itérations stochastiques)",
        "success",
      );
      audioEngine.play("success");
    } catch {
      showToast("Erreur lors du test de stress Monte Carlo", "error");
    } finally {
      setIsMonteCarloRunning(false);
    }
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
    <div className="space-y-6 max-w-7xl mx-auto p-4 md:p-6 animate-fade-in text-slate-100">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 bg-slate-900/90 border border-slate-800 p-5 rounded-3xl backdrop-blur-md shadow-2xl">
        <div>
          <h2 className="text-xl md:text-2xl font-black text-white flex items-center gap-3">
            <Sliders className="text-indigo-400 size-6" />
            Simulateur What-If Continu & Analyse Contrefactuelle
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Inférence différentiable continue, Dérivées Jacobiennes,
            Interpolation de Scénarios & Recherche Inversée
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => handleSaveScenario("Stable")}
            className="px-3.5 py-2 text-xs font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded-xl hover:bg-emerald-500/30 flex items-center gap-1.5 transition-all cursor-pointer"
          >
            <Save size={14} /> Sauver Scenario A (Stable)
          </button>
          <button
            onClick={() => handleSaveScenario("Chaotique")}
            className="px-3.5 py-2 text-xs font-bold bg-rose-500/20 text-rose-300 border border-rose-500/30 rounded-xl hover:bg-rose-500/30 flex items-center gap-1.5 transition-all cursor-pointer"
          >
            <Save size={14} /> Sauver Scenario B (Chaotique)
          </button>
        </div>
      </div>

      {/* Scenario Morphing Slider (Continuous Interpolation) */}
      <div className="bg-slate-900/80 border border-indigo-500/30 p-5 rounded-3xl shadow-xl space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-black text-indigo-400 uppercase tracking-widest flex items-center gap-2">
            <GitMerge size={16} /> Moteur Morphing de Scénarios (Interpolation α)
          </span>
          <span className="font-mono text-emerald-400 font-bold bg-emerald-950 px-2.5 py-1 rounded-lg border border-emerald-800">
            α = {(morphAlpha * 100).toFixed(0)}% [{scenarioAKey} ➔{" "}
            {scenarioBKey}]
          </span>
        </div>

        <div className="flex items-center gap-4">
          <span className="text-xs font-bold text-slate-400 w-24 text-right truncate">
            {scenarioAKey}
          </span>
          <input
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={morphAlpha}
            onChange={(e) => handleMorphChange(parseFloat(e.target.value))}
            className="w-full h-2.5 bg-slate-950 rounded-lg appearance-none cursor-pointer accent-indigo-500"
          />
          <span className="text-xs font-bold text-slate-400 w-24 truncate">
            {scenarioBKey}
          </span>
        </div>
      </div>

      {/* SECTION MODULATEUR DE BÉZIER & MINI BACKTEST HISTORIQUE */}
      <BezierModulatorSection
        bezierCP={bezierCP}
        activePreset={activePreset}
        baselineEfficiency={baselineEfficiency}
        currentEfficiency={currentEfficiency}
        partialDerivatives={partialDerivatives}
        onStartDragCP={setIsDraggingCP}
        onApplyPreset={applyPreset}
      />

      {/* Bifurcation Alert (Catastrophe Theory) */}
      {bifurcations.length > 0 && (
        <div className="bg-amber-950/80 border border-amber-500/50 p-4 rounded-2xl flex items-start gap-3 text-amber-200 text-xs shadow-xl animate-pulse">
          <AlertTriangle className="size-5 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <span className="font-black text-amber-400 uppercase tracking-wider block text-[11px]">
              Alerte Point de Bifurcation Détecté (Théorie des Catastrophes)
            </span>
            <p className="text-[11px] leading-relaxed text-amber-200/90">
              Une micro-variation de slider provoque un basculement d'attracteur
              : L'algorithme{" "}
              <span className="font-bold text-amber-300">
                {LABELS[bifurcations[0].algoKey] || bifurcations[0].algoKey}
              </span>{" "}
              a fait sauter la boule gagnante du N°
              {bifurcations[0].rankFlipBallFrom} vers le N°
              {bifurcations[0].rankFlipBallTo}.
            </p>
          </div>
        </div>
      )}

      <div className="grid lg:grid-cols-12 gap-6">
        <WeightSlidersPanel
          customWeights={customWeights}
          labels={LABELS}
          onWeightChange={handleWeightChange}
          onReset={() => {
            setCustomWeights(globalWeights);
            void runSimulation(globalWeights);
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
            globalWeights={globalWeights}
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

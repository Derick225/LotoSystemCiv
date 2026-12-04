import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useNexusStore } from "../store/useNexusStore";
import {
  Clock,
  Play,
  Pause,
  Calendar,
  TrendingUp,
  Sliders,
  ShieldCheck,
  Target,
  Cpu,
  RotateCcw,
} from "lucide-react";
import { AlgoKey, AlgoWeights, DrawResult, ScoreBreakdown } from "../types";
import { useToast } from "./ui/Toast";
import { audioEngine } from "../utils/audioEngine";
import { purifyHistoryForDraw } from "../utils/arrayUtils";
import { generateMasterPrediction } from "../services/prediction/predictionFacade";
import { runForensicAutopsy } from "../services/postPredictionAnalysisService";
import {
  normalizeWeights,
  adjustWeightsForRegime,
} from "../services/prediction/weightsManager";
import {
  computeRobustHurst,
  calculateShannonEntropy,
} from "../services/mathCore";
import { applyOptimizedWeights } from "../services/prediction/optimizationController";

interface ForensicTimeMachineProps {
  drawName: string;
  history: DrawResult[];
  currentWeights: AlgoWeights;
}

const H0_MEAN_HITS = 5.0 / 18.0;
const H0_HIT_RATE_PCT = (1.0 - (85 * 84 * 83 * 82 * 81) / (90 * 89 * 88 * 87 * 86)) * 100;
const H0_BRIER = (5.0 / 90.0) * (85.0 / 90.0);
const H0_LOG_LOSS =
  -((5.0 / 90.0) * Math.log(5.0 / 90.0) + (85.0 / 90.0) * Math.log(85.0 / 90.0));
const BETA0_5_90 = Math.log(5.0 / 85.0);
const GAMMA_5_90 = Math.log(85.0 / 5.0);

function computeStepProperScores(
  breakdown: Record<number, ScoreBreakdown> | undefined,
  weights: AlgoWeights,
  actualWinners: number[]
): { brier: number; logLoss: number } {
  const actualSet = new Set(actualWinners);
  const scores = new Float64Array(91);
  let sumS = 0;
  for (let n = 1; n <= 90; n++) {
    const bd = breakdown?.[n];
    let weightedSum = 0;
    let weightTotal = 0;
    if (bd) {
      for (const [k, rawVal] of Object.entries(bd)) {
        if (typeof rawVal === "number" && Number.isFinite(rawVal)) {
          const w = Number(weights[k as AlgoKey]);
          const safeW = Number.isFinite(w) && w > 0 ? w : 0;
          if (safeW > 0) {
            weightedSum += safeW * (rawVal / 100.0);
            weightTotal += safeW;
          }
        }
      }
    }
    const s = weightTotal > 0 ? weightedSum / weightTotal : 5.0 / 90.0;
    scores[n] = s;
    sumS += s;
  }
  const meanS = sumS / 90.0;
  let brierSum = 0;
  let logLossSum = 0;
  for (let n = 1; n <= 90; n++) {
    const z = BETA0_5_90 + GAMMA_5_90 * (scores[n] - meanS);
    const p = 1.0 / (1.0 + Math.exp(-Math.min(30, Math.max(-30, z))));
    const pClamped = Math.min(1.0 - 1e-9, Math.max(1e-9, p));
    const y = actualSet.has(n) ? 1.0 : 0.0;
    brierSum += (p - y) * (p - y);
    logLossSum -= y * Math.log(pClamped) + (1.0 - y) * Math.log(1.0 - pClamped);
  }
  return { brier: brierSum / 90.0, logLoss: logLossSum / 90.0 };
}

export const ForensicTimeMachine: React.FC<ForensicTimeMachineProps> = ({
  drawName,
  history,
  currentWeights,
}) => {
  const { showToast } = useToast();
  const temporalDepth = useNexusStore((state) => state.temporalDepth);
  const isForensicOptimized = useNexusStore(
    (state) => state.isForensicOptimized,
  );
  const updateGlobalWeights = useNexusStore(
    (state) => state.updateGlobalWeights,
  );

  const drawHistory = useMemo(() => {
    return purifyHistoryForDraw(drawName, history);
  }, [history, drawName]);

  const [historicalIndex, setHistoricalIndex] = useState<number>(0);
  const [isSimulating, setIsSimulating] = useState(false);
  const [isWalkForwarding, setIsWalkForwarding] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1000); // ms per step
  const [isCalibrating, setIsCalibrating] = useState(false);
  const [sandboxWeights, setSandboxWeights] = useState<AlgoWeights | null>(null);
  const simulationSeqRef = useRef<number>(0);
  const isWalkForwardingRef = useRef<boolean>(isWalkForwarding);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    isWalkForwardingRef.current = isWalkForwarding;
  }, [isWalkForwarding]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      simulationSeqRef.current++;
    };
  }, []);

  const activeWeights = sandboxWeights ?? currentWeights;

  useEffect(() => {
    setSandboxWeights(null);
    setWalkForwardStats(null);
  }, [drawName]);

  const [simulationResult, setSimulationResult] = useState<{
    accuracy: number;
    hits: number[];
    predicted: number[];
    actual: number[];
    confidence: number;
    brierScore: number;
    logLoss: number;
    xapExp?: any[];
    forensicReport?: any;
  } | null>(null);

  const [walkForwardStats, setWalkForwardStats] = useState<{
    isActive: boolean;
    history: {
      date: string;
      hits: number;
      accuracy: number;
      brierScore: number;
      logLoss: number;
      predicted: number[];
      actual: number[];
    }[];
  } | null>(null);

  const targetDraw = useMemo(() => {
    if (!drawHistory || drawHistory.length <= historicalIndex + 1) return null;
    return drawHistory[historicalIndex];
  }, [drawHistory, historicalIndex]);

  const pastHistory = useMemo(() => {
    if (!drawHistory) return [];
    return drawHistory.slice(historicalIndex + 1);
  }, [drawHistory, historicalIndex]);

  const computeTimeTravelPrediction = useCallback(async (overrideWeights?: AlgoWeights) => {
    if (!targetDraw || pastHistory.length < 5) {
      showToast(
        "Profondeur d'historique insuffisante dans le passé (minimum 5 requis).",
        "error",
      );
      return;
    }
    const seqId = ++simulationSeqRef.current;
    const weightsToUse = overrideWeights ?? activeWeights;
    setIsSimulating(true);
    try {
      const pred = await generateMasterPrediction(
        drawName,
        pastHistory,
        temporalDepth,
        weightsToUse,
        undefined,
        undefined,
        true,
        false,
        0,
        isForensicOptimized,
      );

      if (!mountedRef.current || seqId !== simulationSeqRef.current) return;

      const actualGagnants = Array.isArray(targetDraw?.gagnants) ? targetDraw.gagnants : [];
      const hits = pred.suggestedNumbers.filter((n) =>
        actualGagnants.includes(n),
      );
      const accuracy = actualGagnants.length > 0
        ? Math.round((hits.length / actualGagnants.length) * 100)
        : 0;
      const { brier, logLoss } = computeStepProperScores(pred.breakdown, weightsToUse, actualGagnants);

      // Run instant forensic autopsy for this past draw step
      let forensicReport: any = null;
      try {
        forensicReport = await runForensicAutopsy(
          drawName,
          targetDraw.date,
          pred.suggestedNumbers,
          targetDraw.gagnants,
          pred.breakdown,
          undefined,
          undefined,
          true,
          pastHistory,
        );
      } catch (err) {
        console.warn("Forensic autopsy step warning:", err);
      }

      if (!mountedRef.current || seqId !== simulationSeqRef.current) return;

      setSimulationResult({
        accuracy,
        hits,
        predicted: pred.suggestedNumbers,
        actual: targetDraw.gagnants,
        confidence: pred.confidence,
        brierScore: brier,
        logLoss,
        xapExp: pred.xapExp,
        forensicReport,
      });

      if (isWalkForwardingRef.current) {
        setWalkForwardStats((prev) => {
          if (!prev) return null;
          if (prev.history.some((item) => item.date === targetDraw.date))
            return prev;
          return {
            ...prev,
            history: [
              ...prev.history,
              {
                date: targetDraw.date,
                hits: hits.length,
                accuracy,
                brierScore: brier,
                logLoss,
                predicted: pred.suggestedNumbers,
                actual: targetDraw.gagnants,
              },
            ],
          };
        });
      }
    } catch {
      if (mountedRef.current && seqId === simulationSeqRef.current) {
        showToast("Erreur lors de la simulation temporelle", "error");
      }
    } finally {
      if (mountedRef.current && seqId === simulationSeqRef.current) {
        setIsSimulating(false);
      }
    }
  }, [targetDraw, pastHistory, activeWeights, drawName, temporalDepth, isForensicOptimized, showToast]);

  useEffect(() => {
    computeTimeTravelPrediction();
  }, [computeTimeTravelPrediction]);

  useEffect(() => {
    if (!isWalkForwarding || isSimulating) return;
    const timer = setTimeout(() => {
      setHistoricalIndex((prev) => {
        if (prev > 0) return prev - 1;
        setIsWalkForwarding(false);
        setWalkForwardStats((s) => (s ? { ...s, isActive: false } : null));
        return 0;
      });
    }, playbackSpeed);
    return () => clearTimeout(timer);
  }, [isWalkForwarding, isSimulating, playbackSpeed]);

  const toggleWalkForward = () => {
    if (!isWalkForwarding) {
      setWalkForwardStats({ isActive: true, history: [] });
      setHistoricalIndex(
        Math.min(drawHistory.length - 6, Math.max(10, historicalIndex)),
      );
    } else {
      setWalkForwardStats((s) => (s ? { ...s, isActive: false } : null));
    }
    setIsWalkForwarding(!isWalkForwarding);
    audioEngine.play("click");
  };

  const handleCalibrateWeightsFromHistoryWindow = async () => {
    if (!simulationResult?.forensicReport?.scoreDivergence) {
      showToast("Aucun rapport forensique disponible pour calibrer.", "info");
      return;
    }
    setIsCalibrating(true);
    audioEngine.play("scan");
    try {
      const divergences = simulationResult.forensicReport.scoreDivergence as {
        algo: string;
        impact: number;
      }[];
      const newWeights = { ...activeWeights };
      let adjustedCount = 0;

      // 1. Calcul de la norme RMS du vecteur d'impact pour un pas d'apprentissage AdaGrad déterministe
      const sumSquaredImpact = divergences.reduce(
        (sum, d) => sum + Math.pow(d.impact || 0, 2),
        0,
      );
      const rmsImpact = Math.sqrt(
        sumSquaredImpact / Math.max(1, divergences.length),
      );
      const adaptiveLearningRate = 0.1 / (1.0 + rmsImpact / 50.0);

      (divergences || []).forEach((div) => {
        if (!div) return;
        const key = div.algo as keyof AlgoWeights;
        if (typeof newWeights[key] === "number") {
          const delta = ((div.impact || 0) / 100.0) * adaptiveLearningRate;
          newWeights[key] = newWeights[key] + delta;
          adjustedCount++;
        }
      });

      let calibratedWeights = normalizeWeights(newWeights);

      const historySub = drawHistory.slice(historicalIndex + 1);
      if (historySub.length >= 10) {
        const recentDrawNumbers = historySub
          .slice(0, 20)
          .flatMap((d) => d.gagnants);
        const hurstVal = computeRobustHurst(recentDrawNumbers);
        const entropyVal = calculateShannonEntropy(historySub).normalized;
        const volatilityVal = Math.min(
          100,
          Math.max(0, (1.0 - hurstVal) * 100),
        );

        calibratedWeights = adjustWeightsForRegime(calibratedWeights, {
          regime: hurstVal > 0.55 ? "PERSISTENT" : "CHAOTIQUE",
          hurst: hurstVal,
          entropy: entropyVal,
          volatility: volatilityVal,
        });
      }

      if (adjustedCount > 0) {
        // Isolation bac à sable : applique uniquement en simulation locale Time Machine
        // (zéro écrasement des poids de production depuis un tirage passé unique).
        setSandboxWeights(calibratedWeights);
        audioEngine.play("success");
        showToast(
          `Poids calibrés en bac à sable Time Machine sur ${adjustedCount} algorithmes (T-${historicalIndex}).`,
          "success",
        );
      }
    } catch {
      showToast("Échec de la calibration locale.", "error");
    } finally {
      setIsCalibrating(false);
    }
  };

  const walkForwardSummary = useMemo(() => {
    if (!walkForwardStats || walkForwardStats.history.length === 0) return null;
    const len = walkForwardStats.history.length;
    const totalHits = walkForwardStats.history.reduce((a, b) => a + b.hits, 0);
    const meanBrier =
      walkForwardStats.history.reduce((a, b) => a + b.brierScore, 0) / len;
    const meanLogLoss =
      walkForwardStats.history.reduce((a, b) => a + b.logLoss, 0) / len;
    const brierSkillVsH0 = H0_BRIER > 0 ? (1.0 - meanBrier / H0_BRIER) * 100 : 0;
    const avgHits = (totalHits / len).toFixed(3);
    const successRate = (
      (walkForwardStats.history.filter((h) => h.hits >= 1).length / len) *
      100
    ).toFixed(1);
    return {
      len,
      avgHits,
      successRate,
      meanBrier: meanBrier.toFixed(5),
      meanLogLoss: meanLogLoss.toFixed(5),
      brierSkillVsH0: brierSkillVsH0.toFixed(2),
      canPromote: len >= 10 && brierSkillVsH0 > 0,
    };
  }, [walkForwardStats]);

  const handlePromoteSandboxWeights = async () => {
    if (!sandboxWeights || !walkForwardSummary?.canPromote) return;
    setIsCalibrating(true);
    try {
      const optRes = await applyOptimizedWeights({
        drawName,
        weights: sandboxWeights,
        origin: "SGD_CYBERNETIC",
        performance: {
          brierScore: Number(walkForwardSummary.meanBrier),
          relativeGain: Number(walkForwardSummary.brierSkillVsH0) / 100,
        },
        causalAuditTrail: [
          `Time Machine Walk-Forward OOS sur ${drawName} (N=${walkForwardSummary.len} tirages)`,
          `Brier OOS=${walkForwardSummary.meanBrier} (BSS vs H0: ${walkForwardSummary.brierSkillVsH0}%)`,
        ],
        reason: `Promotion Time Machine OOS (N=${walkForwardSummary.len})`,
        history: drawHistory,
      });
      updateGlobalWeights(optRes.appliedWeights, drawName);
      setSandboxWeights(null);
      audioEngine.play("success");
      showToast("Poids promus via la passerelle ADN sécurisée.", "success");
    } catch {
      showToast("Promotion bloquée par la passerelle ADN.", "error");
    } finally {
      setIsCalibrating(false);
    }
  };

  if (!targetDraw) {
    return (
      <div className="glass-card neural-border p-8 rounded-3xl text-center text-slate-400">
        Pas assez d'historique de tirages disponibles.
      </div>
    );
  }

  return (
    <div className="bg-slate-950 p-6 md:p-8 rounded-[2rem] border border-slate-800/60 shadow-2xl relative overflow-hidden space-y-8">
      {/* HEADER & TIME SLIDER */}
      <div className="flex flex-col md:flex-row gap-6 justify-between items-start">
        <div className="flex-1">
          <div className="inline-flex items-center gap-2 px-3 py-1 bg-fuchsia-500/10 text-fuchsia-400 border border-fuchsia-500/20 font-black text-[9px] rounded-full uppercase tracking-wider mb-4">
            <Clock size={12} /> Machine Temporelle & Autopsie Aveugle
          </div>
          <h3 className="text-2xl font-black text-white uppercase tracking-tight flex items-center gap-2">
            Time Machine Forensic{" "}
            <span className="text-xs text-fuchsia-400 font-mono">v12.0</span>
          </h3>
          <p className="text-[11px] text-slate-400 mt-2">
            Inférence 100% aveugle sur le passé pour tester les performances du
            modèle sans pollution temporelle.
          </p>
        </div>

        <div className="bg-slate-900/60 p-5 rounded-2xl border border-slate-800/80 min-w-[320px]">
          <div className="flex justify-between items-center text-[10px] font-black text-slate-400 mb-3 uppercase">
            <div className="flex items-center gap-2">
              <span>Saut Temporel (-T)</span>
              <button
                onClick={toggleWalkForward}
                className={`flex items-center p-1.5 rounded-full border transition-all ${isWalkForwarding ? "bg-fuchsia-500/20 border-fuchsia-500/50 text-fuchsia-400 animate-pulse" : "bg-slate-800 border-slate-700 hover:text-white"}`}
                title={
                  isWalkForwarding
                    ? "Pause Walk-Forward"
                    : "Démarrer Walk-Forward"
                }
              >
                {isWalkForwarding ? (
                  <Pause size={12} fill="currentColor" />
                ) : (
                  <Play size={12} fill="currentColor" />
                )}
              </button>
            </div>
            <span className="text-fuchsia-400 font-mono font-bold">
              Tirage -{historicalIndex}
            </span>
          </div>

          <input
            type="range"
            min="0"
            max={Math.max(0, drawHistory.length - 6)}
            step="1"
            value={historicalIndex}
            onChange={(e) => setHistoricalIndex(parseInt(e.target.value))}
            className="w-full h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-fuchsia-500 mb-4"
          />

          <div className="flex justify-between items-center text-[9px] font-bold text-slate-400">
            <span>Vitesse Walk-Forward:</span>
            <div className="flex gap-1">
              {[
                { label: "0.5x", val: 2000 },
                { label: "1x", val: 1000 },
                { label: "2.5x", val: 400 },
              ].map((s) => (
                <button
                  key={s.val}
                  onClick={() => setPlaybackSpeed(s.val)}
                  className={`px-2 py-0.5 rounded text-[9px] font-mono transition-colors ${playbackSpeed === s.val ? "bg-fuchsia-500/20 text-fuchsia-300 border border-fuchsia-500/30" : "bg-slate-800 text-slate-400 hover:text-slate-200"}`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* TARGET DRAW vs PREDICTION & METRICS */}
      <div className="bg-slate-900/80 p-6 rounded-3xl border border-slate-800 shadow-xl space-y-6">
        <div className="flex flex-wrap justify-between items-center gap-4">
          <div className="flex items-center gap-2.5 text-xs text-slate-300 font-bold">
            <Calendar size={14} className="text-fuchsia-400" />
            <span>
              Tirage Cible :{" "}
              <strong className="text-white font-mono">
                {targetDraw.date}
              </strong>
            </span>
            {isSimulating && (
              <span className="text-fuchsia-400 animate-pulse text-[10px]">
                Calcul de l'inférence...
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {sandboxWeights && (
              <button
                onClick={() => setSandboxWeights(null)}
                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-[10px] uppercase rounded-xl border border-slate-700 transition-all flex items-center gap-1.5"
              >
                <RotateCcw size={12} />
                Réinitialiser Bac à Sable
              </button>
            )}
            <button
              onClick={handleCalibrateWeightsFromHistoryWindow}
              disabled={isCalibrating || !simulationResult}
              className="px-3.5 py-1.5 bg-fuchsia-600 hover:bg-fuchsia-500 text-white font-black text-[10px] uppercase rounded-xl border border-fuchsia-400/30 shadow-lg transition-all flex items-center gap-2 disabled:opacity-50"
            >
              <Sliders size={12} />
              {isCalibrating
                ? "Calibration..."
                : "Tester Calibration (Bac à Sable)"}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div>
            <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block mb-2">
              Gagnants Réels (T-{historicalIndex})
            </span>
            <div className="flex gap-2">
              {targetDraw.gagnants.slice(0, 5).map((num, idx) => {
                const isHit = simulationResult?.hits.includes(num);
                return (
                  <div
                    key={idx}
                    className={`w-11 h-11 rounded-full border-2 flex items-center justify-center font-bold font-mono text-xs ${isHit ? "border-emerald-500 bg-emerald-500/10 text-emerald-400 shadow-[0_0_15px_rgba(16,185,129,0.25)] animate-bounce" : "border-slate-800 bg-black/40 text-slate-400"}`}
                  >
                    {num}
                  </div>
                );
              })}
            </div>
          </div>

          {simulationResult && (
            <div>
              <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block mb-2">
                Vecteur Suggéré
              </span>
              <div className="flex gap-2">
                {simulationResult.predicted.slice(0, 5).map((num, idx) => {
                  const isHit = targetDraw.gagnants.includes(num);
                  return (
                    <div
                      key={idx}
                      className={`w-11 h-11 rounded-full border-2 flex items-center justify-center font-bold font-mono text-xs ${isHit ? "border-emerald-500 bg-emerald-500/10 text-emerald-400 shadow-[0_0_15px_rgba(16,185,129,0.25)]" : "border-indigo-500/40 bg-indigo-500/5 text-indigo-300"}`}
                    >
                      {num}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* PROPER SCORING (BRIER & LOG-LOSS VS H0) & FORENSIC DIVERGENCE */}
        {simulationResult && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-slate-800/60">
            <div className="bg-slate-950/60 p-4 rounded-2xl border border-slate-800/80 space-y-2">
              <span className="text-[10px] font-black uppercase tracking-wider text-cyan-400 flex items-center gap-1.5">
                <Target size={12} /> Calibration Probabiliste OOS (vs H₀)
              </span>
              <div className="grid grid-cols-2 gap-2 text-[10px] font-mono">
                <div className="px-2.5 py-1.5 bg-slate-900/80 border border-slate-800 rounded-lg">
                  <span className="text-slate-400 block text-[9px]">Brier Score</span>
                  <strong className={simulationResult.brierScore < H0_BRIER ? "text-emerald-400" : "text-amber-300"}>
                    {simulationResult.brierScore.toFixed(5)}
                  </strong>
                  <span className="text-slate-500 text-[9px] block">H₀ : {H0_BRIER.toFixed(5)}</span>
                </div>
                <div className="px-2.5 py-1.5 bg-slate-900/80 border border-slate-800 rounded-lg">
                  <span className="text-slate-400 block text-[9px]">Log-Loss 5/90</span>
                  <strong className={simulationResult.logLoss < H0_LOG_LOSS ? "text-emerald-400" : "text-amber-300"}>
                    {simulationResult.logLoss.toFixed(5)}
                  </strong>
                  <span className="text-slate-500 text-[9px] block">H₀ : {H0_LOG_LOSS.toFixed(5)}</span>
                </div>
              </div>
            </div>

            <div className="bg-slate-950/60 p-4 rounded-2xl border border-slate-800/80">
              <span className="text-[10px] font-black uppercase tracking-wider text-fuchsia-400 flex items-center gap-1.5 mb-2">
                <Cpu size={12} /> Performance Algorithmique & Dérive
              </span>
              {simulationResult.forensicReport?.scoreDivergence &&
              simulationResult.forensicReport.scoreDivergence.length > 0 ? (
                <div className="flex flex-wrap gap-1.5 text-[9px] font-mono">
                  {simulationResult.forensicReport.scoreDivergence
                    .slice(0, 4)
                    .map((sd: any, i: number) => (
                      <span
                        key={i}
                        className={`px-2 py-0.5 rounded border ${sd.impact > 0 ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300" : "bg-rose-500/10 border-rose-500/30 text-rose-300"}`}
                      >
                        {sd.algo}:{" "}
                        {sd.impact > 0
                          ? `+${sd.impact.toFixed(1)}`
                          : sd.impact.toFixed(1)}
                      </span>
                    ))}
                </div>
              ) : (
                <span className="text-[10px] text-slate-500 italic">
                  Score de divergence stable.
                </span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* WALK-FORWARD AGGREGATE SUMMARY */}
      {walkForwardSummary && (
        <div className="bg-slate-900/30 p-6 rounded-[2rem] border border-slate-800/80">
          <div className="flex flex-wrap justify-between items-center gap-3 mb-4">
            <h3 className="text-md font-black text-white uppercase tracking-wider flex items-center gap-2">
              <TrendingUp size={16} className="text-fuchsia-400" /> Walk-Forward
              Analysis (vs H₀)
            </h3>
            <div className="flex items-center gap-2">
              {sandboxWeights && (
                <button
                  onClick={handlePromoteSandboxWeights}
                  disabled={!walkForwardSummary.canPromote || isCalibrating}
                  className="px-3 py-1 bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 border border-emerald-500/40 rounded-lg text-[9px] font-bold uppercase transition-all flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed"
                  title={
                    walkForwardSummary.canPromote
                      ? "Promouvoir les poids bac à sable via la passerelle ADN"
                      : "Requiert N ≥ 10 tirages OOS et un Brier Skill Score > 0% vs H₀"
                  }
                >
                  <ShieldCheck size={12} />
                  Promouvoir (Garde ADN)
                </button>
              )}
              <button
                onClick={() => setWalkForwardStats(null)}
                className="px-2.5 py-1 bg-slate-800 text-slate-300 border border-slate-700 rounded-lg text-[9px] font-bold uppercase transition-all"
              >
                Réinitialiser
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
            <div className="bg-slate-950/40 p-4 rounded-2xl border border-slate-900">
              <span className="text-[9px] font-black uppercase text-slate-500">
                Tirages Simulés
              </span>
              <span className="text-2xl font-black text-white mt-1 block font-mono">
                {walkForwardSummary.len}
              </span>
            </div>
            <div className="bg-slate-950/40 p-4 rounded-2xl border border-slate-900">
              <span className="text-[9px] font-black uppercase text-slate-500">
                Hits Moyens (H₀: {H0_MEAN_HITS.toFixed(3)})
              </span>
              <span className="text-2xl font-black text-fuchsia-400 mt-1 block font-mono">
                {walkForwardSummary.avgHits}
              </span>
            </div>
            <div className="bg-slate-950/40 p-4 rounded-2xl border border-slate-900">
              <span className="text-[9px] font-black uppercase text-slate-500">
                Taux ≥1 Hit (H₀: {H0_HIT_RATE_PCT.toFixed(1)}%)
              </span>
              <span className="text-2xl font-black text-emerald-400 mt-1 block font-mono">
                {walkForwardSummary.successRate}%
              </span>
            </div>
            <div className="bg-slate-950/40 p-4 rounded-2xl border border-slate-900">
              <span className="text-[9px] font-black uppercase text-slate-500">
                Brier Skill vs H₀
              </span>
              <span className={`text-2xl font-black mt-1 block font-mono ${Number(walkForwardSummary.brierSkillVsH0) >= 0 ? "text-cyan-400" : "text-amber-400"}`}>
                {Number(walkForwardSummary.brierSkillVsH0) >= 0 ? `+${walkForwardSummary.brierSkillVsH0}%` : `${walkForwardSummary.brierSkillVsH0}%`}
              </span>
              <span className="text-[9px] text-slate-500 font-mono">
                Brier {walkForwardSummary.meanBrier}
              </span>
            </div>
          </div>

          <div className="max-h-60 overflow-y-auto custom-scrollbar">
            <table className="w-full text-left text-[10px] border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-slate-500 font-extrabold uppercase bg-slate-900/10">
                  <th className="p-3">Tirage</th>
                  <th className="p-3">Hits</th>
                  <th className="p-3">Cible</th>
                  <th className="p-3">Suggéré</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-900">
                {walkForwardStats?.history
                  .slice()
                  .reverse()
                  .map((item, index) => (
                    <tr
                      key={index}
                      className="hover:bg-slate-900/30 transition-colors"
                    >
                      <td className="p-3 font-mono font-bold text-slate-300">
                        {item.date}
                      </td>
                      <td className="p-3 font-mono font-black">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[9px] ${item.hits >= 2 ? "bg-emerald-500/10 text-emerald-400" : item.hits === 1 ? "bg-blue-500/10 text-blue-400" : "bg-slate-800 text-slate-500"}`}
                        >
                          {item.hits} / 5
                        </span>
                      </td>
                      <td className="p-3 font-mono text-slate-300">
                        {item.actual.join(", ")}
                      </td>
                      <td className="p-3 font-mono text-slate-400 flex gap-1">
                        {item.predicted.map((num, i) => (
                          <span
                            key={i}
                            className={`px-1 rounded ${item.actual.includes(num) ? "bg-emerald-500/20 text-emerald-400 font-bold border border-emerald-500/20" : "bg-slate-800 text-slate-500"}`}
                          >
                            {num}
                          </span>
                        ))}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

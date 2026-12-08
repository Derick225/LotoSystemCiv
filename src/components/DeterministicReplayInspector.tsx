import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { useNexusStore, useUnifiedEngineConfig } from "../store/useNexusStore";
import { toEngineOutsiderQuota } from "../services/prediction/engineConfig";
import {
  Play,
  Pause,
  SkipForward,
  SkipBack,
  RefreshCw,
  Upload,
  ShieldCheck,
} from "lucide-react";
import { AlgoWeights } from "../types";
import { generateMasterPrediction } from "../services/prediction/predictionFacade";
import { purifyHistoryForDraw } from "../utils/arrayUtils";
import { audioEngine } from "../utils/audioEngine";
import { drawHasMachineNumbers, getPayoutMultiplier } from "../constants";
import { AlgoKey } from "../shared/prediction.types";
import { normalizeWeights, sanitizeWeightsForDraw } from "../services/prediction/weightsManager";
import { useToast } from "./ui/Toast";
import {
  importUnifiedScenarioFromJSON,
  reinjectScenarioIntoState,
  extractMathProofMetadata,
  MathematicalProofMetadata,
} from "../services/forensic/forensicProofStandard";
import { exportUnifiedScenarioToJSON } from "../services/forensic/forensicProofStandard";
import { generateUnifiedForensicScenarioPDF } from "../services/exportService";
import { OosBenchmarkContractStrip } from "./tabs/backtest/OosBenchmarkContractStrip";
import {
  aggregateOosBenchmarkMetrics,
  buildUnifiedForensicFromSimulationScenario,
  computeCalibrated90BallProbabilities,
  computeMeanCircularTopologicalLoss,
  computeOosStepBrier,
  consumePendingReplayScenario,
  createSimulationScenarioRecord,
  extractSimulationScenarioFromImportedForensic,
  measureHistoryRegimeStep,
  NULL_BALL_PROB,
  OosStepObservation,
  saveSimulationScenario,
  setPendingWhatIfScenario,
  UnifiedSimulationScenarioRecord,
} from "../services/backtest/oosBenchmarkContract";

export interface ReplayStepData {
  stepIndex: number;
  drawDate: string;
  actual: number[];
  predicted: number[];
  hits: number[];
  hitCount: number;
  topologicalLoss: number;
  bankroll: number;
  confidence: number;
  brierStep: number;
  nullBrierStep: number;
  hurstStep: number;
  entropyStep: number;
  mathProofMetadata?: MathematicalProofMetadata;
}

export const DeterministicReplayInspector: React.FC<{ drawName: string }> = ({
  drawName,
}) => {
  const { showToast } = useToast();
  const history = useNexusStore((state) => state.history);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const engineConfig = useUnifiedEngineConfig();
  const {
    temporalDepth,
    isForensicOptimized,
    useSpatioTemporalHawkes,
    adversarialMode,
    forcedOutsiderCount,
  } = engineConfig;

  const cleanHistory = useMemo(() => {
    return purifyHistoryForDraw(drawName, history);
  }, [drawName, history]);

  const [replayWindow, setReplayWindow] = useState<number>(20);
  const [initialBankroll, setInitialBankroll] = useState<number>(50000);
  const [unitBet, setUnitBet] = useState<number>(200);
  const [payoutModel, setPayoutModel] = useState<string>("LEGACY");
  const [scenarioLabel, setScenarioLabel] = useState<string>("Replay Maître Blind");
  const [replayWeights, setReplayWeights] = useState<AlgoWeights>(() =>
    sanitizeWeightsForDraw(drawName, globalWeights)
  );

  const [steps, setSteps] = useState<ReplayStepData[]>([]);
  const [currentStepIndex, setCurrentStepIndex] = useState<number>(0);
  const [isExecuting, setIsExecuting] = useState<boolean>(false);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1000);
  const [savedNotice, setSavedNotice] = useState<boolean>(false);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    setReplayWeights(sanitizeWeightsForDraw(drawName, globalWeights));
  }, [drawName, globalWeights]);

  // Hydrate replay directly when a cross-tab scenario is handed off
  const hydrateFromScenarioRecord = useCallback(
    (rec: UnifiedSimulationScenarioRecord) => {
      setScenarioLabel(rec.label);
      setReplayWeights(sanitizeWeightsForDraw(drawName, rec.weights));
      if (rec.simulationParams) {
        setReplayWindow(Math.max(10, Math.min(150, rec.simulationParams.depth || 20)));
        setInitialBankroll(rec.simulationParams.initialBankroll || 50000);
        setUnitBet(rec.simulationParams.unitBet || 200);
        setPayoutModel(rec.simulationParams.payoutModel || "LEGACY");
      }

      if (rec.oosMetrics?.steps && rec.oosMetrics.steps.length > 0) {
        const hydratedSteps: ReplayStepData[] = rec.oosMetrics.steps.map((s, idx) => ({
          stepIndex: s.stepIndex || idx + 1,
          drawDate: s.drawDate,
          actual: s.actual,
          predicted: s.predicted,
          hits: s.hits,
          hitCount: s.hitCount,
          topologicalLoss: s.topologicalLoss,
          bankroll: s.balance ?? rec.simulationParams.initialBankroll,
          confidence: 50,
          brierStep: s.brierStep,
          nullBrierStep: s.nullBrierStep,
          hurstStep: s.hurstStep,
          entropyStep: s.entropyStep,
        }));
        setSteps(hydratedSteps);
        setCurrentStepIndex(hydratedSteps.length - 1);
        setSavedNotice(false);
        showToast(
          `Scénario "${rec.label}" chargé dans le Replay (${hydratedSteps.length} étapes).`,
          "info"
        );
      }
    },
    [drawName, showToast]
  );

  useEffect(() => {
    const initial = consumePendingReplayScenario(drawName);
    if (initial) hydrateFromScenarioRecord(initial);

    const handleReady = () => {
      const pending = consumePendingReplayScenario(drawName);
      if (pending) hydrateFromScenarioRecord(pending);
    };
    window.addEventListener("NEXUS_REPLAY_SCENARIO_READY", handleReady);
    return () => {
      window.removeEventListener("NEXUS_REPLAY_SCENARIO_READY", handleReady);
    };
  }, [drawName, hydrateFromScenarioRecord]);

  const runDeterministicReplay = async () => {
    if (cleanHistory.length < replayWindow + 5) {
      showToast(
        `Historique insuffisant pour une fenêtre de ${replayWindow} tirages.`,
        "error"
      );
      return;
    }

    setIsExecuting(true);
    setIsPlaying(false);
    setSavedNotice(false);
    audioEngine.play("scan");

    try {
      const generatedSteps: ReplayStepData[] = [];
      let currentBankroll = initialBankroll;

      const hasMachine = drawHasMachineNumbers(drawName, cleanHistory);
      const sanitizedWeights = { ...(replayWeights || {}) } as AlgoWeights;
      if (!hasMachine) {
        (sanitizedWeights as any)[AlgoKey.MACHINE_TRANSFER] = 0.0;
      }
      const effectiveWeights = normalizeWeights(sanitizedWeights);

      const targetWindowHistory = cleanHistory.slice(0, replayWindow).reverse();

      for (let i = 0; i < targetWindowHistory.length; i++) {
        const target = targetWindowHistory[i];
        const targetIndexInFull = cleanHistory.findIndex(
          (d) =>
            d.id === target.id ||
            (d.date === target.date && d.drawName === target.drawName)
        );
        const past =
          targetIndexInFull >= 0 ? cleanHistory.slice(targetIndexInFull + 1) : [];

        if (past.length < 5) continue;

        const pred = await generateMasterPrediction(
          drawName,
          past,
          temporalDepth,
          effectiveWeights,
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

        const actualGagnants = Array.isArray(target?.gagnants) ? target.gagnants : [];
        const safePredNumbers = Array.isArray(pred.suggestedNumbers)
          ? pred.suggestedNumbers
          : [];
        const hits = safePredNumbers.filter((n) => actualGagnants.includes(n));
        const hitCount = hits.length;

        const topologicalLoss = computeMeanCircularTopologicalLoss(
          safePredNumbers,
          actualGagnants
        );
        const probs90 = computeCalibrated90BallProbabilities(pred, effectiveWeights);
        const { brierStep, nullBrierStep } = computeOosStepBrier(probs90, actualGagnants);
        const { hurstStep, entropyStep } = measureHistoryRegimeStep(past);

        const mult = getPayoutMultiplier(payoutModel, hitCount);
        const pnl = unitBet * mult - unitBet;
        currentBankroll += pnl;

        const mathProofMetadata = extractMathProofMetadata({
          history: past,
          weights: effectiveWeights,
          suggestedNumbers: safePredNumbers,
          actualWinners: actualGagnants,
          brierScore: brierStep,
          topologicalLoss,
        });

        generatedSteps.push({
          stepIndex: generatedSteps.length + 1,
          drawDate: target.date,
          actual: actualGagnants,
          predicted: safePredNumbers,
          hits,
          hitCount,
          topologicalLoss,
          bankroll: currentBankroll,
          confidence: pred.confidence,
          brierStep,
          nullBrierStep,
          hurstStep,
          entropyStep,
          mathProofMetadata,
        });
      }

      setSteps(generatedSteps);
      setCurrentStepIndex(Math.max(0, generatedSteps.length - 1));
      setScenarioLabel(`Replay Blind · ${replayWindow} tirages (${payoutModel})`);
      audioEngine.play("success");
      showToast(
        `Replay Déterministe achevé (${generatedSteps.length} étapes).`,
        "success"
      );
    } catch (err) {
      console.error(err);
      audioEngine.play("error");
      showToast("Erreur lors de la simulation de replay.", "error");
    } finally {
      setIsExecuting(false);
    }
  };

  useEffect(() => {
    if (isPlaying && steps.length > 0) {
      timerRef.current = setInterval(() => {
        setCurrentStepIndex((prev) => {
          if (prev < steps.length - 1) return prev + 1;
          setIsPlaying(false);
          return prev;
        });
      }, playbackSpeed);
    } else if (timerRef.current) {
      clearInterval(timerRef.current);
    }

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [isPlaying, steps.length, playbackSpeed]);

  const activeStep = steps[currentStepIndex];

  const oosMetrics = useMemo(() => {
    const observations: OosStepObservation[] = steps.map((s) => ({
      stepIndex: s.stepIndex,
      drawDate: s.drawDate,
      predicted: s.predicted,
      actual: s.actual,
      hits: s.hits,
      hitCount: s.hitCount,
      brierStep: Number.isFinite(s.brierStep)
        ? s.brierStep
        : computeOosStepBrier(new Array(91).fill(NULL_BALL_PROB), s.actual).brierStep,
      nullBrierStep: Number.isFinite(s.nullBrierStep)
        ? s.nullBrierStep
        : computeOosStepBrier(new Array(91).fill(NULL_BALL_PROB), s.actual).nullBrierStep,
      topologicalLoss: s.topologicalLoss,
      hurstStep: s.hurstStep,
      entropyStep: s.entropyStep,
      balance: s.bankroll,
    }));
    return aggregateOosBenchmarkMetrics(observations);
  }, [steps]);

  const replaySummary = useMemo(() => {
    if (steps.length === 0) return null;
    const finalPnl = steps[steps.length - 1].bankroll - initialBankroll;
    return { finalPnl };
  }, [steps, initialBankroll]);

  const buildScenarioRecord = (): UnifiedSimulationScenarioRecord | null => {
    if (steps.length === 0) return null;
    return createSimulationScenarioRecord({
      sourceModule: "deterministic_replay",
      label: scenarioLabel,
      drawName,
      weights: replayWeights,
      engineConfig,
      simulationParams: {
        depth: steps.length,
        strategy: "FLAT",
        initialBankroll,
        unitBet,
        payoutModel,
      },
      oosMetrics,
      financialSummary: replaySummary
        ? {
            netProfit: replaySummary.finalPnl,
            roi: initialBankroll > 0 ? (replaySummary.finalPnl / initialBankroll) * 100 : 0,
            maxDrawdown: 0,
            winRate: oosMetrics.atLeastTwoHitsRatePct,
            sharpeRatio: 0,
          }
        : undefined,
    });
  };

  const handleSaveScenario = () => {
    const rec = buildScenarioRecord();
    if (!rec) return;
    saveSimulationScenario(rec);
    setSavedNotice(true);
    audioEngine.play("success");
    showToast(`Scénario Replay archivé dans le Coffre Unifié.`, "success");
  };

  const handleExportUniversalJSON = () => {
    const rec = buildScenarioRecord();
    if (!rec) return;
    audioEngine.play("click");
    exportUnifiedScenarioToJSON(buildUnifiedForensicFromSimulationScenario(rec, cleanHistory));
    showToast("Scénario de Replay exporté en JSON Universel.", "success");
  };

  const handleExportUniversalPDF = async () => {
    const rec = buildScenarioRecord();
    if (!rec) return;
    try {
      audioEngine.play("click");
      await generateUnifiedForensicScenarioPDF(
        buildUnifiedForensicFromSimulationScenario(rec, cleanHistory)
      );
      showToast("Rapport de Replay exporté en PDF Universel.", "success");
    } catch (err: any) {
      showToast("Erreur export PDF : " + err?.message, "error");
    }
  };

  const handleImportUniversalJSON = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      audioEngine.play("scan");
      const scenario = await importUnifiedScenarioFromJSON(file);
      const res = await reinjectScenarioIntoState(scenario, cleanHistory);
      const extracted = extractSimulationScenarioFromImportedForensic(scenario);
      hydrateFromScenarioRecord(extracted);
      showToast(res.message, "success");
      audioEngine.play("success");
    } catch (err: any) {
      showToast(err?.message || "Échec de l'importation du scénario", "error");
      audioEngine.play("error");
    } finally {
      e.target.value = "";
    }
  };

  return (
    <div className="bg-slate-950/95 p-6 md:p-8 rounded-2xl border border-slate-800 space-y-6">
      {/* HEADER & SETTINGS */}
      <div className="flex flex-col lg:flex-row justify-between items-start gap-6 border-b border-slate-800 pb-6">
        <div>
          <div className="inline-flex items-center gap-2 px-2.5 py-1 bg-slate-900 text-cyan-400 border border-cyan-500/30 font-mono font-bold text-[10px] rounded uppercase tracking-wider mb-2.5">
            <ShieldCheck size={12} /> ● EXÉCUTION 100% DÉTERMINISTE SEEDÉE
          </div>
          <h3 className="text-xl md:text-2xl font-black text-white uppercase tracking-tight">
            Replay Forensique Pas-à-Pas ({drawName})
          </h3>
          <p className="text-xs text-slate-400 mt-1 max-w-xl">
            Rejoue l'historique en isolation aveugle ou inspecte pas-à-pas n'importe quel scénario
            exporté depuis Backtest, Walk-Forward ou What-If.
          </p>
        </div>

        <div className="flex flex-wrap gap-3 items-end font-mono">
          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
              Fenêtre
            </label>
            <select
              value={replayWindow}
              onChange={(e) => setReplayWindow(Number(e.target.value))}
              disabled={isExecuting}
              className="bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs font-bold text-white focus:outline-none"
            >
              <option value={10}>10 Tirages</option>
              <option value={20}>20 Tirages</option>
              <option value={50}>50 Tirages</option>
              <option value={100}>100 Tirages</option>
            </select>
          </div>

          <div>
            <label className="block text-[10px] font-bold uppercase text-slate-400 mb-1">
              Barème Gains
            </label>
            <select
              value={payoutModel}
              onChange={(e) => setPayoutModel(e.target.value)}
              disabled={isExecuting}
              className="bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs font-bold text-white focus:outline-none"
            >
              <option value="LEGACY">Classique</option>
              <option value="STANDARD">LONACI Std</option>
              <option value="DOUBLE_CHANCE">Double Chance</option>
              <option value="DOUBLE_CHANCE_MACHINE">Double Chance Mach.</option>
            </select>
          </div>

          <button
            type="button"
            onClick={runDeterministicReplay}
            disabled={isExecuting}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs uppercase tracking-wider rounded-lg border border-indigo-400/40 transition-colors inline-flex items-center gap-2 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw size={13} className={isExecuting ? "animate-spin" : ""} />
            <span>{isExecuting ? "Calcul..." : "Lancer Replay"}</span>
          </button>

          <label className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-indigo-300 rounded-lg text-xs font-bold uppercase tracking-wider transition-colors inline-flex items-center gap-1.5 border border-slate-700 whitespace-nowrap shrink-0 cursor-pointer">
            <Upload size={13} className="text-indigo-400" />
            <span>Importer JSON</span>
            <input
              type="file"
              accept=".json"
              onChange={handleImportUniversalJSON}
              className="hidden"
            />
          </label>
        </div>
      </div>

      {/* PLAYBACK CONTROLS & OOS CONTRACT */}
      {steps.length > 0 && activeStep && (
        <div className="space-y-6">
          <OosBenchmarkContractStrip
            metrics={oosMetrics}
            title={`Contrat OOS — ${scenarioLabel}`}
            subtitle={`P&L simulé : ${
              replaySummary && replaySummary.finalPnl >= 0 ? "+" : ""
            }${replaySummary?.finalPnl.toLocaleString() || 0} F · Mise ${unitBet} F`}
            sourceLabel="Replay Déterministe"
            onSaveScenario={handleSaveScenario}
            onExportJSON={handleExportUniversalJSON}
            onExportPDF={handleExportUniversalPDF}
            onOpenWhatIf={() => {
              const rec = buildScenarioRecord();
              if (rec) setPendingWhatIfScenario(rec);
            }}
            savedNotice={savedNotice}
          />

          {/* PLAYBACK BAR */}
          <div className="bg-slate-900/70 p-4 rounded-xl border border-slate-800 flex flex-col lg:flex-row justify-between items-center gap-4">
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setCurrentStepIndex((prev) => Math.max(0, prev - 1))}
                disabled={currentStepIndex === 0}
                className="p-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg border border-slate-700 disabled:opacity-30 cursor-pointer"
              >
                <SkipBack size={15} />
              </button>

              <button
                type="button"
                onClick={() => {
                  setIsPlaying(!isPlaying);
                  audioEngine.play("click");
                }}
                className={`px-3.5 py-2 rounded-lg text-xs font-mono font-bold uppercase tracking-wider inline-flex items-center gap-2 border whitespace-nowrap shrink-0 cursor-pointer ${
                  isPlaying
                    ? "bg-amber-950/70 text-amber-300 border-amber-500/40"
                    : "bg-emerald-950/70 text-emerald-300 border-emerald-500/40 hover:bg-emerald-900/60"
                }`}
              >
                {isPlaying ? <Pause size={13} /> : <Play size={13} />}
                <span>{isPlaying ? "Pause" : "Lecture"}</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  setCurrentStepIndex((prev) => Math.min(steps.length - 1, prev + 1))
                }
                disabled={currentStepIndex === steps.length - 1}
                className="p-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg border border-slate-700 disabled:opacity-30 cursor-pointer"
              >
                <SkipForward size={15} />
              </button>

              <span className="text-xs font-mono font-bold text-indigo-300 ml-1 tabular-nums">
                Étape {activeStep.stepIndex} / {steps.length}
              </span>
            </div>

            <div className="flex-1 max-w-md w-full">
              <input
                type="range"
                min={0}
                max={steps.length - 1}
                value={currentStepIndex}
                onChange={(e) => setCurrentStepIndex(Number(e.target.value))}
                className="w-full h-2 bg-slate-800 rounded appearance-none cursor-pointer accent-indigo-500"
              />
            </div>

            <div className="flex items-center gap-1.5 text-[10px] font-mono font-bold text-slate-400">
              <span>Vitesse:</span>
              {[
                { label: "0.5x", speed: 2000 },
                { label: "1x", speed: 1000 },
                { label: "3x", speed: 330 },
              ].map((s) => (
                <button
                  type="button"
                  key={s.label}
                  onClick={() => setPlaybackSpeed(s.speed)}
                  className={`px-2 py-1 rounded border cursor-pointer ${
                    playbackSpeed === s.speed
                      ? "bg-indigo-950/80 text-indigo-200 border-indigo-500/50"
                      : "bg-slate-800 text-slate-400 border-slate-700"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          {/* ACTIVE STEP CARD */}
          <div className="bg-slate-900/70 p-5 rounded-xl border border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-6 font-mono tabular-nums">
            <div>
              <div className="flex justify-between items-center mb-3">
                <span className="text-[10px] font-bold uppercase text-slate-400">
                  Tirage Réel : {activeStep.drawDate}
                </span>
                <span className="text-xs font-bold text-emerald-400">
                  {activeStep.hitCount} / 5 Hits
                </span>
              </div>
              <div className="flex gap-2">
                {activeStep.actual.map((num, i) => {
                  const isHit = activeStep.hits.includes(num);
                  return (
                    <div
                      key={i}
                      className={`w-10 h-10 rounded-lg border flex items-center justify-center text-xs font-black ${
                        isHit
                          ? "border-emerald-400 bg-emerald-500/20 text-emerald-300"
                          : "border-slate-700 bg-slate-950 text-slate-400"
                      }`}
                    >
                      {num}
                    </div>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="flex justify-between items-center mb-3">
                <span className="text-[10px] font-bold uppercase text-slate-400">
                  Prédit (Inférence Causale)
                </span>
                <span className="text-xs font-bold text-indigo-300">
                  Perte Topo : {activeStep.topologicalLoss.toFixed(2)} · Solde :{" "}
                  {activeStep.bankroll.toLocaleString()} F
                </span>
              </div>
              <div className="flex gap-2">
                {activeStep.predicted.map((num, i) => {
                  const isHit = activeStep.actual.includes(num);
                  return (
                    <div
                      key={i}
                      className={`w-10 h-10 rounded-lg border flex items-center justify-center text-xs font-black ${
                        isHit
                          ? "border-emerald-400 bg-emerald-500/20 text-emerald-300"
                          : "border-indigo-500/30 bg-slate-950 text-indigo-300"
                      }`}
                    >
                      {num}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* STEP OOS & MATH METADATA */}
          <div className="bg-slate-900/70 p-4 rounded-xl border border-slate-800 space-y-3 font-mono tabular-nums">
            <div className="flex justify-between items-center text-[10px] uppercase text-slate-300">
              <span className="flex items-center gap-1.5 font-bold">
                <ShieldCheck size={13} className="text-cyan-400" />
                Preuves Mathématiques de l'Étape (Brier, Hurst, Entropie)
              </span>
              <span className="text-slate-500">100% Déterministe</span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-2.5 bg-slate-950 rounded-lg border border-slate-800">
                <span className="text-[9px] uppercase text-slate-500 block">Brier Étape</span>
                <span className="font-black text-cyan-300">
                  {activeStep.brierStep.toFixed(5)}
                </span>
              </div>
              <div className="p-2.5 bg-slate-950 rounded-lg border border-slate-800">
                <span className="text-[9px] uppercase text-slate-500 block">Exposant Hurst</span>
                <span className="font-black text-emerald-300">
                  {activeStep.hurstStep.toFixed(4)}
                </span>
              </div>
              <div className="p-2.5 bg-slate-950 rounded-lg border border-slate-800">
                <span className="text-[9px] uppercase text-slate-500 block">Entropie Shannon</span>
                <span className="font-black text-indigo-300">
                  {activeStep.entropyStep.toFixed(4)}
                </span>
              </div>
              <div className="p-2.5 bg-slate-950 rounded-lg border border-slate-800">
                <span className="text-[9px] uppercase text-slate-500 block">
                  {activeStep.mathProofMetadata ? "Discrépance Weyl" : "P&L Étape Cumulé"}
                </span>
                <span className="font-black text-amber-300">
                  {activeStep.mathProofMetadata
                    ? activeStep.mathProofMetadata.weylDiscrepancy.toFixed(4)
                    : `${(activeStep.bankroll - initialBankroll >= 0 ? "+" : "")}${(
                        activeStep.bankroll - initialBankroll
                      ).toLocaleString()} F`}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

import React, { useState, useEffect, useCallback } from "react";
import { useNexusStore, useUnifiedEngineConfig } from "../../store/useNexusStore";
import {
  Activity,
  TrendingUp,
  Dna,
  Repeat,
  Sliders,
  ShieldCheck,
  Scale,
  Archive,
  Upload,
  Download,
  Trash2,
  Zap,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { ParallelSimulationTab } from "./ParallelSimulationTab";
import { DeterministicReplayInspector } from "../DeterministicReplayInspector";
import { WhatIfSimulatorTab } from "./WhatIfSimulatorTab";
import { SingleBacktestTab } from "./backtest/SingleBacktestTab";
import { WalkForwardTab } from "./backtest/WalkForwardTab";
import { KellyCalculator } from "../KellyCalculator";
import { BankrollRiskMonitor } from "../BankrollRiskMonitor";
import { audioEngine } from "../../utils/audioEngine";
import { PREDICTION_SOURCE_LABELS } from "../../services/prediction/engineConfig";
import { normalizeDrawName } from "../../constants";
import {
  buildUnifiedForensicFromSimulationScenario,
  deleteSimulationScenario,
  extractSimulationScenarioFromImportedForensic,
  listSimulationScenarios,
  saveSimulationScenario,
  setPendingReplayScenario,
  setPendingWhatIfScenario,
  SIMULATION_SOURCE_LABELS,
  UnifiedSimulationScenarioRecord,
} from "../../services/backtest/oosBenchmarkContract";
import {
  exportUnifiedScenarioToJSON,
  importUnifiedScenarioFromJSON,
} from "../../services/forensic/forensicProofStandard";
import { applyOptimizedWeights } from "../../services/prediction/optimizationController";
import { useToast } from "../ui/Toast";

type SimulationMode =
  | "single"
  | "comparative"
  | "walkforward"
  | "replay"
  | "whatif"
  | "kelly";

export const SimulationTab: React.FC<{ drawName: string }> = React.memo(
  ({ drawName }) => {
    const history = useNexusStore((state) => state.history);
    const globalWeights = useNexusStore((state) => state.globalWeights);
    const nexusLoading = useNexusStore((state) => state.loading);
    const activeSubTab = useNexusStore((state) => state.activeSubTab);
    const lastPrediction = useNexusStore((state) => state.lastPrediction);
    const engineConfig = useUnifiedEngineConfig();
    const { showToast } = useToast();

    const activePrediction =
      lastPrediction &&
      (!lastPrediction.drawName ||
        normalizeDrawName(lastPrediction.drawName) === normalizeDrawName(drawName))
        ? lastPrediction
        : null;
    const activeSourceLabel = activePrediction
      ? activePrediction.sourceLabel ||
        (activePrediction.sourceModule
          ? PREDICTION_SOURCE_LABELS[activePrediction.sourceModule]
          : PREDICTION_SOURCE_LABELS.oracle_base)
      : undefined;

    const [mode, setMode] = useState<SimulationMode>("single");
    const [showVault, setShowVault] = useState<boolean>(false);
    const [savedScenarios, setSavedScenarios] = useState<UnifiedSimulationScenarioRecord[]>(
      () => listSimulationScenarios(drawName)
    );

    const refreshVault = useCallback(() => {
      setSavedScenarios(listSimulationScenarios(drawName));
    }, [drawName]);

    useEffect(() => {
      refreshVault();
      const handleUpdated = () => refreshVault();
      window.addEventListener("NEXUS_SIM_SCENARIOS_UPDATED", handleUpdated);
      return () => {
        window.removeEventListener("NEXUS_SIM_SCENARIOS_UPDATED", handleUpdated);
      };
    }, [refreshVault]);

    useEffect(() => {
      const handleReplayReady = () => {
        setMode("replay");
      };
      const handleWhatIfReady = () => {
        setMode("whatif");
      };
      window.addEventListener("NEXUS_REPLAY_SCENARIO_READY", handleReplayReady);
      window.addEventListener("NEXUS_WHATIF_SCENARIO_READY", handleWhatIfReady);
      return () => {
        window.removeEventListener("NEXUS_REPLAY_SCENARIO_READY", handleReplayReady);
        window.removeEventListener("NEXUS_WHATIF_SCENARIO_READY", handleWhatIfReady);
      };
    }, []);

    useEffect(() => {
      const handleSubNav = (e: CustomEvent<{ subTab: string }>) => {
        const sub = (e.detail?.subTab || "").toLowerCase();
        if (sub === "comparative" || sub === "compare") setMode("comparative");
        else if (sub === "walkforward" || sub === "walk_forward" || sub === "mc")
          setMode("walkforward");
        else if (sub === "replay" || sub === "deterministic") setMode("replay");
        else if (sub === "whatif" || sub === "what_if") setMode("whatif");
        else if (sub === "kelly" || sub === "bankroll" || sub === "budget") setMode("kelly");
        else if (sub === "single" || sub === "standard") setMode("single");
      };

      window.addEventListener("NAVIGATE_SUB_SIMULATION" as any, handleSubNav);
      return () =>
        window.removeEventListener("NAVIGATE_SUB_SIMULATION" as any, handleSubNav);
    }, []);

    useEffect(() => {
      if (!activeSubTab) return;
      const sub = activeSubTab.toLowerCase();
      if (sub === "comparative" || sub === "compare") setMode("comparative");
      else if (sub === "walkforward" || sub === "walk_forward" || sub === "mc")
        setMode("walkforward");
      else if (sub === "replay" || sub === "deterministic") setMode("replay");
      else if (sub === "whatif" || sub === "what_if") setMode("whatif");
      else if (sub === "kelly" || sub === "bankroll" || sub === "budget") setMode("kelly");
      else if (sub === "single" || sub === "standard") setMode("single");
    }, [activeSubTab]);

    const handleImportScenarioFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        audioEngine.play("scan");
        const forensic = await importUnifiedScenarioFromJSON(file);
        const record = extractSimulationScenarioFromImportedForensic(forensic);
        const updated = saveSimulationScenario(record);
        setSavedScenarios(updated);
        setShowVault(true);
        audioEngine.play("success");
        showToast(
          `Scénario "${record.label}" importé dans le coffre (${record.oosMetrics.evaluatedDraws} tirages OOS).`,
          "success"
        );
      } catch (err: any) {
        audioEngine.play("error");
        showToast(err?.message || "Échec de l'importation JSON.", "error");
      } finally {
        e.target.value = "";
      }
    };

    const handleApplyRecordWeights = async (rec: UnifiedSimulationScenarioRecord) => {
      try {
        audioEngine.play("click");
        const res = await applyOptimizedWeights({
          drawName,
          weights: rec.weights,
          origin: "FORENSIC_AUTOPSY",
          history,
          performance: {
            brierScore: rec.oosMetrics.brierScore,
            topologicalLoss: rec.oosMetrics.meanTopologicalLoss,
            hitRate: rec.oosMetrics.atLeastOneHitRatePct / 100,
          },
          regimeContext: {
            regime: rec.oosMetrics.regimeLabel,
            hurst: rec.oosMetrics.meanHurst,
            entropy: rec.oosMetrics.meanEntropy,
          },
          causalAuditTrail: [
            `Application depuis le Coffre Unifié : ${rec.label}`,
            `Lift OOS : ${rec.oosMetrics.hitLift.toFixed(2)}x · Brier Skill ${rec.oosMetrics.brierSkillPct.toFixed(2)}%`,
          ],
          reason: `Synchronisation Scénario ${rec.sourceModule}`,
          allowCriticalDrift: false,
        });
        audioEngine.play("success");
        showToast(`Poids appliqués pour ${drawName} (ADN ${res.fingerprint}).`, "success");
      } catch (err: any) {
        audioEngine.play("error");
        showToast(err?.message || "Erreur lors de l'application des poids.", "error");
      }
    };

    if (nexusLoading) {
      return (
        <div className="flex flex-col items-center justify-center min-h-[400px] gap-5 border border-slate-800 rounded-2xl bg-slate-950/80">
          <Activity className="text-indigo-400 animate-spin" size={36} />
          <p className="text-xs font-mono uppercase tracking-[0.25em] text-slate-400">
            Synchronisation Temporelle en cours...
          </p>
        </div>
      );
    }

    const modeTabs: Array<{
      id: SimulationMode;
      label: string;
      icon: React.ReactNode;
      activeClass: string;
    }> = [
      {
        id: "single",
        label: "Backtest Standard",
        icon: <Activity size={14} className="shrink-0" />,
        activeClass: "bg-slate-100 text-slate-950 border-slate-100",
      },
      {
        id: "comparative",
        label: "Comparateur Stratégique",
        icon: <TrendingUp size={14} className="shrink-0" />,
        activeClass: "bg-indigo-600 text-white border-indigo-400",
      },
      {
        id: "walkforward",
        label: "Walk-Forward & MC",
        icon: <Dna size={14} className="shrink-0" />,
        activeClass: "bg-indigo-600 text-white border-indigo-400",
      },
      {
        id: "replay",
        label: "Replay Déterministe",
        icon: <Repeat size={14} className="shrink-0" />,
        activeClass: "bg-cyan-600 text-white border-cyan-400",
      },
      {
        id: "whatif",
        label: "Simulateur What-If",
        icon: <Sliders size={14} className="shrink-0" />,
        activeClass: "bg-amber-600 text-white border-amber-400",
      },
      {
        id: "kelly",
        label: "Bankroll & Kelly",
        icon: <Scale size={14} className="shrink-0" />,
        activeClass: "bg-emerald-600 text-white border-emerald-400",
      },
    ];

    return (
      <div className="space-y-6 pb-16 w-full">
        {/* Console Mode Switcher & Scenario Vault Toolbar */}
        <div className="bg-slate-950/95 border border-slate-800 rounded-2xl p-3 space-y-3">
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 xl:pb-0">
              {modeTabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    audioEngine.play("click");
                    setMode(tab.id);
                  }}
                  className={`px-3.5 py-2 rounded-lg border text-[11px] font-mono font-bold uppercase tracking-wider transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer ${
                    mode === tab.id
                      ? tab.activeClass
                      : "bg-slate-900/70 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700"
                  }`}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <label className="px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-cyan-300 text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors">
                <Upload size={13} className="shrink-0" />
                <span>Importer Scénario JSON</span>
                <input
                  type="file"
                  accept=".json"
                  onChange={handleImportScenarioFile}
                  className="hidden"
                />
              </label>

              <button
                type="button"
                onClick={() => {
                  audioEngine.play("click");
                  setShowVault((prev) => !prev);
                }}
                className={`px-3 py-2 rounded-lg border text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  showVault
                    ? "bg-indigo-950/80 text-indigo-200 border-indigo-500/50"
                    : "bg-slate-900 hover:bg-slate-800 text-slate-300 border-slate-700"
                }`}
              >
                <Archive size={13} className="shrink-0" />
                <span>Coffre Scénarios ({savedScenarios.length})</span>
                {showVault ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
            </div>
          </div>

          {/* Unified Engine Config Telemetry Ribbon */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80 text-[10px] font-mono tabular-nums text-slate-400">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-emerald-400 font-bold">● ISOLATION: {drawName}</span>
              <span>Fenêtre Moteur: {engineConfig.temporalDepth}</span>
              <span>
                Forensique:{" "}
                <strong className={engineConfig.isForensicOptimized ? "text-cyan-300" : "text-slate-300"}>
                  {engineConfig.isForensicOptimized ? "ACTIF" : "STANDARD"}
                </strong>
              </span>
              <span>
                Hawkes ST:{" "}
                <strong className={engineConfig.useSpatioTemporalHawkes ? "text-cyan-300" : "text-slate-300"}>
                  {engineConfig.useSpatioTemporalHawkes ? "ACTIF" : "INACTIF"}
                </strong>
              </span>
              <span>
                Adversarial:{" "}
                <strong className={engineConfig.adversarialMode ? "text-amber-300" : "text-slate-300"}>
                  {engineConfig.adversarialMode ? "ACTIF" : "INACTIF"}
                </strong>
              </span>
            </div>
            <span>Contrat OOS 5/90 : H₀ = 0.278 hits · Brier H₀ = 0.05247</span>
          </div>

          {/* Collapsible Scenario Vault Drawer */}
          {showVault && (
            <div className="border-t border-slate-800 pt-3 space-y-2.5">
              <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-slate-300">
                <span>
                  Registre Déterministe des Scénarios — {drawName} ({savedScenarios.length})
                </span>
                <span className="text-slate-500">Comparaison OOS & Rejeu Transversal</span>
              </div>

              {savedScenarios.length === 0 ? (
                <div className="p-4 rounded-xl border border-slate-800 bg-slate-900/50 text-xs font-mono text-slate-400 text-center">
                  Aucun scénario archivé pour {drawName}. Exécutez un Backtest, Walk-Forward,
                  What-If ou Replay puis cliquez sur « Sauver Scénario », ou importez un fichier JSON.
                </div>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 max-h-80 overflow-y-auto pr-1">
                  {savedScenarios.map((rec) => (
                    <div
                      key={rec.id}
                      className="p-3.5 rounded-xl border border-slate-800 bg-slate-900/70 space-y-2.5 font-mono tabular-nums"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-[10px] uppercase tracking-wider text-cyan-400">
                            <span>● {SIMULATION_SOURCE_LABELS[rec.sourceModule]}</span>
                            <span className="text-slate-500">ADN {rec.fingerprint}</span>
                          </div>
                          <div className="text-xs font-bold text-white truncate mt-0.5">
                            {rec.label}
                          </div>
                        </div>
                        <span className="text-[10px] text-slate-500 shrink-0">
                          N={rec.oosMetrics.evaluatedDraws}
                        </span>
                      </div>

                      <div className="grid grid-cols-4 gap-2 text-[10px] bg-slate-950/70 p-2 rounded-lg border border-slate-800/80">
                        <div>
                          <span className="text-slate-500 block">Lift H₀</span>
                          <strong
                            className={
                              rec.oosMetrics.hitLift >= 1 ? "text-emerald-400" : "text-rose-400"
                            }
                          >
                            {rec.oosMetrics.hitLift.toFixed(2)}x
                          </strong>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Brier Skill</span>
                          <strong
                            className={
                              rec.oosMetrics.brierSkillPct >= 0
                                ? "text-emerald-400"
                                : "text-amber-400"
                            }
                          >
                            {rec.oosMetrics.brierSkillPct >= 0 ? "+" : ""}
                            {rec.oosMetrics.brierSkillPct.toFixed(2)}%
                          </strong>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Stabilité</span>
                          <strong className="text-indigo-300">
                            {rec.oosMetrics.regimeStabilityPct.toFixed(1)}%
                          </strong>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Topologie</span>
                          <strong className="text-cyan-300">
                            {rec.oosMetrics.meanTopologicalLoss.toFixed(2)}
                          </strong>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            audioEngine.play("click");
                            setPendingReplayScenario(rec);
                            setMode("replay");
                          }}
                          className="px-2.5 py-1 rounded border border-indigo-500/40 bg-indigo-950/70 hover:bg-indigo-900/70 text-indigo-200 text-[10px] font-bold uppercase inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Repeat size={11} /> Rejouer
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            audioEngine.play("click");
                            setPendingWhatIfScenario(rec);
                            setMode("whatif");
                          }}
                          className="px-2.5 py-1 rounded border border-amber-500/30 bg-slate-950 hover:bg-slate-800 text-amber-300 text-[10px] font-bold uppercase inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Sliders size={11} /> What-If
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleApplyRecordWeights(rec)}
                          className="px-2.5 py-1 rounded border border-emerald-500/30 bg-slate-950 hover:bg-slate-800 text-emerald-300 text-[10px] font-bold uppercase inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Zap size={11} /> Appliquer Poids
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            audioEngine.play("click");
                            exportUnifiedScenarioToJSON(
                              buildUnifiedForensicFromSimulationScenario(rec, history)
                            );
                          }}
                          className="px-2.5 py-1 rounded border border-slate-700 bg-slate-950 hover:bg-slate-800 text-cyan-300 text-[10px] font-bold uppercase inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Download size={11} /> JSON
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            audioEngine.play("click");
                            setSavedScenarios(deleteSimulationScenario(drawName, rec.id));
                          }}
                          className="px-2 py-1 rounded border border-rose-500/30 bg-slate-950 hover:bg-rose-950/40 text-rose-400 text-[10px] font-bold uppercase inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer ml-auto"
                          title="Supprimer ce scénario"
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Tab Content Router */}
        <div className="relative space-y-6">
          {(mode === "replay" || mode === "whatif" || mode === "kelly") &&
            activePrediction && (
              <div className="px-4 py-2.5 rounded-xl bg-slate-950 border border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-300">
                <div className="flex items-center gap-2">
                  <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
                  <span className="text-slate-400">Prédiction active :</span>
                  <strong className="text-white">{activeSourceLabel}</strong>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-emerald-300 font-bold">
                    [{activePrediction.suggestedNumbers.join(" · ")}]
                  </span>
                  <span className="text-slate-400">
                    Conf. <strong className="text-white">{activePrediction.confidence}%</strong>
                  </span>
                </div>
              </div>
            )}

          {mode === "single" && (
            <SingleBacktestTab
              drawName={drawName}
              history={history}
              globalWeights={globalWeights}
            />
          )}

          {mode === "comparative" && <ParallelSimulationTab />}

          {mode === "walkforward" && (
            <WalkForwardTab
              drawName={drawName}
              history={history}
              globalWeights={globalWeights}
            />
          )}

          {mode === "replay" && <DeterministicReplayInspector drawName={drawName} />}

          {mode === "whatif" && <WhatIfSimulatorTab drawName={drawName} />}

          {mode === "kelly" && (
            <div className="space-y-8">
              <BankrollRiskMonitor currentDrawName={drawName} />
              <KellyCalculator
                confidence={activePrediction?.confidence ?? 50}
                drawName={drawName}
                recommendedNumbers={activePrediction?.suggestedNumbers}
                empiricalSkill={activePrediction?.empiricalSkill}
                sourceLabel={activeSourceLabel}
              />
            </div>
          )}
        </div>
      </div>
    );
  }
);

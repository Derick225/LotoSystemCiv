import React, { useState, useCallback, useEffect } from "react";
import { RefreshCw, ShieldCheck } from "lucide-react";
import { useNexusStore, useUnifiedEngineConfig } from "../../../store/useNexusStore";
import { useToast } from "../../ui/Toast";
import { audioEngine } from "../../../utils/audioEngine";
import type { InterDrawFamilyId } from "../../../constants";
import {
  evaluateInterDrawWalkForwardOos,
  evaluateNeuralGraphWalkForwardOos,
  evaluateSignalDomainWalkForwardOos,
  type DomainWalkForwardOosComparison,
  type SignalOosDomain,
} from "../../../services/backtest/moduleOosValidators";
import {
  buildUnifiedForensicFromSimulationScenario,
  createSimulationScenarioRecord,
  saveSimulationScenario,
  setPendingWhatIfScenario,
} from "../../../services/backtest/oosBenchmarkContract";
import { generateUnifiedForensicScenarioPDF } from "../../../services/exportService";
import { OosBenchmarkContractStrip } from "./OosBenchmarkContractStrip";

export interface SignalOosBenchmarkPanelProps {
  drawName: string;
  domain: SignalOosDomain;
  title: string;
  subtitle: string;
  familyId?: InterDrawFamilyId;
  strategySlug?: string;
}

const DOMAIN_SOURCE_LABELS: Record<SignalOosDomain, string> = {
  patterns: "Motifs Répétitifs & Markov",
  gaps: "Famille Écarts & Hawkes",
  spectral: "Spectre FFT & Ondelettes",
  fractal: "Régime Fractal & Chaos",
  spatial: "Champ Spatial & Gravité",
  interdraw: "Relations Inter-Tirages",
  neural_graph: "Graphe Neuronal d'Affinité",
};

export const SignalOosBenchmarkPanel: React.FC<SignalOosBenchmarkPanelProps> = ({
  drawName,
  domain,
  title,
  subtitle,
  familyId,
  strategySlug,
}) => {
  const history = useNexusStore((state) => state.history);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const navigateToModule = useNexusStore((state) => state.navigateToModule);
  const engineConfig = useUnifiedEngineConfig();
  const { showToast } = useToast();

  const [depth, setDepth] = useState<number>(20);
  const [loading, setLoading] = useState<boolean>(false);
  const [comparison, setComparison] = useState<DomainWalkForwardOosComparison | null>(null);
  const [savedNotice, setSavedNotice] = useState<boolean>(false);
  const [showSteps, setShowSteps] = useState<boolean>(false);

  useEffect(() => {
    setComparison(null);
    setSavedNotice(false);
  }, [drawName, domain, familyId]);

  const runOosEvaluation = useCallback(async () => {
    audioEngine.play("click");
    setLoading(true);
    try {
      let res: DomainWalkForwardOosComparison;
      if (domain === "interdraw") {
        res = await evaluateInterDrawWalkForwardOos({
          drawName,
          history,
          familyId,
          weights: globalWeights,
          depth,
        });
      } else if (domain === "neural_graph") {
        res = await evaluateNeuralGraphWalkForwardOos({
          drawName,
          history,
          weights: globalWeights,
          depth,
        });
      } else {
        res = await evaluateSignalDomainWalkForwardOos({
          domain,
          drawName,
          history,
          weights: globalWeights,
          temporalDepth: engineConfig.temporalDepth,
          depth,
        });
      }
      setComparison(res);
      setSavedNotice(false);
      audioEngine.play("success");
    } catch {
      showToast("Erreur lors de l'évaluation Walk-Forward OOS.", "error");
    } finally {
      setLoading(false);
    }
  }, [
    domain,
    drawName,
    history,
    familyId,
    globalWeights,
    depth,
    engineConfig.temporalDepth,
    showToast,
  ]);

  const buildScenarioRecord = useCallback(() => {
    if (!comparison) return null;
    return createSimulationScenarioRecord({
      sourceModule: "walk_forward",
      label: `${DOMAIN_SOURCE_LABELS[domain]} · ${depth}T`,
      drawName,
      weights: comparison.effectiveWeights,
      engineConfig: {
        temporalDepth: engineConfig.temporalDepth,
        isForensicOptimized: engineConfig.isForensicOptimized,
        useSpatioTemporalHawkes: engineConfig.useSpatioTemporalHawkes,
        adversarialMode: engineConfig.adversarialMode,
        forcedOutsiderCount: engineConfig.forcedOutsiderCount,
      },
      simulationParams: {
        depth,
        strategy: strategySlug || `SIGNAL_${domain.toUpperCase()}`,
        initialBankroll: 50000,
        unitBet: 200,
        payoutModel: "LEGACY",
      },
      oosMetrics: comparison.activeMetrics,
    });
  }, [comparison, domain, depth, drawName, engineConfig, strategySlug]);

  const handleSaveScenario = useCallback(() => {
    const rec = buildScenarioRecord();
    if (!rec) return;
    saveSimulationScenario(rec);
    setSavedNotice(true);
    audioEngine.play("success");
    showToast(`Scénario "${rec.label}" archivé dans le coffre OOS.`, "success");
  }, [buildScenarioRecord, showToast]);

  const handleExportJson = useCallback(() => {
    const rec = buildScenarioRecord();
    if (!rec) return;
    const forensic = buildUnifiedForensicFromSimulationScenario(rec, history);
    const blob = new Blob([JSON.stringify(forensic, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `oos_${domain}_${drawName.toLowerCase().replace(/\s+/g, "_")}_${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast("Rapport OOS exporté en JSON.", "success");
  }, [buildScenarioRecord, history, domain, drawName, showToast]);

  const handleExportPdf = useCallback(async () => {
    const rec = buildScenarioRecord();
    if (!rec) return;
    try {
      const forensic = buildUnifiedForensicFromSimulationScenario(rec, history);
      await generateUnifiedForensicScenarioPDF(forensic);
      showToast("Rapport Walk-Forward OOS exporté en PDF.", "success");
    } catch (err: any) {
      showToast("Erreur export PDF : " + (err?.message || "inconnue"), "error");
    }
  }, [buildScenarioRecord, history, showToast]);

  const handleOpenWhatIf = useCallback(() => {
    const rec = buildScenarioRecord();
    if (!rec) return;
    setPendingWhatIfScenario(rec);
    navigateToModule("Simulation", "what_if");
    showToast("Configuration transférée vers le Simulateur What-If.", "info");
  }, [buildScenarioRecord, navigateToModule, showToast]);

  return (
    <section className="bg-slate-950/95 border border-slate-800 rounded-2xl p-5 space-y-4">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono text-slate-400">
            <span className="inline-flex items-center gap-1.5 text-cyan-400 font-bold uppercase">
              <ShieldCheck size={13} className="shrink-0" />
              <span>Audit Causal Hors Échantillon</span>
            </span>
            <span aria-hidden="true">·</span>
            <span>{DOMAIN_SOURCE_LABELS[domain]}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">{drawName}</span>
          </div>
          <h3 className="text-base font-bold text-white tracking-tight">{title}</h3>
          <p className="text-xs text-slate-400 leading-relaxed">{subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-lg font-mono text-xs tabular-nums">
            {[10, 20, 30].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDepth(d)}
                className={`px-2.5 py-1 rounded text-[11px] font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  depth === d
                    ? "bg-slate-800 text-cyan-300 border border-slate-700"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                {d}T
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={runOosEvaluation}
            disabled={loading || history.length < 10}
            className="px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-bold inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 cursor-pointer"
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
            <span>{loading ? "Évaluation..." : comparison ? "Recalculer OOS" : "Lancer Audit OOS"}</span>
          </button>
        </div>
      </div>

      {comparison && (
        <div className="space-y-4 pt-2 border-t border-slate-800/80">
          <OosBenchmarkContractStrip
            metrics={comparison.activeMetrics}
            baselineMetrics={comparison.uniformPriorMetrics}
            title={`Validation Walk-Forward · ${DOMAIN_SOURCE_LABELS[domain]}`}
            subtitle={`Comparaison causale stricte contre H₀ uniforme (Δ Lift ${
              comparison.hitLiftDeltaVsPrior >= 0 ? "+" : ""
            }${comparison.hitLiftDeltaVsPrior.toFixed(2)}x · Δ Brier Skill ${
              comparison.brierSkillDeltaVsPriorPct >= 0 ? "+" : ""
            }${comparison.brierSkillDeltaVsPriorPct.toFixed(2)}%)`}
            sourceLabel={DOMAIN_SOURCE_LABELS[domain]}
            onSaveScenario={handleSaveScenario}
            onExportJSON={handleExportJson}
            onExportPDF={handleExportPdf}
            onOpenWhatIf={handleOpenWhatIf}
            savedNotice={savedNotice}
          />

          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setShowSteps((v) => !v)}
              className="text-xs font-mono text-slate-400 hover:text-cyan-300 transition-colors cursor-pointer"
            >
              {showSteps
                ? "Masquer le détail des tirages évalués"
                : `Afficher les ${comparison.activeMetrics.steps.length} tirages OOS pas à pas`}
            </button>
          </div>

          {showSteps && comparison.activeMetrics.steps.length > 0 && (
            <div className="overflow-x-auto border border-slate-800 rounded-xl bg-slate-900/40">
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                  <tr>
                    <th className="py-2.5 px-3">Date</th>
                    <th className="py-2.5 px-3">Prédit Top 5</th>
                    <th className="py-2.5 px-3">Réel</th>
                    <th className="py-2.5 px-3 text-right">Hits</th>
                    <th className="py-2.5 px-3 text-right">Brier</th>
                    <th className="py-2.5 px-3 text-right">Hurst</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {comparison.activeMetrics.steps.slice(0, 15).map((step) => (
                    <tr key={`${step.stepIndex}-${step.drawDate}`} className="hover:bg-slate-900/70">
                      <td className="py-2 px-3 text-slate-300">{step.drawDate}</td>
                      <td className="py-2 px-3 text-cyan-300">
                        {step.predicted.map((n) => String(n).padStart(2, "0")).join(" · ")}
                      </td>
                      <td className="py-2 px-3 text-slate-300">
                        {step.actual.map((n) => String(n).padStart(2, "0")).join(" · ")}
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-bold ${
                          step.hitCount >= 2
                            ? "text-emerald-400"
                            : step.hitCount === 1
                              ? "text-cyan-300"
                              : "text-slate-500"
                        }`}
                      >
                        {step.hitCount}/5
                      </td>
                      <td className="py-2 px-3 text-right text-slate-300">
                        {step.brierStep.toFixed(5)}
                      </td>
                      <td className="py-2 px-3 text-right text-slate-400">
                        {step.hurstStep.toFixed(3)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
};

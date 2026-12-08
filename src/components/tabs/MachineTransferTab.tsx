import React, { useMemo, useState } from "react";
import { useNexusStore, useUnifiedEngineConfig } from "../../store/useNexusStore";
import {
  Cpu,
  ArrowRight,
  TrendingUp,
  Sparkles,
  ShieldCheck,
  Share2,
  Target,
  Grid,
  RefreshCw,
} from "lucide-react";
import { calculateMachineTransferReport } from "../../services/prediction/machineTransferService";
import { refinalizePredictionSelection } from "../../services/prediction/predictionFinalize";
import { normalizeDrawName } from "../../constants";
import {
  buildMachineTransferInteractiveMatrix,
  evaluateMachineTransferWalkForwardOos,
  type MachineMatrixCell,
} from "../../services/backtest/moduleOosValidators";
import { OosBenchmarkContractStrip } from "./backtest/OosBenchmarkContractStrip";
import { useToast } from "../ui/Toast";
import { audioEngine } from "../../utils/audioEngine";

type LagFilter = "ALL" | "L1" | "L2" | "L3+" | "MIRROR";

export const MachineTransferTab: React.FC<{ drawName: string }> = ({
  drawName,
}) => {
  const history = useNexusStore((state) => state.history);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const lastPrediction = useNexusStore((state) => state.lastPrediction);
  const setActivePrediction = useNexusStore((state) => state.setActivePrediction);
  const engineConfig = useUnifiedEngineConfig();
  const { showToast } = useToast();

  const [oosDepth, setOosDepth] = useState<15 | 25 | 40>(25);
  const [lagFilter, setLagFilter] = useState<LagFilter>("ALL");
  const [selectedCell, setSelectedCell] = useState<MachineMatrixCell | null>(
    null,
  );
  const [activating, setActivating] = useState(false);

  const report = useMemo(() => {
    return calculateMachineTransferReport(drawName, history);
  }, [drawName, history]);

  const oosValidation = useMemo(() => {
    if (!report.hasMachineData || history.length < 10) return null;
    return evaluateMachineTransferWalkForwardOos({
      drawName,
      history,
      depth: oosDepth,
    });
  }, [report.hasMachineData, drawName, history, oosDepth]);

  const interactiveMatrix = useMemo(() => {
    if (!report.hasMachineData) return null;
    return buildMachineTransferInteractiveMatrix(drawName, history);
  }, [report.hasMachineData, drawName, history]);

  const top5TransferNumbers = useMemo(() => {
    if (!report.hasMachineData) return [];
    const seen = new Set<number>();
    const ordered: number[] = [];
    for (const c of report.activeSieveCandidates) {
      if (!seen.has(c.number) && c.number >= 1 && c.number <= 90) {
        seen.add(c.number);
        ordered.push(c.number);
      }
      if (ordered.length === 5) break;
    }
    if (ordered.length < 5) {
      for (const t of report.topHistoricalTransfers) {
        if (!seen.has(t.number) && t.number >= 1 && t.number <= 90) {
          seen.add(t.number);
          ordered.push(t.number);
        }
        if (ordered.length === 5) break;
      }
    }
    return ordered.sort((a, b) => a - b);
  }, [report]);

  const isTop5ActiveInStore = useMemo(() => {
    if (!lastPrediction || top5TransferNumbers.length !== 5) return false;
    const sameDraw =
      !lastPrediction.drawName ||
      normalizeDrawName(lastPrediction.drawName) === normalizeDrawName(drawName);
    return (
      sameDraw &&
      lastPrediction.sourceLabel === "Transfert Machine · Crible Actif" &&
      lastPrediction.suggestedNumbers.length === 5 &&
      top5TransferNumbers.every((n) =>
        lastPrediction.suggestedNumbers.includes(n),
      )
    );
  }, [lastPrediction, top5TransferNumbers, drawName]);

  const handleActivateTop5 = async () => {
    if (!report.hasMachineData || top5TransferNumbers.length !== 5) return;
    audioEngine.play("click");
    setActivating(true);
    try {
      const candidates = report.activeSieveCandidates
        .map((c) => c.number)
        .filter((n) => !top5TransferNumbers.includes(n))
        .slice(0, 10);

      const refinalized = await refinalizePredictionSelection({
        drawName,
        history,
        selection: top5TransferNumbers,
        basePrediction: lastPrediction,
        weights: globalWeights,
        config: engineConfig,
        sourceModule: "orchestration",
        sourceLabel: "Transfert Machine · Crible Actif",
        candidates,
        analysisOverride: `Crible Actif Transfert Machine (${report.directTransferRate.toFixed(1)}% taux direct, plateau ${report.latestMachineNumbers.join("-")})`,
      });

      setActivePrediction(refinalized, {
        sourceModule: "orchestration",
        sourceLabel: "Transfert Machine · Crible Actif",
      });
      audioEngine.play("success");
      showToast(
        "Top-5 Transfert Machine activé et recalibré dans le store.",
        "success",
      );
    } catch (err) {
      console.error(err);
      audioEngine.play("error");
      showToast("Impossible d'activer le Top-5 Transfert.", "error");
    } finally {
      setActivating(false);
    }
  };

  if (!report.hasMachineData) {
    return (
      <div className="bg-slate-950/95 p-8 rounded-2xl border border-slate-800 text-center space-y-4 animate-fade-in">
        <div className="w-12 h-12 rounded-xl bg-amber-500/10 text-amber-400 flex items-center justify-center mx-auto border border-amber-500/30">
          <Cpu size={22} />
        </div>
        <h3 className="text-lg font-black text-white uppercase tracking-tight">
          Transfert Machine Verrouillé (0%) — {drawName}
        </h3>
        <p className="text-xs font-mono text-slate-400 max-w-xl mx-auto leading-relaxed">
          {report.diagnosticRemark} L&apos;algorithme « Transfert Machine » est
          automatiquement neutralisé (poids forcé à 0%) pour {drawName}. Sur les
          tirages enregistrant des numéros Machine, ce module évalue la matrice
          m → w et sa validation causale Walk-Forward face à H₀.
        </p>
      </div>
    );
  }

  const matchesCellFilter = (cell: MachineMatrixCell): boolean => {
    if (lagFilter === "L1") return cell.l1Count > 0;
    if (lagFilter === "L2") return cell.l2Count > 0;
    if (lagFilter === "L3+") return cell.l3Count > 0;
    if (lagFilter === "MIRROR") return cell.mirrorMatch;
    return cell.totalCount > 0 || cell.mirrorMatch;
  };

  return (
    <div className="w-full space-y-6 pb-12 animate-fade-in">
      {/* HEADER DU MODULE */}
      <section className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-slate-950/95 p-6 md:p-7 rounded-2xl border border-slate-800">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-2 text-cyan-400 font-mono font-bold text-[10px] uppercase tracking-wider">
            <Cpu size={13} />
            <span>● MATRICE DE TRANSFERT MACHINE &amp; GAGNANTS · {drawName}</span>
          </div>
          <h2 className="text-2xl md:text-3xl font-black text-white uppercase tracking-tight">
            Transfert Stochastique Machine → Gagnants
          </h2>
          <p className="text-xs text-slate-400 max-w-2xl">
            {report.diagnosticRemark}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums shrink-0">
          <div className="px-4 py-2.5 bg-slate-900 rounded-xl border border-slate-800 text-right">
            <span className="text-[10px] text-slate-400 font-bold block uppercase">
              Taux Direct L1
            </span>
            <span className="text-xl font-black text-cyan-400">
              {report.directTransferRate.toFixed(1)}%
            </span>
          </div>
          {oosValidation && (
            <div className="px-4 py-2.5 bg-slate-900 rounded-xl border border-slate-800 text-right">
              <span className="text-[10px] text-slate-400 font-bold block uppercase">
                Présence L1 OOS
              </span>
              <span className="text-xl font-black text-emerald-400">
                {oosValidation.l1HitRatePct.toFixed(1)}%
              </span>
            </div>
          )}
        </div>
      </section>

      {/* KPIS DE TRANSFERT */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 font-mono tabular-nums">
        <div className="p-4 bg-slate-950/95 rounded-xl border border-slate-800 flex flex-col justify-between">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Tirages avec Machine
          </span>
          <div className="my-2">
            <span className="text-2xl font-black text-white">
              {report.totalDrawsWithMachine}
            </span>
            <span className="text-[10px] text-slate-500 block mt-0.5">
              Historique complet isolé
            </span>
          </div>
          <div className="text-[10px] text-emerald-400 font-bold flex items-center gap-1">
            <ShieldCheck size={12} />
            <span>● Isolation stricte vérifiée</span>
          </div>
        </div>

        <div className="p-4 bg-slate-950/95 rounded-xl border border-slate-800 flex flex-col justify-between">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Moyenne Transferts / Tirage
          </span>
          <div className="my-2">
            <span className="text-2xl font-black text-indigo-400">
              {report.meanTransfersPerDraw.toFixed(2)}
            </span>
            <span className="text-[10px] text-slate-500 block mt-0.5">
              {oosValidation
                ? `OOS L1 moyen : ${oosValidation.meanDirectHitsPerDraw.toFixed(3)} / tirage`
                : "Numéros Machine devenus Gagnants"}
            </span>
          </div>
          <div className="w-full bg-slate-800 h-1.5 rounded-sm overflow-hidden">
            <div
              className="bg-indigo-500 h-full"
              style={{
                width: `${Math.min(100, report.meanTransfersPerDraw * 20)}%`,
              }}
            />
          </div>
        </div>

        <div className="p-4 bg-slate-950/95 rounded-xl border border-slate-800 flex flex-col justify-between">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Distribution du Lag Temporel
          </span>
          <div className="my-2">
            <div className="flex items-baseline gap-2.5">
              <span className="text-base font-black text-cyan-400">
                L1: {report.lagDistribution.lag1}
              </span>
              <span className="text-sm font-bold text-slate-300">
                L2: {report.lagDistribution.lag2}
              </span>
              <span className="text-xs text-slate-400">
                L3+: {report.lagDistribution.lag3}
              </span>
            </div>
            <span className="text-[10px] text-slate-500 block mt-0.5">
              L1 = Transfert immédiat consécutif
            </span>
          </div>
          <div className="text-[10px] text-cyan-400">
            {(() => {
              const totalLags =
                report.lagDistribution.lag1 +
                report.lagDistribution.lag2 +
                report.lagDistribution.lag3;
              return totalLags > 0
                ? `Lag 1 : ${((report.lagDistribution.lag1 / totalLags) * 100).toFixed(0)}% sur ${totalLags} transferts`
                : "n/d";
            })()}
          </div>
        </div>

        <div className="p-4 bg-slate-950/95 rounded-xl border border-slate-800 flex flex-col justify-between">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
            Dernier Plateau Machine
          </span>
          <div className="my-2 flex items-center gap-1.5 flex-wrap">
            {report.latestMachineNumbers.map((n) => (
              <span
                key={n}
                onClick={() => useNexusStore.getState().setInspectingNumber(n)}
                className="w-7 h-7 rounded-lg bg-cyan-500/15 text-cyan-300 font-black text-xs flex items-center justify-center border border-cyan-500/30 cursor-pointer hover:border-cyan-400"
              >
                {n}
              </span>
            ))}
          </div>
          <span className="text-[10px] text-slate-500">
            Cliquez un numéro pour l&apos;inspecter
          </span>
        </div>
      </section>

      {/* BANC DE VALIDATION WALK-FORWARD HORS ÉCHANTILLON (CONTRE H0) */}
      {oosValidation && oosValidation.metrics.evaluatedDraws > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
              ● Validation causale du Crible Transfert Machine (sans fuite future)
            </span>
            <div className="inline-flex bg-slate-950 border border-slate-800 rounded-lg p-1 gap-1">
              {([15, 25, 40] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setOosDepth(d)}
                  className={`px-2.5 py-1 rounded text-[11px] font-mono font-bold uppercase whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    oosDepth === d
                      ? "bg-cyan-600 text-white"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  {d} pas OOS
                </button>
              ))}
            </div>
          </div>

          <OosBenchmarkContractStrip
            metrics={oosValidation.metrics}
            title={`Validation Walk-Forward Transfert Machine — ${drawName}`}
            subtitle="Évaluation hors échantillon des 5 meilleurs candidats issus du plateau Machine T-1 contre le modèle nul uniforme H₀ (5/90)."
            sourceLabel={`Machine → Gagnants · ${oosDepth} pas`}
          />
        </div>
      )}

      {/* CRIBLE ACTIF : CANDIDATS DU TRANSFERT POUR LE PROCHAIN TIRAGE */}
      <section className="bg-slate-950/95 p-6 rounded-2xl border border-slate-800 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-800 pb-4">
          <div>
            <h3 className="text-base font-black text-white uppercase tracking-wide flex items-center gap-2">
              <Sparkles size={16} className="text-cyan-400" />
              <span>Crible de Transfert Actif pour le Prochain Tirage</span>
            </h3>
            <p className="text-xs font-mono text-slate-400 mt-0.5">
              Dérivés du plateau Machine ({report.latestMachineNumbers.join(", ")})
              · {report.activeSieveCandidates.length} candidat(s) classé(s).
            </p>
          </div>

          {top5TransferNumbers.length === 5 && (
            <button
              type="button"
              onClick={handleActivateTop5}
              disabled={activating}
              className={`px-4 py-2 rounded-lg text-[11px] font-mono font-bold uppercase tracking-wider inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                isTop5ActiveInStore
                  ? "bg-emerald-500/20 border border-emerald-500/40 text-emerald-300"
                  : "bg-cyan-600 hover:bg-cyan-500 text-white"
              }`}
            >
              {activating ? (
                <RefreshCw size={13} className="animate-spin" />
              ) : (
                <Target size={13} />
              )}
              <span>
                {isTop5ActiveInStore
                  ? "Top-5 Transfert Actif ✓"
                  : `Activer Top-5 Transfert (${top5TransferNumbers.join("-")})`}
              </span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 font-mono tabular-nums">
          {report.activeSieveCandidates.map((cand) => (
            <div
              key={`${cand.number}-${cand.transferType}`}
              onClick={() =>
                useNexusStore.getState().setInspectingNumber(cand.number)
              }
              className="p-4 bg-slate-900/70 rounded-xl border border-slate-800 space-y-3 hover:border-cyan-500/40 transition-colors cursor-pointer"
            >
              <div className="flex justify-between items-center text-[10px]">
                <span
                  className={`font-bold uppercase ${
                    cand.recommendationTag === "CANDIDAT MAJEUR"
                      ? "text-cyan-300"
                      : cand.recommendationTag === "RÉSONANCE FORTE"
                        ? "text-indigo-300"
                        : "text-slate-400"
                  }`}
                >
                  ● {cand.recommendationTag}
                </span>
                <span className="font-black text-cyan-400">
                  {cand.confidenceScore}% conf.
                </span>
              </div>

              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-cyan-500/10 text-cyan-300 flex items-center justify-center font-black text-lg border border-cyan-500/30">
                  {cand.number}
                </div>
                <div className="min-w-0">
                  <span className="text-[10px] text-slate-400 block truncate">
                    {cand.transferType === "direct"
                      ? "Transfert Direct"
                      : cand.transferType === "mirror"
                        ? `Miroir Machine ${cand.sourceMachineNumber}`
                        : `Transition de ${cand.sourceMachineNumber}`}
                  </span>
                  <span className="text-xs font-bold text-slate-200">
                    {cand.historicalTransferCount} transferts
                  </span>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-800 flex justify-between text-[10px] text-slate-400">
                <span>Conversion :</span>
                <span className="text-cyan-400 font-bold">
                  {cand.transferProbability}%
                </span>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* MATRICE INTERACTIVE MACHINE (m) × GAGNANT (w) */}
      {interactiveMatrix &&
        interactiveMatrix.machineNumbers.length > 0 &&
        interactiveMatrix.winnerCandidates.length > 0 && (
          <section className="bg-slate-950/95 p-6 rounded-2xl border border-slate-800 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
              <div>
                <h4 className="text-sm font-black text-white uppercase tracking-wide flex items-center gap-2">
                  <Grid size={15} className="text-cyan-400" />
                  <span>Matrice Interactive Machine (m) × Gagnant Cible (w)</span>
                </h4>
                <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                  Conversions empiriques L1/L2/L3+ et Lift vs H₀ (5/90). Cliquez une cellule pour inspecter le vecteur de transfert.
                </p>
              </div>

              <div className="inline-flex bg-slate-900 border border-slate-800 rounded-lg p-1 gap-1 shrink-0">
                {(["ALL", "L1", "L2", "L3+", "MIRROR"] as LagFilter[]).map(
                  (f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => setLagFilter(f)}
                      className={`px-2.5 py-1 rounded text-[10px] font-mono font-bold uppercase whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                        lagFilter === f
                          ? "bg-indigo-600 text-white"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      {f === "ALL"
                        ? "Tous"
                        : f === "MIRROR"
                          ? "Miroir/Comp."
                          : f}
                    </button>
                  ),
                )}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse font-mono tabular-nums text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-[10px] text-slate-400 uppercase">
                    <th className="py-2 px-2 text-left">M \ G</th>
                    {interactiveMatrix.winnerCandidates.map((w) => (
                      <th key={w} className="py-2 px-1 text-center">
                        <button
                          type="button"
                          onClick={() =>
                            useNexusStore.getState().setInspectingNumber(w)
                          }
                          className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-indigo-300 hover:border-cyan-400 cursor-pointer"
                        >
                          {String(w).padStart(2, "0")}
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {interactiveMatrix.cells.map((row, rIdx) => {
                    const mNum = interactiveMatrix.machineNumbers[rIdx];
                    return (
                      <tr key={mNum} className="border-b border-slate-900">
                        <td className="py-1.5 px-2 font-bold text-cyan-300">
                          {String(mNum).padStart(2, "0")}
                        </td>
                        {row.map((cell) => {
                          const visible = matchesCellFilter(cell);
                          const isSelected =
                            selectedCell?.machineNum === cell.machineNum &&
                            selectedCell?.winnerNum === cell.winnerNum;
                          const strong = cell.liftVsNull >= 1.3;
                          return (
                            <td key={cell.winnerNum} className="p-1 text-center">
                              <button
                                type="button"
                                onClick={() => {
                                  audioEngine.play("click");
                                  setSelectedCell(isSelected ? null : cell);
                                }}
                                className={`w-full py-1.5 px-1 rounded border text-[10px] transition-colors cursor-pointer ${
                                  !visible
                                    ? "bg-slate-950 border-slate-900 text-slate-700"
                                    : isSelected
                                      ? "bg-cyan-500/30 border-cyan-400 text-white"
                                      : strong
                                        ? "bg-emerald-950/60 border-emerald-500/35 text-emerald-300 hover:border-cyan-400"
                                        : cell.mirrorMatch
                                          ? "bg-fuchsia-950/40 border-fuchsia-500/30 text-fuchsia-300 hover:border-cyan-400"
                                          : "bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-600"
                                }`}
                              >
                                <div className="font-bold">
                                  {cell.l1Count}/{cell.totalCount}
                                </div>
                                <div className="text-[9px] opacity-80">
                                  {cell.liftVsNull.toFixed(1)}x
                                </div>
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {selectedCell && (
              <div className="bg-slate-900/80 border border-cyan-500/30 rounded-xl p-4 grid grid-cols-1 md:grid-cols-4 gap-3 font-mono tabular-nums text-xs">
                <div>
                  <span className="text-[10px] text-cyan-400 uppercase block font-bold">
                    Vecteur Sélectionné
                  </span>
                  <span className="text-base font-black text-white">
                    M:{String(selectedCell.machineNum).padStart(2, "0")} → G:
                    {String(selectedCell.winnerNum).padStart(2, "0")}
                  </span>
                  {selectedCell.mirrorMatch && (
                    <span className="block text-[10px] text-fuchsia-300">
                      ● Symétrie Miroir / Comp. 90
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 uppercase block">
                    Distribution Lags
                  </span>
                  <span className="text-white font-bold">
                    L1:{selectedCell.l1Count} · L2:{selectedCell.l2Count} · L3+:
                    {selectedCell.l3Count}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 uppercase block">
                    Conversion L1
                  </span>
                  <span className="text-cyan-300 font-bold">
                    {selectedCell.conversionRatePct.toFixed(1)}%
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400 uppercase block">
                    Lift vs H₀ (5/90)
                  </span>
                  <span
                    className={`font-black ${
                      selectedCell.liftVsNull >= 1
                        ? "text-emerald-400"
                        : "text-amber-400"
                    }`}
                  >
                    {selectedCell.liftVsNull.toFixed(2)}x
                  </span>
                </div>
              </div>
            )}
          </section>
        )}

      {/* TOP TRANSFERTS HISTORIQUES & LISTE D'AFFINITÉS */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 font-mono tabular-nums">
        <div className="bg-slate-950/95 p-6 rounded-2xl border border-slate-800 space-y-4">
          <h4 className="text-sm font-black text-white uppercase tracking-wider flex items-center gap-2">
            <TrendingUp size={16} className="text-emerald-400" />
            <span>Top Numéros à Forte Conversion Machine → Gagnants</span>
          </h4>
          <div className="space-y-2">
            {report.topHistoricalTransfers.map((item, idx) => (
              <div
                key={item.number}
                onClick={() =>
                  useNexusStore.getState().setInspectingNumber(item.number)
                }
                className="flex items-center justify-between p-3 bg-slate-900/70 rounded-xl border border-slate-800 hover:border-emerald-500/40 text-xs cursor-pointer transition-colors"
              >
                <div className="flex items-center gap-3">
                  <span className="text-[10px] font-black text-slate-400">
                    #{idx + 1}
                  </span>
                  <span className="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-300 font-black text-sm flex items-center justify-center border border-emerald-500/30">
                    {item.number}
                  </span>
                  <span className="text-slate-300">
                    {item.transfersToWinnersCount} transferts gagnants
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-emerald-400 font-bold">
                    {item.conversionRate.toFixed(1)}%
                  </span>
                  <span className="block text-[9px] text-slate-500">
                    sur {item.totalMachineAppearances} passages
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="bg-slate-950/95 p-6 rounded-2xl border border-slate-800 space-y-4">
          <h4 className="text-sm font-black text-white uppercase tracking-wider flex items-center gap-2">
            <Share2 size={16} className="text-indigo-400" />
            <span>Paires d&apos;Affinité Croisée (Machine m → Gagnant w)</span>
          </h4>
          <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1 custom-scrollbar">
            {report.crossAffinityMatrix.map((pair) => (
              <div
                key={`${pair.machineNum}-${pair.winnerNum}`}
                className="flex items-center justify-between p-3 bg-slate-900/70 rounded-xl border border-slate-800 text-xs"
              >
                <div className="flex items-center gap-2">
                  <span className="px-2 py-1 bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 rounded font-black">
                    M:{pair.machineNum}
                  </span>
                  <ArrowRight size={12} className="text-slate-500" />
                  <span className="px-2 py-1 bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 rounded font-black">
                    G:{pair.winnerNum}
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-indigo-300 font-bold">
                    {pair.coOccurrenceCount} occurrences
                  </span>
                  <span className="block text-[9px] text-slate-500">
                    Ratio {(pair.affinityRatio * 100).toFixed(0)}%
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};

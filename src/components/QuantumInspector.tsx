import React, { useEffect, useState, useMemo } from "react";
import { useNexusStore, useNexusActiveGenomicProfile } from "../store/useNexusStore";
import { getNumberDetailedMetrics } from "../services/mathService";
import { buildBallTraceabilityMap } from "../services/prediction/ballTraceabilityService";
import {
  CHROMOSOMAL_ARM_SHORT_LABELS,
  ChromosomalArm,
} from "../shared/algorithmRegistry";
import type { DetailedNumberMetrics } from "../types";
import { NumberBall } from "./NumberBall";
import { SpectralWaveform } from "./SpectralWaveform";
import {
  Activity,
  X,
  TrendingUp,
  Radio,
  Network,
  Thermometer,
  Zap,
  Waves,
  ScanBarcode,
  Atom,
  Crosshair,
  ShieldAlert,
  GitMerge,
  Dna,
  Layers,
} from "lucide-react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
} from "recharts";
import { audioEngine } from "../utils/audioEngine";

export const QuantumInspector: React.FC = () => {
  const inspectingNumber = useNexusStore((state) => state.inspectingNumber);
  const setInspectingNumber = useNexusStore(
    (state) => state.setInspectingNumber,
  );
  const drawName = useNexusStore((state) => state.drawName);
  const history = useNexusStore((state) => state.history);
  const spectral = useNexusStore((state) => state.spectral);
  const fractal = useNexusStore((state) => state.fractal);
  const lastPrediction = useNexusStore((state) => state.lastPrediction);
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const activeGenomicProfile = useNexusActiveGenomicProfile(drawName);

  const [metrics, setMetrics] = useState<DetailedNumberMetrics | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    if (inspectingNumber !== null && history.length > 0) {
      setLoading(true);
      getNumberDetailedMetrics(inspectingNumber, history, spectral, fractal)
        .then((res) => {
          if (!cancelled) setMetrics(res);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else if (inspectingNumber !== null && history.length === 0) {
      setLoading(false);
      setMetrics(null);
    }
    return () => {
      cancelled = true;
    };
  }, [inspectingNumber, history, spectral, fractal]);

  const chartData = useMemo(() => {
    if (!metrics) return [];
    return metrics.historyGraph.map((val, idx) => ({
      idx,
      value: val,
    }));
  }, [metrics]);

  const ballTrace = useMemo(() => {
    if (inspectingNumber === null) return null;
    const stored = lastPrediction?.ballTraceability?.[inspectingNumber];
    if (stored) return stored;
    if (!drawName || history.length === 0) return null;
    const built = buildBallTraceabilityMap({
      drawName,
      history,
      weights: activeGenomicProfile?.appliedWeights || globalWeights,
      numbersToTrace: [inspectingNumber],
      selectedNumbers: lastPrediction?.suggestedNumbers || [],
      prediction: lastPrediction,
      genomicProfile: activeGenomicProfile,
    });
    return built[inspectingNumber] || null;
  }, [inspectingNumber, lastPrediction, drawName, history, activeGenomicProfile, globalWeights]);

  if (inspectingNumber === null) return null;

  return (
    <div
      className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/95 backdrop-blur-2xl animate-fade-in"
      onClick={() => {
        audioEngine.play("click");
        setInspectingNumber(null);
      }}
    >
      <div
        className="bg-slate-900 w-full sm:max-w-4xl rounded-t-[2rem] sm:rounded-3xl shadow-2xl border-t sm:border border-slate-700 overflow-hidden relative flex flex-col max-h-[92vh] sm:max-h-[90vh] pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))] sm:pb-0"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Poignée de glissement tactile pour mobile */}
        <div className="w-12 h-1 bg-white/20 rounded-full mx-auto mt-2.5 mb-1 sm:hidden shrink-0" />

        {/* --- HEADER --- */}
        <div className="p-3.5 sm:p-7 bg-slate-950 border-b border-slate-800 flex justify-between items-center gap-3 relative overflow-hidden">
          <div className="absolute top-0 right-0 p-8 opacity-5 pointer-events-none">
            <Atom size={180} />
          </div>

          <div className="flex items-center gap-3 sm:gap-6 relative z-10">
            <div className="relative group shrink-0">
              <div className="absolute -inset-4 bg-indigo-500/20 rounded-full blur-xl group-hover:bg-indigo-500/30 transition-all"></div>
              <NumberBall
                number={inspectingNumber}
                size="md"
                glow
                preDrawRank={ballTrace?.preDrawRank}
              />
            </div>
            <div>
              <div className="flex items-center gap-2 mb-0.5 sm:mb-1 text-[10px] font-bold text-cyan-400 uppercase tracking-wider">
                <ScanBarcode size={12} />
                <span>Signature Génique &amp; Vectorielle</span>
                {ballTrace && (
                  <>
                    <span className="text-slate-600">·</span>
                    <span className="font-mono text-slate-300 tabular-nums">
                      Rang #{ballTrace.preDrawRank}/90
                    </span>
                  </>
                )}
              </div>
              <h3 className="text-xl sm:text-3xl md:text-4xl font-black text-white tracking-tight leading-none tabular-nums">
                Boule {inspectingNumber}
              </h3>
              <p className="text-[11px] text-slate-400 font-mono mt-1 tabular-nums">
                {drawName || "Tirage Actif"}
                {ballTrace
                  ? ` · Proba ${(ballTrace.calibratedProbability * 100).toFixed(2)}% (×${ballTrace.liftVsUniform.toFixed(2)} vs 5/90)`
                  : ""}
              </p>
            </div>
          </div>

          <button
            onClick={() => {
              audioEngine.play("click");
              setInspectingNumber(null);
            }}
            className="p-2 sm:p-3 bg-white/5 hover:bg-white/10 active:scale-95 rounded-full transition-all z-10 border border-white/10 group touch-manipulation cursor-pointer"
            title="Fermer l'inspecteur"
          >
            <X size={18} className="text-slate-400 group-hover:text-white" />
          </button>
        </div>

        {/* --- BODY --- */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-7 space-y-5 sm:space-y-8 custom-scrollbar bg-gradient-to-b from-slate-900 to-slate-950">
          {loading ? (
            <div className="h-80 flex flex-col items-center justify-center gap-5">
              <div className="relative">
                <div className="w-16 h-16 border-4 border-slate-800 border-t-cyan-500 rounded-full animate-spin"></div>
                <Zap
                  className="absolute inset-0 m-auto text-cyan-400"
                  size={22}
                />
              </div>
              <span className="text-xs font-semibold text-slate-400 uppercase tracking-widest">
                Décodage ADN en cours...
              </span>
            </div>
          ) : (
            metrics && (
              <>
                {/* KPI HUD */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
                  {[
                    {
                      label: "Température",
                      val: `${metrics.temperature}°`,
                      icon: <Thermometer size={16} className="text-rose-500" />,
                      sub: "Chaleur relative",
                    },
                    {
                      label: "Hurst Index",
                      val: metrics.hurst.toFixed(2),
                      icon: <Activity size={16} className="text-emerald-500" />,
                      sub: "Persistance",
                    },
                    {
                      label: "Écart Actuel",
                      val: `${metrics.lastGap}t`,
                      icon: <Radio size={16} className="text-amber-500" />,
                      sub: "Depuis sortie",
                    },
                    {
                      label: "Proba Sortie",
                      val: `${metrics.nextProb}%`,
                      icon: <Crosshair size={16} className="text-indigo-500" />,
                      sub: "Est. Poisson",
                    },
                  ].map((kpi, i) => (
                    <div
                      key={i}
                      className="p-4 sm:p-6 bg-slate-800/50 rounded-2xl sm:rounded-[2rem] border border-slate-700/50 hover:bg-slate-800 transition-colors group"
                    >
                      <div className="flex justify-between items-start mb-2">
                        <div className="p-1.5 sm:p-2 bg-slate-900 rounded-xl border border-slate-700 group-hover:border-slate-600 transition-colors">
                          {kpi.icon}
                        </div>
                      </div>
                      <div className="text-xl sm:text-3xl font-black text-white tracking-tight">
                        {kpi.val}
                      </div>
                      <div className="text-[10px] sm:text-xs font-black text-slate-400 uppercase tracking-widest mt-1">
                        {kpi.label}
                      </div>
                      <div className="text-[9px] sm:text-[10px] text-slate-600 font-medium">
                        {kpi.sub}
                      </div>
                    </div>
                  ))}
                </div>

                {/* WAVEFORM & GRAPH */}
                <div className="grid lg:grid-cols-2 gap-6">
                  <div className="bg-slate-950 rounded-2xl border border-slate-800 p-6 relative overflow-hidden shadow-inner">
                    <div className="flex justify-between items-center mb-6 relative z-10">
                      <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-[0.3em] flex items-center gap-2">
                        <Waves size={14} className="text-indigo-400" />{" "}
                        Résonance Spectrale
                      </h4>
                      <span
                        className={`px-3 py-1 rounded-full text-xs font-bold uppercase border ${metrics.hurst > 0.5 ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30" : "bg-rose-500/10 text-rose-400 border-rose-500/30"}`}
                      >
                        {metrics.hurst > 0.5
                          ? "Signal Cohérent"
                          : "Signal Bruit"}
                      </span>
                    </div>
                    <div className="h-40 w-full rounded-2xl overflow-hidden bg-black/20 border border-white/5">
                      <SpectralWaveform
                        energy={metrics.temperature}
                        hurst={metrics.hurst}
                      />
                    </div>
                  </div>

                  <div className="bg-slate-950 rounded-2xl border border-slate-800 p-6 relative overflow-hidden shadow-inner">
                    <div className="flex justify-between items-center mb-6 relative z-10">
                      <h4 className="text-[10px] font-black text-slate-400 uppercase tracking-[0.3em] flex items-center gap-2">
                        <TrendingUp size={14} className="text-emerald-400" />{" "}
                        Densité Temporelle
                      </h4>
                      <span className="text-xs text-slate-500 font-mono">
                        20 derniers tirages
                      </span>
                    </div>
                    <div className="h-40 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={chartData}>
                          <defs>
                            <linearGradient
                              id="colorGraph"
                              x1="0"
                              y1="0"
                              x2="0"
                              y2="1"
                            >
                              <stop
                                offset="5%"
                                stopColor="#10b981"
                                stopOpacity={0.3}
                              />
                              <stop
                                offset="95%"
                                stopColor="#10b981"
                                stopOpacity={0}
                              />
                            </linearGradient>
                          </defs>
                          <Tooltip
                            contentStyle={{
                              backgroundColor: "#0f172a",
                              border: "1px solid #334155",
                              borderRadius: "8px",
                              fontSize: "10px",
                            }}
                          />
                          <Area
                            type="step"
                            dataKey="value"
                            stroke="#10b981"
                            strokeWidth={2}
                            fill="url(#colorGraph)"
                            animationDuration={1000}
                          />
                          <XAxis hide />
                          <YAxis hide domain={[0, 1.2]} />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  </div>
                </div>

                {/* SYNERGIES & ANTAGONISMES */}
                <div className="grid md:grid-cols-2 gap-6">
                  <div className="bg-emerald-900/10 p-8 rounded-2xl border border-emerald-500/20 relative overflow-hidden">
                    <div className="absolute top-0 right-0 p-6 opacity-10">
                      <GitMerge size={80} className="text-emerald-500" />
                    </div>
                    <h4 className="text-[10px] font-black text-emerald-400 uppercase tracking-[0.3em] mb-6 flex items-center gap-2 relative z-10">
                      <Network size={14} /> Synergies (Affinités)
                    </h4>
                    <div className="flex gap-3 flex-wrap relative z-10">
                      {metrics.affinity.length > 0 ? (
                        metrics.affinity.map((n) => (
                          <NumberBall key={n} number={n} size="md" />
                        ))
                      ) : (
                        <span className="text-slate-500 text-xs italic">
                          Aucune affinité forte détectée.
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="bg-rose-900/10 p-8 rounded-2xl border border-rose-500/20 relative overflow-hidden">
                    <div className="absolute top-0 right-0 p-6 opacity-10">
                      <ShieldAlert size={80} className="text-rose-500" />
                    </div>
                    <h4 className="text-[10px] font-black text-rose-400 uppercase tracking-[0.3em] mb-6 flex items-center gap-2 relative z-10">
                      <X size={14} /> Némésis (Antagonismes)
                    </h4>
                    <div className="flex gap-3 flex-wrap relative z-10">
                      {metrics.nemesis.length > 0 ? (
                        metrics.nemesis.map((n) => (
                          <NumberBall key={n} number={n} size="md" />
                        ))
                      ) : (
                        <span className="text-slate-500 text-xs italic">
                          Aucun blocage détecté.
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* TRAÇABILITÉ GÉNIQUE COMPLÈTE (25 GÈNES) */}
                {ballTrace && (
                  <div className="bg-slate-950/90 p-5 sm:p-7 rounded-2xl border border-indigo-500/25 space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-4">
                      <div className="flex items-center gap-2.5">
                        <div className="p-2 rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-400">
                          <Dna size={16} />
                        </div>
                        <div>
                          <h4 className="text-xs font-black text-white uppercase tracking-wider">
                            Traçabilité Génique Complète (25 Gènes)
                          </h4>
                          <p className="text-[11px] text-slate-400 font-mono tabular-nums mt-0.5">
                            Rang pré-tirage #{ballTrace.preDrawRank}/90 · Proba {(ballTrace.calibratedProbability * 100).toFixed(2)}% · Lift ×{ballTrace.liftVsUniform.toFixed(2)} · Hits historiques {ballTrace.historicalWinCount}
                            {ballTrace.fromMachineTransfer ? " · Transfert Machine récent" : ""}
                          </p>
                        </div>
                      </div>
                      <span className="text-[10px] font-mono text-cyan-300 tabular-nums">
                        Rétention λ {((activeGenomicProfile?.proofGuard?.retentionLambda ?? 0) * 100).toFixed(0)}%
                      </span>
                    </div>

                    {/* 4 Bras Chromosomiques */}
                    <div className="space-y-2">
                      <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        <Layers size={12} className="text-cyan-400" />
                        <span>Répartition par Bras Chromosomique</span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                        {(Object.keys(CHROMOSOMAL_ARM_SHORT_LABELS) as ChromosomalArm[]).map((arm) => {
                          const sharePct = Math.max(0, Math.min(100, ballTrace.armContributions[arm] || 0));
                          return (
                            <div
                              key={arm}
                              className="bg-slate-900 border border-slate-800 rounded-xl p-2.5 space-y-1.5"
                            >
                              <div className="flex items-center justify-between text-[10px]">
                                <span className="font-semibold text-slate-300 truncate">
                                  {CHROMOSOMAL_ARM_SHORT_LABELS[arm]}
                                </span>
                                <span className="font-mono font-bold text-indigo-300 tabular-nums">
                                  {sharePct.toFixed(1)}%
                                </span>
                              </div>
                              <div className="h-1.5 w-full rounded-full bg-slate-800 overflow-hidden">
                                <div
                                  className="h-full rounded-full bg-indigo-500"
                                  style={{ width: `${sharePct}%` }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Gènes Promoteurs & Freinateurs */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="bg-slate-900/90 border border-emerald-500/20 rounded-xl p-4 space-y-2.5">
                        <h5 className="text-[10px] font-black uppercase tracking-wider text-emerald-400">
                          Top Gènes Promoteurs
                        </h5>
                        <div className="space-y-2">
                          {ballTrace.promotingGenes.map((gene) => (
                            <div
                              key={gene.algoKey}
                              className="flex items-center justify-between gap-2 text-xs border-b border-slate-800/70 pb-1.5 last:border-b-0 last:pb-0"
                            >
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-200 truncate">
                                  {gene.shortLabel}
                                </div>
                                <div className="text-[10px] text-slate-400 font-mono tabular-nums">
                                  Poids {gene.activeWeightPct.toFixed(1)}% · Δ neutre {gene.deltaVsNeutralPct >= 0 ? "+" : ""}
                                  {gene.deltaVsNeutralPct.toFixed(1)}%
                                </div>
                              </div>
                              <span className="font-mono font-bold text-emerald-400 tabular-nums shrink-0">
                                {gene.shapSharePct.toFixed(1)}%
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="bg-slate-900/90 border border-rose-500/20 rounded-xl p-4 space-y-2.5">
                        <h5 className="text-[10px] font-black uppercase tracking-wider text-rose-400">
                          Gènes Freinateurs &amp; Codons
                        </h5>
                        <div className="space-y-2">
                          {ballTrace.repressingGenes.map((gene) => (
                            <div
                              key={gene.algoKey}
                              className="flex items-center justify-between gap-2 text-xs border-b border-slate-800/70 pb-1.5 last:border-b-0 last:pb-0"
                            >
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-200 truncate">
                                  {gene.shortLabel}
                                </div>
                                <div className="text-[10px] text-slate-400 font-mono tabular-nums">
                                  Poids {gene.activeWeightPct.toFixed(1)}% · Score {gene.channelScore.toFixed(1)}
                                </div>
                              </div>
                              <span className="font-mono font-bold text-rose-400 tabular-nums shrink-0">
                                {gene.deltaVsNeutralPct >= 0 ? "+" : ""}
                                {gene.deltaVsNeutralPct.toFixed(1)}%
                              </span>
                            </div>
                          ))}
                        </div>
                        {ballTrace.epistaticCodonMatches.length > 0 && (
                          <div className="pt-2 border-t border-slate-800 space-y-1">
                            <div className="text-[10px] font-bold uppercase tracking-wider text-violet-300 flex items-center gap-1">
                              <GitMerge size={11} /> Codons Épistatiques Actifs
                            </div>
                            <p className="text-[11px] text-slate-300 font-mono">
                              {ballTrace.epistaticCodonMatches.join(" · ")}
                            </p>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )
          )}
        </div>

        {/* --- FOOTER --- */}
        <div className="p-6 border-t border-slate-800 bg-slate-900 flex justify-center">
          <p className="text-[10px] text-slate-500 font-mono text-center max-w-lg">
            LES PROBABILITÉS ET SCORES GÉNIQUES SONT DES ESTIMATIONS STOCHASTIQUES
            CONTINUES ET NE GARANTISSENT PAS LE RÉSULTAT FUTUR.
          </p>
        </div>
      </div>
    </div>
  );
};

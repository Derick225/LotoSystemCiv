import React from 'react';
import {
  Activity,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  Layers,
  Play,
  RotateCw,
  Sliders,
} from 'lucide-react';
import type {
  MultiScalePatternAnalysis,
  PatternWalkForwardResult,
  StoufferChannelWeights,
} from '../../../services/prediction/patternDiscoveryService';
import { NumberBall } from '../../NumberBall';

interface MultiScaleWalkForwardPanelProps {
  activeCycleLength: number;
  isMultiScaleMode: boolean;
  multiScale: MultiScalePatternAnalysis;
  hasOosCalibratedWeights: boolean;
  activeChannelWeights: StoufferChannelWeights;
  onSelectResolution: (cycleLength: number) => void;
  onApplyTicket: (numbers: number[], label: string) => void;
  walkForwardResult: PatternWalkForwardResult | null;
  isRunningWalkForward: boolean;
  wfSteps: number;
  maxWfSteps: number;
  wfMode: 'active' | 'auto' | 'multiscale';
  onChangeWfSteps: (steps: number) => void;
  onChangeWfMode: (mode: 'active' | 'auto' | 'multiscale') => void;
  onRunWalkForward: () => void;
  onApplyOosWeights: (weights: StoufferChannelWeights) => void;
  onResetWeights: () => void;
}

const CHANNEL_LABELS: Array<{ key: keyof StoufferChannelWeights; label: string }> = [
  { key: 'primed', label: 'Amorçage' },
  { key: 'transition', label: 'Markov' },
  { key: 'periodic', label: 'Périodique' },
  { key: 'phase', label: 'Phase χ²' },
  { key: 'synergy', label: 'Synergie' },
  { key: 'machine', label: 'Machine→Gagn.' },
];

export const MultiScaleWalkForwardPanel: React.FC<MultiScaleWalkForwardPanelProps> = ({
  activeCycleLength,
  isMultiScaleMode,
  multiScale,
  hasOosCalibratedWeights,
  activeChannelWeights,
  onSelectResolution,
  onApplyTicket,
  walkForwardResult,
  isRunningWalkForward,
  wfSteps,
  maxWfSteps,
  wfMode,
  onChangeWfSteps,
  onChangeWfMode,
  onRunWalkForward,
  onApplyOosWeights,
  onResetWeights,
}) => {
  const verdictMeta =
    walkForwardResult?.verdict === 'OUTPERFORMS_H0'
      ? {
          label: '● SURPASSE H0',
          cls: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/35',
          icon: <CheckCircle2 size={13} className="text-emerald-400" />,
        }
      : walkForwardResult?.verdict === 'UNDERPERFORMS_H0'
        ? {
            label: '✖ SOUS H0',
            cls: 'text-rose-300 bg-rose-500/15 border-rose-500/35',
            icon: <AlertTriangle size={13} className="text-rose-400" />,
          }
        : {
            label: '▲ PARITÉ H0',
            cls: 'text-amber-300 bg-amber-500/15 border-amber-500/35',
            icon: <ShieldCheck size={13} className="text-amber-400" />,
          };

  return (
    <div className="space-y-6">
      {/* Matrice Multi-Échelles [5, 8, 10, 15, 20] + Fusion */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-xs font-bold uppercase tracking-widest text-slate-200 flex items-center gap-2">
              <Layers size={14} className="text-cyan-400" />
              Spectre Multi-Échelles (5T · 8T · 10T · 15T · 20T) &amp; Entropie Optimale
            </h4>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Compare toutes les résolutions de cycles pour éliminer le découpage arbitraire. Résolution optimale détectée :{' '}
              <strong className="font-mono text-cyan-300">{multiScale.optimalCycleLength}T</strong>.
            </p>
          </div>
          <button
            onClick={() =>
              onApplyTicket(
                multiScale.fusedOptimalFive,
                `Fusion Multi-Échelles (${multiScale.optimalCycleLength}T opt.)`
              )
            }
            disabled={multiScale.fusedOptimalFive.length < 5}
            className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            Charger Top-5 Fusionné ({multiScale.fusedTicketStoufferZ >= 0 ? '+' : ''}
            {multiScale.fusedTicketStoufferZ.toFixed(2)}σ)
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-3">
          {multiScale.resolutions.map((res) => {
            const isOptimal = res.cycleLength === multiScale.optimalCycleLength;
            const isCurrent = !isMultiScaleMode && res.cycleLength === activeCycleLength;
            return (
              <div
                key={res.cycleLength}
                className={`p-3.5 rounded-xl border space-y-2.5 transition-colors ${
                  isCurrent
                    ? 'bg-slate-950 border-indigo-500/70'
                    : isOptimal
                      ? 'bg-slate-950/90 border-cyan-500/40'
                      : 'bg-slate-950/60 border-slate-800 hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-mono font-bold text-white tabular-nums">
                      {res.cycleLength}T
                    </span>
                    {isOptimal && (
                      <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-[9px] font-mono font-bold text-cyan-300 uppercase">
                        Optimal
                      </span>
                    )}
                  </div>
                  <button
                    onClick={() => onSelectResolution(res.cycleLength)}
                    className="px-2 py-0.5 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-[10px] font-semibold text-slate-300 cursor-pointer"
                  >
                    {isCurrent ? 'Actif' : 'Inspecter'}
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono tabular-nums">
                  <div className="bg-slate-900/70 px-2 py-1 rounded border border-slate-800/80">
                    <span className="text-slate-500 block">Z_ticket</span>
                    <span
                      className={
                        res.ticketStoufferZScore >= 1.645
                          ? 'text-emerald-400 font-bold'
                          : 'text-slate-200 font-bold'
                      }
                    >
                      {res.ticketStoufferZScore >= 0 ? '+' : ''}
                      {res.ticketStoufferZScore.toFixed(2)}σ
                    </span>
                  </div>
                  <div className="bg-slate-900/70 px-2 py-1 rounded border border-slate-800/80">
                    <span className="text-slate-500 block">Entropie H</span>
                    <span className="text-slate-200 font-bold">
                      {res.overallCycleEntropy !== null ? res.overallCycleEntropy.toFixed(3) : 'n/d'}
                    </span>
                  </div>
                  <div className="bg-slate-900/70 px-2 py-1 rounded border border-slate-800/80">
                    <span className="text-slate-500 block">Amorcés / FDR</span>
                    <span className="text-amber-300 font-bold">
                      {res.primedCount} / {res.validatedFdrCount}
                    </span>
                  </div>
                  <div className="bg-slate-900/70 px-2 py-1 rounded border border-slate-800/80">
                    <span className="text-slate-500 block">Conf. EB</span>
                    <span className="text-emerald-300 font-bold">{res.selectionConfidence}%</span>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1 pt-1">
                  {res.optimalFive.map((num) => (
                    <NumberBall key={num} number={num} size="xs" selected={isCurrent} />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Pondération Active des Canaux Stouffer + Audit Walk-Forward OOS */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-xs font-bold uppercase tracking-widest text-slate-200 flex items-center gap-2">
              <Activity size={14} className="text-emerald-400" />
              Validation Walk-Forward Hors-Échantillon &amp; Calibration des Canaux Stouffer
            </h4>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Chaque pas t n&apos;observe strictement que [t+1..N-1]. Mesure les hits réels vs H0 (25.40% ≥1 hit) et calibre les poids bayésiens par canal.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={wfMode}
              onChange={(e) => onChangeWfMode(e.target.value as 'active' | 'auto' | 'multiscale')}
              disabled={isRunningWalkForward}
              aria-label="Stratégie Walk-Forward"
              className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-200"
            >
              <option value="active">Cycle {activeCycleLength}T</option>
              <option value="auto">Auto Entropie Min</option>
              <option value="multiscale">Multi-Échelles Fusion</option>
            </select>

            <select
              value={wfSteps}
              onChange={(e) => onChangeWfSteps(Number(e.target.value))}
              disabled={isRunningWalkForward || maxWfSteps < 1}
              aria-label="Pas Walk-Forward"
              className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-mono text-slate-200"
            >
              {[5, 8, 12, 16]
                .filter((v) => v <= Math.max(5, maxWfSteps))
                .map((v) => (
                  <option key={v} value={v}>
                    {v} pas OOS
                  </option>
                ))}
            </select>

            <button
              onClick={onRunWalkForward}
              disabled={isRunningWalkForward || maxWfSteps < 1}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50 cursor-pointer"
            >
              {isRunningWalkForward ? (
                <RotateCw size={13} className="animate-spin" />
              ) : (
                <Play size={13} />
              )}
              Exécuter Audit OOS
            </button>
          </div>
        </div>

        {/* Barre des Poids Actifs de Stouffer */}
        <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono tabular-nums">
            <span className="text-slate-400 uppercase font-sans font-bold text-[10px] flex items-center gap-1 mr-1">
              <Sliders size={12} className="text-indigo-400" />
              Poids Canaux ({hasOosCalibratedWeights ? 'Calibrés OOS' : 'Unitaires'}) :
            </span>
            {CHANNEL_LABELS.filter(
              (c) => c.key !== 'machine' || multiScale.hasMachineChannel
            ).map(({ key, label }) => {
              const w = activeChannelWeights[key];
              const tone =
                w > 1.05
                  ? 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10'
                  : w < 0.95
                    ? 'text-amber-300 border-amber-500/30 bg-amber-500/10'
                    : 'text-slate-300 border-slate-800 bg-slate-900';
              return (
                <span key={key} className={`px-2 py-0.5 rounded border ${tone}`}>
                  {label}: {w.toFixed(2)}×
                </span>
              );
            })}
          </div>
          {hasOosCalibratedWeights && (
            <button
              onClick={onResetWeights}
              className="px-2.5 py-1 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-[10px] font-semibold text-slate-300 cursor-pointer"
            >
              Réinitialiser 1.00×
            </button>
          )}
        </div>

        {walkForwardResult ? (
          <div className="space-y-4">
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">
                  Verdict Statistique
                </div>
                <div
                  className={`mt-1.5 inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-xs font-mono font-bold ${verdictMeta.cls}`}
                >
                  {verdictMeta.icon}
                  {verdictMeta.label}
                </div>
                <div className="text-[10px] font-mono text-slate-500 mt-1 tabular-nums">
                  Z={walkForwardResult.zScore} · p={walkForwardResult.pValue}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">
                  Hits / Tirage (Top-5)
                </div>
                <div className="text-lg font-mono font-bold text-white tabular-nums mt-0.5">
                  {walkForwardResult.meanHitsPerDraw.toFixed(3)}
                </div>
                <div className="text-[10px] font-mono text-slate-400 tabular-nums">
                  H0: {walkForwardResult.baselineHitsPerDraw.toFixed(3)} · Lift ×
                  {walkForwardResult.liftVsRandom.toFixed(2)}
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">
                  Taux ≥ 1 Hit
                </div>
                <div className="text-lg font-mono font-bold text-emerald-400 tabular-nums mt-0.5">
                  {(walkForwardResult.atLeastOneHitRate * 100).toFixed(1)}%
                </div>
                <div className="text-[10px] font-mono text-slate-400 tabular-nums">
                  H0: {(walkForwardResult.baselineAtLeastOneHitRate * 100).toFixed(1)}%
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">
                  Score de Brier (90)
                </div>
                <div className="text-lg font-mono font-bold text-sky-400 tabular-nums mt-0.5">
                  {walkForwardResult.meanBrierScore.toFixed(5)}
                </div>
                <div className="text-[10px] font-mono text-slate-400 tabular-nums">
                  BSS: {(walkForwardResult.brierSkillScore * 100).toFixed(2)}%
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex flex-col justify-between">
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-slate-400">
                    Rang Moy. Gagnants
                  </div>
                  <div className="text-lg font-mono font-bold text-violet-300 tabular-nums mt-0.5">
                    #{walkForwardResult.meanWinnerRank.toFixed(1)}
                  </div>
                </div>
                <button
                  onClick={() => onApplyOosWeights(walkForwardResult.calibratedChannelWeights)}
                  className="mt-1 px-2 py-1 rounded bg-indigo-600/20 hover:bg-indigo-600/35 border border-indigo-500/40 text-indigo-200 text-[10px] font-semibold transition-colors cursor-pointer"
                >
                  Appliquer Poids Stouffer OOS
                </button>
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-950">
              <table className="w-full text-left font-mono text-xs tabular-nums">
                <thead className="bg-slate-900/90 text-[10px] uppercase text-slate-400 border-b border-slate-800">
                  <tr>
                    <th className="px-3 py-2">Date (t)</th>
                    <th className="px-3 py-2">Train / Cycle</th>
                    <th className="px-3 py-2">Top-5 Motifs</th>
                    <th className="px-3 py-2">Gagnants Réels</th>
                    <th className="px-3 py-2 text-right">Hits</th>
                    <th className="px-3 py-2 text-right">Brier</th>
                    <th className="px-3 py-2 text-right">Rang Moy.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {walkForwardResult.steps.map((st) => {
                    const winnerSet = new Set(st.actualWinners);
                    return (
                      <tr key={st.stepIndex} className="hover:bg-slate-900/40">
                        <td className="px-3 py-2 text-slate-300">{st.drawDate}</td>
                        <td className="px-3 py-2 text-slate-500">
                          {st.trainingDepth}T ({st.cycleLengthUsed}T)
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap gap-1">
                            {st.predictedTop5.map((n) => (
                              <span
                                key={n}
                                className={`px-1.5 py-0.5 rounded border text-[11px] font-bold ${
                                  winnerSet.has(n)
                                    ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                                    : 'bg-slate-900 border-slate-800 text-slate-300'
                                }`}
                              >
                                {n}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-slate-400">
                          {st.actualWinners.join(' · ')}
                        </td>
                        <td className="px-3 py-2 text-right font-bold">
                          <span
                            className={
                              st.exactHits > 0 ? 'text-emerald-400' : 'text-slate-500'
                            }
                          >
                            {st.exactHits}/5
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right text-slate-300">
                          {st.brierScore.toFixed(4)}
                        </td>
                        <td className="px-3 py-2 text-right text-slate-300">
                          #{st.meanWinnerRank.toFixed(1)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="p-4 rounded-xl border border-dashed border-slate-800 bg-slate-950/50 text-xs text-slate-400">
            Exécutez l&apos;audit Walk-Forward OOS pour mesurer les hits réels, le Brier score hors-échantillon et calibrer automatiquement les poids des canaux Stouffer sans fuite temporelle.
          </div>
        )}
      </div>
    </div>
  );
};

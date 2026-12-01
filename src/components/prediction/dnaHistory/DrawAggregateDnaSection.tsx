import React, { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { CheckCircle2, Fingerprint, Layers, ShieldCheck } from 'lucide-react';
import type { DrawResult } from '../../../types';
import type {
  NumberDnaAttribution,
  PredictionDnaAuditLog,
} from '../../../services/prediction/dnaAuditLogService';
import { formatDate } from '../../../services/lotteryService';
import { NumberBall } from '../../NumberBall';
import { getAlgoLabel } from './dnaHistoryUtils';

interface DrawAggregateDnaSectionProps {
  drawName: string;
  draw: DrawResult;
  sequenceNumber: number;
  attributions: Record<number, NumberDnaAttribution>;
  matchedAuditLog: PredictionDnaAuditLog | null;
  selectedNumber: number | null;
  onSelectNumber: (num: number) => void;
}

export const DrawAggregateDnaSection: React.FC<DrawAggregateDnaSectionProps> = ({
  drawName,
  draw,
  sequenceNumber,
  attributions,
  matchedAuditLog,
  selectedNumber,
  onSelectNumber,
}) => {
  const synthesis = useMemo(() => {
    const winners = draw.gagnants || [];
    const validAttrs = winners.map((n) => attributions[n]).filter(Boolean);
    if (validAttrs.length === 0) return null;

    const sumActivation: Record<string, number> = {};
    const priorPctMap: Record<string, number> = {};
    let rankSum = 0;
    let spectralSum = 0;
    let top10Count = 0;
    let top18Count = 0;
    let hitCount = 0;
    let machineCarryCount = 0;

    validAttrs.forEach((attr) => {
      const rank = attr.preDrawRank ?? 45.5;
      rankSum += rank;
      spectralSum += attr.spectralPower;
      if (rank <= 10) top10Count++;
      if (rank <= 18) top18Count++;
      if (attr.isHit) hitCount++;
      if (attr.fromPrevMachine || attr.inMachineTray) machineCarryCount++;

      Object.entries(attr.microDna).forEach(([algo, pct]) => {
        sumActivation[algo] = (sumActivation[algo] || 0) + pct;
        if (attr.normalizedWeightsUsed && priorPctMap[algo] === undefined) {
          priorPctMap[algo] = attr.normalizedWeightsUsed[algo] ?? 0;
        }
      });
    });

    const count = validAttrs.length;
    const rankedAlgos = Object.entries(sumActivation)
      .map(([algo, sum]) => {
        const meanActivation = Number((sum / count).toFixed(2));
        const activeWeight = Number((priorPctMap[algo] ?? 0).toFixed(2));
        return {
          algo,
          label: getAlgoLabel(algo),
          shortLabel:
            getAlgoLabel(algo).length > 16
              ? `${getAlgoLabel(algo).slice(0, 15)}…`
              : getAlgoLabel(algo),
          meanActivation,
          activeWeight,
          delta: Number((meanActivation - activeWeight).toFixed(2)),
        };
      })
      .filter((item) => item.meanActivation > 0 || item.activeWeight > 0)
      .sort((a, b) => b.meanActivation - a.meanActivation);

    return {
      meanRank: rankSum / count,
      meanSpectral: spectralSum / count,
      top10Count,
      top18Count,
      hitCount,
      machineCarryCount,
      totalWinners: winners.length,
      chartAlgos: rankedAlgos.slice(0, 8),
      matrixAlgos: rankedAlgos.slice(0, 6),
    };
  }, [draw.gagnants, attributions]);

  const meanRankBetterThanUniform = synthesis ? synthesis.meanRank < 45.5 : false;

  return (
    <div className="space-y-4">
      {/* En-tête du tirage sélectionné & traçabilité */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-3 pb-4 border-b border-slate-800">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              <span className="font-mono font-bold text-indigo-300 tabular-nums">
                SÉQ. #{sequenceNumber}
              </span>
              <span>·</span>
              <span className="font-semibold text-white">
                {drawName} — {formatDate(draw.date)}
              </span>
              <span>·</span>
              {matchedAuditLog ? (
                <span className="inline-flex items-center gap-1 text-emerald-400 font-medium">
                  <ShieldCheck size={13} />
                  Log pré-tirage vérifié
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-sky-400 font-medium">
                  <Layers size={13} />
                  Reconstitution causale anté-tirage
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
              <Fingerprint size={12} className="text-purple-400 shrink-0" />
              <span>
                {matchedAuditLog
                  ? 'Empreinte loggée :'
                  : 'Mode d’attribution :'}
              </span>
              <span className="font-mono text-slate-300">
                {matchedAuditLog
                  ? matchedAuditLog.dnaFingerprint
                  : 'Poids actifs courants sur historique antérieur au tirage'}
              </span>
              {matchedAuditLog?.driftScore !== undefined && (
                <>
                  <span>·</span>
                  <span
                    className={`font-mono font-semibold tabular-nums ${
                      matchedAuditLog.driftScore < 20
                        ? 'text-emerald-400'
                        : matchedAuditLog.driftScore < 45
                        ? 'text-amber-400'
                        : 'text-rose-400'
                    }`}
                  >
                    Dérive log : {matchedAuditLog.driftScore}%
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* KPI strip plat (1 ligne / 4 métriques) */}
        {synthesis && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-slate-950/60 border border-slate-800/80 rounded-xl px-3.5 py-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Rang Pré-Tirage Moyen
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span
                  className={`text-lg font-mono font-bold tabular-nums ${
                    meanRankBetterThanUniform ? 'text-emerald-400' : 'text-slate-200'
                  }`}
                >
                  #{synthesis.meanRank.toFixed(1)}
                </span>
                <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                  / 90 (réf. 45.5)
                </span>
              </div>
            </div>

            <div className="bg-slate-950/60 border border-slate-800/80 rounded-xl px-3.5 py-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Captures Pré-Tirage
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-lg font-mono font-bold text-indigo-300 tabular-nums">
                  {synthesis.top10Count}/{synthesis.totalWinners}
                </span>
                <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                  Top 10 · {synthesis.top18Count}/{synthesis.totalWinners} Top 18
                </span>
              </div>
            </div>

            <div className="bg-slate-950/60 border border-slate-800/80 rounded-xl px-3.5 py-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Puissance Spectrale Moy.
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-lg font-mono font-bold text-purple-300 tabular-nums">
                  {synthesis.meanSpectral.toFixed(2)}
                </span>
                <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                  / 10.00
                </span>
              </div>
            </div>

            <div className="bg-slate-950/60 border border-slate-800/80 rounded-xl px-3.5 py-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Hits &amp; Machine
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-lg font-mono font-bold text-slate-200 tabular-nums">
                  {matchedAuditLog ? `${synthesis.hitCount}/${synthesis.totalWinners}` : '—'}
                </span>
                <span className="text-[11px] text-slate-400">
                  {matchedAuditLog ? 'hits' : 'sans log'}
                  {synthesis.machineCarryCount > 0
                    ? ` · ${synthesis.machineCarryCount} trace mach.`
                    : ''}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Sélecteur des 5 boules gagnantes */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Numéros gagnants — sélectionner pour inspecter le vecteur Micro-ADN
            </span>
            {Array.isArray(draw.machine) && draw.machine.length > 0 && (
              <span className="text-[11px] font-mono text-slate-400 tabular-nums">
                Machine : {draw.machine.join(' · ')}
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            {draw.gagnants.map((num) => {
              const isSel = selectedNumber === num;
              const attr = attributions[num];
              const rank = attr?.preDrawRank;

              return (
                <button
                  key={num}
                  type="button"
                  onClick={() => onSelectNumber(num)}
                  className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer flex items-center gap-2.5 ${
                    isSel
                      ? 'bg-indigo-600/20 border-indigo-400 ring-1 ring-indigo-500/40'
                      : 'bg-slate-950/70 border-slate-800 hover:border-slate-700 hover:bg-slate-900'
                  }`}
                >
                  <NumberBall number={num} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-mono font-bold text-white tabular-nums">
                        {rank !== undefined ? `#${rank}` : `N°${num}`}
                      </span>
                      {attr?.isHit && (
                        <CheckCircle2 size={12} className="text-emerald-400 shrink-0" />
                      )}
                    </div>
                    <div className="text-[10px] text-indigo-300 truncate">
                      {attr?.dominantAlgoLabel || 'Calcul…'}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Synthèse ADN du Tirage : Graphique + Matrice 5 Boules x Top 6 Algos */}
      {synthesis && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          {/* Graphique Comparatif ADN Tirage vs Poids Actifs */}
          <div className="xl:col-span-6 bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                  ADN Moyen du Tirage vs Poids Actifs
                </h4>
                <p className="text-[11px] text-slate-400">
                  Top 8 canaux activés sur l’ensemble des {synthesis.totalWinners} numéros gagnants (%)
                </p>
              </div>
            </div>

            <div className="h-[230px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={synthesis.chartAlgos}
                  layout="vertical"
                  margin={{ top: 4, right: 16, left: 4, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" horizontal={false} />
                  <XAxis
                    type="number"
                    tick={{ fill: '#94a3b8', fontSize: 10 }}
                    tickFormatter={(v) => `${v}%`}
                    stroke="#334155"
                  />
                  <YAxis
                    type="category"
                    dataKey="shortLabel"
                    width={112}
                    tick={{ fill: '#cbd5e1', fontSize: 10 }}
                    stroke="#334155"
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0f172a',
                      borderColor: '#334155',
                      borderRadius: '0.75rem',
                      fontSize: '11px',
                      color: '#f1f5f9',
                    }}
                    formatter={(value: number, name: string) => [
                      `${Number(value).toFixed(2)}%`,
                      name,
                    ]}
                    labelFormatter={(_, payload) =>
                      payload?.[0]?.payload?.label || ''
                    }
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar
                    dataKey="meanActivation"
                    name="ADN Tirage (%)"
                    fill="#6366f1"
                    radius={[0, 4, 4, 0]}
                    barSize={10}
                  />
                  <Bar
                    dataKey="activeWeight"
                    name="Poids Actif (%)"
                    fill="#475569"
                    radius={[0, 4, 4, 0]}
                    barSize={10}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Matrice Compacte 5 Boules x Top 6 Algorithmes */}
          <div className="xl:col-span-6 bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                Matrice de Contribution (5 Boules × Top 6 Canaux)
              </h4>
              <p className="text-[11px] text-slate-400">
                Part d’activation (%) et rang pré-tirage individuel — cliquer une ligne pour inspecter
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-[11px] border-collapse">
                <thead>
                  <tr className="border-b border-slate-800 text-slate-400">
                    <th className="py-1.5 pr-2 text-left font-semibold">Boule</th>
                    <th className="py-1.5 px-1.5 text-right font-semibold">Rang</th>
                    {synthesis.matrixAlgos.map((m) => (
                      <th
                        key={m.algo}
                        title={m.label}
                        className="py-1.5 px-1.5 text-right font-semibold max-w-[74px] truncate"
                      >
                        {m.label.split(' ')[0]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {draw.gagnants.map((num) => {
                    const attr = attributions[num];
                    if (!attr) return null;
                    const isSel = selectedNumber === num;
                    return (
                      <tr
                        key={num}
                        onClick={() => onSelectNumber(num)}
                        className={`cursor-pointer transition-colors ${
                          isSel
                            ? 'bg-indigo-600/15'
                            : 'hover:bg-slate-800/50'
                        }`}
                      >
                        <td className="py-2 pr-2 font-mono font-bold text-white tabular-nums">
                          N°{num}
                        </td>
                        <td
                          className={`py-2 px-1.5 text-right font-mono tabular-nums ${
                            (attr.preDrawRank ?? 90) <= 10
                              ? 'text-emerald-400 font-bold'
                              : (attr.preDrawRank ?? 90) <= 18
                              ? 'text-sky-400'
                              : 'text-slate-400'
                          }`}
                        >
                          #{attr.preDrawRank ?? '—'}
                        </td>
                        {synthesis.matrixAlgos.map((m) => {
                          const val = attr.microDna[m.algo] ?? 0;
                          const isDom = attr.dominantAlgo === m.algo;
                          return (
                            <td
                              key={m.algo}
                              className={`py-2 px-1.5 text-right font-mono tabular-nums ${
                                isDom
                                  ? 'text-indigo-300 font-bold'
                                  : val >= m.activeWeight
                                  ? 'text-slate-200'
                                  : 'text-slate-500'
                              }`}
                            >
                              {val.toFixed(1)}%
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

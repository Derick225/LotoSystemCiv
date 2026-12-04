import React, { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { CheckCircle2, Download, RefreshCw, Sliders } from 'lucide-react';
import type { AlgoWeights, DrawResult } from '../../../types';
import {
  computeMultiDrawRecalibratedWeights,
  computeMultiDrawWinningDnaSummaryAsync,
  type CausalDnaCategory,
  type MultiDrawDnaSummary,
} from '../../../services/prediction/dnaAuditLogService';
import { applyOptimizedWeights } from '../../../services/prediction/optimizationController';
import { useNexusStore } from '../../../store/useNexusStore';
import { audioEngine } from '../../../utils/audioEngine';
import {
  CATEGORY_META,
  exportMultiDrawRetroAuditCsv,
  exportMultiDrawRetroAuditJson,
  getAlgoFamilyShortLabel,
} from './dnaHistoryUtils';
import { useToast } from '../../ui/Toast';

interface MultiDrawDnaRetroAuditPanelProps {
  drawName: string;
  history: DrawResult[];
  activeWeights: AlgoWeights;
}

const WINDOW_OPTIONS = [10, 20, 30] as const;

export const MultiDrawDnaRetroAuditPanel: React.FC<MultiDrawDnaRetroAuditPanelProps> = ({
  drawName,
  history,
  activeWeights,
}) => {
  const { showToast } = useToast();
  const updateGlobalWeights = useNexusStore((state) => state.updateGlobalWeights);
  const refreshGenomicProfile = useNexusStore((state) => state.refreshGenomicProfile);
  const [windowSize, setWindowSize] = useState<number>(20);
  const [sortBy, setSortBy] = useState<'dominance' | 'lift' | 'activation'>('dominance');
  const [applyingCalibration, setApplyingCalibration] = useState<boolean>(false);
  const [isComputingSummary, setIsComputingSummary] = useState<boolean>(true);
  const [summary, setSummary] = useState<MultiDrawDnaSummary | null>(null);
  const [lastAppliedInfo, setLastAppliedInfo] = useState<{
    fingerprint: string;
    wasDamped: boolean;
    windowCount: number;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setIsComputingSummary(true);
    computeMultiDrawWinningDnaSummaryAsync(
      drawName,
      history,
      activeWeights,
      windowSize,
      () => cancelled
    )
      .then((res) => {
        if (!cancelled) {
          setSummary(res);
          setIsComputingSummary(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.error('[MultiDrawDnaRetroAuditPanel] Erreur calcul async:', err);
          setIsComputingSummary(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [drawName, history, activeWeights, windowSize]);

  const recalibrationPreview = useMemo(
    () => (summary ? computeMultiDrawRecalibratedWeights(summary, activeWeights) : null),
    [summary, activeWeights]
  );

  const handleApplyRetroRecalibration = async () => {
    if (!summary || !recalibrationPreview || summary.evaluatedDrawsCount < 2 || applyingCalibration) return;
    setApplyingCalibration(true);
    try {
      const optResult = await applyOptimizedWeights({
        drawName,
        weights: recalibrationPreview.recommendedWeights,
        origin: 'FORENSIC_AUTOPSY',
        useKalmanSmoothing: true,
        history,
        causalAuditTrail: [
          `Recalibration causale depuis Rétro-Audit Multi-Tirages (${summary.evaluatedDrawsCount} tirages, ${summary.totalWinningBalls} boules)`,
          `Facteur de lissage bayésien N/(N+18) = ${(recalibrationPreview.sampleConfidence * 100).toFixed(1)}% · Rang moyen pré-tirage #${summary.meanPreDrawRank.toFixed(1)}/90`,
          `Captures Top 10: ${summary.top10CaptureRatePct.toFixed(1)}% | Top 18: ${summary.top18CaptureRatePct.toFixed(1)}%`,
          recalibrationPreview.topIncreases.length > 0
            ? `Renforcements : ${recalibrationPreview.topIncreases.map((d) => `${d.label} (+${d.deltaPct.toFixed(2)}%)`).join(', ')}`
            : 'Aucun renforcement majeur requis',
        ],
        reason: `Recalibration Rétro-Audit ${summary.evaluatedDrawsCount}T (Top10 ${summary.top10CaptureRatePct.toFixed(1)}%)`,
      });

      await updateGlobalWeights(optResult.appliedWeights, drawName);
      await refreshGenomicProfile(drawName, { force: true });
      audioEngine.play('success');
      setLastAppliedInfo({
        fingerprint: optResult.fingerprint,
        wasDamped: optResult.wasDamped,
        windowCount: summary.evaluatedDrawsCount,
      });

      showToast(
        optResult.wasDamped
          ? `Poids recalibrés avec lissage Kalman et amortissement de sécurité (${optResult.fingerprint}).`
          : `Poids recalibrés pour les prochaines prédictions (${optResult.fingerprint}).`,
        optResult.wasDamped ? 'warning' : 'success'
      );
    } catch (err) {
      console.error('[MultiDrawDnaRetroAuditPanel] Erreur recalibration:', err);
      showToast('Échec de la recalibration des poids', 'error');
    } finally {
      setApplyingCalibration(false);
    }
  };

  const sortedAlgos = useMemo(() => {
    if (!summary) return [];
    const copy = [...summary.algoStats];
    copy.sort((a, b) => {
      if (sortBy === 'lift') return b.liftRatio - a.liftRatio;
      if (sortBy === 'activation')
        return b.meanWinningActivationPct - a.meanWinningActivationPct;
      return b.dominanceCount !== a.dominanceCount
        ? b.dominanceCount - a.dominanceCount
        : b.liftRatio - a.liftRatio;
    });
    return copy;
  }, [summary, sortBy]);

  const topChartAlgos = useMemo(() => {
    if (!summary) return [];
    return [...summary.algoStats]
      .sort((a, b) => b.meanWinningActivationPct - a.meanWinningActivationPct)
      .slice(0, 8)
      .map((item) => ({
        ...item,
        shortLabel:
          item.label.length > 16 ? `${item.label.slice(0, 15)}…` : item.label,
      }));
  }, [summary]);

  const categoryEntries = useMemo(() => {
    if (!summary) return [];
    const keys: CausalDnaCategory[] = [
      'RESONANT_HARMONIC',
      'GAP_RECOVERY',
      'MARKOV_TRANSITION',
      'TOPOLOGICAL_SPATIAL',
      'DIRECT_HIT',
      'NOISE_ATTRIBUTED',
    ];
    return keys
      .map((k) => ({
        key: k,
        count: summary.categoryDistribution[k] || 0,
        meta: CATEGORY_META[k],
      }))
      .filter((item) => item.count > 0);
  }, [summary]);

  if (isComputingSummary && !summary) {
    return (
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 flex items-center justify-center gap-3 text-sm text-slate-300">
        <RefreshCw size={16} className="animate-spin text-indigo-400" />
        <span>Rétro-audit causal anté-tirage sur {windowSize} tirages en cours...</span>
      </div>
    );
  }

  if (!summary || !recalibrationPreview || summary.evaluatedDrawsCount === 0) {
    return (
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-8 text-center text-sm text-slate-400">
        Historique insuffisant pour exécuter un rétro-audit causal multi-tirages (au
        moins 2 tirages requis).
      </div>
    );
  }

  const rankDelta = summary.meanPreDrawRank - summary.expectedUniformRank;
  const top10Delta = summary.top10CaptureRatePct - summary.expectedTop10RatePct;
  const top18Delta = summary.top18CaptureRatePct - summary.expectedTop18RatePct;

  return (
    <div className="space-y-5">
      {/* Barre de contrôle de la fenêtre, recalibration et exports */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h4 className="text-sm font-bold text-white">
              Rétro-Audit Causal Multi-Tirages · {drawName}
            </h4>
            <p className="text-xs text-slate-400">
              Évaluation strictement anté-tirage sur {summary.evaluatedDrawsCount} tirage
              {summary.evaluatedDrawsCount > 1 ? 's' : ''} ({summary.totalWinningBalls} boules
              gagnantes)
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center bg-slate-950 border border-slate-800 rounded-xl p-1">
              {WINDOW_OPTIONS.map((w) => (
                <button
                  key={w}
                  type="button"
                  onClick={() => setWindowSize(w)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-mono font-semibold cursor-pointer transition-colors ${
                    windowSize === w
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {w}T
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={handleApplyRetroRecalibration}
              disabled={
                applyingCalibration ||
                summary.evaluatedDrawsCount < 2 ||
                recalibrationPreview.maxProposedDeltaPct < 0.01
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-xs font-semibold text-white cursor-pointer transition-colors"
            >
              <Sliders size={13} />
              <span>
                {applyingCalibration
                  ? 'Recalibration…'
                  : 'Recalibrer depuis ce rétro-audit'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                exportMultiDrawRetroAuditCsv(summary);
                showToast('Rétro-audit exporté en CSV', 'success');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-xs font-semibold text-slate-300 cursor-pointer"
            >
              <Download size={13} />
              <span>CSV</span>
            </button>
            <button
              type="button"
              onClick={() => {
                exportMultiDrawRetroAuditJson(summary);
                showToast('Rétro-audit exporté en JSON', 'success');
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-xs font-semibold text-slate-300 cursor-pointer"
            >
              <Download size={13} />
              <span>JSON</span>
            </button>
          </div>
        </div>

        {/* Aperçu synthétique de la recalibration lissée */}
        <div className="pt-3 border-t border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-2 text-[11px] text-slate-400">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>
              Lissage bayésien{' '}
              <strong className="font-mono text-slate-200 tabular-nums">
                {(recalibrationPreview.sampleConfidence * 100).toFixed(1)}%
              </strong>{' '}
              (N={summary.evaluatedDrawsCount}, T₀=18)
            </span>
            <span>·</span>
            <span>
              Écart max{' '}
              <strong className="font-mono text-slate-200 tabular-nums">
                ±{recalibrationPreview.maxProposedDeltaPct.toFixed(2)}%
              </strong>
            </span>
            {recalibrationPreview.topIncreases.length > 0 && (
              <>
                <span>·</span>
                <span className="text-emerald-400">
                  +{recalibrationPreview.topIncreases.map((d) => `${d.label} (+${d.deltaPct.toFixed(2)}%)`).join(', ')}
                </span>
              </>
            )}
            {recalibrationPreview.topDecreases.length > 0 && (
              <>
                <span>·</span>
                <span className="text-rose-400">
                  {recalibrationPreview.topDecreases.map((d) => `${d.label} (${d.deltaPct.toFixed(2)}%)`).join(', ')}
                </span>
              </>
            )}
          </div>

          {lastAppliedInfo && (
            <div className="inline-flex items-center gap-1.5 text-emerald-400 font-medium shrink-0">
              <CheckCircle2 size={13} />
              <span className="font-mono">
                Appliqué ({lastAppliedInfo.windowCount}T · {lastAppliedInfo.fingerprint}
                {lastAppliedInfo.wasDamped ? ' · amorti' : ''})
              </span>
            </div>
          )}
        </div>
      </div>

      {/* KPI strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Rang Pré-Tirage Moyen
          </div>
          <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
            <span
              className={`text-2xl font-bold ${
                rankDelta < 0 ? 'text-emerald-400' : 'text-amber-300'
              }`}
            >
              #{summary.meanPreDrawRank.toFixed(1)}
            </span>
            <span className="text-xs text-slate-400">
              {rankDelta <= 0 ? '' : '+'}
              {rankDelta.toFixed(1)} vs 45.5
            </span>
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Capture Top 10 Pré-Tirage
          </div>
          <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
            <span
              className={`text-2xl font-bold ${
                top10Delta >= 0 ? 'text-emerald-400' : 'text-slate-200'
              }`}
            >
              {summary.top10CaptureRatePct.toFixed(1)}%
            </span>
            <span className="text-xs text-slate-400">
              {summary.top10CaptureCount} boules (réf. {summary.expectedTop10RatePct}%)
            </span>
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Capture Top 18 Pré-Tirage
          </div>
          <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
            <span
              className={`text-2xl font-bold ${
                top18Delta >= 0 ? 'text-sky-400' : 'text-slate-200'
              }`}
            >
              {summary.top18CaptureRatePct.toFixed(1)}%
            </span>
            <span className="text-xs text-slate-400">
              {summary.top18CaptureCount} boules (réf. {summary.expectedTop18RatePct}%)
            </span>
          </div>
        </div>

        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Puissance Spectrale Moy.
          </div>
          <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
            <span className="text-2xl font-bold text-purple-300">
              {summary.meanSpectralPower.toFixed(2)}
            </span>
            <span className="text-xs text-slate-400">/ 10.00</span>
          </div>
        </div>
      </div>

      {/* Répartition par catégorie causale */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs">
        <span className="font-semibold uppercase tracking-wider text-[11px] text-slate-400">
          Familles causales dominantes :
        </span>
        {categoryEntries.map((c) => {
          const share = ((c.count / Math.max(1, summary.totalWinningBalls)) * 100).toFixed(1);
          return (
            <span key={c.key} className="inline-flex items-center gap-1.5 text-slate-300">
              <span className={`font-semibold ${c.meta.accent}`}>{c.meta.shortLabel}</span>
              <span className="font-mono text-slate-400 tabular-nums">
                {c.count} ({share}%)
              </span>
            </span>
          );
        })}
      </div>

      {/* Graphiques : Évolution chronologique + Top 8 Algos */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <div className="xl:col-span-6 bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
          <div>
            <h5 className="text-xs font-bold uppercase tracking-wider text-slate-200">
              Évolution du Rang Pré-Tirage Moyen
            </h5>
            <p className="text-[11px] text-slate-400">
              Plus le rang moyen est bas (&lt; 45.5), plus les boules sortantes étaient bien classées avant le tirage
            </p>
          </div>
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={summary.timeline}
                margin={{ top: 8, right: 14, left: 0, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                <XAxis
                  dataKey="date"
                  tick={{ fill: '#94a3b8', fontSize: 10 }}
                  stroke="#334155"
                />
                <YAxis
                  domain={[1, 90]}
                  reversed
                  tick={{ fill: '#94a3b8', fontSize: 10 }}
                  stroke="#334155"
                />
                <ReferenceLine
                  y={45.5}
                  stroke="#64748b"
                  strokeDasharray="4 4"
                  label={{
                    value: 'Hasard 45.5',
                    fill: '#94a3b8',
                    fontSize: 10,
                    position: 'insideTopRight',
                  }}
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
                    name === 'Rang moyen' ? `#${value} / 90` : value,
                    name,
                  ]}
                />
                <Line
                  type="monotone"
                  dataKey="meanPreDrawRank"
                  name="Rang moyen"
                  stroke="#38bdf8"
                  strokeWidth={2}
                  dot={{ r: 3, fill: '#38bdf8' }}
                  activeDot={{ r: 5 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="xl:col-span-6 bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
          <div>
            <h5 className="text-xs font-bold uppercase tracking-wider text-slate-200">
              Top 8 Canaux · Activation Gagnants vs Poids Actif
            </h5>
            <p className="text-[11px] text-slate-400">
              Comparaison entre la pondération injectée et l’activation moyenne observée sur les sorties réelles
            </p>
          </div>
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={topChartAlgos}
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
                  dataKey="meanWinningActivationPct"
                  name="Activation Gagnants (%)"
                  fill="#818cf8"
                  radius={[0, 4, 4, 0]}
                  barSize={10}
                />
                <Bar
                  dataKey="activeWeightPct"
                  name="Poids Actif (%)"
                  fill="#475569"
                  radius={[0, 4, 4, 0]}
                  barSize={10}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Tableau comparatif complet des canaux */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h5 className="text-xs font-bold uppercase tracking-wider text-slate-200">
            Performance Empirique par Algorithme ({sortedAlgos.length} canaux actifs)
          </h5>
          <div className="flex items-center gap-1.5 text-[11px]">
            <span className="text-slate-400">Trier :</span>
            {(
              [
                { id: 'dominance', label: 'Dominances' },
                { id: 'lift', label: 'Lift' },
                { id: 'activation', label: 'Activation' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSortBy(opt.id)}
                className={`px-2 py-1 rounded-lg border cursor-pointer font-semibold ${
                  sortBy === opt.id
                    ? 'bg-indigo-600/25 border-indigo-500/50 text-indigo-200'
                    : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400 text-[11px]">
                <th className="py-2 pr-3 text-left font-semibold">Algorithme</th>
                <th className="py-2 px-2 text-left font-semibold">Famille</th>
                <th className="py-2 px-2 text-right font-semibold">Poids Actif</th>
                <th className="py-2 px-2 text-right font-semibold">Activation Moy.</th>
                <th className="py-2 px-2 text-right font-semibold">Écart Δ</th>
                <th className="py-2 px-2 text-right font-semibold">Lift</th>
                <th className="py-2 pl-2 text-right font-semibold">Dominances</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {sortedAlgos.map((row) => (
                <tr key={row.algoKey} className="hover:bg-slate-800/40">
                  <td className="py-2 pr-3 font-medium text-slate-200">{row.label}</td>
                  <td className="py-2 px-2 text-slate-400">
                    {getAlgoFamilyShortLabel(row.familyId)}
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-slate-400 tabular-nums">
                    {row.activeWeightPct.toFixed(2)}%
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-slate-100 font-semibold tabular-nums">
                    {row.meanWinningActivationPct.toFixed(2)}%
                  </td>
                  <td
                    className={`py-2 px-2 text-right font-mono tabular-nums ${
                      Math.abs(row.deltaPct) < 0.1
                        ? 'text-slate-500'
                        : row.deltaPct > 0
                        ? 'text-emerald-400'
                        : 'text-rose-400'
                    }`}
                  >
                    {row.deltaPct >= 0 ? '+' : ''}
                    {row.deltaPct.toFixed(2)}%
                  </td>
                  <td
                    className={`py-2 px-2 text-right font-mono font-semibold tabular-nums ${
                      row.liftRatio >= 1.05
                        ? 'text-emerald-400'
                        : row.liftRatio <= 0.95
                        ? 'text-amber-300'
                        : 'text-slate-300'
                    }`}
                  >
                    ×{row.liftRatio.toFixed(2)}
                  </td>
                  <td className="py-2 pl-2 text-right font-mono text-indigo-300 tabular-nums">
                    {row.dominanceCount}{' '}
                    <span className="text-slate-500">({row.dominanceSharePct.toFixed(1)}%)</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

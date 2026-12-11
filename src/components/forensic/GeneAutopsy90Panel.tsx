import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpDown,
  CheckCircle2,
  Database,
  Search,
  ShieldAlert,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import type { ForensicReport } from '../../types';
import type { GeneWinnerComparisonMetric } from '../../services/forensic/geneAttributionAnalyzer';
import {
  aggregateGeneLeaderboardFromReports,
  fetchGeneLeaderboardWithCloudFallback,
  formatGeneLabel,
  loadWalkForwardGeneSummaryForDraw,
  type GeneLeaderboardEntry,
  type GeneLeaderboardScope,
  type GeneLeaderboardSummary,
  type GeneWalkForwardEntry,
  type GeneWalkForwardSummary,
} from '../../services/forensic/geneLeaderboardService';
import { formatDateSafely } from '../../utils/dateUtils';
import { getDrawNetworkId } from '../../config/networks';

interface GeneAutopsy90PanelProps {
  drawName: string;
  report?: ForensicReport | null;
  reports?: ForensicReport[];
  compact?: boolean;
  onRunFlashAutopsy?: () => void;
}

type ViewTab = 'single_draw' | 'leaderboard';
type GeneSortField = 'rocAuc' | 'cohensD' | 'attributionScore' | 'meanWinnerRank' | 'activeWeight';

const VERDICT_DISPLAY: Record<
  GeneWinnerComparisonMetric['verdict'],
  { label: string; textClass: string }
> = {
  STRONG_SIGNAL: {
    label: 'Signal Fort',
    textClass: 'text-emerald-700 dark:text-emerald-400 font-semibold',
  },
  POSITIVE: {
    label: 'Positif',
    textClass: 'text-sky-700 dark:text-sky-400 font-medium',
  },
  NEUTRAL: {
    label: 'Neutre',
    textClass: 'text-slate-500 dark:text-slate-400',
  },
  NEGATIVE: {
    label: 'Négatif',
    textClass: 'text-rose-700 dark:text-rose-400 font-medium',
  },
};

const SOURCE_DISPLAY: Record<string, string> = {
  FROZEN_PRE_DRAW_MATRIX: 'Matrice 90×K figée pré-tirage',
  PREDICTION_BREAKDOWN: 'Breakdown enregistré',
  SERVER_RECONSTRUCTED: 'Reconstruit côté serveur',
  MISSING: 'Données absentes',
};

export const GeneAutopsy90Panel: React.FC<GeneAutopsy90PanelProps> = ({
  drawName,
  report,
  reports = [],
  compact = false,
  onRunFlashAutopsy,
}) => {
  const reportsWithGeneAutopsy = useMemo(
    () => reports.filter((r) => Boolean(r.geneAutopsy && r.geneAutopsy.genes?.length > 0)),
    [reports]
  );

  const [selectedReportId, setSelectedReportId] = useState<string>(
    () => report?.id || reportsWithGeneAutopsy[0]?.id || ''
  );

  useEffect(() => {
    if (report?.id) {
      setSelectedReportId(report.id);
    } else if (reportsWithGeneAutopsy.length > 0 && !reportsWithGeneAutopsy.some((r) => r.id === selectedReportId)) {
      setSelectedReportId(reportsWithGeneAutopsy[0].id);
    }
  }, [report?.id, reportsWithGeneAutopsy, selectedReportId]);

  const activeReport = useMemo(() => {
    if (report) return report;
    return reportsWithGeneAutopsy.find((r) => r.id === selectedReportId) || reportsWithGeneAutopsy[0] || null;
  }, [report, reportsWithGeneAutopsy, selectedReportId]);

  const [viewTab, setViewTab] = useState<ViewTab>('single_draw');
  const [leaderboardScope, setLeaderboardScope] = useState<GeneLeaderboardScope>('draw');
  const [sortField, setSortField] = useState<GeneSortField>('rocAuc');
  const [sortAsc, setSortAsc] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [leaderboard, setLeaderboard] = useState<GeneLeaderboardSummary | null>(null);
  const [walkForwardSummary, setWalkForwardSummary] = useState<GeneWalkForwardSummary | null>(null);
  const [isLoadingLeaderboard, setIsLoadingLeaderboard] = useState<boolean>(false);
  const [realtimeVersion, setRealtimeVersion] = useState<number>(0);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onAutopsyUpdated = () => setRealtimeVersion((v) => v + 1);
    window.addEventListener('FORENSIC_AUTOPSY_UPDATED', onAutopsyUpdated);
    return () => window.removeEventListener('FORENSIC_AUTOPSY_UPDATED', onAutopsyUpdated);
  }, []);

  const localLeaderboard = useMemo(
    () =>
      aggregateGeneLeaderboardFromReports(reports, {
        drawName,
        scope: leaderboardScope,
      }),
    [reports, drawName, leaderboardScope]
  );

  useEffect(() => {
    if (compact || viewTab !== 'leaderboard') return;
    let cancelled = false;
    setIsLoadingLeaderboard(true);
    Promise.all([
      fetchGeneLeaderboardWithCloudFallback(drawName, reports, leaderboardScope),
      loadWalkForwardGeneSummaryForDraw(drawName, reports, leaderboardScope),
    ])
      .then(([res, wfRes]) => {
        if (!cancelled) {
          setLeaderboard(res);
          setWalkForwardSummary(wfRes);
        }
      })
      .catch(() => {
        if (!cancelled) setLeaderboard(localLeaderboard);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingLeaderboard(false);
      });
    return () => {
      cancelled = true;
    };
  }, [compact, viewTab, drawName, reports, leaderboardScope, localLeaderboard, realtimeVersion]);

  const effectiveLeaderboard = leaderboard || localLeaderboard;
  const wfByGene = useMemo(() => {
    const map = new Map<string, GeneWalkForwardEntry>();
    if (walkForwardSummary?.entries) {
      for (const item of walkForwardSummary.entries) {
        map.set(item.geneKey, item);
      }
    }
    return map;
  }, [walkForwardSummary]);
  const networkId = getDrawNetworkId(drawName);
  const geneAutopsy = activeReport?.geneAutopsy;

  const handleSort = (field: GeneSortField) => {
    if (sortField === field) {
      setSortAsc((prev) => !prev);
    } else {
      setSortField(field);
      setSortAsc(field === 'meanWinnerRank');
    }
  };

  const sortedGenes = useMemo(() => {
    if (!geneAutopsy?.genes) return [];
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? geneAutopsy.genes.filter(
          (g) => g.key.toLowerCase().includes(q) || formatGeneLabel(g.key).toLowerCase().includes(q)
        )
      : [...geneAutopsy.genes];

    list.sort((a, b) => {
      const valA = a[sortField];
      const valB = b[sortField];
      return sortAsc ? valA - valB : valB - valA;
    });
    return list;
  }, [geneAutopsy?.genes, searchQuery, sortField, sortAsc]);

  const sortedLeaderboardEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = q
      ? effectiveLeaderboard.entries.filter(
          (e) => e.geneKey.toLowerCase().includes(q) || e.label.toLowerCase().includes(q)
        )
      : [...effectiveLeaderboard.entries];

    list.sort((a, b) => {
      const mapField = (entry: GeneLeaderboardEntry): number => {
        switch (sortField) {
          case 'rocAuc':
            return entry.meanRocAuc;
          case 'cohensD':
            return entry.meanCohensD;
          case 'attributionScore':
            return entry.meanAttributionScore;
          case 'meanWinnerRank':
            return entry.meanWinnerRank;
          case 'activeWeight':
            return entry.meanActiveWeight;
        }
      };
      const diff = mapField(a) - mapField(b);
      return sortAsc ? diff : -diff;
    });
    return list;
  }, [effectiveLeaderboard.entries, searchQuery, sortField, sortAsc]);

  const hashVerified =
    activeReport?.snapshotHashVerified ?? geneAutopsy?.snapshotHashVerified ?? null;
  const leakageFlags = activeReport?.leakageFlags ?? geneAutopsy?.leakageFlags ?? [];
  const dataSourceLabel =
    SOURCE_DISPLAY[activeReport?.geneScoresSource || geneAutopsy?.dataSource || 'MISSING'] ||
    'Source inconnue';

  if (!geneAutopsy && (!reportsWithGeneAutopsy.length || compact)) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 space-y-3">
        <div className="flex items-center justify-between gap-4">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Autopsie Génique Complète (90 Boules)
          </h3>
          {onRunFlashAutopsy && (
            <button
              type="button"
              onClick={onRunFlashAutopsy}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Lancer une autopsie
            </button>
          )}
        </div>
        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
          Aucune matrice pré-tirage 90 boules × gènes n&apos;est encore associée à ce tirage. Générez une prédiction et exécutez l&apos;autopsie après publication du résultat officiel pour comparer les 5 boules gagnantes aux 85 boules non-gagnantes.
        </p>
      </div>
    );
  }

  return (
    <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 space-y-6">
      {/* En-tête éditorial sobre et contrôles fonctionnels */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-1">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Audit Génique Intégral (5 Gagnantes vs 85 Non-Gagnantes)
          </h3>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <span>{activeReport?.drawName || drawName}</span>
            {activeReport?.date && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{formatDateSafely(activeReport.date)}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{dataSourceLabel}</span>
            {typeof activeReport?.drawResultVersion === 'number' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">Résultat v{activeReport.drawResultVersion}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {!compact && (
            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
              <button
                type="button"
                onClick={() => setViewTab('single_draw')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  viewTab === 'single_draw'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                Autopsie du tirage
              </button>
              <button
                type="button"
                onClick={() => setViewTab('leaderboard')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  viewTab === 'leaderboard'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                }`}
              >
                Classement longitudinal
              </button>
            </div>
          )}

          {!compact && viewTab === 'single_draw' && reportsWithGeneAutopsy.length > 1 && (
            <select
              aria-label="Sélectionner un rapport d'autopsie"
              value={activeReport?.id || ''}
              onChange={(e) => setSelectedReportId(e.target.value)}
              className="px-3 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-800 dark:text-slate-200 font-mono focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              {reportsWithGeneAutopsy.map((r) => (
                <option key={r.id} value={r.id}>
                  {formatDateSafely(r.date)} — AUC {((r.geneAutopsy?.ensembleRocAuc ?? 0.5) * 100).toFixed(1)}%
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* VUE 1 : AUTOPSIE DU TIRAGE (90 BOULES) */}
      {(compact || viewTab === 'single_draw') && geneAutopsy && (
        <div className="space-y-6">
          {/* Statut cryptographique et alertes éventuelles */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-3 px-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-800">
            <div className="flex items-center gap-2.5 text-xs">
              {hashVerified === true ? (
                <>
                  <ShieldCheck size={16} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                  <span className="text-slate-800 dark:text-slate-200 font-medium">
                    Empreinte SHA-256 pré-tirage vérifiée (matrice 90×{geneAutopsy.geneCount} intègre)
                  </span>
                </>
              ) : hashVerified === false ? (
                <>
                  <ShieldAlert size={16} className="text-rose-600 dark:text-rose-400 shrink-0" />
                  <span className="text-rose-700 dark:text-rose-300 font-semibold">
                    Alerte d&apos;intégrité : divergence détectée sur l&apos;empreinte pré-tirage
                  </span>
                </>
              ) : (
                <>
                  <Database size={16} className="text-amber-600 dark:text-amber-400 shrink-0" />
                  <span className="text-slate-700 dark:text-slate-300">
                    Matrice reconstituée sans empreinte scellée préalable
                  </span>
                </>
              )}
            </div>

            {leakageFlags.length > 0 && (
              <div className="text-xs font-mono text-amber-700 dark:text-amber-400">
                Drapeaux : {leakageFlags.join(' · ')}
              </div>
            )}
          </div>

          {/* 4 métriques clés alignées en grille plate */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800">
              <div className="text-xs text-slate-500 dark:text-slate-400">Couverture grille</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                {geneAutopsy.evaluatedBallsCount} / 90 boules
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
                {geneAutopsy.winnersCount} gagn. vs {geneAutopsy.nonWinnersCount} non-gagn.
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800">
              <div className="text-xs text-slate-500 dark:text-slate-400">ROC-AUC Ensemble</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                {(geneAutopsy.ensembleRocAuc * 100).toFixed(1)}%
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Discriminant vs tirage uniforme (50.0%)
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800">
              <div className="text-xs text-slate-500 dark:text-slate-400">Rang moyen des 5 gagnantes</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                {geneAutopsy.winnerMeanEnsembleRank.toFixed(1)} <span className="text-xs font-normal text-slate-500">/ 90</span>
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Attendu aléatoire : 45.5
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800">
              <div className="text-xs text-slate-500 dark:text-slate-400">Gagnantes dans le Top-18</div>
              <div className="text-xl font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                {geneAutopsy.top18EnsembleHits} / {geneAutopsy.winnersCount}
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
                {geneAutopsy.geneCount} gènes actifs audités
              </div>
            </div>
          </div>

          {/* Profil des 5 boules gagnantes réelles (même manquées par le Top-5) */}
          {geneAutopsy.winningBallsDetail && geneAutopsy.winningBallsDetail.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-4">
                <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Signature génique des 5 boules gagnantes réelles
                </h4>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Rang pré-tirage et gènes moteurs (Z-score vs 90 boules)
                </span>
              </div>

              <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 text-slate-500 dark:text-slate-400">
                      <th className="py-2.5 px-3 font-medium">Boule</th>
                      <th className="py-2.5 px-3 font-medium">Statut pré-tirage</th>
                      <th className="py-2.5 px-3 font-medium text-right">Rang / 90</th>
                      <th className="py-2.5 px-3 font-medium text-right">Score ensemble</th>
                      <th className="py-2.5 px-3 font-medium text-right">Prob. calibrée</th>
                      <th className="py-2.5 px-3 font-medium">Gènes moteurs dominants</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {geneAutopsy.winningBallsDetail.map((ball) => {
                      const statusLabel = ball.wasSuggestedTop5
                        ? 'Retenue Top-5'
                        : ball.wasCandidate
                        ? 'Candidat élargi'
                        : 'Non retenue';
                      const statusColor = ball.wasSuggestedTop5
                        ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                        : ball.wasCandidate
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-slate-500 dark:text-slate-400';

                      return (
                        <tr
                          key={ball.ball}
                          className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                        >
                          <td className="py-2.5 px-3 font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                            #{String(ball.ball).padStart(2, '0')}
                          </td>
                          <td className={`py-2.5 px-3 ${statusColor}`}>{statusLabel}</td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                            {ball.ensembleRank}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800 dark:text-slate-200">
                            {ball.ensembleScore.toFixed(3)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                            {ball.calibratedProb !== null
                              ? `${(ball.calibratedProb * 100).toFixed(2)}%`
                              : 'n/d'}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {ball.topDriverGenes
                              .slice(0, 3)
                              .map(
                                (d) =>
                                  `${formatGeneLabel(d.key)} (${d.zScore >= 0 ? '+' : ''}${d.zScore.toFixed(2)}σ)`
                              )
                              .join(' · ')}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Barre de recherche et tableau complet des gènes */}
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Contraste par gène algorithmique (5 gagnantes vs 85 non-gagnantes)
              </h4>
              <div className="relative w-full sm:w-64">
                <Search
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filtrer un gène..."
                  className="w-full pl-8 pr-3 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                />
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-3 font-medium">Gène</th>
                    <th className="py-2.5 px-3 font-medium text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('activeWeight')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                      >
                        Poids <ArrowUpDown size={11} />
                      </button>
                    </th>
                    <th className="py-2.5 px-3 font-medium text-right">Moy. Gagn. / Non-Gagn.</th>
                    <th className="py-2.5 px-3 font-medium text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('cohensD')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                      >
                        Cohen&apos;s d <ArrowUpDown size={11} />
                      </button>
                    </th>
                    <th className="py-2.5 px-3 font-medium text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('rocAuc')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                      >
                        ROC-AUC <ArrowUpDown size={11} />
                      </button>
                    </th>
                    <th className="py-2.5 px-3 font-medium text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('meanWinnerRank')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                      >
                        Rang moy. <ArrowUpDown size={11} />
                      </button>
                    </th>
                    <th className="py-2.5 px-3 font-medium text-right">Top-18</th>
                    <th className="py-2.5 px-3 font-medium text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('attributionScore')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                      >
                        Attribution <ArrowUpDown size={11} />
                      </button>
                    </th>
                    <th className="py-2.5 px-3 font-medium text-right">Verdict</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {sortedGenes.map((gene) => {
                    const verdictMeta = VERDICT_DISPLAY[gene.verdict];
                    return (
                      <tr
                        key={gene.key}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                          {formatGeneLabel(gene.key)}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {(gene.activeWeight * 100).toFixed(1)}%
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {gene.meanWinners.toFixed(3)} / {gene.meanNonWinners.toFixed(3)}
                        </td>
                        <td
                          className={`py-2 px-3 text-right font-mono tabular-nums ${
                            gene.cohensD >= 0.35
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : gene.cohensD <= -0.2
                              ? 'text-rose-700 dark:text-rose-400'
                              : 'text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {gene.cohensD >= 0 ? `+${gene.cohensD.toFixed(2)}` : gene.cohensD.toFixed(2)}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                          {(gene.rocAuc * 100).toFixed(1)}%
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {gene.meanWinnerRank.toFixed(1)}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {gene.top18WinnerHits}/{geneAutopsy.winnersCount}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {gene.attributionScore >= 0
                            ? `+${gene.attributionScore.toFixed(3)}`
                            : gene.attributionScore.toFixed(3)}
                        </td>
                        <td className={`py-2 px-3 text-right ${verdictMeta.textClass}`}>
                          {verdictMeta.label}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* VUE 2 : LEADERBOARD LONGITUDINAL MULTI-TIRAGES */}
      {!compact && viewTab === 'leaderboard' && (
        <div className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
              <span>
                {effectiveLeaderboard.auditedDrawsCount} tirage(s) audité(s)
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {effectiveLeaderboard.verifiedSnapshotsCount} empreinte(s) vérifiée(s)
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {effectiveLeaderboard.source === 'CLOUD_MERGED' ? 'Synchronisé Cloud + Local' : 'Stockage Local'}
              </span>
            </div>

            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => setLeaderboardScope('draw')}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    leaderboardScope === 'draw'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Tirage isolé ({drawName})
                </button>
                <button
                  type="button"
                  onClick={() => setLeaderboardScope('network')}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    leaderboardScope === 'network'
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Réseau {networkId === 'hebdomadaire' ? 'Hebdomadaire' : 'Quotidien'}
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Classement moyen de séparation Gagnantes vs Non-Gagnantes et évolution récente de l&apos;AUC par gène (étanchéité stricte entre les 2 réseaux).
            </p>
            <div className="relative w-full sm:w-64">
              <Search
                size={14}
                className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filtrer un gène..."
                className="w-full pl-8 pr-3 py-1.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-xs text-slate-800 dark:text-slate-200 placeholder:text-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              />
            </div>
          </div>

          {walkForwardSummary && walkForwardSummary.evaluatedDrawsCount > 0 && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 p-4 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800">
              <div>
                <p className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Walk-Forward BSS (vs 5/90)
                </p>
                <p
                  className={`mt-1 text-base font-semibold font-mono tabular-nums ${
                    walkForwardSummary.ensembleBrierSkillScore > 0
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : walkForwardSummary.ensembleBrierSkillScore < 0
                        ? 'text-rose-700 dark:text-rose-400'
                        : 'text-slate-900 dark:text-slate-100'
                  }`}
                >
                  {walkForwardSummary.ensembleBrierSkillScore >= 0 ? '+' : ''}
                  {(walkForwardSummary.ensembleBrierSkillScore * 100).toFixed(2)}%
                </p>
                <p className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  Brier {walkForwardSummary.meanEnsembleBrier.toFixed(4)} / H₀{' '}
                  {walkForwardSummary.uniformBrierBaseline.toFixed(4)}
                </p>
              </div>
              <div>
                <p className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Log-Loss Hors Échantillon
                </p>
                <p className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {walkForwardSummary.meanEnsembleLogLoss.toFixed(4)}
                </p>
                <p className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  Baseline H₀ {walkForwardSummary.uniformLogLossBaseline.toFixed(4)}
                </p>
              </div>
              <div>
                <p className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  AUC Ensemble OOS
                </p>
                <p className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {(walkForwardSummary.meanEnsembleRocAuc * 100).toFixed(1)}%
                </p>
                <p className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  Rang moy. {walkForwardSummary.meanEnsembleWinnerRank.toFixed(1)} · Top-18{' '}
                  {(walkForwardSummary.overallTop18HitRate * 100).toFixed(1)}%
                </p>
              </div>
              <div>
                <p className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Matrices 90×K Évaluées
                </p>
                <p className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {walkForwardSummary.evaluatedDrawsCount} tirage(s)
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  {walkForwardSummary.engine === 'RUST_WASM'
                    ? 'Noyau Rust/WASM actif'
                    : 'Repli TypeScript C^∞'}
                </p>
              </div>
            </div>
          )}

          {isLoadingLeaderboard && effectiveLeaderboard.entries.length === 0 ? (
            <div className="space-y-2 py-4">
              {[0, 1, 2, 3, 4].map((row) => (
                <div
                  key={row}
                  className="h-9 rounded-lg bg-slate-100 dark:bg-slate-800/70"
                />
              ))}
            </div>
          ) : sortedLeaderboardEntries.length === 0 ? (
            <div className="p-6 rounded-xl border border-slate-200 dark:border-slate-800 text-center space-y-3">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Aucune métrique génique 90 boules archivée pour ce périmètre.
              </p>
              {onRunFlashAutopsy && (
                <button
                  type="button"
                  onClick={onRunFlashAutopsy}
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium rounded-lg transition-colors cursor-pointer"
                >
                  Exécuter une autopsie sur le dernier tirage
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-3 font-medium">Rang</th>
                    <th className="py-2.5 px-3 font-medium">Gène</th>
                    <th className="py-2.5 px-3 font-medium text-right">Tirages</th>
                    <th className="py-2.5 px-3 font-medium text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('rocAuc')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                      >
                        AUC Moy. <ArrowUpDown size={11} />
                      </button>
                    </th>
                    <th className="py-2.5 px-3 font-medium text-right">Dérive AUC</th>
                    <th className="py-2.5 px-3 font-medium text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('cohensD')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                      >
                        Cohen&apos;s d <ArrowUpDown size={11} />
                      </button>
                    </th>
                    <th className="py-2.5 px-3 font-medium text-right">Rang moy. /90</th>
                    <th className="py-2.5 px-3 font-medium text-right">Taux Top-18</th>
                    <th className="py-2.5 px-3 font-medium text-right">BSS Gène</th>
                    <th className="py-2.5 px-3 font-medium text-right">
                      <button
                        type="button"
                        onClick={() => handleSort('attributionScore')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer whitespace-nowrap"
                      >
                        Attribution <ArrowUpDown size={11} />
                      </button>
                    </th>
                    <th className="py-2.5 px-3 font-medium text-right">Tendance globale</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {sortedLeaderboardEntries.map((entry, idx) => {
                    const verdictMeta = VERDICT_DISPLAY[entry.dominantVerdict];
                    const wfGene = wfByGene.get(entry.geneKey);
                    return (
                      <tr
                        key={entry.geneKey}
                        className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                      >
                        <td className="py-2 px-3 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                          {idx + 1}
                        </td>
                        <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                          {entry.label}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {entry.evaluationsCount}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                          {(entry.meanRocAuc * 100).toFixed(1)}%
                          {wfGene && (
                            <span className="ml-1 text-[10px] font-normal text-slate-400">
                              ±{(wfGene.stdRocAuc * 100).toFixed(1)}
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {entry.evaluationsCount < 2 ? (
                            <span className="text-slate-400">n/d</span>
                          ) : entry.aucTrendDelta >= 0 ? (
                            <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                              <TrendingUp size={12} />+{(entry.aucTrendDelta * 100).toFixed(1)} pts
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-rose-700 dark:text-rose-400">
                              <TrendingDown size={12} />{(entry.aucTrendDelta * 100).toFixed(1)} pts
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {entry.meanCohensD >= 0
                            ? `+${entry.meanCohensD.toFixed(2)}`
                            : entry.meanCohensD.toFixed(2)}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {entry.meanWinnerRank.toFixed(1)}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {(entry.top18HitRate * 100).toFixed(1)}%
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {wfGene ? (
                            <span
                              className={
                                wfGene.brierSkillLift > 0
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : wfGene.brierSkillLift < -0.01
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : 'text-slate-500 dark:text-slate-400'
                              }
                            >
                              {wfGene.brierSkillLift >= 0 ? '+' : ''}
                              {(wfGene.brierSkillLift * 100).toFixed(2)}%
                            </span>
                          ) : (
                            <span className="text-slate-400">n/d</span>
                          )}
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {entry.meanAttributionScore >= 0
                            ? `+${entry.meanAttributionScore.toFixed(3)}`
                            : entry.meanAttributionScore.toFixed(3)}
                        </td>
                        <td className={`py-2 px-3 text-right ${verdictMeta.textClass}`}>
                          {entry.signalCounts.strong > 0 && (
                            <CheckCircle2 size={12} className="inline mr-1 align-text-bottom" />
                          )}
                          {verdictMeta.label}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
};

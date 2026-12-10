import type { ForensicReport } from '../../types';
import {
  getDrawNetworkId,
  INTER_DRAW_NETWORKS,
  normalizeDrawName,
  type InterDrawNetworkId,
} from '../../config/networks';
import { parseDateSafely } from '../../utils/dateUtils';
import { isSupabaseConfigured, supabase } from '../supabaseClient';
import type { GeneWinnerComparisonMetric } from './geneAttributionAnalyzer';
import {
  computeGeneWalkForwardHpc,
  decodeVerdictCode,
} from '../wasm/forensicAutopsyBridge';
import {
  isSyntheticBreakdownKey,
  verifyFrozenBallGeneSnapshotHash,
  type FrozenBallGeneSnapshot,
} from '../prediction/snapshotFreezeService';
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from '../../shared/prediction.types';

export type GeneLeaderboardScope = 'draw' | 'network';

export interface GeneLeaderboardEntry {
  geneKey: string;
  label: string;
  evaluationsCount: number;
  meanRocAuc: number;
  meanCohensD: number;
  meanAttributionScore: number;
  meanWinnerRank: number;
  top18HitRate: number;
  winnerDominanceRate: number;
  meanActiveWeight: number;
  aucTrendDelta: number;
  signalCounts: {
    strong: number;
    positive: number;
    neutral: number;
    negative: number;
  };
  dominantVerdict: GeneWinnerComparisonMetric['verdict'];
}

export interface GeneLeaderboardSummary {
  drawName: string;
  networkId: InterDrawNetworkId | null;
  scope: GeneLeaderboardScope;
  auditedDrawsCount: number;
  verifiedSnapshotsCount: number;
  tamperedOrFlaggedCount: number;
  source: 'LOCAL_REPORTS' | 'CLOUD_MERGED';
  lastDrawDate: string | null;
  entries: GeneLeaderboardEntry[];
}

export interface GeneMetricObservationRow {
  drawName: string;
  drawDate: string;
  geneKey: string;
  activeWeight: number;
  rocAuc: number;
  cohensD: number;
  attributionScore: number;
  meanWinnerRank: number;
  top18WinnerHits: number;
  winnerDominanceCount: number;
  verdict: GeneWinnerComparisonMetric['verdict'];
  snapshotHashVerified?: boolean | null;
  hasLeakageFlag?: boolean;
}

const GENE_LABELS: Record<string, string> = {
  markov: 'Markov (Transitions)',
  frequency: 'Fréquence Globale',
  bayes: 'Inférence Bayésienne',
  gaps: 'Écarts & Retards',
  cooccurrence: 'Co-occurrence',
  spectral: 'Analyse Spectrale FFT',
  fractal: 'Fractale (Hurst)',
  hawkes: 'Processus Hawkes',
  machine_transfer: 'Transfert Machine',
  neighbor: 'Voisinage Circulaire',
  mirror: 'Symétrie Miroir',
  shadow: 'Ombres & Compléments',
  topological: 'Topologie & Cycles',
  fourier: 'Harmoniques Fourier',
  wavelet: 'Ondelettes Multi-Échelle',
  entropy: 'Entropie Locale',
  clustering: 'Clustering Spatial',
  neural_res: 'Réseau Résiduel',
  momentum: 'Momentum Récent',
  equilibrium: 'Équilibre Thermique',
  seasonal: 'Saisonnalité Horaire',
  interdraw: 'Résonance Inter-Tirages',
  epigenome: 'Épigénome (Codons)',
  orchestration: 'Orchestration & Motifs',
  adversarial: 'Oracle Adversarial',
};

export const formatGeneLabel = (geneKey: string): string => {
  if (GENE_LABELS[geneKey]) return GENE_LABELS[geneKey];
  return geneKey
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
};

const isDrawAllowedInScope = (
  candidateDrawName: string,
  targetDrawName: string,
  scope: GeneLeaderboardScope,
  networkId: InterDrawNetworkId | null
): boolean => {
  const normCandidate = normalizeDrawName(candidateDrawName);
  if (!normCandidate) return false;

  if (scope === 'draw') {
    return normCandidate === normalizeDrawName(targetDrawName);
  }

  // Scope 'network' : étanchéité absolue entre Réseau Hebdomadaire et Réseau Quotidien
  if (!networkId) {
    return normCandidate === normalizeDrawName(targetDrawName);
  }
  const allowedDraws = INTER_DRAW_NETWORKS[networkId].drawNames;
  return allowedDraws.some((d) => normalizeDrawName(d) === normCandidate);
};

const classifyVerdictFromMeanAuc = (
  meanRocAuc: number,
  meanCohensD: number
): GeneWinnerComparisonMetric['verdict'] => {
  if (meanRocAuc >= 0.62 && meanCohensD >= 0.35) return 'STRONG_SIGNAL';
  if (meanRocAuc >= 0.54 || meanCohensD >= 0.12) return 'POSITIVE';
  if (meanRocAuc <= 0.44 || meanCohensD <= -0.15) return 'NEGATIVE';
  return 'NEUTRAL';
};

export const aggregateGeneLeaderboardFromObservations = (
  observations: GeneMetricObservationRow[],
  options: {
    drawName: string;
    scope?: GeneLeaderboardScope;
    source?: 'LOCAL_REPORTS' | 'CLOUD_MERGED';
  }
): GeneLeaderboardSummary => {
  const scope: GeneLeaderboardScope = options.scope ?? 'draw';
  const networkId = getDrawNetworkId(options.drawName);

  const filtered = observations.filter((obs) =>
    isDrawAllowedInScope(obs.drawName, options.drawName, scope, networkId)
  );

  // Déduplication déterministe par (drawName | drawDate | geneKey)
  const dedupedMap = new Map<string, GeneMetricObservationRow>();
  for (const obs of filtered) {
    const key = `${normalizeDrawName(obs.drawName)}|${obs.drawDate}|${obs.geneKey}`;
    const prev = dedupedMap.get(key);
    if (!prev || (!prev.snapshotHashVerified && obs.snapshotHashVerified)) {
      dedupedMap.set(key, obs);
    }
  }

  const deduped = Array.from(dedupedMap.values());
  const drawAuditKeys = new Map<string, { verified: boolean | null; flagged: boolean; dateMs: number; dateStr: string }>();

  for (const obs of deduped) {
    const dKey = `${normalizeDrawName(obs.drawName)}|${obs.drawDate}`;
    const existing = drawAuditKeys.get(dKey);
    const dateMs = parseDateSafely(obs.drawDate).getTime();
    if (!existing) {
      drawAuditKeys.set(dKey, {
        verified: obs.snapshotHashVerified ?? null,
        flagged: Boolean(obs.hasLeakageFlag),
        dateMs: Number.isFinite(dateMs) ? dateMs : 0,
        dateStr: obs.drawDate,
      });
    } else {
      if (obs.snapshotHashVerified === true) existing.verified = true;
      if (obs.hasLeakageFlag) existing.flagged = true;
    }
  }

  let verifiedSnapshotsCount = 0;
  let tamperedOrFlaggedCount = 0;
  let latestMs = -Infinity;
  let lastDrawDate: string | null = null;

  for (const meta of drawAuditKeys.values()) {
    if (meta.verified === true) verifiedSnapshotsCount++;
    if (meta.verified === false || meta.flagged) tamperedOrFlaggedCount++;
    if (meta.dateMs > latestMs) {
      latestMs = meta.dateMs;
      lastDrawDate = meta.dateStr;
    }
  }

  const byGene = new Map<string, GeneMetricObservationRow[]>();
  for (const obs of deduped) {
    const arr = byGene.get(obs.geneKey) ?? [];
    arr.push(obs);
    byGene.set(obs.geneKey, arr);
  }

  const entries: GeneLeaderboardEntry[] = [];
  for (const [geneKey, list] of byGene.entries()) {
    // Tri chronologique ascendant pour calculer la dérive AUC (moitié récente vs moitié antérieure)
    const sorted = [...list].sort(
      (a, b) => parseDateSafely(a.drawDate).getTime() - parseDateSafely(b.drawDate).getTime()
    );
    const n = sorted.length;

    let sumAuc = 0;
    let sumCohen = 0;
    let sumAttr = 0;
    let sumRank = 0;
    let sumTop18Hits = 0;
    let sumDom = 0;
    let sumWeight = 0;
    const signalCounts = { strong: 0, positive: 0, neutral: 0, negative: 0 };

    for (const item of sorted) {
      sumAuc += Number.isFinite(item.rocAuc) ? item.rocAuc : 0.5;
      sumCohen += Number.isFinite(item.cohensD) ? item.cohensD : 0;
      sumAttr += Number.isFinite(item.attributionScore) ? item.attributionScore : 0;
      sumRank += Number.isFinite(item.meanWinnerRank) ? item.meanWinnerRank : 45.5;
      sumTop18Hits += Number.isFinite(item.top18WinnerHits) ? item.top18WinnerHits : 0;
      sumDom += Number.isFinite(item.winnerDominanceCount) ? item.winnerDominanceCount : 0;
      sumWeight += Number.isFinite(item.activeWeight) ? item.activeWeight : 0;

      if (item.verdict === 'STRONG_SIGNAL') signalCounts.strong++;
      else if (item.verdict === 'POSITIVE') signalCounts.positive++;
      else if (item.verdict === 'NEGATIVE') signalCounts.negative++;
      else signalCounts.neutral++;
    }

    const meanRocAuc = sumAuc / n;
    const meanCohensD = sumCohen / n;
    const meanAttributionScore = sumAttr / n;
    const meanWinnerRank = sumRank / n;
    const top18HitRate = sumTop18Hits / (n * 5);
    const winnerDominanceRate = sumDom / (n * 5);
    const meanActiveWeight = sumWeight / n;

    let aucTrendDelta = 0;
    if (n >= 2) {
      const mid = Math.floor(n / 2);
      const older = sorted.slice(0, mid);
      const newer = sorted.slice(mid);
      const oldMean = older.reduce((acc, x) => acc + x.rocAuc, 0) / older.length;
      const newMean = newer.reduce((acc, x) => acc + x.rocAuc, 0) / newer.length;
      aucTrendDelta = newMean - oldMean;
    }

    entries.push({
      geneKey,
      label: formatGeneLabel(geneKey),
      evaluationsCount: n,
      meanRocAuc: Number(meanRocAuc.toFixed(4)),
      meanCohensD: Number(meanCohensD.toFixed(4)),
      meanAttributionScore: Number(meanAttributionScore.toFixed(4)),
      meanWinnerRank: Number(meanWinnerRank.toFixed(2)),
      top18HitRate: Number(top18HitRate.toFixed(4)),
      winnerDominanceRate: Number(winnerDominanceRate.toFixed(4)),
      meanActiveWeight: Number(meanActiveWeight.toFixed(4)),
      aucTrendDelta: Number(aucTrendDelta.toFixed(4)),
      signalCounts,
      dominantVerdict: classifyVerdictFromMeanAuc(meanRocAuc, meanCohensD),
    });
  }

  entries.sort((a, b) => {
    if (Math.abs(b.meanRocAuc - a.meanRocAuc) > 1e-4) return b.meanRocAuc - a.meanRocAuc;
    if (Math.abs(b.meanAttributionScore - a.meanAttributionScore) > 1e-4) {
      return b.meanAttributionScore - a.meanAttributionScore;
    }
    return a.geneKey.localeCompare(b.geneKey);
  });

  return {
    drawName: options.drawName,
    networkId,
    scope,
    auditedDrawsCount: drawAuditKeys.size,
    verifiedSnapshotsCount,
    tamperedOrFlaggedCount,
    source: options.source ?? 'LOCAL_REPORTS',
    lastDrawDate,
    entries,
  };
};

export const extractObservationsFromReports = (
  reports: ForensicReport[]
): GeneMetricObservationRow[] => {
  const rows: GeneMetricObservationRow[] = [];
  for (const rep of reports) {
    if (!rep?.geneAutopsy || !Array.isArray(rep.geneAutopsy.genes)) continue;
    const hasLeakageFlag =
      rep.snapshotHashVerified === false ||
      (Array.isArray(rep.leakageFlags) && rep.leakageFlags.length > 0);
    for (const gene of rep.geneAutopsy.genes) {
      rows.push({
        drawName: rep.drawName,
        drawDate: rep.date,
        geneKey: gene.key,
        activeWeight: gene.activeWeight,
        rocAuc: gene.rocAuc,
        cohensD: gene.cohensD,
        attributionScore: gene.attributionScore,
        meanWinnerRank: gene.meanWinnerRank,
        top18WinnerHits: gene.top18WinnerHits,
        winnerDominanceCount: gene.winnerDominanceCount,
        verdict: gene.verdict,
        snapshotHashVerified: rep.snapshotHashVerified ?? rep.geneAutopsy.snapshotHashVerified,
        hasLeakageFlag,
      });
    }
  }
  return rows;
};

export const aggregateGeneLeaderboardFromReports = (
  reports: ForensicReport[],
  options: { drawName: string; scope?: GeneLeaderboardScope }
): GeneLeaderboardSummary => {
  return aggregateGeneLeaderboardFromObservations(
    extractObservationsFromReports(reports),
    {
      ...options,
      source: 'LOCAL_REPORTS',
    }
  );
};

export const fetchGeneLeaderboardWithCloudFallback = async (
  drawName: string,
  localReports: ForensicReport[],
  scope: GeneLeaderboardScope = 'draw'
): Promise<GeneLeaderboardSummary> => {
  const localObs = extractObservationsFromReports(localReports);
  const networkId = getDrawNetworkId(drawName);

  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
  if (!isSupabaseConfigured() || !isOnline) {
    return aggregateGeneLeaderboardFromObservations(localObs, {
      drawName,
      scope,
      source: 'LOCAL_REPORTS',
    });
  }

  try {
    let query = supabase
      .from('gene_autopsy_metrics')
      .select(
        'draw_name, draw_date, gene_key, active_weight, roc_auc, cohens_d, attribution_score, mean_winner_rank, top18_winner_hits, winner_dominance_count, verdict'
      )
      .order('draw_date', { ascending: false })
      .limit(1200);

    if (scope === 'draw') {
      query = query.ilike('draw_name', drawName.trim());
    } else if (networkId) {
      query = query.in('draw_name', INTER_DRAW_NETWORKS[networkId].drawNames);
    }

    const { data, error } = await query;
    if (error || !Array.isArray(data) || data.length === 0) {
      return aggregateGeneLeaderboardFromObservations(localObs, {
        drawName,
        scope,
        source: 'LOCAL_REPORTS',
      });
    }

    const cloudObs: GeneMetricObservationRow[] = data.map((row: any) => ({
      drawName: String(row.draw_name || drawName),
      drawDate: String(row.draw_date || ''),
      geneKey: String(row.gene_key || ''),
      activeWeight: Number(row.active_weight ?? 0),
      rocAuc: Number(row.roc_auc ?? 0.5),
      cohensD: Number(row.cohens_d ?? 0),
      attributionScore: Number(row.attribution_score ?? 0),
      meanWinnerRank: Number(row.mean_winner_rank ?? 45.5),
      top18WinnerHits: Number(row.top18_winner_hits ?? 0),
      winnerDominanceCount: Number(row.winner_dominance_count ?? 0),
      verdict:
        row.verdict === 'STRONG_SIGNAL' ||
        row.verdict === 'POSITIVE' ||
        row.verdict === 'NEGATIVE'
          ? row.verdict
          : 'NEUTRAL',
      snapshotHashVerified: true,
      hasLeakageFlag: false,
    }));

    return aggregateGeneLeaderboardFromObservations([...cloudObs, ...localObs], {
      drawName,
      scope,
      source: 'CLOUD_MERGED',
    });
  } catch {
    return aggregateGeneLeaderboardFromObservations(localObs, {
      drawName,
      scope,
      source: 'LOCAL_REPORTS',
    });
  }
};

export interface GeneWalkForwardInputRecord {
  drawName: string;
  drawDate: string;
  actualWinners: number[];
  frozenMatrix: number[][];
  geneKeys: string[];
  decisionDna?: Record<string, number> | null;
  snapshotHashVerified?: boolean | null;
}

export interface GeneWalkForwardEntry {
  geneKey: string;
  label: string;
  evaluationsCount: number;
  meanRocAuc: number;
  stdRocAuc: number;
  meanCohensD: number;
  meanAttributionScore: number;
  meanWinnerRank: number;
  top18HitRate: number;
  winnerDominanceRate: number;
  meanActiveWeight: number;
  aucTrendDelta: number;
  brierSkillLift: number;
  signalCounts: {
    strong: number;
    positive: number;
    neutral: number;
    negative: number;
  };
  dominantVerdict: GeneWinnerComparisonMetric['verdict'];
}

export interface GeneWalkForwardSummary {
  drawName: string;
  networkId: InterDrawNetworkId | null;
  scope: GeneLeaderboardScope;
  engine: 'RUST_WASM' | 'TS_FALLBACK';
  evaluatedDrawsCount: number;
  verifiedDrawsCount: number;
  meanEnsembleRocAuc: number;
  meanEnsembleBrier: number;
  uniformBrierBaseline: number;
  ensembleBrierSkillScore: number;
  meanEnsembleLogLoss: number;
  uniformLogLossBaseline: number;
  meanEnsembleWinnerRank: number;
  overallTop18HitRate: number;
  entries: GeneWalkForwardEntry[];
}

/**
 * Exécute l'évaluation Walk-Forward hors échantillon sur N matrices 90×K pré-tirage figées
 * via le noyau Rust/WASM (`computeGeneWalkForwardHpc`) avec étanchéité stricte par tirage / réseau.
 */
export const evaluateGeneWalkForwardHpcFromSnapshots = (
  records: GeneWalkForwardInputRecord[],
  options: { drawName: string; scope?: GeneLeaderboardScope }
): GeneWalkForwardSummary => {
  const scope: GeneLeaderboardScope = options.scope ?? 'draw';
  const networkId = getDrawNetworkId(options.drawName);

  const scoped = records.filter(
    (rec) =>
      isDrawAllowedInScope(rec.drawName, options.drawName, scope, networkId) &&
      Array.isArray(rec.frozenMatrix) &&
      rec.frozenMatrix.length === 90 &&
      Array.isArray(rec.geneKeys) &&
      rec.geneKeys.length > 0 &&
      Array.isArray(rec.actualWinners) &&
      rec.actualWinners.length > 0
  );

  // Déduplication déterministe par (drawName | drawDate) en priorisant les instantanés vérifiés
  const dedupedMap = new Map<string, GeneWalkForwardInputRecord>();
  for (const rec of scoped) {
    const key = `${normalizeDrawName(rec.drawName)}|${rec.drawDate}`;
    const prev = dedupedMap.get(key);
    if (!prev || (!prev.snapshotHashVerified && rec.snapshotHashVerified)) {
      dedupedMap.set(key, rec);
    }
  }

  const orderedRecords = Array.from(dedupedMap.values()).sort((a, b) => {
    const tA = parseDateSafely(a.drawDate).getTime();
    const tB = parseDateSafely(b.drawDate).getTime();
    if (Number.isFinite(tA) && Number.isFinite(tB) && tA !== tB) return tA - tB;
    return `${a.drawName}|${a.drawDate}`.localeCompare(`${b.drawName}|${b.drawDate}`);
  });

  // Union canonique ordonnée des gènes actifs (exclusion des clés synthétiques et retirées)
  const keySet = new Set<string>();
  for (const rec of orderedRecords) {
    for (const k of rec.geneKeys) {
      if (!isSyntheticBreakdownKey(k) && !RETIRED_ALGO_WEIGHT_KEYS.has(k as AlgoKey)) {
        keySet.add(k);
      }
    }
  }

  const canonicalGeneKeys: string[] = [];
  const seenKeys = new Set<string>();
  for (const ak of Object.values(AlgoKey)) {
    if (keySet.has(ak)) {
      canonicalGeneKeys.push(ak);
      seenKeys.add(ak);
    }
  }
  for (const k of Array.from(keySet).sort()) {
    if (!seenKeys.has(k)) canonicalGeneKeys.push(k);
  }

  const N = orderedRecords.length;
  const K = canonicalGeneKeys.length;
  const uniformP = 5.0 / 90.0;
  const uniformBrier = uniformP * (1.0 - uniformP);
  const uniformLogLoss =
    -(uniformP * Math.log(uniformP) + (1.0 - uniformP) * Math.log(1.0 - uniformP));

  if (N === 0 || K === 0) {
    return {
      drawName: options.drawName,
      networkId,
      scope,
      engine: 'TS_FALLBACK',
      evaluatedDrawsCount: 0,
      verifiedDrawsCount: 0,
      meanEnsembleRocAuc: 0.5,
      meanEnsembleBrier: Number(uniformBrier.toFixed(6)),
      uniformBrierBaseline: Number(uniformBrier.toFixed(6)),
      ensembleBrierSkillScore: 0,
      meanEnsembleLogLoss: Number(uniformLogLoss.toFixed(6)),
      uniformLogLossBaseline: Number(uniformLogLoss.toFixed(6)),
      meanEnsembleWinnerRank: 45.5,
      overallTop18HitRate: 0,
      entries: [],
    };
  }

  const matricesFlat = new Float64Array(N * 90 * K);
  const winnersFlat = new Uint8Array(N * 5);
  const weightsFlat = new Float64Array(N * K);
  const verifiedFlags = new Uint8Array(N);

  for (let t = 0; t < N; t++) {
    const rec = orderedRecords[t];
    verifiedFlags[t] = rec.snapshotHashVerified === true ? 1 : 0;

    const cleanWinners = Array.from(
      new Set(rec.actualWinners.filter((b) => Number.isInteger(b) && b >= 1 && b <= 90))
    ).slice(0, 5);
    for (let wi = 0; wi < cleanWinners.length; wi++) {
      winnersFlat[t * 5 + wi] = cleanWinners[wi];
    }

    const geneIndexMap = new Map<string, number>();
    rec.geneKeys.forEach((k, idx) => geneIndexMap.set(k, idx));

    for (let g = 0; g < K; g++) {
      const gKey = canonicalGeneKeys[g];
      const wVal = Number(rec.decisionDna?.[gKey] ?? 0);
      weightsFlat[t * K + g] = Number.isFinite(wVal) && wVal > 0 ? wVal : 0;
    }

    const baseOffset = t * 90 * K;
    for (let b = 0; b < 90; b++) {
      const row = rec.frozenMatrix[b] || [];
      for (let g = 0; g < K; g++) {
        const srcCol = geneIndexMap.get(canonicalGeneKeys[g]);
        const val = srcCol !== undefined ? Number(row[srcCol] ?? 0) : 0;
        matricesFlat[baseOffset + b * K + g] = Number.isFinite(val)
          ? Math.max(0, Math.min(1, val))
          : 0;
      }
    }
  }

  const wf = computeGeneWalkForwardHpc({
    matricesFlat,
    winnersFlat,
    weightsFlat,
    verifiedFlags,
    numDraws: N,
    numGenes: K,
  });

  const entries: GeneWalkForwardEntry[] = canonicalGeneKeys.map((geneKey, g) => ({
    geneKey,
    label: formatGeneLabel(geneKey),
    evaluationsCount: wf.numDraws,
    meanRocAuc: Number((wf.meanRocAuc[g] ?? 0.5).toFixed(4)),
    stdRocAuc: Number((wf.stdRocAuc[g] ?? 0).toFixed(4)),
    meanCohensD: Number((wf.meanCohensD[g] ?? 0).toFixed(4)),
    meanAttributionScore: Number((wf.meanAttributionScore[g] ?? 0).toFixed(4)),
    meanWinnerRank: Number((wf.meanWinnerRank[g] ?? 45.5).toFixed(2)),
    top18HitRate: Number((wf.top18HitRate[g] ?? 0).toFixed(4)),
    winnerDominanceRate: Number((wf.winnerDominanceRate[g] ?? 0).toFixed(4)),
    meanActiveWeight: Number((wf.meanActiveWeight[g] ?? 0).toFixed(4)),
    aucTrendDelta: Number((wf.aucTrendDelta[g] ?? 0).toFixed(4)),
    brierSkillLift: Number((wf.brierSkillLift[g] ?? 0).toFixed(4)),
    signalCounts: {
      strong: Number(wf.signalCountsFlat[g * 4] ?? 0),
      positive: Number(wf.signalCountsFlat[g * 4 + 1] ?? 0),
      neutral: Number(wf.signalCountsFlat[g * 4 + 2] ?? 0),
      negative: Number(wf.signalCountsFlat[g * 4 + 3] ?? 0),
    },
    dominantVerdict: decodeVerdictCode(wf.verdictCodes[g] ?? 0),
  }));

  entries.sort((a, b) => {
    if (Math.abs(b.meanRocAuc - a.meanRocAuc) > 1e-4) return b.meanRocAuc - a.meanRocAuc;
    if (Math.abs(b.brierSkillLift - a.brierSkillLift) > 1e-4) {
      return b.brierSkillLift - a.brierSkillLift;
    }
    return a.geneKey.localeCompare(b.geneKey);
  });

  return {
    drawName: options.drawName,
    networkId,
    scope,
    engine: wf.engine,
    evaluatedDrawsCount: wf.numDraws,
    verifiedDrawsCount: wf.verifiedDrawsCount,
    meanEnsembleRocAuc: Number(wf.meanEnsembleRocAuc.toFixed(4)),
    meanEnsembleBrier: Number(wf.meanEnsembleBrier.toFixed(6)),
    uniformBrierBaseline: Number(wf.uniformBrierBaseline.toFixed(6)),
    ensembleBrierSkillScore: Number(wf.ensembleBrierSkillScore.toFixed(4)),
    meanEnsembleLogLoss: Number(wf.meanEnsembleLogLoss.toFixed(6)),
    uniformLogLossBaseline: Number(wf.uniformLogLossBaseline.toFixed(6)),
    meanEnsembleWinnerRank: Number(wf.meanEnsembleWinnerRank.toFixed(2)),
    overallTop18HitRate: Number(wf.overallTop18HitRate.toFixed(4)),
    entries,
  };
};

/**
 * Charge les instantanés pré-tirage 90×K locaux associés aux rapports audités et exécute
 * le Walk-Forward génique HPC (avec isolation stricte tirage / réseau).
 */
export const loadWalkForwardGeneSummaryForDraw = async (
  drawName: string,
  reports: ForensicReport[],
  scope: GeneLeaderboardScope = 'draw'
): Promise<GeneWalkForwardSummary> => {
  const networkId = getDrawNetworkId(drawName);
  const candidateReports = reports.filter(
    (r) =>
      r.predictionId &&
      r.geneAutopsy &&
      r.geneAutopsy.winningBallsDetail?.length > 0 &&
      isDrawAllowedInScope(r.drawName, drawName, scope, networkId)
  );

  if (candidateReports.length === 0 || typeof indexedDB === 'undefined') {
    return evaluateGeneWalkForwardHpcFromSnapshots([], { drawName, scope });
  }

  try {
    const { getMany } = await import('idb-keyval');
    const keys = candidateReports.map((r) => `prediction_snapshot_${r.predictionId}`);
    const values = await getMany(keys);
    const records: GeneWalkForwardInputRecord[] = [];

    for (let i = 0; i < candidateReports.length; i++) {
      const raw = values[i];
      if (!raw) continue;
      const snap = (typeof raw === 'string' ? JSON.parse(raw) : raw) as FrozenBallGeneSnapshot;
      if (
        !snap ||
        !Array.isArray(snap.ball_gene_matrix) ||
        snap.ball_gene_matrix.length !== 90 ||
        !Array.isArray(snap.gene_keys) ||
        snap.gene_keys.length === 0
      ) {
        continue;
      }

      const rep = candidateReports[i];
      const hashCheck = snap.pre_draw_hash
        ? await verifyFrozenBallGeneSnapshotHash(snap)
        : { verified: false };

      records.push({
        drawName: rep.drawName,
        drawDate: rep.date,
        actualWinners: rep.geneAutopsy!.winningBallsDetail.map((w) => w.ball),
        frozenMatrix: snap.ball_gene_matrix,
        geneKeys: snap.gene_keys,
        decisionDna: snap.decision_dna,
        snapshotHashVerified: hashCheck.verified,
      });
    }

    return evaluateGeneWalkForwardHpcFromSnapshots(records, { drawName, scope });
  } catch {
    return evaluateGeneWalkForwardHpcFromSnapshots([], { drawName, scope });
  }
};

import type { ScoreBreakdown } from '../../types';
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from '../../shared/prediction.types';
import { DOMAIN_SIZE } from '../../../supabase/functions/_shared/forensic-learning-engine.ts';
import { isSyntheticBreakdownKey } from '../prediction/snapshotFreezeService';
import {
  computeGeneAutopsy90Hpc,
  decodeVerdictCode,
} from '../wasm/forensicAutopsyBridge';

export interface GeneWinnerComparisonMetric {
  key: string;
  activeWeight: number;
  meanWinners: number;
  meanNonWinners: number;
  stdWinners: number;
  stdNonWinners: number;
  meanAll90: number;
  stdAll90: number;
  cohensD: number;
  rocAuc: number;
  meanWinnerRank: number;
  top18WinnerHits: number;
  winnerDominanceCount: number;
  attributionScore: number;
  verdict: 'STRONG_SIGNAL' | 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE';
}

export interface WinningBallGeneDetail {
  ball: number;
  ensembleScore: number;
  ensembleRank: number;
  calibratedProb: number | null;
  wasSuggestedTop5: boolean;
  wasCandidate: boolean;
  topDriverGenes: Array<{
    key: string;
    zScore: number;
    activation: number;
    activeWeight: number;
  }>;
}

export interface Full90BallGeneAutopsy {
  evaluatedBallsCount: number;
  winnersCount: number;
  nonWinnersCount: number;
  geneCount: number;
  dataSource: 'FROZEN_PRE_DRAW_MATRIX' | 'PREDICTION_BREAKDOWN' | 'MISSING';
  snapshotHashVerified: boolean | null;
  winnerMeanEnsembleRank: number;
  ensembleRocAuc: number;
  top18EnsembleHits: number;
  genes: GeneWinnerComparisonMetric[];
  topWinningGenes: string[];
  underperformingGenes: string[];
  winningBallsDetail: WinningBallGeneDetail[];
  leakageFlags: string[];
}

export interface Analyze90BallsInput {
  actualWinners: number[];
  predictedNumbers?: number[];
  candidateNumbers?: number[];
  frozenMatrix?: number[][] | null;
  frozenGeneKeys?: string[] | null;
  frozenEnsembleScores?: number[] | null;
  frozenCalibratedProbs?: number[] | null;
  breakdown?: Record<number, ScoreBreakdown> | null;
  decisionDna?: Record<string, number> | null;
  hasMachineHistory?: boolean;
  snapshotHashVerified?: boolean | null;
  leakageFlags?: string[];
}

const EPS = 1e-12;

/**
 * ROC-AUC exact (statistique U de Mann-Whitney avec gestion exacte des ex aequo : 0.5).
 */
export const computeExactMannWhitneyRocAuc = (
  winnerVals: number[],
  nonWinnerVals: number[]
): number => {
  if (winnerVals.length === 0 || nonWinnerVals.length === 0) return 0.5;
  let wins = 0;
  for (let i = 0; i < winnerVals.length; i++) {
    const w = winnerVals[i];
    for (let j = 0; j < nonWinnerVals.length; j++) {
      const nw = nonWinnerVals[j];
      if (w > nw + EPS) wins += 1;
      else if (Math.abs(w - nw) <= EPS) wins += 0.5;
    }
  }
  return wins / (winnerVals.length * nonWinnerVals.length);
};

/**
 * Audite de façon déterministe et sans fuite temporelle l'ensemble des 90 boules (1..90)
 * en comparant les 5 boules gagnantes aux 85 boules non-gagnantes pour chaque gène algorithmique.
 */
export const analyzeAll90BallsGeneAttribution = (
  input: Analyze90BallsInput
): Full90BallGeneAutopsy => {
  const leakageFlags = new Set<string>(input.leakageFlags || []);
  const winnerSet = new Set(
    (input.actualWinners || []).filter((n) => Number.isInteger(n) && n >= 1 && n <= DOMAIN_SIZE)
  );
  const suggestedSet = new Set(input.predictedNumbers || []);
  const candidateSet = new Set(input.candidateNumbers || []);
  const hasMachine = input.hasMachineHistory ?? true;
  const weights = input.decisionDna || {};

  // 1. Résolution de la source 90×K (priorité absolue à la matrice pré-tirage figée)
  let dataSource: Full90BallGeneAutopsy['dataSource'] = 'MISSING';
  let geneKeys: string[] = [];
  let matrix90: number[][] | null = null;
  let evaluatedBallsCount = 0;

  if (
    Array.isArray(input.frozenMatrix) &&
    input.frozenMatrix.length === DOMAIN_SIZE &&
    Array.isArray(input.frozenGeneKeys) &&
    input.frozenGeneKeys.length > 0
  ) {
    dataSource = 'FROZEN_PRE_DRAW_MATRIX';
    geneKeys = input.frozenGeneKeys.filter(
      (k) =>
        !isSyntheticBreakdownKey(k) &&
        !RETIRED_ALGO_WEIGHT_KEYS.has(k as AlgoKey) &&
        (hasMachine || !k.toLowerCase().includes('machine'))
    );
    const colIndices = geneKeys.map((k) => input.frozenGeneKeys!.indexOf(k));
    matrix90 = input.frozenMatrix.map((row) =>
      colIndices.map((colIdx) => {
        const val = Number(row?.[colIdx] ?? 0);
        return Number.isFinite(val) ? Math.max(0, Math.min(1, val)) : 0;
      })
    );
    evaluatedBallsCount = DOMAIN_SIZE;
  } else if (input.breakdown && Object.keys(input.breakdown).length > 0) {
    dataSource = 'PREDICTION_BREAKDOWN';
    if (input.snapshotHashVerified === null || input.snapshotHashVerified === undefined) {
      leakageFlags.add('NO_FROZEN_SNAPSHOT_USING_BREAKDOWN');
    }

    const keySet = new Set<string>();
    let detectedSynthetic = false;
    let detectedSilencedMachine = false;

    for (let ball = 1; ball <= DOMAIN_SIZE; ball++) {
      const row = input.breakdown[ball] as Record<string, unknown> | undefined;
      if (!row || typeof row !== 'object') continue;
      evaluatedBallsCount++;
      for (const [k, raw] of Object.entries(row)) {
        if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
        if (isSyntheticBreakdownKey(k)) {
          detectedSynthetic = true;
          continue;
        }
        if (RETIRED_ALGO_WEIGHT_KEYS.has(k as AlgoKey)) continue;
        if (!hasMachine && k.toLowerCase().includes('machine')) {
          if (raw > 0) detectedSilencedMachine = true;
          continue;
        }
        keySet.add(k);
      }
    }

    if (detectedSynthetic) leakageFlags.add('SYNTHETIC_KEYS_EXCLUDED');
    if (detectedSilencedMachine) leakageFlags.add('SILENCED_MACHINE_CHANNEL_NONZERO');
    if (evaluatedBallsCount < DOMAIN_SIZE) leakageFlags.add('MISSING_BALL_COVERAGE');

    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const ak of Object.values(AlgoKey)) {
      if (keySet.has(ak)) {
        ordered.push(ak);
        seen.add(ak);
      }
    }
    const extras = Array.from(keySet)
      .filter((k) => !seen.has(k))
      .sort();
    geneKeys = [...ordered, ...extras];

    // Normalisation d'échelle 0..1 par gène sur les 90 boules
    const geneMax = new Float64Array(geneKeys.length);
    for (let ball = 1; ball <= DOMAIN_SIZE; ball++) {
      const row = input.breakdown[ball] as Record<string, number> | undefined;
      if (!row) continue;
      for (let g = 0; g < geneKeys.length; g++) {
        const val = Number(row[geneKeys[g]]);
        if (Number.isFinite(val) && val > geneMax[g]) geneMax[g] = val;
      }
    }

    matrix90 = Array.from({ length: DOMAIN_SIZE }, (_, idx) => {
      const ball = idx + 1;
      const row = input.breakdown![ball] as Record<string, number> | undefined;
      return geneKeys.map((k, g) => {
        const raw = row ? Number(row[k]) : 0;
        const scale = geneMax[g] > 1.0001 ? 100.0 : 1.0;
        return Number.isFinite(raw) ? Math.max(0, Math.min(1, raw / scale)) : 0;
      });
    });
  } else {
    leakageFlags.add('MISSING_PRE_DRAW_MATRIX_AND_BREAKDOWN');
  }

  if (input.snapshotHashVerified === false) {
    leakageFlags.add('PRE_DRAW_HASH_MISMATCH');
  }

  if (!matrix90 || geneKeys.length === 0 || winnerSet.size === 0) {
    return {
      evaluatedBallsCount,
      winnersCount: winnerSet.size,
      nonWinnersCount: Math.max(0, DOMAIN_SIZE - winnerSet.size),
      geneCount: geneKeys.length,
      dataSource,
      snapshotHashVerified: input.snapshotHashVerified ?? null,
      winnerMeanEnsembleRank: 45.5,
      ensembleRocAuc: 0.5,
      top18EnsembleHits: 0,
      genes: [],
      topWinningGenes: [],
      underperformingGenes: [],
      winningBallsDetail: [],
      leakageFlags: Array.from(leakageFlags),
    };
  }

  // 2. Exécution vectorisée 90×K via noyau Rust/WASM (ou fallback TS de parité exacte)
  const K = geneKeys.length;
  const matrixFlat = new Float64Array(DOMAIN_SIZE * K);
  for (let b = 0; b < DOMAIN_SIZE; b++) {
    const row = matrix90[b];
    for (let g = 0; g < K; g++) {
      matrixFlat[b * K + g] = row[g];
    }
  }

  const weightVec = new Float64Array(K);
  for (let g = 0; g < K; g++) {
    const w = Number(weights[geneKeys[g]] ?? 0);
    weightVec[g] = Number.isFinite(w) && w > 0 ? w : 0;
  }

  const frozenEnsembleVec =
    Array.isArray(input.frozenEnsembleScores) && input.frozenEnsembleScores.length === DOMAIN_SIZE
      ? Float64Array.from(input.frozenEnsembleScores.map((v) => (Number.isFinite(v) ? v : 0)))
      : undefined;

  const winnersSorted = Array.from(winnerSet).sort((a, b) => a - b);
  const hpc = computeGeneAutopsy90Hpc({
    matrixFlat,
    ensembleScores: frozenEnsembleVec,
    weights: weightVec,
    actualWinners: Uint8Array.from(winnersSorted),
    numGenes: K,
  });

  if (hpc.zeroVarianceGeneCount > 0) {
    leakageFlags.add(`ZERO_VARIANCE_GENES:${hpc.zeroVarianceGeneCount}`);
  }

  const winningBallsDetail: WinningBallGeneDetail[] = [];
  for (let wPos = 0; wPos < hpc.sortedWinners.length; wPos++) {
    const ball = hpc.sortedWinners[wPos];
    const idx = ball - 1;
    const driverGenes: WinningBallGeneDetail['topDriverGenes'] = [];

    for (let g = 0; g < K; g++) {
      const z = hpc.winnerZScoresFlat[wPos * K + g] ?? 0;
      const val = matrixFlat[idx * K + g] ?? 0;
      driverGenes.push({
        key: geneKeys[g],
        zScore: Number(z.toFixed(4)),
        activation: Number(val.toFixed(6)),
        activeWeight: Number((weights[geneKeys[g]] ?? 0).toFixed(6)),
      });
    }
    driverGenes.sort((a, b) => b.zScore - a.zScore || a.key.localeCompare(b.key));

    const calProb =
      Array.isArray(input.frozenCalibratedProbs) && input.frozenCalibratedProbs.length === DOMAIN_SIZE
        ? input.frozenCalibratedProbs[idx]
        : null;

    winningBallsDetail.push({
      ball,
      ensembleScore: Number((hpc.ensemble90[idx] ?? 0).toFixed(6)),
      ensembleRank: Number((hpc.ensembleRanks90[idx] ?? 45.5).toFixed(2)),
      calibratedProb: calProb !== null && Number.isFinite(calProb) ? Number(calProb.toFixed(6)) : null,
      wasSuggestedTop5: suggestedSet.has(ball),
      wasCandidate: candidateSet.has(ball),
      topDriverGenes: driverGenes.slice(0, 5),
    });
  }

  const genes: GeneWinnerComparisonMetric[] = geneKeys.map((key, g) => ({
    key,
    activeWeight: Number((Number(weights[key] ?? 0)).toFixed(6)),
    meanWinners: Number((hpc.meanWinners[g] ?? 0).toFixed(6)),
    meanNonWinners: Number((hpc.meanNonWinners[g] ?? 0).toFixed(6)),
    stdWinners: Number((hpc.stdWinners[g] ?? 0).toFixed(6)),
    stdNonWinners: Number((hpc.stdNonWinners[g] ?? 0).toFixed(6)),
    meanAll90: Number((hpc.geneMeans90[g] ?? 0).toFixed(6)),
    stdAll90: Number((hpc.geneStds90[g] ?? 0).toFixed(6)),
    cohensD: Number((hpc.cohensD[g] ?? 0).toFixed(4)),
    rocAuc: Number((hpc.rocAuc[g] ?? 0.5).toFixed(4)),
    meanWinnerRank: Number((hpc.meanWinnerRank[g] ?? 45.5).toFixed(2)),
    top18WinnerHits: Number(hpc.top18WinnerHits[g] ?? 0),
    winnerDominanceCount: Number(hpc.winnerDominanceCount[g] ?? 0),
    attributionScore: Number((hpc.attributionScore[g] ?? 0).toFixed(4)),
    verdict: decodeVerdictCode(hpc.verdictCodes[g] ?? 0),
  }));

  genes.sort((a, b) => b.attributionScore - a.attributionScore || b.rocAuc - a.rocAuc || a.key.localeCompare(b.key));

  const topWinningGenes = genes
    .filter((g) => g.attributionScore > 0.05)
    .slice(0, 5)
    .map((g) => g.key);

  const underperformingGenes = genes
    .filter((g) => g.attributionScore < -0.05)
    .slice(-5)
    .reverse()
    .map((g) => g.key);

  return {
    evaluatedBallsCount,
    winnersCount: hpc.winnersCount,
    nonWinnersCount: hpc.nonWinnersCount,
    geneCount: genes.length,
    dataSource,
    snapshotHashVerified: input.snapshotHashVerified ?? null,
    winnerMeanEnsembleRank: Number(hpc.winnerMeanEnsembleRank.toFixed(2)),
    ensembleRocAuc: Number(hpc.ensembleRocAuc.toFixed(4)),
    top18EnsembleHits: hpc.top18EnsembleHits,
    genes,
    topWinningGenes,
    underperformingGenes,
    winningBallsDetail,
    leakageFlags: Array.from(leakageFlags),
  };
};

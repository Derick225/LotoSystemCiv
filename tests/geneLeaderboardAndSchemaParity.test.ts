import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  aggregateGeneLeaderboardFromObservations,
  aggregateGeneLeaderboardFromReports,
  type GeneMetricObservationRow,
} from '../src/services/forensic/geneLeaderboardService';
import { CloudPredictionSnapshotSchema } from '../src/services/schemas/syncSchemas';
import { AlgoKey } from '../src/shared/prediction.types';
import type { ForensicReport } from '../src/types';

function makeGeneReport(params: {
  id: string;
  drawName: string;
  date: string;
  markovAuc: number;
  markovCohen: number;
  freqAuc: number;
  hashVerified?: boolean | null;
}): ForensicReport {
  return {
    id: params.id,
    drawName: params.drawName,
    date: params.date,
    matches: [],
    missedOpportunities: [],
    scoreDivergence: [],
    snapshotHashVerified: params.hashVerified ?? true,
    geneAutopsy: {
      evaluatedBallsCount: 90,
      winnersCount: 5,
      nonWinnersCount: 85,
      geneCount: 2,
      dataSource: 'FROZEN_PRE_DRAW_MATRIX',
      snapshotHashVerified: params.hashVerified ?? true,
      winnerMeanEnsembleRank: 18,
      ensembleRocAuc: params.markovAuc,
      top18EnsembleHits: 3,
      topWinningGenes: [AlgoKey.MARKOV],
      underperformingGenes: [AlgoKey.FREQUENCY],
      winningBallsDetail: [],
      leakageFlags: [],
      genes: [
        {
          key: AlgoKey.MARKOV,
          activeWeight: 0.6,
          meanWinners: 0.8,
          meanNonWinners: 0.3,
          stdWinners: 0.1,
          stdNonWinners: 0.15,
          meanAll90: 0.33,
          stdAll90: 0.18,
          cohensD: params.markovCohen,
          rocAuc: params.markovAuc,
          meanWinnerRank: 10,
          top18WinnerHits: 4,
          winnerDominanceCount: 4,
          attributionScore: 0.45,
          verdict: params.markovAuc >= 0.62 ? 'STRONG_SIGNAL' : 'POSITIVE',
        },
        {
          key: AlgoKey.FREQUENCY,
          activeWeight: 0.4,
          meanWinners: 0.25,
          meanNonWinners: 0.55,
          stdWinners: 0.1,
          stdNonWinners: 0.15,
          meanAll90: 0.53,
          stdAll90: 0.16,
          cohensD: -0.9,
          rocAuc: params.freqAuc,
          meanWinnerRank: 68,
          top18WinnerHits: 0,
          winnerDominanceCount: 0,
          attributionScore: -0.25,
          verdict: 'NEGATIVE',
        },
      ],
    },
  };
}

describe('Leaderboard Génique Longitudinal, Étanchéité Réseaux & Parité Schéma', () => {
  it('agrège exactement les métriques ROC-AUC, dérive temporelle et déduplication en privilégiant les snapshots vérifiés', () => {
    const reports: ForensicReport[] = [
      makeGeneReport({
        id: 'rep-1',
        drawName: 'NATIONAL',
        date: '2026-11-14',
        markovAuc: 0.6,
        markovCohen: 0.5,
        freqAuc: 0.35,
        hashVerified: true,
      }),
      makeGeneReport({
        id: 'rep-2-unverified',
        drawName: 'NATIONAL',
        date: '2026-11-21',
        markovAuc: 0.52,
        markovCohen: 0.1,
        freqAuc: 0.4,
        hashVerified: false,
      }),
      makeGeneReport({
        id: 'rep-2-verified',
        drawName: 'NATIONAL',
        date: '2026-11-21',
        markovAuc: 0.84,
        markovCohen: 1.4,
        freqAuc: 0.3,
        hashVerified: true,
      }),
    ];

    const summary = aggregateGeneLeaderboardFromReports(reports, {
      drawName: 'NATIONAL',
      scope: 'draw',
    });

    expect(summary.auditedDrawsCount).toBe(2);
    expect(summary.verifiedSnapshotsCount).toBe(2);
    expect(summary.entries[0].geneKey).toBe(AlgoKey.MARKOV);
    expect(summary.entries[0].meanRocAuc).toBeCloseTo((0.6 + 0.84) / 2, 4);
    expect(summary.entries[0].aucTrendDelta).toBeCloseTo(0.84 - 0.6, 4);
    expect(summary.entries[0].top18HitRate).toBeCloseTo(0.8, 4);
    expect(summary.entries[1].geneKey).toBe(AlgoKey.FREQUENCY);
    expect(summary.entries[1].dominantVerdict).toBe('NEGATIVE');
  });

  it('garantit une étanchéité absolue entre le Réseau Hebdomadaire et le Réseau Quotidien', () => {
    const observations: GeneMetricObservationRow[] = [
      {
        drawName: 'NATIONAL',
        drawDate: '2026-12-05',
        geneKey: AlgoKey.MARKOV,
        activeWeight: 0.5,
        rocAuc: 0.82,
        cohensD: 1.1,
        attributionScore: 0.4,
        meanWinnerRank: 12,
        top18WinnerHits: 4,
        winnerDominanceCount: 3,
        verdict: 'STRONG_SIGNAL',
        snapshotHashVerified: true,
      },
      {
        drawName: 'MONDAY SPECIAL',
        drawDate: '2026-12-07',
        geneKey: AlgoKey.MARKOV,
        activeWeight: 0.5,
        rocAuc: 0.74,
        cohensD: 0.8,
        attributionScore: 0.3,
        meanWinnerRank: 16,
        top18WinnerHits: 3,
        winnerDominanceCount: 3,
        verdict: 'STRONG_SIGNAL',
        snapshotHashVerified: true,
      },
      {
        drawName: 'ESPOIR',
        drawDate: '2026-12-06',
        geneKey: AlgoKey.MARKOV,
        activeWeight: 0.5,
        rocAuc: 0.1,
        cohensD: -2.5,
        attributionScore: -0.9,
        meanWinnerRank: 85,
        top18WinnerHits: 0,
        winnerDominanceCount: 0,
        verdict: 'NEGATIVE',
        snapshotHashVerified: true,
      },
      {
        drawName: 'AKWABA',
        drawDate: '2026-12-07',
        geneKey: AlgoKey.MARKOV,
        activeWeight: 0.5,
        rocAuc: 0.9,
        cohensD: 1.8,
        attributionScore: 0.7,
        meanWinnerRank: 6,
        top18WinnerHits: 5,
        winnerDominanceCount: 5,
        verdict: 'STRONG_SIGNAL',
        snapshotHashVerified: true,
      },
    ];

    const weeklySummary = aggregateGeneLeaderboardFromObservations(observations, {
      drawName: 'NATIONAL',
      scope: 'network',
    });
    expect(weeklySummary.networkId).toBe('hebdomadaire');
    expect(weeklySummary.auditedDrawsCount).toBe(2); // NATIONAL + MONDAY SPECIAL uniquement
    expect(weeklySummary.entries[0].meanRocAuc).toBeCloseTo((0.82 + 0.74) / 2, 4);

    const dailySummary = aggregateGeneLeaderboardFromObservations(observations, {
      drawName: 'ESPOIR',
      scope: 'network',
    });
    expect(dailySummary.networkId).toBe('quotidien');
    expect(dailySummary.auditedDrawsCount).toBe(2); // ESPOIR + AKWABA uniquement
    expect(dailySummary.entries[0].meanRocAuc).toBeCloseTo((0.1 + 0.9) / 2, 4);

    const singleDrawSummary = aggregateGeneLeaderboardFromObservations(observations, {
      drawName: 'NATIONAL',
      scope: 'draw',
    });
    expect(singleDrawSummary.auditedDrawsCount).toBe(1);
    expect(singleDrawSummary.entries[0].meanRocAuc).toBeCloseTo(0.82, 4);
  });

  it('maintient la parité entre supabase/schema.sql, databaseSchema.ts et PredictionSnapshotSchema', () => {
    const schemaSql = readFileSync(resolve(process.cwd(), 'supabase/schema.sql'), 'utf-8');
    const dbSchemaTs = readFileSync(resolve(process.cwd(), 'src/services/databaseSchema.ts'), 'utf-8');

    const requiredColumnsAndTables = [
      'gene_keys',
      'ball_gene_matrix',
      'ball_ensemble_scores',
      'ball_calibrated_probs',
      'pre_draw_hash',
      'is_frozen',
      'frozen_at',
      'model_version',
      'gene_autopsy_metrics',
      'draw_result_version',
      'pre_draw_hash_verified',
    ];

    for (const token of requiredColumnsAndTables) {
      expect(schemaSql).toContain(token);
      expect(dbSchemaTs).toContain(token);
    }

    const validParsed = CloudPredictionSnapshotSchema.safeParse({
      id: '11111111-1111-4111-8111-111111111111',
      draw_name: 'NATIONAL',
      target_date: '2026-12-05',
      predicted_numbers: [1, 2, 3, 4, 5],
      decision_dna: { markov: 1 },
      gene_keys: ['markov'],
      ball_gene_matrix: Array.from({ length: 90 }, () => [0.5]),
      ball_ensemble_scores: Array.from({ length: 90 }, () => 0.5),
      ball_calibrated_probs: Array.from({ length: 90 }, () => 5 / 90),
      pre_draw_hash: 'a'.repeat(64),
      is_frozen: true,
      model_version: 'v12.0',
      draw_result_version: 1,
    });
    expect(validParsed.success).toBe(true);
  });
});

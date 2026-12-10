import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.stubGlobal('indexedDB', {});

const idbStore = vi.hoisted(() => new Map<string, unknown>());

vi.mock('idb-keyval', () => ({
  get: vi.fn(async (key: string) => idbStore.get(key)),
  set: vi.fn(async (key: string, val: unknown) => {
    idbStore.set(key, val);
  }),
  del: vi.fn(async (key: string) => {
    idbStore.delete(key);
  }),
  clear: vi.fn(async () => {
    idbStore.clear();
  }),
  keys: vi.fn(async () => Array.from(idbStore.keys())),
  getMany: vi.fn(async (keysList: string[]) => keysList.map((k) => idbStore.get(k))),
  setMany: vi.fn(async (entries: Array<[string, unknown]>) => {
    for (const [k, v] of entries) idbStore.set(k, v);
  }),
  delMany: vi.fn(async (keysList: string[]) => {
    for (const k of keysList) idbStore.delete(k);
  }),
  update: vi.fn(async (key: string, updater: (val: unknown) => unknown) => {
    const next = updater(idbStore.get(key));
    idbStore.set(key, next);
  }),
}));
import {
  buildFrozenBallGeneSnapshot,
  verifyFrozenBallGeneSnapshotHash,
  resolveTargetDrawDateIso,
} from '../src/services/prediction/snapshotFreezeService';
import { analyzeAll90BallsGeneAttribution } from '../src/services/forensic/geneAttributionAnalyzer';
import { performForensicAnalysis } from '../src/services/forensic/autopsyEngine';
import { runCounterfactualSimulation } from '../src/services/forensic/counterfactualEngine';
import { readBallScore } from '../src/services/prediction/channelAttributionService';
import { calculateDnaPerformanceDrift } from '../src/services/prediction/dnaAuditLogService';
import { getDefaultWeights, normalizeWeights, saveAlgoWeights, getAlgoWeights } from '../src/services/prediction/weightsManager';
import { executeClosedLoopAutopsy } from '../src/services/prediction/closedLoopAutopsyService';
import { recordModelDnaVersion, getModelDnaHistory } from '../src/services/prediction/modelDnaKnowledgeBase';
import { triggerAutomationForNewResults } from '../src/services/lotteryService';
import { savePredictionToHistory, getPredictionHistoryAsync } from '../src/services/predictionHistoryService';
import { getForensicReportByPredictionId } from '../src/services/postPredictionAnalysisService';
import { globalCache } from '../src/services/cache/CacheService';
import {
  verifyPreDrawSnapshotHash,
  analyzeAll90BallsGeneAttributionServer,
} from '../supabase/functions/_shared/forensic-90ball-audit.ts';
import {
  runForensicAutopsyCore,
  type ForensicAutopsyDeps,
} from '../supabase/functions/_shared/forensic-autopsy-core.ts';
import { AlgoKey } from '../src/shared/prediction.types';
import type { DrawResult, Prediction, ScoreBreakdown } from '../src/types';

function makeDeterministicHistory(drawName: string, datesDesc: string[]): DrawResult[] {
  return datesDesc.map((dateStr, idx) => {
    const base = ((idx * 13) % 70) + 1;
    return {
      id: `draw-${idx}-${dateStr}`,
      drawName,
      date: dateStr,
      gagnants: [base, base + 2, base + 5, base + 9, base + 14],
      machine: [base + 1, base + 4, base + 8, base + 12, base + 17],
      version: 1,
    };
  });
}

function buildSynthetic90BallBreakdown(
  winners: number[],
  strongGene: AlgoKey,
  weakGene: AlgoKey,
): Record<number, ScoreBreakdown> {
  const winnerSet = new Set(winners);
  const breakdown: Record<number, ScoreBreakdown> = {};

  for (let ball = 1; ball <= 90; ball++) {
    const isWin = winnerSet.has(ball);
    // Scores [0..100] pour tester aussi la normalisation d'échelle
    const markovScore = isWin ? 92 + (ball % 7) : 8 + (ball % 19);
    const freqScore = isWin ? 10 + (ball % 5) : 74 + (ball % 20);
    const bayesScore = 40 + (ball % 15);
    const gapScore = 35 + ((ball * 3) % 25);

    breakdown[ball] = {
      [strongGene]: markovScore,
      [weakGene]: freqScore,
      [AlgoKey.BAYES]: bayesScore,
      [AlgoKey.GAPS]: gapScore,
      // Clés synthétiques à exclure impérativement
      score: isWin ? 99 : 25,
      total: isWin ? 99 : 25,
      calibratedProbability: isWin ? 0.85 : 0.01,
    } as ScoreBreakdown;
  }
  return breakdown;
}

describe('Audit Forensique Pré-Tirage / Post-Tirage 90 Boules & Détection de Fuites', () => {
  beforeEach(async () => {
    idbStore.clear();
    await globalCache.clearAll();
  });

  it('fige la matrice complète 90 boules × K gènes avant tirage et détecte toute altération même sur une boule non sélectionnée', async () => {
    const winners = [7, 19, 34, 62, 81];
    const suggested = [7, 19, 22, 44, 55]; // Seulement 2 gagnantes dans Top-5 prédit
    const breakdown = buildSynthetic90BallBreakdown(winners, AlgoKey.MARKOV, AlgoKey.FREQUENCY);
    const baseWeights = normalizeWeights({
      ...getDefaultWeights(),
      [AlgoKey.MARKOV]: 0.35,
      [AlgoKey.FREQUENCY]: 0.25,
      [AlgoKey.BAYES]: 0.2,
      [AlgoKey.GAPS]: 0.2,
    });

    // Lundi 2026-12-07 10:00 locale => créneau MONDAY SPECIAL (lundi 16:00)
    const preDrawTs = new Date(2026, 11, 7, 10, 0, 0).getTime();
    const targetIso = resolveTargetDrawDateIso('MONDAY SPECIAL', preDrawTs);
    expect(targetIso).toBe('2026-12-07');

    const prediction: Prediction = {
      timestamp: preDrawTs,
      suggestedNumbers: suggested,
      candidates: [7, 19, 22, 34, 44, 55, 62, 81, 3, 11],
      confidence: 78,
      analysis: 'Test 90-ball freeze',
      breakdown,
      walkForwardCalibration: {
        brierScore: 0.05,
        brierSkillScore: 0.02,
        plattAlpha: 1,
        plattBeta: 0,
        empiricalReliabilityScore: 80,
        evaluatedWindows: 10,
        calibrationQualityLabel: 'CALIBRÉ',
        channelWeights: baseWeights,
      },
    };

    const frozen = await buildFrozenBallGeneSnapshot({
      id: 'snap-freeze-001',
      drawName: 'MONDAY SPECIAL',
      prediction,
      activeWeights: getDefaultWeights(),
      hasMachineHistory: true,
      timestampMs: preDrawTs,
    });

    expect(frozen.is_frozen).toBe(true);
    expect(frozen.target_date).toBe('2026-12-07');
    expect(frozen.missing_ball_count).toBe(0);
    expect(frozen.ball_gene_matrix).toHaveLength(90);
    expect(frozen.ball_ensemble_scores).toHaveLength(90);
    expect(frozen.ball_calibrated_probs).toHaveLength(90);

    // Somme des probabilités marginales calibrées exactement égale à 5
    const probSum = frozen.ball_calibrated_probs.reduce((a, b) => a + b, 0);
    expect(probSum).toBeCloseTo(5.0, 4);

    // Aucune clé synthétique (`score`, `total`, `calibratedProbability`) dans gene_keys
    expect(frozen.gene_keys).not.toContain('score');
    expect(frozen.gene_keys).not.toContain('total');
    expect(frozen.gene_keys).not.toContain('calibratedProbability');

    // Vérification cryptographique client ET serveur concordante
    const clientVerify = await verifyFrozenBallGeneSnapshotHash(frozen);
    expect(clientVerify.verified).toBe(true);

    const serverVerify = await verifyPreDrawSnapshotHash({
      ...frozen,
      model_version: frozen.model_version,
    });
    expect(serverVerify).toBe(true);

    // Tampering post-tirage sur une boule NON retenue dans Top-5 (ex: boule 62 gagnante manquée)
    const tampered = {
      ...frozen,
      ball_gene_matrix: frozen.ball_gene_matrix.map((row, idx) =>
        idx === 61 ? row.map((v, g) => (g === 0 ? 0.999 : v)) : row
      ),
    };
    const tamperCheckClient = await verifyFrozenBallGeneSnapshotHash(tampered);
    const tamperCheckServer = await verifyPreDrawSnapshotHash(tampered);
    expect(tamperCheckClient.verified).toBe(false);
    expect(tamperCheckServer).toBe(false);
  });

  it('compare les 5 boules gagnantes aux 85 boules non-gagnantes pour isoler les gènes discriminants sans biais synthétique', async () => {
    const winners = [7, 19, 34, 62, 81];
    const suggested = [7, 19, 22, 44, 55];
    const breakdown = buildSynthetic90BallBreakdown(winners, AlgoKey.MARKOV, AlgoKey.FREQUENCY);
    const activeWeights = {
      [AlgoKey.MARKOV]: 0.35,
      [AlgoKey.FREQUENCY]: 0.35,
      [AlgoKey.BAYES]: 0.15,
      [AlgoKey.GAPS]: 0.15,
    };

    const frozen = await buildFrozenBallGeneSnapshot({
      drawName: 'NATIONAL',
      prediction: {
        timestamp: Date.now(),
        suggestedNumbers: suggested,
        candidates: [7, 19, 22, 34, 44, 55, 62, 81],
        confidence: 72,
        analysis: 'Attribution test',
        breakdown,
      },
      activeWeights,
      hasMachineHistory: true,
    });

    const clientAudit = analyzeAll90BallsGeneAttribution({
      actualWinners: winners,
      predictedNumbers: suggested,
      candidateNumbers: [7, 19, 22, 34, 44, 55, 62, 81],
      frozenMatrix: frozen.ball_gene_matrix,
      frozenGeneKeys: frozen.gene_keys,
      frozenEnsembleScores: frozen.ball_ensemble_scores,
      frozenCalibratedProbs: frozen.ball_calibrated_probs,
      decisionDna: frozen.decision_dna,
      snapshotHashVerified: true,
    });

    expect(clientAudit.evaluatedBallsCount).toBe(90);
    expect(clientAudit.winnersCount).toBe(5);
    expect(clientAudit.nonWinnersCount).toBe(85);
    expect(clientAudit.dataSource).toBe('FROZEN_PRE_DRAW_MATRIX');
    expect(clientAudit.genes.some((g) => g.key === 'score' || g.key === 'total')).toBe(false);

    const markovMetric = clientAudit.genes.find((g) => g.key === AlgoKey.MARKOV)!;
    const freqMetric = clientAudit.genes.find((g) => g.key === AlgoKey.FREQUENCY)!;
    expect(markovMetric.rocAuc).toBe(1.0);
    expect(markovMetric.cohensD).toBeGreaterThan(3.0);
    expect(markovMetric.top18WinnerHits).toBe(5);
    expect(markovMetric.verdict).toBe('STRONG_SIGNAL');
    expect(clientAudit.topWinningGenes[0]).toBe(AlgoKey.MARKOV);

    expect(freqMetric.rocAuc).toBe(0.0);
    expect(freqMetric.cohensD).toBeLessThan(-2.0);
    expect(freqMetric.verdict).toBe('NEGATIVE');
    expect(clientAudit.underperformingGenes).toContain(AlgoKey.FREQUENCY);
    expect(clientAudit.winningBallsDetail).toHaveLength(5);

    // Parité stricte entre l'analyse client et l'analyse serveur Edge Function
    const serverAudit = analyzeAll90BallsGeneAttributionServer({
      actualWinners: winners,
      frozenMatrix: frozen.ball_gene_matrix,
      frozenGeneKeys: frozen.gene_keys,
      frozenEnsembleScores: frozen.ball_ensemble_scores,
      decisionDna: frozen.decision_dna,
      snapshotHashVerified: true,
    });
    const serverMarkov = serverAudit.genes.find((g) => g.key === AlgoKey.MARKOV)!;
    expect(serverMarkov.rocAuc).toBeCloseTo(markovMetric.rocAuc, 4);
    expect(serverMarkov.cohensD).toBeCloseTo(markovMetric.cohensD, 4);
    expect(serverMarkov.meanWinnerRank).toBeCloseTo(markovMetric.meanWinnerRank, 2);
  });

  it('bloque toute fuite future dans autopsyEngine, fige decision_dna et exclut les clés synthétiques', async () => {
    const drawName = 'NATIONAL';
    // Plus récent en index 0 : 2026-12-08 (FUTUR par rapport à 2026-12-01!)
    const history = makeDeterministicHistory(drawName, [
      '08/12/2026',
      '01/12/2026',
      '24/11/2026',
      '17/11/2026',
      '10/11/2026',
      '03/11/2026',
      '27/10/2026',
    ]);
    const targetWinners = history[1].gagnants;
    const breakdown = buildSynthetic90BallBreakdown(targetWinners, AlgoKey.MARKOV, AlgoKey.FREQUENCY);

    // Simule une dérive live post-tirage des poids globaux
    const driftedLiveWeights = normalizeWeights({
      ...getDefaultWeights(),
      [AlgoKey.FREQUENCY]: 0.9,
    });
    await saveAlgoWeights(drawName, driftedLiveWeights);

    const frozenPreDrawWeights = {
      [AlgoKey.MARKOV]: 0.55,
      [AlgoKey.FREQUENCY]: 0.15,
      [AlgoKey.BAYES]: 0.15,
      [AlgoKey.GAPS]: 0.15,
    };

    const report = await performForensicAnalysis(
      drawName,
      '01/12/2026',
      [targetWinners[0], 1, 2, 3, 4],
      targetWinners,
      breakdown,
      'pred-leak-001',
      history[1].id,
      true,
      history,
      {
        frozenWeights: frozenPreDrawWeights,
        drawResultVersion: 1,
      }
    );

    expect(report.frozenWeightsUsed?.[AlgoKey.MARKOV]).toBeGreaterThan(0.45);
    expect(report.leakageFlags?.some((f) => f.startsWith('FUTURE_HISTORY_LEAK_BLOCKED'))).toBe(true);
    expect(report.scoreDivergence.some((d) => d.algo === 'score' || d.algo === 'total')).toBe(false);
    expect(report.geneAutopsy?.evaluatedBallsCount).toBe(90);
    expect(report.geneAutopsy?.topWinningGenes).toContain(AlgoKey.MARKOV);

    // CounterfactualEngine doit également ignorer `score`, `total`, `calibratedProbability`
    const cf = runCounterfactualSimulation(getDefaultWeights(), breakdown, targetWinners);
    expect(cf.counterfactuals.some((c) => c.algo === 'score' || c.algo === 'total' || c.algo === 'calibratedProbability')).toBe(false);
  });

  it('assure la parité 0-based (len 90) vs 1-based (len 91) dans readBallScore et zéro self-fuite dans dnaAuditLogService', async () => {
    const arr0 = Array.from({ length: 90 }, (_, idx) => (idx + 1) * 0.01);
    const arr1 = [999, ...arr0];
    for (let ball = 1; ball <= 90; ball++) {
      expect(readBallScore(arr0, ball)).toBeCloseTo(readBallScore(arr1, ball), 8);
    }

    // Historique minimal de 1 tirage : ne doit pas s'auto-évaluer sur lui-même
    const singleHistory = makeDeterministicHistory('ESPOIR', ['05/12/2026']);
    const driftReport = await calculateDnaPerformanceDrift('ESPOIR', singleHistory, getDefaultWeights());
    expect(driftReport.evaluatedDrawsCount).toBe(0);
    expect(driftReport.hitCount).toBe(0);
  });

  it('protège targetDrawIndex=0 dans closedLoopAutopsyService si l’ADN a déjà muté après le tirage', async () => {
    const drawName = 'AKWABA';
    const history = makeDeterministicHistory(drawName, [
      '01/12/2026',
      '30/11/2026',
      '29/11/2026',
      '28/11/2026',
      '27/11/2026',
    ]);

    const preDrawWeights = normalizeWeights({
      ...getDefaultWeights(),
      [AlgoKey.MARKOV]: 0.5,
    });
    const postDrawWeights = normalizeWeights({
      ...getDefaultWeights(),
      [AlgoKey.FREQUENCY]: 0.85,
    });

    // Enregistrer un état ADN avant 2026-12-01 et une mutation après 2026-12-01
    await recordModelDnaVersion({
      drawName,
      origin: 'MANUAL_CALIBRATION',
      weights: preDrawWeights,
      timestamp: '2026-11-30T18:00:00.000Z',
      performance: { score: 55 },
      causalAuditTrail: ['Test pre-draw calibration'],
    });
    await recordModelDnaVersion({
      drawName,
      origin: 'FORENSIC_AUTOPSY',
      weights: postDrawWeights,
      timestamp: '2026-12-05T18:00:00.000Z',
      performance: { score: 60 },
      causalAuditTrail: ['Test post-draw mutation'],
    });

    const dnaHist = await getModelDnaHistory(drawName, 10);
    expect(dnaHist.length).toBeGreaterThanOrEqual(2);

    const autopsy = await executeClosedLoopAutopsy(drawName, 0, history, postDrawWeights);
    // Vérifie que l'autopsie n'a pas utilisé aveuglément postDrawWeights si un snapshot pré-tirage existe
    expect(autopsy.initialWeights[AlgoKey.MARKOV]).toBeCloseTo(preDrawWeights[AlgoKey.MARKOV], 4);
  });

  it('transmet geneAutopsy et preDrawHashVerified dans runForensicAutopsyCore sans casser geneScoresSource=server_reconstructed', async () => {
    const winners = [5, 13, 30, 50, 70];
    const breakdown = buildSynthetic90BallBreakdown(winners, AlgoKey.MARKOV, AlgoKey.FREQUENCY);
    const decisionDna = { [AlgoKey.MARKOV]: 0.45, [AlgoKey.FREQUENCY]: 0.35, [AlgoKey.BAYES]: 0.2 };
    const frozen = await buildFrozenBallGeneSnapshot({
      id: '11111111-1111-4111-8111-111111111111',
      drawName: 'NATIONAL',
      prediction: {
        timestamp: Date.UTC(2026, 6, 10, 8, 0, 0),
        suggestedNumbers: [5, 12, 23, 34, 45],
        candidates: [5, 12, 23, 34, 45, 13, 30, 50, 70],
        confidence: 75,
        analysis: 'Frozen core test',
        breakdown,
      },
      activeWeights: decisionDna,
      targetDateIso: '2026-07-10',
      hasMachineHistory: false,
    });

    let capturedGeneMetrics: Array<Record<string, any>> = [];
    let capturedHashVerified: boolean | null | undefined;
    let capturedResultVersion: number | undefined;

    const priorDraws = makeDeterministicHistory('NATIONAL', [
      '03/07/2026', '26/06/2026', '19/06/2026', '12/06/2026', '05/06/2026',
    ]).map((d) => ({
      id: d.id,
      draw_name: 'NATIONAL',
      date: '2026-06-19',
      gagnants: d.gagnants,
      machine: d.machine,
    }));

    const deps: ForensicAutopsyDeps = {
      async getSnapshot() {
        return {
          id: '11111111-1111-4111-8111-111111111111',
          user_id: 'owner-1',
          draw_name: 'NATIONAL',
          target_date: '2026-07-10',
          created_at: '2026-07-10T08:00:00.000Z',
          predicted_numbers: [5, 12, 23, 34, 45],
          decision_dna: frozen.decision_dna,
          gene_keys: frozen.gene_keys,
          ball_gene_matrix: frozen.ball_gene_matrix,
          ball_ensemble_scores: frozen.ball_ensemble_scores,
          ball_calibrated_probs: frozen.ball_calibrated_probs,
          pre_draw_hash: frozen.pre_draw_hash,
          is_frozen: true,
          model_version: frozen.model_version,
          metrics_snapshot: { confidence: 75, shannon_entropy: 0.9, hurst_exponent: 0.5 },
          status: 'PENDING',
        };
      },
      async getDrawResult() {
        return {
          id: '22222222-2222-4222-8222-222222222222',
          draw_name: 'NATIONAL',
          date: '2026-07-10',
          gagnants: winners,
          version: 2,
        };
      },
      async findExistingReview() {
        return null;
      },
      async hasGlobalDrawLearned() {
        return false;
      },
      async getPriorDrawResults() {
        return priorDraws;
      },
      async getPriorPostMortemReviews() {
        return [];
      },
      async getCurrentWeightsConfig() {
        return {
          draw_name: 'NATIONAL',
          weights: decisionDna,
          sigmoid_slope: 1,
          sigmoid_intercept: 0,
          weight_version: 3,
        };
      },
      async applyAtomicPersistence(params) {
        capturedGeneMetrics = params.p_gene_autopsy_metrics ?? [];
        capturedHashVerified = params.p_pre_draw_hash_verified;
        capturedResultVersion = params.p_draw_result_version;
        return { applied: true, idempotent_hit: false };
      },
    };

    const res = await runForensicAutopsyCore(
      deps,
      {
        snapshotId: '11111111-1111-4111-8111-111111111111',
        drawResultId: '22222222-2222-4222-8222-222222222222',
      },
      { actor: { kind: 'system' } }
    );

    expect(res.status).toBe(200);
    expect(res.body.report.geneScoresSource).toBe('server_reconstructed');
    expect(res.body.report.preDrawHashVerified).toBe(true);
    expect(res.body.report.drawResultVersion).toBe(2);
    expect(res.body.report.geneAutopsy.dataSource).toBe('FROZEN_PRE_DRAW_MATRIX');
    expect(res.body.report.geneAutopsy.evaluatedBallsCount).toBe(90);
    expect(res.body.report.geneAutopsy.topWinningGenes[0]).toBe(AlgoKey.MARKOV);
    expect(capturedHashVerified).toBe(true);
    expect(capturedResultVersion).toBe(2);
    expect(capturedGeneMetrics.length).toBeGreaterThan(0);
  });

  it('ré-audite le rapport local quand drawResult.version est mis à jour sans doubler l’apprentissage des poids', async () => {
    const drawName = 'FORTUNE THURSDAY';
    const historyV1 = makeDeterministicHistory(drawName, [
      '03/12/2026', '26/11/2026', '19/11/2026', '12/11/2026', '05/11/2026',
    ]);
    await globalCache.set(globalCache.generateKey('history', drawName), historyV1, 60000, drawName);

    const winnersV1 = historyV1[0].gagnants;
    const breakdown = buildSynthetic90BallBreakdown(winnersV1, AlgoKey.MARKOV, AlgoKey.FREQUENCY);
    const predEntry = await savePredictionToHistory(
      drawName,
      {
        timestamp: new Date(2026, 11, 3, 10, 0, 0).getTime(),
        suggestedNumbers: [winnersV1[0], 2, 3, 4, 5],
        candidates: [winnersV1[0], 2, 3, 4, 5, 6, 7],
        confidence: 70,
        analysis: 'Re-audit version test',
        breakdown,
        walkForwardCalibration: {
          brierScore: 0.05,
          brierSkillScore: 0.01,
          plattAlpha: 1,
          plattBeta: 0,
          empiricalReliabilityScore: 72,
          evaluatedWindows: 5,
          calibrationQualityLabel: 'CALIBRÉ',
          channelWeights: getDefaultWeights(),
        },
      },
      undefined,
      undefined,
      historyV1,
    );

    await triggerAutomationForNewResults(drawName, historyV1[0].date, historyV1[0].id);
    const reportV1 = await getForensicReportByPredictionId(predEntry.id);
    expect(reportV1?.drawResultVersion).toBe(1);

    const weightsAfterV1 = await getAlgoWeights(drawName);

    // Mise à jour tardive officielle (version 2)
    const historyV2 = historyV1.map((d, i) =>
      i === 0 ? { ...d, gagnants: [1, 2, 3, 4, 5], version: 2 } : d
    );
    await globalCache.set(globalCache.generateKey('history', drawName), historyV2, 60000, drawName);

    await triggerAutomationForNewResults(drawName, historyV2[0].date, historyV2[0].id);
    const reportV2 = await getForensicReportByPredictionId(predEntry.id);
    expect(reportV2?.drawResultVersion).toBe(2);

    const weightsAfterV2 = await getAlgoWeights(drawName);
    expect(weightsAfterV2).toEqual(weightsAfterV1);

    const preds = await getPredictionHistoryAsync(drawName);
    expect(preds.find((p) => p.id === predEntry.id)?.drawResultId).toBe(historyV1[0].id);
  });
});

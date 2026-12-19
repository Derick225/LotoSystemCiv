import { describe, it, expect } from 'vitest';
import {
  generateForensicReport,
  calibrateAlgorithmicDNA,
} from '../src/services/forensic/reportEngine';
import { runForensicAutopsy } from '../src/services/forensic/autopsyEngine';
import { runCounterfactualSimulation } from '../src/services/forensic/counterfactualEngine';
import { analyzeForManipulation } from '../src/services/forensic/integrityEngine';
import { applyForensicAdjustments } from '../src/services/prediction/forensicAdjustments';
import {
  applyForensicCalibration,
  getDefaultWeights,
} from '../src/services/prediction/weightsManager';
import {
  getTrainingRecommendations,
  generateLearningSession,
  applyForensicAdjustments as applyBridgeForensicAdjustments,
} from '../src/services/forensicTrainingBridge';
import {
  initializeKalmanState,
  updateWeightsWithKalmanFilter,
} from '../src/services/prediction/kalmanWeightsFilter';
import { synthesizeDnaGeneSequenceAndWeights } from '../src/services/prediction/dnaGeneSequenceService';
import { generateMasterPredictionCore } from '../src/services/prediction/predictionOrchestratorCore';
import { normalizeDrawName } from '../src/config/networks';
import {
  AlgoKey,
  RETIRED_ALGO_WEIGHT_KEYS,
  type ScoreBreakdown,
} from '../src/shared/prediction.types';
import type { DrawResult, ForensicReport } from '../src/types';

function createDeterministicLcg(seed = 20260719) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeHistory(
  count: number,
  drawName = 'NATIONAL',
  withMachine = true,
  seed = 10101,
): DrawResult[] {
  const rng = createDeterministicLcg(seed);
  const draws: DrawResult[] = [];
  for (let i = 0; i < count; i++) {
    const pool = Array.from({ length: 90 }, (_, k) => k + 1);
    const gagnants: number[] = [];
    for (let j = 0; j < 5; j++) {
      const idx = Math.floor(rng() * pool.length);
      gagnants.push(pool.splice(idx, 1)[0]);
    }
    gagnants.sort((a, b) => a - b);

    const machine: number[] = [];
    if (withMachine) {
      for (let j = 0; j < 5; j++) {
        const idx = Math.floor(rng() * pool.length);
        machine.push(pool.splice(idx, 1)[0]);
      }
      machine.sort((a, b) => a - b);
    }

    const d = new Date(Date.UTC(2026, 0, 1) + (count - i) * 86400_000);
    const dd = String(d.getUTCDate()).padStart(2, '0');
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const yyyy = d.getUTCFullYear();

    draws.push({
      id: `fdraw_${drawName}_${i}`,
      drawName,
      date: `${dd}/${mm}/${yyyy}`,
      gagnants,
      ...(withMachine ? { machine } : {}),
    });
  }
  return draws;
}

function makePredictionMatrix(
  scale = 100,
  winners: number[] = [],
  includeRetired = false,
): Record<number, ScoreBreakdown> {
  const matrix: Record<number, ScoreBreakdown> = {};
  const winSet = new Set(winners);
  const activeKeys = Object.values(AlgoKey).filter(
    (k) => !RETIRED_ALGO_WEIGHT_KEYS.has(k),
  );
  for (let n = 1; n <= 90; n++) {
    const bd: Record<string, number> = {};
    for (const k of activeKeys) {
      bd[k] = winSet.has(n) ? scale * 0.95 : scale * (0.1 + ((n * 7) % 50) / 100);
    }
    if (includeRetired) {
      RETIRED_ALGO_WEIGHT_KEYS.forEach((rk) => {
        bd[rk] = scale * 0.99;
      });
    }
    matrix[n] = bd as ScoreBreakdown;
  }
  return matrix;
}

describe('Audit logique & applications du sous-système Forensic', () => {
  it('reportEngine : softmax stable sans NaN/Infinity même avec des scores élevés et faible entropie', () => {
    const history = Array.from({ length: 25 }, (_, i) => ({
      id: `low_ent_${i}`,
      drawName: 'NATIONAL',
      date: `${String(25 - i).padStart(2, '0')}/01/2026`,
      gagnants: [1, 2, 3, 4, 5],
      machine: [6, 7, 8, 9, 10],
    }));
    const weights = getDefaultWeights();
    const matrix = makePredictionMatrix(100, [11, 22, 33, 44, 55]);

    const rep1 = generateForensicReport([1, 2, 3, 4, 5], history, undefined, weights, matrix);
    const rep2 = generateForensicReport([1, 2, 3, 4, 5], history, undefined, weights, matrix);

    expect(Number.isFinite(rep1.kl_divergence)).toBe(true);
    expect(Number.isNaN(rep1.kl_divergence)).toBe(false);
    expect(Number.isFinite(rep1.forensicScore)).toBe(true);
    expect(rep1.forensicScore).toBeGreaterThanOrEqual(0);
    expect(rep1.forensicScore).toBeLessThanOrEqual(100);
    expect(rep1.proposedAdjustments?.length).toBeGreaterThan(0);
    // Déterminisme strict
    expect(rep1.kl_divergence).toBe(rep2.kl_divergence);
    expect(rep1.proposedAdjustments).toEqual(rep2.proposedAdjustments);
    expect(rep1.id).toBe(rep2.id);
    // Aucune clé retirée ne doit apparaître dans proposedAdjustments
    (rep1.proposedAdjustments || []).forEach((adj) => {
      expect(RETIRED_ALGO_WEIGHT_KEYS.has(adj.algo as AlgoKey)).toBe(false);
    });
  });

  it('reportEngine : p-value binomiale bilatérale exacte de parité (0/5, 1/4, 2/3, 5/0)', () => {
    const history = makeHistory(30, 'NATIONAL');
    const weights = getDefaultWeights();

    const r0 = generateForensicReport([2, 4, 6, 8, 10], history, undefined, weights);
    const r5 = generateForensicReport([1, 3, 5, 7, 9], history, undefined, weights);
    const r1 = generateForensicReport([1, 2, 4, 6, 8], history, undefined, weights);
    const r4 = generateForensicReport([1, 3, 5, 7, 8], history, undefined, weights);
    const r2 = generateForensicReport([1, 3, 4, 6, 8], history, undefined, weights);

    expect(r0.statisticalDeviations?.parityPValue).toBeCloseTo(2 / 32, 8); // 0.0625
    expect(r5.statisticalDeviations?.parityPValue).toBeCloseTo(2 / 32, 8); // 0.0625
    expect(r1.statisticalDeviations?.parityPValue).toBeCloseTo(12 / 32, 8); // 0.375
    expect(r4.statisticalDeviations?.parityPValue).toBeCloseTo(12 / 32, 8); // 0.375
    expect(r2.statisticalDeviations?.parityPValue).toBeCloseTo(1.0, 8); // 1.0
  });

  it('calibrateAlgorithmicDNA : somme simplexe = 1 et zéro résurrection des clés retirées / machine_transfer (y compris Black Swan)', () => {
    const weights = { ...getDefaultWeights() };
    weights[AlgoKey.MACHINE_TRANSFER] = 0;
    RETIRED_ALGO_WEIGHT_KEYS.forEach((rk) => {
      weights[rk] = 0;
    });

    const retiredKey = Array.from(RETIRED_ALGO_WEIGHT_KEYS)[0];
    const blackSwanReport: ForensicReport = {
      id: 'bs_1',
      drawName: 'FORTUNE THURSDAY',
      date: '10/01/2026',
      matches: [],
      missedOpportunities: [],
      scoreDivergence: [],
      timestamp: '2026-01-10T18:00:00.000Z',
      isBlackSwan: true,
      proposedAdjustments: [
        { algo: AlgoKey.MACHINE_TRANSFER, proposedWeightChange: 0.5, reason: 'leak attempt' },
        ...(retiredKey
          ? [{ algo: retiredKey, proposedWeightChange: 0.5, reason: 'retired leak attempt' }]
          : []),
        { algo: AlgoKey.SPECTRAL, proposedWeightChange: 0.1, reason: 'valid shift' },
      ],
    };

    const next = calibrateAlgorithmicDNA(weights, blackSwanReport);
    expect(next[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    RETIRED_ALGO_WEIGHT_KEYS.forEach((rk) => {
      expect(next[rk] || 0).toBe(0);
    });
    const total = Object.values(next).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(1.0, 8);
  });

  it('autopsyEngine : anti-fuite temporelle, couverture 90 numéros et isolation FORTUNE THURSDAY', async () => {
    const history = makeHistory(20, 'FORTUNE THURSDAY', false, 777);
    const targetDraw = history[5];
    const breakdown = makePredictionMatrix(80, targetDraw.gagnants);
    const frozenWeights = { ...getDefaultWeights(), [AlgoKey.MACHINE_TRANSFER]: 0 };

    const report = await runForensicAutopsy(
      'FORTUNE THURSDAY',
      targetDraw.date,
      [targetDraw.gagnants[0], targetDraw.gagnants[1], targetDraw.gagnants[2] + 1, 70, 80].map((v) =>
        Math.min(90, Math.max(1, v)),
      ),
      targetDraw.gagnants,
      breakdown,
      'pred_ft_1',
      targetDraw.id,
      true,
      history,
      { frozenWeights },
    );

    expect(report.matches.length).toBeGreaterThanOrEqual(2);
    expect(report.geneAutopsy?.evaluatedBallsCount).toBe(90);
    // Aucune dérive machine ne doit fuiter sur FORTUNE THURSDAY
    const machineDrifts = (report.algorithmicDrift || []).filter((d) =>
      d.algo.toLowerCase().includes('machine'),
    );
    expect(machineDrifts).toHaveLength(0);
  });

  it('forensicAdjustments : neutralité OFF, rejet futur, alias casse, tri causal par date, driftScore=0 et échelle bornée', async () => {
    const history = makeHistory(15, 'FORTUNE THURSDAY', false, 333);
    const newestDate = history[0].date;
    const olderDate = history[5].date;
    const breakdown = makePredictionMatrix(80, [5, 10, 15, 20, 25]);
    const regime = {
      regime: 'STABLE',
      hurst: 0.5,
      entropy: 0.85,
      volatility: 25,
      weylDiscrepancy: 0.1,
      chaosDimension: 1.2,
    };

    const reports: ForensicReport[] = [
      // Rapport futur (doit être rejeté)
      {
        id: 'future',
        drawName: 'FORTUNE THURSDAY',
        date: '31/12/2099',
        matches: [],
        missedOpportunities: [{ number: 88, reason: 'future fixture', zScore: 2.5, bestAlgo: AlgoKey.FREQUENCY }],
        scoreDivergence: [],
        timestamp: '2099-12-31T20:00:00.000Z',
      },
      // Rapport valide avec casse différente et SANS timestamp
      {
        id: 'older',
        drawName: 'fortune thursday',
        date: olderDate,
        matches: [],
        missedOpportunities: [{ number: 12, reason: 'older fixture', zScore: 1.4, bestAlgo: AlgoKey.GAPS }],
        scoreDivergence: [],
        timestamp: '',
        algorithmicDrift: [
          { algo: AlgoKey.SPECTRAL, driftScore: 0, direction: 'underestimating' },
          { algo: AlgoKey.MACHINE_TRANSFER, driftScore: 90, direction: 'underestimating' },
        ],
      },
      // Rapport plus récent avec driftScore élevé (80/100) qui ne doit PAS faire exploser exp(weightModifier)
      {
        id: 'newer',
        drawName: 'Fortune Thursday',
        date: newestDate,
        matches: [],
        missedOpportunities: [{ number: 42, reason: 'newer fixture', zScore: 2.1, bestAlgo: AlgoKey.FREQUENCY }],
        scoreDivergence: [],
        timestamp: '',
        algorithmicDrift: [
          { algo: AlgoKey.FREQUENCY, driftScore: 80, direction: 'underestimating' },
        ],
      },
    ];

    // OFF = strictement neutre
    const offRes = await applyForensicAdjustments(
      'FORTUNE THURSDAY',
      history,
      regime,
      true,
      false,
      reports,
      breakdown as any,
      10,
      50,
    );
    expect(offRes.recentReports).toHaveLength(0);
    expect(Object.keys(offRes.dynamicWeightModifiers)).toHaveLength(0);

    // ON = filtre alias casse, rejette futur, trie par date, ignore driftScore=0 et machine_transfer
    const onRes = await applyForensicAdjustments(
      'FORTUNE THURSDAY',
      history,
      regime,
      true,
      true,
      reports,
      breakdown as any,
      10,
      50,
    );

    expect(onRes.recentReports.map((r) => r.id)).toEqual(['newer', 'older']);
    expect(onRes.missedScores[88]).toBeUndefined(); // futur bloqué
    expect(onRes.missedScores[42]).toBeGreaterThan(0);
    expect(onRes.oracleDriftMap[AlgoKey.SPECTRAL]).toBeUndefined(); // driftScore === 0
    expect(onRes.oracleDriftMap[AlgoKey.MACHINE_TRANSFER]).toBeUndefined(); // pas de machine

    // Modificateurs bornés : pas d'explosion exponentielle
    const freqMod = onRes.dynamicWeightModifiers[42]?.[AlgoKey.FREQUENCY] ?? 0;
    expect(Math.abs(freqMod)).toBeLessThan(0.25);
    expect(Math.exp(freqMod)).toBeLessThan(1.3);
  });

  it('counterfactualEngine, applyForensicCalibration & getTrainingRecommendations respectent les clés retirées et SYNERGY (Orthogonal)', () => {
    const retiredKey = Array.from(RETIRED_ALGO_WEIGHT_KEYS)[0];
    const breakdown = makePredictionMatrix(80, [5, 15, 25, 35, 45], true);
    const weights = getDefaultWeights();

    const cf = runCounterfactualSimulation(weights, breakdown, [5, 15, 25, 35, 45], 0.3);
    expect(Number.isFinite(cf.baselineLoss)).toBe(true);
    const optimalDna = cf.counterfactuals.find((c) => c.action === 'OPTIMAL_DNA');
    if (optimalDna?.optimalWeightsDistribution) {
      Object.values(optimalDna.optimalWeightsDistribution).forEach((v) => {
        expect(v).toBeGreaterThanOrEqual(0);
      });
    }

    const calibrated = applyForensicCalibration(
      weights,
      [
        { algo: `${AlgoKey.FREQUENCY} + ${AlgoKey.SPATIAL}`, action: 'SYNERGY (Orthogonal)', improvement: 25 },
        ...(retiredKey ? [{ algo: retiredKey, action: 'BOOST', improvement: 50 }] : []),
      ],
      0,
      'FORTUNE THURSDAY',
    );
    expect(calibrated[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    RETIRED_ALGO_WEIGHT_KEYS.forEach((rk) => {
      expect(calibrated[rk] || 0).toBe(0);
    });
    expect(Object.values(calibrated).reduce((a, b) => a + b, 0)).toBeCloseTo(1.0, 6);

    const recs = getTrainingRecommendations([
      {
        id: 'rec_1',
        drawName: 'NATIONAL',
        date: '10/01/2026',
        matches: [],
        missedOpportunities: [],
        scoreDivergence: [],
        timestamp: '2026-01-10T10:00:00.000Z',
        proposedAdjustments: [
          ...(retiredKey ? [{ algo: retiredKey, proposedWeightChange: 0.5, reason: 'retired' }] : []),
          { algo: AlgoKey.SPECTRAL, proposedWeightChange: 0.2, reason: 'active' },
        ],
      },
    ]);
    recs.forEach((r) => {
      expect(RETIRED_ALGO_WEIGHT_KEYS.has(r.algo as AlgoKey)).toBe(false);
    });
  });

  it('integrityEngine : Fisher combiné est sensible aux anomalies sévères (ne s’annule plus à fisherZ=0)', () => {
    const cleanHistory = makeHistory(40, 'NATIONAL', true, 4242);
    const cleanAudit = analyzeForManipulation(cleanHistory[0].gagnants, cleanHistory.slice(1));

    const riggedNumbers = [1, 2, 3, 4, 5];
    const riggedHistory: DrawResult[] = [
      { id: 'r1', drawName: 'NATIONAL', date: '03/03/2026', gagnants: [1, 2, 3, 4, 5], machine: [6, 7, 8, 9, 10] },
      { id: 'r2', drawName: 'NATIONAL', date: '02/03/2026', gagnants: [1, 2, 3, 4, 5], machine: [6, 7, 8, 9, 10] },
      { id: 'r3', drawName: 'NATIONAL', date: '01/03/2026', gagnants: [1, 2, 3, 4, 5], machine: [6, 7, 8, 9, 10] },
      ...cleanHistory,
    ];
    const riggedAudit = analyzeForManipulation(riggedNumbers, riggedHistory);

    expect(riggedAudit.suspicionScore).toBeGreaterThan(cleanAudit.suspicionScore);
    expect(riggedAudit.riggedProbability).toBeGreaterThan(cleanAudit.riggedProbability);
    expect(riggedAudit.unifiedIntegrityIndex).toBeLessThan(cleanAudit.unifiedIntegrityIndex);
  });

  it('application end-to-end : generateMasterPredictionCore consomme les ajustements Forensic sans NaN ni doublons', async () => {
    const history = makeHistory(25, 'NATIONAL', true, 9090);
    const report: ForensicReport = {
      id: 'e2e_forensic_1',
      drawName: 'NATIONAL',
      date: history[0].date,
      matches: [],
      missedOpportunities: [{ number: 37, reason: 'e2e fixture', zScore: 2.3, bestAlgo: AlgoKey.FREQUENCY, continuousWeight: 0.9 }],
      nearMisses: [{ predicted: 14, actual: 15, distance: 1, errorType: 'Voisin', algo: AlgoKey.GAPS }],
      algorithmicDrift: [{ algo: AlgoKey.SPECTRAL, driftScore: 75, direction: 'underestimating' }],
      scoreDivergence: [],
      timestamp: new Date().toISOString(),
    };

    const pred = await generateMasterPredictionCore(
      'NATIONAL',
      history,
      25,
      getDefaultWeights(),
      undefined,
      undefined,
      true,
      false,
      null,
      true,
      true,
      undefined,
      [report],
      'optimal_selection',
    );

    expect(pred.suggestedNumbers).toHaveLength(5);
    expect(new Set(pred.suggestedNumbers).size).toBe(5);
    expect(pred.suggestedNumbers.every((n) => Number.isInteger(n) && n >= 1 && n <= 90)).toBe(true);
    expect(Number.isFinite(pred.confidence)).toBe(true);
  });

  it('forensicTrainingBridge : zéro biais hors Black Swan, timestamp déterministe et rejet des poids NaN', async () => {
    const history = makeHistory(20, 'FORTUNE THURSDAY', false, 555);
    const fixedIso = '2026-01-15T18:00:00.000Z';
    const normalReport: ForensicReport = {
      id: 'norm_1',
      drawName: 'FORTUNE THURSDAY',
      date: history[0].date,
      matches: [],
      missedOpportunities: [],
      scoreDivergence: [],
      timestamp: fixedIso,
      isBlackSwan: false,
      suspicionScore: 35,
      proposedAdjustments: [],
    };

    const session = await generateLearningSession(normalReport, history);
    expect(session.timestamp).toBe(new Date(fixedIso).getTime());
    expect(session.adjustments?.length).toBeGreaterThan(0);
    (session.adjustments || []).forEach((adj) => {
      if (adj.oldWeight > 0) {
        expect(adj.newWeight).toBeCloseTo(adj.oldWeight, 8);
      } else {
        expect(adj.newWeight).toBe(0);
      }
    });

    const poisonedSession = {
      ...session,
      adjustments: [
        { algo: AlgoKey.FREQUENCY, oldWeight: 0.1, newWeight: Number.NaN, reason: 'poison' },
        { algo: AlgoKey.GAPS, oldWeight: 0.1, newWeight: Number.POSITIVE_INFINITY, reason: 'poison' },
      ],
    };
    const baseW = { ...getDefaultWeights(), [AlgoKey.MACHINE_TRANSFER]: 0 };
    const safeOut = await applyBridgeForensicAdjustments(poisonedSession, baseW, true, undefined, history);
    expect(Object.values(safeOut).every((v) => Number.isFinite(v))).toBe(true);
    expect(safeOut[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    expect(Object.values(safeOut).reduce((a, b) => a + b, 0)).toBeCloseTo(1.0, 6);
  });

  it('reportEngine & integrityEngine : IDs déterministes sans collision sur historiques distincts de même longueur', () => {
    const histA = makeHistory(20, 'NATIONAL', true, 1111);
    const histB = makeHistory(20, 'NATIONAL', true, 2222);
    const combo = [5, 15, 25, 35, 45];

    const repA1 = generateForensicReport(combo, histA);
    const repA2 = generateForensicReport(combo, histA);
    const repB = generateForensicReport(combo, histB);

    expect(repA1.id).toBe(repA2.id);
    expect(repA1.id).not.toBe(repB.id);

    const audA1 = analyzeForManipulation(combo, histA);
    const audA2 = analyzeForManipulation(combo, histA);
    const audB = analyzeForManipulation(combo, histB);

    expect(audA1.auditId).toBe(audA2.auditId);
    expect(audA1.auditId).not.toBe(audB.auditId);

    // calibrateAlgorithmicDNA : cohérence shannon_entropy en bits vs normalisé [0, 1]
    const wBase = getDefaultWeights();
    const rBits: ForensicReport = {
      id: 'h_bits',
      drawName: 'NATIONAL',
      date: '10/01/2026',
      matches: [],
      missedOpportunities: [],
      scoreDivergence: [],
      timestamp: '2026-01-10T10:00:00.000Z',
      shannon_entropy: 0.8 * Math.log2(90),
      proposedAdjustments: [{ algo: AlgoKey.SPECTRAL, proposedWeightChange: 0.25, reason: 'test' }],
    };
    const rNorm: ForensicReport = { ...rBits, id: 'h_norm', shannon_entropy: 0.8 };
    const outBits = calibrateAlgorithmicDNA(wBase, rBits);
    const outNorm = calibrateAlgorithmicDNA(wBase, rNorm);
    expect(outBits[AlgoKey.SPECTRAL]).toBeCloseTo(outNorm[AlgoKey.SPECTRAL], 8);
  });

  it('kalmanWeightsFilter : aucune résurrection des clés à zéro / retirées et clé de cache canonique', () => {
    const base = { ...getDefaultWeights(), [AlgoKey.MACHINE_TRANSFER]: 0 };
    RETIRED_ALGO_WEIGHT_KEYS.forEach((rk) => {
      base[rk] = 0;
    });

    const state = initializeKalmanState('fortune thursday', base);
    expect(state.drawName).toBe(normalizeDrawName('FORTUNE THURSDAY'));
    expect(state.stateVector[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    RETIRED_ALGO_WEIGHT_KEYS.forEach((rk) => {
      expect(state.stateVector[rk]).toBe(0);
    });

    const updated = updateWeightsWithKalmanFilter({
      drawName: 'FORTUNE THURSDAY',
      measuredWeights: base,
      history: makeHistory(15, 'FORTUNE THURSDAY', false, 606),
    });
    expect(updated.kalmanState.stepCount).toBe(1);
    expect(updated.updatedWeights[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    RETIRED_ALGO_WEIGHT_KEYS.forEach((rk) => {
      expect(updated.updatedWeights[rk] || 0).toBe(0);
    });
  });

  it('dnaGeneSequenceService : alias de casse, échelle driftScore non saturée et SYNERGY (Orthogonal)', () => {
    const history = makeHistory(20, 'FORTUNE THURSDAY', false, 808);
    const base = { ...getDefaultWeights(), [AlgoKey.MACHINE_TRANSFER]: 0 };

    const makeDriftReport = (driftScore: number): ForensicReport => ({
      id: `d_${driftScore}`,
      drawName: 'fortune thursday',
      date: history[0].date,
      matches: [],
      missedOpportunities: [],
      scoreDivergence: [],
      timestamp: '2026-01-20T18:00:00.000Z',
      algorithmicDrift: [{ algo: AlgoKey.SPECTRAL, driftScore, direction: 'underestimating' }],
      counterfactuals: [
        {
          algo: `${AlgoKey.FREQUENCY} + ${AlgoKey.SPATIAL}`,
          originalWeight: 0.2,
          optimalWeight: 0.3,
          potentialHits: 2,
          potentialNumbers: [5, 10],
          missedNumbers: [],
          improvement: 2,
          action: 'SYNERGY (Orthogonal)',
          description: 'orthogonal synergy',
          rankImprovement: 8,
        },
      ],
    });

    const lowDrift = synthesizeDnaGeneSequenceAndWeights({
      drawName: 'FORTUNE THURSDAY',
      history,
      currentWeights: base,
      forensicReports: [makeDriftReport(15)],
    });
    const highDrift = synthesizeDnaGeneSequenceAndWeights({
      drawName: 'FORTUNE THURSDAY',
      history,
      currentWeights: base,
      forensicReports: [makeDriftReport(85)],
    });

    const lowSpec = lowDrift.geneSequence.find((g) => g.key === AlgoKey.SPECTRAL)!;
    const highSpec = highDrift.geneSequence.find((g) => g.key === AlgoKey.SPECTRAL)!;

    expect(lowDrift.sourcesUsed.forensicReports).toBe(1);
    expect(lowDrift.epistaticCouplings.some((c) =>
      (c.geneA === AlgoKey.FREQUENCY && c.geneB === AlgoKey.SPATIAL) ||
      (c.geneA === AlgoKey.SPATIAL && c.geneB === AlgoKey.FREQUENCY),
    )).toBe(true);
    expect(highSpec.forensicComponent).toBeGreaterThan(lowSpec.forensicComponent);
    expect(lowDrift.optimizedWeights[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    RETIRED_ALGO_WEIGHT_KEYS.forEach((rk) => {
      expect(lowDrift.optimizedWeights[rk] || 0).toBe(0);
    });
  });
});

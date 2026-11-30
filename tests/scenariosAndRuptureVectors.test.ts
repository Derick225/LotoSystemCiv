import { describe, it, expect } from 'vitest';
import { computeConformalCandidateSet } from '../src/services/prediction/combinationGenerator';
import { generatePlatinumPredictionCore } from '../src/services/metaAnalystService';
import {
  generateProbabilisticScenarioMatrix,
  type ScenarioCoherenceCalibration,
} from '../src/services/prediction/predictionScenarios';
import { ScoredNumber } from '../src/services/prediction/scoringEngine';
import { AlgoKey } from '../src/shared/prediction.types';
import type { DrawResult, ScoreBreakdown } from '../src/types';

const buildRichHistory = (): DrawResult[] => [
  { id: 'h1', date: '2026-09-01', gagnants: [4, 17, 33, 58, 84], machine: [11, 22, 41, 66, 79], drawName: 'NATIONAL' },
  { id: 'h2', date: '2026-09-02', gagnants: [8, 25, 44, 62, 87], machine: [15, 31, 49, 72, 88], drawName: 'NATIONAL' },
  { id: 'h3', date: '2026-09-03', gagnants: [2, 19, 37, 51, 76], machine: [6, 28, 43, 60, 83], drawName: 'NATIONAL' },
  { id: 'h4', date: '2026-09-04', gagnants: [12, 29, 46, 68, 81], machine: [9, 24, 53, 74, 90], drawName: 'NATIONAL' },
  { id: 'h5', date: '2026-09-05', gagnants: [5, 21, 39, 54, 73], machine: [14, 35, 48, 65, 86], drawName: 'NATIONAL' },
  { id: 'h6', date: '2026-09-06', gagnants: [10, 27, 42, 63, 85], machine: [3, 18, 47, 69, 80], drawName: 'NATIONAL' },
  { id: 'h7', date: '2026-09-07', gagnants: [7, 23, 40, 59, 78], machine: [13, 32, 50, 71, 89], drawName: 'NATIONAL' },
  { id: 'h8', date: '2026-09-08', gagnants: [1, 16, 34, 57, 82], machine: [20, 38, 52, 67, 75], drawName: 'NATIONAL' },
  { id: 'h9', date: '2026-09-09', gagnants: [6, 26, 45, 64, 77], machine: [11, 30, 55, 70, 88], drawName: 'NATIONAL' },
  { id: 'h10', date: '2026-09-10', gagnants: [9, 24, 36, 61, 79], machine: [4, 29, 44, 68, 84], drawName: 'NATIONAL' },
  { id: 'h11', date: '2026-09-11', gagnants: [3, 18, 33, 56, 86], machine: [12, 25, 46, 62, 87], drawName: 'NATIONAL' },
  { id: 'h12', date: '2026-09-12', gagnants: [14, 31, 49, 72, 88], machine: [5, 21, 39, 54, 73], drawName: 'NATIONAL' },
];

describe('Vecteurs de Rupture Marginale — Conformal MMR & Multi-Criteria Telemetry', () => {
  it('privilégie les candidats à forte rupture de cycle, orthogonalité et lift conditionnel avec diversité MMR déterministe', () => {
    const selectedTicket = [10, 20, 30, 40, 50];
    const breakdownsMap = new Map<number, ScoreBreakdown>();
    const gapsMap = new Int32Array(91);
    const affinityMap: Float32Array[] = Array.from({ length: 91 }, () => new Float32Array(91));
    const hawkesMap: Record<number, number> = {};

    const scores: ScoredNumber[] = [];
    for (let n = 1; n <= 90; n++) {
      // Profil de base très proche du ticket pour les multiples de 10 (clones)
      const isCloneProfile = n <= 55;
      const bd: ScoreBreakdown = {
        [AlgoKey.FREQUENCY]: isCloneProfile ? 80 : 35,
        [AlgoKey.MARKOV]: isCloneProfile ? 75 : 40,
        [AlgoKey.GAPS]: n === 67 || n === 78 ? 92 : 45,
        [AlgoKey.TEMPORAL]: n === 67 || n === 83 ? 85 : 30,
      } as ScoreBreakdown;
      breakdownsMap.set(n, bd);

      gapsMap[n] = n === 67 ? 38 : n === 78 ? 32 : 8;
      if (n === 67 || n === 78 || n === 83) {
        hawkesMap[n] = 35;
        for (const t of selectedTicket) {
          affinityMap[n][t] = 0.24; // Fort lift vs P0=5/90≈0.0556
        }
      } else {
        for (const t of selectedTicket) {
          affinityMap[n][t] = 0.055;
        }
      }

      // Clones proches du ticket [10,20,30,40,50] dominent les rangs 1..15, tandis que 67 et 78 sont dans l'horizon conforme [16..28]
      const baseScore =
        n <= 25
          ? 88 - n * 0.3
          : n === 67
            ? 79.5
            : n === 78
              ? 79.2
              : Math.max(20, 78 - Math.abs(n - 50) * 0.5);

      scores.push({
        num: n,
        score: baseScore,
        breakdown: bd,
        explainability: {
          topologicalTension: n === 67 || n === 78 ? 0.9 : 0.05,
        } as any,
      });
    }

    const sorted = [...scores].sort((a, b) => b.score - a.score);
    const resA = computeConformalCandidateSet(sorted, selectedTicket, 0.72, 0.42, 40, {
      affinityMap,
      gapsMap,
      hawkesMap,
      breakdownsMap,
    });
    const resB = computeConformalCandidateSet(sorted, selectedTicket, 0.72, 0.42, 40, {
      affinityMap,
      gapsMap,
      hawkesMap,
      breakdownsMap,
    });

    // Déterminisme strict
    expect(resA.candidates).toEqual(resB.candidates);
    expect(resA.candidateDetails).toEqual(resB.candidateDetails);

    // Contrats conformes respectés
    expect(resA.candidates.length).toBe(resA.conformalPoolSize);
    expect(resA.candidates.length).toBeGreaterThanOrEqual(8);
    expect(resA.candidates.length).toBeLessThanOrEqual(15);
    expect(resA.candidateDetails.length).toBe(resA.candidates.length);

    // Les véritables vecteurs de rupture (67, 78) remontent malgré un score brut légèrement inférieur au bloc [20..50]
    expect(resA.candidates).toContain(67);
    expect(resA.candidates).toContain(78);

    // Télémétrie complète et bornée
    for (const detail of resA.candidateDetails) {
      expect(detail.ruptureScore).toBeGreaterThanOrEqual(1);
      expect(detail.ruptureScore).toBeLessThanOrEqual(99);
      expect(detail.orthogonalityPct).toBeGreaterThanOrEqual(0);
      expect(detail.orthogonalityPct).toBeLessThanOrEqual(100);
      expect(detail.gapBreakoutPct).toBeGreaterThanOrEqual(0);
      expect(detail.gapBreakoutPct).toBeLessThanOrEqual(100);
      expect(detail.cooccurrenceLift).toBeGreaterThan(0);
    }

    expect(resA.meta.decadeCoverageCount).toBeGreaterThanOrEqual(6);
    expect(resA.meta.avgOrthogonalityPct).toBeGreaterThan(0);
  });
});

describe('Platinum Multi-Scénarios — Phase Orbitale, Zeta non saturé, Diversité Portefeuille', () => {
  it('répond continûment à phaseFrequency sur Beta Flow et expose les métriques stratégiques sur les 6 scénarios', async () => {
    const history = buildRichHistory();

    const lowPhase = await generatePlatinumPredictionCore('NATIONAL', history, {}, {
      regimePivot: 0.8,
      forensicGain: 1.0,
      phaseFrequency: 0.4,
      shannonEntropyFilter: false,
    });
    const highPhase = await generatePlatinumPredictionCore('NATIONAL', history, {}, {
      regimePivot: 0.8,
      forensicGain: 1.0,
      phaseFrequency: 1.9,
      shannonEntropyFilter: false,
    });

    const betaLow = lowPhase.scenarios.find((s) => s.id === 'beta')!;
    const betaHigh = highPhase.scenarios.find((s) => s.id === 'beta')!;
    expect(betaLow).toBeDefined();
    expect(betaHigh).toBeDefined();

    // phaseFrequency doit modifier réellement Beta Flow (numéros ou densité relative)
    const changed =
      betaLow.relativeIndex !== betaHigh.relativeIndex ||
      JSON.stringify(betaLow.numbers) !== JSON.stringify(betaHigh.numbers);
    expect(changed).toBe(true);

    // Tous les 6 scénarios doivent porter regimeFit, portfolioDiversityPct, strategyLiftHint
    for (const sc of highPhase.scenarios) {
      expect(sc.numbers).toHaveLength(5);
      expect(new Set(sc.numbers).size).toBe(5);
      expect(typeof sc.regimeFit).toBe('number');
      expect(sc.regimeFit!).toBeGreaterThanOrEqual(1);
      expect(sc.regimeFit!).toBeLessThanOrEqual(99);
      expect(typeof sc.portfolioDiversityPct).toBe('number');
      expect(sc.portfolioDiversityPct!).toBeGreaterThanOrEqual(0);
      expect(sc.portfolioDiversityPct!).toBeLessThanOrEqual(100);
      expect(typeof sc.strategyLiftHint).toBe('string');
      expect(sc.strategyLiftHint!.length).toBeGreaterThan(5);
    }

    // Couverture portefeuille non-dégénérée (> 10 boules distinctes sur les 6 tickets de 5)
    const uniqueBalls = new Set(highPhase.scenarios.flatMap((s) => s.numbers));
    expect(uniqueBalls.size).toBeGreaterThan(10);
  });

  it('génère des scénarios différenciés dans generateProbabilisticScenarioMatrix sans effondrer DEFENSIVE ou RECURRENT', () => {
    const universe: ScoredNumber[] = [];
    for (let n = 1; n <= 90; n++) {
      // Top scores sur 80..90 mais tension / hawkes concentrés différemment
      const baseScore = n <= 80 ? 30 + (n % 25) * 1.5 : 82 + (n - 80);
      universe.push({
        num: n,
        score: baseScore,
        breakdown: {
          [AlgoKey.FREQUENCY]: n % 2 === 0 ? 75 : 40,
          [AlgoKey.MARKOV]: n % 3 === 0 ? 80 : 45,
          [AlgoKey.BAYES]: n < 50 ? 70 : 50,
          [AlgoKey.GAPS]: n % 5 === 0 ? 85 : 35,
          [AlgoKey.TEMPORAL]: n >= 20 && n <= 45 ? 90 : 25,
          [AlgoKey.MOMENTUM]: n >= 60 && n <= 75 ? 88 : 30,
        } as ScoreBreakdown,
        explainability: {
          topologicalTension: n >= 60 && n <= 72 ? 1.8 : 0.1,
        } as any,
      });
    }

    const selection = [86, 87, 88, 89, 90];
    const explainabilityRecord: Record<number, any> = {};
    for (const s of universe) {
      explainabilityRecord[s.num] = s.explainability;
    }

    const cal: ScenarioCoherenceCalibration = {
      plattSlope: 1.4,
      plattIntercept: -0.3,
      boostingMultiplier: 1.05,
      cyclicModulator: 0.98,
      shrinkageMultiplier: 1.0,
    };

    const scenarios = generateProbabilisticScenarioMatrix({
      selection,
      denoisedScores: universe,
      explainabilityRecord,
      primaryCoherence: 62,
      drawName: 'NATIONAL',
      calibration: cal,
      dnaSieveMetrics: { dominantAlgos: ['frequency', 'markov'], dnaConcordanceMean: 74 },
    });

    expect(scenarios).toHaveLength(5);
    const balanced = scenarios.find((s) => s.riskProfile === 'BALANCED')!;
    const defensive = scenarios.find((s) => s.riskProfile === 'DEFENSIVE')!;
    const aggressive = scenarios.find((s) => s.riskProfile === 'AGGRESSIVE')!;
    const recurrent = scenarios.find((s) => s.riskProfile === 'RECURRENT')!;

    expect(defensive.ticket).not.toEqual(balanced.ticket);
    expect(aggressive.ticket).not.toEqual(balanced.ticket);
    expect(recurrent.ticket).not.toEqual(balanced.ticket);

    // Sans calibration, coherenceScore doit rester strictement null
    const uncalibrated = generateProbabilisticScenarioMatrix({
      selection,
      denoisedScores: universe,
      explainabilityRecord,
      primaryCoherence: null,
      drawName: 'NATIONAL',
    });
    for (const sc of uncalibrated) {
      expect(sc.coherenceScore).toBeNull();
    }
  });
});

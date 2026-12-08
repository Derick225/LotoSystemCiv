import { describe, it, expect, beforeEach } from 'vitest';
import { computeMarkowitzKellyPortfolio, RESPONSIBLE_GAMING_NOTICE } from '../src/services/prediction/markowitzKellyPortfolioService';
import {
  performPlatinumAudit,
  generatePlatinumPredictionCore,
  evaluatePlatinumWalkForward,
  autoCalibratePlatinumOptions,
  DEFAULT_PLATINUM_OPTIONS,
  savePlatinumCalibration,
  loadPlatinumCalibration,
} from '../src/services/metaAnalystService';
import { useNexusStore } from '../src/store/useNexusStore';
import { runDeterministicInertiaBacktest, DEFAULT_INERTIA_CALIBRATION } from '../src/services/prediction/systemInertiaEngine';
import { PlatinumScenario, DrawResult, Prediction } from '../src/types';

// Helper to generate i.i.d. random uniform lottery draws
function generateIidHistory(count: number, seed = 12345): DrawResult[] {
  let s = seed;
  const lcg = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };

  const history: DrawResult[] = [];
  for (let d = 0; d < count; d++) {
    const nums: number[] = [];
    while (nums.length < 5) {
      const n = Math.floor(lcg() * 90) + 1;
      if (!nums.includes(n)) nums.push(n);
    }
    nums.sort((a, b) => a - b);
    history.push({
      id: `iid-draw-${d + 1}`,
      drawName: 'NATIONAL',
      date: `2026-01-${String((d % 28) + 1).padStart(2, '0')}`,
      gagnants: nums,
      machine: [],
    });
  }
  return history;
}

describe('Audit des 5 Sous-Onglets de l\'Oracle — Validation sur Bruit i.i.d.', () => {
  const mockScenarios: PlatinumScenario[] = [
    { id: 'scen-1', name: 'Scénario 1', description: 'Test 1', numbers: [10, 20, 30, 40, 50], relativeIndex: 75, risk: 'LOW', color: '#10b981' },
    { id: 'scen-2', name: 'Scénario 2', description: 'Test 2', numbers: [11, 21, 31, 41, 51], relativeIndex: 65, risk: 'LOW', color: '#6366f1' },
    { id: 'scen-3', name: 'Scénario 3', description: 'Test 3', numbers: [12, 22, 32, 42, 52], relativeIndex: 60, risk: 'MEDIUM', color: '#f59e0b' },
    { id: 'scen-4', name: 'Scénario 4', description: 'Test 4', numbers: [13, 23, 33, 43, 53], relativeIndex: 55, risk: 'MEDIUM', color: '#f43f5e' },
    { id: 'scen-5', name: 'Scénario 5', description: 'Test 5', numbers: [14, 24, 34, 44, 54], relativeIndex: 50, risk: 'HIGH', color: '#8b5cf6' },
    { id: 'scen-6', name: 'Scénario 6', description: 'Test 6', numbers: [15, 25, 35, 45, 55], relativeIndex: 45, risk: 'HIGH', color: '#06b6d4' },
  ];

  describe('1. Génération & Méta-Analyste (Platinum) — Invariance E[R] <= 0 et Règle de Kelly', () => {
    it('sur bruit pur (sans avantage hors-échantillon, λ=0), le critère de Kelly est strictement 0 FCFA', () => {
      const report = computeMarkowitzKellyPortfolio({
        scenarios: mockScenarios,
        totalBankroll: 50000,
        unitBet: 200,
      });

      // ZÉRO AVANTAGE FABRIQUÉ
      expect(report.hasProvenEdge).toBe(false);
      expect(report.portfolioExpectedReturn).toBeLessThanOrEqual(0);
      expect(report.globalKellyLeverage).toBe(0.0);
      expect(report.totalBudgetDistributed).toBe(0);

      // Toutes les allocations ont un budget de 0
      report.allocations.forEach(alloc => {
        expect(alloc.allocatedBudget).toBe(0);
        expect(alloc.rawKellyFraction).toBe(0);
        expect(alloc.expectedReturn).toBeLessThanOrEqual(0);
      });

      // Les poids Markowitz restent une pondération continue valide sur le simplexe
      const sumWeights = report.allocations.reduce((acc, a) => acc + a.markowitzWeight, 0);
      expect(sumWeights).toBeCloseTo(1.0, 3);

      // Avertissement de jeu responsable inclus
      expect(report.responsibleGamingNotice).toBe(RESPONSIBLE_GAMING_NOTICE);
    });

    it('calibre honnêtement l\'audit Platinum : 1 hit n\'est PAS déclaré comme succès ou signal', () => {
      const mockResult = { scenarios: mockScenarios } as any;

      // 1 hit attendu au hasard à 82.6% across 6 tickets
      const auditSingleHit = performPlatinumAudit(mockResult, {
        id: 'draw-1',
        drawName: 'NATIONAL',
        date: '2026-01-01',
        gagnants: [10, 80, 81, 82, 83],
      } as DrawResult);
      expect(auditSingleHit.bestScore).toBe(1);
      expect(auditSingleHit.syncScore).toBe(20);
      expect(auditSingleHit.verdict).toContain('Bruit de Fond Indiscernable');

      // 0 hit
      const auditZeroHit = performPlatinumAudit(mockResult, {
        id: 'draw-2',
        drawName: 'NATIONAL',
        date: '2026-01-02',
        gagnants: [1, 2, 3, 4, 5],
      } as DrawResult);
      expect(auditZeroHit.bestScore).toBe(0);
      expect(auditZeroHit.syncScore).toBe(0);
      expect(auditZeroHit.verdict).toContain('Divergence Complète');

      // 2 hits (~13.3% sur 6 grilles sous hasard pur — pas d'alignement supérieur revendiqué)
      const auditTwoHits = performPlatinumAudit(mockResult, {
        id: 'draw-2h',
        drawName: 'NATIONAL',
        date: '2026-01-02',
        gagnants: [10, 20, 80, 81, 82],
      } as DrawResult);
      expect(auditTwoHits.bestScore).toBe(2);
      expect(auditTwoHits.verdict).toContain('Coïncidence Non Significative');

      // 3 hits (statistiquement significatif, p < 0.01)
      const auditThreeHits = performPlatinumAudit(mockResult, {
        id: 'draw-3',
        drawName: 'NATIONAL',
        date: '2026-01-03',
        gagnants: [10, 20, 30, 80, 81],
      } as DrawResult);
      expect(auditThreeHits.bestScore).toBe(3);
      expect(auditThreeHits.syncScore).toBe(60);
      expect(auditThreeHits.verdict).toContain('Succès Majeur');
    });

    it('generatePlatinumPredictionCore produit des identifiants déterministes sans Date.now() et 6 scénarios ordonnés', async () => {
      const dummyHistory = generateIidHistory(20);

      const res1 = await generatePlatinumPredictionCore('NATIONAL', dummyHistory);
      const res2 = await generatePlatinumPredictionCore('NATIONAL', dummyHistory);

      expect(res1.id).toBe(res2.id);
      expect(res1.id).toMatch(/^platinum_pred_/);
      expect(res1.id).not.toContain('NaN');
      expect(res1.scenarios.length).toBe(6);
      expect(res1.scenarios[0].numbers).toEqual(res2.scenarios[0].numbers);
    });

    it('Epsilon Forensic isole strictement les rapports au tirage actif et ignore les near-misses ±1', async () => {
      const dummyHistory = generateIidHistory(20);

      const baseline = await generatePlatinumPredictionCore(
        'NATIONAL',
        dummyHistory,
        undefined,
        null,
        null,
        undefined,
        undefined,
        20,
        false,
        []
      );

      const pollutedReports = [
        // Rapport étranger (ESPOIR) à ignorer complètement
        {
          id: 'foreign-espoir',
          drawName: 'ESPOIR',
          date: '2026-01-19',
          matches: [],
          missedOpportunities: [{ number: 77, algo: 'frequency', score: 90 } as any],
          scoreDivergence: [],
          proposedAdjustments: [{ algo: 'frequency', proposedWeightChange: 0.4, reason: 'foreign' }],
        },
        // Rapport NATIONAL contenant uniquement des near-misses ±1 sans dérive génomique
        {
          id: 'nat-nearmiss',
          drawName: 'NATIONAL',
          date: '2026-01-20',
          matches: [],
          missedOpportunities: [{ number: 88, algo: 'bayes', score: 85 } as any],
          nearMisses: [{ predicted: 41, actual: 42, distance: 1 }],
          scoreDivergence: [],
        },
      ] as any;

      const withPolluted = await generatePlatinumPredictionCore(
        'NATIONAL',
        dummyHistory,
        undefined,
        null,
        null,
        undefined,
        undefined,
        20,
        false,
        pollutedReports
      );

      const epsBase = baseline.scenarios.find(s => s.id === 'epsilon');
      const epsPolluted = withPolluted.scenarios.find(s => s.id === 'epsilon');
      expect(epsBase?.numbers).toEqual(epsPolluted?.numbers);
    });
  });

  describe('2. Synthèse Stratégique & Store Nexus — Connexion de la Posture aux Paramètres d\'Inférence', () => {
    it('connecte la sélection de posture aux paramètres réels (forcedOutsiderCount) et les persiste', () => {
      const store = useNexusStore.getState();

      // Posture Safe -> 0 outsider forcé (aversion stricte au risque)
      store.setStrategicPosture('safe');
      expect(useNexusStore.getState().activeStrategicPosture).toBe('safe');
      expect(useNexusStore.getState().forcedOutsiderCount).toBe(0);

      // Posture Balance -> 1 outsider forcé
      store.setStrategicPosture('balance');
      expect(useNexusStore.getState().activeStrategicPosture).toBe('balance');
      expect(useNexusStore.getState().forcedOutsiderCount).toBe(1);

      // Posture Growth -> 2 outsiders forcés (recherche de singularités)
      store.setStrategicPosture('growth');
      expect(useNexusStore.getState().activeStrategicPosture).toBe('growth');
      expect(useNexusStore.getState().forcedOutsiderCount).toBe(2);
    });
  });

  describe('3. Optimiseur d\'Inertie — Fenêtre Élargie, Split In-Sample/Holdout et Correction de Bonferroni', () => {
    it('exécute le rétro-audit sur une fenêtre causale stricte avec partitionnement in-sample/holdout', async () => {
      const history = generateIidHistory(35);
      const result = await runDeterministicInertiaBacktest(
        history,
        'NATIONAL',
        DEFAULT_INERTIA_CALIBRATION,
        0.5,
        25
      );

      // Fenêtre élargie au-delà des 10 trials initiaux (jusqu'à 25)
      expect(result.trials).toBeGreaterThanOrEqual(12);
      expect(result.trials).toBeLessThanOrEqual(25);

      // Split in-sample vs holdout présent
      expect(result.holdoutTrials).toBeDefined();
      expect(result.holdoutTrials).toBeGreaterThan(0);

      // Correction de multiplicité de Bonferroni sur la p-value
      if (result.successPValue !== null && result.bonferroniCorrectedPValue !== null) {
        expect(result.bonferroniCorrectedPValue).toBeGreaterThanOrEqual(result.successPValue);
        expect(result.bonferroniCorrectedPValue).toBeLessThanOrEqual(1.0);
      }
    });

  });

  describe('4. Platinum Multi-Scénarios — Structure, Matrice 6×6, Walk-Forward OOS & Auto-Calibration', () => {
    it('fournit consensusTop10, scenarioOverlapMatrix symétrique 6×6, structuralMetrics et appliedOptions', async () => {
      const dummyHistory = generateIidHistory(22, 98765);
      const res = await generatePlatinumPredictionCore(
        'NATIONAL',
        dummyHistory,
        undefined,
        { regimePivot: 0.82, forensicGain: 1.2, phaseFrequency: 1.3, shannonEntropyFilter: true },
        null,
        undefined,
        undefined,
        20,
        true,
        [],
        undefined,
        false,
        true,
        1
      );

      expect(res.consensusTop10?.length).toBe(10);
      expect(res.appliedOptions).toEqual({
        regimePivot: 0.82,
        forensicGain: 1.2,
        phaseFrequency: 1.3,
        shannonEntropyFilter: true,
        temporalDepth: 20,
        useSpatioTemporalHawkes: true,
        isForensicOptimized: false,
        adversarialMode: true,
        forcedOutsiderCount: 1,
      });

      const mat = res.scenarioOverlapMatrix!;
      expect(mat.ids.length).toBe(6);
      for (let i = 0; i < 6; i++) {
        expect(mat.sharedCounts[i][i]).toBe(5);
        expect(mat.jaccardPct[i][i]).toBe(100);
        for (let j = 0; j < 6; j++) {
          expect(mat.sharedCounts[i][j]).toBe(mat.sharedCounts[j][i]);
          expect(mat.jaccardPct[i][j]).toBe(mat.jaccardPct[j][i]);
        }
      }

      res.scenarios.forEach((s) => {
        expect(s.structuralMetrics).toBeDefined();
        expect(s.structuralMetrics!.evenCount + s.structuralMetrics!.oddCount).toBe(5);
        expect(s.structuralMetrics!.sum).toBe(s.numbers.reduce((a, b) => a + b, 0));
      });
    });

    it('evaluatePlatinumWalkForward garantit zéro fuite temporelle et calcule un score Brier borné', async () => {
      const baseHistory = generateIidHistory(24, 54321);
      const eval1 = await evaluatePlatinumWalkForward({
        drawName: 'NATIONAL',
        history: baseHistory,
        userOptions: DEFAULT_PLATINUM_OPTIONS,
        steps: 4,
      });
      const eval2 = await evaluatePlatinumWalkForward({
        drawName: 'NATIONAL',
        history: baseHistory,
        userOptions: DEFAULT_PLATINUM_OPTIONS,
        steps: 4,
      });

      // Déterminisme strict
      expect(eval1.brierScore).toBe(eval2.brierScore);
      expect(eval1.details).toEqual(eval2.details);
      expect(eval1.trials).toBe(4);
      expect(eval1.brierScore).toBeGreaterThan(0);
      expect(eval1.brierScore).toBeLessThan(1);

      // Perturbation stricte du tirage le plus récent t=0 : ne doit PAS fuir dans les pas 1..3
      const perturbed = baseHistory.map((d, idx) =>
        idx === 0 ? { ...d, gagnants: [1, 2, 3, 4, 5] } : d
      );
      const evalPerturbed = await evaluatePlatinumWalkForward({
        drawName: 'NATIONAL',
        history: perturbed,
        userOptions: DEFAULT_PLATINUM_OPTIONS,
        steps: 4,
      });
      expect(evalPerturbed.details.slice(0, 3)).toEqual(eval1.details.slice(0, 3));
    });

    it('autoCalibratePlatinumOptions classe les profils OOS de manière déterministe', async () => {
      const history = generateIidHistory(22, 19283);
      const report = await autoCalibratePlatinumOptions({
        drawName: 'NATIONAL',
        history,
        currentOptions: DEFAULT_PLATINUM_OPTIONS,
        folds: 3,
      });

      expect(report.foldsEvaluated).toBe(3);
      expect(report.candidates.length).toBeGreaterThanOrEqual(4);
      expect(report.bestCandidate.objectiveScore).toBeGreaterThanOrEqual(
        report.candidates[report.candidates.length - 1].objectiveScore
      );

      savePlatinumCalibration('NATIONAL', report.bestCandidate.options);
      const reloaded = loadPlatinumCalibration('NATIONAL');
      expect(reloaded).toEqual(report.bestCandidate.options);
    });
  });
});

import { describe, it, expect } from 'vitest';
import { runCounterfactualSimulation } from '../src/services/forensic/counterfactualEngine';
import { performForensicAnalysis } from '../src/services/forensic/autopsyEngine';
import { computeClosedLoopAutopsyHpc } from '../src/services/wasm/simulationAutopsyBridge';
import {
  DEFAULT_HYPERPARAMETERS,
  getTunedHyperparameters,
  tunePredictiveHyperparameters,
} from '../src/services/prediction/hyperParameterTuner';
import { applyOnlineLearningCore } from '../src/services/training/trainingLoop';
import { applyPredictionDnaSieve, type PredictionRuntimeContext } from '../src/services/prediction/predictionOrchestrator';
import {
  calculateDnaSieveWeights,
  calculateCrossMonthResonance,
  getCrossMonthResonanceAnalysis,
} from '../src/services/temporalAnalysisService';
import { calculateFusion } from '../src/services/fusionService';
import { globalCache, CACHE_TTL } from '../src/services/cache/CacheService';
import { runDecisionForest } from '../src/services/decisionTreeService';
import { runNeuralSelfOptimization } from '../src/services/prediction/neuralSelfOptimizationService';
import {
  synthesizeDnaGeneSequenceAndWeights,
  evaluateDnaGeneSequencerWalkForward,
} from '../src/services/prediction/dnaGeneSequenceService';
import type { ScoredNumber } from '../src/services/prediction/scoringEngine';
import { AlgoKey, DEFAULT_ALGO_WEIGHTS } from '../src/shared/prediction.types';
import type { AlgoWeights, DrawResult, ScoreBreakdown } from '../src/types';

const makeDeterministicHistory = (drawName: string, count: number): DrawResult[] => {
  let seed = 20261128;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const draws: DrawResult[] = [];
  for (let i = 0; i < count; i++) {
    const picked = new Set<number>();
    while (picked.size < 5) {
      picked.add(1 + Math.floor(nextRand() * 90));
    }
    const day = 28 - (i % 28);
    const month = 1 + Math.floor(i / 28);
    draws.push({
      id: `${drawName}-${i}`,
      drawName,
      date: `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/2026`,
      gagnants: Array.from(picked).sort((a, b) => a - b),
    });
  }
  return draws;
};

describe('Audit Remediation Round 3 — Invariance Contrefactuelle, Fallback WASM, Tuner & TrainingLoop', () => {
  describe('1. counterfactualEngine : invariance par permutation et absence de biais near-miss', () => {
    it('produit exactement la même perte marginale sous permutation des étiquettes [1..90]', () => {
      const breakdown: Record<number, ScoreBreakdown> = {};
      for (let i = 1; i <= 90; i++) {
        breakdown[i] = {
          [AlgoKey.FREQUENCY]: ((i * 17) % 83) + 10,
          [AlgoKey.GAP_TREND]: ((i * 29) % 79) + 15,
          [AlgoKey.BAYES]: ((i * 11) % 71) + 20,
        } as unknown as ScoreBreakdown;
      }

      const winnersA = [4, 19, 37, 62, 81];
      const perm = (n: number) => 91 - n;
      const permutedBreakdown: Record<number, ScoreBreakdown> = {};
      for (let i = 1; i <= 90; i++) {
        permutedBreakdown[perm(i)] = { ...breakdown[i] };
      }
      const winnersB = winnersA.map(perm);

      const simA = runCounterfactualSimulation(DEFAULT_ALGO_WEIGHTS, breakdown, winnersA);
      const simB = runCounterfactualSimulation(DEFAULT_ALGO_WEIGHTS, permutedBreakdown, winnersB);

      expect(simA.baselineLoss).toBeCloseTo(simB.baselineLoss, 10);
      expect(simA.baselineWassersteinLoss).toBeCloseTo(simB.baselineWassersteinLoss!, 10);
    });

    it('n’accorde aucun avantage aux near-misses (±1) lorsque les profils de scores sont équivalents', () => {
      // Tous les non-gagnants ont exactement le même score : un prédit à +1 d'un gagnant
      // doit produire exactement la même perte que n'importe quel autre non-gagnant.
      const buildUniformBreakdown = (highNums: number[]): Record<number, ScoreBreakdown> => {
        const set = new Set(highNums);
        const bd: Record<number, ScoreBreakdown> = {};
        for (let i = 1; i <= 90; i++) {
          const val = set.has(i) ? 80 : 20;
          bd[i] = {
            [AlgoKey.FREQUENCY]: val,
            [AlgoKey.BAYES]: val,
          } as unknown as ScoreBreakdown;
        }
        return bd;
      };

      const winners = [10, 20, 30, 40, 50];
      const nearMissBreakdown = buildUniformBreakdown([11, 21, 31, 41, 51]);
      const distantBreakdown = buildUniformBreakdown([5, 15, 65, 75, 85]);

      const nearRes = runCounterfactualSimulation(DEFAULT_ALGO_WEIGHTS, nearMissBreakdown, winners);
      const distRes = runCounterfactualSimulation(DEFAULT_ALGO_WEIGHTS, distantBreakdown, winners);

      expect(nearRes.baselineLoss).toBeCloseTo(distRes.baselineLoss, 10);
      expect(nearRes.baselineWassersteinLoss).toBeCloseTo(distRes.baselineWassersteinLoss!, 10);
    });
  });

  describe('2. autopsyEngine : divergenceMetric & failureMode sans inflation near-miss', () => {
    it('maintient divergenceMetric=100 et ignore les near-misses dans modelMissScore sur 0/5 exacts', async () => {
      const history = makeDeterministicHistory('MONDAY SPECIAL', 25);
      const winners = [10, 20, 30, 40, 50];
      const nearMissPreds = [11, 21, 31, 41, 51];

      const bd: Record<number, ScoreBreakdown> = {};
      for (let i = 1; i <= 90; i++) {
        bd[i] = { [AlgoKey.FREQUENCY]: 50, [AlgoKey.BAYES]: 50 } as unknown as ScoreBreakdown;
      }

      const report = await performForensicAnalysis(
        'MONDAY SPECIAL',
        history[0].date,
        nearMissPreds,
        winners,
        bd,
        'pred-nm-test',
        history[0].id,
        true,
        history
      );

      expect(report.nearMisses?.length ?? 0).toBe(5);
      expect(report.divergenceMetric).toBe(100);
      expect(report.failureMode).not.toBe('structuralmisalignment');
    });
  });

  describe('3. simulationAutopsyBridge : cohérence du fallback TypeScript', () => {
    it('maintient un simplexe normalisé et ne biaise pas divergenceMetric avec les near-misses', () => {
      const contribs = new Float64Array(4 * 90);
      for (let n = 1; n <= 90; n++) {
        contribs[(n - 1) * 4 + 0] = n === 10 ? 2.0 : 0.1;
        contribs[(n - 1) * 4 + 1] = -0.2;
        contribs[(n - 1) * 4 + 2] = 0.0;
        contribs[(n - 1) * 4 + 3] = 0.0;
      }

      const res = computeClosedLoopAutopsyHpc({
        predictedNumbers: [11, 21, 31, 41, 51],
        actualWinners: [10, 20, 30, 40, 50],
        currentWeights: [0.25, 0.25, 0.25, 0.25],
        algoContributionsFlat: contribs,
        numAlgos: 4,
        historyDepth: 40,
      });

      expect(res.exactHits).toBe(0);
      expect(res.nearMisses).toBe(5);
      const sumW = Array.from(res.updatedWeights).reduce((s, w) => s + w, 0);
      expect(sumW).toBeCloseTo(1.0, 6);
      // Divergence = 100% quand 0 hits exacts (aucun rabais pour near-misses)
      expect(res.divergenceMetric).toBeCloseTo(100, 1);
    });
  });

  describe('4. hyperParameterTuner : split chronologique et rollback hors-échantillon', () => {
    it('rejette et rollback aux paramètres par défaut sur historique i.i.d. sans gain OOS réel', async () => {
      const drawName = 'TUNER_OOS_GUARD_TEST';
      const history = makeDeterministicHistory(drawName, 26);

      const res = await tunePredictiveHyperparameters(drawName, history, DEFAULT_ALGO_WEIGHTS, false);

      expect(res.validationLossBaseline).toBeTypeOf('number');
      expect(res.validationLossTuned).toBeTypeOf('number');
      if (!res.applied) {
        expect(res.accuracyGain).toBe(0);
        expect(res.tunedParams).toEqual(DEFAULT_HYPERPARAMETERS);
        const persisted = await getTunedHyperparameters(drawName);
        expect(persisted).toEqual(DEFAULT_HYPERPARAMETERS);
      } else {
        expect(res.validationLossTuned!).toBeLessThan(res.validationLossBaseline! - 1e-4);
      }
    });
  });

  describe('5. trainingLoop : applyOnlineLearningCore déterministe sans nombres magiques', () => {
    it('est 100% déterministe et produit un simplexe valide', async () => {
      const drawName = 'MONDAY SPECIAL';
      const history = makeDeterministicHistory(drawName, 24);
      const w1 = await applyOnlineLearningCore(drawName, history, DEFAULT_ALGO_WEIGHTS, 24, 0.25);
      const w2 = await applyOnlineLearningCore(drawName, history, DEFAULT_ALGO_WEIGHTS, 24, 0.25);

      expect(w1).toEqual(w2);
      const sum = Object.values(w1).reduce((s, v) => s + (Number.isFinite(v) ? v : 0), 0);
      expect(sum).toBeCloseTo(1.0, 5);
    });
  });

  describe('6. Mode gènes purs : DnaSieve en lecture seule (zéro distorsion post-hoc)', () => {
    it('applyPredictionDnaSieve préserve exactement les scores et classements tout en exposant la télémétrie ADN', () => {
      const drawName = 'NATIONAL';
      const history = makeDeterministicHistory(drawName, 24);
      const context: PredictionRuntimeContext = {
        drawName,
        rawHistory: history,
        history,
        temporalDepth: 24,
        validTemporalDepth: 24,
        skipTraining: true,
        adversarialMode: false,
        isForensicOptimized: false,
        useSpatioTemporalHawkes: false,
        contentHash: 'test-pure-gene-hash',
      };

      const inputScores: ScoredNumber[] = Array.from({ length: 90 }, (_, idx) => {
        const num = idx + 1;
        return {
          num,
          score: 100 - num * 0.75 + ((num * 13) % 7) * 0.1,
          breakdown: {
            [AlgoKey.FREQUENCY]: 50,
            [AlgoKey.BAYES]: 50,
          } as unknown as ScoreBreakdown,
        };
      });

      const { sievedScores, dnaSieveMetrics } = applyPredictionDnaSieve(
        context,
        inputScores,
        DEFAULT_ALGO_WEIGHTS
      );

      expect(sievedScores.length).toBe(90);
      for (let i = 0; i < 90; i++) {
        expect(sievedScores[i].num).toBe(inputScores[i].num);
        expect(sievedScores[i].score).toBe(inputScores[i].score);
      }

      // Télémétrie toujours présente en lecture seule pour Radar Macro & NexusEngine
      expect(dnaSieveMetrics.dominantAlgos.length).toBeGreaterThan(0);
      expect(Object.keys(dnaSieveMetrics.multipliers).length).toBe(90);
      expect(Object.keys(dnaSieveMetrics.affinityPercent).length).toBe(90);
      expect(dnaSieveMetrics.macroFamilies.length).toBe(6);
    });

    it('calculateDnaSieveWeights ne fuit pas les numéros machine dans freq et n’a aucun biais spatial de bord', () => {
      // Historique plat/symétrique : chaque tirage a les mêmes gagnants [1, 45, 90, 20, 70]
      const baseHistory: DrawResult[] = Array.from({ length: 30 }, (_, i) => ({
        id: `nat-sym-${i}`,
        drawName: 'NATIONAL',
        date: `${String((i % 28) + 1).padStart(2, '0')}/0${1 + Math.floor(i / 28)}/2026`,
        gagnants: [1, 20, 45, 70, 90],
        machine: [2, 3, 4, 5, 6],
      }));

      const alteredMachineHistory: DrawResult[] = baseHistory.map((d) => ({
        ...d,
        machine: [81, 82, 83, 84, 85],
      }));

      // Lorsque MACHINE_TRANSFER vaut 0, changer d.machine ne doit pas fuir dans freq / multipliers
      const weightsNoMachine: AlgoWeights = {
        ...DEFAULT_ALGO_WEIGHTS,
        [AlgoKey.MACHINE_TRANSFER]: 0,
      };

      const repA = calculateDnaSieveWeights(baseHistory, weightsNoMachine, 'NATIONAL');
      const repB = calculateDnaSieveWeights(alteredMachineHistory, weightsNoMachine, 'NATIONAL');

      expect(repA.multipliers[2]).toBeCloseTo(repB.multipliers[2], 10);
      expect(repA.multipliers[85]).toBeCloseTo(repB.multipliers[85], 10);

      // Aucun biais de bord |n - 45.5| : 1, 45 et 90 ont exactement le même profil historique ici
      expect(repA.multipliers[1]).toBeCloseTo(repA.multipliers[45], 6);
      expect(repA.multipliers[90]).toBeCloseTo(repA.multipliers[45], 6);
    });

    it('runDecisionForest et getCrossMonthResonanceAnalysis fonctionnent sans amplification ADN post-hoc', async () => {
      const history = makeDeterministicHistory('NATIONAL', 45);

      const forestRes = await runDecisionForest(history, 'consensus', undefined, 'NATIONAL', DEFAULT_ALGO_WEIGHTS);
      expect(forestRes.votes.length).toBeGreaterThan(0);
      expect(forestRes.dnaSieveInfo?.active).toBe(false);
      expect(forestRes.dnaSieveInfo?.sieveIntensityPercent).toBe(0);
      for (const vote of forestRes.votes) {
        expect(vote.dnaMultiplier).toBe(1.0);
        expect(vote.isDnaBoosted).toBe(false);
        expect(vote.score).toBe(vote.rawScore);
      }

      const temporalRes = getCrossMonthResonanceAnalysis(history, 'NATIONAL', DEFAULT_ALGO_WEIGHTS);
      if (temporalRes.sourceMonthIndex !== -1) {
        expect(temporalRes.dnaSieveInfo.sieveIntensityPercent).toBe(0);
        for (const item of temporalRes.topNumbers) {
          expect(item.isDnaBoosted).toBe(false);
          expect(item.sieveDeltaPercent).toBe(0);
        }
      }
    });
  });

  describe('7. Isolation stricte au tirage choisi (seul Inter-tirage lit le réseau)', () => {
    it('calculateCrossMonthResonance et getCrossMonthResonanceAnalysis ignorent les tirages pairs du réseau en cache', () => {
      const natHistory = makeDeterministicHistory('NATIONAL', 45);
      const fridayHistory = makeDeterministicHistory('FRIDAY BONANZA', 45);
      const predKey = globalCache.generateKey('history', 'Friday Bonanza');

      // 1. Sans historique prédécesseur en cache
      globalCache.delete(predKey);
      const resWithoutPeer = calculateCrossMonthResonance(natHistory, 'NATIONAL', DEFAULT_ALGO_WEIGHTS);
      const analysisWithoutPeer = getCrossMonthResonanceAnalysis(natHistory, 'NATIONAL', DEFAULT_ALGO_WEIGHTS);

      // 2. Avec l'historique du prédécesseur (Friday Bonanza) dans le même réseau Hebdomadaire
      globalCache.set(predKey, fridayHistory, CACHE_TTL.LONG, 'Friday Bonanza');
      try {
        const resWithPeer = calculateCrossMonthResonance(natHistory, 'NATIONAL', DEFAULT_ALGO_WEIGHTS);
        const analysisWithPeer = getCrossMonthResonanceAnalysis(natHistory, 'NATIONAL', DEFAULT_ALGO_WEIGHTS);

        expect(Array.from(resWithPeer)).toEqual(Array.from(resWithoutPeer));
        expect(analysisWithPeer.topNumbers).toEqual(analysisWithoutPeer.topNumbers);
        expect(analysisWithPeer.interDrawInfo).toBeUndefined();
      } finally {
        globalCache.delete(predKey);
      }
    });

    it('runDecisionForest ignore les tirages pairs du réseau en cache même avec DEFAULT_ALGO_WEIGHTS', async () => {
      const natHistory = makeDeterministicHistory('NATIONAL', 45);
      const fridayHistory = makeDeterministicHistory('FRIDAY BONANZA', 45);
      const predKey = globalCache.generateKey('history', 'Friday Bonanza');

      globalCache.delete(predKey);
      const forestWithoutPeer = await runDecisionForest(natHistory, 'consensus', undefined, 'NATIONAL', DEFAULT_ALGO_WEIGHTS);

      globalCache.set(predKey, fridayHistory, CACHE_TTL.LONG, 'Friday Bonanza');
      try {
        const forestWithPeer = await runDecisionForest(natHistory, 'consensus', undefined, 'NATIONAL', DEFAULT_ALGO_WEIGHTS);
        expect(forestWithPeer.votes).toEqual(forestWithoutPeer.votes);
        expect(forestWithPeer.dnaSieveInfo).toEqual(forestWithoutPeer.dnaSieveInfo);
      } finally {
        globalCache.delete(predKey);
      }
    });

    it('calculateFusion purifie strictement rawHistory et ignore le cache réseau lorsque INTER_DRAW_RESONANCE=0', () => {
      const natHistory = makeDeterministicHistory('NATIONAL', 30);
      const fridayHistory = makeDeterministicHistory('FRIDAY BONANZA', 30);
      const predKey = globalCache.generateKey('history', 'Friday Bonanza');
      const weightsNoInterDraw: AlgoWeights = {
        ...DEFAULT_ALGO_WEIGHTS,
        [AlgoKey.INTER_DRAW_RESONANCE]: 0,
      };
      const spectral = Array.from({ length: 90 }, (_, idx) => ({
        number: idx + 1,
        energy: ((idx * 17) % 50) + 1,
      })) as any;

      globalCache.delete(predKey);
      const fusionPure = calculateFusion(
        natHistory,
        [],
        spectral,
        null,
        weightsNoInterDraw,
        { logic: 1, physics: 1, intuition: 1 },
        'map',
        'NATIONAL'
      );

      globalCache.set(predKey, fridayHistory, CACHE_TTL.LONG, 'Friday Bonanza');
      try {
        const fusionMixed = calculateFusion(
          [...natHistory, ...fridayHistory],
          [],
          spectral,
          null,
          weightsNoInterDraw,
          { logic: 1, physics: 1, intuition: 1 },
          'map',
          'NATIONAL'
        );

        expect(fusionMixed.finalTicket).toEqual(fusionPure.finalTicket);
        expect(fusionMixed.convergedNumbers).toEqual(fusionPure.convergedNumbers);
        expect(fusionMixed.sources).toEqual(fusionPure.sources);
      } finally {
        globalCache.delete(predKey);
      }
    });
  });

  describe('8. Améliorations Auto-Optimisation Neurale & EpiGenome-SQ', () => {
    it('neuralSelfOptimizationService utilise la Log-Loss 5/90 multi-labels, calcule Brier/p-value OOS et bloque le gate sous puissance insuffisante', () => {
      const history = makeDeterministicHistory('NATIONAL', 20);
      const res = runNeuralSelfOptimization('NATIONAL', history, DEFAULT_ALGO_WEIGHTS, {
        epochs: 8,
        batchDepth: 12,
      });

      expect(res.isValidationAvailable).toBe(true);
      expect(res.validationSampleCount).toBeLessThan(6);
      expect(res.validationBrierInitial).toBeGreaterThan(0);
      expect(res.validationBrierFinal).toBeGreaterThan(0);
      expect(res.validationPValue).toBeGreaterThan(0);
      expect(res.validationPValue).toBeLessThanOrEqual(1);
      // Puissance < 6 tirages en validation => porte statistique strictement fermée
      expect(res.validationPassesStatisticalGate).toBe(false);
      // La Log-Loss 5/90 multi-labels est proche de H0 ≈ 0.21456 (jamais l'échelle Softmax ~2.0+)
      expect(res.initialLoss).toBeGreaterThan(0.05);
      expect(res.initialLoss).toBeLessThan(0.6);
    });

    it('EpiGenome-SQ ancre epistaticCoherenceScore à 0% sans synergie et exige N >= 10 pas OOS pour OUTPERFORMS_BASELINE', async () => {
      const history = makeDeterministicHistory('NATIONAL', 24);
      const synthesis = synthesizeDnaGeneSequenceAndWeights({
        drawName: 'NATIONAL',
        history,
        currentWeights: DEFAULT_ALGO_WEIGHTS,
      });

      // Sans rapports forensiques ni autopsie épistasique, la cohérence épistasique vaut 0% (plus de socle artificiel 50%)
      expect(synthesis.sequenceMetrics.epistaticCoherenceScore).toBe(0);

      // Avec maxSteps = 6 (< 10), le verdict Walk-Forward reste strictement PARITY_WITH_BASELINE (ou UNDERPERFORMS bloqué)
      const wf6 = await evaluateDnaGeneSequencerWalkForward({
        drawName: 'NATIONAL',
        history,
        currentWeights: DEFAULT_ALGO_WEIGHTS,
        maxSteps: 6,
      });
      expect(wf6.evaluatedDrawsCount).toBe(6);
      expect(wf6.verdict).toBe('PARITY_WITH_BASELINE');
    });
  });
});

import { describe, it, expect } from 'vitest';
import {
  patternDiscoveryService,
  discoverMultiScalePatterns,
  evaluatePatternDiscoveryWalkForward,
  computePatternConvergenceSignal,
  computeExactCycleUnionProbability,
  computeExactSameDrawCycleProbability,
  patternNormalCdf,
  combinePatternStoufferZScores,
} from '../src/services/prediction/patternDiscoveryService';
import { DrawResult } from '../src/types';

describe('Optimisation Sous-Onglet Motifs Répétitifs (Détection, Raisonnement & Sélection)', () => {
  it('1. calcule exactement la probabilité d’inclusion-exclusion d’union de cycle sans inflation artificielle', () => {
    const pUnionPair10 = computeExactCycleUnionProbability(2, 10);
    const pSameDrawPair10 = computeExactSameDrawCycleProbability(2, 10);

    // Formule analytique exacte : 1 - 2*(85/90)^10 + ((85*84)/(90*89))^10 ≈ 0.1879308
    const expectedAnalytical =
      1 - 2 * Math.pow(85 / 90, 10) + Math.pow((85 * 84) / (90 * 89), 10);

    expect(pUnionPair10).toBeCloseTo(expectedAnalytical, 6);
    expect(pUnionPair10).toBeGreaterThan(pSameDrawPair10 * 6);
  });

  it('2. détecte sans biais les triplets de numéros élevés (> 55) grâce à l’élagage Apriori exact sur 1..90', () => {
    const draws: DrawResult[] = [];
    const totalDraws = 85; // 8 cycles complets de 10 + 5 tirages dans le cycle actif

    for (let i = 0; i < totalDraws; i++) {
      // Chronological index from oldest (0) to newest (totalDraws - 1)
      let gagnants = [
        ((i * 7) % 60) + 1,
        ((i * 11 + 5) % 60) + 1,
        ((i * 13 + 17) % 60) + 1,
        ((i * 19 + 29) % 60) + 1,
        ((i * 23 + 41) % 60) + 1,
      ];

      // Inject high-number triplet [68, 77, 89] in draw #1 of every completed 10-draw cycle
      if (i % 10 === 1 && i < 80) {
        gagnants = [((i * 7) % 50) + 1, ((i * 13 + 9) % 50) + 1, 68, 77, 89];
      }
      // In the active cycle (i >= 80), inject precursors [68, 77] so 89 is PRIMED for completion!
      if (i === 82) {
        gagnants = [5, 19, 41, 68, 77];
      }

      // Deduplicate and ensure 5 valid numbers
      const uniq = Array.from(new Set(gagnants));
      let fill = 1;
      while (uniq.length < 5) {
        if (!uniq.includes(fill)) uniq.push(fill);
        fill++;
      }

      draws.push({
        id: `d_${i}`,
        draw_name: 'NATIONAL',
        drawName: 'NATIONAL',
        date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`,
        gagnants: uniq.slice(0, 5),
      });
    }

    // History is stored newest-first
    const historyNewestFirst = [...draws].reverse();
    const summary = patternDiscoveryService.discoverPatterns('NATIONAL', historyNewestFirst, {
      cycleLength: 10,
      maxPatternsPerCategory: 30,
    });

    // Verify high-ball triplet [68, 77, 89] is detected!
    const highTriplet = summary.topRecurringTriplets.find(
      (t) =>
        t.sequence.includes(68) &&
        t.sequence.includes(77) &&
        t.sequence.includes(89)
    );
    expect(highTriplet).toBeDefined();
    expect(highTriplet?.activeAlertStatus).toBe('PRIMED');
    expect(highTriplet?.completionCandidates).toEqual([89]);
    expect(highTriplet?.reasoning?.sameDrawOccurrences).toBeGreaterThanOrEqual(6);
    expect(highTriplet?.reasoning?.pmi).toBeGreaterThan(0);

    // Verify candidate #89 is surfaced in the synthesized selection rankings with Stouffer Z
    const cand89 = summary.candidateRankings?.find((c) => c.number === 89);
    expect(cand89).toBeDefined();
    expect(cand89?.primedMotifsCount).toBeGreaterThanOrEqual(1);
    expect(cand89?.stoufferZScore).toBeGreaterThan(1.96);
    expect(cand89?.channelZScores?.activeChannels).toBeGreaterThanOrEqual(2);
    expect(cand89?.convergenceScore).toBeCloseTo(
      patternNormalCdf(cand89!.stoufferZScore!) * 100,
      1
    );
    expect(summary.recommendedSelection?.scoringMethod).toBe('STOUFFER_Z');
    expect(summary.recommendedSelection?.ticketStoufferZScore).toBeDefined();
    expect(summary.recommendedSelection?.ticketPValue).toBeDefined();
    expect(summary.recommendedSelection?.optimalFive.length).toBe(5);
    expect(summary.recommendedSelection?.optimalFive).toContain(89);

    const stoufferUnit = combinePatternStoufferZScores([
      { z: 1.5, weight: 1 },
      { z: 2.5, weight: 1 },
      { z: 99, weight: 0 },
    ]);
    expect(stoufferUnit.activeChannels).toBe(2);
    expect(stoufferUnit.zScore).toBeCloseTo(4 / Math.SQRT2, 6);
  });

  it('3. renseigne les occurrences réelles, la phase cible et le raisonnement des chaînes de transition inter-cycles', () => {
    const draws: DrawResult[] = [];
    const totalDraws = 75;

    for (let i = 0; i < totalDraws; i++) {
      const cIdx = Math.floor(i / 10);
      const posInCycle = i % 10;
      let gagnants = [
        ((i * 3) % 60) + 1,
        ((i * 5 + 7) % 60) + 1,
        ((i * 9 + 13) % 60) + 1,
        ((i * 11 + 19) % 60) + 1,
        ((i * 17 + 23) % 60) + 1,
      ];

      // Even cycles have source ball 64; odd cycles respond in early phase with target ball 83
      if (cIdx % 2 === 0 && posInCycle === 4) {
        gagnants[0] = 64;
      }
      if (cIdx % 2 === 1 && posInCycle === 0 && i < 70) {
        gagnants[0] = 83;
      }

      const uniq = Array.from(new Set(gagnants));
      let fill = 61;
      while (uniq.length < 5) {
        if (!uniq.includes(fill)) uniq.push(fill);
        fill++;
      }

      draws.push({
        id: `tr_${i}`,
        draw_name: 'NATIONAL',
        drawName: 'NATIONAL',
        date: `2026-02-${String((i % 28) + 1).padStart(2, '0')}`,
        gagnants: uniq.slice(0, 5),
      });
    }

    const historyNewestFirst = [...draws].reverse();
    const res1 = patternDiscoveryService.discoverPatterns('NATIONAL', historyNewestFirst, {
      cycleLength: 10,
    });
    const res2 = patternDiscoveryService.discoverPatterns('NATIONAL', historyNewestFirst, {
      cycleLength: 10,
    });

    // 100% Determinism check
    expect(res1.recommendedSelection).toEqual(res2.recommendedSelection);
    expect(res1.overallCycleEntropy).toBeGreaterThan(0.5);
    expect(res1.overallCycleEntropy).toBeLessThanOrEqual(1.0);

    // Every transition chain must have non-empty cycleOccurrences and valid reasoning
    res1.topCrossCycleTransitions.forEach((tr) => {
      expect(tr.cycleOccurrences.length).toBe(tr.cycleSupport);
      expect(tr.reasoning).toBeDefined();
      expect(tr.reasoning?.dominantDriver).toBe('MARKOV_TRANSITION');
    });
  });

  it('4. fusionne les échelles [5,8,10,15,20], active le canal Machine sur NATIONAL et le désactive strictement sur Fortune Thursday', () => {
    const chrono: DrawResult[] = [];
    for (let i = 0; i < 65; i++) {
      const g = [
        ((i * 5 + 1) % 85) + 1,
        ((i * 7 + 11) % 85) + 1,
        ((i * 11 + 21) % 85) + 1,
        ((i * 13 + 31) % 85) + 1,
        ((i * 17 + 41) % 85) + 1,
      ];
      const uniq = Array.from(new Set(g));
      let fill = 86;
      while (uniq.length < 5) {
        if (!uniq.includes(fill)) uniq.push(fill);
        fill++;
      }
      // Inject strong deterministic Machine -> Next Winner (88 -> 89)
      const mach = i % 2 === 0 ? [88, 12, 24, 36, 48] : [14, 26, 38, 52, 66];
      if (i % 2 === 1) {
        uniq[4] = 89;
      }
      chrono.push({
        id: `ms_${i}`,
        drawName: 'NATIONAL',
        date: `2026-03-${String((i % 28) + 1).padStart(2, '0')}`,
        gagnants: uniq.slice(0, 5),
        machine: mach,
      });
    }
    // Latest draw has 88 in Machine -> should excite 89 on NATIONAL!
    chrono[chrono.length - 1].machine = [88, 10, 20, 30, 40];

    const historyNat = [...chrono].reverse();
    const natSummary = patternDiscoveryService.discoverPatterns('NATIONAL', historyNat, {
      cycleLength: 10,
      maxPatternsPerCategory: 5, // Tiny UI slice should NOT truncate Stouffer candidate evidence!
    });

    expect(natSummary.hasMachineChannel).toBe(true);
    expect(natSummary.lastDrawNumbers?.length).toBe(5);
    const cand89 = natSummary.candidateRankings?.find((c) => c.number === 89);
    expect(cand89?.channelZScores?.zMachine).toBeDefined();
    expect(cand89?.channelZScores?.zMachine).toBeGreaterThan(0);

    // Fortune Thursday never has machine numbers even if tainted data is passed
    const historyFortune = historyNat.map((d) => ({ ...d, drawName: 'FORTUNE THURSDAY' }));
    const ftSummary = patternDiscoveryService.discoverPatterns('FORTUNE THURSDAY', historyFortune, {
      cycleLength: 10,
    });
    expect(ftSummary.hasMachineChannel).toBe(false);
    ftSummary.candidateRankings?.forEach((c) => {
      expect(c.channelZScores?.zMachine).toBeUndefined();
    });

    // Multi-Scale determinism & optimal cycle selection
    const ms1 = discoverMultiScalePatterns('NATIONAL', historyNat);
    const ms2 = discoverMultiScalePatterns('NATIONAL', historyNat);
    expect(ms1).toEqual(ms2);
    expect(ms1.resolutions.length).toBe(5); // [5, 8, 10, 15, 20]
    expect(ms1.fusedOptimalFive.length).toBe(5);
    expect([5, 8, 10, 15, 20]).toContain(ms1.optimalCycleLength);
  });

  it('5. garantit zéro fuite temporelle dans Walk-Forward OOS et la neutralité du signal moteur sous bruit', () => {
    let seed = 0x9E3779B9n;
    const mask = (1n << 64n) - 1n;
    const chronoA: DrawResult[] = [];
    for (let i = 0; i < 60; i++) {
      const pool = Array.from({ length: 90 }, (_, k) => k + 1);
      const g: number[] = [];
      for (let b = 0; b < 5; b++) {
        seed = (seed * 6364136223846793005n + 1442695040888963407n) & mask;
        const idx = Number((seed >> 32n) % BigInt(pool.length));
        g.push(pool[idx]);
        pool.splice(idx, 1);
      }
      g.sort((x, y) => x - y);
      chronoA.push({
        id: `wf_${i}`,
        drawName: 'NATIONAL',
        date: `2026-04-${String((i % 28) + 1).padStart(2, '0')}`,
        gagnants: g,
      });
    }
    const historyA = [...chronoA].reverse();
    const historyB = historyA.map((d, idx) =>
      idx === 0 ? { ...d, gagnants: [1, 2, 3, 4, 5] } : { ...d, gagnants: [...d.gagnants] }
    );

    const wfA = evaluatePatternDiscoveryWalkForward('NATIONAL', historyA, {
      steps: 6,
      cycleLength: 10,
    });
    const wfB = evaluatePatternDiscoveryWalkForward('NATIONAL', historyB, {
      steps: 6,
      cycleLength: 10,
    });

    expect(wfA.evaluatedDraws).toBe(6);
    expect(wfA.baselineAtLeastOneHitRate).toBeCloseTo(0.254, 2);
    // Perturbing newest draw (idx 0) must NEVER leak into steps >= 1
    for (let s = 1; s < wfA.steps.length; s++) {
      expect(wfB.steps[s].predictedTop5).toEqual(wfA.steps[s].predictedTop5);
      expect(wfB.steps[s].brierScore).toBeCloseTo(wfA.steps[s].brierScore, 10);
    }

    const sig = computePatternConvergenceSignal('NATIONAL', historyA);
    expect(sig.maxCredibility).toBeLessThanOrEqual(0.2);
  });
});

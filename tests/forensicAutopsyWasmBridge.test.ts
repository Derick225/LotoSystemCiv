import { describe, it, expect } from 'vitest';
import {
  computeGeneAutopsy90Hpc,
  computeGeneWalkForwardHpc,
  decodeVerdictCode,
  encodeVerdictCode,
} from '../src/services/wasm/lotoEngineBridge';
import { analyzeAll90BallsGeneAttribution } from '../src/services/forensic/geneAttributionAnalyzer';
import {
  evaluateGeneWalkForwardHpcFromSnapshots,
  type GeneWalkForwardInputRecord,
} from '../src/services/forensic/geneLeaderboardService';

describe('Noyau Forensique 90 Boules & Walk-Forward Génique (Rust/WASM Bridge)', () => {
  it('calcule en une passe contiguë 90×K ROC-AUC, d de Cohen, dominance Z et verdicts', () => {
    const numGenes = 3;
    const winners = [7, 19, 33, 54, 82];
    const winnerSet = new Set(winners);
    const matrixFlat = new Float64Array(90 * numGenes);

    for (let b = 1; b <= 90; b++) {
      const off = (b - 1) * numGenes;
      const isWin = winnerSet.has(b);
      // Gène 0 : séparation parfaite (1.0 pour gagnantes, 0.10 pour non-gagnantes)
      matrixFlat[off] = isWin ? 0.95 : 0.1;
      // Gène 1 : signal inversé (0.05 pour gagnantes, 0.85 pour non-gagnantes)
      matrixFlat[off + 1] = isWin ? 0.05 : 0.85;
      // Gène 2 : variance nulle (constant 0.5)
      matrixFlat[off + 2] = 0.5;
    }

    const res = computeGeneAutopsy90Hpc({
      matrixFlat,
      weights: new Float64Array([0.7, 0.2, 0.1]),
      actualWinners: Uint8Array.from(winners),
      numGenes,
    });

    expect(res.evaluatedBallsCount).toBe(90);
    expect(res.winnersCount).toBe(5);
    expect(res.nonWinnersCount).toBe(85);
    expect(res.zeroVarianceGeneCount).toBe(1);

    expect(res.rocAuc[0]).toBeCloseTo(1.0, 10);
    expect(res.rocAuc[1]).toBeCloseTo(0.0, 10);
    expect(res.rocAuc[2]).toBeCloseTo(0.5, 10);

    expect(res.cohensD[0]).toBeGreaterThan(4);
    expect(res.cohensD[1]).toBeLessThan(-4);
    expect(res.cohensD[2]).toBe(0);

    expect(res.top18WinnerHits[0]).toBe(5);
    expect(res.top18WinnerHits[1]).toBe(0);
    expect(res.winnerDominanceCount[0]).toBe(5);

    expect(decodeVerdictCode(res.verdictCodes[0])).toBe('STRONG_SIGNAL');
    expect(decodeVerdictCode(res.verdictCodes[1])).toBe('NEGATIVE');
    expect(decodeVerdictCode(res.verdictCodes[2])).toBe('NEUTRAL');
    expect(encodeVerdictCode('STRONG_SIGNAL')).toBe(2);
  });

  it('reste strictement cohérent entre computeGeneAutopsy90Hpc et analyzeAll90BallsGeneAttribution', () => {
    const winners = [3, 18, 41, 67, 88];
    const winnerSet = new Set(winners);
    const geneKeys = ['markov', 'spectral', 'gaps', 'entropy'];
    const matrix90: number[][] = [];
    for (let b = 1; b <= 90; b++) {
      const isWin = winnerSet.has(b);
      matrix90.push([
        isWin ? 0.88 : 0.22 + ((b % 7) * 0.02),
        isWin ? 0.72 : 0.4 + ((b % 5) * 0.03),
        0.5,
        isWin ? 0.15 : 0.75,
      ]);
    }

    const report = analyzeAll90BallsGeneAttribution({
      actualWinners: winners,
      predictedNumbers: [3, 12, 41, 60, 77],
      candidateNumbers: [3, 18, 41, 50, 67],
      frozenMatrix: matrix90,
      frozenGeneKeys: geneKeys,
      decisionDna: { markov: 0.4, spectral: 0.3, gaps: 0.2, entropy: 0.1 },
      snapshotHashVerified: true,
    });

    expect(report.evaluatedBallsCount).toBe(90);
    expect(report.winnersCount).toBe(5);
    expect(report.leakageFlags).toContain('ZERO_VARIANCE_GENES:1');
    const markov = report.genes.find((g) => g.key === 'markov')!;
    const entropy = report.genes.find((g) => g.key === 'entropy')!;
    expect(markov.rocAuc).toBeCloseTo(1.0, 4);
    expect(markov.verdict).toBe('STRONG_SIGNAL');
    expect(entropy.rocAuc).toBeCloseTo(0.0, 4);
    expect(entropy.verdict).toBe('NEGATIVE');
    expect(report.winningBallsDetail.map((w) => w.ball)).toEqual(winners);
  });

  it('exécute computeGeneWalkForwardHpc de manière 100% déterministe et mesure BSS et dérive AUC', () => {
    const numDraws = 4;
    const numGenes = 2;
    const matricesFlat = new Float64Array(numDraws * 90 * numGenes);
    const winnersFlat = new Uint8Array(numDraws * 5);
    const weightsFlat = new Float64Array(numDraws * numGenes);
    const verifiedFlags = new Uint8Array([1, 1, 1, 0]);

    for (let t = 0; t < numDraws; t++) {
      const w = [
        ((t * 11) % 85) + 1,
        ((t * 11 + 13) % 85) + 1,
        ((t * 11 + 29) % 85) + 1,
        ((t * 11 + 47) % 85) + 1,
        ((t * 11 + 61) % 85) + 1,
      ];
      winnersFlat.set(w, t * 5);
      weightsFlat.set([0.8, 0.2], t * numGenes);

      const wSet = new Set(w);
      for (let b = 1; b <= 90; b++) {
        const off = (t * 90 + (b - 1)) * numGenes;
        const isWin = wSet.has(b);
        // Gène 0 : progression forte entre la 1re moitié (AUC=0.5) et la 2e moitié (AUC=1.0)
        matricesFlat[off] = t < 2 ? 0.5 : isWin ? 0.98 : 0.05;
        // Gène 1 : constant (BSS nul, AUC = 0.5)
        matricesFlat[off + 1] = 0.5;
      }
    }

    const r1 = computeGeneWalkForwardHpc({
      matricesFlat,
      winnersFlat,
      weightsFlat,
      verifiedFlags,
      numDraws,
      numGenes,
    });
    const r2 = computeGeneWalkForwardHpc({
      matricesFlat,
      winnersFlat,
      weightsFlat,
      verifiedFlags,
      numDraws,
      numGenes,
    });

    expect(r1.numDraws).toBe(4);
    expect(r1.verifiedDrawsCount).toBe(3);
    expect(r1.meanRocAuc[0]).toBeGreaterThanOrEqual(0.75);
    expect(r1.meanRocAuc[1]).toBeCloseTo(0.5, 6);
    expect(r1.aucTrendDelta[0]).toBeCloseTo(0.5, 6);
    expect(r1.brierSkillLift[0]).toBeGreaterThan(0);
    expect(Math.abs(r1.brierSkillLift[1])).toBeLessThan(1e-6);
    expect(r1.ensembleBrierSkillScore).toBeGreaterThan(0);

    // Déterminisme binaire absolu
    expect(Array.from(r1.meanRocAuc)).toEqual(Array.from(r2.meanRocAuc));
    expect(Array.from(r1.brierSkillLift)).toEqual(Array.from(r2.brierSkillLift));
    expect(r1.ensembleBrierSkillScore).toBe(r2.ensembleBrierSkillScore);
  });

  it('isole strictement les réseaux hebdomadaire et quotidien dans evaluateGeneWalkForwardHpcFromSnapshots', () => {
    const buildMatrix = (winners: number[], markovHit: number, markovMiss: number): number[][] => {
      const wSet = new Set(winners);
      return Array.from({ length: 90 }, (_, idx) => {
        const b = idx + 1;
        return [wSet.has(b) ? markovHit : markovMiss, 0.5];
      });
    };

    const records: GeneWalkForwardInputRecord[] = [
      {
        drawName: 'NATIONAL',
        drawDate: '2026-01-03',
        actualWinners: [1, 12, 23, 34, 45],
        frozenMatrix: buildMatrix([1, 12, 23, 34, 45], 0.9, 0.1),
        geneKeys: ['markov', 'spectral'],
        decisionDna: { markov: 0.7, spectral: 0.3 },
        snapshotHashVerified: true,
      },
      {
        drawName: 'MONDAY SPECIAL',
        drawDate: '2026-01-05',
        actualWinners: [2, 14, 26, 38, 50],
        frozenMatrix: buildMatrix([2, 14, 26, 38, 50], 0.95, 0.12),
        geneKeys: ['markov', 'spectral'],
        decisionDna: { markov: 0.7, spectral: 0.3 },
        snapshotHashVerified: true,
      },
      // Tirage du réseau Quotidien : ne doit JAMAIS contaminer le réseau Hebdomadaire
      {
        drawName: 'ESPOIR',
        drawDate: '2026-01-06',
        actualWinners: [5, 15, 25, 35, 45],
        frozenMatrix: buildMatrix([5, 15, 25, 35, 45], 0.01, 0.99),
        geneKeys: ['markov', 'spectral'],
        decisionDna: { markov: 0.7, spectral: 0.3 },
        snapshotHashVerified: true,
      },
    ];

    const weeklySummary = evaluateGeneWalkForwardHpcFromSnapshots(records, {
      drawName: 'NATIONAL',
      scope: 'network',
    });

    expect(weeklySummary.networkId).toBe('hebdomadaire');
    expect(weeklySummary.evaluatedDrawsCount).toBe(2);
    const weeklyMarkov = weeklySummary.entries.find((e) => e.geneKey === 'markov')!;
    expect(weeklyMarkov.meanRocAuc).toBeCloseTo(1.0, 4);

    const dailySummary = evaluateGeneWalkForwardHpcFromSnapshots(records, {
      drawName: 'ESPOIR',
      scope: 'network',
    });
    expect(dailySummary.networkId).toBe('quotidien');
    expect(dailySummary.evaluatedDrawsCount).toBe(1);
    const dailyMarkov = dailySummary.entries.find((e) => e.geneKey === 'markov')!;
    expect(dailyMarkov.meanRocAuc).toBeCloseTo(0.0, 4);
  });
});

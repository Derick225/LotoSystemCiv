import { describe, it, expect } from 'vitest';
import { computeSubAlgorithmDivergenceCorrelations } from '../src/services/prediction/algorithmDivergenceCorrelationService';
import { tunePredictiveHyperparameters } from '../src/services/prediction/hyperParameterTuner';
import { calculateMachineTransferReport } from '../src/services/prediction/machineTransferService';
import {
  adaptConfigurationToPhase,
  analyzeShortTermMimicry,
  analyzePredictionError,
  getFullOrchestrationAnalysis,
} from '../src/services/orchestrationService';
import { AlgoKey, DEFAULT_ALGO_WEIGHTS } from '../src/shared/prediction.types';
import { getDefaultWeights } from '../src/services/prediction/weightsManager';
import type { AlgoWeights, DrawResult } from '../src/types';

const makeHistory = (
  drawName: string,
  count: number,
  machineMode: 'none' | 'valid' | 'polluted'
): DrawResult[] => {
  const draws: DrawResult[] = [];
  let seed = 987654321;
  const nextInt = (max: number) => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed % max) + 1;
  };

  for (let i = 0; i < count; i++) {
    const gSet = new Set<number>();
    while (gSet.size < 5) gSet.add(nextInt(90));
    const gagnants = Array.from(gSet).sort((a, b) => a - b);

    let machine: number[] = [];
    if (machineMode === 'valid') {
      // Inclut occasionnellement un gagnant du tirage précédent/suivant pour tester les transferts
      const mSet = new Set<number>();
      if (i > 0 && draws[i - 1]?.gagnants[0]) {
        mSet.add(draws[i - 1].gagnants[0]);
      }
      while (mSet.size < 5) {
        const cand = nextInt(90);
        if (!gSet.has(cand)) mSet.add(cand);
      }
      machine = Array.from(mSet).sort((a, b) => a - b);
    } else if (machineMode === 'polluted') {
      // Données machine factices injectées sur un tirage officiellement sans machine
      machine = [...gagnants];
    }

    const d = new Date(Date.UTC(2026, 2, count - i));
    draws.push({
      id: `${drawName}-${i}`,
      drawName,
      date: `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`,
      gagnants,
      machine,
      version: 1,
    });
  }
  return draws;
};

describe('Unification Analyseur de Divergence, Tuner Continu, Transfert Machine & Orchestration', () => {
  it('1. Analyseur de divergence 90x25 : déterministe, expose preDrawMeanRank [1..90] et masque strictement MACHINE_TRANSFER sur Fortune Thursday', async () => {
    const cleanThursday = makeHistory('Fortune Thursday', 25, 'none');
    const pollutedThursday = makeHistory('Fortune Thursday', 25, 'polluted');
    const boostedWeights: AlgoWeights = {
      ...getDefaultWeights(),
      [AlgoKey.MACHINE_TRANSFER]: 0.35,
    };

    const heatClean = await computeSubAlgorithmDivergenceCorrelations(
      'Fortune Thursday',
      cleanThursday,
      boostedWeights
    );
    const heatPolluted = await computeSubAlgorithmDivergenceCorrelations(
      'Fortune Thursday',
      pollutedThursday,
      boostedWeights
    );

    expect(heatClean.correlationMetrics.length).toBe(25);
    expect(heatPolluted.correlationMetrics.length).toBe(25);

    const machineClean = heatClean.correlationMetrics.find(
      (m) => m.algoKey === AlgoKey.MACHINE_TRANSFER
    );
    const machinePolluted = heatPolluted.correlationMetrics.find(
      (m) => m.algoKey === AlgoKey.MACHINE_TRANSFER
    );

    expect(machineClean?.isMasked).toBe(true);
    expect(machineClean?.toxicityIndex).toBe(0);
    expect(machineClean?.weightDriftDelta).toBe(0);
    expect(machineClean?.status).toBe('OPTIMAL');
    expect(machinePolluted?.isMasked).toBe(true);
    expect(machinePolluted?.toxicityIndex).toBe(0);

    // Zéro fuite sur les co-dérives impliquant MACHINE_TRANSFER
    const machineCrossPairs = heatPolluted.crossCorrelations.filter(
      (c) => c.algoA === AlgoKey.MACHINE_TRANSFER || c.algoB === AlgoKey.MACHINE_TRANSFER
    );
    expect(machineCrossPairs.every((c) => c.coDriftIndex === 0 && !c.isRedundantOrAmplifying)).toBe(true);

    // Rangs pré-tirage valides sur 1..90 et déterminisme complet
    for (const metric of heatClean.correlationMetrics) {
      expect(metric.preDrawMeanRank).toBeGreaterThanOrEqual(1);
      expect(metric.preDrawMeanRank).toBeLessThanOrEqual(90);
      expect(metric.drawDivergences).toHaveLength(10);
      metric.drawDivergences.forEach((d) => {
        expect(d.preDrawMeanRank).toBeGreaterThanOrEqual(1);
        expect(d.preDrawMeanRank).toBeLessThanOrEqual(90);
      });
    }

    const cleanRanks = heatClean.correlationMetrics.map((m) => [m.algoKey, m.preDrawMeanRank, m.toxicityIndex]);
    const pollutedRanks = heatPolluted.correlationMetrics.map((m) => [m.algoKey, m.preDrawMeanRank, m.toxicityIndex]);
    expect(cleanRanks).toEqual(pollutedRanks);
  });

  it('2. Tuner continu : exclut le canal Machine sur Fortune Thursday et reste 100% déterministe', async () => {
    const cleanThursday = makeHistory('Fortune Thursday', 24, 'none');
    const pollutedThursday = makeHistory('Fortune Thursday', 24, 'polluted');
    const skewedWeights: AlgoWeights = {
      ...DEFAULT_ALGO_WEIGHTS,
      [AlgoKey.MACHINE_TRANSFER]: 0.4,
    };

    const resClean = await tunePredictiveHyperparameters(
      'Fortune Thursday',
      cleanThursday,
      skewedWeights,
      true
    );
    const resPolluted = await tunePredictiveHyperparameters(
      'Fortune Thursday',
      pollutedThursday,
      skewedWeights,
      true
    );

    expect(resClean.validationLossBaseline).toBe(resPolluted.validationLossBaseline);
    expect(resClean.validationLossTuned).toBe(resPolluted.validationLossTuned);
    expect(resClean.tunedParams).toEqual(resPolluted.tunedParams);
    expect(resClean.log.some((line) => line.includes('90×24'))).toBe(true);
    expect(resClean.log.some((line) => line.includes('Machine: Masquée 0%'))).toBe(true);

    // Avec un tirage doté de numéros Machine, la dimension causale est bien 90×25
    const natHistory = makeHistory('National', 24, 'valid');
    const resNat = await tunePredictiveHyperparameters(
      'National',
      natHistory,
      DEFAULT_ALGO_WEIGHTS,
      true
    );
    expect(resNat.log.some((line) => line.includes('90×25'))).toBe(true);
    expect(resNat.log.some((line) => line.includes('Machine: Active'))).toBe(true);
  });

  it('3. Transfert Machine & Orchestration : rangs pré-tirage sur National et isolation stricte sur Fortune Thursday', async () => {
    const natHistory = makeHistory('National', 25, 'valid');
    const reportNat = calculateMachineTransferReport('National', natHistory);

    expect(reportNat.hasMachineData).toBe(true);
    expect(reportNat.latestMachineNumbers).toHaveLength(5);
    expect(reportNat.activeSieveCandidates.length).toBeGreaterThan(0);
    for (const cand of reportNat.activeSieveCandidates) {
      expect(cand.preDrawRank).toBeDefined();
      expect(cand.preDrawRank!).toBeGreaterThanOrEqual(1);
      expect(cand.preDrawRank!).toBeLessThanOrEqual(90);
    }

    const pollutedThursday = makeHistory('Fortune Thursday', 25, 'polluted');
    const cleanThursday = makeHistory('Fortune Thursday', 25, 'none');

    const reportThursday = calculateMachineTransferReport('Fortune Thursday', pollutedThursday);
    expect(reportThursday.hasMachineData).toBe(false);
    expect(reportThursday.latestMachineNumbers).toEqual([]);
    expect(reportThursday.activeSieveCandidates).toEqual([]);

    // Orchestration : aucune fuite Machine sur Fortune Thursday même avec .machine pollué
    const cfgClean = adaptConfigurationToPhase(cleanThursday, 'Fortune Thursday');
    const cfgPolluted = adaptConfigurationToPhase(pollutedThursday, 'Fortune Thursday');
    expect(cfgPolluted.machineWeight).toBe(1.0);
    expect(cfgPolluted).toEqual(cfgClean);

    const mimClean = analyzeShortTermMimicry(cleanThursday, 'Fortune Thursday');
    const mimPolluted = analyzeShortTermMimicry(pollutedThursday, 'Fortune Thursday');
    expect(mimPolluted).toEqual(mimClean);
    expect(mimPolluted.some((m) => m.type === 'Machine')).toBe(false);

    const errAudit = analyzePredictionError('Fortune Thursday', pollutedThursday[0], [1, 2, 3, 4, 5]);
    expect(errAudit.auditLessons.some((l) => l.pattern === 'Auto-Transfert')).toBe(false);

    const orchPolluted = await getFullOrchestrationAnalysis(
      'Fortune Thursday',
      pollutedThursday,
      getDefaultWeights()
    );
    expect(
      orchPolluted.topCandidates.every(
        (c) => !c.reasons.includes('Sortie Machine Récents') && !c.reasons.includes('Canal Machine')
      )
    ).toBe(true);
  });
});

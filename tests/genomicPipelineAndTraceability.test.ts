import { describe, it, expect } from 'vitest';
import {
  CANONICAL_ALGO_DEFINITIONS,
  CANONICAL_ALGO_MAP,
  CHROMOSOMAL_ARM_LABELS,
  type ChromosomalArm,
} from '../src/shared/algorithmRegistry';
import {
  ACTIVE_ALGO_COUNT,
  AlgoKey,
  RETIRED_ALGO_WEIGHT_KEYS,
} from '../src/shared/prediction.types';
import {
  detectAndSynthesizeGenomicProfile,
  applyGenomicInoculation,
} from '../src/services/prediction/genomicPipelineService';
import { buildBallTraceabilityMap } from '../src/services/prediction/ballTraceabilityService';
import { getDefaultWeights } from '../src/services/prediction/weightsManager';
import { useNexusStore } from '../src/store/useNexusStore';
import type { DrawResult } from '../src/types';

const makeHistory = (drawName: string, count: number, withMachine: boolean): DrawResult[] => {
  return Array.from({ length: count }, (_, idx) => {
    const seed = (idx * 13 + 7) % 85;
    const nums = new Set<number>();
    let cursor = seed;
    while (nums.size < 5) {
      nums.add((cursor % 90) + 1);
      cursor += 19;
    }
    const day = String((idx % 28) + 1).padStart(2, '0');
    const month = String((Math.floor(idx / 28) % 12) + 1).padStart(2, '0');
    return {
      id: `${drawName}-${idx}`,
      drawName,
      date: `${day}/${month}/2025`,
      gagnants: Array.from(nums).sort((a, b) => a - b),
      machine: withMachine ? [4, 18, 33, 56, 81] : [],
      version: 1,
    };
  });
};

describe('Genomic Pipeline, Canonical Gene Registry & Per-Ball Traceability', () => {
  it('maintains 25 canonical active genes with formulas and 4 chromosomal arms', () => {
    const activeDefs = CANONICAL_ALGO_DEFINITIONS.filter(
      (d) => !RETIRED_ALGO_WEIGHT_KEYS.has(d.key)
    );
    expect(activeDefs.length).toBe(ACTIVE_ALGO_COUNT);
    expect(ACTIVE_ALGO_COUNT).toBe(25);

    const arms = new Set<ChromosomalArm>();
    activeDefs.forEach((def) => {
      expect(def.label.trim().length).toBeGreaterThan(0);
      expect(def.description.trim().length).toBeGreaterThan(0);
      expect(def.formula.trim().length).toBeGreaterThan(0);
      expect(CANONICAL_ALGO_MAP[def.key]).toBeDefined();
      arms.add(def.chromosomalArm);
    });

    expect(arms.size).toBe(4);
    expect(Object.keys(CHROMOSOMAL_ARM_LABELS).length).toBe(4);
  });

  it('detects deterministic genomic profile with zero MACHINE_TRANSFER on Fortune Thursday and L1 = 1.0', async () => {
    const history = makeHistory('Fortune Thursday', 28, false);
    const baseWeights = getDefaultWeights();

    const profileA = await detectAndSynthesizeGenomicProfile('Fortune Thursday', history, baseWeights);
    const profileB = await detectAndSynthesizeGenomicProfile('Fortune Thursday', history, baseWeights);

    expect(profileA.sequenceSignature).toBe(profileB.sequenceSignature);
    expect(profileA.networkId).toBe('hebdomadaire');
    expect(profileA.hasMachine).toBe(false);
    expect(profileA.geneNodes.length).toBe(ACTIVE_ALGO_COUNT);
    expect(profileA.appliedWeights[AlgoKey.MACHINE_TRANSFER]).toBe(0);

    const l1Sum = Object.entries(profileA.appliedWeights).reduce((acc, [key, val]) => {
      if (RETIRED_ALGO_WEIGHT_KEYS.has(key as AlgoKey)) return acc;
      return acc + (Number(val) || 0);
    }, 0);
    expect(l1Sum).toBeCloseTo(1.0, 5);
  });

  it('keeps Hebdomadaire and Quotidien genomic profiles strictly isolated', async () => {
    const hebdo = makeHistory('National', 26, true);
    const quot = makeHistory('Espoir', 26, true);
    const baseWeights = getDefaultWeights();

    const pHebdo = await detectAndSynthesizeGenomicProfile('National', hebdo, baseWeights);
    const pQuot = await detectAndSynthesizeGenomicProfile('Espoir', quot, baseWeights);

    expect(pHebdo.networkId).toBe('hebdomadaire');
    expect(pQuot.networkId).toBe('quotidien');
    expect(pHebdo.appliedWeights[AlgoKey.MACHINE_TRANSFER]).toBeGreaterThanOrEqual(0);
  });

  it('applies continuous L1 inoculation for presets, genes, codons and restores AUTO_PROOF_GUARD', async () => {
    const history = makeHistory('Fortune Thursday', 28, false);
    const profile = await detectAndSynthesizeGenomicProfile('Fortune Thursday', history, getDefaultWeights());

    const presetProfile = applyGenomicInoculation(profile, {
      mode: 'CUSTOM_CALIBRATED',
      presetId: 'CYCLIC_HAWKES',
    });
    expect(presetProfile.inoculationMode).toBe('CUSTOM_CALIBRATED');
    expect(presetProfile.activePresetId).toBe('CYCLIC_HAWKES');
    expect(presetProfile.appliedWeights[AlgoKey.MACHINE_TRANSFER]).toBe(0);

    const geneProfile = applyGenomicInoculation(presetProfile, {
      mode: 'GENE_BOOST',
      selectedGeneKeys: [AlgoKey.SPECTRAL, AlgoKey.MARKOV],
    });
    expect(geneProfile.inoculationMode).toBe('GENE_BOOST');
    expect(geneProfile.selectedGeneKeys).toEqual([AlgoKey.SPECTRAL, AlgoKey.MARKOV]);
    expect(geneProfile.appliedWeights[AlgoKey.MACHINE_TRANSFER]).toBe(0);

    const restored = applyGenomicInoculation(geneProfile, {
      mode: 'AUTO_PROOF_GUARD',
      presetId: 'AUTO_OOS',
      selectedGeneKeys: [],
      selectedCodonIds: [],
    });
    expect(restored.inoculationMode).toBe('AUTO_PROOF_GUARD');
    expect(restored.selectedGeneKeys).toEqual([]);
  });

  it('builds full 25-gene per-ball traceability with pre-draw ranks #1..90, lift, and chromosomal arms', async () => {
    const history = makeHistory('National', 30, true);
    const profile = await detectAndSynthesizeGenomicProfile('National', history, getDefaultWeights());
    const numbersToTrace = [4, 18, 33, 56, 81];

    const traceMap = buildBallTraceabilityMap({
      drawName: 'National',
      history,
      weights: profile.appliedWeights,
      numbersToTrace,
      selectedNumbers: numbersToTrace,
      genomicProfile: profile,
    });

    numbersToTrace.forEach((num) => {
      const trace = traceMap[num];
      expect(trace).toBeDefined();
      expect(trace.number).toBe(num);
      expect(trace.preDrawRank).toBeGreaterThanOrEqual(1);
      expect(trace.preDrawRank).toBeLessThanOrEqual(90);
      expect(trace.calibratedProbability).toBeGreaterThan(0);
      expect(trace.calibratedProbability).toBeLessThan(1);
      expect(trace.liftVsUniform).toBeGreaterThan(0);
      expect(trace.promotingGenes.length).toBeGreaterThan(0);
      expect(Array.isArray(trace.repressingGenes)).toBe(true);

      const armSum = Object.values(trace.armContributions).reduce(
        (a: number, b: number) => a + b,
        0
      );
      expect(armSum).toBeCloseTo(100, 0);
    });
  });

  it('routes 4-pillar navigation and genomic inoculation actions in useNexusStore', async () => {
    const history = makeHistory('National', 26, true);
    useNexusStore.setState({
      drawName: 'National',
      currentDrawName: 'National',
      history,
    });

    const store = useNexusStore.getState();
    store.navigateToModule('Flux');
    expect(useNexusStore.getState().activeMainTab).toBe('Flux');

    store.navigateToModule('Genes', 'synth');
    expect(useNexusStore.getState().activeMainTab).toBe('Genes');
    expect(useNexusStore.getState().activeSubTab).toBe('synth');

    store.navigateToModule('Predictions', 'oracle');
    expect(useNexusStore.getState().activeMainTab).toBe('Predictions');
    expect(useNexusStore.getState().activeSubTab).toBe('oracle');

    store.navigateToModule('Labo', 'decision_forest');
    expect(useNexusStore.getState().activeMainTab).toBe('Labo');
    expect(useNexusStore.getState().activeSubTab).toBe('decision_forest');

    await store.refreshGenomicProfile('National', { force: true });
    const inoculated = store.inoculateGenomicProfile({
      drawName: 'National',
      mode: 'CUSTOM_CALIBRATED',
      presetId: 'MARKOV_SYNERGY',
      persistToGlobalWeights: false,
    });
    expect(inoculated).not.toBeNull();
    expect(inoculated?.activePresetId).toBe('MARKOV_SYNERGY');

    const reset = store.resetGenomicProfileToAuto('National');
    expect(reset?.inoculationMode).toBe('AUTO_PROOF_GUARD');
  });
});

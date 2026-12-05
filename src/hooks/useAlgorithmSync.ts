import { useNexusStore } from '../store/useNexusStore';
import { AlgoWeights } from '../types';
import { AlgoKey } from '../shared/prediction.types';
import { useMemo, useCallback } from 'react';

import {
  CANONICAL_LABELS_MAP,
  CANONICAL_ALGO_CATEGORIES,
} from '../shared/algorithmRegistry';

export const LABELS_MAP: Record<AlgoKey, string> = CANONICAL_LABELS_MAP;

export const ALGO_CATEGORIES = CANONICAL_ALGO_CATEGORIES;

export function useAlgorithmSync() {
  const globalWeights = useNexusStore((state) => state.globalWeights);
  const updateGlobalWeights = useNexusStore((state) => state.updateGlobalWeights);
  const drawName = useNexusStore((state) => state.drawName);

  // Guarantee all keys exist in weights with a stable memoized reference
  const weights = useMemo(() => {
    const w: AlgoWeights = { ...globalWeights };
    const keys = Object.values(AlgoKey);
    const uniformBaseline = 1.0 / (keys.length || 1);
    keys.forEach((key) => {
      if (w[key] === undefined) {
        w[key] = uniformBaseline;
      }
    });
    return w;
  }, [globalWeights]);

  const setWeight = useCallback(async (key: AlgoKey, value: number) => {
    const updated = { ...weights, [key]: value };
    await updateGlobalWeights(updated, drawName);
  }, [weights, updateGlobalWeights, drawName]);

  const setAllWeights = useCallback(async (newWeights: AlgoWeights) => {
    await updateGlobalWeights(newWeights, drawName);
  }, [updateGlobalWeights, drawName]);

  // Recharts Radar-friendly formatted data
  const radarData = useMemo(() => {
    const keys = Object.values(AlgoKey);
    return keys.map((key) => ({
      subject: LABELS_MAP[key] || key,
      value: (weights[key] || 0) * 100,
      key,
    }));
  }, [weights]);

  return {
    weights,
    radarData,
    setWeight,
    setAllWeights,
    drawName,
    labels: LABELS_MAP,
    categories: ALGO_CATEGORIES,
  };
}

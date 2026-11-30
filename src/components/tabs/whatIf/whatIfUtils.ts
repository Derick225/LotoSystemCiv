import { AlgoWeights } from "../../../types";
import { AlgoKey } from "../../../shared/prediction.types";

export const ALGO_SEQUENCE: AlgoKey[] = [
  AlgoKey.FREQUENCY,
  AlgoKey.MARKOV,
  AlgoKey.BAYES,
  AlgoKey.GAPS,
  AlgoKey.MOMENTUM,
  AlgoKey.GAP_SEQUENCE,
  AlgoKey.GAP_PATTERN,
  AlgoKey.SEQUENCE_PATTERN,
  AlgoKey.GAP_CADENCE,
  AlgoKey.GAP_TREND,
  AlgoKey.INTER_MONTHLY_RESONANCE,
  AlgoKey.SPECTRAL,
  AlgoKey.FRACTAL,
  AlgoKey.TEMPORAL,
  AlgoKey.SHADOW_PROBABILITY,
  AlgoKey.SPATIAL,
  AlgoKey.AFFINITY,
  AlgoKey.NETWORK_CORRELATION,
  AlgoKey.ECHO_STATE,
  AlgoKey.DERIVED_NEIGHBOR,
];

export const ALGO_SLIDER_CATEGORIES: Array<{ name: string; keys: AlgoKey[] }> = [
  {
    name: "Fréquentiel & Transition",
    keys: [
      AlgoKey.FREQUENCY,
      AlgoKey.MARKOV,
      AlgoKey.BAYES,
      AlgoKey.GAPS,
      AlgoKey.MOMENTUM,
      AlgoKey.GAP_SEQUENCE,
      AlgoKey.GAP_PATTERN,
      AlgoKey.SEQUENCE_PATTERN,
      AlgoKey.GAP_CADENCE,
      AlgoKey.GAP_TREND,
      AlgoKey.INTER_MONTHLY_RESONANCE,
    ],
  },
  {
    name: "Mathématique & Structural",
    keys: [
      AlgoKey.SPECTRAL,
      AlgoKey.FRACTAL,
      AlgoKey.TEMPORAL,
      AlgoKey.SHADOW_PROBABILITY,
    ],
  },
  {
    name: "Dynamiques Avancées",
    keys: [
      AlgoKey.SPATIAL,
      AlgoKey.AFFINITY,
      AlgoKey.NETWORK_CORRELATION,
      AlgoKey.ECHO_STATE,
      AlgoKey.DERIVED_NEIGHBOR,
    ],
  },
];

export const solveBezierY = (
  x: number,
  px1: number,
  py1: number,
  px2: number,
  py2: number
): number => {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  let lower = 0;
  let upper = 1;
  let u = 0.5;
  for (let i = 0; i < 16; i++) {
    const cx =
      3 * u * (1 - u) * (1 - u) * px1 + 3 * u * u * (1 - u) * px2 + u * u * u;
    if (Math.abs(cx - x) < 0.001) break;
    if (cx < x) {
      lower = u;
    } else {
      upper = u;
    }
    u = (lower + upper) / 2;
  }
  return (
    3 * u * (1 - u) * (1 - u) * py1 + 3 * u * u * (1 - u) * py2 + u * u * u
  );
};

export const applyBezierToWeights = (
  base: AlgoWeights,
  px1: number,
  py1: number,
  px2: number,
  py2: number
): AlgoWeights => {
  const modulated: Record<string, number> = {};

  ALGO_SEQUENCE.forEach((key, idx) => {
    const t = idx / Math.max(1, ALGO_SEQUENCE.length - 1);
    const bezierFactor = solveBezierY(t, px1, py1, px2, py2);
    modulated[key] = (base[key] || 0.05) * (0.1 + 1.9 * bezierFactor);
  });

  const sum = Object.values(modulated).reduce((a, b) => a + b, 0) || 1;
  const normalized: Record<string, number> = {};
  ALGO_SEQUENCE.forEach((k) => {
    normalized[k] = parseFloat((modulated[k] / sum).toFixed(4));
  });
  return normalized as AlgoWeights;
};

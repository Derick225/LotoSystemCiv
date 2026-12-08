import { AlgoWeights } from "../../../types";
import { AlgoKey } from "../../../shared/prediction.types";
import { sanitizeWeightsForDraw } from "../../../services/prediction/weightsManager";

/**
 * Séquence canonique complète des 25 canaux algorithmiques actifs
 * (du fréquentiel & cadence vers le spectral, topologique et inter-tirages).
 */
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
  AlgoKey.GAP_BAND_SEQUENCE,
  AlgoKey.INTER_MONTHLY_RESONANCE,
  AlgoKey.SPECTRAL,
  AlgoKey.FRACTAL,
  AlgoKey.TEMPORAL,
  AlgoKey.SHADOW_PROBABILITY,
  AlgoKey.ISOLATION_ANOMALY,
  AlgoKey.SPATIAL,
  AlgoKey.AFFINITY,
  AlgoKey.NETWORK_CORRELATION,
  AlgoKey.ECHO_STATE,
  AlgoKey.DERIVED_NEIGHBOR,
  AlgoKey.JACCARD,
  AlgoKey.INTER_DRAW_RESONANCE,
  AlgoKey.MACHINE_TRANSFER,
];

export const ALGO_SLIDER_CATEGORIES: Array<{ name: string; keys: AlgoKey[] }> = [
  {
    name: "Fréquentiel, Écarts & Transition",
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
      AlgoKey.GAP_BAND_SEQUENCE,
      AlgoKey.INTER_MONTHLY_RESONANCE,
    ],
  },
  {
    name: "Spectral, Fractal & Anomalies",
    keys: [
      AlgoKey.SPECTRAL,
      AlgoKey.FRACTAL,
      AlgoKey.TEMPORAL,
      AlgoKey.SHADOW_PROBABILITY,
      AlgoKey.ISOLATION_ANOMALY,
    ],
  },
  {
    name: "Topologie, Réseau & Inter-Tirages",
    keys: [
      AlgoKey.SPATIAL,
      AlgoKey.AFFINITY,
      AlgoKey.NETWORK_CORRELATION,
      AlgoKey.ECHO_STATE,
      AlgoKey.DERIVED_NEIGHBOR,
      AlgoKey.JACCARD,
      AlgoKey.INTER_DRAW_RESONANCE,
      AlgoKey.MACHINE_TRANSFER,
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
  py2: number,
  drawName?: string,
  hasMachine: boolean = true
): AlgoWeights => {
  const modulated: Record<string, number> = {};
  const floorScale = 1 / ALGO_SEQUENCE.length;

  ALGO_SEQUENCE.forEach((key, idx) => {
    if (key === AlgoKey.MACHINE_TRANSFER && !hasMachine) {
      modulated[key] = 0;
      return;
    }
    const t = idx / Math.max(1, ALGO_SEQUENCE.length - 1);
    const bezierFactor = solveBezierY(t, px1, py1, px2, py2);
    const baseVal = typeof base[key] === "number" ? base[key] : floorScale;
    modulated[key] = baseVal * (floorScale + (2 - floorScale) * bezierFactor);
  });

  if (drawName) {
    return sanitizeWeightsForDraw(drawName, modulated as AlgoWeights);
  }

  const sum = Object.values(modulated).reduce((a, b) => a + b, 0) || 1;
  const normalized: Record<string, number> = {};
  ALGO_SEQUENCE.forEach((k) => {
    normalized[k] = parseFloat((modulated[k] / sum).toFixed(6));
  });
  return normalized as AlgoWeights;
};

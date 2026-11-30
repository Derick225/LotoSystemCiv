import { HYPERGEOMETRIC_5_90 } from "../../../services/backtest/framework";
import { LOTTERY_CONSTANTS } from "../../../services/lotteryService";

// Encodage visuel continu d'une métrique 0-100 : teinte ambre (45°) → émeraude (160°).
// Interpolation purement graphique, aucun seuil de décision.
export const metricHue = (value: number): string =>
  `hsl(${45 + Math.max(0, Math.min(100, value)) * 1.15} 85% 55%)`;

// Teinte barycentrique du régime : mélange RGB pondéré par les probabilités mesurées
// (émeraude = stable, ambre = transition, rose = chaotique).
export const regimeTint = (
  p?: { stable: number; transition: number; chaotic: number }
): string => {
  if (!p) return "#94a3b8";
  const total = p.stable + p.transition + p.chaotic || 1;
  const mix = (a: number, b: number, c: number) =>
    Math.round((p.stable * a + p.transition * b + p.chaotic * c) / total);
  return `rgb(${mix(16, 245, 244)}, ${mix(185, 158, 63)}, ${mix(129, 11, 94)})`;
};

// Référence exacte d'un tirage équitable 5/90, dérivée de la loi hypergéométrique.
export const NULL_EXPECTED_HITS = Object.entries(HYPERGEOMETRIC_5_90).reduce(
  (acc, [k, p]) => acc + Number(k) * p,
  0
);

export const NULL_PROB_AT_LEAST_2 =
  1 - HYPERGEOMETRIC_5_90[0] - HYPERGEOMETRIC_5_90[1];

// Tolérance FDR dérivée de la structure combinatoire 5/90 (aucun seuil arbitraire).
export const NEUTRAL_FDR_TOLERANCE =
  LOTTERY_CONSTANTS.NUMBERS_PER_DRAW / LOTTERY_CONSTANTS.TOTAL_NUMBERS;

export interface ScenarioBacktestStat {
  name: string;
  meanHits: number;
  expectedHits: number;
  ge2Count: number;
  ge2Rate: number;
  nullGe2Rate: number;
  totalHits: number;
  pValue: number | null;
  qValue: number | null;
}

export interface BacktestResultsState {
  trials: number;
  scenariosStats: Record<string, ScenarioBacktestStat>;
  details: Array<{
    drawDate: string;
    actualWinners: number[];
    scenarioHits: Record<string, number>;
  }>;
  bestScenario: string;
}

export interface BacktestVerdictSummary {
  testedCount: number;
  rejected: string[];
  minQ: number | null;
}

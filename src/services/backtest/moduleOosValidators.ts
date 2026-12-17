import { AlgoWeights, DrawResult, Prediction, ScoreComposition, SpectralMetric } from "../../types";
import { AlgoKey, DEFAULT_ALGO_WEIGHTS, RETIRED_ALGO_WEIGHT_KEYS } from "../../shared/prediction.types";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import {
  drawHasMachineNumbers,
  isDrawWithoutMachine,
} from "../../constants";
import { getComplement90, getMirrorNumber } from "../../config/networks";
import { runOrchestrationPipeline } from "../orchestrationService";
import { generateAbbreviatedWheel } from "../combinatoricsService";
import { calculateFusion } from "../fusionService";
import {
  normalizeWeights,
  getDefaultWeights,
  adjustWeightsForRegime,
  type AlgoProofMetric,
} from "../prediction/weightsManager";
import {
  computeSystemInertiaMetrics,
  computeInertiaVectorScores,
  DEFAULT_INERTIA_CALIBRATION,
  type InertiaCalibrationModifiers,
} from "../prediction/systemInertiaEngine";
import { extractDrawNumbers, extractFeatures } from "../prediction/featureExtractor";
import { calculateScores } from "../prediction/scoringEngine";
import {
  deriveSkillShrinkage,
  shrinkProbabilityVector,
} from "../prediction/empiricalSkillCalibration";
import { calculateStatisticalBounds } from "../mathService";
import {
  NULL_BALL_PROB,
  OosStepObservation,
  UnifiedOosBenchmarkMetrics,
  aggregateOosBenchmarkMetrics,
  computeMeanCircularTopologicalLoss,
  computeOosStepBrier,
  measureHistoryRegimeStep,
} from "./oosBenchmarkContract";

export type ClusterKind = "Sprinter" | "Marathonien" | "Dormeur" | "Neutre";
export const CLUSTER_KINDS: readonly ClusterKind[] = [
  "Sprinter",
  "Marathonien",
  "Dormeur",
  "Neutre",
] as const;

const scoresRecordToCalibratedProbabilities = (
  scoresByBall: Record<number, number>
): number[] => {
  const probs = new Array(91).fill(NULL_BALL_PROB);
  probs[0] = 0;

  const vals: number[] = [];
  for (let n = 1; n <= 90; n++) {
    const v = Number(scoresByBall[n]);
    vals.push(Number.isFinite(v) ? v : 0);
  }

  const mean = vals.reduce((a, b) => a + b, 0) / 90;
  const variance =
    vals.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / 90;
  const stdDev = Math.sqrt(variance);
  if (stdDev <= 1e-12) return probs;

  const logisticW = new Array(91).fill(0);
  let sumW = 0;
  for (let n = 1; n <= 90; n++) {
    const z = (vals[n - 1] - mean) / stdDev;
    const w = 1.0 / (1.0 + Math.exp(-z));
    logisticW[n] = w;
    sumW += w;
  }

  if (sumW > 0) {
    for (let n = 1; n <= 90; n++) {
      probs[n] = Math.min(1, Math.max(0, 5.0 * (logisticW[n] / sumW)));
    }
  }
  return probs;
};

/**
 * Calibrateur Empirical-Bayes strictement causal (pas à pas Walk-Forward) :
 * À l'étape s, estime λ_s exclusivement à partir des erreurs OOS passées 0..s-1
 * avant toute observation du tirage cible s, puis contracte p_raw vers 5/90 via James-Stein logistique.
 */
export class CausalOosBayesianCalibrator {
  private readonly rawBriers: number[] = [];
  private readonly nullBriers: number[] = [];
  private readonly uniformVector90: number[];

  constructor() {
    this.uniformVector90 = new Array(90).fill(NULL_BALL_PROB);
  }

  public get stepCount(): number {
    return this.rawBriers.length;
  }

  public getCurrentEstimate(): ReturnType<typeof deriveSkillShrinkage> {
    const s = this.rawBriers.length;
    if (s === 0) {
      return deriveSkillShrinkage({ evaluatedWindows: 0 });
    }
    let sumRaw = 0;
    let sumNull = 0;
    const perStepBss: number[] = new Array(s);
    for (let i = 0; i < s; i++) {
      const r = this.rawBriers[i];
      const n = this.nullBriers[i];
      sumRaw += r;
      sumNull += n;
      perStepBss[i] = n > 0 ? 1 - r / n : 0;
    }
    const cumulativeBss = sumNull > 0 ? 1 - sumRaw / sumNull : 0;
    if (s === 1) {
      return deriveSkillShrinkage({
        evaluatedWindows: 1,
        brierSkillScore: cumulativeBss,
      });
    }
    let meanStepBss = 0;
    for (let i = 0; i < s; i++) meanStepBss += perStepBss[i];
    meanStepBss /= s;
    let varStep = 0;
    for (let i = 0; i < s; i++) {
      const d = perStepBss[i] - meanStepBss;
      varStep += d * d;
    }
    const se = Math.sqrt(varStep / (s * (s - 1)));
    return deriveSkillShrinkage({
      evaluatedWindows: s,
      brierSkillScore: cumulativeBss,
      blockBootstrapBssMean: cumulativeBss,
      blockBootstrapBssStd: Math.max(se, 1 / Math.sqrt(s)),
    });
  }

  /**
   * Retourne les probabilités calibrées (index 1..90) sans connaître la cible courante.
   */
  public calibrateStep(rawProbs91: readonly number[]): {
    calibratedProbs91: number[];
    lambdaApplied: number;
  } {
    const estimate = this.getCurrentEstimate();
    const rawVec90 = new Array<number>(90);
    for (let n = 1; n <= 90; n++) {
      const v = rawProbs91[n];
      rawVec90[n - 1] = Number.isFinite(v) && v > 0 ? v : NULL_BALL_PROB;
    }
    const shrunk90 =
      estimate.shrinkage > 0
        ? shrinkProbabilityVector(rawVec90, estimate.shrinkage)
        : this.uniformVector90;

    const calibratedProbs91 = new Array<number>(91);
    calibratedProbs91[0] = 0;
    for (let n = 1; n <= 90; n++) {
      calibratedProbs91[n] = Math.min(1, Math.max(0, shrunk90[n - 1]));
    }
    return {
      calibratedProbs91,
      lambdaApplied: estimate.shrinkage,
    };
  }

  public evaluateStep(
    rawProbs91: readonly number[],
    actualWinners: readonly number[]
  ): {
    calibratedProbs91: number[];
    brierStep: number;
    nullBrierStep: number;
    lambdaApplied: number;
  } {
    const { calibratedProbs91, lambdaApplied } = this.calibrateStep(rawProbs91);
    const { brierStep, nullBrierStep } = computeOosStepBrier(
      calibratedProbs91,
      actualWinners
    );
    const { brierStep: rawBrierStep } = computeOosStepBrier(
      rawProbs91,
      actualWinners
    );
    this.rawBriers.push(rawBrierStep);
    this.nullBriers.push(nullBrierStep);
    return {
      calibratedProbs91,
      brierStep,
      nullBrierStep,
      lambdaApplied,
    };
  }
}

// ============================================================================
// 1. ORCHESTRATION HARMONIQUE : VALIDATION OOS & MATRICE SOURCE -> CIBLE
// ============================================================================

export type OrchestrationLinkType =
  | "Inertie"
  | "Voisin"
  | "Miroir"
  | "Shadow"
  | "Markov"
  | "Neutre";

export interface OrchestrationLinkCell {
  source: number;
  target: number;
  linkType: OrchestrationLinkType;
  markovTransitions: number;
  intensity: number; // [0..1]
}

export interface OrchestrationLinkMatrix {
  sources: number[];
  targets: number[];
  cells: OrchestrationLinkCell[][];
  axisBreakdown: Array<{
    number: number;
    score: number;
    markov: number;
    structural: number;
    machine: number;
    trend: number;
  }>;
}

export const buildOrchestrationLinkMatrix = (
  prevDrawWinners: number[],
  topCandidates: Array<{ number: number; score: number }>,
  candidatesDetails: Record<number, ScoreComposition> | undefined,
  history: DrawResult[]
): OrchestrationLinkMatrix => {
  const sources = [...new Set(prevDrawWinners)].slice(0, 5);
  const targets = topCandidates.slice(0, 10).map((c) => c.number);

  // Comptage réel des transitions causales source(t+1) -> target(t) dans l'historique
  const transitionCounts = new Map<string, number>();
  let maxMarkov = 1;
  for (let t = 0; t < history.length - 1; t++) {
    const curW = new Set(history[t].gagnants);
    const prevW = history[t + 1].gagnants;
    for (const s of prevW) {
      if (!sources.includes(s)) continue;
      for (const tg of targets) {
        if (curW.has(tg)) {
          const key = `${s}_${tg}`;
          const next = (transitionCounts.get(key) || 0) + 1;
          transitionCounts.set(key, next);
          if (next > maxMarkov) maxMarkov = next;
        }
      }
    }
  }

  const cells: OrchestrationLinkCell[][] = sources.map((src) =>
    targets.map((tgt) => {
      const markovTransitions = transitionCounts.get(`${src}_${tgt}`) || 0;
      const revSrc = Number(String(src).split("").reverse().join(""));
      const isShadow =
        src >= 10 &&
        Number.isFinite(revSrc) &&
        revSrc === tgt &&
        src !== tgt;

      let linkType: OrchestrationLinkType = "Neutre";
      let structuralStrength = 0;

      if (src === tgt) {
        linkType = "Inertie";
        structuralStrength = 1.0;
      } else if (Math.abs(src - tgt) === 1 || (src === 1 && tgt === 90) || (src === 90 && tgt === 1)) {
        linkType = "Voisin";
        structuralStrength = 0.72;
      } else if (src === getComplement90(tgt) || getMirrorNumber(src) === tgt) {
        linkType = "Miroir";
        structuralStrength = 0.84;
      } else if (isShadow) {
        linkType = "Shadow";
        structuralStrength = 0.78;
      } else if (markovTransitions > 0) {
        linkType = "Markov";
      }

      const markovNorm = markovTransitions / Math.max(1, maxMarkov);
      const intensity = Math.min(
        1,
        Math.max(structuralStrength, markovNorm * 0.9)
      );

      return {
        source: src,
        target: tgt,
        linkType,
        markovTransitions,
        intensity: parseFloat(intensity.toFixed(3)),
      };
    })
  );

  const axisBreakdown = topCandidates.slice(0, 10).map((c) => {
    const d = candidatesDetails?.[c.number] ?? {
      markov: 0,
      structural: 0,
      machine: 0,
      trend: 0,
    };
    return {
      number: c.number,
      score: c.score,
      markov: d.markov,
      structural: d.structural,
      machine: d.machine,
      trend: d.trend,
    };
  });

  return { sources, targets, cells, axisBreakdown };
};

export const evaluateOrchestrationWalkForwardOos = (params: {
  drawName: string;
  history: DrawResult[];
  weights: AlgoWeights;
  depth?: number;
}): UnifiedOosBenchmarkMetrics => {
  const clean = purifyHistoryForDraw(params.drawName, params.history);
  if (clean.length < 10) {
    return aggregateOosBenchmarkMetrics([]);
  }

  const maxEvaluatable = clean.length - 6;
  const evalDepth = Math.max(
    1,
    Math.min(params.depth ?? 25, maxEvaluatable)
  );
  const steps: OosStepObservation[] = [];
  const calibrator = new CausalOosBayesianCalibrator();

  for (let j = evalDepth; j >= 1; j--) {
    const targetDraw = clean[j - 1];
    const pastHistory = clean.slice(j);
    if (!targetDraw || pastHistory.length < 5) continue;

    const pipeline = runOrchestrationPipeline(pastHistory, params.weights);
    if (!pipeline) continue;

    const predicted = [...pipeline.top5].sort((a, b) => a - b);
    const actual = targetDraw.gagnants;
    const hits = predicted.filter((n) => actual.includes(n));

    const rawProbs = scoresRecordToCalibratedProbabilities(
      pipeline.calibratedScores
    );
    const { brierStep, nullBrierStep } = calibrator.evaluateStep(
      rawProbs,
      actual
    );
    const { hurstStep, entropyStep } = measureHistoryRegimeStep(pastHistory);

    steps.push({
      stepIndex: steps.length + 1,
      drawDate: targetDraw.date,
      predicted,
      actual,
      hits,
      hitCount: hits.length,
      brierStep,
      nullBrierStep,
      topologicalLoss: computeMeanCircularTopologicalLoss(predicted, actual),
      hurstStep,
      entropyStep,
    });
  }

  return aggregateOosBenchmarkMetrics(steps);
};

// ============================================================================
// 2. COMBINAISONS & WHEELING : VALIDATION OOS & MATRICE DE COUVERTURE PAIRES
// ============================================================================

export type WheelStrategyKey = "nexus_simplex" | "entropy_optimal" | "reduced";

export interface PoolPairCoverageMatrix {
  pool: number[];
  counts: number[][];
  maxCount: number;
  coveredPairsCount: number;
  totalPossiblePairs: number;
  pairCoveragePct: number;
}

export const buildPoolPairCoverageMatrix = (
  poolNumbers: number[],
  tickets: Array<{ numbers: number[] }>
): PoolPairCoverageMatrix => {
  const pool = [...new Set(poolNumbers)]
    .filter((n) => n >= 1 && n <= 90)
    .sort((a, b) => a - b);
  const n = pool.length;
  const idxMap = new Map<number, number>();
  pool.forEach((num, idx) => idxMap.set(num, idx));

  const counts: number[][] = Array.from({ length: n }, () =>
    new Array(n).fill(0)
  );
  let maxCount = 0;

  for (const t of tickets) {
    const valid = t.numbers.filter((num) => idxMap.has(num));
    for (let i = 0; i < valid.length; i++) {
      const a = idxMap.get(valid[i])!;
      counts[a][a]++;
      if (counts[a][a] > maxCount) maxCount = counts[a][a];
      for (let j = i + 1; j < valid.length; j++) {
        const b = idxMap.get(valid[j])!;
        counts[a][b]++;
        counts[b][a]++;
        if (counts[a][b] > maxCount) maxCount = counts[a][b];
      }
    }
  }

  let coveredPairsCount = 0;
  const totalPossiblePairs = (n * (n - 1)) / 2;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (counts[i][j] > 0) coveredPairsCount++;
    }
  }

  const pairCoveragePct =
    totalPossiblePairs > 0
      ? parseFloat(((coveredPairsCount / totalPossiblePairs) * 100).toFixed(1))
      : 0;

  return {
    pool,
    counts,
    maxCount,
    coveredPairsCount,
    totalPossiblePairs,
    pairCoveragePct,
  };
};

export interface CombinationsWalkForwardResult {
  metricsByStrategy: Record<WheelStrategyKey, UnifiedOosBenchmarkMetrics>;
  bestTicketHitRateByStrategy: Record<WheelStrategyKey, number>;
  meanTicketsByStrategy: Record<WheelStrategyKey, number>;
}

export const evaluateCombinationsWalkForwardOos = (params: {
  drawName: string;
  history: DrawResult[];
  weights: AlgoWeights;
  poolSize?: number;
  guarantee?: 3 | 4 | 5;
  depth?: number;
}): CombinationsWalkForwardResult => {
  const clean = purifyHistoryForDraw(params.drawName, params.history);
  const strategies: WheelStrategyKey[] = [
    "nexus_simplex",
    "entropy_optimal",
    "reduced",
  ];

  const emptyMetrics = aggregateOosBenchmarkMetrics([]);
  const result: CombinationsWalkForwardResult = {
    metricsByStrategy: {
      nexus_simplex: emptyMetrics,
      entropy_optimal: emptyMetrics,
      reduced: emptyMetrics,
    },
    bestTicketHitRateByStrategy: {
      nexus_simplex: 0,
      entropy_optimal: 0,
      reduced: 0,
    },
    meanTicketsByStrategy: {
      nexus_simplex: 0,
      entropy_optimal: 0,
      reduced: 0,
    },
  };

  if (clean.length < 12) return result;

  // Taille de pool bornée pour un benchmark OOS rapide et exact sur guarantee<=3
  const effectivePoolSize = Math.max(6, Math.min(9, params.poolSize ?? 8));
  const effectiveGuarantee = Math.min(3, params.guarantee ?? 3);
  const evalDepth = Math.max(
    1,
    Math.min(params.depth ?? 18, clean.length - 6)
  );

  const stepsByStrat: Record<WheelStrategyKey, OosStepObservation[]> = {
    nexus_simplex: [],
    entropy_optimal: [],
    reduced: [],
  };
  const calibratorByStrat: Record<WheelStrategyKey, CausalOosBayesianCalibrator> = {
    nexus_simplex: new CausalOosBayesianCalibrator(),
    entropy_optimal: new CausalOosBayesianCalibrator(),
    reduced: new CausalOosBayesianCalibrator(),
  };
  const bestHitCountByStrat: Record<WheelStrategyKey, number> = {
    nexus_simplex: 0,
    entropy_optimal: 0,
    reduced: 0,
  };
  const ticketTotalByStrat: Record<WheelStrategyKey, number> = {
    nexus_simplex: 0,
    entropy_optimal: 0,
    reduced: 0,
  };

  for (let j = evalDepth; j >= 1; j--) {
    const targetDraw = clean[j - 1];
    const pastHistory = clean.slice(j);
    if (!targetDraw || pastHistory.length < 5) continue;

    const pipeline = runOrchestrationPipeline(pastHistory, params.weights);
    if (!pipeline) continue;

    const pool = pipeline.top18.slice(0, effectivePoolSize);
    const baseProbs = scoresRecordToCalibratedProbabilities(
      pipeline.calibratedScores
    );
    const actual = targetDraw.gagnants;
    const { hurstStep, entropyStep } = measureHistoryRegimeStep(pastHistory);

    for (const strat of strategies) {
      const { tickets } = generateAbbreviatedWheel(
        pool,
        [],
        5,
        effectiveGuarantee,
        strat,
        baseProbs
      );

      ticketTotalByStrat[strat] += tickets.length;
      const topTicket = tickets[0] ?? pool.slice(0, 5).sort((a, b) => a - b);
      const hits = topTicket.filter((n) => actual.includes(n));

      const hasThreePlusTicket = tickets.some(
        (t) => t.filter((n) => actual.includes(n)).length >= 2
      );
      if (hasThreePlusTicket) bestHitCountByStrat[strat]++;

      // Probabilité calibrée combinant le champ marginal 90D et la densité dans le wheel généré
      const wheelFreq = new Array(91).fill(0);
      for (const t of tickets) {
        for (const num of t) {
          if (num >= 1 && num <= 90) wheelFreq[num]++;
        }
      }
      const wheelProbs = new Array(91).fill(NULL_BALL_PROB);
      wheelProbs[0] = 0;
      let sumMass = 0;
      for (let num = 1; num <= 90; num++) {
        const wheelPresence =
          tickets.length > 0 ? wheelFreq[num] / tickets.length : 0;
        const blended = 0.65 * baseProbs[num] + 0.35 * wheelPresence;
        wheelProbs[num] = blended;
        sumMass += blended;
      }
      if (sumMass > 0) {
        for (let num = 1; num <= 90; num++) {
          wheelProbs[num] = Math.min(1, (wheelProbs[num] / sumMass) * 5.0);
        }
      }

      const { brierStep, nullBrierStep } = calibratorByStrat[strat].evaluateStep(
        wheelProbs,
        actual
      );

      stepsByStrat[strat].push({
        stepIndex: stepsByStrat[strat].length + 1,
        drawDate: targetDraw.date,
        predicted: topTicket,
        actual,
        hits,
        hitCount: hits.length,
        brierStep,
        nullBrierStep,
        topologicalLoss: computeMeanCircularTopologicalLoss(topTicket, actual),
        hurstStep,
        entropyStep,
      });
    }
  }

  for (const strat of strategies) {
    const n = stepsByStrat[strat].length;
    result.metricsByStrategy[strat] = aggregateOosBenchmarkMetrics(
      stepsByStrat[strat]
    );
    result.bestTicketHitRateByStrategy[strat] =
      n > 0
        ? parseFloat(((bestHitCountByStrat[strat] / n) * 100).toFixed(1))
        : 0;
    result.meanTicketsByStrategy[strat] =
      n > 0 ? parseFloat((ticketTotalByStrat[strat] / n).toFixed(1)) : 0;
  }

  return result;
};

// ============================================================================
// 3. CLUSTERING COMPORTEMENTAL : VALIDATION OOS & MATRICE DE TRANSITION 4x4
// ============================================================================

export interface DeterministicClusterMember {
  number: number;
  currentGap: number;
  recentFreq: number;
  cluster: ClusterKind;
}

export const classifyNumbersIntoClustersDeterministic = (
  history: DrawResult[]
): DeterministicClusterMember[] => {
  const totalDraws = history.length;
  const lastSeen = new Array(91).fill(totalDraws);
  const totalCount = new Array(91).fill(0);
  const gapSums = new Array(91).fill(0);
  const gapCounts = new Array(91).fill(0);
  const prevIdx = new Array(91).fill(-1);

  for (let i = 0; i < totalDraws; i++) {
    const winners = history[i]?.gagnants || [];
    for (const num of winners) {
      if (num < 1 || num > 90) continue;
      if (lastSeen[num] === totalDraws) lastSeen[num] = i;
      totalCount[num]++;
      if (prevIdx[num] !== -1) {
        gapSums[num] += i - prevIdx[num];
        gapCounts[num]++;
      }
      prevIdx[num] = i;
    }
  }

  const reg: { number: number; gap: number; freq: number }[] = [];
  for (let num = 1; num <= 90; num++) {
    const avgGap =
      gapCounts[num] > 0
        ? gapSums[num] / gapCounts[num]
        : totalDraws > 0
          ? totalDraws / Math.max(1, totalCount[num])
          : 18.0;
    reg.push({
      number: num,
      gap: lastSeen[num],
      freq: 100 / Math.max(1e-6, avgGap),
    });
  }

  const gapsSorted = reg.map((r) => r.gap).sort((a, b) => a - b);
  const freqsSorted = reg.map((r) => r.freq).sort((a, b) => a - b);
  const getPercentile = (arr: number[], p: number) => {
    const idx = (arr.length - 1) * p;
    const lo = Math.floor(idx);
    const frac = idx - lo;
    if (lo >= arr.length - 1) return arr[lo];
    return arr[lo] + frac * (arr[lo + 1] - arr[lo]);
  };

  const scaleX = getPercentile(gapsSorted, 0.9) || 1;
  const scaleY = getPercentile(freqsSorted, 0.9) || 1;

  const centroids: Record<ClusterKind, { x: number; y: number }> = {
    Sprinter: { x: getPercentile(gapsSorted, 0.1), y: getPercentile(freqsSorted, 0.9) },
    Marathonien: { x: getPercentile(gapsSorted, 0.5), y: getPercentile(freqsSorted, 0.6) },
    Dormeur: { x: getPercentile(gapsSorted, 0.9), y: getPercentile(freqsSorted, 0.1) },
    Neutre: { x: getPercentile(gapsSorted, 0.4), y: getPercentile(freqsSorted, 0.4) },
  };

  let assignments = new Array<ClusterKind>(91).fill("Neutre");
  for (let iter = 0; iter < 15; iter++) {
    const nextAssign = new Array<ClusterKind>(91).fill("Neutre");
    let changed = false;

    for (const r of reg) {
      let best: ClusterKind = "Neutre";
      let minDist = Infinity;
      for (const k of CLUSTER_KINDS) {
        const c = centroids[k];
        const dx = (r.gap - c.x) / scaleX;
        const dy = (r.freq - c.y) / scaleY;
        const d2 = dx * dx + dy * dy;
        if (d2 < minDist) {
          minDist = d2;
          best = k;
        }
      }
      nextAssign[r.number] = best;
      if (assignments[r.number] !== best) changed = true;
    }
    assignments = nextAssign;
    if (!changed) break;

    for (const k of CLUSTER_KINDS) {
      let sx = 0;
      let sy = 0;
      let cnt = 0;
      for (const r of reg) {
        if (assignments[r.number] === k) {
          sx += r.gap;
          sy += r.freq;
          cnt++;
        }
      }
      if (cnt > 0) {
        centroids[k] = { x: sx / cnt, y: sy / cnt };
      }
    }
  }

  return reg.map((r) => ({
    number: r.number,
    currentGap: r.gap,
    recentFreq: parseFloat(r.freq.toFixed(2)),
    cluster: assignments[r.number],
  }));
};

export interface ClusterTransitionMatrixCell {
  from: ClusterKind;
  to: ClusterKind;
  count: number;
  probabilityPct: number;
  liftVsMarginal: number;
}

export interface ClusterTransitionMatrix {
  cells: Record<ClusterKind, Record<ClusterKind, ClusterTransitionMatrixCell>>;
  winnerCaptureLift: Record<
    ClusterKind,
    { capturedWinners: number; expectedByShare: number; lift: number; captureRatePct: number }
  >;
  evaluatedSteps: number;
}

export const computeClusterTransitionMatrix = (
  drawName: string,
  history: DrawResult[],
  depth: number = 30
): ClusterTransitionMatrix => {
  const clean = purifyHistoryForDraw(drawName, history);
  const initCell = (from: ClusterKind, to: ClusterKind): ClusterTransitionMatrixCell => ({
    from,
    to,
    count: 0,
    probabilityPct: 0,
    liftVsMarginal: 1,
  });

  const cells = {} as Record<ClusterKind, Record<ClusterKind, ClusterTransitionMatrixCell>>;
  const winnerCaptureLift = {} as ClusterTransitionMatrix["winnerCaptureLift"];
  for (const c1 of CLUSTER_KINDS) {
    cells[c1] = {} as Record<ClusterKind, ClusterTransitionMatrixCell>;
    for (const c2 of CLUSTER_KINDS) {
      cells[c1][c2] = initCell(c1, c2);
    }
    winnerCaptureLift[c1] = {
      capturedWinners: 0,
      expectedByShare: 0,
      lift: 1,
      captureRatePct: 0,
    };
  }

  if (clean.length < 10) {
    return { cells, winnerCaptureLift, evaluatedSteps: 0 };
  }

  const stepsCount = Math.min(depth, clean.length - 6);
  const fromTotals: Record<ClusterKind, number> = {
    Sprinter: 0,
    Marathonien: 0,
    Dormeur: 0,
    Neutre: 0,
  };
  const toTotals: Record<ClusterKind, number> = {
    Sprinter: 0,
    Marathonien: 0,
    Dormeur: 0,
    Neutre: 0,
  };
  let grandTotal = 0;
  let totalWinnersEvaluated = 0;

  for (let j = stepsCount; j >= 1; j--) {
    const prevSlice = clean.slice(j);
    const nextSlice = clean.slice(j - 1);
    const targetWinners = new Set(clean[j - 1].gagnants);

    const prevMap = classifyNumbersIntoClustersDeterministic(prevSlice);
    const nextMap = classifyNumbersIntoClustersDeterministic(nextSlice);

    const clusterShareCount: Record<ClusterKind, number> = {
      Sprinter: 0,
      Marathonien: 0,
      Dormeur: 0,
      Neutre: 0,
    };
    for (const m of prevMap) {
      clusterShareCount[m.cluster]++;
    }

    for (let n = 1; n <= 90; n++) {
      const cFrom = prevMap[n - 1].cluster;
      const cTo = nextMap[n - 1].cluster;
      cells[cFrom][cTo].count++;
      fromTotals[cFrom]++;
      toTotals[cTo]++;
      grandTotal++;

      if (targetWinners.has(n)) {
        winnerCaptureLift[cFrom].capturedWinners++;
        totalWinnersEvaluated++;
      }
    }

    for (const k of CLUSTER_KINDS) {
      winnerCaptureLift[k].expectedByShare +=
        (clusterShareCount[k] / 90) * clean[j - 1].gagnants.length;
    }
  }

  for (const c1 of CLUSTER_KINDS) {
    const rowSum = fromTotals[c1];
    for (const c2 of CLUSTER_KINDS) {
      const cnt = cells[c1][c2].count;
      const pTrans = rowSum > 0 ? cnt / rowSum : 0;
      const pMarginal = grandTotal > 0 ? toTotals[c2] / grandTotal : 0.25;
      cells[c1][c2].probabilityPct = parseFloat((pTrans * 100).toFixed(1));
      cells[c1][c2].liftVsMarginal =
        pMarginal > 0 ? parseFloat((pTrans / pMarginal).toFixed(2)) : 1;
    }

    const cap = winnerCaptureLift[c1];
    cap.lift =
      cap.expectedByShare > 0
        ? parseFloat((cap.capturedWinners / cap.expectedByShare).toFixed(2))
        : 1;
    cap.captureRatePct =
      totalWinnersEvaluated > 0
        ? parseFloat(((cap.capturedWinners / totalWinnersEvaluated) * 100).toFixed(1))
        : 0;
  }

  return { cells, winnerCaptureLift, evaluatedSteps: stepsCount };
};

export interface ClusteringWalkForwardResult {
  metricsByCluster: Record<ClusterKind, UnifiedOosBenchmarkMetrics>;
  rankedClusters: Array<{ cluster: ClusterKind; metrics: UnifiedOosBenchmarkMetrics }>;
  transitionMatrix: ClusterTransitionMatrix;
}

export const evaluateClusteringWalkForwardOos = (params: {
  drawName: string;
  history: DrawResult[];
  depth?: number;
}): ClusteringWalkForwardResult => {
  const clean = purifyHistoryForDraw(params.drawName, params.history);
  const empty = aggregateOosBenchmarkMetrics([]);
  const metricsByCluster: Record<ClusterKind, UnifiedOosBenchmarkMetrics> = {
    Sprinter: empty,
    Marathonien: empty,
    Dormeur: empty,
    Neutre: empty,
  };

  const evalDepth = Math.max(
    1,
    Math.min(params.depth ?? 25, clean.length - 6)
  );
  const transitionMatrix = computeClusterTransitionMatrix(
    params.drawName,
    clean,
    evalDepth
  );

  if (clean.length < 10) {
    return {
      metricsByCluster,
      rankedClusters: CLUSTER_KINDS.map((cluster) => ({
        cluster,
        metrics: empty,
      })),
      transitionMatrix,
    };
  }

  const stepsByCluster: Record<ClusterKind, OosStepObservation[]> = {
    Sprinter: [],
    Marathonien: [],
    Dormeur: [],
    Neutre: [],
  };
  const calibratorByCluster: Record<ClusterKind, CausalOosBayesianCalibrator> = {
    Sprinter: new CausalOosBayesianCalibrator(),
    Marathonien: new CausalOosBayesianCalibrator(),
    Dormeur: new CausalOosBayesianCalibrator(),
    Neutre: new CausalOosBayesianCalibrator(),
  };

  for (let j = evalDepth; j >= 1; j--) {
    const targetDraw = clean[j - 1];
    const pastHistory = clean.slice(j);
    if (!targetDraw || pastHistory.length < 5) continue;

    const members = classifyNumbersIntoClustersDeterministic(pastHistory);
    const actual = targetDraw.gagnants;
    const { hurstStep, entropyStep } = measureHistoryRegimeStep(pastHistory);

    for (const cluster of CLUSTER_KINDS) {
      const inCluster = members.filter((m) => m.cluster === cluster);
      const pool = inCluster.length >= 5 ? inCluster : members;
      const ordered = [...pool].sort(
        (a, b) => b.recentFreq - a.recentFreq || a.currentGap - b.currentGap
      );
      const predicted = ordered
        .slice(0, 5)
        .map((m) => m.number)
        .sort((a, b) => a - b);
      const hits = predicted.filter((n) => actual.includes(n));

      // Vecteur 90D continu : appartenance au cluster + score de régularité centré
      const rawScores: Record<number, number> = {};
      for (const m of members) {
        const memberBoost = m.cluster === cluster ? 1.0 : 0.0;
        rawScores[m.number] =
          memberBoost + 0.25 * Math.tanh(m.recentFreq / 10) - 0.1 * Math.tanh(m.currentGap / 30);
      }
      const rawProbs = scoresRecordToCalibratedProbabilities(rawScores);
      const { brierStep, nullBrierStep } = calibratorByCluster[cluster].evaluateStep(
        rawProbs,
        actual
      );

      stepsByCluster[cluster].push({
        stepIndex: stepsByCluster[cluster].length + 1,
        drawDate: targetDraw.date,
        predicted,
        actual,
        hits,
        hitCount: hits.length,
        brierStep,
        nullBrierStep,
        topologicalLoss: computeMeanCircularTopologicalLoss(predicted, actual),
        hurstStep,
        entropyStep,
      });
    }
  }

  for (const cluster of CLUSTER_KINDS) {
    metricsByCluster[cluster] = aggregateOosBenchmarkMetrics(
      stepsByCluster[cluster]
    );
  }

  const rankedClusters = [...CLUSTER_KINDS]
    .map((cluster) => ({ cluster, metrics: metricsByCluster[cluster] }))
    .sort((a, b) => b.metrics.brierSkillPct - a.metrics.brierSkillPct);

  return {
    metricsByCluster,
    rankedClusters,
    transitionMatrix,
  };
};

// ============================================================================
// 4. TRANSFERT MACHINE -> GAGNANTS : VALIDATION OOS & MATRICE INTERACTIVE
// ============================================================================

export interface MachineMatrixCell {
  machineNum: number;
  winnerNum: number;
  l1Count: number;
  l2Count: number;
  l3Count: number;
  mirrorMatch: boolean;
  totalCount: number;
  conversionRatePct: number;
  liftVsNull: number;
}

export interface MachineInteractiveMatrix {
  hasMachineData: boolean;
  machineNumbers: number[];
  winnerCandidates: number[];
  cells: MachineMatrixCell[][];
}

export const buildMachineTransferInteractiveMatrix = (
  drawName: string,
  rawHistory: DrawResult[]
): MachineInteractiveMatrix => {
  if (isDrawWithoutMachine(drawName)) {
    return {
      hasMachineData: false,
      machineNumbers: [],
      winnerCandidates: [],
      cells: [],
    };
  }
  const clean = purifyHistoryForDraw(drawName, rawHistory);
  if (!drawHasMachineNumbers(drawName, clean) || clean.length < 4) {
    return {
      hasMachineData: false,
      machineNumbers: [],
      winnerCandidates: [],
      cells: [],
    };
  }

  const latestMachine = extractDrawNumbers(clean[0]).machine;
  const machineApps = new Array(91).fill(0);
  const l1 = Array.from({ length: 91 }, () => new Array(91).fill(0));
  const l2 = Array.from({ length: 91 }, () => new Array(91).fill(0));
  const l3 = Array.from({ length: 91 }, () => new Array(91).fill(0));
  const candidateScores = new Float64Array(91);

  for (let t = 0; t < clean.length - 1; t++) {
    const curW = extractDrawNumbers(clean[t]).winners;
    const prev1M = extractDrawNumbers(clean[t + 1]).machine;
    for (const m of prev1M) {
      machineApps[m]++;
      for (const w of curW) {
        l1[m][w]++;
        candidateScores[w] += 1.0;
      }
    }
    if (t < clean.length - 2) {
      const prev2M = extractDrawNumbers(clean[t + 2]).machine;
      for (const m of prev2M) {
        for (const w of curW) {
          l2[m][w]++;
          candidateScores[w] += 0.5;
        }
      }
    }
    if (t < clean.length - 3) {
      const prev3M = extractDrawNumbers(clean[t + 3]).machine;
      for (const m of prev3M) {
        for (const w of curW) {
          l3[m][w]++;
          candidateScores[w] += 0.25;
        }
      }
    }
  }

  // Sources : plateau machine le plus récent + meilleurs transmetteurs historiques
  const topHistoricalM = Array.from({ length: 90 }, (_, i) => i + 1)
    .filter((n) => machineApps[n] > 0)
    .sort((a, b) => machineApps[b] - machineApps[a])
    .slice(0, 6);
  const machineNumbers = [...new Set([...latestMachine, ...topHistoricalM])].slice(
    0,
    8
  );

  // Cibles : numéros à plus forte intensité depuis les machineNumbers
  const targetRank = Array.from({ length: 90 }, (_, i) => i + 1)
    .map((w) => {
      let localScore = 0;
      for (const m of machineNumbers) {
        localScore += l1[m][w] * 1.0 + l2[m][w] * 0.6 + l3[m][w] * 0.35;
        if (m === w || getMirrorNumber(m) === w || getComplement90(m) === w) {
          localScore += 0.75;
        }
      }
      return { w, score: localScore + candidateScores[w] * 0.01 };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 10)
    .map((x) => x.w);

  const cells: MachineMatrixCell[][] = machineNumbers.map((m) =>
    targetRank.map((w) => {
      const apps = Math.max(1, machineApps[m]);
      const c1 = l1[m][w];
      const c2 = l2[m][w];
      const c3 = l3[m][w];
      const totalCount = c1 + c2 + c3;
      const conversionRatePct = parseFloat(((c1 / apps) * 100).toFixed(1));
      const pObserved = c1 / apps;
      const liftVsNull = parseFloat((pObserved / NULL_BALL_PROB).toFixed(2));
      const mirrorMatch =
        m === w || getMirrorNumber(m) === w || getComplement90(m) === w;
      return {
        machineNum: m,
        winnerNum: w,
        l1Count: c1,
        l2Count: c2,
        l3Count: c3,
        mirrorMatch,
        totalCount,
        conversionRatePct,
        liftVsNull,
      };
    })
  );

  return {
    hasMachineData: true,
    machineNumbers,
    winnerCandidates: targetRank,
    cells,
  };
};

export interface MachineTransferOosValidation {
  hasMachineData: boolean;
  metrics: UnifiedOosBenchmarkMetrics;
  l1HitRatePct: number;
  meanDirectHitsPerDraw: number;
}

export const evaluateMachineTransferWalkForwardOos = (params: {
  drawName: string;
  history: DrawResult[];
  depth?: number;
}): MachineTransferOosValidation => {
  if (isDrawWithoutMachine(params.drawName)) {
    return {
      hasMachineData: false,
      metrics: aggregateOosBenchmarkMetrics([]),
      l1HitRatePct: 0,
      meanDirectHitsPerDraw: 0,
    };
  }

  const clean = purifyHistoryForDraw(params.drawName, params.history);
  if (!drawHasMachineNumbers(params.drawName, clean) || clean.length < 10) {
    return {
      hasMachineData: false,
      metrics: aggregateOosBenchmarkMetrics([]),
      l1HitRatePct: 0,
      meanDirectHitsPerDraw: 0,
    };
  }

  const evalDepth = Math.max(
    1,
    Math.min(params.depth ?? 25, clean.length - 6)
  );
  const steps: OosStepObservation[] = [];
  const calibrator = new CausalOosBayesianCalibrator();
  let directHitsSum = 0;
  let stepsWithDirectHit = 0;

  for (let j = evalDepth; j >= 1; j--) {
    const targetDraw = clean[j - 1];
    const pastHistory = clean.slice(j);
    if (!targetDraw || pastHistory.length < 5) continue;

    const prevMachine = extractDrawNumbers(pastHistory[0]).machine;
    if (prevMachine.length === 0) continue;

    const machineApps = new Array(91).fill(0);
    const directConv = new Array(91).fill(0);
    const crossFromPrev = new Float64Array(91);

    for (let t = 0; t < pastHistory.length - 1; t++) {
      const curW = extractDrawNumbers(pastHistory[t]).winners;
      const prevM = extractDrawNumbers(pastHistory[t + 1]).machine;
      const curSet = new Set(curW);
      for (const m of prevM) {
        machineApps[m]++;
        if (curSet.has(m)) directConv[m]++;
        if (prevMachine.includes(m)) {
          for (const w of curW) {
            crossFromPrev[w] += 1.0 / Math.max(1, prevM.length);
          }
        }
      }
    }

    const rawScores: Record<number, number> = {};
    for (let n = 1; n <= 90; n++) {
      let score = crossFromPrev[n];
      if (prevMachine.includes(n)) {
        const conv =
          machineApps[n] > 0 ? directConv[n] / machineApps[n] : NULL_BALL_PROB;
        score += 2.0 + conv * 5.0;
      }
      for (const m of prevMachine) {
        if (getMirrorNumber(m) === n || getComplement90(m) === n) {
          score += 0.9;
        }
        if (Math.abs(m - n) === 1) {
          score += 0.5;
        }
      }
      rawScores[n] = score;
    }

    const predicted = Object.entries(rawScores)
      .sort((a, b) => b[1] - a[1] || Number(a[0]) - Number(b[0]))
      .slice(0, 5)
      .map((e) => Number(e[0]))
      .sort((a, b) => a - b);

    const actual = targetDraw.gagnants;
    const hits = predicted.filter((n) => actual.includes(n));
    const directHits = prevMachine.filter((m) => actual.includes(m)).length;
    directHitsSum += directHits;
    if (directHits > 0) stepsWithDirectHit++;

    // Calibration bayésienne empirique causale vers H0 proportionnellement à l'évidence
    const rawProbs = scoresRecordToCalibratedProbabilities(rawScores);
    const { brierStep, nullBrierStep } = calibrator.evaluateStep(
      rawProbs,
      actual
    );
    const { hurstStep, entropyStep } = measureHistoryRegimeStep(pastHistory);

    steps.push({
      stepIndex: steps.length + 1,
      drawDate: targetDraw.date,
      predicted,
      actual,
      hits,
      hitCount: hits.length,
      brierStep,
      nullBrierStep,
      topologicalLoss: computeMeanCircularTopologicalLoss(predicted, actual),
      hurstStep,
      entropyStep,
    });
  }

  const metrics = aggregateOosBenchmarkMetrics(steps);
  const n = steps.length || 1;
  return {
    hasMachineData: true,
    metrics,
    l1HitRatePct: parseFloat(((stepsWithDirectHit / n) * 100).toFixed(1)),
    meanDirectHitsPerDraw: parseFloat((directHitsSum / n).toFixed(3)),
  };
};

// ============================================================================
// 5. FUSION TRIPARTITE : VALIDATION WALK-FORWARD CAUSALE
// ============================================================================

const computeCausalSpectralSnapshot = (
  pastHistory: DrawResult[]
): SpectralMetric[] => {
  const count = new Array(91).fill(0);
  const limit = Math.min(pastHistory.length, 40);
  for (let i = 0; i < limit; i++) {
    const decay = Math.exp(-i / Math.max(5, limit / 2));
    for (const num of pastHistory[i].gagnants) {
      if (num >= 1 && num <= 90) count[num] += decay;
    }
  }
  let totalDecay = 0;
  for (let num = 1; num <= 90; num++) totalDecay += count[num];
  const meanDecay = totalDecay / 90;

  const metrics: SpectralMetric[] = [];
  for (let num = 1; num <= 90; num++) {
    metrics.push({
      number: num,
      energy: parseFloat((count[num] * 10).toFixed(3)),
      dominantPeriod: 18,
      resonance: count[num] > meanDecay,
    });
  }
  return metrics;
};

export const evaluateFusionWalkForwardOos = (params: {
  drawName: string;
  history: DrawResult[];
  weights: AlgoWeights;
  biases: { logic: number; physics: number; intuition: number };
  fusionMethod: "map" | "balanced" | "harmonic_consensus" | "quantum_bayesian";
  depth?: number;
}): UnifiedOosBenchmarkMetrics => {
  const clean = purifyHistoryForDraw(params.drawName, params.history);
  if (clean.length < 10) return aggregateOosBenchmarkMetrics([]);

  const evalDepth = Math.max(
    1,
    Math.min(params.depth ?? 18, clean.length - 6)
  );
  const steps: OosStepObservation[] = [];
  const calibrator = new CausalOosBayesianCalibrator();

  for (let j = evalDepth; j >= 1; j--) {
    const targetDraw = clean[j - 1];
    const pastHistory = clean.slice(j);
    if (!targetDraw || pastHistory.length < 5) continue;

    const spectralSnap = computeCausalSpectralSnapshot(pastHistory);
    const fusion = calculateFusion(
      pastHistory,
      [],
      spectralSnap,
      null,
      params.weights,
      params.biases,
      params.fusionMethod,
      params.drawName
    );

    const scoreRecord: Record<number, number> = {};
    for (let n = 1; n <= 90; n++) scoreRecord[n] = 0;
    for (const cn of fusion.convergedNumbers) {
      scoreRecord[cn.number] = cn.score;
    }

    const predicted = [...fusion.finalTicket].sort((a, b) => a - b);
    const actual = targetDraw.gagnants;
    const hits = predicted.filter((n) => actual.includes(n));
    const rawProbs = scoresRecordToCalibratedProbabilities(scoreRecord);
    const { brierStep, nullBrierStep } = calibrator.evaluateStep(
      rawProbs,
      actual
    );
    const { hurstStep, entropyStep } = measureHistoryRegimeStep(pastHistory);

    steps.push({
      stepIndex: steps.length + 1,
      drawDate: targetDraw.date,
      predicted,
      actual,
      hits,
      hitCount: hits.length,
      brierStep,
      nullBrierStep,
      topologicalLoss: computeMeanCircularTopologicalLoss(predicted, actual),
      hurstStep,
      entropyStep,
    });
  }

  return aggregateOosBenchmarkMetrics(steps);
};

// ============================================================================
// 6. DÉRIVE ADN : COMPARATEUR WALK-FORWARD (BASE vs PROPOSÉ vs EPIGENOME)
// ============================================================================

export interface DriftCalibrationOosPreview {
  baselineMetrics: UnifiedOosBenchmarkMetrics;
  calibratedMetrics: UnifiedOosBenchmarkMetrics;
  epigenomeMetrics: UnifiedOosBenchmarkMetrics | null;
  hitLiftDelta: number;
  brierSkillDeltaPct: number;
}

export const evaluateDriftCalibrationWalkForwardOos = (params: {
  drawName: string;
  history: DrawResult[];
  baselineWeights: AlgoWeights;
  calibratedWeights: AlgoWeights;
  epigenomeWeights?: AlgoWeights | null;
  depth?: number;
}): DriftCalibrationOosPreview => {
  const clean = purifyHistoryForDraw(params.drawName, params.history);
  const depth = Math.max(1, Math.min(params.depth ?? 20, clean.length - 6));

  const baselineMetrics = evaluateOrchestrationWalkForwardOos({
    drawName: params.drawName,
    history: clean,
    weights: normalizeWeights(params.baselineWeights || getDefaultWeights()),
    depth,
  });

  const calibratedMetrics = evaluateOrchestrationWalkForwardOos({
    drawName: params.drawName,
    history: clean,
    weights: normalizeWeights(params.calibratedWeights || getDefaultWeights()),
    depth,
  });

  const epigenomeMetrics = params.epigenomeWeights
    ? evaluateOrchestrationWalkForwardOos({
        drawName: params.drawName,
        history: clean,
        weights: normalizeWeights(params.epigenomeWeights),
        depth,
      })
    : null;

  return {
    baselineMetrics,
    calibratedMetrics,
    epigenomeMetrics,
    hitLiftDelta: parseFloat(
      (calibratedMetrics.hitLift - baselineMetrics.hitLift).toFixed(4)
    ),
    brierSkillDeltaPct: parseFloat(
      (calibratedMetrics.brierSkillPct - baselineMetrics.brierSkillPct).toFixed(2)
    ),
  };
};

// ============================================================================
// 7. ORACLE BASE (DÉTERMINISTE & XAP) : VALIDATION OOS & MATRICE NUMÉRO × CANAL
// ============================================================================

export interface OracleBaseOosComparison {
  activeMetrics: UnifiedOosBenchmarkMetrics;
  uniformPriorMetrics: UnifiedOosBenchmarkMetrics;
  epigenomeMetrics: UnifiedOosBenchmarkMetrics | null;
  effectiveWeights: AlgoWeights;
  hitLiftDeltaVsPrior: number;
  brierSkillDeltaVsPriorPct: number;
}

export const applyQuantumWeightRelaxation = (
  weights: AlgoWeights,
  resolvedNoiseLevel: number,
  hasMachine: boolean
): AlgoWeights => {
  const cleanBase: AlgoWeights = { ...DEFAULT_ALGO_WEIGHTS, ...weights };
  const keys = (Object.values(AlgoKey) as AlgoKey[]).filter(
    (k) => !RETIRED_ALGO_WEIGHT_KEYS.has(k) && (hasMachine || k !== AlgoKey.MACHINE_TRANSFER)
  );
  const mixingFactor = Math.max(0, Math.min(0.8, resolvedNoiseLevel * 0.15));
  const uniformWeight = 1.0 / Math.max(1, keys.length);
  const relaxed: AlgoWeights = { ...cleanBase };
  for (const k of Object.values(AlgoKey)) {
    if (RETIRED_ALGO_WEIGHT_KEYS.has(k) || (!hasMachine && k === AlgoKey.MACHINE_TRANSFER)) {
      relaxed[k] = 0;
      continue;
    }
    const orig = Number(cleanBase[k]) || 0;
    relaxed[k] = orig * (1 - mixingFactor) + uniformWeight * mixingFactor;
  }
  return normalizeWeights(relaxed);
};

export const evaluateOracleBaseWalkForwardOos = async (params: {
  drawName: string;
  history: DrawResult[];
  weights: AlgoWeights;
  temporalDepth?: number;
  quantumMode?: boolean;
  resolvedNoiseLevel?: number;
  epigenomeWeights?: AlgoWeights | null;
  depth?: number;
}): Promise<OracleBaseOosComparison> => {
  const clean = purifyHistoryForDraw(params.drawName, params.history);
  const empty = aggregateOosBenchmarkMetrics([]);
  const hasMachine = drawHasMachineNumbers(params.drawName, clean);

  const sanitizedActive = { ...DEFAULT_ALGO_WEIGHTS, ...(params.weights || {}) };
  if (!hasMachine) sanitizedActive[AlgoKey.MACHINE_TRANSFER] = 0;
  const effectiveWeights = params.quantumMode
    ? applyQuantumWeightRelaxation(
        sanitizedActive,
        params.resolvedNoiseLevel ?? 0.5,
        hasMachine
      )
    : normalizeWeights(sanitizedActive);

  if (clean.length < 10) {
    return {
      activeMetrics: empty,
      uniformPriorMetrics: empty,
      epigenomeMetrics: params.epigenomeWeights ? empty : null,
      effectiveWeights,
      hitLiftDeltaVsPrior: 0,
      brierSkillDeltaVsPriorPct: 0,
    };
  }

  const sanitizedUniform = { ...DEFAULT_ALGO_WEIGHTS };
  if (!hasMachine) sanitizedUniform[AlgoKey.MACHINE_TRANSFER] = 0;
  const uniformWeights = normalizeWeights(sanitizedUniform);

  let effectiveEpi: AlgoWeights | null = null;
  if (params.epigenomeWeights) {
    const rawEpi = { ...DEFAULT_ALGO_WEIGHTS, ...params.epigenomeWeights };
    if (!hasMachine) rawEpi[AlgoKey.MACHINE_TRANSFER] = 0;
    effectiveEpi = normalizeWeights(rawEpi);
  }

  const evalDepth = Math.max(1, Math.min(params.depth ?? 20, clean.length - 6));
  const windowDepth = Math.max(10, Math.round(params.temporalDepth ?? 100));

  const activeSteps: OosStepObservation[] = [];
  const uniformSteps: OosStepObservation[] = [];
  const epiSteps: OosStepObservation[] = [];
  const activeCalibrator = new CausalOosBayesianCalibrator();
  const uniformCalibrator = new CausalOosBayesianCalibrator();
  const epiCalibrator = new CausalOosBayesianCalibrator();

  for (let j = evalDepth; j >= 1; j--) {
    const targetDraw = clean[j - 1];
    const pastHistory = clean.slice(j);
    if (!targetDraw || pastHistory.length < 5) continue;

    const bounded = pastHistory.slice(0, windowDepth);
    const features = await extractFeatures(params.drawName, bounded, bounded.length);
    const statisticalBounds = calculateStatisticalBounds(bounded);
    const frequencies: Record<number, number> = {};
    for (const d of bounded) {
      for (const n of d.gagnants) frequencies[n] = (frequencies[n] || 0) + 1;
    }
    const advMetrics = { statisticalBounds, frequencies };

    const { hurstStep, entropyStep } = measureHistoryRegimeStep(pastHistory);
    const actual = targetDraw.gagnants;

    const scoreStep = (
      w: AlgoWeights,
      calibrator: CausalOosBayesianCalibrator
    ): OosStepObservation => {
      const scored = calculateScores(
        features,
        w,
        advMetrics as any,
        bounded,
        0.90,
        params.drawName
      );
      const rawScores: Record<number, number> = {};
      for (const item of scored) {
        rawScores[item.num] = item.score;
      }
      const predicted = scored
        .slice(0, 5)
        .map((s) => s.num)
        .sort((a, b) => a - b);
      const hits = predicted.filter((n) => actual.includes(n));
      const rawProbs = scoresRecordToCalibratedProbabilities(rawScores);
      const { brierStep, nullBrierStep } = calibrator.evaluateStep(rawProbs, actual);
      return {
        stepIndex: 0,
        drawDate: targetDraw.date,
        predicted,
        actual,
        hits,
        hitCount: hits.length,
        brierStep,
        nullBrierStep,
        topologicalLoss: computeMeanCircularTopologicalLoss(predicted, actual),
        hurstStep,
        entropyStep,
      };
    };

    const sActive = scoreStep(effectiveWeights, activeCalibrator);
    sActive.stepIndex = activeSteps.length + 1;
    activeSteps.push(sActive);

    const sUniform = scoreStep(uniformWeights, uniformCalibrator);
    sUniform.stepIndex = uniformSteps.length + 1;
    uniformSteps.push(sUniform);

    if (effectiveEpi) {
      const sEpi = scoreStep(effectiveEpi, epiCalibrator);
      sEpi.stepIndex = epiSteps.length + 1;
      epiSteps.push(sEpi);
    }
  }

  const activeMetrics = aggregateOosBenchmarkMetrics(activeSteps);
  const uniformPriorMetrics = aggregateOosBenchmarkMetrics(uniformSteps);
  const epigenomeMetrics = effectiveEpi ? aggregateOosBenchmarkMetrics(epiSteps) : null;

  return {
    activeMetrics,
    uniformPriorMetrics,
    epigenomeMetrics,
    effectiveWeights,
    hitLiftDeltaVsPrior: parseFloat(
      (activeMetrics.hitLift - uniformPriorMetrics.hitLift).toFixed(4)
    ),
    brierSkillDeltaVsPriorPct: parseFloat(
      (activeMetrics.brierSkillPct - uniformPriorMetrics.brierSkillPct).toFixed(2)
    ),
  };
};

export interface OracleMatrixNumberInfo {
  number: number;
  role: "MAP" | "ORBITALE";
  dominantAlgo: string | null;
  topologicalTension: number | null;
  dnaOrbitingIndex: number | null;
  consensusScore: number;
}

export interface OracleMatrixChannelInfo {
  key: string;
  weightPct: number;
  proofZ: number | null;
  qValue: number | null;
  hasWyProof: boolean;
}

export interface OracleMatrixCell {
  number: number;
  channelKey: string;
  rawScore: number;
  shapleyPct: number;
  intensity: number; // [0..1]
}

export interface OracleNumberChannelMatrix {
  numbers: OracleMatrixNumberInfo[];
  channels: OracleMatrixChannelInfo[];
  cells: OracleMatrixCell[][];
}

export const buildOracleNumberChannelMatrix = (
  prediction: Prediction,
  weights: AlgoWeights,
  empiricalProofs?: Partial<Record<AlgoKey, AlgoProofMetric>>,
  maxNumbers: number = 15,
  maxChannels: number = 12
): OracleNumberChannelMatrix => {
  const suggested = prediction.suggestedNumbers || [];
  const suggestedSet = new Set(suggested);
  const combinedNums: number[] = [];
  const seenNums = new Set<number>();

  for (const n of [...suggested, ...(prediction.candidates || [])]) {
    if (!seenNums.has(n) && n >= 1 && n <= 90) {
      seenNums.add(n);
      combinedNums.push(n);
      if (combinedNums.length >= maxNumbers) break;
    }
  }

  const sourceWeights: Record<string, number> = {
    ...DEFAULT_ALGO_WEIGHTS,
    ...weights,
    ...((prediction.aiWeights as Record<string, number> | undefined) || {}),
  };

  const validKeys = (Object.values(AlgoKey) as AlgoKey[]).filter(
    (k) => !RETIRED_ALGO_WEIGHT_KEYS.has(k)
  );
  const totalWeightMass =
    validKeys.reduce((acc, k) => acc + Math.max(0, Number(sourceWeights[k]) || 0), 0) ||
    1.0;

  const sortedChannels: OracleMatrixChannelInfo[] = validKeys
    .map((k) => {
      const w = Math.max(0, Number(sourceWeights[k]) || 0);
      const proof = empiricalProofs?.[k];
      return {
        key: k as string,
        weightPct: parseFloat(((w / totalWeightMass) * 100).toFixed(2)),
        proofZ: typeof proof?.proofScore === "number" ? proof.proofScore : null,
        qValue: typeof proof?.qValue === "number" ? proof.qValue : null,
        hasWyProof: Boolean(proof?.hasProof),
      };
    })
    .filter((c) => c.weightPct > 0)
    .sort((a, b) => b.weightPct - a.weightPct || a.key.localeCompare(b.key))
    .slice(0, maxChannels);

  const numbers: OracleMatrixNumberInfo[] = combinedNums.map((num) => {
    const bd = (prediction.breakdown?.[num] || {}) as Record<string, number>;
    const exp = prediction.explainabilityData?.[num];
    const xap = prediction.xapExp?.find((x) => x.number === num);

    let weightedSum = 0;
    let wAcc = 0;
    let maxChan: string | null = xap?.dominantAlgo ? String(xap.dominantAlgo) : null;
    let maxVal = -Infinity;

    for (const ch of sortedChannels) {
      const v = Math.max(0, Number(bd[ch.key]) || 0);
      weightedSum += v * ch.weightPct;
      wAcc += ch.weightPct;
      if (!maxChan || v > maxVal) {
        if (v > maxVal) {
          maxVal = v;
          if (!xap?.dominantAlgo) maxChan = ch.key;
        }
      }
    }

    return {
      number: num,
      role: suggestedSet.has(num) ? "MAP" : "ORBITALE",
      dominantAlgo: maxChan,
      topologicalTension:
        typeof exp?.topologicalTension === "number" ? exp.topologicalTension : null,
      dnaOrbitingIndex:
        typeof exp?.dnaOrbitingIndex === "number" ? exp.dnaOrbitingIndex : null,
      consensusScore: wAcc > 0 ? parseFloat((weightedSum / wAcc).toFixed(1)) : 0,
    };
  });

  let globalMaxScore = 0;
  for (const numInfo of numbers) {
    const bd = (prediction.breakdown?.[numInfo.number] || {}) as Record<string, number>;
    for (const ch of sortedChannels) {
      const v = Math.max(0, Number(bd[ch.key]) || 0);
      if (v > globalMaxScore) globalMaxScore = v;
    }
  }
  const denom = globalMaxScore > 0 ? globalMaxScore : 1;

  const cells: OracleMatrixCell[][] = numbers.map((numInfo) => {
    const bd = (prediction.breakdown?.[numInfo.number] || {}) as Record<string, number>;
    const xap = prediction.xapExp?.find((x) => x.number === numInfo.number);
    const shapMap = (xap?.shapleyValues ||
      prediction.explainabilityData?.[numInfo.number]?.shapValues ||
      {}) as Record<string, number>;
    const rowSum = sortedChannels.reduce(
      (acc, ch) => acc + Math.max(0, Number(bd[ch.key]) || 0),
      0
    );

    return sortedChannels.map((ch) => {
      const rawScore = Math.max(0, Number(bd[ch.key]) || 0);
      const shapVal = Number(shapMap[ch.key]);
      const shapleyPct =
        Number.isFinite(shapVal) && shapVal >= 0
          ? shapVal
          : rowSum > 0
            ? (rawScore / rowSum) * 100
            : 0;

      return {
        number: numInfo.number,
        channelKey: ch.key,
        rawScore: parseFloat(rawScore.toFixed(1)),
        shapleyPct: parseFloat(shapleyPct.toFixed(1)),
        intensity: parseFloat((rawScore / denom).toFixed(3)),
      };
    });
  });

  return {
    numbers,
    channels: sortedChannels,
    cells,
  };
};

// ============================================================================
// 8. IA NEURO-VECTOR, INERTIE, GRAPHE NEURONAL & SIGNAUX OOS
// ============================================================================

export type SignalOosDomain =
  | "patterns"
  | "gaps"
  | "spectral"
  | "fractal"
  | "spatial"
  | "neural_graph";

export interface DomainWalkForwardOosComparison {
  activeMetrics: UnifiedOosBenchmarkMetrics;
  uniformPriorMetrics: UnifiedOosBenchmarkMetrics;
  epigenomeMetrics: UnifiedOosBenchmarkMetrics | null;
  effectiveWeights: AlgoWeights;
  hitLiftDeltaVsPrior: number;
  brierSkillDeltaVsPriorPct: number;
}

const SIGNAL_DOMAIN_KEYS: Record<
  Exclude<SignalOosDomain, "neural_graph">,
  readonly AlgoKey[]
> = {
  patterns: [
    AlgoKey.SEQUENCE_PATTERN,
    AlgoKey.MARKOV,
    AlgoKey.TEMPORAL,
    AlgoKey.AFFINITY,
    AlgoKey.JACCARD,
  ],
  gaps: [
    AlgoKey.GAPS,
    AlgoKey.GAP_SEQUENCE,
    AlgoKey.GAP_PATTERN,
    AlgoKey.GAP_CADENCE,
    AlgoKey.GAP_TREND,
    AlgoKey.GAP_BAND_SEQUENCE,
  ],
  spectral: [
    AlgoKey.SPECTRAL,
    AlgoKey.INTER_MONTHLY_RESONANCE,
    AlgoKey.ECHO_STATE,
    AlgoKey.ISOLATION_ANOMALY,
  ],
  fractal: [
    AlgoKey.FRACTAL,
    AlgoKey.MOMENTUM,
    AlgoKey.BAYES,
    AlgoKey.SHADOW_PROBABILITY,
  ],
  spatial: [
    AlgoKey.SPATIAL,
    AlgoKey.NETWORK_CORRELATION,
    AlgoKey.DERIVED_NEIGHBOR,
    AlgoKey.AFFINITY,
  ],
};

const buildDomainFocusedWeights = (
  baseWeights: AlgoWeights,
  domainKeys: readonly AlgoKey[],
  hasMachine: boolean
): AlgoWeights => {
  const focusSet = new Set(domainKeys);
  const next: Record<string, number> = {};
  let focusSum = 0;

  for (const k of Object.values(AlgoKey) as AlgoKey[]) {
    if (RETIRED_ALGO_WEIGHT_KEYS.has(k) || (!hasMachine && k === AlgoKey.MACHINE_TRANSFER)) {
      next[k] = 0;
      continue;
    }
    const raw = Math.max(0, Number(baseWeights?.[k] ?? DEFAULT_ALGO_WEIGHTS[k]) || 0);
    if (focusSet.has(k)) {
      next[k] = raw > 0 ? raw : 1 / Math.max(1, domainKeys.length);
      focusSum += next[k];
    } else {
      next[k] = 0;
    }
  }

  if (focusSum <= 0) {
    for (const k of domainKeys) {
      if (!RETIRED_ALGO_WEIGHT_KEYS.has(k)) {
        next[k] = 1 / Math.max(1, domainKeys.length);
      }
    }
  }
  return normalizeWeights(next as AlgoWeights);
};

export const evaluateIaNeuroVectorWalkForwardOos = async (params: {
  drawName: string;
  history: DrawResult[];
  weights: AlgoWeights;
  temporalDepth?: number;
  epigenomeWeights?: AlgoWeights | null;
  depth?: number;
}): Promise<DomainWalkForwardOosComparison> => {
  const clean = purifyHistoryForDraw(params.drawName, params.history);
  const empty = aggregateOosBenchmarkMetrics([]);
  const hasMachine = drawHasMachineNumbers(params.drawName, clean);

  const sanitizedActive: AlgoWeights = { ...DEFAULT_ALGO_WEIGHTS, ...(params.weights || {}) };
  if (!hasMachine) sanitizedActive[AlgoKey.MACHINE_TRANSFER] = 0;
  const effectiveWeights = normalizeWeights(sanitizedActive);

  if (clean.length < 10) {
    return {
      activeMetrics: empty,
      uniformPriorMetrics: empty,
      epigenomeMetrics: params.epigenomeWeights ? empty : null,
      effectiveWeights,
      hitLiftDeltaVsPrior: 0,
      brierSkillDeltaVsPriorPct: 0,
    };
  }

  const sanitizedUniform: AlgoWeights = { ...DEFAULT_ALGO_WEIGHTS };
  if (!hasMachine) sanitizedUniform[AlgoKey.MACHINE_TRANSFER] = 0;
  const uniformWeights = normalizeWeights(sanitizedUniform);

  let effectiveEpi: AlgoWeights | null = null;
  if (params.epigenomeWeights) {
    const rawEpi = { ...DEFAULT_ALGO_WEIGHTS, ...params.epigenomeWeights };
    if (!hasMachine) rawEpi[AlgoKey.MACHINE_TRANSFER] = 0;
    effectiveEpi = normalizeWeights(rawEpi);
  }

  const evalDepth = Math.max(1, Math.min(params.depth ?? 20, clean.length - 6));
  const windowDepth = Math.max(10, Math.round(params.temporalDepth ?? 100));

  const activeSteps: OosStepObservation[] = [];
  const uniformSteps: OosStepObservation[] = [];
  const epiSteps: OosStepObservation[] = [];
  const activeCalibrator = new CausalOosBayesianCalibrator();
  const uniformCalibrator = new CausalOosBayesianCalibrator();
  const epiCalibrator = new CausalOosBayesianCalibrator();

  for (let j = evalDepth; j >= 1; j--) {
    const targetDraw = clean[j - 1];
    const pastHistory = clean.slice(j);
    if (!targetDraw || pastHistory.length < 5) continue;

    const bounded = pastHistory.slice(0, windowDepth);
    const features = await extractFeatures(params.drawName, bounded, bounded.length);
    const statisticalBounds = calculateStatisticalBounds(bounded);
    const frequencies: Record<number, number> = {};
    for (const d of bounded) {
      for (const n of d.gagnants) frequencies[n] = (frequencies[n] || 0) + 1;
    }
    const advMetrics = { statisticalBounds, frequencies };

    const { hurstStep, entropyStep } = measureHistoryRegimeStep(pastHistory);
    const volEstimate = Math.abs(hurstStep - 0.5) * 100 + (1 - entropyStep) * 40;
    const regimeTag =
      hurstStep > 0.53 ? "Persistant" : hurstStep < 0.47 ? "Anti-Persistant" : "Stationnaire";

    const causalRegimeWeights = adjustWeightsForRegime(effectiveWeights, {
      regime: regimeTag,
      hurst: hurstStep,
      entropy: entropyStep,
      volatility: volEstimate,
    });
    if (!hasMachine) causalRegimeWeights[AlgoKey.MACHINE_TRANSFER] = 0;

    const actual = targetDraw.gagnants;
    const scoreStep = (
      w: AlgoWeights,
      calibrator: CausalOosBayesianCalibrator
    ): OosStepObservation => {
      const scored = calculateScores(
        features,
        w,
        advMetrics as any,
        bounded,
        0.9,
        params.drawName
      );
      const rawScores: Record<number, number> = {};
      for (const item of scored) {
        rawScores[item.num] = item.score;
      }
      const predicted = scored
        .slice(0, 5)
        .map((s) => s.num)
        .sort((a, b) => a - b);
      const hits = predicted.filter((n) => actual.includes(n));
      const rawProbs = scoresRecordToCalibratedProbabilities(rawScores);
      const { brierStep, nullBrierStep } = calibrator.evaluateStep(rawProbs, actual);
      return {
        stepIndex: 0,
        drawDate: targetDraw.date,
        predicted,
        actual,
        hits,
        hitCount: hits.length,
        brierStep,
        nullBrierStep,
        topologicalLoss: computeMeanCircularTopologicalLoss(predicted, actual),
        hurstStep,
        entropyStep,
      };
    };

    const sActive = scoreStep(normalizeWeights(causalRegimeWeights), activeCalibrator);
    sActive.stepIndex = activeSteps.length + 1;
    activeSteps.push(sActive);

    const sUniform = scoreStep(uniformWeights, uniformCalibrator);
    sUniform.stepIndex = uniformSteps.length + 1;
    uniformSteps.push(sUniform);

    if (effectiveEpi) {
      const sEpi = scoreStep(effectiveEpi, epiCalibrator);
      sEpi.stepIndex = epiSteps.length + 1;
      epiSteps.push(sEpi);
    }
  }

  const activeMetrics = aggregateOosBenchmarkMetrics(activeSteps);
  const uniformPriorMetrics = aggregateOosBenchmarkMetrics(uniformSteps);
  const epigenomeMetrics = effectiveEpi ? aggregateOosBenchmarkMetrics(epiSteps) : null;

  return {
    activeMetrics,
    uniformPriorMetrics,
    epigenomeMetrics,
    effectiveWeights,
    hitLiftDeltaVsPrior: parseFloat(
      (activeMetrics.hitLift - uniformPriorMetrics.hitLift).toFixed(4)
    ),
    brierSkillDeltaVsPriorPct: parseFloat(
      (activeMetrics.brierSkillPct - uniformPriorMetrics.brierSkillPct).toFixed(2)
    ),
  };
};

export const evaluateInertiaCyberneticWalkForwardOos = async (params: {
  drawName: string;
  history: DrawResult[];
  modifiers?: InertiaCalibrationModifiers;
  weights?: AlgoWeights;
  depth?: number;
}): Promise<DomainWalkForwardOosComparison> => {
  const clean = purifyHistoryForDraw(params.drawName, params.history);
  const empty = aggregateOosBenchmarkMetrics([]);
  const hasMachine = drawHasMachineNumbers(params.drawName, clean);

  const sanitizedBase: AlgoWeights = { ...DEFAULT_ALGO_WEIGHTS, ...(params.weights || {}) };
  if (!hasMachine) sanitizedBase[AlgoKey.MACHINE_TRANSFER] = 0;
  const effectiveWeights = normalizeWeights(sanitizedBase);

  if (clean.length < 10) {
    return {
      activeMetrics: empty,
      uniformPriorMetrics: empty,
      epigenomeMetrics: null,
      effectiveWeights,
      hitLiftDeltaVsPrior: 0,
      brierSkillDeltaVsPriorPct: 0,
    };
  }

  const mods = params.modifiers || DEFAULT_INERTIA_CALIBRATION;
  const uniformWeights = normalizeWeights(
    hasMachine ? { ...DEFAULT_ALGO_WEIGHTS } : { ...DEFAULT_ALGO_WEIGHTS, [AlgoKey.MACHINE_TRANSFER]: 0 }
  );
  const evalDepth = Math.max(1, Math.min(params.depth ?? 20, clean.length - 6));

  const activeSteps: OosStepObservation[] = [];
  const uniformSteps: OosStepObservation[] = [];
  const activeCalibrator = new CausalOosBayesianCalibrator();
  const uniformCalibrator = new CausalOosBayesianCalibrator();

  for (let j = evalDepth; j >= 1; j--) {
    const targetDraw = clean[j - 1];
    const pastHistory = clean.slice(j);
    if (!targetDraw || pastHistory.length < 5) continue;

    const { hurstStep, entropyStep } = measureHistoryRegimeStep(pastHistory);
    const actual = targetDraw.gagnants;

    const metrics = computeSystemInertiaMetrics(pastHistory, params.drawName, hurstStep);
    const scoredInertia = computeInertiaVectorScores(metrics, mods);
    const rawScores: Record<number, number> = {};
    for (const item of scoredInertia) {
      rawScores[item.num] = item.score;
    }
    const predicted = scoredInertia
      .slice(0, 5)
      .map((s) => s.num)
      .sort((a, b) => a - b);
    const hits = predicted.filter((n) => actual.includes(n));
    const rawProbs = scoresRecordToCalibratedProbabilities(rawScores);
    const { brierStep, nullBrierStep } = activeCalibrator.evaluateStep(
      rawProbs,
      actual
    );

    activeSteps.push({
      stepIndex: activeSteps.length + 1,
      drawDate: targetDraw.date,
      predicted,
      actual,
      hits,
      hitCount: hits.length,
      brierStep,
      nullBrierStep,
      topologicalLoss: computeMeanCircularTopologicalLoss(predicted, actual),
      hurstStep,
      entropyStep,
    });

    const features = await extractFeatures(params.drawName, pastHistory, pastHistory.length);
    const statisticalBounds = calculateStatisticalBounds(pastHistory);
    const frequencies: Record<number, number> = {};
    for (const d of pastHistory) {
      for (const n of d.gagnants) frequencies[n] = (frequencies[n] || 0) + 1;
    }
    const uniformScored = calculateScores(
      features,
      uniformWeights,
      { statisticalBounds, frequencies } as any,
      pastHistory,
      0.9,
      params.drawName
    );
    const uRaw: Record<number, number> = {};
    for (const item of uniformScored) uRaw[item.num] = item.score;
    const uPred = uniformScored
      .slice(0, 5)
      .map((s) => s.num)
      .sort((a, b) => a - b);
    const uHits = uPred.filter((n) => actual.includes(n));
    const uRawProbs = scoresRecordToCalibratedProbabilities(uRaw);
    const uBrier = uniformCalibrator.evaluateStep(uRawProbs, actual);

    uniformSteps.push({
      stepIndex: uniformSteps.length + 1,
      drawDate: targetDraw.date,
      predicted: uPred,
      actual,
      hits: uHits,
      hitCount: uHits.length,
      brierStep: uBrier.brierStep,
      nullBrierStep: uBrier.nullBrierStep,
      topologicalLoss: computeMeanCircularTopologicalLoss(uPred, actual),
      hurstStep,
      entropyStep,
    });
  }

  const activeMetrics = aggregateOosBenchmarkMetrics(activeSteps);
  const uniformPriorMetrics = aggregateOosBenchmarkMetrics(uniformSteps);
  return {
    activeMetrics,
    uniformPriorMetrics,
    epigenomeMetrics: null,
    effectiveWeights,
    hitLiftDeltaVsPrior: parseFloat(
      (activeMetrics.hitLift - uniformPriorMetrics.hitLift).toFixed(4)
    ),
    brierSkillDeltaVsPriorPct: parseFloat(
      (activeMetrics.brierSkillPct - uniformPriorMetrics.brierSkillPct).toFixed(2)
    ),
  };
};

export const evaluateNeuralGraphWalkForwardOos = async (params: {
  drawName: string;
  history: DrawResult[];
  weights?: AlgoWeights;
  depth?: number;
}): Promise<DomainWalkForwardOosComparison> => {
  const clean = purifyHistoryForDraw(params.drawName, params.history);
  const empty = aggregateOosBenchmarkMetrics([]);
  const hasMachine = drawHasMachineNumbers(params.drawName, clean);
  const effectiveWeights = buildDomainFocusedWeights(
    params.weights || DEFAULT_ALGO_WEIGHTS,
    [AlgoKey.NETWORK_CORRELATION, AlgoKey.AFFINITY, AlgoKey.ECHO_STATE, AlgoKey.SPATIAL],
    hasMachine
  );

  if (clean.length < 10) {
    return {
      activeMetrics: empty,
      uniformPriorMetrics: empty,
      epigenomeMetrics: null,
      effectiveWeights,
      hitLiftDeltaVsPrior: 0,
      brierSkillDeltaVsPriorPct: 0,
    };
  }

  const uniformWeights = normalizeWeights(
    hasMachine ? { ...DEFAULT_ALGO_WEIGHTS } : { ...DEFAULT_ALGO_WEIGHTS, [AlgoKey.MACHINE_TRANSFER]: 0 }
  );
  const evalDepth = Math.max(1, Math.min(params.depth ?? 20, clean.length - 6));

  const activeSteps: OosStepObservation[] = [];
  const uniformSteps: OosStepObservation[] = [];
  const activeCalibrator = new CausalOosBayesianCalibrator();
  const uniformCalibrator = new CausalOosBayesianCalibrator();

  for (let j = evalDepth; j >= 1; j--) {
    const targetDraw = clean[j - 1];
    const pastHistory = clean.slice(j);
    if (!targetDraw || pastHistory.length < 5) continue;

    const { hurstStep, entropyStep } = measureHistoryRegimeStep(pastHistory);
    const actual = targetDraw.gagnants;

    // Construction causale du graphe d'affinité & propagation sur l'état t-1
    const adjacency = Array.from({ length: 91 }, () => new Float64Array(91));
    const decay = Math.exp(-1 / Math.max(10, pastHistory.length));
    let wAcc = 1.0;
    for (let t = 0; t < pastHistory.length; t++) {
      const g = pastHistory[t].gagnants;
      for (let a = 0; a < g.length; a++) {
        const na = g[a];
        if (na < 1 || na > 90) continue;
        for (let b = a + 1; b < g.length; b++) {
          const nb = g[b];
          if (nb < 1 || nb > 90) continue;
          adjacency[na][nb] += wAcc;
          adjacency[nb][na] += wAcc;
        }
      }
      wAcc *= decay;
    }

    const lastSeeds = pastHistory[0]?.gagnants || [];
    const rawScores: Record<number, number> = {};
    for (let n = 1; n <= 90; n++) {
      let degree = 0;
      for (let m = 1; m <= 90; m++) degree += adjacency[n][m];
      let diffusion = 0;
      for (const s of lastSeeds) {
        if (s >= 1 && s <= 90) {
          diffusion += adjacency[n][s] + 0.5 * adjacency[n][getMirrorNumber(s)];
        }
      }
      rawScores[n] = degree * 0.4 + diffusion * 1.6;
    }

    const ranked = Array.from({ length: 90 }, (_, idx) => ({
      num: idx + 1,
      score: rawScores[idx + 1],
    })).sort((a, b) => b.score - a.score || a.num - b.num);

    const predicted = ranked
      .slice(0, 5)
      .map((s) => s.num)
      .sort((a, b) => a - b);
    const hits = predicted.filter((n) => actual.includes(n));
    const rawProbs = scoresRecordToCalibratedProbabilities(rawScores);
    const { brierStep, nullBrierStep } = activeCalibrator.evaluateStep(
      rawProbs,
      actual
    );

    activeSteps.push({
      stepIndex: activeSteps.length + 1,
      drawDate: targetDraw.date,
      predicted,
      actual,
      hits,
      hitCount: hits.length,
      brierStep,
      nullBrierStep,
      topologicalLoss: computeMeanCircularTopologicalLoss(predicted, actual),
      hurstStep,
      entropyStep,
    });

    const features = await extractFeatures(params.drawName, pastHistory, pastHistory.length);
    const statisticalBounds = calculateStatisticalBounds(pastHistory);
    const frequencies: Record<number, number> = {};
    for (const d of pastHistory) {
      for (const n of d.gagnants) frequencies[n] = (frequencies[n] || 0) + 1;
    }
    const uniformScored = calculateScores(
      features,
      uniformWeights,
      { statisticalBounds, frequencies } as any,
      pastHistory,
      0.9,
      params.drawName
    );
    const uRaw: Record<number, number> = {};
    for (const item of uniformScored) uRaw[item.num] = item.score;
    const uPred = uniformScored
      .slice(0, 5)
      .map((s) => s.num)
      .sort((a, b) => a - b);
    const uHits = uPred.filter((n) => actual.includes(n));
    const uRawProbs = scoresRecordToCalibratedProbabilities(uRaw);
    const uBrier = uniformCalibrator.evaluateStep(uRawProbs, actual);

    uniformSteps.push({
      stepIndex: uniformSteps.length + 1,
      drawDate: targetDraw.date,
      predicted: uPred,
      actual,
      hits: uHits,
      hitCount: uHits.length,
      brierStep: uBrier.brierStep,
      nullBrierStep: uBrier.nullBrierStep,
      topologicalLoss: computeMeanCircularTopologicalLoss(uPred, actual),
      hurstStep,
      entropyStep,
    });
  }

  const activeMetrics = aggregateOosBenchmarkMetrics(activeSteps);
  const uniformPriorMetrics = aggregateOosBenchmarkMetrics(uniformSteps);
  return {
    activeMetrics,
    uniformPriorMetrics,
    epigenomeMetrics: null,
    effectiveWeights,
    hitLiftDeltaVsPrior: parseFloat(
      (activeMetrics.hitLift - uniformPriorMetrics.hitLift).toFixed(4)
    ),
    brierSkillDeltaVsPriorPct: parseFloat(
      (activeMetrics.brierSkillPct - uniformPriorMetrics.brierSkillPct).toFixed(2)
    ),
  };
};

export const evaluateSignalDomainWalkForwardOos = async (params: {
  domain: Exclude<SignalOosDomain, "neural_graph">;
  drawName: string;
  history: DrawResult[];
  weights?: AlgoWeights;
  temporalDepth?: number;
  depth?: number;
}): Promise<DomainWalkForwardOosComparison> => {
  const clean = purifyHistoryForDraw(params.drawName, params.history);
  const empty = aggregateOosBenchmarkMetrics([]);
  const hasMachine = drawHasMachineNumbers(params.drawName, clean);
  const domainKeys = SIGNAL_DOMAIN_KEYS[params.domain];
  const effectiveWeights = buildDomainFocusedWeights(
    params.weights || DEFAULT_ALGO_WEIGHTS,
    domainKeys,
    hasMachine
  );

  if (clean.length < 10) {
    return {
      activeMetrics: empty,
      uniformPriorMetrics: empty,
      epigenomeMetrics: null,
      effectiveWeights,
      hitLiftDeltaVsPrior: 0,
      brierSkillDeltaVsPriorPct: 0,
    };
  }

  const uniformWeights = normalizeWeights(
    hasMachine ? { ...DEFAULT_ALGO_WEIGHTS } : { ...DEFAULT_ALGO_WEIGHTS, [AlgoKey.MACHINE_TRANSFER]: 0 }
  );
  const evalDepth = Math.max(1, Math.min(params.depth ?? 20, clean.length - 6));
  const windowDepth = Math.max(10, Math.round(params.temporalDepth ?? 100));

  const activeSteps: OosStepObservation[] = [];
  const uniformSteps: OosStepObservation[] = [];
  const activeCalibrator = new CausalOosBayesianCalibrator();
  const uniformCalibrator = new CausalOosBayesianCalibrator();

  for (let j = evalDepth; j >= 1; j--) {
    const targetDraw = clean[j - 1];
    const pastHistory = clean.slice(j);
    if (!targetDraw || pastHistory.length < 5) continue;

    const bounded = pastHistory.slice(0, windowDepth);
    const features = await extractFeatures(params.drawName, bounded, bounded.length);
    const statisticalBounds = calculateStatisticalBounds(bounded);
    const frequencies: Record<number, number> = {};
    for (const d of bounded) {
      for (const n of d.gagnants) frequencies[n] = (frequencies[n] || 0) + 1;
    }
    const advMetrics = { statisticalBounds, frequencies };
    const { hurstStep, entropyStep } = measureHistoryRegimeStep(pastHistory);
    const actual = targetDraw.gagnants;

    const scoreStep = (
      w: AlgoWeights,
      calibrator: CausalOosBayesianCalibrator
    ): OosStepObservation => {
      const scored = calculateScores(
        features,
        w,
        advMetrics as any,
        bounded,
        0.9,
        params.drawName
      );
      const rawScores: Record<number, number> = {};
      for (const item of scored) rawScores[item.num] = item.score;
      const predicted = scored
        .slice(0, 5)
        .map((s) => s.num)
        .sort((a, b) => a - b);
      const hits = predicted.filter((n) => actual.includes(n));
      const rawProbs = scoresRecordToCalibratedProbabilities(rawScores);
      const { brierStep, nullBrierStep } = calibrator.evaluateStep(rawProbs, actual);
      return {
        stepIndex: 0,
        drawDate: targetDraw.date,
        predicted,
        actual,
        hits,
        hitCount: hits.length,
        brierStep,
        nullBrierStep,
        topologicalLoss: computeMeanCircularTopologicalLoss(predicted, actual),
        hurstStep,
        entropyStep,
      };
    };

    const sActive = scoreStep(effectiveWeights, activeCalibrator);
    sActive.stepIndex = activeSteps.length + 1;
    activeSteps.push(sActive);

    const sUniform = scoreStep(uniformWeights, uniformCalibrator);
    sUniform.stepIndex = uniformSteps.length + 1;
    uniformSteps.push(sUniform);
  }

  const activeMetrics = aggregateOosBenchmarkMetrics(activeSteps);
  const uniformPriorMetrics = aggregateOosBenchmarkMetrics(uniformSteps);

  return {
    activeMetrics,
    uniformPriorMetrics,
    epigenomeMetrics: null,
    effectiveWeights,
    hitLiftDeltaVsPrior: parseFloat(
      (activeMetrics.hitLift - uniformPriorMetrics.hitLift).toFixed(4)
    ),
    brierSkillDeltaVsPriorPct: parseFloat(
      (activeMetrics.brierSkillPct - uniformPriorMetrics.brierSkillPct).toFixed(2)
    ),
  };
};



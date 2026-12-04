import { AlgoWeights, DrawResult, Prediction } from '../../types';
import {
  AlgoKey,
  RETIRED_ALGO_WEIGHT_KEYS,
  ScoreBreakdown,
} from '../../shared/prediction.types';
import {
  CANONICAL_ALGO_MAP,
  CANONICAL_LABELS_MAP,
  CHROMOSOMAL_ARM_LABELS,
  ChromosomalArm,
  getChromosomalArm,
} from '../../shared/algorithmRegistry';
import type {
  ActiveGenomicProfile,
  BallGeneTraceability,
  PromoterGeneContribution,
} from '../../shared/genomic.types';
import { drawHasMachineNumbers } from '../../config/networks';
import { purifyHistoryForDraw } from '../../utils/arrayUtils';
import {
  calculateMicroDNAPerNumber,
  computeCompositeRanksFromMicroDnaContext,
  createMicroDnaContext,
} from './microDnaService';
import { getDefaultWeights, normalizeWeights } from './weightsManager';
import { DOMAIN_SIZE, DRAW_SIZE } from '../workers/sharedOptimizerCore';

const ALL_ALGO_KEYS = Object.values(AlgoKey);
const UNIFORM_PROB = DRAW_SIZE / DOMAIN_SIZE;

function sanitizeWeightsForDraw(
  weights: Partial<Record<AlgoKey, number>> | AlgoWeights | undefined,
  hasMachine: boolean
): AlgoWeights {
  const base: AlgoWeights = { ...getDefaultWeights(), ...(weights || {}) };
  if (!hasMachine) {
    base[AlgoKey.MACHINE_TRANSFER] = 0;
  }
  for (const k of RETIRED_ALGO_WEIGHT_KEYS) {
    base[k] = 0;
  }
  return normalizeWeights(base);
}

/**
 * Calcule la traçabilité génique complète pour un ensemble de boules (1..90) :
 * - Rang pré-tirage causal (#r/90)
 * - Probabilité marginale calibrée et lift vs uniforme
 * - Top gènes promoteurs (poids actif %, part SHAP / activation, Δ% vs neutre, bras chromosomique)
 * - Gènes répresseurs et codons épistasiques co-activés sur cette boule
 * - Historique réel des sorties précédentes sur ce tirage
 */
export function buildBallTraceabilityMap(params: {
  drawName: string;
  history: DrawResult[];
  weights?: AlgoWeights;
  numbersToTrace: number[];
  selectedNumbers?: number[];
  prediction?: Partial<Prediction> | null;
  genomicProfile?: ActiveGenomicProfile | null;
}): Record<number, BallGeneTraceability> {
  const {
    drawName,
    history,
    weights,
    numbersToTrace,
    selectedNumbers = [],
    prediction,
    genomicProfile,
  } = params;

  const result: Record<number, BallGeneTraceability> = {};
  const uniqueNums = Array.from(
    new Set(
      (numbersToTrace || []).filter(
        (n) => Number.isFinite(n) && n >= 1 && n <= DOMAIN_SIZE
      )
    )
  );
  if (uniqueNums.length === 0) return result;

  const pureHistory = purifyHistoryForDraw(drawName, history || []);
  const hasMachine = drawHasMachineNumbers(drawName, pureHistory);
  const effectiveWeights = sanitizeWeightsForDraw(
    weights || genomicProfile?.appliedWeights,
    hasMachine
  );

  const microCtx = createMicroDnaContext(drawName, pureHistory);
  const compositeRanks = computeCompositeRanksFromMicroDnaContext(
    microCtx,
    effectiveWeights as Record<string, number>
  );

  const selectedSet = new Set(selectedNumbers);
  const eligibleCount = ALL_ALGO_KEYS.filter(
    (k) =>
      !RETIRED_ALGO_WEIGHT_KEYS.has(k) &&
      (hasMachine || k !== AlgoKey.MACHINE_TRANSFER)
  ).length;
  const neutralSharePct = 100 / Math.max(1, eligibleCount);

  const profileNodeMap = new Map(
    (genomicProfile?.geneNodes || []).map((n) => [n.key, n])
  );

  // Pré-indexation de l'historique des apparitions récentes par numéro
  const winCountByNum = new Int32Array(DOMAIN_SIZE + 1);
  for (let i = 0; i < pureHistory.length; i++) {
    const g = pureHistory[i]?.gagnants || [];
    for (let j = 0; j < g.length; j++) {
      const v = g[j];
      if (v >= 1 && v <= DOMAIN_SIZE) {
        winCountByNum[v] += 1;
      }
    }
  }

  const prevMachineSet = new Set<number>(
    hasMachine && Array.isArray(pureHistory[0]?.machine)
      ? pureHistory[0].machine
      : []
  );

  for (const num of uniqueNums) {
    const micro = calculateMicroDNAPerNumber(
      drawName,
      num,
      pureHistory,
      effectiveWeights as Record<string, number>,
      microCtx
    );

    const rankEntry = compositeRanks[num];
    const preDrawRank = rankEntry?.rank ?? DOMAIN_SIZE;
    const compositeScore = rankEntry?.compositeScore ?? 50;

    const calibratedProbability = Number(
      prediction?.numberProbabilities?.[num] ??
        UNIFORM_PROB * (1 + 0.1 * Math.tanh((compositeScore - 50) / 15))
    );
    const liftVsUniform = Number((calibratedProbability / UNIFORM_PROB).toFixed(3));
    const safeP = Math.max(1e-6, Math.min(1 - 1e-6, calibratedProbability));
    const logitScore = Number(Math.log(safeP / (1 - safeP)).toFixed(4));

    const breakdown: ScoreBreakdown | undefined = prediction?.breakdown?.[num];
    const shapMap: Record<string, number> =
      prediction?.explainabilityData?.[num]?.shapValues || {};

    let shapTotalAbs = 0;
    for (const k of ALL_ALGO_KEYS) {
      shapTotalAbs += Math.abs(Number(shapMap[k] ?? micro.behavioralDna[k] ?? 0));
    }

    const contributions: PromoterGeneContribution[] = [];
    const armContributions: Record<ChromosomalArm, number> = {
      STOCHASTIC_INFERENCE: 0,
      TEMPORAL_CADENCE: 0,
      SPECTRAL_FRACTAL: 0,
      TOPOLOGICAL_TRANSFER: 0,
    };

    for (const k of ALL_ALGO_KEYS) {
      if (
        RETIRED_ALGO_WEIGHT_KEYS.has(k) ||
        (k === AlgoKey.MACHINE_TRANSFER && !hasMachine)
      ) {
        continue;
      }
      const activeW = Number(effectiveWeights[k]) || 0;
      const activeWeightPct = Number((activeW * 100).toFixed(2));
      const rawShap = Number(shapMap[k] ?? micro.behavioralDna[k] ?? 0);
      const shapSharePct =
        shapTotalAbs > 1e-9
          ? Number(((Math.abs(rawShap) / shapTotalAbs) * 100).toFixed(1))
          : activeWeightPct;

      const causalRaw = microCtx.causalMatrix?.[num]?.[k] ?? 50;
      const mean = microCtx.channelMean[k] ?? causalRaw;
      const std = microCtx.channelStd[k] ?? 0;
      const channelZ = std > 1e-6 ? Number(((causalRaw - mean) / std).toFixed(2)) : 0;
      const channelScore = Number(
        (breakdown?.[k] ?? causalRaw).toFixed(1)
      );

      const arm = getChromosomalArm(k);
      armContributions[arm] += shapSharePct;

      const profileNode = profileNodeMap.get(k);
      const def = CANONICAL_ALGO_MAP[k];

      contributions.push({
        algoKey: k,
        label: def?.label || CANONICAL_LABELS_MAP[k] || k,
        shortLabel: def?.shortLabel || k,
        chromosomalArm: arm,
        armLabel: CHROMOSOMAL_ARM_LABELS[arm],
        activeWeightPct,
        shapSharePct,
        channelScore,
        channelZ,
        deltaVsNeutralPct: Number((shapSharePct - neutralSharePct).toFixed(2)),
        ebCredibility: profileNode?.ebCredibility ?? 0,
        expressionState: profileNode?.expressionState ?? 'HOMEOSTATIC',
      });
    }

    (Object.keys(armContributions) as ChromosomalArm[]).forEach((arm) => {
      armContributions[arm] = Number(armContributions[arm].toFixed(1));
    });

    const sortedPromoters = [...contributions].sort((a, b) => {
      const scoreA = a.shapSharePct * (1 + Math.max(0, a.channelZ) * 0.25);
      const scoreB = b.shapSharePct * (1 + Math.max(0, b.channelZ) * 0.25);
      return scoreB - scoreA;
    });

    const promotingGenes = sortedPromoters.slice(0, 5);
    const promoterSet = new Set(promotingGenes.map((g) => g.algoKey));

    const repressingGenes = [...contributions]
      .filter((g) => g.channelZ < -0.25 && !promoterSet.has(g.algoKey))
      .sort((a, b) => a.channelZ - b.channelZ)
      .slice(0, 3);

    const epistaticCodonMatches: string[] = [];
    const topPromoterKeys = new Set(
      sortedPromoters.filter((g) => g.channelZ > 0.1).slice(0, 6).map((g) => g.algoKey)
    );
    if (genomicProfile?.codons) {
      for (const codon of genomicProfile.codons) {
        if (codon.genes.every((g) => topPromoterKeys.has(g))) {
          epistaticCodonMatches.push(codon.labels.join(' ⊕ '));
        }
      }
    }

    const fromMachineTransfer = Boolean(hasMachine && prevMachineSet.has(num));
    const top1 = promotingGenes[0];
    const top2 = promotingGenes[1];
    const causalSummary = top1
      ? `Rang pré-tirage #${preDrawRank}/90 · Promu par ${top1.label} (${top1.shapSharePct.toFixed(1)}%${
          top2 ? `, ${top2.label} ${top2.shapSharePct.toFixed(1)}%` : ''
        })${fromMachineTransfer ? ' · Relais Machine T-1' : ''}.`
      : `Rang pré-tirage #${preDrawRank}/90.`;

    result[num] = {
      number: num,
      preDrawRank,
      compositeScore,
      calibratedProbability: Number(calibratedProbability.toFixed(5)),
      uniformBaselineProb: UNIFORM_PROB,
      liftVsUniform,
      logitScore,
      isSelected: selectedSet.has(num),
      promotingGenes,
      repressingGenes,
      epistaticCodonMatches: epistaticCodonMatches.slice(0, 3),
      armContributions,
      fromMachineTransfer,
      historicalWinCount: winCountByNum[num] || 0,
      historicalMeanWinRank: null,
      causalSummary,
    };
  }

  return result;
}

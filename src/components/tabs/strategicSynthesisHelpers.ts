import { AlgoKey, ACTIVE_ALGO_COUNT } from '../../shared/prediction.types';
import { LABELS_MAP } from '../../hooks/useAlgorithmSync';
import type { AlgoWeights } from '../../types';
import { sanitizeWeightsForDraw } from '../../services/prediction/weightsManager';
import {
  blendWeightsWithEpigenome,
  type LiveEpigenomeGuidance,
} from '../../services/prediction/epigenomeLiveAdapter';
import type {
  DnaGeneProofStatus,
  EpigenomeDetectionSeverity,
} from '../../services/prediction/dnaGeneSequenceService';

export interface ChannelGovernanceRow {
  rank: number;
  key: AlgoKey;
  label: string;
  baseWeight: number;
  baseWeightPct: number;
  regulatedWeight: number;
  regulatedWeightPct: number;
  deltaPct: number;
  ebCredPct: number | null;
  proofStatus: DnaGeneProofStatus | null;
  proofStrengthScore: number | null;
  aucMean: number | null;
  integrityStatus: EpigenomeDetectionSeverity | null;
  isLockedZero: boolean;
  lockReason?: string;
}

export interface WeightDistributionStats {
  count: number;
  uniformShare: number;
  entropyNormalized: number;
  effectiveChannels: number;
  concentration: number;
  dominant: { name: string; share: number };
  underWeighted: number;
  sharesByName: Record<string, number>;
}

export function computeWeightDistributionStats(
  weights: AlgoWeights | null | undefined
): WeightDistributionStats | null {
  if (!weights) return null;
  const shares = Object.entries(weights)
    .filter(([, w]) => typeof w === 'number' && Number.isFinite(w) && w > 0)
    .map(([name, w]) => ({ name, share: w }));
  const total = shares.reduce((acc, s) => acc + s.share, 0);
  if (total <= 0 || shares.length < 2) return null;

  const normalized = shares.map((s) => ({ name: s.name, share: s.share / total }));
  const sorted = [...normalized].sort((a, b) => b.share - a.share);
  const uniformShare = 1 / normalized.length;
  const sharesByName: Record<string, number> = {};
  normalized.forEach((s) => {
    sharesByName[s.name] = s.share;
  });

  const absoluteEntropy = -normalized.reduce(
    (acc, s) => acc + (s.share > 0 ? s.share * Math.log(s.share) : 0),
    0
  );
  const hhi = normalized.reduce((acc, s) => acc + s.share * s.share, 0);

  return {
    count: normalized.length,
    uniformShare,
    entropyNormalized: absoluteEntropy / Math.log(normalized.length),
    effectiveChannels: Math.exp(absoluteEntropy),
    concentration:
      normalized.length > 1 ? (hhi - uniformShare) / (1 - uniformShare) : 1,
    dominant: sorted[0],
    underWeighted: normalized.filter((s) => s.share < uniformShare).length,
    sharesByName,
  };
}

/**
 * Construit la table complète des 24 canaux actifs avec poids persistés (base),
 * poids régulés en live par EpiGenome-SQ, écart Δ%, crédibilité EB et statut de preuve.
 */
export function buildAllChannelGovernanceRows(params: {
  drawName: string;
  baseWeights: AlgoWeights;
  guidance: LiveEpigenomeGuidance | null;
  hasMachine: boolean;
}): {
  rows: ChannelGovernanceRow[];
  baseNormalized: AlgoWeights;
  regulatedNormalized: AlgoWeights;
  maxAbsDeltaPct: number;
  activeChannelsCount: number;
  totalChannelsCount: number;
} {
  const { drawName, baseWeights, guidance, hasMachine } = params;
  const baseNormalized = sanitizeWeightsForDraw(drawName, baseWeights);
  const regulatedNormalized = guidance
    ? blendWeightsWithEpigenome(baseNormalized, guidance, hasMachine)
    : baseNormalized;

  const geneByKey = new Map(
    (guidance?.synthesis.geneSequence ?? []).map((g) => [g.key, g])
  );

  const rawRows: Omit<ChannelGovernanceRow, 'rank'>[] = Object.values(AlgoKey).map(
    (key) => {
      const isLockedZero = key === AlgoKey.MACHINE_TRANSFER && !hasMachine;
      const baseWeight = isLockedZero ? 0 : Number(baseNormalized[key] ?? 0);
      const regulatedWeight = isLockedZero
        ? 0
        : Number(regulatedNormalized[key] ?? baseWeight);
      const baseWeightPct = Number((baseWeight * 100).toFixed(2));
      const regulatedWeightPct = Number((regulatedWeight * 100).toFixed(2));
      const deltaPct = Number((regulatedWeightPct - baseWeightPct).toFixed(2));
      const geneNode = geneByKey.get(key);

      return {
        key,
        label: LABELS_MAP[key] || key,
        baseWeight,
        baseWeightPct,
        regulatedWeight,
        regulatedWeightPct,
        deltaPct,
        ebCredPct: geneNode
          ? Number((geneNode.ebCredibility * 100).toFixed(1))
          : null,
        proofStatus: geneNode ? geneNode.proofValidation.status : null,
        proofStrengthScore: geneNode
          ? geneNode.proofValidation.proofStrengthScore
          : null,
        aucMean: geneNode ? geneNode.proofValidation.aucMean : null,
        integrityStatus: geneNode ? geneNode.geneIntegrityStatus : null,
        isLockedZero,
        lockReason: isLockedZero ? 'Tirage sans machine (0% fixe)' : undefined,
      };
    }
  );

  rawRows.sort((a, b) => {
    if (b.regulatedWeight !== a.regulatedWeight) {
      return b.regulatedWeight - a.regulatedWeight;
    }
    if (b.baseWeight !== a.baseWeight) {
      return b.baseWeight - a.baseWeight;
    }
    return a.label.localeCompare(b.label);
  });

  const rows: ChannelGovernanceRow[] = rawRows.map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));

  const maxAbsDeltaPct = rows.reduce(
    (max, r) => Math.max(max, Math.abs(r.deltaPct)),
    0
  );
  const activeChannelsCount = rows.filter((r) => !r.isLockedZero).length;

  return {
    rows,
    baseNormalized,
    regulatedNormalized,
    maxAbsDeltaPct: Number(maxAbsDeltaPct.toFixed(2)),
    activeChannelsCount,
    totalChannelsCount: ACTIVE_ALGO_COUNT,
  };
}

import type { AlgoWeights, DrawResult } from '../../types';
import { purifyHistoryForDraw } from '../../utils/arrayUtils';
import { drawHasMachineNumbers } from '../../config/networks';
import { getDefaultWeights } from './weightsManager';
import {
  createMicroDnaContext,
  computeCompositeRanksFromMicroDnaContext,
  type PrecomputedMicroDnaContext,
} from './microDnaService';
import {
  findMatchingAuditLogForDraw,
  prepareEffectiveNormalizedWeights,
  qualifyNumberDna,
  type NumberDnaAttribution,
  type PredictionDnaAuditLog,
} from './dnaAuditLogService';
import { DOMAIN_SIZE } from '../workers/sharedOptimizerCore';

export interface ForensicPreDrawNumberDetail {
  number: number;
  preDrawRank: number;
  compositeScore: number;
  attribution: NumberDnaAttribution;
}

export interface ForensicEntrySnapshot {
  entryId: string;
  traceability: 'LOG_PRE_TIRAGE' | 'CAUSAL_ANTE_TIRAGE';
  hasMachine: boolean;
  predictedDetails: Record<number, ForensicPreDrawNumberDetail>;
  winnerDetails: Record<number, ForensicPreDrawNumberDetail>;
  meanPredictedRank: number | null;
  meanWinnerRank: number | null;
  top18PredictedCount: number;
  top18WinnerCount: number;
  dominantDriverLabel: string | null;
}

export interface ForensicSnapshotQuery {
  entryId: string;
  predictedNumbers: number[];
  targetDraw?: DrawResult | null;
  dateHint?: string;
  weightsOverride?: AlgoWeights | Record<string, number> | null;
}

const findDrawIndexInHistory = (
  pureHistory: DrawResult[],
  targetDraw?: DrawResult | null,
  dateHint?: string
): number => {
  if (pureHistory.length === 0) return -1;
  if (targetDraw) {
    const byIdOrCombo = pureHistory.findIndex(
      (d) =>
        (targetDraw.id && d.id === targetDraw.id) ||
        (d.date === targetDraw.date &&
          Array.isArray(targetDraw.gagnants) &&
          d.gagnants.length === targetDraw.gagnants.length &&
          d.gagnants.every((g, i) => g === targetDraw.gagnants[i]))
    );
    if (byIdOrCombo >= 0) return byIdOrCombo;
  }
  if (dateHint) {
    const cleanHint = dateHint.trim();
    const byDate = pureHistory.findIndex((d) => d.date === cleanHint);
    if (byDate >= 0) return byDate;
  }
  return -1;
};

/**
 * Construit de manière strictement causale et déterministe les rangs pré-tirage (#1..90)
 * et les attributions ADN pour une liste d'entrées de journaux forensiques (mémoïsant par tranche d'historique).
 */
export const buildForensicSnapshotsMap = (
  drawName: string,
  rawHistory: DrawResult[],
  defaultWeights: AlgoWeights,
  queries: ForensicSnapshotQuery[],
  storedDnaLogs: PredictionDnaAuditLog[] = []
): Record<string, ForensicEntrySnapshot> => {
  const pureHistory = purifyHistoryForDraw(drawName, rawHistory);
  const allowMachineByDraw = drawHasMachineNumbers(drawName || undefined, pureHistory);

  interface CachedSlice {
    antecedent: DrawResult[];
    ctx: PrecomputedMicroDnaContext;
    ranks: Record<number, { rank: number; compositeScore: number }>;
    effectiveWeights: AlgoWeights;
    hasMachine: boolean;
  }
  const sliceCache = new Map<string, CachedSlice>();

  const getSliceContext = (
    drawIdx: number,
    weightsInput?: AlgoWeights | Record<string, number> | null
  ): CachedSlice => {
    const rawW =
      weightsInput && Object.keys(weightsInput).length > 0
        ? (weightsInput as AlgoWeights)
        : defaultWeights && Object.keys(defaultWeights).length > 0
        ? defaultWeights
        : getDefaultWeights();
    const weightSig = Object.keys(rawW)
      .sort()
      .map((k) => `${k}:${Number((rawW as Record<string, number>)[k] ?? 0).toFixed(4)}`)
      .join('|');
    const cacheKey = `${drawIdx}_${weightSig}`;
    const existing = sliceCache.get(cacheKey);
    if (existing) return existing;

    const antecedent = drawIdx >= 0 ? pureHistory.slice(drawIdx + 1) : pureHistory;
    const ctx = createMicroDnaContext(drawName, antecedent);
    const hasMachine = allowMachineByDraw && ctx.hasMachine;
    const effectiveWeights = prepareEffectiveNormalizedWeights(rawW, hasMachine);
    const ranks = computeCompositeRanksFromMicroDnaContext(
      { ...ctx, hasMachine },
      effectiveWeights as Record<string, number>
    );
    const computed: CachedSlice = {
      antecedent,
      ctx: { ...ctx, hasMachine },
      ranks,
      effectiveWeights,
      hasMachine,
    };
    sliceCache.set(cacheKey, computed);
    return computed;
  };

  const out: Record<string, ForensicEntrySnapshot> = {};

  for (const q of queries) {
    const drawIdx = findDrawIndexInHistory(pureHistory, q.targetDraw, q.dateHint);
    const resolvedDraw =
      q.targetDraw || (drawIdx >= 0 ? pureHistory[drawIdx] : null);
    const matchedLog = resolvedDraw
      ? findMatchingAuditLogForDraw(storedDnaLogs, resolvedDraw)
      : null;

    const slice = getSliceContext(
      drawIdx,
      q.weightsOverride || matchedLog?.activeWeights
    );

    const predictedUnique = Array.from(
      new Set(
        (q.predictedNumbers || []).filter(
          (n) => Number.isFinite(n) && n >= 1 && n <= DOMAIN_SIZE
        )
      )
    );
    const winnersUnique = Array.from(
      new Set(
        (resolvedDraw?.gagnants || []).filter(
          (n) => Number.isFinite(n) && n >= 1 && n <= DOMAIN_SIZE
        )
      )
    );

    const machineContext = resolvedDraw
      ? {
          currentMachine: resolvedDraw.machine,
          prevMachine: slice.antecedent[0]?.machine,
        }
      : undefined;

    const predictedDetails: Record<number, ForensicPreDrawNumberDetail> = {};
    let predRankSum = 0;
    let top18PredictedCount = 0;
    const driverFreq: Record<string, number> = {};

    predictedUnique.forEach((num, idx) => {
      const attr = qualifyNumberDna(
        num,
        drawName,
        slice.antecedent,
        slice.effectiveWeights,
        predictedUnique,
        idx + 1,
        slice.ctx,
        slice.ranks,
        machineContext
      );
      const rankInfo = slice.ranks[num] || {
        rank: attr.preDrawRank ?? DOMAIN_SIZE,
        compositeScore: attr.compositeScore ?? attr.predictedScore,
      };
      predictedDetails[num] = {
        number: num,
        preDrawRank: rankInfo.rank,
        compositeScore: rankInfo.compositeScore,
        attribution: attr,
      };
      predRankSum += rankInfo.rank;
      if (rankInfo.rank <= 18) top18PredictedCount++;
      if (attr.dominantAlgoLabel) {
        driverFreq[attr.dominantAlgoLabel] =
          (driverFreq[attr.dominantAlgoLabel] || 0) + 1;
      }
    });

    const winnerDetails: Record<number, ForensicPreDrawNumberDetail> = {};
    let winnerRankSum = 0;
    let top18WinnerCount = 0;
    let hasReconciledLogAttribution = false;

    winnersUnique.forEach((num, idx) => {
      const storedAttr = matchedLog?.winningNumbersAttribution?.[num];
      if (storedAttr && typeof storedAttr.preDrawRank === 'number') {
        hasReconciledLogAttribution = true;
        winnerDetails[num] = {
          number: num,
          preDrawRank: storedAttr.preDrawRank,
          compositeScore:
            storedAttr.compositeScore ?? slice.ranks[num]?.compositeScore ?? 0,
          attribution: storedAttr,
        };
        winnerRankSum += storedAttr.preDrawRank;
        if (storedAttr.preDrawRank <= 18) top18WinnerCount++;
      } else {
        const attr = qualifyNumberDna(
          num,
          drawName,
          slice.antecedent,
          slice.effectiveWeights,
          predictedUnique,
          idx + 1,
          slice.ctx,
          slice.ranks,
          machineContext
        );
        const rankInfo = slice.ranks[num] || {
          rank: attr.preDrawRank ?? DOMAIN_SIZE,
          compositeScore: attr.compositeScore ?? attr.predictedScore,
        };
        winnerDetails[num] = {
          number: num,
          preDrawRank: rankInfo.rank,
          compositeScore: rankInfo.compositeScore,
          attribution: attr,
        };
        winnerRankSum += rankInfo.rank;
        if (rankInfo.rank <= 18) top18WinnerCount++;
      }
    });

    let dominantDriverLabel: string | null = null;
    let maxDriverCnt = 0;
    for (const [label, cnt] of Object.entries(driverFreq)) {
      if (cnt > maxDriverCnt) {
        maxDriverCnt = cnt;
        dominantDriverLabel = label;
      }
    }

    out[q.entryId] = {
      entryId: q.entryId,
      traceability: hasReconciledLogAttribution ? 'LOG_PRE_TIRAGE' : 'CAUSAL_ANTE_TIRAGE',
      hasMachine: slice.hasMachine,
      predictedDetails,
      winnerDetails,
      meanPredictedRank:
        predictedUnique.length > 0
          ? Number((predRankSum / predictedUnique.length).toFixed(1))
          : null,
      meanWinnerRank:
        winnersUnique.length > 0
          ? Number((winnerRankSum / winnersUnique.length).toFixed(1))
          : null,
      top18PredictedCount,
      top18WinnerCount,
      dominantDriverLabel,
    };
  }

  return out;
};

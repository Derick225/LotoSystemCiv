import { AlgoWeights, DrawResult } from '../../types';
import { purifyHistoryForDraw } from '../../utils/arrayUtils';
import { drawHasMachineNumbers } from '../../config/networks';
import { DOMAIN_SIZE } from '../workers/sharedOptimizerCore';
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

export interface ForensicBallDetail {
  number: number;
  preDrawRank: number;
  attribution: NumberDnaAttribution;
}

export interface ForensicEntrySnapshot {
  entryId: string;
  hasMachine: boolean;
  traceability: 'LOG_PRE_TIRAGE' | 'CAUSAL_ANTE_TIRAGE';
  dominantDriverLabel: string | null;
  meanPredictedRank: number | null;
  meanWinnerRank: number | null;
  top18WinnerCount: number;
  predictedDetails: Record<number, ForensicBallDetail>;
  winnerDetails: Record<number, ForensicBallDetail>;
}

export interface ForensicSnapshotQuery {
  entryId: string;
  predictedNumbers: number[];
  targetDraw?: DrawResult | null;
  weightsOverride?: AlgoWeights | Record<string, number> | null;
  dateHint?: string;
}

const findDrawIndex = (
  pureHistory: DrawResult[],
  targetDraw?: DrawResult | null,
  dateHint?: string
): number => {
  if (pureHistory.length === 0) return -1;

  if (targetDraw) {
    const idx = pureHistory.findIndex(
      (d) =>
        (targetDraw.id && d.id === targetDraw.id) ||
        (d.date === targetDraw.date &&
          d.gagnants.length === targetDraw.gagnants.length &&
          d.gagnants.every((g, i) => g === targetDraw.gagnants[i])) ||
        (d.gagnants.length === targetDraw.gagnants.length &&
          d.gagnants.every((g, i) => g === targetDraw.gagnants[i]))
    );
    if (idx >= 0) return idx;
  }

  if (dateHint) {
    const hintPrefix = dateHint.slice(0, 10);
    const idx = pureHistory.findIndex(
      (d) => d.date === dateHint || (hintPrefix.length === 10 && d.date.startsWith(hintPrefix))
    );
    if (idx >= 0) return idx;
  }

  return -1;
};

const computeTop18Cutoff = (): number => Math.round(DOMAIN_SIZE * 0.2);

export const buildForensicSnapshotsMap = (
  drawName: string,
  history: DrawResult[],
  defaultWeights: AlgoWeights,
  queries: ForensicSnapshotQuery[],
  storedDnaLogs: PredictionDnaAuditLog[] = []
): Record<string, ForensicEntrySnapshot> => {
  const result: Record<string, ForensicEntrySnapshot> = {};
  if (!Array.isArray(queries) || queries.length === 0) return result;

  const pureHistory = purifyHistoryForDraw(drawName, history);
  const ctxCache = new Map<number, PrecomputedMicroDnaContext>();
  const ranksCache = new Map<
    string,
    Record<number, { rank: number; compositeScore: number }>
  >();

  const getContextForOffset = (offset: number): PrecomputedMicroDnaContext => {
    const cached = ctxCache.get(offset);
    if (cached) return cached;
    const antecedentHistory =
      offset >= 0 && offset < pureHistory.length
        ? pureHistory.slice(offset)
        : pureHistory;
    const ctx = createMicroDnaContext(drawName, antecedentHistory);
    ctxCache.set(offset, ctx);
    return ctx;
  };

  const getRanksForKey = (
    offset: number,
    ctx: PrecomputedMicroDnaContext,
    effectiveWeights: AlgoWeights
  ): Record<number, { rank: number; compositeScore: number }> => {
    const weightSig = Object.entries(effectiveWeights)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${Number(v || 0).toFixed(5)}`)
      .join('|');
    const cacheKey = `${offset}::${weightSig}`;
    const cached = ranksCache.get(cacheKey);
    if (cached) return cached;
    const ranks = computeCompositeRanksFromMicroDnaContext(
      ctx,
      effectiveWeights as Record<string, number>
    );
    ranksCache.set(cacheKey, ranks);
    return ranks;
  };

  const top18Limit = computeTop18Cutoff();

  for (const query of queries) {
    if (!query || !query.entryId) continue;

    const drawIndex = findDrawIndex(pureHistory, query.targetDraw, query.dateHint);
    const antecedentOffset = drawIndex >= 0 ? drawIndex + 1 : 0;
    const ctx = getContextForOffset(antecedentOffset);
    const antecedentHistory = ctx.drawHistory;

    const matchingLog =
      (query.targetDraw
        ? findMatchingAuditLogForDraw(storedDnaLogs, query.targetDraw)
        : null) ||
      storedDnaLogs.find((l) => l.predictionId === query.entryId) ||
      null;

    const traceability: ForensicEntrySnapshot['traceability'] = matchingLog
      ? 'LOG_PRE_TIRAGE'
      : 'CAUSAL_ANTE_TIRAGE';

    const effectiveHasMachine =
      ctx.hasMachine && drawHasMachineNumbers(drawName, antecedentHistory);
    const effectiveWeights = prepareEffectiveNormalizedWeights(
      (query.weightsOverride as AlgoWeights | undefined) ||
        matchingLog?.activeWeights ||
        defaultWeights,
      effectiveHasMachine
    );
    const ranks = getRanksForKey(antecedentOffset, ctx, effectiveWeights);

    const matchedDraw = drawIndex >= 0 ? pureHistory[drawIndex] : query.targetDraw;
    const machineContext = {
      currentMachine: matchedDraw?.machine,
      prevMachine: antecedentHistory[0]?.machine,
    };

    const validPredicted = (query.predictedNumbers || []).filter(
      (n) => Number.isFinite(n) && n >= 1 && n <= DOMAIN_SIZE
    );

    const predictedDetails: Record<number, ForensicBallDetail> = {};
    const predictedRankValues: number[] = [];
    const driverCounts = new Map<string, number>();

    validPredicted.forEach((num, idx) => {
      const attr = qualifyNumberDna(
        num,
        drawName,
        antecedentHistory,
        effectiveWeights,
        validPredicted,
        idx + 1,
        ctx,
        ranks,
        machineContext
      );
      const preDrawRank = attr.preDrawRank ?? ranks[num]?.rank ?? DOMAIN_SIZE;
      predictedDetails[num] = {
        number: num,
        preDrawRank,
        attribution: attr,
      };
      predictedRankValues.push(preDrawRank);
      if (attr.dominantAlgoLabel) {
        driverCounts.set(
          attr.dominantAlgoLabel,
          (driverCounts.get(attr.dominantAlgoLabel) || 0) + 1
        );
      }
    });

    const winners = Array.isArray(query.targetDraw?.gagnants)
      ? query.targetDraw!.gagnants.filter(
          (n) => Number.isFinite(n) && n >= 1 && n <= DOMAIN_SIZE
        )
      : [];

    const winnerDetails: Record<number, ForensicBallDetail> = {};
    const winnerRankValues: number[] = [];
    let top18WinnerCount = 0;

    winners.forEach((gn, idx) => {
      const loggedAttr = matchingLog?.winningNumbersAttribution?.[gn];
      const hasCompleteLoggedAttr =
        !!loggedAttr &&
        typeof loggedAttr.preDrawRank === 'number' &&
        !!loggedAttr.algoDeltas &&
        Boolean(loggedAttr.causalCategory);

      const attr = hasCompleteLoggedAttr
        ? loggedAttr!
        : qualifyNumberDna(
            gn,
            drawName,
            antecedentHistory,
            effectiveWeights,
            validPredicted,
            idx + 1,
            ctx,
            ranks,
            machineContext
          );
      const preDrawRank = attr.preDrawRank ?? ranks[gn]?.rank ?? DOMAIN_SIZE;
      winnerDetails[gn] = {
        number: gn,
        preDrawRank,
        attribution: attr,
      };
      winnerRankValues.push(preDrawRank);
      if (preDrawRank <= top18Limit) {
        top18WinnerCount++;
      }
      if (predictedRankValues.length === 0 && attr.dominantAlgoLabel) {
        driverCounts.set(
          attr.dominantAlgoLabel,
          (driverCounts.get(attr.dominantAlgoLabel) || 0) + 1
        );
      }
    });

    let dominantDriverLabel: string | null = null;
    let bestDriverCount = 0;
    driverCounts.forEach((count, label) => {
      if (count > bestDriverCount) {
        bestDriverCount = count;
        dominantDriverLabel = label;
      }
    });

    const meanPredictedRank =
      predictedRankValues.length > 0
        ? Number(
            (
              predictedRankValues.reduce((sum, r) => sum + r, 0) /
              predictedRankValues.length
            ).toFixed(1)
          )
        : null;

    const meanWinnerRank =
      winnerRankValues.length > 0
        ? Number(
            (
              winnerRankValues.reduce((sum, r) => sum + r, 0) /
              winnerRankValues.length
            ).toFixed(1)
          )
        : null;

    result[query.entryId] = {
      entryId: query.entryId,
      hasMachine: effectiveHasMachine,
      traceability,
      dominantDriverLabel,
      meanPredictedRank,
      meanWinnerRank,
      top18WinnerCount,
      predictedDetails,
      winnerDetails,
    };
  }

  return result;
};

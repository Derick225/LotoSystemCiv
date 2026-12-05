import { DrawResult, AlgoWeights } from '../../types';
import {
  AlgoKey,
  RETIRED_ALGO_WEIGHT_KEYS,
  classifyAlgoChannelType,
} from '../../shared/prediction.types';
import {
  calculateMicroDNAPerNumber,
  createMicroDnaContext,
  computeCompositeRanksFromMicroDnaContext,
  PrecomputedMicroDnaContext,
} from './microDnaService';
import { computeModelDnaFingerprint } from './modelDnaKnowledgeBase';
import { getDefaultWeights, normalizeWeights } from './weightsManager';
import { purifyHistoryForDraw } from '../../utils/arrayUtils';
import { getDeterministicUUID } from '../../utils/mathUtils';
import { drawHasMachineNumbers } from '../../config/networks';
import { DOMAIN_SIZE, T0_CYCLE } from '../workers/sharedOptimizerCore';
import { get, set } from 'idb-keyval';
import { CANONICAL_LABELS_MAP as LABELS_MAP } from '../../shared/algorithmRegistry';

export type CausalDnaCategory =
  | 'DIRECT_HIT'
  | 'RESONANT_HARMONIC'
  | 'GAP_RECOVERY'
  | 'MARKOV_TRANSITION'
  | 'TOPOLOGICAL_SPATIAL'
  | 'NOISE_ATTRIBUTED';

export interface NumberDnaAttribution {
  number: number;
  isHit: boolean;
  predictedScore: number;
  microDna: Record<string, number>;
  dominantAlgo: string;
  dominantAlgoLabel: string;
  dominantWeight: number;
  spectralPower: number;
  selectionRank?: number;
  preDrawRank?: number;
  compositeScore?: number;
  inMachineTray?: boolean;
  fromPrevMachine?: boolean;
  algoDeltas?: Record<string, number>;
  normalizedWeightsUsed?: Record<string, number>;
  causalCategory: CausalDnaCategory;
  explanation: string;
}

export interface PredictionDnaAuditLog {
  id: string;
  predictionId: string;
  drawName: string;
  timestamp: number;
  formattedDate: string;
  dnaFingerprint: string;
  activeWeights: AlgoWeights;
  suggestedNumbers: number[];
  numbersMicroDna: Record<number, Record<string, number>>;
  dominantAlgos: Record<number, string>;
  metricsSnapshot?: {
    entropy: number;
    hurst: number;
    confidence: number;
    regime?: string;
  };
  drawResultId?: string;
  reconciledAt?: number;
  actualWinningNumbers?: number[];
  winningNumbersAttribution?: Record<number, NumberDnaAttribution>;
  driftScore?: number;
  status: 'LOGGED_PRE_DRAW' | 'RECONCILED_POST_DRAW';
}

export interface DnaPerformanceDriftReport {
  drawName: string;
  computedAt: string;
  evaluatedDrawsCount: number;
  lastDrawDate?: string;
  winningNumbers?: number[];
  overallDriftPercentage: number;
  klDivergence: number;
  brierScore: number;
  hitCount: number;
  hitRate: number;
  injectedDnaFingerprint: string;
  activeWeights: AlgoWeights;
  algorithmDriftBreakdown: {
    algoKey: string;
    label: string;
    injectedWeight: number;
    empiricalUtility: number;
    driftDelta: number;
    status: 'OPTIMAL' | 'OVER_WEIGHTED' | 'UNDER_WEIGHTED' | 'DIVERGENT';
    hitContributionCount: number;
  }[];
  winningNumbersAttribution: NumberDnaAttribution[];
  causalSummary: string[];
  recommendedDnaAdjustments: {
    algoKey: string;
    currentWeight: number;
    recommendedWeight: number;
    adjustmentDelta: number;
    reason: string;
  }[];
}

export interface MultiDrawAlgoStat {
  algoKey: string;
  label: string;
  familyId: number;
  activeWeightPct: number;
  meanWinningActivationPct: number;
  deltaPct: number;
  liftRatio: number;
  dominanceCount: number;
  dominanceSharePct: number;
}

export interface MultiDrawTimelinePoint {
  drawId: string;
  date: string;
  winningNumbers: number[];
  meanPreDrawRank: number;
  top10Count: number;
  top18Count: number;
  meanSpectralPower: number;
  dominantAlgo: string;
  dominantAlgoLabel: string;
}

export interface MultiDrawDnaSummary {
  drawName: string;
  windowRequested: number;
  evaluatedDrawsCount: number;
  totalWinningBalls: number;
  hasMachine: boolean;
  meanPreDrawRank: number;
  expectedUniformRank: number;
  top10CaptureCount: number;
  top10CaptureRatePct: number;
  expectedTop10RatePct: number;
  top18CaptureCount: number;
  top18CaptureRatePct: number;
  expectedTop18RatePct: number;
  meanSpectralPower: number;
  categoryDistribution: Record<CausalDnaCategory, number>;
  algoStats: MultiDrawAlgoStat[];
  timeline: MultiDrawTimelinePoint[];
}

export interface MultiDrawRecalibrationDelta {
  algoKey: string;
  label: string;
  currentPct: number;
  targetPct: number;
  deltaPct: number;
  liftRatio: number;
}

export interface MultiDrawRecalibrationPreview {
  recommendedWeights: AlgoWeights;
  sampleConfidence: number;
  maxProposedDeltaPct: number;
  topIncreases: MultiDrawRecalibrationDelta[];
  topDecreases: MultiDrawRecalibrationDelta[];
}

const STORAGE_PREFIX = 'lotopro_dna_audit_logs_';
const MAX_LOGS_PER_DRAW = 40;
const DNA_AUDIT_IN_MEMORY_MAP = new Map<string, PredictionDnaAuditLog[]>();
const ALL_ALGO_KEYS = Object.values(AlgoKey);
const VALID_ALGO_KEY_SET = new Set<string>(ALL_ALGO_KEYS);

const RESONANT_HARMONIC_KEYS = new Set<string>([
  AlgoKey.SPECTRAL,
  AlgoKey.INTER_MONTHLY_RESONANCE,
  AlgoKey.FRACTAL,
  AlgoKey.ISOLATION_ANOMALY,
  AlgoKey.SEQUENCE_PATTERN,
  AlgoKey.ECHO_STATE,
  AlgoKey.GAP_PATTERN,
]);

const MARKOV_TRANSITION_KEYS = new Set<string>([
  AlgoKey.MARKOV,
  AlgoKey.INTER_DRAW_RESONANCE,
  AlgoKey.MACHINE_TRANSFER,
  AlgoKey.GAP_BAND_SEQUENCE,
]);

const GAP_RECOVERY_KEYS = new Set<string>([
  AlgoKey.GAPS,
  AlgoKey.FREQUENCY,
  AlgoKey.BAYES,
  AlgoKey.MOMENTUM,
  AlgoKey.TEMPORAL,
  AlgoKey.GAP_CADENCE,
  AlgoKey.GAP_TREND,
  AlgoKey.GAP_SEQUENCE,
  AlgoKey.SHADOW_PROBABILITY,
]);

const TOPOLOGICAL_SPATIAL_KEYS = new Set<string>([
  AlgoKey.SPATIAL,
  AlgoKey.DERIVED_NEIGHBOR,
  AlgoKey.AFFINITY,
  AlgoKey.NETWORK_CORRELATION,
  AlgoKey.JACCARD,
]);

const getStorageKey = (drawName: string): string => {
  const normalized = (drawName || 'default').trim().toLowerCase().replace(/\s+/g, '_');
  return `${STORAGE_PREFIX}${normalized}`;
};

/**
 * Prépare des poids L1 normalisés en masquant les canaux retirés et
 * `MACHINE_TRANSFER` lorsque le tirage ne possède pas de numéros machine.
 */
export const prepareEffectiveNormalizedWeights = (
  activeWeights: AlgoWeights | undefined,
  hasMachine: boolean
): AlgoWeights => {
  const base = normalizeWeights(activeWeights || getDefaultWeights());
  const adjusted: Record<string, number> = {};
  let activeSum = 0;

  for (const k of ALL_ALGO_KEYS) {
    const retired = RETIRED_ALGO_WEIGHT_KEYS.has(k);
    const machineBlocked = k === AlgoKey.MACHINE_TRANSFER && !hasMachine;
    const val = !retired && !machineBlocked ? Math.max(0, Number(base[k]) || 0) : 0;
    adjusted[k] = val;
    activeSum += val;
  }

  if (activeSum > 0) {
    for (const k of ALL_ALGO_KEYS) {
      adjusted[k] = adjusted[k] / activeSum;
    }
  } else {
    const eligible = ALL_ALGO_KEYS.filter(
      (k) => !RETIRED_ALGO_WEIGHT_KEYS.has(k) && (hasMachine || k !== AlgoKey.MACHINE_TRANSFER)
    );
    const uni = eligible.length > 0 ? 1 / eligible.length : 0;
    for (const k of eligible) {
      adjusted[k] = uni;
    }
  }

  return adjusted as AlgoWeights;
};

const pickDominantAlgo = (behavioralDna: Record<string, number>): { algo: string; weight: number } => {
  let bestAlgo: string = AlgoKey.BAYES;
  let maxWeight = -Infinity;

  for (const [algo, weight] of Object.entries(behavioralDna)) {
    if (weight > maxWeight) {
      maxWeight = weight;
      bestAlgo = algo;
    }
  }

  return {
    algo: bestAlgo,
    weight: Number.isFinite(maxWeight) && maxWeight > 0 ? maxWeight : 0,
  };
};

const classifyCausalCategory = (
  dominantAlgo: string,
  behavioralDna: Record<string, number>,
  isHit: boolean
): CausalDnaCategory => {
  if (isHit) return 'DIRECT_HIT';

  const activeVals = Object.values(behavioralDna).filter((v) => v > 0);
  if (activeVals.length === 0) return 'NOISE_ATTRIBUTED';
  if (activeVals.length > 1) {
    const maxV = Math.max(...activeVals);
    const minV = Math.min(...activeVals);
    if (maxV - minV < 1e-4) {
      return 'NOISE_ATTRIBUTED';
    }
  }

  if (RESONANT_HARMONIC_KEYS.has(dominantAlgo)) return 'RESONANT_HARMONIC';
  if (MARKOV_TRANSITION_KEYS.has(dominantAlgo)) return 'MARKOV_TRANSITION';
  if (GAP_RECOVERY_KEYS.has(dominantAlgo)) return 'GAP_RECOVERY';
  if (TOPOLOGICAL_SPATIAL_KEYS.has(dominantAlgo)) return 'TOPOLOGICAL_SPATIAL';

  const fam = classifyAlgoChannelType(dominantAlgo);
  if (fam === 2) return 'RESONANT_HARMONIC';
  if (fam === 1) return 'GAP_RECOVERY';
  if (fam === 3) return 'TOPOLOGICAL_SPATIAL';
  return 'MARKOV_TRANSITION';
};

/**
 * Enregistre systématiquement l'ADN actif utilisé lors de la génération d'une prédiction.
 * Conforme à la règle d'isolation absolue des tirages (TIRAGE ISOLATION RULE).
 */
export const logActivePredictionDna = async (
  drawName: string,
  predictionId: string,
  suggestedNumbers: number[],
  activeWeights: AlgoWeights,
  history: DrawResult[] = [],
  metrics?: {
    entropy?: number;
    hurst?: number;
    confidence?: number;
    regime?: string;
  }
): Promise<PredictionDnaAuditLog> => {
  const pureHistory = purifyHistoryForDraw(drawName, history);
  const ctx = createMicroDnaContext(drawName, pureHistory);
  const effectiveHasMachine = ctx.hasMachine && drawHasMachineNumbers(drawName, pureHistory);
  const normalizedWeights = prepareEffectiveNormalizedWeights(activeWeights, effectiveHasMachine);
  const now = Date.now();
  const dnaFingerprint = computeModelDnaFingerprint(drawName, normalizedWeights);

  const numbersMicroDna: Record<number, Record<string, number>> = {};
  const dominantAlgos: Record<number, string> = {};

  suggestedNumbers.forEach((num) => {
    const micro = calculateMicroDNAPerNumber(
      drawName,
      num,
      pureHistory,
      normalizedWeights as Record<string, number>,
      ctx
    );
    numbersMicroDna[num] = micro.behavioralDna;
    dominantAlgos[num] = pickDominantAlgo(micro.behavioralDna).algo;
  });

  const auditLog: PredictionDnaAuditLog = {
    id: getDeterministicUUID(`dnalog_${drawName}_${predictionId}_${dnaFingerprint}`),
    predictionId,
    drawName,
    timestamp: now,
    formattedDate: new Date(now).toLocaleDateString('fr-FR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }),
    dnaFingerprint,
    activeWeights: normalizedWeights,
    suggestedNumbers: [...suggestedNumbers],
    numbersMicroDna,
    dominantAlgos,
    metricsSnapshot: {
      entropy: metrics?.entropy ?? 0.5,
      hurst: metrics?.hurst ?? 0.5,
      confidence: metrics?.confidence ?? 75,
      regime: metrics?.regime ?? 'STANDARD',
    },
    status: 'LOGGED_PRE_DRAW',
  };

  try {
    const key = getStorageKey(drawName);
    const existing = await getPredictionDnaLogs(drawName);
    const updated = [auditLog, ...existing.filter((l) => l.predictionId !== predictionId)].slice(
      0,
      MAX_LOGS_PER_DRAW
    );
    DNA_AUDIT_IN_MEMORY_MAP.set(key, updated);
    if (typeof indexedDB !== 'undefined') {
      await set(key, updated);
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('PREDICTION_DNA_LOGGED', {
          detail: { drawName, logId: auditLog.id, predictionId },
        })
      );
    }
  } catch (err) {
    console.warn('[DnaAuditLog] Erreur lors de la persistance:', err);
  }

  return auditLog;
};

/**
 * Récupère l'historique des logs d'ADN prédictifs pour un tirage isolé.
 */
export const getPredictionDnaLogs = async (
  drawName: string,
  limit: number = MAX_LOGS_PER_DRAW
): Promise<PredictionDnaAuditLog[]> => {
  const key = getStorageKey(drawName);
  if (typeof indexedDB === 'undefined') {
    const mem = DNA_AUDIT_IN_MEMORY_MAP.get(key) || [];
    return mem.slice(0, limit);
  }
  try {
    const raw = await get<PredictionDnaAuditLog[]>(key);
    if (Array.isArray(raw)) {
      DNA_AUDIT_IN_MEMORY_MAP.set(key, raw);
      return raw.slice(0, limit);
    }
  } catch (err) {
    console.warn('[DnaAuditLog] Erreur de lecture:', err);
  }
  const mem = DNA_AUDIT_IN_MEMORY_MAP.get(key) || [];
  return mem.slice(0, limit);
};

/**
 * Attribue et qualifie le profil ADN prédictif d'un numéro spécifique d'un tirage.
 */
export const qualifyNumberDna = (
  targetNumber: number,
  drawName: string,
  history: DrawResult[],
  activeWeights: AlgoWeights,
  predictedNumbers: number[] = [],
  rankIndex?: number,
  precomputedCtx?: PrecomputedMicroDnaContext,
  precomputedRanks?: Record<number, { rank: number; compositeScore: number }>,
  drawMachineContext?: { currentMachine?: number[]; prevMachine?: number[] }
): NumberDnaAttribution => {
  const pureHistory = precomputedCtx ? precomputedCtx.drawHistory : purifyHistoryForDraw(drawName, history);
  const ctx = precomputedCtx ?? createMicroDnaContext(drawName, pureHistory);
  const effectiveHasMachine = ctx.hasMachine && drawHasMachineNumbers(drawName, pureHistory);
  const effectiveWeights = prepareEffectiveNormalizedWeights(activeWeights, effectiveHasMachine);

  const micro = calculateMicroDNAPerNumber(
    drawName,
    targetNumber,
    pureHistory,
    effectiveWeights as Record<string, number>,
    ctx
  );

  const ranks =
    precomputedRanks ??
    computeCompositeRanksFromMicroDnaContext(ctx, effectiveWeights as Record<string, number>);
  const safeNum = Math.min(DOMAIN_SIZE, Math.max(1, Math.round(targetNumber)));
  const rankInfo = ranks[safeNum];
  const preDrawRank = rankInfo?.rank ?? DOMAIN_SIZE;
  const compositeScore = rankInfo?.compositeScore ?? 0;

  const { algo: dominantAlgo, weight: dominantWeight } = pickDominantAlgo(micro.behavioralDna);
  const isHit = predictedNumbers.includes(targetNumber);
  const dominantAlgoLabel = LABELS_MAP[dominantAlgo as AlgoKey] || dominantAlgo;

  const algoDeltas: Record<string, number> = {};
  const normalizedWeightsUsed: Record<string, number> = {};
  for (const [k, pct] of Object.entries(micro.behavioralDna)) {
    const priorPct = (Number((effectiveWeights as Record<string, number>)[k]) || 0) * 100;
    normalizedWeightsUsed[k] = Number(priorPct.toFixed(2));
    algoDeltas[k] = Number((pct - priorPct).toFixed(2));
  }

  const inMachineTray =
    effectiveHasMachine &&
    Array.isArray(drawMachineContext?.currentMachine) &&
    drawMachineContext!.currentMachine!.includes(safeNum);
  const fromPrevMachine =
    effectiveHasMachine &&
    Array.isArray(drawMachineContext?.prevMachine) &&
    drawMachineContext!.prevMachine!.includes(safeNum);

  const dominantDelta = algoDeltas[dominantAlgo] ?? 0;
  const deltaFormatted = `${dominantDelta >= 0 ? '+' : ''}${dominantDelta.toFixed(1)}%`;
  const causalCategory = classifyCausalCategory(dominantAlgo, micro.behavioralDna, isHit);

  let explanation = '';
  if (causalCategory === 'DIRECT_HIT') {
    explanation = `Impact direct : prédit au rang pré-tirage #${preDrawRank}/90, porté par ${dominantAlgoLabel} (${dominantWeight.toFixed(1)}%, Δ ${deltaFormatted} vs poids actif).`;
  } else if (causalCategory === 'RESONANT_HARMONIC') {
    explanation = `Résonance spectrale & rupture : rang pré-tirage #${preDrawRank}/90, activé par ${dominantAlgoLabel} (${dominantWeight.toFixed(1)}%, Δ ${deltaFormatted}).`;
  } else if (causalCategory === 'MARKOV_TRANSITION') {
    explanation = `Transition conditionnelle : rang pré-tirage #${preDrawRank}/90, dynamique inter-états portée par ${dominantAlgoLabel} (${dominantWeight.toFixed(1)}%, Δ ${deltaFormatted}).`;
  } else if (causalCategory === 'GAP_RECOVERY') {
    explanation = `Équilibre fréquentiel & écarts : rang pré-tirage #${preDrawRank}/90, poussée de ${dominantAlgoLabel} (${dominantWeight.toFixed(1)}%, Δ ${deltaFormatted}).`;
  } else if (causalCategory === 'TOPOLOGICAL_SPATIAL') {
    explanation = `Structure topologique & réseau : rang pré-tirage #${preDrawRank}/90, convergence ${dominantAlgoLabel} (${dominantWeight.toFixed(1)}%, Δ ${deltaFormatted}).`;
  } else {
    explanation = `Distribution anté-tirage quasi-uniforme au rang #${preDrawRank}/90 (historique insuffisant ou canaux neutres).`;
  }

  if (fromPrevMachine) {
    explanation += ' Report détecté depuis le plateau machine précédent.';
  } else if (inMachineTray) {
    explanation += ' Présent également dans le plateau machine du tirage.';
  }

  const continuousRankScore = parseFloat(
    Math.max(0, Math.min(100, ((DOMAIN_SIZE - preDrawRank + 1) / DOMAIN_SIZE) * 100)).toFixed(1)
  );

  return {
    number: targetNumber,
    isHit,
    predictedScore: isHit ? 100 : continuousRankScore,
    microDna: micro.behavioralDna,
    dominantAlgo,
    dominantAlgoLabel,
    dominantWeight,
    spectralPower: micro.spectralPower,
    selectionRank: rankIndex,
    preDrawRank,
    compositeScore,
    inMachineTray,
    fromPrevMachine,
    algoDeltas,
    normalizedWeightsUsed,
    causalCategory,
    explanation,
  };
};

/**
 * Réconcilie automatiquement les logs de prédiction en attente avec le résultat réel d'un tirage.
 */
export const reconcileDnaLogsWithDrawResult = async (
  drawName: string,
  drawResult: DrawResult,
  history: DrawResult[] = []
): Promise<number> => {
  const pureHistory = purifyHistoryForDraw(drawName, history);
  const logs = await getPredictionDnaLogs(drawName);
  if (logs.length === 0) return 0;

  const drawIndex = pureHistory.findIndex(
    (d) =>
      (drawResult.id && d.id === drawResult.id) ||
      (d.date === drawResult.date &&
        d.gagnants.length === drawResult.gagnants.length &&
        d.gagnants.every((g, i) => g === drawResult.gagnants[i]))
  );
  const antecedentHistory = drawIndex >= 0 ? pureHistory.slice(drawIndex + 1) : pureHistory;
  const ctx = createMicroDnaContext(drawName, antecedentHistory);
  const machineContext = {
    currentMachine: drawResult.machine,
    prevMachine: antecedentHistory[0]?.machine,
  };

  const winningNumbers = drawResult.gagnants || [];
  let reconciledCount = 0;

  const updatedLogs = logs.map((log) => {
    if (log.drawResultId === drawResult.id && log.status === 'RECONCILED_POST_DRAW') {
      return log;
    }

    const predicted = log.suggestedNumbers || [];
    const effectiveWeights = prepareEffectiveNormalizedWeights(
      log.activeWeights,
      ctx.hasMachine && drawHasMachineNumbers(drawName, antecedentHistory)
    );
    const ranks = computeCompositeRanksFromMicroDnaContext(
      ctx,
      effectiveWeights as Record<string, number>
    );

    const winningAttribution: Record<number, NumberDnaAttribution> = {};
    winningNumbers.forEach((num, idx) => {
      winningAttribution[num] = qualifyNumberDna(
        num,
        drawName,
        antecedentHistory,
        effectiveWeights,
        predicted,
        idx + 1,
        ctx,
        ranks,
        machineContext
      );
    });

    const hits = winningNumbers.filter((n) => predicted.includes(n)).length;
    const hitRatio = hits / Math.max(1, winningNumbers.length);

    const expectedRatio = (log.metricsSnapshot?.confidence ?? 75) / 100;
    const performanceDelta = Math.abs(expectedRatio - hitRatio);
    const driftScore = parseFloat((Math.min(1.0, performanceDelta * 1.25) * 100).toFixed(1));

    reconciledCount++;
    return {
      ...log,
      drawResultId: drawResult.id,
      reconciledAt: Date.now(),
      actualWinningNumbers: winningNumbers,
      winningNumbersAttribution: winningAttribution,
      driftScore,
      status: 'RECONCILED_POST_DRAW' as const,
    };
  });

  const key = getStorageKey(drawName);
  DNA_AUDIT_IN_MEMORY_MAP.set(key, updatedLogs);
  if (typeof indexedDB !== 'undefined') {
    await set(key, updatedLogs);
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('PREDICTION_DNA_RECONCILED', {
        detail: { drawName, drawResultId: drawResult.id, reconciledCount },
      })
    );
  }

  return reconciledCount;
};

const isAttributionSchemaComplete = (
  attrMap: Record<number, NumberDnaAttribution> | undefined,
  winners: number[]
): boolean => {
  if (!attrMap) return false;
  return winners.every((num) => {
    const a = attrMap[num];
    return (
      !!a &&
      typeof a.preDrawRank === 'number' &&
      !!a.algoDeltas &&
      VALID_ALGO_KEY_SET.has(a.dominantAlgo)
    );
  });
};

export const findMatchingAuditLogForDraw = (
  logs: PredictionDnaAuditLog[],
  drawResult: DrawResult
): PredictionDnaAuditLog | null => {
  if (!drawResult || logs.length === 0) return null;
  const byId = logs.find((l) => drawResult.id && l.drawResultId === drawResult.id);
  if (byId) return byId;

  return (
    logs.find(
      (l) =>
        (!l.drawResultId || !drawResult.id) &&
        Array.isArray(l.actualWinningNumbers) &&
        l.actualWinningNumbers.length === drawResult.gagnants.length &&
        l.actualWinningNumbers.every((n, i) => n === drawResult.gagnants[i])
    ) || null
  );
};

/**
 * Récupère ou reconstruit de manière strictement anté-tirage l'ADN prédictif associé
 * aux numéros gagnants d'un tirage passé.
 */
export const getOrReconstructWinningNumbersDna = async (
  drawName: string,
  drawResult: DrawResult,
  fullHistory: DrawResult[],
  activeWeights?: AlgoWeights
): Promise<Record<number, NumberDnaAttribution>> => {
  const pureHistory = purifyHistoryForDraw(drawName, fullHistory);
  const logs = await getPredictionDnaLogs(drawName);
  const matchingLog = findMatchingAuditLogForDraw(logs, drawResult);

  if (
    matchingLog &&
    matchingLog.winningNumbersAttribution &&
    isAttributionSchemaComplete(matchingLog.winningNumbersAttribution, drawResult.gagnants)
  ) {
    return matchingLog.winningNumbersAttribution;
  }

  const drawIndex = pureHistory.findIndex(
    (d) =>
      (drawResult.id && d.id === drawResult.id) ||
      (d.date === drawResult.date &&
        d.gagnants.length === drawResult.gagnants.length &&
        d.gagnants.every((g, i) => g === drawResult.gagnants[i]))
  );

  const antecedentHistory = drawIndex >= 0 ? pureHistory.slice(drawIndex + 1) : pureHistory;
  const ctx = createMicroDnaContext(drawName, antecedentHistory);
  const hasMachine =
    ctx.hasMachine && drawHasMachineNumbers(drawName, pureHistory.length > 0 ? pureHistory : antecedentHistory);

  const rawWeights = activeWeights || matchingLog?.activeWeights || getDefaultWeights();
  const effectiveWeights = prepareEffectiveNormalizedWeights(rawWeights, hasMachine);
  const ranks = computeCompositeRanksFromMicroDnaContext(
    ctx,
    effectiveWeights as Record<string, number>
  );
  const predicted = matchingLog?.suggestedNumbers || [];
  const machineContext = {
    currentMachine: drawResult.machine,
    prevMachine: antecedentHistory[0]?.machine,
  };

  const attribution: Record<number, NumberDnaAttribution> = {};
  drawResult.gagnants.forEach((num, idx) => {
    attribution[num] = qualifyNumberDna(
      num,
      drawName,
      antecedentHistory,
      effectiveWeights,
      predicted,
      idx + 1,
      ctx,
      ranks,
      machineContext
    );
  });

  return attribution;
};

/**
 * Calcule l'écart de performance (drift) entre l'ADN injecté par le moteur neural
 * et la réalité statistique observée de manière strictement causale sur les derniers tirages.
 */
export const calculateDnaPerformanceDrift = async (
  drawName: string,
  history: DrawResult[],
  injectedWeights: AlgoWeights
): Promise<DnaPerformanceDriftReport> => {
  const pureHistory = purifyHistoryForDraw(drawName, history);
  const allowMachine = drawHasMachineNumbers(drawName, pureHistory);
  const normalizedInjected = prepareEffectiveNormalizedWeights(injectedWeights, allowMachine);

  const maxEvalCount = pureHistory.length > 1 ? Math.min(15, pureHistory.length - 1) : pureHistory.length;
  const evaluatedDraws = pureHistory.slice(0, maxEvalCount);
  const lastDraw = evaluatedDraws[0];
  const winningNumbers = lastDraw?.gagnants || [];

  const keys = ALL_ALGO_KEYS;
  const hitCountsPerAlgo: Record<string, number> = {};
  const sumScoresPerAlgo: Record<string, number> = {};
  keys.forEach((k) => {
    hitCountsPerAlgo[k] = 0;
    sumScoresPerAlgo[k] = 0;
  });

  let totalHits = 0;
  let totalEvaluations = 0;

  evaluatedDraws.forEach((draw, evalIdx) => {
    const antecedent =
      evalIdx + 1 < pureHistory.length ? pureHistory.slice(evalIdx + 1) : pureHistory;
    const ctx = createMicroDnaContext(drawName, antecedent);
    const drawWeights = prepareEffectiveNormalizedWeights(
      normalizedInjected,
      ctx.hasMachine && allowMachine
    );

    draw.gagnants.forEach((num) => {
      totalEvaluations++;
      const micro = calculateMicroDNAPerNumber(
        drawName,
        num,
        antecedent,
        drawWeights as Record<string, number>,
        ctx
      );

      let bestAlgo: string = AlgoKey.BAYES;
      let maxVal = -Infinity;
      Object.entries(micro.behavioralDna).forEach(([algo, val]) => {
        if (val > maxVal) {
          maxVal = val;
          bestAlgo = algo;
        }
        sumScoresPerAlgo[algo] = (sumScoresPerAlgo[algo] || 0) + val;
      });

      if (hitCountsPerAlgo[bestAlgo] !== undefined) {
        hitCountsPerAlgo[bestAlgo] += 1;
        totalHits++;
      }
    });
  });

  const totalSumScore = Object.values(sumScoresPerAlgo).reduce((a, b) => a + b, 0) || 1;
  const empiricalUtilities: Record<string, number> = {};
  keys.forEach((k) => {
    empiricalUtilities[k] = (sumScoresPerAlgo[k] || 0) / totalSumScore;
  });

  let squaredDriftSum = 0;
  let klDivSum = 0;
  const breakdown: DnaPerformanceDriftReport['algorithmDriftBreakdown'] = [];
  const adjustments: DnaPerformanceDriftReport['recommendedDnaAdjustments'] = [];

  const driftEntries = keys.map((k) => {
    const injectedW = Number(normalizedInjected[k]) || 0;
    const empiricalU = empiricalUtilities[k] || 0;
    const driftDelta = injectedW - empiricalU;
    squaredDriftSum += driftDelta * driftDelta;

    const p = Math.max(1e-6, injectedW);
    const q = Math.max(1e-6, empiricalU);
    klDivSum += p * Math.log(p / q);

    return { k, injectedW, empiricalU, driftDelta };
  });

  const rmsDrift = Math.sqrt(squaredDriftSum / keys.length);

  driftEntries.forEach(({ k, injectedW, empiricalU, driftDelta }) => {
    const z = rmsDrift > 0 ? driftDelta / rmsDrift : 0;
    const absZ = Math.abs(z);

    let status: 'OPTIMAL' | 'OVER_WEIGHTED' | 'UNDER_WEIGHTED' | 'DIVERGENT' = 'OPTIMAL';
    if (absZ > 2) {
      status = 'DIVERGENT';
    } else if (z > 1) {
      status = 'OVER_WEIGHTED';
    } else if (z < -1) {
      status = 'UNDER_WEIGHTED';
    }

    breakdown.push({
      algoKey: k,
      label: LABELS_MAP[k] || k,
      injectedWeight: parseFloat(injectedW.toFixed(4)),
      empiricalUtility: parseFloat(empiricalU.toFixed(4)),
      driftDelta: parseFloat(driftDelta.toFixed(4)),
      status,
      hitContributionCount: hitCountsPerAlgo[k] || 0,
    });

    const isDisabledChannel =
      RETIRED_ALGO_WEIGHT_KEYS.has(k) || (k === AlgoKey.MACHINE_TRANSFER && !allowMachine);
    const relevance = Math.tanh(absZ);
    const step = isDisabledChannel ? 0 : 0.5 * driftDelta * relevance;
    const recommended = isDisabledChannel ? 0 : Math.max(0.005, injectedW - step);

    adjustments.push({
      algoKey: k,
      currentWeight: parseFloat(injectedW.toFixed(4)),
      recommendedWeight: parseFloat(recommended.toFixed(4)),
      adjustmentDelta: parseFloat((-step).toFixed(4)),
      reason: isDisabledChannel
        ? `Canal désactivé ou indisponible sur ce tirage.`
        : driftDelta > 0
        ? `Surpondéré de ${(driftDelta * 100).toFixed(1)}% (${absZ.toFixed(2)}σ) par rapport aux sorties réelles.`
        : `Sous-pondéré : le modèle a manqué ${(Math.abs(driftDelta) * 100).toFixed(1)}% d'affinité observée (${absZ.toFixed(2)}σ).`,
    });
  });

  const sumRec = adjustments.reduce((a, b) => a + b.recommendedWeight, 0);
  if (sumRec > 0 && adjustments.length === keys.length) {
    adjustments.forEach((a) => {
      a.recommendedWeight = parseFloat((a.recommendedWeight / sumRec).toFixed(4));
    });
  }

  const overallDriftPercentage = parseFloat((Math.tanh(3.5 * rmsDrift) * 100).toFixed(1));
  const brierScore = parseFloat((squaredDriftSum / keys.length).toFixed(4));
  const klDivergence = parseFloat(Math.max(0, klDivSum).toFixed(4));

  const winningAttributions: NumberDnaAttribution[] = [];
  if (lastDraw) {
    const lastAntecedent = pureHistory.length > 1 ? pureHistory.slice(1) : pureHistory;
    const lastCtx = createMicroDnaContext(drawName, lastAntecedent);
    const lastWeights = prepareEffectiveNormalizedWeights(
      normalizedInjected,
      lastCtx.hasMachine && allowMachine
    );
    const lastRanks = computeCompositeRanksFromMicroDnaContext(
      lastCtx,
      lastWeights as Record<string, number>
    );
    winningNumbers.forEach((num, idx) => {
      winningAttributions.push(
        qualifyNumberDna(
          num,
          drawName,
          lastAntecedent,
          lastWeights,
          [],
          idx + 1,
          lastCtx,
          lastRanks,
          { currentMachine: lastDraw.machine, prevMachine: lastAntecedent[0]?.machine }
        )
      );
    });
  }

  const causalSummary: string[] = [
    `Drift Global Neural : ${overallDriftPercentage}% d'écart global avec la réalité des ${evaluatedDraws.length} derniers tirages.`,
    `Divergence de Kullback-Leibler : ${klDivergence} nats (entropie relative du tenseur de décision).`,
    `Brier Score probabiliste : ${brierScore} (mesure d'erreur quadratique continue).`,
  ];

  const divergentList = breakdown.filter((b) => b.status === 'DIVERGENT');
  if (divergentList.length > 0) {
    causalSummary.push(
      `Composantes en dérive critique : ${divergentList.map((d) => `${d.label} (Δ=${(d.driftDelta * 100).toFixed(1)}%)`).join(', ')}.`
    );
  } else {
    causalSummary.push(`Tenseur ADN équilibré : aucune divergence critique supérieure au seuil statistique.`);
  }

  return {
    drawName,
    computedAt: new Date().toISOString(),
    evaluatedDrawsCount: evaluatedDraws.length,
    lastDrawDate: lastDraw?.date,
    winningNumbers,
    overallDriftPercentage,
    klDivergence,
    brierScore,
    hitCount: totalHits,
    hitRate: parseFloat(((totalHits / Math.max(1, totalEvaluations)) * 100).toFixed(1)),
    injectedDnaFingerprint: computeModelDnaFingerprint(drawName, normalizedInjected),
    activeWeights: normalizedInjected,
    algorithmDriftBreakdown: breakdown.sort((a, b) => Math.abs(b.driftDelta) - Math.abs(a.driftDelta)),
    winningNumbersAttribution: winningAttributions,
    causalSummary,
    recommendedDnaAdjustments: adjustments.sort(
      (a, b) => Math.abs(b.adjustmentDelta) - Math.abs(a.adjustmentDelta)
    ),
  };
};

/**
 * Rétro-audit causal multi-tirages (fenêtre glissante N tirages strictement anté-tirage)
 * évaluant le rang pré-tirage moyen, les taux de capture Top-10 / Top-18 et le lift
 * empirique de chaque algorithme sur les numéros réellement sortis.
 */
export const computeMultiDrawWinningDnaSummary = (
  drawName: string,
  fullHistory: DrawResult[],
  activeWeights?: AlgoWeights,
  windowSize: number = 20
): MultiDrawDnaSummary => {
  const pureHistory = purifyHistoryForDraw(drawName, fullHistory);
  const expectedUniformRank = (DOMAIN_SIZE + 1) / 2; // 45.5
  const expectedTop10RatePct = (10 / DOMAIN_SIZE) * 100; // 11.11%
  const expectedTop18RatePct = (18 / DOMAIN_SIZE) * 100; // 20.00%

  const categoryDistribution: Record<CausalDnaCategory, number> = {
    DIRECT_HIT: 0,
    RESONANT_HARMONIC: 0,
    GAP_RECOVERY: 0,
    MARKOV_TRANSITION: 0,
    TOPOLOGICAL_SPATIAL: 0,
    NOISE_ATTRIBUTED: 0,
  };

  const allowMachine = drawHasMachineNumbers(drawName, pureHistory);
  const effectiveWeights = prepareEffectiveNormalizedWeights(
    activeWeights || getDefaultWeights(),
    allowMachine
  );

  if (pureHistory.length < 2) {
    return {
      drawName,
      windowRequested: windowSize,
      evaluatedDrawsCount: 0,
      totalWinningBalls: 0,
      hasMachine: allowMachine,
      meanPreDrawRank: expectedUniformRank,
      expectedUniformRank,
      top10CaptureCount: 0,
      top10CaptureRatePct: 0,
      expectedTop10RatePct,
      top18CaptureCount: 0,
      top18CaptureRatePct: 0,
      expectedTop18RatePct,
      meanSpectralPower: 0,
      categoryDistribution,
      algoStats: [],
      timeline: [],
    };
  }

  const maxEvaluated = Math.min(Math.max(1, Math.round(windowSize)), pureHistory.length - 1);
  const sumActivationPct: Record<string, number> = {};
  const dominanceCount: Record<string, number> = {};
  ALL_ALGO_KEYS.forEach((k) => {
    sumActivationPct[k] = 0;
    dominanceCount[k] = 0;
  });

  let totalWinningBalls = 0;
  let rankSum = 0;
  let spectralSum = 0;
  let top10CaptureCount = 0;
  let top18CaptureCount = 0;
  const timelineDesc: MultiDrawTimelinePoint[] = [];

  for (let idx = 0; idx < maxEvaluated; idx++) {
    const draw = pureHistory[idx];
    const antecedent = pureHistory.slice(idx + 1);
    const ctx = createMicroDnaContext(drawName, antecedent);
    const stepWeights = prepareEffectiveNormalizedWeights(
      effectiveWeights,
      ctx.hasMachine && allowMachine
    );
    const ranks = computeCompositeRanksFromMicroDnaContext(
      ctx,
      stepWeights as Record<string, number>
    );
    const machineContext = {
      currentMachine: draw.machine,
      prevMachine: antecedent[0]?.machine,
    };

    let drawRankSum = 0;
    let drawTop10 = 0;
    let drawTop18 = 0;
    let drawSpectralSum = 0;
    const drawAlgoSum: Record<string, number> = {};

    const winners = (draw.gagnants || []).filter((n) => n >= 1 && n <= DOMAIN_SIZE);
    winners.forEach((num, pos) => {
      const attr = qualifyNumberDna(
        num,
        drawName,
        antecedent,
        stepWeights,
        [],
        pos + 1,
        ctx,
        ranks,
        machineContext
      );

      totalWinningBalls++;
      const r = attr.preDrawRank ?? expectedUniformRank;
      rankSum += r;
      drawRankSum += r;

      if (r <= 10) {
        top10CaptureCount++;
        drawTop10++;
      }
      if (r <= 18) {
        top18CaptureCount++;
        drawTop18++;
      }

      spectralSum += attr.spectralPower;
      drawSpectralSum += attr.spectralPower;
      categoryDistribution[attr.causalCategory] += 1;

      if (dominanceCount[attr.dominantAlgo] !== undefined) {
        dominanceCount[attr.dominantAlgo] += 1;
      }

      for (const [algo, pct] of Object.entries(attr.microDna)) {
        sumActivationPct[algo] = (sumActivationPct[algo] || 0) + pct;
        drawAlgoSum[algo] = (drawAlgoSum[algo] || 0) + pct;
      }
    });

    let drawDomAlgo: string = AlgoKey.BAYES;
    let drawMaxPct = -Infinity;
    for (const [algo, sumPct] of Object.entries(drawAlgoSum)) {
      if (sumPct > drawMaxPct) {
        drawMaxPct = sumPct;
        drawDomAlgo = algo;
      }
    }

    if (winners.length > 0) {
      timelineDesc.push({
        drawId: draw.id || `draw_${idx}`,
        date: draw.date,
        winningNumbers: winners,
        meanPreDrawRank: Number((drawRankSum / winners.length).toFixed(2)),
        top10Count: drawTop10,
        top18Count: drawTop18,
        meanSpectralPower: Number((drawSpectralSum / winners.length).toFixed(2)),
        dominantAlgo: drawDomAlgo,
        dominantAlgoLabel: LABELS_MAP[drawDomAlgo as AlgoKey] || drawDomAlgo,
      });
    }
  }

  const denomBalls = Math.max(1, totalWinningBalls);
  const algoStats: MultiDrawAlgoStat[] = ALL_ALGO_KEYS.filter(
    (k) => !RETIRED_ALGO_WEIGHT_KEYS.has(k) && (allowMachine || k !== AlgoKey.MACHINE_TRANSFER)
  )
    .map((k) => {
      const activeWeightPct = Number(((Number(effectiveWeights[k]) || 0) * 100).toFixed(2));
      const meanWinningActivationPct = Number(((sumActivationPct[k] || 0) / denomBalls).toFixed(2));
      const deltaPct = Number((meanWinningActivationPct - activeWeightPct).toFixed(2));
      const liftRatio =
        activeWeightPct > 1e-6
          ? Number((meanWinningActivationPct / activeWeightPct).toFixed(3))
          : 1;
      const domCnt = dominanceCount[k] || 0;
      const dominanceSharePct = Number(((domCnt / denomBalls) * 100).toFixed(1));

      return {
        algoKey: k,
        label: LABELS_MAP[k] || k,
        familyId: classifyAlgoChannelType(k),
        activeWeightPct,
        meanWinningActivationPct,
        deltaPct,
        liftRatio,
        dominanceCount: domCnt,
        dominanceSharePct,
      };
    })
    .sort((a, b) =>
      b.dominanceCount !== a.dominanceCount
        ? b.dominanceCount - a.dominanceCount
        : b.liftRatio !== a.liftRatio
        ? b.liftRatio - a.liftRatio
        : b.meanWinningActivationPct - a.meanWinningActivationPct
    );

  return {
    drawName,
    windowRequested: windowSize,
    evaluatedDrawsCount: timelineDesc.length,
    totalWinningBalls,
    hasMachine: allowMachine,
    meanPreDrawRank: totalWinningBalls > 0 ? Number((rankSum / totalWinningBalls).toFixed(2)) : expectedUniformRank,
    expectedUniformRank,
    top10CaptureCount,
    top10CaptureRatePct:
      totalWinningBalls > 0 ? Number(((top10CaptureCount / totalWinningBalls) * 100).toFixed(1)) : 0,
    expectedTop10RatePct: Number(expectedTop10RatePct.toFixed(1)),
    top18CaptureCount,
    top18CaptureRatePct:
      totalWinningBalls > 0 ? Number(((top18CaptureCount / totalWinningBalls) * 100).toFixed(1)) : 0,
    expectedTop18RatePct: Number(expectedTop18RatePct.toFixed(1)),
    meanSpectralPower: totalWinningBalls > 0 ? Number((spectralSum / totalWinningBalls).toFixed(2)) : 0,
    categoryDistribution,
    algoStats,
    timeline: [...timelineDesc].reverse(),
  };
};

/**
 * Version asynchrone non-bloquante de computeMultiDrawWinningDnaSummary :
 * découpe le rétro-audit par lots pour garder le thread UI totalement fluide.
 */
export const computeMultiDrawWinningDnaSummaryAsync = async (
  drawName: string,
  fullHistory: DrawResult[],
  activeWeights?: AlgoWeights,
  windowSize: number = 20,
  shouldCancel?: () => boolean
): Promise<MultiDrawDnaSummary> => {
  const pureHistory = purifyHistoryForDraw(drawName, fullHistory);
  const expectedUniformRank = (DOMAIN_SIZE + 1) / 2;
  const expectedTop10RatePct = (10 / DOMAIN_SIZE) * 100;
  const expectedTop18RatePct = (18 / DOMAIN_SIZE) * 100;

  const categoryDistribution: Record<CausalDnaCategory, number> = {
    DIRECT_HIT: 0,
    RESONANT_HARMONIC: 0,
    GAP_RECOVERY: 0,
    MARKOV_TRANSITION: 0,
    TOPOLOGICAL_SPATIAL: 0,
    NOISE_ATTRIBUTED: 0,
  };

  const allowMachine = drawHasMachineNumbers(drawName, pureHistory);
  const effectiveWeights = prepareEffectiveNormalizedWeights(
    activeWeights || getDefaultWeights(),
    allowMachine
  );

  if (pureHistory.length < 2) {
    return {
      drawName,
      windowRequested: windowSize,
      evaluatedDrawsCount: 0,
      totalWinningBalls: 0,
      hasMachine: allowMachine,
      meanPreDrawRank: expectedUniformRank,
      expectedUniformRank,
      top10CaptureCount: 0,
      top10CaptureRatePct: 0,
      expectedTop10RatePct,
      top18CaptureCount: 0,
      top18CaptureRatePct: 0,
      expectedTop18RatePct,
      meanSpectralPower: 0,
      categoryDistribution,
      algoStats: [],
      timeline: [],
    };
  }

  const maxEvaluated = Math.min(Math.max(1, Math.round(windowSize)), pureHistory.length - 1);
  const sumActivationPct: Record<string, number> = {};
  const dominanceCount: Record<string, number> = {};
  ALL_ALGO_KEYS.forEach((k) => {
    sumActivationPct[k] = 0;
    dominanceCount[k] = 0;
  });

  let totalWinningBalls = 0;
  let rankSum = 0;
  let spectralSum = 0;
  let top10CaptureCount = 0;
  let top18CaptureCount = 0;
  const timelineDesc: MultiDrawTimelinePoint[] = [];

  for (let idx = 0; idx < maxEvaluated; idx++) {
    if (shouldCancel?.()) break;
    if (idx > 0 && idx % 3 === 0 && typeof window !== 'undefined') {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (shouldCancel?.()) break;
    }

    const draw = pureHistory[idx];
    const antecedent = pureHistory.slice(idx + 1);
    const ctx = createMicroDnaContext(drawName, antecedent);
    const stepWeights = prepareEffectiveNormalizedWeights(
      effectiveWeights,
      ctx.hasMachine && allowMachine
    );
    const ranks = computeCompositeRanksFromMicroDnaContext(
      ctx,
      stepWeights as Record<string, number>
    );
    const machineContext = {
      currentMachine: draw.machine,
      prevMachine: antecedent[0]?.machine,
    };

    let drawRankSum = 0;
    let drawTop10 = 0;
    let drawTop18 = 0;
    let drawSpectralSum = 0;
    const drawAlgoSum: Record<string, number> = {};

    const winners = (draw.gagnants || []).filter((n) => n >= 1 && n <= DOMAIN_SIZE);
    winners.forEach((num, pos) => {
      const attr = qualifyNumberDna(
        num,
        drawName,
        antecedent,
        stepWeights,
        [],
        pos + 1,
        ctx,
        ranks,
        machineContext
      );

      totalWinningBalls++;
      const r = attr.preDrawRank ?? expectedUniformRank;
      rankSum += r;
      drawRankSum += r;

      if (r <= 10) {
        top10CaptureCount++;
        drawTop10++;
      }
      if (r <= 18) {
        top18CaptureCount++;
        drawTop18++;
      }

      spectralSum += attr.spectralPower;
      drawSpectralSum += attr.spectralPower;
      categoryDistribution[attr.causalCategory] += 1;

      if (dominanceCount[attr.dominantAlgo] !== undefined) {
        dominanceCount[attr.dominantAlgo] += 1;
      }

      for (const [algo, pct] of Object.entries(attr.microDna)) {
        sumActivationPct[algo] = (sumActivationPct[algo] || 0) + pct;
        drawAlgoSum[algo] = (drawAlgoSum[algo] || 0) + pct;
      }
    });

    let drawDomAlgo: string = AlgoKey.BAYES;
    let drawMaxPct = -Infinity;
    for (const [algo, sumPct] of Object.entries(drawAlgoSum)) {
      if (sumPct > drawMaxPct) {
        drawMaxPct = sumPct;
        drawDomAlgo = algo;
      }
    }

    if (winners.length > 0) {
      timelineDesc.push({
        drawId: draw.id || `draw_${idx}`,
        date: draw.date,
        winningNumbers: winners,
        meanPreDrawRank: Number((drawRankSum / winners.length).toFixed(2)),
        top10Count: drawTop10,
        top18Count: drawTop18,
        meanSpectralPower: Number((drawSpectralSum / winners.length).toFixed(2)),
        dominantAlgo: drawDomAlgo,
        dominantAlgoLabel: LABELS_MAP[drawDomAlgo as AlgoKey] || drawDomAlgo,
      });
    }
  }

  const denomBalls = Math.max(1, totalWinningBalls);
  const algoStats: MultiDrawAlgoStat[] = ALL_ALGO_KEYS.filter(
    (k) => !RETIRED_ALGO_WEIGHT_KEYS.has(k) && (allowMachine || k !== AlgoKey.MACHINE_TRANSFER)
  )
    .map((k) => {
      const activeWeightPct = Number(((Number(effectiveWeights[k]) || 0) * 100).toFixed(2));
      const meanWinningActivationPct = Number(((sumActivationPct[k] || 0) / denomBalls).toFixed(2));
      const deltaPct = Number((meanWinningActivationPct - activeWeightPct).toFixed(2));
      const liftRatio =
        activeWeightPct > 1e-6
          ? Number((meanWinningActivationPct / activeWeightPct).toFixed(3))
          : 1;
      const domCnt = dominanceCount[k] || 0;
      const dominanceSharePct = Number(((domCnt / denomBalls) * 100).toFixed(1));

      return {
        algoKey: k,
        label: LABELS_MAP[k] || k,
        familyId: classifyAlgoChannelType(k),
        activeWeightPct,
        meanWinningActivationPct,
        deltaPct,
        liftRatio,
        dominanceCount: domCnt,
        dominanceSharePct,
      };
    })
    .sort((a, b) =>
      b.dominanceCount !== a.dominanceCount
        ? b.dominanceCount - a.dominanceCount
        : b.liftRatio !== a.liftRatio
        ? b.liftRatio - a.liftRatio
        : b.meanWinningActivationPct - a.meanWinningActivationPct
    );

  return {
    drawName,
    windowRequested: windowSize,
    evaluatedDrawsCount: timelineDesc.length,
    totalWinningBalls,
    hasMachine: allowMachine,
    meanPreDrawRank: totalWinningBalls > 0 ? Number((rankSum / totalWinningBalls).toFixed(2)) : expectedUniformRank,
    expectedUniformRank,
    top10CaptureCount,
    top10CaptureRatePct:
      totalWinningBalls > 0 ? Number(((top10CaptureCount / totalWinningBalls) * 100).toFixed(1)) : 0,
    expectedTop10RatePct: Number(expectedTop10RatePct.toFixed(1)),
    top18CaptureCount,
    top18CaptureRatePct:
      totalWinningBalls > 0 ? Number(((top18CaptureCount / totalWinningBalls) * 100).toFixed(1)) : 0,
    expectedTop18RatePct: Number(expectedTop18RatePct.toFixed(1)),
    meanSpectralPower: totalWinningBalls > 0 ? Number((spectralSum / totalWinningBalls).toFixed(2)) : 0,
    categoryDistribution,
    algoStats,
    timeline: [...timelineDesc].reverse(),
  };
};

/**
 * Calcule des poids recalibrés de manière continue et régularisée à partir d'un
 * rétro-audit multi-tirages :
 * - Shrinkage bayésien dérivé du cycle physique T0 = 18 : alpha = N / (N + T0)
 * - Pondération différentiable par pertinence Z-score : tanh(|z|)
 * - Exclusion stricte des canaux retirés et de MACHINE_TRANSFER sans plateau machine
 * - Normalisation L1 sur le simplexe
 */
export const computeMultiDrawRecalibratedWeights = (
  summary: MultiDrawDnaSummary,
  currentWeights?: AlgoWeights
): MultiDrawRecalibrationPreview => {
  const effectiveCurrent = prepareEffectiveNormalizedWeights(
    currentWeights || getDefaultWeights(),
    summary.hasMachine
  );

  const nDraws = Math.max(0, summary.evaluatedDrawsCount);
  const sampleConfidence = nDraws > 0 ? nDraws / (nDraws + T0_CYCLE) : 0;

  if (nDraws === 0 || summary.algoStats.length === 0) {
    return {
      recommendedWeights: effectiveCurrent,
      sampleConfidence: 0,
      maxProposedDeltaPct: 0,
      topIncreases: [],
      topDecreases: [],
    };
  }

  const statsMap = new Map(summary.algoStats.map((s) => [s.algoKey, s]));
  const eligibleKeys = ALL_ALGO_KEYS.filter(
    (k) => !RETIRED_ALGO_WEIGHT_KEYS.has(k) && (summary.hasMachine || k !== AlgoKey.MACHINE_TRANSFER)
  );

  let sqDeltaSum = 0;
  const rawDeltas: Record<string, number> = {};
  for (const k of eligibleKeys) {
    const curW = Number(effectiveCurrent[k]) || 0;
    const stat = statsMap.get(k);
    const empU = stat ? stat.meanWinningActivationPct / 100 : curW;
    const diff = empU - curW;
    rawDeltas[k] = diff;
    sqDeltaSum += diff * diff;
  }

  const rmsDelta = Math.sqrt(sqDeltaSum / Math.max(1, eligibleKeys.length));
  const candidate: Record<string, number> = {};

  for (const k of ALL_ALGO_KEYS) {
    if (
      RETIRED_ALGO_WEIGHT_KEYS.has(k) ||
      (k === AlgoKey.MACHINE_TRANSFER && !summary.hasMachine)
    ) {
      candidate[k] = 0;
      continue;
    }

    const curW = Number(effectiveCurrent[k]) || 0;
    const diff = rawDeltas[k] ?? 0;
    const absZ = rmsDelta > 1e-9 ? Math.abs(diff) / rmsDelta : 0;
    const relevance = Math.tanh(absZ);
    const step = sampleConfidence * relevance * diff;
    candidate[k] = Math.max(0, curW + step);
  }

  const recommendedWeights = prepareEffectiveNormalizedWeights(
    candidate as AlgoWeights,
    summary.hasMachine
  );

  const deltas: MultiDrawRecalibrationDelta[] = eligibleKeys.map((k) => {
    const currentPct = Number(((Number(effectiveCurrent[k]) || 0) * 100).toFixed(2));
    const targetPct = Number(((Number(recommendedWeights[k]) || 0) * 100).toFixed(2));
    const deltaPct = Number((targetPct - currentPct).toFixed(2));
    const stat = statsMap.get(k);
    return {
      algoKey: k,
      label: LABELS_MAP[k] || k,
      currentPct,
      targetPct,
      deltaPct,
      liftRatio: stat?.liftRatio ?? 1,
    };
  });

  const maxProposedDeltaPct = deltas.reduce(
    (maxVal, item) => Math.max(maxVal, Math.abs(item.deltaPct)),
    0
  );

  const topIncreases = [...deltas]
    .filter((d) => d.deltaPct > 0.02)
    .sort((a, b) => b.deltaPct - a.deltaPct)
    .slice(0, 3);

  const topDecreases = [...deltas]
    .filter((d) => d.deltaPct < -0.02)
    .sort((a, b) => a.deltaPct - b.deltaPct)
    .slice(0, 3);

  return {
    recommendedWeights,
    sampleConfidence: Number(sampleConfidence.toFixed(4)),
    maxProposedDeltaPct: Number(maxProposedDeltaPct.toFixed(2)),
    topIncreases,
    topDecreases,
  };
};


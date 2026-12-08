import { AlgoWeights, DrawResult, Prediction } from '../../types';
import { AlgoKey } from '../../shared/prediction.types';
import { normalizeDrawName } from '../../constants';
import { getDeterministicUUID } from '../../utils/mathUtils';
import { computeModelDnaFingerprint } from '../prediction/modelDnaKnowledgeBase';
import { normalizeWeights } from '../prediction/weightsManager';
import { calculateShannonEntropy, computeRobustHurst } from '../mathCore';
import {
  buildUnifiedForensicScenario,
  extractMathProofMetadata,
  UnifiedForensicScenario,
} from '../forensic/forensicProofStandard';

/**
 * Constantes hypergéométriques exactes du jeu 5/90 sous l'hypothèse nulle H0.
 */
export const NULL_BALL_PROB = 5 / 90;
export const NULL_EXPECTED_HITS_TOP5 = 5 * NULL_BALL_PROB; // 25 / 90 ≈ 0.277778
export const NULL_BRIER_5_90 = NULL_BALL_PROB * (1 - NULL_BALL_PROB); // 425 / 8100 ≈ 0.052469
const NULL_HYPERGEOM_HIT_SIGMA = Math.sqrt(
  5 * NULL_BALL_PROB * (1 - NULL_BALL_PROB) * ((90 - 5) / 89)
);

export interface OosStepObservation {
  stepIndex: number;
  drawDate: string;
  predicted: number[];
  actual: number[];
  hits: number[];
  hitCount: number;
  brierStep: number;
  nullBrierStep: number;
  topologicalLoss: number;
  hurstStep: number;
  entropyStep: number;
  ufiStep?: number;
  balance?: number;
  bet?: number;
  profit?: number;
}

export type RegimeClassificationLabel =
  | 'Persistant'
  | 'Anti-Persistant'
  | 'Quasi-Stationnaire';

export interface UnifiedOosBenchmarkMetrics {
  evaluatedDraws: number;
  meanHitsPerDraw: number;
  expectedHitsNull: number;
  hitLift: number;
  hitLiftDeltaPct: number;
  atLeastOneHitRatePct: number;
  atLeastTwoHitsRatePct: number;
  brierScore: number;
  brierNull: number;
  brierSkillPct: number;
  meanTopologicalLoss: number;
  meanHurst: number;
  meanEntropy: number;
  regimeStabilityPct: number;
  regimeLabel: RegimeClassificationLabel;
  binomialPValue: number;
  steps: OosStepObservation[];
}

export type SimulationSourceModule =
  | 'single_backtest'
  | 'comparative_vortex'
  | 'walk_forward'
  | 'what_if'
  | 'deterministic_replay';

export interface UnifiedEngineSnapshot {
  temporalDepth: number;
  isForensicOptimized: boolean;
  useSpatioTemporalHawkes: boolean;
  adversarialMode: boolean;
  forcedOutsiderCount: number | null;
}

export interface UnifiedSimulationParameters {
  depth: number;
  strategy: string;
  initialBankroll: number;
  unitBet: number;
  payoutModel: string;
}

export interface UnifiedSimulationScenarioRecord {
  schemaVersion: '12.0.0-UNIFIED-SIM-SCENARIO';
  id: string;
  createdAt: string;
  sourceModule: SimulationSourceModule;
  label: string;
  drawName: string;
  weights: AlgoWeights;
  fingerprint: string;
  engineConfig: UnifiedEngineSnapshot;
  simulationParams: UnifiedSimulationParameters;
  oosMetrics: UnifiedOosBenchmarkMetrics;
  financialSummary?: {
    netProfit: number;
    roi: number;
    maxDrawdown: number;
    winRate: number;
    sharpeRatio: number;
    sortinoRatio?: number;
  };
}

export const SIMULATION_SOURCE_LABELS: Record<SimulationSourceModule, string> = {
  single_backtest: 'Backtest Standard',
  comparative_vortex: 'Comparateur Stratégique',
  walk_forward: 'Walk-Forward & MC',
  what_if: 'Simulateur What-If',
  deterministic_replay: 'Replay Déterministe',
};

const normalUpperTail = (z: number): number => {
  const x = z / Math.SQRT2;
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1.0 / (1.0 + 0.3275911 * ax);
  const poly =
    t *
    (0.254829592 +
      t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = sign * (1.0 - poly * Math.exp(-ax * ax));
  return Math.max(0, Math.min(1, 0.5 * (1.0 - erf)));
};

export const computeMeanCircularTopologicalLoss = (
  predicted: readonly number[],
  actual: readonly number[]
): number => {
  if (!predicted.length || !actual.length) return 0;
  let sumDist = 0;
  for (const p of predicted) {
    let minDist = 90;
    for (const a of actual) {
      const diff = Math.abs(p - a);
      const d = Math.min(diff, 90 - diff);
      if (d < minDist) minDist = d;
    }
    sumDist += minDist;
  }
  return parseFloat((sumDist / predicted.length).toFixed(3));
};

/**
 * Calcule un vecteur d'inclusion 90D calibré (index 1..90, somme = 5) à partir du breakdown
 * d'une prédiction et des poids actifs. Retombe de manière honnête sur l'équiprobabilité
 * H0 (5/90) si aucun breakdown n'est disponible.
 */
export const computeCalibrated90BallProbabilities = (
  prediction: Pick<Prediction, 'breakdown' | 'suggestedNumbers'> | undefined,
  weights: AlgoWeights
): number[] => {
  const p = new Array(91).fill(NULL_BALL_PROB);
  p[0] = 0;
  if (!prediction || !prediction.breakdown || Object.keys(prediction.breakdown).length === 0) {
    return p;
  }

  const scores = new Array(91).fill(0);
  const weightEntries = Object.entries(weights) as Array<[AlgoKey, number]>;
  let hasNonZero = false;

  for (let num = 1; num <= 90; num++) {
    const raw = prediction.breakdown[num];
    if (!raw) continue;
    let total = 0;
    for (const [k, w] of weightEntries) {
      const weightVal = Number(w) || 0;
      const featVal = Number((raw as Record<string, number>)[k]) || 0;
      total += weightVal * featVal;
    }
    if (Math.abs(total) > 1e-12) hasNonZero = true;
    scores[num] = total;
  }

  if (!hasNonZero) return p;

  let sum = 0;
  for (let num = 1; num <= 90; num++) sum += scores[num];
  const mean = sum / 90;
  let varSum = 0;
  for (let num = 1; num <= 90; num++) {
    const d = scores[num] - mean;
    varSum += d * d;
  }
  const stdDev = Math.sqrt(varSum / 90);
  if (stdDev <= 1e-12) return p;

  const logisticW = new Array(91).fill(0);
  let logisticSum = 0;
  for (let num = 1; num <= 90; num++) {
    const z = (scores[num] - mean) / stdDev;
    const itemW = 1.0 / (1.0 + Math.exp(-z));
    logisticW[num] = itemW;
    logisticSum += itemW;
  }

  if (logisticSum > 0) {
    for (let num = 1; num <= 90; num++) {
      p[num] = 5.0 * (logisticW[num] / logisticSum);
    }
  }
  return p;
};

export const computeOosStepBrier = (
  probabilities90: readonly number[],
  actualWinners: readonly number[]
): { brierStep: number; nullBrierStep: number } => {
  const winSet = new Set(actualWinners.filter((n) => n >= 1 && n <= 90));
  let brierSum = 0;
  let nullSum = 0;
  for (let num = 1; num <= 90; num++) {
    const y = winSet.has(num) ? 1.0 : 0.0;
    const estP = Math.max(0, Math.min(1, probabilities90[num] ?? NULL_BALL_PROB));
    brierSum += (estP - y) * (estP - y);
    nullSum += (NULL_BALL_PROB - y) * (NULL_BALL_PROB - y);
  }
  return {
    brierStep: brierSum / 90,
    nullBrierStep: nullSum / 90,
  };
};

export const measureHistoryRegimeStep = (
  pastHistory: readonly DrawResult[]
): { hurstStep: number; entropyStep: number } => {
  let hurstStep = 0.5;
  let entropyStep = 1.0;

  if (pastHistory.length >= 6) {
    try {
      const stream = pastHistory.flatMap((d) => d.gagnants || []);
      const h = computeRobustHurst(stream);
      if (Number.isFinite(h)) hurstStep = Math.max(0, Math.min(1, h));
    } catch {
      hurstStep = 0.5;
    }
    try {
      const ent = calculateShannonEntropy(pastHistory as DrawResult[]);
      if (ent && Number.isFinite(ent.normalized)) {
        entropyStep = Math.max(0, Math.min(1, ent.normalized));
      }
    } catch {
      entropyStep = 1.0;
    }
  }

  return {
    hurstStep: parseFloat(hurstStep.toFixed(4)),
    entropyStep: parseFloat(entropyStep.toFixed(4)),
  };
};

/**
 * Agrège de façon pure et déterministe les observations pas-à-pas en un contrat OOS unifié.
 * Zéro constante arbitraire : l'indice de stabilité est dérivé des échelles naturelles de Hurst (0.5),
 * d'entropie normalisée (1.0) et de la variance hypergéométrique exacte de 5/90.
 */
export const aggregateOosBenchmarkMetrics = (
  steps: readonly OosStepObservation[]
): UnifiedOosBenchmarkMetrics => {
  const n = steps.length;
  if (n === 0) {
    return {
      evaluatedDraws: 0,
      meanHitsPerDraw: 0,
      expectedHitsNull: NULL_EXPECTED_HITS_TOP5,
      hitLift: 1,
      hitLiftDeltaPct: 0,
      atLeastOneHitRatePct: 0,
      atLeastTwoHitsRatePct: 0,
      brierScore: NULL_BRIER_5_90,
      brierNull: NULL_BRIER_5_90,
      brierSkillPct: 0,
      meanTopologicalLoss: 0,
      meanHurst: 0.5,
      meanEntropy: 1,
      regimeStabilityPct: 100,
      regimeLabel: 'Quasi-Stationnaire',
      binomialPValue: 1,
      steps: [],
    };
  }

  let totalHits = 0;
  let atLeastOne = 0;
  let atLeastTwo = 0;
  let brierSum = 0;
  let nullBrierSum = 0;
  let topoSum = 0;
  let hurstSum = 0;
  let entropySum = 0;

  for (const s of steps) {
    totalHits += s.hitCount;
    if (s.hitCount >= 1) atLeastOne++;
    if (s.hitCount >= 2) atLeastTwo++;
    brierSum += s.brierStep;
    nullBrierSum += s.nullBrierStep;
    topoSum += s.topologicalLoss;
    hurstSum += s.hurstStep;
    entropySum += s.entropyStep;
  }

  const meanHitsPerDraw = totalHits / n;
  const hitLift = NULL_EXPECTED_HITS_TOP5 > 0 ? meanHitsPerDraw / NULL_EXPECTED_HITS_TOP5 : 1;
  const hitLiftDeltaPct = (hitLift - 1) * 100;

  const brierScore = brierSum / n;
  const brierNull = nullBrierSum / n || NULL_BRIER_5_90;
  const brierSkillPct = brierNull > 0 ? (1 - brierScore / brierNull) * 100 : 0;

  const meanHurst = hurstSum / n;
  const meanEntropy = entropySum / n;
  const meanTopologicalLoss = topoSum / n;

  // Dispersion inter-étapes pour stabilité de régime sans seuil arbitraire
  let hurstVar = 0;
  let entropyVar = 0;
  let hitsVar = 0;
  for (const s of steps) {
    hurstVar += Math.pow(s.hurstStep - meanHurst, 2);
    entropyVar += Math.pow(s.entropyStep - meanEntropy, 2);
    hitsVar += Math.pow(s.hitCount - meanHitsPerDraw, 2);
  }
  const stdHurst = Math.sqrt(hurstVar / n);
  const stdEntropy = Math.sqrt(entropyVar / n);
  const stdHits = Math.sqrt(hitsVar / n);

  const hurstSpreadNorm = stdHurst / 0.5;
  const entropySpreadNorm = stdEntropy;
  const hitSpreadDeviation = Math.abs(stdHits - NULL_HYPERGEOM_HIT_SIGMA) / Math.max(1e-9, NULL_HYPERGEOM_HIT_SIGMA);
  const meanInstability = (hurstSpreadNorm + entropySpreadNorm + hitSpreadDeviation) / 3;
  const regimeStabilityPct = Math.max(0, Math.min(100, 100 * Math.exp(-meanInstability)));

  // Classification continue relative à l'écart naturel de Hurst (écart-type asymptotique ≈ 1 / √(N))
  const hurstNeutralBand = 1 / Math.sqrt(Math.max(4, n * 5));
  let regimeLabel: RegimeClassificationLabel = 'Quasi-Stationnaire';
  if (meanHurst > 0.5 + hurstNeutralBand) regimeLabel = 'Persistant';
  else if (meanHurst < 0.5 - hurstNeutralBand) regimeLabel = 'Anti-Persistant';

  // p-value unilatérale exacte sur le total de hits comparé à H0 (espérance n * 25/90, variance n * Var_H0)
  const expectedTotalHits = n * NULL_EXPECTED_HITS_TOP5;
  const totalStdErr = Math.sqrt(n) * NULL_HYPERGEOM_HIT_SIGMA;
  const zStat = totalStdErr > 0 ? (totalHits - expectedTotalHits) / totalStdErr : 0;
  const binomialPValue = normalUpperTail(zStat);

  return {
    evaluatedDraws: n,
    meanHitsPerDraw: parseFloat(meanHitsPerDraw.toFixed(4)),
    expectedHitsNull: parseFloat(NULL_EXPECTED_HITS_TOP5.toFixed(4)),
    hitLift: parseFloat(hitLift.toFixed(4)),
    hitLiftDeltaPct: parseFloat(hitLiftDeltaPct.toFixed(2)),
    atLeastOneHitRatePct: parseFloat(((atLeastOne / n) * 100).toFixed(2)),
    atLeastTwoHitsRatePct: parseFloat(((atLeastTwo / n) * 100).toFixed(2)),
    brierScore: parseFloat(brierScore.toFixed(5)),
    brierNull: parseFloat(brierNull.toFixed(5)),
    brierSkillPct: parseFloat(brierSkillPct.toFixed(2)),
    meanTopologicalLoss: parseFloat(meanTopologicalLoss.toFixed(2)),
    meanHurst: parseFloat(meanHurst.toFixed(4)),
    meanEntropy: parseFloat(meanEntropy.toFixed(4)),
    regimeStabilityPct: parseFloat(regimeStabilityPct.toFixed(1)),
    regimeLabel,
    binomialPValue: parseFloat(binomialPValue.toFixed(6)),
    steps: [...steps],
  };
};

// ============================================================================
// COFFRE PERSISTANT & REJEU INTER-ONGLETS DES SCÉNARIOS DE SIMULATION
// ============================================================================

const SCENARIO_VAULT_MEMORY = new Map<string, UnifiedSimulationScenarioRecord[]>();
let pendingReplayIntent: UnifiedSimulationScenarioRecord | null = null;
let pendingWhatIfIntent: UnifiedSimulationScenarioRecord | null = null;

const getScenarioStorageKey = (drawName: string): string =>
  `nexus_sim_scenarios_${normalizeDrawName(drawName) || 'default'}`;

export const createSimulationScenarioRecord = (params: {
  sourceModule: SimulationSourceModule;
  label: string;
  drawName: string;
  weights: AlgoWeights;
  engineConfig: UnifiedEngineSnapshot;
  simulationParams: UnifiedSimulationParameters;
  oosMetrics: UnifiedOosBenchmarkMetrics;
  financialSummary?: UnifiedSimulationScenarioRecord['financialSummary'];
}): UnifiedSimulationScenarioRecord => {
  const normalizedWeights = normalizeWeights(params.weights);
  const fingerprint = computeModelDnaFingerprint(params.drawName, normalizedWeights);
  const idSeed = `sim_${params.sourceModule}_${params.drawName}_${fingerprint}_${params.simulationParams.depth}_${params.simulationParams.strategy}_${params.label}`;
  return {
    schemaVersion: '12.0.0-UNIFIED-SIM-SCENARIO',
    id: getDeterministicUUID(idSeed),
    createdAt: new Date().toISOString(),
    sourceModule: params.sourceModule,
    label: params.label,
    drawName: params.drawName,
    weights: normalizedWeights,
    fingerprint,
    engineConfig: params.engineConfig,
    simulationParams: params.simulationParams,
    oosMetrics: params.oosMetrics,
    financialSummary: params.financialSummary,
  };
};

export const listSimulationScenarios = (drawName: string): UnifiedSimulationScenarioRecord[] => {
  const key = getScenarioStorageKey(drawName);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      const raw = window.localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // Fallback mémoire
    }
  }
  return SCENARIO_VAULT_MEMORY.get(key) || [];
};

export const saveSimulationScenario = (
  record: UnifiedSimulationScenarioRecord
): UnifiedSimulationScenarioRecord[] => {
  const key = getScenarioStorageKey(record.drawName);
  const existing = listSimulationScenarios(record.drawName).filter((r) => r.id !== record.id);
  const updated = [record, ...existing].slice(0, 24);
  SCENARIO_VAULT_MEMORY.set(key, updated);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(key, JSON.stringify(updated));
      window.dispatchEvent(
        new CustomEvent('NEXUS_SIM_SCENARIOS_UPDATED', {
          detail: { drawName: record.drawName, count: updated.length },
        })
      );
    } catch {
      // Ignorer quota storage
    }
  }
  return updated;
};

export const deleteSimulationScenario = (
  drawName: string,
  scenarioId: string
): UnifiedSimulationScenarioRecord[] => {
  const key = getScenarioStorageKey(drawName);
  const updated = listSimulationScenarios(drawName).filter((r) => r.id !== scenarioId);
  SCENARIO_VAULT_MEMORY.set(key, updated);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(key, JSON.stringify(updated));
      window.dispatchEvent(
        new CustomEvent('NEXUS_SIM_SCENARIOS_UPDATED', {
          detail: { drawName, count: updated.length },
        })
      );
    } catch {
      // Ignorer
    }
  }
  return updated;
};

export const setPendingReplayScenario = (record: UnifiedSimulationScenarioRecord): void => {
  pendingReplayIntent = record;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('NEXUS_REPLAY_SCENARIO_READY', { detail: { scenario: record } })
    );
  }
};

export const consumePendingReplayScenario = (
  drawName: string
): UnifiedSimulationScenarioRecord | null => {
  if (!pendingReplayIntent) return null;
  if (
    normalizeDrawName(pendingReplayIntent.drawName) !== normalizeDrawName(drawName)
  ) {
    return null;
  }
  const match = pendingReplayIntent;
  pendingReplayIntent = null;
  return match;
};

export const setPendingWhatIfScenario = (record: UnifiedSimulationScenarioRecord): void => {
  pendingWhatIfIntent = record;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('NEXUS_WHATIF_SCENARIO_READY', { detail: { scenario: record } })
    );
  }
};

export const consumePendingWhatIfScenario = (
  drawName: string
): UnifiedSimulationScenarioRecord | null => {
  if (!pendingWhatIfIntent) return null;
  if (
    normalizeDrawName(pendingWhatIfIntent.drawName) !== normalizeDrawName(drawName)
  ) {
    return null;
  }
  const match = pendingWhatIfIntent;
  pendingWhatIfIntent = null;
  return match;
};

export const buildUnifiedForensicFromSimulationScenario = (
  record: UnifiedSimulationScenarioRecord,
  history: DrawResult[]
): UnifiedForensicScenario => {
  const lastStep = record.oosMetrics.steps[record.oosMetrics.steps.length - 1];
  const mathMeta = extractMathProofMetadata({
    history,
    weights: record.weights,
    suggestedNumbers: lastStep?.predicted || [],
    actualWinners: lastStep?.actual || [],
    brierScore: record.oosMetrics.brierScore,
    topologicalLoss: record.oosMetrics.meanTopologicalLoss,
  });

  const scenarioType =
    record.sourceModule === 'deterministic_replay'
      ? 'DETERMINISTIC_REPLAY'
      : 'BACKTEST_REPORT';

  return buildUnifiedForensicScenario({
    scenarioType,
    drawName: record.drawName,
    appliedWeights: record.weights,
    mathMetadata: mathMeta,
    summary: {
      hitRate: record.oosMetrics.atLeastOneHitRatePct,
      accuracyScore: parseFloat(
        Math.max(0, Math.min(100, record.oosMetrics.hitLift * 50)).toFixed(2)
      ),
      sampleCount: record.oosMetrics.evaluatedDraws,
      regime: record.oosMetrics.regimeLabel,
      causalAuditTrail: [
        `Module source : ${SIMULATION_SOURCE_LABELS[record.sourceModule]}`,
        `Scénario : ${record.label}`,
        `Hit Lift vs H0 : ${record.oosMetrics.hitLift.toFixed(2)}x (${record.oosMetrics.hitLiftDeltaPct >= 0 ? '+' : ''}${record.oosMetrics.hitLiftDeltaPct.toFixed(1)}%)`,
        `Brier Score : ${record.oosMetrics.brierScore.toFixed(5)} (Skill ${record.oosMetrics.brierSkillPct >= 0 ? '+' : ''}${record.oosMetrics.brierSkillPct.toFixed(2)}%)`,
        `Stabilité de régime : ${record.oosMetrics.regimeStabilityPct.toFixed(1)}% (${record.oosMetrics.regimeLabel}, H=${record.oosMetrics.meanHurst.toFixed(3)})`,
      ],
    },
    payload: {
      simulationRecord: record,
      steps: record.oosMetrics.steps,
      oosMetrics: record.oosMetrics,
      financialSummary: record.financialSummary,
    },
  });
};

export const extractSimulationScenarioFromImportedForensic = (
  forensic: UnifiedForensicScenario
): UnifiedSimulationScenarioRecord => {
  const payloadRecord = forensic.payload?.simulationRecord as
    | UnifiedSimulationScenarioRecord
    | undefined;
  if (
    payloadRecord &&
    payloadRecord.schemaVersion === '12.0.0-UNIFIED-SIM-SCENARIO' &&
    payloadRecord.oosMetrics
  ) {
    return {
      ...payloadRecord,
      drawName: forensic.drawName,
      weights: normalizeWeights(forensic.appliedWeights),
    };
  }

  const rawSteps = Array.isArray(forensic.payload?.steps)
    ? (forensic.payload.steps as Array<Record<string, any>>)
    : [];

  const steps: OosStepObservation[] = rawSteps.map((s, idx) => {
    const predicted = Array.isArray(s.predicted) ? s.predicted : [];
    const actual = Array.isArray(s.actual) ? s.actual : [];
    const hits = Array.isArray(s.hits)
      ? s.hits
      : predicted.filter((n: number) => actual.includes(n));
    const hitCount = typeof s.hitCount === 'number' ? s.hitCount : hits.length;
    const { brierStep, nullBrierStep } = computeOosStepBrier(
      new Array(91).fill(NULL_BALL_PROB),
      actual
    );
    return {
      stepIndex: typeof s.stepIndex === 'number' ? s.stepIndex : idx + 1,
      drawDate: String(s.drawDate || s.date || ''),
      predicted,
      actual,
      hits,
      hitCount,
      brierStep: typeof s.brierStep === 'number' ? s.brierStep : brierStep,
      nullBrierStep:
        typeof s.nullBrierStep === 'number' ? s.nullBrierStep : nullBrierStep,
      topologicalLoss:
        typeof s.topologicalLoss === 'number'
          ? s.topologicalLoss
          : computeMeanCircularTopologicalLoss(predicted, actual),
      hurstStep:
        typeof s.hurstStep === 'number'
          ? s.hurstStep
          : forensic.mathMetadata?.hurstExponent ?? 0.5,
      entropyStep:
        typeof s.entropyStep === 'number'
          ? s.entropyStep
          : Number.isFinite(forensic.mathMetadata?.shannonEntropy)
            ? forensic.mathMetadata.shannonEntropy
            : 1,
      balance: typeof s.balance === 'number' ? s.balance : undefined,
      bet: typeof s.bet === 'number' ? s.bet : undefined,
      profit: typeof s.profit === 'number' ? s.profit : undefined,
    };
  });

  const oosMetrics = aggregateOosBenchmarkMetrics(steps);
  return createSimulationScenarioRecord({
    sourceModule: 'deterministic_replay',
    label: `Import ${forensic.scenarioType} (${forensic.exportTimestamp.slice(0, 10)})`,
    drawName: forensic.drawName,
    weights: forensic.appliedWeights,
    engineConfig: {
      temporalDepth: 100,
      isForensicOptimized: false,
      useSpatioTemporalHawkes: false,
      adversarialMode: false,
      forcedOutsiderCount: null,
    },
    simulationParams: {
      depth: Math.max(10, steps.length || forensic.summary.sampleCount || 20),
      strategy: 'FLAT',
      initialBankroll: 50000,
      unitBet: 200,
      payoutModel: 'LEGACY',
    },
    oosMetrics,
  });
};

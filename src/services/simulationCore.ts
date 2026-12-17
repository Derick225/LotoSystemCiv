import { AlgoWeights } from "../types";
import { DrawResult } from "../types";
import { generateMasterPredictionCore } from "./prediction/predictionOrchestratorCore";
import { purifyHistoryForDraw } from "../utils/arrayUtils";
import { getPayoutMultiplier, drawHasMachineNumbers } from "../constants";
import { AlgoKey } from "../shared/prediction.types";
import { normalizeWeights } from "./prediction/weightsManager";
import { toEngineOutsiderQuota } from "./prediction/engineConfig";
import { extractMathProofMetadata, MathematicalProofMetadata } from "./forensic/forensicProofStandard";
import { Prediction } from "../types";
import { CausalOosBayesianCalibrator } from "./backtest/moduleOosValidators";
import {
  aggregateOosBenchmarkMetrics,
  computeCalibrated90BallProbabilities,
  computeMeanCircularTopologicalLoss,
  computeOosStepBrier,
  measureHistoryRegimeStep,
  NULL_BALL_PROB,
  OosStepObservation,
  UnifiedOosBenchmarkMetrics,
} from "./backtest/oosBenchmarkContract";

export type BettingStrategy = "FLAT" | "MARTINGALE" | "KELLY" | "CONFIDENCE_SMART";

export interface BacktestReport {
  totalDraws: number;
  netProfit: number;
  roi: number;
  maxDrawdown: number;
  winRate: number;
  sharpeRatio: number;
  sortinoRatio: number; // NOUVEAU
  profitFactor: number; // NOUVEAU
  recoveryFactor: number; // NOUVEAU
  bankruptcyDraw: number | null;
  strategy: BettingStrategy;
  mathProofMetadata?: MathematicalProofMetadata;
  oosContract?: UnifiedOosBenchmarkMetrics;
  history: {
    date: string;
    balance: number;
    bet: number;
    hits: number;
    profit: number;
  }[];
}

export interface SimulationConfig {
  drawName: string;
  history: DrawResult[];
  weights: AlgoWeights;
  depth: number;
  strategy: BettingStrategy;
  onProgress?: (percent: number) => void;
  initialBankroll?: number;
  unitBet?: number;
  payoutModel?: string;
  temporalDepth?: number;
  isForensicOptimized?: boolean;
  useSpatioTemporalHawkes?: boolean;
  adversarialMode?: boolean;
  forcedOutsiderCount?: number | null;
  predictionResolver?: (
    stepIndex: number,
    pastContext: DrawResult[]
  ) => Promise<Prediction>;
}

const resolveStepMarginalBrier = (
  predictionResult: Prediction,
  effectiveWeights: AlgoWeights,
  actualWinners: readonly number[],
  causalFallbackCalibrator: CausalOosBayesianCalibrator
): { brierStep: number; nullBrierStep: number } => {
  const numProbs = predictionResult.numberProbabilities;
  if (numProbs && typeof numProbs === "object") {
    let validCount = 0;
    const probs91 = new Array<number>(91).fill(NULL_BALL_PROB);
    probs91[0] = 0;
    for (let n = 1; n <= 90; n++) {
      const val = Number((numProbs as Record<number, number>)[n]);
      if (Number.isFinite(val) && val >= 0) {
        probs91[n] = Math.max(0, Math.min(1, val));
        validCount++;
      }
    }
    if (validCount >= 90) {
      return computeOosStepBrier(probs91, actualWinners);
    }
  }

  const rawProbs = computeCalibrated90BallProbabilities(
    predictionResult,
    effectiveWeights
  );
  const { brierStep, nullBrierStep } = causalFallbackCalibrator.evaluateStep(
    rawProbs,
    actualWinners
  );
  return { brierStep, nullBrierStep };
};



const calculateStandardDeviation = (data: number[], mean: number): number => {
  if (data.length < 2) return 0;
  const variance =
    data.reduce((acc, val) => acc + Math.pow(val - mean, 2), 0) /
    (data.length - 1);
  return Math.sqrt(variance);
};

export async function runSimulationCore(config: SimulationConfig) {
  const { drawName, weights, depth, strategy, initialBankroll, unitBet } = config;
  
  const history = purifyHistoryForDraw(drawName, config.history);

  if (!history || history.length < depth) {
    throw new Error("Historique insuffisant pour la profondeur demandée.");
  }

  const hasMachine = drawHasMachineNumbers(drawName, history);
  const sanitizedWeights = { ...weights };
  if (!hasMachine) {
    (sanitizedWeights as any)[AlgoKey.MACHINE_TRANSFER] = 0.0;
  }
  const effectiveWeights = normalizeWeights(sanitizedWeights);

  const isForensicOptimized = config.isForensicOptimized ?? false;
  const useSpatioTemporalHawkes = config.useSpatioTemporalHawkes ?? false;
  const temporalDepth = config.temporalDepth ?? 100;
  const adversarialMode = config.adversarialMode ?? false;
  const forcedOutsiderQuota = toEngineOutsiderQuota(config.forcedOutsiderCount);

  const simWindow = history.slice(0, depth).reverse();
  const INITIAL_BANKROLL = initialBankroll || 50000;
  const UNIT_BET = unitBet || 200;

  let balance = INITIAL_BANKROLL;
  let peakBalance = INITIAL_BANKROLL;
  let maxDrawdown = 0;
  let wins = 0;
  let consecutiveLosses = 0;
  let bankruptcyAt: number | null = null;
  const returns: number[] = [];
  let rollingWins = 0;
  let rollingDraws = 0;
  const simHistory = [];
  const oosObservations: OosStepObservation[] = [];
  const causalFallbackCalibrator = new CausalOosBayesianCalibrator();

  let stdDevReturn = 0; // Calcul différé pour pouvoir l'utiliser dans la boucle, mais avec les données courantes

  for (let i = 0; i < simWindow.length; i++) {
    // Calcul anticipé de stdDevReturn pour utilisation dans la stratégie Kelly
    if (returns.length > 1) {
      const currentAvgReturn = returns.reduce((a, b) => a + b, 0) / returns.length;
      stdDevReturn = calculateStandardDeviation(returns, currentAvgReturn);
    }
    if (config.onProgress && i % 5 === 0) {
      config.onProgress(Math.round((i / simWindow.length) * 100));
    }
    // Yielding coopératif au thread UI pour garantir la fluidité sur mobile
    if (i % 2 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    if (balance < UNIT_BET) {
      if (bankruptcyAt === null) bankruptcyAt = i;
      simHistory.push({
        date: simWindow[i].date,
        balance: 0,
        bet: 0,
        hits: 0,
        profit: 0,
      });
      continue;
    }

    const prevBalance = balance;
    const target = simWindow[i];
    const originalIndex = depth - 1 - i;
    const context = history.slice(originalIndex + 1);

    const predictionResult = config.predictionResolver
      ? await config.predictionResolver(i, context)
      : await generateMasterPredictionCore(
          config.drawName,
          context,
          temporalDepth,
          effectiveWeights,
          undefined,
          undefined,
          true, // skipTraining
          adversarialMode,
          forcedOutsiderQuota,
          isForensicOptimized,
          useSpatioTemporalHawkes
        );
    const prediction = predictionResult.suggestedNumbers;

    let bet = UNIT_BET;

    if (strategy === "MARTINGALE") {
      // Croissance continue dérivée de la fonction exponentielle au lieu du pow(2, 6) arbitraire
      const growthRate = Math.log(2); 
      const growthFactor = Math.exp(consecutiveLosses * growthRate);
      bet = UNIT_BET * growthFactor;
      
      // Plafond dynamique basé sur l'aversion au risque continue
      const dynamicCap = balance * Math.exp(-maxDrawdown * 5.0);
      if (bet > dynamicCap) bet = Math.floor(dynamicCap);
    } else if (strategy === "KELLY") {
      const confidence = predictionResult.confidence || Math.round(100 * Math.exp(-1.0));
      const modelProb = confidence / 100.0;
      
      // Probabilité de base théorique C(5,2)*C(85,3)/C(90,5) -> ~0.0224
      const theoreticalProb = (10 * 98770) / 43949268;
      const empiricalProb = rollingDraws > 0 ? rollingWins / rollingDraws : theoreticalProb;
      
      // Combinaison convexe de la probabilité selon la confiance
      const p = modelProb * empiricalProb + (1 - modelProb) * theoreticalProb;
      const q = 1 - p;

      // Cote moyenne dynamique calculée depuis l'historique des gains
      const recentWins = simHistory.filter(h => h.hits >= 2);
      const avgPayoutOdds = recentWins.length > 0
        ? recentWins.reduce((sum, h) => sum + (h.profit + h.bet) / h.bet, 0) / recentWins.length
        // Fallback: theoretical expected payout = 1/p where p = theoreticalProb (fair odds)
        : 1.0 / theoreticalProb;
      
      const b = avgPayoutOdds - 1;
      let f = b > 0 ? (b * p - q) / b : 0;
      
      // Tolérance au risque dynamique dérivée de la volatilité (Drawdown) au lieu des fractions de Kelly hardcodées (0.25, 0.10)
      const riskTolerance = Math.exp(-maxDrawdown * 3.0); // Décroissance exponentielle du risque autorisée
      f = Math.max(0, f * riskTolerance);
      
      // Fraction lissée par la variance des retours
      const variancePenalty = stdDevReturn > 0 ? (1 / (1 + stdDevReturn)) : 1.0;
      f = f * variancePenalty;

      bet = Math.floor(balance * f);
      if (bet < UNIT_BET) bet = UNIT_BET;
    } else if (strategy === "CONFIDENCE_SMART") {
      const confidence = predictionResult.confidence || Math.round(100 * Math.exp(-1.0));
      const modelConfidence = confidence / 100.0;
      
      // Taux de réussite récent glissant
      const theoreticalProb = (10 * 98770) / 43949268;
      const recentForm = rollingDraws > 0 ? rollingWins / rollingDraws : theoreticalProb;
      
      // formZ weight: 1/log(rollingDraws+2) ensures influence decays as sample grows
      const formZ = recentForm > 0 ? Math.log(recentForm / theoreticalProb) : 0;
      const formWeight = rollingDraws > 0 ? 1.0 / Math.log(rollingDraws + 2) : 0.1;
      const continuousMultiplier = Math.exp(modelConfidence + formZ * formWeight);
      
      bet = Math.floor(UNIT_BET * continuousMultiplier);
      
      // Protection strictement différentiable 
      const dynamicCap = balance * Math.max(0.01, modelConfidence * Math.exp(-maxDrawdown * 4.0));
      if (bet > dynamicCap) bet = Math.floor(dynamicCap);
      if (bet < UNIT_BET) bet = UNIT_BET;
    }

    if (balance < bet) bet = balance;

    const hitsList = prediction.filter((n) => target.gagnants.includes(n));
    const hits = hitsList.length;
    const mult = getPayoutMultiplier(config.payoutModel || "LEGACY", hits);
    const winAmount = bet * mult;

    const profit = winAmount - bet;
    balance += profit;

    if (balance > peakBalance) {
      peakBalance = balance;
    } else {
      const dd = (peakBalance - balance) / peakBalance;
      if (dd > maxDrawdown) maxDrawdown = dd;
    }

    if (hits < 2) {
      consecutiveLosses++;
    } else {
      consecutiveLosses = 0;
      wins++;
      rollingWins++;
    }
    rollingDraws++;

    const periodReturn =
      prevBalance > 0 ? (balance - prevBalance) / prevBalance : 0;
    returns.push(periodReturn);

    const { brierStep, nullBrierStep } = resolveStepMarginalBrier(
      predictionResult,
      effectiveWeights,
      target.gagnants,
      causalFallbackCalibrator
    );
    const { hurstStep, entropyStep } = measureHistoryRegimeStep(context);
    oosObservations.push({
      stepIndex: i + 1,
      drawDate: target.date,
      predicted: [...prediction],
      actual: [...target.gagnants],
      hits: hitsList,
      hitCount: hits,
      brierStep,
      nullBrierStep,
      topologicalLoss: computeMeanCircularTopologicalLoss(prediction, target.gagnants),
      hurstStep,
      entropyStep,
      balance,
      bet,
      profit,
    });

    simHistory.push({
      date: target.date,
      balance,
      bet,
      hits,
      profit,
    });
  }

  const avgReturn = returns.reduce((a, b) => a + b, 0) / (returns.length || 1);
  stdDevReturn = calculateStandardDeviation(returns, avgReturn);
  const sharpeRatio = stdDevReturn === 0 ? 0 : avgReturn / stdDevReturn;

  // Calcul du Sortino Ratio (ne pénalise que la volatilité négative)
  const negativeReturns = returns.filter(r => r < 0);
  const avgNegativeReturn = negativeReturns.length > 0 ? negativeReturns.reduce((a, b) => a + b, 0) / negativeReturns.length : 0;
  const downsideDeviation = calculateStandardDeviation(negativeReturns, avgNegativeReturn);
  const sortinoRatio = downsideDeviation === 0 ? (avgReturn > 0 ? 999 : 0) : avgReturn / downsideDeviation;

  // Calcul du Profit Factor (Gains Bruts / Pertes Brutes)
  const grossProfit = simHistory.reduce((sum, h) => h.profit > 0 ? sum + h.profit : sum, 0);
  const grossLoss = Math.abs(simHistory.reduce((sum, h) => h.profit < 0 ? sum + h.profit : sum, 0));
  const profitFactor = grossLoss === 0 ? (grossProfit > 0 ? 999 : 0) : grossProfit / grossLoss;

  // Calcul du Recovery Factor (Profit Net / Max Drawdown Monétaire Réel)
  const netProfit = balance - INITIAL_BANKROLL;
  const maxDrawdownMonetary = peakBalance * maxDrawdown;
  const recoveryFactor = maxDrawdownMonetary <= 0 ? (netProfit > 0 ? 999 : 0) : netProfit / maxDrawdownMonetary;

  const oosContract = aggregateOosBenchmarkMetrics(oosObservations);

  const mathProofMetadata = extractMathProofMetadata({
    history,
    weights,
    suggestedNumbers: [],
    actualWinners: [],
    brierScore: oosContract.brierScore,
    topologicalLoss: oosContract.meanTopologicalLoss || maxDrawdown,
  });

  return {
    totalDraws: depth,
    netProfit,
    roi: ((balance - INITIAL_BANKROLL) / INITIAL_BANKROLL) * 100,
    maxDrawdown: parseFloat((maxDrawdown * 100).toFixed(2)),
    winRate: parseFloat(((wins / depth) * 100).toFixed(2)),
    sharpeRatio: parseFloat(sharpeRatio.toFixed(4)),
    sortinoRatio: parseFloat(sortinoRatio.toFixed(4)),
    profitFactor: parseFloat(profitFactor.toFixed(4)),
    recoveryFactor: parseFloat(recoveryFactor.toFixed(4)),
    bankruptcyDraw: bankruptcyAt,
    strategy,
    history: simHistory,
    mathProofMetadata,
    oosContract,
  };
}

/**
 * Exécute les 4 réalités financières (FLAT, MARTINGALE, KELLY, CONFIDENCE_SMART) en
 * dédupliquant à ×1 l'inférence de prédiction sur chaque pas temporel.
 */
export async function runAlternativeRealitiesCore(
  config: Omit<SimulationConfig, "strategy">
): Promise<{
  flat: BacktestReport;
  martingale: BacktestReport;
  kelly: BacktestReport;
  confidence_smart: BacktestReport;
}> {
  const cleanHistory = purifyHistoryForDraw(config.drawName, config.history);
  if (!cleanHistory || cleanHistory.length < config.depth) {
    throw new Error("Historique insuffisant pour la profondeur demandée.");
  }

  const hasMachine = drawHasMachineNumbers(config.drawName, cleanHistory);
  const sanitizedWeights = { ...config.weights };
  if (!hasMachine) {
    (sanitizedWeights as Record<string, number>)[AlgoKey.MACHINE_TRANSFER] = 0.0;
  }
  const effectiveWeights = normalizeWeights(sanitizedWeights);
  const isForensicOptimized = config.isForensicOptimized ?? false;
  const useSpatioTemporalHawkes = config.useSpatioTemporalHawkes ?? false;
  const temporalDepth = config.temporalDepth ?? 100;
  const adversarialMode = config.adversarialMode ?? false;
  const forcedOutsiderQuota = toEngineOutsiderQuota(config.forcedOutsiderCount);

  const sharedPromises = new Map<number, Promise<Prediction>>();
  const resolveStepPrediction = (
    stepIndex: number,
    pastContext: DrawResult[]
  ): Promise<Prediction> => {
    const cached = sharedPromises.get(stepIndex);
    if (cached) return cached;
    const p = generateMasterPredictionCore(
      config.drawName,
      pastContext,
      temporalDepth,
      effectiveWeights,
      undefined,
      undefined,
      true,
      adversarialMode,
      forcedOutsiderQuota,
      isForensicOptimized,
      useSpatioTemporalHawkes
    );
    sharedPromises.set(stepIndex, p);
    return p;
  };

  const baseConfig = {
    ...config,
    history: cleanHistory,
    predictionResolver: resolveStepPrediction,
  };

  const [flat, martingale, kelly, confidence_smart] = await Promise.all([
    runSimulationCore({ ...baseConfig, strategy: "FLAT" }),
    runSimulationCore({
      ...baseConfig,
      strategy: "MARTINGALE",
      onProgress: undefined,
    }),
    runSimulationCore({
      ...baseConfig,
      strategy: "KELLY",
      onProgress: undefined,
    }),
    runSimulationCore({
      ...baseConfig,
      strategy: "CONFIDENCE_SMART",
      onProgress: undefined,
    }),
  ]);

  return { flat, martingale, kelly, confidence_smart };
}

/**
 * Compare deux jeux de poids ADN dans le même isolat d'exécution pour maximiser
 * la réutilisation des caches de preuves empiriques et métriques causales.
 */
export async function runDNAComparisonCore(params: {
  drawName: string;
  history: DrawResult[];
  originalWeights: AlgoWeights;
  optimizedWeights: AlgoWeights;
  depth: number;
  temporalDepth?: number;
  isForensicOptimized?: boolean;
  useSpatioTemporalHawkes?: boolean;
  adversarialMode?: boolean;
  forcedOutsiderCount?: number | null;
}): Promise<{ original: BacktestReport; optimized: BacktestReport }> {
  const cleanHistory = purifyHistoryForDraw(params.drawName, params.history);
  const original = await runSimulationCore({
    drawName: params.drawName,
    history: cleanHistory,
    weights: params.originalWeights,
    depth: params.depth,
    strategy: "FLAT",
    temporalDepth: params.temporalDepth,
    isForensicOptimized: params.isForensicOptimized,
    useSpatioTemporalHawkes: params.useSpatioTemporalHawkes,
    adversarialMode: params.adversarialMode,
    forcedOutsiderCount: params.forcedOutsiderCount,
  });
  const optimized = await runSimulationCore({
    drawName: params.drawName,
    history: cleanHistory,
    weights: params.optimizedWeights,
    depth: params.depth,
    strategy: "FLAT",
    temporalDepth: params.temporalDepth,
    isForensicOptimized: params.isForensicOptimized,
    useSpatioTemporalHawkes: params.useSpatioTemporalHawkes,
    adversarialMode: params.adversarialMode,
    forcedOutsiderCount: params.forcedOutsiderCount,
  });
  return { original, optimized };
}


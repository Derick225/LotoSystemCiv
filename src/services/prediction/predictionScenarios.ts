import { DrawResult, Prediction, AlgoWeights, SymbioticContext, SimulationScenarioItem } from "../../types";
import { logger } from "../../utils/logger";
import { isSupabaseConfigured } from "../supabaseClient";
import { apiClient } from "../../core/api/apiClient";
import { TUNING } from "./microSgd";
import type { PredictionRuntimeContext } from "./predictionOrchestratorCore";
import { calculateShannonEntropy } from "../mathService";
import { LCG } from "../../utils/mathUtils";
import { ScoredNumber } from "./scoringEngine";
import { AlgoKey } from "../../shared/prediction.types";
import { PLATT_SCORE_STANDARDIZATION } from "./calibrationConstants";
import { buildAppliedInferenceConfig, PREDICTION_SOURCE_LABELS } from "./engineConfig";

export const HONEST_NOTE = "Indicateur interne de cohérence du moteur — ne reflète PAS une probabilité de gain.";
const TICKET_SIZE = 5;
const DOMAIN_SIZE = 90;

/** Source unique du type : la définition vit dans types.ts (aucune duplication locale). */
export type { SimulationScenarioItem };

/**
 * Paramètres de calibrage nécessaires pour reproduire EXACTEMENT la transformation
 * score moyen -> indicateur de cohérence du moteur (cf. predictionFinalize).
 *
 * Sans cet objet, aucun score de cohérence ne peut être calculé honnêtement : on renvoie
 * alors `null` (affiché « n/d ») plutôt qu'un pourcentage inventé.
 */
export interface ScenarioCoherenceCalibration {
  /** Pente de la sigmoïde de Platt calibrée (calibratedParams.sigmoid_slope). */
  plattSlope: number;
  /** Ordonnée à l'origine de la sigmoïde de Platt calibrée. */
  plattIntercept: number;
  /** Multiplicateur de boosting de la calibration courante. */
  boostingMultiplier: number;
  /** Modulateur de confiance du profil cyclique (matrice de phase). */
  cyclicModulator: number;
  /** Facteur de shrinkage effectivement appliqué (1.0 si non appliqué). */
  shrinkageMultiplier: number;
}

/**
 * Transformation canonique du moteur : moyenne des scores d'un ticket -> indicateur de cohérence [1,99].
 * Strictement identique à la chaîne appliquée au vecteur primaire dans predictionFinalize.
 *
 * ATTENTION : ce n'est PAS une probabilité de gain. Un tirage équitable reste équiprobable.
 */
export const plattCoherenceFromAverageScore = (
  averageScore: number,
  calibration: ScenarioCoherenceCalibration
): number | null => {
  if (!Number.isFinite(averageScore) || !Number.isFinite(calibration.plattSlope) || !Number.isFinite(calibration.plattIntercept)) {
    return null;
  }
  const rawX = (averageScore - PLATT_SCORE_STANDARDIZATION.CENTER) / PLATT_SCORE_STANDARDIZATION.SCALE;
  const p = 1.0 / (1.0 + Math.exp(-(calibration.plattSlope * rawX + calibration.plattIntercept)));
  const value =
    p *
    100.0 *
    calibration.boostingMultiplier *
    calibration.cyclicModulator *
    calibration.shrinkageMultiplier;
  if (!Number.isFinite(value)) return null;
  return Math.round(Math.max(1, Math.min(99, value)));
};

/**
 * Construit un évaluateur de cohérence pour un ticket quelconque : moyenne des scores bruts
 * (issus du débruitage) de ses membres, puis transformation de Platt partagée.
 * Retourne `null` si le calibrage est absent ou si aucun membre du ticket n'a de score mesuré.
 */
export const buildTicketCoherenceScorer = (
  denoisedScores: ScoredNumber[],
  calibration?: ScenarioCoherenceCalibration
): ((ticket: number[]) => number | null) => {
  const scoreByNum = new Map<number, number>();
  denoisedScores.forEach((s) => {
    if (typeof s?.score === "number" && Number.isFinite(s.score)) scoreByNum.set(s.num, s.score);
  });

  return (ticket: number[]): number | null => {
    if (!calibration || ticket.length === 0) return null;
    const measured = ticket.map((n) => scoreByNum.get(n)).filter((v): v is number => typeof v === "number");
    if (measured.length === 0) return null;
    const avg = measured.reduce((a, b) => a + b, 0) / measured.length;
    return plattCoherenceFromAverageScore(avg, calibration);
  };
};


/**
 * Valeurs par défaut pures et déterministes pour l'exécution hors store (Workers / SSR / Tests).
 * Les appelants UI transmettent leurs préférences explicitement via les overrides de contexte.
 */
export const getStoreStateSafely = () => ({
  useSpatioTemporalHawkes: true,
  useCloudEngine: false,
});

/**
 * SCÉNARIO A : Dataset Insuffisant / Mode Dégradé Statistique Continu
 * Reconstruit une distribution continue de Laplace lissée sur le domaine complet (1..90)
 * Respecte strictement la règle ZÉRO NOMBRES MAGIQUES & DÉTERMINISME CONTINU (AGENTS.md).
 */
export const handleScenarioADegradedPrediction = (context: PredictionRuntimeContext): Prediction => {
  logger.warn(
    { drawName: context.drawName, len: context.history.length },
    "[predictionScenarios] Scenario A : Dataset insuffisant pour une inférence complexe. Mode dégradé statistique continu utile."
  );
  if (context.history.length === 0) {
    throw new Error(`Inférence refusée pour '${context.drawName}' : aucun tirage réel n'est présent en base locale. Synchronisation requise.`);
  }

  context.onProgress?.(100, "Dataset insuffisant. Génération d'une prédiction basée sur les fréquences de Laplace lissées.");

  const historyLength = context.history.length;
  // Facteur de lissage de Laplace continu dérivé de la racine de la taille de l'échantillon
  const laplaceAlpha = 1.0 / Math.sqrt(Math.max(1, historyLength) + 1.0);

  const freqMap: Record<number, number> = {};
  let totalDrawnNumbers = 0;
  for (const d of context.history) {
    for (const num of d.gagnants || []) {
      if (num >= 1 && num <= DOMAIN_SIZE) {
        freqMap[num] = (freqMap[num] || 0) + 1;
        totalDrawnNumbers++;
      }
    }
  }

  // Calcul du score continu de probabilité de Laplace pour l'ensemble 1..90
  const lcg = new LCG(`${context.drawName}_${historyLength}`);
  const scoredUniverse: { num: number; score: number; rawFreq: number }[] = [];

  for (let n = 1; n <= DOMAIN_SIZE; n++) {
    const rawCount = freqMap[n] || 0;
    // Probabilité lissée de Laplace : (count + alpha) / (total + 90 * alpha)
    const laplaceProb = (rawCount + laplaceAlpha) / (totalDrawnNumbers + DOMAIN_SIZE * laplaceAlpha);
    // Perturbation différentiable déterministe via LCG canonique pour lever les égalités sans biais
    const tieBreaker = Math.round(lcg.next() * 1000) / 1000000.0;
    const score = laplaceProb * 100.0 + tieBreaker;
    scoredUniverse.push({ num: n, score, rawFreq: rawCount });
  }

  scoredUniverse.sort((a, b) => b.score - a.score);

  const selected = scoredUniverse.slice(0, TICKET_SIZE).map((s) => s.num).sort((a, b) => a - b);
  const candidates = scoredUniverse
    .slice(TICKET_SIZE, TICKET_SIZE + 10)
    .map((s) => s.num)
    .sort((a, b) => a - b);

  // Calcul de l'entropie de Shannon sur l'échantillon disponible
  const shannonResult = calculateShannonEntropy(context.history);
  const currentEntropy = shannonResult.normalized;
  const maxShannonEntropy = Math.log2(DOMAIN_SIZE);
  const currentEntropyBits = Math.min(
    maxShannonEntropy,
    Math.max(0.0, shannonResult.raw ?? currentEntropy * maxShannonEntropy)
  );

  // Pouvoir statistique de l'échantillon (utilisé uniquement pour stabilityScore et l'incertitude épistémique)
  const samplePower = 1.0 - Math.exp(-historyLength / 5.0);

  // Sans preuve out-of-fold (< 12 tirages, λ = 0), la distribution marginale honnête est
  // strictement uniforme (5/90 par numéro, somme = 5.0) afin de garantir une transition
  // continue entre 11 tirages (degraded) et 12 tirages (full) sans gonfler la confiance.
  const uniformMarginal = TICKET_SIZE / DOMAIN_SIZE;
  const numberProbabilities: Record<number, number> = {};
  for (let n = 1; n <= DOMAIN_SIZE; n++) {
    numberProbabilities[n] = uniformMarginal;
  }
  const calibratedConfidence = Math.max(1, Math.min(99, Math.round(uniformMarginal * 100)));

  // Reality alignment continu basé sur la somme (écart-type théorique exact de la somme de 5 numéros sur 90)
  const sumVal = selected.reduce((a, b) => a + b, 0);
  const expectedSum = (TICKET_SIZE * (DOMAIN_SIZE + 1)) / 2.0;
  const theoreticalSumStd =
    Math.sqrt(
      ((TICKET_SIZE * (Math.pow(DOMAIN_SIZE, 2) - 1.0)) / 12.0) * (1.0 - TICKET_SIZE / DOMAIN_SIZE)
    ) || 1.0;
  const sumLikelihood = Math.exp(-0.5 * Math.pow((sumVal - expectedSum) / theoreticalSumStd, 2));
  const realityAlignment = Math.max(5, Math.min(99, Math.round(sumLikelihood * 100.0)));

  const breakdownRecord: Record<number, Record<string, number>> = {};
  scoredUniverse.forEach((s) => {
    breakdownRecord[s.num] = {
      empiricalFrequency: Math.round(s.score * 100) / 100,
      laplaceMass: Math.round(s.rawFreq * 100) / 100,
    };
  });

  // Incertitude épistémique : déficit de profondeur statistique rapporté à l'échelle [0, 100].
  const stabilityScore = Math.round(samplePower * 100);
  const epistemicUncertainty = parseFloat(((100 - stabilityScore) * (1.0 - samplePower)).toFixed(2));
  const aleatoricUncertainty = parseFloat((currentEntropy * 100.0).toFixed(2));

  const coherenceHalfWidth = parseFloat(((epistemicUncertainty / 100.0) * calibratedConfidence).toFixed(1));
  const ciLower = Math.max(1, Math.round(calibratedConfidence - coherenceHalfWidth));
  const ciUpper = Math.min(99, Math.round(calibratedConfidence + coherenceHalfWidth));

  const simulationScenarios: SimulationScenarioItem[] = [
    {
      scenarioId: "sim_degraded_laplace",
      scenarioName: "Attracteur Empirique de Laplace",
      ticket: selected,
      // Aucun calibrage de Platt disponible en mode dégradé → indicateur non mesurable, affiché « n/d ».
      coherenceScore: null,
      riskProfile: "DEFENSIVE",
      description: `Régression fréquentielle lissée (${historyLength} tirages historiques) — cohérence Platt non mesurable en mode dégradé.`,
      color: "#6366f1",
      genomicFocus: "Fréquence Laplace",
    },
    {
      scenarioId: "sim_degraded_dispersion",
      scenarioName: "Dispersion Équirépartie",
      ticket: candidates.slice(0, TICKET_SIZE),
      coherenceScore: null,
      riskProfile: "BALANCED",
      description: "Orbitales secondaires de lissage empirique — cohérence non mesurable en mode dégradé.",
      color: "#06b6d4",
      genomicFocus: "Dispersion Spatiale",
    },
  ];

  return {
    drawName: context.drawName,
    pipeline: 'degraded',
    predictionStrategy: context.predictionStrategy ?? 'optimal_selection',
    expectedLift: 1.0,
    suggestedNumbers: selected,
    candidates,
    confidence: calibratedConfidence,
    confidenceNote: `MOTEUR EN MODE FAIBLE PROFONDEUR - ${HONEST_NOTE} Aucun avantage prouvé (distribution neutre 5/90, lift 1.00x).`,
    analysis: `Dataset court (${historyLength} tirage${historyLength > 1 ? "s" : ""}). Inférence basée sur la loi de succession de Laplace et décomposition stochastique continue. Audit antagoniste et indice de diversité génétique non calculés : les pseudo-canaux de ce mode dégradé ne sont pas des algorithmes du registre, les mesurer produirait un diagnostic trompeur.`,
    breakdown: breakdownRecord,
    timestamp: Date.now(),
    symbiosisFactor: 1.0,
    realityAlignment,
    realityAlignmentNote: HONEST_NOTE,
    adversarialApplied: false,
    challengedNumbers: [],
    stabilityScore,
    explainabilityData: {},
    shrinkageApplied: true,
    shrinkageFactor: 1.0,
    numberProbabilities,
    empiricalSkill: {
      shrinkage: 0,
      brierSkillScore: 0,
      positiveBrierSkillScore: 0,
      uncertainty: null,
      evidenceDraws: 0,
      source: 'none',
      expectedHitsTopK: TICKET_SIZE * uniformMarginal,
      uniformExpectedHitsTopK: TICKET_SIZE * uniformMarginal,
      liftVsUniform: 1.0,
      maxProbability: uniformMarginal,
      maxLiftVsUniform: 1.0,
    },
    uncertaintyQuantification: {
      epistemicUncertainty,
      aleatoricUncertainty,
      confidenceInterval: {
        lower: ciLower,
        upper: ciUpper,
      },
      intervalKind: 'epistemic_coherence_band' as const,
      intervalNote:
        'Bande de cohérence épistémique (± incertitude de profondeur statistique), distincte d’un intervalle de confiance fréquentiste sur les gains.',
      entropyBits: parseFloat(currentEntropyBits.toFixed(3)),
      credibleIntervalRange: ciUpper - ciLower,
    },
    simulationScenarios,
    hyperparameters: {
      hawkesDecay: TUNING.DEFAULT_HAWKES_DECAY,
      spatialSigma: DOMAIN_SIZE / 60.0,
      gapVelocityWeight: 1.0,
      bayesWindowRatio: 0.1,
      sgdLearningRate: TUNING.DEFAULT_SGD_LEARNING_RATE,
      lyapunovHorizon: 15,
    },
    hyperTuningLog: [`Ajustement continu : dataset à profondeur adaptative (${historyLength} tirages)`],
    hyperAccuracyGain: 0,
    sourceModule: 'nexus_auto',
    sourceLabel: PREDICTION_SOURCE_LABELS.nexus_auto,
    appliedInferenceConfig: buildAppliedInferenceConfig({
      temporalDepth: context.temporalDepth,
      isForensicOptimized: context.isForensicOptimized,
      useSpatioTemporalHawkes: context.useSpatioTemporalHawkes,
      adversarialMode: context.adversarialMode,
      forcedOutsiderCount: context.forcedOutsiderCount,
      useCloudEngine: context.useCloudEngine,
      skipTraining: context.skipTraining,
      predictionStrategy: context.predictionStrategy ?? 'optimal_selection',
    }),
  } as Prediction;
};

/**
 * SCÉNARIO B & C : Délégation Cloud désactivée par architecture (100% Rust/WASM Local & Supabase DB Pure)
 */
export const tryCloudPrediction = async (_context: PredictionRuntimeContext): Promise<Prediction | null> => {
  // Architecture verrouillée : Supabase agit exclusivement comme base de données pure (Delta-Sync).
  // 100% des calculs prédictifs et stochastiques sont exécutés localement par le moteur Rust/WASM.
  return null;
};

/**
 * SCÉNARIO D : Générateur de Matrice Multi-Scénarios Déterministe
 *
 * Chaque ticket dérivé est une exploration structurelle du même vecteur de scores débruité.
 * Le champ `coherenceScore` de chaque scénario est calculé par la MÊME transformation de Platt
 * que le vecteur primaire, appliquée à la moyenne des scores de ses propres membres — jamais par
 * un multiplicateur arbitraire de la confiance primaire. Quand le calibrage est indisponible, il
 * vaut `null` (« n/d »), car un indicateur non mesuré ne doit pas être inventé.
 */
export const generateProbabilisticScenarioMatrix = (params: {
  selection: number[];
  denoisedScores: ScoredNumber[];
  explainabilityRecord: Record<number, any>;
  /** Indicateur de cohérence du vecteur primaire (ou null si non mesurable). */
  primaryCoherence: number | null;
  drawName: string;
  calibration?: ScenarioCoherenceCalibration;
}): SimulationScenarioItem[] => {
  const { selection, denoisedScores, explainabilityRecord, primaryCoherence, calibration } = params;

  // Le vecteur débruité n'est pas trié. On établit un classement local avant toute sélection par rang.
  const rankedScores = [...denoisedScores].sort((a, b) => (b.score || 0) - (a.score || 0));
  const coherenceOf = buildTicketCoherenceScorer(denoisedScores, calibration);

  // Vecteurs standardisés de référence pour comparer les canaux sur une même échelle (zéro seuil dur)
  const scoreMean = rankedScores.length > 0 ? rankedScores.reduce((a, s) => a + (s.score || 0), 0) / rankedScores.length : 0;
  const scoreStd =
    rankedScores.length > 0
      ? Math.sqrt(rankedScores.reduce((acc, s) => acc + Math.pow((s.score || 0) - scoreMean, 2), 0) / rankedScores.length)
      : 0;
  const zScore = (score: number): number => (scoreStd > 0 ? (score - scoreMean) / scoreStd : 0);

  const standardizeFeature = (extractor: (s: ScoredNumber) => number): Map<number, number> => {
    const raw = denoisedScores.map((s) => ({ num: s.num, val: extractor(s) }));
    const n = raw.length;
    if (n === 0) return new Map();
    const mean = raw.reduce((a, b) => a + b.val, 0) / n;
    const std = Math.sqrt(raw.reduce((a, b) => a + Math.pow(b.val - mean, 2), 0) / n);
    const out = new Map<number, number>();
    for (const item of raw) {
      out.set(item.num, std > 0 ? (item.val - mean) / std : 0);
    }
    return out;
  };

  // Sélection gloutonne continue avec équilibre structurel (diversité de dizaines & parité)
  const selectBalancedPortfolioTicket = (
    initialAnchors: number[],
    utilityOf: (num: number) => number,
    diversityStrength: number
  ): number[] => {
    const picked = new Set<number>(initialAnchors);
    const available = rankedScores.map((s) => s.num);
    while (picked.size < TICKET_SIZE) {
      let bestNum = -1;
      let bestVal = -Infinity;
      const pickedArr = Array.from(picked);
      const oddCount = pickedArr.filter((x) => x % 2 === 1).length;
      const targetOdd = TICKET_SIZE / 2;
      const decadeCounts = new Map<number, number>();
      for (const x of pickedArr) {
        const d = Math.floor((x - 1) / 10);
        decadeCounts.set(d, (decadeCounts.get(d) || 0) + 1);
      }

      for (const num of available) {
        if (picked.has(num)) continue;
        const decade = Math.floor((num - 1) / 10);
        const sameDecade = decadeCounts.get(decade) || 0;
        const isOdd = num % 2 === 1 ? 1 : 0;
        const nextOddDist = Math.abs(oddCount + isOdd - targetOdd);
        const curOddDist = Math.abs(oddCount - targetOdd);
        const parityGain = (curOddDist - nextOddDist) / TICKET_SIZE;
        const decadePenalty = sameDecade / TICKET_SIZE;
        const candidateVal = utilityOf(num) + diversityStrength * (parityGain - decadePenalty);
        if (candidateVal > bestVal || (candidateVal === bestVal && num < bestNum)) {
          bestVal = candidateVal;
          bestNum = num;
        }
      }
      if (bestNum === -1) break;
      picked.add(bestNum);
    }
    return Array.from(picked).slice(0, TICKET_SIZE).sort((a, b) => a - b);
  };

  // 1. Scénario 1: Consensus Symbiotique — le ticket primaire du moteur
  const balancedTicket = [...selection].sort((a, b) => a - b);
  const balancedSet = new Set(balancedTicket);

  // 2. Scénario 2: Attracteur Fréquentiel (Défensif / Densité maximale & faible dispersion inter-canaux)
  const zStableCore = standardizeFeature((s) => {
    const bd = (s.breakdown || {}) as Record<string, number>;
    const freq = Number(bd[AlgoKey.FREQUENCY] ?? s.score ?? 0);
    const markov = Number(bd[AlgoKey.MARKOV] ?? s.score ?? 0);
    const bayes = Number(bd[AlgoKey.BAYES] ?? s.score ?? 0);
    const gap = Number(bd[AlgoKey.GAPS] ?? s.score ?? 0);
    const core = [freq, markov, bayes, gap];
    const m = core.reduce((a, b) => a + b, 0) / core.length;
    const sd = Math.sqrt(core.reduce((a, v) => a + Math.pow(v - m, 2), 0) / core.length);
    return m - sd / Math.sqrt(core.length);
  });
  const defensiveScale = 1 / Math.sqrt(TICKET_SIZE);
  const defensiveTicket = selectBalancedPortfolioTicket(
    [],
    (num) => {
      const s = denoisedScores.find((x) => x.num === num);
      const baseZ = zScore(s?.score || 0);
      const stableZ = zStableCore.get(num) ?? 0;
      const tension = Math.abs(Number(explainabilityRecord[num]?.topologicalTension || 0));
      const clonePenalty = balancedSet.has(num) ? defensiveScale * 0.5 : 0;
      return baseZ + defensiveScale * stableZ - defensiveScale * tension - clonePenalty;
    },
    defensiveScale
  );

  // 3. Scénario 3: Rupture de Phase (Exploration Lyapunov / Agressif — Top 3 ancrés + 2 éclaireurs de rupture)
  const top3 = rankedScores.slice(0, 3).map((s) => s.num);
  const zTension = standardizeFeature((s) => {
    const bd = (s.breakdown || {}) as Record<string, number>;
    const rawTension = Number(explainabilityRecord[s.num]?.topologicalTension || 0);
    const mom = Number(bd[AlgoKey.MOMENTUM] ?? 0);
    const gapTrend = Number(bd[AlgoKey.GAP_TREND] ?? 0);
    return rawTension + (mom + gapTrend) / (2 * DOMAIN_SIZE);
  });
  const aggressiveTicket = selectBalancedPortfolioTicket(
    top3,
    (num) => {
      const s = denoisedScores.find((x) => x.num === num);
      const rankIdx = rankedScores.findIndex((x) => x.num === num);
      // Enveloppe lisse hors du top 3 pour explorer des candidats à forte tension sans effondrer la qualité
      const rankEnvelope = rankIdx >= 0 ? Math.exp(-Math.max(0, rankIdx - 3) / (TICKET_SIZE * 3)) : 0;
      return 0.55 * zScore(s?.score || 0) + 0.45 * (zTension.get(num) ?? 0) + rankEnvelope / TICKET_SIZE;
    },
    defensiveScale
  );

  // 4. Scénario 4: Résilience Hawkes (Auto-Excitant / Temporel + Viabilité globale)
  const zHawkes = standardizeFeature((s) => {
    const bd = (s.breakdown || {}) as Record<string, number>;
    const hawkesVal = Number(bd["hawkes"] ?? bd["spatioTemporalHawkes"] ?? bd[AlgoKey.TEMPORAL] ?? 0);
    const momentumVal = Number(bd[AlgoKey.MOMENTUM] ?? 0);
    return hawkesVal + momentumVal / TICKET_SIZE;
  });
  const hawkesPool = selectBalancedPortfolioTicket(
    [],
    (num) => {
      const s = denoisedScores.find((x) => x.num === num);
      return 0.45 * zScore(s?.score || 0) + 0.55 * (zHawkes.get(num) ?? 0);
    },
    defensiveScale * 0.5
  );

  // 5. Scénario 5: Anti-Consensus Adversarial (atténuation continue des leurres machine)
  const decoyOf = (num: number): number => {
    const shap = explainabilityRecord[num]?.shapValues || {};
    const raw = Number(shap["machineDecoy"] ?? shap["transfertMachine"] ?? 0);
    return Number.isFinite(raw) ? Math.max(0, raw) : 0;
  };
  const decoyValues = denoisedScores.map((s) => decoyOf(s.num));
  const decoyMean = decoyValues.length > 0 ? decoyValues.reduce((a, b) => a + b, 0) / decoyValues.length : 0;
  const decoyVariance =
    decoyValues.length > 0
      ? decoyValues.reduce((acc, v) => acc + Math.pow(v - decoyMean, 2), 0) / decoyValues.length
      : 0;
  const decoyStd = Math.sqrt(decoyVariance);
  // Poids de mesurabilité ∈ [0,1] : nul lorsque les leurres sont constants (donc non discriminants),
  // ce qui neutralise l'atténuation au lieu de filtrer sur un seuil de rejet binaire arbitraire.
  const decoySpreadWeight = decoyStd > 0 ? decoyStd / (Math.abs(decoyMean) + decoyStd) : 0;

  // Pénalité exprimée dans le MÊME espace standardisé que le score, afin d'être comparable à lui
  // quelle que soit l'échelle des canaux. Aucun seuil : le leurrage s'oppose continûment au score,
  // et l'opposition s'annule quand l'information de leurrage est absente.
  const adversarialPool = [...denoisedScores]
    .map((s) => ({
      num: s.num,
      adjusted:
        zScore(s.score || 0) - decoySpreadWeight * (decoyStd > 0 ? (decoyOf(s.num) - decoyMean) / decoyStd : 0),
    }))
    .sort((a, b) => b.adjusted - a.adjusted)
    .slice(0, TICKET_SIZE)
    .map((s) => s.num)
    .sort((a, b) => a - b);

  const buildScenario = (
    scenarioId: string,
    scenarioName: string,
    ticketRaw: number[],
    riskProfile: SimulationScenarioItem["riskProfile"],
    description: string,
    color: string,
    genomicFocus: string,
    coherenceScore: number | null
  ): SimulationScenarioItem => ({
    scenarioId,
    scenarioName,
    ticket: ticketRaw.length === TICKET_SIZE ? ticketRaw : balancedTicket,
    coherenceScore,
    riskProfile,
    description,
    color,
    genomicFocus,
  });

  return [
    buildScenario(
      "sim_balanced",
      "Consensus Symbiotique",
      balancedTicket,
      "BALANCED",
      "Profil équilibré fondé sur la convergence des scores et l'alignement de réalité.",
      "#6366f1",
      "Convergence des scores & Alignement",
      primaryCoherence
    ),
    buildScenario(
      "sim_defensive",
      "Attracteur Fréquentiel (Défensif)",
      defensiveTicket,
      "DEFENSIVE",
      "Concentration sur le noyau fréquentiel à faible variance inter-canaux et équilibre dizaines/parité.",
      "#10b981",
      "Densité Fréquentielle & Stabilité",
      coherenceOf(defensiveTicket)
    ),
    buildScenario(
      "sim_aggressive",
      "Rupture de Phase (Exploration Lyapunov)",
      aggressiveTicket,
      "AGGRESSIVE",
      "Ancrage Top-3 complété par des éclaireurs à forte tension topologique et complémentarité de dizaines.",
      "#f43f5e",
      "Tension Topologique & Éclaireurs",
      coherenceOf(aggressiveTicket)
    ),
    buildScenario(
      "sim_recurrent",
      "Résilience Hawkes (Auto-Excitant)",
      hawkesPool,
      "RECURRENT",
      "Couplage continu entre viabilité globale et excitation temporelle spatio-récurrente.",
      "#8b5cf6",
      "Auto-excitation Temporelle",
      coherenceOf(hawkesPool)
    ),
    buildScenario(
      "sim_adversarial",
      "Anti-Consensus Adversarial (Filtre Pièges)",
      adversarialPool,
      "ADVERSARIAL",
      decoySpreadWeight <= 0
        ? "Atténuation neutre : les leurres machine sont constants sur ce tirage, donc non discriminants — classement par score brut."
        : "Atténuation continue des leurres machine par z-score standardisé (aucun seuil de rejet binaire).",
      "#f59e0b",
      "Anti-Leurres Machine",
      coherenceOf(adversarialPool)
    ),
  ];
};

/**
 * Morphing Continu entre deux Scénarios (Interpolation Paramétrique α ∈ [0, 1])
 * Permet d'explorer de manière continue le gradient entre deux profils stratégiques.
 *
 * L'indicateur interpolé n'est renvoyé que si les DEUX scénarios en possèdent un : interpoler
 * vers une valeur non mesurable produirait un nombre qui ne correspond à rien de calculé.
 */
export const interpolatePredictionScenarios = (
  scenarioA: SimulationScenarioItem,
  scenarioB: SimulationScenarioItem,
  alpha: number
): {
  ticket: number[];
  interpolatedProbability: number | null;
  interpolatedAlpha: number;
  dominantScenario: string;
} => {
  const boundedAlpha = Math.max(0, Math.min(1, alpha));
  const scoreMap = new Map<number, number>();

  // Attribution des masses de probabilité continues
  scenarioA.ticket.forEach((n, idx) => {
    const rankWeight = (TICKET_SIZE - idx) / TICKET_SIZE;
    scoreMap.set(n, (scoreMap.get(n) || 0) + (1.0 - boundedAlpha) * rankWeight);
  });

  scenarioB.ticket.forEach((n, idx) => {
    const rankWeight = (TICKET_SIZE - idx) / TICKET_SIZE;
    scoreMap.set(n, (scoreMap.get(n) || 0) + boundedAlpha * rankWeight);
  });

  const sortedCandidates = Array.from(scoreMap.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([num]) => num);

  // |A ∪ B| ≥ max(|A|, |B|) : ce chemin n'est emprunté que si un ticket source est incomplet.
  const mergedTicket =
    sortedCandidates.length >= TICKET_SIZE
      ? sortedCandidates.slice(0, TICKET_SIZE).sort((a, b) => a - b)
      : Array.from(new Set([...scenarioA.ticket, ...scenarioB.ticket])).sort((a, b) => a - b);

  const interpolatedProbability =
    scenarioA.coherenceScore === null || scenarioB.coherenceScore === null
      ? null
      : Math.round(
          (1.0 - boundedAlpha) * scenarioA.coherenceScore + boundedAlpha * scenarioB.coherenceScore
        );

  const dominantScenario =
    boundedAlpha <= 0
      ? scenarioA.scenarioName
      : boundedAlpha >= 1
      ? scenarioB.scenarioName
      : `Hybride (${((1 - boundedAlpha) * 100).toFixed(0)}% A • ${(boundedAlpha * 100).toFixed(0)}% B)`;

  return {
    ticket: mergedTicket,
    interpolatedProbability,
    interpolatedAlpha: boundedAlpha,
    dominantScenario,
  };
};

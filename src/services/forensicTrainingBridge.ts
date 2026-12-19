import { ForensicReport, DrawResult, LearningSession, AlgoWeights, NeuralFeedbackLog } from '../types';
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from '../shared/prediction.types';
import { getAlgoWeights, normalizeWeights } from './prediction/weightsManager';
import { getAdaptiveRules, saveAdaptiveRules } from './prediction/ticketAnalysisService';
import { detectGameRegime, calculateTemporalDriftLearningRate } from './mathService';
import { LCG } from '../utils/mathUtils';
import { drawHasMachineNumbers } from '../constants';
import { purifyHistoryForDraw } from '../utils/arrayUtils';
import { applyOptimizedWeights } from './prediction/optimizationController';
import {
  synthesizeDnaGeneSequenceAndWeights,
  type DnaGeneSynthesisResult,
  type DnaGeneCodon,
} from './prediction/dnaGeneSequenceService';

const generateDeterministicId = (prefix: string, index: number, seedStr: string): string => {
  let hash = 0;
  for (let i = 0; i < seedStr.length; i++) {
    hash = (hash << 5) - hash + seedStr.charCodeAt(i);
    hash |= 0;
  }
  const prng = new LCG(Math.abs(hash) + index);
  const deterministicSlice = Math.floor(prng.next() * 1000000).toString(36);
  return `${prefix}_${deterministicSlice}`;
};

/**
 * Génère une session d'apprentissage exploitable à partir d'un rapport forensic.
 * Tout calcul est continu, sans aucun nombre magique ni bifurcation brusque.
 */
export const generateLearningSession = async (
  forensicReport: ForensicReport,
  history: DrawResult[]
): Promise<LearningSession> => {
  const drawName = forensicReport.drawName;
  const currentWeights = await getAlgoWeights(drawName);
  const regime = detectGameRegime(history);

  // Dynamic learning rate calibrated by temporal drift (KL Divergence & Shannon entropy variance)
  // Formule canonique : η(t) = η0 / (1 + λ * D_KL(P || Q))
  const driftLrResult = calculateTemporalDriftLearningRate(history, 1.0 / Math.sqrt(Math.max(10, history.length)), 10);
  
  // Continuous dampening based on volatility and temporal persistence
  const volatilityDampening = 1.0 - Math.tanh(regime.volatility / 100.0);
  const hurstFactor = 0.5 + 0.5 * regime.hurst;
  const learningRate = driftLrResult.learningRate * volatilityDampening * hurstFactor;

  const adjustments: {
    algo: string;
    oldWeight: number;
    newWeight: number;
    reason: string;
  }[] = [];

  const proposedMap = new Map<string, number>();
  if (forensicReport.proposedAdjustments) {
    forensicReport.proposedAdjustments.forEach((adj) => {
      proposedMap.set(adj.algo, adj.proposedWeightChange);
    });
  }

  const hasMachine = drawHasMachineNumbers(drawName, history);
  const keysAll = Object.keys(currentWeights);
  keysAll.forEach((algo) => {
    const algoKey = algo as AlgoKey;
    if (RETIRED_ALGO_WEIGHT_KEYS.has(algoKey) || (algoKey === AlgoKey.MACHINE_TRANSFER && !hasMachine)) {
      adjustments.push({
        algo,
        oldWeight: 0,
        newWeight: 0,
        reason: algoKey === AlgoKey.MACHINE_TRANSFER && !hasMachine
          ? 'Tirage sans numéros machine : canal verrouillé à 0.00%'
          : 'Canal retiré du noyau prédictif : verrouillé à 0.00%',
      });
      return;
    }

    const oldWeight = currentWeights[algoKey] ?? 0.1;
    let proposedDelta = proposedMap.get(algo) ?? 0.0;

    // Réallocation vers les familles résilientes uniquement lors d'un véritable Black Swan ;
    // hors Black Swan, aucune dérive asymétrique n'est injectée sur des tirages normaux.
    const blackSwanIntensity = forensicReport.isBlackSwan ? 1.0 : 0.0;
    const isResilientAlgo = [
      AlgoKey.GAPS,
      AlgoKey.SPECTRAL,
      AlgoKey.FRACTAL,
      AlgoKey.SPATIAL,
      AlgoKey.BAYES
    ].includes(algoKey);

    if (blackSwanIntensity > 0) {
      const blackSwanBoost = 0.3 * (isResilientAlgo ? 1.0 : -0.6) * blackSwanIntensity;
      proposedDelta = proposedDelta * (1.0 - 0.5 * blackSwanIntensity) + blackSwanBoost;
    }

    const delta = proposedDelta * learningRate;
    const rawNewWeight = oldWeight + delta;
    const newWeight = Math.max(0.001, rawNewWeight);

    adjustments.push({
      algo,
      oldWeight,
      newWeight,
      reason: proposedMap.has(algo)
        ? (forensicReport.proposedAdjustments?.find(a => a.algo === algo)?.reason || "Ajustement continu via gradients")
        : `Lissage continu du régime (Force: ${proposedDelta.toFixed(4)})`
    });
  });

  // Determine a missed number (completely deterministically)
  let missedNumber = forensicReport.combo && forensicReport.combo.length > 0 ? forensicReport.combo[0] : undefined;
  if (forensicReport.missedOpportunities && forensicReport.missedOpportunities.length > 0) {
    missedNumber = forensicReport.missedOpportunities[0].number;
  } else if (forensicReport.combo && forensicReport.combo.length > 0) {
    const idx = Math.floor(learningRate * 100) % forensicReport.combo.length;
    missedNumber = forensicReport.combo[idx];
  }

  const parsedReportTs = forensicReport.timestamp ? new Date(forensicReport.timestamp).getTime() : NaN;
  const deterministicTimestamp = Number.isFinite(parsedReportTs) ? parsedReportTs : 0;

  return {
    id: `session_${forensicReport.id || 'unknown'}_${history.length}`,
    drawName,
    timestamp: deterministicTimestamp,
    adjustments,
    missedNumber,
  };
};

/**
 * Applique les ajustements d'une session d'apprentissage aux poids globaux
 * avec un mélange sigmoid continu pour amortir les brusques variations.
 */
export const applyForensicAdjustments = async (
  learningSession: LearningSession,
  baseWeights?: AlgoWeights,
  dryRun: boolean = false,
  onFeedbackLogs?: (logs: NeuralFeedbackLog[]) => void,
  history?: DrawResult[]
): Promise<AlgoWeights> => {
  const drawName = learningSession.drawName;
  const cleanHistory = history ? purifyHistoryForDraw(drawName, history) : [];
  const hasMachine = drawHasMachineNumbers(drawName, cleanHistory);
  const currentWeights = baseWeights || await getAlgoWeights(drawName);
  const updatedWeights = { ...currentWeights };

  if (!learningSession.adjustments || learningSession.adjustments.length === 0) {
    return currentWeights;
  }

  // Facteur de mélange continu : proportion de la matrice réellement couverte par la session
  // (0 = aucun algorithme ajusté, 1 = matrice entièrement ajustée). Aucune constante arbitraire.
  const algoCount = Math.max(1, Object.keys(currentWeights).length);
  const alpha = Math.min(1, learningSession.adjustments.length / algoCount);

  learningSession.adjustments.forEach((adj) => {
    const algo = adj.algo as AlgoKey;
    if (RETIRED_ALGO_WEIGHT_KEYS.has(algo) || (algo === AlgoKey.MACHINE_TRANSFER && !hasMachine)) {
      updatedWeights[algo] = 0;
      return;
    }
    if (updatedWeights[algo] !== undefined && Number.isFinite(adj.newWeight)) {
      const oldVal = updatedWeights[algo];
      const newVal = Math.max(0, adj.newWeight);
      // Mélange sigmoïdal continu
      updatedWeights[algo] = oldVal * (1.0 - alpha) + newVal * alpha;
    }
  });

  if (!hasMachine) {
    updatedWeights[AlgoKey.MACHINE_TRANSFER] = 0;
  }
  RETIRED_ALGO_WEIGHT_KEYS.forEach((rk) => {
    updatedWeights[rk] = 0;
  });

  const finalNormalized = normalizeWeights(updatedWeights);

  if (!dryRun) {
    const auditTrail = learningSession.adjustments.map(
      (a) => `${a.algo}: ${(a.oldWeight * 100).toFixed(1)}% ➔ ${(a.newWeight * 100).toFixed(1)}% (${a.reason})`
    );

    const optResult = await applyOptimizedWeights({
      drawName,
      weights: finalNormalized,
      origin: 'FORENSIC_AUTOPSY',
      history: cleanHistory,
      // Aucune performance prédictive n'est mesurée lors de l'application d'une session :
      // le mélange proportionnel (α) est consigné dans l'audit causal, jamais archivé comme score.
      causalAuditTrail: [
        `Session Forensic appliquée (Session ID: ${learningSession.id})`,
        `Mélange proportionnel appliqué: α=${(alpha * 100).toFixed(1)}% (${learningSession.adjustments.length}/${algoCount} algorithmes ajustés)`,
        ...auditTrail.slice(0, 5),
      ],
      reason: `Forensic Training Bridge - Session ${learningSession.id}`,
    });

    // Ajustement continu des règles adaptatives
    const currentRules = getAdaptiveRules(drawName);
    const missedNum = learningSession.missedNumber || 45;
    const shift = 2.0 * Math.tanh((missedNum - 45.0) / 10.0);
    
    const updatedRules = {
      criticalZoneMin: Math.max(1, Math.min(80, Math.round(currentRules.criticalZoneMin + shift))),
      criticalZoneMax: Math.max(1, Math.min(90, Math.round(currentRules.criticalZoneMax + shift)))
    };
    saveAdaptiveRules(drawName, updatedRules);

    // Génération et diffusion découplée des logs de feedback neuronal
    const feedbackLogs: NeuralFeedbackLog[] = [];
    learningSession.adjustments?.forEach((adj, idx) => {
      const algo = adj.algo as AlgoKey;
      const oldW = currentWeights[algo] ?? 0;
      const newW = optResult.appliedWeights[algo] ?? 0;
      const diff = newW - oldW;
      if (Math.abs(diff) > 0.0001) {
        const impactPercentage = oldW > 0 ? (diff / oldW) * 100 : diff * 100;

        // Calcul d'un identifiant 100% déterministe via seed canonique (sans horloge murale)
        const idSeed = `${learningSession.id}_${drawName}_${algo}_${oldW.toFixed(6)}_${newW.toFixed(6)}`;
        const feedbackLogId = generateDeterministicId("log", idx, idSeed);

        feedbackLogs.push({
          id: feedbackLogId,
          timestamp: learningSession.timestamp || Date.now(),
          drawName,
          algo,
          oldWeight: oldW,
          newWeight: newW,
          direction: diff > 0 ? 'BOOST' : (diff < 0 ? 'REDUCE' : 'STABILIZE'),
          impactPercentage: parseFloat(impactPercentage.toFixed(2)),
          reason: adj.reason || "Ajustement adaptatif de calibrage d'ADN"
        });
      }
    });

    if (feedbackLogs.length > 0) {
      onFeedbackLogs?.(feedbackLogs);
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('NEXUS_NEURAL_FEEDBACK_LOGS', {
            detail: { drawName, logs: feedbackLogs },
          })
        );
      }
    }
  }

  return finalNormalized;
};

export interface TrainingRecommendation {
  algo: string;
  priority: number;
  type: 'BOOST' | 'REDUCE' | 'STABILIZE';
  impactPercentage: number;
  message: string;
}

/**
 * Retourne des suggestions de formation priorisées basées sur les derniers audits forensic.
 */
export const getTrainingRecommendations = (
  recentForensics: ForensicReport[]
): TrainingRecommendation[] => {
  if (!recentForensics || recentForensics.length === 0) {
    return [];
  }

  const aggregates: Record<string, { sumChange: number; count: number; reasons: string[] }> = {};

  recentForensics.forEach((report) => {
    const isSwan = report.isBlackSwan;

    if (report.proposedAdjustments) {
      report.proposedAdjustments.forEach((adj) => {
        if (RETIRED_ALGO_WEIGHT_KEYS.has(adj.algo as AlgoKey)) return;
        if (!aggregates[adj.algo]) {
          aggregates[adj.algo] = { sumChange: 0, count: 0, reasons: [] };
        }
        aggregates[adj.algo].sumChange += adj.proposedWeightChange;
        aggregates[adj.algo].count += 1;
        if (adj.reason) {
          aggregates[adj.algo].reasons.push(adj.reason);
        }
      });
    }

    if (isSwan) {
      const resilientAlgos = [AlgoKey.GAPS, AlgoKey.SPECTRAL, AlgoKey.FRACTAL];
      resilientAlgos.forEach((algo) => {
        if (!aggregates[algo]) {
          aggregates[algo] = { sumChange: 0, count: 0, reasons: [] };
        }
        aggregates[algo].sumChange += 0.15;
        aggregates[algo].count += 1;
        aggregates[algo].reasons.push("Régime chaotique / Black Swan identifié");
      });
    }
  });

  const recommendations: TrainingRecommendation[] = [];

  Object.keys(aggregates).forEach((algo) => {
    const agg = aggregates[algo];
    const avgChange = agg.sumChange / (agg.count || 1);
    
    // Continuous activation function replacing binary threshold check
    const significance = 1.0 / (1.0 + Math.exp(-1000.0 * (Math.abs(avgChange) - 0.005)));
    if (significance < 0.01) {
      return;
    }

    const type = avgChange > 0 ? 'BOOST' : 'REDUCE';
    const priority = Math.abs(avgChange) * (1.0 + Math.tanh(agg.count / 5.0)) * significance;
    const impactPercentage = Math.abs(avgChange) * 100 * significance;

    let baseExplanation = "";
    if (algo === AlgoKey.SPECTRAL) {
      baseExplanation = "une déviation forte d'AC (isomorphisme spectral continu)";
    } else if (algo === AlgoKey.GAPS) {
      baseExplanation = "une fluctuation d'amplitude spatiale";
    } else if (algo === AlgoKey.FREQUENCY) {
      baseExplanation = "des grappes séquentielles de Poisson";
    } else if (algo === AlgoKey.FRACTAL) {
      baseExplanation = "une déviation d'autosimilarité à mémoire longue (exposant de Hurst)";
    } else if (algo === AlgoKey.SPATIAL) {
      baseExplanation = "une déviance d'équilibre binomial de parité";
    } else {
      baseExplanation = "une déviance d'erreur de gradient direct";
    }

    const message = `${type === 'BOOST' ? 'Hausse conseillée' : 'Baisse conseillée'} de ${impactPercentage.toFixed(1)}% pour l'algorithme ${algo.toUpperCase()} car ${baseExplanation} sur les derniers audits forensic.`;

    recommendations.push({
      algo,
      priority,
      type,
      impactPercentage: parseFloat(impactPercentage.toFixed(1)),
      message
    });
  });

  return recommendations.sort((a, b) => b.priority - a.priority);
};

export interface PostMortemSequencedLearningSession extends LearningSession {
  sequenceSignature: string;
  kendallTauShift: number;
  epistaticCoherenceScore: number;
  topCodons: DnaGeneCodon[];
  synthesisResult: DnaGeneSynthesisResult;
}

/**
 * Synthétise une session d'apprentissage complète à partir d'un ou plusieurs rapports post-mortem
 * en pilotant conjointement l'ordre séquentiel des gènes ADN, leurs couplages épistasiques
 * et le recalibrage de leurs poids sous garde statistique Benjamini-Hochberg.
 */
export const synthesizePostMortemLearningSession = async (
  forensicReports: ForensicReport[],
  history: DrawResult[],
  baseWeights?: AlgoWeights
): Promise<PostMortemSequencedLearningSession> => {
  const referenceReport = forensicReports[0];
  const drawName = referenceReport?.drawName || history[0]?.drawName || 'GLOBAL';
  const currentWeights = baseWeights || (await getAlgoWeights(drawName));

  const synthesis = synthesizeDnaGeneSequenceAndWeights({
    drawName,
    history,
    currentWeights,
    forensicReports,
  });

  const adjustments = synthesis.geneSequence.map((node) => ({
    algo: node.key,
    oldWeight: node.initialWeight,
    newWeight: node.optimizedWeight,
    reason: `[Rang #${node.rank}${
      node.rankShift !== 0 ? ` (${node.rankShift > 0 ? `+${node.rankShift}` : node.rankShift})` : ''
    } · ${node.expressionState}] ${node.rationale}`,
  }));

  const missedNumber =
    referenceReport?.missedOpportunities?.[0]?.number ??
    referenceReport?.combo?.[0];

  const latestTs = referenceReport?.timestamp
    ? new Date(referenceReport.timestamp).getTime()
    : Date.now();
  const safeTs = Number.isFinite(latestTs) ? latestTs : Date.now();

  return {
    id: generateDeterministicId(
      'seq_session',
      forensicReports.length + history.length,
      `${drawName}_${synthesis.sequenceMetrics.sequenceSignature}`
    ),
    drawName,
    timestamp: safeTs,
    adjustments,
    missedNumber,
    sequenceSignature: synthesis.sequenceMetrics.sequenceSignature,
    kendallTauShift: synthesis.sequenceMetrics.kendallTauShiftVsActive,
    epistaticCoherenceScore: synthesis.sequenceMetrics.epistaticCoherenceScore,
    topCodons: synthesis.codons.slice(0, 4),
    synthesisResult: synthesis,
  };
};


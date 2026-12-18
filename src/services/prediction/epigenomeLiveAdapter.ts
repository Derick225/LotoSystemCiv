import {
  AlgoWeights,
  DrawResult,
  EpigenomePredictionSummary,
  ForensicReport,
} from '../../types';
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from '../../shared/prediction.types';
import { drawHasMachineNumbers, normalizeDrawName } from '../../constants';
import { purifyHistoryForDraw } from '../../utils/arrayUtils';
import { getDefaultWeights, normalizeWeights } from './weightsManager';
import { getModelDnaHistory, type ModelDnaRecord } from './modelDnaKnowledgeBase';
import { calculateDnaPerformanceDrift } from './dnaAuditLogService';
import {
  computeCausalJointEpistasisMatrix,
  synthesizeDnaGeneSequenceAndWeights,
  type DnaGeneCodon,
  type DnaGeneSynthesisResult,
  type EpistaticCoupling,
} from './dnaGeneSequenceService';
import { globalCache, CACHE_TTL } from '../cache/CacheService';
import { hashHistoryContent } from './microSgd';
import { logger } from '../../utils/logger';

export interface EpigenomeScoringContext {
  applyFactor: number; // γ_epi ∈ [0, 1) continu (AGENTS.md)
  epistaticCoherenceScore: number; // [0, 100]
  couplings: EpistaticCoupling[];
  codons: DnaGeneCodon[];
  geneWeights: AlgoWeights;
  sequenceSignature: string;
}

export interface LiveEpigenomeGuidance {
  synthesis: DnaGeneSynthesisResult;
  applyFactor: number;
  weightedMeanEbCredibility: number;
  scoringContext: EpigenomeScoringContext;
  epigenomeDriftConfidencePct: number;
  summary: EpigenomePredictionSummary;
}

function hashWeightsCompact(weights?: AlgoWeights): string {
  if (!weights) return 'def';
  const keys = Object.keys(weights).sort();
  let h = 0x811c9dc5;
  for (const k of keys) {
    const val = (weights as Record<string, number>)[k];
    if (val !== undefined && val !== 0) {
      const s = `${k}:${Math.round(val * 10000)}`;
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
      }
    }
  }
  return (h >>> 0).toString(16);
}

/**
 * Calcule le facteur continu γ_epi ∈ [0, 1) de modulation EpiGenome-SQ.
 * Fonction C∞ monotone pilotée uniquement par la crédibilité Empirical-Bayes pondérée,
 * le nombre de gènes actifs K_active, la cohérence épistasique et la saturation de preuve.
 * S'annule proprement vers 0 en l'absence de preuve ou d'épistasie cohérente (H0 sûr).
 */
export function computeContinuousEpigenomeApplyFactor(
  synthesis: DnaGeneSynthesisResult
): { applyFactor: number; weightedMeanEbCredibility: number } {
  const activeGenes = synthesis.geneSequence.filter((g) => g.expressionState !== 'SILENCED');
  const activeCount = Math.max(1, activeGenes.length);

  let weightedEb = 0;
  for (const g of synthesis.geneSequence) {
    weightedEb += (g.optimizedWeight || 0) * (g.ebCredibility || 0);
  }

  const coherenceNorm = Math.max(
    0,
    Math.min(1, (synthesis.sequenceMetrics.epistaticCoherenceScore || 0) / 100.0)
  );
  const evUnits =
    synthesis.sourcesUsed.forensicReports +
    synthesis.sourcesUsed.autopsyReports +
    (synthesis.sourcesUsed.genomicGenesEvaluated > 0 ? 1 : 0) +
    (synthesis.sourcesUsed.hasDnaDriftReport ? 1 : 0) +
    (synthesis.epistaticCouplings.length > 0 ? 1 : 0);
  const evSaturation = evUnits > 0 ? evUnits / (evUnits + Math.sqrt(activeCount)) : 0;

  const rawDrive =
    weightedEb * Math.sqrt(activeCount) + coherenceNorm * evSaturation;
  const applyFactor = parseFloat(Math.max(0, Math.min(0.9999, Math.tanh(rawDrive))).toFixed(6));

  return {
    applyFactor,
    weightedMeanEbCredibility: parseFloat(weightedEb.toFixed(6)),
  };
}

/**
 * Synthétise un résumé compact et typé à attacher à la prédiction finale.
 */
export function buildEpigenomePredictionSummary(
  synthesis: DnaGeneSynthesisResult,
  applyFactor: number,
  weightedMeanEbCredibility: number
): EpigenomePredictionSummary {
  const activeDetections = synthesis.detections.filter((d) => d.severityScore >= 0.25);
  return {
    sequenceSignature: synthesis.sequenceMetrics.sequenceSignature,
    sequenceFingerprint: synthesis.sequenceFingerprint,
    applyFactor,
    weightedMeanEbCredPct: parseFloat((weightedMeanEbCredibility * 100).toFixed(1)),
    epistaticCoherenceScore: synthesis.sequenceMetrics.epistaticCoherenceScore,
    effectiveActiveGenes: synthesis.sequenceMetrics.effectiveActiveGenes,
    shannonDiversityPct: parseFloat((synthesis.sequenceMetrics.shannonWeightDiversity * 100).toFixed(1)),
    overallHealthScore: synthesis.detectionSummary.overallHealthScore,
    alertCount: synthesis.detectionSummary.alertCount,
    highestSeverity: synthesis.detectionSummary.highestSeverity,
    geneProofOverview: {
      validatedWyCount: synthesis.geneProofOverview.validatedWyCount,
      emergingFdrCount: synthesis.geneProofOverview.emergingFdrCount,
      underperformingCount: synthesis.geneProofOverview.underperformingCount,
      meanProofStrengthScore: synthesis.geneProofOverview.meanProofStrengthScore,
      flaggedGenesCount: synthesis.geneProofOverview.flaggedGenesCount,
      flaggedGeneKeys: synthesis.geneProofOverview.flaggedGeneKeys.slice(0, 6),
    },
    topGenes: synthesis.geneSequence
      .filter((g) => g.expressionState !== 'SILENCED')
      .slice(0, 5)
      .map((g) => {
        const activeGeneAlert = g.geneDetections.find((d) => d.severityScore >= 0.25);
        return {
          key: g.key,
          label: g.label,
          weightPct: parseFloat((g.optimizedWeight * 100).toFixed(2)),
          expressionState: g.expressionState,
          ebCredPct: parseFloat((g.ebCredibility * 100).toFixed(1)),
          proofStatus: g.proofValidation.status,
          proofStrengthScore: g.proofValidation.proofStrengthScore,
          aucMean: g.proofValidation.aucMean,
          integrityStatus: g.geneIntegrityStatus,
          ...(activeGeneAlert ? { topAlertTitle: activeGeneAlert.title } : {}),
        };
      }),
    topCodons: synthesis.codons.slice(0, 3).map((c) => ({
      id: c.id,
      labels: c.labels,
      cohesionScore: c.cohesionScore,
      synergyLift: c.synergyLift,
    })),
    detections: (activeDetections.length > 0 ? activeDetections : synthesis.detections.slice(0, 3)).map((d) => ({
      id: d.id,
      type: d.type,
      title: d.title,
      severity: d.severity,
      severityScore: d.severityScore,
      detail: d.detail,
    })),
  };
}

/**
 * Résout, met en cache et prépare le guidage causal EpiGenome-SQ pour une prédiction temps réel.
 * Compatible Web Worker (ne tente pas d'accès DOM/IDB bloquant si les sources sont pré-chargées ou indisponibles).
 */
export async function resolveLiveEpigenomeGuidance(params: {
  drawName: string;
  history: DrawResult[];
  baseWeights: AlgoWeights;
  preloadedForensicReports?: ForensicReport[];
  preloadedDnaLineage?: ModelDnaRecord[];
}): Promise<LiveEpigenomeGuidance | null> {
  const { drawName, history, baseWeights, preloadedForensicReports, preloadedDnaLineage } = params;
  const pureHistory = purifyHistoryForDraw(drawName, history || []);
  if (pureHistory.length < 5) {
    return null;
  }

  const normDraw = normalizeDrawName(drawName);
  const hashCompact = (items: ReadonlyArray<unknown>): string => {
    let h = 0x811c9dc5;
    const sig = JSON.stringify(items);
    for (let i = 0; i < sig.length; i++) {
      h ^= sig.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return `${items.length}_${(h >>> 0).toString(16)}`;
  };
  const reportSig = preloadedForensicReports
    ? hashCompact(
        preloadedForensicReports.map((r) => [
          r.id ?? '',
          r.predictionId ?? '',
          r.drawName ?? '',
          r.date ?? '',
          r.matches?.length ?? 0,
          r.forensicScore ?? null,
          r.divergenceMetric ?? null,
          r.rmse ?? null,
          r.brier_score ?? null,
          r.isBlackSwan ? 1 : 0,
        ])
      )
    : 'auto';
  const lineageSig = preloadedDnaLineage
    ? hashCompact(
        preloadedDnaLineage.map((d) => [
          d.id ?? '',
          d.version ?? '',
          d.timestamp ?? '',
          d.dnaFingerprint ?? '',
          d.performance?.score ?? null,
          d.performance?.brierScore ?? null,
        ])
      )
    : 'auto';
  const keyParams = `${normDraw}_${pureHistory.length}_${hashHistoryContent(pureHistory)}_w_${hashWeightsCompact(baseWeights)}_r_${reportSig}_l_${lineageSig}`;
  const cacheKey = globalCache.generateKey('epigenome_live', drawName, keyParams);

  return globalCache.getOrCompute(
    cacheKey,
    async () => {
      try {
        const isBrowserMain = typeof window !== 'undefined';

        const [forensicReports, dnaLineage, dnaDriftReport, jointEpistasis] = await Promise.all([
          preloadedForensicReports !== undefined
            ? Promise.resolve(preloadedForensicReports)
            : isBrowserMain
              ? import('../postPredictionAnalysisService')
                  .then((m) => m.getLocalForensicReports())
                  .catch(() => [] as ForensicReport[])
              : Promise.resolve([] as ForensicReport[]),
          preloadedDnaLineage !== undefined
            ? Promise.resolve(preloadedDnaLineage)
            : isBrowserMain
              ? getModelDnaHistory(drawName, 40).catch(() => [] as ModelDnaRecord[])
              : Promise.resolve([] as ModelDnaRecord[]),
          calculateDnaPerformanceDrift(drawName, pureHistory, baseWeights).catch(() => null),
          pureHistory.length >= 12
            ? computeCausalJointEpistasisMatrix(drawName, pureHistory, baseWeights, 1).catch(() => null)
            : Promise.resolve(null),
        ]);

        const synthesis = synthesizeDnaGeneSequenceAndWeights({
          drawName,
          history: pureHistory,
          currentWeights: baseWeights,
          forensicReports,
          dnaDriftReport,
          dnaLineage,
          jointEpistasis,
        });

        const { applyFactor, weightedMeanEbCredibility } =
          computeContinuousEpigenomeApplyFactor(synthesis);

        const scoringContext: EpigenomeScoringContext = {
          applyFactor,
          epistaticCoherenceScore: synthesis.sequenceMetrics.epistaticCoherenceScore,
          couplings: synthesis.epistaticCouplings,
          codons: synthesis.codons,
          geneWeights: synthesis.optimizedWeights,
          sequenceSignature: synthesis.sequenceMetrics.sequenceSignature,
        };

        // Modulateur continu de vigilance conforme (dérivé uniquement de la sévérité max)
        const epigenomeDriftConfidencePct = parseFloat(
          (synthesis.detectionSummary.maxSeverityScore * 100.0 * 0.5).toFixed(2)
        );

        const summary = buildEpigenomePredictionSummary(
          synthesis,
          applyFactor,
          weightedMeanEbCredibility
        );

        return {
          synthesis,
          applyFactor,
          weightedMeanEbCredibility,
          scoringContext,
          epigenomeDriftConfidencePct,
          summary,
        };
      } catch (err) {
        logger.warn(
          { drawName, error: err instanceof Error ? err.message : String(err) },
          '[epigenomeLiveAdapter] Échec non-bloquant de la résolution live EpiGenome-SQ'
        );
        return null;
      }
    },
    CACHE_TTL.MEDIUM,
    drawName
  );
}

/**
 * Mélange continu entre les poids de base (Micro-SGD / Hybride) et les poids synthétisés par
 * EpiGenome-SQ via γ_epi ∈ [0, 1). Préserve strictement les canaux retirés et la règle Fortune Thursday.
 */
export function blendWeightsWithEpigenome(
  baseWeights: AlgoWeights,
  guidance: LiveEpigenomeGuidance | null,
  hasMachine: boolean
): AlgoWeights {
  if (!guidance || guidance.applyFactor <= 0) {
    const clean = { ...getDefaultWeights(), ...baseWeights };
    if (!hasMachine) clean[AlgoKey.MACHINE_TRANSFER] = 0;
    return normalizeWeights(clean);
  }

  const gamma = guidance.applyFactor;
  const epiWeights = guidance.synthesis.optimizedWeights;
  const blended: AlgoWeights = { ...getDefaultWeights(), ...baseWeights };

  for (const key of Object.values(AlgoKey)) {
    if (RETIRED_ALGO_WEIGHT_KEYS.has(key) || (key === AlgoKey.MACHINE_TRANSFER && !hasMachine)) {
      blended[key] = 0;
      continue;
    }
    const wBase = Number(baseWeights[key]) || 0;
    const wEpi = Number(epiWeights[key]) || 0;
    blended[key] = (1.0 - gamma) * wBase + gamma * wEpi;
  }

  return normalizeWeights(blended);
}

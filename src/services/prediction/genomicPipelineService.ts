import { AlgoWeights, DrawResult, ForensicReport } from '../../types';
import {
  AlgoKey,
  RETIRED_ALGO_WEIGHT_KEYS,
} from '../../shared/prediction.types';
import {
  CANONICAL_ALGO_MAP,
  CANONICAL_LABELS_MAP,
  ChromosomalArm,
  getChromosomalArm,
} from '../../shared/algorithmRegistry';
import type {
  ActiveGenomicProfile,
  GenomicInoculationMode,
  GenomicPresetId,
  MultiLayerGeneDetection,
  ProofGuardStatusSummary,
} from '../../shared/genomic.types';
import {
  drawHasMachineNumbers,
  getDrawNetworkId,
} from '../../config/networks';
import { purifyHistoryForDraw } from '../../utils/arrayUtils';
import {
  getDefaultWeights,
  normalizeWeights,
  evaluateAlgoEmpiricalProof,
  computeEmpiricalBayesProofCredibility,
} from './weightsManager';
import {
  computeMultiDrawWinningDnaSummaryAsync,
  calculateDnaPerformanceDrift,
  prepareEffectiveNormalizedWeights,
  type MultiDrawDnaSummary,
} from './dnaAuditLogService';
import {
  synthesizeDnaGeneSequenceAndWeightsAsync,
  runUnifiedDnaGeneSequencer,
  type DnaGeneSynthesisResult,
  type DnaGeneNode,
} from './dnaGeneSequenceService';
import { computeModelDnaFingerprint, getModelDnaHistory } from './modelDnaKnowledgeBase';
import { updateWeightsWithKalmanFilter } from './kalmanWeightsFilter';
import { computeWalkForwardCalibrationHpc } from '../wasm/lotoEngineBridge';
import { deriveSkillShrinkage } from './empiricalSkillCalibration';
import { calculateStatisticalBounds } from '../mathService';
import { T0_CYCLE } from '../workers/sharedOptimizerCore';

export interface GenomicPresetDefinition {
  id: GenomicPresetId;
  label: string;
  shortDesc: string;
  genes: AlgoKey[];
}

export const GENOMIC_PRESET_DEFINITIONS: readonly GenomicPresetDefinition[] = [
  {
    id: 'AUTO_OOS',
    label: 'Auto-OOS Proof-Guard',
    shortDesc: 'Rétention calibrée hors-échantillon + lissage Kalman continu.',
    genes: [],
  },
  {
    id: 'CYCLIC_HAWKES',
    label: 'Rupture Cyclique & Hawkes',
    shortDesc: 'Ondelettes Cycle 18, Processus de Hawkes et Echo State.',
    genes: [
      AlgoKey.INTER_MONTHLY_RESONANCE,
      AlgoKey.GAP_PATTERN,
      AlgoKey.SPECTRAL,
      AlgoKey.ECHO_STATE,
    ],
  },
  {
    id: 'FRACTAL_CADENCE',
    label: 'Mémoire Fractale & Cadences',
    shortDesc: 'Exposant de Hurst, Entropie de Permutation et Champ d’Ising.',
    genes: [
      AlgoKey.FRACTAL,
      AlgoKey.SEQUENCE_PATTERN,
      AlgoKey.GAP_SEQUENCE,
      AlgoKey.GAP_CADENCE,
    ],
  },
  {
    id: 'MARKOV_SYNERGY',
    label: 'Chaînes Markov & Codons',
    shortDesc: 'Transitions conditionnelles, Bayes et Résonance Inter-Tirages.',
    genes: [
      AlgoKey.MARKOV,
      AlgoKey.BAYES,
      AlgoKey.INTER_DRAW_RESONANCE,
      AlgoKey.AFFINITY,
    ],
  },
  {
    id: 'SPATIAL_TRANSFER',
    label: 'Topologie & Transferts',
    shortDesc: 'Densité 9×10, Voisins/Miroirs et Transfert Machine (si présent).',
    genes: [
      AlgoKey.SPATIAL,
      AlgoKey.DERIVED_NEIGHBOR,
      AlgoKey.SHADOW_PROBABILITY,
      AlgoKey.MACHINE_TRANSFER,
    ],
  },
] as const;

const ALL_ALGO_KEYS = Object.values(AlgoKey);

/**
 * Fonction d'erreur complémentaire déterministe (Abramowitz & Stegun 7.1.26, erreur < 1.5e-7).
 */
function deterministicErfc(x: number): number {
  const z = Math.abs(x);
  const t = 1.0 / (1.0 + 0.3275911 * z);
  const poly =
    t *
    (0.254829592 +
      t *
        (-0.284496736 +
          t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const r = poly * Math.exp(-z * z);
  return x >= 0 ? r : 2.0 - r;
}

const mapNetworkId = (drawName: string): 'hebdomadaire' | 'quotidien' =>
  getDrawNetworkId(drawName) === 'hebdomadaire' ? 'hebdomadaire' : 'quotidien';

function sanitizeAndNormalizeForDraw(
  rawWeights: Partial<Record<AlgoKey, number>> | AlgoWeights,
  hasMachine: boolean
): AlgoWeights {
  const base: AlgoWeights = { ...getDefaultWeights(), ...(rawWeights || {}) };
  if (!hasMachine) {
    base[AlgoKey.MACHINE_TRANSFER] = 0;
  }
  for (const k of RETIRED_ALGO_WEIGHT_KEYS) {
    base[k] = 0;
  }
  return prepareEffectiveNormalizedWeights(base, hasMachine);
}

function buildNeutralArmDistribution(
  weights: AlgoWeights
): Record<
  ChromosomalArm,
  { weightShare: number; geneCount: number; meanSignal: number }
> {
  const dist: Record<
    ChromosomalArm,
    { weightShare: number; geneCount: number; meanSignal: number }
  > = {
    STOCHASTIC_INFERENCE: { weightShare: 0, geneCount: 0, meanSignal: 0 },
    TEMPORAL_CADENCE: { weightShare: 0, geneCount: 0, meanSignal: 0 },
    SPECTRAL_FRACTAL: { weightShare: 0, geneCount: 0, meanSignal: 0 },
    TOPOLOGICAL_TRANSFER: { weightShare: 0, geneCount: 0, meanSignal: 0 },
  };
  for (const k of ALL_ALGO_KEYS) {
    const arm = getChromosomalArm(k);
    dist[arm].geneCount += 1;
    dist[arm].weightShare += Number(weights[k]) || 0;
  }
  (Object.keys(dist) as ChromosomalArm[]).forEach((arm) => {
    dist[arm].weightShare = Number(dist[arm].weightShare.toFixed(4));
  });
  return dist;
}

/**
 * Construit un profil génomique de base instantané, synchrone et déterministe
 * en attendant ou en absence d'historique suffisant.
 */
export function buildBaselineGenomicProfile(
  drawName: string,
  history: DrawResult[],
  currentWeights?: AlgoWeights
): ActiveGenomicProfile {
  const pureHistory = purifyHistoryForDraw(drawName, history || []);
  const hasMachine = drawHasMachineNumbers(drawName, pureHistory);
  const baselineWeights = sanitizeAndNormalizeForDraw(getDefaultWeights(), hasMachine);
  const activeWeights = sanitizeAndNormalizeForDraw(
    currentWeights && Object.keys(currentWeights).length > 0
      ? currentWeights
      : baselineWeights,
    hasMachine
  );

  const ordered = [...ALL_ALGO_KEYS].sort((a, b) => {
    const diff = (activeWeights[b] || 0) - (activeWeights[a] || 0);
    return Math.abs(diff) > 1e-9 ? diff : a.localeCompare(b);
  });

  const geneNodes: MultiLayerGeneDetection[] = ordered.map((k, idx) => {
    const def = CANONICAL_ALGO_MAP[k];
    const wPct = Number(((activeWeights[k] || 0) * 100).toFixed(2));
    const bPct = Number(((baselineWeights[k] || 0) * 100).toFixed(2));
    const isSilenced =
      RETIRED_ALGO_WEIGHT_KEYS.has(k) ||
      (k === AlgoKey.MACHINE_TRANSFER && !hasMachine) ||
      wPct <= 1e-4;

    return {
      key: k,
      label: def?.label || CANONICAL_LABELS_MAP[k] || k,
      shortLabel: def?.shortLabel || k,
      chromosomalArm: getChromosomalArm(k),
      rank: idx + 1,
      previousRank: idx + 1,
      rankShift: 0,
      expressionState: isSilenced ? 'SILENCED' : 'HOMEOSTATIC',
      provenWeightPct: wPct,
      appliedWeightPct: wPct,
      baselineWeightPct: bPct,
      deltaVsBaselinePct: Number((wPct - bPct).toFixed(2)),
      preDrawMeanWinRank: 45.5,
      preDrawTop10Hits: 0,
      preDrawAttributionLift: 1.0,
      epistasisStrength: 0,
      kalmanDriftDelta: 0,
      ebCredibility: 0,
      oosProofZ: 0,
      qValue: 1,
      hasEmpiricalProof: false,
      isSilenced,
      rationale: isSilenced
        ? 'Canal neutralisé (aucun plateau Machine sur ce tirage).'
        : 'Équilibre baseline simplexe en attente de séquençage complet.',
    };
  });

  const fp = computeModelDnaFingerprint(drawName || 'DEFAULT', activeWeights);
  const shortHead = ordered
    .slice(0, 5)
    .map((k) => (CANONICAL_ALGO_MAP[k]?.shortLabel || k).slice(0, 4).toUpperCase())
    .join('>');

  return {
    drawName,
    networkId: mapNetworkId(drawName),
    hasMachine,
    sequenceSignature: `SEQ-[${shortHead}]-${fp.slice(0, 8)}`,
    fingerprint: fp,
    computedAt: new Date().toISOString(),
    inoculationMode: 'AUTO_PROOF_GUARD',
    activePresetId: 'AUTO_OOS',
    selectedGeneKeys: [],
    selectedCodonIds: [],
    provenWeights: activeWeights,
    appliedWeights: activeWeights,
    baselineWeights,
    geneNodes,
    epistaticCouplings: [],
    codons: [],
    proofGuard: {
      verdict: 'BASELINE_HELD',
      verdictLabel: 'Baseline Conservée',
      retentionLambda: 0,
      oosMeanHits: 5 / 18,
      oosBrierSkillScore: 0,
      pValue: 1,
      qValueMin: 1,
      wasDamped: false,
      dampingFactor: 1,
      kalmanDriftIndexPct: 0,
      reason:
        pureHistory.length < 5
          ? 'Historique insuffisant pour le séquençage multi-couche.'
          : 'Calibration initiale active.',
    },
    driftSummary: {
      overallDriftPct: 0,
      klDivergence: 0,
      evaluatedDraws: 0,
      meanPreDrawWinnerRank: 45.5,
      top18CaptureRatePct: 20.0,
    },
    armDistribution: buildNeutralArmDistribution(activeWeights),
    historicalDrawsAnalyzed: pureHistory.length,
    isFallbackBaseline: true,
  };
}

/**
 * Inoculation Génique Continue sur le Simplexe L1 (Zéro nombre magique).
 * Projette une sélection de gènes promoteurs, de codons épistasiques ou d'un preset
 * via une modulation log-exponentielle bornée par 1/sqrt(K_active), garantissant
 * le masquage strict de MACHINE_TRANSFER lorsque le tirage n'a pas de machine.
 */
export function applyGenomicInoculation(
  profile: ActiveGenomicProfile,
  options: {
    mode: GenomicInoculationMode;
    presetId?: GenomicPresetId;
    selectedGeneKeys?: AlgoKey[];
    selectedCodonIds?: string[];
  }
): ActiveGenomicProfile {
  const { mode, presetId = 'AUTO_OOS' } = options;
  const hasMachine = profile.hasMachine;
  const hasManualGenes = (options.selectedGeneKeys?.length || 0) > 0;
  const hasManualCodons = (options.selectedCodonIds?.length || 0) > 0;

  if (
    mode === 'AUTO_PROOF_GUARD' ||
    (presetId === 'AUTO_OOS' && !hasManualGenes && !hasManualCodons)
  ) {
    const proven = sanitizeAndNormalizeForDraw(profile.provenWeights, hasMachine);
    const updatedNodes = profile.geneNodes.map((n) => {
      const provenPct = Number(((proven[n.key] || 0) * 100).toFixed(2));
      return {
        ...n,
        appliedWeightPct: provenPct,
        deltaVsBaselinePct: Number((provenPct - n.baselineWeightPct).toFixed(2)),
      };
    });
    const fp = computeModelDnaFingerprint(profile.drawName, proven);
    return {
      ...profile,
      inoculationMode: 'AUTO_PROOF_GUARD',
      activePresetId: 'AUTO_OOS',
      selectedGeneKeys: [],
      selectedCodonIds: [],
      appliedWeights: proven,
      fingerprint: fp,
      geneNodes: updatedNodes,
      armDistribution: buildNeutralArmDistribution(proven),
      proofGuard: {
        ...profile.proofGuard,
        verdict:
          profile.proofGuard.retentionLambda > 0
            ? profile.proofGuard.wasDamped
              ? 'KALMAN_DAMPED'
              : 'VALIDATED_OOS'
            : 'BASELINE_HELD',
        verdictLabel:
          profile.proofGuard.retentionLambda > 0
            ? profile.proofGuard.wasDamped
              ? 'Rééquilibrage Kalman'
              : 'Validé OOS'
            : 'Baseline Conservée',
      },
    };
  }

  const boostedSet = new Set<AlgoKey>(options.selectedGeneKeys || []);
  const selectedCodonIds = options.selectedCodonIds || [];

  const preset = GENOMIC_PRESET_DEFINITIONS.find((p) => p.id === presetId);
  if (preset) {
    preset.genes.forEach((g) => boostedSet.add(g));
  }

  if (selectedCodonIds.length > 0) {
    profile.codons
      .filter((c) => selectedCodonIds.includes(c.id))
      .forEach((c) => c.genes.forEach((g) => boostedSet.add(g)));
  }

  if (!hasMachine) {
    boostedSet.delete(AlgoKey.MACHINE_TRANSFER);
  }
  RETIRED_ALGO_WEIGHT_KEYS.forEach((rk) => boostedSet.delete(rk));

  const eligibleKeys = ALL_ALGO_KEYS.filter(
    (k) =>
      !RETIRED_ALGO_WEIGHT_KEYS.has(k) &&
      (hasMachine || k !== AlgoKey.MACHINE_TRANSFER)
  );
  const kActive = Math.max(1, eligibleKeys.length);

  // Amplitude log-exponentielle dérivée de la dimension active du simplexe : sqrt(kActive) / boostCount
  // Plus un utilisateur sélectionne de gènes cibles, plus l'amplification individuelle se dilue continûment.
  const boostCount = Math.max(1, boostedSet.size);
  const logTiltScale = Math.sqrt(kActive) / (Math.sqrt(kActive) + boostCount);
  const nodeMap = new Map(profile.geneNodes.map((n) => [n.key, n]));

  const tiltedRaw: Record<string, number> = {};
  for (const k of ALL_ALGO_KEYS) {
    if (
      RETIRED_ALGO_WEIGHT_KEYS.has(k) ||
      (k === AlgoKey.MACHINE_TRANSFER && !hasMachine)
    ) {
      tiltedRaw[k] = 0;
      continue;
    }
    const baseW = Math.max(1e-6, Number(profile.provenWeights[k]) || 1 / kActive);
    const node = nodeMap.get(k);
    const credibilityFactor = 0.5 + 0.5 * (node?.ebCredibility ?? 0);
    if (boostedSet.has(k)) {
      tiltedRaw[k] = baseW * Math.exp(logTiltScale * (1.0 + credibilityFactor));
    } else {
      tiltedRaw[k] = baseW * Math.exp(-0.5 * logTiltScale * (boostCount / kActive));
    }
  }

  const appliedWeights = sanitizeAndNormalizeForDraw(
    tiltedRaw as AlgoWeights,
    hasMachine
  );
  const fp = computeModelDnaFingerprint(profile.drawName, appliedWeights);

  const orderedApplied = [...ALL_ALGO_KEYS].sort((a, b) => {
    const diff = (appliedWeights[b] || 0) - (appliedWeights[a] || 0);
    return Math.abs(diff) > 1e-9 ? diff : a.localeCompare(b);
  });
  const headSig = orderedApplied
    .slice(0, 5)
    .map((k) => (CANONICAL_ALGO_MAP[k]?.shortLabel || k).slice(0, 4).toUpperCase())
    .join('>');

  const updatedNodes = profile.geneNodes.map((n) => {
    const appliedPct = Number(((appliedWeights[n.key] || 0) * 100).toFixed(2));
    const isBoosted = boostedSet.has(n.key);
    return {
      ...n,
      appliedWeightPct: appliedPct,
      deltaVsBaselinePct: Number((appliedPct - n.baselineWeightPct).toFixed(2)),
      expressionState: n.isSilenced
        ? 'SILENCED'
        : isBoosted
          ? 'DOMINANT'
          : n.expressionState,
    };
  });

  return {
    ...profile,
    inoculationMode: mode,
    activePresetId: presetId,
    selectedGeneKeys: Array.from(boostedSet),
    selectedCodonIds,
    appliedWeights,
    fingerprint: fp,
    sequenceSignature: `SEQ-[${headSig}]-${fp.slice(0, 8)}`,
    geneNodes: updatedNodes,
    armDistribution: buildNeutralArmDistribution(appliedWeights),
    proofGuard: {
      ...profile.proofGuard,
      verdict: 'MANUAL_INOCULATION',
      verdictLabel: `Inoculation (${boostedSet.size} gène${boostedSet.size > 1 ? 's' : ''})`,
      reason: `Surcharge continue L1 sur ${boostedSet.size} gène(s) sélectionnés tout en conservant les bornes du simplexe.`,
    },
  };
}

export interface DetectGenomicProfileOptions {
  forensicReports?: ForensicReport[];
  windowSize?: number;
  applyWeightsThroughProofGuard?: boolean;
  shouldCancel?: () => boolean;
}

/**
 * Pipeline Unifié Multi-Couche de Détection des Gènes ADN :
 * - Couche A : Attribution pré-tirage réelle (#r/90, Top-10, Lift) via rétro-audit chunké
 * - Couche B : Épistasie K×K (CLR + codons synergiques) & synthèse EpiGenome-SQ
 * - Couche C : Proof-Guard OOS (Walk-Forward + lissage de Kalman continu sur dérive)
 */
export async function detectAndSynthesizeGenomicProfile(
  drawName: string,
  history: DrawResult[],
  currentWeights: AlgoWeights,
  options?: DetectGenomicProfileOptions
): Promise<ActiveGenomicProfile> {
  const pureHistory = purifyHistoryForDraw(drawName, history || []);
  const hasMachine = drawHasMachineNumbers(drawName, pureHistory);
  const baselineWeights = sanitizeAndNormalizeForDraw(getDefaultWeights(), hasMachine);
  const startWeights = sanitizeAndNormalizeForDraw(currentWeights, hasMachine);

  if (pureHistory.length < 5) {
    return buildBaselineGenomicProfile(drawName, pureHistory, startWeights);
  }

  const auditWindow = Math.min(
    options?.windowSize ?? 18,
    Math.max(2, pureHistory.length - 1)
  );

  // 1. Couche A & Drift + Lignée ADN en parallèle (non-bloquant)
  const [multiDrawSummary, dnaDriftReport, dnaLineage, localForensics] =
    await Promise.all([
      computeMultiDrawWinningDnaSummaryAsync(
        drawName,
        pureHistory,
        startWeights,
        auditWindow,
        options?.shouldCancel
      ),
      calculateDnaPerformanceDrift(drawName, pureHistory, startWeights).catch(
        () => null
      ),
      getModelDnaHistory(drawName, 30).catch(() => []),
      options?.forensicReports
        ? Promise.resolve(options.forensicReports)
        : import('../postPredictionAnalysisService')
            .then((m) => m.getLocalForensicReports())
            .catch(() => [] as ForensicReport[]),
    ]);

  if (options?.shouldCancel?.()) {
    return buildBaselineGenomicProfile(drawName, pureHistory, startWeights);
  }

  // 2. Couche B : Séquençage épistasique CLR + codons + rétrécissement Empirical-Bayes
  let synthesis: DnaGeneSynthesisResult;
  if (options?.applyWeightsThroughProofGuard) {
    synthesis = await runUnifiedDnaGeneSequencer(
      drawName,
      pureHistory,
      startWeights,
      {
        forensicReports: localForensics,
        applyWeights: true,
      }
    );
  } else {
    synthesis = await synthesizeDnaGeneSequenceAndWeightsAsync({
      drawName,
      history: pureHistory,
      currentWeights: startWeights,
      forensicReports: localForensics,
      dnaDriftReport,
      dnaLineage,
    });
  }

  if (options?.shouldCancel?.()) {
    return buildBaselineGenomicProfile(drawName, pureHistory, startWeights);
  }

  // 3. Couche C : Lissage de Kalman continu sur la dérive + calibration Proof-Guard OOS
  const bounds = calculateStatisticalBounds(pureHistory);
  const wfWindow = Math.min(15, Math.max(5, pureHistory.length - 5));
  const wfCalib = computeWalkForwardCalibrationHpc(
    drawName,
    wfWindow,
    pureHistory
  );
  const skillEstimate = deriveSkillShrinkage(wfCalib);

  const kalmanResult = updateWeightsWithKalmanFilter({
    drawName,
    measuredWeights: synthesis.optimizedWeights,
    history: pureHistory,
    predictionError: dnaDriftReport?.brierScore,
    empiricalVariance: bounds.variance,
  });

  // Mélange continu régularisé par la précision a posteriori de Kalman et l'évidence OOS λ
  const kalmanClean = sanitizeAndNormalizeForDraw(
    kalmanResult.updatedWeights,
    hasMachine
  );

  const eligibleGeneCount = ALL_ALGO_KEYS.filter(
    (k) =>
      !RETIRED_ALGO_WEIGHT_KEYS.has(k) &&
      (hasMachine || k !== AlgoKey.MACHINE_TRANSFER)
  ).length;
  const kEff = Math.max(1, eligibleGeneCount);
  const meanKalmanVar = Math.max(1e-9, kalmanResult.traceCovariance / kEff);
  const kalmanPrecision = 1.0 / (1.0 + kEff * kEff * meanKalmanVar);
  const lambdaRetention = skillEstimate.shrinkage;
  const epiPrecision = (1.0 / Math.sqrt(kEff)) + lambdaRetention;
  const wKalman = kalmanPrecision / Math.max(1e-9, kalmanPrecision + epiPrecision);
  const wEpi = 1.0 - wKalman;

  const nObs = Math.max(1, multiDrawSummary.evaluatedDrawsCount);
  const retroConfidence = nObs / (nObs + T0_CYCLE);
  const stepAlpha = Math.max(
    0.0,
    Math.min(1.0, retroConfidence * (lambdaRetention + (1.0 - lambdaRetention) / Math.sqrt(kEff)))
  );

  const blendedRaw: Record<string, number> = {};
  for (const k of ALL_ALGO_KEYS) {
    if (
      RETIRED_ALGO_WEIGHT_KEYS.has(k) ||
      (k === AlgoKey.MACHINE_TRANSFER && !hasMachine)
    ) {
      blendedRaw[k] = 0;
      continue;
    }
    const baseW = Number(startWeights[k]) || 0;
    const kalmanW = Number(kalmanClean[k]) || baseW;
    const epiW = Number(synthesis.optimizedWeights[k]) || kalmanW;
    const blendTarget = wKalman * kalmanW + wEpi * epiW;
    blendedRaw[k] = baseW * (1.0 - stepAlpha) + blendTarget * stepAlpha;
  }

  const provenWeights = sanitizeAndNormalizeForDraw(
    blendedRaw as AlgoWeights,
    hasMachine
  );

  // Indexations croisées Couche A / Couche B / Couche C
  const auditStatsByKey = new Map(
    multiDrawSummary.algoStats.map((s) => [s.algoKey, s])
  );
  const driftBreakdownByKey = new Map(
    (dnaDriftReport?.algorithmDriftBreakdown || []).map((d) => [d.algoKey, d])
  );
  const proofMap = evaluateAlgoEmpiricalProof(drawName, pureHistory);

  // Estimation par-canal du rang pré-tirage attendu (espérance exacte Mann-Whitney 1 + 89·(1 - AUC) régularisée)
  const channelWinRankMap: Record<string, number> = {};
  for (const k of ALL_ALGO_KEYS) {
    const proof = proofMap[k];
    const stat = auditStatsByKey.get(k);
    const auc = Number.isFinite(proof?.aucMean) ? Math.max(0, Math.min(1, proof!.aucMean!)) : 0.5;
    const aucExpectedRank = 1.0 + 89.0 * (1.0 - auc);
    const liftRatio = Math.max(0.25, stat?.liftRatio ?? 1.0);
    const liftAdjustedRank = Math.max(
      1.0,
      Math.min(90.0, multiDrawSummary.meanPreDrawRank * Math.exp(-0.5 * Math.log(liftRatio)))
    );
    const conf = Math.max(0, Math.min(1, proof?.confidence ?? 0));
    channelWinRankMap[k] = conf * aucExpectedRank + (1.0 - conf) * liftAdjustedRank;
  }

  const qValues = synthesis.geneSequence.map((g) => g.qValue);
  const qValueMin = qValues.length > 0 ? Math.min(...qValues) : 1.0;

  const geneNodes: MultiLayerGeneDetection[] = synthesis.geneSequence.map(
    (node: DnaGeneNode) => {
      const stat = auditStatsByKey.get(node.key);
      const driftItem = driftBreakdownByKey.get(node.key);
      const proof = proofMap[node.key];
      const ebCred = computeEmpiricalBayesProofCredibility(proof);
      const provenPct = Number(((provenWeights[node.key] || 0) * 100).toFixed(2));
      const basePct = Number(((baselineWeights[node.key] || 0) * 100).toFixed(2));
      const kalmanDelta = Number(
        (((kalmanClean[node.key] || 0) - (startWeights[node.key] || 0)) * 100).toFixed(2)
      );
      const isSilenced =
        node.expressionState === 'SILENCED' ||
        (node.key === AlgoKey.MACHINE_TRANSFER && !hasMachine);

      return {
        key: node.key,
        label: CANONICAL_LABELS_MAP[node.key] || node.label,
        shortLabel: CANONICAL_ALGO_MAP[node.key]?.shortLabel || node.label,
        chromosomalArm: node.chromosomalArm,
        rank: node.rank,
        previousRank: node.previousRank,
        rankShift: node.rankShift,
        expressionState: isSilenced ? 'SILENCED' : node.expressionState,
        provenWeightPct: provenPct,
        appliedWeightPct: provenPct,
        baselineWeightPct: basePct,
        deltaVsBaselinePct: Number((provenPct - basePct).toFixed(2)),
        preDrawMeanWinRank: Number(
          (channelWinRankMap[node.key] ?? multiDrawSummary.meanPreDrawRank).toFixed(1)
        ),
        preDrawTop10Hits: stat?.dominanceCount ?? 0,
        preDrawAttributionLift: stat?.liftRatio ?? 1.0,
        epistasisStrength: node.epistaticSynergy,
        kalmanDriftDelta: driftItem
          ? Number((driftItem.driftDelta * 100).toFixed(2))
          : kalmanDelta,
        ebCredibility: ebCred,
        oosProofZ: node.proofZScore,
        qValue: node.qValue,
        hasEmpiricalProof: node.hasEmpiricalProof,
        isSilenced,
        rationale: node.rationale,
      };
    }
  );

  // Verdict Proof-Guard OOS
  const bss = skillEstimate.pointEstimate;
  const oosPValue =
    synthesis.walkForwardResult?.permutationTest.pValueOneSidedPositive ??
    deterministicErfc(
      Math.max(0, bss * Math.sqrt(Math.max(1, wfCalib.evaluatedWindows)))
    ) / 2;

  let verdict: ProofGuardStatusSummary['verdict'] = 'BASELINE_HELD';
  let verdictLabel = 'Baseline Conservée';
  if (synthesis.sequenceMetrics.wasDamped) {
    verdict = 'KALMAN_DAMPED';
    verdictLabel = 'Rééquilibrage Kalman';
  } else if (lambdaRetention > 0.05 || bss > 0) {
    verdict = 'VALIDATED_OOS';
    verdictLabel = 'Validé OOS';
  }

  const fp = computeModelDnaFingerprint(drawName, provenWeights);
  const armDist = buildNeutralArmDistribution(provenWeights);
  geneNodes.forEach((n) => {
    const arm = n.chromosomalArm;
    const prevMean = armDist[arm].meanSignal;
    armDist[arm].meanSignal = Number(
      (prevMean + n.preDrawAttributionLift / Math.max(1, armDist[arm].geneCount)).toFixed(3)
    );
  });

  return {
    drawName,
    networkId: mapNetworkId(drawName),
    hasMachine,
    sequenceSignature: synthesis.sequenceMetrics.sequenceSignature,
    fingerprint: fp,
    computedAt: new Date().toISOString(),
    inoculationMode: 'AUTO_PROOF_GUARD',
    activePresetId: 'AUTO_OOS',
    selectedGeneKeys: [],
    selectedCodonIds: [],
    provenWeights,
    appliedWeights: provenWeights,
    baselineWeights,
    geneNodes,
    epistaticCouplings: synthesis.epistaticCouplings,
    codons: synthesis.codons,
    proofGuard: {
      verdict,
      verdictLabel,
      retentionLambda: Number(lambdaRetention.toFixed(4)),
      oosMeanHits: Number((wfCalib.meanHits ?? 5 / 18).toFixed(3)),
      oosBrierSkillScore: Number(bss.toFixed(4)),
      pValue: Number(Math.max(0, Math.min(1, oosPValue)).toFixed(4)),
      qValueMin: Number(qValueMin.toFixed(4)),
      wasDamped: synthesis.sequenceMetrics.wasDamped,
      dampingFactor: synthesis.sequenceMetrics.dampingFactor,
      kalmanDriftIndexPct: Number(
        (dnaDriftReport?.overallDriftPercentage ?? 0).toFixed(1)
      ),
      reason: synthesis.applicationBlockedReason
        ? synthesis.applicationBlockedReason
        : verdict === 'VALIDATED_OOS'
          ? `Rétention OOS λ=${lambdaRetention.toFixed(3)} · Captures Top-18=${multiDrawSummary.top18CaptureRatePct.toFixed(1)}%.`
          : `Régularisation Kalman continue (BSS=${bss.toFixed(4)}, dérive=${(dnaDriftReport?.overallDriftPercentage ?? 0).toFixed(1)}%).`,
    },
    driftSummary: {
      overallDriftPct: Number(
        (dnaDriftReport?.overallDriftPercentage ?? 0).toFixed(1)
      ),
      klDivergence: Number((dnaDriftReport?.klDivergence ?? 0).toFixed(3)),
      evaluatedDraws: multiDrawSummary.evaluatedDrawsCount,
      meanPreDrawWinnerRank: multiDrawSummary.meanPreDrawRank,
      top18CaptureRatePct: multiDrawSummary.top18CaptureRatePct,
    },
    armDistribution: armDist,
    historicalDrawsAnalyzed: pureHistory.length,
    isFallbackBaseline: false,
  };
}

import { AlgoWeights, DrawResult } from '../../types';
import { AlgoKey } from '../../shared/prediction.types';
import { normalizeWeights, getDefaultWeights, getAlgoWeights, saveAlgoWeights } from './weightsManager';
import {
  recordModelDnaVersion,
  ModelDnaOrigin,
  ModelDnaRecord,
  ModelDnaSequenceProfile,
  extractSpecializations,
  extractOrderedGenesFromWeights,
  computeModelDnaFingerprint,
} from './modelDnaKnowledgeBase';
import { computeDrawCriticalThreshold } from './dnaAuditService';
import { updateWeightsWithKalmanFilter } from './kalmanWeightsFilter';
import { logger } from '../../utils/logger';
import { drawHasMachineNumbers } from '../../constants';
import { parseStrictTimestampMs } from '../../utils/dateUtils';

export interface OptimizationRequest {
  drawName: string;
  weights: AlgoWeights;
  origin: ModelDnaOrigin;
  version?: string;
  timestamp?: string;
  history?: DrawResult[];
  useKalmanSmoothing?: boolean;
  performance?: {
    score?: number;
    relativeGain?: number;
    brierScore?: number;
    rmse?: number;
    topologicalLoss?: number;
    hitRate?: number;
  };
  regimeContext?: {
    regime: string;
    hurst?: number;
    entropy?: number;
  };
  causalAuditTrail?: string[];
  sequenceProfile?: ModelDnaSequenceProfile;
  reason?: string;
  allowCriticalDrift?: boolean;
  isRetroactive?: boolean;
  skipLiveWeightsUpdate?: boolean;
  walkForwardVerdict?: ModelDnaRecord['walkForwardVerdict'];
}

export interface OptimizationResponse {
  success: boolean;
  drawName: string;
  appliedWeights: AlgoWeights;
  dnaRecord: ModelDnaRecord;
  driftDelta: number;
  criticalThreshold: number;
  isCriticalDrift: boolean;
  wasDamped: boolean;
  dampingFactor: number;
  fingerprint: string;
  message: string;
}

/**
 * Calcule l'écart maximum (Z-drift) entre deux configurations de poids.
 */
export function calculateWeightDriftMetrics(
  currentWeights: AlgoWeights,
  targetWeights: AlgoWeights
): { maxDelta: number } {
  let maxDelta = 0;

  const allKeys = Array.from(
    new Set([...Object.keys(currentWeights), ...Object.keys(targetWeights)])
  ) as AlgoKey[];

  for (const key of allKeys) {
    const cur = (currentWeights as any)[key] ?? 0;
    const tgt = (targetWeights as any)[key] ?? 0;
    const diff = Math.abs(tgt - cur);
    if (diff > maxDelta) maxDelta = diff;
  }

  return { maxDelta };
}

/**
 * PASSERELLE D'OPTIMISATION CENTRALISÉE (Unified Optimization Gateway)
 * 
 * Garantit que TOUTE modification des poids algorithmiques (training, bayésien,
 * neuro-darwinisme, autopsie fermée ou tuning expert) :
 * 1. Est normalisée continûment.
 * 2. Vérifie et régule le seuil critique de dérive (tau) pour préserver la stabilité du gradient.
 * 3. Enregistre une version horodatée et signée dans la base de connaissances ADN (modelDnaKnowledgeBase).
 * 4. Propage instantanément la nouvelle signature aux composants, au store Nexus et aux moniteurs de surveillance.
 */
export async function applyOptimizedWeights(
  request: OptimizationRequest
): Promise<OptimizationResponse> {
  const {
    drawName,
    weights: rawTargetWeights,
    origin,
    history = [],
    performance = {},
    regimeContext,
    causalAuditTrail = [],
    reason,
    allowCriticalDrift = false,
  } = request;

  const hasMachine = drawHasMachineNumbers(drawName, history);

  // 1. Normalisation continue des poids cibles (exclusion automatique Transfert Machine si tirage sans machine)
  const sanitizedTargetRaw: AlgoWeights = { ...rawTargetWeights };
  if (!hasMachine) {
    sanitizedTargetRaw[AlgoKey.MACHINE_TRANSFER] = 0;
  }
  const targetNormalized = normalizeWeights(sanitizedTargetRaw);

  // 2. Récupération des poids courants
  const currentWeights = await getAlgoWeights(drawName);
  const sanitizedCurrentRaw: AlgoWeights = { ...currentWeights };
  if (!hasMachine) {
    sanitizedCurrentRaw[AlgoKey.MACHINE_TRANSFER] = 0;
  }
  const normalizedCurrent = normalizeWeights(sanitizedCurrentRaw);

  // 3. Calcul du seuil critique statistique continu (Zéro nombre magique)
  const algoCount = Object.keys(targetNormalized).length;
  const {
    criticalThreshold,
    entropy: entropyVal,
    variance: varianceVal,
  } = computeDrawCriticalThreshold(history, algoCount, regimeContext?.hurst);

  // 4.a Lissage Kalman Adaptatif AVANT la garde de dérive critique (garantit que le filtre ne viole jamais le seuil critique)
  let candidateWeights: AlgoWeights = targetNormalized;
  if (request.useKalmanSmoothing) {
    const kalmanRes = updateWeightsWithKalmanFilter({
      drawName,
      measuredWeights: candidateWeights,
      history,
      predictionError: performance.brierScore ?? performance.topologicalLoss,
      empiricalVariance: varianceVal,
    });
    const kSanitized = { ...kalmanRes.updatedWeights };
    if (!hasMachine) kSanitized[AlgoKey.MACHINE_TRANSFER] = 0;
    candidateWeights = normalizeWeights(kSanitized);
  }

  // 4.b Régulation par amortissement continu si dérive critique non explicitement autorisée
  const { maxDelta } = calculateWeightDriftMetrics(normalizedCurrent, candidateWeights);
  const isCriticalDrift = maxDelta > criticalThreshold;

  let appliedWeights: AlgoWeights = candidateWeights;
  let wasDamped = false;
  let dampingFactor = 1.0;

  if (isCriticalDrift && !allowCriticalDrift) {
    // Facteur d'amortissement continu différentiable
    dampingFactor = criticalThreshold / Math.max(criticalThreshold, maxDelta);
    wasDamped = true;

    const dampedRecord: Record<string, number> = {};
    const allKeys = Object.keys(candidateWeights) as AlgoKey[];
    for (const key of allKeys) {
      if (key === AlgoKey.MACHINE_TRANSFER && !hasMachine) {
        dampedRecord[key] = 0;
        continue;
      }
      const cur = (normalizedCurrent as any)[key] ?? 0;
      const tgt = (candidateWeights as any)[key] ?? 0;
      dampedRecord[key] = cur + dampingFactor * (tgt - cur);
    }
    appliedWeights = normalizeWeights(dampedRecord as AlgoWeights);
  } else if (!hasMachine && appliedWeights[AlgoKey.MACHINE_TRANSFER] !== 0) {
    appliedWeights = normalizeWeights({ ...appliedWeights, [AlgoKey.MACHINE_TRANSFER]: 0 });
  }

  // 5. Persistance atomique (Poids + Base de connaissances ADN) avec restauration transactionnelle en cas d'erreur
  const timestamp = new Date().toISOString();
  const finalTimestamp = (request as any).targetDrawDate || timestamp;
  const calculatedPerformance = {
    score: performance.score,
    relativeGain: performance.relativeGain,
    brierScore: performance.brierScore,
    rmse: performance.rmse,
    topologicalLoss: performance.topologicalLoss,
    hitRate: performance.hitRate,
  };

  const fullAuditTrail = [
    ...(causalAuditTrail || []),
    reason ? `[Raison] ${reason}` : '',
    wasDamped
      ? `[Amortissement Dérive Critique] Delta=${(maxDelta * 100).toFixed(2)}% > Seuil=${(criticalThreshold * 100).toFixed(2)}% | Facteur=${dampingFactor.toFixed(3)}`
      : `[Application Directe] Delta=${(maxDelta * 100).toFixed(2)}% <= Seuil=${(criticalThreshold * 100).toFixed(2)}%`,
  ].filter(Boolean);

  const isRetroactive = Boolean(request.isRetroactive || request.skipLiveWeightsUpdate);

  // RÈGLE D'OR AUDIT : Une autopsie rétroactive (as-of / antidatée) ne doit JAMAIS écraser les poids de production en vigueur !
  if (!isRetroactive) {
    await saveAlgoWeights(drawName, appliedWeights);
  }

  const effectiveSequenceProfile: ModelDnaSequenceProfile | undefined = request.sequenceProfile
    ? !wasDamped && !request.useKalmanSmoothing
      ? request.sequenceProfile
      : {
          ...request.sequenceProfile,
          orderedGenes: extractOrderedGenesFromWeights(appliedWeights),
          sequenceSignature: '',
        }
    : undefined;

  let dnaRecord: ModelDnaRecord;
  try {
    dnaRecord = await recordModelDnaVersion({
      drawName,
      version: request.version,
      origin,
      weights: appliedWeights,
      timestamp: finalTimestamp,
      dataCutoff: request.history
        ?.filter((draw) => parseStrictTimestampMs(draw.date) !== null)
        .sort((a, b) =>
          (parseStrictTimestampMs(b.date) ?? 0) - (parseStrictTimestampMs(a.date) ?? 0)
        )[0]?.date,
      sequenceProfile: effectiveSequenceProfile,
      performance: calculatedPerformance,
      regimeContext: regimeContext
        ? {
            regime: regimeContext.regime,
            hurst: regimeContext.hurst ?? 0.5,
            entropy: regimeContext.entropy ?? entropyVal,
          }
        : undefined,
      causalAuditTrail: fullAuditTrail,
      walkForwardVerdict: request.walkForwardVerdict,
    });
  } catch (dnaErr) {
    // Rollback atomique des poids en cas d'échec de l'archivage ADN (seulement si poids actifs modifiés)
    if (!isRetroactive) {
      await saveAlgoWeights(drawName, normalizedCurrent).catch(() => {});
    }
    throw dnaErr;
  }

  // 6. Déclenchement des événements réactifs universels (sans couplage direct au store)
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('OPTIMIZED_WEIGHTS_APPLIED', {
        detail: {
          drawName,
          appliedWeights,
          dnaRecord,
          origin,
          wasDamped,
          dampingFactor,
        },
      })
    );
  }

  return {
    success: true,
    drawName,
    appliedWeights,
    dnaRecord,
    driftDelta: maxDelta,
    criticalThreshold,
    isCriticalDrift,
    wasDamped,
    dampingFactor,
    fingerprint: dnaRecord.dnaFingerprint,
    message: wasDamped
      ? `Poids appliqués avec amortissement continu de sécurité (Δ=${(maxDelta * 100).toFixed(1)}% > ${(criticalThreshold * 100).toFixed(1)}%)`
      : `Poids optimisés appliqués avec succès (Empreinte ADN : ${dnaRecord.dnaFingerprint})`,
  };
}

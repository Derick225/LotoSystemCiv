import type { AppliedInferenceConfig, PredictionSourceModule } from "../../types";
import type { PredictionStrategy } from "../../shared/prediction.types";

/**
 * Quota d'outsiders unifié :
 * - `null` : mode Auto (thermodynamique adaptatif via computeAdaptiveOutsiderQuota)
 * - entier ∈ [0, 5] : quota forcé explicite
 */
export type ForcedOutsiderQuota = number | null;

export type StrategicPosture = "auto" | "balance" | "safe" | "growth";

export interface UnifiedEngineInferenceConfig {
  temporalDepth: number;
  isForensicOptimized: boolean;
  useSpatioTemporalHawkes: boolean;
  adversarialMode: boolean;
  forcedOutsiderCount: ForcedOutsiderQuota;
  useCloudEngine: boolean;
}

export const DEFAULT_UNIFIED_ENGINE_CONFIG: UnifiedEngineInferenceConfig = {
  temporalDepth: 100,
  isForensicOptimized: false,
  useSpatioTemporalHawkes: false,
  adversarialMode: false,
  forcedOutsiderCount: 1,
  useCloudEngine: false,
};

export const PREDICTION_SOURCE_LABELS: Record<PredictionSourceModule, string> = {
  nexus_auto: "Moteur Nexus (Auto)",
  oracle_base: "Oracle Base",
  ia_hybride: "IA Hybride HPC",
  meta_platinum: "Méta-Analyste Platinum",
  orchestration: "Orchestration Harmonique",
  combinations: "Architecte Combinatoire",
  clustering: "Profils & Clustering",
  decision_forest: "Arbres de Décision & Forêts",
  pattern_discovery: "Motifs Répétitifs (Multi-Cycles)",
  neural: "Architecture Neuronale",
  what_if: "Simulateur What-If",
  scenario_adopted: "Scénario Adopté",
  manual: "Saisie Manuelle",
};

export const normalizeForcedOutsiderCount = (
  value: number | null | undefined,
): ForcedOutsiderQuota => {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(0, Math.min(5, Math.round(value)));
};

export const toEngineOutsiderQuota = (
  value: number | null | undefined,
): number | undefined => {
  const normalized = normalizeForcedOutsiderCount(value);
  return normalized === null ? undefined : normalized;
};

export const postureToForcedOutsiderCount = (
  posture: StrategicPosture,
): ForcedOutsiderQuota => {
  if (posture === "auto") return null;
  if (posture === "safe") return 0;
  if (posture === "growth") return 2;
  return 1;
};

export const formatForcedOutsiderLabel = (
  count: number | null | undefined,
): string => {
  const normalized = normalizeForcedOutsiderCount(count);
  if (normalized === null) return "Auto (thermodynamique)";
  return `${normalized} outsider${normalized > 1 ? "s" : ""} forcé${normalized > 1 ? "s" : ""}`;
};

export const resolveUnifiedEngineConfig = (
  overrides?: Partial<UnifiedEngineInferenceConfig>,
  fallback?: Partial<UnifiedEngineInferenceConfig>,
): UnifiedEngineInferenceConfig => {
  const base = fallback ?? DEFAULT_UNIFIED_ENGINE_CONFIG;
  const rawDepth = overrides?.temporalDepth ?? base.temporalDepth ?? DEFAULT_UNIFIED_ENGINE_CONFIG.temporalDepth;
  const temporalDepth =
    typeof rawDepth === "number" && Number.isFinite(rawDepth)
      ? Math.max(5, Math.round(rawDepth))
      : DEFAULT_UNIFIED_ENGINE_CONFIG.temporalDepth;

  const rawOutsider =
    overrides && "forcedOutsiderCount" in overrides
      ? overrides.forcedOutsiderCount
      : base.forcedOutsiderCount;

  return {
    temporalDepth,
    isForensicOptimized: Boolean(
      overrides?.isForensicOptimized ?? base.isForensicOptimized ?? false,
    ),
    useSpatioTemporalHawkes: Boolean(
      overrides?.useSpatioTemporalHawkes ?? base.useSpatioTemporalHawkes ?? false,
    ),
    adversarialMode: Boolean(
      overrides?.adversarialMode ?? base.adversarialMode ?? false,
    ),
    forcedOutsiderCount: normalizeForcedOutsiderCount(rawOutsider),
    useCloudEngine: Boolean(
      overrides?.useCloudEngine ?? base.useCloudEngine ?? false,
    ),
  };
};

export const buildAppliedInferenceConfig = (params: {
  temporalDepth: number;
  isForensicOptimized: boolean;
  useSpatioTemporalHawkes: boolean;
  adversarialMode: boolean;
  forcedOutsiderCount?: number | null;
  useCloudEngine?: boolean;
  skipTraining?: boolean;
  predictionStrategy?: PredictionStrategy;
}): AppliedInferenceConfig => ({
  temporalDepth: params.temporalDepth,
  isForensicOptimized: Boolean(params.isForensicOptimized),
  useSpatioTemporalHawkes: Boolean(params.useSpatioTemporalHawkes),
  adversarialMode: Boolean(params.adversarialMode),
  forcedOutsiderCount: normalizeForcedOutsiderCount(params.forcedOutsiderCount),
  useCloudEngine: Boolean(params.useCloudEngine),
  ...(params.skipTraining !== undefined ? { skipTraining: Boolean(params.skipTraining) } : {}),
  ...(params.predictionStrategy ? { predictionStrategy: params.predictionStrategy } : {}),
});

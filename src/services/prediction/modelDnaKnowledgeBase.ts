import { AlgoWeights } from '../../types';
import { AlgoKey } from '../../shared/prediction.types';
import { getDefaultWeights, normalizeWeights } from './weightsManager';
import { getDeterministicUUID } from '../../utils/mathUtils';
import { resolveCanonicalOfficialDrawName } from '../../constants';

export type ModelDnaOrigin =
  | 'INITIAL'
  | 'SGD_CYBERNETIC'
  | 'FORENSIC_AUTOPSY'
  | 'GENETIC_EVOLUTION'
  | 'HYPERPARAM_TUNER'
  | 'MANUAL_CALIBRATION'
  | 'EXPERT_BIASES';

export interface AlgorithmicSpecialization {
  algoKey: AlgoKey | string;
  weight: number;
  deltaFromCanonical: number;
  dominanceRank: number;
  impactScore: number;
}

export interface ModelDnaCodonSummary {
  id: string;
  genes: AlgoKey[];
  cohesionScore: number;
  synergyLift: number;
}

export interface ModelDnaSequenceProfile {
  sequenceSignature: string;
  orderedGenes: AlgoKey[];
  kendallTauShiftFromPrevious: number;
  epistaticCoherenceScore?: number;
  topCodons?: ModelDnaCodonSummary[];
}

export interface ModelDnaRecord {
  id: string;
  drawName: string;
  version: string;
  timestamp: string;
  dataCutoff?: string;
  origin: ModelDnaOrigin;
  weights: AlgoWeights;
  dnaFingerprint: string;
  sequenceProfile?: ModelDnaSequenceProfile;
  performance: {
    // Absent lorsqu'aucune mesure de performance réelle n'existe pour cette version :
    // une sauvegarde de poids manuelle n'est pas une performance mesurée.
    score?: number;
    relativeGain?: number;
    brierScore?: number;
    rmse?: number;
    topologicalLoss?: number;
    hitRate?: number;
  };
  regimeContext?: {
    regime: string;
    hurst: number;
    entropy: number;
  };
  specializations: AlgorithmicSpecialization[];
  causalAuditTrail: string[];
  walkForwardVerdict?:
    | 'OUTPERFORMS_BASELINE'
    | 'PARITY_WITH_BASELINE'
    | 'UNDERPERFORMS_BASELINE'
    | 'INSUFFICIENT_DATA';
}

export interface ModelEvolutionLineage {
  drawName: string;
  totalGenerations: number;
  latestVersion: string;
  latestSequenceSignature: string | null;
  meanKendallTauShift: number | null;
  sequenceStabilityIndex: number | null;
  firstRecordedAt: string;
  lastUpdatedAt: string;
  overallScoreProgression: {
    timestamp: string;
    // score/relativeGain absents (trou dans la courbe, "n/d") quand la version
    // n'a jamais été mesurée par un backtest.
    score?: number;
    relativeGain?: number;
    origin: ModelDnaOrigin;
  }[];
  // Gain global mesuré uniquement entre versions réellement scorées ; null (n/d) sinon.
  overallGainPct: number | null;
  // 0-100%, calculé de façon continue via la variance des poids dans le temps.
  // null lorsqu'aucune génération n'est archivée : aucune mesure de stabilité n'existe.
  stabilityIndex: number | null;
  dominantAlgorithmsOverTime: {
    algoKey: string;
    averageWeight: number;
    peakWeight: number;
    driftFrequency: number;
  }[];
  history: ModelDnaRecord[];
}

/**
 * Calcule l'empreinte ADN cryptographique/statistique déterministe d'une configuration de modèle
 */
export const computeModelDnaFingerprint = (drawName: string, weights: AlgoWeights): string => {
  const sortedEntries = Object.entries(weights).sort(([k1], [k2]) => k1.localeCompare(k2));
  // L'empreinte identifie une configuration ADN (tirage + poids normalisés) : le timestamp
  // en est volontairement exclu pour que le dédoublonnage sur empreinte soit effectif —
  // une même configuration réenregistrée remplace sa version précédente au lieu de la dupliquer.
  const rawStr = `${drawName}::${sortedEntries.map(([k, v]) => `${k}:${(v || 0).toFixed(6)}`).join('|')}`;
  // Empreinte déterministe 64 bits (spéc. 16 hex) : double FNV-1a 32 bits à graines distinctes.
  const fnv1a32 = (str: string, seed: number): number => {
    let h = seed;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  };
  const hi = fnv1a32(rawStr, 0x811c9dc5);
  const lo = fnv1a32(`${rawStr}#64`, 0x01000193);
  return `dna_${hi.toString(16).padStart(8, '0')}${lo.toString(16).padStart(8, '0')}`;
};

/**
 * Analyse et extrait les spécialisations algorithmiques de manière continue
 */
export const extractSpecializations = (weights: AlgoWeights): AlgorithmicSpecialization[] => {
  const canonical = getDefaultWeights();
  const sorted = Object.entries(weights)
    .filter(([_, w]) => typeof w === 'number')
    .sort(([_, a], [__, b]) => b - a);

  return sorted.map(([k, w], index) => {
    const canonVal = (canonical as Record<string, number>)[k] ?? (1.0 / Math.max(1, sorted.length));
    const delta = w - canonVal;
    const impactScore = Math.abs(delta) * (1.0 / (index + 1.0));
    return {
      algoKey: k,
      weight: parseFloat(w.toFixed(5)),
      deltaFromCanonical: parseFloat(delta.toFixed(5)),
      dominanceRank: index + 1,
      impactScore: parseFloat(impactScore.toFixed(5)),
    };
  });
};

export const extractOrderedGenesFromWeights = (weights: AlgoWeights): AlgoKey[] => {
  return Object.entries(weights)
    .filter(([, w]) => typeof w === 'number' && Number.isFinite(w))
    .sort(([kA, wA], [kB, wB]) => (wB as number) - (wA as number) || kA.localeCompare(kB))
    .map(([k]) => k as AlgoKey);
};

export const computeSequenceKendallTauShift = (
  seqA: readonly string[],
  seqB: readonly string[]
): number => {
  const rankB = new Map<string, number>();
  seqB.forEach((g, idx) => {
    if (!rankB.has(g)) rankB.set(g, idx);
  });
  const common = seqA.filter((g) => rankB.has(g));
  const n = common.length;
  if (n < 2) return 0;

  let discordant = 0;
  for (let i = 0; i < n; i++) {
    const rBi = rankB.get(common[i])!;
    for (let j = i + 1; j < n; j++) {
      const rBj = rankB.get(common[j])!;
      if (rBi > rBj) discordant++;
    }
  }
  const totalPairs = (n * (n - 1)) / 2;
  const normalized = Math.max(0, Math.min(1, discordant / totalPairs));
  return parseFloat(normalized.toFixed(4));
};

const buildFallbackSequenceSignature = (
  orderedGenes: readonly string[],
  fingerprint: string
): string => {
  const head = orderedGenes
    .slice(0, 5)
    .map((k) => k.replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase())
    .join('-');
  const cleanFp = fingerprint.replace(/^dna_/, '').slice(0, 10).toUpperCase();
  return `SEQ-[${head || 'EMPTY'}]-${cleanFp}`;
};

const DNA_IN_MEMORY_STORAGE = new Map<string, ModelDnaRecord[]>();
let autoVersionSequence = 0;

/**
 * Enregistre une version dans la base de connaissances ADN du modèle pour le tirage actif.
 * Conforme à la règle d'isolation absolue des tirages (TIRAGE ISOLATION RULE).
 */
export const recordModelDnaVersion = async (
  entry: Omit<ModelDnaRecord, 'id' | 'timestamp' | 'dnaFingerprint' | 'specializations' | 'version'> & {
    timestamp?: string;
    version?: string;
  }
): Promise<ModelDnaRecord> => {
  const canonicalDraw = resolveCanonicalOfficialDrawName(entry.drawName) ?? entry.drawName;
  const drawName = canonicalDraw;
  const timestamp = entry.timestamp || new Date().toISOString();
  const normalizedWeights = normalizeWeights(entry.weights);
  const fingerprint = computeModelDnaFingerprint(drawName, normalizedWeights);
  const specializations = extractSpecializations(normalizedWeights);
  const recordId = getDeterministicUUID(`modeldna_${drawName}_${fingerprint}`);
  autoVersionSequence = (autoVersionSequence + 1) % 1000000;
  const versionVal =
    entry.version || `v_${Date.now()}_${String(autoVersionSequence).padStart(4, '0')}`;

  // Lecture préalable pour déterminer le prédécesseur chronologique et le glissement Kendall-Tau
  const hasLocalStorage = typeof window !== 'undefined' && Boolean(window.localStorage);
  let existingSnapshot: ModelDnaRecord[] = [];
  if (hasLocalStorage) {
    try {
      const existingRaw =
        window.localStorage.getItem(`lotopro_model_dna_${drawName}`) ??
        (entry.drawName !== drawName ? window.localStorage.getItem(`lotopro_model_dna_${entry.drawName}`) : null);
      existingSnapshot = existingRaw ? JSON.parse(existingRaw) : [];
      if (!Array.isArray(existingSnapshot)) existingSnapshot = [];
    } catch {
      existingSnapshot = [];
    }
  } else {
    existingSnapshot = DNA_IN_MEMORY_STORAGE.get(drawName) || [];
  }

  const newTsMs = new Date(timestamp || 0).getTime();
  const priorChronological = existingSnapshot
    .filter((r) => r.version !== versionVal && r.id !== recordId)
    .filter((r) => new Date(r.timestamp || 0).getTime() <= newTsMs)
    .sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime())[0];

  const defaultOrderedGenes = extractOrderedGenesFromWeights(normalizedWeights);
  const orderedGenes =
    entry.sequenceProfile?.orderedGenes && entry.sequenceProfile.orderedGenes.length > 0
      ? entry.sequenceProfile.orderedGenes
      : defaultOrderedGenes;
  const priorOrderedGenes = priorChronological
    ? priorChronological.sequenceProfile?.orderedGenes &&
      priorChronological.sequenceProfile.orderedGenes.length > 0
      ? priorChronological.sequenceProfile.orderedGenes
      : extractOrderedGenesFromWeights(priorChronological.weights)
    : null;

  const kendallTauShiftFromPrevious = priorOrderedGenes
    ? computeSequenceKendallTauShift(priorOrderedGenes, orderedGenes)
    : entry.sequenceProfile?.kendallTauShiftFromPrevious ?? 0;

  const sequenceSignature =
    entry.sequenceProfile?.sequenceSignature ||
    buildFallbackSequenceSignature(orderedGenes, fingerprint);

  const sequenceProfile: ModelDnaSequenceProfile = {
    sequenceSignature,
    orderedGenes,
    kendallTauShiftFromPrevious,
    ...(entry.sequenceProfile?.epistaticCoherenceScore !== undefined
      ? { epistaticCoherenceScore: entry.sequenceProfile.epistaticCoherenceScore }
      : {}),
    ...(entry.sequenceProfile?.topCodons && entry.sequenceProfile.topCodons.length > 0
      ? { topCodons: entry.sequenceProfile.topCodons }
      : {}),
  };

  const newRecord: ModelDnaRecord = {
    id: recordId,
    drawName,
    version: versionVal,
    timestamp,
    ...(entry.dataCutoff ? { dataCutoff: entry.dataCutoff } : {}),
    origin: entry.origin,
    weights: normalizedWeights,
    dnaFingerprint: fingerprint,
    sequenceProfile,
    performance: entry.performance,
    regimeContext: entry.regimeContext,
    specializations,
    causalAuditTrail: entry.causalAuditTrail || [],
    ...(entry.walkForwardVerdict ? { walkForwardVerdict: entry.walkForwardVerdict } : {}),
  };

  if (hasLocalStorage) {
    try {
      const storageKey = `lotopro_model_dna_${drawName}`;
      // Dédoublonnage idempotent par version et id (préserve les configurations de poids identiques à des dates distinctes)
      let existingList = existingSnapshot.filter(
        r => r.version !== newRecord.version && r.id !== newRecord.id
      );
      existingList.unshift(newRecord);

      // Tri chronologique rigoureux décroissant (le plus récent en tête) pour garantir la conformité temporelle
      existingList.sort((a, b) => {
        const tA = new Date(a.timestamp || 0).getTime();
        const tB = new Date(b.timestamp || 0).getTime();
        return tB - tA;
      });

      // Limite historique déterministe (garde les 60 derniers points d'évolution)
      if (existingList.length > 60) {
        existingList = existingList.slice(0, 60);
      }

      window.localStorage.setItem(storageKey, JSON.stringify(existingList));

      // Déclenche l'événement pour les composants réactifs
      window.dispatchEvent(
        new CustomEvent('MODEL_DNA_UPDATED', { detail: { drawName, versionId: newRecord.id } })
      );
    } catch (e) {
      console.error('[ModelDnaKnowledgeBase] Erreur lors de la persistance ADN:', e);
    }
  } else {
    // In-memory fallback avec tri chronologique décroissant et dédoublonnage par version
    const existing = DNA_IN_MEMORY_STORAGE.get(drawName) || [];
    const filtered = existing.filter(
      r => r.version !== newRecord.version && r.id !== newRecord.id
    );
    filtered.unshift(newRecord);
    filtered.sort((a, b) => {
      const tA = new Date(a.timestamp || 0).getTime();
      const tB = new Date(b.timestamp || 0).getTime();
      return tB - tA;
    });
    if (filtered.length > 60) filtered.pop();
    DNA_IN_MEMORY_STORAGE.set(drawName, filtered);
  }

  return newRecord;
};

/**
 * Récupère l'historique complet d'évolution des modèles pour un tirage isolé.
 */
export const getModelDnaHistory = async (drawName: string, limit = 50): Promise<ModelDnaRecord[]> => {
  const canonicalDraw = resolveCanonicalOfficialDrawName(drawName) ?? drawName;
  if (typeof window === 'undefined' || !window.localStorage) {
    const list = DNA_IN_MEMORY_STORAGE.get(canonicalDraw) || DNA_IN_MEMORY_STORAGE.get(drawName) || [];
    return list.slice(0, limit);
  }
  try {
    const storageKey = `lotopro_model_dna_${canonicalDraw}`;
    const raw =
      window.localStorage.getItem(storageKey) ??
      (canonicalDraw !== drawName ? window.localStorage.getItem(`lotopro_model_dna_${drawName}`) : null);
    if (!raw) return (DNA_IN_MEMORY_STORAGE.get(canonicalDraw) || DNA_IN_MEMORY_STORAGE.get(drawName) || []).slice(0, limit);
    const list: ModelDnaRecord[] = JSON.parse(raw);
    return Array.isArray(list) ? list.slice(0, limit) : [];
  } catch (e) {
    console.error('[ModelDnaKnowledgeBase] Erreur lors de la lecture:', e);
    return (DNA_IN_MEMORY_STORAGE.get(canonicalDraw) || DNA_IN_MEMORY_STORAGE.get(drawName) || []).slice(0, limit);
  }
};

/**
 * Synthétise la lignée évolutive complète (traçabilité, stabilité, dérive) pour un tirage.
 */
export const getModelEvolutionLineage = async (drawName: string): Promise<ModelEvolutionLineage> => {
  const history = await getModelDnaHistory(drawName, 60);

  if (history.length === 0) {
    return {
      drawName,
      totalGenerations: 0,
      latestVersion: 'v_canonical',
      latestSequenceSignature: null,
      meanKendallTauShift: null,
      sequenceStabilityIndex: null,
      firstRecordedAt: new Date().toISOString(),
      lastUpdatedAt: new Date().toISOString(),
      overallScoreProgression: [],
      overallGainPct: null,
      stabilityIndex: null,
      dominantAlgorithmsOverTime: [],
      history: [],
    };
  }

  const latest = history[0];
  const oldest = history[history.length - 1];

  const progression = history.map(r => ({
    timestamp: r.timestamp,
    score: r.performance.score,
    relativeGain: r.performance.relativeGain,
    origin: r.origin,
  }));

  // Gain global : mesuré uniquement entre versions réellement scorées (n/d sinon).
  // Les versions sans score (sauvegardes manuelles, imports) sont exclues du calcul.
  const scoredHistory = history.filter((r) => typeof r.performance.score === 'number');
  const oldestScored = scoredHistory[scoredHistory.length - 1];
  const newestScored = scoredHistory[0];
  const overallGainPct =
    oldestScored && newestScored && Math.abs(oldestScored.performance.score!) > Number.EPSILON
      ? ((newestScored.performance.score! - oldestScored.performance.score!) / Math.abs(oldestScored.performance.score!)) * 100
      : null;

  // Calcul continu de la stabilité temporelle par dispersion des poids (Zéro nombre magique)
  const algoWeightHistory: Record<string, number[]> = {};
  history.forEach(r => {
    Object.entries(r.weights).forEach(([algo, weight]) => {
      if (!algoWeightHistory[algo]) algoWeightHistory[algo] = [];
      algoWeightHistory[algo].push(weight);
    });
  });

  let totalVarianceSum = 0;
  let trackedAlgosCount = 0;
  const dominantList: ModelEvolutionLineage['dominantAlgorithmsOverTime'] = [];

  Object.entries(algoWeightHistory).forEach(([algo, weights]) => {
    trackedAlgosCount++;
    const avg = weights.reduce((a, b) => a + b, 0) / weights.length;
    const variance = weights.reduce((sum, w) => sum + Math.pow(w - avg, 2), 0) / weights.length;
    totalVarianceSum += variance;
    const peak = Math.max(...weights);
    // Dérive : mouvement de poids dépassant la dispersion propre de l'algorithme
    // (son écart-type historique), et non un seuil fixe arbitraire.
    const driftCount = weights.filter((w, idx) => idx > 0 && Math.abs(w - weights[idx - 1]) > Math.sqrt(variance)).length;

    dominantList.push({
      algoKey: algo,
      averageWeight: parseFloat(avg.toFixed(5)),
      peakWeight: parseFloat(peak.toFixed(5)),
      driftFrequency: parseFloat((driftCount / Math.max(1, weights.length - 1)).toFixed(3)),
    });
  });

  dominantList.sort((a, b) => b.averageWeight - a.averageWeight);

  const meanVariance = trackedAlgosCount > 0 ? totalVarianceSum / trackedAlgosCount : 0;
  const stdDev = Math.sqrt(meanVariance);
  // Stabilité continue : dispersion des poids mesurée en parts uniformes (1/A par algorithme,
  // A = nombre d'algorithmes suivis). Une dérive moyenne d'une part uniforme complète
  // (réaffectation totale de l'influence moyenne d'un algorithme) correspond à e^-1 de stabilité.
  const uniformShare = trackedAlgosCount > 0 ? 1.0 / trackedAlgosCount : 1.0;
  const stabilityIndex = Math.max(0, Math.min(100, Math.round(100.0 * Math.exp(-stdDev / uniformShare))));

  const latestOrderedGenes =
    latest.sequenceProfile?.orderedGenes && latest.sequenceProfile.orderedGenes.length > 0
      ? latest.sequenceProfile.orderedGenes
      : extractOrderedGenesFromWeights(latest.weights);
  const latestSequenceSignature =
    latest.sequenceProfile?.sequenceSignature ??
    buildFallbackSequenceSignature(latestOrderedGenes, latest.dnaFingerprint);

  // Dérive longitudinale des séquences géniques via distance de Kendall-Tau inter-générations
  const sequenceShifts: number[] = [];
  for (let i = 0; i < history.length - 1; i++) {
    const newerRecord = history[i];
    const olderRecord = history[i + 1];
    const newerSeq =
      newerRecord.sequenceProfile?.orderedGenes && newerRecord.sequenceProfile.orderedGenes.length > 0
        ? newerRecord.sequenceProfile.orderedGenes
        : extractOrderedGenesFromWeights(newerRecord.weights);
    const olderSeq =
      olderRecord.sequenceProfile?.orderedGenes && olderRecord.sequenceProfile.orderedGenes.length > 0
        ? olderRecord.sequenceProfile.orderedGenes
        : extractOrderedGenesFromWeights(olderRecord.weights);
    sequenceShifts.push(computeSequenceKendallTauShift(olderSeq, newerSeq));
  }

  const meanKendallTauShift =
    sequenceShifts.length > 0
      ? parseFloat((sequenceShifts.reduce((a, b) => a + b, 0) / sequenceShifts.length).toFixed(4))
      : null;
  const sequenceStabilityIndex =
    meanKendallTauShift !== null
      ? Math.max(0, Math.min(100, Math.round(100.0 * (1.0 - meanKendallTauShift))))
      : null;

  return {
    drawName,
    totalGenerations: history.length,
    latestVersion: latest.version,
    latestSequenceSignature,
    meanKendallTauShift,
    sequenceStabilityIndex,
    firstRecordedAt: oldest.timestamp,
    lastUpdatedAt: latest.timestamp,
    overallScoreProgression: progression,
    overallGainPct: overallGainPct != null ? parseFloat(overallGainPct.toFixed(2)) : null,
    stabilityIndex,
    dominantAlgorithmsOverTime: dominantList.slice(0, 10),
    history,
  };
};

/**
 * Restaure une version spécifique de l'ADN d'un modèle pour un tirage
 */
export const rollbackToModelDnaVersion = async (
  drawName: string,
  recordId: string
): Promise<ModelDnaRecord | null> => {
  const history = await getModelDnaHistory(drawName, 60);
  const target = history.find(r => r.id === recordId);
  if (!target) return null;

  const { applyOptimizedWeights } = await import('./optimizationController');
  const optRes = await applyOptimizedWeights({
    drawName,
    version: target.version,
    origin: target.origin,
    weights: target.weights,
    sequenceProfile: target.sequenceProfile,
    performance: target.performance,
    regimeContext: target.regimeContext,
    allowCriticalDrift: true,
    causalAuditTrail: [
      ...(target.causalAuditTrail || []),
      `Restauration déterministe vers la version ${target.version} (${target.dnaFingerprint})`,
    ],
    reason: `Restauration ADN ${target.version} (${target.dnaFingerprint})`,
  });

  return optRes.dnaRecord;
};

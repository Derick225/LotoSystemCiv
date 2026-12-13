import type { AlgoWeights, Prediction } from '../../types';
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from '../../shared/prediction.types';
import { getScheduledWeekdaysForDraw, toCanonicalIsoDate } from '../drawScheduleExceptionService';
import { resolveCanonicalOfficialDrawName } from '../../config/networks';
import { getDefaultWeights, normalizeWeights } from './weightsManager';
import {
  DOMAIN_SIZE,
  DRAW_PICK_SIZE,
  FORENSIC_MODEL_VERSION,
  LEGACY_GENE_KEY_ALIASES,
  projectScoresToCoherentMarginals,
} from '../../shared/forensicLearningCore';

const GRACE_PERIOD_MS = 15 * 60 * 1000;
const QUANTUM_ROUND = 1_000_000;

export const SYNTHETIC_BREAKDOWN_KEYS = new Set<string>([
  'score',
  'total',
  'calibratedprobability',
  'probability',
  'ensemble',
  'composite',
]);

export const isSyntheticBreakdownKey = (key: string): boolean =>
  SYNTHETIC_BREAKDOWN_KEYS.has(String(key || '').trim().toLowerCase());

export const resolveCanonicalGeneBreakdownKey = (key: string): string => {
  const trimmed = String(key || '').trim();
  const alias = LEGACY_GENE_KEY_ALIASES[trimmed] ?? LEGACY_GENE_KEY_ALIASES[trimmed.toLowerCase()];
  return alias ?? trimmed;
};

const REVERSE_GENE_ALIASES: Record<string, string[]> = Object.entries(LEGACY_GENE_KEY_ALIASES).reduce(
  (acc, [legacyKey, canonicalKey]) => {
    if (!acc[canonicalKey]) acc[canonicalKey] = [];
    acc[canonicalKey].push(legacyKey);
    return acc;
  },
  {} as Record<string, string[]>
);

const readBreakdownGeneValue = (
  row: Record<string, number> | undefined,
  canonicalKey: string
): number => {
  if (!row || typeof row !== 'object') return 0;
  const direct = Number(row[canonicalKey]);
  if (Number.isFinite(direct)) return direct;
  const aliases = REVERSE_GENE_ALIASES[canonicalKey];
  if (aliases) {
    for (const aliasKey of aliases) {
      const aliasVal = Number(row[aliasKey]);
      if (Number.isFinite(aliasVal)) return aliasVal;
    }
  }
  return 0;
};

export interface FrozenBallGeneSnapshot {
  id?: string;
  draw_name: string;
  target_date: string;
  predicted_numbers: number[];
  decision_dna: Record<string, number>;
  gene_keys: string[];
  ball_gene_matrix: number[][]; // 90 lignes (index = boule - 1) × K gènes, normalisés dans [0, 1]
  ball_ensemble_scores: number[]; // 90 scores d'ensemble pré-calibrés dans [0, 1]
  ball_calibrated_probs: number[]; // 90 marginales cohérentes (somme = 5.0)
  pre_draw_hash: string;
  is_frozen: boolean;
  frozen_at: string;
  model_version: string;
  missing_ball_count: number;
}

const round6 = (v: number): number =>
  Number.isFinite(v) ? Math.round(v * QUANTUM_ROUND) / QUANTUM_ROUND : 0;

const isIsoCausallyValidForTs = (isoDate: string, tsMs: number): boolean => {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const endOfUtcDayMs = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    23,
    59,
    59,
    999
  );
  return tsMs <= endOfUtcDayMs;
};

/**
 * Résout la date cible officielle (YYYY-MM-DD) du prochain créneau planifié
 * pour `drawName` à partir de `timestampMs`, afin d'éviter le biais UTC du jour courant
 * et de garantir systématiquement created_at <= (target_date + 1 day UTC).
 */
export const resolveTargetDrawDateIso = (
  drawName: string,
  timestampMs: number = Date.now()
): string => {
  const safeTs = Number.isFinite(timestampMs) ? timestampMs : Date.now();
  const baseDate = new Date(safeTs);
  const utcFallbackIso = new Date(safeTs).toISOString().slice(0, 10);
  const scheduled = getScheduledWeekdaysForDraw(drawName || '');
  if (scheduled.length === 0) {
    const localIso = toCanonicalIsoDate(baseDate);
    return isIsoCausallyValidForTs(localIso, safeTs) ? localIso : utcFallbackIso;
  }

  for (let dayOffset = 0; dayOffset <= 7; dayOffset++) {
    const candidate = new Date(
      baseDate.getFullYear(),
      baseDate.getMonth(),
      baseDate.getDate() + dayOffset
    );
    const slot = scheduled.find((s) => s.dayIndex === candidate.getDay());
    if (!slot) continue;
    const [h, m] = slot.time.split(':').map(Number);
    const slotTs = new Date(
      candidate.getFullYear(),
      candidate.getMonth(),
      candidate.getDate(),
      Number.isFinite(h) ? h : 0,
      Number.isFinite(m) ? m : 0,
      0,
      0
    ).getTime();
    const candidateIso = toCanonicalIsoDate(candidate);
    if (slotTs >= safeTs - GRACE_PERIOD_MS && isIsoCausallyValidForTs(candidateIso, safeTs)) {
      return candidateIso;
    }
  }

  const localIso = toCanonicalIsoDate(baseDate);
  return isIsoCausallyValidForTs(localIso, safeTs) ? localIso : utcFallbackIso;
};

/**
 * SHA-256 déterministe (Web Crypto si disponible, sinon implémentation FIPS 180-4 pure JS).
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const sha256FallbackHex = (input: string): string => {
  const bytes = new TextEncoder().encode(input);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const W = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H)
    .map((w) => w.toString(16).padStart(8, '0'))
    .join('');
};

export const sha256Hex = async (input: string): Promise<string> => {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
      const digest = await globalThis.crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(input)
      );
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Repli déterministe pur JS ci-dessous
  }
  return sha256FallbackHex(input);
};

const canonicalSortJson = (val: unknown): unknown => {
  if (Array.isArray(val)) return val.map(canonicalSortJson);
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(val as Record<string, unknown>).sort()) {
      const v = (val as Record<string, unknown>)[k];
      if (v !== undefined) out[k] = canonicalSortJson(v);
    }
    return out;
  }
  return val;
};

export const computeCanonicalPreDrawHash = async (payload: {
  draw_name: string;
  target_date: string;
  predicted_numbers: number[];
  decision_dna: Record<string, number>;
  gene_keys: string[];
  ball_gene_matrix: number[][];
  ball_ensemble_scores: number[];
  ball_calibrated_probs: number[];
  model_version: string;
}): Promise<string> => {
  const canonical = JSON.stringify(
    canonicalSortJson({
      draw_name: String(payload.draw_name || '').trim().toUpperCase(),
      target_date: String(payload.target_date || '').trim(),
      predicted_numbers: payload.predicted_numbers,
      decision_dna: payload.decision_dna,
      gene_keys: payload.gene_keys,
      ball_gene_matrix: payload.ball_gene_matrix,
      ball_ensemble_scores: payload.ball_ensemble_scores,
      ball_calibrated_probs: payload.ball_calibrated_probs,
      model_version: payload.model_version,
    })
  );
  return sha256Hex(canonical);
};

export const resolveActiveDecisionDna = (
  prediction: Partial<Prediction> | null | undefined,
  fallbackWeights: Record<string, number> | null | undefined,
  hasMachineHistory: boolean
): Record<string, number> => {
  const wfWeights = prediction?.walkForwardCalibration?.channelWeights;
  const source: Record<string, number> =
    wfWeights && Object.keys(wfWeights).length > 0
      ? wfWeights
      : fallbackWeights && Object.keys(fallbackWeights).length > 0
        ? fallbackWeights
        : (getDefaultWeights() as Record<string, number>);

  const cleaned: Record<string, number> = {};
  for (const key of Object.values(AlgoKey)) {
    if (RETIRED_ALGO_WEIGHT_KEYS.has(key)) {
      cleaned[key] = 0;
      continue;
    }
    if (key === AlgoKey.MACHINE_TRANSFER && !hasMachineHistory) {
      cleaned[key] = 0;
      continue;
    }
    const val = Number(source[key] ?? 0);
    cleaned[key] = Number.isFinite(val) && val > 0 ? val : 0;
  }

  for (const [rawKey, rawVal] of Object.entries(source)) {
    const k = resolveCanonicalGeneBreakdownKey(rawKey);
    if (k in cleaned || isSyntheticBreakdownKey(k)) continue;
    if (!hasMachineHistory && k.toLowerCase().includes('machine')) continue;
    const val = Number(rawVal);
    if (Number.isFinite(val) && val > 0) cleaned[k] = val;
  }

  const normalized = normalizeWeights(cleaned as AlgoWeights) as Record<string, number>;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(normalized)) {
    out[k] = round6(v);
  }
  return out;
};

export const extractCanonicalGeneKeys = (
  breakdown: Record<number, Record<string, number>> | undefined,
  decisionDna: Record<string, number>,
  hasMachineHistory: boolean
): string[] => {
  const presentKeys = new Set<string>();
  if (breakdown) {
    for (let ball = 1; ball <= DOMAIN_SIZE; ball++) {
      const row = breakdown[ball];
      if (!row || typeof row !== 'object') continue;
      for (const rawKey of Object.keys(row)) {
        const k = resolveCanonicalGeneBreakdownKey(rawKey);
        if (isSyntheticBreakdownKey(k)) continue;
        if (RETIRED_ALGO_WEIGHT_KEYS.has(k as AlgoKey)) continue;
        if (!hasMachineHistory && k.toLowerCase().includes('machine')) continue;
        presentKeys.add(k);
      }
    }
  }
  for (const rawKey of Object.keys(decisionDna)) {
    const k = resolveCanonicalGeneBreakdownKey(rawKey);
    if (isSyntheticBreakdownKey(k)) continue;
    if (RETIRED_ALGO_WEIGHT_KEYS.has(k as AlgoKey)) continue;
    if (!hasMachineHistory && k.toLowerCase().includes('machine')) continue;
    presentKeys.add(k);
  }

  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const algoKey of Object.values(AlgoKey)) {
    if (presentKeys.has(algoKey)) {
      ordered.push(algoKey);
      seen.add(algoKey);
    }
  }
  const extras = Array.from(presentKeys)
    .filter((k) => !seen.has(k))
    .sort();
  return [...ordered, ...extras];
};

/**
 * Construit et scelle l'instantané pré-tirage complet sur les 90 boules (1..90 × K gènes).
 */
export const buildFrozenBallGeneSnapshot = async (params: {
  id?: string;
  drawName: string;
  prediction: Prediction;
  activeWeights?: Record<string, number>;
  hasMachineHistory?: boolean;
  timestampMs?: number;
  targetDateIso?: string;
  modelVersion?: string;
}): Promise<FrozenBallGeneSnapshot> => {
  const {
    id,
    drawName,
    prediction,
    activeWeights,
    hasMachineHistory = true,
    timestampMs = prediction.timestamp || Date.now(),
    targetDateIso,
    modelVersion = FORENSIC_MODEL_VERSION,
  } = params;

  const canonicalDrawName = resolveCanonicalOfficialDrawName(drawName) ?? drawName;
  const resolvedTargetDate = targetDateIso || resolveTargetDrawDateIso(canonicalDrawName, timestampMs);
  const predictedNumbers = Array.from(
    new Set((prediction.suggestedNumbers || []).filter((n) => Number.isInteger(n) && n >= 1 && n <= DOMAIN_SIZE))
  ).slice(0, DRAW_PICK_SIZE);

  const decisionDna = resolveActiveDecisionDna(prediction, activeWeights, hasMachineHistory);
  const breakdown = (prediction.breakdown || {}) as Record<number, Record<string, number>>;
  const geneKeys = extractCanonicalGeneKeys(breakdown, decisionDna, hasMachineHistory);

  // Détection d'échelle par gène (0..100 vs 0..1) déterministe
  const geneMaxRaw = new Float64Array(geneKeys.length);
  for (let ball = 1; ball <= DOMAIN_SIZE; ball++) {
    const row = breakdown[ball];
    if (!row) continue;
    for (let g = 0; g < geneKeys.length; g++) {
      const val = readBreakdownGeneValue(row, geneKeys[g]);
      if (Number.isFinite(val) && val > geneMaxRaw[g]) {
        geneMaxRaw[g] = val;
      }
    }
  }

  let missingBallCount = 0;
  const ballGeneMatrix: number[][] = new Array(DOMAIN_SIZE);
  const ballEnsembleScores: number[] = new Array(DOMAIN_SIZE);

  for (let ball = 1; ball <= DOMAIN_SIZE; ball++) {
    const idx = ball - 1;
    const row = breakdown[ball];
    if (!row || typeof row !== 'object') {
      missingBallCount++;
    }

    const geneVec = new Array<number>(geneKeys.length);
    let weightedSum = 0;
    let activeWeightSum = 0;

    for (let g = 0; g < geneKeys.length; g++) {
      const key = geneKeys[g];
      const raw = readBreakdownGeneValue(row, key);
      const scale = geneMaxRaw[g] > 1.0001 ? 100.0 : 1.0;
      const normalizedVal = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw / scale)) : 0;
      const quantized = round6(normalizedVal);
      geneVec[g] = quantized;

      const w = Number(decisionDna[key] ?? 0);
      if (Number.isFinite(w) && w > 0) {
        weightedSum += w * quantized;
        activeWeightSum += w;
      }
    }

    ballGeneMatrix[idx] = geneVec;

    let ensembleVal = activeWeightSum > 0 ? weightedSum / activeWeightSum : 0;
    if (activeWeightSum <= 0 && row && typeof row.score === 'number' && Number.isFinite(row.score)) {
      ensembleVal = Math.max(0, Math.min(1, row.score > 1.0001 ? row.score / 100 : row.score));
    }
    ballEnsembleScores[idx] = round6(ensembleVal);
  }

  // Marginales cohérentes sur les 90 boules (somme = 5.0)
  let ballCalibratedProbs: number[] | null = null;
  if (prediction.numberProbabilities) {
    const rawProbs: number[] = [];
    let validCount = 0;
    let sum = 0;
    for (let ball = 1; ball <= DOMAIN_SIZE; ball++) {
      const p = Number(prediction.numberProbabilities[ball]);
      if (Number.isFinite(p) && p >= 0) {
        validCount++;
        rawProbs.push(p);
        sum += p;
      } else {
        rawProbs.push(0);
      }
    }
    if (validCount === DOMAIN_SIZE && sum > 0) {
      ballCalibratedProbs = rawProbs.map((p) => round6((p / sum) * DRAW_PICK_SIZE));
    }
  }

  if (!ballCalibratedProbs) {
    const projected = projectScoresToCoherentMarginals(ballEnsembleScores, DRAW_PICK_SIZE);
    ballCalibratedProbs = projected.map((p) => round6(p));
  }

  const frozenAt = new Date(timestampMs).toISOString();
  const preDrawHash = await computeCanonicalPreDrawHash({
    draw_name: canonicalDrawName,
    target_date: resolvedTargetDate,
    predicted_numbers: predictedNumbers,
    decision_dna: decisionDna,
    gene_keys: geneKeys,
    ball_gene_matrix: ballGeneMatrix,
    ball_ensemble_scores: ballEnsembleScores,
    ball_calibrated_probs: ballCalibratedProbs,
    model_version: modelVersion,
  });

  return {
    ...(id ? { id } : {}),
    draw_name: canonicalDrawName,
    target_date: resolvedTargetDate,
    predicted_numbers: predictedNumbers,
    decision_dna: decisionDna,
    gene_keys: geneKeys,
    ball_gene_matrix: ballGeneMatrix,
    ball_ensemble_scores: ballEnsembleScores,
    ball_calibrated_probs: ballCalibratedProbs,
    pre_draw_hash: preDrawHash,
    is_frozen: true,
    frozen_at: frozenAt,
    model_version: modelVersion,
    missing_ball_count: missingBallCount,
  };
};

export const verifyFrozenBallGeneSnapshotHash = async (snapshot: {
  draw_name?: string;
  target_date?: string | null;
  predicted_numbers?: number[];
  decision_dna?: Record<string, number> | null;
  gene_keys?: string[] | null;
  ball_gene_matrix?: number[][] | null;
  ball_ensemble_scores?: number[] | null;
  ball_calibrated_probs?: number[] | null;
  model_version?: string | null;
  pre_draw_hash?: string | null;
}): Promise<{ verified: boolean; expectedHash: string; actualHash?: string }> => {
  if (
    !snapshot?.pre_draw_hash ||
    !snapshot.draw_name ||
    !snapshot.target_date ||
    !Array.isArray(snapshot.predicted_numbers) ||
    !Array.isArray(snapshot.gene_keys) ||
    !Array.isArray(snapshot.ball_gene_matrix) ||
    snapshot.ball_gene_matrix.length !== DOMAIN_SIZE ||
    !Array.isArray(snapshot.ball_ensemble_scores) ||
    snapshot.ball_ensemble_scores.length !== DOMAIN_SIZE ||
    !Array.isArray(snapshot.ball_calibrated_probs) ||
    snapshot.ball_calibrated_probs.length !== DOMAIN_SIZE ||
    !snapshot.decision_dna
  ) {
    return {
      verified: false,
      expectedHash: '',
      actualHash: snapshot?.pre_draw_hash ?? undefined,
    };
  }

  const expectedHash = await computeCanonicalPreDrawHash({
    draw_name: snapshot.draw_name,
    target_date: snapshot.target_date,
    predicted_numbers: snapshot.predicted_numbers,
    decision_dna: snapshot.decision_dna,
    gene_keys: snapshot.gene_keys,
    ball_gene_matrix: snapshot.ball_gene_matrix,
    ball_ensemble_scores: snapshot.ball_ensemble_scores,
    ball_calibrated_probs: snapshot.ball_calibrated_probs,
    model_version: snapshot.model_version || FORENSIC_MODEL_VERSION,
  });

  return {
    verified: expectedHash === snapshot.pre_draw_hash,
    expectedHash,
    actualHash: snapshot.pre_draw_hash,
  };
};

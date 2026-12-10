import { DOMAIN_SIZE, FORENSIC_MODEL_VERSION } from './forensic-learning-engine.ts';

const SYNTHETIC_KEYS = new Set<string>([
  'score',
  'total',
  'calibratedprobability',
  'probability',
  'ensemble',
  'composite',
]);

const isSyntheticKey = (k: string): boolean =>
  SYNTHETIC_KEYS.has(String(k || '').trim().toLowerCase());

const EPS = 1e-12;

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
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H).map((w) => w.toString(16).padStart(8, '0')).join('');
};

const sha256Hex = async (input: string): Promise<string> => {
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
    // Repli FIPS 180-4 déterministe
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

export async function verifyPreDrawSnapshotHash(snapshot: {
  draw_name?: string | null;
  target_date?: string | null;
  predicted_numbers?: number[] | null;
  decision_dna?: Record<string, number> | null;
  gene_keys?: string[] | null;
  ball_gene_matrix?: number[][] | null;
  ball_ensemble_scores?: number[] | null;
  ball_calibrated_probs?: number[] | null;
  model_version?: string | null;
  pre_draw_hash?: string | null;
}): Promise<boolean | null> {
  const hasFrozenPayload =
    Boolean(snapshot.pre_draw_hash) ||
    (Array.isArray(snapshot.ball_gene_matrix) && snapshot.ball_gene_matrix.length > 0);
  if (!hasFrozenPayload) return null;

  if (
    !snapshot.pre_draw_hash ||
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
    return false;
  }

  const canonical = JSON.stringify(
    canonicalSortJson({
      draw_name: String(snapshot.draw_name || '').trim().toUpperCase(),
      target_date: String(snapshot.target_date || '').trim(),
      predicted_numbers: snapshot.predicted_numbers,
      decision_dna: snapshot.decision_dna,
      gene_keys: snapshot.gene_keys,
      ball_gene_matrix: snapshot.ball_gene_matrix,
      ball_ensemble_scores: snapshot.ball_ensemble_scores,
      ball_calibrated_probs: snapshot.ball_calibrated_probs,
      model_version: snapshot.model_version || FORENSIC_MODEL_VERSION,
    })
  );

  const computed = await sha256Hex(canonical);
  return computed === snapshot.pre_draw_hash;
}

export interface ServerGeneComparisonMetric {
  key: string;
  activeWeight: number;
  meanWinners: number;
  meanNonWinners: number;
  cohensD: number;
  rocAuc: number;
  meanWinnerRank: number;
  top18WinnerHits: number;
  winnerDominanceCount: number;
  attributionScore: number;
  verdict: 'STRONG_SIGNAL' | 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE';
}

export interface ServerFull90BallGeneAutopsy {
  evaluatedBallsCount: number;
  winnersCount: number;
  nonWinnersCount: number;
  geneCount: number;
  dataSource: 'FROZEN_PRE_DRAW_MATRIX' | 'PREDICTION_BREAKDOWN' | 'SERVER_RECONSTRUCTED' | 'MISSING';
  snapshotHashVerified: boolean | null;
  winnerMeanEnsembleRank: number;
  ensembleRocAuc: number;
  top18EnsembleHits: number;
  genes: ServerGeneComparisonMetric[];
  topWinningGenes: string[];
  underperformingGenes: string[];
  leakageFlags: string[];
}

const computeMannWhitneyAuc = (winnerVals: number[], nonWinnerVals: number[]): number => {
  if (winnerVals.length === 0 || nonWinnerVals.length === 0) return 0.5;
  let wins = 0;
  for (let i = 0; i < winnerVals.length; i++) {
    const w = winnerVals[i];
    for (let j = 0; j < nonWinnerVals.length; j++) {
      const nw = nonWinnerVals[j];
      if (w > nw + EPS) wins += 1;
      else if (Math.abs(w - nw) <= EPS) wins += 0.5;
    }
  }
  return wins / (winnerVals.length * nonWinnerVals.length);
};

const computeDescendingRanks = (values: number[]): number[] => {
  const indexed = values.map((v, idx) => ({ v, idx }));
  indexed.sort((a, b) => b.v - a.v || a.idx - b.idx);
  const ranks = new Array<number>(values.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i + 1;
    while (j < indexed.length && Math.abs(indexed[j].v - indexed[i].v) <= EPS) j++;
    const avg = (i + 1 + j) / 2;
    for (let k = i; k < j; k++) ranks[indexed[k].idx] = avg;
    i = j;
  }
  return ranks;
};

const meanStd = (vals: number[]) => {
  if (vals.length === 0) return { mean: 0, std: 0 };
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const variance = vals.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / vals.length;
  return { mean, std: Math.sqrt(Math.max(0, variance)) };
};

export function analyzeAll90BallsGeneAttributionServer(input: {
  actualWinners: number[];
  frozenMatrix?: number[][] | null;
  frozenGeneKeys?: string[] | null;
  frozenEnsembleScores?: number[] | null;
  breakdown?: Record<string, Record<string, number>> | null;
  reconstructedGeneScores?: Record<string, number[]> | null;
  decisionDna?: Record<string, number> | null;
  snapshotHashVerified?: boolean | null;
}): ServerFull90BallGeneAutopsy {
  const leakageFlags = new Set<string>();
  const winnerSet = new Set(
    (input.actualWinners || []).map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= DOMAIN_SIZE)
  );
  const weights = input.decisionDna || {};

  let dataSource: ServerFull90BallGeneAutopsy['dataSource'] = 'MISSING';
  let geneKeys: string[] = [];
  let matrix90: number[][] | null = null;
  let evaluatedBallsCount = 0;

  if (input.snapshotHashVerified === false) {
    leakageFlags.add('PRE_DRAW_HASH_MISMATCH');
  }

  if (
    input.snapshotHashVerified === true &&
    Array.isArray(input.frozenMatrix) &&
    input.frozenMatrix.length === DOMAIN_SIZE &&
    Array.isArray(input.frozenGeneKeys) &&
    input.frozenGeneKeys.length > 0
  ) {
    dataSource = 'FROZEN_PRE_DRAW_MATRIX';
    geneKeys = input.frozenGeneKeys.filter((k) => !isSyntheticKey(k));
    const colIndices = geneKeys.map((k) => input.frozenGeneKeys!.indexOf(k));
    matrix90 = input.frozenMatrix.map((row) =>
      colIndices.map((colIdx) => {
        const v = Number(row?.[colIdx] ?? 0);
        return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
      })
    );
    evaluatedBallsCount = DOMAIN_SIZE;
  } else if (input.breakdown && Object.keys(input.breakdown).length > 0) {
    dataSource = 'PREDICTION_BREAKDOWN';
    if (input.snapshotHashVerified === null || input.snapshotHashVerified === undefined) {
      leakageFlags.add('NO_FROZEN_SNAPSHOT_USING_BREAKDOWN');
    }

    const keySet = new Set<string>();
    let detectedSynthetic = false;
    for (let ball = 1; ball <= DOMAIN_SIZE; ball++) {
      const row = input.breakdown[String(ball)] ?? (input.breakdown as Record<number, Record<string, number>>)[ball];
      if (!row || typeof row !== 'object') continue;
      evaluatedBallsCount++;
      for (const [k, raw] of Object.entries(row)) {
        if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
        if (isSyntheticKey(k)) {
          detectedSynthetic = true;
          continue;
        }
        keySet.add(k);
      }
    }
    if (detectedSynthetic) leakageFlags.add('SYNTHETIC_KEYS_EXCLUDED');
    if (evaluatedBallsCount < DOMAIN_SIZE) leakageFlags.add('MISSING_BALL_COVERAGE');

    geneKeys = Array.from(keySet).sort();
    const geneMax = new Float64Array(geneKeys.length);
    for (let ball = 1; ball <= DOMAIN_SIZE; ball++) {
      const row = input.breakdown[String(ball)] ?? (input.breakdown as Record<number, Record<string, number>>)[ball];
      if (!row) continue;
      for (let g = 0; g < geneKeys.length; g++) {
        const val = Number(row[geneKeys[g]]);
        if (Number.isFinite(val) && val > geneMax[g]) geneMax[g] = val;
      }
    }
    matrix90 = Array.from({ length: DOMAIN_SIZE }, (_, idx) => {
      const ball = idx + 1;
      const row = input.breakdown![String(ball)] ?? (input.breakdown as Record<number, Record<string, number>>)[ball];
      return geneKeys.map((k, g) => {
        const raw = row ? Number(row[k]) : 0;
        const scale = geneMax[g] > 1.0001 ? 100.0 : 1.0;
        return Number.isFinite(raw) ? Math.max(0, Math.min(1, raw / scale)) : 0;
      });
    });
  } else if (input.reconstructedGeneScores && Object.keys(input.reconstructedGeneScores).length > 0) {
    dataSource = 'SERVER_RECONSTRUCTED';
    leakageFlags.add('NO_FROZEN_MATRIX_USING_SERVER_RECONSTRUCTED');
    geneKeys = Object.keys(input.reconstructedGeneScores).filter((k) => !isSyntheticKey(k)).sort();
    evaluatedBallsCount = DOMAIN_SIZE;
    matrix90 = Array.from({ length: DOMAIN_SIZE }, (_, idx) =>
      geneKeys.map((k) => {
        const vec = input.reconstructedGeneScores![k];
        const v = Number(vec?.[idx] ?? 0);
        return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
      })
    );
  } else {
    leakageFlags.add('MISSING_PRE_DRAW_MATRIX_AND_BREAKDOWN');
  }

  if (!matrix90 || geneKeys.length === 0 || winnerSet.size === 0) {
    return {
      evaluatedBallsCount,
      winnersCount: winnerSet.size,
      nonWinnersCount: Math.max(0, DOMAIN_SIZE - winnerSet.size),
      geneCount: geneKeys.length,
      dataSource,
      snapshotHashVerified: input.snapshotHashVerified ?? null,
      winnerMeanEnsembleRank: 45.5,
      ensembleRocAuc: 0.5,
      top18EnsembleHits: 0,
      genes: [],
      topWinningGenes: [],
      underperformingGenes: [],
      leakageFlags: Array.from(leakageFlags),
    };
  }

  const ensemble90: number[] =
    input.snapshotHashVerified === true &&
    Array.isArray(input.frozenEnsembleScores) &&
    input.frozenEnsembleScores.length === DOMAIN_SIZE
      ? input.frozenEnsembleScores.map((v) => (Number.isFinite(v) ? v : 0))
      : matrix90.map((row) => {
          let wSum = 0;
          let sSum = 0;
          for (let g = 0; g < geneKeys.length; g++) {
            const w = Math.max(0, Number(weights[geneKeys[g]] ?? 0));
            if (w > 0) {
              wSum += w;
              sSum += w * row[g];
            }
          }
          if (wSum > EPS) return sSum / wSum;
          return row.reduce((a, b) => a + b, 0) / Math.max(1, row.length);
        });

  const ensembleRanks = computeDescendingRanks(ensemble90);
  const ensW: number[] = [];
  const ensNW: number[] = [];
  let ensRankSum = 0;
  let top18EnsembleHits = 0;
  for (let b = 1; b <= DOMAIN_SIZE; b++) {
    const idx = b - 1;
    if (winnerSet.has(b)) {
      ensW.push(ensemble90[idx]);
      ensRankSum += ensembleRanks[idx];
      if (ensembleRanks[idx] <= 18) top18EnsembleHits++;
    } else {
      ensNW.push(ensemble90[idx]);
    }
  }

  const geneMeans = new Float64Array(geneKeys.length);
  const geneStds = new Float64Array(geneKeys.length);
  for (let g = 0; g < geneKeys.length; g++) {
    const st = meanStd(matrix90.map((r) => r[g]));
    geneMeans[g] = st.mean;
    geneStds[g] = st.std;
  }

  const dominanceCounts = new Int32Array(geneKeys.length);
  for (const ball of winnerSet) {
    const idx = ball - 1;
    let bestG = 0;
    let bestZ = -Infinity;
    for (let g = 0; g < geneKeys.length; g++) {
      const z = geneStds[g] > EPS ? (matrix90[idx][g] - geneMeans[g]) / geneStds[g] : 0;
      if (z > bestZ) {
        bestZ = z;
        bestG = g;
      }
    }
    if (bestZ > 0) dominanceCounts[bestG]++;
  }

  const genes: ServerGeneComparisonMetric[] = geneKeys.map((key, g) => {
    const col = matrix90!.map((r) => r[g]);
    const ranks = computeDescendingRanks(col);
    const wVals: number[] = [];
    const nwVals: number[] = [];
    let wRankSum = 0;
    let top18WinnerHits = 0;

    for (let b = 1; b <= DOMAIN_SIZE; b++) {
      const idx = b - 1;
      if (winnerSet.has(b)) {
        wVals.push(col[idx]);
        wRankSum += ranks[idx];
        if (ranks[idx] <= 18) top18WinnerHits++;
      } else {
        nwVals.push(col[idx]);
      }
    }

    const stW = meanStd(wVals);
    const stNW = meanStd(nwVals);
    const pooledVar =
      ((Math.max(1, wVals.length - 1)) * stW.std * stW.std +
        (Math.max(1, nwVals.length - 1)) * stNW.std * stNW.std) /
      Math.max(1, wVals.length + nwVals.length - 2);
    const pooledStd = Math.sqrt(Math.max(0, pooledVar));
    const cohensD = pooledStd > EPS ? (stW.mean - stNW.mean) / pooledStd : 0;
    const rocAuc = computeMannWhitneyAuc(wVals, nwVals);
    const meanWinnerRank = wRankSum / Math.max(1, wVals.length);
    const attributionScore = ((rocAuc - 0.5) * 2.0 + Math.tanh(cohensD * 0.5)) * 0.5;

    let verdict: ServerGeneComparisonMetric['verdict'] = 'NEUTRAL';
    if (rocAuc >= 0.65 && cohensD >= 0.45) verdict = 'STRONG_SIGNAL';
    else if (rocAuc >= 0.55 && cohensD > 0.1) verdict = 'POSITIVE';
    else if (rocAuc <= 0.42 && cohensD < -0.15) verdict = 'NEGATIVE';

    return {
      key,
      activeWeight: Number((Number(weights[key] ?? 0)).toFixed(6)),
      meanWinners: Number(stW.mean.toFixed(6)),
      meanNonWinners: Number(stNW.mean.toFixed(6)),
      cohensD: Number(cohensD.toFixed(4)),
      rocAuc: Number(rocAuc.toFixed(4)),
      meanWinnerRank: Number(meanWinnerRank.toFixed(2)),
      top18WinnerHits,
      winnerDominanceCount: dominanceCounts[g],
      attributionScore: Number(attributionScore.toFixed(4)),
      verdict,
    };
  });

  genes.sort((a, b) => b.attributionScore - a.attributionScore || b.rocAuc - a.rocAuc || a.key.localeCompare(b.key));

  return {
    evaluatedBallsCount,
    winnersCount: winnerSet.size,
    nonWinnersCount: DOMAIN_SIZE - winnerSet.size,
    geneCount: genes.length,
    dataSource,
    snapshotHashVerified: input.snapshotHashVerified ?? null,
    winnerMeanEnsembleRank: Number((ensRankSum / Math.max(1, winnerSet.size)).toFixed(2)),
    ensembleRocAuc: Number(computeMannWhitneyAuc(ensW, ensNW).toFixed(4)),
    top18EnsembleHits,
    genes,
    topWinningGenes: genes.filter((g) => g.attributionScore > 0.05).slice(0, 5).map((g) => g.key),
    underperformingGenes: genes.filter((g) => g.attributionScore < -0.05).slice(-5).reverse().map((g) => g.key),
    leakageFlags: Array.from(leakageFlags),
  };
}

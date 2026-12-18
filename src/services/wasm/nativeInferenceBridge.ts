/**
 * INFÉRENCE NATIVE, ANALYSE PRÉALABLE & PORTEFEUILLE DIVERSIFIÉ (RUST / WASM + FALLBACK DÉTERMINISTE)
 */
import {
  getWasmModuleInstance,
  isLotoEngineWasmReady,
  readWasmField,
  recordWasmFallback,
} from './wasmRuntime';
import {
  getFallbackTimeline,
  getOrCreateNativeStoreInstance,
  getStoreCurrentGaps,
  getStoreDrawCount,
  getStoreFrequencies,
} from './inMemoryStoreBridge';
import {
  computeFftPowerSpectrumHpc,
  computeRobustHurstHpc,
} from './spectralStochasticBridge';
import { AlgoKey, AlgoWeights, DEFAULT_ALGO_WEIGHTS } from '../../shared/prediction.types';
import { isDrawWithoutMachine } from '../../config/networks';

export const CANONICAL_25_GENE_ORDER: readonly AlgoKey[] = Object.values(AlgoKey) as AlgoKey[];

// Ordre filaire attendu par le binaire WASM compilé (25 slots dont l'ancien slot 23 retiré)
export const WASM_25_GENE_WIRE_KEYS: readonly string[] = [
  ...CANONICAL_25_GENE_ORDER.slice(0, 23),
  'inter_draw_resonance',
  AlgoKey.JACCARD,
];

export interface NativePredictionResultHpc {
  top5: number[];
  top10: number[];
  scores: Float64Array;
  shannonEntropy: number;
  hurstExponent: number;
  confidenceScore: number;
}

export interface Native25GenePredictionResultHpc extends NativePredictionResultHpc {
  geneMatrixFlat: Float64Array;
  appliedWeights: AlgoWeights;
  hasMachineSignal: boolean;
  engineSource: 'RUST_WASM_25G' | 'TS_MIRROR_25G';
}

export interface PriorAnalysisReportHpc {
  shannonEntropy: number;
  hurstExponent: number;
  dominantPeriod: number;
  spectralEnergy: number;
  thermalVolatility: number;
  regimeLabel: string;
}

export interface PredictionPortfolioHpc {
  tickets: number[][];
  strategies: string[];
  scores: Float64Array;
  ticketCount: number;
  uniqueNumbersCovered: number;
  diversityJaccardDistance: number;
  shannonEntropy: number;
  hurstExponent: number;
  confidenceScore: number;
  predictionMode?: 'CALIBRATED' | 'UNIFORM_RANDOM' | 'INSUFFICIENT_HISTORY';
}

type PredictionMode = 'CALIBRATED' | 'UNIFORM_RANDOM' | 'INSUFFICIENT_HISTORY';

/** Normalise le mode déclaré par le moteur Rust (transparence Skill Gate) */
function normalizePredictionMode(raw: unknown): PredictionMode {
  return raw === 'UNIFORM_RANDOM' || raw === 'INSUFFICIENT_HISTORY' ? raw : 'CALIBRATED';
}

/** Hachage FNV-1a 64-bit (BigInt) — seed déterministe miroir du moteur Rust */
function fnv1a64(bytes: ArrayLike<number>): number {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < bytes.length; i++) {
    hash = (hash ^ BigInt(bytes[i] & 0xff)) & mask;
    hash = (hash * prime) & mask;
  }
  return Number(hash % (1n << 53n));
}

/** LCG déterministe 64-bit (miroir TS de combinatorics::DeterministicLcg) */
function createDeterministicLcg(seed: number): () => number {
  let state = seed === 0 ? 0x9e3779b9 : seed >>> 0;
  return () => {
    state = (Math.imul(state, 636413622) + 1442695041) >>> 0;
    return state / 4294967296;
  };
}

/** Coefficient binomial exact par produit multiplicatif (n <= 90, aucun débordement f64) */
function binomialExact(n: number, k: number): number {
  if (k > n) return 0;
  k = Math.min(k, n - k);
  let result = 1;
  for (let i = 0; i < k; i++) {
    result = (result * (n - i)) / (i + 1);
  }
  return Math.round(result);
}

/** Queue hypergéométrique exacte P(X >= minHits) pour un ticket 5/90 */
function hypergeometricTail(minHits: number, ticketSize: number, winners: number, pool: number): number {
  const total = binomialExact(pool, ticketSize);
  let favorable = 0;
  const iMax = Math.min(ticketSize, winners);
  for (let i = minHits; i <= iMax; i++) {
    favorable += binomialExact(winners, i) * binomialExact(pool - winners, ticketSize - i);
  }
  return favorable / total;
}

/** Référence Brier d'un tirage uniforme 5/90 : (5*85)/90² (constante combinatoire exacte) */
const UNIFORM_BRIER_REFERENCE = (5 * 85) / (90 * 90);

/**
 * Skill Gate fallback honnête : mini Walk-Forward Brier Skill Score déterministe
 * calculé sur l'historique JS.
 */
function computeFallbackSkillGate(drawName: string): number {
  const normName = drawName.trim().toUpperCase();
  const timeline = getFallbackTimeline(normName);
  const history = timeline?.history || [];
  const len = history.length;
  if (len < 8) return 0;

  const startT = Math.max(5, len - 20);
  let totalBrier = 0;
  let samples = 0;

  for (let t = startT; t < len; t++) {
    const freqs = new Int32Array(91);
    const gaps = new Int32Array(91);
    const lastSeen = new Uint8Array(91);
    for (let d = t - 1; d >= 0; d--) {
      for (const w of history[d].winners) {
        if (w >= 1 && w <= 90) {
          freqs[w]++;
          if (!lastSeen[w]) {
            gaps[w] = t - 1 - d;
            lastSeen[w] = 1;
          }
        }
      }
    }
    for (let n = 1; n <= 90; n++) {
      if (!lastSeen[n]) gaps[n] = t;
    }
    const totalBalls = t * 5;
    const scores = new Float64Array(91);
    let sum = 0;
    for (let n = 1; n <= 90; n++) {
      const f = (freqs[n] + 1.0) / (totalBalls + 90.0);
      const g = Math.tanh(Math.min(3.0, gaps[n] / 18.0) / 3.0);
      scores[n] = f * 90.0 * 0.5 + g * 0.5;
      sum += scores[n];
    }
    let brier = 0;
    if (sum > 0) {
      for (let n = 1; n <= 90; n++) {
        const p = Math.min(1.0, Math.max(0.0, (scores[n] / sum) * 5.0));
        const y = history[t].winners.includes(n) ? 1 : 0;
        brier += (p - y) * (p - y);
      }
    }
    totalBrier += brier / 90;
    samples++;
  }

  if (samples === 0) return 0;
  const meanBrier = totalBrier / samples;
  return Math.max(-1, Math.min(1, 1 - meanBrier / UNIFORM_BRIER_REFERENCE));
}

/** P(X >= 3) d'une somme de 5 Bernoulli hétérogènes (Poisson-binomiale exacte, DP) */
function poissonBinomialGe3(probs: number[]): number {
  let dp = [1, 0, 0, 0, 0, 0];
  for (const raw of probs) {
    const p = Math.min(1, Math.max(0, raw));
    const next = [0, 0, 0, 0, 0, 0];
    for (let k = 0; k <= 5; k++) {
      next[k] += dp[k] * (1 - p);
      if (k > 0) next[k] += dp[k - 1] * p;
    }
    dp = next;
  }
  return dp[3] + dp[4] + dp[5];
}

const TOTAL_NUMBERS_25G = 90;
const DRAW_SIZE_25G = 5;
const MACHINE_GENE_INDEX_25G = CANONICAL_25_GENE_ORDER.indexOf(AlgoKey.MACHINE_TRANSFER);

function canonicalize25GeneVector(
  rawWeights?: Partial<Record<AlgoKey, number>> | AlgoWeights | number[] | null,
  hasMachine: boolean = true
): { vector: Float64Array; record: AlgoWeights } {
  const nGenes = CANONICAL_25_GENE_ORDER.length;
  const vec = new Float64Array(nGenes);
  const activeCount = Math.max(1, hasMachine ? nGenes : nGenes - 1);
  const fallback = 1.0 / activeCount;
  const floor = 1.0 / (2.0 * activeCount);
  const ceiling = Math.min(0.50, 2.0 / Math.sqrt(activeCount));

  for (let k = 0; k < nGenes; k++) {
    if (!hasMachine && k === MACHINE_GENE_INDEX_25G) {
      vec[k] = 0.0;
      continue;
    }
    const rawVal = Array.isArray(rawWeights)
      ? rawWeights[k]
      : rawWeights
      ? (rawWeights as Record<string, unknown>)[CANONICAL_25_GENE_ORDER[k]]
      : fallback;
    const numVal = Number(rawVal);
    vec[k] = Number.isFinite(numVal) && numVal >= 0 ? numVal : fallback;
  }

  let sum = 0;
  for (let k = 0; k < vec.length; k++) sum += vec[k];
  if (sum <= 1e-12) {
    for (let k = 0; k < vec.length; k++) {
      vec[k] = !hasMachine && k === MACHINE_GENE_INDEX_25G ? 0.0 : fallback;
    }
  } else {
    for (let k = 0; k < vec.length; k++) vec[k] /= sum;
    for (let iter = 0; iter < 12; iter++) {
      let changed = false;
      let s = 0.0;
      for (let k = 0; k < vec.length; k++) {
        if (!hasMachine && k === MACHINE_GENE_INDEX_25G) {
          vec[k] = 0.0;
          continue;
        }
        if (vec[k] < floor) {
          vec[k] = floor;
          changed = true;
        } else if (vec[k] > ceiling) {
          vec[k] = ceiling;
          changed = true;
        }
        s += vec[k];
      }
      if (s > 1e-12) {
        for (let k = 0; k < vec.length; k++) {
          vec[k] = !hasMachine && k === MACHINE_GENE_INDEX_25G ? 0.0 : vec[k] / s;
        }
      }
      if (!changed && Math.abs(s - 1.0) <= 1e-9) break;
    }
  }

  const record = {} as AlgoWeights;
  for (let k = 0; k < nGenes; k++) {
    record[CANONICAL_25_GENE_ORDER[k]] = vec[k];
  }
  return { vector: vec, record };
}

function projectCoherentMarginals25G(rawLogits: Float64Array, tau: number): Float64Array {
  const n = rawLogits.length;
  const out = new Float64Array(n + 1);
  if (n === 0) return out;

  const safeTau = Number.isFinite(tau) && tau > 1e-4 ? tau : 1.0;
  let mean = 0;
  for (let i = 0; i < n; i++) mean += Number.isFinite(rawLogits[i]) ? rawLogits[i] : 0;
  mean /= n;

  let varSum = 0;
  for (let i = 0; i < n; i++) {
    const v = (Number.isFinite(rawLogits[i]) ? rawLogits[i] : 0) - mean;
    varSum += v * v;
  }
  const std = Math.sqrt(varSum / n);
  if (std <= 1e-12) {
    const u = DRAW_SIZE_25G / n;
    for (let b = 1; b <= n; b++) out[b] = u;
    return out;
  }

  let maxZ = -Infinity;
  for (let i = 0; i < n; i++) {
    const z = ((rawLogits[i] - mean) / std) / safeTau;
    if (z > maxZ) maxZ = z;
  }

  const exps = new Float64Array(n);
  let sumExp = 0;
  for (let i = 0; i < n; i++) {
    const z = ((rawLogits[i] - mean) / std) / safeTau;
    const e = Math.exp(Math.max(-60, Math.min(0, z - maxZ)));
    exps[i] = e;
    sumExp += e;
  }

  const base = new Float64Array(n);
  for (let i = 0; i < n; i++) base[i] = sumExp > 0 ? exps[i] / sumExp : 1 / n;

  const PROB_EPS = 1e-6;
  const targetSum = Math.max(n * PROB_EPS, Math.min(n * (1 - PROB_EPS), DRAW_SIZE_25G));
  let minB = Infinity;
  let maxB = -Infinity;
  for (let i = 0; i < n; i++) {
    if (base[i] < minB) minB = base[i];
    if (base[i] > maxB) maxB = base[i];
  }
  let lo = PROB_EPS - targetSum * maxB - 1.0;
  let hi = 1.0 - PROB_EPS - targetSum * minB + 1.0;
  for (let iter = 0; iter < 48; iter++) {
    const mid = 0.5 * (lo + hi);
    let s = 0;
    for (let i = 0; i < n; i++) {
      s += Math.max(PROB_EPS, Math.min(1.0 - PROB_EPS, targetSum * base[i] + mid));
    }
    if (s < targetSum) lo = mid;
    else hi = mid;
  }
  const shift = 0.5 * (lo + hi);
  for (let i = 0; i < n; i++) {
    out[i + 1] = Math.max(PROB_EPS, Math.min(1.0 - PROB_EPS, targetSum * base[i] + shift));
  }
  return out;
}

/**
 * Pipeline d'Inférence Stochastique Natif 25 Gènes Canoniques (Rust WASM + Miroir TS 1:1 C^∞).
 * Exclut strictement `machine_transfer` lorsque le tirage ne possède pas de plateau machine
 * (ex: Fortune Thursday) ou lorsque `flatMachine` est vide.
 */
export function runNative25GenePredictionHpc(params: {
  drawName?: string;
  flatWinners: Uint8Array | number[];
  flatMachine?: Uint8Array | number[];
  numDraws: number;
  weights?: Partial<Record<AlgoKey, number>> | AlgoWeights | number[];
  hasMachineHistory?: boolean;
}): Native25GenePredictionResultHpc {
  const flatW = params.flatWinners instanceof Uint8Array ? params.flatWinners : new Uint8Array(params.flatWinners);
  const flatM = params.flatMachine
    ? params.flatMachine instanceof Uint8Array
      ? params.flatMachine
      : new Uint8Array(params.flatMachine)
    : new Uint8Array(0);
  const actualDraws = Math.min(params.numDraws, Math.floor(flatW.length / DRAW_SIZE_25G));
  const machineDraws = Math.min(actualDraws, Math.floor(flatM.length / DRAW_SIZE_25G));
  const withoutMachine = params.drawName ? isDrawWithoutMachine(params.drawName) : false;
  const effectiveHasMachine =
    !withoutMachine && (params.hasMachineHistory ?? machineDraws > 0) && machineDraws > 0;

  const { vector: weightVec, record: appliedWeights } = canonicalize25GeneVector(
    params.weights ?? DEFAULT_ALGO_WEIGHTS,
    effectiveHasMachine
  );

  const wasm = getWasmModuleInstance();
  if (
    isLotoEngineWasmReady() &&
    wasm &&
    typeof wasm.run_native_25_gene_prediction_pipeline === 'function'
  ) {
    try {
      const wasmWireWeights = new Array<number>(WASM_25_GENE_WIRE_KEYS.length).fill(0);
      for (let k = 0; k < 23 && k < weightVec.length; k++) {
        wasmWireWeights[k] = weightVec[k];
      }
      wasmWireWeights[23] = 0.0;
      wasmWireWeights[24] = weightVec[23] ?? 0.0;

      const res = wasm.run_native_25_gene_prediction_pipeline(
        flatW,
        flatM,
        params.numDraws,
        wasmWireWeights,
        effectiveHasMachine
      );
      if (res) {
        try {
          const top5Raw = readWasmField<number[]>(res, 'top_5', []);
          const top10Raw = readWasmField<number[]>(res, 'top_10', []);
          const scoresRaw = readWasmField<Float64Array>(res, 'scores', new Float64Array(91));
          const wireLen = WASM_25_GENE_WIRE_KEYS.length;
          const activeLen = CANONICAL_25_GENE_ORDER.length;
          const matrixRaw = readWasmField<Float64Array>(
            res,
            'gene_matrix_flat',
            new Float64Array(TOTAL_NUMBERS_25G * wireLen)
          );
          const geneMatrixUnpacked = new Float64Array(TOTAL_NUMBERS_25G * activeLen);
          if (matrixRaw.length >= TOTAL_NUMBERS_25G * wireLen) {
            for (let b = 0; b < TOTAL_NUMBERS_25G; b++) {
              const srcRow = b * wireLen;
              const dstRow = b * activeLen;
              for (let k = 0; k < 23; k++) {
                geneMatrixUnpacked[dstRow + k] = matrixRaw[srcRow + k];
              }
              geneMatrixUnpacked[dstRow + 23] = matrixRaw[srcRow + 24];
            }
          } else {
            geneMatrixUnpacked.set(matrixRaw.subarray(0, geneMatrixUnpacked.length));
          }

          const appliedVec = readWasmField<Float64Array>(
            res,
            'applied_weights',
            new Float64Array(wasmWireWeights)
          );
          const appliedFromWasm = {} as AlgoWeights;
          let appliedSum = 0;
          for (let k = 0; k < activeLen; k++) {
            const wireIdx = k < 23 ? k : 24;
            const val = Number(appliedVec[wireIdx] ?? weightVec[k] ?? 0);
            const safe = Number.isFinite(val) && val >= 0 ? val : 0;
            appliedFromWasm[CANONICAL_25_GENE_ORDER[k]] = safe;
            appliedSum += safe;
          }
          if (appliedSum > 1e-12 && Math.abs(appliedSum - 1.0) > 1e-6) {
            for (const key of CANONICAL_25_GENE_ORDER) {
              appliedFromWasm[key] = (appliedFromWasm[key] || 0) / appliedSum;
            }
          }
          return {
            top5: Array.from(top5Raw),
            top10: Array.from(top10Raw),
            scores: new Float64Array(scoresRaw),
            geneMatrixFlat: geneMatrixUnpacked,
            appliedWeights: appliedFromWasm,
            shannonEntropy: readWasmField<number>(res, 'shannon_entropy', 1.0),
            hurstExponent: readWasmField<number>(res, 'hurst_exponent', 0.5),
            confidenceScore: readWasmField<number>(res, 'confidence_score', 0.0),
            hasMachineSignal: readWasmField<boolean>(res, 'has_machine_signal', effectiveHasMachine),
            engineSource: 'RUST_WASM_25G',
          };
        } finally {
          if (typeof (res as { free?: () => void }).free === 'function') {
            (res as { free: () => void }).free();
          }
        }
      }
    } catch (e) {
      recordWasmFallback('run_native_25_gene_prediction_pipeline', e);
    }
  }

  // Miroir TypeScript déterministe 1:1 du noyau Rust `run_native_25_gene_prediction_pipeline`
  const numGenes = CANONICAL_25_GENE_ORDER.length;
  const geneMatrixFlat = new Float64Array(TOTAL_NUMBERS_25G * numGenes);
  if (actualDraws === 0) {
    return {
      top5: [],
      top10: [],
      scores: new Float64Array(TOTAL_NUMBERS_25G + 1),
      geneMatrixFlat,
      appliedWeights,
      shannonEntropy: 0.0,
      hurstExponent: 0.5,
      confidenceScore: 0.0,
      hasMachineSignal: effectiveHasMachine,
      engineSource: 'TS_MIRROR_25G',
    };
  }

  const t0 = TOTAL_NUMBERS_25G / DRAW_SIZE_25G; // 18
  const recentHorizon = Math.max(1, Math.min(actualDraws, Math.round(t0)));
  const totalBallsDrawn = actualDraws * DRAW_SIZE_25G;

  const freqs = new Int32Array(91);
  const recentFreqs = new Int32Array(91);
  const currentGaps = new Int32Array(91).fill(actualDraws);
  const lastSeen = new Uint8Array(91);
  const drawMasks: Uint8Array[] = Array.from({ length: actualDraws }, () => new Uint8Array(91));
  const appearIndices: number[][] = Array.from({ length: 91 }, () => []);

  for (let d = 0; d < actualDraws; d++) {
    const offset = d * DRAW_SIZE_25G;
    for (let c = 0; c < DRAW_SIZE_25G; c++) {
      const n = flatW[offset + c];
      if (n >= 1 && n <= TOTAL_NUMBERS_25G) {
        if (!drawMasks[d][n]) {
          drawMasks[d][n] = 1;
          appearIndices[n].push(d);
        }
        freqs[n]++;
        if (d < recentHorizon) recentFreqs[n]++;
        if (!lastSeen[n]) {
          currentGaps[n] = d;
          lastSeen[n] = 1;
        }
      }
    }
  }

  const sampleEnergyLen = Math.min(actualDraws, 256);
  const energySignal = new Float64Array(sampleEnergyLen);
  for (let i = 0; i < sampleEnergyLen; i++) {
    const d = actualDraws - 1 - i;
    const offset = d * DRAW_SIZE_25G;
    let sumW = 0;
    for (let c = 0; c < DRAW_SIZE_25G; c++) sumW += flatW[offset + c];
    energySignal[i] = sumW;
  }
  const hurst = computeRobustHurstHpc(energySignal);

  const cooc = new Float64Array(91 * 91);
  const markovCounts = new Float64Array(91 * 91);
  const markovRowTotals = new Float64Array(91);

  for (let d = 0; d < actualDraws; d++) {
    const offset = d * DRAW_SIZE_25G;
    for (let c1 = 0; c1 < DRAW_SIZE_25G; c1++) {
      const a = flatW[offset + c1];
      if (a < 1 || a > TOTAL_NUMBERS_25G) continue;
      for (let c2 = 0; c2 < DRAW_SIZE_25G; c2++) {
        if (c1 === c2) continue;
        const b = flatW[offset + c2];
        if (b >= 1 && b <= TOTAL_NUMBERS_25G) cooc[a * 91 + b] += 1;
      }
      if (d + 1 < actualDraws) {
        const prevOff = (d + 1) * DRAW_SIZE_25G;
        for (let cp = 0; cp < DRAW_SIZE_25G; cp++) {
          const prevN = flatW[prevOff + cp];
          if (prevN >= 1 && prevN <= TOTAL_NUMBERS_25G) {
            markovCounts[prevN * 91 + a] += 1;
            markovRowTotals[prevN] += 1;
          }
        }
      }
    }
  }

  const latestWinners: number[] = [];
  for (let c = 0; c < DRAW_SIZE_25G; c++) {
    const n = flatW[c];
    if (n >= 1 && n <= TOTAL_NUMBERS_25G && !latestWinners.includes(n)) latestWinners.push(n);
  }

  const machineFreqs = new Float64Array(91);
  const latestMachine: number[] = [];
  if (effectiveHasMachine) {
    for (let d = 0; d < machineDraws; d++) {
      const decay = Math.exp(-d / t0);
      const offset = d * DRAW_SIZE_25G;
      for (let c = 0; c < DRAW_SIZE_25G; c++) {
        const m = flatM[offset + c];
        if (m >= 1 && m <= TOTAL_NUMBERS_25G) {
          machineFreqs[m] += decay;
          if (d === 0 && !latestMachine.includes(m)) latestMachine.push(m);
        }
      }
    }
  }

  const jaccardWeights = new Float64Array(91);
  if (latestWinners.length > 0 && actualDraws > 2) {
    for (let d = 1; d < actualDraws - 1; d++) {
      let inter = 0;
      for (const lw of latestWinners) {
        if (drawMasks[d][lw]) inter++;
      }
      if (inter > 0) {
        const union = Math.max(1, latestWinners.length + DRAW_SIZE_25G - inter);
        const sim = inter / union;
        const nextOff = (d - 1) * DRAW_SIZE_25G;
        for (let c = 0; c < DRAW_SIZE_25G; c++) {
          const nextN = flatW[nextOff + c];
          if (nextN >= 1 && nextN <= TOTAL_NUMBERS_25G) jaccardWeights[nextN] += sim;
        }
      }
    }
  }

  const spectral2Pi = (2 * Math.PI) / t0;
  const spectralHarmonics = [spectral2Pi, 2.0 * spectral2Pi, 0.5 * spectral2Pi];
  const spectralWeights = [1.0, 0.5, 0.5];
  const maxSpectralLen = Math.min(actualDraws, 64);
  const phiInv = (Math.sqrt(5) - 1.0) * 0.5;
  const esnRho = Math.max(0.25, Math.min(0.9, 0.5 + 0.5 * (hurst - 0.5)));
  const esnInGain = 1.0 - esnRho;
  const esnPhaseGain = Math.min(0.25, 1.0 / Math.sqrt(t0));
  const baselineAbsent = -DRAW_SIZE_25G / (TOTAL_NUMBERS_25G - DRAW_SIZE_25G);
  const rickerScales = [0.5 * t0, t0, 2.0 * t0, 3.0 * t0, 4.0 * t0];
  const rickerScaleNorm = rickerScales.length * 0.5;
  const bandSigma = Math.max(1.0, t0 / DRAW_SIZE_25G);
  const twoBandVar = 2.0 * bandSigma * bandSigma;
  const uniformBandPrior = 1.0 / DRAW_SIZE_25G;
  const circularDist = (a: number, b: number) => {
    const diff = Math.abs(a - b);
    return Math.min(diff, TOTAL_NUMBERS_25G - diff);
  };
  const gridDist = (a: number, b: number) => {
    const dr = Math.floor((a - 1) / 10) - Math.floor((b - 1) / 10);
    const dc = ((a - 1) % 10) - ((b - 1) % 10);
    return Math.hypot(dr, dc);
  };

  for (let n = 1; n <= TOTAL_NUMBERS_25G; n++) {
    const row = (n - 1) * numGenes;
    const fN = freqs[n];
    const gN = currentGaps[n];

    const freqLaplace = (fN + 1.0) / (totalBallsDrawn + TOTAL_NUMBERS_25G);
    geneMatrixFlat[row] = freqLaplace;
    const gapRatio = gN / t0;
    geneMatrixFlat[row + 1] = Math.tanh(Math.min(3.0, gapRatio) / 3.0);

    let spectralPower = 0;
    for (let hIdx = 0; hIdx < spectralHarmonics.length; hIdx++) {
      const omegaH = spectralHarmonics[hIdx];
      let cosS = 0;
      let sinS = 0;
      for (let d = 0; d < maxSpectralLen; d++) {
        const x = drawMasks[d][n] ? 1.0 : 0.0;
        const angle = omegaH * d;
        cosS += x * Math.cos(angle);
        sinS += x * Math.sin(angle);
      }
      spectralPower += spectralWeights[hIdx] * (Math.hypot(cosS, sinS) / maxSpectralLen);
    }
    geneMatrixFlat[row + 2] = spectralPower * 0.5;

    let markovScore = 0;
    for (const lw of latestWinners) {
      markovScore += (markovCounts[lw * 91 + n] + 1.0) / (markovRowTotals[lw] + TOTAL_NUMBERS_25G);
    }
    geneMatrixFlat[row + 3] = markovScore / Math.max(1, latestWinners.length);

    const alphaPost = 1.0 + fN;
    const betaPost = (t0 - 1.0) + Math.max(0, actualDraws - fN);
    geneMatrixFlat[row + 4] = alphaPost / (alphaPost + betaPost);

    const recentRate = recentFreqs[n] / recentHorizon;
    const baseRate = fN / actualDraws;
    geneMatrixFlat[row + 5] = (recentRate - baseRate + 1.0) * 0.5;

    let affSum = 0;
    for (const lw of latestWinners) {
      if (lw !== n) affSum += cooc[lw * 91 + n];
    }
    geneMatrixFlat[row + 6] = affSum / actualDraws;

    let spatialSum = 0;
    for (const lw of latestWinners) {
      spatialSum += Math.exp(-gridDist(n, lw) / 4.0);
    }
    geneMatrixFlat[row + 7] = spatialSum / Math.max(1, latestWinners.length);

    let hawkes = freqLaplace;
    for (const occD of appearIndices[n]) hawkes += Math.exp(-occD / t0) / t0;
    geneMatrixFlat[row + 8] = hawkes;

    const persBias = (hurst - 0.5) * 2.0;
    geneMatrixFlat[row + 9] =
      0.5 + 0.5 * Math.tanh(persBias * (recentRate - baseRate) * t0 - (1.0 - Math.abs(persBias)) * (gapRatio - 1.0) * 0.25);

    let shadowSum = 0;
    for (const lw of latestWinners) {
      const cd = circularDist(n, lw);
      shadowSum += Math.exp(-(cd * cd) / (2.0 * DRAW_SIZE_25G));
    }
    geneMatrixFlat[row + 10] = shadowSum / Math.max(1, latestWinners.length);

    let netDeg = 0;
    for (let o = 1; o <= TOTAL_NUMBERS_25G; o++) {
      if (o !== n) netDeg += cooc[n * 91 + o];
    }
    geneMatrixFlat[row + 11] = netDeg / (TOTAL_NUMBERS_25G * actualDraws);

    let reservoir = 0;
    const esnLen = Math.min(actualDraws, 24);
    for (let d = esnLen - 1; d >= 0; d--) {
      const input = drawMasks[d][n] ? 1.0 : baselineAbsent;
      const phase = Math.sin((n + d) * phiInv);
      reservoir = Math.tanh(esnRho * reservoir + esnInGain * input + esnPhaseGain * phase);
    }
    geneMatrixFlat[row + 12] = 0.5 * (reservoir + 1.0);

    const left = n > 1 ? n - 1 : TOTAL_NUMBERS_25G;
    const right = n < TOTAL_NUMBERS_25G ? n + 1 : 1;
    const neighborGapField = (currentGaps[left] + currentGaps[right] + 2 * gN) / (4.0 * t0);
    geneMatrixFlat[row + 13] = Math.tanh(Math.min(3.0, neighborGapField) / 3.0);

    const comp = TOTAL_NUMBERS_25G + 1 - n;
    const mirror = Math.max(1, Math.min(TOTAL_NUMBERS_25G, (n % 10) * 10 + Math.floor(n / 10)));
    let derivScore = 0;
    for (const lw of latestWinners) {
      if (lw === comp || lw === mirror || lw === left || lw === right) derivScore += 1.0;
    }
    geneMatrixFlat[row + 14] = Math.tanh(derivScore / 2.0);

    const interGaps: number[] = [];
    for (let wIdx = 1; wIdx < appearIndices[n].length; wIdx++) {
      interGaps.push(Math.max(0, appearIndices[n][wIdx] - appearIndices[n][wIdx - 1]));
    }
    if (interGaps.length === 0) {
      geneMatrixFlat[row + 15] = 0.5;
    } else {
      const bw = Math.max(1.0, t0 * 0.5);
      let hawkesGap = 0;
      let normDecay = 0;
      const limitG = Math.min(12, interGaps.length);
      for (let idxG = 0; idxG < limitG; idxG++) {
        const rec = Math.exp(-Math.abs(interGaps[idxG] - gN) / bw);
        const mem = Math.exp(-idxG / 6.0);
        hawkesGap += rec * mem;
        normDecay += mem;
      }
      geneMatrixFlat[row + 15] = Math.max(0.0, Math.min(1.0, hawkesGap / Math.max(1e-9, normDecay)));
    }

    if (interGaps.length >= 4) {
      const patCounts = [0, 0, 0, 0, 0, 0];
      let patTotal = 0;
      for (let idxW = 0; idxW <= interGaps.length - 3; idxW++) {
        const a = interGaps[idxW];
        const b = interGaps[idxW + 1];
        const c = interGaps[idxW + 2];
        const pat =
          a <= b && b <= c
            ? 0
            : a <= c && c < b
            ? 1
            : b < a && a <= c
            ? 2
            : b <= c && c < a
            ? 3
            : c < a && a <= b
            ? 4
            : 5;
        patCounts[pat]++;
        patTotal++;
      }
      let hPerm = 0;
      const maxH = Math.log(6);
      if (patTotal > 0) {
        for (const cnt of patCounts) {
          if (cnt > 0) {
            const p = cnt / patTotal;
            hPerm -= p * Math.log(p);
          }
        }
      }
      const hNorm = Math.max(0.0, Math.min(1.0, hPerm / maxH));
      geneMatrixFlat[row + 16] = 1.0 - hNorm;
    } else {
      geneMatrixFlat[row + 16] = 0.5;
    }

    const empCadence = interGaps.length === 0 ? t0 : interGaps.reduce((a, b) => a + b, 0) / interGaps.length;
    geneMatrixFlat[row + 17] = Math.exp(-Math.abs(gN - empCadence) / Math.max(1.0, empCadence));

    const trend =
      interGaps.length >= 2 ? Math.tanh((interGaps[interGaps.length - 1] - interGaps[0]) / t0) : 0;
    geneMatrixFlat[row + 18] = 0.5 * (trend + 1.0);

    let rickerResp = 0;
    for (const occD of appearIndices[n]) {
      for (const scaleK of rickerScales) {
        const sigmaK = Math.max(1.0, scaleK * 0.25);
        const u = (occD - scaleK) / sigmaK;
        rickerResp += (1.0 - u * u) * Math.exp(-0.5 * u * u);
      }
    }
    geneMatrixFlat[row + 19] = 0.5 * (Math.tanh(rickerResp / rickerScaleNorm) + 1.0);

    const zFreq = (freqLaplace - 1.0 / TOTAL_NUMBERS_25G) * TOTAL_NUMBERS_25G;
    geneMatrixFlat[row + 20] = Math.tanh(Math.abs((gapRatio - 1.0) - zFreq) / 3.0);

    if (interGaps.length === 0) {
      geneMatrixFlat[row + 21] = uniformBandPrior;
    } else {
      let kernelSum = uniformBandPrior;
      for (const ig of interGaps) {
        const diff = ig - gN;
        kernelSum += Math.exp(-(diff * diff) / twoBandVar);
      }
      geneMatrixFlat[row + 21] = kernelSum / (interGaps.length + 1.0);
    }

    if (effectiveHasMachine) {
      let macCarry = machineFreqs[n];
      for (const lm of latestMachine) {
        const dMac = circularDist(n, lm);
        macCarry += Math.exp(-(dMac * dMac) / (2.0 * DRAW_SIZE_25G));
      }
      geneMatrixFlat[row + MACHINE_GENE_INDEX_25G] = macCarry;
    } else {
      geneMatrixFlat[row + MACHINE_GENE_INDEX_25G] = 0.0;
    }

    geneMatrixFlat[row + 23] = jaccardWeights[n];
  }

  for (let k = 0; k < numGenes; k++) {
    if (!effectiveHasMachine && k === MACHINE_GENE_INDEX_25G) {
      for (let b = 0; b < TOTAL_NUMBERS_25G; b++) geneMatrixFlat[b * numGenes + k] = 0.0;
      continue;
    }
    let sumCol = 0;
    for (let b = 0; b < TOTAL_NUMBERS_25G; b++) sumCol += geneMatrixFlat[b * numGenes + k];
    const meanCol = sumCol / TOTAL_NUMBERS_25G;
    let varSum = 0;
    for (let b = 0; b < TOTAL_NUMBERS_25G; b++) {
      const d = geneMatrixFlat[b * numGenes + k] - meanCol;
      varSum += d * d;
    }
    const stdCol = Math.sqrt(varSum / TOTAL_NUMBERS_25G);
    for (let b = 0; b < TOTAL_NUMBERS_25G; b++) {
      const idx = b * numGenes + k;
      if (stdCol <= 1e-12) geneMatrixFlat[idx] = 0.5;
      else {
        const z = Math.max(-30, Math.min(30, (geneMatrixFlat[idx] - meanCol) / stdCol));
        geneMatrixFlat[idx] = 1.0 / (1.0 + Math.exp(-z));
      }
    }
  }

  const rawLogits = new Float64Array(TOTAL_NUMBERS_25G);
  for (let b = 0; b < TOTAL_NUMBERS_25G; b++) {
    let s = 0;
    const row = b * numGenes;
    for (let k = 0; k < numGenes; k++) s += weightVec[k] * geneMatrixFlat[row + k];
    rawLogits[b] = s;
  }

  const tau = Math.max(0.5, 1.0 + Math.min(2.0, t0 / actualDraws));
  const scores = projectCoherentMarginals25G(rawLogits, tau);

  let entropy = 0;
  const maxEntropy = Math.log(TOTAL_NUMBERS_25G);
  for (let n = 1; n <= TOTAL_NUMBERS_25G; n++) {
    const p = scores[n] / DRAW_SIZE_25G;
    if (p > 1e-9) entropy -= p * Math.log(p);
  }
  const normalizedEntropy = Math.max(0.0, Math.min(1.0, entropy / maxEntropy));

  const indexed: { n: number; s: number }[] = [];
  for (let n = 1; n <= TOTAL_NUMBERS_25G; n++) indexed.push({ n, s: scores[n] });
  indexed.sort((a, b) => b.s - a.s || a.n - b.n);

  const pHitBase = hypergeometricTail(1, 5, 5, 90) * 100.0;
  const sampleSaturation = 1.0 - Math.exp(-actualDraws / TOTAL_NUMBERS_25G);
  const infoDivergence = 1.0 - normalizedEntropy;
  const hurstDivergence = Math.abs(hurst - 0.5) * 2.0;
  const confidence = Math.max(
    10.0,
    Math.min(95.0, pHitBase + (95.0 - pHitBase) * sampleSaturation * (0.7 * infoDivergence + 0.3 * hurstDivergence))
  );

  return {
    top5: indexed.slice(0, 5).map((x) => x.n),
    top10: indexed.slice(0, 10).map((x) => x.n),
    scores,
    geneMatrixFlat,
    appliedWeights,
    shannonEntropy: normalizedEntropy,
    hurstExponent: hurst,
    confidenceScore: confidence,
    hasMachineSignal: effectiveHasMachine,
    engineSource: 'TS_MIRROR_25G',
  };
}

/**
 * Pipeline d'Inférence Stochastique 100% Natif Local (Rust WASM / Fallback C^∞)
 */
export function runNativePredictionHpc(params: {
  flatWinners: Uint8Array | number[];
  numDraws: number;
  frequencyWeight?: number;
  gapWeight?: number;
  markovWeight?: number;
  hurstWeight?: number;
  drawName?: string;
  flatMachine?: Uint8Array | number[];
  weights?: Partial<Record<AlgoKey, number>> | AlgoWeights;
}): NativePredictionResultHpc {
  if (params.weights) {
    return runNative25GenePredictionHpc({
      drawName: params.drawName,
      flatWinners: params.flatWinners,
      flatMachine: params.flatMachine,
      numDraws: params.numDraws,
      weights: params.weights,
    });
  }

  const flat = params.flatWinners instanceof Uint8Array ? params.flatWinners : new Uint8Array(params.flatWinners);
  const fw = params.frequencyWeight ?? 1.0;
  const gw = params.gapWeight ?? 1.0;
  const mw = params.markovWeight ?? 0.5;
  const hw = params.hurstWeight ?? 0.3;

  if (isLotoEngineWasmReady() && getWasmModuleInstance()?.run_native_prediction_pipeline) {
    try {
      const res = getWasmModuleInstance().run_native_prediction_pipeline(
        flat,
        params.numDraws,
        fw,
        gw,
        mw,
        hw
      );
      if (res) {
        try {
          const top5Raw = readWasmField<number[]>(res, 'top_5', []);
          const top10Raw = readWasmField<number[]>(res, 'top_10', []);
          const scoresRaw = readWasmField<Float64Array>(res, 'scores', new Float64Array(91));
          const entropy = readWasmField<number>(res, 'shannon_entropy', 1.0);
          const hurst = readWasmField<number>(res, 'hurst_exponent', 0.5);
          const conf = readWasmField<number>(res, 'confidence_score', 0.0);

          if (top5Raw && top5Raw.length > 0) {
            return {
              top5: Array.from(top5Raw),
              top10: Array.from(top10Raw),
              scores: new Float64Array(scoresRaw),
              shannonEntropy: entropy,
              hurstExponent: hurst,
              confidenceScore: conf,
            };
          }
        } finally {
          if (typeof (res as { free?: () => void }).free === 'function') {
            (res as { free: () => void }).free();
          }
        }
      }
    } catch (e) {
      recordWasmFallback('run_native_prediction_pipeline', e);
    }
  }

  // Fallback déterministe vectorisé pur (aligné sur 4 poids + simplexe)
  const scores = new Float64Array(91);
  const actualDraws = Math.min(params.numDraws, Math.floor(flat.length / 5));
  if (actualDraws === 0) {
    return {
      top5: [],
      top10: [],
      scores,
      shannonEntropy: 0.0,
      hurstExponent: 0.5,
      confidenceScore: 0.0,
    };
  }

  const freqs = new Int32Array(91);
  const currentGaps = new Int32Array(91);
  const lastSeen = new Uint8Array(91);

  for (let d = 0; d < actualDraws; d++) {
    const offset = d * 5;
    for (let c = 0; c < 5; c++) {
      const n = flat[offset + c];
      if (n >= 1 && n <= 90) {
        freqs[n]++;
        if (!lastSeen[n]) {
          currentGaps[n] = d;
          lastSeen[n] = 1;
        }
      }
    }
  }
  for (let n = 1; n <= 90; n++) {
    if (!lastSeen[n]) currentGaps[n] = actualDraws;
  }

  const totalBalls = actualDraws * 5;
  const expectedGap = 90.0 / 5.0;
  let sumScores = 0.0;

  for (let n = 1; n <= 90; n++) {
    const fScore = (freqs[n] + 1.0) / (totalBalls + 90.0);
    const gRatio = currentGaps[n] / expectedGap;
    const gScore = Math.tanh(Math.min(3.0, gRatio) / 3.0);
    const composite = fw * fScore * 90.0 + gw * gScore;
    scores[n] = composite;
    sumScores += composite;
  }

  // Normalisation sur le simplexe des probabilités marginales de tirage sans remise 5/90 (Sum = 5.0, p_i in [0, 1])
  if (sumScores > 0) {
    for (let n = 1; n <= 90; n++) {
      scores[n] = Math.min(1.0, Math.max(0.0, (scores[n] / sumScores) * 5.0));
    }
    let clampedSum = 0;
    for (let n = 1; n <= 90; n++) clampedSum += scores[n];
    if (clampedSum > 0 && Math.abs(clampedSum - 5.0) > 1e-6) {
      const renormalize = 5.0 / clampedSum;
      for (let n = 1; n <= 90; n++) {
        scores[n] = Math.min(1.0, Math.max(0.0, scores[n] * renormalize));
      }
    }
  }

  let entropy = 0.0;
  const maxEntropy = Math.log(90.0);
  for (let n = 1; n <= 90; n++) {
    const p = scores[n] / 5.0;
    if (p > 1e-9) entropy -= p * Math.log(p);
  }
  const normalizedEntropy = Math.max(0.0, Math.min(1.0, entropy / maxEntropy));

  const energySignal = new Float64Array(actualDraws);
  for (let d = 0; d < actualDraws; d++) {
    const offset = d * 5;
    let sumW = 0;
    for (let c = 0; c < 5; c++) sumW += flat[offset + c];
    energySignal[actualDraws - 1 - d] = sumW;
  }
  const hurst = computeRobustHurstHpc(energySignal);

  const indexed: { n: number; s: number }[] = [];
  for (let n = 1; n <= 90; n++) {
    indexed.push({ n, s: scores[n] });
  }
  indexed.sort((a, b) => b.s - a.s || a.n - b.n);

  const top5 = indexed.slice(0, 5).map(x => x.n);
  const top10 = indexed.slice(0, 10).map(x => x.n);

  const pHitBase = hypergeometricTail(1, 5, 5, 90) * 100.0;
  const sampleSaturation = 1.0 - Math.exp(-actualDraws / 90.0);
  const infoDivergence = 1.0 - normalizedEntropy;
  const hurstDivergence = Math.abs(hurst - 0.5) * 2.0;
  const confidence = Math.max(
    10.0,
    Math.min(95.0, pHitBase + (95.0 - pHitBase) * sampleSaturation * (0.7 * infoDivergence + 0.3 * hurstDivergence))
  );

  return {
    top5,
    top10,
    scores,
    shannonEntropy: normalizedEntropy,
    hurstExponent: hurst,
    confidenceScore: confidence,
  };
}

/**
 * Analyse Préalable Exhaustive en RAM (Hurst, Spectre FFT, Entropie, Volatilité)
 */
export function analyzeDrawHistoryHpc(drawName: string): PriorAnalysisReportHpc {
  const normName = drawName.trim().toUpperCase();
  const store = getOrCreateNativeStoreInstance();
  if (store && typeof store.analyze_draw === 'function') {
    try {
      const rep = store.analyze_draw(normName);
      if (rep) {
        try {
          return {
            shannonEntropy: readWasmField<number>(rep, 'shannon_entropy', 1.0),
            hurstExponent: readWasmField<number>(rep, 'hurst_exponent', 0.5),
            dominantPeriod: readWasmField<number>(rep, 'dominant_period', 18.0),
            spectralEnergy: readWasmField<number>(rep, 'spectral_energy', 0.0),
            thermalVolatility: readWasmField<number>(rep, 'thermal_volatility', 1.0),
            regimeLabel: readWasmField<string>(rep, 'regime_label', 'INIT_DIFFUSION'),
          };
        } finally {
          if (typeof (rep as { free?: () => void }).free === 'function') {
            (rep as { free: () => void }).free();
          }
        }
      }
    } catch (e) {
      recordWasmFallback('analyze_draw', e);
    }
  }

  // Fallback déterministe
  const timeline = getFallbackTimeline(normName);
  const history = timeline?.history || [];
  if (history.length < 5) {
    return {
      shannonEntropy: 1.0,
      hurstExponent: 0.5,
      dominantPeriod: 18.0,
      spectralEnergy: 0.0,
      thermalVolatility: 0.5,
      regimeLabel: 'INIT_DIFFUSION',
    };
  }

  const sampleSize = Math.min(history.length, 256);
  const signal = new Float64Array(sampleSize);
  for (let i = 0; i < sampleSize; i++) {
    const d = history[history.length - 1 - i];
    let sum = 0;
    for (const w of d.winners) sum += w;
    signal[i] = sum;
  }

  const hurst = computeRobustHurstHpc(signal);
  const psd = computeFftPowerSpectrumHpc(signal);
  let maxPsd = 0;
  let maxIdx = 0;
  let totalEnergy = 0;
  for (let i = 1; i < psd.length; i++) {
    totalEnergy += psd[i];
    if (psd[i] > maxPsd) {
      maxPsd = psd[i];
      maxIdx = i;
    }
  }
  const dominantPeriod = maxIdx > 0 && psd.length > 0 ? psd.length / maxIdx : 18.0;

  const freqs = timeline?.frequencies || new Int32Array(91);
  const totalBalls = history.length * 5;
  let entropy = 0;
  const maxEntropy = Math.log(90.0);
  for (let n = 1; n <= 90; n++) {
    const p = (freqs[n] + 1.0) / (totalBalls + 90.0);
    if (p > 1e-9) entropy -= p * Math.log(p);
  }
  const normalizedEntropy = Math.max(0.0, Math.min(1.0, entropy / maxEntropy));

  const regimeLabel = hurst > 0.55
    ? 'PERSISTENT_ATTRACTOR'
    : hurst < 0.45
    ? 'MEAN_REVERTING'
    : 'STOCHASTIC_DIFFUSION';

  return {
    shannonEntropy: normalizedEntropy,
    hurstExponent: hurst,
    dominantPeriod,
    spectralEnergy: totalEnergy,
    thermalVolatility: 1.0,
    regimeLabel,
  };
}

/**
 * Génération de Portefeuille Multi-Tickets Diversifiés (Rust Core HPC)
 */
export function generateDiversifiedPortfolioHpc(
  drawName: string,
  numTickets: number = 5
): PredictionPortfolioHpc {
  const normName = drawName.trim().toUpperCase();
  const kTickets = Math.max(1, Math.min(8, numTickets));
  const store = getOrCreateNativeStoreInstance();

  if (store && typeof store.generate_portfolio === 'function') {
    try {
      const port = store.generate_portfolio(normName, kTickets);
      if (port) {
        try {
          const rawFlat = readWasmField<any>(port, 'tickets_flat', []);
          const flatTickets: number[] = Array.from(rawFlat as Iterable<number>);
          const rawStrat = readWasmField<any>(port, 'strategies', []);
          const strategies: string[] = Array.from(rawStrat as Iterable<string>);
          const rawScores = readWasmField<any>(port, 'scores_flat', new Float64Array(91));
          const ticketCount = readWasmField<number>(port, 'ticket_count', 0);

          if (flatTickets.length >= 5 && ticketCount > 0) {
            const tickets: number[][] = [];
            for (let i = 0; i < ticketCount; i++) {
              tickets.push(flatTickets.slice(i * 5, (i + 1) * 5));
            }
            return {
              tickets,
              strategies,
              scores: new Float64Array(rawScores as ArrayLike<number>),
              ticketCount,
              uniqueNumbersCovered: readWasmField<number>(port, 'unique_numbers_covered', 0),
              diversityJaccardDistance: readWasmField<number>(port, 'diversity_jaccard_distance', 0.8),
              shannonEntropy: readWasmField<number>(port, 'shannon_entropy', 1.0),
              hurstExponent: readWasmField<number>(port, 'hurst_exponent', 0.5),
              confidenceScore: readWasmField<number>(port, 'confidence_score', 0.0),
              predictionMode: normalizePredictionMode(readWasmField<string>(port, 'prediction_mode', 'CALIBRATED')),
            };
          }
        } finally {
          if (typeof (port as { free?: () => void }).free === 'function') {
            (port as { free: () => void }).free();
          }
        }
      }
    } catch (e) {
      recordWasmFallback('generate_portfolio', e);
    }
  }

  // Fallback déterministe JS
  const prior = analyzeDrawHistoryHpc(drawName);
  const freqs = getStoreFrequencies(drawName);
  const gaps = getStoreCurrentGaps(drawName);
  const drawCount = getStoreDrawCount(drawName);

  if (drawCount < 5) {
    throw new Error(`INSUFFICIENT_HISTORY: historique insuffisant pour ${drawName} (minimum 5 requis)`);
  }

  const baseScores = new Float64Array(91);
  const totalBalls = Math.max(1, drawCount * 5);
  const expectedGap = 90.0 / 5.0;

  for (let n = 1; n <= 90; n++) {
    const fScore = (freqs[n] + 1.0) / (totalBalls + 90.0);
    const gRatio = gaps[n] / expectedGap;
    const gScore = Math.tanh(Math.min(3.0, gRatio) / 3.0);
    baseScores[n] = fScore * 90.0 * 0.5 + gScore * 0.5;
  }

  // Normalisation sur le simplexe marginal de 5 boules (Sum = 5.0)
  let sumB = 0;
  for (let n = 1; n <= 90; n++) sumB += baseScores[n];
  if (sumB > 0) {
    for (let n = 1; n <= 90; n++) {
      baseScores[n] = Math.min(1.0, (baseScores[n] / sumB) * 5.0);
    }
  }

  const fallbackBss = computeFallbackSkillGate(drawName);
  const useUniformMode = fallbackBss <= 0;

  const tickets: number[][] = [];
  const selectionCounts = new Int32Array(91);

  if (useUniformMode) {
    const timeline = getFallbackTimeline(normName);
    const seedBytes: number[] = [];
    for (const d of timeline?.history || []) {
      for (const w of d.winners) seedBytes.push(w);
    }
    const rng = createDeterministicLcg(fnv1a64(seedBytes));
    for (let t = 0; t < kTickets; t++) {
      const pool = Array.from({ length: 90 }, (_, i) => i + 1);
      for (let i = 0; i < 5; i++) {
        const j = i + Math.floor(rng() * (90 - i));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const ticket = pool.slice(0, 5).sort((a, b) => a - b);
      for (const n of ticket) selectionCounts[n]++;
      tickets.push(ticket);
    }
    for (let n = 1; n <= 90; n++) baseScores[n] = 5.0 / 90.0;
  } else {
    const gamma = Math.max(0.05, Math.min(0.98, (kTickets * 5) / 90));
    for (let t = 0; t < kTickets; t++) {
      const penalized = new Float64Array(baseScores);
      for (let n = 1; n <= 90; n++) {
        if (selectionCounts[n] > 0) {
          penalized[n] *= Math.exp(-gamma * selectionCounts[n]);
        }
        if (t === 2) {
          penalized[n] *= 1.0 + (Math.min(2.5, gaps[n] / expectedGap) / 2.5);
        }
      }

      const indexed: { n: number; s: number }[] = [];
      for (let n = 1; n <= 90; n++) indexed.push({ n, s: penalized[n] });
      indexed.sort((a, b) => b.s - a.s || a.n - b.n);

      const ticket = indexed.slice(0, 5).map(x => x.n).sort((a, b) => a - b);
      for (const n of ticket) selectionCounts[n]++;
      tickets.push(ticket);
    }
  }

  let uniqueCovered = 0;
  for (let n = 1; n <= 90; n++) {
    if (selectionCounts[n] > 0) uniqueCovered++;
  }

  let totalJaccard = 0;
  let pairCount = 0;
  for (let i = 0; i < tickets.length; i++) {
    for (let j = i + 1; j < tickets.length; j++) {
      const t1 = tickets[i];
      const t2 = tickets[j];
      let common = 0;
      for (const n1 of t1) {
        if (t2.includes(n1)) common++;
      }
      const unionLen = 10 - common;
      totalJaccard += 1.0 - (common / unionLen);
      pairCount++;
    }
  }
  const avgJaccard = pairCount > 0 ? totalJaccard / pairCount : 1.0;

  let survival = 1.0;
  for (const ticket of tickets) {
    const pGe3 = useUniformMode
      ? hypergeometricTail(3, 5, 5, 90)
      : poissonBinomialGe3(ticket.map(num => baseScores[num]));
    survival *= 1.0 - pGe3;
  }
  const confidence = Math.max(0, Math.min(100, (1.0 - survival) * 100.0));

  return {
    tickets,
    strategies: tickets.map((_, t) =>
      useUniformMode
        ? 'UNIFORM_RANDOM_LCG'
        : ['ATTRACTEUR_CENTRAL', 'RESONANCE_DOMINO', 'POISSON_OUTSIDERS', 'PHASE_SPECTRALE_FFT', 'EQUILIBRE_THERMODYNAMIQUE'][t % 5]
    ),
    scores: baseScores,
    ticketCount: kTickets,
    uniqueNumbersCovered: uniqueCovered,
    diversityJaccardDistance: avgJaccard,
    shannonEntropy: prior.shannonEntropy,
    hurstExponent: prior.hurstExponent,
    confidenceScore: confidence,
    predictionMode: useUniformMode ? 'UNIFORM_RANDOM' : 'CALIBRATED',
  };
}

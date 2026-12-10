/**
 * NOYAU FORENSIQUE 90 BOULES & WALK-FORWARD GÉNIQUE (RUST / WASM HPC + FALLBACK C^∞)
 *
 * Miroir exact du module Rust `crates/loto-engine/src/forensic_autopsy.rs` :
 * - `computeGeneAutopsy90Hpc` : contraste complet 5 gagnantes vs 85 non-gagnantes
 *   sur la matrice 90×K (ROC-AUC exact Mann-Whitney, d de Cohen, rang moyen,
 *   Top-18, dominance Z-score et score d'attribution continu).
 * - `computeGeneWalkForwardHpc` : évaluation longitudinale et Walk-Forward
 *   hors échantillon sur N×90×K (Brier Skill Score vs H0 = 5/90, Log-Loss,
 *   stabilité d'AUC, dérive récente et signal_counts).
 */
import {
  calibrateScoresSoftmaxMarginals,
  computeRankAuc,
} from './epigenomeBridge';
import {
  getWasmModuleInstance,
  isLotoEngineWasmReady,
  readWasmField,
  recordWasmFallback,
  type WasmDisposable,
} from './wasmRuntime';

const DOMAIN_SIZE = 90;
const TICKET_SIZE = 5;
const EPS = 1e-12;
const PROB_EPS = 1e-9;

export type GeneVerdictCode = 'STRONG_SIGNAL' | 'POSITIVE' | 'NEUTRAL' | 'NEGATIVE';

export function decodeVerdictCode(code: number): GeneVerdictCode {
  if (code === 2) return 'STRONG_SIGNAL';
  if (code === 1) return 'POSITIVE';
  if (code === 3) return 'NEGATIVE';
  return 'NEUTRAL';
}

export function encodeVerdictCode(verdict: GeneVerdictCode): number {
  if (verdict === 'STRONG_SIGNAL') return 2;
  if (verdict === 'POSITIVE') return 1;
  if (verdict === 'NEGATIVE') return 3;
  return 0;
}

export interface GeneAutopsy90HpcInput {
  matrixFlat: Float64Array;
  ensembleScores?: Float64Array;
  weights?: Float64Array;
  actualWinners: Uint8Array;
  numGenes: number;
}

export interface GeneAutopsy90HpcOutput {
  evaluatedBallsCount: number;
  winnersCount: number;
  nonWinnersCount: number;
  geneCount: number;
  zeroVarianceGeneCount: number;
  winnerMeanEnsembleRank: number;
  ensembleRocAuc: number;
  top18EnsembleHits: number;
  ensemble90: Float64Array;
  ensembleRanks90: Float64Array;
  geneMeans90: Float64Array;
  geneStds90: Float64Array;
  meanWinners: Float64Array;
  meanNonWinners: Float64Array;
  stdWinners: Float64Array;
  stdNonWinners: Float64Array;
  cohensD: Float64Array;
  rocAuc: Float64Array;
  meanWinnerRank: Float64Array;
  top18WinnerHits: Uint32Array;
  winnerDominanceCount: Uint32Array;
  attributionScore: Float64Array;
  verdictCodes: Uint8Array;
  sortedWinners: Uint8Array;
  winnerZScoresFlat: Float64Array;
  engine: 'RUST_WASM' | 'TS_FALLBACK';
}

export interface GeneWalkForwardHpcInput {
  matricesFlat: Float64Array;
  winnersFlat: Uint8Array;
  weightsFlat?: Float64Array;
  verifiedFlags?: Uint8Array;
  numDraws: number;
  numGenes: number;
}

export interface GeneWalkForwardHpcOutput {
  numDraws: number;
  numGenes: number;
  verifiedDrawsCount: number;
  meanEnsembleRocAuc: number;
  meanEnsembleBrier: number;
  uniformBrierBaseline: number;
  ensembleBrierSkillScore: number;
  meanEnsembleLogLoss: number;
  uniformLogLossBaseline: number;
  meanEnsembleWinnerRank: number;
  overallTop18HitRate: number;
  meanRocAuc: Float64Array;
  stdRocAuc: Float64Array;
  meanCohensD: Float64Array;
  meanAttributionScore: Float64Array;
  meanWinnerRank: Float64Array;
  top18HitRate: Float64Array;
  winnerDominanceRate: Float64Array;
  meanActiveWeight: Float64Array;
  aucTrendDelta: Float64Array;
  brierSkillLift: Float64Array;
  verdictCodes: Uint8Array;
  signalCountsFlat: Uint32Array;
  drawEnsembleRocAuc: Float64Array;
  drawEnsembleBrier: Float64Array;
  drawEnsembleLogLoss: Float64Array;
  drawEnsembleTop18Hits: Uint32Array;
  engine: 'RUST_WASM' | 'TS_FALLBACK';
}

interface GeneAutopsy90WasmHandle extends WasmDisposable {
  evaluated_balls_count?: number;
  winners_count?: number;
  non_winners_count?: number;
  gene_count?: number;
  zero_variance_gene_count?: number;
  winner_mean_ensemble_rank?: number;
  ensemble_roc_auc?: number;
  top18_ensemble_hits?: number;
  ensemble_90?: Iterable<number>;
  ensemble_ranks_90?: Iterable<number>;
  gene_means_90?: Iterable<number>;
  gene_stds_90?: Iterable<number>;
  mean_winners?: Iterable<number>;
  mean_non_winners?: Iterable<number>;
  std_winners?: Iterable<number>;
  std_non_winners?: Iterable<number>;
  cohens_d?: Iterable<number>;
  roc_auc?: Iterable<number>;
  mean_winner_rank?: Iterable<number>;
  top18_winner_hits?: Iterable<number>;
  winner_dominance_count?: Iterable<number>;
  attribution_score?: Iterable<number>;
  verdict_codes?: Iterable<number>;
  sorted_winners?: Iterable<number>;
  winner_z_scores_flat?: Iterable<number>;
}

interface GeneWalkForwardWasmHandle extends WasmDisposable {
  num_draws?: number;
  num_genes?: number;
  verified_draws_count?: number;
  mean_ensemble_roc_auc?: number;
  mean_ensemble_brier?: number;
  uniform_brier_baseline?: number;
  ensemble_brier_skill_score?: number;
  mean_ensemble_log_loss?: number;
  uniform_log_loss_baseline?: number;
  mean_ensemble_winner_rank?: number;
  overall_top18_hit_rate?: number;
  mean_roc_auc?: Iterable<number>;
  std_roc_auc?: Iterable<number>;
  mean_cohens_d?: Iterable<number>;
  mean_attribution_score?: Iterable<number>;
  mean_winner_rank?: Iterable<number>;
  top18_hit_rate?: Iterable<number>;
  winner_dominance_rate?: Iterable<number>;
  mean_active_weight?: Iterable<number>;
  auc_trend_delta?: Iterable<number>;
  brier_skill_lift?: Iterable<number>;
  verdict_codes?: Iterable<number>;
  signal_counts_flat?: Iterable<number>;
  draw_ensemble_roc_auc?: Iterable<number>;
  draw_ensemble_brier?: Iterable<number>;
  draw_ensemble_log_loss?: Iterable<number>;
  draw_ensemble_top18_hits?: Iterable<number>;
}

function computeDescendingRanks90(values: ArrayLike<number>): Float64Array {
  const n = values.length;
  const ranks = new Float64Array(n);
  if (n === 0) return ranks;

  const indexed: Array<{ idx: number; val: number }> = new Array(n);
  for (let i = 0; i < n; i++) {
    const v = values[i];
    indexed[i] = { idx: i, val: Number.isFinite(v) ? v : 0 };
  }
  indexed.sort((a, b) => b.val - a.val || a.idx - b.idx);

  let i = 0;
  while (i < n) {
    let j = i + 1;
    while (j < n && Math.abs(indexed[j].val - indexed[i].val) <= EPS) {
      j++;
    }
    const avgRank = 0.5 * (i + 1 + j);
    for (let k = i; k < j; k++) {
      ranks[indexed[k].idx] = avgRank;
    }
    i = j;
  }
  return ranks;
}

function meanAndPopStd(vals: ArrayLike<number>, len: number): [number, number] {
  if (len <= 0) return [0, 0];
  let sum = 0;
  for (let i = 0; i < len; i++) sum += vals[i];
  const mean = sum / len;
  let varSum = 0;
  for (let i = 0; i < len; i++) {
    const d = vals[i] - mean;
    varSum += d * d;
  }
  return [mean, Math.sqrt(Math.max(0, varSum / len))];
}

function sanitizeWinners(actualWinners: ArrayLike<number>): {
  mask: Uint8Array;
  sorted: Uint8Array;
} {
  const mask = new Uint8Array(DOMAIN_SIZE);
  const picked: number[] = [];
  for (let i = 0; i < actualWinners.length; i++) {
    const b = actualWinners[i];
    if (Number.isInteger(b) && b >= 1 && b <= DOMAIN_SIZE && mask[b - 1] === 0) {
      mask[b - 1] = 1;
      picked.push(b);
    }
  }
  picked.sort((a, b) => a - b);
  return { mask, sorted: Uint8Array.from(picked) };
}

function classifySingleDrawVerdictCode(rocAuc: number, cohensD: number): number {
  if (rocAuc >= 0.65 && cohensD >= 0.45) return 2;
  if (rocAuc >= 0.55 && cohensD > 0.1) return 1;
  if (rocAuc <= 0.42 && cohensD < -0.15) return 3;
  return 0;
}

function classifyLongitudinalVerdictCode(meanRocAuc: number, meanCohensD: number): number {
  if (meanRocAuc >= 0.62 && meanCohensD >= 0.35) return 2;
  if (meanRocAuc >= 0.54 || meanCohensD >= 0.12) return 1;
  if (meanRocAuc <= 0.44 || meanCohensD <= -0.15) return 3;
  return 0;
}

function buildEnsemble90Ts(
  cleanMatrix: Float64Array,
  ensembleScores: Float64Array,
  weights: Float64Array,
  numGenes: number
): Float64Array {
  const out = new Float64Array(DOMAIN_SIZE);
  if (ensembleScores.length === DOMAIN_SIZE) {
    for (let i = 0; i < DOMAIN_SIZE; i++) {
      const v = ensembleScores[i];
      out[i] = Number.isFinite(v) ? v : 0;
    }
    return out;
  }
  if (numGenes <= 0) return out;

  let wSum = 0;
  for (let g = 0; g < numGenes; g++) {
    const w = weights[g] ?? 0;
    if (Number.isFinite(w) && w > 0) wSum += w;
  }

  for (let b = 0; b < DOMAIN_SIZE; b++) {
    const off = b * numGenes;
    if (wSum > EPS) {
      let sSum = 0;
      for (let g = 0; g < numGenes; g++) {
        const w = weights[g] ?? 0;
        if (Number.isFinite(w) && w > 0) {
          sSum += w * cleanMatrix[off + g];
        }
      }
      out[b] = sSum / wSum;
    } else {
      let sSum = 0;
      for (let g = 0; g < numGenes; g++) {
        sSum += cleanMatrix[off + g];
      }
      out[b] = sSum / numGenes;
    }
  }
  return out;
}

function computeGeneAutopsy90TsFallback(
  matrixFlat: Float64Array,
  ensembleScores: Float64Array,
  weights: Float64Array,
  actualWinners: Uint8Array,
  numGenes: number
): GeneAutopsy90HpcOutput {
  const { mask: winnerMask, sorted: sortedWinners } = sanitizeWinners(actualWinners);
  const winnersCount = sortedWinners.length;
  const nonWinnersCount = Math.max(0, DOMAIN_SIZE - winnersCount);

  if (numGenes <= 0 || winnersCount === 0 || matrixFlat.length < DOMAIN_SIZE * numGenes) {
    return {
      evaluatedBallsCount: 0,
      winnersCount,
      nonWinnersCount,
      geneCount: Math.max(0, numGenes),
      zeroVarianceGeneCount: 0,
      winnerMeanEnsembleRank: 45.5,
      ensembleRocAuc: 0.5,
      top18EnsembleHits: 0,
      ensemble90: new Float64Array(DOMAIN_SIZE),
      ensembleRanks90: new Float64Array(DOMAIN_SIZE).fill(45.5),
      geneMeans90: new Float64Array(Math.max(0, numGenes)),
      geneStds90: new Float64Array(Math.max(0, numGenes)),
      meanWinners: new Float64Array(Math.max(0, numGenes)),
      meanNonWinners: new Float64Array(Math.max(0, numGenes)),
      stdWinners: new Float64Array(Math.max(0, numGenes)),
      stdNonWinners: new Float64Array(Math.max(0, numGenes)),
      cohensD: new Float64Array(Math.max(0, numGenes)),
      rocAuc: new Float64Array(Math.max(0, numGenes)).fill(0.5),
      meanWinnerRank: new Float64Array(Math.max(0, numGenes)).fill(45.5),
      top18WinnerHits: new Uint32Array(Math.max(0, numGenes)),
      winnerDominanceCount: new Uint32Array(Math.max(0, numGenes)),
      attributionScore: new Float64Array(Math.max(0, numGenes)),
      verdictCodes: new Uint8Array(Math.max(0, numGenes)),
      sortedWinners,
      winnerZScoresFlat: new Float64Array(0),
      engine: 'TS_FALLBACK',
    };
  }

  const cleanMatrix = new Float64Array(DOMAIN_SIZE * numGenes);
  for (let i = 0; i < DOMAIN_SIZE * numGenes; i++) {
    const v = matrixFlat[i];
    cleanMatrix[i] = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
  }

  const ensemble90 = buildEnsemble90Ts(cleanMatrix, ensembleScores, weights, numGenes);
  const ensembleRanks90 = computeDescendingRanks90(ensemble90);
  const ensembleRocAuc = computeRankAuc(ensemble90, winnerMask);

  let winnerRankSum = 0;
  let top18EnsembleHits = 0;
  for (let i = 0; i < DOMAIN_SIZE; i++) {
    if (winnerMask[i] === 1) {
      winnerRankSum += ensembleRanks90[i];
      if (ensembleRanks90[i] <= 18) top18EnsembleHits++;
    }
  }
  const winnerMeanEnsembleRank = winnerRankSum / winnersCount;

  const geneMeans90 = new Float64Array(numGenes);
  const geneStds90 = new Float64Array(numGenes);
  let zeroVarianceGeneCount = 0;
  const col90 = new Float64Array(DOMAIN_SIZE);

  for (let g = 0; g < numGenes; g++) {
    for (let b = 0; b < DOMAIN_SIZE; b++) col90[b] = cleanMatrix[b * numGenes + g];
    const [mean, std] = meanAndPopStd(col90, DOMAIN_SIZE);
    geneMeans90[g] = mean;
    geneStds90[g] = std;
    if (std <= EPS) zeroVarianceGeneCount++;
  }

  const winnerDominanceCount = new Uint32Array(numGenes);
  const winnerZScoresFlat = new Float64Array(winnersCount * numGenes);

  for (let wPos = 0; wPos < winnersCount; wPos++) {
    const bIdx = sortedWinners[wPos] - 1;
    let bestG = 0;
    let bestZ = -Infinity;
    for (let g = 0; g < numGenes; g++) {
      const val = cleanMatrix[bIdx * numGenes + g];
      const sd = geneStds90[g];
      const z = sd > EPS ? (val - geneMeans90[g]) / sd : 0;
      winnerZScoresFlat[wPos * numGenes + g] = z;
      if (z > bestZ) {
        bestZ = z;
        bestG = g;
      }
    }
    if (bestZ > 0) winnerDominanceCount[bestG]++;
  }

  const meanWinners = new Float64Array(numGenes);
  const meanNonWinners = new Float64Array(numGenes);
  const stdWinners = new Float64Array(numGenes);
  const stdNonWinners = new Float64Array(numGenes);
  const cohensD = new Float64Array(numGenes);
  const rocAuc = new Float64Array(numGenes);
  const meanWinnerRank = new Float64Array(numGenes);
  const top18WinnerHits = new Uint32Array(numGenes);
  const attributionScore = new Float64Array(numGenes);
  const verdictCodes = new Uint8Array(numGenes);

  const wVals = new Float64Array(winnersCount);
  const nwVals = new Float64Array(nonWinnersCount);

  for (let g = 0; g < numGenes; g++) {
    for (let b = 0; b < DOMAIN_SIZE; b++) col90[b] = cleanMatrix[b * numGenes + g];
    const ranks90 = computeDescendingRanks90(col90);

    let wi = 0;
    let nwi = 0;
    let wRSum = 0;
    let t18 = 0;
    for (let b = 0; b < DOMAIN_SIZE; b++) {
      if (winnerMask[b] === 1) {
        wVals[wi++] = col90[b];
        wRSum += ranks90[b];
        if (ranks90[b] <= 18) t18++;
      } else {
        nwVals[nwi++] = col90[b];
      }
    }

    const [mw, sw] = meanAndPopStd(wVals, wi);
    const [mnw, snw] = meanAndPopStd(nwVals, nwi);
    const dfW = Math.max(1, wi - 1);
    const dfNw = Math.max(1, nwi - 1);
    const denomDf = Math.max(1, wi + nwi - 2);
    const pooledVar = (dfW * sw * sw + dfNw * snw * snw) / denomDf;
    const pooledStd = Math.sqrt(Math.max(0, pooledVar));
    const d =
      pooledStd > EPS
        ? (mw - mnw) / pooledStd
        : Math.abs(mw - mnw) > EPS && geneStds90[g] > EPS
          ? (mw - mnw) / geneStds90[g]
          : 0;
    const auc = computeRankAuc(col90, winnerMask);
    const mRank = wRSum / Math.max(1, wi);
    const attr = ((auc - 0.5) * 2.0 + Math.tanh(d * 0.5)) * 0.5;

    meanWinners[g] = mw;
    meanNonWinners[g] = mnw;
    stdWinners[g] = sw;
    stdNonWinners[g] = snw;
    cohensD[g] = d;
    rocAuc[g] = auc;
    meanWinnerRank[g] = mRank;
    top18WinnerHits[g] = t18;
    attributionScore[g] = attr;
    verdictCodes[g] = classifySingleDrawVerdictCode(auc, d);
  }

  return {
    evaluatedBallsCount: DOMAIN_SIZE,
    winnersCount,
    nonWinnersCount,
    geneCount: numGenes,
    zeroVarianceGeneCount,
    winnerMeanEnsembleRank,
    ensembleRocAuc,
    top18EnsembleHits,
    ensemble90,
    ensembleRanks90,
    geneMeans90,
    geneStds90,
    meanWinners,
    meanNonWinners,
    stdWinners,
    stdNonWinners,
    cohensD,
    rocAuc,
    meanWinnerRank,
    top18WinnerHits,
    winnerDominanceCount,
    attributionScore,
    verdictCodes,
    sortedWinners,
    winnerZScoresFlat,
    engine: 'TS_FALLBACK',
  };
}

/**
 * Exécute l'autopsie 90×K sur un tirage unique via Rust/WASM (ou fallback TypeScript exact).
 */
export function computeGeneAutopsy90Hpc(
  input: GeneAutopsy90HpcInput
): GeneAutopsy90HpcOutput {
  const emptyEns = input.ensembleScores ?? new Float64Array(0);
  const emptyWeights = input.weights ?? new Float64Array(0);

  const wasmMod = getWasmModuleInstance();
  if (
    isLotoEngineWasmReady() &&
    typeof wasmMod?.compute_gene_autopsy_90_wasm === 'function'
  ) {
    let res: GeneAutopsy90WasmHandle | null = null;
    try {
      const handle = wasmMod.compute_gene_autopsy_90_wasm(
        input.matrixFlat,
        emptyEns,
        emptyWeights,
        input.actualWinners,
        input.numGenes
      ) as GeneAutopsy90WasmHandle;
      res = handle;
      if (!handle) {
        throw new Error('compute_gene_autopsy_90_wasm returned null');
      }
      return {
        evaluatedBallsCount: Number(readWasmField(handle, 'evaluated_balls_count', 0)),
        winnersCount: Number(readWasmField(handle, 'winners_count', 0)),
        nonWinnersCount: Number(readWasmField(handle, 'non_winners_count', 0)),
        geneCount: Number(readWasmField(handle, 'gene_count', input.numGenes)),
        zeroVarianceGeneCount: Number(readWasmField(handle, 'zero_variance_gene_count', 0)),
        winnerMeanEnsembleRank: Number(readWasmField(handle, 'winner_mean_ensemble_rank', 45.5)),
        ensembleRocAuc: Number(readWasmField(handle, 'ensemble_roc_auc', 0.5)),
        top18EnsembleHits: Number(readWasmField(handle, 'top18_ensemble_hits', 0)),
        ensemble90: Float64Array.from(readWasmField(handle, 'ensemble_90', [])),
        ensembleRanks90: Float64Array.from(readWasmField(handle, 'ensemble_ranks_90', [])),
        geneMeans90: Float64Array.from(readWasmField(handle, 'gene_means_90', [])),
        geneStds90: Float64Array.from(readWasmField(handle, 'gene_stds_90', [])),
        meanWinners: Float64Array.from(readWasmField(handle, 'mean_winners', [])),
        meanNonWinners: Float64Array.from(readWasmField(handle, 'mean_non_winners', [])),
        stdWinners: Float64Array.from(readWasmField(handle, 'std_winners', [])),
        stdNonWinners: Float64Array.from(readWasmField(handle, 'std_non_winners', [])),
        cohensD: Float64Array.from(readWasmField(handle, 'cohens_d', [])),
        rocAuc: Float64Array.from(readWasmField(handle, 'roc_auc', [])),
        meanWinnerRank: Float64Array.from(readWasmField(handle, 'mean_winner_rank', [])),
        top18WinnerHits: Uint32Array.from(readWasmField(handle, 'top18_winner_hits', [])),
        winnerDominanceCount: Uint32Array.from(readWasmField(handle, 'winner_dominance_count', [])),
        attributionScore: Float64Array.from(readWasmField(handle, 'attribution_score', [])),
        verdictCodes: Uint8Array.from(readWasmField(handle, 'verdict_codes', [])),
        sortedWinners: Uint8Array.from(readWasmField(handle, 'sorted_winners', [])),
        winnerZScoresFlat: Float64Array.from(readWasmField(handle, 'winner_z_scores_flat', [])),
        engine: 'RUST_WASM',
      };
    } catch (e) {
      recordWasmFallback('compute_gene_autopsy_90_wasm', e);
    } finally {
      if (res && typeof res.free === 'function') {
        try {
          res.free();
        } catch {
          // Ignore double-free
        }
      }
    }
  }

  return computeGeneAutopsy90TsFallback(
    input.matrixFlat,
    emptyEns,
    emptyWeights,
    input.actualWinners,
    input.numGenes
  );
}

function computeBrierAndLogLoss90(
  scores90: ArrayLike<number>,
  winnerMask: Uint8Array
): [number, number] {
  const probs = calibrateScoresSoftmaxMarginals(scores90, 1.0);
  let brierSum = 0;
  let logLossSum = 0;
  for (let b = 0; b < DOMAIN_SIZE; b++) {
    const rawP = probs[b] ?? TICKET_SIZE / DOMAIN_SIZE;
    const p = Math.max(PROB_EPS, Math.min(1.0 - PROB_EPS, rawP));
    const y = winnerMask[b] === 1 ? 1.0 : 0.0;
    const diff = p - y;
    brierSum += diff * diff;
    logLossSum -= y * Math.log(p) + (1.0 - y) * Math.log(1.0 - p);
  }
  return [brierSum / DOMAIN_SIZE, logLossSum / DOMAIN_SIZE];
}

/**
 * Évaluation longitudinale et Walk-Forward hors échantillon sur N×90×K
 * via Rust/WASM (ou fallback TypeScript de parité exacte).
 */
export function computeGeneWalkForwardHpc(
  input: GeneWalkForwardHpcInput
): GeneWalkForwardHpcOutput {
  const weightsFlat = input.weightsFlat ?? new Float64Array(0);
  const verifiedFlags = input.verifiedFlags ?? new Uint8Array(0);

  const wasmMod = getWasmModuleInstance();
  if (
    isLotoEngineWasmReady() &&
    typeof wasmMod?.compute_gene_walk_forward_wasm === 'function'
  ) {
    let res: GeneWalkForwardWasmHandle | null = null;
    try {
      const handle = wasmMod.compute_gene_walk_forward_wasm(
        input.matricesFlat,
        input.winnersFlat,
        weightsFlat,
        verifiedFlags,
        input.numDraws,
        input.numGenes
      ) as GeneWalkForwardWasmHandle;
      res = handle;
      if (!handle) {
        throw new Error('compute_gene_walk_forward_wasm returned null');
      }
      return {
        numDraws: Number(readWasmField(handle, 'num_draws', 0)),
        numGenes: Number(readWasmField(handle, 'num_genes', input.numGenes)),
        verifiedDrawsCount: Number(readWasmField(handle, 'verified_draws_count', 0)),
        meanEnsembleRocAuc: Number(readWasmField(handle, 'mean_ensemble_roc_auc', 0.5)),
        meanEnsembleBrier: Number(readWasmField(handle, 'mean_ensemble_brier', 0)),
        uniformBrierBaseline: Number(readWasmField(handle, 'uniform_brier_baseline', 0)),
        ensembleBrierSkillScore: Number(readWasmField(handle, 'ensemble_brier_skill_score', 0)),
        meanEnsembleLogLoss: Number(readWasmField(handle, 'mean_ensemble_log_loss', 0)),
        uniformLogLossBaseline: Number(readWasmField(handle, 'uniform_log_loss_baseline', 0)),
        meanEnsembleWinnerRank: Number(readWasmField(handle, 'mean_ensemble_winner_rank', 45.5)),
        overallTop18HitRate: Number(readWasmField(handle, 'overall_top18_hit_rate', 0)),
        meanRocAuc: Float64Array.from(readWasmField(handle, 'mean_roc_auc', [])),
        stdRocAuc: Float64Array.from(readWasmField(handle, 'std_roc_auc', [])),
        meanCohensD: Float64Array.from(readWasmField(handle, 'mean_cohens_d', [])),
        meanAttributionScore: Float64Array.from(readWasmField(handle, 'mean_attribution_score', [])),
        meanWinnerRank: Float64Array.from(readWasmField(handle, 'mean_winner_rank', [])),
        top18HitRate: Float64Array.from(readWasmField(handle, 'top18_hit_rate', [])),
        winnerDominanceRate: Float64Array.from(readWasmField(handle, 'winner_dominance_rate', [])),
        meanActiveWeight: Float64Array.from(readWasmField(handle, 'mean_active_weight', [])),
        aucTrendDelta: Float64Array.from(readWasmField(handle, 'auc_trend_delta', [])),
        brierSkillLift: Float64Array.from(readWasmField(handle, 'brier_skill_lift', [])),
        verdictCodes: Uint8Array.from(readWasmField(handle, 'verdict_codes', [])),
        signalCountsFlat: Uint32Array.from(readWasmField(handle, 'signal_counts_flat', [])),
        drawEnsembleRocAuc: Float64Array.from(readWasmField(handle, 'draw_ensemble_roc_auc', [])),
        drawEnsembleBrier: Float64Array.from(readWasmField(handle, 'draw_ensemble_brier', [])),
        drawEnsembleLogLoss: Float64Array.from(readWasmField(handle, 'draw_ensemble_log_loss', [])),
        drawEnsembleTop18Hits: Uint32Array.from(readWasmField(handle, 'draw_ensemble_top18_hits', [])),
        engine: 'RUST_WASM',
      };
    } catch (e) {
      recordWasmFallback('compute_gene_walk_forward_wasm', e);
    } finally {
      if (res && typeof res.free === 'function') {
        try {
          res.free();
        } catch {
          // Ignore double-free
        }
      }
    }
  }

  const uniformP = TICKET_SIZE / DOMAIN_SIZE;
  const uniformBrier = uniformP * (1.0 - uniformP);
  const uniformLogLoss =
    -(uniformP * Math.log(uniformP) + (1.0 - uniformP) * Math.log(1.0 - uniformP));

  const K = Math.max(0, input.numGenes);
  const strideM = DOMAIN_SIZE * K;
  const effectiveDraws =
    K === 0
      ? 0
      : Math.min(
          input.numDraws,
          Math.floor(input.matricesFlat.length / Math.max(1, strideM)),
          Math.floor(input.winnersFlat.length / TICKET_SIZE)
        );

  if (effectiveDraws === 0 || K === 0) {
    return {
      numDraws: 0,
      numGenes: K,
      verifiedDrawsCount: 0,
      meanEnsembleRocAuc: 0.5,
      meanEnsembleBrier: uniformBrier,
      uniformBrierBaseline: uniformBrier,
      ensembleBrierSkillScore: 0,
      meanEnsembleLogLoss: uniformLogLoss,
      uniformLogLossBaseline: uniformLogLoss,
      meanEnsembleWinnerRank: 45.5,
      overallTop18HitRate: 0,
      meanRocAuc: new Float64Array(K).fill(0.5),
      stdRocAuc: new Float64Array(K),
      meanCohensD: new Float64Array(K),
      meanAttributionScore: new Float64Array(K),
      meanWinnerRank: new Float64Array(K).fill(45.5),
      top18HitRate: new Float64Array(K),
      winnerDominanceRate: new Float64Array(K),
      meanActiveWeight: new Float64Array(K),
      aucTrendDelta: new Float64Array(K),
      brierSkillLift: new Float64Array(K),
      verdictCodes: new Uint8Array(K),
      signalCountsFlat: new Uint32Array(K * 4),
      drawEnsembleRocAuc: new Float64Array(0),
      drawEnsembleBrier: new Float64Array(0),
      drawEnsembleLogLoss: new Float64Array(0),
      drawEnsembleTop18Hits: new Uint32Array(0),
      engine: 'TS_FALLBACK',
    };
  }

  let verifiedDrawsCount = 0;
  let sumEnsAuc = 0;
  let sumEnsBrier = 0;
  let sumEnsLl = 0;
  let sumEnsRank = 0;
  let sumEnsTop18 = 0;
  let totalWinnerSlots = 0;

  const drawEnsembleRocAuc = new Float64Array(effectiveDraws);
  const drawEnsembleBrier = new Float64Array(effectiveDraws);
  const drawEnsembleLogLoss = new Float64Array(effectiveDraws);
  const drawEnsembleTop18Hits = new Uint32Array(effectiveDraws);

  const aucSeries = new Float64Array(K * effectiveDraws);
  const sumD = new Float64Array(K);
  const sumAttr = new Float64Array(K);
  const sumRank = new Float64Array(K);
  const sumTop18 = new Uint32Array(K);
  const sumDom = new Uint32Array(K);
  const sumWeight = new Float64Array(K);
  const sumGeneBrier = new Float64Array(K);
  const signalCountsFlat = new Uint32Array(K * 4);

  const col90 = new Float64Array(DOMAIN_SIZE);
  const emptyEns = new Float64Array(0);
  const emptyW = new Float64Array(0);

  for (let t = 0; t < effectiveDraws; t++) {
    if ((verifiedFlags[t] ?? 0) !== 0) verifiedDrawsCount++;

    const mStart = t * strideM;
    const mSlice = input.matricesFlat.subarray(mStart, mStart + strideM);
    const wStart = t * TICKET_SIZE;
    const winnersSlice = input.winnersFlat.subarray(wStart, wStart + TICKET_SIZE);

    const drawWeights =
      weightsFlat.length >= (t + 1) * K
        ? weightsFlat.subarray(t * K, (t + 1) * K)
        : weightsFlat.length >= K
          ? weightsFlat.subarray(0, K)
          : emptyW;

    const core = computeGeneAutopsy90TsFallback(
      mSlice,
      emptyEns,
      drawWeights,
      winnersSlice,
      K
    );
    const { mask: winnerMask } = sanitizeWinners(winnersSlice);
    const [ensBrier, ensLl] = computeBrierAndLogLoss90(core.ensemble90, winnerMask);

    sumEnsAuc += core.ensembleRocAuc;
    sumEnsBrier += ensBrier;
    sumEnsLl += ensLl;
    sumEnsRank += core.winnerMeanEnsembleRank;
    sumEnsTop18 += core.top18EnsembleHits;
    totalWinnerSlots += Math.max(1, core.winnersCount);

    drawEnsembleRocAuc[t] = core.ensembleRocAuc;
    drawEnsembleBrier[t] = ensBrier;
    drawEnsembleLogLoss[t] = ensLl;
    drawEnsembleTop18Hits[t] = core.top18EnsembleHits;

    for (let g = 0; g < K; g++) {
      aucSeries[g * effectiveDraws + t] = core.rocAuc[g];
      sumD[g] += core.cohensD[g];
      sumAttr[g] += core.attributionScore[g];
      sumRank[g] += core.meanWinnerRank[g];
      sumTop18[g] += core.top18WinnerHits[g];
      sumDom[g] += core.winnerDominanceCount[g];
      sumWeight[g] += drawWeights[g] ?? 0;

      const vc = core.verdictCodes[g];
      if (vc === 2) signalCountsFlat[g * 4] += 1;
      else if (vc === 1) signalCountsFlat[g * 4 + 1] += 1;
      else if (vc === 3) signalCountsFlat[g * 4 + 3] += 1;
      else signalCountsFlat[g * 4 + 2] += 1;

      for (let b = 0; b < DOMAIN_SIZE; b++) {
        const v = mSlice[b * K + g];
        col90[b] = Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
      }
      const [gBrier] = computeBrierAndLogLoss90(col90, winnerMask);
      sumGeneBrier[g] += gBrier;
    }
  }

  const slotsF = Math.max(1, totalWinnerSlots);
  const meanRocAuc = new Float64Array(K);
  const stdRocAuc = new Float64Array(K);
  const meanCohensD = new Float64Array(K);
  const meanAttributionScore = new Float64Array(K);
  const meanWinnerRank = new Float64Array(K);
  const top18HitRate = new Float64Array(K);
  const winnerDominanceRate = new Float64Array(K);
  const meanActiveWeight = new Float64Array(K);
  const aucTrendDelta = new Float64Array(K);
  const brierSkillLift = new Float64Array(K);
  const verdictCodes = new Uint8Array(K);

  for (let g = 0; g < K; g++) {
    const series = aucSeries.subarray(g * effectiveDraws, (g + 1) * effectiveDraws);
    const [mAuc, sAuc] = meanAndPopStd(series, effectiveDraws);
    const mD = sumD[g] / effectiveDraws;
    meanRocAuc[g] = mAuc;
    stdRocAuc[g] = sAuc;
    meanCohensD[g] = mD;
    meanAttributionScore[g] = sumAttr[g] / effectiveDraws;
    meanWinnerRank[g] = sumRank[g] / effectiveDraws;
    top18HitRate[g] = sumTop18[g] / slotsF;
    winnerDominanceRate[g] = sumDom[g] / slotsF;
    meanActiveWeight[g] = sumWeight[g] / effectiveDraws;
    brierSkillLift[g] = 1.0 - sumGeneBrier[g] / effectiveDraws / uniformBrier;
    verdictCodes[g] = classifyLongitudinalVerdictCode(mAuc, mD);

    if (effectiveDraws >= 2) {
      const mid = Math.floor(effectiveDraws / 2);
      let oldSum = 0;
      for (let t = 0; t < mid; t++) oldSum += series[t];
      let newSum = 0;
      for (let t = mid; t < effectiveDraws; t++) newSum += series[t];
      aucTrendDelta[g] = newSum / (effectiveDraws - mid) - oldSum / mid;
    }
  }

  const meanEnsembleBrier = sumEnsBrier / effectiveDraws;
  const ensembleBrierSkillScore = 1.0 - meanEnsembleBrier / uniformBrier;

  return {
    numDraws: effectiveDraws,
    numGenes: K,
    verifiedDrawsCount,
    meanEnsembleRocAuc: sumEnsAuc / effectiveDraws,
    meanEnsembleBrier,
    uniformBrierBaseline: uniformBrier,
    ensembleBrierSkillScore,
    meanEnsembleLogLoss: sumEnsLl / effectiveDraws,
    uniformLogLossBaseline: uniformLogLoss,
    meanEnsembleWinnerRank: sumEnsRank / effectiveDraws,
    overallTop18HitRate: sumEnsTop18 / slotsF,
    meanRocAuc,
    stdRocAuc,
    meanCohensD,
    meanAttributionScore,
    meanWinnerRank,
    top18HitRate,
    winnerDominanceRate,
    meanActiveWeight,
    aucTrendDelta,
    brierSkillLift,
    verdictCodes,
    signalCountsFlat,
    drawEnsembleRocAuc,
    drawEnsembleBrier,
    drawEnsembleLogLoss,
    drawEnsembleTop18Hits,
    engine: 'TS_FALLBACK',
  };
}

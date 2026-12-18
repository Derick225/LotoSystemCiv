/**
 * CALIBRATION WALK-FORWARD OOF, HOLDOUT, BLOCK BOOTSTRAP & STACKING L2 (RUST / WASM + FALLBACK C^∞)
 */
import { parseDateSafely } from '../../utils/dateUtils';
import { getMirrorNumber, getComplement90 } from '../../constants';
import {
  getWasmModuleInstance,
  isLotoEngineWasmReady,
  readWasmField,
  recordWasmFallback,
} from './wasmRuntime';
import {
  type FallbackDraw,
  getFallbackTimeline,
  getOrCreateNativeStoreInstance,
} from './inMemoryStoreBridge';
import { AlgoKey, type AlgoWeights } from '../../shared/prediction.types';

export interface DecileCalibrationBucket {
  decile: number;
  meanPredicted: number;
  meanObserved: number;
  count: number;
}

export interface CalibrationReportHpc {
  brierScore: number;
  brierSkillScore: number;
  plattAlpha: number;
  plattBeta: number;
  empiricalReliabilityScore: number;
  evaluatedWindows: number;
  calibrationQualityLabel: string;
  logLoss: number;
  ece: number;
  liftVsRandom: number;
  meanHits: number;
  holdoutBrierSkillScore: number;
  holdoutDraws: number;
  blockBootstrapBssMean: number;
  blockBootstrapBssStd: number;
  decileCalibration: DecileCalibrationBucket[];
  channelWeights?: Record<string, number>;
  oofMetaChannelWeights?: Record<string, number>;
}

const UNIFORM_BRIER_BENCHMARK = (5.0 * 85.0) / (90.0 * 90.0);

function projectToMarginalSimplex(scores: Float64Array, targetSum: number = 5.0): void {
  let sum = 0.0;
  for (let n = 1; n <= 90; n++) sum += scores[n];
  if (sum <= 0.0) return;
  for (let n = 1; n <= 90; n++) {
    scores[n] = Math.max(0.0, Math.min(1.0, (scores[n] / sum) * targetSum));
  }
  let clampedSum = 0.0;
  for (let n = 1; n <= 90; n++) clampedSum += scores[n];
  if (clampedSum > 0.0 && Math.abs(clampedSum - targetSum) > 1e-6) {
    const renorm = targetSum / clampedSum;
    for (let n = 1; n <= 90; n++) {
      scores[n] = Math.max(0.0, Math.min(1.0, scores[n] * renorm));
    }
  }
}

function logitProb(p: number): number {
  const pc = Math.max(1e-9, Math.min(1.0 - 1e-9, p));
  return Math.log(pc / (1.0 - pc));
}

function applyLogisticPlattSimplex(probs: Float64Array, alpha: number, beta: number): void {
  for (let n = 1; n <= 90; n++) {
    const z = Math.max(-20.0, Math.min(20.0, alpha * logitProb(probs[n]) + beta));
    probs[n] = 1.0 / (1.0 + Math.exp(-z));
  }
  projectToMarginalSimplex(probs, 5.0);
}

export const OOF_CHANNEL_NAMES = [
  'freq',
  'gap',
  'mom',
  'markov',
  'coocc',
  'spatial',
  'harmonic',
  'machine_bayes',
] as const;

export type OofChannelName = (typeof OOF_CHANNEL_NAMES)[number];

const NUM_OOF_CHANNELS = OOF_CHANNEL_NAMES.length;
const OOF_CHANNEL_INDEX: Record<OofChannelName, number> = {
  freq: 0,
  gap: 1,
  mom: 2,
  markov: 3,
  coocc: 4,
  spatial: 5,
  harmonic: 6,
  machine_bayes: 7,
};

/**
 * Mapping exhaustif des 24 gènes canoniques (`AlgoKey`) vers les 8 méta-canaux OOF orthogonaux.
 * Typé `Record<AlgoKey, OofChannelName>` pour garantir à la compilation qu'aucun gène actif
 * ne reste non mappé ou mappé vers une ancienne clé obsolète.
 */
export const ALGO_TO_OOF_CHANNEL_MAP: Readonly<Record<AlgoKey, OofChannelName>> = {
  [AlgoKey.FREQUENCY]: 'freq',
  [AlgoKey.GAPS]: 'gap',
  [AlgoKey.SPECTRAL]: 'spatial',
  [AlgoKey.MARKOV]: 'markov',
  [AlgoKey.BAYES]: 'machine_bayes',
  [AlgoKey.MOMENTUM]: 'mom',
  [AlgoKey.AFFINITY]: 'coocc',
  [AlgoKey.SPATIAL]: 'spatial',
  [AlgoKey.TEMPORAL]: 'mom',
  [AlgoKey.FRACTAL]: 'spatial',
  [AlgoKey.SHADOW_PROBABILITY]: 'harmonic',
  [AlgoKey.NETWORK_CORRELATION]: 'coocc',
  [AlgoKey.ECHO_STATE]: 'mom',
  [AlgoKey.GAP_SEQUENCE]: 'gap',
  [AlgoKey.DERIVED_NEIGHBOR]: 'coocc',
  [AlgoKey.GAP_PATTERN]: 'gap',
  [AlgoKey.SEQUENCE_PATTERN]: 'markov',
  [AlgoKey.GAP_CADENCE]: 'gap',
  [AlgoKey.GAP_TREND]: 'gap',
  [AlgoKey.INTER_MONTHLY_RESONANCE]: 'harmonic',
  [AlgoKey.ISOLATION_ANOMALY]: 'harmonic',
  [AlgoKey.GAP_BAND_SEQUENCE]: 'gap',
  [AlgoKey.MACHINE_TRANSFER]: 'machine_bayes',
  [AlgoKey.JACCARD]: 'coocc',
};

const CANONICAL_ALGO_KEY_SET = new Set<string>(Object.values(AlgoKey));

export function buildPriorChannelWeights(
  channelWeightsOverride?: Record<string, number>
): Float64Array {
  const weights = new Float64Array(NUM_OOF_CHANNELS);
  const uniform = 1.0 / NUM_OOF_CHANNELS;
  if (!channelWeightsOverride || typeof channelWeightsOverride !== 'object') {
    weights.fill(uniform);
    return weights;
  }

  const raw = new Float64Array(NUM_OOF_CHANNELS);
  const getW = (k: string): number => {
    const val = Number(channelWeightsOverride[k]);
    return Number.isFinite(val) && val > 0 ? val : 0;
  };

  // Projection exacte des 24 gènes canoniques vers les 8 méta-canaux OOF
  for (const algoKey of Object.values(AlgoKey)) {
    const targetChannel = ALGO_TO_OOF_CHANNEL_MAP[algoKey];
    raw[OOF_CHANNEL_INDEX[targetChannel]] += getW(algoKey);
  }

  // Prise en charge directe des clés de méta-canaux OOF non présentes dans AlgoKey
  // (évite le double-comptage de 'gap', 'markov' et 'spatial' qui existent dans AlgoKey)
  for (let k = 0; k < NUM_OOF_CHANNELS; k++) {
    const channelName = OOF_CHANNEL_NAMES[k];
    if (!CANONICAL_ALGO_KEY_SET.has(channelName)) {
      raw[k] += getW(channelName);
    }
  }

  let total = 0;
  for (let k = 0; k < NUM_OOF_CHANNELS; k++) total += raw[k];
  if (total <= 1e-9) {
    weights.fill(uniform);
    return weights;
  }

  // Lissage continu vers uniforme (évite qu'un poids à 0 n'éteigne définitivement un canal avant apprentissage OOF)
  const priorMix = 0.25;
  for (let k = 0; k < NUM_OOF_CHANNELS; k++) {
    weights[k] = (1.0 - priorMix) * (raw[k] / total) + priorMix * uniform;
  }
  return weights;
}

/**
 * Ferme la boucle OOF → 24 gènes canoniques (`AlgoKey`) :
 * module continûment les poids de base selon le ratio (w_oof / w_prior) pondéré par
 * l'estimation Empirical-Bayes `skillShrinkage` (λ ∈ [0, 1]).
 * Lorsque λ = 0 (bruit i.i.d. ou historique insuffisant), les poids restent inchangés.
 * Préserve strictement les poids nuls et `MACHINE_TRANSFER = 0` sans signal machine.
 */
export function applyOofChannelWeightsToAlgoWeights(
  baseWeights: AlgoWeights,
  walkForwardCalibration: CalibrationReportHpc | null | undefined,
  skillShrinkage: number,
  hasMachineSignal: boolean
): AlgoWeights {
  const out: AlgoWeights = { ...baseWeights };
  const allKeys = Object.values(AlgoKey);

  let activeSum = 0;
  for (const key of allKeys) {
    if (key === AlgoKey.MACHINE_TRANSFER && !hasMachineSignal) {
      out[key] = 0;
      continue;
    }
    const raw = Number(baseWeights[key]);
    const clean = Number.isFinite(raw) && raw > 0 ? raw : 0;
    out[key] = clean;
    activeSum += clean;
  }

  if (activeSum <= 1e-12) {
    return out;
  }
  for (const key of allKeys) {
    if (out[key] > 0) out[key] /= activeSum;
  }

  const lambda = Math.max(0, Math.min(1, Number.isFinite(skillShrinkage) ? skillShrinkage : 0));
  const oofMeta =
    walkForwardCalibration?.oofMetaChannelWeights ?? walkForwardCalibration?.channelWeights;
  if (!walkForwardCalibration || walkForwardCalibration.evaluatedWindows <= 0 || lambda <= 0 || !oofMeta) {
    return out;
  }

  const hasValidMeta = OOF_CHANNEL_NAMES.some((ch) => {
    const v = Number(oofMeta[ch]);
    return Number.isFinite(v) && v >= 0;
  });
  if (!hasValidMeta) {
    return out;
  }

  const priorMeta = buildPriorChannelWeights(out as Record<string, number>);
  const modulated: AlgoWeights = { ...out };
  let modulatedSum = 0;

  for (const key of allKeys) {
    const wBase = out[key];
    if (wBase <= 0) {
      modulated[key] = 0;
      continue;
    }
    const ch = ALGO_TO_OOF_CHANNEL_MAP[key];
    const priorW = priorMeta[OOF_CHANNEL_INDEX[ch]];
    const learnedW = Number(oofMeta[ch]);
    const ratio = Number.isFinite(learnedW) && learnedW >= 0 && priorW > 1e-12 ? learnedW / priorW : 1.0;
    const multiplier = (1.0 - lambda) * 1.0 + lambda * ratio;
    const nextW = Math.max(0, wBase * multiplier);
    modulated[key] = nextW;
    modulatedSum += nextW;
  }

  if (modulatedSum <= 1e-12) {
    return out;
  }
  for (const key of allKeys) {
    modulated[key] = modulated[key] > 0 ? modulated[key] / modulatedSum : 0;
  }
  return modulated;
}

/**
 * Extraction OOF strictement causale sur 8 canaux orthogonaux :
 * [0] Fréquence Jeffreys, [1] Risque Écart (Weibull-Tanh), [2] Momentum exponentiel,
 * [3] Transitions Markov ordre 1, [4] Co-occurrence, [5] Résonance circulaire spatiale,
 * [6] Harmoniques Miroir & Complément-91, [7] Bayésien Beta-Binomial + Transfert Machine pondéré par couverture.
 */
function computeOofChannelVectors(training: FallbackDraw[]): Float64Array[] {
  const nTrain = training.length;
  const stride = 91;
  const laplacePrior = 5.0 / 90.0;

  if (nTrain === 0) {
    return Array.from({ length: NUM_OOF_CHANNELS }, () => {
      const ch = new Float64Array(stride);
      for (let n = 1; n <= 90; n++) ch[n] = laplacePrior;
      return ch;
    });
  }

  const freqs = new Int32Array(stride);
  const gaps = new Int32Array(stride);
  const lastSeen = new Uint8Array(stride);
  const momentum = new Float64Array(stride);
  const markovCounts = new Float64Array(stride);
  const cooccCounts = new Float64Array(stride);
  const harmonicCounts = new Float64Array(stride);
  const machineTransferCounts = new Float64Array(stride);

  const tauMomentum = Math.max(2.0, Math.sqrt(nTrain));
  const tauHarmonic = Math.sqrt(3.0);
  const lastDraw = training[nTrain - 1];
  const lastWinnerMask = new Uint8Array(stride);
  const lastWinners: number[] = [];
  for (let i = 0; i < lastDraw.winners.length; i++) {
    const w = lastDraw.winners[i];
    if (w >= 1 && w <= 90 && !lastWinnerMask[w]) {
      lastWinnerMask[w] = 1;
      lastWinners.push(w);
    }
  }
  const lastMachineMask = new Uint8Array(stride);
  let hasLastMachine = false;
  const rawLastMachine = lastDraw.machine || [];
  for (let i = 0; i < rawLastMachine.length; i++) {
    const m = rawLastMachine[i];
    if (m >= 1 && m <= 90) {
      lastMachineMask[m] = 1;
      hasLastMachine = true;
    }
  }

  let totalMomentum = 0.0;
  let totalMarkovHits = 0.0;
  let totalCooccHits = 0.0;
  let totalHarmonicHits = 0.0;
  let totalMachineCarry = 0.0;
  let machinePresentDraws = 0;

  for (let d = 0; d < nTrain; d++) {
    const draw = training[nTrain - 1 - d];
    const decay = Math.exp(-d / tauMomentum);
    const drawMachine = draw.machine;
    const hasDrawMachine = Array.isArray(drawMachine) && drawMachine.length > 0;
    if (hasDrawMachine) {
      machinePresentDraws++;
    }

    const drawWinners = draw.winners;
    let overlapWithLast = 0;
    if (d >= 1 && lastWinners.length > 0) {
      for (let i = 0; i < drawWinners.length; i++) {
        const w = drawWinners[i];
        if (w >= 1 && w <= 90 && lastWinnerMask[w]) overlapWithLast++;
      }
    }

    if (d < 5) {
      const hDecay = Math.exp(-d / tauHarmonic);
      for (let i = 0; i < drawWinners.length; i++) {
        const w = drawWinners[i];
        if (w >= 1 && w <= 90) {
          const mirror = getMirrorNumber(w);
          const comp = getComplement90(w);
          if (mirror >= 1 && mirror <= 90) {
            harmonicCounts[mirror] += hDecay;
            totalHarmonicHits += hDecay;
          }
          if (comp >= 1 && comp <= 90) {
            harmonicCounts[comp] += hDecay;
            totalHarmonicHits += hDecay;
          }
        }
      }
    }

    for (let i = 0; i < drawWinners.length; i++) {
      const w = drawWinners[i];
      if (w >= 1 && w <= 90) {
        freqs[w]++;
        momentum[w] += decay;
        totalMomentum += decay;
        if (!lastSeen[w]) {
          gaps[w] = d;
          lastSeen[w] = 1;
        }
        if (overlapWithLast > 0) {
          cooccCounts[w] += overlapWithLast;
          totalCooccHits += overlapWithLast;
        }
      }
    }

    if (d >= 1 && d < nTrain) {
      const nextDraw = training[nTrain - d];
      if (lastWinners.length > 0 && overlapWithLast > 0) {
        const nextWinners = nextDraw.winners;
        for (let i = 0; i < nextWinners.length; i++) {
          const wNext = nextWinners[i];
          if (wNext >= 1 && wNext <= 90) {
            markovCounts[wNext] += overlapWithLast;
            totalMarkovHits += overlapWithLast;
          }
        }
      }
      if (hasLastMachine && hasDrawMachine) {
        let macOverlap = 0;
        for (let i = 0; i < drawMachine!.length; i++) {
          const mPrev = drawMachine![i];
          if (mPrev >= 1 && mPrev <= 90 && lastMachineMask[mPrev]) macOverlap++;
        }
        if (macOverlap > 0) {
          const nextWinners = nextDraw.winners;
          for (let i = 0; i < nextWinners.length; i++) {
            const wNext = nextWinners[i];
            if (wNext >= 1 && wNext <= 90) {
              machineTransferCounts[wNext] += macOverlap;
              totalMachineCarry += macOverlap;
            }
          }
        }
      }
    }
  }

  for (let n = 1; n <= 90; n++) {
    if (!lastSeen[n]) gaps[n] = nTrain;
  }

  const totalBalls = Math.max(5.0, nTrain * 5.0);
  const expectedGap = 90.0 / 5.0;
  const twoSigmaSq = 2.0 * (90.0 / 25.0);
  const machineCoverage = nTrain > 0 ? machinePresentDraws / nTrain : 0.0;
  const bayesAlpha0 = 5.0;
  const bayesBeta0 = 85.0;

  const chFreq = new Float64Array(stride);
  const chGap = new Float64Array(stride);
  const chMom = new Float64Array(stride);
  const chMarkov = new Float64Array(stride);
  const chCoocc = new Float64Array(stride);
  const chSpatial = new Float64Array(stride);
  const chHarmonic = new Float64Array(stride);
  const chMachineBayes = new Float64Array(stride);

  for (let n = 1; n <= 90; n++) {
    chFreq[n] = (freqs[n] + 0.5) / (totalBalls + 45.0);
    const gRatio = gaps[n] / expectedGap;
    chGap[n] = 0.25 + 0.75 * Math.tanh(Math.min(3.0, gRatio) / 3.0);
    chMom[n] = (momentum[n] + laplacePrior) / (totalMomentum + 5.0);
    chMarkov[n] = (markovCounts[n] + laplacePrior) / (totalMarkovHits + 5.0);
    chCoocc[n] = (cooccCounts[n] + laplacePrior) / (totalCooccHits + 5.0);

    let spAcc = laplacePrior;
    for (let lwIdx = 0; lwIdx < lastWinners.length; lwIdx++) {
      const lw = lastWinners[lwIdx];
      const diff = Math.abs(n - lw);
      const circ = diff <= 45 ? diff : 90 - diff;
      spAcc += Math.exp(-(circ * circ) / twoSigmaSq);
    }
    chSpatial[n] = spAcc;
    chHarmonic[n] = (harmonicCounts[n] + laplacePrior) / (totalHarmonicHits + 5.0);

    const bayesPost = (freqs[n] + bayesAlpha0) / (nTrain + bayesAlpha0 + bayesBeta0);
    const machHistScore = (machineTransferCounts[n] + laplacePrior) / (totalMachineCarry + 5.0);
    const directMachEcho = lastMachineMask[n] ? 2.0 * laplacePrior : laplacePrior;
    const machCombined = 0.5 * machHistScore + 0.5 * directMachEcho;
    chMachineBayes[n] = (1.0 - machineCoverage) * bayesPost + machineCoverage * machCombined;
  }

  const channels = [chFreq, chGap, chMom, chMarkov, chCoocc, chSpatial, chHarmonic, chMachineBayes];
  for (const ch of channels) {
    projectToMarginalSimplex(ch, 5.0);
  }
  return channels;
}

function combineLogLinearChannels(
  channels: Float64Array[],
  channelWeights: Float64Array
): Float64Array {
  const scores = new Float64Array(91);
  let wSum = 0.0;
  for (let k = 0; k < channels.length; k++) {
    wSum += Math.max(0.0, channelWeights[k] || 0.0);
  }
  const useUniform = wSum <= 1e-12;
  const uniformW = 1.0 / Math.max(1, channels.length);

  for (let n = 1; n <= 90; n++) {
    let logMix = 0.0;
    for (let k = 0; k < channels.length; k++) {
      const wk = useUniform ? uniformW : Math.max(0.0, channelWeights[k] || 0.0) / wSum;
      if (wk <= 0) continue;
      logMix += wk * Math.log(Math.max(1e-9, channels[k][n]));
    }
    scores[n] = Math.exp(logMix);
  }
  projectToMarginalSimplex(scores, 5.0);
  return scores;
}

/**
 * Ensemble OOF causal à 8 canaux orthogonaux sur le simplexe
 */
function computeOofEnsembleScores(
  training: FallbackDraw[],
  channelWeights?: Float64Array
): Float64Array {
  const channels = computeOofChannelVectors(training);
  const weights = channelWeights || buildPriorChannelWeights();
  return combineLogLinearChannels(channels, weights);
}

/**
 * Régression logistique de Platt régularisée L2 autour de l'identité (alpha=1, beta=0)
 */
function fitRegularizedLogisticPlatt(
  pairs: ReadonlyArray<{ p: number; y: number }>
): { alpha: number; beta: number } {
  if (pairs.length <= 10) {
    return { alpha: 1.0, beta: 0.0 };
  }

  const lambdaReg = 1.0;
  let alpha = 1.0;
  let beta = 0.0;

  for (let iter = 0; iter < 15; iter++) {
    let gA = lambdaReg * (alpha - 1.0);
    let gB = lambdaReg * beta;
    let hAA = lambdaReg;
    let hAB = 0.0;
    let hBB = lambdaReg;

    for (let i = 0; i < pairs.length; i++) {
      const x = logitProb(pairs[i].p);
      const y = pairs[i].y;
      const z = Math.max(-20.0, Math.min(20.0, alpha * x + beta));
      const q = 1.0 / (1.0 + Math.exp(-z));
      const diff = q - y;
      const w = Math.max(1e-9, q * (1.0 - q));

      gA += diff * x;
      gB += diff;
      hAA += w * x * x;
      hAB += w * x;
      hBB += w;
    }

    const det = hAA * hBB - hAB * hAB;
    if (!(det > 1e-12)) break;

    const stepA = (hBB * gA - hAB * gB) / det;
    const stepB = (hAA * gB - hAB * gA) / det;

    alpha = Math.max(0.5, Math.min(3.0, alpha - stepA));
    beta = Math.max(-2.0, Math.min(2.0, beta - stepB));

    if (Math.abs(stepA) + Math.abs(stepB) < 1e-7) break;
  }

  return { alpha, beta };
}

function buildBlockRanges(total: number): Array<[number, number]> {
  const BLOCK_MIN_SIZE = 4;
  if (total <= 0) return [];
  if (total < 2 * BLOCK_MIN_SIZE) return [[0, total]];
  const maxBlocks = Math.floor(total / BLOCK_MIN_SIZE);
  const numBlocks = Math.max(2, Math.min(maxBlocks, Math.round(Math.sqrt(total))));
  const blockSize = Math.floor(total / numBlocks);
  const rem = total % numBlocks;
  const ranges: Array<[number, number]> = [];
  let start = 0;
  for (let b = 0; b < numBlocks; b++) {
    const extra = b < rem ? 1 : 0;
    const end = Math.min(total, start + blockSize + extra);
    ranges.push([start, end]);
    start = end;
  }
  return ranges;
}

function evaluateHoldoutBrierSkill(
  history: FallbackDraw[],
  startIdx: number,
  evalCount: number,
  plattAlpha: number,
  plattBeta: number,
  channelWeights?: Float64Array
): number | null {
  const total = history.length;
  if (total < startIdx + 1 || evalCount <= 0) return null;
  const end = Math.min(total, startIdx + evalCount);
  let totalBrier = 0.0;
  let numSamples = 0;

  for (let t = startIdx; t < end; t++) {
    const training = history.slice(0, t);
    const actual = history[t];
    const probs = computeOofEnsembleScores(training, channelWeights);
    applyLogisticPlattSimplex(probs, plattAlpha, plattBeta);

    const targetSet = new Set(actual.winners);
    let windowBrier = 0.0;
    for (let n = 1; n <= 90; n++) {
      const y = targetSet.has(n) ? 1.0 : 0.0;
      const err = probs[n] - y;
      windowBrier += err * err;
    }
    totalBrier += windowBrier / 90.0;
    numSamples++;
  }

  if (numSamples === 0) return null;
  const meanBrier = totalBrier / numSamples;
  return Math.max(-1.0, Math.min(1.0, 1.0 - meanBrier / UNIFORM_BRIER_BENCHMARK));
}

function fitShrunkStackedWeights(
  prefixChannels: Float64Array[][],
  prefixTargets: Float64Array[],
  priorWeights: Float64Array
): Float64Array {
  const nPrefix = prefixChannels.length;
  if (nPrefix < 4) return priorWeights;

  const stride = 91;
  const oofFlat = new Float64Array(nPrefix * NUM_OOF_CHANNELS * stride);
  const targetsFlat = new Float64Array(nPrefix * stride);
  for (let s = 0; s < nPrefix; s++) {
    for (let k = 0; k < NUM_OOF_CHANNELS; k++) {
      oofFlat.set(prefixChannels[s][k], s * NUM_OOF_CHANNELS * stride + k * stride);
    }
    targetsFlat.set(prefixTargets[s], s * stride);
  }

  const learned = computeStackedChannelWeightsHpc(oofFlat, targetsFlat, NUM_OOF_CHANNELS, nPrefix);
  const alphaFit = nPrefix / (nPrefix + 8.0);
  const blended = new Float64Array(NUM_OOF_CHANNELS);
  let sum = 0;
  for (let k = 0; k < NUM_OOF_CHANNELS; k++) {
    const val = (1.0 - alphaFit) * priorWeights[k] + alphaFit * (Number(learned[k]) || priorWeights[k]);
    blended[k] = val;
    sum += val;
  }
  if (sum > 1e-12) {
    for (let k = 0; k < NUM_OOF_CHANNELS; k++) blended[k] /= sum;
  }
  return blended;
}

function evaluateWalkForwardTimeline(
  history: FallbackDraw[],
  wSize: number,
  computeBootstrap: boolean,
  channelWeightsOverride?: Record<string, number>
): CalibrationReportHpc {
  const emptyDeciles: DecileCalibrationBucket[] = Array.from({ length: 10 }, (_, i) => ({
    decile: i + 1,
    meanPredicted: 0,
    meanObserved: 0,
    count: 0,
  }));

  const totalDraws = history.length;
  if (totalDraws < 8) {
    return {
      brierScore: UNIFORM_BRIER_BENCHMARK,
      brierSkillScore: 0.0,
      plattAlpha: 1.0,
      plattBeta: 0.0,
      empiricalReliabilityScore: 50.0,
      evaluatedWindows: 0,
      calibrationQualityLabel: 'HISTORIQUE_INSUFFISANT',
      logLoss: 0.0,
      ece: 0.0,
      liftVsRandom: 1.0,
      meanHits: 0.0,
      holdoutBrierSkillScore: 0.0,
      holdoutDraws: 0,
      blockBootstrapBssMean: 0.0,
      blockBootstrapBssStd: 0.0,
      decileCalibration: emptyDeciles,
    };
  }

  const HOLDOUT_FRACTION = 0.10;
  const HOLDOUT_MIN_DRAWS = 5;
  const candidateHoldout = totalDraws >= 3 * HOLDOUT_MIN_DRAWS
    ? Math.min(Math.floor(totalDraws / 3), Math.max(HOLDOUT_MIN_DRAWS, Math.round(totalDraws * HOLDOUT_FRACTION)))
    : 0;
  const hSize = computeBootstrap && (totalDraws >= 20 || (totalDraws - candidateHoldout - 4) >= Math.min(wSize, totalDraws - 4))
    ? candidateHoldout
    : 0;

  const tuningEnd = totalDraws - hSize;
  const evalWindow = Math.min(wSize, Math.max(1, tuningEnd - 4));
  const startIdx = Math.max(1, tuningEnd - evalWindow);

  const priorWeights = buildPriorChannelWeights(channelWeightsOverride);
  let activeWeights: Float64Array = new Float64Array(priorWeights);
  const recomputeStride = Math.max(2, Math.floor(evalWindow / 5));

  const prefixChannels: Float64Array[][] = [];
  const prefixTargets: Float64Array[] = [];

  let totalBrier = 0.0;
  let totalLogLoss = 0.0;
  let totalHits = 0;
  let numSamples = 0;
  let totalPairs = 0;

  const oofPairs: Array<{ p: number; y: number; seq: number }> = [];

  for (let t = startIdx; t < tuningEnd; t++) {
    // Stacking L2 strictement causal : ajustement sur les fenêtres OOF passées (< t) uniquement
    if (
      computeBootstrap &&
      prefixChannels.length >= 4 &&
      (prefixChannels.length === 4 || prefixChannels.length % recomputeStride === 0)
    ) {
      activeWeights = fitShrunkStackedWeights(prefixChannels, prefixTargets, priorWeights);
    }

    const training = history.slice(0, t);
    const target = history[t];
    const channels = computeOofChannelVectors(training);
    const scores = combineLogLinearChannels(channels, activeWeights);

    let windowBrier = 0.0;
    const targetMask = new Uint8Array(91);
    for (let wi = 0; wi < target.winners.length; wi++) {
      const wn = target.winners[wi];
      if (wn >= 1 && wn <= 90) targetMask[wn] = 1;
    }
    const targetVec = new Float64Array(91);

    for (let n = 1; n <= 90; n++) {
      const y = targetMask[n];
      targetVec[n] = y;
      const p = scores[n];
      const err = p - y;
      windowBrier += err * err;

      const pClamp = p > 1.0 - 1e-9 ? 1.0 - 1e-9 : p < 1e-9 ? 1e-9 : p;
      totalLogLoss += -(y * Math.log(pClamp) + (1.0 - y) * Math.log(1.0 - pClamp));
      oofPairs.push({ p: pClamp, y, seq: totalPairs });
      totalPairs++;
    }

    prefixChannels.push(channels);
    prefixTargets.push(targetVec);

    const indexed: { n: number; s: number }[] = [];
    for (let n = 1; n <= 90; n++) indexed.push({ n, s: scores[n] });
    indexed.sort((a, b) => b.s - a.s || a.n - b.n);

    for (let i = 0; i < 5; i++) {
      if (targetMask[indexed[i].n]) totalHits++;
    }

    totalBrier += windowBrier / 90.0;
    numSamples++;
  }

  const finalWeights = computeBootstrap
    ? fitShrunkStackedWeights(prefixChannels, prefixTargets, priorWeights)
    : activeWeights;

  const meanBrier = numSamples > 0 ? totalBrier / numSamples : UNIFORM_BRIER_BENCHMARK;
  const brierSkillScore = Math.max(-1.0, Math.min(1.0, 1.0 - (meanBrier / UNIFORM_BRIER_BENCHMARK)));
  const meanLogLoss = totalPairs > 0 ? totalLogLoss / totalPairs : 0.0;

  const { alpha: plattAlpha, beta: plattBeta } = fitRegularizedLogisticPlatt(oofPairs);

  let eceAcc = 0.0;
  const decileBuckets: DecileCalibrationBucket[] = [];
  if (oofPairs.length >= 10) {
    oofPairs.sort((a, b) => a.p - b.p || a.seq - b.seq);
    const nPairs = oofPairs.length;
    for (let b = 0; b < 10; b++) {
      const bStart = Math.floor((b * nPairs) / 10);
      const bEnd = Math.floor(((b + 1) * nPairs) / 10);
      const cnt = bEnd - bStart;
      let sumP = 0.0;
      let sumY = 0.0;
      for (let i = bStart; i < bEnd; i++) {
        sumP += oofPairs[i].p;
        sumY += oofPairs[i].y;
      }
      const meanP = cnt > 0 ? sumP / cnt : 0.0;
      const meanO = cnt > 0 ? sumY / cnt : 0.0;
      if (cnt > 0) {
        eceAcc += Math.abs(meanP - meanO) * (cnt / nPairs);
      }
      decileBuckets.push({
        decile: b + 1,
        meanPredicted: Math.round(meanP * 10000.0) / 10000.0,
        meanObserved: Math.round(meanO * 10000.0) / 10000.0,
        count: cnt,
      });
    }
  } else {
    decileBuckets.push(...emptyDeciles);
  }

  const holdoutBss = hSize > 0
    ? evaluateHoldoutBrierSkill(history, tuningEnd, hSize, plattAlpha, plattBeta, finalWeights)
    : null;

  let bootstrapMean = 0.0;
  let bootstrapStd = 0.0;
  if (computeBootstrap && tuningEnd >= 8) {
    const ranges = buildBlockRanges(tuningEnd);
    const bssSamples: number[] = [];
    for (const [bStart, bEnd] of ranges) {
      if (tuningEnd - (bEnd - bStart) < 8) continue;
      const subHistory = history.slice(0, bStart).concat(history.slice(bEnd, tuningEnd));
      const subRep = evaluateWalkForwardTimeline(subHistory, wSize, false, channelWeightsOverride);
      if (subRep.evaluatedWindows > 0) {
        bssSamples.push(subRep.brierSkillScore);
      }
    }
    if (bssSamples.length > 0) {
      bootstrapMean = bssSamples.reduce((acc, v) => acc + v, 0.0) / bssSamples.length;
      if (bssSamples.length > 1) {
        const variance =
          bssSamples.reduce((acc, v) => acc + (v - bootstrapMean) * (v - bootstrapMean), 0.0) /
          (bssSamples.length - 1);
        bootstrapStd = Math.sqrt(variance);
      }
    }
  }

  const baseSkill = brierSkillScore * 50.0 + 50.0;
  const avgHits = numSamples > 0 ? totalHits / numSamples : 0.0;
  const reliability = Math.max(10.0, Math.min(98.0, baseSkill * 0.7 + avgHits * 30.0));
  const expectedHitsUniform = 25.0 / 90.0;
  const liftVsRandom = expectedHitsUniform > 0 ? avgHits / expectedHitsUniform : 1.0;

  const bssSe = 1.0 / Math.max(1e-4, Math.sqrt(Math.max(1, numSamples)) * Math.sqrt(90.0));
  const pHigh = 1.0 / (1.0 + Math.exp(-10.0 * (brierSkillScore - 2.0 * bssSe)));
  const pMid = 1.0 / (1.0 + Math.exp(-10.0 * (brierSkillScore - bssSe)));

  const qualityLabel = pHigh > 0.6
    ? 'HAUTE_CALIBRATION_EMPIRIQUE'
    : pMid > 0.5
    ? 'CALIBRATION_STOCHASTIQUE_STABLE'
    : 'DIFFUSION_EQUIPROBABLE_NEUTRE';

  const channelWeightsRecord: Record<string, number> = {};
  for (let k = 0; k < NUM_OOF_CHANNELS; k++) {
    channelWeightsRecord[OOF_CHANNEL_NAMES[k]] = Math.round(finalWeights[k] * 10000.0) / 10000.0;
  }

  return {
    brierScore: Math.round(meanBrier * 10000.0) / 10000.0,
    brierSkillScore: Math.round(brierSkillScore * 10000.0) / 10000.0,
    plattAlpha: Math.round(plattAlpha * 1000.0) / 1000.0,
    plattBeta: Math.round(plattBeta * 1000.0) / 1000.0,
    empiricalReliabilityScore: Math.round(reliability * 10.0) / 10.0,
    evaluatedWindows: numSamples,
    calibrationQualityLabel: qualityLabel,
    logLoss: Math.round(meanLogLoss * 10000.0) / 10000.0,
    ece: Math.round(eceAcc * 10000.0) / 10000.0,
    liftVsRandom: Math.round(liftVsRandom * 1000.0) / 1000.0,
    meanHits: Math.round(avgHits * 1000.0) / 1000.0,
    holdoutBrierSkillScore: holdoutBss !== null ? Math.round(holdoutBss * 10000.0) / 10000.0 : 0.0,
    holdoutDraws: hSize,
    blockBootstrapBssMean: Math.round(bootstrapMean * 10000.0) / 10000.0,
    blockBootstrapBssStd: Math.round(bootstrapStd * 10000.0) / 10000.0,
    decileCalibration: decileBuckets,
    channelWeights: channelWeightsRecord,
    oofMetaChannelWeights: { ...channelWeightsRecord },
  };
}

/**
 * Calibration Empirique Out-Of-Fold & Validation Walk-Forward (Rust Core HPC)
 */
export function computeWalkForwardCalibrationHpc(
  drawName: string,
  windowSize: number = 15,
  historyOverride?: any[],
  channelWeightsOverride?: Record<string, number>
): CalibrationReportHpc {
  const normName = drawName.trim().toUpperCase();
  const wSize = Math.max(4, Math.min(30, windowSize));

  const emptyDeciles: DecileCalibrationBucket[] = Array.from({ length: 10 }, (_, i) => ({
    decile: i + 1,
    meanPredicted: 0,
    meanObserved: 0,
    count: 0,
  }));

  if (!historyOverride || historyOverride.length === 0) {
    const store = getOrCreateNativeStoreInstance();
    if (store && typeof store.compute_walk_forward_calibration === 'function') {
      try {
        const rep = store.compute_walk_forward_calibration(normName, wSize);
        if (rep) {
          try {
            return {
              brierScore: readWasmField<number>(rep, 'brier_score', UNIFORM_BRIER_BENCHMARK),
              brierSkillScore: readWasmField<number>(rep, 'brier_skill_score', 0.0),
              plattAlpha: readWasmField<number>(rep, 'platt_alpha', 1.0),
              plattBeta: readWasmField<number>(rep, 'platt_beta', 0.0),
              empiricalReliabilityScore: readWasmField<number>(rep, 'empirical_reliability_score', 50.0),
              evaluatedWindows: readWasmField<number>(rep, 'evaluated_windows', 0),
              calibrationQualityLabel: readWasmField<string>(rep, 'calibration_quality_label', 'DIFFUSION_EQUIPROBABLE_NEUTRE'),
              logLoss: readWasmField<number>(rep, 'log_loss', 0.0),
              ece: readWasmField<number>(rep, 'ece', 0.0),
              liftVsRandom: readWasmField<number>(rep, 'lift_vs_random', 1.0),
              meanHits: readWasmField<number>(rep, 'mean_hits', 0.0),
              holdoutBrierSkillScore: readWasmField<number>(rep, 'holdout_brier_skill_score', 0.0),
              holdoutDraws: readWasmField<number>(rep, 'holdout_draws', 0),
              blockBootstrapBssMean: readWasmField<number>(rep, 'block_bootstrap_bss_mean', 0.0),
              blockBootstrapBssStd: readWasmField<number>(rep, 'block_bootstrap_bss_std', 0.0),
              decileCalibration: emptyDeciles,
            };
          } finally {
            if (typeof (rep as { free?: () => void }).free === 'function') {
              (rep as { free: () => void }).free();
            }
          }
        }
      } catch {}
    }
  }

  let history: FallbackDraw[] = [];
  if (historyOverride && historyOverride.length > 0) {
    const raw = historyOverride.map((d: any) => ({
      timestamp: typeof d.date === 'string' ? parseDateSafely(d.date).getTime() / 1000 : (d.timestamp || 0),
      winners: (d.gagnants || d.winners || []).slice(0, 5),
      machine: (d.machine || []).slice(0, 5),
      mask: 0n,
    }));
    history = (raw.length > 1 && raw[0].timestamp >= raw[raw.length - 1].timestamp)
      ? [...raw].reverse()
      : [...raw];
  } else {
    const timeline = getFallbackTimeline(normName);
    history = timeline?.history || [];
  }

  return evaluateWalkForwardTimeline(history, wSize, true, channelWeightsOverride);
}

/**
 * Optimisation Stacking des Canaux sur Simplexe L2 (Exponentiated Gradient)
 */
export function computeStackedChannelWeightsHpc(
  oofFlat: Float64Array | number[],
  targetsFlat: Float64Array | number[],
  numChannels: number,
  numSamples: number
): Float64Array {
  const TOTAL_NUMBERS = 90;
  const NUMBERS_PER_DRAW = 5;
  const BASE_RATE = NUMBERS_PER_DRAW / TOTAL_NUMBERS;
  const stride = TOTAL_NUMBERS + 1;
  const weights = new Float64Array(numChannels);
  const uniformW = 1.0 / Math.max(1, numChannels);
  for (let k = 0; k < numChannels; k++) weights[k] = uniformW;

  const validSamples = Math.max(0, numSamples);
  if (validSamples === 0 || numChannels === 0) {
    return weights;
  }

  if (isLotoEngineWasmReady()) {
    const wasm = getWasmModuleInstance();
    if (wasm && typeof wasm.stack_channel_weights_wasm === 'function') {
      try {
        const oofArg = oofFlat instanceof Float64Array ? oofFlat : Float64Array.from(oofFlat);
        const targetsArg =
          targetsFlat instanceof Float64Array ? targetsFlat : Float64Array.from(targetsFlat);
        const rawWasm = wasm.stack_channel_weights_wasm(oofArg, targetsArg, numChannels, validSamples);
        if (rawWasm && rawWasm.length === numChannels) {
          const out = new Float64Array(numChannels);
          let sum = 0;
          let valid = true;
          for (let k = 0; k < numChannels; k++) {
            const w = Number(rawWasm[k]);
            if (!Number.isFinite(w) || w < 0) {
              valid = false;
              break;
            }
            out[k] = w;
            sum += w;
          }
          if (valid && sum > 1e-12) {
            const inv = 1.0 / sum;
            for (let k = 0; k < numChannels; k++) out[k] *= inv;
            return out;
          }
        }
      } catch (err) {
        recordWasmFallback('stack_channel_weights_wasm', err);
      }
    }
  }

  // Pré-calcul unique des log-odds hors boucle (évite ~480k allocations Vec côté WASM et Math.log répétés)
  const logOddsFlat = new Float64Array(validSamples * numChannels * TOTAL_NUMBERS);
  const targetsDense = new Float64Array(validSamples * TOTAL_NUMBERS);
  const oofLen = oofFlat.length;
  const tgtLen = targetsFlat.length;

  for (let s = 0; s < validSamples; s++) {
    const sampleBase = s * numChannels * stride;
    const targetBase = s * stride;
    const denseTgtBase = s * TOTAL_NUMBERS;

    for (let n = 0; n < TOTAL_NUMBERS; n++) {
      const tgtIdx = targetBase + n + 1;
      targetsDense[denseTgtBase + n] = tgtIdx < tgtLen ? (targetsFlat as ArrayLike<number>)[tgtIdx] : 0.0;
    }

    for (let k = 0; k < numChannels; k++) {
      const kBase = sampleBase + k * stride;
      const denseLoBase = (s * numChannels + k) * TOTAL_NUMBERS;
      for (let n = 0; n < TOTAL_NUMBERS; n++) {
        const idx = kBase + n + 1;
        const sVal = idx < oofLen ? (oofFlat as ArrayLike<number>)[idx] : 0.0;
        const sSafe = sVal > 1e-12 ? sVal : 1e-12;
        const odds = sSafe / BASE_RATE;
        logOddsFlat[denseLoBase + n] = Math.log(odds > 1e-12 ? odds : 1e-12);
      }
    }
  }

  const eta = 1.0 / Math.sqrt(numChannels);
  const lambda = 1.0 / (validSamples * numChannels);
  const EG_MAX_ITER = 250;
  const EG_TOL = 1e-8;

  const logits = new Float64Array(TOTAL_NUMBERS);
  const expZ = new Float64Array(TOTAL_NUMBERS);
  const probsFlat = new Float64Array(validSamples * TOTAL_NUMBERS);
  const channelAvg = new Float64Array(numChannels);
  const grad = new Float64Array(numChannels);
  const bestWeights = new Float64Array(weights);
  let bestLoss = Infinity;
  let prevLoss = Infinity;
  const invLogLossCount = 1.0 / (validSamples * TOTAL_NUMBERS);
  const invNorm = 1.0 / (validSamples * TOTAL_NUMBERS);

  for (let iter = 0; iter < EG_MAX_ITER; iter++) {
    let totalLogLoss = 0.0;

    for (let s = 0; s < validSamples; s++) {
      const sChannelBase = s * numChannels;
      const denseTgtBase = s * TOTAL_NUMBERS;
      let maxLogit = -Infinity;

      for (let n = 0; n < TOTAL_NUMBERS; n++) {
        let acc = 0.0;
        for (let k = 0; k < numChannels; k++) {
          acc += weights[k] * logOddsFlat[(sChannelBase + k) * TOTAL_NUMBERS + n];
        }
        logits[n] = acc;
        if (acc > maxLogit) maxLogit = acc;
      }

      let sumExp = 0.0;
      for (let n = 0; n < TOTAL_NUMBERS; n++) {
        const e = Math.exp(logits[n] - maxLogit);
        expZ[n] = e;
        sumExp += e;
      }

      const scale = sumExp > 1e-12 ? NUMBERS_PER_DRAW / sumExp : 0.0;
      for (let n = 0; n < TOTAL_NUMBERS; n++) {
        const rawP = expZ[n] * scale;
        const prob = rawP > 1.0 ? 1.0 : rawP < 0.0 ? 0.0 : rawP;
        probsFlat[denseTgtBase + n] = prob;

        const y = targetsDense[denseTgtBase + n];
        const pClamp = prob > 1.0 - 1e-9 ? 1.0 - 1e-9 : prob < 1e-9 ? 1e-9 : prob;
        totalLogLoss += -(y * Math.log(pClamp) + (1.0 - y) * Math.log(1.0 - pClamp));
      }
    }

    const loss = totalLogLoss * invLogLossCount;
    if (loss < bestLoss) {
      bestLoss = loss;
      bestWeights.set(weights);
    }
    if (Number.isFinite(prevLoss) && Math.abs(prevLoss - loss) <= EG_TOL * Math.max(1.0, Math.abs(prevLoss))) {
      break;
    }
    prevLoss = loss;

    grad.fill(0.0);
    for (let s = 0; s < validSamples; s++) {
      const sChannelBase = s * numChannels;
      const denseTgtBase = s * TOTAL_NUMBERS;
      channelAvg.fill(0.0);

      for (let k = 0; k < numChannels; k++) {
        const loBase = (sChannelBase + k) * TOTAL_NUMBERS;
        let avgAcc = 0.0;
        for (let n = 0; n < TOTAL_NUMBERS; n++) {
          avgAcc += (probsFlat[denseTgtBase + n] / NUMBERS_PER_DRAW) * logOddsFlat[loBase + n];
        }
        channelAvg[k] = avgAcc;
      }

      for (let n = 0; n < TOTAL_NUMBERS; n++) {
        const y = targetsDense[denseTgtBase + n];
        const pRaw = probsFlat[denseTgtBase + n];
        const p = pRaw > 1.0 - 1e-9 ? 1.0 - 1e-9 : pRaw < 1e-9 ? 1e-9 : pRaw;
        const coeff = p - y;
        for (let k = 0; k < numChannels; k++) {
          const lo = logOddsFlat[(sChannelBase + k) * TOTAL_NUMBERS + n];
          grad[k] += coeff * (lo - channelAvg[k]);
        }
      }
    }

    let sumW = 0.0;
    for (let k = 0; k < numChannels; k++) {
      const g = grad[k] * invNorm;
      const reg = lambda * Math.max(-30.0, Math.log(Math.max(1e-12, weights[k])));
      const exponent = -eta * (g + reg);
      const nextW = weights[k] * Math.exp(exponent > 50.0 ? 50.0 : exponent);
      weights[k] = nextW;
      sumW += nextW;
    }

    if (sumW > 1e-12) {
      const invSumW = 1.0 / sumW;
      for (let k = 0; k < numChannels; k++) weights[k] *= invSumW;
    }
  }

  return bestWeights;
}

export interface PlatinumBatchPresetInput {
  label: string;
  regimePivot: number;
  forensicGain: number;
  phaseFrequency: number;
  shannonEntropyFilter: boolean;
}

export interface PlatinumBatchWalkForwardConfigInput {
  steps: number;
  regimePivot: number;
  forensicGain: number;
  phaseFrequency: number;
  shannonEntropyFilter: boolean;
  temporalDepth: number;
  priorWeights25?: number[];
}

export interface PlatinumBatchWalkForwardWasmResult {
  drawName: string;
  trials: number;
  scenariosStats: Record<
    string,
    {
      id: string;
      name: string;
      meanHits: number;
      expectedHits: number;
      ge2Count: number;
      ge2Rate: number;
      nullGe2Rate: number;
      totalHits: number;
      pValue: number | null;
      qValue: number | null;
    }
  >;
  consensusStats: {
    meanHits: number;
    expectedHits: number;
    ge2Count: number;
    ge2Rate: number;
    totalHits: number;
    liftRatio: number;
  };
  portfolioUnionStats: {
    ge2Count: number;
    ge2Rate: number;
    avgDistinctCoverage: number;
  };
  brierScore: number;
  nullBrierScore: number;
  brierSkillPct: number;
  bestScenario: string;
  details: Array<{
    stepIndex: number;
    drawDate: string;
    actualWinners: number[];
    scenarioHits: Record<string, number>;
    consensusHits: number;
    bestScenarioHits: number;
    bestScenarioId: string;
    brierScore: number;
    distinctPortfolioBalls: number;
  }>;
  engineMode?: string;
}

export interface PlatinumBatchAutoCalibrateWasmReport {
  drawName: string;
  foldsEvaluated: number;
  baselineScore: number;
  bestCandidate: {
    label: string;
    options: {
      regimePivot: number;
      forensicGain: number;
      phaseFrequency: number;
      shannonEntropyFilter: boolean;
    };
    brierScore: number;
    brierSkillPct: number;
    consensusMeanHits: number;
    portfolioGe2Rate: number;
    objectiveScore: number;
  };
  candidates: Array<{
    label: string;
    options: {
      regimePivot: number;
      forensicGain: number;
      phaseFrequency: number;
      shannonEntropyFilter: boolean;
    };
    brierScore: number;
    brierSkillPct: number;
    consensusMeanHits: number;
    portfolioGe2Rate: number;
    objectiveScore: number;
  }>;
  improvedVsBaseline: boolean;
  engineMode?: string;
}

export interface EpigenomeBatchWalkForwardWasmResult {
  drawName: string;
  evaluatedDrawsCount: number;
  meanHitsTop5: number;
  meanHitsTop10: number;
  atLeastOneHitRate: number;
  meanBrierEpi: number;
  meanBrierH0: number;
  brierSkillVsH0: number;
  meanLogLossEpi: number;
  meanLogLossH0: number;
  calibratedMeanTau: number;
  steps: Array<{
    stepIndex: number;
    drawTimestamp: number;
    hitsTop5: number;
    hitsTop10: number;
    brierScore: number;
    logLoss: number;
    bestTauEpi: number;
  }>;
  engineMode?: string;
}

function serializeOrderedEvalDraws(
  historyNewestFirst?: ReadonlyArray<{
    date?: string;
    timestamp?: number;
    gagnants?: number[];
    winners?: number[];
    machine?: number[];
  }>
) {
  if (!Array.isArray(historyNewestFirst) || historyNewestFirst.length === 0) {
    return undefined;
  }
  return historyNewestFirst
    .filter((d) => {
      const w = d?.gagnants ?? d?.winners;
      return Array.isArray(w) && w.length >= 5;
    })
    .map((d) => ({
      date: typeof d.date === 'string' ? d.date : undefined,
      timestamp: typeof d.timestamp === 'number' && Number.isFinite(d.timestamp) ? d.timestamp : undefined,
      gagnants: (d.gagnants ?? d.winners ?? []).slice(0, 5),
      machine: Array.isArray(d.machine) && d.machine.length >= 5 ? d.machine.slice(0, 5) : undefined,
    }));
}

/**
 * Exécute la boucle Walk-Forward Platinum OOS complète en un seul appel vers `InMemoryDrawStore` WASM.
 * Retourne `null` de façon transparente si le binaire WASM compilé ne contient pas encore l'export batch.
 */
export function evaluatePlatinumWalkForwardWasmBatch(params: {
  drawName: string;
  history?: ReadonlyArray<{
    date?: string;
    timestamp?: number;
    gagnants?: number[];
    winners?: number[];
    machine?: number[];
  }>;
  config: PlatinumBatchWalkForwardConfigInput;
}): PlatinumBatchWalkForwardWasmResult | null {
  const store = getOrCreateNativeStoreInstance();
  if (!store || typeof store.evaluate_platinum_walk_forward_json !== 'function') {
    return null;
  }
  try {
    const orderedDraws = serializeOrderedEvalDraws(params.history);
    const payloadJson = JSON.stringify({
      steps: params.config.steps,
      regimePivot: params.config.regimePivot,
      forensicGain: params.config.forensicGain,
      phaseFrequency: params.config.phaseFrequency,
      shannonEntropyFilter: params.config.shannonEntropyFilter,
      temporalDepth: params.config.temporalDepth,
      priorWeights25: params.config.priorWeights25 || [],
      ...(orderedDraws ? { orderedDrawsNewestFirst: orderedDraws } : {}),
    });
    const raw = store.evaluate_platinum_walk_forward_json(params.drawName, payloadJson);
    const parsed = JSON.parse(String(raw)) as PlatinumBatchWalkForwardWasmResult;
    if (!parsed || !Array.isArray(parsed.details)) return null;

    if (orderedDraws && orderedDraws.length > 0 && parsed.trials > 0) {
      parsed.details = parsed.details.map((detail) => {
        const reverseIdx = parsed.trials - detail.stepIndex;
        const sourceDate = orderedDraws[reverseIdx]?.date;
        if (sourceDate && (!detail.drawDate || detail.drawDate.startsWith('posix:'))) {
          return { ...detail, drawDate: sourceDate };
        }
        return detail;
      });
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Exécute l'auto-calibration multi-profils Platinum OOS en une seule passe dans `InMemoryDrawStore` WASM.
 * Retourne `null` si le binaire WASM compilé doit être régénéré (`npm run build:wasm`).
 */
export function autoCalibratePlatinumWasmBatch(params: {
  drawName: string;
  history?: ReadonlyArray<{
    date?: string;
    timestamp?: number;
    gagnants?: number[];
    winners?: number[];
    machine?: number[];
  }>;
  config: {
    folds: number;
    temporalDepth: number;
    priorWeights25?: number[];
    candidates: PlatinumBatchPresetInput[];
  };
}): PlatinumBatchAutoCalibrateWasmReport | null {
  const store = getOrCreateNativeStoreInstance();
  if (!store || typeof store.auto_calibrate_platinum_json !== 'function') {
    return null;
  }
  try {
    const orderedDraws = serializeOrderedEvalDraws(params.history);
    const payloadJson = JSON.stringify({
      folds: params.config.folds,
      temporalDepth: params.config.temporalDepth,
      priorWeights25: params.config.priorWeights25 || [],
      candidates: params.config.candidates,
      ...(orderedDraws ? { orderedDrawsNewestFirst: orderedDraws } : {}),
    });
    const raw = store.auto_calibrate_platinum_json(params.drawName, payloadJson);
    const parsed = JSON.parse(String(raw)) as PlatinumBatchAutoCalibrateWasmReport;
    if (!parsed || !parsed.bestCandidate) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Exécute le batch Walk-Forward EpiGenome-SQ en une passe sur `InMemoryDrawStore` WASM.
 * Retourne `null` si l'export natif n'est pas encore compilé dans `.wasm`.
 */
export function evaluateEpigenomeWalkForwardWasmBatch(params: {
  drawName: string;
  history?: ReadonlyArray<{
    date?: string;
    timestamp?: number;
    gagnants?: number[];
    winners?: number[];
    machine?: number[];
  }>;
  config: {
    maxSteps: number;
    priorWeights25?: number[];
  };
}): EpigenomeBatchWalkForwardWasmResult | null {
  const store = getOrCreateNativeStoreInstance();
  if (!store || typeof store.evaluate_epigenome_walk_forward_json !== 'function') {
    return null;
  }
  try {
    const orderedDraws = serializeOrderedEvalDraws(params.history);
    const payloadJson = JSON.stringify({
      maxSteps: params.config.maxSteps,
      priorWeights25: params.config.priorWeights25 || [],
      ...(orderedDraws ? { orderedDrawsNewestFirst: orderedDraws } : {}),
    });
    const raw = store.evaluate_epigenome_walk_forward_json(params.drawName, payloadJson);
    const parsed = JSON.parse(String(raw)) as EpigenomeBatchWalkForwardWasmResult;
    if (!parsed || !Array.isArray(parsed.steps)) return null;
    return parsed;
  } catch {
    return null;
  }
}


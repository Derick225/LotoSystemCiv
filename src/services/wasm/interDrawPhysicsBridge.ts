/**
 * PHYSIQUE INTER-TIRAGES & RÉSONANCES DE RÉSEAU (RUST / WASM + FALLBACK C^∞)
 * Couvre Domino, Papillon (Lyapunov), Cascade (Graph Heat Kernel), Réaction en Chaîne,
 * Fusion 4-Phénomènes, Couplage inter-tirages et Dyades bivariées croisées.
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
  getStoreFrequencies,
} from './inMemoryStoreBridge';
import { getDrawNetworkId } from '../../constants';

export interface DominoAdvectionHpcResult {
  dominoEnergies: Float64Array;
  leadTriggerNumbers: number[];
  kineticDissipationRate: number;
}

export interface ButterflyLyapunovHpcResult {
  lyapunovExponent: number;
  sensitivityRegime: number;
  phaseAttractorX: number;
  phaseAttractorY: number;
  phaseAttractorZ: number;
  isChaotic: boolean;
}

export interface GraphHeatKernelHpcResult {
  diffusionMatrix: Float64Array;
  harmonicCentralities: Float64Array;
  traceEnergy: number;
}

export interface ChainReactionResonanceHpcResult {
  resonanceSpectrum: Float64Array;
  avalancheCriticalNumbers: number[];
  maxConstructiveAmplitude: number;
  percolationDensity: number;
}

export interface Differentiable4PhenomenaFusionResult {
  fusedScores: Float64Array;
  butterflyScores: Float64Array;
  cascadeScores: Float64Array;
  weights: {
    wDomino: number;
    wButterfly: number;
    wCascade: number;
    wChain: number;
    entropy: number;
  };
  candidateBreakdowns: Record<number, { dominoScore: number; butterflyScore: number; cascadeScore: number; chainScore: number }>;
}

export interface NetworkDominoResultHpc {
  dominoEnergies: Float64Array;
  leadTriggerNumbers: number[];
  kineticDissipationRate: number;
}

export interface InterDrawCrossDyadHpc {
  sourceNumber: number;
  targetNumber: number;
  occurrences: number;
  expectedOccurrences: number;
  zScore: number;
  lift: number;
  significanceScore: number;
}

export interface BivariateDyadsReportHpc {
  dyads: InterDrawCrossDyadHpc[];
  machineDyads?: InterDrawCrossDyadHpc[];
  transitionMatrix: Float64Array;
  totalPairedDraws: number;
  meanCouplingZ: number;
}

function mirrorNumberLocal(num: number): number {
  if (num >= 10 && num <= 90) {
    const tens = Math.floor(num / 10);
    const units = num % 10;
    const inv = units * 10 + tens;
    if (inv >= 1 && inv <= 90) return inv;
  }
  return num;
}

/**
 * 1. Effet Domino : Advection Cinétique Déterministe et Ondes de Réverbération
 */
export function computeDominoAdvectionHpc(
  historyFlat: Int32Array | number[],
  numDraws: number,
  dampingGamma: number
): DominoAdvectionHpcResult {
  const flatArray = historyFlat instanceof Int32Array ? historyFlat : new Int32Array(historyFlat);

  if (isLotoEngineWasmReady() && getWasmModuleInstance()?.compute_domino_advection_wasm) {
    try {
      const res = getWasmModuleInstance().compute_domino_advection_wasm(flatArray, numDraws, dampingGamma);
      return {
        dominoEnergies: new Float64Array(res.domino_energies),
        leadTriggerNumbers: Array.from(res.lead_trigger_numbers),
        kineticDissipationRate: res.kinetic_dissipation_rate,
      };
    } catch (e) {
      recordWasmFallback('compute_domino_advection_wasm', e);
    }
  }

  // Fallback vectorisé C^inf
  const dominoEnergies = new Float64Array(91);
  const winCols = 5;
  const gamma = Math.min(2.0, Math.max(0.05, dampingGamma));
  const maxDraws = Math.min(numDraws, Math.floor(flatArray.length / winCols));

  if (maxDraws > 0) {
    for (let d = 0; d < maxDraws; d++) {
      const lag = d + 1;
      const lagAttenuation = Math.exp(-gamma * lag * 0.25);

      for (let col = 0; col < winCols; col++) {
        const num = flatArray[d * winCols + col];
        if (num >= 1 && num <= 90) {
          dominoEnergies[num] += 10.0 * lagAttenuation;
          const mir = mirrorNumberLocal(num);
          if (mir >= 1 && mir <= 90 && mir !== num) {
            dominoEnergies[mir] += 4.5 * lagAttenuation;
          }
          const comp = 91 - num;
          if (comp >= 1 && comp <= 90 && comp !== num) {
            dominoEnergies[comp] += 4.0 * lagAttenuation;
          }
        }
      }
    }
  }

  const indexedEnergies: { num: number; score: number }[] = [];
  for (let n = 1; n <= 90; n++) {
    const raw = dominoEnergies[n];
    const sigmoidVal = 100.0 / (1.0 + Math.exp(-0.15 * (raw - 8.0)));
    dominoEnergies[n] = Math.round(sigmoidVal * 100.0) / 100.0;
    indexedEnergies.push({ num: n, score: dominoEnergies[n] });
  }

  indexedEnergies.sort((a, b) => b.score - a.score);
  const leadTriggerNumbers = indexedEnergies.slice(0, 5).map(e => e.num);

  return {
    dominoEnergies,
    leadTriggerNumbers,
    kineticDissipationRate: gamma,
  };
}

/**
 * 2. Effet Papillon : Exposant de Lyapunov Local et Espace des Phases
 */
export function computeButterflyLyapunovHpc(
  lagSeries: Float64Array | number[],
  hurstExponent: number
): ButterflyLyapunovHpcResult {
  const seriesArray = lagSeries instanceof Float64Array ? lagSeries : new Float64Array(lagSeries);

  if (isLotoEngineWasmReady() && getWasmModuleInstance()?.compute_butterfly_lyapunov_wasm) {
    try {
      const res = getWasmModuleInstance().compute_butterfly_lyapunov_wasm(seriesArray, hurstExponent);
      return {
        lyapunovExponent: res.lyapunov_exponent,
        sensitivityRegime: res.sensitivity_regime,
        phaseAttractorX: res.phase_attractor_x,
        phaseAttractorY: res.phase_attractor_y,
        phaseAttractorZ: res.phase_attractor_z,
        isChaotic: res.is_chaotic,
      };
    } catch (e) {
      recordWasmFallback('compute_butterfly_lyapunov_wasm', e);
    }
  }

  const n = seriesArray.length;
  if (n < 4) {
    return {
      lyapunovExponent: 0.0,
      sensitivityRegime: 0.5,
      phaseAttractorX: 0.0,
      phaseAttractorY: 0.0,
      phaseAttractorZ: hurstExponent,
      isChaotic: false,
    };
  }

  let sumLnDivergence = 0.0;
  let count = 0;
  const eps = 1e-7;

  for (let k = 1; k < n - 1; k++) {
    const diffNext = Math.abs(seriesArray[k + 1] - seriesArray[k]) + eps;
    const diffCurr = Math.abs(seriesArray[k] - seriesArray[k - 1]) + eps;
    const ratio = diffNext / diffCurr;
    sumLnDivergence += Math.log(ratio);
    count++;
  }

  const lyapunovExp = count > 0 ? sumLnDivergence / count : 0.0;
  const sensitivity = 1.0 / (1.0 + Math.exp(-2.5 * lyapunovExp));
  const isChaotic = lyapunovExp > 0.02;

  const vx = seriesArray[n - 1] - seriesArray[n - 2];
  const ax = n >= 3 ? seriesArray[n - 1] - 2.0 * seriesArray[n - 2] + seriesArray[n - 3] : 0.0;

  return {
    lyapunovExponent: Math.round(lyapunovExp * 10000.0) / 10000.0,
    sensitivityRegime: Math.round(sensitivity * 10000.0) / 10000.0,
    phaseAttractorX: vx,
    phaseAttractorY: ax,
    phaseAttractorZ: hurstExponent,
    isChaotic,
  };
}

/**
 * 3. Effet de Cascade : Noyau de Chaleur de Graphe (Graph Heat Kernel exp(-tL))
 */
export function computeGraphHeatKernelHpc(
  weights: Float64Array | number[],
  n: number,
  diffusionTimeT: number
): GraphHeatKernelHpcResult {
  const weightsFlat = weights instanceof Float64Array ? weights : new Float64Array(weights);

  if (isLotoEngineWasmReady() && getWasmModuleInstance()?.compute_graph_heat_kernel_wasm) {
    try {
      const res = getWasmModuleInstance().compute_graph_heat_kernel_wasm(weightsFlat, n, diffusionTimeT);
      return {
        diffusionMatrix: new Float64Array(res.diffusion_matrix),
        harmonicCentralities: new Float64Array(res.harmonic_centralities),
        traceEnergy: res.trace_energy,
      };
    } catch (e) {
      recordWasmFallback('compute_graph_heat_kernel_wasm', e);
    }
  }

  if (n === 0 || weightsFlat.length < n * n) {
    return {
      diffusionMatrix: new Float64Array(0),
      harmonicCentralities: new Float64Array(0),
      traceEnergy: 0.0,
    };
  }

  // Degrés D_i
  const degrees = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let d = 0;
    for (let j = 0; j < n; j++) {
      d += Math.max(0, weightsFlat[i * n + j]);
    }
    degrees[i] = Math.max(1e-9, d);
  }

  // Laplacien normalisé symétrique L = I - D^{-1/2} W D^{-1/2}
  const laplacian = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    const invSqrtDi = 1.0 / Math.sqrt(degrees[i]);
    for (let j = 0; j < n; j++) {
      const invSqrtDj = 1.0 / Math.sqrt(degrees[j]);
      const w = Math.max(0, weightsFlat[i * n + j]);
      const normW = invSqrtDi * w * invSqrtDj;
      laplacian[i * n + j] = i === j ? 1.0 - normW : -normW;
    }
  }

  // exp(-t * L) via Taylor jusqu'à convergence
  const t = Math.min(5.0, Math.max(0.01, diffusionTimeT));
  let currentTerm = new Float64Array(n * n);
  const expMatrix = new Float64Array(n * n);

  for (let i = 0; i < n; i++) {
    expMatrix[i * n + i] = 1.0;
    currentTerm[i * n + i] = 1.0;
  }

  const maxOrder = 12;
  for (let k = 1; k <= maxOrder; k++) {
    const nextTerm = new Float64Array(n * n);
    const factor = -t / k;

    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        let sum = 0;
        for (let p = 0; p < n; p++) {
          sum += currentTerm[i * n + p] * laplacian[p * n + j];
        }
        nextTerm[i * n + j] = sum * factor;
      }
    }

    let maxDiff = 0;
    for (let idx = 0; idx < n * n; idx++) {
      expMatrix[idx] += nextTerm[idx];
      const absVal = Math.abs(nextTerm[idx]);
      if (absVal > maxDiff) maxDiff = absVal;
    }

    currentTerm = nextTerm;
    if (maxDiff < 1e-8) break;
  }

  // Normalisation stochastique par ligne
  const normalizedDiffusion = new Float64Array(n * n);
  const harmonicCentralities = new Float64Array(n);
  let traceEnergy = 0.0;

  for (let i = 0; i < n; i++) {
    traceEnergy += expMatrix[i * n + i];
    let rowSum = 0;
    for (let j = 0; j < n; j++) {
      rowSum += Math.max(0, expMatrix[i * n + j]);
    }
    const denom = Math.max(1e-9, rowSum);
    for (let j = 0; j < n; j++) {
      const val = Math.max(0, expMatrix[i * n + j]) / denom;
      normalizedDiffusion[i * n + j] = val;
      harmonicCentralities[j] += val;
    }
  }

  for (let j = 0; j < n; j++) {
    harmonicCentralities[j] /= n;
  }

  return {
    diffusionMatrix: normalizedDiffusion,
    harmonicCentralities,
    traceEnergy,
  };
}

/**
 * 4. Réaction en Chaîne : Résonance d'Interférence Constructive & Potentiel d'Avalanche SOC
 */
export function computeChainReactionResonanceHpc(
  recentDrawsFlat: Int32Array | number[],
  drawsCount: number,
  sourceCouplings: Float64Array | number[],
  numSources?: number
): ChainReactionResonanceHpcResult {
  const recentFlat = recentDrawsFlat instanceof Int32Array ? recentDrawsFlat : new Int32Array(recentDrawsFlat);
  const couplingsArray = sourceCouplings instanceof Float64Array ? sourceCouplings : new Float64Array(sourceCouplings);

  const sourcesCount = Math.max(1, Math.min(numSources ?? couplingsArray.length, couplingsArray.length));

  if (isLotoEngineWasmReady() && getWasmModuleInstance()?.compute_chain_reaction_resonance_wasm) {
    try {
      const res = getWasmModuleInstance().compute_chain_reaction_resonance_wasm(
        recentFlat,
        drawsCount,
        couplingsArray,
        sourcesCount
      );
      return {
        resonanceSpectrum: new Float64Array(res.resonance_spectrum),
        avalancheCriticalNumbers: Array.from(res.avalanche_critical_numbers),
        maxConstructiveAmplitude: res.max_constructive_amplitude,
        percolationDensity: res.percolation_density,
      };
    } catch (e) {
      recordWasmFallback('compute_chain_reaction_resonance_wasm', e);
    }
  }

  const spectrum = new Float64Array(91);
  const winCols = 5;
  const actualDraws = Math.min(drawsCount, Math.floor(recentFlat.length / winCols));

  // Superposition d'ondes harmoniques
  for (let s = 0; s < sourcesCount; s++) {
    const weight = Math.max(0.01, couplingsArray[s] || 0.1);
    const freq = 1.0 + s * 0.47;
    const phase = (s + 1) * 0.6180339887; // Nombre d'or

    for (let n = 1; n <= 90; n++) {
      const theta = (2.0 * Math.PI * freq * n) / 90.0 + phase;
      const wave = Math.cos(theta) * weight;
      spectrum[n] += wave;
    }
  }

  // Potentiel d'avalanche (SOC)
  const avalanchePotentials = new Float64Array(91);
  for (let d = 0; d < actualDraws; d++) {
    const recencyWeight = 1.0 / (1.0 + d * 0.2);
    for (let col = 0; col < winCols; col++) {
      const num = recentFlat[d * winCols + col];
      if (num >= 1 && num <= 90) {
        avalanchePotentials[num] += recencyWeight;
      }
    }
  }

  const criticalIndexed: { num: number; score: number }[] = [];
  let maxAmp = 0.0;
  let totalCritDensity = 0.0;

  for (let n = 1; n <= 90; n++) {
    const combined = spectrum[n] + avalanchePotentials[n] * 1.5;
    const score = 100.0 / (1.0 + Math.exp(-0.8 * combined));
    spectrum[n] = Math.round(score * 10.0) / 10.0;

    if (spectrum[n] > maxAmp) {
      maxAmp = spectrum[n];
    }
    totalCritDensity += spectrum[n];
    criticalIndexed.push({ num: n, score: spectrum[n] });
  }

  criticalIndexed.sort((a, b) => b.score - a.score);
  const avalancheCriticalNumbers = criticalIndexed.slice(0, 5).map(e => e.num);

  return {
    resonanceSpectrum: spectrum,
    avalancheCriticalNumbers,
    maxConstructiveAmplitude: maxAmp,
    percolationDensity: Math.round((totalCritDensity / 90.0 * 100.0) * 100.0) / 100.0,
  };
}

/**
 * Fusion Continuement Différentiable C^∞ des 4 Phénomènes Physiques Inter-Tirages
 */
export function computeDifferentiable4PhenomenaFusionHpc(
  dominoEnergies: Float64Array | number[],
  resonanceSpectrum: Float64Array | number[],
  phaseAttractor: { velocity: number; acceleration: number; lyapunovExponent: number; sensitivityRegime: number },
  heatKernelDiffusionMatrix: Float64Array | number[],
  numDrawNodes: number,
  targetNodeIdx: number,
  recentDrawsFlat: Int32Array | number[],
  drawsCount: number,
  hurstExponent: number
): Differentiable4PhenomenaFusionResult {
  const domArr = dominoEnergies instanceof Float64Array ? dominoEnergies : new Float64Array(dominoEnergies);
  const resArr = resonanceSpectrum instanceof Float64Array ? resonanceSpectrum : new Float64Array(resonanceSpectrum);
  const diffMatrix = heatKernelDiffusionMatrix instanceof Float64Array ? heatKernelDiffusionMatrix : new Float64Array(heatKernelDiffusionMatrix);
  const drawsFlat = recentDrawsFlat instanceof Int32Array ? recentDrawsFlat : new Int32Array(recentDrawsFlat);

  // 1. Vecteur Papillon B_n (Espace des phases : vitesse, accélération, Lyapunov)
  const butterflyScores = new Float64Array(91);
  const rawPhaseForces = new Float64Array(91);
  let sumPhase = 0;

  for (let n = 1; n <= 90; n++) {
    const theta = (2.0 * Math.PI * n) / 90.0 + phaseAttractor.velocity * 0.1;
    const force = Math.cos(theta) * phaseAttractor.velocity + Math.sin(2.0 * theta) * phaseAttractor.acceleration + phaseAttractor.lyapunovExponent * 5.0;
    rawPhaseForces[n] = force;
    sumPhase += force;
  }
  const meanPhase = sumPhase / 90.0;
  let varPhase = 0;
  for (let n = 1; n <= 90; n++) {
    varPhase += Math.pow(rawPhaseForces[n] - meanPhase, 2);
  }
  const stdPhase = Math.sqrt(varPhase / 90.0) || 1e-6;

  for (let n = 1; n <= 90; n++) {
    const z = (rawPhaseForces[n] - meanPhase) / stdPhase;
    butterflyScores[n] = Math.round((100.0 / (1.0 + Math.exp(-z))) * 10.0) / 10.0;
  }

  // 2. Vecteur Cascade C_n (Diffusion du Noyau de Chaleur Graph Heat Kernel exp(-tL))
  const cascadeScores = new Float64Array(91);
  const rawHeatEnergies = new Float64Array(91);
  const winCols = 5;
  const actualDraws = Math.min(drawsCount, Math.floor(drawsFlat.length / winCols));
  const safeTargetIdx = targetNodeIdx >= 0 && targetNodeIdx < numDrawNodes ? targetNodeIdx : 0;
  let sumHeat = 0;

  for (let d = 0; d < actualDraws; d++) {
    const sourceNodeIdx = d % Math.max(1, numDrawNodes);
    const diffusivity = numDrawNodes > 0 && diffMatrix.length >= numDrawNodes * numDrawNodes
      ? diffMatrix[safeTargetIdx * numDrawNodes + sourceNodeIdx] || 0.1
      : 1.0 / Math.max(1, numDrawNodes);

    const recencyDecay = 1.0 / (1.0 + d * 0.15);
    const weight = diffusivity * recencyDecay;

    for (let col = 0; col < winCols; col++) {
      const num = drawsFlat[d * winCols + col];
      if (num >= 1 && num <= 90) {
        rawHeatEnergies[num] += weight;
      }
    }
  }

  for (let n = 1; n <= 90; n++) sumHeat += rawHeatEnergies[n];
  const meanHeat = sumHeat / 90.0;
  let varHeat = 0;
  for (let n = 1; n <= 90; n++) {
    varHeat += Math.pow(rawHeatEnergies[n] - meanHeat, 2);
  }
  const stdHeat = Math.sqrt(varHeat / 90.0) || 1e-6;

  for (let n = 1; n <= 90; n++) {
    const z = (rawHeatEnergies[n] - meanHeat) / stdHeat;
    cascadeScores[n] = Math.round((100.0 / (1.0 + Math.exp(-z))) * 10.0) / 10.0;
  }

  // 3. Calcul des Statistiques & Contrastes
  const getStats = (arr: Float64Array) => {
    let sum = 0;
    for (let n = 1; n <= 90; n++) sum += arr[n] || 50.0;
    const mean = sum / 90.0;
    let varVal = 0;
    for (let n = 1; n <= 90; n++) varVal += Math.pow((arr[n] || 50.0) - mean, 2);
    const std = Math.sqrt(varVal / 90.0) || 1e-6;
    return { mean, std, contrast: std / Math.max(1e-3, mean) };
  };

  const statsD = getStats(domArr);
  const statsB = getStats(butterflyScores);
  const statsC = getStats(cascadeScores);
  const statsR = getStats(resArr);

  const sens = Math.min(1.0, Math.max(0.0, phaseAttractor.sensitivityRegime));
  const qD = statsD.contrast * (1.2 - 0.4 * sens);
  const qB = statsB.contrast * (0.6 + 0.8 * sens);
  const qC = statsC.contrast * (1.1 - 0.3 * sens);
  const qR = statsR.contrast * (0.7 + 0.6 * sens);

  const tau = Math.max(0.05, 0.5 / Math.max(0.01, hurstExponent));

  const eD = Math.exp(qD / tau);
  const eB = Math.exp(qB / tau);
  const eC = Math.exp(qC / tau);
  const eR = Math.exp(qR / tau);
  const sumExp = eD + eB + eC + eR;

  const wDomino = Math.round((eD / sumExp) * 10000) / 10000;
  const wButterfly = Math.round((eB / sumExp) * 10000) / 10000;
  const wCascade = Math.round((eC / sumExp) * 10000) / 10000;
  const wChain = Math.round((eR / sumExp) * 10000) / 10000;

  const weightsList = [wDomino, wButterfly, wCascade, wChain];
  let entropy = 0;
  for (const w of weightsList) {
    if (w > 0) entropy -= w * Math.log(w);
  }
  entropy = Math.round(entropy * 1000) / 1000;

  // 4. Fusion Continue Fused Score & Candidate Breakdowns
  const fusedScores = new Float64Array(91);
  const candidateBreakdowns: Record<number, { dominoScore: number; butterflyScore: number; cascadeScore: number; chainScore: number }> = {};

  for (let n = 1; n <= 90; n++) {
    const sD = domArr[n] || 50.0;
    const sB = butterflyScores[n] || 50.0;
    const sC = cascadeScores[n] || 50.0;
    const sR = resArr[n] || 50.0;

    const fused = wDomino * sD + wButterfly * sB + wCascade * sC + wChain * sR;
    const scoreVal = Math.round(Math.min(99.9, Math.max(1.0, fused)) * 10) / 10;
    fusedScores[n] = scoreVal;

    candidateBreakdowns[n] = {
      dominoScore: Math.round(sD * 10) / 10,
      butterflyScore: Math.round(sB * 10) / 10,
      cascadeScore: Math.round(sC * 10) / 10,
      chainScore: Math.round(sR * 10) / 10
    };
  }

  return {
    fusedScores,
    butterflyScores,
    cascadeScores,
    weights: {
      wDomino,
      wButterfly,
      wCascade,
      wChain,
      entropy
    },
    candidateBreakdowns
  };
}

/**
 * Identification du Réseau Hermétique (AGENTS.md)
 * Associe chaque tirage à son réseau ('hebdomadaire' vs 'quotidien').
 */
const WEEKLY_DRAWS_CANONICAL = new Set([
  'MONDAY SPECIAL', 'MONDAY_SPECIAL',
  'LUCKY TUESDAY', 'LUCKY_TUESDAY',
  'MIDWEEK',
  'FORTUNE THURSDAY', 'FORTUNE_THURSDAY',
  'FRIDAY BONANZA', 'FRIDAY_BONANZA',
  'NATIONAL'
]);

export function getStoreNetworkId(drawName: string): 'hebdomadaire' | 'quotidien' {
  const canonical = getDrawNetworkId(drawName);
  if (canonical) {
    return canonical;
  }
  const normName = drawName
    .trim()
    .toUpperCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\s-]+/g, '_');
  return WEEKLY_DRAWS_CANONICAL.has(normName) || WEEKLY_DRAWS_CANONICAL.has(normName.replace(/_/g, ' '))
    ? 'hebdomadaire'
    : 'quotidien';
}

/**
 * Génère la clé de cache isolée strictement conforme à AGENTS.md :
 * nexus_interdraw_${networkId}_${drawName}
 */
export function getInterDrawCacheKey(drawName: string, subKey?: string): string {
  const normName = drawName.trim().toLowerCase().replace(/[\s-]+/g, '_');
  const networkId = getStoreNetworkId(drawName);
  return `nexus_interdraw_${networkId}_${normName}${subKey ? `_${subKey}` : ''}`;
}

/**
 * Couplage Continu d'Interconnexion Inter-Tirages (Rust Core HPC)
 * Étanchéité stricte AGENTS.md : retourne 0 entre réseaux différents (hebdomadaire vs quotidien).
 */
export function computeInterDrawCouplingHpc(drawA: string, drawB: string): number {
  if (getStoreNetworkId(drawA) !== getStoreNetworkId(drawB)) {
    return 0;
  }

  const normA = drawA.trim().toUpperCase();
  const normB = drawB.trim().toUpperCase();
  const store = getOrCreateNativeStoreInstance();

  if (store && typeof store.compute_interdraw_coupling === 'function') {
    try {
      const w = store.compute_interdraw_coupling(normA, normB);
      if (typeof w === 'number' && Number.isFinite(w)) {
        return Math.max(0.001, Math.min(0.999, w));
      }
    } catch {}
  }

  // Fallback déterministe C^∞
  const freqsA = getStoreFrequencies(normA);
  const freqsB = getStoreFrequencies(normB);

  let sumA = 0;
  let sumB = 0;
  for (let i = 1; i <= 90; i++) {
    sumA += freqsA[i];
    sumB += freqsB[i];
  }
  const meanA = sumA / 90.0;
  const meanB = sumB / 90.0;

  let num = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 1; i <= 90; i++) {
    const da = freqsA[i] - meanA;
    const db = freqsB[i] - meanB;
    num += da * db;
    varA += da * da;
    varB += db * db;
  }
  const den = Math.sqrt(varA * varB);
  const r = den > 1e-9 ? Math.max(-1.0, Math.min(1.0, num / den)) : 0.0;
  return 0.5 * (1.0 + Math.tanh(2.0 * r));
}

/**
 * Effet Domino & Advection Cinétique Déterministe en RAM (Rust Core HPC)
 */
export function computeNetworkDominoHpc(
  drawName: string,
  dampingGamma: number = 0.5
): NetworkDominoResultHpc {
  const normName = drawName.trim().toUpperCase();
  const gamma = Math.max(0.05, Math.min(2.0, dampingGamma));
  const store = getOrCreateNativeStoreInstance();

  if (store && typeof store.compute_network_domino_wasm === 'function') {
    try {
      const res = store.compute_network_domino_wasm(normName, gamma);
      if (res) {
        const energies = readWasmField<Float64Array>(res, 'domino_energies', new Float64Array(91));
        const triggers = readWasmField<number[]>(res, 'lead_trigger_numbers', []);
        const rate = readWasmField<number>(res, 'kinetic_dissipation_rate', gamma);
        return {
          dominoEnergies: new Float64Array(energies),
          leadTriggerNumbers: Array.from(triggers),
          kineticDissipationRate: rate,
        };
      }
    } catch {}
  }

  // Fallback déterministe C^∞
  const timeline = getFallbackTimeline(normName);
  const history = timeline?.history || [];
  const maxDraws = Math.min(history.length, 30);
  const dominoEnergies = new Float64Array(91);

  if (maxDraws === 0) {
    return {
      dominoEnergies,
      leadTriggerNumbers: [],
      kineticDissipationRate: gamma,
    };
  }

  for (let d = 0; d < maxDraws; d++) {
    const lag = d + 1;
    const attenuation = Math.exp(-gamma * lag * 0.25);
    const draw = history[history.length - 1 - d];
    for (const num of draw.winners) {
      if (num >= 1 && num <= 90) {
        dominoEnergies[num] += 10.0 * attenuation;
        // Miroir diacritique
        if (num >= 10 && num <= 90) {
          const mir = (num % 10) * 10 + Math.floor(num / 10);
          if (mir >= 1 && mir <= 90 && mir !== num) {
            dominoEnergies[mir] += 4.5 * attenuation;
          }
        }
        // Complémentaire 91
        const comp = 91 - num;
        if (comp >= 1 && comp <= 90 && comp !== num) {
          dominoEnergies[comp] += 4.0 * attenuation;
        }
      }
    }
  }

  // Normalisation sigmoïde continue sur [0, 100]
  const indexed: { n: number; e: number }[] = [];
  for (let n = 1; n <= 90; n++) {
    const raw = dominoEnergies[n];
    const score = 100.0 / (1.0 + Math.exp(-0.15 * (raw - 8.0)));
    dominoEnergies[n] = Math.round(score * 100.0) / 100.0;
    indexed.push({ n, e: dominoEnergies[n] });
  }

  indexed.sort((a, b) => b.e - a.e || a.n - b.n);
  const leadTriggerNumbers = indexed.slice(0, 5).map(x => x.n);

  return {
    dominoEnergies,
    leadTriggerNumbers,
    kineticDissipationRate: gamma,
  };
}

/**
 * Dyades Croisées & Matrice de Transition Bivariée (Rust Core HPC)
 */
export function computeBivariateCrossDyadsHpc(
  sourceDraw: string,
  targetDraw: string,
  minZScore: number = 0.0
): BivariateDyadsReportHpc {
  const normSrc = sourceDraw.trim().toUpperCase();
  const normTgt = targetDraw.trim().toUpperCase();
  const store = getOrCreateNativeStoreInstance();

  if (store && typeof store.compute_bivariate_dyads_wasm === 'function') {
    try {
      const rep = store.compute_bivariate_dyads_wasm(normSrc, normTgt, minZScore);
      if (rep) {
        const count = readWasmField<number>(rep, 'dyads_count', 0);
        const dyads: InterDrawCrossDyadHpc[] = [];
        for (let i = 0; i < count; i++) {
          const d = rep.get_dyad(i);
          if (d) {
            dyads.push({
              sourceNumber: readWasmField<number>(d, 'source_number', 0),
              targetNumber: readWasmField<number>(d, 'target_number', 0),
              occurrences: readWasmField<number>(d, 'occurrences', 0),
              expectedOccurrences: readWasmField<number>(d, 'expected_occurrences', 0.0),
              zScore: readWasmField<number>(d, 'z_score', 0.0),
              lift: readWasmField<number>(d, 'lift', 1.0),
              significanceScore: readWasmField<number>(d, 'significance_score', 50.0),
            });
          }
        }

        const rawMatrix = readWasmField<Float64Array>(rep, 'transition_matrix_flat', new Float64Array(90 * 90));
        return {
          dyads,
          transitionMatrix: new Float64Array(rawMatrix),
          totalPairedDraws: readWasmField<number>(rep, 'total_paired_draws', 0),
          meanCouplingZ: readWasmField<number>(rep, 'mean_coupling_z', 0.0),
        };
      }
    } catch (e) {
      recordWasmFallback('compute_bivariate_dyads_wasm', e);
    }
  }

  // Fallback déterministe C^∞
  const timeSrc = getFallbackTimeline(normSrc);
  const timeTgt = getFallbackTimeline(normTgt);
  const histSrc = timeSrc?.history || [];
  const histTgt = timeTgt?.history || [];
  const nPairs = Math.min(histSrc.length, histTgt.length);
  const matrix = new Float64Array(90 * 90);

  if (nPairs < 2) {
    return {
      dyads: [],
      transitionMatrix: matrix,
      totalPairedDraws: 0,
      meanCouplingZ: 0.0,
    };
  }

  const counts = new Uint32Array(90 * 90);
  const srcFreqs = new Uint32Array(91);
  const machCounts = new Uint32Array(90 * 90);
  const machSrcFreqs = new Uint32Array(91);
  let machinePairsCount = 0;

  for (let i = 0; i < nPairs; i++) {
    const sDraw = histSrc[i];
    const tDraw = histTgt[i];
    for (const s of sDraw.winners) {
      if (s >= 1 && s <= 90) {
        srcFreqs[s]++;
        for (const t of tDraw.winners) {
          if (t >= 1 && t <= 90) {
            counts[(s - 1) * 90 + (t - 1)]++;
          }
        }
      }
    }

    if (Array.isArray(sDraw.machine) && sDraw.machine.length > 0) {
      machinePairsCount++;
      for (const m of sDraw.machine) {
        if (m >= 1 && m <= 90) {
          machSrcFreqs[m]++;
          for (const t of tDraw.winners) {
            if (t >= 1 && t <= 90) {
              machCounts[(m - 1) * 90 + (t - 1)]++;
            }
          }
        }
      }
    }
  }

  const pJoint = (5.0 / 90.0) * (5.0 / 90.0);
  const expected = nPairs * pJoint;
  const variance = nPairs * pJoint * (1.0 - pJoint);
  const stdDev = Math.max(1e-9, Math.sqrt(variance));

  const dyads: InterDrawCrossDyadHpc[] = [];
  let sumZ = 0.0;

  for (let s = 1; s <= 90; s++) {
    const sCount = srcFreqs[s];
    const row = (s - 1) * 90;
    for (let t = 1; t <= 90; t++) {
      const o = counts[row + (t - 1)];
      const pTrans = (o + 1.0) / (sCount + 18.0);
      matrix[row + (t - 1)] = pTrans;

      const z = (o - expected) / stdDev;
      sumZ += z;
      const lift = expected > 0 ? o / expected : 1.0;
      const sig = 100.0 / (1.0 + Math.exp(-1.2 * z));

      if (z >= minZScore) {
        dyads.push({
          sourceNumber: s,
          targetNumber: t,
          occurrences: o,
          expectedOccurrences: Math.round(expected * 1000) / 1000,
          zScore: Math.round(z * 1000) / 1000,
          lift: Math.round(lift * 100) / 100,
          significanceScore: Math.round(sig * 10) / 10,
        });
      }
    }
  }

  dyads.sort((a, b) => b.zScore - a.zScore || a.sourceNumber - b.sourceNumber);

  // Dyades canal machine : machine(source) -> gagnants(cible)
  const machineDyads: InterDrawCrossDyadHpc[] = [];
  if (machinePairsCount >= 2) {
    const expectedMach = machinePairsCount * pJoint;
    const varMach = machinePairsCount * pJoint * (1.0 - pJoint);
    const stdDevMach = Math.max(1e-9, Math.sqrt(varMach));

    for (let m = 1; m <= 90; m++) {
      const row = (m - 1) * 90;
      for (let t = 1; t <= 90; t++) {
        const o = machCounts[row + (t - 1)];
        if (o > 0) {
          const z = (o - expectedMach) / stdDevMach;
          const lift = expectedMach > 0 ? o / expectedMach : 1.0;
          const sig = 100.0 / (1.0 + Math.exp(-1.2 * z));

          if (z >= minZScore) {
            machineDyads.push({
              sourceNumber: m,
              targetNumber: t,
              occurrences: o,
              expectedOccurrences: Math.round(expectedMach * 1000) / 1000,
              zScore: Math.round(z * 1000) / 1000,
              lift: Math.round(lift * 100) / 100,
              significanceScore: Math.round(sig * 10) / 10,
            });
          }
        }
      }
    }
    machineDyads.sort((a, b) => b.zScore - a.zScore || a.sourceNumber - b.sourceNumber);
  }

  return {
    dyads,
    machineDyads,
    transitionMatrix: matrix,
    totalPairedDraws: nPairs,
    meanCouplingZ: Math.round((sumZ / 8100.0) * 1000) / 1000,
  };
}

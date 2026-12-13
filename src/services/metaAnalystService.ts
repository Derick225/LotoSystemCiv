import { PlatinumResult, DrawResult, SymbioticContext, PlatinumScenario, PlatinumAudit, Prediction, PlatinumUserOptions, ForensicReport, AlgoWeights } from '../types';
import { get, set } from 'idb-keyval';
import { purifyHistoryForDraw } from '../utils/arrayUtils';
import { getAlgoWeights } from './prediction/predictionFacade';
import { generateMasterPredictionCore } from './prediction/predictionFacade';
import { extractFeatures } from './prediction/featureExtractor';
import { getLocalForensicReports } from './postPredictionAnalysisService';
import { EnhancedMetrics } from './prediction/metrics.types';
import { AlgoKey } from '../shared/prediction.types';
import { computeMarkowitzKellyPortfolio } from './prediction/markowitzKellyPortfolioService';
import { computeSpatioTemporalHawkes2D } from './prediction/spatioTemporalHawkes2DService';
import { updateEntropyKalmanRegime, clearEntropyKalmanCache } from './prediction/stochasticKalmanRegimeService';
import { toEngineOutsiderQuota } from './prediction/engineConfig';
import { binomialUpperTail, benjaminiHochberg } from '../utils/mathUtils';
import {
    initializeLotoEngineWasm,
    clearAndReloadStore,
    CANONICAL_25_GENE_ORDER,
    evaluatePlatinumWalkForwardWasmBatch,
    autoCalibratePlatinumWasmBatch,
} from './wasm/lotoEngineBridge';

// ═══════════════════════════════════════════════════════════════
// CONSTANTS & MATHEMATICAL FOUNDATIONS
// ═══════════════════════════════════════════════════════════════
const MAX_NUM = 90;
const DRAW_SIZE = 5;

/**
 * Exponentielle sécurisée pour éviter les débordements flottants IEEE-754.
 */
const safeExp = (x: number): number => Math.exp(Math.max(-50, Math.min(50, x)));

/**
 * Fonction logistique continue (Sigmoïde standard).
 */
const sigmoid = (z: number): number => 1.0 / (1.0 + safeExp(-z));

// ═══════════════════════════════════════════════════════════════
// MATH KERNEL (PURE DETERMINISTIC FUNCTIONS)
// ═══════════════════════════════════════════════════════════════

/**
 * Normalisation continue d'un vecteur flottant vers l'intervalle [0, 100].
 */
const normalizeVector = (vector: Float64Array): Float64Array => {
    let max = 0;
    for (let i = 1; i <= MAX_NUM; i++) {
        if (vector[i] > max) max = vector[i];
    }
    if (max <= Number.EPSILON) return vector;
    
    const normalized = new Float64Array(vector.length);
    const invMax = 100.0 / max;
    for (let i = 1; i <= MAX_NUM; i++) {
        normalized[i] = vector[i] * invMax;
    }
    return normalized;
};

/**
 * Calcule les statistiques de base (Moyenne, Écart-Type) d'un vecteur sur [1, MAX_NUM].
 */
const computeVectorStats = (vector: Float64Array): { mean: number; stdDev: number; sum: number } => {
    let sum = 0;
    for (let i = 1; i <= MAX_NUM; i++) {
        sum += vector[i];
    }
    const mean = sum / MAX_NUM;
    let sumSq = 0;
    for (let i = 1; i <= MAX_NUM; i++) {
        const diff = vector[i] - mean;
        sumSq += diff * diff;
    }
    const variance = sumSq / MAX_NUM;
    const stdDev = Math.sqrt(variance) || 1.0;
    return { mean, stdDev, sum };
};

/**
 * Standardisation par Z-score continu suivie d'un étalement logistique doux.
 */
const standardizeVector = (vector: Float64Array): Float64Array => {
    const { mean, stdDev } = computeVectorStats(vector);
    const result = new Float64Array(MAX_NUM + 1);
    for (let i = 1; i <= MAX_NUM; i++) {
        const z = (vector[i] - mean) / stdDev;
        result[i] = sigmoid(z) * 100.0;
    }
    return result;
};

/**
 * Calcule l'Entropie Informationnelle Normalisée de Shannon H in [0, 1].
 */
const computeVectorEntropy = (vector: Float64Array): number => {
    let sum = 0;
    for (let i = 1; i <= MAX_NUM; i++) sum += vector[i];
    if (sum <= Number.EPSILON) return 1.0;
    
    let entropy = 0;
    const invSum = 1.0 / sum;
    for (let i = 1; i <= MAX_NUM; i++) {
        const p = vector[i] * invSum;
        if (p > 0) {
            entropy -= p * Math.log(p);
        }
    }
    const maxEntropy = Math.log(MAX_NUM);
    return Math.max(0.0, Math.min(1.0, entropy / maxEntropy));
};

/**
 * Optimiseur Combinatoire Déterministe Multi-Objectif pour les Scénarios Platinum :
 * Remplace l'ancien décalage aveugle d'index par une optimisation réelle de la combinaison
 * combinant :
 *   1. Score latent du profil propre au scénario (alignement Z-score continu),
 *   2. Synergie de co-occurrence pairwise (affinityMap vs référence 5/90),
 *   3. Anti-répétition hypergéométrique par rapport au dernier tirage,
 *   4. Équilibre structurel continu (parité binomiale, décades multinomiales, amplitude),
 *   5. Répulsion orthogonale douce entre scénarios (couverture du portefeuille).
 * ZÉRO HASARD, ZÉRO NOMBRES MAGIQUES, 100% REPRODUCTIBLE.
 */
const optimizeScenarioCombination = (
    vector: Float64Array,
    count: number,
    affinityMap: Float32Array[],
    lastDraw: number[] | undefined,
    usedPortfolioCounts: Float64Array,
    repulsionGain: number,
    structuralStrictness: number = 1.0
): number[] => {
    const { mean: vecMean, stdDev: vecStd } = computeVectorStats(vector);
    const invStd = 1.0 / (vecStd > 1e-9 ? vecStd : 1.0);

    const ranked: { n: number; utility: number }[] = [];
    for (let i = 1; i <= MAX_NUM; i++) {
        const rawScore = vector[i];
        if (rawScore > 0) {
            const z = (rawScore - vecMean) * invStd;
            const rep = repulsionGain * (usedPortfolioCounts[i] || 0);
            ranked.push({ n: i, utility: z - rep * 0.35 });
        }
    }

    if (ranked.length === 0) {
        return Array.from({ length: count }, (_, idx) => idx + 1);
    }

    ranked.sort((a, b) => {
        if (Math.abs(b.utility - a.utility) > 1e-9) {
            return b.utility - a.utility;
        }
        const hashA = (a.n * 2654435761) >>> 0;
        const hashB = (b.n * 2654435761) >>> 0;
        return hashB - hashA;
    });

    // Taille du pool dérivée de la géométrie 5/90 : ~sqrt(90 * 5) * sqrt(2) ≈ 30
    const poolSize = Math.min(ranked.length, Math.max(count, Math.round(Math.sqrt(MAX_NUM * count) * Math.SQRT2)));
    const searchPool = ranked.slice(0, poolSize).map((c) => c.n);

    const lastDrawSet = new Set(lastDraw || []);
    const P0_PAIR = DRAW_SIZE / MAX_NUM;
    const expectedSum = (count * (MAX_NUM + 1)) / 2.0;
    const sumStd = Math.sqrt(((count * (MAX_NUM * MAX_NUM - 1)) / 12.0) * (1.0 - count / MAX_NUM)) || 1.0;

    const evalComboObjective = (combo: number[]): number => {
        const len = combo.length;
        if (len === 0) return -Infinity;

        // 1. Alignement latent normalisé sur le profil du scénario
        let zSum = 0;
        let repSum = 0;
        let evens = 0;
        let overlapLast = 0;
        const decadeCounts = new Uint8Array(10);
        let minN = MAX_NUM + 1;
        let maxN = 0;
        let sumN = 0;

        for (let i = 0; i < len; i++) {
            const n = combo[i];
            zSum += (vector[n] - vecMean) * invStd;
            repSum += usedPortfolioCounts[n] || 0;
            if ((n & 1) === 0) evens++;
            if (lastDrawSet.has(n)) overlapLast++;
            const dec = Math.min(9, Math.floor(n / 10));
            decadeCounts[dec]++;
            if (n < minN) minN = n;
            if (n > maxN) maxN = n;
            sumN += n;
        }

        const profileTerm = (zSum / len) * 6.0;
        const repulsionTerm = (repSum / len) * repulsionGain * 1.4;

        // 2. Synergie de co-occurrence pairwise
        let affinityLiftSum = 0;
        let pairCount = 0;
        for (let i = 0; i < len; i++) {
            const row = affinityMap[combo[i]];
            if (!row) continue;
            for (let j = i + 1; j < len; j++) {
                const aff = row[combo[j]] || 0;
                const lift = Math.max(0.25, aff / P0_PAIR);
                affinityLiftSum += Math.log(lift);
                pairCount++;
            }
        }
        const affinityTerm = pairCount > 0 ? (affinityLiftSum / pairCount) * 1.1 : 0.0;

        // 3. Anti-répétition hypergéométrique
        let repetitionPenalty = 0;
        if (lastDrawSet.size > 0) {
            const expInt = (len * DRAW_SIZE) / MAX_NUM;
            const varInt = len * P0_PAIR * (1.0 - P0_PAIR) * ((MAX_NUM - DRAW_SIZE) / (MAX_NUM - 1.0));
            const zInt = Math.max(0, overlapLast - expInt) / Math.sqrt(Math.max(1e-6, varInt));
            repetitionPenalty = Math.min(4.0, zInt * zInt) * 0.45;
        }

        // 4. Équilibre structurel continu (parité binomiale, décades multinomiales, somme)
        const stdEvens = Math.sqrt(len * 0.25) || 0.5;
        const zEvens = (evens - len * 0.5) / stdEvens;
        const parityPenalty = Math.min(3.5, zEvens * zEvens) * 0.35;

        let maxDec = 0;
        for (let d = 0; d < 10; d++) {
            if (decadeCounts[d] > maxDec) maxDec = decadeCounts[d];
        }
        const expDec = len / 10.0;
        const stdDec = Math.sqrt(len * 0.1 * 0.9) || 0.3;
        const zDec = Math.max(0, maxDec - expDec) / stdDec;
        const decadePenalty = Math.min(4.0, zDec * zDec) * 0.35;

        let sumPenalty = 0;
        if (len === count) {
            const zSumStruct = Math.abs(sumN - expectedSum) / sumStd;
            sumPenalty = Math.min(3.0, zSumStruct * zSumStruct) * 0.25;
        }

        const structurePenalty = structuralStrictness * (parityPenalty + decadePenalty + sumPenalty);

        return profileTerm + affinityTerm - repulsionTerm - repetitionPenalty - structurePenalty;
    };

    // Construction gloutonne déterministe
    const picked: number[] = [];
    const pickedSet = new Set<number>();

    while (picked.length < count && picked.length < searchPool.length) {
        let bestCand = -1;
        let bestObj = -Infinity;

        for (let i = 0; i < searchPool.length; i++) {
            const cand = searchPool[i];
            if (pickedSet.has(cand)) continue;
            const obj = evalComboObjective([...picked, cand]);
            if (obj > bestObj + 1e-9) {
                bestObj = obj;
                bestCand = cand;
            } else if (Math.abs(obj - bestObj) <= 1e-9 && bestCand !== -1) {
                const hC = (cand * 2654435761) >>> 0;
                const hB = (bestCand * 2654435761) >>> 0;
                if (hC > hB) bestCand = cand;
            }
        }

        if (bestCand === -1) break;
        picked.push(bestCand);
        pickedSet.add(bestCand);
    }

    // Raffinement local 1-swap déterministe (2 passes)
    let bestCombo = [...picked];
    let bestObjective = evalComboObjective(bestCombo);

    for (let sweep = 0; sweep < 2; sweep++) {
        let improved = false;
        const currentSet = new Set(bestCombo);
        for (let slot = 0; slot < bestCombo.length; slot++) {
            const original = bestCombo[slot];
            for (let i = 0; i < searchPool.length; i++) {
                const cand = searchPool[i];
                if (currentSet.has(cand)) continue;
                const trial = [...bestCombo];
                trial[slot] = cand;
                const trialObj = evalComboObjective(trial);
                if (trialObj > bestObjective + 1e-9) {
                    currentSet.delete(original);
                    currentSet.add(cand);
                    bestCombo = trial;
                    bestObjective = trialObj;
                    improved = true;
                    break;
                }
            }
        }
        if (!improved) break;
    }

    // Garde-fou invariant : la densité moyenne du ticket dans son propre vecteur reste > moyenne du profil
    const selMean = bestCombo.reduce((acc, n) => acc + vector[n], 0) / Math.max(1, bestCombo.length);
    if (selMean <= vecMean && vecStd > 1e-9) {
        const pureTop = [...ranked]
            .sort((a, b) => vector[b.n] - vector[a.n])
            .slice(0, count)
            .map((c) => c.n);
        return pureTop.sort((a, b) => a - b);
    }

    return bestCombo.sort((a, b) => a - b);
};

// ═══════════════════════════════════════════════════════════════
// PLATINUM ENGINE (META-ANALYST FLAGSHIP)
// ═══════════════════════════════════════════════════════════════
export async function generatePlatinumPredictionCore(
    drawName: string,
    rawHistory: DrawResult[],
    metrics?: EnhancedMetrics,
    userOptions?: PlatinumUserOptions | null,
    symbioticContext?: SymbioticContext | null,
    _basePrediction?: Prediction,
    onProgress?: (progress: number, message: string) => void,
    temporalDepth?: number,
    useSpatioTemporalHawkes: boolean = true,
    preloadedForensicReports?: ForensicReport[],
    customWeights?: AlgoWeights,
    isForensicOptimized: boolean = false,
    adversarialMode: boolean = false,
    forcedOutsiderCount?: number | null,
): Promise<PlatinumResult> {
    // 0. ISOLATION ABSOLUE DU TIRAGE
    const history = purifyHistoryForDraw(drawName, rawHistory);
    if (history.length < 10) throw new Error("Dataset insuffisant pour l'inférence Platinum.");
    
    onProgress?.(5, "Calibrage du réseau de neurones artificiels...");

    const opts: PlatinumUserOptions = {
        regimePivot: userOptions?.regimePivot ?? 0.80,
        forensicGain: userOptions?.forensicGain ?? 1.0,
        phaseFrequency: userOptions?.phaseFrequency ?? 1.0,
        shannonEntropyFilter: userOptions?.shannonEntropyFilter ?? false,
    };

    // 1. ACQUISITION DES SIGNAUX MULTI-TENSORIELS (sans couplage au store)
    const weights = (customWeights && Object.keys(customWeights).length > 0)
        ? customWeights
        : await getAlgoWeights(drawName);
    const finalTemporalDepth = temporalDepth && temporalDepth > 0 ? Math.min(history.length, temporalDepth) : (temporalDepth === 0 ? history.length : Math.min(history.length, 100));
    
    const masterPred = _basePrediction || await generateMasterPredictionCore(
        drawName,
        history,
        finalTemporalDepth,
        weights,
        metrics,
        symbioticContext || undefined,
        false,
        adversarialMode,
        toEngineOutsiderQuota(forcedOutsiderCount),
        isForensicOptimized,
        useSpatioTemporalHawkes ?? true,
        (p, msg) => { onProgress?.(Math.round(p * 0.65), msg); },
        preloadedForensicReports
    );

    const breakdowns = masterPred.breakdown || {};
    const localFeatures = await extractFeatures(drawName, history);

    // 2. VECTORISATION STANDARDISÉE DE L'ENSEMBLE DES TENSEURS ALGORITHMIQUES DU REGISTRE
    const allAlgoKeys = Object.values(AlgoKey);
    const rawVectors: Record<AlgoKey, Float64Array> = {} as any;
    allAlgoKeys.forEach((k) => {
      rawVectors[k] = new Float64Array(MAX_NUM + 1);
    });

    for (let i = 1; i <= MAX_NUM; i++) {
        const bd = breakdowns[i] || {};
        allAlgoKeys.forEach((k) => {
          let val = bd[k];
          if (val === undefined || Number.isNaN(val)) {
            if (k === AlgoKey.FREQUENCY) val = (localFeatures.freqMap[i] * (100 / history.length)) || 0;
            else if (k === AlgoKey.GAPS) {
              const currentGap = localFeatures.gapsMap[i] || 0;
              val = currentGap > 0 ? (history.length / currentGap) : 0;
            } else if (k === AlgoKey.MOMENTUM) val = (localFeatures.momentumMap[i] * 10) || 0;
            else if (k === AlgoKey.MARKOV) val = (localFeatures.markovMap[i] * 10) || 0;
            else if (k === AlgoKey.SPECTRAL) val = (Array.isArray(metrics?.spectral) ? metrics.spectral.find((s: any) => s.number === i)?.energy : 0) || 0;
            else val = 0;
          }
          rawVectors[k][i] = val;
        });
    }

    // 2. MODÉLISATION HAWKES SPATIO-TEMPORELLE 2D CONTINUE (GRILLE 9x10 & MEMOIRE MULTI-LAGS)
    const hawkes2DReport = useSpatioTemporalHawkes ? computeSpatioTemporalHawkes2D(history, 35) : null;
    if (hawkes2DReport) {
        hawkes2DReport.nodes.forEach(node => {
            if (node.number >= 1 && node.number <= MAX_NUM) {
                rawVectors[AlgoKey.SPATIAL][node.number] += node.spatialNeighborhoodExcitation * 10.0;
                rawVectors[AlgoKey.MOMENTUM][node.number] += node.temporalExcitation * 10.0;
            }
        });
    }

    const stdVectors: Record<AlgoKey, Float64Array> = {} as any;
    allAlgoKeys.forEach((k) => {
      stdVectors[k] = standardizeVector(rawVectors[k]);
    });

    const stdFreq = stdVectors[AlgoKey.FREQUENCY];
    const stdGap = stdVectors[AlgoKey.GAPS];
    const stdMomentum = stdVectors[AlgoKey.MOMENTUM];
    const stdSpectral = stdVectors[AlgoKey.SPECTRAL];
    const stdMarkov = stdVectors[AlgoKey.MARKOV];
    const stdBayes = stdVectors[AlgoKey.BAYES];
    const stdFractal = stdVectors[AlgoKey.FRACTAL];
    const stdSpatial = stdVectors[AlgoKey.SPATIAL];

    onProgress?.(70, "Agrégation non-linéaire tensorielle & Couplage thermodynamique...");

    // 3. COUPLAGE THERMODYNAMIQUE & SYNERGIE DE COUVERTURE (Pondération dynamique synchronisée)
    const rawSums = new Float64Array(MAX_NUM + 1);
    const fracSpec = new Float64Array(MAX_NUM + 1);
    const quantAi = new Float64Array(MAX_NUM + 1);
    
    let maxRawSum = Number.EPSILON;
    let maxFracSpec = Number.EPSILON;
    let maxQuantAi = Number.EPSILON;

    for (let i = 1; i <= MAX_NUM; i++) {
        let sumVal = 0;
        allAlgoKeys.forEach((k) => {
          const w = weights[k] ?? 0.0;
          if (w > 0) {
            sumVal += stdVectors[k][i] * w;
          }
        });
        rawSums[i] = sumVal;
        if (sumVal > maxRawSum) maxRawSum = sumVal;

        const fs = stdFractal[i] * stdSpectral[i];
        fracSpec[i] = fs;
        if (fs > maxFracSpec) maxFracSpec = fs;

        const qa = stdSpatial[i] * stdBayes[i];
        quantAi[i] = qa;
        if (qa > maxQuantAi) maxQuantAi = qa;
    }

    // Calcul continu de l'entropie des inputs pour le couplage thermodynamique
    const inputEntropy = computeVectorEntropy(normalizeVector(rawSums));
    const thermoBeta = sigmoid(10.0 * (inputEntropy - 0.5));
    const weightFractal = 0.75 * (1.0 - thermoBeta) + 0.25 * thermoBeta;
    const weightQuantum = 0.25 * (1.0 - thermoBeta) + 0.75 * thermoBeta;

    const consensusVector = new Float64Array(MAX_NUM + 1);

    for (let i = 1; i <= MAX_NUM; i++) {
        const normSum = rawSums[i] / maxRawSum;
        // Activation sigmoïdale douce continue
        const activation = sigmoid(3.0 * (normSum - 0.5));
        
        const normFracSpec = fracSpec[i] / maxFracSpec;
        const normQuantAi = quantAi[i] / maxQuantAi;
        
        const combinedSynergy = (normFracSpec * weightFractal) + (normQuantAi * weightQuantum);
        const synergyMultiplier = safeExp(0.6 * (combinedSynergy - 0.5));

        let score = activation * rawSums[i] * synergyMultiplier;

        // Modulations contextuelles symbiotiques continues
        if (symbioticContext?.spatialHotZones?.includes(i)) {
            score *= (1.0 + (symbioticContext.spatialHotZones.length / MAX_NUM));
        }
        if (symbioticContext?.forestVotes?.[i]) {
            score *= (1.0 + symbioticContext.forestVotes[i]);
        }

        // Consensus direct depuis les scores fusionnés, sans modulation post-hoc.
        consensusVector[i] = score;
    }

    // Fallback de sécurité invariant
    let vectorSum = 0;
    for (let i = 1; i <= MAX_NUM; i++) vectorSum += consensusVector[i];
    if (vectorSum <= Number.EPSILON) {
        masterPred.suggestedNumbers.forEach(n => {
            if (n >= 1 && n <= MAX_NUM) consensusVector[n] += maxRawSum;
        });
        masterPred.candidates.forEach((n, idx) => {
            if (n >= 1 && n <= MAX_NUM) consensusVector[n] += maxRawSum * safeExp(-idx / (masterPred.candidates.length || 1));
        });
        for (let i = 1; i <= MAX_NUM; i++) {
            if (consensusVector[i] === 0) consensusVector[i] = 1.0;
        }
    }

    let normalizedVector = normalizeVector(consensusVector);

    // 4. FILTRE DE SHANNON DIFFÉRENTIABLE CONTINU (SANS SEUIL ABRUPT)
    if (opts.shannonEntropyFilter) {
        const { mean: meanConsensus, stdDev: stdConsensus } = computeVectorStats(normalizedVector);
        const filteredVector = new Float64Array(MAX_NUM + 1);
        
        for (let i = 1; i <= MAX_NUM; i++) {
            const z = (normalizedVector[i] - meanConsensus) / stdConsensus;
            // Transition continue de débruitage : les signaux sous la moyenne sont amortis continûment
            const gate = sigmoid(2.5 * z);
            filteredVector[i] = normalizedVector[i] * (gate + (1.0 - gate) * 0.2);
        }
        normalizedVector = normalizeVector(filteredVector);
    }

    const normalizedMomentum = normalizeVector(rawVectors[AlgoKey.MOMENTUM]);
    const normalizedGap = normalizeVector(rawVectors[AlgoKey.GAPS]);
    const normalizedSpectral = normalizeVector(rawVectors[AlgoKey.SPECTRAL]);

    // 5. ANALYSE STATISTIQUE DU RÉGIME CONTINU (FILTRE DE KALMAN STOCHASTIQUE EKF & DÉTECTION DE RUPTURE)
    onProgress?.(80, "Analyse d'entropie du régime & Filtrage de Kalman EKF...");
    const rawEntropy = computeVectorEntropy(normalizedVector);
    const kalmanRegime = updateEntropyKalmanRegime({
        drawName,
        measuredEntropy: rawEntropy,
        historyLength: history.length,
        regimePivot: opts.regimePivot,
    });
    const entropyScore = kalmanRegime.filteredEntropy;
    const regime = kalmanRegime.regime;
    const pStable = kalmanRegime.probStable;
    const pChaotic = kalmanRegime.probChaotic;
    const pTransition = kalmanRegime.probTransition;

    // 6. GÉNÉRATION DES 6 SCÉNARIOS STRATÉGIQUES HYPER-CONVERGENTS
    onProgress?.(85, "Génération des scénarios stratégiques déterministes...");
    const scenarioDrafts: Omit<PlatinumScenario, 'risk'>[] = [];
    const freqPhase = opts.phaseFrequency;
    const lastDrawGagnants = history[0]?.gagnants;
    const usedPortfolioCounts = new Float64Array(MAX_NUM + 1);
    const registerScenarioNumbers = (nums: number[], weight: number = 1.0) => {
        for (const n of nums) {
            if (n >= 1 && n <= MAX_NUM) usedPortfolioCounts[n] += weight;
        }
    };

    // Intensité continue d'orthogonalité inter-scénarios dérivée de l'entropie et du déphasage utilisateur
    const baseRepulsionGain =
        (0.25 + 0.45 * entropyScore) * Math.max(0.2, Math.min(2.0, freqPhase));

    // Ratios d'harmoniques de variance
    const statsVector = computeVectorStats(normalizedVector);
    const statsMomentum = computeVectorStats(normalizedMomentum);
    const statsGap = computeVectorStats(normalizedGap);

    const gammaRatio = statsMomentum.stdDev / (statsVector.stdDev + statsMomentum.stdDev + Number.EPSILON);
    const deltaRatio = statsGap.stdDev / (statsVector.stdDev + statsGap.stdDev + Number.EPSILON);

    // Vecteur de rupture analytique 5/90 par survie géométrique P(gap) = 1 - (85/90)^gap
    const rawCycleSurvival = new Float64Array(MAX_NUM + 1);
    for (let i = 1; i <= MAX_NUM; i++) {
        const g = Math.max(0, localFeatures.gapsMap[i] || 0);
        rawCycleSurvival[i] = (1.0 - Math.pow((MAX_NUM - DRAW_SIZE) / MAX_NUM, g)) * 100.0;
    }
    const stdCycleSurvival = standardizeVector(rawCycleSurvival);

    // Excitation Hawkes 2D normalisée pour Gamma Burst
    const rawHawkes2D = new Float64Array(MAX_NUM + 1);
    if (hawkes2DReport) {
        for (const node of hawkes2DReport.nodes) {
            if (node.number >= 1 && node.number <= MAX_NUM) {
                rawHawkes2D[node.number] = node.normalizedScore;
            }
        }
    }
    const stdHawkes2D = standardizeVector(rawHawkes2D);

    // Indice relatif de densité spectrale : ratio de l'énergie moyenne de la sélection sur
    // l'énergie moyenne des 90 numéros, projeté continûment dans [0,100] par
    //   100·r²/(1+r²) ≡ 50·(1+tanh(ln r))
    const computeScenarioIndex = (selectedNums: number[], targetVector: Float64Array): number => {
        let setSum = 0;
        for (const num of selectedNums) {
            setSum += targetVector[num] || 0;
        }
        let globalSum = 0;
        for (let i = 1; i <= MAX_NUM; i++) {
            globalSum += targetVector[i] || 0;
        }
        const setMean = setSum / (selectedNums.length || 1);
        const globalMean = globalSum / MAX_NUM;
        const ratio = setMean / (globalMean + Number.EPSILON);
        const squared = ratio * ratio;
        return 100.0 * squared / (1.0 + squared);
    };

    // Helper de calcul continu de l'empreinte spectrale d'un scénario sur les 6 Macro-Familles
    const computeScenarioMacroFingerprint = (numbers: number[]) => {
        const definitions = [
            { key: 'FREQ_MARKOV', name: 'Fréquence & Markov', getVal: (n: number) => (stdFreq[n] + stdMarkov[n]) / 2.0 },
            { key: 'GAPS_CADENCE', name: 'Écarts & Cadences', getVal: (n: number) => stdGap[n] },
            { key: 'TEMPORAL_HAWKES', name: 'Temporel & Hawkes', getVal: (n: number) => stdMomentum[n] },
            { key: 'SPECTRAL_FOURIER', name: 'Spectral & Harmonique', getVal: (n: number) => stdSpectral[n] },
            { key: 'SPATIAL_FRACTAL', name: 'Spatial & Fractal', getVal: (n: number) => (stdSpatial[n] + stdFractal[n]) / 2.0 },
            {
              key: 'MACHINE_BAYES',
              name: 'Machine & Bayes',
              getVal: (n: number) =>
                (weights[AlgoKey.MACHINE_TRANSFER] ?? 0) > 0
                  ? (stdBayes[n] + stdVectors[AlgoKey.MACHINE_TRANSFER][n]) / 2.0
                  : stdBayes[n]
            }
        ];

        let totalEnergy = 0;
        const rawEnergies = definitions.map(def => {
            let energy = 0;
            numbers.forEach(n => {
                energy += Math.max(0.05, def.getVal(n) + 2.0);
            });
            totalEnergy += energy;
            return { def, energy };
        });

        return rawEnergies.map(({ def, energy }) => ({
            familyKey: def.key,
            familyName: def.name,
            energyPct: parseFloat(((energy / (totalEnergy || 1.0)) * 100).toFixed(1))
        }));
    };

    // SCÉNARIO ALPHA : ALPHA CORE (Gènes fondamentaux + synergie d'affinité ancrée par Kalman stable)
    const alphaVector = new Float64Array(MAX_NUM + 1);
    const wFreqAlpha = Math.max(0, weights[AlgoKey.FREQUENCY] ?? 0);
    const wMarkovAlpha = Math.max(0, weights[AlgoKey.MARKOV] ?? 0);
    const wGapsAlpha = Math.max(0, weights[AlgoKey.GAPS] ?? 0);
    const wBayesAlpha = Math.max(0, weights[AlgoKey.BAYES] ?? 0);
    const wAffAlpha = Math.max(0, weights[AlgoKey.AFFINITY] ?? 0);
    const wSumAlpha = wFreqAlpha + wMarkovAlpha + wGapsAlpha + wBayesAlpha + wAffAlpha;
    const stdAffinity = stdVectors[AlgoKey.AFFINITY];
    const alphaCoreShare = 0.35 + 0.30 * pStable;
    for (let i = 1; i <= MAX_NUM; i++) {
        const corePriors = wSumAlpha > 1e-9
            ? (stdFreq[i] * wFreqAlpha +
               stdMarkov[i] * wMarkovAlpha +
               stdGap[i] * wGapsAlpha +
               stdBayes[i] * wBayesAlpha +
               stdAffinity[i] * wAffAlpha) / wSumAlpha
            : (stdFreq[i] + stdMarkov[i] + stdGap[i] + stdBayes[i] + stdAffinity[i]) / 5.0;
        alphaVector[i] = normalizedVector[i] * (1.0 - alphaCoreShare) + corePriors * alphaCoreShare;
    }
    const normAlpha = normalizeVector(alphaVector);
    const alphaNumbers = optimizeScenarioCombination(
        normAlpha,
        DRAW_SIZE,
        localFeatures.affinityMap,
        lastDrawGagnants,
        usedPortfolioCounts,
        0.0,
        1.15
    );
    registerScenarioNumbers(alphaNumbers, 1.0);
    const alphaIndex = computeScenarioIndex(alphaNumbers, normAlpha);
    scenarioDrafts.push({
        id: 'alpha',
        name: 'Alpha Core',
        description: 'Convergence maximale MAP : fusion des gènes fondamentaux, équilibre structurel et synergie pairwise d\'affinité.',
        numbers: alphaNumbers,
        relativeIndex: alphaIndex,
        color: '#10b981',
        regimeFit: Math.round(Math.max(1, Math.min(99, (0.72 * pStable + 0.22 * pTransition + 0.06 * pChaotic) * 100))),
        strategyLiftHint: 'Ancres MAP & Affinité Pairwise',
        genomicProfile: {
            focus: 'Gènes purs Fréquence, Markov, Écarts, Bayes & Affinité',
            entropyRegimeAdaptive: false,
            macroFingerprint: computeScenarioMacroFingerprint(alphaNumbers)
        }
    });

    // SCÉNARIO BETA : BETA FLOW (Harmonique Orbitale modulée activement par phaseFrequency & résonance inter-tirages)
    const betaVector = new Float64Array(MAX_NUM + 1);
    const stdGapSeq = stdVectors[AlgoKey.GAP_SEQUENCE];
    const stdInterDraw = stdVectors[AlgoKey.INTER_DRAW_RESONANCE];
    const betaSpectralShare = 0.34 + 0.28 * (pTransition + 0.5 * pChaotic);
    const phasePeriod = MAX_NUM / DRAW_SIZE; // 18 tirages (période fondamentale)
    for (let i = 1; i <= MAX_NUM; i++) {
        const phaseAngle =
            freqPhase *
            ((2.0 * Math.PI * ((i - 1) % phasePeriod)) / phasePeriod +
                ((stdGapSeq[i] - 50.0) / 50.0) * Math.PI);
        const harmonicEnvelope = 0.65 + 0.70 * (0.5 + 0.5 * Math.cos(phaseAngle));
        const resonanceBlend = (stdSpectral[i] * 0.50 + stdGapSeq[i] * 0.25 + stdInterDraw[i] * 0.25) * harmonicEnvelope;
        betaVector[i] = normalizedVector[i] * (1.0 - betaSpectralShare) + resonanceBlend * betaSpectralShare;
    }
    const normBeta = normalizeVector(betaVector);
    const betaNumbers = optimizeScenarioCombination(
        normBeta,
        DRAW_SIZE,
        localFeatures.affinityMap,
        lastDrawGagnants,
        usedPortfolioCounts,
        baseRepulsionGain,
        1.0
    );
    registerScenarioNumbers(betaNumbers, 0.9);
    const betaIndex = computeScenarioIndex(betaNumbers, normBeta);
    scenarioDrafts.push({
        id: 'beta',
        name: 'Beta Flow',
        description: `Harmoniques spectrales et résonance inter-tirages sous modulation de phase orbitale (φ = ${freqPhase.toFixed(1)} rad).`,
        numbers: betaNumbers,
        relativeIndex: betaIndex,
        color: '#6366f1',
        regimeFit: Math.round(Math.max(1, Math.min(99, (0.64 * pTransition + 0.26 * pStable + 0.10 * pChaotic) * 100))),
        strategyLiftHint: `Phase Spectrale φ=${freqPhase.toFixed(1)}`,
        genomicProfile: {
            focus: 'Harmonique orbitale, séquence d\'écarts & résonance réseau',
            entropyRegimeAdaptive: regime !== 'STABLE',
            macroFingerprint: computeScenarioMacroFingerprint(betaNumbers)
        }
    });

    // SCÉNARIO GAMMA : GAMMA BURST (Gènes cinétiques purs + Excitation Spatio-Temporelle Hawkes 2D)
    const gammaVector = new Float64Array(MAX_NUM + 1);
    const wMomGamma = Math.max(0, weights[AlgoKey.MOMENTUM] ?? 0);
    const wTrendGamma = Math.max(0, weights[AlgoKey.GAP_TREND] ?? 0);
    const wTempGamma = Math.max(0, weights[AlgoKey.TEMPORAL] ?? 0);
    const wSumGamma = wMomGamma + wTrendGamma + wTempGamma;
    const stdGapTrend = stdVectors[AlgoKey.GAP_TREND];
    const stdTemporal = stdVectors[AlgoKey.TEMPORAL];
    const gammaKineticShare = Math.max(0.25, Math.min(0.75, gammaRatio * (0.85 + 0.35 * (pTransition + pChaotic))));
    for (let i = 1; i <= MAX_NUM; i++) {
        const kineticGene = wSumGamma > 1e-9
            ? (stdMomentum[i] * wMomGamma + stdGapTrend[i] * wTrendGamma + stdTemporal[i] * wTempGamma) / wSumGamma
            : (stdMomentum[i] + stdGapTrend[i] + stdTemporal[i]) / 3.0;
        const kineticWithHawkes = hawkes2DReport
            ? kineticGene * 0.72 + stdHawkes2D[i] * 0.28
            : kineticGene;
        gammaVector[i] = normalizedVector[i] * (1.0 - gammaKineticShare) + kineticWithHawkes * gammaKineticShare;
    }
    const normGamma = normalizeVector(gammaVector);
    const gammaNumbers = optimizeScenarioCombination(
        normGamma,
        DRAW_SIZE,
        localFeatures.affinityMap,
        lastDrawGagnants,
        usedPortfolioCounts,
        baseRepulsionGain,
        0.9
    );
    registerScenarioNumbers(gammaNumbers, 0.85);
    const gammaIndex = computeScenarioIndex(gammaNumbers, normGamma);
    scenarioDrafts.push({
        id: 'gamma',
        name: 'Gamma Burst',
        description: 'Dynamique cinétique pilotée par Momentum, Tendance d\'Écart, Temporel et excitation Hawkes 2D.',
        numbers: gammaNumbers,
        relativeIndex: gammaIndex,
        color: '#f43f5e',
        regimeFit: Math.round(Math.max(1, Math.min(99, (0.54 * pTransition + 0.36 * pChaotic + 0.10 * pStable) * 100))),
        strategyLiftHint: hawkes2DReport ? 'Cinétique & Hawkes 2D' : 'Impulsion Cinétique',
        genomicProfile: {
            focus: 'Dynamique cinétique (Momentum, Tendance, Temporel & Hawkes 2D)',
            entropyRegimeAdaptive: regime === 'CHAOTIC',
            macroFingerprint: computeScenarioMacroFingerprint(gammaNumbers)
        }
    });

    // SCÉNARIO DELTA : DELTA CONVERGENCE (Survie Analytique 5/90, Cadence & Bandes d'Écarts)
    const deltaVector = new Float64Array(MAX_NUM + 1);
    const stdGapCadence = stdVectors[AlgoKey.GAP_CADENCE];
    const stdGapBand = stdVectors[AlgoKey.GAP_BAND_SEQUENCE];
    const deltaShare = Math.max(0.28, Math.min(0.72, deltaRatio * (0.85 + 0.30 * (pStable + 0.5 * pTransition))));
    for (let i = 1; i <= MAX_NUM; i++) {
        const gapComposite =
            stdGap[i] * 0.34 +
            stdCycleSurvival[i] * 0.32 +
            stdGapCadence[i] * 0.18 +
            stdGapBand[i] * 0.16;
        deltaVector[i] = normalizedVector[i] * (1.0 - deltaShare) + gapComposite * deltaShare;
    }
    const normDelta = normalizeVector(deltaVector);
    const deltaNumbers = optimizeScenarioCombination(
        normDelta,
        DRAW_SIZE,
        localFeatures.affinityMap,
        lastDrawGagnants,
        usedPortfolioCounts,
        baseRepulsionGain,
        1.05
    );
    registerScenarioNumbers(deltaNumbers, 0.85);
    const deltaIndex = computeScenarioIndex(deltaNumbers, normDelta);
    scenarioDrafts.push({
        id: 'delta',
        name: 'Delta Convergence',
        description: 'Survie analytique 5/90 (1-(85/90)^écart), cadences et bandes d\'écarts pour cibler les ruptures de cycle.',
        numbers: deltaNumbers,
        relativeIndex: deltaIndex,
        color: '#f59e0b',
        regimeFit: Math.round(Math.max(1, Math.min(99, (0.48 * pStable + 0.42 * pTransition + 0.10 * pChaotic) * 100))),
        strategyLiftHint: 'Survie 5/90 & Cadence',
        genomicProfile: {
            focus: 'Restitution de cycle 5/90, cadence & bandes d\'écarts',
            entropyRegimeAdaptive: false,
            macroFingerprint: computeScenarioMacroFingerprint(deltaNumbers)
        }
    });

    // SCÉNARIO EPSILON : EPSILON FORENSIC (Repondération génomique causale isolée au tirage, sans biais near-miss)
    const epsilonVector = new Float64Array(MAX_NUM + 1);
    const geneForensicDelta: Record<string, number> = {};
    allAlgoKeys.forEach((k) => { geneForensicDelta[k] = 0; });
    let isolatedReportsCount = 0;

    try {
        onProgress?.(90, "Calcul des corrections agentiques (Epsilon)...");
        const rawForensicReports = preloadedForensicReports || await getLocalForensicReports() || [];
        const normalizedTargetDraw = drawName.trim().toLowerCase();
        const recentReports = rawForensicReports
            .filter((r: ForensicReport) => (r.drawName || '').trim().toLowerCase() === normalizedTargetDraw)
            .slice(0, 10);
        isolatedReportsCount = recentReports.length;
        const gain = opts.forensicGain;
        const halfLife = Math.max(1.0, recentReports.length / 2.0);

        recentReports.forEach((report: ForensicReport, index: number) => {
            const recencyWeight = Math.exp((-Math.LN2 * index) / halfLife);

            report.proposedAdjustments?.forEach((adj) => {
                if (adj.algo && Object.prototype.hasOwnProperty.call(geneForensicDelta, adj.algo)) {
                    const delta = Number.isFinite(adj.proposedWeightChange) ? adj.proposedWeightChange : 0;
                    geneForensicDelta[adj.algo] += delta * recencyWeight * gain;
                }
            });

            report.algorithmicDrift?.forEach((drift) => {
                if (drift.algo && Object.prototype.hasOwnProperty.call(geneForensicDelta, drift.algo)) {
                    const driftScore = Number.isFinite(drift.driftScore) ? Math.abs(drift.driftScore) : 0;
                    const normalizedIntensity = Math.tanh(driftScore / 100.0);
                    const signedDelta = drift.direction === 'underestimating'
                        ? normalizedIntensity
                        : -normalizedIntensity;
                    geneForensicDelta[drift.algo] += signedDelta * recencyWeight * gain;
                }
            });
        });
    } catch (e) {
        console.error("Forensic integration failed", e);
    }

    const forensicGeneWeights: Record<string, number> = {};
    let totalForensicGeneWeight = 0;
    allAlgoKeys.forEach((k) => {
        const baseW = Math.max(0, weights[k] ?? 0);
        if (baseW <= 0) {
            forensicGeneWeights[k] = 0;
            return;
        }
        const modulation = 2.0 * sigmoid(geneForensicDelta[k]);
        const modulatedW = baseW * modulation;
        forensicGeneWeights[k] = modulatedW;
        totalForensicGeneWeight += modulatedW;
    });

    const blendAlpha = isolatedReportsCount > 0 && totalForensicGeneWeight > 1e-9
        ? Math.tanh((opts.forensicGain * isolatedReportsCount) / Math.sqrt(MAX_NUM)) * 0.65
        : 0.0;

    for (let i = 1; i <= MAX_NUM; i++) {
        let forensicProj = 0;
        if (totalForensicGeneWeight > 1e-9) {
            allAlgoKeys.forEach((k) => {
                const fw = forensicGeneWeights[k] / totalForensicGeneWeight;
                if (fw > 0) {
                    forensicProj += stdVectors[k][i] * fw;
                }
            });
        } else {
            forensicProj = normalizedVector[i];
        }
        epsilonVector[i] = normalizedVector[i] * (1.0 - blendAlpha) + forensicProj * blendAlpha;
    }

    const normEpsilon = normalizeVector(epsilonVector);
    const epsilonNumbers = optimizeScenarioCombination(
        normEpsilon,
        DRAW_SIZE,
        localFeatures.affinityMap,
        lastDrawGagnants,
        usedPortfolioCounts,
        isolatedReportsCount > 0 ? baseRepulsionGain * 0.65 : baseRepulsionGain * 1.1,
        1.0
    );
    registerScenarioNumbers(epsilonNumbers, 0.75);
    const epsilonIndex = computeScenarioIndex(epsilonNumbers, normEpsilon);
    scenarioDrafts.push({
        id: 'epsilon',
        name: 'Epsilon Forensic',
        description: 'Adaptation génomique isolée au tirage : réajuste continûment les gènes AlgoKey selon les dérives mesurées.',
        numbers: epsilonNumbers,
        relativeIndex: epsilonIndex,
        color: '#8b5cf6',
        regimeFit: Math.round(Math.max(1, Math.min(99, (0.50 * pTransition + 0.35 * pStable + 0.15 * pChaotic) * 100))),
        strategyLiftHint: isolatedReportsCount > 0 ? `${isolatedReportsCount} Autopsie(s)` : 'Régularisation Neutre',
        genomicProfile: {
            focus: 'Repondération causale des gènes AlgoKey par dérives post-mortem',
            entropyRegimeAdaptive: false,
            macroFingerprint: computeScenarioMacroFingerprint(epsilonNumbers)
        }
    });

    // SCÉNARIO ZETA : ZETA ADVERSARIAL (Sous-espace orthogonal normalisé Z-score, zéro saturation exponentielle)
    const zetaVector = new Float64Array(MAX_NUM + 1);
    const { mean: meanNorm, stdDev: stdNorm } = statsVector;

    // Pré-calcul Z-score du signal orthogonal pour corriger la saturation sigmoid(2*[-100,100])
    const rawOrthogonal = new Float64Array(MAX_NUM + 1);
    for (let i = 1; i <= MAX_NUM; i++) {
        rawOrthogonal[i] = ((stdSpectral[i] + stdFractal[i] + stdSpatial[i]) / 3.0) - ((stdFreq[i] + stdMarkov[i]) / 2.0);
    }
    const statsOrthogonal = computeVectorStats(rawOrthogonal);

    const inverseTempBeta = (1.0 / (stdNorm || 1.0)) * (1.0 + Math.tanh(2.5 * (entropyScore - 0.5)));
    const entropyModulator = 1.0 + Math.tanh(2.0 * Math.max(0, entropyScore - 0.40));
    const meanGapVal = statsGap.mean || (MAX_NUM / 5.0);
    const stdShadowGene = stdVectors[AlgoKey.SHADOW_PROBABILITY];

    for (let i = 1; i <= MAX_NUM; i++) {
        const zCons = (normalizedVector[i] - meanNorm) / (stdNorm || 1.0);

        // 1. Inversion continue de Boltzmann bornée et tempérée par l'entropie
        const boltzmannAntiConsensus = sigmoid(-inverseTempBeta * zCons * (1.0 - 0.4 * entropyScore)) * entropyModulator;

        // 2. Projection orthogonale standardisée en Z-score (restaure une discrimination différentiable nette)
        const zOrth = (rawOrthogonal[i] - statsOrthogonal.mean) / (statsOrthogonal.stdDev || 1.0);
        const orthogonalResonance = sigmoid(zOrth);

        // 3. Restitution contre-cyclique continue des écarts
        const zGap = (normalizedGap[i] - statsGap.mean) / (statsGap.stdDev || 1.0);
        const counterCyclicRestoration = sigmoid(zGap);

        // 4. Gène officiel SHADOW_PROBABILITY
        const shadowGene = (stdShadowGene[i] ?? 50.0) / 100.0;

        // 5. Amortissement harmonique de second ordre ζ (Inertie du système)
        const currentGap = localFeatures.gapsMap[i] || 0;
        const dampingPhase = (currentGap / (meanGapVal + Number.EPSILON)) * Math.PI;
        const harmonicDampingZeta = safeExp(-entropyScore * (currentGap / (meanGapVal + Number.EPSILON))) * (1.0 + Math.cos(dampingPhase)) * 0.5;

        const chaosGain = 0.75 + 0.50 * pChaotic;
        zetaVector[i] = ((boltzmannAntiConsensus * chaosGain + orthogonalResonance + counterCyclicRestoration + shadowGene + harmonicDampingZeta) / 5.0);
    }

    const normZeta = normalizeVector(zetaVector);
    const zetaNumbers = optimizeScenarioCombination(
        normZeta,
        DRAW_SIZE,
        localFeatures.affinityMap,
        lastDrawGagnants,
        usedPortfolioCounts,
        baseRepulsionGain * 0.75,
        0.8
    );
    const zetaIndex = computeScenarioIndex(zetaNumbers, normZeta);
    scenarioDrafts.push({
        id: 'zeta',
        name: 'Zeta Adversarial',
        description: 'Sous-espace orthogonal Z-score, contre-consensus de Boltzmann et amortissement harmonique ζ en régime turbulent.',
        numbers: zetaNumbers,
        relativeIndex: zetaIndex,
        color: '#f97316',
        regimeFit: Math.round(Math.max(1, Math.min(99, (0.68 * pChaotic + 0.25 * pTransition + 0.07 * pStable) * 100))),
        strategyLiftHint: 'Sous-espace Orthogonal ζ',
        genomicProfile: {
            focus: 'Contre-mesure anti-consensus, amortissement harmonique ζ et résonance orthogonale',
            entropyRegimeAdaptive: true,
            macroFingerprint: computeScenarioMacroFingerprint(zetaNumbers)
        }
    });

    // Calcul de l'orthogonalité Jaccard moyenne de chaque scénario par rapport au portefeuille complet
    const scenarioDivScores = scenarioDrafts.map((draft, idx) => {
        const setA = new Set(draft.numbers);
        let sumDist = 0;
        let countOther = 0;
        scenarioDrafts.forEach((other, jIdx) => {
            if (idx === jIdx) return;
            const setB = new Set(other.numbers);
            let intersection = 0;
            setA.forEach((n) => {
                if (setB.has(n)) intersection++;
            });
            const union = setA.size + setB.size - intersection;
            const jaccardDist = union > 0 ? 1.0 - intersection / union : 1.0;
            sumDist += jaccardDist;
            countOther++;
        });
        return countOther > 0 ? Math.round((sumDist / countOther) * 100) : 100;
    });
    scenarioDrafts.forEach((draft, idx) => {
        draft.portfolioDiversityPct = scenarioDivScores[idx];
    });

    // 7. COHÉRENCE GLOBALE ET FINALISATION
    onProgress?.(95, "Calcul de la cohérence et finalisation...");
    const skillShrinkage = masterPred?.empiricalSkill?.shrinkage ?? 0;
    const empiricalLift = masterPred?.empiricalSkill?.liftVsUniform ?? 1.0;
    const coherence = Math.round((1.0 - entropyScore) * 100);
    const confidence = masterPred?.confidence ?? Math.round((5.0 / 90.0) * 100);

    // Remplissage sécurisé déterministe si un scénario est incomplet
    const defaultNumbers = masterPred?.suggestedNumbers || [];
    scenarioDrafts.forEach(s => {
        if (s.numbers.length < DRAW_SIZE) {
            const fillers = [...defaultNumbers];
            while (s.numbers.length < DRAW_SIZE && fillers.length > 0) {
                const n = fillers.shift();
                if (n && !s.numbers.includes(n)) s.numbers.push(n);
            }
            let fallback = 1;
            while (s.numbers.length < DRAW_SIZE && fallback <= MAX_NUM) {
                if (!s.numbers.includes(fallback)) s.numbers.push(fallback);
                fallback++;
            }
        }
    });

    // Tri des scénarios par indice relatif décroissant pour assignation de terciles de risque ordonnés (2 LOW, 2 MEDIUM, 2 HIGH)
    scenarioDrafts.sort((a, b) => b.relativeIndex - a.relativeIndex);

    // Top-10 Consensus Vector & ancrage structurel par scénario
    const consensusEntries: Array<{ number: number; score: number }> = [];
    for (let i = 1; i <= MAX_NUM; i++) {
        consensusEntries.push({
            number: i,
            score: Math.round(normalizedVector[i] || 0),
        });
    }
    consensusEntries.sort((a, b) => b.score - a.score || a.number - b.number);
    const top10Set = new Set(consensusEntries.slice(0, 10).map((e) => e.number));

    const computeScenarioStructure = (nums: number[]) => {
        const sorted = [...nums].sort((a, b) => a - b);
        let sum = 0;
        let evenCount = 0;
        let consecutives = 0;
        let gapSum = 0;
        let top10OverlapCount = 0;
        for (let idx = 0; idx < sorted.length; idx++) {
            const n = sorted[idx];
            sum += n;
            if ((n & 1) === 0) evenCount++;
            if (idx > 0 && sorted[idx] - sorted[idx - 1] === 1) consecutives++;
            gapSum += localFeatures.gapsMap[n] || 0;
            if (top10Set.has(n)) top10OverlapCount++;
        }
        const amplitude = sorted.length > 1 ? sorted[sorted.length - 1] - sorted[0] : 0;
        return {
            sum,
            evenCount,
            oddCount: sorted.length - evenCount,
            amplitude,
            consecutives,
            avgGap: parseFloat((gapSum / Math.max(1, sorted.length)).toFixed(1)),
            top10OverlapCount,
        };
    };

    const scenarios: PlatinumScenario[] = scenarioDrafts.map((s, idx) => ({
        ...s,
        risk: (idx < 2 ? 'LOW' : idx < 4 ? 'MEDIUM' : 'HIGH') as 'LOW' | 'MEDIUM' | 'HIGH',
        structuralMetrics: computeScenarioStructure(s.numbers),
    }));

    const consensusTop10 = consensusEntries.slice(0, 10).map((entry) => ({
        number: entry.number,
        score: entry.score,
        inScenarios: scenarios.filter((s) => s.numbers.includes(entry.number)).map((s) => s.id),
    }));

    // Matrice d'orthogonalité K×K (Jaccard % et boules partagées)
    const jaccardPct: number[][] = [];
    const sharedCounts: number[][] = [];
    for (let i = 0; i < scenarios.length; i++) {
        const setA = new Set(scenarios[i].numbers);
        const jRow: number[] = [];
        const sRow: number[] = [];
        for (let j = 0; j < scenarios.length; j++) {
            const setB = new Set(scenarios[j].numbers);
            let inter = 0;
            setA.forEach((n) => {
                if (setB.has(n)) inter++;
            });
            const union = setA.size + setB.size - inter;
            sRow.push(inter);
            jRow.push(union > 0 ? Math.round((inter / union) * 100) : 0);
        }
        jaccardPct.push(jRow);
        sharedCounts.push(sRow);
    }

    // ID Déterministe invariant (ZÉRO Date.now() pour reproductibilité stricte)
    const seed = `${drawName}_${entropyScore.toFixed(4)}_${scenarios.map(s => s.numbers.join(',')).join('|')}`;
    let hashVal = 0;
    for (let i = 0; i < seed.length; i++) {
        hashVal = (hashVal << 5) - hashVal + seed.charCodeAt(i);
        hashVal |= 0;
    }
    const deterministicId = `platinum_pred_${Math.abs(hashVal).toString(16)}_${history[0]?.id || 'root'}`;

    // Optimisation de Portefeuille Markowitz & Critère de Kelly Continu Multi-Scénarios (sans edge fabriqué)
    const markowitzPortfolio = computeMarkowitzKellyPortfolio({
        scenarios,
        totalBankroll: 50000,
        empiricalSkillShrinkage: skillShrinkage,
        empiricalLift,
    });

    onProgress?.(100, "Analyse Platinum complétée !");

    return {
        id: deterministicId,
        drawName,
        timestamp: Date.now(),
        confidence,
        consensusVector: Array.from(normalizedVector),
        scenarios,
        consensusTop10,
        scenarioOverlapMatrix: {
            ids: scenarios.map((s) => s.id),
            names: scenarios.map((s) => s.name),
            colors: scenarios.map((s) => s.color),
            jaccardPct,
            sharedCounts,
        },
        coherence,
        regime,
        entropy: entropyScore,
        regimeProbabilities: {
            stable: Number((pStable * 100).toFixed(1)),
            transition: Number((pTransition * 100).toFixed(1)),
            chaotic: Number((pChaotic * 100).toFixed(1))
        },
        appliedOptions: {
            ...opts,
            temporalDepth: finalTemporalDepth,
            useSpatioTemporalHawkes: useSpatioTemporalHawkes ?? true,
            isForensicOptimized,
            adversarialMode,
            forcedOutsiderCount: toEngineOutsiderQuota(forcedOutsiderCount) ?? null,
        },
        channelScores: allAlgoKeys.reduce((acc, k) => {
          acc[k] = Array.from(stdVectors[k]);
          return acc;
        }, {} as Partial<Record<AlgoKey, number[]>>),
        markowitzPortfolio,
        kalmanRegimeState: kalmanRegime,
        spatioTemporalHawkes: hawkes2DReport || undefined,
    };
}

// ═══════════════════════════════════════════════════════════════
// PERSISTENCE & AUDIT
// ═══════════════════════════════════════════════════════════════
const storageKey = (name: string) => `platinum_hyper_${name}`;

export const savePlatinumHistory = async (result: PlatinumResult): Promise<void> => {
    try {
        const key = storageKey(result.drawName);
        const raw = await get(key);
        const existing = (!raw || raw.length === 0) ? [] : raw as PlatinumResult[];
        const updated = [result, ...existing.slice(0, 19)];
        await set(key, updated);
    } catch (err) {
        console.error('Storage Error', err);
    }
};

export const getPlatinumHistory = async (drawName: string): Promise<PlatinumResult[]> => {
    try {
        const raw = await get(storageKey(drawName));
        return raw ? raw as PlatinumResult[] : [];
    } catch {
        return [];
    }
};

export const performPlatinumAudit = (
    prediction: PlatinumResult,
    actualResult: DrawResult,
): PlatinumAudit => {
    const winners = new Set(actualResult.gagnants);
    let bestScenarioId = '';
    let bestHits = -1;

    const performances = prediction.scenarios.map(s => {
        const hits = s.numbers.filter(n => winners.has(n)).length;
        if (hits > bestHits) {
            bestHits = hits;
            bestScenarioId = s.name;
        }
        return {
            type: s.name,
            hits,
            numbers: s.numbers.filter(n => winners.has(n))
        };
    });

    const verdict = bestHits >= 3
        ? "Succès Majeur (≥3)"
        : bestHits === 2
        ? "Coïncidence Non Significative (2 hits — ~13% sur 6 grilles au hasard)"
        : bestHits === 1
        ? "Bruit de Fond Indiscernable (1 hit attendu à 83% au hasard)"
        : "Divergence Complète (0)";

    return {
        predictionId: prediction.id,
        date: actualResult.date,
        actualDraw: actualResult.gagnants,
        bestTimeline: bestScenarioId,
        bestScore: bestHits,
        syncScore: Math.round((bestHits / DRAW_SIZE) * 100),
        timelinePerformance: performances,
        verdict
    };
};

export interface PlatinumRuntimeOptions {
    temporalDepth?: number;
    useSpatioTemporalHawkes?: boolean;
    weights?: AlgoWeights;
    isForensicOptimized?: boolean;
    adversarialMode?: boolean;
    forcedOutsiderCount?: number | null;
}

export async function generatePlatinumPrediction(
    drawName: string,
    history: DrawResult[],
    metrics?: EnhancedMetrics,
    userOptions?: PlatinumUserOptions | null,
    symbioticContext?: SymbioticContext | null,
    _basePrediction?: Prediction,
    onProgress?: (progress: number, message: string) => void,
    runtimeOptions?: PlatinumRuntimeOptions,
): Promise<PlatinumResult> {
    const temporalDepth = runtimeOptions?.temporalDepth ?? 100;
    const useSpatioTemporalHawkes = runtimeOptions?.useSpatioTemporalHawkes ?? true;
    const customWeights = runtimeOptions?.weights;
    const isForensicOptimized = runtimeOptions?.isForensicOptimized ?? false;
    const adversarialMode = runtimeOptions?.adversarialMode ?? false;
    const forcedOutsiderCount = runtimeOptions?.forcedOutsiderCount;

    if (typeof Worker !== 'undefined') {
        try {
            const forensicReports = await getLocalForensicReports() || [];

            return await new Promise<PlatinumResult>((resolve, reject) => {
                const worker = new Worker(
                    new URL('./workers/prediction.worker.ts', import.meta.url),
                    { type: 'module' }
                );

                const timeoutId = setTimeout(() => {
                    worker.terminate();
                    reject(new Error("Timeout du Web Worker de prédiction locale Platinum"));
                }, 90000);

                worker.onmessage = (e: MessageEvent) => {
                    const { success, result, error, isProgress, progress, message } = e.data;
                    if (isProgress) {
                        onProgress?.(progress, message);
                        return;
                    }
                    clearTimeout(timeoutId);
                    if (success) {
                        resolve(result);
                    } else {
                        reject(new Error(error || "Erreur inconnue du worker de prédiction Platinum"));
                    }
                    worker.terminate();
                };

                worker.onerror = (err) => {
                    clearTimeout(timeoutId);
                    reject(err);
                    worker.terminate();
                };

                worker.postMessage({
                    taskId: `PLATINUM_${Date.now()}`,
                    type: 'platinum',
                    drawName,
                    history,
                    metrics,
                    userOptions,
                    symbioticContext,
                    _basePrediction,
                    temporalDepth,
                    useSpatioTemporalHawkes,
                    isForensicOptimized,
                    adversarialMode,
                    forcedOutsiderCount,
                    weightsToUse: customWeights,
                    preloadedForensicReports: forensicReports
                });
            });
        } catch (workerError) {
            console.warn("[WORKER PLATINUM] Échec du worker Platinum. Fallback sur le thread principal.", workerError);
        }
    }

    return generatePlatinumPredictionCore(
        drawName,
        history,
        metrics,
        userOptions,
        symbioticContext,
        _basePrediction,
        onProgress,
        temporalDepth,
        useSpatioTemporalHawkes,
        undefined,
        customWeights,
        isForensicOptimized,
        adversarialMode,
        forcedOutsiderCount
    );
}

// ═══════════════════════════════════════════════════════════════
// CALIBRATION PERSISTENCE, WALK-FORWARD OOS & AUTO-TUNER (C^∞)
// ═══════════════════════════════════════════════════════════════

export const DEFAULT_PLATINUM_OPTIONS: PlatinumUserOptions = {
    regimePivot: 0.80,
    forensicGain: 1.0,
    phaseFrequency: 1.0,
    shannonEntropyFilter: false,
};

const calibrationStorageKey = (drawName: string) =>
    `nexus_platinum_cal_${drawName.trim().toLowerCase()}`;

const fallbackPlatinumCalStore = new Map<string, string>();

const getPlatinumCalibrationStorage = (): {
    getItem: (k: string) => string | null;
    setItem: (k: string, v: string) => void;
} => {
    if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && (globalThis as { localStorage?: Storage }).localStorage) {
        return (globalThis as { localStorage: Storage }).localStorage;
    }
    return {
        getItem: (k: string) => fallbackPlatinumCalStore.get(k) ?? null,
        setItem: (k: string, v: string) => { fallbackPlatinumCalStore.set(k, v); },
    };
};

export const loadPlatinumCalibration = (drawName: string): PlatinumUserOptions => {
    try {
        const raw = getPlatinumCalibrationStorage().getItem(calibrationStorageKey(drawName));
        if (!raw) return { ...DEFAULT_PLATINUM_OPTIONS };
        const parsed = JSON.parse(raw) as Partial<PlatinumUserOptions>;
        return {
            regimePivot: typeof parsed.regimePivot === 'number' && Number.isFinite(parsed.regimePivot)
                ? Math.max(0.60, Math.min(0.95, parsed.regimePivot))
                : DEFAULT_PLATINUM_OPTIONS.regimePivot,
            forensicGain: typeof parsed.forensicGain === 'number' && Number.isFinite(parsed.forensicGain)
                ? Math.max(0.1, Math.min(3.0, parsed.forensicGain))
                : DEFAULT_PLATINUM_OPTIONS.forensicGain,
            phaseFrequency: typeof parsed.phaseFrequency === 'number' && Number.isFinite(parsed.phaseFrequency)
                ? Math.max(0.2, Math.min(2.0, parsed.phaseFrequency))
                : DEFAULT_PLATINUM_OPTIONS.phaseFrequency,
            shannonEntropyFilter: Boolean(parsed.shannonEntropyFilter),
        };
    } catch {
        return { ...DEFAULT_PLATINUM_OPTIONS };
    }
};

export const savePlatinumCalibration = (drawName: string, options: PlatinumUserOptions): void => {
    try {
        getPlatinumCalibrationStorage().setItem(calibrationStorageKey(drawName), JSON.stringify(options));
    } catch {
        // Non-blocking storage fallback
    }
};

export interface PlatinumWalkForwardScenarioStat {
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

export interface PlatinumWalkForwardStepDetail {
    stepIndex: number;
    drawDate: string;
    actualWinners: number[];
    scenarioHits: Record<string, number>;
    consensusHits: number;
    bestScenarioHits: number;
    bestScenarioId: string;
    brierScore: number;
    distinctPortfolioBalls: number;
}

export interface PlatinumWalkForwardEvaluation {
    drawName: string;
    trials: number;
    scenariosStats: Record<string, PlatinumWalkForwardScenarioStat>;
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
    details: PlatinumWalkForwardStepDetail[];
    engineMode?: 'RUST_WASM_BATCH' | 'WORKER_TS_FALLBACK' | 'DIRECT_TS_FALLBACK';
}

export interface PlatinumCalibrationCandidateResult {
    label: string;
    options: PlatinumUserOptions;
    brierScore: number;
    brierSkillPct: number;
    consensusMeanHits: number;
    portfolioGe2Rate: number;
    objectiveScore: number;
}

export interface PlatinumAutoCalibrationReport {
    drawName: string;
    foldsEvaluated: number;
    baselineScore: number;
    bestCandidate: PlatinumCalibrationCandidateResult;
    candidates: PlatinumCalibrationCandidateResult[];
    improvedVsBaseline: boolean;
    engineMode?: 'RUST_WASM_BATCH' | 'WORKER_TS_FALLBACK' | 'DIRECT_TS_FALLBACK';
}

const NULL_EXPECTED_HITS_5_90 = (DRAW_SIZE * DRAW_SIZE) / MAX_NUM; // 25/90 = 0.2778
const NULL_BRIER_5_90 = (DRAW_SIZE / MAX_NUM) * (1.0 - DRAW_SIZE / MAX_NUM); // 0.052469
// Exact P(X >= 2) under Hypergeometric(90, 5, 5): 1 - P(0) - P(1)
const NULL_GE2_PROB_5_90 = 0.023003;

export interface PlatinumWalkForwardParams {
    drawName: string;
    history: DrawResult[];
    userOptions?: PlatinumUserOptions | null;
    symbioticContext?: SymbioticContext | null;
    runtimeOptions?: PlatinumRuntimeOptions;
    steps?: number;
    useWorker?: boolean;
    preferWasmBatch?: boolean;
    onProgress?: (progress: number, message: string) => void;
}

export interface PlatinumAutoCalibrateParams {
    drawName: string;
    history: DrawResult[];
    currentOptions: PlatinumUserOptions;
    symbioticContext?: SymbioticContext | null;
    runtimeOptions?: PlatinumRuntimeOptions;
    folds?: number;
    useWorker?: boolean;
    preferWasmBatch?: boolean;
    onProgress?: (progress: number, message: string) => void;
}

function toPriorWeights25Vector(weights?: AlgoWeights): number[] {
    if (!weights || typeof weights !== 'object') return [];
    return CANONICAL_25_GENE_ORDER.map((k) => {
        const val = Number(weights[k]);
        return Number.isFinite(val) && val >= 0 ? val : 0;
    });
}

function canUseRustBatchFastPath(
    symbioticContext?: SymbioticContext | null,
    runtimeOptions?: PlatinumRuntimeOptions,
    preferWasmBatch?: boolean
): boolean {
    if (preferWasmBatch === false) return false;
    if (symbioticContext) return false;
    if (runtimeOptions?.adversarialMode) return false;
    if (runtimeOptions?.isForensicOptimized) return false;
    if (runtimeOptions?.forcedOutsiderCount !== undefined && runtimeOptions?.forcedOutsiderCount !== null) {
        return false;
    }
    return true;
}

function buildAutoCalibrationPresets(
    currentOptions: PlatinumUserOptions
): Array<{ label: string; options: PlatinumUserOptions }> {
    const presets: Array<{ label: string; options: PlatinumUserOptions }> = [
        { label: "Actuel", options: { ...currentOptions } },
        { label: "Canonique Équilibré", options: { ...DEFAULT_PLATINUM_OPTIONS } },
        {
            label: "Débruitage Shannon",
            options: { regimePivot: 0.78, forensicGain: 1.0, phaseFrequency: 1.1, shannonEntropyFilter: true },
        },
        {
            label: "Dispersion Orbitale Haute",
            options: { regimePivot: 0.82, forensicGain: 1.2, phaseFrequency: 1.5, shannonEntropyFilter: false },
        },
        {
            label: "Autopsie Renforcée",
            options: { regimePivot: 0.76, forensicGain: 1.8, phaseFrequency: 1.2, shannonEntropyFilter: true },
        },
        {
            label: "Conservateur Pivot Bas",
            options: { regimePivot: 0.70, forensicGain: 0.6, phaseFrequency: 0.8, shannonEntropyFilter: false },
        },
    ];

    const uniquePresets: Array<{ label: string; options: PlatinumUserOptions }> = [];
    const seenKeys = new Set<string>();
    for (const p of presets) {
        const key = `${p.options.regimePivot.toFixed(2)}_${p.options.forensicGain.toFixed(1)}_${p.options.phaseFrequency.toFixed(1)}_${p.options.shannonEntropyFilter}`;
        if (!seenKeys.has(key)) {
            seenKeys.add(key);
            uniquePresets.push(p);
        }
    }
    return uniquePresets;
}

function runPlatinumWorkerTask<T>(
    taskType: 'platinum_walk_forward' | 'platinum_auto_calibrate',
    payload: Record<string, unknown>,
    onProgress?: (progress: number, message: string) => void
): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const worker = new Worker(
            new URL('./workers/prediction.worker.ts', import.meta.url),
            { type: 'module' }
        );

        const timeoutId = setTimeout(() => {
            worker.terminate();
            reject(new Error(`Timeout du Web Worker pour ${taskType}`));
        }, 90000);

        worker.onmessage = (e: MessageEvent) => {
            const { success, result, error, isProgress, progress, message } = e.data || {};
            if (isProgress) {
                onProgress?.(progress, message);
                return;
            }
            clearTimeout(timeoutId);
            if (success) {
                resolve(result as T);
            } else {
                reject(new Error(error || `Erreur Web Worker (${taskType})`));
            }
            worker.terminate();
        };

        worker.onerror = (err) => {
            clearTimeout(timeoutId);
            reject(err);
            worker.terminate();
        };

        worker.postMessage({
            taskId: `${taskType.toUpperCase()}_${Date.now()}`,
            type: taskType,
            ...payload,
        });
    });
}

/**
 * Noyau Walk-Forward OOS strict (exécuté dans le Worker ou directement en fallback Node/Vitest).
 * Tente d'abord la boucle complète en une passe sur `InMemoryDrawStore` Rust/WASM si compatible.
 */
export async function evaluatePlatinumWalkForwardCore(
    params: PlatinumWalkForwardParams
): Promise<PlatinumWalkForwardEvaluation> {
    const {
        drawName,
        history: rawHistory,
        userOptions,
        symbioticContext,
        runtimeOptions,
        steps = 8,
        preferWasmBatch,
        onProgress,
    } = params;

    const cleanHistory = purifyHistoryForDraw(drawName, rawHistory);
    if (cleanHistory.length < 15) {
        throw new Error("Dataset insuffisant pour un Walk-Forward OOS Platinum (min. 15 tirages requis).");
    }

    const opts = {
        regimePivot: userOptions?.regimePivot ?? DEFAULT_PLATINUM_OPTIONS.regimePivot,
        forensicGain: userOptions?.forensicGain ?? DEFAULT_PLATINUM_OPTIONS.forensicGain,
        phaseFrequency: userOptions?.phaseFrequency ?? DEFAULT_PLATINUM_OPTIONS.phaseFrequency,
        shannonEntropyFilter: userOptions?.shannonEntropyFilter ?? DEFAULT_PLATINUM_OPTIONS.shannonEntropyFilter,
    };

    const maxPossibleTrials = Math.max(1, cleanHistory.length - 10);
    const trialsCount = Math.max(1, Math.min(steps, maxPossibleTrials));

    if (canUseRustBatchFastPath(symbioticContext, runtimeOptions, preferWasmBatch)) {
        await initializeLotoEngineWasm().catch(() => false);
        try {
            clearAndReloadStore(
                JSON.stringify(
                    cleanHistory.map((d) => ({
                        tirage: drawName,
                        draw_name: drawName,
                        date: d.date,
                        gagnants: d.gagnants,
                        machine: d.machine,
                    }))
                ),
                drawName
            );
        } catch {
            // Ignorer si bootstrap local indisponible
        }
        const batchRes = evaluatePlatinumWalkForwardWasmBatch({
            drawName,
            history: cleanHistory,
            config: {
                steps: trialsCount,
                regimePivot: opts.regimePivot,
                forensicGain: opts.forensicGain,
                phaseFrequency: opts.phaseFrequency,
                shannonEntropyFilter: opts.shannonEntropyFilter,
                temporalDepth: runtimeOptions?.temporalDepth ?? 100,
                priorWeights25: toPriorWeights25Vector(runtimeOptions?.weights),
            },
        });
        if (batchRes) {
            onProgress?.(100, "Walk-Forward OOS Platinum (Rust/WASM Batch) terminé.");
            return {
                ...batchRes,
                engineMode: 'RUST_WASM_BATCH',
            };
        }
    }

    const allForensicReports = await getLocalForensicReports().catch(() => [] as ForensicReport[]);

    clearEntropyKalmanCache(drawName);

    const details: PlatinumWalkForwardStepDetail[] = [];
    const scenarioAccumulator: Record<string, { name: string; totalHits: number; ge2: number }> = {
        alpha: { name: "Alpha Core", totalHits: 0, ge2: 0 },
        beta: { name: "Beta Flow", totalHits: 0, ge2: 0 },
        gamma: { name: "Gamma Burst", totalHits: 0, ge2: 0 },
        delta: { name: "Delta Convergence", totalHits: 0, ge2: 0 },
        epsilon: { name: "Epsilon Forensic", totalHits: 0, ge2: 0 },
        zeta: { name: "Zeta Adversarial", totalHits: 0, ge2: 0 },
    };

    let consensusTotalHits = 0;
    let consensusGe2 = 0;
    let portfolioGe2 = 0;
    let brierSum = 0;
    let coverageSum = 0;

    for (let j = trialsCount; j >= 1; j--) {
        await Promise.resolve();

        const targetDraw = cleanHistory[j - 1];
        const pastHistory = cleanHistory.slice(j);
        const stepIdx = trialsCount - j + 1;

        const targetDate = targetDraw.date || "";
        const causalReports = targetDate
            ? allForensicReports.filter((r) => !r.date || r.date < targetDate)
            : [];

        const pred = await generatePlatinumPredictionCore(
            drawName,
            pastHistory,
            undefined,
            userOptions,
            symbioticContext,
            undefined,
            (progress, msg) => {
                const totalPct = Math.round((((stepIdx - 1) + progress / 100) / trialsCount) * 100);
                onProgress?.(totalPct, `Walk-Forward OOS ${stepIdx}/${trialsCount} : ${msg}`);
            },
            runtimeOptions?.temporalDepth,
            runtimeOptions?.useSpatioTemporalHawkes ?? true,
            causalReports,
            runtimeOptions?.weights,
            runtimeOptions?.isForensicOptimized ?? false,
            runtimeOptions?.adversarialMode ?? false,
            runtimeOptions?.forcedOutsiderCount
        );

        const winnersArr = Array.isArray(targetDraw.gagnants) ? targetDraw.gagnants : [];
        const winners = new Set(winnersArr);

        // 1. Score probabiliste de Brier sur consensusVector calibré en masse 5/90
        let vecMassSum = 0;
        for (let b = 1; b <= MAX_NUM; b++) {
            vecMassSum += Math.max(0, pred.consensusVector[b] || 0);
        }
        let stepBrier = 0;
        const rankedConsensus: Array<{ b: number; v: number }> = [];
        for (let b = 1; b <= MAX_NUM; b++) {
            const rawV = Math.max(0, pred.consensusVector[b] || 0);
            rankedConsensus.push({ b, v: rawV });
            const p = vecMassSum > 1e-9
                ? Math.max(0, Math.min(1, (DRAW_SIZE * rawV) / vecMassSum))
                : DRAW_SIZE / MAX_NUM;
            const y = winners.has(b) ? 1.0 : 0.0;
            stepBrier += (p - y) * (p - y);
        }
        stepBrier /= MAX_NUM;
        brierSum += stepBrier;

        // 2. Consensus Top-5 hits
        rankedConsensus.sort((a, b) => b.v - a.v || a.b - b.b);
        const consensusTop5 = rankedConsensus.slice(0, DRAW_SIZE).map((e) => e.b);
        const consensusHits = consensusTop5.filter((n) => winners.has(n)).length;
        consensusTotalHits += consensusHits;
        if (consensusHits >= 2) consensusGe2++;

        // 3. Hits par scénario et couverture distincte
        const stepHits: Record<string, number> = {};
        const distinctBalls = new Set<number>();
        let bestHitsForDraw = -1;
        let bestIdForDraw = "alpha";

        (pred.scenarios || []).forEach((s) => {
            if (!s) return;
            const sNums = Array.isArray(s.numbers) ? s.numbers : [];
            sNums.forEach((n) => distinctBalls.add(n));
            const hits = sNums.filter((n) => winners.has(n)).length;
            stepHits[s.id] = hits;
            if (hits > bestHitsForDraw) {
                bestHitsForDraw = hits;
                bestIdForDraw = s.id;
            }
            if (scenarioAccumulator[s.id]) {
                scenarioAccumulator[s.id].name = s.name;
                scenarioAccumulator[s.id].totalHits += hits;
                if (hits >= 2) scenarioAccumulator[s.id].ge2 += 1;
            }
        });

        if (bestHitsForDraw >= 2) portfolioGe2++;
        coverageSum += distinctBalls.size;

        details.push({
            stepIndex: stepIdx,
            drawDate: targetDraw.date || `Tirage OOS -${j}`,
            actualWinners: winnersArr,
            scenarioHits: stepHits,
            consensusHits,
            bestScenarioHits: Math.max(0, bestHitsForDraw),
            bestScenarioId: bestIdForDraw,
            brierScore: parseFloat(stepBrier.toFixed(5)),
            distinctPortfolioBalls: distinctBalls.size,
        });
    }

    const rawPValues: Record<string, number> = {};
    let maxTotalHits = -1;
    let bestScenario = "Alpha Core";

    Object.keys(scenarioAccumulator).forEach((id) => {
        const item = scenarioAccumulator[id];
        rawPValues[id] = binomialUpperTail(item.ge2, trialsCount, NULL_GE2_PROB_5_90);
        if (item.totalHits > maxTotalHits) {
            maxTotalHits = item.totalHits;
            bestScenario = item.name;
        }
    });

    const qValues = benjaminiHochberg(rawPValues);
    const scenariosStats: Record<string, PlatinumWalkForwardScenarioStat> = {};

    Object.keys(scenarioAccumulator).forEach((id) => {
        const item = scenarioAccumulator[id];
        const meanHits = item.totalHits / trialsCount;
        const p = rawPValues[id];
        const q = qValues[id];
        scenariosStats[id] = {
            id,
            name: item.name,
            meanHits: Number(meanHits.toFixed(2)),
            expectedHits: Number(NULL_EXPECTED_HITS_5_90.toFixed(2)),
            ge2Count: item.ge2,
            ge2Rate: Number(((item.ge2 / trialsCount) * 100).toFixed(1)),
            nullGe2Rate: Number((NULL_GE2_PROB_5_90 * 100).toFixed(2)),
            totalHits: item.totalHits,
            pValue: Number.isFinite(p) ? Number(p.toFixed(4)) : null,
            qValue: Number.isFinite(q) ? Number(q.toFixed(4)) : null,
        };
    });

    const meanBrier = brierSum / trialsCount;
    const brierSkillPct = ((NULL_BRIER_5_90 - meanBrier) / NULL_BRIER_5_90) * 100;
    const consensusMeanHits = consensusTotalHits / trialsCount;

    onProgress?.(100, "Walk-Forward OOS Platinum terminé.");

    return {
        drawName,
        trials: trialsCount,
        scenariosStats,
        consensusStats: {
            meanHits: Number(consensusMeanHits.toFixed(2)),
            expectedHits: Number(NULL_EXPECTED_HITS_5_90.toFixed(2)),
            ge2Count: consensusGe2,
            ge2Rate: Number(((consensusGe2 / trialsCount) * 100).toFixed(1)),
            totalHits: consensusTotalHits,
            liftRatio: Number((consensusMeanHits / NULL_EXPECTED_HITS_5_90).toFixed(2)),
        },
        portfolioUnionStats: {
            ge2Count: portfolioGe2,
            ge2Rate: Number(((portfolioGe2 / trialsCount) * 100).toFixed(1)),
            avgDistinctCoverage: Number((coverageSum / trialsCount).toFixed(1)),
        },
        brierScore: Number(meanBrier.toFixed(5)),
        nullBrierScore: Number(NULL_BRIER_5_90.toFixed(5)),
        brierSkillPct: Number(brierSkillPct.toFixed(2)),
        bestScenario,
        details,
        engineMode: typeof WorkerGlobalScope !== 'undefined' ? 'WORKER_TS_FALLBACK' : 'DIRECT_TS_FALLBACK',
    };
}

/**
 * Évaluateur Walk-Forward OOS strict délégué au Web Worker + Store Rust en RAM.
 */
export async function evaluatePlatinumWalkForward(
    params: PlatinumWalkForwardParams
): Promise<PlatinumWalkForwardEvaluation> {
    if (typeof Worker !== 'undefined' && params.useWorker !== false) {
        try {
            return await runPlatinumWorkerTask<PlatinumWalkForwardEvaluation>(
                'platinum_walk_forward',
                {
                    drawName: params.drawName,
                    history: params.history,
                    userOptions: params.userOptions,
                    symbioticContext: params.symbioticContext,
                    runtimeOptions: params.runtimeOptions,
                    steps: params.steps,
                    preferWasmBatch: params.preferWasmBatch,
                },
                params.onProgress
            );
        } catch (workerErr) {
            console.warn("[WORKER WALK-FORWARD] Repli sur le noyau local :", workerErr);
        }
    }

    return evaluatePlatinumWalkForwardCore(params);
}

/**
 * Noyau d'auto-calibration OOS déterministe (exécuté en lot dans Rust/Worker ou repli local).
 */
export async function autoCalibratePlatinumOptionsCore(
    params: PlatinumAutoCalibrateParams
): Promise<PlatinumAutoCalibrationReport> {
    const {
        drawName,
        history,
        currentOptions,
        symbioticContext,
        runtimeOptions,
        folds = 6,
        preferWasmBatch,
        onProgress,
    } = params;

    const cleanHistory = purifyHistoryForDraw(drawName, history);
    if (cleanHistory.length < 16) {
        throw new Error("Dataset insuffisant pour l'auto-calibration OOS (min. 16 tirages requis).");
    }

    const foldsEvaluated = Math.max(3, Math.min(folds, cleanHistory.length - 10));
    const uniquePresets = buildAutoCalibrationPresets(currentOptions);

    if (canUseRustBatchFastPath(symbioticContext, runtimeOptions, preferWasmBatch)) {
        await initializeLotoEngineWasm().catch(() => false);
        try {
            clearAndReloadStore(
                JSON.stringify(
                    cleanHistory.map((d) => ({
                        tirage: drawName,
                        draw_name: drawName,
                        date: d.date,
                        gagnants: d.gagnants,
                        machine: d.machine,
                    }))
                ),
                drawName
            );
        } catch {
            // Ignorer si bootstrap local indisponible
        }
        onProgress?.(25, "Auto-calibration OOS multi-profils en lot (Rust/WASM)...");
        const batchReport = autoCalibratePlatinumWasmBatch({
            drawName,
            history: cleanHistory,
            config: {
                folds: foldsEvaluated,
                temporalDepth: runtimeOptions?.temporalDepth ?? 100,
                priorWeights25: toPriorWeights25Vector(runtimeOptions?.weights),
                candidates: uniquePresets.map((p) => ({
                    label: p.label,
                    regimePivot: p.options.regimePivot,
                    forensicGain: p.options.forensicGain,
                    phaseFrequency: p.options.phaseFrequency,
                    shannonEntropyFilter: p.options.shannonEntropyFilter,
                })),
            },
        });
        if (batchReport) {
            onProgress?.(100, "Auto-calibration OOS Platinum (Rust/WASM Batch) terminée.");
            return {
                drawName: batchReport.drawName || drawName,
                foldsEvaluated: batchReport.foldsEvaluated,
                baselineScore: batchReport.baselineScore,
                bestCandidate: batchReport.bestCandidate,
                candidates: batchReport.candidates,
                improvedVsBaseline: batchReport.improvedVsBaseline,
                engineMode: 'RUST_WASM_BATCH',
            };
        }
    }

    const candidates: PlatinumCalibrationCandidateResult[] = [];

    for (let idx = 0; idx < uniquePresets.length; idx++) {
        const preset = uniquePresets[idx];
        const evaluation = await evaluatePlatinumWalkForwardCore({
            drawName,
            history: cleanHistory,
            userOptions: preset.options,
            symbioticContext,
            runtimeOptions,
            steps: foldsEvaluated,
            preferWasmBatch,
            onProgress: (p, msg) => {
                const totalPct = Math.round(((idx + p / 100) / uniquePresets.length) * 100);
                onProgress?.(totalPct, `Auto-calibration [${preset.label}] : ${msg}`);
            },
        });

        const objectiveScore =
            evaluation.brierSkillPct * 1.5 +
            (evaluation.consensusStats.meanHits - NULL_EXPECTED_HITS_5_90) * 12.0 +
            evaluation.portfolioUnionStats.ge2Rate * 0.08;

        candidates.push({
            label: preset.label,
            options: preset.options,
            brierScore: evaluation.brierScore,
            brierSkillPct: evaluation.brierSkillPct,
            consensusMeanHits: evaluation.consensusStats.meanHits,
            portfolioGe2Rate: evaluation.portfolioUnionStats.ge2Rate,
            objectiveScore: Number(objectiveScore.toFixed(3)),
        });
    }

    const baselineScore = candidates[0]?.objectiveScore ?? 0;
    const sorted = [...candidates].sort((a, b) => b.objectiveScore - a.objectiveScore);
    const bestCandidate = sorted[0];

    onProgress?.(100, "Auto-calibration OOS Platinum terminée.");

    return {
        drawName,
        foldsEvaluated,
        baselineScore,
        bestCandidate,
        candidates: sorted,
        improvedVsBaseline: bestCandidate.objectiveScore > baselineScore + 1e-6,
        engineMode: typeof WorkerGlobalScope !== 'undefined' ? 'WORKER_TS_FALLBACK' : 'DIRECT_TS_FALLBACK',
    };
}

/**
 * Auto-calibrateur OOS déterministe des hyperparamètres opérationnels Platinum.
 * Délégué hors thread principal au Web Worker + store Rust en RAM.
 */
export async function autoCalibratePlatinumOptions(
    params: PlatinumAutoCalibrateParams
): Promise<PlatinumAutoCalibrationReport> {
    if (typeof Worker !== 'undefined' && params.useWorker !== false) {
        try {
            return await runPlatinumWorkerTask<PlatinumAutoCalibrationReport>(
                'platinum_auto_calibrate',
                {
                    drawName: params.drawName,
                    history: params.history,
                    currentOptions: params.currentOptions,
                    symbioticContext: params.symbioticContext,
                    runtimeOptions: params.runtimeOptions,
                    folds: params.folds,
                    preferWasmBatch: params.preferWasmBatch,
                },
                params.onProgress
            );
        } catch (workerErr) {
            console.warn("[WORKER AUTO-CALIBRATION] Repli sur le noyau local :", workerErr);
        }
    }

    return autoCalibratePlatinumOptionsCore(params);
}

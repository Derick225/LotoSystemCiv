import { PlatinumResult, DrawResult, SymbioticContext, PlatinumScenario, PlatinumAudit, Prediction, PlatinumUserOptions, ForensicReport, AlgoWeights } from '../types';
import { get, set } from 'idb-keyval';
import { purifyHistoryForDraw } from '../utils/arrayUtils';
import { getAlgoWeights } from './prediction/predictionFacade';
import { generateMasterPredictionCore } from './prediction/predictionFacade';
import { extractFeatures } from './prediction/featureExtractor';
import { getLocalForensicReports } from './postPredictionAnalysisService';
import { calculateDnaSieveWeights } from './temporalAnalysisService';
import { EnhancedMetrics } from './prediction/metrics.types';
import { AlgoKey } from '../shared/prediction.types';
import { computeMarkowitzKellyPortfolio } from './prediction/markowitzKellyPortfolioService';
import { computeSpatioTemporalHawkes2D } from './prediction/spatioTemporalHawkes2DService';
import { updateEntropyKalmanRegime } from './prediction/stochasticKalmanRegimeService';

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
 * Sélection Gloutonne Strictement Déterministe basée sur le score modulé par harmoniques de Fourier continues.
 * ZÉRO HASARD, 100% REPRODUCTIBLE, TIE-BREAKER PAR HACHAGE LCG DÉTERMINISTE.
 */
const greedyDeterministicSelection = (
    vector: Float64Array,
    count: number,
    scenarioOffset: number = 0,
    entropy: number = 0.5
): number[] => {
    const candidates: { n: number; score: number }[] = [];
    
    for (let i = 1; i <= MAX_NUM; i++) {
        const rawScore = vector[i];
        if (rawScore > 0) {
            candidates.push({ n: i, score: rawScore });
        }
    }
    
    // Tri déterministe par score décroissant avec bris d'égalité LCG invariant (AGENTS.md)
    candidates.sort((a, b) => {
        if (Math.abs(b.score - a.score) > 1e-6) {
            return b.score - a.score;
        }
        const hashA = (a.n * 2654435761) >>> 0;
        const hashB = (b.n * 2654435761) >>> 0;
        return hashB - hashA;
    });

    // Dérivation continue de l'espacement orbital dérivé de l'entropie de Shannon (Zéro nombre magique)
    const stride = Math.max(1, Math.round(1.0 + entropy * 1.5));
    const startIdx = Math.min(Math.max(0, candidates.length - count), Math.max(0, Math.floor(scenarioOffset * stride)));
    const picked: number[] = [];
    
    for (let idx = startIdx; idx < candidates.length && picked.length < count; idx++) {
        picked.push(candidates[idx].n);
    }
    // Complétion si nécessaire par les meilleurs candidats non encore sélectionnés
    for (let idx = 0; idx < candidates.length && picked.length < count; idx++) {
        if (!picked.includes(candidates[idx].n)) picked.push(candidates[idx].n);
    }
    
    return picked.slice(0, count).sort((a, b) => a - b);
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
    customWeights?: AlgoWeights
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
    const finalTemporalDepth = temporalDepth ?? 100;
    
    const masterPred = _basePrediction || await generateMasterPredictionCore(
        drawName,
        history,
        finalTemporalDepth,
        weights,
        metrics,
        symbioticContext || undefined,
        false,
        false,
        undefined,
        false,
        useSpatioTemporalHawkes ?? true,
        (p, msg) => { onProgress?.(Math.round(p * 0.65), msg); },
        preloadedForensicReports
    );

    const breakdowns = masterPred.breakdown || {};
    const localFeatures = await extractFeatures(drawName, history);

    // Télémétrie ADN en lecture seule (zéro altération des scores Platinum ni du classement des scénarios)
    const dnaReport = calculateDnaSieveWeights(history, weights, drawName);
    const { affinityPercent: dnaAffinity, dominantAlgos } = dnaReport;
    const sieveIntensityPercent = 0;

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

        // Mode gènes purs : consensus direct sans distorsion post-hoc du tamis ADN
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

    // Ratios d'harmoniques de variance
    const statsVector = computeVectorStats(normalizedVector);
    const statsMomentum = computeVectorStats(normalizedMomentum);
    const statsGap = computeVectorStats(normalizedGap);

    const gammaRatio = statsMomentum.stdDev / (statsVector.stdDev + statsMomentum.stdDev + Number.EPSILON);
    const deltaRatio = statsGap.stdDev / (statsVector.stdDev + statsGap.stdDev + Number.EPSILON);

    // Indice relatif de densité spectrale : ratio de l'énergie moyenne de la sélection sur
    // l'énergie moyenne des 90 numéros, projeté continûment dans [0,100] par
    //   100·r²/(1+r²) ≡ 50·(1+tanh(ln r))
    // Monotone, log-symétrique, borné, neutre (50) quand la sélection est exactement à la
    // moyenne mesurée. Aucun seuil, aucune pondération arbitraire, aucune borne artificielle.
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
                energy += Math.max(0.05, def.getVal(n) + 2.0); // Décalage positif régularisé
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

    // SCÉNARIO ALPHA : ALPHA CORE (Pondération directe sur les gènes fondamentaux actifs)
    const alphaVector = new Float64Array(MAX_NUM + 1);
    const wFreqAlpha = Math.max(0, weights[AlgoKey.FREQUENCY] ?? 0);
    const wMarkovAlpha = Math.max(0, weights[AlgoKey.MARKOV] ?? 0);
    const wGapsAlpha = Math.max(0, weights[AlgoKey.GAPS] ?? 0);
    const wSumAlpha = wFreqAlpha + wMarkovAlpha + wGapsAlpha;
    for (let i = 1; i <= MAX_NUM; i++) {
        const corePriors = wSumAlpha > 1e-9
            ? (stdFreq[i] * wFreqAlpha + stdMarkov[i] * wMarkovAlpha + stdGap[i] * wGapsAlpha) / wSumAlpha
            : (stdFreq[i] + stdMarkov[i] + stdGap[i]) / 3.0;
        alphaVector[i] = (normalizedVector[i] * 0.5) + (corePriors * 0.5);
    }
    const normAlpha = normalizeVector(alphaVector);
    const alphaNumbers = greedyDeterministicSelection(normAlpha, DRAW_SIZE, 0, entropyScore);
    const alphaIndex = computeScenarioIndex(alphaNumbers, normAlpha);
    scenarioDrafts.push({
        id: 'alpha',
        name: 'Alpha Core',
        description: 'Convergence maximale. Pondération directe des gènes fondamentaux actifs sans distorsion post-hoc.',
        numbers: alphaNumbers,
        relativeIndex: alphaIndex,
        color: '#10b981',
        genomicProfile: {
            focus: 'Gènes purs Fréquence, Markov et Écarts pondérés par l\'ADN actif',
            entropyRegimeAdaptive: false,
            macroFingerprint: computeScenarioMacroFingerprint(alphaNumbers)
        }
    });

    // SCÉNARIO BETA : BETA FLOW (Harmonique Orbitale Déphasée)
    const betaVector = new Float64Array(MAX_NUM + 1);
    for (let i = 1; i <= MAX_NUM; i++) {
        betaVector[i] = (normalizedVector[i] * 0.6) + ((stdSpectral[i] + 2.0) * 0.4);
    }
    const normBeta = normalizeVector(betaVector);
    const betaNumbers = greedyDeterministicSelection(normBeta, DRAW_SIZE, 1, entropyScore);
    const betaIndex = computeScenarioIndex(betaNumbers, normBeta);
    scenarioDrafts.push({
        id: 'beta',
        name: 'Beta Flow',
        description: 'Intègre les harmoniques secondaires via un décalage de phase trigonométrique orbital.',
        numbers: betaNumbers,
        relativeIndex: betaIndex,
        color: '#6366f1',
        genomicProfile: {
            focus: 'Harmonique orbitale et alignement de phase spectral',
            entropyRegimeAdaptive: false,
            macroFingerprint: computeScenarioMacroFingerprint(betaNumbers)
        }
    });

    // SCÉNARIO GAMMA : GAMMA BURST (Gènes cinétiques purs : Momentum, Tendance d'écart & Hawkes)
    const gammaVector = new Float64Array(MAX_NUM + 1);
    const wMomGamma = Math.max(0, weights[AlgoKey.MOMENTUM] ?? 0);
    const wTrendGamma = Math.max(0, weights[AlgoKey.GAP_TREND] ?? 0);
    const wTempGamma = Math.max(0, weights[AlgoKey.TEMPORAL] ?? 0);
    const wSumGamma = wMomGamma + wTrendGamma + wTempGamma;
    const stdGapTrend = stdVectors[AlgoKey.GAP_TREND];
    const stdTemporal = stdVectors[AlgoKey.TEMPORAL];
    for (let i = 1; i <= MAX_NUM; i++) {
        const kineticGene = wSumGamma > 1e-9
            ? (stdMomentum[i] * wMomGamma + stdGapTrend[i] * wTrendGamma + stdTemporal[i] * wTempGamma) / wSumGamma
            : (stdMomentum[i] + stdGapTrend[i] + stdTemporal[i]) / 3.0;
        gammaVector[i] = (normalizedVector[i] * (1.0 - gammaRatio)) + (kineticGene * gammaRatio);
    }
    const normGamma = normalizeVector(gammaVector);
    const gammaNumbers = greedyDeterministicSelection(normGamma, DRAW_SIZE, 2, entropyScore);
    const gammaIndex = computeScenarioIndex(gammaNumbers, normGamma);
    scenarioDrafts.push({
        id: 'gamma',
        name: 'Gamma Burst',
        description: 'Dynamique cinétique pilotée par les gènes purs Momentum, Tendance d\'Écart et Temporel.',
        numbers: gammaNumbers,
        relativeIndex: gammaIndex,
        color: '#f43f5e',
        genomicProfile: {
            focus: 'Dynamique cinétique sur gènes purs (Momentum, Tendance, Temporel)',
            entropyRegimeAdaptive: false,
            macroFingerprint: computeScenarioMacroFingerprint(gammaNumbers)
        }
    });

    // SCÉNARIO DELTA : DELTA CONVERGENCE (Restitution d'Écart Asymétrique)
    const deltaVector = new Float64Array(MAX_NUM + 1);
    for (let i = 1; i <= MAX_NUM; i++) {
        deltaVector[i] = (normalizedVector[i] * (1.0 - deltaRatio)) + (normalizedGap[i] * deltaRatio);
    }
    const normDelta = normalizeVector(deltaVector);
    const deltaNumbers = greedyDeterministicSelection(normDelta, DRAW_SIZE, 3, entropyScore);
    const deltaIndex = computeScenarioIndex(deltaNumbers, normDelta);
    scenarioDrafts.push({
        id: 'delta',
        name: 'Delta Convergence',
        description: 'Théorie des écarts asymétriques pour cibler les corrections de rupture imminentes.',
        numbers: deltaNumbers,
        relativeIndex: deltaIndex,
        color: '#f59e0b',
        genomicProfile: {
            focus: 'Restitution d\'écart asymétrique et bascule de cycle',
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
        ? Math.tanh((opts.forensicGain * isolatedReportsCount) / 10.0) * 0.5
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
    const epsilonNumbers = greedyDeterministicSelection(normEpsilon, DRAW_SIZE, 4, entropyScore);
    const epsilonIndex = computeScenarioIndex(epsilonNumbers, normEpsilon);
    scenarioDrafts.push({
        id: 'epsilon',
        name: 'Epsilon Forensic',
        description: 'Adaptation génomique isolée au tirage : réajuste continûment les gènes AlgoKey selon les dérives mesurées.',
        numbers: epsilonNumbers,
        relativeIndex: epsilonIndex,
        color: '#8b5cf6',
        genomicProfile: {
            focus: 'Repondération causale des gènes AlgoKey par dérives post-mortem',
            entropyRegimeAdaptive: false,
            macroFingerprint: computeScenarioMacroFingerprint(epsilonNumbers)
        }
    });

    // SCÉNARIO ZETA : ZETA ADVERSARIAL (Gènes contre-cycliques purs en haute entropie & Anti-Consensus)
    const zetaVector = new Float64Array(MAX_NUM + 1);
    const { mean: meanNorm, stdDev: stdNorm } = statsVector;
    
    // Température inverse thermodynamique dérivée de l'entropie de Shannon du vecteur de consensus
    const inverseTempBeta = (1.0 / (stdNorm || 1.0)) * (1.0 + Math.tanh(2.5 * (entropyScore - 0.5)));
    const entropyModulator = 1.0 + Math.tanh(2.0 * Math.max(0, entropyScore - 0.40));
    const meanGapVal = statsGap.mean || (MAX_NUM / 5.0);
    const stdShadowGene = stdVectors[AlgoKey.SHADOW_PROBABILITY];

    for (let i = 1; i <= MAX_NUM; i++) {
        const zCons = (normalizedVector[i] - meanNorm) / (stdNorm || 1.0);
        
        // 1. Inversion continue de Boltzmann bornée et tempérée par l'entropie
        const boltzmannAntiConsensus = sigmoid(-inverseTempBeta * zCons * (1.0 - 0.4 * entropyScore)) * entropyModulator;
        
        // 2. Projection en sous-espace orthogonal (résonance spectrale/fractale cachée vs consensus fréquence/markov)
        const orthogonalSignal = ((stdSpectral[i] + stdFractal[i] + stdSpatial[i]) / 3.0) - ((stdFreq[i] + stdMarkov[i]) / 2.0);
        const orthogonalResonance = sigmoid(2.0 * orthogonalSignal);
        
        // 3. Restitution contre-cyclique continue des écarts
        const zGap = (normalizedGap[i] - statsGap.mean) / (statsGap.stdDev || 1.0);
        const counterCyclicRestoration = sigmoid(zGap);
        
        // 4. Gène officiel SHADOW_PROBABILITY (mode gènes purs, sans tamis ADN)
        const shadowGene = (stdShadowGene[i] ?? 50.0) / 100.0;

        // 5. Amortissement harmonique de second ordre ζ (Inertie du système)
        const currentGap = localFeatures.gapsMap[i] || 0;
        const dampingPhase = (currentGap / (meanGapVal + Number.EPSILON)) * Math.PI;
        const harmonicDampingZeta = safeExp(-entropyScore * (currentGap / (meanGapVal + Number.EPSILON))) * (1.0 + Math.cos(dampingPhase)) * 0.5;
        
        zetaVector[i] = (boltzmannAntiConsensus + orthogonalResonance + counterCyclicRestoration + shadowGene + harmonicDampingZeta) / 5.0;
    }

    const normZeta = normalizeVector(zetaVector);
    const zetaNumbers = greedyDeterministicSelection(normZeta, DRAW_SIZE, 5, entropyScore);
    const zetaIndex = computeScenarioIndex(zetaNumbers, normZeta);
    scenarioDrafts.push({
        id: 'zeta',
        name: 'Zeta Adversarial',
        description: 'Exploitation des gènes contre-cycliques, amortissement harmonique ζ de 2nd ordre et anti-consensus en régime de haute entropie.',
        numbers: zetaNumbers,
        relativeIndex: zetaIndex,
        color: '#f97316',
        genomicProfile: {
            focus: 'Contre-mesure anti-consensus, amortissement harmonique ζ et résonance orthogonale',
            entropyRegimeAdaptive: true,
            macroFingerprint: computeScenarioMacroFingerprint(zetaNumbers)
        }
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
    const scenarios: PlatinumScenario[] = scenarioDrafts.map((s, idx) => ({
        ...s,
        risk: (idx < 2 ? 'LOW' : idx < 4 ? 'MEDIUM' : 'HIGH') as 'LOW' | 'MEDIUM' | 'HIGH'
    }));

    // Calcul de la concordance moyenne de l'ADN
    let sumDnaAff = 0;
    for (let i = 1; i <= MAX_NUM; i++) sumDnaAff += dnaAffinity[i] ?? 50;
    const dnaConcordanceMean = Math.round(sumDnaAff / MAX_NUM);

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
        coherence,
        regime,
        entropy: entropyScore,
        dnaSieveInfo: {
            active: false,
            dominantAlgos,
            dnaConcordanceMean,
            sieveIntensityPercent,
            entropyBits: dnaReport.entropyBits
        },
        regimeProbabilities: {
            stable: Number((pStable * 100).toFixed(1)),
            transition: Number((pTransition * 100).toFixed(1)),
            chaotic: Number((pChaotic * 100).toFixed(1))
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
        customWeights
    );
}

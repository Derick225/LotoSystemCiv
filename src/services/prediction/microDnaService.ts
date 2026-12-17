import { DrawResult } from '../../types';
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from '../../shared/prediction.types';
import { purifyHistoryForDraw } from '../../utils/arrayUtils';
import {
    computeCausalChannelMatrixFromPast,
    DOMAIN_SIZE,
} from '../workers/sharedOptimizerCore';

export interface NumberMicroDNA {
    numberData: number;
    // L'ADN comportemental propre à ce numéro spécifique dans le jeu de données local (isolé par tirage !)
    behavioralDna: Record<string, number>;
    spectralPower: number; // Force causale pondérée du numéro dictée par la résonance des 25 canaux
}

export interface PrecomputedMicroDnaContext {
    drawHistory: DrawResult[];
    freqMap: Int32Array;
    totalDraws: number;
    hasMachine: boolean;
    causalMatrix: Record<number, Record<AlgoKey, number>> | null;
    channelMean: Partial<Record<AlgoKey, number>>;
    channelStd: Partial<Record<AlgoKey, number>>;
}

const ALL_ALGO_KEYS = Object.values(AlgoKey);

/**
 * Pré-calcule l'historique purifié, la matrice causale 90 x 25 et les statistiques
 * de normalisation par canal en un seul passage linéaire O(H).
 */
export const createMicroDnaContext = (
    drawName: string,
    history: DrawResult[]
): PrecomputedMicroDnaContext => {
    const drawHistory = purifyHistoryForDraw(drawName, history);
    const totalDraws = drawHistory.length || 1;
    const freqMap = new Int32Array(DOMAIN_SIZE + 1);
    let hasMachine = false;

    for (let i = 0; i < drawHistory.length; i++) {
        const gagnants = drawHistory[i]?.gagnants;
        if (gagnants) {
            for (let j = 0; j < gagnants.length; j++) {
                const num = gagnants[j];
                if (num >= 1 && num <= DOMAIN_SIZE) {
                    freqMap[num]++;
                }
            }
        }
        if (!hasMachine && Array.isArray(drawHistory[i]?.machine)) {
            const m = drawHistory[i].machine!;
            if (m.some((v) => v >= 1 && v <= DOMAIN_SIZE)) {
                hasMachine = true;
            }
        }
    }

    const causalMatrix =
        drawHistory.length > 0
            ? computeCausalChannelMatrixFromPast(drawHistory, hasMachine)
            : null;

    const channelMean: Partial<Record<AlgoKey, number>> = {};
    const channelStd: Partial<Record<AlgoKey, number>> = {};

    if (causalMatrix) {
        for (const k of ALL_ALGO_KEYS) {
            let sum = 0;
            for (let n = 1; n <= DOMAIN_SIZE; n++) {
                sum += causalMatrix[n]?.[k] ?? 0;
            }
            const mean = sum / DOMAIN_SIZE;
            let varSum = 0;
            for (let n = 1; n <= DOMAIN_SIZE; n++) {
                const d = (causalMatrix[n]?.[k] ?? 0) - mean;
                varSum += d * d;
            }
            channelMean[k] = mean;
            channelStd[k] = Math.sqrt(varSum / DOMAIN_SIZE);
        }
    }

    return {
        drawHistory,
        freqMap,
        totalDraws,
        hasMachine,
        causalMatrix,
        channelMean,
        channelStd,
    };
};

/**
 * Calcule le classement composite pré-tirage (1..90) de tous les numéros à partir
 * des activations causales réelles et des poids actifs du modèle.
 */
export const computeCompositeRanksFromMicroDnaContext = (
    ctx: PrecomputedMicroDnaContext,
    globalDnaContext: Record<string, number>
): Record<number, { rank: number; compositeScore: number }> => {
    const activeKeys = ALL_ALGO_KEYS.filter(
        (k) =>
            !RETIRED_ALGO_WEIGHT_KEYS.has(k) &&
            (k !== AlgoKey.MACHINE_TRANSFER || ctx.hasMachine) &&
            (Number(globalDnaContext[k]) || 0) > 0
    );

    const scored: Array<{ num: number; score: number }> = [];
    for (let n = 1; n <= DOMAIN_SIZE; n++) {
        let total = 0;
        let wSum = 0;
        if (ctx.causalMatrix && activeKeys.length > 0) {
            for (const k of activeKeys) {
                const w = Number(globalDnaContext[k]) || 0;
                const raw = ctx.causalMatrix[n]?.[k] ?? 0;
                const std = ctx.channelStd[k] ?? 0;
                const mean = ctx.channelMean[k] ?? 0;
                const z = std > 1e-6 ? (raw - mean) / std : 0;
                total += w * (1.0 / (1.0 + Math.exp(-z)));
                wSum += w;
            }
        }
        const compositeScore =
            wSum > 0
                ? (total / wSum) * 100
                : (ctx.freqMap[n] / Math.max(1, ctx.totalDraws)) * 100;
        scored.push({ num: n, score: compositeScore });
    }

    scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.num - b.num));
    const ranks: Record<number, { rank: number; compositeScore: number }> = {};
    scored.forEach((entry, idx) => {
        ranks[entry.num] = {
            rank: idx + 1,
            compositeScore: Number(entry.score.toFixed(2)),
        };
    });
    return ranks;
};

/**
 * Calcul causal réel du Micro-ADN d'un numéro pour un tirage donné,
 * strictement délimité à son historique antécédent et 100% déterministe.
 */
export const calculateMicroDNAPerNumber = (
    drawName: string,
    targetNumber: number,
    history: DrawResult[],
    globalDnaContext: Record<string, number>,
    precomputedCtx?: PrecomputedMicroDnaContext
): NumberMicroDNA => {
    const ctx = precomputedCtx ?? createMicroDnaContext(drawName, history);
    const algoKeys = Object.keys(globalDnaContext);
    const behavioralDna: Record<string, number> = {};

    if (algoKeys.length === 0) {
        return { numberData: targetNumber, behavioralDna, spectralPower: 0 };
    }

    const safeNum = Math.min(DOMAIN_SIZE, Math.max(1, Math.round(targetNumber)));
    const activeEntries: Array<{ algo: string; rawMass: number; rawScore: number; prior: number }> = [];

    for (const algo of algoKeys) {
        const isRetired = RETIRED_ALGO_WEIGHT_KEYS.has(algo as AlgoKey);
        const isMachineMasked = algo === AlgoKey.MACHINE_TRANSFER && !ctx.hasMachine;
        const prior = Number(globalDnaContext[algo]);
        const safePrior =
            !isRetired && !isMachineMasked && Number.isFinite(prior) && prior > 0
                ? prior
                : 0;

        if (safePrior === 0) {
            behavioralDna[algo] = 0;
            continue;
        }

        let rawScore = 50.0;
        let z = 0;
        if (ctx.causalMatrix) {
            const cell = ctx.causalMatrix[safeNum]?.[algo as AlgoKey];
            if (typeof cell === 'number' && Number.isFinite(cell)) {
                rawScore = cell;
                const mean = ctx.channelMean[algo as AlgoKey] ?? rawScore;
                const std = ctx.channelStd[algo as AlgoKey] ?? 0;
                z = std > 1e-6 ? (rawScore - mean) / std : 0;
            }
        } else {
            const baseProb = ctx.freqMap[safeNum] / Math.max(1, ctx.totalDraws);
            rawScore = baseProb * 100;
            z = 0;
        }

        // Réponse log-Bayesienne continue bornée par tanh(z) :
        // z > 0 amplifie continûment l'activation du canal vs son poids a priori,
        // sans aucun seuil binaire ni nombre magique.
        const continuousLift = Math.exp(1.5 * Math.tanh(z));
        activeEntries.push({
            algo,
            rawMass: safePrior * continuousLift,
            rawScore,
            prior: safePrior,
        });
    }

    const totalMass = activeEntries.reduce((acc, e) => acc + e.rawMass, 0);
    const totalPrior = activeEntries.reduce((acc, e) => acc + e.prior, 0);

    let weightedResonance = 0;
    for (const entry of activeEntries) {
        const sharePct = totalMass > 0 ? (entry.rawMass / totalMass) * 100 : 0;
        behavioralDna[entry.algo] = sharePct;
        weightedResonance += entry.prior * (entry.rawScore / 100.0);
    }

    const spectralPower =
        totalPrior > 0 ? (weightedResonance / totalPrior) * 10.0 : 0;

    return {
        numberData: targetNumber,
        behavioralDna,
        spectralPower,
    };
};

/**
 * Calcule le vecteur des puissances spectrales Micro-ADN (indices 1..90) en passage
 * vectorisé sans allocation par boule ni calcul du vecteur `behavioralDna` inutilisé.
 * Produit exactement le même scalaire `spectralPower` que `calculateMicroDNAPerNumber`.
 */
export const computeMicroDnaSpectralPowers = (
    ctx: PrecomputedMicroDnaContext,
    globalDnaContext: Record<string, number>
): Float64Array => {
    const out = new Float64Array(DOMAIN_SIZE + 1);
    const algoKeys = Object.keys(globalDnaContext);
    if (algoKeys.length === 0) {
        return out;
    }

    const activeAlgos: AlgoKey[] = [];
    const activePriors: number[] = [];
    let totalPrior = 0;

    for (let a = 0; a < algoKeys.length; a++) {
        const algo = algoKeys[a] as AlgoKey;
        const isRetired = RETIRED_ALGO_WEIGHT_KEYS.has(algo);
        const isMachineMasked = algo === AlgoKey.MACHINE_TRANSFER && !ctx.hasMachine;
        const prior = Number(globalDnaContext[algo]);
        if (!isRetired && !isMachineMasked && Number.isFinite(prior) && prior > 0) {
            activeAlgos.push(algo);
            activePriors.push(prior);
            totalPrior += prior;
        }
    }

    if (activeAlgos.length === 0 || !(totalPrior > 0)) {
        return out;
    }

    const totalDraws = Math.max(1, ctx.totalDraws);
    for (let n = 1; n <= DOMAIN_SIZE; n++) {
        let weightedResonance = 0;
        if (ctx.causalMatrix) {
            const row = ctx.causalMatrix[n];
            for (let k = 0; k < activeAlgos.length; k++) {
                const cell = row?.[activeAlgos[k]];
                const rawScore =
                    typeof cell === 'number' && Number.isFinite(cell) ? cell : 50.0;
                weightedResonance += activePriors[k] * (rawScore / 100.0);
            }
        } else {
            const rawScore = (ctx.freqMap[n] / totalDraws) * 100;
            const scaledRaw = rawScore / 100.0;
            for (let k = 0; k < activeAlgos.length; k++) {
                weightedResonance += activePriors[k] * scaledRaw;
            }
        }
        out[n] = (weightedResonance / totalPrior) * 10.0;
    }

    return out;
};

/**
 * Calcule le vecteur complet d'ADN causal pour chaque numéro gagnant d'un tirage.
 */
export const profileWinningNumbersMicroDNA = (
    drawName: string,
    winningNumbers: number[],
    history: DrawResult[],
    globalDnaContext: Record<string, number>
): NumberMicroDNA[] => {
    const ctx = createMicroDnaContext(drawName, history);
    return (winningNumbers || []).map((targetNumber) =>
        calculateMicroDNAPerNumber(drawName, targetNumber, history, globalDnaContext, ctx)
    );
};

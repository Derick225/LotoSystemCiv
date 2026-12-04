import { DrawResult, AntColonyPath, OracleVocalContext } from '../types';
import { LCG } from '../utils/mathUtils';
import { calculateFractalIndex, calculateShannonEntropy } from './mathService';
import { purifyHistoryForDraw } from '../utils/arrayUtils';
import { packHistory } from './workers/zeroCopy';
import { initializeLotoEngineWasm, runAntColonyOptimizationHpc } from './wasm/lotoEngineBridge';

/**
 * Service ACO (Ant Colony Optimization) - Interface Client v3.0 (100% Déterministe & Continu)
 * Gère le cycle de vie du Worker, la diversification post-traitement et l'injection de biais.
 */

const DEFAULT_TIMEOUT = 8000;
const DOMAIN_SIZE = 90;
const DRAW_SIZE = 5;
const P0_5_90 = DRAW_SIZE / DOMAIN_SIZE;
const T0_CYCLE = DOMAIN_SIZE / DRAW_SIZE;

const clamp = (val: number, lo: number, hi: number): number =>
    Math.max(lo, Math.min(hi, val));

const getStringHash = (str: string): number => {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = (hash << 5) - hash + str.charCodeAt(i);
        hash |= 0;
    }
    return Math.abs(hash);
};

const shuffleArray = <T>(arr: T[], prng: LCG): T[] => {
    const result = [...arr];
    for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(prng.next() * (i + 1));
        const temp = result[i];
        result[i] = result[j];
        result[j] = temp;
    }
    return result;
};

/**
 * Calcule le gain continu d'alignement avec les cibles contextuelles de l'Oracle,
 * sans saut binaire (+10 / +5) et borné lissement dans [baseConfidence, 99].
 */
const computeTargetAlignmentConfidence = (
    baseConfidence: number,
    numbers: number[],
    oracleTargets: number[],
    gainScale: number = 1.0
): { confidence: number; isOracleBiased: boolean } => {
    const safeBase = clamp(Number.isFinite(baseConfidence) ? baseConfidence : 50, 1, 99);
    if (!oracleTargets || oracleTargets.length === 0) {
        return { confidence: safeBase, isOracleBiased: false };
    }
    const targetSet = new Set(oracleTargets);
    let overlap = 0;
    for (const n of numbers) {
        if (targetSet.has(n)) overlap++;
    }
    if (overlap === 0) {
        return { confidence: safeBase, isOracleBiased: false };
    }
    const denom = Math.max(1, Math.min(DRAW_SIZE, targetSet.size));
    const overlapRatio = overlap / denom;
    // Compression logistique douce dans la marge restante (99 - safeBase), proportionnelle à 5/18 (= DRAW_SIZE / T0_CYCLE)
    const maxLiftFraction = (DRAW_SIZE / T0_CYCLE) * clamp(gainScale, 0, 1);
    const aligned = safeBase + (99 - safeBase) * overlapRatio * maxLiftFraction;
    return {
        confidence: clamp(Math.round(aligned), 1, 99),
        isOracleBiased: true
    };
};

/**
 * Exécute l'optimisation par colonie de fourmis avec gestion de timeout et contexte vocal.
 */
export const runAntColonyOptimization = async (
    history: DrawResult[], 
    vocalContext?: OracleVocalContext | null,
    timeoutMs: number = DEFAULT_TIMEOUT,
    drawName?: string
): Promise<AntColonyPath[]> => {
    if (!history) return [];
    
    const inferredDraw = drawName || history.find((d) => d?.drawName || d?.draw_name)?.drawName || history.find((d) => d?.draw_name)?.draw_name || "";
    const activeDraw = inferredDraw || "__isolated_aco__";
    const purifiedHistory = inferredDraw ? purifyHistoryForDraw(inferredDraw, history) : history;
    
    if (purifiedHistory.length < 15) return fallbackHeuristic(purifiedHistory, vocalContext);

    const h = calculateFractalIndex(purifiedHistory);
    const entropy = calculateShannonEntropy(purifiedHistory.slice(0, 50)).normalized;

    // Paramètres ACO dérivés continûment du régime stochastique
    const alpha = 1.0 + (2.0 * Math.max(0, h - 0.5));
    const beta = 1.0 + (3.0 * entropy);
    const rho = P0_5_90 + (3.0 * P0_5_90) * Math.exp(-purifiedHistory.length / (T0_CYCLE * 14));
    const q0 = Math.max(0.1, 1.0 - entropy);

    const oracleTargets = vocalContext?.targets || [];

    const config = { 
        antsCount: Math.ceil(DOMAIN_SIZE * (0.5 + entropy)),
        generations: Math.ceil(100 * (1.0 + h)), 
        alpha, 
        beta, 
        rho, 
        q0,
        biasTargets: oracleTargets
    };

    if (typeof Worker === 'undefined') {
        try {
            await initializeLotoEngineWasm();
            const numDraws = purifiedHistory.length;
            const flatHistory = new Int32Array(numDraws * DRAW_SIZE);
            for (let d = 0; d < numDraws; d++) {
                const g = purifiedHistory[d].gagnants || [];
                for (let c = 0; c < DRAW_SIZE; c++) flatHistory[d * DRAW_SIZE + c] = g[c] || 0;
            }
            const hpcRes = runAntColonyOptimizationHpc({
                flatHistory,
                numDraws,
                winCols: DRAW_SIZE,
                antsCount: config.antsCount,
                generations: config.generations,
                alpha: config.alpha,
                beta: config.beta,
                rho: config.rho,
                q0: config.q0,
                seed: getStringHash(`${activeDraw}_${purifiedHistory[0]?.date || 'default'}`)
            });
            const { confidence, isOracleBiased } = computeTargetAlignmentConfidence(
                hpcRes.confidence,
                hpcRes.bestNumbers,
                oracleTargets,
                1.0
            );
            const optimizedBestPath: AntColonyPath = {
                numbers: hpcRes.bestNumbers,
                pheromoneDensity: Number((confidence / 100.0).toFixed(4)),
                isOracleBiased,
                confidence
            };
            const variations = generateVariations(hpcRes.bestNumbers, purifiedHistory, vocalContext, confidence, activeDraw);
            return [optimizedBestPath, ...variations];
        } catch {
            return fallbackHeuristic(purifiedHistory, vocalContext);
        }
    }

    return new Promise((resolve) => {
        if (typeof Worker === 'undefined') {
            resolve(fallbackHeuristic(purifiedHistory, vocalContext));
            return;
        }

        let worker: Worker;
        try {
            worker = new Worker(new URL('./workers/aco.worker.ts?worker', import.meta.url), { type: 'module' });
        } catch {
            resolve(fallbackHeuristic(purifiedHistory, vocalContext));
            return;
        }

        let settled = false;
        let timeout: ReturnType<typeof setTimeout> | null = null;

        const cleanup = () => {
            if (timeout) {
                clearTimeout(timeout);
                timeout = null;
            }
            try {
                worker.terminate();
            } catch {
                // Ignorer erreur terminaison
            }
        };

        const settle = (paths: AntColonyPath[]) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(paths);
        };

        timeout = setTimeout(() => {
            console.warn(`ACO Worker Timeout (${timeoutMs}ms) - Fallback Heuristic triggered`);
            settle(fallbackHeuristic(purifiedHistory, vocalContext));
        }, timeoutMs);

        worker.onmessage = (e) => {
            if (settled) return;
            const { type, bestPath, error } = e.data || {};
            
            if (type === 'result') {
                if (bestPath && Array.isArray(bestPath.numbers) && bestPath.numbers.length === DRAW_SIZE) {
                    const { confidence, isOracleBiased } = computeTargetAlignmentConfidence(
                        bestPath.confidence,
                        bestPath.numbers,
                        oracleTargets,
                        1.0
                    );
                    const optimizedBestPath: AntColonyPath = {
                        ...bestPath,
                        isOracleBiased,
                        confidence,
                        pheromoneDensity: Number((confidence / 100.0).toFixed(4))
                    };

                    const variations = generateVariations(bestPath.numbers, purifiedHistory, vocalContext, confidence, activeDraw);
                    
                    settle([optimizedBestPath, ...variations]);
                } else {
                    settle(fallbackHeuristic(purifiedHistory, vocalContext));
                }
            } else if (error) {
                console.error("ACO Worker Error:", error);
                settle(fallbackHeuristic(purifiedHistory, vocalContext));
            }
        };

        worker.onerror = (err) => {
            console.error("ACO Worker Error Event:", err);
            settle(fallbackHeuristic(purifiedHistory, vocalContext));
        };

        worker.onmessageerror = () => {
            settle(fallbackHeuristic(purifiedHistory, vocalContext));
        };

        try {
            const packed = packHistory(purifiedHistory);
            worker.postMessage({ 
                historyBuffer: packed.historyBuffer,
                drawCount: packed.drawCount,
                winningCount: packed.winningCount,
                totalCols: packed.totalCols,
                config
            }, [packed.historyBuffer]);
        } catch (postErr) {
            console.warn("ACO Worker PostMessage failed - Fallback Heuristic triggered", postErr);
            settle(fallbackHeuristic(purifiedHistory, vocalContext));
        }
    });
};

/**
 * Génère des variations intelligentes basées sur le meilleur chemin trouvé.
 */
const generateVariations = (
    base: number[], 
    history: DrawResult[],
    vocalContext?: OracleVocalContext | null,
    baseConfidence: number = 80,
    drawName?: string
): AntColonyPath[] => {
    const variations: AntColonyPath[] = [];
    const oracleTargets = vocalContext?.targets || [];
    const normalizedConfidence = clamp(baseConfidence / 100.0, 1e-6, 1 - 1e-6);
    
    const activeDraw = drawName || history.find((d) => d?.drawName || d?.draw_name)?.drawName || history.find((d) => d?.draw_name)?.draw_name || "__isolated_aco__";
    const timestamp = history.length > 0
        ? getStringHash(history[0].date)
        : getStringHash(`${base.join('-')}#${activeDraw}`);
    const seed = base.reduce((a, b) => a + b, 0) + history.length + getStringHash(activeDraw) + timestamp;
    const prng = new LCG(seed);

    const seenTickets = new Set<string>();
    seenTickets.add([...base].sort((a, b) => a - b).join('-'));

    const currentGaps = new Map<number, number>();
    if (history.length > 0) {
        for (let i = 1; i <= DOMAIN_SIZE; i++) {
            let gap = 0;
            for (const draw of history) {
                if (draw.gagnants.includes(i)) break;
                gap++;
            }
            currentGaps.set(i, gap);
        }
    }

    const maxVariations = Math.ceil(DRAW_SIZE * (1.0 - normalizedConfidence));
    // Température softmax continue liée à l'incertitude du chemin principal (jamais < 5/90)
    const softmaxTemperature = Math.max(P0_5_90, 1.0 - normalizedConfidence);

    for (let v = 0; v < maxVariations; v++) {
        const variant = [...base];
        const mutationsCount = prng.next() < (1.0 - normalizedConfidence) ? 2 : 1;
        
        const indices = shuffleArray([0, 1, 2, 3, 4], prng).slice(0, mutationsCount);

        for (const idx of indices) {
            const originalVal = variant[idx];
            
            const scoreOracle = oracleTargets.filter(t => !variant.includes(t)).length > 0 ? normalizedConfidence : 0;
            
            const originalGap = currentGaps.get(originalVal) || 0;
            const gapCandidates = Array.from(currentGaps.entries())
                .filter(([n, g]) => n !== originalVal && Math.abs(g - originalGap) <= 2 && !variant.includes(n));
            const scoreGap = gapCandidates.length > 0 ? (1.0 - normalizedConfidence) : 0;
            
            const scoreVoisinage = normalizedConfidence;

            const scores = [scoreOracle, scoreGap, scoreVoisinage];
            const maxScore = Math.max(...scores, Number.EPSILON);
            const exps = scores.map(s => Math.exp((s - maxScore) / softmaxTemperature));
            const sumExps = exps.reduce((a, b) => a + b, 0) || 1;
            const probs = exps.map(e => e / sumExps);
            
            const pOracle = probs[0];
            const pGap = probs[1];

            const roll = prng.next();
            let newVal = originalVal;

            if (roll < pOracle && scoreOracle > 0) {
                const unused = oracleTargets.filter(t => !variant.includes(t));
                const unusedIdx = unused.length > 0 ? Math.floor(prng.next() * unused.length) : 0;
                newVal = unused.length > 0 ? unused[unusedIdx] : originalVal;
            } else if (roll < pOracle + pGap && scoreGap > 0) {
                const candidateIdx = gapCandidates.length > 0 ? Math.floor(prng.next() * gapCandidates.length) : 0;
                newVal = gapCandidates.length > 0 ? gapCandidates[candidateIdx][0] : originalVal;
            } else {
                const shift = prng.next() > 0.5 ? 1 : -1;
                newVal = originalVal + shift;
            }

            newVal = ((newVal - 1) % DOMAIN_SIZE + DOMAIN_SIZE) % DOMAIN_SIZE + 1;

            if (!variant.includes(newVal)) {
                variant[idx] = newVal;
            }
        }

        const sortedVariant = variant.sort((a, b) => a - b);
        const signature = sortedVariant.join('-');

        if (!seenTickets.has(signature)) {
            seenTickets.add(signature);

            let hammingDiff = 0;
            for (const num of sortedVariant) {
                if (!base.includes(num)) hammingDiff++;
            }
            const decayFactor = Math.exp(-(v + hammingDiff * 0.5) / (normalizedConfidence * 2.0 + P0_5_90));
            const decayedBase = baseConfidence * decayFactor;
            const { confidence, isOracleBiased } = computeTargetAlignmentConfidence(
                decayedBase,
                sortedVariant,
                oracleTargets,
                0.5 * decayFactor
            );

            variations.push({
                numbers: sortedVariant,
                pheromoneDensity: Number(((confidence / 100.0) * decayFactor).toFixed(4)), 
                confidence,
                isOracleBiased
            });
        }
    }
    return variations;
};

/**
 * Fallback rapide optimisé sans nombres magiques.
 * Dérive ses métriques de confiance de la saturation d'échantillon et de la concentration de fréquence.
 */
const fallbackHeuristic = (
    history: DrawResult[],
    vocalContext?: OracleVocalContext | null
): AntColonyPath[] => {
    const freqMap = new Map<number, number>();
    const limit = Math.max(0, Math.min(history.length, Math.ceil(history.length * (1.0 - DRAW_SIZE / T0_CYCLE))));
    const halfLife = Math.max(1, limit / 3.0);
    
    for (let i = 0; i < limit; i++) {
        const weight = Math.exp(-i / halfLife);
        for (const n of (history[i]?.gagnants || [])) {
            if (n >= 1 && n <= DOMAIN_SIZE) {
                freqMap.set(n, (freqMap.get(n) || 0) + weight);
            }
        }
    }
    
    const ranked = Array.from(freqMap.entries()).sort((a, b) => b[1] - a[1]);
    const totalMass = ranked.reduce((sum, [, val]) => sum + val, 0);
    const top5 = ranked.slice(0, DRAW_SIZE);
    const top5Mass = top5.reduce((sum, [, val]) => sum + val, 0);

    let fallbackNumbers = top5.map(e => e[0]).sort((a, b) => a - b);
    const firstWinners = history[0]?.gagnants || [];
    if (fallbackNumbers.length < DRAW_SIZE) {
        const set = new Set(fallbackNumbers);
        for (const n of firstWinners) {
            if (set.size >= DRAW_SIZE) break;
            if (n >= 1 && n <= DOMAIN_SIZE) set.add(n);
        }
        for (let n = 1; n <= DOMAIN_SIZE && set.size < DRAW_SIZE; n++) {
            set.add(n);
        }
        fallbackNumbers = Array.from(set).sort((a, b) => a - b);
    }

    const sampleSaturation = Math.tanh(history.length / T0_CYCLE);
    const massConcentration = totalMass > 0 ? clamp(top5Mass / totalMass, P0_5_90, 1.0) : P0_5_90;
    const rawHeuristicConfidence = clamp(sampleSaturation * (P0_5_90 + massConcentration) * 100, 1, 75);
    const oracleTargets = vocalContext?.targets || [];
    const { confidence, isOracleBiased } = computeTargetAlignmentConfidence(
        rawHeuristicConfidence,
        fallbackNumbers,
        oracleTargets,
        sampleSaturation
    );

    return [{
        numbers: fallbackNumbers,
        pheromoneDensity: Number((confidence / 100.0).toFixed(4)),
        confidence,
        isOracleBiased
    }];
};


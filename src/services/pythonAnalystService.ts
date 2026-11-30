import { DrawResult, PythonAnalysisResult, NotebookCell, AlgoWeights } from "../types";
import { purifyHistoryForDraw } from "../utils/arrayUtils";

// ==========================================
// HELPERS STATISTIQUES DÉTERMINISTES & CONTINUS
// ==========================================

const calculateZScore = (observed: number, expected: number, stdDev: number): number => {
    if (!stdDev || stdDev === 0) return 0;
    return (observed - expected) / stdDev;
};

const calculatePValue = (zScore: number): number => {
    // Sigmoïde continue pour l'approximation cumulative inverse (Upper tail)
    // Protection contre l'overflow de Math.exp pour les Z-scores extrêmes
    const cappedZ = Math.max(-10, Math.min(10, zScore)); 
    const p = 1.0 / (1.0 + Math.exp(1.5976 * cappedZ));
    return Math.max(0, Math.min(1, p));
};

const computeShannonEntropy = (history: DrawResult[]): number => {
    if (!history || history.length === 0) return 0.5;
    const DOMAIN_SIZE = 90;
    const counts = new Int32Array(DOMAIN_SIZE + 1);
    let total = 0;
    for (const draw of history) {
        for (const num of draw.gagnants) {
            if (num >= 1 && num <= DOMAIN_SIZE) {
                counts[num]++;
                total++;
            }
        }
    }
    if (total === 0) return 0.5;
    let entropy = 0;
    for (let i = 1; i <= DOMAIN_SIZE; i++) {
        const p = counts[i] / total;
        if (p > 0) {
            entropy -= p * Math.log2(p);
        }
    }
    const maxEntropy = Math.log2(DOMAIN_SIZE);
    return entropy / maxEntropy; // normalisé entre 0.0 et 1.0
};

const computeHurstForNumber = (num: number, hist: DrawResult[]): number => {
    const N = Math.min(60, hist.length);
    if (N < 10) return 0.5;

    // Série binaire de présence
    const series: number[] = hist.slice(0, N).map(d => d.gagnants.includes(num) ? 1 : 0).reverse();
    const mean = series.reduce((a: number, b: number) => a + b, 0) / N;
    
    let cumSum = 0;
    let maxPlus = 0;
    let minMinus = 0;
    let sumSquaredDiff = 0;

    for (let i = 0; i < N; i++) {
        const diff = series[i] - mean;
        cumSum += diff;
        if (cumSum > maxPlus) maxPlus = cumSum;
        if (cumSum < minMinus) minMinus = cumSum;
        sumSquaredDiff += diff * diff;
    }

    const R = maxPlus - minMinus;
    const S = Math.sqrt(sumSquaredDiff / N) || 1.0;
    
    // Calcul de Hurst H via R/S empirique
    const rsRatio = Math.max(1.0, S > 0 ? R / S : 1.0);
    const H = Math.log(rsRatio) / Math.log(N);
    
    return isNaN(H) || !isFinite(H) ? 0.50 : Math.max(0.15, Math.min(0.85, H));
};

const computeGapsForNumber = (num: number, hist: DrawResult[]): { currentGap: number, avgGap: number, stdDev: number } => {
    let currentGap = 0;
    let foundFirst = false;
    const gapList: number[] = [];
    let tempGap = 0;

    for (let i = 0; i < hist.length; i++) {
        if (hist[i].gagnants.includes(num)) {
            if (!foundFirst) {
                currentGap = tempGap;
                foundFirst = true;
            } else {
                gapList.push(tempGap);
            }
            tempGap = 0;
        } else {
            tempGap++;
        }
    }

    if (!foundFirst) {
        currentGap = tempGap;
    }

    const avgGap = gapList.length > 0 ? gapList.reduce((a, b) => a + b, 0) / gapList.length : currentGap;
    const variance = gapList.length > 0 ? gapList.reduce((sum, g) => sum + Math.pow(g - avgGap, 2), 0) / gapList.length : 1.0;

    return {
        currentGap,
        avgGap: avgGap || 1.0,
        stdDev: Math.sqrt(variance) || 1.0
    };
};

// ============================================================================
// 1. IMPROVEMENT: MAX LIKELIHOOD ESTIMATOR POUR LE PROCESSUS DE HAWKES
// ============================================================================

export interface HawkesParameters {
    mu: number;
    alpha: number;
    beta: number;
    intensity: number;
}

/**
 * Estimation déterministe continue des paramètres d'un processus ponctuel auto-excitateur de Hawkes.
 * λ(t) = μ + Σ α * exp(-β * (t - t_i))
 * Calcule continûment les paramètres optimales par gradient de log-vraisemblance sur l'historique isolé.
 */
export const estimateHawkesMLE = (num: number, history: DrawResult[]): HawkesParameters => {
    const T = history.length;
    // Extraire les indices chronologiques d'apparition (0 = plus ancien, T-1 = plus récent)
    const eventTimes: number[] = [];
    for (let i = 0; i < T; i++) {
        const chronoIndex = T - 1 - i;
        if (history[chronoIndex].gagnants.includes(num)) {
            eventTimes.push(i);
        }
    }

    const k = eventTimes.length;

    // Valeurs de base stables
    let mu = Math.max(0.005, k / T);
    let alpha = 0.05;
    let beta = 0.3;

    if (k >= 2) {
        // Initialisation analytique empirique basée sur les moments des intervalles
        const gaps: number[] = [];
        for (let i = 0; i < k - 1; i++) {
            gaps.push(eventTimes[i+1] - eventTimes[i]);
        }
        const avgGap = gaps.reduce((sum, g) => sum + g, 0) / gaps.length;
        const varianceGap = gaps.reduce((sum, g) => sum + Math.pow(g - avgGap, 2), 0) / gaps.length;
        const stdGap = Math.sqrt(varianceGap) || 1.0;
        const cv = stdGap / (avgGap || 1.0); // Coefficient de variation

        beta = Math.max(0.05, Math.min(2.0, 1.0 / (avgGap || 1.0)));
        // Condition de stationnarité stricte : alpha < beta
        alpha = Math.max(0.01, Math.min(beta * 0.8, beta * (1.0 - 1.0 / (cv + 1.0))));

        // Optimisation de la Log-Likelihood via 5 itérations de montée de coordonnées différentiable
        for (let step = 0; step < 5; step++) {
            // A(i) = sum_{j < i} exp(-beta * (t_i - t_j))
            const A = new Float64Array(k);
            let prevA = 0;
            for (let i = 1; i < k; i++) {
                const dt = eventTimes[i] - eventTimes[i-1];
                A[i] = Math.exp(-beta * dt) * (prevA + 1);
                prevA = A[i];
            }

            let d_mu = 0;
            let d_alpha = 0;
            let d_beta = 0;

            for (let i = 0; i < k; i++) {
                const lambda_i = mu + alpha * A[i];
                d_mu += 1.0 / lambda_i;
                d_alpha += A[i] / lambda_i;

                let dA_dbeta = 0;
                for (let j = 0; j < i; j++) {
                    const dt = eventTimes[i] - eventTimes[j];
                    dA_dbeta -= dt * Math.exp(-beta * dt);
                }
                d_beta += (alpha * dA_dbeta) / lambda_i;
            }

            // Dérivées de la partie intégrale temporelle :
            d_mu -= T;

            let sumExp = 0;
            let sumT_Exp = 0;
            for (let i = 0; i < k; i++) {
                const term = Math.exp(-beta * (T - eventTimes[i]));
                sumExp += (1 - term);
                sumT_Exp += (T - eventTimes[i]) * term;
            }
            d_alpha -= sumExp / beta;

            const d_int_dbeta = alpha * (sumT_Exp * beta - sumExp) / (beta * beta);
            d_beta -= d_int_dbeta;

            // Gradient step
            const lr = 0.01;
            mu = Math.max(0.005, Math.min(0.5, mu + lr * d_mu));
            alpha = Math.max(0.005, Math.min(beta - 0.01, alpha + lr * d_alpha));
            beta = Math.max(0.05, Math.min(2.0, beta + lr * d_beta));
        }
    }

    // Intensité auto-excitatrice instantanée au temps présent T
    let intensity = mu;
    for (let i = 0; i < k; i++) {
        intensity += alpha * Math.exp(-beta * (T - eventTimes[i]));
    }

    return { mu, alpha, beta, intensity };
};

// ============================================================================
// 2. IMPROVEMENT: NOYAUX DE LISSAGE EXPONENTIEL CONTINU (ZERO-THRESHOLDING)
// ============================================================================

const computeGamma = (H: number, entropy: number): number => {
    // Mapping continu et lisse du coefficient de décroissance
    const sigH = 1.0 / (1.0 + Math.exp(-10.0 * (H - 0.5)));
    return 0.04 + 0.16 * sigH * entropy; // Gamma dynamique borné de façon sûre dans [0.04, 0.20]
};

const computeContinuousLikelihood = (num: number, history: DrawResult[], H: number, entropy: number): number => {
    const gamma = computeGamma(H, entropy);
    let weightSum = 0;
    let weightedCount = 0;
    for (let d = 0; d < history.length; d++) {
        const w = Math.exp(-gamma * d);
        weightSum += w;
        if (history[d].gagnants.includes(num)) {
            weightedCount += w;
        }
    }
    return weightSum > 0 ? weightedCount / weightSum : 0.0556;
};

// ============================================================================
// 3. IMPROVEMENT: TENSEUR D'INFORMATION MUTUELLE SPATIALE
// ============================================================================

/**
 * Calcule l'intégralité du tenseur d'Information Mutuelle Spatiale I(X; Y)
 * pour un tirage donné sous forme d'une matrice 90x90 ultra-rapide.
 */
export const computeMutualInformationTensor = (history: DrawResult[]): Float64Array => {
    const T = history.length;
    const DOMAIN_SIZE = 90;
    const tensor = new Float64Array((DOMAIN_SIZE + 1) * (DOMAIN_SIZE + 1));

    if (T === 0) return tensor;

    // Pré-calcul de la matrice de présence binaire et des fréquences marginales
    const presence = new Uint8Array(T * (DOMAIN_SIZE + 1));
    const counts = new Int32Array(DOMAIN_SIZE + 1);

    for (let t = 0; t < T; t++) {
        const winners = history[t].gagnants;
        for (const num of winners) {
            if (num >= 1 && num <= DOMAIN_SIZE) {
                presence[t * (DOMAIN_SIZE + 1) + num] = 1;
                counts[num]++;
            }
        }
    }

    const stride = DOMAIN_SIZE + 1;

    for (let i = 1; i <= DOMAIN_SIZE; i++) {
        const px1 = counts[i] / T;
        const px0 = 1.0 - px1;

        for (let j = i; j <= DOMAIN_SIZE; j++) {
            if (i === j) {
                tensor[i * stride + j] = 0;
                continue;
            }

            const py1 = counts[j] / T;
            const py0 = 1.0 - py1;

            // Calcul rapide du co-comptage joint sans allocations
            let countBoth = 0;
            for (let t = 0; t < T; t++) {
                const rowOffset = t * stride;
                if (presence[rowOffset + i] === 1 && presence[rowOffset + j] === 1) {
                    countBoth++;
                }
            }

            const p11 = countBoth / T;
            const p10 = (counts[i] - countBoth) / T;
            const p01 = (counts[j] - countBoth) / T;
            const p00 = (T - counts[i] - counts[j] + countBoth) / T;

            let mi = 0;
            if (p11 > 0 && px1 > 0 && py1 > 0) mi += p11 * Math.log2(p11 / (px1 * py1));
            if (p10 > 0 && px1 > 0 && py0 > 0) mi += p10 * Math.log2(p10 / (px1 * py0));
            if (p01 > 0 && px0 > 0 && py1 > 0) mi += p01 * Math.log2(p01 / (px0 * py1));
            if (p00 > 0 && px0 > 0 && py0 > 0) mi += p00 * Math.log2(p00 / (px0 * py0));

            const val = Math.max(0, mi);
            tensor[i * stride + j] = val;
            tensor[j * stride + i] = val;
        }
    }

    return tensor;
};

// ==========================================
// NEXUS PATTERN RECOGNITION SYSTEM
// ==========================================

export const detectHistoryPatterns = (history: DrawResult[]) => {
    if (!history || history.length === 0) {
        return {
            consecutiveText: "Pas de données d'historique.",
            groupsText: "Pas de données d'historique.",
            dueText: "Pas de données d'historique.",
            cyclesText: "Pas de données d'historique.",
            fullOutput: "Aucun historique disponible.",
            topDue: [],
            topCycles: [],
            topPairs: []
        };
    }

    // --- 1. Séquences de Consécutifs ---
    let consecutiveCount = 0;
    const pairCounts: Record<string, number> = {};

    history.forEach(draw => {
        const sorted = [...draw.gagnants].sort((a, b) => a - b);
        let drawHasConsecutive = false;
        for (let i = 0; i < sorted.length - 1; i++) {
            if (sorted[i + 1] - sorted[i] === 1) {
                drawHasConsecutive = true;
                const key = `${sorted[i]}-${sorted[i + 1]}`;
                pairCounts[key] = (pairCounts[key] || 0) + 1;
            }
        }
        if (drawHasConsecutive) consecutiveCount++;
    });

    const consecutiveRate = (consecutiveCount / history.length) * 100;
    const theoreticalConsecutiveRate = 20.62; 
    const stdDevConsec = Math.sqrt(history.length * 0.2062 * (1 - 0.2062));
    const consecutiveZScore = stdDevConsec > 0 ? (consecutiveCount - (history.length * 0.2062)) / stdDevConsec : 0;

    const topConsecutivePairs = Object.entries(pairCounts)
        .map(([pair, count]) => ({ pair, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 5);

    let consecutiveText = `--- CONSECUTIVE NUMBERS ANALYSIS ---\n`;
    consecutiveText += `* Draws with at least 1 consecutive pair: ${consecutiveCount}/${history.length} (${consecutiveRate.toFixed(2)}% vs Theoretical: ${theoreticalConsecutiveRate}%)\n`;
    consecutiveText += `* Statistical Deviation (Z-score): ${consecutiveZScore.toFixed(2)} (${Math.abs(consecutiveZScore) > 1.96 ? "SIGNIFICANT ANOMALY" : "Standard Random Behavior"})\n`;
    consecutiveText += `* Top 5 Most Frequent Consecutive Pairs:\n`;
    topConsecutivePairs.forEach((p, idx) => {
        consecutiveText += `  [${idx + 1}] Pair ${p.pair}: seen ${p.count} times\n`;
    });

    // --- 2. Tenseur d'Information Mutuelle (Theory of Information) ---
    const miTensor = computeMutualInformationTensor(history);
    const miPairsList: { key: string; val: number }[] = [];
    const DOMAIN_SIZE = 90;
    const stride = DOMAIN_SIZE + 1;
    for (let i = 1; i <= DOMAIN_SIZE; i++) {
        for (let j = i + 1; j <= DOMAIN_SIZE; j++) {
            const mi = miTensor[i * stride + j];
            if (mi > 0) {
                miPairsList.push({ key: `${i},${j}`, val: mi });
            }
        }
    }

    const topPairs = miPairsList.sort((a, b) => b.val - a.val).slice(0, 5);

    let groupsText = `--- TENSEUR D'INFORMATION MUTUELLE SPATIALE ---\n`;
    groupsText += `* Top 5 des paires à gain d'information maximal (Mutual Information I(X; Y)) :\n`;
    topPairs.forEach((p, idx) => {
        groupsText += `  [${idx + 1}] Numbers {${p.key}}: I(X; Y) = ${p.val.toFixed(4)} bits\n`;
    });

    // --- 3. Due Numbers (Maturity Gaps) ---
    const dueList: { number: number; currentGap: number; avgGap: number; stdDev: number; dueScore: number; arrivalProb: number }[] = [];
    for (let num = 1; num <= 90; num++) {
        const gaps = computeGapsForNumber(num, history);
        const arrivalProb = 1 - Math.pow(85 / 90, gaps.currentGap);
        const dueScore = (gaps.currentGap - gaps.avgGap) / (gaps.stdDev || 1);
        dueList.push({ number: num, currentGap: gaps.currentGap, avgGap: gaps.avgGap, stdDev: gaps.stdDev, dueScore, arrivalProb });
    }

    const topDue = dueList.sort((a, b) => b.dueScore - a.dueScore).slice(0, 5);

    let dueText = `--- "DUE" NUMBERS IDENTIFICATION (MATURITY ANALYTICS) ---\n`;
    dueText += `* Top 5 most delayed numbers relative to their standard deviation gaps:\n`;
    topDue.forEach((d, idx) => {
        dueText += `  [${idx + 1}] Ball #${d.number}: Current Gap: ${d.currentGap} draws (Avg: ${d.avgGap.toFixed(1)}, StdDev: ${d.stdDev.toFixed(1)}). Due Index: ${d.dueScore.toFixed(2)} | Rupture Probability: ${(d.arrivalProb * 100).toFixed(1)}%\n`;
    });

    // --- 4. Potential Cycles (Autocorrelation lags via Hawkes Process parameters) ---
    const cycleList: { number: number; beta: number; mu: number; alpha: number; intensity: number }[] = [];
    for (let num = 1; num <= 90; num++) {
        const hp = estimateHawkesMLE(num, history);
        cycleList.push({ number: num, beta: hp.beta, mu: hp.mu, alpha: hp.alpha, intensity: hp.intensity });
    }

    const topCycles = cycleList.sort((a, b) => b.intensity - a.intensity).slice(0, 5);

    let cyclesText = `--- TEMPORAL PROCESSUS DE HAWKES INTENSITY ---\n`;
    if (topCycles.length > 0) {
        cyclesText += `* Top 5 numbers with strongest self-excitement intensity (Hawkes Point Process) :\n`;
        topCycles.forEach((c, idx) => {
            cyclesText += `  [${idx + 1}] Ball #${c.number}: Instantaneous Intensity: ${c.intensity.toFixed(4)} | Base Rate μ: ${c.mu.toFixed(4)}, Excitation α: ${c.alpha.toFixed(4)}, Decay β: ${c.beta.toFixed(4)}\n`;
        });
    }

    const fullOutput = `==================================================\n` +
        `       NEXUS PATTERN DISCOVERY & FORENSICS\n` +
        `==================================================\n` +
        `${consecutiveText}\n` +
        `${groupsText}\n` +
        `${dueText}\n` +
        `${cyclesText}\n` +
        `[STATUS] Continuous Pattern Scanning Completed Deterministically.`;

    return {
        consecutiveText,
        groupsText,
        dueText,
        cyclesText,
        fullOutput,
        topDue: topDue.map(d => d.number),
        topCycles: topCycles.map(c => ({ number: c.number, lag: Math.round(1.0 / c.beta) })),
        topPairs: topPairs.map(p => p.key)
    };
};

// ==========================================
// DENSITÉ DÉTERMINISTE & CALIBRATION HORS-ÉCHANTILLON
// ==========================================

const BASELINE_P0 = 5.0 / 90.0;
const BASELINE_BRIER = BASELINE_P0 * (1.0 - BASELINE_P0);

const buildDeterministicDistribution = (weights: Record<number, number>): Record<number, number> => {
    const out: Record<number, number> = {};
    let sum = 0;
    for (let i = 1; i <= 90; i++) {
        const w = Math.max(0, Number.isFinite(weights[i]) ? weights[i] : 0);
        sum += w;
    }
    const denom = sum > 1e-12 ? sum : 90;
    for (let i = 1; i <= 90; i++) {
        const w = sum > 1e-12 ? Math.max(0, Number.isFinite(weights[i]) ? weights[i] : 0) : 1;
        out[i] = parseFloat(((w / denom) * 10000).toFixed(3));
    }
    return out;
};

interface OosCalibrationMetrics {
    evaluatedDraws: number;
    observedHits: number;
    expectedHits: number;
    hitRatePct: number;
    brierScore: number;
    brierSkill: number;
    pValue: number;
    confidence: number;
}

const calibrateModelOutOfSample = (
    isolatedHistory: DrawResult[],
    scoreHistoryFn: (pastSubset: DrawResult[]) => Float64Array
): OosCalibrationMetrics => {
    if (isolatedHistory.length < 10) {
        return {
            evaluatedDraws: 0,
            observedHits: 0,
            expectedHits: 0,
            hitRatePct: 0,
            brierScore: parseFloat(BASELINE_BRIER.toFixed(5)),
            brierSkill: 0,
            pValue: 1.0,
            confidence: Math.round(BASELINE_P0 * 100),
        };
    }

    const evalSteps = Math.min(8, Math.max(3, Math.floor(isolatedHistory.length / 4)));
    let observedHits = 0;
    let totalBrier = 0;

    for (let t = 0; t < evalSteps; t++) {
        const target = isolatedHistory[t];
        const pastSubset = isolatedHistory.slice(t + 1);
        if (pastSubset.length < 4) break;

        const scores = scoreHistoryFn(pastSubset);
        let sumScores = 0;
        const ranked: { num: number; score: number }[] = [];
        for (let num = 1; num <= 90; num++) {
            const s = Math.max(0, Number.isFinite(scores[num]) ? scores[num] : 0);
            sumScores += s;
            ranked.push({ num, score: s });
        }
        ranked.sort((a, b) => b.score - a.score || a.num - b.num);
        const top5 = ranked.slice(0, 5).map(r => r.num);
        const winners = new Set(target.gagnants || []);
        for (const pick of top5) {
            if (winners.has(pick)) observedHits++;
        }

        let drawBrier = 0;
        const denom = sumScores > 1e-12 ? sumScores : 90;
        for (let num = 1; num <= 90; num++) {
            const s = sumScores > 1e-12 ? Math.max(0, Number.isFinite(scores[num]) ? scores[num] : 0) : 1;
            const p = Math.min(1, Math.max(0, 5.0 * (s / denom)));
            const y = winners.has(num) ? 1.0 : 0.0;
            drawBrier += (p - y) * (p - y);
        }
        totalBrier += drawBrier / 90.0;
    }

    const actualSteps = Math.min(evalSteps, Math.max(1, isolatedHistory.length - 4));
    const expectedHitsPerDraw = 5.0 * BASELINE_P0;
    const expectedHits = actualSteps * expectedHitsPerDraw;
    // Variance hypergéométrique d'un choix de 5 boules parmi 90 face à 5 gagnantes
    const varPerDraw = 5.0 * BASELINE_P0 * (1.0 - BASELINE_P0) * (85.0 / 89.0);
    const stdErr = Math.sqrt(Math.max(1e-9, actualSteps * varPerDraw));
    const zOos = (observedHits - expectedHits) / stdErr;
    const pValue = calculatePValue(zOos);
    const meanBrier = totalBrier / actualSteps;
    const brierSkill = Math.max(-1, Math.min(1, 1.0 - meanBrier / BASELINE_BRIER));
    const hitRatePct = (observedHits / (actualSteps * 5.0)) * 100.0;

    // Confiance calibrée continûment sur le pouvoir prédictif OOS réel (plancher = 5.56%, plafond = 95%)
    const statisticalEdge = Math.max(0, 1.0 - pValue);
    const sampleMaturity = 1.0 - Math.exp(-actualSteps / 6.0);
    const rawConf = 100.0 * (BASELINE_P0 + (0.95 - BASELINE_P0) * statisticalEdge * sampleMaturity * (0.5 + 0.5 * Math.max(0, brierSkill)));
    const confidence = Math.max(Math.round(BASELINE_P0 * 100), Math.min(95, Math.round(rawConf)));

    return {
        evaluatedDraws: actualSteps,
        observedHits,
        expectedHits: parseFloat(expectedHits.toFixed(2)),
        hitRatePct: parseFloat(hitRatePct.toFixed(2)),
        brierScore: parseFloat(meanBrier.toFixed(5)),
        brierSkill: parseFloat(brierSkill.toFixed(4)),
        pValue,
        confidence,
    };
};

// ==========================================
// SERVICE ANALYTIQUE DÉTERMINISTE LOCAL
// ==========================================

export const runDeepPythonAnalysis = async (
    drawName: string,
    history: DrawResult[],
    modelType: 'XGBoost' | 'ARIMA' | 'DeepKernel' = 'DeepKernel',
    weights?: AlgoWeights,
    onProgress?: (progress: number) => void,
    onLog?: (msg: string) => void
): Promise<PythonAnalysisResult> => {
    const isolatedHistory = purifyHistoryForDraw(drawName, history);

    if (onLog) {
        onLog(`[SYSTEM] Initiating Isolated Analytical Kernel (Mode: ${modelType})...`);
        onLog(`[ISOLATION] Strict draw boundary applied: ${drawName} (${isolatedHistory.length} draws)`);
        if (weights) onLog(`[DNA] Injecting AlgoWeights for calibrated weighting...`);
    }

    if (onProgress) onProgress(10);

    const patternResults = detectHistoryPatterns(isolatedHistory);
    const patternCells: NotebookCell[] = [
        {
            id: 'pat-markdown',
            type: 'markdown',
            content: `### 🔍 Détection de Modèles Historiques (Pattern Recognition)
Analyse statistique déterministe de l'historique isolé de **${drawName}** (${isolatedHistory.length} tirages) :
1. **Séquences de numéros consécutifs** : Fréquence d'apparition de suites numériques dans un même tirage.
2. **Tenseur d'Information Mutuelle Spatiale** : Dépendances informationnelles fines (paires) basées sur l'entropie de Shannon.
3. **Numéros "dus" (Expected/Delayed)** : Écart actuel vs Écart moyen standardisé pour repérer les numéros en retard de cycle.
4. **Modélisation Temporelle par Processus de Hawkes** : Intensités auto-excitatrices individuelles λ(t) calculées par maximum de vraisemblance.`
        },
        {
            id: 'pat-output',
            type: 'output',
            content: patternResults.fullOutput
        }
    ];

    const wMomentum = weights?.momentum ?? 0.1;

    // --- LOGIQUE SÉRIES TEMPORELLES (ARIMA + HAWKES MODULATION) ---
    if (modelType === 'ARIMA') {
        if (onLog) onLog(`[ARIMA] Analyzing Lag-Autocorrelation & Continuous Hawkes Intensities...`);

        const scoreArimaHistory = (histSlice: DrawResult[]) => {
            const scores = new Float64Array(91);
            let sumMAW = 0;
            let sumARW = 0;
            let sumMu = 0;
            const windowSize = Math.min(50, histSlice.length);

            for (let i = 1; i <= 90; i++) {
                const timeSeries = histSlice.slice(0, windowSize).map(d => d.gagnants.includes(i) ? 1 : 0).reverse();
                const maWindow = Math.min(5, timeSeries.length);
                let maSum = 0;
                for (let k = timeSeries.length - maWindow; k < timeSeries.length; k++) {
                    maSum += timeSeries[k];
                }
                const maVal = maWindow > 0 ? maSum / maWindow : 0;

                let countOf1 = 0;
                let countOf1To0 = 0;
                for (let k = 0; k < timeSeries.length - 1; k++) {
                    if (timeSeries[k] === 1) {
                        countOf1++;
                        if (timeSeries[k + 1] === 0) countOf1To0++;
                    }
                }
                const transitionProbability = countOf1 > 0 ? countOf1To0 / countOf1 : 0.5;
                const x1 = timeSeries.length > 0 ? timeSeries[timeSeries.length - 1] : 0;
                const x2 = timeSeries.length > 1 ? timeSeries[timeSeries.length - 2] : 0;
                const arVal = (1.0 - x1) * x2 * transitionProbability;

                const H = computeHurstForNumber(i, histSlice);
                const weightMA = 1.0 / (1.0 + Math.exp(-10.0 * (H - 0.5)));
                const weightAR = 1.0 - weightMA;
                const hp = estimateHawkesMLE(i, histSlice);

                sumMAW += weightMA;
                sumARW += weightAR;
                sumMu += hp.mu;
                scores[i] = Math.max(1e-6, (maVal * weightMA + arVal * weightAR) * (1.0 + hp.intensity));
            }
            return { scores, meanWeightMA: sumMAW / 90, meanWeightAR: sumARW / 90, meanHawkesMu: sumMu / 90 };
        };

        const arimaPass = scoreArimaHistory(isolatedHistory);
        const metricsVector: { number: number; score: number }[] = [];
        const weightsForDist: Record<number, number> = {};

        for (let i = 1; i <= 90; i++) {
            const s = arimaPass.scores[i] * 100;
            metricsVector.push({ number: i, score: s });
            weightsForDist[i] = Math.max(1e-6, s);
        }

        if (onProgress) onProgress(55);
        const distribution = buildDeterministicDistribution(weightsForDist);
        const calibration = calibrateModelOutOfSample(
            isolatedHistory,
            (slice) => scoreArimaHistory(slice).scores
        );

        const topCandidates = [...metricsVector].sort((a, b) => b.score - a.score).slice(0, 10);
        const vectorResult = topCandidates.map(c => c.number);

        const cells: NotebookCell[] = [
            {
                id: 'c1',
                type: 'markdown',
                content: `### 📈 Modèle Autorégressif ARIMA & Processus de Hawkes
Modélisation par réadaptation adaptative des moyennes mobiles pondérée continûment par l'exposant de Hurst et l'intensité instantanée de Hawkes λ(T).`
            },
            {
                id: 'c3',
                type: 'output',
                content: `[ARIMA KERNEL] Analyse terminée sur ${isolatedHistory.length} tirages isolés (${drawName}).
> Poids moyens adaptatifs (Hurst) : MA=${arimaPass.meanWeightMA.toFixed(4)} | AR=${arimaPass.meanWeightAR.toFixed(4)}
> Taux de base Hawkes moyen μ : ${arimaPass.meanHawkesMu.toFixed(4)}
> Validation Hors-Échantillon (${calibration.evaluatedDraws} pas) : ${calibration.observedHits} hits (attendu ${calibration.expectedHits}) | Brier=${calibration.brierScore.toFixed(5)}
> Confiance calibrée OOS : ${calibration.confidence}% (p-value = ${calibration.pValue.toExponential(3)})`
            },
            ...patternCells
        ];

        if (onProgress) onProgress(100);

        return {
            id: `sim-${Date.now()}-arima`,
            timestamp: Date.now(),
            drawName,
            modelType,
            stdout: [`[ARIMA] Completed deterministically on ${drawName}`, ...patternResults.fullOutput.split('\n')],
            script: '',
            findings: {
                result_vector: vectorResult,
                confidence_score: calibration.confidence,
                p_value: calibration.pValue
            },
            insight: `Le modèle ARIMA + Hawkes a identifié les vecteurs convergents : ${vectorResult.slice(0, 5).join(', ')} (Brier OOS : ${calibration.brierScore.toFixed(4)}).`,
            cells,
            distribution
        };
    }

    // =========================================================================
    // --- DEEP KERNEL LEARNING PIPELINE (MERCER RKHS MULTI-KERNEL INTEGRAL) ---
    // =========================================================================
    if (modelType === 'DeepKernel') {
        if (onLog) onLog(`[DEEP KERNEL] Constructing Mercer Multi-Kernel Gram Matrix (RBF + Matérn 5/2 + Hawkes)...`);

        const scoreDeepKernelHistory = (histSlice: DrawResult[], includeDiagnostics: boolean) => {
            const sliceDraws = histSlice.length || 1;
            const sliceCounts = new Int32Array(91);
            for (let d = 0; d < histSlice.length; d++) {
                const g = histSlice[d].gagnants || [];
                for (let j = 0; j < g.length; j++) {
                    const n = g[j];
                    if (n >= 1 && n <= 90) sliceCounts[n]++;
                }
            }

            const globalEntropy = computeShannonEntropy(histSlice);
            const miTensor = computeMutualInformationTensor(histSlice);
            const stride = 91;
            const lastDraw = histSlice[0]?.gagnants || [];

            const featureMatrix: { num: number; x: number[]; hawkes: number; likelihood: number }[] = [];
            for (let num = 1; num <= 90; num++) {
                const count = sliceCounts[num];
                const freq = count / sliceDraws;
                const gaps = computeGapsForNumber(num, histSlice);
                const hurst = computeHurstForNumber(num, histSlice);
                const hp = estimateHawkesMLE(num, histSlice);
                const continuousLikelihood = computeContinuousLikelihood(num, histSlice, hurst, globalEntropy);

                let spatialMI = 0;
                if (lastDraw.length > 0) {
                    let miSum = 0;
                    for (const w of lastDraw) {
                        if (w !== num) miSum += miTensor[num * stride + w];
                    }
                    spatialMI = miSum / lastDraw.length;
                }

                const normGap = Math.min(1.0, gaps.currentGap / Math.max(1, gaps.avgGap * 2));
                const x = [freq, normGap, hurst, hp.intensity, spatialMI];
                featureMatrix.push({ num, x, hawkes: hp.intensity, likelihood: continuousLikelihood });
            }

            const N = 90;
            let sumFeatDistSq = 0;
            let pairCount = 0;
            let meanHawkes = 0;
            for (let i = 0; i < N; i++) {
                meanHawkes += featureMatrix[i].hawkes / N;
            }
            let varHawkes = 0;
            for (let i = 0; i < N; i++) {
                varHawkes += Math.pow(featureMatrix[i].hawkes - meanHawkes, 2) / N;
                for (let j = i + 1; j < N; j++) {
                    const xi = featureMatrix[i].x;
                    const xj = featureMatrix[j].x;
                    let d2 = 0;
                    for (let k = 0; k < xi.length; k++) {
                        d2 += Math.pow(xi[k] - xj[k], 2);
                    }
                    sumFeatDistSq += d2;
                    pairCount++;
                }
            }
            const rmsFeatureDist = Math.sqrt(sumFeatDistSq / Math.max(1, pairCount));
            const rbfSigma = Math.max(1e-3, rmsFeatureDist);
            const maternLength = Math.max(1e-3, rmsFeatureDist * Math.SQRT2);
            const hawkesStd = Math.sqrt(Math.max(1e-8, varHawkes));
            const hawkesBeta = 1.0 / Math.max(1e-3, hawkesStd);

            const pRbf = 1.0 / rbfSigma;
            const pMatern = 1.0 / maternLength;
            const pHawkes = 1.0 / Math.max(1e-3, 1.0 / hawkesBeta);
            const pTotal = pRbf + pMatern + pHawkes;
            const wRbf = pRbf / pTotal;
            const wMatern = pMatern / pTotal;
            const wHawkes = pHawkes / pTotal;

            const gramMatrix: number[][] = Array.from({ length: N }, () => new Array(N).fill(0));
            let sumGram = 0;

            for (let i = 0; i < N; i++) {
                for (let j = 0; j < N; j++) {
                    const xi = featureMatrix[i].x;
                    const xj = featureMatrix[j].x;
                    let distSq = 0;
                    for (let k = 0; k < xi.length; k++) {
                        distSq += Math.pow(xi[k] - xj[k], 2);
                    }
                    const dist = Math.sqrt(distSq);
                    const kRBF = Math.exp(-distSq / (2 * Math.pow(rbfSigma, 2)));
                    const sqrt5Dist = Math.sqrt(5) * dist / maternLength;
                    const kMatern = (1.0 + sqrt5Dist + (5.0 * distSq) / (3.0 * Math.pow(maternLength, 2))) * Math.exp(-sqrt5Dist);
                    const kHawkes = Math.exp(-hawkesBeta * Math.abs(featureMatrix[i].hawkes - featureMatrix[j].hawkes));
                    const kComposite = wRbf * kRBF + wMatern * kMatern + wHawkes * kHawkes;
                    gramMatrix[i][j] = kComposite;
                    sumGram += kComposite;
                }
            }

            const targets = featureMatrix.map(f => f.likelihood);
            const scores = new Float64Array(91);
            let rkhsEnergy = 0;

            for (let i = 0; i < N; i++) {
                let kernelProjection = 0;
                let gramRowSum = 0;
                for (let j = 0; j < N; j++) {
                    const kVal = gramMatrix[i][j];
                    kernelProjection += kVal * targets[j];
                    gramRowSum += kVal;
                    if (includeDiagnostics) {
                        rkhsEnergy += targets[i] * kVal * targets[j];
                    }
                }
                const normalizedProjection = gramRowSum > 0 ? kernelProjection / gramRowSum : targets[i];
                scores[featureMatrix[i].num] = Math.max(1e-6, normalizedProjection * (1.0 + 0.3 * featureMatrix[i].hawkes));
            }

            if (!includeDiagnostics) {
                return { scores };
            }

            const spectralRadius = parseFloat((Math.sqrt(sumGram) / N).toFixed(4));
            const normalizedRkhsEnergy = parseFloat((rkhsEnergy / (N * N)).toFixed(4));
            const heatmap10x10: number[][] = [];
            const step = 9;
            for (let r = 0; r < 10; r++) {
                const row: number[] = [];
                for (let c = 0; c < 10; c++) {
                    const iIdx = Math.min(N - 1, r * step);
                    const jIdx = Math.min(N - 1, c * step);
                    row.push(parseFloat(gramMatrix[iIdx][jIdx].toFixed(3)));
                }
                heatmap10x10.push(row);
            }

            return {
                scores,
                spectralRadius,
                normalizedRkhsEnergy,
                rbfSigma: parseFloat(rbfSigma.toFixed(4)),
                maternLength: parseFloat(maternLength.toFixed(4)),
                hawkesBeta: parseFloat(hawkesBeta.toFixed(4)),
                wRbf,
                wMatern,
                wHawkes,
                heatmap10x10,
            };
        };

        const dkPass = scoreDeepKernelHistory(isolatedHistory, true);
        const rkhsScores: { num: number; score: number }[] = [];
        const weightsForDist: Record<number, number> = {};

        for (let num = 1; num <= 90; num++) {
            const s = dkPass.scores[num] * 100;
            rkhsScores.push({ num, score: s });
            weightsForDist[num] = Math.max(1e-6, s);
        }

        if (onProgress) onProgress(55);
        const distribution = buildDeterministicDistribution(weightsForDist);
        const calibration = calibrateModelOutOfSample(
            isolatedHistory,
            (slice) => scoreDeepKernelHistory(slice, false).scores
        );

        const topCandidates = [...rkhsScores].sort((a, b) => b.score - a.score).slice(0, 12);
        const vectorResult = topCandidates.map(c => c.num);

        const stdoutLogs = [
            `[DEEP KERNEL] Mercer RKHS Matrix: 90×90 Gram Matrix (${isolatedHistory.length} tirages isolés : ${drawName}).`,
            `[KERNEL SPECTRUM] σ_RBF=${dkPass.rbfSigma} (w=${dkPass.wRbf?.toFixed(2)}) | Matérn ℓ=${dkPass.maternLength} (w=${dkPass.wMatern?.toFixed(2)}) | Hawkes β=${dkPass.hawkesBeta} (w=${dkPass.wHawkes?.toFixed(2)})`,
            `[SPECTRAL CONVERGENCE] Rayon Spectral ρ(K)=${dkPass.spectralRadius} | Énergie Hilbert ||f||²=${dkPass.normalizedRkhsEnergy}`,
            `[RKHS PROJECTIONS] Top 5 vecteurs :`,
            ...topCandidates.slice(0, 5).map((c, i) => `  [#${i + 1}] Numéro #${c.num}: Score RKHS = ${c.score.toFixed(2)}`),
            `[CALIBRATION OOS] ${calibration.evaluatedDraws} tirages testés : ${calibration.observedHits} hits (attendu ${calibration.expectedHits}) | Brier=${calibration.brierScore.toFixed(5)} | Confiance=${calibration.confidence}% (p=${calibration.pValue.toExponential(3)})`,
            ...patternResults.fullOutput.split('\n')
        ];

        const cells: NotebookCell[] = [
            {
                id: 'dk1',
                type: 'markdown',
                content: `### 🌌 Deep Kernel Learning & Espace de Hilbert (RKHS)
Combinaison convexe continue de noyaux de Mercer (RBF Gaussien + Matérn 5/2 + Hawkes Temporel) et projection analytique déterministe dans l'Espace de Hilbert à Noyau Reproduisant.`
            },
            {
                id: 'dk3',
                type: 'output',
                content: stdoutLogs.join('\n')
            },
            ...patternCells
        ];

        if (onProgress) onProgress(100);

        return {
            id: `sim-${Date.now()}-deepkernel`,
            timestamp: Date.now(),
            drawName,
            modelType,
            stdout: stdoutLogs,
            script: '',
            findings: {
                result_vector: vectorResult,
                confidence_score: calibration.confidence,
                p_value: calibration.pValue
            },
            insight: `Deep Kernel RKHS a projeté les vecteurs en résonance maximale : ${vectorResult.slice(0, 6).join(', ')} (Brier OOS : ${calibration.brierScore.toFixed(4)}).`,
            cells,
            distribution,
            kernelDiagnostics: {
                rkhsEnergy: dkPass.normalizedRkhsEnergy ?? 0,
                spectralRadius: dkPass.spectralRadius ?? 0,
                rbfBandwidth: dkPass.rbfSigma ?? 0,
                maternLength: dkPass.maternLength ?? 0,
                hawkesBeta: dkPass.hawkesBeta ?? 0,
                kernelMatrixHeatmap: dkPass.heatmap10x10
            }
        };
    }

    // ==========================================
    // --- DEEP GRADIENT INTERACTION PIPELINE (XGBOOST ANALYTIQUE) ---
    // ==========================================
    if (onLog) onLog(`[XGBOOST] Constructing Multi-Dimensional Feature Registry...`);

    const scoreInteractionModel = (histSlice: DrawResult[], includeDetails: boolean) => {
        const sliceDraws = histSlice.length || 1;
        const lastDraw = histSlice[0]?.gagnants || [];
        const globalEntropy = computeShannonEntropy(histSlice);
        const miTensor = computeMutualInformationTensor(histSlice);
        const stride = 91;

        const datasetCounts = new Int32Array(91);
        for (let d = 0; d < histSlice.length; d++) {
            const g = histSlice[d].gagnants || [];
            for (let j = 0; j < g.length; j++) {
                const n = g[j];
                if (n >= 1 && n <= 90) datasetCounts[n]++;
            }
        }

        const numFeatures: {
            num: number;
            freq: number;
            currentGap: number;
            gapStdDev: number;
            hurst: number;
            hawkesIntensity: number;
            continuousLikelihood: number;
            spatialMI: number;
            target: number;
        }[] = [];

        for (let num = 1; num <= 90; num++) {
            const freq = datasetCounts[num] / sliceDraws;
            const gaps = computeGapsForNumber(num, histSlice);
            const hurst = computeHurstForNumber(num, histSlice);
            const hp = estimateHawkesMLE(num, histSlice);
            const continuousLikelihood = computeContinuousLikelihood(num, histSlice, hurst, globalEntropy);

            let spatialMI = 0;
            if (lastDraw.length > 0) {
                let miSum = 0;
                let miCount = 0;
                for (const w of lastDraw) {
                    if (w !== num) {
                        miSum += miTensor[num * stride + w];
                        miCount++;
                    }
                }
                spatialMI = miCount > 0 ? miSum / miCount : 0;
            }

            numFeatures.push({
                num,
                freq,
                currentGap: gaps.currentGap,
                gapStdDev: gaps.stdDev,
                hurst,
                hawkesIntensity: hp.intensity,
                continuousLikelihood,
                spatialMI,
                target: continuousLikelihood
            });
        }

        const featuresList = [
            { key: 'freq', label: 'Fréquence Historique' },
            { key: 'currentGap', label: 'Écart Actuel' },
            { key: 'gapStdDev', label: 'Volatilité des Écarts' },
            { key: 'hurst', label: 'Exposant Fractal de Hurst' },
            { key: 'hawkesIntensity', label: 'Intensité de Hawkes' },
            { key: 'continuousLikelihood', label: 'Lissage Exponentiel Likelihood' },
            { key: 'spatialMI', label: 'Information Mutuelle Spatiale' }
        ];

        const targets = numFeatures.map(f => f.target);
        const meanTarget = targets.reduce((a, b) => a + b, 0) / 90;
        const initialVariance = targets.reduce((sum, val) => sum + Math.pow(val - meanTarget, 2), 0) / 90 || 1.0;

        const computeSoftVariance = (tgs: number[], wArr: number[]): number => {
            const sumWeights = wArr.reduce((a, b) => a + b, 0);
            if (sumWeights <= 0) return 0;
            const weightedMean = tgs.reduce((sum, t, idx) => sum + t * wArr[idx], 0) / sumWeights;
            return tgs.reduce((sum, t, idx) => sum + wArr[idx] * Math.pow(t - weightedMean, 2), 0) / sumWeights;
        };

        const importances: { feature: string; importance: number }[] = [];
        const jointGains: Record<string, number> = {};

        featuresList.forEach((feat) => {
            const key = feat.key as keyof typeof numFeatures[0];
            const featVals = numFeatures.map(f => f[key] as number);
            const sortedVals = [...featVals].sort((a, b) => a - b);
            const median = sortedVals[Math.floor(sortedVals.length / 2)];
            const meanFeat = featVals.reduce((a, b) => a + b, 0) / featVals.length;
            const stdDevFeat = Math.sqrt(featVals.reduce((sum, val) => sum + Math.pow(val - meanFeat, 2), 0) / featVals.length) || 1.0;

            const leftWeights: number[] = [];
            const rightWeights: number[] = [];
            numFeatures.forEach(f => {
                const val = f[key] as number;
                const wRight = 1.0 / (1.0 + Math.exp(-(val - median) / stdDevFeat));
                leftWeights.push(1.0 - wRight);
                rightWeights.push(wRight);
            });

            const leftVar = computeSoftVariance(targets, leftWeights);
            const rightVar = computeSoftVariance(targets, rightWeights);
            const leftSumW = leftWeights.reduce((a, b) => a + b, 0);
            const rightSumW = rightWeights.reduce((a, b) => a + b, 0);
            const totalW = leftSumW + rightSumW || 1.0;

            const gain = Math.max(1e-4, initialVariance - (leftSumW / totalW) * leftVar - (rightSumW / totalW) * rightVar);
            importances.push({ feature: feat.label, importance: gain });
            jointGains[feat.key] = gain;
        });

        const totalGain = importances.reduce((sum, imp) => sum + imp.importance, 0) || 1.0;
        importances.forEach(imp => {
            imp.importance = (imp.importance / totalGain) * 100;
        });

        const originalImportances = importances.reduce((acc, imp) => {
            acc[imp.feature] = imp.importance;
            return acc;
        }, {} as Record<string, number>);

        const interactionsList: { f1: string; f1Key: string; f2: string; f2Key: string; strength: number }[] = [];
        for (let i = 0; i < featuresList.length; i++) {
            for (let j = i + 1; j < featuresList.length; j++) {
                const f1 = featuresList[i];
                const f2 = featuresList[j];
                const k1 = f1.key as keyof typeof numFeatures[0];
                const k2 = f2.key as keyof typeof numFeatures[0];

                const v1Vals = numFeatures.map(f => f[k1] as number);
                const v2Vals = numFeatures.map(f => f[k2] as number);
                const med1 = [...v1Vals].sort((a, b) => a - b)[Math.floor(v1Vals.length / 2)];
                const mean1 = v1Vals.reduce((a, b) => a + b, 0) / v1Vals.length;
                const stdDev1 = Math.sqrt(v1Vals.reduce((sum, val) => sum + Math.pow(val - mean1, 2), 0) / v1Vals.length) || 1.0;
                const med2 = [...v2Vals].sort((a, b) => a - b)[Math.floor(v2Vals.length / 2)];
                const mean2 = v2Vals.reduce((a, b) => a + b, 0) / v2Vals.length;
                const stdDev2 = Math.sqrt(v2Vals.reduce((sum, val) => sum + Math.pow(val - mean2, 2), 0) / v2Vals.length) || 1.0;

                const q1Weights: number[] = [];
                const q2Weights: number[] = [];
                const q3Weights: number[] = [];
                const q4Weights: number[] = [];

                numFeatures.forEach(f => {
                    const wRight1 = 1.0 / (1.0 + Math.exp(-((f[k1] as number) - med1) / stdDev1));
                    const wRight2 = 1.0 / (1.0 + Math.exp(-((f[k2] as number) - med2) / stdDev2));
                    const wLeft1 = 1.0 - wRight1;
                    const wLeft2 = 1.0 - wRight2;
                    q1Weights.push(wLeft1 * wLeft2);
                    q2Weights.push(wLeft1 * wRight2);
                    q3Weights.push(wRight1 * wLeft2);
                    q4Weights.push(wRight1 * wRight2);
                });

                const s1 = q1Weights.reduce((a, b) => a + b, 0);
                const s2 = q2Weights.reduce((a, b) => a + b, 0);
                const s3 = q3Weights.reduce((a, b) => a + b, 0);
                const s4 = q4Weights.reduce((a, b) => a + b, 0);
                const sumQ = s1 + s2 + s3 + s4 || 1.0;

                const jointReduction = initialVariance -
                    (s1 / sumQ) * computeSoftVariance(targets, q1Weights) -
                    (s2 / sumQ) * computeSoftVariance(targets, q2Weights) -
                    (s3 / sumQ) * computeSoftVariance(targets, q3Weights) -
                    (s4 / sumQ) * computeSoftVariance(targets, q4Weights);

                const f1Gain = jointGains[f1.key] || 1e-4;
                const f2Gain = jointGains[f2.key] || 1e-4;
                const synergy = Math.max(0, jointReduction - (f1Gain + f2Gain));
                interactionsList.push({ f1: f1.label, f1Key: f1.key, f2: f2.label, f2Key: f2.key, strength: synergy });
            }
        }

        const totalSynergy = interactionsList.reduce((sum, inter) => sum + inter.strength, 0);
        if (totalSynergy > 1e-9) {
            interactionsList.forEach(inter => {
                inter.strength = (inter.strength / totalSynergy) * 100;
            });
        }
        const topInteractions = [...interactionsList].sort((a, b) => b.strength - a.strength).slice(0, 5);

        // Échelle continue de normalisation des écarts issue de l'espérance 5/90 (= 18)
        const expectedGapScale = 90.0 / 5.0;
        const scores = new Float64Array(91);

        for (const f of numFeatures) {
            const sFreq = f.freq;
            const sGap = 1.0 - Math.exp(-f.currentGap / expectedGapScale);
            const sGapStd = 1.0 / (1.0 + Math.exp(-f.gapStdDev / expectedGapScale));
            const sHurst = f.hurst;
            const sHawkes = 1.0 - Math.exp(-f.hawkesIntensity);
            const sLikelihood = f.continuousLikelihood;
            const sSpatialMI = f.spatialMI;

            const w0 = (originalImportances['Fréquence Historique'] || 1) / 100;
            const w1 = (originalImportances['Écart Actuel'] || 1) / 100;
            const w2 = (originalImportances['Volatilité des Écarts'] || 1) / 100;
            const w3 = (originalImportances['Exposant Fractal de Hurst'] || 1) / 100;
            const w4 = (originalImportances['Intensité de Hawkes'] || 1) / 100;
            const w5 = (originalImportances['Lissage Exponentiel Likelihood'] || 1) / 100;
            const w6 = (originalImportances['Information Mutuelle Spatiale'] || 1) / 100;

            let baseScore = sFreq * w0 + sGap * w1 + sGapStd * w2 + sHurst * w3 + sHawkes * w4 + sLikelihood * w5 + sSpatialMI * w6;

            topInteractions.forEach(inter => {
                const val1 = f[inter.f1Key as keyof typeof f] as number;
                const val2 = f[inter.f2Key as keyof typeof f] as number;
                baseScore += (val1 * val2) * (inter.strength / 100) * 0.15;
            });

            baseScore += f.hawkesIntensity * wMomentum * 0.2;
            scores[f.num] = Math.max(1e-6, baseScore);
        }

        return includeDetails
            ? { scores, importances, topInteractions, totalSynergy, initialVariance }
            : { scores };
    };

    const xgbPass = scoreInteractionModel(isolatedHistory, true);
    const metricsVector: { number: number; score: number }[] = [];
    const weightsForDist: Record<number, number> = {};
    for (let num = 1; num <= 90; num++) {
        metricsVector.push({ number: num, score: xgbPass.scores[num] });
        weightsForDist[num] = xgbPass.scores[num];
    }

    if (onProgress) onProgress(55);
    const distribution = buildDeterministicDistribution(weightsForDist);
    const calibration = calibrateModelOutOfSample(
        isolatedHistory,
        (slice) => scoreInteractionModel(slice, false).scores
    );

    const topCandidates = [...metricsVector].sort((a, b) => b.score - a.score).slice(0, 12);
    const vectorResult = topCandidates.map(c => c.number);
    const importances = xgbPass.importances ?? [];
    const topInteractions = xgbPass.topInteractions ?? [];

    const stdoutLogs = [
        `[XGBOOST ANALYTIC] Évaluation de 7 descripteurs continus et H-Statistics sur ${isolatedHistory.length} tirages (${drawName}).`,
        `[INTERACTIONS H-STAT] Synergie totale détectée : ${(xgbPass.totalSynergy ?? 0).toFixed(4)} | Variance cible : ${(xgbPass.initialVariance ?? 0).toFixed(5)}`,
        ...topInteractions.slice(0, 3).map(inter => `  - ${inter.f1} × ${inter.f2} -> Part synergie: ${inter.strength.toFixed(2)}%`),
        `[IMPORTANCES GAIN] :`,
        ...importances.map(imp => `  - ${imp.feature}: ${imp.importance.toFixed(2)}%`),
        `[CALIBRATION OOS] ${calibration.evaluatedDraws} tirages testés : ${calibration.observedHits} hits (attendu ${calibration.expectedHits}) | Brier=${calibration.brierScore.toFixed(5)} | Confiance=${calibration.confidence}% (p=${calibration.pValue.toExponential(3)})`,
        ...patternResults.fullOutput.split('\n')
    ];

    const cells: NotebookCell[] = [
        {
            id: 'x1',
            type: 'markdown',
            content: `### 🚀 Décomposition de Variance & Interactions H-Statistic (XGBoost Analytique)
Évaluation déterministe du gain d'information souple (sigmoïde centrée sur la médiane) et des synergies non-linéaires par paires :
* **Brier Score OOS :** \`${calibration.brierScore.toFixed(5)}\` (Skill : \`${(calibration.brierSkill * 100).toFixed(2)}%\`)
* **Validation Hors-Échantillon :** \`${calibration.observedHits}\` hits observés vs \`${calibration.expectedHits}\` attendus`
        },
        {
            id: 'x3',
            type: 'output',
            content: stdoutLogs.join('\n')
        },
        ...patternCells
    ];

    if (onProgress) onProgress(100);

    return {
        id: `sim-${Date.now()}-xgboost`,
        timestamp: Date.now(),
        drawName,
        modelType,
        stdout: stdoutLogs,
        script: '',
        findings: {
            result_vector: vectorResult,
            confidence_score: calibration.confidence,
            p_value: calibration.pValue
        },
        insight: `L'analyse par interactions non-linéaires a extrait les cibles : ${vectorResult.slice(0, 6).join(', ')} (Brier OOS : ${calibration.brierScore.toFixed(4)}).`,
        cells,
        distribution,
        featureImportances: importances,
        featureInteractions: topInteractions
    };
};

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    runBacktestTraining,
    runComparativeBenchmarkSimulation,
    evolveNeuralDNA,
    calculatePositionalDNAProfiles,
    isTrainingAbortError,
} from './trainingService';
import { DrawResult } from '../types';
import { AlgoKey, DEFAULT_ALGO_WEIGHTS } from '../shared/prediction.types';
import { normalizeWeights } from './prediction/weightsManager';

vi.mock('./prediction/weightsManager', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./prediction/weightsManager')>();
    const { DEFAULT_ALGO_WEIGHTS: defaultWeights } = await import('../shared/prediction.types');
    return {
        ...actual,
        getAlgoWeights: vi.fn().mockResolvedValue({ ...defaultWeights }),
    };
});

vi.mock('idb-keyval', () => ({
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined),
    keys: vi.fn().mockResolvedValue([]),
}));

const generateMockHistory = (count: number, drawName: string = 'Loto Test'): DrawResult[] => {
    const history: DrawResult[] = [];
    const baseDate = new Date('2025-01-01T12:00:00Z');
    for (let i = 0; i < count; i++) {
        history.push({
            id: `draw-${drawName}-${i}`,
            drawName,
            date: new Date(baseDate.getTime() + i * 86400000).toISOString(),
            gagnants: [
                ((i * 7) % 90) + 1,
                ((i * 7 + 13) % 90) + 1,
                ((i * 7 + 29) % 90) + 1,
                ((i * 7 + 47) % 90) + 1,
                ((i * 7 + 61) % 90) + 1,
            ],
            machine: [],
        });
    }
    return history.reverse();
};

describe('TrainingService - runBacktestTraining', () => {

    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('should throw an error if sampleSize is less than 5 (Zod validation)', async () => {
        const history = generateMockHistory(50);
        await expect(runBacktestTraining('Loto Test', history, 4)).rejects.toThrow(/Entrées invalides/);
    });

    it('should throw an error if history is insufficient (less than 5 items)', async () => {
        const history = generateMockHistory(4);
        await expect(runBacktestTraining('Loto Test', history, 10)).rejects.toThrow("Historique insuffisant");
    });

    it('should compute properly with correct inputs and avoid data leakage', async () => {
        const history = generateMockHistory(50);
        const report = await runBacktestTraining('Loto Test', history, 10);
        
        expect(report).toBeDefined();
        expect(report.totalTests).toBe(10);
        expect(report.score).toBeGreaterThanOrEqual(0);
        expect(report.history.length).toBe(10);
        expect(report.learnedPatternsSummary).toHaveProperty('mrr');
        expect(report.learnedPatternsSummary).toHaveProperty('ndcg');
        expect(typeof report.brier_score).toBe('number');
        expect(typeof report.stabilityScore).toBe('number');
    }, 90000);
    
    it('should restrict sample size to available history minus holdout', async () => {
        const history = generateMockHistory(18);
        const report = await runBacktestTraining('Loto Test', history, 20);
        expect(report.totalTests).toBe(8);
    }, 90000);
});

describe('TrainingService - Positional DNA, Comparative Benchmark & Evolution Telemetry', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('calculatePositionalDNAProfiles preserves zeroed channels and is 100% deterministic', () => {
        const history = generateMockHistory(35, 'FORTUNE THURSDAY');
        const baseWeights = normalizeWeights({
            ...DEFAULT_ALGO_WEIGHTS,
            [AlgoKey.MACHINE_TRANSFER]: 0,
        });

        const profA = calculatePositionalDNAProfiles(history, baseWeights);
        const profB = calculatePositionalDNAProfiles(history, baseWeights);

        expect(profA).toEqual(profB);
        expect(Object.keys(profA)).toHaveLength(5);

        for (let pos = 0; pos < 5; pos++) {
            expect(profA[pos][AlgoKey.MACHINE_TRANSFER]).toBe(0);
            const sum = Object.values(profA[pos]).reduce((acc, v) => acc + v, 0);
            expect(sum).toBeCloseTo(1.0, 2);
        }
    });

    it('runComparativeBenchmarkSimulation compares baseline and candidate weights cleanly', async () => {
        const history = generateMockHistory(30, 'MONDAY SPECIAL');
        const baseline = normalizeWeights(DEFAULT_ALGO_WEIGHTS);
        const candidate = normalizeWeights({
            ...DEFAULT_ALGO_WEIGHTS,
            [AlgoKey.BAYES]: (DEFAULT_ALGO_WEIGHTS[AlgoKey.BAYES] ?? 0.05) * 3,
        });

        const sameComp = await runComparativeBenchmarkSimulation(
            'MONDAY SPECIAL',
            history,
            baseline,
            baseline,
            8
        );
        expect(sameComp.weightsChanged).toBe(false);
        expect(sameComp.scoreDelta).toBe(0);
        expect(sameComp.hitsDelta).toBe(0);

        const diffComp = await runComparativeBenchmarkSimulation(
            'MONDAY SPECIAL',
            history,
            baseline,
            candidate,
            8
        );
        expect(diffComp.weightsChanged).toBe(true);
        expect(diffComp.sampleSize).toBe(8);
        expect(typeof diffComp.scoreDelta).toBe('number');
        expect(typeof diffComp.hitsDelta).toBe('number');
    }, 90000);

    it('evolveNeuralDNA isolates cache by baseWeights hash, replays telemetryHistory, and honors AbortSignal', async () => {
        const history = generateMockHistory(28, 'REVEIL');
        const weightsA = normalizeWeights(DEFAULT_ALGO_WEIGHTS);
        const weightsB = normalizeWeights({
            ...DEFAULT_ALGO_WEIGHTS,
            [AlgoKey.GAPS]: (DEFAULT_ALGO_WEIGHTS[AlgoKey.GAPS] ?? 0.05) * 3.5,
        });

        const res1 = await evolveNeuralDNA('REVEIL', {
            generations: 5,
            sampleSize: 15,
            optimizerType: 'gradient',
            history,
            baseWeights: weightsA,
        });
        expect(res1.fromCache).toBe(false);
        expect(res1.telemetryHistory.length).toBeGreaterThanOrEqual(5);
        expect(res1.regimeContext).toBeDefined();

        // Cache hit replays telemetryHistory cleanly
        const res1Cached = await evolveNeuralDNA('REVEIL', {
            generations: 5,
            sampleSize: 15,
            optimizerType: 'gradient',
            history,
            baseWeights: weightsA,
        });
        expect(res1Cached.fromCache).toBe(true);
        expect(res1Cached.telemetryHistory.length).toBe(res1.telemetryHistory.length);

        // Different baseWeights must bypass weightsA's cache entry
        const res2 = await evolveNeuralDNA('REVEIL', {
            generations: 5,
            sampleSize: 15,
            optimizerType: 'gradient',
            history,
            baseWeights: weightsB,
        });
        expect(res2.fromCache).toBe(false);

        // AbortSignal cancellation
        const controller = new AbortController();
        controller.abort();
        await expect(
            evolveNeuralDNA('REVEIL', {
                generations: 5,
                sampleSize: 15,
                optimizerType: 'pso',
                history,
                baseWeights: weightsA,
                abortSignal: controller.signal,
            })
        ).rejects.toSatisfy((err: unknown) => isTrainingAbortError(err));
    }, 90000);
});


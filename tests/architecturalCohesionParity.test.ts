import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

// Mock `supabase` Deno import alias before importing handlePredictElite
vi.mock('supabase', () => ({
  createClient: vi.fn(() => ({
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        eq: vi.fn(() => ({
          maybeSingle: vi.fn(async () => ({ data: null, error: null })),
          single: vi.fn(async () => ({ data: null, error: null })),
        })),
      })),
    })),
  })),
}));

import { AlgoKey } from '../src/shared/prediction.types';
import {
  CANONICAL_GENE_REGISTRY,
  CANONICAL_GENE_LABELS,
} from '../src/shared/geneRegistry';
import { LABELS_MAP } from '../src/hooks/useAlgorithmSync';
import {
  reconstructDeterministicGeneScores as reconstructClientGeneScores,
} from '../src/shared/forensicLearningCore';
import {
  CANONICAL_GENE_KEYS,
  canonicalizeGeneWeights,
  isDrawWithoutMachineCanonical,
  reconstructDeterministicGeneScores as reconstructEdgeGeneScores,
} from '../supabase/functions/_shared/forensic-learning-engine.ts';
import {
  INTER_DRAW_NETWORKS,
  getDrawNetworkId,
  resolveInterDrawNetworkKey,
  resolveCanonicalOfficialDrawName,
  normalizeDrawName,
} from '../src/config/networks';
import {
  HEBDOMADAIRE_DRAW_NAMES,
  QUOTIDIEN_DRAW_NAMES,
  getOfficialDrawNetworkId,
} from '../supabase/functions/_shared/lotobonheur-parser.ts';
import { computeInterDrawCouplingHpc } from '../src/services/wasm/interDrawPhysicsBridge';
import { buildFrozenBallGeneSnapshot } from '../src/services/prediction/snapshotFreezeService';
import { savePredictionSnapshot, savePredictionToHistory } from '../src/services/predictionHistoryService';
import {
  ALGO_DISPLAY_NAMES,
  applyRemoteModelWeightsSnapshot,
  getAlgoWeights,
  getCalibratedHyperparameters,
} from '../src/services/prediction/weightsManager';
import { registerWeightSyncHandler } from '../src/services/prediction/weightSyncBridge';
import { runNative25GenePredictionHpc } from '../src/services/wasm/nativeInferenceBridge';
import { authService } from '../src/services/authService';
import type { DrawResult, Prediction } from '../src/types';

function makeDeterministicHistory(drawName: string, count = 20, includeMachine = true): DrawResult[] {
  const draws: DrawResult[] = [];
  for (let i = 0; i < count; i++) {
    const day = String(1 + (i % 28)).padStart(2, '0');
    const month = String(1 + (Math.floor(i / 28) % 10)).padStart(2, '0');
    const base = (i * 13 + 3) % 90;
    const gagnants = Array.from({ length: 5 }, (_, k) => ((base + k * 11) % 90) + 1);
    const macBase = (i * 17 + 7) % 90;
    const machine = includeMachine
      ? Array.from({ length: 5 }, (_, k) => ((macBase + k * 9) % 90) + 1)
      : undefined;
    draws.push({
      id: `draw-${drawName}-${i}`,
      drawName,
      date: `${day}/${month}/2026`,
      gagnants,
      ...(machine ? { machine } : {}),
    });
  }
  return draws;
}

describe('Cohésion Architecturale & Parité Inter-Modules (v12.4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('garantit la parité 1:1 ordonnée des 25 gènes entre AlgoKey et CANONICAL_GENE_KEYS + zéro machine sur Fortune Thursday', async () => {
    const frontendGenes = Object.values(AlgoKey);
    expect(frontendGenes).toHaveLength(25);
    expect(CANONICAL_GENE_KEYS).toHaveLength(25);
    expect(Array.from(CANONICAL_GENE_KEYS)).toEqual(frontendGenes);

    expect(isDrawWithoutMachineCanonical('Fortune Thursday')).toBe(true);
    expect(isDrawWithoutMachineCanonical('Fortune')).toBe(false);

    const ftWeights = canonicalizeGeneWeights(
      { machine_transfer: 0.4, frequency: 0.3, gap: 0.3 },
      { drawName: 'Fortune Thursday' }
    );
    expect(ftWeights.machine_transfer).toBe(0);
    const sumFt = Object.values(ftWeights).reduce((s, v) => s + v, 0);
    expect(sumFt).toBeCloseTo(1.0, 5);

    const fortuneWeights = canonicalizeGeneWeights(
      { machine_transfer: 0.15, frequency: 0.5, gap: 0.35 },
      { drawName: 'Fortune', history: [{ machine: [1, 2, 3, 4, 5] }] }
    );
    expect(fortuneWeights.machine_transfer).toBeGreaterThan(0);

    const sparsePrediction: Prediction = {
      drawName: 'Fortune Thursday',
      suggestedNumbers: [5, 14, 28, 42, 77],
      candidates: [5, 14, 28, 42, 77, 8, 19, 33, 61, 88],
      confidence: 65,
      analysis: 'test',
      timestamp: Date.UTC(2026, 11, 10, 12, 0, 0),
      breakdown: {
        5: { machine_transfer: 90, gaps: 50, wavelet: 40, frequency: 60 },
      } as unknown as Prediction['breakdown'],
    };
    const frozen = await buildFrozenBallGeneSnapshot({
      drawName: 'Fortune Thursday',
      prediction: sparsePrediction,
      hasMachineHistory: false,
      targetDateIso: '2026-12-10',
    });
    expect(frozen.gene_keys).not.toContain('machine_transfer');
    expect(frozen.decision_dna.machine_transfer).toBe(0);
    expect(frozen.gene_keys).toContain('gap');
    expect(frozen.gene_keys).toContain('inter_monthly_resonance');
  });

  it('garantit la parité 1:1 des 2 réseaux fermés (6 hebdomadaire + 22 quotidien = 28 tirages) et l’isolation des inconnus', () => {
    const feHebdo = INTER_DRAW_NETWORKS.hebdomadaire.drawNames.map(normalizeDrawName);
    const edgeHebdo = HEBDOMADAIRE_DRAW_NAMES.map(normalizeDrawName);
    expect(feHebdo).toHaveLength(6);
    expect(edgeHebdo).toEqual(feHebdo);

    const feQuotidien = INTER_DRAW_NETWORKS.quotidien.drawNames.map(normalizeDrawName);
    const edgeQuotidien = QUOTIDIEN_DRAW_NAMES.map(normalizeDrawName);
    expect(feQuotidien).toHaveLength(22);
    expect(new Set(edgeQuotidien)).toEqual(new Set(feQuotidien));

    expect(getDrawNetworkId('Espoir')).toBe('quotidien');
    expect(getOfficialDrawNetworkId('ESPOIR')).toBe('quotidien');
    expect(getDrawNetworkId('National')).toBe('hebdomadaire');
    expect(getOfficialDrawNetworkId('NATIONAL')).toBe('hebdomadaire');
    expect(getDrawNetworkId('Fortune')).toBe('quotidien');
    expect(getDrawNetworkId('Fortune Thursday')).toBe('hebdomadaire');

    // Aucun fallback silencieux pour un tirage inconnu
    expect(getDrawNetworkId('TIRAGE_INCONNU_XYZ')).toBeNull();
    expect(getOfficialDrawNetworkId('TIRAGE_INCONNU_XYZ')).toBeNull();
    expect(resolveInterDrawNetworkKey('TIRAGE_INCONNU_XYZ')).toBe('isolated');
    expect(computeInterDrawCouplingHpc('TIRAGE_INCONNU_XYZ', 'National')).toBe(0);
    expect(computeInterDrawCouplingHpc('National', 'Espoir')).toBe(0);
  });

  it('bannit toute requête active sur algo_weights et maintient la parité complète du schéma SQL', () => {
    const handlerFiles = [
      'supabase/functions/nexus-api/handlers/self-learn.ts',
      'supabase/functions/nexus-api/handlers/optimize-weights.ts',
      'supabase/functions/nexus-api/handlers/analyze-drift.ts',
      'supabase/functions/nexus-api/handlers/process-rlhf.ts',
      'src/components/admin/DatabaseControl.tsx',
    ];
    for (const relPath of handlerFiles) {
      const content = readFileSync(resolve(process.cwd(), relPath), 'utf-8');
      expect(content).not.toMatch(/\.from\(\s*['"]algo_weights['"]\s*\)/);
    }

    const schemaSql = readFileSync(resolve(process.cwd(), 'supabase/schema.sql'), 'utf-8');
    const dbSchemaTs = readFileSync(resolve(process.cwd(), 'src/services/databaseSchema.ts'), 'utf-8');
    const latestMigration = readFileSync(
      resolve(process.cwd(), 'supabase/migrations/20261211000000_realtime_weights_and_schema_cohesion.sql'),
      'utf-8'
    );

    const requiredTokens = [
      'ALTER PUBLICATION supabase_realtime ADD TABLE public.model_weights_config',
      'ALTER PUBLICATION supabase_realtime ADD TABLE public.draw_cancellations',
      'ALTER PUBLICATION supabase_realtime ADD TABLE public.gene_autopsy_metrics',
      'ALTER PUBLICATION supabase_realtime ADD TABLE public.draw_regimes',
      'public.draw_regimes',
      'public.sync_logs',
      'public.global_learning_draw_log',
      'is_global_learning_applied',
      'gene_scores_source',
      'telemetry_gaps',
      'log_loss',
      'calibration_ece',
      'Admin Write Weights Config',
    ];
    for (const token of requiredTokens) {
      expect(schemaSql).toContain(token);
      expect(dbSchemaTs).toContain(token);
    }
    expect(latestMigration).toContain('ALTER PUBLICATION supabase_realtime ADD TABLE public.model_weights_config');
    expect(latestMigration).toContain('ALTER PUBLICATION supabase_realtime ADD TABLE public.draw_cancellations');
    expect(latestMigration).toContain('ALTER PUBLICATION supabase_realtime ADD TABLE public.gene_autopsy_metrics');
    expect(latestMigration).toContain('ALTER PUBLICATION supabase_realtime ADD TABLE public.draw_regimes');
    expect(latestMigration).toContain('CREATE TABLE IF NOT EXISTS public.draw_regimes');

    const realtimeSyncTs = readFileSync(resolve(process.cwd(), 'src/hooks/useRealtimeSync.ts'), 'utf-8');
    expect(realtimeSyncTs).toContain("table: 'gene_autopsy_metrics'");
    expect(realtimeSyncTs).toContain("table: 'draw_regimes'");
    expect(realtimeSyncTs).toContain("table: 'post_mortem_reviews'");
    expect(realtimeSyncTs).toContain('FORENSIC_AUTOPSY_UPDATED');
    expect(realtimeSyncTs).toContain('DRAW_REGIMES_UPDATED');
  });

  it('ferme la boucle Realtime model_weights_config sans boucle d’écho et canonicalise les clés', async () => {
    const received: Array<{ drawName: string; origin?: string; frequency: number }> = [];
    const unsubscribe = registerWeightSyncHandler((payload) => {
      received.push({
        drawName: payload.drawName,
        origin: payload.origin,
        frequency: payload.appliedWeights[AlgoKey.FREQUENCY],
      });
    });

    try {
      const applied = await applyRemoteModelWeightsSnapshot(
        'tirage réveil',
        { frequency: 0.42, gap: 0.28, markov: 0.3 },
        '2026-12-11T10:00:00.000Z'
      );
      expect(applied).not.toBeNull();
      expect(received).toHaveLength(1);
      expect(received[0].drawName).toBe('Reveil');
      expect(received[0].origin).toBe('REALTIME_SYNC');

      const cached = await getAlgoWeights('Reveil');
      expect(cached[AlgoKey.FREQUENCY]).toBeGreaterThan(0);

      // Zero Machine sur Fortune Thursday même si reçu dans un payload distant
      const ftApplied = await applyRemoteModelWeightsSnapshot(
        'FORTUNE THURSDAY',
        { machine_transfer: 0.6, frequency: 0.4 },
        '2026-12-11T10:05:00.000Z'
      );
      expect(ftApplied?.[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    } finally {
      unsubscribe();
    }
  });

  it('complète les 90 boules × K gènes lors de savePredictionSnapshot sur repli partiel et sécurise drawResultId non-UUID', async () => {
    const history = makeDeterministicHistory('National', 16, true);
    const partialPrediction: Prediction = {
      drawName: 'tirage national',
      suggestedNumbers: [3, 17, 29, 44, 81],
      candidates: [3, 17, 29, 44, 81, 11, 22, 35, 58, 74],
      confidence: 58,
      sourceModule: 'neural',
      analysis: 'Repli partiel neural',
      timestamp: Date.UTC(2026, 11, 10, 14, 0, 0),
      breakdown: {
        3: { spatial: 80, markov: 70, score: 75 },
        17: { spatial: 72, markov: 68, score: 70 },
      } as unknown as Prediction['breakdown'],
    };

    const snap = await savePredictionSnapshot(
      '11111111-1111-4111-8111-111111111199',
      'tirage national',
      partialPrediction,
      undefined,
      history
    );

    expect(snap.draw_name).toBe('National');
    expect(snap.ball_gene_matrix).toHaveLength(90);
    expect(snap.ball_ensemble_scores).toHaveLength(90);
    expect(snap.ball_calibrated_probs).toHaveLength(90);
    expect(snap.metrics_snapshot.original_missing_ball_count).toBe(88);
    expect(snap.metrics_snapshot.missing_ball_count).toBe(0);
    expect(snap.metrics_snapshot.source_module).toBe('neural');
    const probsSum = snap.ball_calibrated_probs.reduce((a: number, b: number) => a + b, 0);
    expect(probsSum).toBeCloseTo(5.0, 4);

    // savePredictionToHistory doit canonicaliser drawName et ignorer un drawResultId non-UUID (ex: date string)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const savedItem = await savePredictionToHistory(
        'tirage national',
        partialPrediction,
        '2026-12-10',
        undefined,
        history
      );
      expect(savedItem.drawName).toBe('National');
      expect(savedItem.drawResultId).toBeNull();
      expect(resolveCanonicalOfficialDrawName(savedItem.drawName)).toBe('National');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('exécute handlePredictElite avec les 25 gènes canoniques, marginales cohérentes (somme=5) et zéro machine sur Fortune Thursday', async () => {
    const historyFt = makeDeterministicHistory('Fortune Thursday', 18, false).map((d) => ({
      date: d.date,
      gagnants: d.gagnants,
      machine: null,
    }));

    const req = new Request('http://localhost/predict-elite', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        drawName: 'tirage fortune thursday',
        history: historyFt,
        weights: { frequency: 0.4, gap: 0.3, machine_transfer: 0.3 },
      }),
    });

    const predictElitePath = '../supabase/functions/nexus-api/handlers/predict-elite.ts';
    const { handlePredictElite } = await import(/* @vite-ignore */ predictElitePath);
    const res = await handlePredictElite(req);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.drawName).toBe('Fortune Thursday');
    expect(body.suggestedNumbers).toHaveLength(5);
    expect(new Set(body.suggestedNumbers).size).toBe(5);
    expect(body.suggestedNumbers.every((n: number) => Number.isInteger(n) && n >= 1 && n <= 90)).toBe(true);
    expect(body.candidates).toHaveLength(10);
    expect(body.decisionDna.machine_transfer).toBe(0);

    const probValues = Object.values(body.numberProbabilities as Record<string, number>);
    expect(probValues).toHaveLength(90);
    expect(probValues.reduce((a, b) => a + b, 0)).toBeCloseTo(5.0, 4);

    // Chaque boule 1..90 possède les 25 gènes canoniques + les 8 clés résumé + score
    const row7 = body.breakdown[7];
    expect(row7).toBeDefined();
    for (const gene of CANONICAL_GENE_KEYS) {
      expect(typeof row7[gene]).toBe('number');
    }
    expect(row7.machine_transfer).toBe(0);
    expect(row7.machineTransfer).toBe(0);
    expect(typeof row7.repeatShort).toBe('number');
    expect(typeof row7.structuralCoherence).toBe('number');
    expect(typeof row7.score).toBe('number');
  });

  it('exécute runNative25GenePredictionHpc de façon déterministe sur 25 gènes avec simplexe Σ=5 et zéro machine sur Fortune Thursday', () => {
    const historyFt = makeDeterministicHistory('Fortune Thursday', 20, true);
    const flatW = new Uint8Array(historyFt.length * 5);
    const flatM = new Uint8Array(historyFt.length * 5);
    historyFt.forEach((d, idx) => {
      for (let c = 0; c < 5; c++) {
        flatW[idx * 5 + c] = d.gagnants[c];
        flatM[idx * 5 + c] = d.machine?.[c] ?? 0;
      }
    });

    const r1 = runNative25GenePredictionHpc({
      drawName: 'Fortune Thursday',
      flatWinners: flatW,
      flatMachine: flatM,
      numDraws: historyFt.length,
      weights: { [AlgoKey.MACHINE_TRANSFER]: 0.5, [AlgoKey.FREQUENCY]: 0.5 },
      hasMachineHistory: true,
    });
    const r2 = runNative25GenePredictionHpc({
      drawName: 'Fortune Thursday',
      flatWinners: flatW,
      flatMachine: flatM,
      numDraws: historyFt.length,
      weights: { [AlgoKey.MACHINE_TRANSFER]: 0.5, [AlgoKey.FREQUENCY]: 0.5 },
      hasMachineHistory: true,
    });

    expect(r1.top5).toEqual(r2.top5);
    expect(r1.top10).toEqual(r2.top10);
    expect(r1.hasMachineSignal).toBe(false);
    expect(r1.appliedWeights[AlgoKey.MACHINE_TRANSFER]).toBe(0);
    expect(r1.geneMatrixFlat).toHaveLength(90 * 25);

    const machineGeneIdx = Object.values(AlgoKey).indexOf(AlgoKey.MACHINE_TRANSFER);
    for (let b = 0; b < 90; b++) {
      expect(r1.geneMatrixFlat[b * 25 + machineGeneIdx]).toBe(0);
    }

    let sumProb = 0;
    for (let n = 1; n <= 90; n++) sumProb += r1.scores[n];
    expect(sumProb).toBeCloseTo(5.0, 4);

    // Tirage avec plateau machine (Fortune) : machine_transfer actif
    const rFortune = runNative25GenePredictionHpc({
      drawName: 'Fortune',
      flatWinners: flatW,
      flatMachine: flatM,
      numDraws: historyFt.length,
      weights: { [AlgoKey.MACHINE_TRANSFER]: 0.25, [AlgoKey.FREQUENCY]: 0.75 },
      hasMachineHistory: true,
    });
    expect(rFortune.hasMachineSignal).toBe(true);
    expect(rFortune.appliedWeights[AlgoKey.MACHINE_TRANSFER]).toBeGreaterThan(0);
  });

  it('unifie run-ml-models & compute-nexus-analytics sur _shared et bloque toute élévation admin hors-ligne', () => {
    const mlSource = readFileSync(
      resolve(process.cwd(), 'supabase/functions/nexus-api/handlers/run-ml-models.ts'),
      'utf-8'
    );
    expect(mlSource).not.toContain('esm.sh/@supabase');
    expect(mlSource).toContain("from \"supabase\"");
    expect(mlSource).toContain('resolveCanonicalDrawName');
    expect(mlSource).toContain('isOfficialDrawWithoutMachine');

    const analyticsSource = readFileSync(
      resolve(process.cwd(), 'supabase/functions/nexus-api/handlers/compute-nexus-analytics.ts'),
      'utf-8'
    );
    expect(analyticsSource).toContain('computeRobustHurst');
    expect(analyticsSource).toContain('from "../../_shared/math-utils.ts"');
    expect(analyticsSource).toContain('resolveCanonicalDrawName');
    expect(analyticsSource).not.toContain('export function computeRobustHurst(');

    const closedLoopSource = readFileSync(
      resolve(process.cwd(), 'src/services/prediction/closedLoopAutopsyService.ts'),
      'utf-8'
    );
    expect(closedLoopSource).toContain('resolveCanonicalOfficialDrawName(drawName)');

    // Vérifie qu'aucun email codé en dur ni session hors-ligne ne donne accès admin
    expect(
      authService.isAdminUser({
        email: 'dieudonnekeric@gmail.com',
        app_metadata: { role: 'user' },
      })
    ).toBe(false);
  });

  it('maintient la parité 1:1 des labels des 25 gènes et l’isomorphisme client/Edge de reconstructDeterministicGeneScores', () => {
    expect(CANONICAL_GENE_REGISTRY).toHaveLength(25);
    expect(Object.keys(CANONICAL_GENE_LABELS)).toHaveLength(25);
    expect(LABELS_MAP).toEqual(CANONICAL_GENE_LABELS);
    expect(ALGO_DISPLAY_NAMES).toEqual(CANONICAL_GENE_LABELS);
    for (const key of CANONICAL_GENE_KEYS) {
      expect(CANONICAL_GENE_LABELS[key as AlgoKey]).toBeTruthy();
      expect(CANONICAL_GENE_LABELS[key as AlgoKey].trim().length).toBeGreaterThan(2);
    }

    const history = makeDeterministicHistory('National', 32, true).map((d) => ({
      gagnants: d.gagnants,
      machine: d.machine,
    }));

    const clientScores = reconstructClientGeneScores(history, [...CANONICAL_GENE_KEYS]);
    const edgeScores = reconstructEdgeGeneScores(history, [...CANONICAL_GENE_KEYS]);

    expect(Object.keys(clientScores)).toEqual([...CANONICAL_GENE_KEYS]);
    for (const key of CANONICAL_GENE_KEYS) {
      expect(clientScores[key]).toHaveLength(90);
      expect(clientScores[key]).toEqual(edgeScores[key]);
    }

    // Aucun gène avancé ne doit être un alias dégénéré ou identique à un autre
    const distinctKeys = [
      'gap_sequence',
      'gap_pattern',
      'sequence_pattern',
      'inter_monthly_resonance',
      'jaccard',
      'shadow',
      'network',
      'echo_state',
      'isolation_anomaly',
      'gap_band_sequence',
      'inter_draw_resonance',
    ];
    for (let i = 0; i < distinctKeys.length; i++) {
      for (let j = i + 1; j < distinctKeys.length; j++) {
        const kA = distinctKeys[i];
        const kB = distinctKeys[j];
        const maxDiff = Math.max(
          ...clientScores[kA].map((val, idx) => Math.abs(val - clientScores[kB][idx]))
        );
        expect(maxDiff).toBeGreaterThan(1e-6);
      }
    }
  });

  it('garantit le découplage strict src/ -> _shared/ et l’alignement Edge Functions & Rust HPC', () => {
    const collectSourceFiles = (dir: string): string[] => {
      const files: string[] = [];
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) {
          files.push(...collectSourceFiles(full));
        } else if (/\.(ts|tsx|js|jsx|mts|mjs)$/.test(entry)) {
          files.push(full);
        }
      }
      return files;
    };

    const srcFiles = collectSourceFiles(resolve(process.cwd(), 'src'));
    for (const filePath of srcFiles) {
      const content = readFileSync(filePath, 'utf-8');
      expect(content).not.toMatch(/(?:from|import)\s+['"][^'"]*supabase\/functions\/_shared/);
    }

    const readRepoFile = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf-8');

    const rlhfSource = readRepoFile('supabase/functions/nexus-api/handlers/process-rlhf.ts');
    expect(rlhfSource).toContain("'Standard'");
    expect(rlhfSource).not.toContain('.weights_used');
    expect(rlhfSource).toContain('prudence_mode_active');

    const simSource = readRepoFile('supabase/functions/nexus-api/handlers/run-simulation.ts');
    expect(simSource).toContain('CANONICAL_GENE_KEYS');
    expect(simSource).toContain('DOMAIN_SIZE');
    expect(simSource).toContain('CONFIDENCE_SMART');
    expect(simSource).toContain('Authorization');
    expect(simSource).not.toContain('channelWeights');

    const predictEliteSource = readRepoFile('supabase/functions/nexus-api/handlers/predict-elite.ts');
    expect(predictEliteSource).not.toContain('findTwinDraw');

    for (const handlerRel of [
      'supabase/functions/nexus-api/handlers/self-learn.ts',
      'supabase/functions/nexus-api/handlers/optimize-weights.ts',
      'supabase/functions/nexus-api/handlers/analyze-drift.ts',
    ]) {
      const src = readRepoFile(handlerRel);
      expect(src).toContain('prudence_mode_active');
      expect(src).not.toContain('esm.sh/@supabase');
    }

    const storeRs = readRepoFile('crates/loto-engine/src/in_memory_store.rs');
    expect(storeRs).toContain('exact_civil_posix_seconds');
    expect(storeRs).toContain('"isolated"');

    const pipelineRs = readRepoFile('crates/loto-engine/src/prediction_pipeline.rs');
    expect(pipelineRs).toContain('canonicalize_weights_25');

    const coreRs = readRepoFile('crates/loto-engine/src/core_prediction_engine.rs');
    expect(coreRs).toContain('run_native_25_gene_prediction_pipeline');
  });

  it('propage weightVersion, modelVersion et les hyperparamètres calibrés via applyRemoteModelWeightsSnapshot', async () => {
    const applied = await applyRemoteModelWeightsSnapshot(
      'tirage etoile',
      { frequency: 0.35, gap: 0.35, markov: 0.3 },
      '2026-12-12T08:00:00.000Z',
      {
        weightVersion: 42,
        modelVersion: 'v12.1-unified-cf',
        sigmoid_slope: 1.45,
        sigmoid_intercept: -0.72,
        boosting_multiplier: 1.18,
        prudence_mode_active: true,
      }
    );
    expect(applied).not.toBeNull();

    const hyper = await getCalibratedHyperparameters('Etoile', 0.5);
    expect(hyper.sigmoid_slope).toBeCloseTo(1.45, 5);
    expect(hyper.sigmoid_intercept).toBeCloseTo(-0.72, 5);
    expect(hyper.boosting_multiplier).toBeCloseTo(1.18, 5);
    expect(hyper.prudence_mode_active).toBe(true);

    // Un snapshot distant avec une version strictement inférieure est ignoré
    const stale = await applyRemoteModelWeightsSnapshot(
      'Etoile',
      { frequency: 0.9, gap: 0.1 },
      '2026-12-12T08:05:00.000Z',
      { weightVersion: 41 }
    );
    expect(stale).toBeNull();
  });
});

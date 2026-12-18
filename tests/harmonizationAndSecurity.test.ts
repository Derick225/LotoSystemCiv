import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockInvoke, mockGetUser, mockRpc, mockFrom, mockCreateUser, mockClientFrom } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
  mockGetUser: vi.fn(),
  mockRpc: vi.fn(),
  mockFrom: vi.fn(),
  mockCreateUser: vi.fn(),
  mockClientFrom: vi.fn(),
}));

vi.mock('../src/services/supabaseClient', () => ({
  SUPABASE_URL: 'https://example.supabase.co',
  supabase: {
    functions: {
      invoke: mockInvoke,
    },
    from: mockClientFrom,
  },
  isSupabaseConfigured: vi.fn(() => true),
}));

vi.mock('supabase', () => ({
  createClient: vi.fn(() => ({
    auth: {
      getUser: mockGetUser,
      admin: {
        listUsers: vi.fn(async () => ({ data: { users: [], total: 0 }, error: null })),
        createUser: mockCreateUser,
        updateUserById: vi.fn(async () => ({ error: null })),
        deleteUser: vi.fn(async () => ({ error: null })),
      },
    },
    rpc: mockRpc,
    from: mockFrom,
  })),
}));

vi.mock('genai', () => ({
  GoogleGenAI: vi.fn(),
  Type: { OBJECT: 'OBJECT', NUMBER: 'NUMBER', STRING: 'STRING' },
}));

import { apiClient } from '../src/core/api/apiClient';
import { verifyTransaction } from '../src/services/paymentService';
import { DEFAULT_ALGO_WEIGHTS, AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from '../src/shared/prediction.types';
import { runTensorEvolution } from '../src/services/workers/tensorOptimizer';
import type { TensorContext } from '../src/services/workers/sharedOptimizerCore';
import { runNative25GenePredictionHpc, WASM_25_GENE_WIRE_KEYS } from '../src/services/wasm/nativeInferenceBridge';
import * as wasmRuntime from '../src/services/wasm/wasmRuntime';

function buildDeterministicTensorContexts(count = 20): TensorContext[] {
  const keys = Object.values(AlgoKey);
  const contexts: TensorContext[] = [];
  for (let i = 0; i < count; i++) {
    const targetWinners = Array.from({ length: 5 }, (_, k) => ((i * 11 + k * 7 + 3) % 90) + 1);
    const matrix: Record<number, Record<AlgoKey, number>> = {};
    for (let num = 1; num <= 90; num++) {
      const row = {} as Record<AlgoKey, number>;
      const isWin = targetWinners.includes(num) ? 0.25 : 0;
      for (let g = 0; g < keys.length; g++) {
        row[keys[g]] = ((num * 13 + g * 5 + i * 3) % 100) / 150 + isWin;
      }
      matrix[num] = row;
    }
    contexts.push({
      drawId: `draw-${i}`,
      targetWinners,
      matrix,
    });
  }
  return contexts;
}

describe('Harmonisation Algorithmique & Durcissement Sécurité', () => {
  const origDeno = (globalThis as any).Deno;

  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as any).Deno = {
      env: {
        get: (key: string) => {
          const map: Record<string, string> = {
            SUPABASE_URL: 'https://example.supabase.co',
            SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret-key',
            SUPABASE_ANON_KEY: 'public-anon-key',
            CINETPAY_API_KEY: 'cinetpay-api-key',
            CINETPAY_SITE_ID: 'site-123',
            CINETPAY_RETURN_URL: 'https://app.example.com/return',
            CINETPAY_NOTIFY_URL: 'https://app.example.com/notify',
            GEMINI_API_KEY: 'gemini-secret',
          };
          return map[key];
        },
      },
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (origDeno === undefined) {
      delete (globalThis as any).Deno;
    } else {
      (globalThis as any).Deno = origDeno;
    }
  });

  describe('Tensor Optimizer & Bridge WASM', () => {
    it('runTensorEvolution est 100% déterministe, force machine_transfer à 0 et supporte populationSize=1', () => {
      const tensors = buildDeterministicTensorContexts(18);
      const baseWithRetired = {
        ...DEFAULT_ALGO_WEIGHTS,
        machine_transfer: 0.25,
      };

      const resA = runTensorEvolution({
        tensors,
        baseWeights: baseWithRetired,
        config: { populationSize: 8, maxGenerations: 6, mutationRate: 0.15, hurst: 0.52, entropy: 0.45 },
        timeSignature: 'National-2026',
      });
      const resB = runTensorEvolution({
        tensors,
        baseWeights: baseWithRetired,
        config: { populationSize: 8, maxGenerations: 6, mutationRate: 0.15, hurst: 0.52, entropy: 0.45 },
        timeSignature: 'National-2026',
      });

      expect(resA.fitness).toBeCloseTo(resB.fitness, 10);
      expect(resA.bestWeights).toEqual(resB.bestWeights);
      for (const retiredKey of RETIRED_ALGO_WEIGHT_KEYS) {
        expect(resA.bestWeights[retiredKey as AlgoKey] ?? 0).toBe(0);
      }
      const sum = Object.values(resA.bestWeights).reduce((s, v) => s + v, 0);
      expect(sum).toBeCloseTo(1.0, 5);

      const singlePop = runTensorEvolution({
        tensors,
        baseWeights: baseWithRetired,
        config: { populationSize: 1, maxGenerations: 4, mutationRate: 0.1, hurst: 0.5, entropy: 0.5 },
        timeSignature: 'SinglePop',
      });
      expect(singlePop.generationsRun).toBe(1);
      expect(Number.isFinite(singlePop.fitness)).toBe(true);
    });

    it('libère systématiquement les objets WASM via free() même quand un handle WASM est utilisé', () => {
      const freeMock = vi.fn();
      const wireLen = WASM_25_GENE_WIRE_KEYS.length;
      const scores = new Float64Array(91);
      for (let i = 1; i <= 90; i++) scores[i] = 5 / 90;

      const fakeWasmResult = {
        top_5: [3, 12, 27, 44, 81],
        top_10: [3, 12, 27, 44, 81, 6, 19, 35, 58, 72],
        scores,
        gene_matrix_flat: new Float64Array(90 * wireLen),
        applied_weights: new Float64Array(wireLen).fill(1 / 24),
        shannon_entropy: 0.85,
        hurst_exponent: 0.51,
        confidence_score: 0.08,
        free: freeMock,
      };

      vi.spyOn(wasmRuntime, 'isLotoEngineWasmReady').mockReturnValue(true);
      vi.spyOn(wasmRuntime, 'getWasmModuleInstance').mockReturnValue({
        run_native_25_gene_prediction_pipeline: vi.fn(() => fakeWasmResult),
      } as any);

      const flatWinners = new Uint8Array(15 * 5);
      for (let i = 0; i < flatWinners.length; i++) flatWinners[i] = ((i * 7) % 90) + 1;

      const res = runNative25GenePredictionHpc({
        drawName: 'Reveil',
        flatWinners,
        numDraws: 15,
      });

      expect(res.engineSource).toBe('RUST_WASM_25G');
      expect(freeMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('Gateway apiClient & Edge Security', () => {
    it('préserve action=admin-users et transfère subAction=list sans altérer les appels simples', async () => {
      mockInvoke.mockResolvedValue({ data: { users: [] }, error: null });

      await apiClient.post('admin-users', { action: 'list', page: 2 });
      expect(mockInvoke).toHaveBeenNthCalledWith(1, 'nexus-api', {
        body: { action: 'admin-users', subAction: 'list', page: 2 },
        headers: undefined,
      });

      await apiClient.post('cron-sync', { drawName: 'Reveil', manualTrigger: true });
      expect(mockInvoke).toHaveBeenNthCalledWith(2, 'nexus-api', {
        body: { action: 'cron-sync', drawName: 'Reveil', manualTrigger: true },
        headers: undefined,
      });
    });

    it('cron-sync rejette SUPABASE_ANON_KEY et les sessions anonymes (401)', async () => {
      const { handleCronSync } = await import('../supabase/functions/nexus-api/handlers/cron-sync.ts');

      const anonReq = new Request('https://example.supabase.co/functions/v1/nexus-api', {
        method: 'POST',
        headers: { Authorization: 'Bearer public-anon-key' },
      });
      mockGetUser.mockResolvedValueOnce({ data: { user: null }, error: { message: 'invalid jwt' } });
      const resAnon = await handleCronSync(anonReq, {});
      expect(resAnon.status).toBe(401);

      const guestReq = new Request('https://example.supabase.co/functions/v1/nexus-api', {
        method: 'POST',
        headers: { Authorization: 'Bearer guest-jwt' },
      });
      mockGetUser.mockResolvedValueOnce({
        data: { user: { id: 'anon-1', is_anonymous: true } },
        error: null,
      });
      const resGuest = await handleCronSync(guestReq, {});
      expect(resGuest.status).toBe(401);
    });

    it('init-payment exige un JWT valide, vérifie l identité userId et le montant plancher (3000 XOF)', async () => {
      const { handleInitPayment } = await import('../supabase/functions/nexus-api/handlers/init-payment.ts');

      const unauthReq = new Request('https://example.supabase.co/functions/v1/nexus-api', {
        method: 'POST',
      });
      const resUnauth = await handleInitPayment(unauthReq, {
        userId: '11111111-1111-4111-8111-111111111111',
        amount: 5000,
      });
      expect(resUnauth.status).toBe(401);

      mockGetUser.mockResolvedValue({
        data: { user: { id: '22222222-2222-4222-8222-222222222222', is_anonymous: false } },
        error: null,
      });

      const mismatchReq = new Request('https://example.supabase.co/functions/v1/nexus-api', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-user-jwt' },
      });
      const resMismatch = await handleInitPayment(mismatchReq, {
        userId: '11111111-1111-4111-8111-111111111111',
        amount: 5000,
      });
      expect(resMismatch.status).toBe(403);

      const lowAmountReq = new Request('https://example.supabase.co/functions/v1/nexus-api', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-user-jwt' },
      });
      const resLow = await handleInitPayment(lowAmountReq, {
        userId: '22222222-2222-4222-8222-222222222222',
        amount: 100,
      });
      expect(resLow.status).toBe(400);
    });

    it('payment-webhook garantit l idempotence si la transaction est déjà COMPLETED', async () => {
      const { handlePaymentWebhook } = await import('../supabase/functions/nexus-api/handlers/payment-webhook.ts');
      const subUpsertMock = vi.fn();

      mockFrom.mockImplementation((table: string) => {
        if (table === 'transactions') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: vi.fn(async () => ({ data: { status: 'COMPLETED' }, error: null })),
              }),
            }),
            upsert: vi.fn(),
          };
        }
        return { upsert: subUpsertMock };
      });

      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({
            code: '00',
            data: { status: 'ACCEPTED', amount: 5000, currency: 'XOF' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
      vi.stubGlobal('fetch', fetchMock);

      const webhookReq = new Request('https://example.supabase.co/functions/v1/nexus-api', {
        method: 'POST',
      });
      const res = await handlePaymentWebhook(webhookReq, {
        cpm_trans_id: 'TX-123456',
        cpm_amount: '5000',
        cpm_currency: 'XOF',
        cpm_site_id: 'site-123',
        cpm_custom: '22222222-2222-4222-8222-222222222222',
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.idempotent).toBe(true);
      expect(subUpsertMock).not.toHaveBeenCalled();
    });

    it('hybrid-prediction valide strictement les paramètres via Zod (400)', async () => {
      const { handleHybridPrediction } = await import('../supabase/functions/nexus-api/handlers/hybrid-prediction.ts');
      mockGetUser.mockResolvedValueOnce({
        data: { user: { id: 'user-1', is_anonymous: false } },
        error: null,
      });

      const req = new Request('https://example.supabase.co/functions/v1/nexus-api', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-jwt' },
      });
      const res = await handleHybridPrediction(req, { drawName: '', history: [] });
      expect(res.status).toBe(400);
    });

    it('predict-elite retourne un expectedLift objectif et une confiance alignée sur les marginales', async () => {
      mockFrom.mockReturnValue({
        select: () => ({
          eq: () => ({
            maybeSingle: vi.fn(async () => ({ data: null, error: null })),
            single: vi.fn(async () => ({ data: null, error: null })),
            not: () => ({
              order: () => ({
                limit: vi.fn(async () => ({ data: [], error: null })),
              }),
            }),
          }),
        }),
      });
      const { handlePredictElite } = await import('../supabase/functions/nexus-api/handlers/predict-elite.ts');

      const history = Array.from({ length: 18 }, (_, i) => ({
        date: `2026-09-${String(i + 1).padStart(2, '0')}`,
        gagnants: Array.from({ length: 5 }, (_, k) => ((i * 11 + k * 7) % 90) + 1),
      }));

      const req = new Request('https://example.supabase.co/functions/v1/nexus-api', {
        method: 'POST',
      });
      const res = await handlePredictElite(req, { drawName: 'Fortune Thursday', history });
      expect(res.status).toBe(200);
      const body = await res.json();

      expect(typeof body.expectedLift).toBe('number');
      expect(body.expectedLift).toBeGreaterThan(0);
      expect(typeof body.confidenceNote).toBe('string');
      expect(body.confidenceNote.length).toBeGreaterThan(10);

      const meanProb =
        body.suggestedNumbers.reduce(
          (acc: number, n: number) => acc + (body.numberProbabilities[n] ?? 0),
          0
        ) / body.suggestedNumbers.length;
      expect(body.confidence).toBe(Math.max(1, Math.min(99, Math.round(meanProb * 100))));
    });

    it('admin-users supporte l action create (auth.admin.createUser + subscriptions upsert)', async () => {
      const { handleAdminUsers } = await import('../supabase/functions/nexus-api/handlers/admin-users.ts');
      const subUpsertMock = vi.fn(async () => ({ error: null }));

      mockGetUser.mockResolvedValueOnce({
        data: { user: { id: 'admin-1', is_anonymous: false, app_metadata: { role: 'admin' } } },
        error: null,
      });
      mockCreateUser.mockResolvedValueOnce({
        data: {
          user: {
            id: '33333333-3333-4333-8333-333333333333',
            email: 'newuser@example.com',
            created_at: '2026-12-18T00:00:00.000Z',
            last_sign_in_at: null,
            app_metadata: { role: 'user' },
          },
        },
        error: null,
      });
      mockFrom.mockImplementation((table: string) => {
        if (table === 'subscriptions') {
          return { upsert: subUpsertMock };
        }
        return {};
      });

      const req = new Request('https://example.supabase.co/functions/v1/nexus-api', {
        method: 'POST',
        headers: { Authorization: 'Bearer admin-jwt' },
      });
      const expiresAt = '2027-01-18T00:00:00.000Z';
      const res = await handleAdminUsers(req, {
        action: 'admin-users',
        subAction: 'create',
        email: 'NewUser@example.com',
        role: 'user',
        subscription: { status: 'active', plan: 'premium', expires_at: expiresAt },
      });

      expect(res.status).toBe(201);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.user.id).toBe('33333333-3333-4333-8333-333333333333');
      expect(json.user.email).toBe('newuser@example.com');
      expect(subUpsertMock).toHaveBeenCalledTimes(1);
    });

    it('cron-sync exécute le rattrapage PENDING et l annulation sur draw_cancellations', async () => {
      const { handleCronSync } = await import('../supabase/functions/nexus-api/handlers/cron-sync.ts');

      mockRpc.mockResolvedValueOnce({ data: true, error: null });
      const fetchMock = vi.fn(async () =>
        new Response(JSON.stringify({ drawsResultsWeekly: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const updateEqChain = {
        eq: vi.fn(() => ({
          eq: vi.fn(async () => ({ error: null })),
        })),
      };

      const makeBuilder = (table: string) => {
        const b: any = {
          select: () => b,
          gte: () => b,
          lte: () => b,
          eq: (_col: string, val: unknown) => {
            b._eqVals.push(val);
            return b;
          },
          or: () => b,
          in: () => b,
          order: () => b,
          limit: () => b,
          insert: async () => ({ error: null }),
          update: () => updateEqChain,
          upsert: async () => ({ error: null }),
          delete: () => b,
          maybeSingle: async () => {
            if (table === 'draw_results') return { data: null, error: null };
            if (table === 'draw_cancellations') return { data: { draw_name: 'Reveil' }, error: null };
            return { data: null, error: null };
          },
          then: (resolve: any, reject?: any) => {
            const payload =
              table === 'prediction_snapshots'
                ? {
                    data: [
                      {
                        id: 'snap-cancel-1',
                        draw_name: 'Reveil',
                        target_date: '2026-12-10',
                        created_at: '2026-12-09T10:00:00.000Z',
                      },
                    ],
                    error: null,
                  }
                : { data: [], error: null };
            return Promise.resolve(payload).then(resolve, reject);
          },
          _eqVals: [] as unknown[],
        };
        return b;
      };
      mockFrom.mockImplementation((table: string) => makeBuilder(table));

      const req = new Request('https://example.supabase.co/functions/v1/nexus-api', {
        method: 'POST',
        headers: { 'x-cron-secret': 'cron-ok' },
      });
      const res = await handleCronSync(req, { months: ['Décembre 2026'] });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.snapshots_cancelled).toBe(1);
    });

    it('analyze-draw, generate-forensic-report et ask-oracle bloquent les requêtes non authentifiées (401) et calculent des métriques continues', async () => {
      const { handleAnalyzeDraw } = await import('../supabase/functions/nexus-api/handlers/analyze-draw.ts');
      const { handleGenerateForensicReport } = await import('../supabase/functions/nexus-api/handlers/generate-forensic-report.ts');
      const { handleAskOracle } = await import('../supabase/functions/nexus-api/handlers/ask-oracle.ts');

      const unauthReq = new Request('https://example.supabase.co/functions/v1/nexus-api', { method: 'POST' });
      expect((await handleAnalyzeDraw(unauthReq, { history: [{ gagnants: [1, 2, 3, 4, 5] }] })).status).toBe(401);
      expect((await handleGenerateForensicReport(unauthReq, { drawName: 'Reveil', actualDraw: [1, 2, 3, 4, 5], prediction: { suggestedNumbers: [1, 2, 3, 4, 5] } })).status).toBe(401);
      expect((await handleAskOracle(unauthReq, { task: 'analyzeDrawLogic', payload: {} })).status).toBe(401);

      mockGetUser.mockResolvedValue({
        data: { user: { id: 'user-auth-1', is_anonymous: false } },
        error: null,
      });

      const authReq = new Request('https://example.supabase.co/functions/v1/nexus-api', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-user-jwt' },
      });

      const analyzeRes = await handleAnalyzeDraw(authReq, {
        drawName: 'Reveil',
        history: [{ gagnants: [1, 10, 45, 81, 90] }],
      });
      expect(analyzeRes.status).toBe(200);
      const analyzeJson = await analyzeRes.json();
      expect(analyzeJson.data.topologicalTension).toBeGreaterThan(0);
      expect(analyzeJson.data.topologicalTension).toBeLessThan(1);

      const reportRes = await handleGenerateForensicReport(authReq, {
        drawName: 'Reveil',
        actualDraw: [4, 15, 29, 53, 88],
        prediction: { suggestedNumbers: [1, 12, 24, 41, 70], confidence: 82 },
      });
      expect(reportRes.status).toBe(200);
      const reportJson = await reportRes.json();
      expect(typeof reportJson.report.autopsy.regimeDivergenceProbability).toBe('number');
      expect(reportJson.report.autopsy.regimeDivergenceProbability).toBeGreaterThan(0);
      expect(reportJson.report.autopsy.regimeDivergenceProbability).toBeLessThanOrEqual(1);
    });

    it('verifyTransaction interroge transaction_id pour les codes TX-* et id pour les UUID', async () => {
      const eqCalls: Array<[string, string]> = [];
      mockClientFrom.mockImplementation(() => ({
        select: () => ({
          eq: (col: string, val: string) => {
            eqCalls.push([col, val]);
            return {
              maybeSingle: vi.fn(async () => ({ data: { status: 'COMPLETED' }, error: null })),
            };
          },
        }),
      }));

      const okTx = await verifyTransaction('TX-1700000000-abcd1234');
      const okUuid = await verifyTransaction('44444444-4444-4444-8444-444444444444');

      expect(okTx).toBe(true);
      expect(okUuid).toBe(true);
      expect(eqCalls).toEqual([
        ['transaction_id', 'TX-1700000000-abcd1234'],
        ['id', '44444444-4444-4444-8444-444444444444'],
      ]);
    });
  });
});

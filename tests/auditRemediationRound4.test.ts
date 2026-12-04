import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockState = vi.hoisted(() => ({
  isConfigured: true,
  invoke: vi.fn(),
  from: vi.fn(),
}));

vi.mock('../src/services/supabaseClient', () => ({
  SUPABASE_URL: 'https://test-project.supabase.co',
  SUPABASE_ANON_KEY: 'test-anon-key-valid-length-for-unit-tests',
  isSupabaseConfigured: () => mockState.isConfigured,
  getSupabaseConfigDiagnostics: () => ({
    isConfigured: mockState.isConfigured,
    url: { valid: mockState.isConfigured, value: 'https://test...', error: null },
    key: { valid: mockState.isConfigured, value: 'mock', error: null },
  }),
  supabase: {
    functions: {
      invoke: (...args: unknown[]) => mockState.invoke(...args),
    },
    from: (...args: unknown[]) => mockState.from(...args),
  },
}));

import {
  AlgoKey,
  ACTIVE_ALGO_COUNT,
  DEFAULT_ALGO_WEIGHTS,
  MACRO_FAMILY_DEFINITIONS,
} from '../src/shared/prediction.types';
import {
  applyPredictionDnaSieve,
  type PredictionRuntimeContext,
} from '../src/services/prediction/predictionOrchestrator';
import type { ScoredNumber } from '../src/services/prediction/scoringEngine';
import type { DrawResult } from '../src/types';
import { apiClient } from '../src/core/api/apiClient';
import { adminService } from '../src/services/adminService';
import { processMobileMoneyPayment } from '../src/services/subscriptionService';
import { initiateRealPayment, verifyTransaction } from '../src/services/paymentService';
import { scanTicket } from '../src/services/geminiService';

function makeDrawHistory(drawName: string, count: number): DrawResult[] {
  const history: DrawResult[] = [];
  for (let i = 0; i < count; i++) {
    const base = (i * 7) % 80;
    const gagnants = [
      ((base + 1) % 90) + 1,
      ((base + 11) % 90) + 1,
      ((base + 23) % 90) + 1,
      ((base + 37) % 90) + 1,
      ((base + 53) % 90) + 1,
    ];
    const machine = [
      ((base + 3) % 90) + 1,
      ((base + 17) % 90) + 1,
      ((base + 29) % 90) + 1,
      ((base + 43) % 90) + 1,
      ((base + 61) % 90) + 1,
    ];
    const day = String(28 - (i % 28)).padStart(2, '0');
    const month = String(((i / 28) | 0) % 12 + 1).padStart(2, '0');
    history.push({
      id: `draw-${i}`,
      drawName,
      date: `2025-${month}-${day}`,
      gagnants,
      machine,
    });
  }
  return history;
}

function makeScoredNumbers(): ScoredNumber[] {
  const result: ScoredNumber[] = [];
  for (let num = 1; num <= 90; num++) {
    result.push({
      num,
      score: 50 + ((num * 13) % 40),
      breakdown: {
        [AlgoKey.FREQUENCY]: 50,
        [AlgoKey.GAPS]: 50,
      },
    });
  }
  return result;
}

describe('Audit Remediation Round 4', () => {
  beforeEach(() => {
    mockState.isConfigured = true;
    mockState.invoke.mockReset();
    mockState.from.mockReset();
  });

  it('partitions all 25 active AlgoKey channels disjointly in MACRO_FAMILY_DEFINITIONS', () => {
    expect(MACRO_FAMILY_DEFINITIONS).toHaveLength(6);
    expect(ACTIVE_ALGO_COUNT).toBe(25);

    const allAssigned: AlgoKey[] = [];
    for (const fam of MACRO_FAMILY_DEFINITIONS) {
      expect(fam.algos.length).toBeGreaterThan(0);
      allAssigned.push(...fam.algos);
    }

    const uniqueAssigned = new Set(allAssigned);
    expect(allAssigned).toHaveLength(ACTIVE_ALGO_COUNT);
    expect(uniqueAssigned.size).toBe(ACTIVE_ALGO_COUNT);

    for (const key of Object.values(AlgoKey)) {
      expect(uniqueAssigned.has(key)).toBe(true);
    }
  });

  it('produces macroFamilies weights summing to ~100% under DEFAULT_ALGO_WEIGHTS in applyPredictionDnaSieve', () => {
    const history = makeDrawHistory('REVEIL', 40);
    const context: PredictionRuntimeContext = {
      drawName: 'REVEIL',
      rawHistory: history,
      history,
      temporalDepth: 40,
      validTemporalDepth: 40,
      skipTraining: true,
      adversarialMode: false,
      isForensicOptimized: false,
      useSpatioTemporalHawkes: false,
      contentHash: 'round4-test-hash',
    };

    const { dnaSieveMetrics } = applyPredictionDnaSieve(
      context,
      makeScoredNumbers(),
      DEFAULT_ALGO_WEIGHTS
    );

    expect(dnaSieveMetrics.macroFamilies).toHaveLength(6);
    const totalPct = dnaSieveMetrics.macroFamilies.reduce(
      (sum, fam) => sum + fam.currentWeightPct,
      0
    );
    expect(totalPct).toBeGreaterThanOrEqual(99.7);
    expect(totalPct).toBeLessThanOrEqual(100.3);
  });

  it('preserves nested subAction without clobbering gateway routing action in apiClient.post', async () => {
    mockState.invoke.mockResolvedValueOnce({
      data: { users: [], total: 0 },
      error: null,
    });

    await apiClient.post('admin-users', { action: 'list', page: 2 });

    expect(mockState.invoke).toHaveBeenCalledTimes(1);
    expect(mockState.invoke).toHaveBeenCalledWith('nexus-api', {
      body: {
        page: 2,
        subAction: 'list',
        action: 'admin-users',
      },
      headers: undefined,
    });
  });

  it('propagates cloud errors in adminService instead of silently faking IndexedDB success', async () => {
    mockState.invoke.mockResolvedValue({
      data: { error: 'Accès administrateur refusé par le serveur' },
      error: null,
    });

    await expect(adminService.fetchUsers()).rejects.toThrow('Accès administrateur refusé');
    await expect(
      adminService.createUser({ email: 'test@example.com', role: 'user' })
    ).rejects.toThrow('Accès administrateur refusé');
    await expect(
      adminService.updateUserRole('00000000-0000-4000-8000-000000000001', 'admin')
    ).rejects.toThrow('Accès administrateur refusé');
    await expect(
      adminService.updateUserSubscription('00000000-0000-4000-8000-000000000001', {
        status: 'active',
        plan: 'premium',
        expires_at: '2027-01-01T00:00:00.000Z',
      })
    ).rejects.toThrow('Accès administrateur refusé');
    await expect(
      adminService.deleteUser('00000000-0000-4000-8000-000000000001')
    ).rejects.toThrow('Accès administrateur refusé');
  });

  it('validates Mobile Money payment inputs, offline state, HTTPS checkout URL, and success payload', async () => {
    const emptyUserRes = await processMobileMoneyPayment('   ', 'ORANGE');
    expect(emptyUserRes.success).toBe(false);

    mockState.isConfigured = false;
    const offlineRes = await processMobileMoneyPayment(
      '00000000-0000-4000-8000-000000000001',
      'WAVE'
    );
    expect(offlineRes.success).toBe(false);
    expect(offlineRes.message).toContain('hors ligne');

    mockState.isConfigured = true;
    mockState.invoke.mockResolvedValueOnce({
      data: {
        success: true,
        payment_url: 'http://insecure.example.com/pay',
        transaction_id: 'TX-UNSAFE',
      },
      error: null,
    });
    const httpRes = await processMobileMoneyPayment(
      '00000000-0000-4000-8000-000000000001',
      'MTN'
    );
    expect(httpRes.success).toBe(false);
    expect(httpRes.message).toContain('HTTPS');

    mockState.invoke.mockResolvedValueOnce({
      data: {
        success: true,
        payment_url: 'https://checkout.cinetpay.com/payment/abc123',
        transaction_id: 'TX-123456',
      },
      error: null,
    });
    const okRes = await processMobileMoneyPayment(
      '00000000-0000-4000-8000-000000000001',
      'ORANGE'
    );
    expect(okRes.success).toBe(true);
    expect(okRes.paymentUrl).toBe('https://checkout.cinetpay.com/payment/abc123');
    expect(okRes.transactionId).toBe('TX-123456');
  });

  it('queries transactions by transaction_id via maybeSingle in verifyTransaction and enforces payment provider rules', async () => {
    expect(await verifyTransaction('   ')).toBe(false);
    expect(mockState.from).not.toHaveBeenCalled();

    const maybeSingle = vi.fn().mockResolvedValueOnce({
      data: { status: 'COMPLETED' },
      error: null,
    });
    const eq = vi.fn().mockReturnValue({ maybeSingle });
    const select = vi.fn().mockReturnValue({ eq });
    mockState.from.mockReturnValue({ select });

    const verified = await verifyTransaction('TX-98765');
    expect(verified).toBe(true);
    expect(mockState.from).toHaveBeenCalledWith('transactions');
    expect(eq).toHaveBeenCalledWith('transaction_id', 'TX-98765');
    expect(maybeSingle).toHaveBeenCalledTimes(1);

    const baseRequest = {
      amount: 3000,
      currency: 'XOF',
      description: 'Premium',
      customerName: 'Test User',
      customerEmail: 'user@example.com',
      customerPhone: '+2250102030405',
      transactionId: 'TX-98765',
      userId: 'user-1',
    };

    const stripeRes = await initiateRealPayment(
      { provider: 'STRIPE', apiKey: 'pk_test_123456' },
      baseRequest
    );
    expect(stripeRes.success).toBe(false);
    expect(stripeRes.message).toContain('Stripe');

    const missingSiteRes = await initiateRealPayment(
      { provider: 'WAVE', apiKey: 'cp_key_123456' },
      baseRequest
    );
    expect(missingSiteRes.success).toBe(false);
    expect(missingSiteRes.message).toContain('Site ID');
  });

  it('routes scanTicket to ask-oracle Edge OCR and sanitizes 1..90 ticket outputs', async () => {
    expect(await scanTicket('')).toBeNull();

    mockState.isConfigured = false;
    expect(await scanTicket('data:image/png;base64,iVBORw0KGgo=')).toBeNull();

    mockState.isConfigured = true;
    mockState.invoke.mockResolvedValueOnce({
      data: {
        success: true,
        result: {
          date: '2026-03-14',
          gagnants: [7, 7, 19, 95, 42.5, 88, 12, 5, 64],
          machine: ['1', 0, 90, 44, -2],
        },
      },
      error: null,
    });

    const parsed = await scanTicket('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==');

    expect(mockState.invoke).toHaveBeenCalledWith('nexus-api', {
      body: {
        task: 'scanTicket',
        payload: {
          imageBase64: 'iVBORw0KGgoAAAANSUhEUg==',
          mimeType: 'image/png',
        },
        action: 'ask-oracle',
      },
      headers: undefined,
    });
    expect(parsed).toEqual({
      date: '2026-03-14',
      gagnants: [7, 19, 88, 12, 5],
      machine: [1, 90, 44],
    });
  });
});

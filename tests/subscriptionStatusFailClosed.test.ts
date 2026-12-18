import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    isSupabaseConfigured: vi.fn(() => true),
    single: vi.fn(),
    channel: vi.fn()
}));

vi.mock('../src/services/supabaseClient', () => ({
    isSupabaseConfigured: mocks.isSupabaseConfigured,
    supabase: {
        from: vi.fn(() => ({
            select: vi.fn(() => ({
                eq: vi.fn(() => ({
                    single: mocks.single
                }))
            }))
        })),
        channel: mocks.channel,
        removeChannel: vi.fn()
    }
}));

import { checkSubscriptionStatus } from '../src/services/subscriptionService';

describe('Subscription status fail-closed behavior', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.isSupabaseConfigured.mockReturnValue(true);
    });

    it('marks a paid subscription expired when its end date has passed', async () => {
        mocks.single.mockResolvedValue({
            data: {
                user_id: 'user-1',
                status: 'paid',
                plan: 'premium',
                expires_at: '2000-01-01T00:00:00.000Z'
            },
            error: null
        });

        const state = await checkSubscriptionStatus('user-1');

        expect(state.status).toBe('expired');
        expect(state.daysLeft).toBe(0);
        expect(state.plan).toBe('free');
    });

    it('does not grant premium access after a subscription lookup failure', async () => {
        mocks.single.mockRejectedValue(new Error('network unavailable'));

        const state = await checkSubscriptionStatus('user-1');

        expect(state.status).toBe('expired');
        expect(state.daysLeft).toBe(0);
        expect(state.plan).toBe('free');
    });

    it('maps admin-activated active status with future expiry to active instead of trial', async () => {
        const futureIso = new Date(Date.now() + 20 * 86400000).toISOString();
        mocks.single.mockResolvedValue({
            data: {
                user_id: 'user-active',
                status: 'active',
                plan: 'basic',
                expires_at: futureIso
            },
            error: null
        });

        const state = await checkSubscriptionStatus('user-active');

        expect(state.status).toBe('active');
        expect(state.plan).toBe('basic');
        expect(state.daysLeft).toBeGreaterThanOrEqual(19);
    });

    it('keeps suspended and explicitly expired rows blocked even with a future expires_at', async () => {
        const futureIso = new Date(Date.now() + 30 * 86400000).toISOString();

        mocks.single.mockResolvedValueOnce({
            data: {
                user_id: 'user-suspended',
                status: 'suspended',
                plan: 'premium',
                expires_at: futureIso
            },
            error: null
        });
        const suspendedState = await checkSubscriptionStatus('user-suspended');
        expect(suspendedState.status).toBe('suspended');
        expect(suspendedState.daysLeft).toBe(0);
        expect(suspendedState.plan).toBe('free');

        mocks.single.mockResolvedValueOnce({
            data: {
                user_id: 'user-expired',
                status: 'expired',
                plan: 'premium',
                expires_at: futureIso
            },
            error: null
        });
        const expiredState = await checkSubscriptionStatus('user-expired');
        expect(expiredState.status).toBe('expired');
        expect(expiredState.daysLeft).toBe(0);
        expect(expiredState.plan).toBe('free');
    });

    it('fails closed to expired when expires_at is malformed', async () => {
        mocks.single.mockResolvedValue({
            data: {
                user_id: 'user-bad-date',
                status: 'active',
                plan: 'premium',
                expires_at: 'not-a-valid-date'
            },
            error: null
        });

        const state = await checkSubscriptionStatus('user-bad-date');
        expect(state.status).toBe('expired');
        expect(state.daysLeft).toBe(0);
        expect(state.plan).toBe('free');
    });
});

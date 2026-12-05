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
});

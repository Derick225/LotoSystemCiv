
import { supabase, isSupabaseConfigured } from './supabaseClient';
import { apiClient } from '../core/api/apiClient';
import type { SubscriptionState } from '../types';
import {
    SubscriptionRow,
    SubscriptionRowSchema,
    SubscriptionStateSchema,
    InitPaymentResponseSchema,
    MobileMoneyProvider,
    MobileMoneyProviderSchema,
} from './schemas/paymentSchemas';
import type { RealtimePostgresChangesPayload } from '@supabase/supabase-js';

const TRIAL_DURATION_DAYS = 30;
const SUBSCRIPTION_COST = 3000; // FCFA

const createTrialState = (now: Date): SubscriptionState => {
    const trialEnd = new Date(now);
    trialEnd.setDate(trialEnd.getDate() + TRIAL_DURATION_DAYS);

    return {
        status: 'trial',
        daysLeft: TRIAL_DURATION_DAYS,
        expiresAt: trialEnd.toISOString(),
        plan: 'premium'
    };
};

const createExpiredState = (expiresAt: string): SubscriptionState => ({
    status: 'expired',
    daysLeft: 0,
    expiresAt,
    plan: 'free'
});

const buildSubscriptionState = (row: SubscriptionRow, now: Date): SubscriptionState => {
    if (!row.expires_at) {
        return createTrialState(now);
    }

    const expiryDate = new Date(row.expires_at);
    if (Number.isNaN(expiryDate.getTime())) {
        return createTrialState(now);
    }

    const diffTime = expiryDate.getTime() - now.getTime();
    const daysLeft = Math.max(0, Math.ceil(diffTime / 86400000));

    if (daysLeft === 0) {
        return createExpiredState(row.expires_at);
    }

    return {
        status: row.status === 'paid' ? 'active' : 'trial',
        daysLeft,
        expiresAt: row.expires_at,
        plan: row.plan === 'free' ? 'free' : 'premium'
    };
};

export const checkSubscriptionStatus = async (userId: string): Promise<SubscriptionState> => {
    if (!isSupabaseConfigured()) {
        return { status: 'active', daysLeft: 30, expiresAt: new Date(Date.now() + 86400000 * 30).toISOString(), plan: 'premium' };
    }

    try {
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise<{ data: null; error: Error }>((resolve) => {
            timeoutId = setTimeout(
                () => resolve({ data: null, error: new Error("checkSubscriptionStatus timeout") }),
                15000
            );
        });
        const queryPromise = Promise.resolve(
            supabase
                .from('subscriptions')
                .select('*')
                .eq('user_id', userId)
                .single()
        ).catch(() => ({ data: null, error: new Error("checkSubscriptionStatus query failed") }));
        const { data: rawData, error } = await Promise.race([queryPromise, timeoutPromise]);
        if (timeoutId !== undefined) clearTimeout(timeoutId);

        const now = new Date();
        
        if (error) {
            const errorCode = 'code' in error ? String(error.code) : '';
            const errorMessage = error instanceof Error ? error.message : String(error);
            const isMissingSubscription =
                errorCode === 'PGRST116' ||
                errorMessage.toLowerCase().includes('0 rows') ||
                errorMessage.toLowerCase().includes('no rows');

            if (isMissingSubscription) {
                return createTrialState(now);
            }
            return createExpiredState(now.toISOString());
        }

        if (!rawData) {
            return createTrialState(now);
        }

        const parsedSub = SubscriptionRowSchema.safeParse(rawData);
        if (!parsedSub.success) {
            console.warn("Format d'abonnement Supabase invalide :", parsedSub.error.format());
            return createTrialState(now);
        }

        return buildSubscriptionState(parsedSub.data, now);
    } catch (e: unknown) {
        console.warn("checkSubscriptionStatus error or timeout:", e);
        return createExpiredState(new Date().toISOString());
    }
};

export const subscribeToSubscriptionUpdates = (userId: string, onUpdate: (sub: SubscriptionState) => void) => {
    if (!isSupabaseConfigured()) return () => {};

    const channel = supabase
        .channel(`sub-updates-${userId}`)
        .on(
            'postgres_changes',
            {
                event: '*',
                schema: 'public',
                table: 'subscriptions',
                filter: `user_id=eq.${userId}`
            },
            (payload: RealtimePostgresChangesPayload<SubscriptionRow>) => {
                const newSub = payload.new ? SubscriptionRowSchema.safeParse(payload.new) : null;
                if (newSub && newSub.success && typeof newSub.data.expires_at === 'string') {
                    const row = newSub.data;
                    const now = new Date();
                    const stateCandidate = buildSubscriptionState(row, now);

                    const validatedState = SubscriptionStateSchema.safeParse(stateCandidate);
                    if (validatedState.success) {
                        onUpdate(validatedState.data);
                    }
                }
            }
        )
        .subscribe();

    return () => { supabase.removeChannel(channel); };
};

export const processMobileMoneyPayment = async (userId: string, provider: MobileMoneyProvider): Promise<boolean> => {
    const providerValidation = MobileMoneyProviderSchema.safeParse(provider);
    if (!providerValidation.success) {
        console.error("Fournisseur Mobile Money non valide :", provider);
        return false;
    }

    // 1. Try Backend Edge Function (Preferred for Security)
    if (isSupabaseConfigured()) {
        try {
            const rawResponse = await apiClient.post<unknown>('init-payment', {
                userId,
                amount: SUBSCRIPTION_COST,
                provider: providerValidation.data
            });

            const parsedResponse = InitPaymentResponseSchema.safeParse(rawResponse);
            if (parsedResponse.success && parsedResponse.data.payment_url) {
                window.location.href = parsedResponse.data.payment_url;
                return true;
            }
        } catch (e: unknown) {
            console.warn("Backend payment init failed, falling back to Client SDK:", e);
        }
    }
    console.error("Configuration de paiement manquante (Pas de backend ni de clés API).");
    return false;
};

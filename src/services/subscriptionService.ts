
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
const PENDING_TX_STORAGE_KEY = 'nexus_pending_payment_tx_id';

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

const createSuspendedState = (expiresAt: string): SubscriptionState => ({
    status: 'suspended',
    daysLeft: 0,
    expiresAt,
    plan: 'free'
});

export const buildSubscriptionState = (row: SubscriptionRow, now: Date = new Date()): SubscriptionState => {
    const normalizedStatus = (row.status || '').trim().toLowerCase();
    const normalizedPlanRaw = (row.plan || '').trim().toLowerCase();

    if (normalizedStatus === 'suspended') {
        return createSuspendedState(row.expires_at || now.toISOString());
    }

    if (normalizedStatus === 'expired') {
        return createExpiredState(row.expires_at || now.toISOString());
    }

    if (!row.expires_at) {
        return createTrialState(now);
    }

    const expiryDate = new Date(row.expires_at);
    if (Number.isNaN(expiryDate.getTime())) {
        return createExpiredState(now.toISOString());
    }

    const diffTime = expiryDate.getTime() - now.getTime();
    const daysLeft = Math.max(0, Math.ceil(diffTime / 86400000));

    if (daysLeft === 0) {
        return createExpiredState(row.expires_at);
    }

    const status: SubscriptionState['status'] =
        normalizedStatus === 'paid' || normalizedStatus === 'active'
            ? 'active'
            : 'trial';

    const plan: SubscriptionState['plan'] =
        normalizedPlanRaw === 'free'
            ? 'free'
            : normalizedPlanRaw === 'basic'
                ? 'basic'
                : normalizedPlanRaw === 'trial'
                    ? 'trial'
                    : 'premium';

    return {
        status,
        daysLeft,
        expiresAt: row.expires_at,
        plan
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
            return createExpiredState(now.toISOString());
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
                if (newSub && newSub.success) {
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

export const getPendingTransactionId = (): string | null => {
    if (typeof window === 'undefined') return null;
    try {
        const value = window.sessionStorage.getItem(PENDING_TX_STORAGE_KEY);
        return value && value.trim() ? value.trim() : null;
    } catch {
        return null;
    }
};

export const clearPendingTransactionId = (): void => {
    if (typeof window === 'undefined') return;
    try {
        window.sessionStorage.removeItem(PENDING_TX_STORAGE_KEY);
    } catch {
        // Ignoré si le stockage de session est indisponible
    }
};

export const processMobileMoneyPayment = async (userId: string, provider: MobileMoneyProvider): Promise<boolean> => {
    const providerValidation = MobileMoneyProviderSchema.safeParse(provider);
    if (!providerValidation.success) {
        console.error("Fournisseur Mobile Money non valide :", provider);
        return false;
    }

    if (isSupabaseConfigured()) {
        try {
            const rawResponse = await apiClient.post<unknown>('init-payment', {
                userId,
                amount: SUBSCRIPTION_COST,
                provider: providerValidation.data
            });

            const parsedResponse = InitPaymentResponseSchema.safeParse(rawResponse);
            if (parsedResponse.success && parsedResponse.data.payment_url) {
                const parsedUrl = new URL(parsedResponse.data.payment_url);
                if (parsedUrl.protocol !== 'https:') {
                    console.error("URL de paiement non sécurisée refusée:", parsedUrl.protocol);
                    return false;
                }
                if (parsedResponse.data.transaction_id && typeof window !== 'undefined') {
                    try {
                        window.sessionStorage.setItem(PENDING_TX_STORAGE_KEY, parsedResponse.data.transaction_id);
                    } catch {
                        // Ignoré si sessionStorage indisponible
                    }
                }
                window.location.href = parsedUrl.toString();
                return true;
            }
        } catch (e: unknown) {
            console.warn("Backend payment init failed:", e);
        }
    }
    console.error("Configuration de paiement manquante (Pas de backend ni de clés API).");
    return false;
};

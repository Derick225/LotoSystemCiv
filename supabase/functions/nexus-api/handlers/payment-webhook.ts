import { createClient } from 'supabase';
import { z } from "zod";
import { corsHeaders } from "../../_shared/cors.ts";

const MIN_PREMIUM_AMOUNT_XOF = 3000;
const SUBSCRIPTION_DAYS = 30;

const CinetPayWebhookSchema = z.object({
    cpm_trans_id: z.string().trim().min(3).max(128),
    cpm_amount: z.union([z.string(), z.number()]).transform((v) => String(v)),
    cpm_currency: z.string().trim().min(3).max(8),
    cpm_custom: z.string().uuid().nullable().optional(),
    cpm_error_message: z.string().optional()
}).passthrough();

export async function handlePaymentWebhook(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    if (!supabaseUrl || !serviceRoleKey) {
      throw new Error("Missing Supabase configuration");
    }

    const supabaseClient = createClient(supabaseUrl, serviceRoleKey);

    let rawData: Record<string, any> = {};
    if (reqBody && typeof (reqBody as any).forEach === "function") {
      (reqBody as FormData).forEach((value, key) => {
        rawData[key] = value;
      });
    } else if (reqBody && typeof reqBody === "object") {
      rawData = reqBody;
    } else {
      const formData = await req.formData().catch(() => new FormData());
      formData.forEach((value, key) => {
        rawData[key] = value;
      });
    }

    const validation = CinetPayWebhookSchema.safeParse(rawData);
    if (!validation.success) {
      return new Response(JSON.stringify({ error: "Invalid webhook payload" }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const data = validation.data;
    const { cpm_trans_id, cpm_amount, cpm_currency, cpm_custom } = data;

    const apikey = Deno.env.get('CINETPAY_API_KEY');
    const site_id = Deno.env.get('CINETPAY_SITE_ID');

    if (!apikey || !site_id) {
      throw new Error("Missing CinetPay config");
    }

    if (typeof rawData.cpm_site_id !== 'string' || rawData.cpm_site_id !== site_id) {
      return new Response(JSON.stringify({ error: "Invalid site id" }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const verifyResponse = await fetch('https://api-checkout.cinetpay.com/v2/payment/check', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        apikey,
        site_id,
        transaction_id: cpm_trans_id,
      }),
      signal: AbortSignal.timeout(12000),
    });

    if (!verifyResponse.ok) {
      throw new Error(`CinetPay verify HTTP error (${verifyResponse.status})`);
    }

    const verifyData = await verifyResponse.json();
    const verifiedStatus = verifyData?.data?.status;
    const verifiedAmount = Number(verifyData?.data?.amount ?? cpm_amount);
    const verifiedCurrency = String(verifyData?.data?.currency ?? cpm_currency).toUpperCase();

    if (
      verifyData.code === '00' &&
      verifiedStatus === 'ACCEPTED' &&
      Number.isFinite(verifiedAmount) &&
      verifiedAmount >= MIN_PREMIUM_AMOUNT_XOF &&
      verifiedCurrency === 'XOF'
    ) {
      const userId = cpm_custom;

      if (userId) {
        // Idempotency guard: ne jamais prolonger deux fois une transaction déjà traitée
        const { data: existingTx } = await supabaseClient
          .from('transactions')
          .select('status')
          .eq('transaction_id', cpm_trans_id)
          .maybeSingle();

        if (existingTx?.status === 'COMPLETED') {
          return new Response(
            JSON.stringify({ message: 'Webhook already processed', idempotent: true }),
            { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
          );
        }

        const now = new Date();
        const { data: existingSub } = await supabaseClient
          .from('subscriptions')
          .select('expires_at, status')
          .eq('user_id', userId)
          .maybeSingle();

        const baseTime =
          existingSub?.expires_at && new Date(existingSub.expires_at).getTime() > now.getTime()
            ? new Date(existingSub.expires_at)
            : now;
        const expiry = new Date(baseTime);
        expiry.setDate(expiry.getDate() + SUBSCRIPTION_DAYS);

        await supabaseClient.from('subscriptions').upsert(
          {
            user_id: userId,
            status: 'paid',
            plan: 'premium',
            start_date: now.toISOString(),
            expires_at: expiry.toISOString(),
            updated_at: now.toISOString(),
          },
          { onConflict: 'user_id' }
        );

        await supabaseClient.from('transactions').upsert(
          {
            transaction_id: cpm_trans_id,
            user_id: userId,
            amount: Math.round(verifiedAmount),
            status: 'COMPLETED',
            provider: 'CINETPAY',
            created_at: now.toISOString(),
          },
          { onConflict: 'transaction_id' }
        );
      }
    } else {
      const userId = cpm_custom;
      if (userId) {
        const parsedAmount = Number(cpm_amount);
        await supabaseClient.from('transactions').upsert(
          {
            transaction_id: cpm_trans_id,
            user_id: userId,
            amount: Number.isFinite(parsedAmount) ? Math.max(0, Math.round(parsedAmount)) : 0,
            status: 'FAILED',
            provider: 'CINETPAY',
            created_at: new Date().toISOString(),
          },
          { onConflict: 'transaction_id' }
        );
      }
    }

    return new Response(
      JSON.stringify({ message: 'Webhook processed' }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 }
    );
  } catch (error: unknown) {
    console.error("[PAYMENT ERROR]", error);
    const message = error instanceof Error ? error.message : "Unknown error";
    return new Response(
      JSON.stringify({ error: message }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 400 }
    );
  }
}

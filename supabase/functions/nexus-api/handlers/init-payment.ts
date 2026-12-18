import { createClient } from "supabase";
import { z } from "zod";
import { corsHeaders } from "../../_shared/cors.ts";

const MIN_PREMIUM_AMOUNT_XOF = 3000;
const MAX_PREMIUM_AMOUNT_XOF = 500000;

const PaymentInitSchema = z.object({
    userId: z.string().uuid().optional(),
    amount: z.number().finite().min(MIN_PREMIUM_AMOUNT_XOF).max(MAX_PREMIUM_AMOUNT_XOF),
    provider: z.enum(['ORANGE', 'MTN', 'WAVE', 'CINETPAY']).optional()
});

export async function handleInitPayment(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !supabaseKey) {
      throw new Error("Configuration Supabase manquante.");
    }

    const authHeader = req.headers.get('Authorization');
    const token = (authHeader || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) {
      return new Response(JSON.stringify({ error: 'Non autorisé.' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 401
      });
    }

    const supabaseClient = createClient(supabaseUrl, supabaseKey);

    let authenticatedUserId: string | null = null;
    const isServiceRole = token === supabaseKey;
    if (!isServiceRole) {
      const { data: { user }, error: authError } = await supabaseClient.auth.getUser(token);
      if (authError || !user || user.is_anonymous) {
        return new Response(JSON.stringify({ error: 'Non autorisé.' }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 401
        });
      }
      authenticatedUserId = user.id;
    }

    const rawBody = reqBody !== undefined ? reqBody : await req.json().catch(() => ({}));
    const validation = PaymentInitSchema.safeParse(rawBody);

    if (!validation.success) {
      return new Response(JSON.stringify({ error: "Invalid payload", details: validation.error.format() }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 400
      });
    }

    const { userId: requestedUserId, amount, provider } = validation.data;
    if (!isServiceRole && requestedUserId && requestedUserId !== authenticatedUserId) {
      return new Response(JSON.stringify({ error: 'Accès interdit pour ce userId.' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 403
      });
    }

    const resolvedUserId = authenticatedUserId ?? requestedUserId;
    if (!resolvedUserId) {
      return new Response(JSON.stringify({ error: 'userId requis.' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 400
      });
    }

    const apikey = Deno.env.get('CINETPAY_API_KEY');
    const site_id = Deno.env.get('CINETPAY_SITE_ID');
    const return_url = Deno.env.get('CINETPAY_RETURN_URL');
    const notify_url = Deno.env.get('CINETPAY_NOTIFY_URL');

    if (!apikey || !site_id || !return_url || !notify_url) {
      throw new Error("Configuration CinetPay manquante dans les secrets d'environnement.");
    }

    const transaction_id = `TX-${Date.now()}-${crypto.randomUUID().substring(0, 8)}`;

    const payload = {
      apikey,
      site_id,
      transaction_id,
      amount: Math.round(amount),
      currency: "XOF",
      description: "Abonnement Premium Nexus Platinum",
      customer_id: resolvedUserId,
      customer_name: "Utilisateur",
      customer_surname: "Premium",
      customer_email: "user@example.com",
      customer_phone_number: "00000000",
      customer_address: "Abidjan",
      customer_city: "Abidjan",
      customer_country: "CI",
      customer_state: "CI",
      customer_zip_code: "225",
      notify_url,
      return_url,
      channels: "ALL",
      custom: resolvedUserId
    };

    const response = await fetch("https://api-checkout.cinetpay.com/v2/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(12000),
    });

    if (!response.ok) {
      throw new Error(`Erreur HTTP CinetPay (${response.status})`);
    }

    const data = await response.json();

    if (data.code === '201' && data.data?.payment_url) {
      try {
        const { error: txPersistError } = await supabaseClient
          .from('transactions')
          .upsert(
            {
              transaction_id,
              payment_token: typeof data.data?.payment_token === 'string' ? data.data.payment_token : null,
              user_id: resolvedUserId,
              amount: Math.round(amount),
              provider: provider ?? 'CINETPAY',
              status: 'PENDING',
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'transaction_id' }
          );
        if (txPersistError) {
          console.warn('[INIT PAYMENT] Failed to persist initial PENDING transaction:', txPersistError);
        }
      } catch (err: unknown) {
        console.warn('[INIT PAYMENT] Failed to persist initial PENDING transaction:', err);
      }

      return new Response(JSON.stringify({ success: true, payment_url: data.data.payment_url, transaction_id }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200
      });
    }

    throw new Error(`CinetPay Error: ${data.message || 'Rejected'}`);
  } catch (error: unknown) {
    console.error("Init Payment Error:", error);
    const message = error instanceof Error ? error.message : "Erreur d'initialisation du paiement";
    return new Response(JSON.stringify({ success: false, error: message }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}

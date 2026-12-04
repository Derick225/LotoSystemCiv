import { createClient, type SupabaseClient, type User } from 'supabase';

export interface EdgeSessionOptions {
  requireAdmin?: boolean;
  allowCronSecret?: boolean;
  allowServiceRole?: boolean;
}

export type EdgeAuthResult =
  | {
      ok: true;
      supabase: SupabaseClient;
      user: User | null;
      isServiceRole: boolean;
    }
  | {
      ok: false;
      response: Response;
    };

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Vérifie de manière centralisée la session appelante sur les Edge Functions protégées :
 * - Jeton Bearer JWT validé via `supabase.auth.getUser(token)`
 * - Ou `service_role` / `x-cron-secret` uniquement lorsque explicitement autorisés
 */
export async function requireEdgeSession(
  req: Request,
  corsHeaders: Record<string, string>,
  options: EdgeSessionOptions = {}
): Promise<EdgeAuthResult> {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!supabaseUrl || !supabaseServiceKey) {
    return {
      ok: false,
      response: new Response(
        JSON.stringify({ error: 'Configuration serveur Supabase manquante.' }),
        {
          status: 500,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        }
      ),
    };
  }

  const supabase = createClient(supabaseUrl, supabaseServiceKey);

  if (options.allowCronSecret) {
    const cronSecret = req.headers.get('x-cron-secret')?.trim();
    if (cronSecret) {
      const { data: verified } = await supabase
        .rpc('verify_cron_secret', { p_secret: cronSecret })
        .catch(() => ({ data: false }));
      if (verified === true) {
        return { ok: true, supabase, user: null, isServiceRole: true };
      }
    }
  }

  const authHeader = req.headers.get('Authorization') || req.headers.get('authorization');
  if (!authHeader || !/^Bearer\s+/i.test(authHeader)) {
    return {
      ok: false,
      response: new Response(
        JSON.stringify({ error: 'Non autorisé: Token JWT manquant ou invalide' }),
        {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        }
      ),
    };
  }

  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    return {
      ok: false,
      response: new Response(
        JSON.stringify({ error: 'Non autorisé: Token JWT manquant ou invalide' }),
        {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        }
      ),
    };
  }

  if (options.allowServiceRole && constantTimeEqual(token, supabaseServiceKey)) {
    return { ok: true, supabase, user: null, isServiceRole: true };
  }

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser(token);

  if (authError || !user) {
    return {
      ok: false,
      response: new Response(
        JSON.stringify({ error: 'Non autorisé: Token JWT manquant ou invalide' }),
        {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        }
      ),
    };
  }

  if (options.requireAdmin && user.app_metadata?.role !== 'admin') {
    return {
      ok: false,
      response: new Response(
        JSON.stringify({ error: 'Accès refusé: rôle administrateur requis' }),
        {
          status: 403,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        }
      ),
    };
  }

  return { ok: true, supabase, user, isServiceRole: false };
}

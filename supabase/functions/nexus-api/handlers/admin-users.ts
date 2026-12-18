import { createClient } from "supabase";
import { z } from "zod";
import { corsHeaders } from "../../_shared/cors.ts";

const AdminActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("list"),
    page: z.number().int().min(1).max(1000).default(1),
    pageSize: z.number().int().min(1).max(100).default(50),
  }),
  z.object({
    action: z.literal("create"),
    email: z.string().trim().email().max(320),
    role: z.enum(["user", "admin"]).default("user"),
    sendInvite: z.boolean().default(false),
    redirectTo: z.string().url().max(500).optional(),
    subscription: z.object({
      status: z.enum(["active", "trial", "expired", "paid", "suspended"]).default("active"),
      plan: z.string().trim().min(1).max(40).default("premium"),
      expires_at: z.string().datetime(),
    }).optional(),
  }),
  z.object({
    action: z.literal("updateRole"),
    userId: z.string().uuid(),
    role: z.enum(["user", "admin"]),
  }),
  z.object({
    action: z.literal("updateSubscription"),
    userId: z.string().uuid(),
    subscription: z.object({
      status: z.enum(["active", "trial", "expired", "paid", "suspended"]),
      plan: z.string().trim().min(1).max(40),
      expires_at: z.string().datetime(),
    }),
  }),
  z.object({
    action: z.literal("delete"),
    userId: z.string().uuid(),
  }),
]);

export async function handleAdminUsers(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    if (!supabaseUrl || !serviceRoleKey) {
      throw new Error('Configuration Supabase manquante.');
    }

    const supabaseClient = createClient(supabaseUrl, serviceRoleKey);

    // Verify admin access
    const authHeader = req.headers.get('Authorization');
    const token = (authHeader || '').replace(/^Bearer\s+/i, '').trim();
    if (!token) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 401,
      });
    }

    const { data: { user }, error: userError } = await supabaseClient.auth.getUser(token);

    if (userError || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 401,
      });
    }

    // Check if user is admin
    if (user.app_metadata?.role !== 'admin') {
      return new Response(JSON.stringify({ error: 'Forbidden' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 403,
      });
    }

    const rawBody = (
      reqBody !== undefined && typeof reqBody === 'object' && reqBody !== null
        ? reqBody
        : await req.json().catch(() => ({}))
    ) as Record<string, unknown>;

    const resolvedSubAction =
      typeof rawBody.subAction === 'string'
        ? rawBody.subAction
        : typeof rawBody.action === 'string' && rawBody.action !== 'admin-users'
          ? rawBody.action
          : undefined;

    const validation = AdminActionSchema.safeParse({
      ...rawBody,
      action: resolvedSubAction,
    });

    if (!validation.success) {
      return new Response(
        JSON.stringify({ error: "Invalid Action payload", details: validation.error.format() }),
        {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 400,
        }
      );
    }

    const params = validation.data;

    if (params.action === 'list') {
      const { data: users, error: listError } = await supabaseClient.auth.admin.listUsers({
        page: params.page,
        perPage: params.pageSize,
      });
      if (listError) throw listError;

      const paginatedUsersList = users.users;

      const { data: subs, error: subsError } = await supabaseClient
        .from('subscriptions')
        .select('*');
      if (subsError) throw subsError;

      type SubscriptionRow = {
        user_id: string;
        status: string;
        plan: string;
        expires_at: string;
      };
      const subMap = new Map(
        ((subs || []) as SubscriptionRow[]).map((s) => [s.user_id, s])
      );

      const combinedUsers = paginatedUsersList.map((u) => {
        const sub = subMap.get(u.id);
        return {
          id: u.id,
          email: u.email,
          last_sign_in: u.last_sign_in_at,
          created_at: u.created_at,
          role: u.app_metadata?.role || 'user',
          subscription: sub || null,
        };
      });

      return new Response(
        JSON.stringify({
          users: combinedUsers,
          total: users.total || 0,
          page: params.page,
          pageSize: params.pageSize,
        }),
        {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 200,
        }
      );
    }

    if (params.action === 'create') {
      const normalizedEmail = params.email.toLowerCase();
      const nowIso = new Date().toISOString();

      let safeRedirectTo: string | undefined;
      if (params.redirectTo) {
        try {
          const parsedUrl = new URL(params.redirectTo);
          const isAllowedProto =
            parsedUrl.protocol === 'https:' ||
            (parsedUrl.protocol === 'http:' &&
              (parsedUrl.hostname === 'localhost' || parsedUrl.hostname === '127.0.0.1'));
          if (isAllowedProto) {
            safeRedirectTo = parsedUrl.toString();
          }
        } catch {
          safeRedirectTo = undefined;
        }
      }

      let createdUser: {
        id: string;
        email?: string | null;
        last_sign_in_at?: string | null;
        created_at?: string | null;
        app_metadata?: Record<string, unknown>;
      } | undefined;
      let inviteSent = false;
      let inviteErrorMessage: string | undefined;

      if (params.sendInvite && typeof supabaseClient.auth.admin.inviteUserByEmail === 'function') {
        const { data: invitedData, error: inviteError } =
          await supabaseClient.auth.admin.inviteUserByEmail(normalizedEmail, {
            ...(safeRedirectTo ? { redirectTo: safeRedirectTo } : {}),
            data: { invited_role: params.role },
          });

        if (!inviteError && invitedData?.user) {
          createdUser = invitedData.user;
          inviteSent = true;
          await supabaseClient.auth.admin.updateUserById(invitedData.user.id, {
            app_metadata: { role: params.role },
          });
        } else if (inviteError) {
          const msg = inviteError.message || 'Invitation impossible';
          const isConflict =
            msg.toLowerCase().includes('already') || msg.toLowerCase().includes('exists');
          if (isConflict) {
            return new Response(JSON.stringify({ error: msg }), {
              headers: { ...corsHeaders, 'Content-Type': 'application/json' },
              status: 409,
            });
          }
          inviteErrorMessage = msg;
        }
      }

      if (!createdUser) {
        const { data: createdData, error: createError } = await supabaseClient.auth.admin.createUser({
          email: normalizedEmail,
          email_confirm: true,
          app_metadata: { role: params.role },
        });

        if (createError) {
          const msg = createError.message || 'Création utilisateur refusée';
          const isConflict = msg.toLowerCase().includes('already') || msg.toLowerCase().includes('exists');
          return new Response(JSON.stringify({ error: msg }), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            status: isConflict ? 409 : 400,
          });
        }

        createdUser = createdData?.user ?? undefined;
      }

      if (!createdUser) {
        throw new Error("Échec de création de l'utilisateur dans Supabase Auth.");
      }

      let persistedSub: { status: string; plan: string; expires_at: string } | null = null;
      if (params.subscription) {
        const { error: subError } = await supabaseClient
          .from('subscriptions')
          .upsert(
            {
              user_id: createdUser.id,
              status: params.subscription.status,
              plan: params.subscription.plan,
              expires_at: params.subscription.expires_at,
              start_date: nowIso,
              updated_at: nowIso,
            },
            { onConflict: 'user_id' }
          );
        if (subError) throw subError;
        persistedSub = {
          status: params.subscription.status,
          plan: params.subscription.plan,
          expires_at: params.subscription.expires_at,
        };
      }

      return new Response(
        JSON.stringify({
          success: true,
          inviteSent,
          ...(inviteErrorMessage ? { inviteError: inviteErrorMessage } : {}),
          user: {
            id: createdUser.id,
            email: createdUser.email || normalizedEmail,
            last_sign_in: createdUser.last_sign_in_at || null,
            created_at: createdUser.created_at || nowIso,
            role: (createdUser.app_metadata?.role as 'admin' | 'user') || params.role,
            subscription: persistedSub,
          },
        }),
        {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 201,
        }
      );
    }

    if (params.action === 'updateRole') {
      if (params.userId === user.id && params.role !== 'admin') {
        return new Response(
          JSON.stringify({ error: 'Impossible de rétrograder votre propre rôle administrateur.' }),
          {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            status: 400,
          }
        );
      }

      const { error: updateError } = await supabaseClient.auth.admin.updateUserById(params.userId, {
        app_metadata: { role: params.role },
      });

      if (updateError) throw updateError;

      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    if (params.action === 'updateSubscription') {
      const nowIso = new Date().toISOString();
      const { error: subError } = await supabaseClient
        .from('subscriptions')
        .upsert(
          {
            user_id: params.userId,
            status: params.subscription.status,
            plan: params.subscription.plan,
            expires_at: params.subscription.expires_at,
            updated_at: nowIso,
          },
          { onConflict: 'user_id' }
        );

      if (subError) throw subError;

      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    if (params.action === 'delete') {
      if (params.userId === user.id) {
        return new Response(
          JSON.stringify({ error: 'Impossible de supprimer votre propre compte administrateur.' }),
          {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            status: 400,
          }
        );
      }

      const { error: deleteError } = await supabaseClient.auth.admin.deleteUser(params.userId);
      if (deleteError) throw deleteError;

      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    return new Response(JSON.stringify({ error: 'Invalid action' }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    });
  } catch (error: unknown) {
    console.error("[ADMIN ERROR]", error);
    const message = error instanceof Error ? error.message : 'Erreur interne administration';
    return new Response(JSON.stringify({ error: message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 500,
    });
  }
}

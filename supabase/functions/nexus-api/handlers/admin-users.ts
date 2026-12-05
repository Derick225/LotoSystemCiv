import { createClient } from "supabase";
import { z } from "zod";
import { corsHeaders } from "../../_shared/cors.ts";

const SubscriptionPayloadSchema = z.object({
  status: z.enum(["active", "trial", "expired", "suspended", "paid"]),
  plan: z.enum(["basic", "trial", "premium", "free"]),
  expires_at: z.string().min(1),
});

const AdminActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list"), page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(200).default(50) }),
  z.object({
    action: z.literal("create"),
    email: z.string().email(),
    role: z.enum(["admin", "user"]).default("user"),
    subscription: SubscriptionPayloadSchema.optional(),
  }),
  z.object({ action: z.literal("updateRole"), userId: z.string().uuid(), role: z.enum(["admin", "user"]) }),
  z.object({
    action: z.literal("updateSubscription"),
    userId: z.string().uuid(),
    subscription: SubscriptionPayloadSchema,
  }),
  z.object({ action: z.literal("delete"), userId: z.string().uuid() })
]);

export async function handleAdminUsers(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    // Verify admin access
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            status: 401,
        });
    }

    const token = authHeader.replace('Bearer ', '');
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

    const rawBody = reqBody || await req.json();
    const resolvedAction =
      rawBody?.subAction ||
      (rawBody?.action && rawBody.action !== 'admin-users' ? rawBody.action : undefined);
    const validation = AdminActionSchema.safeParse({
      ...(rawBody && typeof rawBody === 'object' ? rawBody : {}),
      action: resolvedAction,
    });

    if (!validation.success) {
        return new Response(JSON.stringify({ error: "Invalid Action payload", details: validation.error.format() }), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            status: 400
        });
    }

    const params = validation.data;

    if (params.action === 'list') {
      // Implementation with pagination
      const { data: users, error: listError } = await supabaseClient.auth.admin.listUsers({
        page: params.page,
        perPage: params.pageSize
      });
      if (listError) throw listError;

      const paginatedUsersList = users.users;

      const { data: subs, error: subsError } = await supabaseClient
        .from('subscriptions')
        .select('*');
      if (subsError) throw subsError;

      const subMap = new Map(subs.map(s => [s.user_id, s]));

      const combinedUsers = paginatedUsersList.map(u => {
        const sub = subMap.get(u.id);
        return {
          id: u.id,
          email: u.email,
          last_sign_in: u.last_sign_in_at,
          created_at: u.created_at,
          role: u.app_metadata?.role || 'user',
          subscription: sub || null
        };
      });

      return new Response(JSON.stringify({ 
        users: combinedUsers,
        total: users.total || 0,
        page: params.page,
        pageSize: params.pageSize
      }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    if (params.action === 'create') {
      const normalizedEmail = params.email.trim().toLowerCase();
      const { data: createdData, error: createError } = await supabaseClient.auth.admin.createUser({
        email: normalizedEmail,
        email_confirm: true,
        app_metadata: { role: params.role },
      });
      if (createError) throw createError;
      if (!createdData?.user) throw new Error("Échec création utilisateur Supabase.");

      let savedSubscription = params.subscription || null;
      if (params.subscription) {
        const { error: subError } = await supabaseClient
          .from('subscriptions')
          .upsert(
            {
              user_id: createdData.user.id,
              status: params.subscription.status,
              plan: params.subscription.plan,
              expires_at: params.subscription.expires_at,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'user_id' }
          );
        if (subError) throw subError;
      }

      return new Response(JSON.stringify({
        success: true,
        user: {
          id: createdData.user.id,
          email: createdData.user.email || normalizedEmail,
          last_sign_in: createdData.user.last_sign_in_at || '',
          created_at: createdData.user.created_at,
          role: params.role,
          subscription: savedSubscription,
        }
      }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    if (params.action === 'updateRole') {
      if (params.userId === user.id && params.role !== 'admin') {
        return new Response(JSON.stringify({ error: 'Impossible de rétrograder votre propre compte administrateur.' }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 400,
        });
      }

      const { error: updateError } = await supabaseClient.auth.admin.updateUserById(params.userId, {
        app_metadata: { role: params.role }
      });
        
      if (updateError) throw updateError;

      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    if (params.action === 'updateSubscription') {
      const { error: subError } = await supabaseClient
        .from('subscriptions')
        .upsert(
          {
            user_id: params.userId,
            status: params.subscription.status,
            plan: params.subscription.plan,
            expires_at: params.subscription.expires_at,
            updated_at: new Date().toISOString(),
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
        return new Response(JSON.stringify({ error: 'Impossible de supprimer votre propre compte administrateur.' }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          status: 400,
        });
      }

      const { error: deleteError } = await supabaseClient.auth.admin.deleteUser(params.userId);
      if (deleteError) throw deleteError;

      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    throw new Error('Invalid action');

  } catch (error: unknown) {
    console.error("[ADMIN ERROR]", error);
    const message = error instanceof Error ? error.message : String(error);
    return new Response(JSON.stringify({ error: message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    });
  }
}

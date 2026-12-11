import { createClient } from 'supabase';
import { z } from 'zod';
import { corsHeaders } from '../../_shared/cors.ts';
import {
  CANONICAL_GENE_KEYS,
  FORENSIC_MODEL_VERSION,
  canonicalizeGeneWeights,
  createUniformGeneWeights,
} from '../../_shared/forensic-learning-engine.ts';
import { resolveCanonicalDrawName } from '../../_shared/lotobonheur-parser.ts';

const RLHFRequestSchema = z.object({
  predictionId: z.string().uuid(),
  rating: z.enum(['Visionnaire', 'Performante', 'Incohérente', 'Échec total']),
  drawName: z.string(),
  actualHits: z.number().optional(),
  user_comment: z.string().optional(),
});

export async function handleProcessRlhf(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!supabaseUrl || !supabaseKey) {
      throw new Error('Configuration Supabase manquante.');
    }

    const supabase = createClient(supabaseUrl, supabaseKey);

    // Auth Check strict
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Non autorisé.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser(token);

    if (authError || !user) {
      return new Response(JSON.stringify({ error: 'Non autorisé.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const body = reqBody || (await req.json().catch(() => ({})));
    const validation = RLHFRequestSchema.safeParse(body);

    if (!validation.success) {
      return new Response(JSON.stringify({ error: 'Invalid RLHF payload', details: validation.error.format() }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 400,
      });
    }

    const { predictionId, rating, drawName: rawDrawName, actualHits, user_comment } = validation.data;
    const drawName = resolveCanonicalDrawName(rawDrawName) || rawDrawName.trim();

    // 1. Enregistrer le feedback dans la table predictions (strictement limité au propriétaire)
    const { error: updateError } = await supabase
      .from('predictions')
      .update({
        feedback: {
          userRating: rating,
          userComment: user_comment,
          actualHits,
          processedAt: new Date().toISOString(),
        },
      })
      .eq('id', predictionId)
      .eq('user_id', user.id);

    if (updateError) {
      console.error('Erreur lors de la mise à jour de la prédiction:', updateError);
    }

    // 2. Ajuster les poids globaux sur model_weights_config (réservé administrateur pour éviter l'empoisonnement)
    let globalWeightsUpdated = false;
    const isAdmin = user.app_metadata?.role === 'admin';

    if (isAdmin) {
      const { data: configRow } = await supabase
        .from('model_weights_config')
        .select('weights, weight_version')
        .eq('draw_name', drawName)
        .maybeSingle();

      const expectedVersion = typeof configRow?.weight_version === 'number' ? configRow.weight_version : null;
      const baseWeights = configRow?.weights
        ? canonicalizeGeneWeights(configRow.weights, { drawName })
        : createUniformGeneWeights({ drawName });

      const scale = 1.0 / Math.sqrt(CANONICAL_GENE_KEYS.length);
      const ratingDeltas: Record<string, number> = {
        Visionnaire: scale * Math.exp(-1.0),
        Performante: scale * Math.exp(-2.0),
        Incohérente: -scale * Math.exp(-1.0),
        'Échec total': -scale * Math.exp(-0.5),
      };
      const adjustment = ratingDeltas[rating] || 0.0;

      if (Math.abs(adjustment) > 0) {
        const { data: predRow } = await supabase
          .from('predictions')
          .select('weights_used')
          .eq('id', predictionId)
          .maybeSingle();

        const predDna = (predRow?.weights_used as Record<string, unknown> | null) || null;
        const candidateWeights: Record<string, number> = { ...baseWeights };

        for (const key of CANONICAL_GENE_KEYS) {
          const predWeight = predDna ? Number(predDna[key] ?? 0) : baseWeights[key];
          const directionalFactor = Number.isFinite(predWeight) ? Math.tanh(predWeight * CANONICAL_GENE_KEYS.length) : 1.0;
          candidateWeights[key] = baseWeights[key] * Math.exp(adjustment * directionalFactor);
        }

        const normalized = canonicalizeGeneWeights(candidateWeights, { drawName });
        const nowIso = new Date().toISOString();

        if (expectedVersion !== null) {
          const { data: updatedRows, error: weightErr } = await supabase
            .from('model_weights_config')
            .update({
              weights: normalized,
              weight_version: expectedVersion + 1,
              model_version: FORENSIC_MODEL_VERSION,
              updated_at: nowIso,
            })
            .eq('draw_name', drawName)
            .eq('weight_version', expectedVersion)
            .select('weight_version');
          if (!weightErr && updatedRows && updatedRows.length > 0) {
            globalWeightsUpdated = true;
          }
        } else {
          const { error: upsertErr } = await supabase.from('model_weights_config').upsert(
            {
              draw_name: drawName,
              weights: normalized,
              weight_version: 1,
              model_version: FORENSIC_MODEL_VERSION,
              updated_at: nowIso,
            },
            { onConflict: 'draw_name' }
          );
          if (!upsertErr) globalWeightsUpdated = true;
        }
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        globalWeightsUpdated,
        message: 'Feedback RLHF traité avec succès.',
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error: any) {
    console.error('RLHF Error:', error);
    return new Response(JSON.stringify({ success: false, error: error?.message || 'Unknown error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}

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
  rating: z.enum(['Visionnaire', 'Performante', 'Standard', 'Incohérente', 'Échec total']),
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
    const isAdmin = user.app_metadata?.role === 'admin';

    // Vérification stricte d'appartenance (ou admin) et chargement des poids figés pré-tirage
    const { data: predRow, error: predFetchError } = await supabase
      .from('predictions')
      .select('id, user_id, prediction')
      .eq('id', predictionId)
      .maybeSingle();

    if (predFetchError) {
      throw new Error(`Erreur lecture prédiction: ${predFetchError.message}`);
    }
    if (!predRow) {
      return new Response(JSON.stringify({ error: 'Prédiction introuvable.' }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    if (!isAdmin && predRow.user_id && predRow.user_id !== user.id) {
      return new Response(JSON.stringify({ error: 'Accès refusé: prédiction appartenant à un autre utilisateur.' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // 1. Enregistrer le feedback dans la table predictions (limité au propriétaire ou admin vérifié)
    let updateQuery = supabase
      .from('predictions')
      .update({
        feedback: {
          userRating: rating,
          userComment: user_comment,
          actualHits,
          processedAt: new Date().toISOString(),
        },
      })
      .eq('id', predictionId);
    if (!isAdmin) {
      updateQuery = updateQuery.eq('user_id', user.id);
    }
    const { error: updateError } = await updateQuery;

    if (updateError) {
      console.error('Erreur lors de la mise à jour de la prédiction:', updateError);
    }

    // 2. Ajuster les poids globaux sur model_weights_config (réservé administrateur, bloqué si prudence_mode_active)
    let globalWeightsUpdated = false;
    let prudenceLocked = false;

    if (isAdmin) {
      const { data: configRow } = await supabase
        .from('model_weights_config')
        .select('weights, weight_version, model_version, sigmoid_slope, sigmoid_intercept, boosting_multiplier, prudence_mode_active')
        .eq('draw_name', drawName)
        .maybeSingle();

      prudenceLocked = configRow?.prudence_mode_active === true;
      const expectedVersion = typeof configRow?.weight_version === 'number' ? configRow.weight_version : null;
      const baseWeights = configRow?.weights
        ? canonicalizeGeneWeights(configRow.weights, { drawName })
        : createUniformGeneWeights({ drawName });

      const scale = 1.0 / Math.sqrt(CANONICAL_GENE_KEYS.length);
      const ratingDeltas: Record<string, number> = {
        Visionnaire: scale * Math.exp(-1.0),
        Performante: scale * Math.exp(-2.0),
        Standard: 0.0,
        Incohérente: -scale * Math.exp(-1.0),
        'Échec total': -scale * Math.exp(-0.5),
      };
      const adjustment = ratingDeltas[rating] ?? 0.0;

      if (!prudenceLocked && Math.abs(adjustment) > 0) {
        const predJson = (predRow.prediction as Record<string, any> | null) || null;
        let predDna: Record<string, unknown> | null =
          (predJson?.decisionDna as Record<string, unknown> | null) ||
          (predJson?.walkForwardCalibration?.channelWeights as Record<string, unknown> | null) ||
          null;

        if (!predDna) {
          const { data: snapRow } = await supabase
            .from('prediction_snapshots')
            .select('decision_dna')
            .eq('id', predictionId)
            .maybeSingle();
          predDna = (snapRow?.decision_dna as Record<string, unknown> | null) || null;
        }

        const candidateWeights: Record<string, number> = { ...baseWeights };

        for (const key of CANONICAL_GENE_KEYS) {
          const predWeight = predDna ? Number(predDna[key] ?? 0) : baseWeights[key];
          const directionalFactor = Number.isFinite(predWeight)
            ? Math.tanh(predWeight * CANONICAL_GENE_KEYS.length)
            : 1.0;
          candidateWeights[key] = baseWeights[key] * Math.exp(adjustment * directionalFactor);
        }

        const normalized = canonicalizeGeneWeights(candidateWeights, { drawName });
        const nowIso = new Date().toISOString();

        const configMetaPreserve: Record<string, unknown> = {};
        if (typeof configRow?.sigmoid_slope === 'number') configMetaPreserve.sigmoid_slope = configRow.sigmoid_slope;
        if (typeof configRow?.sigmoid_intercept === 'number') configMetaPreserve.sigmoid_intercept = configRow.sigmoid_intercept;
        if (typeof configRow?.boosting_multiplier === 'number') configMetaPreserve.boosting_multiplier = configRow.boosting_multiplier;
        if (typeof configRow?.prudence_mode_active === 'boolean') configMetaPreserve.prudence_mode_active = configRow.prudence_mode_active;

        if (expectedVersion !== null) {
          const { data: updatedRows, error: weightErr } = await supabase
            .from('model_weights_config')
            .update({
              ...configMetaPreserve,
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
              ...configMetaPreserve,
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
        prudenceLocked,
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

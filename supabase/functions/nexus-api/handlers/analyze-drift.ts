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

// Schéma de validation pour déclencher l'analyse de dérive
const DriftAnalysisSchema = z.object({
  drawName: z.string().default('Global'),
  userId: z.string().uuid().optional(),
});

export async function handleAnalyzeDrift(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !supabaseKey) throw new Error('Config Supabase manquante');

    const supabase = createClient(supabaseUrl, supabaseKey);

    // Auth Check strict (system/cron, admin ou user en lecture seule)
    let isSystemOrAdmin = false;
    const cronSecret = req.headers.get('x-cron-secret');
    if (cronSecret) {
      const { data: verified } = await supabase
        .rpc('verify_cron_secret', { p_secret: cronSecret })
        .catch(() => ({ data: false }));
      if (verified === true) isSystemOrAdmin = true;
    }

    if (!isSystemOrAdmin) {
      const authHeader = req.headers.get('Authorization');
      if (!authHeader) {
        return new Response(JSON.stringify({ error: 'Non autorisé.' }), {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }

      const token = authHeader.replace(/^Bearer\s+/i, '').trim();
      if (token === supabaseKey) {
        isSystemOrAdmin = true;
      } else {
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
        isSystemOrAdmin = user.app_metadata?.role === 'admin';
      }
    }

    const body = reqBody || (await (req.method === 'POST' ? req.json().catch(() => ({})) : {}));
    const validation = DriftAnalysisSchema.safeParse(body);

    if (!validation.success) {
      return new Response(JSON.stringify({ error: 'Invalid payload', details: validation.error.format() }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 400,
      });
    }

    const drawName = resolveCanonicalDrawName(validation.data.drawName) || validation.data.drawName.trim();

    // 1. Récupération de l'historique d'audit (Forensic Reports)
    const { data: reports, error: reportError } = await supabase
      .from('forensic_reports')
      .select('report_data, draw_date')
      .eq('draw_name', drawName)
      .order('draw_date', { ascending: false })
      .limit(20);

    if (reportError) throw reportError;

    if (!reports || reports.length < 10) {
      return new Response(
        JSON.stringify({
          success: true,
          driftDetected: false,
          message: "Historique d'audit insuffisant pour détecter une dérive.",
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // 2. Traitement des métriques (Séparation Récent vs Ligne de base)
    const recentWindow = reports.slice(0, 5);
    const baselineWindow = reports.slice(5);

    const getAverageMetric = (window: Array<{ report_data: Record<string, number> }>, metricKey: string) => {
      if (window.length === 0) return 0;
      const sum = window.reduce((acc, rep) => acc + (rep.report_data?.[metricKey] || 0), 0);
      return sum / window.length;
    };

    const recentDivergence =
      getAverageMetric(recentWindow, 'continuousLoss') || getAverageMetric(recentWindow, 'scoreDivergence');
    const baselineDivergence =
      getAverageMetric(baselineWindow, 'continuousLoss') || getAverageMetric(baselineWindow, 'scoreDivergence');

    const recentMatches = getAverageMetric(recentWindow, 'matches');
    const baselineMatches = getAverageMetric(baselineWindow, 'matches');

    // 3. Détection continue de la Dérive (Zéro seuil binaire)
    const divergenceRatio = baselineDivergence > 0 ? (recentDivergence - baselineDivergence) / baselineDivergence : 0;
    const matchesRatio = baselineMatches > 0 ? (recentMatches - baselineMatches) / baselineMatches : 0;

    const driftSeverity = Math.max(0, divergenceRatio) * 1.5 + Math.max(0, -matchesRatio) * 2.0;
    const driftProbability = 1.0 / (1.0 + Math.exp(-8.0 * (driftSeverity - 0.2)));
    const isDrifting = driftProbability > Math.exp(-1.0);

    let adjustmentLog: Record<string, any> | null = null;
    let oldWeights: Record<string, number> | null = null;
    let newWeights: Record<string, number> | null = null;
    let weightsAdjusted = false;

    // 4. Ajustement Dynamique sur la source canonique `model_weights_config` (réservé admin/système)
    if (isDrifting && isSystemOrAdmin) {
      const { data: configRow } = await supabase
        .from('model_weights_config')
        .select('weights, weight_version')
        .eq('draw_name', drawName)
        .maybeSingle();

      const expectedVersion = typeof configRow?.weight_version === 'number' ? configRow.weight_version : null;
      const baseCanonical = configRow?.weights
        ? canonicalizeGeneWeights(configRow.weights, { drawName })
        : createUniformGeneWeights({ drawName });

      oldWeights = { ...baseCanonical };
      const candidateWeights: Record<string, number> = { ...baseCanonical };

      // Correction différentiable proportionnelle à driftProbability sur les 25 gènes canoniques
      const scale = 1.0 / Math.sqrt(CANONICAL_GENE_KEYS.length);
      const penalty = Math.exp(-scale * driftProbability);
      const boost = Math.exp(scale * driftProbability);

      candidateWeights['frequency'] = (candidateWeights['frequency'] || 0) * penalty;
      candidateWeights['gap'] = (candidateWeights['gap'] || 0) * penalty;
      candidateWeights['momentum'] = (candidateWeights['momentum'] || 0) * boost;
      candidateWeights['inter_monthly_resonance'] = (candidateWeights['inter_monthly_resonance'] || 0) * boost;

      newWeights = canonicalizeGeneWeights(candidateWeights, { drawName });
      const nowIso = new Date().toISOString();

      if (expectedVersion !== null) {
        const { data: updatedRows, error: updateErr } = await supabase
          .from('model_weights_config')
          .update({
            weights: newWeights,
            weight_version: expectedVersion + 1,
            model_version: FORENSIC_MODEL_VERSION,
            updated_at: nowIso,
          })
          .eq('draw_name', drawName)
          .eq('weight_version', expectedVersion)
          .select('weight_version');

        if (!updateErr && updatedRows && updatedRows.length > 0) {
          weightsAdjusted = true;
        }
      } else {
        const { error: upsertErr } = await supabase.from('model_weights_config').upsert(
          {
            draw_name: drawName,
            weights: newWeights,
            weight_version: 1,
            model_version: FORENSIC_MODEL_VERSION,
            updated_at: nowIso,
          },
          { onConflict: 'draw_name' }
        );
        if (!upsertErr) weightsAdjusted = true;
      }

      if (weightsAdjusted) {
        const { data: logEntry } = await supabase
          .from('learning_logs')
          .insert({
            draw_name: drawName,
            previous_fitness: baselineDivergence,
            new_fitness: recentDivergence,
            improvement_delta: `DriftDetected: RatioDivergence=${(divergenceRatio * 100).toFixed(1)}%`,
            applied_weights: newWeights,
          })
          .select()
          .single();

        adjustmentLog = logEntry;
      }
    }

    return new Response(
      JSON.stringify({
        success: true,
        driftDetected: isDrifting,
        driftProbability: parseFloat(driftProbability.toFixed(4)),
        metrics: {
          baseline: { divergence: baselineDivergence.toFixed(2), matches: baselineMatches.toFixed(2) },
          recent: { divergence: recentDivergence.toFixed(2), matches: recentMatches.toFixed(2) },
        },
        weightsAdjusted,
        oldWeights,
        newWeights,
        logId: adjustmentLog?.id ?? null,
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    const err = error as Error;
    console.error('Analyze Drift Error:', err);
    return new Response(JSON.stringify({ success: false, error: err.message || 'Unknown error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}

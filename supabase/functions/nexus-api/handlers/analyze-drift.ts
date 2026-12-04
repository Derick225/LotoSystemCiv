import { z } from "zod";
import { corsHeaders } from "../../_shared/cors.ts";
import { requireEdgeSession } from "../../_shared/auth.ts";
import { CANONICAL_ALGO_KEYS, normalizeCanonicalWeights } from "../../_shared/algo-keys.ts";

// Schéma de validation pour déclencher l'analyse de dérive
const DriftAnalysisSchema = z.object({
    drawName: z.string().default('Global'),
    userId: z.string().uuid().optional()
});

export async function handleAnalyzeDrift(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  const auth = await requireEdgeSession(req, corsHeaders, { allowServiceRole: true });
  if (!auth.ok) {
    return auth.response;
  }

  try {
    const body = reqBody || await (req.method === 'POST' ? req.json().catch(() => ({})) : {});
    const validation = DriftAnalysisSchema.safeParse(body);
    
    if (!validation.success) {
        return new Response(JSON.stringify({ error: "Invalid payload", details: validation.error.format() }), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            status: 400
        });
    }

    const { drawName } = validation.data;
    const { supabase } = auth;

    // 1. Récupération de l'historique d'audit (Forensic Reports)
    const { data: reports, error: reportError } = await supabase
        .from('forensic_reports')
        .select('report_data, draw_date')
        .eq('draw_name', drawName)
        .order('draw_date', { ascending: false })
        .limit(20);

    if (reportError) throw reportError;
    
    if (!reports || reports.length < 10) {
        return new Response(JSON.stringify({ 
            success: true, 
            driftDetected: false,
            message: "Historique d'audit insuffisant pour détecter une dérive." 
        }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    // 2. Traitement des métriques (Séparation Récent vs Ligne de base)
    const recentWindow = reports.slice(0, 5);
    const baselineWindow = reports.slice(5);

    const getAverageMetric = (window: Array<{ report_data: Record<string, number> }>, metricKey: string) => {
        if (window.length === 0) return 0;
        const sum = window.reduce((acc, rep) => acc + (rep.report_data[metricKey] || 0), 0);
        return sum / window.length;
    };

    const recentDivergence = getAverageMetric(recentWindow, 'continuousLoss') || getAverageMetric(recentWindow, 'scoreDivergence');
    const baselineDivergence = getAverageMetric(baselineWindow, 'continuousLoss') || getAverageMetric(baselineWindow, 'scoreDivergence');
    
    const recentMatches = getAverageMetric(recentWindow, 'matches');
    const baselineMatches = getAverageMetric(baselineWindow, 'matches');

    // 3. Détection de la Dérive par sigmoïde continue (Zéro transition binaire sèche)
    const divergenceRatio = baselineDivergence > 0 ? (recentDivergence - baselineDivergence) / baselineDivergence : 0;
    const matchesRatio = baselineMatches > 0 ? (recentMatches - baselineMatches) / baselineMatches : 0;

    const driftSeverity = (Math.max(0, divergenceRatio) * 1.5) + (Math.max(0, -matchesRatio) * 2.0);
    const driftProbability = 1.0 / (1.0 + Math.exp(-8.0 * (driftSeverity - 0.2)));

    const isDrifting = driftProbability > Math.exp(-1.0);

    let adjustmentLog = null;
    let oldWeights = null;
    let newWeights: Record<string, number> | null = null;

    // 4. Ajustement Dynamique sur les 25 canaux canoniques AlgoKey
    if (isDrifting) {
        const { data: weightsData } = await supabase
            .from('algo_weights')
            .select('weights')
            .eq('draw_name', drawName)
            .single();

        if (weightsData && weightsData.weights) {
            oldWeights = normalizeCanonicalWeights(weightsData.weights as Record<string, unknown>);
            const working: Record<string, number> = { ...oldWeights };

            const penalty = 1.0 - (0.25 * driftProbability);
            const boost = 1.0 + (0.30 * driftProbability);
            const fallbackWeight = 1.0 / CANONICAL_ALGO_KEYS.length;

            working['frequency'] = Math.max(Math.exp(-4.0), (working['frequency'] || fallbackWeight) * penalty);
            working['gap'] = Math.max(Math.exp(-4.0), (working['gap'] || fallbackWeight) * penalty);
            working['momentum'] = Math.min(1.0, (working['momentum'] || fallbackWeight) * boost);
            working['inter_monthly_resonance'] = Math.min(1.0, (working['inter_monthly_resonance'] || fallbackWeight) * boost);
            working['spectral'] = Math.min(1.0, (working['spectral'] || fallbackWeight) * (1.0 + 0.15 * driftProbability));
            working['gap_pattern'] = Math.min(1.0, (working['gap_pattern'] || fallbackWeight) * (1.0 + 0.15 * driftProbability));

            const normalized = normalizeCanonicalWeights(working);
            const rounded: Record<string, number> = {};
            for (const key of CANONICAL_ALGO_KEYS) {
                rounded[key] = parseFloat(normalized[key].toFixed(6));
            }
            newWeights = rounded;

            // 5. Sauvegarde des nouveaux Poids
            await supabase
                .from('algo_weights')
                .update({ weights: newWeights, updated_at: new Date().toISOString() })
                .eq('draw_name', drawName);

            // 6. Log dans la base de données
            const { data: logEntry } = await supabase
                .from('learning_logs')
                .insert({
                    draw_name: drawName,
                    previous_fitness: baselineDivergence,
                    new_fitness: recentDivergence,
                    improvement_delta: `DriftDetected: RatioDivergence=${(divergenceRatio * 100).toFixed(1)}%`,
                    applied_weights: newWeights
                })
                .select()
                .single();
            
            adjustmentLog = logEntry;
        }
    }

    return new Response(JSON.stringify({ 
        success: true, 
        driftDetected: isDrifting,
        metrics: {
            baseline: { divergence: baselineDivergence.toFixed(2), matches: baselineMatches.toFixed(2) },
            recent: { divergence: recentDivergence.toFixed(2), matches: recentMatches.toFixed(2) }
        },
        weightsAdjusted: isDrifting && newWeights !== null,
        oldWeights,
        newWeights,
        logId: adjustmentLog?.id
    }), { 
        headers: { ...corsHeaders, 'Content-Type': 'application/json' } 
    });

  } catch (error) {
    const err = error as Error;
    console.error("Analyze Drift Error:", err);
    return new Response(JSON.stringify({ success: false, error: err.message || "Unknown error" }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}

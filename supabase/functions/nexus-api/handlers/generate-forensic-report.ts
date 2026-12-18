import { createClient } from "supabase";
import { z } from "zod";
import { corsHeaders } from "../../_shared/cors.ts";
import {
  computeCanonicalExactHitsAndNearMisses,
  computeCanonicalTopologicalLoss,
} from "../../_shared/forensic-learning-engine.ts";
import { analyzeAll90BallsGeneAttributionServer } from "../../_shared/forensic-90ball-audit.ts";

const ForensicReportRequestSchema = z.object({
  drawName: z.string().trim().min(1).max(80),
  actualDraw: z.array(z.number().int().min(1).max(90)).min(1).max(10),
  prediction: z
    .object({
      suggestedNumbers: z.array(z.number().int().min(1).max(90)).optional(),
      candidates: z.array(z.number().int().min(1).max(90)).optional(),
      breakdown: z.record(z.string(), z.record(z.string(), z.number())).optional(),
      walkForwardCalibration: z
        .object({ channelWeights: z.record(z.string(), z.number()).optional() })
        .passthrough()
        .optional(),
      decision_dna: z.record(z.string(), z.number()).optional(),
      confidence: z.number().optional(),
    })
    .passthrough(),
});

// generate-forensic-report: Generates the extensive XAP explainability JSON report
// evaluating ALL 90 balls (winners vs non-winners) and excluding synthetic breakdown keys.
export async function handleGenerateForensicReport(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !supabaseKey) {
      throw new Error("Configuration Supabase manquante.");
    }

    const authHeader = req.headers.get("Authorization");
    const token = (authHeader || "").replace(/^Bearer\s+/i, "").trim();
    if (!token) {
      return new Response(JSON.stringify({ error: "Non autorisé." }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (token !== supabaseKey) {
      const supabase = createClient(supabaseUrl, supabaseKey);
      const {
        data: { user },
        error: authErr,
      } = await supabase.auth.getUser(token);
      if (authErr || !user || user.is_anonymous) {
        return new Response(JSON.stringify({ error: "Non autorisé." }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    const rawBody = reqBody !== undefined ? reqBody : await req.json().catch(() => ({}));
    const validation = ForensicReportRequestSchema.safeParse(rawBody);
    if (!validation.success) {
      return new Response(
        JSON.stringify({
          error: "Missing or invalid required parameters: prediction, actualDraw, drawName",
          details: validation.error.format(),
        }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const { prediction, actualDraw, drawName } = validation.data;

    const matchSummary = computeCanonicalExactHitsAndNearMisses(
      prediction.suggestedNumbers || prediction.candidates || [],
      actualDraw
    );
    const predicted = matchSummary.predictedTop5;
    const actual = matchSummary.actualUnique;

    if (predicted.length === 0 || actual.length === 0) {
      return new Response(JSON.stringify({ error: "No valid predicted or actual numbers found" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 1. Canonical Exact Hits, Near Misses (Z/90Z circular ±1 deduplicated), and Misses
    const hits = matchSummary.exactHits;
    const misses = predicted.length - hits;
    const nearMisses = matchSummary.nearMissCount;
    const nearMissesDetails = matchSummary.nearMissDetails.map((d) => ({
      predicted: d.predicted,
      actual: d.actual,
      diff: d.type === "-1" ? -1 : 1,
    }));

    // 2. Canonical continuous grid/circular topological loss
    const continuousTopologicalLoss = computeCanonicalTopologicalLoss(predicted, actual);

    // 3. Full 90-ball Winners vs Non-Winners gene attribution (excludes synthetic `score`/`total`)
    const breakdown = (prediction.breakdown || {}) as Record<string, Record<string, number>>;
    const decisionDna =
      (prediction.walkForwardCalibration?.channelWeights as Record<string, number> | undefined) ||
      (prediction.decision_dna as Record<string, number> | undefined) ||
      null;

    const geneAutopsy = analyzeAll90BallsGeneAttributionServer({
      actualWinners: actual,
      breakdown,
      decisionDna,
      snapshotHashVerified: null,
    });

    const shapDistribution: Record<string, number> = {};
    if (geneAutopsy.genes.length > 0) {
      // Distribution basée sur la force positive d'attribution (ou activations moyennes des gagnantes)
      const positiveDrivers = geneAutopsy.genes.map((g) => ({
        key: g.key,
        mass: Math.max(0, g.attributionScore) > 0 ? g.attributionScore : Math.max(0, g.meanWinners),
      }));
      const totalMass = positiveDrivers.reduce((acc, g) => acc + g.mass, 0);
      if (totalMass > 0) {
        for (const item of positiveDrivers) {
          shapDistribution[item.key] = parseFloat((item.mass / totalMass).toFixed(4));
        }
      } else {
        const uniformVal = parseFloat((1 / geneAutopsy.genes.length).toFixed(4));
        for (const g of geneAutopsy.genes) shapDistribution[g.key] = uniformVal;
      }
    }

    // 4. Continuous regime divergence probability (C^∞ smooth mapping without magic thresholds)
    const confidence = Number.isFinite(Number(prediction.confidence))
      ? Math.max(0, Math.min(100, Number(prediction.confidence)))
      : 50;
    const confidenceNorm = confidence / 100.0;
    const missRatio = Math.max(0, 1.0 - hits / Math.max(1, predicted.length));
    const pivot = Math.SQRT1_2; // 1/sqrt(2)
    const pLoss = 1.0 / (1.0 + Math.exp(-6.0 * (continuousTopologicalLoss - pivot)));
    const pSurpriseMiss = 1.0 / (1.0 + Math.exp(-6.0 * (confidenceNorm * missRatio - pivot)));
    const regimeDivergenceProbability = 1.0 - (1.0 - pLoss) * (1.0 - pSurpriseMiss);
    const regimeChangeDetected = regimeDivergenceProbability >= 1.0 - Math.exp(-1.0);

    const report = {
      drawName,
      autopsy: {
        accuracy: parseFloat((hits / 5.0).toFixed(4)),
        hits,
        misses,
        nearMisses,
        nearMissesDetails,
        continuousTopologicalLoss: parseFloat(continuousTopologicalLoss.toFixed(4)),
        shapDistribution,
        geneAutopsy,
        regimeDivergenceProbability: parseFloat(regimeDivergenceProbability.toFixed(4)),
        regimeChangeDetected,
      },
      timestamp: Date.now(),
    };

    return new Response(
      JSON.stringify({
        status: "success",
        report,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error: any) {
    return new Response(JSON.stringify({ error: error?.message || "Unknown error" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}

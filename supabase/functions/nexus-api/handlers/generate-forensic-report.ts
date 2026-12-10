import { corsHeaders } from "../../_shared/cors.ts";
import {
  computeCanonicalExactHitsAndNearMisses,
  computeCanonicalTopologicalLoss,
} from "../../_shared/forensic-learning-engine.ts";
import { analyzeAll90BallsGeneAttributionServer } from "../../_shared/forensic-90ball-audit.ts";

// generate-forensic-report: Generates the extensive XAP explainability JSON report
// evaluating ALL 90 balls (winners vs non-winners) and excluding synthetic breakdown keys.
export async function handleGenerateForensicReport(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const body = reqBody || await req.json().catch(() => ({}));
    const { prediction, actualDraw, drawName } = body;

    if (!prediction || !actualDraw || !drawName) {
      return new Response(JSON.stringify({ error: "Missing required parameters: prediction, actualDraw, drawName" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const matchSummary = computeCanonicalExactHitsAndNearMisses(
      prediction.suggestedNumbers || prediction.candidates || [],
      Array.isArray(actualDraw) ? actualDraw : []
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

    // 4. Regime change detection
    const confidence = Number.isFinite(Number(prediction.confidence)) ? Number(prediction.confidence) : 50;
    const regimeChangeDetected = (confidence > 75 && hits === 0) || (continuousTopologicalLoss > 0.8);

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

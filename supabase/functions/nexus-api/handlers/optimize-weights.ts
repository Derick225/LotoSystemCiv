import { corsHeaders } from "../../_shared/cors.ts";
import { createClient } from "supabase";
import {
  CANONICAL_GENE_KEYS,
  FORENSIC_MODEL_VERSION,
  SAMPLE_CYCLE_SCALE,
  buildForcedZeroGeneKeys,
  canonicalizeGeneWeights,
  computeCanonicalTopologicalLoss,
  createUniformGeneWeights,
  reconstructDeterministicGeneScores,
} from "../../_shared/forensic-learning-engine.ts";
import { resolveCanonicalDrawName } from "../../_shared/lotobonheur-parser.ts";

export async function handleOptimizeWeights(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !supabaseKey) throw new Error("Config Supabase manquante");

    const supabase = createClient(supabaseUrl, supabaseKey);

    // Authentification obligatoire : cron-secret, service_role, ou administrateur authentifié
    let isAuthorized = false;
    const cronSecret = req.headers.get("x-cron-secret");
    if (cronSecret) {
      try {
        const { data: verified } = await supabase.rpc("verify_cron_secret", { p_secret: cronSecret });
        if (verified === true) isAuthorized = true;
      } catch {
        isAuthorized = false;
      }
    }
    if (!isAuthorized) {
      const authHeader = req.headers.get("Authorization");
      const token = (authHeader || "").replace(/^Bearer\s+/i, "").trim();
      if (!token) {
        return new Response(JSON.stringify({ error: "Non autorisé: authentification requise" }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (token === supabaseKey) {
        isAuthorized = true;
      } else {
        const {
          data: { user },
          error: authErr,
        } = await supabase.auth.getUser(token);
        if (authErr || !user) {
          return new Response(JSON.stringify({ error: "Non autorisé: jeton invalide" }), {
            status: 401,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        if (user.app_metadata?.role !== "admin") {
          return new Response(JSON.stringify({ error: "Accès refusé: rôle administrateur requis" }), {
            status: 403,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        isAuthorized = true;
      }
    }

    const body = reqBody || (await req.json().catch(() => ({})));
    const { history: reqHistory, currentWeights: reqWeights, rlSignal, drawName: rawDrawName } = body;

    if (!rawDrawName || typeof rawDrawName !== "string") {
      return new Response(JSON.stringify({ error: "Missing drawName parameter" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const drawName = resolveCanonicalDrawName(rawDrawName) || rawDrawName.trim();

    // Fetch history if not provided
    let history = reqHistory;
    if (!history || history.length === 0) {
      const { data, error } = await supabase
        .from("draw_results")
        .select("*")
        .eq("draw_name", drawName)
        .order("date", { ascending: false })
        .limit(100);
      if (error || !data) throw new Error("Impossible de charger l'historique");
      history = data;
    }

    // Fetch current canonical weights & calibration metadata from model_weights_config
    const { data: configRow } = await supabase
      .from("model_weights_config")
      .select("weights, weight_version, model_version, sigmoid_slope, sigmoid_intercept, boosting_multiplier, prudence_mode_active")
      .eq("draw_name", drawName)
      .maybeSingle();

    const expectedVersion = typeof configRow?.weight_version === "number" ? configRow.weight_version : null;

    const currentWeights =
      reqWeights && Object.keys(reqWeights).length > 0
        ? canonicalizeGeneWeights(reqWeights, { drawName, history })
        : configRow?.weights
          ? canonicalizeGeneWeights(configRow.weights, { drawName, history })
          : createUniformGeneWeights({ drawName, history });

    if (configRow?.prudence_mode_active === true) {
      return new Response(
        JSON.stringify({
          status: "prudence_locked",
          prudenceLocked: true,
          optimizedWeights: currentWeights,
          weightVersion: expectedVersion ?? 1,
          modelVersion: configRow?.model_version || FORENSIC_MODEL_VERSION,
        }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const forcedZeroKeys = buildForcedZeroGeneKeys({ drawName, history });
    const allKeys = [...CANONICAL_GENE_KEYS];
    const activeKeys = allKeys.filter((k) => !forcedZeroKeys.has(k));

    const getHurstExponent = (hist: any[]): number => {
      const limit = Math.min(hist.length, 50);
      if (limit < 10) return 0.5;
      const sums = hist.slice(0, limit).map((d) => {
        const winners = d.gagnants || d.winners || [];
        return winners.reduce((a: number, b: number) => a + b, 0);
      });
      const meanVal = sums.reduce((a, b) => a + b, 0) / limit;
      const y = sums.map((s) => s - meanVal);
      let currentSum = 0;
      let maxCum = -Infinity;
      let minCum = Infinity;
      for (let i = 0; i < limit; i++) {
        currentSum += y[i];
        if (currentSum > maxCum) maxCum = currentSum;
        if (currentSum < minCum) minCum = currentSum;
      }
      const R = maxCum - minCum;
      const variance = sums.reduce((sum, s) => sum + Math.pow(s - meanVal, 2), 0) / limit;
      const S = Math.sqrt(variance) || 1.0;
      const rs = Math.max(1.0, S > 0 ? R / S : 1.0);
      const H = Math.log(rs) / Math.log(limit / 2);
      return isNaN(H) || !isFinite(H) ? 0.5 : Math.max(0.15, Math.min(0.85, H));
    };

    const getShannonEntropy = (hist: any[]): number => {
      const freq = new Float32Array(91);
      let total = 0;
      for (const d of hist) {
        const winners = d.gagnants || d.winners || [];
        for (const n of winners) {
          if (n >= 1 && n <= 90) {
            freq[n]++;
            total++;
          }
        }
      }
      if (total === 0) return 0.5;
      let entropy = 0;
      for (let i = 1; i <= 90; i++) {
        if (freq[i] > 0) {
          const p = freq[i] / total;
          entropy -= p * Math.log2(p);
        }
      }
      return entropy / Math.log2(90);
    };

    const computeSignalMatrix = (context: any[]) => {
      const normalizedContext = context.map((d) => ({
        gagnants: d.gagnants || d.winners || [],
        machine: Array.isArray(d.machine) ? d.machine : undefined,
      }));
      const reconstructed = reconstructDeterministicGeneScores(normalizedContext, allKeys);
      const signalMatrix: Record<number, Record<string, number>> = {};
      for (let i = 1; i <= 90; i++) {
        const entry: Record<string, number> = {};
        for (const key of allKeys) {
          entry[key] = Number(reconstructed[key]?.[i - 1] ?? 0);
        }
        signalMatrix[i] = entry;
      }
      return signalMatrix;
    };

    const evaluateWeights = (w: Record<string, number>, folds: any[]): number => {
      const normalized = canonicalizeGeneWeights(w, { drawName, history });
      let totalFitness = 0;

      for (const fold of folds) {
        const { signalMatrix, targets } = fold;
        const candidates: Array<{ n: number; val: number }> = [];

        for (let i = 1; i <= 90; i++) {
          const sig = signalMatrix[i];
          if (!sig) continue;
          let score = 0;
          for (const key of allKeys) {
            score += (sig[key] || 0) * (normalized[key] ?? 0);
          }
          candidates.push({ n: i, val: score });
        }

        candidates.sort((a, b) => b.val - a.val || a.n - b.n);
        const top5 = candidates.slice(0, 5).map((c) => c.n);

        const loss = computeCanonicalTopologicalLoss(top5, targets);
        totalFitness += Math.max(0, 1.0 - loss);
      }

      return totalFitness / (folds.length || 1);
    };

    const folds: any[] = [];
    const foldCount = Math.min(3, Math.floor(history.length / 10));
    for (let k = 0; k < foldCount; k++) {
      const validationSet = history.slice(k, k + 2);
      const trainingContext = history.slice(k + 2, k + 2 + SAMPLE_CYCLE_SCALE * 2);
      if (trainingContext.length > 5 && validationSet.length > 0) {
        const sigMatrix = computeSignalMatrix(trainingContext);
        const targets = validationSet[0]?.gagnants || validationSet[0]?.winners || [];
        if (targets.length > 0) {
          folds.push({ signalMatrix: sigMatrix, targets });
        }
      }
    }

    const H = getHurstExponent(history);
    const entropy = getShannonEntropy(history);
    const baseLearningRate = 1.0 / (Math.max(1, activeKeys.length) * Math.SQRT2);
    const sampleSteepness = Math.sqrt(SAMPLE_CYCLE_SCALE);
    const volatilityDampening = 1.0 / (1.0 + Math.exp(sampleSteepness * (entropy - 1.0 / Math.SQRT2)));
    const rlMultiplier = 1.0 + Math.tanh(Math.abs(Number(rlSignal) || 0));
    const lr = baseLearningRate * (0.5 + H) * volatilityDampening * rlMultiplier;

    let bestWeights = canonicalizeGeneWeights(currentWeights, { drawName, history });

    if (folds.length > 0) {
      let bestFitness = evaluateWeights(bestWeights, folds);

      // Coordinate Descent Optimization (100% deterministic, respecting forcedZeroKeys)
      const epochs = 5;
      for (let epoch = 0; epoch < epochs; epoch++) {
        const dampFactor = 1.0 / (1.0 + epoch);
        for (const key of activeKeys) {
          const originalVal = bestWeights[key] ?? 0;

          const candidatePos = { ...bestWeights };
          candidatePos[key] = Math.max(1.0 / (2.0 * activeKeys.length), originalVal + lr * dampFactor);
          const fitnessPos = evaluateWeights(candidatePos, folds);

          const candidateNeg = { ...bestWeights };
          candidateNeg[key] = Math.max(1.0 / (2.0 * activeKeys.length), originalVal - lr * dampFactor);
          const fitnessNeg = evaluateWeights(candidateNeg, folds);

          if (fitnessPos > bestFitness && fitnessPos >= fitnessNeg) {
            bestWeights = canonicalizeGeneWeights(candidatePos, { drawName, history });
            bestFitness = fitnessPos;
          } else if (fitnessNeg > bestFitness) {
            bestWeights = canonicalizeGeneWeights(candidateNeg, { drawName, history });
            bestFitness = fitnessNeg;
          }
        }
      }
    } else {
      let lcgSeed = 9999;
      for (let charIdx = 0; charIdx < drawName.length; charIdx++) {
        lcgSeed = (lcgSeed * 31 + drawName.charCodeAt(charIdx)) >>> 0;
      }
      lcgSeed = lcgSeed || 9999;

      const deterministicRandom = () => {
        lcgSeed = (lcgSeed * 1664525 + 1013904223) >>> 0;
        return lcgSeed / 4294967296;
      };

      for (const key of activeKeys) {
        const step = (deterministicRandom() - 0.5) * lr;
        bestWeights[key] = Math.max(0.001, Math.min(1.0, Number(bestWeights[key] ?? 0) + step));
      }
      bestWeights = canonicalizeGeneWeights(bestWeights, { drawName, history });
    }

    const newWeights = bestWeights;
    const nowIso = new Date().toISOString();
    let persistedVersion = expectedVersion ?? 1;

    const configMetaPreserve: Record<string, unknown> = {};
    if (typeof configRow?.sigmoid_slope === "number") configMetaPreserve.sigmoid_slope = configRow.sigmoid_slope;
    if (typeof configRow?.sigmoid_intercept === "number") configMetaPreserve.sigmoid_intercept = configRow.sigmoid_intercept;
    if (typeof configRow?.boosting_multiplier === "number") configMetaPreserve.boosting_multiplier = configRow.boosting_multiplier;
    if (typeof configRow?.prudence_mode_active === "boolean") configMetaPreserve.prudence_mode_active = configRow.prudence_mode_active;

    if (expectedVersion !== null) {
      const { data: updatedRows, error: updateError } = await supabase
        .from("model_weights_config")
        .update({
          ...configMetaPreserve,
          weights: newWeights,
          weight_version: expectedVersion + 1,
          model_version: FORENSIC_MODEL_VERSION,
          updated_at: nowIso,
        })
        .eq("draw_name", drawName)
        .eq("weight_version", expectedVersion)
        .select("weight_version");

      if (updateError) {
        console.warn("Failed to update model_weights_config:", updateError);
      } else if (updatedRows && updatedRows.length > 0) {
        persistedVersion = expectedVersion + 1;
      }
    } else {
      const { error: upsertError } = await supabase.from("model_weights_config").upsert(
        {
          ...configMetaPreserve,
          draw_name: drawName,
          weights: newWeights,
          weight_version: 1,
          model_version: FORENSIC_MODEL_VERSION,
          updated_at: nowIso,
        },
        { onConflict: "draw_name" }
      );
      if (upsertError) {
        console.warn("Failed to save optimized weights to model_weights_config:", upsertError);
      }
    }

    return new Response(
      JSON.stringify({
        status: "success",
        prudenceLocked: false,
        optimizedWeights: newWeights,
        weightVersion: persistedVersion,
        modelVersion: FORENSIC_MODEL_VERSION,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error) {
    const err = error as Error;
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}

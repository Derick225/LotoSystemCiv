import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { corsHeaders } from "../../_shared/cors.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";
import {
  CANONICAL_ALGO_KEYS,
  computeCanonicalTopologicalLoss,
  reconstructDeterministicGeneScores,
} from "../../_shared/forensic-learning-engine.ts";

export async function handleOptimizeWeights(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !supabaseKey) throw new Error("Config Supabase manquante");

    const supabase = createClient(supabaseUrl, supabaseKey);

    // Authentification obligatoire : cron-secret, service_role, ou administrateur authentifié
    let isAuthorized = false;
    const cronSecret = req.headers.get('x-cron-secret');
    if (cronSecret) {
      const { data: verified } = await supabase
        .rpc('verify_cron_secret', { p_secret: cronSecret })
        .catch(() => ({ data: false }));
      if (verified === true) isAuthorized = true;
    }
    if (!isAuthorized) {
      const authHeader = req.headers.get('Authorization');
      const token = (authHeader || '').replace(/^Bearer\s+/i, '').trim();
      if (!token) {
        return new Response(JSON.stringify({ error: "Non autorisé: authentification requise" }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (token === supabaseKey) {
        isAuthorized = true;
      } else {
        const { data: { user }, error: authErr } = await supabase.auth.getUser(token);
        if (authErr || !user) {
          return new Response(JSON.stringify({ error: "Non autorisé: jeton invalide" }), {
            status: 401,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        if (user.app_metadata?.role !== 'admin') {
          return new Response(JSON.stringify({ error: "Accès refusé: rôle administrateur requis" }), {
            status: 403,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        isAuthorized = true;
      }
    }

    const body = reqBody || await req.json().catch(() => ({}));
    const { history: reqHistory, currentWeights: reqWeights, rlSignal, drawName } = body;

    if (!drawName) {
      return new Response(JSON.stringify({ error: "Missing drawName parameter" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Fetch history if not provided
    let history = reqHistory;
    if (!history || history.length === 0) {
      const { data, error } = await supabase
        .from('draw_results')
        .select('*')
        .eq('draw_name', drawName)
        .order('date', { ascending: false })
        .limit(100);
      if (error || !data) throw new Error("Impossible de charger l'historique");
      history = data;
    }

    // Fetch current weights if not provided
    const hasAnyMachine = history.some((d: any) => Array.isArray(d.machine) && d.machine.length > 0);
    let currentWeights = reqWeights;
    if (!currentWeights || Object.keys(currentWeights).length === 0) {
      const { data, error } = await supabase
        .from('algo_weights')
        .select('weights')
        .eq('draw_name', drawName)
        .maybeSingle();
      if (!error && data && data.weights) {
        currentWeights = data.weights;
      } else {
        currentWeights = {};
      }
    }
    const seededWeights: Record<string, number> = {};
    const uniformW = 1.0 / CANONICAL_ALGO_KEYS.length;
    for (const k of CANONICAL_ALGO_KEYS) {
      if (!hasAnyMachine && k === 'machine_transfer') {
        seededWeights[k] = 0;
      } else {
        seededWeights[k] = Number(currentWeights?.[k] ?? uniformW);
      }
    }
    currentWeights = seededWeights;

    const getHurstExponent = (hist: any[]): number => {
      const limit = Math.min(hist.length, 50);
      if (limit < 10) return 0.5;
      const sums = hist.slice(0, limit).map(d => {
        const winners = d.gagnants || d.winners || [];
        return winners.reduce((a: number, b: number) => a + b, 0);
      });
      const meanVal = sums.reduce((a, b) => a + b, 0) / limit;
      const y = sums.map(s => s - meanVal);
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
      const maxEntropy = Math.log2(90);
      return entropy / maxEntropy;
    };

    const computeSignalMatrix = (context: any[]) => {
      const geneScores = reconstructDeterministicGeneScores(
        context.map((d) => ({
          gagnants: d.gagnants || d.winners || [],
          machine: d.machine || [],
        })),
        [...CANONICAL_ALGO_KEYS]
      );
      const signalMatrix: Record<number, Record<string, number>> = {};
      for (let i = 1; i <= 90; i++) {
        const entry: Record<string, number> = {};
        for (const k of CANONICAL_ALGO_KEYS) {
          entry[k] = geneScores[k]?.[i - 1] ?? 0;
        }
        signalMatrix[i] = entry;
      }
      return signalMatrix;
    };

    const normalizeWeights = (w: Record<string, number>): Record<string, number> => {
      const res: Record<string, number> = {};
      let total = 0;
      for (const k of CANONICAL_ALGO_KEYS) {
        if (!hasAnyMachine && k === 'machine_transfer') {
          res[k] = 0;
        } else {
          res[k] = Math.max(0.001, Number(w[k] ?? 0));
          total += res[k];
        }
      }
      for (const k of CANONICAL_ALGO_KEYS) {
        res[k] = res[k] / (total || 1.0);
      }
      return res;
    };

    const evaluateWeights = (w: Record<string, number>, folds: any[]): number => {
      const normalized = normalizeWeights(w);
      let totalFitness = 0;

      for (const fold of folds) {
        const { signalMatrix, targets } = fold;
        const candidates: Array<{ n: number, val: number }> = [];

        for (let i = 1; i <= 90; i++) {
          const sig = signalMatrix[i];
          if (!sig) continue;
          let score = 0;
          for (const key of Object.keys(normalized)) {
            score += (sig[key] || 0) * normalized[key];
          }
          candidates.push({ n: i, val: score });
        }

        candidates.sort((a, b) => b.val - a.val);
        const top5 = candidates.slice(0, 5).map(c => c.n);

        const loss = computeCanonicalTopologicalLoss(top5, targets);
        totalFitness += Math.max(0, 1.0 - loss);
      }

      return totalFitness / (folds.length || 1);
    };

    const folds: any[] = [];
    const foldCount = Math.min(3, Math.floor(history.length / 10));
    for (let k = 0; k < foldCount; k++) {
      const validationSet = history.slice(k, k + 2);
      const trainingContext = history.slice(k + 2, k + 30);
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
    const baseLearningRate = 0.04;
    const volatilityDampening = 1.0 / (1.0 + Math.exp(5.0 * (entropy - 0.75)));
    const lr = baseLearningRate * (0.5 + H) * volatilityDampening * (Math.abs(rlSignal || 0) + 1.0);

    const initialWeights = { ...currentWeights };
    let bestWeights = normalizeWeights(initialWeights);
    
    if (folds.length > 0) {
      let bestFitness = evaluateWeights(bestWeights, folds);

      // Coordinate Descent Optimization (100% deterministic)
      const keys = Object.keys(bestWeights);
      const epochs = 5;
      for (let epoch = 0; epoch < epochs; epoch++) {
        const dampFactor = 1.0 / (1.0 + epoch);
        for (const key of keys) {
          const originalVal = bestWeights[key];
          
          const candidatePos = { ...bestWeights };
          candidatePos[key] = Math.max(0.001, originalVal + lr * dampFactor);
          const fitnessPos = evaluateWeights(candidatePos, folds);

          const candidateNeg = { ...bestWeights };
          candidateNeg[key] = Math.max(0.001, originalVal - lr * dampFactor);
          const fitnessNeg = evaluateWeights(candidateNeg, folds);

          if (fitnessPos > bestFitness && fitnessPos >= fitnessNeg) {
            bestWeights = normalizeWeights(candidatePos);
            bestFitness = fitnessPos;
          } else if (fitnessNeg > bestFitness) {
            bestWeights = normalizeWeights(candidateNeg);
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

      for (const key of Object.keys(bestWeights)) {
        const step = (deterministicRandom() - 0.5) * lr;
        bestWeights[key] = Math.max(0.01, Math.min(1.0, Number(bestWeights[key]) + step));
      }
      bestWeights = normalizeWeights(bestWeights);
    }

    const newWeights = bestWeights;

    // Save directly to Supabase
    const { error: upsertError } = await supabase.from('algo_weights').upsert({
      draw_name: drawName,
      weights: newWeights,
      updated_at: new Date().toISOString()
    });

    if (upsertError) {
      console.warn("Failed to save optimized weights to Supabase:", upsertError);
    }

    return new Response(
      JSON.stringify({
        status: "success",
        optimizedWeights: newWeights,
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

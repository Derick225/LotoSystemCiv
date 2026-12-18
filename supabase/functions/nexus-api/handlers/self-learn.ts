import { createClient } from 'supabase';
import { z } from 'zod';
import { corsHeaders } from '../../_shared/cors.ts';
import {
  CANONICAL_GENE_KEYS,
  FORENSIC_MODEL_VERSION,
  buildForcedZeroGeneKeys,
  canonicalizeGeneWeights,
  computeCanonicalTopologicalLoss,
  createUniformGeneWeights,
  reconstructDeterministicGeneScores,
} from '../../_shared/forensic-learning-engine.ts';
import { resolveCanonicalDrawName } from '../../_shared/lotobonheur-parser.ts';

const SelfLearnRequestSchema = z.object({
  drawName: z.string().default('Global'),
});

// Grid position helper on Loto 5/90 grid (10 columns, 9 rows)
const getGridPos = (val: number) => {
  const row = Math.floor((val - 1) / 10);
  const col = (val - 1) % 10;
  return { row, col };
};

const ALL_GENOME_KEYS = [...CANONICAL_GENE_KEYS];

// Extract features and build signals for all 25 canonical genome algorithms dynamically across 1..90
const computeSignalMatrix = (trainingContext: { gagnants: number[]; machine?: number[] }[]) => {
  const reconstructed = reconstructDeterministicGeneScores(trainingContext, ALL_GENOME_KEYS);
  const signalMatrix: Record<number, Record<string, number>> = {};
  for (let i = 1; i <= 90; i++) {
    const entry: Record<string, number> = {};
    for (const key of ALL_GENOME_KEYS) {
      entry[key] = Number(reconstructed[key]?.[i - 1] ?? 0);
    }
    signalMatrix[i] = entry;
  }
  return signalMatrix;
};

// Advanced evaluation with Cross-Validation and continuous Forensic Reward
const evaluateGenome = (
  weights: Record<string, number>,
  foldsData: { signalMatrix: Record<number, Record<string, number>>; targets: number[][] }[],
  drawName: string,
  history: { gagnants: number[]; machine?: number[] }[]
) => {
  let totalScore = 0;
  const normW = canonicalizeGeneWeights(weights, { drawName, history });
  const uniformFallback = 1.0 / ALL_GENOME_KEYS.length;

  for (const fold of foldsData) {
    const { signalMatrix, targets } = fold;
    let foldScore = 0;

    for (const drawTargets of targets) {
      const candidates: Array<{ n: number; v: number }> = [];
      for (let i = 1; i <= 90; i++) {
        const sig = signalMatrix[i];
        if (!sig) continue;

        let score_i = 0;
        for (const key of ALL_GENOME_KEYS) {
          score_i += (sig[key] || 0) * (normW[key] ?? 0);
        }
        candidates.push({ n: i, v: score_i });
      }

      candidates.sort((a, b) => b.v - a.v || a.n - b.n);
      const top5 = candidates.slice(0, 5).map((c) => c.n);

      const hits = top5.filter((n) => drawTargets.includes(n)).length;
      const continuousTopologicalLoss = computeCanonicalTopologicalLoss(top5, drawTargets);

      const expScores = new Float64Array(91);
      let sumExp = 0;
      for (let i = 1; i <= 90; i++) {
        const cand = candidates.find((c) => c.n === i);
        const score_i = cand ? cand.v : 0.0;
        expScores[i] = Math.exp(score_i);
        sumExp += expScores[i];
      }

      let brierScore = 0;
      for (let i = 1; i <= 90; i++) {
        const p_i = expScores[i] / (sumExp || Number.EPSILON);
        const targetState = drawTargets.includes(i) ? 1.0 : 0.0;
        brierScore += Math.pow(p_i - targetState, 2);
      }
      brierScore = brierScore / 90.0;

      const meanPosP = top5.reduce(
        (acc, p) => {
          const pos = getGridPos(p);
          acc.row += pos.row;
          acc.col += pos.col;
          return acc;
        },
        { row: 0, col: 0 }
      );
      meanPosP.row /= Math.max(1, top5.length);
      meanPosP.col /= Math.max(1, top5.length);

      const meanPosW = drawTargets.reduce(
        (acc, w) => {
          const pos = getGridPos(w);
          acc.row += pos.row;
          acc.col += pos.col;
          return acc;
        },
        { row: 0, col: 0 }
      );
      meanPosW.row /= Math.max(1, drawTargets.length);
      meanPosW.col /= Math.max(1, drawTargets.length);

      const spectralDevPenalty =
        Math.sqrt(Math.pow(meanPosP.row - meanPosW.row, 2) + Math.pow(meanPosP.col - meanPosW.col, 2)) / 10.0;

      const baseCandidates: Array<{ n: number; v: number }> = [];
      for (let i = 1; i <= 90; i++) {
        const sig = signalMatrix[i];
        if (!sig) continue;
        let score_i = 0;
        for (const key of ALL_GENOME_KEYS) {
          score_i += (sig[key] || 0) * uniformFallback;
        }
        baseCandidates.push({ n: i, v: score_i });
      }
      baseCandidates.sort((a, b) => b.v - a.v || a.n - b.n);
      const baseTop5 = baseCandidates.slice(0, 5).map((c) => c.n);
      const baseTopologicalLoss = computeCanonicalTopologicalLoss(baseTop5, drawTargets);
      const counterfactualImprovement = Math.max(-1.0, Math.min(1.0, baseTopologicalLoss - continuousTopologicalLoss));

      const forensicReward =
        (hits / 5.0) * 0.35 +
        (1.0 - continuousTopologicalLoss) * 0.25 +
        (1.0 - brierScore) * 0.15 +
        (1.0 - spectralDevPenalty) * 0.15 +
        counterfactualImprovement * 0.10;

      foldScore += Math.max(0.0, forensicReward) * 1000.0;
    }

    totalScore += foldScore / (targets.length || 1);
  }

  return totalScore / (foldsData.length || 1);
};

export async function handleSelfLearn(
  req: Request,
  reqBody?: any,
  handlerOptions?: { internalSystem?: boolean }
): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const startTime = Date.now();
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!supabaseUrl || !supabaseKey) throw new Error('Config Supabase manquante');

    const supabase = createClient(supabaseUrl, supabaseKey);

    let isAuthorized = handlerOptions?.internalSystem === true;
    if (!isAuthorized) {
      const cronSecret = req.headers.get('x-cron-secret');
      if (cronSecret) {
        try {
          const { data: verified } = await supabase.rpc('verify_cron_secret', { p_secret: cronSecret });
          if (verified === true) isAuthorized = true;
        } catch {
          isAuthorized = false;
        }
      }
    }
    if (!isAuthorized) {
      const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
      if (!token) {
        return new Response(JSON.stringify({ success: false, error: 'Non autorisé: authentification requise' }), {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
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
          return new Response(JSON.stringify({ success: false, error: 'Non autorisé: jeton invalide' }), {
            status: 401,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        if (user.app_metadata?.role !== 'admin') {
          return new Response(JSON.stringify({ success: false, error: 'Accès refusé: rôle administrateur requis' }), {
            status: 403,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
          });
        }
        isAuthorized = true;
      }
    }

    const body = reqBody || (await (req.method === 'POST' ? req.json().catch(() => ({})) : {}));
    const validation = SelfLearnRequestSchema.safeParse(body);

    if (!validation.success) {
      return new Response(JSON.stringify({ error: 'Invalid payload', details: validation.error.format() }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 400,
      });
    }

    const { drawName: rawDrawName } = validation.data;
    const drawName = resolveCanonicalDrawName(rawDrawName) || rawDrawName.trim();

    // Retrieve historical results isolated strictly by drawName
    const { data: rawHistory } = await supabase
      .from('draw_results')
      .select('gagnants, machine')
      .eq('draw_name', drawName)
      .order('date', { ascending: false })
      .limit(100);

    const history = rawHistory as { gagnants: number[]; machine?: number[] }[] | null;

    if (!history || history.length < 40) {
      return new Response(
        JSON.stringify({
          success: false,
          message: "Historique insuffisant pour l'apprentissage (minimum 40 tirages).",
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Dynamic Time-Series Cross-Validation Folds
    const FOLDS = 3;
    const FOLD_SIZE = 5;
    const TRAIN_SIZE = 50;
    const foldsData: Array<{ signalMatrix: Record<number, Record<string, number>>; targets: number[][] }> = [];

    for (let k = 0; k < FOLDS; k++) {
      const startIdx = k * FOLD_SIZE;
      const validationSet = history.slice(startIdx, startIdx + FOLD_SIZE);
      const trainingContext = history.slice(startIdx + FOLD_SIZE, startIdx + FOLD_SIZE + TRAIN_SIZE);

      if (trainingContext.length < 30 || validationSet.length === 0) break;

      const signalMatrix = computeSignalMatrix(trainingContext);
      const targets = validationSet.map((d) => d.gagnants);
      foldsData.push({ signalMatrix, targets });
    }

    if (foldsData.length === 0) {
      return new Response(
        JSON.stringify({ success: false, message: 'Données insuffisantes pour créer les folds de validation.' }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Lire la source canonique unique `model_weights_config` (avec version optimiste `weight_version`)
    const { data: current } = await supabase
      .from('model_weights_config')
      .select('weights, weight_version, model_version, sigmoid_slope, sigmoid_intercept, boosting_multiplier, prudence_mode_active, updated_at')
      .eq('draw_name', drawName)
      .maybeSingle();

    const forcedZeroKeys = buildForcedZeroGeneKeys({ drawName, history });
    const allMutationKeys = ALL_GENOME_KEYS.filter((k) => !forcedZeroKeys.has(k));

    const initialWeights = current?.weights
      ? canonicalizeGeneWeights(current.weights, { drawName, history })
      : createUniformGeneWeights({ drawName, history });
    const expectedVersion = typeof current?.weight_version === 'number' ? current.weight_version : null;

    if (current?.prudence_mode_active === true) {
      return new Response(
        JSON.stringify({
          success: true,
          improved: false,
          prudenceLocked: true,
          weights: initialWeights,
          weightVersion: expectedVersion ?? 1,
          modelVersion: current?.model_version || FORENSIC_MODEL_VERSION,
          delta: '0',
          message: 'Mode Prudence actif : poids conservés sans mutation.',
        }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    let bestW = { ...initialWeights };
    const baselineScore = evaluateGenome(bestW, foldsData, drawName, history);
    let bestScore = baselineScore;
    let improved = false;

    // Seed LCG Random Generator deterministically based on the active drawName
    let lcgSeed = 9999;
    for (let charIdx = 0; charIdx < drawName.length; charIdx++) {
      lcgSeed = (lcgSeed * 31 + drawName.charCodeAt(charIdx)) >>> 0;
    }
    lcgSeed = lcgSeed || 9999;

    const selfLearnRandom = () => {
      lcgSeed = (lcgSeed * 1664525 + 1013904223) >>> 0;
      return lcgSeed / 4294967296;
    };

    let population = Array(25)
      .fill(null)
      .map((_, i) => {
        if (i === 0) return { ...bestW };
        const mutant = { ...bestW };
        const gene = allMutationKeys[Math.floor(selfLearnRandom() * allMutationKeys.length)];
        mutant[gene] = Math.max(0.01, Math.min(1.0, (mutant[gene] || 0.1) + (selfLearnRandom() - 0.5) * 0.3));
        return mutant;
      });

    const MAX_TIME_MS = 1500;

    for (let g = 0; g < 100; g++) {
      if (Date.now() - startTime > MAX_TIME_MS) {
        console.log(`Self-learn watchdog triggered at generation ${g}`);
        break;
      }

      const scored = population.map((w) => ({ w, s: evaluateGenome(w, foldsData, drawName, history) }));
      scored.sort((a, b) => b.s - a.s);

      if (scored[0].s > bestScore) {
        bestScore = scored[0].s;
        bestW = scored[0].w;
        improved = true;
      }

      const survivors = scored.slice(0, 5).map((x) => x.w);
      population = [...survivors];

      while (population.length < 25) {
        const parent1 = survivors[Math.floor(selfLearnRandom() * survivors.length)];
        const parent2 = survivors[Math.floor(selfLearnRandom() * survivors.length)];
        const child: Record<string, number> = { ...initialWeights };
        for (const key of allMutationKeys) {
          child[key] = selfLearnRandom() > 0.5 ? parent1[key] || 0.1 : parent2[key] || 0.1;
        }
        const mutationRate = Math.max(0.02, 0.3 * (1 - g / 100));
        if (selfLearnRandom() < 0.8) {
          const numMutations = Math.floor(selfLearnRandom() * 3) + 1;
          for (let m = 0; m < numMutations; m++) {
            const gene = allMutationKeys[Math.floor(selfLearnRandom() * allMutationKeys.length)];
            child[gene] = Math.max(0.01, Math.min(1.0, (child[gene] || 0.1) + (selfLearnRandom() - 0.5) * mutationRate));
          }
        }
        population.push(child);
      }
    }

    let persistedVersion = expectedVersion ?? 1;
    if (improved) {
      const normalizedBestW = canonicalizeGeneWeights(bestW, { drawName, history });
      const nowIso = new Date().toISOString();
      const configMetaPreserve: Record<string, unknown> = {};
      if (typeof current?.sigmoid_slope === 'number') configMetaPreserve.sigmoid_slope = current.sigmoid_slope;
      if (typeof current?.sigmoid_intercept === 'number') configMetaPreserve.sigmoid_intercept = current.sigmoid_intercept;
      if (typeof current?.boosting_multiplier === 'number') configMetaPreserve.boosting_multiplier = current.boosting_multiplier;
      if (typeof current?.prudence_mode_active === 'boolean') configMetaPreserve.prudence_mode_active = current.prudence_mode_active;

      if (expectedVersion !== null) {
        const { data: updatedRows, error: updateErr } = await supabase
          .from('model_weights_config')
          .update({
            ...configMetaPreserve,
            weights: normalizedBestW,
            weight_version: expectedVersion + 1,
            model_version: FORENSIC_MODEL_VERSION,
            updated_at: nowIso,
          })
          .eq('draw_name', drawName)
          .eq('weight_version', expectedVersion)
          .select('weight_version');

        if (updateErr) {
          throw new Error(`Échec mise à jour model_weights_config: ${updateErr.message}`);
        }
        if (!updatedRows || updatedRows.length === 0) {
          return new Response(
            JSON.stringify({
              success: false,
              conflict: true,
              message: 'Conflit de version optimiste sur model_weights_config',
            }),
            { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
          );
        }
        persistedVersion = expectedVersion + 1;
      } else {
        const { error: upsertErr } = await supabase.from('model_weights_config').upsert(
          {
            ...configMetaPreserve,
            draw_name: drawName,
            weights: normalizedBestW,
            weight_version: 1,
            model_version: FORENSIC_MODEL_VERSION,
            updated_at: nowIso,
          },
          { onConflict: 'draw_name' }
        );
        if (upsertErr) {
          throw new Error(`Échec création model_weights_config: ${upsertErr.message}`);
        }
        persistedVersion = 1;
      }
      bestW = normalizedBestW;
    }

    return new Response(
      JSON.stringify({
        success: true,
        improved,
        prudenceLocked: false,
        weights: bestW,
        weightVersion: persistedVersion,
        modelVersion: FORENSIC_MODEL_VERSION,
        delta: improved ? (bestScore - baselineScore).toFixed(2) : '0',
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error: unknown) {
    console.error('Self Learn Error:', error);
    const errorMessage = error instanceof Error ? error.message : String(error);
    return new Response(JSON.stringify({ success: false, message: errorMessage, error: errorMessage }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}

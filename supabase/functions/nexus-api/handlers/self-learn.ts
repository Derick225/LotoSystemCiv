import { createClient } from 'supabase'
import { z } from "zod";
import { corsHeaders } from "../../_shared/cors.ts"
import {
  CANONICAL_ALGO_KEYS,
  computeCanonicalTopologicalLoss,
  reconstructDeterministicGeneScores,
} from "../../_shared/forensic-learning-engine.ts"

const SelfLearnRequestSchema = z.object({
    drawName: z.string().default('Global')
});

const GENOME_KEYS = CANONICAL_ALGO_KEYS.filter((k) => k !== 'machine_transfer');

// Grid position helper on Loto 5/90 grid (10 columns, 9 rows)
const getGridPos = (val: number) => {
    const row = Math.floor((val - 1) / 10);
    const col = (val - 1) % 10;
    return { row, col };
};

const ALL_GENOME_KEYS = [...CANONICAL_ALGO_KEYS];

// Normalize weight genomes to sum to 1.0 continuously
const normalizeGenomeWeights = (weights: Record<string, number>, hasMachine: boolean = true) => {
    const normalized: Record<string, number> = {};
    const activeKeys = hasMachine ? ALL_GENOME_KEYS : ALL_GENOME_KEYS.filter((k) => k !== 'machine_transfer');
    const defaultUniformVal = 1.0 / Math.max(1, activeKeys.length);
    let total = 0;

    for (const key of ALL_GENOME_KEYS) {
        if (!hasMachine && key === 'machine_transfer') {
            normalized[key] = 0;
        } else {
            normalized[key] = Math.max(0.001, weights[key] !== undefined ? weights[key] : defaultUniformVal);
            total += normalized[key];
        }
    }

    for (const key of ALL_GENOME_KEYS) {
        normalized[key] = normalized[key] / (total || 1.0);
    }
    return normalized;
};

// Extract features and build signals for all 25 canonical algorithms deterministically
const computeSignalMatrix = (trainingContext: { gagnants: number[], machine?: number[] }[]) => {
    const geneScores = reconstructDeterministicGeneScores(trainingContext, ALL_GENOME_KEYS);
    const signalMatrix: Record<number, Record<string, number>> = {};
    for (let i = 1; i <= 90; i++) {
        const entry: Record<string, number> = {};
        for (const key of ALL_GENOME_KEYS) {
            entry[key] = geneScores[key]?.[i - 1] ?? 0;
        }
        signalMatrix[i] = entry;
    }
    return signalMatrix;
};

// Advanced evaluation with Cross-Validation and continuous Forensic Reward
const evaluateGenome = (
    weights: Record<string, number>,
    foldsData: { signalMatrix: Record<number, any>, targets: number[][] }[],
    hasMachine: boolean = true
) => {
    let totalScore = 0;
    const normW = normalizeGenomeWeights(weights, hasMachine);

    for (const fold of foldsData) {
        const { signalMatrix, targets } = fold;
        let foldScore = 0;

        for (const drawTargets of targets) {
            // Calculate final scored candidates [1..90] for this genome (pondération L1 pure, zéro constante magique)
            const candidates: Array<{ n: number, v: number }> = [];
            for (let i = 1; i <= 90; i++) {
                const sig = signalMatrix[i];
                if (!sig) continue;

                let score_i = 0;
                for (const key of ALL_GENOME_KEYS) {
                    score_i += (sig[key] || 0) * (normW[key] || 0);
                }

                candidates.push({ n: i, v: score_i });
            }

            // Sort and take top 5 predicted numbers (matches 5/90 structure)
            candidates.sort((a, b) => b.v - a.v);
            const top5 = candidates.slice(0, 5).map(c => c.n);

            // 1. Hits (Exact overlaps in top 5)
            const hits = top5.filter(n => drawTargets.includes(n)).length;

            // 2. Continuous Topological Loss (géométrique canonique, sans numérologie)
            const continuousTopologicalLoss = computeCanonicalTopologicalLoss(top5, drawTargets);

            // 3. Brier Score (Probabilistic Calibration)
            const temp = 1.0;
            const expScores = new Float64Array(91);
            let sumExp = 0;
            for (let i = 1; i <= 90; i++) {
                const cand = candidates.find(c => c.n === i);
                const score_i = cand ? cand.v : 0.0;
                expScores[i] = Math.exp(score_i / temp);
                sumExp += expScores[i];
            }
            
            let brierScore = 0;
            for (let i = 1; i <= 90; i++) {
                const p_i = expScores[i] / (sumExp || Number.EPSILON);
                const targetState = drawTargets.includes(i) ? 1.0 : 0.0;
                brierScore += Math.pow(p_i - targetState, 2);
            }
            brierScore = brierScore / 90.0;

            // 4. Spectral Deviation Penalty (centroid drift)
            const meanPosP = top5.reduce((acc, p) => {
                const pos = getGridPos(p);
                acc.row += pos.row;
                acc.col += pos.col;
                return acc;
            }, { row: 0, col: 0 });
            meanPosP.row /= top5.length;
            meanPosP.col /= top5.length;

            const meanPosW = drawTargets.reduce((acc, w) => {
                const pos = getGridPos(w);
                acc.row += pos.row;
                acc.col += pos.col;
                return acc;
            }, { row: 0, col: 0 });
            meanPosW.row /= drawTargets.length;
            meanPosW.col /= drawTargets.length;

            const spectralDevPenalty = Math.sqrt(
                Math.pow(meanPosP.row - meanPosW.row, 2) + 
                Math.pow(meanPosP.col - meanPosW.col, 2)
            ) / 10.0;

            // 5. Counterfactual Improvement (compared to baseline flat weights)
            const baseCandidates: Array<{ n: number, v: number }> = [];
            const baseActiveKeys = hasMachine ? ALL_GENOME_KEYS : GENOME_KEYS;
            for (let i = 1; i <= 90; i++) {
                const sig = signalMatrix[i];
                if (!sig) continue;
                let score_i = 0;
                for (const key of baseActiveKeys) {
                    score_i += (sig[key] || 0) * (1.0 / baseActiveKeys.length);
                }
                baseCandidates.push({ n: i, v: score_i });
            }
            baseCandidates.sort((a, b) => b.v - a.v);
            const baseTop5 = baseCandidates.slice(0, 5).map(c => c.n);
            const baseTopologicalLoss = computeCanonicalTopologicalLoss(baseTop5, drawTargets);
            const counterfactualImprovement = Math.max(-1.0, Math.min(1.0, baseTopologicalLoss - continuousTopologicalLoss));

            // --- MULTI-OBJECTIVE CONTINUOUS FORENSIC REWARD ---
            const w_hits = 0.35;
            const w_topological = 0.25;
            const w_brier = 0.15;
            const w_spectral = 0.15;
            const w_counterfactual = 0.10;

            const forensicReward = (
                (hits / 5.0) * w_hits +
                (1.0 - continuousTopologicalLoss) * w_topological +
                (1.0 - brierScore) * w_brier +
                (1.0 - spectralDevPenalty) * w_spectral +
                counterfactualImprovement * w_counterfactual
            );

            // Scale to a matching fitness value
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
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    const startTime = Date.now()
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    
    if(!supabaseUrl || !supabaseKey) throw new Error("Config Supabase manquante")
    
    const supabase = createClient(supabaseUrl, supabaseKey)

    let isAuthorized = handlerOptions?.internalSystem === true;
    if (!isAuthorized) {
      const cronSecret = req.headers.get('x-cron-secret');
      if (cronSecret) {
        const { data: verified } = await supabase
          .rpc('verify_cron_secret', { p_secret: cronSecret })
          .catch(() => ({ data: false }));
        if (verified === true) isAuthorized = true;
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
        const { data: { user }, error: authErr } = await supabase.auth.getUser(token);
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

    const body = reqBody || await (req.method === 'POST' ? req.json().catch(() => ({})) : {});
    const validation = SelfLearnRequestSchema.safeParse(body);

    if (!validation.success) {
        return new Response(JSON.stringify({ error: "Invalid payload", details: validation.error.format() }), {
            headers: { ...corsHeaders, 'Content-Type': 'application/json' },
            status: 400
        });
    }

    const { drawName: rawDrawName } = validation.data;
    const drawName = rawDrawName.trim().charAt(0).toUpperCase() + rawDrawName.trim().slice(1).toLowerCase().replace(/(\s[a-z])/g, (c: string) => c.toUpperCase());

    // Retrieve historical results isolated strictly by drawName
    const { data: rawHistory } = await supabase
        .from('draw_results')
        .select('gagnants, machine')
        .eq('draw_name', drawName)
        .order('date', { ascending: false })
        .limit(100)

    const history = rawHistory as { gagnants: number[], machine: number[] }[] | null

    if (!history || history.length < 40) {
        return new Response(JSON.stringify({ success: false, message: "Historique insuffisant pour l'apprentissage (minimum 40 tirages)." }), { headers: { ...corsHeaders, "Content-Type": "application/json" } })
    }

    // Dynamic Time-Series Cross-Validation Folds
    const FOLDS = 3;
    const FOLD_SIZE = 5;
    const TRAIN_SIZE = 50;
    const foldsData = [];

    for (let k = 0; k < FOLDS; k++) {
        const startIdx = k * FOLD_SIZE;
        const validationSet = history.slice(startIdx, startIdx + FOLD_SIZE);
        const trainingContext = history.slice(startIdx + FOLD_SIZE, startIdx + FOLD_SIZE + TRAIN_SIZE);

        if (trainingContext.length < 30 || validationSet.length === 0) break;

        const signalMatrix = computeSignalMatrix(trainingContext);
        const targets = validationSet.map(d => d.gagnants);
        foldsData.push({ signalMatrix, targets });
    }

    if (foldsData.length === 0) {
        return new Response(JSON.stringify({ success: false, message: "Données insuffisantes pour créer les folds de validation." }), { headers: { ...corsHeaders, "Content-Type": "application/json" } })
    }

    // Try to acquire lock
    const { data: current } = await supabase.from('algo_weights').select('weights, updated_at').eq('draw_name', drawName).maybeSingle()
    
    let lockAcquired = false
    if (current) {
        const { data: lockData } = await supabase
            .from('algo_weights')
            .update({ updated_at: new Date().toISOString() })
            .eq('draw_name', drawName)
            .eq('updated_at', current.updated_at)
            .select()
            
        if (lockData && lockData.length > 0) {
            lockAcquired = true
        }
    } else {
        const uniformInitialWeights = ALL_GENOME_KEYS.reduce((acc, k) => {
            acc[k] = 1.0 / ALL_GENOME_KEYS.length;
            return acc;
        }, {} as Record<string, number>);

        const { error: insertError } = await supabase.from('algo_weights').insert({
            draw_name: drawName,
            weights: uniformInitialWeights,
            updated_at: new Date().toISOString()
        })
        if (!insertError) lockAcquired = true
    }

    if (!lockAcquired) {
        return new Response(JSON.stringify({ success: false, message: "Apprentissage déjà en cours (Lock)" }), { headers: { ...corsHeaders, "Content-Type": "application/json" } })
    }

    const hasMachine = history.some((d) => Array.isArray(d.machine) && d.machine.length > 0);
    const activeMutationKeys = hasMachine ? ALL_GENOME_KEYS : GENOME_KEYS;

    const defaultWeights: Record<string, number> = ALL_GENOME_KEYS.reduce((acc, k) => {
        if (!hasMachine && k === 'machine_transfer') acc[k] = 0;
        else acc[k] = 1.0 / activeMutationKeys.length;
        return acc;
    }, {} as Record<string, number>);

    let bestW = normalizeGenomeWeights({ ...defaultWeights, ...(current?.weights || {}) }, hasMachine);
    let bestScore = evaluateGenome(bestW, foldsData, hasMachine)
    let improved = false

    // Seed LCG Random Generator deterministically based on the active drawName
    let lcgSeed = 9999;
    for (let charIdx = 0; charIdx < drawName.length; charIdx++) {
        lcgSeed = (lcgSeed * 31 + drawName.charCodeAt(charIdx)) >>> 0;
    }
    lcgSeed = lcgSeed || 9999;

    const selfLearnRandom = () => {
        lcgSeed = (lcgSeed * 1664525 + 1013904223) >>> 0;
        return lcgSeed / 4294967296;
    }

    const allMutationKeys = [...activeMutationKeys];

    let population = Array(25).fill(null).map((_, i) => {
        if (i === 0) return { ...bestW }
        const mutant = { ...bestW }
        const gene = allMutationKeys[Math.floor(selfLearnRandom() * allMutationKeys.length)]
        mutant[gene] = Math.max(0.01, Math.min(1.0, (mutant[gene] || 0.04) + (selfLearnRandom() - 0.5) * 0.3))
        return mutant
    })

    const MAX_TIME_MS = 1500

    for (let g = 0; g < 100; g++) {
        if (Date.now() - startTime > MAX_TIME_MS) {
            console.log(`Self-learn watchdog triggered at generation ${g}`)
            break
        }

        const scored = population.map(w => ({ w, s: evaluateGenome(w, foldsData, hasMachine) }))
        scored.sort((a, b) => b.s - a.s)

        if (scored[0].s > bestScore) {
            bestScore = scored[0].s
            bestW = scored[0].w
            improved = true
        }

        const survivors = scored.slice(0, 5).map(x => x.w)
        population = [...survivors]

        while(population.length < 25) {
            const parent1 = survivors[Math.floor(selfLearnRandom() * survivors.length)]
            const parent2 = survivors[Math.floor(selfLearnRandom() * survivors.length)]
            const child: Record<string, number> = {}
            for (const key of ALL_GENOME_KEYS) {
                if (!hasMachine && key === 'machine_transfer') {
                    child[key] = 0
                } else {
                    child[key] = selfLearnRandom() > 0.5 ? (parent1[key] || 0.04) : (parent2[key] || 0.04)
                }
            }
            const mutationRate = Math.max(0.02, 0.3 * (1 - (g/100)))
            if (selfLearnRandom() < 0.8) {
                const numMutations = Math.floor(selfLearnRandom() * 3) + 1;
                for (let m = 0; m < numMutations; m++) {
                    const gene = allMutationKeys[Math.floor(selfLearnRandom() * allMutationKeys.length)]
                    child[gene] = Math.max(0.01, Math.min(1.0, (child[gene] || 0.04) + (selfLearnRandom() - 0.5) * mutationRate))
                }
            }
            population.push(child)
        }
    }

    if (improved) {
        const normalizedBestW = normalizeGenomeWeights(bestW, hasMachine);
        await supabase.from('algo_weights').upsert({
            draw_name: drawName,
            weights: normalizedBestW,
            updated_at: new Date().toISOString()
        })
        bestW = normalizedBestW;
    }

    return new Response(JSON.stringify({
        success: true,
        improved,
        weights: bestW,
        delta: improved ? (bestScore - evaluateGenome(current?.weights || {}, foldsData, hasMachine)).toFixed(2) : "0"
    }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" }
    })

  } catch (error: unknown) {
    console.error("Self Learn Error:", error)
    const errorMessage = error instanceof Error ? error.message : String(error)
    return new Response(JSON.stringify({ success: false, message: errorMessage, error: errorMessage }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
}

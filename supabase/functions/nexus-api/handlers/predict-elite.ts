import { z } from "zod";
import { createClient } from 'supabase';
import { corsHeaders } from "../../_shared/cors.ts";
import { resolveCanonicalDrawName } from "../../_shared/lotobonheur-parser.ts";
import {
  CANONICAL_GENE_KEYS,
  DOMAIN_SIZE,
  DRAW_PICK_SIZE,
  FORENSIC_MODEL_VERSION,
  SAMPLE_CYCLE_SCALE,
  UNIFORM_EXPECTED_HITS_TOP5,
  canonicalizeGeneWeights,
  isDrawWithoutMachineCanonical,
  projectScoresToCoherentMarginals,
  reconstructDeterministicGeneScores,
} from "../../_shared/forensic-learning-engine.ts";

// --- STRUCTURES & SCHÉMAS STRICTS DE SÉCURITÉ ---
const DrawResultSchema = z.object({
  date: z.string().optional().nullable(),
  gagnants: z.array(z.number().int().min(1).max(90)).length(5),
  machine: z.union([z.array(z.number().int().min(1).max(90)), z.string()]).optional().nullable(),
});

const PredictionRequestSchema = z.object({
  drawName: z.string().trim().min(1).max(80),
  history: z
    .array(DrawResultSchema)
    .min(12, "Dataset de moins de 12 tirages insuffisant pour une inférence robuste.")
    .max(1000, "Dataset trop volumineux (maximum 1000 tirages par requête)."),
  weights: z.record(z.string(), z.number().finite()).optional(),
  symbioticContext: z.object({
    spatialHotZones: z.array(z.number().int().min(1).max(90)).max(20).optional()
  }).optional(),
  metrics: z.object({
    fractal: z.record(z.string(), z.number().finite()).optional()
  }).optional()
});

interface ThermoState {
  cryo: number;
  stable: number;
  volatile: number;
  chaotic: number;
}

interface FeatureVector {
  repeatShort: number;
  machineTransfer: number;
  neighbor: number;
  mirror: number;
  markov: number;
  trend: number;
  seasonal: number;
  structuralCoherence: number;
}

// --- UTILITAIRES MATHÉMATIQUES & STATISTIQUES ---

const parseMachineWinners = (machineVal: any): number[] => {
  if (!machineVal) return [];
  if (Array.isArray(machineVal)) {
    return machineVal.map(Number).filter(n => !isNaN(n) && n >= 1 && n <= 90);
  }
  if (typeof machineVal === 'string') {
    return machineVal.split(/[\s,;-]+/)
      .map(s => parseInt(s.trim(), 10))
      .filter(n => !isNaN(n) && n >= 1 && n <= 90);
  }
  return [];
};

const getGridPos = (val: number) => {
  const row = Math.floor((val - 1) / 10);
  const col = (val - 1) % 10;
  return { row, col };
};

const calculateDistance = (a: number, b: number): number => {
  const posA = getGridPos(a);
  const posB = getGridPos(b);
  return Math.sqrt(Math.pow(posA.row - posB.row, 2) + Math.pow(posA.col - posB.col, 2));
};

const calculateACValue = (numbers: number[]): number => {
  if (numbers.length < 2) return 0;
  const diffs = new Set<number>();
  for (let i = 0; i < numbers.length; i++) {
    for (let j = i + 1; j < numbers.length; j++) {
      diffs.add(Math.abs(numbers[i] - numbers[j]));
    }
  }
  return diffs.size - (numbers.length - 1);
};

interface StructuralMoments {
  meanAC: number;
  stdAC: number;
  meanAmplitude: number;
  stdAmplitude: number;
}

const computeEmpiricalStructuralMoments = (history: any[]): StructuralMoments => {
  const N_DOMAIN = 90;
  const K_DRAW = 5;
  // Repli analytique hypergéométrique exact sur 5/90 (sans constante magique)
  const fallbackMeanAmp = ((K_DRAW - 1) * (N_DOMAIN + 1)) / (K_DRAW + 1);
  const fallbackVarAmp =
    (2 * (K_DRAW - 1) * (N_DOMAIN + 1) * (N_DOMAIN - K_DRAW)) /
    (Math.pow(K_DRAW + 1, 2) * (K_DRAW + 2));
  const fallbackStdAmp = Math.sqrt(fallbackVarAmp);

  const acValues: number[] = [];
  const ampValues: number[] = [];

  for (const draw of history) {
    const nums = Array.isArray(draw?.gagnants)
      ? draw.gagnants.filter((n: unknown) => typeof n === 'number' && n >= 1 && n <= N_DOMAIN)
      : [];
    if (nums.length < 2) continue;
    const sorted = [...nums].sort((a: number, b: number) => a - b);
    acValues.push(calculateACValue(sorted));
    ampValues.push(sorted[sorted.length - 1] - sorted[0]);
  }

  if (acValues.length < 2) {
    const maxDiffs = (K_DRAW * (K_DRAW - 1)) / 2 - (K_DRAW - 1);
    return {
      meanAC: maxDiffs,
      stdAC: 1,
      meanAmplitude: fallbackMeanAmp,
      stdAmplitude: fallbackStdAmp,
    };
  }

  const meanAC = acValues.reduce((a, b) => a + b, 0) / acValues.length;
  const varAC = acValues.reduce((sum, v) => sum + Math.pow(v - meanAC, 2), 0) / acValues.length;
  const stdAC = Math.max(1e-3, Math.sqrt(varAC));

  const meanAmplitude = ampValues.reduce((a, b) => a + b, 0) / ampValues.length;
  const varAmp = ampValues.reduce((sum, v) => sum + Math.pow(v - meanAmplitude, 2), 0) / ampValues.length;
  const stdAmplitude = Math.max(1e-3, Math.sqrt(varAmp));

  return { meanAC, stdAC, meanAmplitude, stdAmplitude };
};

const calculateCoherence = (numbers: number[], moments: StructuralMoments): number => {
  if (numbers.length < 2) return 0;

  const sorted = [...numbers].sort((a, b) => a - b);
  const ac = calculateACValue(sorted);
  const amplitude = sorted[sorted.length - 1] - sorted[0];

  const acZ = (ac - moments.meanAC) / Math.max(Number.EPSILON, moments.stdAC);
  const acScore = 100 * Math.exp(-0.5 * Math.pow(acZ, 2));

  const ampZ = (amplitude - moments.meanAmplitude) / Math.max(Number.EPSILON, moments.stdAmplitude);
  const ampScore = 100 * Math.exp(-0.5 * Math.pow(ampZ, 2));

  const invAc = 1 / Math.max(1e-6, moments.stdAC);
  const invAmp = 1 / Math.max(1e-6, moments.stdAmplitude);
  const normAc = invAc / (invAc + invAmp);
  const normAmp = invAmp / (invAc + invAmp);

  return Math.round((acScore * normAc) + (ampScore * normAmp));
};

const calculateFastHurst = (signal: number[]): number => {
  const N = signal.length;
  if (N < 20) return 0.5;

  const meanVal = signal.reduce((a, b) => a + b, 0) / N;
  const y = signal.map(s => s - meanVal);

  let currentSum = 0;
  let maxCum = -Infinity;
  let minCum = Infinity;
  
  for (let i = 0; i < N; i++) {
    currentSum += y[i];
    if (currentSum > maxCum) maxCum = currentSum;
    if (currentSum < minCum) minCum = currentSum;
  }
  
  const R = maxCum - minCum;
  const variance = signal.reduce((sum, s) => sum + Math.pow(s - meanVal, 2), 0) / N;
  const S = Math.sqrt(variance);
  
  if (R === 0 || S === 0) return 0.5;
  const hurst = Math.log(R / S) / Math.log(N / 2);
  return Math.max(0.01, Math.min(0.99, hurst));
};

const calculateFractalIndex = (history: any[]): number => {
  const limit = Math.min(history.length, 100);
  const sums = [];
  for (let i = 0; i < limit; i++) {
    let s = 0;
    const w = history[i].gagnants;
    for (let j = 0; j < w.length; j++) s += w[j];
    sums.push(s);
  }
  return calculateFastHurst(sums);
};

const calculateShannonEntropy = (history: any[]): { normalized: number } => {
  if (history.length === 0) return { normalized: 0 };
  
  const freq = new Float32Array(91);
  let total = 0;
  
  for (const d of history) {
    for (const n of d.gagnants) {
      if (n >= 1 && n <= 90) {
        freq[n]++;
        total++;
      }
    }
  }
  
  if (total === 0) return { normalized: 0 };
  
  let entropy = 0;
  for (let i = 1; i <= 90; i++) {
    if (freq[i] > 0) {
      const p = freq[i] / total;
      entropy -= p * Math.log2(p);
    }
  }
  
  const maxEntropy = Math.log2(90); 
  return { normalized: entropy / maxEntropy };
};

const detectThermoStatisticalRegime = (history: any[]): ThermoState => {
  const defaultState = { cryo: 0.25, stable: 0.25, volatile: 0.25, chaotic: 0.25 };
  if (history.length < 5) return defaultState;
  
  const limit = Math.min(history.length, 50);
  const h = calculateFractalIndex(history);
  const e = calculateShannonEntropy(history.slice(0, limit)).normalized;
  
  const sums = history.slice(0, limit).map(d => d.gagnants.reduce((a: number, b: number) => a + b, 0));
  const meanSum = sums.reduce((a, b) => a + b, 0) / sums.length;
  const stdSum = Math.sqrt(sums.reduce((a, b) => a + Math.pow(b - meanSum, 2), 0) / sums.length) || 1;
  
  const expectedVar = 5 * (90 * 90 - 1) / 12 * (90 - 5) / (90 - 1);
  const expectedStdSum = Math.sqrt(expectedVar);
  
  const temp = 1.0 / (1.0 + Math.exp(-(1.0 / expectedStdSum) * (stdSum - expectedStdSum))); 

  const eVcryo = Math.exp((1.0 - temp) + (1.0 - e) + h); 
  const eVstable = Math.exp((1.0 - 2.0 * Math.abs(temp - 0.5)) + (1.0 - 2.0 * Math.abs(e - 0.5)));
  const eVvolatile = Math.exp(temp + h); 
  const eVchaotic = Math.exp(temp + e + (1.0 - h));
  
  const partitionFunction = eVcryo + eVstable + eVvolatile + eVchaotic;
  
  return {
    cryo: eVcryo / partitionFunction,
    stable: eVstable / partitionFunction,
    volatile: eVvolatile / partitionFunction,
    chaotic: eVchaotic / partitionFunction
  };
};

const calculateAdaptiveHalfLife = (history: any[], thermoState: ThermoState): number => {
  if (history.length < 10) return 15.0;
  
  const allGaps: number[] = [];
  const lastSeen = new Map<number, number>();
  for (let i = 0; i < Math.min(50, history.length); i++) {
    for (const n of history[i].gagnants) {
      if (lastSeen.has(n)) {
        allGaps.push(i - (lastSeen.get(n) as number));
      }
      lastSeen.set(n, i);
    }
  }
  
  const sortedGaps = allGaps.sort((a, b) => a - b);
  const medianGap = sortedGaps.length > 0 
    ? sortedGaps[Math.floor(sortedGaps.length / 2)] 
    : 15.0;

  const regimeMultiplier = 1.0 + (thermoState.cryo * 1.5) + (thermoState.stable * 0.5) - (thermoState.chaotic * 0.8);
  return Math.max(2.0, medianGap * regimeMultiplier);
};

// --- BASE DE DONNÉES / MÉMOIRE DE PERFORMANCE COGNITIVE (REQ B) ---

const getPerformanceMemoryByRegime = async (supabase: any, drawName: string) => {
  const stats = {
    stable: { hits: 0, count: 0 },
    volatile: { hits: 0, count: 0 },
    chaotic: { hits: 0, count: 0 },
    cryo: { hits: 0, count: 0 }
  };

  try {
    const { data, error } = await supabase
      .from('predictions')
      .select(`
        prediction,
        draw_results (
          gagnants
        )
      `)
      .eq('draw_name', drawName)
      .not('draw_result_id', 'is', null)
      .order('timestamp', { ascending: false })
      .limit(30);

    if (error || !data) {
      console.log("[PERF MEMORY] Pas d'historique de performances, initialisation par défaut.");
      return stats;
    }

    data.forEach((row: any) => {
      const pred = row.prediction;
      const winners = row.draw_results?.gagnants;
      if (!pred || !winners || !Array.isArray(winners) || !Array.isArray(pred.suggestedNumbers)) return;

      const regime = pred.regime || "stable";
      const hits = pred.suggestedNumbers.filter((n: number) => winners.includes(n)).length;

      if (stats[regime as keyof typeof stats]) {
        stats[regime as keyof typeof stats].hits += hits;
        stats[regime as keyof typeof stats].count += 1;
      }
    });

    console.log("[PERF MEMORY] Performances empiriques chargées :", stats);
  } catch (err) {
    console.error("[PERF MEMORY] Erreur de chargement des performances :", err);
  }

  return stats;
};

// --- SENSING ENGINE (SÉPARATION SIGNAL / HEURISTIQUE) ---

const extractSignals = (history: any[], adaptiveHalfLife: number, lookBack: number, timeDecay: number, hasMachine: boolean = true): Record<number, FeatureVector> => {
  const rawFeatures: Record<number, FeatureVector> = {};
  const totalDraws = history.length;
  const structuralMoments = computeEmpiricalStructuralMoments(history);
  
  const lastSeen = new Map<number, number>();
  const appearances = new Map<number, number>();
  const shortAppearances = new Map<number, number>();

  history.forEach((draw, idx) => {
    draw.gagnants.forEach((num: number) => {
      if (!lastSeen.has(num)) lastSeen.set(num, idx);
      appearances.set(num, (appearances.get(num) || 0) + 1);
      if (idx < 10) {
        shortAppearances.set(num, (shortAppearances.get(num) || 0) + 1);
      }
    });
  });

  const averageCycles = new Map<number, number>();
  for (let num = 1; num <= 90; num++) {
    const indices: number[] = [];
    history.forEach((draw, idx) => {
      if (draw.gagnants.includes(num)) indices.push(idx);
    });
    if (indices.length > 1) {
      let sumGaps = 0;
      for (let j = 0; j < indices.length - 1; j++) {
        sumGaps += (indices[j + 1] - indices[j]);
      }
      averageCycles.set(num, sumGaps / (indices.length - 1));
    } else {
      averageCycles.set(num, 18.0);
    }
  }

  const lastDrawWinners = history[0].gagnants;
  const pastResults = history.slice(1);
  const markovTransitions = new Map<number, Map<number, number>>();
  
  pastResults.forEach((draw, idx) => {
    const nextDraw = idx > 0 ? pastResults[idx - 1] : history[0];
    const decay = Math.pow(timeDecay, idx + 1);
    
    draw.gagnants.forEach((leader: number) => {
      if (lastDrawWinners.includes(leader)) {
        if (!markovTransitions.has(leader)) {
          markovTransitions.set(leader, new Map());
        }
        const followers = markovTransitions.get(leader)!;
        nextDraw.gagnants.forEach((follower: number) => {
          followers.set(follower, (followers.get(follower) || 0) + decay);
        });
      }
    });
  });

  for (let num = 1; num <= 90; num++) {
    // 1. repeatShort
    let repeatRaw = 0;
    for (let t = 0; t < lookBack; t++) {
      if (history[t].gagnants.includes(num)) {
        repeatRaw += Math.pow(timeDecay, t);
      }
    }

    // 2. machineTransfer (automatiquement désactivé pour les tirages sans numéro machine)
    let machineRaw = 0;
    if (hasMachine) {
      for (let t = 0; t < lookBack; t++) {
        const mach = parseMachineWinners(history[t].machine);
        if (mach.includes(num)) {
          machineRaw += Math.pow(timeDecay, t);
        }
      }
    }

    // 3. neighbor
    let neighborRaw = 0;
    for (let t = 0; t < lookBack; t++) {
      const winners = history[t].gagnants;
      const decay = Math.pow(timeDecay, t);
      winners.forEach((w: number) => {
        const nLeft = w > 1 ? w - 1 : 90;
        const nRight = w < 90 ? w + 1 : 1;
        if (num === nLeft || num === nRight) {
          neighborRaw += decay;
        }
      });
    }

    // 4. mirror
    let mirrorRaw = 0;
    for (let t = 0; t < lookBack; t++) {
      if (history[t].gagnants.includes(91 - num)) {
        mirrorRaw += Math.pow(timeDecay, t);
      }
    }

    // 5. markov
    let markovRaw = 0;
    lastDrawWinners.forEach((leader: number) => {
      const followers = markovTransitions.get(leader);
      if (followers && followers.has(num)) {
        markovRaw += followers.get(num)!;
      }
    });

    // 6. trend
    const currentGap = lastSeen.get(num) ?? totalDraws;
    const avgGap = averageCycles.get(num) || 18.0;
    const gapRaw = 1.0 - Math.exp(-currentGap / avgGap);

    const fShort = (shortAppearances.get(num) || 0) / 10.0;
    const fLong = (appearances.get(num) || 0) / totalDraws;
    const freqRaw = fShort / (fLong + Number.EPSILON);
    const trendRaw = (gapRaw + freqRaw) / 2.0;

    // 7. seasonal (phase harmonique continue sur la cadence empirique du numéro)
    const cycle = averageCycles.get(num) || 18.0;
    const cyclePos = currentGap / cycle;
    const finalSeasonal = Math.cos(2 * Math.PI * cyclePos) * 0.5 + 0.5;

    // 8. structuralCoherence
    const testSetForCoherence = [...lastDrawWinners.slice(0, 4), num];
    const structuralCoherenceRaw = calculateCoherence(testSetForCoherence, structuralMoments) / 100.0;

    rawFeatures[num] = {
      repeatShort: repeatRaw,
      machineTransfer: machineRaw,
      neighbor: neighborRaw,
      mirror: mirrorRaw,
      markov: markovRaw,
      trend: trendRaw,
      seasonal: finalSeasonal,
      structuralCoherence: structuralCoherenceRaw
    };
  }

  return rawFeatures;
};

const normalizeSignals = (rawFeatures: Record<number, FeatureVector>): Record<number, FeatureVector> => {
  const normalizedFeatures: Record<number, FeatureVector> = {};
  const featureKeys: Array<keyof FeatureVector> = [
    'repeatShort',
    'machineTransfer',
    'neighbor',
    'mirror',
    'markov',
    'trend',
    'seasonal',
    'structuralCoherence'
  ];

  for (let num = 1; num <= 90; num++) {
    normalizedFeatures[num] = {} as FeatureVector;
  }

  featureKeys.forEach(key => {
    const values: number[] = [];
    for (let num = 1; num <= 90; num++) {
      values.push(rawFeatures[num][key]);
    }

    const sortedVals = [...values].sort((a, b) => a - b);
    const median = sortedVals[45];
    const mean = values.reduce((a, b) => a + b, 0) / 90;
    const stdDev = Math.sqrt(values.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / 90) || 1.0;

    for (let num = 1; num <= 90; num++) {
      const val = rawFeatures[num][key];
      const z = (val - median) / (stdDev + Number.EPSILON);
      normalizedFeatures[num][key] = 1.0 / (1.0 + Math.exp(-z));
    }
  });

  return normalizedFeatures;
};

// --- EXECUTE SERVEUR ---

export async function handlePredictElite(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const body = reqBody || await req.json();
    const validation = PredictionRequestSchema.safeParse(body);
    
    if (!validation.success) {
      return new Response(JSON.stringify({ error: "Invalid Request payload", details: validation.error.format() }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 400
      });
    }

    const { history, weights: requestWeights, drawName: rawDrawName, symbioticContext } = validation.data;
    const drawName = resolveCanonicalDrawName(rawDrawName) ?? rawDrawName;

    // --- ÉTAPE 1 : ENTREE & NETTOYAGE ---
    let cleanedHistory = history.filter(d => d && d.gagnants && d.gagnants.length === 5);
    cleanedHistory = cleanedHistory.map(d => {
      const uniqGagnants = Array.from(new Set(d.gagnants)).sort((a, b) => a - b);
      return {
        ...d,
        gagnants: uniqGagnants
      };
    }).filter(d => d.gagnants.length === 5);

    const seenDraws = new Set<string>();
    cleanedHistory = cleanedHistory.filter(d => {
      const key = d.gagnants.join(',');
      if (seenDraws.has(key)) return false;
      seenDraws.add(key);
      return true;
    });

    if (cleanedHistory.length < 12) {
      return new Response(JSON.stringify({ error: "Dataset insuffisant après nettoyage des doublons (minimum 12 tirages valides requis)." }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 400
      });
    }

    console.log(`[EDGE INFERENCE] Inférence LotoPro Platinum pour ${drawName} sur ${cleanedHistory.length} tirages.`);

    // --- ÉTAPE 2 : PRE-ANALYSE ---
    const thermoState = detectThermoStatisticalRegime(cleanedHistory);
    const maxProb = Math.max(thermoState.stable, thermoState.volatile, thermoState.chaotic, thermoState.cryo);
    let regime: "stable" | "volatile" | "chaotic" | "cryo" = "stable";
    if (maxProb === thermoState.cryo) regime = "cryo";
    else if (maxProb === thermoState.volatile) regime = "volatile";
    else if (maxProb === thermoState.chaotic) regime = "chaotic";

    const adaptiveHalfLife = calculateAdaptiveHalfLife(cleanedHistory, thermoState);
    const timeDecay = Math.pow(0.5, 1.0 / adaptiveHalfLife);
    const lookBack = Math.min(Math.floor(adaptiveHalfLife), cleanedHistory.length);

    // Évaluation de la couverture machine & détection automatique des tirages sans machine
    const drawsWithMachine = cleanedHistory.filter(d => parseMachineWinners(d.machine).length > 0).length;
    const hasMachine = !isDrawWithoutMachineCanonical(drawName) && drawsWithMachine > 0;
    const machineCoverage = hasMachine ? (drawsWithMachine / cleanedHistory.length) : 0;

    // --- BASE DE DONNÉES / FEEDBACK COGNITIF & POIDS CANONIQUES ---
    const readEnv = (key: string): string | undefined => {
      const denoRuntime = (globalThis as { Deno?: { env?: { get?: (k: string) => string | undefined } } }).Deno;
      return typeof denoRuntime?.env?.get === 'function' ? denoRuntime.env.get(key) : undefined;
    };
    const supabaseUrl = readEnv('SUPABASE_URL');
    const supabaseKey = readEnv('SUPABASE_SERVICE_ROLE_KEY') || readEnv('SUPABASE_ANON_KEY');
    let perfStats: Record<string, { hits: number; count: number }> | null = null;
    let storedDbWeights: Record<string, unknown> | null = null;
    if (supabaseUrl && supabaseKey) {
      try {
        const supabase = createClient(supabaseUrl, supabaseKey);
        const [perfRes, weightConfigRes] = await Promise.all([
          getPerformanceMemoryByRegime(supabase, drawName),
          supabase
            .from('model_weights_config')
            .select('weights')
            .eq('draw_name', drawName)
            .maybeSingle(),
        ]);
        perfStats = perfRes;
        if (!weightConfigRes.error && weightConfigRes.data?.weights) {
          storedDbWeights = weightConfigRes.data.weights as Record<string, unknown>;
        }
      } catch (err) {
        console.warn("[EDGE] Échec d'accès à la table de performance/poids, continuation en mode autonome:", err);
      }
    }

    const historyForGenes = cleanedHistory.map((d) => ({
      gagnants: d.gagnants,
      machine: hasMachine ? parseMachineWinners(d.machine) : [],
    }));
    const rawWeightsSource =
      requestWeights && Object.keys(requestWeights).length > 0
        ? requestWeights
        : storedDbWeights;
    const canonicalWeights = canonicalizeGeneWeights(rawWeightsSource, {
      drawName,
      history: historyForGenes,
    });

    // --- ÉTAPE 3 : SCORING ENGINE (8 SIGNAUX THERMO-ADAPTATIFS + 24 GÈNES CANONIQUES) ---
    const rawSignals = extractSignals(cleanedHistory, adaptiveHalfLife, lookBack, timeDecay, hasMachine);
    const normalizedSignals = normalizeSignals(rawSignals);
    if (!hasMachine) {
      for (let num = 1; num <= 90; num++) {
        normalizedSignals[num].machineTransfer = 0;
      }
    }

    const canonicalGeneScores = reconstructDeterministicGeneScores(historyForGenes, [...CANONICAL_GENE_KEYS]);
    if (!hasMachine && canonicalGeneScores.machine_transfer) {
      canonicalGeneScores.machine_transfer.fill(0);
    }

    const activeCanonicalGeneWeights: Record<string, number> = {};
    let activeCanonicalWeightSum = 0;
    for (const gKey of CANONICAL_GENE_KEYS) {
      const wGene = canonicalWeights[gKey] ?? 0;
      const vec = canonicalGeneScores[gKey];
      if (wGene <= 0 || !vec || vec.length < DOMAIN_SIZE) {
        activeCanonicalGeneWeights[gKey] = 0;
        continue;
      }
      let minV = Infinity;
      let maxV = -Infinity;
      for (let idx = 0; idx < DOMAIN_SIZE; idx++) {
        const v = Number(vec[idx] ?? 0);
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
      if (maxV - minV <= 1e-6) {
        activeCanonicalGeneWeights[gKey] = 0;
        continue;
      }
      activeCanonicalGeneWeights[gKey] = wGene;
      activeCanonicalWeightSum += wGene;
    }

    const canonical24Ensemble: Record<number, number> = {};
    for (let num = 1; num <= DOMAIN_SIZE; num++) {
      let s = 0;
      if (activeCanonicalWeightSum > 0) {
        for (const gKey of CANONICAL_GENE_KEYS) {
          const wGene = activeCanonicalGeneWeights[gKey] ?? 0;
          if (wGene > 0) {
            s += (wGene / activeCanonicalWeightSum) * Number(canonicalGeneScores[gKey]?.[num - 1] ?? 0);
          }
        }
      } else {
        for (const gKey of CANONICAL_GENE_KEYS) {
          const wGene = canonicalWeights[gKey] ?? 0;
          if (wGene > 0) {
            s += wGene * Number(canonicalGeneScores[gKey]?.[num - 1] ?? 0);
          }
        }
      }
      canonical24Ensemble[num] = s;
    }

    // Pondérations familiales dérivées continûment des 24 poids canoniques (zéro constantes arbitraires)
    const cw = (k: string) => Number(canonicalWeights[k] ?? 0);
    const rawW_repeat = (1.0 / 8.0) + cw('frequency') + cw('momentum');
    const rawW_machine = hasMachine ? ((1.0 / 8.0) * (0.5 + machineCoverage) + cw('machine_transfer')) : 0.0;
    const rawW_neighbor = (1.0 / 8.0) + cw('spatial') + cw('derived_neighbor') + cw('gap_band_sequence');
    const rawW_mirror = (1.0 / 8.0) + cw('shadow') + cw('affinity') + cw('jaccard');
    const rawW_markov = (1.0 / 8.0) + cw('markov') + cw('network');
    const rawW_trend = (1.0 / 8.0) + cw('gap') + cw('gap_trend') + cw('gap_cadence') + cw('gap_pattern') + cw('gap_sequence') + cw('bayes');
    const rawW_seasonal = (1.0 / 8.0) + cw('spectral') + cw('temporal') + cw('inter_monthly_resonance') + cw('echo_state') + cw('sequence_pattern');
    const rawW_structuralCoherence = (1.0 / 8.0) + cw('fractal') + cw('isolation_anomaly');

    // Modulation continue selon le régime thermodynamique détecté
    const cryoMod = thermoState.cryo;
    const volatileMod = thermoState.volatile;
    const chaoticMod = thermoState.chaotic;

    let modW_repeat = rawW_repeat * Math.exp(0.35 * cryoMod - 0.35 * volatileMod);
    let modW_machine = hasMachine ? rawW_machine * Math.exp(-0.35 * cryoMod) : 0.0;
    let modW_neighbor = rawW_neighbor * Math.exp(-0.3 * cryoMod + 0.35 * volatileMod);
    let modW_mirror = rawW_mirror * Math.exp(0.3 * volatileMod);
    let modW_markov = rawW_markov * Math.exp(0.3 * cryoMod);
    let modW_trend = rawW_trend * Math.exp(0.3 * cryoMod);
    let modW_seasonal = rawW_seasonal;
    let modW_structuralCoherence = rawW_structuralCoherence * Math.exp(-0.25 * volatileMod);

    // Harmonisation différentiable continue proportionnelle à chaoticMod ∈ [0, 1]
    const denom = hasMachine ? 8.0 : 7.0;
    const avgW = (modW_repeat + (hasMachine ? modW_machine : 0.0) + modW_neighbor + modW_mirror + modW_markov + modW_trend + modW_seasonal + modW_structuralCoherence) / denom;
    modW_repeat = modW_repeat * (1.0 - chaoticMod) + avgW * chaoticMod;
    if (hasMachine) {
      modW_machine = modW_machine * (1.0 - chaoticMod) + avgW * chaoticMod;
    }
    modW_neighbor = modW_neighbor * (1.0 - chaoticMod) + avgW * chaoticMod;
    modW_mirror = modW_mirror * (1.0 - chaoticMod) + avgW * chaoticMod;
    modW_markov = modW_markov * (1.0 - chaoticMod) + avgW * chaoticMod;
    modW_trend = modW_trend * (1.0 - chaoticMod) + avgW * chaoticMod;
    modW_seasonal = modW_seasonal * (1.0 - chaoticMod) + avgW * chaoticMod;
    modW_structuralCoherence = modW_structuralCoherence * (1.0 - chaoticMod) + avgW * chaoticMod;

    // Intégration continue de la mémoire de performance (atténuée par tanh(count / 18))
    if (perfStats && perfStats[regime] && perfStats[regime].count > 0) {
      const regStat = perfStats[regime];
      const avgHits = regStat.hits / regStat.count;
      const memoryStrength = Math.tanh(regStat.count / SAMPLE_CYCLE_SCALE);
      const hitDelta = Math.tanh((avgHits - UNIFORM_EXPECTED_HITS_TOP5) / Math.max(0.1, UNIFORM_EXPECTED_HITS_TOP5));
      const trendGain = Math.exp(0.18 * memoryStrength * hitDelta * (thermoState.cryo + thermoState.stable));
      const structGain = Math.exp(0.18 * memoryStrength * hitDelta * (thermoState.volatile + thermoState.chaotic));
      modW_trend *= trendGain;
      modW_repeat *= trendGain;
      modW_neighbor *= structGain;
      modW_mirror *= structGain;
    }

    const sumW = Math.max(1e-9, modW_repeat + modW_machine + modW_neighbor + modW_mirror + modW_markov + modW_trend + modW_seasonal + modW_structuralCoherence);

    const w = {
      repeatShort: modW_repeat / sumW,
      machineTransfer: hasMachine ? modW_machine / sumW : 0.0,
      neighbor: modW_neighbor / sumW,
      mirror: modW_mirror / sumW,
      markov: modW_markov / sumW,
      trend: modW_trend / sumW,
      seasonal: modW_seasonal / sumW,
      structuralCoherence: modW_structuralCoherence / sumW
    };

    const weightedScores: Record<number, number> = {};
    let totalScoreSum = 0;
    let t1ScoreSum = 0;
    const t1Winners = cleanedHistory[0].gagnants;

    for (let num = 1; num <= 90; num++) {
      const f = normalizedSignals[num];

      const act_inertia = (f.repeatShort + f.trend) / 2.0;
      const act_structure = (f.mirror + f.neighbor + f.structuralCoherence) / 3.0;
      const act_transition = hasMachine ? (f.markov + f.machineTransfer) / 2.0 : f.markov;
      const act_seasonal = f.seasonal;

      const families = [act_inertia, act_structure, act_transition, act_seasonal];
      const activeFamiliesSmooth = families.reduce(
        (acc, v) => acc + 1.0 / (1.0 + Math.exp(-6.0 * (v - 0.5))),
        0
      );

      const inertiaOverlap = Math.max(0, Math.min(f.repeatShort, f.trend) - 0.5);
      const structureOverlap =
        (Math.max(0, Math.min(f.mirror, f.neighbor) - 0.5) +
          Math.max(0, Math.min(f.neighbor, f.structuralCoherence) - 0.5) +
          Math.max(0, Math.min(f.mirror, f.structuralCoherence) - 0.5)) /
        3.0;
      const transitionOverlap = hasMachine ? Math.max(0, Math.min(f.markov, f.machineTransfer) - 0.5) : 0;

      const overlapPenalty = Math.min(0.25, 0.25 * (inertiaOverlap + structureOverlap + transitionOverlap));
      const diversityBonus = 0.85 + 0.15 * (activeFamiliesSmooth / 4.0);

      const legacyFeatureScore =
        w.repeatShort * f.repeatShort +
        w.machineTransfer * f.machineTransfer +
        w.neighbor * f.neighbor +
        w.mirror * f.mirror +
        w.markov * f.markov +
        w.trend * f.trend +
        w.seasonal * f.seasonal +
        w.structuralCoherence * f.structuralCoherence;

      // Combinaison convexe continue : 50% architecture thermo-adaptative 8 axes + 50% ensemble canonique 24 gènes
      const baseLinearScore = 0.5 * legacyFeatureScore + 0.5 * (canonical24Ensemble[num] ?? legacyFeatureScore);
      const score = baseLinearScore * (1.0 - overlapPenalty) * diversityBonus;
      weightedScores[num] = score;
      totalScoreSum += score;

      if (t1Winners.includes(num)) {
        t1ScoreSum += score;
      }
    }

    // --- GARDE-FOU CONTINU ANTI-SUR-REACTION AU DERNIER TIRAGE (T-1) ---
    const recentDominanceRatio = t1ScoreSum / (totalScoreSum || 1.0);
    const warnings: string[] = [];
    const t1Sigmoid = 1.0 / (1.0 + Math.exp(-12.0 * (recentDominanceRatio - 0.45)));
    const t1Attenuation = 1.0 - 0.35 * t1Sigmoid;
    t1Winners.forEach((num: number) => {
      weightedScores[num] *= t1Attenuation;
    });
    if (recentDominanceRatio > 0.45) {
      warnings.push("Avertissement : Forte dépendance détectée par rapport au tirage T-1. Atténuation continue appliquée.");
    }

    // SymbioticContext boost (dérivé continûment de la densité combinatoire 5/90)
    const hotZoneBoost = 1.0 + 2.0 * (DRAW_PICK_SIZE / DOMAIN_SIZE);
    if (symbioticContext?.spatialHotZones && Array.isArray(symbioticContext.spatialHotZones)) {
      symbioticContext.spatialHotZones.forEach((num: number) => {
        if (weightedScores[num] !== undefined) {
          weightedScores[num] *= hotZoneBoost;
        }
      });
    }

    // --- SHRINKAGE & CALIBRATION STAGE (CONTINU, ZÉRO CONSTANTE ARBITRAIRE) ---
    const allWeightedScores = Object.values(weightedScores).sort((a, b) => b - a);
    const topWindowCount = Math.min(allWeightedScores.length, DRAW_PICK_SIZE * 4);
    const top20Scores = allWeightedScores.slice(0, topWindowCount);
    const top20Mean = top20Scores.reduce((a, b) => a + b, 0) / Math.max(1, top20Scores.length);
    const top20Variance = top20Scores.reduce((sum, s) => sum + Math.pow(s - top20Mean, 2), 0) / Math.max(1, top20Scores.length);
    const scoreStd = Math.sqrt(top20Variance) || 1e-6;
    const top1 = top20Scores[0] ?? 0;
    const midWindowIdx = Math.min(top20Scores.length - 1, DRAW_PICK_SIZE * 2 - 1);
    const top10ScoreVal = top20Scores[midWindowIdx] ?? top1;
    const scoreGap = top1 - top10ScoreVal;
    const sumTop5 = top20Scores.slice(0, DRAW_PICK_SIZE).reduce((a, b) => a + b, 0);
    const sumTop20 = top20Scores.reduce((a, b) => a + b, 0) || 1.0;
    const concentration = sumTop5 / sumTop20;

    const uniformTopShare = DRAW_PICK_SIZE / Math.max(DRAW_PICK_SIZE + 1, top20Scores.length);
    const excessConcentration = Math.max(0, concentration - uniformTopShare) / (1.0 - uniformTopShare);
    const scoreCV = scoreStd / Math.max(1e-6, Math.abs(top20Mean));
    const relativeGap = Math.max(0, scoreGap) / Math.max(1e-6, Math.abs(top20Mean));
    const instabilityPenalty = excessConcentration + scoreCV + relativeGap;

    // Calcul de contradiction des signaux
    const top5NumsForContradiction = Object.entries(weightedScores)
      .sort((a, b) => b[1] - a[1])
      .slice(0, DRAW_PICK_SIZE)
      .map(e => Number(e[0]));

    let totalTop5FeatureVariance = 0;
    top5NumsForContradiction.forEach(num => {
      const f = normalizedSignals[num];
      const fVals = hasMachine
        ? [f.repeatShort, f.machineTransfer, f.neighbor, f.mirror, f.markov, f.trend, f.seasonal, f.structuralCoherence]
        : [f.repeatShort, f.neighbor, f.mirror, f.markov, f.trend, f.seasonal, f.structuralCoherence];
      const fMean = fVals.reduce((a, b) => a + b, 0) / fVals.length;
      const fVar = fVals.reduce((sum, val) => sum + Math.pow(val - fMean, 2), 0) / fVals.length;
      totalTop5FeatureVariance += fVar;
    });
    const contradictionPenalty = totalTop5FeatureVariance / DRAW_PICK_SIZE;

    const clamp = (min: number, max: number, val: number) => Math.max(min, Math.min(max, val));
    const maxShrinkAmplitude = DRAW_PICK_SIZE / SAMPLE_CYCLE_SCALE; // 5/18 ≈ 0.2778
    const shrinkage = 1.0 - maxShrinkAmplitude * Math.tanh(instabilityPenalty + contradictionPenalty);

    const calibratedScores: Record<number, number> = {};
    const globalMean = Object.values(weightedScores).reduce((a, b) => a + b, 0) / DOMAIN_SIZE;
    const alpha = 1.0 + (SAMPLE_CYCLE_SCALE / DRAW_PICK_SIZE) * thermoState.chaotic;

    for (let num = 1; num <= DOMAIN_SIZE; num++) {
      const f = normalizedSignals[num];
      const fVals = hasMachine
        ? [f.repeatShort, f.machineTransfer, f.neighbor, f.mirror, f.markov, f.trend, f.seasonal, f.structuralCoherence]
        : [f.repeatShort, f.neighbor, f.mirror, f.markov, f.trend, f.seasonal, f.structuralCoherence];
      const numMean = fVals.reduce((a, b) => a + b, 0) / fVals.length;
      const numVariance = fVals.reduce((sum, val) => sum + Math.pow(val - numMean, 2), 0) / fVals.length;

      const signalVarianceMultiplier = Math.exp(-alpha * numVariance);
      const weightedScore = weightedScores[num];
      const rawCalibrated = globalMean + signalVarianceMultiplier * (weightedScore - globalMean);

      calibratedScores[num] = rawCalibrated * shrinkage;
    }

    // Projection sur le polytope des marginales cohérentes (Σ_{i=1..90} q_i = 5.0)
    const scoreArray90 = Array.from({ length: DOMAIN_SIZE }, (_, idx) => calibratedScores[idx + 1] ?? 0);
    const coherentMarginals = projectScoresToCoherentMarginals(scoreArray90, DRAW_PICK_SIZE);
    const numberProbabilities: Record<number, number> = {};
    for (let num = 1; num <= DOMAIN_SIZE; num++) {
      numberProbabilities[num] = Number(coherentMarginals[num - 1].toFixed(6));
    }

    // --- ÉTAPE 5 : SÉLECTION DIVERSIFIÉE CONTINUE (ZÉRO PORTES BINAIRES) ---
    const selected: number[] = [];
    const familyCounts: Record<string, number> = {
      inertia: 0,
      structure: 0,
      transition: 0,
      seasonal: 0
    };

    const decadeDecayFactor = 1.0 - 1.0 / DRAW_PICK_SIZE; // 4/5 = 0.80 par collision de dizaine
    const lastDigitDecayFactor = 1.0 - (2.0 * DRAW_PICK_SIZE) / DOMAIN_SIZE; // 1 - 10/90 ≈ 0.8889
    const mirrorDecayFactor = 1.0 - DRAW_PICK_SIZE / SAMPLE_CYCLE_SCALE; // 1 - 5/18 ≈ 0.7222

    for (let step = 0; step < DRAW_PICK_SIZE; step++) {
      let bestNum = 1;
      let bestSelectionScore = -Infinity;

      const t1Count = selected.filter(sel => t1Winners.includes(sel)).length;
      const neighborsCount = selected.filter(sel =>
        selected.some(other => other !== sel && Math.abs(sel - other) === 1)
      ).length / 2;

      for (let num = 1; num <= DOMAIN_SIZE; num++) {
        if (selected.includes(num)) continue;

        const score = calibratedScores[num];

        const f = normalizedSignals[num];
        const famInertia = (f.repeatShort + f.trend) / 2.0;
        const famStructure = (f.mirror + f.neighbor + f.structuralCoherence) / 3.0;
        const famTransition = hasMachine ? (f.markov + f.machineTransfer) / 2.0 : f.markov;
        const famSeasonal = f.seasonal;

        const famVals = [famInertia, famStructure, famTransition, famSeasonal];
        const maxIdx = famVals.indexOf(Math.max(...famVals));
        const dominantFamily = ["inertia", "structure", "transition", "seasonal"][maxIdx];

        // Pénalisation gaussienne continue de sur-concentration par famille
        const curFamCount = familyCounts[dominantFamily] || 0;
        const familyPenalty = Math.exp(-(curFamCount * curFamCount) / DRAW_PICK_SIZE);

        let decadePenalty = 1.0;
        let lastDigitPenalty = 1.0;
        let consecutivePenalty = 1.0;
        let mirrorPenalty = 1.0;

        const numDecade = Math.floor((num - 1) / 10);
        const numLastDigit = num % 10;

        selected.forEach(sel => {
          const selDecade = Math.floor((sel - 1) / 10);
          const selLastDigit = sel % 10;

          if (numDecade === selDecade) {
            decadePenalty *= decadeDecayFactor;
          }
          if (numLastDigit === selLastDigit) {
            lastDigitPenalty *= lastDigitDecayFactor;
          }
          if (Math.abs(num - sel) === 1) {
            consecutivePenalty *= Math.exp(-((1.0 + neighborsCount) * DRAW_PICK_SIZE) / SAMPLE_CYCLE_SCALE);
          }
          if (num === (DOMAIN_SIZE + 1) - sel) {
            mirrorPenalty *= mirrorDecayFactor;
          }
        });

        const t1Penalty = t1Winners.includes(num)
          ? Math.exp(-(t1Count * DRAW_PICK_SIZE) / SAMPLE_CYCLE_SCALE)
          : 1.0;

        const totalPenalty = familyPenalty * decadePenalty * lastDigitPenalty * consecutivePenalty * mirrorPenalty * t1Penalty;
        const selectionScore = score * totalPenalty;

        if (selectionScore > bestSelectionScore) {
          bestSelectionScore = selectionScore;
          bestNum = num;
        }
      }

      selected.push(bestNum);

      const f = normalizedSignals[bestNum];
      const famInertia = (f.repeatShort + f.trend) / 2.0;
      const famStructure = (f.mirror + f.neighbor + f.structuralCoherence) / 3.0;
      const famTransition = hasMachine ? (f.markov + f.machineTransfer) / 2.0 : f.markov;
      const famSeasonal = f.seasonal;
      const famVals = [famInertia, famStructure, famTransition, famSeasonal];
      const maxIdx = famVals.indexOf(Math.max(...famVals));
      const dominantFamily = ["inertia", "structure", "transition", "seasonal"][maxIdx];
      familyCounts[dominantFamily] = (familyCounts[dominantFamily] || 0) + 1;
    }

    selected.sort((a, b) => a - b);

    const candidatesList = Object.entries(calibratedScores)
      .map(e => ({ num: Number(e[0]), score: e[1] }))
      .filter(item => !selected.includes(item.num))
      .sort((a, b) => b.score - a.score || a.num - b.num)
      .map(item => item.num);

    const candidates = candidatesList.slice(0, 10);

    // --- CALIBRATION DE CONFIANCE HARMONISÉE AVEC predictionFinalize.ts ---
    const allScoresList = Object.values(calibratedScores);
    const globalMeanScore = allScoresList.reduce((a, b) => a + b, 0) / (allScoresList.length || 1);
    const globalVar = allScoresList.reduce((sum, s) => sum + Math.pow(s - globalMeanScore, 2), 0) / (allScoresList.length || 1);
    const globalStd = Math.sqrt(globalVar) || 1e-6;

    const topScoresList = selected.map(num => calibratedScores[num] || 0);
    const topMeanScore = topScoresList.reduce((a, b) => a + b, 0) / (topScoresList.length || 1);

    const snrVal = (topMeanScore - globalMeanScore) / globalStd;
    const snrStability = 1.0 / (1.0 + Math.exp(-snrVal));
    const contradictionFactor = 1.0 / (1.0 + Math.exp(contradictionPenalty));
    const stabilityScore = Math.max(0.1, Math.min(1.0, snrStability * contradictionFactor));

    const uniformMarginal = DRAW_PICK_SIZE / DOMAIN_SIZE; // 5/90 ≈ 0.055556
    const sumSelectedProbs = selected.reduce(
      (sum, num) => sum + (numberProbabilities[num] ?? uniformMarginal),
      0
    );
    const meanSelectedProb = selected.length > 0 ? sumSelectedProbs / selected.length : uniformMarginal;
    const expectedLift = parseFloat((meanSelectedProb / uniformMarginal).toFixed(3));
    const confidenceScore = Math.max(1, Math.min(99, Math.round(meanSelectedProb * 100)));

    const stabilityPct = Math.round(stabilityScore * 100);
    let confidenceBand: "faible" | "moderee" | "structuree" | "elevee" = "moderee";
    if (stabilityPct >= 80) confidenceBand = "elevee";
    else if (stabilityPct >= 60) confidenceBand = "structuree";
    else if (stabilityPct >= 40) confidenceBand = "moderee";
    else confidenceBand = "faible";

    const dominantFamilies = Object.entries(familyCounts)
      .filter(e => e[1] > 0)
      .sort((a, b) => b[1] - a[1])
      .map(e => e[0]);

    const activeRegimeProb = Math.round(maxProb * 100);
    const analysisMessage = `Prédiction calculée via l'architecture Deno Edge predict-elite-v2 (${CANONICAL_GENE_KEYS.length} gènes canoniques). Régime détecté : ${regime.toUpperCase()} (${activeRegimeProb}% de confiance régime). Stabilité SNR=${stabilityPct}%, lift marginal=${expectedLift.toFixed(2)}x, familles : ${dominantFamilies.join(', ')}.`;

    // Breakdown hybride complet 90 boules : 24 gènes canoniques [0..100] + 8 clés résumé + score
    const finalBreakdown: Record<number, Record<string, number>> = {};
    for (let num = 1; num <= DOMAIN_SIZE; num++) {
      const f = normalizedSignals[num];
      const geneEntries: Record<string, number> = {};
      for (const gKey of CANONICAL_GENE_KEYS) {
        if (!hasMachine && gKey === 'machine_transfer') {
          geneEntries[gKey] = 0;
        } else {
          geneEntries[gKey] = Math.round(
            clamp(0, 1, Number(canonicalGeneScores[gKey]?.[num - 1] ?? 0)) * 100
          );
        }
      }
      finalBreakdown[num] = {
        ...geneEntries,
        repeatShort: Math.round(f.repeatShort * 100),
        machineTransfer: hasMachine ? Math.round(f.machineTransfer * 100) : 0,
        neighbor: Math.round(f.neighbor * 100),
        mirror: Math.round(f.mirror * 100),
        markov: Math.round(f.markov * 100),
        trend: Math.round(f.trend * 100),
        seasonal: Math.round(f.seasonal * 100),
        structuralCoherence: Math.round(f.structuralCoherence * 100),
        score: Math.round(calibratedScores[num] * 100),
      };
    }

    const selectedMoments = computeEmpiricalStructuralMoments(cleanedHistory);

    const predictionResponse = {
      drawName,
      suggestedNumbers: selected,
      candidates: candidates,
      confidenceBand,
      stabilityScore: parseFloat(stabilityScore.toFixed(3)),
      expectedLift,
      regime,
      dominantFamilies,
      warnings,
      breakdown: finalBreakdown,
      numberProbabilities,
      decisionDna: canonicalWeights,
      modelVersion: FORENSIC_MODEL_VERSION,
      engineVersion: "predict-elite-v2" as const,
      analysis: analysisMessage,
      timestamp: Date.now(),
      confidence: confidenceScore,
      confidenceNote: `Indique la probabilité marginale projetée (${(meanSelectedProb * 100).toFixed(2)}% vs référence uniforme 5/90, lift=${expectedLift.toFixed(2)}x) — ne constitue pas une garantie de gain.`,
      realityAlignment: Math.max(10, Math.min(99, Math.round(stabilityScore * 50 + calculateCoherence(selected, selectedMoments) * 0.5))),
      realityAlignmentNote: "Indicateur interne de cohérence du moteur — ne reflète PAS une probabilité de gain."
    };

    return new Response(JSON.stringify(predictionResponse), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    });

  } catch (error: unknown) {
    const errMessage = error instanceof Error ? error.message : "Erreur interne Edge";
    console.error("[EDGE ERROR]", error);
    return new Response(JSON.stringify({ error: errMessage }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    });
  }
}

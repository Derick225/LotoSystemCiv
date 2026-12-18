import { createClient } from "supabase";
import { z } from "zod";
import { corsHeaders } from "../../_shared/cors.ts";
import { DrawResult } from "../../_shared/types.ts";
import {
  CANONICAL_GENE_KEYS,
  DOMAIN_SIZE,
  DRAW_PICK_SIZE,
  canonicalizeGeneWeights,
  isDrawWithoutMachineCanonical,
  projectScoresToCoherentMarginals,
  reconstructDeterministicGeneScores,
} from "../../_shared/forensic-learning-engine.ts";
import { resolveCanonicalDrawName } from "../../_shared/lotobonheur-parser.ts";

// --- VALIDATION SCHEMA ---
const SimulationDrawSchema = z.object({
  date: z.string().optional().nullable(),
  gagnants: z.array(z.number().int().min(1).max(DOMAIN_SIZE)).length(DRAW_PICK_SIZE),
  machine: z.union([z.array(z.number().int().min(1).max(DOMAIN_SIZE)), z.string()]).optional().nullable(),
});

const SimulationRequestSchema = z.object({
  drawName: z.string().min(1),
  history: z.array(SimulationDrawSchema).min(12, "Minimum 12 tirages requis pour la simulation."),
  weights: z.record(z.string(), z.number()).optional().default({}),
  depth: z.number().int().min(1).max(500),
  strategy: z.enum(["FLAT", "MARTINGALE", "KELLY", "CONFIDENCE_SMART"]).default("FLAT"),
});

type SimulationStrategy = "FLAT" | "MARTINGALE" | "KELLY" | "CONFIDENCE_SMART";

const normalizeMachineNumbers = (val: unknown, withoutMachine: boolean): number[] => {
  if (withoutMachine || !val) return [];
  if (Array.isArray(val)) {
    return val.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= DOMAIN_SIZE);
  }
  if (typeof val === "string") {
    return val
      .split(/[\s,;-]+/)
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= DOMAIN_SIZE);
  }
  return [];
};

const executeSimulation = (
  drawName: string,
  history: DrawResult[],
  rawWeights: Record<string, number>,
  depth: number,
  strategy: SimulationStrategy,
) => {
  const withoutMachine = isDrawWithoutMachineCanonical(drawName);
  const sanitizedHistory = history.map((d) => ({
    ...d,
    machine: normalizeMachineNumbers((d as any).machine, withoutMachine),
  }));
  const canonicalWeights = canonicalizeGeneWeights(rawWeights, {
    drawName,
    history: sanitizedHistory,
  });

  let balance = 50000;
  const initialBalance = 50000;
  const ticketCost = 100;

  let hitsCount = 0;
  let totalSpent = 0;
  let totalWon = 0;
  let maxDrawdown = 0;
  let maxBalance = balance;
  let consecutiveLosses = 0;
  let maxConsecutiveLosses = 0;

  const reportHistory = [];
  const warmupWindow = 12;
  const simulatedDepth = Math.min(depth, Math.max(0, sanitizedHistory.length - warmupWindow));

  const simulationWindow = sanitizedHistory.slice(0, simulatedDepth + warmupWindow).reverse();

  for (let i = warmupWindow; i < simulationWindow.length; i++) {
    const actualDraw = simulationWindow[i];
    const recentHistory = simulationWindow.slice(0, i).reverse().slice(0, 64);

    // Scoring canonique à 24 gènes sur l'historique strictement antérieur (domaine exact 1..90)
    const geneScores = reconstructDeterministicGeneScores(recentHistory, [...CANONICAL_GENE_KEYS]);
    if (withoutMachine && geneScores.machine_transfer) {
      geneScores.machine_transfer.fill(0);
    }

    const rawScores90: number[] = new Array(DOMAIN_SIZE).fill(0);
    for (let idx = 0; idx < DOMAIN_SIZE; idx++) {
      let s = 0;
      for (const gKey of CANONICAL_GENE_KEYS) {
        const w = canonicalWeights[gKey] ?? 0;
        if (w > 0) {
          s += w * Number(geneScores[gKey]?.[idx] ?? 0);
        }
      }
      rawScores90[idx] = s;
    }

    const marginals = projectScoresToCoherentMarginals(rawScores90, DRAW_PICK_SIZE);
    const ranked = marginals
      .map((prob, idx) => ({ num: idx + 1, score: prob }))
      .sort((a, b) => b.score - a.score || a.num - b.num);
    const topPredictions = ranked.slice(0, DRAW_PICK_SIZE).map((s) => s.num);

    // Calcul continu de la clarté informationnelle (entropie relative de Shannon sur le simplexe)
    const maxH = Math.log(DOMAIN_SIZE);
    let h = 0;
    for (let idx = 0; idx < DOMAIN_SIZE; idx++) {
      const p = Math.max(1e-12, marginals[idx] / DRAW_PICK_SIZE);
      h -= p * Math.log(p);
    }
    const signalClarity = Math.max(0, Math.min(1, 1.0 - h / maxH));

    let wager = ticketCost;
    if (strategy === "MARTINGALE") {
      wager = ticketCost * Math.pow(2, Math.min(consecutiveLosses, 10));
      if (wager > balance) wager = balance;
    } else if (strategy === "KELLY") {
      const empiricalWinRate = hitsCount / Math.max(1, i - warmupWindow);
      const edge = Math.max(Math.exp(-4.0), empiricalWinRate * 0.5);
      const odds = 10;
      const f = (edge * odds - (1 - edge)) / odds;
      wager = Math.max(ticketCost, balance * Math.max(Math.exp(-6.0), Math.min(f, Math.exp(-2.0))));
    } else if (strategy === "CONFIDENCE_SMART") {
      const topShare =
        ranked.slice(0, DRAW_PICK_SIZE).reduce((acc, item) => acc + item.score, 0) / DRAW_PICK_SIZE;
      const baselineShare = DRAW_PICK_SIZE / DOMAIN_SIZE;
      const liftRatio = Math.max(0, (topShare - baselineShare) / Math.max(1e-6, baselineShare));
      const smartFactor = 1.0 + 3.0 * Math.tanh(signalClarity * 3.0 + liftRatio * 0.5);
      wager = Math.min(balance, Math.round(ticketCost * smartFactor));
    }

    if (wager > balance || wager <= 0) break;

    balance -= wager;
    totalSpent += wager;

    let hitsInDraw = 0;
    if (actualDraw && actualDraw.gagnants) {
      hitsInDraw = topPredictions.filter((p) => actualDraw.gagnants.includes(p)).length;
    }

    const isHit = hitsInDraw >= 2;

    let won = 0;
    if (isHit) {
      hitsCount++;
      won = wager * (hitsInDraw * 7.5);
      balance += won;
      totalWon += won;
      consecutiveLosses = 0;
    } else {
      consecutiveLosses++;
      if (consecutiveLosses > maxConsecutiveLosses) maxConsecutiveLosses = consecutiveLosses;
    }

    if (balance > maxBalance) maxBalance = balance;
    const drawdown = maxBalance > 0 ? ((maxBalance - balance) / maxBalance) * 100 : 0;
    if (drawdown > maxDrawdown) maxDrawdown = drawdown;

    reportHistory.push({
      date: actualDraw.date,
      balance,
      wager,
      won,
      isHit,
      hitsInDraw,
    });

    if (balance <= 0) break;
  }

  const netProfit = balance - initialBalance;
  const roi = totalSpent > 0 ? (netProfit / totalSpent) * 100 : 0;
  const winRate = simulatedDepth > 0 ? (hitsCount / simulatedDepth) * 100 : 0;

  return {
    drawName,
    strategy,
    finalBalance: balance,
    netProfit,
    roi,
    maxDrawdown,
    maxConsecutiveLosses,
    winRate,
    totalWon,
    totalSpent,
    history: reportHistory,
    status: balance <= 0 ? "BANKRUPT" : "ALIVE",
  };
};

export async function handleRunSimulation(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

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
      if (authErr || !user) {
        return new Response(JSON.stringify({ error: "Non autorisé." }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    const body = reqBody || (await req.json());
    const validation = SimulationRequestSchema.safeParse(body);

    if (!validation.success) {
      return new Response(
        JSON.stringify({ error: "Invalid Request payload", details: validation.error.format() }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 400 }
      );
    }

    const { history, weights, depth, strategy, drawName: rawDrawName } = validation.data;
    const drawName = resolveCanonicalDrawName(rawDrawName) || rawDrawName.trim();

    const report = executeSimulation(
      drawName,
      history as unknown as DrawResult[],
      weights,
      depth,
      strategy,
    );

    return new Response(JSON.stringify(report), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 200 });
  } catch (error) {
    const err = error as Error;
    return new Response(JSON.stringify({ error: err.message || "Unknown Error" }), { headers: { ...corsHeaders, "Content-Type": "application/json" }, status: 400 });
  }
}

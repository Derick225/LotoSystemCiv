import { createClient } from "supabase";
import { z } from "zod";
import { corsHeaders } from "../../_shared/cors.ts";

const AnalyzeDrawSchema = z.object({
  drawName: z.string().trim().min(1).max(80).optional(),
  history: z
    .array(
      z.object({
        gagnants: z.array(z.number().int().min(1).max(90)).min(1).max(10).optional(),
        winners: z.array(z.number().int().min(1).max(90)).min(1).max(10).optional(),
      }).passthrough()
    )
    .min(1)
    .max(2000),
});

// analyze-draw: Function to offload heavy analytical operations (spectral, fractal, topological tension)
export async function handleAnalyzeDraw(req: Request, reqBody?: any): Promise<Response> {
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
    const validation = AnalyzeDrawSchema.safeParse(rawBody);
    if (!validation.success) {
      return new Response(
        JSON.stringify({ error: "Missing or invalid required payload: history", details: validation.error.format() }),
        {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }

    const { history } = validation.data;

    // 1. Hurst Exponent Calculation (R/S analysis on occurrences over history)
    const computeHurstForNumber = (num: number, hist: typeof history): number => {
      const N = Math.min(60, hist.length);
      if (N < 10) return 0.5;

      // Presence binary series [0 or 1]
      const series: number[] = hist
        .slice(0, N)
        .map((d) => {
          const drawWinners = d.gagnants || d.winners || [];
          return drawWinners.includes(num) ? 1 : 0;
        })
        .reverse();

      const mean = series.reduce((a, b) => a + b, 0) / N;

      let cumSum = 0;
      let maxPlus = 0;
      let minMinus = 0;
      let sumSquaredDiff = 0;

      for (let i = 0; i < N; i++) {
        const diff = series[i] - mean;
        cumSum += diff;
        if (cumSum > maxPlus) maxPlus = cumSum;
        if (cumSum < minMinus) minMinus = cumSum;
        sumSquaredDiff += diff * diff;
      }

      const R = maxPlus - minMinus;
      const S = Math.sqrt(sumSquaredDiff / N) || 1.0;

      const rsRatio = Math.max(1.0, S > 0 ? R / S : 1.0);
      const H = Math.log(rsRatio) / Math.log(N);

      return isNaN(H) || !isFinite(H) ? 0.5 : Math.max(1.0 / Math.log(N), Math.min(1.0 - 1.0 / Math.log(N), H));
    };

    // Calculate average Hurst across all 90 numbers
    let totalH = 0;
    for (let i = 1; i <= 90; i++) {
      totalH += computeHurstForNumber(i, history);
    }
    const hurstExponent = totalH / 90;

    // 2. Fractal Dimension derived continuously: D = 2.0 - H
    const fractalDimension = 2.0 - hurstExponent;

    // 3. Spectral Signature: Discrete Fourier Transform (DFT) on consecutive draw overlapping winners
    const overlaps: number[] = [];
    for (let t = 0; t < history.length - 1; t++) {
      const cur = history[t].gagnants || history[t].winners || [];
      const next = history[t + 1].gagnants || history[t + 1].winners || [];
      const common = cur.filter((x: number) => next.includes(x)).length;
      overlaps.push(common);
    }

    let peakFrequency = 0.5;
    let spectralEnergy = 0.0;

    if (overlaps.length >= 2) {
      const nOverlap = overlaps.length;
      const meanOverlap = overlaps.reduce((a, b) => a + b, 0) / nOverlap;
      let maxPower = 0.0;
      let totalPower = 0.0;

      const freqStep = 1.0 / Math.max(10, nOverlap);
      for (let f = freqStep; f <= 0.5; f += freqStep) {
        let real = 0;
        let imag = 0;
        for (let t = 0; t < nOverlap; t++) {
          const centered = overlaps[t] - meanOverlap;
          const angle = 2 * Math.PI * f * t;
          real += centered * Math.cos(angle);
          imag -= centered * Math.sin(angle);
        }
        const power = (real * real + imag * imag) / nOverlap;
        totalPower += power;
        if (power > maxPower) {
          maxPower = power;
          peakFrequency = f;
        }
      }
      spectralEnergy = totalPower > 0 ? maxPower / totalPower : 0.0;
    }
    const spectralSignature = { peakFrequency, energy: spectralEnergy };

    // 4. Topological Tension on canonical 10x9 Loto 5/90 grid (cols 0..9, rows 0..8)
    // Grid centroid = (4.5, 4.0); max radius = sqrt(4.5^2 + 4^2); uniform RMS pairwise dist = sqrt(2*(Var(col)+Var(row)))
    const latestDraw = history[0]?.gagnants || history[0]?.winners || [];
    const GRID_CENTER_X = 4.5;
    const GRID_CENTER_Y = 4.0;
    const MAX_GRID_RADIUS = Math.hypot(GRID_CENTER_X, GRID_CENTER_Y);
    const UNIFORM_RMS_PAIR_DIST = Math.sqrt(2 * (8.25 + 20 / 3));

    let topologicalTension = 0.5;

    if (latestDraw.length >= 2) {
      const xCoords = latestDraw.map((n: number) => (n - 1) % 10);
      const yCoords = latestDraw.map((n: number) => Math.floor((n - 1) / 10));

      const meanX = xCoords.reduce((sum: number, val: number) => sum + val, 0) / latestDraw.length;
      const meanY = yCoords.reduce((sum: number, val: number) => sum + val, 0) / latestDraw.length;

      const pairsDist: number[] = [];
      for (let i = 0; i < latestDraw.length; i++) {
        for (let j = i + 1; j < latestDraw.length; j++) {
          pairsDist.push(Math.hypot(xCoords[i] - xCoords[j], yCoords[i] - yCoords[j]));
        }
      }

      const avgDist = pairsDist.reduce((sum: number, val: number) => sum + val, 0) / Math.max(1, pairsDist.length);
      const compressionFactor = Math.abs(avgDist - UNIFORM_RMS_PAIR_DIST) / UNIFORM_RMS_PAIR_DIST;
      const centerDrift = Math.hypot(meanX - GRID_CENTER_X, meanY - GRID_CENTER_Y) / MAX_GRID_RADIUS;
      const rawTension = 0.5 * compressionFactor + 0.5 * centerDrift;
      topologicalTension = 1.0 / (1.0 + Math.exp(-4.0 * (rawTension - 0.5)));
    }

    return new Response(
      JSON.stringify({
        status: "success",
        data: {
          spectralSignature,
          fractalDimension,
          hurstExponent,
          topologicalTension,
        },
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return new Response(JSON.stringify({ error: message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}

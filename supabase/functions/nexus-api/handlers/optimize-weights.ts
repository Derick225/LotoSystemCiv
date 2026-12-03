import { corsHeaders } from "../../_shared/cors.ts";
import { requireEdgeSession } from "../../_shared/auth.ts";
import {
  CANONICAL_ALGO_KEYS,
  buildDefaultCanonicalWeights,
  normalizeCanonicalWeights,
} from "../../_shared/algo-keys.ts";
import { computeCanonicalTopologicalLoss } from "../../_shared/forensic-learning-engine.ts";

export async function handleOptimizeWeights(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const auth = await requireEdgeSession(req, corsHeaders, {
    requireAdmin: true,
    allowCronSecret: true,
    allowServiceRole: true,
  });
  if (!auth.ok) {
    return auth.response;
  }

  try {
    const { supabase } = auth;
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

    const hasMachineData = Array.isArray(history) && history.some((d: any) => Array.isArray(d?.machine) && d.machine.length > 0);

    // Fetch current weights if not provided, normalized onto canonical 25 AlgoKeys
    let currentWeights: Record<string, number>;
    if (reqWeights && Object.keys(reqWeights).length > 0) {
      currentWeights = normalizeCanonicalWeights(reqWeights, { includeMachine: hasMachineData });
    } else {
      const { data, error } = await supabase
        .from('algo_weights')
        .select('weights')
        .eq('draw_name', drawName)
        .maybeSingle();
      if (!error && data?.weights) {
        currentWeights = normalizeCanonicalWeights(data.weights, { includeMachine: hasMachineData });
      } else {
        currentWeights = buildDefaultCanonicalWeights(hasMachineData);
      }
    }

    const getGridPos = (val: number) => {
      const row = Math.floor((val - 1) / 10);
      const col = (val - 1) % 10;
      return { row, col };
    };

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
      const signalMatrix: Record<number, Record<string, number>> = {};
      const totalDraws = context.length || 1;
      const lastWinners: number[] = context[0]?.gagnants || context[0]?.winners || [];
      const prevWinners: number[] = context[1]?.gagnants || context[1]?.winners || [];
      const lastMachine: number[] = context[0]?.machine || [];
      const localHurst = getHurstExponent(context);

      for (let i = 1; i <= 90; i++) {
        const freqCount = context.filter(d => (d.gagnants || d.winners || []).includes(i)).length;
        const lastIdx = context.findIndex(d => (d.gagnants || d.winners || []).includes(i));
        const gap = lastIdx === -1 ? totalDraws : lastIdx;
        const wasInLastMachine = lastMachine.includes(i);

        const freq = freqCount / totalDraws;
        const expGap = totalDraws / Math.max(1, freqCount);
        const gapDecay = Math.exp(-gap / Math.max(1.0, expGap));
        const spectral = Math.abs(Math.cos((2.0 * Math.PI * gap) / 18.0));

        let transitionCount = 0;
        let cooccurCount = 0;
        let lastWinnerHits = 0;
        lastWinners.forEach((lw: number) => {
          for (let d = 1; d < context.length; d++) {
            const winnersCur = context[d - 1]?.gagnants || context[d - 1]?.winners || [];
            const winnersPrev = context[d]?.gagnants || context[d]?.winners || [];
            if (winnersPrev.includes(lw) && winnersCur.includes(i)) {
              transitionCount++;
            }
            if (winnersCur.includes(lw) && winnersCur.includes(i) && lw !== i) {
              cooccurCount++;
            }
          }
          if (prevWinners.includes(lw)) lastWinnerHits++;
        });
        const markov = transitionCount / Math.max(1, totalDraws * Math.max(1, lastWinners.length));
        const jaccard = cooccurCount / Math.max(1, freqCount + lastWinnerHits + cooccurCount);

        const bayes = freq * (1.0 / (1.0 + Math.abs(gap - expGap)));
        const shortWin = Math.min(5, totalDraws);
        const momentum = context.slice(0, shortWin).filter(d => (d.gagnants || d.winners || []).includes(i)).length / Math.max(1, shortWin);

        let minGridDist = 99.0;
        let shadowKernel = 0.0;
        let mirrorDist = 99.0;
        const posI = getGridPos(i);
        lastWinners.forEach((lw: number) => {
          const posLW = getGridPos(lw);
          const dist = Math.sqrt(Math.pow(posI.row - posLW.row, 2) + Math.pow(posI.col - posLW.col, 2));
          if (dist < minGridDist) minGridDist = dist;
          shadowKernel += Math.exp(-Math.pow((i - lw) / 5.0, 2));
          const mDiff = Math.abs((91 - lw) - i);
          if (mDiff < mirrorDist) mirrorDist = mDiff;
        });
        const spatial = Math.exp(-0.5 * minGridDist);
        const shadow = Math.tanh(shadowKernel / Math.max(1, lastWinners.length));
        const derivedNeighbor = lastWinners.some(lw => Math.abs(lw - i) <= 2 && lw !== i) ? 0.85 : spatial * 0.6;

        const occurrenceIndices: number[] = [];
        context.forEach((d, index) => {
          const winners = d.gagnants || d.winners || [];
          if (winners.includes(i)) {
            occurrenceIndices.push(index);
          }
        });

        let hawkesSum = 0;
        for (const occIdx of occurrenceIndices) {
          hawkesSum += Math.exp(-occIdx / 18.0);
        }
        const temporal = Math.tanh(hawkesSum / 2.0);

        let avgCycle = expGap;
        if (occurrenceIndices.length > 1) {
          let sumDiffs = 0;
          for (let o = 0; o < occurrenceIndices.length - 1; o++) {
            sumDiffs += (occurrenceIndices[o + 1] - occurrenceIndices[o]);
          }
          avgCycle = sumDiffs / (occurrenceIndices.length - 1);
        }
        const cycleDev = avgCycle > 0 ? Math.abs(gap - avgCycle) / Math.max(1.0, avgCycle) : gap / 18.0;
        const gapCadence = Math.exp(-cycleDev);
        const gapTrend = Math.exp(-Math.abs(momentum - freq) * 5.0) * (1.0 - Math.exp(-gap / 18.0));
        const rickerArg = (gap - 18.0) / 9.0;
        const interMonthlyResonance = Math.max(0, (1.0 - rickerArg * rickerArg) * Math.exp(-0.5 * rickerArg * rickerArg));
        const fractal = Math.exp(-Math.abs(freq - 5.0 / 90.0) * 18.0) * (0.5 + localHurst * 0.5);
        const affinity = cooccurCount / Math.max(1, totalDraws);
        const echoState = Math.tanh(0.5 * momentum + 0.3 * markov + 0.2 * spectral);
        const gapSequence = Math.tanh((bayes + gapCadence) * 0.5);
        const gapPattern = Math.tanh(hawkesSum / Math.max(1, occurrenceIndices.length || 1));
        const sequencePattern = Math.exp(-Math.abs(gap - Math.round(expGap)) / 9.0);
        const isolationAnomaly = Math.min(1.0, Math.abs(gap - expGap) / Math.max(1.0, expGap));
        const gapBandSequence = (gap <= 3 ? 0.8 : gap <= 14 ? 0.65 : gap <= 39 ? 0.5 : 0.75) * gapCadence;
        const interDrawResonance = Math.exp(-mirrorDist / 9.0) * 0.6 + markov * 0.4;

        signalMatrix[i] = {
          frequency: freq,
          gap: gapDecay,
          spectral,
          markov,
          bayes,
          momentum,
          affinity,
          spatial,
          temporal,
          fractal,
          shadow,
          network: Math.tanh(affinity * 3.0),
          echo_state: echoState,
          gap_sequence: gapSequence,
          derived_neighbor: derivedNeighbor,
          gap_pattern: gapPattern,
          sequence_pattern: sequencePattern,
          gap_cadence: gapCadence,
          gap_trend: gapTrend,
          inter_monthly_resonance: interMonthlyResonance,
          isolation_anomaly: isolationAnomaly,
          gap_band_sequence: gapBandSequence,
          machine_transfer: hasMachineData && wasInLastMachine ? 1.0 : 0.0,
          inter_draw_resonance: interDrawResonance,
          jaccard,
        };
      }
      return signalMatrix;
    };

    const normalizeLocal = (w: Record<string, number>) =>
      normalizeCanonicalWeights(w, { includeMachine: hasMachineData, minFloor: 0.001 });

    const evaluateWeights = (w: Record<string, number>, folds: any[]): number => {
      const normalized = normalizeLocal(w);
      let totalFitness = 0;

      for (const fold of folds) {
        const { signalMatrix, targets } = fold;
        const candidates: Array<{ n: number, val: number }> = [];

        for (let i = 1; i <= 90; i++) {
          const sig = signalMatrix[i];
          if (!sig) continue;
          let score = 0;
          for (const key of CANONICAL_ALGO_KEYS) {
            score += (sig[key] || 0) * (normalized[key] || 0);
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
    const baseLearningRate = 1.0 / Math.sqrt(CANONICAL_ALGO_KEYS.length);
    const volatilityDampening = 1.0 / (1.0 + Math.exp(5.0 * (entropy - 0.75)));
    const lr = baseLearningRate * (0.5 + H) * volatilityDampening * (Math.abs(rlSignal || 0) + 1.0) * 0.25;

    let bestWeights: Record<string, number> = normalizeLocal(currentWeights);
    const activeOptKeys = CANONICAL_ALGO_KEYS.filter((k) => hasMachineData || k !== 'machine_transfer');

    if (folds.length > 0) {
      let bestFitness = evaluateWeights(bestWeights, folds);

      // Coordinate Descent Optimization (100% deterministic) over canonical 25 AlgoKeys
      const epochs = 5;
      for (let epoch = 0; epoch < epochs; epoch++) {
        const dampFactor = 1.0 / (1.0 + epoch);
        for (const key of activeOptKeys) {
          const originalVal = bestWeights[key];

          const candidatePos = { ...bestWeights };
          candidatePos[key] = Math.max(0.001, originalVal + lr * dampFactor);
          const fitnessPos = evaluateWeights(candidatePos, folds);

          const candidateNeg = { ...bestWeights };
          candidateNeg[key] = Math.max(0.001, originalVal - lr * dampFactor);
          const fitnessNeg = evaluateWeights(candidateNeg, folds);

          if (fitnessPos > bestFitness && fitnessPos >= fitnessNeg) {
            bestWeights = normalizeLocal(candidatePos);
            bestFitness = fitnessPos;
          } else if (fitnessNeg > bestFitness) {
            bestWeights = normalizeLocal(candidateNeg);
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

      for (const key of activeOptKeys) {
        const step = (deterministicRandom() - 0.5) * lr;
        bestWeights[key] = Math.max(0.001, Math.min(1.0, Number(bestWeights[key]) + step));
      }
      bestWeights = normalizeLocal(bestWeights);
    }

    const newWeights = bestWeights;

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

import { AlgoKey } from '../../../shared/prediction.types';
import { AlgorithmPlugin } from '../algorithmRegistry';

interface GameProfile {
  name: string;
  mainMax: number;
  mainCount: number;
  specialMax: number;
  specialCount: number;
  isSpecialActive: boolean;
}

function getGameProfile(drawName: string): GameProfile {
  const lower = drawName.toLowerCase();
  if (lower.includes("euromillions") || lower.includes("euro million")) {
    return { name: "EuroMillions", mainMax: 50, mainCount: 5, specialMax: 12, specialCount: 2, isSpecialActive: true };
  }
  if (lower.includes("powerball")) {
    return { name: "Powerball", mainMax: 69, mainCount: 5, specialMax: 26, specialCount: 1, isSpecialActive: true };
  }
  if (lower.includes("mega million") || lower.includes("megamillion")) {
    return { name: "Mega Millions", mainMax: 70, mainCount: 5, specialMax: 25, specialCount: 1, isSpecialActive: true };
  }
  return { name: "STANDARD_5_90", mainMax: 90, mainCount: 5, specialMax: 90, specialCount: 5, isSpecialActive: true };
}

export const affinityPlugin: AlgorithmPlugin = {
  key: AlgoKey.AFFINITY,
  category: 'advanced',
  stability: 'experimental',
  mathematicalBasis: 'Régularisation de Copules Jointes de Gumbel et Clayton (Asymétrie des Queues Intra-Jeu)',
  description: 'Analyse la co-occurrence synergique asymétrique et non-linéaire des boules spéciales et principales au sein du jeu via les Copules de Gumbel et Clayton.',
  isStrictlyDeterministic: true,

  precompute(ctx) {
    const drawName = ctx.drawName || "";
    const profile = getGameProfile(drawName);
    const mainMax = profile.mainMax;
    const specialMax = profile.specialMax;

    const history = ctx.history || [];
    
    const countMain = new Float64Array(mainMax + 1);
    const countSpecial = new Float64Array(specialMax + 1);
    const jointCount = Array(mainMax + 1).fill(0).map(() => new Float64Array(specialMax + 1));

    let totalDrawsWithSpecial = 0;

    // 1. Matrice de co-occurrence et affinité intra-gagnants (toujours disponible)
    const winnerPairCount = Array(mainMax + 1).fill(0).map(() => new Float64Array(mainMax + 1));
    const lastWinners = history[0]?.gagnants || [];
    let totalDraws = 0;

    for (const draw of history) {
      const winners = draw.gagnants || [];
      if (winners.length > 0) {
        totalDraws++;
        for (let i = 0; i < winners.length; i++) {
          const w1 = winners[i];
          if (w1 >= 1 && w1 <= mainMax) {
            countMain[w1]++;
            for (let j = i + 1; j < winners.length; j++) {
              const w2 = winners[j];
              if (w2 >= 1 && w2 <= mainMax) {
                winnerPairCount[w1][w2]++;
                winnerPairCount[w2][w1]++;
              }
            }
          }
        }
      }

      const specials = draw.machine || [];
      if (winners.length > 0 && specials.length > 0) {
        totalDrawsWithSpecial++;
        for (const s of specials) {
          if (s >= 1 && s <= specialMax) {
            countSpecial[s]++;
          }
        }
        for (const w of winners) {
          for (const s of specials) {
            if (w >= 1 && w <= mainMax && s >= 1 && s <= specialMax) {
              jointCount[w][s]++;
            }
          }
        }
      }
    }

    // Affinité intra-gagnants basée sur la co-occurrence avec le dernier tirage et la centralité de réseau
    const intraWinnerScores = new Float64Array(mainMax + 1);
    if (totalDraws > 0) {
      for (let i = 1; i <= mainMax; i++) {
        let coSumWithLast = 0;
        let globalCoSum = 0;
        const pI = countMain[i] / totalDraws;
        
        for (const lw of lastWinners) {
          if (lw >= 1 && lw <= mainMax && lw !== i) {
            const pairP = winnerPairCount[i][lw] / totalDraws;
            const pLw = countMain[lw] / totalDraws;
            const lift = pI > 0 && pLw > 0 ? pairP / (pI * pLw) : 1.0;
            coSumWithLast += Math.log(Math.max(0.1, lift));
          }
        }

        for (let j = 1; j <= mainMax; j++) {
          if (i !== j) {
            globalCoSum += winnerPairCount[i][j];
          }
        }

        const avgLiftLast = lastWinners.length > 0 ? coSumWithLast / lastWinners.length : 0;
        const globalDensity = globalCoSum / (totalDraws * Math.max(1, lastWinners.length));
        intraWinnerScores[i] = 1.0 / (1.0 + Math.exp(- (avgLiftLast * 1.5 + Math.log(Math.max(0.1, globalDensity)))));
      }
    }

    const rawCopulaScores = new Float64Array(mainMax + 1);

    if (totalDrawsWithSpecial > 0) {
      // Assignation des marginales uniformes U et V par fractional ranking stable sur [0.01, 0.99]
      const getUniformMarginals = (counts: Float64Array, maxVal: number): Float64Array => {
        const marginals = new Float64Array(maxVal + 1);
        const indexed = Array.from({ length: maxVal }, (_, i) => ({ val: counts[i + 1], index: i + 1 }));
        indexed.sort((a, b) => a.val - b.val);
        
        for (let r = 0; r < maxVal; r++) {
          const item = indexed[r];
          marginals[item.index] = 0.01 + 0.98 * (r / (maxVal - 1 || 1));
        }
        return marginals;
      };

      const u = getUniformMarginals(countMain, mainMax);
      const v = getUniformMarginals(countSpecial, specialMax);

      // Estimation continue des coefficients d'association Gumbel et Clayton
      let sumExcess = 0;
      let countExcess = 0;
      let sumDeficit = 0;
      let countDeficit = 0;

      for (let i = 1; i <= mainMax; i++) {
        const pI = countMain[i] / totalDrawsWithSpecial;
        if (pI === 0) continue;
        for (let j = 1; j <= specialMax; j++) {
          const pJ = countSpecial[j] / totalDrawsWithSpecial;
          if (pJ === 0) continue;

          const pJoint = jointCount[i][j] / totalDrawsWithSpecial;
          const ratio = pJoint / (pI * pJ);

          if (ratio > 1.0) {
            sumExcess += (ratio - 1.0);
            countExcess++;
          } else if (ratio < 1.0) {
            sumDeficit += (1.0 - ratio);
            countDeficit++;
          }
        }
      }

      const avgExcess = countExcess > 0 ? sumExcess / countExcess : 0.05;
      const avgDeficit = countDeficit > 0 ? sumDeficit / countDeficit : 0.05;

      const thetaGumbel = 1.0 + Math.log(1.0 + avgExcess);
      const thetaClayton = Math.max(0.1, Math.log(1.0 + avgDeficit));
      const invThetaGumbel = 1.0 / thetaGumbel;
      const negInvThetaClayton = -1.0 / thetaClayton;
      const invDrawsSpecial = 1.0 / totalDrawsWithSpecial;

      const pMainArr = new Float64Array(mainMax + 1);
      const logUPow = new Float64Array(mainMax + 1);
      const uNegTheta = new Float64Array(mainMax + 1);
      for (let i = 1; i <= mainMax; i++) {
        pMainArr[i] = countMain[i] * invDrawsSpecial;
        logUPow[i] = Math.pow(-Math.log(u[i]), thetaGumbel);
        uNegTheta[i] = Math.pow(u[i], -thetaClayton);
      }

      const pSpecArr = new Float64Array(specialMax + 1);
      const logVPow = new Float64Array(specialMax + 1);
      const vNegTheta = new Float64Array(specialMax + 1);
      let totalSpecWeight = 0;
      for (let j = 1; j <= specialMax; j++) {
        pSpecArr[j] = countSpecial[j] * invDrawsSpecial;
        logVPow[j] = Math.pow(-Math.log(v[j]), thetaGumbel);
        vNegTheta[j] = Math.pow(v[j], -thetaClayton);
        totalSpecWeight += v[j];
      }

      for (let i = 1; i <= mainMax; i++) {
        let copulaSum = 0;
        const pI = pMainArr[i];
        const lUP = logUPow[i];
        const uNT = uNegTheta[i];
        const jointRow = jointCount[i];

        for (let j = 1; j <= specialMax; j++) {
          const vVal = v[j];
          const pJ = pSpecArr[j];
          const pJoint = jointRow[j] * invDrawsSpecial;

          let cValue = 0;
          if (pJoint > pI * pJ) {
            cValue = Math.exp(-Math.pow(lUP + logVPow[j], invThetaGumbel));
          } else {
            const inner = uNT + vNegTheta[j] - 1.0;
            cValue = Math.pow(inner > 1e-15 ? inner : 1e-15, negInvThetaClayton);
          }

          copulaSum += cValue * vVal;
        }

        const specialCopulaVal = totalSpecWeight > 0 ? copulaSum / totalSpecWeight : 0;
        // Fusion synergique continue : 60% intra-gagnants + 40% copule spéciale/machine
        rawCopulaScores[i] = 0.60 * intraWinnerScores[i] + 0.40 * specialCopulaVal;
      }
    } else {
      // Pas de données spéciales/machine : utilisation de l'affinité intra-gagnants pure
      for (let i = 1; i <= mainMax; i++) {
        rawCopulaScores[i] = intraWinnerScores[i];
      }
    }

    // Statistiques de centrage robustes
    const validScores = Array.from(rawCopulaScores.slice(1, mainMax + 1));
    let median = 0;
    let iqr = 1.0;
    if (validScores.length > 0) {
      const sorted = [...validScores].sort((a, b) => a - b);
      median = sorted[Math.floor(sorted.length / 2)];
      const q1 = sorted[Math.floor(sorted.length * 0.25)];
      const q3 = sorted[Math.floor(sorted.length * 0.75)];
      iqr = Math.max(1e-6, q3 - q1);
    }

    ctx.pluginCache = ctx.pluginCache || {};
    ctx.pluginCache[AlgoKey.AFFINITY] = {
      rawCopulaScores,
      median,
      iqr,
      mainMax
    };
  },

  evaluate(num, ctx) {
    if (!ctx.pluginCache?.[AlgoKey.AFFINITY]) {
      this.precompute(ctx);
    }
    const cache = ctx.pluginCache![AlgoKey.AFFINITY];
    const rawCopulaScores = cache.rawCopulaScores;
    const median = cache.median;
    const iqr = cache.iqr;
    const mainMax = cache.mainMax;

    if (num < 1 || num > mainMax) {
      return { score: 0, confidence: 0.5 };
    }

    const rawScore = rawCopulaScores[num] || 0.0;
    const zScore = (rawScore - median) / iqr;
    const score = 100.0 / (1.0 + Math.exp(-2.0 * zScore));

    const n = ctx.history.length;
    const domainCycle = 90.0 / 5.0; // 18 tirages = 1 cycle uniforme complet
    const confidence =
      n > 0 ? Math.min(1.0 - 1.0 / 90.0, n / (n + domainCycle)) : 0.0;

    return {
      score: Math.max(0.0, Math.min(100.0, score)),
      confidence: Number(confidence.toFixed(4)),
      metadata: { rawScore, zScore }
    };
  }
};


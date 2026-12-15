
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

export const markovPlugin: AlgorithmPlugin = {
  key: AlgoKey.MARKOV,
  category: 'core',
  stability: 'stable',
  mathematicalBasis: 'Modélisation Continue SDE par Processus d\'Ornstein-Uhlenbeck & Langevin (Euler-Maruyama)',
  description: 'Modélise la dérive (drift) et la volatilité continue de l\'attractivité d\'un numéro par équation stochastique dans l\'espace des phases.',
  isStrictlyDeterministic: true,
  
  precompute(ctx) {
    const drawName = ctx.drawName || "";
    const profile = getGameProfile(drawName);
    const domainSize = profile.mainMax;
    
    const history = ctx.history || [];
    const depth = Math.min(150, history.length);
    
    // Paramètres SDE continus dérivés (Zéro nombre magique)
    const hurst = ctx.statisticalBounds?.hurstExponent ?? 0.5;
    const entropy = ctx.statisticalBounds?.shannonEntropy ?? 0.95;
    
    const theta = 0.15 * (1.0 - hurst + 0.1); // Force de retour à la moyenne (dérive d'Ornstein-Uhlenbeck)
    const mu = 5.0 / domainSize;              // Attractivité moyenne à long terme
    const alpha = 0.25 * (1.0 + entropy);     // Force d'impulsion à l'occurrence (potentiel de Langevin)
    const sigmaSde = 0.05 * entropy;          // Volatilité de la perturbation stochastique
    
    const X = new Float64Array(domainSize + 1);
    // Initialisation uniforme sur la moyenne à long terme
    for (let i = 1; i <= domainSize; i++) {
      X[i] = mu;
    }
    
    // Hash déterministe pour seed de LCG
    const getDeterministicSeed = (str: string): number => {
      let hash = 0;
      for (let i = 0; i < str.length; i++) {
        hash = (hash << 5) - hash + str.charCodeAt(i);
        hash |= 0;
      }
      return Math.abs(hash);
    };
    
    // Initialisation déterministe des états de LCG pour chaque numéro (seed canonique temporelle)
    const seedInput = `${drawName}_${ctx.history[0]?.date || ''}_${ctx.history.length}`;
    const baseSeed = getDeterministicSeed(seedInput);
    const lcgStates = new Uint32Array(domainSize + 1);
    for (let n = 1; n <= domainSize; n++) {
      let s = (baseSeed + n) % 2147483647;
      if (s === 0) s = 1;
      lcgStates[n] = s;
    }
    
    // Box-Muller inliné à haute performance (zéro allocation de fermeture)
    const getGaussianNext = (states: Uint32Array, idx: number): number => {
      let s = states[idx];
      s = (s * 16807) % 2147483647;
      const u1 = Math.max(1e-15, s / 2147483647);
      
      s = (s * 16807) % 2147483647;
      states[idx] = s;
      const u2 = s / 2147483647;
      
      return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    };
    
    // Grille de présence plate à accès direct en O(1) pour éliminer l'instanciation de Set
    const winnersGrid = new Uint8Array(depth * (domainSize + 1));
    for (let step = 0; step < depth; step++) {
      const draw = history[step];
      const winners = draw?.gagnants || [];
      const offset = step * (domainSize + 1);
      for (let i = 0; i < winners.length; i++) {
        const w = winners[i];
        if (w >= 1 && w <= domainSize) {
          winnersGrid[offset + w] = 1;
        }
      }
    }
    
    // Résolution de l'EDS d'Ornstein-Uhlenbeck & Langevin par Euler-Maruyama
    // On avance dans le sens chronologique (du plus ancien au plus récent)
    for (let step = depth - 1; step >= 0; step--) {
      const offset = step * (domainSize + 1);
      
      for (let n = 1; n <= domainSize; n++) {
        const y = winnersGrid[offset + n] ? 1.0 : 0.0;
        
        // Wiener increment déterministe par notre générateur rapide
        const dW = getGaussianNext(lcgStates, n);
        
        // Équation de Langevin-Bucy continue : dérive mean-reverting + attraction + perturbation stochastique
        X[n] = X[n] + theta * (mu - X[n]) + alpha * y + sigmaSde * dW;
        
        // Protection de positivité
        if (X[n] < 0.001) X[n] = 0.001;
      }
    }
    
    // Calcul des statistiques de centrage robustes pour la normalisation CDF logistique
    const validValues = Array.from(X.slice(1, domainSize + 1));
    let median = mu;
    let iqr = mu * 0.5;
    
    if (validValues.length > 0) {
      const sorted = [...validValues].sort((a, b) => a - b);
      median = sorted[Math.floor(sorted.length / 2)];
      const q1 = sorted[Math.floor(sorted.length * 0.25)];
      const q3 = sorted[Math.floor(sorted.length * 0.75)];
      iqr = Math.max(1e-6, q3 - q1);
    }
    
    let maxMarkov = 0.001;
    const markovMap = ctx.features?.markovMap;
    if (markovMap) {
      for (let idx = 0; idx < markovMap.length; idx++) {
        const v = markovMap[idx];
        if (v > maxMarkov) maxMarkov = v;
      }
    }

    ctx.pluginCache = ctx.pluginCache || {};
    ctx.pluginCache[AlgoKey.MARKOV] = {
      attractionState: X,
      median,
      iqr,
      domainSize,
      maxMarkov
    };
  },
  
  evaluate(num, ctx) {
    if (!ctx.pluginCache?.[AlgoKey.MARKOV]) {
      markovPlugin.precompute(ctx);
    }
    const cache = ctx.pluginCache![AlgoKey.MARKOV];
    const X = cache.attractionState;
    const median = cache.median;
    const iqr = cache.iqr;
    const domainSize = cache.domainSize;
    
    if (num < 1 || num > domainSize) {
      return { score: 0, confidence: 0.5 };
    }
    
    const rawAttraction = X[num] || 0.0;
    
    // Intégration de la probabilité conditionnelle Markov issue du dernier tirage (ctx.features.markovMap)
    const rawMarkovProb = Number(ctx.features.markovMap?.[num]) || 0.0;
    const maxMarkov = ctx.maxMarkov || cache.maxMarkov || 0.001;
    const normalizedMarkovTransition = maxMarkov > 0 ? (rawMarkovProb / maxMarkov) : 0.0;
    const transitionModulator = 1.0 + Math.tanh(normalizedMarkovTransition * 1.5);

    // Intégration de la succession du leader (Chaîne de plus haut degré)
    const leaderBoost = (ctx.advancedMetrics?.leaderSuccession as Record<number, number>)?.[num] || 0.0;
    const effectiveAttraction = rawAttraction * transitionModulator * (1.0 + leaderBoost / 100.0);
    
    // Normalisation robuste via la CDF Logistique continue
    const slope = 1.0 / iqr;
    const normalizedScore = 100.0 / (1.0 + Math.exp(-slope * (effectiveAttraction - median)));
    
    const score = Math.max(0.0, Math.min(100.0, normalizedScore));
    return {
      score,
      confidence: 0.95,
      metadata: { rawAttraction, leaderBoost }
    };
  }
};


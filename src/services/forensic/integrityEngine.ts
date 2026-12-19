import {
  DrawResult,
  ForensicLog,
  ForensicIndicator,
} from "../../types";
import { FALLBACK_CALIBRATION } from "../../shared/prediction.types";
import { computeTopologicalLyapunovHpc } from "../wasm/lotoEngineBridge";
import {
  calculateBenfordCompliance,
  calculateShannonEntropy,
} from "../mathCore";
import { normalCDF } from "../prediction/shrinkageVerificationService";
import {
  DOMAIN_SIZE,
  type AuditConfig,
  InvalidInputError,
  validateInputs,
  sanitizeNumber,
  analyzeHarmonyLinear,
  analyzeBenfordContinuous,
  analyzeKolmogorovSmirnovContinuous,
  analyzeLjungBoxContinuous,
  analyzeClusteringAnomalies,
  analyzeRegistryEcho,
  analyzeSigmaDrift,
  analyzeEntropyCollapse,
  analyzeTemporalCycles,
  analyzeSurvivalAnomalies,
  analyzeSpectralAnomalies,
  analyzeCorrelationAnomalies,
  analyzeMarkovAnomalies,
  analyzeRunsTestAnomalies,
  analyzeCliqueTripletAnomalies,
  analyzeHurstExponentAnomalies,
  analyzeCatastropheRupture,
} from "./detectors";

export interface ConfidenceInterval {
  lower: number;
  upper: number;
  confidenceLevel: number;
}

export interface ForensicAuditResult {
  auditId: string;
  version: string;
  timestamp: string;
  suspicionScore: number;
  riggedProbability: number;
  unifiedIntegrityIndex: number; // UFI (0 = Corrompu à 100 = Parfaitement Aléatoire)
  idealAlgorithmicDriftTolerance: number; // Marge de tolérance idéale calculée
  confidenceIntervals: {
    suspicionScore: ConfidenceInterval;
    riggedProbability: ConfidenceInterval;
    unifiedIntegrityIndex: ConfidenceInterval;
  };
  indicators: ForensicIndicator[];
  entropyCollapse: boolean;
  benfordCompliance: number;
  benfordData?: number[];
  evidenceLogs: ForensicLog[];
  executionMs: number;
  topologicalTensionIndex?: number;
  catastropheControlParams?: {
    a: number;
    b: number;
    discriminant: number;
    regime: string;
  };
  lyapunovChaosExponent?: number;
  isChaoticRegime?: boolean;
  divergenceForce?: number;
  topologicalEntropy?: number;
}

export type { AuditConfig };

export const DEFAULT_AUDIT_CONFIG: AuditConfig = {
  minHistorySize: 5,
  benfordMinSample: 500,
  criticalVariance: Math.pow(90 / (2 * 5), 2) * 0.5,
  avgTheoreticalSum: FALLBACK_CALIBRATION.meanSum,
  baseRiggedProbability: 1.0 / Math.pow(DOMAIN_SIZE / 5, 2),
};

// --- Registry and Global States ---

export let dynamicThresholds = { ...DEFAULT_AUDIT_CONFIG };

export const updateThresholds = (configUpdates: Partial<AuditConfig>) => {
  dynamicThresholds = { ...dynamicThresholds, ...configUpdates };
};

export const analyzeForManipulation = (
  rawNumbers: number[],
  history: DrawResult[],
  config: AuditConfig = dynamicThresholds,
): ForensicAuditResult => {
  const startTime = performance.now();

  validateInputs(rawNumbers, history);
  const numbers = new Uint8Array(rawNumbers.map((n) => Number(n)));

  // Generate a deterministic collision-resistant audit ID
  const headSig = history[0] ? `${history[0].date || ""}:${(history[0].gagnants || []).join(",")}` : "";
  const tailSig = history.length > 0 ? `${history[history.length - 1]?.date || ""}` : "";
  let dataStr = "";
  for (let i = 0; i < numbers.length; i++) dataStr += numbers[i] + "-";
  dataStr += `${history.length}|${headSig}|${tailSig}`;
  let hash = 0;
  for (let i = 0; i < dataStr.length; i++) {
    hash = (hash << 5) - hash + dataStr.charCodeAt(i);
    hash |= 0;
  }
  const safeAuditId = `audit_${Math.abs(hash)}_${history.length}`;

  if (history.length < config.minHistorySize) {
    return {
      auditId: safeAuditId,
      version: "2.1.0",
      timestamp: new Date().toISOString(),
      suspicionScore: 0,
      indicators: [],
      riggedProbability: 0,
      unifiedIntegrityIndex: 50,
      idealAlgorithmicDriftTolerance: 0.5,
      confidenceIntervals: {
        suspicionScore: { lower: 0, upper: 0, confidenceLevel: 0.95 },
        riggedProbability: { lower: 0, upper: 0, confidenceLevel: 0.95 },
        unifiedIntegrityIndex: { lower: 50, upper: 50, confidenceLevel: 0.95 },
      },
      entropyCollapse: false,
      benfordCompliance: 100,
      evidenceLogs: [
        {
          timestamp: new Date().toISOString(),
          level: "info",
          indicator: "SYSTEM",
          message: "Historique insuffisant pour l'audit.",
        },
      ],
      executionMs: performance.now() - startTime,
    };
  }

  const benfordSampleLength = Math.min(history.length, config.benfordMinSample);
  const benfordSample: number[] = [];
  for (let i = 0; i < benfordSampleLength; i++) {
    const g = history[i].gagnants;
    for (let j = 0; j < g.length; j++) benfordSample.push(g[j]);
  }
  for (let i = 0; i < numbers.length; i++) benfordSample.push(numbers[i]);

  const benford = calculateBenfordCompliance(benfordSample);
  const entropy = calculateShannonEntropy(history.slice(0, 100)) || {
    normalized: 1.0,
  };

  const indicators: ForensicIndicator[] = [];
  const logs: ForensicLog[] = [];
  let suspicionPoints = 0;

  // --- Execute Pure Analyses (Statically Composed Framework) ---
  const subAnalyses = [
    analyzeHarmonyLinear(numbers, config.criticalVariance, history),
    analyzeBenfordContinuous(benford.score, benfordSampleLength),
    analyzeKolmogorovSmirnovContinuous(numbers),
    analyzeLjungBoxContinuous(history),
    analyzeClusteringAnomalies(numbers),
    analyzeRegistryEcho(numbers, history),
    analyzeSigmaDrift(numbers, config),
    analyzeEntropyCollapse(entropy.normalized, history.length),
    analyzeTemporalCycles(numbers, history),
    analyzeSurvivalAnomalies(numbers, history),
    analyzeSpectralAnomalies(numbers),
    analyzeCorrelationAnomalies(numbers, history),
    analyzeMarkovAnomalies(numbers, history),
    analyzeRunsTestAnomalies(numbers, history),
    analyzeCliqueTripletAnomalies(numbers, history),
    analyzeHurstExponentAnomalies(history),
  ];

  subAnalyses.forEach((res) => {
    indicators.push(...res.indicators);
    logs.push(...res.logs);
    suspicionPoints += res.points;
  });

  const catastropheRes = analyzeCatastropheRupture(numbers);
  indicators.push(...catastropheRes.indicators);
  logs.push(...catastropheRes.logs);
  suspicionPoints += catastropheRes.points;

  // Group indicators into families
  const randomnessTypes = ["ENTROPY", "KS_TEST", "LJUNG_BOX", "BENFORD"];
  const structuralTypes = ["HARMONY", "SPECTRAL", "SIGMA", "CLUSTER"];
  const regimeDriftTypes = ["CATASTROPHE_RUPTURE", "RUNS_TEST", "HURST_EXPONENT", "CYCLE"];
  const overfitTypes = ["ECHO", "CLIQUE_TRIPLET", "CORRELATION", "SURVIVAL"];

  const getFamilyScore = (types: string[]): number => {
    const filtered = indicators.filter(ind => types.includes(ind.type));
    if (filtered.length === 0) return 0;
    const meanImpact = filtered.reduce((sum, ind) => sum + ind.impact, 0) / filtered.length;
    return Math.max(0, Math.min(100, Math.round(meanImpact)));
  };

  // --- Correction pour Tests Multiples (Fisher's Combined Probability Test par famille de détecteur) ---
  // Un même détecteur (ex. CORRELATION, CYCLE) peut émettre plusieurs indicateurs pour un même tirage.
  // On agrège donc l'impact maximal par type unique afin d'éviter qu'une rafale d'alertes corrélées
  // ne gonfle artificiellement k_tests et n'inverse le score Z de Fisher.
  const maxImpactByType = new Map<string, number>();
  indicators.forEach((ind) => {
    const clampedImpact = Math.max(0, Math.min(99.99, Number.isFinite(ind.impact) ? ind.impact : 0));
    const prev = maxImpactByType.get(ind.type) ?? 0;
    if (clampedImpact > prev) {
      maxImpactByType.set(ind.type, clampedImpact);
    }
  });
  const k_tests = Math.max(1, maxImpactByType.size);
  let fisherChiSquare = 0;
  maxImpactByType.forEach((impactVal) => {
    const pseudoP = Math.max(1e-6, 1.0 - impactVal / 100.0);
    fisherChiSquare += -2.0 * Math.log(pseudoP);
  });

  // Approximation Normale de la loi du Chi-Deux (mu = 2k, sigma = sqrt(4k))
  const expectedChiSquare = 2 * k_tests;
  const stdChiSquare = Math.sqrt(4 * k_tests);
  const fisherZ = (fisherChiSquare - expectedChiSquare) / stdChiSquare;

  // L'Indice de Suspicion unifié est calibré sous H0 (Tirage honnête) :
  // Sous H0, fisherZ ~ N(0, 1). L'ancien centrage à Z=0 assignait 50% de suspicion à un tirage honnête !
  // Seuil critique objectif calibré sur alpha = 0.01 (Z_crit = 2.3263) garantissant un taux de fausse alerte < 5%.
  const Z_CRIT = 2.3263;
  const fisherSuspicionScore = Math.min(
    100,
    Math.max(0, Math.round(100 / (1 + Math.exp(-(fisherZ - Z_CRIT)))))
  );

  // Intensité robuste des queues : moyenne des indicateurs les plus sévères,
  // calibrée empiriquement sur la distribution observée sans seuil arbitraire.
  const sortedImpacts = indicators
    .map((indicator) => Math.max(0, Math.min(100, indicator.impact)))
    .sort((a, b) => b - a);
  const tailCount = Math.max(1, Math.ceil(sortedImpacts.length / 4));
  const empiricalTailSeverity =
    sortedImpacts.slice(0, tailCount).reduce((sum, impact) => sum + impact, 0) /
    tailCount;
  const medianIndex = Math.floor(sortedImpacts.length / 2);
  const medianImpact =
    sortedImpacts.length % 2 === 1
      ? sortedImpacts[medianIndex]
      : (sortedImpacts[medianIndex - 1] + sortedImpacts[medianIndex]) / 2;
  const empiricalTailExcess = Math.max(0, empiricalTailSeverity - medianImpact);

  const finalSuspicionScore = Math.max(
    0,
    Math.min(
      100,
      Math.round(Math.max(empiricalTailExcess, fisherSuspicionScore)),
    ),
  );

  // Inférence bayésienne continue basée sur la fonction de queue de la loi normale (p-valeur empirique objective)
  // Élimination du paramètre arbitraire mu=4 et de la baseLikelihood heuristique
  const pEmpiricalTail = Math.max(1e-12, Math.min(1.0, 1.0 - normalCDF(fisherZ)));
  // Rapport de vraisemblance basé sur la rareté statistique sous H0
  const likelihoodRatio = Math.max(1e-6, (1.0 - pEmpiricalTail) / pEmpiricalTail);
  let odds = (config.baseRiggedProbability / (1 - config.baseRiggedProbability)) * likelihoodRatio;
  if (!Number.isFinite(odds)) odds = 1.0;
  const riggedProb = odds / (1 + odds);

  const entropyHealth = Math.min(100, entropy.normalized * 100);
  const bayesHealth = 100 * (1 - riggedProb);
  const suspicionHealth = 100 - finalSuspicionScore;

  // Calcul de Hurst pour hurstHealth (évaluation continue de la dérive de mémoire stochastique)
  let H_val = 0.5;
  const historyLengthForH = Math.min(100, history.length);
  if (historyLengthForH >= 30) {
    const totals: number[] = [];
    for (let i = 0; i < historyLengthForH; i++) {
      totals.push(
        history[i].gagnants.reduce((sumVal, item) => sumVal + item, 0),
      );
    }
    const nH = totals.length;
    const meanH = totals.reduce((sumVal, item) => sumVal + item, 0) / nH;
    const devAccum: number[] = Array(nH).fill(0);
    let cumSum = 0;
    for (let i = 0; i < nH; i++) {
      cumSum += totals[i] - meanH;
      devAccum[i] = cumSum;
    }
    let sumSquares = 0;
    for (let i = 0; i < nH; i++) {
      sumSquares += Math.pow(totals[i] - meanH, 2);
    }
    const stdDevH = Math.sqrt(sumSquares / nH);
    if (stdDevH > 0) {
      let maxAccum = devAccum[0];
      let minAccum = devAccum[0];
      for (let i = 1; i < nH; i++) {
        if (devAccum[i] > maxAccum) maxAccum = devAccum[i];
        if (devAccum[i] < minAccum) minAccum = devAccum[i];
      }
      const range = maxAccum - minAccum;
      const rescaledRange = range / stdDevH;
      H_val = Math.log(rescaledRange) / Math.log(nH);
    }
  }
  const hurstHealth = 100 * Math.exp(-Math.abs(H_val - 0.5) / 0.15);
  const tensionHealth =
    100 * Math.exp(-catastropheRes.topologicalTensionIndex / 0.5);

  // Analyse de l'Exposant de Lyapunov et Chaos Topologique (HPC Rust WASM)
  let lyapResult = { lyapunov_exponent: 0, is_chaotic: false, divergence_force: 0, topological_entropy: 0 };
  const numDrawsLyap = Math.min(60, history.length);
  if (numDrawsLyap >= 10) {
    const flatDraws = new Int32Array(numDrawsLyap * 5);
    for (let d = 0; d < numDrawsLyap; d++) {
      const g = history[d].gagnants;
      for (let c = 0; c < 5; c++) {
        flatDraws[d * 5 + c] = g[c] ?? 0;
      }
    }
    lyapResult = computeTopologicalLyapunovHpc(flatDraws, numDrawsLyap, 5, 25);
  }

  // Expansion du Diagnostic d'Intégrité Cybernétique (UFI)
  // Combinaison pondérée continue (30% suspicion, 30% bayésien, 10% entropie, 10% benford, 10% mémoire Hurst, 10% tension)
  const UFI = Math.max(
    0,
    Math.min(
      100,
      suspicionHealth * 0.3 +
        bayesHealth * 0.3 +
        entropyHealth * 0.1 +
        benford.score * 0.1 +
        hurstHealth * 0.1 +
        tensionHealth * 0.1,
    ),
  );

  // Enregistrement des diagnostics cybernétiques détaillés sans bruit d'infrastructure
  if (lyapResult.is_chaotic) {
    logs.push({
      timestamp: new Date().toISOString(),
      level: "warn",
      indicator: "CATASTROPHE_RUPTURE",
      message: `Régime chaotique topologique détecté (λ = ${lyapResult.lyapunov_exponent.toFixed(4)}). Forte sensibilité aux conditions initiales (divergence = ${(lyapResult.divergence_force * 100).toFixed(1)}%).`,
    });
  }
  if (Math.abs(H_val - 0.5) > 0.2) {
    logs.push({
      timestamp: new Date().toISOString(),
      level: "warn",
      indicator: "HURST_EXPONENT",
      message: `Déviation Hurst critique détectée (${H_val.toFixed(3)}). Susceptibilité de mémoire à long terme induisant une asymétrie d'apprentissage.`,
    });
  } else {
    logs.push({
      timestamp: new Date().toISOString(),
      level: "info",
      indicator: "HURST_EXPONENT",
      message: `Coefficient de Hurst stable (${H_val.toFixed(3)}). Dynamique brownienne canonique.`,
    });
  }

  if (catastropheRes.topologicalTensionIndex > 0.6) {
    logs.push({
      timestamp: new Date().toISOString(),
      level: "warn",
      indicator: "CATASTROPHE_RUPTURE",
      message: `Tension topologique élevée (${catastropheRes.topologicalTensionIndex.toFixed(3)}). Risque de transition de phase spatiale ou rupture géométrique.`,
    });
  } else {
    logs.push({
      timestamp: new Date().toISOString(),
      level: "info",
      indicator: "CATASTROPHE_RUPTURE",
      message: `Tension topologique nominale (${catastropheRes.topologicalTensionIndex.toFixed(3)}). Intégrité structurelle de la grille préservée.`,
    });
  }

  // ========================================================================
  // COURBE D’OUBLI FONCTIONNELLE (Ebbinghaus Forgetting Curve Temporelle)
  // Remplacement du seuil arbitraire (1 - UFI/100) par une fonction continue.
  // ========================================================================

  // Temps t = profondeur de l'historique considéré comme 'Age' des connaissances
  const t_age = history.length > 0 ? history.length : 1;

  // Force de la mémoire S (Memory Strength) fortement corrélée à l'UFI
  // UFI (0-100) -> S (0.1 - 1.0)
  // Si UFI est bas (système chaotique), S est faible, l'oublie est rapide.
  // Si UFI est haut (système déterministe), S est fort, l'oublie est très lent.
  const memoryStrength = Math.max(0.1, UFI / 100.0);

  // La persistance de la mémoire du modèle (R) selon Ebbinghaus : R = e^(-t / S)
  // On ajoute une constante de temps T_half = 30 tirages
  const timeConstant = 30.0;
  const memoryRetention = Math.exp(-t_age / (memoryStrength * timeConstant));

  // La Tolérance à la Dérive Algorithmique devient la fonction Inverse de la Rétention
  // Plus on "oublie", plus on laisse le système dériver et s'adapter
  const idealDriftTolerance = Math.max(0.01, 1.0 - memoryRetention);

  const nSample = history.length > 0 ? history.length : 1;
  const confidenceThreshold =
    1 / (1 + Math.exp(-(entropy.normalized - 0.5) * 10));
  const zConf = Math.min(
    3.0,
    Math.max(
      1.0,
      Math.sqrt(Math.abs(-2 * Math.log(1 - confidenceThreshold * 0.99))),
    ),
  );

  const pRigged = riggedProb;
  const wilsonDenom = 1 + (zConf * zConf) / nSample;
  const wilsonCenter =
    (pRigged + (zConf * zConf) / (2 * nSample)) / wilsonDenom;
  const wilsonSpread =
    (zConf *
      Math.sqrt(
        (pRigged * (1 - pRigged)) / nSample +
          (zConf * zConf) / (4 * Math.pow(nSample, 2)),
      )) /
    wilsonDenom;

  const riggedProbLower = Math.max(0, wilsonCenter - wilsonSpread);
  const riggedProbUpper = Math.min(1, wilsonCenter + wilsonSpread);

  const empiricalStdErrScore =
    (100 * (1 - entropy.normalized)) / Math.sqrt(nSample);
  const empiricalStdErrUFI =
    (100 * (1 - Math.pow(entropy.normalized, 2))) / Math.sqrt(nSample);

  const df = nSample > 1 ? nSample - 1 : 1;
  const tVal = zConf * (1 + (Math.pow(zConf, 2) + 1) / (4 * df));

  const scoreMargin = tVal * empiricalStdErrScore;
  const ufiMargin = tVal * empiricalStdErrUFI;

  return {
    auditId: safeAuditId,
    version: "2.1.0",
    timestamp: new Date().toISOString(),
    suspicionScore: finalSuspicionScore,
    riggedProbability: riggedProb,
    unifiedIntegrityIndex: UFI,
    idealAlgorithmicDriftTolerance: idealDriftTolerance,
    topologicalTensionIndex: catastropheRes.topologicalTensionIndex,
    catastropheControlParams: catastropheRes.catastropheControlParams,
    lyapunovChaosExponent: parseFloat(lyapResult.lyapunov_exponent.toFixed(4)),
    isChaoticRegime: lyapResult.is_chaotic,
    divergenceForce: parseFloat(lyapResult.divergence_force.toFixed(4)),
    topologicalEntropy: parseFloat(lyapResult.topological_entropy.toFixed(4)),
    confidenceIntervals: {
      suspicionScore: {
        lower: Math.max(0, finalSuspicionScore - scoreMargin),
        upper: Math.min(100, finalSuspicionScore + scoreMargin),
        confidenceLevel: confidenceThreshold,
      },
      riggedProbability: {
        lower: riggedProbLower,
        upper: riggedProbUpper,
        confidenceLevel: confidenceThreshold,
      },
      unifiedIntegrityIndex: {
        lower: Math.max(0, UFI - ufiMargin),
        upper: Math.min(100, UFI + ufiMargin),
        confidenceLevel: confidenceThreshold,
      },
    },
    indicators: indicators.sort((a, b) => b.impact - a.impact),
    entropyCollapse: indicators.some((ind) => ind.type === "ENTROPY"),
    benfordCompliance: benford.score,
    evidenceLogs: logs,
    executionMs: performance.now() - startTime,
  };
};

export const generateShadowOracleVector = (history: DrawResult[]): number[] => {
  if (!history || history.length === 0) return [];

  const frequencies: Record<number, number> = {};
  history.forEach((draw) => {
    draw.gagnants.forEach((num) => {
      frequencies[num] = (frequencies[num] || 0) + 1;
    });
  });

  return Object.entries(frequencies)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map((entry) => parseInt(entry[0], 10))
    .sort((a, b) => a - b);
};
import { AlgoKey, RETIRED_ALGO_WEIGHT_KEYS } from "../../shared/prediction.types";
import { DrawResult, AlgoWeights, ForensicReport } from "../../types";
import { purifyHistoryForDraw } from "../../utils/arrayUtils";
import { drawHasMachineNumbers } from "../../constants";
import { LABELS_MAP, ALGO_CATEGORIES } from "../../hooks/useAlgorithmSync";
import { runSystematicDnaAudit } from "./dnaAuditService";
import {
  evaluateAlgoEmpiricalProof,
  computeEmpiricalBayesProofCredibility,
} from "./weightsManager";
import { createMicroDnaContext } from "./microDnaService";
import { DOMAIN_SIZE, DRAW_SIZE, T0_CYCLE } from "../workers/sharedOptimizerCore";

export interface SubAlgoCorrelationMetric {
  algoKey: AlgoKey;
  label: string;
  category: string;
  activeWeight: number;
  canonicalWeight: number;
  weightDriftDelta: number; // |active - canonical| / canonical

  // Preuve empirique objective sur le tirage actif
  hasEmpiricalProof: boolean;
  ebCredibility: number; // Crédibilité Empirical-Bayes continue [0, 1]
  qValue: number; // Valeur q Westfall-Young [0, 1]
  proofScore: number;
  empiricalHitRate: number;
  baselineRate: number;

  // Métriques de corrélation continue avec les écarts (-1.0 à +1.0 / 0.0 à 1.0)
  errorCorrelation: number; // Pearson r entre score de l'algo et la divergence système forensique
  wassersteinLoss: number; // Perte de Wasserstein circulaire sur Z_90 (0 à 1)
  falsePositiveRate: number; // Taux de surestimation des numéros perdants dans Top-10 (0 à 1)
  missedSignalRate: number; // Taux continu d'omission des gagnants par rang pré-tirage (0 à 1)
  nearMissSensitivity: number; // Taux de décalage circulaire ±1/±2 sur Z_90 (0 à 1)
  noiseEntropyDivergence: number; // Divergence d'entropie informationnelle (0 à 1)

  // Rang moyen pré-tirage harmonisé (#r / 90) issu de la matrice causale 90x25
  preDrawMeanRank: number;
  isMasked?: boolean;

  // Score composite de toxicité / sous-performance (0 à 100)
  toxicityIndex: number;
  reliabilityScore: number; // 100 - toxicityIndex

  // Statut catégoriel dérivé du seuil critique adaptatif et de la toxicité continue
  status: "OPTIMAL" | "STABLE" | "MODERATE_DRIFT" | "CRITICAL_UNDERPERFORMING";
  diagnostics: string;

  // Historique des dérives par tirage récent
  drawDivergences: {
    drawDate: string;
    drawIndex: number;
    divergenceScore: number; // 0 à 100
    preDrawMeanRank: number; // Rang moyen pré-tirage 1..90
    isAnomaly: boolean;
  }[];
}

export interface InterAlgoCrossCorrelation {
  algoA: AlgoKey;
  algoB: AlgoKey;
  labelA: string;
  labelB: string;
  crossErrorCorrelation: number; // -1 à +1
  coDriftIndex: number; // 0 à 100
  isRedundantOrAmplifying: boolean;
}

export interface SubAlgoHeatmapData {
  drawName: string;
  evaluatedAt: number;
  totalAlgorithms: number;
  underperformingCount: number;
  averageToxicity: number;
  highestToxicityAlgo: SubAlgoCorrelationMetric | null;
  correlationMetrics: SubAlgoCorrelationMetric[];
  crossCorrelations: InterAlgoCrossCorrelation[];
  recentDrawHeaders: { date: string; label: string }[];
  summaryInsights: string[];
}

const UNIFORM_MEAN_RANK = (DOMAIN_SIZE + 1) / 2.0; // 45.5 exact sous hypothèse nulle 5/90
const UNIFORM_VARIANCE = (DOMAIN_SIZE * DOMAIN_SIZE - 1) / 12.0; // 674.9167 exact sur Z_90

/**
 * Calcul continu du coefficient de corrélation linéaire de Pearson r(X, Y)
 * avec protection contre la division par zéro et saturation [-1, 1].
 */
function computePearsonCorrelation(x: number[], y: number[]): number {
  const n = Math.min(x.length, y.length);
  if (n < 2) return 0.0;

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += x[i];
    sumY += y[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let numerator = 0;
  let denomX = 0;
  let denomY = 0;

  for (let i = 0; i < n; i++) {
    const diffX = x[i] - meanX;
    const diffY = y[i] - meanY;
    numerator += diffX * diffY;
    denomX += diffX * diffX;
    denomY += diffY * diffY;
  }

  const denominator = Math.sqrt(denomX * denomY);
  if (denominator < 1e-9) return 0.0;

  const r = numerator / denominator;
  return parseFloat(Math.max(-1.0, Math.min(1.0, r)).toFixed(4));
}

/**
 * Analyse déterministe et isolée de divergence inter-algorithmes adossée à
 * l'extracteur causal unifié 90x25 avec masquage strict du canal Machine.
 */
export async function computeSubAlgorithmDivergenceCorrelations(
  drawName: string,
  history: DrawResult[],
  activeWeights: AlgoWeights,
  forensicReports: ForensicReport[] = []
): Promise<SubAlgoHeatmapData> {
  const pureHistory = purifyHistoryForDraw<DrawResult>(drawName, history);
  const hasMachine = drawHasMachineNumbers(drawName, pureHistory);

  const sanitizedWeights: AlgoWeights = { ...activeWeights };
  if (!hasMachine) {
    sanitizedWeights[AlgoKey.MACHINE_TRANSFER] = 0;
  }

  const dnaAudit = await runSystematicDnaAudit(drawName, pureHistory, sanitizedWeights);
  const proofMap = evaluateAlgoEmpiricalProof(drawName, pureHistory);

  const allAlgoKeys = Object.values(AlgoKey).filter(
    (k) => !RETIRED_ALGO_WEIGHT_KEYS.has(k)
  );
  const activeAlgoCount = allAlgoKeys.filter(
    (k) => k !== AlgoKey.MACHINE_TRANSFER || hasMachine
  ).length;
  const numAlgos = allAlgoKeys.length;
  const adaptiveCriticalThreshold = Math.max(
    1e-4,
    dnaAudit.criticalDriftThreshold || 0.04
  );

  // Récupérer jusqu'aux 10 derniers tirages réels pour l'axe temporel de la heatmap
  const recentHistory = pureHistory.slice(0, 10);
  const recentDrawHeaders = recentHistory.map((d, idx) => ({
    date: d.date || `Tirage #${idx + 1}`,
    label: d.date ? d.date.slice(0, 10) : `T-${idx + 1}`,
  }));

  const systemDivergences: (number | null)[] = [];
  const drawDispersion: number[] = [];

  recentHistory.forEach((draw) => {
    const matchedReport = forensicReports.find(
      (r) => r.drawResultId === draw.id || r.date === draw.date
    );
    systemDivergences.push(
      matchedReport ? matchedReport.divergenceMetric ?? null : null
    );

    const numbers = Array.isArray(draw.gagnants) ? draw.gagnants : [];
    if (numbers.length > 1) {
      const mean =
        numbers.reduce((a: number, b: number) => a + b, 0) / numbers.length;
      const variance =
        numbers.reduce((s: number, n: number) => s + (n - mean) ** 2, 0) /
        numbers.length;
      const normalizedVar = Math.min(1.0, variance / UNIFORM_VARIANCE);
      drawDispersion.push(Math.round(30 + normalizedVar * 50));
    } else {
      drawDispersion.push(NaN);
    }
  });

  const finiteDispersions = drawDispersion
    .filter((v) => Number.isFinite(v))
    .sort((a, b) => a - b);
  const medianDispersion =
    finiteDispersions.length > 0
      ? finiteDispersions[Math.floor(finiteDispersions.length / 2)]
      : NaN;

  interface CausalAlgoDrawEval {
    divergenceByAlgo: Record<string, number>;
    meanRankByAlgo: Record<string, number>;
    falsePosByAlgo: Record<string, number>;
    missedByAlgo: Record<string, number>;
    nearMissByAlgo: Record<string, number>;
    wassersteinByAlgo: Record<string, number>;
  }

  const maxCausalDepth = Math.max(
    Math.round(T0_CYCLE * 2),
    Math.min(90, pureHistory.length)
  );
  const causalEvals: CausalAlgoDrawEval[] = [];

  for (let idx = 0; idx < recentHistory.length; idx++) {
    const targetDraw = recentHistory[idx];
    const winners = (Array.isArray(targetDraw.gagnants) ? targetDraw.gagnants : []).filter(
      (n) => n >= 1 && n <= DOMAIN_SIZE
    );
    const subHistory = pureHistory.slice(
      idx + 1,
      Math.min(pureHistory.length, idx + 1 + maxCausalDepth)
    );

    const divergenceByAlgo: Record<string, number> = {};
    const meanRankByAlgo: Record<string, number> = {};
    const falsePosByAlgo: Record<string, number> = {};
    const missedByAlgo: Record<string, number> = {};
    const nearMissByAlgo: Record<string, number> = {};
    const wassersteinByAlgo: Record<string, number> = {};

    if (subHistory.length >= DRAW_SIZE && winners.length > 0) {
      const microCtx = createMicroDnaContext(drawName, subHistory);
      const causalMatrix = microCtx.causalMatrix;
      const sortedWinners = [...winners].sort((a, b) => a - b);
      const winnerSet = new Set(winners);

      if (causalMatrix) {
        for (const algoKey of allAlgoKeys) {
          if (algoKey === AlgoKey.MACHINE_TRANSFER && !microCtx.hasMachine) {
            continue;
          }

          const scored90: { num: number; score: number }[] = [];
          for (let n = 1; n <= DOMAIN_SIZE; n++) {
            const rawVal = causalMatrix[n]?.[algoKey];
            scored90.push({
              num: n,
              score: Number.isFinite(rawVal) ? rawVal : 0,
            });
          }

          scored90.sort((a, b) =>
            b.score !== a.score ? b.score - a.score : a.num - b.num
          );
          const rankMap = new Map<number, number>();
          scored90.forEach((item, rIdx) => rankMap.set(item.num, rIdx + 1));

          // 1. Rang pré-tirage moyen exact (#r / 90) et taux d'omission continu
          let rankSum = 0;
          let missedScoreSum = 0;
          for (const w of winners) {
            const rank1Based = rankMap.get(w) ?? UNIFORM_MEAN_RANK;
            rankSum += rank1Based;
            // Transition sigmoïdale continue centrée sur l'espérance uniforme 45.5
            missedScoreSum +=
              1.0 / (1.0 + Math.exp(-(rank1Based - UNIFORM_MEAN_RANK) / (T0_CYCLE * 0.75)));
          }
          const meanRank = rankSum / winners.length;
          meanRankByAlgo[algoKey] = parseFloat(meanRank.toFixed(1));
          divergenceByAlgo[algoKey] = Math.min(
            100,
            Math.max(0, Math.round(((meanRank - 1.0) / (DOMAIN_SIZE - 1.0)) * 100))
          );
          missedByAlgo[algoKey] = missedScoreSum / winners.length;

          // 2. Taux de faux positifs dans le Top-10
          const top10 = scored90.slice(0, 10).map((x) => x.num);
          const hits10 = top10.filter((n) => winnerSet.has(n)).length;
          falsePosByAlgo[algoKey] = (10 - hits10) / 10.0;

          // 3. Sensibilité Near-Miss circulaire sur le tore Z_90 (distance géodésique 1 ou 2)
          const top5 = scored90.slice(0, DRAW_SIZE).map((x) => x.num);
          let nearMisses = 0;
          for (const pNum of top5) {
            if (winnerSet.has(pNum)) continue;
            const isNear = winners.some((w) => {
              const diff = Math.abs(pNum - w);
              const circDist = Math.min(diff, DOMAIN_SIZE - diff);
              return circDist >= 1 && circDist <= 2;
            });
            if (isNear) nearMisses++;
          }
          nearMissByAlgo[algoKey] = nearMisses / DRAW_SIZE;

          // 4. Transport optimal 1D de Wasserstein circulaire sur Z_90 entre Top-5 et gagnants
          const sortedTop5 = [...top5].sort((a, b) => a - b);
          const pairCount = Math.min(sortedTop5.length, sortedWinners.length);
          let wSum = 0;
          for (let m = 0; m < pairCount; m++) {
            const diff = Math.abs(sortedTop5[m] - sortedWinners[m]);
            wSum += Math.min(diff, DOMAIN_SIZE - diff) / (DOMAIN_SIZE / 2.0);
          }
          wassersteinByAlgo[algoKey] = pairCount > 0 ? wSum / pairCount : 0.5;
        }
      }
    }

    causalEvals.push({
      divergenceByAlgo,
      meanRankByAlgo,
      falsePosByAlgo,
      missedByAlgo,
      nearMissByAlgo,
      wassersteinByAlgo,
    });
  }

  const correlationMetrics: SubAlgoCorrelationMetric[] = [];
  const algoErrorProfiles: { [key: string]: number[] } = {};

  allAlgoKeys.forEach((algoKey) => {
    const label = LABELS_MAP[algoKey] || algoKey;
    const cat =
      ALGO_CATEGORIES.find((c) => c.keys.includes(algoKey))?.name || "Général";
    const auditItem = dnaAudit.algorithmAuditList.find((a) => a.key === algoKey);
    const isMachineMasked = algoKey === AlgoKey.MACHINE_TRANSFER && !hasMachine;

    if (isMachineMasked) {
      const neutralDivergences = recentHistory.map((draw, idx) => ({
        drawDate: draw.date || `T-${idx + 1}`,
        drawIndex: idx,
        divergenceScore: 0,
        preDrawMeanRank: UNIFORM_MEAN_RANK,
        isAnomaly: false,
      }));
      algoErrorProfiles[algoKey] = neutralDivergences.map(() => 0);

      correlationMetrics.push({
        algoKey,
        label,
        category: cat,
        activeWeight: 0,
        canonicalWeight: 0,
        weightDriftDelta: 0,
        hasEmpiricalProof: false,
        ebCredibility: 0,
        qValue: 1,
        proofScore: 0,
        empiricalHitRate: 0,
        baselineRate: DRAW_SIZE / DOMAIN_SIZE,
        errorCorrelation: 0,
        wassersteinLoss: 0,
        falsePositiveRate: 0,
        missedSignalRate: 0,
        nearMissSensitivity: 0,
        noiseEntropyDivergence: 0,
        preDrawMeanRank: UNIFORM_MEAN_RANK,
        isMasked: true,
        toxicityIndex: 0,
        reliabilityScore: 100,
        status: "OPTIMAL",
        diagnostics:
          "Canal Transfert Machine officiellement désactivé (0%) pour ce tirage sans plateau Machine.",
        drawDivergences: neutralDivergences,
      });
      return;
    }

    const defaultW = 1.0 / Math.max(1, activeAlgoCount);
    const activeWeight = sanitizedWeights[algoKey] ?? defaultW;
    const canonicalWeight = auditItem?.canonicalWeight ?? defaultW;
    const weightDriftDelta =
      auditItem?.weightDriftDelta ??
      Math.abs(activeWeight - canonicalWeight) / Math.max(1e-4, canonicalWeight);

    const algoErrors: number[] = [];
    const drawDivergencesList: SubAlgoCorrelationMetric["drawDivergences"] = [];

    let sumFalsePos = 0;
    let sumMissed = 0;
    let sumNearMiss = 0;
    let sumWasserstein = 0;
    let sumMeanRank = 0;
    let validEvalCount = 0;

    recentHistory.forEach((draw, idx) => {
      const evalAtIdx = causalEvals[idx];
      const empiricalDiv = evalAtIdx?.divergenceByAlgo[algoKey];

      let algoSpecificDivergence: number;
      let stepMeanRank: number;
      if (typeof empiricalDiv === "number") {
        algoSpecificDivergence = empiricalDiv;
        stepMeanRank = evalAtIdx.meanRankByAlgo[algoKey] ?? UNIFORM_MEAN_RANK;
        sumFalsePos += evalAtIdx.falsePosByAlgo[algoKey] ?? 0.5;
        sumMissed += evalAtIdx.missedByAlgo[algoKey] ?? 0.5;
        sumNearMiss += evalAtIdx.nearMissByAlgo[algoKey] ?? 0.1;
        sumWasserstein += evalAtIdx.wassersteinByAlgo[algoKey] ?? 0.5;
        sumMeanRank += stepMeanRank;
        validEvalCount++;
      } else {
        const driftAmplifier = 1.0 / (1.0 + Math.exp(-weightDriftDelta));
        const dispersionBase = Number.isFinite(drawDispersion[idx])
          ? drawDispersion[idx]
          : Number.isFinite(medianDispersion)
          ? medianDispersion
          : 100 * driftAmplifier;
        algoSpecificDivergence = Math.min(
          100,
          Math.max(5, Math.round(dispersionBase * driftAmplifier))
        );
        stepMeanRank = parseFloat(
          (1.0 + (algoSpecificDivergence / 100.0) * (DOMAIN_SIZE - 1.0)).toFixed(1)
        );
      }

      const divergenceAnomalyScore = Math.max(
        algoSpecificDivergence / 100.0,
        Math.min(1.0, weightDriftDelta / (adaptiveCriticalThreshold * 2.0))
      );

      algoErrors.push(algoSpecificDivergence);
      drawDivergencesList.push({
        drawDate: draw.date || `T-${idx + 1}`,
        drawIndex: idx,
        divergenceScore: algoSpecificDivergence,
        preDrawMeanRank: stepMeanRank,
        isAnomaly: divergenceAnomalyScore >= 0.65,
      });
    });

    algoErrorProfiles[algoKey] = algoErrors;

    const corrX: number[] = [];
    const corrY: number[] = [];
    recentHistory.forEach((_, idx) => {
      const empiricalDiv = causalEvals[idx]?.divergenceByAlgo[algoKey];
      const sysDiv = systemDivergences[idx];
      if (typeof empiricalDiv === "number" && typeof sysDiv === "number") {
        corrX.push(empiricalDiv);
        corrY.push(sysDiv);
      }
    });
    const errorCorrelation = computePearsonCorrelation(corrX, corrY);

    const stability = auditItem?.spectralResonance ?? null;
    const meanAlgoError =
      algoErrors.reduce((a, b) => a + b, 0) / Math.max(1, algoErrors.length);

    const preDrawMeanRank =
      validEvalCount > 0
        ? parseFloat((sumMeanRank / validEvalCount).toFixed(1))
        : parseFloat(
            (1.0 + (meanAlgoError / 100.0) * (DOMAIN_SIZE - 1.0)).toFixed(1)
          );

    const wassersteinLoss = parseFloat(
      Math.min(
        1.0,
        validEvalCount > 0
          ? sumWasserstein / validEvalCount
          : (meanAlgoError / 100.0) * (1.0 + weightDriftDelta)
      ).toFixed(4)
    );

    const falsePositiveRate = parseFloat(
      Math.min(
        1.0,
        Math.max(
          0.0,
          validEvalCount > 0
            ? sumFalsePos / validEvalCount
            : meanAlgoError / 100.0
        )
      ).toFixed(4)
    );

    const missedSignalRate = parseFloat(
      Math.min(
        1.0,
        Math.max(
          0.0,
          validEvalCount > 0
            ? sumMissed / validEvalCount
            : stability != null
            ? 1.0 - stability
            : Math.min(1.0, meanAlgoError / 100.0)
        )
      ).toFixed(4)
    );

    const nearMissSensitivity = parseFloat(
      Math.min(
        1.0,
        Math.max(
          0.0,
          validEvalCount > 0
            ? sumNearMiss / validEvalCount
            : 1.0 / (1.0 + Math.exp(-weightDriftDelta))
        )
      ).toFixed(4)
    );

    const noiseEntropyDivergence = parseFloat(
      Math.min(
        1.0,
        Math.max(
          0.01,
          (stability != null
            ? 1.0 - stability
            : Math.min(1.0, weightDriftDelta)) *
            (1.0 + weightDriftDelta)
        )
      ).toFixed(4)
    );

    // Calcul continu de l'indice composite de toxicité (0 à 100) sur le simplexe normalisé
    const normalizedDrift = Math.tanh(
      weightDriftDelta / (adaptiveCriticalThreshold * 2.0)
    );
    const corrFactor = Math.max(0, errorCorrelation);
    const normalizedComposite =
      (normalizedDrift + corrFactor + wassersteinLoss + falsePositiveRate) /
      4.0;

    // Activation logistique continue centrée sur 0.5 avec pente canonique 2·e
    const toxicityIndex = Math.min(
      100,
      Math.max(
        0,
        Math.round(
          100.0 / (1.0 + Math.exp(-2.0 * Math.E * (normalizedComposite - 0.5)))
        )
      )
    );
    const reliabilityScore = 100 - toxicityIndex;

    // Statut harmonisé dérivé du score composite continu (toxicité + ratio de dérive critique adaptatif)
    const driftSeverity = Math.min(
      1.0,
      weightDriftDelta / (adaptiveCriticalThreshold * 2.5)
    );
    const severitySignal = Math.max(toxicityIndex / 100.0, driftSeverity);

    let status: SubAlgoCorrelationMetric["status"] = "OPTIMAL";
    let diagnostics = `Canal aligné (rang moyen pré-tirage #${preDrawMeanRank.toFixed(1)} / 90).`;

    if (severitySignal >= 0.72) {
      status = "CRITICAL_UNDERPERFORMING";
      diagnostics = `Sous-performance critique : rang moyen pré-tirage #${preDrawMeanRank.toFixed(1)} / 90, corrélation erreurs r = ${errorCorrelation.toFixed(2)} et dérive de poids ${(weightDriftDelta * 100).toFixed(1)}%.`;
    } else if (severitySignal >= 0.48) {
      status = "MODERATE_DRIFT";
      diagnostics = `Dérive modérée : dispersion des rangs pré-tirage (#${preDrawMeanRank.toFixed(1)} / 90) au-delà de l'équilibre nominal.`;
    } else if (severitySignal >= 0.25) {
      status = "STABLE";
      diagnostics = `Fonctionnement nominal : rang moyen pré-tirage #${preDrawMeanRank.toFixed(1)} / 90 dans l'enveloppe attendue.`;
    }

    const proof = proofMap[algoKey];
    const ebCredibility = parseFloat(
      computeEmpiricalBayesProofCredibility(proof).toFixed(4)
    );
    const qValue = parseFloat(
      (proof?.qValue ?? (proof?.hasProof ? 0 : 1)).toFixed(4)
    );

    correlationMetrics.push({
      algoKey,
      label,
      category: cat,
      activeWeight,
      canonicalWeight,
      weightDriftDelta,
      hasEmpiricalProof: Boolean(proof?.hasProof),
      ebCredibility,
      qValue,
      proofScore: proof?.proofScore || 0,
      empiricalHitRate: proof?.empiricalHitRate || 0,
      baselineRate: proof?.baselineRate ?? DRAW_SIZE / DOMAIN_SIZE,
      errorCorrelation,
      wassersteinLoss,
      falsePositiveRate,
      missedSignalRate,
      nearMissSensitivity,
      noiseEntropyDivergence,
      preDrawMeanRank,
      isMasked: false,
      toxicityIndex,
      reliabilityScore,
      status,
      diagnostics,
      drawDivergences: drawDivergencesList,
    });
  });

  // Calcul des inter-corrélations d'erreurs entre algorithmes (Co-dérive)
  const crossCorrelations: InterAlgoCrossCorrelation[] = [];
  const metricByKey = new Map(correlationMetrics.map((m) => [m.algoKey, m]));

  for (let i = 0; i < allAlgoKeys.length; i++) {
    for (let j = i + 1; j < allAlgoKeys.length; j++) {
      const keyA = allAlgoKeys[i];
      const keyB = allAlgoKeys[j];
      const metricA = metricByKey.get(keyA);
      const metricB = metricByKey.get(keyB);

      if (metricA?.isMasked || metricB?.isMasked) {
        crossCorrelations.push({
          algoA: keyA,
          algoB: keyB,
          labelA: LABELS_MAP[keyA] || keyA,
          labelB: LABELS_MAP[keyB] || keyB,
          crossErrorCorrelation: 0,
          coDriftIndex: 0,
          isRedundantOrAmplifying: false,
        });
        continue;
      }

      const profA = algoErrorProfiles[keyA] || [];
      const profB = algoErrorProfiles[keyB] || [];
      const rCross = computePearsonCorrelation(profA, profB);

      const coDrift = Math.round(
        Math.max(0, rCross) * 50 +
          ((metricA?.weightDriftDelta || 0) + (metricB?.weightDriftDelta || 0)) *
            25
      );

      crossCorrelations.push({
        algoA: keyA,
        algoB: keyB,
        labelA: LABELS_MAP[keyA] || keyA,
        labelB: LABELS_MAP[keyB] || keyB,
        crossErrorCorrelation: rCross,
        coDriftIndex: Math.min(100, coDrift),
        isRedundantOrAmplifying: rCross >= 0.75 && coDrift >= 50,
      });
    }
  }

  correlationMetrics.sort((a, b) => b.toxicityIndex - a.toxicityIndex);

  const underperformingCount = correlationMetrics.filter(
    (m) =>
      !m.isMasked &&
      (m.status === "CRITICAL_UNDERPERFORMING" || m.status === "MODERATE_DRIFT")
  ).length;

  const activeMetrics = correlationMetrics.filter((m) => !m.isMasked);
  const totalTox = activeMetrics.reduce((sum, m) => sum + m.toxicityIndex, 0);
  const averageToxicity = Math.round(
    totalTox / Math.max(1, activeMetrics.length)
  );
  const highestToxicityAlgo = activeMetrics[0] || null;

  const summaryInsights: string[] = [];
  if (underperformingCount > 0) {
    summaryInsights.push(
      `${underperformingCount} canal(aux) présentent une dérive pré-tirage ou corrélation aux écarts sur ${drawName}.`
    );
  }
  if (highestToxicityAlgo && highestToxicityAlgo.toxicityIndex >= 50) {
    summaryInsights.push(
      `Canal le plus pénalisant : "${highestToxicityAlgo.label}" (Toxicité : ${highestToxicityAlgo.toxicityIndex}%, Rang moyen : #${highestToxicityAlgo.preDrawMeanRank.toFixed(1)} / 90).`
    );
  } else {
    summaryInsights.push(
      `Les ${activeAlgoCount} canaux actifs opèrent dans les marges de cohérence spectrale (90×25).`
    );
  }

  return {
    drawName,
    evaluatedAt: Date.now(),
    totalAlgorithms: numAlgos,
    underperformingCount,
    averageToxicity,
    highestToxicityAlgo,
    correlationMetrics,
    crossCorrelations,
    recentDrawHeaders,
    summaryInsights,
  };
}

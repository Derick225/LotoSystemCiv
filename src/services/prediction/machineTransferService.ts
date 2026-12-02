import { DrawResult } from '../../types';
import { purifyHistoryForDraw } from '../../utils/arrayUtils';
import { extractDrawNumbers } from './featureExtractor';
import { isDrawWithoutMachine, drawHasMachineNumbers } from '../../constants';
import { getMirrorNumber } from '../../config/networks';
import { DEFAULT_ALGO_WEIGHTS } from '../../shared/prediction.types';
import {
  createMicroDnaContext,
  computeCompositeRanksFromMicroDnaContext,
} from './microDnaService';
import { DOMAIN_SIZE, DRAW_SIZE, P0_5_90 } from '../workers/sharedOptimizerCore';

export interface MachineCandidate {
  number: number;
  sourceMachineNumber: number;
  transferType: 'direct' | 'neighbor' | 'mirror' | 'cross_markov';
  historicalTransferCount: number;
  transferProbability: number; // 0 - 100%
  historicalLags: number[];
  averageLag: number;
  confidenceScore: number; // 0 - 100
  preDrawRank?: number; // Rang pré-tirage unifié (#r / 90)
  recommendationTag: 'CANDIDAT MAJEUR' | 'RÉSONANCE FORTE' | 'SURVEILLANCE' | 'MIROIR MACHINE';
}

export interface MachineTransferPair {
  machineNum: number;
  winnerNum: number;
  coOccurrenceCount: number;
  affinityRatio: number;
}

export interface MachineTransferReport {
  drawName: string;
  totalDrawsWithMachine: number;
  directTransferRate: number; // % of draws with >= 1 direct transfer
  meanTransfersPerDraw: number;
  hasMachineData: boolean;
  latestMachineNumbers: number[];
  topHistoricalTransfers: { number: number; transfersToWinnersCount: number; totalMachineAppearances: number; conversionRate: number }[];
  activeSieveCandidates: MachineCandidate[];
  crossAffinityMatrix: MachineTransferPair[];
  lagDistribution: { lag1: number; lag2: number; lag3: number; lag4Plus: number };
  diagnosticRemark: string;
}

// Probabilité combinatoire exacte sous hypothèse nulle qu'au moins 1 des 5 numéros Machine
// ressorte parmi les 5 Gagnants suivants : 1 - C(85,5)/C(90,5) ≈ 0.2528 (25.3%)
const NULL_DIRECT_TRANSFER_HIT_RATE =
  100.0 *
  (1.0 -
    ((85 / 90) * (84 / 89) * (83 / 88) * (82 / 87) * (81 / 86)));

/**
 * Moteur d'Analyse du Transfert Machine -> Gagnants
 * - Isolation stricte par tirage (`purifyHistoryForDraw`)
 * - Masquage canonique (`isDrawWithoutMachine` + `drawHasMachineNumbers`)
 * - Enrichissement par le rang pré-tirage unifié 90x25 (#r / 90)
 */
export const calculateMachineTransferReport = (
  drawName: string,
  rawHistory: DrawResult[]
): MachineTransferReport => {
  if (isDrawWithoutMachine(drawName)) {
    return {
      drawName,
      totalDrawsWithMachine: 0,
      directTransferRate: 0,
      meanTransfersPerDraw: 0,
      hasMachineData: false,
      latestMachineNumbers: [],
      topHistoricalTransfers: [],
      activeSieveCandidates: [],
      crossAffinityMatrix: [],
      lagDistribution: { lag1: 0, lag2: 0, lag3: 0, lag4Plus: 0 },
      diagnosticRemark: `Le tirage officiel ${drawName} ne dispose d'aucun numéro machine (contrairement à Fortune du mercredi).`,
    };
  }

  const history = purifyHistoryForDraw(drawName, rawHistory);
  const totalDraws = history.length;

  if (totalDraws === 0) {
    return {
      drawName,
      totalDrawsWithMachine: 0,
      directTransferRate: 0,
      meanTransfersPerDraw: 0,
      hasMachineData: false,
      latestMachineNumbers: [],
      topHistoricalTransfers: [],
      activeSieveCandidates: [],
      crossAffinityMatrix: [],
      lagDistribution: { lag1: 0, lag2: 0, lag3: 0, lag4Plus: 0 },
      diagnosticRemark: 'Aucun historique disponible pour ce tirage.',
    };
  }

  const hasValidMachineSupport = drawHasMachineNumbers(drawName, history);
  let drawsWithMachine = 0;
  if (hasValidMachineSupport) {
    for (let i = 0; i < totalDraws; i++) {
      const { machine } = extractDrawNumbers(history[i]);
      if (machine.length > 0) drawsWithMachine++;
    }
  }

  if (!hasValidMachineSupport || drawsWithMachine < 2 || totalDraws < 2) {
    return {
      drawName,
      totalDrawsWithMachine: hasValidMachineSupport ? drawsWithMachine : 0,
      directTransferRate: 0,
      meanTransfersPerDraw: 0,
      hasMachineData: false,
      latestMachineNumbers: [],
      topHistoricalTransfers: [],
      activeSieveCandidates: [],
      crossAffinityMatrix: [],
      lagDistribution: { lag1: 0, lag2: 0, lag3: 0, lag4Plus: 0 },
      diagnosticRemark: `Le tirage ${drawName} ne comporte pas encore assez de plateaux Machine exploitables dans son historique.`,
    };
  }

  const latestDraw = history[0];
  const latestMachine = latestDraw ? extractDrawNumbers(latestDraw).machine : [];

  // Rangs pré-tirage unifiés (#r / 90) issus de la matrice causale 90x25
  const microCtx = createMicroDnaContext(drawName, history);
  const compositeRanks = computeCompositeRanksFromMicroDnaContext(microCtx, DEFAULT_ALGO_WEIGHTS);

  // Statistiques de transfert
  const machineAppearances = new Array(DOMAIN_SIZE + 1).fill(0);
  const transferCounts = new Array(DOMAIN_SIZE + 1).fill(0);
  const lagCounts = { lag1: 0, lag2: 0, lag3: 0, lag4Plus: 0 };
  const crossMatrix: Record<string, number> = {};

  let drawsWithAtLeastOneTransfer = 0;
  let totalTransfersSum = 0;
  let evaluatedSteps = 0;

  for (let t = 0; t < totalDraws - 1; t++) {
    const current = extractDrawNumbers(history[t]);
    const prev = extractDrawNumbers(history[t + 1]);

    if (prev.machine.length === 0 || current.winners.length === 0) continue;

    evaluatedSteps++;
    prev.machine.forEach((m) => machineAppearances[m]++);

    const currentWinnersSet = new Set(current.winners);
    let stepTransfers = 0;

    prev.machine.forEach((m) => {
      if (currentWinnersSet.has(m)) {
        transferCounts[m]++;
        stepTransfers++;
        lagCounts.lag1++;
      }

      current.winners.forEach((w) => {
        const key = `${m}->${w}`;
        crossMatrix[key] = (crossMatrix[key] || 0) + 1;
      });
    });

    if (t < totalDraws - 3) {
      const prev2 = extractDrawNumbers(history[t + 2]);
      const prev3 = extractDrawNumbers(history[t + 3]);

      prev2.machine.forEach((m) => {
        if (currentWinnersSet.has(m) && !prev.machine.includes(m)) {
          lagCounts.lag2++;
        }
      });

      prev3.machine.forEach((m) => {
        if (currentWinnersSet.has(m) && !prev.machine.includes(m) && !prev2.machine.includes(m)) {
          lagCounts.lag3++;
        }
      });
    }

    if (stepTransfers > 0) drawsWithAtLeastOneTransfer++;
    totalTransfersSum += stepTransfers;
  }

  const directTransferRate = evaluatedSteps > 0 ? (drawsWithAtLeastOneTransfer / evaluatedSteps) * 100 : 0;
  const meanTransfersPerDraw = evaluatedSteps > 0 ? totalTransfersSum / evaluatedSteps : 0;

  // Top transferts historiques
  const topHistoricalTransfers: { number: number; transfersToWinnersCount: number; totalMachineAppearances: number; conversionRate: number }[] = [];
  for (let n = 1; n <= DOMAIN_SIZE; n++) {
    if (machineAppearances[n] >= 2) {
      topHistoricalTransfers.push({
        number: n,
        transfersToWinnersCount: transferCounts[n],
        totalMachineAppearances: machineAppearances[n],
        conversionRate: (transferCounts[n] / machineAppearances[n]) * 100,
      });
    }
  }
  topHistoricalTransfers.sort((a, b) => b.transfersToWinnersCount - a.transfersToWinnersCount || b.conversionRate - a.conversionRate);

  // Matrice des paires croisées significatives
  const crossAffinityMatrix: MachineTransferPair[] = Object.entries(crossMatrix)
    .map(([key, count]) => {
      const [mStr, wStr] = key.split('->');
      const machineNum = Number(mStr);
      const winnerNum = Number(wStr);
      const totalM = machineAppearances[machineNum] || 1;
      return {
        machineNum,
        winnerNum,
        coOccurrenceCount: count,
        affinityRatio: count / totalM,
      };
    })
    .filter((p) => p.coOccurrenceCount >= 2)
    .sort((a, b) => b.coOccurrenceCount - a.coOccurrenceCount || b.affinityRatio - a.affinityRatio)
    .slice(0, 15);

  // Construction du Crible Actif (Candidats pour le Prochain Tirage)
  const activeSieveCandidates: MachineCandidate[] = [];
  const processedNumbers = new Set<number>();

  latestMachine.forEach((m) => {
    const totalApps = machineAppearances[m] || 1;
    const directTrans = transferCounts[m] || 0;
    const convRate = (directTrans / totalApps) * 100;

    // Estimation bayésienne lissée par la prior uniforme P0 = 5/90 (~5.56%)
    const smoothedProb = (directTrans + P0_5_90) / (totalApps + 1.0);
    const liftRatio = smoothedProb / P0_5_90;
    const evidenceFactor = 1.0 - Math.exp(-directTrans);
    const continuousConfidence = 100.0 / (1.0 + Math.exp(-(liftRatio - 1.5 + evidenceFactor)));
    const conf = Math.min(99, Math.max(5, Math.round(continuousConfidence)));

    // Catégorisation continue basée sur l'intensité de confiance normalisée
    let tag: MachineCandidate['recommendationTag'] = 'SURVEILLANCE';
    if (conf >= 72) tag = 'CANDIDAT MAJEUR';
    else if (conf >= 48) tag = 'RÉSONANCE FORTE';

    if (!processedNumbers.has(m)) {
      processedNumbers.add(m);
      activeSieveCandidates.push({
        number: m,
        sourceMachineNumber: m,
        transferType: 'direct',
        historicalTransferCount: directTrans,
        transferProbability: Math.min(100, Math.round(convRate)),
        historicalLags: [1],
        averageLag: 1.0,
        confidenceScore: conf,
        preDrawRank: compositeRanks[m]?.rank,
        recommendationTag: tag,
      });
    }

    // Candidat Miroir via fonction canonique unique
    const mirror = getMirrorNumber(m);
    if (mirror !== m && mirror >= 1 && mirror <= DOMAIN_SIZE && !processedNumbers.has(mirror)) {
      processedNumbers.add(mirror);
      activeSieveCandidates.push({
        number: mirror,
        sourceMachineNumber: m,
        transferType: 'mirror',
        historicalTransferCount: transferCounts[mirror] || 0,
        transferProbability: Math.min(100, Math.round(convRate * 0.7)),
        historicalLags: [1, 2],
        averageLag: 1.4,
        confidenceScore: Math.round(conf * 0.75),
        preDrawRank: compositeRanks[mirror]?.rank,
        recommendationTag: 'MIROIR MACHINE',
      });
    }

    // Top transition croisée
    const topTransitions = crossAffinityMatrix
      .filter((p) => p.machineNum === m && p.winnerNum !== m)
      .slice(0, 1);

    topTransitions.forEach((tPair) => {
      if (!processedNumbers.has(tPair.winnerNum)) {
        processedNumbers.add(tPair.winnerNum);
        const crossConf = Math.min(
          95,
          Math.max(5, Math.round(100.0 / (1.0 + Math.exp(-((tPair.affinityRatio / P0_5_90) - 2.0)))))
        );
        activeSieveCandidates.push({
          number: tPair.winnerNum,
          sourceMachineNumber: m,
          transferType: 'cross_markov',
          historicalTransferCount: tPair.coOccurrenceCount,
          transferProbability: Math.min(100, Math.round(tPair.affinityRatio * 100)),
          historicalLags: [1],
          averageLag: 1.0,
          confidenceScore: crossConf,
          preDrawRank: compositeRanks[tPair.winnerNum]?.rank,
          recommendationTag: 'RÉSONANCE FORTE',
        });
      }
    });
  });

  activeSieveCandidates.sort((a, b) =>
    b.confidenceScore !== a.confidenceScore
      ? b.confidenceScore - a.confidenceScore
      : (a.preDrawRank ?? DOMAIN_SIZE) - (b.preDrawRank ?? DOMAIN_SIZE)
  );

  // Diagnostic narratif ancré sur la probabilité combinatoire nulle (~25.3%)
  let diagnosticRemark = `Analyse du plateau Machine pour ${drawName} : `;
  if (directTransferRate >= NULL_DIRECT_TRANSFER_HIT_RATE) {
    diagnosticRemark += `Résonance supérieure à la référence combinatoire (${directTransferRate.toFixed(1)}% vs ${NULL_DIRECT_TRANSFER_HIT_RATE.toFixed(1)}% attendu). Le vecteur Machine agit comme attracteur actif.`;
  } else if (directTransferRate >= NULL_DIRECT_TRANSFER_HIT_RATE * 0.5) {
    diagnosticRemark += `Résonance modérée de transfert (${directTransferRate.toFixed(1)}% vs ${NULL_DIRECT_TRANSFER_HIT_RATE.toFixed(1)}% théorique). Suivi prioritaire de ${topHistoricalTransfers.slice(0, 3).map((t) => t.number).join(', ') || 'la matrice croisée'}.`;
  } else {
    diagnosticRemark += `Transfert direct diffus (${directTransferRate.toFixed(1)}%). Privilégier les transitions croisées et les résonances de rang pré-tirage.`;
  }

  return {
    drawName,
    totalDrawsWithMachine: drawsWithMachine,
    directTransferRate,
    meanTransfersPerDraw,
    hasMachineData: true,
    latestMachineNumbers: latestMachine,
    topHistoricalTransfers: topHistoricalTransfers.slice(0, DRAW_SIZE * 2),
    activeSieveCandidates: activeSieveCandidates.slice(0, 8),
    crossAffinityMatrix,
    lagDistribution: lagCounts,
    diagnosticRemark,
  };
};

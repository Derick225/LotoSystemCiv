import { describe, it, expect } from 'vitest';
import {
  runDecisionForest,
  calculateFeatureImportance,
  FEATURES_LABELS,
} from '../src/services/decisionTreeService';
import { buildForensicSnapshotsMap } from '../src/services/prediction/forensicLogDiagnostics';
import { getDefaultWeights } from '../src/services/prediction/weightsManager';
import { generateDeterministicFallbackHistory } from '../src/services/lotteryService';
import { AlgoKey } from '../src/shared/prediction.types';
import type { DrawResult } from '../src/types';
import type { PredictionDnaAuditLog } from '../src/services/prediction/dnaAuditLogService';

describe('Arbres de Décision (90×25 Unifié + Masquage Machine) & Journaux Forensiques', () => {
  it('masque strictement le canal Machine sur Fortune Thursday et reste invariant aux données machine injectées', async () => {
    const baseHistory: DrawResult[] = generateDeterministicFallbackHistory('Fortune Thursday')
      .slice(0, 45)
      .map((d) => ({
        ...d,
        drawName: 'Fortune Thursday',
        machine: [],
      }));

    const pollutedHistory: DrawResult[] = baseHistory.map((d, idx) => ({
      ...d,
      machine: [
        ((idx * 7 + 1) % 85) + 1,
        ((idx * 7 + 2) % 85) + 1,
        ((idx * 7 + 3) % 85) + 1,
        ((idx * 7 + 4) % 85) + 1,
        ((idx * 7 + 5) % 85) + 1,
      ],
    }));

    const resClean = await runDecisionForest(
      baseHistory,
      'consensus',
      FEATURES_LABELS,
      'Fortune Thursday'
    );
    const resPolluted = await runDecisionForest(
      pollutedHistory,
      'consensus',
      FEATURES_LABELS,
      'Fortune Thursday'
    );

    expect(resClean.diagnostics?.causalExtractor).toBe('UNIFIED_90x25');
    expect(resClean.diagnostics?.hasMachineData).toBe(false);
    expect(resClean.diagnostics?.maskedChannels).toContain(AlgoKey.MACHINE_TRANSFER);

    expect(resPolluted.diagnostics?.hasMachineData).toBe(false);
    expect(resPolluted.diagnostics?.maskedChannels).toContain(AlgoKey.MACHINE_TRANSFER);

    // La colonne Machine Leak (index 5) doit être exactement à 0 sur tout le dataset
    const machineIdx = FEATURES_LABELS.indexOf('Machine Leak');
    expect(machineIdx).toBe(5);
    expect(resPolluted.dataset.length).toBeGreaterThan(0);
    expect(resPolluted.dataset.every((row) => row.features[machineIdx] === 0)).toBe(true);

    // Importance MDI/Pearson de Machine Leak = 0 quand le canal est masqué
    const importance = calculateFeatureImportance(resPolluted.dataset, FEATURES_LABELS);
    expect(importance['Machine Leak']).toBe(0);

    // Zéro altération des votes ou scores malgré la pollution machine
    expect(resClean.votes.length).toBe(20);
    expect(resPolluted.votes.length).toBe(resClean.votes.length);
    for (let i = 0; i < resClean.votes.length; i++) {
      expect(resPolluted.votes[i].candidate).toBe(resClean.votes[i].candidate);
      expect(resPolluted.votes[i].score).toBe(resClean.votes[i].score);
      expect(resClean.votes[i].dnaMultiplier).toBe(1.0);
      expect(resClean.votes[i].score).toBe(resClean.votes[i].rawScore);
      expect(resClean.votes[i].preDrawRank).toBeGreaterThanOrEqual(1);
      expect(resClean.votes[i].preDrawRank).toBeLessThanOrEqual(90);
      expect(resClean.votes[i].causalChannelsCount).toBe(24);
    }

    expect(resClean.dnaSieveInfo?.active).toBe(false);
  });

  it('active le canal Machine sur un tirage muni de numéros Machine (Fortune)', async () => {
    const fortuneHistory: DrawResult[] = generateDeterministicFallbackHistory('Fortune')
      .slice(0, 45)
      .map((d, idx) => ({
        ...d,
        drawName: 'Fortune',
        machine:
          d.machine && d.machine.length === 5
            ? d.machine
            : [
                ((idx * 11 + 3) % 85) + 1,
                ((idx * 11 + 5) % 85) + 1,
                ((idx * 11 + 7) % 85) + 1,
                ((idx * 11 + 9) % 85) + 1,
                ((idx * 11 + 11) % 85) + 1,
              ],
      }));

    const resFortune = await runDecisionForest(
      fortuneHistory,
      'consensus',
      FEATURES_LABELS,
      'Fortune'
    );

    expect(resFortune.diagnostics?.causalExtractor).toBe('UNIFIED_90x25');
    expect(resFortune.diagnostics?.hasMachineData).toBe(true);
    expect(resFortune.diagnostics?.maskedChannels).not.toContain(AlgoKey.MACHINE_TRANSFER);
    expect(
      resFortune.votes.every(
        (v) => v.preDrawRank && v.preDrawRank >= 1 && v.preDrawRank <= 90 && v.causalChannelsCount === 25
      )
    ).toBe(true);
  });

  it('calcule des rangs pré-tirage (#1..90) strictement causaux dans buildForensicSnapshotsMap', () => {
    const history: DrawResult[] = generateDeterministicFallbackHistory('Fortune').slice(0, 35);
    const targetDraw = history[5]; // 5 tirages plus récents existent après (indices 0..4)
    const weights = getDefaultWeights();

    const predictedNumbers = [
      targetDraw.gagnants[0],
      targetDraw.gagnants[1],
      ((targetDraw.gagnants[2] + 10) % 90) + 1,
      ((targetDraw.gagnants[3] + 20) % 90) + 1,
      ((targetDraw.gagnants[4] + 30) % 90) + 1,
    ];

    const snapBaseline = buildForensicSnapshotsMap(
      'Fortune',
      history,
      weights,
      [{ entryId: 'e1', predictedNumbers, targetDraw }]
    )['e1'];

    // Modifier radicalement tous les tirages POSTÉRIEURS (indices 0..4) ne doit avoir AUCUN impact
    const mutatedFutureHistory = history.map((d, idx) =>
      idx < 5
        ? { ...d, gagnants: [86, 87, 88, 89, 90], machine: [81, 82, 83, 84, 85] }
        : d
    );
    const snapMutatedFuture = buildForensicSnapshotsMap(
      'Fortune',
      mutatedFutureHistory,
      weights,
      [{ entryId: 'e1', predictedNumbers, targetDraw }]
    )['e1'];

    expect(snapBaseline).toBeDefined();
    expect(snapBaseline.traceability).toBe('CAUSAL_ANTE_TIRAGE');
    expect(snapBaseline.meanPredictedRank).toBe(snapMutatedFuture.meanPredictedRank);
    expect(snapBaseline.meanWinnerRank).toBe(snapMutatedFuture.meanWinnerRank);

    for (const n of predictedNumbers) {
      expect(snapBaseline.predictedDetails[n].preDrawRank).toBe(
        snapMutatedFuture.predictedDetails[n].preDrawRank
      );
      expect(snapBaseline.predictedDetails[n].preDrawRank).toBeGreaterThanOrEqual(1);
      expect(snapBaseline.predictedDetails[n].preDrawRank).toBeLessThanOrEqual(90);
    }

    // Masquage Machine sur Fortune Thursday même avec machine présente dans l'objet
    const thursdayDraw: DrawResult = {
      ...targetDraw,
      drawName: 'Fortune Thursday',
      machine: [1, 2, 3, 4, 5],
    };
    const thursdayHistory = history.map((d) => ({
      ...d,
      drawName: 'Fortune Thursday',
      machine: [1, 2, 3, 4, 5],
    }));
    const snapThursday = buildForensicSnapshotsMap(
      'Fortune Thursday',
      thursdayHistory,
      weights,
      [{ entryId: 'e_thu', predictedNumbers, targetDraw: thursdayDraw }]
    )['e_thu'];
    expect(snapThursday.hasMachine).toBe(false);

    // Traçabilité LOG_PRE_TIRAGE lorsque un journal ADN réconcilié correspond
    const winnerNum = targetDraw.gagnants[0];
    const mockReconciledLog: PredictionDnaAuditLog = {
      id: 'log_1',
      predictionId: 'pred_1',
      drawName: 'Fortune',
      timestamp: Date.now(),
      formattedDate: targetDraw.date,
      dnaFingerprint: 'fp',
      activeWeights: weights,
      suggestedNumbers: predictedNumbers,
      numbersMicroDna: {},
      dominantAlgos: {},
      drawResultId: targetDraw.id,
      status: 'RECONCILED_POST_DRAW',
      winningNumbersAttribution: {
        [winnerNum]: {
          ...snapBaseline.winnerDetails[winnerNum].attribution,
          preDrawRank: 7,
        },
      },
    };
    const snapWithLog = buildForensicSnapshotsMap(
      'Fortune',
      history,
      weights,
      [{ entryId: 'e_log', predictedNumbers, targetDraw }],
      [mockReconciledLog]
    )['e_log'];

    expect(snapWithLog.traceability).toBe('LOG_PRE_TIRAGE');
    expect(snapWithLog.winnerDetails[winnerNum].preDrawRank).toBe(7);
  });
});

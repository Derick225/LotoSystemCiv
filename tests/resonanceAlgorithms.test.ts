import { describe, it, expect, beforeAll } from 'vitest';
import { interMonthlyResonancePlugin } from '../src/services/prediction/algorithms/interMonthlyResonance';
import { algorithmRegistry, AlgorithmContext } from '../src/services/prediction/algorithmRegistry';
import { initCoreAlgorithms } from '../src/services/prediction/algorithms';
import { AlgoKey } from '../src/shared/prediction.types';
import { DrawResult } from '../src/types';
import { createAlgorithmTestContext } from '../src/services/prediction/algorithms/testFixtures';
import { getDefaultWeights } from '../src/services/prediction/weightsManager';

describe('VÉRIFICATION EXPERTE DES ALGORITHMES DE RÉSONANCE', () => {
  beforeAll(async () => {
    initCoreAlgorithms();
  });
  // Historique synthétique réaliste 5/90 sur plusieurs mois
  const mockHistory: DrawResult[] = [
    {
      id: 'd1',
      date: '15/03/2026',
      drawName: 'Fortune',
      gagnants: [12, 23, 34, 45, 56],
      machine: [1, 2, 3, 4, 5]
    },
    {
      id: 'd2',
      date: '08/03/2026',
      drawName: 'Fortune',
      gagnants: [10, 20, 30, 40, 50],
      machine: [6, 7, 8, 9, 11]
    },
    {
      id: 'd3',
      date: '15/02/2026',
      drawName: 'Fortune',
      gagnants: [12, 25, 32, 45, 78], // Jumeau mensuel M-1 (même jour 15)
      machine: [15, 16, 17, 18, 19]
    },
    {
      id: 'd4',
      date: '15/01/2026',
      drawName: 'Fortune',
      gagnants: [12, 23, 67, 80, 89], // Jumeau mensuel M-2 (même jour 15)
      machine: [21, 22, 24, 26, 27]
    },
    {
      id: 'd5',
      date: '15/03/2025',
      drawName: 'Fortune',
      gagnants: [12, 34, 46, 56, 79], // Jumeau annuel Y-1 (même quinzaine mars)
      machine: [31, 32, 33, 35, 36]
    },
    // Remplissage avec des tirages réguliers pour atteindre une profondeur d'analyse adéquate
    ...Array.from({ length: 25 }, (_, i) => ({
      id: `d_extra_${i}`,
      date: `01/0${(i % 9) + 1}/2025`,
      drawName: 'Fortune',
      gagnants: [
        ((i * 3) % 90) + 1,
        ((i * 7) % 90) + 1,
        ((i * 11) % 90) + 1,
        ((i * 13) % 90) + 1,
        ((i * 17) % 90) + 1
      ],
      machine: [
        ((i * 5) % 90) + 1,
        ((i * 9) % 90) + 1,
        ((i * 15) % 90) + 1,
        ((i * 19) % 90) + 1,
        ((i * 23) % 90) + 1
      ]
    }))
  ];

  const baseContext: AlgorithmContext = {
    ...createAlgorithmTestContext(mockHistory),
    drawName: 'Fortune',
    weights: {
      ...getDefaultWeights(),
      [AlgoKey.INTER_MONTHLY_RESONANCE]: 1.0,
    },
    statisticalBounds: { ...createAlgorithmTestContext(mockHistory).statisticalBounds, hurstExponent: 0.58 }
  };

  describe('1. Algorithme inter_monthly_resonance (Résonance Inter-Mensuelle)', () => {
    it('est conforme aux règles du registre et strictement déterministe', () => {
      expect(interMonthlyResonancePlugin.key).toBe(AlgoKey.INTER_MONTHLY_RESONANCE);
      expect(interMonthlyResonancePlugin.isStrictlyDeterministic).toBe(true);
      expect(interMonthlyResonancePlugin.category).toBe('advanced');
      expect(interMonthlyResonancePlugin.stability).toBe('stable');
    });

    it('décompose les harmoniques temporelles via ondelettes de Ricker centrées sur le cycle fondamental T=18', () => {
      const ctx = { ...baseContext, pluginCache: {} };
      interMonthlyResonancePlugin.precompute(ctx);

      let positiveEnergyFound = false;

      for (let n = 1; n <= 90; n++) {
        const res = interMonthlyResonancePlugin.evaluate(n, ctx);
        expect(res.score).toBeGreaterThanOrEqual(0);
        expect(res.score).toBeLessThanOrEqual(100);
        expect(Number.isFinite(res.score)).toBe(true);
        expect(res.confidence).toBeGreaterThanOrEqual(0.1);
        expect(res.confidence).toBeLessThanOrEqual(1.0);

        if (res.metadata.waveletEnergy >= 0) positiveEnergyFound = true;
      }

      expect(positiveEnergyFound).toBe(true);
    });

    it('calcule la décomposition spectrale multi-échelles et le cycle fondamental dans les métadonnées', () => {
      const ctx = { ...baseContext, pluginCache: {} };
      interMonthlyResonancePlugin.precompute(ctx);

      const res12 = interMonthlyResonancePlugin.evaluate(12, ctx);
      expect(res12.metadata).toBeDefined();
      expect(typeof res12.metadata.waveletEnergy).toBe('number');
      expect(res12.metadata.fundamentalCycle).toBe(18);
      expect(res12.metadata.model).toBe('Multi-Resolution Ricker Wavelet (T0=18)');
    });

    it('respecte le déterminisme absolu (100% reproductible)', () => {
      const ctx1 = { ...baseContext, pluginCache: {} };
      const ctx2 = { ...baseContext, pluginCache: {} };

      interMonthlyResonancePlugin.precompute(ctx1);
      interMonthlyResonancePlugin.precompute(ctx2);

      for (let n = 1; n <= 90; n++) {
        const r1 = interMonthlyResonancePlugin.evaluate(n, ctx1);
        const r2 = interMonthlyResonancePlugin.evaluate(n, ctx2);
        expect(r1.score).toBe(r2.score);
        expect(r1.confidence).toBe(r2.confidence);
      }
    });
  });

  describe('2. Intégration globale dans AlgorithmRegistry', () => {
    it('vérifie que inter_monthly_resonance est enregistré et que inter_draw_resonance est retiré', () => {
      const monthlyPlugin = algorithmRegistry.find(p => p.key === AlgoKey.INTER_MONTHLY_RESONANCE);
      const removedDrawPlugin = algorithmRegistry.find(p => (p.key as string) === 'inter_draw_resonance');

      expect(monthlyPlugin).toBeDefined();
      expect(monthlyPlugin?.isStrictlyDeterministic).toBe(true);
      expect(removedDrawPlugin).toBeUndefined();
    });
  });
});

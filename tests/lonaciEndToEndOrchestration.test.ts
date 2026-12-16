import { describe, it, expect, beforeAll } from 'vitest';
import {
  initializeLotoEngineWasm,
  isLotoEngineWasmReady,
  getHpcEngineMode
} from '../src/services/wasm/lotoEngineBridge';
import {
  buildPredictionRequestContext,
  runLocalPredictionPipeline
} from '../src/services/prediction/predictionOrchestrator';
import { DrawResult } from '../src/types';
import { resolveCanonicalOfficialDrawName } from '../src/constants';
import { globalCache } from '../src/services/cache/CacheService';

describe('Validation de Bout en Bout LONACI (10H, 13H, 16H, 19H55) & Recuit Simulé HPC', () => {
  beforeAll(async () => {
    const initialized = await initializeLotoEngineWasm();
    expect(initialized).toBe(true);
    expect(isLotoEngineWasmReady()).toBe(true);
  });

  const generateMockHistory = (drawName: string, count: number, baseSeed: number): DrawResult[] => {
    const history: DrawResult[] = [];
    for (let i = 0; i < count; i++) {
      const gagnants: number[] = [];
      const set = new Set<number>();
      let step = 0;
      while (set.size < 5) {
        step++;
        const num = (((baseSeed * 17 + i * 31 + step * 7) % 90) + 1);
        set.add(num);
      }
      gagnants.push(...Array.from(set));

      const machine: number[] = [];
      const mSet = new Set<number>();
      let mStep = 0;
      while (mSet.size < 5) {
        mStep++;
        const num = (((baseSeed * 23 + i * 19 + mStep * 11) % 90) + 1);
        mSet.add(num);
      }
      machine.push(...Array.from(mSet));

      const dateStr = new Date(Date.UTC(2026, 8, 1 + i, 10, 0, 0)).toISOString();
      history.push({
        id: `${drawName}_${i}`,
        drawName,
        draw_name: drawName,
        date: dateStr,
        gagnants,
        machine
      });
    }
    return history;
  };

  const lonaciDrawConfigs = [
    {
      slot: '10:00 (10H)',
      drawName: 'Reveil',
      seed: 101,
    },
    {
      slot: '13:00 (13H)',
      drawName: 'Etoile',
      seed: 131,
    },
    {
      slot: '16:00 (16H)',
      drawName: 'Akwaba',
      seed: 161,
    },
    {
      slot: '19:55 (19H55)',
      drawName: 'Monday Special',
      seed: 195,
    },
  ];

  describe('1. Inférence Complète E2E pour Chaque Tirage Réel LONACI', () => {
    lonaciDrawConfigs.forEach(({ slot, drawName, seed }) => {
      it(`doit exécuter le pipeline d'inférence avec succès sur ${slot} - ${drawName}`, async () => {
        const history = generateMockHistory(drawName, 18, seed);
        const context = buildPredictionRequestContext(
          drawName,
          history,
          15,
          undefined,
          undefined,
          undefined,
          true // skipTraining pour vitesse unitaire
        );

        const prediction = await runLocalPredictionPipeline(context);

        // 1. Structure de la combinaison principale (suggestedNumbers)
        expect(prediction).toBeDefined();
        expect(prediction.drawName).toBe(drawName);
        expect(prediction.suggestedNumbers).toHaveLength(5);
        expect(new Set(prediction.suggestedNumbers).size).toBe(5);

        prediction.suggestedNumbers.forEach((n) => {
          expect(n).toBeGreaterThanOrEqual(1);
          expect(n).toBeLessThanOrEqual(90);
        });

        // 2. Vérification des scores et de la décomposition ScoreBreakdown
        expect(prediction.breakdown).toBeDefined();
        const breakdownKeys = Object.keys(prediction.breakdown);
        expect(breakdownKeys.length).toBeGreaterThanOrEqual(5);

        // 3. Vérification de l'identité canonique du tirage
        expect(resolveCanonicalOfficialDrawName(drawName)).toBe(drawName);
      });
    });
  });

  describe('2. Reproductibilité Déterministe et Non-Régression', () => {
    it('doit produire 100% exactement la même combinaison lors de deux exécutions consécutives', async () => {
      const history = generateMockHistory('Reveil', 16, 42);
      
      const ctx1 = buildPredictionRequestContext('Reveil', history, 14, undefined, undefined, undefined, true);
      const pred1 = await runLocalPredictionPipeline(ctx1);

      const ctx2 = buildPredictionRequestContext('Reveil', history, 14, undefined, undefined, undefined, true);
      const pred2 = await runLocalPredictionPipeline(ctx2);

      expect(pred1.suggestedNumbers).toEqual(pred2.suggestedNumbers);
      expect(pred1.candidates).toEqual(pred2.candidates);
      expect(pred1.confidence).toBeCloseTo(pred2.confidence, 4);
    });
  });

  describe('3. Isolation Stricte des Clés de Cache Par Tirage (AGENTS.md)', () => {
    it('doit garantir que les clés de cache restent strictement isolées entre tirages', () => {
      const keyReveil10H = globalCache.generateKey('hawkes', 'Reveil');
      const keyAkwaba16H = globalCache.generateKey('hawkes', 'Akwaba');
      const keyEtoile13H = globalCache.generateKey('hawkes', 'Etoile');
      const keyNational = globalCache.generateKey('hawkes', 'National');

      expect(new Set([keyReveil10H, keyAkwaba16H, keyEtoile13H, keyNational]).size).toBe(4);
      expect(keyNational).toContain('National');
    });
  });
});

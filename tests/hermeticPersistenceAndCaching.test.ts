import { describe, it, expect, beforeEach } from 'vitest';
import { globalCache } from '../src/services/cache/CacheService';
import {
  validateDrawRecord,
  auditHermeticPersistence,
  repairHermeticPersistence,
} from '../src/services/storage/hermeticStorageGuard';
import { normalizeDrawName } from '../src/config/networks';
import { purifyHistoryForDraw } from '../src/utils/arrayUtils';
import { DrawResult } from '../src/types';

describe('Axe 3 : Persistance, Données & Caching Hermétique (AGENTS.md)', () => {
  beforeEach(async () => {
    await globalCache.clearAll();
  });

  describe('1. Isolation Hermétique des Clés de Cache Par Tirage (AGENTS.md)', () => {
    it('génère des clés canoniques distinctes par tirage via generateCanonicalDrawKey et generateKey', () => {
      const sampleHist = [{ date: '2026-10-25', gagnants: [1, 2, 3, 4, 5] }];
      const keyMon = globalCache.generateCanonicalDrawKey('prediction', 'Monday Special', sampleHist);
      const keyRev = globalCache.generateCanonicalDrawKey('prediction', 'Reveil', sampleHist);
      const keyFort = globalCache.generateCanonicalDrawKey('prediction', 'Fortune', sampleHist);
      const keyFortThu = globalCache.generateCanonicalDrawKey('prediction', 'Fortune Thursday', sampleHist);

      expect(new Set([keyMon, keyRev, keyFort, keyFortThu]).size).toBe(4);
      expect(globalCache.generateKey('history', normalizeDrawName('Fortune Thursday'))).toBe(
        'nexus_history_fortune thursday'
      );
    });

    it('empêche la contamination croisée entre tirages via purifyHistoryForDraw', () => {
      const draws: DrawResult[] = [
        { id: '1', drawName: 'Monday Special', date: '2026-10-19', gagnants: [1, 2, 3, 4, 5], machine: [] },
        { id: '2', drawName: 'National', date: '2026-10-24', gagnants: [6, 7, 8, 9, 10], machine: [] },
        { id: '3', drawName: 'Reveil', date: '2026-10-25', gagnants: [11, 12, 13, 14, 15], machine: [] },
      ];

      expect(purifyHistoryForDraw('Monday Special', draws).map((d) => d.id)).toEqual(['1']);
      expect(purifyHistoryForDraw('Reveil', draws).map((d) => d.id)).toEqual(['3']);
    });
  });

  describe('2. Validation Stricte des Enregistrements de Tirages', () => {
    it('valide avec succès un tirage réel 5/90 conforme', () => {
      const validRow: DrawResult = {
        id: 'real-101',
        drawName: 'Reveil',
        date: '2026-10-25',
        gagnants: [12, 45, 67, 89, 3],
        machine: [4, 18],
      };

      const result = validateDrawRecord(validRow);
      expect(result.valid).toBe(true);
      expect(result.cleanDraw?.gagnants).toEqual([12, 45, 67, 89, 3]);
      expect(result.cleanDraw?.drawName).toBe('Reveil');
    });

    it('rejette les numéros hors bornes [1, 90]', () => {
      const invalidRow = {
        drawName: 'Reveil',
        date: '2026-10-25',
        gagnants: [0, 45, 67, 91, 3], // 0 et 91 hors-bornes
      };

      const result = validateDrawRecord(invalidRow);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.reason.includes('hors-bornes'))).toBe(true);
    });

    it('rejette les doublons au sein du même tirage', () => {
      const duplicateRow = {
        drawName: 'Reveil',
        date: '2026-10-25',
        gagnants: [12, 45, 12, 89, 3], // 12 en double
      };

      const result = validateDrawRecord(duplicateRow);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.reason.includes('doublon interne'))).toBe(true);
    });

    it('rejette strictement toute donnée synthétique (deterministic-*)', () => {
      const fakeRow = {
        id: 'deterministic-synthetic-draw-999',
        drawName: 'Reveil',
        date: '2026-10-25',
        gagnants: [1, 2, 3, 4, 5],
      };

      const result = validateDrawRecord(fakeRow);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.reason.includes('synthétique'))).toBe(true);
    });

    it('rejette les tirages incomplets (< 5 boules)', () => {
      const incompleteRow = {
        drawName: 'Reveil',
        date: '2026-10-25',
        gagnants: [10, 20, 30],
      };

      const result = validateDrawRecord(incompleteRow);
      expect(result.valid).toBe(false);
      expect(result.issues.some(i => i.reason.includes('Nombre de gagnants invalide'))).toBe(true);
    });
  });

  describe('3. Audit de Persistance & Auto-Réparation Hermétique', () => {
    it('exécute un audit d intégrité sans erreur', async () => {
      const audit = await auditHermeticPersistence();
      expect(audit).toBeDefined();
      expect(audit.timestamp).toBeGreaterThan(0);
      expect(audit.drawIsolationScore).toBeGreaterThanOrEqual(0);
      expect(audit.drawIsolationScore).toBeLessThanOrEqual(100);
      expect(['HEALTHY', 'DEGRADED', 'CORRUPTED']).toContain(audit.healthStatus);
    });

    it('exécute l auto-réparation hermétique et assainit le cache mémoire et stockage', async () => {
      const repair = await repairHermeticPersistence();
      expect(repair).toBeDefined();
      expect(repair.auditAfter).toBeDefined();
      expect(repair.purgedSyntheticCount).toBeGreaterThanOrEqual(0);
      expect(repair.deduplicatedCount).toBeGreaterThanOrEqual(0);
    });
  });
});

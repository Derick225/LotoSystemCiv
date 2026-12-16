import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { globalCache } from '../src/services/cache/CacheService';
import { purifyHistoryForDraw } from '../src/utils/arrayUtils';
import { ALL_DRAWS, DRAW_SCHEDULE, normalizeDrawName } from '../src/constants';

/**
 * TESTS-GARDIENS DES INVARIANTS AGENTS.md
 * Verrouillent les propriétés structurelles requises :
 * - Invariant #5 : Clés de cache isolées strictement par tirage (zéro clé inter-tirages)
 * - Invariant #4 : Isolation absolue de chacun des 28 tirages officiels LONACI (purifyHistoryForDraw)
 * - Invariant #2 : Zéro hasard dans le moteur d'inférence (100% déterministe)
 */

const SERVICES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'services');

describe('Invariant #5 — Isolation des clés de cache par tirage (AGENTS.md)', () => {
  it('produit des clés canoniques isolées par tirage via generateKey et generateCanonicalDrawKey', () => {
    const kFortune = globalCache.generateKey('history', 'Fortune');
    const kFortuneThu = globalCache.generateKey('history', 'Fortune Thursday');
    expect(kFortune).not.toEqual(kFortuneThu);

    const drawHist = [{ date: '01/01/2026', gagnants: [1, 2, 3, 4, 5] }];
    const c1 = globalCache.generateCanonicalDrawKey('metrics', 'Fortune', drawHist, 'spectral');
    const c2 = globalCache.generateCanonicalDrawKey('metrics', 'Fortune Thursday', drawHist, 'spectral');
    expect(c1.startsWith('nexus_metrics_')).toBe(true);
    expect(c1).not.toEqual(c2);
  });

  it('normalise de manière cohérente les clés générées sur normalizeDrawName', () => {
    const a = globalCache.generateKey('prediction', normalizeDrawName('  Fortune Thursday '));
    const b = globalCache.generateKey('prediction', normalizeDrawName('FORTUNE THURSDAY'));
    expect(a).toBe(b);
  });
});

describe('Invariant #4 — Isolation hermétique des 28 tirages officiels (AGENTS.md)', () => {
  it('compte exactement 28 tirages officiels uniques dans ALL_DRAWS et DRAW_SCHEDULE', () => {
    expect(ALL_DRAWS.length).toBe(28);
    const allScheduleNames = Object.values(DRAW_SCHEDULE).flatMap((slots) => Object.values(slots));
    expect(new Set(allScheduleNames.map(normalizeDrawName)).size).toBe(28);
  });

  it('purifyHistoryForDraw isole strictement deux tirages aux noms proches', () => {
    const mk = (drawName: string, id: string): any => ({
      id, drawName, draw_name: drawName, date: '01/01/2024',
      gagnants: [1, 2, 3, 4, 5], machine: [6, 7, 8, 9, 10], version: 1
    });
    const mixed = [
      mk('Fortune', 'a'), mk('Fortune Thursday', 'b'),
      mk('Fortune', 'c'), mk('Espoir', 'd'), mk('Fortune Thursday', 'e')
    ];

    const fortune = purifyHistoryForDraw('Fortune', mixed);
    const thursday = purifyHistoryForDraw('Fortune Thursday', mixed);

    expect(fortune.map(d => d.id).sort()).toEqual(['a', 'c']);
    expect(thursday.map(d => d.id).sort()).toEqual(['b', 'e']);
    expect(fortune.filter(d => thursday.some(t => t.id === d.id))).toHaveLength(0);
  });

  it('la purification est idempotente', () => {
    const mk = (drawName: string, id: string): any => ({
      id, drawName, draw_name: drawName, date: '01/01/2024',
      gagnants: [1, 2, 3, 4, 5], machine: [], version: 1
    });
    const mixed = [mk('Fortune', 'a'), mk('Espoir', 'd'), mk('Fortune', 'c')];
    const once = purifyHistoryForDraw('Fortune', mixed);
    const twice = purifyHistoryForDraw('Fortune', once);
    expect(twice.map(d => d.id)).toEqual(once.map(d => d.id));
  });

  it('purifyHistoryForDraw gère de façon hermétique les drawNames nuls ou indéfinis sans planter', () => {
    const list: Array<{ id: string; date: string; gagnants: number[]; drawName?: string }> = [
      { id: '1', date: '01/01/2026', gagnants: [1, 2, 3, 4, 5] }
    ];
    expect(() => purifyHistoryForDraw(undefined, list)).not.toThrow();
    expect(() => purifyHistoryForDraw(null, list)).not.toThrow();
    expect(() => purifyHistoryForDraw('', list)).not.toThrow();
    expect(purifyHistoryForDraw(undefined, list)).toEqual(list);
  });
});

describe('Invariant #2 — Zéro hasard dans le moteur d\'inférence', () => {
  const walk = (dir: string, acc: string[] = []): string[] => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full, acc);
      else if (full.endsWith('.ts')) acc.push(full);
    }
    return acc;
  };

  it('aucun appel réel à Math.random() ou crypto.getRandomValues() dans services/**', () => {
    const files = walk(SERVICES_DIR);
    expect(files.length).toBeGreaterThan(0);

    const forbidden = /Math\.random\s*\(|getRandomValues\s*\(/;
    const violations: string[] = [];

    for (const file of files) {
      // Supprime les blocs de commentaires /* ... */ (les références documentaires y sont fréquentes).
      const withoutBlockComments = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      const lines = withoutBlockComments.split('\n');

      lines.forEach((rawLine, idx) => {
        const trimmed = rawLine.trim();
        // Ligne de commentaire (// ou * d'un bloc) → ignorée.
        if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return;
        // Coupe un commentaire de fin de ligne (sans briser les URL « :// »).
        const code = rawLine.replace(/(^|[^:])\/\/.*$/, '$1');
        if (forbidden.test(code)) {
          violations.push(`${relative(SERVICES_DIR, file)}:${idx + 1}`);
        }
      });
    }

    expect(violations, `Appels non déterministes détectés → ${violations.join(', ')}`).toEqual([]);
  });
});

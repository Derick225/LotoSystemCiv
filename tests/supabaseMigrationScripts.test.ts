import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseMigrationListOutput } from '../scripts/parse-supabase-migration-list';
import { verifyMigrations } from '../scripts/verify-supabase-migrations';

describe('Supabase migration guard & parser scripts', () => {
  it('parses synced, local-only, and remote-only versions from CLI table output', () => {
    const sample = [
      '   Local          | Remote         | Time (UTC)          ',
      '  ----------------|----------------|---------------------',
      '   20260718       | 20260718       | 2026-07-18 00:00:00 ',
      '                  | 20260801120000 | 2026-08-01 12:00:00 ',
      '   20261210000000 |                | 2026-12-10 00:00:00 ',
    ].join('\n');

    const diff = parseMigrationListOutput(sample);
    expect(diff.synced).toEqual(['20260718']);
    expect(diff.remoteOnly).toEqual(['20260801120000']);
    expect(diff.localOnly).toEqual(['20261210000000']);
  });

  it('parses ANSI-colored and JSON migration list outputs', () => {
    const ansiTable =
      '\x1b[1mLocal | Remote | Time (UTC)\x1b[0m\n' +
      '------|--------|-----------\n' +
      '      | 20260901010101 | 2026-09-01\n';
    expect(parseMigrationListOutput(ansiTable)).toEqual({
      synced: [],
      localOnly: [],
      remoteOnly: ['20260901010101'],
    });

    const jsonSample = JSON.stringify([
      { Local: '20260718', Remote: '20260718' },
      { Local: '', Remote: '20260902000000' },
      { Local: '20261210000000', Remote: '' },
    ]);
    expect(parseMigrationListOutput(jsonSample)).toEqual({
      synced: ['20260718'],
      localOnly: ['20261210000000'],
      remoteOnly: ['20260902000000'],
    });
  });

  it('validates all local supabase/migrations/*.sql files with zero duplicate versions', () => {
    const rootDir = path.resolve(__dirname, '..');
    const stdout = execFileSync(
      'npx',
      ['tsx', 'scripts/verify-supabase-migrations.ts', '--json'],
      { cwd: rootDir, encoding: 'utf8' }
    );
    const parsed = JSON.parse(stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.errors).toEqual([]);
    expect(parsed.migrations.length).toBeGreaterThanOrEqual(10);
  });

  it('detects and optionally removes exact SHA-256 colliding migration duplicates', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'loto-mig-test-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, '20261127000000_hardened_forensic_autopsy.sql'),
        'SELECT 1;\n'
      );
      fs.writeFileSync(
        path.join(tmpDir, '20261127000000_hardening_forensic_autopsy_atomic.sql'),
        'SELECT 2;\n'
      );
      fs.writeFileSync(
        path.join(tmpDir, '20261127010000_hardening_forensic_autopsy_atomic.sql'),
        'SELECT 2;\n'
      );

      const strictCheck = verifyMigrations(tmpDir);
      expect(strictCheck.ok).toBe(false);
      expect(strictCheck.errors.some(e => e.includes('20261127000000'))).toBe(true);

      const repaired = verifyMigrations(tmpDir, { fixExactDuplicates: true });
      expect(repaired.ok).toBe(true);
      expect(repaired.removedDuplicates).toEqual([
        '20261127000000_hardening_forensic_autopsy_atomic.sql',
      ]);
      expect(
        fs.existsSync(path.join(tmpDir, '20261127010000_hardening_forensic_autopsy_atomic.sql'))
      ).toBe(true);
      expect(
        fs.existsSync(path.join(tmpDir, '20261127000000_hardened_forensic_autopsy.sql'))
      ).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

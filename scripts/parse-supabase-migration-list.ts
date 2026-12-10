import fs from 'node:fs';

export interface ParsedMigrationDiff {
  synced: string[];
  localOnly: string[];
  remoteOnly: string[];
}

function stripAnsi(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/\x1b\[[0-9;]*m/g, '');
}

export function parseMigrationListOutput(rawOutput: string): ParsedMigrationDiff {
  const clean = stripAnsi(rawOutput).trim();
  const synced: string[] = [];
  const localOnly: string[] = [];
  const remoteOnly: string[] = [];

  if (!clean) {
    return { synced, localOnly, remoteOnly };
  }

  if (clean.startsWith('[') || clean.startsWith('{')) {
    try {
      const parsed = JSON.parse(clean);
      const rows = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.migrations)
          ? parsed.migrations
          : [];
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const localVal = String(row.Local ?? row.local ?? '').trim();
        const remoteVal = String(row.Remote ?? row.remote ?? '').trim();
        const hasLocal = /^\d+$/.test(localVal);
        const hasRemote = /^\d+$/.test(remoteVal);
        if (hasLocal && hasRemote) {
          synced.push(localVal);
        } else if (hasLocal) {
          localOnly.push(localVal);
        } else if (hasRemote) {
          remoteOnly.push(remoteVal);
        }
      }
      if (synced.length > 0 || localOnly.length > 0 || remoteOnly.length > 0) {
        return { synced, localOnly, remoteOnly };
      }
    } catch {
      // Fallback to table parser below
    }
  }

  for (const line of clean.split(/\r?\n/)) {
    const match = line.match(/^\s*([^|│]*)[|│]([^|│]*)(?:[|│].*)?$/);
    if (!match) continue;
    const col1 = match[1].trim();
    const col2 = match[2].trim();

    if (
      col1.toLowerCase() === 'local' ||
      col2.toLowerCase() === 'remote' ||
      /^-+$/.test(col1) ||
      /^-+$/.test(col2)
    ) {
      continue;
    }

    const hasLocal = /^\d+$/.test(col1);
    const hasRemote = /^\d+$/.test(col2);

    if (hasLocal && hasRemote) {
      synced.push(col1);
    } else if (hasLocal) {
      localOnly.push(col1);
    } else if (hasRemote) {
      remoteOnly.push(col2);
    }
  }

  return { synced, localOnly, remoteOnly };
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length === 0) return;

  const filePath = args[0];
  const raw = fs.readFileSync(filePath, 'utf8');
  const diff = parseMigrationListOutput(raw);
  console.log(JSON.stringify(diff));
}

const isMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.endsWith('parse-supabase-migration-list.ts');

if (isMain) {
  main();
}

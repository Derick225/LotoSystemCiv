import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const defaultMigrationsDir = path.join(rootDir, 'supabase', 'migrations');

export interface MigrationInfo {
  version: string;
  name: string;
  file: string;
  bytes: number;
  sha256: string;
}

export interface VerificationResult {
  ok: boolean;
  migrations: MigrationInfo[];
  warnings: string[];
  errors: string[];
  removedDuplicates: string[];
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--.*$/gm, '')
    .trim();
}

export function verifyMigrations(
  migrationsDir: string = defaultMigrationsDir,
  options: { fixExactDuplicates?: boolean } = {}
): VerificationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const removedDuplicates: string[] = [];
  let migrations: MigrationInfo[] = [];

  if (!fs.existsSync(migrationsDir)) {
    errors.push(`Dossier introuvable : ${migrationsDir}`);
    return { ok: false, migrations, warnings, errors, removedDuplicates };
  }

  const scan = (): {
    items: MigrationInfo[];
    scanErrors: string[];
    scanWarnings: string[];
    byVersion: Map<string, MigrationInfo[]>;
    byHash: Map<string, MigrationInfo[]>;
  } => {
    const items: MigrationInfo[] = [];
    const scanErrors: string[] = [];
    const scanWarnings: string[] = [];
    const byVersion = new Map<string, MigrationInfo[]>();
    const byHash = new Map<string, MigrationInfo[]>();

    const entries = fs
      .readdirSync(migrationsDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        continue;
      }

      if (!entry.isFile()) {
        scanErrors.push(`Entrée non-fichier inattendue dans supabase/migrations : ${entry.name}`);
        continue;
      }

      if (!entry.name.endsWith('.sql')) {
        scanWarnings.push(`Fichier ignoré (extension non .sql) : ${entry.name}`);
        continue;
      }

      const match = entry.name.match(/^(\d+)_([a-zA-Z0-9._-]+)\.sql$/);
      if (!match) {
        scanErrors.push(
          `Nom de migration invalide "${entry.name}". Format attendu : <version_numerique>_<nom_snake_case>.sql`
        );
        continue;
      }

      const [, version, slug] = match;
      if (version.length < 8) {
        scanErrors.push(
          `Préfixe de version trop court (${version}) pour "${entry.name}". Attendu : YYYYMMDD ou YYYYMMDDHHMMSS.`
        );
      } else if (version.length !== 8 && version.length !== 14) {
        scanWarnings.push(
          `Préfixe de longueur inhabituelle (${version.length} chiffres) pour "${entry.name}". Préférer YYYYMMDDHHMMSS (14 chiffres).`
        );
      }

      const fullPath = path.join(migrationsDir, entry.name);
      const rawSql = fs.readFileSync(fullPath, 'utf8');
      const bytes = Buffer.byteLength(rawSql, 'utf8');
      const sha256 = crypto.createHash('sha256').update(rawSql, 'utf8').digest('hex');
      const effectiveSql = stripSqlComments(rawSql);

      if (bytes === 0 || effectiveSql.length === 0) {
        scanErrors.push(`Migration vide ou sans instruction SQL active : ${entry.name}`);
      }

      const info: MigrationInfo = {
        version,
        name: slug,
        file: entry.name,
        bytes,
        sha256,
      };
      items.push(info);

      const verList = byVersion.get(version) ?? [];
      verList.push(info);
      byVersion.set(version, verList);

      const hashList = byHash.get(sha256) ?? [];
      hashList.push(info);
      byHash.set(sha256, hashList);
    }

    return { items, scanErrors, scanWarnings, byVersion, byHash };
  };

  let state = scan();

  if (options.fixExactDuplicates) {
    for (const [, sameHashItems] of state.byHash.entries()) {
      if (sameHashItems.length <= 1) continue;
      // Keep the entry whose version is unique (no collision), or otherwise the latest lexicographical filename
      const sortedToKeepLast = [...sameHashItems].sort((a, b) => {
        const aCollides = (state.byVersion.get(a.version)?.length ?? 0) > 1 ? 1 : 0;
        const bCollides = (state.byVersion.get(b.version)?.length ?? 0) > 1 ? 1 : 0;
        if (aCollides !== bCollides) {
          // Non-colliding should come last (kept)
          return bCollides - aCollides;
        }
        return a.file.localeCompare(b.file);
      });

      const toRemove = sortedToKeepLast.slice(0, -1);
      for (const dup of toRemove) {
        fs.unlinkSync(path.join(migrationsDir, dup.file));
        removedDuplicates.push(dup.file);
      }
    }

    if (removedDuplicates.length > 0) {
      state = scan();
    }
  }

  migrations = state.items;
  errors.push(...state.scanErrors);
  warnings.push(...state.scanWarnings);

  for (const [version, files] of state.byVersion.entries()) {
    if (files.length > 1) {
      const fileNames = files.map(f => f.file).join(', ');
      errors.push(
        `Collision de version Supabase "${version}" détectée entre : ${fileNames}. ` +
          `Supabase exige un préfixe numérique unique par fichier de migration.`
      );
    }
  }

  for (const [, sameHashItems] of state.byHash.entries()) {
    if (sameHashItems.length > 1) {
      const colliding = sameHashItems.filter(
        item => (state.byVersion.get(item.version)?.length ?? 0) > 1
      );
      const nonColliding = sameHashItems.filter(
        item => (state.byVersion.get(item.version)?.length ?? 0) === 1
      );
      if (colliding.length > 0 && nonColliding.length > 0) {
        errors.push(
          `Doublon exact détecté (contenu identique) : "${colliding.map(c => c.file).join(', ')}" ` +
            `est une copie exacte de "${nonColliding.map(n => n.file).join(', ')}". ` +
            `Supprimez "${colliding[0].file}" (ex: git rm supabase/migrations/${colliding[0].file}) ou lancez le workflow en mode "deduplicate_and_commit".`
        );
      } else {
        warnings.push(
          `Fichiers SQL au contenu identique détectés : ${sameHashItems.map(i => i.file).join(', ')}.`
        );
      }
    }
  }

  if (migrations.length === 0 && errors.length === 0) {
    warnings.push('Aucune migration SQL détectée dans supabase/migrations.');
  }

  return {
    ok: errors.length === 0,
    migrations,
    warnings,
    errors,
    removedDuplicates,
  };
}

const isMain =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1]?.endsWith('verify-supabase-migrations.ts');

if (isMain) {
  const isJson = process.argv.includes('--json');
  const fixExactDuplicates = process.argv.includes('--fix-exact-duplicates');
  const result = verifyMigrations(defaultMigrationsDir, { fixExactDuplicates });

  if (isJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log('=== VÉRIFICATION DES MIGRATIONS SUPABASE ===\n');
    console.log(`- Migrations SQL détectées : ${result.migrations.length}`);
    for (const m of result.migrations) {
      console.log(`  • ${m.version} -> ${m.file} (${m.bytes} octets)`);
    }

    if (result.removedDuplicates.length > 0) {
      console.log('\nDoublons exacts supprimés automatiquement :');
      for (const d of result.removedDuplicates) {
        console.log(`  🧹 ${d}`);
      }
    }

    if (result.warnings.length > 0) {
      console.warn('\nAvertissements :');
      for (const w of result.warnings) {
        console.warn(`  ⚠️  ${w}`);
      }
    }

    if (result.errors.length > 0) {
      console.error('\nErreurs détectées :');
      for (const e of result.errors) {
        console.error(`  ❌ ${e}`);
      }
      console.error('\n=== ÉCHEC DE LA VÉRIFICATION DES MIGRATIONS ===');
    } else {
      console.log('\n✅ Toutes les migrations locales sont valides et sans collision de version.');
    }
  }

  if (!result.ok) {
    process.exit(1);
  }
}

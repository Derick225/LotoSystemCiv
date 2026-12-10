import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const migrationsDir = path.join(rootDir, 'supabase', 'migrations');

interface MigrationInfo {
  version: string;
  name: string;
  file: string;
  bytes: number;
}

interface VerificationResult {
  ok: boolean;
  migrations: MigrationInfo[];
  warnings: string[];
  errors: string[];
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--.*$/gm, '')
    .trim();
}

function verifyMigrations(): VerificationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const migrations: MigrationInfo[] = [];

  if (!fs.existsSync(migrationsDir)) {
    errors.push(`Dossier introuvable : ${migrationsDir}`);
    return { ok: false, migrations, warnings, errors };
  }

  const entries = fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));

  const seenVersions = new Map<string, string[]>();

  for (const entry of entries) {
    if (entry.name.startsWith('.')) {
      continue;
    }

    if (!entry.isFile()) {
      errors.push(`Entrée non-fichier inattendue dans supabase/migrations : ${entry.name}`);
      continue;
    }

    if (!entry.name.endsWith('.sql')) {
      warnings.push(`Fichier ignoré (extension non .sql) : ${entry.name}`);
      continue;
    }

    const match = entry.name.match(/^(\d+)_([a-zA-Z0-9._-]+)\.sql$/);
    if (!match) {
      errors.push(
        `Nom de migration invalide "${entry.name}". Format attendu : <version_numerique>_<nom_snake_case>.sql`
      );
      continue;
    }

    const [, version, slug] = match;
    if (version.length < 8) {
      errors.push(
        `Préfixe de version trop court (${version}) pour "${entry.name}". Attendu : YYYYMMDD ou YYYYMMDDHHMMSS.`
      );
    } else if (version.length !== 8 && version.length !== 14) {
      warnings.push(
        `Préfixe de longueur inhabituelle (${version.length} chiffres) pour "${entry.name}". Préférer YYYYMMDDHHMMSS (14 chiffres).`
      );
    }

    const existingFiles = seenVersions.get(version) ?? [];
    existingFiles.push(entry.name);
    seenVersions.set(version, existingFiles);

    const fullPath = path.join(migrationsDir, entry.name);
    const rawSql = fs.readFileSync(fullPath, 'utf8');
    const bytes = Buffer.byteLength(rawSql, 'utf8');
    const effectiveSql = stripSqlComments(rawSql);

    if (bytes === 0 || effectiveSql.length === 0) {
      errors.push(`Migration vide ou sans instruction SQL active : ${entry.name}`);
    }

    migrations.push({
      version,
      name: slug,
      file: entry.name,
      bytes,
    });
  }

  for (const [version, files] of seenVersions.entries()) {
    if (files.length > 1) {
      errors.push(
        `Collision de version Supabase "${version}" détectée entre : ${files.join(', ')}. ` +
          `Supabase exige un préfixe numérique unique par fichier de migration.`
      );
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
  };
}

const isJson = process.argv.includes('--json');
const result = verifyMigrations();

if (isJson) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log('=== VÉRIFICATION DES MIGRATIONS SUPABASE ===\n');
  console.log(`- Migrations SQL détectées : ${result.migrations.length}`);
  for (const m of result.migrations) {
    console.log(`  • ${m.version} -> ${m.file} (${m.bytes} octets)`);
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

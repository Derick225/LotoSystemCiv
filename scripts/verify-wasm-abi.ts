import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

function collectTsFilesRecursive(dir: string): string[] {
  const results: string[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFilesRecursive(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      results.push(fullPath);
    }
  }
  return results;
}

function collectBridgeInvokedSymbols(wasmDir: string): string[] {
  const symbols = new Set<string>();
  const files = collectTsFilesRecursive(wasmDir);
  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf8');
    const wasmCallMatches = Array.from(
      content.matchAll(/(?:wasmModuleInstance|getWasmModuleInstance\(\))\??\.(\w+)/g)
    ).map(m => m[1]);
    const storeCallMatches = Array.from(content.matchAll(/\bstore\??\.(\w+)/g)).map(m => m[1]);
    for (const s of [...wasmCallMatches, ...storeCallMatches]) {
      symbols.add(s);
    }
  }
  return Array.from(symbols).sort();
}

function collectInMemoryStoreMethods(storeRsPath: string): string[] {
  if (!fs.existsSync(storeRsPath)) return [];
  const content = fs.readFileSync(storeRsPath, 'utf8');
  const implIdx = content.indexOf('impl InMemoryDrawStore');
  if (implIdx === -1) return [];
  const implBlock = content.slice(implIdx);
  const matches = Array.from(implBlock.matchAll(/pub fn (\w+)\s*\(/g)).map(m => m[1]);
  return Array.from(new Set(matches));
}

function verifyAbi(): void {
  const isStrict = process.argv.includes('--strict');
  console.log(`=== VÉRIFICATION DE LA COHÉRENCE ABI RUST / WASM / TS${isStrict ? ' [MODE STRICT]' : ''} ===\n`);

  const libRsPath = path.join(rootDir, 'crates', 'loto-engine', 'src', 'lib.rs');
  const storeRsPath = path.join(rootDir, 'crates', 'loto-engine', 'src', 'in_memory_store.rs');
  const dtsPath = path.join(rootDir, 'crates', 'loto-engine', 'pkg', 'loto_engine.d.ts');
  const wasmDir = path.join(rootDir, 'src', 'services', 'wasm');

  // 1. Lire la liste canonique des exports déclarés dans lib.rs
  const libRsContent = fs.readFileSync(libRsPath, 'utf8');
  const exportsMatch = libRsContent.match(/const EXPORTS: &\[&str\] = &\[([\s\S]*?)\];/);
  let rustSourceExports: string[] = [];
  if (exportsMatch) {
    rustSourceExports = exportsMatch[1]
      .split('\n')
      .map(s => s.trim().replace(/[",]/g, ''))
      .filter(s => s.length > 0 && !s.startsWith('//'));
  }

  // 2. Extraire les méthodes publiques d'InMemoryDrawStore depuis in_memory_store.rs
  const storeMethods = collectInMemoryStoreMethods(storeRsPath);

  // 3. Extraire les déclarations exportées dans loto_engine.d.ts
  let compiledDtsExports: string[] = [];
  if (fs.existsSync(dtsPath)) {
    const dtsContent = fs.readFileSync(dtsPath, 'utf8');
    const classMatches = Array.from(dtsContent.matchAll(/export class (\w+)/g)).map(m => m[1]);
    const funcMatches = Array.from(dtsContent.matchAll(/export function (\w+)/g)).map(m => m[1]);
    compiledDtsExports = Array.from(new Set([...classMatches, ...funcMatches])).sort();
  }

  // 4. Extraire les symboles WASM appelés dans tous les sous-modules src/services/wasm/**/*.ts
  const bridgeInvokedSymbols = collectBridgeInvokedSymbols(wasmDir);

  // Comparaisons
  const missingInCompiled = rustSourceExports.filter(sym => !compiledDtsExports.includes(sym));
  const missingInRustSource = bridgeInvokedSymbols.filter(
    sym => !rustSourceExports.includes(sym) && !storeMethods.includes(sym)
  );

  console.log(`- Exports déclarés dans le code source Rust : ${rustSourceExports.length}`);
  console.log(`- Méthodes InMemoryDrawStore détectées     : ${storeMethods.length}`);
  console.log(`- Exports présents dans le binaire compilé actuel (.d.ts) : ${compiledDtsExports.length}`);
  console.log(`- Fonctions/méthodes WASM appelées par les bridges TS : ${bridgeInvokedSymbols.length}\n`);

  if (missingInCompiled.length > 0) {
    console.warn(`[ATTENTION] ${missingInCompiled.length} symboles du code source Rust ne sont pas encore compilés dans le binaire actuel :`);
    missingInCompiled.forEach(sym => console.warn(`   ❌ ${sym}`));
    console.warn('\nCes fonctions s\'exécutent actuellement via les fallbacks TypeScript déterministes C^∞.');
    console.warn('Reconstruction requise avec : npm run build:wasm\n');
    if (isStrict) {
      console.error('[ERREUR ABI STRICTE] Divergence entre sources Rust et binaire .wasm compilé.');
      process.exit(1);
    }
  } else {
    console.log('✅ Tous les exports Rust sont présents dans le paquet compilé.');
  }

  if (missingInRustSource.length > 0) {
    console.error(`[ERREUR ABI] ${missingInRustSource.length} symboles appelés par le bridge n'existent ni dans lib.rs ni dans InMemoryDrawStore :`);
    missingInRustSource.forEach(sym => console.error(`   🚨 ${sym}`));
    process.exit(1);
  } else {
    console.log('✅ Tous les appels des bridges correspondent à des fonctions déclarées dans le moteur.');
  }

  console.log('\n=== VÉRIFICATION DU CONTRAT ABI TERMINÉE AVEC SUCCÈS ===');
}

verifyAbi();

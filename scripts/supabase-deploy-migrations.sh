#!/usr/bin/env bash
set -euo pipefail

# Script automatisé de déploiement des migrations Supabase SQL (`supabase/migrations/*.sql`).
# Conçu pour être exécuté localement ou automatiquement via GitHub Actions lors d'un push.
#
# Variables d'environnement supportées :
#   - SUPABASE_DB_URL        (optionnel) URL PostgreSQL directe ; si fournie, pousse directement sans link
#   - SUPABASE_PROJECT_ID    (ou SUPABASE_PROJECT_REF / VITE_SUPABASE_PROJECT_ID) ref du projet Supabase
#   - SUPABASE_ACCESS_TOKEN  Token personnel CLI Supabase (obligatoire en CI avec SUPABASE_PROJECT_ID)
#   - SUPABASE_DB_PASSWORD   (optionnel) Mot de passe base de données pour `supabase link` / `db push`

MIGRATIONS_DIR="supabase/migrations"

if [ ! -d "$MIGRATIONS_DIR" ]; then
  echo "[SUPABASE MIGRATE] ERREUR: répertoire $MIGRATIONS_DIR introuvable." >&2
  exit 1
fi

MIGRATION_FILES=$(find "$MIGRATIONS_DIR" -maxdepth 1 -type f -name '*.sql' | sort)
if [ -z "$MIGRATION_FILES" ]; then
  echo "[SUPABASE MIGRATE] Aucune migration SQL trouvée dans $MIGRATIONS_DIR. Rien à déployer."
  exit 0
fi

MIGRATION_COUNT=$(echo "$MIGRATION_FILES" | wc -l | tr -d ' ')
echo "[SUPABASE MIGRATE] $MIGRATION_COUNT fichier(s) de migration détecté(s) dans $MIGRATIONS_DIR."

run_supabase() {
  if command -v supabase >/dev/null 2>&1; then
    supabase "$@"
  else
    npx --yes supabase "$@"
  fi
}

PROJECT_REF="${SUPABASE_PROJECT_ID:-${SUPABASE_PROJECT_REF:-${VITE_SUPABASE_PROJECT_ID:-}}}"
DB_URL="${SUPABASE_DB_URL:-}"
DB_PASSWORD="${SUPABASE_DB_PASSWORD:-}"
ACCESS_TOKEN="${SUPABASE_ACCESS_TOKEN:-}"

if [ -n "$DB_URL" ]; then
  echo "[SUPABASE MIGRATE] Déploiement direct via SUPABASE_DB_URL..."
  run_supabase db push --db-url "$DB_URL" --include-all --yes
  echo "[SUPABASE MIGRATE] Migrations appliquées avec succès (mode --db-url)."
  exit 0
fi

if [ -z "$PROJECT_REF" ]; then
  echo "[SUPABASE MIGRATE] ERREUR: SUPABASE_PROJECT_ID (ou SUPABASE_PROJECT_REF / SUPABASE_DB_URL) est requis." >&2
  exit 1
fi

if [ -z "$ACCESS_TOKEN" ]; then
  echo "[SUPABASE MIGRATE] ERREUR: SUPABASE_ACCESS_TOKEN est requis en environnement non-interactif." >&2
  exit 1
fi

export SUPABASE_ACCESS_TOKEN="$ACCESS_TOKEN"

echo "[SUPABASE MIGRATE] Liaison au projet Supabase ($PROJECT_REF)..."
if [ -n "$DB_PASSWORD" ]; then
  run_supabase link --project-ref "$PROJECT_REF" --password "$DB_PASSWORD" --yes
else
  run_supabase link --project-ref "$PROJECT_REF" --yes
fi

echo "[SUPABASE MIGRATE] Vérification de l'état des migrations avant push..."
run_supabase migration list --linked || true

echo "[SUPABASE MIGRATE] Application des migrations vers la base distante (--include-all --yes)..."
if [ -n "$DB_PASSWORD" ]; then
  run_supabase db push --linked --password "$DB_PASSWORD" --include-all --yes
else
  run_supabase db push --linked --include-all --yes
fi

echo "[SUPABASE MIGRATE] État final des migrations distantes :"
run_supabase migration list --linked || true

echo "[SUPABASE MIGRATE] Déploiement des migrations terminé avec succès."

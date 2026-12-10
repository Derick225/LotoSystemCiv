
export const NEXUS_DATABASE_SCHEMA = `-- ==============================================================================
-- SCHEMA NEXUS PLATINUM v12.0 (OPTIMIZED & SECURE)
-- Optimisé pour PostgreSQL 15+ sur Supabase
-- ==============================================================================

-- ==============================================================================
-- 1. EXTENSIONS & CONFIGURATION
-- ==============================================================================
-- Nécessaire pour la génération d'ID uniques
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
-- Nécessaire pour l'audit automatique des dates de mise à jour
CREATE EXTENSION IF NOT EXISTS "moddatetime";
-- Utile pour les tâches planifiées (ex: sync auto)
CREATE EXTENSION IF NOT EXISTS "pg_cron";

-- ==============================================================================
-- 2. FONCTIONS DE VALIDATION (PL/pgSQL)
-- ==============================================================================

-- Vérifie l'intégrité structurelle d'un tableau de numéros de loterie (5/90)
-- Utilise des stratégies d'arrêt rapide pour la performance.
CREATE OR REPLACE FUNCTION is_valid_loto_numbers(nums INTEGER[])
RETURNS BOOLEAN AS $$
BEGIN
  -- 1. Vérification nullité et taille fixe
  IF nums IS NULL OR array_length(nums, 1) <> 5 THEN 
    RETURN FALSE; 
  END IF;

  -- 2. Vérification de l'unicité (Pas de doublons)
  -- Compare la taille du tableau avec la taille du tableau dédoublonné
  IF array_length(nums, 1) <> (SELECT count(DISTINCT x) FROM unnest(nums) t(x)) THEN
    RETURN FALSE;
  END IF;

  -- 3. Vérification des bornes (1-90)
  -- L'opérateur <@ vérifie si le tableau est contenu dans le générateur de série
  -- Note: Cette méthode est plus performante que d'itérer sur chaque élément
  IF NOT (nums <@ ARRAY(SELECT generate_series(1, 90)::INTEGER)) THEN
    RETURN FALSE;
  END IF;

  RETURN TRUE;
END;
$$ LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE;

-- ==============================================================================
-- 3. TABLES PRINCIPALES
-- ==============================================================================

-- A. RÉSULTATS DES TIRAGES (Données Froides & Chaudes)
CREATE TABLE IF NOT EXISTS public.draw_results (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  draw_name TEXT NOT NULL,
  date DATE NOT NULL,
  gagnants INTEGER[] NOT NULL,
  machine INTEGER[],
  version INTEGER DEFAULT 1,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  
  -- Contrainte d'unicité composite (Empêche les doublons de tirage)
  CONSTRAINT unique_draw_date UNIQUE (draw_name, date),
  
  -- Validation des données via la fonction optimisée
  CONSTRAINT valid_gagnants CHECK (is_valid_loto_numbers(gagnants)),
  CONSTRAINT valid_machine CHECK (machine IS NULL OR cardinality(machine) = 0 OR is_valid_loto_numbers(machine))
);

-- B. ANALYTIQUES HPC (Données Calculées / Cache)
CREATE TABLE IF NOT EXISTS public.draw_analytics (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  draw_name TEXT NOT NULL,
  date DATE NOT NULL,
  spectral JSONB, -- Résultats FFT
  fractal JSONB,  -- Résultats Hurst
  volatility JSONB, -- Scores de risque
  audit JSONB,    -- Logs forensic
  correlations JSONB, -- Matrices
  updated_at TIMESTAMPTZ DEFAULT now(),
  
  CONSTRAINT unique_analytics_draw_date UNIQUE (draw_name, date)
);

-- C. POIDS ALGORITHMIQUES (ADN du Système)
CREATE TABLE IF NOT EXISTS public.algo_weights (
  draw_name TEXT PRIMARY KEY,
  weights JSONB NOT NULL, -- Poids {frequency: 0.2, gap: 0.1...}
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- D. PRÉFÉRENCES UTILISATEURS
CREATE TABLE IF NOT EXISTS public.user_preferences (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  watchlist INTEGER[],
  saved_tickets JSONB,
  settings JSONB,
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- D2. ABONNEMENTS
CREATE TABLE IF NOT EXISTS public.subscriptions (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  status TEXT DEFAULT 'trial',
  plan TEXT DEFAULT 'premium',
  expires_at TIMESTAMPTZ,
  start_date TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- E. FEEDBACK RLHF (Renforcement)
CREATE TABLE IF NOT EXISTS public.prediction_feedback (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  prediction_id TEXT NOT NULL,
  draw_name TEXT NOT NULL,
  rating TEXT NOT NULL, -- 'Visionnaire', 'Standard', 'Incohérent'
  actual_hits INTEGER,
  user_comment TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- F. TRANSACTIONS
CREATE TABLE IF NOT EXISTS public.transactions (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  transaction_id TEXT NOT NULL UNIQUE,
  payment_token TEXT,
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  provider TEXT NOT NULL,
  status TEXT DEFAULT 'PENDING',
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- G. LOGS D'APPRENTISSAGE (Suivi Mutation ADN)
CREATE TABLE IF NOT EXISTS public.learning_logs (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  draw_name TEXT NOT NULL,
  previous_fitness NUMERIC,
  new_fitness NUMERIC,
  improvement_delta TEXT,
  applied_weights JSONB,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- H. PREDICTIONS (Sync History)
CREATE TABLE IF NOT EXISTS public.predictions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    draw_name TEXT NOT NULL,
    timestamp BIGINT NOT NULL,
    prediction JSONB NOT NULL,
    draw_result_id UUID REFERENCES public.draw_results(id) ON DELETE SET NULL,
    feedback JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- I. PREDICTION SNAPSHOTS (Forensic)
CREATE TABLE IF NOT EXISTS public.prediction_snapshots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    draw_name TEXT NOT NULL,
    target_date DATE,
    predicted_numbers INTEGER[] NOT NULL,
    decision_dna JSONB,
    gene_keys TEXT[],
    ball_gene_matrix JSONB,
    ball_ensemble_scores DOUBLE PRECISION[],
    ball_calibrated_probs DOUBLE PRECISION[],
    pre_draw_hash TEXT,
    is_frozen BOOLEAN NOT NULL DEFAULT TRUE,
    frozen_at TIMESTAMPTZ DEFAULT NOW(),
    model_version TEXT DEFAULT 'v12.1-unified-cf',
    metrics_snapshot JSONB,
    status TEXT DEFAULT 'PENDING',
    actual_numbers INTEGER[],
    near_misses JSONB,
    autopsy_report JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- J. FORENSIC REPORTS
CREATE TABLE IF NOT EXISTS public.forensic_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    prediction_id UUID,
    draw_result_id UUID REFERENCES public.draw_results(id) ON DELETE CASCADE,
    draw_result_version INTEGER NOT NULL DEFAULT 1,
    draw_name TEXT,
    draw_date DATE,
    model_version TEXT DEFAULT 'v12.1-unified-cf',
    report_data JSONB NOT NULL,
    ai_model_used TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- J2. GENE AUTOPSY METRICS (Contraste 5 Gagnantes vs 85 Non-Gagnantes)
CREATE TABLE IF NOT EXISTS public.gene_autopsy_metrics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    snapshot_id UUID NOT NULL REFERENCES public.prediction_snapshots(id) ON DELETE CASCADE,
    draw_result_id UUID NOT NULL REFERENCES public.draw_results(id) ON DELETE CASCADE,
    draw_name TEXT NOT NULL,
    draw_date DATE NOT NULL,
    draw_result_version INTEGER NOT NULL DEFAULT 1,
    model_version TEXT NOT NULL DEFAULT 'v12.1-unified-cf',
    gene_key TEXT NOT NULL,
    active_weight NUMERIC NOT NULL DEFAULT 0,
    mean_winners NUMERIC NOT NULL DEFAULT 0,
    mean_non_winners NUMERIC NOT NULL DEFAULT 0,
    cohens_d NUMERIC NOT NULL DEFAULT 0,
    roc_auc NUMERIC NOT NULL DEFAULT 0.5,
    mean_winner_rank NUMERIC NOT NULL DEFAULT 45.5,
    top18_winner_hits INTEGER NOT NULL DEFAULT 0,
    winner_dominance_count INTEGER NOT NULL DEFAULT 0,
    attribution_score NUMERIC NOT NULL DEFAULT 0,
    verdict TEXT NOT NULL DEFAULT 'NEUTRAL',
    data_source TEXT NOT NULL DEFAULT 'MISSING',
    pre_draw_hash_verified BOOLEAN,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    CONSTRAINT unique_gene_autopsy_metric UNIQUE (snapshot_id, draw_result_id, model_version, gene_key)
);

-- K. LEARNING SESSIONS
CREATE TABLE IF NOT EXISTS public.learning_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    draw_name TEXT NOT NULL,
    session_data JSONB NOT NULL,
    timestamp BIGINT NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- L. POST MORTEM REVIEWS & MODEL CONFIG / METRICS / LEDGER
CREATE TABLE IF NOT EXISTS public.post_mortem_reviews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    snapshot_id UUID NOT NULL REFERENCES public.prediction_snapshots(id) ON DELETE CASCADE,
    draw_result_id UUID REFERENCES public.draw_results(id) ON DELETE CASCADE,
    model_version TEXT NOT NULL DEFAULT 'v12.1-unified-cf',
    draw_name TEXT NOT NULL,
    draw_date DATE NOT NULL,
    exact_hits INTEGER NOT NULL CHECK (exact_hits BETWEEN 0 AND 5),
    near_miss_count INTEGER NOT NULL DEFAULT 0,
    brier_score NUMERIC NOT NULL,
    log_loss NUMERIC,
    calibration_ece NUMERIC,
    brier_skill_vs_uniform NUMERIC,
    brier_skill_vs_historical NUMERIC,
    sliding_window_yield NUMERIC,
    prudence_mode_triggered BOOLEAN DEFAULT FALSE,
    calibration_delta_slope NUMERIC NOT NULL DEFAULT 0.0,
    calibration_delta_intercept NUMERIC NOT NULL DEFAULT 0.0,
    entropy_dampener_value NUMERIC NOT NULL DEFAULT 1.0,
    sample_size INTEGER NOT NULL DEFAULT 1,
    uncertainty_se NUMERIC,
    weight_deltas JSONB NOT NULL DEFAULT '{}'::jsonb,
    counterfactual_analysis JSONB,
    learning_audit JSONB,
    ai_forensic_critique TEXT,
    pre_draw_hash_verified BOOLEAN,
    draw_result_version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.model_performance_metrics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    snapshot_id UUID REFERENCES public.prediction_snapshots(id) ON DELETE CASCADE,
    draw_result_id UUID REFERENCES public.draw_results(id) ON DELETE CASCADE,
    draw_name TEXT NOT NULL,
    date DATE,
    exact_matches INTEGER NOT NULL DEFAULT 0,
    partial_matches_2_5 BOOLEAN,
    partial_matches_3_5 BOOLEAN,
    partial_matches_4_5 BOOLEAN,
    brier_score NUMERIC,
    log_loss NUMERIC,
    calibration_error NUMERIC,
    uniform_brier_baseline NUMERIC,
    uniform_log_loss_baseline NUMERIC,
    historical_brier_baseline NUMERIC,
    historical_log_loss_baseline NUMERIC,
    near_miss_count INTEGER,
    sliding_window_yield NUMERIC,
    model_version TEXT,
    sample_size INTEGER DEFAULT 1,
    uncertainty_se NUMERIC,
    learning_audit JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.model_weights_config (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    draw_name TEXT NOT NULL UNIQUE,
    weights JSONB NOT NULL,
    sigmoid_slope NUMERIC DEFAULT 1.0,
    sigmoid_intercept NUMERIC DEFAULT 0.0,
    boosting_multiplier NUMERIC DEFAULT 1.0,
    prudence_mode_active BOOLEAN DEFAULT FALSE,
    model_version TEXT DEFAULT 'v12.1-unified-cf',
    last_autopsy_key TEXT,
    last_draw_result_id UUID REFERENCES public.draw_results(id) ON DELETE SET NULL,
    last_draw_date DATE,
    last_learned_draw_result_id UUID REFERENCES public.draw_results(id) ON DELETE SET NULL,
    weight_version BIGINT NOT NULL DEFAULT 1,
    sample_size INTEGER DEFAULT 0,
    last_audit JSONB,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.global_draw_learning_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    draw_name TEXT NOT NULL,
    draw_result_id UUID NOT NULL REFERENCES public.draw_results(id) ON DELETE CASCADE,
    draw_date DATE,
    model_version TEXT NOT NULL,
    snapshot_id UUID REFERENCES public.prediction_snapshots(id) ON DELETE SET NULL,
    applied_weight_version BIGINT NOT NULL DEFAULT 1,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT unique_global_draw_learning UNIQUE (draw_name, draw_result_id, model_version)
);

-- ==============================================================================
-- 4. INDEXES DE PERFORMANCE
-- ==============================================================================

-- Index Composite B-Tree pour les requêtes chronologiques filtrées par jeu (Très fréquent)
-- Permet des "ORDER BY date DESC" instantanés
CREATE INDEX IF NOT EXISTS idx_results_lookup ON public.draw_results(draw_name, date DESC);
CREATE INDEX IF NOT EXISTS idx_draw_results_date_desc ON public.draw_results(date DESC, draw_name);
CREATE INDEX IF NOT EXISTS idx_draw_results_updated_at ON public.draw_results(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_analytics_lookup ON public.draw_analytics(draw_name, date DESC);

-- Index GIN (Generalized Inverted Index) pour la recherche de numéros dans les tableaux
-- Essentiel pour : "Quand le 42 est-il sorti ?"
CREATE INDEX IF NOT EXISTS idx_results_gagnants ON public.draw_results USING GIN(gagnants);

-- Index pour les jointures utilisateurs
CREATE INDEX IF NOT EXISTS idx_transactions_user ON public.transactions(user_id);

-- ==============================================================================
-- 5. SECURITÉ (RLS - ROW LEVEL SECURITY)
-- ==============================================================================

-- Activation globale
ALTER TABLE public.draw_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.draw_analytics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.algo_weights ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prediction_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.predictions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prediction_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.forensic_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.post_mortem_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.model_performance_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.model_weights_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.global_draw_learning_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gene_autopsy_metrics ENABLE ROW LEVEL SECURITY;

-- Nettoyage préventif des politiques
DO $$ 
BEGIN 
    EXECUTE 'DROP POLICY IF EXISTS "Public Read Results" ON public.draw_results';
    EXECUTE 'DROP POLICY IF EXISTS "Service Write Results" ON public.draw_results';
    EXECUTE 'DROP POLICY IF EXISTS "User Own Data" ON public.user_preferences';
END $$;

-- --- POLITIQUES PUBLIQUES (LECTURE SEULE - IDEMPOTENTES) ---
-- Tout le monde peut lire les résultats et les poids
DROP POLICY IF EXISTS "Public Read Results" ON public.draw_results;
CREATE POLICY "Public Read Results" ON public.draw_results FOR SELECT USING (true);
DROP POLICY IF EXISTS "Public Read Analytics" ON public.draw_analytics;
CREATE POLICY "Public Read Analytics" ON public.draw_analytics FOR SELECT USING (true);
DROP POLICY IF EXISTS "Public Read Weights" ON public.algo_weights;
CREATE POLICY "Public Read Weights" ON public.algo_weights FOR SELECT USING (true);
DROP POLICY IF EXISTS "Public Read Logs" ON public.learning_logs;
CREATE POLICY "Public Read Logs" ON public.learning_logs FOR SELECT USING (true);
DROP POLICY IF EXISTS "Public Read Performance Metrics" ON public.model_performance_metrics;
CREATE POLICY "Public Read Performance Metrics" ON public.model_performance_metrics FOR SELECT USING (true);
DROP POLICY IF EXISTS "Public Read Weights Config" ON public.model_weights_config;
CREATE POLICY "Public Read Weights Config" ON public.model_weights_config FOR SELECT USING (true);
DROP POLICY IF EXISTS "Public Read Learning Ledger" ON public.global_draw_learning_ledger;
CREATE POLICY "Public Read Learning Ledger" ON public.global_draw_learning_ledger FOR SELECT USING (true);

-- --- POLITIQUES SERVICE (ÉCRITURE BACKEND - IDEMPOTENTES) ---
-- Seul le 'service_role' (Edge Functions) peut écrire dans les tables de données globales
DROP POLICY IF EXISTS "Service Full Access Results" ON public.draw_results;
CREATE POLICY "Service Full Access Results" ON public.draw_results FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Full Access Analytics" ON public.draw_analytics;
CREATE POLICY "Service Full Access Analytics" ON public.draw_analytics FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Full Access Weights" ON public.algo_weights;
CREATE POLICY "Service Full Access Weights" ON public.algo_weights FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Full Access Logs" ON public.learning_logs;
CREATE POLICY "Service Full Access Logs" ON public.learning_logs FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Full Access Tx" ON public.transactions;
CREATE POLICY "Service Full Access Tx" ON public.transactions FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Full Access Subscriptions" ON public.subscriptions;
CREATE POLICY "Service Full Access Subscriptions" ON public.subscriptions FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service role can update snapshots" ON public.prediction_snapshots;
CREATE POLICY "Service role can update snapshots" ON public.prediction_snapshots FOR UPDATE TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Full Access Learning Ledger" ON public.global_draw_learning_ledger;
CREATE POLICY "Service Full Access Learning Ledger" ON public.global_draw_learning_ledger FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Users read own or public gene autopsy metrics" ON public.gene_autopsy_metrics;
CREATE POLICY "Users read own or public gene autopsy metrics" ON public.gene_autopsy_metrics FOR SELECT USING (EXISTS (SELECT 1 FROM public.prediction_snapshots s WHERE s.id = public.gene_autopsy_metrics.snapshot_id AND (s.user_id = auth.uid() OR s.user_id IS NULL)));
DROP POLICY IF EXISTS "Service Full Access Gene Autopsy Metrics" ON public.gene_autopsy_metrics;
CREATE POLICY "Service Full Access Gene Autopsy Metrics" ON public.gene_autopsy_metrics FOR ALL TO service_role USING (true) WITH CHECK (true);

-- --- POLITIQUES UTILISATEUR (ISOLATION - IDEMPOTENTES) ---
-- Les utilisateurs ne voient et ne modifient que leurs propres données
DROP POLICY IF EXISTS "User Manage Own Prefs" ON public.user_preferences;
CREATE POLICY "User Manage Own Prefs" ON public.user_preferences FOR ALL USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "User View Own Tx" ON public.transactions;
CREATE POLICY "User View Own Tx" ON public.transactions FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "User View Own Subscriptions" ON public.subscriptions;
CREATE POLICY "User View Own Subscriptions" ON public.subscriptions FOR SELECT USING (auth.uid() = user_id);

-- Feedback : Insertion ouverte aux authentifiés, Lecture publique
DROP POLICY IF EXISTS "User Insert Feedback" ON public.prediction_feedback;
CREATE POLICY "User Insert Feedback" ON public.prediction_feedback FOR INSERT WITH CHECK (auth.role() = 'authenticated');
DROP POLICY IF EXISTS "Public Read Feedback" ON public.prediction_feedback;
CREATE POLICY "Public Read Feedback" ON public.prediction_feedback FOR SELECT USING (true);

DROP POLICY IF EXISTS "Users can view their own predictions" ON public.predictions;
CREATE POLICY "Users can view their own predictions" ON public.predictions FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert their own predictions" ON public.predictions;
CREATE POLICY "Users can insert their own predictions" ON public.predictions FOR INSERT WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update their own predictions" ON public.predictions;
CREATE POLICY "Users can update their own predictions" ON public.predictions FOR UPDATE USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can delete their own predictions" ON public.predictions;
CREATE POLICY "Users can delete their own predictions" ON public.predictions FOR DELETE USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert their own snapshots" ON public.prediction_snapshots;
CREATE POLICY "Users can insert their own snapshots" ON public.prediction_snapshots FOR INSERT WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can view their own snapshots" ON public.prediction_snapshots;
CREATE POLICY "Users can view their own snapshots" ON public.prediction_snapshots FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update their own snapshots" ON public.prediction_snapshots;

DROP POLICY IF EXISTS "Users can view their own forensic reports" ON public.forensic_reports;
CREATE POLICY "Users can view their own forensic reports" ON public.forensic_reports FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert their own forensic reports" ON public.forensic_reports;
CREATE POLICY "Users can insert their own forensic reports" ON public.forensic_reports FOR INSERT WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update their own forensic reports" ON public.forensic_reports;
CREATE POLICY "Users can update their own forensic reports" ON public.forensic_reports FOR UPDATE USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can delete their own forensic reports" ON public.forensic_reports;
CREATE POLICY "Users can delete their own forensic reports" ON public.forensic_reports FOR DELETE USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can view their own learning sessions" ON public.learning_sessions;
CREATE POLICY "Users can view their own learning sessions" ON public.learning_sessions FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can insert their own learning sessions" ON public.learning_sessions;
CREATE POLICY "Users can insert their own learning sessions" ON public.learning_sessions FOR INSERT WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS "Users can update their own learning sessions" ON public.learning_sessions;
CREATE POLICY "Users can update their own learning sessions" ON public.learning_sessions FOR UPDATE USING (auth.uid() = user_id);

-- ==============================================================================
-- 6. TRIGGERS (AUDIT AUTOMATIQUE)
-- ==============================================================================

-- Mise à jour automatique de la colonne updated_at
CREATE OR REPLACE TRIGGER handle_updated_at_draw_results BEFORE UPDATE ON public.draw_results FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
CREATE OR REPLACE TRIGGER handle_updated_at_analytics BEFORE UPDATE ON public.draw_analytics FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
CREATE OR REPLACE TRIGGER handle_updated_at_algo_weights BEFORE UPDATE ON public.algo_weights FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
CREATE OR REPLACE TRIGGER handle_updated_at_user_prefs BEFORE UPDATE ON public.user_preferences FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
CREATE OR REPLACE TRIGGER handle_updated_at_transactions BEFORE UPDATE ON public.transactions FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
CREATE OR REPLACE TRIGGER handle_updated_at_subscriptions BEFORE UPDATE ON public.subscriptions FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
`;

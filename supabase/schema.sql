-- ==============================================================================
-- SCHEMA NEXUS PLATINUM v12.4 (UNIFIED, HARDENED & REALTIME COHESION)
-- Synchronisé avec supabase/migrations/* (20260718 -> 20261211000000)
-- ==============================================================================

-- 1. EXTENSIONS
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pg_cron";
CREATE EXTENSION IF NOT EXISTS "pg_net";
CREATE EXTENSION IF NOT EXISTS "moddatetime";

-- 2. FONCTIONS UTILITAIRES
CREATE OR REPLACE FUNCTION public.is_valid_loto_numbers(nums INTEGER[])
RETURNS BOOLEAN AS $$
BEGIN
  IF nums IS NULL OR array_length(nums, 1) IS NULL THEN RETURN FALSE; END IF;
  RETURN (
    array_length(nums, 1) = 5
    AND array_length(nums, 1) = (SELECT count(DISTINCT x)::INTEGER FROM unnest(nums) AS t(x))
    AND nums <@ ARRAY(SELECT generate_series(1, 90)::INTEGER)
  );
END;
$$ LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE;

-- 3. TABLES

-- A. RÉSULTATS
CREATE TABLE IF NOT EXISTS public.draw_results (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  draw_name TEXT NOT NULL,
  date DATE NOT NULL,
  gagnants INTEGER[] NOT NULL CHECK (public.is_valid_loto_numbers(gagnants)),
  machine INTEGER[] CHECK (machine IS NULL OR cardinality(machine) = 0 OR public.is_valid_loto_numbers(machine)),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT unique_draw_date UNIQUE (draw_name, date)
);

-- A2. TIRAGES ANNULÉS
CREATE TABLE IF NOT EXISTS public.draw_cancellations (
  draw_name TEXT NOT NULL,
  date DATE NOT NULL,
  reason TEXT,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'auto')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (draw_name, date)
);

-- A3. JOURNAUX DE SYNCHRONISATION SERVEUR
CREATE TABLE IF NOT EXISTS public.sync_logs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  trigger_source TEXT NOT NULL DEFAULT 'cron' CHECK (trigger_source IN ('cron', 'internal')),
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'success', 'partial', 'error')),
  months TEXT[] NOT NULL DEFAULT '{}',
  fetched_draws INTEGER NOT NULL DEFAULT 0,
  upserted INTEGER NOT NULL DEFAULT 0,
  unknown_draw_names TEXT[] NOT NULL DEFAULT '{}',
  missing JSONB NOT NULL DEFAULT '[]'::jsonb,
  cancelled_inferred INTEGER NOT NULL DEFAULT 0,
  autopsies_caught_up INTEGER NOT NULL DEFAULT 0,
  snapshots_cancelled INTEGER NOT NULL DEFAULT 0,
  http_errors JSONB NOT NULL DEFAULT '[]'::jsonb,
  error TEXT,
  duration_ms INTEGER
);

-- B. ANALYTIQUES
CREATE TABLE IF NOT EXISTS public.draw_analytics (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  draw_name TEXT NOT NULL,
  date DATE NOT NULL,
  spectral JSONB,
  fractal JSONB,
  volatility JSONB,
  audit JSONB,
  correlations JSONB,
  updated_at TIMESTAMPTZ DEFAULT now(),
  CONSTRAINT unique_analytics_draw_date UNIQUE (draw_name, date)
);

-- C. POIDS IA LEGACY (conservé pour compatibilité ascendante en lecture seule)
CREATE TABLE IF NOT EXISTS public.algo_weights (
  draw_name TEXT PRIMARY KEY,
  weights JSONB NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- D. UTILISATEURS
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

-- E. FEEDBACK RLHF
CREATE TABLE IF NOT EXISTS public.prediction_feedback (
  id UUID DEFAULT uuid_generate_v4() PRIMARY KEY,
  prediction_id TEXT NOT NULL,
  draw_name TEXT NOT NULL,
  rating TEXT NOT NULL,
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

-- G. LOGS APPRENTISSAGE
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

-- I. PREDICTION SNAPSHOTS (Forensic Freeze 90×K)
CREATE TABLE IF NOT EXISTS public.prediction_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  draw_name TEXT NOT NULL,
  target_date DATE,
  predicted_numbers INTEGER[] NOT NULL,
  decision_dna JSONB,
  shannon_entropy NUMERIC,
  hurst_exponent NUMERIC,
  fft_spectral_metrics JSONB,
  engine_hyperparameters JSONB,
  app_version TEXT DEFAULT 'v12.0',
  model_version TEXT DEFAULT 'v12.1-unified-cf',
  gene_keys TEXT[],
  ball_gene_matrix JSONB,
  ball_ensemble_scores DOUBLE PRECISION[],
  ball_calibrated_probs DOUBLE PRECISION[],
  pre_draw_hash TEXT,
  is_frozen BOOLEAN NOT NULL DEFAULT TRUE,
  frozen_at TIMESTAMPTZ DEFAULT NOW(),
  metrics_snapshot JSONB,
  status TEXT DEFAULT 'PENDING',
  actual_numbers INTEGER[],
  near_misses JSONB,
  autopsy_report JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- I2. POST MORTEM REVIEWS
CREATE TABLE IF NOT EXISTS public.post_mortem_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_id UUID NOT NULL REFERENCES public.prediction_snapshots(id) ON DELETE CASCADE,
  draw_result_id UUID REFERENCES public.draw_results(id) ON DELETE CASCADE,
  draw_result_version INTEGER NOT NULL DEFAULT 1,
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
  is_global_learning_applied BOOLEAN NOT NULL DEFAULT FALSE,
  gene_scores_source TEXT NOT NULL DEFAULT 'server_reconstructed',
  telemetry_gaps JSONB NOT NULL DEFAULT '[]'::jsonb,
  pre_draw_hash_verified BOOLEAN,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- J. FORENSIC REPORTS
CREATE TABLE IF NOT EXISTS public.forensic_reports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  prediction_id UUID,
  draw_result_id UUID REFERENCES public.draw_results(id) ON DELETE CASCADE,
  draw_result_version INTEGER NOT NULL DEFAULT 1,
  draw_name TEXT,
  draw_date TEXT,
  draw_date_iso DATE,
  model_version TEXT DEFAULT 'v12.1-unified-cf',
  report_data JSONB NOT NULL DEFAULT '{}'::jsonb,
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
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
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

-- L. DRAW REGIMES
CREATE TABLE IF NOT EXISTS public.draw_regimes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  draw_name TEXT NOT NULL,
  regime_type TEXT NOT NULL,
  confidence NUMERIC,
  metrics JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT unique_draw_regime UNIQUE (draw_name)
);

-- M. MODEL PERFORMANCE METRICS (Forensic Continuous Learning)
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

-- N. MODEL WEIGHTS CONFIG (Source Unique de Vérité des 25 gènes & calibration Platt)
CREATE TABLE IF NOT EXISTS public.model_weights_config (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  draw_name TEXT NOT NULL,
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
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT unique_model_weights_config_draw UNIQUE (draw_name)
);

-- O. GLOBAL DRAW LEARNING LEDGER & GLOBAL LEARNING DRAW LOG (Réconciliation bidirectionnelle)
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

CREATE TABLE IF NOT EXISTS public.global_learning_draw_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  draw_result_id UUID NOT NULL REFERENCES public.draw_results(id) ON DELETE CASCADE,
  draw_name TEXT NOT NULL,
  draw_date DATE NOT NULL,
  model_version TEXT NOT NULL,
  snapshot_id UUID REFERENCES public.prediction_snapshots(id) ON DELETE SET NULL,
  applied_weight_version BIGINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  CONSTRAINT unique_global_learning_per_draw_version UNIQUE (draw_result_id, model_version)
);

-- 4. INDEXES
CREATE INDEX IF NOT EXISTS idx_results_lookup ON public.draw_results(draw_name, date DESC);
CREATE INDEX IF NOT EXISTS idx_draw_results_date_desc ON public.draw_results(date DESC, draw_name);
CREATE INDEX IF NOT EXISTS idx_draw_results_updated_at ON public.draw_results(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_results_gagnants ON public.draw_results USING GIN(gagnants);
CREATE INDEX IF NOT EXISTS idx_draw_cancellations_date_desc ON public.draw_cancellations(date DESC);
CREATE INDEX IF NOT EXISTS sync_logs_started_at_idx ON public.sync_logs(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_analytics_lookup ON public.draw_analytics(draw_name, date DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_user ON public.transactions(user_id);
CREATE INDEX IF NOT EXISTS idx_predictions_user_draw ON public.predictions(user_id, draw_name);
CREATE INDEX IF NOT EXISTS idx_predictions_timestamp ON public.predictions(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_forensic_user_draw ON public.forensic_reports(user_id, draw_name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_forensic_reports_pred_result_version
  ON public.forensic_reports(prediction_id, draw_result_id, model_version)
  WHERE prediction_id IS NOT NULL AND draw_result_id IS NOT NULL AND model_version IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_learning_user_draw ON public.learning_sessions(user_id, draw_name);
CREATE INDEX IF NOT EXISTS idx_learning_logs_draw_created ON public.learning_logs(draw_name, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_snapshots_draw_created ON public.prediction_snapshots(draw_name, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_snapshots_draw_target_date ON public.prediction_snapshots(draw_name, target_date DESC);
CREATE INDEX IF NOT EXISTS idx_prediction_snapshots_target_date ON public.prediction_snapshots(target_date);
CREATE INDEX IF NOT EXISTS idx_prediction_snapshots_entropy_hurst ON public.prediction_snapshots(draw_name, shannon_entropy, hurst_exponent);
CREATE INDEX IF NOT EXISTS idx_snapshots_pre_draw_hash ON public.prediction_snapshots(pre_draw_hash) WHERE pre_draw_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_post_mortem_reviews_snapshot ON public.post_mortem_reviews(snapshot_id);
CREATE INDEX IF NOT EXISTS idx_post_mortem_reviews_draw_date ON public.post_mortem_reviews(draw_name, draw_date DESC);
CREATE INDEX IF NOT EXISTS idx_post_mortem_reviews_hits ON public.post_mortem_reviews(exact_hits);
CREATE INDEX IF NOT EXISTS idx_post_mortem_reviews_brier ON public.post_mortem_reviews(brier_score);
CREATE UNIQUE INDEX IF NOT EXISTS idx_post_mortem_unique_tuple
  ON public.post_mortem_reviews(snapshot_id, draw_result_id, model_version)
  WHERE draw_result_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_post_mortem_legacy_snapshot
  ON public.post_mortem_reviews(snapshot_id, model_version)
  WHERE draw_result_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_perf_metrics_snapshot_result_version
  ON public.model_performance_metrics(snapshot_id, draw_result_id, model_version)
  WHERE snapshot_id IS NOT NULL AND draw_result_id IS NOT NULL AND model_version IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_model_weights_config_draw_name ON public.model_weights_config(draw_name);
CREATE INDEX IF NOT EXISTS idx_feedback_draw ON public.prediction_feedback(draw_name);
CREATE INDEX IF NOT EXISTS idx_draw_regimes_lookup ON public.draw_regimes(draw_name);
CREATE INDEX IF NOT EXISTS idx_gene_autopsy_draw_date ON public.gene_autopsy_metrics(draw_name, draw_date DESC);
CREATE INDEX IF NOT EXISTS idx_gene_autopsy_gene_auc ON public.gene_autopsy_metrics(gene_key, roc_auc DESC);
CREATE INDEX IF NOT EXISTS idx_global_learning_draw_name_date ON public.global_learning_draw_log(draw_name, draw_date DESC);

-- 5. SÉCURITÉ (RLS)
ALTER TABLE public.draw_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.draw_cancellations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.draw_analytics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.algo_weights ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prediction_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.predictions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.prediction_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.post_mortem_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.forensic_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gene_autopsy_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.learning_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.draw_regimes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.model_performance_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.model_weights_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.global_draw_learning_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.global_learning_draw_log ENABLE ROW LEVEL SECURITY;

-- Policies Publiques (Idempotentes)
DROP POLICY IF EXISTS "Public Read Results" ON public.draw_results;
CREATE POLICY "Public Read Results" ON public.draw_results FOR SELECT USING (true);
DROP POLICY IF EXISTS draw_cancellations_read ON public.draw_cancellations;
CREATE POLICY draw_cancellations_read ON public.draw_cancellations FOR SELECT TO anon, authenticated USING (true);
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.draw_cancellations FROM anon, authenticated;
REVOKE ALL ON public.sync_logs FROM anon, authenticated;
DROP POLICY IF EXISTS "Public Read Analytics" ON public.draw_analytics;
CREATE POLICY "Public Read Analytics" ON public.draw_analytics FOR SELECT USING (true);
DROP POLICY IF EXISTS "Public Read Weights" ON public.algo_weights;
CREATE POLICY "Public Read Weights" ON public.algo_weights FOR SELECT USING (true);
DROP POLICY IF EXISTS "Public Read Logs" ON public.learning_logs;
CREATE POLICY "Public Read Logs" ON public.learning_logs FOR SELECT USING (true);
DROP POLICY IF EXISTS "Public Read Regimes" ON public.draw_regimes;
CREATE POLICY "Public Read Regimes" ON public.draw_regimes FOR SELECT USING (true);
DROP POLICY IF EXISTS "Public Read Performance Metrics" ON public.model_performance_metrics;
CREATE POLICY "Public Read Performance Metrics" ON public.model_performance_metrics FOR SELECT USING (true);
DROP POLICY IF EXISTS "Public Read Weights Config" ON public.model_weights_config;
CREATE POLICY "Public Read Weights Config" ON public.model_weights_config FOR SELECT USING (true);
DROP POLICY IF EXISTS "Public Read Learning Ledger" ON public.global_draw_learning_ledger;
CREATE POLICY "Public Read Learning Ledger" ON public.global_draw_learning_ledger FOR SELECT USING (true);
DROP POLICY IF EXISTS "Public Read Global Learning Log" ON public.global_learning_draw_log;
CREATE POLICY "Public Read Global Learning Log" ON public.global_learning_draw_log FOR SELECT USING (true);
DROP POLICY IF EXISTS "Public Read Feedback" ON public.prediction_feedback;
CREATE POLICY "Public Read Feedback" ON public.prediction_feedback FOR SELECT USING (true);

-- Policies Admin (app_metadata.role = 'admin')
DROP POLICY IF EXISTS "Admin Write Results" ON public.draw_results;
CREATE POLICY "Admin Write Results" ON public.draw_results FOR ALL TO authenticated
  USING (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
  WITH CHECK (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin');

DROP POLICY IF EXISTS "Admin Write Weights" ON public.algo_weights;
CREATE POLICY "Admin Write Weights" ON public.algo_weights FOR ALL TO authenticated
  USING (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
  WITH CHECK (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin');

DROP POLICY IF EXISTS "Admin Write Analytics" ON public.draw_analytics;
CREATE POLICY "Admin Write Analytics" ON public.draw_analytics FOR ALL TO authenticated
  USING (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
  WITH CHECK (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin');

DROP POLICY IF EXISTS "Admin Write Weights Config" ON public.model_weights_config;
CREATE POLICY "Admin Write Weights Config" ON public.model_weights_config FOR ALL TO authenticated
  USING (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
  WITH CHECK (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin');

DROP POLICY IF EXISTS "Admin Write Regimes" ON public.draw_regimes;
CREATE POLICY "Admin Write Regimes" ON public.draw_regimes FOR ALL TO authenticated
  USING (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
  WITH CHECK (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin');

-- Policies User (Idempotentes)
DROP POLICY IF EXISTS "User Manage Own Prefs" ON public.user_preferences;
CREATE POLICY "User Manage Own Prefs" ON public.user_preferences FOR ALL USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "User Insert Feedback" ON public.prediction_feedback;
CREATE POLICY "User Insert Feedback" ON public.prediction_feedback FOR INSERT WITH CHECK (auth.role() = 'authenticated');
DROP POLICY IF EXISTS "User View Own Tx" ON public.transactions;
CREATE POLICY "User View Own Tx" ON public.transactions FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS "User View Own Subscriptions" ON public.subscriptions;
CREATE POLICY "User View Own Subscriptions" ON public.subscriptions FOR SELECT USING (auth.uid() = user_id);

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

DROP POLICY IF EXISTS "Users can view reviews of their own snapshots" ON public.post_mortem_reviews;
CREATE POLICY "Users can view reviews of their own snapshots"
  ON public.post_mortem_reviews
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.prediction_snapshots s
      WHERE s.id = public.post_mortem_reviews.snapshot_id
      AND s.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "Users can insert reviews for their own snapshots" ON public.post_mortem_reviews;
CREATE POLICY "Users can insert reviews for their own snapshots"
  ON public.post_mortem_reviews
  FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.prediction_snapshots s
      WHERE s.id = public.post_mortem_reviews.snapshot_id
      AND s.user_id = auth.uid()
    )
  );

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

DROP POLICY IF EXISTS "Users read own or public gene autopsy metrics" ON public.gene_autopsy_metrics;
CREATE POLICY "Users read own or public gene autopsy metrics"
  ON public.gene_autopsy_metrics
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.prediction_snapshots s
      WHERE s.id = public.gene_autopsy_metrics.snapshot_id
        AND (s.user_id = auth.uid() OR s.user_id IS NULL)
    )
  );

-- Policies Service Role (Idempotentes)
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
DROP POLICY IF EXISTS "Service role full access on post_mortem_reviews" ON public.post_mortem_reviews;
CREATE POLICY "Service role full access on post_mortem_reviews" ON public.post_mortem_reviews FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Full Access Performance Metrics" ON public.model_performance_metrics;
CREATE POLICY "Service Full Access Performance Metrics" ON public.model_performance_metrics FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Full Access Weights Config" ON public.model_weights_config;
CREATE POLICY "Service Full Access Weights Config" ON public.model_weights_config FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Full Access Regimes" ON public.draw_regimes;
CREATE POLICY "Service Full Access Regimes" ON public.draw_regimes FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Full Access Learning Ledger" ON public.global_draw_learning_ledger;
CREATE POLICY "Service Full Access Learning Ledger" ON public.global_draw_learning_ledger FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Full Access Global Learning Log" ON public.global_learning_draw_log;
CREATE POLICY "Service Full Access Global Learning Log" ON public.global_learning_draw_log FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "Service Full Access Gene Autopsy Metrics" ON public.gene_autopsy_metrics;
CREATE POLICY "Service Full Access Gene Autopsy Metrics" ON public.gene_autopsy_metrics FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 6. REALTIME
DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.prediction_snapshots; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.draw_results; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.post_mortem_reviews; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.model_weights_config; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.draw_cancellations; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.gene_autopsy_metrics; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.draw_regimes; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 7. TRIGGERS, IMMUTABILITÉ & FONCTIONS
CREATE OR REPLACE FUNCTION public.enforce_snapshot_pre_draw_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.is_frozen IS TRUE OR OLD.pre_draw_hash IS NOT NULL THEN
    IF NEW.draw_name IS DISTINCT FROM OLD.draw_name
       OR NEW.target_date IS DISTINCT FROM OLD.target_date
       OR NEW.predicted_numbers IS DISTINCT FROM OLD.predicted_numbers
       OR NEW.decision_dna IS DISTINCT FROM OLD.decision_dna
       OR NEW.gene_keys IS DISTINCT FROM OLD.gene_keys
       OR NEW.ball_gene_matrix IS DISTINCT FROM OLD.ball_gene_matrix
       OR NEW.ball_ensemble_scores IS DISTINCT FROM OLD.ball_ensemble_scores
       OR NEW.ball_calibrated_probs IS DISTINCT FROM OLD.ball_calibrated_probs
       OR NEW.pre_draw_hash IS DISTINCT FROM OLD.pre_draw_hash
       OR NEW.frozen_at IS DISTINCT FROM OLD.frozen_at
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Violation immutabilité pré-tirage : les gènes, poids, boules et hash d''un snapshot scellé ne peuvent jamais être modifiés.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_snapshot_pre_draw_immutability ON public.prediction_snapshots;
CREATE TRIGGER trg_enforce_snapshot_pre_draw_immutability
  BEFORE UPDATE ON public.prediction_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.enforce_snapshot_pre_draw_immutability();

CREATE OR REPLACE TRIGGER handle_updated_at_draw_results BEFORE UPDATE ON public.draw_results FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
CREATE OR REPLACE TRIGGER handle_updated_at_draw_analytics BEFORE UPDATE ON public.draw_analytics FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
CREATE OR REPLACE TRIGGER handle_updated_at_user_prefs BEFORE UPDATE ON public.user_preferences FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
CREATE OR REPLACE TRIGGER handle_updated_at_algo_weights BEFORE UPDATE ON public.algo_weights FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
CREATE OR REPLACE TRIGGER handle_updated_at_transactions BEFORE UPDATE ON public.transactions FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
CREATE OR REPLACE TRIGGER handle_updated_at_subscriptions BEFORE UPDATE ON public.subscriptions FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
CREATE OR REPLACE TRIGGER handle_updated_at_prediction_snapshots BEFORE UPDATE ON public.prediction_snapshots FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
CREATE OR REPLACE TRIGGER handle_updated_at_model_weights_config BEFORE UPDATE ON public.model_weights_config FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
CREATE OR REPLACE TRIGGER handle_updated_at_gene_autopsy_metrics BEFORE UPDATE ON public.gene_autopsy_metrics FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
CREATE OR REPLACE TRIGGER handle_updated_at_draw_regimes BEFORE UPDATE ON public.draw_regimes FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);

-- RPC : Dernier résultat réel par tirage en une seule passe indexée
CREATE OR REPLACE FUNCTION public.get_draw_results_summary(
  p_draw_names TEXT[] DEFAULT NULL,
  p_days INTEGER DEFAULT 30
)
RETURNS TABLE (
  id UUID,
  draw_name TEXT,
  date DATE,
  gagnants INTEGER[],
  machine INTEGER[],
  version INTEGER,
  updated_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT DISTINCT ON (r.draw_name)
    r.id,
    r.draw_name,
    r.date,
    r.gagnants,
    r.machine,
    r.version,
    r.updated_at
  FROM public.draw_results r
  WHERE r.date >= (current_date - GREATEST(1, LEAST(COALESCE(p_days, 30), 365)))
    AND (p_draw_names IS NULL OR cardinality(p_draw_names) = 0 OR r.draw_name = ANY(p_draw_names))
  ORDER BY r.draw_name, r.date DESC;
$$;

GRANT EXECUTE ON FUNCTION public.get_draw_results_summary(TEXT[], INTEGER)
  TO anon, authenticated, service_role;

-- RPC : Consultation sécurisée (lecture seule) des dernières exécutions de sync_logs
CREATE OR REPLACE FUNCTION public.get_recent_sync_status(
  p_limit INTEGER DEFAULT 10
)
RETURNS TABLE (
  id BIGINT,
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  trigger_source TEXT,
  status TEXT,
  months TEXT[],
  fetched_draws INTEGER,
  upserted INTEGER,
  cancelled_inferred INTEGER,
  autopsies_caught_up INTEGER,
  snapshots_cancelled INTEGER,
  error TEXT,
  duration_ms INTEGER
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF to_regclass('public.sync_logs') IS NULL THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    s.id,
    s.started_at,
    s.finished_at,
    s.trigger_source,
    s.status,
    s.months,
    s.fetched_draws,
    s.upserted,
    s.cancelled_inferred,
    COALESCE(s.autopsies_caught_up, 0),
    COALESCE(s.snapshots_cancelled, 0),
    s.error,
    s.duration_ms
  FROM public.sync_logs s
  ORDER BY s.started_at DESC
  LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 10), 50));
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_recent_sync_status(INTEGER)
  TO anon, authenticated, service_role;

-- Fonction pour initialiser les préférences d'un nouvel utilisateur
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.user_preferences (user_id, settings)
  VALUES (NEW.id, '{"theme": "dark", "sound": true}'::jsonb)
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO public.subscriptions (user_id, status, plan, start_date, expires_at)
  VALUES (NEW.id, 'trial', 'premium', now(), now() + interval '30 days')
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE PROCEDURE public.handle_new_user();

-- Note : La RPC `apply_forensic_autopsy_atomic` (44 paramètres), `verify_cron_secret` (Vault)
-- et la planification `pg_cron` sont maintenues via `supabase/migrations/`.

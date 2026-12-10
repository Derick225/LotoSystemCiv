-- ==============================================================================
-- MIGRATION: FULL 90-BALL PRE-DRAW GENE MATRIX FREEZE, IMMUTABILITY & AUTOPSY FIX
-- Date: 2026-12-10
-- Version: v12.3-90ball-forensic-freeze
-- ==============================================================================
-- Corrige les failles identifiées lors de l'audit PRÉ-TIRAGE / POST-TIRAGE :
-- 1. Ajoute les colonnes de figement complet 90 boules × K gènes sur `prediction_snapshots`
--    (`gene_keys`, `ball_gene_matrix`, `ball_ensemble_scores`, `ball_calibrated_probs`,
--    `pre_draw_hash`, `is_frozen`, `frozen_at`, `model_version`).
-- 2. Verrouille l'immutabilité pré-tirage par trigger SQL (`enforce_snapshot_pre_draw_immutability`)
--    et retire la policy `UPDATE` client directe sur `prediction_snapshots`.
-- 3. Crée la table dédiée `gene_autopsy_metrics` (contraste Gagnantes vs Non-Gagnantes sur 90 boules :
--    Cohen's d, ROC-AUC, rang moyen, captures Top-18, dominance Z-score, attribution).
-- 4. Unifie `global_draw_learning_ledger` et `global_learning_draw_log` (migration bidirectionnelle).
-- 5. Ajoute `draw_result_version` pour gérer proprement les corrections tardives de tirages.
-- 6. Supprime TOUTES les surcharges antérieures de `apply_forensic_autopsy_atomic` (37/39/41 params)
--    et corrige le bug `predictions.timestamp` BIGINT (ms) <= DATE dans la RPC canonique.

-- 1. Extensions de figement pré-tirage sur `public.prediction_snapshots`
ALTER TABLE IF EXISTS public.prediction_snapshots
  ADD COLUMN IF NOT EXISTS gene_keys TEXT[],
  ADD COLUMN IF NOT EXISTS ball_gene_matrix JSONB,
  ADD COLUMN IF NOT EXISTS ball_ensemble_scores DOUBLE PRECISION[],
  ADD COLUMN IF NOT EXISTS ball_calibrated_probs DOUBLE PRECISION[],
  ADD COLUMN IF NOT EXISTS pre_draw_hash TEXT,
  ADD COLUMN IF NOT EXISTS is_frozen BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS frozen_at TIMESTAMPTZ DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS model_version TEXT DEFAULT 'v12.1-unified-cf';

CREATE INDEX IF NOT EXISTS idx_snapshots_pre_draw_hash
  ON public.prediction_snapshots (pre_draw_hash)
  WHERE pre_draw_hash IS NOT NULL;

-- 2. Versioning des tirages et traçabilité sur revues & rapports
ALTER TABLE IF EXISTS public.draw_results
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE IF EXISTS public.post_mortem_reviews
  ADD COLUMN IF NOT EXISTS is_global_learning_applied BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS gene_scores_source TEXT NOT NULL DEFAULT 'server_reconstructed',
  ADD COLUMN IF NOT EXISTS telemetry_gaps JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS pre_draw_hash_verified BOOLEAN,
  ADD COLUMN IF NOT EXISTS draw_result_version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE IF EXISTS public.forensic_reports
  ADD COLUMN IF NOT EXISTS draw_date_iso DATE,
  ADD COLUMN IF NOT EXISTS draw_result_version INTEGER NOT NULL DEFAULT 1;

-- 3. Immutabilité stricte du snapshot pré-tirage & durcissement RLS
DROP POLICY IF EXISTS "Users can update their own snapshots" ON public.prediction_snapshots;
DROP POLICY IF EXISTS "Service role can update snapshots" ON public.prediction_snapshots;
CREATE POLICY "Service role can update snapshots" ON public.prediction_snapshots
  FOR UPDATE TO service_role USING (true) WITH CHECK (true);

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

-- 4. Table d'autopsie par gène sur l'ensemble des 90 boules (5 gagnantes vs 85 non-gagnantes)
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

CREATE INDEX IF NOT EXISTS idx_gene_autopsy_draw_date
  ON public.gene_autopsy_metrics (draw_name, draw_date DESC);

CREATE INDEX IF NOT EXISTS idx_gene_autopsy_gene_auc
  ON public.gene_autopsy_metrics (gene_key, roc_auc DESC);

ALTER TABLE public.gene_autopsy_metrics ENABLE ROW LEVEL SECURITY;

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

DROP POLICY IF EXISTS "Service Full Access Gene Autopsy Metrics" ON public.gene_autopsy_metrics;
CREATE POLICY "Service Full Access Gene Autopsy Metrics"
  ON public.gene_autopsy_metrics
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 5. Réconciliation bidirectionnelle `global_draw_learning_ledger` <-> `global_learning_draw_log`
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

ALTER TABLE IF EXISTS public.global_draw_learning_ledger
  ADD COLUMN IF NOT EXISTS draw_date DATE,
  ADD COLUMN IF NOT EXISTS applied_weight_version BIGINT NOT NULL DEFAULT 1;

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

-- Harmoniser weight_version en BIGINT sur model_weights_config
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name = 'model_weights_config'
       AND column_name = 'weight_version'
       AND data_type = 'integer'
  ) THEN
    ALTER TABLE public.model_weights_config
      ALTER COLUMN weight_version TYPE BIGINT USING weight_version::BIGINT;
  END IF;
END $$;

ALTER TABLE IF EXISTS public.model_weights_config
  ADD COLUMN IF NOT EXISTS last_learned_draw_result_id UUID REFERENCES public.draw_results(id) ON DELETE SET NULL;

-- Backfill mutuel entre les deux tables ledger
INSERT INTO public.global_draw_learning_ledger (
  draw_name, draw_result_id, draw_date, model_version, snapshot_id, applied_weight_version, applied_at
)
SELECT
  l.draw_name, l.draw_result_id, l.draw_date, l.model_version, l.snapshot_id, l.applied_weight_version, COALESCE(l.created_at, NOW())
FROM public.global_learning_draw_log l
ON CONFLICT (draw_name, draw_result_id, model_version) DO NOTHING;

INSERT INTO public.global_learning_draw_log (
  draw_result_id, draw_name, draw_date, model_version, snapshot_id, applied_weight_version, created_at
)
SELECT
  g.draw_result_id,
  g.draw_name,
  COALESCE(g.draw_date, dr.date, CURRENT_DATE),
  g.model_version,
  g.snapshot_id,
  COALESCE(g.applied_weight_version, 1),
  COALESCE(g.applied_at, NOW())
FROM public.global_draw_learning_ledger g
LEFT JOIN public.draw_results dr ON dr.id = g.draw_result_id
ON CONFLICT (draw_result_id, model_version) DO NOTHING;

-- 6. Nettoyage complet de toutes les anciennes surcharges de `apply_forensic_autopsy_atomic`
DO $$
DECLARE
  fn_sig REGPROCEDURE;
BEGIN
  FOR fn_sig IN
    SELECT oid::regprocedure
      FROM pg_proc
     WHERE pronamespace = 'public'::regnamespace
       AND proname = 'apply_forensic_autopsy_atomic'
  LOOP
    EXECUTE 'DROP FUNCTION ' || fn_sig::TEXT;
  END LOOP;
END $$;

-- 7. Création de l'unique RPC canonique durcie
CREATE OR REPLACE FUNCTION public.apply_forensic_autopsy_atomic(
  p_snapshot_id UUID,
  p_draw_result_id UUID,
  p_model_version TEXT,
  p_user_id UUID,
  p_draw_name TEXT,
  p_draw_date DATE,
  p_exact_hits INTEGER,
  p_near_miss_count INTEGER,
  p_brier_score NUMERIC,
  p_log_loss NUMERIC,
  p_calibration_ece NUMERIC,
  p_brier_skill_uniform NUMERIC,
  p_brier_skill_historical NUMERIC,
  p_uniform_brier NUMERIC,
  p_uniform_log_loss NUMERIC,
  p_historical_brier NUMERIC,
  p_historical_log_loss NUMERIC,
  p_sliding_window_yield NUMERIC,
  p_prudence_mode BOOLEAN,
  p_delta_slope NUMERIC,
  p_delta_intercept NUMERIC,
  p_entropy_dampener NUMERIC,
  p_sample_size INTEGER,
  p_uncertainty_se NUMERIC,
  p_weight_deltas JSONB,
  p_counterfactual_analysis JSONB,
  p_learning_audit JSONB,
  p_ai_forensic_critique TEXT,
  p_ai_model_used TEXT,
  p_final_report JSONB,
  p_actual_numbers INTEGER[],
  p_near_misses_details JSONB,
  p_updated_weights JSONB,
  p_sigmoid_slope NUMERIC,
  p_sigmoid_intercept NUMERIC,
  p_boosting_multiplier NUMERIC,
  p_predicted_numbers INTEGER[],
  p_apply_global_learning BOOLEAN DEFAULT FALSE,
  p_expected_weight_version BIGINT DEFAULT NULL,
  p_gene_scores_source TEXT DEFAULT 'server_reconstructed',
  p_telemetry_gaps JSONB DEFAULT '[]'::jsonb,
  p_gene_autopsy_metrics JSONB DEFAULT '[]'::jsonb,
  p_pre_draw_hash_verified BOOLEAN DEFAULT NULL,
  p_draw_result_version INTEGER DEFAULT 1
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_existing_report JSONB;
  v_existing_review_version INTEGER;
  v_snap_draw_name TEXT;
  v_snap_target_date DATE;
  v_snap_created_at TIMESTAMPTZ;
  v_result_draw_name TEXT;
  v_result_date DATE;
  v_result_version INTEGER;
  v_effective_result_version INTEGER;
  v_autopsy_key TEXT;
  v_current_weight_version BIGINT;
  v_new_weight_version BIGINT;
  v_global_learning_executed BOOLEAN := FALSE;
BEGIN
  v_autopsy_key := p_snapshot_id::TEXT || ':' || p_draw_result_id::TEXT || ':' || p_model_version;

  -- Verrou pessimiste sur le snapshot pré-tirage
  SELECT autopsy_report, draw_name, target_date, created_at
    INTO v_existing_report, v_snap_draw_name, v_snap_target_date, v_snap_created_at
    FROM public.prediction_snapshots
   WHERE id = p_snapshot_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Snapshot % introuvable', p_snapshot_id;
  END IF;

  -- Contrôle strict snapshot <-> tirage réel
  SELECT draw_name, date, COALESCE(version, 1)
    INTO v_result_draw_name, v_result_date, v_result_version
    FROM public.draw_results
   WHERE id = p_draw_result_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Draw result % introuvable', p_draw_result_id;
  END IF;

  v_effective_result_version := GREATEST(COALESCE(p_draw_result_version, 1), COALESCE(v_result_version, 1));

  IF LOWER(TRIM(COALESCE(v_snap_draw_name, ''))) <> LOWER(TRIM(COALESCE(v_result_draw_name, ''))) THEN
    RAISE EXCEPTION 'Incohérence nom de tirage : snapshot(%) <> draw_result(%)', v_snap_draw_name, v_result_draw_name;
  END IF;

  IF v_snap_target_date IS NOT NULL AND v_snap_target_date <> v_result_date THEN
    RAISE EXCEPTION 'Incohérence date cible : snapshot(%) <> draw_result(%)', v_snap_target_date, v_result_date;
  END IF;

  IF v_snap_created_at IS NOT NULL AND v_snap_created_at > (v_result_date::TIMESTAMPTZ + INTERVAL '1 day') THEN
    RAISE EXCEPTION 'Violation causale : snapshot créé après le tirage (% > %)', v_snap_created_at, v_result_date;
  END IF;

  -- Idempotence stricte par (snapshot_id, draw_result_id, model_version) SAUF si nouvelle version du résultat officiel
  SELECT COALESCE(draw_result_version, 1)
    INTO v_existing_review_version
    FROM public.post_mortem_reviews
   WHERE snapshot_id = p_snapshot_id
     AND draw_result_id = p_draw_result_id
     AND model_version = p_model_version
   LIMIT 1;

  IF FOUND AND v_existing_review_version >= v_effective_result_version THEN
    RETURN jsonb_build_object(
      'applied', FALSE,
      'idempotent_hit', TRUE,
      'global_learning_applied', FALSE,
      'autopsy_key', v_autopsy_key,
      'draw_result_version', v_existing_review_version,
      'report', COALESCE(v_existing_report, p_final_report)
    );
  END IF;

  -- Apprentissage global strictement unique par (draw_result_id, model_version) (jamais doublé même sur correction tardive)
  IF p_apply_global_learning IS TRUE THEN
    IF NOT EXISTS (
      SELECT 1
        FROM public.global_learning_draw_log
       WHERE draw_result_id = p_draw_result_id
         AND model_version = p_model_version
    ) AND NOT EXISTS (
      SELECT 1
        FROM public.global_draw_learning_ledger
       WHERE draw_result_id = p_draw_result_id
         AND model_version = p_model_version
    ) THEN
      SELECT weight_version
        INTO v_current_weight_version
        FROM public.model_weights_config
       WHERE draw_name = p_draw_name
         FOR UPDATE;

      IF FOUND THEN
        IF p_expected_weight_version IS NOT NULL AND v_current_weight_version <> p_expected_weight_version THEN
          RAISE EXCEPTION 'Conflit optimiste weight_version sur % : attendu %, trouvé %',
            p_draw_name, p_expected_weight_version, v_current_weight_version;
        END IF;

        v_new_weight_version := v_current_weight_version + 1;

        UPDATE public.model_weights_config
           SET weights = p_updated_weights,
               sigmoid_slope = p_sigmoid_slope,
               sigmoid_intercept = p_sigmoid_intercept,
               boosting_multiplier = p_boosting_multiplier,
               prudence_mode_active = p_prudence_mode,
               model_version = p_model_version,
               last_autopsy_key = v_autopsy_key,
               last_draw_result_id = p_draw_result_id,
               last_draw_date = p_draw_date,
               last_learned_draw_result_id = p_draw_result_id,
               sample_size = p_sample_size,
               last_audit = p_learning_audit,
               weight_version = v_new_weight_version,
               updated_at = NOW()
         WHERE draw_name = p_draw_name;
      ELSE
        v_new_weight_version := 1;

        INSERT INTO public.model_weights_config (
          draw_name, weights, sigmoid_slope, sigmoid_intercept, boosting_multiplier,
          prudence_mode_active, model_version, last_autopsy_key, last_draw_result_id,
          last_draw_date, last_learned_draw_result_id, sample_size, last_audit,
          weight_version, updated_at
        ) VALUES (
          p_draw_name, p_updated_weights, p_sigmoid_slope, p_sigmoid_intercept, p_boosting_multiplier,
          p_prudence_mode, p_model_version, v_autopsy_key, p_draw_result_id,
          p_draw_date, p_draw_result_id, p_sample_size, p_learning_audit,
          v_new_weight_version, NOW()
        );
      END IF;

      INSERT INTO public.global_learning_draw_log (
        draw_result_id, draw_name, draw_date, model_version, snapshot_id, applied_weight_version
      ) VALUES (
        p_draw_result_id, p_draw_name, p_draw_date, p_model_version, p_snapshot_id, v_new_weight_version
      ) ON CONFLICT (draw_result_id, model_version) DO NOTHING;

      INSERT INTO public.global_draw_learning_ledger (
        draw_name, draw_result_id, draw_date, model_version, snapshot_id, applied_weight_version
      ) VALUES (
        p_draw_name, p_draw_result_id, p_draw_date, p_model_version, p_snapshot_id, v_new_weight_version
      ) ON CONFLICT (draw_name, draw_result_id, model_version) DO NOTHING;

      v_global_learning_executed := TRUE;
    END IF;
  END IF;

  -- Upsert revue post-mortem (permet ré-audit sur nouvelle draw_result_version sans doublon)
  IF v_existing_review_version IS NOT NULL THEN
    UPDATE public.post_mortem_reviews
       SET exact_hits = LEAST(5, GREATEST(0, p_exact_hits)),
           near_miss_count = p_near_miss_count,
           brier_score = p_brier_score,
           log_loss = p_log_loss,
           calibration_ece = p_calibration_ece,
           brier_skill_vs_uniform = p_brier_skill_uniform,
           brier_skill_vs_historical = p_brier_skill_historical,
           sliding_window_yield = p_sliding_window_yield,
           prudence_mode_triggered = p_prudence_mode,
           calibration_delta_slope = p_delta_slope,
           calibration_delta_intercept = p_delta_intercept,
           entropy_dampener_value = p_entropy_dampener,
           sample_size = p_sample_size,
           uncertainty_se = p_uncertainty_se,
           weight_deltas = p_weight_deltas,
           counterfactual_analysis = p_counterfactual_analysis,
           learning_audit = p_learning_audit,
           ai_forensic_critique = p_ai_forensic_critique,
           gene_scores_source = COALESCE(p_gene_scores_source, 'server_reconstructed'),
           telemetry_gaps = COALESCE(p_telemetry_gaps, '[]'::jsonb),
           pre_draw_hash_verified = p_pre_draw_hash_verified,
           draw_result_version = v_effective_result_version
     WHERE snapshot_id = p_snapshot_id
       AND draw_result_id = p_draw_result_id
       AND model_version = p_model_version;
  ELSE
    INSERT INTO public.post_mortem_reviews (
      snapshot_id, draw_result_id, model_version, draw_name, draw_date,
      exact_hits, near_miss_count, brier_score, log_loss, calibration_ece,
      brier_skill_vs_uniform, brier_skill_vs_historical, sliding_window_yield,
      prudence_mode_triggered, calibration_delta_slope, calibration_delta_intercept,
      entropy_dampener_value, sample_size, uncertainty_se, weight_deltas,
      counterfactual_analysis, learning_audit, ai_forensic_critique,
      is_global_learning_applied, gene_scores_source, telemetry_gaps,
      pre_draw_hash_verified, draw_result_version
    ) VALUES (
      p_snapshot_id, p_draw_result_id, p_model_version, p_draw_name, p_draw_date,
      LEAST(5, GREATEST(0, p_exact_hits)), p_near_miss_count, p_brier_score, p_log_loss, p_calibration_ece,
      p_brier_skill_uniform, p_brier_skill_historical, p_sliding_window_yield,
      p_prudence_mode, p_delta_slope, p_delta_intercept,
      p_entropy_dampener, p_sample_size, p_uncertainty_se, p_weight_deltas,
      p_counterfactual_analysis, p_learning_audit, p_ai_forensic_critique,
      v_global_learning_executed, COALESCE(p_gene_scores_source, 'server_reconstructed'),
      COALESCE(p_telemetry_gaps, '[]'::jsonb), p_pre_draw_hash_verified, v_effective_result_version
    ) ON CONFLICT DO NOTHING;
  END IF;

  INSERT INTO public.model_performance_metrics (
    snapshot_id, draw_result_id, draw_name, date, exact_matches,
    partial_matches_2_5, partial_matches_3_5, partial_matches_4_5,
    brier_score, log_loss, calibration_error,
    uniform_brier_baseline, uniform_log_loss_baseline,
    historical_brier_baseline, historical_log_loss_baseline,
    near_miss_count, sliding_window_yield, model_version,
    sample_size, uncertainty_se, learning_audit
  ) VALUES (
    p_snapshot_id, p_draw_result_id, p_draw_name, p_draw_date,
    LEAST(5, GREATEST(0, p_exact_hits)),
    p_exact_hits >= 2, p_exact_hits >= 3, p_exact_hits >= 4,
    p_brier_score, p_log_loss, p_calibration_ece,
    p_uniform_brier, p_uniform_log_loss,
    p_historical_brier, p_historical_log_loss,
    p_near_miss_count, p_sliding_window_yield, p_model_version,
    p_sample_size, p_uncertainty_se, p_learning_audit
  ) ON CONFLICT DO NOTHING;

  INSERT INTO public.forensic_reports (
    user_id, prediction_id, draw_name, draw_date, draw_date_iso,
    draw_result_id, draw_result_version, model_version, report_data, ai_model_used
  ) VALUES (
    p_user_id, p_snapshot_id, p_draw_name, p_draw_date::TEXT, p_draw_date,
    p_draw_result_id, v_effective_result_version, p_model_version, p_final_report, p_ai_model_used
  ) ON CONFLICT DO NOTHING;

  -- Persistance des métriques d'attribution par gène sur les 90 boules
  IF p_gene_autopsy_metrics IS NOT NULL AND jsonb_typeof(p_gene_autopsy_metrics) = 'array' THEN
    INSERT INTO public.gene_autopsy_metrics (
      snapshot_id, draw_result_id, draw_name, draw_date, draw_result_version,
      model_version, gene_key, active_weight, mean_winners, mean_non_winners,
      cohens_d, roc_auc, mean_winner_rank, top18_winner_hits,
      winner_dominance_count, attribution_score, verdict, data_source,
      pre_draw_hash_verified, updated_at
    )
    SELECT
      p_snapshot_id,
      p_draw_result_id,
      p_draw_name,
      p_draw_date,
      v_effective_result_version,
      p_model_version,
      COALESCE(elem->>'key', elem->>'gene_key'),
      COALESCE((elem->>'activeWeight')::NUMERIC, 0),
      COALESCE((elem->>'meanWinners')::NUMERIC, 0),
      COALESCE((elem->>'meanNonWinners')::NUMERIC, 0),
      COALESCE((elem->>'cohensD')::NUMERIC, 0),
      COALESCE((elem->>'rocAuc')::NUMERIC, 0.5),
      COALESCE((elem->>'meanWinnerRank')::NUMERIC, 45.5),
      COALESCE((elem->>'top18WinnerHits')::INTEGER, 0),
      COALESCE((elem->>'winnerDominanceCount')::INTEGER, 0),
      COALESCE((elem->>'attributionScore')::NUMERIC, 0),
      COALESCE(elem->>'verdict', 'NEUTRAL'),
      COALESCE(elem->>'dataSource', 'MISSING'),
      p_pre_draw_hash_verified,
      NOW()
    FROM jsonb_array_elements(p_gene_autopsy_metrics) AS elem
    WHERE COALESCE(elem->>'key', elem->>'gene_key') IS NOT NULL
    ON CONFLICT (snapshot_id, draw_result_id, model_version, gene_key)
    DO UPDATE SET
      draw_result_version = EXCLUDED.draw_result_version,
      active_weight = EXCLUDED.active_weight,
      mean_winners = EXCLUDED.mean_winners,
      mean_non_winners = EXCLUDED.mean_non_winners,
      cohens_d = EXCLUDED.cohens_d,
      roc_auc = EXCLUDED.roc_auc,
      mean_winner_rank = EXCLUDED.mean_winner_rank,
      top18_winner_hits = EXCLUDED.top18_winner_hits,
      winner_dominance_count = EXCLUDED.winner_dominance_count,
      attribution_score = EXCLUDED.attribution_score,
      verdict = EXCLUDED.verdict,
      data_source = EXCLUDED.data_source,
      pre_draw_hash_verified = EXCLUDED.pre_draw_hash_verified,
      updated_at = NOW();
  END IF;

  -- Scellement post-tirage (préserve tous les champs pré-tirage grâce au trigger d'immutabilité)
  UPDATE public.prediction_snapshots
     SET status = 'COMPLETED',
         actual_numbers = p_actual_numbers,
         near_misses = p_near_misses_details,
         autopsy_report = p_final_report,
         updated_at = NOW()
   WHERE id = p_snapshot_id;

  -- Correction du bug BIGINT ms (`predictions.timestamp` / 1000.0) <= p_draw_date
  IF p_user_id IS NOT NULL THEN
    UPDATE public.predictions
       SET draw_result_id = p_draw_result_id,
           feedback = jsonb_build_object(
             'matches', LEAST(5, GREATEST(0, p_exact_hits)),
             'nearMisses', p_near_miss_count,
             'autopsyId', p_snapshot_id,
             'drawDate', p_draw_date::TEXT,
             'drawResultVersion', v_effective_result_version,
             'modelVersion', p_model_version
           )
     WHERE id IN (
       SELECT id
         FROM public.predictions
        WHERE user_id = p_user_id
          AND draw_name = p_draw_name
          AND (draw_result_id IS NULL OR draw_result_id = p_draw_result_id)
          AND (to_timestamp(timestamp / 1000.0) AT TIME ZONE 'UTC')::DATE <= p_draw_date
          AND (prediction->'suggestedNumbers') = to_jsonb(p_predicted_numbers)
        ORDER BY timestamp DESC
        LIMIT 1
     );
  END IF;

  RETURN jsonb_build_object(
    'applied', TRUE,
    'idempotent_hit', FALSE,
    'global_learning_applied', v_global_learning_executed,
    'weight_version', v_new_weight_version,
    'draw_result_version', v_effective_result_version,
    'autopsy_key', v_autopsy_key,
    'report', p_final_report
  );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_forensic_autopsy_atomic(
  UUID, UUID, TEXT, UUID, TEXT, DATE, INTEGER, INTEGER, NUMERIC, NUMERIC,
  NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC,
  BOOLEAN, NUMERIC, NUMERIC, NUMERIC, INTEGER, NUMERIC, JSONB, JSONB, JSONB,
  TEXT, TEXT, JSONB, INTEGER[], JSONB, JSONB, NUMERIC, NUMERIC, NUMERIC, INTEGER[],
  BOOLEAN, BIGINT, TEXT, JSONB, JSONB, BOOLEAN, INTEGER
) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.apply_forensic_autopsy_atomic(
  UUID, UUID, TEXT, UUID, TEXT, DATE, INTEGER, INTEGER, NUMERIC, NUMERIC,
  NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC,
  BOOLEAN, NUMERIC, NUMERIC, NUMERIC, INTEGER, NUMERIC, JSONB, JSONB, JSONB,
  TEXT, TEXT, JSONB, INTEGER[], JSONB, JSONB, NUMERIC, NUMERIC, NUMERIC, INTEGER[],
  BOOLEAN, BIGINT, TEXT, JSONB, JSONB, BOOLEAN, INTEGER
) TO service_role;

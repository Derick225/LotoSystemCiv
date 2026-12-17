-- ==============================================================================
-- MIGRATION: REALTIME WEIGHTS/CANCELLATIONS & SCHEMA COHESION
-- Date: 2026-12-11
-- Version: v12.4-cohesion
-- ==============================================================================
-- 1. Active la publication Supabase Realtime sur `model_weights_config` et
--    `draw_cancellations` pour fermer la boucle de synchronisation client
--    (`useRealtimeSync.ts` -> `applyRemoteModelWeightsSnapshot` / `syncDrawCancellationsFromDb`).
-- 2. Garantit l'existence idempotente de `draw_regimes` et de ses politiques RLS.
-- 3. Ajoute les politiques RLS manquantes sur `global_learning_draw_log` et
--    harmonise les triggers `updated_at` (`model_weights_config`, `gene_autopsy_metrics`).

-- 1. Realtime pour poids et annulations de tirages
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.model_weights_config;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.draw_cancellations;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.gene_autopsy_metrics;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.draw_regimes;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

-- 2. Table `draw_regimes` (cohérence avec schema.sql et analytics)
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

CREATE INDEX IF NOT EXISTS idx_draw_regimes_lookup
  ON public.draw_regimes (draw_name);

ALTER TABLE public.draw_regimes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public Read Regimes" ON public.draw_regimes;
CREATE POLICY "Public Read Regimes"
  ON public.draw_regimes
  FOR SELECT USING (true);

DROP POLICY IF EXISTS "Admin Write Regimes" ON public.draw_regimes;
CREATE POLICY "Admin Write Regimes"
  ON public.draw_regimes
  FOR ALL TO authenticated
  USING (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin')
  WITH CHECK (((select auth.jwt()) -> 'app_metadata' ->> 'role') = 'admin');

DROP POLICY IF EXISTS "Service Full Access Regimes" ON public.draw_regimes;
CREATE POLICY "Service Full Access Regimes"
  ON public.draw_regimes
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 3. Politiques RLS manquantes sur `global_learning_draw_log`
ALTER TABLE IF EXISTS public.global_learning_draw_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public Read Global Learning Log" ON public.global_learning_draw_log;
CREATE POLICY "Public Read Global Learning Log"
  ON public.global_learning_draw_log
  FOR SELECT USING (true);

DROP POLICY IF EXISTS "Service Full Access Global Learning Log" ON public.global_learning_draw_log;
CREATE POLICY "Service Full Access Global Learning Log"
  ON public.global_learning_draw_log
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 4. Triggers updated_at sur les tables récentes (idempotents si moddatetime disponible)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'moddatetime') THEN
    DROP TRIGGER IF EXISTS handle_updated_at_model_weights_config ON public.model_weights_config;
    CREATE TRIGGER handle_updated_at_model_weights_config
      BEFORE UPDATE ON public.model_weights_config
      FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);

    DROP TRIGGER IF EXISTS handle_updated_at_gene_autopsy_metrics ON public.gene_autopsy_metrics;
    CREATE TRIGGER handle_updated_at_gene_autopsy_metrics
      BEFORE UPDATE ON public.gene_autopsy_metrics
      FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);

    DROP TRIGGER IF EXISTS handle_updated_at_draw_regimes ON public.draw_regimes;
    CREATE TRIGGER handle_updated_at_draw_regimes
      BEFORE UPDATE ON public.draw_regimes
      FOR EACH ROW EXECUTE PROCEDURE moddatetime(updated_at);
  END IF;
END
$$;
;

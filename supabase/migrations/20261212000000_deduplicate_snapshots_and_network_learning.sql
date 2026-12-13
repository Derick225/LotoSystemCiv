-- ==============================================================================
-- MIGRATION: DEDUPLICATE SNAPSHOTS & SUPPORT INTRA-NETWORK LEARNING INDEXES
-- Date: 2026-12-12
-- Version: v12.5-snapshot-dedupe
-- ==============================================================================
-- 1. Déduplique les snapshots redondants dans `public.prediction_snapshots` par
--    (COALESCE(user_id::text, ''), UPPER(TRIM(draw_name)), target_date),
--    en préservant systématiquement toute ligne référencée par `post_mortem_reviews`,
--    les lignes COMPLETED, puis les snapshots figés 90 boules les plus récents.
-- 2. Ajoute un trigger idempotent `deduplicate_pending_prediction_snapshot` qui remplace
--    proprement les anciens snapshots PENDING non audités du même couple
--    (user_id, UPPER(TRIM(draw_name)), target_date) sans bloquer `.upsert()`.
-- 3. Ajoute les index optimisés pour l'apprentissage intra-réseau sur
--    `post_mortem_reviews` et `prediction_snapshots`.

-- 1. Nettoyage sans perte des doublons historiques dans `prediction_snapshots`
WITH ranked_snapshots AS (
  SELECT
    s.id,
    ROW_NUMBER() OVER (
      PARTITION BY COALESCE(s.user_id::TEXT, ''), UPPER(TRIM(s.draw_name)), s.target_date
      ORDER BY
        EXISTS (
          SELECT 1 FROM public.post_mortem_reviews r WHERE r.snapshot_id = s.id
        ) DESC,
        (s.status = 'COMPLETED') DESC,
        (s.pre_draw_hash IS NOT NULL AND s.is_frozen IS TRUE) DESC,
        (s.ball_gene_matrix IS NOT NULL) DESC,
        s.created_at DESC NULLS LAST,
        s.id DESC
    ) AS rn
  FROM public.prediction_snapshots s
  WHERE s.target_date IS NOT NULL
)
DELETE FROM public.prediction_snapshots p
USING ranked_snapshots rs
WHERE p.id = rs.id
  AND rs.rn > 1
  AND NOT EXISTS (
    SELECT 1 FROM public.post_mortem_reviews r WHERE r.snapshot_id = p.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.forensic_reports fr WHERE fr.prediction_id = p.id
  );

-- 2. Trigger de déduplication des futurs PENDING redondants par (user_id, tirage, target_date)
CREATE OR REPLACE FUNCTION public.deduplicate_pending_prediction_snapshot()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'PENDING' AND NEW.user_id IS NOT NULL AND NEW.target_date IS NOT NULL THEN
    DELETE FROM public.prediction_snapshots s
    WHERE s.user_id = NEW.user_id
      AND UPPER(TRIM(s.draw_name)) = UPPER(TRIM(NEW.draw_name))
      AND s.target_date = NEW.target_date
      AND s.status = 'PENDING'
      AND s.id <> NEW.id
      AND NOT EXISTS (
        SELECT 1 FROM public.post_mortem_reviews r WHERE r.snapshot_id = s.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.forensic_reports fr WHERE fr.prediction_id = s.id
      );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_deduplicate_pending_prediction_snapshot ON public.prediction_snapshots;
CREATE TRIGGER trg_deduplicate_pending_prediction_snapshot
  BEFORE INSERT ON public.prediction_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.deduplicate_pending_prediction_snapshot();

-- 3. Index pour les requêtes de déduplication et d'apprentissage bayésien intra-réseau
CREATE INDEX IF NOT EXISTS idx_snapshots_user_draw_target_status
  ON public.prediction_snapshots (user_id, UPPER(TRIM(draw_name)), target_date, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_post_mortem_reviews_network_lookup
  ON public.post_mortem_reviews (draw_name, model_version, draw_date DESC);

-- Rollback: 20261207_edgefinder_v2_snapshots_rollback.sql
-- Purpose: Safely restores public.edge_finder_daily_snapshots to its exact pre-migration
--          state from public.edge_finder_daily_snapshots_backup_20261207 and removes v2 objects.

BEGIN;

DROP TRIGGER IF EXISTS trg_efds_enforce_immutability ON public.edge_finder_daily_snapshots;
DROP FUNCTION IF EXISTS public.enforce_edge_finder_snapshot_immutability();

DROP TABLE IF EXISTS public.edge_finder_data_quality_reports;
DROP TABLE IF EXISTS public.edge_finder_snapshot_audit_log;

DROP TABLE IF EXISTS public.edge_finder_daily_snapshots;
CREATE TABLE public.edge_finder_daily_snapshots AS
SELECT * FROM public.edge_finder_daily_snapshots_backup_20261207;

ALTER TABLE public.edge_finder_daily_snapshots
  ALTER COLUMN snapshot_date SET NOT NULL,
  ALTER COLUMN instrument SET NOT NULL,
  ALTER COLUMN captured_at SET NOT NULL,
  ALTER COLUMN asset_class SET NOT NULL,
  ALTER COLUMN close_price SET NOT NULL,
  ALTER COLUMN total_score SET NOT NULL,
  ALTER COLUMN scalp_score SET NOT NULL,
  ALTER COLUMN intraday_score SET NOT NULL,
  ALTER COLUMN swing_score SET NOT NULL,
  ALTER COLUMN aligned_3tf SET NOT NULL,
  ALTER COLUMN aligned_3tf SET DEFAULT 0,
  ALTER COLUMN aligned_count_3tf SET NOT NULL,
  ALTER COLUMN aligned_count_3tf SET DEFAULT 0,
  ALTER COLUMN mtf7_aligned SET NOT NULL,
  ALTER COLUMN mtf7_aligned SET DEFAULT 0;

ALTER TABLE public.edge_finder_daily_snapshots
  ADD CONSTRAINT edge_finder_daily_snapshots_pkey PRIMARY KEY (snapshot_date, instrument);

CREATE INDEX IF NOT EXISTS idx_efds_date
  ON public.edge_finder_daily_snapshots (snapshot_date DESC);

CREATE INDEX IF NOT EXISTS idx_efds_instrument_date
  ON public.edge_finder_daily_snapshots (instrument, snapshot_date DESC);

COMMIT;

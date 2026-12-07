-- Migration: 20261207_edgefinder_v2_snapshots.sql
-- Purpose: Upgrade EdgeFinder historical daily snapshot database to v2:
--   - Preserves Dec 4-7, 2026 rows tagged as v1_legacy (validation_eligible = 0)
--   - Enforces unique (snapshot_date, instrument, market_session) primary key
--   - Renames volatility_pct_30d -> volatility_percentile_30d
--   - Relaxes NOT NULL on score/price fields so missing data stays NULL (never 0)
--   - Adds exchange/session metadata, source tracking, staleness & data-quality columns
--   - Adds 1d, 3d, 5d, 10d trading-day forward returns (raw % + ATR-normalized + status + target date + verified close + lock timestamp)
--   - Creates edge_finder_snapshot_audit_log & edge_finder_data_quality_reports
--   - Installs database-level immutability trigger protecting original snapshots and locked forward returns
--
-- Pre-requisite backup (verified): public.edge_finder_daily_snapshots_backup_20261207

BEGIN;

-- 1. Rename volatility_pct_30d -> volatility_percentile_30d safely
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'edge_finder_daily_snapshots'
      AND column_name = 'volatility_pct_30d'
  ) AND NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'edge_finder_daily_snapshots'
      AND column_name = 'volatility_percentile_30d'
  ) THEN
    ALTER TABLE public.edge_finder_daily_snapshots
      RENAME COLUMN volatility_pct_30d TO volatility_percentile_30d;
  END IF;
END $$;

-- 2. Allow NULL on market/scoring columns so missing data is never substituted with 0
ALTER TABLE public.edge_finder_daily_snapshots
  ALTER COLUMN close_price DROP NOT NULL,
  ALTER COLUMN total_score DROP NOT NULL,
  ALTER COLUMN scalp_score DROP NOT NULL,
  ALTER COLUMN intraday_score DROP NOT NULL,
  ALTER COLUMN swing_score DROP NOT NULL,
  ALTER COLUMN aligned_3tf DROP NOT NULL,
  ALTER COLUMN aligned_3tf DROP DEFAULT,
  ALTER COLUMN aligned_count_3tf DROP NOT NULL,
  ALTER COLUMN aligned_count_3tf DROP DEFAULT,
  ALTER COLUMN mtf7_aligned DROP NOT NULL,
  ALTER COLUMN mtf7_aligned DROP DEFAULT;

-- 3. Add market_session + v2 identity, source tracking, data-quality & forward return columns
ALTER TABLE public.edge_finder_daily_snapshots
  ADD COLUMN IF NOT EXISTS market_session TEXT NOT NULL DEFAULT 'LEGACY_UTC',
  ADD COLUMN IF NOT EXISTS display_name TEXT,
  ADD COLUMN IF NOT EXISTS exchange_code TEXT,
  ADD COLUMN IF NOT EXISTS session_close_utc TEXT,
  ADD COLUMN IF NOT EXISTS candle_timestamp TEXT,
  ADD COLUMN IF NOT EXISTS schema_version TEXT NOT NULL DEFAULT 'v2',
  ADD COLUMN IF NOT EXISTS validation_eligible INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS market_status TEXT NOT NULL DEFAULT 'completed_session',
  ADD COLUMN IF NOT EXISTS data_quality_status TEXT NOT NULL DEFAULT 'valid',
  ADD COLUMN IF NOT EXISTS data_quality_flags TEXT NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS price_source TEXT,
  ADD COLUMN IF NOT EXISTS price_provider TEXT,
  ADD COLUMN IF NOT EXISTS price_retrieved_at TEXT,
  ADD COLUMN IF NOT EXISTS is_stale_price INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS intraday_source TEXT,
  ADD COLUMN IF NOT EXISTS cot_source TEXT,
  ADD COLUMN IF NOT EXISTS macro_source TEXT,
  ADD COLUMN IF NOT EXISTS seasonality_source TEXT,
  ADD COLUMN IF NOT EXISTS fwd_10d_atr DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS fwd_1d_pct DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS fwd_3d_pct DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS fwd_5d_pct DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS fwd_10d_pct DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS fwd_1d_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS fwd_3d_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS fwd_5d_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS fwd_10d_status TEXT NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS fwd_1d_target_date TEXT,
  ADD COLUMN IF NOT EXISTS fwd_3d_target_date TEXT,
  ADD COLUMN IF NOT EXISTS fwd_5d_target_date TEXT,
  ADD COLUMN IF NOT EXISTS fwd_10d_target_date TEXT,
  ADD COLUMN IF NOT EXISTS fwd_1d_close_price DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS fwd_3d_close_price DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS fwd_5d_close_price DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS fwd_10d_close_price DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS fwd_1d_locked_at TEXT,
  ADD COLUMN IF NOT EXISTS fwd_3d_locked_at TEXT,
  ADD COLUMN IF NOT EXISTS fwd_5d_locked_at TEXT,
  ADD COLUMN IF NOT EXISTS fwd_10d_locked_at TEXT;

-- 4. Tag existing Dec 4-7, 2026 legacy records without altering any of their original observations
UPDATE public.edge_finder_daily_snapshots
SET
  schema_version = 'v1_legacy',
  validation_eligible = 0,
  market_status = 'legacy',
  data_quality_status = 'legacy',
  data_quality_flags = '["LEGACY_V1_CALENDAR_DAY_SNAPSHOT"]',
  fwd_1d_status = 'legacy',
  fwd_3d_status = 'legacy',
  fwd_5d_status = 'legacy',
  fwd_10d_status = 'legacy'
WHERE market_session = 'LEGACY_UTC';

-- 5. Upgrade primary key to (snapshot_date, instrument, market_session)
DO $$
DECLARE
  pk_def TEXT;
BEGIN
  SELECT pg_get_constraintdef(oid)
  INTO pk_def
  FROM pg_constraint
  WHERE conrelid = 'public.edge_finder_daily_snapshots'::regclass
    AND contype = 'p';

  IF pk_def IS DISTINCT FROM 'PRIMARY KEY (snapshot_date, instrument, market_session)' THEN
    ALTER TABLE public.edge_finder_daily_snapshots
      DROP CONSTRAINT IF EXISTS edge_finder_daily_snapshots_pkey;
    ALTER TABLE public.edge_finder_daily_snapshots
      ADD CONSTRAINT edge_finder_daily_snapshots_pkey
      PRIMARY KEY (snapshot_date, instrument, market_session);
  END IF;
END $$;

-- 6. Audit trail table for any subsequent corrections to snapshots or locked forward returns
CREATE TABLE IF NOT EXISTS public.edge_finder_snapshot_audit_log (
  id TEXT PRIMARY KEY,
  snapshot_date TEXT NOT NULL,
  instrument TEXT NOT NULL,
  market_session TEXT NOT NULL,
  field_name TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  change_type TEXT NOT NULL,
  reason TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 7. Daily data-quality validation reports table
CREATE TABLE IF NOT EXISTS public.edge_finder_data_quality_reports (
  id TEXT PRIMARY KEY,
  report_date TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  total_monitored INTEGER NOT NULL,
  total_recorded INTEGER NOT NULL,
  valid_count INTEGER NOT NULL,
  missing_instruments_count INTEGER NOT NULL,
  missing_fields_count INTEGER NOT NULL,
  duplicate_records_count INTEGER NOT NULL,
  stale_prices_count INTEGER NOT NULL,
  missing_forward_count INTEGER NOT NULL,
  failed_calculations_count INTEGER NOT NULL,
  validation_ready INTEGER NOT NULL DEFAULT 0,
  last_successful_update TEXT,
  report_json TEXT NOT NULL
);

-- 8. Indexes for fast historical analytics, pending forward resolution, and audit lookup
CREATE INDEX IF NOT EXISTS idx_efds_date_session
  ON public.edge_finder_daily_snapshots (snapshot_date DESC, market_session);

CREATE INDEX IF NOT EXISTS idx_efds_validation_eligible
  ON public.edge_finder_daily_snapshots (schema_version, validation_eligible, snapshot_date DESC);

CREATE INDEX IF NOT EXISTS idx_efds_pending_fwd
  ON public.edge_finder_daily_snapshots (snapshot_date)
  WHERE schema_version = 'v2'
    AND (
      fwd_1d_status = 'pending'
      OR fwd_3d_status = 'pending'
      OR fwd_5d_status = 'pending'
      OR fwd_10d_status = 'pending'
    );

CREATE INDEX IF NOT EXISTS idx_efsal_target
  ON public.edge_finder_snapshot_audit_log (snapshot_date, instrument, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_efdqr_date
  ON public.edge_finder_data_quality_reports (report_date DESC, generated_at DESC);

-- 9. Database-level immutability trigger on edge_finder_daily_snapshots
CREATE OR REPLACE FUNCTION public.enforce_edge_finder_snapshot_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  -- Audited correction escape hatch (must only be enabled inside audited transaction)
  IF current_setting('manna.allow_audited_correction', true) = 'on' THEN
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'edge_finder_daily_snapshots rows are immutable and cannot be deleted without an audited correction.';
  END IF;

  -- Block any mutation to original captured snapshot data
  IF NEW.snapshot_date IS DISTINCT FROM OLD.snapshot_date
     OR NEW.instrument IS DISTINCT FROM OLD.instrument
     OR NEW.market_session IS DISTINCT FROM OLD.market_session
     OR NEW.captured_at IS DISTINCT FROM OLD.captured_at
     OR NEW.display_name IS DISTINCT FROM OLD.display_name
     OR NEW.asset_class IS DISTINCT FROM OLD.asset_class
     OR NEW.category IS DISTINCT FROM OLD.category
     OR NEW.exchange_code IS DISTINCT FROM OLD.exchange_code
     OR NEW.session_close_utc IS DISTINCT FROM OLD.session_close_utc
     OR NEW.candle_timestamp IS DISTINCT FROM OLD.candle_timestamp
     OR NEW.close_price IS DISTINCT FROM OLD.close_price
     OR NEW.atr14 IS DISTINCT FROM OLD.atr14
     OR NEW.atr_pct IS DISTINCT FROM OLD.atr_pct
     OR NEW.day_range_pct_of_atr IS DISTINCT FROM OLD.day_range_pct_of_atr
     OR NEW.volatility_percentile_30d IS DISTINCT FROM OLD.volatility_percentile_30d
     OR NEW.total_score IS DISTINCT FROM OLD.total_score
     OR NEW.scalp_score IS DISTINCT FROM OLD.scalp_score
     OR NEW.intraday_score IS DISTINCT FROM OLD.intraday_score
     OR NEW.swing_score IS DISTINCT FROM OLD.swing_score
     OR NEW.aligned_3tf IS DISTINCT FROM OLD.aligned_3tf
     OR NEW.aligned_count_3tf IS DISTINCT FROM OLD.aligned_count_3tf
     OR NEW.mtf7_aligned IS DISTINCT FROM OLD.mtf7_aligned
     OR NEW.cot_score IS DISTINCT FROM OLD.cot_score
     OR NEW.cot_long_pct IS DISTINCT FROM OLD.cot_long_pct
     OR NEW.cot_idx52w IS DISTINCT FROM OLD.cot_idx52w
     OR NEW.cot_zscore52w IS DISTINCT FROM OLD.cot_zscore52w
     OR NEW.cot_report_date IS DISTINCT FROM OLD.cot_report_date
     OR NEW.retail_score IS DISTINCT FROM OLD.retail_score
     OR NEW.retail_long_pct IS DISTINCT FROM OLD.retail_long_pct
     OR NEW.trend_score IS DISTINCT FROM OLD.trend_score
     OR NEW.fundamental_score IS DISTINCT FROM OLD.fundamental_score
     OR NEW.seasonality_score IS DISTINCT FROM OLD.seasonality_score
     OR NEW.manna_flow_score IS DISTINCT FROM OLD.manna_flow_score
     OR NEW.schema_version IS DISTINCT FROM OLD.schema_version
     OR NEW.validation_eligible IS DISTINCT FROM OLD.validation_eligible
     OR NEW.market_status IS DISTINCT FROM OLD.market_status
     OR NEW.data_quality_status IS DISTINCT FROM OLD.data_quality_status
     OR NEW.data_quality_flags IS DISTINCT FROM OLD.data_quality_flags
     OR NEW.price_source IS DISTINCT FROM OLD.price_source
     OR NEW.price_provider IS DISTINCT FROM OLD.price_provider
     OR NEW.price_retrieved_at IS DISTINCT FROM OLD.price_retrieved_at
     OR NEW.is_stale_price IS DISTINCT FROM OLD.is_stale_price
     OR NEW.intraday_source IS DISTINCT FROM OLD.intraday_source
     OR NEW.cot_source IS DISTINCT FROM OLD.cot_source
     OR NEW.macro_source IS DISTINCT FROM OLD.macro_source
     OR NEW.seasonality_source IS DISTINCT FROM OLD.seasonality_source
  THEN
    RAISE EXCEPTION 'Original snapshot values in edge_finder_daily_snapshots are immutable (use audited correction procedure).';
  END IF;

  -- Legacy rows cannot have forward returns mutated at all
  IF OLD.schema_version = 'v1_legacy' THEN
    RAISE EXCEPTION 'v1_legacy snapshot rows are frozen and cannot be modified.';
  END IF;

  -- Once a forward horizon is locked, block further mutation to that horizon
  IF OLD.fwd_1d_locked_at IS NOT NULL AND (
    NEW.fwd_1d_atr IS DISTINCT FROM OLD.fwd_1d_atr
    OR NEW.fwd_1d_pct IS DISTINCT FROM OLD.fwd_1d_pct
    OR NEW.fwd_1d_status IS DISTINCT FROM OLD.fwd_1d_status
    OR NEW.fwd_1d_target_date IS DISTINCT FROM OLD.fwd_1d_target_date
    OR NEW.fwd_1d_close_price IS DISTINCT FROM OLD.fwd_1d_close_price
    OR NEW.fwd_1d_locked_at IS DISTINCT FROM OLD.fwd_1d_locked_at
  ) THEN
    RAISE EXCEPTION 'fwd_1d observation is locked and immutable (use audited correction procedure).';
  END IF;

  IF OLD.fwd_3d_locked_at IS NOT NULL AND (
    NEW.fwd_3d_atr IS DISTINCT FROM OLD.fwd_3d_atr
    OR NEW.fwd_3d_pct IS DISTINCT FROM OLD.fwd_3d_pct
    OR NEW.fwd_3d_status IS DISTINCT FROM OLD.fwd_3d_status
    OR NEW.fwd_3d_target_date IS DISTINCT FROM OLD.fwd_3d_target_date
    OR NEW.fwd_3d_close_price IS DISTINCT FROM OLD.fwd_3d_close_price
    OR NEW.fwd_3d_locked_at IS DISTINCT FROM OLD.fwd_3d_locked_at
  ) THEN
    RAISE EXCEPTION 'fwd_3d observation is locked and immutable (use audited correction procedure).';
  END IF;

  IF OLD.fwd_5d_locked_at IS NOT NULL AND (
    NEW.fwd_5d_atr IS DISTINCT FROM OLD.fwd_5d_atr
    OR NEW.fwd_5d_pct IS DISTINCT FROM OLD.fwd_5d_pct
    OR NEW.fwd_5d_status IS DISTINCT FROM OLD.fwd_5d_status
    OR NEW.fwd_5d_target_date IS DISTINCT FROM OLD.fwd_5d_target_date
    OR NEW.fwd_5d_close_price IS DISTINCT FROM OLD.fwd_5d_close_price
    OR NEW.fwd_5d_locked_at IS DISTINCT FROM OLD.fwd_5d_locked_at
  ) THEN
    RAISE EXCEPTION 'fwd_5d observation is locked and immutable (use audited correction procedure).';
  END IF;

  IF OLD.fwd_10d_locked_at IS NOT NULL AND (
    NEW.fwd_10d_atr IS DISTINCT FROM OLD.fwd_10d_atr
    OR NEW.fwd_10d_pct IS DISTINCT FROM OLD.fwd_10d_pct
    OR NEW.fwd_10d_status IS DISTINCT FROM OLD.fwd_10d_status
    OR NEW.fwd_10d_target_date IS DISTINCT FROM OLD.fwd_10d_target_date
    OR NEW.fwd_10d_close_price IS DISTINCT FROM OLD.fwd_10d_close_price
    OR NEW.fwd_10d_locked_at IS DISTINCT FROM OLD.fwd_10d_locked_at
  ) THEN
    RAISE EXCEPTION 'fwd_10d observation is locked and immutable (use audited correction procedure).';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_efds_enforce_immutability ON public.edge_finder_daily_snapshots;
CREATE TRIGGER trg_efds_enforce_immutability
  BEFORE UPDATE OR DELETE ON public.edge_finder_daily_snapshots
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_edge_finder_snapshot_immutability();

COMMIT;

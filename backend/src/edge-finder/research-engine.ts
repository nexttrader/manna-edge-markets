import crypto from 'crypto';
import type { Response } from 'express';
import { getPgPool, getSqliteDb, isPg, queryDb } from '../db/database';
import type { Candle } from '../discovery/types';
import {
  AssetEdgeScorecard,
  buildEdgeFinderSnapshot,
  EDGE_FINDER_ASSETS,
  EdgeFinderAssetDataProvenance,
  getCachedEdgeFinderScorecardSync,
  getEdgeFinderAssetDataProvenanceSync,
  resolveEdgeFinderInstrument
} from './edge-finder-service';
import {
  addTradingDays,
  extractCompletedDailyCandle,
  getExchangeDayStatus,
  getInstrumentSessionSpec,
  getMostRecentCompletedTradingDate,
  getSessionCloseUtc,
  InstrumentSessionSpec,
  isSessionCompleted
} from './market-calendars';
import { computeSignalCardConfluence, studentTTwoSidedPValue } from './confluence-analytics';
import { computeBlendedRealizedR } from '../analytics/r-accounting';

// ── Types ─────────────────────────────────────────────────────────────────────

export interface SignalCreationVectorInput {
  setupId: string;
  sourceTable: 'edge_setups' | 'forex_edge_setups' | 'mtf_style_setups';
  instrument: string;
  market: string;
  tradingStyle: 'INTRADAY' | 'SCALP' | 'SWING';
  strategyId?: string | null;
  bias: string;
  killzoneOrigin?: string | null;
  createdAt?: string | null;
  deliveredAt?: string | null;
  convictionScore?: number | null;
  liquidityScore?: number | null;
  rMultiple1?: number | null;
  rMultiple2?: number | null;
  metadata?: string | Record<string, any> | null;
  scorecard?: AssetEdgeScorecard | null;
}

export interface SignalExitVectorInput {
  setupId: string;
  instrument?: string | null;
  bias?: string | null;
  exitState: 'resolved' | 'runner' | 'invalidated' | 'superseded' | 'expired';
  exitReason?: string | null;
  exitAt?: string | null;
  entryTriggeredAt?: string | null;
  realizedR?: number | null;
  rMultiple1?: number | null;
  rMultiple2?: number | null;
  wasRunner?: boolean | number | null;
  mae?: number | null;
  mfe?: number | null;
  barsHeld?: number | null;
  durationMin?: number | null;
  scorecard?: AssetEdgeScorecard | null;
}

export interface SelfHealingAlert {
  id: string;
  severity: 'HIGH' | 'MEDIUM' | 'INFO';
  scope: string;
  metric: string;
  sampleSize: number;
  pValue: number | null;
  message: string;
  suggestedLever: string;
}

export interface FeatureCorrelationStat {
  feature: string;
  n: number;
  pearsonR: number | null;
  pValue: number | null;
}

export interface ResearchRollupSummary {
  id: string;
  periodType: 'daily' | 'weekly' | 'monthly';
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  totalSignals: number;
  resolvedSignals: number;
  expiredOrInvalidatedSignals: number;
  winRatePct: number;
  expectancyR: number;
  totalRealizedR: number;
  biasFlippedLossRatePct: number | null;
  biasFlippedWinRatePct: number | null;
  featureCorrelations: FeatureCorrelationStat[];
  segmentBreakdown: Array<{
    market: string;
    tradingStyle: string;
    category: string;
    n: number;
    wins: number;
    winRatePct: number;
    expectancyR: number;
    totalR: number;
  }>;
  alerts: SelfHealingAlert[];
}

export interface CaptureDailySnapshotOptions {
  /** Optional explicit session date (YYYY-MM-DD). If omitted, captures each asset's most recent completed exchange session as of `now`. */
  snapshotDate?: string;
  /** Reference clock (defaults to current UTC time). */
  now?: Date;
  /** Optional scorecards list (skips live snapshot build when supplied). */
  scorecards?: AssetEdgeScorecard[];
  /** Optional map of completed daily candles per instrument (for deterministic testing / verification). */
  dailyCandlesByInstrument?: Record<string, Candle[]>;
  /** Optional provenance override per instrument. */
  provenanceByInstrument?: Record<string, Partial<EdgeFinderAssetDataProvenance>>;
  /** Optional subset of asset classes to capture; defaults to all 3 (56 monitored instruments). */
  assetClasses?: Array<'forex' | 'futures' | 'crypto'>;
  /** Optional subset of specific instruments (for isolated unit tests). */
  instruments?: string[];
  /** Whether to run trading-day forward return resolution right after capture (default: true). */
  resolveForwardReturns?: boolean;
}

export interface CaptureDailySnapshotResult {
  snapshotDate: string;
  capturedAt: string;
  assetsMonitored: number;
  assetsCaptured: number;
  assetsAlreadyImmutable: number;
  assetsUnavailableRecorded: number;
  assetsClosedSkipped: number;
  assetsNotClosedYet: number;
  forwardBackfilled: number;
  closedAssets: Array<{ instrument: string; reason: string; holidayName?: string }>;
  pendingCloseAssets: Array<{ instrument: string; sessionCloseUtc: string | null }>;
}

export interface ForwardResolutionResult {
  rowsScanned: number;
  horizonsVerified: number;
  horizonsMarkedUnavailable: number;
  horizonsStillPending: number;
}

export interface AuditedCorrectionInput {
  snapshotDate: string;
  instrument: string;
  marketSession: string;
  updates: Record<string, string | number | null>;
  changeType: 'correction' | 'forward_recalculation' | 'quality_reclassification';
  reason: string;
  actor: string;
}

export interface DailyDataQualityReport {
  id: string;
  reportDate: string;
  generatedAt: string;
  totalMonitored: number;
  expectedOpenCount: number;
  expectedClosedCount: number;
  pendingSessionCloseCount: number;
  totalRecorded: number;
  validCount: number;
  partialCount: number;
  stalePricesCount: number;
  unavailableCount: number;
  missingInstrumentsCount: number;
  missingFieldsCount: number;
  duplicateRecordsCount: number;
  missingForwardCount: number;
  failedCalculationsCount: number;
  validationReady: boolean;
  lastSuccessfulUpdate: string | null;
  missingInstruments: string[];
  closedMarketInstruments: Array<{ instrument: string; assetClass: string; reason: string; holidayName?: string }>;
  pendingCloseInstruments: Array<{ instrument: string; sessionCloseUtc: string | null }>;
  missingDataFields: Array<{ instrument: string; missingFields: string[] }>;
  duplicateRecords: Array<{ snapshotDate: string; instrument: string; count: number }>;
  stalePrices: Array<{ instrument: string; priceSource: string | null; flags: string[] }>;
  missingForwardObservations: Array<{
    snapshotDate: string;
    instrument: string;
    horizon: '1d' | '3d' | '5d' | '10d';
    targetDate: string;
    status: string;
  }>;
  failedCalculations: Array<{ instrument: string; status: string; flags: string[] }>;
  discrepancies: string[];
  scoringNote: string;
}

export const FORWARD_HORIZONS = [
  { key: '1d' as const, days: 1 },
  { key: '3d' as const, days: 3 },
  { key: '5d' as const, days: 5 },
  { key: '10d' as const, days: 10 }
] as const;

export const SCORING_IDENTITY_DOCUMENTATION =
  'total_score and swing_score are intentionally identical under the current EdgeFinder scoring methodology (total_score is passed directly as the Swing profile score; Scalp and Intraday are calculated independently).';

// ── Schema Management (SQLite + PostgreSQL compatible) ────────────────────────

let researchTablesEnsured = false;

export async function ensureResearchEngineTables(): Promise<void> {
  if (researchTablesEnsured) return;

  await queryDb(`
    CREATE TABLE IF NOT EXISTS signal_research_vectors (
      setup_id TEXT PRIMARY KEY,
      source_table TEXT NOT NULL,
      instrument TEXT NOT NULL,
      resolved_instrument TEXT NOT NULL,
      market TEXT NOT NULL,
      trading_style TEXT NOT NULL,
      strategy_id TEXT,
      bias TEXT NOT NULL,
      killzone_origin TEXT,
      created_at TEXT NOT NULL,
      delivered_at TEXT,
      entry_triggered_at TEXT,
      exit_at TEXT,
      exit_state TEXT,
      exit_reason TEXT,
      conviction_score REAL,
      liquidity_score REAL,
      atr14 REAL,
      curve_location TEXT,
      formation TEXT,
      trend_ltf TEXT,
      entry_matrix_rank INTEGER,
      entry_priority_score REAL,
      r_multiple_1 REAL,
      r_multiple_2 REAL,
      c_category TEXT,
      c_total REAL,
      c_scalp REAL,
      c_intraday REAL,
      c_swing REAL,
      c_cot REAL,
      c_cot_idx52w REAL,
      c_cot_zscore52w REAL,
      c_retail REAL,
      c_retail_long_pct REAL,
      c_trend REAL,
      c_fundamental REAL,
      c_seasonality REAL,
      c_manna_flow REAL,
      c_adr_pct REAL,
      c_mtf7_aligned INTEGER,
      c_aligned_3tf INTEGER,
      realized_r REAL,
      mae REAL,
      mfe REAL,
      bars_held INTEGER,
      duration_min REAL,
      was_runner INTEGER DEFAULT 0,
      x_category TEXT,
      x_total REAL,
      x_scalp REAL,
      x_intraday REAL,
      x_swing REAL,
      x_cot REAL,
      x_retail REAL,
      x_trend REAL,
      x_fundamental REAL,
      x_adr_pct REAL,
      x_mtf7_aligned INTEGER,
      delta_total REAL,
      bias_flipped INTEGER,
      updated_at TEXT NOT NULL
    )
  `);

  await queryDb(`
    CREATE TABLE IF NOT EXISTS edge_finder_daily_snapshots (
      snapshot_date TEXT NOT NULL,
      instrument TEXT NOT NULL,
      market_session TEXT NOT NULL DEFAULT 'FX_NY_CLOSE',
      captured_at TEXT NOT NULL,
      display_name TEXT,
      asset_class TEXT NOT NULL,
      category TEXT,
      exchange_code TEXT,
      session_close_utc TEXT,
      candle_timestamp TEXT,
      close_price REAL,
      atr14 REAL,
      atr_pct REAL,
      day_range_pct_of_atr REAL,
      volatility_percentile_30d REAL,
      total_score REAL,
      scalp_score REAL,
      intraday_score REAL,
      swing_score REAL,
      aligned_3tf INTEGER,
      aligned_count_3tf INTEGER,
      mtf7_aligned INTEGER,
      cot_score REAL,
      cot_long_pct REAL,
      cot_idx52w REAL,
      cot_zscore52w REAL,
      cot_report_date TEXT,
      retail_score REAL,
      retail_long_pct REAL,
      trend_score REAL,
      fundamental_score REAL,
      seasonality_score REAL,
      manna_flow_score REAL,
      schema_version TEXT NOT NULL DEFAULT 'v2',
      validation_eligible INTEGER NOT NULL DEFAULT 1,
      market_status TEXT NOT NULL DEFAULT 'completed_session',
      data_quality_status TEXT NOT NULL DEFAULT 'valid',
      data_quality_flags TEXT NOT NULL DEFAULT '[]',
      price_source TEXT,
      price_provider TEXT,
      price_retrieved_at TEXT,
      is_stale_price INTEGER NOT NULL DEFAULT 0,
      intraday_source TEXT,
      cot_source TEXT,
      macro_source TEXT,
      seasonality_source TEXT,
      fwd_1d_atr REAL,
      fwd_3d_atr REAL,
      fwd_5d_atr REAL,
      fwd_10d_atr REAL,
      fwd_1d_pct REAL,
      fwd_3d_pct REAL,
      fwd_5d_pct REAL,
      fwd_10d_pct REAL,
      fwd_1d_status TEXT NOT NULL DEFAULT 'pending',
      fwd_3d_status TEXT NOT NULL DEFAULT 'pending',
      fwd_5d_status TEXT NOT NULL DEFAULT 'pending',
      fwd_10d_status TEXT NOT NULL DEFAULT 'pending',
      fwd_1d_target_date TEXT,
      fwd_3d_target_date TEXT,
      fwd_5d_target_date TEXT,
      fwd_10d_target_date TEXT,
      fwd_1d_close_price REAL,
      fwd_3d_close_price REAL,
      fwd_5d_close_price REAL,
      fwd_10d_close_price REAL,
      fwd_1d_locked_at TEXT,
      fwd_3d_locked_at TEXT,
      fwd_5d_locked_at TEXT,
      fwd_10d_locked_at TEXT,
      PRIMARY KEY (snapshot_date, instrument, market_session)
    )
  `);

  await queryDb(`
    CREATE TABLE IF NOT EXISTS edge_finder_snapshot_audit_log (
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
    )
  `);

  await queryDb(`
    CREATE TABLE IF NOT EXISTS edge_finder_data_quality_reports (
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
    )
  `);

  await queryDb(`
    CREATE TABLE IF NOT EXISTS research_summary_rollups (
      id TEXT PRIMARY KEY,
      period_type TEXT NOT NULL,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      generated_at TEXT NOT NULL,
      total_signals INTEGER NOT NULL DEFAULT 0,
      resolved_signals INTEGER NOT NULL DEFAULT 0,
      summary_json TEXT NOT NULL
    )
  `);

  // Database-level immutability enforcement for SQLite (Postgres uses migration trigger trg_efds_enforce_immutability)
  if (!isPg()) {
    const db = getSqliteDb();
    db.exec(`
      CREATE TABLE IF NOT EXISTS _efds_correction_guard (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        allow_override INTEGER NOT NULL DEFAULT 0
      );
      INSERT OR IGNORE INTO _efds_correction_guard (id, allow_override) VALUES (1, 0);

      CREATE TRIGGER IF NOT EXISTS trg_efds_sqlite_no_delete
      BEFORE DELETE ON edge_finder_daily_snapshots
      WHEN (SELECT allow_override FROM _efds_correction_guard WHERE id = 1) = 0
      BEGIN
        SELECT RAISE(ABORT, 'edge_finder_daily_snapshots rows are immutable and cannot be deleted without an audited correction.');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_efds_sqlite_immutable_original
      BEFORE UPDATE ON edge_finder_daily_snapshots
      WHEN (SELECT allow_override FROM _efds_correction_guard WHERE id = 1) = 0
        AND (
          OLD.schema_version = 'v1_legacy'
          OR NEW.snapshot_date IS NOT OLD.snapshot_date
          OR NEW.instrument IS NOT OLD.instrument
          OR NEW.market_session IS NOT OLD.market_session
          OR NEW.captured_at IS NOT OLD.captured_at
          OR NEW.close_price IS NOT OLD.close_price
          OR NEW.atr14 IS NOT OLD.atr14
          OR NEW.atr_pct IS NOT OLD.atr_pct
          OR NEW.day_range_pct_of_atr IS NOT OLD.day_range_pct_of_atr
          OR NEW.volatility_percentile_30d IS NOT OLD.volatility_percentile_30d
          OR NEW.total_score IS NOT OLD.total_score
          OR NEW.scalp_score IS NOT OLD.scalp_score
          OR NEW.intraday_score IS NOT OLD.intraday_score
          OR NEW.swing_score IS NOT OLD.swing_score
          OR NEW.aligned_3tf IS NOT OLD.aligned_3tf
          OR NEW.aligned_count_3tf IS NOT OLD.aligned_count_3tf
          OR NEW.mtf7_aligned IS NOT OLD.mtf7_aligned
          OR NEW.cot_score IS NOT OLD.cot_score
          OR NEW.retail_score IS NOT OLD.retail_score
          OR NEW.trend_score IS NOT OLD.trend_score
          OR NEW.fundamental_score IS NOT OLD.fundamental_score
          OR NEW.seasonality_score IS NOT OLD.seasonality_score
          OR NEW.manna_flow_score IS NOT OLD.manna_flow_score
          OR NEW.schema_version IS NOT OLD.schema_version
          OR NEW.validation_eligible IS NOT OLD.validation_eligible
          OR (OLD.fwd_1d_locked_at IS NOT NULL AND (NEW.fwd_1d_atr IS NOT OLD.fwd_1d_atr OR NEW.fwd_1d_pct IS NOT OLD.fwd_1d_pct OR NEW.fwd_1d_status IS NOT OLD.fwd_1d_status OR NEW.fwd_1d_close_price IS NOT OLD.fwd_1d_close_price OR NEW.fwd_1d_locked_at IS NOT OLD.fwd_1d_locked_at))
          OR (OLD.fwd_3d_locked_at IS NOT NULL AND (NEW.fwd_3d_atr IS NOT OLD.fwd_3d_atr OR NEW.fwd_3d_pct IS NOT OLD.fwd_3d_pct OR NEW.fwd_3d_status IS NOT OLD.fwd_3d_status OR NEW.fwd_3d_close_price IS NOT OLD.fwd_3d_close_price OR NEW.fwd_3d_locked_at IS NOT OLD.fwd_3d_locked_at))
          OR (OLD.fwd_5d_locked_at IS NOT NULL AND (NEW.fwd_5d_atr IS NOT OLD.fwd_5d_atr OR NEW.fwd_5d_pct IS NOT OLD.fwd_5d_pct OR NEW.fwd_5d_status IS NOT OLD.fwd_5d_status OR NEW.fwd_5d_close_price IS NOT OLD.fwd_5d_close_price OR NEW.fwd_5d_locked_at IS NOT OLD.fwd_5d_locked_at))
          OR (OLD.fwd_10d_locked_at IS NOT NULL AND (NEW.fwd_10d_atr IS NOT OLD.fwd_10d_atr OR NEW.fwd_10d_pct IS NOT OLD.fwd_10d_pct OR NEW.fwd_10d_status IS NOT OLD.fwd_10d_status OR NEW.fwd_10d_close_price IS NOT OLD.fwd_10d_close_price OR NEW.fwd_10d_locked_at IS NOT OLD.fwd_10d_locked_at))
        )
      BEGIN
        SELECT RAISE(ABORT, 'Original snapshot values and locked forward returns in edge_finder_daily_snapshots are immutable.');
      END;
    `);
  }

  const indexes = [
    `CREATE INDEX IF NOT EXISTS idx_srv_created_at ON signal_research_vectors(created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_srv_market_style_created ON signal_research_vectors(market, trading_style, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_srv_exit_at ON signal_research_vectors(exit_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_efds_date ON edge_finder_daily_snapshots(snapshot_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_efds_date_session ON edge_finder_daily_snapshots(snapshot_date DESC, market_session)`,
    `CREATE INDEX IF NOT EXISTS idx_efds_instrument_date ON edge_finder_daily_snapshots(instrument, snapshot_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_efds_validation_eligible ON edge_finder_daily_snapshots(schema_version, validation_eligible, snapshot_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_efsal_target ON edge_finder_snapshot_audit_log(snapshot_date, instrument, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_efdqr_date ON edge_finder_data_quality_reports(report_date DESC, generated_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_rsr_period ON research_summary_rollups(period_type, period_start DESC)`
  ];
  for (const idxSql of indexes) {
    try {
      await queryDb(idxSql);
    } catch {
      // ignore index quirks on older schemas
    }
  }

  researchTablesEnsured = true;
}

export function resetResearchEngineTablesFlagForTest(): void {
  researchTablesEnsured = false;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function roundNum(val: number, decimals = 4): number {
  if (!Number.isFinite(val)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round(val * factor) / factor;
}

function safeNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function parseMetadataObj(raw: string | Record<string, any> | null | undefined): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function extractEdgeFinderVector(bias: string, sc: AssetEdgeScorecard | null) {
  if (!sc) {
    return {
      category: null as string | null,
      total: null as number | null,
      scalp: null as number | null,
      intraday: null as number | null,
      swing: null as number | null,
      cot: null as number | null,
      cotIdx52w: null as number | null,
      cotZScore52w: null as number | null,
      retail: null as number | null,
      retailLongPct: null as number | null,
      trend: null as number | null,
      fundamental: null as number | null,
      seasonality: null as number | null,
      mannaFlow: null as number | null,
      adrPct: null as number | null,
      mtf7Aligned: null as number | null,
      aligned3tf: null as number | null
    };
  }
  const cls = computeSignalCardConfluence(bias, sc);
  // Independent timeframe extraction — NEVER substitute totalScore if an individual horizon score is unavailable
  return {
    category: cls.categoryKey,
    total: safeNum(sc.totalScore),
    scalp: safeNum(sc.timeframes?.SCALP?.score),
    intraday: safeNum(sc.timeframes?.INTRADAY?.score),
    swing: safeNum(sc.timeframes?.SWING?.score),
    cot: sc.cot?.source === 'CFTC_LIVE' ? safeNum(sc.cotScore) : null,
    cotIdx52w: sc.cot?.source === 'CFTC_LIVE' ? safeNum(sc.cot?.cotIndex52w) : null,
    cotZScore52w: sc.cot?.source === 'CFTC_LIVE' ? safeNum(sc.cot?.cotZScore52w) : null,
    retail: sc.cot?.source === 'CFTC_LIVE' ? safeNum(sc.retailScore) : null,
    retailLongPct: sc.cot?.source === 'CFTC_LIVE' ? safeNum(sc.retailSentiment?.longPct) : null,
    trend: safeNum(sc.trendScore),
    fundamental: safeNum(sc.fundamentalScore),
    seasonality: safeNum(sc.seasonalityScore),
    mannaFlow: safeNum(sc.mannaFlowScore),
    adrPct: safeNum(sc.technical?.dayRangePctOfAtr),
    mtf7Aligned: safeNum(sc.technical?.mtfAlignment?.alignedCount),
    aligned3tf: sc.timeframeConfluence ? (sc.timeframeConfluence.allAligned ? 1 : 0) : null
  };
}

// ── Non-Blocking Buffered Write Queue (Signal Vectors) ────────────────────────

type QueuedResearchOp =
  | { kind: 'create'; payload: SignalCreationVectorInput; scorecard: AssetEdgeScorecard | null }
  | { kind: 'exit'; payload: SignalExitVectorInput; scorecard: AssetEdgeScorecard | null };

const writeQueue: QueuedResearchOp[] = [];
const MAX_QUEUE_SIZE = 2000;
let flushTimer: NodeJS.Timeout | null = null;
let flushing = false;

function scheduleQueueFlush(): void {
  if (flushTimer || process.env.NODE_ENV === 'test') return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushResearchWriteQueue().catch(() => {});
  }, 8000);
}

export function enqueueSignalCreationVector(input: SignalCreationVectorInput): void {
  try {
    if (!input.setupId || !input.instrument) return;
    const scorecard = input.scorecard ?? getCachedEdgeFinderScorecardSync(input.instrument);
    if (writeQueue.length >= MAX_QUEUE_SIZE) {
      writeQueue.shift();
    }
    writeQueue.push({ kind: 'create', payload: input, scorecard });
    scheduleQueueFlush();
  } catch {
    // Never affect live Manna signal creation
  }
}

export function enqueueSignalExitVector(input: SignalExitVectorInput): void {
  try {
    if (!input.setupId) return;
    const scorecard =
      input.scorecard ?? (input.instrument ? getCachedEdgeFinderScorecardSync(input.instrument) : null);
    if (writeQueue.length >= MAX_QUEUE_SIZE) {
      writeQueue.shift();
    }
    writeQueue.push({ kind: 'exit', payload: input, scorecard });
    scheduleQueueFlush();
  } catch {
    // Never affect live Manna lifecycle resolution
  }
}

async function persistCreationOp(payload: SignalCreationVectorInput, scorecard: AssetEdgeScorecard | null): Promise<void> {
  const meta = parseMetadataObj(payload.metadata);
  const bias = String(payload.bias || 'long').toLowerCase();
  const resolvedInstrument = scorecard?.instrument || resolveEdgeFinderInstrument(payload.instrument);
  const ef = extractEdgeFinderVector(bias, scorecard);
  const now = new Date().toISOString();
  const createdAt = payload.createdAt || now;
  const deliveredAt = payload.deliveredAt || now;

  await queryDb(
    `INSERT INTO signal_research_vectors (
      setup_id, source_table, instrument, resolved_instrument, market, trading_style, strategy_id, bias,
      killzone_origin, created_at, delivered_at,
      conviction_score, liquidity_score, atr14, curve_location, formation, trend_ltf,
      entry_matrix_rank, entry_priority_score, r_multiple_1, r_multiple_2,
      c_category, c_total, c_scalp, c_intraday, c_swing, c_cot, c_cot_idx52w, c_cot_zscore52w,
      c_retail, c_retail_long_pct, c_trend, c_fundamental, c_seasonality, c_manna_flow,
      c_adr_pct, c_mtf7_aligned, c_aligned_3tf, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    )
    ON CONFLICT (setup_id) DO UPDATE SET
      delivered_at = COALESCE(signal_research_vectors.delivered_at, excluded.delivered_at),
      c_category = COALESCE(signal_research_vectors.c_category, excluded.c_category),
      c_total = COALESCE(signal_research_vectors.c_total, excluded.c_total),
      c_scalp = COALESCE(signal_research_vectors.c_scalp, excluded.c_scalp),
      c_intraday = COALESCE(signal_research_vectors.c_intraday, excluded.c_intraday),
      c_swing = COALESCE(signal_research_vectors.c_swing, excluded.c_swing),
      c_cot = COALESCE(signal_research_vectors.c_cot, excluded.c_cot),
      c_cot_idx52w = COALESCE(signal_research_vectors.c_cot_idx52w, excluded.c_cot_idx52w),
      c_cot_zscore52w = COALESCE(signal_research_vectors.c_cot_zscore52w, excluded.c_cot_zscore52w),
      c_retail = COALESCE(signal_research_vectors.c_retail, excluded.c_retail),
      c_retail_long_pct = COALESCE(signal_research_vectors.c_retail_long_pct, excluded.c_retail_long_pct),
      c_trend = COALESCE(signal_research_vectors.c_trend, excluded.c_trend),
      c_fundamental = COALESCE(signal_research_vectors.c_fundamental, excluded.c_fundamental),
      c_seasonality = COALESCE(signal_research_vectors.c_seasonality, excluded.c_seasonality),
      c_manna_flow = COALESCE(signal_research_vectors.c_manna_flow, excluded.c_manna_flow),
      c_adr_pct = COALESCE(signal_research_vectors.c_adr_pct, excluded.c_adr_pct),
      c_mtf7_aligned = COALESCE(signal_research_vectors.c_mtf7_aligned, excluded.c_mtf7_aligned),
      c_aligned_3tf = COALESCE(signal_research_vectors.c_aligned_3tf, excluded.c_aligned_3tf),
      updated_at = excluded.updated_at`,
    [
      payload.setupId,
      payload.sourceTable,
      payload.instrument,
      resolvedInstrument,
      String(payload.market || 'futures').toLowerCase(),
      payload.tradingStyle,
      payload.strategyId || 'sentinel_v2',
      bias,
      payload.killzoneOrigin || null,
      createdAt,
      deliveredAt,
      safeNum(payload.convictionScore),
      safeNum(payload.liquidityScore),
      safeNum(meta.atr14),
      meta.curveLocation ? String(meta.curveLocation) : null,
      meta.formation ? String(meta.formation) : null,
      meta.trendLtf ? String(meta.trendLtf) : meta.trend15m ? String(meta.trend15m) : null,
      safeNum(meta.entry_matrix_rank),
      safeNum(meta.entry_priority_score),
      safeNum(payload.rMultiple1),
      safeNum(payload.rMultiple2),
      ef.category,
      ef.total,
      ef.scalp,
      ef.intraday,
      ef.swing,
      ef.cot,
      ef.cotIdx52w,
      ef.cotZScore52w,
      ef.retail,
      ef.retailLongPct,
      ef.trend,
      ef.fundamental,
      ef.seasonality,
      ef.mannaFlow,
      ef.adrPct,
      ef.mtf7Aligned,
      ef.aligned3tf,
      now
    ]
  );
}

async function persistExitOp(payload: SignalExitVectorInput, scorecard: AssetEdgeScorecard | null): Promise<void> {
  const existingRows = await queryDb<{
    instrument: string;
    bias: string;
    c_category: string | null;
    c_total: number | null;
    r_multiple_1: number | null;
    r_multiple_2: number | null;
  }>(
    `SELECT instrument, bias, c_category, c_total, r_multiple_1, r_multiple_2 FROM signal_research_vectors WHERE setup_id = ?`,
    [payload.setupId]
  );

  if (existingRows.length === 0) return;

  const row = existingRows[0];
  const resolvedScorecard = scorecard ?? getCachedEdgeFinderScorecardSync(payload.instrument || row.instrument);
  const bias = String(payload.bias || row.bias || 'long').toLowerCase();
  const ef = extractEdgeFinderVector(bias, resolvedScorecard);
  const now = new Date().toISOString();
  const exitAt = payload.exitAt || now;

  let realizedR = safeNum(payload.realizedR);
  if (realizedR === null && (payload.exitState === 'resolved' || payload.exitState === 'runner')) {
    realizedR = computeBlendedRealizedR({
      outcomeType: payload.exitReason,
      invalidationReason: payload.exitReason,
      rMultiple1: payload.rMultiple1 ?? row.r_multiple_1,
      rMultiple2: payload.rMultiple2 ?? row.r_multiple_2,
      wasRunner: payload.wasRunner || payload.exitState === 'runner'
    });
  }

  const deltaTotal =
    ef.total !== null && row.c_total !== null ? roundNum(ef.total - Number(row.c_total), 2) : null;
  const biasFlipped =
    ef.category !== null && row.c_category !== null
      ? row.c_category !== 'COUNTER_MACRO_BIAS' && ef.category === 'COUNTER_MACRO_BIAS'
        ? 1
        : 0
      : null;

  await queryDb(
    `UPDATE signal_research_vectors SET
      entry_triggered_at = COALESCE(?, entry_triggered_at),
      exit_at = ?,
      exit_state = ?,
      exit_reason = COALESCE(?, exit_reason),
      realized_r = COALESCE(?, realized_r),
      mae = COALESCE(?, mae),
      mfe = COALESCE(?, mfe),
      bars_held = COALESCE(?, bars_held),
      duration_min = COALESCE(?, duration_min),
      was_runner = CASE WHEN ? = 1 THEN 1 ELSE was_runner END,
      x_category = COALESCE(?, x_category),
      x_total = COALESCE(?, x_total),
      x_scalp = COALESCE(?, x_scalp),
      x_intraday = COALESCE(?, x_intraday),
      x_swing = COALESCE(?, x_swing),
      x_cot = COALESCE(?, x_cot),
      x_retail = COALESCE(?, x_retail),
      x_trend = COALESCE(?, x_trend),
      x_fundamental = COALESCE(?, x_fundamental),
      x_adr_pct = COALESCE(?, x_adr_pct),
      x_mtf7_aligned = COALESCE(?, x_mtf7_aligned),
      delta_total = COALESCE(?, delta_total),
      bias_flipped = COALESCE(?, bias_flipped),
      updated_at = ?
    WHERE setup_id = ?`,
    [
      payload.entryTriggeredAt || null,
      exitAt,
      payload.exitState,
      payload.exitReason || null,
      realizedR,
      safeNum(payload.mae),
      safeNum(payload.mfe),
      safeNum(payload.barsHeld),
      safeNum(payload.durationMin),
      payload.wasRunner ? 1 : 0,
      ef.category,
      ef.total,
      ef.scalp,
      ef.intraday,
      ef.swing,
      ef.cot,
      ef.retail,
      ef.trend,
      ef.fundamental,
      ef.adrPct,
      ef.mtf7Aligned,
      deltaTotal,
      biasFlipped,
      now,
      payload.setupId
    ]
  );
}

export async function flushResearchWriteQueue(): Promise<number> {
  if (flushing || writeQueue.length === 0) return 0;
  flushing = true;
  let processed = 0;
  try {
    await ensureResearchEngineTables();
    const batch = writeQueue.splice(0, 100);
    for (const op of batch) {
      try {
        if (op.kind === 'create') {
          await persistCreationOp(op.payload, op.scorecard);
        } else {
          await persistExitOp(op.payload, op.scorecard);
        }
        processed++;
      } catch {
        // Isolate individual row errors so queue never stalls
      }
    }
  } finally {
    flushing = false;
    if (writeQueue.length > 0 && process.env.NODE_ENV !== 'test') {
      scheduleQueueFlush();
    }
  }
  return processed;
}

// ── Daily 56-Asset Immutable Matrix Snapshot Engine (v2) ──────────────────────

function classifySourceFreshness(
  fetchedAtIso: string | null,
  now: Date,
  isLive: boolean,
  maxLiveAgeMin = 30
): 'live' | 'cached' | 'unavailable' {
  if (!isLive || !fetchedAtIso) return 'unavailable';
  const fetchedMs = new Date(fetchedAtIso).getTime();
  if (!Number.isFinite(fetchedMs)) return 'unavailable';
  const ageMin = (now.getTime() - fetchedMs) / 60_000;
  return ageMin <= maxLiveAgeMin ? 'live' : 'cached';
}

/**
 * Captures immutable daily EdgeFinder matrix snapshots strictly after each
 * instrument's official exchange session close using completed daily candles.
 *
 * Safeguards enforced:
 *  - Never overwrites existing immutable snapshots (ON CONFLICT DO NOTHING).
 *  - Never omits a monitored instrument whose session closed (unavailable assets are
 *    explicitly recorded with NULL metrics + data_quality_status = 'unavailable').
 *  - Never substitutes missing scores, ATR, COT, or retail data with 0 or another score.
 *  - Computes target trading dates (+1, +3, +5, +10 trading days) per exchange calendar.
 */
export async function captureDailyEdgeFinderMatrixSnapshot(
  options?: CaptureDailySnapshotOptions
): Promise<CaptureDailySnapshotResult> {
  await ensureResearchEngineTables();
  const now = options?.now ? new Date(options.now.getTime()) : new Date();
  const capturedAt = now.toISOString();

  let scorecards = options?.scorecards;
  let snapshotMacroSource: 'LIVE_BIS_WORLDBANK' | 'BASELINE' | null = null;
  if (!scorecards) {
    const snap = await buildEdgeFinderSnapshot(false);
    scorecards = snap.scorecards || [];
    snapshotMacroSource = snap.syncStatus?.macroSource ?? null;
  }

  const scorecardByInstrument = new Map<string, AssetEdgeScorecard>();
  for (const sc of scorecards) {
    if (sc?.instrument) {
      scorecardByInstrument.set(sc.instrument.toUpperCase(), sc);
    }
  }

  // Filter monitored universe (default: all 56 EDGE_FINDER_ASSETS)
  const assetClassFilter = options?.assetClasses ? new Set(options.assetClasses) : null;
  const instrumentFilter = options?.instruments
    ? new Set(options.instruments.map((s) => s.toUpperCase()))
    : null;

  const monitoredAssets = EDGE_FINDER_ASSETS.filter((a) => {
    if (assetClassFilter && !assetClassFilter.has(a.assetClass)) return false;
    if (instrumentFilter && !instrumentFilter.has(a.instrument.toUpperCase())) return false;
    return true;
  });

  let assetsCaptured = 0;
  let assetsAlreadyImmutable = 0;
  let assetsUnavailableRecorded = 0;
  let assetsClosedSkipped = 0;
  let assetsNotClosedYet = 0;
  const closedAssets: Array<{ instrument: string; reason: string; holidayName?: string }> = [];
  const pendingCloseAssets: Array<{ instrument: string; sessionCloseUtc: string | null }> = [];
  const datesTouched = new Set<string>();

  for (const asset of monitoredAssets) {
    const spec: InstrumentSessionSpec = getInstrumentSessionSpec(asset.instrument, asset.assetClass);
    let targetDate: string;
    let sessionCloseUtc: Date;

    if (options?.snapshotDate) {
      const dayStatus = getExchangeDayStatus(spec, options.snapshotDate);
      if (!dayStatus.isTradingDay) {
        assetsClosedSkipped++;
        closedAssets.push({
          instrument: asset.instrument,
          reason: dayStatus.reason,
          holidayName: dayStatus.holidayName
        });
        continue;
      }
      const closeUtc = getSessionCloseUtc(spec, options.snapshotDate);
      if (!closeUtc || !isSessionCompleted(spec, options.snapshotDate, now)) {
        assetsNotClosedYet++;
        pendingCloseAssets.push({
          instrument: asset.instrument,
          sessionCloseUtc: closeUtc ? closeUtc.toISOString() : null
        });
        continue;
      }
      targetDate = options.snapshotDate;
      sessionCloseUtc = closeUtc;
    } else {
      const recent = getMostRecentCompletedTradingDate(spec, now);
      targetDate = recent.snapshotDate;
      sessionCloseUtc = recent.sessionCloseUtc;
    }

    datesTouched.add(targetDate);

    // Immutability check: never overwrite an already recorded snapshot for (date, instrument, session)
    const existing = await queryDb<{ snapshot_date: string }>(
      `SELECT snapshot_date FROM edge_finder_daily_snapshots
       WHERE snapshot_date = ? AND instrument = ? AND market_session = ?`,
      [targetDate, asset.instrument, spec.marketSession]
    );
    if (existing.length > 0) {
      assetsAlreadyImmutable++;
      continue;
    }

    const sc = scorecardByInstrument.get(asset.instrument.toUpperCase()) ?? null;
    const baseProv = getEdgeFinderAssetDataProvenanceSync(asset.instrument);
    const overrideProv = options?.provenanceByInstrument?.[asset.instrument] ?? {};
    const prov: EdgeFinderAssetDataProvenance = { ...baseProv, ...overrideProv };

    const candles = options?.dailyCandlesByInstrument?.[asset.instrument] ?? prov.dailyCandles;
    const candleRes = extractCompletedDailyCandle(candles, spec, targetDate, now);

    const flags: string[] = [];
    const hasCompletedCandle = Boolean(candleRes.isCompleted && candleRes.candle && candleRes.candle.close > 0);
    const closePrice = hasCompletedCandle ? safeNum(candleRes.candle!.close) : null;
    const candleTimestamp = hasCompletedCandle ? candleRes.candle!.timestamp : null;

    // Determine price source, retrieval timestamp, and staleness
    let priceSource: 'live' | 'delayed' | 'cached' | 'derived' | 'unavailable' = 'unavailable';
    let priceProvider = 'unavailable';
    const priceRetrievedAt = prov.dailyFetchedAt ?? (hasCompletedCandle ? capturedAt : null);
    let isStalePrice = 0;

    if (!sc) {
      flags.push('MISSING_SCORECARD');
    }

    if (!hasCompletedCandle) {
      isStalePrice = 1;
      flags.push(candleRes.stalenessReason || 'MISSING_COMPLETED_DAILY_CANDLE');
    } else {
      priceProvider = 'yahoo_daily_completed';
      if (sc?.priceSource === 'REFERENCE') {
        priceSource = 'delayed';
        isStalePrice = 1;
        flags.push('REFERENCE_PRICE_FALLBACK');
      } else if (priceRetrievedAt) {
        const fetchedMs = new Date(priceRetrievedAt).getTime();
        // Guard against capturing a daily bar fetched BEFORE the official session close
        if (Number.isFinite(fetchedMs) && fetchedMs < sessionCloseUtc.getTime()) {
          priceSource = 'cached';
          isStalePrice = 1;
          flags.push('STALE_PRE_CLOSE_CANDLE_FETCH');
        } else {
          const freshness = classifySourceFreshness(priceRetrievedAt, now, prov.dailyIsLive || Boolean(options?.dailyCandlesByInstrument), 30);
          priceSource = freshness === 'unavailable' ? 'cached' : freshness;
        }
      } else {
        priceSource = 'cached';
      }
    }

    // Technical metrics — NEVER substitute missing with 0 or fallback 50
    const rawAtr14 = sc && hasCompletedCandle ? safeNum(sc.technical?.atr14) : null;
    const atr14 = rawAtr14 !== null && rawAtr14 > 0 ? rawAtr14 : null;
    if (hasCompletedCandle && atr14 === null) {
      flags.push('ATR14_UNAVAILABLE');
    }

    const atrPct =
      atr14 !== null && closePrice !== null && closePrice > 0
        ? safeNum(sc?.technical?.atrPct)
        : null;

    const dayRangePctOfAtr =
      atr14 !== null && hasCompletedCandle
        ? safeNum(sc?.technical?.dayRangePctOfAtr)
        : null;

    // Only record volatility_percentile_30d when real daily history (>= 15 bars) exists
    const volatilityPercentile30d =
      hasCompletedCandle && candles.length >= 15
        ? safeNum(sc?.technical?.volatilityPercentile30d)
        : null;
    if (hasCompletedCandle && volatilityPercentile30d === null) {
      flags.push('VOLATILITY_PERCENTILE_INSUFFICIENT_HISTORY');
    }

    // Independent scoring components — NEVER substitute Total Score or 0 when missing
    const totalScore = sc && hasCompletedCandle ? safeNum(sc.totalScore) : null;
    const scalpScore = sc && hasCompletedCandle ? safeNum(sc.timeframes?.SCALP?.score) : null;
    const intradayScore = sc && hasCompletedCandle ? safeNum(sc.timeframes?.INTRADAY?.score) : null;
    const swingScore = sc && hasCompletedCandle ? safeNum(sc.timeframes?.SWING?.score) : null;

    if (hasCompletedCandle) {
      if (totalScore === null) flags.push('TOTAL_SCORE_UNAVAILABLE');
      if (scalpScore === null) flags.push('SCALP_SCORE_UNAVAILABLE');
      if (intradayScore === null) flags.push('INTRADAY_SCORE_UNAVAILABLE');
      if (swingScore === null) flags.push('SWING_SCORE_UNAVAILABLE');
    }

    const aligned3tf =
      sc?.timeframeConfluence && hasCompletedCandle
        ? sc.timeframeConfluence.allAligned
          ? 1
          : 0
        : null;
    const alignedCount3tf =
      sc?.timeframeConfluence && hasCompletedCandle
        ? safeNum(sc.timeframeConfluence.alignedCount)
        : null;
    const mtf7Aligned =
      sc?.technical?.mtfAlignment && hasCompletedCandle
        ? safeNum(sc.technical.mtfAlignment.alignedCount)
        : null;

    // Intraday source provenance
    let intradaySource: 'live' | 'derived' | 'cached' | 'unavailable' = 'unavailable';
    if (sc?.technical?.intradaySource === 'LIVE_15M_H1_H4') {
      const f = classifySourceFreshness(prov.intradayFetchedAt, now, prov.intradayIsLive || Boolean(options?.scorecards), 30);
      intradaySource = f === 'unavailable' ? 'live' : f;
    } else if (sc?.technical?.intradaySource === 'DAILY_DERIVED') {
      intradaySource = 'derived';
      flags.push('INTRADAY_DAILY_DERIVED');
    } else if (hasCompletedCandle) {
      flags.push('INTRADAY_SOURCE_UNAVAILABLE');
    }

    // COT & Retail — NEVER record emergency fallback (0 / 50%) as real data
    const hasLiveCot = Boolean(sc?.cot && sc.cot.source === 'CFTC_LIVE');
    const cotSource: 'live' | 'cached' | 'unavailable' = hasLiveCot
      ? prov.cotFetchedAt
        ? classifySourceFreshness(prov.cotFetchedAt, now, true, 90)
        : 'live'
      : 'unavailable';
    if (!hasLiveCot) flags.push('COT_UNAVAILABLE');

    const cotScore = hasLiveCot ? safeNum(sc!.cotScore) : null;
    const cotLongPct = hasLiveCot ? safeNum(sc!.cot.longPct) : null;
    const cotIdx52w = hasLiveCot ? safeNum(sc!.cot.cotIndex52w) : null;
    const cotZScore52w = hasLiveCot ? safeNum(sc!.cot.cotZScore52w) : null;
    const cotReportDate = hasLiveCot ? sc!.cot.reportDate || null : null;

    const hasLiveRetail = Boolean(
      hasLiveCot &&
        sc?.retailSentiment &&
        !String(sc.retailSentiment.source || '').toLowerCase().includes('unavailable')
    );
    if (!hasLiveRetail) flags.push('RETAIL_UNAVAILABLE');
    const retailScore = hasLiveRetail ? safeNum(sc!.retailScore) : null;
    const retailLongPct = hasLiveRetail ? safeNum(sc!.retailSentiment.longPct) : null;

    const trendScore = sc && hasCompletedCandle ? safeNum(sc.trendScore) : null;
    const fundamentalScore = sc ? safeNum(sc.fundamentalScore) : null;

    const resolvedMacroSource = prov.macroSource ?? snapshotMacroSource;
    const macroSource: 'live' | 'cached' | 'baseline' | 'unavailable' =
      resolvedMacroSource === 'LIVE_BIS_WORLDBANK'
        ? 'live'
        : resolvedMacroSource === 'BASELINE'
        ? 'baseline'
        : sc
        ? 'cached'
        : 'unavailable';
    if (macroSource === 'baseline') flags.push('MACRO_BASELINE_FALLBACK');

    const hasLiveSeasonality = Boolean(
      prov.seasonalityHasLiveData ||
        (sc?.seasonality &&
          Array.isArray(sc.seasonality.monthlyReturns10Y) &&
          sc.seasonality.monthlyReturns10Y.some((v) => v !== 0))
    );
    const seasonalitySource: 'live' | 'cached' | 'unavailable' = hasLiveSeasonality ? 'live' : 'unavailable';
    if (!hasLiveSeasonality) flags.push('SEASONALITY_UNAVAILABLE');
    const seasonalityScore = hasLiveSeasonality && sc ? safeNum(sc.seasonalityScore) : null;

    const mannaFlowScore = sc && hasCompletedCandle ? safeNum(sc.mannaFlowScore) : null;

    // Classify overall market status, data quality status & validation eligibility
    let marketStatus: 'completed_session' | 'unavailable' = 'completed_session';
    let dataQualityStatus: 'valid' | 'partial' | 'stale' | 'unavailable' = 'valid';
    let validationEligible = 1;

    if (!sc || !hasCompletedCandle || closePrice === null) {
      marketStatus = 'unavailable';
      dataQualityStatus = 'unavailable';
      validationEligible = 0;
      assetsUnavailableRecorded++;
    } else if (isStalePrice === 1) {
      dataQualityStatus = 'stale';
      validationEligible = 0;
    } else if (
      atr14 === null ||
      totalScore === null ||
      scalpScore === null ||
      intradayScore === null ||
      swingScore === null
    ) {
      dataQualityStatus = 'partial';
      validationEligible = 0;
    } else if (flags.length > 0) {
      dataQualityStatus = 'partial';
      validationEligible = 1;
    }

    // Exchange-specific trading-day forward target dates (+1, +3, +5, +10 trading days)
    const fwd1Target = addTradingDays(spec, targetDate, 1);
    const fwd3Target = addTradingDays(spec, targetDate, 3);
    const fwd5Target = addTradingDays(spec, targetDate, 5);
    const fwd10Target = addTradingDays(spec, targetDate, 10);

    const canComputeForward = closePrice !== null && closePrice > 0 && atr14 !== null && atr14 > 0 && isStalePrice === 0;
    const initFwdStatus = canComputeForward ? 'pending' : 'unavailable';
    const initFwdLockedAt = canComputeForward ? null : capturedAt;

    await queryDb(
      `INSERT INTO edge_finder_daily_snapshots (
        snapshot_date, instrument, market_session, captured_at, display_name,
        asset_class, category, exchange_code, session_close_utc, candle_timestamp,
        close_price, atr14, atr_pct, day_range_pct_of_atr, volatility_percentile_30d,
        total_score, scalp_score, intraday_score, swing_score,
        aligned_3tf, aligned_count_3tf, mtf7_aligned,
        cot_score, cot_long_pct, cot_idx52w, cot_zscore52w, cot_report_date,
        retail_score, retail_long_pct, trend_score, fundamental_score, seasonality_score, manna_flow_score,
        schema_version, validation_eligible, market_status, data_quality_status, data_quality_flags,
        price_source, price_provider, price_retrieved_at, is_stale_price,
        intraday_source, cot_source, macro_source, seasonality_source,
        fwd_1d_status, fwd_3d_status, fwd_5d_status, fwd_10d_status,
        fwd_1d_target_date, fwd_3d_target_date, fwd_5d_target_date, fwd_10d_target_date,
        fwd_1d_locked_at, fwd_3d_locked_at, fwd_5d_locked_at, fwd_10d_locked_at
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?
      )
      ON CONFLICT (snapshot_date, instrument, market_session) DO NOTHING`,
      [
        targetDate,
        asset.instrument,
        spec.marketSession,
        capturedAt,
        asset.displayName,
        asset.assetClass,
        asset.category,
        spec.exchangeCode,
        sessionCloseUtc.toISOString(),
        candleTimestamp,
        closePrice,
        atr14,
        atrPct,
        dayRangePctOfAtr,
        volatilityPercentile30d,
        totalScore,
        scalpScore,
        intradayScore,
        swingScore,
        aligned3tf,
        alignedCount3tf,
        mtf7Aligned,
        cotScore,
        cotLongPct,
        cotIdx52w,
        cotZScore52w,
        cotReportDate,
        retailScore,
        retailLongPct,
        trendScore,
        fundamentalScore,
        seasonalityScore,
        mannaFlowScore,
        'v2',
        validationEligible,
        marketStatus,
        dataQualityStatus,
        JSON.stringify(flags),
        priceSource,
        priceProvider,
        priceRetrievedAt,
        isStalePrice,
        intradaySource,
        cotSource,
        macroSource,
        seasonalitySource,
        initFwdStatus,
        initFwdStatus,
        initFwdStatus,
        initFwdStatus,
        fwd1Target,
        fwd3Target,
        fwd5Target,
        fwd10Target,
        initFwdLockedAt,
        initFwdLockedAt,
        initFwdLockedAt,
        initFwdLockedAt
      ]
    );
    assetsCaptured++;
  }

  let forwardBackfilled = 0;
  if (options?.resolveForwardReturns !== false) {
    const fwdRes = await resolvePendingForwardReturns({
      now,
      dailyCandlesByInstrument: options?.dailyCandlesByInstrument
    });
    forwardBackfilled = fwdRes.horizonsVerified;
  }

  const primaryDate =
    options?.snapshotDate ||
    Array.from(datesTouched).sort().pop() ||
    now.toISOString().slice(0, 10);

  return {
    snapshotDate: primaryDate,
    capturedAt,
    assetsMonitored: monitoredAssets.length,
    assetsCaptured,
    assetsAlreadyImmutable,
    assetsUnavailableRecorded,
    assetsClosedSkipped,
    assetsNotClosedYet,
    forwardBackfilled,
    closedAssets,
    pendingCloseAssets
  };
}

// ── Trading-Day Forward Return Resolver (1d, 3d, 5d, 10d — Raw % + ATR) ───────

export async function resolvePendingForwardReturns(options?: {
  now?: Date;
  dailyCandlesByInstrument?: Record<string, Candle[]>;
}): Promise<ForwardResolutionResult> {
  await ensureResearchEngineTables();
  const now = options?.now ? new Date(options.now.getTime()) : new Date();
  const nowIso = now.toISOString();

  let rowsScanned = 0;
  let horizonsVerified = 0;
  let horizonsMarkedUnavailable = 0;
  let horizonsStillPending = 0;

  const pageSize = 250;
  let offset = 0;

  // Cache verified v2 closes by "instrument|market_session|snapshot_date"
  const verifiedCloseCache = new Map<string, number | null>();

  async function lookupVerifiedSessionClose(
    instrument: string,
    spec: InstrumentSessionSpec,
    targetDate: string
  ): Promise<number | null> {
    const cacheKey = `${instrument}|${spec.marketSession}|${targetDate}`;
    if (verifiedCloseCache.has(cacheKey)) {
      return verifiedCloseCache.get(cacheKey)!;
    }

    // 1. Primary source: verified immutable v2 snapshot close stored for targetDate
    const snapRows = await queryDb<{ close_price: number | null }>(
      `SELECT close_price
       FROM edge_finder_daily_snapshots
       WHERE snapshot_date = ?
         AND instrument = ?
         AND market_session = ?
         AND schema_version = 'v2'
         AND close_price IS NOT NULL
         AND is_stale_price = 0`,
      [targetDate, instrument, spec.marketSession]
    );
    const snapClose = safeNum(snapRows[0]?.close_price);
    if (snapClose !== null && snapClose > 0) {
      verifiedCloseCache.set(cacheKey, snapClose);
      return snapClose;
    }

    // 2. Secondary source: verified completed exchange daily candle (when server missed capturing that day)
    const candles =
      options?.dailyCandlesByInstrument?.[instrument] ??
      getEdgeFinderAssetDataProvenanceSync(instrument).dailyCandles;
    const candleRes = extractCompletedDailyCandle(candles, spec, targetDate, now);
    if (candleRes.isCompleted && candleRes.candle && candleRes.candle.close > 0) {
      verifiedCloseCache.set(cacheKey, candleRes.candle.close);
      return candleRes.candle.close;
    }

    verifiedCloseCache.set(cacheKey, null);
    return null;
  }

  while (true) {
    const pendingRows = await queryDb<any>(
      `SELECT
        snapshot_date, instrument, asset_class, market_session,
        close_price, atr14, is_stale_price,
        fwd_1d_status, fwd_1d_target_date, fwd_1d_locked_at,
        fwd_3d_status, fwd_3d_target_date, fwd_3d_locked_at,
        fwd_5d_status, fwd_5d_target_date, fwd_5d_locked_at,
        fwd_10d_status, fwd_10d_target_date, fwd_10d_locked_at
       FROM edge_finder_daily_snapshots
       WHERE schema_version = 'v2'
         AND (
           fwd_1d_status = 'pending'
           OR fwd_3d_status = 'pending'
           OR fwd_5d_status = 'pending'
           OR fwd_10d_status = 'pending'
         )
       ORDER BY snapshot_date ASC, instrument ASC
       LIMIT ? OFFSET ?`,
      [pageSize, offset]
    );

    if (pendingRows.length === 0) break;

    for (const row of pendingRows) {
      rowsScanned++;
      const spec = getInstrumentSessionSpec(row.instrument, row.asset_class);
      const origClose = safeNum(row.close_price);
      const origAtr = safeNum(row.atr14);
      const origValid = origClose !== null && origClose > 0 && origAtr !== null && origAtr > 0 && Number(row.is_stale_price) === 0;

      for (const h of FORWARD_HORIZONS) {
        const statusCol = `fwd_${h.key}_status`;
        const targetCol = `fwd_${h.key}_target_date`;
        const lockedCol = `fwd_${h.key}_locked_at`;
        const atrCol = `fwd_${h.key}_atr`;
        const pctCol = `fwd_${h.key}_pct`;
        const closeCol = `fwd_${h.key}_close_price`;

        if (row[statusCol] !== 'pending' || row[lockedCol] !== null) {
          continue;
        }

        const targetDate: string = row[targetCol] || addTradingDays(spec, row.snapshot_date, h.days);

        // Strict no-lookahead guard: ONLY resolve after target trading session has officially closed & settled
        if (!isSessionCompleted(spec, targetDate, now)) {
          horizonsStillPending++;
          continue;
        }

        if (!origValid) {
          await queryDb(
            `UPDATE edge_finder_daily_snapshots
             SET ${atrCol} = NULL,
                 ${pctCol} = NULL,
                 ${closeCol} = NULL,
                 ${statusCol} = 'unavailable',
                 ${targetCol} = ?,
                 ${lockedCol} = ?
             WHERE snapshot_date = ?
               AND instrument = ?
               AND market_session = ?
               AND ${lockedCol} IS NULL`,
            [targetDate, nowIso, row.snapshot_date, row.instrument, row.market_session]
          );
          horizonsMarkedUnavailable++;
          continue;
        }

        const futureClose = await lookupVerifiedSessionClose(row.instrument, spec, targetDate);
        if (futureClose === null) {
          horizonsStillPending++;
          continue;
        }

        // Preserve sign (+ upward, - downward) and use ORIGINAL snapshot ATR(14) as denominator
        const fwdPct = roundNum(((futureClose - origClose!) / origClose!) * 100, 4);
        const fwdAtr = roundNum((futureClose - origClose!) / origAtr!, 4);

        await queryDb(
          `UPDATE edge_finder_daily_snapshots
           SET ${atrCol} = ?,
               ${pctCol} = ?,
               ${closeCol} = ?,
               ${statusCol} = 'verified',
               ${targetCol} = ?,
               ${lockedCol} = ?
           WHERE snapshot_date = ?
             AND instrument = ?
             AND market_session = ?
             AND ${lockedCol} IS NULL`,
          [fwdAtr, fwdPct, futureClose, targetDate, nowIso, row.snapshot_date, row.instrument, row.market_session]
        );
        horizonsVerified++;
      }
    }

    if (pendingRows.length < pageSize) break;
    offset += pageSize;
  }

  return {
    rowsScanned,
    horizonsVerified,
    horizonsMarkedUnavailable,
    horizonsStillPending
  };
}

// ── Audited Snapshot Correction Procedure (Safeguard A & 2) ───────────────────

const AUDITABLE_SNAPSHOT_FIELDS = new Set([
  'close_price', 'candle_timestamp', 'atr14', 'atr_pct', 'day_range_pct_of_atr', 'volatility_percentile_30d',
  'validation_eligible', 'market_status', 'data_quality_status', 'data_quality_flags', 'is_stale_price',
  'fwd_1d_atr', 'fwd_1d_pct', 'fwd_1d_status', 'fwd_1d_close_price', 'fwd_1d_locked_at',
  'fwd_3d_atr', 'fwd_3d_pct', 'fwd_3d_status', 'fwd_3d_close_price', 'fwd_3d_locked_at',
  'fwd_5d_atr', 'fwd_5d_pct', 'fwd_5d_status', 'fwd_5d_close_price', 'fwd_5d_locked_at',
  'fwd_10d_atr', 'fwd_10d_pct', 'fwd_10d_status', 'fwd_10d_close_price', 'fwd_10d_locked_at'
]);

/**
 * Applies an explicitly authorized correction to an immutable snapshot or locked forward return,
 * recording every changed field's before/after values, reason, actor, and timestamp in
 * `edge_finder_snapshot_audit_log`.
 */
export async function applyAuditedSnapshotCorrection(
  input: AuditedCorrectionInput
): Promise<{ auditEntriesCreated: number; fieldsUpdated: string[] }> {
  await ensureResearchEngineTables();
  if (!input.reason?.trim() || !input.actor?.trim()) {
    throw new Error('Audited correction requires a non-empty reason and actor.');
  }

  const updateEntries = Object.entries(input.updates).filter(([field]) => AUDITABLE_SNAPSHOT_FIELDS.has(field));
  if (updateEntries.length === 0) {
    throw new Error('No valid auditable fields supplied for correction.');
  }

  const existingRows = await queryDb<Record<string, any>>(
    `SELECT * FROM edge_finder_daily_snapshots
     WHERE snapshot_date = ? AND instrument = ? AND market_session = ?`,
    [input.snapshotDate, input.instrument, input.marketSession]
  );
  if (existingRows.length === 0) {
    throw new Error(`Snapshot not found for (${input.snapshotDate}, ${input.instrument}, ${input.marketSession}).`);
  }

  const current = existingRows[0];
  const nowIso = new Date().toISOString();
  const changed = updateEntries.filter(([field, val]) => current[field] !== val);
  if (changed.length === 0) {
    return { auditEntriesCreated: 0, fieldsUpdated: [] };
  }

  const setClauses = changed.map(([field]) => `${field} = ?`).join(', ');
  const setVals = changed.map(([, val]) => val);

  if (isPg()) {
    const pool = getPgPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL manna.allow_audited_correction = 'on'`);
      let idx = 1;
      const pgSet = changed.map(([field]) => `${field} = $${idx++}`).join(', ');
      await client.query(
        `UPDATE edge_finder_daily_snapshots
         SET ${pgSet}
         WHERE snapshot_date = $${idx++} AND instrument = $${idx++} AND market_session = $${idx++}`,
        [...setVals, input.snapshotDate, input.instrument, input.marketSession]
      );
      for (const [field, newVal] of changed) {
        await client.query(
          `INSERT INTO edge_finder_snapshot_audit_log
           (id, snapshot_date, instrument, market_session, field_name, old_value, new_value, change_type, reason, actor, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            crypto.randomUUID(),
            input.snapshotDate,
            input.instrument,
            input.marketSession,
            field,
            current[field] === null || current[field] === undefined ? null : String(current[field]),
            newVal === null || newVal === undefined ? null : String(newVal),
            input.changeType,
            input.reason.trim(),
            input.actor.trim(),
            nowIso
          ]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  } else {
    const db = getSqliteDb();
    const txn = db.transaction(() => {
      db.prepare(`UPDATE _efds_correction_guard SET allow_override = 1 WHERE id = 1`).run();
      try {
        db.prepare(
          `UPDATE edge_finder_daily_snapshots
           SET ${setClauses}
           WHERE snapshot_date = ? AND instrument = ? AND market_session = ?`
        ).run(...setVals, input.snapshotDate, input.instrument, input.marketSession);

        const insAudit = db.prepare(
          `INSERT INTO edge_finder_snapshot_audit_log
           (id, snapshot_date, instrument, market_session, field_name, old_value, new_value, change_type, reason, actor, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );
        for (const [field, newVal] of changed) {
          insAudit.run(
            crypto.randomUUID(),
            input.snapshotDate,
            input.instrument,
            input.marketSession,
            field,
            current[field] === null || current[field] === undefined ? null : String(current[field]),
            newVal === null || newVal === undefined ? null : String(newVal),
            input.changeType,
            input.reason.trim(),
            input.actor.trim(),
            nowIso
          );
        }
      } finally {
        db.prepare(`UPDATE _efds_correction_guard SET allow_override = 0 WHERE id = 1`).run();
      }
    });
    txn();
  }

  return {
    auditEntriesCreated: changed.length,
    fieldsUpdated: changed.map(([f]) => f)
  };
}

// ── Daily Data-Quality Validation Report (Section 7) ──────────────────────────

const REQUIRED_DATA_FIELDS = [
  'close_price',
  'atr14',
  'atr_pct',
  'day_range_pct_of_atr',
  'volatility_percentile_30d',
  'total_score',
  'scalp_score',
  'intraday_score',
  'swing_score',
  'aligned_3tf',
  'aligned_count_3tf',
  'mtf7_aligned',
  'cot_score',
  'cot_long_pct',
  'cot_idx52w',
  'cot_zscore52w',
  'cot_report_date',
  'retail_score',
  'retail_long_pct',
  'trend_score',
  'fundamental_score',
  'seasonality_score',
  'manna_flow_score'
] as const;

export async function generateDailyDataQualityReport(options?: {
  reportDate?: string;
  now?: Date;
  persist?: boolean;
}): Promise<DailyDataQualityReport> {
  await ensureResearchEngineTables();
  const now = options?.now ? new Date(options.now.getTime()) : new Date();
  const generatedAt = now.toISOString();

  // Default report date: most recent completed NY FX trading date (or UTC date if explicitly provided)
  const reportDate =
    options?.reportDate ||
    getMostRecentCompletedTradingDate(getInstrumentSessionSpec('EUR/USD', 'forex'), now).snapshotDate;

  const dayRows = await queryDb<any>(
    `SELECT * FROM edge_finder_daily_snapshots
     WHERE snapshot_date = ? AND schema_version = 'v2'
     ORDER BY instrument ASC`,
    [reportDate]
  );

  const rowsByInstrument = new Map<string, any[]>();
  for (const r of dayRows) {
    const key = String(r.instrument).toUpperCase();
    const list = rowsByInstrument.get(key) || [];
    list.push(r);
    rowsByInstrument.set(key, list);
  }

  const missingInstruments: string[] = [];
  const closedMarketInstruments: DailyDataQualityReport['closedMarketInstruments'] = [];
  const pendingCloseInstruments: DailyDataQualityReport['pendingCloseInstruments'] = [];
  const missingDataFields: DailyDataQualityReport['missingDataFields'] = [];
  const duplicateRecords: DailyDataQualityReport['duplicateRecords'] = [];
  const stalePrices: DailyDataQualityReport['stalePrices'] = [];
  const failedCalculations: DailyDataQualityReport['failedCalculations'] = [];

  let expectedOpenCount = 0;
  let validCount = 0;
  let partialCount = 0;
  let unavailableCount = 0;

  for (const asset of EDGE_FINDER_ASSETS) {
    const spec = getInstrumentSessionSpec(asset.instrument, asset.assetClass);
    const dayStatus = getExchangeDayStatus(spec, reportDate);
    const matches = rowsByInstrument.get(asset.instrument.toUpperCase()) || [];

    if (!dayStatus.isTradingDay) {
      closedMarketInstruments.push({
        instrument: asset.instrument,
        assetClass: asset.assetClass,
        reason: dayStatus.reason,
        holidayName: dayStatus.holidayName
      });
      continue;
    }

    if (!isSessionCompleted(spec, reportDate, now)) {
      const closeUtc = getSessionCloseUtc(spec, reportDate);
      pendingCloseInstruments.push({
        instrument: asset.instrument,
        sessionCloseUtc: closeUtc ? closeUtc.toISOString() : null
      });
      continue;
    }

    expectedOpenCount++;

    if (matches.length === 0) {
      missingInstruments.push(asset.instrument);
      continue;
    }

    if (matches.length > 1) {
      duplicateRecords.push({
        snapshotDate: reportDate,
        instrument: asset.instrument,
        count: matches.length
      });
    }

    const row = matches[0];
    let parsedFlags: string[] = [];
    try {
      const parsed = JSON.parse(row.data_quality_flags || '[]');
      if (Array.isArray(parsed)) parsedFlags = parsed.map(String);
    } catch {
      parsedFlags = [];
    }

    if (row.data_quality_status === 'valid') validCount++;
    else if (row.data_quality_status === 'partial') partialCount++;
    else if (row.data_quality_status === 'unavailable') unavailableCount++;

    if (Number(row.is_stale_price) === 1 || row.data_quality_status === 'stale') {
      stalePrices.push({
        instrument: asset.instrument,
        priceSource: row.price_source ?? null,
        flags: parsedFlags
      });
    }

    const missingForRow: string[] = [];
    for (const f of REQUIRED_DATA_FIELDS) {
      if (row[f] === null || row[f] === undefined || row[f] === '') {
        missingForRow.push(f);
      }
    }
    if (missingForRow.length > 0) {
      missingDataFields.push({
        instrument: asset.instrument,
        missingFields: missingForRow
      });
    }

    if (
      row.data_quality_status === 'unavailable' ||
      row.close_price === null ||
      row.atr14 === null ||
      row.total_score === null ||
      row.scalp_score === null ||
      row.intraday_score === null ||
      row.swing_score === null
    ) {
      failedCalculations.push({
        instrument: asset.instrument,
        status: String(row.data_quality_status || 'unknown'),
        flags: parsedFlags
      });
    }
  }

  // Check overdue / missing forward observations across all v2 historical snapshots
  const missingForwardObservations: DailyDataQualityReport['missingForwardObservations'] = [];
  const pendingFwdRows = await queryDb<any>(
    `SELECT
      snapshot_date, instrument, asset_class,
      fwd_1d_status, fwd_1d_target_date,
      fwd_3d_status, fwd_3d_target_date,
      fwd_5d_status, fwd_5d_target_date,
      fwd_10d_status, fwd_10d_target_date
     FROM edge_finder_daily_snapshots
     WHERE schema_version = 'v2'
       AND validation_eligible = 1
       AND (
         fwd_1d_status IN ('pending', 'unavailable')
         OR fwd_3d_status IN ('pending', 'unavailable')
         OR fwd_5d_status IN ('pending', 'unavailable')
         OR fwd_10d_status IN ('pending', 'unavailable')
       )
     ORDER BY snapshot_date ASC, instrument ASC
     LIMIT 1000`
  );

  for (const r of pendingFwdRows) {
    const spec = getInstrumentSessionSpec(r.instrument, r.asset_class);
    for (const h of FORWARD_HORIZONS) {
      const st = r[`fwd_${h.key}_status`];
      const targetDate = r[`fwd_${h.key}_target_date`] || addTradingDays(spec, r.snapshot_date, h.days);
      if (st === 'unavailable') {
        missingForwardObservations.push({
          snapshotDate: r.snapshot_date,
          instrument: r.instrument,
          horizon: h.key,
          targetDate,
          status: 'unavailable'
        });
      } else if (st === 'pending' && isSessionCompleted(spec, targetDate, now)) {
        missingForwardObservations.push({
          snapshotDate: r.snapshot_date,
          instrument: r.instrument,
          horizon: h.key,
          targetDate,
          status: 'overdue_pending'
        });
      }
    }
  }

  const lastUpdateRow = await queryDb<{ last_captured: string | null }>(
    `SELECT MAX(captured_at) AS last_captured FROM edge_finder_daily_snapshots WHERE schema_version = 'v2'`
  ).catch(() => [{ last_captured: null }]);
  const lastSuccessfulUpdate = lastUpdateRow[0]?.last_captured ?? null;

  const discrepancies: string[] = [];
  if (missingInstruments.length > 0) {
    discrepancies.push(`${missingInstruments.length} open-session monitored instrument(s) missing snapshot on ${reportDate}: ${missingInstruments.slice(0, 10).join(', ')}`);
  }
  if (duplicateRecords.length > 0) {
    discrepancies.push(`${duplicateRecords.length} duplicate instrument record(s) detected on ${reportDate}.`);
  }
  if (stalePrices.length > 0) {
    discrepancies.push(`${stalePrices.length} instrument(s) flagged with stale/delayed prices on ${reportDate}.`);
  }
  if (failedCalculations.length > 0) {
    discrepancies.push(`${failedCalculations.length} instrument(s) failed core price/ATR/score calculations on ${reportDate}.`);
  }
  if (missingForwardObservations.length > 0) {
    discrepancies.push(`${missingForwardObservations.length} overdue or unavailable forward-performance observation(s) across v2 snapshots.`);
  }
  if (missingDataFields.length > 0) {
    discrepancies.push(`${missingDataFields.length} instrument(s) contain NULL optional/secondary data fields (no artificial zeros substituted).`);
  }

  const validationReady =
    expectedOpenCount > 0 &&
    missingInstruments.length === 0 &&
    duplicateRecords.length === 0 &&
    stalePrices.length === 0 &&
    failedCalculations.length === 0 &&
    missingForwardObservations.length === 0;

  const id = `dq_${reportDate}`;
  const report: DailyDataQualityReport = {
    id,
    reportDate,
    generatedAt,
    totalMonitored: EDGE_FINDER_ASSETS.length,
    expectedOpenCount,
    expectedClosedCount: closedMarketInstruments.length,
    pendingSessionCloseCount: pendingCloseInstruments.length,
    totalRecorded: dayRows.length,
    validCount,
    partialCount,
    stalePricesCount: stalePrices.length,
    unavailableCount,
    missingInstrumentsCount: missingInstruments.length,
    missingFieldsCount: missingDataFields.length,
    duplicateRecordsCount: duplicateRecords.length,
    missingForwardCount: missingForwardObservations.length,
    failedCalculationsCount: failedCalculations.length,
    validationReady,
    lastSuccessfulUpdate,
    missingInstruments,
    closedMarketInstruments,
    pendingCloseInstruments,
    missingDataFields,
    duplicateRecords,
    stalePrices,
    missingForwardObservations,
    failedCalculations,
    discrepancies,
    scoringNote: SCORING_IDENTITY_DOCUMENTATION
  };

  if (options?.persist !== false) {
    await queryDb(
      `INSERT INTO edge_finder_data_quality_reports (
        id, report_date, generated_at, total_monitored, total_recorded, valid_count,
        missing_instruments_count, missing_fields_count, duplicate_records_count,
        stale_prices_count, missing_forward_count, failed_calculations_count,
        validation_ready, last_successful_update, report_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET
        generated_at = excluded.generated_at,
        total_monitored = excluded.total_monitored,
        total_recorded = excluded.total_recorded,
        valid_count = excluded.valid_count,
        missing_instruments_count = excluded.missing_instruments_count,
        missing_fields_count = excluded.missing_fields_count,
        duplicate_records_count = excluded.duplicate_records_count,
        stale_prices_count = excluded.stale_prices_count,
        missing_forward_count = excluded.missing_forward_count,
        failed_calculations_count = excluded.failed_calculations_count,
        validation_ready = excluded.validation_ready,
        last_successful_update = excluded.last_successful_update,
        report_json = excluded.report_json`,
      [
        id,
        reportDate,
        generatedAt,
        report.totalMonitored,
        report.totalRecorded,
        report.validCount,
        report.missingInstrumentsCount,
        report.missingFieldsCount,
        report.duplicateRecordsCount,
        report.stalePricesCount,
        report.missingForwardCount,
        report.failedCalculationsCount,
        validationReady ? 1 : 0,
        lastSuccessfulUpdate,
        JSON.stringify(report)
      ]
    );
  }

  return report;
}

export async function getLatestDataQualityReports(limit = 14): Promise<DailyDataQualityReport[]> {
  await ensureResearchEngineTables();
  const rows = await queryDb<{ report_json: string }>(
    `SELECT report_json FROM edge_finder_data_quality_reports ORDER BY report_date DESC LIMIT ?`,
    [Math.max(1, Math.min(limit, 90))]
  ).catch(() => []);

  const reports: DailyDataQualityReport[] = [];
  for (const r of rows) {
    try {
      reports.push(JSON.parse(r.report_json));
    } catch {
      // ignore malformed
    }
  }
  return reports;
}

// ── Deterministic Statistical Rollup & Self-Healing Analyzer ──────────────────

function computePearsonStat(xs: number[], ys: number[]): { r: number | null; p: number | null } {
  const n = Math.min(xs.length, ys.length);
  if (n < 5) return { r: null, p: null };
  let sumX = 0, sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const mx = sumX / n;
  const my = sumY / n;
  let num = 0, denX = 0, denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const denom = Math.sqrt(denX * denY);
  if (denom <= 1e-12) return { r: null, p: null };
  const r = Math.max(-0.9999, Math.min(0.9999, num / denom));
  const t = r * Math.sqrt((n - 2) / (1 - r * r));
  const p = studentTTwoSidedPValue(t, n - 2);
  return { r: roundNum(r, 4), p: roundNum(p, 5) };
}

export async function computeResearchSummaryRollup(params: {
  periodType: 'daily' | 'weekly' | 'monthly';
  periodStart: string;
  periodEnd: string;
}): Promise<ResearchRollupSummary> {
  await ensureResearchEngineTables();
  const { periodType, periodStart, periodEnd } = params;

  const rows = await queryDb<any>(
    `SELECT
      setup_id, instrument, market, trading_style, strategy_id, bias,
      exit_state, exit_reason, realized_r, conviction_score,
      c_category, c_total, c_scalp, c_intraday, c_swing, c_cot, c_retail, c_trend, c_fundamental, c_adr_pct,
      bias_flipped
     FROM signal_research_vectors
     WHERE created_at >= ? AND created_at <= ?`,
    [periodStart, periodEnd]
  );

  const resolved = rows.filter((r) => r.realized_r !== null && r.realized_r !== undefined);
  const expiredOrInv = rows.filter(
    (r) => r.exit_state === 'invalidated' || r.exit_state === 'superseded' || r.exit_state === 'expired'
  );

  const wins = resolved.filter((r) => Number(r.realized_r) > 0);
  const losses = resolved.filter((r) => Number(r.realized_r) < 0);
  const totalRealizedR = roundNum(resolved.reduce((s, r) => s + Number(r.realized_r), 0), 2);
  const expectancyR = resolved.length > 0 ? roundNum(totalRealizedR / resolved.length, 3) : 0;
  const winRatePct = resolved.length > 0 ? roundNum((wins.length / resolved.length) * 100, 1) : 0;

  const lossesWithFlip = losses.filter((r) => r.bias_flipped !== null && r.bias_flipped !== undefined);
  const winsWithFlip = wins.filter((r) => r.bias_flipped !== null && r.bias_flipped !== undefined);
  const biasFlippedLossRatePct =
    lossesWithFlip.length > 0
      ? roundNum((lossesWithFlip.filter((r) => Number(r.bias_flipped) === 1).length / lossesWithFlip.length) * 100, 1)
      : null;
  const biasFlippedWinRatePct =
    winsWithFlip.length > 0
      ? roundNum((winsWithFlip.filter((r) => Number(r.bias_flipped) === 1).length / winsWithFlip.length) * 100, 1)
      : null;

  const featureSpecs: Array<{ label: string; col: string; signed: boolean }> = [
    { label: 'total_score', col: 'c_total', signed: true },
    { label: 'intraday_score', col: 'c_intraday', signed: true },
    { label: 'scalp_score', col: 'c_scalp', signed: true },
    { label: 'swing_score', col: 'c_swing', signed: true },
    { label: 'cot_score', col: 'c_cot', signed: true },
    { label: 'retail_score', col: 'c_retail', signed: true },
    { label: 'trend_score', col: 'c_trend', signed: true },
    { label: 'fundamental_score', col: 'c_fundamental', signed: true },
    { label: 'adr_pct', col: 'c_adr_pct', signed: false },
    { label: 'conviction_score', col: 'conviction_score', signed: false }
  ];

  const featureCorrelations: FeatureCorrelationStat[] = featureSpecs.map((spec) => {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const r of resolved) {
      const val = safeNum(r[spec.col]);
      if (val === null) continue;
      const sign = spec.signed ? (String(r.bias).toLowerCase() === 'short' ? -1 : 1) : 1;
      xs.push(val * sign);
      ys.push(Number(r.realized_r));
    }
    const { r, p } = computePearsonStat(xs, ys);
    return { feature: spec.label, n: xs.length, pearsonR: r, pValue: p };
  });

  const segMap = new Map<string, { market: string; tradingStyle: string; category: string; rs: number[]; wins: number }>();
  for (const r of resolved) {
    const market = String(r.market || 'unknown');
    const tradingStyle = String(r.trading_style || 'INTRADAY');
    const category = String(r.c_category || 'UNCLASSIFIED');
    const key = `${market}|${tradingStyle}|${category}`;
    let entry = segMap.get(key);
    if (!entry) {
      entry = { market, tradingStyle, category, rs: [], wins: 0 };
      segMap.set(key, entry);
    }
    const rVal = Number(r.realized_r);
    entry.rs.push(rVal);
    if (rVal > 0) entry.wins++;
  }

  const segmentBreakdown = Array.from(segMap.values())
    .map((s) => {
      const tot = roundNum(s.rs.reduce((a, b) => a + b, 0), 2);
      return {
        market: s.market,
        tradingStyle: s.tradingStyle,
        category: s.category,
        n: s.rs.length,
        wins: s.wins,
        winRatePct: roundNum((s.wins / s.rs.length) * 100, 1),
        expectancyR: roundNum(tot / s.rs.length, 3),
        totalR: tot
      };
    })
    .sort((a, b) => b.totalR - a.totalR);

  const alerts: SelfHealingAlert[] = [];
  for (const seg of segmentBreakdown) {
    if (seg.n >= 15 && seg.expectancyR < -0.15) {
      const entry = segMap.get(`${seg.market}|${seg.tradingStyle}|${seg.category}`)!;
      const mean = seg.expectancyR;
      const variance = entry.rs.reduce((acc, v) => acc + (v - mean) ** 2, 0) / Math.max(entry.rs.length - 1, 1);
      const se = Math.sqrt(variance / entry.rs.length);
      const pVal = se > 0 ? roundNum(studentTTwoSidedPValue(mean / se, entry.rs.length - 1), 5) : null;
      if (pVal !== null && pVal < 0.1) {
        alerts.push({
          id: `neg_seg_${seg.market}_${seg.tradingStyle}_${seg.category}`,
          severity: pVal < 0.05 ? 'HIGH' : 'MEDIUM',
          scope: `${seg.market.toUpperCase()} · ${seg.tradingStyle} · ${seg.category}`,
          metric: `Expectancy ${seg.expectancyR}R (${seg.winRatePct}% WR, ${seg.totalR}R total)`,
          sampleSize: seg.n,
          pValue: pVal,
          message: `Segment is statistically underperforming (${seg.totalR}R across ${seg.n} trades, p=${pVal}).`,
          suggestedLever: `Consider tightening EdgeFinder score threshold or gating ${seg.category} on ${seg.market.toUpperCase()} ${seg.tradingStyle}.`
        });
      }
    }
  }

  for (const fc of featureCorrelations) {
    if (fc.n >= 20 && fc.pearsonR !== null && fc.pValue !== null && fc.pValue < 0.05 && fc.pearsonR >= 0.15) {
      alerts.push({
        id: `pos_feat_${fc.feature}`,
        severity: 'INFO',
        scope: `Feature: ${fc.feature}`,
        metric: `r = +${fc.pearsonR} (p = ${fc.pValue})`,
        sampleSize: fc.n,
        pValue: fc.pValue,
        message: `${fc.feature} shows statistically significant positive correlation with realized R.`,
        suggestedLever: `Use ${fc.feature} as a primary ranking / top-signal highlight lever.`
      });
    }
  }

  const id = `${periodType}_${periodStart.slice(0, 10)}_${periodEnd.slice(0, 10)}`;
  const generatedAt = new Date().toISOString();
  const summary: ResearchRollupSummary = {
    id,
    periodType,
    periodStart,
    periodEnd,
    generatedAt,
    totalSignals: rows.length,
    resolvedSignals: resolved.length,
    expiredOrInvalidatedSignals: expiredOrInv.length,
    winRatePct,
    expectancyR,
    totalRealizedR,
    biasFlippedLossRatePct,
    biasFlippedWinRatePct,
    featureCorrelations,
    segmentBreakdown,
    alerts
  };

  await queryDb(
    `INSERT INTO research_summary_rollups (
      id, period_type, period_start, period_end, generated_at, total_signals, resolved_signals, summary_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET
      generated_at = excluded.generated_at,
      total_signals = excluded.total_signals,
      resolved_signals = excluded.resolved_signals,
      summary_json = excluded.summary_json`,
    [id, periodType, periodStart, periodEnd, generatedAt, rows.length, resolved.length, JSON.stringify(summary)]
  );

  return summary;
}

export async function getResearchSummaryOverview(): Promise<{
  counts: {
    signalVectors: number;
    dailyMatrixRows: number;
    v2MatrixRows: number;
    legacyMatrixRows: number;
    distinctMatrixDays: number;
    distinctV2Days: number;
    rollups: number;
  };
  latestRollups: Record<'daily' | 'weekly' | 'monthly', ResearchRollupSummary | null>;
  latestDataQualityReport: DailyDataQualityReport | null;
  scoringNote: string;
}> {
  await ensureResearchEngineTables();
  const [vecCnt, matCnt, v2Cnt, rollupRows, dqReports] = await Promise.all([
    queryDb<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM signal_research_vectors`).catch(() => [{ cnt: 0 }]),
    queryDb<{ cnt: number; days: number }>(
      `SELECT COUNT(*) AS cnt, COUNT(DISTINCT snapshot_date) AS days FROM edge_finder_daily_snapshots`
    ).catch(() => [{ cnt: 0, days: 0 }]),
    queryDb<{ cnt: number; days: number }>(
      `SELECT COUNT(*) AS cnt, COUNT(DISTINCT snapshot_date) AS days FROM edge_finder_daily_snapshots WHERE schema_version = 'v2'`
    ).catch(() => [{ cnt: 0, days: 0 }]),
    queryDb<{ period_type: string; summary_json: string }>(
      `SELECT period_type, summary_json FROM research_summary_rollups ORDER BY period_start DESC LIMIT 12`
    ).catch(() => []),
    getLatestDataQualityReports(1)
  ]);

  const latestRollups: Record<'daily' | 'weekly' | 'monthly', ResearchRollupSummary | null> = {
    daily: null,
    weekly: null,
    monthly: null
  };

  for (const r of rollupRows) {
    const pt = r.period_type as 'daily' | 'weekly' | 'monthly';
    if ((pt === 'daily' || pt === 'weekly' || pt === 'monthly') && !latestRollups[pt]) {
      try {
        latestRollups[pt] = JSON.parse(r.summary_json);
      } catch {
        // ignore malformed json
      }
    }
  }

  const totalMat = Number(matCnt[0]?.cnt || 0);
  const v2Mat = Number(v2Cnt[0]?.cnt || 0);

  return {
    counts: {
      signalVectors: Number(vecCnt[0]?.cnt || 0),
      dailyMatrixRows: totalMat,
      v2MatrixRows: v2Mat,
      legacyMatrixRows: Math.max(0, totalMat - v2Mat),
      distinctMatrixDays: Number(matCnt[0]?.days || 0),
      distinctV2Days: Number(v2Cnt[0]?.days || 0),
      rollups: rollupRows.length
    },
    latestRollups,
    latestDataQualityReport: dqReports[0] ?? null,
    scoringNote: SCORING_IDENTITY_DOCUMENTATION
  };
}

// ── Streaming, Egress-Safe CSV / NDJSON Exports ───────────────────────────────

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

export function validateExportDateRange(
  fromStr?: string,
  untilStr?: string,
  maxDays = 90
): {
  fromIso: string;
  untilIso: string;
  fromDate: string;
  untilDate: string;
} {
  const now = new Date();
  const defaultUntil = now.toISOString().slice(0, 10);
  const defaultFrom = new Date(now.getTime() - Math.min(30, maxDays) * 86_400_000).toISOString().slice(0, 10);

  const fromDate = fromStr && /^\d{4}-\d{2}-\d{2}$/.test(fromStr) ? fromStr : defaultFrom;
  const untilDate = untilStr && /^\d{4}-\d{2}-\d{2}$/.test(untilStr) ? untilStr : defaultUntil;

  const fromMs = new Date(`${fromDate}T00:00:00.000Z`).getTime();
  const untilMs = new Date(`${untilDate}T23:59:59.999Z`).getTime();
  if (!Number.isFinite(fromMs) || !Number.isFinite(untilMs) || fromMs > untilMs) {
    throw new Error('Invalid date range: `from` must be <= `until` (YYYY-MM-DD).');
  }
  const spanDays = (untilMs - fromMs) / 86_400_000;
  if (spanDays > maxDays + 5) {
    throw new Error(`Date range too large: maximum ${maxDays} days per export to protect egress and Render memory.`);
  }

  return {
    fromIso: `${fromDate}T00:00:00.000Z`,
    untilIso: `${untilDate}T23:59:59.999Z`,
    fromDate,
    untilDate
  };
}

const SIGNAL_EXPORT_COLUMNS = [
  'setup_id', 'source_table', 'instrument', 'resolved_instrument', 'market', 'trading_style',
  'strategy_id', 'bias', 'killzone_origin', 'created_at', 'delivered_at', 'entry_triggered_at',
  'exit_at', 'exit_state', 'exit_reason',
  'conviction_score', 'liquidity_score', 'atr14', 'curve_location', 'formation', 'trend_ltf',
  'entry_matrix_rank', 'entry_priority_score', 'r_multiple_1', 'r_multiple_2',
  'c_category', 'c_total', 'c_scalp', 'c_intraday', 'c_swing', 'c_cot', 'c_cot_idx52w', 'c_cot_zscore52w',
  'c_retail', 'c_retail_long_pct', 'c_trend', 'c_fundamental', 'c_seasonality', 'c_manna_flow',
  'c_adr_pct', 'c_mtf7_aligned', 'c_aligned_3tf',
  'realized_r', 'mae', 'mfe', 'bars_held', 'duration_min', 'was_runner',
  'x_category', 'x_total', 'x_scalp', 'x_intraday', 'x_swing', 'x_cot', 'x_retail', 'x_trend',
  'x_fundamental', 'x_adr_pct', 'x_mtf7_aligned', 'delta_total', 'bias_flipped'
] as const;

export async function streamResearchVectorsExport(
  res: Response,
  options: { from?: string; until?: string; format?: 'csv' | 'ndjson'; market?: string; style?: string }
): Promise<void> {
  await ensureResearchEngineTables();
  const { fromIso, untilIso, fromDate, untilDate } = validateExportDateRange(options.from, options.until, 90);
  const format = options.format === 'ndjson' ? 'ndjson' : 'csv';

  const whereParts = ['created_at >= ?', 'created_at <= ?'];
  const params: any[] = [fromIso, untilIso];
  if (options.market && options.market !== 'all') {
    whereParts.push('market = ?');
    params.push(options.market.toLowerCase());
  }
  if (options.style && options.style !== 'all') {
    whereParts.push('trading_style = ?');
    params.push(options.style.toUpperCase());
  }

  const ext = format === 'ndjson' ? 'ndjson' : 'csv';
  res.setHeader('Content-Type', format === 'ndjson' ? 'application/x-ndjson; charset=utf-8' : 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="manna_signal_research_${fromDate}_to_${untilDate}.${ext}"`);

  if (format === 'csv') {
    res.write(`${SIGNAL_EXPORT_COLUMNS.join(',')}\n`);
  }

  const pageSize = 200;
  let offset = 0;
  const selectCols = SIGNAL_EXPORT_COLUMNS.join(', ');

  while (true) {
    const batch = await queryDb<Record<string, any>>(
      `SELECT ${selectCols}
       FROM signal_research_vectors
       WHERE ${whereParts.join(' AND ')}
       ORDER BY created_at ASC
       LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    );
    if (batch.length === 0) break;

    let chunk = '';
    for (const row of batch) {
      if (format === 'ndjson') {
        chunk += `${JSON.stringify(row)}\n`;
      } else {
        chunk += `${SIGNAL_EXPORT_COLUMNS.map((c) => escapeCsvCell(row[c])).join(',')}\n`;
      }
    }
    res.write(chunk);
    if (batch.length < pageSize) break;
    offset += pageSize;
  }

  res.end();
}

/**
 * Fixed, stable CSV/NDJSON column schema for EdgeFinder Historical Daily Matrix exports.
 * Column names and order are locked so downstream validation pipelines never break across exports.
 * Note: `total_score` and `swing_score` are both retained and intentionally identical under
 * the current EdgeFinder scoring methodology.
 */
export const MATRIX_EXPORT_COLUMNS = [
  // Identity, exchange session & timestamps
  'snapshot_date', 'captured_at', 'session_close_utc', 'candle_timestamp',
  'instrument', 'display_name', 'asset_class', 'category', 'exchange_code', 'market_session',
  // Schema version, validation eligibility, source & data-quality indicators
  'schema_version', 'validation_eligible', 'market_status', 'data_quality_status', 'data_quality_flags',
  'is_stale_price', 'price_source', 'price_provider', 'price_retrieved_at',
  'intraday_source', 'cot_source', 'macro_source', 'seasonality_source',
  // Market data
  'close_price', 'atr14', 'atr_pct', 'day_range_pct_of_atr', 'volatility_percentile_30d',
  // Scoring components (untouched EdgeFinder methodology)
  'total_score', 'scalp_score', 'intraday_score', 'swing_score',
  'aligned_3tf', 'aligned_count_3tf', 'mtf7_aligned',
  'cot_score', 'cot_long_pct', 'cot_idx52w', 'cot_zscore52w', 'cot_report_date',
  'retail_score', 'retail_long_pct', 'trend_score', 'fundamental_score', 'seasonality_score', 'manna_flow_score',
  // Forward performance tracking (1, 3, 5, 10 trading days — raw % & original-ATR normalized)
  'fwd_1d_pct', 'fwd_1d_atr', 'fwd_1d_status', 'fwd_1d_target_date', 'fwd_1d_close_price', 'fwd_1d_locked_at',
  'fwd_3d_pct', 'fwd_3d_atr', 'fwd_3d_status', 'fwd_3d_target_date', 'fwd_3d_close_price', 'fwd_3d_locked_at',
  'fwd_5d_pct', 'fwd_5d_atr', 'fwd_5d_status', 'fwd_5d_target_date', 'fwd_5d_close_price', 'fwd_5d_locked_at',
  'fwd_10d_pct', 'fwd_10d_atr', 'fwd_10d_status', 'fwd_10d_target_date', 'fwd_10d_close_price', 'fwd_10d_locked_at'
] as const;

export async function streamDailyMatrixExport(
  res: Response,
  options: {
    from?: string;
    until?: string;
    format?: 'csv' | 'ndjson';
    includeLegacy?: boolean;
    onlyValidationEligible?: boolean;
    allHistory?: boolean;
  }
): Promise<void> {
  await ensureResearchEngineTables();
  const format = options.format === 'ndjson' ? 'ndjson' : 'csv';
  const ext = format === 'ndjson' ? 'ndjson' : 'csv';

  const whereParts: string[] = [];
  const params: any[] = [];
  let fileLabel = 'all_history';

  if (!options.allHistory) {
    // Allow up to 400 days (12+ months) in a single streamed export
    const { fromDate, untilDate } = validateExportDateRange(options.from, options.until, 400);
    whereParts.push('snapshot_date >= ?', 'snapshot_date <= ?');
    params.push(fromDate, untilDate);
    fileLabel = `${fromDate}_to_${untilDate}`;
  }

  if (!options.includeLegacy) {
    whereParts.push(`schema_version = 'v2'`);
  }
  if (options.onlyValidationEligible) {
    whereParts.push(`validation_eligible = 1`);
  }

  const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(' AND ')}` : '';

  res.setHeader('Content-Type', format === 'ndjson' ? 'application/x-ndjson; charset=utf-8' : 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="edgefinder_daily_matrix_${fileLabel}.${ext}"`);

  if (format === 'csv') {
    res.write(`${MATRIX_EXPORT_COLUMNS.join(',')}\n`);
  }

  const pageSize = 250;
  let offset = 0;
  const selectCols = MATRIX_EXPORT_COLUMNS.join(', ');

  while (true) {
    const batch = await queryDb<Record<string, any>>(
      `SELECT ${selectCols}
       FROM edge_finder_daily_snapshots
       ${whereClause}
       ORDER BY snapshot_date ASC, market_session ASC, instrument ASC
       LIMIT ? OFFSET ?`,
      [...params, pageSize, offset]
    );
    if (batch.length === 0) break;

    let chunk = '';
    for (const row of batch) {
      const normalizedRow: Record<string, any> = {
        ...row,
        validation_eligible: row.validation_eligible === 1 || row.validation_eligible === true ? true : false,
        is_stale_price: row.is_stale_price === 1 || row.is_stale_price === true ? true : false,
        aligned_3tf:
          row.aligned_3tf === null || row.aligned_3tf === undefined
            ? null
            : row.aligned_3tf === 1 || row.aligned_3tf === true
            ? true
            : false
      };
      if (format === 'ndjson') {
        chunk += `${JSON.stringify(normalizedRow)}\n`;
      } else {
        chunk += `${MATRIX_EXPORT_COLUMNS.map((c) => escapeCsvCell(normalizedRow[c])).join(',')}\n`;
      }
    }
    res.write(chunk);
    if (batch.length < pageSize) break;
    offset += pageSize;
  }

  res.end();
}

// ── Low-Overhead Background Scheduler (Exchange-Session Aware) ────────────────

let researchSchedulerTimer: NodeJS.Timeout | null = null;
let lastDailyRollupDate: string | null = null;
let lastWeeklyRollupKey: string | null = null;
let lastMonthlyRollupKey: string | null = null;

async function runResearchSchedulerTick(): Promise<void> {
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);

  // 1. Exchange-aware immutable snapshot capture for all 56 monitored instruments
  //    Each asset is captured ONCE right after its own exchange session closes (CBOT grains 13:20 CT,
  //    FX & CME/COMEX/NYMEX 17:00 ET / 16:00 CT, Crypto 00:00 UTC) + trading-day forward resolution + DQ report.
  try {
    const res = await captureDailyEdgeFinderMatrixSnapshot({ now, resolveForwardReturns: true });
    if (res.assetsCaptured > 0 || res.forwardBackfilled > 0) {
      await generateDailyDataQualityReport({ reportDate: res.snapshotDate, now, persist: true });
    }
  } catch {
    // Retry cleanly on next 15m tick
  }

  // 2. Daily signal vector rollup (once per UTC day)
  if (lastDailyRollupDate !== todayStr) {
    try {
      await computeResearchSummaryRollup({
        periodType: 'daily',
        periodStart: `${todayStr}T00:00:00.000Z`,
        periodEnd: `${todayStr}T23:59:59.999Z`
      });
      lastDailyRollupDate = todayStr;
    } catch {
      // Retry next tick
    }
  }

  // 3. Weekly rolling 7-day rollup
  const weekStart = new Date(now.getTime() - 7 * 86_400_000).toISOString().slice(0, 10);
  const weekKey = `${todayStr.slice(0, 7)}_w${Math.ceil(now.getUTCDate() / 7)}`;
  if (lastWeeklyRollupKey !== weekKey) {
    try {
      await computeResearchSummaryRollup({
        periodType: 'weekly',
        periodStart: `${weekStart}T00:00:00.000Z`,
        periodEnd: `${todayStr}T23:59:59.999Z`
      });
      lastWeeklyRollupKey = weekKey;
    } catch {
      // Retry next tick
    }
  }

  // 4. Monthly rolling 30-day rollup
  const monthKey = `${todayStr.slice(0, 7)}_${todayStr.slice(8, 10)}`;
  if (lastMonthlyRollupKey !== monthKey) {
    try {
      const monthStart = new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
      await computeResearchSummaryRollup({
        periodType: 'monthly',
        periodStart: `${monthStart}T00:00:00.000Z`,
        periodEnd: `${todayStr}T23:59:59.999Z`
      });
      lastMonthlyRollupKey = monthKey;
    } catch {
      // Retry next tick
    }
  }
}

export function startResearchEngineScheduler(): void {
  if (process.env.NODE_ENV === 'test' || researchSchedulerTimer) return;
  // Wait 90s after boot so EdgeFinder snapshotCache & daily candles are warm
  setTimeout(() => {
    void runResearchSchedulerTick().catch(() => {});
  }, 90_000);
  // Poll every 15 minutes so CBOT Grains (13:30 CT), FX/CME/COMEX/NYMEX (17:10 ET),
  // and Crypto (00:05 UTC) each capture promptly after their official session close
  researchSchedulerTimer = setInterval(() => {
    void runResearchSchedulerTick().catch(() => {});
  }, 15 * 60_000);
}

export function stopResearchEngineScheduler(): void {
  if (researchSchedulerTimer) {
    clearInterval(researchSchedulerTimer);
    researchSchedulerTimer = null;
  }
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}

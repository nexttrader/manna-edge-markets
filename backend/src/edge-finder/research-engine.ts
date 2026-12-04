import type { Response } from 'express';
import { queryDb } from '../db/database';
import {
  AssetEdgeScorecard,
  buildEdgeFinderSnapshot,
  getCachedEdgeFinderScorecardSync,
  resolveEdgeFinderInstrument
} from './edge-finder-service';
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
      captured_at TEXT NOT NULL,
      asset_class TEXT NOT NULL,
      category TEXT,
      close_price REAL NOT NULL,
      atr14 REAL,
      atr_pct REAL,
      day_range_pct_of_atr REAL,
      volatility_pct_30d REAL,
      total_score REAL NOT NULL,
      scalp_score REAL NOT NULL,
      intraday_score REAL NOT NULL,
      swing_score REAL NOT NULL,
      aligned_3tf INTEGER NOT NULL DEFAULT 0,
      aligned_count_3tf INTEGER NOT NULL DEFAULT 0,
      mtf7_aligned INTEGER NOT NULL DEFAULT 0,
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
      fwd_1d_atr REAL,
      fwd_3d_atr REAL,
      fwd_5d_atr REAL,
      PRIMARY KEY (snapshot_date, instrument)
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

  const indexes = [
    `CREATE INDEX IF NOT EXISTS idx_srv_created_at ON signal_research_vectors(created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_srv_market_style_created ON signal_research_vectors(market, trading_style, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_srv_exit_at ON signal_research_vectors(exit_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_efds_date ON edge_finder_daily_snapshots(snapshot_date DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_efds_instrument_date ON edge_finder_daily_snapshots(instrument, snapshot_date DESC)`,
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

function roundNum(val: number, decimals = 3): number {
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
  return {
    category: cls.categoryKey,
    total: safeNum(sc.totalScore),
    scalp: safeNum(sc.timeframes?.SCALP?.score ?? sc.totalScore),
    intraday: safeNum(sc.timeframes?.INTRADAY?.score ?? sc.totalScore),
    swing: safeNum(sc.timeframes?.SWING?.score ?? sc.totalScore),
    cot: safeNum(sc.cotScore),
    cotIdx52w: safeNum(sc.cot?.cotIndex52w),
    cotZScore52w: safeNum(sc.cot?.cotZScore52w),
    retail: safeNum(sc.retailScore),
    retailLongPct: safeNum(sc.retailSentiment?.longPct),
    trend: safeNum(sc.trendScore),
    fundamental: safeNum(sc.fundamentalScore),
    seasonality: safeNum(sc.seasonalityScore),
    mannaFlow: safeNum(sc.mannaFlowScore),
    adrPct: safeNum(sc.technical?.dayRangePctOfAtr),
    mtf7Aligned: safeNum(sc.technical?.mtfAlignment?.alignedCount),
    aligned3tf: sc.timeframeConfluence?.allAligned ? 1 : 0
  };
}

// ── Non-Blocking Buffered Write Queue ─────────────────────────────────────────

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

/**
 * Synchronously captures creation state vector from in-memory EdgeFinder snapshotCache (<0.1ms)
 * and queues a non-blocking batched DB write so signal delivery latency is unaffected.
 */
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

/**
 * Synchronously captures outcome/expiration EdgeFinder state vector from in-memory snapshotCache
 * and queues a non-blocking DB update.
 */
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

// ── Daily 56-Asset Matrix Snapshot & Forward ATR Return Backfill ──────────────

export async function captureDailyEdgeFinderMatrixSnapshot(options?: {
  snapshotDate?: string;
  scorecards?: AssetEdgeScorecard[];
}): Promise<{ snapshotDate: string; assetsCaptured: number; forwardBackfilled: number }> {
  await ensureResearchEngineTables();
  const now = new Date();
  const snapshotDate = options?.snapshotDate || now.toISOString().slice(0, 10);
  const capturedAt = now.toISOString();

  let scorecards = options?.scorecards;
  if (!scorecards) {
    const snap = await buildEdgeFinderSnapshot(false);
    scorecards = snap.scorecards || [];
  }

  let assetsCaptured = 0;
  const priceByInstrument = new Map<string, number>();

  for (const sc of scorecards) {
    if (!sc.instrument || !Number.isFinite(sc.currentPrice) || sc.currentPrice <= 0) continue;
    priceByInstrument.set(sc.instrument, sc.currentPrice);

    await queryDb(
      `INSERT INTO edge_finder_daily_snapshots (
        snapshot_date, instrument, captured_at, asset_class, category,
        close_price, atr14, atr_pct, day_range_pct_of_atr, volatility_pct_30d,
        total_score, scalp_score, intraday_score, swing_score,
        aligned_3tf, aligned_count_3tf, mtf7_aligned,
        cot_score, cot_long_pct, cot_idx52w, cot_zscore52w, cot_report_date,
        retail_score, retail_long_pct, trend_score, fundamental_score, seasonality_score, manna_flow_score
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
      )
      ON CONFLICT (snapshot_date, instrument) DO UPDATE SET
        captured_at = excluded.captured_at,
        close_price = excluded.close_price,
        atr14 = excluded.atr14,
        atr_pct = excluded.atr_pct,
        day_range_pct_of_atr = excluded.day_range_pct_of_atr,
        volatility_pct_30d = excluded.volatility_pct_30d,
        total_score = excluded.total_score,
        scalp_score = excluded.scalp_score,
        intraday_score = excluded.intraday_score,
        swing_score = excluded.swing_score,
        aligned_3tf = excluded.aligned_3tf,
        aligned_count_3tf = excluded.aligned_count_3tf,
        mtf7_aligned = excluded.mtf7_aligned,
        cot_score = excluded.cot_score,
        cot_long_pct = excluded.cot_long_pct,
        cot_idx52w = excluded.cot_idx52w,
        cot_zscore52w = excluded.cot_zscore52w,
        cot_report_date = excluded.cot_report_date,
        retail_score = excluded.retail_score,
        retail_long_pct = excluded.retail_long_pct,
        trend_score = excluded.trend_score,
        fundamental_score = excluded.fundamental_score,
        seasonality_score = excluded.seasonality_score,
        manna_flow_score = excluded.manna_flow_score`,
      [
        snapshotDate,
        sc.instrument,
        capturedAt,
        sc.assetClass,
        sc.category || null,
        sc.currentPrice,
        safeNum(sc.technical?.atr14),
        safeNum(sc.technical?.atrPct),
        safeNum(sc.technical?.dayRangePctOfAtr),
        safeNum(sc.technical?.volatilityPercentile30d),
        sc.totalScore,
        sc.timeframes?.SCALP?.score ?? sc.totalScore,
        sc.timeframes?.INTRADAY?.score ?? sc.totalScore,
        sc.timeframes?.SWING?.score ?? sc.totalScore,
        sc.timeframeConfluence?.allAligned ? 1 : 0,
        sc.timeframeConfluence?.alignedCount ?? 0,
        sc.technical?.mtfAlignment?.alignedCount ?? 0,
        safeNum(sc.cotScore),
        safeNum(sc.cot?.longPct),
        safeNum(sc.cot?.cotIndex52w),
        safeNum(sc.cot?.cotZScore52w),
        sc.cot?.reportDate || null,
        safeNum(sc.retailScore),
        safeNum(sc.retailSentiment?.longPct),
        safeNum(sc.trendScore),
        safeNum(sc.fundamentalScore),
        safeNum(sc.seasonalityScore),
        safeNum(sc.mannaFlowScore)
      ]
    );
    assetsCaptured++;
  }

  // Backfill forward ATR-normalized returns for prior snapshots (1d, 3d, 5d ago)
  let forwardBackfilled = 0;
  const priorRows = await queryDb<{
    snapshot_date: string;
    instrument: string;
    close_price: number;
    atr14: number | null;
    fwd_1d_atr: number | null;
    fwd_3d_atr: number | null;
    fwd_5d_atr: number | null;
  }>(
    `SELECT snapshot_date, instrument, close_price, atr14, fwd_1d_atr, fwd_3d_atr, fwd_5d_atr
     FROM edge_finder_daily_snapshots
     WHERE snapshot_date < ?
       AND (fwd_1d_atr IS NULL OR fwd_3d_atr IS NULL OR fwd_5d_atr IS NULL)
     ORDER BY snapshot_date DESC
     LIMIT 600`,
    [snapshotDate]
  );

  const curDateMs = new Date(`${snapshotDate}T00:00:00Z`).getTime();
  for (const r of priorRows) {
    const curPrice = priceByInstrument.get(r.instrument);
    const atr = Number(r.atr14 || 0);
    if (!curPrice || atr <= 0) continue;
    const rowMs = new Date(`${r.snapshot_date}T00:00:00Z`).getTime();
    const diffDays = Math.round((curDateMs - rowMs) / 86_400_000);
    if (diffDays <= 0) continue;

    const atrMove = roundNum((curPrice - Number(r.close_price)) / atr, 3);
    const next1 = r.fwd_1d_atr === null && diffDays >= 1 ? atrMove : r.fwd_1d_atr;
    const next3 = r.fwd_3d_atr === null && diffDays >= 3 ? atrMove : r.fwd_3d_atr;
    const next5 = r.fwd_5d_atr === null && diffDays >= 5 ? atrMove : r.fwd_5d_atr;

    if (next1 !== r.fwd_1d_atr || next3 !== r.fwd_3d_atr || next5 !== r.fwd_5d_atr) {
      await queryDb(
        `UPDATE edge_finder_daily_snapshots
         SET fwd_1d_atr = ?, fwd_3d_atr = ?, fwd_5d_atr = ?
         WHERE snapshot_date = ? AND instrument = ?`,
        [next1, next3, next5, r.snapshot_date, r.instrument]
      );
      forwardBackfilled++;
    }
  }

  return { snapshotDate, assetsCaptured, forwardBackfilled };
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

  // Bias-flip rate on losses vs wins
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

  // Feature correlations (EdgeFinder scores signed by trade direction)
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

  // Segment breakdown by (market, trading_style, c_category)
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

  // Deterministic self-healing alerts (shadow recommendations — never auto-mutates live strategy)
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
    distinctMatrixDays: number;
    rollups: number;
  };
  latestRollups: Record<'daily' | 'weekly' | 'monthly', ResearchRollupSummary | null>;
}> {
  await ensureResearchEngineTables();
  const [vecCnt, matCnt, rollupRows] = await Promise.all([
    queryDb<{ cnt: number }>(`SELECT COUNT(*) AS cnt FROM signal_research_vectors`).catch(() => [{ cnt: 0 }]),
    queryDb<{ cnt: number; days: number }>(
      `SELECT COUNT(*) AS cnt, COUNT(DISTINCT snapshot_date) AS days FROM edge_finder_daily_snapshots`
    ).catch(() => [{ cnt: 0, days: 0 }]),
    queryDb<{ period_type: string; summary_json: string }>(
      `SELECT period_type, summary_json FROM research_summary_rollups ORDER BY period_start DESC LIMIT 12`
    ).catch(() => [])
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

  return {
    counts: {
      signalVectors: Number(vecCnt[0]?.cnt || 0),
      dailyMatrixRows: Number(matCnt[0]?.cnt || 0),
      distinctMatrixDays: Number(matCnt[0]?.days || 0),
      rollups: rollupRows.length
    },
    latestRollups
  };
}

// ── Streaming, Egress-Safe CSV / NDJSON Exports ───────────────────────────────

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

export function validateExportDateRange(fromStr?: string, untilStr?: string): {
  fromIso: string;
  untilIso: string;
  fromDate: string;
  untilDate: string;
} {
  const now = new Date();
  const defaultUntil = now.toISOString().slice(0, 10);
  const defaultFrom = new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);

  const fromDate = fromStr && /^\d{4}-\d{2}-\d{2}$/.test(fromStr) ? fromStr : defaultFrom;
  const untilDate = untilStr && /^\d{4}-\d{2}-\d{2}$/.test(untilStr) ? untilStr : defaultUntil;

  const fromMs = new Date(`${fromDate}T00:00:00.000Z`).getTime();
  const untilMs = new Date(`${untilDate}T23:59:59.999Z`).getTime();
  if (!Number.isFinite(fromMs) || !Number.isFinite(untilMs) || fromMs > untilMs) {
    throw new Error('Invalid date range: `from` must be <= `until` (YYYY-MM-DD).');
  }
  const spanDays = (untilMs - fromMs) / 86_400_000;
  if (spanDays > 95) {
    throw new Error('Date range too large: maximum 90 days per export to protect egress and Render memory.');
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
  const { fromIso, untilIso, fromDate, untilDate } = validateExportDateRange(options.from, options.until);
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

const MATRIX_EXPORT_COLUMNS = [
  'snapshot_date', 'instrument', 'asset_class', 'category', 'close_price', 'atr14', 'atr_pct',
  'day_range_pct_of_atr', 'volatility_pct_30d', 'total_score', 'scalp_score', 'intraday_score',
  'swing_score', 'aligned_3tf', 'aligned_count_3tf', 'mtf7_aligned',
  'cot_score', 'cot_long_pct', 'cot_idx52w', 'cot_zscore52w', 'cot_report_date',
  'retail_score', 'retail_long_pct', 'trend_score', 'fundamental_score', 'seasonality_score',
  'manna_flow_score', 'fwd_1d_atr', 'fwd_3d_atr', 'fwd_5d_atr'
] as const;

export async function streamDailyMatrixExport(
  res: Response,
  options: { from?: string; until?: string; format?: 'csv' | 'ndjson' }
): Promise<void> {
  await ensureResearchEngineTables();
  const { fromDate, untilDate } = validateExportDateRange(options.from, options.until);
  const format = options.format === 'ndjson' ? 'ndjson' : 'csv';
  const ext = format === 'ndjson' ? 'ndjson' : 'csv';

  res.setHeader('Content-Type', format === 'ndjson' ? 'application/x-ndjson; charset=utf-8' : 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="edgefinder_daily_matrix_${fromDate}_to_${untilDate}.${ext}"`);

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
       WHERE snapshot_date >= ? AND snapshot_date <= ?
       ORDER BY snapshot_date ASC, instrument ASC
       LIMIT ? OFFSET ?`,
      [fromDate, untilDate, pageSize, offset]
    );
    if (batch.length === 0) break;

    let chunk = '';
    for (const row of batch) {
      if (format === 'ndjson') {
        chunk += `${JSON.stringify(row)}\n`;
      } else {
        chunk += `${MATRIX_EXPORT_COLUMNS.map((c) => escapeCsvCell(row[c])).join(',')}\n`;
      }
    }
    res.write(chunk);
    if (batch.length < pageSize) break;
    offset += pageSize;
  }

  res.end();
}

// ── Low-Overhead Background Scheduler (Daily / Weekly / Monthly) ──────────────

let researchSchedulerTimer: NodeJS.Timeout | null = null;
let lastDailySnapshotDate: string | null = null;
let lastWeeklyRollupKey: string | null = null;
let lastMonthlyRollupKey: string | null = null;

async function runResearchSchedulerTick(): Promise<void> {
  const now = new Date();
  const todayStr = now.toISOString().slice(0, 10);

  // 1. Daily 56-asset matrix snapshot + daily rollup (once per UTC day)
  if (lastDailySnapshotDate !== todayStr) {
    try {
      await captureDailyEdgeFinderMatrixSnapshot({ snapshotDate: todayStr });
      await computeResearchSummaryRollup({
        periodType: 'daily',
        periodStart: `${todayStr}T00:00:00.000Z`,
        periodEnd: `${todayStr}T23:59:59.999Z`
      });
      lastDailySnapshotDate = todayStr;
    } catch {
      // Retry on next 30m tick
    }
  }

  // 2. Weekly rolling 7-day rollup (runs once per UTC week key)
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

  // 3. Monthly rolling 30-day rollup (runs once per calendar day for current month)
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
  // Wait 90s after boot so EdgeFinder snapshotCache is warm before taking first daily snapshot
  setTimeout(() => {
    void runResearchSchedulerTick().catch(() => {});
  }, 90_000);
  researchSchedulerTimer = setInterval(() => {
    void runResearchSchedulerTick().catch(() => {});
  }, 30 * 60_000);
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

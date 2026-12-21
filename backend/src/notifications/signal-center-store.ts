import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { queryDb } from '../db/database';
import { createLogger } from '../telemetry/logger';

const logger = createLogger('SignalCenterStore');

export type ActiveSignalSource = 'paused' | 'snd' | 'efractal' | 'both';
export type DirectionFilter = 'both' | 'long_only' | 'short_only';
export type TakeProfitMode = 'full_close_2r' | 'scale_80_20' | 'scale_50_50' | 'full_close_3r';
export type OrderFormatMode = 'native' | 'force_market' | 'force_limit';
export type DispatchSource = 'manna_snd' | 'sentinel_v2' | 'elite_fractal';

export interface SignalCenterConfig {
  /** Master switch: defaults to 'paused' — sends ZERO Telegram signals until explicitly enabled. */
  activeSource: ActiveSignalSource;

  /** Sub-strategies under the SND pipeline */
  sndStrategies: {
    manna_snd: boolean;
    sentinel_v2: boolean;
  };

  /** Independent market switches */
  markets: {
    forex: boolean;
    futures: boolean;
  };

  /** Message group master toggles (turn off whole SIGNAL / MANAGE / STATUS / REPORT groups) */
  groups: {
    signal: boolean;
    manage: boolean;
    status: boolean;
    report: boolean;
  };

  /** Individual granular event toggles inside each group */
  events: {
    newSignal: boolean;
    invalidation: boolean;
    supersededCancel: boolean;
    moveToBreakeven: boolean;
    tp1Hit: boolean;
    tp2Hit: boolean;
    entryTriggered: boolean;
    slHit: boolean;
    beHit: boolean;
    performanceReport: boolean;
    signalAuditReport: boolean;
  };

  /**
   * Active exit / take-profit plan.
   * Defaults to 'full_close_2r' (100% close at +2.0R); other plans remain OFF unless selected.
   */
  takeProfitMode: TakeProfitMode;

  /** Optional +1.0R breakeven movement (both default OFF per owner rule) */
  efractalBreakevenAt1R: boolean;
  sndBreakevenAt1R: boolean;

  /** Order execution badge format for receiving signal service */
  orderFormatMode: OrderFormatMode;
  sendFillStatusForMarket: boolean;

  /** Keep managing already-open Telegram trades after switching sources */
  preserveInFlightLifecycle: boolean;

  /** Separate direction filters per market */
  directionByMarket: {
    forex: DirectionFilter;
    futures: DirectionFilter;
  };

  /** Instruments blocked from Telegram dispatch (normalized uppercase, e.g. 'AUD/USD', 'ES') */
  blockedAssets: string[];

  /** Minimum conviction score (0-98) */
  minConvictionScore: number;

  /** Killzone session switches */
  allowedSessions: {
    asia: boolean;
    london: boolean;
    ny_am: boolean;
    ny_pm: boolean;
  };

  /** Time & cutoff protections (America/New_York ET) */
  schedule: {
    blockSpreadHours: boolean;
    spreadStartET: string;
    spreadEndET: string;
    dailyCutoffEnabled: boolean;
    dailyCutoffTimeET: string;
    fridayCutoffEnabled: boolean;
    fridayCutoffTimeET: string;
    blockFridayFutures: boolean;
    blockSundayOpen: boolean;
  };

  /** Risk & portfolio guardrails */
  guardrails: {
    blockRunnerOverlap: boolean;
    respectAssetControlHub: boolean;
    dailyCapEnabled: boolean;
    dailyCapMaxPerAsset: number;
    consecutiveLossHaltEnabled: boolean;
    consecutiveLossHaltMax: number;
    dollarCorrelationGuard: boolean;
    preLondonFilterEnabled: boolean;
  };

  /** Zero mention of "Manna" anywhere in Telegram messages */
  branding: {
    sndPrefix: string;
    efractalPrefix: string;
    includeMarketInHeader: boolean;
  };

  updatedAt: string;
}

export interface DispatchedSignalRecord {
  setup_id: string;
  source: DispatchSource;
  brand_prefix: string;
  trade_id: string;
  instrument: string;
  market: string;
  bias: string;
  order_type: string;
  tp_mode: TakeProfitMode;
  dispatched_at: string;
  be_sent: number;
  tp1_sent: number;
  tp2_sent: number;
  closed_at: string | null;
  close_reason: string | null;
}

export interface DispatchAuditEntry {
  id: string;
  created_at: string;
  setup_id: string | null;
  trade_id: string | null;
  source: string;
  event_type: 'SIGNAL' | 'MANAGE' | 'STATUS' | 'REPORT';
  event_key: string;
  instrument: string | null;
  market: string | null;
  bias: string | null;
  decision: 'SENT' | 'SUPPRESSED' | 'FAILED';
  reason: string;
  message_preview: string | null;
}

const SNAPSHOT_PATH = path.resolve(__dirname, '../../../signal_center_config_snapshot.json');

let cachedConfig: SignalCenterConfig | null = null;
let tablesEnsured = false;

export function getDefaultSignalCenterConfig(): SignalCenterConfig {
  return {
    activeSource: 'paused',
    sndStrategies: {
      manna_snd: true,
      sentinel_v2: false
    },
    markets: {
      forex: true,
      futures: true
    },
    groups: {
      signal: true,
      manage: true,
      status: true,
      report: true
    },
    events: {
      newSignal: true,
      invalidation: true,
      supersededCancel: true,
      moveToBreakeven: false,
      tp1Hit: true,
      tp2Hit: false,
      entryTriggered: true,
      slHit: true,
      beHit: true,
      performanceReport: true,
      signalAuditReport: true
    },
    takeProfitMode: 'full_close_2r',
    efractalBreakevenAt1R: false,
    sndBreakevenAt1R: false,
    orderFormatMode: 'native',
    sendFillStatusForMarket: false,
    preserveInFlightLifecycle: true,
    directionByMarket: {
      forex: 'both',
      futures: 'both'
    },
    blockedAssets: [],
    minConvictionScore: 0,
    allowedSessions: {
      asia: true,
      london: true,
      ny_am: true,
      ny_pm: true
    },
    schedule: {
      blockSpreadHours: true,
      spreadStartET: '17:00',
      spreadEndET: '19:00',
      dailyCutoffEnabled: false,
      dailyCutoffTimeET: '16:00',
      fridayCutoffEnabled: true,
      fridayCutoffTimeET: '12:00',
      blockFridayFutures: false,
      blockSundayOpen: false
    },
    guardrails: {
      blockRunnerOverlap: true,
      respectAssetControlHub: true,
      dailyCapEnabled: false,
      dailyCapMaxPerAsset: 2,
      consecutiveLossHaltEnabled: false,
      consecutiveLossHaltMax: 2,
      dollarCorrelationGuard: false,
      preLondonFilterEnabled: false
    },
    branding: {
      sndPrefix: 'SND',
      efractalPrefix: 'EFractal',
      includeMarketInHeader: true
    },
    updatedAt: new Date().toISOString()
  };
}

function sanitizeBrandPrefix(raw: unknown, fallback: string): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return fallback;
  // Strictly forbid "manna" in any Telegram brand prefix
  if (/manna/i.test(s)) return fallback;
  return s.slice(0, 24);
}

function normalizeTimeHHMM(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(trimmed)) return trimmed;
  return fallback;
}

export function mergeSignalCenterConfig(
  base: SignalCenterConfig,
  patch: Partial<SignalCenterConfig> | Record<string, any> | null | undefined
): SignalCenterConfig {
  if (!patch || typeof patch !== 'object') return { ...base };

  const activeSource: ActiveSignalSource =
    patch.activeSource === 'paused' ||
    patch.activeSource === 'snd' ||
    patch.activeSource === 'efractal' ||
    patch.activeSource === 'both'
      ? patch.activeSource
      : base.activeSource;

  const takeProfitMode: TakeProfitMode =
    patch.takeProfitMode === 'full_close_2r' ||
    patch.takeProfitMode === 'scale_80_20' ||
    patch.takeProfitMode === 'scale_50_50' ||
    patch.takeProfitMode === 'full_close_3r'
      ? patch.takeProfitMode
      : base.takeProfitMode;

  const orderFormatMode: OrderFormatMode =
    patch.orderFormatMode === 'native' ||
    patch.orderFormatMode === 'force_market' ||
    patch.orderFormatMode === 'force_limit'
      ? patch.orderFormatMode
      : base.orderFormatMode;

  const normDir = (v: unknown, fb: DirectionFilter): DirectionFilter =>
    v === 'both' || v === 'long_only' || v === 'short_only' ? v : fb;

  const blockedAssets = Array.isArray(patch.blockedAssets)
    ? Array.from(
        new Set(
          patch.blockedAssets
            .map((a: unknown) => String(a || '').trim().toUpperCase())
            .filter(Boolean)
        )
      )
    : base.blockedAssets;

  const minConvictionScore =
    typeof patch.minConvictionScore === 'number' && Number.isFinite(patch.minConvictionScore)
      ? Math.max(0, Math.min(98, Math.round(patch.minConvictionScore)))
      : base.minConvictionScore;

  return {
    activeSource,
    sndStrategies: {
      manna_snd: patch.sndStrategies?.manna_snd ?? base.sndStrategies.manna_snd,
      sentinel_v2: patch.sndStrategies?.sentinel_v2 ?? base.sndStrategies.sentinel_v2
    },
    markets: {
      forex: patch.markets?.forex ?? base.markets.forex,
      futures: patch.markets?.futures ?? base.markets.futures
    },
    groups: {
      signal: patch.groups?.signal ?? base.groups.signal,
      manage: patch.groups?.manage ?? base.groups.manage,
      status: patch.groups?.status ?? base.groups.status,
      report: patch.groups?.report ?? base.groups.report
    },
    events: {
      newSignal: patch.events?.newSignal ?? base.events.newSignal,
      invalidation: patch.events?.invalidation ?? base.events.invalidation,
      supersededCancel: patch.events?.supersededCancel ?? base.events.supersededCancel,
      moveToBreakeven: patch.events?.moveToBreakeven ?? base.events.moveToBreakeven,
      tp1Hit: patch.events?.tp1Hit ?? base.events.tp1Hit,
      tp2Hit: patch.events?.tp2Hit ?? base.events.tp2Hit,
      entryTriggered: patch.events?.entryTriggered ?? base.events.entryTriggered,
      slHit: patch.events?.slHit ?? base.events.slHit,
      beHit: patch.events?.beHit ?? base.events.beHit,
      performanceReport: patch.events?.performanceReport ?? base.events.performanceReport,
      signalAuditReport: patch.events?.signalAuditReport ?? base.events.signalAuditReport
    },
    takeProfitMode,
    efractalBreakevenAt1R: patch.efractalBreakevenAt1R ?? base.efractalBreakevenAt1R,
    sndBreakevenAt1R: patch.sndBreakevenAt1R ?? base.sndBreakevenAt1R,
    orderFormatMode,
    sendFillStatusForMarket: patch.sendFillStatusForMarket ?? base.sendFillStatusForMarket,
    preserveInFlightLifecycle: patch.preserveInFlightLifecycle ?? base.preserveInFlightLifecycle,
    directionByMarket: {
      forex: normDir(patch.directionByMarket?.forex, base.directionByMarket.forex),
      futures: normDir(patch.directionByMarket?.futures, base.directionByMarket.futures)
    },
    blockedAssets,
    minConvictionScore,
    allowedSessions: {
      asia: patch.allowedSessions?.asia ?? base.allowedSessions.asia,
      london: patch.allowedSessions?.london ?? base.allowedSessions.london,
      ny_am: patch.allowedSessions?.ny_am ?? base.allowedSessions.ny_am,
      ny_pm: patch.allowedSessions?.ny_pm ?? base.allowedSessions.ny_pm
    },
    schedule: {
      blockSpreadHours: patch.schedule?.blockSpreadHours ?? base.schedule.blockSpreadHours,
      spreadStartET: normalizeTimeHHMM(patch.schedule?.spreadStartET, base.schedule.spreadStartET),
      spreadEndET: normalizeTimeHHMM(patch.schedule?.spreadEndET, base.schedule.spreadEndET),
      dailyCutoffEnabled: patch.schedule?.dailyCutoffEnabled ?? base.schedule.dailyCutoffEnabled,
      dailyCutoffTimeET: normalizeTimeHHMM(patch.schedule?.dailyCutoffTimeET, base.schedule.dailyCutoffTimeET),
      fridayCutoffEnabled: patch.schedule?.fridayCutoffEnabled ?? base.schedule.fridayCutoffEnabled,
      fridayCutoffTimeET: normalizeTimeHHMM(patch.schedule?.fridayCutoffTimeET, base.schedule.fridayCutoffTimeET),
      blockFridayFutures: patch.schedule?.blockFridayFutures ?? base.schedule.blockFridayFutures,
      blockSundayOpen: patch.schedule?.blockSundayOpen ?? base.schedule.blockSundayOpen
    },
    guardrails: {
      blockRunnerOverlap: patch.guardrails?.blockRunnerOverlap ?? base.guardrails.blockRunnerOverlap,
      respectAssetControlHub: patch.guardrails?.respectAssetControlHub ?? base.guardrails.respectAssetControlHub,
      dailyCapEnabled: patch.guardrails?.dailyCapEnabled ?? base.guardrails.dailyCapEnabled,
      dailyCapMaxPerAsset:
        typeof patch.guardrails?.dailyCapMaxPerAsset === 'number' && Number.isFinite(patch.guardrails.dailyCapMaxPerAsset)
          ? Math.max(1, Math.min(20, Math.round(patch.guardrails.dailyCapMaxPerAsset)))
          : base.guardrails.dailyCapMaxPerAsset,
      consecutiveLossHaltEnabled:
        patch.guardrails?.consecutiveLossHaltEnabled ?? base.guardrails.consecutiveLossHaltEnabled,
      consecutiveLossHaltMax:
        typeof patch.guardrails?.consecutiveLossHaltMax === 'number' && Number.isFinite(patch.guardrails.consecutiveLossHaltMax)
          ? Math.max(1, Math.min(10, Math.round(patch.guardrails.consecutiveLossHaltMax)))
          : base.guardrails.consecutiveLossHaltMax,
      dollarCorrelationGuard: patch.guardrails?.dollarCorrelationGuard ?? base.guardrails.dollarCorrelationGuard,
      preLondonFilterEnabled: patch.guardrails?.preLondonFilterEnabled ?? base.guardrails.preLondonFilterEnabled
    },
    branding: {
      sndPrefix: sanitizeBrandPrefix(patch.branding?.sndPrefix, base.branding.sndPrefix),
      efractalPrefix: sanitizeBrandPrefix(patch.branding?.efractalPrefix, base.branding.efractalPrefix),
      includeMarketInHeader: patch.branding?.includeMarketInHeader ?? base.branding.includeMarketInHeader
    },
    updatedAt: new Date().toISOString()
  };
}

function saveSnapshot(cfg: SignalCenterConfig): void {
  if (process.env.NODE_ENV === 'test') return;
  try {
    fs.writeFileSync(SNAPSHOT_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  } catch (err: any) {
    logger.warn({ err: err?.message }, 'Could not save signal_center_config_snapshot.json');
  }
}

function loadSnapshot(): Partial<SignalCenterConfig> | null {
  if (process.env.NODE_ENV === 'test') return null;
  try {
    if (fs.existsSync(SNAPSHOT_PATH)) {
      return JSON.parse(fs.readFileSync(SNAPSHOT_PATH, 'utf8'));
    }
  } catch (err: any) {
    logger.warn({ err: err?.message }, 'Could not read signal_center_config_snapshot.json');
  }
  return null;
}

export async function ensureSignalCenterTables(): Promise<void> {
  if (tablesEnsured) return;
  try {
    await queryDb(`CREATE TABLE IF NOT EXISTS signal_center_config (
      id TEXT PRIMARY KEY DEFAULT 'current',
      config_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    await queryDb(`CREATE TABLE IF NOT EXISTS telegram_dispatched_signals (
      setup_id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      brand_prefix TEXT NOT NULL,
      trade_id TEXT NOT NULL,
      instrument TEXT NOT NULL,
      market TEXT NOT NULL,
      bias TEXT NOT NULL,
      order_type TEXT NOT NULL,
      tp_mode TEXT NOT NULL,
      dispatched_at TEXT NOT NULL,
      be_sent INTEGER DEFAULT 0,
      tp1_sent INTEGER DEFAULT 0,
      tp2_sent INTEGER DEFAULT 0,
      closed_at TEXT,
      close_reason TEXT
    )`);
    await queryDb(`CREATE TABLE IF NOT EXISTS telegram_dispatch_audit (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      setup_id TEXT,
      trade_id TEXT,
      source TEXT NOT NULL,
      event_type TEXT NOT NULL,
      event_key TEXT NOT NULL,
      instrument TEXT,
      market TEXT,
      bias TEXT,
      decision TEXT NOT NULL,
      reason TEXT NOT NULL,
      message_preview TEXT
    )`);
    tablesEnsured = true;
  } catch (err: any) {
    logger.warn({ err: err?.message }, 'Signal Center table check failed');
  }
}

export function resetSignalCenterCacheForTests(): void {
  cachedConfig = null;
  tablesEnsured = false;
}

export async function getSignalCenterConfig(forceReload = false): Promise<SignalCenterConfig> {
  if (cachedConfig && !forceReload) {
    return cachedConfig;
  }

  await ensureSignalCenterTables();
  const defaults = getDefaultSignalCenterConfig();

  try {
    const rows = await queryDb<{ config_json: string; updated_at: string }>(
      `SELECT config_json, updated_at FROM signal_center_config WHERE id = 'current'`
    );
    if (rows && rows.length > 0 && rows[0].config_json) {
      const parsed = JSON.parse(rows[0].config_json);
      const merged = mergeSignalCenterConfig(defaults, parsed);
      merged.updatedAt = rows[0].updated_at || merged.updatedAt;
      cachedConfig = merged;
      return merged;
    }

    // Seed from disk snapshot if available, otherwise defaults (paused, 100% @ 2R, BE @ 1R OFF)
    const snap = loadSnapshot();
    const initial = snap ? mergeSignalCenterConfig(defaults, snap) : defaults;
    await queryDb(
      `INSERT INTO signal_center_config (id, config_json, updated_at)
       VALUES ('current', ?, ?)
       ON CONFLICT (id) DO UPDATE SET config_json = EXCLUDED.config_json, updated_at = EXCLUDED.updated_at`,
      [JSON.stringify(initial), initial.updatedAt]
    );
    saveSnapshot(initial);
    cachedConfig = initial;
    return initial;
  } catch (err: any) {
    logger.warn({ err: err?.message }, 'Falling back to default Signal Center config');
    cachedConfig = defaults;
    return defaults;
  }
}

export async function updateSignalCenterConfig(
  patch: Partial<SignalCenterConfig> | Record<string, any>
): Promise<SignalCenterConfig> {
  await ensureSignalCenterTables();
  const current = await getSignalCenterConfig(true);
  const next = mergeSignalCenterConfig(current, patch);

  await queryDb(
    `INSERT INTO signal_center_config (id, config_json, updated_at)
     VALUES ('current', ?, ?)
     ON CONFLICT (id) DO UPDATE SET config_json = EXCLUDED.config_json, updated_at = EXCLUDED.updated_at`,
    [JSON.stringify(next), next.updatedAt]
  );

  saveSnapshot(next);
  cachedConfig = next;
  return next;
}

// ─── Dispatched Signal Tracking (In-Flight Handoff + Anti-Duplicate) ─────────

export async function recordDispatchedSignal(params: {
  setupId: string;
  source: DispatchSource;
  brandPrefix: string;
  tradeId: string;
  instrument: string;
  market: string;
  bias: string;
  orderType: string;
  tpMode: TakeProfitMode;
}): Promise<void> {
  await ensureSignalCenterTables();
  const now = new Date().toISOString();
  try {
    await queryDb(
      `INSERT INTO telegram_dispatched_signals (
         setup_id, source, brand_prefix, trade_id, instrument, market, bias,
         order_type, tp_mode, dispatched_at, be_sent, tp1_sent, tp2_sent, closed_at, close_reason
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, NULL, NULL)
       ON CONFLICT (setup_id) DO UPDATE SET
         source = EXCLUDED.source,
         brand_prefix = EXCLUDED.brand_prefix,
         trade_id = EXCLUDED.trade_id,
         order_type = EXCLUDED.order_type,
         tp_mode = EXCLUDED.tp_mode,
         dispatched_at = EXCLUDED.dispatched_at`,
      [
        params.setupId,
        params.source,
        params.brandPrefix,
        params.tradeId,
        params.instrument,
        params.market,
        params.bias,
        params.orderType,
        params.tpMode,
        now
      ]
    );
  } catch (err: any) {
    logger.warn({ err: err?.message, setupId: params.setupId }, 'Failed to record dispatched signal');
  }
}

export async function getDispatchedSignal(setupId: string): Promise<DispatchedSignalRecord | null> {
  await ensureSignalCenterTables();
  try {
    const rows = await queryDb<DispatchedSignalRecord>(
      `SELECT * FROM telegram_dispatched_signals WHERE setup_id = ?`,
      [setupId]
    );
    return rows.length > 0 ? rows[0] : null;
  } catch {
    return null;
  }
}

export async function markDispatchedSignalEvent(
  setupId: string,
  updates: {
    beSent?: boolean;
    tp1Sent?: boolean;
    tp2Sent?: boolean;
    closed?: boolean;
    closedAt?: string;
    closeReason?: string;
  }
): Promise<void> {
  await ensureSignalCenterTables();
  const sets: string[] = [];
  const params: any[] = [];
  if (updates.beSent) sets.push('be_sent = 1');
  if (updates.tp1Sent) sets.push('tp1_sent = 1');
  if (updates.tp2Sent) sets.push('tp2_sent = 1');
  if (updates.closed) {
    // Preserve first recorded closure timestamp/reason (single source of truth)
    sets.push('closed_at = COALESCE(closed_at, ?)');
    params.push(updates.closedAt || new Date().toISOString());
    if (updates.closeReason) {
      sets.push('close_reason = COALESCE(close_reason, ?)');
      params.push(updates.closeReason);
    }
  }
  if (sets.length === 0) return;
  params.push(setupId);
  try {
    await queryDb(`UPDATE telegram_dispatched_signals SET ${sets.join(', ')} WHERE setup_id = ?`, params);
  } catch (err: any) {
    logger.warn({ err: err?.message, setupId }, 'Failed to update dispatched signal state');
  }
}

const TERMINAL_SETUP_STATES = new Set([
  'resolved',
  'invalidated',
  'superseded',
  'expired',
  'closed',
  'cancelled'
]);

/**
 * Reconciles open Telegram dispatch records against the actual source-of-truth setup tables.
 * If a setup has already resolved, invalidated, expired, or been superseded internally
 * (even if Telegram close notifications were suppressed or disabled), mark it closed so
 * runner-overlap and dollar-correlation guards never stall future signals on that asset.
 */
async function reconcileOpenDispatchedAgainstSourceTables(
  openRecords: DispatchedSignalRecord[]
): Promise<DispatchedSignalRecord[]> {
  if (openRecords.length === 0) return [];

  const stillOpen: DispatchedSignalRecord[] = [];
  for (const rec of openRecords) {
    try {
      let row: { signal_state?: string | null; superseded?: number | boolean | null; resolved_at?: string | null; exit_reason?: string | null } | null = null;

      if (rec.source === 'elite_fractal') {
        const rows = await queryDb<{
          signal_state: string | null;
          superseded: number | boolean | null;
          resolved_at: string | null;
          exit_reason: string | null;
        }>(
          `SELECT signal_state, superseded, resolved_at, exit_reason FROM superadmin_edge_setups WHERE id = ?`,
          [rec.setup_id]
        );
        row = rows[0] || null;
      } else {
        const rows = await queryDb<{
          signal_state: string | null;
          superseded: number | boolean | null;
          resolved_at: string | null;
        }>(
          `SELECT signal_state, superseded, resolved_at FROM edge_setups WHERE id = ?`,
          [rec.setup_id]
        );
        if (rows[0]) {
          row = { ...rows[0], exit_reason: null };
        } else {
          const fxRows = await queryDb<{
            signal_state: string | null;
            superseded: number | boolean | null;
            resolved_at: string | null;
          }>(
            `SELECT signal_state, superseded, resolved_at FROM forex_edge_setups WHERE id = ?`,
            [rec.setup_id]
          );
          if (fxRows[0]) {
            row = { ...fxRows[0], exit_reason: null };
          }
        }
      }

      if (row) {
        const stateNorm = String(row.signal_state || '').toLowerCase().trim();
        const isSuperseded = Number(row.superseded) === 1 || row.superseded === true;
        if (isSuperseded || TERMINAL_SETUP_STATES.has(stateNorm)) {
          const closeReason = row.exit_reason || (isSuperseded ? 'superseded' : stateNorm || 'resolved');
          await markDispatchedSignalEvent(rec.setup_id, {
            closed: true,
            closedAt: row.resolved_at || undefined,
            closeReason
          });
          logger.info(
            { setupId: rec.setup_id, instrument: rec.instrument, source: rec.source, closeReason },
            'Reconciled stale open Telegram dispatch record from source-of-truth setup state'
          );
          continue;
        }
      }
    } catch (err: any) {
      logger.warn({ err: err?.message, setupId: rec.setup_id }, 'Could not reconcile dispatched signal against source table');
    }

    stillOpen.push(rec);
  }

  return stillOpen;
}

export async function getOpenDispatchedSignals(): Promise<DispatchedSignalRecord[]> {
  await ensureSignalCenterTables();
  try {
    const rows = await queryDb<DispatchedSignalRecord>(
      `SELECT * FROM telegram_dispatched_signals WHERE closed_at IS NULL ORDER BY dispatched_at DESC`
    );
    return await reconcileOpenDispatchedAgainstSourceTables(rows);
  } catch {
    return [];
  }
}

export async function getOpenDispatchedSummary(): Promise<{
  total: number;
  snd: number;
  efractal: number;
  records: DispatchedSignalRecord[];
}> {
  const records = await getOpenDispatchedSignals();
  const efractal = records.filter(r => r.source === 'elite_fractal').length;
  const snd = records.length - efractal;
  return { total: records.length, snd, efractal, records };
}

export async function getDispatchedCountTodayForInstrument(
  instrument: string,
  source?: DispatchSource
): Promise<number> {
  await ensureSignalCenterTables();
  const startOfDayUtc = new Date();
  startOfDayUtc.setUTCHours(0, 0, 0, 0);
  try {
    const sql = source
      ? `SELECT COUNT(*) AS cnt FROM telegram_dispatched_signals WHERE UPPER(instrument) = UPPER(?) AND source = ? AND dispatched_at >= ?`
      : `SELECT COUNT(*) AS cnt FROM telegram_dispatched_signals WHERE UPPER(instrument) = UPPER(?) AND dispatched_at >= ?`;
    const params = source
      ? [instrument, source, startOfDayUtc.toISOString()]
      : [instrument, startOfDayUtc.toISOString()];
    const rows = await queryDb<{ cnt: number | string }>(sql, params);
    return rows.length > 0 ? Number(rows[0].cnt || 0) : 0;
  } catch {
    return 0;
  }
}

export async function getConsecutiveDispatchedLossesToday(
  instrument: string,
  source?: DispatchSource
): Promise<number> {
  await ensureSignalCenterTables();
  const startOfDayUtc = new Date();
  startOfDayUtc.setUTCHours(0, 0, 0, 0);
  try {
    const sql = source
      ? `SELECT close_reason FROM telegram_dispatched_signals
         WHERE UPPER(instrument) = UPPER(?) AND source = ? AND closed_at IS NOT NULL AND dispatched_at >= ?
         ORDER BY closed_at DESC LIMIT 10`
      : `SELECT close_reason FROM telegram_dispatched_signals
         WHERE UPPER(instrument) = UPPER(?) AND closed_at IS NOT NULL AND dispatched_at >= ?
         ORDER BY closed_at DESC LIMIT 10`;
    const params = source
      ? [instrument, source, startOfDayUtc.toISOString()]
      : [instrument, startOfDayUtc.toISOString()];
    const rows = await queryDb<{ close_reason: string | null }>(sql, params);
    let streak = 0;
    for (const row of rows) {
      if (row.close_reason === 'sl_hit') streak++;
      else break;
    }
    return streak;
  } catch {
    return 0;
  }
}

// ─── Audit Log ────────────────────────────────────────────────────────────────

export async function logDispatchAudit(entry: Omit<DispatchAuditEntry, 'id' | 'created_at'>): Promise<void> {
  await ensureSignalCenterTables();
  const id = `tga_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const now = new Date().toISOString();
  try {
    await queryDb(
      `INSERT INTO telegram_dispatch_audit (
         id, created_at, setup_id, trade_id, source, event_type, event_key,
         instrument, market, bias, decision, reason, message_preview
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        now,
        entry.setup_id,
        entry.trade_id,
        entry.source,
        entry.event_type,
        entry.event_key,
        entry.instrument,
        entry.market,
        entry.bias,
        entry.decision,
        entry.reason,
        entry.message_preview ? entry.message_preview.slice(0, 800) : null
      ]
    );
  } catch (err: any) {
    logger.warn({ err: err?.message }, 'Failed to write telegram_dispatch_audit');
  }
}

export async function getRecentDispatchAudit(options?: {
  limit?: number;
  decision?: 'SENT' | 'SUPPRESSED' | 'FAILED';
  source?: string;
}): Promise<DispatchAuditEntry[]> {
  await ensureSignalCenterTables();
  const limit = Math.max(1, Math.min(200, options?.limit || 60));
  const where: string[] = [];
  const params: any[] = [];
  if (options?.decision) {
    where.push('decision = ?');
    params.push(options.decision);
  }
  if (options?.source) {
    where.push('source = ?');
    params.push(options.source);
  }
  params.push(limit);
  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  try {
    return await queryDb<DispatchAuditEntry>(
      `SELECT * FROM telegram_dispatch_audit ${whereSql} ORDER BY created_at DESC LIMIT ?`,
      params
    );
  } catch {
    return [];
  }
}

import { queryDb, isPg } from '../db/database';
import {
  BrokerDailyStats,
  BrokerFeedConfig,
  BrokerFeedOrderRecord,
  PresetMode
} from './types';

let tablesReady = false;

export function buildPresetConfig(mode: Exclude<PresetMode, 'custom'>, existing?: Partial<BrokerFeedConfig>): BrokerFeedConfig {
  const isEval = mode === 'eval_sprint';
  const accountSize = existing?.accountSize || 50000;
  const riskPct = isEval ? 0.6 : 0.3;
  const riskUsd = Math.round((accountSize * riskPct) / 100);

  return {
    enabled: existing?.enabled ?? false,
    dryRun: existing?.dryRun ?? true,
    adapter: existing?.adapter ?? 'projectx',
    presetMode: mode,
    accountSize,
    riskUsd,
    riskPct,
    maxOverRiskMultiplier: 1.25,
    maxContractsPerTrade: isEval ? 15 : 10,
    maxConcurrentOpen: 4,
    dailyLossLockoutUsd: isEval ? Math.min(750, Math.round(riskUsd * 2.5)) : Math.min(450, Math.round(riskUsd * 3)),
    dailyProfitCapUsd: isEval ? 1400 : 0,
    autoFlattenEnabled: true,
    autoFlattenTimeET: '16:50',
    sendBreakEvenSignals: true,
    scaleOutAtTp1Pct: 80,
    forceMicroMapping: true,
    styles: {
      intraday: true,
      scalp: false,
      swing: false
    },
    assetMatrix: {
      RTY: { intraday: true, scalp: false, microSymbol: 'M2K' },
      CL: { intraday: true, scalp: false, microSymbol: 'MCL' },
      NQ: { intraday: true, scalp: false, microSymbol: 'MNQ' },
      ES: { intraday: false, scalp: false, microSymbol: 'MES' },
      YM: { intraday: false, scalp: false, microSymbol: 'MYM' },
      GC: { intraday: false, scalp: false, microSymbol: 'MGC' },
      SI: { intraday: false, scalp: false, microSymbol: 'SIL' },
      ZN: { intraday: false, scalp: false, microSymbol: 'ZN' }
    },
    projectX: existing?.projectX ?? {
      baseUrl: 'https://api.topstepx.com',
      username: '',
      apiKey: '',
      accountId: '',
      accountName: ''
    },
    webhook: existing?.webhook ?? {
      provider: 'pickmytrade',
      webhookUrl: '',
      token: '',
      accountId: ''
    },
    updatedAt: new Date().toISOString()
  };
}

export async function ensureBrokerFeedTables(): Promise<void> {
  if (tablesReady) return;
  const pg = isPg();
  const realType = pg ? 'DOUBLE PRECISION' : 'REAL';

  await queryDb(`
    CREATE TABLE IF NOT EXISTS broker_feed_config (
      id TEXT PRIMARY KEY,
      config_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);

  await queryDb(`
    CREATE TABLE IF NOT EXISTS broker_feed_orders (
      id TEXT PRIMARY KEY,
      setup_id TEXT NOT NULL,
      instrument TEXT NOT NULL,
      micro_symbol TEXT NOT NULL,
      trading_style TEXT NOT NULL,
      bias TEXT NOT NULL,
      action TEXT NOT NULL,
      adapter TEXT NOT NULL,
      dry_run INTEGER NOT NULL DEFAULT 1,
      contracts INTEGER NOT NULL DEFAULT 0,
      entry_price ${realType},
      stop_price ${realType},
      tp1_price ${realType},
      tp2_price ${realType},
      estimated_risk_usd ${realType},
      realized_pnl_usd ${realType},
      broker_order_id TEXT,
      stop_order_id TEXT,
      contract_id TEXT,
      status TEXT NOT NULL,
      message TEXT NOT NULL,
      payload_json TEXT,
      response_json TEXT,
      created_at TEXT NOT NULL
    )
  `);

  try {
    await queryDb(`CREATE INDEX IF NOT EXISTS idx_broker_feed_orders_setup ON broker_feed_orders(setup_id)`);
    await queryDb(`CREATE INDEX IF NOT EXISTS idx_broker_feed_orders_created ON broker_feed_orders(created_at)`);
  } catch {
    // Ignore if index already exists
  }

  tablesReady = true;
}

export function resetBrokerFeedTableCacheForTests(): void {
  tablesReady = false;
}

export async function getBrokerFeedConfig(): Promise<BrokerFeedConfig> {
  await ensureBrokerFeedTables();
  const rows = await queryDb<{ config_json: string }>(
    `SELECT config_json FROM broker_feed_config WHERE id = 'default' LIMIT 1`
  );
  if (rows.length === 0) {
    const def = buildPresetConfig('eval_sprint');
    await saveBrokerFeedConfig(def);
    return def;
  }
  try {
    const parsed = JSON.parse(rows[0].config_json) as Partial<BrokerFeedConfig>;
    const base = buildPresetConfig(
      parsed.presetMode === 'funded_growth' ? 'funded_growth' : 'eval_sprint'
    );
    return {
      ...base,
      ...parsed,
      styles: { ...base.styles, ...(parsed.styles || {}) },
      assetMatrix: { ...base.assetMatrix, ...(parsed.assetMatrix || {}) },
      projectX: { ...base.projectX, ...(parsed.projectX || {}) },
      webhook: { ...base.webhook, ...(parsed.webhook || {}) }
    };
  } catch {
    return buildPresetConfig('eval_sprint');
  }
}

export async function saveBrokerFeedConfig(config: BrokerFeedConfig): Promise<BrokerFeedConfig> {
  await ensureBrokerFeedTables();
  const updated: BrokerFeedConfig = {
    ...config,
    updatedAt: new Date().toISOString()
  };
  const json = JSON.stringify(updated);
  await queryDb(
    `INSERT INTO broker_feed_config (id, config_json, updated_at)
     VALUES ('default', ?, ?)
     ON CONFLICT (id) DO UPDATE SET config_json = ?, updated_at = ?`,
    [json, updated.updatedAt, json, updated.updatedAt]
  );
  return updated;
}

export function maskBrokerConfigForClient(config: BrokerFeedConfig): BrokerFeedConfig & {
  hasProjectXApiKey: boolean;
  hasWebhookToken: boolean;
} {
  return {
    ...config,
    projectX: {
      ...config.projectX,
      apiKey: config.projectX.apiKey ? '••••••••••••' : ''
    },
    webhook: {
      ...config.webhook,
      token: config.webhook.token ? '••••••••••••' : ''
    },
    hasProjectXApiKey: Boolean(config.projectX.apiKey),
    hasWebhookToken: Boolean(config.webhook.token)
  };
}

export async function recordBrokerOrder(
  record: Omit<BrokerFeedOrderRecord, 'id' | 'created_at'> & { id?: string; created_at?: string }
): Promise<BrokerFeedOrderRecord> {
  await ensureBrokerFeedTables();
  const full: BrokerFeedOrderRecord = {
    ...record,
    id: record.id || `bf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    created_at: record.created_at || new Date().toISOString()
  };

  await queryDb(
    `INSERT INTO broker_feed_orders (
      id, setup_id, instrument, micro_symbol, trading_style, bias, action, adapter, dry_run,
      contracts, entry_price, stop_price, tp1_price, tp2_price, estimated_risk_usd,
      realized_pnl_usd, broker_order_id, stop_order_id, contract_id, status, message,
      payload_json, response_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      full.id,
      full.setup_id,
      full.instrument,
      full.micro_symbol,
      full.trading_style,
      full.bias,
      full.action,
      full.adapter,
      full.dry_run,
      full.contracts,
      full.entry_price,
      full.stop_price,
      full.tp1_price,
      full.tp2_price,
      full.estimated_risk_usd,
      full.realized_pnl_usd,
      full.broker_order_id,
      full.stop_order_id,
      full.contract_id,
      full.status,
      full.message,
      full.payload_json,
      full.response_json,
      full.created_at
    ]
  );

  return full;
}

export async function getBrokerOrderLogs(limit = 100): Promise<BrokerFeedOrderRecord[]> {
  await ensureBrokerFeedTables();
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
  return queryDb<BrokerFeedOrderRecord>(
    `SELECT * FROM broker_feed_orders ORDER BY created_at DESC LIMIT ?`,
    [safeLimit]
  );
}

export async function getLatestPlacedOrderForSetup(setupId: string): Promise<BrokerFeedOrderRecord | null> {
  await ensureBrokerFeedTables();
  const rows = await queryDb<BrokerFeedOrderRecord>(
    `SELECT * FROM broker_feed_orders
     WHERE setup_id = ? AND action = 'PLACE_ENTRY' AND status IN ('SUCCESS', 'DRY_RUN')
     ORDER BY created_at DESC LIMIT 1`,
    [setupId]
  );
  return rows.length > 0 ? rows[0] : null;
}

export function getETDateString(date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

export function getETTimeHHMM(date = new Date()): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(date);
}

export async function getTodayBrokerStats(config: BrokerFeedConfig, activeTrackedTrades: number): Promise<BrokerDailyStats> {
  await ensureBrokerFeedTables();
  const tradingDayET = getETDateString();
  // Pull last 48h of orders and filter accurately by America/New_York date
  const cutoffIso = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
  const rows = await queryDb<BrokerFeedOrderRecord>(
    `SELECT * FROM broker_feed_orders WHERE created_at >= ? ORDER BY created_at DESC`,
    [cutoffIso]
  );

  let realizedPnlUsd = 0;
  let ordersPlacedToday = 0;
  let ordersSkippedToday = 0;
  let breakEvensSentToday = 0;

  for (const r of rows) {
    const rowDay = getETDateString(new Date(r.created_at));
    if (rowDay !== tradingDayET) continue;
    if (r.action === 'PLACE_ENTRY' && (r.status === 'SUCCESS' || r.status === 'DRY_RUN')) {
      ordersPlacedToday += 1;
    } else if (r.action === 'SKIPPED' || r.action === 'LOCKOUT_BLOCKED') {
      ordersSkippedToday += 1;
    } else if (r.action === 'MOVE_BREAKEVEN' && (r.status === 'SUCCESS' || r.status === 'DRY_RUN')) {
      breakEvensSentToday += 1;
    }
    if (r.realized_pnl_usd != null && Number.isFinite(Number(r.realized_pnl_usd))) {
      realizedPnlUsd += Number(r.realized_pnl_usd);
    }
  }

  realizedPnlUsd = Number(realizedPnlUsd.toFixed(2));
  const dailyLossLocked =
    config.dailyLossLockoutUsd > 0 && realizedPnlUsd <= -Math.abs(config.dailyLossLockoutUsd);
  const dailyProfitCapped =
    config.dailyProfitCapUsd > 0 && realizedPnlUsd >= Math.abs(config.dailyProfitCapUsd);

  return {
    tradingDayET,
    realizedPnlUsd,
    ordersPlacedToday,
    ordersSkippedToday,
    breakEvensSentToday,
    activeTrackedTrades,
    dailyLossLocked,
    dailyProfitCapped
  };
}

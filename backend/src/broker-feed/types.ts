export type BrokerAdapterType = 'projectx' | 'webhook';
export type WebhookProviderType = 'pickmytrade' | 'traderspost' | 'custom';
export type PresetMode = 'eval_sprint' | 'funded_growth' | 'custom';

export interface AssetFeedRule {
  intraday: boolean;
  scalp: boolean;
  microSymbol: string;
}

export interface ProjectXCredentials {
  baseUrl: string;
  username: string;
  apiKey: string;
  accountId: string;
  accountName?: string;
}

export interface WebhookCredentials {
  provider: WebhookProviderType;
  webhookUrl: string;
  token: string;
  accountId: string;
}

export interface BrokerFeedConfig {
  enabled: boolean;
  dryRun: boolean;
  adapter: BrokerAdapterType;
  presetMode: PresetMode;
  accountSize: number;
  riskUsd: number;
  riskPct: number;
  maxOverRiskMultiplier: number;
  maxContractsPerTrade: number;
  maxConcurrentOpen: number;
  dailyLossLockoutUsd: number;
  dailyProfitCapUsd: number;
  autoFlattenEnabled: boolean;
  autoFlattenTimeET: string;
  sendBreakEvenSignals: boolean;
  scaleOutAtTp1Pct: number;
  forceMicroMapping: boolean;
  styles: {
    intraday: boolean;
    scalp: boolean;
    swing: boolean;
  };
  assetMatrix: Record<string, AssetFeedRule>;
  projectX: ProjectXCredentials;
  webhook: WebhookCredentials;
  updatedAt: string;
}

export type BrokerActionType =
  | 'PLACE_ENTRY'
  | 'CANCEL_PENDING'
  | 'MOVE_BREAKEVEN'
  | 'SCALE_OUT_TP1'
  | 'FLATTEN'
  | 'FLATTEN_ALL'
  | 'SKIPPED'
  | 'LOCKOUT_BLOCKED'
  | 'TEST_CONNECTION';

export type BrokerOrderStatus = 'SUCCESS' | 'DRY_RUN' | 'SKIPPED' | 'FAILED';

export interface BrokerFeedOrderRecord {
  id: string;
  setup_id: string;
  instrument: string;
  micro_symbol: string;
  trading_style: string;
  bias: string;
  action: BrokerActionType;
  adapter: string;
  dry_run: number;
  contracts: number;
  entry_price: number | null;
  stop_price: number | null;
  tp1_price: number | null;
  tp2_price: number | null;
  estimated_risk_usd: number | null;
  realized_pnl_usd: number | null;
  broker_order_id: string | null;
  stop_order_id: string | null;
  contract_id: string | null;
  status: BrokerOrderStatus;
  message: string;
  payload_json: string | null;
  response_json: string | null;
  created_at: string;
}

export interface BrokerDailyStats {
  tradingDayET: string;
  realizedPnlUsd: number;
  ordersPlacedToday: number;
  ordersSkippedToday: number;
  breakEvensSentToday: number;
  activeTrackedTrades: number;
  dailyLossLocked: boolean;
  dailyProfitCapped: boolean;
}

export interface NormalizedSignalForBroker {
  setupId: string;
  instrument: string;
  market: string;
  tradingStyle: 'INTRADAY' | 'SCALP' | 'SWING';
  bias: 'long' | 'short';
  entryPrice: number;
  stopPrice: number;
  tp1Price: number;
  tp2Price?: number | null;
  strategyId?: string;
}

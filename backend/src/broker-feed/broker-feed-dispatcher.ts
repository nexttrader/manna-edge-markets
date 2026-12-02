import { publishEvents } from '../publish-gate/publish-gate';
import { createLogger } from '../telemetry/logger';
import * as queries from '../db/queries';
import {
  BrokerFeedConfig,
  NormalizedSignalForBroker
} from './types';
import {
  calculateMicroSizing,
  normalizeInstrumentKey
} from './micro-contracts';
import {
  getBrokerFeedConfig,
  getETDateString,
  getETTimeHHMM,
  getLatestPlacedOrderForSetup,
  getTodayBrokerStats,
  recordBrokerOrder
} from './broker-feed-store';
import { ProjectXAdapter } from './adapters/projectx-adapter';
import { WebhookAdapter } from './adapters/webhook-adapter';

const logger = createLogger('broker-feed');

interface ActiveTrackedOrder {
  setupId: string;
  instrument: string;
  microSymbol: string;
  tradingStyle: string;
  bias: 'long' | 'short';
  contracts: number;
  entryPrice: number;
  estimatedRiskUsd: number;
  brokerOrderId: string | null;
  stopOrderId: string | null;
  contractId: string | null;
  breakEvenSent: boolean;
}

class BrokerFeedDispatcher {
  private started = false;
  private activeOrders = new Map<string, ActiveTrackedOrder>();
  private flattenTimer: NodeJS.Timeout | null = null;
  private lastAutoFlattenDayET: string | null = null;

  start(): void {
    if (this.started) return;
    this.started = true;

    // 1. Intraday setups (publish-gate / lifecycle-sync / outcome-detector)
    publishEvents.on('setup_created', (setup: any) => {
      void this.handleNewSignal(this.normalizeSetup(setup, 'INTRADAY'));
    });

    publishEvents.on('setup_invalidated', (evt: any) => {
      const setupId = evt?.setupId || evt?.setup?.id;
      if (setupId) {
        void this.handleCancelPending(setupId, evt?.reason || 'invalidated');
      }
    });

    publishEvents.on('setup_breakeven', (setup: any) => {
      if (setup?.id) {
        const entry = Number(setup.entry_price_executed || setup.entry_price_recorded || setup.entry_zone_mid || setup.stop);
        void this.handleBreakEven(setup.id, entry, 'setup_breakeven');
      }
    });

    publishEvents.on('setup_runner_started', (evt: any) => {
      const setup = evt?.setup;
      if (setup?.id) {
        const entry = Number(setup.entry_price_executed || setup.entry_price_recorded || setup.entry_zone_mid || setup.stop);
        void this.handleBreakEven(setup.id, entry, 'tp1_hit_runner_be');
      }
    });

    publishEvents.on('setup_resolved', (evt: any) => {
      const setup = evt?.setup;
      const outcome = evt?.outcome;
      if (setup?.id) {
        const realizedR = Number(outcome?.realized_pl ?? outcome?.realized_r ?? 0);
        void this.handleResolved(setup.id, realizedR, outcome?.outcome_type || 'resolved');
      }
    });

    // 2. MTF Scalp / Swing setups (mtf-style-tracker)
    publishEvents.on('mtf_setup_created', (setup: any) => {
      const style = String(setup?.trading_style || 'SCALP').toUpperCase() as 'SCALP' | 'SWING';
      void this.handleNewSignal(this.normalizeSetup(setup, style));
    });

    publishEvents.on('mtf_setup_invalidated', (evt: any) => {
      if (evt?.setupId) {
        void this.handleCancelPending(evt.setupId, evt?.reason || 'mtf_invalidated');
      }
    });

    publishEvents.on('mtf_setup_breakeven', (evt: any) => {
      if (evt?.setupId && Number.isFinite(evt?.entryPrice)) {
        void this.handleBreakEven(evt.setupId, Number(evt.entryPrice), 'mtf_breakeven');
      }
    });

    publishEvents.on('mtf_setup_resolved', (evt: any) => {
      if (evt?.setupId) {
        void this.handleResolved(evt.setupId, Number(evt?.realizedR || 0), evt?.outcomeType || 'mtf_resolved');
      }
    });

    // 3. EOD Auto-Flatten timer (checks every 60s against NY ET clock)
    this.flattenTimer = setInterval(() => {
      void this.checkAutoFlattenSchedule();
    }, 60_000);
    if (typeof this.flattenTimer.unref === 'function') {
      this.flattenTimer.unref();
    }

    logger.info('🔌 Broker Auto-Execution Dispatcher initialized (listening to Intraday & MTF events)');
  }

  stop(): void {
    if (this.flattenTimer) {
      clearInterval(this.flattenTimer);
      this.flattenTimer = null;
    }
    this.started = false;
  }

  getActiveTrackedCount(): number {
    return this.activeOrders.size;
  }

  getActiveTrackedOrders(): ActiveTrackedOrder[] {
    return Array.from(this.activeOrders.values());
  }

  private normalizeSetup(setup: any, style: 'INTRADAY' | 'SCALP' | 'SWING'): NormalizedSignalForBroker | null {
    if (!setup || !setup.id || !setup.instrument) return null;
    const entryPrice = Number(setup.entry_price_recorded || setup.entry_zone_mid || setup.entry_zone_low);
    const stopPrice = Number(setup.initial_stop || setup.stop);
    const tp1Price = Number(setup.tp1);
    const tp2Price = setup.tp2 != null ? Number(setup.tp2) : null;
    if (!Number.isFinite(entryPrice) || !Number.isFinite(stopPrice) || !Number.isFinite(tp1Price)) {
      return null;
    }
    return {
      setupId: String(setup.id),
      instrument: normalizeInstrumentKey(setup.instrument),
      market: String(setup.market || 'futures').toLowerCase(),
      tradingStyle: style,
      bias: String(setup.bias || 'long').toLowerCase() === 'short' ? 'short' : 'long',
      entryPrice,
      stopPrice,
      tp1Price,
      tp2Price,
      strategyId: setup.strategy_id
    };
  }

  async handleNewSignal(signal: NormalizedSignalForBroker | null, forceTest = false): Promise<any> {
    if (!signal) return null;
    const config = await getBrokerFeedConfig();

    // 1. Master Kill Switch
    if (!config.enabled && !forceTest) {
      return null;
    }

    // 2. Futures-only gate
    if (signal.market !== 'futures') {
      return null;
    }

    // 3. Dedupe already tracked setup
    if (this.activeOrders.has(signal.setupId) && !forceTest) {
      return null;
    }

    // 4. Style & Asset Matrix gate
    const styleKey = signal.tradingStyle.toLowerCase() as 'intraday' | 'scalp' | 'swing';
    const assetRule = config.assetMatrix[signal.instrument];
    if (!forceTest) {
      if (!config.styles[styleKey]) {
        return null;
      }
      if (!assetRule || (styleKey === 'intraday' && !assetRule.intraday) || (styleKey === 'scalp' && !assetRule.scalp)) {
        return null;
      }
    }

    // 5. Daily Loss Lockout & Daily Profit Cap Guardrails
    const todayStats = await getTodayBrokerStats(config, this.activeOrders.size);
    if (!forceTest && todayStats.dailyLossLocked) {
      const rec = await recordBrokerOrder({
        setup_id: signal.setupId,
        instrument: signal.instrument,
        micro_symbol: assetRule?.microSymbol || signal.instrument,
        trading_style: signal.tradingStyle,
        bias: signal.bias,
        action: 'LOCKOUT_BLOCKED',
        adapter: config.adapter,
        dry_run: config.dryRun ? 1 : 0,
        contracts: 0,
        entry_price: signal.entryPrice,
        stop_price: signal.stopPrice,
        tp1_price: signal.tp1Price,
        tp2_price: signal.tp2Price ?? null,
        estimated_risk_usd: 0,
        realized_pnl_usd: null,
        broker_order_id: null,
        stop_order_id: null,
        contract_id: null,
        status: 'SKIPPED',
        message: `Blocked by Daily Loss Lockout (Today P&L: $${todayStats.realizedPnlUsd.toFixed(2)} <= -$${config.dailyLossLockoutUsd})`,
        payload_json: null,
        response_json: null
      });
      return rec;
    }

    if (!forceTest && todayStats.dailyProfitCapped) {
      const rec = await recordBrokerOrder({
        setup_id: signal.setupId,
        instrument: signal.instrument,
        micro_symbol: assetRule?.microSymbol || signal.instrument,
        trading_style: signal.tradingStyle,
        bias: signal.bias,
        action: 'LOCKOUT_BLOCKED',
        adapter: config.adapter,
        dry_run: config.dryRun ? 1 : 0,
        contracts: 0,
        entry_price: signal.entryPrice,
        stop_price: signal.stopPrice,
        tp1_price: signal.tp1Price,
        tp2_price: signal.tp2Price ?? null,
        estimated_risk_usd: 0,
        realized_pnl_usd: null,
        broker_order_id: null,
        stop_order_id: null,
        contract_id: null,
        status: 'SKIPPED',
        message: `Paused by Daily Profit Cap (Today P&L: +$${todayStats.realizedPnlUsd.toFixed(2)} >= +$${config.dailyProfitCapUsd} consistency cap)`,
        payload_json: null,
        response_json: null
      });
      return rec;
    }

    if (!forceTest && this.activeOrders.size >= config.maxConcurrentOpen) {
      const rec = await recordBrokerOrder({
        setup_id: signal.setupId,
        instrument: signal.instrument,
        micro_symbol: assetRule?.microSymbol || signal.instrument,
        trading_style: signal.tradingStyle,
        bias: signal.bias,
        action: 'SKIPPED',
        adapter: config.adapter,
        dry_run: config.dryRun ? 1 : 0,
        contracts: 0,
        entry_price: signal.entryPrice,
        stop_price: signal.stopPrice,
        tp1_price: signal.tp1Price,
        tp2_price: signal.tp2Price ?? null,
        estimated_risk_usd: 0,
        realized_pnl_usd: null,
        broker_order_id: null,
        stop_order_id: null,
        contract_id: null,
        status: 'SKIPPED',
        message: `Skipped: Max concurrent open positions reached (${this.activeOrders.size}/${config.maxConcurrentOpen}).`,
        payload_json: null,
        response_json: null
      });
      return rec;
    }

    // 6. Micro Contract Mapping & Risk Sizing
    const sizing = calculateMicroSizing({
      instrument: signal.instrument,
      entryPrice: signal.entryPrice,
      stopPrice: signal.stopPrice,
      tp1Price: signal.tp1Price,
      tp2Price: signal.tp2Price,
      riskUsd: config.riskUsd,
      maxOverRiskMultiplier: config.maxOverRiskMultiplier,
      maxContractsPerTrade: config.maxContractsPerTrade,
      forceMicroMapping: config.forceMicroMapping
    });

    if (!sizing.allowed || !sizing.spec) {
      const rec = await recordBrokerOrder({
        setup_id: signal.setupId,
        instrument: signal.instrument,
        micro_symbol: sizing.targetSymbol,
        trading_style: signal.tradingStyle,
        bias: signal.bias,
        action: 'SKIPPED',
        adapter: config.adapter,
        dry_run: config.dryRun ? 1 : 0,
        contracts: 0,
        entry_price: sizing.roundedEntry,
        stop_price: sizing.roundedStop,
        tp1_price: sizing.roundedTp1,
        tp2_price: sizing.roundedTp2,
        estimated_risk_usd: sizing.oneContractRiskUsd,
        realized_pnl_usd: null,
        broker_order_id: null,
        stop_order_id: null,
        contract_id: null,
        status: 'SKIPPED',
        message: sizing.reason || 'Skipped by micro sizing guard.',
        payload_json: null,
        response_json: null
      });
      return rec;
    }

    const orderParams = {
      setupId: signal.setupId,
      microSymbol: sizing.targetSymbol,
      projectXSearchText: sizing.spec.projectXSearchText,
      bias: signal.bias,
      contracts: sizing.contracts,
      entryPrice: sizing.roundedEntry,
      stopPrice: sizing.roundedStop,
      tp1Price: sizing.roundedTp1,
      tp2Price: sizing.roundedTp2,
      tickSize: sizing.spec.tickSize,
      scaleOutAtTp1Pct: config.scaleOutAtTp1Pct
    };

    // 7. Execute via Dry-Run OR Live Adapter
    const isDryRun = config.dryRun || forceTest;
    let status: 'SUCCESS' | 'DRY_RUN' | 'FAILED' = 'DRY_RUN';
    let brokerOrderId: string | null = null;
    let stopOrderId: string | null = null;
    let contractId: string | null = null;
    let message = '';
    let payload: any = orderParams;
    let response: any = null;

    if (isDryRun) {
      brokerOrderId = `DRY_${Date.now()}`;
      contractId = `CON.DRY.${sizing.targetSymbol}`;
      status = 'DRY_RUN';
      message = `[DRY-RUN] ${sizing.contracts}× ${sizing.targetSymbol} (${signal.instrument}→${sizing.targetSymbol}) ${signal.bias.toUpperCase()} Limit @ ${sizing.roundedEntry} | SL ${sizing.roundedStop} | TP1 ${sizing.roundedTp1} | Est. Risk: $${sizing.estimatedRiskUsd.toFixed(2)}${sizing.overRiskWarning ? ' (1-micro tolerance)' : ''}`;
      if (config.adapter === 'webhook') {
        const wh = new WebhookAdapter(config.webhook);
        payload = wh.buildEntryPayload(orderParams);
      }
    } else if (config.adapter === 'projectx') {
      const px = new ProjectXAdapter(config.projectX);
      const res = await px.placeBracketOrder(orderParams);
      status = res.success ? 'SUCCESS' : 'FAILED';
      brokerOrderId = res.brokerOrderId ?? null;
      stopOrderId = res.stopOrderId ?? null;
      contractId = res.contractId ?? null;
      message = res.message;
      payload = res.payload ?? orderParams;
      response = res.response ?? null;
    } else {
      const wh = new WebhookAdapter(config.webhook);
      const res = await wh.placeBracketOrder(orderParams);
      status = res.success ? 'SUCCESS' : 'FAILED';
      brokerOrderId = res.brokerOrderId ?? null;
      message = res.message;
      payload = res.payload ?? orderParams;
      response = res.response ?? null;
    }

    if (status === 'SUCCESS' || status === 'DRY_RUN') {
      this.activeOrders.set(signal.setupId, {
        setupId: signal.setupId,
        instrument: signal.instrument,
        microSymbol: sizing.targetSymbol,
        tradingStyle: signal.tradingStyle,
        bias: signal.bias,
        contracts: sizing.contracts,
        entryPrice: sizing.roundedEntry,
        estimatedRiskUsd: sizing.estimatedRiskUsd,
        brokerOrderId,
        stopOrderId,
        contractId,
        breakEvenSent: false
      });

      // Mirror into existing vps_trade_sync table for audit visibility
      try {
        await queries.upsertVpsTradeSync({
          setup_id: signal.setupId,
          ticket_number: brokerOrderId || undefined,
          lots: sizing.contracts,
          executed_action: `${isDryRun ? 'DRY_' : ''}${signal.bias.toUpperCase()}_${sizing.targetSymbol}`,
          outcome_status: 'PENDING_LIMIT',
          root_cause_notes: message,
          vps_timestamp: new Date().toISOString()
        });
      } catch {
        // Non-blocking audit mirror
      }
    }

    const rec = await recordBrokerOrder({
      setup_id: signal.setupId,
      instrument: signal.instrument,
      micro_symbol: sizing.targetSymbol,
      trading_style: signal.tradingStyle,
      bias: signal.bias,
      action: 'PLACE_ENTRY',
      adapter: config.adapter,
      dry_run: isDryRun ? 1 : 0,
      contracts: sizing.contracts,
      entry_price: sizing.roundedEntry,
      stop_price: sizing.roundedStop,
      tp1_price: sizing.roundedTp1,
      tp2_price: sizing.roundedTp2,
      estimated_risk_usd: sizing.estimatedRiskUsd,
      realized_pnl_usd: null,
      broker_order_id: brokerOrderId,
      stop_order_id: stopOrderId,
      contract_id: contractId,
      status,
      message,
      payload_json: JSON.stringify(payload),
      response_json: response ? JSON.stringify(response) : null
    });

    logger.info({ setupId: signal.setupId, status, micro: sizing.targetSymbol, contracts: sizing.contracts }, message);
    return rec;
  }

  async handleCancelPending(setupId: string, reason: string): Promise<void> {
    const config = await getBrokerFeedConfig();
    const tracked = this.activeOrders.get(setupId) || (await this.hydrateTracked(setupId));
    if (!tracked) return;

    this.activeOrders.delete(setupId);

    let status: 'SUCCESS' | 'DRY_RUN' | 'FAILED' = 'DRY_RUN';
    let message = `[DRY-RUN] Cancelled pending ${tracked.microSymbol} order (${reason})`;
    let response: any = null;

    if (!config.dryRun && config.enabled) {
      if (config.adapter === 'projectx' && tracked.brokerOrderId) {
        const px = new ProjectXAdapter(config.projectX);
        const res = await px.cancelOrder(tracked.brokerOrderId);
        status = res.success ? 'SUCCESS' : 'FAILED';
        message = res.message;
        response = res.response;
      } else if (config.adapter === 'webhook') {
        const wh = new WebhookAdapter(config.webhook);
        const res = await wh.cancelOrder(tracked.microSymbol, setupId);
        status = res.success ? 'SUCCESS' : 'FAILED';
        message = res.message;
        response = res.response;
      }
    }

    await recordBrokerOrder({
      setup_id: setupId,
      instrument: tracked.instrument,
      micro_symbol: tracked.microSymbol,
      trading_style: tracked.tradingStyle,
      bias: tracked.bias,
      action: 'CANCEL_PENDING',
      adapter: config.adapter,
      dry_run: config.dryRun ? 1 : 0,
      contracts: tracked.contracts,
      entry_price: tracked.entryPrice,
      stop_price: null,
      tp1_price: null,
      tp2_price: null,
      estimated_risk_usd: tracked.estimatedRiskUsd,
      realized_pnl_usd: null,
      broker_order_id: tracked.brokerOrderId,
      stop_order_id: tracked.stopOrderId,
      contract_id: tracked.contractId,
      status,
      message,
      payload_json: JSON.stringify({ setupId, reason }),
      response_json: response ? JSON.stringify(response) : null
    });
  }

  async handleBreakEven(setupId: string, entryPrice: number, reason: string): Promise<void> {
    const config = await getBrokerFeedConfig();
    if (!config.sendBreakEvenSignals) return;

    const tracked = this.activeOrders.get(setupId) || (await this.hydrateTracked(setupId));
    if (!tracked || tracked.breakEvenSent) return;
    tracked.breakEvenSent = true;

    const bePrice = Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : tracked.entryPrice;
    let status: 'SUCCESS' | 'DRY_RUN' | 'FAILED' = 'DRY_RUN';
    let message = `[DRY-RUN] Moved ${tracked.microSymbol} Stop Loss to Break-Even @ ${bePrice} (${reason})`;
    let response: any = null;

    if (!config.dryRun && config.enabled) {
      if (config.adapter === 'projectx' && tracked.contractId) {
        const px = new ProjectXAdapter(config.projectX);
        const res = await px.moveStopToBreakEven(tracked.contractId, bePrice, tracked.stopOrderId);
        status = res.success ? 'SUCCESS' : 'FAILED';
        message = res.message;
        response = res.response;
      } else if (config.adapter === 'webhook') {
        const wh = new WebhookAdapter(config.webhook);
        const res = await wh.moveStopToBreakEven(tracked.microSymbol, bePrice, setupId);
        status = res.success ? 'SUCCESS' : 'FAILED';
        message = res.message;
        response = res.response;
      }
    }

    await recordBrokerOrder({
      setup_id: setupId,
      instrument: tracked.instrument,
      micro_symbol: tracked.microSymbol,
      trading_style: tracked.tradingStyle,
      bias: tracked.bias,
      action: 'MOVE_BREAKEVEN',
      adapter: config.adapter,
      dry_run: config.dryRun ? 1 : 0,
      contracts: tracked.contracts,
      entry_price: tracked.entryPrice,
      stop_price: bePrice,
      tp1_price: null,
      tp2_price: null,
      estimated_risk_usd: 0,
      realized_pnl_usd: null,
      broker_order_id: tracked.brokerOrderId,
      stop_order_id: tracked.stopOrderId,
      contract_id: tracked.contractId,
      status,
      message,
      payload_json: JSON.stringify({ setupId, newStopPrice: bePrice, reason }),
      response_json: response ? JSON.stringify(response) : null
    });
  }

  async handleResolved(setupId: string, realizedR: number, outcomeType: string): Promise<void> {
    const config = await getBrokerFeedConfig();
    const tracked = this.activeOrders.get(setupId) || (await this.hydrateTracked(setupId));
    if (!tracked) return;

    this.activeOrders.delete(setupId);
    const realizedPnlUsd = Number((realizedR * tracked.estimatedRiskUsd).toFixed(2));

    await recordBrokerOrder({
      setup_id: setupId,
      instrument: tracked.instrument,
      micro_symbol: tracked.microSymbol,
      trading_style: tracked.tradingStyle,
      bias: tracked.bias,
      action: 'FLATTEN',
      adapter: config.adapter,
      dry_run: config.dryRun ? 1 : 0,
      contracts: tracked.contracts,
      entry_price: tracked.entryPrice,
      stop_price: null,
      tp1_price: null,
      tp2_price: null,
      estimated_risk_usd: tracked.estimatedRiskUsd,
      realized_pnl_usd: realizedPnlUsd,
      broker_order_id: tracked.brokerOrderId,
      stop_order_id: tracked.stopOrderId,
      contract_id: tracked.contractId,
      status: config.dryRun ? 'DRY_RUN' : 'SUCCESS',
      message: `Trade resolved (${outcomeType}): ${realizedR >= 0 ? '+' : ''}${realizedR.toFixed(2)}R (${realizedPnlUsd >= 0 ? '+' : ''}$${realizedPnlUsd.toFixed(2)})`,
      payload_json: JSON.stringify({ setupId, outcomeType, realizedR }),
      response_json: null
    });
  }

  async flattenAllPositions(reason = 'manual_emergency_flatten'): Promise<{ success: boolean; message: string }> {
    const config = await getBrokerFeedConfig();
    const trackedSymbols = Array.from(new Set(Array.from(this.activeOrders.values()).map((o) => o.microSymbol)));
    this.activeOrders.clear();

    let success = true;
    let message = `[DRY-RUN] Flattened all tracked positions (${reason}).`;
    let response: any = null;

    if (!config.dryRun) {
      if (config.adapter === 'projectx') {
        const px = new ProjectXAdapter(config.projectX);
        const res = await px.flattenAll();
        success = res.success;
        message = res.message;
        response = res.response;
      } else {
        const wh = new WebhookAdapter(config.webhook);
        const res = await wh.flattenAll(trackedSymbols);
        success = res.success;
        message = res.message;
        response = res.response;
      }
    }

    await recordBrokerOrder({
      setup_id: `flatten_${Date.now()}`,
      instrument: 'ALL',
      micro_symbol: trackedSymbols.join(',') || 'ALL',
      trading_style: 'SYSTEM',
      bias: 'flat',
      action: 'FLATTEN_ALL',
      adapter: config.adapter,
      dry_run: config.dryRun ? 1 : 0,
      contracts: 0,
      entry_price: null,
      stop_price: null,
      tp1_price: null,
      tp2_price: null,
      estimated_risk_usd: 0,
      realized_pnl_usd: null,
      broker_order_id: null,
      stop_order_id: null,
      contract_id: null,
      status: config.dryRun ? 'DRY_RUN' : success ? 'SUCCESS' : 'FAILED',
      message,
      payload_json: JSON.stringify({ reason, trackedSymbols }),
      response_json: response ? JSON.stringify(response) : null
    });

    return { success, message };
  }

  async testConnection(configOverride?: BrokerFeedConfig): Promise<{
    success: boolean;
    message: string;
    accounts?: Array<{ id: string; name: string; balance?: number; canTrade?: boolean }>;
  }> {
    const config = configOverride || (await getBrokerFeedConfig());
    if (config.adapter === 'projectx') {
      const px = new ProjectXAdapter(config.projectX);
      return px.testConnection();
    }
    const wh = new WebhookAdapter(config.webhook);
    return wh.testConnection();
  }

  private async hydrateTracked(setupId: string): Promise<ActiveTrackedOrder | null> {
    const row = await getLatestPlacedOrderForSetup(setupId);
    if (!row) return null;
    return {
      setupId: row.setup_id,
      instrument: row.instrument,
      microSymbol: row.micro_symbol,
      tradingStyle: row.trading_style,
      bias: row.bias === 'short' ? 'short' : 'long',
      contracts: row.contracts,
      entryPrice: row.entry_price || 0,
      estimatedRiskUsd: row.estimated_risk_usd || 0,
      brokerOrderId: row.broker_order_id,
      stopOrderId: row.stop_order_id,
      contractId: row.contract_id,
      breakEvenSent: false
    };
  }

  private async checkAutoFlattenSchedule(): Promise<void> {
    try {
      const config = await getBrokerFeedConfig();
      if (!config.enabled || !config.autoFlattenEnabled || !config.autoFlattenTimeET) return;

      const todayET = getETDateString();
      if (this.lastAutoFlattenDayET === todayET) return;

      const nowHHMM = getETTimeHHMM();
      if (nowHHMM >= config.autoFlattenTimeET && nowHHMM < '17:05') {
        this.lastAutoFlattenDayET = todayET;
        if (this.activeOrders.size > 0 || !config.dryRun) {
          logger.info({ nowHHMM, target: config.autoFlattenTimeET }, '⏰ EOD Auto-Flatten triggered before futures market close.');
          await this.flattenAllPositions(`eod_auto_flatten_${config.autoFlattenTimeET}_ET`);
        }
      }
    } catch (err: any) {
      logger.warn({ error: err?.message }, 'EOD auto-flatten check failed');
    }
  }
}

export const brokerFeedDispatcher = new BrokerFeedDispatcher();

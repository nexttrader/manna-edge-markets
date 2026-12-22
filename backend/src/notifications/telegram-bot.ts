import { publishEvents, eliteFractalEvents } from './signal-events';
import { EdgeSetup } from '../discovery/types';
import { createLogger } from '../telemetry/logger';
import {
  DispatchSource,
  SignalCenterConfig,
  TakeProfitMode,
  getDispatchedSignal,
  getSignalCenterConfig,
  logDispatchAudit,
  markDispatchedSignalEvent,
  recordDispatchedSignal
} from './signal-center-store';
import {
  SignalCenterEventKey,
  SignalEventCategory,
  evaluateSignalCenterGate,
  resolveEffectiveOrderType,
  resolveSetupMarket,
  resolveSetupSource
} from './signal-center-filter';

const logger = createLogger('TelegramBotService');

export interface TelegramConfig {
  enabled: boolean;
  botToken: string;
  chatId: string;
}

export interface FormatMessageOptions {
  brandPrefix?: string;
  includeMarketInHeader?: boolean;
  effectiveOrderType?: 'MARKET' | 'LIMIT';
  effectiveTpMode?: TakeProfitMode;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Removes slashes from instrument names: EUR/USD → EURUSD */
function cleanSymbol(instrument: string): string {
  return (instrument || '').replace(/\//g, '').toUpperCase();
}

/** Formats a UTC date string as "YYYY-MM-DD HH:MM:SS UTC" */
function fmtTs(dateStr?: string): string {
  const d = dateStr ? new Date(dateStr) : new Date();
  return `${d.toISOString().replace('T', ' ').substring(0, 19)} UTC`;
}

/** Derives short Trade ID: #GBPUSD-06C7 */
export function fmtTradeId(setup: EdgeSetup): string {
  if (!setup || !setup.id) return '#SND-0001';
  const sym = cleanSymbol(setup.instrument);
  const rawId = setup.id.replace(/^test_/, '');
  const parts = rawId.split('-');
  const suffix = parts.length > 1
    ? parts[0].substring(0, 4).toUpperCase()
    : rawId.substring(Math.max(0, rawId.length - 4)).toUpperCase();
  return `#${sym}-${suffix}`;
}

/** Determines whether a setup executes as a MARKET order (e.g. Elite Fractal) vs LIMIT zone */
function isMarketOrder(setup: EdgeSetup, overrideType?: 'MARKET' | 'LIMIT'): boolean {
  if (overrideType) return overrideType === 'MARKET';
  const meta: any = (() => {
    try {
      return typeof setup.metadata === 'string' ? JSON.parse(setup.metadata || '{}') : (setup.metadata || {});
    } catch {
      return {};
    }
  })();
  return String(meta.order_type || '').toUpperCase().includes('MARKET') || resolveSetupSource(setup) === 'elite_fractal';
}

/** "🔴 SELL LIMIT" | "🟢 BUY LIMIT" | "🔴 SELL MARKET" | "🟢 BUY MARKET" */
function orderBadge(setup: EdgeSetup, overrideType?: 'MARKET' | 'LIMIT'): string {
  const isLong = (setup.bias || 'long').toLowerCase() === 'long';
  const isMarket = isMarketOrder(setup, overrideType);
  if (isLong) return isMarket ? '🟢 BUY MARKET' : '🟢 BUY LIMIT';
  return isMarket ? '🔴 SELL MARKET' : '🔴 SELL LIMIT';
}

/** "SND FOREX" | "SND FUTURES" | "EFractal FOREX" | "EFractal FUTURES" (NEVER mentions Manna) */
function mktPrefix(setup: EdgeSetup, options?: FormatMessageOptions): string {
  const source = resolveSetupSource(setup);
  const defaultBrand = source === 'elite_fractal' ? 'EFractal' : 'SND';
  const rawBrand = options?.brandPrefix || defaultBrand;
  const safeBrand = /manna/i.test(rawBrand) ? defaultBrand : rawBrand;
  const includeMarket = options?.includeMarketInHeader !== false;
  if (!includeMarket) return safeBrand;
  const mkt = resolveSetupMarket(setup) === 'forex' ? 'FOREX' : 'FUTURES';
  return `${safeBrand} ${mkt}`;
}

// ─── Service ──────────────────────────────────────────────────────────────────

interface TelegramQueueItem {
  id: string;
  description: string;
  execute: () => Promise<Response>;
  resolve: (value: boolean) => void;
  reject: (reason?: any) => void;
  retries: number;
}

class TelegramBotService {
  private config: TelegramConfig = { enabled: false, botToken: '', chatId: '' };
  private isInitialized = false;

  // ── Rate Limiting Queue State ──
  private queue: TelegramQueueItem[] = [];
  private isProcessingQueue = false;
  private minIntervalMs = 1100; // Telegram chat limit is 1 req/sec; 1100ms guarantees safe margin
  private lastDispatchTime = 0;

  public init() {
    if (this.isInitialized) return;

    const botToken   = process.env.TELEGRAM_BOT_TOKEN || '';
    const chatId     = process.env.TELEGRAM_CHAT_ID || '';
    const enabledStr = process.env.TELEGRAM_ENABLED;
    const enabled    = enabledStr !== undefined ? enabledStr === 'true' : Boolean(botToken && chatId);

    this.config = { enabled, botToken, chatId };
    this.isInitialized = true;

    if (!enabled || !botToken || !chatId) {
      logger.info('Telegram Bot Service initialized (DISABLED — waiting for TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID)');
    } else {
      logger.info({ chatId }, '🚀 Telegram Bot Service initialized & active (routed through Signal Center)');
    }

    // 1. SND Pipeline Events
    publishEvents.on('setup_created',        (setup: EdgeSetup) => this.handleSetupCreated(setup));
    publishEvents.on('setup_entered',        (setup: EdgeSetup) => this.handleSetupEntered(setup));
    publishEvents.on('setup_breakeven',      (setup: EdgeSetup) => this.handleBreakevenReached(setup));
    publishEvents.on('breakeven_reached',    (setup: EdgeSetup) => this.handleBreakevenReached(setup));
    publishEvents.on('setup_runner_started', (payload: any)     => this.handleRunnerStarted(payload));
    publishEvents.on('target1_hit',          (setup: EdgeSetup) => this.handleTarget1Hit(setup));
    publishEvents.on('target2_hit',          (setup: EdgeSetup) => this.handleTarget2Hit(setup));
    publishEvents.on('setup_resolved',       (payload: any)     => this.handleSetupResolved(payload));
    publishEvents.on('setup_invalidated',    (payload: any)     => this.handleSetupInvalidated(payload));
    publishEvents.on('setup_superseded',     (payload: any)     => this.handleSetupSuperseded(payload));

    // 2. Isolated EFractal Pipeline Events (never exposed to public/client/broker streams)
    eliteFractalEvents.on('ef_setup_created',   (setup: EdgeSetup) => this.handleSetupCreated(setup, 'elite_fractal'));
    eliteFractalEvents.on('ef_setup_breakeven', (setup: EdgeSetup) => this.handleBreakevenReached(setup, 'elite_fractal'));
    eliteFractalEvents.on('ef_setup_tp1_hit',   (setup: EdgeSetup) => this.handleTarget1Hit(setup, 'elite_fractal'));
    eliteFractalEvents.on('ef_setup_resolved',  (payload: any)     => this.handleEFractalResolved(payload));
  }

  public getConfig(): TelegramConfig { return this.config; }

  /** Internal queue pacing and inspection helpers */
  public getQueueLength(): number { return this.queue.length; }
  public setMinIntervalMs(ms: number): void { this.minIntervalMs = ms; }

  /** Waits until all currently enqueued Telegram dispatches have completed */
  public async drainQueue(): Promise<void> {
    while (this.queue.length > 0 || this.isProcessingQueue) {
      await new Promise(r => setTimeout(r, 50));
    }
  }

  // ── Queue Processing Engine ──────────────────────────────────────────────────

  private enqueue(
    description: string,
    execute: () => Promise<Response>
  ): Promise<boolean> {
    return new Promise((resolve, reject) => {
      this.queue.push({
        id: Math.random().toString(36).substring(2, 9),
        description,
        execute,
        resolve,
        reject,
        retries: 0
      });
      this.processQueue().catch(err => {
        logger.error({ err: err.message }, 'Unexpected error running Telegram queue processor');
      });
    });
  }

  private async processQueue(): Promise<void> {
    if (this.isProcessingQueue) return;
    this.isProcessingQueue = true;

    try {
      while (this.queue.length > 0) {
        const item = this.queue[0];

        // Enforce rate limiting pacing: ensure minimum gap of minIntervalMs between dispatches
        const now = Date.now();
        const elapsed = now - this.lastDispatchTime;
        if (elapsed < this.minIntervalMs) {
          const waitTime = this.minIntervalMs - elapsed;
          await new Promise(r => setTimeout(r, waitTime));
        }

        try {
          const res = await item.execute();
          this.lastDispatchTime = Date.now();

          if (res.ok) {
            this.queue.shift();
            logger.info({ description: item.description }, 'Telegram message dispatched successfully');
            item.resolve(true);
          } else if (res.status === 429) {
            let retryAfter = 3;
            try {
              const data: any = await res.json();
              if (data?.parameters?.retry_after) {
                retryAfter = Number(data.parameters.retry_after);
              }
            } catch {}

            const pauseMs = (retryAfter * 1000) + 500;
            logger.warn(
              { description: item.description, status: 429, retryAfter, pauseMs },
              'Telegram 429 rate limit hit. Pausing queue and retrying...'
            );

            item.retries++;
            if (item.retries > 5) {
              logger.error({ description: item.description }, 'Telegram message dropped after exceeding max 429 retries (5)');
              this.queue.shift();
              item.resolve(false);
            } else {
              await new Promise(r => setTimeout(r, pauseMs));
            }
          } else if (res.status >= 500 && res.status <= 599) {
            item.retries++;
            if (item.retries > 3) {
              logger.error({ status: res.status, description: item.description }, 'Telegram server error: dropped after 3 retries');
              this.queue.shift();
              item.resolve(false);
            } else {
              const backoffMs = item.retries * 1500;
              logger.warn({ status: res.status, backoffMs }, 'Telegram 5xx error. Retrying after backoff...');
              await new Promise(r => setTimeout(r, backoffMs));
            }
          } else {
            const errorText = await res.text().catch(() => '');
            logger.error({ status: res.status, error: errorText, description: item.description }, 'Failed to send Telegram message (permanent error)');
            this.queue.shift();
            item.resolve(false);
          }
        } catch (err: any) {
          item.retries++;
          if (item.retries > 3) {
            logger.error({ err: err.message, description: item.description }, 'Network error during Telegram dispatch: dropped after 3 retries');
            this.queue.shift();
            item.resolve(false);
          } else {
            logger.warn({ err: err.message, retries: item.retries }, 'Network error contacting Telegram. Retrying in 2s...');
            await new Promise(r => setTimeout(r, 2000));
          }
        }
      }
    } finally {
      this.isProcessingQueue = false;
    }
  }

  // ── Core send ──────────────────────────────────────────────────────────────

  /** Hard firewall: ZERO mention of "Manna" may ever be sent to Telegram from any code path. */
  private static readonly FORBIDDEN_BRAND_REGEX = /manna/i;

  public async sendMessage(text: string, parseMode: 'HTML' | 'Markdown' = 'HTML'): Promise<boolean> {
    if (TelegramBotService.FORBIDDEN_BRAND_REGEX.test(text || '')) {
      logger.error(
        { preview: (text || '').substring(0, 80).replace(/\n/g, ' ') },
        'BLOCKED Telegram sendMessage: content contains forbidden "Manna" reference'
      );
      return false;
    }

    const { enabled, botToken, chatId } = this.config;
    if (!enabled || !botToken || !chatId) {
      logger.debug('Skipping Telegram send: Bot disabled or missing credentials');
      return false;
    }

    const url = `https://api.telegram.org/bot${botToken}/sendMessage`;
    const payload = {
      chat_id: chatId,
      text,
      parse_mode: parseMode,
      disable_web_page_preview: true
    };

    return this.enqueue(text.substring(0, 45).replace(/\n/g, ' '), () => {
      return fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    });
  }

  public async sendDocument(
    fileBuffer: Buffer,
    filename: string,
    caption?: string,
    parseMode: 'HTML' | 'Markdown' = 'HTML'
  ): Promise<boolean> {
    if (
      TelegramBotService.FORBIDDEN_BRAND_REGEX.test(filename || '') ||
      TelegramBotService.FORBIDDEN_BRAND_REGEX.test(caption || '')
    ) {
      logger.error(
        { filename, captionPreview: (caption || '').substring(0, 80).replace(/\n/g, ' ') },
        'BLOCKED Telegram sendDocument: filename or caption contains forbidden "Manna" reference'
      );
      return false;
    }

    const { enabled, botToken, chatId } = this.config;
    if (!enabled || !botToken || !chatId) {
      logger.debug('Skipping Telegram sendDocument: Bot disabled or missing credentials');
      return false;
    }

    const url = `https://api.telegram.org/bot${botToken}/sendDocument`;

    return this.enqueue(`doc:${filename}`, () => {
      const formData = new FormData();
      formData.append('chat_id', chatId);
      const blob = new Blob([new Uint8Array(fileBuffer)], { type: 'application/pdf' });
      formData.append('document', blob, filename);
      if (caption) {
        formData.append('caption', caption);
        formData.append('parse_mode', parseMode);
      }
      return fetch(url, {
        method: 'POST',
        body: formData
      });
    });
  }

  public async sendSignalAuditReport(
    reportData: any,
    pdfBuffer: Buffer,
    force: boolean = false
  ): Promise<boolean> {
    if (!force) {
      try {
        const scConfig = await getSignalCenterConfig();
        const decision = await evaluateSignalCenterGate({
          config: scConfig,
          category: 'report',
          eventKey: 'notify_signal_audit_report'
        });
        if (!decision.allowed) {
          logger.debug({ reason: decision.reason }, 'Signal audit report suppressed by Signal Center');
          return false;
        }
      } catch {}
    }

    const filename = `SND_Signal_Audit_Report_${reportData.reportNumber}_${reportData.tradingDate}.pdf`;
    const sessionLabel = reportData.sessionName ? reportData.sessionName.toUpperCase().replace(/_/g, ' ') : 'SESSION';
    const caption = `📋 <b>SND SIGNALS — SIGNAL-BY-SIGNAL AUDIT REPORT #${reportData.reportNumber}</b>
━━━━━━━━━━━━━━━━━━━━━
📅 <b>Trading Day:</b> <code>${reportData.tradingDate} (From 8:00 PM EST)</code>
⏱️ <b>Pre-Scan Check:</b> 30m before ${sessionLabel} Scan
📊 <b>Total Signals Audited:</b> ${reportData.signalsCount}
🟢 <b>Wins / In-Profit:</b> ${reportData.winsCount} | 🔴 <b>Losses:</b> ${reportData.lossesCount}
🛡️ <b>Breakeven / Active:</b> ${reportData.activeCount} | ⛔ <b>Cancelled / Rejected:</b> ${reportData.cancelledCount + reportData.failedCount}
━━━━━━━━━━━━━━━━━━━━━
<i>Attached is the comprehensive signal-by-signal audit PDF table with Trade IDs, broker execution status, and root cause notes.</i>`;

    return await this.sendDocument(pdfBuffer, filename, caption);
  }

  /**
   * Central Signal Center gate + dispatch + audit logger.
   */
  private resolveCloseReasonForEvent(
    key: SignalCenterEventKey,
    effectiveTpMode: TakeProfitMode,
    options?: { convertToRunnerBeExit?: boolean; tp1AlreadySent?: boolean }
  ): string | null {
    if (key === 'notify_tp1_hit') {
      if (options?.convertToRunnerBeExit || options?.tp1AlreadySent) return 'runner_be_hit';
      if (effectiveTpMode === 'full_close_2r') return 'tp1_hit';
      return null;
    }
    if (key === 'notify_tp2_hit') return 'tp2_hit';
    if (key === 'notify_sl_hit') return 'sl_hit';
    if (key === 'notify_be_hit') return 'be_hit';
    if (key === 'notify_invalidation' || key === 'notify_superseded_cancel') return key;
    return null;
  }

  public async dispatchThroughSignalCenter(params: {
    key: SignalCenterEventKey;
    category: SignalEventCategory;
    setup: EdgeSetup;
    explicitSource?: DispatchSource;
    formatMessage: (opts: FormatMessageOptions, convertToRunnerBeExit?: boolean) => string;
    now?: Date;
  }): Promise<{ sent: boolean; reason: string; text?: string }> {
    const { key, category, setup, explicitSource, formatMessage, now } = params;
    const scConfig = await getSignalCenterConfig();

    const gate = await evaluateSignalCenterGate({
      config: scConfig,
      category,
      eventKey: key,
      setup,
      explicitSource,
      now
    });

    const tradeId = fmtTradeId(setup);
    const market = resolveSetupMarket(setup);
    const eventTypeUpper = (gate.convertToRunnerBeExit ? 'STATUS' : category.toUpperCase()) as 'SIGNAL' | 'MANAGE' | 'STATUS' | 'REPORT';

    if (!gate.allowed) {
      // Single source of truth: if this is a closing lifecycle event for a dispatched trade,
      // mark it closed internally even though the Telegram alert was suppressed (e.g. MANAGE group OFF).
      if ((category === 'manage' || category === 'status') && setup?.id) {
        const tracked = gate.dispatchedRecord ?? await getDispatchedSignal(setup.id);
        if (tracked && !tracked.closed_at) {
          const closeReason = this.resolveCloseReasonForEvent(
            key,
            tracked.tp_mode || gate.effectiveTpMode,
            { convertToRunnerBeExit: gate.convertToRunnerBeExit, tp1AlreadySent: Boolean(tracked.tp1_sent) }
          );
          if (closeReason) {
            await markDispatchedSignalEvent(setup.id, { closed: true, closeReason });
            logger.info(
              { key, instrument: setup.instrument, setupId: setup.id, closeReason, gateReason: gate.reason },
              'Closed dispatched Telegram record internally despite suppressed alert (single source of truth)'
            );
          }
        }
      }
      logger.debug({ key, instrument: setup.instrument, source: gate.source, reason: gate.reason }, 'Telegram message suppressed by Signal Center');
      await logDispatchAudit({
        setup_id: setup.id || null,
        trade_id: tradeId,
        source: gate.source,
        event_type: eventTypeUpper,
        event_key: key,
        instrument: setup.instrument || null,
        market,
        bias: setup.bias || null,
        decision: 'SUPPRESSED',
        reason: gate.reason,
        message_preview: null
      });
      return { sent: false, reason: gate.reason };
    }

    const fmtOpts: FormatMessageOptions = {
      brandPrefix: gate.brandPrefix,
      includeMarketInHeader: scConfig.branding.includeMarketInHeader,
      effectiveOrderType: gate.effectiveOrderType,
      effectiveTpMode: gate.effectiveTpMode
    };

    const text = formatMessage(fmtOpts, gate.convertToRunnerBeExit);
    const sent = await this.sendMessage(text);

    if (sent) {
      if (category === 'signal' && key === 'notify_new_signal') {
        await recordDispatchedSignal({
          setupId: setup.id,
          source: gate.source,
          brandPrefix: gate.brandPrefix,
          tradeId,
          instrument: setup.instrument,
          market,
          bias: setup.bias || 'long',
          orderType: gate.effectiveOrderType,
          tpMode: gate.effectiveTpMode
        });
      } else if (key === 'notify_move_to_breakeven') {
        await markDispatchedSignalEvent(setup.id, { beSent: true });
      } else if (key === 'notify_tp1_hit') {
        if (gate.convertToRunnerBeExit) {
          await markDispatchedSignalEvent(setup.id, { closed: true, closeReason: 'runner_be_hit' });
        } else if (gate.effectiveTpMode === 'full_close_2r') {
          await markDispatchedSignalEvent(setup.id, { tp1Sent: true, closed: true, closeReason: 'tp1_hit' });
        } else {
          await markDispatchedSignalEvent(setup.id, { tp1Sent: true });
        }
      } else if (key === 'notify_tp2_hit') {
        await markDispatchedSignalEvent(setup.id, { tp2Sent: true, closed: true, closeReason: 'tp2_hit' });
      } else if (key === 'notify_sl_hit') {
        await markDispatchedSignalEvent(setup.id, { closed: true, closeReason: 'sl_hit' });
      } else if (key === 'notify_be_hit') {
        await markDispatchedSignalEvent(setup.id, { closed: true, closeReason: 'be_hit' });
      } else if (key === 'notify_invalidation' || key === 'notify_superseded_cancel') {
        await markDispatchedSignalEvent(setup.id, { closed: true, closeReason: key });
      }
    } else if ((category === 'manage' || category === 'status') && setup?.id) {
      // Single source of truth: even if Telegram send failed / bot disabled, mark closing events closed.
      const closeReason = this.resolveCloseReasonForEvent(
        key,
        gate.effectiveTpMode,
        { convertToRunnerBeExit: gate.convertToRunnerBeExit, tp1AlreadySent: Boolean(gate.dispatchedRecord?.tp1_sent) }
      );
      if (closeReason) {
        await markDispatchedSignalEvent(setup.id, { closed: true, closeReason });
      }
    }

    await logDispatchAudit({
      setup_id: setup.id || null,
      trade_id: tradeId,
      source: gate.source,
      event_type: eventTypeUpper,
      event_key: gate.convertToRunnerBeExit ? 'notify_be_hit' : key,
      instrument: setup.instrument || null,
      market,
      bias: setup.bias || null,
      decision: sent ? 'SENT' : 'FAILED',
      reason: sent ? gate.reason : `${gate.reason} (Telegram credentials disabled or send failed)`,
      message_preview: text
    });

    return { sent, reason: gate.reason, text };
  }

  // ── Event Handlers ─────────────────────────────────────────────────────────

  private async handleSetupCreated(setup: EdgeSetup, explicitSource?: DispatchSource) {
    if (!setup) return;
    await this.dispatchThroughSignalCenter({
      key: 'notify_new_signal',
      category: 'signal',
      setup,
      explicitSource,
      formatMessage: (opts) => this.formatSignal(setup, opts)
    });
  }

  private async handleSetupEntered(setup: EdgeSetup, explicitSource?: DispatchSource) {
    if (!setup) return;
    await this.dispatchThroughSignalCenter({
      key: 'notify_entry_triggered',
      category: 'status',
      setup,
      explicitSource,
      formatMessage: (opts) => this.formatEntryTriggeredStatus(setup, opts)
    });
  }

  private async handleBreakevenReached(setup: EdgeSetup, explicitSource?: DispatchSource) {
    if (!setup) return;
    await this.dispatchThroughSignalCenter({
      key: 'notify_move_to_breakeven',
      category: 'manage',
      setup,
      explicitSource,
      formatMessage: (opts) => this.formatBreakevenManage(setup, opts)
    });
  }

  private async handleRunnerStarted(payload: any, explicitSource?: DispatchSource) {
    const setup = payload?.setup || payload;
    if (!setup) return;
    await this.dispatchThroughSignalCenter({
      key: 'notify_tp1_hit',
      category: 'manage',
      setup,
      explicitSource,
      formatMessage: (opts, asRunnerBe) =>
        asRunnerBe ? this.formatBeExitStatus(setup, opts) : this.formatTp1Manage(setup, opts)
    });
  }

  private async handleTarget1Hit(setup: EdgeSetup, explicitSource?: DispatchSource) {
    if (!setup) return;
    await this.dispatchThroughSignalCenter({
      key: 'notify_tp1_hit',
      category: 'manage',
      setup,
      explicitSource,
      formatMessage: (opts, asRunnerBe) =>
        asRunnerBe ? this.formatBeExitStatus(setup, opts) : this.formatTp1Manage(setup, opts)
    });
  }

  private async handleTarget2Hit(setup: EdgeSetup, explicitSource?: DispatchSource) {
    if (!setup) return;
    await this.dispatchThroughSignalCenter({
      key: 'notify_tp2_hit',
      category: 'manage',
      setup,
      explicitSource,
      formatMessage: (opts) => this.formatTp2Manage(setup, opts)
    });
  }

  private async handleSetupResolved(payload: any, explicitSource?: DispatchSource) {
    const setup = payload?.setup || payload;
    const outcomeType: string = payload?.outcome?.outcome_type || payload?.outcome || '';
    if (!setup) return;
    if (outcomeType === 'tp1_hit') {
      await this.dispatchThroughSignalCenter({
        key: 'notify_tp1_hit',
        category: 'manage',
        setup,
        explicitSource,
        formatMessage: (opts, asRunnerBe) =>
          asRunnerBe ? this.formatBeExitStatus(setup, opts) : this.formatTp1Manage(setup, opts)
      });
    } else if (outcomeType === 'tp2_hit') {
      await this.dispatchThroughSignalCenter({
        key: 'notify_tp2_hit',
        category: 'manage',
        setup,
        explicitSource,
        formatMessage: (opts) => this.formatTp2Manage(setup, opts)
      });
    } else if (outcomeType === 'sl_hit') {
      await this.dispatchThroughSignalCenter({
        key: 'notify_sl_hit',
        category: 'status',
        setup,
        explicitSource,
        formatMessage: (opts) => this.formatSlHitStatus(setup, opts)
      });
    } else if (outcomeType === 'be_hit') {
      await this.dispatchThroughSignalCenter({
        key: 'notify_be_hit',
        category: 'status',
        setup,
        explicitSource,
        formatMessage: (opts) => this.formatBeExitStatus(setup, opts)
      });
    } else if (setup?.id) {
      // Single source of truth: any other terminal exit (e.g. daily_flatten_405, weekend_close, expired)
      // must still close the dispatched Telegram trade so new signals aren't blocked.
      await markDispatchedSignalEvent(setup.id, {
        closed: true,
        closedAt: (setup as any).resolved_at || undefined,
        closeReason: outcomeType || 'resolved'
      });
    }
  }

  private async handleEFractalResolved(payload: {
    setup: EdgeSetup;
    outcomeType: string;
    wasRunner?: boolean;
  }) {
    if (!payload?.setup) return;
    const { setup, outcomeType, wasRunner } = payload;

    // Runner retraced to BE after TP1 already hit -> route as BE exit (not duplicate TP1!)
    if (wasRunner && outcomeType === 'tp1_hit') {
      await this.dispatchThroughSignalCenter({
        key: 'notify_be_hit',
        category: 'status',
        setup,
        explicitSource: 'elite_fractal',
        formatMessage: (opts) => this.formatBeExitStatus(setup, opts)
      });
      return;
    }

    await this.handleSetupResolved({ setup, outcome: { outcome_type: outcomeType } }, 'elite_fractal');
  }

  private async handleSetupInvalidated(payload: { setupId: string; reason: string; setup?: EdgeSetup; superseded?: boolean }) {
    if (!payload.setup) return;
    if (payload.superseded) {
      await this.dispatchThroughSignalCenter({
        key: 'notify_superseded_cancel',
        category: 'manage',
        setup: payload.setup,
        formatMessage: (opts) => this.formatSupersededManage(payload.setup!, payload.reason, opts)
      });
    } else {
      await this.dispatchThroughSignalCenter({
        key: 'notify_invalidation',
        category: 'manage',
        setup: payload.setup,
        formatMessage: (opts) => this.formatInvalidatedManage(payload.setup!, payload.reason, opts)
      });
    }
  }

  private async handleSetupSuperseded(payload: { setup: EdgeSetup; reason?: string }) {
    if (!payload?.setup) return;
    await this.dispatchThroughSignalCenter({
      key: 'notify_superseded_cancel',
      category: 'manage',
      setup: payload.setup,
      formatMessage: (opts) => this.formatSupersededManage(payload.setup, payload.reason, opts)
    });
  }

  // ── Message Formatters (Zero mention of "Manna") ───────────────────────────

  // ── SIGNAL ────────────────────────────────────────────────────────────────

  public formatSignal(setup: EdgeSetup, options?: FormatMessageOptions): string {
    const p    = mktPrefix(setup, options);
    const id   = fmtTradeId(setup);
    const sym  = cleanSymbol(setup.instrument);
    const conv = setup.conviction_score ? `${setup.conviction_score}%` : 'N/A';
    const tpMode: TakeProfitMode = options?.effectiveTpMode || 'full_close_2r';

    let targetBlock: string;
    if (tpMode === 'full_close_2r') {
      targetBlock = `🎯 <b>TP1 (+2R):</b> <code>${setup.tp1}</code>`;
    } else if (tpMode === 'full_close_3r') {
      targetBlock = `🏆 <b>TP1 (+3R):</b> <code>${setup.tp2 ?? setup.tp1}</code>`;
    } else {
      targetBlock = `🎯 <b>TP1 (+2R):</b> <code>${setup.tp1}</code>\n🏆 <b>TP2 (+3R):</b> <code>${setup.tp2 ?? 'Open Runner'}</code>`;
    }

    const isMarket = isMarketOrder(setup, options?.effectiveOrderType);
    const entryLine = isMarket
      ? `📍 <b>Entry Price:</b> <code>${setup.entry_price_recorded || setup.entry_zone_mid || setup.entry_zone_low}</code>`
      : `📍 <b>Entry Zone:</b> <code>${setup.entry_zone_low} – ${setup.entry_zone_high}</code>`;

    return `<b>🟡 ${p} SIGNAL ⚡</b>
━━━━━━━━━━━━━━━━━━━━━
🆔 <b>Trade ID:</b> <code>${id}</code>
📊 <b>Asset:</b> ${sym}
🎯 <b>Order:</b> ${orderBadge(setup, options?.effectiveOrderType)}
${entryLine}
🛑 <b>Stop Loss:</b> <code>${setup.stop}</code>
${targetBlock}
🔥 <b>Conviction:</b> <b>${conv}</b>
📅 <b>Date &amp; Time:</b> <code>${fmtTs(setup.created_at)}</code>
━━━━━━━━━━━━━━━━━━━━━
<i>Execute with discipline &amp; proper risk management.</i>`;
  }

  // ── STATUS ────────────────────────────────────────────────────────────────

  public formatEntryTriggeredStatus(setup: EdgeSetup, options?: FormatMessageOptions): string {
    const p      = mktPrefix(setup, options);
    const id     = fmtTradeId(setup);
    const sym    = cleanSymbol(setup.instrument);
    const fillPx = setup.entry_price_recorded || setup.entry_zone_mid || setup.entry_zone_low;
    const tpMode: TakeProfitMode = options?.effectiveTpMode || 'full_close_2r';

    let targetBlock: string;
    if (tpMode === 'full_close_2r') {
      targetBlock = `🎯 <b>TP1 (+2R):</b> <code>${setup.tp1}</code>`;
    } else if (tpMode === 'full_close_3r') {
      targetBlock = `🏆 <b>TP1 (+3R):</b> <code>${setup.tp2 ?? setup.tp1}</code>`;
    } else {
      targetBlock = `🎯 <b>TP1 (+2R):</b> <code>${setup.tp1}</code>\n🏆 <b>TP2 (+3R):</b> <code>${setup.tp2 ?? 'Open Runner'}</code>`;
    }

    return `<b>⚡ ${p} STATUS ⚡</b>
━━━━━━━━━━━━━━━━━━━━━
🆔 <b>Trade ID:</b> <code>${id}</code>
📊 <b>Asset:</b> ${sym}
🎯 <b>Order:</b> ${orderBadge(setup, options?.effectiveOrderType)} (FILLED)
📍 <b>Fill Price:</b> <code>${fillPx}</code>
🛑 <b>Stop Loss:</b> <code>${setup.stop}</code>
${targetBlock}
📢 <b>Status:</b> ORDER FILLED — Trade is now <b>LIVE</b> in the market.
📅 <b>Date &amp; Time:</b> <code>${fmtTs(setup.entry_triggered_at)}</code>
━━━━━━━━━━━━━━━━━━━━━`;
  }

  public formatSlHitStatus(setup: EdgeSetup, options?: FormatMessageOptions): string {
    const p   = mktPrefix(setup, options);
    const id  = fmtTradeId(setup);
    const sym = cleanSymbol(setup.instrument);
    return `<b>🛑 ${p} STATUS ⚡</b>
━━━━━━━━━━━━━━━━━━━━━
🆔 <b>Trade ID:</b> <code>${id}</code>
📊 <b>Asset:</b> ${sym}
📢 <b>Status:</b> STOP LOSS HIT (-1.0R)
🛑 <b>Exit Price:</b> <code>${setup.stop}</code>
📅 <b>Date &amp; Time:</b> <code>${fmtTs()}</code>
━━━━━━━━━━━━━━━━━━━━━`;
  }

  public formatBeExitStatus(setup: EdgeSetup, options?: FormatMessageOptions): string {
    const p      = mktPrefix(setup, options);
    const id     = fmtTradeId(setup);
    const sym    = cleanSymbol(setup.instrument);
    const exitPx = setup.entry_price_recorded || setup.entry_zone_mid || setup.entry_zone_low;
    return `<b>🛡️ ${p} STATUS ⚡</b>
━━━━━━━━━━━━━━━━━━━━━
🆔 <b>Trade ID:</b> <code>${id}</code>
📊 <b>Asset:</b> ${sym}
📢 <b>Status:</b> BREAKEVEN EXIT (0.0R)
🛑 <b>Exit Price:</b> <code>${exitPx}</code>
📅 <b>Date &amp; Time:</b> <code>${fmtTs()}</code>
━━━━━━━━━━━━━━━━━━━━━`;
  }

  // ── MANAGE ────────────────────────────────────────────────────────────────

  public formatInvalidatedManage(setup: EdgeSetup, reason?: string, options?: FormatMessageOptions): string {
    const p   = mktPrefix(setup, options);
    const id  = fmtTradeId(setup);
    const sym = cleanSymbol(setup.instrument);
    let why = (reason || 'market_structure_breach').replace(/_/g, ' ');
    let instruction = 'Discard setup — do not enter. Pending order cancelled.';

    if (reason === 'target_reached_pre_entry') {
      why = 'Target Reached Pre-Entry (Move Completed Without Fill)';
      instruction = 'Target hit before limit order could fill. Pending order cancelled.';
    } else if (reason === 'stop_breached_pre_entry') {
      why = 'Stop Level Breached Pre-Entry (Zone Consumed)';
      instruction = 'Price broke beyond stop before filling order. Pending order cancelled.';
    } else if (reason === 'price_displaced') {
      why = 'Zone Blown Through (> 1.5x ATR Volatility Invalidation)';
      instruction = 'Price moved aggressively through zone. Pending order cancelled.';
    }

    return `<b>⛔ ${p} MANAGE ⚡</b>
━━━━━━━━━━━━━━━━━━━━━
🆔 <b>Trade ID:</b> <code>${id}</code>
📊 <b>Asset:</b> ${sym}
🎯 <b>Action:</b> CANCEL PENDING ORDER
📢 <b>Status:</b> SIGNAL INVALIDATED (PRE-ENTRY)
⚠️ <b>Reason:</b> ${why}.
👉 <b>Instruction:</b> ${instruction}
📅 <b>Date &amp; Time:</b> <code>${fmtTs()}</code>
━━━━━━━━━━━━━━━━━━━━━`;
  }

  public formatSupersededManage(setup: EdgeSetup, reason?: string, options?: FormatMessageOptions): string {
    const p   = mktPrefix(setup, options);
    const id  = fmtTradeId(setup);
    const sym = cleanSymbol(setup.instrument);
    const why = (reason || 'fresh_liquidity_scan_higher_conviction').replace(/_/g, ' ');
    return `<b>⛔ ${p} MANAGE ⚡</b>
━━━━━━━━━━━━━━━━━━━━━
🆔 <b>Trade ID:</b> <code>${id}</code>
📊 <b>Asset:</b> ${sym}
🎯 <b>Action:</b> CANCEL PENDING ORDER
📢 <b>Status:</b> SUPERSEDED / CANCELLED
⚠️ <b>Reason:</b> ${why}.
👉 <b>Instruction:</b> Delete pending order for <code>${id}</code>. New signal incoming.
📅 <b>Date &amp; Time:</b> <code>${fmtTs()}</code>
━━━━━━━━━━━━━━━━━━━━━`;
  }

  public formatBreakevenManage(setup: EdgeSetup, options?: FormatMessageOptions): string {
    const p    = mktPrefix(setup, options);
    const id   = fmtTradeId(setup);
    const sym  = cleanSymbol(setup.instrument);
    const bePx = setup.entry_price_recorded || setup.entry_zone_mid || setup.entry_zone_low;
    return `<b>🛡️ ${p} MANAGE ⚡</b>
━━━━━━━━━━━━━━━━━━━━━
🆔 <b>Trade ID:</b> <code>${id}</code>
📊 <b>Asset:</b> ${sym}
🎯 <b>Action:</b> MODIFY STOP LOSS
📢 <b>Status:</b> +1.0R GAIN ACHIEVED
👉 <b>Instruction:</b> Move Stop Loss to <code>${bePx}</code> (BE)
🔒 <b>Risk Status:</b> $0 Risk-Free
📅 <b>Date &amp; Time:</b> <code>${fmtTs()}</code>
━━━━━━━━━━━━━━━━━━━━━`;
  }

  public formatTp1Manage(setup: EdgeSetup, options?: FormatMessageOptions): string {
    const p      = mktPrefix(setup, options);
    const id     = fmtTradeId(setup);
    const sym    = cleanSymbol(setup.instrument);
    const bePx   = setup.entry_price_recorded || setup.entry_zone_mid || setup.entry_zone_low;
    const tpMode: TakeProfitMode = options?.effectiveTpMode || 'full_close_2r';

    if (tpMode === 'full_close_2r') {
      return `<b>🎯 ${p} MANAGE ⚡</b>
━━━━━━━━━━━━━━━━━━━━━
🆔 <b>Trade ID:</b> <code>${id}</code>
📊 <b>Asset:</b> ${sym}
🎯 <b>Action:</b> CLOSE FULL (100%)
📢 <b>Status:</b> TP1 HIT (+2.0R Level · +2.00R Banked)
💰 <b>Price Level:</b> <code>${setup.tp1}</code>
👉 <b>Instruction:</b> Close 100% position at TP1 (+2.0R). Trade closed in full.
📅 <b>Date &amp; Time:</b> <code>${fmtTs()}</code>
━━━━━━━━━━━━━━━━━━━━━`;
    }

    if (tpMode === 'scale_50_50') {
      return `<b>🎯 ${p} MANAGE ⚡</b>
━━━━━━━━━━━━━━━━━━━━━
🆔 <b>Trade ID:</b> <code>${id}</code>
📊 <b>Asset:</b> ${sym}
🎯 <b>Action:</b> CLOSE PARTIAL (50%)
📢 <b>Status:</b> TP1 HIT (+2.0R Level · +1.00R Banked)
💰 <b>Price Level:</b> <code>${setup.tp1}</code>
👉 <b>Instruction:</b> Close 50% lot size at TP1 (+2.0R). Keep remaining 50% runner open for TP2 with Stop Loss locked at Breakeven (<code>${bePx}</code>).
📅 <b>Date &amp; Time:</b> <code>${fmtTs()}</code>
━━━━━━━━━━━━━━━━━━━━━`;
    }

    return `<b>🎯 ${p} MANAGE ⚡</b>
━━━━━━━━━━━━━━━━━━━━━
🆔 <b>Trade ID:</b> <code>${id}</code>
📊 <b>Asset:</b> ${sym}
🎯 <b>Action:</b> CLOSE PARTIAL (80%)
📢 <b>Status:</b> TP1 HIT (+2.0R Level · +1.60R Banked)
💰 <b>Price Level:</b> <code>${setup.tp1}</code>
👉 <b>Instruction:</b> Close 80% lot size at TP1 (+2.0R). Keep remaining 20% runner open for TP2 with Stop Loss locked at Breakeven (<code>${bePx}</code>).
📅 <b>Date &amp; Time:</b> <code>${fmtTs()}</code>
━━━━━━━━━━━━━━━━━━━━━`;
  }

  public formatTp2Manage(setup: EdgeSetup, options?: FormatMessageOptions): string {
    const p      = mktPrefix(setup, options);
    const id     = fmtTradeId(setup);
    const sym    = cleanSymbol(setup.instrument);
    const tpMode: TakeProfitMode = options?.effectiveTpMode || 'scale_80_20';

    if (tpMode === 'full_close_3r') {
      return `<b>🏆 ${p} MANAGE ⚡</b>
━━━━━━━━━━━━━━━━━━━━━
🆔 <b>Trade ID:</b> <code>${id}</code>
📊 <b>Asset:</b> ${sym}
🎯 <b>Action:</b> CLOSE FULL (100%)
📢 <b>Status:</b> TP2 HIT (+3.0R Level · +3.00R Banked)
💰 <b>Price Level:</b> <code>${setup.tp2 ?? setup.tp1}</code>
🎉 <b>Result:</b> Full target achieved! 100% closed at +3.0R.
📅 <b>Date &amp; Time:</b> <code>${fmtTs()}</code>
━━━━━━━━━━━━━━━━━━━━━`;
    }

    if (tpMode === 'scale_50_50') {
      return `<b>🏆 ${p} MANAGE ⚡</b>
━━━━━━━━━━━━━━━━━━━━━
🆔 <b>Trade ID:</b> <code>${id}</code>
📊 <b>Asset:</b> ${sym}
🎯 <b>Action:</b> CLOSE REMAINING 50% RUNNER
📢 <b>Status:</b> TP2 HIT (+3.0R Level · +2.50R Blended Net)
💰 <b>Price Level:</b> <code>${setup.tp2 ?? setup.tp1}</code>
🎉 <b>Result:</b> TP2 runner target achieved! 50% @ +2.0R + 50% @ +3.0R = +2.50R blended profit.
📅 <b>Date &amp; Time:</b> <code>${fmtTs()}</code>
━━━━━━━━━━━━━━━━━━━━━`;
    }

    return `<b>🏆 ${p} MANAGE ⚡</b>
━━━━━━━━━━━━━━━━━━━━━
🆔 <b>Trade ID:</b> <code>${id}</code>
📊 <b>Asset:</b> ${sym}
🎯 <b>Action:</b> CLOSE REMAINING 20% RUNNER
📢 <b>Status:</b> TP2 HIT (+3.0R Level · +2.20R Blended Net)
💰 <b>Price Level:</b> <code>${setup.tp2 ?? setup.tp1}</code>
🎉 <b>Result:</b> TP2 runner target achieved! 80% @ +2.0R + 20% @ +3.0R = +2.20R blended profit.
📅 <b>Date &amp; Time:</b> <code>${fmtTs()}</code>
━━━━━━━━━━━━━━━━━━━━━`;
  }

  /** Builds live preview messages for the Super Admin Signal Center UI */
  public buildPreviewMessages(
    source: 'snd' | 'efractal',
    market: 'forex' | 'futures',
    config: SignalCenterConfig
  ): {
    signal: string;
    tp1Manage: string;
    tp2Manage: string;
    beManage: string;
    slStatus: string;
    beStatus: string;
  } {
    const isFx = market === 'forex';
    const isEf = source === 'efractal';
    const sampleSetup: EdgeSetup = {
      id: isEf ? 'ef_GBP_USD_1733900000_k9a2' : '06c7a89b-0000-4000-8000-000000000001',
      instrument: isFx ? 'GBP/USD' : 'GC',
      market,
      created_at: new Date().toISOString(),
      killzone_origin: 'ny_am',
      bias: 'short',
      entry_zone_low: isFx ? 1.26410 : 2651.20,
      entry_zone_high: isFx ? 1.26450 : 2652.40,
      entry_zone_mid: isFx ? 1.26430 : 2651.80,
      entry_price_recorded: isFx ? 1.26430 : 2651.80,
      stop: isFx ? 1.26550 : 2656.80,
      tp1: isFx ? 1.26190 : 2641.80,
      tp2: isFx ? 1.26070 : 2636.80,
      r_multiple_1: 2.0,
      r_multiple_2: 3.0,
      conviction_score: 95,
      signal_state: isEf ? 'active' : 'awaiting_entry',
      superseded: 0,
      tradable: 1,
      strategy_id: isEf ? 'elite_fractal' : 'manna_snd',
      metadata: JSON.stringify({ order_type: isEf ? 'MARKET' : 'LIMIT' })
    };

    const dispatchSource: DispatchSource = isEf ? 'elite_fractal' : 'manna_snd';
    const opts: FormatMessageOptions = {
      brandPrefix: isEf ? config.branding.efractalPrefix : config.branding.sndPrefix,
      includeMarketInHeader: config.branding.includeMarketInHeader,
      effectiveOrderType: resolveEffectiveOrderType(dispatchSource, sampleSetup, config),
      effectiveTpMode: config.takeProfitMode
    };

    return {
      signal: this.formatSignal(sampleSetup, opts),
      tp1Manage: this.formatTp1Manage(sampleSetup, opts),
      tp2Manage: this.formatTp2Manage(sampleSetup, opts),
      beManage: this.formatBreakevenManage(sampleSetup, opts),
      slStatus: this.formatSlHitStatus(sampleSetup, opts),
      beStatus: this.formatBeExitStatus(sampleSetup, opts)
    };
  }

  public async sendEarlyScanNotice(
    eventTitle: string,
    eventTimeET: string,
    scheduledScanTimeET: string,
    isPostNews: boolean = false
  ): Promise<boolean> {
    try {
      const scConfig = await getSignalCenterConfig();
      if (scConfig.activeSource === 'paused' || !scConfig.groups.report) {
        logger.debug('Early scan notice suppressed: Signal Center is paused or reports OFF');
        return false;
      }
    } catch {}

    let actionText: string;
    let marketText: string;

    if (isPostNews) {
      actionText = `The <b>Forex Scanner</b> will execute <b>30 minutes after the news event</b> at <b>${scheduledScanTimeET}</b> (post-news liquidity & volatility release).`;
      marketText = `Forex Only (Futures scan remains scheduled at 08:00 AM ET).`;
    } else {
      const isStandard = scheduledScanTimeET === '08:00 AM ET';
      actionText = isStandard
        ? `The <b>Forex Scanner</b> will execute <b>30 minutes prior to news</b> at <b>08:00 AM ET</b> (aligned with standard session open).`
        : `The <b>Forex Scanner</b> will execute <b>30 minutes prior to news</b> at <b>${scheduledScanTimeET}</b> (standard: 08:00 AM ET).`;
      marketText = isStandard
        ? `Both Forex & Futures will scan at 08:00 AM ET.`
        : `Forex Only (Futures scan remains scheduled at 08:00 AM ET).`;
    }

    const text = `⚠️ <b>HIGH-IMPACT NEWS SCHEDULE WARNING</b>
━━━━━━━━━━━━━━━━━━━━━
📢 <b>Notice:</b> High-impact economic news is scheduled during today's New York trading session.
📰 <b>Event:</b> ${eventTitle} (${eventTimeET})
⚡ <b>Action:</b> ${actionText}
📊 <b>Market:</b> ${marketText}
📅 <b>Timestamp:</b> <code>${fmtTs()}</code>
━━━━━━━━━━━━━━━━━━━━━`;
    return this.sendMessage(text);
  }

  // ── Legacy aliases (backwards compat) ─────────────────────────────────────
  /** @deprecated */ public formatNewSetupMessage(s: EdgeSetup)                { return this.formatSignal(s); }
  /** @deprecated */ public formatEntryTriggeredMessage(s: EdgeSetup)          { return this.formatEntryTriggeredStatus(s); }
  /** @deprecated */ public formatBreakevenMessage(s: EdgeSetup)               { return this.formatBreakevenManage(s); }
  /** @deprecated */ public formatTarget1HitMessage(s: EdgeSetup)              { return this.formatTp1Manage(s); }
  /** @deprecated */ public formatTarget2HitMessage(s: EdgeSetup)              { return this.formatTp2Manage(s); }
  /** @deprecated */ public formatInvalidatedMessage(s: EdgeSetup, r?: string) { return this.formatInvalidatedManage(s, r); }
  /** @deprecated */ public formatInvalidatedStatus(s: EdgeSetup, r?: string)  { return this.formatInvalidatedManage(s, r); }
}

export const telegramBotService = new TelegramBotService();

import { EdgeSetup } from '../discovery/types';
import { getETDateParts, mapTimestampToKillzone } from '../scheduler/killzone-mapper';
import { getDisabledDisplayAssets } from '../db/queries';
import {
  DispatchSource,
  DispatchedSignalRecord,
  SignalCenterConfig,
  TakeProfitMode,
  getConsecutiveDispatchedLossesToday,
  getDispatchedCountTodayForInstrument,
  getDispatchedSignal,
  getOpenDispatchedSignals
} from './signal-center-store';

export type SignalEventCategory = 'signal' | 'manage' | 'status' | 'report';

export type SignalCenterEventKey =
  | 'notify_new_signal'
  | 'notify_invalidation'
  | 'notify_superseded_cancel'
  | 'notify_move_to_breakeven'
  | 'notify_tp1_hit'
  | 'notify_tp2_hit'
  | 'notify_entry_triggered'
  | 'notify_sl_hit'
  | 'notify_be_hit'
  | 'notify_performance_report'
  | 'notify_signal_audit_report';

export interface GateDecision {
  allowed: boolean;
  reason: string;
  source: DispatchSource;
  brandPrefix: string;
  effectiveOrderType: 'MARKET' | 'LIMIT';
  effectiveTpMode: TakeProfitMode;
  dispatchedRecord: DispatchedSignalRecord | null;
  /** True when a runner retraced to BE after TP1 was already sent, so formatter should send BE exit instead of re-sending TP1 */
  convertToRunnerBeExit?: boolean;
}

const POSITIVE_USD_PAIRS = new Set(['EUR/USD', 'GBP/USD', 'AUD/USD', 'NZD/USD', 'EURUSD', 'GBPUSD', 'AUDUSD', 'NZDUSD']);
const INVERSE_USD_PAIRS = new Set(['USD/JPY', 'USD/CAD', 'USD/CHF', 'USDJPY', 'USDCAD', 'USDCHF']);

function parseMinutesHHMM(hhmm: string): number {
  const [h, m] = (hhmm || '00:00').split(':').map(v => parseInt(v, 10));
  return ((Number.isFinite(h) ? h : 0) * 60) + (Number.isFinite(m) ? m : 0);
}

export function normalizeAssetKey(instrument: string): string {
  return (instrument || '').trim().toUpperCase();
}

export function stripAssetSlashes(instrument: string): string {
  return normalizeAssetKey(instrument).replace(/\//g, '');
}

export function resolveSetupSource(setup?: EdgeSetup | null, explicitSource?: DispatchSource): DispatchSource {
  if (explicitSource) return explicitSource;
  const sid = String(setup?.strategy_id || '').toLowerCase().trim();
  if (sid === 'elite_fractal' || String(setup?.id || '').startsWith('ef_')) {
    return 'elite_fractal';
  }
  if (sid === 'sentinel_v2' || sid === 'sentinel' || sid === 'manna_elite' || sid === 'manna_elite_v1_2') {
    return 'sentinel_v2';
  }
  return 'manna_snd';
}

export function resolveSetupMarket(setup?: EdgeSetup | null): 'forex' | 'futures' {
  const m = String(setup?.market || '').toLowerCase().trim();
  if (m === 'forex') return 'forex';
  if (m === 'futures') return 'futures';
  return String(setup?.instrument || '').includes('/') ? 'forex' : 'futures';
}

export function resolveEffectiveOrderType(
  source: DispatchSource,
  setup: EdgeSetup,
  config: SignalCenterConfig
): 'MARKET' | 'LIMIT' {
  if (config.orderFormatMode === 'force_market') return 'MARKET';
  if (config.orderFormatMode === 'force_limit') return 'LIMIT';

  // Native mode: EFractal is instant MARKET execution; SND is LIMIT unless explicitly tagged MARKET
  if (source === 'elite_fractal') return 'MARKET';
  try {
    const meta = typeof setup.metadata === 'string' ? JSON.parse(setup.metadata || '{}') : (setup.metadata || {});
    if (String(meta?.order_type || '').toUpperCase().includes('MARKET')) {
      return 'MARKET';
    }
  } catch {}
  return 'LIMIT';
}

function getEventFlagFromConfig(config: SignalCenterConfig, key: SignalCenterEventKey): boolean {
  switch (key) {
    case 'notify_new_signal': return config.events.newSignal;
    case 'notify_invalidation': return config.events.invalidation;
    case 'notify_superseded_cancel': return config.events.supersededCancel;
    case 'notify_move_to_breakeven': return config.events.moveToBreakeven;
    case 'notify_tp1_hit': return config.events.tp1Hit;
    case 'notify_tp2_hit': return config.events.tp2Hit;
    case 'notify_entry_triggered': return config.events.entryTriggered;
    case 'notify_sl_hit': return config.events.slHit;
    case 'notify_be_hit': return config.events.beHit;
    case 'notify_performance_report': return config.events.performanceReport;
    case 'notify_signal_audit_report': return config.events.signalAuditReport;
    default: return true;
  }
}

function isAssetBlocked(instrument: string, blockedAssets: string[]): boolean {
  if (!blockedAssets || blockedAssets.length === 0) return false;
  const raw = normalizeAssetKey(instrument);
  const clean = stripAssetSlashes(instrument);
  return blockedAssets.some(b => {
    const bRaw = normalizeAssetKey(b);
    return bRaw === raw || stripAssetSlashes(bRaw) === clean;
  });
}

function getUsdDirection(instrument: string, bias: string): 'usd_bull' | 'usd_bear' | null {
  const norm = normalizeAssetKey(instrument);
  const clean = stripAssetSlashes(instrument);
  const isLong = (bias || '').toLowerCase() === 'long';
  if (POSITIVE_USD_PAIRS.has(norm) || POSITIVE_USD_PAIRS.has(clean)) {
    return isLong ? 'usd_bear' : 'usd_bull';
  }
  if (INVERSE_USD_PAIRS.has(norm) || INVERSE_USD_PAIRS.has(clean)) {
    return isLong ? 'usd_bull' : 'usd_bear';
  }
  return null;
}

export async function evaluateSignalCenterGate(params: {
  config: SignalCenterConfig;
  category: SignalEventCategory;
  eventKey: SignalCenterEventKey;
  setup?: EdgeSetup | null;
  explicitSource?: DispatchSource;
  now?: Date;
  bypassInFlightCheck?: boolean;
}): Promise<GateDecision> {
  const { config, category, eventKey, setup, explicitSource } = params;
  const now = params.now || new Date();
  const source = resolveSetupSource(setup, explicitSource);
  const brandPrefix = source === 'elite_fractal' ? config.branding.efractalPrefix : config.branding.sndPrefix;
  const defaultOrderType: 'MARKET' | 'LIMIT' = setup
    ? resolveEffectiveOrderType(source, setup, config)
    : (source === 'elite_fractal' ? 'MARKET' : 'LIMIT');

  const deny = (reason: string, dispatchedRecord: DispatchedSignalRecord | null = null): GateDecision => ({
    allowed: false,
    reason,
    source,
    brandPrefix,
    effectiveOrderType: defaultOrderType,
    effectiveTpMode: dispatchedRecord?.tp_mode || config.takeProfitMode,
    dispatchedRecord
  });

  // 1. Group Master Switch (SIGNAL / MANAGE / STATUS / REPORT)
  if (!config.groups[category]) {
    return deny(`Message group ${category.toUpperCase()} is turned OFF in Signal Center`);
  }

  // 2. Individual Event Switch
  if (!getEventFlagFromConfig(config, eventKey)) {
    return deny(`Event toggle (${eventKey}) is turned OFF in Signal Center`);
  }

  // 3. Report events don't require a setup
  if (category === 'report') {
    if (config.activeSource === 'paused') {
      return deny('Signal Center is PAUSED — reports suppressed until turned ON');
    }
    return {
      allowed: true,
      reason: 'Passed Signal Center report gate',
      source,
      brandPrefix,
      effectiveOrderType: defaultOrderType,
      effectiveTpMode: config.takeProfitMode,
      dispatchedRecord: null
    };
  }

  if (!setup) {
    return deny('Missing setup payload');
  }

  const market = resolveSetupMarket(setup);

  // 4. Lifecycle Events (MANAGE / STATUS) for an already-created trade
  if (category === 'manage' || category === 'status') {
    const dispatched = params.bypassInFlightCheck ? null : await getDispatchedSignal(setup.id);

    // Never send orphaned lifecycle messages for trades whose SIGNAL was never broadcast to Telegram
    if (!params.bypassInFlightCheck && !dispatched) {
      return deny('Signal was not broadcast to Telegram (no orphan lifecycle alerts)');
    }

    const effectiveTpMode: TakeProfitMode = dispatched?.tp_mode || config.takeProfitMode;
    const effectiveOrderType: 'MARKET' | 'LIMIT' =
      dispatched?.order_type === 'MARKET' ? 'MARKET' : dispatched?.order_type === 'LIMIT' ? 'LIMIT' : defaultOrderType;

    // Already closed in Telegram (e.g. closed 100% at TP1 under full_close_2r)
    if (dispatched?.closed_at) {
      return deny(`Trade already closed in Telegram (${dispatched.close_reason || 'closed'})`, dispatched);
    }

    // Source active check (unless preserveInFlightLifecycle allows managing previously-sent trades)
    const sourceIsActive =
      config.activeSource === 'both' ||
      (config.activeSource === 'efractal' && source === 'elite_fractal') ||
      (config.activeSource === 'snd' && source !== 'elite_fractal');

    if (!sourceIsActive && !config.preserveInFlightLifecycle) {
      return deny(`Active source is ${config.activeSource.toUpperCase()} and In-Flight Handoff is OFF`, dispatched);
    }

    // Separate Market toggle check (if market is muted AND in-flight handoff is OFF, block; if handoff is ON and trade was sent, finish managing it)
    if (!config.markets[market] && !config.preserveInFlightLifecycle) {
      return deny(`Market ${market.toUpperCase()} is OFF`, dispatched);
    }

    // Breakeven at +1.0R explicit guard
    if (eventKey === 'notify_move_to_breakeven') {
      const beAllowedForSource = source === 'elite_fractal'
        ? config.efractalBreakevenAt1R
        : config.sndBreakevenAt1R;
      if (!beAllowedForSource) {
        return deny(`+1.0R Breakeven is turned OFF for ${source === 'elite_fractal' ? 'EFractal' : 'SND'}`, dispatched);
      }
      if (dispatched?.be_sent) {
        return deny('Breakeven alert already sent for this trade', dispatched);
      }
    }

    // Suppress redundant "ORDER FILLED" status for instant MARKET orders unless explicitly enabled
    if (eventKey === 'notify_entry_triggered' && effectiveOrderType === 'MARKET' && !config.sendFillStatusForMarket) {
      return deny('Instant MARKET execution — redundant ORDER FILLED status suppressed', dispatched);
    }

    // Take-Profit Mode lifecycle guards
    if (eventKey === 'notify_tp1_hit') {
      if (effectiveTpMode === 'full_close_3r') {
        return deny('Exit mode is 100% at TP2 (+3R) — intermediate TP1 alert suppressed', dispatched);
      }
      // If TP1 was ALREADY sent (runner retraced to BE), convert to clean BE exit instead of double-sending TP1!
      if (dispatched?.tp1_sent) {
        if (!config.groups.status || !config.events.beHit) {
          return deny('TP1 already sent; runner BE exit suppressed by status/beHit toggle', dispatched);
        }
        return {
          allowed: true,
          reason: 'Runner retraced to BE after TP1 — routing as clean BE Exit status',
          source,
          brandPrefix: dispatched.brand_prefix || brandPrefix,
          effectiveOrderType,
          effectiveTpMode,
          dispatchedRecord: dispatched,
          convertToRunnerBeExit: true
        };
      }
    }

    if (eventKey === 'notify_tp2_hit') {
      if (effectiveTpMode === 'full_close_2r') {
        return deny('Exit mode is 100% Close at TP1 (+2R) — TP2 runner alert disabled', dispatched);
      }
      if (dispatched?.tp2_sent) {
        return deny('TP2 alert already sent for this trade', dispatched);
      }
    }

    return {
      allowed: true,
      reason: sourceIsActive
        ? `Allowed lifecycle ${category.toUpperCase()} (${eventKey})`
        : `Allowed via In-Flight Handoff Protection (${eventKey})`,
      source,
      brandPrefix: dispatched?.brand_prefix || brandPrefix,
      effectiveOrderType,
      effectiveTpMode,
      dispatchedRecord: dispatched
    };
  }

  // 5. NEW SIGNAL Gate (category === 'signal')
  if (config.activeSource === 'paused') {
    return deny('Signal Center is PAUSED — turn ON a source in Super Admin Signal Center to broadcast');
  }

  // Never auto-broadcast High-Risk Scalps to Telegram (kept strictly in lower app section)
  try {
    const setupMeta = typeof setup.metadata === 'string' ? JSON.parse(setup.metadata || '{}') : (setup.metadata || {});
    if (setupMeta?.scalp_tier === 'high_risk') {
      return deny('High-Risk Scalp kept in app lower section — excluded from Telegram broadcast');
    }
  } catch {}

  if (config.activeSource === 'snd' && source === 'elite_fractal') {
    return deny('Active source is SND only — EFractal signal suppressed');
  }

  if (config.activeSource === 'efractal' && source !== 'elite_fractal') {
    return deny('Active source is EFractal only — SND signal suppressed');
  }

  // Sub-strategy switches on SND side
  if (source === 'manna_snd' && !config.sndStrategies.manna_snd) {
    return deny('SND sub-strategy is turned OFF in Signal Center');
  }
  if (source === 'sentinel_v2' && !config.sndStrategies.sentinel_v2) {
    return deny('Sentinel V2 sub-strategy is turned OFF in Signal Center');
  }

  // Separate Forex / Futures Market switches
  if (!config.markets[market]) {
    return deny(`${market.toUpperCase()} broadcasts are turned OFF`);
  }

  // Per-Asset Restriction list
  if (isAssetBlocked(setup.instrument, config.blockedAssets)) {
    return deny(`Asset ${setup.instrument} is restricted in Signal Center`);
  }

  // Optional Asset Control Hub sync
  if (config.guardrails.respectAssetControlHub && setup.instrument) {
    try {
      const setupKz = (setup as any).killzone_origin;
      const disabledAssets = await getDisabledDisplayAssets(setupKz);
      if (disabledAssets.includes(setup.instrument)) {
        return deny(`Asset ${setup.instrument} is turned OFF in Asset Control Hub`);
      }
    } catch {}
  }

  // Direction Filter per market
  const dirFilter = config.directionByMarket[market];
  const bias = (setup.bias || 'long').toLowerCase();
  if (dirFilter === 'long_only' && bias !== 'long') {
    return deny(`${market.toUpperCase()} direction filter is LONG ONLY — SHORT blocked`);
  }
  if (dirFilter === 'short_only' && bias !== 'short') {
    return deny(`${market.toUpperCase()} direction filter is SHORT ONLY — LONG blocked`);
  }

  // Minimum Conviction Filter
  const conviction = Number(setup.conviction_score ?? 0);
  if (config.minConvictionScore > 0 && conviction < config.minConvictionScore) {
    return deny(`Conviction ${conviction}% is below minimum ${config.minConvictionScore}%`);
  }

  // Killzone / Session Filter
  const currentKz = mapTimestampToKillzone(now)?.killzone || (setup.killzone_origin as any) || 'ny_am';
  if (
    (currentKz === 'asia' && !config.allowedSessions.asia) ||
    (currentKz === 'london' && !config.allowedSessions.london) ||
    (currentKz === 'ny_am' && !config.allowedSessions.ny_am) ||
    (currentKz === 'ny_pm' && !config.allowedSessions.ny_pm)
  ) {
    return deny(`Session ${String(currentKz).toUpperCase()} is turned OFF`);
  }

  // Time & Schedule Filters (ET — America/New_York)
  const et = getETDateParts(now);
  const etMinutes = (et.hour * 60) + et.minute;

  // Sunday evening open block
  if (config.schedule.blockSundayOpen && et.weekday === 'Sun') {
    return deny('Sunday session open is blocked in Signal Center');
  }

  // Block Friday Futures all day
  if (config.schedule.blockFridayFutures && et.weekday === 'Fri' && market === 'futures') {
    return deny('Friday Futures orders are blocked in Signal Center');
  }

  // Friday cutoff time
  if (config.schedule.fridayCutoffEnabled && et.weekday === 'Fri') {
    const friCutoffMin = parseMinutesHHMM(config.schedule.fridayCutoffTimeET);
    if (etMinutes >= friCutoffMin) {
      return deny(`Friday cutoff active (${config.schedule.fridayCutoffTimeET} ET)`);
    }
  }

  // Spread / Rollover hours blackout (e.g. 17:00 - 19:00 ET)
  if (config.schedule.blockSpreadHours) {
    const startMin = parseMinutesHHMM(config.schedule.spreadStartET);
    const endMin = parseMinutesHHMM(config.schedule.spreadEndET);
    const inSpreadWindow = startMin <= endMin
      ? (etMinutes >= startMin && etMinutes < endMin)
      : (etMinutes >= startMin || etMinutes < endMin);
    if (inSpreadWindow) {
      return deny(`Blocked during Spread Hours (${config.schedule.spreadStartET}–${config.schedule.spreadEndET} ET)`);
    }
  }

  // Daily cutoff time (from dailyCutoffTimeET until 20:00 ET Asia open)
  if (config.schedule.dailyCutoffEnabled) {
    const cutoffMin = parseMinutesHHMM(config.schedule.dailyCutoffTimeET);
    const asiaOpenMin = 20 * 60;
    if (etMinutes >= cutoffMin && etMinutes < asiaOpenMin) {
      return deny(`Daily order cutoff active (${config.schedule.dailyCutoffTimeET}–20:00 ET)`);
    }
  }

  // Pre-London Forex filter (04:00–06:59 UTC)
  if (config.guardrails.preLondonFilterEnabled && market === 'forex') {
    const utcHour = now.getUTCHours();
    if (utcHour >= 4 && utcHour < 7) {
      return deny('Pre-London Forex filter active (04:00–07:00 UTC)');
    }
  }

  // Guardrails against open / today's Telegram dispatched trades
  if (config.guardrails.blockRunnerOverlap || config.guardrails.dollarCorrelationGuard) {
    const openTrades = await getOpenDispatchedSignals();

    if (config.guardrails.blockRunnerOverlap) {
      const targetClean = stripAssetSlashes(setup.instrument);
      const hasOpen = openTrades.some(
        t => stripAssetSlashes(t.instrument) === targetClean && t.setup_id !== setup.id
      );
      if (hasOpen) {
        return deny(`Runner overlap blocked: an open Telegram trade already exists for ${setup.instrument}`);
      }
    }

    if (config.guardrails.dollarCorrelationGuard && market === 'forex') {
      const candidateUsd = getUsdDirection(setup.instrument, bias);
      if (candidateUsd) {
        const conflicting = openTrades.find(t => {
          if (t.market !== 'forex' || t.setup_id === setup.id) return false;
          const existingUsd = getUsdDirection(t.instrument, t.bias);
          return existingUsd !== null && existingUsd !== candidateUsd;
        });
        if (conflicting) {
          return deny(
            `Dollar correlation conflict with open ${conflicting.instrument} (${conflicting.bias.toUpperCase()})`
          );
        }
      }
    }
  }

  if (config.guardrails.dailyCapEnabled) {
    const countToday = await getDispatchedCountTodayForInstrument(setup.instrument, source);
    if (countToday >= config.guardrails.dailyCapMaxPerAsset) {
      return deny(`Daily cap reached (${countToday}/${config.guardrails.dailyCapMaxPerAsset}) for ${setup.instrument}`);
    }
  }

  if (config.guardrails.consecutiveLossHaltEnabled) {
    const streak = await getConsecutiveDispatchedLossesToday(setup.instrument, source);
    if (streak >= config.guardrails.consecutiveLossHaltMax) {
      return deny(`Consecutive loss halt (${streak} SL hits today) for ${setup.instrument}`);
    }
  }

  return {
    allowed: true,
    reason: `Approved for Telegram (${brandPrefix} ${market.toUpperCase()} · ${defaultOrderType} · ${config.takeProfitMode})`,
    source,
    brandPrefix,
    effectiveOrderType: defaultOrderType,
    effectiveTpMode: config.takeProfitMode,
    dispatchedRecord: null
  };
}

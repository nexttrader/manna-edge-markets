import type { Time, UTCTimestamp } from 'lightweight-charts';
import type { EdgeSetup } from '../../types';
import { normalizeTfCode, type ChartTimeframe } from '../../utils/chartDataCache';

export type ExtendedSetup = EdgeSetup & {
  entry_low?: number;
  entry_high?: number;
  entry_mid?: number;
  entry_price?: number;
  stop_loss?: number;
  initialStop?: number;
  target1?: number;
  target2?: number;
  time_entered?: string;
  time_signaled?: string;
  time_exited?: string;
  execution_time?: string;
  closed_at?: string;
  exit_price?: number;
  entry_tf?: string;
  context_tf?: string;
  trading_style?: string;
  levels?: {
    entryMin?: number;
    entryMax?: number;
    entryMid?: number;
    entry_low?: number;
    entry_high?: number;
    stopLoss?: number;
    stop?: number;
    takeProfit1?: number;
    takeProfit2?: number;
    tp1?: number;
    tp2?: number;
  };
};

export interface SndMetadata {
  htf_curve_proximal?: number | string;
  htf_curve_distal?: number | string;
  htf_curve_type?: string;
  htf_curve_base_time?: string;
  htf_demand_proximal?: number | string;
  htf_demand_distal?: number | string;
  htf_demand_base_time?: string;
  htf_demand_formation?: string;
  htf_supply_proximal?: number | string;
  htf_supply_distal?: number | string;
  htf_supply_base_time?: string;
  htf_supply_formation?: string;
  entry_zone_base_time?: string;
  entry_zone_formation?: string;
  curveLocation?: string;
  trend15m?: string;
  trendLtf?: string;
  formation?: string;
  engine?: string;
  htf?: string;
  ltf?: string;
  context_tf?: string;
  entry_tf?: string;
  trading_style?: string;
}

export const TIMEFRAMES: { id: ChartTimeframe; label: string; title: string }[] = [
  { id: '1m', label: '1M', title: '1 Minute Precision' },
  { id: '5m', label: '5M', title: '5 Minute Scalp Entry' },
  { id: '15m', label: '15M', title: '15 Minute Intraday Entry / Scalp Context' },
  { id: '1h', label: '1H', title: '1 Hour Market Structure / Swing Entry' },
  { id: '4h', label: '4H', title: '4 Hour Trend / Swing Entry' },
  { id: '1d', label: '1D', title: 'Daily Macro View' },
];

export const TIMEZONE_OPTIONS = [
  { value: 'America/New_York', label: 'New York (ET · Killzones)' },
  { value: 'UTC', label: 'UTC (Universal)' },
  { value: 'Europe/London', label: 'London (GMT/BST)' },
  { value: 'Europe/Berlin', label: 'Frankfurt (CET/CEST)' },
  { value: 'Asia/Tokyo', label: 'Tokyo (JST)' },
  { value: 'Asia/Singapore', label: 'Singapore (SGT)' },
  { value: 'Australia/Sydney', label: 'Sydney (AEST/AEDT)' },
  { value: 'local', label: 'Local (Device Time)' },
];

export const TV_UP_COLOR = '#089981';
export const TV_DOWN_COLOR = '#f23645';

export function getChartThemePalette(theme: 'dark' | 'light') {
  const isLight = theme === 'light';
  return {
    bg: isLight ? '#ffffff' : '#131722',
    text: isLight ? '#434651' : '#d1d4dc',
    grid: isLight ? '#e0e3eb' : 'rgba(42, 46, 57, 0.55)',
    border: isLight ? '#e0e3eb' : '#2a2e39',
    crosshair: isLight ? '#5d606b' : '#868993',
    crosshairLabelBg: isLight ? '#131722' : '#2a2e39',
    priceLineColor: isLight ? '#50535e' : '#868993',
    upColor: TV_UP_COLOR,
    downColor: TV_DOWN_COLOR,
  };
}

export function parseSetupMetadata(setup: EdgeSetup): SndMetadata {
  try {
    if (typeof setup.metadata === 'string') {
      return JSON.parse(setup.metadata) as SndMetadata;
    }
    if (setup.metadata) {
      return setup.metadata as SndMetadata;
    }
  } catch {
    // Malformed metadata JSON falls back to defaults
  }
  return {};
}

export function getSetupTimeframeConfig(
  setup: EdgeSetup,
  metadata: SndMetadata
): { defaultEntryTf: ChartTimeframe; entryTfLabel: string; contextTfLabel: string } {
  const ext = setup as ExtendedSetup;
  const strat = (setup.strategy_id || '').toLowerCase();
  const rawEntry = ext.entry_tf || metadata.entry_tf || metadata.ltf;
  const rawContext = ext.context_tf || metadata.context_tf || metadata.htf;

  if (strat === 'manna_scalper' || (ext.trading_style || metadata.trading_style) === 'SCALP') {
    const tf = normalizeTfCode(rawEntry, '5m');
    return {
      defaultEntryTf: tf,
      entryTfLabel: tf.toUpperCase(),
      contextTfLabel: (rawContext || '15M').toUpperCase(),
    };
  }
  if (strat === 'manna_swing' || (ext.trading_style || metadata.trading_style) === 'SWING') {
    const tf = normalizeTfCode(rawEntry, '4h');
    return {
      defaultEntryTf: tf,
      entryTfLabel: tf.toUpperCase(),
      contextTfLabel: (rawContext || (tf === '4h' ? '1D' : '4H')).toUpperCase(),
    };
  }
  const tf = normalizeTfCode(rawEntry, '15m');
  return {
    defaultEntryTf: tf,
    entryTfLabel: tf.toUpperCase(),
    contextTfLabel: (rawContext || '1H').toUpperCase(),
  };
}

export function getTimeframeSeconds(timeframe: ChartTimeframe): number {
  switch (timeframe) {
    case '1m': return 60;
    case '5m': return 300;
    case '15m': return 900;
    case '1h': return 3600;
    case '4h': return 14400;
    case '1d': return 86400;
  }
}

export function findContainingCandle<T extends { time: Time }>(
  candles: T[],
  targetUnix: number,
  timeframe: ChartTimeframe
): T | null {
  if (!candles || candles.length === 0 || !Number.isFinite(targetUnix)) return null;
  const tfSec = getTimeframeSeconds(timeframe);
  const firstTime = candles[0].time as number;
  if (targetUnix < firstTime - tfSec) {
    return null;
  }
  if (targetUnix < firstTime) {
    return candles[0];
  }
  let lo = 0;
  let hi = candles.length - 1;
  let chosen = candles[0];
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const t = candles[mid].time as number;
    if (t <= targetUnix) {
      chosen = candles[mid];
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return chosen;
}

export function getEffectiveTimezone(tz: string): string {
  if (tz === 'local') {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  }
  return tz;
}

export function formatTzTime(unixSec: number, tz: string, includeSeconds = false): string {
  try {
    const d = new Date(unixSec * 1000);
    const targetTz = getEffectiveTimezone(tz);
    return d.toLocaleTimeString('en-US', {
      timeZone: targetTz,
      hour: '2-digit',
      minute: '2-digit',
      second: includeSeconds ? '2-digit' : undefined,
      hour12: false,
    });
  } catch {
    return new Date(unixSec * 1000).toISOString().substring(11, includeSeconds ? 19 : 16);
  }
}

export function getTimezoneBadge(tz: string): string {
  switch (tz) {
    case 'America/New_York': return 'ET';
    case 'UTC': return 'UTC';
    case 'Europe/London': return 'LON';
    case 'Europe/Berlin': return 'CET';
    case 'Asia/Tokyo': return 'JST';
    case 'Asia/Singapore': return 'SGT';
    case 'Australia/Sydney': return 'SYD';
    case 'local': return 'LOC';
    default: return tz;
  }
}

export function getCandleBucketTime(timeframe: ChartTimeframe, nowMs: number): UTCTimestamp {
  const tfSec = getTimeframeSeconds(timeframe);
  const nowSec = Math.floor(nowMs / 1000);
  return (Math.floor(nowSec / tfSec) * tfSec) as UTCTimestamp;
}

export const parseNum = (val: unknown): number => {
  if (val === undefined || val === null) return 0;
  const n = typeof val === 'number' ? val : parseFloat(String(val));
  return isNaN(n) ? 0 : n;
};

export function getInstrumentFormat(instrument: string) {
  const sym = instrument.toUpperCase();
  const isForex = instrument.includes('/');

  if (isForex) {
    if (sym.includes('JPY')) {
      return { decimals: 3, minMove: 0.001, unit: 'pips' };
    }
    return { decimals: 5, minMove: 0.00001, unit: 'pips' };
  }

  switch (sym) {
    case 'YM':
      return { decimals: 0, minMove: 1, unit: 'pts' };
    case 'SI':
      return { decimals: 3, minMove: 0.001, unit: 'pts' };
    case 'ZN':
      return { decimals: 4, minMove: 0.0001, unit: 'pts' };
    default:
      return { decimals: 2, minMove: 0.01, unit: 'pts' };
  }
}

export function formatPrice(val: number | undefined | null, decimals: number): string {
  if (val === undefined || val === null || isNaN(val) || val <= 0) return '--';
  return val.toFixed(decimals);
}

export function safeStorageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage unavailable in restricted contexts
  }
}

export function formatDurationShort(sec: number): string {
  const abs = Math.abs(Math.round(sec));
  if (abs < 60) return `${abs}s`;
  const mins = Math.floor(abs / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) return remMins > 0 ? `${hrs}h ${remMins}m` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d`;
}

export function getBidAskData(
  instrument: string,
  price: number,
  quote?: { bid?: number; ask?: number; spread?: number } | null
) {
  const sym = instrument.toUpperCase();
  const isForex = instrument.includes('/');
  const { decimals, unit } = getInstrumentFormat(instrument);

  let spread: number;
  if (isForex) {
    spread = sym.includes('JPY') ? 0.015 : 0.00012;
  } else {
    switch (sym) {
      case 'ES':
      case 'NQ':
        spread = 0.25;
        break;
      case 'YM':
        spread = 1.0;
        break;
      case 'RTY':
      case 'GC':
        spread = 0.10;
        break;
      case 'SI':
        spread = 0.005;
        break;
      case 'CL':
        spread = 0.01;
        break;
      case 'ZN':
        spread = 0.0156;
        break;
      default:
        spread = price > 1000 ? 0.25 : 0.01;
        break;
    }
  }

  const effectiveSpread = quote?.spread && quote.spread > 0 ? quote.spread : spread;
  const hasQuoteBidAsk = Boolean(quote?.bid && quote.bid > 0 && quote?.ask && quote.ask > 0 && quote.ask > quote.bid);
  const quoteMid = hasQuoteBidAsk ? (quote!.bid! + quote!.ask!) / 2 : 0;
  const priceMatchesQuote = hasQuoteBidAsk && (price <= 0 || Math.abs(price - quoteMid) <= effectiveSpread * 1.5);
  let bid = priceMatchesQuote ? quote!.bid! : price - effectiveSpread / 2;
  let ask = priceMatchesQuote ? quote!.ask! : price + effectiveSpread / 2;

  if (bid >= ask) {
    bid = price - effectiveSpread / 2;
    ask = price + effectiveSpread / 2;
  }

  return { bid, ask, spread: effectiveSpread, decimals, unit };
}

export function getDirectionalBidAsk(
  instrument: string,
  fillPrice: number,
  isLong: boolean,
  isEntry: boolean,
  quote?: { bid?: number; ask?: number; spread?: number } | null
): { bid: number; ask: number; filledSide: 'bid' | 'ask'; spread: number; decimals: number } {
  const { spread, decimals } = getBidAskData(instrument, fillPrice, quote);
  const fillsAtAsk = (isEntry && isLong) || (!isEntry && !isLong);

  let bid: number;
  let ask: number;
  if (fillsAtAsk) {
    ask = fillPrice;
    bid = fillPrice - spread;
  } else {
    bid = fillPrice;
    ask = fillPrice + spread;
  }

  return { bid, ask, filledSide: fillsAtAsk ? 'ask' : 'bid', spread, decimals };
}

export function formatSignalOptionLabel(setup: EdgeSetup): string {
  const bias = (setup.bias || 'long').toUpperCase();
  const state = (setup.signal_state || setup.state || 'awaiting_entry').replace('_', ' ').toUpperCase();
  const strat = setup.strategy_id === 'manna_snd'
    ? 'SnD'
    : setup.strategy_id === 'manna_scalper'
      ? 'Scalp'
      : setup.strategy_id === 'manna_swing'
        ? 'Swing'
        : 'Elite';
  return `${setup.instrument} · ${bias} · ${state} (${strat})`;
}

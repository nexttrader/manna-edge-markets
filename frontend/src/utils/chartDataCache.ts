import type { CandlestickData, Time, UTCTimestamp } from 'lightweight-charts';
import type { EdgeSetup } from '../types';
import { API_BASE } from '../config';

export type ChartTimeframe = '1m' | '5m' | '15m' | '1h' | '4h' | '1d';

export interface QuoteSnapshot {
  bid?: number;
  ask?: number;
  spread?: number;
  price?: number;
  timestamp?: string;
}

export interface CachedCandleEntry {
  candles: CandlestickData<Time>[];
  quote: QuoteSnapshot | null;
  provider: string;
  serverTimeMs: number;
  marketOpen: boolean;
  fetchedAt: number;
}

interface RawCandle {
  timestamp: string | number;
  open: number | string;
  high: number | string;
  low: number | string;
  close: number | string;
}

const CLIENT_CANDLE_CACHE = new Map<string, CachedCandleEntry>();
const IN_FLIGHT_FETCHES = new Map<string, Promise<CachedCandleEntry>>();

export const CLIENT_CACHE_FRESH_MS = 20_000;
export const CLIENT_CACHE_STALE_MS = 240_000;

export function getCandleCacheKey(
  instrument: string,
  timeframe: ChartTimeframe,
  isResolved: boolean
): string {
  return `${instrument}:${timeframe}:${isResolved ? 'resolved' : 'live'}`;
}

export function getCandleCountForTimeframe(timeframe: ChartTimeframe, isResolved: boolean): number {
  if (isResolved) {
    return timeframe === '1m' || timeframe === '5m' ? 800 : 600;
  }
  switch (timeframe) {
    case '1m':
    case '5m':
    case '15m':
      return 300;
    case '1h':
      return 260;
    case '4h':
      return 200;
    case '1d':
      return 180;
  }
}

export function normalizeTfCode(raw: string | undefined, fallback: ChartTimeframe): ChartTimeframe {
  const s = (raw || '').trim().toLowerCase();
  if (s === '1m' || s === '5m' || s === '15m' || s === '1h' || s === '4h' || s === '1d') {
    return s;
  }
  if (s === 'd1' || s === 'd') return '1d';
  if (s === 'h4') return '4h';
  if (s === 'h1') return '1h';
  if (s === 'm15') return '15m';
  if (s === 'm5') return '5m';
  if (s === 'm1') return '1m';
  return fallback;
}

export function resolveDefaultSetupTimeframe(setup: EdgeSetup): ChartTimeframe {
  let metadata: Record<string, unknown> = {};
  try {
    if (typeof setup.metadata === 'string') {
      metadata = JSON.parse(setup.metadata) as Record<string, unknown>;
    } else if (setup.metadata) {
      metadata = setup.metadata as unknown as Record<string, unknown>;
    }
  } catch {
    // ignore malformed metadata
  }

  const ext = setup as EdgeSetup & { entry_tf?: string; trading_style?: string };
  const strat = (setup.strategy_id || '').toLowerCase();
  const rawEntry =
    ext.entry_tf ||
    (typeof metadata.entry_tf === 'string' ? metadata.entry_tf : undefined) ||
    (typeof metadata.ltf === 'string' ? metadata.ltf : undefined);
  const style =
    ext.trading_style ||
    (typeof metadata.trading_style === 'string' ? metadata.trading_style : undefined);

  if (strat === 'manna_scalper' || style === 'SCALP') {
    return normalizeTfCode(rawEntry, '5m');
  }
  if (strat === 'manna_swing' || style === 'SWING') {
    return normalizeTfCode(rawEntry, '4h');
  }
  return normalizeTfCode(rawEntry, '15m');
}

export function isSetupResolvedState(setup: EdgeSetup): boolean {
  return (
    setup.signal_state === 'resolved' ||
    setup.signal_state === 'invalidated' ||
    setup.signal_state === 'superseded'
  );
}

export function getCachedCandleEntry(
  instrument: string,
  timeframe: ChartTimeframe,
  isResolved: boolean
): { entry: CachedCandleEntry; ageMs: number; isFresh: boolean } | null {
  const key = getCandleCacheKey(instrument, timeframe, isResolved);
  const entry = CLIENT_CANDLE_CACHE.get(key);
  if (!entry || entry.candles.length === 0) return null;
  const ageMs = Date.now() - entry.fetchedAt;
  if (ageMs >= CLIENT_CACHE_STALE_MS) return null;
  return {
    entry,
    ageMs,
    isFresh: ageMs < CLIENT_CACHE_FRESH_MS,
  };
}

/**
 * Deduplicated candle fetcher: if a hover/dashboard prefetch is already in flight
 * for the same instrument+timeframe, opening the chart joins that exact promise.
 */
export function fetchCandlesShared(
  instrument: string,
  timeframe: ChartTimeframe,
  isResolved: boolean
): Promise<CachedCandleEntry> {
  const key = getCandleCacheKey(instrument, timeframe, isResolved);
  const existing = IN_FLIGHT_FETCHES.get(key);
  if (existing) {
    return existing;
  }

  const count = getCandleCountForTimeframe(timeframe, isResolved);
  const encodedInst = encodeURIComponent(instrument);

  const promise = fetch(`${API_BASE}/api/candles/${encodedInst}?timeframe=${timeframe}&count=${count}`)
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    })
    .then((data) => {
      if (!data.candles || data.candles.length === 0) {
        throw new Error('No candle data available for ' + instrument);
      }

      const formattedCandles: CandlestickData<Time>[] = (data.candles as RawCandle[]).map((c) => ({
        time: Math.floor(new Date(c.timestamp).getTime() / 1000) as UTCTimestamp,
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
      }));

      const serverTimeMs = typeof data.serverTimeMs === 'number' ? data.serverTimeMs : Date.now();
      const marketOpen = data.marketOpen !== false;
      const entry: CachedCandleEntry = {
        candles: formattedCandles,
        quote: data.quote || null,
        provider: data.provider || '',
        serverTimeMs,
        marketOpen,
        fetchedAt: Date.now(),
      };

      CLIENT_CANDLE_CACHE.set(key, entry);
      return entry;
    })
    .finally(() => {
      IN_FLIGHT_FETCHES.delete(key);
    });

  IN_FLIGHT_FETCHES.set(key, promise);
  return promise;
}

/**
 * Quietly prefetches a setup's default chart timeframe (e.g. on card hover/focus).
 */
export function prefetchSetupChart(setup: EdgeSetup): void {
  if (!setup?.instrument) return;
  const tf = resolveDefaultSetupTimeframe(setup);
  const resolved = isSetupResolvedState(setup);
  const cached = getCachedCandleEntry(setup.instrument, tf, resolved);
  if (cached?.isFresh) return;
  fetchCandlesShared(setup.instrument, tf, resolved).catch(() => {});
}

/**
 * Background-warms the top active setups visible on the dashboard so opening any chart is instant.
 */
export function prefetchDashboardSetups(setups: EdgeSetup[], maxCount = 6): void {
  const seen = new Set<string>();
  const queue: Array<{ instrument: string; timeframe: ChartTimeframe; isResolved: boolean }> = [];

  for (const s of setups) {
    if (!s?.instrument) continue;
    const isResolved = isSetupResolvedState(s);
    if (isResolved) continue;
    const timeframe = resolveDefaultSetupTimeframe(s);
    const key = getCandleCacheKey(s.instrument, timeframe, false);
    if (seen.has(key)) continue;
    seen.add(key);

    const cached = getCachedCandleEntry(s.instrument, timeframe, false);
    if (cached?.isFresh) continue;
    queue.push({ instrument: s.instrument, timeframe, isResolved: false });
    if (queue.length >= maxCount) break;
  }

  if (queue.length === 0) return;

  // Stagger slightly in batches of 2 to avoid contending with dashboard data polls
  const runBatch = (idx: number) => {
    if (idx >= queue.length || document.hidden) return;
    const slice = queue.slice(idx, idx + 2);
    Promise.allSettled(
      slice.map((item) => fetchCandlesShared(item.instrument, item.timeframe, item.isResolved))
    ).finally(() => {
      if (idx + 2 < queue.length) {
        window.setTimeout(() => runBatch(idx + 2), 250);
      }
    });
  };

  window.setTimeout(() => runBatch(0), 150);
}

/**
 * Prefetches adjacent timeframes once a chart has loaded so TF switches feel instantaneous.
 */
export function prefetchAdjacentTimeframes(
  instrument: string,
  currentTf: ChartTimeframe,
  isResolved: boolean
): void {
  const neighbors: Record<ChartTimeframe, ChartTimeframe[]> = {
    '1m': ['5m', '15m'],
    '5m': ['15m', '1m'],
    '15m': ['5m', '1h'],
    '1h': ['15m', '4h'],
    '4h': ['1h', '1d'],
    '1d': ['4h', '1h'],
  };
  const targets = neighbors[currentTf] || [];
  targets.forEach((tf, idx) => {
    const cached = getCachedCandleEntry(instrument, tf, isResolved);
    if (cached?.isFresh) return;
    window.setTimeout(() => {
      if (!document.hidden) {
        fetchCandlesShared(instrument, tf, isResolved).catch(() => {});
      }
    }, 550 + idx * 350);
  });
}

/* ── Batched Real-Time Quote Subscription Hub ─────────────────────────────── */

export interface QuoteUpdatePayload {
  instrument: string;
  quote: QuoteSnapshot | null;
  provider: string;
  marketOpen: boolean;
  serverTimeMs: number;
}

type QuoteListener = (payload: QuoteUpdatePayload) => void;

const quoteSubscribers = new Map<string, Set<QuoteListener>>();
let quotePollTimer: number | null = null;
let quotePollIntervalMs = 0;
let quoteInFlight = false;
let quoteVisibilityBound = false;

async function pollSubscribedQuotes() {
  if (quoteInFlight || document.hidden) return;
  const instruments = Array.from(quoteSubscribers.keys());
  if (instruments.length === 0) return;

  quoteInFlight = true;
  try {
    if (instruments.length === 1) {
      const inst = instruments[0];
      const res = await fetch(`${API_BASE}/api/quote/${encodeURIComponent(inst)}`);
      if (!res.ok) return;
      const data = await res.json();
      const listeners = quoteSubscribers.get(inst);
      if (listeners) {
        const payload: QuoteUpdatePayload = {
          instrument: inst,
          quote: data.quote || null,
          provider: data.provider || '',
          marketOpen: typeof data.marketOpen === 'boolean' ? data.marketOpen : true,
          serverTimeMs: typeof data.serverTimeMs === 'number' ? data.serverTimeMs : Date.now(),
        };
        listeners.forEach((fn) => fn(payload));
      }
    } else {
      const param = instruments.map((i) => encodeURIComponent(i)).join(',');
      const res = await fetch(`${API_BASE}/api/quotes?instruments=${param}`);
      if (!res.ok) return;
      const data = await res.json();
      const serverTimeMs = typeof data.serverTimeMs === 'number' ? data.serverTimeMs : Date.now();
      const map = data.quotes || {};
      for (const inst of instruments) {
        const item = map[inst];
        const listeners = quoteSubscribers.get(inst);
        if (item && listeners) {
          const payload: QuoteUpdatePayload = {
            instrument: inst,
            quote: item.quote || null,
            provider: item.provider || '',
            marketOpen: typeof item.marketOpen === 'boolean' ? item.marketOpen : true,
            serverTimeMs,
          };
          listeners.forEach((fn) => fn(payload));
        }
      }
    }
  } catch {
    // Ignore transient network errors during live polling
  } finally {
    quoteInFlight = false;
  }
}

function handleQuoteVisibility() {
  if (!document.hidden && quoteSubscribers.size > 0) {
    pollSubscribedQuotes();
  }
}

function reconcileQuotePolling() {
  const instruments = Array.from(quoteSubscribers.keys());
  if (instruments.length === 0) {
    if (quotePollTimer !== null) {
      window.clearInterval(quotePollTimer);
      quotePollTimer = null;
      quotePollIntervalMs = 0;
    }
    if (quoteVisibilityBound) {
      document.removeEventListener('visibilitychange', handleQuoteVisibility);
      quoteVisibilityBound = false;
    }
    return;
  }

  const hasForex = instruments.some((i) => i.includes('/'));
  const desiredMs = hasForex ? 1500 : 4500;

  if (!quoteVisibilityBound) {
    document.addEventListener('visibilitychange', handleQuoteVisibility);
    quoteVisibilityBound = true;
  }

  if (quotePollTimer === null || quotePollIntervalMs !== desiredMs) {
    if (quotePollTimer !== null) {
      window.clearInterval(quotePollTimer);
    }
    quotePollIntervalMs = desiredMs;
    quotePollTimer = window.setInterval(pollSubscribedQuotes, desiredMs);
  }
}

/**
 * Subscribe a chart pane to batched real-time quote ticks.
 * Multiple panes (including side-by-side dual charts) share a single network request.
 */
export function subscribeLiveQuote(instrument: string, listener: QuoteListener): () => void {
  let set = quoteSubscribers.get(instrument);
  if (!set) {
    set = new Set();
    quoteSubscribers.set(instrument, set);
  }
  set.add(listener);
  reconcileQuotePolling();

  return () => {
    const existing = quoteSubscribers.get(instrument);
    if (existing) {
      existing.delete(listener);
      if (existing.size === 0) {
        quoteSubscribers.delete(instrument);
      }
    }
    reconcileQuotePolling();
  };
}

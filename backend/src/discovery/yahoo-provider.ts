import YahooFinance from 'yahoo-finance2';
import { Candle } from './types';
import { createLogger } from '../telemetry/logger';
import { queryDb } from '../db/database';
import { getTwelveDataCandles, getTwelveDataPrice } from './twelvedata-provider';
import {
    getCtraderCandles,
    getCtraderLivePrice,
    getCtraderQuoteDetails,
    getCtraderFuturesProxyQuote,
    getCtraderFuturesProxyCandles,
} from './ctrader-provider';
import {
    getFuturesSynthMode,
    isSupportedSynthFuture,
    FUTURES_PROXY_SPECS,
    getFreshBasis,
    updateBasisFromAlignedBars,
    synthesizeFuturesQuote,
    synthesizeFuturesCandles,
} from './basis-synthesizer';
import { getInMemoryIbkrPriceInfo } from './ib-provider';
import { deriveBidAsk, QuoteDetails } from './spread-helper';

export type LiveQuoteDetails = QuoteDetails;

const logger = createLogger('YahooProvider');

// Properly instantiate YahooFinance v3 client
const yahooFinance = new YahooFinance();

export const SYMBOL_MAP: Record<string, string> = {
    'ES': 'ES=F',
    'NQ': 'NQ=F',
    'YM': 'YM=F',
    'GC': 'GC=F',
    'CL': 'CL=F',
    'SI': 'SI=F',
    'RTY': 'RTY=F',
    'ZN': 'ZN=F',
    'EUR/USD': 'EURUSD=X',
    'GBP/USD': 'GBPUSD=X',
    'USD/JPY': 'USDJPY=X',
    'AUD/USD': 'AUDUSD=X',
    'EUR/GBP': 'EURGBP=X',
    'GBP/JPY': 'GBPJPY=X',
    'USD/CAD': 'USDCAD=X',
    'EUR/JPY': 'EURJPY=X'
};

interface CacheEntry<T> {
    data: T;
    timestamp: number;
}

const CANDLE_CACHE_TTL_MS = 90 * 1000;        // 90s fresh window for Yahoo candles
const CANDLE_CACHE_STALE_MS = 10 * 60 * 1000; // Serve stale up to 10 min instantly while refreshing in background
const CANDLE_CACHE_MAX_ENTRIES = 64;          // Keep memory bounded on Render Free (512 MB RAM)
const CANDLE_CACHE_MAX_BARS = 600;
const PRICE_CACHE_TTL_MS = 15 * 1000;         // 15s cache for fast live price updates
const QUOTE_FAST_STALE_MS = 60 * 1000;        // Max age for instant non-blocking quote return
const QUOTE_SWR_MAX_AGE_MS = 5 * 60 * 1000;   // 5m stale-while-revalidate window for non-blocking signal card quotes

const candleCache = new Map<string, CacheEntry<Candle[]>>();
const priceCache = new Map<string, CacheEntry<number>>();
const quoteCache = new Map<string, CacheEntry<LiveQuoteDetails>>();

function setBoundedCandleCache(key: string, candles: Candle[]): void {
    const now = Date.now();
    const trimmed = candles.length > CANDLE_CACHE_MAX_BARS ? candles.slice(-CANDLE_CACHE_MAX_BARS) : candles;
    // Evict stale entries first
    if (candleCache.size >= CANDLE_CACHE_MAX_ENTRIES) {
        for (const [k, v] of candleCache.entries()) {
            if (now - v.timestamp > CANDLE_CACHE_STALE_MS) {
                candleCache.delete(k);
            }
        }
    }
    while (candleCache.size >= CANDLE_CACHE_MAX_ENTRIES) {
        const oldestKey = candleCache.keys().next().value;
        if (!oldestKey) break;
        candleCache.delete(oldestKey);
    }
    candleCache.delete(key);
    candleCache.set(key, { data: trimmed, timestamp: now });
}

// In-flight deduplication to prevent cache stampedes
const inFlightCandles = new Map<string, Promise<Candle[]>>();
const inFlightPrices = new Map<string, Promise<number>>();
const inFlightQuotes = new Map<string, Promise<LiveQuoteDetails | null>>();

// Concurrency semaphore + dispatch spacing to avoid Yahoo 429s without serializing requests
const MAX_CONCURRENT_YAHOO = 6;
const YAHOO_DISPATCH_SPACING_MS = 100;
const YAHOO_TIMEOUT_MS = 8_000;
let yahooActiveCount = 0;
let lastYahooDispatchAt = 0;
const yahooWaitQueue: Array<() => void> = [];

async function runYahooLimited<T>(fn: () => Promise<T>, timeoutMs = YAHOO_TIMEOUT_MS): Promise<T> {
    if (yahooActiveCount >= MAX_CONCURRENT_YAHOO) {
        await new Promise<void>((resolve) => yahooWaitQueue.push(resolve));
    }
    yahooActiveCount += 1;
    let timer: NodeJS.Timeout | undefined;
    try {
        const now = Date.now();
        const elapsed = now - lastYahooDispatchAt;
        if (elapsed < YAHOO_DISPATCH_SPACING_MS) {
            const waitMs = YAHOO_DISPATCH_SPACING_MS - elapsed;
            lastYahooDispatchAt = now + waitMs;
            await new Promise((r) => setTimeout(r, waitMs));
        } else {
            lastYahooDispatchAt = now;
        }

        return await Promise.race([
            fn(),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(`Yahoo request timed out after ${timeoutMs}ms`)), timeoutMs);
            })
        ]);
    } finally {
        if (timer) clearTimeout(timer);
        yahooActiveCount -= 1;
        const next = yahooWaitQueue.shift();
        if (next) next();
    }
}

/**
 * Aggregates hourly (or smaller) bars into UTC-aligned 4-hour OHLC candles
 * when an upstream provider (such as Yahoo) returns 1h bars for '4h'.
 */
export function aggregateToFourHourCandles(candles: Candle[]): Candle[] {
    if (candles.length < 2) return candles;
    const t0 = new Date(candles[0].timestamp).getTime();
    const t1 = new Date(candles[1].timestamp).getTime();
    const deltaHours = Math.abs(t1 - t0) / (1000 * 60 * 60);
    if (deltaHours >= 3.5) {
        return candles;
    }

    const FOUR_HOURS_SEC = 4 * 60 * 60;
    const buckets = new Map<number, Candle>();

    for (const c of candles) {
        const unixSec = Math.floor(new Date(c.timestamp).getTime() / 1000);
        if (!Number.isFinite(unixSec) || unixSec <= 0) continue;
        const bucketSec = Math.floor(unixSec / FOUR_HOURS_SEC) * FOUR_HOURS_SEC;
        const existing = buckets.get(bucketSec);
        if (!existing) {
            buckets.set(bucketSec, {
                open: c.open,
                high: c.high,
                low: c.low,
                close: c.close,
                volume: c.volume || 0,
                timestamp: new Date(bucketSec * 1000).toISOString()
            });
        } else {
            existing.high = Math.max(existing.high, c.high);
            existing.low = Math.min(existing.low, c.low);
            existing.close = c.close;
            existing.volume = (existing.volume || 0) + (c.volume || 0);
        }
    }

    return Array.from(buckets.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, bar]) => bar);
}

const BASIS_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const BASIS_RETRY_INTERVAL_MS = 30 * 1000;
const lastBasisRefreshByInst = new Map<string, number>();

async function maybeRefreshFuturesBasis(instrument: string, yahooCandles?: Candle[], force = false): Promise<boolean> {
    const upper = instrument.toUpperCase();
    const mode = getFuturesSynthMode();
    if (mode === 'off' || !isSupportedSynthFuture(upper)) return false;

    const now = Date.now();
    const last = lastBasisRefreshByInst.get(upper) ?? 0;
    if (!force && now - last < BASIS_REFRESH_INTERVAL_MS) return Boolean(getFreshBasis(upper, now));
    // Short provisional lock so failed attempts retry in 30s instead of locking out for 5m
    lastBasisRefreshByInst.set(upper, now - BASIS_REFRESH_INTERVAL_MS + BASIS_RETRY_INTERVAL_MS);

    try {
        const cfdBars = await getCtraderFuturesProxyCandles(upper, '1m', 240);
        if (!cfdBars || cfdBars.length === 0) return false;

        let futBars = yahooCandles && yahooCandles.length > 0 ? yahooCandles : candleCache.get(`${upper}_1m`)?.data || [];
        const futCacheEntry = candleCache.get(`${upper}_1m`);
        const futStale = !futCacheEntry || (now - futCacheEntry.timestamp > BASIS_REFRESH_INTERVAL_MS);
        if (futBars.length === 0 || (futStale && !yahooCandles)) {
            const yahooSym = SYMBOL_MAP[upper];
            if (yahooSym) {
                const url = `https://query2.finance.yahoo.com/v8/finance/chart/${yahooSym}?interval=1m&range=1d`;
                const res = await runYahooLimited(() =>
                    fetch(url, {
                        signal: AbortSignal.timeout(YAHOO_TIMEOUT_MS),
                        headers: {
                            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                            'Accept': 'application/json',
                        },
                    })
                ).catch(() => null);
                if (res?.ok) {
                    const chartResult: any = await res.json().catch(() => null);
                    const result = chartResult?.chart?.result?.[0];
                    const quoteObj = result?.indicators?.quote?.[0];
                    const timestamps = result?.timestamp || [];
                    const parsed: Candle[] = [];
                    if (quoteObj) {
                        for (let i = 0; i < timestamps.length; i++) {
                            if (quoteObj.open[i] !== null && quoteObj.close[i] !== null) {
                                const openVal = Number(quoteObj.open[i].toFixed(5));
                                const closeVal = Number(quoteObj.close[i].toFixed(5));
                                const highRaw = quoteObj.high?.[i] ?? Math.max(openVal, closeVal);
                                const lowRaw = quoteObj.low?.[i] ?? Math.min(openVal, closeVal);
                                parsed.push({
                                    open: openVal,
                                    high: Number(Number(highRaw).toFixed(5)),
                                    low: Number(Number(lowRaw).toFixed(5)),
                                    close: closeVal,
                                    volume: Number(quoteObj.volume?.[i] || 10000),
                                    timestamp: new Date(timestamps[i] * 1000).toISOString(),
                                });
                            }
                        }
                    }
                    if (parsed.length > 0) {
                        setBoundedCandleCache(`${upper}_1m`, parsed);
                        futBars = parsed;
                    }
                }
            }
        }
        if (futBars.length === 0) return false;

        const updated = updateBasisFromAlignedBars(upper, futBars, cfdBars, now);
        if (!updated) return false;

        lastBasisRefreshByInst.set(upper, now);
        if (mode === 'shadow') {
            const cfdQuote = getCtraderFuturesProxyQuote(upper);
            const synth = cfdQuote ? synthesizeFuturesQuote(upper, cfdQuote, now) : null;
            const lastYahoo = futBars[futBars.length - 1]?.close ?? null;
            logger.info(
                {
                    instrument: upper,
                    mode,
                    basis: updated.basis,
                    samples: updated.sampleCount,
                    lastShadowErrorPts: updated.lastShadowErrorPts,
                    synthLivePrice: synth?.price ?? null,
                    delayedYahooPrice: lastYahoo,
                },
                'Futures basis-offset shadow sample updated'
            );
        }
        return true;
    } catch (err: any) {
        logger.debug({ instrument: upper, err: err?.message }, 'Basis refresh skipped');
        return false;
    }
}

let isWarmingBasis = false;
/**
 * Gently pre-warms basis offsets for all mapped futures instruments (sequential,
 * 600ms spaced) so live synthesized prices/candles are ready immediately after
 * startup/redeploy with zero wait for the first chart click.
 */
export async function warmFuturesBasisOffsets(instruments?: string[]): Promise<{ warmed: string[]; pending: string[] }> {
    const mode = getFuturesSynthMode();
    if (mode === 'off' || isWarmingBasis) return { warmed: [], pending: [] };
    isWarmingBasis = true;
    const targets = (instruments && instruments.length > 0 ? instruments : Object.keys(FUTURES_PROXY_SPECS))
        .map((i) => i.toUpperCase())
        .filter((i) => isSupportedSynthFuture(i));
    const warmed: string[] = [];
    const pending: string[] = [];
    try {
        for (const inst of targets) {
            if (getFreshBasis(inst)) {
                warmed.push(inst);
                continue;
            }
            const ok = await maybeRefreshFuturesBasis(inst, undefined, true);
            if (ok) warmed.push(inst);
            else pending.push(inst);
            await new Promise((r) => setTimeout(r, 600));
        }
        logger.info({ mode, warmed, pending }, 'Futures basis auto-warm pass complete');
        return { warmed, pending };
    } finally {
        isWarmingBasis = false;
    }
}

export async function getLiveCandles(
    instrument: string,
    timeframe: '1m' | '5m' | '15m' | '1h' | '4h' | '1d',
    count: number
): Promise<Candle[]> {
    const isForex = instrument.includes('/');
    const synthMode = getFuturesSynthMode();

    // 0. Optional live basis-adjusted CFD synthesis for futures (when FUTURES_SYNTH_MODE='live')
    if (!isForex && synthMode === 'live' && isSupportedSynthFuture(instrument)) {
        try {
            const cfdCandles = await getCtraderFuturesProxyCandles(instrument, timeframe, count);
            const synth = cfdCandles.length > 0 ? synthesizeFuturesCandles(instrument, cfdCandles) : null;
            if (synth && synth.length > 0) {
                void maybeRefreshFuturesBasis(instrument).catch(() => {});
                return synth.slice(-count);
            }
        } catch {
            // Fall through to Yahoo delayed futures bars
        }
    }

    // 1. Primary Forex Feed: IC Markets (cTrader Open API)
    // Unlimited, real-time broker-grade candles across all timeframes.
    if (isForex) {
        try {
            const ctCandles = await getCtraderCandles(instrument, timeframe, count);
            if (ctCandles && ctCandles.length > 0) {
                return ctCandles;
            }
        } catch (ctErr: any) {
            logger.warn({ instrument, err: ctErr.message }, 'cTrader failed for forex candles, falling back to Twelve Data');
        }
    }

    // 2. Secondary Forex Feed: Twelve Data (shielded from high-frequency 1m background polling)
    const isBackground1mPoll = timeframe === '1m' && count <= 10;
    if (isForex && !isBackground1mPoll) {
        try {
            const tdCandles = await getTwelveDataCandles(instrument, timeframe, count);
            if (tdCandles && tdCandles.length > 0) {
                return tdCandles;
            }
        } catch (tdErr: any) {
            logger.warn({ instrument, err: tdErr.message }, 'Twelve Data failed for forex candles, falling back to Yahoo');
        }
    }

    const yahooSymbol = SYMBOL_MAP[instrument];
    if (!yahooSymbol) {
        logger.warn({ instrument }, 'No Yahoo Finance ticker mapping found for instrument');
        return [];
    }

    const cacheKey = `${instrument}_${timeframe}`;
    const cached = candleCache.get(cacheKey);
    const cacheAge = cached ? Date.now() - cached.timestamp : Infinity;
    const hasEnoughCached = Boolean(cached && cached.data.length >= Math.min(count, 100));

    if (hasEnoughCached && cacheAge < CANDLE_CACHE_TTL_MS) {
        return cached!.data.slice(-count);
    }

    const startYahooFetch = () => {
        if (inFlightCandles.has(cacheKey)) {
            return inFlightCandles.get(cacheKey)!;
        }

        const fetchPromise = (async () => {
            try {
                const intervalStr = (timeframe === '4h' ? '1h' : timeframe === '1d' ? '1d' : timeframe);
                const rangeStr =
                    timeframe === '1m' ? (count > 400 ? '5d' : '1d') :
                    timeframe === '5m' ? '5d' :
                    timeframe === '15m' ? (count > 350 ? '1mo' : '5d') :
                    timeframe === '1h' ? (count > 400 ? '6mo' : '1mo') :
                    timeframe === '4h' ? '6mo' :
                    (count > 250 ? '2y' : '1y');

                const url = `https://query2.finance.yahoo.com/v8/finance/chart/${yahooSymbol}?interval=${intervalStr}&range=${rangeStr}`;
                const response = await runYahooLimited(() =>
                    fetch(url, {
                        signal: AbortSignal.timeout(YAHOO_TIMEOUT_MS),
                        headers: {
                            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                            'Accept': 'application/json'
                        }
                    })
                );

                if (!response.ok) {
                    throw new Error(`Yahoo HTTP ${response.status} ${response.statusText}`);
                }

                const chartResult: any = await response.json();
                const result = chartResult?.chart?.result?.[0];

                if (result && result.indicators && result.indicators.quote && result.indicators.quote.length > 0) {
                    const quoteObj = result.indicators.quote[0];
                    const timestamps = result.timestamp || [];
                    
                    const candles: Candle[] = [];
                    for (let i = 0; i < timestamps.length; i++) {
                        if (quoteObj.open[i] !== null && quoteObj.close[i] !== null) {
                            const openVal = Number(quoteObj.open[i].toFixed(5));
                            const closeVal = Number(quoteObj.close[i].toFixed(5));
                            const highRaw = quoteObj.high?.[i] ?? Math.max(openVal, closeVal);
                            const lowRaw = quoteObj.low?.[i] ?? Math.min(openVal, closeVal);
                            candles.push({
                                open: openVal,
                                high: Number(Number(highRaw).toFixed(5)),
                                low: Number(Number(lowRaw).toFixed(5)),
                                close: closeVal,
                                volume: Number(quoteObj.volume?.[i] || 10000),
                                timestamp: new Date(timestamps[i] * 1000).toISOString()
                            });
                        }
                    }

                    const normalizedCandles = timeframe === '4h' ? aggregateToFourHourCandles(candles) : candles;

                    if (normalizedCandles.length > 0) {
                        setBoundedCandleCache(cacheKey, normalizedCandles);
                        if (!isForex && timeframe === '1m' && isSupportedSynthFuture(instrument)) {
                            void maybeRefreshFuturesBasis(instrument, normalizedCandles).catch(() => {});
                        }
                        
                        const lastCandle = normalizedCandles[normalizedCandles.length - 1];
                        if (lastCandle && lastCandle.close > 0) {
                            priceCache.set(instrument, { data: lastCandle.close, timestamp: Date.now() });
                        }

                        return normalizedCandles;
                    }
                }

                logger.warn({ instrument, yahooSymbol }, 'Yahoo returned 0 live candles for instrument');
                return cached ? cached.data : [];
            } catch (err: any) {
                logger.error({ instrument, yahooSymbol, message: err.message }, 'Failed to fetch live candles from Yahoo');
                if (cached && cached.data.length > 0) {
                    return cached.data;
                }
                return [];
            } finally {
                inFlightCandles.delete(cacheKey);
            }
        })();

        inFlightCandles.set(cacheKey, fetchPromise);
        return fetchPromise;
    };

    // Stale-While-Revalidate: return cached candles immediately and refresh silently in background
    if (hasEnoughCached && cacheAge < CANDLE_CACHE_STALE_MS) {
        startYahooFetch().catch(() => {});
        return cached!.data.slice(-count);
    }

    const candles = await startYahooFetch();
    return candles.slice(-count);
}

/**
 * Returns the live basis-adjusted IC Markets CFD quote for a supported futures
 * instrument when FUTURES_SYNTH_MODE='live', keeping quoteCache/priceCache synced.
 */
function getLiveSynthesizedFuturesQuote(instrument: string): LiveQuoteDetails | null {
    if (instrument.includes('/')) return null;
    if (getFuturesSynthMode() !== 'live' || !isSupportedSynthFuture(instrument)) return null;
    const cfdQuote = getCtraderFuturesProxyQuote(instrument);
    const synth = cfdQuote ? synthesizeFuturesQuote(instrument, cfdQuote) : null;
    if (synth && synth.price > 0) {
        cacheQuoteDetails(instrument, synth);
        return synth;
    }
    return null;
}

export type LiveFeedSource = 'ctrader_forex' | 'synthesized_cfd' | 'ibkr_delayed' | 'yahoo_delayed';

export function getLiveFeedSource(instrument: string): LiveFeedSource {
    const isForex = instrument.includes('/');
    if (isForex) {
        const ctQuote = getCtraderQuoteDetails(instrument);
        if (ctQuote && ctQuote.price > 0) return 'ctrader_forex';
        return 'yahoo_delayed';
    }
    if (getFuturesSynthMode() === 'live' && isSupportedSynthFuture(instrument)) {
        const synth = getLiveSynthesizedFuturesQuote(instrument);
        if (synth && synth.price > 0) return 'synthesized_cfd';
    }
    if (process.env.MARKET_DATA_PROVIDER === 'ibkr') {
        const mem = getInMemoryIbkrPriceInfo(instrument);
        if (mem && mem.isIbkrFresh && mem.ibkrPrice && mem.ibkrPrice > 0) return 'ibkr_delayed';
    }
    return 'yahoo_delayed';
}

function cacheQuoteDetails(instrument: string, details: LiveQuoteDetails): void {
    const now = Date.now();
    priceCache.set(instrument, { data: details.price, timestamp: now });
    quoteCache.set(instrument, { data: details, timestamp: now });
}

function extractYahooQuoteDetails(instrument: string, quote: any): LiveQuoteDetails | null {
    const rawPrice = quote?.regularMarketPrice ?? quote?.postMarketPrice ?? quote?.bid ?? quote?.ask;
    if (typeof rawPrice !== 'number' || !Number.isFinite(rawPrice) || rawPrice <= 0) {
        return null;
    }
    const numPrice = Number(rawPrice.toFixed(5));
    const rawBid = typeof quote?.bid === 'number' && quote.bid > 0 ? quote.bid : undefined;
    const rawAsk = typeof quote?.ask === 'number' && quote.ask > 0 ? quote.ask : undefined;
    return deriveBidAsk(numPrice, instrument, rawBid, rawAsk);
}

/**
 * Batch-fetches live quotes for a list of instruments in a single Yahoo request
 * (skipping instruments already served by cTrader, fresh 15s cache, or fresh IBKR DB ticks).
 */
export async function prefetchLiveQuotes(instruments: string[]): Promise<void> {
    const unique = Array.from(new Set(instruments.filter(Boolean)));
    if (unique.length === 0) return;

    const now = Date.now();
    const existingPromises: Array<Promise<LiveQuoteDetails | null>> = [];
    const needLookup: string[] = [];

    for (const inst of unique) {
        const isForex = inst.includes('/');
        if (isForex) {
            const ctQuote = getCtraderQuoteDetails(inst);
            if (ctQuote && ctQuote.price > 0) continue;
        } else {
            // Live synthesized CFD futures must never be overwritten by stale IBKR/Yahoo quotes
            const synthQuote = getLiveSynthesizedFuturesQuote(inst);
            if (synthQuote && synthQuote.price > 0) continue;
        }

        const cachedQuote = quoteCache.get(inst);
        if (cachedQuote && now - cachedQuote.timestamp < PRICE_CACHE_TTL_MS) continue;

        const inFlight = inFlightQuotes.get(inst);
        if (inFlight) {
            existingPromises.push(inFlight);
            continue;
        }

        if (SYMBOL_MAP[inst] || (process.env.MARKET_DATA_PROVIDER === 'ibkr' && !isForex)) {
            needLookup.push(inst);
        }
    }

    if (needLookup.length === 0) {
        if (existingPromises.length > 0) {
            await Promise.allSettled(existingPromises);
        }
        return;
    }

    // Batch-check IBKR DB prices if configured
    const remainingForYahoo: string[] = [];
    if (process.env.MARKET_DATA_PROVIDER === 'ibkr') {
        const nonForex = needLookup.filter((inst) => !inst.includes('/'));
        const forexList = needLookup.filter((inst) => inst.includes('/'));
        remainingForYahoo.push(...forexList);

        if (nonForex.length > 0) {
            const dbLookupNeeded: string[] = [];
            const freshSet = new Set<string>();
            for (const inst of nonForex) {
                const mem = getInMemoryIbkrPriceInfo(inst);
                if (mem && mem.isIbkrFresh && mem.ibkrPrice && mem.ibkrPrice > 0) {
                    cacheQuoteDetails(inst, deriveBidAsk(Number(mem.ibkrPrice.toFixed(5)), inst));
                    freshSet.add(inst);
                } else {
                    dbLookupNeeded.push(inst);
                }
            }

            if (dbLookupNeeded.length > 0) {
                try {
                    const placeholders = dbLookupNeeded.map(() => '?').join(', ');
                    const rows = await queryDb<{ instrument: string; price: number; updated_at: string }>(
                        `SELECT instrument, price, updated_at FROM instrument_prices WHERE instrument IN (${placeholders})`,
                        dbLookupNeeded
                    );
                    for (const row of rows || []) {
                        const lastUpdate = new Date(row.updated_at).getTime();
                        const p = Number(row.price);
                        if (Date.now() - lastUpdate < 30 * 1000 && Number.isFinite(p) && p > 0) {
                            cacheQuoteDetails(row.instrument, deriveBidAsk(Number(p.toFixed(5)), row.instrument));
                            freshSet.add(row.instrument);
                        }
                    }
                } catch (err: any) {
                    logger.error({ err: err.message }, 'Failed batch IBKR instrument_prices lookup; falling back to Yahoo');
                }
            }
            for (const inst of nonForex) {
                if (!freshSet.has(inst) && SYMBOL_MAP[inst]) {
                    remainingForYahoo.push(inst);
                }
            }
        }
    } else {
        for (const inst of needLookup) {
            if (SYMBOL_MAP[inst]) remainingForYahoo.push(inst);
        }
    }

    const batchInsts = remainingForYahoo.filter((inst) => !inFlightQuotes.has(inst));
    if (batchInsts.length > 0) {
        const yahooToInsts = new Map<string, string[]>();
        for (const inst of batchInsts) {
            const ySym = SYMBOL_MAP[inst];
            if (!ySym) continue;
            const key = ySym.toUpperCase();
            const list = yahooToInsts.get(key) || [];
            list.push(inst);
            yahooToInsts.set(key, list);
        }
        const uniqueYahooSyms = Array.from(new Set(batchInsts.map((i) => SYMBOL_MAP[i]).filter(Boolean)));

        const resolvers = new Map<string, (val: LiveQuoteDetails | null) => void>();
        const batchPromises: Array<Promise<LiveQuoteDetails | null>> = [];
        for (const inst of batchInsts) {
            let resolveFn!: (val: LiveQuoteDetails | null) => void;
            const p = new Promise<LiveQuoteDetails | null>((resolve) => {
                resolveFn = resolve;
            });
            resolvers.set(inst, resolveFn);
            inFlightQuotes.set(inst, p);
            batchPromises.push(p);
        }

        try {
            const rawQuotes: any = await runYahooLimited(() =>
                yahooFinance.quote(uniqueYahooSyms, {}, { validateResult: false })
            ).catch(() => null);

            const quoteList: any[] = Array.isArray(rawQuotes)
                ? rawQuotes
                : rawQuotes
                    ? [rawQuotes]
                    : [];

            const quotesBySymbol = new Map<string, any>();
            for (const q of quoteList) {
                if (q && typeof q.symbol === 'string') {
                    quotesBySymbol.set(q.symbol.toUpperCase(), q);
                }
            }

            for (const inst of batchInsts) {
                const ySym = SYMBOL_MAP[inst]?.toUpperCase();
                const q = ySym ? quotesBySymbol.get(ySym) : null;
                const details = q ? extractYahooQuoteDetails(inst, q) : null;
                if (details) {
                    cacheQuoteDetails(inst, details);
                }
                resolvers.get(inst)?.(details);
            }
        } catch (err: any) {
            logger.warn({ err: err.message, count: uniqueYahooSyms.length }, 'Batch Yahoo quote prefetch failed');
            for (const inst of batchInsts) {
                resolvers.get(inst)?.(null);
            }
        } finally {
            for (const inst of batchInsts) {
                inFlightQuotes.delete(inst);
            }
        }
        existingPromises.push(...batchPromises);
    }

    if (existingPromises.length > 0) {
        await Promise.allSettled(existingPromises);
    }
}

/**
 * Non-blocking Stale-While-Revalidate batch quote prefetcher for Signal Cards & Runners.
 * - Instruments with fresh (<15s) or cTrader/IBKR in-memory quotes return immediately in 0ms.
 * - Instruments with warm/stale quotes (<5 min) return immediately in 0ms while refreshing
 *   asynchronously in the background (single-flight deduplicated via inFlightQuotes).
 * - Completely cold instruments (no cached quote) are raced against `maxWaitMs` (default 1200ms)
 *   so a slow Yahoo response never stalls signal cards; the batch continues warming in the background.
 */
export async function prefetchLiveQuotesSWR(
    instruments: string[],
    maxWaitMs = 1200
): Promise<void> {
    const unique = Array.from(new Set(instruments.filter(Boolean)));
    if (unique.length === 0) return;

    const now = Date.now();
    const staleRefreshList: string[] = [];
    const coldLookupList: string[] = [];

    for (const inst of unique) {
        const isForex = inst.includes('/');
        if (isForex) {
            const ctQuote = getCtraderQuoteDetails(inst);
            if (ctQuote && ctQuote.price > 0) continue;
        } else {
            const synthQuote = getLiveSynthesizedFuturesQuote(inst);
            if (synthQuote && synthQuote.price > 0) continue;
        }

        if (process.env.MARKET_DATA_PROVIDER === 'ibkr' && !isForex) {
            const mem = getInMemoryIbkrPriceInfo(inst);
            if (mem && mem.isIbkrFresh && mem.ibkrPrice && mem.ibkrPrice > 0) {
                cacheQuoteDetails(inst, deriveBidAsk(Number(mem.ibkrPrice.toFixed(5)), inst));
                continue;
            }
        }

        const cachedQuote = quoteCache.get(inst);
        const cachedPrice = priceCache.get(inst);
        const quoteTs = cachedQuote && cachedQuote.data.price > 0 ? cachedQuote.timestamp : 0;
        const priceTs = cachedPrice && cachedPrice.data > 0 ? cachedPrice.timestamp : 0;
        const freshestTs = Math.max(quoteTs, priceTs);

        if (freshestTs > 0) {
            const age = now - freshestTs;
            if (age < PRICE_CACHE_TTL_MS) {
                continue; // Fresh — 0ms
            }
            if (age < QUOTE_SWR_MAX_AGE_MS) {
                // Warm/stale (<5m): serve immediately and refresh in background (deduped)
                if (!inFlightQuotes.has(inst) && !inFlightPrices.has(inst)) {
                    staleRefreshList.push(inst);
                }
                continue;
            }
        }

        // Completely cold (no cache or >5m old)
        coldLookupList.push(inst);
    }

    if (staleRefreshList.length > 0) {
        void prefetchLiveQuotes(staleRefreshList).catch(() => {});
    }

    if (coldLookupList.length === 0) {
        return;
    }

    const coldPromise = prefetchLiveQuotes(coldLookupList).catch(() => {});
    if (maxWaitMs <= 0) {
        return;
    }

    let timer: NodeJS.Timeout | undefined;
    try {
        await Promise.race([
            coldPromise,
            new Promise<void>((resolve) => {
                timer = setTimeout(resolve, maxWaitMs);
            })
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/**
 * Instant 0ms Stale-While-Revalidate live price reader.
 * Returns cTrader/IBKR/cached price (<5 min) immediately and kicks off a single-flight
 * background refresh when expired (>15s). Falls back to `fallbackPrice` if completely cold.
 */
export function getLiveCurrentPriceSWR(instrument: string, fallbackPrice = 0): number {
    const isForex = instrument.includes('/');

    // 1. Primary Forex Feed: IC Markets (cTrader Open API)
    if (isForex) {
        const ctPrice = getCtraderLivePrice(instrument);
        if (ctPrice > 0) {
            return ctPrice;
        }
    }

    // 1b. Optional live basis-adjusted CFD synthesis for futures (when FUTURES_SYNTH_MODE='live')
    if (!isForex && getFuturesSynthMode() === 'live' && isSupportedSynthFuture(instrument)) {
        const cfdQuote = getCtraderFuturesProxyQuote(instrument);
        const synth = cfdQuote ? synthesizeFuturesQuote(instrument, cfdQuote) : null;
        if (synth && synth.price > 0) {
            return synth.price;
        }
    }

    // 2. Fresh in-memory IBKR tick (futures)
    if (process.env.MARKET_DATA_PROVIDER === 'ibkr' && !isForex) {
        const mem = getInMemoryIbkrPriceInfo(instrument);
        if (mem && mem.isIbkrFresh && mem.ibkrPrice && mem.ibkrPrice > 0) {
            const p = Number(mem.ibkrPrice.toFixed(5));
            cacheQuoteDetails(instrument, deriveBidAsk(p, instrument));
            return p;
        }
    }

    // 3. Cached quote or price under 5 minutes old
    const now = Date.now();
    const cachedPrice = priceCache.get(instrument);
    const cachedQuote = quoteCache.get(instrument);

    let bestPrice = 0;
    let bestTs = 0;

    if (cachedPrice && cachedPrice.data > 0 && now - cachedPrice.timestamp < QUOTE_SWR_MAX_AGE_MS) {
        bestPrice = cachedPrice.data;
        bestTs = cachedPrice.timestamp;
    }
    if (
        cachedQuote &&
        cachedQuote.data.price > 0 &&
        now - cachedQuote.timestamp < QUOTE_SWR_MAX_AGE_MS &&
        cachedQuote.timestamp >= bestTs
    ) {
        bestPrice = cachedQuote.data.price;
        bestTs = cachedQuote.timestamp;
    }

    if (bestPrice > 0) {
        if (now - bestTs >= PRICE_CACHE_TTL_MS && !inFlightQuotes.has(instrument) && !inFlightPrices.has(instrument)) {
            void prefetchLiveQuotes([instrument]).catch(() => {});
        }
        return bestPrice;
    }

    // 4. Completely cold: kick off background refresh without blocking and return fallbackPrice
    if (!inFlightQuotes.has(instrument) && !inFlightPrices.has(instrument)) {
        void prefetchLiveQuotes([instrument]).catch(() => {});
    }
    return Number.isFinite(fallbackPrice) && fallbackPrice > 0 ? fallbackPrice : 0;
}

/**
 * Instant 0ms in-memory quote lookup (cTrader spot, fresh/warm quote cache, or IBKR memory).
 * Never makes an upstream network call — ideal for non-blocking chart initial loads.
 */
export function getFastCachedQuoteDetails(instrument: string): LiveQuoteDetails | null {
    const isForex = instrument.includes('/');
    if (isForex) {
        const ctQuote = getCtraderQuoteDetails(instrument);
        if (ctQuote && ctQuote.price > 0) {
            return ctQuote;
        }
    } else {
        // Always serve live synthesized CFD+basis quote so chart initial load matches candle closes
        const synthQuote = getLiveSynthesizedFuturesQuote(instrument);
        if (synthQuote && synthQuote.price > 0) {
            return synthQuote;
        }
    }

    const cachedQuote = quoteCache.get(instrument);
    if (cachedQuote && Date.now() - cachedQuote.timestamp < QUOTE_FAST_STALE_MS) {
        return cachedQuote.data;
    }

    if (process.env.MARKET_DATA_PROVIDER === 'ibkr' && !isForex) {
        const mem = getInMemoryIbkrPriceInfo(instrument);
        if (mem && mem.isIbkrFresh && mem.ibkrPrice && mem.ibkrPrice > 0) {
            const details = deriveBidAsk(Number(mem.ibkrPrice.toFixed(5)), instrument);
            cacheQuoteDetails(instrument, details);
            return details;
        }
    }

    return null;
}

/**
 * Quietly pre-warms chart candle caches for active signal instruments so opening
 * a live chart hits in-memory bars immediately.
 */
export async function warmChartCandles(
    items: Array<{ instrument: string; timeframe: '1m' | '5m' | '15m' | '1h' | '4h' | '1d'; count?: number }>
): Promise<void> {
    const seen = new Set<string>();
    const uniqueItems = items.filter((item) => {
        const key = `${item.instrument}:${item.timeframe}`;
        if (!item.instrument || seen.has(key)) return false;
        seen.add(key);
        return true;
    });

    // Process in small batches of 3 so we never starve interactive requests or hit rate limits
    for (let i = 0; i < uniqueItems.length; i += 3) {
        const slice = uniqueItems.slice(i, i + 3);
        await Promise.allSettled(
            slice.map((item) => getLiveCandles(item.instrument, item.timeframe, item.count ?? 300))
        );
    }
}

export async function getLiveQuoteDetails(instrument: string, bypassCache = false): Promise<LiveQuoteDetails | null> {
    const isForex = instrument.includes('/');

    // 1. Primary Forex Feed: IC Markets (cTrader Open API)
    // Return exact institutional Bid, Ask, and Raw ECN Spread
    if (isForex) {
        const ctQuote = getCtraderQuoteDetails(instrument);
        if (ctQuote && ctQuote.price > 0) {
            return ctQuote;
        }
    }

    // 1b. Optional live basis-adjusted CFD synthesis for futures (when FUTURES_SYNTH_MODE='live')
    if (!isForex && getFuturesSynthMode() === 'live' && isSupportedSynthFuture(instrument)) {
        const cfdQuote = getCtraderFuturesProxyQuote(instrument);
        const synth = cfdQuote ? synthesizeFuturesQuote(instrument, cfdQuote) : null;
        if (synth && synth.price > 0) {
            return synth;
        }
    }

    // 2. Short-TTL fresh quote cache (15s) — skipped when publish-gate / discovery requires a fresh tick
    if (!bypassCache) {
        const cachedQuote = quoteCache.get(instrument);
        if (cachedQuote && Date.now() - cachedQuote.timestamp < PRICE_CACHE_TTL_MS) {
            return cachedQuote.data;
        }
    }

    // 3. Coalesce onto existing in-flight quote request
    if (!bypassCache) {
        const existingInFlight = inFlightQuotes.get(instrument);
        if (existingInFlight) {
            return existingInFlight;
        }
    }

    // 4. Check if IBKR is configured as the active provider (futures only)
    if (process.env.MARKET_DATA_PROVIDER === 'ibkr' && !isForex) {
        const mem = getInMemoryIbkrPriceInfo(instrument);
        if (mem && mem.isIbkrFresh && mem.ibkrPrice && mem.ibkrPrice > 0) {
            const numPrice = Number(mem.ibkrPrice.toFixed(5));
            const details = deriveBidAsk(numPrice, instrument);
            cacheQuoteDetails(instrument, details);
            return details;
        }
        try {
            const rows = await queryDb('SELECT price, updated_at FROM instrument_prices WHERE instrument = ?', [instrument]);
            if (rows && rows.length > 0) {
                const lastUpdate = new Date(rows[0].updated_at).getTime();
                if (Date.now() - lastUpdate < 30 * 1000 && Number(rows[0].price) > 0) {
                    const numPrice = Number(Number(rows[0].price).toFixed(5));
                    const details = deriveBidAsk(numPrice, instrument);
                    cacheQuoteDetails(instrument, details);
                    return details;
                }
                logger.warn({ instrument, lastUpdate: rows[0].updated_at }, 'IBKR price in database is stale (>30s). Falling back to Yahoo.');
            } else {
                logger.warn({ instrument }, 'No IBKR price found in database. Falling back to Yahoo.');
            }
        } catch (err: any) {
            logger.error({ instrument, err: err.message }, 'Failed to query instrument_prices from DB. Falling back to Yahoo.');
        }
    }

    const yahooSymbol = SYMBOL_MAP[instrument];
    if (!yahooSymbol) return null;

    const fetchPromise = (async (): Promise<LiveQuoteDetails | null> => {
        try {
            const quote: any = await runYahooLimited(() =>
                yahooFinance.quote(yahooSymbol, {}, { validateResult: false })
            ).catch(() => null);
            const details = quote ? extractYahooQuoteDetails(instrument, quote) : null;
            if (details) {
                cacheQuoteDetails(instrument, details);
                return details;
            }

            const candles = await getLiveCandles(instrument, '1m', 2);
            if (candles.length > 0) {
                const cPrice = candles[candles.length - 1].close;
                if (cPrice > 0) {
                    const fallbackDetails = deriveBidAsk(cPrice, instrument);
                    cacheQuoteDetails(instrument, fallbackDetails);
                    return fallbackDetails;
                }
            }
            return null;
        } catch (err: any) {
            logger.error({ instrument, message: err.message }, 'Failed to fetch live quote from Yahoo');
            return null;
        } finally {
            inFlightQuotes.delete(instrument);
        }
    })();

    inFlightQuotes.set(instrument, fetchPromise);
    return fetchPromise;
}

export async function getLiveCurrentPrice(instrument: string, bypassCache = false): Promise<number> {
    const isForex = instrument.includes('/');

    // 1. Primary Forex Feed: IC Markets (cTrader Open API)
    // Instant sub-second price ticks from in-memory WebSocket cache.
    if (isForex) {
        const ctPrice = getCtraderLivePrice(instrument);
        if (ctPrice > 0) {
            return ctPrice;
        }
    }

    if (!bypassCache) {
        const cached = priceCache.get(instrument);
        if (cached && Date.now() - cached.timestamp < PRICE_CACHE_TTL_MS) {
            return cached.data;
        }

        const cachedQuote = quoteCache.get(instrument);
        if (cachedQuote && Date.now() - cachedQuote.timestamp < PRICE_CACHE_TTL_MS) {
            return cachedQuote.data.price;
        }

        if (inFlightPrices.has(instrument)) {
            return inFlightPrices.get(instrument)!;
        }
    }

    const fetchPromise = getLiveQuoteDetails(instrument, bypassCache)
        .then((q) => q?.price ?? 0)
        .finally(() => {
            inFlightPrices.delete(instrument);
        });

    if (!bypassCache) {
        inFlightPrices.set(instrument, fetchPromise);
    }
    return fetchPromise;
}


import { Candle } from './types';
import { createLogger } from '../telemetry/logger';
import { QuoteDetails } from './spread-helper';

const logger = createLogger('BasisSynthesizer');

export type FuturesSynthMode = 'off' | 'shadow' | 'live';

/**
 * Resolves operating mode from env var FUTURES_SYNTH_MODE.
 * Defaults to 'shadow' so live drift can be logged and verified safely
 * before flipping production futures execution to 'live'.
 */
export function getFuturesSynthMode(): FuturesSynthMode {
    const raw = (process.env.FUTURES_SYNTH_MODE || 'shadow').trim().toLowerCase();
    if (raw === 'live' || raw === 'off' || raw === 'shadow') return raw;
    return 'shadow';
}

export interface FuturesProxySpec {
    instrument: string;
    tickSize: number;
    digits: number;
    /** Ordered IC Markets cTrader CFD candidate symbol names (exact match, case-insensitive). */
    cfdCandidates: string[];
    /** Jump threshold for rollover detection (points). Above this triggers rolling-window reset. */
    rolloverJumpThreshold: number;
}

export const FUTURES_PROXY_SPECS: Record<string, FuturesProxySpec> = {
    ES: {
        instrument: 'ES',
        tickSize: 0.25,
        digits: 2,
        cfdCandidates: ['US500', 'SPX500', 'SP500', 'US500Cash'],
        rolloverJumpThreshold: 25,
    },
    NQ: {
        instrument: 'NQ',
        tickSize: 0.25,
        digits: 2,
        cfdCandidates: ['USTEC', 'NAS100', 'US100', 'NDX100', 'USTECH'],
        rolloverJumpThreshold: 80,
    },
    YM: {
        instrument: 'YM',
        tickSize: 1.0,
        digits: 0,
        cfdCandidates: ['US30', 'DJ30', 'WS30', 'US30Cash'],
        rolloverJumpThreshold: 120,
    },
    RTY: {
        instrument: 'RTY',
        tickSize: 0.10,
        digits: 2,
        cfdCandidates: ['US2000', 'RUT', 'US2000Cash'],
        rolloverJumpThreshold: 15,
    },
    GC: {
        instrument: 'GC',
        tickSize: 0.10,
        digits: 2,
        cfdCandidates: ['XAUUSD'],
        rolloverJumpThreshold: 35,
    },
    SI: {
        instrument: 'SI',
        tickSize: 0.005,
        digits: 3,
        cfdCandidates: ['XAGUSD'],
        rolloverJumpThreshold: 0.80,
    },
    CL: {
        instrument: 'CL',
        tickSize: 0.01,
        digits: 2,
        cfdCandidates: ['XTIUSD', 'WTI', 'USOIL', 'CL-OIL', 'WTICash'],
        rolloverJumpThreshold: 1.50,
    },
};

export interface BasisState {
    instrument: string;
    basis: number;
    sampleCount: number;
    samples: number[];
    lastMatchedTsMs: number;
    updatedAtMs: number;
    lastRolloverResetAt: string | null;
    lastShadowErrorPts: number | null;
}

const MAX_BASIS_SAMPLES = 12;            // ~12 matched bars for robust rolling median
const BASIS_MAX_STALE_MS = 45 * 60_000;  // Stop trusting basis if not refreshed for 45 min
const ONE_MINUTE_MS = 60_000;

const basisStates = new Map<string, BasisState>();

export function isSupportedSynthFuture(instrument: string): boolean {
    return Boolean(FUTURES_PROXY_SPECS[instrument.toUpperCase()]);
}

export function roundToTick(price: number, tickSize: number, digits: number): number {
    if (!Number.isFinite(price) || !(tickSize > 0)) return price;
    const rounded = Math.round(price / tickSize) * tickSize;
    return Number(rounded.toFixed(digits));
}

function computeMedian(values: number[]): number {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Updates rolling basis using strictly timestamp-aligned futures and CFD bars.
 * NEVER compares a delayed futures tick against a "current" live CFD tick!
 *
 * Includes a rollover jump-guard: if the new matched basis jumps beyond
 * `rolloverJumpThreshold` (e.g. NQZ6 -> NQH7 Dec 14 +268.8 pt roll), it resets
 * the rolling window cleanly instead of blending old and new contracts.
 */
export function updateBasisFromAlignedBars(
    instrument: string,
    futuresBars: Candle[],
    cfdBars: Candle[],
    nowMs = Date.now()
): BasisState | null {
    const upper = instrument.toUpperCase();
    const spec = FUTURES_PROXY_SPECS[upper];
    if (!spec || futuresBars.length === 0 || cfdBars.length === 0) return null;

    // Index CFD bars by exact UTC minute bucket
    const cfdByMin = new Map<number, Candle>();
    for (const cb of cfdBars) {
        const tsMs = new Date(cb.timestamp).getTime();
        if (!Number.isFinite(tsMs) || !(cb.close > 0)) continue;
        cfdByMin.set(Math.floor(tsMs / ONE_MINUTE_MS) * ONE_MINUTE_MS, cb);
    }

    // Collect matched (exchangeTimestamp, rawBasis) pairs sorted ascending
    const matched: Array<{ tsMs: number; rawBasis: number }> = [];
    for (const fb of futuresBars) {
        const tsMs = new Date(fb.timestamp).getTime();
        if (!Number.isFinite(tsMs) || !(fb.close > 0)) continue;
        const bucket = Math.floor(tsMs / ONE_MINUTE_MS) * ONE_MINUTE_MS;
        const cb = cfdByMin.get(bucket);
        if (!cb) continue;
        matched.push({ tsMs: bucket, rawBasis: fb.close - cb.close });
    }
    if (matched.length === 0) return null;

    matched.sort((a, b) => a.tsMs - b.tsMs);

    let state = basisStates.get(upper);
    if (!state) {
        state = {
            instrument: upper,
            basis: 0,
            sampleCount: 0,
            samples: [],
            lastMatchedTsMs: 0,
            updatedAtMs: 0,
            lastRolloverResetAt: null,
            lastShadowErrorPts: null,
        };
    }

    let prevEstimatedBasis = state.samples.length > 0 ? state.basis : null;
    let lastShadowErr: number | null = state.lastShadowErrorPts;

    for (const point of matched) {
        if (point.tsMs <= state.lastMatchedTsMs) continue;

        // Rollover / jump guard: detect quarterly contract switch
        if (
            prevEstimatedBasis !== null &&
            Math.abs(point.rawBasis - prevEstimatedBasis) >= spec.rolloverJumpThreshold
        ) {
            logger.warn(
                {
                    instrument: upper,
                    prevBasis: Number(prevEstimatedBasis.toFixed(spec.digits)),
                    newBasis: Number(point.rawBasis.toFixed(spec.digits)),
                    jumpPts: Number((point.rawBasis - prevEstimatedBasis).toFixed(spec.digits)),
                    barTime: new Date(point.tsMs).toISOString(),
                },
                'BasisSynthesizer detected contract rollover jump — resetting rolling basis window'
            );
            state.samples = [];
            state.lastRolloverResetAt = new Date(point.tsMs).toISOString();
            prevEstimatedBasis = null;
        } else if (prevEstimatedBasis !== null) {
            // Causal shadow error: compare new real matched basis against prior estimate
            lastShadowErr = Number((point.rawBasis - prevEstimatedBasis).toFixed(spec.digits));
        }

        state.samples.push(point.rawBasis);
        if (state.samples.length > MAX_BASIS_SAMPLES) {
            state.samples.shift();
        }
        state.basis = Number(computeMedian(state.samples).toFixed(spec.digits + 1));
        state.sampleCount = state.samples.length;
        state.lastMatchedTsMs = point.tsMs;
        prevEstimatedBasis = state.basis;
    }

    state.updatedAtMs = nowMs;
    state.lastShadowErrorPts = lastShadowErr;
    basisStates.set(upper, state);
    return state;
}

export function getFreshBasis(instrument: string, nowMs = Date.now()): BasisState | null {
    const upper = instrument.toUpperCase();
    const state = basisStates.get(upper);
    if (!state || state.sampleCount === 0) return null;
    if (nowMs - state.updatedAtMs > BASIS_MAX_STALE_MS) return null;
    return state;
}

/**
 * Shifts a live cTrader CFD quote by the rolling futures basis and rounds to
 * the futures contract's exact CME tick size.
 */
export function synthesizeFuturesQuote(
    instrument: string,
    cfdQuote: QuoteDetails,
    nowMs = Date.now()
): QuoteDetails | null {
    const upper = instrument.toUpperCase();
    const spec = FUTURES_PROXY_SPECS[upper];
    if (!spec || !cfdQuote || !(cfdQuote.price > 0)) return null;

    const basisState = getFreshBasis(upper, nowMs);
    if (!basisState) return null;

    const b = basisState.basis;
    const bid = roundToTick(cfdQuote.bid + b, spec.tickSize, spec.digits);
    const ask = roundToTick(cfdQuote.ask + b, spec.tickSize, spec.digits);
    const safeAsk = ask > bid ? ask : roundToTick(bid + spec.tickSize, spec.tickSize, spec.digits);
    const mid = roundToTick((bid + safeAsk) / 2, spec.tickSize, spec.digits);

    return {
        price: mid,
        bid,
        ask: safeAsk,
        spread: Number((safeAsk - bid).toFixed(spec.digits)),
        timestamp: cfdQuote.timestamp || new Date(nowMs).toISOString(),
    };
}

/**
 * Shifts live cTrader CFD OHLC candles by the rolling futures basis and rounds
 * every OHLC price to the contract's exact CME tick size.
 */
export function synthesizeFuturesCandles(
    instrument: string,
    cfdCandles: Candle[],
    nowMs = Date.now()
): Candle[] | null {
    const upper = instrument.toUpperCase();
    const spec = FUTURES_PROXY_SPECS[upper];
    if (!spec || !cfdCandles || cfdCandles.length === 0) return null;

    const basisState = getFreshBasis(upper, nowMs);
    if (!basisState) return null;

    const b = basisState.basis;
    return cfdCandles.map((c) => ({
        timestamp: c.timestamp,
        open: roundToTick(c.open + b, spec.tickSize, spec.digits),
        high: roundToTick(c.high + b, spec.tickSize, spec.digits),
        low: roundToTick(c.low + b, spec.tickSize, spec.digits),
        close: roundToTick(c.close + b, spec.tickSize, spec.digits),
        volume: c.volume,
    }));
}

export function getBasisSynthesizerStatus(nowMs = Date.now()) {
    const mode = getFuturesSynthMode();
    const instruments: Record<string, {
        basis: number;
        sampleCount: number;
        fresh: boolean;
        ageSec: number;
        lastMatchedAt: string | null;
        lastRolloverResetAt: string | null;
        lastShadowErrorPts: number | null;
    }> = {};
    for (const [inst, st] of basisStates.entries()) {
        const ageSec = Math.max(0, Math.round((nowMs - st.updatedAtMs) / 1000));
        instruments[inst] = {
            basis: st.basis,
            sampleCount: st.sampleCount,
            fresh: nowMs - st.updatedAtMs <= BASIS_MAX_STALE_MS,
            ageSec,
            lastMatchedAt: st.lastMatchedTsMs > 0 ? new Date(st.lastMatchedTsMs).toISOString() : null,
            lastRolloverResetAt: st.lastRolloverResetAt,
            lastShadowErrorPts: st.lastShadowErrorPts,
        };
    }
    return { mode, instruments };
}

/** Testing helper: clears internal basis state between unit tests. */
export function resetBasisSynthesizerForTests(): void {
    basisStates.clear();
}

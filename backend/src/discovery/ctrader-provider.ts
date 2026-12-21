import fs from 'fs';
import path from 'path';
import { Candle } from './types';
import { createLogger } from '../telemetry/logger';
import { queryDb } from '../db/database';
import { isTradingSessionActive } from '../scheduler/killzone-mapper';
import { FUTURES_PROXY_SPECS, getFuturesSynthMode } from './basis-synthesizer';

const logger = createLogger('cTraderProvider');

export const CTRADER_SYMBOL_MAP: Record<string, string> = {
    'EUR/USD': 'EURUSD',
    'GBP/USD': 'GBPUSD',
    'USD/JPY': 'USDJPY',
    'AUD/USD': 'AUDUSD',
    'EUR/GBP': 'EURGBP',
    'GBP/JPY': 'GBPJPY',
    'USD/CAD': 'USDCAD',
    'EUR/JPY': 'EURJPY',
    'XAU/USD': 'XAUUSD',
    'EURUSD': 'EURUSD',
    'GBPUSD': 'GBPUSD',
    'USDJPY': 'USDJPY',
    'AUDUSD': 'AUDUSD',
    'EURGBP': 'EURGBP',
    'GBPJPY': 'GBPJPY',
    'USDCAD': 'USDCAD',
    'EURJPY': 'EURJPY',
    'XAUUSD': 'XAUUSD',
};

const DEFAULT_DIGITS: Record<string, number> = {
    'EURUSD': 5,
    'GBPUSD': 5,
    'USDJPY': 3,
    'AUDUSD': 5,
    'EURGBP': 5,
    'GBPJPY': 3,
    'USDCAD': 5,
    'EURJPY': 3,
    'XAUUSD': 2,
};

// Numeric TrendbarPeriod enum values in cTrader Open API
const TIMEFRAME_PERIOD_MAP: Record<string, number> = {
    '1m': 1,   // M1
    '5m': 5,   // M5
    '15m': 7,  // M15
    '1h': 9,   // H1
    '4h': 10,  // H4
    '1d': 12,  // D1
};

export interface CTraderLiveQuote {
    symbol: string;
    bid: number;
    ask: number;
    price: number;
    spread: number;
    timestamp: number;
}

export interface CtraderStatus {
    connected: boolean;
    environment: string;
    accountId: string;
    expiresAt: string | null;
    daysRemaining: number | null;
    expiringSoon: boolean;
    expired: boolean;
    lastRefreshedAt: string | null;
    lastConnectedAt: string | null;
    lastSpotTickAt: string | null;
    spotAgeSec: number | null;
    streamStale: boolean;
    clientState: string;
    lastRefreshError: string | null;
    tokenSource: 'database' | 'env' | 'fallback';
    watchedSymbolsCount: number;
}

const DEFAULT_CLIENT_ID = '39573_6DFom6Ds6qTufd6UEAeuC95ei5cwKqhbUK8EhJ0AJbuB4oFn36';
const DEFAULT_CLIENT_SECRET = 'QAJOLFHIEK9hYa4jHsDGq9AzwasNo2sUuP52EZYeVd63GqeX6y';
const DEFAULT_ACCESS_TOKEN = 'HTsC4gfCgycHtZAi8de_HhNqgFwsyvD5CUKA3d6m6W4';
const DEFAULT_REFRESH_TOKEN = 'aliOfcmMvUzFuCVRgFORY96GyIXP3tiUVaBnpS4Fj2w';
const DEFAULT_ACCOUNT_ID = '48662843';
const DEFAULT_TOKEN_LIFETIME_SEC = 2628000; // ~30.4 days (cTrader standard)
const DEFAULT_SEED_EXPIRES_AT_MS = new Date('2027-01-02T16:00:00.000Z').getTime();

const PROACTIVE_RENEW_THRESHOLD_DAYS = 5;
const RENEWAL_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // Check every 6 hours
const SPOT_STALE_MS = 120 * 1000; // 2 minutes without spot ticks during active Forex session = zombie socket
const CONNECT_GRACE_MS = 90 * 1000; // Allow 90s after connect for first spot ticks to arrive
const WATCHDOG_INTERVAL_MS = 60 * 1000; // Check stream liveness every 60s
const ZOMBIE_RECONNECT_COOLDOWN_MS = 60 * 1000; // At most one zombie self-heal reconnect per 60s
const TRENDBAR_TIMEOUT_MS = 10 * 1000; // Hard timeout on getTrendbars RPC

let ctClient: any = null;
let isConnected = false;
let isStarting = false;
let isReconnectingZombie = false;
let lastZombieReconnectAt = 0;
let spotUnsubscribe: (() => Promise<void>) | null = null;
let renewalTimer: NodeJS.Timeout | null = null;
let watchdogTimer: NodeJS.Timeout | null = null;
let dbTableInitialized = false;

// Track active token lifecycle for proactive renewal & Super Admin monitoring
let currentAccessToken = '';
let currentRefreshToken = '';
let tokenExpiresAtMs: number | null = DEFAULT_SEED_EXPIRES_AT_MS;
let lastRefreshedAt: string | null = null;
let lastConnectedAt: string | null = null;
let lastConnectedAtMs = 0;
let lastSpotTickAtMs = 0;
let consecutiveCandleErrors = 0;
let lastRefreshError: string | null = null;
let tokenSource: 'database' | 'env' | 'fallback' = 'fallback';

// Backoff & cooldown state to protect from aggressive reconnect loops
let nextAllowedConnectAttempt = 0;
const AUTH_FAILURE_COOLDOWN_MS = 5 * 60 * 1000; // 5 min backoff after expired/invalid token
const NETWORK_FAILURE_COOLDOWN_MS = 30 * 1000;  // 30s backoff after transient network glitch

const spotCache = new Map<string, CTraderLiveQuote>();
const symbolDigits = new Map<string, number>(Object.entries(DEFAULT_DIGITS));
// Maps futures symbol (e.g. 'NQ') -> discovered IC Markets cTrader symbol name (e.g. 'USTEC')
const resolvedFuturesProxyMap = new Map<string, string>();
const CANDLE_CACHE_MAX_ENTRIES = 64; // Keep memory bounded on Render Free (512 MB RAM)

// Global in-memory candle cache to protect against rapid burst calls (with Stale-While-Revalidate)
const candleCache = new Map<string, { data: Candle[]; timestamp: number }>();
const inFlightCandles = new Map<string, Promise<Candle[]>>();
const CANDLE_CACHE_TTL_BY_TF_MS: Record<string, number> = {
    '1m': 3 * 60 * 1000,   // Live 1m bar updated continuously from WebSocket spot ticks
    '5m': 2 * 60 * 1000,
    '15m': 5 * 60 * 1000,
    '1h': 10 * 60 * 1000,
    '4h': 15 * 60 * 1000,
    '1d': 30 * 60 * 1000,
};
const TIMEFRAME_MS_MAP: Record<string, number> = {
    '1m': 60 * 1000,
    '5m': 5 * 60 * 1000,
    '15m': 15 * 60 * 1000,
    '1h': 60 * 60 * 1000,
    '4h': 4 * 60 * 60 * 1000,
    '1d': 24 * 60 * 60 * 1000,
};
const CANDLE_CACHE_STALE_MS = 10 * 60 * 1000; // Serve warm/tick-updated bars instantly while refreshing in background
const TRENDBAR_RATE_LIMIT_BASE_MS = 90 * 1000;
const TRENDBAR_RATE_LIMIT_MAX_MS = 5 * 60 * 1000;
const MAX_CACHED_BARS = 360;
let trendbarRateLimitedUntilMs = 0;
let trendbarRateLimitHits = 0;
let lastTrendbarDispatchMs = 0;
const TRENDBAR_MIN_SPACING_MS = 200;

function isTrendbarRateLimitError(errMsg: string): boolean {
    const upper = errMsg.toUpperCase();
    return upper.includes('BLOCKED_PAYLOAD_TYPE') || upper.includes('RATE LIMIT');
}

/**
 * Updates already-cached OHLC trendbars in real time from the live cTrader
 * WebSocket spot stream (using Bid, matching cTrader trendbar pricing).
 * This keeps 1m/5m/15m+ candles live down to the tick with zero extra RPC calls.
 */
function updateCachedBarsFromSpotTick(sym: string, bidPrice: number, tickMs: number): void {
    if (!Number.isFinite(bidPrice) || bidPrice <= 0) return;
    const digits = symbolDigits.get(sym) ?? 5;
    const price = Number(bidPrice.toFixed(digits));

    for (const [tf, tfMs] of Object.entries(TIMEFRAME_MS_MAP)) {
        const cacheKey = `${sym}_${tf}`;
        const entry = candleCache.get(cacheKey);
        if (!entry || entry.data.length === 0) continue;

        const bars = entry.data;
        const bucketMs = Math.floor(tickMs / tfMs) * tfMs;
        const lastBar = bars[bars.length - 1];
        const lastBarMs = new Date(lastBar.timestamp).getTime();

        if (bucketMs === lastBarMs) {
            if (price > lastBar.high) lastBar.high = price;
            if (price < lastBar.low) lastBar.low = price;
            lastBar.close = price;
            lastBar.volume = (lastBar.volume || 0) + 1;
        } else if (bucketMs > lastBarMs) {
            const open = lastBar.close > 0 ? lastBar.close : price;
            bars.push({
                timestamp: new Date(bucketMs).toISOString(),
                open,
                high: Math.max(open, price),
                low: Math.min(open, price),
                close: price,
                volume: 1,
            });
            if (bars.length > MAX_CACHED_BARS) {
                bars.splice(0, bars.length - MAX_CACHED_BARS);
            }
        }
    }
}

async function getCtraderLib(): Promise<any> {
    return Function('return import("ctrader-ts")')();
}

async function ensureTokenTable(): Promise<void> {
    if (dbTableInitialized) return;
    await queryDb(`
        CREATE TABLE IF NOT EXISTS ctrader_tokens (
            id INTEGER PRIMARY KEY,
            access_token TEXT NOT NULL,
            refresh_token TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            last_refreshed_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    `);
    dbTableInitialized = true;
}

async function loadTokensFromDb(): Promise<{
    accessToken: string;
    refreshToken: string;
    expiresAtMs: number;
    lastRefreshedAt: string;
} | null> {
    try {
        await ensureTokenTable();
        const rows = await queryDb<{
            access_token: string;
            refresh_token: string;
            expires_at: string;
            last_refreshed_at: string;
        }>('SELECT access_token, refresh_token, expires_at, last_refreshed_at FROM ctrader_tokens WHERE id = 1');
        if (rows && rows.length > 0 && rows[0].access_token) {
            const parsedExpiry = Date.parse(rows[0].expires_at);
            return {
                accessToken: rows[0].access_token,
                refreshToken: rows[0].refresh_token || '',
                expiresAtMs: Number.isFinite(parsedExpiry) ? parsedExpiry : DEFAULT_SEED_EXPIRES_AT_MS,
                lastRefreshedAt: rows[0].last_refreshed_at || new Date().toISOString(),
            };
        }
    } catch (err: any) {
        logger.warn({ err: err?.message }, 'Could not load cTrader tokens from DB (will use env/fallback)');
    }
    return null;
}

async function saveTokensToDb(
    accessToken: string,
    refreshToken: string,
    expiresAtMs: number,
    refreshedAtIso = new Date().toISOString()
): Promise<void> {
    try {
        await ensureTokenTable();
        const expiresAtIso = new Date(expiresAtMs).toISOString();
        const nowIso = new Date().toISOString();
        const existing = await queryDb<{ id: number }>('SELECT id FROM ctrader_tokens WHERE id = 1');
        if (existing && existing.length > 0) {
            await queryDb(
                'UPDATE ctrader_tokens SET access_token = ?, refresh_token = ?, expires_at = ?, last_refreshed_at = ?, updated_at = ? WHERE id = 1',
                [accessToken, refreshToken, expiresAtIso, refreshedAtIso, nowIso]
            );
        } else {
            await queryDb(
                'INSERT INTO ctrader_tokens (id, access_token, refresh_token, expires_at, last_refreshed_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)',
                [accessToken, refreshToken, expiresAtIso, refreshedAtIso, nowIso]
            );
        }
    } catch (err: any) {
        logger.warn({ err: err?.message }, 'Could not persist cTrader tokens to DB');
    }
}

/**
 * Automatically exchange a refresh token for a fresh access token & refresh token.
 */
async function refreshCtraderToken(
    clientId: string,
    clientSecret: string,
    refreshToken: string
): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number; error?: string } | null> {
    try {
        const url = new URL('https://openapi.ctrader.com/apps/token');
        url.searchParams.set('grant_type', 'refresh_token');
        url.searchParams.set('refresh_token', refreshToken);
        url.searchParams.set('client_id', clientId);
        url.searchParams.set('client_secret', clientSecret);

        const res = await fetch(url.toString(), {
            headers: { Accept: 'application/json' },
        });
        if (!res.ok) {
            return { accessToken: '', error: `HTTP ${res.status} ${res.statusText}` };
        }

        const body = (await res.json()) as any;
        if (body.accessToken) {
            return {
                accessToken: body.accessToken,
                refreshToken: body.refreshToken || refreshToken,
                expiresIn: Number(body.expiresIn) || DEFAULT_TOKEN_LIFETIME_SEC,
            };
        }
        const errMsg = body.errorCode
            ? `${body.errorCode}: ${body.description || 'Token refresh rejected'}`
            : 'No accessToken returned by cTrader';
        return { accessToken: '', error: errMsg };
    } catch (err: any) {
        return { accessToken: '', error: err?.message || String(err) };
    }
}

/**
 * Sync refreshed tokens to process.env and local .env file if writable.
 */
function syncTokenToEnv(newAccessToken: string, newRefreshToken?: string) {
    process.env.CTRADER_ACCESS_TOKEN = newAccessToken;
    if (newRefreshToken) {
        process.env.CTRADER_REFRESH_TOKEN = newRefreshToken;
    }

    try {
        const envPath = path.resolve(__dirname, '../../.env');
        if (fs.existsSync(envPath)) {
            let content = fs.readFileSync(envPath, 'utf-8');
            content = content.replace(/^CTRADER_ACCESS_TOKEN=.*$/m, `CTRADER_ACCESS_TOKEN=${newAccessToken}`);
            if (newRefreshToken) {
                content = content.replace(/^CTRADER_REFRESH_TOKEN=.*$/m, `CTRADER_REFRESH_TOKEN=${newRefreshToken}`);
            }
            fs.writeFileSync(envPath, content, 'utf-8');
        }
    } catch {
        // Ignored in read-only container environments
    }
}

function getDaysRemaining(): number | null {
    if (!tokenExpiresAtMs) return null;
    const diffMs = tokenExpiresAtMs - Date.now();
    return Number((diffMs / (24 * 60 * 60 * 1000)).toFixed(1));
}

export function isSpotTimestampFresh(tsMs: number, nowMs = Date.now()): boolean {
    if (!tsMs || tsMs <= 0) return false;
    // During weekend/market closure, Friday's closing quote remains valid
    if (!isTradingSessionActive('forex', new Date(nowMs))) {
        return true;
    }
    return (nowMs - tsMs) <= SPOT_STALE_MS;
}

function getClientStateString(client: any): string {
    if (!client) return 'disconnected';
    if (typeof client.state === 'string') return client.state;
    if (client.state && typeof client.state.status === 'string') return client.state.status;
    return 'unknown';
}

export function isCtraderStreamStale(nowMs = Date.now()): boolean {
    if (!isConnected || !ctClient) return false;
    if (!isTradingSessionActive('forex', new Date(nowMs))) return false;

    const clientState = getClientStateString(ctClient);
    if (clientState === 'disconnected' || clientState === 'reconnecting') {
        return true;
    }

    // Give a freshly connected socket a short grace period to receive initial ticks
    if (lastConnectedAtMs > 0 && (nowMs - lastConnectedAtMs) < CONNECT_GRACE_MS) {
        return false;
    }

    if (!lastSpotTickAtMs || (nowMs - lastSpotTickAtMs) > SPOT_STALE_MS) {
        return true;
    }

    return false;
}

export function getCtraderStatus(): CtraderStatus {
    const nowMs = Date.now();
    const daysRemaining = getDaysRemaining();
    const streamStale = isCtraderStreamStale(nowMs);
    const clientState = getClientStateString(ctClient);
    const spotAgeSec = lastSpotTickAtMs > 0 ? Math.max(0, Math.round((nowMs - lastSpotTickAtMs) / 1000)) : null;

    return {
        connected: isConnected && ctClient !== null && !streamStale,
        environment: (process.env.CTRADER_ENVIRONMENT as 'demo' | 'live') || 'demo',
        accountId: process.env.CTRADER_ACCOUNT_ID || DEFAULT_ACCOUNT_ID,
        expiresAt: tokenExpiresAtMs ? new Date(tokenExpiresAtMs).toISOString() : null,
        daysRemaining,
        expiringSoon: daysRemaining !== null && daysRemaining <= PROACTIVE_RENEW_THRESHOLD_DAYS,
        expired: daysRemaining !== null && daysRemaining <= 0,
        lastRefreshedAt,
        lastConnectedAt,
        lastSpotTickAt: lastSpotTickAtMs > 0 ? new Date(lastSpotTickAtMs).toISOString() : null,
        spotAgeSec,
        streamStale,
        clientState,
        lastRefreshError,
        tokenSource,
        watchedSymbolsCount: Object.keys(DEFAULT_DIGITS).length,
    };
}

function triggerZombieReconnect(reason: string): void {
    const nowMs = Date.now();
    if (isReconnectingZombie || isStarting) return;
    if (nowMs - lastZombieReconnectAt < ZOMBIE_RECONNECT_COOLDOWN_MS) return;

    isReconnectingZombie = true;
    lastZombieReconnectAt = nowMs;
    logger.warn(
        { reason, spotAgeSec: lastSpotTickAtMs > 0 ? Math.round((nowMs - lastSpotTickAtMs) / 1000) : null, clientState: ctClient?.state },
        'cTrader zombie socket / stale stream detected — forcing clean disconnect & reconnect...'
    );

    (async () => {
        try {
            await stopCtraderProvider({ keepTimer: true });
            nextAllowedConnectAttempt = 0;
            await startCtraderProvider(true);
            if (!isConnected) {
                logger.warn({ reason }, 'cTrader zombie reconnect attempt did not immediately restore connection; watchdog will retry.');
            } else {
                logger.info({ reason }, '🟢 cTrader self-healed and restored live IC Markets spot stream!');
            }
        } catch (err: any) {
            logger.error({ reason, err: err?.message }, 'cTrader zombie reconnect threw error');
        } finally {
            isReconnectingZombie = false;
        }
    })();
}

function ensureWatchdogTimer(): void {
    if (watchdogTimer) return;
    watchdogTimer = setInterval(() => {
        try {
            const now = new Date();
            if (!isTradingSessionActive('forex', now)) return;

            if (isConnected && ctClient && isCtraderStreamStale(now.getTime())) {
                triggerZombieReconnect('watchdog_stale_spot_stream');
            } else if (!isConnected && !isStarting && !isReconnectingZombie && Date.now() >= nextAllowedConnectAttempt) {
                logger.info('cTrader watchdog detected disconnected provider during active Forex session — attempting reconnect...');
                startCtraderProvider().catch(() => {});
            }
        } catch (err: any) {
            logger.warn({ err: err?.message }, 'Unexpected error in cTrader liveness watchdog');
        }
    }, WATCHDOG_INTERVAL_MS);
    if (watchdogTimer.unref) {
        watchdogTimer.unref();
    }
}

function ensureRenewalTimer(): void {
    if (renewalTimer) return;
    renewalTimer = setInterval(async () => {
        try {
            const daysRemaining = getDaysRemaining();
            const needsProactiveRenew = daysRemaining !== null && daysRemaining <= PROACTIVE_RENEW_THRESHOLD_DAYS;
            if (needsProactiveRenew) {
                logger.info(
                    { daysRemaining },
                    'cTrader token approaching expiry — running proactive background renewal...'
                );
                const result = await forceRefreshCtraderToken();
                if (!result.success) {
                    logger.error({ err: result.error }, 'Proactive cTrader token renewal failed! Super Admin action required.');
                }
            }
        } catch (err: any) {
            logger.error({ err: err?.message }, 'Unexpected error in cTrader proactive renewal check');
        }
    }, RENEWAL_CHECK_INTERVAL_MS);
    if (renewalTimer.unref) {
        renewalTimer.unref();
    }
}

export function isCtraderConnected(): boolean {
    return isConnected && ctClient !== null && !isCtraderStreamStale();
}

export function resolveCtraderSymbol(instrument: string): string | null {
    return CTRADER_SYMBOL_MAP[instrument] || null;
}

export async function startCtraderProvider(force = false): Promise<void> {
    if (isConnected || isStarting) return;
    if (!force && Date.now() < nextAllowedConnectAttempt) return;

    const clientId = process.env.CTRADER_CLIENT_ID || DEFAULT_CLIENT_ID;
    const clientSecret = process.env.CTRADER_CLIENT_SECRET || DEFAULT_CLIENT_SECRET;
    const accountIdStr = process.env.CTRADER_ACCOUNT_ID || DEFAULT_ACCOUNT_ID;
    const environment = (process.env.CTRADER_ENVIRONMENT as 'demo' | 'live') || 'demo';

    // Load persisted tokens from DB first so Render restarts never revert to stale env tokens
    const dbTokens = await loadTokensFromDb();
    let accessToken = '';
    let refreshToken = '';

    if (dbTokens?.accessToken) {
        accessToken = dbTokens.accessToken;
        refreshToken = dbTokens.refreshToken || process.env.CTRADER_REFRESH_TOKEN || DEFAULT_REFRESH_TOKEN;
        tokenExpiresAtMs = dbTokens.expiresAtMs;
        lastRefreshedAt = dbTokens.lastRefreshedAt;
        tokenSource = 'database';
    } else if (process.env.CTRADER_ACCESS_TOKEN) {
        accessToken = process.env.CTRADER_ACCESS_TOKEN;
        refreshToken = process.env.CTRADER_REFRESH_TOKEN || DEFAULT_REFRESH_TOKEN;
        tokenExpiresAtMs = DEFAULT_SEED_EXPIRES_AT_MS;
        tokenSource = 'env';
    } else {
        accessToken = DEFAULT_ACCESS_TOKEN;
        refreshToken = DEFAULT_REFRESH_TOKEN;
        tokenExpiresAtMs = DEFAULT_SEED_EXPIRES_AT_MS;
        tokenSource = 'fallback';
    }

    if (!clientId || !clientSecret || !accessToken || !accountIdStr) {
        logger.warn('cTrader credentials not fully configured in environment. cTrader provider inactive.');
        return;
    }

    ensureWatchdogTimer();
    isStarting = true;
    try {
        logger.info({ environment, accountId: accountIdStr, tokenSource }, 'Connecting to cTrader Open API...');
        const { connect } = await getCtraderLib();

        let ct: any = null;
        try {
            ct = await connect({
                clientId,
                clientSecret,
                accessToken,
                accountId: Number(accountIdStr),
                environment,
            });
        } catch (initialErr: any) {
            const isAuthIssue = initialErr?.message?.includes('CH_ACCESS_TOKEN_INVALID') ||
                                initialErr?.message?.includes('OA_AUTH_TOKEN_EXPIRED') ||
                                initialErr?.message?.includes('OAUTH_TOKEN_INVALIDATED');

            if (isAuthIssue) {
                let recovered = false;
                if (refreshToken) {
                    logger.info('cTrader access token expired. Attempting automatic refresh via refresh token...');
                    const refreshed = await refreshCtraderToken(clientId, clientSecret, refreshToken);
                    if (refreshed?.accessToken) {
                        logger.info('🟢 Successfully refreshed cTrader tokens! Re-authenticating...');
                        accessToken = refreshed.accessToken;
                        refreshToken = refreshed.refreshToken || refreshToken;
                        const newExpiryMs = Date.now() + (refreshed.expiresIn || DEFAULT_TOKEN_LIFETIME_SEC) * 1000;
                        const nowIso = new Date().toISOString();
                        tokenExpiresAtMs = newExpiryMs;
                        lastRefreshedAt = nowIso;
                        lastRefreshError = null;
                        tokenSource = 'database';
                        syncTokenToEnv(accessToken, refreshToken);
                        await saveTokensToDb(accessToken, refreshToken, newExpiryMs, nowIso);

                        ct = await connect({
                            clientId,
                            clientSecret,
                            accessToken,
                            accountId: Number(accountIdStr),
                            environment,
                        });
                        recovered = true;
                    } else if (refreshed?.error) {
                        lastRefreshError = refreshed.error;
                    }
                }

                if (!recovered && accessToken !== DEFAULT_ACCESS_TOKEN) {
                    logger.info('Configured cTrader token rejected; falling back to latest configured seed token...');
                    accessToken = DEFAULT_ACCESS_TOKEN;
                    refreshToken = DEFAULT_REFRESH_TOKEN;
                    const nowIso = new Date().toISOString();
                    tokenExpiresAtMs = DEFAULT_SEED_EXPIRES_AT_MS;
                    lastRefreshedAt = nowIso;
                    lastRefreshError = null;
                    tokenSource = 'database';
                    syncTokenToEnv(accessToken, refreshToken);
                    await saveTokensToDb(accessToken, refreshToken, DEFAULT_SEED_EXPIRES_AT_MS, nowIso);

                    ct = await connect({
                        clientId,
                        clientSecret,
                        accessToken,
                        accountId: Number(accountIdStr),
                        environment,
                    });
                    recovered = true;
                }

                if (!recovered) {
                    throw initialErr;
                }
            } else {
                throw initialErr;
            }
        }

        // Persist working token to DB on first seed so future Render restarts always use DB state
        if (!dbTokens) {
            const nowIso = new Date().toISOString();
            lastRefreshedAt = lastRefreshedAt || nowIso;
            await saveTokensToDb(accessToken, refreshToken, tokenExpiresAtMs || DEFAULT_SEED_EXPIRES_AT_MS, lastRefreshedAt);
            tokenSource = 'database';
        }

        currentAccessToken = accessToken;
        currentRefreshToken = refreshToken;
        ctClient = ct;
        isConnected = true;
        isStarting = false;
        nextAllowedConnectAttempt = 0;
        lastConnectedAtMs = Date.now();
        lastConnectedAt = new Date(lastConnectedAtMs).toISOString();
        consecutiveCandleErrors = 0;
        lastRefreshError = null;
        ensureRenewalTimer();
        ensureWatchdogTimer();
        logger.info({ daysRemaining: getDaysRemaining() }, '🟢 Successfully connected and authorized with cTrader Open API (IC Markets)!');

        // Auto-discover available IC Markets CFD proxy symbols for futures basis synthesis
        const watchSymbolNames = [...Object.keys(DEFAULT_DIGITS)];
        if (getFuturesSynthMode() !== 'off') {
            try {
                const listRes: any = await ct.getSymbols();
                const availSymbols: Array<{ symbolName?: string; enabled?: boolean }> = Array.isArray(listRes)
                    ? listRes
                    : (Array.isArray(listRes?.symbols) ? listRes.symbols : []);
                const availByUpper = new Map<string, string>();
                for (const s of availSymbols) {
                    if (s?.symbolName && s.enabled !== false) {
                        availByUpper.set(s.symbolName.toUpperCase(), s.symbolName);
                    }
                }
                const unmatched: string[] = [];
                for (const [futInst, spec] of Object.entries(FUTURES_PROXY_SPECS)) {
                    let found = false;
                    for (const candidate of spec.cfdCandidates) {
                        const matched = availByUpper.get(candidate.toUpperCase());
                        if (matched) {
                            resolvedFuturesProxyMap.set(futInst, matched);
                            if (!symbolDigits.has(matched)) {
                                symbolDigits.set(matched, spec.digits);
                            }
                            if (!watchSymbolNames.includes(matched)) {
                                watchSymbolNames.push(matched);
                            }
                            found = true;
                            break;
                        }
                    }
                    if (!found) unmatched.push(futInst);
                }
                const nearby = unmatched.length > 0
                    ? Array.from(availByUpper.values()).filter((n) =>
                        /(US500|SPX|USTEC|NAS|US100|US30|DJ30|US2000|RUT|XTI|WTI|OIL|XAU|XAG)/i.test(n)
                    ).slice(0, 30)
                    : [];
                logger.info(
                    {
                        totalAccountSymbols: availSymbols.length,
                        proxies: Object.fromEntries(resolvedFuturesProxyMap.entries()),
                        unmatched,
                        ...(nearby.length > 0 ? { nearbyCandidates: nearby } : {}),
                    },
                    'Discovered IC Markets CFD proxy symbols for futures basis synthesis'
                );
            } catch (symErr: any) {
                logger.warn({ err: symErr?.message }, 'Could not auto-discover futures CFD proxy symbols on cTrader');
            }
        }

        try {
            for (const sym of watchSymbolNames) {
                const info = await ct.getSymbolInfo(sym).catch(() => null);
                if (info && info.digits) {
                    symbolDigits.set(sym, info.digits);
                }
            }
        } catch (err: any) {
            logger.warn({ err: err.message }, 'Failed to query dynamic symbol info, using default digits.');
        }

        // Seed initial prices from latest M1 trendbar (paced to avoid tripping cTrader rate limits)
        if (Date.now() >= trendbarRateLimitedUntilMs) {
            watchSymbolNames.forEach((sym, idx) => {
                setTimeout(() => {
                    if (!isConnected || ctClient !== ct || Date.now() < trendbarRateLimitedUntilMs) return;
                    const existing = spotCache.get(sym);
                    if (existing && existing.price > 0) return;
                    ct.getTrendbars(sym, { period: 1, count: 1 }).then((res: any) => {
                        if (res?.trendbars?.length > 0) {
                            const b = res.trendbars[0];
                            const digits = symbolDigits.get(sym) ?? 5;
                            const close = Number(((b.low + (b.deltaClose || 0)) / 100000).toFixed(digits));
                            const defaultSpread = sym.includes('JPY') ? 0.012 : (sym.includes('XAU') ? 0.15 : 0.00010);
                            const current = spotCache.get(sym);
                            if (!current || current.price === 0) {
                                spotCache.set(sym, {
                                    symbol: sym,
                                    bid: Number((close - defaultSpread / 2).toFixed(digits)),
                                    ask: Number((close + defaultSpread / 2).toFixed(digits)),
                                    price: close,
                                    spread: defaultSpread,
                                    timestamp: Date.now(),
                                });
                            }
                        }
                    }).catch((seedErr: any) => {
                        const msg = seedErr?.message || String(seedErr);
                        if (isTrendbarRateLimitError(msg)) {
                            trendbarRateLimitHits = Math.min(trendbarRateLimitHits + 1, 5);
                            const backoffMs = Math.min(
                                TRENDBAR_RATE_LIMIT_BASE_MS * Math.pow(2, trendbarRateLimitHits - 1),
                                TRENDBAR_RATE_LIMIT_MAX_MS
                            );
                            trendbarRateLimitedUntilMs = Date.now() + backoffMs;
                            logger.warn({ sym, backoffSec: Math.round(backoffMs / 1000) }, 'cTrader trendbar seed hit rate limit — pausing trendbar RPCs.');
                        }
                    });
                }, idx * TRENDBAR_MIN_SPACING_MS);
            });
        }

        // Subscribe to live spot prices over persistent WebSocket
        try {
            spotUnsubscribe = await ct.watchSpots(watchSymbolNames, (price: any) => {
                const sym = price.symbol;
                const existing = spotCache.get(sym) || {
                    symbol: sym,
                    bid: 0,
                    ask: 0,
                    price: 0,
                    spread: 0,
                    timestamp: 0,
                };

                if (price.bidDecimal !== undefined && price.bidDecimal > 0) {
                    existing.bid = price.bidDecimal;
                }
                if (price.askDecimal !== undefined && price.askDecimal > 0) {
                    existing.ask = price.askDecimal;
                }

                if (existing.bid > 0 && existing.ask > 0) {
                    existing.price = Number(((existing.bid + existing.ask) / 2).toFixed(5));
                    existing.spread = Number(Math.abs(existing.ask - existing.bid).toFixed(5));
                } else if (existing.bid > 0) {
                    existing.price = existing.bid;
                } else if (existing.ask > 0) {
                    existing.price = existing.ask;
                }

                const nowMs = Date.now();
                existing.timestamp = nowMs;
                lastSpotTickAtMs = nowMs;
                spotCache.set(sym, existing);

                // Keep cached OHLC bars (especially 1m) live from WebSocket ticks with zero RPC polling
                const barPrice = existing.bid > 0 ? existing.bid : existing.price;
                if (barPrice > 0) {
                    updateCachedBarsFromSpotTick(sym, barPrice, nowMs);
                }
            });
            logger.info({ watchedSymbols: watchSymbolNames.length }, '📡 Subscribed to real-time spot stream from IC Markets.');

            // Auto-warm all discovered futures basis offsets gently so restarts come up synthesized immediately
            if (resolvedFuturesProxyMap.size > 0 && getFuturesSynthMode() !== 'off') {
                const discoveredFutures = Array.from(resolvedFuturesProxyMap.keys());
                const firstWarm = setTimeout(async () => {
                    if (!isConnected || ctClient !== ct) return;
                    try {
                        const { warmFuturesBasisOffsets } = await import('./yahoo-provider');
                        const res = await warmFuturesBasisOffsets(discoveredFutures);
                        if (res.pending.length > 0 && isConnected && ctClient === ct) {
                            const retryWaitMs = Math.max(20_000, Math.min(110_000, (trendbarRateLimitedUntilMs - Date.now()) + 3_000));
                            const retryTimer = setTimeout(() => {
                                if (!isConnected || ctClient !== ct) return;
                                warmFuturesBasisOffsets(res.pending).catch(() => {});
                            }, retryWaitMs);
                            if (retryTimer.unref) retryTimer.unref();
                        }
                    } catch (warmErr: any) {
                        logger.debug({ err: warmErr?.message }, 'Startup futures basis auto-warm skipped');
                    }
                }, 4_000);
                if (firstWarm.unref) firstWarm.unref();
            }
        } catch (subErr: any) {
            logger.error({ err: subErr.message }, 'Failed to subscribe to cTrader spot stream.');
        }

        // Attach disconnect & transport lifecycle handlers
        ct.onClientDisconnect((e: any) => {
            logger.warn({ reason: e?.reason }, 'cTrader server sent CLIENT_DISCONNECT_EVENT — triggering clean reconnect.');
            isConnected = false;
            triggerZombieReconnect('client_disconnect_event');
        });

        if (typeof ct.onAccountDisconnect === 'function') {
            ct.onAccountDisconnect((e: any) => {
                logger.warn({ reason: e?.reason }, 'cTrader account disconnected by server — triggering clean reconnect.');
                isConnected = false;
                triggerZombieReconnect('account_disconnect_event');
            });
        }

        if (ct.connection && typeof ct.connection.on === 'function') {
            ct.connection.on('error', (connErr: any) => {
                const msg = connErr?.message || String(connErr);
                logger.warn({ err: msg, state: ct.state }, 'cTrader transport/reconnect error emitted.');
                if (ctClient === ct && isTradingSessionActive('forex')) {
                    triggerZombieReconnect(`connection_error:${msg.slice(0, 60)}`);
                }
            });
            ct.connection.on('stateChange', (st: any) => {
                if (ctClient !== ct) return;
                if (st?.status === 'ready') {
                    consecutiveCandleErrors = 0;
                    lastConnectedAtMs = Date.now();
                    logger.info('cTrader transport restored to ready state.');
                } else if (st?.status === 'disconnected') {
                    logger.warn('cTrader transport state changed to disconnected.');
                }
            });
        }

        ct.onTokenInvalidated(() => {
            logger.warn('cTrader access token invalidated or expired — triggering immediate auto-refresh.');
            isConnected = false;
            nextAllowedConnectAttempt = 0; // Allow immediate re-connect / auto-refresh attempt
            forceRefreshCtraderToken().catch(() => {});
        });
    } catch (err: any) {
        isStarting = false;
        isConnected = false;

        const isAuthIssue = err?.message?.includes('CH_ACCESS_TOKEN_INVALID') ||
                            err?.message?.includes('OA_AUTH_TOKEN_EXPIRED') ||
                            err?.message?.includes('OAUTH_TOKEN_INVALIDATED') ||
                            err?.message?.includes('CH_CLIENT_AUTH_FAILURE');

        if (isAuthIssue) {
            lastRefreshError = err?.message || 'cTrader authentication failed (token expired or invalid)';
            nextAllowedConnectAttempt = Date.now() + AUTH_FAILURE_COOLDOWN_MS;
            logger.error(
                { err: err.message, nextRetryInMinutes: AUTH_FAILURE_COOLDOWN_MS / 60000 },
                'cTrader authentication failed (token expired or invalid). Run `npm run ctrader:auth` or update tokens in Super Admin. Cooldown active (clean fallback to Twelve Data / Yahoo).'
            );
        } else {
            lastRefreshError = err?.message || 'Failed to initialize cTrader Open API connection';
            nextAllowedConnectAttempt = Date.now() + NETWORK_FAILURE_COOLDOWN_MS;
            logger.error({ err: err.message }, 'Failed to initialize cTrader Open API connection. Retrying in 30s.');
        }
    }
}

export async function stopCtraderProvider(options?: { keepTimer?: boolean }): Promise<void> {
    if (!options?.keepTimer && renewalTimer) {
        clearInterval(renewalTimer);
        renewalTimer = null;
    }
    if (!options?.keepTimer && watchdogTimer) {
        clearInterval(watchdogTimer);
        watchdogTimer = null;
    }
    const prevClient = ctClient;
    ctClient = null;
    isConnected = false;
    isStarting = false;
    lastSpotTickAtMs = 0;
    consecutiveCandleErrors = 0;
    spotCache.clear();

    if (spotUnsubscribe) {
        const unsub = spotUnsubscribe;
        spotUnsubscribe = null;
        try {
            await Promise.race([
                unsub(),
                new Promise<void>((resolve) => setTimeout(resolve, 2000)),
            ]);
        } catch {
            // ignore on already-dead socket
        }
    }
    if (prevClient && typeof prevClient.disconnect === 'function') {
        try {
            prevClient.disconnect();
        } catch {
            // ignore
        }
    }
    logger.info('cTrader provider stopped.');
}

/**
 * Force an immediate OAuth refresh using the stored refresh token, persist the
 * new token pair to DB + env, and reconnect live without requiring a redeploy.
 */
export async function forceRefreshCtraderToken(): Promise<{
    success: boolean;
    status: CtraderStatus;
    error?: string;
}> {
    const clientId = process.env.CTRADER_CLIENT_ID || DEFAULT_CLIENT_ID;
    const clientSecret = process.env.CTRADER_CLIENT_SECRET || DEFAULT_CLIENT_SECRET;

    let refreshToken = currentRefreshToken;
    if (!refreshToken) {
        const dbTokens = await loadTokensFromDb();
        refreshToken = dbTokens?.refreshToken || process.env.CTRADER_REFRESH_TOKEN || DEFAULT_REFRESH_TOKEN;
    }

    if (!refreshToken) {
        const error = 'No refresh token available. Please paste a new token pair from cTrader Open API.';
        lastRefreshError = error;
        return { success: false, status: getCtraderStatus(), error };
    }

    const refreshed = await refreshCtraderToken(clientId, clientSecret, refreshToken);
    if (!refreshed?.accessToken) {
        const error = refreshed?.error || 'cTrader rejected the refresh token. Paste a fresh token pair in Super Admin.';
        lastRefreshError = error;
        logger.error({ err: error }, 'Manual/proactive cTrader token refresh failed');
        return { success: false, status: getCtraderStatus(), error };
    }

    const newAccessToken = refreshed.accessToken;
    const newRefreshToken = refreshed.refreshToken || refreshToken;
    const newExpiryMs = Date.now() + (refreshed.expiresIn || DEFAULT_TOKEN_LIFETIME_SEC) * 1000;
    const nowIso = new Date().toISOString();

    currentAccessToken = newAccessToken;
    currentRefreshToken = newRefreshToken;
    tokenExpiresAtMs = newExpiryMs;
    lastRefreshedAt = nowIso;
    lastRefreshError = null;
    tokenSource = 'database';

    syncTokenToEnv(newAccessToken, newRefreshToken);
    await saveTokensToDb(newAccessToken, newRefreshToken, newExpiryMs, nowIso);

    // Reconnect cleanly with the new access token
    await stopCtraderProvider({ keepTimer: true });
    nextAllowedConnectAttempt = 0;
    await startCtraderProvider(true);

    const status = getCtraderStatus();
    if (!status.connected) {
        return {
            success: false,
            status,
            error: status.lastRefreshError || 'Refreshed token saved, but reconnect did not complete.',
        };
    }

    logger.info({ expiresAt: status.expiresAt, daysRemaining: status.daysRemaining }, '🟢 cTrader token refreshed and reconnected live!');
    return { success: true, status };
}

/**
 * Super Admin zero-deploy override: save a freshly generated Access + Refresh
 * token pair to the database and reconnect live immediately.
 */
export async function updateCtraderTokensAndReconnect(
    accessTokenInput: string,
    refreshTokenInput: string,
    expiresInSeconds = DEFAULT_TOKEN_LIFETIME_SEC
): Promise<{
    success: boolean;
    status: CtraderStatus;
    error?: string;
}> {
    const newAccessToken = (accessTokenInput || '').trim();
    const newRefreshToken = (refreshTokenInput || '').trim();

    if (!newAccessToken || newAccessToken.length < 10) {
        return { success: false, status: getCtraderStatus(), error: 'Valid Access Token is required.' };
    }

    const lifetimeSec = Number.isFinite(expiresInSeconds) && expiresInSeconds > 0
        ? expiresInSeconds
        : DEFAULT_TOKEN_LIFETIME_SEC;
    const newExpiryMs = Date.now() + lifetimeSec * 1000;
    const nowIso = new Date().toISOString();

    currentAccessToken = newAccessToken;
    currentRefreshToken = newRefreshToken || currentRefreshToken;
    tokenExpiresAtMs = newExpiryMs;
    lastRefreshedAt = nowIso;
    lastRefreshError = null;
    tokenSource = 'database';

    syncTokenToEnv(newAccessToken, currentRefreshToken);
    await saveTokensToDb(newAccessToken, currentRefreshToken, newExpiryMs, nowIso);

    await stopCtraderProvider({ keepTimer: true });
    nextAllowedConnectAttempt = 0;
    await startCtraderProvider(true);

    const status = getCtraderStatus();
    if (!status.connected) {
        return {
            success: false,
            status,
            error: status.lastRefreshError || 'Saved tokens, but cTrader rejected authentication. Double-check the Access Token.',
        };
    }

    logger.info({ expiresAt: status.expiresAt, daysRemaining: status.daysRemaining }, '🟢 Super Admin updated cTrader tokens and reconnected live!');
    return { success: true, status };
}

export function getCtraderLivePrice(instrument: string): number {
    const sym = resolveCtraderSymbol(instrument);
    if (!sym) return 0;

    const cached = spotCache.get(sym);
    if (cached && cached.price > 0) {
        if (!isSpotTimestampFresh(cached.timestamp)) {
            if (isConnected) {
                triggerZombieReconnect(`stale_spot_price:${sym}`);
            }
            return 0;
        }
        return cached.price;
    }
    return 0;
}

export function getCtraderQuoteDetails(instrument: string): { price: number; bid: number; ask: number; spread: number; timestamp: string } | null {
    const sym = resolveCtraderSymbol(instrument);
    if (!sym) return null;

    const cached = spotCache.get(sym);
    if (cached && cached.price > 0) {
        if (!isSpotTimestampFresh(cached.timestamp)) {
            if (isConnected) {
                triggerZombieReconnect(`stale_spot_quote:${sym}`);
            }
            return null;
        }
        const digits = symbolDigits.get(sym) ?? 5;
        let bid = cached.bid || cached.price;
        let ask = cached.ask || cached.price;
        let spread = cached.spread;

        if (ask <= bid || spread <= 0) {
            const defaultSpread = sym.includes('JPY') ? 0.012 : (sym.includes('XAU') ? 0.15 : 0.00010);
            spread = defaultSpread;
            bid = Number((cached.price - defaultSpread / 2).toFixed(digits));
            ask = Number((cached.price + defaultSpread / 2).toFixed(digits));
        }

        return {
            price: cached.price,
            bid,
            ask,
            spread: Number((ask - bid).toFixed(digits)),
            timestamp: new Date(cached.timestamp).toISOString(),
        };
    }
    return null;
}

export async function getCtraderCandles(
    instrument: string,
    timeframe: '1m' | '5m' | '15m' | '1h' | '4h' | '1d',
    count: number
): Promise<Candle[]> {
    const sym = resolveCtraderSymbol(instrument);
    if (!sym) return [];

    if (!isConnected || !ctClient) {
        if (!isStarting && Date.now() >= nextAllowedConnectAttempt) {
            startCtraderProvider().catch(() => {});
        }
        return [];
    }

    if (isCtraderStreamStale()) {
        triggerZombieReconnect(`stale_before_candles:${sym}`);
        return [];
    }

    const period = TIMEFRAME_PERIOD_MAP[timeframe];
    if (period === undefined) return [];

    const cacheKey = `${sym}_${timeframe}`;
    const cached = candleCache.get(cacheKey);
    const cacheAge = cached ? Date.now() - cached.timestamp : Infinity;
    const hasEnoughCached = Boolean(cached && cached.data.length >= count);
    const ttlMs = CANDLE_CACHE_TTL_BY_TF_MS[timeframe] ?? 2 * 60 * 1000;

    // Serve immediately while fresh — or while live WebSocket ticks keep 1m bars updated
    if (hasEnoughCached && cacheAge < ttlMs) {
        return cached!.data.slice(-count);
    }

    // If cTrader temporarily rate-limited trendbars, serve warm tick-updated cache without hammering RPC
    if (Date.now() < trendbarRateLimitedUntilMs) {
        return cached ? cached.data.slice(-count) : [];
    }

    const startFetch = () => {
        if (inFlightCandles.has(cacheKey)) {
            return inFlightCandles.get(cacheKey)!;
        }
        const fetchPromise = (async () => {
            let timeoutId: NodeJS.Timeout | undefined;
            try {
                // Light dispatch spacing across symbols so burst scans never trip cTrader rate limits
                const now = Date.now();
                const waitMs = Math.max(0, lastTrendbarDispatchMs + TRENDBAR_MIN_SPACING_MS - now);
                lastTrendbarDispatchMs = now + waitMs;
                if (waitMs > 0) {
                    await new Promise((r) => setTimeout(r, waitMs));
                }
                if (Date.now() < trendbarRateLimitedUntilMs) {
                    return cached ? cached.data : [];
                }

                const digits = symbolDigits.get(sym) ?? 5;
                // cTrader Open API standardizes all trendbars to 1e5 (100,000)
                const factor = 100000;

                // Always fetch at least 320 bars so scanner/lifecycle calls warm the chart cache for free
                const fetchCount = Math.max(count + 5, 320);
                const activeClient = ctClient;
                if (!activeClient) return [];

                const res: any = await Promise.race([
                    activeClient.getTrendbars(sym, {
                        period,
                        count: fetchCount,
                    }),
                    new Promise<never>((_, reject) => {
                        timeoutId = setTimeout(
                            () => reject(new Error(`cTrader getTrendbars timed out after ${TRENDBAR_TIMEOUT_MS}ms`)),
                            TRENDBAR_TIMEOUT_MS
                        );
                    }),
                ]);

                if (!res || !res.trendbars || res.trendbars.length === 0) {
                    return cached ? cached.data : [];
                }

                consecutiveCandleErrors = 0;
                trendbarRateLimitHits = 0;
                trendbarRateLimitedUntilMs = 0;

                const candles: Candle[] = res.trendbars.map((b: any) => {
                    const low = Number((b.low / factor).toFixed(digits));
                    const open = Number(((b.low + (b.deltaOpen || 0)) / factor).toFixed(digits));
                    const high = Number(((b.low + (b.deltaHigh || 0)) / factor).toFixed(digits));
                    const close = Number(((b.low + (b.deltaClose || 0)) / factor).toFixed(digits));
                    const timestamp = new Date(b.utcTimestampInMinutes * 60 * 1000).toISOString();
                    return {
                        timestamp,
                        open,
                        high,
                        low,
                        close,
                        volume: b.volume || 0,
                    };
                });

                // Sort ascending by time
                candles.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

    if (cacheKey) {
        if (candleCache.size >= CANDLE_CACHE_MAX_ENTRIES) {
            const oldestKey = candleCache.keys().next().value;
            if (oldestKey) candleCache.delete(oldestKey);
        }
        candleCache.set(cacheKey, { data: candles, timestamp: Date.now() });
    }

                // Re-apply latest live spot tick so the newest bar never steps backward behind the WebSocket stream
                const liveSpot = spotCache.get(sym);
                if (liveSpot && (liveSpot.bid > 0 || liveSpot.price > 0) && isSpotTimestampFresh(liveSpot.timestamp)) {
                    updateCachedBarsFromSpotTick(sym, liveSpot.bid > 0 ? liveSpot.bid : liveSpot.price, liveSpot.timestamp);
                }

                return candles;
            } catch (err: any) {
                const errMsg = err?.message || String(err);

                // Never reconnect/tear down the healthy WebSocket on a rate-limit error — back off instead!
                if (isTrendbarRateLimitError(errMsg)) {
                    trendbarRateLimitHits = Math.min(trendbarRateLimitHits + 1, 5);
                    const backoffMs = Math.min(
                        TRENDBAR_RATE_LIMIT_BASE_MS * Math.pow(2, trendbarRateLimitHits - 1),
                        TRENDBAR_RATE_LIMIT_MAX_MS
                    );
                    trendbarRateLimitedUntilMs = Date.now() + backoffMs;
                    logger.warn(
                        { instrument, sym, timeframe, backoffSec: Math.round(backoffMs / 1000), hits: trendbarRateLimitHits },
                        'cTrader trendbar RPC rate-limited — pausing trendbar polling & serving live WebSocket-updated cache'
                    );
                    return cached ? cached.data : [];
                }

                consecutiveCandleErrors += 1;
                logger.warn({ instrument, sym, timeframe, consecutiveCandleErrors, err: errMsg }, 'Failed to fetch trendbars from cTrader');
                const isFatalSocketErr =
                    consecutiveCandleErrors >= 2 ||
                    errMsg.includes('timed out') ||
                    errMsg.includes('NotConnected') ||
                    errMsg.includes('Connection closed') ||
                    errMsg.includes('CH_ACCESS_TOKEN_INVALID') ||
                    errMsg.includes('OA_AUTH_TOKEN_EXPIRED') ||
                    errMsg.includes('CH_CTID_TRADER_ACCOUNT_NOT_FOUND');
                if (isFatalSocketErr && isTradingSessionActive('forex')) {
                    triggerZombieReconnect(`trendbar_failure:${errMsg.slice(0, 60)}`);
                }
                if (cached && cached.data.length > 0 && Date.now() - cached.timestamp < CANDLE_CACHE_STALE_MS) {
                    return cached.data;
                }
                return [];
            } finally {
                if (timeoutId) clearTimeout(timeoutId);
                inFlightCandles.delete(cacheKey);
            }
        })();

        inFlightCandles.set(cacheKey, fetchPromise);
        return fetchPromise;
    };

    // Stale-While-Revalidate: return warm tick-updated candles instantly (<1ms) and refresh silently in background
    if (hasEnoughCached && cacheAge < CANDLE_CACHE_STALE_MS) {
        startFetch().catch(() => {});
        return cached!.data.slice(-count);
    }

    const result = await startFetch();
    return result.slice(-count);
}

/**
 * Returns the resolved IC Markets cTrader CFD proxy symbol names discovered at connect time
 * (e.g. `{ ES: 'US500', NQ: 'USTEC', GC: 'XAUUSD', ... }`).
 */
export function getResolvedFuturesProxySymbols(): Record<string, string> {
    return Object.fromEntries(resolvedFuturesProxyMap.entries());
}

/**
 * Instant live spot quote for a futures instrument's IC Markets CFD proxy (unshifted).
 */
export function getCtraderFuturesProxyQuote(instrument: string): { price: number; bid: number; ask: number; spread: number; timestamp: string } | null {
    const sym = resolvedFuturesProxyMap.get(instrument.toUpperCase());
    if (!sym || !isConnected || !ctClient) return null;

    const cached = spotCache.get(sym);
    if (!cached || !(cached.price > 0)) return null;
    if (isTradingSessionActive('futures') && (Date.now() - cached.timestamp) > SPOT_STALE_MS) {
        return null;
    }

    const digits = symbolDigits.get(sym) ?? 2;
    const bid = cached.bid > 0 ? Number(cached.bid.toFixed(digits)) : Number(cached.price.toFixed(digits));
    const ask = cached.ask > 0 ? Number(cached.ask.toFixed(digits)) : Number(cached.price.toFixed(digits));
    return {
        price: Number(((bid + ask) / 2).toFixed(digits)),
        bid,
        ask,
        spread: Number(Math.abs(ask - bid).toFixed(digits)),
        timestamp: new Date(cached.timestamp).toISOString(),
    };
}

/**
 * Returns historical/live OHLC bars for a futures instrument's IC Markets CFD proxy (unshifted).
 * Uses the exact same WebSocket-updated cache & rate-limit backoff as forex candles.
 */
export async function getCtraderFuturesProxyCandles(
    instrument: string,
    timeframe: '1m' | '5m' | '15m' | '1h' | '4h' | '1d',
    count: number
): Promise<Candle[]> {
    const sym = resolvedFuturesProxyMap.get(instrument.toUpperCase());
    if (!sym) return [];
    if (!CTRADER_SYMBOL_MAP[sym]) {
        CTRADER_SYMBOL_MAP[sym] = sym;
    }
    return getCtraderCandles(sym, timeframe, count);
}

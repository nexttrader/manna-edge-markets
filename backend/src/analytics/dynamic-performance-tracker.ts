import { queryDb } from '../db/database';
import { computeBlendedRealizedR } from './r-accounting';

export type PerformanceBadgeState = 'strong' | 'normal' | 'underperforming' | 'recovering';

export interface RollingPerformanceStatus {
  key: string;
  scope: 'asset_style' | 'session';
  instrument?: string;
  tradingStyle?: 'SCALP' | 'INTRADAY' | 'SWING';
  session?: string;
  state: PerformanceBadgeState;
  badgeText: string | null;
  plainExplanation: string;
  lookbackTrades: number;
  lookbackWinRatePct: number;
  lookbackAvgR: number;
  lookbackTotalR: number;
  recentTrades: number;
  recentWinRatePct: number;
  recentAvgR: number;
  recentTotalR: number;
  minTradesRequired: number;
  updatedAt: string;
}

export interface DynamicPerformanceSnapshot {
  updatedAt: string;
  byAssetStyle: Record<string, RollingPerformanceStatus>;
  bySession: Record<string, RollingPerformanceStatus>;
}

/**
 * Industry-standard hybrid lookback windows (trade count + rolling calendar window)
 * with hysteresis so badges never flicker on a single lucky or unlucky trade.
 */
export const STYLE_TRACKER_RULES: Record<
  'SCALP' | 'INTRADAY' | 'SWING',
  {
    maxTrades: number;
    windowDays: number;
    minTrades: number;
    recoveryTrades: number;
    underperformThresholdR: number;
    recoveryThresholdR: number;
    strongThresholdR: number;
    label: string;
  }
> = {
  SCALP: {
    maxTrades: 20,
    windowDays: 14,
    minTrades: 12,
    recoveryTrades: 5,
    underperformThresholdR: -0.15,
    recoveryThresholdR: 0.15,
    strongThresholdR: 0.25,
    label: 'last 20 trades (14 days)'
  },
  INTRADAY: {
    maxTrades: 20,
    windowDays: 28,
    minTrades: 10,
    recoveryTrades: 5,
    underperformThresholdR: -0.15,
    recoveryThresholdR: 0.15,
    strongThresholdR: 0.25,
    label: 'last 20 trades (20 trading days)'
  },
  SWING: {
    maxTrades: 15,
    windowDays: 45,
    minTrades: 8,
    recoveryTrades: 4,
    underperformThresholdR: -0.15,
    recoveryThresholdR: 0.15,
    strongThresholdR: 0.25,
    label: 'last 15 trades (30–45 days)'
  }
};

export const SESSION_TRACKER_RULE = {
  windowDays: 28, // ~20 trading days
  minTrades: 15,
  recoveryDays: 5,
  underperformThresholdR: -0.10,
  recoveryThresholdR: 0.10,
  strongThresholdR: 0.20,
  label: 'last 20 trading days'
};

interface ResolvedTradeLite {
  instrument: string;
  tradingStyle: 'SCALP' | 'INTRADAY' | 'SWING';
  session: string;
  realizedR: number;
  closedAtMs: number;
}

const CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes
let cachedSnapshot: DynamicPerformanceSnapshot = {
  updatedAt: new Date(0).toISOString(),
  byAssetStyle: {},
  bySession: {}
};
let lastFetchMs = 0;
let inflightRefresh: Promise<DynamicPerformanceSnapshot> | null = null;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function normalizeSession(kz?: string | null): string {
  const s = String(kz || '').toLowerCase().trim();
  if (s.includes('ny_pm') || s.includes('pm')) return 'ny_pm';
  if (s.includes('ny_am') || s.includes('am') || s.includes('new_york')) return 'ny_am';
  if (s.includes('london') || s.includes('lon')) return 'london';
  if (s.includes('asia') || s.includes('tokyo') || s.includes('sydney')) return 'asia';
  return 'other';
}

function formatSessionName(session: string): string {
  if (session === 'ny_pm') return 'NY Afternoon';
  if (session === 'ny_am') return 'NY Morning';
  if (session === 'london') return 'London';
  if (session === 'asia') return 'Asia';
  return session.toUpperCase();
}

export function evaluateAssetStyleWindow(
  instrument: string,
  style: 'SCALP' | 'INTRADAY' | 'SWING',
  tradesDesc: ResolvedTradeLite[],
  nowMs: number = Date.now()
): RollingPerformanceStatus {
  const rule = STYLE_TRACKER_RULES[style];
  const cutoffMs = nowMs - rule.windowDays * 24 * 60 * 60 * 1000;
  const inWindow = tradesDesc
    .filter((t) => t.closedAtMs >= cutoffMs)
    .slice(0, rule.maxTrades);

  const n = inWindow.length;
  const wins = inWindow.filter((t) => t.realizedR > 0).length;
  const totalR = inWindow.reduce((sum, t) => sum + t.realizedR, 0);
  const avgR = n > 0 ? totalR / n : 0;
  const wr = n > 0 ? (wins / n) * 100 : 0;

  const recentSlice = inWindow.slice(0, rule.recoveryTrades);
  const rn = recentSlice.length;
  const rWins = recentSlice.filter((t) => t.realizedR > 0).length;
  const rTotalR = recentSlice.reduce((sum, t) => sum + t.realizedR, 0);
  const rAvgR = rn > 0 ? rTotalR / rn : 0;
  const rWr = rn > 0 ? (rWins / rn) * 100 : 0;

  let state: PerformanceBadgeState = 'normal';
  let badgeText: string | null = null;
  let plainExplanation = `${instrument} (${style}) has ${n} closed trades in the ${rule.label} (${wr.toFixed(0)}% wins, ${totalR >= 0 ? '+' : ''}${totalR.toFixed(1)}R).`;

  if (n >= rule.minTrades) {
    if (avgR <= rule.underperformThresholdR) {
      if (rn >= rule.recoveryTrades && rAvgR >= rule.recoveryThresholdR && rWr >= 40) {
        state = 'recovering';
        badgeText = 'Performing Again';
        plainExplanation = `${instrument} was in a slump over the ${rule.label} (${totalR.toFixed(1)}R), but its last ${rn} trades bounced back (${rWr.toFixed(0)}% wins, +${rTotalR.toFixed(1)}R).`;
      } else {
        state = 'underperforming';
        badgeText = 'Underperforming Recently';
        plainExplanation = `${instrument} has struggled over its ${rule.label} (${wr.toFixed(0)}% wins, ${totalR.toFixed(1)}R across ${n} trades). Still live and tracked—use extra care until it turns back up.`;
      }
    } else if (avgR >= rule.strongThresholdR) {
      state = 'strong';
      badgeText = 'Hot Streak';
      plainExplanation = `${instrument} has been a strong winner over its ${rule.label} (${wr.toFixed(0)}% wins, +${totalR.toFixed(1)}R across ${n} trades).`;
    }
  }

  return {
    key: `${instrument.toUpperCase()}::${style}`,
    scope: 'asset_style',
    instrument: instrument.toUpperCase(),
    tradingStyle: style,
    state,
    badgeText,
    plainExplanation,
    lookbackTrades: n,
    lookbackWinRatePct: round2(wr),
    lookbackAvgR: round2(avgR),
    lookbackTotalR: round2(totalR),
    recentTrades: rn,
    recentWinRatePct: round2(rWr),
    recentAvgR: round2(rAvgR),
    recentTotalR: round2(rTotalR),
    minTradesRequired: rule.minTrades,
    updatedAt: new Date(nowMs).toISOString()
  };
}

export function evaluateSessionWindow(
  session: string,
  tradesDesc: ResolvedTradeLite[],
  nowMs: number = Date.now()
): RollingPerformanceStatus {
  const rule = SESSION_TRACKER_RULE;
  const cutoffMs = nowMs - rule.windowDays * 24 * 60 * 60 * 1000;
  const recentCutoffMs = nowMs - rule.recoveryDays * 24 * 60 * 60 * 1000;

  const inWindow = tradesDesc.filter((t) => t.closedAtMs >= cutoffMs);
  const recentSlice = inWindow.filter((t) => t.closedAtMs >= recentCutoffMs);

  const n = inWindow.length;
  const wins = inWindow.filter((t) => t.realizedR > 0).length;
  const totalR = inWindow.reduce((sum, t) => sum + t.realizedR, 0);
  const avgR = n > 0 ? totalR / n : 0;
  const wr = n > 0 ? (wins / n) * 100 : 0;

  const rn = recentSlice.length;
  const rWins = recentSlice.filter((t) => t.realizedR > 0).length;
  const rTotalR = recentSlice.reduce((sum, t) => sum + t.realizedR, 0);
  const rAvgR = rn > 0 ? rTotalR / rn : 0;
  const rWr = rn > 0 ? (rWins / rn) * 100 : 0;

  const label = formatSessionName(session);
  let state: PerformanceBadgeState = 'normal';
  let badgeText: string | null = null;
  let plainExplanation = `${label} session is steady over the ${rule.label} (${wr.toFixed(0)}% wins, ${totalR >= 0 ? '+' : ''}${totalR.toFixed(1)}R).`;

  if (n >= rule.minTrades) {
    if (avgR <= rule.underperformThresholdR) {
      if (rn >= 5 && rAvgR >= rule.recoveryThresholdR) {
        state = 'recovering';
        badgeText = `${label}: Performing Again`;
        plainExplanation = `${label} session struggled earlier this month (${totalR.toFixed(1)}R), but the last ${rule.recoveryDays} days turned positive (+${rTotalR.toFixed(1)}R across ${rn} trades).`;
      } else {
        state = 'underperforming';
        badgeText = `${label}: Slow Recently`;
        plainExplanation = `${label} session has been slower over the ${rule.label} (${wr.toFixed(0)}% wins, ${totalR.toFixed(1)}R). Still live—no trades are blocked.`;
      }
    } else if (avgR >= rule.strongThresholdR) {
      state = 'strong';
      badgeText = `${label}: Strong Session`;
      plainExplanation = `${label} session has been one of your strongest windows over the ${rule.label} (${wr.toFixed(0)}% wins, +${totalR.toFixed(1)}R).`;
    }
  }

  return {
    key: `SESSION::${session}`,
    scope: 'session',
    session,
    state,
    badgeText,
    plainExplanation,
    lookbackTrades: n,
    lookbackWinRatePct: round2(wr),
    lookbackAvgR: round2(avgR),
    lookbackTotalR: round2(totalR),
    recentTrades: rn,
    recentWinRatePct: round2(rWr),
    recentAvgR: round2(rAvgR),
    recentTotalR: round2(rTotalR),
    minTradesRequired: rule.minTrades,
    updatedAt: new Date(nowMs).toISOString()
  };
}

export async function refreshDynamicPerformanceTracker(force = false): Promise<DynamicPerformanceSnapshot> {
  const nowMs = Date.now();
  if (!force && nowMs - lastFetchMs < CACHE_TTL_MS && Object.keys(cachedSnapshot.byAssetStyle).length > 0) {
    return cachedSnapshot;
  }
  if (inflightRefresh) return inflightRefresh;

  inflightRefresh = (async () => {
    try {
      const lookbackIso = new Date(nowMs - 50 * 24 * 60 * 60 * 1000).toISOString();
      const [intradayFut, intradayFx, mtfRows, outcomeRows] = await Promise.all([
        queryDb<any>(
          `SELECT id, instrument, killzone_origin, signal_state, r_multiple_1, r_multiple_2, invalidation_reason, resolved_at, created_at
           FROM edge_setups
           WHERE strategy_id = 'manna_snd' AND signal_state IN ('resolved', 'runner') AND created_at >= ?`,
          [lookbackIso]
        ).catch(() => []),
        queryDb<any>(
          `SELECT id, instrument, killzone_origin, signal_state, r_multiple_1, r_multiple_2, invalidation_reason, resolved_at, created_at
           FROM forex_edge_setups
           WHERE strategy_id = 'manna_snd' AND signal_state IN ('resolved', 'runner') AND created_at >= ?`,
          [lookbackIso]
        ).catch(() => []),
        queryDb<any>(
          `SELECT id, instrument, trading_style, killzone_origin, signal_state, outcome_type, realized_r, r_multiple_1, r_multiple_2, invalidation_reason, resolved_at, created_at
           FROM mtf_style_setups
           WHERE signal_state IN ('resolved', 'runner') AND created_at >= ?`,
          [lookbackIso]
        ).catch(() => []),
        queryDb<any>(
          `SELECT setup_id, outcome_type, realized_pl, was_runner, created_at FROM outcomes WHERE created_at >= ? ORDER BY created_at ASC`,
          [lookbackIso]
        ).catch(() => [])
      ]);

      const outcomeBySetup = new Map<string, any>();
      for (const o of outcomeRows) {
        if (!outcomeBySetup.has(String(o.setup_id))) {
          outcomeBySetup.set(String(o.setup_id), o);
        }
      }

      const allTrades: ResolvedTradeLite[] = [];

      for (const r of [...intradayFut, ...intradayFx]) {
        const o = outcomeBySetup.get(String(r.id));
        const closedIso = r.resolved_at || o?.created_at || r.created_at;
        const closedAtMs = new Date(closedIso).getTime();
        if (!Number.isFinite(closedAtMs)) continue;
        const realizedR = computeBlendedRealizedR({
          outcomeType: o?.outcome_type || r.invalidation_reason,
          invalidationReason: r.invalidation_reason,
          rMultiple1: r.r_multiple_1,
          rMultiple2: r.r_multiple_2,
          wasRunner: o?.was_runner || r.signal_state === 'runner',
          fallbackR: o?.realized_pl
        });
        allTrades.push({
          instrument: String(r.instrument || '').toUpperCase(),
          tradingStyle: 'INTRADAY',
          session: normalizeSession(r.killzone_origin),
          realizedR,
          closedAtMs
        });
      }

      for (const r of mtfRows) {
        const closedIso = r.resolved_at || r.created_at;
        const closedAtMs = new Date(closedIso).getTime();
        if (!Number.isFinite(closedAtMs)) continue;
        const style: 'SCALP' | 'SWING' = String(r.trading_style || '').toUpperCase() === 'SWING' ? 'SWING' : 'SCALP';
        const realizedR = computeBlendedRealizedR({
          outcomeType: r.outcome_type || r.invalidation_reason,
          invalidationReason: r.invalidation_reason,
          rMultiple1: r.r_multiple_1,
          rMultiple2: r.r_multiple_2,
          wasRunner: r.signal_state === 'runner',
          fallbackR: r.realized_r
        });
        allTrades.push({
          instrument: String(r.instrument || '').toUpperCase(),
          tradingStyle: style,
          session: normalizeSession(r.killzone_origin),
          realizedR,
          closedAtMs
        });
      }

      // Sort newest first
      allTrades.sort((a, b) => b.closedAtMs - a.closedAtMs);

      const assetStyleBuckets = new Map<string, ResolvedTradeLite[]>();
      const sessionBuckets = new Map<string, ResolvedTradeLite[]>();

      for (const t of allTrades) {
        if (!t.instrument) continue;
        const asKey = `${t.instrument}::${t.tradingStyle}`;
        if (!assetStyleBuckets.has(asKey)) assetStyleBuckets.set(asKey, []);
        assetStyleBuckets.get(asKey)!.push(t);

        if (t.session !== 'other') {
          if (!sessionBuckets.has(t.session)) sessionBuckets.set(t.session, []);
          sessionBuckets.get(t.session)!.push(t);
        }
      }

      const byAssetStyle: Record<string, RollingPerformanceStatus> = {};
      for (const [key, list] of assetStyleBuckets.entries()) {
        const [inst, style] = key.split('::') as [string, 'SCALP' | 'INTRADAY' | 'SWING'];
        byAssetStyle[key] = evaluateAssetStyleWindow(inst, style, list, nowMs);
      }

      const bySession: Record<string, RollingPerformanceStatus> = {};
      for (const [session, list] of sessionBuckets.entries()) {
        bySession[session] = evaluateSessionWindow(session, list, nowMs);
      }

      cachedSnapshot = {
        updatedAt: new Date(nowMs).toISOString(),
        byAssetStyle,
        bySession
      };
      lastFetchMs = nowMs;
      return cachedSnapshot;
    } finally {
      inflightRefresh = null;
    }
  })();

  return inflightRefresh;
}

export function getDynamicPerformanceSnapshotSync(): DynamicPerformanceSnapshot {
  return cachedSnapshot;
}

export function getDynamicAssetStatusSync(
  instrument: string,
  style: 'SCALP' | 'INTRADAY' | 'SWING'
): RollingPerformanceStatus | null {
  const key = `${String(instrument || '').toUpperCase()}::${style}`;
  return cachedSnapshot.byAssetStyle[key] || null;
}

export function getDynamicSessionStatusSync(killzoneOrigin?: string | null): RollingPerformanceStatus | null {
  const s = normalizeSession(killzoneOrigin);
  return cachedSnapshot.bySession[s] || null;
}

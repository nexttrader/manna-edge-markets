import { useCallback, useEffect, useRef, useState } from 'react';
import { API_BASE } from '../config';

export interface DailyLedgerTrade {
  id: string;
  tradeId: string;
  sourceTable: 'edge_setups' | 'forex_edge_setups' | 'mtf_style_setups';
  instrument: string;
  market: 'futures' | 'forex';
  tradingStyle: 'INTRADAY' | 'SCALP' | 'SWING';
  strategyId: string;
  strategyName: string;
  bias: 'long' | 'short';
  killzoneOrigin: string;
  tradingDay: string;
  createdAt: string;
  filledAt: string | null;
  resolvedAt: string | null;
  entryZoneLow: number;
  entryZoneHigh: number;
  entryZoneMid: number;
  entryPrice: number | null;
  stop: number;
  tp1: number;
  tp2: number | null;
  rMultiple1: number;
  rMultiple2: number;
  signalState: string;
  statusCategory: 'won' | 'lost' | 'breakeven' | 'superseded' | 'invalidated' | 'live' | 'pending';
  outcomeType: string | null;
  outcomeLabel: string;
  realizedR: number | null;
  superseded: boolean;
  supersededBy: string | null;
  supersededByTradeId: string | null;
  supersededByInstrument: string | null;
  invalidationReason: string | null;
  invalidationDetail: string | null;
  convictionScore: number | null;
  zoneTimeframe: string | null;
  nested5mUpgrade: boolean;
  wasRunner: boolean;
  executionPrice: number | null;
  durationMin: number | null;
  notes: string | null;
}

export interface DailyLedgerSummary {
  tradingDay: string;
  totalPublished: number;
  resolvedTrades: number;
  wins: number;
  losses: number;
  breakevens: number;
  supersededCount: number;
  invalidatedCount: number;
  liveCount: number;
  pendingCount: number;
  winRate: number;
  totalRealizedR: number;
  avgRealizedR: number;
  profitFactor: number | null;
  supersededBreakdown: Record<string, number>;
  invalidationBreakdown: Record<string, number>;
  byStyle: Record<
    'INTRADAY' | 'SCALP' | 'SWING',
    {
      total: number;
      resolved: number;
      wins: number;
      losses: number;
      breakevens: number;
      superseded: number;
      realizedR: number;
    }
  >;
}

export interface RecordWallPublication {
  tradingDay: string;
  status: 'published' | 'unpublished' | 'not_published';
  title: string | null;
  adminNotes: string | null;
  publishedBy: string | null;
  publishedAt: string | null;
  updatedAt: string | null;
}

export interface RecordWallDayItem extends RecordWallPublication {
  summary: DailyLedgerSummary;
}

export interface RecordWallOverallStats {
  daysPublished: number;
  totalPublished: number;
  resolvedTrades: number;
  wins: number;
  losses: number;
  breakevens: number;
  supersededCount: number;
  invalidatedCount: number;
  winRate: number;
  totalRealizedR: number;
}

export interface PublicRecordWallData {
  enabled: boolean;
  publishedDayCount: number;
  isAvailable?: boolean;
  availableDays?: string[];
  days: RecordWallDayItem[];
  overallStats: RecordWallOverallStats;
  selectedDay: string | null;
  ledger: {
    tradingDay: string;
    summary: DailyLedgerSummary;
    trades: DailyLedgerTrade[];
    publication: RecordWallPublication;
  } | null;
}

const RECORD_WALL_CACHE_TTL_MS = 60_000;
const recordWallCache = new Map<string, { ts: number; data: PublicRecordWallData }>();
const recordWallInFlight = new Map<string, Promise<PublicRecordWallData>>();

async function fetchRecordWallDeduped(
  queryString: string,
  force = false
): Promise<PublicRecordWallData> {
  const now = Date.now();
  if (!force) {
    const cached = recordWallCache.get(queryString);
    if (cached && now - cached.ts < RECORD_WALL_CACHE_TTL_MS) {
      return cached.data;
    }
    const existing = recordWallInFlight.get(queryString);
    if (existing) {
      return existing;
    }
  }

  const url = queryString
    ? `${API_BASE}/api/record-wall?${queryString}`
    : `${API_BASE}/api/record-wall`;

  const reqPromise = (async (): Promise<PublicRecordWallData> => {
    const res = await fetch(url);
    const json = await res.json();
    if (!res.ok || !json.success) {
      throw new Error(json.error || 'Failed to load Verified Record Wall');
    }
    const normalized: PublicRecordWallData = {
      ...json,
      days: Array.isArray(json.days) ? json.days : [],
      overallStats: json.overallStats ?? {
        daysPublished: json.publishedDayCount ?? 0,
        totalPublished: 0,
        resolvedTrades: 0,
        wins: 0,
        losses: 0,
        breakevens: 0,
        supersededCount: 0,
        invalidatedCount: 0,
        winRate: 0,
        totalRealizedR: 0,
      },
      selectedDay: json.selectedDay ?? (Array.isArray(json.availableDays) ? json.availableDays[0] ?? null : null),
      ledger: json.ledger ?? null,
    };
    recordWallCache.set(queryString, { ts: Date.now(), data: normalized });
    return normalized;
  })().finally(() => {
    if (recordWallInFlight.get(queryString) === reqPromise) {
      recordWallInFlight.delete(queryString);
    }
  });

  recordWallInFlight.set(queryString, reqPromise);
  return reqPromise;
}

export function useRecordWall(options?: {
  day?: string;
  market?: 'all' | 'futures' | 'forex';
  style?: 'all' | 'intraday' | 'scalp' | 'swing';
  status?: string;
  summaryOnly?: boolean;
}) {
  // When called with no arguments (DashboardHeader, Dashboard, HomePage), fetch lightweight summaryOnly=1
  const summaryOnly = options === undefined ? true : Boolean(options.summaryOnly);
  const day = options?.day;
  const market = options?.market || 'all';
  const style = options?.style || 'all';
  const status = options?.status || 'all';

  const qs = new URLSearchParams();
  if (summaryOnly) {
    qs.set('summaryOnly', '1');
  } else {
    if (day) qs.set('day', day);
    if (market !== 'all') qs.set('market', market);
    if (style !== 'all') qs.set('style', style);
    if (status !== 'all') qs.set('status', status);
  }
  const queryString = qs.toString();

  const [data, setData] = useState<PublicRecordWallData | null>(() => {
    const cached = recordWallCache.get(queryString);
    return cached && Date.now() - cached.ts < RECORD_WALL_CACHE_TTL_MS ? cached.data : null;
  });
  const [loading, setLoading] = useState<boolean>(() => {
    const cached = recordWallCache.get(queryString);
    return !(cached && Date.now() - cached.ts < RECORD_WALL_CACHE_TTL_MS);
  });
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async (force = false) => {
    const cached = !force ? recordWallCache.get(queryString) : undefined;
    if (cached && Date.now() - cached.ts < RECORD_WALL_CACHE_TTL_MS) {
      setData(cached.data);
      setError(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const json = await fetchRecordWallDeduped(queryString, force);
      if (mountedRef.current) {
        setData(json);
      }
    } catch (err: any) {
      if (mountedRef.current) {
        setError(err?.message || 'Unable to load Verified Record Wall');
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [queryString]);

  const refresh = useCallback(() => load(true), [load]);

  useEffect(() => {
    void load(false);
  }, [load]);

  return {
    data,
    loading,
    error,
    refresh,
    isAvailable: Boolean(data?.enabled && (data?.publishedDayCount ?? 0) > 0),
    publishedDayCount: data?.publishedDayCount ?? 0,
  };
}

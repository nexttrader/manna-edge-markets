import { useCallback, useEffect, useMemo, useState } from 'react';
import { API_BASE } from '../config';
import { useAuth } from '../context/AuthContext';
import type { EdgeSetup } from '../types';
import { fetchActiveSetupsDeduped } from '../utils/activeSetupsClient';
import { startVisibilityPoll } from '../utils/visibilityPoll';
import { resolveEdgeFinderInstrument, type EdgeFinderRollout } from './useEdgeFinder';
import type { SignalDesk } from '../utils/tradeTicketFormatter';
import type { SwingPairMode } from './useMtfSignals';

export const EDGEFINDER_WATCHLIST_STORAGE_KEY = 'manna_edge_finder_watchlist_v1';
const WATCHLIST_SYNC_EVENT = 'manna-edgefinder-watchlist-sync';
const BRIDGE_ROLLOUT_SYNC_EVENT = 'manna-edgefinder-bridge-rollout-sync';
const BRIDGE_ACCESS_CACHE_TTL_MS = 15_000;

const DEFAULT_BRIDGE_ROLLOUT: EdgeFinderRollout = {
  visibleToAdmins: false,
  visibleToTraders: false,
  updatedAt: '',
  updatedBy: 'system',
};

interface CachedBridgeAccessEntry {
  rollout: EdgeFinderRollout;
  canAccess: boolean;
  ts: number;
}

const bridgeAccessCacheByRole = new Map<string, CachedBridgeAccessEntry>();
const bridgeAccessInflightByRole = new Map<string, Promise<CachedBridgeAccessEntry | null>>();

function computeBridgeRoleAccess(role: string, rollout: EdgeFinderRollout): boolean {
  const norm = (role || '').toLowerCase().trim();
  if (norm === 'super_admin') return true;
  if (norm === 'admin') return rollout.visibleToAdmins === true;
  if (norm === 'trader') return rollout.visibleToTraders === true;
  return false;
}

/**
 * Super Admin feature-flag gate for the EdgeFinder <-> Signal Cards Bridge,
 * Dashboard EdgeFinder Watchlist Strip, and TradingView Pine Script Auto-Plot + Setup Guide page.
 * Defaults to OFF for Admins and Traders until Super Admin explicitly enables it.
 */
export function useEdgeFinderBridgeAccess() {
  const { user, originalAdmin, effectiveRole: authEffectiveRole } = useAuth();
  const effectiveRole = user ? authEffectiveRole : 'guest';
  const isSuperAdmin = effectiveRole === 'super_admin';
  const isAdmin = effectiveRole === 'admin';

  const cachedInit = bridgeAccessCacheByRole.get(effectiveRole);
  const [rollout, setRollout] = useState<EdgeFinderRollout>(
    cachedInit?.rollout || DEFAULT_BRIDGE_ROLLOUT
  );
  const [canAccessBridge, setCanAccessBridge] = useState<boolean>(
    cachedInit ? cachedInit.canAccess : isSuperAdmin
  );
  const [loading, setLoading] = useState<boolean>(!cachedInit);
  const [updatingRollout, setUpdatingRollout] = useState<boolean>(false);

  const buildHeaders = useCallback(
    () => ({
      'Content-Type': 'application/json',
      'x-user-role': effectiveRole,
      'x-user-email': user?.email || originalAdmin?.email || '',
    }),
    [effectiveRole, user?.email, originalAdmin?.email]
  );

  const fetchAccessStatus = useCallback(
    async (force = false) => {
      const cached = bridgeAccessCacheByRole.get(effectiveRole);
      if (!force && cached && Date.now() - cached.ts < BRIDGE_ACCESS_CACHE_TTL_MS) {
        setRollout(cached.rollout);
        setCanAccessBridge(cached.canAccess);
        setLoading(false);
        return;
      }

      try {
        let inflight = !force ? bridgeAccessInflightByRole.get(effectiveRole) : undefined;
        if (!inflight) {
          inflight = (async () => {
            const res = await fetch(
              `${API_BASE}/api/edge-finder/bridge/access-status?role=${encodeURIComponent(effectiveRole)}`,
              { headers: buildHeaders() }
            );
            if (!res.ok) return null;
            const data = await res.json();
            const nextRollout: EdgeFinderRollout = data?.rollout || DEFAULT_BRIDGE_ROLLOUT;
            const nextCanAccess =
              typeof data?.canAccess === 'boolean'
                ? data.canAccess
                : computeBridgeRoleAccess(effectiveRole, nextRollout);
            const entry: CachedBridgeAccessEntry = {
              rollout: nextRollout,
              canAccess: nextCanAccess,
              ts: Date.now(),
            };
            bridgeAccessCacheByRole.set(effectiveRole, entry);
            return entry;
          })().finally(() => {
            bridgeAccessInflightByRole.delete(effectiveRole);
          });
          bridgeAccessInflightByRole.set(effectiveRole, inflight);
        }

        const entry = await inflight;
        if (entry) {
          setRollout(entry.rollout);
          setCanAccessBridge(entry.canAccess);
        }
      } catch {
        setCanAccessBridge(effectiveRole === 'super_admin');
      } finally {
        setLoading(false);
      }
    },
    [effectiveRole, buildHeaders]
  );

  useEffect(() => {
    const cached = bridgeAccessCacheByRole.get(effectiveRole);
    if (cached && Date.now() - cached.ts < BRIDGE_ACCESS_CACHE_TTL_MS) {
      setRollout(cached.rollout);
      setCanAccessBridge(cached.canAccess);
      setLoading(false);
    } else {
      setCanAccessBridge(effectiveRole === 'super_admin');
      setLoading(true);
    }
    void fetchAccessStatus(false);

    const onSyncEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<EdgeFinderRollout>).detail;
      if (detail) {
        const nextCan = computeBridgeRoleAccess(effectiveRole, detail);
        bridgeAccessCacheByRole.set(effectiveRole, {
          rollout: detail,
          canAccess: nextCan,
          ts: Date.now(),
        });
        setRollout(detail);
        setCanAccessBridge(nextCan);
      } else {
        void fetchAccessStatus(true);
      }
    };

    window.addEventListener(BRIDGE_ROLLOUT_SYNC_EVENT, onSyncEvent);
    const interval = window.setInterval(() => void fetchAccessStatus(false), 30_000);
    return () => {
      window.removeEventListener(BRIDGE_ROLLOUT_SYNC_EVENT, onSyncEvent);
      window.clearInterval(interval);
    };
  }, [effectiveRole, fetchAccessStatus]);

  const updateRollout = useCallback(
    async (patch: Partial<Pick<EdgeFinderRollout, 'visibleToAdmins' | 'visibleToTraders'>>) => {
      setUpdatingRollout(true);
      try {
        const res = await fetch(`${API_BASE}/api/edge-finder/bridge/rollout`, {
          method: 'POST',
          headers: buildHeaders(),
          body: JSON.stringify(patch),
        });
        const data = await res.json();
        if (!res.ok || !data?.success) {
          throw new Error(data?.error || 'Failed to update Signal Bridge & TradingView rollout');
        }
        const updatedRollout = data.rollout as EdgeFinderRollout;
        bridgeAccessCacheByRole.clear();
        bridgeAccessCacheByRole.set(effectiveRole, {
          rollout: updatedRollout,
          canAccess: computeBridgeRoleAccess(effectiveRole, updatedRollout),
          ts: Date.now(),
        });
        setRollout(updatedRollout);
        window.dispatchEvent(new CustomEvent(BRIDGE_ROLLOUT_SYNC_EVENT, { detail: updatedRollout }));
        return updatedRollout;
      } finally {
        setUpdatingRollout(false);
      }
    },
    [buildHeaders, effectiveRole]
  );

  return {
    canAccessBridge,
    loading,
    updatingRollout,
    rollout,
    effectiveRole,
    isSuperAdmin,
    isAdmin,
    updateRollout,
    refetchAccess: () => fetchAccessStatus(true),
  };
}

function readStoredWatchlist(): string[] {
  try {
    const raw = localStorage.getItem(EDGEFINDER_WATCHLIST_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function writeStoredWatchlist(next: string[]) {
  try {
    localStorage.setItem(EDGEFINDER_WATCHLIST_STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent<string[]>(WATCHLIST_SYNC_EVENT, { detail: next }));
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Shared EdgeFinder Pro asset watchlist synchronized across EdgeFinder Pro and the Dashboard front page.
 */
export function useEdgeFinderWatchlist() {
  const [watchlist, setWatchlist] = useState<string[]>(() => readStoredWatchlist());

  useEffect(() => {
    const onCustomSync = (evt: Event) => {
      const detail = (evt as CustomEvent<string[]>).detail;
      if (Array.isArray(detail)) {
        setWatchlist(detail);
      } else {
        setWatchlist(readStoredWatchlist());
      }
    };
    const onStorage = (evt: StorageEvent) => {
      if (evt.key === EDGEFINDER_WATCHLIST_STORAGE_KEY) {
        setWatchlist(readStoredWatchlist());
      }
    };
    window.addEventListener(WATCHLIST_SYNC_EVENT, onCustomSync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(WATCHLIST_SYNC_EVENT, onCustomSync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const toggleAsset = useCallback((instrument: string) => {
    const canonical = resolveEdgeFinderInstrument(instrument);
    setWatchlist((prev) => {
      const exists = prev.some((item) => resolveEdgeFinderInstrument(item) === canonical);
      const next = exists
        ? prev.filter((item) => resolveEdgeFinderInstrument(item) !== canonical)
        : [...prev, instrument];
      writeStoredWatchlist(next);
      return next;
    });
  }, []);

  const removeAsset = useCallback((instrument: string) => {
    const canonical = resolveEdgeFinderInstrument(instrument);
    setWatchlist((prev) => {
      const next = prev.filter((item) => resolveEdgeFinderInstrument(item) !== canonical);
      writeStoredWatchlist(next);
      return next;
    });
  }, []);

  const clearWatchlist = useCallback(() => {
    setWatchlist([]);
    writeStoredWatchlist([]);
  }, []);

  const isWatchlisted = useCallback(
    (instrument: string) => {
      const canonical = resolveEdgeFinderInstrument(instrument);
      return watchlist.some((item) => resolveEdgeFinderInstrument(item) === canonical);
    },
    [watchlist]
  );

  return {
    watchlist,
    toggleAsset,
    removeAsset,
    clearWatchlist,
    isWatchlisted,
  };
}

export interface DeskSignalEntry {
  setup: EdgeSetup;
  desk: SignalDesk;
  swingMode?: SwingPairMode;
  deskLabel: string;
  deskShort: 'S' | 'I' | 'SW';
  tfLabel: string;
  edgeFinderSymbol: string;
}

const LIVE_SIGNAL_STATES = new Set(['active', 'awaiting_entry', 'runner', 'pending']);

function isLiveSignal(setup: EdgeSetup): boolean {
  const st = (setup.signal_state || setup.state || 'awaiting_entry').toLowerCase();
  return LIVE_SIGNAL_STATES.has(st);
}

interface CachedAllDeskSnapshot {
  role: string;
  entries: DeskSignalEntry[];
  ts: number;
}

let allDeskCache: CachedAllDeskSnapshot | null = null;
let allDeskInflight: Promise<DeskSignalEntry[]> | null = null;

/**
 * Fetches live active signals across ALL three desks (Scalp 15M/5M, Intraday 1H/15M, and Swing D1/4H & 4H/1H)
 * and maps them by canonical EdgeFinder symbol so EdgeFinder Pro and the Dashboard watchlist ribbon
 * know instantly which assets have live signal cards available on any desk.
 */
export function useAllDeskSignals(enabled = true) {
  const { user, effectiveRole } = useAuth();
  const role = effectiveRole || user?.role || 'trader';
  const email = user?.email || '';

  const [entries, setEntries] = useState<DeskSignalEntry[]>(() =>
    allDeskCache && allDeskCache.role === role ? allDeskCache.entries : []
  );
  const [loading, setLoading] = useState<boolean>(
    () => enabled && !(allDeskCache && allDeskCache.role === role)
  );

  const fetchAll = useCallback(
    async (force = false) => {
      if (!enabled || !user) return;
      if (!force && allDeskCache && allDeskCache.role === role && Date.now() - allDeskCache.ts < 12_000) {
        setEntries(allDeskCache.entries);
        setLoading(false);
        return;
      }

      if (!force && allDeskInflight) {
        try {
          const shared = await allDeskInflight;
          setEntries(shared);
        } finally {
          setLoading(false);
        }
        return;
      }

      const task = (async (): Promise<DeskSignalEntry[]> => {
        const [intradayRes, scalpRes, swingD1Res, swingH4Res] = await Promise.all([
          fetchActiveSetupsDeduped(role, email, force).catch(() => null),
          fetch(`${API_BASE}/api/mtf-signals?style=scalp&role=${encodeURIComponent(role)}`)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),
          fetch(`${API_BASE}/api/mtf-signals?style=swing&swingMode=d1_h4&role=${encodeURIComponent(role)}`)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),
          fetch(`${API_BASE}/api/mtf-signals?style=swing&swingMode=h4_h1&role=${encodeURIComponent(role)}`)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),
        ]);

        const seenIds = new Set<string>();
        const collected: DeskSignalEntry[] = [];

        const pushList = (
          list: unknown,
          desk: SignalDesk,
          deskLabel: string,
          deskShort: 'S' | 'I' | 'SW',
          tfLabel: string,
          swingMode?: SwingPairMode
        ) => {
          if (!Array.isArray(list)) return;
          for (const raw of list as EdgeSetup[]) {
            if (!raw || !raw.id || !raw.instrument) continue;
            if (!isLiveSignal(raw)) continue;
            const dedupeKey = `${desk}:${swingMode || ''}:${raw.id}`;
            if (seenIds.has(dedupeKey)) continue;
            seenIds.add(dedupeKey);
            collected.push({
              setup: raw,
              desk,
              swingMode,
              deskLabel,
              deskShort,
              tfLabel,
              edgeFinderSymbol: resolveEdgeFinderInstrument(raw.instrument),
            });
          }
        };

        pushList(intradayRes?.data?.setups, 'intraday', 'Intraday', 'I', '1H · 15M');
        pushList(scalpRes?.setups, 'scalp', 'Scalp', 'S', '15M · 5M');
        pushList(swingD1Res?.setups, 'swing', 'Swing', 'SW', 'D1 · 4H', 'd1_h4');
        pushList(swingH4Res?.setups, 'swing', 'Swing', 'SW', '4H · 1H', 'h4_h1');

        // Sort: Intraday first, then Scalp, then Swing; highest conviction within desk
        const deskOrder: Record<SignalDesk, number> = { intraday: 0, scalp: 1, swing: 2 };
        collected.sort((a, b) => {
          const dDiff = deskOrder[a.desk] - deskOrder[b.desk];
          if (dDiff !== 0) return dDiff;
          return (b.setup.conviction_score ?? b.setup.conviction ?? 0) - (a.setup.conviction_score ?? a.setup.conviction ?? 0);
        });

        allDeskCache = { role, entries: collected, ts: Date.now() };
        return collected;
      })().finally(() => {
        allDeskInflight = null;
      });

      allDeskInflight = task;
      try {
        const result = await task;
        setEntries(result);
      } finally {
        setLoading(false);
      }
    },
    [enabled, user, role, email]
  );

  useEffect(() => {
    if (!enabled || !user) return;
    return startVisibilityPoll(() => void fetchAll(false), 20_000, { wakeOnSseEvents: true });
  }, [enabled, user, fetchAll]);

  const signalsByEdgeSymbol = useMemo(() => {
    const map = new Map<string, DeskSignalEntry[]>();
    for (const entry of entries) {
      const list = map.get(entry.edgeFinderSymbol) || [];
      list.push(entry);
      map.set(entry.edgeFinderSymbol, list);
    }
    return map;
  }, [entries]);

  const allLiveSetups = useMemo(() => entries.map((e) => e.setup), [entries]);

  return {
    entries,
    allLiveSetups,
    signalsByEdgeSymbol,
    loading,
    refresh: () => fetchAll(true),
  };
}

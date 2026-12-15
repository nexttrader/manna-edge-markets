import { useState, useEffect, useCallback, useMemo } from 'react';
import { API_BASE } from '../config';
import { useAuth } from '../context/AuthContext';
import type { EdgeSetup } from '../types';

export interface CoachPickItem {
  id: string;
  setup_id: string;
  setup_market: string;
  instrument: string;
  bias: string;
  source: 'selected_card' | 'coach_live' | string;
  coach_note: string | null;
  picked_by_email: string;
  picked_by_name: string | null;
  pick_day: string;
  created_at: string;
  current_price?: number;
  setup: EdgeSetup | null;
}

export interface PublishLiveSignalPayload {
  instrument: string;
  market?: 'futures' | 'forex';
  bias: 'long' | 'short';
  entry_price: number;
  entry_zone_low?: number;
  entry_zone_high?: number;
  stop: number;
  tp1: number;
  tp2?: number;
  timeframe?: string;
  order_type?: 'limit' | 'market';
  coach_note?: string;
  send_telegram?: boolean;
}

export interface PublishLiveSignalResult {
  success: boolean;
  setup?: EdgeSetup;
  pick?: CoachPickItem | null;
  telegramSent?: boolean;
  telegramError?: string;
  error?: string;
}

export interface SupportedInstrumentsCatalog {
  futures: string[];
  forex: string[];
}

const DEFAULT_INSTRUMENTS: SupportedInstrumentsCatalog = {
  futures: ['ES', 'NQ', 'YM', 'GC', 'CL', 'SI', 'RTY', 'ZN'],
  forex: ['EUR/USD', 'GBP/USD', 'USD/JPY', 'AUD/USD', 'EUR/GBP', 'GBP/JPY', 'USD/CAD', 'EUR/JPY', 'XAU/USD', 'USD/CHF', 'NZD/USD'],
};

export function useCoachPicks() {
  const { user, effectiveRole } = useAuth();
  const [picks, setPicks] = useState<CoachPickItem[]>([]);
  const [tradingDay, setTradingDay] = useState<string>('');
  const [supportedInstruments, setSupportedInstruments] = useState<SupportedInstrumentsCatalog>(DEFAULT_INSTRUMENTS);
  const [loading, setLoading] = useState<boolean>(true);
  const [mutatingId, setMutatingId] = useState<string | null>(null);

  const buildHeaders = useCallback(
    (json = false): Record<string, string> => {
      const headers: Record<string, string> = {};
      if (json) headers['Content-Type'] = 'application/json';
      try {
        const token = localStorage.getItem('manna_token');
        if (token) headers['Authorization'] = `Bearer ${token}`;
      } catch {}
      if (user?.email) headers['x-user-email'] = user.email;
      if (user?.name) headers['x-user-name'] = user.name;
      if (effectiveRole) headers['x-user-role'] = effectiveRole;
      return headers;
    },
    [user?.email, user?.name, effectiveRole]
  );

  const fetchPicks = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/coach-picks`, {
        headers: buildHeaders(false),
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data?.success) {
        setPicks(Array.isArray(data.picks) ? data.picks : []);
        if (data.tradingDay) setTradingDay(data.tradingDay);
        if (data.supportedInstruments?.futures && data.supportedInstruments?.forex) {
          setSupportedInstruments(data.supportedInstruments);
        }
      }
    } catch {
      // Keep last good list on transient poll failure
    } finally {
      setLoading(false);
    }
  }, [buildHeaders]);

  useEffect(() => {
    fetchPicks();
    const timer = window.setInterval(fetchPicks, 15_000);
    return () => window.clearInterval(timer);
  }, [fetchPicks]);

  const pickedSetupIds = useMemo(() => new Set(picks.map((p) => p.setup_id)), [picks]);

  const toggleCoachPick = useCallback(
    async (setup: EdgeSetup, coachNote?: string): Promise<boolean> => {
      if (!setup?.id) return false;
      setMutatingId(setup.id);
      try {
        const alreadyPicked = pickedSetupIds.has(setup.id);
        if (alreadyPicked) {
          const res = await fetch(`${API_BASE}/api/coach-picks/${encodeURIComponent(setup.id)}`, {
            method: 'DELETE',
            headers: buildHeaders(false),
          });
          if (!res.ok) return false;
          setPicks((prev) => prev.filter((p) => p.setup_id !== setup.id));
          return true;
        } else {
          const res = await fetch(`${API_BASE}/api/coach-picks`, {
            method: 'POST',
            headers: buildHeaders(true),
            body: JSON.stringify({
              setup_id: setup.id,
              market: setup.market || (setup.instrument.includes('/') ? 'forex' : 'futures'),
              coach_note: coachNote,
            }),
          });
          if (!res.ok) return false;
          await fetchPicks();
          return true;
        }
      } catch {
        return false;
      } finally {
        setMutatingId(null);
      }
    },
    [pickedSetupIds, buildHeaders, fetchPicks]
  );

  const removeCoachPick = useCallback(
    async (setupId: string): Promise<boolean> => {
      setMutatingId(setupId);
      try {
        const res = await fetch(`${API_BASE}/api/coach-picks/${encodeURIComponent(setupId)}`, {
          method: 'DELETE',
          headers: buildHeaders(false),
        });
        if (!res.ok) return false;
        setPicks((prev) => prev.filter((p) => p.setup_id !== setupId && p.id !== setupId));
        return true;
      } catch {
        return false;
      } finally {
        setMutatingId(null);
      }
    },
    [buildHeaders]
  );

  const clearCoachPicks = useCallback(async (): Promise<boolean> => {
    setMutatingId('__all__');
    try {
      const res = await fetch(`${API_BASE}/api/coach-picks`, {
        method: 'DELETE',
        headers: buildHeaders(false),
      });
      if (!res.ok) return false;
      setPicks([]);
      return true;
    } catch {
      return false;
    } finally {
      setMutatingId(null);
    }
  }, [buildHeaders]);

  const publishLiveSignal = useCallback(
    async (payload: PublishLiveSignalPayload): Promise<PublishLiveSignalResult> => {
      try {
        const res = await fetch(`${API_BASE}/api/coach-picks/live-signal`, {
          method: 'POST',
          headers: buildHeaders(true),
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok || !data?.success) {
          return { success: false, error: data?.error || 'Failed to publish live signal' };
        }
        await fetchPicks();
        return {
          success: true,
          setup: data.setup,
          pick: data.pick,
          telegramSent: Boolean(data.telegramSent),
          telegramError: data.telegramError,
        };
      } catch (err) {
        return {
          success: false,
          error: err instanceof Error ? err.message : 'Network error publishing live signal',
        };
      }
    },
    [buildHeaders, fetchPicks]
  );

  return {
    picks,
    pickedSetupIds,
    tradingDay,
    supportedInstruments,
    loading,
    mutatingId,
    refetch: fetchPicks,
    toggleCoachPick,
    removeCoachPick,
    clearCoachPicks,
    publishLiveSignal,
  };
}

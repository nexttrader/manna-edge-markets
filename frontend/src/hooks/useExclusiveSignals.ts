import { useState, useEffect, useCallback, useRef } from 'react';
import { API_BASE } from '../config';
import { type EdgeSetup } from '../types';

export interface StateMachineTelemetry {
  instrument: string;
  state: string;
  phase: string;
  bias?: 'short' | 'long';
  stateChangedAt: string;
  phaseChangedAt: string;
  h1PoiLevel?: number;
  h1PoiType?: string;
  m15SwingHigh?: number;
  m15SwingLow?: number;
  m5ConfirmationTime?: string;
  m1OcCount?: number;
  lastScannedAt: string;
  entryZoneLow?: number;
  entryZoneHigh?: number;
  stop?: number;
  tp1?: number;
  convictionScore?: number;
  invalidationReason?: string;
}

export interface InstrumentAnalytics {
  total: number;
  active: number;
  resolved: number;
  wins: number;
  losses: number;
  winRate: string | null;
  market?: string;
}

export interface MarketMetrics {
  totalSignals: number;
  activeSignals: number;
  closedSignals: number;
  winsCount: number;
  lossesCount: number;
  breakevenCount: number;
  winRate: string | null;
  avgConviction: string | null;
  avgRiskReward: string | null;
  avgMAE: string | null;
  avgMFE: string | null;
  totalRMultiple: string | null;
  profitFactor: string | null;
  byInstrument: Record<string, InstrumentAnalytics>;
}

export interface ExclusiveAnalytics {
  totalSignals: number;
  activeSignals: number;
  closedSignals: number;
  winsCount: number;
  lossesCount: number;
  breakevenCount: number;
  winRate: string | null;
  avgConviction: string | null;
  avgRiskReward: string | null;
  avgMAE: string | null;
  avgMFE: string | null;
  totalRMultiple: string | null;
  profitFactor: string | null;
  byInstrument: Record<string, InstrumentAnalytics>;
  byKillzone: Record<string, InstrumentAnalytics>;
  byMarket?: {
    forex: MarketMetrics;
    futures: MarketMetrics;
  };
  marketFilter?: 'all' | 'forex' | 'futures';
  resetAt: string | null;
  scope: 'since_reset' | 'all_time';
  strategyId: string;
  dateRange?: {
    start: string | null;
    end: string | null;
  };
}

export interface PhaseCount {
  scanning: number;
  candidate: number;
  validated: number;
  entryReady: number;
  rejected: number;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 15_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function useExclusiveSignals() {
  const [signals, setSignals] = useState<EdgeSetup[]>([]);
  const [historySignals, setHistorySignals] = useState<EdgeSetup[]>([]);
  const [outcomes, setOutcomes] = useState<any[]>([]);
  const [telemetry, setTelemetry] = useState<StateMachineTelemetry[]>([]);
  const [analytics, setAnalytics] = useState<ExclusiveAnalytics | null>(null);
  const [phaseCount, setPhaseCount] = useState<PhaseCount>({ scanning: 0, candidate: 0, validated: 0, entryReady: 0, rejected: 0 });
  const [analyticsScope, setAnalyticsScope] = useState<'baseline' | 'all_time'>('baseline');
  const [marketFilter, setMarketFilter] = useState<'all' | 'forex' | 'futures'>('all');
  const [loading, setLoading] = useState(true);
  const [archiveLoading, setArchiveLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [continuousScanEnabled, setContinuousScanEnabled] = useState<boolean>(true);
  const [togglingContinuousScan, setTogglingContinuousScan] = useState(false);
  const [propGuards, setPropGuards] = useState<{
    newsBlackoutEnabled: boolean;
    newsWindowMinutes: number;
    futuresFlattenEnabled: boolean;
  }>({
    newsBlackoutEnabled: false,
    newsWindowMinutes: 15,
    futuresFlattenEnabled: false,
  });
  const [savingPropGuards, setSavingPropGuards] = useState(false);
  const activeSignalSignatureRef = useRef<string | null>(null);
  const lastArchiveFetchAtRef = useRef<number>(0);

  const fetchArchive = useCallback(async () => {
    try {
      const headers = {
        'Content-Type': 'application/json',
        'x-user-role': 'super_admin'
      };

      const [analyticsRes, historyRes, outcomesRes] = await Promise.all([
        fetchWithTimeout(`${API_BASE}/api/super-admin/exclusive-signals/analytics?scope=${analyticsScope}&market=${marketFilter}`, { headers }),
        fetchWithTimeout(`${API_BASE}/api/super-admin/exclusive-signals/history`, { headers }),
        fetchWithTimeout(`${API_BASE}/api/super-admin/exclusive-signals/outcomes?market=${marketFilter}`, { headers })
      ]);

      const failures: string[] = [];
      if (analyticsRes.ok) {
        const data = await analyticsRes.json();
        if (data.analytics) setAnalytics(data.analytics);
      } else {
        failures.push(`analytics (HTTP ${analyticsRes.status})`);
      }
      if (historyRes.ok) {
        const data = await historyRes.json();
        setHistorySignals(data.signals || []);
      } else {
        failures.push(`history (HTTP ${historyRes.status})`);
      }
      if (outcomesRes.ok) {
        const data = await outcomesRes.json();
        setOutcomes(data.outcomes || []);
      } else {
        failures.push(`calendar outcomes (HTTP ${outcomesRes.status})`);
      }
      if (failures.length > 0) {
        setError(`Failed to load Elite Fractal ${failures.join(', ')}. Your saved data is safe in the database — please retry.`);
      } else {
        setError(null);
      }
      lastArchiveFetchAtRef.current = Date.now();
    } catch (err: any) {
      const isTimeout = err?.name === 'AbortError';
      setError(
        isTimeout
          ? 'Elite Fractal API timed out (server is unresponsive). Your saved data is safe in the database — please retry once the backend restarts.'
          : 'Unable to reach the backend server. Your saved data is safe in the database — please retry.'
      );
      console.warn('ExclusiveSignals: archive fetch error', err);
    } finally {
      setArchiveLoading(false);
    }
  }, [analyticsScope, marketFilter]);

  const fetchLive = useCallback(async (syncArchiveOnChange = true) => {
    try {
      const headers = {
        'Content-Type': 'application/json',
        'x-user-role': 'super_admin'
      };

      const [signalsRes, telemetryRes, continuousScanRes, propGuardsRes] = await Promise.all([
        fetchWithTimeout(`${API_BASE}/api/super-admin/exclusive-signals`, { headers }),
        fetchWithTimeout(`${API_BASE}/api/super-admin/exclusive-signals/state-machine`, { headers }),
        fetchWithTimeout(`${API_BASE}/api/super-admin/exclusive-signals/continuous-scan`, { headers }).catch(() => null),
        fetchWithTimeout(`${API_BASE}/api/super-admin/exclusive-signals/prop-guards`, { headers }).catch(() => null)
      ]);

      if (continuousScanRes && continuousScanRes.ok) {
        const data = await continuousScanRes.json();
        if (typeof data.enabled === 'boolean') setContinuousScanEnabled(data.enabled);
      }
      if (propGuardsRes && propGuardsRes.ok) {
        const g = await propGuardsRes.json();
        setPropGuards({
          newsBlackoutEnabled: Boolean(g.newsBlackoutEnabled),
          newsWindowMinutes: Number(g.newsWindowMinutes || 15),
          futuresFlattenEnabled: Boolean(g.futuresFlattenEnabled),
        });
      }
      if (signalsRes.ok) {
        const data = await signalsRes.json();
        const nextSignals: EdgeSetup[] = data.signals || [];
        setSignals(nextSignals);

        const nextSig = nextSignals.map((s) => `${s.id}:${s.signal_state}`).join('|');
        const changed = activeSignalSignatureRef.current !== null && activeSignalSignatureRef.current !== nextSig;
        activeSignalSignatureRef.current = nextSig;
        if (syncArchiveOnChange && changed) {
          void fetchArchive();
        }
      } else {
        setError(`Failed to load live Elite Fractal signals (HTTP ${signalsRes.status}). Please retry.`);
      }
      if (telemetryRes.ok) {
        const data = await telemetryRes.json();
        setTelemetry(data.telemetry || []);
        if (data.byPhase) setPhaseCount(data.byPhase);
      }
      setLastUpdated(new Date().toISOString());
    } catch (err: any) {
      const isTimeout = err?.name === 'AbortError';
      setError(
        isTimeout
          ? 'Backend timed out while loading Elite Fractal data. Your saved data is safe — check Render backend status and retry.'
          : 'Unable to reach the backend server. Your saved data is safe — please retry.'
      );
      console.warn('ExclusiveSignals: live fetch error', err);
    } finally {
      setLoading(false);
    }
  }, [fetchArchive]);

  const fetchAll = useCallback(async () => {
    setError(null);
    await Promise.all([fetchLive(false), fetchArchive()]);
  }, [fetchLive, fetchArchive]);

  useEffect(() => {
    void fetchAll();
    const liveInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void fetchLive(true);
    }, 15_000);
    const archiveInterval = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void fetchArchive();
    }, 180_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void fetchLive(true);
        if (Date.now() - lastArchiveFetchAtRef.current >= 180_000) {
          void fetchArchive();
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearInterval(liveInterval);
      clearInterval(archiveInterval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [fetchAll, fetchLive, fetchArchive]);

  const triggerScan = useCallback(async (market: 'both' | 'forex' | 'futures' = 'both') => {
    setScanning(true);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/exclusive-signals/scan`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-user-role': 'super_admin'
        },
        body: JSON.stringify({ market })
      });
      const data = await res.json();
      if (res.ok) {
        await fetchAll();
        return data;
      } else {
        throw new Error(data.error || 'Scan failed');
      }
    } finally {
      setScanning(false);
    }
  }, [fetchAll]);

  const dismissSignal = useCallback(async (id: string, reason?: string) => {
    try {
      await fetch(`${API_BASE}/api/super-admin/exclusive-signals/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          'x-user-role': 'super_admin'
        },
        body: JSON.stringify({ reason: reason || 'manual_dismiss' })
      });
      await fetchAll();
    } catch (err) {
      console.warn('Dismiss signal error', err);
    }
  }, [fetchAll]);

  const resetAnalytics = useCallback(async (action: 'set_baseline' | 'clear_baseline' | 'wipe_test_data' | 'reset_all') => {
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/exclusive-signals/reset-analytics`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-user-role': 'super_admin'
        },
        body: JSON.stringify({ action })
      });
      const data = await res.json();
      await fetchAll();
      return data;
    } catch (err: any) {
      throw new Error(err.message || 'Failed to reset analytics');
    }
  }, [fetchAll]);

  const setContinuousScan = useCallback(async (enabled: boolean) => {
    setTogglingContinuousScan(true);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/exclusive-signals/continuous-scan`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'x-user-role': 'super_admin'
        },
        body: JSON.stringify({ enabled })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update continuous scan setting');
      setContinuousScanEnabled(Boolean(data.enabled));
      return data;
    } finally {
      setTogglingContinuousScan(false);
    }
  }, []);

  const updatePropGuards = useCallback(async (patch: Partial<{ newsBlackoutEnabled: boolean; newsWindowMinutes: number; futuresFlattenEnabled: boolean }>) => {
    setSavingPropGuards(true);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/exclusive-signals/prop-guards`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'x-user-role': 'super_admin'
        },
        body: JSON.stringify(patch)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update prop guards');
      setPropGuards({
        newsBlackoutEnabled: Boolean(data.newsBlackoutEnabled),
        newsWindowMinutes: Number(data.newsWindowMinutes || 15),
        futuresFlattenEnabled: Boolean(data.futuresFlattenEnabled),
      });
      return data;
    } finally {
      setSavingPropGuards(false);
    }
  }, []);

  const getExportUrl = useCallback((startDate?: string, endDate?: string, sinceReset?: boolean) => {
    const params = new URLSearchParams();
    if (startDate) params.set('start_date', startDate);
    if (endDate) params.set('end_date', endDate);
    if (sinceReset) params.set('since_reset', 'true');
    return `${API_BASE}/api/super-admin/exclusive-signals/export?${params.toString()}`;
  }, []);

  return {
    signals,
    historySignals,
    outcomes,
    telemetry,
    analytics,
    phaseCount,
    analyticsScope,
    setAnalyticsScope,
    marketFilter,
    setMarketFilter,
    loading,
    archiveLoading,
    error,
    scanning,
    lastUpdated,
    refetch: fetchAll,
    triggerScan,
    dismissSignal,
    resetAnalytics,
    getExportUrl,
    continuousScanEnabled,
    togglingContinuousScan,
    setContinuousScan,
    propGuards,
    savingPropGuards,
    updatePropGuards
  };
}

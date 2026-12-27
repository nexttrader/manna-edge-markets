import React, { useState, useEffect, useCallback } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import './Dashboard.css';
import { DashboardHeader } from '../components/DashboardHeader';
import { SetupCard } from '../components/SetupCard';
import { SetupChartModal } from '../components/SetupChartModal';
import { prefetchDashboardSetups, prefetchSetupChart } from '../utils/chartDataCache';
import { useSetups } from '../hooks/useSetups';
import { useWatchlist } from '../hooks/useWatchlist';
import { NewsWarningBanner } from '../components/NewsWarningBanner';
import { EarlyScanNewsBanner } from '../components/EarlyScanNewsBanner';
import { MarketClosedBanner } from '../components/MarketClosedBanner';
import { TrialWelcomeBanner } from '../components/TrialWelcomeBanner';
import { FaqModal } from '../components/FaqModal';
import { AssetDecisionMatrix } from '../components/AssetDecisionMatrix';
import { PositionCalculatorModal } from '../components/PositionCalculatorModal';
import { RunnersPanel } from '../components/RunnersPanel';
import { CoachesPicksPanel } from '../components/CoachesPicksPanel';
import { useCoachPicks } from '../hooks/useCoachPicks';
import type { EdgeSetup } from '../types';

type MarketFilter = 'all' | 'futures' | 'forex' | 'watchlist';
type StateFilter = 'all' | 'active' | 'awaiting_entry' | 'in_zone' | 'runner' | 'resolved' | 'invalidated';
type BiasFilter = 'all' | 'long' | 'short';
type OrderTypeFilter = 'all' | 'market' | 'limit';
type StrategyFilter = 'all' | 'sentinel_v2' | 'manna_snd';
type SortOption = 'conviction' | 'newest' | 'live_rr' | 'closest_entry';

import { useAuth } from '../context/AuthContext';
import { useMaintenance } from '../context/MaintenanceContext';
import { ClientMaintenanceBanner } from '../components/ClientMaintenanceBanner';
import { MockMaintenanceSignalCard } from '../components/MockMaintenanceSignalCard';
import { SessionScanCountdown } from '../components/SessionScanCountdown';
import { ResearchBanner } from '../components/ResearchBanner';
import { useTaggedSignals } from '../hooks/useTaggedSignals';
import {
  resolveEdgeFinderInstrument,
  useConfluenceAnalyticsAccess,
  useEdgeFinderAccess,
} from '../hooks/useEdgeFinder';
import {
  type DeskSignalEntry,
  useAllDeskSignals,
  useEdgeFinderBridgeAccess,
  useEdgeFinderWatchlist,
} from '../hooks/useEdgeFinderBridge';
import { EdgeFinderWatchlistStrip } from '../components/edge-finder/EdgeFinderWatchlistStrip';
import { ConfluencePerformanceTracker } from '../components/edge-finder/ConfluencePerformanceTracker';
import { ExpandableCalendar } from '../components/ExpandableCalendar';
import { API_BASE } from '../config';
import { useStrategies } from '../hooks/useAdmin';
import { useRecordWall } from '../hooks/useRecordWall';
import {
  type DashboardStyleTab,
  type SwingPairMode,
  useMtfStyleSetups
} from '../hooks/useMtfSignals';
// ── localStorage helpers ──────────────────────────────────────────────────────
const LS_KEY = 'manna_dashboard_filters';

function loadFilters() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function saveFilters(filters: object) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(filters)); } catch { /* ignore */ }
}

export const Dashboard: React.FC = () => {
  const { user, isImpersonating, effectiveRole } = useAuth();
  const { maintenance } = useMaintenance();
  const isClientView = effectiveRole !== 'admin' && effectiveRole !== 'super_admin';
  const showMaintenanceLock = maintenance.enabled && isClientView;

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  const isSuperAdmin = effectiveRole === 'super_admin' && !isImpersonating;
  const isAdmin = effectiveRole === 'admin' || effectiveRole === 'super_admin';

  const { setups, runnerSetups, allRunnerSetups, loading, refetch } = useSetups();
  const coachPicks = useCoachPicks();
  const { watchlistIds, toggleWatchlist, isWatchlisted } = useWatchlist();
  const { isTagged, toggleTag } = useTaggedSignals();
  const { canAccessEdgeFinder } = useEdgeFinderAccess();
  const { canAccessConfluenceAnalytics } = useConfluenceAnalyticsAccess();
  const { canAccessBridge } = useEdgeFinderBridgeAccess();
  const {
    watchlist: efWatchlist,
    removeAsset: removeEfWatchlistAsset,
  } = useEdgeFinderWatchlist();
  const {
    signalsByEdgeSymbol: allDeskSignalsByEdgeSymbol,
  } = useAllDeskSignals(canAccessEdgeFinder && canAccessBridge && efWatchlist.length > 0);
  const [searchParams, setSearchParams] = useSearchParams();
  const [efSymbolFilter, setEfSymbolFilter] = useState<string | null>(null);
  const [highlightedSetupId, setHighlightedSetupId] = useState<string | null>(null);
  const { isAvailable: hasRecordWall, data: recordWallData } = useRecordWall();
  const [showConfluenceLab, setShowConfluenceLab] = useState(false);
  const { strategies: visibleStrategies } = useStrategies();

  const [styleTab, setStyleTab] = useState<DashboardStyleTab>('intraday');
  const [swingMode, setSwingMode] = useState<SwingPairMode>('d1_h4');
  const mtfDesk = useMtfStyleSetups(styleTab, swingMode);


  // ── Load persisted filter preferences from localStorage ──────────────────
  const saved = loadFilters();
  const [marketFilter, setMarketFilter] = useState<MarketFilter>(saved?.marketFilter ?? 'all');
  const [stateFilter, setStateFilter] = useState<StateFilter>(saved?.stateFilter ?? 'all');
  const [biasFilter, setBiasFilter] = useState<BiasFilter>(saved?.biasFilter ?? 'all');
  const [orderTypeFilter, setOrderTypeFilter] = useState<OrderTypeFilter>(saved?.orderTypeFilter ?? 'all');
  const [strategyFilter, setStrategyFilter] = useState<StrategyFilter>(saved?.strategyFilter ?? 'all');
  const [sortBy, setSortBy] = useState<SortOption>(saved?.sortBy ?? 'conviction');
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [showFaq, setShowFaq] = useState(false);
  const [calcSetup, setCalcSetup] = useState<EdgeSetup | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [showCompareTray, setShowCompareTray] = useState(false);
  const [compareModalPair, setCompareModalPair] = useState<{ left: EdgeSetup; right: EdgeSetup } | null>(null);
  const [coachChartSetup, setCoachChartSetup] = useState<EdgeSetup | null>(null);
  const [liveBuilderSetup, setLiveBuilderSetup] = useState<EdgeSetup | null>(null);
  const [clientCalendarVisible, setClientCalendarVisible] = useState<boolean>(false);
  const [clientCalendarData, setClientCalendarData] = useState<{ outcomes: any[]; mtfOutcomes: any[] }>({
    outcomes: [],
    mtfOutcomes: []
  });

  useEffect(() => {
    let cancelled = false;
    fetch(`${API_BASE}/api/edge-finder/calendar-visibility`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.visibility) {
          setClientCalendarVisible(Boolean(data.visibility.clients));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!clientCalendarVisible) return;
    let cancelled = false;
    fetch(`${API_BASE}/api/admin/analytics?strategy_id=manna_snd`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then(async (an) => {
        if (cancelled) return;
        let mtfOutcomes = Array.isArray(an?.mtfOutcomes) ? an.mtfOutcomes : null;
        if (mtfOutcomes === null) {
          const mtf = await fetch(`${API_BASE}/api/mtf-signals/outcomes`)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null);
          mtfOutcomes = Array.isArray(mtf?.outcomes) ? mtf.outcomes : [];
        }
        if (cancelled) return;
        setClientCalendarData({
          outcomes: Array.isArray(an?.recentOutcomes) ? an.recentOutcomes : [],
          mtfOutcomes
        });
      });
    return () => {
      cancelled = true;
    };
  }, [clientCalendarVisible]);

  // Deep-link support from EdgeFinder Pro (?desk=scalp|intraday|swing&swingMode=...&highlight=<setupId>)
  useEffect(() => {
    const deskParam = searchParams.get('desk') as DashboardStyleTab | null;
    const swingParam = searchParams.get('swingMode') as SwingPairMode | null;
    const highlightParam = searchParams.get('highlight');
    if (!deskParam && !swingParam && !highlightParam) return;

    if (deskParam === 'scalp' || deskParam === 'intraday' || deskParam === 'swing') {
      setStyleTab(deskParam);
    }
    if (swingParam === 'd1_h4' || swingParam === 'h4_h1') {
      setSwingMode(swingParam);
    }
    if (highlightParam) {
      setHighlightedSetupId(highlightParam);
      setMarketFilter('all');
      setStateFilter('all');
      setBiasFilter('all');
      setOrderTypeFilter('all');
      setStrategyFilter('all');
      setEfSymbolFilter(null);
    }
    const cleaned = new URLSearchParams(searchParams);
    cleaned.delete('desk');
    cleaned.delete('swingMode');
    cleaned.delete('highlight');
    setSearchParams(cleaned, { replace: true });
  }, [searchParams, setSearchParams]);

  // Smoothly scroll to & pulse highlighted setup card when available in DOM
  useEffect(() => {
    if (!highlightedSetupId) return;
    const el = document.getElementById(`setup-card-${highlightedSetupId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const timer = window.setTimeout(() => setHighlightedSetupId(null), 5000);
    return () => window.clearTimeout(timer);
  }, [highlightedSetupId, styleTab, swingMode, setups.length, mtfDesk.setups.length]);

  const handleSelectEfWatchlistSignal = useCallback((entry: DeskSignalEntry) => {
    if (entry.desk !== styleTab) {
      setStyleTab(entry.desk);
    }
    if (entry.desk === 'swing' && entry.swingMode && entry.swingMode !== swingMode) {
      setSwingMode(entry.swingMode);
    }
    setMarketFilter('all');
    setStateFilter('all');
    setBiasFilter('all');
    setOrderTypeFilter('all');
    setStrategyFilter('all');
    setEfSymbolFilter((prev) => (prev === entry.edgeFinderSymbol ? null : entry.edgeFinderSymbol));
    setHighlightedSetupId(entry.setup.id);
  }, [styleTab, swingMode]);

  // ── Persist filter changes to localStorage ───────────────────────────────
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const updateFilter = (setter: React.Dispatch<React.SetStateAction<any>>, key: string, value: unknown) => {
    setter(value as any);
    const current = loadFilters() || {};
    saveFilters({ ...current, [key]: value });
  };

  const safeSetups = Array.isArray(setups) ? setups : [];
  const safeRunners = Array.isArray(runnerSetups) ? runnerSetups : [];
  const safeAllRunners = Array.isArray(allRunnerSetups) && allRunnerSetups.length > 0 ? allRunnerSetups : safeRunners;
  const safeMtfSetups = Array.isArray(mtfDesk.setups) ? mtfDesk.setups : [];
  const safeMtfRunners = Array.isArray(mtfDesk.runnerSetups) ? mtfDesk.runnerSetups : [];
  const safeMtfPast = Array.isArray(mtfDesk.pastSetups) ? mtfDesk.pastSetups : [];

  const baseDeskSetups =
    styleTab === 'intraday'
      ? (stateFilter === 'runner'
          ? [...safeSetups, ...safeRunners.filter(r => !safeSetups.some(s => s.id === r.id))]
          : safeSetups)
      : (stateFilter === 'runner'
          ? [...safeMtfSetups, ...safeMtfRunners.filter(r => !safeMtfSetups.some(s => s.id === r.id))]
          : (stateFilter === 'resolved' || stateFilter === 'invalidated')
            ? safeMtfPast
            : safeMtfSetups);
  const activeLoading = styleTab === 'intraday' ? loading : mtfDesk.loading;
  const allAvailableSetups = baseDeskSetups;
  const safeWatchlist = Array.isArray(watchlistIds) ? watchlistIds : [];

  // Filter Logic
  const filteredSetups = allAvailableSetups.filter(setup => {
    if (!setup) return false;
    const market = (setup.market || 'futures').toLowerCase();
    const stateStr = (setup.signal_state || setup.state || 'awaiting_entry').toLowerCase();
    const biasStr = (setup.bias || 'long').toLowerCase();
    const stratId = (setup.strategy_id || 'sentinel_v2').toLowerCase();
    const currentPrice = setup.current_price;
    const entryLow = setup.entry_zone_low ?? setup.levels?.entryMin ?? 0;
    const entryHigh = setup.entry_zone_high ?? setup.levels?.entryMax ?? 0;
    const isInZone = Boolean(currentPrice && currentPrice >= entryLow && currentPrice <= entryHigh);

    // 0. EdgeFinder Watchlist Ticker Strip Filter (when a ticker chip is selected)
    if (efSymbolFilter) {
      if (resolveEdgeFinderInstrument(setup.instrument) !== efSymbolFilter) return false;
    }

    // 1. Market / Watchlist Filter
    if (marketFilter === 'watchlist') {
      if (!safeWatchlist.includes(setup.id)) return false;
    } else if (marketFilter !== 'all' && market !== marketFilter) {
      return false;
    }

    // 2. State Filter
    if (stateFilter === 'in_zone') {
      if (!isInZone || (stateStr !== 'active' && stateStr !== 'awaiting_entry')) return false;
    } else if (stateFilter === 'invalidated') {
      if (stateStr !== 'invalidated' && stateStr !== 'superseded') return false;
    } else if (stateFilter !== 'all' && stateStr !== stateFilter) {
      return false;
    }

    // 3. Bias Filter
    if (biasFilter !== 'all' && biasStr !== biasFilter) return false;

    // 4. Order Type Filter
    const isLimit = setup.order_type === 'limit' || Boolean(setup.entry_zone_low && setup.entry_zone_high);
    const orderTypeStr = isLimit ? 'limit' : 'market';
    if (orderTypeFilter !== 'all' && orderTypeStr !== orderTypeFilter) return false;

    // 5. Strategy Tier Filter (applies to Intraday production models)
    if (styleTab === 'intraday' && strategyFilter !== 'all') {
      if (strategyFilter === 'sentinel_v2') {
        const isEliteSetup = stratId === 'sentinel_v2' || stratId === 'manna_elite' || stratId === 'manna_elite_v1_2' || stratId === 'manna_basic';
        if (!isEliteSetup) return false;
      } else if (strategyFilter === 'manna_snd') {
        if (stratId !== 'manna_snd') return false;
      }
    }

    return true;
  });

  // Sorting Logic
  const sortedSetups = [...filteredSetups].sort((a, b) => {
    if (sortBy === 'conviction') {
      return (b.conviction_score || b.conviction || 0) - (a.conviction_score || a.conviction || 0);
    }
    if (sortBy === 'newest') {
      return new Date(b.created_at || b.createdAt || 0).getTime() - new Date(a.created_at || a.createdAt || 0).getTime();
    }
    if (sortBy === 'live_rr') {
      return (b.unrealizedR || 0) - (a.unrealizedR || 0);
    }
    if (sortBy === 'closest_entry') {
      const aCurrent = a.current_price || 0;
      const aMid = a.entry_zone_mid || ((a.entry_zone_low || 0) + (a.entry_zone_high || 0)) / 2;
      const aDist = aCurrent > 0 ? Math.abs(aCurrent - aMid) : 999999;

      const bCurrent = b.current_price || 0;
      const bMid = b.entry_zone_mid || ((b.entry_zone_low || 0) + (b.entry_zone_high || 0)) / 2;
      const bDist = bCurrent > 0 ? Math.abs(bCurrent - bMid) : 999999;

      return aDist - bDist;
    }
    return 0;
  });

  const watchlistCount = allAvailableSetups.filter(s => watchlistIds.includes(s.id)).length;
  const futuresCount = allAvailableSetups.filter(s => (s.market || '').toLowerCase() === 'futures').length;
  const forexCount = allAvailableSetups.filter(s => (s.market || '').toLowerCase() === 'forex').length;

  // Quietly pre-warm the top visible active setups' default chart timeframes so Live Chart opens instantly
  const prefetchKey = sortedSetups.slice(0, 6).map((s) => `${s.id}:${s.instrument}`).join('|');
  useEffect(() => {
    if (sortedSetups.length > 0) {
      prefetchDashboardSetups(sortedSetups, 6);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefetchKey]);

  const compareSetupA = compareIds[0]
    ? allAvailableSetups.find((s) => s.id === compareIds[0]) || null
    : null;
  const compareSetupB = compareIds[1]
    ? allAvailableSetups.find((s) => s.id === compareIds[1]) || null
    : null;

  const handleToggleCompare = useCallback((setup: EdgeSetup) => {
    setShowCompareTray(true);
    setCompareIds((prev) => {
      if (prev.includes(setup.id)) {
        return prev.filter((id) => id !== setup.id);
      }
      if (prev.length < 2) {
        return [...prev, setup.id];
      }
      // Replace slot B with newly selected signal for quick cycling
      return [prev[0], setup.id];
    });
  }, []);

  const handleOpenDualChart = useCallback(() => {
    const first = compareSetupA || sortedSetups[0];
    const second = compareSetupB || sortedSetups.find((s) => s.id !== first?.id) || first;
    if (!first || !second) return;
    prefetchSetupChart(first);
    prefetchSetupChart(second);
    setCompareModalPair({ left: first, right: second });
  }, [compareSetupA, compareSetupB, sortedSetups]);

  const handleLaunchLiveSignalChart = useCallback((instrument: string, market: 'futures' | 'forex') => {
    const existing = allAvailableSetups.find((s) => s.instrument.toUpperCase() === instrument.toUpperCase());
    if (existing) {
      prefetchSetupChart(existing);
      setLiveBuilderSetup(existing);
      return;
    }
    const draftSetup: EdgeSetup = {
      id: `coach_draft_${instrument.replace(/[^A-Z0-9]/gi, '_')}_${Date.now()}`,
      instrument,
      market,
      bias: 'long',
      signal_state: 'awaiting_entry',
      killzone_origin: 'ny_am',
      strategy_id: 'coach_live',
      entry_zone_low: 0,
      entry_zone_high: 0,
      entry_zone_mid: 0,
      stop: 0,
      tp1: 0,
      metadata: JSON.stringify({ source: 'coach_draft', entry_timeframe: '15m' }),
    };
    prefetchSetupChart(draftSetup);
    setLiveBuilderSetup(draftSetup);
  }, [allAvailableSetups]);

  const handleSignalPublished = useCallback(() => {
    refetch();
    coachPicks.refetch();
  }, [refetch, coachPicks]);

  const resetFilters = () => {
    setMarketFilter('all');
    setStateFilter('all');
    setBiasFilter('all');
    setOrderTypeFilter('all');
    setStrategyFilter('all');
    setSortBy('conviction');
    setEfSymbolFilter(null);
    saveFilters({});
  };

  const hasActiveFilter = marketFilter !== 'all' || stateFilter !== 'all' || biasFilter !== 'all' || orderTypeFilter !== 'all' || strategyFilter !== 'all' || sortBy !== 'conviction' || efSymbolFilter !== null;

  return (
    <div className={`dashboard style-theme-${styleTab}`}>
      <EarlyScanNewsBanner />
      <NewsWarningBanner />
      <DashboardHeader setups={setups} />
      
      <main className="container dashboard-main">
        <TrialWelcomeBanner />
        <MarketClosedBanner />


        {showMaintenanceLock && <ClientMaintenanceBanner />}

        {/* Combined 2-Column Compact Widgets Strip (Side-by-Side when Collapsed, Full Width on Expand) */}
        {!showMaintenanceLock && (
          <div className="dashboard-top-widgets">
            <AssetDecisionMatrix
              rawSetups={safeSetups}
              onOpenCalculator={(s) => setCalcSetup(s)}
            />
            <RunnersPanel
              runnerSetups={safeAllRunners}
              loading={loading}
              autoExpand={stateFilter === 'runner'}
            />
            <CoachesPicksPanel
              picks={coachPicks.picks}
              tradingDay={coachPicks.tradingDay}
              loading={coachPicks.loading}
              isAdmin={isAdmin}
              supportedInstruments={coachPicks.supportedInstruments}
              onOpenChart={(s) => {
                prefetchSetupChart(s);
                setCoachChartSetup(s);
              }}
              onOpenSideBySide={(left, right) => {
                prefetchSetupChart(left);
                prefetchSetupChart(right);
                setCompareModalPair({ left, right });
              }}
              onLaunchLiveSignalChart={isAdmin ? handleLaunchLiveSignalChart : undefined}
              onRemovePick={isAdmin ? coachPicks.removeCoachPick : undefined}
              onClearAll={isAdmin ? coachPicks.clearCoachPicks : undefined}
            />
            {(canAccessEdgeFinder || canAccessConfluenceAnalytics || hasRecordWall) && (
              <div className="dashboard-tools-strip" role="region" aria-label="Research and Analytics Tools">
                {canAccessEdgeFinder && (
                  <Link
                    to="/edge-finder"
                    className="dashboard-tool-tile is-gold"
                  >
                    <span className="tool-tile-lead">
                      <span className="tool-tile-icon is-gold" aria-hidden="true">
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                          <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.4" />
                          <polygon points="10.8,5.2 9.1,9.1 5.2,10.8 6.9,6.9" fill="currentColor" />
                        </svg>
                      </span>
                      <span className="tool-tile-copy">
                        <span className="tool-tile-title-row">
                          <span className="tool-tile-title font-mono">EDGEFINDER PRO</span>
                          <span className="tool-tile-tag is-gold font-mono">INSTITUTIONAL MATRIX</span>
                        </span>
                        <span className="tool-tile-sub">
                          Macro fundamentals, COT positioning, retail sentiment &amp; confluence scorecards
                        </span>
                      </span>
                    </span>
                    <span className="tool-tile-action is-gold font-mono">
                      Launch <span className="dashboard-ef-cta-arrow" aria-hidden="true">→</span>
                    </span>
                  </Link>
                )}

                {canAccessConfluenceAnalytics && (
                  <button
                    type="button"
                    onClick={() => setShowConfluenceLab((prev) => !prev)}
                    className={`dashboard-tool-tile is-emerald${showConfluenceLab ? ' is-open' : ''}`}
                    aria-expanded={showConfluenceLab}
                  >
                    <span className="tool-tile-lead">
                      <span className="tool-tile-icon is-emerald" aria-hidden="true">
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                          <path d="M2.5 13.5h11M4.5 11V7.5M8 11V4.5M11.5 11V6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                        </svg>
                      </span>
                      <span className="tool-tile-copy">
                        <span className="tool-tile-title-row">
                          <span className="tool-tile-title font-mono">CONFLUENCE LAB</span>
                          <span className="tool-tile-tag is-emerald font-mono">LIVE AUDIT</span>
                        </span>
                        <span className="tool-tile-sub">
                          Win rates by 3/3 TF alignment, EdgeFinder agreement &amp; historical audit
                        </span>
                      </span>
                    </span>
                    <span className="tool-tile-action is-emerald font-mono">
                      {showConfluenceLab ? 'Hide Lab ▲' : 'Open Lab ▾'}
                    </span>
                  </button>
                )}

                {isSuperAdmin && hasRecordWall && (
                  <Link
                    to="/record-wall"
                    className="dashboard-tool-tile is-cyan"
                  >
                    <span className="tool-tile-lead">
                      <span className="tool-tile-icon is-cyan" aria-hidden="true">
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                          <path d="M3 13h10M4 13V6.5M8 13V6.5M12 13V6.5M2.5 6.5L8 3l5.5 3.5H2.5Z" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </span>
                      <span className="tool-tile-copy">
                        <span className="tool-tile-title-row">
                          <span className="tool-tile-title font-mono">RECORD WALL</span>
                          <span className="tool-tile-tag is-cyan font-mono">
                            {recordWallData?.publishedDayCount ?? 0} VERIFIED DAYS
                          </span>
                        </span>
                        <span className="tool-tile-sub">
                          Daily audited trade ledger, realized R outcomes &amp; CSV exports
                        </span>
                      </span>
                    </span>
                    <span className="tool-tile-action is-cyan font-mono">
                      View <span className="dashboard-ef-cta-arrow" aria-hidden="true">→</span>
                    </span>
                  </Link>
                )}
              </div>
            )}
          </div>
        )}

        {!showMaintenanceLock && canAccessConfluenceAnalytics && showConfluenceLab && (
          <div style={{ marginBottom: '18px' }}>
            <ConfluencePerformanceTracker compact />
          </div>
        )}

        {/* Separate Multi-Timeframe Trading Style Tabs (Scalping / Intraday / Swing) */}
        <section className="style-desk-bar glass-card font-mono" aria-label="Trading Style Desks">
          <div className="style-desk-tabs" role="tablist" aria-label="Trading Style Timeframe Desks">
            <button
              type="button"
              role="tab"
              aria-selected={styleTab === 'scalp'}
              className={`style-desk-tab style-tab-scalp ${styleTab === 'scalp' ? 'is-active' : ''}`}
              onClick={() => setStyleTab('scalp')}
            >
              <span className="style-desk-logo" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M13 2L4.5 13.5H11.5L10.5 22L19.5 10.5H12.5L13 2Z" />
                </svg>
              </span>
              <span className="style-desk-text">
                <span className="style-desk-heading">
                  <span className="style-desk-name">Scalping</span>
                  <span className="style-tf-chip">15M · 5M</span>
                  <span
                    className="style-beta-badge"
                    tabIndex={0}
                    role="note"
                    aria-label="Beta mode: Scalping is still in testing mode while we fine-tune speed, stops, and filters. Always double-check before trading."
                    title="Still in testing mode — we are fine-tuning fast entries, stops, and filters. Always double-check before trading."
                    onClick={(e) => e.stopPropagation()}
                  >
                    BETA MODE <span className="beta-info-dot" aria-hidden="true">?</span>
                    <span className="style-beta-tooltip" role="tooltip">
                      Still in testing mode — we&apos;re still fine-tuning fast entries, stops, and filters. Trade cautiously and double-check setups.
                    </span>
                  </span>
                </span>
                <span className="style-desk-sub">Fast Momentum</span>
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={styleTab === 'intraday'}
              className={`style-desk-tab style-tab-intraday ${styleTab === 'intraday' ? 'is-active' : ''}`}
              onClick={() => setStyleTab('intraday')}
            >
              <span className="style-desk-logo" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="8.5" />
                  <path d="M12 7.5V12L15.2 13.8" />
                  <path d="M12 2V3.8M12 20.2V22M2 12H3.8M20.2 12H22" />
                </svg>
              </span>
              <span className="style-desk-text">
                <span className="style-desk-heading">
                  <span className="style-desk-name">Intraday</span>
                  <span className="style-tf-chip">1H · 15M</span>
                </span>
                <span className="style-desk-sub">Session Structure</span>
              </span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={styleTab === 'swing'}
              className={`style-desk-tab style-tab-swing ${styleTab === 'swing' ? 'is-active' : ''}`}
              onClick={() => setStyleTab('swing')}
            >
              <span className="style-desk-logo" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 17L8.5 11.5L12.5 15L21 6.5" />
                  <path d="M16 6.5H21V11.5" />
                  <path d="M3 20.5H21" />
                </svg>
              </span>
              <span className="style-desk-text">
                <span className="style-desk-heading">
                  <span className="style-desk-name">Swing</span>
                  <span className="style-tf-chip">{swingMode === 'd1_h4' ? 'D1 · 4H' : '4H · 1H'}</span>
                  <span
                    className="style-beta-badge"
                    tabIndex={0}
                    role="note"
                    aria-label="Beta mode: Swing trading is still in testing mode while we fine-tune multi-day timing and stops. Always double-check before trading."
                    title="Still in testing mode — we are fine-tuning multi-day entries, stops, and filters. Always double-check before trading."
                    onClick={(e) => e.stopPropagation()}
                  >
                    BETA MODE <span className="beta-info-dot" aria-hidden="true">?</span>
                    <span className="style-beta-tooltip" role="tooltip">
                      Still in testing mode — we&apos;re still fine-tuning multi-day timing, stops, and filters. Trade cautiously and double-check setups.
                    </span>
                  </span>
                </span>
                <span className="style-desk-sub">Multi-Day Macro</span>
              </span>
            </button>
          </div>

          <div className="style-desk-meta">
            {styleTab === 'swing' && (
              <div className="swing-pair-toggle" role="group" aria-label="Swing Timeframe Pair">
                <button
                  type="button"
                  className={`swing-pair-btn ${swingMode === 'd1_h4' ? 'is-active' : ''}`}
                  onClick={() => setSwingMode('d1_h4')}
                >
                  Daily + 4H
                </button>
                <button
                  type="button"
                  className={`swing-pair-btn ${swingMode === 'h4_h1' ? 'is-active' : ''}`}
                  onClick={() => setSwingMode('h4_h1')}
                >
                  4H + 1H
                </button>
              </div>
            )}

            {styleTab !== 'intraday' ? (
              <button
                type="button"
                className="advanced-filters-toggle font-mono"
                onClick={mtfDesk.refreshDesk}
                disabled={mtfDesk.loading}
              >
                {mtfDesk.loading ? 'Syncing...' : '⟳ Refresh'}
              </button>
            ) : (
              <span className="style-isolated-pill is-live">
                H1 Structure + 15M Entry
              </span>
            )}
          </div>
        </section>

        {/* EdgeFinder Pro Synced Watchlist Ticker Strip (Gated by Super Admin Rollout Toggle) */}
        {!showMaintenanceLock && canAccessEdgeFinder && canAccessBridge && efWatchlist.length > 0 && (
          <EdgeFinderWatchlistStrip
            watchlist={efWatchlist}
            signalsByEdgeSymbol={allDeskSignalsByEdgeSymbol}
            activeStyleTab={styleTab}
            selectedSymbolFilter={efSymbolFilter}
            onSelectTickerSignal={handleSelectEfWatchlistSignal}
            onToggleSymbolFilter={setEfSymbolFilter}
            onRemoveTicker={removeEfWatchlistAsset}
          />
        )}

        {/* Collapsible Obsidian Command Filter Bar (Collapsed by Default) */}
        <section className={`filter-bar glass-card font-mono ${filtersExpanded ? 'is-expanded' : 'is-collapsed'}`} aria-label="Signal Filters">
          <div className="filter-collapse-header">
            <button
              type="button"
              className="filter-collapse-trigger font-mono"
              aria-expanded={filtersExpanded}
              onClick={() => setFiltersExpanded((prev) => !prev)}
            >
              <span className="filter-collapse-title">SIGNAL FILTERS</span>
              <span className="filter-summary-pill">
                {marketFilter === 'all' ? `All (${allAvailableSetups.length})` : marketFilter.toUpperCase()}
                {stateFilter !== 'all' ? ` · ${stateFilter.replace('_', ' ')}` : ''}
                {biasFilter !== 'all' ? ` · ${biasFilter.toUpperCase()}` : ''}
                {strategyFilter !== 'all' ? ` · ${strategyFilter === 'manna_snd' ? 'Manna SnD' : 'Manna Elite'}` : ''}
                {` · ${sortedSetups.length} shown`}
              </span>
            </button>

            <div className="filter-top-meta">
              {sortedSetups.length >= 2 && (
                <button
                  type="button"
                  className={`compare-charts-trigger font-mono${showCompareTray ? ' is-active' : ''}`}
                  aria-pressed={showCompareTray}
                  onClick={() => {
                    setShowCompareTray((prev) => !prev);
                  }}
                  title="Select any two signals to view side-by-side on the live chart"
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <rect x="1.75" y="2.5" width="12.5" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.5" />
                    <path d="M8 2.5V13.5" stroke="currentColor" strokeWidth="1.5" />
                  </svg>
                  <span>Side-by-Side Charts</span>
                  {compareIds.length > 0 && <span className="compare-count-pill">{compareIds.length}/2</span>}
                </button>
              )}
              <div className="auto-refresh" title="Auto-refreshing live signals every 5 seconds">
                <span className="refresh-dot" />
                <span>LIVE · 5s Poll</span>
              </div>
              {hasActiveFilter && (
                <button type="button" className="reset-filters-btn" onClick={resetFilters} title="Reset all filters">
                  Reset
                </button>
              )}
              <button
                type="button"
                className="advanced-filters-toggle font-mono"
                aria-expanded={filtersExpanded}
                onClick={() => setFiltersExpanded((prev) => !prev)}
              >
                {filtersExpanded ? 'Hide Filters ▲' : 'Filters ▾'}
              </button>
            </div>
          </div>

          {filtersExpanded && (
            <>
              <div className="filter-top-row filter-expanded-divider">
                {/* Primary Market & Watchlist Segmented Tabs */}
                <div className="tabs" role="tablist" aria-label="Market Categories">
                  <button
                    type="button"
                    className={`tab ${marketFilter === 'all' ? 'active' : ''}`}
                    onClick={() => updateFilter(setMarketFilter, 'marketFilter', 'all')}
                  >
                    <span>All Markets</span>
                    <span className="tab-count">{allAvailableSetups.length}</span>
                  </button>
                  <button
                    type="button"
                    className={`tab ${marketFilter === 'futures' ? 'active' : ''}`}
                    onClick={() => updateFilter(setMarketFilter, 'marketFilter', 'futures')}
                  >
                    <span>Futures</span>
                    <span className="tab-count">{futuresCount}</span>
                  </button>
                  <button
                    type="button"
                    className={`tab ${marketFilter === 'forex' ? 'active' : ''}`}
                    onClick={() => updateFilter(setMarketFilter, 'marketFilter', 'forex')}
                  >
                    <span>Forex</span>
                    <span className="tab-count">{forexCount}</span>
                  </button>
                  <button
                    type="button"
                    className={`tab tab-watchlist ${marketFilter === 'watchlist' ? 'active' : ''}`}
                    onClick={() => updateFilter(setMarketFilter, 'marketFilter', 'watchlist')}
                  >
                    <span>★ Watchlist</span>
                    <span className="tab-count">{watchlistCount}</span>
                  </button>
                </div>
              </div>

          {filtersExpanded && (
            <>
              {/* Inline Core Filter Selects */}
              <div className="filter-controls-row">
                <div className="filter-group">
                  <label htmlFor="dash-state-filter">State</label>
                  <select
                    id="dash-state-filter"
                    value={stateFilter}
                    onChange={(e) => updateFilter(setStateFilter, 'stateFilter', e.target.value as StateFilter)}
                  >
                    <option value="all">All States</option>
                    <option value="active">Active Positions</option>
                    <option value="runner">Active Runners (TP1 Hit)</option>
                    <option value="in_zone">In Entry Zone</option>
                    <option value="awaiting_entry">Awaiting Entry</option>
                    <option value="resolved">Resolved (History)</option>
                    <option value="invalidated">Invalidated</option>
                  </select>
                </div>

                <div className="filter-group">
                  <label htmlFor="dash-bias-filter">Direction</label>
                  <select
                    id="dash-bias-filter"
                    value={biasFilter}
                    onChange={(e) => updateFilter(setBiasFilter, 'biasFilter', e.target.value as BiasFilter)}
                  >
                    <option value="all">All Directions</option>
                    <option value="long">Long Only</option>
                    <option value="short">Short Only</option>
                  </select>
                </div>

                <div className="filter-group">
                  <label htmlFor="dash-strategy-filter">Strategy</label>
                  <select
                    id="dash-strategy-filter"
                    value={strategyFilter}
                    onChange={(e) => updateFilter(setStrategyFilter, 'strategyFilter', e.target.value as StrategyFilter)}
                  >
                    <option value="all">All Strategies</option>
                    {visibleStrategies.some(s => s.id === 'sentinel_v2') && (
                      <option value="sentinel_v2">{isSuperAdmin ? 'Manna Elite v1.2 (Trade Sentinel Elite Framework)' : 'Manna Elite v1.2'}</option>
                    )}
                    {(visibleStrategies.length === 0 || visibleStrategies.some(s => s.id === 'manna_snd')) && (
                      <option value="manna_snd">Manna SnD</option>
                    )}
                  </select>
                </div>

                <div className="filter-group">
                  <label htmlFor="dash-sort-filter">Sort</label>
                  <select
                    id="dash-sort-filter"
                    value={sortBy}
                    onChange={(e) => updateFilter(setSortBy, 'sortBy', e.target.value as SortOption)}
                  >
                    <option value="conviction">Highest Conviction</option>
                    <option value="newest">Newest Discovered</option>
                    <option value="live_rr">Highest Live RR</option>
                    <option value="closest_entry">Closest to Entry Zone</option>
                  </select>
                </div>

                <button
                  type="button"
                  className="advanced-filters-toggle font-mono"
                  aria-expanded={showAdvancedFilters}
                  onClick={() => setShowAdvancedFilters(prev => !prev)}
                  title="Toggle advanced filter options"
                >
                  Order Type {showAdvancedFilters ? '▲' : '▾'}
                </button>
              </div>

              {showAdvancedFilters && (
                <div className="filter-controls-row filter-advanced-row">
                  <div className="filter-group">
                    <label htmlFor="dash-order-filter">Order Type</label>
                    <select
                      id="dash-order-filter"
                      value={orderTypeFilter}
                      onChange={(e) => updateFilter(setOrderTypeFilter, 'orderTypeFilter', e.target.value as OrderTypeFilter)}
                    >
                      <option value="all">All Orders</option>
                      <option value="market">Market Orders</option>
                      <option value="limit">Limit Orders</option>
                    </select>
                  </div>
                </div>
              )}
            </>
          )}
            </>
          )}
        </section>

        {/* Setups Display */}
        {showMaintenanceLock ? (
          <MockMaintenanceSignalCard />
        ) : activeLoading && allAvailableSetups.length === 0 ? (
          <div className="dashboard-loading glass-card font-mono">
            <span className="radar-icon animate-pulse">📡</span>{' '}
            {styleTab === 'intraday'
              ? 'Scanning killzone models & active setups...'
              : `Building ${styleTab === 'scalp' ? '15M + 5M Scalping' : `${mtfDesk.contextTf} + ${mtfDesk.entryTf} Swing`} setups...`}
          </div>
        ) : sortedSetups.length === 0 ? (
          <div className="empty-state glass-card font-mono">
            <div className="radar-icon animate-pulse">
              {marketFilter === 'watchlist' ? '⭐' : '📡'}
            </div>
            <h3>
              {marketFilter === 'watchlist' 
                ? 'Your Watchlist is Empty' 
                : allAvailableSetups.length === 0
                ? 'NO ACTIVE SIGNALS FOR THIS SESSION'
                : 'No setups match your selected filters'}
            </h3>
            <p>
              {marketFilter === 'watchlist'
                ? 'Click the ☆ Watch button on any setup card to pin it to your personal watchlist.'
                : allAvailableSetups.length === 0
                ? 'Institutional models are currently in Stand By. High-conviction entry criteria have not been met for the current session. Please wait until the next session scan.'
                : 'Try adjusting your state, market, or direction filters above.'}
            </p>

            {allAvailableSetups.length === 0 && marketFilter !== 'watchlist' && (
              <div style={{ marginTop: '16px', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '14px' }}>
                <SessionScanCountdown />
              </div>
            )}

            {hasActiveFilter && (marketFilter === 'watchlist' || allAvailableSetups.length > 0) && (
              <button className="btn-hero-secondary btn-reset-empty" onClick={resetFilters}>
                Clear All Filters
              </button>
            )}
          </div>
        ) : (
          <>
            <ResearchBanner />

            {/* Side-by-Side Dual Chart Selector Bar */}
            {showCompareTray && allAvailableSetups.length > 0 && (
              <div className="dual-compare-bar glass-card font-mono" role="region" aria-label="Select two charts to view side-by-side">
                <div className="dual-compare-slots">
                  <span className="dual-compare-title">SIDE-BY-SIDE CHARTS</span>
                  <span className="dual-compare-hint">Pick from dropdowns or click "+ Select Chart" on any two cards</span>

                  <label className="dual-slot-picker">
                    <span className="dual-slot-badge">A</span>
                    <select
                      aria-label="Select Chart A for side-by-side view"
                      value={compareSetupA?.id || ''}
                      onChange={(e) => {
                        const id = e.target.value;
                        const found = allAvailableSetups.find((s) => s.id === id);
                        if (found) prefetchSetupChart(found);
                        setCompareIds((prev) => {
                          const second = prev[1] && prev[1] !== id ? prev[1] : undefined;
                          if (!id) return second ? [second] : [];
                          return second ? [id, second] : [id];
                        });
                      }}
                    >
                      <option value="">Select Chart A…</option>
                      {allAvailableSetups.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.instrument} · {(s.bias || 'long').toUpperCase()} ({(s.signal_state || 'pending').replace('_', ' ')})
                        </option>
                      ))}
                    </select>
                  </label>

                  <span className="dual-compare-vs">vs</span>

                  <label className="dual-slot-picker">
                    <span className="dual-slot-badge">B</span>
                    <select
                      aria-label="Select Chart B for side-by-side view"
                      value={compareSetupB?.id || ''}
                      onChange={(e) => {
                        const id = e.target.value;
                        const found = allAvailableSetups.find((s) => s.id === id);
                        if (found) prefetchSetupChart(found);
                        setCompareIds((prev) => {
                          const first = prev[0] && prev[0] !== id ? prev[0] : (sortedSetups.find((s) => s.id !== id)?.id || '');
                          if (!id) return first ? [first] : [];
                          return first ? [first, id] : [id];
                        });
                      }}
                    >
                      <option value="">Select Chart B…</option>
                      {allAvailableSetups.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.instrument} · {(s.bias || 'long').toUpperCase()} ({(s.signal_state || 'pending').replace('_', ' ')})
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="dual-compare-actions">
                  <button
                    type="button"
                    className="dual-compare-launch-btn"
                    disabled={!compareSetupA || !compareSetupB}
                    onClick={handleOpenDualChart}
                    title={
                      compareSetupA && compareSetupB
                        ? `Open ${compareSetupA.instrument} and ${compareSetupB.instrument} side-by-side`
                        : 'Select two charts above or click "+ Select Chart" on any two signal cards'
                    }
                  >
                    Open Side-by-Side ({(compareSetupA ? 1 : 0) + (compareSetupB ? 1 : 0)}/2)
                  </button>
                  <button
                    type="button"
                    className="dual-compare-clear-btn"
                    onClick={() => {
                      setCompareIds([]);
                      setShowCompareTray(false);
                    }}
                  >
                    Done
                  </button>
                </div>
              </div>
            )}

            {(() => {
              const isHighRiskScalp = (s: EdgeSetup): boolean => {
                if (styleTab !== 'scalp') return false;
                try {
                  const m = typeof s.metadata === 'string' ? JSON.parse(s.metadata || '{}') : (s.metadata || {});
                  return m?.scalp_tier === 'high_risk';
                } catch {
                  return false;
                }
              };
              const topSectionSetups = styleTab === 'scalp'
                ? sortedSetups.filter((s) => !isHighRiskScalp(s))
                : sortedSetups;
              const highRiskScalps = styleTab === 'scalp'
                ? sortedSetups.filter((s) => isHighRiskScalp(s))
                : [];

              const renderCard = (setup: EdgeSetup) => {
                const compareSlot =
                  compareIds[0] === setup.id ? 'A' : compareIds[1] === setup.id ? 'B' : null;
                return (
                  <SetupCard
                    key={setup.id}
                    setup={setup}
                    availableSetups={allAvailableSetups}
                    isWatchlisted={isWatchlisted(setup.id)}
                    onToggleWatchlist={toggleWatchlist}
                    isTagged={isTagged(setup.id)}
                    onToggleTag={toggleTag}
                    compareMode={showCompareTray}
                    compareSlot={compareSlot}
                    onToggleCompare={handleToggleCompare}
                    isCoachPick={coachPicks.pickedSetupIds.has(setup.id)}
                    onToggleCoachPick={isAdmin ? coachPicks.toggleCoachPick : undefined}
                    isHighlighted={highlightedSetupId === setup.id}
                    onSignalPublished={handleSignalPublished}
                    onInvalidate={styleTab === 'intraday' ? refetch : mtfDesk.refreshDesk}
                  />
                );
              };

              return (
                <>
                  {topSectionSetups.length > 0 && (
                    <div className="setups-grid">
                      {topSectionSetups.map(renderCard)}
                    </div>
                  )}

                  {highRiskScalps.length > 0 && (
                    <section
                      className="high-risk-scalps-section"
                      style={{
                        marginTop: '28px',
                        paddingTop: '18px',
                        borderTop: '1px dashed rgba(248, 113, 113, 0.35)'
                      }}
                    >
                      <div style={{ marginBottom: '12px' }}>
                        <h3
                          className="font-mono"
                          style={{
                            margin: 0,
                            fontSize: '0.95rem',
                            fontWeight: 800,
                            color: '#fca5a5',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px'
                          }}
                        >
                          <span>⚠ HIGH-RISK SCALPS</span>
                          <span
                            style={{
                              fontSize: '0.72rem',
                              padding: '2px 8px',
                              borderRadius: '999px',
                              background: 'rgba(239, 68, 68, 0.16)',
                              border: '1px solid rgba(239, 68, 68, 0.4)'
                            }}
                          >
                            {highRiskScalps.length}
                          </span>
                        </h3>
                        <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: 'rgba(226, 232, 240, 0.78)' }}>
                          These are reversal scalps without strong daily movement yet. They stay visible here with a lower score—and if a stronger top-section scalp forms on the same pair, it automatically replaces these.
                        </p>
                      </div>
                      <div className="setups-grid">
                        {highRiskScalps.map(renderCard)}
                      </div>
                    </section>
                  )}
                </>
              );
            })()}
          </>
        )}

        {/* Simplified Client Performance Calendar — hidden by default until Super Admin turns it ON */}
        {clientCalendarVisible && (
          <div style={{ marginTop: '28px' }}>
            <ExpandableCalendar
              outcomes={clientCalendarData.outcomes}
              mtfOutcomes={clientCalendarData.mtfOutcomes}
              strategyFilter="manna_snd"
              enableStyleToggle={true}
              viewerMode="compact"
            />
          </div>
        )}
      </main>

      {showFaq && <FaqModal onClose={() => setShowFaq(false)} />}
      {calcSetup && (
        <PositionCalculatorModal
          setup={calcSetup}
          onClose={() => setCalcSetup(null)}
        />
      )}
      {compareModalPair && (
        <SetupChartModal
          setup={allAvailableSetups.find((s) => s.id === compareModalPair.left.id) || compareModalPair.left}
          secondarySetup={allAvailableSetups.find((s) => s.id === compareModalPair.right.id) || compareModalPair.right}
          availableSetups={allAvailableSetups}
          onSignalPublished={handleSignalPublished}
          onClose={() => setCompareModalPair(null)}
        />
      )}
      {coachChartSetup && (
        <SetupChartModal
          setup={allAvailableSetups.find((s) => s.id === coachChartSetup.id) || coachChartSetup}
          availableSetups={allAvailableSetups}
          onSignalPublished={handleSignalPublished}
          onClose={() => setCoachChartSetup(null)}
        />
      )}
      {liveBuilderSetup && (
        <SetupChartModal
          setup={liveBuilderSetup}
          availableSetups={allAvailableSetups}
          initialLiveSignalMode={true}
          supportedInstruments={coachPicks.supportedInstruments}
          onSignalPublished={handleSignalPublished}
          onClose={() => setLiveBuilderSetup(null)}
        />
      )}
    </div>
  );
};

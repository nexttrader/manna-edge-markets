import { useState, useMemo, useEffect, useRef } from 'react';
import type { EdgeSetup } from '../types';
import { API_BASE } from '../config';
import { SetupChartModal } from './SetupChartModal';
import { AssetPerformanceModal } from './AssetPerformanceModal';
import { PropFirmSimulatorModal } from './PropFirmSimulatorModal';
import { formatTelegramTradeId } from '../utils/tradeId';
import {
  buildMacroEventsMap,
  formatPlainDateHeading,
  getTodayPlainDateStr,
  type LiveFeedEventLike,
  type MacroCalendarEvent,
} from '../data/macroCalendarDates';
import {
  getAccurateRealizedR,
  getTradeMfeR,
  estimateTradeFeeR,
  getEffectiveRealizedR,
  getTradeStyleCategory,
  getETTradingDayAndSession,
  isHiddenCalendarMonthTrade,
  isPreCutoffMtfTrade,
  isWeekendTrade,
  useFeesToggle,
  type ExitProfile,
  type SessionType,
  type TradingStyleFilter,
} from '../utils/rAccounting';
import './ExpandableCalendar.css';

export { getAccurateRealizedR };

interface Outcome {
  id: string;
  setup_id: string;
  instrument?: string;
  market?: string;
  bias?: string;
  strategy_id?: string;
  trading_style?: string;
  timeframe?: string;
  htf_timeframe?: string;
  entry_timeframe?: string;
  was_runner?: boolean | number;
  conviction_score?: number;
  outcome_type: string;
  realized_r?: number;
  realized_pl?: number;
  entry_price?: number;
  entry_price_recorded?: number;
  entry_price_executed?: number;
  entry_zone_low?: number;
  entry_zone_high?: number;
  entry_zone_mid?: number;
  initial_stop?: number;
  stop?: number;
  tp1?: number;
  tp2?: number;
  r_multiple_1?: number;
  r_multiple_2?: number;
  mae?: number | null;
  mfe?: number | null;
  mae_r?: number | null;
  mfe_r?: number | null;
  execution_price?: number;
  execution_time?: string;
  time_signaled?: string;
  time_entered?: string;
  time_exited?: string;
  time_to_fill_min?: number;
  holding_duration_min?: number;
  duration_min?: number;
  killzone_origin?: string;
  created_at?: string;
  setup_market?: string;
  invalidation_reason?: string;
  invalidation_detail?: string;
  trade_id?: string;
  metadata?: any;
  confluence_category?: ConfluenceDegreeKey;
  confluence_badge?: string;
  confluence_state?: string;
}

export type ConfluenceDegreeKey =
  | 'STRONG_CONFLUENCE'
  | 'EDGEFINDER_AGREES'
  | 'PARTIAL_CONFLUENCE'
  | 'EDGEFINDER_NEUTRAL'
  | 'COUNTER_MACRO_BIAS';

const CONFLUENCE_DEGREE_OPTIONS: Array<{
  id: ConfluenceDegreeKey;
  label: string;
  shortLabel: string;
  badgeText: string;
  title: string;
}> = [
  {
    id: 'STRONG_CONFLUENCE',
    label: '✓ Strong Agreement',
    shortLabel: '✓ Strong (3/3)',
    badgeText: '✓ STRONG AGREEMENT',
    title: 'All 3 timeframes (Scalp, Intraday, and Swing) agree with this trade direction. Click to turn on or off.',
  },
  {
    id: 'EDGEFINDER_AGREES',
    label: '✓ EdgeFinder Agrees',
    shortLabel: '✓ Agrees',
    badgeText: '✓ EDGEFINDER AGREES',
    title: 'The main daily/intraday trend agrees with this trade direction. Click to turn on or off.',
  },
  {
    id: 'PARTIAL_CONFLUENCE',
    label: '◐ Partial Match',
    shortLabel: '◐ Partial',
    badgeText: '◐ PARTIAL MATCH',
    title: 'Only 1 timeframe agrees while the bigger picture is mixed. Click to turn on or off.',
  },
  {
    id: 'EDGEFINDER_NEUTRAL',
    label: '≈ Neutral',
    shortLabel: '≈ Neutral',
    badgeText: '≈ NEUTRAL',
    title: 'Big-picture scores are flat with no clear direction. Click to turn on or off.',
  },
  {
    id: 'COUNTER_MACRO_BIAS',
    label: '! Against Trend',
    shortLabel: '! Against Trend',
    badgeText: '! AGAINST TREND',
    title: 'This trade went against the big-picture EdgeFinder trend (historically the lowest win rate). Click to turn on or off.',
  },
];

const EXIT_PROFILE_OPTIONS: Array<{ id: ExitProfile; label: string; title: string }> = [
  {
    id: 'all_0_5r',
    label: '⚡ Quick 0.5R',
    title: 'What if we took profit early at 0.5x risk on every trade?',
  },
  {
    id: 'all_1_5r',
    label: '🎯 All 1.5R',
    title: 'What if we closed 100% of every trade at 1.5x risk?',
  },
  {
    id: 'all_2r',
    label: '🎯 All 2R',
    title: 'What if we closed 100% of every winner at Target 1 (2x risk)?',
  },
  {
    id: '80_20',
    label: '⚖️ 80/20 Live',
    title: 'Live rule: take 80% profit at Target 1 (2R) and let 20% run to Target 2 (3R) or break-even.',
  },
  {
    id: 'all_3r',
    label: '🚀 All 3R',
    title: 'What if we held every trade all the way to Target 2 (3x risk)?',
  },
];

function convertOutcomeToSetup(
  trade: Outcome,
  includeFees: boolean,
  exitProfile: ExitProfile = '80_20'
): EdgeSetup {
  const entryPrice = trade.entry_price || trade.entry_price_executed || trade.entry_price_recorded || trade.entry_zone_mid || trade.execution_price || 0;
  const initialStop = trade.initial_stop || trade.stop || 0;
  const currentStop = trade.stop || initialStop;
  const exitPrice = trade.execution_price || (
    trade.outcome_type?.includes('tp1') ? trade.tp1 :
    trade.outcome_type?.includes('tp2') ? (trade.tp2 || trade.tp1) :
    trade.outcome_type?.includes('sl') ? initialStop :
    trade.outcome_type?.includes('be') ? entryPrice : undefined
  );
  const calculatedR = getEffectiveRealizedR(trade, includeFees, exitProfile);

  return {
    id: trade.setup_id || trade.id,
    instrument: trade.instrument || 'UNKNOWN',
    market: trade.market || trade.setup_market || 'futures',
    bias: trade.bias || 'long',
    conviction_score: trade.conviction_score || 85,
    conviction: trade.conviction_score || 85,
    strategy_id: trade.strategy_id || 'manna_snd',
    trading_style: (trade.trading_style as EdgeSetup['trading_style']) || undefined,
    timeframe: trade.timeframe,
    htf_timeframe: trade.htf_timeframe,
    entry_timeframe: trade.entry_timeframe,
    signal_state: 'resolved',
    entry_zone_low: trade.entry_zone_low || (entryPrice ? entryPrice * 0.999 : 0),
    entry_zone_high: trade.entry_zone_high || (entryPrice ? entryPrice * 1.001 : 0),
    entry_zone_mid: trade.entry_zone_mid || entryPrice,
    entry_price_recorded: trade.entry_price_recorded || entryPrice,
    entry_price_executed: trade.entry_price_executed || entryPrice,
    initial_stop: initialStop,
    stop: currentStop,
    tp1: trade.tp1,
    tp2: trade.tp2,
    r_multiple_1: trade.r_multiple_1 || 2.0,
    r_multiple_2: trade.r_multiple_2 || 3.0,
    created_at: trade.time_signaled || trade.created_at,
    entry_triggered_at: trade.time_entered || trade.time_signaled,
    resolved_at: trade.time_exited || trade.execution_time || trade.created_at,
    invalidation_reason: trade.outcome_type || trade.invalidation_reason || 'resolved',
    invalidation_detail: trade.invalidation_detail,
    killzone_origin: trade.killzone_origin,
    execution_price: exitPrice,
    realized_r: calculatedR,
    realized_pl: calculatedR,
    time_to_fill_min: trade.time_to_fill_min,
    holding_duration_min: trade.holding_duration_min || trade.duration_min,
    duration_min: trade.duration_min || trade.holding_duration_min,
    trade_id: trade.setup_id,
    metadata: typeof trade.metadata === 'object' ? JSON.stringify(trade.metadata) : trade.metadata,
  };
}

interface ExpandableCalendarProps {
  outcomes: Outcome[];
  mtfOutcomes?: Outcome[];
  strategyFilter: string;
  marketFilter?: 'all' | 'forex' | 'futures';
  onMarketFilterChange?: (market: 'all' | 'forex' | 'futures') => void;
  enableStyleToggle?: boolean;
  includeFees?: boolean;
  onToggleFees?: () => void;
  defaultExitProfile?: ExitProfile;
  defaultSelectedDegrees?: ConfluenceDegreeKey[];
  defaultApplyScalpRules?: boolean;
  defaultIncludeFees?: boolean;
  showDailyTradeCount?: boolean;
  viewerMode?: 'super_admin' | 'compact';
  consoleTheme?: boolean;
  defaultExpanded?: boolean;
  enablePropSimulator?: boolean;
  propSimulatorLabel?: string;
  propSimulatorOutcomes?: Outcome[];
  assetPerfOutcomes?: Outcome[];
}

function getOutcomeMarket(trade: Outcome): 'forex' | 'futures' {
  const m = (trade.market || trade.setup_market || '').toLowerCase();
  if (m === 'forex') return 'forex';
  if (m === 'futures') return 'futures';
  return (trade.instrument && trade.instrument.includes('/')) ? 'forex' : 'futures';
}

interface DaySessionData {
  trades: Outcome[];
  totalR: number;
}

interface DayData {
  dateStr: string; // YYYY-MM-DD
  dayNum: number;
  isCurrentMonth: boolean;
  totalR: number;
  futuresR: number;
  forexR: number;
  tradeCount: number;
  futuresCount: number;
  forexCount: number;
  sessions: Record<SessionType, DaySessionData>;
  hasActivity: boolean;
  macroEvents: MacroCalendarEvent[];
}

export function ExpandableCalendar({
  outcomes = [],
  mtfOutcomes = [],
  strategyFilter = 'all',
  marketFilter: propsMarketFilter,
  onMarketFilterChange,
  enableStyleToggle = true,
  includeFees: propsIncludeFees,
  onToggleFees: propsOnToggleFees,
  defaultExitProfile = 'all_2r',
  defaultSelectedDegrees = ['STRONG_CONFLUENCE', 'EDGEFINDER_AGREES'],
  defaultApplyScalpRules = true,
  defaultIncludeFees,
  showDailyTradeCount = false,
  viewerMode = 'super_admin',
  consoleTheme = false,
  defaultExpanded = false,
  enablePropSimulator = false,
  propSimulatorLabel = 'Elite Fractal',
  propSimulatorOutcomes,
  assetPerfOutcomes,
}: ExpandableCalendarProps) {
  const isCompactViewer = viewerMode === 'compact';
  const hideCounterBias = strategyFilter === 'manna_snd' || isCompactViewer;
  const visibleDegreeOptions = useMemo(
    () =>
      hideCounterBias
        ? CONFLUENCE_DEGREE_OPTIONS.filter((opt) => opt.id !== 'COUNTER_MACRO_BIAS')
        : CONFLUENCE_DEGREE_OPTIONS,
    [hideCounterBias]
  );
  const confluenceFetchedRef = useRef(false);
  const [isExpanded, setIsExpanded] = useState<boolean>(defaultExpanded);
  const [internalMarketFilter, setInternalMarketFilter] = useState<'all' | 'forex' | 'futures'>(propsMarketFilter || 'all');
  const [styleFilter, setStyleFilter] = useState<TradingStyleFilter>('all');
  const [exitProfile, setExitProfile] = useState<ExitProfile>(isCompactViewer ? '80_20' : defaultExitProfile);
  const [selectedDegrees, setSelectedDegrees] = useState<ConfluenceDegreeKey[]>(
    isCompactViewer ? ['STRONG_CONFLUENCE', 'EDGEFINDER_AGREES'] : defaultSelectedDegrees
  );
  const [applyNewScalpRules, setApplyNewScalpRules] = useState<boolean>(isCompactViewer ? false : defaultApplyScalpRules);
  const [bestCaseMode, setBestCaseMode] = useState<boolean>(false);
  const [showButtonGuide, setShowButtonGuide] = useState<boolean>(false);
  const [confluenceLookup, setConfluenceLookup] = useState<Record<string, ConfluenceDegreeKey>>({});
  const [confluenceLoaded, setConfluenceLoaded] = useState<boolean>(false);
  const [internalIncludeFees, toggleInternalFees] = useFeesToggle();
  const [localFeesOverride, setLocalFeesOverride] = useState<boolean | undefined>(defaultIncludeFees);
  const activeIncludeFees =
    propsIncludeFees !== undefined
      ? propsIncludeFees
      : localFeesOverride !== undefined
      ? localFeesOverride
      : internalIncludeFees;
  const handleToggleFees =
    propsOnToggleFees ||
    (localFeesOverride !== undefined
      ? () => setLocalFeesOverride((prev) => !prev)
      : toggleInternalFees);
  const [currentDate, setCurrentDate] = useState<Date>(new Date());
  const [selectedDayStr, setSelectedDayStr] = useState<string | null>(null);
  const [selectedReviewSetup, setSelectedReviewSetup] = useState<EdgeSetup | null>(null);
  const [showAssetPerfModal, setShowAssetPerfModal] = useState<boolean>(false);
  const [showPropSimModal, setShowPropSimModal] = useState<boolean>(false);
  const [copiedTradeId, setCopiedTradeId] = useState<string | null>(null);
  const [riskPerR, setRiskPerR] = useState<number>(100); // User adjustable risk size in USD
  const [liveMacroEvents, setLiveMacroEvents] = useState<LiveFeedEventLike[]>([]);

  useEffect(() => {
    if (strategyFilter === 'elite_fractal') {
      setConfluenceLoaded(true);
      return;
    }
    const allRows = [...outcomes, ...mtfOutcomes];
    if (allRows.length === 0) {
      return;
    }
    const missingAnyConfluence = allRows.some((o) => !o.confluence_category);
    if (!missingAnyConfluence) {
      setConfluenceLoaded(true);
      return;
    }
    if (confluenceFetchedRef.current) return;
    confluenceFetchedRef.current = true;

    let cancelled = false;
    fetch(`${API_BASE}/api/edge-finder/confluence-analytics/report?period=all`, {
      headers: {
        'x-user-role': 'super_admin',
        'x-user-email': 'chadwinsolomon@gmail.com',
      },
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        const signals = data?.report?.signals || data?.signals;
        if (Array.isArray(signals)) {
          const map: Record<string, ConfluenceDegreeKey> = {};
          for (const sig of signals) {
            if (sig?.setupId && sig?.categoryKey) {
              map[String(sig.setupId)] = sig.categoryKey as ConfluenceDegreeKey;
            }
          }
          setConfluenceLookup(map);
        }
      })
      .catch(() => {
        // Pre-tagged confluence_category on outcomes still works offline
      })
      .finally(() => {
        if (!cancelled) setConfluenceLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [strategyFilter, outcomes, mtfOutcomes]);

  useEffect(() => {
    if (!isExpanded) return;
    let cancelled = false;
    fetch(`${API_BASE}/api/news/calendar?currency=USD&impact=high`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data && Array.isArray(data.events)) {
          setLiveMacroEvents(data.events);
        }
      })
      .catch(() => {
        // Static 2025-2027 BLS/Fed macro schedule remains active offline
      });
    return () => {
      cancelled = true;
    };
  }, [isExpanded]);

  const macroEventsByDate = useMemo(
    () => buildMacroEventsMap(liveMacroEvents),
    [liveMacroEvents]
  );

  const currentMarketFilter = propsMarketFilter !== undefined ? propsMarketFilter : internalMarketFilter;
  const handleMarketFilterChange = (m: 'all' | 'forex' | 'futures') => {
    setInternalMarketFilter(m);
    if (onMarketFilterChange) onMarketFilterChange(m);
  };

  const toggleConfluenceDegree = (deg: ConfluenceDegreeKey) => {
    setSelectedDegrees((prev) =>
      prev.includes(deg) ? prev.filter((d) => d !== deg) : [...prev, deg]
    );
  };

  const hasAnyConfluenceData = useMemo(() => {
    if (Object.keys(confluenceLookup).length > 0) return true;
    return (
      outcomes.some((o) => Boolean(o.confluence_category)) ||
      mtfOutcomes.some((o) => Boolean(o.confluence_category))
    );
  }, [confluenceLookup, outcomes, mtfOutcomes]);

  const getTradeConfluenceDegree = (o: Outcome): ConfluenceDegreeKey | null => {
    if (o.confluence_category) return o.confluence_category;
    const rawId = String(o.setup_id || o.trade_id || o.id || '').replace(/^mtf_out_/, '');
    if (rawId && confluenceLookup[rawId]) return confluenceLookup[rawId];
    return null;
  };

  const matchesSelectedDegrees = (o: Outcome): boolean => {
    if (selectedDegrees.length === 0) return true;
    if (!hasAnyConfluenceData && !confluenceLoaded) return true;
    const deg = getTradeConfluenceDegree(o);
    return deg !== null && selectedDegrees.includes(deg);
  };

  const matchesNewScalpRules = (o: Outcome): boolean => {
    if (!applyNewScalpRules) return true;
    if (getTradeStyleCategory(o) !== 'scalp') return true;
    let meta: Record<string, any> = {};
    if (typeof o.metadata === 'string' && o.metadata.trim()) {
      try {
        meta = JSON.parse(o.metadata);
      } catch {
        meta = {};
      }
    } else if (o.metadata && typeof o.metadata === 'object') {
      meta = o.metadata;
    }
    const bias = String(o.bias || 'long').toLowerCase();
    const trend = String(meta.trendLtf || meta.trend15m || '').toLowerCase();
    if (trend) {
      const trendAgrees = bias === 'long' ? trend === 'up' : trend === 'down';
      if (!trendAgrees) return false;
    }
    const curve = String(meta.curveLocation || '').toLowerCase();
    const formation = String(meta.formation || meta.entry_zone_formation || '');
    if (bias === 'short' && curve === 'low' && formation === 'Rally-Base-Drop') {
      return false;
    }
    return true;
  };

  // Walk-forward chronological rolling cold-streak detector (zero future peeking!)
  // Uses the exact hybrid lookback standard (last 20 trades Scalp/Intraday, 15 Swing;
  // flags an asset as cold when avg < -0.15R until the last 4-5 trades bounce back >= +0.15R).
  const chronologicalUnderperfIds = useMemo(() => {
    const flagged = new Set<string>();
    const taggedIntraday = outcomes.map(o => ({ ...o, trading_style: o.trading_style || 'INTRADAY' }));
    const pool = [...taggedIntraday, ...mtfOutcomes]
      .filter(o => !isWeekendTrade(o) && !isPreCutoffMtfTrade(o))
      .sort((a, b) => {
        const ta = new Date(a.time_signaled || a.created_at || 0).getTime();
        const tb = new Date(b.time_signaled || b.created_at || 0).getTime();
        return ta - tb;
      });

    const historyByKey = new Map<string, number[]>();
    for (const o of pool) {
      const style = getTradeStyleCategory(o);
      const inst = String(o.instrument || '').toUpperCase();
      if (!inst) continue;
      const key = `${inst}::${style}`;
      const prior = historyByKey.get(key) || [];
      const maxTrades = style === 'swing' ? 15 : 20;
      const minTrades = style === 'scalp' ? 12 : style === 'intraday' ? 10 : 8;
      const recN = style === 'swing' ? 4 : 5;

      const winSlice = prior.slice(-maxTrades);
      if (winSlice.length >= minTrades) {
        const avgR = winSlice.reduce((s, v) => s + v, 0) / winSlice.length;
        if (avgR <= -0.15) {
          const recSlice = winSlice.slice(-recN);
          const recAvg = recSlice.reduce((s, v) => s + v, 0) / recSlice.length;
          const recWr = recSlice.filter(v => v > 0).length / recSlice.length;
          if (!(recSlice.length >= recN && recAvg >= 0.15 && recWr >= 0.4)) {
            flagged.add(String(o.setup_id || o.id));
          }
        }
      }

      const realized = getAccurateRealizedR(o);
      prior.push(realized);
      historyByKey.set(key, prior);
    }
    return flagged;
  }, [outcomes, mtfOutcomes]);

  const matchesBestCaseSmartFilter = (o: Outcome): boolean => {
    if (!bestCaseMode || isCompactViewer) return true;
    const deg = getTradeConfluenceDegree(o);
    if (deg === 'COUNTER_MACRO_BIAS') return false;

    let meta: Record<string, any> = {};
    if (typeof o.metadata === 'string' && o.metadata.trim()) {
      try { meta = JSON.parse(o.metadata); } catch { meta = {}; }
    } else if (o.metadata && typeof o.metadata === 'object') {
      meta = o.metadata;
    }

    // 1. Skip deadlocked sideways entry charts (0/12 historical wins on Intraday)
    const trend = String(meta.trendLtf || meta.trend15m || '').toLowerCase();
    if (trend === 'sideways') return false;

    // 2. Skip High-Risk Reversal Scalps (keep Continuation Scalps & strongly-backed Reversals)
    const style = getTradeStyleCategory(o);
    if (style === 'scalp') {
      const formation = String(meta.formation || meta.entry_zone_formation || '').toLowerCase();
      const isReversal = formation.includes('drop-base-rally') || formation.includes('rally-base-drop');
      if (meta.scalp_tier === 'high_risk' || (isReversal && !(typeof meta.edge_adr_pct === 'number' && meta.edge_adr_pct >= 55))) {
        return false;
      }
    }

    // 3. Skip quiet dead-range days when ADR% was captured (<35% of normal daily movement)
    if (typeof meta.edge_adr_pct === 'number' && meta.edge_adr_pct < 35) {
      return false;
    }

    // 4. Skip trades taken while that asset was on a rolling cold streak (automatically turns back on when recovered)
    const tradeKey = String(o.setup_id || o.id);
    if (chronologicalUnderperfIds.has(tradeKey)) {
      return false;
    }

    // Note: ALL sessions (London, NY Morning, NY Afternoon, Asia) stay included!
    return true;
  };

  const matchesActivePolicy = (o: Outcome): boolean => {
    // Never show COUNTER_MACRO_BIAS (counter-trend / counter-bias) trades on the Manna SnD or compact calendars
    // (Counter macro bias trades remain tracked in the database & Confluence Performance Lab)
    if (hideCounterBias && getTradeConfluenceDegree(o) === 'COUNTER_MACRO_BIAS') {
      return false;
    }
    if (isCompactViewer) {
      return true;
    }
    return matchesSelectedDegrees(o) && matchesNewScalpRules(o) && matchesBestCaseSmartFilter(o);
  };

  const currentYear = currentDate.getFullYear();
  const currentMonth = currentDate.getMonth(); // 0-indexed

  // Months labels
  const monthNames = [
    'JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE',
    'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'
  ];
  const shortMonthNames = [
    'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN',
    'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'
  ];

  // Formatting helpers declared early to be used in calculations
  const formatPNLString = (rVal: number) => {
    const sign = rVal > 0 ? '+' : '';
    return `${sign}${rVal.toFixed(2)}R`;
  };

  const formatCurrency = (rVal: number) => {
    const value = rVal * riskPerR;
    const sign = value > 0 ? '+$' : value < 0 ? '-$' : '$';
    return `${sign}${Math.abs(value).toFixed(2)}`;
  };

  const getPnlClass = (rVal: number) => {
    if (rVal > 0.01) return 'text-green';
    if (rVal < -0.01) return 'text-red';
    return 'text-muted';
  };

  // Strict Strategy Isolation:
  // - Manna SnD / EdgeFinder calendar ONLY includes manna_snd, manna_scalper, manna_swing (never Elite Fractal or Sentinel v2)
  // - Elite Fractal calendar ONLY includes elite_fractal (never Manna SnD or Sentinel v2)
  const matchesStrategy = (stratId?: string, style?: 'scalp' | 'intraday' | 'swing') => {
    const s = String(stratId || '').toLowerCase().trim();
    if (strategyFilter === 'all') return true;
    if (strategyFilter === 'elite_fractal') {
      return s === 'elite_fractal';
    }
    if (strategyFilter === 'sentinel_v2') {
      if (style === 'scalp' || style === 'swing') return false;
      return s === 'sentinel_v2' || s === 'manna_elite' || s === 'manna_elite_v1_2';
    }
    if (strategyFilter === 'manna_snd') {
      return s === 'manna_snd' || s === 'manna_scalper' || s === 'manna_swing';
    }
    return s === strategyFilter.toLowerCase();
  };

  // Combine core Intraday outcomes with resolved/runner Scalp & Swing outcomes
  // (excluding weekend trades, pre-alignment Scalping & Swing records before 2026-11-19T16:15Z, and Aug-Oct 2026 calendar display)
  const { combinedOutcomes, styleCounts } = useMemo(() => {
    const taggedIntraday = outcomes.map(o => ({
      ...o,
      trading_style: o.trading_style || 'INTRADAY',
    }));
    const includeMtf = enableStyleToggle && strategyFilter !== 'elite_fractal' && strategyFilter !== 'sentinel_v2';
    const rawMerged: Outcome[] = includeMtf ? [...taggedIntraday, ...mtfOutcomes] : taggedIntraday;
    const merged: Outcome[] = rawMerged.filter(
      o =>
        !isWeekendTrade(o) &&
        !isPreCutoffMtfTrade(o) &&
        !isHiddenCalendarMonthTrade(o) &&
        !(hideCounterBias && getTradeConfluenceDegree(o) === 'COUNTER_MACRO_BIAS')
    );
    const counts = { intraday: 0, scalp: 0, swing: 0, all: 0 };

    merged.forEach(o => {
      const style = getTradeStyleCategory(o);
      if (!matchesStrategy(o.strategy_id, style)) return;
      if (!matchesActivePolicy(o)) return;
      counts[style]++;
      counts.all++;
    });

    return { combinedOutcomes: merged, styleCounts: counts };
  }, [outcomes, mtfOutcomes, enableStyleToggle, strategyFilter, hideCounterBias, selectedDegrees, applyNewScalpRules, bestCaseMode, isCompactViewer, confluenceLookup, confluenceLoaded, hasAnyConfluenceData, chronologicalUnderperfIds]);

  const activeStyleFilter: TradingStyleFilter = enableStyleToggle ? styleFilter : 'intraday';

  const matchesActiveStyleAndStrategy = (o: Outcome) => {
    const style = getTradeStyleCategory(o);
    if (activeStyleFilter !== 'all' && style !== activeStyleFilter) return false;
    if (!matchesStrategy(o.strategy_id, style)) return false;
    return true;
  };

  // Count trades per EdgeFinder Confluence Degree for the active Style, Strategy, Market, and New Rules filter
  const degreeCounts = useMemo(() => {
    const counts: Record<ConfluenceDegreeKey, number> = {
      STRONG_CONFLUENCE: 0,
      EDGEFINDER_AGREES: 0,
      PARTIAL_CONFLUENCE: 0,
      EDGEFINDER_NEUTRAL: 0,
      COUNTER_MACRO_BIAS: 0,
    };
    combinedOutcomes.forEach((o) => {
      if (!matchesActiveStyleAndStrategy(o)) return;
      if (!matchesNewScalpRules(o)) return;
      if (currentMarketFilter !== 'all' && getOutcomeMarket(o) !== currentMarketFilter) return;
      const deg = getTradeConfluenceDegree(o);
      if (deg && counts[deg] !== undefined) {
        counts[deg]++;
      }
    });
    return counts;
  }, [combinedOutcomes, strategyFilter, activeStyleFilter, currentMarketFilter, applyNewScalpRules, confluenceLookup]);

  // 1. Calculate overall Forex vs Futures realized R splits (respecting Style, Confluence Degrees, New Rules, Exit Profile + Fees toggle)
  const {
    totalFuturesR,
    totalForexR,
    totalCombinedR,
    unfilteredActiveTotalR,
    confluenceDeltaR,
    baselineDeltaR,
    totalFeesR,
    forexCount,
    futuresCount,
    activeWinsCount,
    activeLossesCount,
    activeWinRate,
  } = useMemo(() => {
    let fut = 0;
    let fx = 0;
    let unfiltFut = 0;
    let unfiltFx = 0;
    let baseFut = 0;
    let baseFx = 0;
    let feesSum = 0;
    let fCount = 0;
    let futCount = 0;
    let wins = 0;
    let losses = 0;
    combinedOutcomes.forEach(o => {
      if (!matchesActiveStyleAndStrategy(o)) return;
      const feeR = estimateTradeFeeR(o);
      const grossR = getAccurateRealizedR(o, exitProfile);
      const r = getEffectiveRealizedR(o, activeIncludeFees, exitProfile);
      const baseR = getEffectiveRealizedR(o, activeIncludeFees, '80_20');
      const mkt = getOutcomeMarket(o);
      if (mkt === 'forex') {
        unfiltFx += r;
      } else {
        unfiltFut += r;
      }
      if (!matchesActivePolicy(o)) return;
      if (mkt === 'forex') {
        fx += r;
        baseFx += baseR;
        fCount++;
      } else {
        fut += r;
        baseFut += baseR;
        futCount++;
      }
      if (currentMarketFilter === 'all' || mkt === currentMarketFilter) {
        feesSum += feeR;
        if (grossR > 0.001) wins++;
        else if (grossR < -0.001) losses++;
      }
    });
    const activeTotal =
      currentMarketFilter === 'forex' ? fx : currentMarketFilter === 'futures' ? fut : fut + fx;
    const unfiltActiveTotal =
      currentMarketFilter === 'forex'
        ? unfiltFx
        : currentMarketFilter === 'futures'
        ? unfiltFut
        : unfiltFut + unfiltFx;
    const baseTotal =
      currentMarketFilter === 'forex'
        ? baseFx
        : currentMarketFilter === 'futures'
        ? baseFut
        : baseFut + baseFx;
    const evaluated = wins + losses;
    const wr = evaluated > 0 ? Number(((wins / evaluated) * 100).toFixed(1)) : null;

    return {
      totalFuturesR: fut,
      totalForexR: fx,
      totalCombinedR: fut + fx,
      unfilteredActiveTotalR: Number(unfiltActiveTotal.toFixed(2)),
      confluenceDeltaR: Number((activeTotal - unfiltActiveTotal).toFixed(2)),
      baselineDeltaR: Number((activeTotal - baseTotal).toFixed(2)),
      totalFeesR: feesSum,
      forexCount: fCount,
      futuresCount: futCount,
      activeWinsCount: wins,
      activeLossesCount: losses,
      activeWinRate: wr,
    };
  }, [combinedOutcomes, strategyFilter, activeStyleFilter, activeIncludeFees, currentMarketFilter, exitProfile, selectedDegrees, applyNewScalpRules, confluenceLookup, confluenceLoaded, hasAnyConfluenceData]);

  // 2. Filter outcomes by the selected style, strategy, market, confluence degrees, and new rules
  const filteredOutcomesList = useMemo(() => {
    return combinedOutcomes.filter(o => {
      if (!matchesActiveStyleAndStrategy(o)) return false;
      if (!matchesActivePolicy(o)) return false;
      if (currentMarketFilter !== 'all') {
        if (getOutcomeMarket(o) !== currentMarketFilter) return false;
      }
      return true;
    });
  }, [combinedOutcomes, strategyFilter, activeStyleFilter, currentMarketFilter, selectedDegrees, applyNewScalpRules, confluenceLookup, confluenceLoaded, hasAnyConfluenceData]);

  // Outcomes for Prop Firm Simulator: respect active strategy & trading style filters
  // while keeping BOTH Futures and Forex trades available inside the simulator.
  const propSimStrategyOutcomes = useMemo(() => {
    const base = propSimulatorOutcomes && propSimulatorOutcomes.length > 0 ? propSimulatorOutcomes : combinedOutcomes.filter(o => matchesActiveStyleAndStrategy(o));
    return hideCounterBias ? base.filter(o => getTradeConfluenceDegree(o) !== 'COUNTER_MACRO_BIAS') : base;
  }, [propSimulatorOutcomes, combinedOutcomes, strategyFilter, activeStyleFilter, hideCounterBias, confluenceLookup]);

  // Base outcomes for AssetPerformanceModal: preserves strategy, scalp v2 rules, and market filter
  // while keeping all trading styles and EdgeFinder confluence degrees available to filter inside the modal.
  // When `assetPerfOutcomes` is passed (e.g. Elite Fractal full history), "All Time" includes hidden calendar months too.
  const assetPerfBaseOutcomes = useMemo(() => {
    const source = assetPerfOutcomes && assetPerfOutcomes.length > 0 ? assetPerfOutcomes : combinedOutcomes;
    return source.filter(o => {
      if (hideCounterBias && getTradeConfluenceDegree(o) === 'COUNTER_MACRO_BIAS') return false;
      const style = getTradeStyleCategory(o);
      if (style === 'intraday' && !matchesStrategy(o.strategy_id)) return false;
      if (!matchesNewScalpRules(o)) return false;
      if (currentMarketFilter !== 'all' && getOutcomeMarket(o) !== currentMarketFilter) return false;
      return true;
    });
  }, [assetPerfOutcomes, combinedOutcomes, strategyFilter, currentMarketFilter, applyNewScalpRules, hideCounterBias, confluenceLookup]);

  const processedOutcomes = useMemo(() => {
    // Group by Trading Day
    const grouped: Record<string, Record<SessionType, Outcome[]>> = {};

    filteredOutcomesList.forEach(o => {
      // Use time_exited, execution_time, or created_at
      const timeToUse = o.time_exited || o.execution_time || o.created_at;
      if (!timeToUse) return;

      const { tradingDay, isWeekend, session } = getETTradingDayAndSession(timeToUse);
      if (!tradingDay || isWeekend) return;
      
      if (!grouped[tradingDay]) {
        grouped[tradingDay] = {
          asia: [],
          london: [],
          ny_am: [],
          ny_pm: []
        };
      }
      
      grouped[tradingDay][session].push(o);
    });

    return grouped;
  }, [filteredOutcomesList]);

  // 2b. Compute Monthly P&L breakdown across all 12 months of the active year (respecting Style, Market & Fees toggles)
  const { monthlyReturns, yearTotalR, yearTradesCount } = useMemo(() => {
    const months = shortMonthNames.map((label, monthIndex) => ({
      monthIndex,
      label,
      netR: 0,
      trades: 0,
    }));
    let yrTotal = 0;
    let yrCount = 0;

    Object.entries(processedOutcomes).forEach(([tradingDay, daySessions]) => {
      const yearStr = tradingDay.slice(0, 4);
      if (Number(yearStr) !== currentYear) return;
      const monthIdx = Number(tradingDay.slice(5, 7)) - 1;
      if (monthIdx < 0 || monthIdx > 11) return;

      (['asia', 'london', 'ny_am', 'ny_pm'] as SessionType[]).forEach((sk) => {
        daySessions[sk].forEach((t) => {
          const r = getEffectiveRealizedR(t, activeIncludeFees, exitProfile);
          months[monthIdx].netR += r;
          months[monthIdx].trades += 1;
          yrTotal += r;
          yrCount += 1;
        });
      });
    });

    months.forEach((m) => {
      m.netR = Number(m.netR.toFixed(2));
    });

    return {
      monthlyReturns: months,
      yearTotalR: Number(yrTotal.toFixed(2)),
      yearTradesCount: yrCount,
    };
  }, [processedOutcomes, currentYear, activeIncludeFees, exitProfile]);

  // 3. Generate Calendar Month Grid Cells
  const calendarCells = useMemo(() => {
    const cells: DayData[] = [];
    
    // First day of current month
    const firstDayIndex = new Date(currentYear, currentMonth, 1).getDay();
    // Days in current month
    const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
    // Days in previous month
    const daysInPrevMonth = new Date(currentYear, currentMonth, 0).getDate();

    // Padding from previous month
    for (let i = firstDayIndex - 1; i >= 0; i--) {
      const day = daysInPrevMonth - i;
      const prevDate = new Date(currentYear, currentMonth - 1, day);
      const dateStr = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      cells.push({
        dateStr,
        dayNum: day,
        isCurrentMonth: false,
        totalR: 0,
        futuresR: 0,
        forexR: 0,
        tradeCount: 0,
        futuresCount: 0,
        forexCount: 0,
        sessions: {
          asia: { trades: [], totalR: 0 },
          london: { trades: [], totalR: 0 },
          ny_am: { trades: [], totalR: 0 },
          ny_pm: { trades: [], totalR: 0 }
        },
        hasActivity: false,
        macroEvents: macroEventsByDate[dateStr] || []
      });
    }

    // Days of current month
    for (let day = 1; day <= daysInMonth; day++) {
      const dateStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const dayTradingData = processedOutcomes[dateStr];
      
      const sessionsData: Record<SessionType, DaySessionData> = {
        asia: { trades: [], totalR: 0 },
        london: { trades: [], totalR: 0 },
        ny_am: { trades: [], totalR: 0 },
        ny_pm: { trades: [], totalR: 0 }
      };

      let dayTotalR = 0;
      let dayFuturesR = 0;
      let dayForexR = 0;
      let dayTradesCount = 0;
      let dayFuturesCount = 0;
      let dayForexCount = 0;
      let hasActivity = false;

      if (dayTradingData) {
        Object.keys(dayTradingData).forEach((sKey) => {
          const session = sKey as SessionType;
          const trades = dayTradingData[session];
          const sessionTotalR = trades.reduce((acc, t) => acc + getEffectiveRealizedR(t, activeIncludeFees, exitProfile), 0);
          sessionsData[session] = {
            trades,
            totalR: sessionTotalR
          };
          dayTotalR += sessionTotalR;
          trades.forEach(t => {
            dayTradesCount++;
            const r = getEffectiveRealizedR(t, activeIncludeFees, exitProfile);
            const mkt = getOutcomeMarket(t);
            if (mkt === 'forex') {
              dayForexR += r;
              dayForexCount++;
            } else {
              dayFuturesR += r;
              dayFuturesCount++;
            }
          });
        });
        hasActivity = dayTradesCount > 0;
      }

      const activeDayTotalR = currentMarketFilter === 'forex' 
        ? dayForexR 
        : currentMarketFilter === 'futures' 
          ? dayFuturesR 
          : dayTotalR;

      cells.push({
        dateStr,
        dayNum: day,
        isCurrentMonth: true,
        totalR: activeDayTotalR,
        futuresR: dayFuturesR,
        forexR: dayForexR,
        tradeCount: dayTradesCount,
        futuresCount: dayFuturesCount,
        forexCount: dayForexCount,
        sessions: sessionsData,
        hasActivity,
        macroEvents: macroEventsByDate[dateStr] || []
      });
    }

    // Padding for next month to fill grid (42 cells = 6 rows)
    const remainingCells = 42 - cells.length;
    for (let day = 1; day <= remainingCells; day++) {
      const nextDate = new Date(currentYear, currentMonth + 1, day);
      const dateStr = `${nextDate.getFullYear()}-${String(nextDate.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      cells.push({
        dateStr,
        dayNum: day,
        isCurrentMonth: false,
        totalR: 0,
        futuresR: 0,
        forexR: 0,
        tradeCount: 0,
        futuresCount: 0,
        forexCount: 0,
        sessions: {
          asia: { trades: [], totalR: 0 },
          london: { trades: [], totalR: 0 },
          ny_am: { trades: [], totalR: 0 },
          ny_pm: { trades: [], totalR: 0 }
        },
        hasActivity: false,
        macroEvents: macroEventsByDate[dateStr] || []
      });
    }

    return cells;
  }, [currentYear, currentMonth, processedOutcomes, currentMarketFilter, activeIncludeFees, exitProfile, macroEventsByDate]);

  const monthMacroDays = useMemo(
    () => calendarCells.filter((c) => c.isCurrentMonth && c.macroEvents.length > 0),
    [calendarCells]
  );

  // Weekly row summaries for the 8-column Console Calendar Grid (SUN-SAT + WEEK)
  const calendarWeeks = useMemo(() => {
    const weeks: Array<{
      weekIndex: number;
      days: DayData[];
      weekNetR: number;
      weekTrades: number;
      hasCurrentMonthDays: boolean;
    }> = [];
    for (let w = 0; w < calendarCells.length; w += 7) {
      const slice = calendarCells.slice(w, w + 7);
      let netR = 0;
      let trades = 0;
      let hasCurrent = false;
      for (const d of slice) {
        if (d.isCurrentMonth) {
          hasCurrent = true;
          netR += d.totalR;
          trades += d.tradeCount;
        }
      }
      weeks.push({
        weekIndex: w / 7,
        days: slice,
        weekNetR: Number(netR.toFixed(2)),
        weekTrades: trades,
        hasCurrentMonthDays: hasCurrent,
      });
    }
    return weeks.filter((w) => w.hasCurrentMonthDays);
  }, [calendarCells]);

  const todayStr = getTodayPlainDateStr();

  // Navigate Months
  const handlePrevMonth = () => {
    setSelectedDayStr(null);
    setCurrentDate(new Date(currentYear, currentMonth - 1, 1));
  };

  const handleNextMonth = () => {
    setSelectedDayStr(null);
    setCurrentDate(new Date(currentYear, currentMonth + 1, 1));
  };

  // Find selected day data
  const selectedDayData = useMemo(() => {
    if (!selectedDayStr) return null;
    return calendarCells.find(c => c.dateStr === selectedDayStr && c.isCurrentMonth) || null;
  }, [selectedDayStr, calendarCells]);

  // Calculate day-specific splits for the selected day details drawer
  const { dayFuturesR, dayForexR } = useMemo(() => {
    let fut = 0;
    let fx = 0;
    if (selectedDayData) {
      const allTrades = [
        ...selectedDayData.sessions.asia.trades,
        ...selectedDayData.sessions.london.trades,
        ...selectedDayData.sessions.ny_am.trades,
        ...selectedDayData.sessions.ny_pm.trades
      ];
      allTrades.forEach(t => {
        const r = getEffectiveRealizedR(t, activeIncludeFees, exitProfile);
        const mkt = getOutcomeMarket(t);
        if (mkt === 'forex') {
          fx += r;
        } else {
          fut += r;
        }
      });
    }
    return { dayFuturesR: fut, dayForexR: fx };
  }, [selectedDayData, activeIncludeFees, exitProfile]);

  const handleDayClick = (cell: DayData) => {
    if (!cell.isCurrentMonth) return;
    if (selectedDayStr === cell.dateStr) {
      setSelectedDayStr(null); // Close if clicked again
    } else {
      setSelectedDayStr(cell.dateStr);
    }
  };

  const weekdayNames = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

  const renderExitProfileToggle = (stopPropagation = false) => (
    <div
      className="calendar-exit-toggle"
      role="group"
      aria-label="Exit target simulation"
      onClick={stopPropagation ? (e) => e.stopPropagation() : undefined}
    >
      {EXIT_PROFILE_OPTIONS.map((opt) => (
        <button
          key={opt.id}
          type="button"
          className="calendar-exit-btn"
          data-profile={opt.id}
          aria-pressed={exitProfile === opt.id}
          title={opt.title}
          onClick={() => setExitProfile(opt.id)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );

  const renderConfluenceDegreeToggle = (stopPropagation = false) => {
    const isAllDegrees = selectedDegrees.length === 0;
    return (
      <div
        className="calendar-confluence-toggle"
        role="group"
        aria-label="EdgeFinder confluence degree and rule filter"
        onClick={stopPropagation ? (e) => e.stopPropagation() : undefined}
      >
        <button
          type="button"
          className="calendar-confluence-btn"
          data-degree="BEST_CASE"
          aria-pressed={bestCaseMode}
          style={
            bestCaseMode
              ? {
                  background: 'rgba(16, 185, 129, 0.22)',
                  borderColor: 'rgba(16, 185, 129, 0.7)',
                  color: '#6ee7b7',
                  fontWeight: 800
                }
              : undefined
          }
          title="See what each day would have made if we skipped the worst-performing setups (Against Trend, Sideways chop, weak Reversal Scalps, quiet days, and assets on a cold streak). Keeps all London & NY sessions!"
          onClick={() => setBestCaseMode((prev) => !prev)}
        >
          ✨ Best-Case Filter: {bestCaseMode ? 'ON' : 'OFF'}
        </button>
        <button
          type="button"
          className="calendar-confluence-btn"
          data-degree="NEW_RULES"
          aria-pressed={applyNewScalpRules}
          title="Applies our live Scalping rules (5M chart must agree with direction and skip bottom-of-range reversal shorts). Turn OFF to see raw history."
          onClick={() => setApplyNewScalpRules((prev) => !prev)}
        >
          🛡️ Scalp Rules: {applyNewScalpRules ? 'ON' : 'OFF'}
        </button>
        <button
          type="button"
          className="calendar-confluence-btn"
          data-degree="ALL"
          aria-pressed={isAllDegrees}
          title="Show every trade regardless of EdgeFinder agreement level"
          onClick={() => setSelectedDegrees([])}
        >
          All Levels
        </button>
        {visibleDegreeOptions.map((opt) => {
          const isPressed = selectedDegrees.includes(opt.id);
          const count = degreeCounts[opt.id] ?? 0;
          return (
            <button
              key={opt.id}
              type="button"
              className="calendar-confluence-btn"
              data-degree={opt.id}
              aria-pressed={isPressed}
              title={opt.title}
              onClick={() => toggleConfluenceDegree(opt.id)}
            >
              {opt.shortLabel} ({count})
            </button>
          );
        })}
      </div>
    );
  };

  const renderConfluenceDelta = () => {
    if (isCompactViewer) return null;
    if (selectedDegrees.length === 0 && !applyNewScalpRules && !bestCaseMode) return null;
    const parts: string[] = [];
    if (bestCaseMode) {
      parts.push('Best-Case Smart Filter');
    }
    if (selectedDegrees.length > 0) {
      parts.push(
        CONFLUENCE_DEGREE_OPTIONS.filter((o) => selectedDegrees.includes(o.id))
          .map((o) => o.shortLabel.replace(/^[✓◐≈!]\s*/, ''))
          .join(' + ')
      );
    }
    if (applyNewScalpRules && (activeStyleFilter === 'scalp' || activeStyleFilter === 'all')) {
      parts.push('Scalp Rules');
    }
    if (parts.length === 0) return null;
    return (
      <>
        <span style={{ color: 'rgba(255,255,255,0.2)' }}>|</span>
        <span className="calendar-sim-badge">
          SMART VIEW ({parts.join(' · ')}):{' '}
          <strong className={getPnlClass(confluenceDeltaR)}>
            {formatPNLString(confluenceDeltaR)} ({formatCurrency(confluenceDeltaR)})
          </strong>{' '}
          vs All Trades ({formatPNLString(unfilteredActiveTotalR)})
        </span>
      </>
    );
  };

  const renderBaselineDelta = () => {
    if (exitProfile === '80_20') return null;
    const modeLabel =
      exitProfile === 'all_0_5r'
        ? 'All 0.5R'
        : exitProfile === 'all_1_5r'
        ? 'All 1.5R'
        : exitProfile === 'all_2r'
        ? 'All 2R'
        : 'All 3R';
    return (
      <>
        <span style={{ color: 'rgba(255,255,255,0.2)' }}>|</span>
        <span className="calendar-sim-badge">
          SIM ({modeLabel}):{' '}
          <strong className={getPnlClass(baselineDeltaR)}>
            {formatPNLString(baselineDeltaR)} ({formatCurrency(baselineDeltaR)})
          </strong>{' '}
          vs 80/20
        </span>
      </>
    );
  };

  // ============================================================================
  // Console Theme (Obsidian Royal Admin / Super Admin Performance Calendar)
  // Scoped strictly to consoleTheme={true} so Dashboard.tsx compact view stays 100% untouched
  // ============================================================================
  if (consoleTheme) {
    const activeNetR =
      currentMarketFilter === 'forex'
        ? totalForexR
        : currentMarketFilter === 'futures'
        ? totalFuturesR
        : totalCombinedR;
    const activeTotalTrades =
      currentMarketFilter === 'forex'
        ? forexCount
        : currentMarketFilter === 'futures'
        ? futuresCount
        : forexCount + futuresCount;
    const marketScopeLabel =
      currentMarketFilter === 'forex'
        ? 'Forex Only'
        : currentMarketFilter === 'futures'
        ? 'Futures Only'
        : 'All Markets';

    const consoleExitLabels: Record<ExitProfile, string> = {
      all_0_5r: '0.5R',
      all_1_5r: '1.5R',
      all_2r: '2R',
      '80_20': '80/20',
      all_3r: '3R',
    };

    const consoleDegreeLabels: Record<ConfluenceDegreeKey, string> = {
      STRONG_CONFLUENCE: 'Strong (3/3)',
      EDGEFINDER_AGREES: 'Agrees',
      PARTIAL_CONFLUENCE: 'Partial',
      EDGEFINDER_NEUTRAL: 'Neutral',
      COUNTER_MACRO_BIAS: 'Against Trend',
    };

    const hasSmartPolicyActive =
      !isCompactViewer && (selectedDegrees.length > 0 || applyNewScalpRules || bestCaseMode);
    const hasSimActive = !isCompactViewer && exitProfile !== '80_20';
    const isAllDegrees = selectedDegrees.length === 0;

    const activePolicyTags: string[] = [];
    if (bestCaseMode) activePolicyTags.push('Best-Case');
    if (selectedDegrees.length > 0) {
      activePolicyTags.push(
        CONFLUENCE_DEGREE_OPTIONS.filter((o) => selectedDegrees.includes(o.id))
          .map((o) => consoleDegreeLabels[o.id])
          .join(' + ')
      );
    }
    if (applyNewScalpRules && (activeStyleFilter === 'scalp' || activeStyleFilter === 'all')) {
      activePolicyTags.push('Scalp Rules');
    }

    const iconCalendar = (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="18" rx="2" />
        <line x1="16" y1="2" x2="16" y2="6" />
        <line x1="8" y1="2" x2="8" y2="6" />
        <line x1="3" y1="10" x2="21" y2="10" />
      </svg>
    );
    const iconChevronLeft = (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="15 18 9 12 15 6" />
      </svg>
    );
    const iconChevronRight = (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="9 18 15 12 9 6" />
      </svg>
    );
    const iconChevronDown = (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="6 9 12 15 18 9" />
      </svg>
    );
    const iconChevronUp = (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="18 15 12 9 6 15" />
      </svg>
    );
    const iconBarChart = (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <line x1="18" y1="20" x2="18" y2="10" />
        <line x1="12" y1="20" x2="12" y2="4" />
        <line x1="6" y1="20" x2="6" y2="14" />
      </svg>
    );
    const iconBook = (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <line x1="12" y1="16" x2="12" y2="12" />
        <line x1="12" y1="8" x2="12.01" y2="8" />
      </svg>
    );
    const iconClose = (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <line x1="18" y1="6" x2="6" y2="18" />
        <line x1="6" y1="6" x2="18" y2="18" />
      </svg>
    );

    if (!isExpanded) {
      return (
        <div className="session-calendar-wrapper ec-console-theme">
          <div className="ec-collapsed-bar">
            <div className="ec-collapsed-left">
              <span className="ec-title-icon">{iconCalendar}</span>
              <div className="ec-title-block">
                <h2 className="ec-title">Session Performance Calendar</h2>
                <span className="ec-subtitle">{marketScopeLabel} · {activeTotalTrades} concluded trades</span>
              </div>
              <div className="ec-collapsed-kpis">
                <span className="ec-kpi-pill">
                  <span className="ec-kpi-pill-label">Net</span>
                  <strong className={`ec-num ${getPnlClass(activeNetR)}`}>
                    {formatPNLString(activeNetR)} ({formatCurrency(activeNetR)})
                  </strong>
                </span>
                {activeWinRate !== null && (
                  <span className="ec-kpi-pill">
                    <span className="ec-kpi-pill-label">WR</span>
                    <strong className="ec-num ec-tone-gold">{activeWinRate.toFixed(1)}%</strong>
                    <span className="ec-num ec-kpi-pill-sub">({activeWinsCount}W/{activeLossesCount}L)</span>
                  </span>
                )}
                {currentMarketFilter === 'all' && (
                  <span className="ec-kpi-pill">
                    <span className="ec-kpi-pill-label">FUT</span>
                    <strong className={`ec-num ${getPnlClass(totalFuturesR)}`}>{formatPNLString(totalFuturesR)}</strong>
                    <span className="ec-pill-sep">·</span>
                    <span className="ec-kpi-pill-label">FX</span>
                    <strong className={`ec-num ${getPnlClass(totalForexR)}`}>{formatPNLString(totalForexR)}</strong>
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              className="console-btn console-btn-primary console-btn-sm"
              onClick={() => setIsExpanded(true)}
            >
              <span>Expand Calendar</span>
              {iconChevronDown}
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="session-calendar-wrapper ec-console-theme">
        <div className="ec-deck-surface">
          {/* ROW 1: Header Bar */}
          <div className="ec-header-row">
            <div className="ec-header-brand">
              <span className="ec-title-icon">{iconCalendar}</span>
              <div className="ec-title-block">
                <h2 className="ec-title">Session Performance Calendar</h2>
                <span className="ec-subtitle">
                  {monthNames[currentMonth].charAt(0) + monthNames[currentMonth].slice(1).toLowerCase()} {currentYear} · {marketScopeLabel}
                </span>
              </div>
            </div>

            <div className="ec-header-actions">
              <div className="ec-month-nav" role="group" aria-label="Month navigation">
                <button
                  type="button"
                  className="ec-icon-btn"
                  onClick={handlePrevMonth}
                  aria-label="Previous month"
                  title="Previous month"
                >
                  {iconChevronLeft}
                </button>
                <span className="ec-month-label ec-num">
                  {shortMonthNames[currentMonth]} {currentYear}
                </span>
                <button
                  type="button"
                  className="ec-icon-btn"
                  onClick={handleNextMonth}
                  aria-label="Next month"
                  title="Next month"
                >
                  {iconChevronRight}
                </button>
              </div>

              {!isCompactViewer && (
                <label className="ec-risk-pill" title="USD risk per 1R trade">
                  <span className="ec-risk-label">Risk/1R</span>
                  <span className="ec-risk-prefix">$</span>
                  <input
                    type="number"
                    className="ec-risk-input ec-num"
                    value={riskPerR}
                    onChange={(e) => setRiskPerR(Math.max(0, parseFloat(e.target.value) || 0))}
                    min="0"
                    step="10"
                    aria-label="Risk per trade in USD"
                  />
                </label>
              )}

              {!isCompactViewer && enablePropSimulator && (
                <button
                  type="button"
                  className="console-btn console-btn-sm"
                  style={{
                    borderColor: 'rgba(212, 175, 55, 0.55)',
                    background: 'rgba(212, 175, 55, 0.14)',
                    color: '#fae69e',
                    fontWeight: 700,
                  }}
                  onClick={() => setShowPropSimModal(true)}
                  title="Test these trades against Futures & Forex prop firm rules with real whole-contract sizing, fees, slippage, and 4:10 PM ET close checks"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                    <path d="m9 12 2 2 4-4" />
                  </svg>
                  <span>Prop Firm Simulator</span>
                </button>
              )}

              {!isCompactViewer && (
                <button
                  type="button"
                  className="console-btn console-btn-sm ec-assets-btn"
                  onClick={() => setShowAssetPerfModal(true)}
                  title="Compare top performing vs worst performing assets across All Time, 30D, 7D, or custom date range"
                >
                  {iconBarChart}
                  <span>Top vs Worst Assets</span>
                </button>
              )}

              {!isCompactViewer && (
                <button
                  type="button"
                  className={`console-btn console-btn-sm ${showButtonGuide ? 'is-guide-open' : ''}`}
                  aria-pressed={showButtonGuide}
                  onClick={() => setShowButtonGuide((prev) => !prev)}
                  title="Plain-English guide explaining every calendar control"
                >
                  {iconBook}
                  <span>Guide</span>
                </button>
              )}

              <button
                type="button"
                className="console-btn console-btn-ghost console-btn-sm"
                onClick={() => {
                  setSelectedDayStr(null);
                  setIsExpanded(false);
                }}
              >
                <span>Collapse</span>
                {iconChevronUp}
              </button>
            </div>
          </div>

          {/* ROW 2: 4-Card Summary KPI Strip */}
          <div className="ec-kpi-strip">
            <div className="ec-kpi-card">
              <div className="ec-kpi-label">Net Return ({marketScopeLabel})</div>
              <div className={`ec-kpi-value ec-num ${getPnlClass(activeNetR)}`}>
                {formatPNLString(activeNetR)}
              </div>
              <div className="ec-kpi-meta ec-num">
                {formatCurrency(activeNetR)} at ${riskPerR}/R
              </div>
            </div>

            <div className="ec-kpi-card">
              <div className="ec-kpi-label">Win Rate &amp; Volume</div>
              <div className="ec-kpi-value ec-num ec-tone-gold">
                {activeWinRate !== null ? `${activeWinRate.toFixed(1)}%` : '—'}
              </div>
              <div className="ec-kpi-meta ec-num">
                {activeWinsCount}W / {activeLossesCount}L · {activeTotalTrades} trades
              </div>
            </div>

            <div className="ec-kpi-card">
              <div className="ec-kpi-label">Futures vs Forex Split</div>
              <div className="ec-split-rows">
                <div className="ec-split-row">
                  <span className="ec-split-tag-name">Futures ({futuresCount})</span>
                  <strong className={`ec-num ${getPnlClass(totalFuturesR)}`}>
                    {formatPNLString(totalFuturesR)}
                  </strong>
                </div>
                <div className="ec-split-row">
                  <span className="ec-split-tag-name">Forex ({forexCount})</span>
                  <strong className={`ec-num ${getPnlClass(totalForexR)}`}>
                    {formatPNLString(totalForexR)}
                  </strong>
                </div>
              </div>
            </div>

            <div className="ec-kpi-card">
              <div className="ec-kpi-label">Active Policy &amp; Sim Delta</div>
              <div className="ec-policy-lines">
                {hasSmartPolicyActive && activePolicyTags.length > 0 ? (
                  <div className="ec-policy-line">
                    <span className="ec-policy-key" title={activePolicyTags.join(' · ')}>Smart View</span>
                    <strong className={`ec-num ${getPnlClass(confluenceDeltaR)}`}>
                      {formatPNLString(confluenceDeltaR)}
                    </strong>
                    <span className="ec-policy-sub ec-num">vs {formatPNLString(unfilteredActiveTotalR)}</span>
                  </div>
                ) : (
                  <div className="ec-policy-line">
                    <span className="ec-policy-key">Policy</span>
                    <span className="ec-policy-sub">All Trades Baseline</span>
                  </div>
                )}

                {hasSimActive && (
                  <div className="ec-policy-line">
                    <span className="ec-policy-key">Sim ({consoleExitLabels[exitProfile]})</span>
                    <strong className={`ec-num ${getPnlClass(baselineDeltaR)}`}>
                      {formatPNLString(baselineDeltaR)}
                    </strong>
                    <span className="ec-policy-sub">vs 80/20</span>
                  </div>
                )}

                {activeIncludeFees && totalFeesR > 0 ? (
                  <div className="ec-policy-line">
                    <span className="ec-policy-key">Fees</span>
                    <strong className="ec-num ec-tone-amber">
                      -{totalFeesR.toFixed(2)}R (-${(totalFeesR * riskPerR).toFixed(0)})
                    </strong>
                  </div>
                ) : !hasSimActive ? (
                  <div className="ec-policy-line">
                    <span className="ec-policy-key">Accounting</span>
                    <span className="ec-policy-sub">{activeIncludeFees ? 'Net of Fees' : 'Gross R (No Fees)'}</span>
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          {/* ROW 3: 12-Month Yearly Returns Strip */}
          <div className="ec-monthly-strip">
            <div className="ec-monthly-header">
              <span className="ec-monthly-title">{currentYear} Monthly Returns</span>
              <span className="ec-monthly-ytd">
                YTD ({yearTradesCount} trades):{' '}
                <strong className={`ec-num ${getPnlClass(yearTotalR)}`}>
                  {formatPNLString(yearTotalR)} ({formatCurrency(yearTotalR)})
                </strong>
              </span>
            </div>
            <div className="ec-monthly-grid">
              {monthlyReturns.map((m) => {
                const isSelectedMonth = m.monthIndex === currentMonth;
                const hasTrades = m.trades > 0;
                const toneClass = !hasTrades
                  ? 'is-empty'
                  : m.netR > 0.01
                  ? 'is-positive'
                  : m.netR < -0.01
                  ? 'is-negative'
                  : 'is-flat';

                return (
                  <button
                    key={m.label}
                    type="button"
                    className={`ec-month-pill ${toneClass} ${isSelectedMonth ? 'is-active' : ''}`}
                    onClick={() => {
                      setSelectedDayStr(null);
                      setCurrentDate(new Date(currentYear, m.monthIndex, 1));
                    }}
                    title={`${monthNames[m.monthIndex]} ${currentYear}: ${m.trades} trades (${formatPNLString(m.netR)})`}
                  >
                    <span className="ec-month-pill-name">{m.label}</span>
                    <span className={`ec-month-pill-r ec-num ${hasTrades ? getPnlClass(m.netR) : 'text-muted'}`}>
                      {hasTrades ? formatPNLString(m.netR) : '—'}
                    </span>
                    <span className="ec-month-pill-usd ec-num">
                      {hasTrades ? formatCurrency(m.netR).replace('.00', '') : '0 trades'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* ROW 4: Organized 2-Lane Control Deck */}
          <div className="ec-control-deck">
            {/* Lane A: Style, Market, Fees */}
            <div className="ec-control-lane">
              {enableStyleToggle && (
                <div className="ec-lane-group">
                  <span className="ec-lane-label">Style</span>
                  <div className="console-segmented" role="group" aria-label="Trading style filter">
                    <button
                      type="button"
                      className={`console-segmented-btn ${activeStyleFilter === 'intraday' ? 'is-active is-gold' : ''}`}
                      onClick={() => { setStyleFilter('intraday'); setSelectedDayStr(null); }}
                    >
                      <span>Intraday</span>
                      <span className="ec-num ec-seg-count">{styleCounts.intraday}</span>
                    </button>
                    <button
                      type="button"
                      className={`console-segmented-btn ${activeStyleFilter === 'scalp' ? 'is-active is-gold' : ''}`}
                      onClick={() => { setStyleFilter('scalp'); setSelectedDayStr(null); }}
                    >
                      <span>Scalping</span>
                      <span className="ec-num ec-seg-count">{styleCounts.scalp}</span>
                    </button>
                    <button
                      type="button"
                      className={`console-segmented-btn ${activeStyleFilter === 'swing' ? 'is-active is-gold' : ''}`}
                      onClick={() => { setStyleFilter('swing'); setSelectedDayStr(null); }}
                    >
                      <span>Swing</span>
                      <span className="ec-num ec-seg-count">{styleCounts.swing}</span>
                    </button>
                    <button
                      type="button"
                      className={`console-segmented-btn ${activeStyleFilter === 'all' ? 'is-active is-gold' : ''}`}
                      onClick={() => { setStyleFilter('all'); setSelectedDayStr(null); }}
                    >
                      <span>All</span>
                      <span className="ec-num ec-seg-count">{styleCounts.all}</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="ec-lane-group">
                <span className="ec-lane-label">Market</span>
                <div className="console-segmented" role="group" aria-label="Market filter">
                  <button
                    type="button"
                    className={`console-segmented-btn ${currentMarketFilter === 'all' ? 'is-active is-vault' : ''}`}
                    onClick={() => handleMarketFilterChange('all')}
                  >
                    <span>All</span>
                    <span className="ec-num ec-seg-count">{forexCount + futuresCount}</span>
                  </button>
                  <button
                    type="button"
                    className={`console-segmented-btn ${currentMarketFilter === 'forex' ? 'is-active is-vault' : ''}`}
                    onClick={() => handleMarketFilterChange('forex')}
                  >
                    <span>Forex</span>
                    <span className="ec-num ec-seg-count">{forexCount}</span>
                  </button>
                  <button
                    type="button"
                    className={`console-segmented-btn ${currentMarketFilter === 'futures' ? 'is-active is-vault' : ''}`}
                    onClick={() => handleMarketFilterChange('futures')}
                  >
                    <span>Futures</span>
                    <span className="ec-num ec-seg-count">{futuresCount}</span>
                  </button>
                </div>
              </div>

              {!isCompactViewer && (
                <div className="ec-lane-group ec-lane-group-end">
                  <button
                    type="button"
                    className={`ec-toggle-chip ${activeIncludeFees ? 'is-amber-on' : ''}`}
                    aria-pressed={activeIncludeFees}
                    onClick={handleToggleFees}
                    title="Turn estimated broker trading fees on or off"
                  >
                    <span className="ec-toggle-dot" aria-hidden="true" />
                    <span>Fees: {activeIncludeFees ? 'ON' : 'OFF'}</span>
                  </button>
                </div>
              )}
            </div>

            {/* Lane B (Super Admin Only): Exit Profile + Smart Filters */}
            {!isCompactViewer && (
              <div className="ec-control-lane ec-control-lane-sim">
                <div className="ec-lane-group">
                  <span className="ec-lane-label">Exit Profile</span>
                  <div className="console-segmented" role="group" aria-label="Exit target simulation">
                    {EXIT_PROFILE_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`console-segmented-btn ${exitProfile === opt.id ? 'is-active is-gold' : ''}`}
                        aria-pressed={exitProfile === opt.id}
                        title={opt.title}
                        onClick={() => setExitProfile(opt.id)}
                      >
                        {consoleExitLabels[opt.id]}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="ec-lane-group ec-lane-group-wrap">
                  <span className="ec-lane-label">Smart Filters</span>
                  <div className="ec-filter-chips" role="group" aria-label="Smart rules and confluence degree filters">
                    <button
                      type="button"
                      className={`ec-toggle-chip ${bestCaseMode ? 'is-emerald-on' : ''}`}
                      aria-pressed={bestCaseMode}
                      title="See what each day would have made if we skipped the worst-performing setups (Against Trend, Sideways chop, weak Reversal Scalps, quiet days, and assets on a cold streak)."
                      onClick={() => setBestCaseMode((prev) => !prev)}
                    >
                      <span className="ec-toggle-dot" aria-hidden="true" />
                      <span>Best-Case: {bestCaseMode ? 'ON' : 'OFF'}</span>
                    </button>

                    <button
                      type="button"
                      className={`ec-toggle-chip ${applyNewScalpRules ? 'is-cyan-on' : ''}`}
                      aria-pressed={applyNewScalpRules}
                      title="Applies live Scalping rules (5M chart must agree with direction and skip bottom-of-range reversal shorts)."
                      onClick={() => setApplyNewScalpRules((prev) => !prev)}
                    >
                      <span className="ec-toggle-dot" aria-hidden="true" />
                      <span>Scalp Rules: {applyNewScalpRules ? 'ON' : 'OFF'}</span>
                    </button>

                    <span className="ec-chip-divider" aria-hidden="true" />

                    <button
                      type="button"
                      className={`ec-degree-chip ${isAllDegrees ? 'is-active' : ''}`}
                      aria-pressed={isAllDegrees}
                      title="Show every trade regardless of EdgeFinder agreement level"
                      onClick={() => setSelectedDegrees([])}
                    >
                      All Levels
                    </button>
                    {visibleDegreeOptions.map((opt) => {
                      const isPressed = selectedDegrees.includes(opt.id);
                      const count = degreeCounts[opt.id] ?? 0;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          className={`ec-degree-chip ${isPressed ? 'is-active' : ''}`}
                          data-degree={opt.id}
                          aria-pressed={isPressed}
                          title={opt.title}
                          onClick={() => toggleConfluenceDegree(opt.id)}
                        >
                          <span>{consoleDegreeLabels[opt.id]}</span>
                          <span className="ec-num ec-seg-count">{count}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Collapsible Plain-English Best-Case & Guide Panel */}
          {!isCompactViewer && (bestCaseMode || showButtonGuide) && (
            <div className={`ec-guide-panel ${bestCaseMode ? 'is-best-case' : ''}`}>
              {bestCaseMode && (
                <div className={showButtonGuide ? 'ec-guide-section-gap' : undefined}>
                  <div className="ec-guide-heading is-emerald">
                    Best-Case Smart Filter Active — Simulation Summary
                  </div>
                  <p className="ec-guide-body">
                    Showing top-quality setups across{' '}
                    <strong>{activeStyleFilter === 'all' ? 'Scalp, Intraday, and Swing' : activeStyleFilter.toUpperCase()}</strong>:{' '}
                    <strong className={`ec-num ${getPnlClass(totalCombinedR)}`}>{formatPNLString(totalCombinedR)}</strong>{' '}
                    (<span className="ec-num">{activeWinRate !== null ? `${activeWinRate.toFixed(1)}% WR` : '—'}</span>) vs{' '}
                    <strong className="ec-num">{formatPNLString(unfilteredActiveTotalR)}</strong> raw baseline (
                    <strong className={`ec-num ${getPnlClass(confluenceDeltaR)}`}>
                      {confluenceDeltaR >= 0 ? '+' : ''}{confluenceDeltaR.toFixed(2)}R delta
                    </strong>).
                  </p>
                  <ul className="ec-guide-list">
                    <li><strong>Against-Trend skipped:</strong> Excludes setups opposing the macro EdgeFinder trend.</li>
                    <li><strong>Sideways chop skipped:</strong> Removes flat entry-timeframe structures with no directional flow.</li>
                    <li><strong>Weak Reversal Scalps skipped:</strong> Preserves continuation scalps and high-ADR reversals.</li>
                    <li><strong>Rolling Cold-Streak Pause:</strong> Walk-forward pauses assets averaging &le; -0.15R over their prior 15–20 trades until their last 4–5 trades recover.</li>
                    <li><strong>All Sessions Preserved:</strong> Asia, London, NY AM, and NY PM remain active.</li>
                  </ul>
                </div>
              )}

              {showButtonGuide && (
                <div>
                  <div className="ec-guide-heading is-cyan">
                    Calendar Control Guide
                  </div>
                  <ul className="ec-guide-list">
                    <li><strong>Style (Intraday / Scalping / Swing / All):</strong> Isolate individual holding styles or inspect the combined portfolio.</li>
                    <li><strong>Market (All / Forex / Futures):</strong> Filter the grid and KPIs by asset class.</li>
                    <li><strong>Exit Profile (0.5R / 1.5R / 2R / 80/20 / 3R):</strong> Simulate alternative profit-taking structures on the exact same trade set.</li>
                    <li><strong>Best-Case &amp; Scalp Rules:</strong> Toggle smart quality filters and live scalping trend-alignment rules to compare delta vs raw history.</li>
                    <li><strong>Confluence Levels:</strong> Multi-select EdgeFinder macro alignment tiers (Strong 3/3, Agrees, Partial, Neutral, Against Trend).</li>
                    <li><strong>Fees &amp; Risk/1R:</strong> Deduct estimated broker round-turn fees and scale dollar PnL to your risk unit.</li>
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Compact Macro Catalyst & Session Legend Strip */}
        {!isCompactViewer && (
          <div className="ec-legend-bar">
            <div className="ec-legend-left">
              <span className="ec-legend-heading">Macro</span>
              <span className="ec-legend-item" title="US Consumer Price Index (08:30 AM ET)">
                <span className="day-macro-badge macro-cpi">CPI</span>
              </span>
              <span className="ec-legend-item" title="US Non-Farm Payrolls (08:30 AM ET)">
                <span className="day-macro-badge macro-nfp">NFP</span>
              </span>
              <span className="ec-legend-item" title="FOMC Rate Decision (14:00 ET)">
                <span className="day-macro-badge macro-fomc">FOMC</span>
              </span>
              <span className="ec-legend-item" title="US General & Midterm Election">
                <span className="day-macro-badge macro-election">ELECTION</span>
              </span>
              <span className="ec-legend-sep" aria-hidden="true" />
              <span className="ec-legend-heading">Sessions</span>
              <span className="ec-session-legend">
                <span className="ec-session-key"><span className="session-dot asia" />Asia</span>
                <span className="ec-session-key"><span className="session-dot london" />London</span>
                <span className="ec-session-key"><span className="session-dot ny_am" />NY AM</span>
                <span className="ec-session-key"><span className="session-dot ny_pm" />NY PM</span>
              </span>
            </div>

            {monthMacroDays.length > 0 && (
              <div className="ec-legend-releases">
                <span className="ec-legend-heading">{shortMonthNames[currentMonth]} Releases</span>
                {monthMacroDays.map((dayCell) => {
                  const primaryType = dayCell.macroEvents[0].type;
                  const combinedLabel = dayCell.macroEvents.map((e) => e.label).join('/');
                  const isSelected = selectedDayStr === dayCell.dateStr;
                  return (
                    <button
                      key={dayCell.dateStr}
                      type="button"
                      className={`macro-month-chip macro-${primaryType.toLowerCase()} ${isSelected ? 'active' : ''}`}
                      onClick={() => handleDayClick(dayCell)}
                      title={dayCell.macroEvents.map((e) => `${e.title} (${e.timeET})`).join(' · ')}
                    >
                      <span className="ec-num">{shortMonthNames[currentMonth]} {dayCell.dayNum}</span>
                      <span className="macro-chip-type">{combinedLabel}</span>
                      {dayCell.hasActivity && (
                        <span className={`macro-chip-r ec-num ${getPnlClass(dayCell.totalR)}`}>
                          {formatPNLString(dayCell.totalR)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* 8-Column Calendar Grid (SUN-SAT + WEEK Total Summary Column) */}
        <div className="ec-calendar-grid">
          {weekdayNames.map((dayName) => (
            <div key={dayName} className="ec-weekday-header">
              {dayName}
            </div>
          ))}
          <div className="ec-weekday-header ec-week-col">WEEK</div>

          {calendarWeeks.map((week) => (
            <div key={`week-row-${week.weekIndex}`} className="ec-week-row-contents">
              {week.days.map((cell, idx) => {
                const isToday = cell.dateStr === todayStr;
                const isSelected = selectedDayStr === cell.dateStr;
                const heatClass = !cell.isCurrentMonth || !cell.hasActivity
                  ? ''
                  : cell.totalR > 0.01
                  ? 'ec-heat-win'
                  : cell.totalR < -0.01
                  ? 'ec-heat-loss'
                  : 'ec-heat-flat';
                const primaryMacroClass = cell.macroEvents.length > 0
                  ? `has-macro-event macro-${cell.macroEvents[0].type.toLowerCase()}`
                  : '';
                const cellClasses = [
                  'calendar-day-cell',
                  !cell.isCurrentMonth ? 'outside-month' : '',
                  isToday ? 'today' : '',
                  cell.hasActivity ? 'has-trades' : '',
                  heatClass,
                  primaryMacroClass,
                  isSelected ? 'selected' : '',
                ].filter(Boolean).join(' ');

                const showR = cell.hasActivity ? formatPNLString(cell.totalR) : '';
                const showPL = cell.hasActivity ? formatCurrency(cell.totalR) : '';
                const pnlClass = getPnlClass(cell.totalR);
                const showFutSplit = cell.futuresCount > 0 && currentMarketFilter !== 'forex';
                const showFxSplit = cell.forexCount > 0 && currentMarketFilter !== 'futures';

                return (
                  <div
                    key={`${cell.dateStr}-${idx}`}
                    className={cellClasses}
                    role={cell.isCurrentMonth ? 'button' : undefined}
                    tabIndex={cell.isCurrentMonth ? 0 : -1}
                    aria-pressed={cell.isCurrentMonth ? isSelected : undefined}
                    aria-label={
                      cell.isCurrentMonth
                        ? `${cell.dateStr}${cell.hasActivity ? `, ${formatPNLString(cell.totalR)}, ${cell.tradeCount} trades` : ', no trades'}`
                        : undefined
                    }
                    onClick={() => handleDayClick(cell)}
                    onKeyDown={(e) => {
                      if (!cell.isCurrentMonth) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleDayClick(cell);
                      }
                    }}
                  >
                    <div className="day-cell-header">
                      <div className="day-number ec-num">{cell.dayNum}</div>
                      {cell.macroEvents.length > 0 && (
                        <div className="day-macro-badges">
                          {cell.macroEvents.map((ev) => (
                            <span
                              key={`${cell.dateStr}-${ev.type}`}
                              className={`day-macro-badge macro-${ev.type.toLowerCase()}`}
                              title={`${ev.title} (${ev.timeET}) — ${ev.impactNote}`}
                            >
                              {ev.label}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {cell.hasActivity && (
                      <div className="day-pnl-summary">
                        <div className="day-combined-pnl">
                          <span className={`r-pnl-pill ec-num ${pnlClass}`}>{showR}</span>
                          <span className="dollar-pnl-sub ec-num">{showPL}</span>
                        </div>

                        {showDailyTradeCount && (
                          <div
                            className="day-trade-count ec-num"
                            title={`${cell.tradeCount} ${cell.tradeCount === 1 ? 'trade' : 'trades'} (FUT: ${cell.futuresCount} · FX: ${cell.forexCount})`}
                          >
                            {cell.tradeCount} {cell.tradeCount === 1 ? 'trade' : 'trades'}
                          </div>
                        )}

                        {(showFutSplit || showFxSplit) && (
                          <div className="day-market-splits ec-num">
                            {showFutSplit && (
                              <span className="day-split-tag" title={`Futures (${cell.futuresCount})`}>
                                <span className="day-split-label">FUT</span>
                                <span className={`day-split-val ${getPnlClass(cell.futuresR)}`}>
                                  {formatPNLString(cell.futuresR)}
                                </span>
                              </span>
                            )}
                            {showFutSplit && showFxSplit && (
                              <span className="day-split-divider">·</span>
                            )}
                            {showFxSplit && (
                              <span className="day-split-tag" title={`Forex (${cell.forexCount})`}>
                                <span className="day-split-label">FX</span>
                                <span className={`day-split-val ${getPnlClass(cell.forexR)}`}>
                                  {formatPNLString(cell.forexR)}
                                </span>
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    <div className="day-session-dots">
                      {cell.sessions.asia.trades.length > 0 && <span className="session-dot asia" title="Asia Session" />}
                      {cell.sessions.london.trades.length > 0 && <span className="session-dot london" title="London Session" />}
                      {cell.sessions.ny_am.trades.length > 0 && <span className="session-dot ny_am" title="NY AM Session" />}
                      {cell.sessions.ny_pm.trades.length > 0 && <span className="session-dot ny_pm" title="NY PM Session" />}
                    </div>
                  </div>
                );
              })}

              {/* 8th Column: Weekly Summary Cell */}
              <div
                className={`ec-week-cell ec-week-col ${
                  week.weekTrades === 0
                    ? 'is-empty'
                    : week.weekNetR > 0.01
                    ? 'is-win'
                    : week.weekNetR < -0.01
                    ? 'is-loss'
                    : 'is-flat'
                }`}
              >
                <span className="ec-week-kicker ec-num">WK {week.weekIndex + 1}</span>
                {week.weekTrades > 0 ? (
                  <>
                    <strong className={`ec-week-r ec-num ${getPnlClass(week.weekNetR)}`}>
                      {formatPNLString(week.weekNetR)}
                    </strong>
                    <span className="ec-week-usd ec-num">
                      {formatCurrency(week.weekNetR).replace('.00', '')}
                    </span>
                    <span className="ec-week-trades ec-num">
                      {week.weekTrades} {week.weekTrades === 1 ? 'trade' : 'trades'}
                    </span>
                  </>
                ) : (
                  <span className="ec-week-empty ec-num">—</span>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Redesigned Session Performance Details Drawer */}
        {selectedDayData && (
          <div className="calendar-details-drawer ec-drawer">
            <div className="drawer-header ec-drawer-header">
              <div className="ec-drawer-title-group">
                <span className="ec-drawer-kicker">Session Performance Details</span>
                <h3 className="drawer-title">{formatPlainDateHeading(selectedDayData.dateStr)}</h3>
              </div>
              <div className="drawer-summary-stats ec-drawer-stats">
                <span className="drawer-stat-pill">
                  Trades: <strong className="ec-num">{selectedDayData.tradeCount}</strong>
                </span>
                <span className="drawer-stat-pill">
                  Net:{' '}
                  <strong className={`ec-num ${getPnlClass(selectedDayData.totalR)}`}>
                    {formatPNLString(selectedDayData.totalR)} ({formatCurrency(selectedDayData.totalR)})
                  </strong>
                </span>
                <span className="drawer-stat-pill">
                  Futures: <strong className={`ec-num ${getPnlClass(dayFuturesR)}`}>{formatPNLString(dayFuturesR)}</strong>
                </span>
                <span className="drawer-stat-pill">
                  Forex: <strong className={`ec-num ${getPnlClass(dayForexR)}`}>{formatPNLString(dayForexR)}</strong>
                </span>
                <button
                  type="button"
                  className="ec-icon-btn"
                  onClick={() => setSelectedDayStr(null)}
                  aria-label="Close session performance details"
                  title="Close"
                >
                  {iconClose}
                </button>
              </div>
            </div>

            {selectedDayData.macroEvents.length > 0 && (
              <div className="drawer-macro-banner ec-drawer-macro">
                {selectedDayData.macroEvents.map((ev) => (
                  <div key={`${selectedDayData.dateStr}-${ev.type}`} className={`drawer-macro-item macro-${ev.type.toLowerCase()}`}>
                    <div className="drawer-macro-item-head">
                      <span className={`day-macro-badge macro-${ev.type.toLowerCase()}`}>{ev.label}</span>
                      <strong className="drawer-macro-title">{ev.title}</strong>
                      <span className="drawer-macro-time ec-num">{ev.timeET}</span>
                      {(ev.actual || ev.forecast || ev.previous) && (
                        <span className="drawer-macro-figures ec-num">
                          {ev.actual && <span>Actual: <strong>{ev.actual}</strong></span>}
                          {ev.forecast && <span>Forecast: <strong>{ev.forecast}</strong></span>}
                          {ev.previous && <span>Prev: <strong>{ev.previous}</strong></span>}
                        </span>
                      )}
                    </div>
                    <p className="drawer-macro-note">{ev.impactNote}</p>
                  </div>
                ))}
              </div>
            )}

            <div className="ec-sessions-grid">
              {(['asia', 'london', 'ny_am', 'ny_pm'] as SessionType[]).map((sessionKey) => {
                const sessionData = selectedDayData.sessions[sessionKey];
                const sessionNameFormatted =
                  sessionKey === 'ny_am' ? 'NY AM' : sessionKey === 'ny_pm' ? 'NY PM' : sessionKey.charAt(0).toUpperCase() + sessionKey.slice(1);
                const hasActivity = sessionData.trades.length > 0;
                const sessionPnlStr = formatPNLString(sessionData.totalR);
                const sessionDolStr = formatCurrency(sessionData.totalR);

                if (!hasActivity) {
                  return (
                    <div key={sessionKey} className={`ec-session-card is-empty ec-session-${sessionKey}`}>
                      <div className="ec-session-empty-row">
                        <span className="ec-session-badge-title">
                          <span className={`session-dot ${sessionKey}`} />
                          <span>{sessionNameFormatted} Session</span>
                        </span>
                        <span className="ec-session-empty-label">No concluded trades</span>
                      </div>
                    </div>
                  );
                }

                return (
                  <div key={sessionKey} className={`ec-session-card is-active ec-session-${sessionKey}`}>
                    <div className="ec-session-card-head">
                      <div className="ec-session-badge-title">
                        <span className={`session-dot ${sessionKey}`} />
                        <span>{sessionNameFormatted} Session</span>
                        <span className="ec-session-count ec-num">{sessionData.trades.length}</span>
                      </div>
                      <span className={`ec-session-pnl ec-num ${getPnlClass(sessionData.totalR)}`}>
                        {sessionPnlStr} ({sessionDolStr})
                      </span>
                    </div>

                    <div className="ec-session-trades">
                      {sessionData.trades.map((trade) => {
                        const isTp2 = Boolean(trade.outcome_type?.includes('tp2'));
                        const isTpWinner = Boolean(
                          trade.outcome_type?.includes('tp') ||
                            (trade.outcome_type?.includes('be') && trade.was_runner)
                        );
                        const isWin = isTpWinner;
                        const isLoss = trade.outcome_type?.includes('sl');
                        const r1Val = trade.r_multiple_1 && Number(trade.r_multiple_1) > 0 ? Number(trade.r_multiple_1) : 2;
                        const r2Val = trade.r_multiple_2 && Number(trade.r_multiple_2) > 0 ? Number(trade.r_multiple_2) : 3;
                        const grossR = getAccurateRealizedR(trade, exitProfile);
                        const feeR = estimateTradeFeeR(trade);
                        const tradeR = getEffectiveRealizedR(trade, activeIncludeFees, exitProfile);
                        const tradePnlClass = getPnlClass(tradeR);
                        const tradeStyle = getTradeStyleCategory(trade);
                        const telegramId = formatTelegramTradeId({ id: trade.setup_id || trade.id, instrument: trade.instrument });
                        const isCopied = copiedTradeId === trade.id || copiedTradeId === trade.setup_id;
                        const isLong = String(trade.bias || 'long').toLowerCase() === 'long';
                        const isForex = getOutcomeMarket(trade) === 'forex';

                        const entryPrice = trade.entry_price || trade.entry_price_executed || trade.entry_price_recorded || trade.entry_zone_mid || 0;
                        const initialStop = trade.initial_stop || trade.stop || 0;
                        const exitPrice = trade.execution_price || (
                          trade.outcome_type?.includes('tp1') ? trade.tp1 :
                          trade.outcome_type?.includes('tp2') ? (trade.tp2 || trade.tp1) :
                          trade.outcome_type?.includes('sl') ? initialStop :
                          trade.outcome_type?.includes('be') ? entryPrice : undefined
                        );
                        const deg = getTradeConfluenceDegree(trade);
                        const degMeta = deg ? CONFLUENCE_DEGREE_OPTIONS.find((o) => o.id === deg) : null;

                        return (
                          <div
                            key={trade.id}
                            className="ec-trade-row"
                            onClick={() => setSelectedReviewSetup(convertOutcomeToSetup(trade, activeIncludeFees, exitProfile))}
                            title="Click to review trade audit and open chart view"
                          >
                            <div className="ec-trade-head">
                              <div className="ec-trade-identity">
                                <strong className="ec-trade-symbol ec-num">{trade.instrument || 'SETUP'}</strong>
                                <span className={`console-badge ${isLong ? 'is-success' : 'is-danger'}`}>
                                  {isLong ? 'LONG' : 'SHORT'}
                                </span>
                                <span className={`console-badge ${tradeStyle === 'scalp' ? 'is-warning' : tradeStyle === 'swing' ? 'is-success' : 'is-vault'}`}>
                                  {tradeStyle === 'scalp' ? 'Scalp' : tradeStyle === 'swing' ? 'Swing' : 'Intraday'}
                                </span>
                                <span className={`console-badge ${isForex ? 'is-info' : 'is-gold'}`}>
                                  {isForex ? 'FX' : 'FUT'}
                                </span>
                                {degMeta && (
                                  <span
                                    className="trade-confluence-badge"
                                    data-degree={degMeta.id}
                                    title={degMeta.title}
                                  >
                                    {consoleDegreeLabels[degMeta.id]}
                                  </span>
                                )}
                                <button
                                  type="button"
                                  className="ec-trade-id-btn ec-num"
                                  title={`Trade ID: ${trade.setup_id || trade.id} — Click to copy`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    navigator.clipboard.writeText(telegramId);
                                    setCopiedTradeId(trade.id);
                                    setTimeout(() => setCopiedTradeId(null), 2000);
                                  }}
                                >
                                  {isCopied ? 'Copied' : telegramId}
                                </button>
                              </div>

                              <span className={`console-badge ${isWin ? 'is-success' : isLoss ? 'is-danger' : ''}`}>
                                {(trade.outcome_type || 'RESOLVED').toUpperCase()}
                              </span>
                            </div>

                            <div className="ec-levels-strip ec-num">
                              <div className="ec-level-cell">
                                <span className="ec-level-key">Entry → Exit</span>
                                <span className="ec-level-val">
                                  {entryPrice > 0 ? entryPrice : '--'} → {exitPrice !== undefined && exitPrice > 0 ? exitPrice : '--'}
                                </span>
                              </div>
                              <div className="ec-level-cell">
                                <span className="ec-level-key">Stop</span>
                                <span className="ec-level-val text-red">{initialStop > 0 ? initialStop : '--'}</span>
                              </div>
                              <div className="ec-level-cell">
                                <span className="ec-level-key">TP1</span>
                                <span className="ec-level-val text-green">
                                  {trade.tp1 ? `${trade.tp1} (+${trade.r_multiple_1 || 2}R)` : '--'}
                                </span>
                              </div>
                              <div className="ec-level-cell">
                                <span className="ec-level-key">TP2</span>
                                <span className="ec-level-val ec-tone-gold">
                                  {trade.tp2 ? `${trade.tp2} (+${trade.r_multiple_2 || 3}R)` : '--'}
                                </span>
                              </div>
                            </div>

                            <div className="ec-trade-pnl-row">
                              <span className="ec-trade-meta-left">
                                <span>Strategy: <strong>{trade.strategy_id || 'manna_snd'}</strong></span>
                                {activeIncludeFees && (
                                  <span className="ec-num ec-tone-amber">
                                    Gross {formatPNLString(grossR)} · Fee -{feeR.toFixed(2)}R
                                  </span>
                                )}
                              </span>
                              <span className={`ec-trade-pnl-val ec-num ${tradePnlClass}`}>
                                {formatPNLString(tradeR)} ({formatCurrency(tradeR)})
                              </span>
                            </div>

                            {(isWin || grossR > 0) && (
                              <div className="ec-scaleout-note ec-num">
                                <span>
                                  {exitProfile === 'all_0_5r'
                                    ? 'All 0.5R Sim:'
                                    : exitProfile === 'all_1_5r'
                                    ? 'All 1.5R Sim:'
                                    : exitProfile === 'all_2r'
                                    ? 'All 2R Sim:'
                                    : exitProfile === 'all_3r'
                                    ? 'All 3R Sim:'
                                    : '80/20 Scale-Out:'}
                                </span>
                                <strong>
                                  {exitProfile === 'all_0_5r'
                                    ? isWin
                                      ? `100% @ 0.50R (+0.50R)`
                                      : `100% @ 0.50R (+0.50R) — MFE ${(getTradeMfeR(trade) ?? 0.5).toFixed(2)}R before SL`
                                    : exitProfile === 'all_1_5r'
                                    ? isWin
                                      ? `100% @ 1.50R (+1.50R)`
                                      : `100% @ 1.50R (+1.50R) — MFE ${(getTradeMfeR(trade) ?? 1.5).toFixed(2)}R before SL`
                                    : exitProfile === 'all_2r'
                                    ? `100% @ ${r1Val}R (+${r1Val.toFixed(2)}R)`
                                    : exitProfile === 'all_3r'
                                    ? isTp2
                                      ? `100% @ ${r2Val}R (+${r2Val.toFixed(2)}R)`
                                      : `100% @ BE (+0.00R) — hit ${r1Val}R, missed ${r2Val}R`
                                    : isTp2
                                    ? `80% @ ${r1Val}R (+${(r1Val * 0.8).toFixed(2)}R) + 20% @ ${r2Val}R (+${(r2Val * 0.2).toFixed(2)}R) = +${((r1Val * 0.8) + (r2Val * 0.2)).toFixed(2)}R`
                                    : `80% @ ${r1Val}R (+${(r1Val * 0.8).toFixed(2)}R) + 20% @ BE (+0.00R) = +${(r1Val * 0.8).toFixed(2)}R`}
                                </strong>
                              </div>
                            )}

                            <div className="ec-trade-foot">
                              <span className="ec-num">
                                Conviction {trade.conviction_score || 85}%
                                {trade.holding_duration_min !== undefined ? ` · ${trade.holding_duration_min}m` : ''}
                                {trade.time_exited
                                  ? ` · ${new Date(trade.time_exited).toLocaleTimeString('en-US', {
                                      hour: '2-digit',
                                      minute: '2-digit',
                                      hour12: true,
                                      timeZone: 'America/New_York',
                                    })} ET`
                                  : ''}
                              </span>
                              <button
                                type="button"
                                className="console-btn console-btn-sm"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedReviewSetup(convertOutcomeToSetup(trade, activeIncludeFees, exitProfile));
                                }}
                              >
                                {iconBarChart}
                                <span>Review Chart</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Full Trade Review & Interactive Chart View Modal */}
        {selectedReviewSetup && (
          <SetupChartModal
            setup={selectedReviewSetup}
            onClose={() => setSelectedReviewSetup(null)}
          />
        )}

        {/* Prop Firm Simulator Modal (Super Admin: Elite Fractal & Manna SnD) */}
        {enablePropSimulator && showPropSimModal && (
          <PropFirmSimulatorModal
            outcomes={propSimStrategyOutcomes}
            initialMarket={currentMarketFilter === 'forex' ? 'forex' : 'futures'}
            strategyLabel={propSimulatorLabel}
            onClose={() => setShowPropSimModal(false)}
          />
        )}

        {/* Top vs Worst Performing Assets Modal */}
        {showAssetPerfModal && (
          <AssetPerformanceModal
            outcomes={assetPerfBaseOutcomes}
            includeFees={activeIncludeFees}
            exitProfile={exitProfile}
            riskPerR={riskPerR}
            enableStyleToggle={enableStyleToggle}
            initialStyleFilter={activeStyleFilter}
            initialSelectedDegrees={selectedDegrees}
            confluenceLookup={confluenceLookup}
            hasAnyConfluenceData={hasAnyConfluenceData}
            confluenceLoaded={confluenceLoaded}
            marketLabel={
              currentMarketFilter === 'forex'
                ? 'Forex'
                : currentMarketFilter === 'futures'
                ? 'Futures'
                : 'All Markets'
            }
            onClose={() => setShowAssetPerfModal(false)}
          />
        )}
      </div>
    );
  }

  // Render Minimized State (Legacy / Compact Client Mode — 100% Untouched)
  if (!isExpanded) {
    return (
      <div className="session-calendar-wrapper font-mono">
        <div className="calendar-header-card glass-card" style={{ padding: '14px 20px', borderRadius: '10px', border: '1px solid rgba(255, 255, 255, 0.08)', background: 'rgba(255, 255, 255, 0.02)' }}>
          <div className="calendar-title-group" onClick={() => setIsExpanded(true)} style={{ cursor: 'pointer' }}>
            <span>📅</span>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                <h2 style={{ fontSize: '1.15rem' }}>Session Performance Calendar</h2>
                {enableStyleToggle && (
                  <div className="calendar-style-toggle" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className={`calendar-style-btn ${activeStyleFilter === 'intraday' ? 'active intraday' : ''}`}
                      onClick={() => { setStyleFilter('intraday'); setSelectedDayStr(null); }}
                    >
                      📊 Intraday ({styleCounts.intraday})
                    </button>
                    <button
                      type="button"
                      className={`calendar-style-btn ${activeStyleFilter === 'scalp' ? 'active scalp' : ''}`}
                      onClick={() => { setStyleFilter('scalp'); setSelectedDayStr(null); }}
                    >
                      ⚡ Scalping ({styleCounts.scalp})
                    </button>
                    <button
                      type="button"
                      className={`calendar-style-btn ${activeStyleFilter === 'swing' ? 'active swing' : ''}`}
                      onClick={() => { setStyleFilter('swing'); setSelectedDayStr(null); }}
                    >
                      🌊 Swing ({styleCounts.swing})
                    </button>
                    <button
                      type="button"
                      className={`calendar-style-btn ${activeStyleFilter === 'all' ? 'active all' : ''}`}
                      onClick={() => { setStyleFilter('all'); setSelectedDayStr(null); }}
                    >
                      🌐 All ({styleCounts.all})
                    </button>
                  </div>
                )}
                <div className="calendar-market-toggle" onClick={(e) => e.stopPropagation()}>
                  <button 
                    type="button" 
                    className={`calendar-market-btn ${currentMarketFilter === 'all' ? 'active' : ''}`}
                    onClick={() => handleMarketFilterChange('all')}
                  >
                    🌐 All ({forexCount + futuresCount})
                  </button>
                  <button 
                    type="button" 
                    className={`calendar-market-btn forex ${currentMarketFilter === 'forex' ? 'active' : ''}`}
                    onClick={() => handleMarketFilterChange('forex')}
                  >
                    💱 Forex ({forexCount})
                  </button>
                  <button 
                    type="button" 
                    className={`calendar-market-btn futures ${currentMarketFilter === 'futures' ? 'active' : ''}`}
                    onClick={() => handleMarketFilterChange('futures')}
                  >
                    📈 Futures ({futuresCount})
                  </button>
                </div>
                {!isCompactViewer && (
                  <button
                    type="button"
                    className={`calendar-fees-toggle ${activeIncludeFees ? 'on' : 'off'}`}
                    onClick={(e) => { e.stopPropagation(); handleToggleFees(); }}
                    title="Turn estimated broker trading fees on or off"
                  >
                    💸 Fees: {activeIncludeFees ? 'ON' : 'OFF'}
                  </button>
                )}
                {!isCompactViewer && renderExitProfileToggle(true)}
                {!isCompactViewer && renderConfluenceDegreeToggle(true)}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', fontSize: '0.78rem', marginTop: '4px', flexWrap: 'wrap' }}>
                {currentMarketFilter === 'all' ? (
                  <>
                    <span className="market-split-label" style={{ color: 'var(--kdt-gold, #ffd700)' }}>CUMULATIVE:</span>
                    <span style={{ color: '#ccc' }}>Futures: <strong className={getPnlClass(totalFuturesR)}>{formatPNLString(totalFuturesR)} ({formatCurrency(totalFuturesR)})</strong></span>
                    <span style={{ color: 'rgba(255,255,255,0.2)' }}>|</span>
                    <span style={{ color: '#ccc' }}>Forex: <strong className={getPnlClass(totalForexR)}>{formatPNLString(totalForexR)} ({formatCurrency(totalForexR)})</strong></span>
                    <span style={{ color: 'rgba(255,255,255,0.2)' }}>|</span>
                    <span style={{ color: '#ccc' }}>Net: <strong className={getPnlClass(totalCombinedR)}>{formatPNLString(totalCombinedR)} ({formatCurrency(totalCombinedR)})</strong></span>
                  </>
                ) : currentMarketFilter === 'forex' ? (
                  <>
                    <span className="market-split-label" style={{ color: '#38bdf8' }}>FOREX CUMULATIVE:</span>
                    <span style={{ color: '#ccc' }}><strong className={getPnlClass(totalForexR)}>{formatPNLString(totalForexR)} ({formatCurrency(totalForexR)})</strong> across {forexCount} trades</span>
                  </>
                ) : (
                  <>
                    <span className="market-split-label" style={{ color: '#fbbf24' }}>FUTURES CUMULATIVE:</span>
                    <span style={{ color: '#ccc' }}><strong className={getPnlClass(totalFuturesR)}>{formatPNLString(totalFuturesR)} ({formatCurrency(totalFuturesR)})</strong> across {futuresCount} trades</span>
                  </>
                )}
                {activeWinRate !== null && (
                  <>
                    <span style={{ color: 'rgba(255,255,255,0.2)' }}>|</span>
                    <span style={{ color: '#ccc' }}>
                      WR: <strong style={{ color: '#fbbf24' }}>{activeWinRate.toFixed(1)}%</strong>{' '}
                      <span style={{ color: '#94a3b8', fontSize: '0.72rem' }}>({activeWinsCount}W/{activeLossesCount}L)</span>
                    </span>
                  </>
                )}
                {renderConfluenceDelta()}
                {renderBaselineDelta()}
                {activeIncludeFees && totalFeesR > 0 && (
                  <>
                    <span style={{ color: 'rgba(255,255,255,0.2)' }}>|</span>
                    <span style={{ color: '#f59e0b', fontSize: '0.74rem' }}>
                      Fees Deducted: -{totalFeesR.toFixed(2)}R (-${(totalFeesR * riskPerR).toFixed(2)})
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>
          <button 
            type="button" 
            className="nav-btn" 
            onClick={() => setIsExpanded(true)} 
            style={{ width: 'auto', padding: '0 16px', fontSize: '0.8rem', whiteSpace: 'nowrap' }}
          >
            Expand Calendar &darr;
          </button>
        </div>
      </div>
    );
  }

  // Render Full Calendar View
  return (
    <div className="session-calendar-wrapper font-mono">
      {/* Calendar Header */}
      <div className="calendar-header-card glass-card" style={{ padding: '16px 20px', borderRadius: '10px', border: '1px solid rgba(255, 255, 255, 0.08)', background: 'rgba(255, 255, 255, 0.02)' }}>
        <div className="calendar-title-group">
          <span>📅</span>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <h2>Session Performance Calendar</h2>
              <button 
                type="button" 
                className="nav-btn" 
                onClick={() => {
                  setSelectedDayStr(null);
                  setIsExpanded(false);
                }} 
                style={{ width: 'auto', height: '24px', padding: '0 10px', fontSize: '0.7rem' }}
              >
                Collapse &uarr;
              </button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.78rem', marginTop: '6px', flexWrap: 'wrap' }}>
              {currentMarketFilter === 'all' ? (
                <>
                  <span className="market-split-label" style={{ color: 'var(--kdt-gold, #ffd700)' }}>CUMULATIVE PERFORMANCE:</span>
                  <span style={{ color: '#ccc' }}>Futures: <strong className={getPnlClass(totalFuturesR)}>{formatPNLString(totalFuturesR)} ({formatCurrency(totalFuturesR)})</strong></span>
                  <span style={{ color: 'rgba(255,255,255,0.2)' }}>|</span>
                  <span style={{ color: '#ccc' }}>Forex: <strong className={getPnlClass(totalForexR)}>{formatPNLString(totalForexR)} ({formatCurrency(totalForexR)})</strong></span>
                  <span style={{ color: 'rgba(255,255,255,0.2)' }}>|</span>
                  <span style={{ color: '#ccc' }}>Net: <strong className={getPnlClass(totalCombinedR)}>{formatPNLString(totalCombinedR)} ({formatCurrency(totalCombinedR)})</strong></span>
                </>
              ) : currentMarketFilter === 'forex' ? (
                <>
                  <span className="market-split-label" style={{ color: '#38bdf8' }}>FOREX CUMULATIVE:</span>
                  <span style={{ color: '#ccc' }}><strong className={getPnlClass(totalForexR)}>{formatPNLString(totalForexR)} ({formatCurrency(totalForexR)})</strong> across {forexCount} trades</span>
                </>
              ) : (
                <>
                  <span className="market-split-label" style={{ color: '#fbbf24' }}>FUTURES CUMULATIVE:</span>
                  <span style={{ color: '#ccc' }}><strong className={getPnlClass(totalFuturesR)}>{formatPNLString(totalFuturesR)} ({formatCurrency(totalFuturesR)})</strong> across {futuresCount} trades</span>
                </>
              )}
              {activeWinRate !== null && (
                <>
                  <span style={{ color: 'rgba(255,255,255,0.2)' }}>|</span>
                  <span style={{ color: '#ccc' }}>
                    WR: <strong style={{ color: '#fbbf24' }}>{activeWinRate.toFixed(1)}%</strong>{' '}
                    <span style={{ color: '#94a3b8', fontSize: '0.72rem' }}>({activeWinsCount}W/{activeLossesCount}L)</span>
                  </span>
                </>
              )}
              {renderConfluenceDelta()}
              {renderBaselineDelta()}
              {activeIncludeFees && totalFeesR > 0 && (
                <>
                  <span style={{ color: 'rgba(255,255,255,0.2)' }}>|</span>
                  <span style={{ color: '#f59e0b', fontSize: '0.74rem' }}>
                    Fees Deducted: -{totalFeesR.toFixed(2)}R (-${(totalFeesR * riskPerR).toFixed(2)})
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* 12-Month Yearly P&L Strip */}
        <div className="monthly-returns-strip">
          <div className="monthly-strip-header">
            <span className="monthly-strip-title">📆 {currentYear} MONTHLY RETURNS</span>
            <span className="monthly-strip-ytd">
              {currentYear} Total ({yearTradesCount} trades):{' '}
              <strong className={getPnlClass(yearTotalR)}>
                {formatPNLString(yearTotalR)} ({formatCurrency(yearTotalR)})
              </strong>
            </span>
          </div>
          <div className="monthly-strip-grid">
            {monthlyReturns.map((m) => {
              const isSelectedMonth = m.monthIndex === currentMonth;
              const hasTrades = m.trades > 0;
              const toneClass = !hasTrades
                ? 'empty'
                : m.netR > 0.01
                ? 'positive'
                : m.netR < -0.01
                ? 'negative'
                : 'flat';

              return (
                <button
                  key={m.label}
                  type="button"
                  className={`monthly-pill ${toneClass} ${isSelectedMonth ? 'active' : ''}`}
                  onClick={() => {
                    setSelectedDayStr(null);
                    setCurrentDate(new Date(currentYear, m.monthIndex, 1));
                  }}
                  title={`${monthNames[m.monthIndex]} ${currentYear}: ${m.trades} trades (${formatPNLString(m.netR)})`}
                >
                  <span className="monthly-pill-name">{m.label}</span>
                  <span className={`monthly-pill-r ${hasTrades ? getPnlClass(m.netR) : 'text-muted'}`}>
                    {hasTrades ? formatPNLString(m.netR) : '—'}
                  </span>
                  <span className="monthly-pill-usd">
                    {hasTrades ? formatCurrency(m.netR).replace('.00', '') : '0 trades'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="calendar-controls" style={{ width: '100%', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          {enableStyleToggle && (
            <div className="calendar-style-toggle">
              <button
                type="button"
                className={`calendar-style-btn ${activeStyleFilter === 'intraday' ? 'active intraday' : ''}`}
                onClick={() => { setStyleFilter('intraday'); setSelectedDayStr(null); }}
              >
                📊 Intraday ({styleCounts.intraday})
              </button>
              <button
                type="button"
                className={`calendar-style-btn ${activeStyleFilter === 'scalp' ? 'active scalp' : ''}`}
                onClick={() => { setStyleFilter('scalp'); setSelectedDayStr(null); }}
              >
                ⚡ Scalping ({styleCounts.scalp})
              </button>
              <button
                type="button"
                className={`calendar-style-btn ${activeStyleFilter === 'swing' ? 'active swing' : ''}`}
                onClick={() => { setStyleFilter('swing'); setSelectedDayStr(null); }}
              >
                🌊 Swing ({styleCounts.swing})
              </button>
              <button
                type="button"
                className={`calendar-style-btn ${activeStyleFilter === 'all' ? 'active all' : ''}`}
                onClick={() => { setStyleFilter('all'); setSelectedDayStr(null); }}
              >
                🌐 All ({styleCounts.all})
              </button>
            </div>
          )}

          {/* Market Toggle in Main Header Controls */}
          <div className="calendar-market-toggle">
            <button 
              type="button" 
              className={`calendar-market-btn ${currentMarketFilter === 'all' ? 'active' : ''}`}
              onClick={() => handleMarketFilterChange('all')}
            >
              🌐 All ({forexCount + futuresCount})
            </button>
            <button 
              type="button" 
              className={`calendar-market-btn forex ${currentMarketFilter === 'forex' ? 'active' : ''}`}
              onClick={() => handleMarketFilterChange('forex')}
            >
              💱 Forex ({forexCount})
            </button>
            <button 
              type="button" 
              className={`calendar-market-btn futures ${currentMarketFilter === 'futures' ? 'active' : ''}`}
              onClick={() => handleMarketFilterChange('futures')}
            >
              📈 Futures ({futuresCount})
            </button>
          </div>

          {!isCompactViewer && (
            <button
              type="button"
              className={`calendar-fees-toggle ${activeIncludeFees ? 'on' : 'off'}`}
              onClick={handleToggleFees}
              title="Turn estimated broker trading fees on or off"
            >
              💸 Fees: {activeIncludeFees ? 'ON' : 'OFF'}
            </button>
          )}

          {!isCompactViewer && renderExitProfileToggle(false)}

          {!isCompactViewer && renderConfluenceDegreeToggle(false)}

          {!isCompactViewer && (
            <button
              type="button"
              className="calendar-confluence-btn"
              aria-pressed={showButtonGuide}
              onClick={() => setShowButtonGuide((prev) => !prev)}
              title="Simple plain-English guide explaining what every button on this calendar does"
            >
              📖 {showButtonGuide ? 'Hide Button Guide' : 'What Do These Buttons Do?'}
            </button>
          )}

          {/* Risk unit size selection */}
          {!isCompactViewer && (
            <div className="risk-input-group">
              <span>Risk/Trade:</span>
              <input 
                type="number" 
                className="risk-input" 
                value={riskPerR} 
                onChange={(e) => setRiskPerR(Math.max(0, parseFloat(e.target.value) || 0))}
                min="0"
                step="10"
              />
              <span>USD</span>
            </div>
          )}

          {/* Month Navigator */}
          <div className="month-navigator">
            <button type="button" className="nav-btn" onClick={handlePrevMonth}>&larr;</button>
            <span className="current-month-display">{monthNames[currentMonth]} {currentYear}</span>
            <button type="button" className="nav-btn" onClick={handleNextMonth}>&rarr;</button>
          </div>
        </div>

        {/* Plain-English Best-Case Explanation & Button Guide (Super Admin Only) */}
        {!isCompactViewer && (bestCaseMode || showButtonGuide) && (
          <div
            style={{
              marginTop: '14px',
              padding: '14px 16px',
              borderRadius: '10px',
              background: bestCaseMode ? 'rgba(16, 185, 129, 0.08)' : 'rgba(56, 189, 248, 0.07)',
              border: bestCaseMode ? '1px solid rgba(16, 185, 129, 0.35)' : '1px solid rgba(56, 189, 248, 0.28)',
              fontSize: '0.8rem',
              lineHeight: 1.55,
              color: '#e2e8f0'
            }}
          >
            {bestCaseMode && (
              <div style={{ marginBottom: showButtonGuide ? '12px' : 0 }}>
                <div style={{ fontWeight: 800, color: '#6ee7b7', marginBottom: '6px' }}>
                  ✨ BEST-CASE SMART FILTER IS ON — Why These Results Are Stronger
                </div>
                <p style={{ margin: '0 0 6px', color: '#cbd5e1' }}>
                  This view shows what each day would have made if you only took your strongest setups across{' '}
                  <strong>{activeStyleFilter === 'all' ? 'Scalp, Intraday, and Swing' : activeStyleFilter.toUpperCase()}</strong>:
                  {' '}
                  <strong className={getPnlClass(totalCombinedR)}>{formatPNLString(totalCombinedR)}</strong>
                  {' '}({activeWinRate !== null ? `${activeWinRate.toFixed(1)}% wins` : '—'}) compared to{' '}
                  <strong>{formatPNLString(unfilteredActiveTotalR)}</strong> taking every raw trade (
                  <strong className={getPnlClass(confluenceDeltaR)}>
                    {confluenceDeltaR >= 0 ? '+' : ''}{confluenceDeltaR.toFixed(2)}R difference
                  </strong>).
                </p>
                <ul style={{ margin: 0, paddingLeft: '18px', color: '#cbd5e1' }}>
                  <li><strong>Skipped Against-Trend trades:</strong> Removed setups that fought the big-picture EdgeFinder direction (historically only 14% wins).</li>
                  <li><strong>Skipped Sideways chop:</strong> Removed deadlocked flat charts where buyers and sellers were tied (0% wins on Intraday).</li>
                  <li><strong>Skipped High-Risk Reversal Scalps:</strong> Kept strong continuation scalps and moved weak reversal scalps out of the main score.</li>
                  <li><strong>Skipped Cold-Streak Assets Automatically:</strong> If an asset was losing over its last 15–20 trades, it was paused in this test—and automatically turned back on as soon as its last 4–5 trades started winning again.</li>
                  <li><strong>Kept ALL Sessions Open:</strong> London, New York, and Asia trades are all still included here—nothing was cut by session.</li>
                </ul>
              </div>
            )}

            {showButtonGuide && (
              <div>
                <div style={{ fontWeight: 800, color: '#7dd3fc', marginBottom: '6px' }}>
                  📖 Simple Guide — What Every Button On This Calendar Does
                </div>
                <ul style={{ margin: 0, paddingLeft: '18px', color: '#cbd5e1' }}>
                  <li><strong>Intraday / Scalping / Swing / All:</strong> Switches the calendar between quick scalps, same-day trades, multi-day swings, or all three together.</li>
                  <li><strong>All / Forex / Futures:</strong> Filters the calendar to show only Forex currency pairs, only Futures contracts, or both.</li>
                  <li><strong>✨ Best-Case Filter:</strong> Turns on our smart simulation so you can see what each day would have made without the worst-performing setups and cold-streak assets.</li>
                  <li><strong>🛡️ Scalp Rules:</strong> Turns our live Scalping trend-match rule on or off so you can compare before vs. after.</li>
                  <li><strong>All Levels / Strong / Agrees / Against Trend:</strong> Lets you check how trades performed depending on how strongly EdgeFinder agreed with them.</li>
                  <li><strong>⚡ Quick 0.5R / 🎯 1.5R / 🎯 2R / ⚖️ 80/20 Live / 🚀 3R:</strong> Tests different profit-taking styles on the exact same trades to see which exit pays best.</li>
                  <li><strong>💸 Fees ON/OFF:</strong> Subtracts estimated broker fees from every trade so you see realistic net profit.</li>
                  <li><strong>Risk/Trade ($):</strong> Converts your R results into dollars based on how much you risk per trade (example: $100 per 1R).</li>
                </ul>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Macro Catalyst Legend & Month Quick-Jump Bar (Super Admin Only) */}
      {!isCompactViewer && (
      <div className="calendar-macro-legend-bar glass-card">
        <div className="macro-legend-keys">
          <span className="macro-legend-heading">MACRO CATALYSTS:</span>
          <span className="macro-key-item" title="US Consumer Price Index (08:30 AM ET)">
            <span className="day-macro-badge macro-cpi">CPI</span>
            <span className="macro-key-desc">08:30 ET</span>
          </span>
          <span className="macro-key-item" title="US Non-Farm Payrolls (08:30 AM ET)">
            <span className="day-macro-badge macro-nfp">NFP</span>
            <span className="macro-key-desc">08:30 ET</span>
          </span>
          <span className="macro-key-item" title="FOMC Rate Decision & Statement (02:00 PM ET)">
            <span className="day-macro-badge macro-fomc">FOMC</span>
            <span className="macro-key-desc">14:00 ET</span>
          </span>
          <span className="macro-key-item" title="US General & Midterm Election Day and Next-Day Election Results">
            <span className="day-macro-badge macro-election">ELECTION DAY</span>
            <span className="macro-key-desc">Vote / Results</span>
          </span>
          <span className="macro-legend-divider">|</span>
          <span className="session-legend-group">
            <span className="session-legend-item"><span className="session-dot asia" />Asia</span>
            <span className="session-legend-item"><span className="session-dot london" />London</span>
            <span className="session-legend-item"><span className="session-dot ny_am" />NY AM</span>
            <span className="session-legend-item"><span className="session-dot ny_pm" />NY PM</span>
          </span>
        </div>

        <div className="macro-legend-right">
          {monthMacroDays.length > 0 && (
            <div className="macro-month-chips">
              <span className="macro-legend-heading">{shortMonthNames[currentMonth]} RELEASES:</span>
              {monthMacroDays.map((dayCell) => {
                const primaryType = dayCell.macroEvents[0].type;
                const combinedLabel = dayCell.macroEvents.map((e) => e.label).join('/');
                const isSelected = selectedDayStr === dayCell.dateStr;
                return (
                  <button
                    key={dayCell.dateStr}
                    type="button"
                    className={`macro-month-chip macro-${primaryType.toLowerCase()} ${isSelected ? 'active' : ''}`}
                    onClick={() => handleDayClick(dayCell)}
                    title={dayCell.macroEvents.map((e) => `${e.title} (${e.timeET})`).join(' · ')}
                  >
                    <span>{shortMonthNames[currentMonth]} {dayCell.dayNum}</span>
                    <span className="macro-chip-type">{combinedLabel}</span>
                    {dayCell.hasActivity && (
                      <span className={`macro-chip-r ${getPnlClass(dayCell.totalR)}`}>
                        {formatPNLString(dayCell.totalR)}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          <button
            type="button"
            className="asset-perf-trigger-btn"
            onClick={() => setShowAssetPerfModal(true)}
            title="Compare top performing vs worst performing assets across All Time, 30D, 7D, or custom date range with style & EdgeFinder filters"
          >
            <span aria-hidden="true">📊</span>
            <span>Top vs Worst Assets</span>
          </button>
        </div>
      </div>
      )}

      {/* Weekdays Header */}
      <div className="calendar-grid">
        {weekdayNames.map(dayName => (
          <div key={dayName} className="weekday-header">
            {dayName}
          </div>
        ))}

        {/* Days Grid */}
        {calendarCells.map((cell, idx) => {
          const isToday = cell.dateStr === todayStr;
          const primaryMacroClass = cell.macroEvents.length > 0
            ? `has-macro-event macro-${cell.macroEvents[0].type.toLowerCase()}`
            : '';
          const cellClasses = [
            'calendar-day-cell',
            !cell.isCurrentMonth ? 'outside-month' : '',
            isToday ? 'today' : '',
            cell.hasActivity ? 'has-trades' : '',
            primaryMacroClass,
            selectedDayStr === cell.dateStr ? 'selected' : ''
          ].filter(Boolean).join(' ');

          const showR = cell.hasActivity ? formatPNLString(cell.totalR) : '';
          const showPL = cell.hasActivity ? formatCurrency(cell.totalR) : '';
          const pnlClass = getPnlClass(cell.totalR);

          return (
            <div 
              key={`${cell.dateStr}-${idx}`} 
              className={cellClasses}
              onClick={() => handleDayClick(cell)}
              style={selectedDayStr === cell.dateStr ? { borderColor: 'var(--kdt-gold, #ffd700)', background: 'rgba(255,215,0,0.08)' } : {}}
            >
              <div className="day-cell-header">
                <div className="day-number">{cell.dayNum}</div>
                {cell.macroEvents.length > 0 && (
                  <div className="day-macro-badges">
                    {cell.macroEvents.map((ev) => (
                      <span
                        key={`${cell.dateStr}-${ev.type}`}
                        className={`day-macro-badge macro-${ev.type.toLowerCase()}`}
                        title={`${ev.title} (${ev.timeET}) — ${ev.impactNote}`}
                      >
                        {ev.label}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              
              {cell.hasActivity && (
                <div className="day-pnl-summary">
                  <div className="day-combined-pnl">
                    <span className={`r-pnl-pill ${pnlClass}`} style={{ fontWeight: 900 }}>
                      {showR}
                    </span>
                    <span className="dollar-pnl-sub">
                      {showPL}
                    </span>
                  </div>

                  {showDailyTradeCount && (
                    <div
                      className="day-trade-count"
                      title={
                        currentMarketFilter === 'all'
                          ? `${cell.tradeCount} ${cell.tradeCount === 1 ? 'trade' : 'trades'} taken (FUT: ${cell.futuresCount} · FX: ${cell.forexCount})`
                          : `${cell.tradeCount} ${cell.tradeCount === 1 ? 'trade' : 'trades'} taken`
                      }
                    >
                      {cell.tradeCount} {cell.tradeCount === 1 ? 'trade' : 'trades'}
                    </div>
                  )}

                  <div className="day-market-splits">
                    <span className="day-split-tag" title="Futures Realized R">
                      <span className="day-split-label">FUT</span>
                      <span className={`day-split-val ${getPnlClass(cell.futuresR)}`}>
                        {formatPNLString(cell.futuresR)}
                      </span>
                    </span>
                    <span className="day-split-divider">•</span>
                    <span className="day-split-tag" title="Forex Realized R">
                      <span className="day-split-label">FX</span>
                      <span className={`day-split-val ${getPnlClass(cell.forexR)}`}>
                        {formatPNLString(cell.forexR)}
                      </span>
                    </span>
                  </div>
                </div>
              )}

              {/* Dots representing active sessions on that day */}
              <div className="day-session-dots">
                {cell.sessions.asia.trades.length > 0 && <span className="session-dot asia" title="Asia Session" />}
                {cell.sessions.london.trades.length > 0 && <span className="session-dot london" title="London Session" />}
                {cell.sessions.ny_am.trades.length > 0 && <span className="session-dot ny_am" title="NY AM Session" />}
                {cell.sessions.ny_pm.trades.length > 0 && <span className="session-dot ny_pm" title="NY PM Session" />}
              </div>
            </div>
          );
        })}
      </div>

      {/* Expanded Details Drawer */}
      {selectedDayData && (
        <div className="calendar-details-drawer glass-card">
          <div className="drawer-header">
            <span className="drawer-title">
              🔍 PERFORMANCE DETAILS: {formatPlainDateHeading(selectedDayData.dateStr)}
            </span>
            <div className="drawer-summary-stats" style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              {showDailyTradeCount && (
                <span className="drawer-stat-pill">
                  Trades: <strong>{selectedDayData.tradeCount}</strong>
                </span>
              )}
              <span className="drawer-stat-pill">
                Net Result: <strong className={getPnlClass(selectedDayData.totalR)}>{formatPNLString(selectedDayData.totalR)} ({formatCurrency(selectedDayData.totalR)})</strong>
              </span>
              <span className="drawer-stat-pill">
                Futures: <strong className={getPnlClass(dayFuturesR)}>{formatPNLString(dayFuturesR)}</strong>
              </span>
              <span className="drawer-stat-pill">
                Forex: <strong className={getPnlClass(dayForexR)}>{formatPNLString(dayForexR)}</strong>
              </span>
              <button type="button" className="close-drawer-btn" onClick={() => setSelectedDayStr(null)} style={{ marginLeft: '10px' }}>&times;</button>
            </div>
          </div>

          {selectedDayData.macroEvents.length > 0 && (
            <div className="drawer-macro-banner">
              {selectedDayData.macroEvents.map((ev) => (
                <div key={`${selectedDayData.dateStr}-${ev.type}`} className={`drawer-macro-item macro-${ev.type.toLowerCase()}`}>
                  <div className="drawer-macro-item-head">
                    <span className={`day-macro-badge macro-${ev.type.toLowerCase()}`}>{ev.label}</span>
                    <strong className="drawer-macro-title">{ev.title}</strong>
                    <span className="drawer-macro-time">{ev.timeET}</span>
                    {(ev.actual || ev.forecast || ev.previous) && (
                      <span className="drawer-macro-figures">
                        {ev.actual && <span>Actual: <strong>{ev.actual}</strong></span>}
                        {ev.forecast && <span>Forecast: <strong>{ev.forecast}</strong></span>}
                        {ev.previous && <span>Prev: <strong>{ev.previous}</strong></span>}
                      </span>
                    )}
                  </div>
                  <p className="drawer-macro-note">{ev.impactNote}</p>
                </div>
              ))}
            </div>
          )}

          <div className="sessions-details-grid">
            {/* 4 Sessions */}
            {(['asia', 'london', 'ny_am', 'ny_pm'] as SessionType[]).map((sessionKey) => {
              const sessionData = selectedDayData.sessions[sessionKey];
              const sessionNameFormatted = sessionKey === 'ny_am' ? 'NY AM' : sessionKey === 'ny_pm' ? 'NY PM' : sessionKey.toUpperCase();
              const hasActivity = sessionData.trades.length > 0;
              const cardClass = `session-detail-card ${sessionKey}-session-card ${hasActivity ? 'has-activity' : ''}`;
              const sessionPnlStr = formatPNLString(sessionData.totalR);
              const sessionDolStr = formatCurrency(sessionData.totalR);

              return (
                <div key={sessionKey} className={cardClass}>
                  <div className="session-card-header">
                    <span className="session-card-title">
                      <span className={`session-dot ${sessionKey}`} style={{ width: '8px', height: '8px' }}></span>
                      {sessionNameFormatted} SESSION
                      {showDailyTradeCount && hasActivity && (
                        <span className="session-trade-count-badge">
                          {sessionData.trades.length}
                        </span>
                      )}
                    </span>
                    {hasActivity && (
                      <span className={`session-card-pnl ${getPnlClass(sessionData.totalR)}`}>
                        {sessionPnlStr} ({sessionDolStr})
                      </span>
                    )}
                  </div>

                  <div className="session-trades-list">
                    {hasActivity ? (
                      sessionData.trades.map((trade) => {
                        const isTp2 = Boolean(trade.outcome_type?.includes('tp2'));
                        const isTpWinner = Boolean(
                          trade.outcome_type?.includes('tp') ||
                            (trade.outcome_type?.includes('be') && trade.was_runner)
                        );
                        const isWin = isTpWinner;
                        const isLoss = trade.outcome_type?.includes('sl');
                        const r1Val = trade.r_multiple_1 && Number(trade.r_multiple_1) > 0 ? Number(trade.r_multiple_1) : 2;
                        const r2Val = trade.r_multiple_2 && Number(trade.r_multiple_2) > 0 ? Number(trade.r_multiple_2) : 3;
                        const grossR = getAccurateRealizedR(trade, exitProfile);
                        const feeR = estimateTradeFeeR(trade);
                        const tradeR = getEffectiveRealizedR(trade, activeIncludeFees, exitProfile);
                        const tradePnlClass = getPnlClass(tradeR);
                        const tradeStyle = getTradeStyleCategory(trade);
                        const telegramId = formatTelegramTradeId({ id: trade.setup_id || trade.id, instrument: trade.instrument });
                        const isCopied = copiedTradeId === trade.id || copiedTradeId === trade.setup_id;

                        const entryPrice = trade.entry_price || trade.entry_price_executed || trade.entry_price_recorded || trade.entry_zone_mid || 0;
                        const initialStop = trade.initial_stop || trade.stop || 0;
                        const exitPrice = trade.execution_price || (
                          trade.outcome_type?.includes('tp1') ? trade.tp1 :
                          trade.outcome_type?.includes('tp2') ? (trade.tp2 || trade.tp1) :
                          trade.outcome_type?.includes('sl') ? initialStop :
                          trade.outcome_type?.includes('be') ? entryPrice : undefined
                        );

                        return (
                          <div 
                            key={trade.id} 
                            className="session-trade-item"
                            onClick={() => setSelectedReviewSetup(convertOutcomeToSetup(trade, activeIncludeFees, exitProfile))}
                            title="Click to review trade audit and open chart view"
                          >
                            <div className="trade-item-header">
                              <span className="trade-symbol-bias">
                                {trade.instrument || 'SETUP'}
                                <span
                                  className="trade-strat-badge"
                                  style={{
                                    background: tradeStyle === 'scalp'
                                      ? 'rgba(245, 158, 11, 0.16)'
                                      : tradeStyle === 'swing'
                                      ? 'rgba(16, 185, 129, 0.16)'
                                      : 'rgba(99, 102, 241, 0.16)',
                                    border: `1px solid ${tradeStyle === 'scalp' ? '#f59e0b' : tradeStyle === 'swing' ? '#10b981' : '#818cf8'}`,
                                    color: tradeStyle === 'scalp' ? '#fbbf24' : tradeStyle === 'swing' ? '#34d399' : '#a5b4fc',
                                    fontSize: '0.6rem',
                                    fontWeight: 800,
                                    padding: '1px 5px',
                                    borderRadius: '4px',
                                  }}
                                >
                                  {tradeStyle === 'scalp' ? '⚡ SCALP' : tradeStyle === 'swing' ? '🌊 SWING' : '📊 INTRADAY'}
                                </span>
                                <span 
                                  className="trade-strat-badge" 
                                  style={{ 
                                    background: getOutcomeMarket(trade) === 'forex' ? 'rgba(56, 189, 248, 0.15)' : 'rgba(168, 85, 247, 0.15)',
                                    border: `1px solid ${getOutcomeMarket(trade) === 'forex' ? '#38bdf8' : '#a855f7'}`,
                                    color: getOutcomeMarket(trade) === 'forex' ? '#38bdf8' : '#c084fc',
                                    fontSize: '0.62rem',
                                    fontWeight: 800,
                                    padding: '1px 5px',
                                    borderRadius: '4px'
                                  }}
                                >
                                  {getOutcomeMarket(trade) === 'forex' ? '💱 FX' : '📈 FUT'}
                                </span>
                                <span className={`trade-strat-badge ${trade.bias}`}>
                                  {trade.bias?.toUpperCase()}
                                </span>
                                {(() => {
                                  const deg = getTradeConfluenceDegree(trade);
                                  const degMeta = deg ? CONFLUENCE_DEGREE_OPTIONS.find((o) => o.id === deg) : null;
                                  if (!degMeta) return null;
                                  return (
                                    <span
                                      className="trade-confluence-badge"
                                      data-degree={degMeta.id}
                                      title={degMeta.title}
                                    >
                                      {degMeta.badgeText}
                                    </span>
                                  );
                                })()}
                                <span 
                                  className="trade-card-id-badge font-mono"
                                  title={`Trade ID: ${trade.setup_id || trade.id}\nClick to copy Trade ID`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    navigator.clipboard.writeText(telegramId);
                                    setCopiedTradeId(trade.id);
                                    setTimeout(() => setCopiedTradeId(null), 2000);
                                  }}
                                >
                                  {isCopied ? '✓ COPIED' : telegramId}
                                </span>
                              </span>
                              <span 
                                className="trade-outcome-pill" 
                                style={{
                                  background: isWin ? 'rgba(0, 230, 118, 0.15)' : isLoss ? 'rgba(255, 82, 82, 0.15)' : 'rgba(255, 255, 255, 0.08)',
                                  color: isWin ? '#00e676' : isLoss ? '#ff5252' : '#ccc'
                                }}
                              >
                                {trade.outcome_type?.toUpperCase()}
                              </span>
                            </div>

                            {/* Execution & Levels Grid */}
                            <div className="trade-levels-grid font-mono">
                              <div className="trade-level-col">
                                <span className="trade-level-label">Entry → Exit</span>
                                <span className="trade-level-val">
                                  {entryPrice > 0 ? entryPrice : '--'} → {exitPrice !== undefined && exitPrice > 0 ? exitPrice : '--'}
                                </span>
                              </div>
                              <div className="trade-level-col">
                                <span className="trade-level-label">Initial Stop</span>
                                <span className="trade-level-val" style={{ color: '#ff5252' }}>
                                  {initialStop > 0 ? initialStop : '--'}
                                </span>
                              </div>
                              <div className="trade-level-col">
                                <span className="trade-level-label">Target 1</span>
                                <span className="trade-level-val" style={{ color: '#00e676' }}>
                                  {trade.tp1 ? `${trade.tp1} (+${trade.r_multiple_1 || 2}R)` : '--'}
                                </span>
                              </div>
                              <div className="trade-level-col">
                                <span className="trade-level-label">Target 2</span>
                                <span className="trade-level-val" style={{ color: '#ffd700' }}>
                                  {trade.tp2 ? `${trade.tp2} (+${trade.r_multiple_2 || 3}R)` : '--'}
                                </span>
                              </div>
                            </div>
                            
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', fontSize: '0.78rem', gap: '8px', flexWrap: 'wrap' }}>
                              <span style={{ color: 'var(--kdt-text-muted, #888)' }}>
                                Strategy: <span style={{ color: '#fff' }}>{trade.strategy_id || 'manna_snd'}</span>
                                {activeIncludeFees && (
                                  <span style={{ color: '#f59e0b', marginLeft: '6px', fontSize: '0.7rem' }}>
                                    (Gross {formatPNLString(grossR)} · Fee -{feeR.toFixed(2)}R)
                                  </span>
                                )}
                              </span>
                              <span className={`trade-pnl-value ${tradePnlClass}`}>
                                {formatPNLString(tradeR)} ({formatCurrency(tradeR)})
                              </span>
                            </div>

                            {(isWin || grossR > 0) && (
                              <div style={{ fontSize: '0.67rem', color: '#a78bfa', background: 'rgba(167,139,250,0.1)', padding: '3px 8px', borderRadius: '4px', border: '1px solid rgba(167,139,250,0.25)', marginTop: '4px', display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                                <span>
                                  {exitProfile === 'all_0_5r'
                                    ? '⚡ All 0.5R Sim:'
                                    : exitProfile === 'all_1_5r'
                                    ? '🎯 All 1.5R Sim:'
                                    : exitProfile === 'all_2r'
                                    ? '🎯 All 2R Sim:'
                                    : exitProfile === 'all_3r'
                                    ? '🚀 All 3R Sim:'
                                    : '⚡ 80/20 Scale-Out:'}
                                </span>
                                <strong>
                                  {exitProfile === 'all_0_5r'
                                    ? isWin
                                      ? `100% @ 0.50R (+0.50R)`
                                      : `100% @ 0.50R (+0.50R) — MFE reached ${(getTradeMfeR(trade) ?? 0.5).toFixed(2)}R before SL`
                                    : exitProfile === 'all_1_5r'
                                    ? isWin
                                      ? `100% @ 1.50R (+1.50R)`
                                      : `100% @ 1.50R (+1.50R) — MFE reached ${(getTradeMfeR(trade) ?? 1.5).toFixed(2)}R before SL`
                                    : exitProfile === 'all_2r'
                                    ? `100% @ ${r1Val}R (+${r1Val.toFixed(2)}R)`
                                    : exitProfile === 'all_3r'
                                    ? isTp2
                                      ? `100% @ ${r2Val}R (+${r2Val.toFixed(2)}R)`
                                      : `100% @ BE (+0.00R) — hit ${r1Val}R, missed ${r2Val}R`
                                    : isTp2
                                    ? `80% @ ${r1Val}R (+${(r1Val * 0.8).toFixed(2)}R) + 20% @ ${r2Val}R (+${(r2Val * 0.2).toFixed(2)}R) = +${((r1Val * 0.8) + (r2Val * 0.2)).toFixed(2)}R`
                                    : `80% @ ${r1Val}R (+${(r1Val * 0.8).toFixed(2)}R) + 20% @ BE (+0.00R) = +${(r1Val * 0.8).toFixed(2)}R`}
                                </strong>
                              </div>
                            )}

                            <div className="trade-item-footer">
                              <span>Conviction: {trade.conviction_score || 85}%</span>
                              <span>
                                {trade.holding_duration_min !== undefined ? `${trade.holding_duration_min}m · ` : ''}
                                {trade.time_exited ? new Date(trade.time_exited).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'America/New_York' }) + ' ET' : ''}
                              </span>
                            </div>

                            <button
                              type="button"
                              className="trade-review-btn font-mono"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedReviewSetup(convertOutcomeToSetup(trade, activeIncludeFees, exitProfile));
                              }}
                            >
                              📊 Review Trade & Chart View
                            </button>
                          </div>
                        );
                      })
                    ) : (
                      <div className="no-trades-placeholder">No Concluded Trades</div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Full Trade Review & Interactive Chart View Modal */}
      {selectedReviewSetup && (
        <SetupChartModal
          setup={selectedReviewSetup}
          onClose={() => setSelectedReviewSetup(null)}
        />
      )}

      {/* Prop Firm Simulator Modal (Super Admin: Elite Fractal & Manna SnD) */}
      {enablePropSimulator && showPropSimModal && (
        <PropFirmSimulatorModal
          outcomes={propSimStrategyOutcomes}
          initialMarket={currentMarketFilter === 'forex' ? 'forex' : 'futures'}
          strategyLabel={propSimulatorLabel}
          onClose={() => setShowPropSimModal(false)}
        />
      )}

      {/* Top vs Worst Performing Assets Modal (All Time / 30D / 7D / Custom + Style & EdgeFinder Filters) */}
      {showAssetPerfModal && (
        <AssetPerformanceModal
          outcomes={assetPerfBaseOutcomes}
          includeFees={activeIncludeFees}
          exitProfile={exitProfile}
          riskPerR={riskPerR}
          enableStyleToggle={enableStyleToggle}
          initialStyleFilter={activeStyleFilter}
          initialSelectedDegrees={selectedDegrees}
          confluenceLookup={confluenceLookup}
          hasAnyConfluenceData={hasAnyConfluenceData}
          confluenceLoaded={confluenceLoaded}
          marketLabel={
            currentMarketFilter === 'forex'
              ? 'Forex'
              : currentMarketFilter === 'futures'
              ? 'Futures'
              : 'All Markets'
          }
          onClose={() => setShowAssetPerfModal(false)}
        />
      )}
    </div>
  );
}

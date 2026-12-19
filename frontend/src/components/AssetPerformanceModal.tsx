import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getTodayPlainDateStr } from '../data/macroCalendarDates';
import {
  getAccurateRealizedR,
  getEffectiveRealizedR,
  getETTradingDayAndSession,
  getTradeMarketCategory,
  getTradeStyleCategory,
  type ExitProfile,
  type TradingStyleFilter,
} from '../utils/rAccounting';
import './AssetPerformanceModal.css';

export type AssetConfluenceDegreeKey =
  | 'STRONG_CONFLUENCE'
  | 'EDGEFINDER_AGREES'
  | 'PARTIAL_CONFLUENCE'
  | 'EDGEFINDER_NEUTRAL'
  | 'COUNTER_MACRO_BIAS';

const CONFLUENCE_DEGREE_OPTIONS: Array<{
  id: AssetConfluenceDegreeKey;
  shortLabel: string;
  title: string;
}> = [
  {
    id: 'STRONG_CONFLUENCE',
    shortLabel: '✓ Strong',
    title: 'Strong Confluence (3/3 TF): All 3 EdgeFinder horizons align with signal (click to multi-select)',
  },
  {
    id: 'EDGEFINDER_AGREES',
    shortLabel: '✓ EF Agrees',
    title: 'EdgeFinder Agrees: Intraday EdgeFinder agrees or 2+ horizons agree with 0 opposing (click to multi-select)',
  },
  {
    id: 'PARTIAL_CONFLUENCE',
    shortLabel: '◐ Partial',
    title: 'Partial Confluence: 1 EdgeFinder horizon agrees while wider horizons are mixed (click to multi-select)',
  },
  {
    id: 'EDGEFINDER_NEUTRAL',
    shortLabel: '≈ EF Neutral',
    title: 'EdgeFinder Neutral: EdgeFinder macro & flow scores are neutral/balanced (click to multi-select)',
  },
  {
    id: 'COUNTER_MACRO_BIAS',
    shortLabel: '! Counter Macro',
    title: 'Counter Macro Bias: Signal opposes Intraday EdgeFinder or 2+ horizons without support (click to multi-select)',
  },
];

const STYLE_FILTER_OPTIONS: Array<{
  id: TradingStyleFilter;
  label: string;
}> = [
  { id: 'all', label: 'All Styles' },
  { id: 'scalp', label: 'Scalp' },
  { id: 'intraday', label: 'Intraday' },
  { id: 'swing', label: 'Swing' },
];

export interface AssetPerfOutcomeLike {
  id: string;
  setup_id?: string;
  trade_id?: string;
  instrument?: string;
  market?: string;
  setup_market?: string;
  strategy_id?: string;
  trading_style?: string;
  timeframe?: string;
  htf_timeframe?: string;
  entry_timeframe?: string;
  outcome_type?: string;
  invalidation_reason?: string;
  was_runner?: boolean | number;
  realized_r?: number;
  realized_pl?: number;
  entry_price?: number;
  entry_price_recorded?: number;
  entry_price_executed?: number;
  entry_zone_mid?: number;
  initial_stop?: number;
  stop?: number;
  r_multiple_1?: number;
  r_multiple_2?: number;
  mfe?: number | null;
  mfe_r?: number | null;
  mae?: number | null;
  mae_r?: number | null;
  audit_status?: string | null;
  metadata?: string | Record<string, unknown> | null;
  time_exited?: string;
  execution_time?: string;
  created_at?: string;
  confluence_category?: AssetConfluenceDegreeKey;
}

interface AssetPerformanceModalProps {
  outcomes: AssetPerfOutcomeLike[];
  includeFees: boolean;
  exitProfile: ExitProfile;
  riskPerR: number;
  marketLabel: string;
  enableStyleToggle?: boolean;
  initialStyleFilter?: TradingStyleFilter;
  initialSelectedDegrees?: AssetConfluenceDegreeKey[];
  confluenceLookup?: Record<string, AssetConfluenceDegreeKey>;
  hasAnyConfluenceData?: boolean;
  confluenceLoaded?: boolean;
  onClose: () => void;
}

interface AssetStats {
  instrument: string;
  market: 'forex' | 'futures';
  trades: number;
  wins: number;
  losses: number;
  bes: number;
  winRate: number;
  netR: number;
  avgR: number;
}

type PeriodMode = 'all' | '30d' | '7d' | 'custom';
type ViewMode = 'compare' | 'all';

function getTodayETPlainDateStr(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return getTodayPlainDateStr();
  }
}

function shiftPlainDate(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const shifted = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  const yy = shifted.getUTCFullYear();
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(shifted.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function formatShortPlainDate(dateStr: string, includeYear = false): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return dateStr;
  const safeNoon = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return safeNoon.toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    ...(includeYear ? { year: 'numeric' } : {}),
  });
}

function formatR(val: number): string {
  const sign = val > 0 ? '+' : '';
  return `${sign}${val.toFixed(2)}R`;
}

function formatUsd(rVal: number, riskPerR: number): string {
  const usd = rVal * riskPerR;
  const sign = usd > 0 ? '+$' : usd < 0 ? '-$' : '$';
  return `${sign}${Math.abs(usd).toFixed(0)}`;
}

function getToneClass(val: number): string {
  if (val > 0.01) return 'is-positive';
  if (val < -0.01) return 'is-negative';
  return 'is-neutral';
}

export function AssetPerformanceModal({
  outcomes,
  includeFees,
  exitProfile,
  riskPerR,
  marketLabel,
  enableStyleToggle = true,
  initialStyleFilter = 'all',
  initialSelectedDegrees = [],
  confluenceLookup = {},
  hasAnyConfluenceData = false,
  confluenceLoaded = true,
  onClose,
}: AssetPerformanceModalProps) {
  const todayETStr = useMemo(() => getTodayETPlainDateStr(), []);
  const [periodMode, setPeriodMode] = useState<PeriodMode>('30d');
  const [customStartDate, setCustomStartDate] = useState<string>(() =>
    shiftPlainDate(getTodayETPlainDateStr(), -29)
  );
  const [customEndDate, setCustomEndDate] = useState<string>(() => getTodayETPlainDateStr());
  const [styleFilter, setStyleFilter] = useState<TradingStyleFilter>(
    enableStyleToggle ? initialStyleFilter : 'intraday'
  );
  const [selectedDegrees, setSelectedDegrees] = useState<AssetConfluenceDegreeKey[]>(
    initialSelectedDegrees
  );
  const [viewMode, setViewMode] = useState<ViewMode>('compare');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  const headingId = useId();
  const topCaptionId = useId();
  const worstCaptionId = useId();
  const allCaptionId = useId();
  const customStartId = useId();
  const customEndId = useId();

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Open native modal <dialog> in the top layer, handle native close, and polyfill light-dismiss where closedBy is absent (e.g. Safari)
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (!dialog.open) {
      dialog.showModal();
    }

    const handleClose = () => {
      onCloseRef.current();
    };
    dialog.addEventListener('close', handleClose);

    let removeFallback: (() => void) | undefined;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          dialog.close();
        }
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onPointerDown);
      dialog.addEventListener('pointerup', onPointerUp);
      removeFallback = () => {
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
      removeFallback?.();
      if (dialog.open) {
        dialog.close();
      }
    };
  }, []);

  const activeStyleFilter: TradingStyleFilter = enableStyleToggle ? styleFilter : 'intraday';

  const normalizedCustomRange = useMemo(() => {
    const start = customStartDate.trim();
    const end = customEndDate.trim();
    if (start && end && start > end) {
      return { start: end, end: start, wasSwapped: true };
    }
    return { start, end, wasSwapped: false };
  }, [customStartDate, customEndDate]);

  const cutoffDateStr = useMemo(() => {
    if (periodMode === '7d') return shiftPlainDate(todayETStr, -6);
    if (periodMode === '30d') return shiftPlainDate(todayETStr, -29);
    return '';
  }, [todayETStr, periodMode]);

  const toggleConfluenceDegree = (deg: AssetConfluenceDegreeKey) => {
    setSelectedDegrees((prev) =>
      prev.includes(deg) ? prev.filter((d) => d !== deg) : [...prev, deg]
    );
  };

  // Pre-compute tradingDay, style, and EdgeFinder confluence degree once per outcome
  const enrichedOutcomes = useMemo(() => {
    const rows: Array<{
      outcome: AssetPerfOutcomeLike;
      tradingDay: string;
      style: 'scalp' | 'intraday' | 'swing';
      degree: AssetConfluenceDegreeKey | null;
    }> = [];
    let earliestDay = '';
    let latestDay = '';

    for (const o of outcomes) {
      const timeToUse = o.time_exited || o.execution_time || o.created_at;
      if (!timeToUse) continue;

      const { tradingDay, isWeekend } = getETTradingDayAndSession(timeToUse);
      if (!tradingDay || isWeekend) continue;

      if (!earliestDay || tradingDay < earliestDay) earliestDay = tradingDay;
      if (!latestDay || tradingDay > latestDay) latestDay = tradingDay;

      const style = getTradeStyleCategory(o);
      const rawId = String(o.setup_id || o.trade_id || o.id || '').replace(/^mtf_out_/, '');
      const degree: AssetConfluenceDegreeKey | null =
        o.confluence_category || (rawId && confluenceLookup[rawId] ? confluenceLookup[rawId] : null);

      rows.push({ outcome: o, tradingDay, style, degree });
    }

    return { rows, earliestDay, latestDay };
  }, [outcomes, confluenceLookup]);

  const dateFilteredRows = useMemo(() => {
    return enrichedOutcomes.rows.filter(({ tradingDay }) => {
      if (periodMode === 'all') return true;
      if (periodMode === '7d' || periodMode === '30d') {
        return tradingDay >= cutoffDateStr;
      }
      if (normalizedCustomRange.start && tradingDay < normalizedCustomRange.start) return false;
      if (normalizedCustomRange.end && tradingDay > normalizedCustomRange.end) return false;
      return true;
    });
  }, [enrichedOutcomes.rows, periodMode, cutoffDateStr, normalizedCustomRange]);

  const matchesDegrees = (degree: AssetConfluenceDegreeKey | null): boolean => {
    if (selectedDegrees.length === 0) return true;
    if (!hasAnyConfluenceData && !confluenceLoaded) return true;
    return degree !== null && selectedDegrees.includes(degree);
  };

  // Cross-filtered counts for Style buttons (respecting active date range + EdgeFinder selection)
  const styleCounts = useMemo(() => {
    const counts: Record<TradingStyleFilter, number> = {
      all: 0,
      scalp: 0,
      intraday: 0,
      swing: 0,
    };
    for (const row of dateFilteredRows) {
      if (!matchesDegrees(row.degree)) continue;
      counts[row.style] += 1;
      counts.all += 1;
    }
    return counts;
  }, [dateFilteredRows, selectedDegrees, hasAnyConfluenceData, confluenceLoaded]);

  // Cross-filtered counts for EdgeFinder degree buttons (respecting active date range + Style selection)
  const degreeCounts = useMemo(() => {
    const counts: Record<AssetConfluenceDegreeKey, number> = {
      STRONG_CONFLUENCE: 0,
      EDGEFINDER_AGREES: 0,
      PARTIAL_CONFLUENCE: 0,
      EDGEFINDER_NEUTRAL: 0,
      COUNTER_MACRO_BIAS: 0,
    };
    let allCount = 0;
    for (const row of dateFilteredRows) {
      if (activeStyleFilter !== 'all' && row.style !== activeStyleFilter) continue;
      allCount += 1;
      if (row.degree && counts[row.degree] !== undefined) {
        counts[row.degree] += 1;
      }
    }
    return { counts, allCount };
  }, [dateFilteredRows, activeStyleFilter]);

  const {
    allSorted,
    topAssets,
    worstAssets,
    totalTrades,
    totalNetR,
    profitableCount,
    losingCount,
    maxAbsR,
    hasMixedSigns,
  } = useMemo(() => {
    const map = new Map<string, {
      instrument: string;
      market: 'forex' | 'futures';
      trades: number;
      wins: number;
      losses: number;
      bes: number;
      netR: number;
    }>();

    let tradesSum = 0;
    let netRSum = 0;

    for (const { outcome: o, style, degree } of dateFilteredRows) {
      if (activeStyleFilter !== 'all' && style !== activeStyleFilter) continue;
      if (!matchesDegrees(degree)) continue;

      const instrument = (o.instrument || 'UNKNOWN').trim();
      const market = getTradeMarketCategory(o);
      const grossR = getAccurateRealizedR(o, exitProfile);
      const r = getEffectiveRealizedR(o, includeFees, exitProfile);
      const isWin = grossR > 0.005;
      const isLoss = grossR < -0.005;

      let entry = map.get(instrument);
      if (!entry) {
        entry = {
          instrument,
          market,
          trades: 0,
          wins: 0,
          losses: 0,
          bes: 0,
          netR: 0,
        };
        map.set(instrument, entry);
      }

      entry.trades += 1;
      entry.netR += r;
      if (isWin) {
        entry.wins += 1;
      } else if (isLoss) {
        entry.losses += 1;
      } else {
        entry.bes += 1;
      }

      tradesSum += 1;
      netRSum += r;
    }

    const stats: AssetStats[] = Array.from(map.values()).map((a) => {
      const decided = a.wins + a.losses;
      const winRate = decided > 0 ? (a.wins / decided) * 100 : 0;
      const netR = Number(a.netR.toFixed(2));
      const avgR = a.trades > 0 ? Number((netR / a.trades).toFixed(2)) : 0;
      return {
        instrument: a.instrument,
        market: a.market,
        trades: a.trades,
        wins: a.wins,
        losses: a.losses,
        bes: a.bes,
        netR,
        winRate: Number(winRate.toFixed(1)),
        avgR,
      };
    });

    stats.sort((a, b) => {
      if (Math.abs(b.netR - a.netR) > 0.005) return b.netR - a.netR;
      if (Math.abs(b.winRate - a.winRate) > 0.05) return b.winRate - a.winRate;
      if (b.trades !== a.trades) return b.trades - a.trades;
      return a.instrument.localeCompare(b.instrument);
    });

    const positives = stats.filter((a) => a.netR > 0.01);
    const negatives = stats.filter((a) => a.netR < -0.01);
    const mixed = positives.length > 0 && negatives.length > 0;

    let top: AssetStats[] = [];
    let worst: AssetStats[] = [];

    if (stats.length === 1) {
      if (stats[0].netR >= 0) top = [stats[0]];
      else worst = [stats[0]];
    } else if (mixed) {
      top = positives.slice(0, 5);
      worst = [...negatives].sort((a, b) => a.netR - b.netR || a.winRate - b.winRate).slice(0, 5);
    } else if (stats.length >= 2) {
      const topCount = Math.min(5, Math.ceil(stats.length / 2));
      top = stats.slice(0, topCount);
      worst = [...stats.slice(topCount)].reverse().slice(0, 5);
    }

    const absMax = Math.max(1, ...stats.map((a) => Math.abs(a.netR)));

    return {
      allSorted: stats,
      topAssets: top,
      worstAssets: worst,
      totalTrades: tradesSum,
      totalNetR: Number(netRSum.toFixed(2)),
      profitableCount: positives.length,
      losingCount: negatives.length,
      maxAbsR: absMax,
      hasMixedSigns: mixed,
    };
  }, [dateFilteredRows, activeStyleFilter, selectedDegrees, hasAnyConfluenceData, confluenceLoaded, includeFees, exitProfile]);

  const verifiedAuditCount = useMemo(
    () =>
      outcomes.filter(
        (o) =>
          o.audit_status === 'verified_1m' ||
          o.audit_status === 'verified_5m' ||
          o.audit_status === 'live_chronological'
      ).length,
    [outcomes]
  );

  const activeStyleLabel =
    activeStyleFilter === 'scalp'
      ? 'Scalp'
      : activeStyleFilter === 'intraday'
      ? 'Intraday'
      : activeStyleFilter === 'swing'
      ? 'Swing'
      : 'All Styles';

  const activeDegreeLabel =
    selectedDegrees.length === 0
      ? 'All EF Degrees'
      : CONFLUENCE_DEGREE_OPTIONS.filter((opt) => selectedDegrees.includes(opt.id))
          .map((opt) => opt.shortLabel.replace(/^[✓◐≈!]\s*/, ''))
          .join(' + ');

  const windowDisplayText = useMemo(() => {
    if (periodMode === 'all') {
      if (enrichedOutcomes.earliestDay && enrichedOutcomes.latestDay) {
        const sameYear =
          enrichedOutcomes.earliestDay.slice(0, 4) === enrichedOutcomes.latestDay.slice(0, 4);
        return `All Time (${formatShortPlainDate(enrichedOutcomes.earliestDay, !sameYear)} – ${formatShortPlainDate(enrichedOutcomes.latestDay, !sameYear)})`;
      }
      return 'All Time';
    }
    if (periodMode === 'custom') {
      const startLabel = normalizedCustomRange.start
        ? formatShortPlainDate(normalizedCustomRange.start, true)
        : 'Start';
      const endLabel = normalizedCustomRange.end
        ? formatShortPlainDate(normalizedCustomRange.end, true)
        : 'Present';
      return `${startLabel} – ${endLabel}`;
    }
    return `${formatShortPlainDate(cutoffDateStr)} – ${formatShortPlainDate(todayETStr)}`;
  }, [periodMode, enrichedOutcomes.earliestDay, enrichedOutcomes.latestDay, normalizedCustomRange, cutoffDateStr, todayETStr]);

  const periodKpiLabel =
    periodMode === 'all'
      ? 'ALL-TIME NET P&L'
      : periodMode === 'custom'
      ? 'CUSTOM NET P&L'
      : periodMode === '7d'
      ? '7D NET P&L'
      : '30D NET P&L';

  const periodHeadingLabel =
    periodMode === 'all'
      ? 'All Time'
      : periodMode === 'custom'
      ? windowDisplayText
      : periodMode === '7d'
      ? 'Last 7 Days'
      : 'Last 30 Days';

  const periodEmptyPhrase =
    periodMode === 'all'
      ? 'across all time'
      : periodMode === 'custom'
      ? `between ${windowDisplayText}`
      : periodMode === '7d'
      ? 'in the last 7 days'
      : 'in the last 30 days';

  const hasActiveFilters =
    periodMode !== 'all' ||
    (enableStyleToggle && activeStyleFilter !== 'all') ||
    selectedDegrees.length > 0;

  const resetAllFilters = () => {
    setPeriodMode('all');
    if (enableStyleToggle) setStyleFilter('all');
    setSelectedDegrees([]);
  };

  const bestAsset = allSorted[0] ?? null;
  const worstAsset = allSorted.length > 0 ? allSorted[allSorted.length - 1] : null;
  const spreadR = bestAsset && worstAsset && allSorted.length > 1
    ? Number((bestAsset.netR - worstAsset.netR).toFixed(2))
    : null;

  const renderAssetTable = (
    rows: AssetStats[],
    captionId: string,
    captionText: string,
    variant: 'top' | 'worst' | 'all',
    emptyMessage: string
  ) => {
    if (rows.length === 0) {
      return (
        <div className="asset-perf-empty-panel">
          {emptyMessage}
        </div>
      );
    }

    return (
      <div
        tabIndex={0}
        role="region"
        aria-labelledby={captionId}
        className="asset-perf-table-wrapper"
      >
        <table className={`asset-perf-table variant-${variant}`}>
          <caption id={captionId} className="sr-only">
            {captionText}
          </caption>
          <thead>
            <tr>
              <th scope="col">Asset</th>
              <th scope="col" className="num">W-L</th>
              <th scope="col" className="num">Win %</th>
              <th scope="col" className="num">Net R</th>
              <th scope="col" className="num">Net USD</th>
              <th scope="col" className="num">Avg R</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, idx) => {
              const barPct = Math.min(100, Math.max(6, (Math.abs(row.netR) / maxAbsR) * 100));
              const rankNum =
                variant === 'worst' && allSorted.length > 0
                  ? allSorted.findIndex((a) => a.instrument === row.instrument) + 1
                  : idx + 1;

              return (
                <tr key={row.instrument}>
                  <th scope="row" className="asset-row-header">
                    <div className="asset-name-cell">
                      <span className={`asset-rank-badge ${variant === 'top' ? 'rank-top' : variant === 'worst' ? 'rank-worst' : ''}`}>
                        #{rankNum}
                      </span>
                      <span className="asset-symbol">{row.instrument}</span>
                      <span className={`asset-mkt-pill ${row.market}`}>
                        {row.market === 'forex' ? 'FX' : 'FUT'}
                      </span>
                    </div>
                    <div className="asset-bar-track" aria-hidden="true">
                      <div
                        className={`asset-bar-fill ${getToneClass(row.netR)}`}
                        style={{ width: `${barPct}%` }}
                      />
                    </div>
                  </th>
                  <td className="num">
                    <span className="wl-record">
                      <span className="wl-w">{row.wins}W</span>
                      <span className="wl-sep">-</span>
                      <span className="wl-l">{row.losses}L</span>
                      {row.bes > 0 && <span className="wl-be">-{row.bes}BE</span>}
                    </span>
                    <span className="wl-total"> ({row.trades})</span>
                  </td>
                  <td className="num">{row.winRate.toFixed(0)}%</td>
                  <td className={`num strong ${getToneClass(row.netR)}`}>
                    {formatR(row.netR)}
                  </td>
                  <td className={`num ${getToneClass(row.netR)}`}>
                    {formatUsd(row.netR, riskPerR)}
                  </td>
                  <td className={`num ${getToneClass(row.avgR)}`}>
                    {formatR(row.avgR)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  };

  return createPortal(
    <dialog
      ref={dialogRef}
      aria-labelledby={headingId}
      className="asset-perf-dialog font-mono"
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="asset-perf-shell">
        {/* Header */}
        <header className="asset-perf-header">
          <div className="asset-perf-title-block">
            <div className="asset-perf-title-row">
              <span aria-hidden="true" className="asset-perf-icon">📊</span>
              <h2 id={headingId} className="asset-perf-title">
                Top vs Worst Performing Assets
              </h2>
            </div>
            <div className="asset-perf-context-pills">
              <span className="context-pill">
                Window: <strong>{windowDisplayText}</strong>
              </span>
              <span className="context-pill">{activeStyleLabel}</span>
              <span className={`context-pill ${selectedDegrees.length > 0 ? 'is-ef-filtered' : ''}`}>
                {activeDegreeLabel}
              </span>
              <span className="context-pill">{marketLabel}</span>
              <span className="context-pill">
                {exitProfile === 'all_0_5r'
                  ? 'All @ 0.5R'
                  : exitProfile === 'all_1_5r'
                  ? 'All @ 1.5R'
                  : exitProfile === 'all_2r'
                  ? 'All @ 2R'
                  : exitProfile === '80_20'
                  ? '80/20 Scale'
                  : 'All @ 3R'}
              </span>
              <span className={`context-pill ${includeFees ? 'is-fees-on' : ''}`}>
                {includeFees ? 'Net of Fees' : 'Gross R'}
              </span>
              <span className="context-pill">${riskPerR}/R</span>
              {verifiedAuditCount > 0 && (
                <span className="context-pill is-fees-on" title="Verified chronologically against 1m/5m historical candles with Ask/Bid spread and SL-first tie-breaking">
                  Verified Audit ({verifiedAuditCount}/{outcomes.length})
                </span>
              )}
            </div>
          </div>

          <button
            type="button"
            className="asset-perf-close-btn"
            onClick={() => dialogRef.current?.close()}
            aria-label="Close Top vs Worst Performing Assets dialog"
          >
            ✕
          </button>
        </header>

        {/* Controls Bar */}
        <div className="asset-perf-toolbar">
          <div className="asset-perf-period-wrap">
            <div className="asset-perf-segmented" role="group" aria-label="Lookback period">
              <button
                type="button"
                className={`asset-seg-btn ${periodMode === 'all' ? 'active' : ''}`}
                aria-pressed={periodMode === 'all'}
                onClick={() => setPeriodMode('all')}
              >
                All Time
              </button>
              <button
                type="button"
                autoFocus
                className={`asset-seg-btn ${periodMode === '30d' ? 'active' : ''}`}
                aria-pressed={periodMode === '30d'}
                onClick={() => setPeriodMode('30d')}
              >
                Last 30 Days
              </button>
              <button
                type="button"
                className={`asset-seg-btn ${periodMode === '7d' ? 'active' : ''}`}
                aria-pressed={periodMode === '7d'}
                onClick={() => setPeriodMode('7d')}
              >
                Last 7 Days
              </button>
              <button
                type="button"
                className={`asset-seg-btn ${periodMode === 'custom' ? 'active' : ''}`}
                aria-pressed={periodMode === 'custom'}
                onClick={() => setPeriodMode('custom')}
              >
                Custom
              </button>
            </div>

            {periodMode === 'custom' && (
              <div className="asset-perf-date-range" role="group" aria-label="Custom date range">
                <label htmlFor={customStartId} className="asset-date-field">
                  <span className="asset-date-label">From</span>
                  <input
                    id={customStartId}
                    type="date"
                    className="asset-date-input"
                    value={customStartDate}
                    min={enrichedOutcomes.earliestDay || undefined}
                    max={todayETStr}
                    onChange={(e) => setCustomStartDate(e.target.value)}
                  />
                </label>
                <span className="asset-date-sep" aria-hidden="true">–</span>
                <label htmlFor={customEndId} className="asset-date-field">
                  <span className="asset-date-label">To</span>
                  <input
                    id={customEndId}
                    type="date"
                    className="asset-date-input"
                    value={customEndDate}
                    min={enrichedOutcomes.earliestDay || undefined}
                    max={todayETStr}
                    onChange={(e) => setCustomEndDate(e.target.value)}
                  />
                </label>
                {normalizedCustomRange.wasSwapped && (
                  <span className="asset-date-hint">Auto-ordered</span>
                )}
              </div>
            )}
          </div>

          <div className="asset-perf-segmented" role="group" aria-label="View layout">
            <button
              type="button"
              className={`asset-seg-btn ${viewMode === 'compare' ? 'active' : ''}`}
              aria-pressed={viewMode === 'compare'}
              onClick={() => setViewMode('compare')}
            >
              Top vs Worst
            </button>
            <button
              type="button"
              className={`asset-seg-btn ${viewMode === 'all' ? 'active' : ''}`}
              aria-pressed={viewMode === 'all'}
              onClick={() => setViewMode('all')}
            >
              All Assets ({allSorted.length})
            </button>
          </div>
        </div>

        {/* Category (Style) & EdgeFinder Agreement Filters */}
        <div className="asset-perf-filter-bar">
          {enableStyleToggle && (
            <div className="asset-filter-group">
              <span className="asset-filter-label">Style</span>
              <div className="asset-perf-segmented is-compact" role="group" aria-label="Filter by trading style">
                {STYLE_FILTER_OPTIONS.map((opt) => {
                  const isActive = activeStyleFilter === opt.id;
                  const count = styleCounts[opt.id] ?? 0;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      className={`asset-seg-btn is-compact ${isActive ? 'active' : ''}`}
                      aria-pressed={isActive}
                      onClick={() => setStyleFilter(opt.id)}
                    >
                      {opt.label} <span className="asset-filter-count">({count})</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="asset-filter-group">
            <span className="asset-filter-label">EdgeFinder</span>
            <div className="asset-ef-chip-group" role="group" aria-label="Filter by EdgeFinder agreement">
              <button
                type="button"
                className="asset-ef-chip"
                data-degree="ALL"
                aria-pressed={selectedDegrees.length === 0}
                title="Show all EdgeFinder confluence degrees"
                onClick={() => setSelectedDegrees([])}
              >
                All <span className="asset-filter-count">({degreeCounts.allCount})</span>
              </button>
              {CONFLUENCE_DEGREE_OPTIONS.map((opt) => {
                const isPressed = selectedDegrees.includes(opt.id);
                const count = degreeCounts.counts[opt.id] ?? 0;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className="asset-ef-chip"
                    data-degree={opt.id}
                    aria-pressed={isPressed}
                    title={opt.title}
                    onClick={() => toggleConfluenceDegree(opt.id)}
                  >
                    {opt.shortLabel} <span className="asset-filter-count">({count})</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="asset-perf-summary-grid">
          <div className="asset-kpi-card">
            <span className="asset-kpi-label">{periodKpiLabel}</span>
            <strong className={`asset-kpi-value ${getToneClass(totalNetR)}`}>
              {formatR(totalNetR)}
            </strong>
            <span className="asset-kpi-sub">
              {formatUsd(totalNetR, riskPerR)} · {totalTrades} trades across {allSorted.length} assets
            </span>
          </div>

          <div className="asset-kpi-card is-top-card">
            <span className="asset-kpi-label">TOP PERFORMER</span>
            {bestAsset ? (
              <>
                <strong className={`asset-kpi-value ${getToneClass(bestAsset.netR)}`}>
                  {bestAsset.instrument} · {formatR(bestAsset.netR)}
                </strong>
                <span className="asset-kpi-sub">
                  {formatUsd(bestAsset.netR, riskPerR)} · {bestAsset.winRate.toFixed(0)}% WR ({bestAsset.wins}W-{bestAsset.losses}L)
                </span>
              </>
            ) : (
              <span className="asset-kpi-sub">No trades in window</span>
            )}
          </div>

          <div className="asset-kpi-card is-worst-card">
            <span className="asset-kpi-label">WORST PERFORMER</span>
            {worstAsset ? (
              <>
                <strong className={`asset-kpi-value ${getToneClass(worstAsset.netR)}`}>
                  {worstAsset.instrument} · {formatR(worstAsset.netR)}
                </strong>
                <span className="asset-kpi-sub">
                  {formatUsd(worstAsset.netR, riskPerR)} · {worstAsset.winRate.toFixed(0)}% WR ({worstAsset.wins}W-{worstAsset.losses}L)
                </span>
              </>
            ) : (
              <span className="asset-kpi-sub">No trades in window</span>
            )}
          </div>

          <div className="asset-kpi-card">
            <span className="asset-kpi-label">SPREAD &amp; BREADTH</span>
            <strong className="asset-kpi-value">
              {spreadR !== null ? `${spreadR.toFixed(2)}R Gap` : '--'}
            </strong>
            <span className="asset-kpi-sub">
              {profitableCount} positive · {losingCount} negative
            </span>
          </div>
        </div>

        {/* Main Content */}
        <div className="asset-perf-body">
          {allSorted.length === 0 ? (
            <div className="asset-perf-empty-state">
              <p className="empty-title">No concluded trades found {periodEmptyPhrase}</p>
              <p className="empty-desc">
                Active filters: <strong>{activeStyleLabel}</strong> · <strong>{activeDegreeLabel}</strong> · <strong>{marketLabel}</strong>.
              </p>
              {hasActiveFilters && (
                <button
                  type="button"
                  className="asset-reset-filters-btn"
                  onClick={resetAllFilters}
                >
                  Reset to All Time &amp; All Filters
                </button>
              )}
            </div>
          ) : viewMode === 'compare' ? (
            <div className="asset-perf-compare-grid">
              <section className="asset-perf-panel panel-top">
                <div className="asset-panel-header">
                  <div className="asset-panel-title-wrap">
                    <span className="panel-dot dot-green" aria-hidden="true" />
                    <h3>
                      {hasMixedSigns
                        ? `Top Performing (${topAssets.length})`
                        : allSorted[0].netR >= 0
                        ? `Top Leaders (${topAssets.length})`
                        : `Flattest / Least Drawdown (${topAssets.length})`}
                    </h3>
                  </div>
                  <span className="asset-panel-hint">Ranked highest Net R</span>
                </div>
                {renderAssetTable(
                  topAssets,
                  topCaptionId,
                  `Top performing assets ${periodEmptyPhrase}`,
                  'top',
                  `No positive-R assets ${periodEmptyPhrase}.`
                )}
              </section>

              <section className="asset-perf-panel panel-worst">
                <div className="asset-panel-header">
                  <div className="asset-panel-title-wrap">
                    <span className="panel-dot dot-red" aria-hidden="true" />
                    <h3>
                      {hasMixedSigns
                        ? `Worst Performing (${worstAssets.length})`
                        : allSorted[0].netR >= 0
                        ? `Lagging / Lowest R (${worstAssets.length})`
                        : `Worst Performing (${worstAssets.length})`}
                    </h3>
                  </div>
                  <span className="asset-panel-hint">Ranked lowest Net R</span>
                </div>
                {renderAssetTable(
                  worstAssets,
                  worstCaptionId,
                  `Worst performing assets ${periodEmptyPhrase}`,
                  'worst',
                  allSorted.length === 1
                    ? 'Only 1 asset traded in this window.'
                    : `No negative-R assets ${periodEmptyPhrase}.`
                )}
              </section>
            </div>
          ) : (
            <section className="asset-perf-panel panel-all">
              <div className="asset-panel-header">
                <div className="asset-panel-title-wrap">
                  <span className="panel-dot dot-gold" aria-hidden="true" />
                  <h3>All Traded Assets — {periodHeadingLabel} ({allSorted.length})</h3>
                </div>
                <span className="asset-panel-hint">Best to worst by Net R</span>
              </div>
              {renderAssetTable(
                allSorted,
                allCaptionId,
                `All traded assets ranked by Net R ${periodEmptyPhrase}`,
                'all',
                'No traded assets in window.'
              )}
            </section>
          )}
        </div>
      </div>
    </dialog>,
    document.body
  );
}

import React, { useEffect, useState, useMemo } from 'react';
import { API_BASE } from '../../config';
import { estimateTradeFeeR, getEffectiveRealizedR, useFeesToggle } from '../../utils/rAccounting';
import { ConsoleIcon } from './ui/ConsoleIcons';
import './TradingStyleComparisonCard.css';

export interface StyleComparisonRow {
  style: 'SCALP' | 'INTRADAY' | 'SWING';
  label: string;
  timeframes: string;
  totalSetups: number;
  awaitingEntry: number;
  activeSetups: number;
  resolvedSetups: number;
  wins: number;
  losses: number;
  breakevens: number;
  winRate: number;
  totalRealizedR: number;
  expectancyR: number;
  avgConviction: number;
  futuresCount: number;
  forexCount: number;
}

export interface StyleComparisonReport {
  generatedAt: string;
  styles: StyleComparisonRow[];
  recentMtfSetups: Array<{
    id: string;
    trading_style: 'SCALP' | 'SWING';
    context_tf: string;
    entry_tf: string;
    instrument: string;
    market: string;
    bias: string;
    signal_state: string;
    realized_r: number;
    conviction_score: number;
    last_price: number;
    created_at: string;
  }>;
}

function formatSignedR(val: number): string {
  const clean = Object.is(val, -0) || val === 0 ? 0 : val;
  return clean > 0 ? `+${clean}R` : `${clean}R`;
}

function getRValueClass(val: number): string {
  if (val > 0) return 'tscc-val-positive';
  if (val < 0) return 'tscc-val-negative';
  return 'tscc-val-muted';
}

export const TradingStyleComparisonCard: React.FC = () => {
  const [styleReport, setStyleReport] = useState<StyleComparisonReport | null>(null);
  const [syncingStyles, setSyncingStyles] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<boolean>(false);
  const [showRecentSetups, setShowRecentSetups] = useState<boolean>(false);
  const [includeFees, toggleFees] = useFeesToggle();

  const displayedStyles = useMemo(() => {
    if (!styleReport) return [];
    if (!includeFees) return styleReport.styles;
    return styleReport.styles.map((row) => {
      const mtfSamples = (styleReport.recentMtfSetups || []).filter(
        s => s.trading_style === row.style && (s.signal_state === 'resolved' || s.signal_state === 'runner')
      );
      const defaultAvgFee = row.style === 'SCALP' ? 0.075 : row.style === 'SWING' ? 0.013 : 0.043;
      const avgFee = mtfSamples.length > 0
        ? mtfSamples.reduce((sum, s) => sum + estimateTradeFeeR(s), 0) / mtfSamples.length
        : defaultAvgFee;
      const resolvedCount = row.resolvedSetups || 0;
      const totalFee = resolvedCount * avgFee;
      const netTotalR = Number((row.totalRealizedR - totalFee).toFixed(2));
      const netExpectancy = resolvedCount > 0 ? Number((netTotalR / resolvedCount).toFixed(2)) : 0;
      return {
        ...row,
        totalRealizedR: netTotalR,
        expectancyR: netExpectancy,
      };
    });
  }, [styleReport, includeFees]);

  const fetchStyleComparison = async (refresh = false) => {
    if (refresh) setSyncingStyles(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `${API_BASE}/api/super-admin/strategy-analytics/style-comparison${refresh ? '?refresh=1' : ''}`
      );
      const json = await res.json().catch(() => null);
      if (res.ok && json?.success) {
        setStyleReport(json);
      } else {
        setErrorMsg(json?.details || json?.error || `HTTP ${res.status}`);
      }
    } catch (err: any) {
      console.error('Failed to fetch trading style comparison', err);
      setErrorMsg(err?.message || 'Network error loading trading style comparison');
    } finally {
      setLoading(false);
      if (refresh) setSyncingStyles(false);
    }
  };

  useEffect(() => {
    fetchStyleComparison(false);
  }, []);

  return (
    <section className="tscc-card" aria-label="Trading Style Comparison">
      <div className={`tscc-header ${collapsed ? '' : 'is-expanded'}`}>
        <div className="tscc-title-group">
          <span className="tscc-icon-badge" aria-hidden="true">
            <ConsoleIcon name="activity" size={18} />
          </span>
          <div>
            <h3 className="tscc-title">Trading Style Comparison: Scalping vs Intraday vs Swing</h3>
            <p className="tscc-subtitle">
              Backend-tracked setup &amp; outcome comparison across isolated Scalping (15M/5M), Core Intraday (1H/15M), and Swing (D1/4H · 4H/1H) desks.
            </p>
          </div>
        </div>

        <div className="tscc-actions">
          <button
            type="button"
            onClick={toggleFees}
            className={`tscc-fees-btn ${includeFees ? 'is-active' : ''}`}
            aria-pressed={includeFees}
            title="Toggle estimated broker round-turn fees & commissions on/off"
          >
            <span className="tscc-fees-dot" aria-hidden="true" />
            <span>Fees: {includeFees ? 'ON' : 'OFF'}</span>
          </button>

          <button
            type="button"
            className="tscc-sync-btn"
            onClick={() => fetchStyleComparison(true)}
            disabled={syncingStyles}
          >
            <ConsoleIcon name="refresh" size={14} />
            <span>{syncingStyles ? 'Syncing Scalp & Swing...' : 'Sync Scalp & Swing Now'}</span>
          </button>

          <button
            type="button"
            className="tscc-collapse-btn"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((v) => !v)}
          >
            <span>{collapsed ? 'Expand' : 'Collapse'}</span>
            <ConsoleIcon
              name="chevron-down"
              size={14}
              className={`tscc-chevron ${collapsed ? '' : 'is-open'}`}
            />
          </button>
        </div>
      </div>

      {!collapsed && (
        <>
          {loading && !styleReport && (
            <div className="tscc-loading">
              Loading Scalping, Intraday &amp; Swing comparison metrics...
            </div>
          )}

          {errorMsg && !styleReport && (
            <div className="tscc-error-bar" role="alert">
              <span>{errorMsg}</span>
              <button
                type="button"
                className="tscc-retry-btn"
                onClick={() => fetchStyleComparison(true)}
              >
                Retry Sync
              </button>
            </div>
          )}

          {styleReport && (
            <>
              <div className="tscc-table-wrap">
                <table className="tscc-table">
                  <thead>
                    <tr>
                      <th>Trading Style</th>
                      <th>Timeframes</th>
                      <th className="is-num">Total Tracked</th>
                      <th className="is-num">Awaiting</th>
                      <th className="is-num">Active</th>
                      <th className="is-num">Resolved</th>
                      <th className="is-num">W / L / BE</th>
                      <th className="is-num">Win Rate</th>
                      <th className="is-num">Total R</th>
                      <th className="is-num">Expectancy</th>
                      <th className="is-num">Avg Conv.</th>
                      <th className="is-num">Futures / FX</th>
                    </tr>
                  </thead>
                  <tbody>
                    {displayedStyles.map((row) => {
                      const styleTone =
                        row.style === 'SCALP'
                          ? 'tscc-style-scalp'
                          : row.style === 'SWING'
                          ? 'tscc-style-swing'
                          : 'tscc-style-intraday';

                      const winRateClass =
                        row.resolvedSetups === 0
                          ? 'tscc-val-muted'
                          : row.winRate >= 50
                          ? 'tscc-val-positive'
                          : 'tscc-val-negative';

                      return (
                        <tr key={row.style}>
                          <td>
                            <span className={`tscc-style-name ${styleTone}`}>
                              <span className="tscc-style-dot" aria-hidden="true" />
                              <span>{row.label}</span>
                            </span>
                          </td>
                          <td>
                            <span className="tscc-tf-badge">{row.timeframes}</span>
                          </td>
                          <td className="is-num tscc-val-strong">{row.totalSetups}</td>
                          <td className="is-num">{row.awaitingEntry}</td>
                          <td className="is-num tscc-val-info">{row.activeSetups}</td>
                          <td className="is-num">{row.resolvedSetups}</td>
                          <td className="is-num">
                            {row.wins}W / {row.losses}L / {row.breakevens}BE
                          </td>
                          <td className={`is-num ${winRateClass}`}>{row.winRate}%</td>
                          <td className={`is-num ${getRValueClass(row.totalRealizedR)}`}>
                            {formatSignedR(row.totalRealizedR)}
                          </td>
                          <td className={`is-num ${getRValueClass(row.expectancyR)}`}>
                            {formatSignedR(row.expectancyR)}
                          </td>
                          <td className="is-num">{row.avgConviction}%</td>
                          <td className="is-num">
                            {row.futuresCount} / {row.forexCount}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {styleReport.recentMtfSetups.length > 0 && (
                <div className="tscc-disclosure">
                  <button
                    type="button"
                    className="tscc-disclosure-trigger"
                    aria-expanded={showRecentSetups}
                    onClick={() => setShowRecentSetups((v) => !v)}
                  >
                    <span className="tscc-disclosure-title">
                      <span>Recent Tracked Scalping &amp; Swing Setups</span>
                      <span className="tscc-count-chip">{styleReport.recentMtfSetups.length}</span>
                    </span>
                    <ConsoleIcon
                      name="chevron-down"
                      size={15}
                      className={`tscc-chevron ${showRecentSetups ? 'is-open' : ''}`}
                    />
                  </button>

                  {showRecentSetups && (
                    <div className="tscc-disclosure-body">
                      <div className="tscc-table-wrap is-scrollable">
                        <table className="tscc-table is-compact">
                          <thead>
                            <tr>
                              <th>Style</th>
                              <th>Asset</th>
                              <th>TFs</th>
                              <th>Bias</th>
                              <th>State</th>
                              <th className="is-num">Last Price</th>
                              <th className="is-num">Realized R</th>
                              <th className="is-num">Conv.</th>
                              <th>Tracked At</th>
                            </tr>
                          </thead>
                          <tbody>
                            {styleReport.recentMtfSetups.map((s) => {
                              const displayR =
                                s.signal_state === 'resolved' || s.signal_state === 'runner'
                                  ? getEffectiveRealizedR(s, includeFees)
                                  : s.realized_r;
                              const isLong = s.bias.toLowerCase() === 'long';
                              return (
                                <tr key={s.id}>
                                  <td>
                                    <span
                                      className={`tscc-style-name ${
                                        s.trading_style === 'SCALP'
                                          ? 'tscc-style-scalp'
                                          : 'tscc-style-swing'
                                      }`}
                                    >
                                      <span className="tscc-style-dot" aria-hidden="true" />
                                      <span>{s.trading_style}</span>
                                    </span>
                                  </td>
                                  <td className="tscc-val-strong">{s.instrument}</td>
                                  <td>
                                    <span className="tscc-tf-badge">
                                      {s.context_tf} · {s.entry_tf}
                                    </span>
                                  </td>
                                  <td>
                                    <span className={`tscc-bias-pill ${isLong ? 'is-long' : 'is-short'}`}>
                                      {s.bias}
                                    </span>
                                  </td>
                                  <td>
                                    <span className="tscc-state-pill">
                                      {s.signal_state.replace(/_/g, ' ')}
                                    </span>
                                  </td>
                                  <td className="is-num">{s.last_price}</td>
                                  <td className={`is-num ${getRValueClass(displayR)}`}>
                                    {formatSignedR(displayR)}
                                  </td>
                                  <td className="is-num">{Math.round(s.conviction_score)}%</td>
                                  <td className="tscc-val-muted console-tabular">
                                    {new Date(s.created_at).toLocaleString()}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
};

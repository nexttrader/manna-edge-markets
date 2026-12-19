import React, { useState, useEffect, useMemo } from 'react';
import { API_BASE } from '../../config';
import './StrategyComparisonDashboard.css';
import { EquityCurve } from './EquityCurve';
import { estimateTradeFeeR, getTradeMarketCategory, useFeesToggle } from '../../utils/rAccounting';
import { ConsoleIcon } from './ui/ConsoleIcons';

interface StrategyStat {
  strategyId: string;
  strategyName: string;
  totalSignals: number;
  activeSignals: number;
  resolvedSignals: number;
  invalidatedSignals: number;
  totalTrades: number;
  wins: number;
  losses: number;
  breakevens: number;
  tp1Hits: number;
  tp2Hits: number;
  winRate: number;
  totalRealizedR: number;
  expectancyR: number;
  profitFactor: number;
  avgFillDurationMin: number;
  avgHoldDurationMin: number;
  marketBreakdown: {
    futures: { totalTrades: number; wins: number; winRate: number; totalR: number };
    forex: { totalTrades: number; wins: number; winRate: number; totalR: number };
  };
  sessionBreakdown: {
    london: { totalTrades: number; wins: number; winRate: number; totalR: number };
    ny_am: { totalTrades: number; wins: number; winRate: number; totalR: number };
    ny_pm: { totalTrades: number; wins: number; winRate: number; totalR: number };
    asia: { totalTrades: number; wins: number; winRate: number; totalR: number };
  };
  convictionDistribution: {
    avgConviction: number;
    highTier: { count: number; wins: number; winRate: number };
    medTier: { count: number; wins: number; winRate: number };
  };
  poiTypeDistribution: Record<string, number>;
}

interface ComparisonData {
  timestamp: string;
  filters: { timeframe: string; market: string; session: string; strategyId?: string; assetVisibility?: string; instrument?: string };
  summary: {
    totalStrategiesTracked: number;
    totalCombinedTrades: number;
    totalCombinedR: number;
    bestWinRateStrategy: { id: string; name: string; winRate: number } | null;
    bestExpectancyStrategy: { id: string; name: string; expectancyR: number } | null;
    assetScopeComparison?: {
      currentScope: string;
      displayedAssets: { totalTrades: number; wins: number; winRate: number; totalR: number; expectancyR: number };
      hiddenAssets: { totalTrades: number; wins: number; winRate: number; totalR: number; expectancyR: number };
      allAssets: { totalTrades: number; wins: number; winRate: number; totalR: number; expectancyR: number };
    };
  };
  strategies: StrategyStat[];
  tradeLogs: any[];
}

function formatSignedR(val: number): string {
  const clean = Object.is(val, -0) || val === 0 ? 0 : val;
  return clean > 0 ? `+${clean}R` : `${clean}R`;
}

function getSessionToneClass(sessionStat: { totalTrades: number; totalR: number }): string {
  if (sessionStat.totalTrades === 0) return 'scd-val-neutral';
  if (sessionStat.totalR > 0) return 'scd-val-positive';
  if (sessionStat.totalR < 0) return 'scd-val-negative';
  return 'scd-val-neutral';
}

export const StrategyComparisonDashboard: React.FC = () => {
  const [timeframe, setTimeframe] = useState<'all' | '30d' | '7d' | '24h'>('all');
  const [market, setMarket] = useState<'both' | 'futures' | 'forex'>('both');
  const [session, setSession] = useState<'all' | 'london' | 'ny_am' | 'ny_pm' | 'asia'>('all');
  const [selectedStrategyId, setSelectedStrategyId] = useState<string>('all');
  const [assetVisibility, setAssetVisibility] = useState<'all' | 'displayed_only' | 'hidden_only'>('all');
  const [selectedInstrument, setSelectedInstrument] = useState<string>('all');
  const [includeFees, toggleFees] = useFeesToggle();

  const [data, setData] = useState<ComparisonData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [showPromptModal, setShowPromptModal] = useState<boolean>(false);
  const [selectedPromptGoal, setSelectedPromptGoal] = useState<'edge' | 'session' | 'rmult' | 'drawdown'>('edge');
  const [copiedToast, setCopiedToast] = useState<boolean>(false);

  const fetchComparisonData = async () => {
    setLoading(true);
    try {
      const url = `${API_BASE}/api/super-admin/strategy-analytics/comparison?timeframe=${timeframe}&market=${market}&session=${session}&strategy_id=${selectedStrategyId}&asset_visibility=${assetVisibility}&instrument=${selectedInstrument}`;
      const res = await fetch(url);
      if (res.ok) {
        const json = await res.json();
        if (json.success) setData(json);
      }
    } catch (err) {
      console.error('Failed to fetch strategy comparison analytics', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchComparisonData();
  }, [timeframe, market, session, selectedStrategyId, assetVisibility, selectedInstrument]);

  useEffect(() => {
    if (!showPromptModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowPromptModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showPromptModal]);

  const displayData = useMemo(() => {
    if (!data || !includeFees) return data;
    const logs = data.tradeLogs || [];
    const feesByStrat: Record<string, { total: number; count: number; futures: number; forex: number; sessions: Record<string, number> }> = {};

    logs.forEach((t: any) => {
      const sid = t.strategy_id || 'manna_snd';
      if (!feesByStrat[sid]) {
        feesByStrat[sid] = { total: 0, count: 0, futures: 0, forex: 0, sessions: { london: 0, ny_am: 0, ny_pm: 0, asia: 0 } };
      }
      const fee = estimateTradeFeeR(t);
      feesByStrat[sid].total += fee;
      feesByStrat[sid].count++;
      if (getTradeMarketCategory(t) === 'forex') {
        feesByStrat[sid].forex += fee;
      } else {
        feesByStrat[sid].futures += fee;
      }
      const kz = String(t.killzone || '').toLowerCase();
      if (kz in feesByStrat[sid].sessions) {
        feesByStrat[sid].sessions[kz] += fee;
      }
    });

    const round2 = (n: number) => Math.round(n * 100) / 100;
    const adjustedStrategies = data.strategies.map((s) => {
      const statFees = feesByStrat[s.strategyId];
      const scale = statFees && statFees.count > 0 && s.totalTrades > statFees.count
        ? s.totalTrades / statFees.count
        : 1;
      const totalFee = statFees ? statFees.total * scale : s.totalTrades * 0.043;
      const futFee = statFees ? statFees.futures * scale : s.marketBreakdown.futures.totalTrades * 0.045;
      const fxFee = statFees ? statFees.forex * scale : s.marketBreakdown.forex.totalTrades * 0.04;

      const netTotalR = round2(s.totalRealizedR - totalFee);
      const netExpR = s.totalTrades > 0 ? round2(netTotalR / s.totalTrades) : 0;

      return {
        ...s,
        totalRealizedR: netTotalR,
        expectancyR: netExpR,
        marketBreakdown: {
          futures: { ...s.marketBreakdown.futures, totalR: round2(s.marketBreakdown.futures.totalR - futFee) },
          forex: { ...s.marketBreakdown.forex, totalR: round2(s.marketBreakdown.forex.totalR - fxFee) },
        },
        sessionBreakdown: {
          london: { ...s.sessionBreakdown.london, totalR: round2(s.sessionBreakdown.london.totalR - (statFees ? statFees.sessions.london * scale : 0)) },
          ny_am: { ...s.sessionBreakdown.ny_am, totalR: round2(s.sessionBreakdown.ny_am.totalR - (statFees ? statFees.sessions.ny_am * scale : 0)) },
          ny_pm: { ...s.sessionBreakdown.ny_pm, totalR: round2(s.sessionBreakdown.ny_pm.totalR - (statFees ? statFees.sessions.ny_pm * scale : 0)) },
          asia: { ...s.sessionBreakdown.asia, totalR: round2(s.sessionBreakdown.asia.totalR - (statFees ? statFees.sessions.asia * scale : 0)) },
        },
      };
    });

    const totalCombinedR = round2(adjustedStrategies.reduce((sum, s) => sum + s.totalRealizedR, 0));
    const bestExp = adjustedStrategies.length > 0
      ? [...adjustedStrategies].sort((a, b) => b.expectancyR - a.expectancyR)[0]
      : null;

    return {
      ...data,
      summary: {
        ...data.summary,
        totalCombinedR,
        bestExpectancyStrategy: bestExp ? { id: bestExp.strategyId, name: bestExp.strategyName, expectancyR: bestExp.expectancyR } : null,
      },
      strategies: adjustedStrategies,
    };
  }, [data, includeFees]);

  const handleDownloadExport = (format: 'markdown' | 'json' | 'csv') => {
    const url = `${API_BASE}/api/super-admin/strategy-analytics/export?format=${format}&timeframe=${timeframe}&market=${market}&session=${session}&strategy_id=${selectedStrategyId}&asset_visibility=${assetVisibility}&instrument=${selectedInstrument}`;
    window.open(url, '_blank');
  };

  const getPromptText = () => {
    if (!data) return '';

    let goalPrompt = '';
    if (selectedPromptGoal === 'edge') {
      goalPrompt = `You are a quantitative trading strategy auditor. Analyze the attached strategy dataset from Manna Edge Markets 2.0.
1. Compare the mathematical edge between the strategies. Which strategy demonstrates superior risk-adjusted expectancy and why?
2. Identify specific market regimes or POI types where the win rate drops below expected baselines.
3. Provide 3 actionable recommendations to optimize overall system profitability based strictly on empirical trade log evidence.`;
    } else if (selectedPromptGoal === 'session') {
      goalPrompt = `Analyze the killzone session performance (London vs NY AM vs NY PM vs Asian) and market type (Futures vs Forex) across all strategies in this dataset.
1. Which session provides the highest win rate and expectancy R for each strategy?
2. Are there sessions where trades consistently hit Stop Losses or take too long to fill?
3. Should certain killzone sessions be filtered out or restricted for specific asset classes?`;
    } else if (selectedPromptGoal === 'rmult') {
      goalPrompt = `Review the trade outcomes and R-multiple distributions (TP1 vs TP2 vs Stop Losses) in this strategy dataset.
1. Evaluate whether the TP1 and TP2 targets are mathematically optimal or if trailing stops/scale-out points would yield higher expectancy.
2. Analyze the impact of conviction scores on win rate. Does filtering setups to conviction score >= 85 increase net expectancy without sacrificing trade volume?`;
    } else {
      goalPrompt = `Focus on all losing trades (SL_HIT) in the trade log table.
1. What patterns, instruments, or POI types account for the highest cluster of losses?
2. Is there evidence of false breakouts during low-liquidity market transitions?
3. Propose a rule-based invalidation filter to eliminate high-risk losing trades before entry.`;
    }

    return `${goalPrompt}

---

## DATASET OVERVIEW & SUMMARY METRICS
- **Timestamp:** ${data.timestamp}
- **Filters Applied:** Timeframe=${data.filters.timeframe}, Market=${data.filters.market}, Session=${data.filters.session}, AssetScope=${data.filters.assetVisibility || 'all'}
- **Total Combined Trades:** ${data.summary.totalCombinedTrades}
- **Total Combined Realized R:** ${data.summary.totalCombinedR}R

### STRATEGIES BREAKDOWN:
${JSON.stringify(data.strategies, null, 2)}

### TRADE LOG DATASET (${data.tradeLogs.length} Records):
${JSON.stringify(data.tradeLogs.slice(0, 100), null, 2)}`;
  };

  const handleCopyPromptToClipboard = () => {
    const text = getPromptText();
    navigator.clipboard.writeText(text);
    setCopiedToast(true);
    setTimeout(() => setCopiedToast(false), 3000);
  };

  return (
    <div className="scd-container">
      {/* Dynamic Filter Controls Card */}
      <div className="scd-filter-card">
        <div className="scd-filter-header">
          <div className="scd-title-group">
            <span className="scd-title-icon" aria-hidden="true">
              <ConsoleIcon name="analytics" size={18} />
            </span>
            <div>
              <h2 className="scd-title-text">Strategy Performance &amp; Comparison Matrix</h2>
              <p className="scd-subtitle">
                Real-time 80/20 scale-out analytics with turned-off vs active asset scope and LLM prompt export.
              </p>
            </div>
          </div>

          <div className="scd-header-actions">
            <button
              type="button"
              onClick={toggleFees}
              className={`scd-fees-btn ${includeFees ? 'is-active' : ''}`}
              aria-pressed={includeFees}
              title="Toggle estimated broker round-turn fees & commissions on/off"
            >
              <span className="scd-fees-dot" aria-hidden="true" />
              <span>Fees: {includeFees ? 'ON' : 'OFF'}</span>
            </button>
            <button type="button" className="scd-refresh-btn" onClick={fetchComparisonData}>
              <ConsoleIcon name="refresh" size={14} />
              <span>{loading ? 'Computing...' : 'Refresh Analytics'}</span>
            </button>
          </div>
        </div>

        {/* Asset Scope Switcher Bar (Turned Off vs On) */}
        <div className="scd-asset-scope-bar">
          <span className="scd-scope-label">Asset Scope</span>
          <div className="scd-scope-pill-group">
            <button
              type="button"
              className={`scd-scope-btn ${assetVisibility === 'all' ? 'active all' : ''}`}
              aria-pressed={assetVisibility === 'all'}
              onClick={() => setAssetVisibility('all')}
              title="Show results including both publicly displayed and turned-off / stealth assets"
            >
              <span className="scd-dot is-vault" aria-hidden="true" />
              <span>All Assets (Turned Off + On)</span>
            </button>
            <button
              type="button"
              className={`scd-scope-btn ${assetVisibility === 'displayed_only' ? 'active displayed' : ''}`}
              aria-pressed={assetVisibility === 'displayed_only'}
              onClick={() => setAssetVisibility('displayed_only')}
              title="Show results for publicly displayed assets only (what clients & admins see)"
            >
              <span className="scd-dot is-positive" aria-hidden="true" />
              <span>Displayed Assets Only</span>
            </button>
            <button
              type="button"
              className={`scd-scope-btn ${assetVisibility === 'hidden_only' ? 'active hidden' : ''}`}
              aria-pressed={assetVisibility === 'hidden_only'}
              onClick={() => setAssetVisibility('hidden_only')}
              title="Show results for turned-off / stealth assets only (internal Super Admin research)"
            >
              <span className="scd-dot is-warn" aria-hidden="true" />
              <span>Turned-Off / Stealth Only</span>
            </button>
          </div>
        </div>

        <div className="scd-filter-row">
          {/* Timeframe Filter */}
          <div className="scd-filter-group">
            <span className="scd-filter-label">Timeframe</span>
            <div className="scd-btn-group">
              <button type="button" className={`scd-filter-btn ${timeframe === 'all' ? 'active' : ''}`} onClick={() => setTimeframe('all')}>All Time</button>
              <button type="button" className={`scd-filter-btn ${timeframe === '30d' ? 'active' : ''}`} onClick={() => setTimeframe('30d')}>30 Days</button>
              <button type="button" className={`scd-filter-btn ${timeframe === '7d' ? 'active' : ''}`} onClick={() => setTimeframe('7d')}>7 Days</button>
              <button type="button" className={`scd-filter-btn ${timeframe === '24h' ? 'active' : ''}`} onClick={() => setTimeframe('24h')}>24 Hours</button>
            </div>
          </div>

          {/* Market Filter */}
          <div className="scd-filter-group">
            <label className="scd-filter-label" htmlFor="scd-market-select">Market Scope</label>
            <select id="scd-market-select" className="scd-select" value={market} onChange={(e) => setMarket(e.target.value as any)}>
              <option value="both">All Markets (Futures + Forex)</option>
              <option value="futures">Futures Only</option>
              <option value="forex">Forex Only</option>
            </select>
          </div>

          {/* Session Filter */}
          <div className="scd-filter-group">
            <label className="scd-filter-label" htmlFor="scd-session-select">Killzone Session</label>
            <select id="scd-session-select" className="scd-select" value={session} onChange={(e) => setSession(e.target.value as any)}>
              <option value="all">All Killzone Sessions</option>
              <option value="london">London Session</option>
              <option value="ny_am">NY AM Session</option>
              <option value="ny_pm">NY PM Session</option>
              <option value="asia">Asian Session</option>
            </select>
          </div>

          {/* Target Strategy Filter */}
          <div className="scd-filter-group">
            <label className="scd-filter-label" htmlFor="scd-strategy-select">Strategy Scope</label>
            <select id="scd-strategy-select" className="scd-select" value={selectedStrategyId} onChange={(e) => setSelectedStrategyId(e.target.value)}>
              <option value="all">All Registered Strategies</option>
              {(data?.strategies || []).map(s => (
                <option key={s.strategyId} value={s.strategyId}>{s.strategyName} ({s.strategyId})</option>
              ))}
            </select>
          </div>

          {/* Target Instrument Filter */}
          <div className="scd-filter-group">
            <label className="scd-filter-label" htmlFor="scd-instrument-select">Instrument Filter</label>
            <select id="scd-instrument-select" className="scd-select" value={selectedInstrument} onChange={(e) => setSelectedInstrument(e.target.value)}>
              <option value="all">All Assets / Instruments</option>
              <optgroup label="Futures">
                <option value="ES">ES (E-mini S&amp;P 500)</option>
                <option value="NQ">NQ (E-mini Nasdaq 100)</option>
                <option value="YM">YM (E-mini Dow)</option>
                <option value="GC">GC (Gold Futures)</option>
                <option value="CL">CL (Crude Oil)</option>
                <option value="SI">SI (Silver)</option>
                <option value="RTY">RTY (Russell 2000)</option>
                <option value="ZN">ZN (10-Yr T-Note)</option>
              </optgroup>
              <optgroup label="Forex">
                <option value="EUR/USD">EUR/USD</option>
                <option value="GBP/USD">GBP/USD</option>
                <option value="USD/JPY">USD/JPY</option>
                <option value="AUD/USD">AUD/USD</option>
                <option value="EUR/GBP">EUR/GBP</option>
                <option value="GBP/JPY">GBP/JPY</option>
                <option value="USD/CAD">USD/CAD</option>
                <option value="EUR/JPY">EUR/JPY</option>
              </optgroup>
            </select>
          </div>
        </div>
      </div>

      {/* Asset Scope Comparative Edge Banner */}
      {data?.summary?.assetScopeComparison && (
        <div className="scd-asset-comparison-card">
          <div className="comparison-card-title">
            <span className="comparison-title-left">
              <span>Asset Visibility Scope Comparison (Displayed vs Turned-Off)</span>
              {includeFees && <span className="scd-gross-tag">(Gross)</span>}
            </span>
            <span className="current-scope-badge">
              Active View: {assetVisibility === 'all' ? 'All Assets' : assetVisibility === 'displayed_only' ? 'Displayed Assets Only' : 'Turned-Off Assets Only'}
            </span>
          </div>

          <div className="comparison-columns-grid">
            <div className={`scope-col ${assetVisibility === 'displayed_only' ? 'highlighted' : ''}`}>
              <div className="col-header">
                <span className="scd-dot is-positive" aria-hidden="true" />
                <span className="col-name">Displayed Assets (Client Visible)</span>
              </div>
              <div className="col-metrics">
                <div className="col-metric">
                  <span className="c-label">Trades</span>
                  <span className="c-val">{data.summary.assetScopeComparison.displayedAssets.totalTrades}</span>
                </div>
                <div className="col-metric">
                  <span className="c-label">Win Rate</span>
                  <span className="c-val scd-val-positive">{data.summary.assetScopeComparison.displayedAssets.winRate}%</span>
                </div>
                <div className="col-metric">
                  <span className="c-label">Realized R</span>
                  <span className={`c-val ${data.summary.assetScopeComparison.displayedAssets.totalR > 0 ? 'scd-val-positive' : data.summary.assetScopeComparison.displayedAssets.totalR < 0 ? 'scd-val-negative' : 'scd-val-neutral'}`}>
                    {formatSignedR(data.summary.assetScopeComparison.displayedAssets.totalR)}
                  </span>
                </div>
                <div className="col-metric">
                  <span className="c-label">Expectancy</span>
                  <span className="c-val">{formatSignedR(data.summary.assetScopeComparison.displayedAssets.expectancyR)}</span>
                </div>
              </div>
            </div>

            <div className={`scope-col ${assetVisibility === 'hidden_only' ? 'highlighted' : ''}`}>
              <div className="col-header">
                <span className="scd-dot is-warn" aria-hidden="true" />
                <span className="col-name">Turned-Off / Stealth (Super Admin Only)</span>
              </div>
              <div className="col-metrics">
                <div className="col-metric">
                  <span className="c-label">Trades</span>
                  <span className="c-val">{data.summary.assetScopeComparison.hiddenAssets.totalTrades}</span>
                </div>
                <div className="col-metric">
                  <span className="c-label">Win Rate</span>
                  <span className="c-val scd-val-warn">{data.summary.assetScopeComparison.hiddenAssets.winRate}%</span>
                </div>
                <div className="col-metric">
                  <span className="c-label">Realized R</span>
                  <span className={`c-val ${data.summary.assetScopeComparison.hiddenAssets.totalR > 0 ? 'scd-val-positive' : data.summary.assetScopeComparison.hiddenAssets.totalR < 0 ? 'scd-val-negative' : 'scd-val-neutral'}`}>
                    {formatSignedR(data.summary.assetScopeComparison.hiddenAssets.totalR)}
                  </span>
                </div>
                <div className="col-metric">
                  <span className="c-label">Expectancy</span>
                  <span className="c-val">{formatSignedR(data.summary.assetScopeComparison.hiddenAssets.expectancyR)}</span>
                </div>
              </div>
            </div>

            <div className={`scope-col combined ${assetVisibility === 'all' ? 'highlighted' : ''}`}>
              <div className="col-header">
                <span className="scd-dot is-vault" aria-hidden="true" />
                <span className="col-name">Combined System (All Tracked)</span>
              </div>
              <div className="col-metrics">
                <div className="col-metric">
                  <span className="c-label">Trades</span>
                  <span className="c-val">{data.summary.assetScopeComparison.allAssets.totalTrades}</span>
                </div>
                <div className="col-metric">
                  <span className="c-label">Win Rate</span>
                  <span className="c-val scd-val-info">{data.summary.assetScopeComparison.allAssets.winRate}%</span>
                </div>
                <div className="col-metric">
                  <span className="c-label">Realized R</span>
                  <span className={`c-val ${data.summary.assetScopeComparison.allAssets.totalR > 0 ? 'scd-val-positive' : data.summary.assetScopeComparison.allAssets.totalR < 0 ? 'scd-val-negative' : 'scd-val-neutral'}`}>
                    {formatSignedR(data.summary.assetScopeComparison.allAssets.totalR)}
                  </span>
                </div>
                <div className="col-metric">
                  <span className="c-label">Expectancy</span>
                  <span className="c-val">{formatSignedR(data.summary.assetScopeComparison.allAssets.expectancyR)}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Executive Summary Highlights Banner */}
      {displayData && (
        <div className="scd-highlights-grid">
          <div className="scd-highlight-box">
            <div className="scd-highlight-top">
              <span className="scd-highlight-label">
                Combined System R-Gain {includeFees ? '(Net Fees)' : '(Gross)'}
              </span>
              <span className="scd-dot is-gold" aria-hidden="true" />
            </div>
            <span className={`scd-highlight-value ${displayData.summary.totalCombinedR > 0 ? 'scd-val-gold' : displayData.summary.totalCombinedR < 0 ? 'scd-val-negative' : 'scd-val-neutral'}`}>
              {formatSignedR(displayData.summary.totalCombinedR)}
            </span>
            <span className="scd-highlight-sub">
              <span className="scd-num">{displayData.summary.totalCombinedTrades}</span> Total Resolved Trades
            </span>
          </div>

          <div className="scd-highlight-box">
            <div className="scd-highlight-top">
              <span className="scd-highlight-label">Top Win-Rate Strategy</span>
              <span className="scd-dot is-positive" aria-hidden="true" />
            </div>
            <span className="scd-highlight-value scd-val-positive">
              {displayData.summary.bestWinRateStrategy ? `${displayData.summary.bestWinRateStrategy.winRate}%` : 'N/A'}
            </span>
            <span className="scd-highlight-sub">{displayData.summary.bestWinRateStrategy?.name || 'No data'}</span>
          </div>

          <div className="scd-highlight-box">
            <div className="scd-highlight-top">
              <span className="scd-highlight-label">Top Expectancy Strategy</span>
              <span className="scd-dot is-info" aria-hidden="true" />
            </div>
            <span className="scd-highlight-value scd-val-info">
              {displayData.summary.bestExpectancyStrategy ? formatSignedR(displayData.summary.bestExpectancyStrategy.expectancyR) : 'N/A'}
            </span>
            <span className="scd-highlight-sub">{displayData.summary.bestExpectancyStrategy?.name || 'No data'}</span>
          </div>

          <div className="scd-highlight-box">
            <div className="scd-highlight-top">
              <span className="scd-highlight-label">Active Tracked Engines</span>
              <span className="scd-dot is-vault" aria-hidden="true" />
            </div>
            <span className="scd-highlight-value scd-val-vault">
              {displayData.summary.totalStrategiesTracked}
            </span>
            <span className="scd-highlight-sub">Manna Elite v1.2 &amp; Custom Engines</span>
          </div>
        </div>
      )}

      {/* LLM Data Exporter & AI Prompt Action Card */}
      <div className="scd-llm-card">
        <div className="scd-llm-header">
          <div className="scd-llm-title">
            <span className="scd-llm-icon" aria-hidden="true">
              <ConsoleIcon name="file-text" size={16} />
            </span>
            <span>LLM Dataset Exporter &amp; AI Prompt Generator</span>
          </div>

          <div className="scd-llm-actions">
            <button type="button" className="scd-export-btn is-gold" onClick={() => handleDownloadExport('markdown')}>
              Download Prompt Dataset (.md)
            </button>
            <button type="button" className="scd-export-btn is-vault" onClick={() => handleDownloadExport('json')}>
              Download JSON (.json)
            </button>
            <button type="button" className="scd-export-btn" onClick={() => handleDownloadExport('csv')}>
              Download Trade Logs (.csv)
            </button>
            <button type="button" className="scd-export-btn is-primary-gold" onClick={() => setShowPromptModal(true)}>
              Copy AI Prompt &amp; Data
            </button>
          </div>
        </div>

        <div className="scd-llm-desc">
          Export prompt-ready strategy datasets optimized specifically for consumption by Large Language Models (<strong>ChatGPT</strong>, <strong>Claude 3.5 Sonnet</strong>, <strong>Gemini 1.5 Pro</strong>, <strong>DeepSeek R1</strong>). Includes pre-formatted executive summary tables, detailed setup parameters, conviction tiers, killzone performance split, and granular trade logs.
        </div>
      </div>

      {/* Side-by-Side Strategy Stat Cards Grid */}
      <div className="scd-cards-grid">
        {(displayData?.strategies || []).map((s) => {
          const totalMarketTrades = s.marketBreakdown.futures.totalTrades + s.marketBreakdown.forex.totalTrades;
          const futuresPct = totalMarketTrades > 0 ? (s.marketBreakdown.futures.totalTrades / totalMarketTrades) * 100 : 50;
          const forexPct = totalMarketTrades > 0 ? (s.marketBreakdown.forex.totalTrades / totalMarketTrades) * 100 : 50;

          return (
            <div key={s.strategyId} className="scd-strat-card">
              <div className="scd-strat-header">
                <div>
                  <div className="scd-strat-name">{s.strategyName}</div>
                  <div className="scd-strat-meta">
                    <span className="scd-num">{s.totalSignals}</span> Signals Generated (<span className="scd-num">{s.activeSignals}</span> Active)
                  </div>
                </div>
                <span className="scd-strat-id-badge">{s.strategyId}</span>
              </div>

              {/* Metrics Trio */}
              <div className="scd-metrics-trio">
                <div className="scd-metric-item">
                  <span className={`scd-metric-val ${s.winRate >= 60 ? 'scd-val-positive' : s.winRate >= 45 ? 'scd-val-gold' : 'scd-val-negative'}`}>
                    {s.winRate}%
                  </span>
                  <span className="scd-metric-lbl">Win Rate</span>
                </div>

                <div className="scd-metric-item">
                  <span className={`scd-metric-val ${s.totalRealizedR > 0 ? 'scd-val-positive' : s.totalRealizedR < 0 ? 'scd-val-negative' : 'scd-val-neutral'}`}>
                    {formatSignedR(s.totalRealizedR)}
                  </span>
                  <span className="scd-metric-lbl">Realized R</span>
                </div>

                <div className="scd-metric-item">
                  <span className={`scd-metric-val ${s.expectancyR > 0 ? 'scd-val-info' : s.expectancyR < 0 ? 'scd-val-negative' : 'scd-val-neutral'}`}>
                    {formatSignedR(s.expectancyR)}
                  </span>
                  <span className="scd-metric-lbl">Expectancy</span>
                </div>
              </div>

              {/* Outcome Pills */}
              <div className="scd-outcomes-bar">
                <span className="scd-outcome-pill win scd-num">
                  {s.wins} Wins ({s.tp1Hits} TP1 / {s.tp2Hits} TP2)
                </span>
                <span className="scd-outcome-pill loss scd-num">{s.losses} Losses</span>
                <span className="scd-outcome-pill be scd-num">{s.breakevens} BE</span>
                <span className="scd-outcome-pill">
                  Profit Factor: <strong className="scd-num">{s.profitFactor}</strong>
                </span>
              </div>

              {/* Market Split Bar */}
              <div className="scd-market-split">
                <div className="scd-split-row">
                  <span className="scd-val-gold">
                    Futures: <span className="scd-num">{s.marketBreakdown.futures.winRate}% ({formatSignedR(s.marketBreakdown.futures.totalR)})</span>
                  </span>
                  <span className="scd-val-vault">
                    Forex: <span className="scd-num">{s.marketBreakdown.forex.winRate}% ({formatSignedR(s.marketBreakdown.forex.totalR)})</span>
                  </span>
                </div>
                <div className="scd-split-bar-bg">
                  <div className="scd-split-bar-fill futures" style={{ width: `${futuresPct}%` }} />
                  <div className="scd-split-bar-fill forex" style={{ width: `${forexPct}%` }} />
                </div>
              </div>

              {/* Killzone Sessions Grid */}
              <div>
                <div className="scd-section-micro-label">Session Performance Breakdown</div>
                <div className="scd-sessions-grid">
                  <div className="scd-session-box">
                    <span className="scd-session-name">London</span>
                    <span className={`scd-session-stat ${getSessionToneClass(s.sessionBreakdown.london)}`}>
                      {s.sessionBreakdown.london.winRate}% ({formatSignedR(s.sessionBreakdown.london.totalR)})
                    </span>
                  </div>
                  <div className="scd-session-box">
                    <span className="scd-session-name">NY AM</span>
                    <span className={`scd-session-stat ${getSessionToneClass(s.sessionBreakdown.ny_am)}`}>
                      {s.sessionBreakdown.ny_am.winRate}% ({formatSignedR(s.sessionBreakdown.ny_am.totalR)})
                    </span>
                  </div>
                  <div className="scd-session-box">
                    <span className="scd-session-name">NY PM</span>
                    <span className={`scd-session-stat ${getSessionToneClass(s.sessionBreakdown.ny_pm)}`}>
                      {s.sessionBreakdown.ny_pm.winRate}% ({formatSignedR(s.sessionBreakdown.ny_pm.totalR)})
                    </span>
                  </div>
                  <div className="scd-session-box">
                    <span className="scd-session-name">Asia</span>
                    <span className={`scd-session-stat ${getSessionToneClass(s.sessionBreakdown.asia)}`}>
                      {s.sessionBreakdown.asia.winRate}% ({formatSignedR(s.sessionBreakdown.asia.totalR)})
                    </span>
                  </div>
                </div>
              </div>

              {/* Execution Speeds & Conviction */}
              <div className="scd-strat-footer">
                <span>
                  Avg Fill: <strong>{s.avgFillDurationMin}m</strong> · Hold: <strong>{s.avgHoldDurationMin}m</strong>
                </span>
                <span>
                  High Conviction Win: <strong>{s.convictionDistribution.highTier.winRate}%</strong>
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Equity Curve — cumulative R per strategy */}
      {displayData && (
        <EquityCurve
          tradeLogs={displayData.tradeLogs ?? []}
          strategies={displayData.strategies ?? []}
          includeFees={includeFees}
        />
      )}

      {/* Comparative Strategy Matrix Table */}
      {displayData && displayData.strategies.length > 0 && (
        <div className="scd-matrix-card">
          <div className="scd-matrix-header">
            <h3 className="scd-matrix-title">
              <span>Comparative Performance Matrix</span>
              <span className={`scd-matrix-mode-pill ${includeFees ? 'is-net' : ''}`}>
                {includeFees ? 'Net of Fees' : 'Gross 80/20 R'}
              </span>
            </h3>
          </div>

          <div className="scd-table-wrapper">
            <table className="scd-table">
              <thead>
                <tr>
                  <th>Strategy Name</th>
                  <th>ID</th>
                  <th className="is-num">Win Rate</th>
                  <th className="is-num">Total Trades</th>
                  <th className="is-num">Realized R</th>
                  <th className="is-num">Expectancy</th>
                  <th className="is-num">Profit Factor</th>
                  <th className="is-num">Futures WR</th>
                  <th className="is-num">Forex WR</th>
                  <th className="is-num">Avg Fill</th>
                  <th className="is-num">Avg Hold</th>
                </tr>
              </thead>
              <tbody>
                {displayData.strategies.map((s) => (
                  <tr key={s.strategyId}>
                    <td className="scd-cell-strong">{s.strategyName}</td>
                    <td><span className="scd-strat-id-badge">{s.strategyId}</span></td>
                    <td className={`is-num scd-cell-strong ${s.winRate >= 60 ? 'scd-val-positive' : s.winRate >= 45 ? 'scd-val-gold' : 'scd-val-negative'}`}>
                      {s.winRate}%
                    </td>
                    <td className="is-num">{s.totalTrades}</td>
                    <td className={`is-num scd-cell-strong ${s.totalRealizedR > 0 ? 'scd-val-positive' : s.totalRealizedR < 0 ? 'scd-val-negative' : 'scd-val-neutral'}`}>
                      {formatSignedR(s.totalRealizedR)}
                    </td>
                    <td className={`is-num scd-cell-strong ${s.expectancyR > 0 ? 'scd-val-info' : s.expectancyR < 0 ? 'scd-val-negative' : 'scd-val-neutral'}`}>
                      {formatSignedR(s.expectancyR)}
                    </td>
                    <td className="is-num">{s.profitFactor}</td>
                    <td className="is-num">{s.marketBreakdown.futures.winRate}%</td>
                    <td className="is-num">{s.marketBreakdown.forex.winRate}%</td>
                    <td className="is-num">{s.avgFillDurationMin}m</td>
                    <td className="is-num">{s.avgHoldDurationMin}m</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Copy AI Prompt Modal */}
      {showPromptModal && (
        <div
          className="scd-modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="scd-prompt-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowPromptModal(false);
          }}
        >
          <div className="scd-modal-card">
            <div className="scd-modal-header">
              <h3 id="scd-prompt-modal-title" className="scd-modal-title">
                <ConsoleIcon name="file-text" size={16} />
                <span>Copy AI Prompt &amp; Strategy Dataset</span>
              </h3>
              <button
                type="button"
                className="scd-modal-close"
                aria-label="Close modal"
                onClick={() => setShowPromptModal(false)}
              >
                <ConsoleIcon name="x" size={16} />
              </button>
            </div>

            <div className="scd-modal-body">
              <p className="scd-modal-intro">
                Select your analysis goal to customize the AI prompt, then click <strong>Copy to Clipboard</strong>. You can paste this entire prompt directly into ChatGPT, Claude 3.5 Sonnet, or Gemini.
              </p>

              <div className="scd-prompt-selector" role="tablist" aria-label="Analysis goal presets">
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedPromptGoal === 'edge'}
                  className={`scd-prompt-chip ${selectedPromptGoal === 'edge' ? 'active' : ''}`}
                  onClick={() => setSelectedPromptGoal('edge')}
                >
                  Strategy Edge Audit
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedPromptGoal === 'session'}
                  className={`scd-prompt-chip ${selectedPromptGoal === 'session' ? 'active' : ''}`}
                  onClick={() => setSelectedPromptGoal('session')}
                >
                  Session &amp; Market Regime
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedPromptGoal === 'rmult'}
                  className={`scd-prompt-chip ${selectedPromptGoal === 'rmult' ? 'active' : ''}`}
                  onClick={() => setSelectedPromptGoal('rmult')}
                >
                  R-Multiple Target Tuning
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedPromptGoal === 'drawdown'}
                  className={`scd-prompt-chip ${selectedPromptGoal === 'drawdown' ? 'active' : ''}`}
                  onClick={() => setSelectedPromptGoal('drawdown')}
                >
                  Drawdown &amp; Loss Diagnostic
                </button>
              </div>

              <pre className="scd-prompt-preview">{getPromptText()}</pre>

              <div className="scd-modal-footer">
                <button type="button" className="scd-export-btn" onClick={() => setShowPromptModal(false)}>
                  Cancel
                </button>
                <button type="button" className="scd-export-btn is-primary-gold" onClick={handleCopyPromptToClipboard}>
                  Copy Complete Prompt to Clipboard
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Copied Toast Notification */}
      {copiedToast && (
        <div className="scd-toast" role="status" aria-live="polite">
          <ConsoleIcon name="accuracy" size={16} />
          <span>AI Prompt &amp; Dataset copied to clipboard. Ready to paste into ChatGPT, Claude, or Gemini.</span>
        </div>
      )}
    </div>
  );
};

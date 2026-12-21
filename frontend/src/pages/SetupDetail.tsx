import React, { useState } from 'react';
import { useParams, useLocation, Link, Navigate } from 'react-router-dom';
import './SetupDetail.css';
import { useSetups } from '../hooks/useSetups';
import { useSetupHistory } from '../hooks/useHawkeye';
import { DashboardHeader } from '../components/DashboardHeader';
import { SetupDetailLiveChart } from '../components/SetupDetailLiveChart';
import { SetupChartModal, type ChartTimeframe } from '../components/SetupChartModal';
import { useAuth } from '../context/AuthContext';
import { useEdgeFinderBridgeAccess } from '../hooks/useEdgeFinderBridge';
import { formatCleanTradeTicket, formatSetupLevel } from '../utils/tradeTicketFormatter';
import { formatTelegramTradeId } from '../utils/tradeId';
import { formatDuration } from '../utils/time';
import { type EdgeSetup } from '../types';

function formatEtTime(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return (
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(iso)) + ' ET'
    );
  } catch {
    return String(iso);
  }
}

export const SetupDetail: React.FC = () => {
  const { user } = useAuth();
  const { canAccessBridge } = useEdgeFinderBridgeAccess();
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const navState = (location.state || {}) as { setup?: EdgeSetup; availableSetups?: EdgeSetup[] };
  const { setups, loading: setupsLoading } = useSetups();

  const setup = navState.setup && navState.setup.id === id
    ? navState.setup
    : setups.find((s) => s.id === id);

  const meta = (() => {
    try { return typeof setup?.metadata === 'string' ? JSON.parse(setup.metadata) : setup?.metadata; } catch { return null; }
  })();
  const htf = meta?.htf || meta?.context_tf || '1H';
  const ltf = meta?.ltf || meta?.entry_tf || '15M';

  const [chartTf, setChartTf] = useState<string>(String(ltf || '15m').toLowerCase());
  const [showLevelsText, setShowLevelsText] = useState(false);
  const [idRevealed, setIdRevealed] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedLevels, setCopiedLevels] = useState(false);
  const [showFullChart, setShowFullChart] = useState(false);

  const market = (setup?.market || 'futures') as any;
  const { history, loading: historyLoading } = useSetupHistory(id || '', market);

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (!setup && setupsLoading) {
    return (
      <div className="setup-detail-page">
        <DashboardHeader setups={setups} />
        <div className="setup-detail-loading">Loading Chart &amp; Timeline...</div>
      </div>
    );
  }

  if (!setup) {
    return (
      <div className="setup-detail-page">
        <DashboardHeader setups={setups} />
        <div className="setup-detail-error container" style={{ paddingTop: 40 }}>
          <Link to="/dashboard" className="back-link">← Back to Live Signals</Link>
          <h2>Setup not found</h2>
          <p>The requested setup could not be found or has been archived.</p>
        </div>
      </div>
    );
  }

  const isLong = (setup.bias || 'long').toLowerCase() === 'long';
  const stateRaw = String(setup.signal_state || setup.state || 'awaiting_entry').toLowerCase();
  const stateLabel = stateRaw.replace(/_/g, ' ').toUpperCase();
  const isEntered = Boolean(setup.entry_triggered_at) && ['active', 'runner', 'resolved'].includes(stateRaw);
  const isRunner = stateRaw === 'runner';
  const conviction = Math.round(setup.conviction_score ?? setup.conviction ?? 75);
  const telegramId = formatTelegramTradeId(setup);
  const f = (v?: number | string | null) => formatSetupLevel(v, setup.instrument);
  const r1 = Number(setup.r_multiple_1 ?? 2.0) || 2.0;
  const r2 = Number(setup.r_multiple_2 ?? 3.0) || 3.0;
  const stratId = String(setup.strategy_id || 'manna_snd');
  const stratLabel =
    stratId === 'manna_scalper' ? 'MANNA SD · SCALP'
      : stratId === 'manna_swing' ? 'MANNA SD · SWING'
        : 'MANNA SD';
  const timeToFill = setup.created_at && setup.entry_triggered_at
    ? formatDuration(setup.created_at, setup.entry_triggered_at)
    : 'Pending';
  const durationStr = setup.entry_triggered_at
    ? formatDuration(setup.entry_triggered_at)
    : 'Awaiting trigger';
  const proxOrRr = (stateRaw === 'active' || stateRaw === 'runner') && setup.unrealizedR !== undefined
    ? `${setup.unrealizedR >= 0 ? '+' : ''}${setup.unrealizedR.toFixed(2)}R`
    : setup.distance_to_entry_r !== undefined
      ? (setup.distance_to_entry_r === 0 ? 'In Zone (Ready)' : `${setup.distance_to_entry_r.toFixed(2)}R away`)
      : '—';

  const handleCopyLevels = () => {
    const plain = formatCleanTradeTicket(setup);
    navigator.clipboard?.writeText(plain).catch(() => {});
    setCopiedLevels(true);
    setTimeout(() => setCopiedLevels(false), 2000);
  };

  const handleRevealId = () => {
    setIdRevealed(true);
    navigator.clipboard?.writeText(telegramId).catch(() => {});
    setCopiedId(true);
    setTimeout(() => setCopiedId(false), 2000);
  };

  return (
    <div className="setup-detail-page">
      <DashboardHeader setups={navState.availableSetups || setups} />

      <main className="container v2-sd-wrap">
        <div className="v2-sd-head">
          <div>
            <div className="v2-sd-badges font-mono">
              <Link to="/dashboard" className="v2-sd-back">← Back to Live Signals</Link>
              <span className={`v2-sd-pill ${isLong ? 'is-long' : 'is-short'}`}>
                {isLong ? '▲ LONG' : '▼ SHORT'}
              </span>
              <span className="v2-sd-pill is-blue">{stateLabel}</span>
              <span className="v2-sd-pill is-gold">{conviction}% Conviction</span>
              {idRevealed ? (
                <span className="sc-trade-id-wrap">
                  <button
                    type="button"
                    className="sc-trade-id-badge font-mono"
                    onClick={() => {
                      navigator.clipboard?.writeText(telegramId).catch(() => {});
                      setCopiedId(true);
                      setTimeout(() => setCopiedId(false), 2000);
                    }}
                    title="Click to copy Trade ID"
                  >
                    {copiedId ? '✓ COPIED' : telegramId}
                  </button>
                  <button
                    type="button"
                    className="sc-trade-id-hide font-mono"
                    onClick={() => setIdRevealed(false)}
                    aria-label="Hide Trade ID"
                  >
                    ×
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="sc-trade-id-badge is-hidden-pill font-mono"
                  onClick={handleRevealId}
                  title="Click to reveal & copy Trade ID"
                >
                  Trade ID
                </button>
              )}
            </div>
            <h1 className="v2-sd-title">
              {setup.instrument} <span>Chart &amp; Timeline</span>
            </h1>
            <p className="v2-sd-sub font-mono">
              {stratLabel} · {htf} Structure / {ltf} Entry · {String(setup.order_type || (isLong ? 'BUY LIMIT' : 'SELL LIMIT')).toUpperCase()}
            </p>
          </div>
          <div className="v2-sd-actions">
            <button type="button" className="v2-sd-gold-btn font-mono" onClick={handleCopyLevels}>
              {copiedLevels ? 'Levels Copied ✓' : 'Copy Levels to Chart'}
            </button>
          </div>
        </div>

        {/* 2-Column Side-by-Side Chart (Left) & Trade Timeline & Audit Log (Right) */}
        <div className="v2-sd-grid">
          <section className="v2-sd-card">
            <SetupDetailLiveChart
              symbol={setup.instrument}
              market={setup.market}
              bias={isLong ? 'long' : 'short'}
              timeframe={chartTf}
              onTimeframeChange={setChartTf}
              onExpandFullScreen={() => setShowFullChart(true)}
              entryLow={Number(setup.entry_zone_low) || undefined}
              entryHigh={Number(setup.entry_zone_high) || undefined}
              stop={Number(setup.stop) || undefined}
              tp1={Number(setup.tp1) || undefined}
              tp2={Number(setup.tp2) || undefined}
              r1={r1}
              r2={r2}
              isRunner={isRunner}
              sentIso={setup.created_at}
              enteredIso={setup.entry_triggered_at}
              isEntered={isEntered}
            />

            <div className="v2-sd-levels-toggle font-mono">
              <strong className="v2-sd-kicker">LEVEL DETAILS &amp; RATIONALE</strong>
              <button
                type="button"
                className="v2-sd-mini-btn"
                aria-expanded={showLevelsText}
                onClick={() => setShowLevelsText((v) => !v)}
              >
                {showLevelsText ? 'Hide Level Text' : 'Show Level Text'}
              </button>
            </div>

            {showLevelsText && (
              <div className="v2-levels-rich font-mono">
                <div className="lv-brand">MANNA EDGE · {setup.instrument} ({isLong ? 'LONG' : 'SHORT'})</div>
                <div className="lv-meta">{htf} / {ltf} · {String(setup.order_type || (isLong ? 'BUY LIMIT' : 'SELL LIMIT')).toUpperCase()}</div>
                <div className="lv-entry">Entry Zone: {f(setup.entry_zone_low)} – {f(setup.entry_zone_high)}</div>
                <div className="lv-sl">Stop Loss:  {f(setup.stop)}</div>
                <div className="lv-tp">TP1 (+{r1.toFixed(1)}R): {f(setup.tp1)}</div>
                {setup.tp2 && setup.tp2 !== setup.tp1 && (
                  <div className="lv-tp">TP2 (+{r2.toFixed(1)}R): {f(setup.tp2)}</div>
                )}
                <div className="lv-id">Trade #: {telegramId}</div>
              </div>
            )}
          </section>

          <section className="v2-sd-card">
            <strong className="v2-sd-kicker font-mono" style={{ display: 'block', marginBottom: 14 }}>
              TRADE TIMELINE &amp; AUDIT LOG
            </strong>

            <div className="v2-sd-tel-grid font-mono">
              <div className="v2-sd-tel-box">
                <span>SIGNAL SENT</span>
                <strong>{formatEtTime(setup.created_at)}</strong>
              </div>
              <div className="v2-sd-tel-box">
                <span>TIME ENTERED</span>
                <strong className={setup.entry_triggered_at ? 'is-ok' : 'is-gold'}>
                  {setup.entry_triggered_at ? formatEtTime(setup.entry_triggered_at) : 'Awaiting Entry'}
                </strong>
              </div>
              <div className="v2-sd-tel-box">
                <span>TIME TO FILL</span>
                <strong>{timeToFill}</strong>
              </div>
              <div className="v2-sd-tel-box">
                <span>TRADE DURATION</span>
                <strong>{durationStr}</strong>
              </div>
              <div className="v2-sd-tel-box">
                <span>PROXIMITY / LIVE RR</span>
                <strong className={isEntered ? 'is-ok' : 'is-gold'}>{proxOrRr}</strong>
              </div>
              <div className="v2-sd-tel-box">
                <span>PRICE FEED</span>
                <strong>Live Feed · {f(setup.current_price)}</strong>
              </div>
            </div>

            <div className="timeline" style={{ marginTop: 18 }}>
              <div className="timeline-item">
                <div className="timeline-dot"></div>
                <div className="timeline-content">
                  <div className="tl-time">{formatEtTime(setup.created_at)} · ENGINE</div>
                  <div className="tl-state">Setup published · {setup.instrument}</div>
                  <div className="tl-detail">Entry {f(setup.entry_zone_low)} – {f(setup.entry_zone_high)}, Stop {f(setup.stop)}.</div>
                </div>
              </div>
              <div className="timeline-item">
                <div className="timeline-dot" style={{ background: isEntered ? '#10b981' : '#38bdf8' }}></div>
                <div className="timeline-content">
                  <div className="tl-time">{isEntered ? formatEtTime(setup.entry_triggered_at) : 'PENDING'} · MONITOR</div>
                  <div className="tl-state" style={{ color: isEntered ? '#34d399' : '#f8f7fc' }}>
                    {isEntered ? 'Entry zone triggered' : 'Monitoring proximity to entry'}
                  </div>
                  <div className="tl-detail">{proxOrRr}</div>
                </div>
              </div>
              {historyLoading ? (
                <div className="history-loading">Loading audit events...</div>
              ) : (
                history.map((record: any) => (
                  <div key={record.id} className="timeline-item">
                    <div className="timeline-dot"></div>
                    <div className="timeline-content">
                      <div className="tl-time">{formatEtTime(record.timestamp || record.created_at)}</div>
                      <div className="tl-state">
                        {record.oldState || record.previous_state || 'awaiting_entry'} →{' '}
                        <span className="text-red">{record.newState || record.new_state || 'updated'}</span>
                      </div>
                      <div className="tl-reason">{record.reasonCode || record.reason_code}</div>
                      <div className="tl-detail">{record.detail}</div>
                    </div>
                  </div>
                ))
              )}
            </div>

            {!canAccessBridge && (
              <div className="v2-gated-box font-mono">
                <strong style={{ color: '#f2d16b' }}>TradingView Auto-Plot is OFF for launch.</strong>
                <br />
                Use <strong>Copy Levels to Chart</strong> above whenever you need the levels. Enable it in Admin Desk when ready to launch Pine Script auto-plotting.
              </div>
            )}
          </section>
        </div>
      </main>

      {showFullChart && (
        <SetupChartModal
          setup={setup}
          initialTimeframe={chartTf as ChartTimeframe}
          availableSetups={navState.availableSetups || setups}
          onClose={() => setShowFullChart(false)}
        />
      )}
    </div>
  );
};

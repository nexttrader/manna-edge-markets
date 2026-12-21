import React, { useState } from 'react';
import { useParams, Link, Navigate } from 'react-router-dom';
import './SetupDetail.css';
import { useSetups } from '../hooks/useSetups';
import { useSetupHistory } from '../hooks/useHawkeye';
import { DashboardHeader } from '../components/DashboardHeader';
import { HomePreviewChart } from '../components/HomePreviewChart';
import { SetupChartModal } from '../components/SetupChartModal';
import { useAuth } from '../context/AuthContext';
import { formatCleanTradeTicket, formatSetupLevel } from '../utils/tradeTicketFormatter';
import { formatTelegramTradeId } from '../utils/tradeId';

function formatEtTime(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(iso)) + ' ET';
  } catch {
    return String(iso);
  }
}

export const SetupDetail: React.FC = () => {
  const { user } = useAuth();
  const { id } = useParams<{ id: string }>();
  const { setups, loading: setupsLoading } = useSetups();
  const [chartTf, setChartTf] = useState<string>('15m');
  const [showLevelsText, setShowLevelsText] = useState(false);
  const [idRevealed, setIdRevealed] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedLevels, setCopiedLevels] = useState(false);
  const [showFullChart, setShowFullChart] = useState(false);

  const setup = setups.find((s) => s.id === id);
  const market = (setup?.market || 'futures') as any;
  const { history, loading: historyLoading } = useSetupHistory(id || '', market);

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  if (setupsLoading) {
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
  const stateLabel = String(setup.signal_state || setup.state || 'awaiting_entry')
    .replace(/_/g, ' ')
    .toUpperCase();
  const conviction = Math.round(setup.conviction_score ?? setup.conviction ?? 75);
  const telegramId = formatTelegramTradeId(setup);
  const f = (v?: number | string | null) => formatSetupLevel(v, setup.instrument);
  const r1 = Number(setup.r_multiple_1 ?? 2.0) || 2.0;
  const r2 = Number(setup.r_multiple_2 ?? 3.0) || 3.0;
  const meta = (() => {
    try { return typeof setup.metadata === 'string' ? JSON.parse(setup.metadata) : setup.metadata; } catch { return null; }
  })();
  const htf = meta?.htf || meta?.context_tf || '1H';
  const ltf = meta?.ltf || meta?.entry_tf || '15M';
  const activeTf = (chartTf || ltf || '15m').toLowerCase();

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
      <DashboardHeader setups={setups} />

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
              {(setup.market || 'futures').toUpperCase()} · {htf} Structure / {ltf} Entry · {String(setup.order_type || (isLong ? 'BUY LIMIT' : 'SELL LIMIT')).toUpperCase()}
            </p>
          </div>
          <div className="v2-sd-actions">
            <button type="button" className="v2-sd-gold-btn font-mono" onClick={handleCopyLevels}>
              {copiedLevels ? 'Levels Copied ✓' : 'Copy Levels to Chart'}
            </button>
          </div>
        </div>

        {/* 2-Column Side-by-Side Chart (Left) & Timeline (Right) */}
        <div className="v2-sd-grid">
          <section className="v2-sd-card">
            <div className="v2-sd-card-head font-mono">
              <strong className="v2-sd-kicker">
                LIVE CHART ({setup.instrument} · {activeTf.toUpperCase()})
              </strong>
              <div className="v2-sd-chart-tools">
                <div className="v2-tf-seg" role="group" aria-label="Chart timeframe">
                  {['5m', '15m', '1h', '4h', '1d'].map((tf) => (
                    <button
                      key={tf}
                      type="button"
                      aria-pressed={activeTf === tf}
                      onClick={() => setChartTf(tf)}
                    >
                      {tf.toUpperCase()}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="v2-sd-mini-btn is-gold"
                  onClick={() => setShowFullChart(true)}
                >
                  Expand Full Screen
                </button>
              </div>
            </div>

            <HomePreviewChart
              symbol={setup.instrument}
              timeframe={activeTf}
              market={setup.market}
              entryLow={Number(setup.entry_zone_low) || undefined}
              entryHigh={Number(setup.entry_zone_high) || undefined}
              stop={Number(setup.stop) || undefined}
              tp1={Number(setup.tp1) || undefined}
              tp2={Number(setup.tp2) || undefined}
            />

            <div className="v2-sd-levels-toggle font-mono">
              <strong className="v2-sd-kicker">LEVEL DETAILS</strong>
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
                <span>ENTRY ZONE</span>
                <strong className="is-gold">{f(setup.entry_zone_low)} – {f(setup.entry_zone_high)}</strong>
              </div>
              <div className="v2-sd-tel-box">
                <span>STOP LOSS</span>
                <strong className="is-bad">{f(setup.stop)}</strong>
              </div>
              <div className="v2-sd-tel-box">
                <span>TARGETS</span>
                <strong className="is-ok">TP1 {f(setup.tp1)} · TP2 {f(setup.tp2)}</strong>
              </div>
              <div className="v2-sd-tel-box">
                <span>LIVE PRICE</span>
                <strong>{f(setup.current_price)}</strong>
              </div>
            </div>

            <div className="timeline" style={{ marginTop: 18 }}>
              <div className="timeline-item">
                <div className="timeline-dot"></div>
                <div className="timeline-content">
                  <div className="tl-time">{formatEtTime(setup.created_at)}</div>
                  <div className="tl-state">Setup published · {setup.instrument}</div>
                  <div className="tl-detail">Entry {f(setup.entry_zone_low)} – {f(setup.entry_zone_high)}, Stop {f(setup.stop)}</div>
                </div>
              </div>
              {setup.entry_triggered_at && (
                <div className="timeline-item">
                  <div className="timeline-dot" style={{ background: '#10b981' }}></div>
                  <div className="timeline-content">
                    <div className="tl-time">{formatEtTime(setup.entry_triggered_at)}</div>
                    <div className="tl-state" style={{ color: '#34d399' }}>Entry zone triggered</div>
                  </div>
                </div>
              )}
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
          </section>
        </div>
      </main>

      {showFullChart && (
        <SetupChartModal
          setup={setup}
          availableSetups={setups}
          onClose={() => setShowFullChart(false)}
        />
      )}
    </div>
  );
};

import React, { useEffect, useState } from 'react';
import { useExclusiveSignals, type StateMachineTelemetry, type InstrumentAnalytics } from '../../hooks/useExclusiveSignals';
import { type EdgeSetup } from '../../types';
import { formatETTime } from '../../utils/time';
import { SetupChartModal } from '../SetupChartModal';
import { ExpandableCalendar } from '../ExpandableCalendar';
import { isHiddenCalendarMonthTrade, isWeekendTrade } from '../../utils/rAccounting';
import './ExclusiveSignalsDashboard.css';

/* ==========================================================================
   Minimal Inline SVG Icons (14–16px, strokeWidth 1.75)
   ========================================================================== */

const IconShield: React.FC<{ size?: number }> = ({ size = 18 }) => (
  <svg className="ef-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    <path d="m9 12 2 2 4-4" />
  </svg>
);

const IconBolt: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg className="ef-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
  </svg>
);

const IconRunner: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg className="ef-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="22 7 13.5 15.5 8.5 10.5 2 17" />
    <polyline points="16 7 22 7 22 13" />
  </svg>
);

const IconCalendar: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg className="ef-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="18" rx="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
  </svg>
);

const IconActivity: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg className="ef-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
  </svg>
);

const IconBarChart: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg className="ef-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="18" y1="20" x2="18" y2="10" />
    <line x1="12" y1="20" x2="12" y2="4" />
    <line x1="6" y1="20" x2="6" y2="14" />
  </svg>
);

const IconHistory: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg className="ef-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <polyline points="12 7 12 12 15 15" />
  </svg>
);

const IconDownload: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg className="ef-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
);

const IconSliders: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg className="ef-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="4" y1="21" x2="4" y2="14" />
    <line x1="4" y1="10" x2="4" y2="3" />
    <line x1="12" y1="21" x2="12" y2="12" />
    <line x1="12" y1="8" x2="12" y2="3" />
    <line x1="20" y1="21" x2="20" y2="16" />
    <line x1="20" y1="12" x2="20" y2="3" />
    <line x1="1" y1="14" x2="7" y2="14" />
    <line x1="9" y1="8" x2="15" y2="8" />
    <line x1="17" y1="16" x2="23" y2="16" />
  </svg>
);

const IconChart: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg className="ef-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 3v18h18" />
    <path d="m19 9-5 5-4-4-3 3" />
  </svg>
);

const IconLock: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg className="ef-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="11" width="18" height="11" rx="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </svg>
);

const IconClose: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg className="ef-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
);

const IconCheck: React.FC<{ size?: number }> = ({ size = 12 }) => (
  <svg className="ef-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="20 6 9 17 4 12" />
  </svg>
);

const IconChevronRight: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg className="ef-icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="9 18 15 12 9 6" />
  </svg>
);

/* ==========================================================================
   Constants & Pure Formatting Helpers
   ========================================================================== */

const STATE_LABELS: Record<string, string> = {
  IDLE: 'Idle — Monitoring',
  H1_POI_DETECTED: 'H1 POI Detected',
  M15_OC_FORMED: 'M15 OC Formed',
  M15_RETRACEMENT_ACTIVE: 'M15 Retracement',
  M15_POI_TAPPED: 'M15 POI Tapped',
  M15_REVERSAL_CONFIRMED: 'M15 Reversal Confirmed',
  M5_SCANNING: 'M5 Scanning',
  M5_SWING_CONFIRMED: 'M5 Swing Confirmed',
  M1_SCANNING: 'M1 Scanning',
  M1_OC_CONFIRMED: 'M1 OC Confirmed',
  ENTRY_READY: 'Entry Ready',
  INVALIDATED: 'Invalidated'
};

const PHASE_PIPELINE = [
  { phase: 'SCANNING',    label: 'H1 Context Scanning', step: 'Stage 1' },
  { phase: 'CANDIDATE',   label: 'M15 Setup Building',  step: 'Stage 2' },
  { phase: 'VALIDATED',   label: 'M5 Confirmation',     step: 'Stage 3' },
  { phase: 'ENTRY_READY', label: 'M1 Entry Trigger',    step: 'Stage 4' }
];

function fmtPrice(v: number | undefined, market?: string): string {
  if (v == null) return '—';
  return market === 'forex' ? v.toFixed(5) : v.toFixed(2);
}

function formatTradeId(id: string | undefined): string {
  if (!id) return '#EF-—';
  const parts = id.split('_');
  if (parts.length >= 4) {
    const symbol = parts.slice(1, parts.length - 2).join('').toUpperCase();
    const hash = parts[parts.length - 1].toUpperCase();
    return `#EF-${symbol}-${hash}`;
  }
  return `#${id.slice(0, 14).toUpperCase()}`;
}

function getSessionFromTime(isoStr?: string | null): string {
  if (!isoStr) return '—';
  try {
    const d = new Date(isoStr);
    const etHour = parseInt(
      new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hour12: false }).format(d),
      10
    );
    if (etHour >= 20 || etHour < 2) return 'Asia';
    if (etHour >= 2 && etHour < 8)  return 'London';
    if (etHour >= 8 && etHour < 14) return 'NY AM';
    if (etHour >= 14 && etHour < 20) return 'NY PM';
    return '—';
  } catch { return '—'; }
}

function getSessionClass(session: string): string {
  if (session === 'Asia') return 'is-asia';
  if (session === 'London') return 'is-london';
  if (session === 'NY AM') return 'is-ny-am';
  if (session === 'NY PM') return 'is-ny-pm';
  return '';
}

function getPhaseModifier(phase: string): string {
  switch (phase) {
    case 'ENTRY_READY': return 'is-entry-ready';
    case 'VALIDATED': return 'is-validated';
    case 'CANDIDATE': return 'is-candidate';
    case 'REJECTED': return 'is-rejected';
    default: return 'is-scanning';
  }
}

function getPhaseBadgeTone(phase: string): string {
  switch (phase) {
    case 'ENTRY_READY': return 'is-success';
    case 'VALIDATED': return 'is-vault';
    case 'CANDIDATE': return 'is-warning';
    case 'REJECTED': return 'is-danger';
    default: return '';
  }
}

/* ==========================================================================
   Sub-Components
   ========================================================================== */

const PhaseCard: React.FC<{ phase: string; step: string; label: string; count: number; active: boolean }> = ({
  phase,
  step,
  label,
  count,
  active
}) => {
  const mod = getPhaseModifier(phase);
  return (
    <div className={`ef-phase-card ${mod}${active ? ' is-active' : ''}`}>
      <div className="ef-phase-top">
        <span className="ef-phase-step">{step}</span>
        <span className="ef-phase-count ef-mono">{count}</span>
      </div>
      <div className="ef-phase-label">{label}</div>
    </div>
  );
};

const InstrumentTelemetryCard: React.FC<{
  t: StateMachineTelemetry;
  onViewChart: (t: StateMachineTelemetry) => void;
}> = ({ t, onViewChart }) => {
  const isHot = t.phase === 'ENTRY_READY' || t.phase === 'VALIDATED';
  const mod = getPhaseModifier(t.phase);
  const market = t.instrument.includes('/') ? 'forex' : 'futures';

  return (
    <div
      className={`ef-telemetry-card${isHot ? ' is-hot' : ''} ${mod}`}
      onClick={() => onViewChart(t)}
    >
      <div className="ef-telemetry-top">
        <span className="ef-telemetry-symbol ef-mono">{t.instrument}</span>
        <span className={`console-badge ${getPhaseBadgeTone(t.phase)}`}>
          {t.phase.replace('_', ' ')}
        </span>
      </div>

      <div className={`ef-telemetry-state ${mod}`}>
        {STATE_LABELS[t.state] || t.state}
      </div>

      {t.h1PoiType && (
        <div className="ef-telemetry-meta">
          H1: <strong>{t.h1PoiType}</strong>{' '}
          {t.h1PoiLevel ? <span className="ef-mono">@ {t.h1PoiLevel.toFixed(4)}</span> : null}
        </div>
      )}

      {t.m1OcCount != null && t.m1OcCount > 0 && (
        <div className="ef-telemetry-meta">
          M1 OCs: <strong className="ef-mono">{t.m1OcCount}/2 Formed</strong>
        </div>
      )}

      {t.convictionScore != null && t.convictionScore > 0 && (
        <div className="ef-telemetry-meta">
          Conviction: <strong className="ef-mono">{t.convictionScore.toFixed(1)}%</strong>
        </div>
      )}

      {(t.entryZoneLow != null || t.stop != null || t.tp1 != null) && (
        <div className="ef-telemetry-levels">
          <div>
            <div className="ef-telemetry-lvl-k">Entry</div>
            <div className="ef-telemetry-lvl-v ef-mono">
              {fmtPrice(t.entryZoneLow || t.h1PoiLevel, market)}
            </div>
          </div>
          <div>
            <div className="ef-telemetry-lvl-k">Stop</div>
            <div className="ef-telemetry-lvl-v is-stop ef-mono">
              {fmtPrice(t.stop || t.m15SwingHigh, market)}
            </div>
          </div>
          <div>
            <div className="ef-telemetry-lvl-k">Target 2R</div>
            <div className="ef-telemetry-lvl-v is-tp ef-mono">
              {fmtPrice(t.tp1, market)}
            </div>
          </div>
        </div>
      )}

      <div className="ef-telemetry-footer">
        <span className="ef-telemetry-scan ef-mono">
          {t.lastScannedAt ? `Scan ${new Date(t.lastScannedAt).toLocaleTimeString()}` : '—'}
        </span>
        <button
          type="button"
          className="console-btn console-btn-sm"
          onClick={(e) => {
            e.stopPropagation();
            onViewChart(t);
          }}
        >
          <IconChart size={13} />
          Live Chart
        </button>
      </div>
    </div>
  );
};

const SessionBadge: React.FC<{ label: string; session: string }> = ({ label, session }) => (
  <span className={`ef-session-badge ${getSessionClass(session)}`}>
    {label}: {session}
  </span>
);

const ExclusiveSignalCard: React.FC<{ signal: EdgeSetup; onDismiss: (id: string) => void; isRunner?: boolean }> = ({
  signal,
  onDismiss,
  isRunner
}) => {
  const [dismissing, setDismissing] = useState(false);
  const [showChart, setShowChart] = useState(false);
  const isForex = signal.market === 'forex';
  const isLong = signal.bias === 'long';
  const meta = (() => { try { return JSON.parse(signal.metadata || '{}'); } catch { return {}; } })();

  const handleDismiss = async () => {
    if (!confirm('Dismiss this exclusive signal?')) return;
    setDismissing(true);
    await onDismiss(signal.id);
    setDismissing(false);
  };

  const sessionFound = meta.session_found
    ? (meta.session_found === 'ny_am' ? 'NY AM' : meta.session_found === 'ny_pm' ? 'NY PM' : meta.session_found.charAt(0).toUpperCase() + meta.session_found.slice(1))
    : getSessionFromTime(signal.created_at);

  const sessionExited = meta.session_exited
    ? (meta.session_exited === 'ny_am' ? 'NY AM' : meta.session_exited === 'ny_pm' ? 'NY PM' : meta.session_exited.charAt(0).toUpperCase() + meta.session_exited.slice(1))
    : (signal.resolved_at ? getSessionFromTime(signal.resolved_at) : null);

  const entryTime = signal.entry_triggered_at || signal.created_at;
  const exitTime  = signal.resolved_at;
  const showLiveRR = (signal.signal_state === 'active' || isRunner) && (signal.unrealizedR !== undefined || signal.current_price);
  const unrealizedR = signal.unrealizedR ?? 0;
  const totalLockedPlusFloat = (0.80 * (signal.r_multiple_1 || 2.0)) + (0.20 * Math.max(0, unrealizedR));

  return (
    <>
      <article className={`ef-signal-card${isRunner ? ' is-runner' : ''}`}>
        {/* ROW 1: Instrument, Direction, Market, State, Trade ID, Conviction, Chart, Dismiss */}
        <div className="ef-card-row-1">
          <div className="ef-card-identity">
            <span className="ef-instrument-name ef-mono">{signal.instrument}</span>

            <span className={`ef-bias-pill ${isLong ? 'is-long' : 'is-short'}`}>
              {isLong ? 'LONG' : 'SHORT'}
            </span>

            <span className={`ef-market-pill ${isForex ? 'is-forex' : 'is-futures'}`}>
              {isForex ? 'FOREX' : 'FUTURES'}
            </span>

            {isRunner ? (
              <span className="console-badge is-warning">
                <span className="console-badge-dot" />
                RUNNER · TP1 BOOKED
              </span>
            ) : signal.signal_state === 'active' ? (
              <span className="console-badge is-success">
                <span className="console-badge-dot" />
                ACTIVE
              </span>
            ) : (
              <span className="console-badge is-warning">
                PENDING FILL
              </span>
            )}

            {signal.telegram_status === 'SENT' ? (
              <span
                className="console-badge is-success"
                title={
                  signal.telegram_reason
                    ? `Telegram SENT${signal.telegram_at ? ` · ${formatETTime(signal.telegram_at)}` : ''} — ${signal.telegram_reason}`
                    : 'Sent to Telegram'
                }
              >
                TG SENT
              </span>
            ) : signal.telegram_status === 'SUPPRESSED' ? (
              <span
                className="console-badge is-warning"
                title={
                  signal.telegram_reason
                    ? `Telegram SUPPRESSED — ${signal.telegram_reason}`
                    : 'Suppressed by Signal Center rule'
                }
              >
                TG SUPPRESSED
              </span>
            ) : signal.telegram_status === 'FAILED' ? (
              <span
                className="console-badge is-danger"
                title={
                  signal.telegram_reason
                    ? `Telegram FAILED — ${signal.telegram_reason}`
                    : 'Telegram delivery failed or bot disabled'
                }
              >
                TG FAILED
              </span>
            ) : signal.telegram_status === 'NOT_SENT' ? (
              <span
                className="console-badge"
                title="No Telegram dispatch audit entry recorded for this setup"
              >
                TG NOT SENT
              </span>
            ) : null}

            <span className="ef-trade-id ef-mono">{formatTradeId(signal.id)}</span>
          </div>

          <div className="ef-card-actions">
            {signal.conviction_score != null && (
              <div className="ef-conviction-pill" title="Signal Conviction Score">
                <span className={`ef-conviction-val ef-mono ${isForex ? 'is-forex' : 'is-futures'}`}>
                  {signal.conviction_score.toFixed(0)}%
                </span>
                <span className="ef-conviction-lbl">Conv</span>
              </div>
            )}
            <button
              type="button"
              className="console-btn console-btn-sm"
              onClick={() => setShowChart(true)}
            >
              <IconChart size={13} />
              Chart
            </button>
            <button
              type="button"
              className="ef-dismiss-btn"
              onClick={handleDismiss}
              disabled={dismissing}
              aria-label={`Dismiss ${signal.instrument} signal`}
              title="Dismiss signal"
            >
              <IconClose size={14} />
            </button>
          </div>
        </div>

        {(signal.telegram_status === 'SUPPRESSED' || signal.telegram_status === 'FAILED') && (
          <div
            className={`ef-tg-note ${signal.telegram_status === 'FAILED' ? 'is-failed' : 'is-suppressed'}`}
            role="note"
          >
            <span className="ef-tg-note-label">
              {signal.telegram_status === 'FAILED' ? 'TG Failed:' : 'TG Suppressed:'}
            </span>
            <span className="ef-tg-note-text">
              {signal.telegram_reason ||
                (signal.telegram_status === 'FAILED'
                  ? 'Telegram delivery failed or bot disabled'
                  : 'Suppressed by Signal Center rule')}
            </span>
          </div>
        )}

        {/* ROW 2: 5-Column Tabular Price Bar + Clean Inline RR Pill */}
        <div className="ef-card-row-2">
          <div className="ef-price-bar">
            <div className="ef-price-cell">
              <span className="ef-price-label">Entry</span>
              <span className="ef-price-val ef-mono">
                {fmtPrice(signal.entry_price_recorded || signal.entry_zone_mid, signal.market)}
              </span>
              <span className="ef-price-sub">Market Exec</span>
            </div>
            <div className="ef-price-cell">
              <span className="ef-price-label">Stop</span>
              <span className="ef-price-val is-stop ef-mono">
                {fmtPrice(signal.stop, signal.market)}
              </span>
              <span className="ef-price-sub">{isRunner || signal.is_breakeven ? 'Locked @ BE' : 'Invalidation'}</span>
            </div>
            <div className="ef-price-cell">
              <span className="ef-price-label">TP1 (+2.0R)</span>
              <span className="ef-price-val is-tp ef-mono">
                {fmtPrice(signal.tp1, signal.market)}
              </span>
              <span className="ef-price-sub">{isRunner ? 'Booked' : 'Target 1'}</span>
            </div>
            <div className="ef-price-cell">
              <span className="ef-price-label">TP2 (+{(signal.r_multiple_2 || 3.0).toFixed(1)}R)</span>
              <span className="ef-price-val is-tp ef-mono">
                {fmtPrice(signal.tp2, signal.market)}
              </span>
              <span className="ef-price-sub">{isRunner ? 'Active (20%)' : 'Target 2 (20%)'}</span>
            </div>
            <div className="ef-price-cell">
              <span className="ef-price-label">Live Price</span>
              <span className="ef-price-val is-live ef-mono">
                {signal.current_price ? fmtPrice(signal.current_price, signal.market) : '—'}
              </span>
              <span className="ef-price-sub">Real-time</span>
            </div>
          </div>

          {showLiveRR && (
            <div
              className={`ef-rr-inline ${
                isRunner ? 'is-runner' : unrealizedR >= 0 ? 'is-positive' : 'is-negative'
              }`}
            >
              <div className="ef-rr-left">
                {isRunner ? (
                  <>
                    <span className="console-badge is-success">TP1 (+2.00R) Secured</span>
                    <span className="ef-rr-detail">
                      Stop @ BE ({fmtPrice(signal.stop, signal.market)}) · Aiming TP2 (+{(signal.r_multiple_2 || 3.0).toFixed(2)}R)
                    </span>
                  </>
                ) : (
                  <>
                    <span className={`console-badge ${unrealizedR >= 0 ? 'is-success' : 'is-danger'}`}>
                      Live RR
                    </span>
                    {signal.is_breakeven && (
                      <span className="console-badge is-info">Risk-Free</span>
                    )}
                    <span className="ef-rr-detail">
                      Target 1: <span className="ef-mono">{fmtPrice(signal.tp1, signal.market)}</span> (+2.0R)
                    </span>
                  </>
                )}
              </div>

              <div className="ef-rr-right">
                {isRunner ? (
                  <>
                    <span className="ef-rr-meta-chip ef-mono">
                      Float: <strong>{unrealizedR > 0 ? '+' : ''}{unrealizedR.toFixed(2)}R</strong>
                    </span>
                    <span className="ef-rr-figure is-runner ef-mono" title="80% TP1 + 20% Runner Float">
                      Total +{totalLockedPlusFloat.toFixed(2)}R
                    </span>
                  </>
                ) : (
                  <span className={`ef-rr-figure ef-mono ${unrealizedR >= 0 ? 'is-positive' : 'is-negative'}`}>
                    {unrealizedR > 0 ? '+' : ''}{unrealizedR.toFixed(2)}R
                  </span>
                )}
              </div>
            </div>
          )}
        </div>

        {/* ROW 3: Compact 4TF Verification Stepper + Session Metadata */}
        <div className="ef-card-row-3">
          <div className="ef-stepper-row">
            <div className="ef-stepper">
              <span className="ef-stepper-title">4TF Verified</span>
              {[
                { label: 'H1', detail: meta.phases?.h1POIType || 'POI' },
                { label: 'M15', detail: 'Reversal' },
                { label: 'M5', detail: 'Swing' },
                { label: `M1 (${meta.phases?.m1OCCount || 2}/2)`, detail: meta.phases?.finalOCPOIType || 'OC' }
              ].map((phase, i, arr) => (
                <React.Fragment key={phase.label}>
                  <span className="ef-step-chip">
                    <IconCheck size={11} />
                    {phase.label} · {phase.detail}
                  </span>
                  {i < arr.length - 1 && <span className="ef-step-sep" aria-hidden="true">/</span>}
                </React.Fragment>
              ))}
            </div>
          </div>

          <div className="ef-session-row">
            <div className="ef-session-times ef-mono">
              <span>
                <strong>Entry:</strong> {entryTime ? formatETTime(entryTime) : '—'}
              </span>
              {exitTime && (
                <span>
                  <strong>Exit:</strong> {formatETTime(exitTime)}
                </span>
              )}
            </div>
            <div className="ef-session-badges">
              <SessionBadge label="Found" session={sessionFound} />
              {sessionExited && <SessionBadge label="Exited" session={sessionExited} />}
            </div>
          </div>

          {meta.selection_rationale && (
            <div className="ef-rationale">{meta.selection_rationale}</div>
          )}
        </div>
      </article>

      {showChart && <SetupChartModal setup={signal} onClose={() => setShowChart(false)} />}
    </>
  );
};

/* ==========================================================================
   Main Dashboard Component
   ========================================================================== */

export type ExclusiveSection = 'live' | 'runners' | 'calendar' | 'telemetry' | 'analytics' | 'history' | 'export';

export interface ExclusiveSignalsDashboardProps {
  initialSection?: ExclusiveSection;
  sectionSyncNonce?: number;
  onSectionChange?: (section: ExclusiveSection) => void;
}

export const ExclusiveSignalsDashboard: React.FC<ExclusiveSignalsDashboardProps> = ({
  initialSection = 'live',
  sectionSyncNonce,
  onSectionChange,
}) => {
  const {
    signals,
    historySignals: rawHistorySignals,
    outcomes: rawOutcomes,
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
    refetch,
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
  } = useExclusiveSignals();

  const allNonWeekendOutcomes = React.useMemo(
    () => (rawOutcomes || []).filter((o) => !isWeekendTrade(o)),
    [rawOutcomes]
  );
  const outcomes = React.useMemo(
    () => allNonWeekendOutcomes.filter((o) => !isHiddenCalendarMonthTrade(o)),
    [allNonWeekendOutcomes]
  );
  const historySignals = React.useMemo(
    () => (rawHistorySignals || []).filter((s) => !isWeekendTrade(s)),
    [rawHistorySignals]
  );

  const [activeSection, setActiveSection] = useState<ExclusiveSection>(initialSection);

  useEffect(() => {
    setActiveSection(initialSection);
  }, [initialSection, sectionSyncNonce]);

  const handleSelectSection = (next: ExclusiveSection) => {
    setActiveSection(next);
    onSectionChange?.(next);
  };
  const [scanningMarket, setScanningMarket] = useState<'both' | 'forex' | 'futures'>('both');
  const [activeChartSetup, setActiveChartSetup] = useState<EdgeSetup | null>(null);
  const [resettingBaseline, setResettingBaseline] = useState(false);
  const [showResetModal, setShowResetModal] = useState(false);

  // CSV Export Filter State
  const [exportStartDate, setExportStartDate] = useState<string>('');
  const [exportEndDate, setExportEndDate] = useState<string>('');
  const [exportSinceReset, setExportSinceReset] = useState<boolean>(false);

  useEffect(() => {
    if (!showResetModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowResetModal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showResetModal]);

  const handleResetBaseline = async (action: 'set_baseline' | 'clear_baseline' | 'wipe_test_data' | 'reset_all') => {
    let msg = 'Are you sure you want to reset the analytics baseline to NOW? All performance metrics will calculate from this point forward.';
    if (action === 'clear_baseline') msg = 'Revert to All-Time history analytics baseline?';
    if (action === 'wipe_test_data' || action === 'reset_all') msg = 'PERMANENT RESET: This will permanently delete ALL trade setups, logs, and analytics for the Elite Fractal strategy. Are you sure you want to proceed?';
    if (!confirm(msg)) return;
    setResettingBaseline(true);
    try {
      const res = await resetAnalytics(action);
      alert(res?.message || 'Analytics updated successfully');
      setShowResetModal(false);
    } catch (err: any) {
      alert(err.message);
    } finally {
      setResettingBaseline(false);
    }
  };

  const handleSetPreset = (preset: 'today' | '7d' | '30d' | 'all') => {
    const now = new Date();
    const todayStr = now.toISOString().slice(0, 10);
    if (preset === 'today') {
      setExportStartDate(todayStr);
      setExportEndDate(todayStr);
    } else if (preset === '7d') {
      const past = new Date(now.getTime() - 7 * 86400000);
      setExportStartDate(past.toISOString().slice(0, 10));
      setExportEndDate(todayStr);
    } else if (preset === '30d') {
      const past = new Date(now.getTime() - 30 * 86400000);
      setExportStartDate(past.toISOString().slice(0, 10));
      setExportEndDate(todayStr);
    } else if (preset === 'all') {
      setExportStartDate('');
      setExportEndDate('');
    }
  };

  const handleOpenTelemetryChart = (t: StateMachineTelemetry) => {
    const existingSignal = signals.find(s => s.instrument === t.instrument) || historySignals.find(s => s.instrument === t.instrument);
    if (existingSignal) {
      setActiveChartSetup(existingSignal);
      return;
    }

    const isFx = t.instrument.includes('/') || ['EUR/USD', 'GBP/USD', 'USD/JPY', 'AUD/USD', 'USD/CAD', 'EUR/GBP', 'EUR/JPY', 'GBP/JPY'].includes(t.instrument);
    const mockSetup: EdgeSetup = {
      id: `telemetry_${t.instrument.replace(/[^a-zA-Z0-9]/g, '_')}_${Date.now()}`,
      instrument: t.instrument,
      market: isFx ? 'forex' : 'futures',
      bias: t.bias || 'short',
      killzone_origin: 'live',
      created_at: t.stateChangedAt || new Date().toISOString(),
      signal_state: t.phase === 'ENTRY_READY' ? 'awaiting_entry' : 'active',
      entry_zone_low: t.entryZoneLow || 0,
      entry_zone_high: t.entryZoneHigh || 0,
      entry_zone_mid: ((t.entryZoneLow || 0) + (t.entryZoneHigh || 0)) / 2 || 0,
      stop: t.stop || t.m15SwingHigh || 0,
      tp1: t.tp1 || 0,
      r_multiple_1: 2.0,
      conviction_score: t.convictionScore,
      strategy_id: 'elite_fractal',
      strategy_tier: 'elite',
      metadata: JSON.stringify({
        strategy: 'elite_fractal',
        phases: {
          bias: t.bias,
          h1POIType: t.h1PoiType,
          h1POILevel: t.h1PoiLevel,
          m15SwingHigh: t.m15SwingHigh,
          m15SwingLow: t.m15SwingLow,
          m1OCCount: t.m1OcCount
        },
        telemetryState: t.state,
        telemetryPhase: t.phase
      })
    };
    setActiveChartSetup(mockSetup);
  };

  const handleScan = async () => {
    try {
      const result = await triggerScan(scanningMarket);
      alert(result?.message || 'Scan complete');
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleToggleContinuousScan = async () => {
    const next = !continuousScanEnabled;
    if (!next && !confirm('Turn OFF Elite Fractal continuous scanning?\n\nNo new signals will be generated automatically. Open trades will still be tracked until they hit TP / SL / BE, and you can still run manual scans.')) return;
    try {
      await setContinuousScan(next);
    } catch (err: any) {
      alert(err.message);
    }
  };

  const hotInstruments  = telemetry.filter(t => t.phase === 'ENTRY_READY' || t.phase === 'VALIDATED');
  const coldInstruments = telemetry.filter(t => t.phase !== 'ENTRY_READY' && t.phase !== 'VALIDATED');
  const liveCount       = signals.filter(s => s.signal_state !== 'runner').length;
  const runnerCount     = signals.filter(s => s.signal_state === 'runner').length;

  return (
    <div className="ef-dashboard">
      {/* CLASSIFIED HEADER */}
      <header className="console-surface ef-header">
        <div className="ef-header-identity">
          <div className="ef-header-title-row">
            <span className="ef-header-emblem">
              <IconShield size={20} />
            </span>
            <div>
              <h2 className="ef-header-title">Elite Fractal — Classified Intel</h2>
              <p className="ef-header-subtitle">
                4-Timeframe Fractal Alignment · Long &amp; Short Setups · Super Admin Exclusive
              </p>
            </div>
          </div>
          <div className="ef-header-quarantine">
            <IconLock size={13} />
            <span>Quarantined from admins and client dashboards. Signals, calendar, and analytics are isolated to the Vault.</span>
          </div>
        </div>

        <div className="ef-header-controls">
          <select
            aria-label="Select scan market scope"
            className="console-select ef-market-select"
            value={scanningMarket}
            onChange={e => setScanningMarket(e.target.value as 'both' | 'forex' | 'futures')}
          >
            <option value="both">All Markets</option>
            <option value="forex">Forex Only</option>
            <option value="futures">Futures Only</option>
          </select>

          <button
            type="button"
            className="console-btn console-btn-vault"
            onClick={handleScan}
            disabled={scanning}
          >
            <IconBolt size={14} />
            {scanning ? 'Scanning...' : 'Run Elite Fractal Scan'}
          </button>

          <button
            type="button"
            className="console-btn"
            onClick={() => setShowResetModal(true)}
          >
            <IconSliders size={14} />
            Manage Baseline...
          </button>

          <div className="ef-autoscan-group">
            <div className="ef-autoscan-control">
              <button
                type="button"
                role="switch"
                aria-checked={continuousScanEnabled}
                aria-label="Toggle continuous auto-scan"
                className="console-switch"
                onClick={handleToggleContinuousScan}
                disabled={togglingContinuousScan}
                title={continuousScanEnabled ? 'Turn OFF continuous auto-scan' : 'Turn ON continuous auto-scan'}
              />
              <span className={`ef-autoscan-label${continuousScanEnabled ? ' is-on' : ''}`}>
                {togglingContinuousScan
                  ? 'Updating...'
                  : continuousScanEnabled ? 'Auto-Scan (5m): ON' : 'Auto-Scan: OFF'}
              </span>
            </div>
            {lastUpdated && (
              <div className="ef-sync-time ef-mono">
                Synced {new Date(lastUpdated).toLocaleTimeString()}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* ERROR BANNER — never let a backend outage silently look like missing data */}
      {error && (
        <div
          role="alert"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '12px',
            padding: '12px 16px',
            borderRadius: '10px',
            border: '1px solid rgba(239, 68, 68, 0.45)',
            background: 'rgba(127, 29, 29, 0.28)',
            color: '#fecaca',
            fontSize: '0.84rem',
          }}
        >
          <span>{error}</span>
          <button
            type="button"
            className="console-btn console-btn-sm"
            onClick={() => void refetch()}
          >
            Retry
          </button>
        </div>
      )}

      {/* SLEEK 1-ROW EXECUTIVE KPI RIBBON */}
      {analytics && (() => {
        const timestamps: number[] = [];
        const addTs = (v?: string | null) => {
          if (!v) return;
          const ms = new Date(v).getTime();
          if (Number.isFinite(ms)) timestamps.push(ms);
        };
        if (analytics.dateRange?.start) addTs(analytics.dateRange.start);
        if (analytics.dateRange?.end) addTs(analytics.dateRange.end);
        if (timestamps.length === 0) {
          outcomes.forEach(o => { addTs(o.time_signaled || o.created_at); addTs(o.time_exited || o.execution_time); });
          signals.forEach(s => addTs(s.created_at));
        }
        const minMs = timestamps.length > 0 ? Math.min(...timestamps) : null;
        const maxMs = timestamps.length > 0 ? Math.max(...timestamps) : null;
        const fmtShortDate = (ms: number) =>
          new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        const spanDays = minMs !== null && maxMs !== null ? Math.max(1, Math.round((maxMs - minMs) / 86_400_000) + 1) : null;
        const scopeTitle = analytics.scope === 'since_reset' && analytics.resetAt
          ? `Since Reset (${fmtShortDate(new Date(analytics.resetAt).getTime())})`
          : 'All-Time History';
        const windowDateText = minMs !== null && maxMs !== null
          ? `${fmtShortDate(minMs)} – ${fmtShortDate(maxMs)}${spanDays ? ` (${spanDays}d)` : ''}`
          : 'No closed history yet';
        const marketLabel = marketFilter === 'forex' ? 'Forex Only' : marketFilter === 'futures' ? 'Futures Only' : 'All Markets';
        const netRNum = Number(analytics.totalRMultiple || 0);

        return (
          <section className="ef-kpi-ribbon" aria-label="Strategy summary metrics">
            <div className="ef-kpi-cell">
              <span className="ef-kpi-label">Active</span>
              <span className="ef-kpi-value is-positive ef-mono">{analytics.activeSignals}</span>
              <span className="ef-kpi-sub">Live now</span>
            </div>

            <div className="ef-kpi-cell">
              <span className="ef-kpi-label">Win Rate</span>
              <span className="ef-kpi-value is-gold ef-mono">
                {analytics.winRate ? `${analytics.winRate}%` : '—'}
              </span>
              <span className="ef-kpi-sub">80/20 Gross R</span>
            </div>

            <div className="ef-kpi-cell">
              <span className="ef-kpi-label">Net Banked R</span>
              <span className={`ef-kpi-value ef-mono ${netRNum >= 0 ? 'is-positive' : 'is-negative'}`}>
                {analytics.totalRMultiple ? `${analytics.totalRMultiple}R` : '0.00R'}
              </span>
              <span className="ef-kpi-sub">Realized total</span>
            </div>

            <div className="ef-kpi-cell">
              <span className="ef-kpi-label">Profit Factor</span>
              <span className="ef-kpi-value is-vault ef-mono">
                {analytics.profitFactor ? analytics.profitFactor : '—'}
              </span>
              <span className="ef-kpi-sub">Gross ratio</span>
            </div>

            <div className="ef-kpi-cell">
              <span className="ef-kpi-label">Closed W/L</span>
              <span className="ef-kpi-value ef-mono">
                {analytics.winsCount}W / {analytics.lossesCount}L
              </span>
              <span className="ef-kpi-sub">{analytics.closedSignals} closed</span>
            </div>

            <div className="ef-kpi-cell">
              <span className="ef-kpi-label">Scope</span>
              <div className="ef-kpi-scope-row">
                <span className="console-badge is-vault">{scopeTitle}</span>
                <span className={`ef-market-pill ${marketFilter === 'forex' ? 'is-forex' : marketFilter === 'futures' ? 'is-futures' : ''}`}>
                  {marketLabel}
                </span>
              </div>
              <span className="ef-kpi-sub ef-mono">{windowDateText}</span>
            </div>
          </section>
        );
      })()}

      {/* SECTION TABS */}
      <div className="ef-tabs-bar" role="tablist" aria-label="Classified intel sections">
        {[
          { id: 'live',      label: 'Live Signals',       count: liveCount,             icon: <IconBolt size={14} /> },
          { id: 'runners',   label: 'Runners',            count: runnerCount,           icon: <IconRunner size={14} />, isRunnerTab: true },
          { id: 'telemetry', label: 'Criteria & Stages',  count: telemetry.length,      icon: <IconActivity size={14} /> },
          { id: 'calendar',  label: 'Calendar',           count: outcomes.length,       icon: <IconCalendar size={14} /> },
          { id: 'analytics', label: 'Analytics',          count: null,                  icon: <IconBarChart size={14} /> },
          { id: 'history',   label: 'History',            count: historySignals.length, icon: <IconHistory size={14} /> },
          { id: 'export',    label: 'Export (CSV)',       count: null,                  icon: <IconDownload size={14} /> }
        ].map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeSection === tab.id}
            className={`ef-tab-btn${tab.isRunnerTab ? ' is-runner-tab' : ''}`}
            onClick={() => handleSelectSection(tab.id as ExclusiveSection)}
          >
            {tab.icon}
            <span>{tab.label}</span>
            {tab.count !== null && (
              <span className="ef-tab-count ef-mono">{tab.count}</span>
            )}
          </button>
        ))}
      </div>

      {/* LIVE SIGNALS (active / awaiting_entry only — NOT runners) */}
      {activeSection === 'live' && (() => {
        const activeSignals = signals.filter(s => s.signal_state !== 'runner');
        const fxSignals  = activeSignals.filter(s => s.market === 'forex');
        const futSignals = activeSignals.filter(s => s.market === 'futures');
        return (
          <div className="ef-signals-stack" role="tabpanel" aria-label="Live Signals">
            {/* Compact clickable 4-Stage Setup Criteria strip */}
            <div className="ef-stage-strip">
              <div className="ef-stage-strip-phases">
                {PHASE_PIPELINE.map((p, idx, arr) => {
                  const count =
                    p.phase === 'SCANNING' ? phaseCount.scanning :
                    p.phase === 'CANDIDATE' ? phaseCount.candidate :
                    p.phase === 'VALIDATED' ? phaseCount.validated :
                    phaseCount.entryReady;
                  const mod = getPhaseModifier(p.phase);
                  return (
                    <React.Fragment key={p.phase}>
                      <button
                        type="button"
                        className={`ef-stage-pill ${mod}${count > 0 ? ' is-active' : ''}`}
                        onClick={() => handleSelectSection('telemetry')}
                        title={`View ${p.label} instruments and POI criteria`}
                      >
                        <span className="ef-stage-pill-step">{p.step}</span>
                        <span className="ef-stage-pill-label">{p.label}</span>
                        <span className="ef-stage-pill-count ef-mono">{count}</span>
                      </button>
                      {idx < arr.length - 1 && (
                        <span className="ef-pipeline-arrow" aria-hidden="true">
                          <IconChevronRight size={13} />
                        </span>
                      )}
                    </React.Fragment>
                  );
                })}
                {phaseCount.rejected > 0 && (
                  <button
                    type="button"
                    className="ef-stage-pill is-rejected is-active"
                    onClick={() => handleSelectSection('telemetry')}
                    title="View filtered/rejected instruments"
                  >
                    <span className="ef-stage-pill-label">Rejected</span>
                    <span className="ef-stage-pill-count ef-mono">{phaseCount.rejected}</span>
                  </button>
                )}
              </div>
              <button
                type="button"
                className="console-btn console-btn-sm ef-stage-strip-cta"
                onClick={() => handleSelectSection('telemetry')}
              >
                <IconActivity size={13} />
                <span>Inspect Criteria &amp; Charts</span>
                <IconChevronRight size={13} />
              </button>
            </div>

            {loading ? (
              <div className="ef-empty-state">
                <div className="ef-empty-title">Loading exclusive signals...</div>
              </div>
            ) : activeSignals.length === 0 ? (
              <div className="ef-empty-state">
                <span className="ef-empty-icon"><IconShield size={20} /></span>
                <div className="ef-empty-title">No active exclusive signals</div>
                <div className="ef-empty-desc">
                  Run an Elite Fractal scan to generate signals, or inspect which pairs are building H1 POI, M15, M5, or M1 setup criteria right now.
                </div>
                <button
                  type="button"
                  className="console-btn console-btn-vault console-btn-sm"
                  style={{ marginTop: '6px' }}
                  onClick={() => handleSelectSection('telemetry')}
                >
                  <IconActivity size={13} />
                  <span>View Live Setup Criteria &amp; Charts</span>
                </button>
              </div>
            ) : (
              <div className="ef-signals-stack">
                {futSignals.length > 0 && (
                  <section className="ef-market-group">
                    <div className="ef-market-group-header">
                      <span className="ef-market-group-title is-futures">
                        <span className="ef-market-dot is-futures" />
                        Futures Signals
                      </span>
                      <span className="ef-market-pill is-futures ef-mono">{futSignals.length}</span>
                    </div>
                    <div className="ef-signals-grid">
                      {futSignals.map(signal => (
                        <ExclusiveSignalCard key={signal.id} signal={signal} onDismiss={dismissSignal} />
                      ))}
                    </div>
                  </section>
                )}

                {fxSignals.length > 0 && (
                  <section className="ef-market-group">
                    <div className="ef-market-group-header">
                      <span className="ef-market-group-title is-forex">
                        <span className="ef-market-dot is-forex" />
                        Forex Signals
                      </span>
                      <span className="ef-market-pill is-forex ef-mono">{fxSignals.length}</span>
                    </div>
                    <div className="ef-signals-grid">
                      {fxSignals.map(signal => (
                        <ExclusiveSignalCard key={signal.id} signal={signal} onDismiss={dismissSignal} />
                      ))}
                    </div>
                  </section>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* RUNNERS TAB — Signals that hit TP1 and are riding towards TP2 */}
      {activeSection === 'runners' && (() => {
        const runnerSignals = signals.filter(s => s.signal_state === 'runner');
        const fxRunners  = runnerSignals.filter(s => s.market === 'forex');
        const futRunners = runnerSignals.filter(s => s.market === 'futures');
        return (
          <div className="ef-signals-stack" role="tabpanel" aria-label="Runners">
            <div className="ef-info-banner is-runner">
              <div className="ef-info-banner-main">
                <span className="ef-info-banner-icon"><IconRunner size={16} /></span>
                <div>
                  <div className="ef-info-banner-title">Runner Portfolio — TP1 Banked · Riding TP2</div>
                  <div className="ef-info-banner-desc">
                    These setups have hit TP1 (+2R) with stops locked at break-even. The scanner remains free to find fresh setups on these instruments.
                  </div>
                </div>
              </div>
              <span className="console-badge is-warning ef-mono">{runnerSignals.length} active</span>
            </div>

            {runnerSignals.length === 0 ? (
              <div className="ef-empty-state">
                <span className="ef-empty-icon"><IconRunner size={20} /></span>
                <div className="ef-empty-title">No runner signals</div>
                <div className="ef-empty-desc">
                  Runners appear here when active signals hit TP1 (+2R) and move their stop to break-even while targeting TP2 (+3.0R).
                </div>
              </div>
            ) : (
              <>
                {futRunners.length > 0 && (
                  <section className="ef-market-group">
                    <div className="ef-market-group-header">
                      <span className="ef-market-group-title is-futures">
                        <span className="ef-market-dot is-futures" />
                        Futures Runners
                      </span>
                      <span className="ef-market-pill is-futures ef-mono">{futRunners.length}</span>
                    </div>
                    <div className="ef-signals-grid">
                      {futRunners.map(signal => (
                        <ExclusiveSignalCard key={signal.id} signal={signal} onDismiss={dismissSignal} isRunner />
                      ))}
                    </div>
                  </section>
                )}

                {fxRunners.length > 0 && (
                  <section className="ef-market-group">
                    <div className="ef-market-group-header">
                      <span className="ef-market-group-title is-forex">
                        <span className="ef-market-dot is-forex" />
                        Forex Runners
                      </span>
                      <span className="ef-market-pill is-forex ef-mono">{fxRunners.length}</span>
                    </div>
                    <div className="ef-signals-grid">
                      {fxRunners.map(signal => (
                        <ExclusiveSignalCard key={signal.id} signal={signal} onDismiss={dismissSignal} isRunner />
                      ))}
                    </div>
                  </section>
                )}
              </>
            )}
          </div>
        );
      })()}

      {/* CALENDAR SECTION */}
      {activeSection === 'calendar' && (
        <div className="ef-calendar-stack" role="tabpanel" aria-label="Performance Calendar">
          <div className="ef-info-banner">
            <div className="ef-info-banner-main">
              <span className="ef-info-banner-icon"><IconCalendar size={16} /></span>
              <div>
                <div className="ef-info-banner-title">Manna Elite (Elite Fractal) Performance Calendar</div>
                <div className="ef-info-banner-desc">
                  Daily trading session breakdown, Forex vs. Futures journaling, R-multiples, and verified prop-grade audit for Super Admin.
                </div>
              </div>
            </div>
            <div className="ef-calendar-counts">
              <span className="ef-market-pill is-forex ef-mono">
                Forex: {outcomes.filter(o => o.market === 'forex' || o.instrument?.includes('/')).length}
              </span>
              <span className="ef-market-pill is-futures ef-mono">
                Futures: {outcomes.filter(o => !(o.market === 'forex' || o.instrument?.includes('/'))).length}
              </span>
              <span className="console-badge is-success ef-mono">
                Total: {outcomes.length}
              </span>
            </div>
          </div>

          <div
            className="console-surface-inset"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px',
              padding: '11px 14px',
              borderRadius: '10px',
              border: '1px solid rgba(179, 136, 255, 0.22)',
              background: 'rgba(17, 10, 31, 0.8)',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
              <span style={{ fontSize: '0.8rem', fontWeight: 700, color: '#f3effb' }}>
                Live Prop-Firm Execution Guards (Elite Fractal Only)
              </span>
              <span style={{ fontSize: '0.73rem', color: '#9e93b8' }}>
                Optional live protections: pause new entries around CPI/NFP/FOMC releases or auto-close Futures at 4:05 PM ET.
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
              <button
                type="button"
                className={`console-btn console-btn-sm ${propGuards.newsBlackoutEnabled ? 'console-btn-vault' : ''}`}
                disabled={savingPropGuards}
                onClick={() => updatePropGuards({ newsBlackoutEnabled: !propGuards.newsBlackoutEnabled })}
                title="Pause new Elite Fractal signals within ±15 minutes of official CPI, NFP, or FOMC releases"
              >
                News Blackout (±{propGuards.newsWindowMinutes}m): {propGuards.newsBlackoutEnabled ? 'ON' : 'OFF'}
              </button>
              <button
                type="button"
                className={`console-btn console-btn-sm ${propGuards.futuresFlattenEnabled ? 'console-btn-success' : ''}`}
                disabled={savingPropGuards}
                onClick={() => updatePropGuards({ futuresFlattenEnabled: !propGuards.futuresFlattenEnabled })}
                title="Automatically close open Futures positions between 4:05 PM and 5:59 PM ET for prop-firm daily close rules"
              >
                4:05 PM ET Futures Flatten: {propGuards.futuresFlattenEnabled ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>

          {archiveLoading && outcomes.length === 0 ? (
            <div className="ef-empty-state">
              <div className="ef-empty-title">Loading Elite Fractal calendar data...</div>
            </div>
          ) : (
            <ExpandableCalendar
              outcomes={outcomes}
              strategyFilter="elite_fractal"
              marketFilter={marketFilter}
              onMarketFilterChange={setMarketFilter}
              enableStyleToggle={false}
              defaultExitProfile="all_2r"
              defaultSelectedDegrees={[]}
              defaultApplyScalpRules={true}
              defaultIncludeFees={true}
              showDailyTradeCount={true}
              consoleTheme={true}
              defaultExpanded={true}
              enablePropSimulator={true}
              propSimulatorLabel="Elite Fractal"
              propSimulatorOutcomes={allNonWeekendOutcomes}
              assetPerfOutcomes={allNonWeekendOutcomes}
            />
          )}
        </div>
      )}

      {/* TELEMETRY (Phase Pipeline lives cleanly here) */}
      {activeSection === 'telemetry' && (
        <div className="ef-telemetry-stack" role="tabpanel" aria-label="Telemetry">
          <section className="console-surface ef-pipeline-surface">
            <div className="ef-pipeline-header">
              <div>
                <h3 className="console-surface-title">Live State Machine Pipeline</h3>
                <p className="console-surface-desc">
                  Click any instrument card or Live Chart to inspect H1, M15, M5, and M1 candles and verify state progression.
                </p>
              </div>
              <span className="console-badge is-success">
                <span className="console-badge-dot" />
                Live Feeds Connected
              </span>
            </div>

            <div className="ef-pipeline-grid">
              {PHASE_PIPELINE.map((p, idx, arr) => {
                const count =
                  p.phase === 'SCANNING' ? phaseCount.scanning :
                  p.phase === 'CANDIDATE' ? phaseCount.candidate :
                  p.phase === 'VALIDATED' ? phaseCount.validated :
                  phaseCount.entryReady;
                return (
                  <React.Fragment key={p.phase}>
                    <PhaseCard
                      phase={p.phase}
                      step={p.step}
                      label={p.label}
                      count={count}
                      active={count > 0}
                    />
                    {idx < arr.length - 1 && (
                      <span className="ef-pipeline-arrow" aria-hidden="true">
                        <IconChevronRight size={16} />
                      </span>
                    )}
                  </React.Fragment>
                );
              })}
              {phaseCount.rejected > 0 && (
                <PhaseCard
                  phase="REJECTED"
                  step="Filtered"
                  label="Rejected"
                  count={phaseCount.rejected}
                  active={false}
                />
              )}
            </div>
          </section>

          {hotInstruments.length > 0 && (
            <section>
              <div className="ef-section-heading is-hot">
                <IconBolt size={14} />
                <span>Hot — Entry Ready / Validated ({hotInstruments.length})</span>
              </div>
              <div className="ef-telemetry-grid">
                {hotInstruments.map(t => (
                  <InstrumentTelemetryCard
                    key={t.instrument}
                    t={t}
                    onViewChart={handleOpenTelemetryChart}
                  />
                ))}
              </div>
            </section>
          )}

          <section>
            <div className="ef-section-heading">
              <IconActivity size={14} />
              <span>All Instruments ({coldInstruments.length})</span>
            </div>
            {coldInstruments.length === 0 && telemetry.length === 0 ? (
              <div className="ef-empty-state">
                <span className="ef-empty-icon"><IconActivity size={20} /></span>
                <div className="ef-empty-title">No telemetry data yet</div>
                <div className="ef-empty-desc">
                  Continuous scanner runs every 5 minutes, or trigger a manual Elite Fractal scan above.
                </div>
              </div>
            ) : (
              <div className="ef-telemetry-grid">
                {coldInstruments.map(t => (
                  <InstrumentTelemetryCard
                    key={t.instrument}
                    t={t}
                    onViewChart={handleOpenTelemetryChart}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* DEDICATED ANALYTICS SECTION */}
      {activeSection === 'analytics' && (
        <div className="ef-analytics-stack" role="tabpanel" aria-label="Analytics">
          {/* Quarantine Notice, Scope Filters & Single Baseline Trigger */}
          <section className="console-surface ef-analytics-bar">
            <div>
              <h3 className="console-surface-title">Segregated Strategy Analytics &amp; Baseline Controls</h3>
              <p className="console-surface-desc">
                Computed exclusively from <code className="console-table-code">superadmin_edge_setups</code> and isolated from public dashboards and standard admin reports.
              </p>
              <div className="ef-analytics-meta">
                <span>
                  Baseline:{' '}
                  <strong className="ef-mono">
                    {analytics?.resetAt ? formatETTime(analytics.resetAt) : 'All-Time History'}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Scope:{' '}
                  <strong>{analyticsScope === 'baseline' ? 'Since Baseline Reset' : 'All-Time'}</strong>
                </span>
              </div>
            </div>

            <div className="ef-analytics-controls">
              <div className="console-segmented" role="group" aria-label="Filter analytics by market">
                <button
                  type="button"
                  className={`console-segmented-btn${marketFilter === 'all' ? ' is-active' : ''}`}
                  onClick={() => setMarketFilter('all')}
                >
                  All Markets
                </button>
                <button
                  type="button"
                  className={`console-segmented-btn${marketFilter === 'forex' ? ' is-active is-vault' : ''}`}
                  onClick={() => setMarketFilter('forex')}
                >
                  Forex
                </button>
                <button
                  type="button"
                  className={`console-segmented-btn${marketFilter === 'futures' ? ' is-active is-gold' : ''}`}
                  onClick={() => setMarketFilter('futures')}
                >
                  Futures
                </button>
              </div>

              <div className="console-segmented" role="group" aria-label="Filter analytics by scope">
                <button
                  type="button"
                  className={`console-segmented-btn${analyticsScope === 'baseline' ? ' is-active is-vault' : ''}`}
                  onClick={() => setAnalyticsScope('baseline')}
                >
                  Since Reset
                </button>
                <button
                  type="button"
                  className={`console-segmented-btn${analyticsScope === 'all_time' ? ' is-active is-vault' : ''}`}
                  onClick={() => setAnalyticsScope('all_time')}
                >
                  All-Time
                </button>
              </div>

              <button
                type="button"
                className="console-btn"
                onClick={() => setShowResetModal(true)}
                disabled={resettingBaseline}
              >
                <IconSliders size={14} />
                Manage Baseline...
              </button>
            </div>
          </section>

          {/* Deep-Dive Excursion & Signal Quality KPIs (non-duplicate complement to top ribbon) */}
          <section className="ef-deep-kpi-grid" aria-label="Excursion and quality metrics">
            <div className="ef-deep-kpi-card">
              <span className="ef-deep-kpi-label">Avg MAE (Adverse Excursion)</span>
              <span className="ef-deep-kpi-value is-danger ef-mono">
                {analytics?.avgMAE ? `${analytics.avgMAE}R` : '—'}
              </span>
              <span className="ef-deep-kpi-desc">
                Average worst adverse price deviation against entry before resolution.
              </span>
            </div>

            <div className="ef-deep-kpi-card">
              <span className="ef-deep-kpi-label">Avg MFE (Favorable Excursion)</span>
              <span className="ef-deep-kpi-value is-success ef-mono">
                {analytics?.avgMFE ? `${analytics.avgMFE}R` : '—'}
              </span>
              <span className="ef-deep-kpi-desc">
                Average peak favorable profit expansion reached during setup lifespan.
              </span>
            </div>

            <div className="ef-deep-kpi-card">
              <span className="ef-deep-kpi-label">Avg Conviction</span>
              <span className="ef-deep-kpi-value is-vault ef-mono">
                {analytics?.avgConviction ? `${analytics.avgConviction}%` : '—'}
              </span>
              <span className="ef-deep-kpi-desc">
                Mean 4-timeframe alignment score across generated signals in scope.
              </span>
            </div>

            <div className="ef-deep-kpi-card">
              <span className="ef-deep-kpi-label">Total Setups Generated</span>
              <span className="ef-deep-kpi-value ef-mono">
                {analytics?.totalSignals ?? 0}
              </span>
              <span className="ef-deep-kpi-desc">
                {analytics?.activeSignals ?? 0} active · {analytics?.closedSignals ?? 0} closed ({analytics?.breakevenCount ?? 0} BE).
              </span>
            </div>
          </section>

          {/* FOREX VS FUTURES HEAD-TO-HEAD COMPARISON */}
          <section className="console-surface">
            <div className="console-surface-header">
              <div>
                <h3 className="console-surface-title">Forex vs. Futures Head-to-Head Comparison</h3>
                <p className="console-surface-desc">
                  Manna Elite (Trade Sentinel Elite Framework) performance segmented by asset class.
                </p>
              </div>
              <div className="ef-calendar-counts">
                <span className="ef-market-pill is-forex">Forex · 8 Pairs</span>
                <span className="ef-market-pill is-futures">Futures · 7 Contracts</span>
              </div>
            </div>

            <div className="ef-h2h-grid">
              {/* FOREX PANEL (Vault Violet) */}
              <div className="ef-h2h-panel is-forex">
                <div className="ef-h2h-header">
                  <span className="ef-h2h-title is-forex">
                    <span className="ef-market-dot is-forex" />
                    Forex Currencies
                  </span>
                  <span className="ef-h2h-pairs ef-mono">EUR/USD, GBP/USD, USD/JPY...</span>
                </div>

                <div className="ef-h2h-metrics">
                  <div className="ef-h2h-stat">
                    <span className="ef-h2h-stat-k">Win Rate</span>
                    <span className="ef-h2h-stat-v is-forex ef-mono">
                      {analytics?.byMarket?.forex?.winRate ? `${analytics.byMarket.forex.winRate}%` : '—'}
                    </span>
                    <span className="ef-h2h-stat-sub ef-mono">
                      {analytics?.byMarket?.forex?.winsCount || 0}W · {analytics?.byMarket?.forex?.lossesCount || 0}L
                    </span>
                  </div>

                  <div className="ef-h2h-stat">
                    <span className="ef-h2h-stat-k">Realized R</span>
                    <span className={`ef-h2h-stat-v ef-mono ${Number(analytics?.byMarket?.forex?.totalRMultiple || 0) >= 0 ? 'is-positive' : 'is-negative'}`}>
                      {analytics?.byMarket?.forex?.totalRMultiple ? `${analytics.byMarket.forex.totalRMultiple}R` : '0.00R'}
                    </span>
                    <span className="ef-h2h-stat-sub ef-mono">
                      PF: {analytics?.byMarket?.forex?.profitFactor || '—'}
                    </span>
                  </div>

                  <div className="ef-h2h-stat">
                    <span className="ef-h2h-stat-k">Total Setups</span>
                    <span className="ef-h2h-stat-v ef-mono">
                      {analytics?.byMarket?.forex?.totalSignals || 0}
                    </span>
                    <span className="ef-h2h-stat-sub ef-mono">
                      Active: {analytics?.byMarket?.forex?.activeSignals || 0} · Closed: {analytics?.byMarket?.forex?.closedSignals || 0}
                    </span>
                  </div>

                  <div className="ef-h2h-stat">
                    <span className="ef-h2h-stat-k">MAE / MFE</span>
                    <span className="ef-h2h-stat-v ef-mono">
                      {analytics?.byMarket?.forex?.avgMAE || '—'}R / {analytics?.byMarket?.forex?.avgMFE || '—'}R
                    </span>
                    <span className="ef-h2h-stat-sub ef-mono">
                      Avg Conv: {analytics?.byMarket?.forex?.avgConviction || '—'}%
                    </span>
                  </div>
                </div>
              </div>

              {/* FUTURES PANEL (Champagne Gold) */}
              <div className="ef-h2h-panel is-futures">
                <div className="ef-h2h-header">
                  <span className="ef-h2h-title is-futures">
                    <span className="ef-market-dot is-futures" />
                    Futures Contracts
                  </span>
                  <span className="ef-h2h-pairs ef-mono">ES, NQ, YM, RTY, GC, CL, ZN</span>
                </div>

                <div className="ef-h2h-metrics">
                  <div className="ef-h2h-stat">
                    <span className="ef-h2h-stat-k">Win Rate</span>
                    <span className="ef-h2h-stat-v is-futures ef-mono">
                      {analytics?.byMarket?.futures?.winRate ? `${analytics.byMarket.futures.winRate}%` : '—'}
                    </span>
                    <span className="ef-h2h-stat-sub ef-mono">
                      {analytics?.byMarket?.futures?.winsCount || 0}W · {analytics?.byMarket?.futures?.lossesCount || 0}L
                    </span>
                  </div>

                  <div className="ef-h2h-stat">
                    <span className="ef-h2h-stat-k">Realized R</span>
                    <span className={`ef-h2h-stat-v ef-mono ${Number(analytics?.byMarket?.futures?.totalRMultiple || 0) >= 0 ? 'is-positive' : 'is-negative'}`}>
                      {analytics?.byMarket?.futures?.totalRMultiple ? `${analytics.byMarket.futures.totalRMultiple}R` : '0.00R'}
                    </span>
                    <span className="ef-h2h-stat-sub ef-mono">
                      PF: {analytics?.byMarket?.futures?.profitFactor || '—'}
                    </span>
                  </div>

                  <div className="ef-h2h-stat">
                    <span className="ef-h2h-stat-k">Total Setups</span>
                    <span className="ef-h2h-stat-v ef-mono">
                      {analytics?.byMarket?.futures?.totalSignals || 0}
                    </span>
                    <span className="ef-h2h-stat-sub ef-mono">
                      Active: {analytics?.byMarket?.futures?.activeSignals || 0} · Closed: {analytics?.byMarket?.futures?.closedSignals || 0}
                    </span>
                  </div>

                  <div className="ef-h2h-stat">
                    <span className="ef-h2h-stat-k">MAE / MFE</span>
                    <span className="ef-h2h-stat-v ef-mono">
                      {analytics?.byMarket?.futures?.avgMAE || '—'}R / {analytics?.byMarket?.futures?.avgMFE || '—'}R
                    </span>
                    <span className="ef-h2h-stat-sub ef-mono">
                      Avg Conv: {analytics?.byMarket?.futures?.avgConviction || '—'}%
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Performance by Instrument Table */}
          <section className="console-surface">
            <div className="console-surface-header">
              <div>
                <h3 className="console-surface-title" id="ef-inst-table-title">
                  Performance Breakdown by Instrument {marketFilter !== 'all' ? `(${marketFilter.toUpperCase()} Only)` : ''}
                </h3>
              </div>
            </div>

            {!analytics?.byInstrument || Object.keys(analytics.byInstrument).length === 0 ? (
              <div className="ef-empty-desc">No instrument records available yet.</div>
            ) : (
              <div className="console-table-wrap" tabIndex={0} role="region" aria-labelledby="ef-inst-table-title">
                <table className="console-table">
                  <thead>
                    <tr>
                      <th>Instrument</th>
                      <th>Market</th>
                      <th className="is-num">Total Setups</th>
                      <th className="is-num">Active</th>
                      <th className="is-num">Wins (TP1/TP2)</th>
                      <th className="is-num">Losses (SL)</th>
                      <th className="is-num">Win Rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(analytics.byInstrument)
                      .filter(([inst, data]: [string, InstrumentAnalytics]) => {
                        if (marketFilter === 'all') return true;
                        const isFx = data.market === 'forex' || inst.includes('/');
                        return marketFilter === 'forex' ? isFx : !isFx;
                      })
                      .map(([inst, data]: [string, InstrumentAnalytics]) => {
                        const isFx = data.market === 'forex' || inst.includes('/');
                        return (
                          <tr key={inst}>
                            <td className="ef-mono" style={{ fontWeight: 700 }}>{inst}</td>
                            <td>
                              <span className={`ef-market-pill ${isFx ? 'is-forex' : 'is-futures'}`}>
                                {isFx ? 'FOREX' : 'FUTURES'}
                              </span>
                            </td>
                            <td className="is-num">{data.total}</td>
                            <td className="is-num" style={{ color: 'var(--op-green-bright)' }}>{data.active}</td>
                            <td className="is-num" style={{ color: 'var(--op-green-bright)', fontWeight: 700 }}>{data.wins}</td>
                            <td className="is-num" style={{ color: 'var(--op-red-soft)' }}>{data.losses}</td>
                            <td className="is-num" style={{ color: data.winRate ? 'var(--ef-futures-text)' : 'var(--console-text-muted)', fontWeight: 700 }}>
                              {data.winRate ? `${data.winRate}%` : '—'}
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Performance by Killzone Session Table */}
          <section className="console-surface">
            <div className="console-surface-header">
              <div>
                <h3 className="console-surface-title" id="ef-kz-table-title">
                  Performance Breakdown by Session / Killzone
                </h3>
              </div>
            </div>

            {!analytics?.byKillzone || Object.keys(analytics.byKillzone).length === 0 ? (
              <div className="ef-empty-desc">No session records available yet.</div>
            ) : (
              <div className="console-table-wrap" tabIndex={0} role="region" aria-labelledby="ef-kz-table-title">
                <table className="console-table">
                  <thead>
                    <tr>
                      <th>Killzone</th>
                      <th className="is-num">Total Setups</th>
                      <th className="is-num">Active</th>
                      <th className="is-num">Wins</th>
                      <th className="is-num">Losses</th>
                      <th className="is-num">Win Rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(analytics.byKillzone).map(([kz, data]: [string, InstrumentAnalytics]) => (
                      <tr key={kz}>
                        <td style={{ fontWeight: 700, textTransform: 'uppercase', color: 'var(--ef-forex-text)' }}>
                          {kz.replace('_', ' ')}
                        </td>
                        <td className="is-num">{data.total}</td>
                        <td className="is-num" style={{ color: 'var(--op-green-bright)' }}>{data.active}</td>
                        <td className="is-num" style={{ color: 'var(--op-green-bright)', fontWeight: 700 }}>{data.wins}</td>
                        <td className="is-num" style={{ color: 'var(--op-red-soft)' }}>{data.losses}</td>
                        <td className="is-num" style={{ color: data.winRate ? 'var(--ef-futures-text)' : 'var(--console-text-muted)', fontWeight: 700 }}>
                          {data.winRate ? `${data.winRate}%` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* HISTORY TABLE */}
      {activeSection === 'history' && (
        <section className="console-surface" role="tabpanel" aria-label="Signal History">
          <div className="console-surface-header">
            <div>
              <h3 className="console-surface-title" id="ef-history-table-title">Resolved Signal History</h3>
              <p className="console-surface-desc">
                Complete audit trail of closed Elite Fractal setups with execution levels and outcome classification.
              </p>
            </div>
            <span className="console-badge ef-mono">{historySignals.length} records</span>
          </div>

          {historySignals.length === 0 ? (
            <div className="ef-empty-state">
              <span className="ef-empty-icon"><IconHistory size={20} /></span>
              <div className="ef-empty-title">No historical signals yet</div>
              <div className="ef-empty-desc">Completed and resolved setups will appear here automatically.</div>
            </div>
          ) : (
            <div className="console-table-wrap" tabIndex={0} role="region" aria-labelledby="ef-history-table-title">
              <table className="console-table">
                <thead>
                  <tr>
                    <th>Trade ID</th>
                    <th>Instrument</th>
                    <th>Market</th>
                    <th>Outcome</th>
                    <th>State</th>
                    <th className="is-num">Entry</th>
                    <th className="is-num">Stop</th>
                    <th className="is-num">TP1</th>
                    <th className="is-num">TP2</th>
                    <th>Resolved</th>
                    <th className="is-num">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {historySignals.map(signal => {
                    const meta = (() => { try { return JSON.parse(signal.metadata || '{}'); } catch { return {}; } })();
                    const outcome = meta.outcome_type || signal.invalidation_reason || signal.signal_state;
                    const isTp2 = outcome === 'tp2_hit';
                    const isTp1 = outcome === 'tp1_hit';
                    const isBe = outcome === 'be_hit';
                    const isSl = outcome === 'sl_hit' || String(outcome).includes('sl') || String(outcome).includes('stop');
                    const isFx = signal.market === 'forex' || signal.instrument?.includes('/');

                    return (
                      <tr key={signal.id}>
                        <td>
                          <span className="ef-trade-id ef-mono">{formatTradeId(signal.id)}</span>
                        </td>
                        <td className="ef-mono" style={{ fontWeight: 700 }}>{signal.instrument}</td>
                        <td>
                          <span className={`ef-market-pill ${isFx ? 'is-forex' : 'is-futures'}`}>
                            {isFx ? 'FOREX' : 'FUTURES'}
                          </span>
                        </td>
                        <td>
                          {isTp2 ? (
                            <span className="console-badge is-success ef-mono">
                              TP2 HIT (+{signal.realized_r !== null && signal.realized_r !== undefined ? signal.realized_r.toFixed(2) : '2.20'}R)
                            </span>
                          ) : isTp1 ? (
                            <span className="console-badge is-success ef-mono">
                              TP1 HIT (+{signal.realized_r !== null && signal.realized_r !== undefined ? signal.realized_r.toFixed(2) : '1.60'}R)
                            </span>
                          ) : isBe ? (
                            <span className="console-badge is-info ef-mono">
                              BREAK EVEN (0.0R)
                            </span>
                          ) : isSl ? (
                            <span className="console-badge is-danger ef-mono">
                              STOP LOSS (-1.0R)
                            </span>
                          ) : (
                            <span className="console-badge">—</span>
                          )}
                        </td>
                        <td>
                          <span className={`console-badge ${signal.signal_state === 'resolved' ? 'is-success' : 'is-danger'}`}>
                            {(signal.signal_state || '').toUpperCase()}
                          </span>
                        </td>
                        <td className="is-num">{fmtPrice(signal.entry_price_recorded || signal.entry_zone_mid, signal.market)}</td>
                        <td className="is-num" style={{ color: 'var(--op-red-soft)' }}>{fmtPrice(signal.stop, signal.market)}</td>
                        <td className="is-num" style={{ color: 'var(--op-green-bright)' }}>{fmtPrice(signal.tp1, signal.market)}</td>
                        <td className="is-num" style={{ color: 'var(--op-green-bright)' }}>{fmtPrice(signal.tp2, signal.market)}</td>
                        <td className="ef-mono" style={{ fontSize: '0.75rem', color: 'var(--console-text-muted)', whiteSpace: 'nowrap' }}>
                          {signal.resolved_at ? formatETTime(signal.resolved_at) : '—'}
                        </td>
                        <td className="is-num">
                          <button
                            type="button"
                            className="console-btn console-btn-sm"
                            onClick={() => setActiveChartSetup(signal)}
                          >
                            <IconChart size={13} />
                            View Chart
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* EXPORT LOGS (CSV) SECTION */}
      {activeSection === 'export' && (
        <div className="ef-export-stack" role="tabpanel" aria-label="Export CSV Logs">
          <section className="console-surface">
            <div className="console-surface-header">
              <div>
                <h3 className="console-surface-title">Elite Fractal Institutional Trade Log Export (CSV)</h3>
                <p className="console-surface-desc">
                  Export complete institutional audit logs for Elite Fractal setups, including execution timestamps, fill prices, initial and trailing stops, TP1, TP2, realized R, MAE, MFE, holding duration, and 4TF state progression data.
                </p>
              </div>
            </div>

            <div className="ef-export-form">
              <div className="console-field">
                <span className="console-label">Quick Range Presets</span>
                <div className="ef-presets-row">
                  {[
                    { id: 'today', label: 'Today' },
                    { id: '7d',    label: 'Last 7 Days' },
                    { id: '30d',   label: 'Last 30 Days' },
                    { id: 'all',   label: 'All Time' }
                  ].map(p => (
                    <button
                      key={p.id}
                      type="button"
                      className="console-btn console-btn-sm"
                      onClick={() => handleSetPreset(p.id as 'today' | '7d' | '30d' | 'all')}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="ef-date-grid">
                <label className="console-field">
                  <span className="console-label">Start Date (UTC)</span>
                  <input
                    type="date"
                    className="console-input ef-mono"
                    value={exportStartDate}
                    onChange={e => setExportStartDate(e.target.value)}
                  />
                </label>

                <label className="console-field">
                  <span className="console-label">End Date (UTC)</span>
                  <input
                    type="date"
                    className="console-input ef-mono"
                    value={exportEndDate}
                    onChange={e => setExportEndDate(e.target.value)}
                  />
                </label>
              </div>

              {analytics?.resetAt && (
                <label className="ef-checkbox-row">
                  <input
                    type="checkbox"
                    checked={exportSinceReset}
                    onChange={e => setExportSinceReset(e.target.checked)}
                  />
                  <span>
                    Only export setups logged since baseline reset (
                    <span className="ef-mono">{formatETTime(analytics.resetAt)}</span>)
                  </span>
                </label>
              )}

              <div>
                <a
                  href={getExportUrl(exportStartDate, exportEndDate, exportSinceReset)}
                  download
                  target="_blank"
                  rel="noopener noreferrer"
                  className="console-btn console-btn-vault"
                >
                  <IconDownload size={14} />
                  Download Trade Logs (CSV)
                </a>
              </div>
            </div>
          </section>

          <section className="console-surface">
            <div className="console-surface-header">
              <div>
                <h4 className="console-surface-title">24 Exported Schema Fields Included in CSV</h4>
              </div>
            </div>
            <div className="ef-schema-grid ef-mono">
              {[
                'Trade ID',
                'Instrument',
                'Market (Forex/Futures)',
                'Direction (LONG/SHORT)',
                'Killzone Origin',
                'Signal Time (UTC)',
                'Entry Time (UTC)',
                'Exit Time (UTC)',
                'Entry Fill Price',
                'Initial Stop',
                'Final Trailing Stop',
                'TP1 (+2.0R)',
                'TP2 (+3.0R)',
                'Exit Fill Price',
                'Outcome Type',
                'Realized R-Multiple',
                'MAE (Maximum Adverse Excursion in R)',
                'MFE (Maximum Favorable Excursion in R)',
                'Duration (Minutes)',
                'Conviction Score (%)',
                'H1 POI Context',
                'M15 Swing Level',
                'M1 OC Count',
                'Execution Status'
              ].map(field => (
                <div key={field} className="ef-schema-item">
                  <span className="ef-schema-bullet" aria-hidden="true" />
                  <span>{field}</span>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}

      {/* Universal Live Multi-Timeframe Chart Modal (Telemetry, Signals, History) */}
      {activeChartSetup && (
        <SetupChartModal setup={activeChartSetup} onClose={() => setActiveChartSetup(null)} />
      )}

      {/* Reset Analytics Settings Modal */}
      {showResetModal && (
        <div
          className="console-modal-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowResetModal(false);
          }}
        >
          <div
            className="console-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ef-reset-modal-title"
          >
            <div className="console-modal-header">
              <div>
                <h3 className="console-modal-title" id="ef-reset-modal-title">
                  Elite Fractal Analytics Settings
                </h3>
                <p className="console-surface-desc" style={{ marginTop: '2px' }}>
                  Super Admin strategy data management and baseline watermark controls.
                </p>
              </div>
              <button
                type="button"
                className="console-btn console-btn-ghost console-btn-sm"
                onClick={() => setShowResetModal(false)}
                aria-label="Close analytics settings modal"
              >
                <IconClose size={15} />
              </button>
            </div>

            <div className="console-modal-body">
              <div className="ef-modal-status">
                <span className="ef-kpi-label">Current Strategy Analytics Status</span>
                <div className="ef-modal-status-row">
                  <span>
                    Active Watermark:{' '}
                    <strong className="ef-mono">
                      {analytics?.resetAt ? formatETTime(analytics.resetAt) : 'All-Time (No Reset Watermark)'}
                    </strong>
                  </span>
                  <span>
                    Total Trades: <strong className="ef-mono">{analytics?.totalSignals ?? 0}</strong>
                  </span>
                </div>
              </div>

              <div className="ef-modal-options">
                {/* Option 1: Set Baseline to Now */}
                <div className="ef-modal-option is-primary">
                  <div className="ef-modal-option-head">
                    <span className="ef-modal-option-title">
                      1. Set Reset Baseline to Now
                    </span>
                    <button
                      type="button"
                      className="console-btn console-btn-vault console-btn-sm"
                      onClick={() => handleResetBaseline('set_baseline')}
                      disabled={resettingBaseline}
                    >
                      {resettingBaseline ? 'Updating...' : 'Set Baseline to Now'}
                    </button>
                  </div>
                  <div className="ef-modal-option-desc">
                    Calculates win rate, net R-multiples, Profit Factor, and calendar outcomes starting strictly from this exact timestamp forward. Previous trade rows remain preserved in the database for CSV export.
                  </div>
                </div>

                {/* Option 2: Clear Baseline (when active) */}
                {analytics?.resetAt && (
                  <div className="ef-modal-option">
                    <div className="ef-modal-option-head">
                      <span className="ef-modal-option-title">
                        2. Clear Baseline Watermark
                      </span>
                      <button
                        type="button"
                        className="console-btn console-btn-sm"
                        onClick={() => handleResetBaseline('clear_baseline')}
                        disabled={resettingBaseline}
                      >
                        Clear Baseline
                      </button>
                    </div>
                    <div className="ef-modal-option-desc">
                      Revert back to calculating all-time history from strategy inception.
                    </div>
                  </div>
                )}

                {/* Final Option: Hard Reset / Purge All History */}
                <div className="ef-modal-option is-danger">
                  <div className="ef-modal-option-head">
                    <span className="ef-modal-option-title">
                      {analytics?.resetAt ? '3.' : '2.'} Reset All Analytics (Purge History)
                    </span>
                    <button
                      type="button"
                      className="console-btn console-btn-danger console-btn-sm"
                      onClick={() => handleResetBaseline('reset_all')}
                      disabled={resettingBaseline}
                    >
                      {resettingBaseline ? 'Purging...' : 'Wipe & Reset Everything'}
                    </button>
                  </div>
                  <div className="ef-modal-option-desc">
                    Permanently wipes all Elite Fractal setups, active trades, runners, and history from the{' '}
                    <code className="console-table-code">superadmin_edge_setups</code> table. All analytics reset to zero.
                  </div>
                </div>
              </div>
            </div>

            <div className="console-modal-footer">
              <button
                type="button"
                className="console-btn console-btn-sm"
                onClick={() => setShowResetModal(false)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

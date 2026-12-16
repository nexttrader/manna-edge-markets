import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { EdgeSetup } from '../../types';
import type { DeskSignalEntry } from '../../hooks/useEdgeFinderBridge';
import {
  copyTextWithFallback,
  formatCleanTradeTicket,
  formatSetupLevel,
  formatTradingViewPineCode,
  getSetupOrderTypeLabel,
  getSetupStateLabel,
  getTradingViewChartUrl,
} from '../../utils/tradeTicketFormatter';
import { formatTelegramTradeId } from '../../utils/tradeId';
import './FloatingSignalCard.css';

interface FloatingSignalCardProps {
  edgeFinderSymbol: string;
  signals: DeskSignalEntry[];
  initialSetupId?: string;
  onOpenChart: (setup: EdgeSetup) => void;
  onClose: () => void;
}

const IconCopy = ({ done }: { done: boolean }) => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    {done ? (
      <path d="M3 8.5L6.5 12L13 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    ) : (
      <>
        <rect x="5" y="5" width="8.5" height="9" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
        <path d="M3.5 11H3a1.5 1.5 0 0 1-1.5-1.5V3A1.5 1.5 0 0 1 3 1.5h6.5A1.5 1.5 0 0 1 11 3v.5" stroke="currentColor" strokeWidth="1.4" />
      </>
    )}
  </svg>
);

export const FloatingSignalCard: React.FC<FloatingSignalCardProps> = ({
  edgeFinderSymbol,
  signals,
  initialSetupId,
  onOpenChart,
  onClose,
}) => {
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [minimized, setMinimized] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const lastAnnouncementRef = useRef('');
  const clearTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (initialSetupId) {
      const idx = signals.findIndex((s) => s.setup.id === initialSetupId);
      setSelectedIdx(idx >= 0 ? idx : 0);
    } else {
      setSelectedIdx(0);
    }
    setMinimized(false);
  }, [edgeFinderSymbol, initialSetupId, signals]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    return () => {
      if (clearTimerRef.current) window.clearTimeout(clearTimerRef.current);
    };
  }, []);

  if (!signals || signals.length === 0) return null;
  const activeEntry = signals[Math.min(selectedIdx, signals.length - 1)] || signals[0];
  const setup = activeEntry.setup;

  const isLong = (setup.bias || 'long').toLowerCase() === 'long';
  const stateRaw = (setup.signal_state || setup.state || 'awaiting_entry').toLowerCase();
  const entryLow = setup.entry_zone_low ?? setup.levels?.entryMin ?? 0;
  const entryHigh = setup.entry_zone_high ?? setup.levels?.entryMax ?? 0;
  const entryMid = setup.entry_zone_mid ?? (entryLow && entryHigh ? (entryLow + entryHigh) / 2 : entryLow || entryHigh);
  const stopVal = setup.stop ?? setup.levels?.stopLoss ?? 0;
  const tp1Val = setup.tp1 ?? setup.levels?.takeProfit1 ?? 0;
  const tp2Val = setup.tp2 ?? setup.levels?.takeProfit2;
  const r1 = setup.r_multiple_1 ?? 2.0;
  const r2 = setup.r_multiple_2 ?? 3.0;
  const conviction = Math.round(setup.conviction_score ?? setup.conviction ?? 75);
  const orderType = getSetupOrderTypeLabel(setup);
  const stateLabel = getSetupStateLabel(setup);
  const tradeId = formatTelegramTradeId(setup);

  const f = (v: number | undefined | null) => formatSetupLevel(v, setup.instrument);
  const hasEntryRange = entryLow > 0 && entryHigh > 0 && Math.abs(entryHigh - entryLow) > 1e-9;

  const triggerCopy = async (key: string, text: string, label: string) => {
    if (clearTimerRef.current) window.clearTimeout(clearTimerRef.current);
    const ok = await copyTextWithFallback(text);
    setCopiedKey(ok ? key : `fail:${key}`);
    let msg = ok ? `Copied ${label}` : `Copy failed`;
    // Dedupe repeated messages for VoiceOver per Modern Web Guidance
    if (msg === lastAnnouncementRef.current) msg += '\u00A0';
    lastAnnouncementRef.current = msg;
    setStatusMessage(msg);
    clearTimerRef.current = window.setTimeout(() => {
      setCopiedKey(null);
      setStatusMessage('');
    }, 2000);
  };

  const handleCopyFullTicket = () => {
    const ticket = formatCleanTradeTicket(setup, `${activeEntry.deskLabel.toUpperCase()} (${activeEntry.tfLabel})`);
    void triggerCopy('ticket', ticket, `${setup.instrument} trade ticket`);
  };

  const tvPineCode = formatTradingViewPineCode(setup, activeEntry.deskLabel.toUpperCase());

  const handleCopyTvPlotCode = () => {
    void triggerCopy('tv_plot', tvPineCode, `${setup.instrument} TradingView Auto-Plot code`);
  };

  const tvUrl = getTradingViewChartUrl(setup);
  const dashboardQs = new URLSearchParams({
    desk: activeEntry.desk,
    highlight: setup.id,
    ...(activeEntry.swingMode ? { swingMode: activeEntry.swingMode } : {}),
  }).toString();

  if (minimized) {
    return (
      <aside className="ef-float-pill" aria-label={`Live signal card for ${setup.instrument}`}>
        <button
          type="button"
          className="ef-float-pill-expand"
          onClick={() => setMinimized(false)}
          title="Expand floating signal card"
        >
          <span className={`ef-float-dot ${isLong ? 'is-long' : 'is-short'}`} aria-hidden="true" />
          <strong className="ef-num">{setup.instrument}</strong>
          <span className={`ef-float-bias-chip ${isLong ? 'is-long' : 'is-short'}`}>
            {isLong ? 'LONG' : 'SHORT'}
          </span>
          <span className="ef-float-desk-tag">{activeEntry.deskLabel}</span>
          <span className="ef-float-pill-chevron" aria-hidden="true">▾</span>
        </button>
        <button
          type="button"
          className="ef-float-icon-btn"
          onClick={onClose}
          aria-label="Close floating signal card"
          title="Close (Esc)"
        >
          ×
        </button>
      </aside>
    );
  }

  return (
    <aside
      className={`ef-float-card ${isLong ? 'is-long' : 'is-short'}`}
      aria-label={`Live signal levels for ${setup.instrument}`}
    >
      {/* Top Header */}
      <div className="ef-float-header">
        <div className="ef-float-title-block">
          <div className="ef-float-title-row">
            <span className={`ef-float-dot ${isLong ? 'is-long' : 'is-short'}`} aria-hidden="true" />
            <strong className="ef-float-symbol ef-num">{setup.instrument}</strong>
            <span className={`ef-float-bias-chip ${isLong ? 'is-long' : 'is-short'}`}>
              {isLong ? '▲ LONG' : '▼ SHORT'}
            </span>
            <span className={`ef-float-state-chip is-${stateRaw}`}>
              {stateRaw === 'runner' ? 'RUNNER' : stateRaw === 'active' ? 'ACTIVE' : 'PENDING'}
            </span>
          </div>
          <div className="ef-float-meta">
            <span>{orderType}</span>
            <span aria-hidden="true">·</span>
            <span>{activeEntry.deskLabel} ({activeEntry.tfLabel})</span>
            <span aria-hidden="true">·</span>
            <span>{conviction}%</span>
          </div>
        </div>

        <div className="ef-float-header-controls">
          <button
            type="button"
            className="ef-float-icon-btn"
            onClick={() => setMinimized(true)}
            aria-label="Minimize floating signal card"
            title="Minimize"
          >
            –
          </button>
          <button
            type="button"
            className="ef-float-icon-btn"
            onClick={onClose}
            aria-label="Close floating signal card"
            title="Close (Esc)"
          >
            ×
          </button>
        </div>
      </div>

      {/* Multi-Desk Switcher (when asset has signals on multiple desks) */}
      {signals.length > 1 && (
        <div className="ef-float-desk-switcher" role="tablist" aria-label="Available signal desks">
          {signals.map((entry, idx) => {
            const active = idx === selectedIdx;
            const entryLong = (entry.setup.bias || 'long').toLowerCase() === 'long';
            return (
              <button
                key={`${entry.desk}-${entry.swingMode || ''}-${entry.setup.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                className={`ef-float-desk-btn ${active ? 'is-active' : ''}`}
                onClick={() => setSelectedIdx(idx)}
              >
                <span className={`ef-float-mini-dot ${entryLong ? 'is-long' : 'is-short'}`} aria-hidden="true" />
                <span>{entry.deskLabel}</span>
                <span className="ef-float-desk-tf">{entry.tfLabel}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Click-to-Copy Price Levels (Optimized for instant paste into TradingView) */}
      <div className="ef-float-levels">
        <div className="ef-float-levels-hint">
          <span>Click any level to copy price for TradingView</span>
          <span className="ef-num ef-float-id">{tradeId}</span>
        </div>

        <button
          type="button"
          className="ef-level-row is-entry"
          data-copied={copiedKey === 'entry' ? '' : undefined}
          onClick={() => void triggerCopy('entry', f(entryMid), `Entry ${f(entryMid)}`)}
          title="Click to copy exact entry price"
        >
          <span className="ef-level-label">ENTRY {hasEntryRange ? 'ZONE' : ''}</span>
          <span className="ef-level-value ef-num">
            {hasEntryRange ? `${f(entryLow)} – ${f(entryHigh)}` : f(entryMid)}
          </span>
          <span className="ef-level-copy-tag">
            <IconCopy done={copiedKey === 'entry'} />
            <span>{copiedKey === 'entry' ? 'Copied' : f(entryMid)}</span>
          </span>
        </button>

        <button
          type="button"
          className="ef-level-row is-stop"
          data-copied={copiedKey === 'stop' ? '' : undefined}
          onClick={() => void triggerCopy('stop', f(stopVal), `Stop Loss ${f(stopVal)}`)}
          title="Click to copy exact Stop Loss price"
        >
          <span className="ef-level-label">STOP LOSS</span>
          <span className="ef-level-value ef-num">{f(stopVal)}</span>
          <span className="ef-level-copy-tag">
            <IconCopy done={copiedKey === 'stop'} />
            <span>{copiedKey === 'stop' ? 'Copied' : 'Copy'}</span>
          </span>
        </button>

        <button
          type="button"
          className="ef-level-row is-tp"
          data-copied={copiedKey === 'tp1' ? '' : undefined}
          onClick={() => void triggerCopy('tp1', f(tp1Val), `TP1 ${f(tp1Val)}`)}
          title="Click to copy exact TP1 price"
        >
          <span className="ef-level-label">TARGET 1 (+{Number(r1).toFixed(1)}R)</span>
          <span className="ef-level-value ef-num">{f(tp1Val)}</span>
          <span className="ef-level-copy-tag">
            <IconCopy done={copiedKey === 'tp1'} />
            <span>{copiedKey === 'tp1' ? 'Copied' : 'Copy'}</span>
          </span>
        </button>

        {tp2Val !== undefined && tp2Val !== 0 && tp2Val !== tp1Val && (
          <button
            type="button"
            className="ef-level-row is-tp"
            data-copied={copiedKey === 'tp2' ? '' : undefined}
            onClick={() => void triggerCopy('tp2', f(tp2Val), `TP2 ${f(tp2Val)}`)}
            title="Click to copy exact TP2 price"
          >
            <span className="ef-level-label">TARGET 2 (+{Number(r2).toFixed(1)}R)</span>
            <span className="ef-level-value ef-num">{f(tp2Val)}</span>
            <span className="ef-level-copy-tag">
              <IconCopy done={copiedKey === 'tp2'} />
              <span>{copiedKey === 'tp2' ? 'Copied' : 'Copy'}</span>
            </span>
          </button>
        )}
      </div>

      {/* Primary Action Bar */}
      <div className="ef-float-actions">
        <div className="ef-float-primary-row">
          <button
            type="button"
            className="ef-float-btn is-primary"
            data-copied={copiedKey === 'ticket' ? '' : undefined}
            onClick={handleCopyFullTicket}
          >
            <IconCopy done={copiedKey === 'ticket'} />
            <span>{copiedKey === 'ticket' ? 'Ticket Copied!' : 'Copy Ticket'}</span>
          </button>

          <div className="ef-float-tvplot-group">
            <button
              type="button"
              className="ef-float-btn is-tvplot"
              data-copied={copiedKey === 'tv_plot' ? '' : undefined}
              onClick={handleCopyTvPlotCode}
              title="Copy 1-line code to auto-plot Entry, SL, TP1 & TP2 on TradingView"
            >
              <IconCopy done={copiedKey === 'tv_plot'} />
              <span>{copiedKey === 'tv_plot' ? 'Copied!' : 'TV Plot'}</span>
            </button>
            <Link
              to={`/tradingview-setup?code=${encodeURIComponent(tvPineCode)}`}
              className="ef-float-help-btn"
              aria-label="How to install and use TradingView Auto-Plot levels"
              title="How to install & use TradingView Auto-Plot Pine Script"
            >
              ?
            </Link>
          </div>
        </div>

        <div className="ef-float-secondary-row">
          <button
            type="button"
            className="ef-float-btn"
            onClick={() => onOpenChart(setup)}
            title="Open live interactive Manna chart with levels already plotted"
          >
            📈 Live Chart
          </button>

          <a
            href={tvUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="ef-float-btn"
            title="Open this symbol & timeframe directly in TradingView"
          >
            TradingView ↗
          </a>

          <Link
            to={`/dashboard?${dashboardQs}`}
            className="ef-float-btn"
            title={`Jump to ${setup.instrument} card on the ${activeEntry.deskLabel} desk (${stateLabel})`}
          >
            Card →
          </Link>
        </div>
      </div>

      {/* Live Region outside buttons for accessible clipboard confirmation */}
      <div className={`ef-float-status ${statusMessage ? 'is-visible' : ''}`} role="status" aria-live="polite">
        {statusMessage}
      </div>
    </aside>
  );
};

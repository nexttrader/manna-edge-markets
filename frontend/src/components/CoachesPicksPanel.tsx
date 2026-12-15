import React, { useState, useMemo } from 'react';
import type { EdgeSetup } from '../types';
import type { CoachPickItem, SupportedInstrumentsCatalog } from '../hooks/useCoachPicks';
import { getInstrumentFormat, formatPrice } from './chart/chartHelpers';
import { prefetchSetupChart } from '../utils/chartDataCache';
import './CoachesPicksPanel.css';

interface CoachesPicksPanelProps {
  picks: CoachPickItem[];
  tradingDay: string;
  loading?: boolean;
  isAdmin: boolean;
  supportedInstruments: SupportedInstrumentsCatalog;
  onOpenChart: (setup: EdgeSetup) => void;
  onOpenSideBySide?: (left: EdgeSetup, right: EdgeSetup) => void;
  onLaunchLiveSignalChart?: (instrument: string, market: 'futures' | 'forex') => void;
  onRemovePick?: (setupId: string) => void;
  onClearAll?: () => void;
}

const IconStar = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M8 1.6l1.9 3.85 4.25.62-3.08 3 .73 4.23L8 11.3l-3.8 2 .73-4.23-3.08-3 4.25-.62L8 1.6z"
      stroke="currentColor"
      strokeWidth="1.4"
      fill="currentColor"
      fillOpacity="0.22"
      strokeLinejoin="round"
    />
  </svg>
);

const IconPlus = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);

const IconSplit = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="1.75" y="2.5" width="12.5" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
    <path d="M8 2.5V13.5" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

const IconClose = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
  </svg>
);

export const CoachesPicksPanel: React.FC<CoachesPicksPanelProps> = ({
  picks,
  tradingDay,
  loading = false,
  isAdmin,
  supportedInstruments,
  onOpenChart,
  onOpenSideBySide,
  onLaunchLiveSignalChart,
  onRemovePick,
  onClearAll,
}) => {
  const [isExpanded, setIsExpanded] = useState(false);
  const [selectedAsset, setSelectedAsset] = useState<string>(supportedInstruments.futures[1] || 'NQ');

  const validPicks = useMemo(() => picks.filter((p) => Boolean(p.setup)), [picks]);

  const handleLaunchAsset = () => {
    if (!onLaunchLiveSignalChart || !selectedAsset) return;
    const market: 'futures' | 'forex' = selectedAsset.includes('/') ? 'forex' : 'futures';
    onLaunchLiveSignalChart(selectedAsset, market);
  };

  const formattedDay = useMemo(() => {
    if (!tradingDay) return 'TODAY';
    try {
      const [y, m, d] = tradingDay.split('-').map(Number);
      const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1, 12));
      return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).toUpperCase();
    } catch {
      return tradingDay;
    }
  }, [tradingDay]);

  return (
    <section
      className={`coaches-picks-panel glass-card${!isExpanded ? ' minimized' : ''}`}
      aria-label="Coaches Picks Desk"
    >
      <div
        className="cp-header"
        role="button"
        tabIndex={0}
        aria-expanded={isExpanded}
        onClick={() => setIsExpanded((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setIsExpanded((prev) => !prev);
          }
        }}
      >
        <div className="cp-title-area">
          <div className="cp-title font-mono">
            <span className="cp-icon">
              <IconStar />
            </span>
            <span>COACHES PICKS</span>
            <span className={`cp-count-badge${validPicks.length > 0 ? ' has-picks' : ''}`}>
              {loading ? '...' : `${validPicks.length} ${validPicks.length === 1 ? 'PICK' : 'PICKS'}`}
            </span>
            <span className="cp-day-pill">{formattedDay}</span>
            {!isExpanded && validPicks.length > 0 && (
              <div className="cp-preview-chips" aria-hidden="true">
                {validPicks.slice(0, 4).map((p) => {
                  const isLong = (p.bias || 'long').toLowerCase() === 'long';
                  return (
                    <span key={p.id} className={`cp-mini-chip ${isLong ? 'long' : 'short'}`}>
                      {p.instrument}
                    </span>
                  );
                })}
                {validPicks.length > 4 && (
                  <span className="cp-mini-chip more">+{validPicks.length - 4}</span>
                )}
              </div>
            )}
          </div>
          {isExpanded && (
            <p className="cp-subtitle font-mono">
              Today&apos;s live stream focus charts and coach-published signals. Resets automatically each trading day.
            </p>
          )}
        </div>

        <div className="cp-header-actions font-mono" onClick={(e) => e.stopPropagation()}>
          {isAdmin && onLaunchLiveSignalChart && !isExpanded && (
            <button
              type="button"
              className="cp-quick-live-btn"
              onClick={() => setIsExpanded(true)}
              title="Open Coaches Picks to launch a Live Signal chart"
            >
              <IconPlus />
              <span>Live Signal</span>
            </button>
          )}
          <button
            type="button"
            className="cp-toggle-btn"
            aria-expanded={isExpanded}
            onClick={() => setIsExpanded((prev) => !prev)}
          >
            <span>{isExpanded ? 'MINIMIZE ▲' : 'EXPAND ▼'}</span>
          </button>
        </div>
      </div>

      {isExpanded && (
        <div className="cp-body">
          {/* Toolbar row for Admin Live Signal Launcher & Quick Compare */}
          {(isAdmin || validPicks.length >= 2) && (
            <div className="cp-toolbar font-mono">
              {isAdmin && onLaunchLiveSignalChart && (
                <div className="cp-launcher-group">
                  <label className="cp-asset-picker">
                    <span className="cp-asset-label">ASSET</span>
                    <select
                      aria-label="Choose asset for new Live Signal chart"
                      value={selectedAsset}
                      onChange={(e) => setSelectedAsset(e.target.value)}
                    >
                      <optgroup label="Futures">
                        {supportedInstruments.futures.map((sym) => (
                          <option key={sym} value={sym}>{sym}</option>
                        ))}
                      </optgroup>
                      <optgroup label="Forex & Metals">
                        {supportedInstruments.forex.map((sym) => (
                          <option key={sym} value={sym}>{sym}</option>
                        ))}
                      </optgroup>
                    </select>
                  </label>
                  <button
                    type="button"
                    className="cp-launch-live-btn"
                    onClick={handleLaunchAsset}
                    title="Open a live chart for this asset and draw Entry, Stop Loss, and Targets to publish a live signal"
                  >
                    <IconPlus />
                    <span>New Live Signal Chart</span>
                  </button>
                </div>
              )}

              <div className="cp-toolbar-right">
                {validPicks.length >= 2 && onOpenSideBySide && validPicks[0].setup && validPicks[1].setup && (
                  <button
                    type="button"
                    className="cp-compare-picks-btn"
                    onClick={() => onOpenSideBySide(validPicks[0].setup!, validPicks[1].setup!)}
                    title="Open the top two Coaches Picks side-by-side"
                  >
                    <IconSplit />
                    <span>Open Top 2 Side-by-Side</span>
                  </button>
                )}
                {isAdmin && validPicks.length > 0 && onClearAll && (
                  <button
                    type="button"
                    className="cp-clear-btn"
                    onClick={onClearAll}
                    title="Clear all Coaches Picks for today"
                  >
                    Clear Today
                  </button>
                )}
              </div>
            </div>
          )}

          {validPicks.length === 0 ? (
            <div className="cp-empty font-mono">
              <div className="cp-empty-title">NO COACHES PICKS SELECTED FOR {formattedDay}</div>
              <p className="cp-empty-desc">
                {isAdmin
                  ? 'Tap "Coach Pick" on any signal card below after reviewing it, or use "New Live Signal Chart" above to draw and publish a live stream setup.'
                  : 'When coaches select focus charts or publish live setups during today’s session, they will appear here automatically.'}
              </p>
            </div>
          ) : (
            <div className="cp-grid">
              {validPicks.map((pick) => {
                const setup = pick.setup!;
                const isLong = (setup.bias || 'long').toLowerCase() === 'long';
                const { decimals } = getInstrumentFormat(setup.instrument);
                const entryVal = setup.entry_price_recorded || setup.entry_zone_mid || setup.entry_zone_low || 0;
                const stopVal = setup.stop || 0;
                const tp1Val = setup.tp1 || 0;
                const livePx = pick.current_price || setup.current_price || 0;
                const isCoachLive = pick.source === 'coach_live' || setup.strategy_id === 'coach_live';
                const stateLabel = (setup.signal_state || 'awaiting_entry').replace('_', ' ').toUpperCase();

                return (
                  <article key={pick.id} className="cp-card font-mono">
                    <div className="cp-card-top">
                      <div className="cp-card-id">
                        <span className="cp-symbol">{setup.instrument}</span>
                        <span className={`cp-bias ${isLong ? 'long' : 'short'}`}>
                          {isLong ? 'LONG' : 'SHORT'}
                        </span>
                        <span className={`cp-source-tag ${isCoachLive ? 'live' : 'curated'}`}>
                          {isCoachLive ? 'COACH LIVE' : 'COACH PICK'}
                        </span>
                      </div>
                      <div className="cp-card-top-right">
                        <span className={`cp-state state-${(setup.signal_state || 'awaiting_entry').toLowerCase()}`}>
                          {stateLabel}
                        </span>
                        {isAdmin && onRemovePick && (
                          <button
                            type="button"
                            className="cp-remove-btn"
                            onClick={() => onRemovePick(setup.id)}
                            title={`Remove ${setup.instrument} from Coaches Picks`}
                            aria-label={`Remove ${setup.instrument} from Coaches Picks`}
                          >
                            <IconClose />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="cp-levels">
                      <div className="cp-level">
                        <span className="cp-lk">ENTRY</span>
                        <span className="cp-lv entry">{formatPrice(entryVal, decimals)}</span>
                      </div>
                      <div className="cp-level">
                        <span className="cp-lk">STOP</span>
                        <span className="cp-lv stop">{formatPrice(stopVal, decimals)}</span>
                      </div>
                      <div className="cp-level">
                        <span className="cp-lk">TP1{setup.r_multiple_1 ? ` (${setup.r_multiple_1}R)` : ''}</span>
                        <span className="cp-lv tp">{formatPrice(tp1Val, decimals)}</span>
                      </div>
                      {livePx > 0 && (
                        <div className="cp-level">
                          <span className="cp-lk">LIVE</span>
                          <span className="cp-lv live">{formatPrice(livePx, decimals)}</span>
                        </div>
                      )}
                    </div>

                    {pick.coach_note && (
                      <p className="cp-note" title={pick.coach_note}>
                        {pick.coach_note}
                      </p>
                    )}

                    <div className="cp-card-footer">
                      <span className="cp-by">
                        {pick.picked_by_name ? `By ${pick.picked_by_name}` : 'Manna Coach'}
                      </span>
                      <button
                        type="button"
                        className="cp-open-chart-btn"
                        onMouseEnter={() => prefetchSetupChart(setup)}
                        onClick={() => onOpenChart(setup)}
                      >
                        Open Chart
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
};

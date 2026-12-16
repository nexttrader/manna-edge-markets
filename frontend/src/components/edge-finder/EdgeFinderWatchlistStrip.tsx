import React from 'react';
import { Link } from 'react-router-dom';
import { resolveEdgeFinderInstrument } from '../../hooks/useEdgeFinder';
import type { DeskSignalEntry } from '../../hooks/useEdgeFinderBridge';
import type { DashboardStyleTab, SwingPairMode } from '../../hooks/useMtfSignals';
import './EdgeFinderWatchlistStrip.css';

interface EdgeFinderWatchlistStripProps {
  watchlist: string[];
  signalsByEdgeSymbol: Map<string, DeskSignalEntry[]>;
  activeStyleTab: DashboardStyleTab;
  selectedSymbolFilter: string | null;
  onSelectTickerSignal: (entry: DeskSignalEntry) => void;
  onToggleSymbolFilter: (edgeSymbol: string | null) => void;
  onRemoveTicker: (instrument: string) => void;
}

export const EdgeFinderWatchlistStrip: React.FC<EdgeFinderWatchlistStripProps> = ({
  watchlist,
  signalsByEdgeSymbol,
  activeStyleTab,
  selectedSymbolFilter,
  onSelectTickerSignal,
  onToggleSymbolFilter,
  onRemoveTicker,
}) => {
  if (!watchlist || watchlist.length === 0) return null;

  const items = watchlist.map((rawSymbol) => {
    const canonical = resolveEdgeFinderInstrument(rawSymbol);
    const matches = signalsByEdgeSymbol.get(canonical) || [];
    // Prefer a signal matching the current desk if available
    const preferred =
      matches.find((m) => m.desk === activeStyleTab) ||
      matches[0] ||
      null;
    const uniqueDesks = Array.from(new Set(matches.map((m) => m.deskShort)));
    const isLong = preferred ? (preferred.setup.bias || 'long').toLowerCase() === 'long' : null;
    return {
      rawSymbol,
      canonical,
      matches,
      preferred,
      uniqueDesks,
      isLong,
    };
  });

  const liveAssetCount = items.filter((item) => item.matches.length > 0).length;

  return (
    <section
      className="ef-wl-strip glass-card font-mono"
      aria-label="EdgeFinder Pro Watchlist Signal Radar"
    >
      <div className="ef-wl-lead">
        <span className="ef-wl-star" aria-hidden="true">★</span>
        <span className="ef-wl-title">EDGEFINDER WATCHLIST</span>
        <span className={`ef-wl-count ${liveAssetCount > 0 ? 'has-live' : ''}`}>
          {liveAssetCount}/{items.length} LIVE
        </span>
      </div>

      <div className="ef-wl-scroll-track" role="list" aria-label="Pinned EdgeFinder assets">
        {items.map((item) => {
          const hasLive = item.matches.length > 0 && item.preferred !== null;
          const isFiltered = selectedSymbolFilter === item.canonical;

          return (
            <div
              key={item.canonical}
              role="listitem"
              className={`ef-wl-chip ${hasLive ? (item.isLong ? 'is-live-long' : 'is-live-short') : 'is-standby'} ${isFiltered ? 'is-selected' : ''}`}
            >
              {hasLive && item.preferred ? (
                <button
                  type="button"
                  className="ef-wl-chip-main"
                  onClick={() => onSelectTickerSignal(item.preferred!)}
                  title={`Live ${item.isLong ? 'LONG' : 'SHORT'} signal on ${item.matches.map((m) => m.deskLabel).join(', ')} — click to jump directly to signal card`}
                >
                  <span className={`ef-wl-dot ${item.isLong ? 'is-long' : 'is-short'}`} aria-hidden="true" />
                  <span className="ef-wl-sym">{item.rawSymbol}</span>
                  <span className="ef-wl-desks">
                    {item.uniqueDesks.map((code) => (
                      <span
                        key={code}
                        className={`ef-wl-desk-pill ${
                          (code === 'S' && activeStyleTab === 'scalp') ||
                          (code === 'I' && activeStyleTab === 'intraday') ||
                          (code === 'SW' && activeStyleTab === 'swing')
                            ? 'is-current-desk'
                            : ''
                        }`}
                      >
                        {code}
                      </span>
                    ))}
                  </span>
                </button>
              ) : (
                <Link
                  to={`/edge-finder?asset=${encodeURIComponent(item.canonical)}&tab=scorecard`}
                  className="ef-wl-chip-main"
                  title={`No active signal across Scalp, Intraday, or Swing yet — click to inspect ${item.rawSymbol} in EdgeFinder Pro`}
                >
                  <span className="ef-wl-dot is-idle" aria-hidden="true" />
                  <span className="ef-wl-sym">{item.rawSymbol}</span>
                  <span className="ef-wl-idle-tag">Standby</span>
                </Link>
              )}

              <button
                type="button"
                className="ef-wl-chip-remove"
                onClick={(e) => {
                  e.stopPropagation();
                  if (isFiltered) onToggleSymbolFilter(null);
                  onRemoveTicker(item.rawSymbol);
                }}
                aria-label={`Remove ${item.rawSymbol} from EdgeFinder watchlist`}
                title={`Remove ${item.rawSymbol}`}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>

      <div className="ef-wl-trailing">
        {selectedSymbolFilter && (
          <button
            type="button"
            className="ef-wl-action-btn is-active"
            onClick={() => onToggleSymbolFilter(null)}
            title="Show all signal cards again"
          >
            Show All
          </button>
        )}
        <Link
          to="/edge-finder?tab=scanner"
          className="ef-wl-action-btn"
          title="Manage watchlist in EdgeFinder Pro Institutional Matrix"
        >
          Matrix →
        </Link>
      </div>
    </section>
  );
};

export type { SwingPairMode };

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { KillzoneClock } from '../components/KillzoneClock';
import { ThemeToggle } from '../components/ThemeToggle';
import { type DashboardStyleTab, useMtfPreview } from '../hooks/useMtfSignals';
import { useRecordWall } from '../hooks/useRecordWall';
import { HomePreviewChart } from '../components/HomePreviewChart';
import { BrandTickerRibbon } from '../components/BrandTickerRibbon';
import { BOOK_DEMO_URL } from '../config';
import './HomePage.css';

interface MarketTickerItem {
  symbol: string;
  label: string;
  market: 'FUTURES' | 'FOREX' | 'CRYPTO';
  fallbackPrice: string;
}

const PREVIEW_STYLE_ORDER: DashboardStyleTab[] = ['scalp', 'intraday', 'swing'];
const PREVIEW_CYCLE_MS = 4500;

const HOME_MARKETS: MarketTickerItem[] = [
  { symbol: 'NQ', label: 'Nasdaq 100', market: 'FUTURES', fallbackPrice: '20,528.50' },
  { symbol: 'ES', label: 'S&P 500', market: 'FUTURES', fallbackPrice: '5,942.25' },
  { symbol: 'GC', label: 'Gold', market: 'FUTURES', fallbackPrice: '2,659.40' },
  { symbol: 'SI', label: 'Silver', market: 'FUTURES', fallbackPrice: '31.420' },
  { symbol: 'CL', label: 'Crude Oil', market: 'FUTURES', fallbackPrice: '71.85' },
  { symbol: 'EUR/USD', label: 'Euro / Dollar', market: 'FOREX', fallbackPrice: '1.08480' },
  { symbol: 'GBP/USD', label: 'Pound / Dollar', market: 'FOREX', fallbackPrice: '1.29640' },
  { symbol: 'BTC/USD', label: 'Bitcoin', market: 'CRYPTO', fallbackPrice: '96,420.00' },
  { symbol: 'ETH/USD', label: 'Ethereum', market: 'CRYPTO', fallbackPrice: '3,418.50' },
  { symbol: 'SOL/USD', label: 'Solana', market: 'CRYPTO', fallbackPrice: '214.80' }
];

const CalendarDemoIcon: React.FC<{ className?: string }> = ({ className = 'demo-btn-icon' }) => (
  <svg
    className={className}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
    <line x1="16" y1="2" x2="16" y2="6" />
    <line x1="8" y1="2" x2="8" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
    <path d="M9 16l2 2 4-4" />
  </svg>
);

const LiveTickerWidget: React.FC<{
  scalpPrice?: string | number | null;
  scalpSymbol?: string | null;
  swingPrice?: string | number | null;
  swingSymbol?: string | null;
}> = ({ scalpPrice, scalpSymbol, swingPrice, swingSymbol }) => {
  const resolvePrice = (item: MarketTickerItem) => {
    if (scalpSymbol && scalpPrice && item.symbol.toUpperCase() === scalpSymbol.toUpperCase()) {
      return String(scalpPrice);
    }
    if (swingSymbol && swingPrice && item.symbol.toUpperCase() === swingSymbol.toUpperCase()) {
      return String(swingPrice);
    }
    return item.fallbackPrice;
  };

  return (
    <div id="markets" className="home-ticker-shell" aria-label="Covered Markets Strip">
      <div className="home-ticker-header font-mono">
        <span className="home-ticker-badge">
          <span className="home-ticker-dot" aria-hidden="true" />
          24/7 MONITORED MARKETS
        </span>
        <span className="home-ticker-note">Futures · Metals · Energy · Major FX · Crypto</span>
      </div>
      <div className="home-ticker-grid font-mono">
        {HOME_MARKETS.map((item) => (
          <div key={item.symbol} className="home-ticker-item">
            <div className="home-ticker-top">
              <span className="home-ticker-sym">{item.symbol}</span>
              <span
                className={`home-ticker-tag ${
                  item.market === 'FUTURES'
                    ? 'is-futures'
                    : item.market === 'CRYPTO'
                    ? 'is-crypto'
                    : 'is-forex'
                }`}
              >
                {item.market}
              </span>
            </div>
            <div className="home-ticker-bottom">
              <span className="home-ticker-name">{item.label}</span>
              <span className="home-ticker-price">{resolvePrice(item)}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export const HomePage: React.FC = () => {
  const { user, logout, effectiveRole, isImpersonating } = useAuth();
  const isSuperAdmin = effectiveRole === 'super_admin' && !isImpersonating;
  const [previewTab, setPreviewTab] = useState<DashboardStyleTab>('scalp');
  const [isPreviewPaused, setIsPreviewPaused] = useState(false);
  const mtfPreview = useMtfPreview();
  const { isAvailable: hasRecordWall } = useRecordWall();

  // Auto-cycle preview card carousel: Scalping -> Intraday -> Swing
  useEffect(() => {
    if (isPreviewPaused) return;
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }

    const timer = window.setInterval(() => {
      setPreviewTab((current) => {
        const idx = PREVIEW_STYLE_ORDER.indexOf(current);
        return PREVIEW_STYLE_ORDER[(idx + 1) % PREVIEW_STYLE_ORDER.length];
      });
    }, PREVIEW_CYCLE_MS);

    return () => window.clearInterval(timer);
  }, [isPreviewPaused, previewTab]);

  // Responsive guest navbar measurement (wide inline vs narrow native popover)
  const headerRef = useRef<HTMLElement | null>(null);
  const navInnerRef = useRef<HTMLDivElement | null>(null);
  const menuListRef = useRef<HTMLUListElement | null>(null);
  const lastCollapsedWidthRef = useRef<number>(0);
  const isWideRef = useRef<boolean>(false);
  const [fallbackMenuOpen, setFallbackMenuOpen] = useState(false);

  const supportsNativePopover =
    typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover');

  const closeMobileMenu = useCallback(() => {
    setFallbackMenuOpen(false);
    const menuEl = menuListRef.current as (HTMLUListElement & { hidePopover?: () => void }) | null;
    if (menuEl && supportsNativePopover && menuEl.hasAttribute('popover')) {
      try {
        if (menuEl.matches(':popover-open')) {
          menuEl.hidePopover?.();
        }
      } catch {
        // Ignore if already closed
      }
    }
  }, [supportsNativePopover]);

  const handleLogout = useCallback(() => {
    closeMobileMenu();
    if (window.confirm('Sign out of Manna Edge Markets?')) {
      logout();
    }
  }, [closeMobileMenu, logout]);

  useEffect(() => {
    const headerEl = headerRef.current;
    const innerEl = navInnerRef.current;
    const menuEl = menuListRef.current as (HTMLUListElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!headerEl || !innerEl || !menuEl) return;

    // Reset cached collapse width whenever auth state or nav items change
    lastCollapsedWidthRef.current = 0;
    isWideRef.current = false;

    let disposed = false;
    let rafId = 0;

    const syncNavLayout = () => {
      if (disposed) return;
      const currentWidth = headerEl.clientWidth;
      if (!isWideRef.current && lastCollapsedWidthRef.current > 0 && currentWidth <= lastCollapsedWidthRef.current) {
        return;
      }

      const wasOpen = supportsNativePopover && menuEl.hasAttribute('popover') && menuEl.matches(':popover-open');

      headerEl.classList.add('is-measuring');
      headerEl.classList.add('is-wide');
      menuEl.removeAttribute('popover');

      const minWideWidth = user ? 768 : 820;
      const fitsInline = innerEl.scrollWidth <= innerEl.clientWidth + 1 && currentWidth >= minWideWidth;

      if (fitsInline) {
        isWideRef.current = true;
        lastCollapsedWidthRef.current = 0;
        setFallbackMenuOpen(false);
      } else {
        isWideRef.current = false;
        lastCollapsedWidthRef.current = currentWidth;
        headerEl.classList.remove('is-wide');
        if (supportsNativePopover) {
          menuEl.setAttribute('popover', 'auto');
          if (wasOpen) {
            try {
              menuEl.showPopover?.();
            } catch {
              // Ignore if top layer transition rejected
            }
          }
        }
      }

      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        headerEl.classList.remove('is-measuring');
      });
    };

    syncNavLayout();

    const ro = new ResizeObserver(() => {
      syncNavLayout();
    });
    ro.observe(headerEl);
    ro.observe(menuEl);

    document.fonts?.ready?.then(() => {
      if (!disposed) {
        lastCollapsedWidthRef.current = 0;
        syncNavLayout();
      }
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [user, hasRecordWall, supportsNativePopover]);

  const activePreviewData = (() => {
    if (previewTab === 'scalp') {
      const s = mtfPreview.scalp;
      const isLong = (s?.bias || 'long').toLowerCase() === 'long';
      return {
        kicker: 'SCALPING DESK · 15M / 5M',
        symbol: s?.instrument || 'NQ',
        market: (s?.market || 'futures').toUpperCase(),
        strategy: 'MANNA SD · SCALP',
        tf: '5m',
        entryLowNum: Number(s?.entry_zone_low) || undefined,
        entryHighNum: Number(s?.entry_zone_high) || undefined,
        stopNum: Number(s?.stop) || undefined,
        tp1Num: Number(s?.tp1) || undefined,
        tp2Num: Number(s?.tp2) || undefined,
        biasText: isLong ? '▲ LONG' : '▼ SHORT',
        isLong,
        orderType: isLong ? 'BUY LIMIT' : 'SELL LIMIT',
        tfs: '15M · 5M',
        conviction: Math.round(s?.conviction_score || 89),
        stop: s?.stop ?? '20,485.00',
        entry: s ? `${s.entry_zone_low} – ${s.entry_zone_high}` : '20,520 – 20,535',
        tp1: s?.tp1 ?? '20,610.00',
        tp2: s?.tp2 ?? '20,655.00',
        livePrice: s?.current_price ?? '20,528.50',
        statusPill: s?.signal_state === 'active' ? '● IN ENTRY ZONE' : '● SCALP SETUP'
      };
    }
    if (previewTab === 'swing') {
      const s = mtfPreview.swing;
      const isLong = (s?.bias || 'long').toLowerCase() === 'long';
      return {
        kicker: 'SWING DESK · D1 / 4H',
        symbol: s?.instrument || 'GC',
        market: (s?.market || 'futures').toUpperCase(),
        strategy: 'MANNA SD · SWING',
        tf: '4h',
        entryLowNum: Number(s?.entry_zone_low) || undefined,
        entryHighNum: Number(s?.entry_zone_high) || undefined,
        stopNum: Number(s?.stop) || undefined,
        tp1Num: Number(s?.tp1) || undefined,
        tp2Num: Number(s?.tp2) || undefined,
        biasText: isLong ? '▲ LONG' : '▼ SHORT',
        isLong,
        orderType: isLong ? 'BUY LIMIT' : 'SELL LIMIT',
        tfs: '1D · 4H',
        conviction: Math.round(s?.conviction_score || 91),
        stop: s?.stop ?? '2,618.00',
        entry: s ? `${s.entry_zone_low} – ${s.entry_zone_high}` : '2,652 – 2,664',
        tp1: s?.tp1 ?? '2,732.00',
        tp2: s?.tp2 ?? '2,772.00',
        livePrice: s?.current_price ?? '2,659.40',
        statusPill: s?.signal_state === 'active' ? '● IN ENTRY ZONE' : '● SWING SETUP'
      };
    }
    const si = (mtfPreview as { scalp: typeof mtfPreview.scalp; swing: typeof mtfPreview.swing; intraday?: typeof mtfPreview.scalp }).intraday ?? null;
    const isLongI = (si?.bias || 'short').toLowerCase() === 'long';
    return {
      kicker: 'INTRADAY DESK · 1H / 15M',
      symbol: si?.instrument || 'EUR/USD',
      market: (si?.market || 'forex').toUpperCase(),
      strategy: 'MANNA SD',
      tf: '15m',
      entryLowNum: Number(si?.entry_zone_low) || undefined,
      entryHighNum: Number(si?.entry_zone_high) || undefined,
      stopNum: Number(si?.stop) || undefined,
      tp1Num: Number(si?.tp1) || undefined,
      tp2Num: Number(si?.tp2) || undefined,
      biasText: isLongI ? '▲ LONG' : '▼ SHORT',
      isLong: isLongI,
      orderType: isLongI ? 'BUY LIMIT' : 'SELL LIMIT',
      tfs: '1H · 15M',
      conviction: Math.round(si?.conviction_score || 92),
      stop: si?.stop ?? '1.08950',
      entry: si ? `${si.entry_zone_low} – ${si.entry_zone_high}` : '1.0840 – 1.0855',
      tp1: si?.tp1 ?? '1.07600',
      tp2: si?.tp2 ?? '1.07150',
      livePrice: si?.current_price ?? '1.08480',
      statusPill: si?.signal_state === 'active' ? '● IN ENTRY ZONE' : '● INTRADAY SETUP'
    };
  })();

  return (
    <div className="home-page-container">
      <div className="home-grid-overlay" aria-hidden="true" />
      <div className="home-backdrop-glow" aria-hidden="true" />
      <BrandTickerRibbon />

      {/* Sticky Glassmorphic Header */}
      <header ref={headerRef} className={`home-nav ${user ? 'is-authenticated' : ''}`}>
        <a href="#main-content" className="skip-link visually-hidden">
          Skip to main content
        </a>

        <div ref={navInnerRef} className="container nav-container">
          <Link to="/" className="nav-logo" aria-label="Manna Edge Markets Home">
            <span className="logo-emblem" aria-hidden="true">M</span>
            <span className="logo-lockup">
              <span className="logo-text">MANNA EDGE MARKETS</span>
              <span className="logo-subtext font-mono">
                <span className="logo-subtext-full">FUTURES · FOREX · CRYPTO AI</span>
                <span className="logo-subtext-short">FUTURES · FX · CRYPTO</span>
              </span>
            </span>
          </Link>

          {user ? (
            <>
              {/* Single Semantic Authenticated Nav (Inline on Wide, Native Popover on Narrow) */}
              <nav className="home-primary-nav auth-primary-nav" aria-label="Primary">
                <button
                  type="button"
                  className="home-menu-btn"
                  aria-controls="home-site-menu"
                  aria-expanded={!supportsNativePopover ? fallbackMenuOpen : undefined}
                  {...(supportsNativePopover
                    ? ({ popovertarget: 'home-site-menu', popovertargetaction: 'toggle' } as Record<string, string>)
                    : { onClick: () => setFallbackMenuOpen((prev) => !prev) })}
                >
                  <svg
                    className="home-menu-icon"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <line x1="4" y1="7" x2="20" y2="7" />
                    <line x1="4" y1="12" x2="20" y2="12" />
                    <line x1="4" y1="17" x2="20" y2="17" />
                  </svg>
                  <span className="visually-hidden">Menu</span>
                </button>

                <ul
                  id="home-site-menu"
                  ref={menuListRef}
                  className={`home-site-menu auth-site-menu ${fallbackMenuOpen ? 'is-fallback-open' : ''}`}
                  {...(supportsNativePopover ? ({ popover: 'auto' } as Record<string, string>) : {})}
                >
                  {isSuperAdmin && hasRecordWall && (
                    <li>
                      <Link to="/record-wall" className="home-nav-link is-accent" onClick={closeMobileMenu}>
                        Record Wall
                      </Link>
                    </li>
                  )}
                  <li className="auth-user-item">
                    <div className="auth-user-pill" title={`${user.role.toUpperCase()} · ${user.email}`}>
                      <span className="user-role-tag">{user.role.toUpperCase()}</span>
                      <span className="user-email">{user.email}</span>
                    </div>
                  </li>
                  <li className="home-nav-mobile-only home-nav-divider" aria-hidden="true" />
                  <li className="home-nav-mobile-only">
                    <Link to="/dashboard" className="home-nav-link is-gold" onClick={closeMobileMenu}>
                      Live Signals →
                    </Link>
                  </li>
                  <li className="home-nav-mobile-only">
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="home-nav-link home-nav-logout-item"
                    >
                      Logout
                    </button>
                  </li>
                  <li className="home-nav-mobile-only home-nav-theme-row">
                    <span className="home-nav-theme-label font-mono">Theme</span>
                    <ThemeToggle />
                  </li>
                </ul>
              </nav>

              <div className="nav-actions auth-nav-actions">
                <ThemeToggle compact className="home-nav-theme-desktop" />
                <Link to="/dashboard" className="btn-nav-primary">
                  Live Signals
                </Link>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="btn-nav-logout"
                >
                  Logout
                </button>
              </div>
            </>
          ) : (
            <>
              {/* Single Semantic Primary Nav (Inline on Desktop, Native Popover on Mobile) */}
              <nav className="home-primary-nav" aria-label="Primary">
                <button
                  type="button"
                  className="home-menu-btn"
                  aria-controls="home-site-menu"
                  aria-expanded={!supportsNativePopover ? fallbackMenuOpen : undefined}
                  {...(supportsNativePopover
                    ? ({ popovertarget: 'home-site-menu', popovertargetaction: 'toggle' } as Record<string, string>)
                    : { onClick: () => setFallbackMenuOpen((prev) => !prev) })}
                >
                  <svg
                    className="home-menu-icon"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <line x1="4" y1="7" x2="20" y2="7" />
                    <line x1="4" y1="12" x2="20" y2="12" />
                    <line x1="4" y1="17" x2="20" y2="17" />
                  </svg>
                  <span className="visually-hidden">Menu</span>
                </button>

                <ul
                  id="home-site-menu"
                  ref={menuListRef}
                  className={`home-site-menu ${fallbackMenuOpen ? 'is-fallback-open' : ''}`}
                  {...(supportsNativePopover ? ({ popover: 'auto' } as Record<string, string>) : {})}
                >
                  <li>
                    <a href="#preview" className="home-nav-link" onClick={closeMobileMenu}>
                      Live Desk
                    </a>
                  </li>
                  <li>
                    <a href="#markets" className="home-nav-link" onClick={closeMobileMenu}>
                      Markets
                    </a>
                  </li>
                  <li>
                    <a href="#how-it-works" className="home-nav-link" onClick={closeMobileMenu}>
                      How It Works
                    </a>
                  </li>
                  {isSuperAdmin && hasRecordWall && (
                    <li>
                      <Link to="/record-wall" className="home-nav-link is-accent" onClick={closeMobileMenu}>
                        Record Wall
                      </Link>
                    </li>
                  )}
                  <li className="home-nav-mobile-only home-nav-divider" aria-hidden="true" />
                  <li className="home-nav-mobile-only">
                    <Link to="/login" className="home-nav-link" onClick={closeMobileMenu}>
                      Member Sign In
                    </Link>
                  </li>
                  <li className="home-nav-mobile-only">
                    <a
                      href={BOOK_DEMO_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="home-nav-link is-gold"
                      onClick={closeMobileMenu}
                    >
                      Book a Demo →
                    </a>
                  </li>
                  <li className="home-nav-mobile-only home-nav-theme-row">
                    <span className="home-nav-theme-label font-mono">Theme</span>
                    <ThemeToggle />
                  </li>
                </ul>
              </nav>

              <div className="nav-actions guest-nav-actions">
                <ThemeToggle compact className="home-nav-theme-desktop" />
                <Link to="/login" className="btn-nav-outline btn-nav-signin">
                  Sign In
                </Link>
                <a
                  href={BOOK_DEMO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn-nav-primary btn-nav-demo"
                >
                  <CalendarDemoIcon className="nav-demo-icon" />
                  <span>Book a Demo</span>
                </a>
              </div>
            </>
          )}
        </div>

        {user && (
          <div className="home-nav-sub-bar font-mono">
            <div className="container home-sub-bar-container">
              <KillzoneClock />
            </div>
          </div>
        )}
      </header>

      {/* Main Content */}
      <main id="main-content">
        <section className="hero-section container">
          <div className="hero-bento-grid">
            <div className="hero-copy-col">
              <div className="hero-badge">
                <span className="hero-badge-dot" aria-hidden="true" />
                <span>PLUG-AND-PLAY FUTURES, FOREX &amp; CRYPTO AI</span>
              </div>

              <h1 className="hero-title">
                Clear Setups.{' '}
                <span className="hero-title-gold">Without Staring at Charts All Day.</span>
              </h1>

              <p className="hero-subtitle">
                Whether you&apos;re a scalper catching fast moves, an intraday trader working daily sessions, or a swing trader riding multi-day trends — Manna Edge Markets scans 24/7 across Futures, Forex &amp; Crypto, ranks the strongest pairs with EdgeFinder, and lays out your exact entry zone, stop loss, and profit targets in plain sight.
              </p>

              <div className="hero-cta-wrap">
                <div className="hero-cta-group">
                  {!user ? (
                    <>
                      <a
                        href={BOOK_DEMO_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn-hero-main"
                      >
                        <CalendarDemoIcon className="hero-demo-icon" />
                        <span>Book a Live Demo</span>
                      </a>
                      <Link to="/login" className="btn-hero-outline">
                        Member Sign In
                      </Link>
                    </>
                  ) : (
                    <Link to="/dashboard" className="btn-hero-main">
                      Open Live Signals →
                    </Link>
                  )}
                </div>

                {!user && (
                  <p className="hero-trust-note font-mono">
                    Free live walkthrough · Zero pressure · See real-time setups in action
                  </p>
                )}
              </div>

              <div className="hero-kpi-strip">
                <div className="hero-kpi-item is-emerald">
                  <div className="hero-kpi-icon is-emerald" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M13 2L4.5 13.5H11.5L10.5 22L19.5 10.5H12.5L13 2Z" />
                    </svg>
                  </div>
                  <div className="hero-kpi-text">
                    <span className="hero-kpi-val">3 Trading Styles</span>
                    <span className="hero-kpi-lbl font-mono">Scalpers · Intraday · Swing</span>
                  </div>
                </div>
                <div className="hero-kpi-item is-gold">
                  <div className="hero-kpi-icon is-gold" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="12" cy="12" r="9" />
                      <circle cx="12" cy="12" r="4" />
                      <path d="M12 3v3M12 18v3M3 12h3M18 12h3" />
                    </svg>
                  </div>
                  <div className="hero-kpi-text">
                    <span className="hero-kpi-val">EdgeFinder Ranked</span>
                    <span className="hero-kpi-lbl font-mono">Focus Only on Top Markets</span>
                  </div>
                </div>
                <div className="hero-kpi-item is-blue">
                  <div className="hero-kpi-icon is-blue" aria-hidden="true">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3 17L8.5 11.5L12.5 15L21 6.5" />
                      <path d="M16 6.5H21V11.5" />
                    </svg>
                  </div>
                  <div className="hero-kpi-text">
                    <span className="hero-kpi-val">2R–3R Targets</span>
                    <span className="hero-kpi-lbl font-mono">Clear Stop &amp; Profit Levels</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Right Column: Interactive Auto-Cycling 3-Tab Terminal Preview Bento Card */}
            <aside id="preview" className="hero-preview-col" aria-label="Multi-Timeframe Signal Card Preview">
              <div className="hero-preview-halo" aria-hidden="true" />
              <div
                className={`hero-preview-card style-theme-${previewTab}`}
                onMouseEnter={() => setIsPreviewPaused(true)}
                onMouseLeave={() => setIsPreviewPaused(false)}
                onFocus={() => setIsPreviewPaused(true)}
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setIsPreviewPaused(false);
                  }
                }}
              >
                <div className="hp-chrome-bar font-mono">
                  <span className="hp-chrome-live">
                    <span className="hp-chrome-dot" aria-hidden="true" />
                    SEE MANNA EDGE IN ACTION
                  </span>
                  <span className="hp-chrome-sub">
                    {isPreviewPaused ? 'Preview Paused' : 'Auto-Cycling Live Preview'}
                  </span>
                </div>

                <div className="hp-style-tabs font-mono" role="tablist" aria-label="Home Trading Style Tabs">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={previewTab === 'scalp'}
                    className={`hp-style-tab ${previewTab === 'scalp' ? 'is-active' : ''}`}
                    onClick={() => setPreviewTab('scalp')}
                  >
                    <span>⚡ Scalping (15M/5M)</span>
                    {previewTab === 'scalp' && !isPreviewPaused && (
                      <span key="prog-scalp" className="hp-tab-progress" aria-hidden="true" />
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={previewTab === 'intraday'}
                    className={`hp-style-tab ${previewTab === 'intraday' ? 'is-active' : ''}`}
                    onClick={() => setPreviewTab('intraday')}
                  >
                    <span>⏱️ Intraday (1H/15M)</span>
                    {previewTab === 'intraday' && !isPreviewPaused && (
                      <span key="prog-intraday" className="hp-tab-progress" aria-hidden="true" />
                    )}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={previewTab === 'swing'}
                    className={`hp-style-tab ${previewTab === 'swing' ? 'is-active' : ''}`}
                    onClick={() => setPreviewTab('swing')}
                  >
                    <span>🏛️ Swing (D1/4H)</span>
                    {previewTab === 'swing' && !isPreviewPaused && (
                      <span key="prog-swing" className="hp-tab-progress" aria-hidden="true" />
                    )}
                  </button>
                </div>

                <div key={previewTab} className="hp-slide-body">
                  <div className="hp-top-bar font-mono">
                    <span className="hp-preview-kicker">{activePreviewData.kicker}</span>
                    <span className="hp-live-pill">{activePreviewData.statusPill}</span>
                  </div>

                  <div className="hp-header-row">
                    <div>
                      <div className="hp-symbol-line">
                        <span className="hp-symbol">{activePreviewData.symbol}</span>
                        <span className="hp-market font-mono">{activePreviewData.market}</span>
                        <span className="hp-strat font-mono">{activePreviewData.strategy}</span>
                      </div>
                      <div className="hp-sub-badges font-mono">
                        <span className={activePreviewData.isLong ? 'hp-dir-long' : 'hp-dir-short'}>
                          {activePreviewData.biasText}
                        </span>
                        <span className="hp-order">{activePreviewData.orderType}</span>
                        <span className="hp-tf">{activePreviewData.tfs}</span>
                      </div>
                    </div>
                    <div className="hp-conv-badge font-mono">{activePreviewData.conviction}% Conviction</div>
                  </div>

                  {/* Real Live TradingView Lightweight Chart Snapshot inside Hero Preview Card */}
                  <HomePreviewChart
                    symbol={activePreviewData.symbol}
                    timeframe={activePreviewData.tf}
                    market={activePreviewData.market}
                    entryLow={activePreviewData.entryLowNum}
                    entryHigh={activePreviewData.entryHighNum}
                    stop={activePreviewData.stopNum}
                    tp1={activePreviewData.tp1Num}
                    tp2={activePreviewData.tp2Num}
                  />

                  {/* Visual Progress Ladder Preview */}
                  <div className="hp-ladder-box font-mono">
                    <div className="hp-ladder-track">
                      <div className="hp-ladder-risk" />
                      <div className="hp-ladder-profit" />
                      <span className="hp-node is-stop" style={{ left: '4%' }} title={`Stop Loss: ${activePreviewData.stop}`} />
                      <span className="hp-entry-band" style={{ left: '34%' }} title={`Entry Zone: ${activePreviewData.entry}`} />
                      <span className="hp-live-dot" style={{ left: '36%' }} title={`Live Price: ${activePreviewData.livePrice}`} />
                      <span className="hp-node is-tp1" style={{ left: '72%' }} title={`TP1 (+2R): ${activePreviewData.tp1}`} />
                      <span className="hp-node is-tp2" style={{ left: '96%' }} title={`TP2 (+3R): ${activePreviewData.tp2}`} />
                    </div>
                    <div className="hp-ladder-cols">
                      <div title={`Stop Loss: ${activePreviewData.stop}`}>
                        <span className="hp-ll-k">STOP LOSS</span>
                        <span className="hp-ll-v is-red">{activePreviewData.stop}</span>
                      </div>
                      <div
                        className="hp-ll-col-entry"
                        style={{ textAlign: 'center' }}
                        tabIndex={0}
                        title={`Entry Zone: ${activePreviewData.entry}`}
                        aria-label={`Entry Zone: ${activePreviewData.entry}`}
                      >
                        <span className="hp-ll-k">ENTRY ZONE</span>
                        <span className="hp-ll-v is-gold">{activePreviewData.entry}</span>
                        <div className="hp-ll-tooltip font-mono" role="tooltip" aria-hidden="true">
                          <span className="hp-ll-tooltip-label">ENTRY ZONE</span>
                          <span className="hp-ll-tooltip-value">{activePreviewData.entry}</span>
                        </div>
                      </div>
                      <div style={{ textAlign: 'center' }} title={`TP1 (+2R): ${activePreviewData.tp1}`}>
                        <span className="hp-ll-k">TP1 (+2R)</span>
                        <span className="hp-ll-v is-green">{activePreviewData.tp1}</span>
                      </div>
                      <div style={{ textAlign: 'right' }} title={`TP2 (+3R): ${activePreviewData.tp2}`}>
                        <span className="hp-ll-k">TP2 (+3R)</span>
                        <span className="hp-ll-v is-green">{activePreviewData.tp2}</span>
                      </div>
                    </div>
                  </div>

                  <div className="hp-tel-grid font-mono">
                    <div className="hp-tel-item">
                      <span className="hp-tel-k">LIVE FEED</span>
                      <span className="hp-tel-v">{activePreviewData.livePrice} ▲</span>
                    </div>
                    <div className="hp-tel-item">
                      <span className="hp-tel-k">TIMEFRAMES</span>
                      <span className="hp-tel-v is-green">{activePreviewData.tfs}</span>
                    </div>
                  </div>
                </div>

                <div className="hp-carousel-dots" aria-label="Trading style slide indicator">
                  {PREVIEW_STYLE_ORDER.map((styleKey) => (
                    <button
                      key={styleKey}
                      type="button"
                      className={`hp-carousel-dot ${previewTab === styleKey ? 'is-active' : ''}`}
                      aria-label={`Show ${styleKey} setup preview`}
                      aria-pressed={previewTab === styleKey}
                      onClick={() => setPreviewTab(styleKey)}
                    />
                  ))}
                </div>
              </div>
            </aside>
          </div>

          {/* Live Quote Ticker Strip */}
          <div className="hero-ticker-wrap">
            <LiveTickerWidget
              scalpPrice={mtfPreview.scalp?.current_price}
              scalpSymbol={mtfPreview.scalp?.instrument}
              swingPrice={mtfPreview.swing?.current_price}
              swingSymbol={mtfPreview.swing?.instrument}
            />
          </div>
        </section>

        {/* Feature Showcase Grid */}
        <section id="how-it-works" className="features-section container">
          <div className="section-header-block">
            <span className="section-kicker-pill font-mono">HOW MANNA EDGE WORKS</span>
            <h2 className="section-title">
              Everything You Need to Trade Faster —{' '}
              <span className="text-gold-gradient">Without the Guesswork</span>
            </h2>
            <p className="section-lead">
              Stop second-guessing every candle or juggling a dozen conflicting indicators. Manna Edge Markets hands you objective, high-conviction setups in seconds.
            </p>
          </div>

          <div className="features-grid">
            <article className="feature-card">
              <div className="feature-card-top">
                <div className="feature-icon-box" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polygon points="12 2 2 7 12 12 22 7 12 2" />
                    <polyline points="2 17 12 22 22 17" />
                    <polyline points="2 12 12 17 22 12" />
                  </svg>
                </div>
                <span className="feature-step-num font-mono">01</span>
              </div>
              <h3>3 Dedicated Trading Styles</h3>
              <p>
                Switch seamlessly between Scalping, Intraday, and Swing setups so trading fits your schedule — not the other way around.
              </p>
            </article>

            <article className="feature-card">
              <div className="feature-card-top">
                <div className="feature-icon-box" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="9" />
                    <circle cx="12" cy="12" r="4" />
                    <line x1="12" y1="2" x2="12" y2="5" />
                    <line x1="12" y1="19" x2="12" y2="22" />
                    <line x1="2" y1="12" x2="5" y2="12" />
                    <line x1="19" y1="12" x2="22" y2="12" />
                  </svg>
                </div>
                <span className="feature-step-num font-mono">02</span>
              </div>
              <h3>EdgeFinder Ranks the Best Markets</h3>
              <p>
                Stop wasting time flipping through 20 dead charts. EdgeFinder scores and ranks every market in real time so you immediately see where institutional momentum is building.
              </p>
            </article>

            <article className="feature-card">
              <div className="feature-card-top">
                <div className="feature-icon-box" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="10" />
                    <polyline points="12 6 12 12 16 14" />
                  </svg>
                </div>
                <span className="feature-step-num font-mono">03</span>
              </div>
              <h3>Entry, Stop &amp; Targets in 3 Seconds</h3>
              <p>
                Every setup card displays exact Entry Zones, Stop Loss levels, 2R–3R Take-Profit targets, and objective Conviction Scores on one clean visual bar.
              </p>
            </article>

            <article className="feature-card">
              <div className="feature-card-top">
                <div className="feature-icon-box" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                    <path d="M9 12l2 2 4-4" />
                  </svg>
                </div>
                <span className="feature-step-num font-mono">04</span>
              </div>
              <h3>Killzone &amp; Chop Filtering</h3>
              <p>
                Locks your focus on high-liquidity Killzone windows while automatically flagging stale trades and major news traps before you get caught.
              </p>
            </article>
          </div>
        </section>

        {/* Gold-Featured Bottom Conversion Banner */}
        <section className="home-cta-section container" aria-label="Book a Live Demo">
          <div className="home-cta-card">
            <span className="section-kicker-pill font-mono">LIVE DEMO SESSIONS FILL WEEKLY</span>
            <h2 className="home-cta-title">
              Ready to End Chart Fatigue{' '}
              <span className="text-gold-gradient">For Good?</span>
            </h2>
            <p className="home-cta-desc">
              Reserve your free live walkthrough to see <strong>Manna Edge Markets</strong> scan real Futures, Forex &amp; Crypto sessions with exact entries, stops, and targets.
            </p>
            <div className="home-cta-actions">
              {!user ? (
                <>
                  <a
                    href={BOOK_DEMO_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-hero-main"
                  >
                    <CalendarDemoIcon className="hero-demo-icon" />
                    <span>Book Your Live Demo</span>
                  </a>
                  <Link to="/login" className="btn-hero-outline">
                    Member Sign In
                  </Link>
                </>
              ) : (
                <Link to="/dashboard" className="btn-hero-main">
                  Open Live Signals →
                </Link>
              )}
            </div>
            {!user && (
              <p className="home-cta-micro font-mono">
                100% free walkthrough · Zero pressure · Built for disciplined traders
              </p>
            )}
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="home-footer-wrap">
        <div className="home-footer container">
          <div className="home-footer-brand">
            <span className="home-footer-title">MANNA EDGE MARKETS</span>
            <span className="home-footer-tagline font-mono">Clear Numbers. Zero Guesswork.</span>
          </div>
          <div className="home-footer-links font-mono">
            <a href="#preview">Live Desk</a>
            <a href="#markets">Markets</a>
            <a href="#how-it-works">How It Works</a>
            {!user && (
              <>
                <Link to="/login">Sign In</Link>
                <a href={BOOK_DEMO_URL} target="_blank" rel="noopener noreferrer" className="is-gold">
                  Book a Demo
                </a>
              </>
            )}
          </div>
          <span className="home-footer-copy font-mono">© 2026 All Rights Reserved</span>
        </div>
      </footer>
    </div>
  );
};

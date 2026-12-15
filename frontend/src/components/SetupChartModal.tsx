import React, { useEffect, useRef, useState, useCallback, useId, useMemo } from 'react';
import { createPortal } from 'react-dom';
import type { EdgeSetup } from '../types';
import { formatTelegramTradeId } from '../utils/tradeId';
import { fetchActiveSetupsDeduped } from '../utils/activeSetupsClient';
import { useAuth } from '../context/AuthContext';
import type { ChartTimeframe, QuoteSnapshot } from '../utils/chartDataCache';
import { DrawingToolbar } from './chart/DrawingToolbar';
import { DRAWING_COLORS, type DrawingTool } from './chart/chartDrawings';
import {
  LiveChartPane,
  type LiveChartPaneHandle,
  type PaneDrawingStats,
} from './chart/LiveChartPane';
import {
  TIMEFRAMES,
  TIMEZONE_OPTIONS,
  formatPrice,
  formatTzTime,
  getBidAskData,
  getDirectionalBidAsk,
  getInstrumentFormat,
  getSetupTimeframeConfig,
  getTimezoneBadge,
  parseNum,
  parseSetupMetadata,
  safeStorageSet,
  type ExtendedSetup,
} from './chart/chartHelpers';
import './SetupChartModal.css';

export type { ChartTimeframe };
export { TIMEZONE_OPTIONS, getBidAskData, getDirectionalBidAsk };

interface SetupChartModalProps {
  setup: EdgeSetup;
  secondarySetup?: EdgeSetup | null;
  availableSetups?: EdgeSetup[];
  onClose: () => void;
}

/* ── Minimal Crisp SVG Icons (12px–14px, currentColor) ──────────────────── */

const IconArrowBias = ({ isLong }: { isLong: boolean }) => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    {isLong ? (
      <path d="M8 13V3M8 3L3.5 7.5M8 3L12.5 7.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    ) : (
      <path d="M8 3V13M8 13L3.5 8.5M8 13L12.5 8.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    )}
  </svg>
);

const IconGlobe = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.4" />
    <ellipse cx="8" cy="8" rx="2.75" ry="6.25" stroke="currentColor" strokeWidth="1.2" />
    <path d="M2 8H14" stroke="currentColor" strokeWidth="1.2" />
  </svg>
);

const IconSun = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="8" cy="8" r="3.2" stroke="currentColor" strokeWidth="1.5" />
    <path d="M8 1.5V3M8 13V14.5M1.5 8H3M13 8H14.5M3.4 3.4L4.45 4.45M11.55 11.55L12.6 12.6M12.6 3.4L11.55 4.45M4.45 11.55L3.4 12.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

const IconMoon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M13.5 9.8A5.7 5.7 0 0 1 6.2 2.5a5.8 5.8 0 1 0 7.3 7.3Z" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const IconClose = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);

const IconZoomIn = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="7" cy="7" r="4.75" stroke="currentColor" strokeWidth="1.5" />
    <path d="M10.5 10.5L14 14M7 5V9M5 7H9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

const IconZoomOut = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <circle cx="7" cy="7" r="4.75" stroke="currentColor" strokeWidth="1.5" />
    <path d="M10.5 10.5L14 14M5 7H9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

const IconFitAll = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M2.5 5.5V2.5H5.5M10.5 2.5H13.5V5.5M13.5 10.5V13.5H10.5M5.5 13.5H2.5V10.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const IconBidAsk = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M2 5.5H14M2 10.5H14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeDasharray="2 2" />
    <circle cx="5.5" cy="5.5" r="1.5" fill="currentColor" />
    <circle cx="10.5" cy="10.5" r="1.5" fill="currentColor" />
  </svg>
);

const IconCopy = ({ copied }: { copied: boolean }) => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    {copied ? (
      <path d="M3.5 8.5L6.5 11.5L12.5 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    ) : (
      <>
        <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
        <path d="M10.5 3.5V2.8A1.3 1.3 0 0 0 9.2 1.5H2.8A1.3 1.3 0 0 0 1.5 2.8V9.2A1.3 1.3 0 0 0 2.8 10.5H3.5" stroke="currentColor" strokeWidth="1.4" />
      </>
    )}
  </svg>
);

const IconSplitView = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="1.75" y="2.5" width="12.5" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
    <path d="M8 2.5V13.5" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

const IconSyncCrosshair = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M8 1.5V14.5M1.5 8H14.5" stroke="currentColor" strokeWidth="1.35" strokeDasharray="2 2" />
    <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

const IconSwap = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3 5.5H13M10.5 3L13 5.5L10.5 8M13 10.5H3M5.5 8L3 10.5L5.5 13" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const TOOL_LABELS: Record<DrawingTool, string> = {
  cursor: 'Crosshair / Select',
  trendline: 'Trendline — click start & end points',
  hline: 'Horizontal Line — click price level',
  ray: 'Horizontal Ray — click anchor point',
  rect: 'Rectangle Zone — click two corners',
  fib: 'Fib Retracement — click swing high & low',
  long_pos: 'Long Position Box — click entry price',
  short_pos: 'Short Position Box — click entry price',
  measure: 'Measure — click start & end points',
  text: 'Text Note — click chart to place note',
};

export const SetupChartModal: React.FC<SetupChartModalProps> = ({
  setup,
  secondarySetup = null,
  availableSetups,
  onClose,
}) => {
  const { user, effectiveRole } = useAuth();
  const headingId = useId();
  const workspaceId = useId();

  const dialogRef = useRef<HTMLDialogElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const splitGridRef = useRef<HTMLDivElement>(null);
  const leftPaneRef = useRef<LiveChartPaneHandle>(null);
  const rightPaneRef = useRef<LiveChartPaneHandle>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Dual-chart state
  const [isSplitMode, setIsSplitMode] = useState<boolean>(Boolean(secondarySetup));
  const [leftSetup, setLeftSetup] = useState<EdgeSetup>(setup);
  const [rightSetup, setRightSetup] = useState<EdgeSetup | null>(secondarySetup);
  const [activePane, setActivePane] = useState<'left' | 'right'>('left');
  const [splitRatio, setSplitRatio] = useState<number>(50);
  const [isResizingSplit, setIsResizingSplit] = useState<boolean>(false);

  // Sync toggles (Crosshair Sync ON by default per user preference)
  const [syncCrosshair, setSyncCrosshair] = useState<boolean>(true);
  const [syncTimeframe, setSyncTimeframe] = useState<boolean>(false);
  const [syncedTf, setSyncedTf] = useState<ChartTimeframe | null>(null);

  // Crosshair timestamps broadcast between panes
  const [leftCrosshairTime, setLeftCrosshairTime] = useState<number | null>(null);
  const [rightCrosshairTime, setRightCrosshairTime] = useState<number | null>(null);

  // Signal catalog for split pickers (uses passed availableSetups or fetches live setups on demand)
  const [fetchedSetups, setFetchedSetups] = useState<EdgeSetup[]>([]);
  const catalogSetups = useMemo(() => {
    const merged: EdgeSetup[] = [];
    const seen = new Set<string>();
    const add = (s?: EdgeSetup | null) => {
      if (!s || !s.id || seen.has(s.id)) return;
      seen.add(s.id);
      merged.push(s);
    };
    add(setup);
    add(secondarySetup);
    (availableSetups || []).forEach(add);
    fetchedSetups.forEach(add);
    return merged;
  }, [setup, secondarySetup, availableSetups, fetchedSetups]);

  // Keep primary setup synced when parent refreshes live prices/state
  useEffect(() => {
    setLeftSetup((prev) => (prev.id === setup.id ? setup : prev));
  }, [setup]);

  useEffect(() => {
    if (secondarySetup) {
      setRightSetup((prev) => (!prev || prev.id === secondarySetup.id ? secondarySetup : prev));
    }
  }, [secondarySetup]);

  // Keep left/right setups fresh if availableSetups updates
  useEffect(() => {
    if (!availableSetups || availableSetups.length === 0) return;
    setLeftSetup((prev) => availableSetups.find((s) => s.id === prev.id) || prev);
    setRightSetup((prev) => (prev ? availableSetups.find((s) => s.id === prev.id) || prev : prev));
  }, [availableSetups]);

  // Fetch active setups automatically when Split View is opened without a pre-supplied list
  useEffect(() => {
    if (!isSplitMode) return;
    if (availableSetups && availableSetups.length > 1) return;
    if (fetchedSetups.length > 1) return;

    let cancelled = false;
    fetchActiveSetupsDeduped(effectiveRole || 'trader', user?.email || '')
      .then((res) => {
        if (cancelled || !res.ok) return;
        const list = Array.isArray(res.data?.setups) ? (res.data.setups as EdgeSetup[]) : [];
        if (list.length > 0) {
          setFetchedSetups(list);
          setRightSetup((prev) => {
            if (prev) return prev;
            return list.find((s) => s.id !== leftSetup.id) || leftSetup;
          });
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [isSplitMode, availableSetups, fetchedSetups.length, effectiveRole, user?.email, leftSetup]);

  // Shared UI preferences & drawing state
  const [activeTool, setActiveTool] = useState<DrawingTool>('cursor');
  const [activeColor, setActiveColor] = useState<string>(DRAWING_COLORS[0].hex);
  const [magnetMode, setMagnetMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('manna_chart_magnet') === 'true';
    } catch {
      return false;
    }
  });
  const [rightOffset, setRightOffset] = useState<number>(() => {
    try {
      const saved = parseInt(localStorage.getItem('manna_chart_right_offset') || '12', 10);
      return Number.isFinite(saved) && saved >= 0 && saved <= 50 ? saved : 12;
    } catch {
      return 12;
    }
  });
  const [selectedTz, setSelectedTz] = useState<string>(() => {
    return localStorage.getItem('manna_chart_timezone') || 'America/New_York';
  });
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    return (localStorage.getItem('manna_chart_theme') as 'dark' | 'light') || 'dark';
  });
  const [showBidAsk, setShowBidAsk] = useState<boolean>(() => {
    try {
      return localStorage.getItem('manna_chart_show_bid_ask') === 'true';
    } catch {
      return false;
    }
  });
  const [liveStatusMsg, setLiveStatusMsg] = useState('');
  const [copiedTradeId, setCopiedTradeId] = useState(false);

  // Per-pane live summaries for single-chart header/footer & toolbar buttons
  const [paneStats, setPaneStats] = useState<Record<'left' | 'right', PaneDrawingStats>>({
    left: { count: 0, hasSelection: false, canUndo: false },
    right: { count: 0, hasSelection: false, canUndo: false },
  });
  const [leftFeedProvider, setLeftFeedProvider] = useState<string>('');
  const [leftMarketOpen, setLeftMarketOpen] = useState<boolean>(true);
  const [leftQuoteSummary, setLeftQuoteSummary] = useState<{
    price: number;
    quote: QuoteSnapshot | null;
    clockText: string;
    isResolved: boolean;
  }>({ price: 0, quote: null, clockText: '', isResolved: false });
  const [leftScaleState, setLeftScaleState] = useState<{ autoScale: boolean; scaleMode: 'normal' | 'log' | 'percent' }>({
    autoScale: true,
    scaleMode: 'normal',
  });

  // Single-mode timeframe display synced from left pane
  const leftMetadata = useMemo(() => parseSetupMetadata(leftSetup), [leftSetup]);
  const { defaultEntryTf, entryTfLabel, contextTfLabel } = useMemo(
    () => getSetupTimeframeConfig(leftSetup, leftMetadata),
    [leftSetup, leftMetadata]
  );
  const [leftDisplayTf, setLeftDisplayTf] = useState<ChartTimeframe>(defaultEntryTf);
  useEffect(() => {
    setLeftDisplayTf(defaultEntryTf);
  }, [leftSetup.id, defaultEntryTf]);

  useEffect(() => {
    safeStorageSet('manna_chart_theme', theme);
  }, [theme]);

  useEffect(() => {
    safeStorageSet('manna_chart_timezone', selectedTz);
  }, [selectedTz]);

  useEffect(() => {
    safeStorageSet('manna_chart_right_offset', String(rightOffset));
  }, [rightOffset]);

  const announce = useCallback((msg: string) => {
    setLiveStatusMsg('');
    requestAnimationFrame(() => setLiveStatusMsg(msg));
  }, []);

  const getActivePaneHandle = useCallback(() => {
    if (isSplitMode && activePane === 'right') {
      return rightPaneRef.current || leftPaneRef.current;
    }
    return leftPaneRef.current;
  }, [isSplitMode, activePane]);

  const toggleMagnet = useCallback(() => {
    setMagnetMode((prev) => {
      const next = !prev;
      safeStorageSet('manna_chart_magnet', String(next));
      announce(next ? 'Magnet OHLC snap enabled' : 'Magnet OHLC snap disabled');
      return next;
    });
  }, [announce]);

  const toggleBidAsk = useCallback(() => {
    setShowBidAsk((prev) => {
      const next = !prev;
      safeStorageSet('manna_chart_show_bid_ask', String(next));
      announce(next ? 'Bid and Ask lines enabled' : 'Bid and Ask lines hidden');
      return next;
    });
  }, [announce]);

  const handleToggleSplitMode = useCallback(() => {
    setIsSplitMode((prev) => {
      const next = !prev;
      if (next && !rightSetup) {
        const alternative = catalogSetups.find((s) => s.id !== leftSetup.id) || leftSetup;
        setRightSetup(alternative);
      }
      if (!next) {
        setActivePane('left');
        setLeftCrosshairTime(null);
        setRightCrosshairTime(null);
      }
      announce(next ? 'Side-by-side 2-chart view enabled' : 'Single chart view enabled');
      return next;
    });
  }, [rightSetup, catalogSetups, leftSetup, announce]);

  const handleSwapPanes = useCallback(() => {
    if (!rightSetup) return;
    const prevLeft = leftSetup;
    const prevRight = rightSetup;
    setLeftSetup(prevRight);
    setRightSetup(prevLeft);
    announce(`Swapped ${prevLeft.instrument} and ${prevRight.instrument}`);
  }, [leftSetup, rightSetup, announce]);

  const handleStatsChange = useCallback((paneId: 'left' | 'right', stats: PaneDrawingStats) => {
    setPaneStats((prev) => {
      const cur = prev[paneId];
      if (cur.count === stats.count && cur.hasSelection === stats.hasSelection && cur.canUndo === stats.canUndo) {
        return prev;
      }
      return { ...prev, [paneId]: stats };
    });
  }, []);

  const handleFeedProviderChange = useCallback((paneId: 'left' | 'right', provider: string) => {
    if (paneId === 'left') setLeftFeedProvider(provider);
  }, []);

  const handleMarketOpenChange = useCallback((paneId: 'left' | 'right', open: boolean) => {
    if (paneId === 'left') setLeftMarketOpen(open);
  }, []);

  const handleLiveQuoteSummary = useCallback(
    (paneId: 'left' | 'right', summary: { price: number; quote: QuoteSnapshot | null; clockText: string; isResolved: boolean }) => {
      if (paneId === 'left') setLeftQuoteSummary(summary);
    },
    []
  );

  const handleScaleStateChange = useCallback(
    (paneId: 'left' | 'right', state: { autoScale: boolean; scaleMode: 'normal' | 'log' | 'percent' }) => {
      if (paneId === 'left') setLeftScaleState(state);
    },
    []
  );

  const handleTimeframeBroadcast = useCallback(
    (tf: ChartTimeframe) => {
      if (syncTimeframe) {
        setSyncedTf(tf);
      }
    },
    [syncTimeframe]
  );

  const handleSelectColor = useCallback(
    (hex: string) => {
      setActiveColor(hex);
      getActivePaneHandle()?.setSelectedDrawingColor(hex);
    },
    [getActivePaneHandle]
  );

  const handleRequestClose = useCallback(() => {
    const dialog = dialogRef.current;
    if (dialog && dialog.open) {
      dialog.close();
    } else {
      onCloseRef.current();
    }
  }, []);

  // Open native <dialog> in the top layer on mount and wire ESC handling
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (!dialog.open) {
      dialog.showModal();
    }

    const handleClose = () => onCloseRef.current();
    const handleCancel = (e: Event) => {
      const handledLeft = leftPaneRef.current?.clearActiveInteraction() ?? false;
      const handledRight = rightPaneRef.current?.clearActiveInteraction() ?? false;
      if (handledLeft || handledRight) {
        e.preventDefault();
      }
    };
    dialog.addEventListener('close', handleClose);
    dialog.addEventListener('cancel', handleCancel);

    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('cancel', handleCancel);
      if (dialog.open) dialog.close();
    };
  }, []);

  // Roving tabindex fallback for top toolbar only where native focusgroup is unsupported
  useEffect(() => {
    const bar = toolbarRef.current;
    if (!bar || 'focusGroup' in HTMLElement.prototype) return;

    const getItems = () => Array.from(bar.querySelectorAll<HTMLButtonElement>('button:not([disabled])'));
    getItems().forEach((b, i) => {
      b.tabIndex = i === 0 ? 0 : -1;
    });

    const handleFocusIn = (e: FocusEvent) => {
      const items = getItems();
      const target = e.target as HTMLButtonElement | null;
      if (target && items.includes(target)) {
        items.forEach((b) => {
          b.tabIndex = b === target ? 0 : -1;
        });
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const items = getItems();
      if (items.length === 0) return;
      const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (activeIdx === -1) return;

      const rtl = getComputedStyle(bar).direction === 'rtl';
      const step =
        e.key === 'ArrowRight' ? (rtl ? -1 : 1) :
        e.key === 'ArrowLeft' ? (rtl ? 1 : -1) :
        e.key === 'Home' ? -activeIdx :
        e.key === 'End' ? items.length - 1 - activeIdx : 0;

      if (step === 0 && e.key !== 'Home' && e.key !== 'End') return;
      e.preventDefault();
      const nextIdx = (activeIdx + step + items.length) % items.length;
      items[nextIdx].focus();
    };

    bar.addEventListener('focusin', handleFocusIn);
    bar.addEventListener('keydown', handleKeyDown);
    return () => {
      bar.removeEventListener('focusin', handleFocusIn);
      bar.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Resizable split divider pointer handling
  const handleSplitDividerPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsResizingSplit(true);
    const grid = splitGridRef.current;
    if (!grid) return;

    const onMove = (ev: PointerEvent) => {
      const rect = grid.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      setSplitRatio(Math.max(28, Math.min(72, pct)));
    };
    const onUp = () => {
      setIsResizingSplit(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }, []);

  // TradingView-style global keyboard shortcuts
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) {
        return;
      }

      const keyLower = e.key.toLowerCase();

      if ((e.metaKey || e.ctrlKey) && keyLower === 'z') {
        e.preventDefault();
        getActivePaneHandle()?.undoDrawing();
        return;
      }
      if (e.metaKey || e.ctrlKey) return;

      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        getActivePaneHandle()?.deleteSelectedDrawing();
      } else if (e.altKey && keyLower === 'r') {
        e.preventDefault();
        getActivePaneHandle()?.resetView();
      } else if (e.shiftKey && keyLower === 'm') {
        e.preventDefault();
        setActiveTool((prev) => (prev === 'measure' ? 'cursor' : 'measure'));
      } else if (!e.shiftKey && !e.altKey) {
        if (e.key === '+' || e.key === '=') {
          e.preventDefault();
          getActivePaneHandle()?.zoom(true);
        } else if (e.key === '-') {
          e.preventDefault();
          getActivePaneHandle()?.zoom(false);
        } else if (keyLower === 'm') {
          e.preventDefault();
          toggleMagnet();
        } else if (keyLower === 'b') {
          e.preventDefault();
          toggleBidAsk();
        } else if (keyLower === 'v') {
          e.preventDefault();
          setActiveTool('cursor');
        } else if (keyLower === 't') {
          e.preventDefault();
          setActiveTool('trendline');
        } else if (keyLower === 'h') {
          e.preventDefault();
          setActiveTool('hline');
        } else if (keyLower === 'j') {
          e.preventDefault();
          setActiveTool('ray');
        } else if (keyLower === 'r') {
          e.preventDefault();
          setActiveTool('rect');
        } else if (keyLower === 'f') {
          e.preventDefault();
          setActiveTool('fib');
        } else if (keyLower === 'l') {
          e.preventDefault();
          setActiveTool('long_pos');
        } else if (keyLower === 's') {
          e.preventDefault();
          setActiveTool('short_pos');
        } else if (keyLower === 'n') {
          e.preventDefault();
          setActiveTool('text');
        }
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [getActivePaneHandle, toggleMagnet, toggleBidAsk]);

  // Derived metadata for single-chart header & telemetry strips (leftSetup)
  const extSetup = leftSetup as ExtendedSetup;
  const isLong = (leftSetup.bias || 'long').toLowerCase() === 'long';
  const { decimals, minMove } = getInstrumentFormat(leftSetup.instrument);
  const priceEps = minMove * 2;
  const levels: Partial<NonNullable<ExtendedSetup['levels']>> = extSetup.levels || {};

  const entryLow = parseNum(leftSetup.entry_zone_low ?? extSetup.entry_low ?? levels.entryMin ?? levels.entry_low);
  const entryHigh = parseNum(leftSetup.entry_zone_high ?? extSetup.entry_high ?? levels.entryMax ?? levels.entry_high);
  const entryMid =
    parseNum(leftSetup.entry_zone_mid ?? extSetup.entry_mid ?? extSetup.entry_price ?? levels.entryMid) ||
    (entryLow && entryHigh ? (entryLow + entryHigh) / 2 : 0);
  const stopVal = parseNum(leftSetup.stop ?? extSetup.stop_loss ?? levels.stopLoss ?? levels.stop);
  const initialStopVal = parseNum(leftSetup.initial_stop ?? extSetup.initialStop ?? stopVal);
  const tp1Val = parseNum(leftSetup.tp1 ?? extSetup.target1 ?? levels.takeProfit1 ?? levels.tp1);
  const tp2Val = (leftSetup.tp2 || extSetup.target2 || levels.takeProfit2 || levels.tp2)
    ? parseNum(leftSetup.tp2 ?? extSetup.target2 ?? levels.takeProfit2 ?? levels.tp2)
    : undefined;

  const isPending = leftSetup.signal_state === 'awaiting_entry';
  const isActive = leftSetup.signal_state === 'active';
  const isRunner = leftSetup.signal_state === 'runner';
  const isResolved =
    leftSetup.signal_state === 'resolved' ||
    leftSetup.signal_state === 'invalidated' ||
    leftSetup.signal_state === 'superseded';

  const actualEntryTimestamp = leftSetup.entry_triggered_at || leftSetup.entryAt || extSetup.time_entered || null;
  const signalCreatedTimestamp = leftSetup.created_at || leftSetup.createdAt || leftSetup.validatedAt || extSetup.time_signaled || null;
  const resolvedTimestamp = leftSetup.resolved_at || extSetup.time_exited || extSetup.execution_time || extSetup.closed_at;
  const execPrice = parseNum(leftSetup.entry_price_recorded ?? leftSetup.entry_price_executed ?? entryMid);

  const exitPriceVal = parseNum(
    leftSetup.execution_price ?? extSetup.exit_price ?? (
      isResolved && (leftSetup.invalidation_reason || leftSetup.outcome_type)?.includes('tp1') ? tp1Val :
      isResolved && (leftSetup.invalidation_reason || leftSetup.outcome_type)?.includes('tp2') ? (tp2Val || tp1Val) :
      isResolved && (leftSetup.invalidation_reason || leftSetup.outcome_type)?.includes('sl') ? initialStopVal :
      isResolved && (leftSetup.invalidation_reason || leftSetup.outcome_type)?.includes('be') ? execPrice : 0
    )
  );

  const computedFillMinutes = (() => {
    if (leftSetup.time_to_fill_min !== undefined) return leftSetup.time_to_fill_min;
    if (!signalCreatedTimestamp || !actualEntryTimestamp) return undefined;
    const diff = Math.round((new Date(actualEntryTimestamp).getTime() - new Date(signalCreatedTimestamp).getTime()) / 60000);
    return Number.isFinite(diff) && diff >= 0 ? diff : undefined;
  })();

  const computedHeldMinutes = (() => {
    if (leftSetup.holding_duration_min !== undefined) return leftSetup.holding_duration_min;
    if (leftSetup.duration_min !== undefined) return leftSetup.duration_min;
    if (!actualEntryTimestamp || !resolvedTimestamp) return undefined;
    const diff = Math.max(0.1, (new Date(resolvedTimestamp).getTime() - new Date(actualEntryTimestamp).getTime()) / 60000);
    return Number.isFinite(diff) ? Number(diff.toFixed(1)) : undefined;
  })();

  const outcomeR = leftSetup.realized_r !== undefined ? leftSetup.realized_r : (
    (leftSetup.outcome_type || leftSetup.invalidation_reason)?.includes('tp2')
      ? Number((0.80 * (leftSetup.r_multiple_1 || 2.0) + 0.20 * (leftSetup.r_multiple_2 || 3.0)).toFixed(2))
      : (leftSetup.outcome_type || leftSetup.invalidation_reason)?.includes('tp1')
        ? Number((0.80 * (leftSetup.r_multiple_1 || 2.0)).toFixed(2))
        : (leftSetup.outcome_type || leftSetup.invalidation_reason)?.includes('sl') ? -1.0
        : (leftSetup.outcome_type || leftSetup.invalidation_reason)?.includes('be') ? 0.0 : undefined
  );
  const outcomePl = leftSetup.realized_pl !== undefined ? leftSetup.realized_pl : (outcomeR !== undefined ? outcomeR * 100 : undefined);

  const tradeTelegramId = formatTelegramTradeId(leftSetup);
  const isMannaSnd =
    leftSetup.strategy_id === 'manna_snd' ||
    leftMetadata.engine === 'manna_snd' ||
    Boolean(leftMetadata.htf_demand_proximal || leftMetadata.htf_supply_proximal);

  const htfProximal = parseNum(leftMetadata.htf_curve_proximal);
  const htfDistal = parseNum(leftMetadata.htf_curve_distal);
  const htfType = (leftMetadata.htf_curve_type || (isLong ? 'demand' : 'supply')).toLowerCase();
  const curveLocation = leftMetadata.curveLocation || (isLong ? 'low' : 'high');
  const trend15m = leftMetadata.trendLtf || leftMetadata.trend15m || 'up';
  const formation = leftMetadata.formation || leftMetadata.entry_zone_formation || (isLong ? 'Rally-Base-Rally' : 'Drop-Base-Drop');
  const activeDemandProx = parseNum(leftMetadata.htf_demand_proximal || (htfType === 'demand' ? htfProximal : (entryLow ? entryLow * 0.995 : 0)));
  const activeDemandDist = parseNum(leftMetadata.htf_demand_distal || (htfType === 'demand' ? htfDistal : (activeDemandProx ? activeDemandProx * 0.997 : 0)));
  const activeSupplyProx = parseNum(leftMetadata.htf_supply_proximal || (htfType === 'supply' ? htfProximal : (entryHigh ? entryHigh * 1.005 : 0)));
  const activeSupplyDist = parseNum(leftMetadata.htf_supply_distal || (htfType === 'supply' ? htfDistal : (activeSupplyProx ? activeSupplyProx * 1.003 : 0)));

  const primaryEntryPrice = execPrice > 0 ? execPrice : (entryMid > 0 ? entryMid : (entryLow + entryHigh) / 2);
  const isBeStop = primaryEntryPrice > 0 && stopVal > 0 && Math.abs(stopVal - primaryEntryPrice) <= priceEps;
  const effectivePrice = leftQuoteSummary.price;
  const liveBidAsk = getBidAskData(leftSetup.instrument, effectivePrice, leftQuoteSummary.quote);

  const statusMeta = isPending
    ? { cls: 'pending', short: 'PENDING', full: 'PENDING ENTRY · AWAITING FILL' }
    : isRunner
      ? { cls: 'runner', short: 'RUNNER +2R', full: 'ACTIVE RUNNER · TP1 +2R LOGGED · TRACKING TP2' }
      : isActive
        ? { cls: 'active', short: 'ACTIVE', full: 'ACTIVE TRADE · IN POSITION' }
        : { cls: 'resolved', short: 'RESOLVED', full: 'RESOLVED TRADE · REVIEW' };

  const handleCopyTradeId = async () => {
    try {
      await navigator.clipboard.writeText(tradeTelegramId);
      setCopiedTradeId(true);
      announce(`Copied trade ID ${tradeTelegramId}`);
      setTimeout(() => setCopiedTradeId(false), 2000);
    } catch {
      announce('Copy failed');
    }
  };

  const activeStats = paneStats[isSplitMode ? activePane : 'left'];
  const toolbarFocusGroupAttrs = { focusgroup: 'toolbar wrap' } as Record<string, string>;

  return createPortal(
    <dialog
      ref={dialogRef}
      aria-labelledby={headingId}
      className={`chart-modal-dialog theme-${theme}${isSplitMode ? ' is-split-dialog' : ''}`}
    >
      <div className="chart-modal-content">
        <p role="status" className="sr-only">{liveStatusMsg}</p>

        {/* Tier 1: Primary Identity, Dual-Chart Layout Switcher & Window Controls */}
        <header className="chart-modal-header">
          <div className="header-left">
            {isSplitMode ? (
              <>
                <h2 id={headingId} className="chart-symbol">
                  {leftSetup.instrument} <span className="split-vs-sep">vs</span> {rightSetup?.instrument || leftSetup.instrument}
                </h2>
                <span className="state-status-tag runner">
                  <span className="status-dot" aria-hidden="true" />
                  <span>DUAL LIVE TERMINAL</span>
                </span>
              </>
            ) : (
              <>
                <h2 id={headingId} className="chart-symbol">{leftSetup.instrument}</h2>
                <span className={`bias-tag ${isLong ? 'long' : 'short'}`}>
                  <IconArrowBias isLong={isLong} />
                  <span>{isLong ? 'LONG' : 'SHORT'}</span>
                </span>
                <button
                  type="button"
                  className={`chart-trade-id-badge ${copiedTradeId ? 'is-copied' : ''}`}
                  title={`Trade ID: ${leftSetup.id} — Click to copy ${tradeTelegramId}`}
                  onClick={handleCopyTradeId}
                >
                  <IconCopy copied={copiedTradeId} />
                  <span>{copiedTradeId ? 'COPIED' : tradeTelegramId}</span>
                </button>
                <span className={`state-status-tag ${statusMeta.cls}`} title={statusMeta.full}>
                  <span className="status-dot" aria-hidden="true" />
                  <span className="full-label">{statusMeta.full}</span>
                  <span className="short-label">{statusMeta.short}</span>
                </span>
                <div className="context-chips" aria-label="Market context">
                  <span className="ctx-chip">{(leftSetup.market || 'futures').toUpperCase()}</span>
                  <span className="ctx-chip">
                    <span className="full-label">{(leftSetup.killzone_origin || 'NY AM').toUpperCase()} SESSION</span>
                    <span className="short-label">{(leftSetup.killzone_origin || 'NY AM').toUpperCase()}</span>
                  </span>
                  <span className="ctx-chip feed-chip">
                    <span className="live-pulse" aria-hidden="true" />
                    <span className="full-label">{leftFeedProvider || (leftSetup.instrument?.includes('/') ? 'IC MARKETS RAW ECN' : 'FUTURES FEED')}</span>
                    <span className="short-label">{leftFeedProvider || (leftSetup.instrument?.includes('/') ? 'IC MARKETS' : 'FUTURES')}</span>
                  </span>
                </div>
              </>
            )}
          </div>

          <div className="header-right">
            <button
              type="button"
              className="header-action-btn split-toggle-btn"
              aria-pressed={isSplitMode}
              onClick={handleToggleSplitMode}
              title={isSplitMode ? 'Switch to single chart' : 'Compare two signals side-by-side'}
            >
              <IconSplitView />
              <span>{isSplitMode ? '2-Chart Split' : 'Split 2-Chart'}</span>
            </button>

            <label className="tz-selector-wrapper" title="Chart display timezone (does not alter signal execution)">
              <IconGlobe />
              <span className="tz-label">TZ</span>
              <select
                aria-label="Chart timezone"
                className="tz-select"
                value={selectedTz}
                onChange={(e) => setSelectedTz(e.target.value)}
              >
                {TIMEZONE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </label>

            <button
              type="button"
              className="header-action-btn"
              aria-pressed={theme === 'dark'}
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              title={`Switch to ${theme === 'dark' ? 'Light' : 'Dark'} Mode`}
            >
              {theme === 'dark' ? <IconSun /> : <IconMoon />}
              <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
            </button>

            <button
              type="button"
              className="close-btn"
              onClick={handleRequestClose}
              title="Close Chart (ESC)"
            >
              <IconClose />
              <span>Close</span>
              <kbd className="esc-kbd">ESC</kbd>
            </button>
          </div>
        </header>

        {/* Tier 2: Accessible Chart Toolbar */}
        <div className="chart-modal-toolbar">
          <div
            ref={toolbarRef}
            role="toolbar"
            aria-label="Chart controls"
            aria-controls={workspaceId}
            {...toolbarFocusGroupAttrs}
            className="toolbar-left"
          >
            {!isSplitMode && (
              <>
                <div role="group" aria-label="Timeframe" className="tf-selector">
                  {TIMEFRAMES.map((tf) => {
                    const isEntryStandard = tf.id === defaultEntryTf;
                    return (
                      <button
                        key={tf.id}
                        type="button"
                        aria-pressed={leftDisplayTf === tf.id}
                        onClick={() => {
                          setLeftDisplayTf(tf.id);
                          leftPaneRef.current?.setTimeframeDirect(tf.id);
                        }}
                        title={isEntryStandard ? `${tf.title} (Setup Entry Timeframe)` : tf.title}
                      >
                        <span>{tf.label}</span>
                        {isEntryStandard && <span className="tf-star" aria-label="Entry standard">★</span>}
                      </button>
                    );
                  })}
                </div>
                <span role="separator" aria-orientation="vertical" className="toolbar-sep" />
              </>
            )}

            <div role="group" aria-label="Chart zoom and fit" className="zoom-toolbar">
              <button
                type="button"
                className="zoom-btn"
                aria-label="Zoom in"
                onClick={() => getActivePaneHandle()?.zoom(true)}
                title="Zoom In (+)"
              >
                <IconZoomIn />
              </button>
              <button
                type="button"
                className="zoom-btn"
                aria-label="Zoom out"
                onClick={() => getActivePaneHandle()?.zoom(false)}
                title="Zoom Out (-)"
              >
                <IconZoomOut />
              </button>
              <button
                type="button"
                className="reset-view-btn"
                onClick={() => getActivePaneHandle()?.fitAll()}
                title="Fit all candles & levels on active chart"
              >
                <IconFitAll />
                <span>Fit All</span>
              </button>
            </div>

            <span role="separator" aria-orientation="vertical" className="toolbar-sep" />

            <div role="group" aria-label="Display and sync tools" className="tv-tools-group">
              {isSplitMode && (
                <>
                  <button
                    type="button"
                    className="tv-tool-btn"
                    aria-pressed={syncCrosshair}
                    onClick={() => {
                      setSyncCrosshair((prev) => {
                        const next = !prev;
                        if (!next) {
                          setLeftCrosshairTime(null);
                          setRightCrosshairTime(null);
                        }
                        announce(next ? 'Synced crosshair enabled across both charts' : 'Independent crosshairs enabled');
                        return next;
                      });
                    }}
                    title="Sync crosshair timestamp across both charts"
                  >
                    <IconSyncCrosshair />
                    <span>Sync Crosshair</span>
                  </button>

                  <button
                    type="button"
                    className="tv-tool-btn"
                    aria-pressed={syncTimeframe}
                    onClick={() => {
                      setSyncTimeframe((prev) => {
                        const next = !prev;
                        if (next) {
                          const currentTf = getActivePaneHandle()?.getTimeframe() || defaultEntryTf;
                          setSyncedTf(currentTf);
                        } else {
                          setSyncedTf(null);
                        }
                        announce(next ? 'Timeframes locked across both charts' : 'Independent timeframes enabled');
                        return next;
                      });
                    }}
                    title="Keep both charts on the same timeframe"
                  >
                    <span>Sync TF</span>
                  </button>

                  <button
                    type="button"
                    className="tv-tool-btn"
                    onClick={handleSwapPanes}
                    title="Swap left and right charts"
                  >
                    <IconSwap />
                    <span>Swap</span>
                  </button>
                </>
              )}

              <button
                type="button"
                className="bid-ask-toggle-btn"
                aria-pressed={showBidAsk}
                onClick={toggleBidAsk}
                title={showBidAsk ? 'Hide Bid & Ask lines (B)' : 'Show Bid & Ask lines on chart (B)'}
              >
                <IconBidAsk />
                <span>Bid / Ask</span>
                <span className="toggle-pill">{showBidAsk ? 'ON' : 'OFF'}</span>
              </button>
            </div>
          </div>

          <div className="toolbar-right">
            {activeTool !== 'cursor' ? (
              <span className="tv-active-tool-pill" role="status">
                {TOOL_LABELS[activeTool]} · ESC to cancel
              </span>
            ) : (
              <>
                <div className="tv-offset-control" title="Right margin space in bars">
                  <span className="tv-offset-badge">{rightOffset}b</span>
                  <input
                    type="range"
                    min={0}
                    max={45}
                    step={1}
                    value={rightOffset}
                    aria-label="Chart right bar offset"
                    className="tv-offset-slider"
                    onChange={(e) => setRightOffset(Number(e.target.value))}
                  />
                  {rightOffset !== 12 && (
                    <button
                      type="button"
                      className="tv-offset-reset"
                      onClick={() => setRightOffset(12)}
                      title="Reset right offset to 12 bars"
                      aria-label="Reset right offset"
                    >
                      ↺
                    </button>
                  )}
                </div>
                <span className="chart-shortcuts-hint">
                  T line · H hline · R box · F fib · L/S pos · M magnet
                </span>
              </>
            )}
          </div>
        </div>

        {/* Tier 3 & 4: Full Telemetry Strips in Single-Chart Mode */}
        {!isSplitMode && isResolved && (
          <div className="trade-review-audit-strip">
            <div className="audit-card entry-card">
              <div className="audit-card-title">
                <span>ENTRY</span>
                <span className="audit-card-badge">
                  {!actualEntryTimestamp ? 'NOT ENTERED' : computedFillMinutes !== undefined ? `${computedFillMinutes}m fill` : 'FILLED'}
                </span>
              </div>
              <div className="audit-card-main">
                {actualEntryTimestamp ? formatPrice(execPrice > 0 ? execPrice : entryMid, decimals) : '--'}
              </div>
              <div className="audit-card-sub">Zone {formatPrice(entryLow, decimals)} – {formatPrice(entryHigh, decimals)}</div>
              <div className="audit-card-time">
                {actualEntryTimestamp
                  ? `${formatTzTime(Math.floor(new Date(actualEntryTimestamp).getTime() / 1000), selectedTz, true)} ${getTimezoneBadge(selectedTz)}`
                  : 'Cancelled before entry'}
              </div>
            </div>

            <div className="audit-card stop-card">
              <div className="audit-card-title">
                <span>INITIAL STOP</span>
                <span className="audit-card-badge stop-badge">-1.00R</span>
              </div>
              <div className="audit-card-main">{formatPrice(initialStopVal > 0 ? initialStopVal : stopVal, decimals)}</div>
              <div className="audit-card-sub">
                Risk {(execPrice > 0 && initialStopVal > 0) ? Math.abs(execPrice - initialStopVal).toFixed(decimals) : '--'}
              </div>
              <div className="audit-card-time">
                {Math.abs(stopVal - initialStopVal) > priceEps ? `BE Stop: ${formatPrice(stopVal, decimals)}` : 'Initial Stop'}
              </div>
            </div>

            <div className="audit-card targets-card">
              <div className="audit-card-title">
                <span>TARGETS</span>
                <span className="audit-card-badge tp-badge">TP1 / TP2</span>
              </div>
              <div className="audit-card-main">
                <span>TP1 {formatPrice(tp1Val, decimals)}</span>
                <span className="r-pill">+{leftSetup.r_multiple_1 || 2.0}R</span>
              </div>
              <div className="audit-card-sub">
                TP2 {tp2Val && tp2Val > 0 ? `${formatPrice(tp2Val, decimals)} (+${leftSetup.r_multiple_2 || 3.0}R)` : 'None'}
              </div>
              <div className="audit-card-time">
                {leftSetup.strategy_id || 'manna_snd'} · {leftSetup.conviction_score || 85}% conviction
              </div>
            </div>

            <div className={`audit-card result-card ${outcomeR !== undefined && outcomeR > 0 ? 'is-win' : outcomeR !== undefined && outcomeR < 0 ? 'is-loss' : 'is-be'}`}>
              <div className="audit-card-title">
                <span>END RESULT</span>
                <span className={`audit-card-badge result-pill ${outcomeR !== undefined && outcomeR > 0 ? 'win' : outcomeR !== undefined && outcomeR < 0 ? 'loss' : 'be'}`}>
                  {(leftSetup.outcome_type || leftSetup.invalidation_reason || 'RESOLVED').toUpperCase()}
                </span>
              </div>
              <div className="audit-card-main result-val">
                {outcomeR !== undefined ? `${outcomeR > 0 ? '+' : ''}${outcomeR.toFixed(2)}R` : '--'}
                {outcomePl !== undefined && (
                  <span className="dollar-val">({outcomePl >= 0 ? '+$' : '-$'}{Math.abs(outcomePl).toFixed(2)})</span>
                )}
              </div>
              <div className="audit-card-sub">Exit {formatPrice(exitPriceVal, decimals)}</div>
              <div className="audit-card-time">
                Held {computedHeldMinutes !== undefined ? `${computedHeldMinutes}m` : '--'} · {resolvedTimestamp ? `${formatTzTime(Math.floor(new Date(resolvedTimestamp).getTime() / 1000), selectedTz, true)} ${getTimezoneBadge(selectedTz)}` : '--'}
              </div>
            </div>
          </div>
        )}

        {!isSplitMode && !isResolved && (
          <div className="level-legend-bar" aria-label="Trade price levels">
            <div className="level-metric tf-metric">
              <span className="metric-label">VIEW</span>
              <span className="metric-value">
                {leftDisplayTf.toUpperCase()}
                {leftDisplayTf === defaultEntryTf && <span className="metric-tag">EXEC STD</span>}
              </span>
            </div>
            <div className="level-metric entry">
              <span className="metric-dot" aria-hidden="true" />
              <span className="metric-label">{isPending ? 'PENDING ZONE' : 'ENTRY ZONE'}</span>
              <span className="metric-value">{formatPrice(entryLow, decimals)} – {formatPrice(entryHigh, decimals)}</span>
            </div>
            {(actualEntryTimestamp || signalCreatedTimestamp) && (
              <div className="level-metric">
                <span className="metric-label">{actualEntryTimestamp ? 'ENTERED' : 'SENT'}</span>
                <span className="metric-value">
                  {formatTzTime(
                    Math.floor(new Date((actualEntryTimestamp || signalCreatedTimestamp)!).getTime() / 1000),
                    selectedTz,
                    false
                  )} {getTimezoneBadge(selectedTz)}
                </span>
              </div>
            )}
            <div className={`level-metric ${isBeStop ? 'be' : 'stop'}`}>
              <span className="metric-dot" aria-hidden="true" />
              <span className="metric-label">{isBeStop ? 'BE STOP' : 'STOP LOSS'}</span>
              <span className="metric-value">{formatPrice(stopVal, decimals)}</span>
            </div>
            <div className="level-metric tp">
              <span className="metric-dot" aria-hidden="true" />
              <span className="metric-label">TP1 (+{leftSetup.r_multiple_1 || 2.0}R){isRunner ? ' ✓' : ''}</span>
              <span className="metric-value">{formatPrice(tp1Val, decimals)}</span>
            </div>
            {tp2Val && tp2Val > 0 && (
              <div className="level-metric tp">
                <span className="metric-dot" aria-hidden="true" />
                <span className="metric-label">TP2 (+{leftSetup.r_multiple_2 || 3.0}R)</span>
                <span className="metric-value">{formatPrice(tp2Val, decimals)}</span>
              </div>
            )}
            {effectivePrice > 0 && (
              <div className="level-metric live">
                <span className="metric-dot" aria-hidden="true" />
                <span className="metric-label">LIVE PRICE</span>
                <span className="metric-value">{formatPrice(effectivePrice, decimals)}</span>
              </div>
            )}
          </div>
        )}

        {!isSplitMode && isMannaSnd && (
          <div className="manna-snd-legend-bar" aria-label="Manna SnD indicators">
            <span className="snd-badge">MANNA SND</span>
            <span className="snd-item curve">
              <span className="snd-k">{contextTfLabel} CURVE</span>
              <strong>{curveLocation.toUpperCase()}</strong>
            </span>
            {activeDemandProx > 0 && (
              <span className="snd-item demand">
                <span className="snd-dot" aria-hidden="true" />
                <span className="snd-k">{contextTfLabel} DEMAND</span>
                <span>{formatPrice(activeDemandProx, decimals)} – {formatPrice(activeDemandDist, decimals)}</span>
              </span>
            )}
            {activeSupplyProx > 0 && (
              <span className="snd-item supply">
                <span className="snd-dot" aria-hidden="true" />
                <span className="snd-k">{contextTfLabel} SUPPLY</span>
                <span>{formatPrice(activeSupplyProx, decimals)} – {formatPrice(activeSupplyDist, decimals)}</span>
              </span>
            )}
            <span className="snd-item trend">
              <span className="snd-k">{entryTfLabel} TREND</span>
              <strong>{trend15m.toUpperCase()}</strong>
            </span>
            <span className="snd-item zone">
              <span className="snd-k">{entryTfLabel} ZONE</span>
              <strong>{formation}</strong>
              <span className="snd-range">({formatPrice(entryLow, decimals)} – {formatPrice(entryHigh, decimals)})</span>
            </span>
          </div>
        )}

        {/* TradingView Chart Workspace: Left Drawing Rail + Single or Dual Resizable Panes */}
        <div id={workspaceId} className="chart-workspace-body">
          <DrawingToolbar
            activeTool={activeTool}
            onSelectTool={(tool) => {
              setActiveTool(tool);
              announce(TOOL_LABELS[tool]);
            }}
            activeColor={activeColor}
            onSelectColor={handleSelectColor}
            magnetMode={magnetMode}
            onToggleMagnet={toggleMagnet}
            canUndo={activeStats.canUndo}
            onUndo={() => getActivePaneHandle()?.undoDrawing()}
            hasSelection={activeStats.hasSelection}
            onDeleteSelected={() => getActivePaneHandle()?.deleteSelectedDrawing()}
            drawingCount={activeStats.count}
            onClearAll={() => getActivePaneHandle()?.clearAllDrawings()}
            controlsId={workspaceId}
          />

          <div
            ref={splitGridRef}
            className={`chart-panes-grid${isSplitMode ? ' is-dual' : ' is-single'}${isResizingSplit ? ' is-resizing' : ''}`}
            style={
              isSplitMode
                ? ({
                    gridTemplateColumns: `minmax(0, ${splitRatio}%) 6px minmax(0, ${100 - splitRatio}%)`,
                  } as React.CSSProperties)
                : undefined
            }
          >
            <LiveChartPane
              ref={leftPaneRef}
              paneId="left"
              setup={leftSetup}
              isSplitMode={isSplitMode}
              isActivePane={activePane === 'left'}
              onActivatePane={() => setActivePane('left')}
              availableSetups={catalogSetups}
              onChangeSetup={(next) => {
                setLeftSetup(next);
                announce(`Chart A switched to ${next.instrument}`);
              }}
              theme={theme}
              selectedTz={selectedTz}
              showBidAsk={showBidAsk}
              magnetMode={magnetMode}
              rightOffset={rightOffset}
              activeTool={activeTool}
              activeColor={activeColor}
              onToolCompleted={() => setActiveTool('cursor')}
              onSelectTool={setActiveTool}
              syncCrosshair={syncCrosshair}
              externalCrosshairTime={rightCrosshairTime}
              onCrosshairTimeChange={setLeftCrosshairTime}
              syncedTimeframe={syncedTf}
              syncTimeframe={syncTimeframe}
              onTimeframeBroadcast={(tf) => {
                setLeftDisplayTf(tf);
                handleTimeframeBroadcast(tf);
              }}
              onStatsChange={handleStatsChange}
              onFeedProviderChange={handleFeedProviderChange}
              onMarketOpenChange={handleMarketOpenChange}
              onLiveQuoteSummary={handleLiveQuoteSummary}
              onScaleStateChange={handleScaleStateChange}
              onAnnounce={announce}
            />

            {isSplitMode && (
              <>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize side-by-side charts"
                  tabIndex={0}
                  className="chart-split-divider"
                  title="Drag to resize · Double-click for 50/50"
                  onPointerDown={handleSplitDividerPointerDown}
                  onDoubleClick={() => setSplitRatio(50)}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowLeft') setSplitRatio((r) => Math.max(28, r - 4));
                    if (e.key === 'ArrowRight') setSplitRatio((r) => Math.min(72, r + 4));
                    if (e.key === 'Home') setSplitRatio(50);
                  }}
                />

                <LiveChartPane
                  ref={rightPaneRef}
                  paneId="right"
                  setup={rightSetup || leftSetup}
                  isSplitMode={isSplitMode}
                  isActivePane={activePane === 'right'}
                  onActivatePane={() => setActivePane('right')}
                  availableSetups={catalogSetups}
                  onChangeSetup={(next) => {
                    setRightSetup(next);
                    announce(`Chart B switched to ${next.instrument}`);
                  }}
                  theme={theme}
                  selectedTz={selectedTz}
                  showBidAsk={showBidAsk}
                  magnetMode={magnetMode}
                  rightOffset={rightOffset}
                  activeTool={activeTool}
                  activeColor={activeColor}
                  onToolCompleted={() => setActiveTool('cursor')}
                  onSelectTool={setActiveTool}
                  syncCrosshair={syncCrosshair}
                  externalCrosshairTime={leftCrosshairTime}
                  onCrosshairTimeChange={setRightCrosshairTime}
                  syncedTimeframe={syncedTf}
                  syncTimeframe={syncTimeframe}
                  onTimeframeBroadcast={handleTimeframeBroadcast}
                  onStatsChange={handleStatsChange}
                  onAnnounce={announce}
                />
              </>
            )}
          </div>
        </div>

        {/* Bottom Terminal Status Bar (Single-Chart Mode keeps full bar; Split Mode keeps lean global clock/sync bar) */}
        {!isSplitMode ? (
          <footer className="tv-chart-footer tl-bottom-bar" aria-label="Chart status and scale controls">
            <div className="tv-footer-left">
              {activeTool !== 'cursor' ? (
                <span className="tv-measure-hint">
                  {TOOL_LABELS[activeTool].toUpperCase()} · PRESS ESC TO EXIT TOOL
                </span>
              ) : (
                <>
                  <span className={`tl-stream-badge ${isResolved ? 'review' : (leftMarketOpen ? 'live' : 'closed')}`}>
                    {isResolved ? 'REVIEW MODE' : (leftMarketOpen ? 'LIVE STREAM' : 'MARKET CLOSED')}
                  </span>

                  {effectivePrice > 0 && (
                    <div className="tl-bid-ask-strip" aria-label="Live bid, ask, and spread">
                      <span className="tl-quote-bid">Bid: {liveBidAsk.bid.toFixed(liveBidAsk.decimals)}</span>
                      <span className="tl-quote-sep">|</span>
                      <span className="tl-quote-ask">Ask: {liveBidAsk.ask.toFixed(liveBidAsk.decimals)}</span>
                      <span className="tl-quote-sep">|</span>
                      <span className="tl-quote-spr">
                        Spr: {(leftSetup.instrument.includes('/')
                          ? (liveBidAsk.spread / (leftSetup.instrument.toUpperCase().includes('JPY') ? 0.01 : 0.0001)).toFixed(1)
                          : liveBidAsk.spread.toFixed(liveBidAsk.decimals)
                        )}{leftSetup.instrument.includes('/') ? 'p' : ` ${liveBidAsk.unit}`}
                      </span>
                    </div>
                  )}

                  <span className="tv-footer-sep" aria-hidden="true" />
                  <span className="tv-footer-clock" title="Live chart clock in selected timezone">
                    {leftQuoteSummary.clockText || '--:--:--'}
                  </span>
                </>
              )}
            </div>

            <div className="tv-footer-right">
              <div className="tv-scale-modes" role="group" aria-label="Price scale modes">
                <button
                  type="button"
                  className="tv-scale-btn tl-auto-btn"
                  aria-pressed={leftScaleState.autoScale}
                  onClick={() => leftPaneRef.current?.toggleAutoScale()}
                  title="Toggle Auto-Fit Price Axis"
                >
                  auto
                </button>
                <button
                  type="button"
                  className="tv-scale-btn"
                  aria-pressed={leftScaleState.scaleMode === 'percent'}
                  onClick={() => leftPaneRef.current?.toggleScaleMode('percent')}
                  title="Toggle Percentage Price Scale"
                >
                  %
                </button>
                <button
                  type="button"
                  className="tv-scale-btn"
                  aria-pressed={leftScaleState.scaleMode === 'log'}
                  onClick={() => leftPaneRef.current?.toggleScaleMode('log')}
                  title="Toggle Logarithmic Price Scale"
                >
                  log
                </button>
                <button
                  type="button"
                  className="tv-scale-btn"
                  onClick={() => leftPaneRef.current?.resetView()}
                  title="Reset Chart View (Alt+R)"
                >
                  reset
                </button>
              </div>

              <span className="tv-footer-sep" aria-hidden="true" />

              <label className="tl-footer-tz" title="Chart display timezone">
                <IconGlobe />
                <select
                  aria-label="Footer chart timezone"
                  className="tl-footer-tz-select"
                  value={selectedTz}
                  onChange={(e) => setSelectedTz(e.target.value)}
                >
                  {TIMEZONE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{getTimezoneBadge(opt.value)}</option>
                  ))}
                </select>
              </label>

              {!isResolved && effectivePrice > 0 && (
                <div className="tl-live-quote-pills" aria-label="Live sell and buy prices">
                  <span className="tl-quote-pill sell" title="Live Bid Price">
                    <span className="tl-pill-side">SELL</span>
                    <span className="tl-pill-px">{liveBidAsk.bid.toFixed(liveBidAsk.decimals)}</span>
                  </span>
                  <span className="tl-quote-pill buy" title="Live Ask Price">
                    <span className="tl-pill-side">BUY</span>
                    <span className="tl-pill-px">{liveBidAsk.ask.toFixed(liveBidAsk.decimals)}</span>
                  </span>
                </div>
              )}
            </div>
          </footer>
        ) : (
          <footer className="tv-chart-footer tl-bottom-bar split-global-footer" aria-label="Dual chart workspace status">
            <div className="tv-footer-left">
              <span className="tl-stream-badge live">
                ACTIVE: {activePane === 'left' ? `A · ${leftSetup.instrument}` : `B · ${rightSetup?.instrument || leftSetup.instrument}`}
              </span>
              <span className="tv-footer-sep" aria-hidden="true" />
              <span className="split-footer-hint">
                {activeTool !== 'cursor'
                  ? TOOL_LABELS[activeTool]
                  : `Crosshair ${syncCrosshair ? 'SYNCED' : 'INDEPENDENT'} · Drawings saved per signal`}
              </span>
            </div>
            <div className="tv-footer-right">
              <span className="tv-footer-clock">{leftQuoteSummary.clockText || '--:--:--'} {getTimezoneBadge(selectedTz)}</span>
            </div>
          </footer>
        )}
      </div>
    </dialog>,
    document.body
  );
};

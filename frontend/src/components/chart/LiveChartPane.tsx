import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  createChart,
  ColorType,
  LineStyle,
  CrosshairMode,
  PriceScaleMode,
  CandlestickSeries,
  createSeriesMarkers,
  type AutoscaleInfo,
  type CandlestickData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type MouseEventParams,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { EdgeSetup } from '../../types';
import {
  fetchCandlesShared,
  getCachedCandleEntry,
  prefetchAdjacentTimeframes,
  subscribeLiveQuote,
  type ChartTimeframe,
  type QuoteSnapshot,
} from '../../utils/chartDataCache';
import { CandleCountdownPrimitive, formatCandleCountdown } from './CandleCountdownPrimitive';
import {
  TRADINGVIEW_CHART_INTERACTION_OPTIONS,
  attachPriceAxisWheelGuard,
  captureTimeframeViewportSnapshot,
  resolveRangeAfterTimeframeChange,
  type TimeframeViewportSnapshot,
} from './chartZoomController';
import {
  DRAWING_COLORS,
  buildInitialPositionPoints,
  createDrawingId,
  hitTestDrawings,
  loadDrawingsForSetup,
  pixelToChartPoint,
  renderDrawingsOnCanvas,
  saveDrawingsForSetup,
  type ChartDrawing,
  type DrawingPoint,
  type DrawingTool,
} from './chartDrawings';
import {
  TIMEFRAMES,
  TV_DOWN_COLOR,
  TV_UP_COLOR,
  findContainingCandle,
  formatDurationShort,
  formatPrice,
  formatSignalOptionLabel,
  formatTzTime,
  getBidAskData,
  getCandleBucketTime,
  getChartThemePalette,
  getDirectionalBidAsk,
  getEffectiveTimezone,
  getInstrumentFormat,
  getSetupTimeframeConfig,
  getTimeframeSeconds,
  getTimezoneBadge,
  parseNum,
  parseSetupMetadata,
  type ExtendedSetup,
} from './chartHelpers';

type RoundRectCanvasCtx = CanvasRenderingContext2D & {
  roundRect?: (x: number, y: number, w: number, h: number, r: number) => void;
};

interface MeasurePoint {
  time: number;
  price: number;
  barIndex: number;
}

interface MeasureRange {
  start: MeasurePoint;
  end: MeasurePoint;
  locked: boolean;
}

interface CrosshairOhlc {
  open: number;
  high: number;
  low: number;
  close: number;
  change: number;
  changePct: number;
  timeStr: string;
  isUp: boolean;
}

interface ActiveDragState {
  drawingId: string;
  handleIndex: number | null;
  originPoint: DrawingPoint;
  originalPoints: DrawingPoint[];
}

interface PendingTextNote {
  point: DrawingPoint;
  x: number;
  y: number;
  value: string;
}

export interface PaneDrawingStats {
  count: number;
  hasSelection: boolean;
  canUndo: boolean;
}

export interface LiveSignalDraft {
  bias: 'long' | 'short';
  entry: number;
  stop: number;
  tp1: number;
  tp2?: number;
}

type DraftLineKey = 'entry' | 'stop' | 'tp1' | 'tp2';

export interface LiveChartPaneHandle {
  zoom: (zoomIn: boolean) => void;
  fitAll: () => void;
  resetView: () => void;
  toggleAutoScale: () => void;
  toggleScaleMode: (mode: 'log' | 'percent') => void;
  undoDrawing: () => void;
  deleteSelectedDrawing: () => void;
  clearAllDrawings: () => void;
  setSelectedDrawingColor: (hex: string) => void;
  clearActiveInteraction: () => boolean;
  setTimeframeDirect: (tf: ChartTimeframe) => void;
  getTimeframe: () => ChartTimeframe;
}

export interface LiveChartPaneProps {
  paneId: 'left' | 'right';
  setup: EdgeSetup;
  isSplitMode: boolean;
  isActivePane: boolean;
  onActivatePane: () => void;
  availableSetups?: EdgeSetup[];
  onChangeSetup?: (nextSetup: EdgeSetup) => void;
  theme: 'dark' | 'light';
  selectedTz: string;
  showBidAsk: boolean;
  magnetMode: boolean;
  rightOffset: number;
  activeTool: DrawingTool;
  activeColor: string;
  onToolCompleted: () => void;
  onSelectTool: (tool: DrawingTool) => void;
  syncCrosshair: boolean;
  externalCrosshairTime: number | null;
  onCrosshairTimeChange: (time: number | null) => void;
  syncedTimeframe: ChartTimeframe | null;
  syncTimeframe: boolean;
  onTimeframeBroadcast?: (tf: ChartTimeframe) => void;
  onStatsChange?: (paneId: 'left' | 'right', stats: PaneDrawingStats) => void;
  onFeedProviderChange?: (paneId: 'left' | 'right', provider: string) => void;
  onMarketOpenChange?: (paneId: 'left' | 'right', marketOpen: boolean) => void;
  onLiveQuoteSummary?: (
    paneId: 'left' | 'right',
    summary: { price: number; quote: QuoteSnapshot | null; clockText: string; isResolved: boolean }
  ) => void;
  onScaleStateChange?: (paneId: 'left' | 'right', state: { autoScale: boolean; scaleMode: 'normal' | 'log' | 'percent' }) => void;
  onAnnounce: (msg: string) => void;
  onMaximizePane?: () => void;
  liveSignalDraft?: LiveSignalDraft | null;
  onLiveSignalDraftChange?: (next: LiveSignalDraft) => void;
  containerId?: string;
}

const IconJumpLatest = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M4.5 4L8.5 8L4.5 12M9 4L13 8L9 12" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const IconMiniFit = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M2.5 5.5V2.5H5.5M10.5 2.5H13.5V5.5M13.5 10.5V13.5H10.5M5.5 13.5H2.5V10.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const IconMaximize = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M9.5 2.5H13.5V6.5M6.5 13.5H2.5V9.5M13.5 2.5L9.25 6.75M2.5 13.5L6.75 9.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const LiveChartPane = forwardRef<LiveChartPaneHandle, LiveChartPaneProps>(function LiveChartPane(
  {
    paneId,
    setup,
    isSplitMode,
    isActivePane,
    onActivatePane,
    availableSetups,
    onChangeSetup,
    theme,
    selectedTz,
    showBidAsk,
    magnetMode,
    rightOffset,
    activeTool,
    activeColor,
    onToolCompleted,
    onSelectTool,
    syncCrosshair,
    externalCrosshairTime,
    onCrosshairTimeChange,
    syncedTimeframe,
    syncTimeframe,
    onTimeframeBroadcast,
    onStatsChange,
    onFeedProviderChange,
    onMarketOpenChange,
    onLiveQuoteSummary,
    onScaleStateChange,
    onAnnounce,
    onMaximizePane,
    liveSignalDraft = null,
    onLiveSignalDraftChange,
    containerId,
  },
  ref
) {
  const extSetup = setup as ExtendedSetup;
  const metadata = useMemo(() => parseSetupMetadata(setup), [setup]);
  const { defaultEntryTf, entryTfLabel, contextTfLabel } = useMemo(
    () => getSetupTimeframeConfig(setup, metadata),
    [setup, metadata]
  );

  const [tfOverride, setTfOverride] = useState<{ setupId: string; tf: ChartTimeframe } | null>(null);
  const timeframe: ChartTimeframe =
    syncTimeframe && syncedTimeframe
      ? syncedTimeframe
      : tfOverride?.setupId === setup.id
        ? tfOverride.tf
        : defaultEntryTf;

  const viewportRef = useRef<HTMLDivElement>(null);
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const seriesMarkersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const displayCandlesRef = useRef<CandlestickData<Time>[]>([]);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const bidLineRef = useRef<IPriceLine | null>(null);
  const askLineRef = useRef<IPriceLine | null>(null);
  const lastFittedKeyRef = useRef<string | null>(null);
  const liveCandleRef = useRef<CandlestickData<Time> | null>(null);
  const countdownPrimitiveRef = useRef<CandleCountdownPrimitive | null>(null);
  const tfViewportSnapshotRef = useRef<TimeframeViewportSnapshot | null>(null);
  const activeSeriesKeyRef = useRef<string>('');
  const serverClockOffsetRef = useRef<number>(0);
  const marketOpenRef = useRef<boolean>(true);
  const fitLevelsModeRef = useRef<boolean>(false);
  const drawOverlayRafRef = useRef<number | null>(null);
  const levelsRef = useRef<number[]>([]);
  const drawOverlayRef = useRef<() => void>(() => {});
  const showBidAskRef = useRef<boolean>(showBidAsk);
  const rightOffsetRef = useRef<number>(rightOffset);
  const selectedTzRef = useRef<string>(selectedTz);
  const activeToolRef = useRef<DrawingTool>(activeTool);
  const activeColorRef = useRef<string>(activeColor);
  const liveSignalDraftRef = useRef<LiveSignalDraft | null>(liveSignalDraft);
  liveSignalDraftRef.current = liveSignalDraft;
  const onLiveSignalDraftChangeRef = useRef(onLiveSignalDraftChange);
  onLiveSignalDraftChangeRef.current = onLiveSignalDraftChange;
  const draftLineDragRef = useRef<DraftLineKey | null>(null);
  const hoveredDraftLineRef = useRef<DraftLineKey | null>(null);
  const magnetModeRef = useRef<boolean>(magnetMode);
  const timeframeRef = useRef<ChartTimeframe>(timeframe);
  const isApplyingExternalCrosshairRef = useRef<boolean>(false);
  const onCrosshairTimeChangeRef = useRef(onCrosshairTimeChange);

  rightOffsetRef.current = rightOffset;
  showBidAskRef.current = showBidAsk;
  selectedTzRef.current = selectedTz;
  activeToolRef.current = activeTool;
  activeColorRef.current = activeColor;
  magnetModeRef.current = magnetMode;
  timeframeRef.current = timeframe;
  onCrosshairTimeChangeRef.current = onCrosshairTimeChange;

  // Drawing & measure state (persisted per signal id)
  const [drawings, setDrawings] = useState<ChartDrawing[]>(() => loadDrawingsForSetup(setup.id));
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [pendingTextNote, setPendingTextNote] = useState<PendingTextNote | null>(null);
  const [hoverCursor, setHoverCursor] = useState<string>('default');

  const drawingsRef = useRef<ChartDrawing[]>(drawings);
  const selectedDrawingIdRef = useRef<string | null>(selectedDrawingId);
  const hoveredDrawingIdRef = useRef<string | null>(null);
  const draftDrawingRef = useRef<ChartDrawing | null>(null);
  const dragStateRef = useRef<ActiveDragState | null>(null);
  const measureRangeRef = useRef<MeasureRange | null>(null);
  const undoStackRef = useRef<ChartDrawing[][]>([]);

  drawingsRef.current = drawings;
  selectedDrawingIdRef.current = selectedDrawingId;

  // Reload drawings when switching to a different signal in this pane
  const prevSetupIdRef = useRef<string>(setup.id);
  useEffect(() => {
    if (prevSetupIdRef.current !== setup.id) {
      prevSetupIdRef.current = setup.id;
      const loaded = loadDrawingsForSetup(setup.id);
      setDrawings(loaded);
      drawingsRef.current = loaded;
      setSelectedDrawingId(null);
      draftDrawingRef.current = null;
      measureRangeRef.current = null;
      dragStateRef.current = null;
      undoStackRef.current = [];
      setPendingTextNote(null);
    }
  }, [setup.id]);

  // Persist drawings & notify parent of drawing counts for toolbar state
  useEffect(() => {
    saveDrawingsForSetup(setup.id, drawings);
    onStatsChange?.(paneId, {
      count: drawings.length,
      hasSelection: Boolean(selectedDrawingId),
      canUndo: undoStackRef.current.length > 0 || drawings.length > 0,
    });
  }, [setup.id, drawings, selectedDrawingId, paneId, onStatsChange]);

  const commitDrawings = useCallback((next: ChartDrawing[], pushUndo = true) => {
    if (pushUndo) {
      undoStackRef.current = [...undoStackRef.current.slice(-24), drawingsRef.current];
    }
    drawingsRef.current = next;
    setDrawings(next);
  }, []);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [crosshairOhlc, setCrosshairOhlc] = useState<CrosshairOhlc | null>(null);
  const [latestBarOhlc, setLatestBarOhlc] = useState<CrosshairOhlc | null>(null);
  const [scaleMode, setScaleMode] = useState<'normal' | 'log' | 'percent'>('normal');
  const [autoScaleEnabled, setAutoScaleEnabled] = useState<boolean>(true);
  const [isScrolledBack, setIsScrolledBack] = useState<boolean>(false);
  const [countdownText, setCountdownText] = useState<string>('');
  const [clockText, setClockText] = useState<string>('');
  const [serverQuote, setServerQuote] = useState<QuoteSnapshot | null>(null);
  const [liveQuotePrice, setLiveQuotePrice] = useState<number>(0);

  useEffect(() => {
    setLiveQuotePrice(0);
    setServerQuote(null);
  }, [setup.instrument]);

  const isLong = (setup.bias || 'long').toLowerCase() === 'long';
  const { decimals, minMove } = getInstrumentFormat(setup.instrument);
  const priceEps = minMove * 2;
  const levels: Partial<NonNullable<ExtendedSetup['levels']>> = extSetup.levels || {};

  const entryLow = parseNum(setup.entry_zone_low ?? extSetup.entry_low ?? levels.entryMin ?? levels.entry_low);
  const entryHigh = parseNum(setup.entry_zone_high ?? extSetup.entry_high ?? levels.entryMax ?? levels.entry_high);
  const entryMid =
    parseNum(setup.entry_zone_mid ?? extSetup.entry_mid ?? extSetup.entry_price ?? levels.entryMid) ||
    (entryLow && entryHigh ? (entryLow + entryHigh) / 2 : 0);
  const stopVal = parseNum(setup.stop ?? extSetup.stop_loss ?? levels.stopLoss ?? levels.stop);
  const initialStopVal = parseNum(setup.initial_stop ?? extSetup.initialStop ?? stopVal);
  const tp1Val = parseNum(setup.tp1 ?? extSetup.target1 ?? levels.takeProfit1 ?? levels.tp1);
  const tp2Val = (setup.tp2 || extSetup.target2 || levels.takeProfit2 || levels.tp2)
    ? parseNum(setup.tp2 ?? extSetup.target2 ?? levels.takeProfit2 ?? levels.tp2)
    : undefined;
  const currentPrice = parseNum(setup.current_price);

  const isPending = setup.signal_state === 'awaiting_entry';
  const isRunner = setup.signal_state === 'runner';
  const isResolved =
    setup.signal_state === 'resolved' ||
    setup.signal_state === 'invalidated' ||
    setup.signal_state === 'superseded';

  const actualEntryTimestamp =
    setup.entry_triggered_at || setup.entryAt || extSetup.time_entered || null;
  const signalCreatedTimestamp =
    setup.created_at || setup.createdAt || setup.validatedAt || extSetup.time_signaled || null;
  const entryTimestamp = actualEntryTimestamp;
  const resolvedTimestamp =
    setup.resolved_at || extSetup.time_exited || extSetup.execution_time || extSetup.closed_at;

  const execPrice = parseNum(setup.entry_price_recorded ?? setup.entry_price_executed ?? entryMid);
  const exitPriceVal = parseNum(
    setup.execution_price ?? extSetup.exit_price ?? (
      isResolved && (setup.invalidation_reason || setup.outcome_type)?.includes('tp1') ? tp1Val :
      isResolved && (setup.invalidation_reason || setup.outcome_type)?.includes('tp2') ? (tp2Val || tp1Val) :
      isResolved && (setup.invalidation_reason || setup.outcome_type)?.includes('sl') ? initialStopVal :
      isResolved && (setup.invalidation_reason || setup.outcome_type)?.includes('be') ? execPrice : 0
    )
  );

  const isMannaSnd =
    setup.strategy_id === 'manna_snd' ||
    metadata.engine === 'manna_snd' ||
    Boolean(metadata.htf_demand_proximal || metadata.htf_supply_proximal);

  const htfProximal = parseNum(metadata.htf_curve_proximal);
  const htfDistal = parseNum(metadata.htf_curve_distal);
  const htfType = (metadata.htf_curve_type || (isLong ? 'demand' : 'supply')).toLowerCase();

  const activeDemandProx = parseNum(metadata.htf_demand_proximal || (htfType === 'demand' ? htfProximal : (entryLow ? entryLow * 0.995 : 0)));
  const activeDemandDist = parseNum(metadata.htf_demand_distal || (htfType === 'demand' ? htfDistal : (activeDemandProx ? activeDemandProx * 0.997 : 0)));
  const activeDemandTime = metadata.htf_demand_base_time || metadata.htf_curve_base_time || metadata.entry_zone_base_time;

  const activeSupplyProx = parseNum(metadata.htf_supply_proximal || (htfType === 'supply' ? htfProximal : (entryHigh ? entryHigh * 1.005 : 0)));
  const activeSupplyDist = parseNum(metadata.htf_supply_distal || (htfType === 'supply' ? htfDistal : (activeSupplyProx ? activeSupplyProx * 1.003 : 0)));
  const activeSupplyTime = metadata.htf_supply_base_time || metadata.htf_curve_base_time || metadata.entry_zone_base_time;

  useEffect(() => {
    levelsRef.current = [
      entryLow, entryHigh, entryMid, stopVal, initialStopVal, tp1Val, tp2Val, exitPriceVal,
    ].filter((p): p is number => typeof p === 'number' && p > 0);
  }, [entryLow, entryHigh, entryMid, stopVal, initialStopVal, tp1Val, tp2Val, exitPriceVal]);

  const setTimeframe = useCallback(
    (nextTf: ChartTimeframe) => {
      if (chartRef.current && displayCandlesRef.current.length > 0) {
        const range = chartRef.current.timeScale().getVisibleLogicalRange();
        tfViewportSnapshotRef.current = captureTimeframeViewportSnapshot(
          displayCandlesRef.current,
          range,
          timeframeRef.current,
          rightOffsetRef.current
        );
      }
      setTfOverride({ setupId: setup.id, tf: nextTf });
      onTimeframeBroadcast?.(nextTf);
    },
    [setup.id, onTimeframeBroadcast]
  );

  // Clear in-progress draft/measure when switching away from their tools
  useEffect(() => {
    if (activeTool !== 'measure' && measureRangeRef.current) {
      measureRangeRef.current = null;
    }
    if (draftDrawingRef.current) {
      draftDrawingRef.current = null;
    }
    if (activeTool !== 'text') {
      setPendingTextNote(null);
    }
    drawOverlayRef.current();
  }, [activeTool]);

  const scheduleDrawOverlay = useCallback(() => {
    if (drawOverlayRafRef.current !== null) return;
    drawOverlayRafRef.current = requestAnimationFrame(() => {
      drawOverlayRafRef.current = null;
      drawOverlayRef.current();
    });
  }, []);

  const drawOverlay = useCallback(() => {
    if (!chartRef.current || !candleSeriesRef.current || !overlayCanvasRef.current || !chartContainerRef.current) return;
    const canvas = overlayCanvasRef.current;
    const ctx = canvas.getContext('2d') as RoundRectCanvasCtx | null;
    if (!ctx) return;

    const container = chartContainerRef.current;
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width <= 0 || height <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.floor(width * dpr);
    const targetH = Math.floor(height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const series = candleSeriesRef.current;
    const timeScale = chartRef.current.timeScale();
    const isLight = theme === 'light';

    let priceScaleWidth = 76;
    try {
      const w = chartRef.current.priceScale('right').width();
      if (w > 40) priceScaleWidth = w + 8;
    } catch {
      // Fallback width
    }
    const plotRightEdge = Math.max(100, width - priceScaleWidth);

    const getY = (price: number) => {
      if (!price || price <= 0) return null;
      try {
        return series.priceToCoordinate(price);
      } catch {
        return null;
      }
    };

    const getCandleX = (targetUnix: number): number | null => {
      const candles = displayCandlesRef.current;
      if (!candles || candles.length === 0) return null;
      try {
        const exactX = timeScale.timeToCoordinate(targetUnix as UTCTimestamp);
        if (exactX !== null && !isNaN(exactX) && exactX >= 0 && exactX <= width) {
          return exactX;
        }
      } catch {
        // Fallback to containing candle
      }
      const containing = findContainingCandle(candles, targetUnix, timeframe);
      if (containing) {
        try {
          const cX = timeScale.timeToCoordinate(containing.time);
          if (cX !== null && !isNaN(cX)) return cX;
        } catch {
          return null;
        }
      }
      return null;
    };

    const getX = (timeStr?: string) => {
      if (!timeStr) return 0;
      try {
        const unixTime = Math.floor(new Date(timeStr).getTime() / 1000);
        return getCandleX(unixTime) ?? 0;
      } catch {
        return 0;
      }
    };

    const drawZonePill = (text: string, x: number, y: number, fg: string, border: string) => {
      ctx.save();
      ctx.font = '600 10px "JetBrains Mono", monospace';
      const padX = 6;
      const textW = ctx.measureText(text).width;
      const pillW = textW + padX * 2;
      const pillH = 16;
      const clampedX = Math.max(8, Math.min(plotRightEdge - pillW - 6, x));
      const clampedY = Math.max(6, Math.min(height - pillH - 28, y));

      ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(11, 15, 23, 0.9)';
      ctx.strokeStyle = border;
      ctx.lineWidth = 1;
      ctx.setLineDash([]);
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(clampedX, clampedY, pillW, pillH, 3);
      else ctx.rect(clampedX, clampedY, pillW, pillH);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = fg;
      ctx.textBaseline = 'middle';
      ctx.fillText(text, clampedX + padX, clampedY + pillH / 2 + 0.5);
      ctx.restore();
    };

    // 1. Manna SnD HTF Demand & Supply Zones
    if (isMannaSnd) {
      if (activeDemandProx > 0 && activeDemandDist > 0) {
        const rawY1 = series.priceToCoordinate(activeDemandProx);
        const rawY2 = series.priceToCoordinate(activeDemandDist);
        const y1 = rawY1 !== null ? rawY1 : height - 20;
        const y2 = rawY2 !== null ? rawY2 : height - 5;
        const topY = Math.max(0, Math.min(height - 25, Math.min(y1, y2)));
        const bottomY = Math.max(0, Math.min(height - 2, Math.max(y1, y2)));
        const boxHeight = Math.max(12, Math.abs(bottomY - topY));
        const startX = getX(activeDemandTime);

        let endX = plotRightEdge;
        if (isResolved && resolvedTimestamp) {
          const resolvedX = getCandleX(Math.floor(new Date(resolvedTimestamp).getTime() / 1000));
          if (resolvedX !== null && resolvedX > startX) endX = Math.min(plotRightEdge, resolvedX);
        } else {
          const candles = displayCandlesRef.current;
          const baseUnix = activeDemandTime ? Math.floor(new Date(activeDemandTime).getTime() / 1000) : 0;
          for (const c of candles) {
            if ((c.time as number) > baseUnix && c.low < Math.min(activeDemandProx, activeDemandDist)) {
              const bX = getCandleX(c.time as number);
              if (bX !== null && bX > startX) {
                endX = Math.min(plotRightEdge, bX);
                break;
              }
            }
          }
        }

        ctx.save();
        ctx.fillStyle = isLight ? 'rgba(5, 150, 105, 0.07)' : 'rgba(16, 185, 129, 0.08)';
        ctx.strokeStyle = isLight ? 'rgba(5, 150, 105, 0.4)' : 'rgba(16, 185, 129, 0.38)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.fillRect(startX, topY, Math.max(10, endX - startX), boxHeight);
        ctx.strokeRect(startX, topY, Math.max(10, endX - startX), boxHeight);
        ctx.restore();

        const dMin = formatPrice(Math.min(activeDemandProx, activeDemandDist), decimals);
        const dMax = formatPrice(Math.max(activeDemandProx, activeDemandDist), decimals);
        const form = metadata.htf_demand_formation ? ` · ${metadata.htf_demand_formation}` : '';
        drawZonePill(
          `${contextTfLabel} DEMAND${form} ${dMin}–${dMax}`,
          startX + 8,
          topY + 4,
          isLight ? '#047857' : '#34d399',
          isLight ? 'rgba(5, 150, 105, 0.35)' : 'rgba(16, 185, 129, 0.4)'
        );
      }

      if (activeSupplyProx > 0 && activeSupplyDist > 0) {
        const rawY1 = series.priceToCoordinate(activeSupplyProx);
        const rawY2 = series.priceToCoordinate(activeSupplyDist);
        const y1 = rawY1 !== null ? rawY1 : 5;
        const y2 = rawY2 !== null ? rawY2 : 20;
        const topY = Math.max(0, Math.min(height - 25, Math.min(y1, y2)));
        const bottomY = Math.max(0, Math.min(height - 2, Math.max(y1, y2)));
        const boxHeight = Math.max(12, Math.abs(bottomY - topY));
        const startX = getX(activeSupplyTime);

        let endX = plotRightEdge;
        if (isResolved && resolvedTimestamp) {
          const resolvedX = getCandleX(Math.floor(new Date(resolvedTimestamp).getTime() / 1000));
          if (resolvedX !== null && resolvedX > startX) endX = Math.min(plotRightEdge, resolvedX);
        } else {
          const candles = displayCandlesRef.current;
          const baseUnix = activeSupplyTime ? Math.floor(new Date(activeSupplyTime).getTime() / 1000) : 0;
          for (const c of candles) {
            if ((c.time as number) > baseUnix && c.high > Math.max(activeSupplyProx, activeSupplyDist)) {
              const bX = getCandleX(c.time as number);
              if (bX !== null && bX > startX) {
                endX = Math.min(plotRightEdge, bX);
                break;
              }
            }
          }
        }

        ctx.save();
        ctx.fillStyle = isLight ? 'rgba(220, 38, 38, 0.06)' : 'rgba(239, 68, 68, 0.08)';
        ctx.strokeStyle = isLight ? 'rgba(220, 38, 38, 0.38)' : 'rgba(239, 68, 68, 0.38)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.fillRect(startX, topY, Math.max(10, endX - startX), boxHeight);
        ctx.strokeRect(startX, topY, Math.max(10, endX - startX), boxHeight);
        ctx.restore();

        const sMin = formatPrice(Math.min(activeSupplyProx, activeSupplyDist), decimals);
        const sMax = formatPrice(Math.max(activeSupplyProx, activeSupplyDist), decimals);
        const form = metadata.htf_supply_formation ? ` · ${metadata.htf_supply_formation}` : '';
        drawZonePill(
          `${contextTfLabel} SUPPLY${form} ${sMin}–${sMax}`,
          startX + 8,
          topY + 4,
          isLight ? '#b91c1c' : '#f87171',
          isLight ? 'rgba(220, 38, 38, 0.35)' : 'rgba(239, 68, 68, 0.4)'
        );
      }
    }

    // 2. Entry Zone Box
    if (entryLow > 0 && entryHigh > 0) {
      const y1 = getY(entryHigh);
      const y2 = getY(entryLow);
      if (y1 !== null && y2 !== null) {
        const topY = Math.min(y1, y2);
        const boxHeight = Math.max(4, Math.abs(y2 - y1));
        const zoneBaseTime = metadata.entry_zone_base_time || setup.created_at || setup.createdAt;
        let startX = getX(zoneBaseTime);
        if ((startX === null || startX === undefined) && setup.created_at) {
          startX = getX(setup.created_at);
        }
        if (startX === null || startX === undefined) startX = 0;

        let endX = plotRightEdge;
        if (isResolved && resolvedTimestamp) {
          const resolvedX = getCandleX(Math.floor(new Date(resolvedTimestamp).getTime() / 1000));
          if (resolvedX !== null && resolvedX > startX) endX = Math.min(plotRightEdge, resolvedX);
        } else {
          const candles = displayCandlesRef.current;
          const zoneBaseUnix = zoneBaseTime ? Math.floor(new Date(zoneBaseTime).getTime() / 1000) : 0;
          for (const c of candles) {
            const cUnix = c.time as number;
            if (cUnix > zoneBaseUnix) {
              const isBreached = isLong ? c.low < entryLow : c.high > entryHigh;
              if (isBreached) {
                const breachX = getCandleX(cUnix);
                if (breachX !== null && breachX > startX) {
                  endX = Math.min(plotRightEdge, breachX);
                  break;
                }
              }
            }
          }
        }

        ctx.save();
        ctx.fillStyle = isLong
          ? (isLight ? 'rgba(217, 119, 6, 0.08)' : 'rgba(245, 158, 11, 0.09)')
          : (isLight ? 'rgba(220, 38, 38, 0.07)' : 'rgba(239, 68, 68, 0.09)');
        ctx.strokeStyle = isLong
          ? (isLight ? 'rgba(180, 83, 9, 0.45)' : 'rgba(245, 158, 11, 0.45)')
          : (isLight ? 'rgba(185, 28, 28, 0.45)' : 'rgba(239, 68, 68, 0.45)');
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        ctx.fillRect(startX, topY, Math.max(10, endX - startX), boxHeight);
        ctx.strokeRect(startX, topY, Math.max(10, endX - startX), boxHeight);
        ctx.restore();

        drawZonePill(
          `${entryTfLabel} ZONE ${formatPrice(entryLow, decimals)}–${formatPrice(entryHigh, decimals)}`,
          startX + 8,
          topY - 20 > 8 ? topY - 20 : topY + 4,
          isLong ? (isLight ? '#92400e' : '#fbbf24') : (isLight ? '#991b1b' : '#fca5a5'),
          isLong
            ? (isLight ? 'rgba(180, 83, 9, 0.35)' : 'rgba(245, 158, 11, 0.4)')
            : (isLight ? 'rgba(185, 28, 28, 0.35)' : 'rgba(239, 68, 68, 0.4)')
        );
      }
    }

    // 3. Entry / Signal Sent Marker
    const markerTimestampStr = actualEntryTimestamp || (isPending ? signalCreatedTimestamp : null);
    const targetEntryTime = markerTimestampStr ? new Date(markerTimestampStr).getTime() : null;
    if (targetEntryTime && Number.isFinite(targetEntryTime)) {
      try {
        const entryUnix = Math.floor(targetEntryTime / 1000);
        const entryX = getCandleX(entryUnix);
        const entryPriceVal = execPrice > 0 ? execPrice : (entryMid > 0 ? entryMid : (entryLow + entryHigh) / 2);
        const entryY = entryPriceVal > 0 ? getY(entryPriceVal) : null;

        if (entryX !== null && entryX > 0 && entryX < plotRightEdge) {
          let line1Text: string;
          let line2Text: string | null = null;
          const timeSuffix = formatTzTime(entryUnix, selectedTz, false);
          if (!actualEntryTimestamp) {
            const formatted = entryPriceVal > 0 ? formatPrice(entryPriceVal, decimals) : 'Zone';
            line1Text = `SENT · TARGET ${formatted}`;
            line2Text = `${timeSuffix} ${getTimezoneBadge(selectedTz)}`;
          } else if (showBidAsk && entryPriceVal > 0) {
            const { bid: entryBid, ask: entryAsk, filledSide } = getDirectionalBidAsk(
              setup.instrument, entryPriceVal, isLong, true, serverQuote
            );
            if (filledSide === 'ask') {
              line1Text = `${isLong ? '▲' : '▼'} ENTRY · ASK ${entryAsk.toFixed(decimals)}`;
              line2Text = `${timeSuffix} ${getTimezoneBadge(selectedTz)} · BID ${entryBid.toFixed(decimals)}`;
            } else {
              line1Text = `${isLong ? '▲' : '▼'} ENTRY · BID ${entryBid.toFixed(decimals)}`;
              line2Text = `${timeSuffix} ${getTimezoneBadge(selectedTz)} · ASK ${entryAsk.toFixed(decimals)}`;
            }
          } else {
            const formatted = entryPriceVal > 0 ? formatPrice(entryPriceVal, decimals) : 'Zone';
            line1Text = `${isLong ? '▲ ENTRY' : '▼ ENTRY'} ${formatted}`;
            line2Text = `${timeSuffix} ${getTimezoneBadge(selectedTz)}`;
          }

          ctx.save();
          ctx.strokeStyle = isLight ? 'rgba(3, 105, 161, 0.22)' : 'rgba(56, 189, 248, 0.22)';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 4]);
          ctx.beginPath();
          ctx.moveTo(entryX, 0);
          ctx.lineTo(entryX, height);
          ctx.stroke();
          ctx.restore();

          if (entryY !== null && !isNaN(entryY) && entryY >= 0 && entryY <= height) {
            ctx.save();
            const accentColor = isLong ? (isLight ? '#0284c7' : '#38bdf8') : (isLight ? '#c2410c' : '#fb923c');

            ctx.beginPath();
            ctx.arc(entryX, entryY, 9, 0, Math.PI * 2);
            ctx.fillStyle = isLong
              ? (isLight ? 'rgba(2, 132, 199, 0.22)' : 'rgba(56, 189, 248, 0.26)')
              : (isLight ? 'rgba(194, 65, 12, 0.22)' : 'rgba(251, 146, 60, 0.26)');
            ctx.fill();

            ctx.beginPath();
            ctx.arc(entryX, entryY, 4.5, 0, Math.PI * 2);
            ctx.fillStyle = accentColor;
            ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.5;
            ctx.stroke();

            ctx.font = '700 10.5px "JetBrains Mono", monospace';
            const padX = 8;
            const line1W = ctx.measureText(line1Text).width;
            ctx.font = '500 9.5px "JetBrains Mono", monospace';
            const line2W = line2Text ? ctx.measureText(line2Text).width : 0;
            const badgeW = Math.max(line1W, line2W) + padX * 2;
            const badgeH = line2Text ? 34 : 21;

            let pillX = entryX + 12;
            if (pillX + badgeW > plotRightEdge - 8) pillX = Math.max(8, entryX - badgeW - 12);
            let pillY = isLong ? entryY - badgeH - 10 : entryY + 10;
            if (pillY < 10) pillY = entryY + 10;
            if (pillY + badgeH > height - 28) pillY = Math.max(10, entryY - badgeH - 10);

            ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.96)' : 'rgba(15, 23, 42, 0.94)';
            ctx.strokeStyle = accentColor;
            ctx.lineWidth = 1.2;
            ctx.setLineDash([]);
            ctx.beginPath();
            if (ctx.roundRect) ctx.roundRect(pillX, pillY, badgeW, badgeH, 5);
            else ctx.rect(pillX, pillY, badgeW, badgeH);
            ctx.fill();
            ctx.stroke();

            ctx.textBaseline = 'middle';
            ctx.fillStyle = accentColor;
            ctx.font = '700 10.5px "JetBrains Mono", monospace';
            ctx.fillText(line1Text, pillX + padX, line2Text ? pillY + 10.5 : pillY + badgeH / 2);

            if (line2Text) {
              ctx.fillStyle = isLight ? '#475569' : '#94a3b8';
              ctx.font = '500 9.5px "JetBrains Mono", monospace';
              ctx.fillText(line2Text, pillX + padX, pillY + 23.5);
            }
            ctx.restore();
          }
        }
      } catch {
        // Ignore unparseable entry marker
      }
    }

    // 4. Resolved Exit Marker
    if (resolvedTimestamp && isResolved) {
      try {
        const resUnix = Math.floor(new Date(resolvedTimestamp).getTime() / 1000);
        const resX = getCandleX(resUnix);
        if (resX !== null && resX > 0 && resX < plotRightEdge) {
          const reason = (setup.outcome_type || setup.invalidation_reason || 'resolved').toUpperCase();
          const isWin = reason.includes('TP');
          const flagColor = isWin
            ? (isLight ? 'rgba(5, 150, 105, 0.35)' : 'rgba(16, 185, 129, 0.38)')
            : (isLight ? 'rgba(220, 38, 38, 0.35)' : 'rgba(239, 68, 68, 0.38)');
          const pillFg = isWin ? (isLight ? '#047857' : '#34d399') : (isLight ? '#b91c1c' : '#f87171');

          ctx.save();
          ctx.strokeStyle = flagColor;
          ctx.lineWidth = 1.25;
          ctx.setLineDash([3, 4]);
          ctx.beginPath();
          ctx.moveTo(resX, 0);
          ctx.lineTo(resX, height);
          ctx.stroke();
          ctx.restore();

          const exitY = exitPriceVal > 0 ? getY(exitPriceVal) : 28;
          const cleanReason = reason.replace('_HIT', '').replace('_PRE_ENTRY', '');
          const exitTimeLabel = `${formatTzTime(resUnix, selectedTz, false)} ${getTimezoneBadge(selectedTz)}`;
          const exitText = exitPriceVal > 0
            ? `EXIT ${cleanReason} ${formatPrice(exitPriceVal, decimals)} · ${exitTimeLabel}`
            : `${cleanReason} · ${exitTimeLabel}`;
          drawZonePill(exitText, resX - 90, exitY !== null ? exitY - 26 : 16, pillFg, flagColor);
        }
      } catch {
        // Ignore unparseable resolved timestamp
      }
    }

    // 5. TradingView User Drawings Layer (Trendlines, H-Lines, Rays, Rects, Fibs, Position Boxes, Notes)
    renderDrawingsOnCanvas({
      ctx,
      chart: chartRef.current,
      series,
      candles: displayCandlesRef.current,
      drawings: drawingsRef.current,
      draftDrawing: draftDrawingRef.current,
      selectedId: selectedDrawingIdRef.current,
      hoveredId: hoveredDrawingIdRef.current,
      timeframe,
      decimals,
      instrument: setup.instrument,
      width,
      height,
      plotRightEdge,
      isLight,
    });

    // 6. TradingView Price & Date Range Measure Overlay
    const mRange = measureRangeRef.current;
    if (mRange) {
      const x1 = getCandleX(mRange.start.time);
      const x2 = getCandleX(mRange.end.time);
      const y1 = getY(mRange.start.price);
      const y2 = getY(mRange.end.price);

      if (x1 !== null && x2 !== null && y1 !== null && y2 !== null) {
        const priceDelta = mRange.end.price - mRange.start.price;
        const pctDelta = mRange.start.price > 0 ? (priceDelta / mRange.start.price) * 100 : 0;
        const isPos = priceDelta >= 0;
        const accent = isPos ? '#2962ff' : '#f23645';
        const fill = isPos ? 'rgba(41, 98, 255, 0.16)' : 'rgba(242, 54, 69, 0.16)';

        const boxLeft = Math.min(x1, x2);
        const boxTop = Math.min(y1, y2);
        const boxW = Math.max(2, Math.abs(x2 - x1));
        const boxH = Math.max(2, Math.abs(y2 - y1));

        ctx.save();
        ctx.fillStyle = fill;
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1;
        ctx.fillRect(boxLeft, boxTop, boxW, boxH);
        ctx.strokeRect(boxLeft, boxTop, boxW, boxH);

        const midX = boxLeft + boxW / 2;
        const midY = boxTop + boxH / 2;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(boxLeft, midY);
        ctx.lineTo(boxLeft + boxW, midY);
        ctx.moveTo(midX, boxTop);
        ctx.lineTo(midX, boxTop + boxH);
        ctx.stroke();
        ctx.restore();

        const isFx = setup.instrument.includes('/');
        const isJpy = setup.instrument.toUpperCase().includes('JPY');
        const pipSize = isFx ? (isJpy ? 0.01 : 0.0001) : 1;
        const unitsDelta = priceDelta / pipSize;
        const unitLabel = isFx ? 'pips' : 'pts';
        const sign = priceDelta >= 0 ? '+' : '';
        const barsCount = Math.abs(mRange.end.barIndex - mRange.start.barIndex);
        const durationStr = formatDurationShort(mRange.end.time - mRange.start.time);

        const line1 = `${sign}${priceDelta.toFixed(decimals)} (${sign}${pctDelta.toFixed(2)}%)  ${sign}${unitsDelta.toFixed(isFx ? 1 : decimals)} ${unitLabel}`;
        const line2 = `${barsCount} ${barsCount === 1 ? 'bar' : 'bars'}, ${durationStr}`;

        ctx.save();
        ctx.font = '600 11px "JetBrains Mono", monospace';
        const w1 = ctx.measureText(line1).width;
        const w2 = ctx.measureText(line2).width;
        const cardW = Math.max(w1, w2) + 20;
        const cardH = 38;
        const cardX = Math.max(8, Math.min(plotRightEdge - cardW - 8, midX - cardW / 2));
        const preferTop = isPos ? boxTop - cardH - 8 : boxTop + boxH + 8;
        const cardY = Math.max(8, Math.min(height - cardH - 28, preferTop));

        ctx.fillStyle = accent;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(cardX, cardY, cardW, cardH, 4);
        else ctx.rect(cardX, cardY, cardW, cardH);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(line1, cardX + cardW / 2, cardY + 13);
        ctx.font = '500 10px "JetBrains Mono", monospace';
        ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
        ctx.fillText(line2, cardX + cardW / 2, cardY + 27);
        ctx.restore();
      }
    }

    // 7. Admin Interactive Live Signal Draft Lines (Draggable Entry / SL / TP1 / TP2)
    const draft = liveSignalDraftRef.current;
    if (draft && draft.entry > 0 && draft.stop > 0 && draft.tp1 > 0) {
      const yEntry = getY(draft.entry);
      const yStop = getY(draft.stop);
      const yTp1 = getY(draft.tp1);
      const yTp2 = draft.tp2 && draft.tp2 > 0 ? getY(draft.tp2) : null;
      const risk = Math.abs(draft.entry - draft.stop);

      // Shaded Risk & Reward zones
      if (yEntry !== null && yStop !== null) {
        ctx.save();
        ctx.fillStyle = isLight ? 'rgba(242, 54, 69, 0.08)' : 'rgba(242, 54, 69, 0.11)';
        ctx.fillRect(0, Math.min(yEntry, yStop), plotRightEdge, Math.abs(yStop - yEntry));
        ctx.restore();
      }
      const rewardFarY = yTp2 !== null ? yTp2 : yTp1;
      if (yEntry !== null && rewardFarY !== null) {
        ctx.save();
        ctx.fillStyle = isLight ? 'rgba(8, 153, 129, 0.08)' : 'rgba(8, 153, 129, 0.11)';
        ctx.fillRect(0, Math.min(yEntry, rewardFarY), plotRightEdge, Math.abs(rewardFarY - yEntry));
        ctx.restore();
      }

      const drawDraftLevel = (
        key: DraftLineKey,
        y: number | null,
        label: string,
        color: string,
        dashed: boolean
      ) => {
        if (y === null || y < 2 || y > height - 24) return;
        const isActiveLine = draftLineDragRef.current === key || hoveredDraftLineRef.current === key;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = isActiveLine ? 2.5 : 1.75;
        if (dashed) ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotRightEdge, y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Tactile draggable handle pill on the right edge
        ctx.font = '700 11px "JetBrains Mono", ui-monospace, monospace';
        const pillText = `⋮⋮ ${label}`;
        const textW = ctx.measureText(pillText).width;
        const pillW = textW + 16;
        const pillH = 22;
        const pillX = Math.max(8, plotRightEdge - pillW - 10);
        const pillY = Math.max(4, Math.min(height - 30 - pillH, y - pillH / 2));

        ctx.fillStyle = isActiveLine ? color : (isLight ? 'rgba(255,255,255,0.96)' : 'rgba(19, 23, 34, 0.94)');
        ctx.strokeStyle = color;
        ctx.lineWidth = isActiveLine ? 2 : 1.4;
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(pillX, pillY, pillW, pillH, 5);
        } else {
          ctx.rect(pillX, pillY, pillW, pillH);
        }
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = isActiveLine ? '#0f172a' : color;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(pillText, pillX + 8, pillY + pillH / 2 + 0.5);
        ctx.restore();
      };

      const r1Label = risk > 0 ? ` +${(Math.abs(draft.tp1 - draft.entry) / risk).toFixed(2)}R` : '';
      const r2Label = draft.tp2 && risk > 0 ? ` +${(Math.abs(draft.tp2 - draft.entry) / risk).toFixed(2)}R` : '';

      drawDraftLevel('stop', yStop, `STOP -1.0R · ${formatPrice(draft.stop, decimals)}`, '#f23645', false);
      drawDraftLevel('entry', yEntry, `ENTRY (${draft.bias.toUpperCase()}) · ${formatPrice(draft.entry, decimals)}`, '#f59e0b', false);
      drawDraftLevel('tp1', yTp1, `TP1${r1Label} · ${formatPrice(draft.tp1, decimals)}`, '#089981', false);
      if (draft.tp2 && draft.tp2 > 0) {
        drawDraftLevel('tp2', yTp2, `TP2${r2Label} · ${formatPrice(draft.tp2, decimals)}`, '#10b981', true);
      }
    }
  }, [
    isMannaSnd, entryLow, entryHigh, entryMid, entryTfLabel, contextTfLabel, timeframe,
    isLong, isResolved, isPending, metadata, actualEntryTimestamp, signalCreatedTimestamp,
    resolvedTimestamp, execPrice, exitPriceVal, theme, showBidAsk, serverQuote, selectedTz,
    decimals, activeDemandProx, activeDemandDist, activeDemandTime,
    activeSupplyProx, activeSupplyDist, activeSupplyTime, setup.created_at,
    setup.createdAt, setup.invalidation_reason, setup.outcome_type, setup.instrument,
    liveSignalDraft,
  ]);

  useEffect(() => {
    drawOverlayRef.current = drawOverlay;
    scheduleDrawOverlay();
  }, [drawOverlay, drawings, selectedDrawingId, liveSignalDraft, scheduleDrawOverlay]);

  // 1. Initialize Lightweight Charts canvas ONCE on mount
  useEffect(() => {
    if (!chartContainerRef.current) return;
    const container = chartContainerRef.current;
    container.innerHTML = '';

    const containerHeight = container.clientHeight || Math.max(320, window.innerHeight - 160);
    const palette = getChartThemePalette(theme);
    const targetTz = getEffectiveTimezone(selectedTzRef.current);

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: palette.bg },
        textColor: palette.text,
        fontSize: 11,
        fontFamily: '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif',
      },
      grid: {
        vertLines: { color: palette.grid },
        horzLines: { color: palette.grid },
      },
      width: container.clientWidth || 400,
      height: containerHeight,
      crosshair: {
        mode: magnetModeRef.current ? CrosshairMode.Magnet : CrosshairMode.Normal,
        vertLine: {
          color: palette.crosshair,
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: palette.crosshairLabelBg,
        },
        horzLine: {
          color: palette.crosshair,
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: palette.crosshairLabelBg,
        },
      },
      ...TRADINGVIEW_CHART_INTERACTION_OPTIONS,
      rightPriceScale: {
        borderColor: palette.border,
        scaleMargins: { top: 0.1, bottom: 0.1 },
        alignLabels: true,
        entireTextOnly: true,
        autoScale: true,
      },
      timeScale: {
        borderColor: palette.border,
        timeVisible: true,
        secondsVisible: false,
        rightOffset: rightOffsetRef.current,
        shiftVisibleRangeOnNewBar: false,
        fixLeftEdge: false,
        fixRightEdge: false,
        barSpacing: 8,
        minBarSpacing: 2,
        tickMarkFormatter: (time: Time, tickMarkType: number, locale: string) => {
          try {
            const d = new Date((time as number) * 1000);
            if (tickMarkType < 3) {
              return d.toLocaleDateString(locale || 'en-US', { timeZone: targetTz, month: 'short', day: 'numeric' });
            }
            return d.toLocaleTimeString(locale || 'en-US', { timeZone: targetTz, hour: '2-digit', minute: '2-digit', hour12: false });
          } catch {
            return '';
          }
        },
      },
      localization: {
        timeFormatter: (time: Time) => {
          try {
            const d = new Date((time as number) * 1000);
            return d.toLocaleString('en-US', {
              timeZone: targetTz,
              year: 'numeric',
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            });
          } catch {
            return new Date((time as number) * 1000).toISOString();
          }
        },
      },
    });

    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: palette.upColor,
      downColor: palette.downColor,
      borderUpColor: palette.upColor,
      borderDownColor: palette.downColor,
      wickUpColor: palette.upColor,
      wickDownColor: palette.downColor,
      lastValueVisible: false,
      priceLineVisible: true,
      priceLineStyle: LineStyle.Dashed,
      priceLineColor: palette.priceLineColor,
      priceLineWidth: 1,
      autoscaleInfoProvider: (original: () => AutoscaleInfo | null): AutoscaleInfo | null => {
        const res = original();
        if (!fitLevelsModeRef.current) return res;
        let min = res?.priceRange?.minValue;
        let max = res?.priceRange?.maxValue;
        for (const p of levelsRef.current) {
          if (min === undefined || p < min) min = p;
          if (max === undefined || p > max) max = p;
        }
        if (min !== undefined && max !== undefined) {
          const margin = (max - min) * 0.08;
          min -= margin;
          max += margin;
        }
        return min !== undefined && max !== undefined
          ? { priceRange: { minValue: min, maxValue: max } }
          : res;
      },
    });

    const countdownPrimitive = new CandleCountdownPrimitive();
    candleSeries.attachPrimitive(countdownPrimitive);
    countdownPrimitiveRef.current = countdownPrimitive;

    const handleCrosshairMove = (param: MouseEventParams<Time>) => {
      if (!param || !param.time || !param.seriesData) {
        setCrosshairOhlc(null);
        if (!isApplyingExternalCrosshairRef.current) {
          onCrosshairTimeChangeRef.current(null);
        }
        return;
      }

      if (!isApplyingExternalCrosshairRef.current && typeof param.time === 'number') {
        onCrosshairTimeChangeRef.current(param.time);
      }

      const bar = param.seriesData.get(candleSeries) as CandlestickData<Time> | undefined;
      if (!bar || bar.open === undefined) {
        setCrosshairOhlc(null);
        return;
      }

      const tz = getEffectiveTimezone(selectedTzRef.current);
      let timeStr = '';
      try {
        const d = new Date((param.time as number) * 1000);
        timeStr = d.toLocaleString('en-US', {
          timeZone: tz,
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        });
      } catch {
        timeStr = '';
      }

      const change = bar.close - bar.open;
      const changePct = bar.open > 0 ? (change / bar.open) * 100 : 0;
      setCrosshairOhlc({
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        change,
        changePct,
        timeStr,
        isUp: bar.close >= bar.open,
      });
    };

    chart.subscribeCrosshairMove(handleCrosshairMove);
    const detachWheelGuard = attachPriceAxisWheelGuard(chart, container);

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;

    const handleResize = () => {
      if (chartContainerRef.current && chartRef.current) {
        const w = chartContainerRef.current.clientWidth;
        const h = chartContainerRef.current.clientHeight;
        if (w > 0 && h > 0) {
          chartRef.current.applyOptions({ width: w, height: h });
          scheduleDrawOverlay();
        }
      }
    };
    window.addEventListener('resize', handleResize);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => handleResize());
      resizeObserver.observe(container);
    }

    return () => {
      detachWheelGuard();
      try { chart.unsubscribeCrosshairMove(handleCrosshairMove); } catch { /* ignored */ }
      try { candleSeries.detachPrimitive(countdownPrimitive); } catch { /* ignored */ }
      countdownPrimitiveRef.current = null;
      window.removeEventListener('resize', handleResize);
      resizeObserver?.disconnect();
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      seriesMarkersRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Apply external synced crosshair from sibling pane in Split View
  useEffect(() => {
    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    if (!chart || !series) return;

    if (!syncCrosshair || !isSplitMode || externalCrosshairTime === null) {
      isApplyingExternalCrosshairRef.current = true;
      try {
        chart.clearCrosshairPosition();
      } catch {
        // ignore
      }
      isApplyingExternalCrosshairRef.current = false;
      return;
    }

    const candles = displayCandlesRef.current;
    if (!candles || candles.length === 0) return;

    const bar = findContainingCandle(candles, externalCrosshairTime, timeframe);
    if (!bar) {
      isApplyingExternalCrosshairRef.current = true;
      try { chart.clearCrosshairPosition(); } catch { /* ignore */ }
      isApplyingExternalCrosshairRef.current = false;
      return;
    }

    isApplyingExternalCrosshairRef.current = true;
    try {
      chart.setCrosshairPosition(bar.close, bar.time, series);
    } catch {
      // ignore if time not in visible series
    }
    isApplyingExternalCrosshairRef.current = false;
  }, [syncCrosshair, isSplitMode, externalCrosshairTime, timeframe]);

  // Dynamic price format precision
  useEffect(() => {
    if (!candleSeriesRef.current) return;
    candleSeriesRef.current.applyOptions({
      priceFormat: { type: 'price', precision: decimals, minMove },
    });
  }, [decimals, minMove]);

  // Dynamic theme update
  useEffect(() => {
    if (!chartRef.current) return;
    const palette = getChartThemePalette(theme);
    chartRef.current.applyOptions({
      layout: { background: { type: ColorType.Solid, color: palette.bg }, textColor: palette.text },
      grid: { vertLines: { color: palette.grid }, horzLines: { color: palette.grid } },
      crosshair: {
        vertLine: { color: palette.crosshair, labelBackgroundColor: palette.crosshairLabelBg },
        horzLine: { color: palette.crosshair, labelBackgroundColor: palette.crosshairLabelBg },
      },
      rightPriceScale: { borderColor: palette.border },
      timeScale: { borderColor: palette.border },
    });
    candleSeriesRef.current?.applyOptions({
      upColor: palette.upColor,
      downColor: palette.downColor,
      borderUpColor: palette.upColor,
      borderDownColor: palette.downColor,
      wickUpColor: palette.upColor,
      wickDownColor: palette.downColor,
      priceLineColor: palette.priceLineColor,
    });
    scheduleDrawOverlay();
  }, [theme, scheduleDrawOverlay]);

  // Dynamic rightOffset
  useEffect(() => {
    chartRef.current?.timeScale().applyOptions({ rightOffset });
  }, [rightOffset]);

  // Dynamic timezone
  useEffect(() => {
    if (!chartRef.current) return;
    const targetTz = getEffectiveTimezone(selectedTz);
    chartRef.current.applyOptions({
      timeScale: {
        tickMarkFormatter: (time: Time, tickMarkType: number, locale: string) => {
          try {
            const d = new Date((time as number) * 1000);
            if (tickMarkType < 3) {
              return d.toLocaleDateString(locale || 'en-US', { timeZone: targetTz, month: 'short', day: 'numeric' });
            }
            return d.toLocaleTimeString(locale || 'en-US', { timeZone: targetTz, hour: '2-digit', minute: '2-digit', hour12: false });
          } catch {
            return '';
          }
        },
      },
      localization: {
        timeFormatter: (time: Time) => {
          try {
            const d = new Date((time as number) * 1000);
            return d.toLocaleString('en-US', {
              timeZone: targetTz,
              year: 'numeric',
              month: 'short',
              day: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false,
            });
          } catch {
            return new Date((time as number) * 1000).toISOString();
          }
        },
      },
    });
  }, [selectedTz]);

  // Dynamic Magnet Crosshair
  useEffect(() => {
    chartRef.current?.applyOptions({
      crosshair: { mode: magnetMode ? CrosshairMode.Magnet : CrosshairMode.Normal },
    });
  }, [magnetMode]);

  const syncCountdownAndLatestBar = useCallback(
    (tf: ChartTimeframe) => {
      const candles = displayCandlesRef.current;
      const latest = liveCandleRef.current || (candles.length > 0 ? candles[candles.length - 1] : null);

      if (latest) {
        const change = latest.close - latest.open;
        const changePct = latest.open > 0 ? (change / latest.open) * 100 : 0;
        const tz = getEffectiveTimezone(selectedTz);
        let timeStr = '';
        try {
          const d = new Date((latest.time as number) * 1000);
          timeStr = d.toLocaleString('en-US', {
            timeZone: tz,
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          });
        } catch {
          timeStr = '';
        }
        setLatestBarOhlc({
          open: latest.open,
          high: latest.high,
          low: latest.low,
          close: latest.close,
          change,
          changePct,
          timeStr,
          isUp: latest.close >= latest.open,
        });
      }

      if (!latest || !countdownPrimitiveRef.current) {
        countdownPrimitiveRef.current?.setState({ visible: false });
        setCountdownText('');
        return;
      }

      const priceText = latest.close.toFixed(decimals);
      const isUp = latest.close >= latest.open;

      if (isResolved) {
        setCountdownText('');
        countdownPrimitiveRef.current.setState({
          visible: true,
          price: latest.close,
          priceText,
          countdownText: '',
          showCountdown: false,
          backColor: isUp ? TV_UP_COLOR : TV_DOWN_COLOR,
          textColor: '#ffffff',
        });
        return;
      }

      const tfSec = getTimeframeSeconds(tf);
      const serverNowMs = Date.now() + serverClockOffsetRef.current;
      const nowSec = Math.floor(serverNowMs / 1000);
      const nextCloseSec = (Math.floor(nowSec / tfSec) + 1) * tfSec;
      const remainingSec = Math.max(0, nextCloseSec - nowSec);
      const text = marketOpenRef.current ? formatCandleCountdown(remainingSec) : 'CLOSED';
      const backColor = marketOpenRef.current
        ? (isUp ? TV_UP_COLOR : TV_DOWN_COLOR)
        : '#434651';

      setCountdownText(text);
      countdownPrimitiveRef.current.setState({
        visible: true,
        price: latest.close,
        priceText,
        countdownText: text,
        showCountdown: true,
        backColor,
        textColor: '#ffffff',
      });
    },
    [isResolved, selectedTz, decimals]
  );

  // 1-second candle countdown & clock ticker
  useEffect(() => {
    const tickClock = () => {
      const serverNowMs = Date.now() + serverClockOffsetRef.current;
      const formattedClock = formatTzTime(Math.floor(serverNowMs / 1000), selectedTz, true);
      setClockText(formattedClock);
      syncCountdownAndLatestBar(timeframe);
    };

    tickClock();
    const timer = window.setInterval(() => {
      if (!document.hidden) tickClock();
    }, 1000);
    const handleVis = () => {
      if (!document.hidden) tickClock();
    };
    document.addEventListener('visibilitychange', handleVis);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVis);
    };
  }, [timeframe, selectedTz, syncCountdownAndLatestBar]);

  const applyLivePriceToSeries = useCallback(
    (price: number, tf: ChartTimeframe, expectedSeriesKey: string) => {
      if (isResolved || !candleSeriesRef.current) return;
      if (!Number.isFinite(price) || price <= 0) return;
      if (activeSeriesKeyRef.current !== expectedSeriesKey) return;

      const histCandles = displayCandlesRef.current;
      if (!histCandles || histCandles.length === 0) return;
      if (!marketOpenRef.current) return;

      const lastHist = histCandles[histCandles.length - 1];
      const lastHistTime = lastHist.time as number;
      const tfSec = getTimeframeSeconds(tf);
      const serverNowMs = Date.now() + serverClockOffsetRef.current;
      const bucketTime = getCandleBucketTime(tf, serverNowMs) as number;

      let candleTime: UTCTimestamp;
      if (bucketTime <= lastHistTime) {
        candleTime = lastHistTime as UTCTimestamp;
      } else if (bucketTime <= lastHistTime + tfSec * 2) {
        candleTime = bucketTime as UTCTimestamp;
      } else {
        candleTime = lastHistTime as UTCTimestamp;
      }

      const targetTimeNum = candleTime as number;
      if (!liveCandleRef.current || (liveCandleRef.current.time as number) !== targetTimeNum) {
        const isSameAsLastHist = targetTimeNum === lastHistTime;
        liveCandleRef.current = {
          time: candleTime,
          open: isSameAsLastHist ? lastHist.open : lastHist.close,
          high: isSameAsLastHist ? Math.max(lastHist.high, price) : Math.max(lastHist.close, price),
          low: isSameAsLastHist ? Math.min(lastHist.low, price) : Math.min(lastHist.close, price),
          close: price,
        };
      } else {
        liveCandleRef.current = {
          ...liveCandleRef.current,
          high: Math.max(liveCandleRef.current.high, price),
          low: Math.min(liveCandleRef.current.low, price),
          close: price,
        };
      }

      try {
        candleSeriesRef.current.update(liveCandleRef.current);
        if (targetTimeNum === lastHistTime) {
          histCandles[histCandles.length - 1] = liveCandleRef.current;
        } else if (targetTimeNum > lastHistTime) {
          histCandles.push(liveCandleRef.current);
        }
        syncCountdownAndLatestBar(tf);
        scheduleDrawOverlay();
      } catch {
        // Series transitioning
      }
    },
    [isResolved, scheduleDrawOverlay, syncCountdownAndLatestBar]
  );

  // 2a. Decoupled fast candle fetch (NEVER re-runs when setup levels/prices tick!)
  const [candlesVersion, setCandlesVersion] = useState(0);

  useEffect(() => {
    if (!chartRef.current || !candleSeriesRef.current) return;

    let isMounted = true;
    const seriesKey = `${setup.id}:${setup.instrument}:${timeframe}`;
    liveCandleRef.current = null;
    activeSeriesKeyRef.current = '';

    const applyCandles = (
      formattedCandles: CandlestickData<Time>[],
      quote: QuoteSnapshot | null,
      provider: string,
      serverTimeMs: number,
      marketOpen: boolean,
      isBackgroundRefresh: boolean
    ) => {
      if (!isMounted || !candleSeriesRef.current) return;
      const series = candleSeriesRef.current;

      if (quote) {
        setServerQuote(quote);
        if (quote.price && quote.price > 0) setLiveQuotePrice(quote.price);
      }
      if (provider) onFeedProviderChange?.(paneId, provider);
      if (Number.isFinite(serverTimeMs) && serverTimeMs > 0) {
        serverClockOffsetRef.current = serverTimeMs - Date.now();
      }
      marketOpenRef.current = marketOpen;
      onMarketOpenChange?.(paneId, marketOpen);

      let displayCandles = formattedCandles.slice();
      if (isResolved && resolvedTimestamp) {
        try {
          const exitUnix = Math.floor(new Date(resolvedTimestamp).getTime() / 1000);
          const filtered = displayCandles.filter((c) => (c.time as number) <= exitUnix);
          if (filtered.length > 0) displayCandles = filtered;
        } catch {
          // ignore
        }
      }

      const savedRange = isBackgroundRefresh ? chartRef.current?.timeScale().getVisibleLogicalRange() : null;

      displayCandlesRef.current = displayCandles;
      liveCandleRef.current = null;
      series.setData(displayCandles);
      activeSeriesKeyRef.current = seriesKey;

      if (!isResolved) {
        const bestLivePrice =
          (quote?.price && quote.price > 0 ? quote.price : 0) ||
          (setup.current_price && Number(setup.current_price) > 0 ? Number(setup.current_price) : 0);
        if (bestLivePrice > 0) {
          applyLivePriceToSeries(bestLivePrice, timeframe, seriesKey);
        }
      }
      syncCountdownAndLatestBar(timeframe);

      if (savedRange) {
        try { chartRef.current?.timeScale().setVisibleLogicalRange(savedRange); } catch { /* ignore */ }
      } else if (lastFittedKeyRef.current !== seriesKey) {
        chartRef.current?.priceScale('right').applyOptions({ autoScale: true });

        if (isResolved && (entryTimestamp || resolvedTimestamp)) {
          try {
            const entryUnix = entryTimestamp ? Math.floor(new Date(entryTimestamp).getTime() / 1000) : null;
            const exitUnix = resolvedTimestamp ? Math.floor(new Date(resolvedTimestamp).getTime() / 1000) : null;
            let minIdx = -1;
            displayCandles.forEach((c, idx) => {
              const t = c.time as number;
              if (entryUnix && Math.abs(t - entryUnix) < 86400 && (minIdx === -1 || idx < minIdx)) minIdx = idx;
              if (exitUnix && Math.abs(t - exitUnix) < 86400 && (minIdx === -1 || idx < minIdx)) minIdx = idx;
            });
            if (minIdx !== -1) {
              chartRef.current?.timeScale().setVisibleLogicalRange({
                from: Math.max(0, minIdx - 15),
                to: displayCandles.length - 1 + 4,
              });
            } else {
              chartRef.current?.timeScale().fitContent();
            }
          } catch {
            chartRef.current?.timeScale().fitContent();
          }
        } else {
          const resolvedRange = resolveRangeAfterTimeframeChange(
            displayCandles,
            tfViewportSnapshotRef.current,
            rightOffsetRef.current
          );
          tfViewportSnapshotRef.current = null;
          if (resolvedRange) {
            chartRef.current?.timeScale().setVisibleLogicalRange(resolvedRange);
          } else {
            const total = displayCandles.length;
            const visibleBars = Math.min(total, isSplitMode ? 80 : 105);
            chartRef.current?.timeScale().setVisibleLogicalRange({
              from: Math.max(0, total - visibleBars),
              to: total - 1 + rightOffsetRef.current,
            });
          }
        }
        lastFittedKeyRef.current = seriesKey;
      }

      setLoading(false);
      setCandlesVersion((v) => v + 1);
      scheduleDrawOverlay();
      window.setTimeout(() => scheduleDrawOverlay(), 60);
    };

    // Fast path: 0ms render from shared client cache!
    const cached = getCachedCandleEntry(setup.instrument, timeframe, isResolved);
    let renderedFromCache = false;
    if (cached) {
      renderedFromCache = true;
      setError(null);
      applyCandles(
        cached.entry.candles,
        cached.entry.quote,
        cached.entry.provider,
        cached.entry.serverTimeMs,
        cached.entry.marketOpen,
        false
      );
      prefetchAdjacentTimeframes(setup.instrument, timeframe, isResolved);
      if (cached.isFresh) {
        return () => {
          isMounted = false;
        };
      }
    } else {
      setLoading(true);
      setError(null);
    }

    fetchCandlesShared(setup.instrument, timeframe, isResolved)
      .then((entry) => {
        if (!isMounted || !candleSeriesRef.current) return;
        applyCandles(
          entry.candles,
          entry.quote,
          entry.provider,
          entry.serverTimeMs,
          entry.marketOpen,
          renderedFromCache
        );
        prefetchAdjacentTimeframes(setup.instrument, timeframe, isResolved);
      })
      .catch((err) => {
        if (!isMounted) return;
        if (!renderedFromCache) {
          setError(err instanceof Error ? err.message : 'Failed to load chart data');
          setLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
    // Intentionally scoped to setup identity + instrument + timeframe + resolved state (zero refetches on tick updates!)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setup.id, setup.instrument, timeframe, isResolved]);

  // 2b. Decoupled Price Lines & Exit Markers (updates instantly without touching candles!)
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;

    priceLinesRef.current.forEach((line) => {
      try { series.removePriceLine(line); } catch { /* ignored */ }
    });
    priceLinesRef.current = [];

    const lines: IPriceLine[] = [];
    const primaryEntry = execPrice > 0 ? execPrice : (entryMid > 0 ? entryMid : (entryLow + entryHigh) / 2);
    const isBeStopAtEntry = primaryEntry > 0 && stopVal > 0 && Math.abs(stopVal - primaryEntry) <= priceEps;

    if (!isPending && primaryEntry > 0) {
      lines.push(series.createPriceLine({
        price: primaryEntry,
        color: '#f59e0b',
        lineWidth: 2,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: isBeStopAtEntry ? 'ENTRY / BE' : 'ENTRY',
      }));
    } else if (isPending && entryMid > 0) {
      lines.push(series.createPriceLine({
        price: entryMid,
        color: '#f59e0b',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'PENDING',
      }));
    }

    const effectiveInitialStop = initialStopVal > 0 ? initialStopVal : stopVal;
    const exitMatchesStop = exitPriceVal > 0 && Math.abs(exitPriceVal - effectiveInitialStop) <= priceEps;
    if (effectiveInitialStop > 0 && !exitMatchesStop && !(isBeStopAtEntry && Math.abs(effectiveInitialStop - primaryEntry) <= priceEps)) {
      lines.push(series.createPriceLine({
        price: effectiveInitialStop,
        color: '#ef4444',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: isResolved ? 'INIT SL' : 'SL',
      }));
    }

    if (stopVal > 0 && Math.abs(stopVal - effectiveInitialStop) > priceEps && !isBeStopAtEntry) {
      const exitMatchesTrailedStop = exitPriceVal > 0 && Math.abs(exitPriceVal - stopVal) <= priceEps;
      if (!exitMatchesTrailedStop) {
        lines.push(series.createPriceLine({
          price: stopVal,
          color: '#eab308',
          lineWidth: 2,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: isRunner ? 'BE SL' : 'TRAIL SL',
        }));
      }
    }

    const exitMatchesTp1 = isResolved && exitPriceVal > 0 && Math.abs(exitPriceVal - tp1Val) <= priceEps;
    if (tp1Val > 0) {
      lines.push(series.createPriceLine({
        price: tp1Val,
        color: '#10b981',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: exitMatchesTp1
          ? `EXIT TP1 +${setup.r_multiple_1 || 2.0}R`
          : (isRunner ? `TP1 ✓ +${setup.r_multiple_1 || 2.0}R` : `TP1 +${setup.r_multiple_1 || 2.0}R`),
      }));
    }

    const exitMatchesTp2 = isResolved && exitPriceVal > 0 && tp2Val && Math.abs(exitPriceVal - tp2Val) <= priceEps;
    if (tp2Val && tp2Val > 0) {
      lines.push(series.createPriceLine({
        price: tp2Val,
        color: '#10b981',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: exitMatchesTp2
          ? `EXIT TP2 +${setup.r_multiple_2 || 3.0}R`
          : `TP2 +${setup.r_multiple_2 || 3.0}R`,
      }));
    }

    if (exitPriceVal > 0 && isResolved && !exitMatchesTp1 && !exitMatchesTp2 && !exitMatchesStop) {
      lines.push(series.createPriceLine({
        price: exitPriceVal,
        color: '#38bdf8',
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: 'EXIT',
      }));
    }

    priceLinesRef.current = lines;

    // Exit candlestick markers
    const displayCandles = displayCandlesRef.current;
    const markers: SeriesMarker<Time>[] = [];
    if (resolvedTimestamp && isResolved && displayCandles.length > 0) {
      try {
        const resUnix = Math.floor(new Date(resolvedTimestamp).getTime() / 1000);
        const closestRes =
          findContainingCandle(displayCandles, resUnix, timeframe) ||
          displayCandles[displayCandles.length - 1];
        if (closestRes) {
          const reason = (setup.outcome_type || setup.invalidation_reason || 'resolved').toUpperCase();
          const isWin = reason.includes('TP');
          const cleanReason = reason.replace('_HIT', '').replace('_STOP', '');
          let exitPriceLabel = '';
          if (exitPriceVal > 0) {
            if (showBidAsk) {
              const { bid: exitBid, ask: exitAsk, filledSide: exitSide } = getDirectionalBidAsk(
                setup.instrument, exitPriceVal, isLong, false, serverQuote
              );
              exitPriceLabel = exitSide === 'bid'
                ? `BID ${exitBid.toFixed(decimals)} · ASK ${exitAsk.toFixed(decimals)}`
                : `ASK ${exitAsk.toFixed(decimals)} · BID ${exitBid.toFixed(decimals)}`;
            } else {
              exitPriceLabel = formatPrice(exitPriceVal, decimals);
            }
          }
          markers.push({
            time: closestRes.time,
            position: isWin ? 'aboveBar' : 'belowBar',
            color: isWin ? '#10b981' : '#ef4444',
            shape: 'circle',
            text: exitPriceLabel ? `${cleanReason} · ${exitPriceLabel}` : cleanReason,
            size: 2,
          });
        }
      } catch {
        // Skip malformed marker
      }
    }

    if (markers.length > 0) {
      markers.sort((a, b) => (a.time as number) - (b.time as number));
      try {
        if (!seriesMarkersRef.current) {
          seriesMarkersRef.current = createSeriesMarkers(series, markers);
        } else {
          seriesMarkersRef.current.setMarkers(markers);
        }
      } catch {
        // ignore
      }
    } else if (seriesMarkersRef.current) {
      try { seriesMarkersRef.current.setMarkers([]); } catch { /* ignore */ }
    }
  }, [
    candlesVersion, setup.instrument, setup.r_multiple_1, setup.r_multiple_2,
    setup.outcome_type, setup.invalidation_reason, entryLow, entryHigh, entryMid,
    execPrice, stopVal, initialStopVal, exitPriceVal, tp1Val, tp2Val,
    isPending, isRunner, isResolved, isLong, resolvedTimestamp, timeframe,
    decimals, priceEps, showBidAsk, serverQuote,
  ]);

  // 3a. Sync parent-pushed setup.current_price
  useEffect(() => {
    if (isResolved) return;
    const curPrice = Number(setup.current_price);
    if (!Number.isFinite(curPrice) || curPrice <= 0) return;
    const seriesKey = `${setup.id}:${setup.instrument}:${timeframe}`;
    applyLivePriceToSeries(curPrice, timeframe, seriesKey);
  }, [setup.id, setup.instrument, setup.current_price, timeframe, isResolved, applyLivePriceToSeries]);

  // 3b. Batched real-time quote stream (shared across both panes!)
  useEffect(() => {
    if (isResolved) return;
    const seriesKey = `${setup.id}:${setup.instrument}:${timeframe}`;
    return subscribeLiveQuote(setup.instrument, (payload) => {
      if (activeSeriesKeyRef.current !== seriesKey) return;
      if (payload.serverTimeMs > 0) {
        serverClockOffsetRef.current = payload.serverTimeMs - Date.now();
      }
      marketOpenRef.current = payload.marketOpen;
      onMarketOpenChange?.(paneId, payload.marketOpen);
      if (payload.provider) onFeedProviderChange?.(paneId, payload.provider);
      if (payload.quote && typeof payload.quote.price === 'number' && payload.quote.price > 0) {
        setServerQuote(payload.quote);
        setLiveQuotePrice(payload.quote.price);
        applyLivePriceToSeries(payload.quote.price, timeframe, seriesKey);
      }
    });
  }, [setup.id, setup.instrument, timeframe, isResolved, paneId, applyLivePriceToSeries, onFeedProviderChange, onMarketOpenChange]);

  // 4. Dynamic Bid/Ask Price Lines
  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    if (!candleSeries) return;

    if (bidLineRef.current) {
      try { candleSeries.removePriceLine(bidLineRef.current); } catch { /* ignore */ }
      bidLineRef.current = null;
    }
    if (askLineRef.current) {
      try { candleSeries.removePriceLine(askLineRef.current); } catch { /* ignore */ }
      askLineRef.current = null;
    }

    if (isResolved) return;

    const price = liveQuotePrice > 0
      ? liveQuotePrice
      : (currentPrice > 0 ? currentPrice : (serverQuote?.price && serverQuote.price > 0 ? serverQuote.price : 0));

    if (!showBidAsk || price <= 0) return;

    const { bid, ask } = getBidAskData(setup.instrument, price, serverQuote);
    try {
      bidLineRef.current = candleSeries.createPriceLine({
        price: bid,
        color: '#38bdf8',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: 'BID',
      });
      askLineRef.current = candleSeries.createPriceLine({
        price: ask,
        color: '#f43f5e',
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: 'ASK',
      });
    } catch {
      // ignore
    }

    return () => {
      if (bidLineRef.current) {
        try { candleSeries.removePriceLine(bidLineRef.current); } catch { /* ignore */ }
        bidLineRef.current = null;
      }
      if (askLineRef.current) {
        try { candleSeries.removePriceLine(askLineRef.current); } catch { /* ignore */ }
        askLineRef.current = null;
      }
    };
  }, [showBidAsk, liveQuotePrice, currentPrice, serverQuote, setup.instrument, timeframe, isResolved]);

  // Report live quote summary up to parent (used by single-chart footer)
  const effectivePrice = liveQuotePrice > 0
    ? liveQuotePrice
    : (currentPrice > 0 ? currentPrice : (serverQuote?.price && serverQuote.price > 0 ? serverQuote.price : 0));

  useEffect(() => {
    onLiveQuoteSummary?.(paneId, {
      price: effectivePrice,
      quote: serverQuote,
      clockText,
      isResolved,
    });
  }, [paneId, effectivePrice, serverQuote, clockText, isResolved, onLiveQuoteSummary]);

  // Sync overlay canvas on scroll/zoom
  useEffect(() => {
    if (!chartRef.current) return;
    const timeScale = chartRef.current.timeScale();
    const handleLogicalRangeChange = () => {
      scheduleDrawOverlay();
      const range = timeScale.getVisibleLogicalRange();
      const total = displayCandlesRef.current.length;
      if (range && total > 0) {
        const scrolledAway = range.to < total - 5;
        setIsScrolledBack((prev) => (prev === scrolledAway ? prev : scrolledAway));
      }
    };
    scheduleDrawOverlay();
    timeScale.subscribeVisibleLogicalRangeChange(handleLogicalRangeChange);
    return () => {
      try { timeScale.unsubscribeVisibleLogicalRangeChange(handleLogicalRangeChange); } catch { /* ignore */ }
      if (drawOverlayRafRef.current !== null) {
        cancelAnimationFrame(drawOverlayRafRef.current);
        drawOverlayRafRef.current = null;
      }
    };
  }, [scheduleDrawOverlay]);

  /* ── Interactive Drawing & Measure Pointer Handling (Capture Phase) ─────── */

  const getPlotRightEdge = useCallback(() => {
    const container = chartContainerRef.current;
    if (!container) return 0;
    let priceScaleWidth = 76;
    try {
      const w = chartRef.current?.priceScale('right').width();
      if (w && w > 40) priceScaleWidth = w + 8;
    } catch {
      // ignore
    }
    return Math.max(100, container.clientWidth - priceScaleWidth);
  }, []);

  const handleViewportPointerDownCapture = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      onActivatePane();

      // Only handle primary button
      if (e.button !== 0) return;

      // Ignore clicks on floating controls / inputs inside the viewport
      const target = e.target as HTMLElement | null;
      if (target && target.closest('button, input, select, .tv-drawing-inspector, .tv-text-note-popover')) {
        return;
      }

      const container = chartContainerRef.current;
      const chart = chartRef.current;
      const series = candleSeriesRef.current;
      if (!container || !chart || !series) return;

      const rect = container.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;
      const plotRightEdge = getPlotRightEdge();
      const timeAxisTop = rect.height - 28;

      // Let price axis and time axis interactions pass natively to Lightweight Charts
      if (localX < 0 || localX > plotRightEdge || localY < 0 || localY > timeAxisTop) {
        return;
      }

      const tool = activeToolRef.current;
      const candles = displayCandlesRef.current;

      // Mode 0: Admin Live Signal Draft Line Dragging (highest priority when active)
      const draft = liveSignalDraftRef.current;
      if (draft && tool === 'cursor') {
        const candidates: Array<{ key: DraftLineKey; price: number }> = [
          { key: 'entry', price: draft.entry },
          { key: 'stop', price: draft.stop },
          { key: 'tp1', price: draft.tp1 },
        ];
        if (draft.tp2 && draft.tp2 > 0) candidates.push({ key: 'tp2', price: draft.tp2 });

        let bestKey: DraftLineKey | null = null;
        let bestDist = 11;
        for (const item of candidates) {
          const y = series.priceToCoordinate(item.price);
          if (y !== null) {
            const dist = Math.abs(localY - y);
            if (dist < bestDist) {
              bestDist = dist;
              bestKey = item.key;
            }
          }
        }
        if (bestKey) {
          e.stopPropagation();
          e.preventDefault();
          draftLineDragRef.current = bestKey;
          hoveredDraftLineRef.current = bestKey;
          setHoverCursor('ns-resize');
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
          scheduleDrawOverlay();
          return;
        }
      }

      // Mode 1: Cursor / Select / Drag Existing Drawings
      if (tool === 'cursor') {
        const hit = hitTestDrawings(
          localX,
          localY,
          chart,
          series,
          candles,
          drawingsRef.current,
          timeframeRef.current,
          plotRightEdge
        );
        if (hit) {
          e.stopPropagation();
          e.preventDefault();
          const pt = pixelToChartPoint(chart, series, candles, localX, localY, timeframeRef.current, false);
          const targetDrawing = drawingsRef.current.find((d) => d.id === hit.drawingId);
          setSelectedDrawingId(hit.drawingId);
          if (pt && targetDrawing) {
            dragStateRef.current = {
              drawingId: hit.drawingId,
              handleIndex: hit.handleIndex,
              originPoint: pt,
              originalPoints: targetDrawing.points.map((p) => ({ ...p })),
            };
            undoStackRef.current = [...undoStackRef.current.slice(-24), drawingsRef.current];
            setHoverCursor('grabbing');
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              // ignore
            }
          }
          scheduleDrawOverlay();
        } else if (selectedDrawingIdRef.current) {
          setSelectedDrawingId(null);
          scheduleDrawOverlay();
        }
        return;
      }

      // Mode 2: Measure Tool
      if (tool === 'measure') {
        e.stopPropagation();
        e.preventDefault();
        const pt = pixelToChartPoint(chart, series, candles, localX, localY, timeframeRef.current, magnetModeRef.current);
        if (!pt) return;
        let barIndex = candles.findIndex((c) => (c.time as number) === pt.time);
        if (barIndex === -1 && candles.length > 0) {
          const nearest = findContainingCandle(candles, pt.time, timeframeRef.current);
          barIndex = nearest ? candles.indexOf(nearest) : candles.length - 1;
        }
        const mPt: MeasurePoint = { time: pt.time, price: pt.price, barIndex: Math.max(0, barIndex) };
        if (!measureRangeRef.current || measureRangeRef.current.locked) {
          measureRangeRef.current = { start: mPt, end: mPt, locked: false };
        } else {
          measureRangeRef.current = { ...measureRangeRef.current, end: mPt, locked: true };
        }
        scheduleDrawOverlay();
        return;
      }

      // Mode 3: Drawing Placement Tools
      e.stopPropagation();
      e.preventDefault();
      const pt = pixelToChartPoint(chart, series, candles, localX, localY, timeframeRef.current, magnetModeRef.current);
      if (!pt) return;

      if (tool === 'hline' || tool === 'ray') {
        const created: ChartDrawing = {
          id: createDrawingId(),
          type: tool,
          points: [pt],
          color: activeColorRef.current,
          createdAt: Date.now(),
        };
        commitDrawings([...drawingsRef.current, created]);
        setSelectedDrawingId(created.id);
        onToolCompleted();
        onAnnounce(tool === 'hline' ? 'Horizontal line placed' : 'Horizontal ray placed');
        scheduleDrawOverlay();
        return;
      }

      if (tool === 'long_pos' || tool === 'short_pos') {
        const pts = buildInitialPositionPoints(pt, candles, timeframeRef.current, tool === 'long_pos');
        const created: ChartDrawing = {
          id: createDrawingId(),
          type: tool,
          points: pts,
          color: tool === 'long_pos' ? '#089981' : '#f23645',
          createdAt: Date.now(),
        };
        commitDrawings([...drawingsRef.current, created]);
        setSelectedDrawingId(created.id);
        onToolCompleted();
        onAnnounce(`${tool === 'long_pos' ? 'Long' : 'Short'} position box placed — drag handles to adjust TP/SL`);
        scheduleDrawOverlay();
        return;
      }

      if (tool === 'text') {
        setPendingTextNote({
          point: pt,
          x: Math.min(plotRightEdge - 190, Math.max(10, localX)),
          y: Math.min(timeAxisTop - 44, Math.max(10, localY - 18)),
          value: '',
        });
        return;
      }

      // 2-click tools: trendline, rect, fib
      if (!draftDrawingRef.current) {
        draftDrawingRef.current = {
          id: createDrawingId(),
          type: tool,
          points: [pt, pt],
          color: activeColorRef.current,
          createdAt: Date.now(),
        };
        scheduleDrawOverlay();
      } else {
        const finished: ChartDrawing = {
          ...draftDrawingRef.current,
          points: [draftDrawingRef.current.points[0], pt],
        };
        draftDrawingRef.current = null;
        commitDrawings([...drawingsRef.current, finished]);
        setSelectedDrawingId(finished.id);
        onToolCompleted();
        onAnnounce(`${tool === 'fib' ? 'Fib retracement' : tool === 'rect' ? 'Zone box' : 'Trendline'} placed`);
        scheduleDrawOverlay();
      }
    },
    [onActivatePane, getPlotRightEdge, commitDrawings, onToolCompleted, onAnnounce, scheduleDrawOverlay]
  );

  const handleViewportPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const container = chartContainerRef.current;
      const chart = chartRef.current;
      const series = candleSeriesRef.current;
      if (!container || !chart || !series) return;

      const rect = container.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;
      const plotRightEdge = getPlotRightEdge();
      const candles = displayCandlesRef.current;

      // Active drag of Admin Live Signal Draft line
      if (draftLineDragRef.current && liveSignalDraftRef.current) {
        const rawPrice = series.coordinateToPrice(localY);
        if (rawPrice !== null && Number.isFinite(rawPrice) && rawPrice > 0) {
          const snapped = Number((Math.round(rawPrice / minMove) * minMove).toFixed(decimals));
          const key = draftLineDragRef.current;
          const nextDraft: LiveSignalDraft = { ...liveSignalDraftRef.current, [key]: snapped };
          liveSignalDraftRef.current = nextDraft;
          onLiveSignalDraftChangeRef.current?.(nextDraft);
          scheduleDrawOverlay();
        }
        return;
      }

      // Active drag of existing drawing or anchor handle
      if (dragStateRef.current) {
        const drag = dragStateRef.current;
        const pt = pixelToChartPoint(
          chart,
          series,
          candles,
          localX,
          localY,
          timeframeRef.current,
          magnetModeRef.current && drag.handleIndex !== null
        );
        if (!pt) return;

        const nextDrawings = drawingsRef.current.map((d) => {
          if (d.id !== drag.drawingId) return d;
          if (drag.handleIndex !== null) {
            const pts = d.points.map((p) => ({ ...p }));
            if (d.type === 'long_pos' || d.type === 'short_pos') {
              // Keep TP & SL right edge time aligned when dragging handle 1 or 2
              if (drag.handleIndex === 0) {
                pts[0] = pt;
              } else if (drag.handleIndex === 1) {
                pts[1] = pt;
                pts[2] = { ...pts[2], time: pt.time };
              } else if (drag.handleIndex === 2) {
                pts[2] = pt;
                pts[1] = { ...pts[1], time: pt.time };
              }
            } else {
              pts[drag.handleIndex] = pt;
            }
            return { ...d, points: pts };
          } else {
            const dt = pt.time - drag.originPoint.time;
            const dp = pt.price - drag.originPoint.price;
            return {
              ...d,
              points: drag.originalPoints.map((p) => ({
                time: p.time + dt,
                price: p.price + dp,
              })),
            };
          }
        });

        drawingsRef.current = nextDrawings;
        scheduleDrawOverlay();
        return;
      }

      // Live preview of 2-point drawing
      if (draftDrawingRef.current) {
        const pt = pixelToChartPoint(chart, series, candles, localX, localY, timeframeRef.current, magnetModeRef.current);
        if (pt) {
          draftDrawingRef.current = {
            ...draftDrawingRef.current,
            points: [draftDrawingRef.current.points[0], pt],
          };
          scheduleDrawOverlay();
        }
        return;
      }

      // Live preview of Measure range
      if (activeToolRef.current === 'measure' && measureRangeRef.current && !measureRangeRef.current.locked) {
        const pt = pixelToChartPoint(chart, series, candles, localX, localY, timeframeRef.current, magnetModeRef.current);
        if (pt) {
          let barIndex = candles.findIndex((c) => (c.time as number) === pt.time);
          if (barIndex === -1 && candles.length > 0) {
            const nearest = findContainingCandle(candles, pt.time, timeframeRef.current);
            barIndex = nearest ? candles.indexOf(nearest) : candles.length - 1;
          }
          measureRangeRef.current = {
            ...measureRangeRef.current,
            end: { time: pt.time, price: pt.price, barIndex: Math.max(0, barIndex) },
          };
          scheduleDrawOverlay();
        }
        return;
      }

      // Hover check on Admin Live Signal Draft lines
      if (activeToolRef.current === 'cursor' && liveSignalDraftRef.current) {
        const draft = liveSignalDraftRef.current;
        const candidates: Array<{ key: DraftLineKey; price: number }> = [
          { key: 'entry', price: draft.entry },
          { key: 'stop', price: draft.stop },
          { key: 'tp1', price: draft.tp1 },
        ];
        if (draft.tp2 && draft.tp2 > 0) candidates.push({ key: 'tp2', price: draft.tp2 });
        let hitKey: DraftLineKey | null = null;
        let bestDist = 10;
        for (const item of candidates) {
          const y = series.priceToCoordinate(item.price);
          if (y !== null && Math.abs(localY - y) < bestDist) {
            bestDist = Math.abs(localY - y);
            hitKey = item.key;
          }
        }
        if (hoveredDraftLineRef.current !== hitKey) {
          hoveredDraftLineRef.current = hitKey;
          scheduleDrawOverlay();
        }
        if (hitKey) {
          setHoverCursor('ns-resize');
          return;
        }
      }

      // Hover highlight in cursor mode
      if (activeToolRef.current === 'cursor' && drawingsRef.current.length > 0) {
        const hit = hitTestDrawings(
          localX,
          localY,
          chart,
          series,
          candles,
          drawingsRef.current,
          timeframeRef.current,
          plotRightEdge
        );
        const nextHoverId = hit?.drawingId ?? null;
        if (hoveredDrawingIdRef.current !== nextHoverId) {
          hoveredDrawingIdRef.current = nextHoverId;
          scheduleDrawOverlay();
        }
        setHoverCursor(hit ? (hit.handleIndex !== null ? 'pointer' : 'grab') : 'default');
      } else if (activeToolRef.current !== 'cursor') {
        setHoverCursor('crosshair');
      }
    },
    [getPlotRightEdge, scheduleDrawOverlay]
  );

  const handleViewportPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (draftLineDragRef.current) {
      draftLineDragRef.current = null;
      setHoverCursor('default');
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      scheduleDrawOverlay();
      return;
    }
    if (!dragStateRef.current) return;
    dragStateRef.current = null;
    setHoverCursor('grab');
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    // Sync final dragged positions into React state so localStorage saves cleanly
    setDrawings([...drawingsRef.current]);
  }, []);

  const commitPendingTextNote = useCallback(() => {
    if (!pendingTextNote) return;
    const text = pendingTextNote.value.trim();
    if (text) {
      const created: ChartDrawing = {
        id: createDrawingId(),
        type: 'text',
        points: [pendingTextNote.point],
        color: activeColorRef.current,
        text,
        createdAt: Date.now(),
      };
      commitDrawings([...drawingsRef.current, created]);
      setSelectedDrawingId(created.id);
      onAnnounce(`Text note "${text}" placed`);
    }
    setPendingTextNote(null);
    onToolCompleted();
    scheduleDrawOverlay();
  }, [pendingTextNote, commitDrawings, onAnnounce, onToolCompleted, scheduleDrawOverlay]);

  /* ── Imperative Controls Exposed to Parent Modal ────────────────────────── */

  const handleZoom = useCallback((zoomIn: boolean) => {
    if (!chartRef.current) return;
    const timeScale = chartRef.current.timeScale();
    const visibleRange = timeScale.getVisibleLogicalRange();
    if (!visibleRange) return;

    const totalBars = displayCandlesRef.current.length || 100;
    const currentSpan = Math.max(1, visibleRange.to - visibleRange.from);
    const minSpan = 12;
    const maxSpan = Math.max(totalBars + 18, 60);
    const factor = zoomIn ? 0.72 : 1.38;
    const nextSpan = Math.max(minSpan, Math.min(maxSpan, currentSpan * factor));

    const nearRightEdge = visibleRange.to >= totalBars - 12;
    let newFrom: number;
    let newTo: number;
    if (nearRightEdge) {
      newTo = Math.min(totalBars + 10, Math.max(visibleRange.to, totalBars - 1 + 6));
      newFrom = newTo - nextSpan;
    } else {
      const center = (visibleRange.from + visibleRange.to) / 2;
      newFrom = center - nextSpan / 2;
      newTo = center + nextSpan / 2;
    }
    timeScale.setVisibleLogicalRange({ from: newFrom, to: newTo });
  }, []);

  const handleFitAll = useCallback(() => {
    if (!chartRef.current) return;
    fitLevelsModeRef.current = true;
    chartRef.current.priceScale('right').applyOptions({ autoScale: true });
    chartRef.current.timeScale().fitContent();
    requestAnimationFrame(() => {
      fitLevelsModeRef.current = false;
    });
    onAnnounce(`${setup.instrument} chart fitted to candles and levels`);
  }, [setup.instrument, onAnnounce]);

  const handleResetView = useCallback(() => {
    if (!chartRef.current) return;
    const total = displayCandlesRef.current.length;
    setAutoScaleEnabled(true);
    setScaleMode('normal');
    chartRef.current.priceScale('right').applyOptions({
      autoScale: true,
      mode: PriceScaleMode.Normal,
    });
    if (total > 0) {
      const visibleBars = Math.min(total, isSplitMode ? 80 : 95);
      chartRef.current.timeScale().setVisibleLogicalRange({
        from: Math.max(0, total - visibleBars),
        to: total - 1 + rightOffsetRef.current,
      });
    } else {
      chartRef.current.timeScale().fitContent();
    }
    setIsScrolledBack(false);
    onAnnounce(`${setup.instrument} chart reset to default view`);
  }, [isSplitMode, setup.instrument, onAnnounce]);

  const handleScrollToRealTime = useCallback(() => {
    chartRef.current?.timeScale().scrollToRealTime();
    setIsScrolledBack(false);
  }, []);

  const toggleScaleMode = useCallback((mode: 'log' | 'percent') => {
    setScaleMode((prev) => {
      const next = prev === mode ? 'normal' : mode;
      chartRef.current?.priceScale('right').applyOptions({
        mode:
          next === 'log'
            ? PriceScaleMode.Logarithmic
            : next === 'percent'
              ? PriceScaleMode.Percentage
              : PriceScaleMode.Normal,
      });
      return next;
    });
  }, []);

  const toggleAutoScale = useCallback(() => {
    setAutoScaleEnabled((prev) => {
      const next = !prev;
      chartRef.current?.priceScale('right').applyOptions({ autoScale: next });
      return next;
    });
  }, []);

  const undoDrawing = useCallback(() => {
    if (undoStackRef.current.length > 0) {
      const prev = undoStackRef.current[undoStackRef.current.length - 1];
      undoStackRef.current = undoStackRef.current.slice(0, -1);
      drawingsRef.current = prev;
      setDrawings(prev);
      setSelectedDrawingId(null);
      onAnnounce('Undid last drawing change');
    } else if (drawingsRef.current.length > 0) {
      const next = drawingsRef.current.slice(0, -1);
      drawingsRef.current = next;
      setDrawings(next);
      setSelectedDrawingId(null);
      onAnnounce('Removed last drawing');
    }
  }, [onAnnounce]);

  const deleteSelectedDrawing = useCallback(() => {
    if (!selectedDrawingIdRef.current) return;
    const idToRemove = selectedDrawingIdRef.current;
    const next = drawingsRef.current.filter((d) => d.id !== idToRemove);
    commitDrawings(next);
    setSelectedDrawingId(null);
    onAnnounce('Deleted selected drawing');
  }, [commitDrawings, onAnnounce]);

  const clearAllDrawings = useCallback(() => {
    if (drawingsRef.current.length === 0) return;
    commitDrawings([]);
    setSelectedDrawingId(null);
    draftDrawingRef.current = null;
    onAnnounce(`Cleared all drawings on ${setup.instrument}`);
  }, [commitDrawings, setup.instrument, onAnnounce]);

  const setSelectedDrawingColor = useCallback(
    (hex: string) => {
      if (!selectedDrawingIdRef.current) return;
      const id = selectedDrawingIdRef.current;
      const next = drawingsRef.current.map((d) => (d.id === id ? { ...d, color: hex } : d));
      commitDrawings(next);
    },
    [commitDrawings]
  );

  const clearActiveInteraction = useCallback(() => {
    if (pendingTextNote) {
      setPendingTextNote(null);
      return true;
    }
    if (draftDrawingRef.current) {
      draftDrawingRef.current = null;
      scheduleDrawOverlay();
      return true;
    }
    if (measureRangeRef.current) {
      measureRangeRef.current = null;
      onSelectTool('cursor');
      scheduleDrawOverlay();
      return true;
    }
    if (selectedDrawingIdRef.current) {
      setSelectedDrawingId(null);
      scheduleDrawOverlay();
      return true;
    }
    if (activeToolRef.current !== 'cursor') {
      onSelectTool('cursor');
      return true;
    }
    return false;
  }, [pendingTextNote, onSelectTool, scheduleDrawOverlay]);

  useEffect(() => {
    onScaleStateChange?.(paneId, { autoScale: autoScaleEnabled, scaleMode });
  }, [paneId, autoScaleEnabled, scaleMode, onScaleStateChange]);

  useImperativeHandle(
    ref,
    () => ({
      zoom: handleZoom,
      fitAll: handleFitAll,
      resetView: handleResetView,
      toggleAutoScale,
      toggleScaleMode,
      undoDrawing,
      deleteSelectedDrawing,
      clearAllDrawings,
      setSelectedDrawingColor,
      clearActiveInteraction,
      setTimeframeDirect: setTimeframe,
      getTimeframe: () => timeframeRef.current,
    }),
    [
      handleZoom,
      handleFitAll,
      handleResetView,
      toggleAutoScale,
      toggleScaleMode,
      undoDrawing,
      deleteSelectedDrawing,
      clearAllDrawings,
      setSelectedDrawingColor,
      clearActiveInteraction,
      setTimeframe,
    ]
  );

  const liveBidAsk = getBidAskData(setup.instrument, effectivePrice, serverQuote);
  const selectedDrawing = selectedDrawingId ? drawings.find((d) => d.id === selectedDrawingId) || null : null;

  const pickerOptions = useMemo(() => {
    const list = availableSetups ? [...availableSetups] : [];
    if (!list.some((s) => s.id === setup.id)) {
      list.unshift(setup);
    }
    return list;
  }, [availableSetups, setup]);

  return (
    <section
      className={`chart-pane${isSplitMode ? ' is-split' : ''}${isSplitMode && isActivePane ? ' is-active-pane' : ''}`}
      aria-label={`${setup.instrument} live chart pane`}
      onMouseDown={onActivatePane}
    >
      {/* Compact Per-Pane Header Bar in Split View */}
      {isSplitMode && (
        <div className="split-pane-header">
          <div className="split-pane-identity">
            <span className={`split-pane-slot${isActivePane ? ' active' : ''}`}>
              {paneId === 'left' ? 'A' : 'B'}
            </span>
            <select
              aria-label={`Select signal for ${paneId} chart`}
              className="split-signal-select"
              value={setup.id}
              onChange={(e) => {
                const chosen = pickerOptions.find((s) => s.id === e.target.value);
                if (chosen) onChangeSetup?.(chosen);
              }}
            >
              {pickerOptions.map((s) => (
                <option key={s.id} value={s.id}>
                  {formatSignalOptionLabel(s)}
                </option>
              ))}
            </select>
            <span className={`bias-tag mini ${isLong ? 'long' : 'short'}`}>
              {isLong ? 'LONG' : 'SHORT'}
            </span>
          </div>

          <div className="split-pane-controls">
            <div role="group" aria-label={`${setup.instrument} timeframe`} className="tf-selector compact">
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf.id}
                  type="button"
                  aria-pressed={timeframe === tf.id}
                  onClick={() => setTimeframe(tf.id)}
                  title={tf.id === defaultEntryTf ? `${tf.title} (Setup Entry TF)` : tf.title}
                >
                  {tf.label}
                  {tf.id === defaultEntryTf && <span className="tf-star" aria-hidden="true">★</span>}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="split-pane-icon-btn"
              onClick={handleFitAll}
              title={`Fit ${setup.instrument} levels`}
              aria-label={`Fit ${setup.instrument} levels`}
            >
              <IconMiniFit />
            </button>
            {onMaximizePane && (
              <button
                type="button"
                className="split-pane-icon-btn"
                onClick={onMaximizePane}
                title={`Expand ${setup.instrument} to full screen`}
                aria-label={`Expand ${setup.instrument} to full screen`}
              >
                <IconMaximize />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Compact Per-Pane Levels Strip in Split View */}
      {isSplitMode && (
        <div className="split-pane-levels" aria-label={`${setup.instrument} signal levels`}>
          <span className="spl-item entry">
            <span className="spl-k">ENT</span>
            <span className="spl-v">{formatPrice(entryMid || entryLow, decimals)}</span>
          </span>
          <span className="spl-item stop">
            <span className="spl-k">SL</span>
            <span className="spl-v">{formatPrice(stopVal, decimals)}</span>
          </span>
          <span className="spl-item tp">
            <span className="spl-k">TP1</span>
            <span className="spl-v">{formatPrice(tp1Val, decimals)}</span>
          </span>
          {tp2Val && tp2Val > 0 && (
            <span className="spl-item tp">
              <span className="spl-k">TP2</span>
              <span className="spl-v">{formatPrice(tp2Val, decimals)}</span>
            </span>
          )}
          {effectivePrice > 0 && (
            <span className="spl-item live">
              <span className="spl-k">LIVE</span>
              <span className="spl-v">{formatPrice(effectivePrice, decimals)}</span>
            </span>
          )}
        </div>
      )}

      {/* Main Chart Viewport + Drawing Overlay */}
      <div
        id={containerId}
        ref={viewportRef}
        className={`chart-container-wrapper${activeTool !== 'cursor' ? ' is-drawing-tool' : ''}${activeTool === 'measure' ? ' is-measuring' : ''}`}
        style={{ cursor: hoverCursor }}
        onPointerDownCapture={handleViewportPointerDownCapture}
        onPointerMove={handleViewportPointerMove}
        onPointerUp={handleViewportPointerUp}
      >
        {/* Centered Watermark */}
        <div className="tv-chart-watermark" aria-hidden="true">
          <div className="tv-watermark-symbol">{setup.instrument}</div>
          <div className="tv-watermark-tf">{timeframe.toUpperCase()}</div>
        </div>

        {/* Floating OHLC Legend Pill */}
        {!loading && !error && (crosshairOhlc || latestBarOhlc) && (() => {
          const hud = (crosshairOhlc || latestBarOhlc)!;
          const sign = hud.changePct >= 0 ? '+' : '';
          return (
            <div className={`chart-ohlc-hud tl-legend-pill${isSplitMode ? ' is-split-compact' : ''}`} aria-hidden="true">
              {!isSplitMode && (
                <div className="tl-legend-identity">
                  <span className="tl-legend-symbol">{setup.instrument}</span>
                  <span className="tl-legend-tf">({timeframe.toUpperCase()})</span>
                  <span className="tl-legend-time">{hud.timeStr}</span>
                </div>
              )}
              <div className="tl-legend-ohlc">
                <span className="tl-ohlc-cell"><span className="tl-ohlc-k">O</span><span className="tl-ohlc-v">{hud.open.toFixed(decimals)}</span></span>
                <span className="tl-ohlc-cell"><span className="tl-ohlc-k">H</span><span className="tl-ohlc-v">{hud.high.toFixed(decimals)}</span></span>
                <span className="tl-ohlc-cell"><span className="tl-ohlc-k">L</span><span className="tl-ohlc-v">{hud.low.toFixed(decimals)}</span></span>
                <span className="tl-ohlc-cell"><span className="tl-ohlc-k">C</span><span className="tl-ohlc-v">{hud.close.toFixed(decimals)}</span></span>
                <span className={`tl-legend-pct ${hud.isUp ? 'up' : 'down'}`}>
                  {sign}{hud.changePct.toFixed(2)}%
                </span>
                {!isResolved && countdownText && (
                  <span className="tl-legend-countdown" title="Time to candle close">
                    ⏱ {countdownText}
                  </span>
                )}
              </div>
            </div>
          );
        })()}

        {/* Floating Mini Drawing Inspector when a Drawing is Selected */}
        {selectedDrawing && (
          <div className="tv-drawing-inspector" role="group" aria-label="Selected drawing style">
            <span className="tv-inspector-label">
              {selectedDrawing.type.replace('_', ' ').toUpperCase()}
            </span>
            <div className="tv-inspector-colors">
              {DRAWING_COLORS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className="tv-swatch-btn"
                  aria-label={`Set color ${c.label}`}
                  aria-pressed={selectedDrawing.color.toLowerCase() === c.hex.toLowerCase()}
                  style={{ backgroundColor: c.hex }}
                  onClick={() => setSelectedDrawingColor(c.hex)}
                />
              ))}
            </div>
            <button
              type="button"
              className="tv-inspector-del"
              onClick={deleteSelectedDrawing}
              title="Delete selected drawing (Del)"
            >
              Delete
            </button>
          </div>
        )}

        {/* Inline Floating Text Note Input */}
        {pendingTextNote && (
          <div
            className="tv-text-note-popover"
            style={{ left: pendingTextNote.x, top: pendingTextNote.y }}
          >
            <input
              type="text"
              autoFocus
              className="tv-text-note-input"
              placeholder="Type note & press Enter…"
              value={pendingTextNote.value}
              onChange={(e) => setPendingTextNote((prev) => (prev ? { ...prev, value: e.target.value } : null))}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  commitPendingTextNote();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setPendingTextNote(null);
                  onSelectTool('cursor');
                }
              }}
            />
            <button type="button" className="tv-text-note-ok" onClick={commitPendingTextNote}>
              Add
            </button>
          </div>
        )}

        {loading && (
          <div className="chart-overlay-loader" role="status">
            <span className="loader-spinner" aria-hidden="true" />
            <span>Loading {setup.instrument} {timeframe.toUpperCase()} candles…</span>
          </div>
        )}
        {error && (
          <div className="chart-overlay-error" role="alert">
            Unable to load live candles: {error}
          </div>
        )}

        {isScrolledBack && !loading && !error && (
          <button
            type="button"
            className="tv-jump-latest-btn"
            onClick={handleScrollToRealTime}
            title="Jump to latest candle"
            aria-label="Jump to latest candle"
          >
            <IconJumpLatest />
          </button>
        )}

        <div ref={chartContainerRef} className="chart-canvas-container" />
        <canvas ref={overlayCanvasRef} className="zone-overlay-canvas" />
      </div>

      {/* Compact Per-Pane Footer in Split View */}
      {isSplitMode && (
        <div className="split-pane-footer">
          <div className="split-pane-footer-left">
            <span className={`tl-stream-badge ${isResolved ? 'review' : (marketOpenRef.current ? 'live' : 'closed')}`}>
              {isResolved ? 'REVIEW' : (marketOpenRef.current ? 'LIVE' : 'CLOSED')}
            </span>
            {effectivePrice > 0 && (
              <span className="split-pane-bidask">
                B {liveBidAsk.bid.toFixed(liveBidAsk.decimals)} · A {liveBidAsk.ask.toFixed(liveBidAsk.decimals)}
              </span>
            )}
          </div>
          <div className="tv-scale-modes" role="group" aria-label={`${setup.instrument} scale modes`}>
            <button type="button" className="tv-scale-btn tl-auto-btn" aria-pressed={autoScaleEnabled} onClick={toggleAutoScale}>auto</button>
            <button type="button" className="tv-scale-btn" aria-pressed={scaleMode === 'percent'} onClick={() => toggleScaleMode('percent')}>%</button>
            <button type="button" className="tv-scale-btn" aria-pressed={scaleMode === 'log'} onClick={() => toggleScaleMode('log')}>log</button>
            <button type="button" className="tv-scale-btn" onClick={handleResetView}>reset</button>
          </div>
        </div>
      )}
    </section>
  );
});

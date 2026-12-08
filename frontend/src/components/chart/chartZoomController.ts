import type { IChartApi } from 'lightweight-charts';

/**
 * TradingView / TradersLab native interaction physics:
 * - Instant stop on mouse drag release (kineticScroll.mouse = false; touch inertia kept)
 * - Native TradingView wheel zoom & trackpad pan
 * - Native price & time axis drag scaling + double-click reset
 */
export const TRADINGVIEW_CHART_INTERACTION_OPTIONS = {
  kineticScroll: {
    touch: true,
    mouse: false,
  },
  handleScale: {
    mouseWheel: true,
    pinch: true,
    axisPressedMouseMove: {
      time: true,
      price: true,
    },
    axisDoubleClickReset: {
      time: true,
      price: true,
    },
  },
  handleScroll: {
    mouseWheel: true,
    pressedMouseMove: true,
    horzTouchDrag: true,
    vertTouchDrag: true,
  },
} as const;

export interface LogicalRangeLike {
  from: number;
  to: number;
}

export interface TimeframeViewportSnapshot {
  fromTimeframe: string;
  wasAtRightEdge: boolean;
  visibleBarsCount: number;
  centerTime: number | null;
  rightEdgeOffsetBars: number;
}

export function isPointerOverPriceAxis(
  localX: number,
  containerWidth: number,
  priceScaleWidth: number
): boolean {
  const w = Math.max(48, Number.isFinite(priceScaleWidth) && priceScaleWidth > 0 ? priceScaleWidth : 68);
  return localX >= containerWidth - w && localX <= containerWidth;
}

export function findNearestBarIndexByTime(
  bars: ReadonlyArray<{ time: unknown }>,
  targetTime: number
): number {
  if (!bars.length || !Number.isFinite(targetTime)) return 0;
  let lo = 0;
  let hi = bars.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const t = Number(bars[mid].time);
    if (t === targetTime) return mid;
    if (t < targetTime) lo = mid + 1;
    else hi = mid - 1;
  }
  if (lo <= 0) return 0;
  if (lo >= bars.length) return bars.length - 1;
  return Math.abs(Number(bars[lo].time) - targetTime) < Math.abs(Number(bars[hi].time) - targetTime) ? lo : hi;
}

/**
 * Captures the user's current viewport anchor before switching timeframes.
 */
export function captureTimeframeViewportSnapshot(
  bars: ReadonlyArray<{ time: unknown }>,
  visibleRange: LogicalRangeLike | null,
  fromTimeframe: string,
  defaultRightOffset = 12
): TimeframeViewportSnapshot {
  const len = bars.length;
  const rawSpan =
    visibleRange && Number.isFinite(visibleRange.from) && Number.isFinite(visibleRange.to)
      ? visibleRange.to - visibleRange.from
      : 105;
  const visibleBarsCount = Math.max(20, Math.min(300, Number.isFinite(rawSpan) && rawSpan > 2 ? rawSpan : 105));

  if (!visibleRange || len === 0 || !Number.isFinite(visibleRange.from) || !Number.isFinite(visibleRange.to)) {
    return {
      fromTimeframe,
      wasAtRightEdge: true,
      visibleBarsCount,
      centerTime: null,
      rightEdgeOffsetBars: defaultRightOffset,
    };
  }

  const lastIdx = len - 1;
  const wasAtRightEdge = visibleRange.to >= lastIdx - 3 && visibleRange.from <= lastIdx;
  const rightEdgeOffsetBars = wasAtRightEdge
    ? Math.max(0, Math.min(60, visibleRange.to - lastIdx))
    : defaultRightOffset;

  const centerLogical = (visibleRange.from + visibleRange.to) / 2;
  const clampedCenterIdx = Math.max(0, Math.min(lastIdx, Math.round(centerLogical)));
  const centerTime = Number(bars[clampedCenterIdx]?.time);

  return {
    fromTimeframe,
    wasAtRightEdge,
    visibleBarsCount,
    centerTime: Number.isFinite(centerTime) ? centerTime : null,
    rightEdgeOffsetBars,
  };
}

/**
 * Resolves the TradingView / TradersLab matching logical range after switching timeframes:
 * - If anchored at the live edge, keeps the live bar pinned on the right with preserved zoom span.
 * - If scrolled back in history, centers on the exact same historical timestamp.
 */
export function resolveRangeAfterTimeframeChange(
  newBars: ReadonlyArray<{ time: unknown }>,
  snapshot: TimeframeViewportSnapshot | null,
  defaultRightOffset = 12
): LogicalRangeLike | null {
  if (!newBars.length) return null;
  const lastIdx = newBars.length - 1;
  const defaultSpan = Math.min(Math.max(40, newBars.length + defaultRightOffset), 115);

  if (!snapshot || snapshot.wasAtRightEdge || snapshot.centerTime === null) {
    const rOff = snapshot ? snapshot.rightEdgeOffsetBars : defaultRightOffset;
    const rawSpan = snapshot ? snapshot.visibleBarsCount : defaultSpan;
    const span = Math.min(Math.max(24, rawSpan), Math.max(40, newBars.length + rOff));
    const to = lastIdx + rOff;
    const from = to - span;
    return { from, to };
  }

  const targetIdx = findNearestBarIndexByTime(newBars, snapshot.centerTime);
  const span = Math.min(Math.max(24, snapshot.visibleBarsCount), Math.max(40, newBars.length + defaultRightOffset));
  let from = targetIdx - span / 2;
  let to = targetIdx + span / 2;
  if (to > lastIdx + defaultRightOffset) {
    const shift = to - (lastIdx + defaultRightOffset);
    to -= shift;
    from -= shift;
  }
  if (from < -2) {
    const shift = -2 - from;
    from += shift;
    to += shift;
  }
  return { from, to };
}

/**
 * Prevents mouse wheel scrolling over the right price axis strip from unexpectedly
 * zooming the time axis, matching TradersLab's smooth zoom controller.
 */
export function attachPriceAxisWheelGuard(chart: IChartApi, container: HTMLElement): () => void {
  const onWheelCapture = (e: WheelEvent) => {
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const localX = e.clientX - rect.left;
    let priceScaleW = 68;
    try {
      const w = chart.priceScale('right')?.width?.();
      if (typeof w === 'number' && w > 0) priceScaleW = w;
    } catch {
      // default width
    }
    if (isPointerOverPriceAxis(localX, rect.width, priceScaleW)) {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
    }
  };

  container.addEventListener('wheel', onWheelCapture, { capture: true, passive: false });
  return () => {
    container.removeEventListener('wheel', onWheelCapture, { capture: true } as EventListenerOptions);
  };
}

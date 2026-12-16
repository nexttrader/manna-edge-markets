import type { CandlestickData, IChartApi, ISeriesApi, Time, UTCTimestamp } from 'lightweight-charts';
import type { ChartTimeframe } from '../../utils/chartDataCache';

export type DrawingTool =
  | 'cursor'
  | 'trendline'
  | 'hline'
  | 'ray'
  | 'rect'
  | 'fib'
  | 'measure'
  | 'long_pos'
  | 'short_pos'
  | 'text';

export interface DrawingPoint {
  time: number; // Unix seconds
  price: number;
}

export interface ChartDrawing {
  id: string;
  type: Exclude<DrawingTool, 'cursor' | 'measure'>;
  points: DrawingPoint[];
  color: string;
  lineWidth?: number;
  text?: string;
  createdAt: number;
}

export const DRAWING_COLORS = [
  { id: 'blue', hex: '#2962ff', label: 'TradingView Blue' },
  { id: 'gold', hex: '#f59e0b', label: 'Gold' },
  { id: 'emerald', hex: '#089981', label: 'Bullish Green' },
  { id: 'red', hex: '#f23645', label: 'Bearish Red' },
  { id: 'violet', hex: '#a855f7', label: 'Violet' },
  { id: 'slate', hex: '#e2e8f0', label: 'Light Slate' },
] as const;

export const FIB_LEVELS: Array<{ ratio: number; label: string; color: string }> = [
  { ratio: 0, label: '0', color: '#787b86' },
  { ratio: 0.236, label: '0.236', color: '#f23645' },
  { ratio: 0.382, label: '0.382', color: '#f59e0b' },
  { ratio: 0.5, label: '0.5', color: '#089981' },
  { ratio: 0.618, label: '0.618', color: '#2962ff' },
  { ratio: 0.786, label: '0.786', color: '#a855f7' },
  { ratio: 1, label: '1', color: '#787b86' },
];

type RoundRectCtx = CanvasRenderingContext2D & {
  roundRect?: (x: number, y: number, w: number, h: number, r: number) => void;
};

const STORAGE_PREFIX = 'manna_chart_drawings_v1:';
const MAX_STORED_DRAWINGS = 60;

export function createDrawingId(): string {
  return `drw_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function loadDrawingsForSetup(setupId: string): ChartDrawing[] {
  if (!setupId) return [];
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${setupId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (d): d is ChartDrawing =>
        Boolean(d && typeof d.id === 'string' && typeof d.type === 'string' && Array.isArray(d.points))
    );
  } catch {
    return [];
  }
}

export function saveDrawingsForSetup(setupId: string, drawings: ChartDrawing[]): void {
  if (!setupId) return;
  try {
    if (drawings.length === 0) {
      localStorage.removeItem(`${STORAGE_PREFIX}${setupId}`);
      return;
    }
    const trimmed = drawings.slice(-MAX_STORED_DRAWINGS);
    localStorage.setItem(`${STORAGE_PREFIX}${setupId}`, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function getTimeframeSeconds(timeframe: ChartTimeframe): number {
  switch (timeframe) {
    case '1m': return 60;
    case '5m': return 300;
    case '15m': return 900;
    case '1h': return 3600;
    case '4h': return 14400;
    case '1d': return 86400;
  }
}

/**
 * Converts a Unix timestamp (seconds) into a canvas X coordinate even if the timestamp
 * is between bars or scrolled beyond the edges of the loaded candle array.
 */
export function timeToCanvasX(
  chart: IChartApi,
  candles: ReadonlyArray<CandlestickData<Time>>,
  unixSec: number,
  timeframe: ChartTimeframe
): number | null {
  const timeScale = chart.timeScale();
  try {
    const direct = timeScale.timeToCoordinate(unixSec as UTCTimestamp);
    if (direct !== null && Number.isFinite(direct)) {
      return direct;
    }
  } catch {
    // Fall through to logical interpolation
  }

  if (!candles || candles.length === 0) return null;
  const tfSec = getTimeframeSeconds(timeframe);
  const firstTime = candles[0].time as number;
  const lastIdx = candles.length - 1;
  const lastTime = candles[lastIdx].time as number;

  let logicalIndex: number;
  if (lastIdx === 0 || unixSec <= firstTime) {
    logicalIndex = (unixSec - firstTime) / tfSec;
  } else if (unixSec >= lastTime) {
    logicalIndex = lastIdx + (unixSec - lastTime) / tfSec;
  } else {
    // Binary search surrounding candles and interpolate smoothly
    let lo = 0;
    let hi = lastIdx;
    let exactIdx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const t = candles[mid].time as number;
      if (t === unixSec) {
        exactIdx = mid;
        break;
      }
      if (t < unixSec) lo = mid + 1;
      else hi = mid - 1;
    }
    if (exactIdx !== -1) {
      logicalIndex = exactIdx;
    } else {
      const rightIdx = Math.min(lastIdx, Math.max(1, lo));
      const leftIdx = rightIdx - 1;
      const tL = candles[leftIdx].time as number;
      const tR = candles[rightIdx].time as number;
      const frac = tR > tL ? (unixSec - tL) / (tR - tL) : 0;
      logicalIndex = leftIdx + frac;
    }
  }

  try {
    const x = timeScale.logicalToCoordinate(logicalIndex as unknown as Parameters<typeof timeScale.logicalToCoordinate>[0]);
    return x !== null && Number.isFinite(x) ? x : null;
  } catch {
    return null;
  }
}

/**
 * Converts a canvas pixel (x, y) into a chart-space (time, price) point.
 * Optionally snaps price to the nearest candle OHLC when magnetMode is enabled.
 */
export function pixelToChartPoint(
  chart: IChartApi,
  series: ISeriesApi<'Candlestick'>,
  candles: ReadonlyArray<CandlestickData<Time>>,
  x: number,
  y: number,
  timeframe: ChartTimeframe,
  magnetMode: boolean
): DrawingPoint | null {
  const rawPrice = series.coordinateToPrice(y);
  if (rawPrice === null || !Number.isFinite(rawPrice)) return null;

  const timeScale = chart.timeScale();
  const tfSec = getTimeframeSeconds(timeframe);

  let unixSec: number | null = null;
  try {
    const t = timeScale.coordinateToTime(x);
    if (typeof t === 'number' && Number.isFinite(t)) {
      unixSec = t;
    }
  } catch {
    // Fallback to logical coordinate
  }

  let matchedCandle: CandlestickData<Time> | null = null;

  if (unixSec === null && candles.length > 0) {
    try {
      const logical = timeScale.coordinateToLogical(x);
      if (logical !== null && Number.isFinite(logical)) {
        const lastIdx = candles.length - 1;
        const firstTime = candles[0].time as number;
        const lastTime = candles[lastIdx].time as number;
        if (logical < 0) {
          unixSec = Math.round(firstTime + logical * tfSec);
        } else if (logical > lastIdx) {
          unixSec = Math.round(lastTime + (logical - lastIdx) * tfSec);
        } else {
          const idx = Math.max(0, Math.min(lastIdx, Math.round(logical)));
          matchedCandle = candles[idx];
          unixSec = candles[idx].time as number;
        }
      }
    } catch {
      // ignore
    }
  }

  if (unixSec === null) {
    if (candles.length === 0) return null;
    unixSec = candles[candles.length - 1].time as number;
  }

  let price = Number(rawPrice);

  if (magnetMode && candles.length > 0) {
    if (!matchedCandle) {
      // Binary search nearest candle
      let lo = 0;
      let hi = candles.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const t = candles[mid].time as number;
        if (t === unixSec) {
          matchedCandle = candles[mid];
          break;
        }
        if (t < unixSec) lo = mid + 1;
        else hi = mid - 1;
      }
      if (!matchedCandle) {
        const idx = Math.max(0, Math.min(candles.length - 1, lo));
        matchedCandle = candles[idx];
      }
    }

    if (matchedCandle) {
      const candidates = [matchedCandle.open, matchedCandle.high, matchedCandle.low, matchedCandle.close];
      let bestPrice = price;
      let bestDistPx = Infinity;
      for (const cPrice of candidates) {
        const cy = series.priceToCoordinate(cPrice);
        if (cy !== null && Number.isFinite(cy)) {
          const d = Math.abs(cy - y);
          if (d < bestDistPx) {
            bestDistPx = d;
            bestPrice = cPrice;
          }
        }
      }
      if (bestDistPx <= 28) {
        price = bestPrice;
      }
    }
  }

  return { time: unixSec, price };
}

/**
 * Helper to create initial points for a Long or Short position tool given an entry point
 * and sensible default SL/TP offsets based on visible candle volatility.
 */
export function buildInitialPositionPoints(
  entryPoint: DrawingPoint,
  candles: ReadonlyArray<CandlestickData<Time>>,
  timeframe: ChartTimeframe,
  isLong: boolean
): DrawingPoint[] {
  // Estimate default risk distance from recent 20-bar average range
  const recent = candles.slice(-20);
  let avgRange = entryPoint.price * 0.0025;
  if (recent.length > 0) {
    const sum = recent.reduce((acc, c) => acc + Math.max(0, c.high - c.low), 0);
    const mean = sum / recent.length;
    if (mean > 0) avgRange = mean * 1.6;
  }

  const tfSec = getTimeframeSeconds(timeframe);
  const endTime = entryPoint.time + tfSec * 18;
  const slPrice = isLong ? entryPoint.price - avgRange : entryPoint.price + avgRange;
  const tpPrice = isLong ? entryPoint.price + avgRange * 2 : entryPoint.price - avgRange * 2;

  // points[0] = entry left (time, entryPrice)
  // points[1] = tp right (endTime, tpPrice)
  // points[2] = sl right (endTime, slPrice)
  return [
    { time: entryPoint.time, price: entryPoint.price },
    { time: endTime, price: tpPrice },
    { time: endTime, price: slPrice },
  ];
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(41, 98, 255, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function drawHandle(ctx: RoundRectCtx, x: number, y: number, color: string, isLight: boolean) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 5, 0, Math.PI * 2);
  ctx.fillStyle = isLight ? '#ffffff' : '#131722';
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function drawPriceTag(
  ctx: RoundRectCtx,
  text: string,
  rightEdge: number,
  y: number,
  bgColor: string
) {
  ctx.save();
  ctx.font = '600 10px "JetBrains Mono", monospace';
  const padX = 5;
  const w = ctx.measureText(text).width + padX * 2;
  const h = 16;
  const x = Math.max(4, rightEdge - w - 4);
  const ty = Math.max(4, y - h / 2);

  ctx.fillStyle = bgColor;
  ctx.beginPath();
  if (ctx.roundRect) {
    ctx.roundRect(x, ty, w, h, 3);
  } else {
    ctx.rect(x, ty, w, h);
  }
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + padX, ty + h / 2 + 0.5);
  ctx.restore();
}

export interface RenderDrawingsParams {
  ctx: RoundRectCtx;
  chart: IChartApi;
  series: ISeriesApi<'Candlestick'>;
  candles: ReadonlyArray<CandlestickData<Time>>;
  drawings: ReadonlyArray<ChartDrawing>;
  draftDrawing: ChartDrawing | null;
  selectedId: string | null;
  hoveredId: string | null;
  timeframe: ChartTimeframe;
  decimals: number;
  instrument: string;
  width: number;
  height: number;
  plotRightEdge: number;
  isLight: boolean;
}

export function renderDrawingsOnCanvas({
  ctx,
  chart,
  series,
  candles,
  drawings,
  draftDrawing,
  selectedId,
  hoveredId,
  timeframe,
  decimals,
  instrument,
  width,
  height,
  plotRightEdge,
  isLight,
}: RenderDrawingsParams): void {
  const all = draftDrawing ? [...drawings, draftDrawing] : drawings;
  if (all.length === 0) return;

  const isFx = instrument.includes('/');
  const isJpy = instrument.toUpperCase().includes('JPY');
  const pipSize = isFx ? (isJpy ? 0.01 : 0.0001) : 1;
  const unitLabel = isFx ? 'p' : 'pts';

  const getY = (p: number): number | null => {
    try {
      const y = series.priceToCoordinate(p);
      return y !== null && Number.isFinite(y) ? y : null;
    } catch {
      return null;
    }
  };

  const getX = (t: number): number | null => timeToCanvasX(chart, candles, t, timeframe);

  ctx.save();
  // Clip drawing rendering strictly to the chart plot area so lines never paint over the price axis
  ctx.beginPath();
  ctx.rect(0, 0, plotRightEdge, height);
  ctx.clip();

  for (const d of all) {
    const isDraft = draftDrawing !== null && d.id === draftDrawing.id;
    const isSelected = !isDraft && d.id === selectedId;
    const isHovered = !isDraft && d.id === hoveredId;
    const color = d.color || '#2962ff';
    const lw = d.lineWidth || (isSelected ? 2 : 1.75);

    if (d.type === 'hline' && d.points.length >= 1) {
      const y = getY(d.points[0].price);
      if (y === null || y < -20 || y > height + 20) continue;

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.setLineDash(isDraft ? [5, 4] : []);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotRightEdge, y);
      ctx.stroke();
      ctx.restore();

      drawPriceTag(ctx, d.points[0].price.toFixed(decimals), plotRightEdge, y, color);

      if (isSelected || isHovered) {
        const anchorX = getX(d.points[0].time);
        const hx = anchorX !== null && anchorX > 20 && anchorX < plotRightEdge - 20 ? anchorX : plotRightEdge * 0.5;
        drawHandle(ctx, hx, y, color, isLight);
      }
    } else if (d.type === 'ray' && d.points.length >= 1) {
      const x1 = getX(d.points[0].time);
      const y = getY(d.points[0].price);
      if (x1 === null || y === null || y < -20 || y > height + 20) continue;

      const startX = Math.max(-20, x1);
      if (startX > plotRightEdge) continue;

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.setLineDash(isDraft ? [5, 4] : []);
      ctx.beginPath();
      ctx.moveTo(startX, y);
      ctx.lineTo(plotRightEdge, y);
      ctx.stroke();
      ctx.restore();

      drawPriceTag(ctx, d.points[0].price.toFixed(decimals), plotRightEdge, y, color);

      if (isSelected || isHovered || isDraft) {
        drawHandle(ctx, x1, y, color, isLight);
      }
    } else if (d.type === 'trendline' && d.points.length >= 2) {
      const x1 = getX(d.points[0].time);
      const y1 = getY(d.points[0].price);
      const x2 = getX(d.points[1].time);
      const y2 = getY(d.points[1].price);
      if (x1 === null || y1 === null || x2 === null || y2 === null) continue;

      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lw;
      ctx.lineCap = 'round';
      ctx.setLineDash(isDraft ? [5, 4] : []);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();

      if (isSelected || isHovered || isDraft) {
        drawHandle(ctx, x1, y1, color, isLight);
        drawHandle(ctx, x2, y2, color, isLight);
      }
    } else if (d.type === 'rect' && d.points.length >= 2) {
      const x1 = getX(d.points[0].time);
      const y1 = getY(d.points[0].price);
      const x2 = getX(d.points[1].time);
      const y2 = getY(d.points[1].price);
      if (x1 === null || y1 === null || x2 === null || y2 === null) continue;

      const left = Math.min(x1, x2);
      const top = Math.min(y1, y2);
      const rectW = Math.max(2, Math.abs(x2 - x1));
      const rectH = Math.max(2, Math.abs(y2 - y1));

      ctx.save();
      ctx.fillStyle = hexToRgba(color, isLight ? 0.14 : 0.16);
      ctx.strokeStyle = color;
      ctx.lineWidth = isSelected ? 1.75 : 1.25;
      ctx.setLineDash(isDraft ? [4, 3] : []);
      ctx.fillRect(left, top, rectW, rectH);
      ctx.strokeRect(left, top, rectW, rectH);
      ctx.restore();

      if (isSelected || isHovered || isDraft) {
        drawHandle(ctx, x1, y1, color, isLight);
        drawHandle(ctx, x2, y2, color, isLight);
      }
    } else if (d.type === 'fib' && d.points.length >= 2) {
      const x1 = getX(d.points[0].time);
      const y1 = getY(d.points[0].price);
      const x2 = getX(d.points[1].time);
      const y2 = getY(d.points[1].price);
      if (x1 === null || y1 === null || x2 === null || y2 === null) continue;

      const p1 = d.points[0].price;
      const p2 = d.points[1].price;
      const left = Math.min(x1, x2);
      const right = Math.max(x1, x2);
      const spanW = Math.max(40, right - left);
      const xEnd = left + spanW;

      // Diagonal anchor guide
      ctx.save();
      ctx.strokeStyle = isLight ? 'rgba(67, 70, 81, 0.45)' : 'rgba(178, 181, 190, 0.45)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.restore();

      const levelYs: Array<{ y: number; price: number; label: string; color: string }> = [];
      for (const lv of FIB_LEVELS) {
        // TradingView convention: 0 at end point (p2), 1 at start point (p1)
        const price = p2 + (p1 - p2) * lv.ratio;
        const y = getY(price);
        if (y !== null) {
          levelYs.push({ y, price, label: lv.label, color: lv.color });
        }
      }

      // Soft translucent bands between consecutive fib levels
      for (let i = 0; i < levelYs.length - 1; i++) {
        const a = levelYs[i];
        const b = levelYs[i + 1];
        ctx.save();
        ctx.fillStyle = hexToRgba(b.color, isLight ? 0.06 : 0.08);
        ctx.fillRect(left, Math.min(a.y, b.y), spanW, Math.abs(b.y - a.y));
        ctx.restore();
      }

      // Crisp level lines + left-aligned price labels
      ctx.save();
      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.textBaseline = 'bottom';
      for (const lv of levelYs) {
        ctx.strokeStyle = lv.color;
        ctx.lineWidth = lv.label === '0.618' || lv.label === '0.5' ? 1.5 : 1;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(left, lv.y);
        ctx.lineTo(xEnd, lv.y);
        ctx.stroke();

        ctx.fillStyle = lv.color;
        ctx.fillText(`${lv.label} (${lv.price.toFixed(decimals)})`, left + 4, lv.y - 2);
      }
      ctx.restore();

      if (isSelected || isHovered || isDraft) {
        drawHandle(ctx, x1, y1, color, isLight);
        drawHandle(ctx, x2, y2, color, isLight);
      }
    } else if ((d.type === 'long_pos' || d.type === 'short_pos') && d.points.length >= 3) {
      const entryPt = d.points[0];
      const tpPt = d.points[1];
      const slPt = d.points[2];

      const x1 = getX(entryPt.time);
      const x2 = getX(tpPt.time);
      const yEntry = getY(entryPt.price);
      const yTp = getY(tpPt.price);
      const ySl = getY(slPt.price);
      if (x1 === null || x2 === null || yEntry === null || yTp === null || ySl === null) continue;

      const left = Math.min(x1, x2);
      const boxW = Math.max(44, Math.abs(x2 - x1));
      const right = left + boxW;

      // Profit zone (green)
      const tpTop = Math.min(yEntry, yTp);
      const tpH = Math.max(2, Math.abs(yTp - yEntry));
      ctx.save();
      ctx.fillStyle = isLight ? 'rgba(8, 153, 129, 0.16)' : 'rgba(8, 153, 129, 0.2)';
      ctx.strokeStyle = '#089981';
      ctx.lineWidth = 1;
      ctx.fillRect(left, tpTop, boxW, tpH);
      ctx.strokeRect(left, tpTop, boxW, tpH);

      // Risk zone (red)
      const slTop = Math.min(yEntry, ySl);
      const slH = Math.max(2, Math.abs(ySl - yEntry));
      ctx.fillStyle = isLight ? 'rgba(242, 54, 69, 0.15)' : 'rgba(242, 54, 69, 0.2)';
      ctx.strokeStyle = '#f23645';
      ctx.fillRect(left, slTop, boxW, slH);
      ctx.strokeRect(left, slTop, boxW, slH);

      // Entry center divider
      ctx.strokeStyle = isLight ? '#131722' : '#d1d4dc';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(left, yEntry);
      ctx.lineTo(right, yEntry);
      ctx.stroke();

      // R:R calculation + compact TradingView pill badges
      const risk = Math.abs(entryPt.price - slPt.price);
      const reward = Math.abs(tpPt.price - entryPt.price);
      const rr = risk > 0 ? reward / risk : 0;
      const riskUnits = (risk / pipSize).toFixed(isFx ? 1 : decimals);
      const rewardUnits = (reward / pipSize).toFixed(isFx ? 1 : decimals);

      const rrLabel = `${d.type === 'long_pos' ? 'LONG' : 'SHORT'} · R:R ${rr.toFixed(2)}`;
      const tpLabel = `TP ${tpPt.price.toFixed(decimals)} (+${rewardUnits}${unitLabel})`;
      const slLabel = `SL ${slPt.price.toFixed(decimals)} (-${riskUnits}${unitLabel})`;

      ctx.font = '700 10px "JetBrains Mono", monospace';
      const pillW = Math.max(ctx.measureText(rrLabel).width + 14, 96);
      const pillX = Math.max(4, Math.min(plotRightEdge - pillW - 4, left + (boxW - pillW) / 2));
      const pillY = yEntry - 9;

      ctx.fillStyle = isLight ? 'rgba(19, 23, 34, 0.92)' : 'rgba(15, 23, 42, 0.94)';
      ctx.strokeStyle = isSelected ? '#2962ff' : 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(pillX, pillY, pillW, 18, 4);
      else ctx.rect(pillX, pillY, pillW, 18);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(rrLabel, pillX + pillW / 2, pillY + 9.5);

      ctx.font = '600 9.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillStyle = isLight ? '#047857' : '#34d399';
      ctx.fillText(tpLabel, left + 5, yTp < yEntry ? yTp + 10 : yTp - 10);
      ctx.fillStyle = isLight ? '#b91c1c' : '#fca5a5';
      ctx.fillText(slLabel, left + 5, ySl > yEntry ? ySl - 10 : ySl + 10);
      ctx.restore();

      if (isSelected || isHovered || isDraft) {
        drawHandle(ctx, left, yEntry, '#2962ff', isLight);
        drawHandle(ctx, right, yTp, '#089981', isLight);
        drawHandle(ctx, right, ySl, '#f23645', isLight);
      }
    } else if (d.type === 'text' && d.points.length >= 1) {
      const x = getX(d.points[0].time);
      const y = getY(d.points[0].price);
      if (x === null || y === null) continue;
      const text = (d.text || 'Note').trim();
      if (!text) continue;

      ctx.save();
      ctx.font = '600 11px "JetBrains Mono", monospace';
      const padX = 8;
      const textW = ctx.measureText(text).width;
      const boxW = textW + padX * 2;
      const boxH = 22;
      const bx = Math.max(4, Math.min(plotRightEdge - boxW - 4, x));
      const by = Math.max(4, Math.min(height - boxH - 4, y - boxH / 2));

      ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.96)' : 'rgba(19, 23, 34, 0.94)';
      ctx.strokeStyle = isSelected ? '#2962ff' : color;
      ctx.lineWidth = isSelected ? 1.75 : 1.25;
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, by, boxW, boxH, 4);
      else ctx.rect(bx, by, boxW, boxH);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isLight ? '#131722' : '#f1f5f9';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, bx + padX, by + boxH / 2 + 0.5);
      ctx.restore();

      if (isSelected || isHovered) {
        drawHandle(ctx, bx, by + boxH / 2, color, isLight);
      }
    }
  }

  ctx.restore();
  void width;
}

/* ── Hit-Testing for Selecting & Dragging Drawings ────────────────────────── */

export interface DrawingHitResult {
  drawingId: string;
  handleIndex: number | null; // null = body drag (move entire drawing); number = drag specific anchor
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function hitTestDrawings(
  px: number,
  py: number,
  chart: IChartApi,
  series: ISeriesApi<'Candlestick'>,
  candles: ReadonlyArray<CandlestickData<Time>>,
  drawings: ReadonlyArray<ChartDrawing>,
  timeframe: ChartTimeframe,
  plotRightEdge: number
): DrawingHitResult | null {
  const getY = (p: number): number | null => {
    try {
      const y = series.priceToCoordinate(p);
      return y !== null && Number.isFinite(y) ? y : null;
    } catch {
      return null;
    }
  };
  const getX = (t: number): number | null => timeToCanvasX(chart, candles, t, timeframe);

  const HANDLE_RADIUS = 10;
  const LINE_TOL = 8;

  // Iterate topmost (most recently added) first
  for (let i = drawings.length - 1; i >= 0; i--) {
    const d = drawings[i];

    if (d.type === 'hline' && d.points.length >= 1) {
      const y = getY(d.points[0].price);
      if (y !== null && Math.abs(py - y) <= LINE_TOL && px <= plotRightEdge) {
        return { drawingId: d.id, handleIndex: 0 };
      }
    } else if (d.type === 'ray' && d.points.length >= 1) {
      const x1 = getX(d.points[0].time);
      const y = getY(d.points[0].price);
      if (x1 !== null && y !== null) {
        if (Math.hypot(px - x1, py - y) <= HANDLE_RADIUS) {
          return { drawingId: d.id, handleIndex: 0 };
        }
        if (px >= x1 - 4 && px <= plotRightEdge && Math.abs(py - y) <= LINE_TOL) {
          return { drawingId: d.id, handleIndex: null };
        }
      }
    } else if (d.type === 'trendline' && d.points.length >= 2) {
      const x1 = getX(d.points[0].time);
      const y1 = getY(d.points[0].price);
      const x2 = getX(d.points[1].time);
      const y2 = getY(d.points[1].price);
      if (x1 !== null && y1 !== null && x2 !== null && y2 !== null) {
        if (Math.hypot(px - x1, py - y1) <= HANDLE_RADIUS) return { drawingId: d.id, handleIndex: 0 };
        if (Math.hypot(px - x2, py - y2) <= HANDLE_RADIUS) return { drawingId: d.id, handleIndex: 1 };
        if (distToSegment(px, py, x1, y1, x2, y2) <= LINE_TOL) {
          return { drawingId: d.id, handleIndex: null };
        }
      }
    } else if ((d.type === 'rect' || d.type === 'fib') && d.points.length >= 2) {
      const x1 = getX(d.points[0].time);
      const y1 = getY(d.points[0].price);
      const x2 = getX(d.points[1].time);
      const y2 = getY(d.points[1].price);
      if (x1 !== null && y1 !== null && x2 !== null && y2 !== null) {
        if (Math.hypot(px - x1, py - y1) <= HANDLE_RADIUS) return { drawingId: d.id, handleIndex: 0 };
        if (Math.hypot(px - x2, py - y2) <= HANDLE_RADIUS) return { drawingId: d.id, handleIndex: 1 };
        const left = Math.min(x1, x2);
        const right = Math.max(x1, x2);
        const top = Math.min(y1, y2);
        const bottom = Math.max(y1, y2);
        if (px >= left - 4 && px <= right + 4 && py >= top - 4 && py <= bottom + 4) {
          return { drawingId: d.id, handleIndex: null };
        }
      }
    } else if ((d.type === 'long_pos' || d.type === 'short_pos') && d.points.length >= 3) {
      const x1 = getX(d.points[0].time);
      const x2 = getX(d.points[1].time);
      const yEntry = getY(d.points[0].price);
      const yTp = getY(d.points[1].price);
      const ySl = getY(d.points[2].price);
      if (x1 !== null && x2 !== null && yEntry !== null && yTp !== null && ySl !== null) {
        const left = Math.min(x1, x2);
        const right = Math.max(left + 44, Math.max(x1, x2));
        if (Math.hypot(px - left, py - yEntry) <= HANDLE_RADIUS + 2) return { drawingId: d.id, handleIndex: 0 };
        if (Math.hypot(px - right, py - yTp) <= HANDLE_RADIUS + 2) return { drawingId: d.id, handleIndex: 1 };
        if (Math.hypot(px - right, py - ySl) <= HANDLE_RADIUS + 2) return { drawingId: d.id, handleIndex: 2 };
        const top = Math.min(yEntry, yTp, ySl);
        const bottom = Math.max(yEntry, yTp, ySl);
        if (px >= left && px <= right && py >= top && py <= bottom) {
          return { drawingId: d.id, handleIndex: null };
        }
      }
    } else if (d.type === 'text' && d.points.length >= 1) {
      const x = getX(d.points[0].time);
      const y = getY(d.points[0].price);
      if (x !== null && y !== null) {
        const approxW = Math.max(48, (d.text?.length || 4) * 7.5 + 16);
        if (px >= x - 6 && px <= x + approxW && py >= y - 14 && py <= y + 14) {
          return { drawingId: d.id, handleIndex: 0 };
        }
      }
    }
  }

  return null;
}

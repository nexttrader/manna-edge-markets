import type {
  CandlestickData,
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';
import type { ChartTimeframe, QuoteSnapshot } from '../../utils/chartDataCache';
import {
  renderDrawingsOnCanvas,
  timeToCanvasX,
  type ChartDrawing,
} from './chartDrawings';
import {
  formatDurationShort,
  formatPrice,
  formatTzTime,
  getDirectionalBidAsk,
  getTimezoneBadge,
  type SndMetadata,
} from './chartHelpers';

type RoundRectCanvasCtx = CanvasRenderingContext2D & {
  roundRect?: (x: number, y: number, w: number, h: number, r: number) => void;
};

export interface OverlayMeasurePoint {
  time: number;
  price: number;
  barIndex: number;
}

export interface OverlayMeasureRange {
  start: OverlayMeasurePoint;
  end: OverlayMeasurePoint;
  locked: boolean;
}

export interface OverlayLiveSignalDraft {
  bias: 'long' | 'short';
  entry: number;
  stop: number;
  tp1: number;
  tp2?: number;
}

export type OverlayDraftLineKey = 'entry' | 'stop' | 'tp1' | 'tp2';

export interface ChartOverlayRenderState {
  // Chart & market data
  candles: ReadonlyArray<CandlestickData<Time>>;
  instrument: string;
  timeframe: ChartTimeframe;
  decimals: number;
  theme: 'dark' | 'light';
  selectedTz: string;
  showBidAsk: boolean;
  serverQuote: QuoteSnapshot | null;

  // Setup & SnD zone data
  isMannaSnd: boolean;
  isLong: boolean;
  isPending: boolean;
  isResolved: boolean;
  entryLow: number;
  entryHigh: number;
  entryMid: number;
  execPrice: number;
  exitPriceVal: number;
  entryTfLabel: string;
  contextTfLabel: string;
  metadata: SndMetadata;
  setupCreatedAt?: string;
  setupOutcomeType?: string;
  setupInvalidationReason?: string;
  actualEntryTimestamp: string | null;
  signalCreatedTimestamp: string | null;
  resolvedTimestamp?: string | null;
  activeDemandProx: number;
  activeDemandDist: number;
  activeDemandTime?: string;
  activeSupplyProx: number;
  activeSupplyDist: number;
  activeSupplyTime?: string;

  // Interactive drawings & tools
  drawings: ReadonlyArray<ChartDrawing>;
  draftDrawing: ChartDrawing | null;
  selectedDrawingId: string | null;
  hoveredDrawingId: string | null;
  measureRange: OverlayMeasureRange | null;

  // Admin live signal draft lines
  liveSignalDraft: OverlayLiveSignalDraft | null;
  activeDraftLineDrag: OverlayDraftLineKey | null;
  hoveredDraftLine: OverlayDraftLineKey | null;
}

interface ComputedZoneBox {
  startX: number;
  endX: number;
  topY: number;
  boxHeight: number;
  fillStyle: string;
  strokeStyle: string;
  lineDash: number[];
  pillText: string;
  pillX: number;
  pillY: number;
  pillFg: string;
  pillBorder: string;
}

function getSafeY(series: ISeriesApi<'Candlestick', Time>, price: number): number | null {
  if (!price || price <= 0) return null;
  try {
    const y = series.priceToCoordinate(price);
    return y !== null && Number.isFinite(y) ? y : null;
  } catch {
    return null;
  }
}

function getTimeX(
  chart: IChartApi,
  candles: ReadonlyArray<CandlestickData<Time>>,
  unixSec: number,
  timeframe: ChartTimeframe
): number | null {
  return timeToCanvasX(chart, candles, unixSec, timeframe);
}

function getIsoStartX(
  chart: IChartApi,
  candles: ReadonlyArray<CandlestickData<Time>>,
  timeStr: string | undefined,
  timeframe: ChartTimeframe
): number {
  if (!timeStr) return 0;
  try {
    const unixTime = Math.floor(new Date(timeStr).getTime() / 1000);
    if (!Number.isFinite(unixTime)) return 0;
    const x = getTimeX(chart, candles, unixTime, timeframe);
    return x !== null ? x : 0;
  } catch {
    return 0;
  }
}

function computeZoneBoxes(
  chart: IChartApi,
  series: ISeriesApi<'Candlestick', Time>,
  state: ChartOverlayRenderState,
  plotWidth: number,
  plotHeight: number
): ComputedZoneBox[] {
  const boxes: ComputedZoneBox[] = [];
  const isLight = state.theme === 'light';
  const { candles, timeframe, decimals, metadata } = state;

  // 1. Manna SnD HTF Demand & Supply Zones
  if (state.isMannaSnd) {
    if (state.activeDemandProx > 0 && state.activeDemandDist > 0) {
      const rawY1 = getSafeY(series, state.activeDemandProx);
      const rawY2 = getSafeY(series, state.activeDemandDist);
      if (rawY1 !== null || rawY2 !== null) {
        const y1 = rawY1 !== null ? rawY1 : plotHeight - 20;
        const y2 = rawY2 !== null ? rawY2 : plotHeight - 5;
        const topY = Math.max(0, Math.min(plotHeight - 25, Math.min(y1, y2)));
        const bottomY = Math.max(0, Math.min(plotHeight - 2, Math.max(y1, y2)));
        const boxHeight = Math.max(12, Math.abs(bottomY - topY));
        const startX = getIsoStartX(chart, candles, state.activeDemandTime, timeframe);

        let endX = plotWidth;
        if (state.isResolved && state.resolvedTimestamp) {
          const resolvedX = getTimeX(chart, candles, Math.floor(new Date(state.resolvedTimestamp).getTime() / 1000), timeframe);
          if (resolvedX !== null && resolvedX > startX) endX = Math.min(plotWidth, resolvedX);
        } else {
          const baseUnix = state.activeDemandTime ? Math.floor(new Date(state.activeDemandTime).getTime() / 1000) : 0;
          const minDemand = Math.min(state.activeDemandProx, state.activeDemandDist);
          for (const c of candles) {
            if ((c.time as number) > baseUnix && c.low < minDemand) {
              const bX = getTimeX(chart, candles, c.time as number, timeframe);
              if (bX !== null && bX > startX) {
                endX = Math.min(plotWidth, bX);
                break;
              }
            }
          }
        }

        const dMin = formatPrice(Math.min(state.activeDemandProx, state.activeDemandDist), decimals);
        const dMax = formatPrice(Math.max(state.activeDemandProx, state.activeDemandDist), decimals);
        const form = metadata.htf_demand_formation ? ` · ${metadata.htf_demand_formation}` : '';

        boxes.push({
          startX,
          endX,
          topY,
          boxHeight,
          fillStyle: isLight ? 'rgba(5, 150, 105, 0.08)' : 'rgba(16, 185, 129, 0.09)',
          strokeStyle: isLight ? 'rgba(5, 150, 105, 0.42)' : 'rgba(16, 185, 129, 0.4)',
          lineDash: [4, 3],
          pillText: `${state.contextTfLabel} DEMAND${form} ${dMin}–${dMax}`,
          pillX: startX + 8,
          pillY: topY + 4,
          pillFg: isLight ? '#047857' : '#34d399',
          pillBorder: isLight ? 'rgba(5, 150, 105, 0.35)' : 'rgba(16, 185, 129, 0.4)',
        });
      }
    }

    if (state.activeSupplyProx > 0 && state.activeSupplyDist > 0) {
      const rawY1 = getSafeY(series, state.activeSupplyProx);
      const rawY2 = getSafeY(series, state.activeSupplyDist);
      if (rawY1 !== null || rawY2 !== null) {
        const y1 = rawY1 !== null ? rawY1 : 5;
        const y2 = rawY2 !== null ? rawY2 : 20;
        const topY = Math.max(0, Math.min(plotHeight - 25, Math.min(y1, y2)));
        const bottomY = Math.max(0, Math.min(plotHeight - 2, Math.max(y1, y2)));
        const boxHeight = Math.max(12, Math.abs(bottomY - topY));
        const startX = getIsoStartX(chart, candles, state.activeSupplyTime, timeframe);

        let endX = plotWidth;
        if (state.isResolved && state.resolvedTimestamp) {
          const resolvedX = getTimeX(chart, candles, Math.floor(new Date(state.resolvedTimestamp).getTime() / 1000), timeframe);
          if (resolvedX !== null && resolvedX > startX) endX = Math.min(plotWidth, resolvedX);
        } else {
          const baseUnix = state.activeSupplyTime ? Math.floor(new Date(state.activeSupplyTime).getTime() / 1000) : 0;
          const maxSupply = Math.max(state.activeSupplyProx, state.activeSupplyDist);
          for (const c of candles) {
            if ((c.time as number) > baseUnix && c.high > maxSupply) {
              const bX = getTimeX(chart, candles, c.time as number, timeframe);
              if (bX !== null && bX > startX) {
                endX = Math.min(plotWidth, bX);
                break;
              }
            }
          }
        }

        const sMin = formatPrice(Math.min(state.activeSupplyProx, state.activeSupplyDist), decimals);
        const sMax = formatPrice(Math.max(state.activeSupplyProx, state.activeSupplyDist), decimals);
        const form = metadata.htf_supply_formation ? ` · ${metadata.htf_supply_formation}` : '';

        boxes.push({
          startX,
          endX,
          topY,
          boxHeight,
          fillStyle: isLight ? 'rgba(220, 38, 38, 0.07)' : 'rgba(239, 68, 68, 0.09)',
          strokeStyle: isLight ? 'rgba(220, 38, 38, 0.4)' : 'rgba(239, 68, 68, 0.4)',
          lineDash: [4, 3],
          pillText: `${state.contextTfLabel} SUPPLY${form} ${sMin}–${sMax}`,
          pillX: startX + 8,
          pillY: topY + 4,
          pillFg: isLight ? '#b91c1c' : '#f87171',
          pillBorder: isLight ? 'rgba(220, 38, 38, 0.35)' : 'rgba(239, 68, 68, 0.4)',
        });
      }
    }
  }

  // 2. Entry Zone Box
  if (state.entryLow > 0 && state.entryHigh > 0) {
    const y1 = getSafeY(series, state.entryHigh);
    const y2 = getSafeY(series, state.entryLow);
    if (y1 !== null && y2 !== null) {
      const topY = Math.min(y1, y2);
      const boxHeight = Math.max(4, Math.abs(y2 - y1));
      const zoneBaseTime = metadata.entry_zone_base_time || state.setupCreatedAt;
      const startX = getIsoStartX(chart, candles, zoneBaseTime, timeframe);

      let endX = plotWidth;
      if (state.isResolved && state.resolvedTimestamp) {
        const resolvedX = getTimeX(chart, candles, Math.floor(new Date(state.resolvedTimestamp).getTime() / 1000), timeframe);
        if (resolvedX !== null && resolvedX > startX) endX = Math.min(plotWidth, resolvedX);
      } else {
        const zoneBaseUnix = zoneBaseTime ? Math.floor(new Date(zoneBaseTime).getTime() / 1000) : 0;
        for (const c of candles) {
          const cUnix = c.time as number;
          if (cUnix > zoneBaseUnix) {
            const isBreached = state.isLong ? c.low < state.entryLow : c.high > state.entryHigh;
            if (isBreached) {
              const breachX = getTimeX(chart, candles, cUnix, timeframe);
              if (breachX !== null && breachX > startX) {
                endX = Math.min(plotWidth, breachX);
                break;
              }
            }
          }
        }
      }

      boxes.push({
        startX,
        endX,
        topY,
        boxHeight,
        fillStyle: state.isLong
          ? (isLight ? 'rgba(217, 119, 6, 0.09)' : 'rgba(245, 158, 11, 0.1)')
          : (isLight ? 'rgba(220, 38, 38, 0.08)' : 'rgba(239, 68, 68, 0.1)'),
        strokeStyle: state.isLong
          ? (isLight ? 'rgba(180, 83, 9, 0.45)' : 'rgba(245, 158, 11, 0.45)')
          : (isLight ? 'rgba(185, 28, 28, 0.45)' : 'rgba(239, 68, 68, 0.45)'),
        lineDash: [2, 2],
        pillText: `${state.entryTfLabel} ZONE ${formatPrice(state.entryLow, decimals)}–${formatPrice(state.entryHigh, decimals)}`,
        pillX: startX + 8,
        pillY: topY - 20 > 8 ? topY - 20 : topY + 4,
        pillFg: state.isLong ? (isLight ? '#92400e' : '#fbbf24') : (isLight ? '#991b1b' : '#fca5a5'),
        pillBorder: state.isLong
          ? (isLight ? 'rgba(180, 83, 9, 0.35)' : 'rgba(245, 158, 11, 0.4)')
          : (isLight ? 'rgba(185, 28, 28, 0.35)' : 'rgba(239, 68, 68, 0.4)'),
      });
    }
  }

  return boxes;
}

function drawZonePill(
  ctx: RoundRectCanvasCtx,
  text: string,
  x: number,
  y: number,
  fg: string,
  border: string,
  plotWidth: number,
  plotHeight: number,
  isLight: boolean
): void {
  ctx.save();
  ctx.font = '600 10px "JetBrains Mono", monospace';
  const padX = 6;
  const textW = ctx.measureText(text).width;
  const pillW = textW + padX * 2;
  const pillH = 16;
  const clampedX = Math.max(8, Math.min(plotWidth - pillW - 6, x));
  const clampedY = Math.max(6, Math.min(plotHeight - pillH - 6, y));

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
}

/**
 * Background pane renderer (`zOrder: 'bottom'`):
 * Renders SnD zones, Entry Zone rectangles, and Live Signal Builder risk/reward shading
 * BEHIND candlesticks inside Lightweight Charts' exact same canvas paint pass.
 */
class ChartOverlayBackgroundRenderer implements IPrimitivePaneRenderer {
  private readonly _source: ChartOverlayPrimitive;

  constructor(source: ChartOverlayPrimitive) {
    this._source = source;
  }

  draw(target: {
    useMediaCoordinateSpace: (
      callback: (scope: {
        context: CanvasRenderingContext2D;
        mediaSize: { width: number; height: number };
      }) => void
    ) => void;
  }): void {
    if (typeof target?.useMediaCoordinateSpace !== 'function') return;

    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const chart = this._source.getChart();
      const series = this._source.getSeries();
      const state = this._source.getState();
      if (!chart || !series || !state) return;

      const width = mediaSize.width;
      const height = mediaSize.height;
      if (width <= 0 || height <= 0) return;

      const ctx = context as RoundRectCanvasCtx;
      const isLight = state.theme === 'light';

      // Draw zone boxes behind candles
      const zones = this._source.getZoneBoxes(chart, series, state, width, height);
      for (const z of zones) {
        const clampedStart = Math.max(-2, z.startX);
        const drawW = Math.max(10, z.endX - clampedStart);
        if (clampedStart > width || clampedStart + drawW < 0) continue;

        ctx.save();
        ctx.fillStyle = z.fillStyle;
        ctx.strokeStyle = z.strokeStyle;
        ctx.lineWidth = 1;
        ctx.setLineDash(z.lineDash);
        ctx.fillRect(clampedStart, z.topY, drawW, z.boxHeight);
        ctx.strokeRect(clampedStart, z.topY, drawW, z.boxHeight);
        ctx.restore();
      }

      // Draw Admin Live Signal Builder Risk & Reward shading behind candles
      const draft = state.liveSignalDraft;
      if (draft && draft.entry > 0 && draft.stop > 0 && draft.tp1 > 0) {
        const yEntry = getSafeY(series, draft.entry);
        const yStop = getSafeY(series, draft.stop);
        const yTp1 = getSafeY(series, draft.tp1);
        const yTp2 = draft.tp2 && draft.tp2 > 0 ? getSafeY(series, draft.tp2) : null;

        if (yEntry !== null && yStop !== null) {
          ctx.save();
          ctx.fillStyle = isLight ? 'rgba(242, 54, 69, 0.08)' : 'rgba(242, 54, 69, 0.11)';
          ctx.fillRect(0, Math.min(yEntry, yStop), width, Math.abs(yStop - yEntry));
          ctx.restore();
        }
        const rewardFarY = yTp2 !== null ? yTp2 : yTp1;
        if (yEntry !== null && rewardFarY !== null) {
          ctx.save();
          ctx.fillStyle = isLight ? 'rgba(8, 153, 129, 0.08)' : 'rgba(8, 153, 129, 0.11)';
          ctx.fillRect(0, Math.min(yEntry, rewardFarY), width, Math.abs(rewardFarY - yEntry));
          ctx.restore();
        }
      }
    });
  }
}

/**
 * Foreground pane renderer (`zOrder: 'normal'`):
 * Renders zone label pills, Entry/Exit markers, ALL user drawings (Long/Short position boxes,
 * trendlines, hlines, rays, rects, fibs, text notes), Measure tool, and Admin Live Signal draft lines
 * synchronously on the SAME main canvas buffer right after candlesticks — ZERO frame lag!
 */
class ChartOverlayForegroundRenderer implements IPrimitivePaneRenderer {
  private readonly _source: ChartOverlayPrimitive;

  constructor(source: ChartOverlayPrimitive) {
    this._source = source;
  }

  draw(target: {
    useMediaCoordinateSpace: (
      callback: (scope: {
        context: CanvasRenderingContext2D;
        mediaSize: { width: number; height: number };
      }) => void
    ) => void;
  }): void {
    if (typeof target?.useMediaCoordinateSpace !== 'function') return;

    target.useMediaCoordinateSpace(({ context, mediaSize }) => {
      const chart = this._source.getChart();
      const series = this._source.getSeries();
      const state = this._source.getState();
      if (!chart || !series || !state) return;

      const width = mediaSize.width;
      const height = mediaSize.height;
      if (width <= 0 || height <= 0) return;

      const ctx = context as RoundRectCanvasCtx;
      const isLight = state.theme === 'light';
      const { candles, timeframe, decimals, selectedTz } = state;

      // 1. Zone Label Pills (above candles so text stays crisp)
      const zones = this._source.getZoneBoxes(chart, series, state, width, height);
      for (const z of zones) {
        if (z.endX < 0 || z.startX > width) continue;
        drawZonePill(ctx, z.pillText, z.pillX, z.pillY, z.pillFg, z.pillBorder, width, height, isLight);
      }

      // 2. Entry / Signal Sent Marker (always show Sent timeline line when entered on a later bar)
      if (state.signalCreatedTimestamp && state.actualEntryTimestamp) {
        try {
          const sentUnix = Math.floor(new Date(state.signalCreatedTimestamp).getTime() / 1000);
          const entryUnixCheck = Math.floor(new Date(state.actualEntryTimestamp).getTime() / 1000);
          if (Number.isFinite(sentUnix) && Number.isFinite(entryUnixCheck) && Math.abs(entryUnixCheck - sentUnix) >= 60) {
            const sentX = getTimeX(chart, candles, sentUnix, timeframe);
            if (sentX !== null && sentX >= 0 && sentX <= width) {
              ctx.save();
              ctx.strokeStyle = isLight ? 'rgba(180, 134, 11, 0.28)' : 'rgba(242, 209, 107, 0.28)';
              ctx.lineWidth = 1;
              ctx.setLineDash([3, 4]);
              ctx.beginPath();
              ctx.moveTo(sentX, 0);
              ctx.lineTo(sentX, height);
              ctx.stroke();
              ctx.restore();
            }
          }
        } catch {
          // Ignore unparseable signal timestamp
        }
      }

      const markerTimestampStr = state.actualEntryTimestamp || state.signalCreatedTimestamp || null;
      const targetEntryTime = markerTimestampStr ? new Date(markerTimestampStr).getTime() : null;
      if (targetEntryTime && Number.isFinite(targetEntryTime)) {
        try {
          const entryUnix = Math.floor(targetEntryTime / 1000);
          const entryX = getTimeX(chart, candles, entryUnix, timeframe);
          const entryPriceVal =
            state.execPrice > 0
              ? state.execPrice
              : (state.entryMid > 0 ? state.entryMid : (state.entryLow + state.entryHigh) / 2);
          const entryY = entryPriceVal > 0 ? getSafeY(series, entryPriceVal) : null;

          if (entryX !== null && entryX >= 0 && entryX <= width) {
            let line1Text: string;
            let line2Text: string | null = null;
            const timeSuffix = formatTzTime(entryUnix, selectedTz, false);
            if (!state.actualEntryTimestamp) {
              const formatted = entryPriceVal > 0 ? formatPrice(entryPriceVal, decimals) : 'Zone';
              line1Text = `SENT · TARGET ${formatted}`;
              line2Text = `${timeSuffix} ${getTimezoneBadge(selectedTz)}`;
            } else if (state.showBidAsk && entryPriceVal > 0) {
              const { bid: entryBid, ask: entryAsk, filledSide } = getDirectionalBidAsk(
                state.instrument,
                entryPriceVal,
                state.isLong,
                true,
                state.serverQuote
              );
              if (filledSide === 'ask') {
                line1Text = `${state.isLong ? '▲' : '▼'} ENTRY · ASK ${entryAsk.toFixed(decimals)}`;
                line2Text = `${timeSuffix} ${getTimezoneBadge(selectedTz)} · BID ${entryBid.toFixed(decimals)}`;
              } else {
                line1Text = `${state.isLong ? '▲' : '▼'} ENTRY · BID ${entryBid.toFixed(decimals)}`;
                line2Text = `${timeSuffix} ${getTimezoneBadge(selectedTz)} · ASK ${entryAsk.toFixed(decimals)}`;
              }
            } else {
              const formatted = entryPriceVal > 0 ? formatPrice(entryPriceVal, decimals) : 'Zone';
              line1Text = `${state.isLong ? '▲ ENTRY' : '▼ ENTRY'} ${formatted}`;
              line2Text = `${timeSuffix} ${getTimezoneBadge(selectedTz)}`;
            }

            ctx.save();
            ctx.strokeStyle = isLight ? 'rgba(3, 105, 161, 0.28)' : 'rgba(56, 189, 248, 0.28)';
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 4]);
            ctx.beginPath();
            ctx.moveTo(entryX, 0);
            ctx.lineTo(entryX, height);
            ctx.stroke();
            ctx.restore();

            const clampedDotY = entryY !== null ? Math.max(8, Math.min(height - 8, entryY)) : null;
            if (clampedDotY !== null) {
              const isInViewY = entryY !== null && entryY >= 0 && entryY <= height;
              ctx.save();
              const accentColor = !state.actualEntryTimestamp
                ? (isLight ? '#b45309' : '#f2d16b')
                : state.isLong
                  ? (isLight ? '#059669' : '#10b981')
                  : (isLight ? '#c2410c' : '#fb923c');

              if (isInViewY) {
                ctx.beginPath();
                ctx.arc(entryX, clampedDotY, 9, 0, Math.PI * 2);
                ctx.fillStyle = !state.actualEntryTimestamp
                  ? (isLight ? 'rgba(180, 83, 9, 0.2)' : 'rgba(242, 209, 107, 0.24)')
                  : state.isLong
                    ? (isLight ? 'rgba(5, 150, 105, 0.22)' : 'rgba(16, 185, 129, 0.26)')
                    : (isLight ? 'rgba(194, 65, 12, 0.22)' : 'rgba(251, 146, 60, 0.26)');
                ctx.fill();

                ctx.beginPath();
                ctx.arc(entryX, clampedDotY, 4.5, 0, Math.PI * 2);
                ctx.fillStyle = accentColor;
                ctx.fill();
                ctx.strokeStyle = '#ffffff';
                ctx.lineWidth = 1.5;
                ctx.stroke();
              }

              ctx.font = '700 10.5px "JetBrains Mono", monospace';
              const padX = 8;
              const line1W = ctx.measureText(line1Text).width;
              ctx.font = '500 9.5px "JetBrains Mono", monospace';
              const line2W = line2Text ? ctx.measureText(line2Text).width : 0;
              const badgeW = Math.max(line1W, line2W) + padX * 2;
              const badgeH = line2Text ? 34 : 21;

              let pillX = entryX + 12;
              if (pillX + badgeW > width - 8) pillX = Math.max(8, entryX - badgeW - 12);
              let pillY = state.isLong ? clampedDotY - badgeH - 10 : clampedDotY + 10;
              if (pillY < 10) pillY = clampedDotY + 10;
              if (pillY + badgeH > height - 8) pillY = Math.max(10, clampedDotY - badgeH - 10);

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

      // 3. Resolved Exit Marker
      if (state.resolvedTimestamp && state.isResolved) {
        try {
          const resUnix = Math.floor(new Date(state.resolvedTimestamp).getTime() / 1000);
          const resX = getTimeX(chart, candles, resUnix, timeframe);
          if (resX !== null && resX > 0 && resX < width) {
            const reason = (state.setupOutcomeType || state.setupInvalidationReason || 'resolved').toUpperCase();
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

            const exitY = state.exitPriceVal > 0 ? getSafeY(series, state.exitPriceVal) : 28;
            const cleanReason = reason.replace('_HIT', '').replace('_PRE_ENTRY', '');
            const exitTimeLabel = `${formatTzTime(resUnix, selectedTz, false)} ${getTimezoneBadge(selectedTz)}`;
            const exitText = state.exitPriceVal > 0
              ? `EXIT ${cleanReason} ${formatPrice(state.exitPriceVal, decimals)} · ${exitTimeLabel}`
              : `${cleanReason} · ${exitTimeLabel}`;
            drawZonePill(
              ctx,
              exitText,
              resX - 90,
              exitY !== null ? exitY - 26 : 16,
              pillFg,
              flagColor,
              width,
              height,
              isLight
            );
          }
        } catch {
          // Ignore unparseable resolved timestamp
        }
      }

      // 4. All TradingView User Drawings (Trendlines, H-Lines, Rays, Rects, Fibs, Long/Short Position Boxes, Notes)
      renderDrawingsOnCanvas({
        ctx,
        chart,
        series,
        candles,
        drawings: state.drawings,
        draftDrawing: state.draftDrawing,
        selectedId: state.selectedDrawingId,
        hoveredId: state.hoveredDrawingId,
        timeframe,
        decimals,
        instrument: state.instrument,
        width,
        height,
        plotRightEdge: width,
        isLight,
      });

      // 5. TradingView Price & Date Range Measure Overlay
      const mRange = state.measureRange;
      if (mRange) {
        const x1 = getTimeX(chart, candles, mRange.start.time, timeframe);
        const x2 = getTimeX(chart, candles, mRange.end.time, timeframe);
        const y1 = getSafeY(series, mRange.start.price);
        const y2 = getSafeY(series, mRange.end.price);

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

          const isFx = state.instrument.includes('/');
          const isJpy = state.instrument.toUpperCase().includes('JPY');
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
          const cardX = Math.max(8, Math.min(width - cardW - 8, midX - cardW / 2));
          const preferTop = isPos ? boxTop - cardH - 8 : boxTop + boxH + 8;
          const cardY = Math.max(8, Math.min(height - cardH - 8, preferTop));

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

      // 6. Admin Interactive Live Signal Draft Lines (Draggable Entry / SL / TP1 / TP2)
      const draft = state.liveSignalDraft;
      if (draft && draft.entry > 0 && draft.stop > 0 && draft.tp1 > 0) {
        const yEntry = getSafeY(series, draft.entry);
        const yStop = getSafeY(series, draft.stop);
        const yTp1 = getSafeY(series, draft.tp1);
        const yTp2 = draft.tp2 && draft.tp2 > 0 ? getSafeY(series, draft.tp2) : null;
        const risk = Math.abs(draft.entry - draft.stop);

        const drawDraftLevel = (
          key: OverlayDraftLineKey,
          y: number | null,
          label: string,
          color: string,
          dashed: boolean
        ) => {
          if (y === null || y < 2 || y > height - 4) return;
          const isActiveLine = state.activeDraftLineDrag === key || state.hoveredDraftLine === key;
          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = isActiveLine ? 2.5 : 1.75;
          if (dashed) ctx.setLineDash([6, 4]);
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(width, y);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.font = '700 11px "JetBrains Mono", ui-monospace, monospace';
          const pillText = `⋮⋮ ${label}`;
          const textW = ctx.measureText(pillText).width;
          const pillW = textW + 16;
          const pillH = 22;
          const pillX = Math.max(8, width - pillW - 10);
          const pillY = Math.max(4, Math.min(height - 6 - pillH, y - pillH / 2));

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
    });
  }
}

class ChartOverlayPaneView implements IPrimitivePaneView {
  private readonly _renderer: IPrimitivePaneRenderer;
  private readonly _zOrder: PrimitivePaneViewZOrder;

  constructor(renderer: IPrimitivePaneRenderer, zOrder: PrimitivePaneViewZOrder) {
    this._renderer = renderer;
    this._zOrder = zOrder;
  }

  zOrder(): PrimitivePaneViewZOrder {
    return this._zOrder;
  }

  renderer(): IPrimitivePaneRenderer {
    return this._renderer;
  }
}

/**
 * Native Lightweight Charts ISeriesPrimitive rendering all chart zones, markers,
 * user drawings (Long/Short position boxes, trendlines, fibs, rects, rays, hlines, notes),
 * measure tool, and draggable signal lines inside the chart's own synchronous paint pass.
 * Eliminates all zoom/pan/price-scale frame lag completely.
 */
export class ChartOverlayPrimitive implements ISeriesPrimitive<Time> {
  private _chart: IChartApi | null = null;
  private _series: ISeriesApi<'Candlestick', Time> | null = null;
  private _requestUpdate: (() => void) | null = null;
  private readonly _getState: () => ChartOverlayRenderState | null;
  private readonly _paneViews: readonly IPrimitivePaneView[];
  private _cachedZones: ComputedZoneBox[] | null = null;
  private _cachedZonesW = -1;
  private _cachedZonesH = -1;

  constructor(getState: () => ChartOverlayRenderState | null) {
    this._getState = getState;
    const bgView = new ChartOverlayPaneView(new ChartOverlayBackgroundRenderer(this), 'bottom');
    const fgView = new ChartOverlayPaneView(new ChartOverlayForegroundRenderer(this), 'normal');
    this._paneViews = [bgView, fgView];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this._chart = param.chart as IChartApi;
    this._series = param.series as ISeriesApi<'Candlestick', Time>;
    this._requestUpdate = param.requestUpdate;
    this._requestUpdate?.();
  }

  detached(): void {
    this._chart = null;
    this._series = null;
    this._requestUpdate = null;
    this._cachedZones = null;
  }

  updateAllViews(): void {
    this._cachedZones = null;
  }

  getZoneBoxes(
    chart: IChartApi,
    series: ISeriesApi<'Candlestick', Time>,
    state: ChartOverlayRenderState,
    width: number,
    height: number
  ): ComputedZoneBox[] {
    if (this._cachedZones && this._cachedZonesW === width && this._cachedZonesH === height) {
      return this._cachedZones;
    }
    this._cachedZones = computeZoneBoxes(chart, series, state, width, height);
    this._cachedZonesW = width;
    this._cachedZonesH = height;
    return this._cachedZones;
  }

  getChart(): IChartApi | null {
    return this._chart;
  }

  getSeries(): ISeriesApi<'Candlestick', Time> | null {
    return this._series;
  }

  getState(): ChartOverlayRenderState | null {
    return this._getState();
  }

  requestUpdate(): void {
    this._cachedZones = null;
    this._requestUpdate?.();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this._paneViews;
  }
}

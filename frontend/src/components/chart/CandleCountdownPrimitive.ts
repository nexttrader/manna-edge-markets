import type {
  ISeriesApi,
  ISeriesPrimitive,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  PrimitivePaneViewZOrder,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';

export interface CandleCountdownState {
  visible: boolean;
  price: number;
  priceText: string;
  countdownText: string;
  showCountdown: boolean;
  backColor: string;
  textColor: string;
}

/**
 * Formats seconds remaining until candle close in TradingView / TradersLab style:
 * - >= 1 day:  Xd HH:MM
 * - >= 1 hour: H:MM:SS
 * - < 1 hour:  MM:SS
 */
export function formatCandleCountdown(remainingSec: number): string {
  const s = Math.max(0, Math.floor(remainingSec));
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const minutes = Math.floor((s % 3600) / 60);
  const seconds = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');

  if (days > 0) {
    return `${days}d ${pad(hours)}:${pad(minutes)}`;
  }
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

class PriceAxisCountdownPaneRenderer implements IPrimitivePaneRenderer {
  private readonly _source: CandleCountdownPrimitive;

  constructor(source: CandleCountdownPrimitive) {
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

    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const state = this._source.state;
      const series = this._source.getSeries();
      if (!state.visible || !series) return;
      if (!Number.isFinite(state.price) || state.price <= 0) return;

      const y = series.priceToCoordinate(state.price);
      if (y === null || !Number.isFinite(y)) return;
      if (y < -30 || y > mediaSize.height + 30) return;

      const showCountdown = state.showCountdown && state.countdownText.length > 0;
      const badgeHeight = showCountdown ? 30 : 18;
      const badgeWidth = mediaSize.width;
      const by = Math.max(1, Math.min(mediaSize.height - badgeHeight - 1, y - badgeHeight / 2));

      ctx.save();
      ctx.fillStyle = state.backColor;

      // TradingView / TradersLab rounded-left pill on the right price axis
      const r = 3;
      ctx.beginPath();
      ctx.moveTo(badgeWidth, by);
      ctx.lineTo(r, by);
      ctx.quadraticCurveTo(0, by, 0, by + r);
      ctx.lineTo(0, by + badgeHeight - r);
      ctx.quadraticCurveTo(0, by + badgeHeight, r, by + badgeHeight);
      ctx.lineTo(badgeWidth, by + badgeHeight);
      ctx.closePath();
      ctx.fill();

      const centerX = badgeWidth / 2;
      ctx.fillStyle = state.textColor;
      ctx.textAlign = 'center';

      if (showCountdown) {
        // Line 1: Live Price
        ctx.font = 'bold 11px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(state.priceText, centerX, by + 12);

        // Line 2: Countdown to Bar Close
        ctx.font = '10px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif';
        ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
        ctx.fillText(state.countdownText, centerX, by + 24.5);
      } else {
        ctx.font = 'bold 11px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillText(state.priceText, centerX, by + badgeHeight / 2);
      }

      ctx.restore();
    });
  }
}

class PriceAxisCountdownPaneView implements IPrimitivePaneView {
  private readonly _renderer: PriceAxisCountdownPaneRenderer;

  constructor(source: CandleCountdownPrimitive) {
    this._renderer = new PriceAxisCountdownPaneRenderer(source);
  }

  zOrder(): PrimitivePaneViewZOrder {
    return 'top';
  }

  renderer(): IPrimitivePaneRenderer {
    return this._renderer;
  }
}

/**
 * TradingView / TradersLab unified 2-row right price-axis badge primitive:
 * renders the live price on line 1 and ticking countdown-to-bar-close on line 2
 * inside one crisp rounded pill via priceAxisPaneViews().
 */
export class CandleCountdownPrimitive implements ISeriesPrimitive<Time> {
  public state: CandleCountdownState = {
    visible: false,
    price: 0,
    priceText: '',
    countdownText: '',
    showCountdown: true,
    backColor: '#089981',
    textColor: '#ffffff',
  };

  private _series: ISeriesApi<'Candlestick', Time> | null = null;
  private _requestUpdate: (() => void) | null = null;
  private readonly _paneView: PriceAxisCountdownPaneView;
  private readonly _paneViews: readonly IPrimitivePaneView[];

  constructor() {
    this._paneView = new PriceAxisCountdownPaneView(this);
    this._paneViews = [this._paneView];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this._series = param.series as ISeriesApi<'Candlestick', Time>;
    this._requestUpdate = param.requestUpdate;
    this._requestUpdate?.();
  }

  detached(): void {
    this._series = null;
    this._requestUpdate = null;
  }

  getSeries(): ISeriesApi<'Candlestick', Time> | null {
    return this._series;
  }

  setState(next: Partial<CandleCountdownState>): void {
    const prev = this.state;
    const changed =
      (next.visible !== undefined && next.visible !== prev.visible) ||
      (next.price !== undefined && next.price !== prev.price) ||
      (next.priceText !== undefined && next.priceText !== prev.priceText) ||
      (next.countdownText !== undefined && next.countdownText !== prev.countdownText) ||
      (next.showCountdown !== undefined && next.showCountdown !== prev.showCountdown) ||
      (next.backColor !== undefined && next.backColor !== prev.backColor) ||
      (next.textColor !== undefined && next.textColor !== prev.textColor);

    if (!changed) return;
    this.state = { ...prev, ...next };
    this._requestUpdate?.();
  }

  priceAxisPaneViews(): readonly IPrimitivePaneView[] {
    return this._paneViews;
  }
}

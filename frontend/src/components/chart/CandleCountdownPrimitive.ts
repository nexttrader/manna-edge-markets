import type {
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  SeriesAttachedParameter,
  Time,
} from 'lightweight-charts';

export interface CandleCountdownState {
  visible: boolean;
  price: number;
  text: string;
  backColor: string;
  textColor: string;
}

/**
 * Formats seconds remaining until candle close in TradingView style:
 * - < 1 hour:  MM:SS (e.g. 04:32)
 * - >= 1 hour: HH:MM:SS (e.g. 03:12:45)
 */
export function formatCandleCountdown(remainingSec: number): string {
  const clamped = Math.max(0, Math.floor(remainingSec));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

class CountdownPriceAxisView implements ISeriesPrimitiveAxisView {
  private _source: CandleCountdownPrimitive;

  constructor(source: CandleCountdownPrimitive) {
    this._source = source;
  }

  coordinate(): number {
    // Return a large negative value so automatic placement of unfixed axis labels
    // does not leave blank gaps, while fixedCoordinate positions our badge directly
    // underneath the native live-price pill.
    return -10000;
  }

  fixedCoordinate(): number | undefined {
    return this._source.getFixedY();
  }

  text(): string {
    return this._source.state.text;
  }

  textColor(): string {
    return this._source.state.textColor;
  }

  backColor(): string {
    return this._source.state.backColor;
  }

  visible(): boolean {
    return this._source.state.visible && this._source.getFixedY() !== undefined;
  }

  tickVisible(): boolean {
    return false;
  }
}

/**
 * Native Lightweight Charts v5 Series Primitive that docks the TradingView-style
 * "Time to Candle Close" countdown badge directly underneath the live price tag
 * on the right price axis.
 */
export class CandleCountdownPrimitive implements ISeriesPrimitive<Time> {
  public state: CandleCountdownState = {
    visible: false,
    price: 0,
    text: '',
    backColor: '#089981',
    textColor: '#ffffff',
  };

  private _series: ISeriesApi<'Candlestick', Time> | null = null;
  private _requestUpdate: (() => void) | null = null;
  private _axisView: CountdownPriceAxisView;
  private _axisViews: readonly ISeriesPrimitiveAxisView[];
  private _cachedY: number | undefined = undefined;

  constructor() {
    this._axisView = new CountdownPriceAxisView(this);
    this._axisViews = [this._axisView];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this._series = param.series as ISeriesApi<'Candlestick', Time>;
    this._requestUpdate = param.requestUpdate;
    this.updateAllViews();
  }

  detached(): void {
    this._series = null;
    this._requestUpdate = null;
    this._cachedY = undefined;
  }

  setState(next: Partial<CandleCountdownState>): void {
    const prev = this.state;
    const changed =
      (next.visible !== undefined && next.visible !== prev.visible) ||
      (next.price !== undefined && next.price !== prev.price) ||
      (next.text !== undefined && next.text !== prev.text) ||
      (next.backColor !== undefined && next.backColor !== prev.backColor) ||
      (next.textColor !== undefined && next.textColor !== prev.textColor);

    if (!changed) return;

    this.state = { ...prev, ...next };
    this.updateAllViews();
    this._requestUpdate?.();
  }

  updateAllViews(): void {
    if (!this._series || !this.state.visible || !Number.isFinite(this.state.price) || this.state.price <= 0) {
      this._cachedY = undefined;
      return;
    }
    const y = this._series.priceToCoordinate(this.state.price);
    if (y === null || !Number.isFinite(y)) {
      this._cachedY = undefined;
      return;
    }
    // Dock directly underneath the native last-price badge (which is ~19px tall)
    this._cachedY = y + 19;
  }

  getFixedY(): number | undefined {
    return this._cachedY;
  }

  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    return this._axisViews;
  }
}

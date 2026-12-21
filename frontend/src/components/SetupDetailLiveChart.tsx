import React, { useEffect, useRef, useState } from 'react';
import {
  createChart,
  createSeriesMarkers,
  ColorType,
  CandlestickSeries,
  LineStyle,
  CrosshairMode,
  type IChartApi,
  type ISeriesApi,
  type IPriceLine,
} from 'lightweight-charts';
import { API_BASE } from '../config';

interface SetupDetailLiveChartProps {
  symbol: string;
  market?: string;
  bias: 'long' | 'short';
  timeframe: string;
  onTimeframeChange: (tf: string) => void;
  onExpandFullScreen: () => void;
  entryLow?: number;
  entryHigh?: number;
  stop?: number;
  tp1?: number;
  tp2?: number;
  r1?: number;
  r2?: number;
  isRunner?: boolean;
  sentIso?: string | null;
  enteredIso?: string | null;
  isEntered?: boolean;
}

function getDecimals(sym: string, market?: string): number {
  const s = (sym || '').toUpperCase();
  if (s.includes('JPY')) return 3;
  if ((market || '').toLowerCase() === 'forex' || (s.includes('/') && !s.startsWith('BTC') && !s.startsWith('ETH') && !s.startsWith('SOL'))) {
    return 5;
  }
  return 2;
}

function tfSeconds(tf: string): number {
  return ({ '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 } as Record<string, number>)[tf] || 900;
}

function formatCountdown(remSec: number): string {
  const s = Math.max(0, Math.floor(remSec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (d > 0) return `${d}d ${pad(h)}:${pad(m)}`;
  if (h > 0) return `${h}:${pad(m)}:${pad(sec)}`;
  return `${pad(m)}:${pad(sec)}`;
}

export const SetupDetailLiveChart: React.FC<SetupDetailLiveChartProps> = ({
  symbol,
  market,
  bias,
  timeframe,
  onTimeframeChange,
  onExpandFullScreen,
  entryLow,
  entryHigh,
  stop,
  tp1,
  tp2,
  r1 = 2,
  r2 = 3,
  isRunner = false,
  sentIso,
  enteredIso,
  isEntered = false,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const axisPillRef = useRef<HTMLDivElement | null>(null);
  const [showLevels, setShowLevels] = useState(true);
  const [refreshTick, setRefreshTick] = useState(0);
  const [provider, setProvider] = useState('Connecting...');
  const [statusMsg, setStatusMsg] = useState<string | null>(`Fetching live ${symbol} ${timeframe.toUpperCase()} candles...`);
  const [quoteLine, setQuoteLine] = useState('Powered by TradingView Lightweight Charts v5 (live backend feed)');
  const [ohlc, setOhlc] = useState<{ time: number; open: number; high: number; low: number; close: number } | null>(null);
  const [countdownText, setCountdownText] = useState('00:00');
  const dec = getDecimals(symbol, market);
  const fmt = (n: number) => n.toFixed(dec);
  const isLong = bias === 'long';

  const applyLevels = (series: ISeriesApi<'Candlestick'>, visible: boolean) => {
    priceLinesRef.current.forEach((pl) => {
      try { series.removePriceLine(pl); } catch { /* ignore */ }
    });
    priceLinesRef.current = [];
    if (!visible) return;
    const add = (price: number | undefined, color: string, title: string, style: LineStyle) => {
      if (typeof price === 'number' && Number.isFinite(price) && price > 0) {
        priceLinesRef.current.push(
          series.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title })
        );
      }
    };
    add(entryHigh, '#f2d16b', 'Entry High', LineStyle.Dashed);
    add(entryLow, '#f2d16b', 'Entry Low', LineStyle.Dashed);
    add(stop, '#ef4444', isRunner ? 'BE Stop' : 'Stop Loss', LineStyle.Dashed);
    add(tp1, '#10b981', `TP1 (+${r1}R)`, LineStyle.Dashed);
    add(tp2, '#34d399', `TP2 (+${r2}R)`, LineStyle.Solid);
  };

  useEffect(() => {
    if (seriesRef.current) applyLevels(seriesRef.current, showLevels);
  }, [showLevels, entryLow, entryHigh, stop, tp1, tp2, r1, r2, isRunner]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let cdTimer: number | undefined;
    let qTimer: number | undefined;

    setStatusMsg(`Fetching live ${symbol} ${timeframe.toUpperCase()} candles...`);
    setProvider('Connecting...');

    const chart = createChart(host, {
      layout: {
        background: { type: ColorType.Solid, color: '#0a0513' },
        textColor: '#ccc3df',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 11,
      },
      grid: {
        vertLines: { color: 'rgba(255,255,255,0.05)' },
        horzLines: { color: 'rgba(255,255,255,0.05)' },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: 'rgba(180,145,255,0.18)' },
      timeScale: { borderColor: 'rgba(180,145,255,0.18)', timeVisible: true, secondsVisible: false },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#10b981',
      downColor: '#ef4444',
      borderUpColor: '#10b981',
      borderDownColor: '#ef4444',
      wickUpColor: '#34d399',
      wickDownColor: '#f87171',
      priceFormat: { type: 'price', precision: dec, minMove: dec === 5 ? 0.00001 : dec === 3 ? 0.001 : 0.01 },
    });
    chartRef.current = chart;
    seriesRef.current = series;

    const ro = new ResizeObserver(() => {
      const r = host.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) chart.applyOptions({ width: r.width, height: r.height });
    });
    ro.observe(host);

    (async () => {
      try {
        const res = await fetch(
          `${API_BASE}/api/candles/${encodeURIComponent(symbol)}?timeframe=${encodeURIComponent(timeframe)}&count=260${refreshTick > 0 ? `&_t=${Date.now()}` : ''}`
        );
        if (cancelled) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (cancelled) return;
        if (!Array.isArray(data.candles) || data.candles.length === 0) throw new Error('Empty live candle feed');

        const formatted = data.candles
          .map((c: any) => ({
            time: Math.floor(new Date(c.timestamp).getTime() / 1000) as any,
            open: Number(c.open),
            high: Number(c.high),
            low: Number(c.low),
            close: Number(c.close),
          }))
          .sort((a: any, b: any) => a.time - b.time);

        series.setData(formatted);
        setStatusMsg(null);

        const prov = data.provider || data.feed_source || 'LIVE FEED';
        setProvider(prov);
        applyLevels(series, showLevels);

        // Plot Sent & ENTERED candle markers
        const markers: any[] = [];
        const findBarTime = (iso?: string | null) => {
          if (!iso) return null;
          const target = Math.floor(new Date(iso).getTime() / 1000);
          let best = formatted[0];
          for (const c of formatted) {
            if (c.time <= target) best = c;
            else break;
          }
          return best?.time ?? null;
        };
        const sentT = findBarTime(sentIso);
        if (sentT) {
          markers.push({ time: sentT, position: isLong ? 'belowBar' : 'aboveBar', color: '#f2d16b', shape: isLong ? 'arrowUp' : 'arrowDown', text: 'Sent' });
        }
        if (isEntered && enteredIso) {
          const entT = findBarTime(enteredIso);
          if (entT) {
            markers.push({ time: entT, position: isLong ? 'belowBar' : 'aboveBar', color: '#10b981', shape: isLong ? 'arrowUp' : 'arrowDown', text: 'ENTERED' });
          }
        }
        if (markers.length) {
          createSeriesMarkers(series, markers.sort((a, b) => a.time - b.time));
        }

        chart.timeScale().fitContent();

        let currentBar = formatted[formatted.length - 1];
        setOhlc(currentBar);

        const serverOffsetMs = (typeof data.serverTimeMs === 'number' ? data.serverTimeMs : Date.now()) - Date.now();
        const updateCd = () => {
          const nowSec = (Date.now() + serverOffsetMs) / 1000;
          const period = tfSeconds(timeframe);
          const rem = period - (nowSec % period);
          const txt = data.marketOpen === false ? 'Closed' : formatCountdown(rem);
          setCountdownText(txt);
          const pill = axisPillRef.current;
          if (pill && seriesRef.current && currentBar) {
            const y = seriesRef.current.priceToCoordinate(currentBar.close);
            if (y !== null && Number.isFinite(y) && y > 4 && y < host.clientHeight - 28) {
              pill.style.display = 'block';
              pill.style.top = `${Math.max(4, y - 16)}px`;
              pill.innerHTML = `${fmt(currentBar.close)}<span>${txt}</span>`;
            } else {
              pill.style.display = 'none';
            }
          }
        };
        updateCd();
        cdTimer = window.setInterval(updateCd, 1000);
        chart.timeScale().subscribeVisibleLogicalRangeChange(updateCd);

        chart.subscribeCrosshairMove((param) => {
          const bar = param.seriesData?.get(series) as any;
          setOhlc(bar || currentBar);
        });

        if (data.quote) {
          const q = data.quote;
          setQuoteLine(
            `Live: ${fmt(q.price ?? currentBar.close)} · Bid ${q.bid != null ? fmt(q.bid) : 'n/a'} · Ask ${q.ask != null ? fmt(q.ask) : 'n/a'} · Updated ${new Date().toLocaleTimeString()}`
          );
        }

        qTimer = window.setInterval(async () => {
          if (document.hidden || cancelled) return;
          try {
            const qr = await fetch(`${API_BASE}/api/quote/${encodeURIComponent(symbol)}`);
            if (!qr.ok || cancelled) return;
            const qd = await qr.json();
            const qp = Number(qd?.quote?.price);
            if (!qp || !seriesRef.current) return;
            const cur = formatted[formatted.length - 1];
            const upd = { time: cur.time, open: cur.open, high: Math.max(cur.high, qp), low: Math.min(cur.low, qp), close: qp };
            formatted[formatted.length - 1] = upd;
            currentBar = upd;
            seriesRef.current.update(upd);
            updateCd();
            setQuoteLine(
              `Live: ${fmt(qp)} · Bid ${qd.quote.bid != null ? fmt(qd.quote.bid) : fmt(qp)} · Ask ${qd.quote.ask != null ? fmt(qd.quote.ask) : fmt(qp)} · Updated ${new Date().toLocaleTimeString()}`
            );
          } catch { /* transient poll */ }
        }, 5000);
      } catch (err: any) {
        if (!cancelled) {
          setProvider('Feed Unavailable');
          setStatusMsg(`Live candle feed could not load (${err?.message || 'error'}). No synthetic candles shown.`);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (cdTimer) window.clearInterval(cdTimer);
      if (qTimer) window.clearInterval(qTimer);
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      priceLinesRef.current = [];
    };
  }, [symbol, timeframe, dec, refreshTick]);

  return (
    <div className="v2-sd-chart-shell">
      <div className="v2-sd-card-head font-mono">
        <strong className="v2-sd-kicker">
          LIVE CHART ({symbol} · {timeframe.toUpperCase()})
        </strong>
        <div className="v2-sd-chart-tools">
          <span className="v2-sd-pill is-blue">{provider}</span>
          <button type="button" className="v2-sd-mini-btn is-gold" onClick={onExpandFullScreen}>
            Expand Full Screen
          </button>
        </div>
      </div>

      <div className="v2-chart-inner-toolbar font-mono">
        <div className="v2-tf-seg" role="group" aria-label="Chart timeframe">
          {['1m', '5m', '15m', '1h', '4h', '1d'].map((tf) => (
            <button key={tf} type="button" aria-pressed={timeframe === tf} onClick={() => onTimeframeChange(tf)}>
              {tf.toUpperCase()}
            </button>
          ))}
        </div>
        <div className="v2-sd-chart-tools">
          <span className={`v2-sd-pill ${isLong ? 'is-long' : 'is-short'}`}>
            {isLong ? '▲ LONG' : '▼ SHORT'}
          </span>
          <button
            type="button"
            className={`v2-sd-mini-btn ${showLevels ? 'is-gold' : ''}`}
            onClick={() => setShowLevels((v) => !v)}
          >
            {showLevels ? 'Hide Levels' : 'Plot Levels'}
          </button>
          <button type="button" className="v2-sd-mini-btn" onClick={() => chartRef.current?.timeScale().fitContent()}>
            Fit
          </button>
          <button type="button" className="v2-sd-mini-btn" onClick={() => setRefreshTick((t) => t + 1)}>
            Refresh
          </button>
        </div>
      </div>

      <div className="v2-chart-ohlc font-mono">
        {ohlc ? (
          <>
            <span>{new Date(ohlc.time * 1000).toISOString().replace('T', ' ').slice(0, 16)} UTC</span>
            <span>O <strong>{fmt(ohlc.open)}</strong></span>
            <span>H <strong className="is-ok">{fmt(ohlc.high)}</strong></span>
            <span>L <strong className="is-bad">{fmt(ohlc.low)}</strong></span>
            <span>C <strong className={ohlc.close >= ohlc.open ? 'is-ok' : 'is-bad'}>{fmt(ohlc.close)}</strong></span>
            <span className="v2-bar-cd-pill">Bar Close {countdownText}</span>
            <span className="v2-sd-pill">{provider}</span>
          </>
        ) : (
          <span>Loading live OHLC candles...</span>
        )}
      </div>

      <div className="v2-lwc-wrap">
        <div className="v2-lwc-host" ref={hostRef}>
          {statusMsg && <div className="hp-live-chart-status font-mono">{statusMsg}</div>}
        </div>
        <div className="v2-axis-cd-tag font-mono" ref={axisPillRef} style={{ display: 'none' }} />
      </div>

      <div className="v2-chart-foot font-mono">
        <span>{quoteLine}</span>
        <span>Live API: /api/candles/{encodeURIComponent(symbol)}</span>
      </div>
    </div>
  );
};

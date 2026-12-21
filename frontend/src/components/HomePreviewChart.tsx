import React, { useEffect, useRef, useState } from 'react';
import { createChart, ColorType, CandlestickSeries, LineStyle, type IChartApi } from 'lightweight-charts';
import { API_BASE } from '../config';

interface HomePreviewChartProps {
  symbol: string;
  timeframe: string;
  market?: string;
  entryLow?: number;
  entryHigh?: number;
  stop?: number;
  tp1?: number;
  tp2?: number;
}

function getDecimals(sym: string, market?: string): number {
  const s = (sym || '').toUpperCase();
  if (s.includes('JPY')) return 3;
  if ((market || '').toLowerCase() === 'forex' || (s.includes('/') && !s.startsWith('BTC') && !s.startsWith('ETH') && !s.startsWith('SOL'))) {
    return 5;
  }
  return 2;
}

export const HomePreviewChart: React.FC<HomePreviewChartProps> = ({
  symbol,
  timeframe,
  market,
  entryLow,
  entryHigh,
  stop,
  tp1,
  tp2,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const [status, setStatus] = useState<'loading' | 'live' | 'error'>('loading');
  const [metaText, setMetaText] = useState<string>('Connecting to live feed...');

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;

    setStatus('loading');
    setMetaText(`Loading ${symbol} ${timeframe.toUpperCase()}...`);

    const dec = getDecimals(symbol, market);
    const fmt = (n: number) => n.toFixed(dec);

    const chart = createChart(host, {
      layout: {
        background: { type: ColorType.Solid, color: '#0a0513' },
        textColor: '#ccc3df',
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 10,
      },
      grid: {
        vertLines: { color: 'rgba(255,255,255,0.04)' },
        horzLines: { color: 'rgba(255,255,255,0.04)' },
      },
      rightPriceScale: { borderColor: 'rgba(180,145,255,0.16)' },
      timeScale: { borderColor: 'rgba(180,145,255,0.16)', timeVisible: true, secondsVisible: false },
      handleScroll: true,
      handleScale: true,
    });
    chartRef.current = chart;

    const series = chart.addSeries(CandlestickSeries, {
      upColor: '#10b981',
      downColor: '#ef4444',
      borderUpColor: '#10b981',
      borderDownColor: '#ef4444',
      wickUpColor: '#34d399',
      wickDownColor: '#f87171',
      priceFormat: { type: 'price', precision: dec, minMove: dec === 5 ? 0.00001 : dec === 3 ? 0.001 : 0.01 },
    });

    const ro = new ResizeObserver(() => {
      const r = host.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        chart.applyOptions({ width: r.width, height: r.height });
      }
    });
    ro.observe(host);

    (async () => {
      try {
        const res = await fetch(
          `${API_BASE}/api/candles/${encodeURIComponent(symbol)}?timeframe=${encodeURIComponent(timeframe.toLowerCase())}&count=100`
        );
        if (cancelled) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (cancelled) return;
        if (!Array.isArray(data.candles) || data.candles.length === 0) {
          throw new Error('Empty live feed');
        }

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

        const addLine = (price: number | undefined, color: string, title: string, style: LineStyle, showAxis = true) => {
          if (typeof price === 'number' && Number.isFinite(price) && price > 0) {
            series.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: showAxis, title });
          }
        };

        addLine(entryLow, '#f2d16b', 'Entry', LineStyle.Dashed, true);
        addLine(entryHigh, '#f2d16b', '', LineStyle.Dashed, false);
        addLine(stop, '#ef4444', 'SL', LineStyle.Dashed, true);
        addLine(tp1, '#10b981', 'TP1', LineStyle.Dashed, true);
        addLine(tp2, '#34d399', 'TP2', LineStyle.Solid, true);

        chart.timeScale().fitContent();

        const last = formatted[formatted.length - 1];
        const liveClose = typeof data.quote?.price === 'number' ? data.quote.price : last.close;
        setMetaText(`${data.provider || 'LIVE'} · ${fmt(liveClose)}`);
        setStatus('live');
      } catch (err: any) {
        if (!cancelled) {
          setMetaText(err?.message ? `Live feed unavailable (${err.message})` : 'Live feed unavailable');
          setStatus('error');
        }
      }
    })();

    return () => {
      cancelled = true;
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [symbol, timeframe, market, entryLow, entryHigh, stop, tp1, tp2]);

  return (
    <div className="hp-live-chart-shell">
      <div className="hp-live-chart-box" ref={hostRef}>
        {status !== 'live' && (
          <div className="hp-live-chart-status font-mono">{metaText}</div>
        )}
      </div>
      <div className="hp-live-chart-foot font-mono">
        <span>{status === 'live' ? metaText : 'Live TradingView Lightweight Chart'}</span>
        <span>{symbol} · {timeframe.toUpperCase()}</span>
      </div>
    </div>
  );
};

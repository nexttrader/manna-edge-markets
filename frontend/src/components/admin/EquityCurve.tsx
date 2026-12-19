import React, { useMemo, useState, useRef } from 'react';
import { getEffectiveRealizedR } from '../../utils/rAccounting';
import { ConsoleIcon } from './ui/ConsoleIcons';
import './EquityCurve.css';

interface TradeLog {
  strategy_id?: string;
  realized_pl?: number;
  realized_r?: number;
  realizedR?: number;
  market?: string;
  instrument?: string;
  entry_price?: number;
  entry_price_recorded?: number;
  initial_stop?: number;
  r_multiple_1?: number;
  r_multiple_2?: number;
  created_at?: string;
  time_exited?: string;
  outcome_type?: string;
  trading_style?: string;
}

interface StrategyStat {
  strategyId: string;
  strategyName: string;
}

interface Props {
  tradeLogs: TradeLog[];
  strategies: StrategyStat[];
  includeFees?: boolean;
}

// Restrained Obsidian Royal chart palette — high contrast without neon glare
const STRATEGY_COLOURS: Record<string, string> = {
  manna_snd:   '#d4af37',
  sentinel_v2: '#38bdf8',
  manna_basic: '#b388ff',
  combined:    '#34d399',
};
const FALLBACK_COLOURS = ['#fbbf24', '#f87171', '#c4b5fd', '#2dd4bf', '#f472b6'];

function getColour(id: string, index: number): string {
  return STRATEGY_COLOURS[id] ?? FALLBACK_COLOURS[index % FALLBACK_COLOURS.length];
}

function formatRValue(val: number): string {
  const clean = Object.is(val, -0) || val === 0 ? 0 : val;
  return clean > 0 ? `+${clean}R` : `${clean}R`;
}

export const EquityCurve: React.FC<Props> = ({ tradeLogs, strategies, includeFees = false }) => {
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  // Build per-strategy equity series from chronological trade logs
  const series = useMemo(() => {
    // Sort all logs by exit time then created_at
    const sorted = [...tradeLogs].sort((a, b) => {
      const ta = new Date(a.time_exited || a.created_at || 0).getTime();
      const tb = new Date(b.time_exited || b.created_at || 0).getTime();
      return ta - tb;
    });

    const strategyIds = strategies.map(s => s.strategyId);

    // Build curves: one for each strategy + one combined
    const curves: Record<string, { r: number; label: string }[]> = {};
    strategyIds.forEach(id => { curves[id] = [{ r: 0, label: 'Start' }]; });
    curves['combined'] = [{ r: 0, label: 'Start' }];

    sorted.forEach(t => {
      const pl = getEffectiveRealizedR(t, includeFees);
      const sid = t.strategy_id ?? '';
      const label = t.time_exited
        ? new Date(t.time_exited).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
        : '';

      if (curves[sid]) {
        const prev = curves[sid][curves[sid].length - 1].r;
        curves[sid].push({ r: Math.round((prev + pl) * 100) / 100, label });
      }
      const prevC = curves['combined'][curves['combined'].length - 1].r;
      curves['combined'].push({ r: Math.round((prevC + pl) * 100) / 100, label });
    });

    return curves;
  }, [tradeLogs, strategies, includeFees]);

  // All strategies with > 1 data point
  const availableStrategies = useMemo(() => (
    [
      ...strategies.map((s, i) => ({ id: s.strategyId, name: s.strategyName, colour: getColour(s.strategyId, i) })),
      { id: 'combined', name: 'Combined', colour: getColour('combined', 99) },
    ].filter(s => (series[s.id]?.length ?? 0) > 1)
  ), [strategies, series]);

  // Currently active (not toggled off) strategies
  const visibleStrategies = useMemo(
    () => availableStrategies.filter(s => !hiddenIds.includes(s.id)),
    [availableStrategies, hiddenIds]
  );

  const toggleStrategy = (id: string) => {
    setHiddenIds(prev => {
      if (prev.includes(id)) {
        return prev.filter(item => item !== id);
      }
      // Keep at least one strategy visible
      const remainingCount = availableStrategies.filter(s => !prev.includes(s.id) && s.id !== id).length;
      if (remainingCount === 0) return [];
      return [...prev, id];
    });
  };

  // Determine chart bounds from active visible strategies (fallback to all)
  const boundSource = visibleStrategies.length > 0 ? visibleStrategies : availableStrategies;
  const allR = boundSource.flatMap(s => (series[s.id] ?? []).map(p => p.r));
  const minR = Math.min(0, ...allR);
  const maxR = Math.max(0, ...allR);
  const range = maxR - minR || 1;

  const W = 960;
  const H = 300;
  const PAD = { top: 24, right: 82, bottom: 42, left: 60 };
  const chartW = W - PAD.left - PAD.right;
  const chartH = H - PAD.top - PAD.bottom;

  // Number of Y grid lines
  const gridLines = 5;
  const yStep = range / gridLines;

  const toX = (i: number, total: number) =>
    PAD.left + (total <= 1 ? chartW / 2 : (i / (total - 1)) * chartW);
  const toY = (r: number) =>
    PAD.top + chartH - ((r - minR) / range) * chartH;

  const makePath = (pts: { r: number }[], total: number) =>
    pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(i, total).toFixed(1)},${toY(p.r).toFixed(1)}`).join(' ');

  const makeAreaPath = (pts: { r: number }[], total: number) => {
    const line = makePath(pts, total);
    const lastX = toX(pts.length - 1, total).toFixed(1);
    const zeroY = toY(0).toFixed(1);
    const firstX = toX(0, total).toFixed(1);
    return `${line} L${lastX},${zeroY} L${firstX},${zeroY} Z`;
  };

  // De-collide right-edge end labels with a minimum 15px vertical separation
  const rightEdgeLabels = useMemo(() => {
    const MIN_GAP = 15;
    const minY = PAD.top + 8;
    const maxY = H - PAD.bottom - 4;

    const raw = visibleStrategies
      .map(s => {
        const pts = series[s.id];
        if (!pts || pts.length < 2) return null;
        const lastPt = pts[pts.length - 1];
        return {
          id: s.id,
          colour: s.colour,
          r: lastPt.r,
          lastX: toX(pts.length - 1, pts.length),
          rawY: toY(lastPt.r),
          labelY: toY(lastPt.r),
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => a.rawY - b.rawY);

    // Forward pass: enforce minimum vertical gap
    for (let i = 1; i < raw.length; i++) {
      if (raw[i].labelY < raw[i - 1].labelY + MIN_GAP) {
        raw[i].labelY = raw[i - 1].labelY + MIN_GAP;
      }
    }

    // Clamp bottom & reverse pass so labels never overflow below plot area
    if (raw.length > 0 && raw[raw.length - 1].labelY > maxY) {
      raw[raw.length - 1].labelY = maxY;
      for (let i = raw.length - 2; i >= 0; i--) {
        if (raw[i].labelY > raw[i + 1].labelY - MIN_GAP) {
          raw[i].labelY = raw[i + 1].labelY - MIN_GAP;
        }
      }
    }

    // Final top clamp
    for (let i = 0; i < raw.length; i++) {
      raw[i].labelY = Math.max(minY, Math.min(maxY, raw[i].labelY));
    }

    return raw;
  }, [visibleStrategies, series, minR, range]);

  // Compute hovered trade details across visible strategies
  const hoverDetails = useMemo(() => {
    if (hoverRatio === null || visibleStrategies.length === 0) return null;
    const combinedPts = series['combined'] ?? [];
    const combinedIdx = combinedPts.length > 1
      ? Math.round(hoverRatio * (combinedPts.length - 1))
      : 0;
    const refPoint = combinedPts[combinedIdx];

    const points = visibleStrategies
      .map(s => {
        const pts = series[s.id];
        if (!pts || pts.length < 2) return null;
        const idx = Math.round(hoverRatio * (pts.length - 1));
        const pt = pts[idx];
        return {
          id: s.id,
          name: s.name,
          colour: s.colour,
          r: pt.r,
          tradeIndex: idx,
          dateLabel: pt.label,
          cx: toX(idx, pts.length),
          cy: toY(pt.r),
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    const primaryRef = points[0];
    const tradeNum = combinedPts.length > 1 ? combinedIdx : (primaryRef?.tradeIndex ?? 0);
    const totalTradesRef = combinedPts.length > 1 ? combinedPts.length - 1 : 0;
    const dateText = refPoint?.label || primaryRef?.dateLabel || 'Start';

    return {
      crosshairX: PAD.left + hoverRatio * chartW,
      tradeNum,
      totalTradesRef,
      dateText,
      points,
    };
  }, [hoverRatio, visibleStrategies, series, minR, range]);

  const handleChartPointerMove = (e: React.MouseEvent<SVGRectElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * W;
    const clamped = Math.max(0, Math.min(1, (svgX - PAD.left) / chartW));
    setHoverRatio(clamped);
  };

  const hasTrades = tradeLogs.length > 0;

  return (
    <div className="ec-wrapper">
      <div className="ec-header">
        <div className="ec-title-group">
          <span className="ec-icon-badge" aria-hidden="true">
            <ConsoleIcon name="growth" size={18} />
          </span>
          <div>
            <div className="ec-title-row">
              <h3 className="ec-title">Equity Curve — Cumulative R by Strategy</h3>
              <span className={`ec-fee-pill ${includeFees ? 'is-net' : 'is-gross'}`}>
                {includeFees ? 'Net of Fees' : 'Gross R'}
              </span>
            </div>
            <div className="ec-subtitle">
              Each step represents one resolved trade. Click legend pills to toggle strategies or hover the chart to inspect.
            </div>
          </div>
        </div>

        {/* Interactive Legend */}
        <div className="ec-legend" role="group" aria-label="Toggle strategy equity curves">
          {availableStrategies.map(s => {
            const isHidden = hiddenIds.includes(s.id);
            const pts = series[s.id];
            const finalR = pts && pts.length > 0 ? pts[pts.length - 1].r : 0;
            return (
              <button
                key={s.id}
                type="button"
                className={`ec-legend-pill ${isHidden ? 'is-hidden' : ''}`}
                aria-pressed={!isHidden}
                onClick={() => toggleStrategy(s.id)}
                title={isHidden ? `Show ${s.name}` : `Hide ${s.name}`}
              >
                <span className="ec-legend-dot" style={{ background: s.colour }} />
                <span className="ec-legend-name">{s.name}</span>
                <span className="ec-legend-val">{formatRValue(finalR)}</span>
              </button>
            );
          })}
          {hiddenIds.length > 0 && (
            <button
              type="button"
              className="ec-legend-reset"
              onClick={() => setHiddenIds([])}
            >
              Show All
            </button>
          )}
        </div>
      </div>

      {!hasTrades ? (
        <div className="ec-empty">
          No closed trades yet — equity curve will populate as trades resolve.
        </div>
      ) : (
        <div className="ec-chart-stage">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            width="100%"
            height="auto"
            preserveAspectRatio="xMidYMid meet"
            className="ec-svg"
            role="img"
            aria-label="Cumulative R equity curve by strategy"
          >
            {/* Horizontal grid lines & Y-axis labels */}
            {Array.from({ length: gridLines + 1 }, (_, i) => {
              const rVal = minR + i * yStep;
              const y = toY(rVal);
              const roundedLabel = Math.abs(rVal) < 0.05 ? '0.0R' : `${rVal > 0 ? '+' : ''}${rVal.toFixed(1)}R`;
              return (
                <g key={i}>
                  <line
                    x1={PAD.left}
                    y1={y}
                    x2={W - PAD.right}
                    y2={y}
                    stroke="rgba(180, 150, 235, 0.1)"
                    strokeWidth="1"
                  />
                  <text
                    x={PAD.left - 10}
                    y={y + 4}
                    textAnchor="end"
                    fontSize="11"
                    className="ec-axis-text"
                  >
                    {roundedLabel}
                  </text>
                </g>
              );
            })}

            {/* Zero baseline */}
            <line
              x1={PAD.left}
              y1={toY(0)}
              x2={W - PAD.right}
              y2={toY(0)}
              stroke="rgba(180, 150, 235, 0.3)"
              strokeWidth="1"
              strokeDasharray="4 4"
            />

            {/* Area fills first (under lines) */}
            {visibleStrategies.map(s => {
              const pts = series[s.id];
              if (!pts || pts.length < 2) return null;
              return (
                <path
                  key={`area-${s.id}`}
                  d={makeAreaPath(pts, pts.length)}
                  fill={s.colour}
                  opacity={s.id === 'combined' ? 0.05 : 0.08}
                />
              );
            })}

            {/* Strategy lines */}
            {visibleStrategies.map(s => {
              const pts = series[s.id];
              if (!pts || pts.length < 2) return null;
              const lastPt = pts[pts.length - 1];
              const lastX = toX(pts.length - 1, pts.length);
              const lastY = toY(lastPt.r);
              return (
                <g key={`line-${s.id}`}>
                  <path
                    d={makePath(pts, pts.length)}
                    fill="none"
                    stroke={s.colour}
                    strokeWidth={s.id === 'combined' ? 1.75 : 2.25}
                    strokeOpacity={s.id === 'combined' ? 0.65 : 1}
                    strokeDasharray={s.id === 'combined' ? '5 4' : undefined}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                  <circle cx={lastX} cy={lastY} r={3.8} fill={s.colour} stroke="#0c0717" strokeWidth="1.5" />
                </g>
              );
            })}

            {/* De-collided right-edge R-value tags */}
            {rightEdgeLabels.map(lbl => (
              <g key={`end-label-${lbl.id}`}>
                {Math.abs(lbl.labelY - lbl.rawY) > 2 && (
                  <line
                    x1={lbl.lastX + 4}
                    y1={lbl.rawY}
                    x2={lbl.lastX + 11}
                    y2={lbl.labelY}
                    stroke={lbl.colour}
                    strokeOpacity={0.5}
                    strokeWidth="1"
                  />
                )}
                <text
                  x={lbl.lastX + 13}
                  y={lbl.labelY + 4}
                  fontSize="11"
                  fontWeight="700"
                  fill={lbl.colour}
                  className="ec-end-label"
                >
                  {formatRValue(lbl.r)}
                </text>
              </g>
            ))}

            {/* X-axis date labels — sample evenly to avoid crowding */}
            {(() => {
              const combinedPts = series['combined'] ?? [];
              const step = Math.max(1, Math.floor(combinedPts.length / 8));
              return combinedPts
                .filter((_, i) => i % step === 0 && i > 0)
                .map((pt, i) => {
                  const idx = (i + 1) * step;
                  const x = toX(Math.min(idx, combinedPts.length - 1), combinedPts.length);
                  return (
                    <text
                      key={i}
                      x={x}
                      y={H - PAD.bottom + 18}
                      textAnchor="middle"
                      fontSize="10.5"
                      className="ec-axis-text"
                    >
                      {pt.label}
                    </text>
                  );
                });
            })()}

            {/* Hover crosshair & highlighted data nodes */}
            {hoverDetails && (
              <g pointerEvents="none">
                <line
                  x1={hoverDetails.crosshairX}
                  y1={PAD.top}
                  x2={hoverDetails.crosshairX}
                  y2={H - PAD.bottom}
                  stroke="rgba(212, 175, 55, 0.55)"
                  strokeWidth="1"
                  strokeDasharray="3 3"
                />
                {hoverDetails.points.map(pt => (
                  <circle
                    key={`hover-dot-${pt.id}`}
                    cx={pt.cx}
                    cy={pt.cy}
                    r={4.5}
                    fill={pt.colour}
                    stroke="#f6f4fb"
                    strokeWidth="1.5"
                  />
                ))}
              </g>
            )}

            {/* Interactive pointer capture overlay */}
            <rect
              x={PAD.left}
              y={PAD.top}
              width={chartW}
              height={chartH}
              fill="transparent"
              style={{ cursor: 'crosshair' }}
              onMouseMove={handleChartPointerMove}
              onMouseLeave={() => setHoverRatio(null)}
            />
          </svg>

          {/* Floating Hover Tooltip */}
          {hoverDetails && hoverRatio !== null && (
            <div
              className="ec-tooltip"
              style={
                hoverRatio > 0.64
                  ? { right: `${Math.max(12, (1 - hoverRatio) * 100)}%` }
                  : { left: `${Math.max(8, hoverRatio * 100 + 3)}%` }
              }
            >
              <div className="ec-tooltip-header">
                <strong>Trade #{hoverDetails.tradeNum}</strong>
                <span>{hoverDetails.dateText}</span>
              </div>
              <div className="ec-tooltip-rows">
                {hoverDetails.points.map(pt => (
                  <div key={pt.id} className="ec-tooltip-row">
                    <span className="ec-tooltip-label">
                      <span className="ec-legend-dot" style={{ background: pt.colour }} />
                      <span>{pt.name}</span>
                    </span>
                    <span
                      className="ec-tooltip-val"
                      style={{
                        color: pt.r > 0 ? '#34d399' : pt.r < 0 ? '#f87171' : '#c4bbd9',
                      }}
                    >
                      {formatRValue(pt.r)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

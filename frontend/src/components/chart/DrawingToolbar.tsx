import React, { useEffect, useRef } from 'react';
import { DRAWING_COLORS, type DrawingTool } from './chartDrawings';

interface DrawingToolbarProps {
  activeTool: DrawingTool;
  onSelectTool: (tool: DrawingTool) => void;
  activeColor: string;
  onSelectColor: (hex: string) => void;
  magnetMode: boolean;
  onToggleMagnet: () => void;
  canUndo: boolean;
  onUndo: () => void;
  hasSelection: boolean;
  onDeleteSelected: () => void;
  drawingCount: number;
  onClearAll: () => void;
  controlsId?: string;
}

/* Crisp 15px TradingView-style SVG icons using currentColor */
const IconCrosshair = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M8 1.5V6M8 10V14.5M1.5 8H6M10 8H14.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    <circle cx="8" cy="8" r="1.25" fill="currentColor" />
  </svg>
);

const IconTrendline = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3 13L13 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <circle cx="3" cy="13" r="1.6" fill="currentColor" />
    <circle cx="13" cy="3" r="1.6" fill="currentColor" />
  </svg>
);

const IconHLine = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M1.5 8H14.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <circle cx="8" cy="8" r="1.75" fill="currentColor" />
  </svg>
);

const IconRay = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M4 8H14.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <path d="M11.5 5.5L14.5 8L11.5 10.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    <circle cx="3.5" cy="8" r="1.75" fill="currentColor" />
  </svg>
);

const IconRect = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="2.5" y="4" width="11" height="8" rx="1" stroke="currentColor" strokeWidth="1.4" fill="currentColor" fillOpacity="0.16" />
    <circle cx="2.5" cy="4" r="1.2" fill="currentColor" />
    <circle cx="13.5" cy="12" r="1.2" fill="currentColor" />
  </svg>
);

const IconFib = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M2 3H14M2 6.5H14M2 10H14M2 13H14" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    <path d="M3.5 13L12.5 3" stroke="currentColor" strokeWidth="1.2" strokeDasharray="2 2" />
  </svg>
);

const IconLongPos = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="2.5" y="2.5" width="11" height="5.5" fill="#089981" fillOpacity="0.35" stroke="#089981" strokeWidth="1.1" />
    <rect x="2.5" y="8" width="11" height="5.5" fill="#f23645" fillOpacity="0.35" stroke="#f23645" strokeWidth="1.1" />
    <path d="M2 8H14" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

const IconShortPos = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="2.5" y="2.5" width="11" height="5.5" fill="#f23645" fillOpacity="0.35" stroke="#f23645" strokeWidth="1.1" />
    <rect x="2.5" y="8" width="11" height="5.5" fill="#089981" fillOpacity="0.35" stroke="#089981" strokeWidth="1.1" />
    <path d="M2 8H14" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

const IconMeasure = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M2.5 10.5L10.5 2.5L13.5 5.5L5.5 13.5L2.5 10.5Z" stroke="currentColor" strokeWidth="1.35" strokeLinejoin="round" />
    <path d="M8.5 4.5L10 6M6.5 6.5L8 8M4.5 8.5L6 10" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
  </svg>
);

const IconText = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3 3.5H13M8 3.5V13M5.5 13H10.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

const IconMagnet = () => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M4 2.5V8a4 4 0 0 0 8 0V2.5M4 5.5H6.5M9.5 5.5H12" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const IconUndo = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M5.5 4.5L2.5 7.5L5.5 10.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M3 7.5H10C12 7.5 13.5 9 13.5 11C13.5 12.2 12.8 13 11.8 13.5" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
  </svg>
);

const IconTrash = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3 4.5H13M6 4.5V3H10V4.5M4.5 4.5L5 13H11L11.5 4.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const TOOL_BUTTONS: Array<{
  id: DrawingTool;
  label: string;
  shortcut: string;
  icon: React.ReactNode;
}> = [
  { id: 'cursor', label: 'Crosshair / Select', shortcut: 'V', icon: <IconCrosshair /> },
  { id: 'trendline', label: 'Trendline', shortcut: 'T', icon: <IconTrendline /> },
  { id: 'hline', label: 'Horizontal Line', shortcut: 'H', icon: <IconHLine /> },
  { id: 'ray', label: 'Horizontal Ray', shortcut: 'J', icon: <IconRay /> },
  { id: 'rect', label: 'Rectangle / Zone Box', shortcut: 'R', icon: <IconRect /> },
  { id: 'fib', label: 'Fib Retracement', shortcut: 'F', icon: <IconFib /> },
  { id: 'long_pos', label: 'Long Position Box', shortcut: 'L', icon: <IconLongPos /> },
  { id: 'short_pos', label: 'Short Position Box', shortcut: 'S', icon: <IconShortPos /> },
  { id: 'measure', label: 'Price & Bar Measure', shortcut: 'Shift+M', icon: <IconMeasure /> },
  { id: 'text', label: 'Text Note', shortcut: 'N', icon: <IconText /> },
];

export const DrawingToolbar: React.FC<DrawingToolbarProps> = ({
  activeTool,
  onSelectTool,
  activeColor,
  onSelectColor,
  magnetMode,
  onToggleMagnet,
  canUndo,
  onUndo,
  hasSelection,
  onDeleteSelected,
  drawingCount,
  onClearAll,
  controlsId,
}) => {
  const railRef = useRef<HTMLDivElement>(null);

  // Roving tabindex fallback only when native focusgroup is unsupported
  useEffect(() => {
    const bar = railRef.current;
    if (!bar || 'focusGroup' in HTMLElement.prototype) return;

    const getItems = () => Array.from(bar.querySelectorAll<HTMLButtonElement>('button'));
    const initial = getItems();
    initial.forEach((b, i) => {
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
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (idx === -1) return;

      const step =
        e.key === 'ArrowDown' ? 1 :
        e.key === 'ArrowUp' ? -1 :
        e.key === 'Home' ? -idx :
        e.key === 'End' ? items.length - 1 - idx : 0;

      if (step === 0 && e.key !== 'Home' && e.key !== 'End') return;
      e.preventDefault();
      const next = (idx + step + items.length) % items.length;
      items[next].focus();
    };

    bar.addEventListener('focusin', handleFocusIn);
    bar.addEventListener('keydown', handleKeyDown);
    return () => {
      bar.removeEventListener('focusin', handleFocusIn);
      bar.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const focusGroupAttrs = { focusgroup: 'toolbar wrap block' } as Record<string, string>;

  const cycleColor = () => {
    const idx = DRAWING_COLORS.findIndex((c) => c.hex.toLowerCase() === activeColor.toLowerCase());
    const next = DRAWING_COLORS[(idx + 1) % DRAWING_COLORS.length];
    onSelectColor(next.hex);
  };

  return (
    <div
      ref={railRef}
      role="toolbar"
      aria-orientation="vertical"
      aria-label="TradingView drawing tools"
      aria-controls={controlsId}
      {...focusGroupAttrs}
      className="tv-drawing-rail"
    >
      <div role="group" aria-label="Drawing tools" className="tv-rail-group">
        {TOOL_BUTTONS.map((tool) => (
          <button
            key={tool.id}
            type="button"
            className="tv-rail-btn"
            aria-label={tool.label}
            aria-pressed={activeTool === tool.id}
            title={`${tool.label} (${tool.shortcut})`}
            onClick={() => onSelectTool(tool.id)}
          >
            {tool.icon}
          </button>
        ))}
      </div>

      <span role="separator" aria-orientation="horizontal" className="tv-rail-sep" />

      <div role="group" aria-label="Drawing options" className="tv-rail-group">
        <button
          type="button"
          className="tv-rail-btn"
          aria-label="Magnet OHLC snap"
          aria-pressed={magnetMode}
          title={magnetMode ? 'Magnet Snap ON (M)' : 'Snap crosshair & drawings to OHLC (M)'}
          onClick={onToggleMagnet}
        >
          <IconMagnet />
        </button>

        <button
          type="button"
          className="tv-rail-btn tv-rail-color-btn"
          aria-label="Cycle drawing color"
          title="Cycle drawing color"
          onClick={cycleColor}
        >
          <span className="tv-color-swatch" style={{ backgroundColor: activeColor }} aria-hidden="true" />
        </button>
      </div>

      <span role="separator" aria-orientation="horizontal" className="tv-rail-sep" />

      <div role="group" aria-label="Drawing history and clear" className="tv-rail-group">
        <button
          type="button"
          className="tv-rail-btn"
          aria-label="Undo last drawing"
          aria-disabled={!canUndo}
          title="Undo last drawing (Ctrl+Z)"
          onClick={() => {
            if (canUndo) onUndo();
          }}
        >
          <IconUndo />
        </button>

        <button
          type="button"
          className="tv-rail-btn tv-rail-danger"
          aria-label={hasSelection ? 'Delete selected drawing' : 'Clear all drawings'}
          aria-disabled={!hasSelection && drawingCount === 0}
          title={
            hasSelection
              ? 'Delete selected drawing (Del)'
              : drawingCount > 0
                ? `Clear all ${drawingCount} drawing(s)`
                : 'No drawings to clear'
          }
          onClick={() => {
            if (hasSelection) {
              onDeleteSelected();
            } else if (drawingCount > 0) {
              onClearAll();
            }
          }}
        >
          <IconTrash />
          {drawingCount > 0 && (
            <span className="tv-rail-count" aria-hidden="true">
              {drawingCount > 9 ? '9+' : drawingCount}
            </span>
          )}
        </button>
      </div>
    </div>
  );
};

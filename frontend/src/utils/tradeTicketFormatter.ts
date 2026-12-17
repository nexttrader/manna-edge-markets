import type { EdgeSetup } from '../types';
import { formatTelegramTradeId } from './tradeId';

export type SignalDesk = 'scalp' | 'intraday' | 'swing';

/**
 * Determine clean display decimals for any Manna instrument (Forex, JPY, Metals, Futures, Crypto).
 */
export function getSetupPriceDecimals(instrument: string, samplePrice?: number): number {
  const sym = (instrument || '').trim().toUpperCase();
  if (sym.includes('JPY')) return 3;
  if (sym.includes('XAU') || sym.includes('GOLD') || sym === 'GC') return 2;
  if (sym.includes('XAG') || sym.includes('SILVER') || sym === 'SI') return 3;
  if (['ES', 'NQ', 'YM', 'RTY', 'NKD', 'CL', 'BZ', 'NG', 'HG', 'PL', 'PA', 'ZC', 'ZS', 'ZW'].includes(sym)) {
    return 2;
  }
  if (sym === 'ZN' || sym === 'ZB') return 3;
  if (sym.includes('/')) {
    if (sym.startsWith('BTC') || sym.startsWith('ETH') || sym.startsWith('SOL')) return 2;
    if (samplePrice !== undefined && samplePrice > 0 && samplePrice < 10) return 5;
    return 5;
  }
  if (samplePrice !== undefined && samplePrice > 0) {
    if (samplePrice < 2) return 5;
    if (samplePrice < 20) return 4;
    if (samplePrice < 500) return 3;
    return 2;
  }
  return 2;
}

export function formatSetupLevel(value: number | string | undefined | null, instrument: string): string {
  const num = typeof value === 'string' ? Number(value) : value;
  if (num === undefined || num === null || !Number.isFinite(num) || num === 0) {
    return '—';
  }
  const decimals = getSetupPriceDecimals(instrument, num);
  return num.toFixed(decimals);
}

function pickPositivePrice(...candidates: unknown[]): number {
  for (const raw of candidates) {
    if (raw === undefined || raw === null || raw === '') continue;
    const num = typeof raw === 'number' ? raw : Number(String(raw).replace(/,/g, '').trim());
    if (Number.isFinite(num) && num > 0) {
      return num;
    }
  }
  return 0;
}

function extractSetupPrices(setup: EdgeSetup) {
  const ext = setup as EdgeSetup & Record<string, any>;
  const levels = (ext.levels || {}) as Record<string, any>;

  const rawLow = pickPositivePrice(
    setup.entry_zone_low,
    ext.entry_low,
    levels.entryMin,
    levels.entry_low
  );
  const rawHigh = pickPositivePrice(
    setup.entry_zone_high,
    ext.entry_high,
    levels.entryMax,
    levels.entry_high
  );
  const rawMid = pickPositivePrice(
    setup.entry_zone_mid,
    ext.entry_mid,
    ext.entry_price,
    levels.entryMid,
    setup.entry_price_recorded,
    setup.entry_price_executed
  );

  const entryLow = rawLow || rawMid || rawHigh;
  const entryHigh = rawHigh || rawMid || rawLow;
  const entryMid = rawMid || (entryLow && entryHigh ? (entryLow + entryHigh) / 2 : entryLow || entryHigh);
  const stopVal = pickPositivePrice(setup.stop, ext.stop_loss, levels.stopLoss, levels.stop);
  const tp1Val = pickPositivePrice(setup.tp1, ext.target1, levels.takeProfit1, levels.tp1);
  const tp2Val = pickPositivePrice(setup.tp2, ext.target2, levels.takeProfit2, levels.tp2);

  return { entryLow, entryHigh, entryMid, stopVal, tp1Val, tp2Val };
}

export function getSetupOrderTypeLabel(setup: EdgeSetup): string {
  const isLong = (setup.bias || 'long').toLowerCase() === 'long';
  if (setup.created_at && setup.entry_triggered_at) {
    const diffMs = new Date(setup.entry_triggered_at).getTime() - new Date(setup.created_at).getTime();
    if (diffMs >= 0 && diffMs <= 60_000) {
      return 'MARKET ORDER';
    }
  }
  if (setup.order_type) return setup.order_type.toUpperCase();
  if (setup.metadata) {
    try {
      const meta = typeof setup.metadata === 'string' ? JSON.parse(setup.metadata) : setup.metadata;
      if (meta?.order_type) return String(meta.order_type).toUpperCase();
      if (meta?.model_type === 'breakout') return isLong ? 'BUY STOP' : 'SELL STOP';
    } catch {
      // ignore metadata parse issues
    }
  }
  return isLong ? 'BUY LIMIT' : 'SELL LIMIT';
}

export function getSetupStateLabel(setup: EdgeSetup): string {
  const raw = (setup.signal_state || setup.state || 'awaiting_entry').toLowerCase();
  switch (raw) {
    case 'active':
      return 'Active Position';
    case 'runner':
      return 'Active Runner (TP1 Hit)';
    case 'awaiting_entry':
      return 'Awaiting Entry';
    case 'resolved':
      return 'Resolved';
    case 'invalidated':
    case 'superseded':
      return 'Invalidated';
    default:
      return raw.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }
}

export function getSetupDeskMeta(setup: EdgeSetup): { desk: SignalDesk; label: string; timeframes: string; tvInterval: string } {
  const strat = (setup.strategy_id || '').toLowerCase();
  const style = (setup.trading_style || '').toUpperCase();
  let meta: Record<string, any> = {};
  try {
    meta = typeof setup.metadata === 'string' ? JSON.parse(setup.metadata || '{}') : (setup.metadata || {});
  } catch {
    meta = {};
  }

  if (strat === 'manna_scalper' || style === 'SCALP' || meta?.style === 'scalp') {
    return { desk: 'scalp', label: 'SCALP', timeframes: '15M · 5M', tvInterval: '5' };
  }
  if (strat === 'manna_swing' || style === 'SWING' || meta?.style === 'swing') {
    const htf = String(meta?.htf || meta?.context_tf || 'D1').toUpperCase();
    const ltf = String(meta?.ltf || meta?.entry_tf || '4H').toUpperCase();
    const tvInterval = ltf.includes('1H') || ltf === '60' ? '60' : '240';
    return { desk: 'swing', label: 'SWING', timeframes: `${htf} · ${ltf}`, tvInterval };
  }
  return { desk: 'intraday', label: 'INTRADAY', timeframes: '1H · 15M', tvInterval: '15' };
}

/**
 * Formats an executive, crystal-clear trade ticket ready to paste into TradingView notes,
 * a trade journal, or Telegram.
 */
export function formatCleanTradeTicket(setup: EdgeSetup, deskLabelOverride?: string): string {
  const isLong = (setup.bias || 'long').toLowerCase() === 'long';
  const dirLabel = isLong ? 'LONG (BUY)' : 'SHORT (SELL)';
  const orderType = getSetupOrderTypeLabel(setup);
  const stateLabel = getSetupStateLabel(setup);
  const deskMeta = getSetupDeskMeta(setup);
  const deskDisplay = deskLabelOverride || `${deskMeta.label} (${deskMeta.timeframes})`;
  const tradeId = formatTelegramTradeId(setup);

  const { entryLow, entryHigh, entryMid, stopVal, tp1Val, tp2Val } = extractSetupPrices(setup);
  const r1 = Number(setup.r_multiple_1 ?? 2.0) || 2.0;
  const r2 = Number(setup.r_multiple_2 ?? 3.0) || 3.0;
  const conviction = Math.round(setup.conviction_score ?? setup.conviction ?? 75);

  const f = (v: number | undefined | null) => formatSetupLevel(v, setup.instrument);
  const hasRange = entryLow > 0 && entryHigh > 0 && Math.abs(entryHigh - entryLow) > 1e-9;
  const entryLine = hasRange
    ? `${f(entryLow)} – ${f(entryHigh)}  (Mid: ${f(entryMid)})`
    : f(entryMid);

  const lines = [
    `━━━ MANNA TRADE TICKET · ${setup.instrument} ━━━`,
    `Direction : ${dirLabel}  |  ${orderType}`,
    `Desk      : ${deskDisplay}`,
    `Status    : ${stateLabel}  |  ${conviction}% Conviction`,
    `──────────────────────────────────────`,
    `Entry     : ${entryLine}`,
    `Stop Loss : ${f(stopVal)}`,
    `Target 1  : ${f(tp1Val)}  (+${Number(r1).toFixed(2)}R)`,
  ];

  if (tp2Val && tp2Val !== tp1Val) {
    lines.push(`Target 2  : ${f(tp2Val)}  (+${Number(r2).toFixed(2)}R)`);
  }

  lines.push(`──────────────────────────────────────`);
  lines.push(`Trade ID  : ${tradeId}`);

  return lines.join('\n');
}

/**
 * Generates a single-line pipe-delimited payload that the Manna Auto-Plot Levels
 * TradingView Pine Script v5 indicator parses to draw Entry Zone, SL, TP1, and TP2 automatically.
 * Format: SYMBOL|BIAS|ENTRY_LOW|ENTRY_HIGH|STOP|TP1|TP2|R1|R2|DESK|TRADE_ID
 */
export function formatTradingViewPineCode(setup: EdgeSetup, deskLabelOverride?: string): string {
  const isLong = (setup.bias || 'long').toLowerCase() === 'long';
  const dirLabel = isLong ? 'LONG' : 'SHORT';
  const deskMeta = getSetupDeskMeta(setup);
  const desk = (deskLabelOverride || deskMeta.label).toUpperCase().replace(/\|/g, '');
  const tradeId = formatTelegramTradeId(setup).replace(/\|/g, '');

  const { entryLow, entryHigh, stopVal, tp1Val, tp2Val } = extractSetupPrices(setup);
  const r1Num = Number(setup.r_multiple_1 ?? 2.0);
  const r2Num = Number(setup.r_multiple_2 ?? 3.0);
  const r1 = (Number.isFinite(r1Num) && r1Num > 0 ? r1Num : 2.0).toFixed(1);
  const r2 = (Number.isFinite(r2Num) && r2Num > 0 ? r2Num : 3.0).toFixed(1);

  const f = (v: number | undefined | null) => {
    if (v === undefined || v === null || !Number.isFinite(v) || v <= 0) return '0';
    return formatSetupLevel(v, setup.instrument);
  };

  const lowVal = entryLow > 0 && entryHigh > 0 ? Math.min(entryLow, entryHigh) : (entryLow || entryHigh);
  const highVal = entryLow > 0 && entryHigh > 0 ? Math.max(entryLow, entryHigh) : (entryHigh || entryLow);

  return [
    (setup.instrument || 'ASSET').trim().toUpperCase(),
    dirLabel,
    f(lowVal),
    f(highVal),
    f(stopVal),
    f(tp1Val),
    tp2Val > 0 && tp2Val !== tp1Val ? f(tp2Val) : '0',
    r1,
    r2,
    desk,
    tradeId,
  ].join('|');
}

const DEFAULT_PINE_SIGNAL_CODE = 'EUR/USD|LONG|1.08420|1.08500|1.08150|1.09100|1.09450|2.0|3.0|INTRADAY|#MN-DEMO';

export function buildMannaTradingViewPineScript(initialCode?: string): string {
  const safeDefault = (initialCode || DEFAULT_PINE_SIGNAL_CODE)
    .replace(/[\r\n"\\]/g, '')
    .trim() || DEFAULT_PINE_SIGNAL_CODE;

  return `//@version=5
indicator("Manna Edge — Auto-Plot Signal Levels", shorttitle="Manna Levels", overlay=true, max_lines_count=20, max_boxes_count=10, max_labels_count=20)

// ── 1. Paste your 1-line Manna TV Plot Code here ────────────────────────────
signalCode  = input.string(defval="${safeDefault}", title="Manna Signal Code", tooltip="Click 'TV Plot' on any Manna Signal Card or EdgeFinder Floating Card, then paste here.")
barsBack    = input.int(40, "Zone Lookback (Bars)", minval=5, maxval=300)
barsForward = input.int(18, "Label Offset (Bars Ahead)", minval=2, maxval=80)
extendRight = input.bool(true, "Extend Lines Right")
showBoxes   = input.bool(true, "Show Risk / Target Shaded Zones")
autoScale   = input.bool(true, "Auto-Scale Chart to Fit Levels")
showHud     = input.bool(true, "Show Status Badge (Top Right)")

// ── 2. Clean & Parse Manna Pipe-Delimited Payload ───────────────────────────
getField(array<string> arr, int idx) =>
    array.size(arr) > idx ? str.trim(array.get(arr, idx)) : ""

getNum(array<string> arr, int idx) =>
    cleaned = str.replace_all(getField(arr, idx), ",", "")
    cleaned != "" ? str.tonumber(cleaned) : na

rawClean = str.trim(str.replace_all(str.replace_all(str.replace_all(str.replace_all(str.replace_all(signalCode, "\\r", ""), "\\n", ""), "\\"", ""), "'", ""), "\`", ""))
parts    = str.split(rawClean, "|")
valid    = array.size(parts) >= 6

symText  = valid ? getField(parts, 0) : ""
biasText = valid ? str.upper(getField(parts, 1)) : "LONG"
eLowRaw  = valid ? getNum(parts, 2) : na
eHighRaw = valid ? getNum(parts, 3) : na
slPrice  = valid ? getNum(parts, 4) : na
tp1Price = valid ? getNum(parts, 5) : na
tp2Price = valid ? getNum(parts, 6) : na
r1Raw    = valid ? getField(parts, 7) : ""
r2Raw    = valid ? getField(parts, 8) : ""
deskRaw  = valid ? getField(parts, 9) : ""
idText   = valid ? getField(parts, 10) : ""

r1Text   = r1Raw != "" ? r1Raw : "2.0"
r2Text   = r2Raw != "" ? r2Raw : "3.0"
deskText = deskRaw != "" ? deskRaw : "MANNA"

hasLow   = not na(eLowRaw) and eLowRaw > 0
hasHigh  = not na(eHighRaw) and eHighRaw > 0
hasEntry = hasLow or hasHigh
eTop     = hasLow and hasHigh ? math.max(eLowRaw, eHighRaw) : (hasHigh ? eHighRaw : eLowRaw)
eBot     = hasLow and hasHigh ? math.min(eLowRaw, eHighRaw) : (hasLow ? eLowRaw : eHighRaw)
eMid     = hasEntry ? (eTop + eBot) / 2.0 : na
hasSl    = not na(slPrice) and slPrice > 0
hasTp1   = not na(tp1Price) and tp1Price > 0
hasTp2   = not na(tp2Price) and tp2Price > 0 and (not hasTp1 or tp2Price != tp1Price)

// Confirm signal price scale matches the open chart (within 35%) before auto-scaling
priceDiffPct = hasEntry and close > 0 ? math.abs(eMid - close) / close : na
priceInRange = hasEntry and not na(priceDiffPct) and priceDiffPct <= 0.35

// Colors (Manna Obsidian & Gold Palette)
colGold  = color.new(#D4AF37, 0)
colEntry = color.new(#D4AF37, 82)
colStop  = color.new(#FF5252, 0)
colRisk  = color.new(#FF5252, 88)
colTp1   = color.new(#00E676, 0)
colTp2   = color.new(#38BDF8, 0)
colRew   = color.new(#00E676, 88)
colBg    = color.new(#0B0E14, 12)
colWarn  = color.new(#F59E0B, 0)

// ── 3. Y-Axis Price Scale Tags & Smart Auto-Scale Anchors ───────────────────
plot(priceInRange and hasEntry ? eMid : na, title="Entry Mid", color=colGold, linewidth=1, display=display.price_scale)
plot(priceInRange and hasSl ? slPrice : na, title="Stop Loss", color=colStop, linewidth=1, display=display.price_scale)
plot(priceInRange and hasTp1 ? tp1Price : na, title="Target 1 (TP1)", color=colTp1, linewidth=1, display=display.price_scale)
plot(priceInRange and hasTp2 ? tp2Price : na, title="Target 2 (TP2)", color=colTp2, linewidth=1, display=display.price_scale)

// Invisible last-bar anchors so TradingView Auto-Scale always keeps all levels in view
plot(autoScale and priceInRange and barstate.islast and hasEntry ? eTop : na, title="Scale Entry Top", color=color.new(colGold, 100), display=display.pane, editable=false)
plot(autoScale and priceInRange and barstate.islast and hasEntry ? eBot : na, title="Scale Entry Bot", color=color.new(colGold, 100), display=display.pane, editable=false)
plot(autoScale and priceInRange and barstate.islast and hasSl ? slPrice : na, title="Scale SL", color=color.new(colStop, 100), display=display.pane, editable=false)
plot(autoScale and priceInRange and barstate.islast and hasTp1 ? tp1Price : na, title="Scale TP1", color=color.new(colTp1, 100), display=display.pane, editable=false)
plot(autoScale and priceInRange and barstate.islast and hasTp2 ? tp2Price : na, title="Scale TP2", color=color.new(colTp2, 100), display=display.pane, editable=false)

// ── 4. Persistent Drawing Handles ───────────────────────────────────────────
var box   bEntry = na
var box   bRisk  = na
var box   bRew   = na
var line  lMid   = na
var line  lSl    = na
var line  lTp1   = na
var line  lTp2   = na
var label lbEnt  = na
var label lbSl   = na
var label lbTp1  = na
var label lbTp2  = na
var table hud    = table.new(position.top_right, 1, 2, bgcolor=colBg, border_color=colGold, border_width=1)

if barstate.islast
    // Cleanup prior bar objects cleanly (strict single-statement lines)
    box.delete(bEntry)
    box.delete(bRisk)
    box.delete(bRew)
    line.delete(lMid)
    line.delete(lSl)
    line.delete(lTp1)
    line.delete(lTp2)
    label.delete(lbEnt)
    label.delete(lbSl)
    label.delete(lbTp1)
    label.delete(lbTp2)

    bEntry := na
    bRisk  := na
    bRew   := na
    lMid   := na
    lSl    := na
    lTp1   := na
    lTp2   := na
    lbEnt  := na
    lbSl   := na
    lbTp1  := na
    lbTp2  := na

    if valid and hasEntry
        xLeft   = math.max(0, bar_index - barsBack)
        xRight  = bar_index + barsForward
        extMode = extendRight ? extend.right : extend.none

        // 1. Entry Zone Box + Midline
        bEntry := box.new(xLeft, eTop, xRight, eBot, border_color=colGold, border_width=1, bgcolor=colEntry)
        lMid   := line.new(xLeft, eMid, xRight, eMid, color=colGold, width=2, style=line.style_dashed, extend=extMode)
        lbEnt  := label.new(xRight, eMid, symText + " " + biasText + " · ENTRY " + str.tostring(eMid, format.mintick) + (idText != "" ? " (" + idText + ")" : ""), style=label.style_label_left, color=colGold, textcolor=color.black, size=size.small)

        // 2. Stop Loss Line & Risk Box
        if hasSl
            if showBoxes
                bRisk := box.new(xLeft, math.max(eMid, slPrice), xRight, math.min(eMid, slPrice), border_color=color.new(colStop, 65), bgcolor=colRisk)
            lSl  := line.new(xLeft, slPrice, xRight, slPrice, color=colStop, width=2, extend=extMode)
            lbSl := label.new(xRight, slPrice, "STOP LOSS · " + str.tostring(slPrice, format.mintick) + " (-1R)", style=label.style_label_left, color=colStop, textcolor=color.white, size=size.small)

        // 3. Target 1 Line & Reward Box
        if hasTp1
            if showBoxes
                bRew := box.new(xLeft, math.max(eMid, tp1Price), xRight, math.min(eMid, tp1Price), border_color=color.new(colTp1, 65), bgcolor=colRew)
            lTp1  := line.new(xLeft, tp1Price, xRight, tp1Price, color=colTp1, width=2, extend=extMode)
            lbTp1 := label.new(xRight, tp1Price, "TP1 · " + str.tostring(tp1Price, format.mintick) + " (+" + r1Text + "R)", style=label.style_label_left, color=colTp1, textcolor=color.black, size=size.small)

        // 4. Target 2 Line (if provided)
        if hasTp2
            lTp2  := line.new(xLeft, tp2Price, xRight, tp2Price, color=colTp2, width=2, style=line.style_dotted, extend=extMode)
            lbTp2 := label.new(xRight, tp2Price, "TP2 · " + str.tostring(tp2Price, format.mintick) + " (+" + r2Text + "R)", style=label.style_label_left, color=colTp2, textcolor=color.black, size=size.small)

    // ── 5. On-Chart Diagnostic & Confirmation HUD ───────────────────────────
    if showHud
        if not valid or not hasEntry
            table.cell(hud, 0, 0, "⚠ MANNA LEVELS · INVALID CODE", text_color=color.white, bgcolor=colStop, text_size=size.small)
            table.cell(hud, 0, 1, "Click 'TV Plot' (not 'Copy') on a Manna card & paste into Indicator Settings", text_color=color.white, bgcolor=colBg, text_size=size.tiny)
        else if not priceInRange
            table.cell(hud, 0, 0, "⚠ WRONG CHART · CODE IS FOR " + symText + " " + biasText, text_color=color.black, bgcolor=colWarn, text_size=size.small)
            table.cell(hud, 0, 1, "Signal Entry " + str.tostring(eMid) + " vs Chart " + str.tostring(close, format.mintick) + " — Switch chart to " + symText, text_color=color.white, bgcolor=colBg, text_size=size.tiny)
        else
            hdr = "MANNA · " + symText + " " + biasText + " · " + deskText + (idText != "" ? " (" + idText + ")" : "")
            sub = "Entry " + str.tostring(eMid, format.mintick) + (hasSl ? " · SL " + str.tostring(slPrice, format.mintick) : "") + (hasTp1 ? " · TP1 " + str.tostring(tp1Price, format.mintick) : "") + (hasTp2 ? " · TP2 " + str.tostring(tp2Price, format.mintick) : "")
            table.cell(hud, 0, 0, hdr, text_color=color.black, bgcolor=colGold, text_size=size.small)
            table.cell(hud, 0, 1, sub, text_color=color.white, bgcolor=colBg, text_size=size.tiny)
    else
        table.clear(hud, 0, 0, 0, 1)
`;
}

export const MANNA_TRADINGVIEW_PINE_SCRIPT_V5 = buildMannaTradingViewPineScript();

const TV_SYMBOL_MAP: Record<string, string> = {
  ES: 'CME_MINI:ES1!',
  NQ: 'CME_MINI:NQ1!',
  YM: 'CBOT_MINI:YM1!',
  RTY: 'CME_MINI:RTY1!',
  NKD: 'CME:NKD1!',
  GC: 'COMEX:GC1!',
  SI: 'COMEX:SI1!',
  HG: 'COMEX:HG1!',
  PL: 'NYMEX:PL1!',
  PA: 'NYMEX:PA1!',
  CL: 'NYMEX:CL1!',
  BZ: 'NYMEX:BZ1!',
  NG: 'NYMEX:NG1!',
  ZN: 'CBOT:ZN1!',
  ZB: 'CBOT:ZB1!',
  ZC: 'CBOT:ZC1!',
  ZS: 'CBOT:ZS1!',
  ZW: 'CBOT:ZW1!',
  'XAU/USD': 'OANDA:XAUUSD',
  'XAG/USD': 'OANDA:XAGUSD',
};

/**
 * Builds a direct TradingView chart URL opened to the exact symbol & entry timeframe.
 * Note: TradingView's public chart URL supports symbol & interval (it does not support injecting
 * custom horizontal price lines via query parameters).
 */
export function getTradingViewChartUrl(setup: EdgeSetup, intervalOverride?: string): string {
  const raw = (setup.instrument || '').trim().toUpperCase();
  const deskMeta = getSetupDeskMeta(setup);
  const interval = intervalOverride || deskMeta.tvInterval;

  let tvSymbol = TV_SYMBOL_MAP[raw];
  if (!tvSymbol) {
    if (raw.includes('/')) {
      const compact = raw.replace('/', '');
      if (/^(BTC|ETH|SOL|XRP|DOGE|ADA|AVAX|LINK|LTC|SUI)/.test(compact)) {
        tvSymbol = `COINBASE:${compact}`;
      } else {
        tvSymbol = `FX:${compact}`;
      }
    } else {
      tvSymbol = raw;
    }
  }

  const params = new URLSearchParams({
    symbol: tvSymbol,
    interval,
  });
  return `https://www.tradingview.com/chart/?${params.toString()}`;
}

/**
 * Copies text to clipboard using the Async Clipboard API with a safe execCommand fallback.
 */
export async function copyTextWithFallback(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy fallback
  }

  try {
    const previousFocus = document.activeElement as HTMLElement | null;
    const field = document.createElement('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    field.style.cssText = 'position:fixed;inset-block-start:0;inset-inline-start:0;opacity:0;pointer-events:none;';
    document.body.appendChild(field);
    field.select();
    const ok = document.execCommand('copy');
    field.remove();
    previousFocus?.focus?.({ preventScroll: true });
    return ok;
  } catch {
    return false;
  }
}

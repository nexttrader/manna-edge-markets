import { Bias, Candle } from './types';

export interface ConvictionFactors {
    supportResistanceStrength: number;     // Weight: 20%
    structureAlignment: number;            // Weight: 20%
    volumeProfile: number;                 // Weight: 15%
    killzoneTiming?: number;               // Weight: 10%
    multiTimeframeAlignment?: number;      // Weight: 10%
    liquidityPoolMagnet?: number;          // Weight: 10%
    fvgDisbalance?: number;                // Weight: 5%
    relativeStrength?: number;             // Weight: 5%
    atrAlignment?: number;                 // Weight: 5%
    momentumConfluence?: number;           // Fallback modifier
    newsProximityModifier?: number;        // Penalty / Boost (-0.15 to +0.10)
}

export function computeConvictionScore(factors: ConvictionFactors): number {
    const kzTiming = factors.killzoneTiming !== undefined ? factors.killzoneTiming : 0.85;
    const mtfAlign = factors.multiTimeframeAlignment !== undefined ? factors.multiTimeframeAlignment : factors.structureAlignment;
    const liqMagnet = factors.liquidityPoolMagnet !== undefined ? factors.liquidityPoolMagnet : 0.80;
    const fvgScore = factors.fvgDisbalance !== undefined ? factors.fvgDisbalance : 0.80;
    const relStrength = factors.relativeStrength !== undefined ? factors.relativeStrength : 0.82;
    const atrScore = factors.atrAlignment !== undefined ? factors.atrAlignment : 0.85;
    const newsModifier = factors.newsProximityModifier !== undefined ? factors.newsProximityModifier : 0;

    const baseScore = 
        (factors.supportResistanceStrength * 0.20) +
        (factors.structureAlignment * 0.20) +
        (factors.volumeProfile * 0.15) +
        (kzTiming * 0.10) +
        (mtfAlign * 0.10) +
        (liqMagnet * 0.10) +
        (fvgScore * 0.05) +
        (relStrength * 0.05) +
        (atrScore * 0.05);
        
    const finalScore = (baseScore + newsModifier) * 100;
    return Number(Math.min(99.5, Math.max(65.0, finalScore)).toFixed(1));
}

export function computeKillzoneTimingScore(hourET: number, _minuteET: number = 0): number {
    // Peak opening window (London 02:00-03:00 ET, NY AM 08:00-09:00 ET, NY PM 13:00-14:00 ET)
    if (hourET === 2 || hourET === 8 || hourET === 13) return 0.98;
    // Core session window (London 03:00-05:00 ET, NY AM 09:00-11:00 ET)
    if ((hourET >= 3 && hourET < 5) || (hourET >= 9 && hourET < 11)) return 0.88;
    // Off-peak / late session
    return 0.75;
}

export function computeMultiTimeframeScore(candles1h: Candle[], candles15m: Candle[], bias: Bias): number {
    if (!candles1h || candles1h.length < 3) return 0.85;

    const recent1h = candles1h.slice(-6);
    const is1hBull = recent1h[recent1h.length - 1].close > recent1h[0].open;
    const is1hBear = recent1h[recent1h.length - 1].close < recent1h[0].open;

    const recent15m = candles15m.slice(-4);
    const is15mBull = recent15m[recent15m.length - 1].close > recent15m[0].open;
    const is15mBear = recent15m[recent15m.length - 1].close < recent15m[0].open;

    if (bias === 'long' && is1hBull && is15mBull) return 0.97;
    if (bias === 'short' && is1hBear && is15mBear) return 0.97;

    if ((bias === 'long' && is1hBull) || (bias === 'short' && is1hBear)) return 0.86;
    return 0.72;
}

export function computeLiquidityMagnetScore(candles15m: Candle[], tp1: number, bias: Bias): number {
    if (!candles15m || candles15m.length < 10) return 0.80;

    const recentHighs = candles15m.slice(-15).map(c => c.high);
    const recentLows = candles15m.slice(-15).map(c => c.low);

    if (bias === 'long') {
        // Look for Equal Highs (EQH) near TP1 target
        const nearHighs = recentHighs.filter(h => Math.abs(h - tp1) / tp1 <= 0.003);
        if (nearHighs.length >= 2) return 0.96;
    } else {
        // Look for Equal Lows (EQL) near TP1 target
        const nearLows = recentLows.filter(l => Math.abs(l - tp1) / tp1 <= 0.003);
        if (nearLows.length >= 2) return 0.96;
    }

    return 0.82;
}

export function computeFVGScore(candles15m: Candle[], bias: Bias): number {
    if (!candles15m || candles15m.length < 4) return 0.80;

    // Check last 3 candles for Fair Value Gap (imbalance)
    const len = candles15m.length;
    const c1 = candles15m[len - 3];
    const c3 = candles15m[len - 1];

    if (bias === 'long') {
        // Bullish FVG: Low of c3 > High of c1
        if (c3.low > c1.high) return 0.95;
    } else {
        // Bearish FVG: High of c3 < Low of c1
        if (c3.high < c1.low) return 0.95;
    }

    return 0.78;
}

export function computeRelativeStrengthScore(candles15m: Candle[], bias: Bias): number {
    if (!candles15m || candles15m.length < 3) return 0.82;

    const last = candles15m[candles15m.length - 1];
    const body = Math.abs(last.close - last.open);
    const range = last.high - last.low;

    if (range > 0 && body / range >= 0.6) {
        if ((bias === 'long' && last.close > last.open) || (bias === 'short' && last.close < last.open)) {
            return 0.94;
        }
    }
    return 0.81;
}

export function computeNewsProximityModifier(timestamp: Date = new Date()): number {
    const formatOptions: Intl.DateTimeFormatOptions = { 
        timeZone: 'America/New_York', 
        hour: '2-digit', 
        minute: '2-digit',
        hour12: false 
    };
    const formatter = new Intl.DateTimeFormat('en-US', formatOptions);
    const parts = formatter.formatToParts(timestamp);
    const hour = parseInt(parts.find(p => p.type === 'hour')?.value || '0', 10);
    const minute = parseInt(parts.find(p => p.type === 'minute')?.value || '0', 10);

    // Tier 1 High Impact Release Windows (08:30 ET NFP/CPI, 14:00 ET FOMC)
    // 30 mins BEFORE high impact news: -0.12 penalty
    if ((hour === 8 && minute >= 0 && minute < 30) || (hour === 13 && minute >= 30)) {
        return -0.12;
    }

    // 15-45 mins AFTER high impact news (Liquidity cleared): +0.06 boost
    if ((hour === 8 && minute >= 45) || (hour === 9 && minute <= 15) || (hour === 14 && minute >= 15 && minute <= 45)) {
        return 0.06;
    }

    return 0;
}

export function computeRMultiple(entry: number, target: number, stop: number, bias: Bias): number {
    const risk = Math.abs(entry - stop);
    if (risk === 0) return 0;
    
    const reward = bias === 'long' ? target - entry : entry - target;
    return Number((reward / risk).toFixed(2));
}

export function computeLiquidityScore(volume: number, avgVolume: number, spread: number): number {
    const volScore = Math.min(1, volume / (avgVolume || 1));
    return Math.min(100, Math.max(0, volScore * 100 - (spread * 10)));
}

export interface MannaSndConvictionParams {
    curveLocation: 'low' | 'high' | 'middle';
    trend15m: 'up' | 'down' | 'sideways';
    bias: Bias;
    instrument: string;
    market: 'futures' | 'forex';
    hourET: number;
    dayOfWeek?: string;
    formation?: string;
    tp1?: number;
    candles1h?: Candle[];
    candles15m?: Candle[];
    opposingZoneDistal?: number;
    now?: Date;
    tradingStyle?: 'SCALP' | 'INTRADAY' | 'SWING';
    trendStepMargin?: number;
    edgeAdrPct?: number | null;
    edgeTrendAligned?: boolean | null;
    edgeStyleScore?: number | null;
    assetPerfState?: 'strong' | 'normal' | 'underperforming' | 'recovering' | null;
}

export interface SignalEdgeQualityTags {
    prime_edge: boolean;
    low_range_warning: boolean;
    edge_adr_pct: number | null;
    edge_trend_aligned: boolean | null;
    edge_style_score: number | null;
    scalp_tier: 'standard' | 'high_risk';
    scalp_tier_reason: string | null;
}

export function isContinuationFormation(formation?: string | null): boolean {
    const f = String(formation || '').toLowerCase();
    return f.includes('drop-base-drop') || f.includes('rally-base-rally');
}

export function isReversalFormation(formation?: string | null): boolean {
    const f = String(formation || '').toLowerCase();
    return f.includes('drop-base-rally') || f.includes('rally-base-drop');
}

/**
 * Evaluates Prime Edge (active daily range + trend aligned), Low-Range Warning (dead day),
 * and Scalp Tier (High-Risk Scalps for weak reversal zones without strong Edge Finder backing).
 */
export function evaluateSignalEdgeQualityTags(params: {
    tradingStyle: 'SCALP' | 'INTRADAY' | 'SWING';
    bias: string;
    formation?: string | null;
    adrPct?: number | null;
    trendScore?: number | null;
    styleScore?: number | null;
}): SignalEdgeQualityTags {
    const dirSign = String(params.bias || 'long').toLowerCase() === 'short' ? -1 : 1;
    const adr = typeof params.adrPct === 'number' && Number.isFinite(params.adrPct) ? Number(params.adrPct.toFixed(1)) : null;
    const dirTrend = typeof params.trendScore === 'number' && Number.isFinite(params.trendScore) ? params.trendScore * dirSign : null;
    const dirStyle = typeof params.styleScore === 'number' && Number.isFinite(params.styleScore) ? Number((params.styleScore * dirSign).toFixed(2)) : null;
    const trendAligned = dirTrend !== null ? dirTrend > 0 : null;

    const prime_edge = Boolean(adr !== null && adr >= 65 && trendAligned === true);
    const low_range_warning = Boolean(adr !== null && adr < 35);

    let scalp_tier: 'standard' | 'high_risk' = 'standard';
    let scalp_tier_reason: string | null = null;

    if (params.tradingStyle === 'SCALP' && isReversalFormation(params.formation)) {
        const hasStrongBacking = adr !== null && adr >= 55 && dirStyle !== null && dirStyle >= 4.0;
        if (!hasStrongBacking) {
            scalp_tier = 'high_risk';
            scalp_tier_reason =
                'Reversal scalp without strong daily movement (ADR 55%+) and strong Scalp score (4.0+) — placed in High-Risk Scalps.';
        }
    }

    return {
        prime_edge,
        low_range_warning,
        edge_adr_pct: adr,
        edge_trend_aligned: trendAligned,
        edge_style_score: dirStyle,
        scalp_tier,
        scalp_tier_reason
    };
}

/**
 * Reweighted 100-Point Conviction Score calibrated directly to live Manna Edge Finder Pro outcomes.
 * Weights (total 100%):
 *  - 30% Edge Finder Alignment & Active Daily Range (ADR >= 65% + Trend Aligned = top tier)
 *  - 20% Zone Formation (Continuation DBD/RBR clearly above Reversal DBR/RBD)
 *  - 15% Entry-Chart Trend Clarity (aligned trend with strong step lead)
 *  - 15% Dynamic Asset Track Record (adapts automatically as assets heat up or cool off)
 *  - 10% Curve Location (buy discount / sell premium)
 *  - 10% Session Context (all sessions stay live — zero London or NY blocks)
 */
export function computeMannaSndConvictionScore(params: MannaSndConvictionParams): number {
    const {
        curveLocation,
        trend15m,
        bias,
        instrument,
        market,
        hourET,
        formation,
        tradingStyle = 'INTRADAY',
        trendStepMargin,
        edgeAdrPct,
        edgeTrendAligned,
        edgeStyleScore,
        assetPerfState
    } = params;
    const isForex = market === 'forex';

    // 1. Edge Finder Alignment & Active Daily Range (30% weight)
    let edgeScore = 0.80;
    const styleThreshold = tradingStyle === 'SWING' ? 1.5 : 4.0;
    const hasAdr = typeof edgeAdrPct === 'number' && Number.isFinite(edgeAdrPct);
    const hasStyle = typeof edgeStyleScore === 'number' && Number.isFinite(edgeStyleScore);
    if (hasAdr && edgeAdrPct! >= 65 && edgeTrendAligned === true) {
        edgeScore = 0.98; // Prime Edge: active moving day + trend agrees
    } else if (hasAdr && edgeAdrPct! < 35) {
        edgeScore = 0.62; // Quiet/dead market day (<35% daily range)
    } else if (hasStyle && edgeStyleScore! >= styleThreshold && edgeTrendAligned !== false) {
        edgeScore = 0.90;
    } else if (edgeTrendAligned === true) {
        edgeScore = 0.85;
    } else if (edgeTrendAligned === false || (hasStyle && edgeStyleScore! < 0)) {
        edgeScore = 0.60;
    }

    // 2. Zone Formation — Calibrated to verified historical outcomes (20% weight)
    let formationScore = 0.80;
    if (formation === 'Drop-Base-Drop') {
        formationScore = 0.97;
    } else if (formation === 'Rally-Base-Rally') {
        // RBR lost -31.27R combined across Intraday/Scalp/Swing (and HTF DBD enforces opposing-demand break while RBR does not)
        formationScore = 0.72;
    } else if (isReversalFormation(formation)) {
        // Reversal zones scored below DBD until HTF symmetry & regime calibration complete
        formationScore = tradingStyle === 'SCALP' ? 0.64 : 0.70;
    }

    // 3. Entry-Chart Trend Clarity (15% weight)
    const trendMatches = (bias === 'long' && trend15m === 'up') || (bias === 'short' && trend15m === 'down');
    let trendScore = 0.75;
    if (trend15m === 'sideways') {
        trendScore = 0.48;
    } else if (trendMatches) {
        const margin = typeof trendStepMargin === 'number' ? trendStepMargin : 2;
        trendScore = margin >= 4 ? 0.96 : 0.89;
    } else {
        trendScore = 0.66;
    }

    // 4. Dynamic Asset Track Record (15% weight — adapts automatically, never blocks any asset)
    let assetScore = isForex ? 0.86 : 0.80;
    if (assetPerfState === 'strong') {
        assetScore = 0.96;
    } else if (assetPerfState === 'recovering') {
        assetScore = 0.88; // Rebounding automatically as asset performs again
    } else if (assetPerfState === 'underperforming') {
        assetScore = 0.64; // Lower conviction while in a slump
    } else if (isForex) {
        // Fallback baseline until enough rolling trades accumulate
        const upper = instrument.toUpperCase();
        if (['AUD/USD', 'EUR/JPY', 'EUR/USD', 'USD/JPY', 'GBP/USD'].includes(upper)) assetScore = 0.89;
        else if (['EUR/GBP', 'GBP/JPY'].includes(upper)) assetScore = 0.76;
    } else {
        const upper = instrument.toUpperCase();
        if (['SI', 'CL', 'ZN'].includes(upper)) assetScore = 0.84;
    }

    // 5. Curve Location (10% weight)
    let curveScore = 0.82;
    if ((bias === 'long' && curveLocation === 'low') || (bias === 'short' && curveLocation === 'high')) {
        curveScore = 0.93;
    } else if (curveLocation === 'middle') {
        curveScore = 0.82;
    } else {
        curveScore = 0.72;
    }

    // 6. Session Context (10% weight — London & NY stay 100% live, gentle calibration only)
    let sessionScore = 0.84;
    if (hourET >= 12 && hourET <= 16) {
        sessionScore = 0.95; // NY Afternoon
    } else if (hourET >= 18 || hourET <= 1) {
        sessionScore = 0.90; // Asia
    } else if (hourET >= 8 && hourET <= 11) {
        sessionScore = 0.82; // NY Morning
    } else {
        sessionScore = 0.78; // London
    }

    const baseScore =
        (edgeScore * 0.30) +
        (formationScore * 0.20) +
        (trendScore * 0.15) +
        (assetScore * 0.15) +
        (curveScore * 0.10) +
        (sessionScore * 0.10);

    const finalScore = baseScore * 100;
    return Number(Math.min(99.5, Math.max(60.0, finalScore)).toFixed(1));
}

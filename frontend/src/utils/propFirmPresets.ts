export type PropMarket = 'futures' | 'forex';
export type DrawdownType = 'eod_trailing' | 'intraday_trailing' | 'static';
export type DailyLossType = 'soft_pause' | 'hard_breach' | 'none';
export type NewsRuleType = 'allow' | 'skip_5m' | 'skip_2m' | 'profit_cap_40';

export interface PropFirmRuleSet {
  id: string;
  firmName: string;
  programName: string;
  market: PropMarket;
  defaultAccountSize: number;
  accountSizes: number[];
  profitTargetPct: number;        // e.g. 6% ($3k on $50k)
  maxDrawdownPct: number;         // e.g. 4% ($2k on $50k)
  drawdownType: DrawdownType;
  /** Lock trailing drawdown once it reaches initial balance (+ optional buffer, e.g. $100 for Apex) */
  lockTrailingAtInitialBufferUsd?: number;
  dailyLossPct: number;           // 0 if none
  dailyLossType: DailyLossType;
  /** Max percentage of total profit allowed from a single trading day (0 = no cap) */
  consistencyMaxPct: number;
  /** Max open contracts simultaneously (Futures) or 0 for unlimited/custom */
  maxContractsMicro?: number;
  /** Auto-flatten Futures positions at 4:10 PM ET daily */
  requiresDailyFlatten410?: boolean;
  newsRuleEval: NewsRuleType;
  newsRuleFunded: NewsRuleType;
  minTradingDays: number;
  notes: string;
}

export interface InstrumentTradingSpec {
  symbol: string;
  market: PropMarket;
  microSymbol?: string;
  miniPointValue?: number;
  microPointValue?: number;
  tickSize?: number;
  /** Round-turn commission per MICRO contract (Futures) */
  microFeeRT?: number;
  /** Round-turn commission per MINI contract (Futures) */
  miniFeeRT?: number;
  /** Round-turn commission per standard 1.00 lot (Forex) */
  forexFeePerLotRT?: number;
  /** Typical spread in price units */
  typicalSpread: number;
  /** Extra adverse slippage in price units applied during CPI/NFP/FOMC news spikes */
  newsSlippagePrice: number;
  /** Normal stop-loss slippage in price units */
  normalStopSlippagePrice: number;
}

export const FUTURES_INSTRUMENT_SPECS: Record<string, InstrumentTradingSpec> = {
  NQ: {
    symbol: 'NQ',
    market: 'futures',
    microSymbol: 'MNQ',
    miniPointValue: 20,
    microPointValue: 2,
    tickSize: 0.25,
    microFeeRT: 1.24,
    miniFeeRT: 4.50,
    typicalSpread: 0.25,
    normalStopSlippagePrice: 0.50,  // 2 ticks
    newsSlippagePrice: 6.00,        // 24 ticks (~$12/MNQ)
  },
  ES: {
    symbol: 'ES',
    market: 'futures',
    microSymbol: 'MES',
    miniPointValue: 50,
    microPointValue: 5,
    tickSize: 0.25,
    microFeeRT: 1.24,
    miniFeeRT: 4.50,
    typicalSpread: 0.25,
    normalStopSlippagePrice: 0.25,  // 1 tick
    newsSlippagePrice: 2.50,        // 10 ticks (~$12.50/MES)
  },
  YM: {
    symbol: 'YM',
    market: 'futures',
    microSymbol: 'MYM',
    miniPointValue: 5,
    microPointValue: 0.5,
    tickSize: 1.0,
    microFeeRT: 1.24,
    miniFeeRT: 4.50,
    typicalSpread: 1.0,
    normalStopSlippagePrice: 2.0,   // 2 ticks
    newsSlippagePrice: 18.0,        // 18 ticks (~$9/MYM)
  },
  RTY: {
    symbol: 'RTY',
    market: 'futures',
    microSymbol: 'M2K',
    miniPointValue: 50,
    microPointValue: 5,
    tickSize: 0.1,
    microFeeRT: 1.24,
    miniFeeRT: 4.50,
    typicalSpread: 0.1,
    normalStopSlippagePrice: 0.2,   // 2 ticks
    newsSlippagePrice: 2.0,         // 20 ticks (~$10/M2K)
  },
  GC: {
    symbol: 'GC',
    market: 'futures',
    microSymbol: 'MGC',
    miniPointValue: 100,
    microPointValue: 10,
    tickSize: 0.1,
    microFeeRT: 1.64,
    miniFeeRT: 4.80,
    typicalSpread: 0.1,
    normalStopSlippagePrice: 0.2,   // 2 ticks
    newsSlippagePrice: 2.5,         // 25 ticks (~$25/MGC)
  },
  CL: {
    symbol: 'CL',
    market: 'futures',
    microSymbol: 'MCL',
    miniPointValue: 1000,
    microPointValue: 100,
    tickSize: 0.01,
    microFeeRT: 1.54,
    miniFeeRT: 4.80,
    typicalSpread: 0.01,
    normalStopSlippagePrice: 0.02,  // 2 ticks
    newsSlippagePrice: 0.15,        // 15 ticks (~$15/MCL)
  },
  SI: {
    symbol: 'SI',
    market: 'futures',
    microSymbol: 'SIL',
    miniPointValue: 5000,
    microPointValue: 1000,
    tickSize: 0.005,
    microFeeRT: 2.24,
    miniFeeRT: 5.10,
    typicalSpread: 0.005,
    normalStopSlippagePrice: 0.01,
    newsSlippagePrice: 0.06,
  },
};

export const FOREX_INSTRUMENT_SPECS: Record<string, InstrumentTradingSpec> = {
  'EUR/USD': {
    symbol: 'EUR/USD',
    market: 'forex',
    forexFeePerLotRT: 7.0,
    typicalSpread: 0.00008,         // 0.8 pip
    normalStopSlippagePrice: 0.00003,
    newsSlippagePrice: 0.00050,     // 5 pips
  },
  'GBP/USD': {
    symbol: 'GBP/USD',
    market: 'forex',
    forexFeePerLotRT: 7.0,
    typicalSpread: 0.00010,         // 1.0 pip
    normalStopSlippagePrice: 0.00004,
    newsSlippagePrice: 0.00060,     // 6 pips
  },
  'AUD/USD': {
    symbol: 'AUD/USD',
    market: 'forex',
    forexFeePerLotRT: 7.0,
    typicalSpread: 0.00010,         // 1.0 pip
    normalStopSlippagePrice: 0.00004,
    newsSlippagePrice: 0.00050,     // 5 pips
  },
  'USD/CAD': {
    symbol: 'USD/CAD',
    market: 'forex',
    forexFeePerLotRT: 7.0,
    typicalSpread: 0.00012,         // 1.2 pips
    normalStopSlippagePrice: 0.00004,
    newsSlippagePrice: 0.00060,     // 6 pips
  },
  'USD/JPY': {
    symbol: 'USD/JPY',
    market: 'forex',
    forexFeePerLotRT: 7.0,
    typicalSpread: 0.010,           // 1.0 pip
    normalStopSlippagePrice: 0.004,
    newsSlippagePrice: 0.060,       // 6 pips
  },
  'EUR/JPY': {
    symbol: 'EUR/JPY',
    market: 'forex',
    forexFeePerLotRT: 7.0,
    typicalSpread: 0.020,           // 2.0 pips
    normalStopSlippagePrice: 0.005,
    newsSlippagePrice: 0.070,       // 7 pips
  },
  'GBP/JPY': {
    symbol: 'GBP/JPY',
    market: 'forex',
    forexFeePerLotRT: 7.0,
    typicalSpread: 0.025,           // 2.5 pips
    normalStopSlippagePrice: 0.006,
    newsSlippagePrice: 0.090,       // 9 pips
  },
  'EUR/GBP': {
    symbol: 'EUR/GBP',
    market: 'forex',
    forexFeePerLotRT: 7.0,
    typicalSpread: 0.00015,         // 1.5 pips
    normalStopSlippagePrice: 0.00004,
    newsSlippagePrice: 0.00050,     // 5 pips
  },
};

export function getInstrumentSpec(instrument: string, market: PropMarket): InstrumentTradingSpec {
  const sym = (instrument || '').toUpperCase().replace('=F', '').trim();
  if (market === 'futures') {
    return (
      FUTURES_INSTRUMENT_SPECS[sym] || {
        symbol: sym,
        market: 'futures',
        microSymbol: `M${sym}`,
        miniPointValue: 20,
        microPointValue: 2,
        tickSize: 0.25,
        microFeeRT: 1.24,
        miniFeeRT: 4.50,
        typicalSpread: 0.25,
        normalStopSlippagePrice: 0.5,
        newsSlippagePrice: 4.0,
      }
    );
  }
  return (
    FOREX_INSTRUMENT_SPECS[sym] || {
      symbol: sym,
      market: 'forex',
      forexFeePerLotRT: 7.0,
      typicalSpread: sym.includes('JPY') ? 0.015 : 0.00012,
      normalStopSlippagePrice: sym.includes('JPY') ? 0.004 : 0.00003,
      newsSlippagePrice: sym.includes('JPY') ? 0.06 : 0.0005,
    }
  );
}

/**
 * Accurate USD value per 1.0 price-unit move per standard 1.00 Forex lot (100,000 units).
 * Fixes non-USD quote pairs: USD/CAD uses 100,000 / entry, EUR/GBP converts GBP -> USD (~1.27),
 * JPY pairs use 100,000 / entry.
 */
export function getForexUsdPerPriceUnitPerStdLot(instrument: string, entryPrice: number): number {
  const sym = (instrument || '').toUpperCase();
  const safeEntry = entryPrice > 0 ? entryPrice : 1;
  if (sym.endsWith('/USD')) return 100_000;
  if (sym.startsWith('USD/')) return 100_000 / safeEntry;
  if (sym.endsWith('/JPY')) {
    // Approx USD/JPY ~ 153 for cross-JPY quote conversion
    return 100_000 / 153;
  }
  if (sym.endsWith('/GBP')) {
    // Approx GBP/USD ~ 1.27 for EUR/GBP
    return 100_000 * 1.27;
  }
  if (sym.endsWith('/CAD')) return 100_000 / 1.40;
  if (sym.endsWith('/CHF')) return 100_000 / 0.89;
  return 100_000;
}

export const FUTURES_PROP_PRESETS: PropFirmRuleSet[] = [
  {
    id: 'topstep',
    firmName: 'Topstep',
    programName: 'Trading Combine / Express',
    market: 'futures',
    defaultAccountSize: 50000,
    accountSizes: [50000, 100000, 150000],
    profitTargetPct: 6,
    maxDrawdownPct: 4,
    drawdownType: 'eod_trailing',
    lockTrailingAtInitialBufferUsd: 0,
    dailyLossPct: 2,
    dailyLossType: 'soft_pause',
    consistencyMaxPct: 50,
    maxContractsMicro: 50,
    requiresDailyFlatten410: true,
    newsRuleEval: 'allow',
    newsRuleFunded: 'allow',
    minTradingDays: 2,
    notes: 'EOD trailing drawdown ($2K on $50K) locks at starting balance once reached. Soft daily loss lock ($1K on $50K). 50% consistency rule in Combine. Flatten by 4:10 PM ET.',
  },
  {
    id: 'apex',
    firmName: 'Apex Trader Funding',
    programName: 'PA / Evaluation',
    market: 'futures',
    defaultAccountSize: 50000,
    accountSizes: [25000, 50000, 100000, 150000],
    profitTargetPct: 6,
    maxDrawdownPct: 5,
    drawdownType: 'intraday_trailing',
    lockTrailingAtInitialBufferUsd: 100,
    dailyLossPct: 0,
    dailyLossType: 'none',
    consistencyMaxPct: 30,
    maxContractsMicro: 100,
    requiresDailyFlatten410: true,
    newsRuleEval: 'allow',
    newsRuleFunded: 'skip_5m',
    minTradingDays: 1,
    notes: 'Intraday trailing drawdown ($2.5K on $50K) locks at initial + $100. 30% payout consistency cap on funded PA accounts. Flatten before close.',
  },
  {
    id: 'tradeify',
    firmName: 'Tradeify',
    programName: 'Growth / Select',
    market: 'futures',
    defaultAccountSize: 50000,
    accountSizes: [50000, 100000, 150000],
    profitTargetPct: 6,
    maxDrawdownPct: 4,
    drawdownType: 'eod_trailing',
    lockTrailingAtInitialBufferUsd: 100,
    dailyLossPct: 2.5,
    dailyLossType: 'soft_pause',
    consistencyMaxPct: 35,
    maxContractsMicro: 50,
    requiresDailyFlatten410: true,
    newsRuleEval: 'allow',
    newsRuleFunded: 'allow',
    minTradingDays: 1,
    notes: 'EOD trailing drawdown ($2K on $50K). Soft daily loss limit ($1.25K on $50K). 35% consistency cap on funded payouts. Daily close flatten.',
  },
  {
    id: 'mffu',
    firmName: 'MyFundedFutures',
    programName: 'Builder / Rapid',
    market: 'futures',
    defaultAccountSize: 50000,
    accountSizes: [50000, 100000, 150000],
    profitTargetPct: 6,
    maxDrawdownPct: 4,
    drawdownType: 'eod_trailing',
    lockTrailingAtInitialBufferUsd: 100,
    dailyLossPct: 2,
    dailyLossType: 'soft_pause',
    consistencyMaxPct: 40,
    maxContractsMicro: 50,
    requiresDailyFlatten410: true,
    newsRuleEval: 'allow',
    newsRuleFunded: 'skip_2m',
    minTradingDays: 1,
    notes: 'EOD trailing drawdown ($2K on $50K). Soft daily pause ($1K on $50K). Daily flatten required.',
  },
  {
    id: 'futures_custom',
    firmName: 'Custom Futures Firm',
    programName: 'Custom Rules',
    market: 'futures',
    defaultAccountSize: 50000,
    accountSizes: [25000, 50000, 100000, 150000, 300000],
    profitTargetPct: 6,
    maxDrawdownPct: 4,
    drawdownType: 'eod_trailing',
    lockTrailingAtInitialBufferUsd: 0,
    dailyLossPct: 2,
    dailyLossType: 'soft_pause',
    consistencyMaxPct: 0,
    maxContractsMicro: 50,
    requiresDailyFlatten410: true,
    newsRuleEval: 'allow',
    newsRuleFunded: 'allow',
    minTradingDays: 1,
    notes: 'Set your own custom drawdown, daily loss, profit target, and news rules.',
  },
];

export const FOREX_PROP_PRESETS: PropFirmRuleSet[] = [
  {
    id: 'ftmo',
    firmName: 'FTMO',
    programName: '2-Step Standard',
    market: 'forex',
    defaultAccountSize: 50000,
    accountSizes: [10000, 25000, 50000, 100000, 200000],
    profitTargetPct: 10,
    maxDrawdownPct: 10,
    drawdownType: 'static',
    dailyLossPct: 5,
    dailyLossType: 'hard_breach',
    consistencyMaxPct: 0,
    newsRuleEval: 'allow',
    newsRuleFunded: 'skip_2m',
    minTradingDays: 4,
    notes: 'Static 10% max loss floor. Hard 5% daily loss limit (includes floating P&L). Funded Standard restricts ±2m around CPI/NFP/FOMC (Swing allows news).',
  },
  {
    id: 'fundednext',
    firmName: 'FundedNext',
    programName: 'Stellar 2-Step',
    market: 'forex',
    defaultAccountSize: 50000,
    accountSizes: [15000, 25000, 50000, 100000, 200000],
    profitTargetPct: 8,
    maxDrawdownPct: 10,
    drawdownType: 'static',
    dailyLossPct: 5,
    dailyLossType: 'hard_breach',
    consistencyMaxPct: 0,
    newsRuleEval: 'allow',
    newsRuleFunded: 'profit_cap_40',
    minTradingDays: 5,
    notes: 'Static 10% max loss, 5% daily loss. On Funded accounts, news-window trades (±5m CPI/NFP/FOMC) keep only 40% of profits but eat 100% of losses.',
  },
  {
    id: 'fundingpips',
    firmName: 'FundingPips',
    programName: '2-Step Standard / Master',
    market: 'forex',
    defaultAccountSize: 50000,
    accountSizes: [5000, 10000, 25000, 50000, 100000],
    profitTargetPct: 8,
    maxDrawdownPct: 10,
    drawdownType: 'static',
    dailyLossPct: 5,
    dailyLossType: 'hard_breach',
    consistencyMaxPct: 0,
    newsRuleEval: 'allow',
    newsRuleFunded: 'skip_5m',
    minTradingDays: 3,
    notes: 'Static 10% max loss, 5% daily loss. News allowed during evaluation; ±5m news blackout enforced on funded Master accounts.',
  },
  {
    id: 'the5ers',
    firmName: 'The5ers',
    programName: 'High Stakes',
    market: 'forex',
    defaultAccountSize: 60000,
    accountSizes: [5000, 20000, 60000, 100000],
    profitTargetPct: 8,
    maxDrawdownPct: 10,
    drawdownType: 'static',
    dailyLossPct: 5,
    dailyLossType: 'hard_breach',
    consistencyMaxPct: 0,
    newsRuleEval: 'allow',
    newsRuleFunded: 'allow',
    minTradingDays: 3,
    notes: 'Static 10% max loss, 5% daily loss (4% on select higher tiers). News trading and weekend holds permitted (no straddle brackets).',
  },
  {
    id: 'alpha_capital',
    firmName: 'Alpha Capital',
    programName: 'Pro / Swing',
    market: 'forex',
    defaultAccountSize: 50000,
    accountSizes: [10000, 25000, 50000, 100000, 200000],
    profitTargetPct: 8,
    maxDrawdownPct: 10,
    drawdownType: 'static',
    dailyLossPct: 5,
    dailyLossType: 'hard_breach',
    consistencyMaxPct: 0,
    newsRuleEval: 'allow',
    newsRuleFunded: 'skip_2m',
    minTradingDays: 3,
    notes: 'Static 10% max loss, 5% daily loss. Standard funded tier restricts ±2m around high-impact news releases.',
  },
  {
    id: 'forex_custom',
    firmName: 'Custom Forex Firm',
    programName: 'Custom Rules',
    market: 'forex',
    defaultAccountSize: 50000,
    accountSizes: [5000, 10000, 25000, 50000, 100000, 200000],
    profitTargetPct: 8,
    maxDrawdownPct: 10,
    drawdownType: 'static',
    dailyLossPct: 5,
    dailyLossType: 'hard_breach',
    consistencyMaxPct: 0,
    newsRuleEval: 'allow',
    newsRuleFunded: 'allow',
    minTradingDays: 1,
    notes: 'Set your own custom drawdown, daily loss, profit target, and news rules.',
  },
];

export function getPresetsByMarket(market: PropMarket): PropFirmRuleSet[] {
  return market === 'futures' ? FUTURES_PROP_PRESETS : FOREX_PROP_PRESETS;
}

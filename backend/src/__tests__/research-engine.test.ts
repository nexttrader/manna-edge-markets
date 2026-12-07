import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';

// Use isolated temp SQLite DB before importing database modules
const tmpDb = path.join(os.tmpdir(), `manna_research_engine_test_${Date.now()}.db`);
process.env.SQLITE_DB_PATH = tmpDb;
process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

import { queryDb } from '../db/database';
import type { Candle } from '../discovery/types';
import { EDGE_FINDER_ASSETS, type AssetEdgeScorecard } from '../edge-finder/edge-finder-service';
import {
  addTradingDays,
  getExchangeDayStatus,
  getInstrumentSessionSpec,
  getMostRecentCompletedTradingDate,
  getSessionCloseUtc,
  isSessionCompleted
} from '../edge-finder/market-calendars';
import {
  applyAuditedSnapshotCorrection,
  captureDailyEdgeFinderMatrixSnapshot,
  computeResearchSummaryRollup,
  enqueueSignalCreationVector,
  enqueueSignalExitVector,
  ensureResearchEngineTables,
  flushResearchWriteQueue,
  generateDailyDataQualityReport,
  getResearchSummaryOverview,
  MATRIX_EXPORT_COLUMNS,
  resetResearchEngineTablesFlagForTest,
  resolvePendingForwardReturns,
  streamDailyMatrixExport,
  streamResearchVectorsExport,
  validateExportDateRange
} from '../edge-finder/research-engine';

function makeDailyCandlesForDates(
  dates: string[],
  basePrice: number,
  stepPerDay: number,
  assetClass: 'forex' | 'futures' | 'crypto'
): Candle[] {
  const tzSuffix = assetClass === 'futures' ? 'T05:00:00.000Z' : 'T00:00:00.000Z';
  return dates.map((d, idx) => {
    const close = Number((basePrice + stepPerDay * idx).toFixed(5));
    return {
      open: close,
      high: Number((close * 1.005).toFixed(5)),
      low: Number((close * 0.995).toFixed(5)),
      close,
      volume: 1000,
      timestamp: `${d}${tzSuffix}`
    };
  });
}

function makeMockScorecard(
  overrides: Partial<AssetEdgeScorecard> & {
    instrument?: string;
    totalScore?: number;
    scalpScoreOverride?: number | null;
    intradayScoreOverride?: number | null;
    swingScoreOverride?: number | null;
    atr14Override?: number;
    cotSourceOverride?: 'CFTC_LIVE' | 'INSTITUTIONAL_MODEL';
  } = {}
): AssetEdgeScorecard {
  const instr = overrides.instrument || 'EUR/USD';
  const def = EDGE_FINDER_ASSETS.find((a) => a.instrument === instr) || EDGE_FINDER_ASSETS[0];
  const total = overrides.totalScore ?? 4.5;
  const scalp = overrides.scalpScoreOverride !== undefined ? overrides.scalpScoreOverride : total;
  const intra = overrides.intradayScoreOverride !== undefined ? overrides.intradayScoreOverride : total;
  const swing = overrides.swingScoreOverride !== undefined ? overrides.swingScoreOverride : total;
  const atr14 = overrides.atr14Override ?? 0.008;
  const currentPrice = overrides.currentPrice ?? 1.105;
  const cotSource = overrides.cotSourceOverride ?? 'CFTC_LIVE';

  return {
    instrument: def.instrument,
    displayName: def.displayName,
    assetClass: def.assetClass,
    category: def.category,
    baseCurrency: def.baseCurrency,
    quoteCurrency: def.quoteCurrency,
    currentPrice,
    dailyChangePct: 0.25,
    priceSource: overrides.priceSource ?? 'LIVE',
    totalScore: total,
    biasLabel: total >= 2 ? 'Buy' : total <= -2 ? 'Sell' : 'Neutral',
    timeframes: {
      SCALP: {
        horizon: 'SCALP', label: 'Scalper', executionTimeframes: 'M5/M15', holdDuration: '1h',
        score: scalp as any, biasLabel: 'Buy',
        confidencePct: 75, trendPrimary: 'Bullish', trendConfirm: 'Bullish', rsi: 58,
        adrUsedPct: 45, adrWarning: false, htfConfluence: 'ALIGNED', weightsSummary: '', actionNote: ''
      },
      INTRADAY: {
        horizon: 'INTRADAY', label: 'Intraday', executionTimeframes: 'H1/H4', holdDuration: '8h',
        score: intra as any, biasLabel: 'Buy',
        confidencePct: 80, trendPrimary: 'Bullish', trendConfirm: 'Bullish', rsi: 60,
        adrUsedPct: 45, adrWarning: false, htfConfluence: 'ALIGNED', weightsSummary: '', actionNote: ''
      },
      SWING: {
        horizon: 'SWING', label: 'Swing', executionTimeframes: 'D1/W1', holdDuration: '1w',
        score: swing as any, biasLabel: 'Buy',
        confidencePct: 82, trendPrimary: 'Bullish', trendConfirm: 'Bullish', rsi: 61,
        adrUsedPct: 45, adrWarning: false, htfConfluence: 'ALIGNED', weightsSummary: '', actionNote: ''
      }
    },
    timeframeConfluence: {
      allAligned: true,
      alignedCount: 3,
      summary: '3/3 ALIGNED',
      dominantBias: 'Buy'
    },
    cotScore: overrides.cotScore ?? 1.5,
    retailScore: overrides.retailScore ?? 1.0,
    seasonalityScore: 0.75,
    trendScore: overrides.trendScore ?? 1.25,
    fundamentalScore: 1.5,
    mannaFlowScore: 0.75,
    factors: [],
    tugOfWar: { baseLabel: def.baseCurrency, quoteLabel: def.quoteCurrency, rows: [] },
    technical: {
      ema5: currentPrice, ema20: currentPrice * 0.99, ema50: currentPrice * 0.98, rsi14: 60,
      rsi14M15: 58, rsi14H1: 60, rsi14H4: 61,
      atr14, atrPct: Number(((atr14 / currentPrice) * 100).toFixed(2)),
      high30d: currentPrice * 1.02, low30d: currentPrice * 0.98,
      trendDirection: 'Bullish', distanceFromEma20Pct: 0.9,
      dayRangePctOfAtr: 48, volatilityPercentile30d: 55,
      return1hPct: 0.1, return4hPct: 0.25, return5dPct: 0.8, return20dPct: 1.5,
      intradaySource: overrides.technical?.intradaySource ?? 'LIVE_15M_H1_H4',
      mtfAlignment: { m15: 'Bullish', h1: 'Bullish', h4: 'Bullish', d5: 'Bullish', d20: 'Bullish', d50: 'Bullish', monthly: 'Flat', alignedCount: 6 }
    },
    cot: {
      instrument: def.instrument, cftcCode: def.cftcCode, contractName: def.contractName, reportDate: '2026-12-01',
      source: cotSource, nonCommercialLong: 200000, nonCommercialShort: 120000, nonCommercialNet: 80000,
      commercialLong: 100000, commercialShort: 180000, commercialNet: -80000, commercialLongPct: 35,
      netChangeWoW: 5000, longPct: 62.5, shortPct: 37.5, openInterest: 600000,
      cotIndex52w: 78.4, cotZScore52w: 1.32, extremeFlag: 'NONE', sentimentLabel: 'Bullish', cotScore: 1, history12w: []
    },
    retailSentiment: {
      instrument: def.instrument, longPct: 38.0, shortPct: 62.0, contrarianBias: 'Bullish',
      crowdedWarning: false, sentimentScore: 1,
      source: cotSource === 'CFTC_LIVE' ? 'CFTC Non-Reportable (Small Speculators Live)' : 'CFTC Non-Reportable (Unavailable)'
    },
    seasonality: {
      instrument: def.instrument, currentMonthIndex: 11,
      currentMonthAvgReturn: 0.6, currentMonthWinRate: 60, seasonalityScore: 1,
      monthlyReturns10Y: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 0.5, 0.6],
      monthlyWinRate10Y: [55, 55, 55, 55, 55, 55, 55, 55, 55, 55, 55, 60],
      nextMonthAvgReturn: 0.2, seasonalityBias: 'Bullish', bestKillzone: 'NY_AM', killzoneAffinityNotes: ''
    },
    killzoneAlignment: { activeSetupCount: 1, direction: 'LONG', killzone: 'NY_AM', maxConviction: 85, alignmentStatus: 'ALIGNED', activeSetupIds: ['s1'] },
    historicalSeries: []
  };
}

async function run() {
  resetResearchEngineTablesFlagForTest();
  await ensureResearchEngineTables();

  // ── 1. Exchange Calendar, DST, Weekend & Holiday Verification ───────────────
  assert.strictEqual(EDGE_FINDER_ASSETS.length, 56, 'Must monitor all 56 EdgeFinder instruments');

  // Verify every single one of the 56 instruments maps cleanly to an exchange session
  const sessionCounts = new Map<string, number>();
  for (const a of EDGE_FINDER_ASSETS) {
    const spec = getInstrumentSessionSpec(a.instrument, a.assetClass);
    assert.strictEqual(spec.assetClass, a.assetClass, `Asset class mismatch for ${a.instrument}`);
    sessionCounts.set(spec.marketSession, (sessionCounts.get(spec.marketSession) || 0) + 1);
  }
  assert.strictEqual(sessionCounts.get('FX_NY_CLOSE'), 28, '28 Forex instruments -> FX_NY_CLOSE');
  assert.strictEqual(sessionCounts.get('CRYPTO_UTC_CLOSE'), 10, '10 Crypto instruments -> CRYPTO_UTC_CLOSE');
  assert.strictEqual(sessionCounts.get('CBOT_GRAINS_CLOSE'), 3, '3 CBOT Grain futures -> CBOT_GRAINS_CLOSE');
  assert.strictEqual(sessionCounts.get('CME_EQUITY_CLOSE'), 4, '4 CME Equity futures -> CME_EQUITY_CLOSE');
  assert.strictEqual(sessionCounts.get('CBOT_EQUITY_CLOSE'), 1, 'YM -> CBOT_EQUITY_CLOSE');
  assert.strictEqual(sessionCounts.get('CBOT_RATES_CLOSE'), 2, 'ZN/ZB -> CBOT_RATES_CLOSE');
  assert.strictEqual(sessionCounts.get('COMEX_METALS_CLOSE'), 3, 'GC/SI/HG -> COMEX_METALS_CLOSE');
  assert.strictEqual(sessionCounts.get('NYMEX_METALS_CLOSE'), 2, 'PL/PA -> NYMEX_METALS_CLOSE');
  assert.strictEqual(sessionCounts.get('NYMEX_ENERGY_CLOSE'), 3, 'CL/BZ/NG -> NYMEX_ENERGY_CLOSE');

  // DST Spring Forward (2026-03-08) & Fall Back (2026-11-01)
  const fxSpec = getInstrumentSessionSpec('EUR/USD', 'forex');
  const esSpec = getInstrumentSessionSpec('ES', 'futures');
  const zcSpec = getInstrumentSessionSpec('ZC', 'futures');
  const btcSpec = getInstrumentSessionSpec('BTC/USD', 'crypto');

  assert.strictEqual(getSessionCloseUtc(fxSpec, '2026-03-06')?.toISOString(), '2026-03-06T22:00:00.000Z', 'EST NY 17:00 = 22:00 UTC');
  assert.strictEqual(getSessionCloseUtc(fxSpec, '2026-03-09')?.toISOString(), '2026-03-09T21:00:00.000Z', 'EDT NY 17:00 = 21:00 UTC');
  assert.strictEqual(getSessionCloseUtc(fxSpec, '2026-10-30')?.toISOString(), '2026-10-30T21:00:00.000Z', 'EDT NY 17:00 = 21:00 UTC');
  assert.strictEqual(getSessionCloseUtc(fxSpec, '2026-11-02')?.toISOString(), '2026-11-02T22:00:00.000Z', 'EST NY 17:00 = 22:00 UTC');

  assert.strictEqual(getSessionCloseUtc(esSpec, '2026-03-06')?.toISOString(), '2026-03-06T22:00:00.000Z', 'CST Chicago 16:00 = 22:00 UTC');
  assert.strictEqual(getSessionCloseUtc(esSpec, '2026-03-09')?.toISOString(), '2026-03-09T21:00:00.000Z', 'CDT Chicago 16:00 = 21:00 UTC');
  assert.strictEqual(getSessionCloseUtc(zcSpec, '2026-03-06')?.toISOString(), '2026-03-06T19:20:00.000Z', 'CST CBOT Grains 13:20 = 19:20 UTC');
  assert.strictEqual(getSessionCloseUtc(zcSpec, '2026-03-09')?.toISOString(), '2026-03-09T18:20:00.000Z', 'CDT CBOT Grains 13:20 = 18:20 UTC');
  assert.strictEqual(getSessionCloseUtc(btcSpec, '2026-12-06')?.toISOString(), '2026-12-07T00:00:00.000Z', 'Crypto UTC close = next day 00:00Z');

  // Weekends & Holidays
  assert.strictEqual(getExchangeDayStatus(fxSpec, '2026-12-05').isTradingDay, false, 'FX closed Saturday');
  assert.strictEqual(getExchangeDayStatus(esSpec, '2026-12-06').isTradingDay, false, 'Futures closed Sunday');
  assert.strictEqual(getExchangeDayStatus(btcSpec, '2026-12-05').isTradingDay, true, 'Crypto open Saturday');
  assert.strictEqual(getExchangeDayStatus(btcSpec, '2026-12-06').isTradingDay, true, 'Crypto open Sunday');

  // Thanksgiving 2026-11-26: CME/CBOT/COMEX/NYMEX futures have no official daily settlement (holiday closure),
  // Day After Thanksgiving 2026-11-27 is an early-close settlement day; FX & Crypto remain open on Thanksgiving!
  const zcThxg = getExchangeDayStatus(zcSpec, '2026-11-26');
  assert.strictEqual(zcThxg.isTradingDay, false, 'CBOT Grains closed on Thanksgiving');
  assert.strictEqual(zcThxg.reason, 'exchange_holiday');
  const esThxg = getExchangeDayStatus(esSpec, '2026-11-26');
  assert.strictEqual(esThxg.isTradingDay, false, 'CME ES has no official daily settlement on Thanksgiving');
  assert.strictEqual(esThxg.reason, 'exchange_holiday');
  const esBlackFri = getExchangeDayStatus(esSpec, '2026-11-27');
  assert.strictEqual(esBlackFri.isTradingDay, true, 'CME ES trades Day After Thanksgiving');
  assert.strictEqual(esBlackFri.isEarlyClose, true);
  assert.strictEqual(esBlackFri.closeHour, 12);
  assert.strictEqual(getExchangeDayStatus(fxSpec, '2026-11-26').isTradingDay, true, 'Global Spot FX trades on US Thanksgiving');
  assert.strictEqual(getExchangeDayStatus(btcSpec, '2026-11-26').isTradingDay, true, 'Crypto trades on Thanksgiving');

  // Christmas 2026-12-25 (Fri) & Good Friday 2026-04-03 (Fri): FX + All Futures closed, Crypto open
  assert.strictEqual(getExchangeDayStatus(fxSpec, '2026-12-25').isTradingDay, false, 'FX closed Christmas');
  assert.strictEqual(getExchangeDayStatus(esSpec, '2026-12-25').isTradingDay, false, 'CME closed Christmas');
  assert.strictEqual(getExchangeDayStatus(zcSpec, '2026-04-03').isTradingDay, false, 'CBOT closed Good Friday');
  assert.strictEqual(getExchangeDayStatus(btcSpec, '2026-12-25').isTradingDay, true, 'Crypto open Christmas');

  // Trading-day arithmetic (skipping weekends & holidays)
  assert.strictEqual(addTradingDays(fxSpec, '2026-12-04', 1), '2026-12-07', 'FX Fri + 1 trading day = Mon');
  assert.strictEqual(addTradingDays(btcSpec, '2026-12-04', 1), '2026-12-05', 'Crypto Fri + 1 trading day = Sat');
  assert.strictEqual(addTradingDays(zcSpec, '2026-11-25', 1), '2026-11-27', 'CBOT Grains Wed before Thanksgiving + 1 = Fri');
  assert.strictEqual(addTradingDays(fxSpec, '2026-12-24', 1), '2026-12-28', 'FX Thu Dec 24 + 1 skips Christmas Fri + Weekend -> Mon Dec 28');

  // Session completion check: at Mon 2026-12-07 15:00 ET (20:00Z), CBOT Grains (closed 19:20Z+10m=19:30Z) is DONE, NY FX (closes 22:00Z) is NOT
  const mon1500Et = new Date('2026-12-07T20:00:00.000Z');
  assert.strictEqual(isSessionCompleted(zcSpec, '2026-12-07', mon1500Et), true, 'CBOT Grains closed before 15:00 ET');
  assert.strictEqual(isSessionCompleted(fxSpec, '2026-12-07', mon1500Et), false, 'NY FX not closed at 15:00 ET');
  assert.strictEqual(getMostRecentCompletedTradingDate(fxSpec, mon1500Et).snapshotDate, '2026-12-04', 'Before NY close on Mon, most recent FX close is Fri');

  // ── 2. Signal Vector Capture (preserved existing functionality) ───────────
  const scCreate = makeMockScorecard({ instrument: 'EUR/USD', totalScore: 5.0, cotScore: 1.5, retailScore: 1.0, trendScore: 1.25 });
  const scExitFlipped = makeMockScorecard({ instrument: 'EUR/USD', totalScore: -3.5, cotScore: -1.5, retailScore: -1.0, trendScore: -1.25 });

  enqueueSignalCreationVector({
    setupId: 'sig_win_1', sourceTable: 'forex_edge_setups', instrument: 'EUR/USD', market: 'forex',
    tradingStyle: 'INTRADAY', strategyId: 'manna_snd', bias: 'long', killzoneOrigin: 'NY_AM',
    createdAt: '2026-12-03T13:30:00.000Z', convictionScore: 84, rMultiple1: 2.0, rMultiple2: 3.0,
    metadata: JSON.stringify({ atr14: 0.008, curveLocation: 'low', formation: 'Drop-Base-Rally', trend15m: 'up', entry_matrix_rank: 2, entry_priority_score: 91.5 }),
    scorecard: scCreate
  });
  enqueueSignalCreationVector({
    setupId: 'sig_exp_1', sourceTable: 'forex_edge_setups', instrument: 'EUR/USD', market: 'forex',
    tradingStyle: 'INTRADAY', strategyId: 'manna_snd', bias: 'long', killzoneOrigin: 'LONDON',
    createdAt: '2026-12-03T08:00:00.000Z', convictionScore: 76, scorecard: scCreate
  });
  assert.strictEqual(await flushResearchWriteQueue(), 2);

  enqueueSignalExitVector({
    setupId: 'sig_win_1', instrument: 'EUR/USD', bias: 'long', exitState: 'resolved', exitReason: 'tp1_hit',
    exitAt: '2026-12-03T16:00:00.000Z', realizedR: 1.6, mae: -0.25, mfe: 2.1, barsHeld: 10, durationMin: 150, scorecard: scCreate
  });
  enqueueSignalExitVector({
    setupId: 'sig_exp_1', instrument: 'EUR/USD', bias: 'long', exitState: 'invalidated', exitReason: 'expired',
    exitAt: '2026-12-03T12:00:00.000Z', scorecard: scExitFlipped
  });
  assert.strictEqual(await flushResearchWriteQueue(), 2);

  const vecRows = await queryDb<any>(`SELECT * FROM signal_research_vectors ORDER BY setup_id ASC`);
  assert.strictEqual(vecRows.find((r) => r.setup_id === 'sig_exp_1').bias_flipped, 1);
  assert.strictEqual(vecRows.find((r) => r.setup_id === 'sig_win_1').realized_r, 1.6);

  // ── 3. Full 56-Instrument Completed Session Capture + Weekend Guard ───────
  // Build 20 trading days of completed daily candles for ALL 56 instruments
  const fxDates = [
    '2026-11-11','2026-11-12','2026-11-13','2026-11-16','2026-11-17','2026-11-18','2026-11-19','2026-11-20',
    '2026-11-23','2026-11-24','2026-11-25','2026-11-26','2026-11-27','2026-11-30','2026-12-01','2026-12-02',
    '2026-12-03','2026-12-04','2026-12-07','2026-12-08','2026-12-09','2026-12-10','2026-12-11','2026-12-14',
    '2026-12-15','2026-12-16','2026-12-17','2026-12-18'
  ];
  const cryptoDates: string[] = [];
  for (let d = 11; d <= 30; d++) cryptoDates.push(`2026-11-${String(d).padStart(2, '0')}`);
  for (let d = 1; d <= 18; d++) cryptoDates.push(`2026-12-${String(d).padStart(2, '0')}`);

  const all56Scorecards: AssetEdgeScorecard[] = [];
  const all56Candles: Record<string, Candle[]> = {};
  const all56Prov: Record<string, Partial<any>> = {};

  for (let i = 0; i < EDGE_FINDER_ASSETS.length; i++) {
    const a = EDGE_FINDER_ASSETS[i];
    const baseP = a.assetClass === 'forex' ? 1.1 : a.assetClass === 'futures' ? 100 : 1000;
    const atr = a.assetClass === 'forex' ? 0.01 : a.assetClass === 'futures' ? 2.0 : 50.0;
    const dates = a.assetClass === 'crypto' ? cryptoDates : fxDates;
    all56Candles[a.instrument] = makeDailyCandlesForDates(dates, baseP, atr * 0.5, a.assetClass);
    const dec4Close = all56Candles[a.instrument].find((c) => c.timestamp.startsWith('2026-12-04'))!.close;
    all56Scorecards.push(
      makeMockScorecard({
        instrument: a.instrument,
        currentPrice: dec4Close,
        atr14Override: atr,
        totalScore: 4.5,
        scalpScoreOverride: 2.25,
        intradayScoreOverride: 3.1
      })
    );
    all56Prov[a.instrument] = {
      dailyFetchedAt: '2026-12-05T00:15:00.000Z',
      dailyIsLive: true,
      intradayFetchedAt: '2026-12-05T00:15:00.000Z',
      intradayIsLive: true,
      cotFetchedAt: '2026-12-05T00:10:00.000Z',
      seasonalityHasLiveData: true,
      macroSource: 'LIVE_BIS_WORLDBANK'
    };
  }

  // Capture ALL 56 assets for completed Fri 2026-12-04 at Sat 2026-12-05 00:20Z (all 56 sessions closed!)
  const snapAll56 = await captureDailyEdgeFinderMatrixSnapshot({
    snapshotDate: '2026-12-04',
    now: new Date('2026-12-05T00:20:00.000Z'),
    scorecards: all56Scorecards,
    dailyCandlesByInstrument: all56Candles,
    provenanceByInstrument: all56Prov,
    resolveForwardReturns: false
  });
  assert.strictEqual(snapAll56.assetsMonitored, 56, 'All 56 instruments monitored');
  assert.strictEqual(snapAll56.assetsCaptured, 56, 'All 56 instruments captured for 2026-12-04');
  assert.strictEqual(snapAll56.assetsUnavailableRecorded, 0, 'Zero unavailable on clean 56-asset run');
  assert.strictEqual(snapAll56.assetsClosedSkipped, 0);

  // Verify Data-Quality Report for 2026-12-04 is 100% validation-ready
  const dqDec4 = await generateDailyDataQualityReport({
    reportDate: '2026-12-04',
    now: new Date('2026-12-05T00:25:00.000Z'),
    persist: true
  });
  assert.strictEqual(dqDec4.totalMonitored, 56);
  assert.strictEqual(dqDec4.totalRecorded, 56);
  assert.strictEqual(dqDec4.validCount, 56);
  assert.strictEqual(dqDec4.validationReady, true, 'Clean 56-asset snapshot must be validationReady');

  // Weekend capture on Saturday 2026-12-05 (evaluated Sun 2026-12-06 00:15Z):
  // ONLY the 10 Crypto assets should capture; all 46 Forex+Futures must be skipped as weekend-closed!
  const provSat: Record<string, Partial<any>> = {};
  for (const a of EDGE_FINDER_ASSETS) {
    provSat[a.instrument] = { ...all56Prov[a.instrument], dailyFetchedAt: '2026-12-06T00:10:00.000Z' };
  }
  const snapSat = await captureDailyEdgeFinderMatrixSnapshot({
    snapshotDate: '2026-12-05',
    now: new Date('2026-12-06T00:15:00.000Z'),
    scorecards: all56Scorecards,
    dailyCandlesByInstrument: all56Candles,
    provenanceByInstrument: provSat,
    resolveForwardReturns: true
  });
  assert.strictEqual(snapSat.assetsCaptured, 10, 'Only 10 crypto assets trade on Saturday');
  assert.strictEqual(snapSat.assetsClosedSkipped, 46, 'All 28 FX + 18 Futures closed on Saturday');
  assert.strictEqual(snapSat.forwardBackfilled, 10, 'Only 10 crypto assets resolve fwd_1d on Saturday');

  // Confirm EUR/USD 2026-12-04 fwd_1d is STILL pending on Sunday (target date is Mon 2026-12-07!)
  const eurDec4BeforeMon = (await queryDb<any>(
    `SELECT * FROM edge_finder_daily_snapshots WHERE snapshot_date = '2026-12-04' AND instrument = 'EUR/USD'`
  ))[0];
  assert.strictEqual(eurDec4BeforeMon.fwd_1d_status, 'pending', 'FX fwd_1d must stay pending over weekend');
  assert.strictEqual(eurDec4BeforeMon.fwd_1d_atr, null, 'Pending fwd_1d_atr must stay NULL, never 0');
  assert.strictEqual(eurDec4BeforeMon.fwd_1d_pct, null, 'Pending fwd_1d_pct must stay NULL, never 0');
  assert.strictEqual(eurDec4BeforeMon.fwd_1d_target_date, '2026-12-07');
  assert.strictEqual(eurDec4BeforeMon.fwd_3d_target_date, '2026-12-09');
  assert.strictEqual(eurDec4BeforeMon.fwd_5d_target_date, '2026-12-11');
  assert.strictEqual(eurDec4BeforeMon.fwd_10d_target_date, '2026-12-18');
  assert.strictEqual(eurDec4BeforeMon.total_score, eurDec4BeforeMon.swing_score, 'total_score === swing_score preserved');
  assert.strictEqual(eurDec4BeforeMon.scalp_score, 2.25, 'scalp_score independent');
  assert.strictEqual(eurDec4BeforeMon.intraday_score, 3.1, 'intraday_score independent');

  // Confirm BTC/USD 2026-12-04 fwd_1d WAS resolved on Saturday (target date 2026-12-05, step = +0.5 ATR)
  const btcDec4 = (await queryDb<any>(
    `SELECT * FROM edge_finder_daily_snapshots WHERE snapshot_date = '2026-12-04' AND instrument = 'BTC/USD'`
  ))[0];
  assert.strictEqual(btcDec4.fwd_1d_status, 'verified', 'Crypto fwd_1d resolves on Saturday');
  assert.strictEqual(btcDec4.fwd_1d_target_date, '2026-12-05');
  assert.strictEqual(btcDec4.fwd_1d_atr, 0.5, 'Crypto +0.5 ATR forward move exact');
  assert.ok(btcDec4.fwd_1d_pct > 0, 'Crypto positive % forward return preserved');
  assert.ok(btcDec4.fwd_1d_locked_at, 'Crypto fwd_1d locked timestamp set');

  // ── 4. Forward Performance Verification Across 1d, 3d, 5d, 10d Trading Days ──
  // Advance clock to Sat 2026-12-19 01:00Z (after Fri 2026-12-18 close = +10 trading days from 2026-12-04 for FX/Futures!)
  const fwdRes = await resolvePendingForwardReturns({
    now: new Date('2026-12-19T01:00:00.000Z'),
    dailyCandlesByInstrument: all56Candles
  });
  assert.ok(fwdRes.horizonsVerified >= 56 * 3, 'Should verify 1d, 3d, 5d, 10d horizons');

  const eurDec4After = (await queryDb<any>(
    `SELECT * FROM edge_finder_daily_snapshots WHERE snapshot_date = '2026-12-04' AND instrument = 'EUR/USD'`
  ))[0];
  assert.strictEqual(eurDec4After.fwd_1d_status, 'verified');
  assert.strictEqual(eurDec4After.fwd_3d_status, 'verified');
  assert.strictEqual(eurDec4After.fwd_5d_status, 'verified');
  assert.strictEqual(eurDec4After.fwd_10d_status, 'verified');
  // Since stepPerDay = +0.5 * origAtr14 per trading day in our candle series:
  // +1d = +0.5 ATR, +3d = +1.5 ATR, +5d = +2.5 ATR, +10d = +5.0 ATR
  assert.strictEqual(eurDec4After.fwd_1d_atr, 0.5, 'EUR/USD +1 trading day = +0.5 ATR');
  assert.strictEqual(eurDec4After.fwd_3d_atr, 1.5, 'EUR/USD +3 trading days = +1.5 ATR');
  assert.strictEqual(eurDec4After.fwd_5d_atr, 2.5, 'EUR/USD +5 trading days = +2.5 ATR');
  assert.strictEqual(eurDec4After.fwd_10d_atr, 5, 'EUR/USD +10 trading days = +5.0 ATR');
  const expected10dPct = Number((((eurDec4After.fwd_10d_close_price - eurDec4After.close_price) / eurDec4After.close_price) * 100).toFixed(4));
  assert.strictEqual(eurDec4After.fwd_10d_pct, expected10dPct, 'Raw % return exact');

  // Verify negative direction preservation on downward movement
  const negCandles = makeDailyCandlesForDates(fxDates, 2.0, -0.02, 'forex');
  const negSc = makeMockScorecard({
    instrument: 'GBP/USD',
    currentPrice: negCandles.find((c) => c.timestamp.startsWith('2026-12-07'))!.close,
    atr14Override: 0.01,
    totalScore: -5.5
  });
  await captureDailyEdgeFinderMatrixSnapshot({
    snapshotDate: '2026-12-07',
    now: new Date('2026-12-08T00:00:00.000Z'),
    instruments: ['GBP/USD'],
    scorecards: [negSc],
    dailyCandlesByInstrument: { 'GBP/USD': negCandles },
    provenanceByInstrument: { 'GBP/USD': { dailyFetchedAt: '2026-12-07T23:55:00.000Z', dailyIsLive: true, seasonalityHasLiveData: true } },
    resolveForwardReturns: false
  });
  await resolvePendingForwardReturns({
    now: new Date('2026-12-09T00:00:00.000Z'),
    dailyCandlesByInstrument: { 'GBP/USD': negCandles }
  });
  const gbpDec7 = (await queryDb<any>(
    `SELECT * FROM edge_finder_daily_snapshots WHERE snapshot_date = '2026-12-07' AND instrument = 'GBP/USD'`
  ))[0];
  assert.strictEqual(gbpDec7.fwd_1d_atr, -2, 'Negative forward ATR direction preserved (-2.0 ATR)');
  assert.ok(gbpDec7.fwd_1d_pct < 0, 'Negative forward % direction preserved');

  // ── 5. Immutability & Audited Correction Verification (Safeguard A) ───────
  // Attempting to re-capture 2026-12-04 with modified price must NOT overwrite
  const mutatedSc = makeMockScorecard({ instrument: 'EUR/USD', currentPrice: 9.9999, totalScore: -9.9 });
  const recaptureRes = await captureDailyEdgeFinderMatrixSnapshot({
    snapshotDate: '2026-12-04',
    now: new Date('2026-12-05T00:30:00.000Z'),
    instruments: ['EUR/USD'],
    scorecards: [mutatedSc],
    dailyCandlesByInstrument: all56Candles,
    resolveForwardReturns: false
  });
  assert.strictEqual(recaptureRes.assetsAlreadyImmutable, 1, 'Duplicate capture blocked by immutability guard');
  const eurUnchanged = (await queryDb<any>(
    `SELECT close_price, total_score FROM edge_finder_daily_snapshots WHERE snapshot_date = '2026-12-04' AND instrument = 'EUR/USD'`
  ))[0];
  assert.strictEqual(eurUnchanged.total_score, 4.5, 'Original total_score unchanged');

  // Direct SQL UPDATE on original snapshot or locked forward return MUST fail at DB trigger level
  await assert.rejects(
    async () => queryDb(`UPDATE edge_finder_daily_snapshots SET close_price = 999 WHERE snapshot_date = '2026-12-04' AND instrument = 'EUR/USD'`),
    /immutable/i,
    'DB trigger must reject direct UPDATE to original close_price'
  );
  await assert.rejects(
    async () => queryDb(`UPDATE edge_finder_daily_snapshots SET fwd_1d_atr = 99 WHERE snapshot_date = '2026-12-04' AND instrument = 'EUR/USD'`),
    /immutable/i,
    'DB trigger must reject direct UPDATE to locked fwd_1d_atr'
  );
  await assert.rejects(
    async () => queryDb(`DELETE FROM edge_finder_daily_snapshots WHERE snapshot_date = '2026-12-04' AND instrument = 'EUR/USD'`),
    /immutable/i,
    'DB trigger must reject direct DELETE'
  );

  // Authorized audited correction succeeds AND logs full before/after audit trail
  const corrRes = await applyAuditedSnapshotCorrection({
    snapshotDate: '2026-12-04',
    instrument: 'EUR/USD',
    marketSession: 'FX_NY_CLOSE',
    updates: { fwd_1d_atr: 0.51 },
    changeType: 'forward_recalculation',
    reason: 'Official WM/Refinitiv settlement revision test',
    actor: 'qa_test_suite'
  });
  assert.strictEqual(corrRes.auditEntriesCreated, 1);
  const auditRows = await queryDb<any>(`SELECT * FROM edge_finder_snapshot_audit_log WHERE instrument = 'EUR/USD'`);
  assert.strictEqual(auditRows.length, 1);
  assert.strictEqual(auditRows[0].field_name, 'fwd_1d_atr');
  assert.strictEqual(auditRows[0].old_value, '0.5');
  assert.strictEqual(auditRows[0].new_value, '0.51');
  assert.strictEqual(auditRows[0].actor, 'qa_test_suite');

  // ── 6. Missing Data & No-Zero-Substitution Verification (Safeguards B/C/D) ─
  // Missing scalp_score, CFTC fallback, and missing candle for another asset on 2026-12-08
  const missingScalpSc = makeMockScorecard({
    instrument: 'AUD/USD',
    currentPrice: all56Candles['AUD/USD'].find((c) => c.timestamp.startsWith('2026-12-08'))!.close,
    scalpScoreOverride: null,
    cotSourceOverride: 'INSTITUTIONAL_MODEL'
  });
  await captureDailyEdgeFinderMatrixSnapshot({
    snapshotDate: '2026-12-08',
    now: new Date('2026-12-09T00:00:00.000Z'),
    instruments: ['AUD/USD', 'NZD/USD'],
    scorecards: [missingScalpSc], // NZD/USD missing scorecard & candle entirely!
    dailyCandlesByInstrument: {
      'AUD/USD': all56Candles['AUD/USD'],
      'NZD/USD': [] // No candles
    },
    provenanceByInstrument: {
      'AUD/USD': { dailyFetchedAt: '2026-12-08T23:30:00.000Z', dailyIsLive: true, seasonalityHasLiveData: false }
    },
    resolveForwardReturns: false
  });

  const audMissing = (await queryDb<any>(
    `SELECT * FROM edge_finder_daily_snapshots WHERE snapshot_date = '2026-12-08' AND instrument = 'AUD/USD'`
  ))[0];
  assert.strictEqual(audMissing.scalp_score, null, 'Missing scalp_score must remain NULL (NEVER substituted with total_score)');
  assert.strictEqual(audMissing.cot_score, null, 'CFTC fallback must record NULL cot_score (NEVER 0)');
  assert.strictEqual(audMissing.cot_long_pct, null, 'CFTC fallback must record NULL cot_long_pct (NEVER 50)');
  assert.strictEqual(audMissing.retail_score, null, 'CFTC fallback must record NULL retail_score');
  assert.strictEqual(audMissing.cot_source, 'unavailable');
  assert.strictEqual(audMissing.validation_eligible, 0, 'Missing core scalp_score disqualifies validation_eligible');

  const nzdMissing = (await queryDb<any>(
    `SELECT * FROM edge_finder_daily_snapshots WHERE snapshot_date = '2026-12-08' AND instrument = 'NZD/USD'`
  ))[0];
  assert.ok(nzdMissing, 'Unavailable monitored instrument must STILL be recorded (never silently omitted)');
  assert.strictEqual(nzdMissing.close_price, null);
  assert.strictEqual(nzdMissing.total_score, null);
  assert.strictEqual(nzdMissing.data_quality_status, 'unavailable');
  assert.strictEqual(nzdMissing.price_source, 'unavailable');
  assert.strictEqual(nzdMissing.fwd_1d_status, 'unavailable');

  // Verify DQ report flags discrepancies on 2026-12-08
  const dqDec8 = await generateDailyDataQualityReport({
    reportDate: '2026-12-08',
    now: new Date('2026-12-09T00:00:00.000Z'),
    persist: true
  });
  assert.strictEqual(dqDec8.validationReady, false, 'Incomplete/failed day must NOT pass validationReady gate');
  assert.ok(dqDec8.missingInstrumentsCount > 0);
  assert.ok(dqDec8.failedCalculationsCount >= 2);

  // ── 7. Rollup, Guardrails & Streaming CSV/NDJSON Export Verification ──────
  const rollup = await computeResearchSummaryRollup({
    periodType: 'daily',
    periodStart: '2026-12-03T00:00:00.000Z',
    periodEnd: '2026-12-03T23:59:59.999Z'
  });
  assert.strictEqual(rollup.totalSignals, 2);
  assert.strictEqual(rollup.resolvedSignals, 1);

  const overview = await getResearchSummaryOverview();
  assert.strictEqual(overview.counts.signalVectors, 2);
  assert.ok(overview.counts.v2MatrixRows >= 68);
  assert.ok(overview.latestDataQualityReport);

  // Signal vector date range default guardrail (90d) preserved; matrix allows 400d
  assert.throws(() => validateExportDateRange('2026-01-01', '2026-12-01'), /maximum 90 days/i);
  assert.doesNotThrow(() => validateExportDateRange('2026-01-01', '2026-12-01', 400));

  // Verify CSV export columns & legacy exclusion
  await queryDb(
    `INSERT INTO edge_finder_daily_snapshots (snapshot_date, instrument, market_session, captured_at, asset_class, schema_version, validation_eligible, market_status, data_quality_status, fwd_1d_status, fwd_3d_status, fwd_5d_status, fwd_10d_status)
     VALUES ('2026-12-04', 'EUR/USD', 'LEGACY_UTC', '2026-12-04T23:06:00.000Z', 'forex', 'v1_legacy', 0, 'legacy', 'legacy', 'legacy', 'legacy', 'legacy', 'legacy')`
  );

  const csvChunks: string[] = [];
  const mockCsvRes: any = {
    headers: {} as Record<string, string>,
    setHeader(k: string, v: string) { this.headers[k] = v; },
    write(c: string) { csvChunks.push(c); },
    end() {}
  };
  await streamDailyMatrixExport(mockCsvRes, { allHistory: true, format: 'csv', includeLegacy: false });
  const csvLines = csvChunks.join('').trim().split('\n');
  assert.strictEqual(csvLines[0], MATRIX_EXPORT_COLUMNS.join(','), 'CSV header must match locked MATRIX_EXPORT_COLUMNS');
  assert.ok(csvLines[0].includes('volatility_percentile_30d'), 'Renamed volatility_percentile_30d column present');
  assert.ok(!csvLines[0].includes('volatility_pct_30d'), 'Old volatility_pct_30d column removed');
  assert.ok(csvLines[0].includes('fwd_10d_pct,fwd_10d_atr'), '10d raw % and ATR forward columns present');
  assert.ok(!csvChunks.join('').includes('v1_legacy'), 'Legacy rows excluded by default');

  const csvWithLegacyChunks: string[] = [];
  await streamDailyMatrixExport(
    { setHeader() {}, write(c: string) { csvWithLegacyChunks.push(c); }, end() {} } as any,
    { allHistory: true, format: 'csv', includeLegacy: true }
  );
  assert.ok(csvWithLegacyChunks.join('').includes('v1_legacy'), 'Legacy rows included when includeLegacy=true');

  // Verify streaming signal vectors CSV still works
  const sigChunks: string[] = [];
  await streamResearchVectorsExport(
    { setHeader() {}, write(c: string) { sigChunks.push(c); }, end() {} } as any,
    { from: '2026-12-01', until: '2026-12-05', format: 'csv' }
  );
  assert.ok(sigChunks.join('').includes('setup_id,source_table,instrument'));

  console.log('✅ research-engine.test.ts PASSED (all 56 instruments, calendars, DST, holidays, immutability, forward 1/3/5/10d, DQ report & CSV exports green)');
}

run()
  .then(() => {
    try { fs.unlinkSync(tmpDb); } catch {}
    try { fs.unlinkSync(`${tmpDb}-wal`); } catch {}
    try { fs.unlinkSync(`${tmpDb}-shm`); } catch {}
    process.exit(0);
  })
  .catch((err) => {
    console.error('❌ research-engine.test.ts FAILED:', err);
    try { fs.unlinkSync(tmpDb); } catch {}
    try { fs.unlinkSync(`${tmpDb}-wal`); } catch {}
    try { fs.unlinkSync(`${tmpDb}-shm`); } catch {}
    process.exit(1);
  });

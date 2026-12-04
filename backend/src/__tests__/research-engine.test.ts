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
import type { AssetEdgeScorecard } from '../edge-finder/edge-finder-service';
import {
  captureDailyEdgeFinderMatrixSnapshot,
  computeResearchSummaryRollup,
  enqueueSignalCreationVector,
  enqueueSignalExitVector,
  ensureResearchEngineTables,
  flushResearchWriteQueue,
  getResearchSummaryOverview,
  resetResearchEngineTablesFlagForTest,
  streamDailyMatrixExport,
  streamResearchVectorsExport,
  validateExportDateRange
} from '../edge-finder/research-engine';

function makeMockScorecard(overrides: Partial<AssetEdgeScorecard> & { instrument?: string; totalScore?: number } = {}): AssetEdgeScorecard {
  const total = overrides.totalScore ?? 4.5;
  const intra = overrides.timeframes?.INTRADAY?.score ?? total;
  const scalp = overrides.timeframes?.SCALP?.score ?? total;
  const swing = overrides.timeframes?.SWING?.score ?? total;
  return {
    instrument: overrides.instrument || 'EUR/USD',
    displayName: 'EUR/USD',
    assetClass: 'forex',
    category: 'Major FX',
    baseCurrency: 'EUR',
    quoteCurrency: 'USD',
    currentPrice: overrides.currentPrice ?? 1.105,
    dailyChangePct: 0.25,
    priceSource: 'LIVE',
    totalScore: total,
    biasLabel: total >= 2 ? 'Bullish' : total <= -2 ? 'Bearish' : 'Neutral',
    timeframes: {
      SCALP: {
        horizon: 'SCALP', label: 'Scalper', executionTimeframes: 'M5/M15', holdDuration: '1h',
        score: scalp, biasLabel: scalp >= 2 ? 'Bullish' : scalp <= -2 ? 'Bearish' : 'Neutral',
        confidencePct: 75, trendPrimary: 'Bullish', trendConfirm: 'Bullish', rsi: 58,
        adrUsedPct: 45, adrWarning: false, htfConfluence: 'ALIGNED', weightsSummary: '', actionNote: ''
      },
      INTRADAY: {
        horizon: 'INTRADAY', label: 'Intraday', executionTimeframes: 'H1/H4', holdDuration: '8h',
        score: intra, biasLabel: intra >= 2 ? 'Bullish' : intra <= -2 ? 'Bearish' : 'Neutral',
        confidencePct: 80, trendPrimary: 'Bullish', trendConfirm: 'Bullish', rsi: 60,
        adrUsedPct: 45, adrWarning: false, htfConfluence: 'ALIGNED', weightsSummary: '', actionNote: ''
      },
      SWING: {
        horizon: 'SWING', label: 'Swing', executionTimeframes: 'D1/W1', holdDuration: '1w',
        score: swing, biasLabel: swing >= 2 ? 'Bullish' : swing <= -2 ? 'Bearish' : 'Neutral',
        confidencePct: 82, trendPrimary: 'Bullish', trendConfirm: 'Bullish', rsi: 61,
        adrUsedPct: 45, adrWarning: false, htfConfluence: 'ALIGNED', weightsSummary: '', actionNote: ''
      }
    },
    timeframeConfluence: {
      allAligned: Math.sign(scalp) === Math.sign(intra) && Math.sign(intra) === Math.sign(swing) && Math.abs(intra) >= 2,
      alignedCount: 3,
      summary: '3/3 ALIGNED',
      dominantBias: total >= 2 ? 'Bullish' : 'Bearish'
    },
    cotScore: overrides.cotScore ?? 1.5,
    retailScore: overrides.retailScore ?? 1.0,
    seasonalityScore: 0.75,
    trendScore: overrides.trendScore ?? 1.25,
    fundamentalScore: 1.5,
    mannaFlowScore: 0.75,
    factors: [],
    tugOfWar: { baseScore: 3, quoteScore: 1, netDiff: 2, summary: '' } as any,
    technical: {
      ema5: 1.1, ema20: 1.095, ema50: 1.09, rsi14: 60,
      rsi14M15: 58, rsi14H1: 60, rsi14H4: 61,
      atr14: 0.008, atrPct: 0.72, high30d: 1.12, low30d: 1.08,
      trendDirection: 'Bullish', distanceFromEma20Pct: 0.9,
      dayRangePctOfAtr: 48, volatilityPercentile30d: 55,
      return1hPct: 0.1, return4hPct: 0.25, return5dPct: 0.8, return20dPct: 1.5,
      intradaySource: 'LIVE_15M_H1_H4',
      mtfAlignment: { m15: 'Bullish', h1: 'Bullish', h4: 'Bullish', d5: 'Bullish', d20: 'Bullish', d50: 'Bullish', monthly: 'Flat', alignedCount: 6 }
    },
    cot: {
      instrument: 'EUR/USD', cftcCode: '099741', contractName: 'EURO FX', reportDate: '2026-12-01',
      source: 'CFTC_LIVE', nonCommercialLong: 200000, nonCommercialShort: 120000, nonCommercialNet: 80000,
      commercialLong: 100000, commercialShort: 180000, commercialNet: -80000, commercialLongPct: 35,
      netChangeWoW: 5000, longPct: 62.5, shortPct: 37.5, openInterest: 600000,
      cotIndex52w: 78.4, cotZScore52w: 1.32, extremeFlag: 'NONE', sentimentLabel: 'Bullish', cotScore: 1, history12w: []
    },
    retailSentiment: {
      instrument: 'EUR/USD', longPct: 38.0, shortPct: 62.0, contrarianBias: 'Bullish',
      crowdedWarning: false, sentimentScore: 1, source: 'CFTC'
    },
    seasonality: {
      instrument: 'EUR/USD', currentMonthIndex: 11, currentMonthName: 'Dec',
      currentMonthAvgReturn: 0.6, currentMonthWinRate: 60, seasonalityScore: 1,
      monthlyReturns10Y: [], monthlyWinRate10Y: []
    } as any,
    killzoneAlignment: { activeSetupCount: 1, direction: 'LONG', killzone: 'NY_AM', maxConviction: 85, status: 'ALIGNED' } as any,
    historicalSeries: []
  };
}

async function run() {
  resetResearchEngineTablesFlagForTest();
  await ensureResearchEngineTables();

  // 1. Creation + outcome + expiration vector capture (including bias_flipped and delta_total)
  const scCreate = makeMockScorecard({ instrument: 'EUR/USD', totalScore: 5.0, cotScore: 1.5, retailScore: 1.0, trendScore: 1.25 });
  const scExitFlipped = makeMockScorecard({ instrument: 'EUR/USD', totalScore: -3.5, cotScore: -1.5, retailScore: -1.0, trendScore: -1.25 });

  enqueueSignalCreationVector({
    setupId: 'sig_win_1',
    sourceTable: 'forex_edge_setups',
    instrument: 'EUR/USD',
    market: 'forex',
    tradingStyle: 'INTRADAY',
    strategyId: 'manna_snd',
    bias: 'long',
    killzoneOrigin: 'NY_AM',
    createdAt: '2026-12-03T13:30:00.000Z',
    convictionScore: 84,
    rMultiple1: 2.0,
    rMultiple2: 3.0,
    metadata: JSON.stringify({ atr14: 0.008, curveLocation: 'low', formation: 'Drop-Base-Rally', trend15m: 'up', entry_matrix_rank: 2, entry_priority_score: 91.5 }),
    scorecard: scCreate
  });

  enqueueSignalCreationVector({
    setupId: 'sig_exp_1',
    sourceTable: 'forex_edge_setups',
    instrument: 'EUR/USD',
    market: 'forex',
    tradingStyle: 'INTRADAY',
    strategyId: 'manna_snd',
    bias: 'long',
    killzoneOrigin: 'LONDON',
    createdAt: '2026-12-03T08:00:00.000Z',
    convictionScore: 76,
    scorecard: scCreate
  });

  const flushed1 = await flushResearchWriteQueue();
  assert.strictEqual(flushed1, 2, 'Should flush 2 creation vectors');

  enqueueSignalExitVector({
    setupId: 'sig_win_1',
    instrument: 'EUR/USD',
    bias: 'long',
    exitState: 'resolved',
    exitReason: 'tp1_hit',
    exitAt: '2026-12-03T16:00:00.000Z',
    realizedR: 1.6,
    mae: -0.25,
    mfe: 2.1,
    barsHeld: 10,
    durationMin: 150,
    scorecard: scCreate
  });

  enqueueSignalExitVector({
    setupId: 'sig_exp_1',
    instrument: 'EUR/USD',
    bias: 'long',
    exitState: 'invalidated',
    exitReason: 'expired',
    exitAt: '2026-12-03T12:00:00.000Z',
    scorecard: scExitFlipped
  });

  const flushed2 = await flushResearchWriteQueue();
  assert.strictEqual(flushed2, 2, 'Should flush 2 exit vectors');

  const rows = await queryDb<any>(`SELECT * FROM signal_research_vectors ORDER BY setup_id ASC`);
  assert.strictEqual(rows.length, 2);

  const expRow = rows.find((r) => r.setup_id === 'sig_exp_1');
  assert.strictEqual(expRow.c_category, 'STRONG_CONFLUENCE');
  assert.strictEqual(expRow.x_category, 'COUNTER_MACRO_BIAS');
  assert.strictEqual(expRow.bias_flipped, 1, 'Should detect bias flip at expiration');
  assert.strictEqual(expRow.delta_total, -8.5, 'Should compute delta_total accurately');
  assert.strictEqual(expRow.c_cot, 1.5);
  assert.strictEqual(expRow.c_cot_idx52w, 78.4);

  const winRow = rows.find((r) => r.setup_id === 'sig_win_1');
  assert.strictEqual(winRow.realized_r, 1.6);
  assert.strictEqual(winRow.curve_location, 'low');
  assert.strictEqual(winRow.formation, 'Drop-Base-Rally');
  assert.strictEqual(winRow.bias_flipped, 0);

  // 2. Daily matrix snapshot + forward ATR return backfill
  const day1Sc = makeMockScorecard({ instrument: 'AUD/NZD', currentPrice: 1.0800 });
  const day2Sc = makeMockScorecard({ instrument: 'AUD/NZD', currentPrice: 1.0880 }); // +0.0080 = +1.0 ATR
  const snap1 = await captureDailyEdgeFinderMatrixSnapshot({ snapshotDate: '2026-12-01', scorecards: [day1Sc] });
  assert.strictEqual(snap1.assetsCaptured, 1);

  const snap2 = await captureDailyEdgeFinderMatrixSnapshot({ snapshotDate: '2026-12-02', scorecards: [day2Sc] });
  assert.strictEqual(snap2.assetsCaptured, 1);
  assert.strictEqual(snap2.forwardBackfilled, 1, 'Should backfill fwd_1d_atr for day 1');

  const matRows = await queryDb<any>(`SELECT * FROM edge_finder_daily_snapshots WHERE snapshot_date = '2026-12-01' AND instrument = 'AUD/NZD'`);
  assert.strictEqual(matRows[0].fwd_1d_atr, 1, 'Forward 1d ATR move should equal +1.0 ATR');

  // 3. Deterministic rollup + overview
  const rollup = await computeResearchSummaryRollup({
    periodType: 'daily',
    periodStart: '2026-12-03T00:00:00.000Z',
    periodEnd: '2026-12-03T23:59:59.999Z'
  });
  assert.strictEqual(rollup.totalSignals, 2);
  assert.strictEqual(rollup.resolvedSignals, 1);
  assert.strictEqual(rollup.expiredOrInvalidatedSignals, 1);
  assert.strictEqual(rollup.totalRealizedR, 1.6);

  const overview = await getResearchSummaryOverview();
  assert.strictEqual(overview.counts.signalVectors, 2);
  assert.strictEqual(overview.counts.dailyMatrixRows, 2);
  assert.ok(overview.latestRollups.daily);

  // 4. Date range guardrail (>90 days rejected)
  assert.throws(() => validateExportDateRange('2026-01-01', '2026-12-01'), /maximum 90 days/i);

  // 5. Streaming CSV export verification
  const chunks: string[] = [];
  const mockRes: any = {
    headers: {} as Record<string, string>,
    setHeader(k: string, v: string) { this.headers[k] = v; },
    write(c: string) { chunks.push(c); },
    end() {}
  };
  await streamResearchVectorsExport(mockRes, { from: '2026-12-01', until: '2026-12-05', format: 'csv' });
  const csvOut = chunks.join('');
  assert.ok(csvOut.includes('setup_id,source_table,instrument'), 'CSV header present');
  assert.ok(csvOut.includes('sig_win_1'), 'CSV includes win signal');
  assert.ok(csvOut.includes('sig_exp_1'), 'CSV includes expired signal');

  const matChunks: string[] = [];
  const mockMatRes: any = {
    headers: {} as Record<string, string>,
    setHeader(k: string, v: string) { this.headers[k] = v; },
    write(c: string) { matChunks.push(c); },
    end() {}
  };
  await streamDailyMatrixExport(mockMatRes, { from: '2026-12-01', until: '2026-12-05', format: 'ndjson' });
  const ndjsonLines = matChunks.join('').trim().split('\n');
  assert.strictEqual(ndjsonLines.length, 2, 'NDJSON should stream 2 matrix rows');

  console.log('✅ research-engine.test.ts PASSED (all assertions green)');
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

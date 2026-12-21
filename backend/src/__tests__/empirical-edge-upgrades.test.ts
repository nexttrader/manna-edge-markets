import assert from 'assert';
import { computeTrendConfirmedSeasonality } from '../edge-finder/edge-finder-service';
import {
  computeMannaSndConvictionScore,
  evaluateSignalEdgeQualityTags
} from '../discovery/scoring';
import {
  evaluateAssetStyleWindow,
  evaluateSessionWindow
} from '../analytics/dynamic-performance-tracker';
import { evaluateSignalCenterGate } from '../notifications/signal-center-filter';
import { getDefaultSignalCenterConfig } from '../notifications/signal-center-store';
import { shouldTriggerBiasFlipWarning } from '../analytics/in-app-bias-flip-monitor';

async function runTests() {
  console.log('Running empirical-edge-upgrades.test.ts...');

  // 1. Constructive Trend-Confirmed Seasonality
  const sAgree = computeTrendConfirmedSeasonality(1, 1);
  assert.strictEqual(sAgree.regime, 'CONFIRMED_TAILWIND');
  assert.strictEqual(sAgree.contribution, 0.5);

  const sOppose = computeTrendConfirmedSeasonality(1, -1);
  assert.strictEqual(sOppose.regime, 'SEASONAL_DIVERGENCE');
  assert.strictEqual(sOppose.contribution, 0);

  const sNeutral = computeTrendConfirmedSeasonality(0, 1);
  assert.strictEqual(sNeutral.regime, 'NEUTRAL');
  assert.strictEqual(sNeutral.contribution, 0);

  // 2. Prime Edge, Low-Range Warning & Scalp High-Risk Tier
  const primeIntra = evaluateSignalEdgeQualityTags({
    tradingStyle: 'INTRADAY',
    bias: 'short',
    formation: 'Drop-Base-Drop',
    adrPct: 78,
    trendScore: -1.25,
    styleScore: -5.2
  });
  assert.strictEqual(primeIntra.prime_edge, true);
  assert.strictEqual(primeIntra.low_range_warning, false);
  assert.strictEqual(primeIntra.scalp_tier, 'standard');

  const quietDay = evaluateSignalEdgeQualityTags({
    tradingStyle: 'INTRADAY',
    bias: 'long',
    formation: 'Rally-Base-Rally',
    adrPct: 24,
    trendScore: 1.25,
    styleScore: 4.5
  });
  assert.strictEqual(quietDay.prime_edge, false);
  assert.strictEqual(quietDay.low_range_warning, true);

  const weakRevScalp = evaluateSignalEdgeQualityTags({
    tradingStyle: 'SCALP',
    bias: 'long',
    formation: 'Drop-Base-Rally',
    adrPct: 42,
    trendScore: 1.25,
    styleScore: 3.1
  });
  assert.strictEqual(weakRevScalp.scalp_tier, 'high_risk');

  const backedRevScalp = evaluateSignalEdgeQualityTags({
    tradingStyle: 'SCALP',
    bias: 'long',
    formation: 'Drop-Base-Rally',
    adrPct: 62,
    trendScore: 1.25,
    styleScore: 4.6
  });
  assert.strictEqual(backedRevScalp.scalp_tier, 'standard');

  // 3. Reweighted 100-Point Conviction Score
  const primeScore = computeMannaSndConvictionScore({
    curveLocation: 'high',
    trend15m: 'down',
    bias: 'short',
    instrument: 'AUD/USD',
    market: 'forex',
    hourET: 14,
    formation: 'Drop-Base-Drop',
    tradingStyle: 'INTRADAY',
    trendStepMargin: 5,
    edgeAdrPct: 80,
    edgeTrendAligned: true,
    edgeStyleScore: 5.5,
    assetPerfState: 'strong'
  });
  const weakScore = computeMannaSndConvictionScore({
    curveLocation: 'low',
    trend15m: 'sideways',
    bias: 'long',
    instrument: 'EUR/GBP',
    market: 'forex',
    hourET: 4,
    formation: 'Drop-Base-Rally',
    tradingStyle: 'SCALP',
    trendStepMargin: 0,
    edgeAdrPct: 22,
    edgeTrendAligned: false,
    edgeStyleScore: -1.0,
    assetPerfState: 'underperforming'
  });
  assert(primeScore >= 90 && primeScore <= 99.5, `Expected prime score >= 90, got ${primeScore}`);
  assert(weakScore >= 60 && weakScore < 72, `Expected weak score < 72, got ${weakScore}`);
  assert(primeScore > weakScore + 20, 'Prime score should outrank weak setup by >20 pts');

  // 4. Industry-Standard Hybrid Dynamic Performance Tracker
  const nowMs = Date.now();
  const makeTrades = (rs: number[]) =>
    rs.map((r, i) => ({
      instrument: 'NQ',
      tradingStyle: 'SCALP' as const,
      session: 'london',
      realizedR: r,
      closedAtMs: nowMs - i * 60 * 60 * 1000 // newest first
    }));

  // 12 losses => underperforming
  const cold = evaluateAssetStyleWindow('NQ', 'SCALP', makeTrades(Array(12).fill(-1.0)), nowMs);
  assert.strictEqual(cold.state, 'underperforming');
  assert.strictEqual(cold.badgeText, 'Underperforming Recently');

  // Overall still negative (5 recent wins + 15 older losses => +8 - 15 = -7R, avg -0.35R),
  // BUT last 5 trades bounced back (+1.6R each) => recovering ('Performing Again')!
  const recovered = evaluateAssetStyleWindow(
    'NQ',
    'SCALP',
    makeTrades([...Array(5).fill(1.6), ...Array(15).fill(-1.0)]),
    nowMs
  );
  assert.strictEqual(recovered.state, 'recovering');
  assert.strictEqual(recovered.badgeText, 'Performing Again');

  // Too few trades (4 losses) => never false-alarms
  const tooSmall = evaluateAssetStyleWindow('NQ', 'SCALP', makeTrades(Array(4).fill(-1.0)), nowMs);
  assert.strictEqual(tooSmall.state, 'normal');

  // Session rolling check
  const sess = evaluateSessionWindow('london', makeTrades(Array(16).fill(-1.0)), nowMs);
  assert.strictEqual(sess.state, 'underperforming');

  // 5. High-Risk Scalp strictly excluded from Telegram auto-dispatch
  const tgConfig = {
    ...getDefaultSignalCenterConfig(),
    activeSource: 'snd' as const
  };
  const tgGate = await evaluateSignalCenterGate({
    config: tgConfig,
    category: 'signal',
    eventKey: 'notify_new_signal',
    setup: {
      id: 'test_hr_scalp',
      instrument: 'EUR/USD',
      market: 'forex',
      bias: 'long',
      strategy_id: 'manna_scalper',
      signal_state: 'awaiting_entry',
      entry_zone_low: 1.05,
      entry_zone_high: 1.051,
      entry_zone_mid: 1.0505,
      stop: 1.048,
      tp1: 1.0555,
      killzone_origin: 'ny_pm',
      created_at: new Date().toISOString(),
      metadata: JSON.stringify({ scalp_tier: 'high_risk' })
    } as any
  });
  assert.strictEqual(tgGate.allowed, false, 'High-Risk Scalp must NEVER broadcast to Telegram');

  // 6. Bias-Flip warning: ONLY fires on true opposite bias (|score| >= 2.0) on unprotected trades
  assert.strictEqual(
    shouldTriggerBiasFlipWarning({
      bias: 'long',
      intradayScore: -1.5,
      biasLabel: 'Neutral',
      categoryKey: 'COUNTER_MACRO_BIAS',
      isBreakeven: 0,
      signalState: 'active'
    }),
    false,
    'Neutral drift (-1.5) must NOT trigger red bias-flip warning'
  );
  assert.strictEqual(
    shouldTriggerBiasFlipWarning({
      bias: 'long',
      intradayScore: -2.5,
      biasLabel: 'Sell',
      categoryKey: 'COUNTER_MACRO_BIAS',
      isBreakeven: 1,
      signalState: 'active'
    }),
    false,
    'Protected breakeven trade must NOT trigger red bias-flip warning'
  );
  assert.strictEqual(
    shouldTriggerBiasFlipWarning({
      bias: 'long',
      intradayScore: -2.5,
      biasLabel: 'Sell',
      categoryKey: 'COUNTER_MACRO_BIAS',
      isBreakeven: 0,
      signalState: 'runner'
    }),
    false,
    'Runner trade (TP1 locked in) must NOT trigger red bias-flip warning'
  );
  assert.strictEqual(
    shouldTriggerBiasFlipWarning({
      bias: 'long',
      intradayScore: -2.5,
      biasLabel: 'Sell',
      categoryKey: 'COUNTER_MACRO_BIAS',
      isBreakeven: 0,
      signalState: 'active'
    }),
    true,
    'Unprotected active long facing true opposite Sell (-2.5) MUST trigger bias-flip warning'
  );
  assert.strictEqual(
    shouldTriggerBiasFlipWarning({
      bias: 'short',
      intradayScore: 2.0,
      biasLabel: 'Buy',
      categoryKey: 'COUNTER_MACRO_BIAS',
      isBreakeven: 0,
      signalState: 'active'
    }),
    true,
    'Unprotected active short facing true opposite Buy (+2.0) MUST trigger bias-flip warning'
  );

  // 7. RBR and DBD receive equal formation weight (verified identical in Real+Mirror 4H/1H symmetry backtest)
  const rbrSymScore = computeMannaSndConvictionScore({
    curveLocation: 'low',
    trend15m: 'up',
    bias: 'long',
    instrument: 'AUD/USD',
    market: 'forex',
    hourET: 14,
    formation: 'Rally-Base-Rally',
    tradingStyle: 'INTRADAY',
    trendStepMargin: 5,
    edgeAdrPct: 80,
    edgeTrendAligned: true,
    edgeStyleScore: 5.5,
    assetPerfState: 'strong'
  });
  assert.strictEqual(
    rbrSymScore,
    primeScore,
    `Expected RBR (${rbrSymScore}) and DBD (${primeScore}) to score equally for equivalent inputs`
  );

  console.log('✅ All empirical-edge-upgrades tests passed!');
  process.exit(0);
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});

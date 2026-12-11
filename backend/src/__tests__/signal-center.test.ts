import assert from 'assert';
import { initializeDatabase } from '../db/database';
import { EdgeSetup } from '../discovery/types';
import {
  getDefaultSignalCenterConfig,
  getSignalCenterConfig,
  mergeSignalCenterConfig,
  recordDispatchedSignal,
  resetSignalCenterCacheForTests,
  updateSignalCenterConfig
} from '../notifications/signal-center-store';
import { evaluateSignalCenterGate } from '../notifications/signal-center-filter';
import { telegramBotService, fmtTradeId } from '../notifications/telegram-bot';

function makeSetup(overrides: Partial<EdgeSetup> = {}): EdgeSetup {
  return {
    id: overrides.id || 'ef_GBP_USD_1733900000_k9a2',
    instrument: overrides.instrument || 'GBP/USD',
    market: overrides.market || 'forex',
    created_at: overrides.created_at || '2026-12-10T14:00:00.000Z', // Thu 09:00 ET (safe NY AM window)
    killzone_origin: overrides.killzone_origin || 'ny_am',
    bias: overrides.bias || 'short',
    entry_zone_low: 1.2641,
    entry_zone_high: 1.2645,
    entry_zone_mid: 1.2643,
    entry_price_recorded: 1.2643,
    stop: 1.2655,
    tp1: 1.2619,
    tp2: 1.2607,
    r_multiple_1: 2.0,
    r_multiple_2: 3.0,
    conviction_score: 95,
    signal_state: 'active',
    superseded: 0,
    tradable: 1,
    strategy_id: overrides.strategy_id || 'elite_fractal',
    metadata: overrides.metadata || JSON.stringify({ order_type: 'MARKET' }),
    ...overrides
  };
}

async function runSignalCenterTests() {
  process.env.NODE_ENV = 'test';
  console.log('🧪 Starting Signal Center Test Suite...\n');

  await initializeDatabase();
  resetSignalCenterCacheForTests();

  const safeNyAmThu = new Date('2026-12-10T14:30:00.000Z'); // Thu 09:30 ET

  // 1. Default config checks: PAUSED, 100% @ 2R, +1R BE OFF, Sentinel V2 OFF
  const defaults = getDefaultSignalCenterConfig();
  assert.strictEqual(defaults.activeSource, 'paused', 'Default activeSource MUST be paused');
  assert.strictEqual(defaults.takeProfitMode, 'full_close_2r', 'Default TP mode MUST be full_close_2r (100% @ +2R)');
  assert.strictEqual(defaults.efractalBreakevenAt1R, false, 'Default EFractal +1R BE MUST be OFF');
  assert.strictEqual(defaults.sndBreakevenAt1R, false, 'Default SND +1R BE MUST be OFF');
  assert.strictEqual(defaults.sndStrategies.sentinel_v2, false, 'Default Sentinel V2 sub-toggle MUST be OFF');
  assert.strictEqual(defaults.events.tp2Hit, false, 'TP2 event toggle MUST default OFF in 100% @ 2R mode');

  const efSetup = makeSetup();
  const sndSetup = makeSetup({
    id: '06c7a89b-1111-4000-8000-000000000001',
    strategy_id: 'manna_snd',
    signal_state: 'awaiting_entry',
    metadata: JSON.stringify({ order_type: 'LIMIT' })
  });

  // 2. Paused blocks both EFractal and SND
  const pausedEf = await evaluateSignalCenterGate({
    config: defaults,
    category: 'signal',
    eventKey: 'notify_new_signal',
    setup: efSetup,
    explicitSource: 'elite_fractal',
    now: safeNyAmThu
  });
  assert.strictEqual(pausedEf.allowed, false, 'PAUSED must block EFractal');

  const pausedSnd = await evaluateSignalCenterGate({
    config: defaults,
    category: 'signal',
    eventKey: 'notify_new_signal',
    setup: sndSetup,
    now: safeNyAmThu
  });
  assert.strictEqual(pausedSnd.allowed, false, 'PAUSED must block SND');
  console.log('  ✓ Default PAUSED state blocks all signals until turned ON');

  // 3. EFractal active: allows EFractal (MARKET, EFractal prefix, zero Manna), blocks SND
  const efCfg = mergeSignalCenterConfig(defaults, { activeSource: 'efractal' });
  const efAllowed = await evaluateSignalCenterGate({
    config: efCfg,
    category: 'signal',
    eventKey: 'notify_new_signal',
    setup: efSetup,
    explicitSource: 'elite_fractal',
    now: safeNyAmThu
  });
  assert.strictEqual(efAllowed.allowed, true, 'EFractal signal must pass when activeSource=efractal');
  assert.strictEqual(efAllowed.brandPrefix, 'EFractal');
  assert.strictEqual(efAllowed.effectiveOrderType, 'MARKET');
  assert.strictEqual(efAllowed.effectiveTpMode, 'full_close_2r');

  const sndBlocked = await evaluateSignalCenterGate({
    config: efCfg,
    category: 'signal',
    eventKey: 'notify_new_signal',
    setup: sndSetup,
    now: safeNyAmThu
  });
  assert.strictEqual(sndBlocked.allowed, false, 'SND must be blocked when activeSource=efractal');

  // Verify exact formatting & ZERO mention of Manna
  const efSignalMsg = telegramBotService.formatSignal(efSetup, {
    brandPrefix: efAllowed.brandPrefix,
    includeMarketInHeader: efCfg.branding.includeMarketInHeader,
    effectiveOrderType: efAllowed.effectiveOrderType,
    effectiveTpMode: efAllowed.effectiveTpMode
  });
  assert.ok(efSignalMsg.includes('EFractal FOREX SIGNAL'), 'Must include EFractal FOREX SIGNAL header');
  assert.ok(efSignalMsg.includes('SELL MARKET'), 'Must include SELL MARKET badge');
  assert.ok(efSignalMsg.includes('TP1 (+2R)'), 'Must include TP1 (+2R)');
  assert.ok(!efSignalMsg.includes('TP2 (+3R)'), '100% @ 2R mode must omit TP2 line');
  assert.ok(!/manna/i.test(efSignalMsg), 'Telegram message must NEVER contain the word Manna');

  const efTp1FullMsg = telegramBotService.formatTp1Manage(efSetup, {
    brandPrefix: 'EFractal',
    includeMarketInHeader: true,
    effectiveTpMode: 'full_close_2r'
  });
  assert.ok(efTp1FullMsg.includes('EFractal FOREX MANAGE'), 'TP1 must use EFractal FOREX MANAGE header');
  assert.ok(efTp1FullMsg.includes('CLOSE FULL (100%)'), 'Default TP1 must instruct CLOSE FULL (100%)');
  assert.ok(!/manna/i.test(efTp1FullMsg), 'TP1 message must NEVER contain Manna');
  console.log('  ✓ EFractal formatting verified (EFractal FOREX SIGNAL/MANAGE, SELL MARKET, 100% @ 2R, zero Manna)');

  // 4. Separate Forex / Futures toggles + Asset Restrictions
  const fxOffCfg = mergeSignalCenterConfig(efCfg, { markets: { forex: false, futures: true } });
  const fxBlocked = await evaluateSignalCenterGate({
    config: fxOffCfg,
    category: 'signal',
    eventKey: 'notify_new_signal',
    setup: efSetup,
    explicitSource: 'elite_fractal',
    now: safeNyAmThu
  });
  assert.strictEqual(fxBlocked.allowed, false, 'Forex must be blocked when markets.forex=false');

  const futSetup = makeSetup({ id: 'ef_GC_1733900000_ab12', instrument: 'GC', market: 'futures' });
  const futAllowed = await evaluateSignalCenterGate({
    config: fxOffCfg,
    category: 'signal',
    eventKey: 'notify_new_signal',
    setup: futSetup,
    explicitSource: 'elite_fractal',
    now: safeNyAmThu
  });
  assert.strictEqual(futAllowed.allowed, true, 'Futures must pass when markets.futures=true');

  const assetBlockedCfg = mergeSignalCenterConfig(efCfg, { blockedAssets: ['GBP/USD', 'ES'] });
  const gbpBlocked = await evaluateSignalCenterGate({
    config: assetBlockedCfg,
    category: 'signal',
    eventKey: 'notify_new_signal',
    setup: efSetup,
    explicitSource: 'elite_fractal',
    now: safeNyAmThu
  });
  assert.strictEqual(gbpBlocked.allowed, false, 'Restricted asset GBP/USD must be blocked');
  console.log('  ✓ Independent Forex/Futures toggles and per-asset restrictions verified');

  // 5. Schedule Cutoffs: Spread Hours (17:00-19:00 ET) & Friday 12:00 ET Cutoff
  const spreadTime = new Date('2026-12-10T22:30:00.000Z'); // Thu 17:30 ET (EST = UTC-5)
  const spreadBlocked = await evaluateSignalCenterGate({
    config: efCfg,
    category: 'signal',
    eventKey: 'notify_new_signal',
    setup: efSetup,
    explicitSource: 'elite_fractal',
    now: spreadTime
  });
  assert.strictEqual(spreadBlocked.allowed, false, '17:30 ET must be blocked during 17:00-19:00 ET spread hours');

  const fridayAfternoon = new Date('2026-12-11T17:30:00.000Z'); // Fri 12:30 ET
  const friBlocked = await evaluateSignalCenterGate({
    config: efCfg,
    category: 'signal',
    eventKey: 'notify_new_signal',
    setup: efSetup,
    explicitSource: 'elite_fractal',
    now: fridayAfternoon
  });
  assert.strictEqual(friBlocked.allowed, false, 'Friday 12:30 ET must be blocked by 12:00 ET Friday cutoff');
  console.log('  ✓ Spread hours blackout (17:00-19:00 ET) and Friday 12:00 ET cutoff verified');

  // 6. Group switches (MANAGE group OFF vs SIGNAL group OFF) & +1R BE OFF by default
  const uniqueId = `ef_test_handoff_${Date.now()}`;
  const trackedSetup = makeSetup({ id: uniqueId, instrument: 'EUR/USD' });
  await recordDispatchedSignal({
    setupId: uniqueId,
    source: 'elite_fractal',
    brandPrefix: 'EFractal',
    tradeId: fmtTradeId(trackedSetup),
    instrument: 'EUR/USD',
    market: 'forex',
    bias: 'short',
    orderType: 'MARKET',
    tpMode: 'full_close_2r'
  });

  // +1R BE blocked by default
  const beDenied = await evaluateSignalCenterGate({
    config: efCfg,
    category: 'manage',
    eventKey: 'notify_move_to_breakeven',
    setup: trackedSetup,
    explicitSource: 'elite_fractal'
  });
  assert.strictEqual(beDenied.allowed, false, '+1R BE must be suppressed by default');

  // Whole MANAGE group OFF blocks TP1
  const manageOffCfg = mergeSignalCenterConfig(efCfg, { groups: { ...efCfg.groups, manage: false } });
  const tp1Muted = await evaluateSignalCenterGate({
    config: manageOffCfg,
    category: 'manage',
    eventKey: 'notify_tp1_hit',
    setup: trackedSetup,
    explicitSource: 'elite_fractal'
  });
  assert.strictEqual(tp1Muted.allowed, false, 'Turning OFF MANAGE group must suppress TP1');

  // 7. In-Flight Handoff Protection: even after switching activeSource to 'snd', already-sent EFractal trade still gets TP1!
  const switchedToSndCfg = mergeSignalCenterConfig(efCfg, { activeSource: 'snd', preserveInFlightLifecycle: true });
  const handoffTp1 = await evaluateSignalCenterGate({
    config: switchedToSndCfg,
    category: 'manage',
    eventKey: 'notify_tp1_hit',
    setup: trackedSetup,
    explicitSource: 'elite_fractal'
  });
  assert.strictEqual(handoffTp1.allowed, true, 'In-flight EFractal trade must still receive TP1 after switching source to SND');

  // TP2 is suppressed for a full_close_2r trade even if tp2Hit event is toggled on
  const tp2Suppressed = await evaluateSignalCenterGate({
    config: mergeSignalCenterConfig(efCfg, { events: { ...efCfg.events, tp2Hit: true } }),
    category: 'manage',
    eventKey: 'notify_tp2_hit',
    setup: trackedSetup,
    explicitSource: 'elite_fractal'
  });
  assert.strictEqual(tp2Suppressed.allowed, false, 'TP2 must be suppressed for full_close_2r trade');
  console.log('  ✓ Group switches, +1R BE OFF default, In-Flight Handoff, and 100% @ 2R TP2 suppression verified');

  // 8. DB Config Persistence Round-Trip
  const saved = await updateSignalCenterConfig({
    activeSource: 'paused',
    takeProfitMode: 'full_close_2r',
    efractalBreakevenAt1R: false,
    sndBreakevenAt1R: false
  });
  resetSignalCenterCacheForTests();
  const reloaded = await getSignalCenterConfig(true);
  assert.strictEqual(reloaded.activeSource, saved.activeSource);
  assert.strictEqual(reloaded.takeProfitMode, 'full_close_2r');
  console.log('  ✓ DB persistence round-trip verified\n');

  console.log('🎉 ALL Signal Center Tests Passed Successfully!');
  process.exit(0);
}

runSignalCenterTests().catch(err => {
  console.error('❌ Signal Center test failed:', err);
  process.exit(1);
});

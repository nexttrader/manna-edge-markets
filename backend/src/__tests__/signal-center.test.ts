import assert from 'assert';
import { initializeDatabase, queryDb } from '../db/database';
import { EdgeSetup } from '../discovery/types';
import {
  getDefaultSignalCenterConfig,
  getDispatchedSignal,
  getOpenDispatchedSignals,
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
  assert.ok(efSignalMsg.includes(`Entry Price:</b> <code>${efSetup.entry_price_recorded}</code>`), 'Market order must show exact Entry Price');
  assert.ok(!efSignalMsg.includes('Entry Zone:'), 'Market order must NOT show Entry Zone range');
  assert.ok(efSignalMsg.includes('TP1 (+2R)'), 'Must include TP1 (+2R)');
  assert.ok(!efSignalMsg.includes('TP2 (+3R)'), '100% @ 2R mode must omit TP2 line');
  assert.ok(!/manna/i.test(efSignalMsg), 'Telegram message must NEVER contain the word Manna');

  // Verify LIMIT order (SND) keeps Entry Zone range
  const sndSignalMsg = telegramBotService.formatSignal(sndSetup, {
    brandPrefix: 'SND',
    includeMarketInHeader: true,
    effectiveOrderType: 'LIMIT',
    effectiveTpMode: 'full_close_2r'
  });
  assert.ok(sndSignalMsg.includes('SELL LIMIT'), 'Must include SELL LIMIT badge');
  assert.ok(sndSignalMsg.includes(`Entry Zone:</b> <code>${sndSetup.entry_zone_low} – ${sndSetup.entry_zone_high}</code>`), 'Limit order must keep Entry Zone range');
  assert.ok(!sndSignalMsg.includes('Entry Price:'), 'Limit order must NOT switch to Entry Price');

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

  // 8. Single source of truth: suppressed close event & resolved source setup MUST close dispatched record
  const ssotId = `ef_test_ssot_${Date.now()}`;
  const ssotSetup = makeSetup({ id: ssotId, instrument: 'GBP/USD' });
  await recordDispatchedSignal({
    setupId: ssotId,
    source: 'elite_fractal',
    brandPrefix: 'EFractal',
    tradeId: fmtTradeId(ssotSetup),
    instrument: 'GBP/USD',
    market: 'forex',
    bias: 'short',
    orderType: 'MARKET',
    tpMode: 'full_close_2r'
  });

  // Turn MANAGE OFF (mirrors live config where TP1 close alerts are suppressed)
  await updateSignalCenterConfig({
    activeSource: 'efractal',
    groups: { ...efCfg.groups, manage: false },
    takeProfitMode: 'full_close_2r'
  });
  const suppressedTp1 = await telegramBotService.dispatchThroughSignalCenter({
    key: 'notify_tp1_hit',
    category: 'manage',
    setup: ssotSetup,
    explicitSource: 'elite_fractal',
    formatMessage: () => 'tp1'
  });
  assert.strictEqual(suppressedTp1.sent, false, 'TP1 alert should remain suppressed when MANAGE is OFF');
  const afterClose = await getDispatchedSignal(ssotId);
  assert.ok(afterClose?.closed_at, 'Dispatched record MUST be marked closed even when close alert is suppressed');
  assert.strictEqual(afterClose?.close_reason, 'tp1_hit');

  // Subsequent signal on same instrument must NOT be blocked by runner overlap
  const nextSignalGate = await evaluateSignalCenterGate({
    config: efCfg,
    category: 'signal',
    eventKey: 'notify_new_signal',
    setup: makeSetup({ id: `${ssotId}_next`, instrument: 'GBP/USD' }),
    explicitSource: 'elite_fractal',
    now: new Date('2026-12-10T14:00:00.000Z')
  });
  assert.strictEqual(nextSignalGate.allowed, true, 'New signal on GBP/USD must be allowed after suppressed closure');

  // Source-table reconciliation: a resolved superadmin_edge_setups row auto-closes stale open dispatched record
  const reconcileId = `ef_test_reconcile_${Date.now()}`;
  const reconcileSetup = makeSetup({ id: reconcileId, instrument: 'USD/JPY' });
  await queryDb(
    `INSERT INTO superadmin_edge_setups (id, strategy_id, instrument, market, created_at, killzone_origin, bias, entry_zone_low, entry_zone_high, entry_zone_mid, stop, tp1, tp2, signal_state, superseded, resolved_at, exit_reason)
     VALUES (?, 'elite_fractal', 'USD/JPY', 'forex', '2026-12-10T14:00:00.000Z', 'ny_am', 'short', 150.0, 150.2, 150.1, 150.5, 149.3, 148.9, 'resolved', 0, '2026-12-10T16:00:00.000Z', 'tp2_hit')`,
    [reconcileId]
  );
  await recordDispatchedSignal({
    setupId: reconcileId,
    source: 'elite_fractal',
    brandPrefix: 'EFractal',
    tradeId: fmtTradeId(reconcileSetup),
    instrument: 'USD/JPY',
    market: 'forex',
    bias: 'short',
    orderType: 'MARKET',
    tpMode: 'full_close_2r'
  });
  const openAfterReconcile = await getOpenDispatchedSignals();
  assert.strictEqual(
    openAfterReconcile.some(r => r.setup_id === reconcileId),
    false,
    'Resolved source setup must be reconciled out of open dispatched signals'
  );
  const reconciledRow = await getDispatchedSignal(reconcileId);
  assert.strictEqual(reconciledRow?.closed_at, '2026-12-10T16:00:00.000Z');
  assert.strictEqual(reconciledRow?.close_reason, 'tp2_hit');

  // Cleanup synthetic test records
  await queryDb(`DELETE FROM telegram_dispatched_signals WHERE setup_id IN (?, ?, ?)`, [uniqueId, ssotId, reconcileId]);
  await queryDb(`DELETE FROM superadmin_edge_setups WHERE id = ?`, [reconcileId]);
  console.log('  ✓ Single-source-of-truth closure (suppressed alert + source-table reconciliation) verified');

  // 9. DB Config Persistence Round-Trip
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

import assert from 'assert';
import { calculateMicroSizing, roundToTick } from '../broker-feed/micro-contracts';
import { buildPresetConfig } from '../broker-feed/broker-feed-store';

async function runTests() {
  console.log('Running Broker Auto-Execution unit tests...');

  // 1. Tick rounding
  assert.strictEqual(roundToTick(21450.33, 0.25), 21450.25, 'MNQ tick rounding should snap to 0.25');
  assert.strictEqual(roundToTick(2350.16, 0.1), 2350.2, 'M2K tick rounding should snap to 0.1');
  assert.strictEqual(roundToTick(69.514, 0.01), 69.51, 'MCL tick rounding should snap to 0.01');

  // 2. Mini -> Micro auto-mapping & exact contract sizing
  const rtySize = calculateMicroSizing({
    instrument: 'RTY',
    entryPrice: 2350.0,
    stopPrice: 2344.5, // 5.5 pts * $5/pt = $27.50 per M2K
    tp1Price: 2361.0,
    tp2Price: 2366.5,
    riskUsd: 300,
    maxOverRiskMultiplier: 1.25,
    maxContractsPerTrade: 15,
    forceMicroMapping: true
  });
  assert.strictEqual(rtySize.allowed, true);
  assert.strictEqual(rtySize.targetSymbol, 'M2K');
  assert.strictEqual(rtySize.contracts, 10, '300 / 27.50 = 10 M2K contracts');
  assert.strictEqual(rtySize.estimatedRiskUsd, 275);

  const clSize = calculateMicroSizing({
    instrument: 'CL',
    entryPrice: 69.5,
    stopPrice: 68.85, // 0.65 * $100 = $65 per MCL
    tp1Price: 70.8,
    tp2Price: 71.45,
    riskUsd: 300,
    maxOverRiskMultiplier: 1.25,
    maxContractsPerTrade: 15,
    forceMicroMapping: true
  });
  assert.strictEqual(clSize.allowed, true);
  assert.strictEqual(clSize.targetSymbol, 'MCL');
  assert.strictEqual(clSize.contracts, 4, '300 / 65 = 4 MCL contracts');

  // 3. 1-Micro Over-Risk Skip Guard (wide NQ stop exceeding 1.25x $300 = $375)
  const wideNq = calculateMicroSizing({
    instrument: 'NQ',
    entryPrice: 21500.0,
    stopPrice: 21300.0, // 200 pts * $2 = $400 > $375 cap
    tp1Price: 21900.0,
    riskUsd: 300,
    maxOverRiskMultiplier: 1.25,
    maxContractsPerTrade: 15,
    forceMicroMapping: true
  });
  assert.strictEqual(wideNq.allowed, false, 'Wide NQ stop ($400) should be auto-skipped above $375 cap');

  // 4. 1-Micro tolerance (SI $350 <= $375 cap at $300 risk -> allows 1 SIL with warning)
  const siTolerance = calculateMicroSizing({
    instrument: 'SI',
    entryPrice: 31.25,
    stopPrice: 30.9, // 0.35 * $1000 = $350
    tp1Price: 31.95,
    riskUsd: 300,
    maxOverRiskMultiplier: 1.25,
    maxContractsPerTrade: 15,
    forceMicroMapping: true
  });
  assert.strictEqual(siTolerance.allowed, true);
  assert.strictEqual(siTolerance.targetSymbol, 'SIL');
  assert.strictEqual(siTolerance.contracts, 1);
  assert.strictEqual(siTolerance.overRiskWarning, true);

  // 5. ZN excluded when forceMicroMapping is true
  const znBlocked = calculateMicroSizing({
    instrument: 'ZN',
    entryPrice: 109.5,
    stopPrice: 109.25,
    tp1Price: 110.0,
    riskUsd: 300,
    maxOverRiskMultiplier: 1.25,
    maxContractsPerTrade: 15,
    forceMicroMapping: true
  });
  assert.strictEqual(znBlocked.allowed, false, 'ZN has no price-matched micro and must be blocked');

  // 6. Preset defaults sanity check
  const evalPreset = buildPresetConfig('eval_sprint');
  assert.strictEqual(evalPreset.riskUsd, 300);
  assert.strictEqual(evalPreset.dailyLossLockoutUsd, 750);
  assert.strictEqual(evalPreset.dailyProfitCapUsd, 1400);
  assert.strictEqual(evalPreset.dryRun, true, 'Dry-Run must default to true for safety');
  assert.strictEqual(evalPreset.enabled, false, 'Master feed must default to paused for safety');
  assert.strictEqual(evalPreset.assetMatrix.RTY.intraday, true);
  assert.strictEqual(evalPreset.assetMatrix.CL.intraday, true);
  assert.strictEqual(evalPreset.assetMatrix.NQ.intraday, true);
  assert.strictEqual(evalPreset.assetMatrix.CL.scalp, false);

  const fundedPreset = buildPresetConfig('funded_growth');
  assert.strictEqual(fundedPreset.riskUsd, 150);
  assert.strictEqual(fundedPreset.dailyLossLockoutUsd, 450);
  assert.strictEqual(fundedPreset.dailyProfitCapUsd, 0);

  console.log('✅ All Broker Auto-Execution unit tests passed!');
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});

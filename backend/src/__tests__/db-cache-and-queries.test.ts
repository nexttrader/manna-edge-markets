process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;

import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { initializeDatabase, queryDb } from '../db/database';
import { dbCache } from '../db/cache';
import * as queries from '../db/queries';
import { getInMemoryIbkrPriceInfo } from '../discovery/ib-provider';

async function run() {
  const testDbPath = path.resolve(__dirname, '../../../killzone-cache-test.db');
  process.env.SQLITE_DB_PATH = testDbPath;
  for (const f of [testDbPath, `${testDbPath}-wal`, `${testDbPath}-shm`]) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }

  await initializeDatabase();

  // 1. Verify DbReadCache hit, single-flight coalescing, and write invalidation
  dbCache.clearAll();
  dbCache.setForceEnabledForTest(true);
  try {
    let loaderCalls = 0;
    const [a, b] = await Promise.all([
      dbCache.cached('setups', 'active:futures', 10_000, async () => {
        loaderCalls++;
        await new Promise((r) => setTimeout(r, 15));
        return [{ id: 's1' }];
      }),
      dbCache.cached('setups', 'active:futures', 10_000, async () => {
        loaderCalls++;
        return [{ id: 's2' }];
      }),
    ]);
    assert.strictEqual(loaderCalls, 1, 'Concurrent calls should coalesce into a single DB load');
    assert.strictEqual(a[0].id, 's1');
    assert.strictEqual(b[0].id, 's1');

    // Mutating returned array/object must not corrupt cached entry
    a[0].id = 'mutated';
    const c = await dbCache.cached('setups', 'active:futures', 10_000, async () => {
      loaderCalls++;
      return [{ id: 's3' }];
    });
    assert.strictEqual(loaderCalls, 1, 'Subsequent call within TTL should hit cache');
    assert.strictEqual(c[0].id, 's1', 'Cache must return cloned rows safe from caller mutation');

    // SQL write on edge_setups must invalidate 'setups' and 'analytics'
    await dbCache.cached('analytics', 'summary', 30_000, async () => ({ total: 1 }));
    dbCache.invalidateBySql(`UPDATE edge_setups SET signal_state = 'active' WHERE id = 's1'`);

    let reloaded = false;
    await dbCache.cached('setups', 'active:futures', 10_000, async () => {
      reloaded = true;
      return [{ id: 's4' }];
    });
    assert.strictEqual(reloaded, true, 'Write to edge_setups should invalidate setups cache');
  } finally {
    dbCache.setForceEnabledForTest(false);
    dbCache.clearAll();
  }

  // 2. Verify getActiveSetups (NOT EXISTS) & getRecentInvalidations (LEFT JOIN)
  const now = new Date().toISOString();
  await queryDb(
    `INSERT INTO edge_setups (id, instrument, market, created_at, killzone_origin, bias, entry_zone_low, entry_zone_high, entry_zone_mid, stop, tp1, signal_state, superseded, tradable, strategy_id)
     VALUES ('setup_open', 'NQ', 'futures', ?, 'ny_am', 'long', 20000, 20010, 20005, 19950, 20105, 'awaiting_entry', 0, 1, 'sentinel_v2'),
            ('setup_done', 'ES', 'futures', ?, 'ny_am', 'short', 5900, 5905, 5902.5, 5920, 5862.5, 'active', 0, 1, 'sentinel_v2')`,
    [now, now]
  );
  await queryDb(
    `INSERT INTO outcomes (id, setup_id, setup_market, outcome_type, realized_pl, created_at)
     VALUES ('out_1', 'setup_done', 'futures', 'tp1_hit', 1.6, ?)`,
    [now]
  );

  const active = await queries.getActiveSetups('futures');
  assert.strictEqual(active.length, 1, 'NOT EXISTS should exclude setup_done that has an outcome');
  assert.strictEqual(active[0].id, 'setup_open');

  await queryDb(
    `INSERT INTO invalidation_audit (id, setup_id, instrument, setup_market, timestamp, reason_code, detail, previous_state, new_state)
     VALUES ('inv_1', 'setup_open', NULL, 'futures', ?, 'expired', 'Session ended', 'awaiting_entry', 'invalidated'),
            ('inv_2', 'missing_setup', NULL, 'forex', ?, 'expired', 'Session ended', 'awaiting_entry', 'invalidated')`,
    [now, now]
  );

  const invs = await queries.getRecentInvalidations(10);
  const inv1 = invs.find((i: any) => i.id === 'inv_1');
  const inv2 = invs.find((i: any) => i.id === 'inv_2');
  assert.ok(inv1 && inv2, 'Both invalidations should be returned');
  assert.strictEqual(inv1.instrument, 'NQ', 'Joined setup instrument should resolve when audit.instrument is NULL');
  assert.strictEqual(inv1.bias, 'long', 'Joined setup bias should resolve');
  assert.strictEqual(inv2.instrument, 'EUR/USD', 'Missing forex setup should fall back to EUR/USD');
  assert.strictEqual(inv2.bias, undefined, 'Missing setup should have undefined bias');

  // 3. Verify getInMemoryIbkrPriceInfo returns null when empty
  assert.strictEqual(getInMemoryIbkrPriceInfo('NQ'), null);

  for (const f of [testDbPath, `${testDbPath}-wal`, `${testDbPath}-shm`]) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }

  console.log('✅ db-cache-and-queries.test.ts passed!');
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Test failed:', err);
    process.exit(1);
  });

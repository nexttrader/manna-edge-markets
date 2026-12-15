import assert from 'assert';
import os from 'os';
import path from 'path';
import fs from 'fs';
import express from 'express';
import http from 'http';

const tmpDb = path.join(os.tmpdir(), `manna-coach-picks-test-${Date.now()}.db`);
process.env.NODE_ENV = 'test';
process.env.SQLITE_DB_PATH = tmpDb;
delete process.env.DATABASE_URL;

async function run() {
  const { initializeDatabase } = await import('../db/database');
  const { default: coachPicksRoutes } = await import('../api/coach-picks-routes');
  const queries = await import('../db/queries');

  await initializeDatabase();

  const app = express();
  app.use(express.json());
  app.use('/api/coach-picks', coachPicksRoutes);

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  const adminHeaders = {
    'Content-Type': 'application/json',
    'x-user-email': 'coach@mannaedge.com',
    'x-user-name': 'Coach Chad',
    'x-user-role': 'admin',
  };

  try {
    // 1. Initial GET returns empty picks & supported instruments catalog
    let res = await fetch(`${baseUrl}/api/coach-picks`);
    assert.strictEqual(res.status, 200);
    let data = await res.json();
    assert.strictEqual(data.success, true);
    assert.strictEqual(Array.isArray(data.picks), true);
    assert.strictEqual(data.picks.length, 0);
    assert.ok(data.supportedInstruments.futures.includes('NQ'));
    assert.ok(data.supportedInstruments.forex.includes('XAU/USD'));

    // 2. Non-admin cannot publish a Live Signal
    res = await fetch(`${baseUrl}/api/coach-picks/live-signal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-user-role': 'trader' },
      body: JSON.stringify({
        instrument: 'NQ',
        bias: 'long',
        entry_price: 21450,
        stop: 21410,
        tp1: 21530,
      }),
    });
    assert.strictEqual(res.status, 403);

    // 3. Invalid direction geometry rejected with 400
    res = await fetch(`${baseUrl}/api/coach-picks/live-signal`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        instrument: 'NQ',
        bias: 'long',
        entry_price: 21450,
        stop: 21500, // invalid for LONG
        tp1: 21530,
      }),
    });
    assert.strictEqual(res.status, 400);

    // 4. Valid Admin Live Signal creates BOTH a live signal card AND a Coach Pick
    res = await fetch(`${baseUrl}/api/coach-picks/live-signal`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        instrument: 'NQ',
        bias: 'long',
        entry_price: 21450,
        stop: 21410,
        tp1: 21530,
        tp2: 21570,
        timeframe: '15m',
        order_type: 'limit',
        coach_note: 'NY AM live stream sweep into demand',
        send_telegram: false,
      }),
    });
    assert.strictEqual(res.status, 201);
    data = await res.json();
    assert.strictEqual(data.success, true);
    assert.strictEqual(data.telegramSent, false);
    assert.strictEqual(data.setup.instrument, 'NQ');
    assert.strictEqual(data.setup.strategy_id, 'coach_live');
    assert.strictEqual(data.setup.r_multiple_1, 2);
    assert.strictEqual(data.setup.r_multiple_2, 3);

    // Verify setup exists in main edge_setups table for Dashboard Signal Cards
    const storedSetup = await queries.getSetupById(data.setup.id, 'futures');
    assert.ok(storedSetup, 'Live signal should be saved in edge_setups');
    assert.strictEqual(storedSetup?.instrument, 'NQ');

    // Verify it automatically appears in today's Coaches Picks
    res = await fetch(`${baseUrl}/api/coach-picks`);
    const listAfterLive = await res.json();
    assert.strictEqual(listAfterLive.picks.length, 1);
    assert.strictEqual(listAfterLive.picks[0].source, 'coach_live');
    assert.strictEqual(listAfterLive.picks[0].coach_note, 'NY AM live stream sweep into demand');

    // 5. Curate an existing signal card into Coaches Picks
    await queries.insertSetup(
      {
        id: 'existing_eurusd_1',
        instrument: 'EUR/USD',
        market: 'forex',
        created_at: new Date().toISOString(),
        killzone_origin: 'london',
        bias: 'short',
        entry_zone_low: 1.084,
        entry_zone_high: 1.085,
        entry_zone_mid: 1.0845,
        stop: 1.0875,
        initial_stop: 1.0875,
        tp1: 1.0785,
        r_multiple_1: 2,
        signal_state: 'awaiting_entry',
        superseded: 0,
        tradable: 1,
        strategy_id: 'manna_snd',
      },
      'forex'
    );

    res = await fetch(`${baseUrl}/api/coach-picks`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        setup_id: 'existing_eurusd_1',
        market: 'forex',
        coach_note: 'Reviewed on stream — clean HTF supply',
      }),
    });
    assert.strictEqual(res.status, 200);

    res = await fetch(`${baseUrl}/api/coach-picks`);
    const listAfterCurate = await res.json();
    assert.strictEqual(listAfterCurate.picks.length, 2);

    // 6. Remove single pick & clear remaining
    res = await fetch(`${baseUrl}/api/coach-picks/existing_eurusd_1`, {
      method: 'DELETE',
      headers: adminHeaders,
    });
    assert.strictEqual(res.status, 200);

    res = await fetch(`${baseUrl}/api/coach-picks`);
    assert.strictEqual((await res.json()).picks.length, 1);

    res = await fetch(`${baseUrl}/api/coach-picks`, {
      method: 'DELETE',
      headers: adminHeaders,
    });
    assert.strictEqual(res.status, 200);

    res = await fetch(`${baseUrl}/api/coach-picks`);
    assert.strictEqual((await res.json()).picks.length, 0);

    console.log('✅ All Coaches Picks & Admin Live Signal API tests passed!');
  } finally {
    server.close();
    try { fs.unlinkSync(tmpDb); } catch {}
    try { fs.unlinkSync(`${tmpDb}-wal`); } catch {}
    try { fs.unlinkSync(`${tmpDb}-shm`); } catch {}
  }
  process.exit(0);
}

run().catch((err) => {
  console.error('❌ Coach Picks test failed:', err);
  process.exit(1);
});

/**
 * End-to-end verification tests for the KDT Automated Membership Webhook
 * (POST /api/webhooks/membership) + Session Auth & 24-Hour Grace Enforcement.
 *
 * Run with:
 *   NODE_ENV=test npx tsx src/__tests__/membership-webhook.test.ts
 */
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import express from 'express';

// Isolate DB to a fresh temp SQLite database before importing app modules
const tmpDbPath = path.join(os.tmpdir(), `manna-webhook-test-${Date.now()}.db`);
process.env.NODE_ENV = 'test';
process.env.SQLITE_DB_PATH = tmpDbPath;
process.env.DATABASE_URL = '';
process.env.MANNA_WEBHOOK_SECRET = 'test_kdt_webhook_secret_2026';
process.env.MANNA_REVOKE_GRACE_HOURS = '24';

async function runTests() {
  const { initializeDatabase } = await import('../db/database.js');
  const { findUserByEmail, upsertUser } = await import('../db/user-store.js');
  const { default: webhookRoutes } = await import('../api/webhook-routes.js');
  const { default: authRoutes } = await import('../api/auth-routes.js');
  const { enforceMemberAccess } = await import('../auth/session-auth.js');
  const { checkGraceAndTimedAccessExpirations } = await import('../scheduler/subscription-cron.js');

  await initializeDatabase();

  const app = express();
  app.use(express.json());
  app.use('/api/webhooks', webhookRoutes);
  app.use('/api', enforceMemberAccess);
  app.use('/api/admin', authRoutes);
  app.get('/api/protected-signals-test', (_req, res) => {
    res.json({ ok: true, signals: ['NQ', 'EUR/USD'] });
  });

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const postJson = async (urlPath: string, body: any, headers: Record<string, string> = {}) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    return { status: res.status, data };
  };

  const getJson = async (urlPath: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${baseUrl}${urlPath}`, { headers });
    const data = await res.json();
    return { status: res.status, data };
  };

  const authHeaders = { Authorization: `Bearer ${process.env.MANNA_WEBHOOK_SECRET}` };

  try {
    // 1. Missing or invalid Bearer token -> HTTP 401 Unauthorized
    const noAuth = await postJson('/api/webhooks/membership', { action: 'grant_trial_7day', email: 'a@b.com' });
    assert.strictEqual(noAuth.status, 401, 'Missing Bearer token should return 401');

    const badAuth = await postJson(
      '/api/webhooks/membership',
      { action: 'grant_trial_7day', email: 'a@b.com' },
      { Authorization: 'Bearer wrong_secret' }
    );
    assert.strictEqual(badAuth.status, 401, 'Invalid Bearer token should return 401');
    console.log('✅ Test 1 passed: Missing/invalid Bearer token rejected with HTTP 401');

    // 2. grant_trial_7day ($99 7-Day Trial Pass)
    const trialRes = await postJson(
      '/api/webhooks/membership',
      {
        action: 'grant_trial_7day',
        email: '  Jordan.Smith@Example.COM ',
        first_name: 'Jordan',
        last_name: 'Smith',
        tier: 'trial_7day',
        duration_days: 7,
        source: 'skool_buy_now_99',
      },
      authHeaders
    );
    assert.strictEqual(trialRes.status, 200);
    assert.strictEqual(trialRes.data.ok, true);
    assert.strictEqual(trialRes.data.email, 'jordan.smith@example.com');
    assert.strictEqual(trialRes.data.action, 'grant_trial_7day');
    assert.strictEqual(trialRes.data.status, 'active');
    assert.strictEqual(trialRes.data.tier, 'trial_7day');
    assert.ok(trialRes.data.access_expires_at, 'access_expires_at must be set for 7-day trial');

    const trialUser = await findUserByEmail('jordan.smith@example.com');
    assert.ok(trialUser, 'User should be created in DB');
    assert.strictEqual(trialUser!.tier, 'futures_forex', 'All KDT tiers get full client access');
    assert.strictEqual(trialUser!.role, 'trader', 'KDT users must be normal traders');
    assert.strictEqual(trialUser!.mustChangePassword, true, 'New user prompted to set password on first login');
    console.log('✅ Test 2 passed: grant_trial_7day provisions full-access trader with 7-day expiry');

    // 3. First-login password setup -> session token works on protected API
    const checkFirst = await postJson('/api/admin/auth/check-email', { email: 'jordan.smith@example.com' });
    assert.strictEqual(checkFirst.data.status, 'preloaded_first_login');

    const setupPw = await postJson('/api/admin/auth/setup-first-password', {
      email: 'jordan.smith@example.com',
      password: 'MySkoolPassword123!',
    });
    assert.strictEqual(setupPw.status, 200);
    assert.ok(setupPw.data.token, 'First password setup should return session token');
    const sessionToken = setupPw.data.token as string;

    const apiAllowed = await getJson('/api/protected-signals-test', {
      Authorization: `Bearer ${sessionToken}`,
    });
    assert.strictEqual(apiAllowed.status, 200, 'Active trial user should access protected API');
    console.log('✅ Test 3 passed: First-login password setup & authenticated API access work');

    // 4. grant_monthly ($395 VIP) on upgraded trial user -> MUST clear access_expires_at = NULL
    const monthlyRes = await postJson(
      '/api/webhooks/membership',
      {
        action: 'grant_monthly',
        email: 'jordan.smith@example.com',
        first_name: 'Jordan',
        last_name: 'Smith',
        tier: 'vip',
        source: 'skool_subscription',
      },
      authHeaders
    );
    assert.strictEqual(monthlyRes.status, 200);
    assert.strictEqual(monthlyRes.data.ok, true);
    assert.strictEqual(monthlyRes.data.action, 'grant_monthly');
    assert.strictEqual(monthlyRes.data.status, 'active');
    assert.strictEqual(monthlyRes.data.tier, 'vip');
    assert.strictEqual(monthlyRes.data.access_expires_at, null, 'CRITICAL: grant_monthly must clear access_expires_at');

    const vipUser = await findUserByEmail('jordan.smith@example.com');
    assert.strictEqual(vipUser!.isTrial, false);
    assert.ok(!vipUser!.accessExpiresAt, 'DB access_expires_at must be NULL');
    assert.ok(!vipUser!.trialExpiresAt, 'DB trial_expires_at must be NULL');
    assert.strictEqual(vipUser!.membershipTier, 'vip');
    assert.strictEqual(vipUser!.tier, 'futures_forex');
    console.log('✅ Test 4 passed: grant_monthly upgrades user and clears access_expires_at = NULL');

    // 5. revoke with default 24-hour grace period -> stays active with grace countdown, then auto-locks when expired
    const graceRevoke = await postJson(
      '/api/webhooks/membership',
      {
        action: 'revoke',
        email: 'jordan.smith@example.com',
        reason: 'subscription_canceled',
        source: 'stripe_cancellation',
      },
      authHeaders
    );
    assert.strictEqual(graceRevoke.status, 200);
    assert.strictEqual(graceRevoke.data.ok, true);
    assert.strictEqual(graceRevoke.data.status, 'grace_period');
    assert.ok(graceRevoke.data.grace_expires_at, 'grace_expires_at should be set for 24h countdown');

    const duringGrace = await getJson('/api/protected-signals-test', {
      Authorization: `Bearer ${sessionToken}`,
    });
    assert.strictEqual(duringGrace.status, 200, 'User stays active during 24h grace countdown');

    // Fast-forward grace_expires_at into the past and run expiry sweep
    const userInGrace = (await findUserByEmail('jordan.smith@example.com'))!;
    userInGrace.graceExpiresAt = new Date(Date.now() - 60_000).toISOString();
    await upsertUser(userInGrace);

    const sweep = await checkGraceAndTimedAccessExpirations();
    assert.strictEqual(sweep.graceRevokedCount, 1, 'Expired 24h grace user should be auto-revoked');

    const afterGraceApi = await getJson('/api/protected-signals-test', {
      Authorization: `Bearer ${sessionToken}`,
    });
    assert.strictEqual(afterGraceApi.status, 401, 'Session token must be invalidated once 24h grace ends');
    assert.strictEqual(afterGraceApi.data.code, 'SESSION_REVOKED');
    console.log('✅ Test 5 passed: 24-hour grace countdown auto-revokes & invalidates session on expiry');

    // 6. Re-subscribe cleanly restores account (no hard-delete) + immediate revoke invalidates sessions instantly
    const resubRes = await postJson(
      '/api/webhooks/membership',
      {
        action: 'grant_monthly',
        email: 'jordan.smith@example.com',
        tier: 'premium',
        source: 'skool_subscription',
      },
      authHeaders
    );
    assert.strictEqual(resubRes.status, 200);
    assert.strictEqual(resubRes.data.status, 'active');
    assert.strictEqual(resubRes.data.tier, 'premium');

    const loginRes = await postJson('/api/admin/auth/login', {
      email: 'jordan.smith@example.com',
      password: 'MySkoolPassword123!',
    });
    assert.strictEqual(loginRes.status, 200, 'Existing password preserved after revoke + re-subscribe');
    const freshToken = loginRes.data.token as string;

    const immediateRevoke = await postJson(
      '/api/webhooks/membership',
      {
        action: 'revoke',
        email: 'jordan.smith@example.com',
        reason: 'subscription_canceled',
        source: 'stripe_cancellation',
        immediate: true,
      },
      authHeaders
    );
    assert.strictEqual(immediateRevoke.status, 200);
    assert.strictEqual(immediateRevoke.data.status, 'inactive');

    const immediateCheck = await getJson('/api/protected-signals-test', {
      Authorization: `Bearer ${freshToken}`,
    });
    assert.strictEqual(immediateCheck.status, 401, 'Immediate revoke invalidates active token instantly');
    assert.strictEqual(immediateCheck.data.code, 'SESSION_REVOKED');
    console.log('✅ Test 6 passed: Re-subscribe restores account & immediate revoke invalidates sessions instantly');

    // 7. revoke on unknown email -> HTTP 200 OK {"ok": true, "status": "not_found"}
    const unknownRevoke = await postJson(
      '/api/webhooks/membership',
      {
        action: 'revoke',
        email: 'nobody.here@example.com',
        reason: 'subscription_canceled',
        source: 'stripe_cancellation',
      },
      authHeaders
    );
    assert.strictEqual(unknownRevoke.status, 200);
    assert.deepStrictEqual(unknownRevoke.data, { ok: true, status: 'not_found' });
    console.log('✅ Test 7 passed: Unknown email revoke returns 200 OK { ok: true, status: "not_found" }');

    // 8. Expired 7-day trial auto-expiry blocks login & API with Skool upgrade link
    await postJson(
      '/api/webhooks/membership',
      {
        action: 'grant_trial_7day',
        email: 'expired.trial@example.com',
        first_name: 'Alex',
        last_name: 'Trader',
        duration_days: 7,
      },
      authHeaders
    );
    const expUser = (await findUserByEmail('expired.trial@example.com'))!;
    expUser.accessExpiresAt = new Date(Date.now() - 10_000).toISOString();
    expUser.trialExpiresAt = expUser.accessExpiresAt;
    await upsertUser(expUser);

    const checkExp = await postJson('/api/admin/auth/check-email', { email: 'expired.trial@example.com' });
    assert.strictEqual(checkExp.data.status, 'access_expired');
    assert.strictEqual(checkExp.data.upgradeUrl, 'https://www.skool.com/kingdom-day-traders-5840/about');
    console.log('✅ Test 8 passed: Expired 7-day trial blocks login with Skool upgrade prompt');

    console.log('\n🎉 ALL 8 MEMBERSHIP WEBHOOK & AUTH TESTS PASSED!');
  } finally {
    server.closeAllConnections?.();
    server.close();
    for (const f of [tmpDbPath, `${tmpDbPath}-shm`, `${tmpDbPath}-wal`]) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch {}
    }
  }
  process.exit(0);
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});

/**
 * Integration tests for Kajabi Public API reconciliation sync (PayPal + Stripe cancellations).
 *
 * Run with:
 *   NODE_ENV=test npx tsx src/__tests__/kajabi-sync.test.ts
 */
import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmpDbPath = path.join(os.tmpdir(), `manna-kajabi-sync-test-${Date.now()}.db`);
process.env.NODE_ENV = 'test';
process.env.SQLITE_DB_PATH = tmpDbPath;
process.env.DATABASE_URL = '';
process.env.MANNA_REVOKE_GRACE_HOURS = '24';
process.env.KAJABI_SITE_ID = '2147520923';
delete process.env.KAJABI_API_KEY;
delete process.env.KAJABI_API_SECRET;

async function runTests() {
  const { initializeDatabase } = await import('../db/database.js');
  const { upsertUser, findUserByEmail } = await import('../db/user-store.js');
  const { reconcileKajabiPurchases } = await import('../integrations/kajabi-sync.js');

  await initializeDatabase();

  try {
    // 1. Missing API keys -> silent safe skip
    const skipRes = await reconcileKajabiPurchases();
    assert.strictEqual(skipRes.ran, false);
    assert.ok(skipRes.skippedReason?.includes('not configured'));
    console.log('✅ 1. Skips safely when Kajabi API keys are not configured');

    process.env.KAJABI_API_KEY = 'test_client_id';
    process.env.KAJABI_API_SECRET = 'test_client_secret';

    // Seed users
    const now = new Date().toISOString();
    await upsertUser({
      id: 'u_kaj_active', name: 'Active Payer', email: 'active@example.com', role: 'trader',
      tier: 'futures_forex', marketAccess: 'all', status: 'active', subscriptionStatus: 'active',
      createdAt: now, membershipSource: 'kajabi', membershipTier: 'premium', sessionVersion: 1,
    });
    await upsertUser({
      id: 'u_kaj_canceled', name: 'PayPal Canceler', email: 'paypal.cancel@example.com', role: 'trader',
      tier: 'futures_forex', marketAccess: 'all', status: 'active', subscriptionStatus: 'active',
      createdAt: now, membershipSource: 'kajabi', membershipTier: 'premium', sessionVersion: 1,
    });
    await upsertUser({
      id: 'u_kaj_repaid', name: 'Returned Payer', email: 'repaid@example.com', role: 'trader',
      tier: 'futures_forex', marketAccess: 'all', status: 'inactive', subscriptionStatus: 'canceled',
      createdAt: now, membershipSource: 'kajabi', membershipTier: 'premium', sessionVersion: 2,
    });
    await upsertUser({
      id: 'u_skool', name: 'Skool Trader', email: 'skool.safe@example.com', role: 'trader',
      tier: 'futures_forex', marketAccess: 'all', status: 'active', subscriptionStatus: 'active',
      createdAt: now, membershipSource: 'skool_subscription', membershipTier: 'vip', sessionVersion: 1,
    });
    await upsertUser({
      id: 'u_admin', name: 'Admin Safe', email: 'admin.safe@example.com', role: 'admin',
      tier: 'futures_forex', marketAccess: 'all', status: 'active', subscriptionStatus: 'active',
      createdAt: now, membershipSource: 'kajabi', sessionVersion: 1,
    });

    const mockOkFetch: typeof fetch = async (input: any) => {
      const url = String(input);
      if (url.includes('/oauth/token')) {
        return new Response(JSON.stringify({ access_token: 'tok_123', expires_in: 3600 }), { status: 200 });
      }
      if (url.includes('filter[offer_id]=2151219298')) {
        return new Response(JSON.stringify({
          data: [
            { id: 'p1', type: 'purchases', attributes: { status: 'active', deactivated_at: null }, relationships: { customer: { data: { type: 'customers', id: 'c1' } } } },
            { id: 'p2', type: 'purchases', attributes: { status: 'canceled', deactivated_at: '2026-12-28T00:00:00Z' }, relationships: { customer: { data: { type: 'customers', id: 'c2' } } } },
            { id: 'p3', type: 'purchases', attributes: { status: 'active', deactivated_at: null }, relationships: { customer: { data: { type: 'customers', id: 'c3' } } } },
            { id: 'p4', type: 'purchases', attributes: { status: 'canceled', deactivated_at: '2026-12-28T00:00:00Z' }, relationships: { customer: { data: { type: 'customers', id: 'c4' } } } },
            { id: 'p5', type: 'purchases', attributes: { status: 'canceled', deactivated_at: '2026-12-28T00:00:00Z' }, relationships: { customer: { data: { type: 'customers', id: 'c5' } } } },
          ],
          included: [
            { id: 'c1', type: 'customers', attributes: { email: 'active@example.com' } },
            { id: 'c2', type: 'customers', attributes: { email: 'paypal.cancel@example.com' } },
            { id: 'c3', type: 'customers', attributes: { email: 'repaid@example.com' } },
            { id: 'c4', type: 'customers', attributes: { email: 'skool.safe@example.com' } },
            { id: 'c5', type: 'customers', attributes: { email: 'admin.safe@example.com' } },
          ],
          meta: { total_pages: 1 },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: [], included: [], meta: { total_pages: 1 } }), { status: 200 });
    };

    // 2. Reconcile active/canceled/repaid safely
    const res = await reconcileKajabiPurchases({ fetchImpl: mockOkFetch });
    assert.strictEqual(res.ran, true);
    assert.strictEqual(res.revokedCount, 1);
    assert.strictEqual(res.reactivatedCount, 1);

    const activeU = await findUserByEmail('active@example.com');
    assert.strictEqual(activeU!.status, 'active');
    assert.ok(!activeU!.graceExpiresAt);

    const cancelU = await findUserByEmail('paypal.cancel@example.com');
    assert.ok(cancelU!.graceExpiresAt, 'Canceled PayPal Kajabi member should enter 24h grace countdown');

    const repaidU = await findUserByEmail('repaid@example.com');
    assert.strictEqual(repaidU!.status, 'active', 'Returned Kajabi member should reactivate');

    const skoolU = await findUserByEmail('skool.safe@example.com');
    assert.strictEqual(skoolU!.status, 'active');
    assert.ok(!skoolU!.graceExpiresAt, 'Skool member must never be touched');

    const adminU = await findUserByEmail('admin.safe@example.com');
    assert.strictEqual(adminU!.status, 'active');
    assert.ok(!adminU!.graceExpiresAt, 'Admin must never be touched');
    console.log('✅ 2. Reconciles canceled PayPal member to grace, reactivates returned payer, protects Skool & Admin');

    // 3. Transient Kajabi API 500 -> aborts safely without modifying anyone
    const mockErrFetch: typeof fetch = async (input: any) => {
      if (String(input).includes('/oauth/token')) {
        return new Response(JSON.stringify({ access_token: 'tok_123', expires_in: 3600 }), { status: 200 });
      }
      return new Response('server error', { status: 500 });
    };
    const errRes = await reconcileKajabiPurchases({ fetchImpl: mockErrFetch });
    assert.strictEqual(errRes.ran, false);
    assert.ok(errRes.error?.includes('500'));
    assert.strictEqual((await findUserByEmail('active@example.com'))!.status, 'active');
    console.log('✅ 3. Aborts safely on Kajabi API 500 without revoking any active members');

    console.log('\n🎉 ALL 3 KAJABI API SYNC TESTS PASSED!');
  } finally {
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

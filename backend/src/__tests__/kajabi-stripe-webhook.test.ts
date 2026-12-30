/**
 * End-to-end integration tests for Kajabi & Stripe automated membership webhooks.
 *
 * Run with:
 *   NODE_ENV=test npx tsx src/__tests__/kajabi-stripe-webhook.test.ts
 */
import assert from 'assert';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import express from 'express';

const tmpDbPath = path.join(os.tmpdir(), `manna-kajabi-stripe-test-${Date.now()}.db`);
process.env.NODE_ENV = 'test';
process.env.SQLITE_DB_PATH = tmpDbPath;
process.env.DATABASE_URL = '';
process.env.MANNA_WEBHOOK_SECRET = 'test_kajabi_secret_2026';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_stripe_secret_2026';
process.env.MANNA_REVOKE_GRACE_HOURS = '24';

function signStripe(rawBody: string, secret: string, ts?: number): string {
  const timestamp = ts ?? Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex');
  return `t=${timestamp},v1=${sig}`;
}

async function runTests() {
  const { initializeDatabase } = await import('../db/database.js');
  const { findUserByEmail, upsertUser } = await import('../db/user-store.js');
  const { default: webhookRoutes } = await import('../api/webhook-routes.js');

  await initializeDatabase();

  const app = express();
  app.use(express.json({
    verify: (req: any, _res, buf: Buffer) => {
      if (req.originalUrl?.startsWith('/api/webhooks/stripe')) {
        req.rawBody = Buffer.from(buf);
      }
    },
  }));
  app.use('/api/webhooks', webhookRoutes);

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const postRaw = async (urlPath: string, rawBody: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: rawBody,
    });
    const data = await res.json();
    return { status: res.status, data };
  };

  try {
    // 1. Kajabi auth check
    const noAuth = await postRaw('/api/webhooks/kajabi', JSON.stringify({ event: 'purchase.created', payload: { offer: { id: '2151219298' }, member: { email: 'a@b.com' } } }));
    assert.strictEqual(noAuth.status, 401);
    const badAuth = await postRaw('/api/webhooks/kajabi?secret=wrong', JSON.stringify({ event: 'purchase.created' }));
    assert.strictEqual(badAuth.status, 401);
    console.log('✅ 1. Kajabi webhook rejects missing/invalid secrets with 401');

    // 2. Non-Manna KDT offer is safely ignored
    const ignored = await postRaw(
      '/api/webhooks/kajabi?secret=test_kajabi_secret_2026',
      JSON.stringify({
        event: 'purchase.created',
        payload: {
          offer: { id: '9999999999', title: 'KDT Trading Academy' },
          member: { name: 'Other Student', email: 'course.only@example.com' },
        },
      })
    );
    assert.strictEqual(ignored.status, 200);
    assert.strictEqual(ignored.data.ignored, true);
    assert.strictEqual(await findUserByEmail('course.only@example.com'), undefined);
    console.log('✅ 2. Non-Manna Kajabi offers safely ignored');

    // 3. 7-Day Trading Accelerator (2151570964)
    const trialRes = await postRaw(
      '/api/webhooks/kajabi?secret=test_kajabi_secret_2026',
      JSON.stringify({
        event: 'purchase.created',
        payload: {
          offer: { id: '2151570964', title: 'Manna 7-Day Trading Accelerator' },
          member: { name: 'Taylor New', email: 'Taylor.New@Example.com' },
        },
      })
    );
    assert.strictEqual(trialRes.status, 200);
    assert.strictEqual(trialRes.data.tier, 'trial_7day');
    assert.ok(trialRes.data.access_expires_at);
    assert.ok(trialRes.data.activate_url.includes('mannaedgemarkets.com/activate?email=taylor.new%40example.com'));
    const tUser = await findUserByEmail('taylor.new@example.com');
    assert.ok(tUser);
    assert.strictEqual(tUser!.mustChangePassword, true);
    assert.strictEqual(tUser!.membershipSource, 'kajabi');
    console.log('✅ 3. Kajabi 7-Day Accelerator provisions trial user with activate_url');

    // 4. 2-Month Fast Track (2151570992) -> ~60 days
    const ftRes = await postRaw(
      '/api/webhooks/kajabi?secret=test_kajabi_secret_2026',
      JSON.stringify({
        event: 'purchase.created',
        payload: {
          offer: { id: 2151570992, title: 'Manna Fast Track' },
          member: { name: 'Casey Track', email: 'casey@example.com' },
        },
      })
    );
    assert.strictEqual(ftRes.status, 200);
    assert.strictEqual(ftRes.data.tier, 'fast_track_2mo');
    const daysAhead = (new Date(ftRes.data.access_expires_at).getTime() - Date.now()) / (86400 * 1000);
    assert.ok(daysAhead > 59 && daysAhead < 61, `Expected ~60 days, got ${daysAhead}`);
    console.log('✅ 4. Kajabi 2-Month Fast Track sets 60-day expiry');

    // 5. Upgrade 7-day user to Live Coaching VIP (2151570990) -> clears access_expires_at
    const vipRes = await postRaw(
      '/api/webhooks/kajabi?secret=test_kajabi_secret_2026',
      JSON.stringify({
        event: 'purchase.created',
        payload: {
          offer: { id: '2151570990', title: 'Manna Edge Markets + Live Coaching' },
          member: { name: 'Taylor New', email: 'taylor.new@example.com' },
        },
      })
    );
    assert.strictEqual(vipRes.status, 200);
    assert.strictEqual(vipRes.data.tier, 'vip');
    assert.strictEqual(vipRes.data.access_expires_at, null);
    console.log('✅ 5. Kajabi VIP upgrade clears expiry cleanly');

    // 6. Legacy MANNA Edge Finder offer (2151219298) via flat payload
    const legRes = await postRaw(
      '/api/webhooks/kajabi?secret=test_kajabi_secret_2026',
      JSON.stringify({
        offer_id: '2151219298',
        member_email: 'legacy.buyer@example.com',
        member_name: 'Morgan Legacy',
      })
    );
    assert.strictEqual(legRes.status, 200);
    assert.strictEqual(legRes.data.tier, 'premium');
    console.log('✅ 6. Kajabi legacy offer flat payload provisions premium');

    // 7. Kajabi cancellation triggers 24h grace countdown
    const cancelRes = await postRaw(
      '/api/webhooks/kajabi?secret=test_kajabi_secret_2026',
      JSON.stringify({
        event: 'subscription.canceled',
        payload: { offer: { id: '2151219298' }, member: { email: 'legacy.buyer@example.com' } },
      })
    );
    assert.strictEqual(cancelRes.status, 200);
    assert.strictEqual(cancelRes.data.status, 'grace_period');
    console.log('✅ 7. Kajabi cancellation starts 24h grace period');

    // 8. Stripe signature check rejects tampered payload
    const badStripe = await postRaw('/api/webhooks/stripe', '{"type":"invoice.payment_failed"}', { 'Stripe-Signature': 't=123,v1=deadbeef' });
    assert.strictEqual(badStripe.status, 401);
    console.log('✅ 8. Stripe webhook rejects invalid HMAC signature with 401');

    // 9. Stripe invoice.payment_failed triggers grace on Kajabi member
    const failBody = JSON.stringify({
      type: 'invoice.payment_failed',
      data: { object: { customer_email: 'taylor.new@example.com' } },
    });
    const failRes = await postRaw('/api/webhooks/stripe', failBody, {
      'Stripe-Signature': signStripe(failBody, process.env.STRIPE_WEBHOOK_SECRET!),
    });
    assert.strictEqual(failRes.status, 200);
    assert.strictEqual(failRes.data.status, 'grace_period');
    console.log('✅ 9. Stripe payment_failed triggers grace countdown on Kajabi member');

    // 10. Stripe invoice.payment_succeeded renewal clears grace
    const renewBody = JSON.stringify({
      type: 'invoice.payment_succeeded',
      data: { object: { customer_email: 'taylor.new@example.com', billing_reason: 'subscription_cycle' } },
    });
    const renewRes = await postRaw('/api/webhooks/stripe', renewBody, {
      'Stripe-Signature': signStripe(renewBody, process.env.STRIPE_WEBHOOK_SECRET!),
    });
    assert.strictEqual(renewRes.status, 200);
    assert.strictEqual(renewRes.data.status, 'active');
    const renewedUser = await findUserByEmail('taylor.new@example.com');
    assert.ok(!renewedUser!.graceExpiresAt);
    console.log('✅ 10. Stripe renewal clears grace countdown');

    // 11. Stripe charge.refunded immediately revokes Kajabi member & increments sessionVersion
    const refBody = JSON.stringify({
      type: 'charge.refunded',
      data: { object: { billing_details: { email: 'taylor.new@example.com' }, refunded: true } },
    });
    const refRes = await postRaw('/api/webhooks/stripe', refBody, {
      'Stripe-Signature': signStripe(refBody, process.env.STRIPE_WEBHOOK_SECRET!),
    });
    assert.strictEqual(refRes.status, 200);
    assert.strictEqual(refRes.data.status, 'inactive');
    const revUser = await findUserByEmail('taylor.new@example.com');
    assert.strictEqual(revUser!.sessionVersion, 2);
    console.log('✅ 11. Stripe full refund immediately revokes & bumps sessionVersion');

    // 12. Stripe event ignores Skool member & Admin safely
    await upsertUser({
      id: 'usr_skool_1', name: 'Skool User', email: 'skool@example.com', role: 'trader',
      tier: 'futures_forex', marketAccess: 'all', status: 'active', subscriptionStatus: 'active',
      createdAt: new Date().toISOString(), membershipSource: 'skool_subscription', sessionVersion: 1,
    });
    await upsertUser({
      id: 'usr_adm_1', name: 'Admin User', email: 'admin@example.com', role: 'admin',
      tier: 'futures_forex', marketAccess: 'all', status: 'active', subscriptionStatus: 'active',
      createdAt: new Date().toISOString(), membershipSource: 'kajabi', sessionVersion: 1,
    });
    const skoolBody = JSON.stringify({ type: 'customer.subscription.deleted', data: { object: { customer_email: 'skool@example.com' } } });
    const skoolRes = await postRaw('/api/webhooks/stripe', skoolBody, { 'Stripe-Signature': signStripe(skoolBody, process.env.STRIPE_WEBHOOK_SECRET!) });
    assert.strictEqual(skoolRes.data.ignored, true);
    assert.strictEqual(skoolRes.data.reason, 'non_kajabi_member');
    const admBody = JSON.stringify({ type: 'customer.subscription.deleted', data: { object: { customer_email: 'admin@example.com' } } });
    const admRes = await postRaw('/api/webhooks/stripe', admBody, { 'Stripe-Signature': signStripe(admBody, process.env.STRIPE_WEBHOOK_SECRET!) });
    assert.strictEqual(admRes.data.ignored, true);
    assert.strictEqual(admRes.data.reason, 'admin_protected');
    console.log('✅ 12. Stripe webhook safely protects Skool & Admin accounts');

    console.log('\n🎉 ALL 12 KAJABI & STRIPE WEBHOOK TESTS PASSED!');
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

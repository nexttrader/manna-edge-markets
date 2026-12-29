process.env.NODE_ENV = 'test';
import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { initializeDatabase, queryDb } from '../db/database.js';
import { addUser, findUserByEmail, upsertUser } from '../db/user-store.js';
import {
  isMemberStrictlyActive,
  createPasswordResetToken,
  verifyPasswordResetToken,
  consumePasswordResetToken,
  hashResetToken,
  RESET_RATE_LIMIT_MAX,
} from '../auth/password-reset.js';

async function run() {
  console.log('🧪 Starting Self-Service Password Reset Tests...\n');

  const testDbPath = path.resolve(__dirname, '../../../killzone.db');
  // Use an isolated in-place test user set and clean up afterward
  await initializeDatabase();

  const suffix = Date.now();
  const activeEmail = `pwreset_active_${suffix}@example.com`;
  const inactiveEmail = `pwreset_inactive_${suffix}@example.com`;
  const pausedEmail = `pwreset_paused_${suffix}@example.com`;
  const expiredTrialEmail = `pwreset_expired_${suffix}@example.com`;

  try {
    // Seed test users
    const activeUser = await addUser({
      name: 'Active Tester',
      email: activeEmail,
      password: 'oldPassword123',
      mustChangePassword: false,
      role: 'trader',
      tier: 'futures_forex',
      isTrial: false,
    });
    activeUser.status = 'active';
    activeUser.subscriptionStatus = 'active';
    activeUser.isTrial = false;
    activeUser.trialExpiresAt = undefined;
    activeUser.accessExpiresAt = undefined;
    await upsertUser(activeUser);

    const inactiveUser = await addUser({
      name: 'Inactive Tester',
      email: inactiveEmail,
      password: 'oldPassword123',
      mustChangePassword: false,
      role: 'trader',
      tier: 'futures_forex',
      isTrial: false,
    });
    inactiveUser.status = 'inactive';
    inactiveUser.subscriptionStatus = 'canceled';
    await upsertUser(inactiveUser);

    const pausedUser = await addUser({
      name: 'Paused Tester',
      email: pausedEmail,
      password: 'oldPassword123',
      mustChangePassword: false,
      role: 'trader',
      tier: 'futures_forex',
      isTrial: false,
    });
    pausedUser.status = 'paused';
    pausedUser.subscriptionStatus = 'paused';
    await upsertUser(pausedUser);

    const expiredUser = await addUser({
      name: 'Expired Trial Tester',
      email: expiredTrialEmail,
      password: 'oldPassword123',
      mustChangePassword: false,
      role: 'trader',
      tier: 'futures_forex',
      isTrial: true,
      trialDays: -2,
    });
    expiredUser.trialExpiresAt = new Date(Date.now() - 2 * 86400_000).toISOString();
    expiredUser.accessExpiresAt = expiredUser.trialExpiresAt;
    await upsertUser(expiredUser);

    // 1. Strict active checks
    assert.strictEqual((await isMemberStrictlyActive(activeUser)).active, true, 'Active member must pass');
    assert.strictEqual((await isMemberStrictlyActive(inactiveUser)).active, false, 'Inactive member must be blocked');
    assert.strictEqual((await isMemberStrictlyActive(pausedUser)).active, false, 'Paused member must be blocked');
    assert.strictEqual((await isMemberStrictlyActive(expiredUser)).active, false, 'Expired trial member must be blocked');
    console.log('✅ TEST 1: Active-only gating blocks inactive, paused, and expired accounts');

    // 2. Token creation hashes token and never stores raw token
    const issued = await createPasswordResetToken(activeUser, '127.0.0.1');
    assert.strictEqual(issued.success, true, 'Active user token creation should succeed');
    assert.ok(issued.rawToken && issued.rawToken.length >= 32, 'Token should be cryptographically long');

    const storedRows = await queryDb<any>(
      'SELECT token_hash FROM password_reset_tokens WHERE user_id = ?',
      [activeUser.id]
    );
    assert.strictEqual(storedRows.length, 1);
    assert.strictEqual(storedRows[0].token_hash, hashResetToken(issued.rawToken!));
    assert.notStrictEqual(storedRows[0].token_hash, issued.rawToken, 'Raw token must NEVER be stored');
    console.log('✅ TEST 2: Reset token is SHA-256 hashed at rest');

    // 3. Token verification passes for active user and rejects wrong token
    const badCheck = await verifyPasswordResetToken('invalid_token_value_1234567890');
    assert.strictEqual(badCheck.valid, false);
    const goodCheck = await verifyPasswordResetToken(issued.rawToken!);
    assert.strictEqual(goodCheck.valid, true);
    assert.strictEqual(goodCheck.user?.email.toLowerCase(), activeEmail);
    console.log('✅ TEST 3: Verify accepts valid token and rejects forged token');

    // 4. Re-check blocks reset if member becomes inactive AFTER receiving token
    const suspendedNow = { ...activeUser, status: 'inactive' as const };
    await upsertUser(suspendedNow);
    const suspendedVerify = await verifyPasswordResetToken(issued.rawToken!);
    assert.strictEqual(suspendedVerify.valid, false, 'Token must fail once membership becomes inactive');
    const suspendedConsume = await consumePasswordResetToken(issued.rawToken!, 'NewStrongPass99');
    assert.strictEqual(suspendedConsume.success, false, 'Consume must fail once membership becomes inactive');
    // Restore active
    await upsertUser(activeUser);
    console.log('✅ TEST 4: Membership deactivation after token issue blocks reset');

    // 5. Reject weak password
    const weakRes = await consumePasswordResetToken(issued.rawToken!, '123');
    assert.strictEqual(weakRes.success, false);
    assert.strictEqual(weakRes.code, 'WEAK_PASSWORD');

    // 6. Complete reset updates password, clears mustChangePassword, bumps sessionVersion
    const prevSv = activeUser.sessionVersion || 1;
    const consumeRes = await consumePasswordResetToken(issued.rawToken!, 'NewStrongPass99');
    assert.strictEqual(consumeRes.success, true, 'Valid reset should succeed');
    const refreshed = await findUserByEmail(activeEmail);
    assert.strictEqual(refreshed?.password, 'NewStrongPass99');
    assert.strictEqual(refreshed?.mustChangePassword, false);
    assert.strictEqual(refreshed?.sessionVersion, prevSv + 1, 'sessionVersion must increment to revoke old sessions');
    console.log('✅ TEST 5: Password updated and old sessions revoked');

    // 7. Single-use enforcement
    const reuseRes = await consumePasswordResetToken(issued.rawToken!, 'AnotherPass99');
    assert.strictEqual(reuseRes.success, false);
    assert.strictEqual(reuseRes.code, 'TOKEN_USED');
    console.log('✅ TEST 6: Reset token is strictly single-use');

    // 8. Expired token check
    const issued2 = await createPasswordResetToken(activeUser, '127.0.0.1');
    await queryDb(
      'UPDATE password_reset_tokens SET expires_at = ? WHERE token_hash = ?',
      [new Date(Date.now() - 60_000).toISOString(), hashResetToken(issued2.rawToken!)]
    );
    const expCheck = await verifyPasswordResetToken(issued2.rawToken!);
    assert.strictEqual(expCheck.valid, false);
    assert.strictEqual(expCheck.code, 'TOKEN_EXPIRED');
    console.log('✅ TEST 7: Expired token rejected');

    // 9. Rate limit enforcement
    for (let i = 0; i < RESET_RATE_LIMIT_MAX; i++) {
      await createPasswordResetToken(activeUser, '127.0.0.1');
    }
    const rateLimited = await createPasswordResetToken(activeUser, '127.0.0.1');
    assert.strictEqual(rateLimited.success, false);
    assert.strictEqual(rateLimited.code, 'RATE_LIMITED');
    console.log('✅ TEST 8: Per-user hourly rate limit enforced');

    console.log('\n🎉 ALL 8 PASSWORD RESET TESTS PASSED!\n');
  } finally {
    // Cleanup test rows
    for (const em of [activeEmail, inactiveEmail, pausedEmail, expiredTrialEmail]) {
      await queryDb('DELETE FROM password_reset_tokens WHERE LOWER(email) = ?', [em]);
      await queryDb('DELETE FROM admin_audit_logs WHERE LOWER(admin_email) = ?', [em]);
      await queryDb('DELETE FROM user_profiles WHERE LOWER(email) = ?', [em]);
    }
    if (!fs.existsSync(testDbPath)) {
      console.log('Note: DB file not at default path');
    }
  }
}

run().catch((err) => {
  console.error('❌ PASSWORD RESET TEST FAILED:', err);
  process.exit(1);
});

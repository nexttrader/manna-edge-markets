import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import { findUserByEmail, upsertUser, UserProfile } from '../db/user-store.js';
import { recordAuditLog, sendNotificationToUser } from '../db/user-management-store.js';
import { publishEvents } from '../notifications/signal-events.js';
import { MANNA_LOGIN_URL, SKOOL_UPGRADE_URL } from '../auth/session-auth.js';

const router = Router();

const ALLOWED_MONTHLY_TIERS = new Set(['premium', 'vip']);

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

function verifyWebhookBearer(req: Request, res: Response): boolean {
  const configuredSecret = (process.env.MANNA_WEBHOOK_SECRET || '').trim();
  const authHeader = (req.headers.authorization || '').trim();

  if (!configuredSecret) {
    res.status(401).json({
      ok: false,
      error: 'Webhook secret is not configured on the server (MANNA_WEBHOOK_SECRET).',
    });
    return false;
  }

  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ ok: false, error: 'Unauthorized: missing Bearer token' });
    return false;
  }

  const providedToken = authHeader.slice(7).trim();
  if (!providedToken || !constantTimeTokenMatch(providedToken, configuredSecret)) {
    res.status(401).json({ ok: false, error: 'Unauthorized: invalid Bearer token' });
    return false;
  }

  return true;
}

function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

function buildDisplayName(firstName: unknown, lastName: unknown, email: string, fallback?: string): string {
  const parts = [
    typeof firstName === 'string' ? firstName.trim() : '',
    typeof lastName === 'string' ? lastName.trim() : '',
  ].filter(Boolean);
  if (parts.length > 0) return parts.join(' ');
  if (fallback && fallback.trim()) return fallback.trim();
  const prefix = email.split('@')[0] || 'Trader';
  return prefix
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function getDefaultGraceHours(): number {
  const envRaw = process.env.MANNA_REVOKE_GRACE_HOURS;
  if (envRaw !== undefined && envRaw.trim() !== '') {
    const parsed = Number(envRaw);
    if (!Number.isNaN(parsed) && parsed >= 0) return parsed;
  }
  return 24;
}

// Health check endpoint (does not expose secrets)
router.get('/membership/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    endpoint: '/api/webhooks/membership',
    secretConfigured: Boolean((process.env.MANNA_WEBHOOK_SECRET || '').trim()),
    defaultRevokeGraceHours: getDefaultGraceHours(),
  });
});

/**
 * POST /api/webhooks/membership
 * Kingdom Day Traders · Skool & Stripe (via Zapier) Automated Membership Webhook
 *
 * Supported actions:
 *  - grant_trial_7day  ($99 7-Day Trial Pass -> full Manna client access + 7-day expiry)
 *  - grant_monthly     ($297/mo "premium" or $395/mo "vip" -> full Manna client access, clears access_expires_at = NULL)
 *  - revoke            (Subscription canceled / payment failed -> 24h grace countdown by default, or instant cut-off if immediate=true / grace_hours=0)
 *  - renew             (Optional: Stripe Invoice Paid -> refreshes 30-day renewal reminder & clears grace)
 *  - payment_warning   (Optional: Stripe Invoice Payment Failed -> triggers 24h grace warning banner)
 */
router.post('/membership', async (req: Request, res: Response) => {
  if (!verifyWebhookBearer(req, res)) {
    return;
  }

  try {
    const body = req.body || {};
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    const email = normalizeEmail(body.email);

    if (!action) {
      return res.status(400).json({ ok: false, error: 'Missing required field: action' });
    }
    if (!email || !email.includes('@')) {
      return res.status(400).json({ ok: false, error: 'Missing or invalid required field: email' });
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const existing = await findUserByEmail(email);

    // =========================================================
    // A. $99 7-Day Trial Pass (grant_trial_7day)
    // =========================================================
    if (action === 'grant_trial_7day') {
      const durationDays =
        typeof body.duration_days === 'number' && body.duration_days > 0
          ? body.duration_days
          : Number(body.duration_days) > 0
            ? Number(body.duration_days)
            : 7;

      const accessExpiresAt = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000).toISOString();
      const source = typeof body.source === 'string' && body.source.trim() ? body.source.trim() : 'skool_buy_now_99';
      const displayName = buildDisplayName(body.first_name, body.last_name, email, existing?.name);
      const isNewUser = !existing;

      const userRecord: UserProfile = existing
        ? {
            ...existing,
            name: displayName,
            role: existing.role === 'admin' || existing.role === 'super_admin' ? existing.role : 'trader',
            tier: 'futures_forex',
            marketAccess: 'all',
            status: 'active',
            subscriptionStatus: 'trialing',
            subscriptionStart: nowIso,
            subscriptionEnd: undefined,
            billingCycle: 'custom',
            autoRenew: false,
            isTrial: true,
            trialStartedAt: nowIso,
            trialExpiresAt: accessExpiresAt,
            trialDaysRemaining: durationDays,
            trialExpired: false,
            deletedAt: undefined,
            purgeAt: undefined,
            daysRemaining: undefined,
            membershipTier: 'trial_7day',
            accessExpiresAt,
            membershipSource: source,
            billingRenewalAt: undefined,
            graceExpiresAt: undefined,
            revokedReason: undefined,
            sessionVersion: existing.sessionVersion || 1,
            lastActive: existing.lastActive || 'Activated via KDT 7-Day Pass',
          }
        : {
            id: `usr_kdt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: displayName,
            email,
            password: `kdt_${crypto.randomBytes(8).toString('hex')}`,
            mustChangePassword: true, // Option 1: user sets their password on first login with their Skool email
            role: 'trader',
            tier: 'futures_forex', // Full Manna Edge Markets + EdgeFinder client access
            marketAccess: 'all',
            status: 'active',
            subscriptionStatus: 'trialing',
            subscriptionStart: nowIso,
            billingCycle: 'custom',
            autoRenew: false,
            createdAt: nowIso,
            lastActive: 'Provisioned via KDT 7-Day Pass',
            preferredMarket: 'Both',
            riskLimit: '1%',
            signalsViewed: 0,
            watchlistCount: 0,
            isTrial: true,
            trialStartedAt: nowIso,
            trialExpiresAt: accessExpiresAt,
            trialDaysRemaining: durationDays,
            trialExpired: false,
            trialExtendedCount: 0,
            membershipTier: 'trial_7day',
            accessExpiresAt,
            membershipSource: source,
            sessionVersion: 1,
          };

      await upsertUser(userRecord);

      await sendNotificationToUser(
        userRecord.id,
        'Welcome to Manna Edge Markets (7-Day Pass)',
        `Your ${durationDays}-day full-access pass is live! Sign in at ${MANNA_LOGIN_URL} using ${email}. Upgrade anytime on Skool to stay uninterrupted.`,
        'general'
      ).catch(() => {});

      await recordAuditLog({
        adminEmail: 'KDT Membership Webhook',
        adminRole: 'super_admin',
        action: 'WEBHOOK_GRANT_TRIAL_7DAY',
        targetUserId: userRecord.id,
        detailsJson: JSON.stringify({ email, tier: 'trial_7day', durationDays, accessExpiresAt, source, isNewUser }),
      }).catch(() => {});

      publishEvents.emit('membership_updated', {
        email,
        userId: userRecord.id,
        action: 'grant_trial_7day',
        status: 'active',
        membershipTier: 'trial_7day',
        accessExpiresAt,
        graceExpiresAt: null,
      });

      return res.status(200).json({
        ok: true,
        email,
        action: 'grant_trial_7day',
        status: 'active',
        tier: 'trial_7day',
        access_expires_at: accessExpiresAt,
        is_new_user: isNewUser,
        login_url: MANNA_LOGIN_URL,
      });
    }

    // =========================================================
    // B. Monthly Subscription (grant_monthly — $297 Premium or $395 VIP)
    // =========================================================
    if (action === 'grant_monthly') {
      const requestedTier = typeof body.tier === 'string' ? body.tier.trim().toLowerCase() : '';
      if (!ALLOWED_MONTHLY_TIERS.has(requestedTier)) {
        return res.status(400).json({
          ok: false,
          error: 'Invalid tier for grant_monthly. Allowed values: "premium" or "vip".',
        });
      }

      const source = typeof body.source === 'string' && body.source.trim() ? body.source.trim() : 'skool_subscription';
      const displayName = buildDisplayName(body.first_name, body.last_name, email, existing?.name);
      const isNewUser = !existing;
      const billingRenewalAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();

      const userRecord: UserProfile = existing
        ? {
            ...existing,
            name: displayName,
            role: existing.role === 'admin' || existing.role === 'super_admin' ? existing.role : 'trader',
            tier: 'futures_forex', // Full Manna Edge Markets + EdgeFinder client access across all KDT tiers
            marketAccess: 'all',
            status: 'active',
            subscriptionStatus: 'active',
            subscriptionStart: nowIso,
            subscriptionEnd: undefined, // Managed by Skool/Stripe auto-renew; never auto-locked on day 30
            billingCycle: 'monthly',
            autoRenew: true,
            pauseStartDate: undefined,
            pauseResumeDate: undefined,
            pausedRemainingDays: undefined,
            deletedAt: undefined,
            purgeAt: undefined,
            daysRemaining: undefined,
            // CRITICAL: Clear trial and access_expires_at so upgraded 7-day trial users are NOT locked out on Day 8
            isTrial: false,
            trialStartedAt: undefined,
            trialExpiresAt: undefined,
            trialDaysRemaining: undefined,
            trialExpired: false,
            membershipTier: requestedTier,
            accessExpiresAt: undefined,
            membershipSource: source,
            billingRenewalAt,
            graceExpiresAt: undefined,
            revokedReason: undefined,
            sessionVersion: existing.sessionVersion || 1,
            lastActive: existing.lastActive || `Activated via KDT ${requestedTier.toUpperCase()}`,
          }
        : {
            id: `usr_kdt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: displayName,
            email,
            password: `kdt_${crypto.randomBytes(8).toString('hex')}`,
            mustChangePassword: true, // Option 1: user sets their password on first login with their Skool email
            role: 'trader',
            tier: 'futures_forex',
            marketAccess: 'all',
            status: 'active',
            subscriptionStatus: 'active',
            subscriptionStart: nowIso,
            subscriptionEnd: undefined,
            billingCycle: 'monthly',
            autoRenew: true,
            createdAt: nowIso,
            lastActive: `Provisioned via KDT ${requestedTier.toUpperCase()}`,
            preferredMarket: 'Both',
            riskLimit: '1%',
            signalsViewed: 0,
            watchlistCount: 0,
            isTrial: false,
            trialExpired: false,
            trialExtendedCount: 0,
            membershipTier: requestedTier,
            accessExpiresAt: undefined,
            membershipSource: source,
            billingRenewalAt,
            graceExpiresAt: undefined,
            revokedReason: undefined,
            sessionVersion: 1,
          };

      await upsertUser(userRecord);

      await sendNotificationToUser(
        userRecord.id,
        `Manna Edge ${requestedTier.toUpperCase()} Activated`,
        `Your full-access monthly membership (${requestedTier.toUpperCase()}) is active. Welcome to Manna Edge Markets!`,
        'general'
      ).catch(() => {});

      await recordAuditLog({
        adminEmail: 'KDT Membership Webhook',
        adminRole: 'super_admin',
        action: 'WEBHOOK_GRANT_MONTHLY',
        targetUserId: userRecord.id,
        detailsJson: JSON.stringify({
          email,
          tier: requestedTier,
          source,
          isNewUser,
          clearedAccessExpiresAt: true,
          billingRenewalAt,
        }),
      }).catch(() => {});

      publishEvents.emit('membership_updated', {
        email,
        userId: userRecord.id,
        action: 'grant_monthly',
        status: 'active',
        membershipTier: requestedTier,
        accessExpiresAt: null,
        graceExpiresAt: null,
        billingRenewalAt,
      });

      return res.status(200).json({
        ok: true,
        email,
        action: 'grant_monthly',
        status: 'active',
        tier: requestedTier,
        access_expires_at: null,
        is_new_user: isNewUser,
        login_url: MANNA_LOGIN_URL,
      });
    }

    // =========================================================
    // C. Subscription Canceled / Payment Failed (revoke)
    // =========================================================
    if (action === 'revoke') {
      if (!existing) {
        // Spec requirement: return 200 OK so Zapier does not retry endlessly
        return res.status(200).json({ ok: true, status: 'not_found' });
      }

      // Safety guard: never lock out admin/super_admin staff via external webhook
      if (existing.role === 'admin' || existing.role === 'super_admin') {
        return res.status(200).json({
          ok: true,
          email,
          action: 'revoke',
          status: existing.status,
          tier: existing.membershipTier || existing.tier,
          access_expires_at: null,
          note: 'Admin account protected from external webhook revocation.',
        });
      }

      const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'subscription_canceled';
      const source = typeof body.source === 'string' && body.source.trim() ? body.source.trim() : 'stripe_cancellation';

      let graceHours = getDefaultGraceHours();
      if (body.immediate === true || body.grace_hours === 0 || body.grace_hours === '0') {
        graceHours = 0;
      } else if (body.grace_hours !== undefined && !Number.isNaN(Number(body.grace_hours)) && Number(body.grace_hours) >= 0) {
        graceHours = Number(body.grace_hours);
      }

      if (graceHours > 0) {
        const graceExpiresAt = new Date(now.getTime() + graceHours * 60 * 60 * 1000).toISOString();
        const updatedUser: UserProfile = {
          ...existing,
          status: 'active', // Remains active during the 24-hour grace window with countdown banner
          subscriptionStatus: 'canceled',
          autoRenew: false,
          graceExpiresAt,
          revokedReason: reason,
          membershipSource: source,
          billingRenewalAt: undefined,
        };

        await upsertUser(updatedUser);

        await sendNotificationToUser(
          updatedUser.id,
          `Action Needed: ${graceHours} Hours Left to Stay Active`,
          `Your Skool membership was disconnected (${reason.replace(/_/g, ' ')}). You have ${graceHours} hours left to renew at ${SKOOL_UPGRADE_URL} before Manna Edge Markets access pauses.`,
          'sub_expiring'
        ).catch(() => {});

        await recordAuditLog({
          adminEmail: 'KDT Membership Webhook',
          adminRole: 'super_admin',
          action: 'WEBHOOK_REVOKE_GRACE_STARTED',
          targetUserId: updatedUser.id,
          detailsJson: JSON.stringify({ email, reason, source, graceHours, graceExpiresAt }),
        }).catch(() => {});

        publishEvents.emit('membership_updated', {
          email,
          userId: updatedUser.id,
          action: 'revoke',
          status: 'grace_period',
          membershipTier: updatedUser.membershipTier || updatedUser.tier,
          accessExpiresAt: graceExpiresAt,
          graceExpiresAt,
          reason,
        });

        return res.status(200).json({
          ok: true,
          email,
          action: 'revoke',
          status: 'grace_period',
          tier: updatedUser.membershipTier || updatedUser.tier,
          access_expires_at: graceExpiresAt,
          grace_expires_at: graceExpiresAt,
          grace_hours: graceHours,
        });
      }

      // Immediate revocation: set status = "inactive" & invalidate all active sessions immediately
      const nextSessionVersion = (existing.sessionVersion || 1) + 1;
      const revokedUser: UserProfile = {
        ...existing,
        status: 'inactive',
        subscriptionStatus: 'canceled',
        autoRenew: false,
        graceExpiresAt: undefined,
        billingRenewalAt: undefined,
        revokedReason: reason,
        membershipSource: source,
        sessionVersion: nextSessionVersion,
      };

      await upsertUser(revokedUser);

      await sendNotificationToUser(
        revokedUser.id,
        'Membership Paused',
        `Your Manna Edge Markets access has been paused (${reason.replace(/_/g, ' ')}). Renew anytime on Skool (${SKOOL_UPGRADE_URL}) to restore instant access.`,
        'sub_expiring'
      ).catch(() => {});

      await recordAuditLog({
        adminEmail: 'KDT Membership Webhook',
        adminRole: 'super_admin',
        action: 'WEBHOOK_REVOKE_IMMEDIATE',
        targetUserId: revokedUser.id,
        detailsJson: JSON.stringify({ email, reason, source, sessionVersion: nextSessionVersion }),
      }).catch(() => {});

      publishEvents.emit('session_revoked', {
        email,
        userId: revokedUser.id,
        reason,
        upgradeUrl: SKOOL_UPGRADE_URL,
      });

      return res.status(200).json({
        ok: true,
        email,
        action: 'revoke',
        status: 'inactive',
        tier: revokedUser.membershipTier || revokedUser.tier,
        access_expires_at: null,
      });
    }

    // =========================================================
    // D. Optional Bonus: Monthly Renewal Sync (renew)
    // =========================================================
    if (action === 'renew') {
      if (!existing) {
        return res.status(200).json({ ok: true, status: 'not_found' });
      }
      const nextRenewalAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
      const renewedUser: UserProfile = {
        ...existing,
        status: 'active',
        subscriptionStatus: 'active',
        autoRenew: true,
        isTrial: false,
        trialExpired: false,
        accessExpiresAt: undefined,
        trialExpiresAt: undefined,
        graceExpiresAt: undefined,
        revokedReason: undefined,
        billingRenewalAt: nextRenewalAt,
      };
      await upsertUser(renewedUser);

      publishEvents.emit('membership_updated', {
        email,
        userId: renewedUser.id,
        action: 'renew',
        status: 'active',
        membershipTier: renewedUser.membershipTier || renewedUser.tier,
        accessExpiresAt: null,
        graceExpiresAt: null,
        billingRenewalAt: nextRenewalAt,
      });

      return res.status(200).json({
        ok: true,
        email,
        action: 'renew',
        status: 'active',
        tier: renewedUser.membershipTier || renewedUser.tier,
        access_expires_at: null,
        billing_renewal_at: nextRenewalAt,
      });
    }

    // =========================================================
    // E. Optional Bonus: Friendly Payment Warning (payment_warning)
    // =========================================================
    if (action === 'payment_warning') {
      if (!existing) {
        return res.status(200).json({ ok: true, status: 'not_found' });
      }
      const hours = Number(body.grace_hours) > 0 ? Number(body.grace_hours) : 24;
      const graceExpiresAt = new Date(now.getTime() + hours * 60 * 60 * 1000).toISOString();
      const warnedUser: UserProfile = {
        ...existing,
        graceExpiresAt,
        revokedReason: typeof body.reason === 'string' ? body.reason : 'payment_failed',
      };
      await upsertUser(warnedUser);

      publishEvents.emit('membership_updated', {
        email,
        userId: warnedUser.id,
        action: 'payment_warning',
        status: 'grace_period',
        membershipTier: warnedUser.membershipTier || warnedUser.tier,
        accessExpiresAt: graceExpiresAt,
        graceExpiresAt,
      });

      return res.status(200).json({
        ok: true,
        email,
        action: 'payment_warning',
        status: 'grace_period',
        tier: warnedUser.membershipTier || warnedUser.tier,
        access_expires_at: graceExpiresAt,
        grace_expires_at: graceExpiresAt,
      });
    }

    return res.status(400).json({
      ok: false,
      error: `Unsupported action "${action}". Supported actions: grant_trial_7day, grant_monthly, revoke, renew, payment_warning.`,
    });
  } catch (err: any) {
    console.error('[Webhook /api/webhooks/membership] Error:', err);
    return res.status(500).json({ ok: false, error: 'Internal server error processing membership webhook' });
  }
});

export default router;

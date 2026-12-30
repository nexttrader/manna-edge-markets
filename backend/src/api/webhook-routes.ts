import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import { findUserByEmail, upsertUser, UserProfile } from '../db/user-store.js';
import { recordAuditLog, sendNotificationToUser } from '../db/user-management-store.js';
import { publishEvents } from '../notifications/signal-events.js';
import { MANNA_LOGIN_URL, SKOOL_UPGRADE_URL } from '../auth/session-auth.js';
import { getKajabiSyncConfigStatus, reconcileKajabiPurchases } from '../integrations/kajabi-sync.js';

const router = Router();

const ALLOWED_MONTHLY_TIERS = new Set(['premium', 'vip']);
const MANNA_ACTIVATE_URL = 'https://mannaedgemarkets.com/activate';
const KAJABI_RESET_URL = 'https://www.kingdomdaytraders.com/password/new';

/**
 * Explicit map of all 13 verified Kingdom Day Traders Kajabi Offer IDs for Manna.
 * Non-Manna offers (e.g. KDT Trading Academy, Trading Blueprint) are ignored safely.
 */
export interface KajabiOfferMapping {
  label: string;
  action: 'grant_trial_7day' | 'grant_timed_access' | 'grant_monthly';
  tier: 'trial_7day' | 'fast_track_2mo' | 'premium' | 'vip';
  durationDays?: number;
}

export const KAJABI_MANNA_OFFER_MAP: Record<string, KajabiOfferMapping> = {
  // 4 newer Manna offers
  '2151570964': { label: 'Manna 7-Day Trading Accelerator', action: 'grant_trial_7day', tier: 'trial_7day', durationDays: 7 },
  '2151570992': { label: 'Manna Fast Track — 2-Month Experience', action: 'grant_timed_access', tier: 'fast_track_2mo', durationDays: 60 },
  '2151570990': { label: 'Manna Edge Markets + Live Coaching', action: 'grant_monthly', tier: 'vip' },
  '2151570981': { label: 'Manna Edge Markets — Standalone', action: 'grant_monthly', tier: 'premium' },
  // 9 legacy MANNA Edge Finder offers ($297/mo / coach / custom)
  '2151219298': { label: 'MANNA Edge Finder', action: 'grant_monthly', tier: 'premium' },
  '2151246151': { label: 'MANNA Edge Finder - KDT STUDENTS ONLY', action: 'grant_monthly', tier: 'premium' },
  '2151250781': { label: 'MANNA Edge Finder - Lance - Custom', action: 'grant_monthly', tier: 'premium' },
  '2151544092': { label: 'MANNA Edge Finder - Black friday 2026', action: 'grant_monthly', tier: 'premium' },
  '2151246519': { label: 'MANNA Edge Finder - Valerie - Custom', action: 'grant_monthly', tier: 'premium' },
  '2151294576': { label: 'MANNA Edge Finder - Andre C Martin', action: 'grant_monthly', tier: 'premium' },
  '2151273864': { label: 'MANNA Edge Finder - Brian 12 month Free', action: 'grant_monthly', tier: 'premium' },
  '2151256009': { label: 'MANNA Edge Finder - Deb', action: 'grant_monthly', tier: 'premium' },
  '2151246083': { label: 'MANNA Edge Finder - FREE - FOR COACHES AND ELITE STUDENTS', action: 'grant_monthly', tier: 'premium' },
};

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

function getConfiguredWebhookSecret(): string {
  return (process.env.MANNA_WEBHOOK_SECRET || '').trim();
}

function verifyWebhookBearer(req: Request, res: Response): boolean {
  const configuredSecret = getConfiguredWebhookSecret();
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

/**
 * Kajabi native outbound webhooks cannot set Authorization: Bearer headers.
 * Accept MANNA_WEBHOOK_SECRET via Bearer header, x-manna-secret header, or ?secret= / ?token= query param.
 */
function verifyKajabiWebhookAuth(req: Request, res: Response): boolean {
  const configuredSecret = getConfiguredWebhookSecret();
  if (!configuredSecret) {
    res.status(401).json({
      ok: false,
      error: 'Webhook secret is not configured on the server (MANNA_WEBHOOK_SECRET).',
    });
    return false;
  }

  const authHeader = (req.headers.authorization || '').trim();
  const customHeader = typeof req.headers['x-manna-secret'] === 'string' ? req.headers['x-manna-secret'].trim() : '';
  const querySecret = typeof req.query.secret === 'string' ? req.query.secret.trim() : '';
  const queryToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';

  const provided = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : customHeader || querySecret || queryToken;

  if (!provided || !constantTimeTokenMatch(provided, configuredSecret)) {
    res.status(401).json({ ok: false, error: 'Unauthorized: missing or invalid Kajabi webhook secret' });
    return false;
  }

  return true;
}

/**
 * Verifies Stripe-Signature header (t=<unix>,v1=<hex>) against req.rawBody using HMAC-SHA256.
 */
function verifyStripeSignature(rawBody: Buffer | undefined, sigHeader: string, webhookSecret: string): boolean {
  if (!rawBody || !sigHeader || !webhookSecret) return false;
  const parts = sigHeader.split(',').map((p) => p.trim());
  const timestamp = parts.find((p) => p.startsWith('t='))?.slice(2);
  const v1Sigs = parts.filter((p) => p.startsWith('v1=')).map((p) => p.slice(3));
  if (!timestamp || v1Sigs.length === 0) return false;

  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum)) return false;
  const toleranceSec = 300;
  if (Math.abs(Math.floor(Date.now() / 1000) - tsNum) > toleranceSec) return false;

  const signedPayload = `${timestamp}.${rawBody.toString('utf8')}`;
  const expectedHex = crypto.createHmac('sha256', webhookSecret).update(signedPayload, 'utf8').digest('hex');

  return v1Sigs.some((sig) => constantTimeTokenMatch(sig, expectedHex));
}

function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase();
}

function splitFullName(fullName: unknown): { firstName?: string; lastName?: string } {
  if (typeof fullName !== 'string') return {};
  const trimmed = fullName.trim();
  if (!trimmed) return {};
  const idx = trimmed.indexOf(' ');
  if (idx === -1) return { firstName: trimmed };
  return { firstName: trimmed.slice(0, idx).trim(), lastName: trimmed.slice(idx + 1).trim() };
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

function getUpgradeUrlForSource(source?: string): string {
  const kajabiUrl = (process.env.KAJABI_UPGRADE_URL || '').trim();
  if (kajabiUrl && source && source.toLowerCase().includes('kajabi')) {
    return kajabiUrl;
  }
  return SKOOL_UPGRADE_URL;
}

interface MembershipActionInput {
  action: string;
  email: string;
  first_name?: unknown;
  last_name?: unknown;
  tier?: unknown;
  duration_days?: unknown;
  source?: unknown;
  reason?: unknown;
  immediate?: unknown;
  grace_hours?: unknown;
  auditActor?: string;
}

interface MembershipActionResult {
  statusCode: number;
  body: Record<string, any>;
}

export async function processMembershipAction(input: MembershipActionInput): Promise<MembershipActionResult> {
  const action = typeof input.action === 'string' ? input.action.trim().toLowerCase() : '';
  const email = normalizeEmail(input.email);
  const auditActor = input.auditActor || 'KDT Membership Webhook';

  if (!action) {
    return { statusCode: 400, body: { ok: false, error: 'Missing required field: action' } };
  }
  if (!email || !email.includes('@')) {
    return { statusCode: 400, body: { ok: false, error: 'Missing or invalid required field: email' } };
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const existing = await findUserByEmail(email);

  // =========================================================
  // A. Timed Access (grant_trial_7day / grant_timed_access e.g. 60-day Fast Track)
  // =========================================================
  if (action === 'grant_trial_7day' || action === 'grant_timed_access') {
    const isTrial7 = action === 'grant_trial_7day';
    const defaultDays = isTrial7 ? 7 : 60;
    const durationDays =
      typeof input.duration_days === 'number' && input.duration_days > 0
        ? input.duration_days
        : Number(input.duration_days) > 0
          ? Number(input.duration_days)
          : defaultDays;

    const requestedTier =
      typeof input.tier === 'string' && input.tier.trim()
        ? input.tier.trim().toLowerCase()
        : isTrial7
          ? 'trial_7day'
          : 'fast_track_2mo';

    const accessExpiresAt = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000).toISOString();
    const source =
      typeof input.source === 'string' && input.source.trim()
        ? input.source.trim()
        : isTrial7
          ? 'skool_buy_now_99'
          : 'kajabi';
    const displayName = buildDisplayName(input.first_name, input.last_name, email, existing?.name);
    const isNewUser = !existing;
    const isKajabi = source.toLowerCase().includes('kajabi');

    const userRecord: UserProfile = existing
      ? {
          ...existing,
          name: displayName,
          role: existing.role === 'admin' || existing.role === 'super_admin' ? existing.role : 'trader',
          tier: 'futures_forex',
          marketAccess: 'all',
          status: 'active',
          subscriptionStatus: isTrial7 ? 'trialing' : 'active',
          subscriptionStart: nowIso,
          subscriptionEnd: undefined,
          billingCycle: 'custom',
          autoRenew: false,
          isTrial: isTrial7,
          trialStartedAt: isTrial7 ? nowIso : undefined,
          trialExpiresAt: isTrial7 ? accessExpiresAt : undefined,
          trialDaysRemaining: isTrial7 ? durationDays : undefined,
          trialExpired: false,
          deletedAt: undefined,
          purgeAt: undefined,
          daysRemaining: undefined,
          membershipTier: requestedTier,
          accessExpiresAt,
          membershipSource: source,
          billingRenewalAt: undefined,
          graceExpiresAt: undefined,
          revokedReason: undefined,
          sessionVersion: existing.sessionVersion || 1,
          lastActive: existing.lastActive || `Activated via ${requestedTier}`,
        }
      : {
          id: `usr_kdt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: displayName,
          email,
          password: `kdt_${crypto.randomBytes(8).toString('hex')}`,
          mustChangePassword: true,
          role: 'trader',
          tier: 'futures_forex',
          marketAccess: 'all',
          status: 'active',
          subscriptionStatus: isTrial7 ? 'trialing' : 'active',
          subscriptionStart: nowIso,
          billingCycle: 'custom',
          autoRenew: false,
          createdAt: nowIso,
          lastActive: `Provisioned via ${requestedTier}`,
          preferredMarket: 'Both',
          riskLimit: '1%',
          signalsViewed: 0,
          watchlistCount: 0,
          isTrial: isTrial7,
          trialStartedAt: isTrial7 ? nowIso : undefined,
          trialExpiresAt: isTrial7 ? accessExpiresAt : undefined,
          trialDaysRemaining: isTrial7 ? durationDays : undefined,
          trialExpired: false,
          trialExtendedCount: 0,
          membershipTier: requestedTier,
          accessExpiresAt,
          membershipSource: source,
          sessionVersion: 1,
        };

    await upsertUser(userRecord);

    const welcomeTitle = isTrial7
      ? 'Welcome to Manna Edge Markets (7-Day Pass)'
      : `Welcome to Manna Edge Markets (${durationDays}-Day Pass)`;
    const welcomeText = isKajabi
      ? `Your ${durationDays}-day full-access pass is live! Sign in at ${MANNA_ACTIVATE_URL} using ${email} to create your password and launch.`
      : `Your ${durationDays}-day full-access pass is live! Sign in at ${MANNA_LOGIN_URL} using ${email}. Upgrade anytime on Skool to stay uninterrupted.`;

    await sendNotificationToUser(userRecord.id, welcomeTitle, welcomeText, 'general').catch(() => {});

    await recordAuditLog({
      adminEmail: auditActor,
      adminRole: 'super_admin',
      action: isTrial7 ? 'WEBHOOK_GRANT_TRIAL_7DAY' : 'WEBHOOK_GRANT_TIMED_ACCESS',
      targetUserId: userRecord.id,
      detailsJson: JSON.stringify({ email, tier: requestedTier, durationDays, accessExpiresAt, source, isNewUser }),
    }).catch(() => {});

    publishEvents.emit('membership_updated', {
      email,
      userId: userRecord.id,
      action,
      status: 'active',
      membershipTier: requestedTier,
      accessExpiresAt,
      graceExpiresAt: null,
    });

    return {
      statusCode: 200,
      body: {
        ok: true,
        email,
        action,
        status: 'active',
        tier: requestedTier,
        access_expires_at: accessExpiresAt,
        is_new_user: isNewUser,
        login_url: MANNA_LOGIN_URL,
        activate_url: `${MANNA_ACTIVATE_URL}?email=${encodeURIComponent(email)}`,
      },
    };
  }

  // =========================================================
  // B. Monthly Subscription (grant_monthly — $297 Premium or $395 VIP)
  // =========================================================
  if (action === 'grant_monthly') {
    const requestedTier = typeof input.tier === 'string' ? input.tier.trim().toLowerCase() : '';
    if (!ALLOWED_MONTHLY_TIERS.has(requestedTier)) {
      return {
        statusCode: 400,
        body: { ok: false, error: 'Invalid tier for grant_monthly. Allowed values: "premium" or "vip".' },
      };
    }

    const source = typeof input.source === 'string' && input.source.trim() ? input.source.trim() : 'skool_subscription';
    const displayName = buildDisplayName(input.first_name, input.last_name, email, existing?.name);
    const isNewUser = !existing;
    const billingRenewalAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const userRecord: UserProfile = existing
      ? {
          ...existing,
          name: displayName,
          role: existing.role === 'admin' || existing.role === 'super_admin' ? existing.role : 'trader',
          tier: 'futures_forex',
          marketAccess: 'all',
          status: 'active',
          subscriptionStatus: 'active',
          subscriptionStart: nowIso,
          subscriptionEnd: undefined,
          billingCycle: 'monthly',
          autoRenew: true,
          pauseStartDate: undefined,
          pauseResumeDate: undefined,
          pausedRemainingDays: undefined,
          deletedAt: undefined,
          purgeAt: undefined,
          daysRemaining: undefined,
          // CRITICAL: Clear trial and access_expires_at so upgraded 7-day / timed users are NOT locked out early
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
          lastActive: existing.lastActive || `Activated via ${requestedTier.toUpperCase()}`,
        }
      : {
          id: `usr_kdt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: displayName,
          email,
          password: `kdt_${crypto.randomBytes(8).toString('hex')}`,
          mustChangePassword: true,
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
          lastActive: `Provisioned via ${requestedTier.toUpperCase()}`,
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
      adminEmail: auditActor,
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

    return {
      statusCode: 200,
      body: {
        ok: true,
        email,
        action: 'grant_monthly',
        status: 'active',
        tier: requestedTier,
        access_expires_at: null,
        is_new_user: isNewUser,
        login_url: MANNA_LOGIN_URL,
        activate_url: `${MANNA_ACTIVATE_URL}?email=${encodeURIComponent(email)}`,
      },
    };
  }

  // =========================================================
  // C. Subscription Canceled / Payment Failed (revoke)
  // =========================================================
  if (action === 'revoke') {
    if (!existing) {
      return { statusCode: 200, body: { ok: true, status: 'not_found' } };
    }

    if (existing.role === 'admin' || existing.role === 'super_admin') {
      return {
        statusCode: 200,
        body: {
          ok: true,
          email,
          action: 'revoke',
          status: existing.status,
          tier: existing.membershipTier || existing.tier,
          access_expires_at: null,
          note: 'Admin account protected from external webhook revocation.',
        },
      };
    }

    const reason = typeof input.reason === 'string' && input.reason.trim() ? input.reason.trim() : 'subscription_canceled';
    const source = typeof input.source === 'string' && input.source.trim() ? input.source.trim() : 'stripe_cancellation';
    const renewUrl = getUpgradeUrlForSource(source);
    const platformName = source.toLowerCase().includes('kajabi') ? 'Kingdom Day Traders' : 'Skool';

    let graceHours = getDefaultGraceHours();
    if (input.immediate === true || input.grace_hours === 0 || input.grace_hours === '0') {
      graceHours = 0;
    } else if (input.grace_hours !== undefined && !Number.isNaN(Number(input.grace_hours)) && Number(input.grace_hours) >= 0) {
      graceHours = Number(input.grace_hours);
    }

    if (graceHours > 0) {
      const graceExpiresAt = new Date(now.getTime() + graceHours * 60 * 60 * 1000).toISOString();
      const updatedUser: UserProfile = {
        ...existing,
        status: 'active',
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
        `Your ${platformName} membership was disconnected (${reason.replace(/_/g, ' ')}). You have ${graceHours} hours left to renew at ${renewUrl} before Manna Edge Markets access pauses.`,
        'sub_expiring'
      ).catch(() => {});

      await recordAuditLog({
        adminEmail: auditActor,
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

      return {
        statusCode: 200,
        body: {
          ok: true,
          email,
          action: 'revoke',
          status: 'grace_period',
          tier: updatedUser.membershipTier || updatedUser.tier,
          access_expires_at: graceExpiresAt,
          grace_expires_at: graceExpiresAt,
          grace_hours: graceHours,
        },
      };
    }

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
      `Your Manna Edge Markets access has been paused (${reason.replace(/_/g, ' ')}). Renew anytime (${renewUrl}) to restore instant access.`,
      'sub_expiring'
    ).catch(() => {});

    await recordAuditLog({
      adminEmail: auditActor,
      adminRole: 'super_admin',
      action: 'WEBHOOK_REVOKE_IMMEDIATE',
      targetUserId: revokedUser.id,
      detailsJson: JSON.stringify({ email, reason, source, sessionVersion: nextSessionVersion }),
    }).catch(() => {});

    publishEvents.emit('session_revoked', {
      email,
      userId: revokedUser.id,
      reason,
      upgradeUrl: renewUrl,
    });

    return {
      statusCode: 200,
      body: {
        ok: true,
        email,
        action: 'revoke',
        status: 'inactive',
        tier: revokedUser.membershipTier || revokedUser.tier,
        access_expires_at: null,
      },
    };
  }

  // =========================================================
  // D. Monthly Renewal Sync (renew)
  // =========================================================
  if (action === 'renew') {
    if (!existing) {
      return { statusCode: 200, body: { ok: true, status: 'not_found' } };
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

    return {
      statusCode: 200,
      body: {
        ok: true,
        email,
        action: 'renew',
        status: 'active',
        tier: renewedUser.membershipTier || renewedUser.tier,
        access_expires_at: null,
        billing_renewal_at: nextRenewalAt,
      },
    };
  }

  // =========================================================
  // E. Payment Warning (payment_warning)
  // =========================================================
  if (action === 'payment_warning') {
    if (!existing) {
      return { statusCode: 200, body: { ok: true, status: 'not_found' } };
    }
    const hours = Number(input.grace_hours) > 0 ? Number(input.grace_hours) : 24;
    const graceExpiresAt = new Date(now.getTime() + hours * 60 * 60 * 1000).toISOString();
    const warnedUser: UserProfile = {
      ...existing,
      graceExpiresAt,
      revokedReason: typeof input.reason === 'string' ? input.reason : 'payment_failed',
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

    return {
      statusCode: 200,
      body: {
        ok: true,
        email,
        action: 'payment_warning',
        status: 'grace_period',
        tier: warnedUser.membershipTier || warnedUser.tier,
        access_expires_at: graceExpiresAt,
        grace_expires_at: graceExpiresAt,
      },
    };
  }

  return {
    statusCode: 400,
    body: {
      ok: false,
      error: `Unsupported action "${action}". Supported actions: grant_trial_7day, grant_timed_access, grant_monthly, revoke, renew, payment_warning.`,
    },
  };
}

// Health check endpoints (do not expose secrets)
router.get('/membership/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    endpoint: '/api/webhooks/membership',
    secretConfigured: Boolean(getConfiguredWebhookSecret()),
    defaultRevokeGraceHours: getDefaultGraceHours(),
  });
});

router.get('/kajabi/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    endpoint: '/api/webhooks/kajabi',
    secretConfigured: Boolean(getConfiguredWebhookSecret()),
    mappedOffersCount: Object.keys(KAJABI_MANNA_OFFER_MAP).length,
    activateUrl: MANNA_ACTIVATE_URL,
    kajabiResetUrl: KAJABI_RESET_URL,
    defaultRevokeGraceHours: getDefaultGraceHours(),
    apiSync: getKajabiSyncConfigStatus(),
  });
});

router.get('/kajabi/sync-status', (_req: Request, res: Response) => {
  res.json({ ok: true, ...getKajabiSyncConfigStatus() });
});

router.post('/kajabi/sync-now', async (req: Request, res: Response) => {
  if (!verifyKajabiWebhookAuth(req, res)) {
    return;
  }
  const summary = await reconcileKajabiPurchases();
  return res.status(summary.error ? 502 : 200).json({ ok: !summary.error, summary });
});

router.get('/stripe/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    endpoint: '/api/webhooks/stripe',
    signatureSecretConfigured: Boolean((process.env.STRIPE_WEBHOOK_SECRET || '').trim()),
    defaultRevokeGraceHours: getDefaultGraceHours(),
  });
});

/**
 * POST /api/webhooks/membership
 * Existing KDT · Skool & Stripe (via Zapier) Automated Membership Webhook
 */
router.post('/membership', async (req: Request, res: Response) => {
  if (!verifyWebhookBearer(req, res)) {
    return;
  }

  try {
    const body = req.body || {};
    const result = await processMembershipAction({
      action: body.action,
      email: body.email,
      first_name: body.first_name,
      last_name: body.last_name,
      tier: body.tier,
      duration_days: body.duration_days,
      source: body.source,
      reason: body.reason,
      immediate: body.immediate,
      grace_hours: body.grace_hours,
      auditActor: 'KDT Membership Webhook',
    });
    return res.status(result.statusCode).json(result.body);
  } catch (err: any) {
    console.error('[Webhook /api/webhooks/membership] Error:', err);
    return res.status(500).json({ ok: false, error: 'Internal server error processing membership webhook' });
  }
});

/**
 * POST /api/webhooks/kajabi
 * Direct Kajabi Outbound Webhook adapter (Offer Purchase Webhooks, Site-level payment.succeeded,
 * and cancellation/deactivation webhooks).
 *
 * Auth: ?secret=<MANNA_WEBHOOK_SECRET> (or ?token=, X-Manna-Secret header, or Authorization: Bearer)
 */
router.post('/kajabi', async (req: Request, res: Response) => {
  if (!verifyKajabiWebhookAuth(req, res)) {
    return;
  }

  try {
    const body = req.body || {};
    const payload = body.payload || body.data || body;
    const eventName = String(body.event || body.event_name || payload.event || '').trim().toLowerCase();

    const member = payload.member || payload.contact || payload.customer || {};
    const offer = payload.offer || {};

    const email = normalizeEmail(
      member.email || payload.member_email || payload.email || body.email || body.member_email
    );
    const offerId = String(
      offer.id ?? payload.offer_id ?? body.offer_id ?? ''
    ).trim();
    const offerTitle = String(
      offer.title || payload.offer_title || body.offer_title || ''
    ).trim();

    if (!email || !email.includes('@')) {
      return res.status(200).json({ ok: true, ignored: true, reason: 'missing_member_email', event: eventName || null });
    }

    // Allow explicit override via ?offer_id= for Kajabi Offer Purchase webhooks if payload omits ID
    const queryOfferId = typeof req.query.offer_id === 'string' ? req.query.offer_id.trim() : '';
    const resolvedOfferId = offerId || queryOfferId;
    const mappedOffer = resolvedOfferId ? KAJABI_MANNA_OFFER_MAP[resolvedOfferId] : undefined;

    const rawFirst = member.first_name || payload.member_first_name || payload.first_name || body.first_name;
    const rawLast = member.last_name || payload.member_last_name || payload.last_name || body.last_name;
    const splitName = splitFullName(member.name || payload.member_name || payload.name || body.name);
    const first_name = rawFirst || splitName.firstName;
    const last_name = rawLast || splitName.lastName;

    // 1. Cancellation / deactivation / refund / failed payment events
    const isRevokeEvent =
      body.action === 'revoke' ||
      eventName.includes('cancel') ||
      eventName.includes('deactivate') ||
      eventName.includes('revok') ||
      eventName.includes('refund') ||
      eventName.includes('fail');

    if (isRevokeEvent) {
      // Only revoke existing Manna members who match a Manna offer OR are linked to Kajabi
      const existing = await findUserByEmail(email);
      if (!existing) {
        return res.status(200).json({ ok: true, status: 'not_found', event: eventName || 'revoke' });
      }
      if (existing.role === 'trader' && !mappedOffer && existing.membershipSource !== 'kajabi' && existing.membershipSource !== 'kajabi_stripe') {
        return res.status(200).json({
          ok: true,
          ignored: true,
          reason: 'non_kajabi_member_or_unmapped_offer',
          offer_id: resolvedOfferId || null,
        });
      }

      const isRefund = eventName.includes('refund');
      const result = await processMembershipAction({
        action: 'revoke',
        email,
        reason: eventName || (typeof body.reason === 'string' ? body.reason : 'kajabi_subscription_canceled'),
        source: 'kajabi',
        immediate: isRefund || req.query.immediate === 'true' || body.immediate === true,
        auditActor: 'Kajabi Webhook',
      });
      return res.status(result.statusCode).json({ ...result.body, offer_id: resolvedOfferId || null, event: eventName || 'revoke' });
    }

    // 2. Purchase / payment succeeded events -> strictly gate to mapped Manna offers (never grant on non-Manna KDT courses!)
    if (!mappedOffer) {
      return res.status(200).json({
        ok: true,
        ignored: true,
        reason: 'non_manna_offer',
        offer_id: resolvedOfferId || null,
        offer_title: offerTitle || null,
        event: eventName || null,
      });
    }

    const result = await processMembershipAction({
      action: mappedOffer.action,
      email,
      first_name,
      last_name,
      tier: mappedOffer.tier,
      duration_days: mappedOffer.durationDays,
      source: 'kajabi',
      auditActor: 'Kajabi Webhook',
    });

    return res.status(result.statusCode).json({
      ...result.body,
      offer_id: resolvedOfferId,
      offer_title: mappedOffer.label,
      event: eventName || 'purchase',
    });
  } catch (err: any) {
    console.error('[Webhook /api/webhooks/kajabi] Error:', err);
    return res.status(500).json({ ok: false, error: 'Internal server error processing Kajabi webhook' });
  }
});

/**
 * Resolve Stripe customer email via Stripe API if the subscription event doesn't inline customer_email.
 */
async function resolveStripeCustomerEmail(customerId: string): Promise<string> {
  const apiKey = (process.env.STRIPE_SECRET_KEY || '').trim();
  if (!apiKey || !customerId) return '';
  try {
    const resp = await fetch(`https://api.stripe.com/v1/customers/${encodeURIComponent(customerId)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!resp.ok) return '';
    const data: any = await resp.json();
    return normalizeEmail(data?.email);
  } catch {
    return '';
  }
}

/**
 * POST /api/webhooks/stripe
 * Native Stripe webhook for automatic cancellation, failed-payment, refund, and renewal sync
 * for Kajabi-billed Manna members (no Zapier required).
 *
 * Strictly scoped to Kajabi-sourced traders (never touches admins, Skool, or independent comps).
 */
router.post('/stripe', async (req: Request, res: Response) => {
  const webhookSecret = (process.env.STRIPE_WEBHOOK_SECRET || '').trim();
  if (!webhookSecret) {
    return res.status(401).json({
      ok: false,
      error: 'Stripe webhook secret is not configured on the server (STRIPE_WEBHOOK_SECRET).',
    });
  }

  const sigHeader = String(req.headers['stripe-signature'] || '');
  const rawBody = (req as any).rawBody as Buffer | undefined;
  if (!verifyStripeSignature(rawBody, sigHeader, webhookSecret)) {
    return res.status(401).json({ ok: false, error: 'Unauthorized: invalid Stripe signature' });
  }

  try {
    const event = req.body || {};
    const eventType = String(event.type || '').trim();
    const obj = event.data?.object || {};

    let email = normalizeEmail(
      obj.customer_email ||
        obj.receipt_email ||
        obj.billing_details?.email ||
        obj.email
    );

    if (!email && typeof obj.customer === 'string') {
      email = await resolveStripeCustomerEmail(obj.customer);
    }

    if (!email || !email.includes('@')) {
      return res.status(200).json({ ok: true, ignored: true, reason: 'missing_customer_email', event: eventType });
    }

    const existing = await findUserByEmail(email);
    if (!existing) {
      return res.status(200).json({ ok: true, ignored: true, status: 'not_found', event: eventType });
    }

    // Safety guard: never touch admins, Skool subscribers, or independent comps via KDT Stripe events
    if (existing.role === 'admin' || existing.role === 'super_admin') {
      return res.status(200).json({ ok: true, ignored: true, reason: 'admin_protected', event: eventType });
    }
    if (existing.membershipSource !== 'kajabi' && existing.membershipSource !== 'kajabi_stripe') {
      return res.status(200).json({
        ok: true,
        ignored: true,
        reason: 'non_kajabi_member',
        membership_source: existing.membershipSource || null,
        event: eventType,
      });
    }

    if (
      eventType === 'customer.subscription.deleted' ||
      eventType === 'customer.subscription.paused' ||
      eventType === 'invoice.payment_failed'
    ) {
      const result = await processMembershipAction({
        action: 'revoke',
        email,
        reason: `stripe_${eventType.replace(/\./g, '_')}`,
        source: 'kajabi_stripe',
        auditActor: 'Stripe Webhook',
      });
      return res.status(result.statusCode).json({ ...result.body, event: eventType });
    }

    if (eventType === 'charge.refunded' && obj.refunded === true) {
      const result = await processMembershipAction({
        action: 'revoke',
        email,
        reason: 'stripe_charge_refunded',
        source: 'kajabi_stripe',
        immediate: true,
        auditActor: 'Stripe Webhook',
      });
      return res.status(result.statusCode).json({ ...result.body, event: eventType });
    }

    if (eventType === 'invoice.payment_succeeded' && obj.billing_reason === 'subscription_cycle') {
      const result = await processMembershipAction({
        action: 'renew',
        email,
        source: 'kajabi_stripe',
        auditActor: 'Stripe Webhook',
      });
      return res.status(result.statusCode).json({ ...result.body, event: eventType });
    }

    return res.status(200).json({ ok: true, ignored: true, reason: 'unhandled_event_type', event: eventType });
  } catch (err: any) {
    console.error('[Webhook /api/webhooks/stripe] Error:', err);
    return res.status(500).json({ ok: false, error: 'Internal server error processing Stripe webhook' });
  }
});

export default router;

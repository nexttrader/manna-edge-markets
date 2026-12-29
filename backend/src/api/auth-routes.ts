import express, { Request, Response } from 'express';
import {
  findUserByEmail,
  addUser,
  upsertUser,
  completeFirstLoginPasswordSetup,
} from '../db/user-store.js';
import {
  createSessionToken,
  verifySessionToken,
  evaluateAndSyncUserAccess,
  sanitizeUserForClient,
  SKOOL_UPGRADE_URL,
} from '../auth/session-auth.js';
import {
  isMemberStrictlyActive,
  createPasswordResetToken,
  verifyPasswordResetToken,
  consumePasswordResetToken,
  sendPasswordResetEmailIfConfigured,
  getPublicAppUrl,
  MIN_RESET_PASSWORD_LENGTH,
} from '../auth/password-reset.js';
import { recordAuditLog } from '../db/user-management-store.js';
import { createTicket } from '../db/ticket-store.js';

const router = express.Router();

// Smart Email Auth Check Endpoint
router.post('/auth/check-email', async (req: Request, res: Response) => {
  const { email } = req.body || {};
  if (!email || typeof email !== 'string') {
    return res.status(400).json({ error: 'Please enter a valid email address' });
  }

  const rawUser = await findUserByEmail(email);
  if (!rawUser) {
    return res.json({ status: 'not_found', email: email.trim() });
  }

  const access = await evaluateAndSyncUserAccess(rawUser);
  const user = access.user;

  if (!access.allowed) {
    return res.json({
      status: access.code === 'ACCESS_EXPIRED' ? 'access_expired' : 'inactive',
      code: access.code,
      message: access.message,
      upgradeUrl: access.upgradeUrl,
      name: user.name,
      email: user.email,
      role: user.role,
      tier: user.tier,
      membershipTier: user.membershipTier,
      accessExpiresAt: user.accessExpiresAt,
      trialExpired: true,
    });
  }

  const needsFirstTimePasswordSetup = Boolean(
    user.mustChangePassword ||
    !user.password ||
    (user.role === 'trader' && user.password === 'temp123')
  );

  if (needsFirstTimePasswordSetup) {
    return res.json({
      status: 'preloaded_first_login',
      name: user.name,
      email: user.email,
      role: user.role,
      tier: user.tier,
      membershipTier: user.membershipTier,
      membershipSource: user.membershipSource?.startsWith('partner_mcp:') ? undefined : user.membershipSource,
      accessExpiresAt: user.accessExpiresAt,
      graceExpiresAt: user.graceExpiresAt,
      billingRenewalAt: user.billingRenewalAt,
      isTrial: user.isTrial || false,
      trialDaysRemaining: user.trialDaysRemaining || 7,
      trialExpiresAt: user.trialExpiresAt,
    });
  }

  return res.json({
    status: 'existing_member',
    name: user.name,
    email: user.email,
    role: user.role,
    tier: user.tier,
    membershipTier: user.membershipTier,
    membershipSource: user.membershipSource?.startsWith('partner_mcp:') ? undefined : user.membershipSource,
    accessExpiresAt: user.accessExpiresAt,
    graceExpiresAt: user.graceExpiresAt,
    billingRenewalAt: user.billingRenewalAt,
    isTrial: user.isTrial || false,
    trialExpiresAt: user.trialExpiresAt,
    trialDaysRemaining: user.trialDaysRemaining,
    trialExpired: user.trialExpired || false,
    customFeatures: user.customFeatures,
  });
});

// Password Login Endpoint (validates credentials, membership expiry, and issues session token)
router.post('/auth/login', async (req: Request, res: Response) => {
  try {
    const { email, password } = req.body || {};
    if (!email || typeof email !== 'string' || !password || typeof password !== 'string') {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const rawUser = await findUserByEmail(email);
    if (!rawUser) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const access = await evaluateAndSyncUserAccess(rawUser);
    const user = access.user;

    if (!access.allowed) {
      return res.status(403).json({
        error: access.message,
        code: access.code,
        upgradeUrl: access.upgradeUrl,
        user: sanitizeUserForClient(user),
      });
    }

    const hasUnactivatedPlaceholder =
      user.role === 'trader' && (!user.password || user.password === 'temp123' || user.mustChangePassword);

    if (hasUnactivatedPlaceholder) {
      if (password.length < 4) {
        return res.status(400).json({ error: 'Please choose a password with at least 4 characters.' });
      }
      user.password = password;
      user.mustChangePassword = false;
    } else if (user.password && user.password !== password) {
      return res.status(401).json({ error: 'Incorrect password. Please try again.' });
    }

    user.lastActive = new Date().toISOString();
    await upsertUser(user);

    const token = createSessionToken(user);
    return res.json({
      success: true,
      token,
      user: sanitizeUserForClient(user),
    });
  } catch (error) {
    return res.status(500).json({ error: 'Internal server error', details: String(error) });
  }
});

// Smart Password Activation for First-Time Preloaded Logins
router.post('/auth/setup-first-password', async (req: Request, res: Response) => {
  const { email, password } = req.body || {};
  if (!email || !password || password.length < 4) {
    return res.status(400).json({ error: 'Please provide a valid password (at least 4 characters)' });
  }

  const rawUser = await findUserByEmail(email);
  if (!rawUser) {
    return res.status(404).json({ error: 'User account not found' });
  }

  const access = await evaluateAndSyncUserAccess(rawUser);
  if (!access.allowed) {
    return res.status(403).json({
      error: access.message,
      code: access.code,
      upgradeUrl: access.upgradeUrl,
    });
  }

  const result = await completeFirstLoginPasswordSetup(email, password);
  if (!result.success || !result.user) {
    return res.status(400).json({ error: result.error || 'Failed to update password' });
  }

  const token = createSessionToken(result.user);
  return res.json({ success: true, token, user: sanitizeUserForClient(result.user) });
});

// Self-Registration Endpoint (Traders register themselves — Free Tier, 14-Day Trial ONLY)
router.post('/auth/register', async (req: Request, res: Response) => {
  const { name, email, password } = req.body || {};
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'Name, email, and password are required' });
  }

  const existing = await findUserByEmail(email);
  if (existing) {
    return res.status(400).json({ error: 'An account with this email address already exists.' });
  }

  const newUser = await addUser({
    name: name.trim(),
    email: email.trim(),
    password,
    mustChangePassword: false,
    role: 'trader',
    tier: 'futures_forex',
    isTrial: true,
    trialDays: 14,
  });

  const token = createSessionToken(newUser);
  return res.json({ success: true, token, user: sanitizeUserForClient(newUser) });
});

// Self-Service Password Reset Request (strictly gated to verified active members)
router.post('/auth/forgot-password', async (req: Request, res: Response) => {
  try {
    const rawEmail = req.body?.email;
    if (!rawEmail || typeof rawEmail !== 'string' || !rawEmail.includes('@')) {
      return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    const email = rawEmail.trim().toLowerCase();
    const rawUser = await findUserByEmail(email);
    if (!rawUser) {
      return res.status(404).json({
        error: 'No Manna Edge Markets account was found for that email address.',
        code: 'NOT_FOUND',
        upgradeUrl: SKOOL_UPGRADE_URL,
      });
    }

    const activeCheck = await isMemberStrictlyActive(rawUser);
    if (!activeCheck.active) {
      return res.status(403).json({
        error: activeCheck.message,
        code: activeCheck.code || 'MEMBERSHIP_INACTIVE',
        upgradeUrl: activeCheck.upgradeUrl,
      });
    }

    const user = activeCheck.user;
    const requestedIp = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.ip;
    const tokenResult = await createPasswordResetToken(user, requestedIp);

    if (!tokenResult.success || !tokenResult.rawToken || !tokenResult.expiresAt) {
      const statusCode = tokenResult.code === 'RATE_LIMITED' ? 429 : 500;
      return res.status(statusCode).json({
        error: tokenResult.error || 'Unable to initiate password reset right now.',
        code: tokenResult.code || 'RESET_FAILED',
      });
    }

    const resetUrl = `${getPublicAppUrl()}/reset-password?token=${encodeURIComponent(tokenResult.rawToken)}`;
    const delivery = await sendPasswordResetEmailIfConfigured({
      to: user.email,
      name: user.name,
      resetUrl,
      expiresAt: tokenResult.expiresAt,
    });

    await recordAuditLog({
      adminEmail: user.email,
      adminRole: user.role,
      action: 'PASSWORD_RESET_REQUESTED',
      targetUserId: user.id,
      detailsJson: JSON.stringify({
        delivered: delivery.delivered,
        provider: delivery.provider || 'manual_queue',
        expiresAt: tokenResult.expiresAt,
        error: delivery.delivered ? undefined : delivery.error,
      }),
    });

    if (!delivery.delivered) {
      try {
        await createTicket({
          userId: user.id,
          userName: user.name,
          userEmail: user.email,
          currentTier: user.tier,
          type: 'access_issue',
          priority: 'high',
          subject: `Password Reset Request — ${user.name}`,
          body:
            `Active member ${user.name} (${user.email}) requested a self-service password reset on Manna Edge Markets, ` +
            `but automated email delivery is not configured yet (${delivery.error || 'no mailer'}). ` +
            `Please verify and assist them with logging in.`,
        });
      } catch (_ticketErr) {
        // Non-fatal: audit log already recorded
      }
    }

    return res.json({
      success: true,
      delivered: delivery.delivered,
      expiresAt: tokenResult.expiresAt,
      message: delivery.delivered
        ? `We've sent a password reset link to ${user.email}. It expires in 60 minutes and can only be used once.`
        : `Your active Manna Edge Markets account (${user.email}) is verified. Automated reset email delivery isn't enabled yet, so our team has been notified to send your reset right away.`,
    });
  } catch (error) {
    return res.status(500).json({ error: 'Internal server error', details: String(error) });
  }
});

// Verify Password Reset Token (checks token validity + active membership status)
router.get('/auth/verify-reset-token', async (req: Request, res: Response) => {
  try {
    const token = String(req.query.token || '').trim();
    const result = await verifyPasswordResetToken(token);
    if (!result.valid || !result.user || !result.tokenRow) {
      const statusCode =
        result.code === 'MEMBERSHIP_INACTIVE' ||
        result.code === 'ACCESS_EXPIRED' ||
        result.code === 'GRACE_EXPIRED' ||
        result.code === 'ACCOUNT_PAUSED'
          ? 403
          : 400;
      return res.status(statusCode).json({
        valid: false,
        code: result.code,
        error: result.error,
        upgradeUrl: result.upgradeUrl,
      });
    }

    return res.json({
      valid: true,
      name: result.user.name,
      email: result.user.email,
      expiresAt: result.tokenRow.expires_at,
    });
  } catch (error) {
    return res.status(500).json({ valid: false, error: 'Internal server error', details: String(error) });
  }
});

// Complete Self-Service Password Reset (single-use token + active member re-check)
router.post('/auth/reset-password', async (req: Request, res: Response) => {
  try {
    const { token, newPassword } = req.body || {};
    if (!token || typeof token !== 'string') {
      return res.status(400).json({ error: 'Reset token is required.', code: 'INVALID_TOKEN' });
    }
    if (!newPassword || typeof newPassword !== 'string' || newPassword.length < MIN_RESET_PASSWORD_LENGTH) {
      return res.status(400).json({
        error: `Please choose a password with at least ${MIN_RESET_PASSWORD_LENGTH} characters.`,
        code: 'WEAK_PASSWORD',
      });
    }

    const result = await consumePasswordResetToken(token, newPassword);
    if (!result.success || !result.user) {
      const statusCode =
        result.code === 'MEMBERSHIP_INACTIVE' ||
        result.code === 'ACCESS_EXPIRED' ||
        result.code === 'GRACE_EXPIRED' ||
        result.code === 'ACCOUNT_PAUSED'
          ? 403
          : 400;
      return res.status(statusCode).json({
        success: false,
        code: result.code,
        error: result.error,
        upgradeUrl: result.upgradeUrl,
      });
    }

    const sessionToken = createSessionToken(result.user);
    return res.json({
      success: true,
      token: sessionToken,
      user: sanitizeUserForClient(result.user),
    });
  } catch (error) {
    return res.status(500).json({ error: 'Internal server error', details: String(error) });
  }
});

// Sync user profile state dynamically on reload (also validates active session token if provided)
router.get('/auth/profile', async (req: Request, res: Response) => {
  try {
    const email = req.query.email as string;
    if (!email) {
      return res.status(400).json({ error: 'Email query parameter is required' });
    }
    const rawUser = await findUserByEmail(email);
    if (!rawUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    const access = await evaluateAndSyncUserAccess(rawUser);
    const user = access.user;

    const authHeader = (req.headers.authorization || '').trim();
    if (authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      const payload = verifySessionToken(token);
      if (!payload || (user.sessionVersion || 1) !== payload.sv) {
        return res.status(401).json({
          success: false,
          code: 'SESSION_REVOKED',
          error: 'Your session was invalidated. Please renew your membership on Skool or sign in again.',
          upgradeUrl: SKOOL_UPGRADE_URL,
          user: sanitizeUserForClient(user),
        });
      }
    }

    const effectiveExpiry = user.accessExpiresAt || (user.isTrial ? user.trialExpiresAt : undefined);
    if (effectiveExpiry) {
      const now = Date.now();
      const expiresTime = new Date(effectiveExpiry).getTime();
      const remainingMs = Math.max(0, expiresTime - now);
      user.trialDaysRemaining = Math.ceil(remainingMs / (1000 * 60 * 60 * 24));
      user.trialExpired = remainingMs <= 0;
    }

    return res.json({
      success: true,
      accessAllowed: access.allowed,
      accessCode: access.code || null,
      upgradeUrl: access.upgradeUrl,
      inGracePeriod: access.inGracePeriod,
      user: sanitizeUserForClient(user),
    });
  } catch (error) {
    return res.status(500).json({ error: 'Internal server error', details: String(error) });
  }
});

export default router;

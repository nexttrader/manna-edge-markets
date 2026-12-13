import crypto from 'crypto';
import { Request, Response, NextFunction } from 'express';
import { findUserByEmail, upsertUser, UserProfile } from '../db/user-store.js';
import { publishEvents } from '../notifications/signal-events.js';

export const SKOOL_UPGRADE_URL = 'https://www.skool.com/kingdom-day-traders-5840/about';
export const MANNA_LOGIN_URL = 'https://mannaedgemarkets.com/login';

const TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function getSessionSecret(): string {
  return (
    process.env.MANNA_SESSION_SECRET ||
    process.env.MANNA_WEBHOOK_SECRET ||
    'manna-edge-session-fallback-secret-change-in-prod'
  );
}

export interface SessionTokenPayload {
  uid: string;
  email: string;
  role: string;
  sv: number;
  iat: number;
  exp: number;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

export function createSessionToken(user: UserProfile): string {
  const now = Date.now();
  const payload: SessionTokenPayload = {
    uid: user.id,
    email: user.email.trim().toLowerCase(),
    role: user.role,
    sv: user.sessionVersion || 1,
    iat: now,
    exp: now + TOKEN_TTL_MS,
  };
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'MANNA' }));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const data = `${headerB64}.${payloadB64}`;
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(data).digest();
  return `${data}.${base64UrlEncode(sig)}`;
}

export function verifySessionToken(token: string): SessionTokenPayload | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const data = `${headerB64}.${payloadB64}`;
    const expectedSig = base64UrlEncode(
      crypto.createHmac('sha256', getSessionSecret()).update(data).digest()
    );
    const actualBuf = Buffer.from(sigB64);
    const expectedBuf = Buffer.from(expectedSig);
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return null;
    }
    const payload = JSON.parse(base64UrlDecode(payloadB64)) as SessionTokenPayload;
    if (!payload || !payload.email || typeof payload.exp !== 'number') return null;
    if (Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function sanitizeUserForClient(user: UserProfile): Omit<UserProfile, 'password'> {
  const { password: _password, ...safe } = user;
  return safe;
}

export interface AccessEvaluation {
  allowed: boolean;
  code?: 'MEMBERSHIP_INACTIVE' | 'ACCESS_EXPIRED' | 'GRACE_EXPIRED' | 'SESSION_REVOKED';
  message?: string;
  upgradeUrl: string;
  inGracePeriod: boolean;
  graceExpiresAt?: string;
  user: UserProfile;
}

/**
 * Evaluates whether a user currently has active access to Manna Edge Markets.
 * Auto-finalizes expired 24-hour grace windows and expired trial passes in the DB.
 */
export async function evaluateAndSyncUserAccess(user: UserProfile): Promise<AccessEvaluation> {
  // Admins and super_admins are never locked out by trader membership expiry
  if (user.role === 'admin' || user.role === 'super_admin') {
    return {
      allowed: true,
      upgradeUrl: SKOOL_UPGRADE_URL,
      inGracePeriod: false,
      user,
    };
  }

  const now = Date.now();

  // 1. Check 24-hour grace period expiration first
  if (user.graceExpiresAt) {
    const graceMs = new Date(user.graceExpiresAt).getTime();
    if (!Number.isNaN(graceMs)) {
      if (now >= graceMs) {
        if (user.status !== 'inactive' || user.graceExpiresAt) {
          user.status = 'inactive';
          user.subscriptionStatus = 'canceled';
          user.autoRenew = false;
          user.graceExpiresAt = undefined;
          user.sessionVersion = (user.sessionVersion || 1) + 1;
          await upsertUser(user);
          publishEvents.emit('session_revoked', {
            email: user.email.trim().toLowerCase(),
            userId: user.id,
            reason: user.revokedReason || 'grace_period_expired',
            upgradeUrl: SKOOL_UPGRADE_URL,
          });
        }
        return {
          allowed: false,
          code: 'GRACE_EXPIRED',
          message: 'Your 24-hour grace period has ended. Renew your membership on Skool to reactivate Manna Edge Markets.',
          upgradeUrl: SKOOL_UPGRADE_URL,
          inGracePeriod: false,
          user,
        };
      }
      // Still within the 24-hour grace countdown
      if (user.status === 'active') {
        return {
          allowed: true,
          upgradeUrl: SKOOL_UPGRADE_URL,
          inGracePeriod: true,
          graceExpiresAt: user.graceExpiresAt,
          user,
        };
      }
    }
  }

  // 2. Check explicit inactive / suspended / pending_deletion status
  if (
    user.status === 'inactive' ||
    user.status === 'suspended' ||
    user.status === 'pending_deletion'
  ) {
    return {
      allowed: false,
      code: 'MEMBERSHIP_INACTIVE',
      message: 'Your Manna Edge Markets membership is currently inactive. Upgrade or renew on Skool to restore instant access.',
      upgradeUrl: SKOOL_UPGRADE_URL,
      inGracePeriod: false,
      user,
    };
  }

  // 3. Check access_expires_at (7-day trial pass or timed access)
  const effectiveExpiry = user.accessExpiresAt || (user.isTrial ? user.trialExpiresAt : undefined);
  if (effectiveExpiry) {
    const expiryMs = new Date(effectiveExpiry).getTime();
    if (!Number.isNaN(expiryMs) && now > expiryMs) {
      if (!user.trialExpired || user.status === 'active') {
        user.trialExpired = true;
        user.trialDaysRemaining = 0;
        user.status = 'expired';
        await upsertUser(user);
      }
      return {
        allowed: false,
        code: 'ACCESS_EXPIRED',
        message: 'Your 7-day trial pass has expired. Upgrade to a monthly plan on Skool to continue accessing Manna Edge Markets.',
        upgradeUrl: SKOOL_UPGRADE_URL,
        inGracePeriod: false,
        user,
      };
    }
  }

  if (user.status === 'expired') {
    return {
      allowed: false,
      code: 'ACCESS_EXPIRED',
      message: 'Your access has expired. Upgrade on Skool to continue using Manna Edge Markets.',
      upgradeUrl: SKOOL_UPGRADE_URL,
      inGracePeriod: false,
      user,
    };
  }

  return {
    allowed: true,
    upgradeUrl: SKOOL_UPGRADE_URL,
    inGracePeriod: false,
    user,
  };
}

const PUBLIC_OR_EXEMPT_PREFIXES = [
  '/api/health',
  '/api/webhooks',
  '/api/admin/auth',
  '/api/events',
  '/api/support',
];

/**
 * Enforces active membership & valid session_version on trader API calls.
 * - If Authorization: Bearer <manna_token> is present, validates signature, session_version, and access window.
 * - If x-user-email is present on a trader request (without admin role), also verifies access window.
 */
export async function enforceMemberAccess(req: Request, res: Response, next: NextFunction) {
  try {
    const fullPath = req.originalUrl.split('?')[0];
    if (PUBLIC_OR_EXEMPT_PREFIXES.some((prefix) => fullPath.startsWith(prefix))) {
      return next();
    }

    const authHeader = (req.headers.authorization || '').trim();
    if (authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      const payload = verifySessionToken(token);
      if (!payload) {
        return res.status(401).json({
          error: 'Your session is invalid or has expired. Please sign in again.',
          code: 'SESSION_REVOKED',
          upgradeUrl: SKOOL_UPGRADE_URL,
        });
      }

      const user = await findUserByEmail(payload.email);
      if (!user) {
        return res.status(401).json({
          error: 'Account not found.',
          code: 'SESSION_REVOKED',
          upgradeUrl: SKOOL_UPGRADE_URL,
        });
      }

      if ((user.sessionVersion || 1) !== payload.sv) {
        return res.status(401).json({
          error: 'Your session has been invalidated. Please renew your membership on Skool or sign in again.',
          code: 'SESSION_REVOKED',
          upgradeUrl: SKOOL_UPGRADE_URL,
        });
      }

      const access = await evaluateAndSyncUserAccess(user);
      if (!access.allowed) {
        return res.status(403).json({
          error: access.message,
          code: access.code,
          upgradeUrl: access.upgradeUrl,
        });
      }

      (req as any).authUser = access.user;
      return next();
    }

    // Fallback enforcement when trader email header is sent on API calls
    const userRole = String(req.headers['x-user-role'] || '').toLowerCase();
    const userEmail = String(req.headers['x-user-email'] || '').trim().toLowerCase();
    if (userEmail && userRole !== 'admin' && userRole !== 'super_admin') {
      const user = await findUserByEmail(userEmail);
      if (user && user.role === 'trader') {
        const access = await evaluateAndSyncUserAccess(user);
        if (!access.allowed) {
          return res.status(403).json({
            error: access.message,
            code: access.code,
            upgradeUrl: access.upgradeUrl,
          });
        }
      }
    }

    return next();
  } catch (_err) {
    return next();
  }
}

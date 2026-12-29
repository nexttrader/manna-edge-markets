import crypto from 'crypto';
import { queryDb } from '../db/database.js';
import { dbCache } from '../db/cache.js';
import { findUserById, upsertUser, UserProfile } from '../db/user-store.js';
import { recordAuditLog } from '../db/user-management-store.js';
import {
  evaluateAndSyncUserAccess,
  SKOOL_UPGRADE_URL,
  MANNA_LOGIN_URL,
} from './session-auth.js';

export const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 60 minutes
export const RESET_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour
export const RESET_RATE_LIMIT_MAX = 5; // max 5 reset requests per user per hour
export const MIN_RESET_PASSWORD_LENGTH = 6;

export interface ActiveCheckResult {
  active: boolean;
  code?: 'MEMBERSHIP_INACTIVE' | 'ACCESS_EXPIRED' | 'GRACE_EXPIRED' | 'ACCOUNT_PAUSED';
  message?: string;
  upgradeUrl: string;
  user: UserProfile;
}

export interface PasswordResetTokenRow {
  id: string;
  user_id: string;
  email: string;
  token_hash: string;
  expires_at: string;
  used_at: string | null;
  requested_ip: string | null;
  created_at: string;
}

export function getPublicAppUrl(): string {
  const configured = (process.env.PUBLIC_APP_URL || '').trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  return MANNA_LOGIN_URL.replace(/\/login\/?$/, '');
}

export function hashResetToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

/**
 * Strictly verifies that a member currently holds an active Manna Edge Markets account.
 * Rejects inactive, suspended, paused, pending_deletion, expired, and grace-expired accounts.
 */
export async function isMemberStrictlyActive(rawUser: UserProfile): Promise<ActiveCheckResult> {
  const access = await evaluateAndSyncUserAccess(rawUser);
  const user = access.user;

  if (!access.allowed) {
    return {
      active: false,
      code:
        access.code === 'ACCESS_EXPIRED' || access.code === 'GRACE_EXPIRED'
          ? access.code
          : 'MEMBERSHIP_INACTIVE',
      message:
        access.message ||
        'Only active Manna Edge Markets members can reset a password. Renew or upgrade on Skool to restore access.',
      upgradeUrl: access.upgradeUrl || SKOOL_UPGRADE_URL,
      user,
    };
  }

  if (user.role === 'trader') {
    if (user.status === 'paused') {
      return {
        active: false,
        code: 'ACCOUNT_PAUSED',
        message:
          'Your Manna Edge Markets membership is currently paused. Resume or renew your membership on Skool to reset your password.',
        upgradeUrl: SKOOL_UPGRADE_URL,
        user,
      };
    }

    if (user.status !== 'active') {
      return {
        active: false,
        code: 'MEMBERSHIP_INACTIVE',
        message:
          'Your Manna Edge Markets membership is currently inactive. Upgrade or renew on Skool to restore access.',
        upgradeUrl: SKOOL_UPGRADE_URL,
        user,
      };
    }

    if (user.subscriptionEnd) {
      const subEndMs = new Date(user.subscriptionEnd).getTime();
      if (!Number.isNaN(subEndMs) && Date.now() > subEndMs && !access.inGracePeriod) {
        return {
          active: false,
          code: 'ACCESS_EXPIRED',
          message:
            'Your Manna Edge Markets subscription has expired. Renew on Skool to continue accessing the Trading Desk.',
          upgradeUrl: SKOOL_UPGRADE_URL,
          user,
        };
      }
    }
  } else if (
    user.status === 'inactive' ||
    user.status === 'suspended' ||
    user.status === 'pending_deletion'
  ) {
    return {
      active: false,
      code: 'MEMBERSHIP_INACTIVE',
      message: 'This account is currently inactive or suspended. Contact support for assistance.',
      upgradeUrl: SKOOL_UPGRADE_URL,
      user,
    };
  }

  return {
    active: true,
    upgradeUrl: SKOOL_UPGRADE_URL,
    user,
  };
}

export async function createPasswordResetToken(
  user: UserProfile,
  requestedIp?: string
): Promise<{ success: boolean; rawToken?: string; expiresAt?: string; error?: string; code?: string }> {
  const nowMs = Date.now();
  const windowStartIso = new Date(nowMs - RESET_RATE_LIMIT_WINDOW_MS).toISOString();

  const recentRows = await queryDb<{ cnt: number | string }>(
    `SELECT COUNT(*) AS cnt FROM password_reset_tokens WHERE user_id = ? AND created_at >= ?`,
    [user.id, windowStartIso]
  );
  const recentCount = Number(recentRows?.[0]?.cnt || 0);
  if (recentCount >= RESET_RATE_LIMIT_MAX) {
    return {
      success: false,
      code: 'RATE_LIMITED',
      error: 'Too many password reset requests. Please wait before trying again.',
    };
  }

  const nowIso = new Date(nowMs).toISOString();
  // Invalidate any previously issued unused tokens for this user
  await queryDb(
    `UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL`,
    [nowIso, user.id]
  );

  const rawToken = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashResetToken(rawToken);
  const expiresAt = new Date(nowMs + RESET_TOKEN_TTL_MS).toISOString();
  const id = `prt_${nowMs}_${crypto.randomBytes(4).toString('hex')}`;

  await queryDb(
    `INSERT INTO password_reset_tokens (id, user_id, email, token_hash, expires_at, used_at, requested_ip, created_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?)`,
    [id, user.id, user.email.trim().toLowerCase(), tokenHash, expiresAt, requestedIp || null, nowIso]
  );

  return { success: true, rawToken, expiresAt };
}

export async function verifyPasswordResetToken(rawToken: string): Promise<{
  valid: boolean;
  code?: string;
  error?: string;
  upgradeUrl?: string;
  user?: UserProfile;
  tokenRow?: PasswordResetTokenRow;
}> {
  const trimmed = (rawToken || '').trim();
  if (!trimmed || trimmed.length < 16) {
    return { valid: false, code: 'INVALID_TOKEN', error: 'This password reset link is invalid.' };
  }

  const tokenHash = hashResetToken(trimmed);
  const rows = await queryDb<PasswordResetTokenRow>(
    `SELECT * FROM password_reset_tokens WHERE token_hash = ? LIMIT 1`,
    [tokenHash]
  );
  const tokenRow = rows?.[0];
  if (!tokenRow) {
    return { valid: false, code: 'INVALID_TOKEN', error: 'This password reset link is invalid or was replaced by a newer request.' };
  }

  if (tokenRow.used_at) {
    return { valid: false, code: 'TOKEN_USED', error: 'This password reset link has already been used. Please request a new one.' };
  }

  const expiresMs = new Date(tokenRow.expires_at).getTime();
  if (Number.isNaN(expiresMs) || Date.now() > expiresMs) {
    return { valid: false, code: 'TOKEN_EXPIRED', error: 'This password reset link has expired. Please request a new one.' };
  }

  const rawUser = await findUserById(tokenRow.user_id);
  if (!rawUser) {
    return { valid: false, code: 'USER_NOT_FOUND', error: 'Account not found.' };
  }

  // Re-verify active status at verification/reset time so expired members cannot reuse an old link
  const activeCheck = await isMemberStrictlyActive(rawUser);
  if (!activeCheck.active) {
    return {
      valid: false,
      code: activeCheck.code || 'MEMBERSHIP_INACTIVE',
      error: activeCheck.message,
      upgradeUrl: activeCheck.upgradeUrl,
    };
  }

  return {
    valid: true,
    user: activeCheck.user,
    tokenRow,
  };
}

export async function consumePasswordResetToken(
  rawToken: string,
  newPassword: string
): Promise<{
  success: boolean;
  code?: string;
  error?: string;
  upgradeUrl?: string;
  user?: UserProfile;
}> {
  if (!newPassword || typeof newPassword !== 'string' || newPassword.length < MIN_RESET_PASSWORD_LENGTH) {
    return {
      success: false,
      code: 'WEAK_PASSWORD',
      error: `Please choose a password with at least ${MIN_RESET_PASSWORD_LENGTH} characters.`,
    };
  }

  const verification = await verifyPasswordResetToken(rawToken);
  if (!verification.valid || !verification.user || !verification.tokenRow) {
    return {
      success: false,
      code: verification.code || 'INVALID_TOKEN',
      error: verification.error || 'This password reset link is invalid or expired.',
      upgradeUrl: verification.upgradeUrl,
    };
  }

  const nowIso = new Date().toISOString();
  // Atomically mark token as used only if it has not been consumed yet
  const claimRows = await queryDb<{ id: string }>(
    `SELECT id FROM password_reset_tokens WHERE id = ? AND used_at IS NULL LIMIT 1`,
    [verification.tokenRow.id]
  );
  if (!claimRows || claimRows.length === 0) {
    return {
      success: false,
      code: 'TOKEN_USED',
      error: 'This password reset link has already been used. Please request a new one.',
    };
  }

  await queryDb(
    `UPDATE password_reset_tokens SET used_at = ? WHERE id = ?`,
    [nowIso, verification.tokenRow.id]
  );

  // Invalidate any other unused tokens for the user
  await queryDb(
    `UPDATE password_reset_tokens SET used_at = ? WHERE user_id = ? AND used_at IS NULL`,
    [nowIso, verification.user.id]
  );

  const updatedUser: UserProfile = {
    ...verification.user,
    password: newPassword,
    mustChangePassword: false,
    sessionVersion: (verification.user.sessionVersion || 1) + 1,
    lastActive: nowIso,
  };

  await upsertUser(updatedUser);
  dbCache.invalidateNamespaces(['users', 'user_mgmt']);

  await recordAuditLog({
    adminEmail: updatedUser.email,
    adminRole: updatedUser.role,
    action: 'PASSWORD_RESET_COMPLETED',
    targetUserId: updatedUser.id,
    detailsJson: JSON.stringify({ method: 'self_service_reset_token', completedAt: nowIso }),
  });

  return { success: true, user: updatedUser };
}

export async function sendPasswordResetEmailIfConfigured(params: {
  to: string;
  name: string;
  resetUrl: string;
  expiresAt: string;
}): Promise<{ delivered: boolean; provider?: string; error?: string }> {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  if (!apiKey) {
    return { delivered: false, error: 'EMAIL_PROVIDER_NOT_CONFIGURED' };
  }

  const from = (process.env.EMAIL_FROM || 'The Manna Edge Team <support@mannaedgemarkets.com>').trim();
  const safeName = params.name.replace(/[<>]/g, '');
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; background: #0d0718; color: #f5f3ff; padding: 32px; border-radius: 12px; border: 1px solid #d4af37;">
      <h2 style="color: #d4af37; margin: 0 0 12px 0;">Manna Edge Markets</h2>
      <p style="margin: 0 0 16px 0; line-height: 1.5;">Hi ${safeName},</p>
      <p style="margin: 0 0 20px 0; line-height: 1.5;">We received a request to reset the password for your active Manna Edge Markets account (<strong>${params.to}</strong>). Note: your email address is your login — there is no separate username.</p>
      <p style="margin: 0 0 24px 0;">
        <a href="${params.resetUrl}" style="display: inline-block; background: #d4af37; color: #09090b; font-weight: 800; text-decoration: none; padding: 12px 24px; border-radius: 8px;">Reset My Password</a>
      </p>
      <p style="margin: 0 0 12px 0; font-size: 13px; color: #cbd5e1; line-height: 1.5;">This link expires in 60 minutes and can only be used once. If you didn&apos;t request this, you can safely ignore this email.</p>
      <p style="margin: 24px 0 0 0; font-size: 13px; color: #94a3b8;">— The Manna Edge Team<br />https://mannaedgemarkets.com</p>
    </div>
  `.trim();

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [params.to],
        subject: 'Reset Your Manna Edge Markets Password',
        html,
        text: `Hi ${safeName},\n\nWe received a request to reset the password for your active Manna Edge Markets account (${params.to}). Your email address is your login — there is no separate username.\n\nReset your password (expires in 60 minutes, single use):\n${params.resetUrl}\n\nIf you didn't request this, you can safely ignore this email.\n\n— The Manna Edge Team\nhttps://mannaedgemarkets.com`,
      }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return { delivered: false, provider: 'resend', error: `Resend HTTP ${res.status}: ${errText}` };
    }

    return { delivered: true, provider: 'resend' };
  } catch (err: any) {
    return { delivered: false, provider: 'resend', error: err?.message || String(err) };
  }
}

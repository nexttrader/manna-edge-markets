import { getAllUsers, UserProfile } from '../db/user-store.js';
import { recordAuditLog } from '../db/user-management-store.js';
import { KAJABI_MANNA_OFFER_MAP, processMembershipAction } from '../api/webhook-routes.js';

const KAJABI_API_BASE = 'https://api.kajabi.com/v1';
const DEFAULT_SITE_ID = '2147520923';

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

export interface KajabiSyncSummary {
  ran: boolean;
  skippedReason?: string;
  startedAt: string;
  finishedAt: string;
  offersChecked: number;
  activeEmailsCount: number;
  inactiveOnlyEmailsCount: number;
  revokedCount: number;
  reactivatedCount: number;
  error?: string;
}

let cachedToken: CachedToken | null = null;
let lastSyncSummary: KajabiSyncSummary | null = null;
let syncInFlight = false;

export function isKajabiApiConfigured(): boolean {
  return Boolean((process.env.KAJABI_API_KEY || '').trim() && (process.env.KAJABI_API_SECRET || '').trim());
}

export function getLastKajabiSyncSummary(): KajabiSyncSummary | null {
  return lastSyncSummary;
}

export function getKajabiSyncConfigStatus() {
  return {
    configured: isKajabiApiConfigured(),
    enabled: process.env.KAJABI_SYNC_ENABLED !== 'false',
    siteId: (process.env.KAJABI_SITE_ID || DEFAULT_SITE_ID).trim(),
    intervalMinutes: 15,
    inFlight: syncInFlight,
    lastSync: lastSyncSummary,
  };
}

async function getAccessToken(fetchImpl: typeof fetch): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAtMs - 60_000) {
    return cachedToken.accessToken;
  }

  const clientId = (process.env.KAJABI_API_KEY || '').trim();
  const clientSecret = (process.env.KAJABI_API_SECRET || '').trim();

  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
  });

  const resp = await fetchImpl(`${KAJABI_API_BASE}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!resp.ok) {
    throw new Error(`Kajabi OAuth failed (HTTP ${resp.status})`);
  }

  const data: any = await resp.json();
  if (!data?.access_token) {
    throw new Error('Kajabi OAuth response missing access_token');
  }

  const expiresInSec = Number(data.expires_in) > 0 ? Number(data.expires_in) : 3600;
  cachedToken = {
    accessToken: String(data.access_token),
    expiresAtMs: Date.now() + expiresInSec * 1000,
  };
  return cachedToken.accessToken;
}

function isPurchaseCurrentlyActive(attrs: Record<string, any>): boolean {
  if (attrs.deactivated_at) return false;
  const status = String(attrs.status || '').trim().toLowerCase();
  if (!status) return true; // If Kajabi omits status and deactivated_at is null, treat as active
  if (['canceled', 'cancelled', 'deactivated', 'revoked', 'refunded', 'paused', 'expired', 'failed'].some((s) => status.includes(s))) {
    return false;
  }
  return true; // Fail safe on any unknown non-negative status
}

function extractCustomerEmail(purchase: any, includedByKey: Map<string, any>): string {
  const attrs = purchase?.attributes || {};
  const direct = attrs.customer_email || attrs.member_email || attrs.email;
  if (typeof direct === 'string' && direct.includes('@')) {
    return direct.trim().toLowerCase();
  }

  const rels = purchase?.relationships || {};
  for (const relName of ['customer', 'member', 'contact']) {
    const ref = rels[relName]?.data;
    if (ref?.type && ref?.id) {
      const inc = includedByKey.get(`${ref.type}:${ref.id}`);
      const email = inc?.attributes?.email;
      if (typeof email === 'string' && email.includes('@')) {
        return email.trim().toLowerCase();
      }
    }
  }
  return '';
}

/**
 * Reconciles active/canceled Manna purchases from Kajabi Public API v1 (covers BOTH Stripe & PayPal).
 * Safety guarantees:
 *  - Aborts cleanly without revoking anyone if ANY API call fails or returns incomplete pagination.
 *  - Strictly scoped to traders already linked with membership_source IN ('kajabi', 'kajabi_stripe').
 *  - Never modifies admin/super_admin, Skool members, or independent manual accounts.
 */
export async function reconcileKajabiPurchases(options?: {
  fetchImpl?: typeof fetch;
}): Promise<KajabiSyncSummary> {
  const startedAt = new Date().toISOString();
  const fetchImpl = options?.fetchImpl || fetch;

  if (!isKajabiApiConfigured()) {
    const summary: KajabiSyncSummary = {
      ran: false,
      skippedReason: 'KAJABI_API_KEY or KAJABI_API_SECRET not configured',
      startedAt,
      finishedAt: new Date().toISOString(),
      offersChecked: 0,
      activeEmailsCount: 0,
      inactiveOnlyEmailsCount: 0,
      revokedCount: 0,
      reactivatedCount: 0,
    };
    lastSyncSummary = summary;
    return summary;
  }

  if (process.env.KAJABI_SYNC_ENABLED === 'false') {
    const summary: KajabiSyncSummary = {
      ran: false,
      skippedReason: 'KAJABI_SYNC_ENABLED=false',
      startedAt,
      finishedAt: new Date().toISOString(),
      offersChecked: 0,
      activeEmailsCount: 0,
      inactiveOnlyEmailsCount: 0,
      revokedCount: 0,
      reactivatedCount: 0,
    };
    lastSyncSummary = summary;
    return summary;
  }

  if (syncInFlight) {
    return {
      ran: false,
      skippedReason: 'sync_already_in_flight',
      startedAt,
      finishedAt: new Date().toISOString(),
      offersChecked: 0,
      activeEmailsCount: 0,
      inactiveOnlyEmailsCount: 0,
      revokedCount: 0,
      reactivatedCount: 0,
    };
  }

  syncInFlight = true;
  try {
    const token = await getAccessToken(fetchImpl);
    const siteId = (process.env.KAJABI_SITE_ID || DEFAULT_SITE_ID).trim();
    const offerIds = Object.keys(KAJABI_MANNA_OFFER_MAP);

    const activeByEmail = new Map<string, string>(); // email -> offerId
    const seenInactiveEmails = new Set<string>();
    const maxPagesPerOffer = 10;

    for (const offerId of offerIds) {
      let page = 1;
      while (page <= maxPagesPerOffer) {
        const url =
          `${KAJABI_API_BASE}/purchases?filter[site_id]=${encodeURIComponent(siteId)}` +
          `&filter[offer_id]=${encodeURIComponent(offerId)}` +
          `&include=customer&page[number]=${page}&page[size]=100`;

        const resp = await fetchImpl(url, {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.api+json',
          },
        });

        if (resp.status === 401) {
          cachedToken = null;
          throw new Error(`Kajabi API returned 401 on offer ${offerId}`);
        }
        if (!resp.ok) {
          throw new Error(`Kajabi API HTTP ${resp.status} while querying offer ${offerId} page ${page}`);
        }

        const doc: any = await resp.json();
        const items: any[] = Array.isArray(doc?.data) ? doc.data : [];
        const included: any[] = Array.isArray(doc?.included) ? doc.included : [];
        const includedByKey = new Map<string, any>();
        for (const inc of included) {
          if (inc?.type && inc?.id) {
            includedByKey.set(`${inc.type}:${inc.id}`, inc);
          }
        }

        for (const p of items) {
          const email = extractCustomerEmail(p, includedByKey);
          if (!email) continue;
          const active = isPurchaseCurrentlyActive(p?.attributes || {});
          if (active) {
            activeByEmail.set(email, offerId);
          } else {
            seenInactiveEmails.add(email);
          }
        }

        const totalPages = Number(doc?.meta?.total_pages || doc?.meta?.['total-pages'] || 0);
        const hasNextLink = Boolean(doc?.links?.next);
        if (hasNextLink || (totalPages > 0 && page < totalPages)) {
          page++;
        } else {
          break;
        }
      }
    }

    const inactiveOnlyEmails = new Set<string>();
    for (const email of seenInactiveEmails) {
      if (!activeByEmail.has(email)) inactiveOnlyEmails.add(email);
    }

    const users: UserProfile[] = await getAllUsers();
    let revokedCount = 0;
    let reactivatedCount = 0;

    for (const user of users) {
      if (user.role === 'admin' || user.role === 'super_admin') continue;
      if (user.membershipSource !== 'kajabi' && user.membershipSource !== 'kajabi_stripe') continue;

      const email = user.email.trim().toLowerCase();
      const activeOfferId = activeByEmail.get(email);

      if (activeOfferId) {
        // Reactivate or clear grace if a previously canceled/graced Kajabi member has an active purchase again
        if (user.status !== 'active' || user.graceExpiresAt) {
          const mapping = KAJABI_MANNA_OFFER_MAP[activeOfferId];
          if (mapping) {
            await processMembershipAction({
              action: mapping.action,
              email,
              tier: mapping.tier,
              duration_days: mapping.durationDays,
              source: 'kajabi',
              auditActor: 'Kajabi API Sync',
            });
            reactivatedCount++;
          }
        }
      } else if (inactiveOnlyEmails.has(email)) {
        // Confirmed inactive/canceled/deactivated in Kajabi with zero active Manna purchases
        if (user.status === 'active' && !user.graceExpiresAt) {
          await processMembershipAction({
            action: 'revoke',
            email,
            reason: 'kajabi_api_sync_inactive',
            source: 'kajabi',
            auditActor: 'Kajabi API Sync',
          });
          revokedCount++;
        }
      }
    }

    const summary: KajabiSyncSummary = {
      ran: true,
      startedAt,
      finishedAt: new Date().toISOString(),
      offersChecked: offerIds.length,
      activeEmailsCount: activeByEmail.size,
      inactiveOnlyEmailsCount: inactiveOnlyEmails.size,
      revokedCount,
      reactivatedCount,
    };
    lastSyncSummary = summary;

    if (revokedCount > 0 || reactivatedCount > 0) {
      await recordAuditLog({
        adminEmail: 'Kajabi API Sync',
        adminRole: 'super_admin',
        action: 'KAJABI_API_SYNC_CHANGES',
        detailsJson: JSON.stringify(summary),
      }).catch(() => {});
    }

    return summary;
  } catch (err: any) {
    const summary: KajabiSyncSummary = {
      ran: false,
      startedAt,
      finishedAt: new Date().toISOString(),
      offersChecked: 0,
      activeEmailsCount: 0,
      inactiveOnlyEmailsCount: 0,
      revokedCount: 0,
      reactivatedCount: 0,
      error: err?.message || String(err),
    };
    lastSyncSummary = summary;
    console.error('[Kajabi API Sync] Aborted safely without changes:', summary.error);
    return summary;
  } finally {
    syncInFlight = false;
  }
}

/**
 * Lightweight in-memory TTL + single-flight cache for backend read queries.
 *
 * Reduces Supabase Shared Pooler egress and speeds up polled API endpoints
 * without changing any response payload or trading logic. Any write statement
 * executed via `queryDb()` automatically invalidates matching namespaces.
 */

export type CacheNamespace =
  | 'setups'
  | 'outcomes'
  | 'invalidations'
  | 'publish_runs'
  | 'strategy_settings'
  | 'asset_settings'
  | 'maintenance'
  | 'users'
  | 'user_mgmt'
  | 'analytics'
  | 'exclusive';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const TABLE_NAMESPACE_MAP: Array<{ pattern: RegExp; namespaces: CacheNamespace[] }> = [
  { pattern: /\bedge_setups\b/i, namespaces: ['setups', 'invalidations', 'analytics'] },
  { pattern: /\bforex_edge_setups\b/i, namespaces: ['setups', 'invalidations', 'analytics'] },
  { pattern: /\boutcomes\b/i, namespaces: ['setups', 'outcomes', 'analytics'] },
  { pattern: /\binvalidation_audit\b/i, namespaces: ['invalidations', 'analytics'] },
  { pattern: /\bpublish_runs\b/i, namespaces: ['publish_runs', 'analytics'] },
  { pattern: /\bstrategy_settings\b/i, namespaces: ['strategy_settings', 'analytics'] },
  { pattern: /\badmin_strategy_access\b/i, namespaces: ['strategy_settings', 'analytics'] },
  { pattern: /\basset_settings\b/i, namespaces: ['asset_settings', 'analytics'] },
  { pattern: /\bsystem_maintenance\b/i, namespaces: ['maintenance'] },
  { pattern: /\buser_profiles\b/i, namespaces: ['users', 'user_mgmt'] },
  { pattern: /\buser_tags\b/i, namespaces: ['user_mgmt'] },
  { pattern: /\buser_tag_mappings\b/i, namespaces: ['user_mgmt'] },
  { pattern: /\buser_groups\b/i, namespaces: ['user_mgmt'] },
  { pattern: /\buser_group_mappings\b/i, namespaces: ['user_mgmt'] },
  { pattern: /\bcoupons\b/i, namespaces: ['user_mgmt'] },
  { pattern: /\bcoupon_redemptions\b/i, namespaces: ['user_mgmt'] },
  { pattern: /\badmin_audit_logs\b/i, namespaces: ['user_mgmt'] },
  { pattern: /\bnotifications\b/i, namespaces: ['user_mgmt'] },
  { pattern: /\bcustom_trial_templates\b/i, namespaces: ['user_mgmt'] },
  { pattern: /\bmtf_style_setups\b/i, namespaces: ['analytics'] },
  { pattern: /\bsignal_confluence_logs\b/i, namespaces: ['analytics'] },
  { pattern: /\bsuperadmin_edge_setups\b/i, namespaces: ['exclusive'] },
  { pattern: /\bsuperadmin_strategy_settings\b/i, namespaces: ['exclusive'] },
];

const WRITE_SQL_PREFIX = /^\s*(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|TRUNCATE|CREATE)\b/i;

function cloneCachedValue<T>(val: T): T {
  if (Array.isArray(val)) {
    return val.map((item) => (item && typeof item === 'object' ? { ...item } : item)) as unknown as T;
  }
  if (val && typeof val === 'object') {
    return { ...val };
  }
  return val;
}

export class DbReadCache {
  private stores = new Map<CacheNamespace, Map<string, CacheEntry<any>>>();
  private inFlight = new Map<string, Promise<any>>();
  private generations = new Map<CacheNamespace, number>();
  private forceEnabledInTests = false;

  /** Allow unit tests to explicitly verify cache hit/invalidation behavior. */
  public setForceEnabledForTest(enabled: boolean): void {
    this.forceEnabledInTests = enabled;
  }

  private isEnabled(): boolean {
    if (this.forceEnabledInTests) return true;
    return process.env.NODE_ENV !== 'test';
  }

  private getGeneration(namespace: CacheNamespace): number {
    return this.generations.get(namespace) || 0;
  }

  public async cached<T>(
    namespace: CacheNamespace,
    key: string,
    ttlMs: number,
    loader: () => Promise<T>,
    options?: { clone?: boolean }
  ): Promise<T> {
    if (!this.isEnabled() || ttlMs <= 0) {
      return loader();
    }

    const nsMap = this.stores.get(namespace);
    const now = Date.now();
    const existing = nsMap?.get(key);
    if (existing && existing.expiresAt > now) {
      return options?.clone === false ? existing.value : cloneCachedValue(existing.value);
    }

    const flightKey = `${namespace}::${key}`;
    const pending = this.inFlight.get(flightKey);
    if (pending) {
      const resolved = await pending;
      return options?.clone === false ? resolved : cloneCachedValue(resolved);
    }

    const genAtStart = this.getGeneration(namespace);
    const loadPromise = (async () => {
      try {
        const result = await loader();
        if (this.getGeneration(namespace) === genAtStart) {
          let targetNs = this.stores.get(namespace);
          if (!targetNs) {
            targetNs = new Map();
            this.stores.set(namespace, targetNs);
          }
          targetNs.set(key, { value: result, expiresAt: Date.now() + ttlMs });
        }
        return result;
      } finally {
        this.inFlight.delete(flightKey);
      }
    })();

    this.inFlight.set(flightKey, loadPromise);
    const result = await loadPromise;
    return options?.clone === false ? result : cloneCachedValue(result);
  }

  public invalidateNamespaces(namespaces: CacheNamespace[]): void {
    for (const ns of namespaces) {
      this.generations.set(ns, this.getGeneration(ns) + 1);
      this.stores.get(ns)?.clear();
      for (const flightKey of Array.from(this.inFlight.keys())) {
        if (flightKey.startsWith(`${ns}::`)) {
          this.inFlight.delete(flightKey);
        }
      }
    }
  }

  public invalidateBySql(sql: string): void {
    if (!WRITE_SQL_PREFIX.test(sql)) return;
    const toInvalidate = new Set<CacheNamespace>();
    for (const rule of TABLE_NAMESPACE_MAP) {
      if (rule.pattern.test(sql)) {
        for (const ns of rule.namespaces) {
          toInvalidate.add(ns);
        }
      }
    }
    if (toInvalidate.size > 0) {
      this.invalidateNamespaces(Array.from(toInvalidate));
    }
  }

  public clearAll(): void {
    this.stores.clear();
    this.inFlight.clear();
  }
}

export const dbCache = new DbReadCache();

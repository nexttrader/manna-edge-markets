import { API_BASE } from '../config';

export interface ActiveSetupsResponse {
  ok: boolean;
  status: number;
  data: any;
}

export interface HydratedRunnersSnapshot {
  runnerSetups: any[];
  allRunnerSetups: any[];
}

const DEDUP_TTL_MS = 5000;
const SWR_STORAGE_PREFIX = 'manna_active_setups_swr_v1:';
const RUNNER_SWR_STORAGE_PREFIX = 'manna_runner_setups_swr_v1:';
const SWR_MAX_AGE_MS = 5 * 60 * 1000; // 5 minutes

const inFlightRequests = new Map<string, Promise<ActiveSetupsResponse>>();
const recentCache = new Map<string, { ts: number; response: ActiveSetupsResponse }>();

function buildKey(role: string, email: string): string {
  const normalizedRole = (role || 'trader').trim();
  const normalizedEmail = (email || '').trim().toLowerCase();
  return `${normalizedRole}:${normalizedEmail}`;
}

export function getHydratedActiveSetups(options?: {
  role?: string;
  email?: string;
}): any[] | null {
  const email = options?.email || '';
  if (!email) return null;

  const key = buildKey(options?.role || 'trader', email);
  const now = Date.now();

  const memCached = recentCache.get(key);
  if (
    memCached &&
    now - memCached.ts < SWR_MAX_AGE_MS &&
    memCached.response.ok &&
    !memCached.response.data?.maintenanceMode &&
    Array.isArray(memCached.response.data?.setups)
  ) {
    return memCached.response.data.setups;
  }

  if (typeof window === 'undefined' || !window.sessionStorage) {
    return null;
  }

  try {
    const raw = window.sessionStorage.getItem(`${SWR_STORAGE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.ts === 'number' &&
      now - parsed.ts < SWR_MAX_AGE_MS &&
      Array.isArray(parsed.setups)
    ) {
      return parsed.setups;
    }
    window.sessionStorage.removeItem(`${SWR_STORAGE_PREFIX}${key}`);
  } catch {
    // Ignore storage read/parse failures
  }

  return null;
}

export function getHydratedRunnerSetups(options?: {
  role?: string;
  email?: string;
}): HydratedRunnersSnapshot | null {
  const email = options?.email || '';
  if (!email || typeof window === 'undefined' || !window.sessionStorage) {
    return null;
  }

  const key = buildKey(options?.role || 'trader', email);
  const now = Date.now();

  try {
    const raw = window.sessionStorage.getItem(`${RUNNER_SWR_STORAGE_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed.ts === 'number' &&
      now - parsed.ts < SWR_MAX_AGE_MS &&
      Array.isArray(parsed.runnerSetups) &&
      Array.isArray(parsed.allRunnerSetups)
    ) {
      return {
        runnerSetups: parsed.runnerSetups,
        allRunnerSetups: parsed.allRunnerSetups
      };
    }
    window.sessionStorage.removeItem(`${RUNNER_SWR_STORAGE_PREFIX}${key}`);
  } catch {
    // Ignore storage read/parse failures
  }

  return null;
}

export function persistRunnerSetupsSWR(
  role: string,
  email: string,
  runnerSetups: any[],
  allRunnerSetups: any[]
): void {
  if (!email || typeof window === 'undefined' || !window.sessionStorage) return;
  const key = buildKey(role, email);
  try {
    window.sessionStorage.setItem(
      `${RUNNER_SWR_STORAGE_PREFIX}${key}`,
      JSON.stringify({ ts: Date.now(), runnerSetups, allRunnerSetups })
    );
  } catch {
    // Ignore quota/private-mode errors
  }
}

export function invalidateActiveSetupsCache(): void {
  recentCache.clear();
}

export async function fetchActiveSetupsDeduped(
  role: string,
  email: string,
  force = false
): Promise<ActiveSetupsResponse> {
  const normalizedRole = (role || 'trader').trim();
  const key = buildKey(normalizedRole, email);

  if (!force) {
    const cached = recentCache.get(key);
    if (cached && Date.now() - cached.ts < DEDUP_TTL_MS) {
      return cached.response;
    }

    const inFlight = inFlightRequests.get(key);
    if (inFlight) {
      return inFlight;
    }
  }

  const encodedEmail = encodeURIComponent(email);
  const requestPromise = (async (): Promise<ActiveSetupsResponse> => {
    const res = await fetch(
      `${API_BASE}/api/accelerate/active-setups?role=${encodeURIComponent(normalizedRole)}&email=${encodedEmail}`
    );
    const data = await res.json().catch(() => ({}));
    const response: ActiveSetupsResponse = {
      ok: res.ok,
      status: res.status,
      data
    };
    if (res.ok) {
      recentCache.set(key, { ts: Date.now(), response });
      if (
        !data?.maintenanceMode &&
        Array.isArray(data?.setups) &&
        typeof window !== 'undefined' &&
        window.sessionStorage
      ) {
        try {
          window.sessionStorage.setItem(
            `${SWR_STORAGE_PREFIX}${key}`,
            JSON.stringify({ ts: Date.now(), setups: data.setups })
          );
        } catch {
          // Ignore storage quota/private-mode errors
        }
      }
    }
    return response;
  })().finally(() => {
    if (inFlightRequests.get(key) === requestPromise) {
      inFlightRequests.delete(key);
    }
  });

  inFlightRequests.set(key, requestPromise);
  return requestPromise;
}

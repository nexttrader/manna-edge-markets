import { queryDb } from '../db/database';
import { createLogger } from '../telemetry/logger';
import { newsEngine, getNewsEventType } from '../news/news-engine';

const logger = createLogger('EliteFractalNews');

export type Tier1EventType = 'CPI' | 'NFP' | 'FOMC';

export interface Tier1ReleaseScheduleItem {
  dateStr: string; // YYYY-MM-DD (America/New_York)
  type: Tier1EventType;
  label: string;
  hourET: number;
  minuteET: number;
}

// Official US BLS CPI, BLS NFP, and Federal Reserve FOMC statement times (ET) for 2025–2027
const TIER1_CPI_DATES: readonly string[] = [
  '2025-01-15', '2025-02-12', '2025-03-12', '2025-04-10', '2025-05-13', '2025-06-11',
  '2025-07-15', '2025-08-12', '2025-09-11', '2025-10-24', '2025-12-18',
  '2026-01-13', '2026-02-13', '2026-03-11', '2026-04-10', '2026-05-12', '2026-06-10',
  '2026-07-14', '2026-08-12', '2026-09-11', '2026-10-14', '2026-11-10', '2026-12-10',
  '2027-01-13', '2027-02-11', '2027-03-10', '2027-04-13', '2027-05-12', '2027-06-10',
  '2027-07-14', '2027-08-11', '2027-09-14', '2027-10-14', '2027-11-10', '2027-12-10',
];

const TIER1_NFP_DATES: readonly string[] = [
  '2025-01-10', '2025-02-07', '2025-03-07', '2025-04-04', '2025-05-02', '2025-06-06',
  '2025-07-03', '2025-08-01', '2025-09-05', '2025-11-20', '2025-12-16',
  '2026-01-09', '2026-02-11', '2026-03-06', '2026-04-03', '2026-05-08', '2026-06-05',
  '2026-07-02', '2026-08-07', '2026-09-04', '2026-10-02', '2026-11-06', '2026-12-04',
  '2027-01-08', '2027-02-05', '2027-03-05', '2027-04-02', '2027-05-07', '2027-06-04',
  '2027-07-02', '2027-08-06', '2027-09-03', '2027-10-08', '2027-11-05', '2027-12-03',
];

const TIER1_FOMC_DATES: readonly string[] = [
  '2025-01-29', '2025-03-19', '2025-05-07', '2025-06-18', '2025-07-30', '2025-09-17', '2025-10-29', '2025-12-10',
  '2026-01-28', '2026-03-18', '2026-04-29', '2026-06-17', '2026-07-29', '2026-09-16', '2026-10-28', '2026-12-09',
  '2027-01-27', '2027-03-17', '2027-04-28', '2027-06-09', '2027-07-28', '2027-09-15', '2027-11-17',
];

export const TIER1_RELEASE_SCHEDULE: Tier1ReleaseScheduleItem[] = [
  ...TIER1_CPI_DATES.map((dateStr) => ({ dateStr, type: 'CPI' as const, label: 'CPI (08:30 ET)', hourET: 8, minuteET: 30 })),
  ...TIER1_NFP_DATES.map((dateStr) => ({ dateStr, type: 'NFP' as const, label: 'NFP (08:30 ET)', hourET: 8, minuteET: 30 })),
  ...TIER1_FOMC_DATES.map((dateStr) => ({ dateStr, type: 'FOMC' as const, label: 'FOMC (14:00 ET)', hourET: 14, minuteET: 0 })),
];

const TIER1_BY_DATE: Map<string, Tier1ReleaseScheduleItem[]> = (() => {
  const map = new Map<string, Tier1ReleaseScheduleItem[]>();
  for (const item of TIER1_RELEASE_SCHEDULE) {
    const arr = map.get(item.dateStr) || [];
    arr.push(item);
    map.set(item.dateStr, arr);
  }
  return map;
})();

const ET_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function getETDateParts(date: Date): {
  dateStr: string;
  weekday: string;
  hour: number;
  minute: number;
  minutesOfDay: number;
} {
  const parts = ET_FORMATTER.formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const weekday = get('weekday');
  const hour = parseInt(get('hour'), 10) % 24;
  const minute = parseInt(get('minute'), 10);
  return {
    dateStr: `${year}-${month}-${day}`,
    weekday,
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
  };
}

/**
 * Checks whether a single instant falls within ±(beforeMin / afterMin) of any Tier-1
 * US release (CPI, NFP, FOMC). Checks both the official 2025–2027 schedule and live
 * ForexFactory events cached in `newsEngine`.
 */
export function checkTier1NewsWindow(
  date: Date,
  beforeMin = 15,
  afterMin = 15
): { inWindow: boolean; eventName: string | null; eventType: Tier1EventType | null; eventDateStr: string | null } {
  const et = getETDateParts(date);

  const scheduled = TIER1_BY_DATE.get(et.dateStr);
  if (scheduled && scheduled.length > 0) {
    for (const item of scheduled) {
      const evMinutes = item.hourET * 60 + item.minuteET;
      const diff = et.minutesOfDay - evMinutes;
      if (diff >= -beforeMin && diff <= afterMin) {
        return {
          inWindow: true,
          eventName: item.label,
          eventType: item.type,
          eventDateStr: item.dateStr,
        };
      }
    }
  }

  // Also check live feed events (safe try/catch for standalone scripts)
  try {
    const liveEvents = newsEngine.getAllEvents();
    const targetMs = date.getTime();
    for (const ev of liveEvents) {
      if (ev.impact !== 'high') continue;
      const curr = (ev.currency || ev.country || '').toUpperCase();
      if (curr !== 'USD') continue;
      const type = getNewsEventType(ev);
      if (type === 'OTHER') continue;
      const evMs = new Date(ev.eventTime).getTime();
      if (!Number.isFinite(evMs)) continue;
      const diffMin = (targetMs - evMs) / 60000;
      if (diffMin >= -beforeMin && diffMin <= afterMin) {
        const evEt = getETDateParts(new Date(evMs));
        const hm = `${String(evEt.hour).padStart(2, '0')}:${String(evEt.minute).padStart(2, '0')}`;
        return {
          inWindow: true,
          eventName: `${type} (${hm} ET)`,
          eventType: type,
          eventDateStr: evEt.dateStr,
        };
      }
    }
  } catch {
    // ignore when running outside server bootstrap
  }

  return { inWindow: false, eventName: null, eventType: null, eventDateStr: null };
}

/**
 * Checks whether a trade interval [entryDate, exitDate] spans across any Tier-1
 * CPI, NFP, or FOMC release window (default ±5 minutes around release time).
 */
export function checkTradeSpansTier1News(
  entryDate: Date,
  exitDate: Date,
  beforeMin = 5,
  afterMin = 5
): { spansNews: boolean; eventName: string | null; eventType: Tier1EventType | null; eventDateStr: string | null } {
  const startMs = entryDate.getTime();
  const endMs = exitDate.getTime();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return { spansNews: false, eventName: null, eventType: null, eventDateStr: null };
  }

  // Build candidate ET date strings from entry date through exit date (capped at 7 days for safety)
  const dayCursor = new Date(startMs - 86_400_000);
  const maxMs = Math.min(endMs + 86_400_000, startMs + 7 * 86_400_000);
  const seen = new Set<string>();

  while (dayCursor.getTime() <= maxMs) {
    const etDate = getETDateParts(dayCursor).dateStr;
    if (!seen.has(etDate)) {
      seen.add(etDate);
      const items = TIER1_BY_DATE.get(etDate);
      if (items) {
        for (const item of items) {
          const evMs = etDateTimeToUtcMs(item.dateStr, item.hourET, item.minuteET);
          const winStart = evMs - beforeMin * 60_000;
          const winEnd = evMs + afterMin * 60_000;
          if (startMs <= winEnd && endMs >= winStart) {
            return {
              spansNews: true,
              eventName: item.label,
              eventType: item.type,
              eventDateStr: item.dateStr,
            };
          }
        }
      }
    }
    dayCursor.setTime(dayCursor.getTime() + 12 * 3_600_000);
  }

  return { spansNews: false, eventName: null, eventType: null, eventDateStr: null };
}

/**
 * Converts an America/New_York calendar date + HH:MM time accurately to UTC epoch ms
 * (respects EST/EDT DST automatically).
 */
export function etDateTimeToUtcMs(dateStr: string, hourET: number, minuteET: number): number {
  const [y, m, d] = dateStr.split('-').map((n) => parseInt(n, 10));
  // Initial guess in UTC (EST is UTC-5, EDT is UTC-4)
  let guessMs = Date.UTC(y, m - 1, d, hourET + 5, minuteET, 0, 0);
  const check = getETDateParts(new Date(guessMs));
  const targetMinutes = hourET * 60 + minuteET;
  let diffMin = targetMinutes - check.minutesOfDay;
  if (check.dateStr < dateStr) diffMin += 1440;
  else if (check.dateStr > dateStr) diffMin -= 1440;
  guessMs += diffMin * 60_000;
  return guessMs;
}

/**
 * True when Futures prop accounts should be flat (4:05 PM ET to 5:59 PM ET Mon–Fri).
 */
export function isFuturesDailyFlattenWindow(date: Date, flattenHourET = 16, flattenMinET = 5): boolean {
  const et = getETDateParts(date);
  if (et.weekday === 'Sat' || et.weekday === 'Sun') return false;
  const startMin = flattenHourET * 60 + flattenMinET;
  const endMin = 17 * 60 + 59; // Before Sunday/daily 18:00 ET reopen
  return et.minutesOfDay >= startMin && et.minutesOfDay <= endMin;
}

/**
 * Returns the first 4:10 PM ET UTC timestamp that falls strictly between (entryMs, exitMs),
 * or null if the trade never stayed open across a daily 4:10 PM ET Futures close.
 */
export function findFirstFutures410CloseBetween(entryMs: number, exitMs: number): { closeMs: number; dateStr: string } | null {
  if (!Number.isFinite(entryMs) || !Number.isFinite(exitMs) || exitMs <= entryMs) return null;
  const cursor = new Date(entryMs);
  const seen = new Set<string>();
  const maxMs = Math.min(exitMs, entryMs + 10 * 86_400_000);

  while (cursor.getTime() <= maxMs + 86_400_000) {
    const et = getETDateParts(cursor);
    if (!seen.has(et.dateStr)) {
      seen.add(et.dateStr);
      if (et.weekday !== 'Sat' && et.weekday !== 'Sun') {
        const closeMs = etDateTimeToUtcMs(et.dateStr, 16, 10);
        if (closeMs > entryMs && closeMs < exitMs) {
          return { closeMs, dateStr: et.dateStr };
        }
      }
    }
    cursor.setTime(cursor.getTime() + 12 * 3_600_000);
  }
  return null;
}

// =============================================================================
// PERSISTED SUPER ADMIN PROP GUARD SETTINGS
// =============================================================================
export interface EliteFractalPropGuards {
  newsBlackoutEnabled: boolean;
  newsWindowMinutes: number;
  futuresFlattenEnabled: boolean;
  updatedAt: string | null;
}

const KEY_NEWS_BLACKOUT = 'elite_fractal_news_blackout_enabled';
const KEY_NEWS_WINDOW = 'elite_fractal_news_window_min';
const KEY_FUTURES_FLATTEN = 'elite_fractal_futures_flatten_enabled';

let guardsCache: EliteFractalPropGuards | null = null;

export async function getEliteFractalPropGuards(): Promise<EliteFractalPropGuards> {
  if (guardsCache) return guardsCache;
  const defaults: EliteFractalPropGuards = {
    newsBlackoutEnabled: false,
    newsWindowMinutes: 15,
    futuresFlattenEnabled: false,
    updatedAt: null,
  };
  try {
    const rows = await queryDb<{ key: string; value: string; updated_at: string | null }>(
      `SELECT key, value, updated_at FROM superadmin_strategy_settings WHERE key IN (?, ?, ?)`,
      [KEY_NEWS_BLACKOUT, KEY_NEWS_WINDOW, KEY_FUTURES_FLATTEN]
    );
    let latest: string | null = null;
    for (const r of rows || []) {
      if (r.key === KEY_NEWS_BLACKOUT) defaults.newsBlackoutEnabled = r.value === 'true';
      if (r.key === KEY_FUTURES_FLATTEN) defaults.futuresFlattenEnabled = r.value === 'true';
      if (r.key === KEY_NEWS_WINDOW) {
        const n = parseInt(r.value, 10);
        if (Number.isFinite(n) && n >= 2 && n <= 60) defaults.newsWindowMinutes = n;
      }
      if (r.updated_at && (!latest || r.updated_at > latest)) latest = r.updated_at;
    }
    defaults.updatedAt = latest;
  } catch (err: any) {
    logger.warn({ err: err.message }, 'EliteFractalPropGuards: Could not load guard settings — using defaults');
  }
  guardsCache = defaults;
  return defaults;
}

export async function setEliteFractalPropGuards(
  patch: Partial<Pick<EliteFractalPropGuards, 'newsBlackoutEnabled' | 'newsWindowMinutes' | 'futuresFlattenEnabled'>>
): Promise<EliteFractalPropGuards> {
  const current = await getEliteFractalPropGuards();
  const next: EliteFractalPropGuards = {
    newsBlackoutEnabled: typeof patch.newsBlackoutEnabled === 'boolean' ? patch.newsBlackoutEnabled : current.newsBlackoutEnabled,
    futuresFlattenEnabled: typeof patch.futuresFlattenEnabled === 'boolean' ? patch.futuresFlattenEnabled : current.futuresFlattenEnabled,
    newsWindowMinutes:
      typeof patch.newsWindowMinutes === 'number' && Number.isFinite(patch.newsWindowMinutes)
        ? Math.max(2, Math.min(60, Math.round(patch.newsWindowMinutes)))
        : current.newsWindowMinutes,
    updatedAt: new Date().toISOString(),
  };

  const pairs: Array<[string, string]> = [
    [KEY_NEWS_BLACKOUT, next.newsBlackoutEnabled ? 'true' : 'false'],
    [KEY_FUTURES_FLATTEN, next.futuresFlattenEnabled ? 'true' : 'false'],
    [KEY_NEWS_WINDOW, String(next.newsWindowMinutes)],
  ];
  for (const [key, value] of pairs) {
    await queryDb(`DELETE FROM superadmin_strategy_settings WHERE key = ?`, [key]);
    await queryDb(
      `INSERT INTO superadmin_strategy_settings (key, value, updated_at) VALUES (?, ?, ?)`,
      [key, value, next.updatedAt]
    );
  }
  guardsCache = next;
  logger.info(next, '🛡️ EliteFractal Prop Guard settings updated');
  return next;
}

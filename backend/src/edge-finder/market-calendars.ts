import type { Candle } from '../discovery/types';

export type ExchangeCalendarType = 'FX_OTC' | 'CME_GLOBEX' | 'COMEX_NYMEX' | 'CBOT_GRAINS' | 'CRYPTO_24_7';

export type MarketSessionId =
  | 'FX_NY_CLOSE'
  | 'CME_EQUITY_CLOSE'
  | 'CBOT_EQUITY_CLOSE'
  | 'CBOT_RATES_CLOSE'
  | 'COMEX_METALS_CLOSE'
  | 'NYMEX_METALS_CLOSE'
  | 'NYMEX_ENERGY_CLOSE'
  | 'CBOT_GRAINS_CLOSE'
  | 'CRYPTO_UTC_CLOSE';

export interface InstrumentSessionSpec {
  instrument: string;
  assetClass: 'forex' | 'futures' | 'crypto';
  exchangeCode: 'OTC_FX_NY' | 'CME' | 'CBOT' | 'COMEX' | 'NYMEX' | 'CRYPTO_GLOBAL';
  marketSession: MarketSessionId;
  calendarType: ExchangeCalendarType;
  timeZone: 'America/New_York' | 'America/Chicago' | 'UTC';
  /** Official daily close hour in `timeZone` (24 = 00:00 next day for UTC crypto close) */
  closeHour: number;
  closeMinute: number;
  /** Early-close local time on US holiday-shortened sessions (where applicable) */
  earlyCloseHour?: number;
  earlyCloseMinute?: number;
  /** Minutes after official close before a daily bar is considered settled */
  settlementBufferMinutes: number;
}

export interface ExchangeDayStatus {
  dateStr: string;
  isTradingDay: boolean;
  reason: 'trading_day' | 'weekend' | 'exchange_holiday';
  holidayName?: string;
  isEarlyClose: boolean;
  closeHour: number;
  closeMinute: number;
}

// ── Date & Timezone Helpers (Automatic IANA DST via Intl.DateTimeFormat) ──────

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function parseYmd(dateStr: string): { year: number; month: number; day: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) throw new Error(`Invalid YYYY-MM-DD date: ${dateStr}`);
  return {
    year: Number(m[1]),
    month: Number(m[2]),
    day: Number(m[3])
  };
}

export function shiftCalendarDays(dateStr: string, deltaDays: number): string {
  const { year, month, day } = parseYmd(dateStr);
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays, 12, 0, 0));
  return formatYmd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/** Returns 0 = Sun ... 6 = Sat for a YYYY-MM-DD calendar date */
export function getDayOfWeek(dateStr: string): number {
  const { year, month, day } = parseYmd(dateStr);
  return new Date(Date.UTC(year, month - 1, day, 12, 0, 0)).getUTCDay();
}

const tzFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getTzFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = tzFormatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    });
    tzFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

export function getZonedParts(
  date: Date,
  timeZone: string
): { year: number; month: number; day: number; hour: number; minute: number; second: number; ymd: string } {
  const parts = getTzFormatter(timeZone).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || '0');
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const hour = get('hour') % 24;
  const minute = get('minute');
  const second = get('second');
  return { year, month, day, hour, minute, second, ymd: formatYmd(year, month, day) };
}

/**
 * Converts a wall-clock local time in an IANA timezone (e.g. 17:00 America/New_York
 * or 13:20 America/Chicago) to an exact UTC Date, handling DST transitions automatically.
 * Supports hour === 24 to represent 00:00 of the following calendar day (e.g. Crypto UTC close).
 */
export function zonedLocalToUtc(
  dateStr: string,
  hour: number,
  minute: number,
  timeZone: string
): Date {
  let targetDateStr = dateStr;
  let targetHour = hour;
  if (targetHour === 24 && minute === 0) {
    targetDateStr = shiftCalendarDays(dateStr, 1);
    targetHour = 0;
  }

  const { year, month, day } = parseYmd(targetDateStr);
  const targetAsUtcMs = Date.UTC(year, month - 1, day, targetHour, minute, 0, 0);

  if (timeZone === 'UTC') {
    return new Date(targetAsUtcMs);
  }

  // Two-pass offset refinement handles spring-forward & fall-back DST boundaries accurately
  let guessMs = targetAsUtcMs;
  for (let i = 0; i < 3; i++) {
    const p = getZonedParts(new Date(guessMs), timeZone);
    const localAsUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
    const diffMs = targetAsUtcMs - localAsUtcMs;
    if (diffMs === 0) break;
    guessMs += diffMs;
  }

  return new Date(guessMs);
}

// ── Algorithmic Exchange Holiday Computation (Works for Any Year) ─────────────

function nthWeekdayOfMonth(year: number, month: number, weekday: number, nth: number): string {
  const firstDow = new Date(Date.UTC(year, month - 1, 1, 12, 0, 0)).getUTCDay();
  const offset = (weekday - firstDow + 7) % 7;
  const day = 1 + offset + (nth - 1) * 7;
  return formatYmd(year, month, day);
}

function lastWeekdayOfMonth(year: number, month: number, weekday: number): string {
  const lastDay = new Date(Date.UTC(year, month, 0, 12, 0, 0)).getUTCDate();
  const lastDow = new Date(Date.UTC(year, month - 1, lastDay, 12, 0, 0)).getUTCDay();
  const back = (lastDow - weekday + 7) % 7;
  return formatYmd(year, month, lastDay - back);
}

/** Observed US exchange date: Sat -> Fri, Sun -> Mon */
function observedFixedHoliday(year: number, month: number, day: number): string {
  const raw = formatYmd(year, month, day);
  const dow = getDayOfWeek(raw);
  if (dow === 6) return shiftCalendarDays(raw, -1);
  if (dow === 0) return shiftCalendarDays(raw, 1);
  return raw;
}

/** Anonymous Gregorian Easter Sunday -> Good Friday (-2 days) */
function computeGoodFriday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return shiftCalendarDays(formatYmd(year, month, day), -2);
}

interface YearHolidayTable {
  /** Full closure dates -> holiday name */
  fullClosures: Map<string, string>;
  /** Early-close dates -> holiday name */
  earlyCloses: Map<string, string>;
}

const holidayTableCache = new Map<string, YearHolidayTable>();

function getHolidayTable(calendarType: ExchangeCalendarType, year: number): YearHolidayTable {
  const key = `${calendarType}:${year}`;
  const cached = holidayTableCache.get(key);
  if (cached) return cached;

  const fullClosures = new Map<string, string>();
  const earlyCloses = new Map<string, string>();

  if (calendarType === 'CRYPTO_24_7') {
    const empty = { fullClosures, earlyCloses };
    holidayTableCache.set(key, empty);
    return empty;
  }

  const newYears = observedFixedHoliday(year, 1, 1);
  // Also handle Dec 31 when Jan 1 of next year falls on Saturday
  const nextYearNewYears = observedFixedHoliday(year + 1, 1, 1);
  const mlkDay = nthWeekdayOfMonth(year, 1, 1, 3);
  const presidentsDay = nthWeekdayOfMonth(year, 2, 1, 3);
  const goodFriday = computeGoodFriday(year);
  const memorialDay = lastWeekdayOfMonth(year, 5, 1);
  const juneteenth = observedFixedHoliday(year, 6, 19);
  const independenceDay = observedFixedHoliday(year, 7, 4);
  const laborDay = nthWeekdayOfMonth(year, 9, 1, 1);
  const thanksgiving = nthWeekdayOfMonth(year, 11, 4, 4);
  const dayAfterThanksgiving = shiftCalendarDays(thanksgiving, 1);
  const christmas = observedFixedHoliday(year, 12, 25);
  const christmasEve = formatYmd(year, 12, 24);

  if (calendarType === 'FX_OTC') {
    // Global spot FX shuts down on New Year's Day, Good Friday, and Christmas Day
    fullClosures.set(formatYmd(year, 1, 1), "New Year's Day");
    fullClosures.set(newYears, "New Year's Day (Observed)");
    if (nextYearNewYears.startsWith(`${year}-`)) {
      fullClosures.set(nextYearNewYears, "New Year's Day (Observed)");
    }
    fullClosures.set(goodFriday, 'Good Friday');
    fullClosures.set(formatYmd(year, 12, 25), 'Christmas Day');
    fullClosures.set(christmas, 'Christmas Day (Observed)');
  } else {
    // CME Group (CME_GLOBEX, COMEX_NYMEX, CBOT_GRAINS):
    // No official daily clearing/settlement bar is published on the 10 US CME Exchange Holidays
    // (holiday Globex trades roll into the next business day's official settlement).
    // Day After Thanksgiving and Christmas Eve are shortened early-close settlement days.
    fullClosures.set(newYears, "New Year's Day");
    if (nextYearNewYears.startsWith(`${year}-`)) {
      fullClosures.set(nextYearNewYears, "New Year's Day (Observed)");
    }
    fullClosures.set(mlkDay, 'Martin Luther King Jr. Day');
    fullClosures.set(presidentsDay, "Presidents' Day");
    fullClosures.set(goodFriday, 'Good Friday');
    fullClosures.set(memorialDay, 'Memorial Day');
    fullClosures.set(juneteenth, 'Juneteenth National Independence Day');
    fullClosures.set(independenceDay, 'Independence Day');
    fullClosures.set(laborDay, 'Labor Day');
    fullClosures.set(thanksgiving, 'Thanksgiving Day');
    fullClosures.set(christmas, 'Christmas Day');

    earlyCloses.set(dayAfterThanksgiving, 'Day After Thanksgiving (Early Close)');
    if (getDayOfWeek(christmasEve) >= 1 && getDayOfWeek(christmasEve) <= 5) {
      earlyCloses.set(christmasEve, 'Christmas Eve (Early Close)');
    }
  }

  const table = { fullClosures, earlyCloses };
  holidayTableCache.set(key, table);
  return table;
}

// ── Instrument -> Exchange Session Specification (All 56 Monitored Assets) ────

const FUTURES_SPEC_BY_SYMBOL: Record<string, Omit<InstrumentSessionSpec, 'instrument'>> = {
  // CME Equity Index Futures (16:00 CT Globex daily close)
  ES: {
    assetClass: 'futures',
    exchangeCode: 'CME',
    marketSession: 'CME_EQUITY_CLOSE',
    calendarType: 'CME_GLOBEX',
    timeZone: 'America/Chicago',
    closeHour: 16,
    closeMinute: 0,
    earlyCloseHour: 12,
    earlyCloseMinute: 0,
    settlementBufferMinutes: 10
  },
  NQ: {
    assetClass: 'futures',
    exchangeCode: 'CME',
    marketSession: 'CME_EQUITY_CLOSE',
    calendarType: 'CME_GLOBEX',
    timeZone: 'America/Chicago',
    closeHour: 16,
    closeMinute: 0,
    earlyCloseHour: 12,
    earlyCloseMinute: 0,
    settlementBufferMinutes: 10
  },
  RTY: {
    assetClass: 'futures',
    exchangeCode: 'CME',
    marketSession: 'CME_EQUITY_CLOSE',
    calendarType: 'CME_GLOBEX',
    timeZone: 'America/Chicago',
    closeHour: 16,
    closeMinute: 0,
    earlyCloseHour: 12,
    earlyCloseMinute: 0,
    settlementBufferMinutes: 10
  },
  NKD: {
    assetClass: 'futures',
    exchangeCode: 'CME',
    marketSession: 'CME_EQUITY_CLOSE',
    calendarType: 'CME_GLOBEX',
    timeZone: 'America/Chicago',
    closeHour: 16,
    closeMinute: 0,
    earlyCloseHour: 12,
    earlyCloseMinute: 0,
    settlementBufferMinutes: 10
  },
  // CBOT Equity Index
  YM: {
    assetClass: 'futures',
    exchangeCode: 'CBOT',
    marketSession: 'CBOT_EQUITY_CLOSE',
    calendarType: 'CME_GLOBEX',
    timeZone: 'America/Chicago',
    closeHour: 16,
    closeMinute: 0,
    earlyCloseHour: 12,
    earlyCloseMinute: 0,
    settlementBufferMinutes: 10
  },
  // CBOT Treasury Rates
  ZN: {
    assetClass: 'futures',
    exchangeCode: 'CBOT',
    marketSession: 'CBOT_RATES_CLOSE',
    calendarType: 'CME_GLOBEX',
    timeZone: 'America/Chicago',
    closeHour: 16,
    closeMinute: 0,
    earlyCloseHour: 12,
    earlyCloseMinute: 0,
    settlementBufferMinutes: 10
  },
  ZB: {
    assetClass: 'futures',
    exchangeCode: 'CBOT',
    marketSession: 'CBOT_RATES_CLOSE',
    calendarType: 'CME_GLOBEX',
    timeZone: 'America/Chicago',
    closeHour: 16,
    closeMinute: 0,
    earlyCloseHour: 12,
    earlyCloseMinute: 0,
    settlementBufferMinutes: 10
  },
  // COMEX Metals (17:00 ET Globex close)
  GC: {
    assetClass: 'futures',
    exchangeCode: 'COMEX',
    marketSession: 'COMEX_METALS_CLOSE',
    calendarType: 'COMEX_NYMEX',
    timeZone: 'America/New_York',
    closeHour: 17,
    closeMinute: 0,
    earlyCloseHour: 14,
    earlyCloseMinute: 30,
    settlementBufferMinutes: 10
  },
  SI: {
    assetClass: 'futures',
    exchangeCode: 'COMEX',
    marketSession: 'COMEX_METALS_CLOSE',
    calendarType: 'COMEX_NYMEX',
    timeZone: 'America/New_York',
    closeHour: 17,
    closeMinute: 0,
    earlyCloseHour: 14,
    earlyCloseMinute: 30,
    settlementBufferMinutes: 10
  },
  HG: {
    assetClass: 'futures',
    exchangeCode: 'COMEX',
    marketSession: 'COMEX_METALS_CLOSE',
    calendarType: 'COMEX_NYMEX',
    timeZone: 'America/New_York',
    closeHour: 17,
    closeMinute: 0,
    earlyCloseHour: 14,
    earlyCloseMinute: 30,
    settlementBufferMinutes: 10
  },
  // NYMEX Metals (17:00 ET Globex close)
  PL: {
    assetClass: 'futures',
    exchangeCode: 'NYMEX',
    marketSession: 'NYMEX_METALS_CLOSE',
    calendarType: 'COMEX_NYMEX',
    timeZone: 'America/New_York',
    closeHour: 17,
    closeMinute: 0,
    earlyCloseHour: 14,
    earlyCloseMinute: 30,
    settlementBufferMinutes: 10
  },
  PA: {
    assetClass: 'futures',
    exchangeCode: 'NYMEX',
    marketSession: 'NYMEX_METALS_CLOSE',
    calendarType: 'COMEX_NYMEX',
    timeZone: 'America/New_York',
    closeHour: 17,
    closeMinute: 0,
    earlyCloseHour: 14,
    earlyCloseMinute: 30,
    settlementBufferMinutes: 10
  },
  // NYMEX Energy (17:00 ET Globex close)
  CL: {
    assetClass: 'futures',
    exchangeCode: 'NYMEX',
    marketSession: 'NYMEX_ENERGY_CLOSE',
    calendarType: 'COMEX_NYMEX',
    timeZone: 'America/New_York',
    closeHour: 17,
    closeMinute: 0,
    earlyCloseHour: 14,
    earlyCloseMinute: 30,
    settlementBufferMinutes: 10
  },
  BZ: {
    assetClass: 'futures',
    exchangeCode: 'NYMEX',
    marketSession: 'NYMEX_ENERGY_CLOSE',
    calendarType: 'COMEX_NYMEX',
    timeZone: 'America/New_York',
    closeHour: 17,
    closeMinute: 0,
    earlyCloseHour: 14,
    earlyCloseMinute: 30,
    settlementBufferMinutes: 10
  },
  NG: {
    assetClass: 'futures',
    exchangeCode: 'NYMEX',
    marketSession: 'NYMEX_ENERGY_CLOSE',
    calendarType: 'COMEX_NYMEX',
    timeZone: 'America/New_York',
    closeHour: 17,
    closeMinute: 0,
    earlyCloseHour: 14,
    earlyCloseMinute: 30,
    settlementBufferMinutes: 10
  },
  // CBOT Agriculture / Grains (13:20 CT official daily close + full US exchange holidays)
  ZC: {
    assetClass: 'futures',
    exchangeCode: 'CBOT',
    marketSession: 'CBOT_GRAINS_CLOSE',
    calendarType: 'CBOT_GRAINS',
    timeZone: 'America/Chicago',
    closeHour: 13,
    closeMinute: 20,
    earlyCloseHour: 12,
    earlyCloseMinute: 5,
    settlementBufferMinutes: 10
  },
  ZS: {
    assetClass: 'futures',
    exchangeCode: 'CBOT',
    marketSession: 'CBOT_GRAINS_CLOSE',
    calendarType: 'CBOT_GRAINS',
    timeZone: 'America/Chicago',
    closeHour: 13,
    closeMinute: 20,
    earlyCloseHour: 12,
    earlyCloseMinute: 5,
    settlementBufferMinutes: 10
  },
  ZW: {
    assetClass: 'futures',
    exchangeCode: 'CBOT',
    marketSession: 'CBOT_GRAINS_CLOSE',
    calendarType: 'CBOT_GRAINS',
    timeZone: 'America/Chicago',
    closeHour: 13,
    closeMinute: 20,
    earlyCloseHour: 12,
    earlyCloseMinute: 5,
    settlementBufferMinutes: 10
  }
};

const CRYPTO_BASES = new Set(['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ADA', 'AVAX', 'LINK', 'LTC', 'SUI']);

export function getInstrumentSessionSpec(
  instrument: string,
  assetClassHint?: 'forex' | 'futures' | 'crypto'
): InstrumentSessionSpec {
  const sym = instrument.trim().toUpperCase();

  if (FUTURES_SPEC_BY_SYMBOL[sym]) {
    return { instrument: sym, ...FUTURES_SPEC_BY_SYMBOL[sym] };
  }

  const base = sym.split('/')[0];
  if (assetClassHint === 'crypto' || (sym.includes('/') && CRYPTO_BASES.has(base))) {
    return {
      instrument: sym,
      assetClass: 'crypto',
      exchangeCode: 'CRYPTO_GLOBAL',
      marketSession: 'CRYPTO_UTC_CLOSE',
      calendarType: 'CRYPTO_24_7',
      timeZone: 'UTC',
      closeHour: 24,
      closeMinute: 0,
      settlementBufferMinutes: 5
    };
  }

  if (assetClassHint === 'futures') {
    return {
      instrument: sym,
      assetClass: 'futures',
      exchangeCode: 'CME',
      marketSession: 'CME_EQUITY_CLOSE',
      calendarType: 'CME_GLOBEX',
      timeZone: 'America/Chicago',
      closeHour: 16,
      closeMinute: 0,
      earlyCloseHour: 12,
      earlyCloseMinute: 0,
      settlementBufferMinutes: 10
    };
  }

  // Default: Spot Forex (NY 17:00 ET close)
  return {
    instrument: sym,
    assetClass: 'forex',
    exchangeCode: 'OTC_FX_NY',
    marketSession: 'FX_NY_CLOSE',
    calendarType: 'FX_OTC',
    timeZone: 'America/New_York',
    closeHour: 17,
    closeMinute: 0,
    settlementBufferMinutes: 10
  };
}

// ── Calendar Evaluation & Trading-Day Math ────────────────────────────────────

export function getExchangeDayStatus(spec: InstrumentSessionSpec, dateStr: string): ExchangeDayStatus {
  if (spec.calendarType === 'CRYPTO_24_7') {
    return {
      dateStr,
      isTradingDay: true,
      reason: 'trading_day',
      isEarlyClose: false,
      closeHour: spec.closeHour,
      closeMinute: spec.closeMinute
    };
  }

  const dow = getDayOfWeek(dateStr);
  if (dow === 0 || dow === 6) {
    return {
      dateStr,
      isTradingDay: false,
      reason: 'weekend',
      isEarlyClose: false,
      closeHour: spec.closeHour,
      closeMinute: spec.closeMinute
    };
  }

  const { year } = parseYmd(dateStr);
  const holidays = getHolidayTable(spec.calendarType, year);
  const fullHoliday = holidays.fullClosures.get(dateStr);
  if (fullHoliday) {
    return {
      dateStr,
      isTradingDay: false,
      reason: 'exchange_holiday',
      holidayName: fullHoliday,
      isEarlyClose: false,
      closeHour: spec.closeHour,
      closeMinute: spec.closeMinute
    };
  }

  const earlyHoliday = holidays.earlyCloses.get(dateStr);
  if (earlyHoliday && spec.earlyCloseHour !== undefined && spec.earlyCloseMinute !== undefined) {
    return {
      dateStr,
      isTradingDay: true,
      reason: 'trading_day',
      holidayName: earlyHoliday,
      isEarlyClose: true,
      closeHour: spec.earlyCloseHour,
      closeMinute: spec.earlyCloseMinute
    };
  }

  return {
    dateStr,
    isTradingDay: true,
    reason: 'trading_day',
    isEarlyClose: false,
    closeHour: spec.closeHour,
    closeMinute: spec.closeMinute
  };
}

/**
 * Returns the exact UTC timestamp of the official daily session close for `dateStr`,
 * or `null` if the exchange is closed (weekend or full exchange holiday).
 */
export function getSessionCloseUtc(spec: InstrumentSessionSpec, dateStr: string): Date | null {
  const status = getExchangeDayStatus(spec, dateStr);
  if (!status.isTradingDay) return null;
  return zonedLocalToUtc(dateStr, status.closeHour, status.closeMinute, spec.timeZone);
}

/**
 * Returns true iff `dateStr` is a valid trading day for `spec` AND its official session
 * close (+ settlement buffer) has already elapsed at `now`.
 */
export function isSessionCompleted(
  spec: InstrumentSessionSpec,
  dateStr: string,
  now: Date = new Date()
): boolean {
  const closeUtc = getSessionCloseUtc(spec, dateStr);
  if (!closeUtc) return false;
  const settledMs = closeUtc.getTime() + spec.settlementBufferMinutes * 60_000;
  return now.getTime() >= settledMs;
}

/**
 * Finds the most recent completed trading session date for `spec` as of `now`.
 * Example:
 *  - On Mon 2026-12-07 at 13:00 ET, NY FX has NOT closed yet -> returns Fri 2026-12-04.
 *  - On Mon 2026-12-07 at 17:15 ET, NY FX HAS closed -> returns Mon 2026-12-07.
 *  - On Mon 2026-12-07 at 00:10 UTC, Crypto UTC day 2026-12-06 just closed -> returns 2026-12-06.
 */
export function getMostRecentCompletedTradingDate(
  spec: InstrumentSessionSpec,
  now: Date = new Date()
): { snapshotDate: string; sessionCloseUtc: Date; dayStatus: ExchangeDayStatus } {
  const localToday = getZonedParts(now, spec.timeZone).ymd;

  for (let back = 0; back <= 14; back++) {
    const candidate = shiftCalendarDays(localToday, -back);
    const dayStatus = getExchangeDayStatus(spec, candidate);
    if (!dayStatus.isTradingDay) continue;
    const closeUtc = zonedLocalToUtc(candidate, dayStatus.closeHour, dayStatus.closeMinute, spec.timeZone);
    const settledMs = closeUtc.getTime() + spec.settlementBufferMinutes * 60_000;
    if (now.getTime() >= settledMs) {
      return { snapshotDate: candidate, sessionCloseUtc: closeUtc, dayStatus };
    }
  }

  throw new Error(`Unable to determine most recent completed trading date for ${spec.instrument}`);
}

/**
 * Advances `startDate` by `tradingDays` actual exchange trading sessions (skipping
 * weekends and full exchange holidays according to `spec`).
 * Supports positive or negative `tradingDays`.
 */
export function addTradingDays(spec: InstrumentSessionSpec, startDate: string, tradingDays: number): string {
  if (tradingDays === 0) return startDate;
  const step = tradingDays > 0 ? 1 : -1;
  let remaining = Math.abs(tradingDays);
  let cursor = startDate;
  let guard = 0;

  while (remaining > 0 && guard < 1000) {
    cursor = shiftCalendarDays(cursor, step);
    guard++;
    if (getExchangeDayStatus(spec, cursor).isTradingDay) {
      remaining--;
    }
  }

  return cursor;
}

/**
 * Maps a Yahoo Finance `1d` candle timestamp to its canonical trading date (YYYY-MM-DD).
 * Handles:
 *  - Crypto UTC midnight (`2026-12-06T00:00:00.000Z` -> `2026-12-06`)
 *  - US Futures NY midnight (`2026-12-04T05:00:00.000Z` EST / `04:00:00.000Z` EDT -> `2026-12-04`)
 *  - FX UTC midnight (`2026-12-04T00:00:00.000Z`) and BST 23:00Z (`2026-07-15T23:00:00.000Z` -> `2026-07-16`)
 */
export function extractDailyCandleSessionDate(candleTimestampIso: string, spec: InstrumentSessionSpec): string | null {
  const dt = new Date(candleTimestampIso);
  if (Number.isNaN(dt.getTime())) return null;

  if (spec.assetClass === 'crypto') {
    return dt.toISOString().slice(0, 10);
  }

  // If Yahoo emits a London BST 23:00Z daily open bar for the next trading date, nudge +2h into that date
  if (dt.getUTCHours() >= 22) {
    return new Date(dt.getTime() + 2 * 3600_000).toISOString().slice(0, 10);
  }

  return dt.toISOString().slice(0, 10);
}

export interface CompletedCandleResolution {
  candle: Candle | null;
  candleDate: string | null;
  isCompleted: boolean;
  isStale: boolean;
  stalenessReason?: string;
}

/**
 * Selects ONLY a verified, completed daily candle matching `snapshotDate`.
 * Never returns an unclosed/in-progress candle, and explicitly flags stale candles
 * (e.g. if only an older trading day's candle is present).
 */
export function extractCompletedDailyCandle(
  candles: Candle[],
  spec: InstrumentSessionSpec,
  snapshotDate: string,
  now: Date = new Date()
): CompletedCandleResolution {
  const sessionDone = isSessionCompleted(spec, snapshotDate, now);
  if (!sessionDone) {
    return {
      candle: null,
      candleDate: null,
      isCompleted: false,
      isStale: false,
      stalenessReason: `SESSION_NOT_CLOSED_YET:${snapshotDate}`
    };
  }

  if (!Array.isArray(candles) || candles.length === 0) {
    return {
      candle: null,
      candleDate: null,
      isCompleted: false,
      isStale: true,
      stalenessReason: 'NO_DAILY_CANDLES_AVAILABLE'
    };
  }

  // Search from newest to oldest for an exact completed candle matching snapshotDate
  let latestCompletedPrior: { candle: Candle; date: string } | null = null;
  for (let i = candles.length - 1; i >= 0; i--) {
    const c = candles[i];
    if (!c || !Number.isFinite(c.close) || c.close <= 0 || !c.timestamp) continue;
    const cDate = extractDailyCandleSessionDate(c.timestamp, spec);
    if (!cDate) continue;

    if (cDate === snapshotDate) {
      return {
        candle: c,
        candleDate: cDate,
        isCompleted: true,
        isStale: false
      };
    }

    if (cDate < snapshotDate && !latestCompletedPrior) {
      latestCompletedPrior = { candle: c, date: cDate };
    }
  }

  return {
    candle: null,
    candleDate: latestCompletedPrior?.date ?? null,
    isCompleted: false,
    isStale: true,
    stalenessReason: latestCompletedPrior
      ? `STALE_DAILY_CANDLE:latest=${latestCompletedPrior.date},expected=${snapshotDate}`
      : `MISSING_DAILY_CANDLE:${snapshotDate}`
  };
}

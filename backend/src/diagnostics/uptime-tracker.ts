import { queryDb } from '../db/database';
import { createLogger } from '../telemetry/logger';
import type { SystemHealthOverview } from './health-checker';

const logger = createLogger('UptimeTracker');

export const PUBLISH_RUNS_RETENTION_DAYS = 30;
const RETENTION_MS = PUBLISH_RUNS_RETENTION_DAYS * 86400_000;
const HOURS_PER_HEALTH_CHECK = 0.25; // 15-minute diagnostic interval
const SUMMARY_CACHE_TTL_MS = 60_000;

export interface UptimePeriodMetrics {
  uptimePct: number;
  healthyHours: number;
  warningHours: number;
  criticalHours: number;
  totalChecks: number;
  totalRuns: number;
  failedRuns: number;
  runSuccessRatePct: number;
  cbTrips: number;
}

export interface DailyUptimeHistoryEntry {
  dayUtc: string;
  status: 'healthy' | 'warning' | 'critical' | 'no_data';
  uptimePct: number;
  checksTotal: number;
  failedRuns: number;
  totalRuns: number;
  lastError: string | null;
}

export interface SystemUptimeSummary {
  retentionDays: number;
  trackingSince: string | null;
  totalTrackedDays: number;
  last30d: UptimePeriodMetrics;
  allTime: UptimePeriodMetrics;
  dailyHistory: DailyUptimeHistoryEntry[];
  activeRunsInWindow: number;
}

export interface ArchivedTriggerTotals {
  scheduled: { totalRuns: number; created: number; invalidated: number; preserved: number };
  manual: { totalRuns: number; created: number; invalidated: number; preserved: number };
}

export interface PrunePublishRunsResult {
  archivedCount: number;
  prunedCount: number;
  archivedDays: number;
  cutoffIso: string;
}

interface SystemUptimeDailyRow {
  day_utc: string;
  scheduled_runs: number | string;
  manual_runs: number | string;
  committed_runs: number | string;
  failed_runs: number | string;
  dry_run_runs: number | string;
  setups_created: number | string;
  setups_invalidated: number | string;
  setups_preserved: number | string;
  health_checks_total: number | string;
  health_checks_healthy: number | string;
  health_checks_warning: number | string;
  health_checks_critical: number | string;
  cb_trips: number | string;
  avg_db_latency_ms: number | string;
  avg_feed_latency_ms: number | string;
  last_error_detail: string | null;
  updated_at: string | null;
}

let ensureTablePromise: Promise<void> | null = null;
let cachedSummary: { value: SystemUptimeSummary; expiresAt: number } | null = null;

export function invalidateUptimeCache(): void {
  cachedSummary = null;
}

export async function ensureUptimeTable(): Promise<void> {
  if (process.env.NODE_ENV !== 'test' && ensureTablePromise) {
    return ensureTablePromise;
  }
  const runEnsure = async () => {
    await queryDb(`
      CREATE TABLE IF NOT EXISTS system_uptime_daily (
        day_utc TEXT PRIMARY KEY,
        scheduled_runs INTEGER DEFAULT 0,
        manual_runs INTEGER DEFAULT 0,
        committed_runs INTEGER DEFAULT 0,
        failed_runs INTEGER DEFAULT 0,
        dry_run_runs INTEGER DEFAULT 0,
        setups_created INTEGER DEFAULT 0,
        setups_invalidated INTEGER DEFAULT 0,
        setups_preserved INTEGER DEFAULT 0,
        health_checks_total INTEGER DEFAULT 0,
        health_checks_healthy INTEGER DEFAULT 0,
        health_checks_warning INTEGER DEFAULT 0,
        health_checks_critical INTEGER DEFAULT 0,
        cb_trips INTEGER DEFAULT 0,
        avg_db_latency_ms REAL DEFAULT 0,
        avg_feed_latency_ms REAL DEFAULT 0,
        last_error_detail TEXT,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `);
  };

  if (process.env.NODE_ENV === 'test') {
    await runEnsure();
    return;
  }

  ensureTablePromise = runEnsure().catch((err) => {
    ensureTablePromise = null;
    throw err;
  });
  return ensureTablePromise;
}

function toUtcDayKey(isoOrDate: string | Date): string {
  if (isoOrDate instanceof Date) {
    return isoOrDate.toISOString().slice(0, 10);
  }
  if (typeof isoOrDate === 'string' && isoOrDate.length >= 10) {
    return isoOrDate.slice(0, 10);
  }
  return new Date().toISOString().slice(0, 10);
}

/**
 * Records a single 15-minute diagnostic health check sample into today's
 * `system_uptime_daily` aggregate row (compatible with both SQLite and PostgreSQL).
 */
export async function recordHealthCheckSample(overview: SystemHealthOverview): Promise<void> {
  await ensureUptimeTable();

  const dayUtc = toUtcDayKey(overview.lastCheckedAt || new Date());
  const nowIso = new Date().toISOString();

  const isHealthy = overview.heroStatus === 'healthy' ? 1 : 0;
  const isWarning = overview.heroStatus === 'warning' ? 1 : 0;
  const isCritical = overview.heroStatus === 'critical' ? 1 : 0;

  const dbSub = overview.subsystems?.find((s) => s.id === 'database');
  const feedSub = overview.subsystems?.find((s) => s.id === 'market_feed');
  const dbLatencyMs = Number.isFinite(Number(dbSub?.latencyMs)) ? Number(dbSub!.latencyMs) : 0;
  const feedLatencyMs = Number.isFinite(Number(feedSub?.latencyMs)) ? Number(feedSub!.latencyMs) : 0;

  let errorDetail: string | null = null;
  if (overview.heroStatus === 'critical') {
    const criticalParts = (overview.subsystems || [])
      .filter((s) => s.status === 'critical')
      .map((s) => `${s.name}: ${s.plainEnglishStatus || s.technicalDetails || 'Critical error'}`);
    errorDetail = (criticalParts.length > 0 ? criticalParts.join(' | ') : overview.simpleSummary || 'Critical subsystem failure').slice(0, 500);
  }

  await queryDb(
    `INSERT INTO system_uptime_daily (
       day_utc,
       health_checks_total,
       health_checks_healthy,
       health_checks_warning,
       health_checks_critical,
       avg_db_latency_ms,
       avg_feed_latency_ms,
       last_error_detail,
       updated_at
     ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (day_utc) DO UPDATE SET
       avg_db_latency_ms = (
         (COALESCE(system_uptime_daily.avg_db_latency_ms, 0) * COALESCE(system_uptime_daily.health_checks_total, 0)) + excluded.avg_db_latency_ms
       ) * 1.0 / (COALESCE(system_uptime_daily.health_checks_total, 0) + 1),
       avg_feed_latency_ms = (
         (COALESCE(system_uptime_daily.avg_feed_latency_ms, 0) * COALESCE(system_uptime_daily.health_checks_total, 0)) + excluded.avg_feed_latency_ms
       ) * 1.0 / (COALESCE(system_uptime_daily.health_checks_total, 0) + 1),
       health_checks_total = COALESCE(system_uptime_daily.health_checks_total, 0) + 1,
       health_checks_healthy = COALESCE(system_uptime_daily.health_checks_healthy, 0) + excluded.health_checks_healthy,
       health_checks_warning = COALESCE(system_uptime_daily.health_checks_warning, 0) + excluded.health_checks_warning,
       health_checks_critical = COALESCE(system_uptime_daily.health_checks_critical, 0) + excluded.health_checks_critical,
       last_error_detail = COALESCE(excluded.last_error_detail, system_uptime_daily.last_error_detail),
       updated_at = excluded.updated_at`,
    [dayUtc, isHealthy, isWarning, isCritical, dbLatencyMs, feedLatencyMs, errorDetail, nowIso]
  );

  invalidateUptimeCache();
}

/**
 * Increments today's `cb_trips` counter in `system_uptime_daily` when the PublishGate
 * circuit breaker trips.
 */
export async function recordCircuitBreakerTrip(errorDetail?: string): Promise<void> {
  await ensureUptimeTable();

  const dayUtc = toUtcDayKey(new Date());
  const nowIso = new Date().toISOString();
  const detail = errorDetail
    ? `Circuit Breaker tripped: ${String(errorDetail).slice(0, 450)}`
    : 'Circuit Breaker tripped after consecutive publish run failures';

  await queryDb(
    `INSERT INTO system_uptime_daily (
       day_utc,
       cb_trips,
       last_error_detail,
       updated_at
     ) VALUES (?, 1, ?, ?)
     ON CONFLICT (day_utc) DO UPDATE SET
       cb_trips = COALESCE(system_uptime_daily.cb_trips, 0) + 1,
       last_error_detail = COALESCE(excluded.last_error_detail, system_uptime_daily.last_error_detail),
       updated_at = excluded.updated_at`,
    [dayUtc, detail, nowIso]
  );

  invalidateUptimeCache();
}

/**
 * Archives all `publish_runs` older than 30 days into `system_uptime_daily` (preserving
 * lifetime run & setup totals) and deletes the pruned rows from `publish_runs`.
 */
export async function prunePublishRunsOlderThan30Days(): Promise<PrunePublishRunsResult> {
  await ensureUptimeTable();

  const cutoffIso = new Date(Date.now() - RETENTION_MS).toISOString();
  const oldRuns = await queryDb<{
    id: string;
    trigger_type: string | null;
    run_state: string | null;
    setups_created: number | string | null;
    setups_invalidated: number | string | null;
    setups_preserved: number | string | null;
    error_detail: string | null;
    created_at: string;
  }>(
    `SELECT id, trigger_type, run_state, setups_created, setups_invalidated, setups_preserved, error_detail, created_at
     FROM publish_runs
     WHERE created_at < ?
     ORDER BY created_at ASC`,
    [cutoffIso]
  );

  if (!oldRuns || oldRuns.length === 0) {
    return { archivedCount: 0, prunedCount: 0, archivedDays: 0, cutoffIso };
  }

  interface DayArchiveBucket {
    scheduled_runs: number;
    manual_runs: number;
    committed_runs: number;
    failed_runs: number;
    dry_run_runs: number;
    setups_created: number;
    setups_invalidated: number;
    setups_preserved: number;
    last_error_detail: string | null;
  }

  const buckets = new Map<string, DayArchiveBucket>();

  for (const run of oldRuns) {
    const dayUtc = toUtcDayKey(run.created_at);
    let bucket = buckets.get(dayUtc);
    if (!bucket) {
      bucket = {
        scheduled_runs: 0,
        manual_runs: 0,
        committed_runs: 0,
        failed_runs: 0,
        dry_run_runs: 0,
        setups_created: 0,
        setups_invalidated: 0,
        setups_preserved: 0,
        last_error_detail: null
      };
      buckets.set(dayUtc, bucket);
    }

    if (run.trigger_type === 'manual') {
      bucket.manual_runs += 1;
    } else {
      bucket.scheduled_runs += 1;
    }

    if (run.run_state === 'committed') {
      bucket.committed_runs += 1;
    } else if (run.run_state === 'failed') {
      bucket.failed_runs += 1;
    } else if (run.run_state === 'dry_run') {
      bucket.dry_run_runs += 1;
    }

    bucket.setups_created += Number(run.setups_created || 0);
    bucket.setups_invalidated += Number(run.setups_invalidated || 0);
    bucket.setups_preserved += Number(run.setups_preserved || 0);

    if (run.error_detail && String(run.error_detail).trim().length > 0) {
      bucket.last_error_detail = String(run.error_detail).trim().slice(0, 500);
    }
  }

  const nowIso = new Date().toISOString();

  for (const [dayUtc, b] of buckets.entries()) {
    await queryDb(
      `INSERT INTO system_uptime_daily (
         day_utc,
         scheduled_runs,
         manual_runs,
         committed_runs,
         failed_runs,
         dry_run_runs,
         setups_created,
         setups_invalidated,
         setups_preserved,
         last_error_detail,
         updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (day_utc) DO UPDATE SET
         scheduled_runs = COALESCE(system_uptime_daily.scheduled_runs, 0) + excluded.scheduled_runs,
         manual_runs = COALESCE(system_uptime_daily.manual_runs, 0) + excluded.manual_runs,
         committed_runs = COALESCE(system_uptime_daily.committed_runs, 0) + excluded.committed_runs,
         failed_runs = COALESCE(system_uptime_daily.failed_runs, 0) + excluded.failed_runs,
         dry_run_runs = COALESCE(system_uptime_daily.dry_run_runs, 0) + excluded.dry_run_runs,
         setups_created = COALESCE(system_uptime_daily.setups_created, 0) + excluded.setups_created,
         setups_invalidated = COALESCE(system_uptime_daily.setups_invalidated, 0) + excluded.setups_invalidated,
         setups_preserved = COALESCE(system_uptime_daily.setups_preserved, 0) + excluded.setups_preserved,
         last_error_detail = COALESCE(excluded.last_error_detail, system_uptime_daily.last_error_detail),
         updated_at = excluded.updated_at`,
      [
        dayUtc,
        b.scheduled_runs,
        b.manual_runs,
        b.committed_runs,
        b.failed_runs,
        b.dry_run_runs,
        b.setups_created,
        b.setups_invalidated,
        b.setups_preserved,
        b.last_error_detail,
        nowIso
      ]
    );
  }

  await queryDb(`DELETE FROM publish_runs WHERE created_at < ?`, [cutoffIso]);

  invalidateUptimeCache();

  const archivedCount = oldRuns.length;
  const prunedCount = oldRuns.length;
  const archivedDays = buckets.size;

  logger.info(
    { archivedCount, prunedCount, archivedDays, cutoffIso },
    `Archived and pruned ${prunedCount} publish_runs older than ${PUBLISH_RUNS_RETENTION_DAYS} days`
  );
  console.log(
    `🧹 UptimeTracker: Archived & pruned ${prunedCount} publish_runs older than ${PUBLISH_RUNS_RETENTION_DAYS} days across ${archivedDays} UTC day(s) into system_uptime_daily.`
  );

  return { archivedCount, prunedCount, archivedDays, cutoffIso };
}

function buildPeriodMetrics(acc: {
  healthyChecks: number;
  warningChecks: number;
  criticalChecks: number;
  totalChecks: number;
  totalRuns: number;
  failedRuns: number;
  cbTrips: number;
}): UptimePeriodMetrics {
  const effectiveTotalChecks = acc.totalChecks > 0
    ? acc.totalChecks
    : (acc.healthyChecks + acc.warningChecks + acc.criticalChecks);

  const uptimePct = effectiveTotalChecks > 0
    ? Number((((effectiveTotalChecks - acc.criticalChecks) / effectiveTotalChecks) * 100).toFixed(2))
    : (acc.totalRuns > 0
      ? Number((((acc.totalRuns - acc.failedRuns) / acc.totalRuns) * 100).toFixed(2))
      : 100);

  const runSuccessRatePct = acc.totalRuns > 0
    ? Number((((acc.totalRuns - acc.failedRuns) / acc.totalRuns) * 100).toFixed(2))
    : 100;

  return {
    uptimePct,
    healthyHours: Number((acc.healthyChecks * HOURS_PER_HEALTH_CHECK).toFixed(2)),
    warningHours: Number((acc.warningChecks * HOURS_PER_HEALTH_CHECK).toFixed(2)),
    criticalHours: Number((acc.criticalChecks * HOURS_PER_HEALTH_CHECK).toFixed(2)),
    totalChecks: effectiveTotalChecks,
    totalRuns: acc.totalRuns,
    failedRuns: acc.failedRuns,
    runSuccessRatePct,
    cbTrips: acc.cbTrips
  };
}

/**
 * Computes long-term system reliability metrics combining `system_uptime_daily`
 * and active `publish_runs`, cached for 60 seconds in production.
 */
export async function getSystemUptimeSummary(): Promise<SystemUptimeSummary> {
  if (
    process.env.NODE_ENV !== 'test' &&
    cachedSummary &&
    cachedSummary.expiresAt > Date.now()
  ) {
    return cachedSummary.value;
  }

  await ensureUptimeTable();

  const now = new Date();
  const cutoff30dIso = new Date(now.getTime() - RETENTION_MS).toISOString();

  // Build ordered list of the last 30 UTC calendar days (oldest -> today)
  const last30DayKeys: string[] = [];
  const todayUtcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  for (let offset = PUBLISH_RUNS_RETENTION_DAYS - 1; offset >= 0; offset--) {
    const d = new Date(todayUtcMidnight - offset * 86400_000);
    last30DayKeys.push(d.toISOString().slice(0, 10));
  }
  const last30DaySet = new Set(last30DayKeys);

  const [dailyRows, activeRunDailyRows, activeWindowCountRows] = await Promise.all([
    queryDb<SystemUptimeDailyRow>(`SELECT * FROM system_uptime_daily ORDER BY day_utc ASC`),
    queryDb<{
      day_utc: string;
      total_runs: number | string;
      failed_runs: number | string;
      last_error: string | null;
    }>(
      `SELECT
         SUBSTR(created_at, 1, 10) AS day_utc,
         COUNT(*) AS total_runs,
         SUM(CASE WHEN run_state = 'failed' THEN 1 ELSE 0 END) AS failed_runs,
         MAX(CASE WHEN error_detail IS NOT NULL AND error_detail != '' THEN error_detail ELSE NULL END) AS last_error
       FROM publish_runs
       GROUP BY SUBSTR(created_at, 1, 10)`
    ),
    queryDb<{ cnt: number | string }>(
      `SELECT COUNT(*) AS cnt FROM publish_runs WHERE created_at >= ?`,
      [cutoff30dIso]
    )
  ]);

  const dailyMap = new Map<string, SystemUptimeDailyRow>();
  for (const row of dailyRows || []) {
    if (row.day_utc) dailyMap.set(row.day_utc, row);
  }

  const activeRunsByDay = new Map<string, { totalRuns: number; failedRuns: number; lastError: string | null }>();
  for (const row of activeRunDailyRows || []) {
    if (row.day_utc) {
      activeRunsByDay.set(row.day_utc, {
        totalRuns: Number(row.total_runs || 0),
        failedRuns: Number(row.failed_runs || 0),
        lastError: row.last_error || null
      });
    }
  }

  const allTrackedDaysSet = new Set<string>();
  for (const k of dailyMap.keys()) allTrackedDaysSet.add(k);
  for (const k of activeRunsByDay.keys()) allTrackedDaysSet.add(k);

  const allTrackedDaysSorted = Array.from(allTrackedDaysSet).sort();
  const trackingSince = allTrackedDaysSorted.length > 0 ? allTrackedDaysSorted[0] : null;
  const totalTrackedDays = allTrackedDaysSorted.length;

  const allTimeAcc = {
    healthyChecks: 0,
    warningChecks: 0,
    criticalChecks: 0,
    totalChecks: 0,
    totalRuns: 0,
    failedRuns: 0,
    cbTrips: 0
  };

  const last30dAcc = {
    healthyChecks: 0,
    warningChecks: 0,
    criticalChecks: 0,
    totalChecks: 0,
    totalRuns: 0,
    failedRuns: 0,
    cbTrips: 0
  };

  for (const dayUtc of allTrackedDaysSorted) {
    const daily = dailyMap.get(dayUtc);
    const active = activeRunsByDay.get(dayUtc);

    const healthyChecks = Number(daily?.health_checks_healthy || 0);
    const warningChecks = Number(daily?.health_checks_warning || 0);
    const criticalChecks = Number(daily?.health_checks_critical || 0);
    const totalChecks = Number(daily?.health_checks_total || 0);
    const archivedRuns = Number(daily?.scheduled_runs || 0) + Number(daily?.manual_runs || 0);
    const archivedFailed = Number(daily?.failed_runs || 0);
    const cbTrips = Number(daily?.cb_trips || 0);

    const dayTotalRuns = archivedRuns + (active?.totalRuns || 0);
    const dayFailedRuns = archivedFailed + (active?.failedRuns || 0);

    allTimeAcc.healthyChecks += healthyChecks;
    allTimeAcc.warningChecks += warningChecks;
    allTimeAcc.criticalChecks += criticalChecks;
    allTimeAcc.totalChecks += totalChecks;
    allTimeAcc.totalRuns += dayTotalRuns;
    allTimeAcc.failedRuns += dayFailedRuns;
    allTimeAcc.cbTrips += cbTrips;

    if (last30DaySet.has(dayUtc)) {
      last30dAcc.healthyChecks += healthyChecks;
      last30dAcc.warningChecks += warningChecks;
      last30dAcc.criticalChecks += criticalChecks;
      last30dAcc.totalChecks += totalChecks;
      last30dAcc.totalRuns += dayTotalRuns;
      last30dAcc.failedRuns += dayFailedRuns;
      last30dAcc.cbTrips += cbTrips;
    }
  }

  const dailyHistory: DailyUptimeHistoryEntry[] = last30DayKeys.map((dayUtc) => {
    const daily = dailyMap.get(dayUtc);
    const active = activeRunsByDay.get(dayUtc);

    const healthyChecks = Number(daily?.health_checks_healthy || 0);
    const warningChecks = Number(daily?.health_checks_warning || 0);
    const criticalChecks = Number(daily?.health_checks_critical || 0);
    const checksTotal = Number(daily?.health_checks_total || 0);
    const cbTrips = Number(daily?.cb_trips || 0);

    const totalRuns = Number(daily?.scheduled_runs || 0) + Number(daily?.manual_runs || 0) + (active?.totalRuns || 0);
    const failedRuns = Number(daily?.failed_runs || 0) + (active?.failedRuns || 0);
    const lastError = daily?.last_error_detail || active?.lastError || null;

    let status: 'healthy' | 'warning' | 'critical' | 'no_data' = 'no_data';
    if (checksTotal === 0 && totalRuns === 0 && cbTrips === 0) {
      status = 'no_data';
    } else if (criticalChecks > 0 || cbTrips > 0 || (totalRuns > 0 && failedRuns >= totalRuns)) {
      status = 'critical';
    } else if (warningChecks > 0 || failedRuns > 0) {
      status = 'warning';
    } else if (healthyChecks > 0 || totalRuns > 0) {
      status = 'healthy';
    }

    const uptimePct = checksTotal > 0
      ? Number((((checksTotal - criticalChecks) / checksTotal) * 100).toFixed(2))
      : (totalRuns > 0
        ? Number((((totalRuns - failedRuns) / totalRuns) * 100).toFixed(2))
        : 100);

    return {
      dayUtc,
      status,
      uptimePct,
      checksTotal,
      failedRuns,
      totalRuns,
      lastError
    };
  });

  const activeRunsInWindow = Number(activeWindowCountRows?.[0]?.cnt || 0);

  const summary: SystemUptimeSummary = {
    retentionDays: PUBLISH_RUNS_RETENTION_DAYS,
    trackingSince,
    totalTrackedDays,
    last30d: buildPeriodMetrics(last30dAcc),
    allTime: buildPeriodMetrics(allTimeAcc),
    dailyHistory,
    activeRunsInWindow
  };

  if (process.env.NODE_ENV !== 'test') {
    cachedSummary = {
      value: summary,
      expiresAt: Date.now() + SUMMARY_CACHE_TTL_MS
    };
  }

  return summary;
}

/**
 * Returns historical archived run & setup totals summed from `system_uptime_daily`
 * so analytics endpoints can combine archived history with active 30-day `publish_runs`
 * without full-table scanning years of raw rows.
 */
export async function getHistoricalArchivedTriggerTotals(): Promise<ArchivedTriggerTotals> {
  await ensureUptimeTable();

  const rows = await queryDb<{
    scheduled_runs: number | string;
    manual_runs: number | string;
    setups_created: number | string;
    setups_invalidated: number | string;
    setups_preserved: number | string;
  }>(
    `SELECT scheduled_runs, manual_runs, setups_created, setups_invalidated, setups_preserved
     FROM system_uptime_daily
     WHERE COALESCE(scheduled_runs, 0) > 0 OR COALESCE(manual_runs, 0) > 0`
  );

  const totals: ArchivedTriggerTotals = {
    scheduled: { totalRuns: 0, created: 0, invalidated: 0, preserved: 0 },
    manual: { totalRuns: 0, created: 0, invalidated: 0, preserved: 0 }
  };

  for (const row of rows || []) {
    const schedRuns = Number(row.scheduled_runs || 0);
    const manRuns = Number(row.manual_runs || 0);
    const totalDayRuns = schedRuns + manRuns;
    const created = Number(row.setups_created || 0);
    const invalidated = Number(row.setups_invalidated || 0);
    const preserved = Number(row.setups_preserved || 0);

    totals.scheduled.totalRuns += schedRuns;
    totals.manual.totalRuns += manRuns;

    if (totalDayRuns <= 0) continue;

    if (manRuns === 0) {
      totals.scheduled.created += created;
      totals.scheduled.invalidated += invalidated;
      totals.scheduled.preserved += preserved;
    } else if (schedRuns === 0) {
      totals.manual.created += created;
      totals.manual.invalidated += invalidated;
      totals.manual.preserved += preserved;
    } else {
      const schedShare = schedRuns / totalDayRuns;
      const schedCreated = Math.round(created * schedShare);
      const schedInvalidated = Math.round(invalidated * schedShare);
      const schedPreserved = Math.round(preserved * schedShare);

      totals.scheduled.created += schedCreated;
      totals.scheduled.invalidated += schedInvalidated;
      totals.scheduled.preserved += schedPreserved;

      totals.manual.created += created - schedCreated;
      totals.manual.invalidated += invalidated - schedInvalidated;
      totals.manual.preserved += preserved - schedPreserved;
    }
  }

  return totals;
}

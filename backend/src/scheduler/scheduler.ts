import cron = require('node-cron');
import { mapTimestampToKillzone, isTradingSessionActive, KillzoneInfo } from './killzone-mapper';
import { Killzone } from '../discovery/types';
import { autoGenerateSessionPerformanceReports } from '../analytics/report-generator';
import { signalAuditService } from '../analytics/signal-audit-service';
import { earlyScanService } from './early-scan-service';
import { prunePublishRunsOlderThan30Days } from '../diagnostics/uptime-tracker';

let scheduledTasks: cron.ScheduledTask[] = [];
let startupPruneTimer: NodeJS.Timeout | null = null;

export function startScheduler(
    onKillzoneBoundary: (kz: KillzoneInfo) => Promise<void>,
    onKillzoneMidpoint?: (kz: KillzoneInfo) => Promise<void>,
    onEarlyForexScan?: (kz: KillzoneInfo) => Promise<void>,
    onForexSessionScan?: (kz: KillzoneInfo) => Promise<void>,
    onContinuousActiveScan?: (kz: KillzoneInfo) => Promise<void>
): void {
    // 1. Killzone Start Boundaries - Futures Bell (02:00, 08:00, 14:00, 20:00 ET)
    const boundaries: Array<{ cron: string; expected: Killzone }> = [
        { cron: '0 2 * * *', expected: 'london' },
        { cron: '0 8 * * *', expected: 'ny_am' },
        { cron: '0 14 * * *', expected: 'ny_pm' },
        { cron: '0 20 * * *', expected: 'asia' }
    ];

    boundaries.forEach(b => {
        const task = cron.schedule(b.cron, async () => {
            const now = new Date();
            if (!isTradingSessionActive('both', now)) {
                console.log(`⏸️ Skipping Killzone START boundary cron for ${b.expected}: Market is closed or in weekend pre-Asia window (${now.toISOString()})`);
                return;
            }
            const kzInfo = mapTimestampToKillzone(now);
            console.log(`⏱️ Killzone START boundary cron triggered for ${b.expected} at ${now.toISOString()}`);
            
            if (kzInfo && kzInfo.killzone === b.expected) {
                try {
                    await onKillzoneBoundary(kzInfo);
                    await autoGenerateSessionPerformanceReports(b.expected);
                } catch (error) {
                    console.error(`Error in onKillzoneBoundary handler for ${b.expected}:`, error);
                }
            }
        }, {
            timezone: 'America/New_York'
        });
        
        scheduledTasks.push(task);
    });

    // 1b. Forex Post-Open Session Boundaries (5 mins after open: 02:05, 08:05, 14:05, 20:05 ET)
    // Allows the opening 5-minute candle to close and establish initial displacement & order-flow
    const forexSessionBoundaries: Array<{ cron: string; expected: Killzone; label: string }> = [
        { cron: '5 2 * * *', expected: 'london', label: '02:05 ET (London +5m)' },
        { cron: '5 8 * * *', expected: 'ny_am',  label: '08:05 ET (NY AM +5m)' },
        { cron: '5 14 * * *', expected: 'ny_pm', label: '14:05 ET (NY PM +5m)' },
        { cron: '5 20 * * *', expected: 'asia',  label: '20:05 ET (Asia +5m)' }
    ];

    forexSessionBoundaries.forEach(b => {
        const task = cron.schedule(b.cron, async () => {
            const now = new Date();
            if (!isTradingSessionActive('forex', now)) {
                return;
            }
            const kzInfo = mapTimestampToKillzone(now);
            console.log(`⏱️ Forex Session (+5m post-open) boundary cron triggered for ${b.expected} (${b.label}) at ${now.toISOString()}`);
            
            if (onForexSessionScan && kzInfo && kzInfo.killzone === b.expected) {
                try {
                    await onForexSessionScan(kzInfo);
                } catch (error) {
                    console.error(`Error in onForexSessionScan handler for ${b.expected}:`, error);
                }
            }
        }, {
            timezone: 'America/New_York'
        });
        
        scheduledTasks.push(task);
    });

    // 1c. Continuous 15-Minute Scan for Active Pending Assets
    // Runs at :01, :16, :31, :46 ET (1 minute after each 15-minute candle closes)
    // ONLY scans assets that currently have an active pending signal ('awaiting_entry')
    const continuousActiveScanTask = cron.schedule('1,16,31,46 * * * *', async () => {
        const now = new Date();
        if (!isTradingSessionActive('both', now)) {
            return;
        }
        const kzInfo = mapTimestampToKillzone(now);
        if (onContinuousActiveScan && kzInfo) {
            try {
                await onContinuousActiveScan(kzInfo);
            } catch (error) {
                console.error('Error in onContinuousActiveScan handler:', error);
            }
        }
    }, {
        timezone: 'America/New_York'
    });

    scheduledTasks.push(continuousActiveScanTask);

    // 2. Killzone Midpoint Booster Boundaries (03:30 ET London, 09:30 ET NY AM, 14:30 ET NY PM, 21:30 ET Asia)
    const midpoints: Array<{ cron: string; expected: Killzone; label: string }> = [
        { cron: '30 3 * * *', expected: 'london', label: '03:30 ET (London Midpoint)' },
        { cron: '30 9 * * *', expected: 'ny_am', label: '09:30 ET (NY AM Midpoint)' },
        { cron: '30 14 * * *', expected: 'ny_pm', label: '14:30 ET (NY PM Midpoint)' },
        { cron: '30 21 * * *', expected: 'asia', label: '21:30 ET (Asia Midpoint)' }
    ];

    midpoints.forEach(m => {
        const task = cron.schedule(m.cron, async () => {
            const now = new Date();
            if (!isTradingSessionActive('both', now)) {
                return;
            }
            const kzInfo = mapTimestampToKillzone(now);
            console.log(`⏳ Killzone MIDPOINT boundary cron triggered for ${m.expected} (${m.label}) at ${now.toISOString()}`);
            
            if (onKillzoneMidpoint && kzInfo && kzInfo.killzone === m.expected) {
                try {
                    await onKillzoneMidpoint(kzInfo);
                } catch (error) {
                    console.error(`Error in onKillzoneMidpoint handler for ${m.expected}:`, error);
                }
            }
        }, {
            timezone: 'America/New_York'
        });
        
        scheduledTasks.push(task);
    });

    // 3. 30 Minutes Prior to Every Session Scan: Signal-by-Signal Processing Audit Report
    // London: 01:30 ET (scan at 02:00)
    // NY AM:  07:30 ET (scan at 08:00)
    // NY PM:  13:30 ET (scan at 14:00)
    // Asia:   19:30 ET (scan at 20:00)
    const preScanAudits: Array<{ cron: string; targetSession: string; label: string }> = [
        { cron: '30 1 * * *', targetSession: 'london', label: '01:30 ET (30m Pre-London Scan)' },
        { cron: '30 7 * * *', targetSession: 'ny_am',  label: '07:30 ET (30m Pre-NY AM Scan)' },
        { cron: '30 13 * * *', targetSession: 'ny_pm', label: '13:30 ET (30m Pre-NY PM Scan)' },
        { cron: '30 19 * * *', targetSession: 'asia',  label: '19:30 ET (30m Pre-Asia Scan)' }
    ];

    preScanAudits.forEach(audit => {
        const task = cron.schedule(audit.cron, async () => {
            const now = new Date();
            // Skip Saturday audits and Sunday pre-London/NY audits; allow Sunday 19:30 ET pre-Asia audit
            const isPreAsiaSun = audit.targetSession === 'asia' && isTradingSessionActive('both', new Date(now.getTime() + 45 * 60 * 1000));
            if (!isTradingSessionActive('both', now) && !isPreAsiaSun) {
                return;
            }
            console.log(`📋 30-Minute Pre-Scan Signal Audit triggered for ${audit.targetSession.toUpperCase()} (${audit.label}) at ${now.toISOString()}`);
            try {
                await signalAuditService.runScheduledPreScanAudit(audit.targetSession);
            } catch (error) {
                console.error(`Error in 30-minute pre-scan audit for ${audit.targetSession}:`, error);
            }
        }, {
            timezone: 'America/New_York'
        });

        scheduledTasks.push(task);
    });

    // 4. Early Scan Telegram Warning Notice Check (07:00 ET Mon-Fri)
    const earlyNoticeTask = cron.schedule('0 7 * * 1-5', async () => {
        try {
            await earlyScanService.checkAndSendNotice();
        } catch (error) {
            console.error('Error in early scan notice check at 07:00 ET:', error);
        }
    }, {
        timezone: 'America/New_York'
    });
    scheduledTasks.push(earlyNoticeTask);

    // 5. High-Impact News: Dynamic News Forex Scan (Pre-news 30m prior OR Post-news 30m after for CPI/NFP/FOMC)
    // Checks every minute Mon-Fri between 07:00 and 17:00 ET for scheduled dynamic news scans
    const earlyForexScanTask = cron.schedule('* 7-17 * * 1-5', async () => {
        const now = new Date();
        try {
            if (earlyScanService.isEarlyScanDue(now)) {
                const status = earlyScanService.getStatus(now);
                console.log(`⚡ High-Impact News: Executing ${status.isPostNewsScan ? 'Post-News' : 'Early'} Forex Scan at ${status.earlyScanTimeET} (${now.toISOString()})`);
                const isPm = status.scanHour >= 12;
                const kzInfo: KillzoneInfo = {
                    killzone: isPm ? 'ny_pm' : 'ny_am',
                    name: isPm ? 'NY_PM' : 'NY_AM',
                    boundaryET: `${String(status.scanHour).padStart(2, '0')}:${String(status.scanMinute).padStart(2, '0')}`,
                    boundaryUTC: now.toISOString()
                };
                if (onEarlyForexScan) {
                    await onEarlyForexScan(kzInfo);
                }
                earlyScanService.markCompleted(now);
            }
        } catch (error) {
            console.error('Error executing dynamic news Forex scan:', error);
        }
    }, {
        timezone: 'America/New_York'
    });
    scheduledTasks.push(earlyForexScanTask);

    // 6. Daily 30-day publish_runs archival & retention pruning (04:15 UTC)
    const publishRunsPruneTask = cron.schedule('15 4 * * *', async () => {
        try {
            await prunePublishRunsOlderThan30Days();
        } catch (error) {
            console.error('Error in daily publish_runs 30-day prune job:', error);
        }
    }, {
        timezone: 'UTC'
    });
    scheduledTasks.push(publishRunsPruneTask);

    // One-time startup archive & prune after 60s delay so server boot stays instant
    if (startupPruneTimer) clearTimeout(startupPruneTimer);
    startupPruneTimer = setTimeout(async () => {
        startupPruneTimer = null;
        try {
            await prunePublishRunsOlderThan30Days();
        } catch (err) {
            console.error('Error in startup publish_runs 30-day prune:', err);
        }
    }, 60_000);
    startupPruneTimer.unref?.();

    // Initial startup check for warning notice if within 07:00-07:30 ET window
    setTimeout(async () => {
        try {
            await earlyScanService.checkAndSendNotice();
        } catch (err) {
            // Ignore startup check errors
        }
    }, 5000);
    
    console.log(`Scheduler started with ${scheduledTasks.length} America/New_York boundary, midpoint, pre-scan, early-scan & retention jobs registered.`);
}

export function stopScheduler(): void {
    scheduledTasks.forEach(task => task.stop());
    scheduledTasks = [];
    if (startupPruneTimer) {
        clearTimeout(startupPruneTimer);
        startupPruneTimer = null;
    }
    console.log('Scheduler stopped.');
}

export async function triggerManualRun(killzone: Killzone): Promise<void> {
    console.log(`Manual run triggered for killzone: ${killzone}`);
}

import 'dotenv/config';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import compression from 'compression';
import path from 'path';
import fs from 'fs';
import { v4 as uuidv4 } from 'uuid';
import { initializeDatabase } from './db/database';
import { saveSignalsSnapshot } from './db/signal-snapshot-restore';
import * as queries from './db/queries';
import { startScheduler, stopScheduler } from './scheduler/scheduler';
import { getCurrentKillzone, getNextKillzoneBoundary, isTradingSessionActive } from './scheduler/killzone-mapper';
import { discoverUnifiedSetups } from './discovery/unified-discovery';
import { executePublishRun } from './publish-gate/publish-gate';
import { lifecycleSync } from './lifecycle/lifecycle-sync';
import { outcomeDetector } from './outcomes/outcome-detector';
import { startAutomatedHealthDiagnostics } from './diagnostics/health-checker';
import { createLogger } from './telemetry/logger';
import { startIBPriceStreaming } from './discovery/ib-provider';
import { startCtraderProvider } from './discovery/ctrader-provider';
import { warmChartCandles } from './discovery/yahoo-provider';

import { processKillzoneMidpointScan } from './scheduler/midpoint-scanner';
import setupRoutes from './api/setup-routes';
import adminRoutes from './api/admin-routes';
import superAdminRoutes from './api/super-admin-routes';
import brokerFeedRoutes from './api/broker-feed-routes';
import { brokerFeedDispatcher } from './broker-feed/broker-feed-dispatcher';
import hawkeyeRoutes from './api/hawkeye-routes';
import runRoutes from './api/run-routes';
import eventsRouter from './api/events';
import newsRoutes from './api/news-routes';
import supportRoutes from './api/support-routes';
import userManagementRoutes from './api/user-management-routes';
import edgeFinderRoutes from './api/edge-finder-routes';
import mtfSignalsRoutes from './api/mtf-signals-routes';
import coachPicksRoutes from './api/coach-picks-routes';
import webhookRoutes from './api/webhook-routes';
import partnerMcpRoutes from './api/partner-mcp-routes';
import partnerMcpAdminRoutes from './api/partner-mcp-admin-routes';
import { initializePartnerMcpTables } from './db/partner-mcp-store';
import { enforceMemberAccess } from './auth/session-auth';
import { startMtfLifecycleLoop, stopMtfLifecycleLoop } from './discovery/mtf-style-tracker';
import { startMtfDiscoveryWarmup, stopMtfDiscoveryWarmup } from './discovery/mtf-style-signals';
import { startEdgeFinderBackgroundRefresh, stopEdgeFinderBackgroundRefresh } from './edge-finder/edge-finder-service';
import { flushResearchWriteQueue, startResearchEngineScheduler, stopResearchEngineScheduler } from './edge-finder/research-engine';
import { startSubscriptionScheduler } from './scheduler/subscription-cron';
import { telegramBotService } from './notifications/telegram-bot';
import { earlyScanService } from './scheduler/early-scan-service';
import { startEliteFractalContinuousScanner, stopEliteFractalContinuousScanner } from './scheduler/elite-fractal-scanner';

const logger = createLogger('server');
const app = express();
const PORT = process.env.PORT || 4001;

// Middleware
app.use(cors());
app.use(compression({
    level: 4,
    threshold: 1024,
    filter: (req: Request, res: Response) => {
        if (req.path === '/api/events' || req.headers['x-no-compression']) {
            return false;
        }
        return compression.filter(req, res);
    }
}));
app.use(express.json({
    verify: (req: any, _res: Response, buf: Buffer) => {
        if (req.originalUrl && req.originalUrl.startsWith('/api/webhooks/stripe')) {
            req.rawBody = Buffer.from(buf);
        }
    }
}));
app.use((req: any, _res: Response, next: NextFunction) => {
    req.id = uuidv4();
    next();
});

// Routes
app.use('/api/webhooks', webhookRoutes);
app.use('/api/partner-mcp', partnerMcpRoutes);
app.use('/api', enforceMemberAccess);
app.use('/api', setupRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/super-admin/partner-mcp', partnerMcpAdminRoutes);
app.use('/api/super-admin', superAdminRoutes);
app.use('/api/super-admin/broker-feed', brokerFeedRoutes);
app.use('/api/admin/system', userManagementRoutes);
app.use('/api/admin', runRoutes);
app.use('/api/hawkeye', hawkeyeRoutes);
app.use('/api/news', newsRoutes);
app.use('/api', eventsRouter);
app.use('/api/support', supportRoutes);
app.use('/api/edge-finder', edgeFinderRoutes);
app.use('/api/mtf-signals', mtfSignalsRoutes);
app.use('/api/coach-picks', coachPicksRoutes);

// Health check with DB status check for UptimeRobot keep-alive
app.get('/api/health', async (_req: Request, res: Response) => {
    try {
        const activeSetups = await queries.getAllActiveSetups();
        res.json({
            status: 'ok',
            database: 'connected',
            activeSetupsCount: activeSetups.length,
            timestamp: new Date().toISOString()
        });
    } catch (err: any) {
        res.json({
            status: 'ok',
            database: 'degraded',
            error: err.message,
            timestamp: new Date().toISOString()
        });
    }
});

// Serve compiled frontend assets if present across local or production deployment paths
const possibleDistPaths = [
    path.resolve(process.cwd(), 'frontend/dist'),
    path.resolve(process.cwd(), 'dist'),
    path.resolve(__dirname, '../../frontend/dist'),
    path.resolve(__dirname, '../../../frontend/dist')
];
const frontendDistPath = possibleDistPaths.find(p => fs.existsSync(p) && fs.existsSync(path.join(p, 'index.html')));

if (frontendDistPath) {
    logger.info({ frontendDistPath }, '🟢 Serving static frontend dist assets & SPA fallback route.');
    app.use(express.static(frontendDistPath));
    app.get('*', (req: Request, res: Response, next: NextFunction) => {
        if (req.path.startsWith('/api')) return next();
        res.sendFile(path.join(frontendDistPath, 'index.html'));
    });
}

// Error handling
app.use((err: any, req: any, res: Response, _next: NextFunction) => {
    logger.error({ err, reqId: req.id }, 'Unhandled error');
    res.status(500).json({ error: 'Internal server error', reqId: req.id });
});

async function startServer() {
    try {
        logger.info('Initializing database...');
        await initializeDatabase();
        await initializePartnerMcpTables();
        brokerFeedDispatcher.start();

        logger.info('Starting IBKR price streaming daemon (if enabled)...');
        try {
            startIBPriceStreaming();
        } catch (err: any) {
            logger.error({ err: err.message }, 'Failed to start IBKR price streaming daemon');
        }

        logger.info('Starting IC Markets (cTrader Open API) market data provider...');
        try {
            startCtraderProvider().catch((err: any) => {
                logger.error({ err: err.message }, 'cTrader initialization background error');
            });
        } catch (err: any) {
            logger.error({ err: err.message }, 'Failed to launch cTrader provider');
        }

        logger.info('Starting lifecycle sync...');
        lifecycleSync.start(15000);

        logger.info('Starting outcome detector...');
        outcomeDetector.start(15000);

        logger.info('Starting MTF Scalping & Swing lifecycle loop...');
        startMtfLifecycleLoop(15000);

        logger.info('Starting EdgeFinder & MTF desk background warm-up...');
        startEdgeFinderBackgroundRefresh(60000);
        startResearchEngineScheduler();
        startMtfDiscoveryWarmup();

        logger.info('Starting automated 15-minute system health diagnostic checker...');
        startAutomatedHealthDiagnostics();

        logger.info('Starting automated user subscription & trial expiry scheduler...');
        startSubscriptionScheduler();

        logger.info('Initializing Telegram Bot Service...');
        telegramBotService.init();

        logger.info('🛡️ Starting Elite Fractal Continuous Scanner (every 5 minutes)...');
        startEliteFractalContinuousScanner();

        logger.info('Starting scheduler with Killzone Boundary & Midpoint triggers...');
        startScheduler(
            // 1. Killzone Start Handler (Futures bell on the hour :00 ET)
            async (kzInfo) => {
                logger.info({ killzone: kzInfo.killzone }, 'Killzone start boundary triggered for Futures');
                try {
                    const now = new Date();
                    const isFuturesOpen = isTradingSessionActive('futures', now);
                    if (!isFuturesOpen) {
                        logger.info('Skipping Killzone start scan: Futures market is closed.');
                        return;
                    }

                    const runId = `run_futures_${Date.now()}`;
                    const { futures } = await discoverUnifiedSetups(kzInfo, runId, 'futures');
                    const result = await executePublishRun(kzInfo, futures, [], 'live', 'scheduled', 'futures');
                    logger.info({ result }, 'Futures Killzone boundary publish run completed');
                } catch (err) {
                    logger.error({ err }, 'Killzone boundary handler failed');
                }
            },
            // 2. Killzone Midpoint Booster Handler
            async (kzInfo) => {
                logger.info({ killzone: kzInfo.killzone }, 'Killzone midpoint boundary triggered');
                try {
                    await processKillzoneMidpointScan(kzInfo, 'live');
                } catch (err) {
                    logger.error({ err }, 'Killzone midpoint handler failed');
                }
            },
            // 3. Early Forex Scan Handler (30m prior on High-Impact News days)
            async (kzInfo) => {
                logger.info({ killzone: kzInfo.killzone, boundaryET: kzInfo.boundaryET }, '⚡ Pre-news Forex boundary triggered due to high-impact news');
                try {
                    const now = new Date();
                    const isForexOpen = isTradingSessionActive('forex', now);
                    if (!isForexOpen) {
                        logger.info('Skipping early Forex scan: Forex market is closed.');
                        return;
                    }

                    const runId = `run_early_forex_${Date.now()}`;
                    const { forex } = await discoverUnifiedSetups(kzInfo, runId, 'forex');
                    const result = await executePublishRun(kzInfo, [], forex, 'live', 'scheduled', 'forex');
                    logger.info({ result }, 'Early Forex scan publish run completed successfully');
                } catch (err) {
                    logger.error({ err }, 'Early Forex boundary handler failed');
                }
            },
            // 4. Forex Post-Open Scan Handler (5 mins after session open: 02:05, 08:05, 14:05, 20:05 ET)
            // Allows the first 5M candle to close and establish initial displacement & order-flow
            async (kzInfo) => {
                logger.info({ killzone: kzInfo.killzone }, '⏱️ Forex post-open (+5m) session boundary triggered');
                try {
                    const now = new Date();
                    const isForexOpen = isTradingSessionActive('forex', now);
                    if (!isForexOpen) {
                        logger.info('Skipping Forex post-open scan: Forex market is closed.');
                        return;
                    }

                    // Check if a dynamic news Forex scan has run or is rescheduled for today
                    const earlyStatus = earlyScanService.getStatus(now);
                    if (kzInfo.killzone === 'ny_am') {
                        if (earlyStatus.hasCompletedToday) {
                            logger.info({ earlyScanTimeET: earlyStatus.earlyScanTimeET }, 'Dynamic news Forex scan already completed; skipping 08:05 ET Forex scan.');
                            return;
                        }
                        if (earlyStatus.hasEarlyScanToday && (earlyStatus.isPostNewsScan || earlyStatus.isEarlyScanNeeded)) {
                            logger.info({ targetScanTimeET: earlyStatus.earlyScanTimeET }, 'Forex scan rescheduled due to high-impact news; skipping standard 08:05 ET post-open scan.');
                            return;
                        }
                    }

                    if (kzInfo.killzone === 'ny_pm' && earlyStatus.hasEarlyScanToday && earlyStatus.scanHour >= 12) {
                        if (earlyStatus.hasCompletedToday) {
                            logger.info({ earlyScanTimeET: earlyStatus.earlyScanTimeET }, 'Post-FOMC Forex scan already completed; skipping 14:05 ET Forex scan.');
                            return;
                        }
                        if (earlyStatus.isPostNewsScan) {
                            logger.info({ targetScanTimeET: earlyStatus.earlyScanTimeET }, 'Forex scan rescheduled for 30m post-FOMC; skipping standard 14:05 ET post-open scan.');
                            return;
                        }
                    }

                    const runId = `run_forex_${Date.now()}`;
                    const { forex } = await discoverUnifiedSetups(kzInfo, runId, 'forex');
                    const result = await executePublishRun(kzInfo, [], forex, 'live', 'scheduled', 'forex');
                    logger.info({ result }, 'Forex post-open (+5m) publish run completed');
                    if (kzInfo.killzone === 'ny_am') {
                        earlyScanService.markCompleted(now);
                    }
                } catch (err) {
                    logger.error({ err }, 'Forex post-open (+5m) boundary handler failed');
                }
            },
            // 5. Continuous 15-Minute Scan Handler for Active Pending Assets
            // Runs at :01, :16, :31, :46 ET (1 minute after each 15-minute bar closes)
            // ONLY rescans assets that currently have an active pending signal ('awaiting_entry')
            async (kzInfo) => {
                const now = new Date();
                try {
                    const forexOpen = isTradingSessionActive('forex', now);
                    const futuresOpen = isTradingSessionActive('futures', now);
                    if (!forexOpen && !futuresOpen) return;

                    // Fetch active pending setups across markets
                    const activeForex = forexOpen ? await queries.getActiveSetups('forex') : [];
                    const activeFutures = futuresOpen ? await queries.getActiveSetups('futures') : [];

                    const pendingForex = activeForex.filter(s => s.signal_state === 'awaiting_entry');
                    const pendingFutures = activeFutures.filter(s => s.signal_state === 'awaiting_entry');

                    const forexTargets = Array.from(new Set(pendingForex.map(s => s.instrument)));
                    const futuresTargets = Array.from(new Set(pendingFutures.map(s => s.instrument)));

                    if (forexTargets.length === 0 && futuresTargets.length === 0) {
                        return; // No active pending signals — zero overhead
                    }

                    logger.info({
                        forexTargets,
                        futuresTargets,
                        killzone: kzInfo.killzone
                    }, '⏱️ Continuous 15M Active Asset Scanner: Rescanning instruments with pending signals for newer 15M continuation zones');

                    const runId = `run_continuous_15m_${Date.now()}`;

                    if (forexTargets.length > 0) {
                        const { forex } = await discoverUnifiedSetups(kzInfo, runId, 'forex', [], undefined, true, forexTargets);
                        if (forex.length > 0) {
                            await executePublishRun(kzInfo, [], forex, 'live', 'scheduled', 'forex');
                        }
                    }

                    if (futuresTargets.length > 0) {
                        const { futures } = await discoverUnifiedSetups(kzInfo, runId, 'futures', [], undefined, true, futuresTargets);
                        if (futures.length > 0) {
                            await executePublishRun(kzInfo, futures, [], 'live', 'scheduled', 'futures');
                        }
                    }
                } catch (err: any) {
                    logger.error({ err: err.message }, 'Continuous 15M active asset scan handler failed');
                }
            }
        );

        app.listen(Number(PORT), '0.0.0.0', () => {
            const now = new Date();
            const currentKz = getCurrentKillzone(now);
            const nextBoundary = getNextKillzoneBoundary(now);
            logger.info({
                port: PORT,
                currentKillzone: currentKz?.killzone || 'unknown',
                nextBoundary: nextBoundary?.killzone || 'unknown',
            }, `🚀 Killzone Discovery Engine running on port ${PORT}`);
        });

        // Background chart candle warmer: keeps active setup entry timeframes hot in memory
        const runActiveChartWarmup = async () => {
            try {
                const activeSetups = await queries.getAllActiveSetups();
                if (!activeSetups || activeSetups.length === 0) return;
                const items: Array<{ instrument: string; timeframe: '1m' | '5m' | '15m' | '1h' | '4h' | '1d'; count: number }> = [];
                for (const s of activeSetups) {
                    if (!s?.instrument) continue;
                    const strat = String((s as any).strategy_id || '').toLowerCase();
                    const defaultTf: '5m' | '15m' | '4h' =
                        strat === 'manna_scalper' ? '5m' :
                        strat === 'manna_swing' ? '4h' : '15m';
                    items.push({ instrument: s.instrument, timeframe: defaultTf, count: 300 });
                }
                if (items.length > 0) {
                    await warmChartCandles(items);
                }
            } catch {
                // Non-critical background warm-up
            }
        };
        const chartWarmupInitialTimer = setTimeout(() => { runActiveChartWarmup(); }, 8000);
        const chartWarmupInterval = setInterval(() => { runActiveChartWarmup(); }, 75_000);
        if (chartWarmupInitialTimer.unref) chartWarmupInitialTimer.unref();
        if (chartWarmupInterval.unref) chartWarmupInterval.unref();


        // Graceful shutdown
        const shutdown = async (signal: string) => {
            logger.info({ signal }, 'Shutting down gracefully...');
            clearTimeout(chartWarmupInitialTimer);
            clearInterval(chartWarmupInterval);
            try {
                const activeSetups = await queries.getAllActiveSetups();
                await saveSignalsSnapshot(activeSetups);
                logger.info('Active signals snapshotted successfully during shutdown.');
            } catch (err: any) {
                logger.warn({ err: err.message }, 'Failed to save active signals snapshot on shutdown');
            }
            lifecycleSync.stop();
            outcomeDetector.stop();
            brokerFeedDispatcher.stop();
            stopMtfLifecycleLoop();
            stopMtfDiscoveryWarmup();
            stopResearchEngineScheduler();
            await flushResearchWriteQueue().catch(() => {});
            stopEdgeFinderBackgroundRefresh();
            stopEliteFractalContinuousScanner();
            stopScheduler();
            process.exit(0);
        };

        process.on('SIGTERM', () => { shutdown('SIGTERM'); });
        process.on('SIGINT', () => { shutdown('SIGINT'); });

    } catch (error) {
        logger.error({ err: error }, 'Failed to start server');
        process.exit(1);
    }
}

startServer();

export default app;

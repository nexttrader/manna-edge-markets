import { Router, Request, Response } from 'express';
import {
  buildPresetConfig,
  getBrokerFeedConfig,
  getBrokerOrderLogs,
  getTodayBrokerStats,
  maskBrokerConfigForClient,
  saveBrokerFeedConfig
} from '../broker-feed/broker-feed-store';
import { brokerFeedDispatcher } from '../broker-feed/broker-feed-dispatcher';
import { MICRO_CONTRACT_SPECS } from '../broker-feed/micro-contracts';
import { BrokerFeedConfig } from '../broker-feed/types';
import { createLogger } from '../telemetry/logger';

const router = Router();
const logger = createLogger('broker-feed-routes');

/**
 * GET /api/super-admin/broker-feed/status
 * Full Super Admin snapshot: masked config, daily guardrails status, active tracked trades, micro specs, recent logs
 */
router.get('/status', async (req: Request, res: Response) => {
  try {
    const config = await getBrokerFeedConfig();
    const activeOrders = brokerFeedDispatcher.getActiveTrackedOrders();
    const todayStats = await getTodayBrokerStats(config, activeOrders.length);
    const limit = Number(req.query.limit) || 60;
    const logs = await getBrokerOrderLogs(limit);

    res.json({
      success: true,
      config: maskBrokerConfigForClient(config),
      todayStats,
      activeOrders,
      microSpecs: MICRO_CONTRACT_SPECS,
      logs
    });
  } catch (err: any) {
    logger.error({ err: err?.message }, 'Failed to fetch broker feed status');
    res.status(500).json({ success: false, error: err?.message || 'Failed to load broker feed status' });
  }
});

/**
 * PUT /api/super-admin/broker-feed/config
 * Save updated broker feed settings (preserves masked secrets if untouched)
 */
router.put('/config', async (req: Request, res: Response) => {
  try {
    const current = await getBrokerFeedConfig();
    const body = req.body || {};

    const incomingPx = body.projectX || {};
    const incomingWh = body.webhook || {};

    const preserveSecret = (incoming: any, existing: string): string => {
      if (typeof incoming !== 'string') return existing;
      const trimmed = incoming.trim();
      if (!trimmed || trimmed.startsWith('••••')) return existing;
      return trimmed;
    };

    const nextConfig: BrokerFeedConfig = {
      ...current,
      ...body,
      styles: { ...current.styles, ...(body.styles || {}) },
      assetMatrix: { ...current.assetMatrix, ...(body.assetMatrix || {}) },
      projectX: {
        ...current.projectX,
        ...incomingPx,
        apiKey: preserveSecret(incomingPx.apiKey, current.projectX.apiKey)
      },
      webhook: {
        ...current.webhook,
        ...incomingWh,
        token: preserveSecret(incomingWh.token, current.webhook.token)
      },
      updatedAt: new Date().toISOString()
    };

    // Keep riskUsd and riskPct synchronized if accountSize changed
    if (nextConfig.accountSize > 0 && Number.isFinite(Number(nextConfig.riskUsd))) {
      nextConfig.riskPct = Number(((nextConfig.riskUsd / nextConfig.accountSize) * 100).toFixed(2));
    }

    const saved = await saveBrokerFeedConfig(nextConfig);
    const todayStats = await getTodayBrokerStats(saved, brokerFeedDispatcher.getActiveTrackedCount());

    res.json({
      success: true,
      config: maskBrokerConfigForClient(saved),
      todayStats
    });
  } catch (err: any) {
    logger.error({ err: err?.message }, 'Failed to save broker feed config');
    res.status(500).json({ success: false, error: err?.message || 'Failed to save config' });
  }
});

/**
 * POST /api/super-admin/broker-feed/preset
 * 1-click switch between Eval Sprint ($300/trade, -$750 DL lock, +$1,400 daily profit cap)
 * and Funded Growth ($150/trade, -$450 DL lock, no profit cap). Preserves credentials & master switch.
 */
router.post('/preset', async (req: Request, res: Response) => {
  try {
    const mode = req.body?.mode === 'funded_growth' ? 'funded_growth' : 'eval_sprint';
    const current = await getBrokerFeedConfig();
    const preset = buildPresetConfig(mode, {
      enabled: current.enabled,
      dryRun: current.dryRun,
      adapter: current.adapter,
      accountSize: Number(req.body?.accountSize) || current.accountSize || 50000,
      projectX: current.projectX,
      webhook: current.webhook
    });
    const saved = await saveBrokerFeedConfig(preset);
    const todayStats = await getTodayBrokerStats(saved, brokerFeedDispatcher.getActiveTrackedCount());

    res.json({
      success: true,
      presetApplied: mode,
      config: maskBrokerConfigForClient(saved),
      todayStats
    });
  } catch (err: any) {
    logger.error({ err: err?.message }, 'Failed to apply broker preset');
    res.status(500).json({ success: false, error: err?.message || 'Failed to apply preset' });
  }
});

/**
 * POST /api/super-admin/broker-feed/test-connection
 * Tests ProjectX credentials (returns live active accounts list) or validates Webhook URL
 */
router.post('/test-connection', async (_req: Request, res: Response) => {
  try {
    const result = await brokerFeedDispatcher.testConnection();
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ success: false, message: err?.message || 'Connection test failed' });
  }
});

/**
 * POST /api/super-admin/broker-feed/simulate-signal
 * Fires a realistic Dry-Run futures signal through the exact micro-mapping & guardrail pipeline
 */
router.post('/simulate-signal', async (req: Request, res: Response) => {
  try {
    const instrument = String(req.body?.instrument || 'RTY').toUpperCase();
    const style = String(req.body?.tradingStyle || 'INTRADAY').toUpperCase() as 'INTRADAY' | 'SCALP';
    const bias = String(req.body?.bias || 'long').toLowerCase() === 'short' ? 'short' : 'long';

    // Realistic representative prices & typical stop distances per futures instrument
    const defaults: Record<string, { entry: number; slDist: number }> = {
      RTY: { entry: 2350.0, slDist: 5.5 },
      CL: { entry: 69.5, slDist: 0.65 },
      NQ: { entry: 21450.0, slDist: 75.0 },
      ES: { entry: 6050.0, slDist: 10.0 },
      YM: { entry: 44500.0, slDist: 80.0 },
      GC: { entry: 2650.0, slDist: 8.0 },
      SI: { entry: 31.25, slDist: 0.35 },
      ZN: { entry: 109.5, slDist: 0.25 }
    };

    const def = defaults[instrument] || defaults.RTY;
    const entryPrice = Number(req.body?.entryPrice) || def.entry;
    const slDist = Number(req.body?.slDist) || def.slDist;
    const stopPrice = bias === 'long' ? entryPrice - slDist : entryPrice + slDist;
    const tp1Price = bias === 'long' ? entryPrice + slDist * 2 : entryPrice - slDist * 2;
    const tp2Price = bias === 'long' ? entryPrice + slDist * 3 : entryPrice - slDist * 3;

    const record = await brokerFeedDispatcher.handleNewSignal(
      {
        setupId: `sim_${instrument}_${Date.now()}`,
        instrument,
        market: 'futures',
        tradingStyle: style,
        bias,
        entryPrice,
        stopPrice,
        tp1Price,
        tp2Price,
        strategyId: style === 'SCALP' ? 'manna_scalper' : 'manna_snd'
      },
      true
    );

    const logs = await getBrokerOrderLogs(60);
    res.json({ success: true, record, logs });
  } catch (err: any) {
    logger.error({ err: err?.message }, 'Failed to simulate broker signal');
    res.status(500).json({ success: false, error: err?.message || 'Simulation failed' });
  }
});

/**
 * POST /api/super-admin/broker-feed/flatten-all
 * Emergency manual Flatten All positions & cancel all pending orders
 */
router.post('/flatten-all', async (req: Request, res: Response) => {
  try {
    const reason = String(req.body?.reason || 'manual_superadmin_flatten');
    const result = await brokerFeedDispatcher.flattenAllPositions(reason);
    const logs = await getBrokerOrderLogs(60);
    res.json({ ...result, logs });
  } catch (err: any) {
    logger.error({ err: err?.message }, 'Flatten all failed');
    res.status(500).json({ success: false, message: err?.message || 'Flatten all failed' });
  }
});

/**
 * GET /api/super-admin/broker-feed/logs
 */
router.get('/logs', async (req: Request, res: Response) => {
  try {
    const limit = Number(req.query.limit) || 100;
    const logs = await getBrokerOrderLogs(limit);
    res.json({ success: true, logs });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err?.message || 'Failed to fetch logs' });
  }
});

export default router;

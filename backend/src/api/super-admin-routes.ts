import crypto from 'crypto';
import express, { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import * as queries from '../db/queries';
import { queryDb } from '../db/database';
import { dbCache } from '../db/cache';
import { circuitBreaker } from '../publish-gate/circuit-breaker';
import { isMarketOpen, isTradingSessionActive, isWeekendTrade, getCurrentKillzone, getNextKillzoneBoundary } from '../scheduler/killzone-mapper';
import { getAllUsers, addUser, updateUserTier, updateUserPassword, updateUserFull } from '../db/user-store';
import { outcomeDetector } from '../outcomes/outcome-detector';
import { signalAuditService } from '../analytics/signal-audit-service';
import { getTwelveDataUsage } from '../discovery/twelvedata-provider';
import { getCtraderStatus, forceRefreshCtraderToken, updateCtraderTokensAndReconnect } from '../discovery/ctrader-provider';
import { telegramBotService } from '../notifications/telegram-bot';
import {
  getSignalCenterConfig,
  updateSignalCenterConfig,
  mergeSignalCenterConfig,
  getOpenDispatchedSummary,
  getRecentDispatchAudit
} from '../notifications/signal-center-store';
import { FUTURES_INSTRUMENTS, FOREX_INSTRUMENTS } from '../discovery/mock-data';
import { instrumentStateTelemetry, DASHBOARD_PHASES } from '../discovery/strategies/elite-fractal';
import { getMtfStyleSignals } from '../discovery/mtf-style-signals';
import { getTradingStyleComparisonReport } from '../discovery/mtf-style-tracker';
import { computeBlendedRealizedR } from '../analytics/r-accounting';


const router = express.Router();

interface TelemetryEventPayload {
  eventType: 'page_view' | 'admin_action' | 'trader_action' | 'session_heartbeat' | 'feature_click';
  userEmail: string;
  userRole: string;
  userTier: string;
  path: string;
  durationMs: number;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  refSource?: string;
  actionDetails?: {
    action: string;
    instrument?: string;
    targetId?: string;
    extra?: any;
  };
  timestamp: string;
}

// In-Memory Telemetry Database Store
const telemetryLogs: TelemetryEventPayload[] = [];
const userSessions: Record<string, {
  email: string;
  role: string;
  tier: string;
  currentPath: string;
  lastActive: string;
  totalDurationSec: number;
  timePerPageSec: Record<string, number>;
  actionsCount: number;
  utmSource?: string;
  refSource?: string;
}> = {};

// 1. SILENT TELEMETRY INGESTION ENDPOINT
router.post('/telemetry', (req: Request, res: Response) => {
  try {
    const payload: TelemetryEventPayload = req.body;
    if (!payload || !payload.userEmail) {
      return res.status(400).json({ error: 'Invalid telemetry payload' });
    }

    telemetryLogs.push(payload);
    if (telemetryLogs.length > 10000) {
      telemetryLogs.shift(); // Keep last 10,000 events
    }

    const emailKey = payload.userEmail.toLowerCase().trim();
    if (!userSessions[emailKey]) {
      userSessions[emailKey] = {
        email: emailKey,
        role: payload.userRole || 'trader',
        tier: payload.userTier || 'free',
        currentPath: payload.path || '/',
        lastActive: payload.timestamp || new Date().toISOString(),
        totalDurationSec: 0,
        timePerPageSec: {},
        actionsCount: 0,
        utmSource: payload.utmSource || '',
        refSource: payload.refSource || ''
      };
    }

    const sess = userSessions[emailKey];
    sess.currentPath = payload.path || sess.currentPath;
    sess.lastActive = payload.timestamp || new Date().toISOString();
    sess.role = payload.userRole || sess.role;
    sess.tier = payload.userTier || sess.tier;
    if (payload.utmSource) sess.utmSource = payload.utmSource;
    if (payload.refSource) sess.refSource = payload.refSource;

    if (payload.durationMs && payload.durationMs > 0) {
      const addedSec = Math.round(payload.durationMs / 1000);
      sess.totalDurationSec += addedSec;
      const pathKey = payload.path || '/';
      sess.timePerPageSec[pathKey] = (sess.timePerPageSec[pathKey] || 0) + addedSec;
    }

    if (payload.eventType === 'admin_action' || payload.eventType === 'trader_action' || payload.eventType === 'feature_click') {
      sess.actionsCount++;
    }

    res.json({ success: true, recorded: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to ingest telemetry' });
  }
});

// 2. SUPER ADMIN DASHBOARD INTELLIGENCE DATA ENDPOINT
router.get('/dashboard', async (req: Request, res: Response) => {
  try {
    const now = Date.now();
    const allUsers = await getAllUsers();
    
    // Auto-touch requestor session if headers provided
    const reqEmail = (req.headers['x-user-email'] || req.headers['x-email'] || req.query.email || 'chadwinsolomon@gmail.com').toString().toLowerCase().trim();
    if (reqEmail) {
      if (!userSessions[reqEmail]) {
        userSessions[reqEmail] = {
          email: reqEmail,
          role: reqEmail.includes('super') || reqEmail === 'chadwinsolomon@gmail.com' ? 'super_admin' : 'admin',
          tier: 'futures_forex',
          currentPath: '/dashboard',
          lastActive: new Date().toISOString(),
          totalDurationSec: 60,
          timePerPageSec: { '/dashboard': 60 },
          actionsCount: 1
        };
      } else {
        userSessions[reqEmail].lastActive = new Date().toISOString();
      }
    }

    // Process Active Roster (User & Admin activity)
    const roster = allUsers.map(u => {
      const emailKey = u.email.toLowerCase().trim();
      const sess = userSessions[emailKey];
      
      let lastActiveMs = 0;
      if (sess?.lastActive) {
        lastActiveMs = new Date(sess.lastActive).getTime();
      } else if (u.lastActive && !u.lastActive.includes('Pending First Login')) {
        lastActiveMs = new Date(u.lastActive).getTime();
      } else if (u.createdAt) {
        lastActiveMs = new Date(u.createdAt).getTime();
      }

      const isValidDate = lastActiveMs > 0 && !isNaN(lastActiveMs);
      const diffMin = isValidDate ? Math.max(0, Math.round((now - lastActiveMs) / (1000 * 60))) : null;
      const isOnline = sess ? (diffMin !== null && diffMin <= 5) : false;

      let lastActiveAgo = 'Offline (Pending First Login)';
      if (isOnline) {
        lastActiveAgo = '🟢 Live Now';
      } else if (sess && diffMin !== null) {
        if (diffMin < 1) {
          lastActiveAgo = 'Just now';
        } else if (diffMin < 60) {
          lastActiveAgo = `${diffMin} mins ago`;
        } else if (diffMin < 1440) {
          const hours = Math.floor(diffMin / 60);
          lastActiveAgo = `${hours} hour${hours > 1 ? 's' : ''} ago`;
        } else {
          const days = Math.floor(diffMin / 1440);
          lastActiveAgo = `${days} day${days > 1 ? 's' : ''} ago`;
        }
      } else if (u.lastActive && !u.lastActive.includes('Pending First Login') && isValidDate && diffMin !== null) {
        if (diffMin < 60) {
          lastActiveAgo = `${diffMin} mins ago`;
        } else if (diffMin < 1440) {
          const hours = Math.floor(diffMin / 60);
          lastActiveAgo = `${hours} hour${hours > 1 ? 's' : ''} ago`;
        } else {
          const days = Math.floor(diffMin / 1440);
          lastActiveAgo = `${days} day${days > 1 ? 's' : ''} ago`;
        }
      }

      return {
        id: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        tier: u.tier,
        status: u.status || 'active',
        currentPath: sess?.currentPath || '/dashboard',
        lastActive: sess?.lastActive || u.lastActive || u.createdAt,
        isOnline,
        lastActiveAgo,
        totalDurationFormatted: sess ? `${Math.floor(sess.totalDurationSec / 60)}m ${sess.totalDurationSec % 60}s` : '0m 0s',
        timePerPageFormatted: sess ? Object.entries(sess.timePerPageSec).reduce((acc, [path, sec]) => {
          acc[path] = `${Math.floor(sec / 60)}m ${sec % 60}s`;
          return acc;
        }, {} as Record<string, string>) : {},
        actionsCount: sess?.actionsCount || 0,
        utmSource: sess?.utmSource || 'Direct / Organic',
        refSource: sess?.refSource || 'Direct'
      };
    });

    // Marketing & Revenue Analytics Calculations
    const totalTraders = allUsers.length;
    const freeTierCount = allUsers.filter(u => u.tier === 'free').length;
    const forexTierCount = allUsers.filter(u => u.tier === 'forex_only').length;
    const futuresForexTierCount = allUsers.filter(u => u.tier === 'futures_forex').length;
    
    // Revenue Estimate ($79 for Forex, $149 for Futures+Forex)
    const estimatedMRR = (forexTierCount * 79) + (futuresForexTierCount * 149);
    const arpu = totalTraders > 0 ? Number((estimatedMRR / totalTraders).toFixed(2)) : 0;
    const conversionRate = totalTraders > 0 ? Number((((forexTierCount + futuresForexTierCount) / totalTraders) * 100).toFixed(1)) : 0;

    // Traffic Attribution Breakdown
    const trafficSources: Record<string, { total: number; paid: number }> = {};
    roster.forEach(u => {
      const src = u.utmSource || 'Direct / Organic';
      if (!trafficSources[src]) trafficSources[src] = { total: 0, paid: 0 };
      trafficSources[src].total++;
      if (u.tier !== 'free') trafficSources[src].paid++;
    });

    // Page View & Heatmap Analytics
    const pageViewCounts: Record<string, number> = {};
    const featureClickCounts: Record<string, number> = {};
    telemetryLogs.forEach(l => {
      if (l.eventType === 'page_view') {
        const p = l.path || '/';
        pageViewCounts[p] = (pageViewCounts[p] || 0) + 1;
      }
      if (l.eventType === 'feature_click' && l.actionDetails?.action) {
        const feat = l.actionDetails.action.replace('feature_', '');
        featureClickCounts[feat] = (featureClickCounts[feat] || 0) + 1;
      }
    });

    // At-Risk Churn Alerts (Users registered over 7 days ago with 0 active minutes)
    const atRiskUsers = roster.filter(u => !u.isOnline && u.lastActiveAgo.includes('days') && parseInt(u.lastActiveAgo) >= 7);

    // Admin Specific Audit Trail
    const adminLogs = telemetryLogs
      .filter(l => l.userRole === 'admin' || l.userRole === 'super_admin' || l.eventType === 'admin_action')
      .slice(-100)
      .reverse();

    const cbStatus = circuitBreaker.getStatus();
    const marketOpenStatus = isMarketOpen();

    res.json({
      success: true,
      roster,
      adminLogs,
      marketing: {
        totalTraders,
        freeTierCount,
        forexTierCount,
        futuresForexTierCount,
        estimatedMRR,
        arpu,
        conversionRate,
        trafficSources,
        atRiskUsersCount: atRiskUsers.length,
        atRiskUsers: atRiskUsers.slice(0, 10)
      },
      heatmap: {
        pageViewCounts,
        featureClickCounts,
        totalEventsLogged: telemetryLogs.length
      },
      metrics: {
        totalTrackedUsers: roster.length,
        onlineCount: roster.filter(r => r.isOnline).length,
        adminCount: roster.filter(r => r.role === 'admin' || r.role === 'super_admin').length,
        totalEventsLogged: telemetryLogs.length,
        circuitBreakerStatus: cbStatus.tripped ? 'tripped' : 'ok',
        circuitBreakerFailures: cbStatus.failureCount,
        isMarketOpen: marketOpenStatus
      }
    });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to retrieve super admin intelligence data', details: err.message });
  }
});

// 2B. GET SPECIFIC USER ACTIVITY TIMELINE
router.get('/users/:email/activity', (req: Request, res: Response) => {
  try {
    const email = req.params.email;
    const targetEmail = Array.isArray(email) ? email[0] : email;
    
    const userLogs = telemetryLogs
      .filter(l => l.userEmail.toLowerCase() === targetEmail.toLowerCase())
      .slice(-100)
      .reverse();

    const session = userSessions[targetEmail.toLowerCase()] || userSessions[targetEmail];

    res.json({
      success: true,
      email: targetEmail,
      session,
      logs: userLogs
    });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to fetch user activity', details: err.message });
  }
});

// 2C. FULL USER ACCOUNT GOVERNANCE (Tier, Role, Status, Name)
router.put('/users/:id/full', async (req: Request, res: Response) => {
  try {
    const rawId = req.params.id;
    const userId = Array.isArray(rawId) ? rawId[0] : rawId;
    const { name, tier, role, status, preferredMarket, riskLimit } = req.body || {};

    const updated = await updateUserFull(userId, { name, tier, role, status, preferredMarket, riskLimit });
    if (!updated) {
      return res.status(404).json({ error: 'User account not found' });
    }

    res.json({ success: true, message: 'User updated successfully', user: updated, allUsers: await getAllUsers() });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to update user', details: err.message });
  }
});

// 3. SUPER ADMIN CREATES USERS & ADMINS
router.post('/users', async (req: Request, res: Response) => {
  try {
    const { name, email, role = 'trader', tier = 'futures_forex' } = req.body || {};
    if (!name || !email) {
      return res.status(400).json({ error: 'Display Name and Email are required' });
    }

    const newUser = await addUser({
      name,
      email,
      role: role === 'admin' ? 'admin' : 'trader',
      tier
    });

    res.json({ success: true, user: newUser, allUsers: await getAllUsers() });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to create user/admin account', details: err.message });
  }
});

router.put('/users/:id/password', async (req: Request, res: Response) => {
  try {
    const rawId = req.params.id;
    const userId = Array.isArray(rawId) ? rawId[0] : rawId;
    const { newPassword } = req.body || {};

    if (!newPassword || newPassword.length < 4) {
      return res.status(400).json({ error: 'Password must be at least 4 characters long' });
    }

    const result = await updateUserPassword(userId, newPassword, 'super_admin');
    if (!result.success) {
      return res.status(403).json({ error: result.error || 'Failed to update password' });
    }

    res.json({ success: true, message: 'Password updated successfully by Super Admin', allUsers: await getAllUsers() });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to update password', details: err.message });
  }
});

// 4. SUPER ADMIN STRATEGY VISIBILITY & DELETION ENDPOINTS
router.get('/strategies/status', async (_req: Request, res: Response) => {
  try {
    const strategies = await queries.getStrategySettings('super_admin');
    res.json({ success: true, strategies });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to fetch strategies', details: err.message });
  }
});

router.post('/strategies/:id/visibility', async (req: Request, res: Response) => {
  try {
    const rawId = req.params.id;
    const strategyId = Array.isArray(rawId) ? rawId[0] : rawId;
    const { enabled, visibleToAdmins, visibleToTraders } = req.body || {};

    if (enabled !== undefined) {
      await queries.updateStrategyEnabled(strategyId, Boolean(enabled));
      // If a strategy is disabled, retroactively invalidate open setups for that strategy
      if (!enabled) {
        await queryDb(`UPDATE edge_setups SET signal_state = 'invalidated', tradable = 0, invalidation_reason = 'strategy_disabled', resolved_at = CURRENT_TIMESTAMP WHERE strategy_id = ? AND signal_state IN ('active', 'awaiting_entry')`, [strategyId]);
        await queryDb(`UPDATE forex_edge_setups SET signal_state = 'invalidated', tradable = 0, invalidation_reason = 'strategy_disabled', resolved_at = CURRENT_TIMESTAMP WHERE strategy_id = ? AND signal_state IN ('active', 'awaiting_entry')`, [strategyId]);
      }
    }
    if (visibleToAdmins !== undefined) {
      await queries.updateStrategyVisibility(strategyId, Boolean(visibleToAdmins));
    }
    if (visibleToTraders !== undefined) {
      await queries.updateStrategyTraderVisibility(strategyId, Boolean(visibleToTraders));
    }
    if (req.body?.halvedFloorTp1Be !== undefined) {
      await queries.updateStrategyHalvedFloorTp1Be(strategyId, Boolean(req.body.halvedFloorTp1Be));
    }
    if (req.body?.dailySignalCapEnabled !== undefined) {
      await queries.updateStrategyDailySignalCap(strategyId, Boolean(req.body.dailySignalCapEnabled), Number(req.body.dailySignalCapMax) || 2);
    }
    if (req.body?.preLondonFilterEnabled !== undefined) {
      await queries.updateStrategyPreLondonFilter(strategyId, Boolean(req.body.preLondonFilterEnabled));
    }
    if (req.body?.signalCapMarketScope !== undefined) {
      await queries.updateStrategySignalCapScope(strategyId, req.body.signalCapMarketScope);
    }
    if (req.body?.consecutiveLossHaltEnabled !== undefined) {
      await queries.updateStrategyConsecutiveLossHalt(strategyId, Boolean(req.body.consecutiveLossHaltEnabled));
    }

    const updated = await queries.getStrategySettings('super_admin');
    res.json({ success: true, strategies: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to update strategy settings', details: err.message });
  }
});

router.post('/strategies/:id/toggle', async (req: Request, res: Response) => {
  try {
    const rawId = req.params.id;
    const strategyId = Array.isArray(rawId) ? rawId[0] : rawId;
    const { enabled } = req.body || {};

    await queries.updateStrategyEnabled(strategyId, Boolean(enabled));

    if (!enabled) {
      await queryDb(`UPDATE edge_setups SET signal_state = 'invalidated', tradable = 0, invalidation_reason = 'strategy_disabled', resolved_at = CURRENT_TIMESTAMP WHERE strategy_id = ? AND signal_state IN ('active', 'awaiting_entry')`, [strategyId]);
      await queryDb(`UPDATE forex_edge_setups SET signal_state = 'invalidated', tradable = 0, invalidation_reason = 'strategy_disabled', resolved_at = CURRENT_TIMESTAMP WHERE strategy_id = ? AND signal_state IN ('active', 'awaiting_entry')`, [strategyId]);
    }

    const updated = await queries.getStrategySettings('super_admin');
    res.json({ success: true, strategies: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to toggle strategy engine', details: err.message });
  }
});

router.post('/strategies/:id/toggle-halved-floor', async (req: Request, res: Response) => {
  try {
    const rawId = req.params.id;
    const strategyId = Array.isArray(rawId) ? rawId[0] : rawId;
    const { enabled } = req.body || {};

    await queries.updateStrategyHalvedFloorTp1Be(strategyId, Boolean(enabled));

    const updated = await queries.getStrategySettings('super_admin');
    res.json({ success: true, strategies: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to toggle halved floor & TP1 break-even mode', details: err.message });
  }
});

router.post('/strategies/:id/toggle-daily-cap', async (req: Request, res: Response) => {
  try {
    const rawId = req.params.id;
    const strategyId = Array.isArray(rawId) ? rawId[0] : rawId;
    const { enabled, maxSignals } = req.body || {};

    await queries.updateStrategyDailySignalCap(strategyId, Boolean(enabled), Number(maxSignals) || 2);

    const updated = await queries.getStrategySettings('super_admin');
    res.json({ success: true, strategies: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to toggle daily signal cap', details: err.message });
  }
});

router.post('/strategies/:id/toggle-pre-london-filter', async (req: Request, res: Response) => {
  try {
    const rawId = req.params.id;
    const strategyId = Array.isArray(rawId) ? rawId[0] : rawId;
    const { enabled } = req.body || {};

    await queries.updateStrategyPreLondonFilter(strategyId, Boolean(enabled));

    const updated = await queries.getStrategySettings('super_admin');
    res.json({ success: true, strategies: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to toggle pre-London filter', details: err.message });
  }
});

router.post('/strategies/:id/toggle-loss-halt', async (req: Request, res: Response) => {
  try {
    const rawId = req.params.id;
    const strategyId = Array.isArray(rawId) ? rawId[0] : rawId;
    const { enabled } = req.body || {};

    await queries.updateStrategyConsecutiveLossHalt(strategyId, Boolean(enabled));

    const updated = await queries.getStrategySettings('super_admin');
    res.json({ success: true, strategies: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to toggle consecutive loss halt', details: err.message });
  }
});

router.post('/strategies/:id/set-cap-scope', async (req: Request, res: Response) => {
  try {
    const rawId = req.params.id;
    const strategyId = Array.isArray(rawId) ? rawId[0] : rawId;
    const { scope } = req.body || {};

    if (!['forex_only', 'all', 'futures_only'].includes(scope)) {
      return res.status(400).json({ error: "Invalid scope. Must be 'forex_only', 'all', or 'futures_only'" });
    }

    await queries.updateStrategySignalCapScope(strategyId, scope);

    const updated = await queries.getStrategySettings('super_admin');
    res.json({ success: true, strategies: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to set signal cap market scope', details: err.message });
  }
});

router.get('/daily-signal-cap-status', async (req: Request, res: Response) => {
  try {
    const targetDay = req.query.day ? String(req.query.day) : undefined;
    const report = await queries.getCappedAssetsReport(targetDay);
    res.json({ success: true, ...report });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to fetch daily signal cap status', details: err.message });
  }
});

// ── Super Admin: Resend Already Sent Signal to Telegram ───────────────────────
router.post('/signals/:id/resend-telegram', async (req: Request, res: Response) => {
  try {
    const rawId = req.params.id;
    const setupId = Array.isArray(rawId) ? rawId[0] : rawId;
    const { market, assignNewTradeId } = req.body || {};

    let targetMarket = (market || '').toLowerCase();
    let setup: any = null;

    if (targetMarket === 'forex') {
      const rows = await queryDb<any>(`SELECT * FROM forex_edge_setups WHERE id = ?`, [setupId]);
      if (rows.length > 0) setup = rows[0];
    } else if (targetMarket === 'futures') {
      const rows = await queryDb<any>(`SELECT * FROM edge_setups WHERE id = ?`, [setupId]);
      if (rows.length > 0) setup = rows[0];
    } else {
      const fxRows = await queryDb<any>(`SELECT * FROM forex_edge_setups WHERE id = ?`, [setupId]);
      if (fxRows.length > 0) {
        setup = fxRows[0];
        targetMarket = 'forex';
      } else {
        const futRows = await queryDb<any>(`SELECT * FROM edge_setups WHERE id = ?`, [setupId]);
        if (futRows.length > 0) {
          setup = futRows[0];
          targetMarket = 'futures';
        } else {
          const efRows = await queryDb<any>(`SELECT * FROM superadmin_edge_setups WHERE id = ?`, [setupId]);
          if (efRows.length > 0) {
            setup = efRows[0];
            targetMarket = (setup.market || 'forex').toLowerCase();
          }
        }
      }
    }

    if (!setup) {
      return res.status(404).json({ error: `Signal with ID ${setupId} not found.` });
    }

    const oldId = setup.id;
    let newId = oldId;

    if (assignNewTradeId && !String(setup.id).startsWith('ef_')) {
      const crypto = await import('crypto');
      newId = crypto.randomUUID();
      await queries.updateSetupId(oldId, newId, targetMarket);
      setup.id = newId;
    }

    const scConfig = await getSignalCenterConfig();
    const isEf = String(setup.strategy_id || '').toLowerCase() === 'elite_fractal' || String(setup.id).startsWith('ef_');
    const formattedMsg = telegramBotService.formatSignal(setup, {
      brandPrefix: isEf ? scConfig.branding.efractalPrefix : scConfig.branding.sndPrefix,
      includeMarketInHeader: scConfig.branding.includeMarketInHeader,
      effectiveOrderType: scConfig.orderFormatMode === 'force_market'
        ? 'MARKET'
        : scConfig.orderFormatMode === 'force_limit'
          ? 'LIMIT'
          : (isEf ? 'MARKET' : 'LIMIT'),
      effectiveTpMode: scConfig.takeProfitMode
    });
    
    // Direct dispatch to Telegram
    await telegramBotService.sendMessage(formattedMsg);

    // Record audit trail
    try {
      await queryDb(
        `INSERT INTO admin_audit_logs (user_email, action, details) VALUES (?, ?, ?)`,
        [
          'chadwinsolomon@gmail.com',
          'resend_telegram_signal',
          JSON.stringify({
            originalId: oldId,
            sentId: newId,
            assignedNewTradeId: Boolean(assignNewTradeId),
            instrument: setup.instrument,
            market: targetMarket,
            sentAt: new Date().toISOString()
          })
        ]
      );
    } catch {}

    res.json({
      success: true,
      message: `Signal for ${setup.instrument} successfully resent to Telegram.`,
      setupId: newId,
      oldId,
      assignedNewTradeId: Boolean(assignNewTradeId)
    });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to resend signal to Telegram', details: err.message });
  }
});

// ── Super Admin: Individual Asset Signal Cap Overrides ─────────────────────────
router.post('/signal-cap/override', async (req: Request, res: Response) => {
  try {
    const { instrument, market, strategyId, extraSignals, scopeType } = req.body || {};
    if (!instrument) {
      return res.status(400).json({ error: 'Instrument is required' });
    }

    const type: 'session' | '24hr' = scopeType === 'session' ? 'session' : '24hr';
    const extras = Math.max(1, Number(extraSignals) || 1);
    let expiresAt: string;
    let sessionName: string | undefined;

    if (type === 'session') {
      const now = new Date();
      const currentKz = getCurrentKillzone(now);
      sessionName = currentKz?.killzone || 'unknown';
      const nextBoundary = getNextKillzoneBoundary(now);
      expiresAt = nextBoundary.boundaryUTC.toISOString();
    } else {
      const now = new Date();
      const in24h = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      expiresAt = in24h.toISOString();
    }

    const override = await queries.setAssetSignalCapOverride({
      instrument,
      market: market || (instrument.includes('/') ? 'forex' : 'futures'),
      strategyId: strategyId || 'manna_snd',
      extraSignals: extras,
      scopeType: type,
      sessionName,
      expiresAt,
      createdBy: 'super_admin'
    });

    res.json({ success: true, override });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to set asset signal cap override', details: err.message });
  }
});

router.delete('/signal-cap/override/:instrument', async (req: Request, res: Response) => {
  try {
    const rawInst = req.params.instrument;
    const instrument = decodeURIComponent(Array.isArray(rawInst) ? rawInst[0] : rawInst);
    await queries.deleteAssetSignalCapOverride(instrument);
    res.json({ success: true, instrument });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to delete asset signal cap override', details: err.message });
  }
});

router.get('/signal-cap/overrides', async (_req: Request, res: Response) => {
  try {
    const overrides = await queries.getAssetSignalCapOverrides();
    res.json({ success: true, overrides });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to fetch asset signal cap overrides', details: err.message });
  }
});


router.get('/sentinel/analytics', async (_req: Request, res: Response) => {
    try {
        await outcomeDetector.evaluateAllSetups(true);

        // Query all setups with strategy_id = 'sentinel_v2' across both tables
        const futuresSetups = await queryDb(`SELECT * FROM edge_setups WHERE strategy_id = 'sentinel_v2'`);
        const forexSetups = await queryDb(`SELECT * FROM forex_edge_setups WHERE strategy_id = 'sentinel_v2'`);
        const allSetups = [...futuresSetups, ...forexSetups];
        
        const totalSignals = allSetups.length;
        const activeSignals = allSetups.filter((s: any) => s.signal_state === 'active' || s.signal_state === 'awaiting_entry').length;
        const resolvedSignals = allSetups.filter((s: any) => s.signal_state === 'resolved').length;
        const invalidatedSignals = allSetups.filter((s: any) => s.signal_state === 'invalidated').length;
        
        // Outcomes
        const outcomes = await queryDb(`SELECT * FROM outcomes WHERE strategy_id = 'sentinel_v2'`);
        const wins = outcomes.filter((o: any) => o.outcome_type === 'tp1_hit' || o.outcome_type === 'tp2_hit');
        const losses = outcomes.filter((o: any) => o.outcome_type === 'sl_hit');
        const winRate = (wins.length + losses.length) > 0 ? ((wins.length / (wins.length + losses.length)) * 100).toFixed(1) : '0.0';
        
        // Cap losses strictly at -1.0R (a stop loss is 1R loss, not more than 1R)
        const totalRealizedR = outcomes.reduce((sum: number, o: any) => {
          let r = o.realized_pl || 0;
          if (o.outcome_type === 'sl_hit' || r < 0) {
            r = -1.0;
          }
          return sum + r;
        }, 0);
        
        // POI type distribution from metadata
        const poiTypes: Record<string, number> = { FVG: 0, OC: 0, REVERSAL: 0, CONSOLIDATION: 0 };
        let cyclePriorityCount = 0;
        for (const s of allSetups) {
            try {
                const meta = JSON.parse((s as any).metadata || '{}');
                if (meta.poi_type && poiTypes[meta.poi_type] !== undefined) poiTypes[meta.poi_type]++;
                if (meta.cycle_priority) cyclePriorityCount++;
            } catch {}
        }
        
        res.json({
            success: true,
            analytics: {
                totalSignals, activeSignals, resolvedSignals, invalidatedSignals,
                winRate: Number(winRate), totalRealizedR: Number(totalRealizedR.toFixed(2)),
                poiTypeDistribution: poiTypes,
                cyclePriorityCount,
                cyclePriorityRate: totalSignals > 0 ? Number(((cyclePriorityCount / totalSignals) * 100).toFixed(1)) : 0,
                totalWins: wins.length, totalLosses: losses.length
            }
        });
    } catch (err: any) {
        res.status(500).json({ error: 'Failed to fetch Sentinel analytics', details: err.message });
    }
});

router.get('/sentinel/setups', async (_req: Request, res: Response) => {
    try {
        await outcomeDetector.evaluateAllSetups(true);

        const futuresSetups = await queryDb(`SELECT * FROM edge_setups WHERE strategy_id = 'sentinel_v2' AND signal_state IN ('awaiting_entry', 'active', 'runner') ORDER BY created_at DESC`);
        const forexSetups = await queryDb(`SELECT * FROM forex_edge_setups WHERE strategy_id = 'sentinel_v2' AND signal_state IN ('awaiting_entry', 'active', 'runner') ORDER BY created_at DESC`);
        const allSetups = [...futuresSetups, ...forexSetups];

        // Fetch live market prices
        const { getLiveCurrentPrice } = await import('../discovery/yahoo-provider');
        const enriched = await Promise.all(allSetups.map(async (s: any) => {
            const livePrice = await getLiveCurrentPrice(s.instrument);
            return {
                ...s,
                current_price: livePrice || s.entry_zone_mid
            };
        }));

        // Get current strategy rollout visibility settings
        const settingsRows = await queryDb<{ visible_to_admins?: number, visible_to_traders?: number }>(`SELECT visible_to_admins, visible_to_traders FROM strategy_settings WHERE id = 'sentinel_v2'`);
        const setting = settingsRows[0] || {};

        res.json({
            success: true,
            setups: enriched,
            rollout: {
                visibleToAdmins: Boolean(setting.visible_to_admins),
                visibleToTraders: Boolean(setting.visible_to_traders)
            }
        });
    } catch (err: any) {
        res.status(500).json({ error: 'Failed to fetch Sentinel setups', details: err.message });
    }
});

router.post('/sentinel/rollout', async (req: Request, res: Response) => {
    try {
        const { visibleToAdmins, visibleToTraders } = req.body || {};
        
        if (visibleToAdmins !== undefined) {
            await queries.updateStrategyVisibility('sentinel_v2', Boolean(visibleToAdmins));
        }
        if (visibleToTraders !== undefined) {
            await queries.updateStrategyTraderVisibility('sentinel_v2', Boolean(visibleToTraders));
        }

        const settingsRows = await queryDb<{ visible_to_admins?: number, visible_to_traders?: number }>(`SELECT visible_to_admins, visible_to_traders FROM strategy_settings WHERE id = 'sentinel_v2'`);
        const setting = settingsRows[0] || {};

        res.json({
            success: true,
            rollout: {
                visibleToAdmins: Boolean(setting.visible_to_admins),
                visibleToTraders: Boolean(setting.visible_to_traders)
            }
        });
    } catch (err: any) {
        res.status(500).json({ error: 'Failed to update Sentinel rollout settings', details: err.message });
    }
});

router.get('/sentinel/tuning', async (_req: Request, res: Response) => {
    try {
        const tuning = await queries.getStrategyTuning('sentinel_v2');
        res.json({ success: true, tuning });
    } catch (err: any) {
        res.status(500).json({ error: 'Failed to fetch Sentinel tuning settings', details: err.message });
    }
});

router.post('/sentinel/tuning', async (req: Request, res: Response) => {
    try {
        const { superAdminMaxSignals, superAdminMinConviction, publicMaxSignals, publicMinConviction } = req.body || {};
        await queries.updateStrategyTuning(
            'sentinel_v2',
            Number(superAdminMaxSignals !== undefined ? superAdminMaxSignals : 6),
            Number(superAdminMinConviction !== undefined ? superAdminMinConviction : 70.0),
            Number(publicMaxSignals !== undefined ? publicMaxSignals : 6),
            Number(publicMinConviction !== undefined ? publicMinConviction : 70.0)
        );
        const updated = await queries.getStrategyTuning('sentinel_v2');
        res.json({ success: true, tuning: updated });
    } catch (err: any) {
        res.status(500).json({ error: 'Failed to update Sentinel tuning settings', details: err.message });
    }
});

router.post('/sentinel/scan', async (_req: Request, res: Response) => {
    try {
        const { getCurrentKillzone, isForexMarketOpen, isFuturesMarketOpen } = await import('../scheduler/killzone-mapper');
        const { discoverUnifiedSetups } = await import('../discovery/unified-discovery');
        const { executePublishRun } = await import('../publish-gate/publish-gate');
        
        const now = new Date();
        if (process.env.NODE_ENV !== 'test') {
            const isForexOpen = isForexMarketOpen(now);
            const isFuturesOpen = isFuturesMarketOpen(now);
            if (!isForexOpen && !isFuturesOpen) {
                return res.status(400).json({ error: 'Cannot scan: Both Forex and Futures markets are currently closed.' });
            } else if (!isForexOpen) {
                return res.status(400).json({ error: 'Cannot scan: The Forex market is currently closed.' });
            } else if (!isFuturesOpen) {
                return res.status(400).json({ error: 'Cannot scan: The Futures market is currently closed.' });
            }
        }

        const kzInfo = getCurrentKillzone(now);
        const runId = `sentinel_manual_${Date.now()}`;
        const { futures, forex } = await discoverUnifiedSetups(kzInfo, runId, 'both', [], 'sentinel_v2');
        const result = await executePublishRun(kzInfo, futures, forex, 'live', 'manual');
        res.json({ success: true, result, runId });
    } catch (err: any) {
        res.status(500).json({ error: 'Sentinel manual scan failed', details: err.message });
    }
});

router.all('/manna-snd/scan', async (req: Request, res: Response) => {
    try {
        const { getCurrentKillzone, isForexMarketOpen, isFuturesMarketOpen } = await import('../scheduler/killzone-mapper');
        const { discoverUnifiedSetups } = await import('../discovery/unified-discovery');
        const { executePublishRun } = await import('../publish-gate/publish-gate');
        
        const now = new Date();
        const force = req.body?.force === true || req.body?.force === 'true' || req.query?.force === 'true';
        const mode = (req.body?.mode || req.query?.mode || 'live') as 'live' | 'dry_run';
        const reqScope = String(req.body?.market || req.query?.market || req.body?.scope || req.query?.scope || 'both').toLowerCase();
        let scope: 'both' | 'futures' | 'forex' = 'both';

        if (reqScope === 'forex') {
            scope = 'forex';
        } else if (reqScope === 'futures') {
            scope = 'futures';
        } else {
            scope = 'both';
        }

        if (process.env.NODE_ENV !== 'test' && !force) {
            const isForexOpen = isForexMarketOpen(now);
            const isFuturesOpen = isFuturesMarketOpen(now);
            if (scope === 'forex' && !isForexOpen) {
                return res.status(400).json({ error: 'Cannot scan Forex: Forex market is currently closed. Use force=true to bypass.' });
            }
            if (scope === 'futures' && !isFuturesOpen) {
                return res.status(400).json({ error: 'Cannot scan Futures: CME Futures market is currently closed. Use force=true to bypass.' });
            }
            if (scope === 'both') {
                if (!isForexOpen && !isFuturesOpen) {
                    return res.status(400).json({ error: 'Cannot scan: Both Forex and Futures markets are currently closed.' });
                } else if (!isForexOpen) {
                    scope = 'futures';
                } else if (!isFuturesOpen) {
                    scope = 'forex';
                }
            }
        }

        const kzInfo = getCurrentKillzone(now) || {
            killzone: 'ny_am' as const,
            name: 'NY AM',
            boundaryET: '08:00',
            boundaryUTC: now.toISOString()
        };
        const runId = `manna_snd_manual_${Date.now()}`;
        const { futures, forex } = await discoverUnifiedSetups(kzInfo, runId, scope, [], 'manna_snd');
        const result = await executePublishRun(kzInfo, futures, forex, 'live', 'manual', scope);
        const enrichedStats = {
            ...result.stats,
            futuresDiscovered: futures.length,
            forexDiscovered: forex.length,
            totalCandidates: futures.length + forex.length
        };
        res.json({ success: true, result: { ...result, stats: enrichedStats }, runId, scope });
    } catch (err: any) {
        res.status(500).json({ error: 'Manna SnD manual scan failed', details: err.message });
    }
});

router.get('/strategies/:id/admin-access', async (req: Request, res: Response) => {
    try {
        const rawId = req.params.id;
        const strategyId = Array.isArray(rawId) ? rawId[0] : rawId;
        const allUsers = await getAllUsers();
        const adminUsers = allUsers.filter(u => u.role === 'admin' || u.role === 'super_admin');
        const allowedEmails = await queries.getAdminStrategyAccess(strategyId);
        
        const roster = adminUsers.map(u => ({
            email: u.email,
            name: u.name,
            role: u.role,
            tier: u.tier,
            granted: allowedEmails.includes(u.email.toLowerCase())
        }));

        res.json({ success: true, strategyId, allowedEmails, roster });
    } catch (err: any) {
        res.status(500).json({ error: 'Failed to fetch admin strategy access', details: err.message });
    }
});

router.post('/strategies/:id/admin-access', async (req: Request, res: Response) => {
    try {
        const rawId = req.params.id;
        const strategyId = Array.isArray(rawId) ? rawId[0] : rawId;
        const { allowedEmails } = req.body || {};
        
        if (!Array.isArray(allowedEmails)) {
            return res.status(400).json({ error: 'allowedEmails must be an array of email strings' });
        }

        await queries.setAdminStrategyAccess(strategyId, allowedEmails);
        const updatedAllowed = await queries.getAdminStrategyAccess(strategyId);
        
        res.json({ success: true, strategyId, allowedEmails: updatedAllowed });
    } catch (err: any) {
        res.status(500).json({ error: 'Failed to update admin strategy access', details: err.message });
    }
});

router.delete('/strategies/:id', async (req: Request, res: Response) => {
  try {
    const rawId = req.params.id;
    const strategyId = Array.isArray(rawId) ? rawId[0] : rawId;

    await queries.deleteStrategy(strategyId);
    const updated = await queries.getStrategySettings('super_admin');
    res.json({ success: true, message: `Strategy ${strategyId} deleted permanently`, strategies: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to delete strategy', details: err.message });
  }
});

// ── 4B. ASSET DISPLAY & TRACKING GOVERNANCE ENDPOINTS ─────────────────────────

router.get('/assets', async (_req: Request, res: Response) => {
  try {
    await outcomeDetector.evaluateAllSetups(true);
    const currentKz = getCurrentKillzone();
    const payload = await dbCache.cached('analytics', `super_admin_assets:${currentKz.killzone}`, 30_000, async () => {
    const [assetSettings, futuresSetups, forexSetups, outcomes] = await Promise.all([
      queries.getAssetSettings(),
      queryDb<any>(`SELECT id, instrument, signal_state, created_at, r_multiple_1, r_multiple_2 FROM edge_setups`),
      queryDb<any>(`SELECT id, instrument, signal_state, created_at, r_multiple_1, r_multiple_2 FROM forex_edge_setups`),
      queryDb<any>(`SELECT setup_id, outcome_type, was_runner, realized_pl FROM outcomes`),
    ]);
    const allSetups = [...futuresSetups, ...forexSetups];
    const setupMap = new Map<string, any>();
    allSetups.forEach(s => setupMap.set(s.id, s));

    const assetStatsMap: Record<string, {
      totalSetups: number;
      activeSetups: number;
      resolvedSetups: number;
      invalidatedSetups: number;
      totalTrades: number;
      wins: number;
      losses: number;
      breakevens: number;
      totalRealizedR: number;
      winRate: number;
      lastSignalAt: string | null;
    }> = {};

    for (const a of assetSettings) {
      assetStatsMap[a.symbol] = {
        totalSetups: 0,
        activeSetups: 0,
        resolvedSetups: 0,
        invalidatedSetups: 0,
        totalTrades: 0,
        wins: 0,
        losses: 0,
        breakevens: 0,
        totalRealizedR: 0,
        winRate: 0,
        lastSignalAt: null
      };
    }

    for (const s of allSetups) {
      const sym = s.instrument;
      if (!assetStatsMap[sym]) {
        assetStatsMap[sym] = {
          totalSetups: 0, activeSetups: 0, resolvedSetups: 0, invalidatedSetups: 0,
          totalTrades: 0, wins: 0, losses: 0, breakevens: 0, totalRealizedR: 0, winRate: 0, lastSignalAt: null
        };
      }
      const st = assetStatsMap[sym];
      st.totalSetups++;
      if (['awaiting_entry', 'active', 'runner'].includes(s.signal_state)) st.activeSetups++;
      else if (s.signal_state === 'resolved') st.resolvedSetups++;
      else if (s.signal_state === 'invalidated') st.invalidatedSetups++;

      if (s.created_at) {
        if (!st.lastSignalAt || new Date(s.created_at).getTime() > new Date(st.lastSignalAt).getTime()) {
          st.lastSignalAt = s.created_at;
        }
      }
    }

    for (const o of outcomes) {
      const parent = setupMap.get(o.setup_id);
      const sym = o.instrument || parent?.instrument;
      if (!sym || !assetStatsMap[sym]) continue;
      const st = assetStatsMap[sym];
      st.totalTrades++;
      const typeStr = String(o.outcome_type || '').toLowerCase();
      const rVal = computeBlendedRealizedR({
        outcomeType: o.outcome_type,
        rMultiple1: parent?.r_multiple_1 || 2.0,
        rMultiple2: parent?.r_multiple_2 || 3.0,
        wasRunner: o.was_runner,
        fallbackR: o.realized_pl
      });
      if (typeStr.includes('tp2') || typeStr.includes('tp1') || typeStr.includes('tp')) {
        st.wins++;
      } else if (typeStr.includes('sl') || typeStr.includes('stop')) {
        st.losses++;
      } else if (typeStr.includes('be') || typeStr.includes('breakeven')) {
        if (o.was_runner) st.wins++;
        else st.breakevens++;
      } else if (rVal > 0) {
        st.wins++;
      } else if (rVal < 0) {
        st.losses++;
      } else {
        st.breakevens++;
      }
      st.totalRealizedR += rVal;
    }

    const assets = assetSettings.map(a => {
      const st = assetStatsMap[a.symbol] || {
        totalSetups: 0, activeSetups: 0, resolvedSetups: 0, invalidatedSetups: 0,
        totalTrades: 0, wins: 0, losses: 0, breakevens: 0, totalRealizedR: 0, winRate: 0, lastSignalAt: null
      };
      const totalResolved = st.wins + st.losses;
      const winRate = totalResolved > 0 ? Number(((st.wins / totalResolved) * 100).toFixed(1)) : 0;
      return {
        ...a,
        stats: {
          ...st,
          winRate,
          totalRealizedR: Number(st.totalRealizedR.toFixed(2))
        }
      };
    });

    const displayedCount = assets.filter(a => a.display_enabled).length;
    const hiddenCount = assets.filter(a => !a.display_enabled).length;
    const activeCurrentSessionCount = assets.filter(a => a.is_active_current_session).length;

    return {
      success: true,
      assets,
      summary: {
        totalAssets: assets.length,
        displayedCount,
        hiddenCount,
        activeCurrentSessionCount,
        currentSession: currentKz.killzone,
        currentSessionName: currentKz.name,
        allTrackingActive: true
      }
    };
    }, { clone: false });

    res.json(payload);
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to fetch asset controls', details: err.message });
  }
});

router.put('/assets/toggle-display', async (req: Request, res: Response) => {
  try {
    const { symbol, display_enabled } = req.body || {};
    if (!symbol || typeof symbol !== 'string') {
      return res.status(400).json({ error: 'Body must contain { symbol: string, display_enabled: boolean }' });
    }
    if (typeof display_enabled !== 'boolean') {
      return res.status(400).json({ error: 'Body must contain { display_enabled: boolean }' });
    }
    const cleanSym = decodeURIComponent(symbol).trim();
    const updated = await queries.setAssetDisplay(cleanSym, display_enabled);
    res.json({ success: true, symbol: cleanSym, display_enabled, assets: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to update asset display setting', details: err.message });
  }
});

router.put('/assets/sessions', async (req: Request, res: Response) => {
  try {
    const { symbol, allowed_sessions } = req.body || {};
    if (!symbol || typeof symbol !== 'string') {
      return res.status(400).json({ error: 'Body must contain { symbol: string, allowed_sessions: string[] }' });
    }
    if (!Array.isArray(allowed_sessions)) {
      return res.status(400).json({ error: 'allowed_sessions must be an array of session names' });
    }
    const cleanSym = decodeURIComponent(symbol).trim();
    const updated = await queries.setAssetSessions(cleanSym, allowed_sessions);
    res.json({ success: true, symbol: cleanSym, allowed_sessions, assets: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to update asset allowed sessions', details: err.message });
  }
});

router.put('/assets/:symbol(*)/sessions', async (req: Request, res: Response) => {
  try {
    const rawSym = req.params.symbol;
    const symbol = decodeURIComponent(Array.isArray(rawSym) ? rawSym[0] : rawSym).trim();
    const { allowed_sessions } = req.body || {};
    if (!Array.isArray(allowed_sessions)) {
      return res.status(400).json({ error: 'allowed_sessions must be an array of session names' });
    }
    const updated = await queries.setAssetSessions(symbol, allowed_sessions);
    res.json({ success: true, symbol, allowed_sessions, assets: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to update asset allowed sessions', details: err.message });
  }
});

router.put('/assets/:symbol(*)/toggle-display', async (req: Request, res: Response) => {
  try {
    const rawSym = req.params.symbol;
    const symbol = decodeURIComponent(Array.isArray(rawSym) ? rawSym[0] : rawSym);
    const { display_enabled } = req.body;
    if (typeof display_enabled !== 'boolean') {
      return res.status(400).json({ error: 'Body must contain { display_enabled: boolean }' });
    }
    const updated = await queries.setAssetDisplay(symbol, display_enabled);
    res.json({ success: true, symbol, display_enabled, assets: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to update asset display setting', details: err.message });
  }
});

router.put('/assets/:symbol/toggle-display', async (req: Request, res: Response) => {
  try {
    const rawSym = req.params.symbol;
    const symbol = decodeURIComponent(Array.isArray(rawSym) ? rawSym[0] : rawSym);
    const { display_enabled } = req.body;
    if (typeof display_enabled !== 'boolean') {
      return res.status(400).json({ error: 'Body must contain { display_enabled: boolean }' });
    }
    const updated = await queries.setAssetDisplay(symbol, display_enabled);
    res.json({ success: true, symbol, display_enabled, assets: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to update asset display setting', details: err.message });
  }
});

router.post('/assets/bulk-toggle', async (req: Request, res: Response) => {
  try {
    const { market, symbols, display_enabled } = req.body;
    if (typeof display_enabled !== 'boolean') {
      return res.status(400).json({ error: 'Body must contain { display_enabled: boolean }' });
    }
    const updated = await queries.bulkSetAssetDisplay({ market, symbols }, display_enabled);
    res.json({ success: true, assets: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to bulk update asset display settings', details: err.message });
  }
});

router.post('/assets/bulk-sessions', async (req: Request, res: Response) => {
  try {
    const { market, symbols, allowed_sessions } = req.body || {};
    if (!Array.isArray(allowed_sessions)) {
      return res.status(400).json({ error: 'Body must contain { allowed_sessions: string[] }' });
    }
    const updated = await queries.bulkSetAssetSessions({ market, symbols }, allowed_sessions);
    res.json({ success: true, assets: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to bulk update asset sessions', details: err.message });
  }
});

router.post('/assets/apply-agreed-matrix', async (req: Request, res: Response) => {
  try {
    const updated = await queries.applyDefaultSessionMatrix();
    res.json({ success: true, message: 'Agreed session matrix applied successfully across all assets.', assets: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to apply agreed session matrix', details: err.message });
  }
});

router.post('/assets', async (req: Request, res: Response) => {
  try {
    const { symbol, market = 'futures', name } = req.body || {};
    if (!symbol || typeof symbol !== 'string') {
      return res.status(400).json({ error: 'Symbol is required' });
    }
    const updated = await queries.registerCustomAsset(symbol, market, name || symbol);
    res.json({ success: true, assets: updated });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to register custom asset', details: err.message });
  }
});

// 5. STRATEGY SUCCESS COMPARISON & LLM DATA EXPORTER ENDPOINTS

async function calculateStrategyComparisonData(filters?: {
  timeframe?: string;
  market?: string;
  session?: string;
  strategyId?: string;
  assetVisibility?: string;
  instrument?: string;
}) {
  if (isTradingSessionActive('both')) {
    await outcomeDetector.evaluateAllSetups(false);
  }

  const cacheKey = `strategy_comparison:${JSON.stringify(filters || {})}`;
  return await dbCache.cached('analytics', cacheKey, 30_000, async () => {
  const registeredStrategies = await queries.getStrategySettings('super_admin');
  const disabledAssets = await queries.getDisabledDisplayAssets();
  const futuresSetups = await queryDb<any>(`SELECT * FROM edge_setups`);
  const forexSetups = await queryDb<any>(`SELECT * FROM forex_edge_setups`);
  const allSetups = [...futuresSetups, ...forexSetups].filter(s => !isWeekendTrade(s));
  const rawOutcomes = await queryDb<any>(`SELECT * FROM outcomes ORDER BY created_at DESC`);
  const setupLookup = new Map<string, any>();
  [...futuresSetups, ...forexSetups].forEach(s => setupLookup.set(s.id, s));
  const outcomes = rawOutcomes.filter(o => {
    const parent = setupLookup.get(o.setup_id);
    return !isWeekendTrade({
      ...o,
      instrument: parent?.instrument,
      market: parent?.market || o.setup_market,
      time_signaled: parent?.created_at,
      time_entered: parent?.entry_triggered_at,
      time_exited: parent?.resolved_at || o.execution_time || o.created_at
    });
  });

  // Apply time filter
  const now = Date.now();
  let minTimeMs = 0;
  if (filters?.timeframe === '24h') minTimeMs = now - 24 * 60 * 60 * 1000;
  else if (filters?.timeframe === '7d') minTimeMs = now - 7 * 24 * 60 * 60 * 1000;
  else if (filters?.timeframe === '30d') minTimeMs = now - 30 * 24 * 60 * 60 * 1000;

  // Base filter (time, market, session, strategy, instrument)
  const baseFilter = (s: any) => {
    if (minTimeMs > 0 && new Date(s.created_at).getTime() < minTimeMs) return false;
    if (filters?.market && filters.market !== 'both' && s.market !== filters.market) return false;
    if (filters?.session && filters.session !== 'all') {
      const kz = (s.killzone_origin || '').toLowerCase().replace(/^kz_/, '');
      const targetKz = filters.session.toLowerCase().replace(/^kz_/, '');
      if (kz !== targetKz) return false;
    }
    if (filters?.strategyId && filters.strategyId !== 'all') {
      const sid = s.strategy_id || 'sentinel_v2';
      if (sid !== filters.strategyId) return false;
    }
    if (filters?.instrument && filters.instrument !== 'all') {
      if (s.instrument !== filters.instrument) return false;
    }
    return true;
  };

  // Scope filter (includes or excludes turned-off assets)
  const filterSetups = (s: any) => {
    if (!baseFilter(s)) return false;
    if (filters?.assetVisibility === 'displayed_only' && disabledAssets.includes(s.instrument)) return false;
    if (filters?.assetVisibility === 'hidden_only' && !disabledAssets.includes(s.instrument)) return false;
    return true;
  };

  const filteredSetups = allSetups.filter(filterSetups);
  const setupMap = new Map<string, any>();
  allSetups.forEach(s => setupMap.set(s.id, s));

  // Compute comparative side-by-side totals (Displayed vs Hidden)
  let displayedTrades = 0, displayedWins = 0, displayedR = 0;
  let hiddenTrades = 0, hiddenWins = 0, hiddenR = 0;

  for (const o of outcomes) {
    if (minTimeMs > 0 && new Date(o.created_at).getTime() < minTimeMs) continue;
    const parentSetup = setupMap.get(o.setup_id);
    if (!parentSetup || !baseFilter(parentSetup)) continue;

    const isDisplayed = !disabledAssets.includes(parentSetup.instrument);
    const typeStr = String(o.outcome_type || '').toLowerCase();
    let isWin = false;
    const rVal = computeBlendedRealizedR({
      outcomeType: o.outcome_type,
      rMultiple1: parentSetup?.r_multiple_1 || 2.0,
      rMultiple2: parentSetup?.r_multiple_2 || 3.0,
      wasRunner: o.was_runner,
      fallbackR: o.realized_pl
    });
    if (typeStr.includes('tp2') || typeStr.includes('tp1') || typeStr.includes('tp') || ((typeStr.includes('be') || typeStr.includes('breakeven')) && o.was_runner)) {
      isWin = true;
    } else if (rVal > 0) {
      isWin = true;
    }

    if (isDisplayed) {
      displayedTrades++;
      if (isWin) displayedWins++;
      displayedR += rVal;
    } else {
      hiddenTrades++;
      if (isWin) hiddenWins++;
      hiddenR += rVal;
    }
  }

  const displayedSummary = {
    totalTrades: displayedTrades,
    wins: displayedWins,
    winRate: displayedTrades > 0 ? Number(((displayedWins / displayedTrades) * 100).toFixed(1)) : 0,
    totalR: Number(displayedR.toFixed(2)),
    expectancyR: displayedTrades > 0 ? Number((displayedR / displayedTrades).toFixed(2)) : 0
  };

  const hiddenSummary = {
    totalTrades: hiddenTrades,
    wins: hiddenWins,
    winRate: hiddenTrades > 0 ? Number(((hiddenWins / hiddenTrades) * 100).toFixed(1)) : 0,
    totalR: Number(hiddenR.toFixed(2)),
    expectancyR: hiddenTrades > 0 ? Number((hiddenR / hiddenTrades).toFixed(2)) : 0
  };

  const filteredOutcomes = outcomes.filter(o => {
    if (minTimeMs > 0 && new Date(o.created_at).getTime() < minTimeMs) return false;
    const parentSetup = setupMap.get(o.setup_id);
    if (parentSetup && !filterSetups(parentSetup)) return false;
    if (filters?.strategyId && filters.strategyId !== 'all') {
      const sid = o.strategy_id || parentSetup?.strategy_id || 'sentinel_v2';
      if (sid !== filters.strategyId) return false;
    }
    return true;
  });

  // Unique list of strategies from registered + existing setups/outcomes
  const stratMap = new Map<string, string>();
  registeredStrategies.forEach(s => stratMap.set(s.id, s.name));
  allSetups.forEach(s => {
    const id = s.strategy_id || 'sentinel_v2';
    if (!stratMap.has(id)) {
      stratMap.set(id, id === 'manna_snd' ? 'Manna SnD' : (id === 'sentinel_v2' || id === 'manna_elite' || id === 'manna_elite_v1_2') ? 'Manna Elite v1.2' : id);
    }
  });

  // Calculate detailed stats per strategy
  const strategyStats: Record<string, any> = {};

  stratMap.forEach((name, id) => {
    strategyStats[id] = {
      strategyId: id,
      strategyName: name,
      totalSignals: 0,
      activeSignals: 0,
      resolvedSignals: 0,
      invalidatedSignals: 0,
      totalTrades: 0,
      wins: 0,
      losses: 0,
      breakevens: 0,
      tp1Hits: 0,
      tp2Hits: 0,
      winRate: 0,
      totalRealizedR: 0,
      expectancyR: 0,
      profitFactor: 0,
      winningRSum: 0,
      losingRSum: 0,
      avgFillDurationMin: 0,
      avgHoldDurationMin: 0,
      marketBreakdown: {
        futures: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, totalR: 0 },
        forex: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, totalR: 0 }
      },
      sessionBreakdown: {
        london: { totalTrades: 0, wins: 0, winRate: 0, totalR: 0 },
        ny_am: { totalTrades: 0, wins: 0, winRate: 0, totalR: 0 },
        ny_pm: { totalTrades: 0, wins: 0, winRate: 0, totalR: 0 },
        asia: { totalTrades: 0, wins: 0, winRate: 0, totalR: 0 }
      },
      convictionDistribution: {
        totalScore: 0,
        count: 0,
        avgConviction: 0,
        highTier: { count: 0, wins: 0, winRate: 0 },
        medTier: { count: 0, wins: 0, winRate: 0 }
      },
      poiTypeDistribution: { FVG: 0, OC: 0, REVERSAL: 0, CONSOLIDATION: 0, OTHER: 0 },
      fillTimeTracker: { totalMs: 0, count: 0 },
      holdTimeTracker: { totalMs: 0, count: 0 }
    };
  });

  // Process setups
  for (const s of filteredSetups) {
    const stratId = s.strategy_id || 'sentinel_v2';
    if (!strategyStats[stratId]) {
      strategyStats[stratId] = {
        strategyId: stratId,
        strategyName: stratId,
        totalSignals: 0, activeSignals: 0, resolvedSignals: 0, invalidatedSignals: 0,
        totalTrades: 0, wins: 0, losses: 0, breakevens: 0, tp1Hits: 0, tp2Hits: 0, winRate: 0,
        totalRealizedR: 0, expectancyR: 0, profitFactor: 0, winningRSum: 0, losingRSum: 0,
        avgFillDurationMin: 0, avgHoldDurationMin: 0,
        marketBreakdown: { futures: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, totalR: 0 }, forex: { totalTrades: 0, wins: 0, losses: 0, winRate: 0, totalR: 0 } },
        sessionBreakdown: { london: { totalTrades: 0, wins: 0, winRate: 0, totalR: 0 }, ny_am: { totalTrades: 0, wins: 0, winRate: 0, totalR: 0 }, ny_pm: { totalTrades: 0, wins: 0, winRate: 0, totalR: 0 }, asia: { totalTrades: 0, wins: 0, winRate: 0, totalR: 0 } },
        convictionDistribution: { totalScore: 0, count: 0, avgConviction: 0, highTier: { count: 0, wins: 0, winRate: 0 }, medTier: { count: 0, wins: 0, winRate: 0 } },
        poiTypeDistribution: { FVG: 0, OC: 0, REVERSAL: 0, CONSOLIDATION: 0, OTHER: 0 },
        fillTimeTracker: { totalMs: 0, count: 0 }, holdTimeTracker: { totalMs: 0, count: 0 }
      };
    }

    const st = strategyStats[stratId];
    st.totalSignals++;
    if (['awaiting_entry', 'active', 'runner'].includes(s.signal_state)) st.activeSignals++;
    else if (s.signal_state === 'resolved') st.resolvedSignals++;
    else if (s.signal_state === 'invalidated') st.invalidatedSignals++;

    if (s.conviction_score !== undefined && s.conviction_score !== null) {
      st.convictionDistribution.totalScore += Number(s.conviction_score);
      st.convictionDistribution.count++;
      if (s.conviction_score >= 85) st.convictionDistribution.highTier.count++;
      else st.convictionDistribution.medTier.count++;
    }

    try {
      const meta = JSON.parse(s.metadata || '{}');
      const poi = (meta.poi_type || 'OTHER').toUpperCase();
      if (st.poiTypeDistribution[poi] !== undefined) st.poiTypeDistribution[poi]++;
      else st.poiTypeDistribution.OTHER++;
    } catch {
      st.poiTypeDistribution.OTHER++;
    }

    if (s.created_at && s.entry_triggered_at) {
      const fillDiff = new Date(s.entry_triggered_at).getTime() - new Date(s.created_at).getTime();
      if (fillDiff > 0) {
        st.fillTimeTracker.totalMs += fillDiff;
        st.fillTimeTracker.count++;
      }
    }

    if (s.entry_triggered_at && s.resolved_at) {
      const holdDiff = new Date(s.resolved_at).getTime() - new Date(s.entry_triggered_at).getTime();
      if (holdDiff > 0) {
        st.holdTimeTracker.totalMs += holdDiff;
        st.holdTimeTracker.count++;
      }
    }
  }

  const tradeLogs: any[] = [];

  for (const o of filteredOutcomes) {
    const setup = setupMap.get(o.setup_id);
    const stratId = o.strategy_id || setup?.strategy_id || 'sentinel_v2';
    const st = strategyStats[stratId];
    if (!st) continue;

    st.totalTrades++;
    const typeStr = String(o.outcome_type || '').toLowerCase();
    const marketKey = (o.setup_market || setup?.market || 'futures').toLowerCase();
    const isFutures = marketKey === 'futures';
    const kzKey = (setup?.killzone_origin || 'london').toLowerCase().replace(/^kz_/, '');

    let rVal = computeBlendedRealizedR({
      outcomeType: o.outcome_type,
      rMultiple1: setup?.r_multiple_1 || 2.0,
      rMultiple2: setup?.r_multiple_2 || 3.0,
      wasRunner: o.was_runner,
      fallbackR: o.realized_pl
    });
    let isWin = false;
    let isLoss = false;
    let isBE = false;

    if (typeStr.includes('tp2')) {
      isWin = true;
      st.wins++;
      st.tp2Hits++;
    } else if (typeStr.includes('tp1') || typeStr.includes('tp')) {
      isWin = true;
      st.wins++;
      st.tp1Hits++;
    } else if (typeStr.includes('sl') || typeStr.includes('stop')) {
      isLoss = true;
      st.losses++;
    } else if (typeStr.includes('be') || typeStr.includes('breakeven')) {
      const meta = (() => { try { return JSON.parse(setup?.metadata || '{}'); } catch { return {}; } })();
      const isRunnerTp1 = Boolean(o.was_runner || setup?.invalidation_reason === 'tp1_hit' || meta?.tp1_hit_at);
      if (isRunnerTp1) {
        isWin = true;
        st.wins++;
        st.tp1Hits++;
        rVal = computeBlendedRealizedR({ outcomeType: 'tp1_hit', rMultiple1: setup?.r_multiple_1 || 2.0, rMultiple2: setup?.r_multiple_2 || 3.0 });
      } else {
        isBE = true;
        st.breakevens++;
        rVal = 0.0;
      }
    } else {
      if (rVal > 0) { isWin = true; st.wins++; }
      else if (rVal < 0) { isLoss = true; st.losses++; }
      else { isBE = true; st.breakevens++; }
    }

    st.totalRealizedR += rVal;
    if (rVal > 0) st.winningRSum += rVal;
    else if (rVal < 0) st.losingRSum += Math.abs(rVal);

    if (setup?.conviction_score !== undefined) {
      if (setup.conviction_score >= 85 && isWin) st.convictionDistribution.highTier.wins++;
      else if (setup.conviction_score < 85 && isWin) st.convictionDistribution.medTier.wins++;
    }

    const mkt = isFutures ? st.marketBreakdown.futures : st.marketBreakdown.forex;
    mkt.totalTrades++;
    if (isWin) mkt.wins++;
    else if (isLoss) mkt.losses++;
    mkt.totalR += rVal;

    if (st.sessionBreakdown[kzKey]) {
      const sess = st.sessionBreakdown[kzKey];
      sess.totalTrades++;
      if (isWin) sess.wins++;
      sess.totalR += rVal;
    }

    tradeLogs.push({
      outcomeId: o.id,
      setupId: o.setup_id,
      strategyId: stratId,
      strategyName: st.strategyName,
      instrument: o.instrument || setup?.instrument || 'N/A',
      market: isFutures ? 'Futures' : 'Forex',
      bias: setup?.bias || 'N/A',
      killzone: setup?.killzone_origin || 'N/A',
      convictionScore: setup?.conviction_score || 0,
      poiType: (() => {
        try { return JSON.parse(setup?.metadata || '{}').poi_type || 'N/A'; } catch { return 'N/A'; }
      })(),
      entryPrice: setup?.entry_price_recorded || setup?.entry_zone_mid || 0,
      entry_price_recorded: setup?.entry_price_recorded || setup?.entry_zone_mid || 0,
      initial_stop: setup?.initial_stop || setup?.stop || 0,
      stopLoss: setup?.stop || 0,
      tp1: setup?.tp1 || 0,
      tp2: setup?.tp2 || 0,
      r_multiple_1: setup?.r_multiple_1 || 2.0,
      r_multiple_2: setup?.r_multiple_2 || 3.0,
      outcomeType: o.outcome_type || 'N/A',
      outcome_type: o.outcome_type || 'N/A',
      realizedR: Number(rVal.toFixed(2)),
      realized_r: Number(rVal.toFixed(2)),
      realized_pl: Number(rVal.toFixed(2)),
      mae: o.mae !== null && o.mae !== undefined ? Number(o.mae) : null,
      mfe: o.mfe !== null && o.mfe !== undefined ? Number(o.mfe) : null,
      highestPrice: o.highest_price || null,
      lowestPrice: o.lowest_price || null,
      createdAt: o.created_at || setup?.created_at || new Date().toISOString()
    });
  }

  const strategyList: any[] = [];

  Object.values(strategyStats).forEach((st: any) => {
    if (st.totalTrades > 0) {
      st.winRate = Number(((st.wins / st.totalTrades) * 100).toFixed(1));
      st.expectancyR = Number((st.totalRealizedR / st.totalTrades).toFixed(2));
      st.profitFactor = st.losingRSum > 0 ? Number((st.winningRSum / st.losingRSum).toFixed(2)) : (st.totalRealizedR > 0 ? 99.9 : 0);
    } else {
      st.winRate = 0;
      st.expectancyR = 0;
      st.profitFactor = 0;
    }

    st.totalRealizedR = Number(st.totalRealizedR.toFixed(2));

    st.avgFillDurationMin = st.fillTimeTracker.count > 0 ? Number((st.fillTimeTracker.totalMs / st.fillTimeTracker.count / 60000).toFixed(1)) : 0;
    st.avgHoldDurationMin = st.holdTimeTracker.count > 0 ? Number((st.holdTimeTracker.totalMs / st.holdTimeTracker.count / 60000).toFixed(1)) : 0;

    if (st.convictionDistribution.count > 0) {
      st.convictionDistribution.avgConviction = Number((st.convictionDistribution.totalScore / st.convictionDistribution.count).toFixed(1));
    }

    if (st.convictionDistribution.highTier.count > 0) {
      st.convictionDistribution.highTier.winRate = Number(((st.convictionDistribution.highTier.wins / st.convictionDistribution.highTier.count) * 100).toFixed(1));
    }
    if (st.convictionDistribution.medTier.count > 0) {
      st.convictionDistribution.medTier.winRate = Number(((st.convictionDistribution.medTier.wins / st.convictionDistribution.medTier.count) * 100).toFixed(1));
    }

    ['futures', 'forex'].forEach(m => {
      const mb = st.marketBreakdown[m];
      if (mb.totalTrades > 0) {
        mb.winRate = Number(((mb.wins / mb.totalTrades) * 100).toFixed(1));
        mb.totalR = Number(mb.totalR.toFixed(2));
      }
    });

    Object.keys(st.sessionBreakdown).forEach(s => {
      const sb = st.sessionBreakdown[s];
      if (sb.totalTrades > 0) {
        sb.winRate = Number(((sb.wins / sb.totalTrades) * 100).toFixed(1));
        sb.totalR = Number(sb.totalR.toFixed(2));
      }
    });

    strategyList.push(st);
  });

  let bestWinRateStrategy = strategyList[0];
  let bestExpectancyStrategy = strategyList[0];
  let totalCombinedR = 0;
  let totalCombinedTrades = 0;

  strategyList.forEach(s => {
    if (s.winRate > (bestWinRateStrategy?.winRate || 0)) bestWinRateStrategy = s;
    if (s.expectancyR > (bestExpectancyStrategy?.expectancyR || 0)) bestExpectancyStrategy = s;
    totalCombinedR += s.totalRealizedR;
    totalCombinedTrades += s.totalTrades;
  });

  return {
    timestamp: new Date().toISOString(),
    filters: filters || { timeframe: 'all', market: 'both', session: 'all' },
    summary: {
      totalStrategiesTracked: strategyList.length,
      totalCombinedTrades,
      totalCombinedR: Number(totalCombinedR.toFixed(2)),
      bestWinRateStrategy: bestWinRateStrategy ? { id: bestWinRateStrategy.strategyId, name: bestWinRateStrategy.strategyName, winRate: bestWinRateStrategy.winRate } : null,
      bestExpectancyStrategy: bestExpectancyStrategy ? { id: bestExpectancyStrategy.strategyId, name: bestExpectancyStrategy.strategyName, expectancyR: bestExpectancyStrategy.expectancyR } : null,
      assetScopeComparison: {
        currentScope: filters?.assetVisibility || 'all',
        displayedAssets: displayedSummary,
        hiddenAssets: hiddenSummary,
        allAssets: {
          totalTrades: displayedTrades + hiddenTrades,
          wins: displayedWins + hiddenWins,
          winRate: (displayedTrades + hiddenTrades) > 0 ? Number((((displayedWins + hiddenWins) / (displayedTrades + hiddenTrades)) * 100).toFixed(1)) : 0,
          totalR: Number((displayedR + hiddenR).toFixed(2)),
          expectancyR: (displayedTrades + hiddenTrades) > 0 ? Number(((displayedR + hiddenR) / (displayedTrades + hiddenTrades)).toFixed(2)) : 0
        }
      }
    },
    strategies: strategyList,
    tradeLogs
  };
  }, { clone: false });
}

router.get('/strategy-analytics/style-comparison', async (req: Request, res: Response) => {
  try {
    const forceSync = req.query.refresh === '1' || req.query.refresh === 'true';
    if (forceSync) {
      await Promise.allSettled([
        getMtfStyleSignals('scalp', 'd1_h4', true),
        getMtfStyleSignals('swing', 'd1_h4', true)
      ]);
    }
    const report = await getTradingStyleComparisonReport();
    return res.json({ success: true, ...report });
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to compute trading style comparison', details: err.message });
  }
});

router.get('/strategy-analytics/comparison', async (req: Request, res: Response) => {
  try {
    const timeframe = (req.query.timeframe || 'all').toString();
    const market = (req.query.market || 'both').toString();
    const session = (req.query.session || 'all').toString();
    const strategyId = (req.query.strategy_id || 'all').toString();
    const assetVisibility = (req.query.asset_visibility || req.query.asset_scope || 'all').toString();
    const instrument = (req.query.instrument || 'all').toString();

    const data = await calculateStrategyComparisonData({ timeframe, market, session, strategyId, assetVisibility, instrument });
    res.json({ success: true, ...data });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to compute strategy comparison data', details: err.message });
  }
});

router.get('/strategy-analytics/export', async (req: Request, res: Response) => {
  try {
    const format = (req.query.format || 'markdown').toString().toLowerCase();
    const timeframe = (req.query.timeframe || 'all').toString();
    const market = (req.query.market || 'both').toString();
    const session = (req.query.session || 'all').toString();
    const strategyId = (req.query.strategy_id || 'all').toString();
    const assetVisibility = (req.query.asset_visibility || req.query.asset_scope || 'all').toString();
    const instrument = (req.query.instrument || 'all').toString();

    const dataset = await calculateStrategyComparisonData({ timeframe, market, session, strategyId, assetVisibility, instrument });

    if (format === 'json') {
      const exportJson = {
        metadata: {
          export_name: "MANNA_EDGE_STRATEGY_PERFORMANCE_DATASET",
          generated_at: dataset.timestamp,
          system_version: "2.0_SENTINEL_PRO",
          filter_applied: dataset.filters
        },
        summary: dataset.summary,
        strategies: dataset.strategies,
        trade_logs: dataset.tradeLogs,
        llm_prompt_templates: getLlmPromptTemplates(dataset)
      };
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="llm_strategy_analysis_${Date.now()}.json"`);
      return res.send(JSON.stringify(exportJson, null, 2));
    }

    if (format === 'csv') {
      let csv = 'OutcomeID,SetupID,StrategyID,StrategyName,Instrument,Market,Bias,Killzone,ConvictionScore,PoiType,EntryPrice,StopLoss,TP1,TP2,OutcomeType,RealizedR,MAE_R,MFE_R,CreatedAt\n';
      dataset.tradeLogs.forEach((t: any) => {
        csv += `"${t.outcomeId}","${t.setupId}","${t.strategyId}","${t.strategyName}","${t.instrument}","${t.market}","${t.bias}","${t.killzone}",${t.convictionScore},"${t.poiType}",${t.entryPrice},${t.stopLoss},${t.tp1},${t.tp2},"${t.outcomeType}",${t.realizedR},${t.mae !== null && t.mae !== undefined ? t.mae : ''},${t.mfe !== null && t.mfe !== undefined ? t.mfe : ''},"${t.createdAt}"\n`;
      });
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="strategy_trade_logs_${Date.now()}.csv"`);
      return res.send(csv);
    }

    let md = `# 🤖 MANNA EDGE — SYSTEMIC STRATEGY PERFORMANCE & TRADE LOG DATASET
> **Generated:** ${dataset.timestamp}  
> **System:** Manna Edge Markets 2.0 Super Admin Intelligence Engine  
> **Filters Applied:** Timeframe: \`${dataset.filters.timeframe}\` | Market: \`${dataset.filters.market}\` | Session: \`${dataset.filters.session}\` | Target Strategy: \`${dataset.filters.strategyId}\`

---

## 📊 EXECUTIVE STRATEGY COMPARISON SUMMARY

| Strategy Name | Strategy ID | Win Rate % | Total Trades | Total Realized R | Expectancy (Avg R) | Profit Factor | Futures Win Rate | Forex Win Rate | Avg Fill (Min) | Avg Hold (Min) |
|---|---|---|---|---|---|---|---|---|---|---|
`;

    dataset.strategies.forEach((s: any) => {
      md += `| **${s.strategyName}** | \`${s.strategyId}\` | **${s.winRate}%** | ${s.totalTrades} | **${s.totalRealizedR}R** | **${s.expectancyR}R** | ${s.profitFactor} | ${s.marketBreakdown.futures.winRate}% (${s.marketBreakdown.futures.totalR}R) | ${s.marketBreakdown.forex.winRate}% (${s.marketBreakdown.forex.totalR}R) | ${s.avgFillDurationMin}m | ${s.avgHoldDurationMin}m |\n`;
    });

    md += `
---

## 🎯 IN-DEPTH STRATEGY PROFILES

`;

    dataset.strategies.forEach((s: any) => {
      md += `### 🟢 Strategy: ${s.strategyName} (\`${s.strategyId}\`)
- **Signal Volume:** ${s.totalSignals} Total Signals (${s.activeSignals} Active, ${s.resolvedSignals} Resolved, ${s.invalidatedSignals} Invalidated)
- **Trade Outcome Breakdown:** ${s.wins} Wins (${s.tp1Hits} TP1 Hits, ${s.tp2Hits} TP2 Hits) | ${s.losses} Losses | ${s.breakevens} Breakevens
- **Conviction Metrics:** Avg Conviction Score: \`${s.convictionDistribution.avgConviction}\` | High Tier (>=85) Win Rate: **${s.convictionDistribution.highTier.winRate}%** | Medium Tier (<85) Win Rate: **${s.convictionDistribution.medTier.winRate}%**
- **Session Breakdown:**
  - **London Killzone:** ${s.sessionBreakdown.london.totalTrades} Trades | Win Rate: **${s.sessionBreakdown.london.winRate}%** | Realized: **${s.sessionBreakdown.london.totalR}R**
  - **NY AM Killzone:** ${s.sessionBreakdown.ny_am.totalTrades} Trades | Win Rate: **${s.sessionBreakdown.ny_am.winRate}%** | Realized: **${s.sessionBreakdown.ny_am.totalR}R**
  - **NY PM Killzone:** ${s.sessionBreakdown.ny_pm.totalTrades} Trades | Win Rate: **${s.sessionBreakdown.ny_pm.winRate}%** | Realized: **${s.sessionBreakdown.ny_pm.totalR}R**
  - **Asian Session:** ${s.sessionBreakdown.asia.totalTrades} Trades | Win Rate: **${s.sessionBreakdown.asia.winRate}%** | Realized: **${s.sessionBreakdown.asia.totalR}R**
- **POI Type Distribution:** FVG: \`${s.poiTypeDistribution.FVG}\` | Order Block (OC): \`${s.poiTypeDistribution.OC}\` | Reversal: \`${s.poiTypeDistribution.REVERSAL}\` | Consolidation: \`${s.poiTypeDistribution.CONSOLIDATION}\`

`;
    });

    md += `
---

## 📋 GRANULAR TRADE LOG DATASET (${dataset.tradeLogs.length} Records)

\`\`\`json
${JSON.stringify(dataset.tradeLogs, null, 2)}
\`\`\`

---

## 🧠 PRE-FORMULATED LLM ANALYSIS PROMPTS
*Copy and paste any of the prompt templates below directly into ChatGPT, Claude, Gemini, or DeepSeek along with this document to perform deep AI strategy diagnostics:*

### 1. ⚔️ Strategy Edge & Comparative Advantage Audit
\`\`\`markdown
You are a quantitative trading strategy auditor. Analyze the attached dataset containing strategy performance metrics and trade logs from Manna Edge Markets 2.0.
1. Compare the mathematical edge between the strategies. Which strategy demonstrates superior risk-adjusted expectancy and why?
2. Identify specific market regimes or POI types where the win rate drops below expected baselines.
3. Provide 3 actionable recommendations to optimize overall system profitability based strictly on empirical trade log evidence.
\`\`\`

### 2. ⏳ Session & Market Regime Sensitivity Analysis
\`\`\`markdown
Analyze the killzone session performance (London vs NY AM vs NY PM vs Asian) and market type (Futures vs Forex) across all strategies in this dataset.
1. Which session provides the highest win rate and expectancy R for each strategy?
2. Are there sessions where trades consistently hit Stop Losses or take too long to fill?
3. Should certain killzone sessions be filtered out or restricted for specific asset classes?
\`\`\`

### 3. 🎯 Risk/Reward & R-Multiple Parameter Optimization
\`\`\`markdown
Review the trade outcomes and R-multiple distributions (TP1 vs TP2 vs Stop Losses) in this strategy dataset.
1. Evaluate whether the TP1 and TP2 targets are mathematically optimal or if trailing stops/scale-out points would yield higher expectancy.
2. Analyze the impact of conviction scores on win rate. Does filtering setups to conviction score >= 85 increase net expectancy without sacrificing trade volume?
\`\`\`

### 4. 🔍 Anomalous Drawdown & Loss Diagnostic
\`\`\`markdown
Focus on all losing trades (SL_HIT) in the trade log table.
1. What patterns, instruments, or POI types account for the highest cluster of losses?
2. Is there evidence of false breakouts during low-liquidity market transitions?
3. Propose a rule-based invalidation filter to eliminate high-risk losing trades before entry.
\`\`\`
`;

    res.setHeader('Content-Type', 'text/markdown');
    res.setHeader('Content-Disposition', `attachment; filename="llm_strategy_analysis_${Date.now()}.md"`);
    return res.send(md);
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to export strategy dataset', details: err.message });
  }
});

function getLlmPromptTemplates(dataset: any) {
  return [
    {
      id: "edge_audit",
      name: "Strategy Edge & Comparative Advantage Audit",
      prompt: `You are a quantitative trading strategy auditor. Analyze the attached dataset containing strategy performance metrics and trade logs from Manna Edge Markets 2.0.\n1. Compare the mathematical edge between the strategies. Which strategy demonstrates superior risk-adjusted expectancy and why?\n2. Identify specific market regimes or POI types where the win rate drops below expected baselines.\n3. Provide 3 actionable recommendations to optimize overall system profitability based strictly on empirical trade log evidence.`
    },
    {
      id: "session_regime",
      name: "Session & Market Regime Sensitivity Analysis",
      prompt: `Analyze the killzone session performance (London vs NY AM vs NY PM vs Asian) and market type (Futures vs Forex) across all strategies in this dataset.\n1. Which session provides the highest win rate and expectancy R for each strategy?\n2. Are there sessions where trades consistently hit Stop Losses or take too long to fill?\n3. Should certain killzone sessions be filtered out or restricted for specific asset classes?`
    },
    {
      id: "r_multiple_optimization",
      name: "Risk/Reward & R-Multiple Parameter Optimization",
      prompt: `Review the trade outcomes and R-multiple distributions (TP1 vs TP2 vs Stop Losses) in this strategy dataset.\n1. Evaluate whether the TP1 and TP2 targets are mathematically optimal or if trailing stops/scale-out points would yield higher expectancy.\n2. Analyze the impact of conviction scores on win rate. Does filtering setups to conviction score >= 85 increase net expectancy without sacrificing trade volume?`
    },
    {
      id: "drawdown_diagnostic",
      name: "Anomalous Drawdown & Loss Diagnostic",
      prompt: `Focus on all losing trades (SL_HIT) in the trade log table.\n1. What patterns, instruments, or POI types account for the highest cluster of losses?\n2. Is there evidence of false breakouts during low-liquidity market transitions?\n3. Propose a rule-based invalidation filter to eliminate high-risk losing trades before entry.`
    }
  ];
}

// ── Notification Feature Toggles (Super Admin Only) ──────────────────────────

/**
 * GET /api/super-admin/notification-settings
 * Returns all Telegram notification toggles and registered markets.
 */
router.get('/notification-settings', async (_req: Request, res: Response) => {
  try {
    const [settings, markets] = await Promise.all([
      queries.getNotificationSettings(),
      queries.getRegisteredMarkets()
    ]);
    res.json({ settings, markets });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch notification settings', details: error?.message || String(error) });
  }
});

/**
 * PUT /api/super-admin/notification-settings/:key
 * Toggle a single Telegram notification feature on or off.
 * Body: { enabled: boolean }
 */
router.put('/notification-settings/:key', async (req: Request, res: Response) => {
  try {
    const key = req.params.key as string;
    const { enabled } = req.body;
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'Body must contain { enabled: boolean }' });
    }
    await queries.setNotificationSetting(key, enabled);
    const [settings, markets] = await Promise.all([
      queries.getNotificationSettings(),
      queries.getRegisteredMarkets()
    ]);
    res.json({ success: true, settings, markets });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to update notification setting', details: error?.message || String(error) });
  }
});

/**
 * POST /api/super-admin/notification-settings/bulk
 * Bulk toggle notification features by market, category, or specific keys.
 * Body: { market?: string, category?: string, keys?: string[], enabled: boolean }
 */
router.post('/notification-settings/bulk', async (req: Request, res: Response) => {
  try {
    const { market, category, keys, enabled } = req.body;
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'Body must contain { enabled: boolean }' });
    }
    const settings = await queries.bulkSetNotificationSettings({ market, category, keys }, enabled);
    const markets = await queries.getRegisteredMarkets();
    res.json({ success: true, settings, markets });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to bulk update notification settings', details: error?.message || String(error) });
  }
});

/**
 * POST /api/super-admin/notification-settings/markets
 * Register a new market dynamically with dedicated stream toggles.
 * Body: { market: string, label?: string }
 */
router.post('/notification-settings/markets', async (req: Request, res: Response) => {
  try {
    const { market, label } = req.body;
    if (!market || typeof market !== 'string') {
      return res.status(400).json({ error: 'Body must contain a valid market string (e.g. crypto)' });
    }
    const result = await queries.registerMarket(market, label);
    res.json({ success: true, ...result });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to register market', details: error?.message || String(error) });
  }
});

/**
 * DELETE /api/super-admin/notification-settings/markets/:market
 * Remove a custom registered market.
 */
router.delete('/notification-settings/markets/:market', async (req: Request, res: Response) => {
  try {
    const market = req.params.market as string;
    const result = await queries.deleteRegisteredMarket(market);
    res.json({ success: true, ...result });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to remove market', details: error?.message || String(error) });
  }
});

// ─── SUPER ADMIN SIGNAL CENTER (UNIFIED TELEGRAM BROADCAST CONTROL ROOM) ─────

router.get('/signal-center/config', async (_req: Request, res: Response) => {
  try {
    const [config, inFlight] = await Promise.all([
      getSignalCenterConfig(true),
      getOpenDispatchedSummary()
    ]);
    const botCfg = telegramBotService.getConfig();
    const previews = {
      sndForex: telegramBotService.buildPreviewMessages('snd', 'forex', config),
      sndFutures: telegramBotService.buildPreviewMessages('snd', 'futures', config),
      efractalForex: telegramBotService.buildPreviewMessages('efractal', 'forex', config),
      efractalFutures: telegramBotService.buildPreviewMessages('efractal', 'futures', config)
    };
    res.json({
      success: true,
      config,
      inFlight,
      instruments: {
        forex: FOREX_INSTRUMENTS,
        futures: FUTURES_INSTRUMENTS
      },
      telegramBot: {
        configured: Boolean(botCfg.botToken && botCfg.chatId),
        enabled: Boolean(botCfg.enabled && botCfg.botToken && botCfg.chatId)
      },
      previews
    });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to load Signal Center configuration', details: error?.message || String(error) });
  }
});

router.put('/signal-center/config', async (req: Request, res: Response) => {
  try {
    const patch = req.body || {};
    const config = await updateSignalCenterConfig(patch);
    const inFlight = await getOpenDispatchedSummary();
    const previews = {
      sndForex: telegramBotService.buildPreviewMessages('snd', 'forex', config),
      sndFutures: telegramBotService.buildPreviewMessages('snd', 'futures', config),
      efractalForex: telegramBotService.buildPreviewMessages('efractal', 'forex', config),
      efractalFutures: telegramBotService.buildPreviewMessages('efractal', 'futures', config)
    };
    res.json({ success: true, config, inFlight, previews });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to update Signal Center configuration', details: error?.message || String(error) });
  }
});

router.get('/signal-center/audit', async (req: Request, res: Response) => {
  try {
    const limit = Math.min(200, Math.max(1, parseInt(String(req.query.limit || '60'), 10) || 60));
    const decision = req.query.decision as 'SENT' | 'SUPPRESSED' | 'FAILED' | undefined;
    const source = req.query.source as string | undefined;
    const entries = await getRecentDispatchAudit({
      limit,
      decision: decision && ['SENT', 'SUPPRESSED', 'FAILED'].includes(decision) ? decision : undefined,
      source: source || undefined
    });
    res.json({ success: true, entries });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to load Signal Center audit log', details: error?.message || String(error) });
  }
});

router.post('/signal-center/preview', async (req: Request, res: Response) => {
  try {
    const current = await getSignalCenterConfig();
    const merged = mergeSignalCenterConfig(current, req.body?.config || {});
    const source = req.body?.source === 'snd' ? 'snd' : 'efractal';
    const market = req.body?.market === 'futures' ? 'futures' : 'forex';
    const preview = telegramBotService.buildPreviewMessages(source, market, merged);
    res.json({ success: true, preview });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to render preview', details: error?.message || String(error) });
  }
});

router.post('/signal-center/test-send', async (req: Request, res: Response) => {
  try {
    const config = await getSignalCenterConfig(true);
    const source = req.body?.source === 'snd' ? 'snd' : 'efractal';
    const market = req.body?.market === 'futures' ? 'futures' : 'forex';
    const messageType = String(req.body?.messageType || 'signal');
    const previews = telegramBotService.buildPreviewMessages(source, market, config);
    const textMap: Record<string, string> = {
      signal: previews.signal,
      tp1Manage: previews.tp1Manage,
      tp2Manage: previews.tp2Manage,
      beManage: previews.beManage,
      slStatus: previews.slStatus,
      beStatus: previews.beStatus
    };
    const text = textMap[messageType] || previews.signal;
    const sent = await telegramBotService.sendMessage(text);
    res.json({
      success: sent,
      sent,
      text,
      message: sent
        ? 'Test message dispatched to Telegram.'
        : 'Telegram bot credentials are not configured on this server.'
    });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to dispatch test message', details: error?.message || String(error) });
  }
});

// ─── SUPER ADMIN SIGNAL-BY-SIGNAL PROCESSING AUDIT PIPELINE ─────────────────

/**
 * POST /api/super-admin/signal-audit/trigger
 * Manually triggers generation of the Signal-by-Signal Audit Report (PDF).
 * Body: { sendTelegram?: boolean, sessionName?: string, customDate?: string }
 */
router.post('/signal-audit/trigger', async (req: Request, res: Response) => {
  try {
    const { sendTelegram, sessionName, customDate } = req.body || {};
    const reportData = await signalAuditService.runScheduledPreScanAudit(
      sessionName || 'manual',
      Boolean(sendTelegram)
    );

    const normalizedReport = {
      ...reportData,
      id: reportData.reportId,
      report_number: reportData.reportNumber,
      signals_count: reportData.signalsCount,
      active_count: reportData.activeCount,
      closed_count: reportData.closedCount,
      pdf_path: reportData.pdfPath,
      telegram_sent: Boolean(sendTelegram),
      download_url: `/api/super-admin/signal-audit/pdf/${reportData.reportId}?download=true`,
      view_url: `/api/super-admin/signal-audit/pdf/${reportData.reportId}`
    };

    res.json({
      success: true,
      report: normalizedReport,
      message: `SND Signal-by-Signal Audit Report #${reportData.reportNumber} compiled successfully (${reportData.signalsCount} signals audited).`
    });
  } catch (error: any) {
    res.status(500).json({
      error: 'Failed to generate signal audit report',
      details: error?.message || String(error)
    });
  }
});

/**
 * GET /api/super-admin/signal-audit/latest
 * Returns the most recent Signal Audit Report metadata and details.
 */
router.get('/signal-audit/latest', async (_req: Request, res: Response) => {
  try {
    const report = await queries.getLatestSignalAuditReport();
    if (!report) {
      return res.json({ success: true, report: null });
    }
    let parsedSummary: any = null;
    try {
      parsedSummary = report.summary_json ? JSON.parse(report.summary_json) : null;
    } catch {}
    res.json({
      success: true,
      report: {
        ...report,
        reportId: report.id,
        reportNumber: report.report_number,
        signalsCount: report.signals_count,
        activeCount: report.active_count,
        closedCount: report.closed_count,
        pdfPath: report.pdf_path,
        summary: parsedSummary,
        download_url: `/api/super-admin/signal-audit/pdf/${report.id}?download=true`,
        view_url: `/api/super-admin/signal-audit/pdf/${report.id}`
      }
    });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch latest audit report', details: error?.message || String(error) });
  }
});

/**
 * GET /api/super-admin/signal-audit/history
 * Returns paginated history of past signal audit reports.
 */
router.get('/signal-audit/history', async (req: Request, res: Response) => {
  try {
    const limit = Number(req.query.limit) || 30;
    const reports = await queries.listSignalAuditReports(limit);
    res.json({ success: true, reports });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch audit report history', details: error?.message || String(error) });
  }
});

/**
 * GET /api/super-admin/signal-audit/pdf/:id
 * Streams the generated PDF file for browser viewing or downloading.
 * Supports ?download=true to force browser download dialog.
 */
router.get('/signal-audit/pdf/:id', async (req: Request, res: Response) => {
  try {
    const reportId = req.params.id as string;
    const report = (reportId === 'latest')
      ? await queries.getLatestSignalAuditReport()
      : await queries.getSignalAuditReportById(reportId);

    if (!report || !report.pdf_path || !fs.existsSync(report.pdf_path)) {
      return res.status(404).json({ error: 'PDF report not found or file missing on disk.' });
    }

    const filename = path.basename(report.pdf_path);
    const forceDownload = req.query.download === 'true' || req.query.download === '1';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${forceDownload ? 'attachment' : 'inline'}; filename="${filename}"`);
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    fs.createReadStream(report.pdf_path).pipe(res);
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to stream PDF report', details: error?.message || String(error) });
  }
});

/**
 * POST /api/super-admin/signal-audit/vps-sync
 * Endpoint to record MT4/MT5/VPS broker ticket execution data or discrepancy notes.
 * Body: { setupId: string, ticketNumber?: string, lots?: number, executedAction?: string, outcomeStatus?: string, rootCauseNotes?: string, vpsTimestamp?: string }
 */
router.post('/signal-audit/vps-sync', async (req: Request, res: Response) => {
  try {
    const { setupId, ticketNumber, lots, executedAction, outcomeStatus, rootCauseNotes, vpsTimestamp } = req.body || {};
    if (!setupId) {
      return res.status(400).json({ error: 'setupId is required for VPS telemetry sync' });
    }

    await queries.upsertVpsTradeSync({
      setup_id: setupId,
      ticket_number: ticketNumber,
      lots: lots ? Number(lots) : undefined,
      executed_action: executedAction,
      outcome_status: outcomeStatus,
      root_cause_notes: rootCauseNotes,
      vps_timestamp: vpsTimestamp || new Date().toISOString()
    });

    res.json({ success: true, message: `VPS telemetry recorded for setup ${setupId}` });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to record VPS telemetry', details: error?.message || String(error) });
  }
});

/**
 * GET /api/super-admin/twelve-data-usage
 * Live API credit usage for Twelve Data (Super Admin only)
 */
router.get('/twelve-data-usage', async (req: Request, res: Response) => {
  try {
    const force = req.query.force === 'true';
    const usage = await getTwelveDataUsage(force);
    if (!usage) {
      return res.status(503).json({ error: 'Unable to fetch Twelve Data usage at this time' });
    }
    res.json({
      success: true,
      usage
    });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch Twelve Data usage', details: error?.message || String(error) });
  }
});

/**
 * GET /api/super-admin/ctrader/status
 * Live IC Markets cTrader Open API connection & token expiry status (Super Admin only)
 */
router.get('/ctrader/status', async (_req: Request, res: Response) => {
  try {
    res.json({
      success: true,
      status: getCtraderStatus(),
    });
  } catch (error: any) {
    res.status(500).json({ error: 'Failed to fetch cTrader status', details: error?.message || String(error) });
  }
});

/**
 * POST /api/super-admin/ctrader/refresh
 * Force an immediate OAuth token refresh and reconnect live (Super Admin only)
 */
router.post('/ctrader/refresh', async (_req: Request, res: Response) => {
  try {
    const result = await forceRefreshCtraderToken();
    res.status(result.success ? 200 : 400).json(result);
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || String(error), status: getCtraderStatus() });
  }
});

/**
 * POST /api/super-admin/ctrader/tokens
 * Zero-deploy Super Admin override: persist new cTrader Access + Refresh tokens to DB and reconnect live
 */
router.post('/ctrader/tokens', async (req: Request, res: Response) => {
  try {
    const { accessToken, refreshToken, expiresIn } = req.body || {};
    if (!accessToken || typeof accessToken !== 'string') {
      return res.status(400).json({ success: false, error: 'accessToken is required' });
    }
    const result = await updateCtraderTokensAndReconnect(
      accessToken,
      typeof refreshToken === 'string' ? refreshToken : '',
      typeof expiresIn === 'number' ? expiresIn : undefined
    );
    res.status(result.success ? 200 : 400).json(result);
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || String(error), status: getCtraderStatus() });
  }
});

// =============================================================================
// ELITE FRACTAL EXCLUSIVE SIGNALS — SuperAdmin only (Strict Isolation)
// =============================================================================

const verifySuperAdmin = (req: Request, res: Response, next: express.NextFunction) => {
  const role = req.headers['x-user-role'] || (req as any).user?.role || req.query.role;
  if (role && role !== 'super_admin') {
    return res.status(403).json({ error: 'Access forbidden: SuperAdmin authorization required for Classified Intel.' });
  }
  next();
};

router.get('/exclusive-signals', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    try {
      const { evaluateEliteFractalOutcomes } = await import('../scheduler/elite-fractal-scanner');
      await evaluateEliteFractalOutcomes(false);
    } catch {}

    const rows = await queryDb<any>(
      `SELECT * FROM superadmin_edge_setups WHERE superseded = 0 AND signal_state IN ('active','runner','awaiting_entry') ORDER BY created_at DESC LIMIT 50`
    );

    // Fetch latest Telegram dispatch audit status for each live signal (Signal Center audit trail)
    const tgStatusBySetupId = new Map<string, { status: 'SENT' | 'SUPPRESSED' | 'FAILED'; reason: string | null; at: string | null }>();
    if (rows.length > 0) {
      try {
        const ids = rows.map((r: any) => String(r.id)).filter(Boolean);
        if (ids.length > 0) {
          const placeholders = ids.map(() => '?').join(',');
          const auditRows = await queryDb<{
            setup_id: string;
            decision: string;
            reason: string;
            created_at: string;
          }>(
            `SELECT setup_id, decision, reason, created_at
             FROM telegram_dispatch_audit
             WHERE event_key = 'notify_new_signal'
               AND setup_id IN (${placeholders})
             ORDER BY created_at DESC`,
            ids
          );
          for (const a of auditRows) {
            if (!a.setup_id || tgStatusBySetupId.has(a.setup_id)) continue;
            const dec = a.decision === 'SENT' || a.decision === 'SUPPRESSED' || a.decision === 'FAILED'
              ? a.decision
              : 'FAILED';
            tgStatusBySetupId.set(a.setup_id, {
              status: dec,
              reason: a.reason || null,
              at: a.created_at || null
            });
          }

          // Fallback: if dispatched record exists without an audit row, treat as SENT
          const dispatchedRows = await queryDb<{ setup_id: string; dispatched_at: string }>(
            `SELECT setup_id, dispatched_at
             FROM telegram_dispatched_signals
             WHERE setup_id IN (${placeholders})`,
            ids
          );
          for (const d of dispatchedRows) {
            if (d.setup_id && !tgStatusBySetupId.has(d.setup_id)) {
              tgStatusBySetupId.set(d.setup_id, {
                status: 'SENT',
                reason: 'Broadcast to Telegram',
                at: d.dispatched_at || null
              });
            }
          }
        }
      } catch {}
    }

    const { getLiveCurrentPrice, getLiveQuoteDetails, prefetchLiveQuotes } = await import('../discovery/yahoo-provider');
    await prefetchLiveQuotes(rows.map((s: any) => s.instrument)).catch(() => {});

    const enriched = await Promise.all(rows.map(async (s: any) => {
      let currentPrice = 0;
      try {
        const quote = await getLiveQuoteDetails(s.instrument);
        currentPrice = quote?.price || await getLiveCurrentPrice(s.instrument) || 0;
      } catch {}

      if (!currentPrice || currentPrice <= 0) {
        currentPrice = s.entry_price_recorded || s.entry_zone_mid;
      }

      const entryPrice = Number(s.entry_price_recorded || s.entry_zone_mid || 0);
      const isLong = s.bias === 'long';

      // Robust risk & initial stop calculation:
      let initialStop = s.initial_stop ? Number(s.initial_stop) : null;
      let stopPrice = Number(s.stop || 0);

      let risk = (initialStop && Math.abs(entryPrice - initialStop) > 0)
        ? Math.abs(entryPrice - initialStop)
        : (stopPrice && Math.abs(entryPrice - stopPrice) > 0)
          ? Math.abs(entryPrice - stopPrice)
          : 0;

      if (risk <= 0 && s.tp1 && Math.abs(entryPrice - Number(s.tp1)) > 0) {
        risk = Math.abs(entryPrice - Number(s.tp1)) / (s.r_multiple_1 || 2.0);
      }

      if (risk <= 0) {
        risk = s.market === 'forex' ? 0.0020 : 10.0;
      }

      if (!initialStop || initialStop === entryPrice) {
        initialStop = isLong
          ? Number((entryPrice - risk).toFixed(s.market === 'forex' ? 5 : 2))
          : Number((entryPrice + risk).toFixed(s.market === 'forex' ? 5 : 2));
      }

      const tp1 = s.tp1
        ? Number(s.tp1)
        : isLong
          ? Number((entryPrice + 2.0 * risk).toFixed(s.market === 'forex' ? 5 : 2))
          : Number((entryPrice - 2.0 * risk).toFixed(s.market === 'forex' ? 5 : 2));

      const tp2 = s.tp2
        ? Number(s.tp2)
        : isLong
          ? Number((entryPrice + (s.r_multiple_2 || 3.0) * risk).toFixed(s.market === 'forex' ? 5 : 2))
          : Number((entryPrice - (s.r_multiple_2 || 3.0) * risk).toFixed(s.market === 'forex' ? 5 : 2));

      let unrealizedR = 0;
      let unrealizedPL = 0;

      // Bidirectional P&L calculation:
      // Long: profit is upward (currentPrice > entryPrice)
      // Short: profit is downward (entryPrice > currentPrice)
      if (risk > 0 && currentPrice > 0) {
        const diff = isLong ? (currentPrice - entryPrice) : (entryPrice - currentPrice);
        unrealizedR = Number((diff / risk).toFixed(2));
        unrealizedPL = Number(diff.toFixed(s.market === 'forex' ? 5 : 2));
      }

      const tgInfo = tgStatusBySetupId.get(String(s.id));
      return {
        ...s,
        current_price: currentPrice,
        unrealizedR,
        unrealizedPL,
        entry_price_recorded: entryPrice,
        initial_stop: initialStop,
        tp1: tp1,
        tp2: tp2,
        tp1_booked_r: s.r_multiple_1 || 2.0,
        mfe_r: s.mfe ? Number(s.mfe) : Math.max(s.r_multiple_1 || 2.0, unrealizedR),
        total_runner_r: Number(((s.r_multiple_1 || 2.0) + Math.max(0, unrealizedR)).toFixed(2)),
        entry_triggered_at: s.entry_triggered_at || s.created_at,
        telegram_status: tgInfo ? tgInfo.status : 'NOT_SENT',
        telegram_reason: tgInfo ? tgInfo.reason : null,
        telegram_at: tgInfo ? tgInfo.at : null
      };
    }));

    const validSignals = enriched.filter(Boolean);
    return res.json({ success: true, signals: validSignals, count: validSignals.length });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/exclusive-signals/history', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const { start_date, end_date, since_reset } = req.query;
    const cacheKey = `ef_history:${since_reset === 'true' ? 'reset' : 'all'}:${start_date || ''}:${end_date || ''}`;

    const payload = await dbCache.cached('exclusive', cacheKey, 60_000, async () => {
      let resetAt: string | null = null;
      try {
        const resetRows = await queryDb<any>(`SELECT value FROM superadmin_strategy_settings WHERE key = 'elite_fractal_reset_at'`);
        if (resetRows.length > 0 && resetRows[0].value) resetAt = resetRows[0].value;
      } catch {}

      let sql = `SELECT id, instrument, market, bias, created_at, killzone_origin, entry_zone_low, entry_zone_high, entry_zone_mid,
                        entry_price_recorded, initial_stop, stop, tp1, tp2, r_multiple_1, r_multiple_2, signal_state, superseded,
                        invalidation_reason, invalidation_detail, entry_triggered_at, conviction_score, strategy_id, strategy_tier,
                        resolved_at, is_breakeven, mae, mfe, duration_min, exit_price, realized_r, exit_reason,
                        spread_at_entry, is_news_window, news_event_name, audit_status, audit_verified_at, metadata
                 FROM superadmin_edge_setups WHERE signal_state IN ('invalidated','resolved','superseded')`;
      const params: any[] = [];

      if (since_reset === 'true' && resetAt) {
        sql += ` AND created_at >= ?`;
        params.push(resetAt);
      }
      if (start_date) {
        sql += ` AND created_at >= ?`;
        params.push(new Date(String(start_date)).toISOString());
      }
      if (end_date) {
        const endIso = new Date(new Date(String(end_date)).getTime() + 86400000).toISOString();
        sql += ` AND created_at <= ?`;
        params.push(endIso);
      }

      sql += ` ORDER BY COALESCE(resolved_at, created_at) DESC LIMIT 100`;

      const rawRows = await queryDb<any>(sql, params);
      const rows = rawRows.filter((s: any) => !isWeekendTrade({
        instrument: s.instrument,
        market: s.market,
        time_signaled: s.created_at,
        time_entered: s.entry_triggered_at,
        time_exited: s.resolved_at || s.created_at
      }));
      return { success: true, signals: rows, resetAt, count: rows.length };
    }, { clone: false });

    return res.json(payload);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/exclusive-signals/outcomes', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const { since_reset, market } = req.query;
    const cacheKey = `ef_outcomes:${since_reset === 'true' ? 'reset' : 'all'}:${market || 'all'}`;

    const payload = await dbCache.cached('exclusive', cacheKey, 60_000, async () => {
      let resetAt: string | null = null;
      try {
        const resetRows = await queryDb<any>(`SELECT value FROM superadmin_strategy_settings WHERE key = 'elite_fractal_reset_at'`);
        if (resetRows.length > 0 && resetRows[0].value) resetAt = resetRows[0].value;
      } catch {}

      let sql = `SELECT id, instrument, market, bias, strategy_id, conviction_score, signal_state,
                        entry_price_recorded, entry_zone_mid, initial_stop, stop, tp1, tp2, r_multiple_1, r_multiple_2,
                        mae, mfe, exit_price, realized_r, exit_reason, invalidation_reason, duration_min,
                        killzone_origin, created_at, entry_triggered_at, resolved_at,
                        spread_at_entry, is_news_window, news_event_name, audit_status, audit_verified_at, metadata
                 FROM superadmin_edge_setups WHERE signal_state IN ('resolved','invalidated')`;
      const params: any[] = [];
      if (since_reset === 'true' && resetAt) {
        sql += ` AND created_at >= ?`;
        params.push(resetAt);
      }
      sql += ` ORDER BY COALESCE(resolved_at, created_at) DESC LIMIT 2500`;

      const rawRows = await queryDb<any>(sql, params);
      const rows = rawRows.filter((s: any) => {
        if (isWeekendTrade({
          instrument: s.instrument,
          market: s.market,
          time_signaled: s.created_at,
          time_entered: s.entry_triggered_at,
          time_exited: s.resolved_at || s.created_at
        })) {
          return false;
        }
        if (!market || market === 'all') return true;
        const isFx = s.market === 'forex' || s.instrument?.includes('/');
        return market === 'forex' ? isFx : !isFx;
      });

      const outcomes = rows.map((s: any) => {
        let meta: any = {};
        try { meta = JSON.parse(s.metadata || '{}'); } catch {}
        const entryPrice = s.entry_price_recorded || s.entry_zone_mid;
        const r1 = Number(s.r_multiple_1 || 2.0);
        const r2 = 3.0;
        const canonicalReason = String(s.invalidation_reason || s.exit_reason || meta.outcome_type || '').toLowerCase();
        const isFlatten = canonicalReason === 'daily_flatten_405' || canonicalReason === 'eod_flatten' || meta.outcome_type === 'daily_flatten_405';
        const isSlHit = !isFlatten && (canonicalReason === 'sl_hit' || canonicalReason.includes('sl') || canonicalReason.includes('stop'));
        const isBeHit = !isFlatten && !isSlHit && (canonicalReason === 'be_hit' || canonicalReason.includes('be') || canonicalReason.includes('breakeven'));
        const isTp2Hit = !isFlatten && !isSlHit && !isBeHit && (canonicalReason === 'tp2_hit' || meta.outcome_type === 'tp2_hit');
        const isTp1Achieved = !isFlatten && !isSlHit && !isBeHit && !isTp2Hit && (canonicalReason === 'tp1_hit' || Boolean(meta.tp1_hit_at) || meta.outcome_type === 'tp1_hit');

        let realizedR: number;
        if (isFlatten && (s.realized_r !== null && s.realized_r !== undefined)) {
          realizedR = Number(s.realized_r);
        } else if (isTp2Hit) {
          realizedR = Number(((0.80 * r1) + (0.20 * r2)).toFixed(2));
        } else if (isTp1Achieved) {
          realizedR = Number((0.80 * r1).toFixed(2));
        } else if (isBeHit) {
          realizedR = 0.0;
        } else if (isSlHit) {
          realizedR = -1.0;
        } else if (s.realized_r !== null && s.realized_r !== undefined) {
          realizedR = Number(s.realized_r);
        } else if (meta.realized_r !== undefined) {
          realizedR = Number(meta.realized_r);
        } else {
          realizedR = -1.0;
        }

        const detectedMarket = s.market || (s.instrument?.includes('/') ? 'forex' : 'futures');

        return {
          id: s.id,
          setup_id: s.id,
          instrument: s.instrument,
          market: detectedMarket,
          bias: s.bias || 'short',
          strategy_id: 'elite_fractal',
          conviction_score: s.conviction_score || 85,
          outcome_type: s.invalidation_reason === 'tp2_hit' ? 'tp2_hit' : isTp1Achieved ? 'tp1_hit' : (s.invalidation_reason || meta.outcome_type || 'resolved'),
          realized_r: realizedR,
          realized_pl: realizedR,
          entry_price: entryPrice,
          entry_price_recorded: entryPrice,
          initial_stop: s.initial_stop || meta.initial_stop || s.stop,
          stop: s.stop,
          tp1: s.tp1,
          tp2: s.tp2,
          r_multiple_1: r1,
          r_multiple_2: r2,
          mae: s.mae !== null && s.mae !== undefined ? Number(s.mae) : (meta.mae_r !== undefined ? Number(meta.mae_r) : null),
          mfe: s.mfe !== null && s.mfe !== undefined ? Number(s.mfe) : (meta.mfe_r !== undefined ? Number(meta.mfe_r) : null),
          execution_price: s.exit_price || meta.exit_price || (realizedR > 0 ? s.tp1 : s.stop),
          execution_time: s.resolved_at || s.created_at,
          time_signaled: s.created_at,
          time_entered: s.entry_triggered_at || s.created_at,
          time_exited: s.resolved_at || s.created_at,
          duration_min: s.duration_min || meta.duration_min,
          holding_duration_min: s.duration_min || meta.duration_min,
          killzone_origin: s.killzone_origin,
          created_at: s.created_at,
          setup_market: detectedMarket,
          invalidation_reason: s.invalidation_reason || meta.outcome_type,
          spread_at_entry: s.spread_at_entry !== null && s.spread_at_entry !== undefined ? Number(s.spread_at_entry) : (meta.spread_at_entry ?? meta.spread_used ?? null),
          is_news_window: Boolean(s.is_news_window || meta.is_news_window),
          news_event_name: s.news_event_name || meta.news_event_name || null,
          audit_status: s.audit_status || meta.audit_status || null,
          audit_verified_at: s.audit_verified_at || meta.audit_verified_at || null,
          trade_id: s.id,
          metadata: s.metadata
        };
      });

      return { success: true, outcomes, resetAt, count: outcomes.length };
    }, { clone: false });

    return res.json(payload);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/exclusive-signals/export', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const startDate = req.query.start_date ? String(req.query.start_date) : null;
    const endDate = req.query.end_date ? String(req.query.end_date) : null;
    const sinceReset = req.query.since_reset === 'true';

    let resetAt: string | null = null;
    try {
      const resetRows = await queryDb<any>(`SELECT value FROM superadmin_strategy_settings WHERE key = 'elite_fractal_reset_at'`);
      if (resetRows.length > 0 && resetRows[0].value) resetAt = resetRows[0].value;
    } catch {}

    let sql = `SELECT * FROM superadmin_edge_setups WHERE 1=1`;
    const params: any[] = [];

    if (sinceReset && resetAt) {
      sql += ` AND created_at >= ?`;
      params.push(resetAt);
    }
    if (startDate) {
      sql += ` AND created_at >= ?`;
      params.push(new Date(startDate).toISOString());
    }
    if (endDate) {
      const endIso = new Date(new Date(endDate).getTime() + 86400000).toISOString();
      sql += ` AND created_at <= ?`;
      params.push(endIso);
    }
    sql += ` ORDER BY created_at DESC LIMIT 2000`;

    const rawExportRows = await queryDb<any>(sql, params);
    const rows = rawExportRows.filter((s: any) => !isWeekendTrade({
      instrument: s.instrument,
      market: s.market,
      time_signaled: s.created_at,
      time_entered: s.entry_triggered_at,
      time_exited: s.resolved_at || s.created_at
    }));

    let csv = 'Trade ID,Instrument,Market,Direction,Killzone,Signal Time (UTC),Entry Time (UTC),Exit Time (UTC),Entry Price,Initial Stop,Final Stop,TP1 (2R),TP2 (3R),Exit Price,Outcome Type,Realized R,MAE (R),MFE (R),Duration (Min),Conviction (%),H1 POI,M15 Level,M1 OCs,Status\n';

    rows.forEach((s: any) => {
      let meta: any = {};
      try { meta = JSON.parse(s.metadata || '{}'); } catch {}
      const entryPrice = s.entry_price_recorded || s.entry_zone_mid || '';
      const exitPrice = s.exit_price || meta.exit_price || '';
      const outcome = s.invalidation_reason || meta.outcome_type || s.signal_state;
      const realizedR = s.realized_r !== null && s.realized_r !== undefined ? s.realized_r : (meta.realized_r !== undefined ? meta.realized_r : '');
      const mae = s.mae !== null && s.mae !== undefined ? s.mae : (meta.mae_r !== undefined ? meta.mae_r : '');
      const mfe = s.mfe !== null && s.mfe !== undefined ? s.mfe : (meta.mfe_r !== undefined ? meta.mfe_r : '');
      const dur = s.duration_min !== null && s.duration_min !== undefined ? s.duration_min : (meta.duration_min !== undefined ? meta.duration_min : '');
      const h1Poi = meta.phases?.h1POIType || '';
      const m15Level = meta.phases?.m15SwingHigh || '';
      const m1Count = meta.phases?.m1OCCount || '';

      csv += `"${s.id}","${s.instrument}","${s.market}","${(s.bias || 'short').toUpperCase()}","${s.killzone_origin || ''}","${s.created_at || ''}","${s.entry_triggered_at || ''}","${s.resolved_at || ''}",${entryPrice},${s.initial_stop || s.stop},${s.stop},${s.tp1},${s.tp2 || ''},${exitPrice},"${outcome}",${realizedR},${mae},${mfe},${dur},${s.conviction_score || ''},"${h1Poi}","${m15Level}","${m1Count}","${s.signal_state}"\n`;
    });

    const filename = `elite_fractal_trades_${Date.now()}.csv`;
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res.send(csv);
  } catch (err: any) {
    return res.status(500).json({ error: 'Failed to export trades CSV', details: err.message });
  }
});

router.post('/exclusive-signals/reset-analytics', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const { action = 'set_baseline' } = req.body || {};
    const now = new Date().toISOString();

    if (action === 'clear_baseline') {
      await queryDb(`DELETE FROM superadmin_strategy_settings WHERE key = 'elite_fractal_reset_at'`);
      return res.json({ success: true, message: 'Analytics baseline cleared. Now calculating all-time metrics.', resetAt: null });
    }

    if (action === 'wipe_test_data' || action === 'reset_all') {
      await queryDb(`DELETE FROM superadmin_edge_setups`);
      await queryDb(`DELETE FROM superadmin_strategy_settings WHERE key = 'elite_fractal_reset_at'`);
      return res.json({ success: true, message: 'All Elite Fractal strategy signals, trades, and analytics have been reset cleanly.', resetAt: null });
    }

    // Default action: set_baseline
    await queryDb(`DELETE FROM superadmin_strategy_settings WHERE key = 'elite_fractal_reset_at'`);
    await queryDb(`INSERT INTO superadmin_strategy_settings (key, value, updated_at) VALUES ('elite_fractal_reset_at', ?, ?)`, [now, now]);

    return res.json({ 
      success: true, 
      message: `Analytics baseline reset successfully to ${now}. All metrics will calculate from this point forward.`,
      resetAt: now 
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/exclusive-signals/state-machine', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const telemetry = Array.from(instrumentStateTelemetry.entries()).map(([_instrument, data]) => ({
      ...data
    }));
    return res.json({
      success: true,
      telemetry,
      phases: DASHBOARD_PHASES,
      totalTracking: telemetry.length,
      byPhase: {
        scanning:    telemetry.filter(t => t.phase === 'SCANNING').length,
        candidate:   telemetry.filter(t => t.phase === 'CANDIDATE').length,
        validated:   telemetry.filter(t => t.phase === 'VALIDATED').length,
        entryReady:  telemetry.filter(t => t.phase === 'ENTRY_READY').length,
        rejected:    telemetry.filter(t => t.phase === 'REJECTED').length
      }
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/exclusive-signals/analytics', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const { scope = 'baseline', market = 'all' } = req.query;
    const cacheKey = `ef_analytics:${scope}:${market}`;

    const payload = await dbCache.cached('exclusive', cacheKey, 60_000, async () => {
    let resetAt: string | null = null;
    try {
      const resetRows = await queryDb<any>(`SELECT value FROM superadmin_strategy_settings WHERE key = 'elite_fractal_reset_at'`);
      if (resetRows.length > 0 && resetRows[0].value) resetAt = resetRows[0].value;
    } catch {}

    let sql = `SELECT id, instrument, market, bias, conviction_score, signal_state, r_multiple_1, r_multiple_2,
                      mae, mfe, realized_r, exit_reason, invalidation_reason, killzone_origin,
                      created_at, entry_triggered_at, resolved_at, metadata
               FROM superadmin_edge_setups`;
    const params: any[] = [];
    if (scope !== 'all_time' && resetAt) {
      sql += ` WHERE created_at >= ?`;
      params.push(resetAt);
    }
    sql += ` ORDER BY created_at DESC LIMIT 2500`;

    const rawAllSignals = await queryDb<any>(sql, params);
    const allSignals = rawAllSignals.filter((s: any) => !isWeekendTrade({
      instrument: s.instrument,
      market: s.market,
      time_signaled: s.created_at,
      time_entered: s.entry_triggered_at,
      time_exited: (s.signal_state === 'resolved' || s.signal_state === 'invalidated')
        ? (s.resolved_at || s.created_at)
        : undefined
    }));

    const isForex = (s: any) => s.market === 'forex' || s.instrument?.includes('/');
    const forexSignals = allSignals.filter(isForex);
    const futuresSignals = allSignals.filter((s: any) => !isForex(s));

    const computeMetrics = (signalsList: any[]) => {
      const active = signalsList.filter((s: any) => ['awaiting_entry', 'active', 'runner'].includes(s.signal_state));
      const closed = signalsList.filter((s: any) => s.signal_state === 'resolved' || s.signal_state === 'invalidated');

      let totalR = 0;
      let grossProfit = 0;
      let grossLoss = 0;
      let winsCount = 0;
      let lossesCount = 0;
      let breakevenCount = 0;
      let totalMae = 0;
      let maeCount = 0;
      let totalMfe = 0;
      let mfeCount = 0;

      closed.forEach((s: any) => {
        let isWin = false;
        let isLoss = false;
        let isBE = false;
        let rVal: number | null = null;

        try {
          const meta = JSON.parse(s.metadata || '{}');
          if (s.mae !== null && s.mae !== undefined) { totalMae += Number(s.mae); maeCount++; }
          else if (meta.mae_r !== undefined) { totalMae += Number(meta.mae_r); maeCount++; }

          if (s.mfe !== null && s.mfe !== undefined) { totalMfe += Number(s.mfe); mfeCount++; }
          else if (meta.mfe_r !== undefined) { totalMfe += Number(meta.mfe_r); mfeCount++; }

          const canonicalReason = String(s.invalidation_reason || s.exit_reason || meta.outcome_type || '').toLowerCase();
          const isFlatten = meta.outcome_type === 'daily_flatten_405' || canonicalReason === 'daily_flatten_405' || canonicalReason === 'eod_flatten';
          const isSlHit = !isFlatten && (canonicalReason === 'sl_hit' || canonicalReason.includes('sl') || canonicalReason.includes('stop'));
          const isBeHit = !isFlatten && !isSlHit && (canonicalReason === 'be_hit' || canonicalReason.includes('be') || canonicalReason.includes('breakeven'));
          const isTp2Hit = !isFlatten && !isSlHit && !isBeHit && (meta.outcome_type === 'tp2_hit' || canonicalReason === 'tp2_hit');
          const isTp1Achieved = !isFlatten && !isSlHit && !isBeHit && !isTp2Hit && (canonicalReason === 'tp1_hit' || Boolean(meta.tp1_hit_at) || meta.outcome_type === 'tp1_hit' || canonicalReason.includes('tp1'));

          const r1 = Number(s.r_multiple_1 || 2.0);
          const r2 = 3.0;

          if (isFlatten && s.realized_r !== null && s.realized_r !== undefined) {
            rVal = Number(s.realized_r);
          } else if (isTp2Hit) {
            rVal = Number(((0.80 * r1) + (0.20 * r2)).toFixed(2));
          } else if (isTp1Achieved) {
            rVal = Number((0.80 * r1).toFixed(2));
          } else if (isBeHit) {
            rVal = 0.0;
          } else if (isSlHit) {
            rVal = -1.0;
          } else if (s.realized_r !== null && s.realized_r !== undefined) {
            rVal = Number(s.realized_r);
          } else if (meta.realized_r !== undefined) {
            rVal = Number(meta.realized_r);
          }
        } catch {}

        if (rVal !== null) {
          totalR += rVal;
          if (rVal > 0) {
            isWin = true;
            grossProfit += rVal;
          } else if (rVal < 0) {
            isLoss = true;
            grossLoss += Math.abs(rVal);
          } else {
            isBE = true;
          }
        }
        // If rVal is null, this setup was cancelled or invalidated prior to entry without an executed fill.
        // It must NOT be counted as a -1.0R loss!

        if (isWin) winsCount++;
        else if (isLoss) lossesCount++;
        else if (isBE) breakevenCount++;
      });

      const evaluatedClosedCount = winsCount + lossesCount;
      const winRate = evaluatedClosedCount > 0 ? ((winsCount / evaluatedClosedCount) * 100).toFixed(1) : null;
      const profitFactor = grossLoss > 0
        ? (grossProfit / grossLoss).toFixed(2)
        : (grossProfit > 0 ? '∞' : null);

      const avgConviction = signalsList.length > 0
        ? (signalsList.reduce((sum: number, s: any) => sum + (s.conviction_score || 0), 0) / signalsList.length).toFixed(1)
        : null;

      const avgRiskReward = signalsList.length > 0
        ? (signalsList.reduce((sum: number, s: any) => sum + (s.r_multiple_1 || 2.0), 0) / signalsList.length).toFixed(2)
        : '2.00';

      const avgMAE = maeCount > 0 ? (totalMae / maeCount).toFixed(2) : null;
      const avgMFE = mfeCount > 0 ? (totalMfe / mfeCount).toFixed(2) : null;

      const byInstrument = signalsList.reduce((acc: any, s: any) => {
        const inst = s.instrument;
        const instMarket = s.market || (s.instrument?.includes('/') ? 'forex' : 'futures');
        if (!acc[inst]) acc[inst] = { total: 0, active: 0, resolved: 0, wins: 0, losses: 0, winRate: null, market: instMarket };
        acc[inst].total++;
        if (['awaiting_entry', 'active', 'runner'].includes(s.signal_state)) acc[inst].active++;
        let isWin = false;
        let isLoss = false;
        try {
          const meta = JSON.parse(s.metadata || '{}');
          const canonicalReason = String(s.invalidation_reason || s.exit_reason || meta.outcome_type || '').toLowerCase();
          const isSlReason = canonicalReason === 'sl_hit' || canonicalReason.includes('sl');
          const isTp1Achieved = !isSlReason && (canonicalReason === 'tp1_hit' || Boolean(meta.tp1_hit_at) || meta.outcome_type === 'tp1_hit');
          const rVal = (s.realized_r !== null && s.realized_r !== undefined) ? Number(s.realized_r) : null;
          if (rVal !== null) {
            if (rVal > 0) isWin = true;
            else if (rVal < 0) isLoss = true;
          } else if (isTp1Achieved || meta.outcome_type === 'tp2_hit' || s.invalidation_reason?.includes('tp')) {
            isWin = true;
          } else if (meta.outcome_type === 'sl_hit' || s.invalidation_reason?.includes('sl')) {
            isLoss = true;
          }
        } catch {}
        if (s.signal_state === 'resolved' || s.signal_state === 'invalidated') {
          acc[inst].resolved++;
          if (isWin) acc[inst].wins++;
          else if (isLoss) acc[inst].losses++;
          const totalClosed = acc[inst].wins + acc[inst].losses;
          if (totalClosed > 0) acc[inst].winRate = ((acc[inst].wins / totalClosed) * 100).toFixed(1);
        }
        return acc;
      }, {});

      return {
        totalSignals: signalsList.length,
        activeSignals: active.length,
        closedSignals: closed.length,
        winsCount,
        lossesCount,
        breakevenCount,
        winRate,
        avgConviction,
        avgRiskReward,
        avgMAE,
        avgMFE,
        totalRMultiple: totalR !== 0 ? totalR.toFixed(2) : '0.00',
        profitFactor,
        byInstrument
      };
    };

    const targetSignals = market === 'forex' ? forexSignals : market === 'futures' ? futuresSignals : allSignals;
    const overallMetrics = computeMetrics(targetSignals);
    const forexMetrics = computeMetrics(forexSignals);
    const futuresMetrics = computeMetrics(futuresSignals);

    const byKillzone = targetSignals.reduce((acc: any, s: any) => {
      const kz = s.killzone_origin || 'unknown';
      if (!acc[kz]) acc[kz] = { total: 0, active: 0, resolved: 0, wins: 0, losses: 0, winRate: null };
      acc[kz].total++;
      if (['awaiting_entry', 'active', 'runner'].includes(s.signal_state)) acc[kz].active++;
      let isWin = false;
      let isLoss = false;
      try {
        const meta = JSON.parse(s.metadata || '{}');
        const rVal = (s.realized_r !== null && s.realized_r !== undefined) ? Number(s.realized_r) : null;
        if (rVal !== null) {
          if (rVal > 0) isWin = true;
          else if (rVal < 0) isLoss = true;
        } else if (meta.outcome_type === 'tp1_hit' || meta.outcome_type === 'tp2_hit' || s.invalidation_reason?.includes('tp')) {
          isWin = true;
        } else if (meta.outcome_type === 'sl_hit' || s.invalidation_reason?.includes('sl')) {
          isLoss = true;
        }
      } catch {}
      if (s.signal_state === 'resolved' || s.signal_state === 'invalidated') {
        acc[kz].resolved++;
        if (isWin) acc[kz].wins++;
        else if (isLoss) acc[kz].losses++;
        const totalClosed = acc[kz].wins + acc[kz].losses;
        if (totalClosed > 0) acc[kz].winRate = ((acc[kz].wins / totalClosed) * 100).toFixed(1);
      }
      return acc;
    }, {});

    const signalTimestamps = targetSignals
      .map((s: any) => s.created_at)
      .filter((t: any): t is string => Boolean(t))
      .sort();
    const dateRange = {
      start: signalTimestamps.length > 0 ? signalTimestamps[0] : null,
      end: signalTimestamps.length > 0 ? signalTimestamps[signalTimestamps.length - 1] : null
    };

    return {
      success: true,
      analytics: {
        ...overallMetrics,
        marketFilter: market,
        byMarket: {
          forex: forexMetrics,
          futures: futuresMetrics
        },
        byKillzone,
        dateRange,
        resetAt,
        scope: resetAt && scope !== 'all_time' ? 'since_reset' : 'all_time',
        strategyId: 'elite_fractal'
      }
    };
    }, { clone: false });

    return res.json(payload);
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/exclusive-signals/scan', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const rawMarket = String(req.body?.market || 'both').toLowerCase();
    const marketFilter: 'both' | 'forex' | 'futures' =
      rawMarket === 'forex' ? 'forex' : rawMarket === 'futures' ? 'futures' : 'both';
    const marketLabel =
      marketFilter === 'forex' ? 'Forex Only' : marketFilter === 'futures' ? 'Futures Only' : 'All Markets';

    const { runEliteFractalScanCycle } = await import('../scheduler/elite-fractal-scanner');
    const result = await runEliteFractalScanCycle(marketFilter);

    let message: string;
    if (result.alreadyInProgress) {
      message = 'An Elite Fractal scan is already in progress — please wait a moment and refresh.';
    } else if (result.skipReason) {
      message = `Elite Fractal scan (${marketLabel}) skipped: ${result.skipReason}.`;
    } else {
      const notes: string[] = [];
      if (result.alreadyActive > 0) notes.push(`${result.alreadyActive} already active`);
      if (result.skippedCooldown > 0) notes.push(`${result.skippedCooldown} in post-stop cooldown`);
      const notesSuffix = notes.length > 0 ? ` (${notes.join(', ')})` : '';
      message = `Elite Fractal scan (${marketLabel}) complete: ${result.created} new signal(s) created from ${result.scanned} instruments scanned${notesSuffix}. Check each card's TG badge or Signal Center Audit Log for Telegram delivery status.`;
    }

    return res.json({
      success: true,
      result: { ...result, marketFilter, runId: `ef_manual_${Date.now()}` },
      message
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message, details: err.stack?.slice(0, 300) });
  }
});

router.get('/exclusive-signals/continuous-scan', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const { getEliteFractalContinuousScanStatus } = await import('../scheduler/elite-fractal-scanner');
    const status = await getEliteFractalContinuousScanStatus();
    return res.json({ success: true, ...status });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.put('/exclusive-signals/continuous-scan', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const { enabled } = req.body || {};
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: '`enabled` (boolean) is required' });
    }
    const { setEliteFractalContinuousScanEnabled, runEliteFractalScanCycle } = await import('../scheduler/elite-fractal-scanner');
    const status = await setEliteFractalContinuousScanEnabled(enabled);

    // When re-enabled, kick off a scan right away instead of waiting for the next 5m tick
    if (enabled) {
      runEliteFractalScanCycle().catch(() => {});
    }

    return res.json({
      success: true,
      ...status,
      message: enabled
        ? 'Elite Fractal continuous scanning enabled (every 5 minutes).'
        : 'Elite Fractal continuous scanning disabled. Open trades will still be tracked to resolution.'
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/exclusive-signals/prop-guards', verifySuperAdmin, async (_req: Request, res: Response) => {
  try {
    const { getEliteFractalPropGuards } = await import('../scheduler/elite-fractal-news');
    const guards = await getEliteFractalPropGuards();
    return res.json({ success: true, ...guards });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.put('/exclusive-signals/prop-guards', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const { newsBlackoutEnabled, newsWindowMinutes, futuresFlattenEnabled } = req.body || {};
    const { setEliteFractalPropGuards } = await import('../scheduler/elite-fractal-news');
    const guards = await setEliteFractalPropGuards({
      ...(typeof newsBlackoutEnabled === 'boolean' ? { newsBlackoutEnabled } : {}),
      ...(typeof futuresFlattenEnabled === 'boolean' ? { futuresFlattenEnabled } : {}),
      ...(typeof newsWindowMinutes === 'number' ? { newsWindowMinutes } : {}),
    });
    return res.json({
      success: true,
      ...guards,
      message: 'Elite Fractal prop-firm execution guards updated.'
    });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/exclusive-signals/:id', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { reason } = req.body || {};
    await queryDb(`UPDATE superadmin_edge_setups SET signal_state='invalidated', superseded=1, invalidation_reason=?, resolved_at=? WHERE id=?`,
      [reason||'manual_dismiss', new Date().toISOString(), id]);
    return res.json({ success: true, id });
  } catch (err: any) {
    return res.status(500).json({ error: err.message });
  }
});

router.get('/edge-finder/rollout', verifySuperAdmin, async (_req: Request, res: Response) => {
  try {
    const { getEdgeFinderRollout } = await import('../edge-finder/edge-finder-service');
    const rollout = await getEdgeFinderRollout();
    return res.json({ success: true, rollout });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/edge-finder/rollout', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const { visibleToAdmins, visibleToTraders } = req.body || {};
    const { updateEdgeFinderRollout } = await import('../edge-finder/edge-finder-service');
    const email = (req.headers['x-user-email'] || 'super_admin').toString().toLowerCase().trim();
    const rollout = await updateEdgeFinderRollout(
      { visibleToAdmins, visibleToTraders },
      email
    );
    try {
      await queryDb(
        `INSERT INTO admin_audit_logs (id, admin_email, admin_role, action, target_user_id, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          crypto.randomUUID(),
          email,
          'super_admin',
          'UPDATE_EDGE_FINDER_ROLLOUT',
          'edge_finder_module',
          JSON.stringify(rollout),
          new Date().toISOString()
        ]
      );
    } catch {
      // ignore if audit schema differs
    }
    return res.json({ success: true, rollout });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ============================================================================
// DAILY PUBLISHED TRADE LEDGER & VERIFIED RECORD WALL GOVERNANCE
// ============================================================================

router.get('/daily-ledger/days', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const limit = Math.min(365, Math.max(1, Number(req.query.limit || 90)));
    const { getDailyLedgerDays } = await import('../analytics/daily-ledger-service');
    const data = await getDailyLedgerDays(limit);
    return res.json({ success: true, ...data });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/daily-ledger/wall-config', verifySuperAdmin, async (_req: Request, res: Response) => {
  try {
    const { getRecordWallGlobalConfig } = await import('../analytics/daily-ledger-service');
    const config = await getRecordWallGlobalConfig();
    return res.json({ success: true, config });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/daily-ledger/wall-config', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const { enabled } = req.body || {};
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ success: false, error: 'enabled boolean is required' });
    }
    const email = (req.headers['x-user-email'] || 'super_admin').toString().toLowerCase().trim();
    const { setRecordWallGlobalConfig } = await import('../analytics/daily-ledger-service');
    const config = await setRecordWallGlobalConfig(enabled, email);
    try {
      await queryDb(
        `INSERT INTO admin_audit_logs (id, admin_email, admin_role, action, target_user_id, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), email, 'super_admin', 'TOGGLE_RECORD_WALL', 'record_wall', JSON.stringify(config), new Date().toISOString()]
      );
    } catch {
      // ignore if audit schema differs
    }
    return res.json({ success: true, config });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/daily-ledger/export', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const { getDailyTradeLedger, formatDailyLedgerCsv } = await import('../analytics/daily-ledger-service');
    const day = req.query.day ? String(req.query.day) : undefined;
    const market = (req.query.market ? String(req.query.market) : 'all') as 'all' | 'futures' | 'forex';
    const style = (req.query.style ? String(req.query.style) : 'all') as 'all' | 'intraday' | 'scalp' | 'swing';
    const status = req.query.status ? String(req.query.status) : 'all';
    const search = req.query.search ? String(req.query.search) : undefined;
    const format = String(req.query.format || 'csv').toLowerCase();

    const ledger = await getDailyTradeLedger({ day, market, style, status, search });
    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="manna-daily-ledger-${ledger.tradingDay}.json"`);
      return res.send(JSON.stringify(ledger, null, 2));
    }

    const csv = formatDailyLedgerCsv(ledger);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="manna-daily-ledger-${ledger.tradingDay}.csv"`);
    return res.send(csv);
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/daily-ledger', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const { getDailyTradeLedger } = await import('../analytics/daily-ledger-service');
    const day = req.query.day ? String(req.query.day) : undefined;
    const market = (req.query.market ? String(req.query.market) : 'all') as 'all' | 'futures' | 'forex';
    const style = (req.query.style ? String(req.query.style) : 'all') as 'all' | 'intraday' | 'scalp' | 'swing';
    const status = req.query.status ? String(req.query.status) : 'all';
    const search = req.query.search ? String(req.query.search) : undefined;

    const ledger = await getDailyTradeLedger({ day, market, style, status, search });
    return res.json({ success: true, ...ledger });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/daily-ledger/publish', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const { day, title, adminNotes } = req.body || {};
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(String(day))) {
      return res.status(400).json({ success: false, error: 'Valid YYYY-MM-DD trading day is required' });
    }
    const email = (req.headers['x-user-email'] || 'super_admin').toString().toLowerCase().trim();
    const { publishDayToRecordWall } = await import('../analytics/daily-ledger-service');
    const result = await publishDayToRecordWall({ day: String(day), adminEmail: email, title, adminNotes });
    try {
      await queryDb(
        `INSERT INTO admin_audit_logs (id, admin_email, admin_role, action, target_user_id, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), email, 'super_admin', 'PUBLISH_RECORD_WALL_DAY', String(day), JSON.stringify({ title, totalPublished: result.summary.totalPublished, realizedR: result.summary.totalRealizedR }), new Date().toISOString()]
      );
    } catch {
      // ignore if audit schema differs
    }
    return res.json({ success: true, ...result });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/daily-ledger/unpublish', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const { day } = req.body || {};
    if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(String(day))) {
      return res.status(400).json({ success: false, error: 'Valid YYYY-MM-DD trading day is required' });
    }
    const email = (req.headers['x-user-email'] || 'super_admin').toString().toLowerCase().trim();
    const { unpublishDayFromRecordWall } = await import('../analytics/daily-ledger-service');
    const publication = await unpublishDayFromRecordWall(String(day), email);
    try {
      await queryDb(
        `INSERT INTO admin_audit_logs (id, admin_email, admin_role, action, target_user_id, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [crypto.randomUUID(), email, 'super_admin', 'UNPUBLISH_RECORD_WALL_DAY', String(day), JSON.stringify(publication), new Date().toISOString()]
      );
    } catch {
      // ignore if audit schema differs
    }
    return res.json({ success: true, publication });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /api/super-admin/calendar-visibility
 * PUT /api/super-admin/calendar-visibility
 * Controls whether Admins and Clients can see the simplified Performance Calendar.
 * Super Admin always has full calendar access. Default: admins=false, clients=false.
 */
router.get('/calendar-visibility', verifySuperAdmin, async (_req: Request, res: Response) => {
  try {
    const rows = await queryDb<{ value: string }>(
      `SELECT value FROM superadmin_strategy_settings WHERE key = 'calendar_visibility_config'`
    ).catch(() => []);
    const defaults = { super_admin: true, admins: false, clients: false };
    if (rows.length > 0 && rows[0].value) {
      try {
        const parsed = JSON.parse(rows[0].value);
        return res.json({
          success: true,
          visibility: {
            super_admin: true,
            admins: Boolean(parsed.admins),
            clients: Boolean(parsed.clients)
          }
        });
      } catch {}
    }
    return res.json({ success: true, visibility: defaults });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/calendar-visibility', verifySuperAdmin, async (req: Request, res: Response) => {
  try {
    const { admins, clients } = req.body || {};
    const nextConfig = {
      super_admin: true,
      admins: Boolean(admins),
      clients: Boolean(clients)
    };
    const now = new Date().toISOString();
    await queryDb(`DELETE FROM superadmin_strategy_settings WHERE key = 'calendar_visibility_config'`);
    await queryDb(
      `INSERT INTO superadmin_strategy_settings (key, value, updated_at) VALUES ('calendar_visibility_config', ?, ?)`,
      [JSON.stringify(nextConfig), now]
    );
    return res.json({ success: true, visibility: nextConfig, updatedAt: now });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

export default router;



import express, { Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { queryDb } from '../db/database';
import * as queries from '../db/queries';
import { findUserByEmail } from '../db/user-store';
import { verifySessionToken } from '../auth/session-auth';
import { getCurrentKillzone } from '../scheduler/killzone-mapper';
import { getLiveCurrentPrice, prefetchLiveQuotes, getLiveFeedSource } from '../discovery/yahoo-provider';
import { FOREX_INSTRUMENTS, FUTURES_INSTRUMENTS } from '../discovery/mock-data';
import { telegramBotService } from '../notifications/telegram-bot';
import type { Bias, EdgeSetup } from '../discovery/types';

const router = express.Router();

const EXTRA_LIVE_FOREX = ['XAU/USD', 'USD/CHF', 'NZD/USD'];

export function getTradingDayET(date: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

interface AdminRequester {
  email: string;
  name: string;
  role: 'admin' | 'super_admin';
}

async function resolveAdminRequester(req: Request): Promise<AdminRequester | null> {
  // 1. Signed Bearer token (primary trusted source)
  const authHeader = String(req.headers['authorization'] || '');
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    const payload = verifySessionToken(token);
    if (payload && (payload.role === 'admin' || payload.role === 'super_admin')) {
      const profile = await findUserByEmail(payload.email).catch(() => null);
      return {
        email: payload.email,
        name: profile?.name || payload.email.split('@')[0],
        role: payload.role as 'admin' | 'super_admin',
      };
    }
  }

  // 2. Fallback to verified user record by email header/body/query
  const rawEmail = String(
    req.headers['x-user-email'] ||
      req.body?.admin_email ||
      req.query?.email ||
      ''
  )
    .trim()
    .toLowerCase();

  const headerRole = String(req.headers['x-admin-role'] || req.headers['x-user-role'] || '')
    .trim()
    .toLowerCase();

  if (rawEmail) {
    const profile = await findUserByEmail(rawEmail).catch(() => null);
    if (profile) {
      if (profile.role === 'admin' || profile.role === 'super_admin') {
        return {
          email: profile.email,
          name: profile.name || profile.email.split('@')[0],
          role: profile.role,
        };
      }
      // Explicitly a non-admin trader in DB — deny
      return null;
    }

    // Local/demo admin session without DB row
    if (headerRole === 'admin' || headerRole === 'super_admin') {
      return {
        email: rawEmail,
        name: String(req.headers['x-user-name'] || req.body?.coach_name || 'Manna Coach'),
        role: headerRole as 'admin' | 'super_admin',
      };
    }
  }

  return null;
}

interface CoachPickRow {
  id: string;
  setup_id: string;
  setup_market: string;
  instrument: string;
  bias: string;
  source: string;
  coach_note: string | null;
  picked_by_email: string;
  picked_by_name: string | null;
  pick_day: string;
  created_at: string;
}

let coachPicksTableReady = false;
async function ensureCoachPicksTable(): Promise<void> {
  if (coachPicksTableReady) return;
  try {
    await queryDb(`
      CREATE TABLE IF NOT EXISTS coach_picks (
        id TEXT PRIMARY KEY,
        setup_id TEXT NOT NULL,
        setup_market TEXT NOT NULL DEFAULT 'futures',
        instrument TEXT NOT NULL,
        bias TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'selected_card',
        coach_note TEXT,
        picked_by_email TEXT NOT NULL,
        picked_by_name TEXT,
        pick_day TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(setup_id, pick_day)
      )
    `);
    await queryDb(`CREATE INDEX IF NOT EXISTS idx_coach_picks_day ON coach_picks(pick_day, created_at DESC)`).catch(() => {});
    coachPicksTableReady = true;
  } catch {
    // Table may already exist via schema/init
  }
}

function getSupportedInstrumentsCatalog() {
  const forexSet = new Set<string>([...FOREX_INSTRUMENTS, ...EXTRA_LIVE_FOREX]);
  return {
    futures: [...FUTURES_INSTRUMENTS],
    forex: Array.from(forexSet),
  };
}

function inferMarket(instrument: string, explicitMarket?: string): 'futures' | 'forex' {
  if (explicitMarket === 'forex' || explicitMarket === 'futures') return explicitMarket;
  return instrument.includes('/') ? 'forex' : 'futures';
}

function getDefaultZoneHalfWidth(instrument: string, risk: number): number {
  const upper = instrument.toUpperCase();
  if (upper.includes('/')) {
    if (upper.includes('XAU')) return Math.min(risk * 0.08, 0.5);
    if (upper.includes('JPY')) return Math.min(risk * 0.08, 0.02);
    return Math.min(risk * 0.08, 0.0002);
  }
  return Math.min(risk * 0.08, 1.0);
}

// GET /api/coach-picks — Today's trading-day Coaches Picks enriched with live setup & quote data
router.get('/', async (_req: Request, res: Response) => {
  try {
    await ensureCoachPicksTable();
    const tradingDay = getTradingDayET();
    const rows = await queryDb<CoachPickRow>(
      `SELECT * FROM coach_picks WHERE pick_day = ? ORDER BY created_at DESC`,
      [tradingDay]
    );

    const uniqueInstruments = Array.from(new Set(rows.map((r) => r.instrument).filter(Boolean)));
    if (uniqueInstruments.length > 0) {
      await prefetchLiveQuotes(uniqueInstruments).catch(() => {});
    }

    const enrichedPicks = await Promise.all(
      rows.map(async (row) => {
        const setup = await queries.getSetupById(row.setup_id, row.setup_market || 'futures').catch(() => undefined);
        const currentPrice = await getLiveCurrentPrice(setup?.instrument || row.instrument).catch(() => 0);

        let enrichedSetup: any = null;
        if (setup) {
          const entryPrice = setup.entry_price_recorded || setup.entry_zone_mid;
          const initialStop = setup.initial_stop || setup.stop;
          const risk = Math.abs(entryPrice - initialStop);
          let unrealizedR: number | undefined;
          if (setup.signal_state === 'active' && currentPrice > 0 && risk > 0) {
            const diff = setup.bias === 'long' ? currentPrice - entryPrice : entryPrice - currentPrice;
            unrealizedR = Number((diff / risk).toFixed(2));
          }
          const instName = setup?.instrument || row.instrument;
          enrichedSetup = {
            ...setup,
            current_price: currentPrice,
            feed_source: getLiveFeedSource(instName),
            unrealizedR,
          };
        }

        return {
          ...row,
          setup: enrichedSetup,
          current_price: currentPrice,
          feed_source: getLiveFeedSource(setup?.instrument || row.instrument),
        };
      })
    );

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      success: true,
      tradingDay,
      picks: enrichedPicks,
      supportedInstruments: getSupportedInstrumentsCatalog(),
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to load Coaches Picks',
      details: error instanceof Error ? error.message : String(error),
    });
  }
});

// POST /api/coach-picks — Add or update an existing signal card in today's Coaches Picks (Admin / Super Admin)
router.post('/', async (req: Request, res: Response) => {
  try {
    const admin = await resolveAdminRequester(req);
    if (!admin) {
      return res.status(403).json({ success: false, error: 'Admin access required to curate Coaches Picks.' });
    }

    await ensureCoachPicksTable();
    const { setup_id, market, coach_note } = req.body || {};
    if (!setup_id || typeof setup_id !== 'string') {
      return res.status(400).json({ success: false, error: 'setup_id is required.' });
    }

    const targetMarket = market === 'forex' ? 'forex' : 'futures';
    const setup = await queries.getSetupById(setup_id, targetMarket);
    if (!setup) {
      return res.status(404).json({ success: false, error: 'Signal setup not found.' });
    }

    const tradingDay = getTradingDayET();
    const now = new Date().toISOString();
    const cleanNote = typeof coach_note === 'string' ? coach_note.trim().slice(0, 280) : null;
    const pickId = `cp_${uuidv4().slice(0, 12)}`;

    await queryDb(
      `INSERT INTO coach_picks (id, setup_id, setup_market, instrument, bias, source, coach_note, picked_by_email, picked_by_name, pick_day, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (setup_id, pick_day) DO UPDATE SET
         coach_note = COALESCE(excluded.coach_note, coach_picks.coach_note),
         picked_by_email = excluded.picked_by_email,
         picked_by_name = excluded.picked_by_name`,
      [
        pickId,
        setup.id,
        setup.market || targetMarket,
        setup.instrument,
        setup.bias || 'long',
        setup.strategy_id === 'coach_live' ? 'coach_live' : 'selected_card',
        cleanNote,
        admin.email,
        admin.name,
        tradingDay,
        now,
      ]
    );

    const rows = await queryDb<CoachPickRow>(
      `SELECT * FROM coach_picks WHERE setup_id = ? AND pick_day = ?`,
      [setup.id, tradingDay]
    );

    res.json({
      success: true,
      tradingDay,
      pick: rows[0] || null,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to save Coach Pick',
      details: error instanceof Error ? error.message : String(error),
    });
  }
});

// PATCH /api/coach-picks/:setupId — Update note on a Coach Pick for today
router.patch('/:setupId', async (req: Request, res: Response) => {
  try {
    const admin = await resolveAdminRequester(req);
    if (!admin) {
      return res.status(403).json({ success: false, error: 'Admin access required.' });
    }

    await ensureCoachPicksTable();
    const setupId = decodeURIComponent(String(req.params.setupId || ''));
    const cleanNote = typeof req.body?.coach_note === 'string' ? req.body.coach_note.trim().slice(0, 280) : '';
    const tradingDay = getTradingDayET();

    await queryDb(
      `UPDATE coach_picks SET coach_note = ? WHERE (setup_id = ? OR id = ?) AND pick_day = ?`,
      [cleanNote || null, setupId, setupId, tradingDay]
    );

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to update Coach Pick note',
      details: error instanceof Error ? error.message : String(error),
    });
  }
});

// DELETE /api/coach-picks/:setupId — Remove a single Coach Pick from today's list
router.delete('/:setupId', async (req: Request, res: Response) => {
  try {
    const admin = await resolveAdminRequester(req);
    if (!admin) {
      return res.status(403).json({ success: false, error: 'Admin access required.' });
    }

    await ensureCoachPicksTable();
    const setupId = decodeURIComponent(String(req.params.setupId || ''));
    const tradingDay = getTradingDayET();

    await queryDb(
      `DELETE FROM coach_picks WHERE (setup_id = ? OR id = ?) AND pick_day = ?`,
      [setupId, setupId, tradingDay]
    );

    res.json({ success: true, removed: setupId, tradingDay });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to remove Coach Pick',
      details: error instanceof Error ? error.message : String(error),
    });
  }
});

// DELETE /api/coach-picks — Clear all Coaches Picks for today
router.delete('/', async (req: Request, res: Response) => {
  try {
    const admin = await resolveAdminRequester(req);
    if (!admin) {
      return res.status(403).json({ success: false, error: 'Admin access required.' });
    }

    await ensureCoachPicksTable();
    const tradingDay = getTradingDayET();
    await queryDb(`DELETE FROM coach_picks WHERE pick_day = ?`, [tradingDay]);

    res.json({ success: true, cleared: true, tradingDay });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to clear Coaches Picks',
      details: error instanceof Error ? error.message : String(error),
    });
  }
});

// POST /api/coach-picks/live-signal — Admin creates a Live Signal directly from the Chart -> pushes to Signal Cards + Coaches Picks
router.post('/live-signal', async (req: Request, res: Response) => {
  try {
    const admin = await resolveAdminRequester(req);
    if (!admin) {
      return res.status(403).json({ success: false, error: 'Admin access required to publish Live Signals.' });
    }

    await ensureCoachPicksTable();

    const {
      instrument: rawInstrument,
      market: rawMarket,
      bias: rawBias,
      entry_price,
      entry_zone_low,
      entry_zone_high,
      stop: rawStop,
      tp1: rawTp1,
      tp2: rawTp2,
      timeframe = '15m',
      order_type = 'limit',
      coach_note = '',
      send_telegram = false,
    } = req.body || {};

    const instrument = typeof rawInstrument === 'string' ? rawInstrument.trim().toUpperCase() : '';
    if (!instrument) {
      return res.status(400).json({ success: false, error: 'Instrument is required.' });
    }

    const bias: Bias = String(rawBias || '').toLowerCase() === 'short' ? 'short' : 'long';
    const entryMid = Number(entry_price);
    const stop = Number(rawStop);
    const tp1 = Number(rawTp1);
    const tp2 = rawTp2 !== undefined && rawTp2 !== null && rawTp2 !== '' ? Number(rawTp2) : undefined;

    if (!Number.isFinite(entryMid) || !Number.isFinite(stop) || !Number.isFinite(tp1) || entryMid <= 0 || stop <= 0 || tp1 <= 0) {
      return res.status(400).json({ success: false, error: 'Valid positive Entry, Stop Loss, and TP1 prices are required.' });
    }

    if (bias === 'long') {
      if (!(stop < entryMid && tp1 > entryMid)) {
        return res.status(400).json({ success: false, error: 'For a LONG signal, Stop Loss must be below Entry and TP1 must be above Entry.' });
      }
      if (tp2 !== undefined && (!Number.isFinite(tp2) || tp2 <= tp1)) {
        return res.status(400).json({ success: false, error: 'For a LONG signal, TP2 must be above TP1.' });
      }
    } else {
      if (!(stop > entryMid && tp1 < entryMid)) {
        return res.status(400).json({ success: false, error: 'For a SHORT signal, Stop Loss must be above Entry and TP1 must be below Entry.' });
      }
      if (tp2 !== undefined && (!Number.isFinite(tp2) || tp2 >= tp1)) {
        return res.status(400).json({ success: false, error: 'For a SHORT signal, TP2 must be below TP1.' });
      }
    }

    const risk = Math.abs(entryMid - stop);
    if (risk <= 0) {
      return res.status(400).json({ success: false, error: 'Entry and Stop Loss cannot be identical.' });
    }

    const halfWidth = getDefaultZoneHalfWidth(instrument, risk);
    const parsedLow = Number(entry_zone_low);
    const parsedHigh = Number(entry_zone_high);
    const zoneLow = Number.isFinite(parsedLow) && parsedLow > 0 ? Math.min(parsedLow, entryMid) : Number((entryMid - halfWidth).toFixed(5));
    const zoneHigh = Number.isFinite(parsedHigh) && parsedHigh > 0 ? Math.max(parsedHigh, entryMid) : Number((entryMid + halfWidth).toFixed(5));

    const r1 = Number((Math.abs(tp1 - entryMid) / risk).toFixed(2));
    const r2 = tp2 !== undefined ? Number((Math.abs(tp2 - entryMid) / risk).toFixed(2)) : undefined;

    const targetMarket = inferMarket(instrument, rawMarket);
    const now = new Date().toISOString();
    const tradingDay = getTradingDayET();
    const kz = getCurrentKillzone();
    const killzoneOrigin = kz?.killzone || 'ny_am';
    const isMarketOrder = String(order_type).toLowerCase() === 'market';
    const cleanNote = typeof coach_note === 'string' ? coach_note.trim().slice(0, 280) : '';

    const setupId = `coach_${Date.now()}_${uuidv4().slice(0, 6)}`;
    const metadataObj = {
      source: 'coach_live',
      engine: 'coach_live',
      coach_name: admin.name,
      coach_email: admin.email,
      coach_note: cleanNote || undefined,
      entry_timeframe: String(timeframe || '15m'),
      order_type: isMarketOrder ? 'MARKET' : 'LIMIT',
      trading_style: 'INTRADAY',
      published_from: 'live_chart_terminal',
    };

    const newSetup: EdgeSetup = {
      id: setupId,
      instrument,
      market: targetMarket,
      created_at: now,
      created_by_run: `coach_live_${tradingDay}`,
      killzone_origin: killzoneOrigin,
      killzone_origin_at: now,
      bias,
      entry_zone_low: zoneLow,
      entry_zone_high: zoneHigh,
      entry_zone_mid: entryMid,
      entry_price_recorded: isMarketOrder ? entryMid : undefined,
      entry_price_executed: isMarketOrder ? entryMid : undefined,
      stop,
      initial_stop: stop,
      tp1,
      tp2,
      r_multiple_1: r1,
      r_multiple_2: r2,
      signal_state: isMarketOrder ? 'active' : 'awaiting_entry',
      superseded: 0,
      entry_triggered_at: isMarketOrder ? now : undefined,
      is_breakeven: 0,
      tradable: 1,
      conviction_score: 95,
      liquidity_score: 95,
      strategy_id: 'coach_live',
      strategy_tier: 'elite',
      metadata: JSON.stringify(metadataObj),
    };

    // 1. Save to main signal table so it immediately appears as a Dashboard Signal Card + gets tracked live
    await queries.insertSetup(newSetup, targetMarket);

    // 2. Automatically pin to today's Coaches Picks
    const pickId = `cp_${uuidv4().slice(0, 12)}`;
    await queryDb(
      `INSERT INTO coach_picks (id, setup_id, setup_market, instrument, bias, source, coach_note, picked_by_email, picked_by_name, pick_day, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (setup_id, pick_day) DO UPDATE SET
         coach_note = excluded.coach_note,
         source = 'coach_live'`,
      [
        pickId,
        newSetup.id,
        targetMarket,
        instrument,
        bias,
        'coach_live',
        cleanNote || null,
        admin.email,
        admin.name,
        tradingDay,
        now,
      ]
    );

    // 3. Optional Telegram broadcast (OFF by default unless toggled ON in publish drawer)
    let telegramSent = false;
    let telegramError: string | undefined;
    if (Boolean(send_telegram)) {
      try {
        const formatted = telegramBotService.formatSignal(newSetup as any);
        const coachHeader = `🎙️ <b>COACH LIVE SIGNAL</b>${admin.name ? ` · ${admin.name}` : ''}\n${cleanNote ? `📝 <i>${cleanNote}</i>\n\n` : '\n'}`;
        await telegramBotService.sendMessage(`${coachHeader}${formatted}`);
        telegramSent = true;
      } catch (tgErr: any) {
        telegramError = tgErr?.message || String(tgErr);
      }
    }

    const pickRows = await queryDb<CoachPickRow>(
      `SELECT * FROM coach_picks WHERE setup_id = ? AND pick_day = ?`,
      [newSetup.id, tradingDay]
    );

    res.status(201).json({
      success: true,
      tradingDay,
      setup: newSetup,
      pick: pickRows[0] || null,
      telegramSent,
      telegramError,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Failed to publish Coach Live Signal',
      details: error instanceof Error ? error.message : String(error),
    });
  }
});

export default router;

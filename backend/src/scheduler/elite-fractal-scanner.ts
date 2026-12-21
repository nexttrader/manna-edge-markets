import cron = require('node-cron');
import { strategyRegistry } from '../discovery/strategies/strategy-registry';
import { getUnifiedMarketBiases } from '../discovery/bias-engine';
import { FUTURES_INSTRUMENTS, FOREX_INSTRUMENTS } from '../discovery/mock-data';
import { mapTimestampToKillzone, isTradingSessionActive } from './killzone-mapper';
import { queryDb } from '../db/database';
import { createLogger } from '../telemetry/logger';
import { getLiveQuoteDetails, getLiveCurrentPrice, getLiveCandles, prefetchLiveQuotes } from '../discovery/yahoo-provider';
import { getInstrumentSpread, deriveBidAsk } from '../discovery/spread-helper';
import { calculateTradeExcursion } from '../analytics/candle-excursion-service';
import { getSignalCenterConfig } from '../notifications/signal-center-store';
import { eliteFractalEvents } from '../notifications/signal-events';
import {
  checkTier1NewsWindow,
  isFuturesDailyFlattenWindow,
  getEliteFractalPropGuards,
} from './elite-fractal-news';

export { eliteFractalEvents };

const logger = createLogger('EliteFractalScanner');

let scanTask: cron.ScheduledTask | null = null;
let outcomeInterval: NodeJS.Timeout | null = null;
let isRunning = false;
let isEvaluatingOutcomes = false;
let lastOutcomeEvaluatedAt = 0;
const OUTCOME_EVAL_THROTTLE_MS = 25_000;

// =============================================================================
// CONTINUOUS SCAN ON/OFF SWITCH (persisted in superadmin_strategy_settings)
// =============================================================================
const CONTINUOUS_SCAN_SETTING_KEY = 'elite_fractal_continuous_scan_enabled';
let continuousScanEnabled = true; // Default ON when no setting has been saved
let continuousScanSettingLoaded = false;
let continuousScanUpdatedAt: string | null = null;

/**
 * Returns whether the continuous (automatic 5m) Elite Fractal scan is enabled.
 * The value is loaded once from the DB and then cached in memory.
 * Manual scans (POST /exclusive-signals/scan) are NOT affected by this flag.
 */
export async function isEliteFractalContinuousScanEnabled(): Promise<boolean> {
  if (!continuousScanSettingLoaded) {
    try {
      const rows = await queryDb<{ value: string; updated_at: string | null }>(
        `SELECT value, updated_at FROM superadmin_strategy_settings WHERE key = ?`,
        [CONTINUOUS_SCAN_SETTING_KEY]
      );
      if (rows && rows.length > 0) {
        continuousScanEnabled = rows[0].value !== 'false';
        continuousScanUpdatedAt = rows[0].updated_at || null;
      }
      continuousScanSettingLoaded = true;
    } catch (err: any) {
      logger.warn({ err: err.message }, 'EliteFractal: Could not load continuous scan setting — defaulting to current value');
    }
  }
  return continuousScanEnabled;
}

export async function getEliteFractalContinuousScanStatus(): Promise<{ enabled: boolean; updatedAt: string | null }> {
  const enabled = await isEliteFractalContinuousScanEnabled();
  return { enabled, updatedAt: continuousScanUpdatedAt };
}

/**
 * Turn the continuous Elite Fractal scan on or off and persist the choice.
 * Outcome tracking for already-open trades keeps running either way so
 * existing positions still resolve (TP / SL / BE) correctly.
 */
export async function setEliteFractalContinuousScanEnabled(enabled: boolean): Promise<{ enabled: boolean; updatedAt: string }> {
  const now = new Date().toISOString();
  await queryDb(`DELETE FROM superadmin_strategy_settings WHERE key = ?`, [CONTINUOUS_SCAN_SETTING_KEY]);
  await queryDb(
    `INSERT INTO superadmin_strategy_settings (key, value, updated_at) VALUES (?, ?, ?)`,
    [CONTINUOUS_SCAN_SETTING_KEY, enabled ? 'true' : 'false', now]
  );
  continuousScanEnabled = enabled;
  continuousScanSettingLoaded = true;
  continuousScanUpdatedAt = now;
  logger.info(
    { enabled },
    enabled ? '🛡️ EliteFractal: Continuous scanning ENABLED' : '⏸️ EliteFractal: Continuous scanning DISABLED'
  );
  return { enabled, updatedAt: now };
}

/**
 * Evaluates active and runner setups in superadmin_edge_setups against live prices.
 * - Detects TP1 (+2.0R), TP2 (+3.5R), Stop Loss (-1.0R), and Break-Even (0.0R).
 * - Computes MAE (Maximum Adverse Excursion) and MFE (Maximum Favorable Excursion).
 * - All Elite Fractal setups are SELL (short).
 * - When TP1 is hit, moves setup to 'runner' with stop moved to Break Even (entry_price_recorded).
 * - When TP2 is hit, marks setup as 'resolved' with outcome_type = 'tp2_hit'.
 * - When Stop is hit, marks setup as 'resolved' with outcome_type = 'sl_hit' (or 'be_hit' if at BE).
 */
export async function evaluateEliteFractalOutcomes(force = true): Promise<{ evaluated: number; resolved: number }> {
  if (isEvaluatingOutcomes) {
    return { evaluated: 0, resolved: 0 };
  }
  if (!force && Date.now() - lastOutcomeEvaluatedAt < OUTCOME_EVAL_THROTTLE_MS) {
    return { evaluated: 0, resolved: 0 };
  }
  const evalNow = new Date();
  if (!isTradingSessionActive('both', evalNow)) {
    return { evaluated: 0, resolved: 0 };
  }
  isEvaluatingOutcomes = true;
  lastOutcomeEvaluatedAt = Date.now();
  let evaluated = 0;
  let resolved = 0;

  try {
    const activeSetups = await queryDb<any>(
      `SELECT * FROM superadmin_edge_setups WHERE signal_state IN ('active', 'runner', 'awaiting_entry') AND superseded = 0`
    );

    if (!activeSetups || activeSetups.length === 0) {
      return { evaluated: 0, resolved: 0 };
    }

    await prefetchLiveQuotes(activeSetups.map((s: any) => s.instrument)).catch(() => {});

    evaluated = activeSetups.length;

    for (const setup of activeSetups) {
      const setupMarket: 'forex' | 'futures' = (setup.market === 'forex' || setup.instrument?.includes('/')) ? 'forex' : 'futures';
      if (!isTradingSessionActive(setupMarket, evalNow)) {
        continue;
      }
      // Auto-heal any lingering awaiting_entry setups to active with market execution
      if (setup.signal_state === 'awaiting_entry') {
        const fillTime = setup.created_at || new Date().toISOString();
        const execPrice = setup.entry_zone_mid;
        await queryDb(
          `UPDATE superadmin_edge_setups SET signal_state = 'active', entry_triggered_at = ?, entry_price_recorded = ?, initial_stop = COALESCE(initial_stop, ?) WHERE id = ?`,
          [fillTime, execPrice, setup.stop, setup.id]
        );
        setup.signal_state = 'active';
        setup.entry_triggered_at = fillTime;
        setup.entry_price_recorded = execPrice;
        setup.initial_stop = setup.stop;
        logger.info({ instrument: setup.instrument, execPrice }, 'EliteFractal: Synced pending setup to ACTIVE via market execution');
      }

      const quote = await getLiveQuoteDetails(setup.instrument);
      let currentPrice = quote?.price || await getLiveCurrentPrice(setup.instrument);
      if (!currentPrice || currentPrice <= 0) continue;

      const fallbackSpread = getInstrumentSpread(setup.instrument);
      const derivedQ = deriveBidAsk(currentPrice, setup.instrument, quote?.bid, quote?.ask);
      const currentBid = quote?.bid && quote.bid > 0 ? quote.bid : derivedQ.bid;
      const currentAsk = quote?.ask && quote.ask > 0 ? quote.ask : derivedQ.ask;
      const effectiveSpread = Number(setup.spread_at_entry) > 0
        ? Number(setup.spread_at_entry)
        : (quote?.spread && quote.spread > 0 ? quote.spread : fallbackSpread);

      // Comprehensive chronological bar-by-bar candle analysis across the active phase of the trade.
      // For runners or BE-protected setups, only inspect candles strictly AFTER tp1_hit_at / be_moved_at
      // so entry-area candles from before the stop moved to BE never falsely trigger a BE stop-out.
      let existingMeta: Record<string, any> = {};
      try { existingMeta = setup.metadata ? JSON.parse(setup.metadata) : {}; } catch {}
      const isRunnerPre = setup.signal_state === 'runner';
      const isBePre = Boolean(setup.is_breakeven);
      const phaseAnchorIso = isRunnerPre
        ? (existingMeta.tp1_hit_at || existingMeta.runner_started_at || setup.state_changed_at || setup.entry_triggered_at || setup.created_at)
        : isBePre
          ? (existingMeta.be_moved_at || setup.state_changed_at || setup.entry_triggered_at || setup.created_at)
          : (setup.entry_triggered_at || setup.created_at);
      const strictAfterPhase = isRunnerPre || isBePre;

      let postCandles: any[] = [];
      let maxHigh = currentAsk;
      let minLow = currentBid;
      try {
        const anchorMs = phaseAnchorIso ? new Date(phaseAnchorIso).getTime() : (Date.now() - 3600000);
        const elapsedMinutes = Math.max(1, Math.ceil((Date.now() - anchorMs) / 60000));

        let candles: any[] = [];
        if (elapsedMinutes <= 180) {
          // Up to 3 hours: fetch 1m candles
          const count = Math.min(200, Math.max(20, elapsedMinutes + 5));
          candles = await getLiveCandles(setup.instrument, '1m', count);
        } else if (elapsedMinutes <= 720) {
          // Up to 12 hours: fetch 5m candles
          const count = Math.min(150, Math.max(20, Math.ceil(elapsedMinutes / 5) + 5));
          candles = await getLiveCandles(setup.instrument, '5m', count);
        } else {
          // Over 12 hours: fetch 15m candles
          const count = Math.min(100, Math.max(20, Math.ceil(elapsedMinutes / 15) + 5));
          candles = await getLiveCandles(setup.instrument, '15m', count);
        }

        if (candles && candles.length > 0) {
          // Only include candles from the active phase onward, sorted strictly oldest -> newest
          postCandles = candles
            .filter((c: any) => {
              const t = new Date(c.timestamp).getTime();
              return strictAfterPhase ? t > anchorMs : t >= anchorMs;
            })
            .sort((a: any, b: any) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
          if (postCandles.length > 0) {
            maxHigh = Math.max(currentAsk, ...postCandles.map((c: any) => Number(c.high)));
            minLow = Math.min(currentBid, ...postCandles.map((c: any) => Number(c.low)));
          }
        }
      } catch {}

      const entryPrice = Number(setup.entry_price_recorded || setup.entry_zone_mid || 0);
      const isRunner = setup.signal_state === 'runner';
      let isBE = Boolean(setup.is_breakeven);
      let currentStop = Number(setup.stop || 0);

      // Robust initial stop & risk derivation:
      let initialStop = setup.initial_stop ? Number(setup.initial_stop) : null;
      let risk = (initialStop && Math.abs(entryPrice - initialStop) > 0)
        ? Math.abs(entryPrice - initialStop)
        : (currentStop && Math.abs(entryPrice - currentStop) > 0)
          ? Math.abs(entryPrice - currentStop)
          : 0;

      // If risk is 0 (because initial_stop was null and stop was moved to BE entryPrice):
      // Derive risk from TP1: tp1 = entryPrice ± 2.0 * risk
      if (risk <= 0 && setup.tp1 && Math.abs(entryPrice - Number(setup.tp1)) > 0) {
        risk = Math.abs(entryPrice - Number(setup.tp1)) / (setup.r_multiple_1 || 2.0);
      }

      const isLong = setup.bias === 'long';
      const digits = setup.instrument?.includes('JPY') ? 3 : (setup.market === 'forex' ? 5 : 2);

      // If risk is still 0 (extreme edge case): fallback to standard tick/pip risk
      if (risk <= 0) {
        risk = setup.market === 'forex' ? 0.0020 : 10.0;
      }

      if (!initialStop || initialStop === entryPrice) {
        initialStop = isLong
          ? Number((entryPrice - risk).toFixed(digits))
          : Number((entryPrice + risk).toFixed(digits));
      }

      const r1 = Number(setup.r_multiple_1 || 2.0);
      const r2 = Number(setup.r_multiple_2 || 3.0);

      const tp1 = setup.tp1
        ? Number(setup.tp1)
        : isLong
          ? Number((entryPrice + r1 * risk).toFixed(digits))
          : Number((entryPrice - r1 * risk).toFixed(digits));

      const tp2 = setup.tp2
        ? Number(setup.tp2)
        : isLong
          ? Number((entryPrice + r2 * risk).toFixed(digits))
          : Number((entryPrice - r2 * risk).toFixed(digits));

      let hit = false;
      let outcomeType = '';
      let exitPrice = isLong ? currentBid : currentAsk;
      let realizedR = 0;

      // Check optional Super Admin guards (both OFF by default)
      let efBreakevenAt1REnabled = false;
      try {
        const scCfg = await getSignalCenterConfig();
        efBreakevenAt1REnabled = Boolean(scCfg.efractalBreakevenAt1R);
      } catch {}

      let futuresFlattenEnabled = false;
      try {
        const propGuards = await getEliteFractalPropGuards();
        futuresFlattenEnabled = propGuards.futuresFlattenEnabled;
      } catch {}

      // Build ordered price bars to replay: historical post-anchor candles (oldest -> newest)
      // plus the live quote as the final synthetic bar.
      // Bid-based candles: Longs exit at Bid (c.low/c.high); Shorts exit at Ask (c.low+spread / c.high+spread).
      const replayBars: Array<{ high: number; low: number; ts: string; isLive: boolean }> = [
        ...postCandles.map((c: any) => ({
          high: isLong ? Number(c.high) : Number(c.high) + effectiveSpread,
          low: isLong ? Number(c.low) : Number(c.low) + effectiveSpread,
          ts: c.timestamp,
          isLive: false,
        })),
        {
          high: isLong ? currentBid : currentAsk,
          low: isLong ? currentBid : currentAsk,
          ts: evalNow.toISOString(),
          isLive: true,
        },
      ];

      let promotedToRunner = false;
      let resolvedBarTs: string | null = null;
      let runningMaxFavorableR = Number(setup.mfe || 0);

      for (const bar of replayBars) {
        if (!isLong) {
          // SHORT exits on Ask (bar.high / bar.low already include spread)
          const hitStop = bar.high >= currentStop;
          const hitTp2 = bar.low <= tp2;
          const hitTp1 = !isRunner && bar.low <= tp1;

          // Conservative tie-break: if SL and TP are BOTH touched inside the same bar, SL ALWAYS wins.
          if (hitStop) {
            hit = true;
            exitPrice = currentStop;
            resolvedBarTs = bar.ts;
            if (isRunner) {
              outcomeType = 'tp1_hit';
              realizedR = Number((0.80 * r1).toFixed(2));
            } else if (isBE) {
              outcomeType = 'be_hit';
              realizedR = 0.0;
            } else {
              outcomeType = 'sl_hit';
              realizedR = -1.0;
            }
            break;
          }

          if (hitTp2) {
            hit = true;
            outcomeType = 'tp2_hit';
            exitPrice = tp2;
            resolvedBarTs = bar.ts;
            realizedR = Number(((0.80 * r1) + (0.20 * r2)).toFixed(2));
            break;
          }

          if (hitTp1) {
            const now = bar.isLive ? evalNow.toISOString() : bar.ts;
            const barFavR = risk > 0 ? Number(((entryPrice - bar.low) / risk).toFixed(2)) : r1;
            let metaObj: any = {};
            try { metaObj = JSON.parse(setup.metadata || '{}'); } catch {}
            metaObj.outcome_type = 'tp1_hit';
            metaObj.tp1_hit_at = now;
            metaObj.realized_r = Number((0.80 * r1).toFixed(2));
            metaObj.mfe_r = Math.max(r1, barFavR, runningMaxFavorableR);
            metaObj.scale_out = { tp1_pct: 0.80, tp2_pct: 0.20, tp1_r: r1, tp2_r: r2 };

            await queryDb(
              `UPDATE superadmin_edge_setups SET signal_state = 'runner', stop = ?, initial_stop = COALESCE(initial_stop, ?), is_breakeven = 1, mfe = ?, metadata = ? WHERE id = ?`,
              [entryPrice, initialStop, metaObj.mfe_r, JSON.stringify(metaObj), setup.id]
            );

            eliteFractalEvents.emit('ef_setup_tp1_hit', {
              ...setup,
              signal_state: 'runner',
              stop: entryPrice,
              initial_stop: initialStop,
              is_breakeven: 1,
              tp1,
              tp2,
              metadata: JSON.stringify(metaObj),
            });

            logger.info(
              { instrument: setup.instrument, tp1, entryPrice, initialStop, bankedR: metaObj.realized_r, spread: effectiveSpread },
              '🎯 EliteFractal: TP1 (+2.0R) hit chronologically (ask-adjusted)! Banked 80%. Moved 20% to RUNNER with BE stop.'
            );
            promotedToRunner = true;
            break;
          }

          const barFavR = risk > 0 ? Number(((entryPrice - bar.low) / risk).toFixed(2)) : 0;
          if (barFavR > runningMaxFavorableR) runningMaxFavorableR = barFavR;

          // Optional +1.0R BE rule (OFF by default)
          if (efBreakevenAt1REnabled && !isRunner && !isBE && barFavR >= 1.0 && barFavR < r1) {
            const beNow = bar.isLive ? evalNow.toISOString() : bar.ts;
            let metaObj: any = {};
            try { metaObj = JSON.parse(setup.metadata || '{}'); } catch {}
            metaObj.be_moved_at = beNow;
            await queryDb(
              `UPDATE superadmin_edge_setups SET stop = ?, initial_stop = COALESCE(initial_stop, ?), is_breakeven = 1, metadata = ? WHERE id = ?`,
              [entryPrice, initialStop, JSON.stringify(metaObj), setup.id]
            );
            setup.stop = entryPrice;
            setup.initial_stop = initialStop;
            setup.is_breakeven = 1;
            setup.metadata = JSON.stringify(metaObj);
            currentStop = entryPrice;
            isBE = true;
            eliteFractalEvents.emit('ef_setup_breakeven', { ...setup });
            logger.info({ instrument: setup.instrument, entryPrice }, '🛡️ EliteFractal: +1.0R BE enabled — Stop moved to Breakeven');
          }
        } else {
          // LONG exits on Bid (bar.high / bar.low are Bid)
          const hitStop = bar.low <= currentStop;
          const hitTp2 = bar.high >= tp2;
          const hitTp1 = !isRunner && bar.high >= tp1;

          // Conservative tie-break: if SL and TP are BOTH touched inside the same bar, SL ALWAYS wins.
          if (hitStop) {
            hit = true;
            exitPrice = currentStop;
            resolvedBarTs = bar.ts;
            if (isRunner) {
              outcomeType = 'tp1_hit';
              realizedR = Number((0.80 * r1).toFixed(2));
            } else if (isBE) {
              outcomeType = 'be_hit';
              realizedR = 0.0;
            } else {
              outcomeType = 'sl_hit';
              realizedR = -1.0;
            }
            break;
          }

          if (hitTp2) {
            hit = true;
            outcomeType = 'tp2_hit';
            exitPrice = tp2;
            resolvedBarTs = bar.ts;
            realizedR = Number(((0.80 * r1) + (0.20 * r2)).toFixed(2));
            break;
          }

          if (hitTp1) {
            const now = bar.isLive ? evalNow.toISOString() : bar.ts;
            const barFavR = risk > 0 ? Number(((bar.high - entryPrice) / risk).toFixed(2)) : r1;
            let metaObj: any = {};
            try { metaObj = JSON.parse(setup.metadata || '{}'); } catch {}
            metaObj.outcome_type = 'tp1_hit';
            metaObj.tp1_hit_at = now;
            metaObj.realized_r = Number((0.80 * r1).toFixed(2));
            metaObj.mfe_r = Math.max(r1, barFavR, runningMaxFavorableR);
            metaObj.scale_out = { tp1_pct: 0.80, tp2_pct: 0.20, tp1_r: r1, tp2_r: r2 };

            await queryDb(
              `UPDATE superadmin_edge_setups SET signal_state = 'runner', stop = ?, initial_stop = COALESCE(initial_stop, ?), is_breakeven = 1, mfe = ?, metadata = ? WHERE id = ?`,
              [entryPrice, initialStop, metaObj.mfe_r, JSON.stringify(metaObj), setup.id]
            );

            eliteFractalEvents.emit('ef_setup_tp1_hit', {
              ...setup,
              signal_state: 'runner',
              stop: entryPrice,
              initial_stop: initialStop,
              is_breakeven: 1,
              tp1,
              tp2,
              metadata: JSON.stringify(metaObj),
            });

            logger.info(
              { instrument: setup.instrument, tp1, entryPrice, initialStop, bankedR: metaObj.realized_r },
              '🎯 EliteFractal: TP1 (+2.0R) hit chronologically! Banked 80%. Moved 20% to RUNNER with BE stop.'
            );
            promotedToRunner = true;
            break;
          }

          const barFavR = risk > 0 ? Number(((bar.high - entryPrice) / risk).toFixed(2)) : 0;
          if (barFavR > runningMaxFavorableR) runningMaxFavorableR = barFavR;

          // Optional +1.0R BE rule (OFF by default)
          if (efBreakevenAt1REnabled && !isRunner && !isBE && barFavR >= 1.0 && barFavR < r1) {
            const beNow = bar.isLive ? evalNow.toISOString() : bar.ts;
            let metaObj: any = {};
            try { metaObj = JSON.parse(setup.metadata || '{}'); } catch {}
            metaObj.be_moved_at = beNow;
            await queryDb(
              `UPDATE superadmin_edge_setups SET stop = ?, initial_stop = COALESCE(initial_stop, ?), is_breakeven = 1, metadata = ? WHERE id = ?`,
              [entryPrice, initialStop, JSON.stringify(metaObj), setup.id]
            );
            setup.stop = entryPrice;
            setup.initial_stop = initialStop;
            setup.is_breakeven = 1;
            setup.metadata = JSON.stringify(metaObj);
            currentStop = entryPrice;
            isBE = true;
            eliteFractalEvents.emit('ef_setup_breakeven', { ...setup });
            logger.info({ instrument: setup.instrument, entryPrice }, '🛡️ EliteFractal: +1.0R BE enabled — Stop moved to Breakeven');
          }
        }
      }

      if (promotedToRunner) continue;

      // Optional 4:05 PM ET Futures Auto-Flatten (for prop-firm daily close compliance)
      if (!hit && futuresFlattenEnabled && setupMarket === 'futures' && isFuturesDailyFlattenWindow(evalNow, 16, 5)) {
        hit = true;
        exitPrice = isLong ? currentBid : currentAsk;
        resolvedBarTs = evalNow.toISOString();
        const remainingR = risk > 0
          ? Number(((isLong ? exitPrice - entryPrice : entryPrice - exitPrice) / risk).toFixed(2))
          : 0;
        if (isRunner) {
          outcomeType = 'daily_flatten_405';
          realizedR = Number(((0.80 * r1) + (0.20 * Math.max(0, remainingR))).toFixed(2));
        } else {
          outcomeType = 'daily_flatten_405';
          realizedR = Math.max(-1.0, remainingR);
        }
      }

      if (hit) {
        const now = resolvedBarTs || evalNow.toISOString();
        let metaObj: any = {};
        try { metaObj = JSON.parse(setup.metadata || '{}'); } catch {}

        const entryTime = setup.entry_triggered_at || setup.created_at || now;
        const entryMs = new Date(entryTime).getTime();
        const exitMs = new Date(now).getTime();
        const durationMin = Number((Math.max(1, exitMs - entryMs) / 60000).toFixed(1));

        let maeR: number | null = null;
        let mfeR: number | null = null;
        let highestPrice: number | null = maxHigh;
        let lowestPrice: number | null = minLow;

        try {
          const excursion = await calculateTradeExcursion({
            instrument: setup.instrument,
            bias: setup.bias || 'short',
            entryPrice,
            initialStop: initialStop,
            entryTime,
            exitTime: now,
            exitPrice
          });
          if (excursion) {
            maeR = excursion.maeR;
            mfeR = excursion.mfeR;
            highestPrice = excursion.highestPrice;
            lowestPrice = excursion.lowestPrice;
          }
        } catch {
          if (risk > 0) {
            const maxAdverse = isLong ? Math.max(0, entryPrice - minLow) : Math.max(0, maxHigh - entryPrice);
            const maxFavorable = isLong ? Math.max(0, maxHigh - entryPrice) : Math.max(0, entryPrice - minLow);
            maeR = Number((maxAdverse / risk).toFixed(2));
            mfeR = Number((maxFavorable / risk).toFixed(2));
          }
        }

        // Flag if trade crossed a Tier-1 news window (CPI / NFP / FOMC)
        const newsHit = checkTier1NewsWindow(new Date(entryTime), 5, 5);
        const exitNewsHit = checkTier1NewsWindow(new Date(now), 5, 5);
        const activeNewsLabel = setup.news_event_name || newsHit.eventName || exitNewsHit.eventName || null;
        const isNewsFlag = Boolean(setup.is_news_window || newsHit.inWindow || exitNewsHit.inWindow);

        metaObj.outcome_type = outcomeType;
        metaObj.exit_price = exitPrice;
        metaObj.exit_time = now;
        metaObj.realized_r = realizedR;
        metaObj.mae_r = maeR;
        metaObj.mfe_r = mfeR;
        metaObj.highest_price = highestPrice;
        metaObj.lowest_price = lowestPrice;
        metaObj.duration_min = durationMin;
        metaObj.spread_used = effectiveSpread;
        metaObj.chronological_replay = true;
        if (isNewsFlag) {
          metaObj.is_news_window = true;
          metaObj.news_event_name = activeNewsLabel;
        }

        // Capture exit session using killzone mapping
        try {
          const { mapTimestampToKillzone } = await import('./killzone-mapper');
          const exitKz = mapTimestampToKillzone(new Date(now));
          metaObj.session_exited = exitKz?.killzone || 'unknown';
          metaObj.session_exited_at = now;
        } catch {}

        await queryDb(
          `UPDATE superadmin_edge_setups 
           SET signal_state = 'resolved', 
               resolved_at = ?, 
               invalidation_reason = ?, 
               exit_price = ?, 
               realized_r = ?, 
               mae = ?, 
               mfe = ?, 
               duration_min = ?, 
               exit_reason = ?, 
               is_news_window = ?,
               news_event_name = COALESCE(news_event_name, ?),
               audit_status = 'live_chronological',
               audit_verified_at = ?,
               metadata = ? 
           WHERE id = ?`,
          [
            now,
            outcomeType,
            exitPrice,
            realizedR,
            maeR,
            mfeR,
            durationMin,
            outcomeType,
            isNewsFlag ? 1 : 0,
            activeNewsLabel,
            evalNow.toISOString(),
            JSON.stringify(metaObj),
            setup.id
          ]
        );

        resolved++;
        eliteFractalEvents.emit('ef_setup_resolved', {
          setup: {
            ...setup,
            signal_state: 'resolved',
            resolved_at: now,
            stop: currentStop,
            tp1,
            tp2,
            metadata: JSON.stringify(metaObj)
          },
          outcomeType,
          wasRunner: isRunner,
          exitPrice,
          realizedR
        });
        logger.info(
          { instrument: setup.instrument, outcomeType, realizedR, exitPrice, maeR, mfeR, durationMin },
          `🏁 EliteFractal: Signal resolved with ${outcomeType} (${realizedR}R) [MAE: ${maeR}R, MFE: ${mfeR}R, ${durationMin}m]`
        );
      }
    }
  } catch (err: any) {
    logger.error({ err: err.message }, 'EliteFractal: Outcome evaluation error');
  } finally {
    isEvaluatingOutcomes = false;
  }

  return { evaluated, resolved };
}

/**
 * Run a single Elite Fractal scan cycle across all markets.
 * Writes results to superadmin_edge_setups table with INSTANT MARKET EXECUTION.
 * Skips if a scan is already in progress to prevent overlapping runs.
 */
export interface EliteFractalScanResult {
  scanned: number;
  created: number;
  alreadyActive: number;
  skippedCooldown: number;
  alreadyInProgress?: boolean;
  marketsScanned: Array<'futures' | 'forex'>;
  skipReason?: string;
}

export async function runEliteFractalScanCycle(
  marketFilter: 'both' | 'forex' | 'futures' = 'both'
): Promise<EliteFractalScanResult> {
  if (isRunning) {
    logger.info('EliteFractal: Scan cycle already in progress — skipping overlap.');
    return {
      scanned: 0,
      created: 0,
      alreadyActive: 0,
      skippedCooldown: 0,
      alreadyInProgress: true,
      marketsScanned: [],
      skipReason: 'Scan already in progress'
    };
  }

  isRunning = true;
  let scanned = 0;
  let created = 0;
  let alreadyActive = 0;
  let skippedCooldown = 0;
  const marketsToScan: Array<'futures' | 'forex'> = [];

  try {
    const strategy = strategyRegistry.getSuperAdminExclusiveStrategies()[0];
    if (!strategy) {
      logger.warn('EliteFractal: No exclusive strategy registered — skipping cycle.');
      return {
        scanned: 0,
        created: 0,
        alreadyActive: 0,
        skippedCooldown: 0,
        marketsScanned: [],
        skipReason: 'No exclusive strategy registered'
      };
    }

    const now = new Date();
    const kzInfo = mapTimestampToKillzone(now);

    // Optional Prop-Grade News Blackout Guard (OFF by default — controlled in Super Admin Elite Fractal header)
    const propGuards = await getEliteFractalPropGuards();
    const newsCheck = checkTier1NewsWindow(now, propGuards.newsWindowMinutes, propGuards.newsWindowMinutes);
    if (propGuards.newsBlackoutEnabled && newsCheck.inWindow) {
      logger.info(
        { eventName: newsCheck.eventName, windowMin: propGuards.newsWindowMinutes },
        '🛡️ EliteFractal: News Blackout Guard active — skipping new entries during Tier-1 release window'
      );
      return {
        scanned: 0,
        created: 0,
        alreadyActive: 0,
        skippedCooldown: 0,
        marketsScanned: [],
        skipReason: `News Blackout Guard active (${newsCheck.eventName || 'Tier-1 release'})`
      };
    }

    // Use a fallback killzone if we're between sessions (edge case)
    const killzone = kzInfo || {
      killzone: 'asia' as const,
      name: 'ASIA',
      boundaryET: '20:00',
      boundaryUTC: now.toISOString()
    };

    const runId = `ef_auto_${Date.now()}`;

    // Compute biases once for requested instruments
    const includeFutures = marketFilter === 'both' || marketFilter === 'futures';
    const includeForex = marketFilter === 'both' || marketFilter === 'forex';
    const allInstruments = [
      ...(includeFutures ? FUTURES_INSTRUMENTS : []),
      ...(includeForex ? FOREX_INSTRUMENTS : [])
    ];
    const allBiases = await getUnifiedMarketBiases(allInstruments);

    if (includeFutures && isTradingSessionActive('futures', now)) marketsToScan.push('futures');
    if (includeForex && isTradingSessionActive('forex', now)) marketsToScan.push('forex');

    if (marketsToScan.length === 0) {
      const closedLabel = marketFilter === 'forex' ? 'Forex' : marketFilter === 'futures' ? 'Futures' : 'Markets';
      logger.info({ marketFilter }, 'EliteFractal: Markets closed or in Sunday pre-Asia rollover window — skipping scan cycle.');
      return {
        scanned: 0,
        created: 0,
        alreadyActive: 0,
        skippedCooldown: 0,
        marketsScanned: [],
        skipReason: `${closedLabel} session is currently closed or in rollover window`
      };
    }

    for (const market of marketsToScan) {
      const instruments = market === 'forex' ? FOREX_INSTRUMENTS : FUTURES_INSTRUMENTS;
      scanned += instruments.length;

      const candidates = await strategy.evaluateSetups(killzone, runId, market, instruments, allBiases);

      for (const candidate of candidates) {
        // Dedup: skip if active/awaiting_entry signal already exists for this instrument.
        // IMPORTANT: 'runner' state means TP1 was already hit — scanner IS ALLOWED to
        // find a fresh new setup for the same instrument while the runner is riding to TP2.
        const existing = await queryDb<{ id: string }>(
          `SELECT id FROM superadmin_edge_setups WHERE instrument = ? AND signal_state IN ('awaiting_entry','active') AND superseded = 0`,
          [candidate.instrument]
        );
        if (existing.length > 0) {
          alreadyActive++;
          continue;
        }

        // POST-STOP COOLDOWN: skip if this instrument took a stop loss within the last 60 minutes
        // Prevents entering repeatedly into adverse momentum
        const recentLoss = await queryDb<{ id: string }>(
          `SELECT id FROM superadmin_edge_setups 
           WHERE instrument = ? 
             AND signal_state = 'resolved' 
             AND (invalidation_reason = 'sl_hit' OR metadata LIKE '%sl_hit%')
             AND resolved_at >= ?`,
          [candidate.instrument, new Date(Date.now() - 60 * 60 * 1000).toISOString()]
        );
        if (recentLoss.length > 0) {
          skippedCooldown++;
          logger.info({ instrument: candidate.instrument }, 'EliteFractal: Skipping setup — instrument in 60-minute post-stop cooldown');
          continue;
        }

        // Validate live current quote (with real Bid/Ask spread) before executing trade
        let currentPrice = 0;
        let quoteBid = 0;
        let quoteAsk = 0;
        let quoteSpread = getInstrumentSpread(candidate.instrument);
        try {
          const quote = await getLiveQuoteDetails(candidate.instrument);
          currentPrice = quote?.price || await getLiveCurrentPrice(candidate.instrument) || 0;
          if (currentPrice > 0) {
            const derived = deriveBidAsk(currentPrice, candidate.instrument, quote?.bid, quote?.ask);
            quoteBid = quote?.bid && quote.bid > 0 ? quote.bid : derived.bid;
            quoteAsk = quote?.ask && quote.ask > 0 ? quote.ask : derived.ask;
            quoteSpread = quote?.spread && quote.spread > 0 ? quote.spread : derived.spread;
          }
        } catch {}

        if (currentPrice <= 0) {
          logger.warn({ instrument: candidate.instrument }, 'EliteFractal: No live price available — skipping execution');
          continue;
        }

        const isLong = candidate.bias === 'long';
        // Real broker market fill: Longs BUY at Ask; Shorts SELL at Bid.
        const execPrice = isLong ? (quoteAsk || currentPrice) : (quoteBid || currentPrice);

        // SAFETY GUARDS:
        // 1. Current price must NEVER be at or beyond the stop loss!
        if (!isLong && currentPrice >= candidate.stop) {
          logger.warn(
            { instrument: candidate.instrument, currentPrice, stop: candidate.stop },
            'EliteFractal: REJECTED — current price is already at/above Stop Loss'
          );
          continue;
        } else if (isLong && currentPrice <= candidate.stop) {
          logger.warn(
            { instrument: candidate.instrument, currentPrice, stop: candidate.stop },
            'EliteFractal: REJECTED — current price is already at/below Stop Loss'
          );
          continue;
        }

        // 2. Current price must not have already reached TP1
        if (!isLong && currentPrice <= candidate.tp1) {
          logger.warn(
            { instrument: candidate.instrument, currentPrice, tp1: candidate.tp1 },
            'EliteFractal: REJECTED — current price has already reached or passed TP1'
          );
          continue;
        } else if (isLong && currentPrice >= candidate.tp1) {
          logger.warn(
            { instrument: candidate.instrument, currentPrice, tp1: candidate.tp1 },
            'EliteFractal: REJECTED — current price has already reached or passed TP1'
          );
          continue;
        }

        // 3. Current price must be AT or very near the OC entry zone
        //    For SHORT: we sell into the zone; price must not have rallied far above entry_zone_high
        //    For LONG: we buy into the zone; price must not have dumped far below entry_zone_low
        const isJPYInstrument = candidate.instrument.includes('JPY');
        const entrySlack = candidate.market === 'futures'
          ? candidate.entry_zone_high * 0.001  // 0.1% for futures
          : isJPYInstrument ? 0.030             // 3 JPY pips (0.01 each)
          : 0.0003;                             // 3 standard pips (0.0001 each)

        if (!isLong) {
          const entryMax = candidate.entry_zone_high + entrySlack;
          if (currentPrice > entryMax) {
            logger.warn(
              { instrument: candidate.instrument, currentPrice, entryMax, entryZoneHigh: candidate.entry_zone_high },
              'EliteFractal: REJECTED — price is above entry zone threshold'
            );
            continue;
          }
        } else {
          const entryMin = candidate.entry_zone_low - entrySlack;
          if (currentPrice < entryMin) {
            logger.warn(
              { instrument: candidate.instrument, currentPrice, entryMin, entryZoneLow: candidate.entry_zone_low },
              'EliteFractal: REJECTED — price is below entry zone threshold'
            );
            continue;
          }
        }

        const initialStop = candidate.stop;
        const risk = Math.abs(execPrice - initialStop);

        // Minimum risk floor per instrument type.
        // Stop is at M1 OC high/low + buffer. Entry is into the OC zone.
        // Floor: JPY 5 pips (0.050), regular forex 3 pips (0.0003), futures $2.0
        const minRisk = candidate.market === 'futures' ? 2.0
          : isJPYInstrument ? 0.050   // 5 JPY pips — matches natural risk at OC mid entry
          : 0.0003;                   // 3 standard pips

        if (risk < minRisk) {
          logger.warn({ instrument: candidate.instrument, risk }, 'EliteFractal: Risk too small — skipping');
          continue;
        }

        // Always anchor TP1 and TP2 strictly to the ACTUAL fill price (`execPrice`) and real `risk`
        // so +2.0R is truly +2.0R and +3.0R is truly +3.0R.
        const r1Target = Number(candidate.r_multiple_1 || 2.0);
        const r2Target = Number(candidate.r_multiple_2 || 3.0);
        const priceDigits = isJPYInstrument ? 3 : (candidate.market === 'forex' ? 5 : 2);
        const tp1 = isLong
          ? Number((execPrice + r1Target * risk).toFixed(priceDigits))
          : Number((execPrice - r1Target * risk).toFixed(priceDigits));
        const tp2 = isLong
          ? Number((execPrice + r2Target * risk).toFixed(priceDigits))
          : Number((execPrice - r2Target * risk).toFixed(priceDigits));

        const id = `ef_${candidate.instrument.replace(/[^a-z0-9]/gi, '_')}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const ts = new Date().toISOString();
        const entryNewsCheck = checkTier1NewsWindow(new Date(ts), 5, 5);

        // Enrich metadata with session_found, spread, and news window context
        let metaObj: any = {};
        try { metaObj = JSON.parse(candidate.metadata || '{}'); } catch {}
        metaObj.session_found = killzone.killzone;
        metaObj.session_found_at = ts;
        metaObj.trade_id = id;
        metaObj.order_type = 'MARKET';
        metaObj.spread_at_entry = quoteSpread;
        metaObj.is_news_window = entryNewsCheck.inWindow;
        metaObj.news_event_name = entryNewsCheck.eventName;
        metaObj.tp_anchored_to_fill = true;
        const enrichedMetadata = JSON.stringify(metaObj);

        // INSTANT MARKET EXECUTION: Trade enters at real Ask (Long) / Bid (Short)
        await queryDb(
          `INSERT INTO superadmin_edge_setups (
            id, instrument, market, created_at, created_by_run,
            killzone_origin, killzone_origin_at, bias,
            entry_zone_low, entry_zone_high, entry_zone_mid,
            stop, tp1, tp2, r_multiple_1, r_multiple_2,
            conviction_score, liquidity_score,
            strategy_id, strategy_tier, metadata,
            signal_state, superseded, tradable,
            entry_triggered_at, entry_price_recorded, initial_stop,
            state_machine_state, state_machine_phase, state_changed_at,
            spread_at_entry, is_news_window, news_event_name
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'active',0,1,?,?,?,?,?,?,?,?,?)`,
          [
            id,
            candidate.instrument,
            candidate.market,
            ts,
            runId,
            candidate.killzone_origin,
            candidate.killzone_origin_at,
            candidate.bias,
            candidate.entry_zone_low,
            candidate.entry_zone_high,
            execPrice, // entry_zone_mid anchored to execPrice
            initialStop,
            tp1,
            tp2,
            r1Target,
            r2Target,
            candidate.conviction_score ?? null,
            candidate.liquidity_score ?? null,
            candidate.strategy_id ?? 'elite_fractal',
            candidate.strategy_tier ?? 'elite',
            enrichedMetadata,
            ts, // entry_triggered_at: filled immediately
            execPrice, // entry_price_recorded: executed at real Bid/Ask
            initialStop, // initial_stop
            'ENTRY_READY',
            'ENTRY_READY',
            ts,
            quoteSpread,
            entryNewsCheck.inWindow ? 1 : 0,
            entryNewsCheck.eventName
          ]
        );

        created++;
        eliteFractalEvents.emit('ef_setup_created', {
          id,
          instrument: candidate.instrument,
          market: candidate.market,
          created_at: ts,
          created_by_run: runId,
          killzone_origin: candidate.killzone_origin,
          killzone_origin_at: candidate.killzone_origin_at,
          bias: candidate.bias,
          entry_zone_low: candidate.entry_zone_low,
          entry_zone_high: candidate.entry_zone_high,
          entry_zone_mid: execPrice,
          entry_price_recorded: execPrice,
          entry_triggered_at: ts,
          stop: initialStop,
          initial_stop: initialStop,
          tp1,
          tp2,
          r_multiple_1: candidate.r_multiple_1 || 2.0,
          r_multiple_2: candidate.r_multiple_2 || 3.0,
          conviction_score: candidate.conviction_score ?? null,
          liquidity_score: candidate.liquidity_score ?? null,
          strategy_id: candidate.strategy_id ?? 'elite_fractal',
          strategy_tier: candidate.strategy_tier ?? 'elite',
          signal_state: 'active',
          superseded: 0,
          tradable: 1,
          metadata: enrichedMetadata
        });
        logger.info(
          { id, instrument: candidate.instrument, market, conviction: candidate.conviction_score, execPrice, stop: initialStop, tp1, tp2, sessionFound: killzone.killzone },
          `🛡️ EliteFractal: New exclusive signal published with verified MARKET EXECUTION entry for ${candidate.instrument}`
        );
      }
    }

    if (created > 0 || scanned > 0) {
      logger.info(
        { runId, scanned, created, markets: marketsToScan },
        `🔄 EliteFractal continuous scan cycle complete`
      );
    }

    // Evaluate outcomes immediately after scan
    await evaluateEliteFractalOutcomes();

  } catch (err: any) {
    logger.error({ err: err.message }, 'EliteFractal: Scan cycle error');
  } finally {
    isRunning = false;
  }

  return { scanned, created, alreadyActive, skippedCooldown, marketsScanned: marketsToScan };
}

/**
 * Start the Elite Fractal continuous scanner.
 * Runs every 5 minutes for new setups, and every 30 seconds for outcome evaluation.
 */
export function startEliteFractalContinuousScanner(): void {
  if (scanTask) {
    logger.warn('EliteFractal: Continuous scanner already running — ignoring duplicate start.');
    return;
  }

  // 1. Scan task: Every 5 minutes
  scanTask = cron.schedule('*/5 * * * *', async () => {
    try {
      if (!(await isEliteFractalContinuousScanEnabled())) {
        logger.debug('EliteFractal: Continuous scanning is disabled — skipping scheduled scan.');
        return;
      }
      await runEliteFractalScanCycle();
    } catch (err: any) {
      logger.error({ err: err.message }, 'EliteFractal: Unhandled error in cron job');
    }
  });

  // 2. Outcome tracking interval: Every 30 seconds
  if (!outcomeInterval) {
    outcomeInterval = setInterval(async () => {
      try {
        await evaluateEliteFractalOutcomes();
      } catch (err: any) {
        logger.error({ err: err.message }, 'EliteFractal: Error in outcome tracking loop');
      }
    }, 30000);
  }

  logger.info('🛡️ EliteFractal Continuous Scanner started — scan every 5m, outcome tracking every 30s.');

  // Fire an initial scan and outcome evaluation 10 seconds after startup
  setTimeout(async () => {
    try {
      logger.info('🛡️ EliteFractal: Running initial startup scan and outcome check...');
      await evaluateEliteFractalOutcomes();
      if (await isEliteFractalContinuousScanEnabled()) {
        await runEliteFractalScanCycle();
      } else {
        logger.info('⏸️ EliteFractal: Continuous scanning is disabled — skipping startup scan (outcome tracking still active).');
      }
    } catch (err: any) {
      logger.error({ err: err.message }, 'EliteFractal: Initial startup scan error');
    }
  }, 10000);
}

/**
 * Stop the continuous scanner (used during graceful shutdown).
 */
export function stopEliteFractalContinuousScanner(): void {
  if (scanTask) {
    scanTask.stop();
    scanTask = null;
  }
  if (outcomeInterval) {
    clearInterval(outcomeInterval);
    outcomeInterval = null;
  }
  logger.info('🛡️ EliteFractal Continuous Scanner stopped.');
}

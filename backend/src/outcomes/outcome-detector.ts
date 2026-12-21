import { queryDb } from '../db/database';
import { dbCache } from '../db/cache';
import * as queries from '../db/queries';
import { getLiveCurrentPrice, getLiveCandles, getLiveQuoteDetails, prefetchLiveQuotes } from '../discovery/yahoo-provider';
import { Candle } from '../discovery/types';
import { calculateTradeExcursion } from '../analytics/candle-excursion-service';
import { createLogger } from '../telemetry/logger';
import { publishEvents } from '../publish-gate/publish-gate';
import { isTradingSessionActive } from '../scheduler/killzone-mapper';
import { computeBlendedRealizedR } from '../analytics/r-accounting';
import { checkAndFlagInAppBiasFlip } from '../analytics/in-app-bias-flip-monitor';

const logger = createLogger('OutcomeDetector');

export class OutcomeDetector {
  private interval: NodeJS.Timeout | null = null;
  private isEvaluating = false;
  private lastEvaluatedAt = 0;

  public triggerBackgroundEvaluation(): void {
    if (this.isEvaluating) return;
    if (Date.now() - this.lastEvaluatedAt < 10_000) return;
    if (!isTradingSessionActive('both')) return;
    void this.evaluateAllSetups(false);
  }
  
  start(intervalMs: number = 15000): void {
    if (this.interval) return;
    this.interval = setInterval(() => this.tick(), intervalMs);
    this.evaluateAllSetups(false).catch(err => {
      logger.error({ err }, 'Startup OutcomeDetector evaluation failed');
    });
    logger.info(`OutcomeDetector started with interval ${intervalMs}ms`);
  }
  
  stop(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
      logger.info('OutcomeDetector stopped');
    }
  }
  
  private async tick(): Promise<void> {
    if (!isTradingSessionActive('both')) {
      logger.debug('Skipping OutcomeDetector tick: Market is closed or in weekend rollover window');
      return;
    }
    await this.evaluateAllSetups(false);
  }

  public async evaluateAllSetups(forceCheck: boolean = false): Promise<void> {
    if (this.isEvaluating) {
      logger.debug('Skipping evaluateAllSetups: evaluation already in progress');
      return;
    }
    this.isEvaluating = true;
    try {
      const now = new Date();
      const allowBypassInTest = forceCheck && process.env.NODE_ENV === 'test';
      if (!allowBypassInTest && !isTradingSessionActive('both', now)) {
        return;
      }

      const [pendingSetups, activeSetups, runnerSetups, existingOutcomeRows] = await Promise.all([
        queries.getSetupsByState('awaiting_entry'),
        queries.getSetupsByState('active'),
        queries.getSetupsByState('runner'),
        dbCache.cached('outcomes', 'summary_rows', 10_000, () =>
          queryDb<{ setup_id: string; outcome_type: string; created_at: string }>(
            `SELECT setup_id, outcome_type, created_at FROM outcomes`
          )
        ).catch(() => [] as Array<{ setup_id: string; outcome_type: string; created_at: string }>)
      ]);

      const outcomesBySetupId = new Map<string, Array<{ setup_id: string; outcome_type: string; created_at: string }>>();
      for (const row of existingOutcomeRows) {
        const key = String(row.setup_id);
        const list = outcomesBySetupId.get(key) || [];
        list.push(row);
        outcomesBySetupId.set(key, list);
      }

      // 1. PROCESS AWAITING_ENTRY SETUPS — STATE-SYNC ONLY
      // OutcomeDetector must NOT evaluate TP/SL/BE for setups that have never been
      // entered. Doing so caused trades to open and close in the same 15-second tick,
      // appearing as "instantly resolved" or "closed at break even" with 0–1 bar held.
      // Entry fills are the exclusive responsibility of LifecycleSync. Once a setup
      // transitions to 'active', the block below (section 2) handles outcome detection.
      for (const setup of pendingSetups) {
        // Pre-check only: if an outcome already exists (e.g. from a previous run or
        // manual intervention), sync the setup state to 'resolved' so it doesn't linger.
        const existingOutcomes = outcomesBySetupId.get(String(setup.id)) || [];
        if (existingOutcomes.length > 0) {
          await queries.updateSetupState(setup.id, setup.market || 'futures', 'resolved', {
            tradable: 0,
            resolved_at: existingOutcomes[0].created_at || new Date().toISOString(),
            invalidation_reason: existingOutcomes[0].outcome_type
          });
          logger.info({ setupId: setup.id }, 'awaiting_entry setup synced to resolved: outcome already existed');
        }
        // Do NOT evaluate price against TP/SL/BE here. No outcome creation for pending setups.
      }

      // Partition active setups needing live evaluation vs already having outcomes
      const activeToEvaluate: typeof activeSetups = [];
      for (const setup of activeSetups) {
        const setupMarket: 'forex' | 'futures' = (setup.market || '').toLowerCase() === 'forex' ? 'forex' : 'futures';
        if (!allowBypassInTest && !isTradingSessionActive(setupMarket, now)) {
          continue;
        }
        const existingOutcomes = outcomesBySetupId.get(String(setup.id)) || [];
        if (existingOutcomes.length > 0) {
          await queries.updateSetupState(setup.id, setup.market || 'futures', 'resolved', {
            tradable: 0,
            resolved_at: existingOutcomes[0].created_at || new Date().toISOString(),
            invalidation_reason: existingOutcomes[0].outcome_type
          });
          continue;
        }
        activeToEvaluate.push(setup);
      }

      // Live in-app Macro Bias Flip check on active Intraday trades (IN-APP ONLY — zero Telegram!)
      if (!allowBypassInTest && activeToEvaluate.length > 0) {
        for (const setup of activeToEvaluate) {
          const flip = await checkAndFlagInAppBiasFlip({
            setupId: setup.id,
            instrument: setup.instrument,
            bias: setup.bias,
            tradingStyle: 'INTRADAY',
            metadataStr: typeof setup.metadata === 'string' ? setup.metadata : JSON.stringify(setup.metadata || {}),
            isBreakeven: setup.is_breakeven,
            signalState: setup.signal_state,
            nowIso: now.toISOString()
          }).catch(() => null);
          if (flip?.flippedNow && flip.updatedMetadata) {
            const tbl = (setup.market || '').toLowerCase() === 'forex' ? 'forex_edge_setups' : 'edge_setups';
            await queryDb(`UPDATE ${tbl} SET metadata = ? WHERE id = ?`, [flip.updatedMetadata, setup.id]).catch(() => {});
          }
        }
      }

      // Partition runner setups (check 5-day expiry first so we don't fetch market data for expired ones)
      const nowMs = Date.now();
      const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000;
      const runnersToEvaluate: typeof runnerSetups = [];
      for (const setup of runnerSetups) {
        const setupMarket: 'forex' | 'futures' = (setup.market || '').toLowerCase() === 'forex' ? 'forex' : 'futures';
        if (!allowBypassInTest && !isTradingSessionActive(setupMarket, now)) {
          continue;
        }
        let runnerStart = (setup as any).entryAt || setup.entry_triggered_at || setup.created_at;
        try {
          const meta = typeof setup.metadata === 'string' ? JSON.parse(setup.metadata) : setup.metadata;
          if (meta?.runner_started_at) runnerStart = meta.runner_started_at;
        } catch {}

        const startMs = runnerStart ? new Date(runnerStart).getTime() : 0;
        const isExpired = startMs > 0 && (nowMs - startMs) >= FIVE_DAYS_MS;

        if (isExpired) {
          await queries.updateSetupState(setup.id, setup.market || 'futures', 'resolved', {
            tradable: 0,
            resolved_at: new Date().toISOString(),
            invalidation_reason: 'runner_closed_5d'
          });

          logger.info({ setupId: setup.id, instrument: setup.instrument, durationDays: ((nowMs - startMs) / (24 * 3600 * 1000)).toFixed(1) }, 'Runner auto-closed after 5 days duration. Initial 2R TP1 log retained.');
          publishEvents.emit('setup_resolved', { setup, outcome: { setup_id: setup.id, outcome_type: 'tp1_hit', realized_pl: setup.r_multiple_1 || 2.0 } });
          continue;
        }
        runnersToEvaluate.push(setup);
      }

      // Batch-prefetch quotes, 1m candles, and strategy halved-floor settings once for all active & runner instruments
      const uniqueInstruments = Array.from(
        new Set([
          ...activeToEvaluate.map((s) => s.instrument),
          ...runnersToEvaluate.map((s) => s.instrument)
        ].filter(Boolean))
      );
      const uniqueStrategies = Array.from(
        new Set(activeToEvaluate.map((s) => s.strategy_id || 'sentinel_v2'))
      );

      const candles1mMap = new Map<string, Candle[]>();
      const halvedFloorMap = new Map<string, boolean>();

      if (uniqueInstruments.length > 0) {
        await Promise.all([
          prefetchLiveQuotes(uniqueInstruments),
          Promise.allSettled(
            uniqueInstruments.map(async (inst) => {
              const candles = await getLiveCandles(inst, '1m', 5).catch(() => []);
              candles1mMap.set(inst, candles);
            })
          ),
          Promise.allSettled(
            uniqueStrategies.map(async (stratId) => {
              const enabled = await queries.isHalvedFloorTp1BeEnabled(stratId);
              halvedFloorMap.set(stratId, enabled);
            })
          )
        ]);
      }

      // 2. PROCESS ACTIVE SETUPS
      for (const setup of activeToEvaluate) {
        const quote = await getLiveQuoteDetails(setup.instrument);
        let currentPrice = quote?.price || await getLiveCurrentPrice(setup.instrument);
        if (!currentPrice || currentPrice <= 0) {
          // If live price is not available (market closed or API offline), leave active setup untouched
          continue;
        }

        const currentBid = quote?.bid || currentPrice;
        const currentAsk = quote?.ask || currentPrice;
        const spread = quote?.spread || 0;
        
        let maxHigh = currentBid;
        let minLow = currentBid;
        let existingBeMovedMs = 0;
        if (setup.is_breakeven) {
          try {
            const meta = typeof setup.metadata === 'string' ? JSON.parse(setup.metadata) : setup.metadata;
            if (meta?.be_moved_at) {
              const parsed = new Date(meta.be_moved_at).getTime();
              if (Number.isFinite(parsed) && parsed > 0) existingBeMovedMs = parsed;
            }
          } catch {}
        }
        try {
          const candles = candles1mMap.get(setup.instrument) || [];
          const entryTimeMs = setup.entry_triggered_at ? new Date(setup.entry_triggered_at).getTime() : 0;
          if (candles && candles.length > 0) {
            const postEntryCandles = existingBeMovedMs > 0
              ? candles.filter(c => new Date(c.timestamp).getTime() > existingBeMovedMs)
              : entryTimeMs > 0
                ? candles.filter(c => new Date(c.timestamp).getTime() >= entryTimeMs)
                : candles;
            if (postEntryCandles.length > 0) {
              maxHigh = Math.max(currentBid, ...postEntryCandles.map(c => c.high));
              minLow = Math.min(currentBid, ...postEntryCandles.map(c => c.low));
            }
          }
        } catch { /* ignore candle fetch error */ }

        // Chart candles represent Bid prices. Derive effective Bid and Ask bounds:
        const maxHighBid = maxHigh;
        const minLowBid = minLow;
        const maxHighAsk = maxHigh + spread;
        const minLowAsk = minLow + spread;
        
        const isLong = (setup.bias || 'long').toLowerCase() === 'long';
        const entryPrice = setup.entry_price_recorded || setup.entry_zone_mid;
        const origStop = setup.initial_stop || setup.stop;
        let initialRisk = Math.abs(entryPrice - origStop);
        // Infer risk from TP1 if stop moved to BE or initial_stop is missing
        if (initialRisk < 0.00001 && setup.tp1) {
          initialRisk = Math.abs(setup.tp1 - entryPrice) / (setup.r_multiple_1 || 2.0);
        }
        if (initialRisk < 0.00001) initialRisk = Math.abs(entryPrice * 0.005);
        const tp1 = setup.tp1 || (isLong ? (entryPrice + initialRisk * 2.0) : (entryPrice - initialRisk * 2.0));
        const tp2 = setup.tp2 || (isLong ? (entryPrice + initialRisk * 3.0) : (entryPrice - initialRisk * 3.0));
        
        // Institutional valuation: Long exits on Bid, Short exits on Ask
        const maxProfit = isLong ? Math.max(0, maxHighBid - entryPrice) : Math.max(0, entryPrice - minLowAsk);
        const maxR = initialRisk > 0 ? (maxProfit / initialRisk) : 0;
        
        // Institutional BE rule: Soften early BE threshold from 1.0R to 1.5R for Sentinel V2 (or TP1-only if enabled)
        // to prevent choking trades on normal pullbacks
        const stratKey = setup.strategy_id || 'sentinel_v2';
        const isTp1BeOnly = halvedFloorMap.get(stratKey) ?? await queries.isHalvedFloorTp1BeEnabled(stratKey);
        const beThreshold = setup.strategy_id === 'sentinel_v2' ? 1.5 : 1.0;
        const beCriteriaReached = !isTp1BeOnly && (maxR >= beThreshold);
        if (!setup.is_breakeven && beCriteriaReached) {
          setup.is_breakeven = 1;
          setup.initial_stop = origStop;
          setup.stop = entryPrice;
          let beMetaObj: Record<string, any> = {};
          try {
            beMetaObj = typeof setup.metadata === 'string' && setup.metadata
              ? JSON.parse(setup.metadata)
              : (setup.metadata && typeof setup.metadata === 'object' ? { ...(setup.metadata as any) } : {});
          } catch {
            beMetaObj = {};
          }
          beMetaObj.be_moved_at = new Date().toISOString();
          const beMetadataStr = JSON.stringify(beMetaObj);
          setup.metadata = beMetadataStr;
          
          await queries.updateSetupState(setup.id, setup.market || 'futures', 'active', {
            stop: entryPrice,
            initial_stop: origStop,
            is_breakeven: 1,
            metadata: beMetadataStr
          });
          
          logger.info({ setupId: setup.id, instrument: setup.instrument, entryPrice, beThreshold }, `Stop Loss moved to Break Even (BE) at +${beThreshold}R Open PnL`);
          publishEvents.emit('setup_breakeven', { ...setup, stop: entryPrice, is_breakeven: 1 });
        }
        
        let hitDetected = false;
        let outcomeType = '';
        let executionPrice = isLong ? currentBid : currentAsk;
        
        // Determine if stop is effectively at break-even.
        const isEffectivelyBEActive = Boolean(setup.is_breakeven);
        const targetR1Active = setup.r_multiple_1 || 2.0;
        const targetR2Active = setup.r_multiple_2 || 3.0;

        // Institutional Bid/Ask Rule:
        // - LONG exits (Sell order) -> Evaluated strictly on BID
        // - SHORT exits (Buy order to cover) -> Evaluated strictly on ASK
        if (isLong) {
          if (currentBid >= tp2 || maxHighBid >= tp2 || maxR >= targetR2Active) {
            hitDetected = true; outcomeType = 'tp2_hit'; executionPrice = Math.max(currentBid, tp2);
          } else if (currentBid >= tp1 || maxHighBid >= tp1 || maxR >= targetR1Active) {
            hitDetected = true; outcomeType = 'tp1_hit'; executionPrice = Math.max(currentBid, tp1);
          } else if (currentBid <= setup.stop || minLowBid <= setup.stop) {
            hitDetected = true;
            outcomeType = isEffectivelyBEActive ? 'be_hit' : 'sl_hit';
            executionPrice = isEffectivelyBEActive ? entryPrice : Math.min(currentBid, setup.stop);
          }
        } else {
          if (currentAsk <= tp2 || minLowAsk <= tp2 || maxR >= targetR2Active) {
            hitDetected = true; outcomeType = 'tp2_hit'; executionPrice = Math.min(currentAsk, tp2);
          } else if (currentAsk <= tp1 || minLowAsk <= tp1 || maxR >= targetR1Active) {
            hitDetected = true; outcomeType = 'tp1_hit'; executionPrice = Math.min(currentAsk, tp1);
          } else if (currentAsk >= setup.stop || maxHighAsk >= setup.stop) {
            hitDetected = true;
            outcomeType = isEffectivelyBEActive ? 'be_hit' : 'sl_hit';
            executionPrice = isEffectivelyBEActive ? entryPrice : Math.max(currentAsk, setup.stop);
          }
        }
        
        if (hitDetected) {
          // 80/20 partial scale-out accounting: TP1+BE = 0.80*r1 (+1.60R), TP2 = 0.80*r1 + 0.20*r2 (+2.20R), BE = 0R, SL = -1R
          const realizedPL = computeBlendedRealizedR({
            outcomeType,
            rMultiple1: setup.r_multiple_1 || 2.0,
            rMultiple2: setup.r_multiple_2 || 3.0
          });
          
          const risk = Math.abs(entryPrice - origStop);
          // FIX #7: Default to null — fabricated fallback values corrupt historical analytics.
          // If excursion service fails, store null so bad records are identifiable and excludable.
          let mae: number | null = null;
          let mfe: number | null = null;
          let highestRecorded = maxHigh;
          let lowestRecorded = minLow;
          const entryTime = setup.entry_triggered_at ? new Date(setup.entry_triggered_at).getTime() : new Date().getTime();
          const exitTime = new Date().getTime();
          let durationMin = Number(Math.max(0.1, (exitTime - entryTime) / 60000).toFixed(1));
          let barsHeld = Math.max(1, Math.round(durationMin));

          try {
            const excursion = await calculateTradeExcursion({
              instrument: setup.instrument,
              bias: setup.bias,
              entryPrice,
              initialStop: origStop,
              entryTime: setup.entry_triggered_at || setup.created_at || new Date(entryTime).toISOString(),
              exitTime: new Date(exitTime).toISOString(),
              exitPrice: executionPrice
            });
            mae = excursion.maeR;
            mfe = excursion.mfeR;
            highestRecorded = excursion.highestPrice;
            lowestRecorded = excursion.lowestPrice;
            barsHeld = excursion.barsHeld || barsHeld;
          } catch (e: any) {
            logger.warn({ setupId: setup.id, error: e.message }, 'Failed to fetch historical candles for excursion, fallback used');
          }

          const exitReason = outcomeType === 'tp2_hit' ? 'TP2' : outcomeType === 'tp1_hit' ? 'TP1' : outcomeType === 'sl_hit' ? 'Stop Loss' : outcomeType === 'be_hit' ? 'Break Even' : 'Manual Exit';

          const outcome = {
            id: `out_${Date.now()}_${Math.random().toString(36).substr(2, 6)}`,
            setup_id: setup.id,
            setup_market: setup.market || 'futures',
            strategy_id: setup.strategy_id || 'sentinel_v2',
            outcome_type: outcomeType,
            realized_pl: realizedPL,
            mae: mae !== null ? Number(mae.toFixed(4)) : null,
            mfe: mfe !== null ? Number(mfe.toFixed(4)) : null,
            highest_price: highestRecorded,
            lowest_price: lowestRecorded,
            bars_held: barsHeld,
            duration_min: durationMin,
            exit_reason: exitReason,
            execution_price: executionPrice,
            execution_time: new Date().toISOString(),
            created_at: new Date().toISOString()
          };
          
          await queries.createOutcome(outcome);
          
          if (outcomeType === 'tp1_hit') {
            const calculatedTp2 = Number(tp2.toFixed(setup.market === 'forex' ? 5 : 2));
            let nextMetaObj: Record<string, any> = {};
            try {
              nextMetaObj = typeof setup.metadata === 'string' && setup.metadata
                ? JSON.parse(setup.metadata)
                : (setup.metadata && typeof setup.metadata === 'object' ? { ...(setup.metadata as any) } : {});
            } catch {
              nextMetaObj = {};
            }
            nextMetaObj.runner_started_at = outcome.execution_time;
            const nextMetadataStr = JSON.stringify(nextMetaObj);
            await queries.updateSetupState(setup.id, setup.market || 'futures', 'runner', {
              stop: entryPrice,
              initial_stop: origStop,
              is_breakeven: 1,
              invalidation_reason: 'tp1_hit',
              tp2: calculatedTp2,
              metadata: nextMetadataStr
            });
            logger.info({ setupId: setup.id, instrument: setup.instrument, tp2: calculatedTp2 }, 'TP1 (2R) hit: Logged 2R, moved to RUNNERS tab with TP2 target');
            publishEvents.emit('setup_runner_started', { setup: { ...setup, signal_state: 'runner', stop: entryPrice, is_breakeven: 1, tp2: calculatedTp2, metadata: nextMetadataStr }, outcome });
          } else {
            await queries.updateSetupState(setup.id, setup.market || 'futures', 'resolved', {
              tradable: 0,
              resolved_at: outcome.execution_time,
              invalidation_reason: outcomeType
            });
            logger.info({ setupId: setup.id, outcome: outcomeType, pl: realizedPL }, `Setup resolved with ${outcomeType}`);
            publishEvents.emit('setup_resolved', { setup, outcome });
          }
        }
      }

      // 3. PROCESS RUNNER SETUPS (Auto-close after 5 days duration)
      for (const setup of runnersToEvaluate) {
        const quote = await getLiveQuoteDetails(setup.instrument);
        const currentPrice = quote?.price || await getLiveCurrentPrice(setup.instrument);
        if (!currentPrice || currentPrice <= 0) continue;

        const currentBid = quote?.bid || currentPrice;
        const currentAsk = quote?.ask || currentPrice;
        const spread = quote?.spread || 0;

        // Only evaluate 1m candles strictly AFTER TP1 started runner mode so pre-TP1 candles
        // near entry never prematurely stop out a newly promoted runner at BE.
        let runnerStartedMs = 0;
        try {
          const meta = typeof setup.metadata === 'string' ? JSON.parse(setup.metadata) : setup.metadata;
          if (meta?.runner_started_at) {
            const parsed = new Date(meta.runner_started_at).getTime();
            if (Number.isFinite(parsed) && parsed > 0) runnerStartedMs = parsed;
          }
        } catch {}
        if (runnerStartedMs <= 0) {
          const existingOutcomes = outcomesBySetupId.get(String(setup.id)) || [];
          const tp1OutcomeTime = existingOutcomes[0]?.created_at;
          if (tp1OutcomeTime) {
            const parsed = new Date(tp1OutcomeTime).getTime();
            if (Number.isFinite(parsed) && parsed > 0) runnerStartedMs = parsed;
          }
        }

        let maxHighBid = currentBid;
        let minLowBid = currentBid;
        try {
          const candles = candles1mMap.get(setup.instrument) || [];
          if (candles && candles.length > 0) {
            const postRunnerCandles = runnerStartedMs > 0
              ? candles.filter(c => new Date(c.timestamp).getTime() > runnerStartedMs)
              : [];
            if (postRunnerCandles.length > 0) {
              maxHighBid = Math.max(currentBid, ...postRunnerCandles.map(c => c.high));
              minLowBid = Math.min(currentBid, ...postRunnerCandles.map(c => c.low));
            }
          }
        } catch { /* ignore candle fetch error */ }

        const maxHighAsk = maxHighBid + spread;
        const minLowAsk = minLowBid + spread;

        const isLong = (setup.bias || 'long').toLowerCase() === 'long';
        const entryPrice = setup.entry_price_recorded || setup.entry_zone_mid;
        const origStop = setup.initial_stop || setup.stop;
        const risk = Math.abs(entryPrice - origStop);
        const tp2Target = setup.tp2 || (isLong ? (entryPrice + risk * 3.0) : (entryPrice - risk * 3.0));
        
        let tp2Hit = false;
        let beHit = false;
        
        if (isLong) {
          if (currentBid >= tp2Target || maxHighBid >= tp2Target) tp2Hit = true;
          else if (currentBid <= setup.stop || minLowBid <= setup.stop) beHit = true;
        } else {
          if (currentAsk <= tp2Target || minLowAsk <= tp2Target) tp2Hit = true;
          else if (currentAsk >= setup.stop || maxHighAsk >= setup.stop) beHit = true;
        }
        
        if (tp2Hit) {
          const execPrice = isLong ? Math.max(currentBid, tp2Target) : Math.min(currentAsk, tp2Target);
          const newRealizedR = computeBlendedRealizedR({
            outcomeType: 'tp2_hit',
            rMultiple1: setup.r_multiple_1 || 2.0,
            rMultiple2: setup.r_multiple_2 || 3.0
          });
          
          let runnerMae: number | undefined;
          let runnerMfe = setup.r_multiple_2 || 3.0;
          let runnerHigh = maxHighBid;
          let runnerLow = minLowBid;
          let runnerBars = 1;
          try {
            const excursion = await calculateTradeExcursion({
              instrument: setup.instrument,
              bias: setup.bias,
              entryPrice,
              initialStop: origStop,
              entryTime: setup.entry_triggered_at || setup.created_at,
              exitTime: new Date().toISOString(),
              exitPrice: execPrice
            });
            runnerMae = excursion.maeR;
            runnerMfe = excursion.mfeR;
            runnerHigh = excursion.highestPrice;
            runnerLow = excursion.lowestPrice;
            runnerBars = excursion.barsHeld;
          } catch { /* ignore fallback */ }

          await queries.updateOutcomeBySetupId(setup.id, {
            outcome_type: 'tp2_hit',
            execution_price: execPrice,
            execution_time: new Date().toISOString(),
            realized_pl: newRealizedR,
            was_runner: 1,
            ...(runnerMae !== undefined ? { mae: runnerMae } : {}),
            mfe: runnerMfe,
            highest_price: runnerHigh,
            lowest_price: runnerLow,
            bars_held: runnerBars
          });
          
          await queries.updateSetupState(setup.id, setup.market || 'futures', 'resolved', {
            tradable: 0,
            resolved_at: new Date().toISOString(),
            invalidation_reason: 'tp2_hit'
          });
          
          logger.info({ setupId: setup.id, instrument: setup.instrument, newRealizedR }, 'Runner reached TP2! Analytics upgraded to blended 80/20 R');
          publishEvents.emit('setup_resolved', { setup, outcome: { setup_id: setup.id, outcome_type: 'tp2_hit', realized_pl: newRealizedR, was_runner: 1 } });
        } else if (beHit) {
          const finalRealizedR = computeBlendedRealizedR({
            outcomeType: 'tp1_hit',
            rMultiple1: setup.r_multiple_1 || 2.0,
            rMultiple2: setup.r_multiple_2 || 3.0
          });
          await queries.updateSetupState(setup.id, setup.market || 'futures', 'resolved', {
            tradable: 0,
            resolved_at: new Date().toISOString(),
            invalidation_reason: 'tp1_hit'
          });
          
          logger.info({ setupId: setup.id, instrument: setup.instrument, finalRealizedR }, 'Runner retraced to Break Even after TP1. Banked 80% TP1 win retained in analytics.');
          publishEvents.emit('setup_resolved', { 
            setup: { ...setup, signal_state: 'resolved', invalidation_reason: 'tp1_hit' }, 
            outcome: { setup_id: setup.id, outcome_type: 'tp1_hit', realized_pl: finalRealizedR, was_runner: 1, exit_reason: 'TP1 (Runner BE)' } 
          });
        }
      }
    } catch (err) {
      logger.error({ err }, 'Error during OutcomeDetector evaluateAllSetups');
    } finally {
      this.lastEvaluatedAt = Date.now();
      this.isEvaluating = false;
    }
  }
}

export const outcomeDetector = new OutcomeDetector();

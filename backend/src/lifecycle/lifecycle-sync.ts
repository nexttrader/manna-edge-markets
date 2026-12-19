import { getDb } from '../db/database';
import * as queries from '../db/queries';
import { getLiveCurrentPrice, getLiveCandles, getLiveQuoteDetails, prefetchLiveQuotes } from '../discovery/yahoo-provider';
import { Candle } from '../discovery/types';
import { computeATR } from '../discovery/atr';
import { createLogger } from '../telemetry/logger';
import { publishEvents } from '../publish-gate/publish-gate';
import { revalidateSetup } from '../publish-gate/revalidation';
import { hawkeyeService } from '../hawkeye/hawkeye-service';
import { isTradingSessionActive, mapTimestampToKillzone, getCurrentKillzone } from '../scheduler/killzone-mapper';
import { calculateAssetMatrix } from '../analytics/decision-matrix';

const logger = createLogger('LifecycleSync');

function isStrategyVisibleForMatrix(rawStrategyId: string | undefined, hiddenIds: string[]): boolean {
  const sId = (rawStrategyId || 'sentinel_v2').trim().toLowerCase();
  if (sId === 'coach_live') return true;
  const normalized = (
    sId === 'sentinel_v2' ||
    sId === 'sentinel' ||
    sId === 'manna_basic' ||
    sId === 'sentinel_v1' ||
    sId === 'manna_elite' ||
    sId === 'manna_elite_v1_2'
  )
    ? 'sentinel_v2'
    : sId;
  return !hiddenIds.includes(normalized) && !hiddenIds.includes(sId);
}

export class LifecycleSync {
  private interval: NodeJS.Timeout | null = null;
  private isTicking = false;
  
  start(intervalMs: number = 15000): void {
    if (this.interval) return;
    this.interval = setInterval(() => this.tick(), intervalMs);
    logger.info(`LifecycleSync started with interval ${intervalMs}ms`);
  }
  
  stop(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = null;
      logger.info('LifecycleSync stopped');
    }
  }
  
  private async tick(): Promise<void> {
    if (this.isTicking) {
      logger.debug('Skipping LifecycleSync tick: previous tick still running');
      return;
    }
    this.isTicking = true;
    try {
      const now = new Date();
      if (!isTradingSessionActive('both', now)) {
        logger.debug('Skipping LifecycleSync tick: Market is closed or in weekend rollover window');
        return;
      }

      const setups = await queries.getSetupsByState('awaiting_entry');
      const eligibleSetups = setups.filter((setup) => {
        const setupMarket: 'forex' | 'futures' = (setup.market || '').toLowerCase() === 'forex' ? 'forex' : 'futures';
        return isTradingSessionActive(setupMarket, now);
      });
      if (eligibleSetups.length === 0) return;

      const uniqueInstruments = Array.from(new Set(eligibleSetups.map((s) => s.instrument).filter(Boolean)));
      const candles1mMap = new Map<string, Candle[]>();
      const candles15mMap = new Map<string, Candle[]>();

      await Promise.all([
        prefetchLiveQuotes(uniqueInstruments),
        Promise.allSettled(
          uniqueInstruments.map(async (inst) => {
            const c1m = await getLiveCandles(inst, '1m', 15);
            candles1mMap.set(inst, c1m);
          })
        ),
        Promise.allSettled(
          uniqueInstruments.map(async (inst) => {
            const c15m = await getLiveCandles(inst, '15m', 20);
            candles15mMap.set(inst, c15m);
          })
        )
      ]);
      
      for (const setup of eligibleSetups) {
        const quote = await getLiveQuoteDetails(setup.instrument);
        const currentPrice = quote?.price || await getLiveCurrentPrice(setup.instrument);
        
        // Skip if price data unavailable — never fill a trade on a bad price feed
        if (!currentPrice || currentPrice <= 0) {
          logger.warn({ instrument: setup.instrument }, 'Skipping entry check: live price unavailable');
          continue;
        }

        const currentBid = quote?.bid || currentPrice;
        const currentAsk = quote?.ask || currentPrice;
        const spread = quote?.spread || 0;
        
        const createdTimeMs = new Date(setup.created_at).getTime();
        let maxHigh = currentBid;
        let minLow = currentBid;
        const candles1m = candles1mMap.get(setup.instrument);
        if (candles1m && candles1m.length > 0) {
          // Filter ONLY candles that opened strictly AFTER this setup was created.
          const postCreationCandles = candles1m.filter(c => {
            const candleTime = new Date(c.timestamp).getTime();
            return candleTime >= createdTimeMs;
          });

          if (postCreationCandles.length > 0) {
            maxHigh = Math.max(currentBid, ...postCreationCandles.map(c => c.high));
            minLow = Math.min(currentBid, ...postCreationCandles.map(c => c.low));
          }
        }

        const isForex = (setup.market || '').toLowerCase() === 'forex';
        const defaultAtr = isForex ? 0.0020 : 3.0;
        let atr14 = defaultAtr;
        const candles15m = candles15mMap.get(setup.instrument);
        if (candles15m && candles15m.length >= 14) {
          atr14 = computeATR(candles15m, 14);
        }

        const isLong = (setup.bias || 'long').toLowerCase() === 'long';

        // 1. ENTRY FILL CHECK FIRST (Limit order execution on live price & intra-minute wicks)
        // LONG (Limit Buy): Buying at ASK. Touch demand zone top (Ask <= entry_zone_high)
        // SHORT (Limit Sell): Selling at BID. Touch supply zone bottom (Bid >= entry_zone_low)
        let isFilled = false;
        const minLowAsk = minLow + spread;
        const maxHighBid = maxHigh;

        if (isLong) {
          const askHit = currentAsk <= setup.entry_zone_high && currentAsk > setup.stop;
          const wickHit = minLowAsk <= setup.entry_zone_high && minLowAsk > setup.stop;
          isFilled = askHit || wickHit;
        } else {
          const bidHit = currentBid >= setup.entry_zone_low && currentBid < setup.stop;
          const wickHit = maxHighBid >= setup.entry_zone_low && maxHighBid < setup.stop;
          isFilled = bidHit || wickHit;
        }

        if (isFilled) {
          let executionPrice = isLong ? currentAsk : currentBid;
          if (isLong && executionPrice > setup.entry_zone_high) executionPrice = setup.entry_zone_high;
          if (!isLong && executionPrice < setup.entry_zone_low) executionPrice = setup.entry_zone_low;

          const nowTime = new Date();
          const entryTriggeredAt = nowTime;

          const entryKz = mapTimestampToKillzone(entryTriggeredAt) || getCurrentKillzone(entryTriggeredAt);
          let metaObj: any = {};
          try {
            metaObj = typeof setup.metadata === 'string' ? JSON.parse(setup.metadata) : (setup.metadata || {});
          } catch {}
          metaObj.entry_session = entryKz?.killzone || 'unknown';
          metaObj.entry_session_name = entryKz?.name || 'UNKNOWN';

          // Calculate entry time decision matrix to rank the setup
          // Filter out hidden/disabled strategies and hidden assets to match /api/accelerate/decision-matrix
          let entryRank = 99;
          let entryPriorityScore = 0;
          try {
            const [allActiveSetups, hiddenStrategyIds, disabledAssets] = await Promise.all([
              queries.getAllActiveSetups(),
              queries.getHiddenStrategyIdsForRole('trader'),
              queries.getDisabledDisplayAssets()
            ]);
            const visibleActiveSetups = allActiveSetups.filter(
              (s) => isStrategyVisibleForMatrix(s.strategy_id, hiddenStrategyIds) && !disabledAssets.includes(s.instrument)
            );
            if (visibleActiveSetups.some((s) => s.id === setup.id)) {
              await prefetchLiveQuotes(visibleActiveSetups.map((s) => s.instrument));
              const priceMap: Record<string, number> = {};
              const enriched = await Promise.all(
                visibleActiveSetups.map(async (s) => {
                  const price = s.id === setup.id ? executionPrice : (await getLiveCurrentPrice(s.instrument) || (s as any).current_price || 0);
                  if (price) priceMap[s.instrument] = price;
                  return { ...s, current_price: price } as any;
                })
              );
              const matrix = calculateAssetMatrix(enriched, priceMap);
              const index = matrix.findIndex(m => m.id === setup.id);
              if (index !== -1) {
                entryRank = index + 1;
                entryPriorityScore = matrix[index].priority_score;
              }
            }
          } catch (e) {
            logger.warn({ err: e }, 'Failed to compute entry decision matrix rank');
          }
          
          metaObj.entry_matrix_rank = entryRank;
          metaObj.entry_priority_score = entryPriorityScore;
          metaObj.is_best_trade_at_entry = entryRank === 1;
          metaObj.matrix_engine_version = 'v2_strategy_differentiated';

          const market = setup.market || 'futures';
          await queries.updateSetupState(setup.id, market, 'active', {
            entry_triggered_at: entryTriggeredAt.toISOString(),
            entry_price_recorded: executionPrice,
            metadata: JSON.stringify(metaObj)
          });
          
          logger.info({ setupId: setup.id, price: executionPrice, instrument: setup.instrument, entrySession: metaObj.entry_session_name, entryRank }, 'Setup filled');
          publishEvents.emit('setup_entered', { ...setup, signal_state: 'active', entry_triggered_at: entryTriggeredAt.toISOString(), metadata: JSON.stringify(metaObj) });

          // Order is filled and now active; skip pending pre-entry invalidation
          continue;
        }

        // 2. PRE-ENTRY INVALIDATION CHECK (Only for pending setups that have NOT filled)
        // If price reached TP1/TP2 or breached SL before ever entering, the move completed or zone failed.
        const revalResult = revalidateSetup(setup, currentPrice, atr14, maxHigh, minLow, quote || undefined);
        if (!revalResult.isValid) {
          const market = setup.market || 'futures';
          await queries.updateSetupState(setup.id, market, 'invalidated', {
            invalidation_reason: revalResult.reason,
            invalidation_detail: revalResult.detail,
            tradable: 0,
            resolved_at: new Date().toISOString()
          });

          await hawkeyeService.logInvalidation({
            setupId: setup.id,
            instrument: setup.instrument,
            setupMarket: market,
            runId: `lifecycle_invalidation_${Date.now()}`,
            reasonCode: revalResult.reason || 'price_displaced',
            detail: revalResult.detail || 'Pre-entry target reached or structure breached',
            previousState: setup.signal_state,
            newState: 'invalidated',
            createdBy: 'lifecycle_sync'
          });

          logger.info(
            { setupId: setup.id, instrument: setup.instrument, reason: revalResult.reason, detail: revalResult.detail },
            'Pre-entry setup invalidated by LifecycleSync — pending order cancelled'
          );

          publishEvents.emit('setup_invalidated', {
            setupId: setup.id,
            reason: revalResult.reason,
            setup: { ...setup, signal_state: 'invalidated' },
            superseded: false
          });

          // Skip to next setup
          continue;
        }
      }
    } catch (err) {
      logger.error({ err }, 'Error during LifecycleSync tick');
    } finally {
      this.isTicking = false;
    }
  }
}

export const lifecycleSync = new LifecycleSync();

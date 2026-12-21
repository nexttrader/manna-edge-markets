import express, { Request, Response } from 'express';
import * as queries from '../db/queries';
import { queryDb } from '../db/database';
import { getCurrentKillzone, getNextKillzoneBoundary, isTradingSessionActive } from '../scheduler/killzone-mapper';
import { earlyScanService } from '../scheduler/early-scan-service';
import { getLiveCurrentPriceSWR, getLiveCandles, getLiveQuoteDetails, getFastCachedQuoteDetails, prefetchLiveQuotes, prefetchLiveQuotesSWR, warmChartCandles, getLiveFeedSource } from '../discovery/yahoo-provider';
import { calculateAssetMatrix } from '../analytics/decision-matrix';
import { outcomeDetector } from '../outcomes/outcome-detector';
import { getIBKRGatewayStatus, getInMemoryIbkrPriceInfo } from '../discovery/ib-provider';
import { isCtraderConnected } from '../discovery/ctrader-provider';
import { findUserByEmail } from '../db/user-store';
import {
  getDynamicAssetStatusSync,
  getDynamicSessionStatusSync,
  refreshDynamicPerformanceTracker
} from '../analytics/dynamic-performance-tracker';
import { getCachedEdgeFinderSnapshotSync, findEdgeFinderScorecard } from '../edge-finder/edge-finder-service';
import { computeSignalCardConfluence } from '../edge-finder/confluence-analytics';

const router = express.Router();

async function prefetchIbkrPriceInfoMap(
  instruments: string[]
): Promise<Map<string, { ibkrPrice: number | null; isIbkrFresh: boolean }>> {
  const map = new Map<string, { ibkrPrice: number | null; isIbkrFresh: boolean }>();
  const uniqueFutures = Array.from(new Set(instruments.filter((i) => i && !i.includes('/'))));
  if (uniqueFutures.length === 0) return map;

  const missingInMemory: string[] = [];
  for (const inst of uniqueFutures) {
    const mem = getInMemoryIbkrPriceInfo(inst);
    if (mem) {
      map.set(inst, mem);
    } else {
      missingInMemory.push(inst);
    }
  }

  if (missingInMemory.length > 0) {
    try {
      const placeholders = missingInMemory.map(() => '?').join(', ');
      const rows = await queryDb<{ instrument: string; price: number; updated_at: string }>(
        `SELECT instrument, price, updated_at FROM instrument_prices WHERE instrument IN (${placeholders})`,
        missingInMemory
      );
      for (const row of rows || []) {
        const price = Number(row.price);
        const updatedAt = new Date(row.updated_at).getTime();
        const isFresh = (Date.now() - updatedAt) < 30 * 1000;
        map.set(row.instrument, { ibkrPrice: price, isIbkrFresh: isFresh });
      }
    } catch {
      // ignore
    }
    for (const inst of missingInMemory) {
      if (!map.has(inst)) {
        map.set(inst, { ibkrPrice: null, isIbkrFresh: false });
      }
    }
  }

  return map;
}

function isStrategyVisible(rawStrategyId: string | undefined, hiddenIds: string[]): boolean {
  const sId = (rawStrategyId || 'sentinel_v2').trim().toLowerCase();
  if (sId === 'coach_live') return true;
  const normalized = (sId === 'sentinel_v2' || sId === 'sentinel' || sId === 'manna_basic' || sId === 'sentinel_v1' || sId === 'manna_elite' || sId === 'manna_elite_v1_2')
    ? 'sentinel_v2'
    : sId;
  return !hiddenIds.includes(normalized) && !hiddenIds.includes(sId);
}

router.get('/system/maintenance', async (_req: Request, res: Response) => {
  try {
    const maintenance = await queries.getMaintenanceState();
    res.json(maintenance);
  } catch (error: any) {
    res.status(500).json({ enabled: false, message: 'Maintenance check failed', estimatedReturnTime: 'Asia Session Today' });
  }
});

const ACTIVE_SETUPS_CACHE_TTL_MS = 3_000;
const activeSetupsCache = new Map<string, { ts: number; setups: any[] }>();
const activeSetupsInFlight = new Map<string, Promise<any[]>>();

async function assembleActiveSetups(
  role: string,
  email: string,
  market: string,
  assetVisibility: string
): Promise<any[]> {
  // getAllActiveSetups / getActiveSetups already exclude setups that have a matching outcome
  const [initialRawSetups, hiddenIds, disabledAssets] = await Promise.all([
    market === 'all' ? queries.getAllActiveSetups() : queries.getActiveSetups(market),
    queries.getHiddenStrategyIdsForRole(role, email),
    queries.getDisabledDisplayAssets()
  ]);

  let rawSetups = initialRawSetups;
  if (role === 'super_admin') {
    if (assetVisibility === 'displayed_only') {
      rawSetups = rawSetups.filter(s => !disabledAssets.includes(s.instrument));
    } else if (assetVisibility === 'hidden_only') {
      rawSetups = rawSetups.filter(s => disabledAssets.includes(s.instrument));
    }
  } else {
    rawSetups = rawSetups.filter(s => isStrategyVisible(s.strategy_id, hiddenIds) && !disabledAssets.includes(s.instrument));
  }

  const uniqueInstruments = Array.from(new Set(rawSetups.map((s: any) => s.instrument).filter(Boolean)));
  const uniqueStrategies = Array.from(new Set(rawSetups.map((s: any) => s.strategy_id || 'sentinel_v2')));
  const halvedFloorMap = new Map<string, boolean>();

  const [, ibkrMap] = await Promise.all([
    prefetchLiveQuotesSWR(uniqueInstruments, 1200),
    prefetchIbkrPriceInfoMap(uniqueInstruments),
    Promise.all(
      uniqueStrategies.map(async (stratId) => {
        halvedFloorMap.set(stratId, await queries.isHalvedFloorTp1BeEnabled(stratId));
      })
    )
  ]);

  const enrichedSetups = rawSetups.map((setup: any) => {
    const isAssetDisplayEnabled = !disabledAssets.includes(setup.instrument);
    const { ibkrPrice, isIbkrFresh } = ibkrMap.get(setup.instrument) || { ibkrPrice: null, isIbkrFresh: false };
    const entryPrice = setup.entry_price_recorded || setup.entry_zone_mid;
    const fallbackPrice = (isIbkrFresh && ibkrPrice && ibkrPrice > 0) ? ibkrPrice : (entryPrice || 0);
    const currentPrice = getLiveCurrentPriceSWR(setup.instrument, fallbackPrice);
    let initialStop = setup.initial_stop;

    // If initial_stop is missing or equal to entry (e.g. when stop moved to BE), infer original risk from TP1 / R1
    if (!initialStop || Math.abs(entryPrice - initialStop) < 0.000001) {
      const tpDist = Math.abs((setup.tp1 || 0) - entryPrice);
      const inferredRisk = (setup.r_multiple_1 && setup.r_multiple_1 > 0) ? (tpDist / setup.r_multiple_1) : (tpDist / 2.0);
      initialStop = setup.bias === 'long' ? (entryPrice - inferredRisk) : (entryPrice + inferredRisk);
    }

    const risk = Math.abs(entryPrice - initialStop);
    let unrealizedR: number | undefined = undefined;
    let unrealizedPL: number | undefined = undefined;
    let distanceToEntryR: number | undefined = undefined;

    if (risk > 0) {
      if (currentPrice >= setup.entry_zone_low && currentPrice <= setup.entry_zone_high) {
        distanceToEntryR = 0;
      } else {
        const distPrice = Math.abs(currentPrice - entryPrice);
        distanceToEntryR = Number((distPrice / risk).toFixed(2));
      }
    }

    if (setup.signal_state === 'active') {
      const isLong = setup.bias === 'long';
      const diff = isLong ? (currentPrice - entryPrice) : (entryPrice - currentPrice);

      unrealizedPL = Number(diff.toFixed(5));
      if (risk > 0) {
        unrealizedR = Number((diff / risk).toFixed(2));
      }
    }

    const stratKey = setup.strategy_id || 'sentinel_v2';
    const isTp1BeOnly = halvedFloorMap.get(stratKey) ?? false;
    const beThreshold = setup.strategy_id === 'sentinel_v2' ? 1.5 : 1.0;
    const isEarlyBeEligible = !isTp1BeOnly && (unrealizedR !== undefined && unrealizedR >= beThreshold);

    const isBreakeven = Boolean(
      setup.is_breakeven === 1 ||
      setup.is_breakeven === true ||
      setup.invalidation_reason === 'tp1_hit' ||
      isEarlyBeEligible
    );

    if (isBreakeven && !setup.is_breakeven && setup.signal_state === 'active') {
      setup.is_breakeven = 1;
      if (!setup.initial_stop) {
        setup.initial_stop = setup.stop;
      }
      setup.stop = entryPrice;
      const tbl = (setup.market || '').toLowerCase() === 'forex' ? 'forex_edge_setups' : 'edge_setups';
      queryDb(`UPDATE ${tbl} SET is_breakeven = 1, stop = ?, initial_stop = COALESCE(initial_stop, ?) WHERE id = ?`, [entryPrice, setup.stop, setup.id]).catch(() => {});
    }

    return {
      ...setup,
      current_price: currentPrice,
      ibkr_price: ibkrPrice,
      is_ibkr_fresh: isIbkrFresh,
      feed_source: getLiveFeedSource(setup.instrument),
      unrealized_pl: unrealizedPL,
      unrealizedR: unrealizedR,
      distance_to_entry_r: distanceToEntryR,
      is_breakeven: isBreakeven ? 1 : 0,
      halved_floor_tp1_be: isTp1BeOnly ? 1 : 0,
      asset_display_enabled: isAssetDisplayEnabled
    };
  });

  const finalSetups = enrichedSetups
    .filter((s: any) => {
      const targetR1 = s.r_multiple_1 || 2.0;
      if (s.unrealizedR !== undefined) {
        if (s.unrealizedR >= targetR1 || s.unrealizedR <= -1.0) {
          return false; // Exclude cards that reached 2R (TP1) or -1R (SL)
        }
      }
      return true;
    })
    .map((setup: any) => {
      let metaObj: any = {};
      try { metaObj = typeof setup.metadata === 'string' ? JSON.parse(setup.metadata) : (setup.metadata || {}); } catch {}

      const oppSetup = enrichedSetups.find((other: any) => {
        if (other.id === setup.id) return false;
        const sInst = (setup.instrument || '').toUpperCase();
        const oInst = (other.instrument || '').toUpperCase();
        const sameInst = sInst === oInst;

        const indices = ['ES', 'NQ', 'YM', 'RTY'];
        const positiveDollar = ['EUR/USD', 'GBP/USD', 'AUD/USD', 'NZD/USD'];
        const inverseDollar = ['USD/JPY', 'USD/CAD', 'USD/CHF'];
        const allDollar = [...positiveDollar, ...inverseDollar];

        const sameGroup = (
          (indices.includes(sInst) && indices.includes(oInst)) ||
          (allDollar.includes(sInst) && allDollar.includes(oInst))
        );
        if (!sameInst && !sameGroup) return false;

        const otherStrat = other.strategy_id || 'sentinel_v2';
        const myStrat = setup.strategy_id || 'sentinel_v2';
        if (otherStrat === myStrat) return false;

        const getNorm = (inst: string, bias: string) => {
          const b = (bias || 'long').toLowerCase();
          if (inverseDollar.includes(inst)) return b === 'short' ? 'long' : 'short';
          return b;
        };

        return getNorm(sInst, setup.bias) !== getNorm(oInst, other.bias);
      });

      let opposingStrategyWarning: string | null = null;
      if (oppSetup) {
        const oppStratName = oppSetup.strategy_id === 'manna_snd' ? 'MANNA SND' : 'MANNA ELITE V1.2';
        opposingStrategyWarning = `⚠️ STRATEGY DIVERGENCE: ${oppStratName} currently has an opposing ${oppSetup.bias.toUpperCase()} setup on ${oppSetup.instrument}.`;
      }

      const assetPerf = getDynamicAssetStatusSync(setup.instrument, 'INTRADAY');
      const sessionPerf = getDynamicSessionStatusSync(setup.killzone_origin);
      if (assetPerf) {
        metaObj.asset_perf_status = assetPerf.state;
        metaObj.asset_perf_badge = assetPerf.badgeText;
        metaObj.asset_perf_detail = assetPerf.plainExplanation;
      }
      if (sessionPerf) {
        metaObj.session_perf_status = sessionPerf.state;
        metaObj.session_perf_badge = sessionPerf.badgeText;
        metaObj.session_perf_detail = sessionPerf.plainExplanation;
      }

      return {
        ...setup,
        metadata: JSON.stringify(metaObj),
        opposing_strategy_warning: opposingStrategyWarning,
        correlation_note: metaObj.correlation_note || null,
        correlation_penalty_applied: metaObj.correlation_penalty_applied || false
      };
    });

  const edgeSnapshot =
    process.env.NODE_ENV !== 'test'
      ? getCachedEdgeFinderSnapshotSync()
      : null;
  const edgeScorecards = edgeSnapshot?.scorecards || [];

  const filteredActiveSetups = finalSetups.filter((setup: any) => {
    // Never serve COUNTER_MACRO_BIAS trades on live Signal Cards (they remain tracked in DB & analytics)
    if (edgeScorecards.length > 0 && setup.instrument && setup.bias) {
      const sc = findEdgeFinderScorecard(setup.instrument, edgeScorecards);
      if (sc) {
        const conf = computeSignalCardConfluence(setup.bias, sc);
        if (conf.categoryKey === 'COUNTER_MACRO_BIAS') {
          return false;
        }
      }
    }

    if (setup.signal_state !== 'active' || !setup.current_price || !setup.stop) return true;
    const isLong = (setup.bias || 'long').toLowerCase() === 'long';
    const entryPrice = setup.entry_price_recorded || setup.entry_zone_mid;
    const initialStop = setup.initial_stop || setup.stop;
    const risk = Math.abs(entryPrice - initialStop);
    const tp2 = setup.tp2 || (isLong ? (entryPrice + risk * 3.0) : (entryPrice - risk * 3.0));

    if (isLong) {
      if (setup.current_price >= tp2) return false;
      if (setup.is_breakeven && setup.current_price <= setup.stop) return false;
      if (setup.current_price <= initialStop) return false;
    } else {
      if (setup.current_price <= tp2) return false;
      if (setup.is_breakeven && setup.current_price >= setup.stop) return false;
      if (setup.current_price >= initialStop) return false;
    }
    return true;
  });

  return filteredActiveSetups.sort((a: any, b: any) => (b.conviction_score || 0) - (a.conviction_score || 0));
}

function getAssembledActiveSetupsCached(
  cacheKey: string,
  role: string,
  email: string,
  market: string,
  assetVisibility: string
): Promise<any[]> {
  const useCache = process.env.NODE_ENV !== 'test';
  if (useCache) {
    const cached = activeSetupsCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < ACTIVE_SETUPS_CACHE_TTL_MS) {
      return Promise.resolve(cached.setups);
    }
    const inFlight = activeSetupsInFlight.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }
  }

  const promise = assembleActiveSetups(role, email, market, assetVisibility)
    .then((setups) => {
      if (useCache) {
        if (activeSetupsCache.size > 100) {
          const cutoff = Date.now() - ACTIVE_SETUPS_CACHE_TTL_MS;
          for (const [k, v] of activeSetupsCache.entries()) {
            if (v.ts < cutoff) activeSetupsCache.delete(k);
          }
        }
        activeSetupsCache.set(cacheKey, { ts: Date.now(), setups });
      }
      return setups;
    })
    .finally(() => {
      if (activeSetupsInFlight.get(cacheKey) === promise) {
        activeSetupsInFlight.delete(cacheKey);
      }
    });

  if (useCache) {
    activeSetupsInFlight.set(cacheKey, promise);
  }
  return promise;
}

router.get('/accelerate/active-setups', async (req: Request, res: Response) => {
  try {
    const role = (req.query.role as string) || 'trader';
    const email = (req.query.email as string) || (req.query.userEmail as string) || '';

    if (!email) {
      return res.status(401).json({ success: false, error: 'Authentication required. Please sign in to view live signals.', setups: [] });
    }

    const market = (req.query.market as string) || 'all';
    const assetVisibility = (req.query.asset_visibility || req.query.asset_filter || 'all').toString();
    const cacheKey = role === 'admin'
      ? `${role}:${email.trim().toLowerCase()}:${market}:${assetVisibility}`
      : `${role}:${market}:${assetVisibility}`;
    const needsUserCheck = role !== 'admin' && role !== 'super_admin';

    const [userProfile, maintenance, sortedSetups] = await Promise.all([
      needsUserCheck ? findUserByEmail(email) : Promise.resolve(null),
      queries.getMaintenanceState(),
      getAssembledActiveSetupsCached(cacheKey, role, email, market, assetVisibility)
    ]);

    if (needsUserCheck && userProfile) {
      const isTrialExpired = userProfile.isTrial && (
        userProfile.trialExpired || 
        (userProfile.trialExpiresAt && new Date(userProfile.trialExpiresAt).getTime() <= Date.now())
      );
      if (userProfile.status === 'expired' || isTrialExpired) {
        return res.status(403).json({
          success: false,
          trialExpired: true,
          error: 'Your 14-day free trial has concluded. Please fill out an access request to continue.',
          setups: []
        });
      }
    }

    if (maintenance.enabled && needsUserCheck) {
      return res.json({
        success: true,
        maintenanceMode: true,
        maintenanceMessage: maintenance.message,
        estimatedReturnTime: maintenance.estimatedReturnTime,
        setups: []
      });
    }

    outcomeDetector.triggerBackgroundEvaluation();
    const kz = getCurrentKillzone(new Date());
    
    res.json({
      setups: sortedSetups,
      count: sortedSetups.length,
      killzone: kz?.killzone || 'unknown',
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error', details: error instanceof Error ? error.message : String(error) });
  }
});

router.get('/accelerate/runner-setups', async (req: Request, res: Response) => {
  try {
    const role = (req.query.role as string) || 'trader';
    const email = (req.query.email as string) || (req.query.userEmail as string) || '';
    
    if (!email) {
      return res.status(401).json({ success: false, error: 'Authentication required. Please sign in to view live signals.', setups: [] });
    }

    let [rawSetups, hiddenIds, disabledAssets] = await Promise.all([
      queries.getSetupsByState('runner'),
      queries.getHiddenStrategyIdsForRole(role, email),
      queries.getDisabledDisplayAssets()
    ]);

    // Auto-resolve any runners older than 5 days
    const nowMs = Date.now();
    const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000;
    const activeRunners: any[] = [];

    for (const setup of rawSetups) {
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
      } else {
        activeRunners.push(setup);
      }
    }

    rawSetups = activeRunners;

    if (role !== 'super_admin') {
      rawSetups = rawSetups.filter(s => isStrategyVisible(s.strategy_id, hiddenIds) && !disabledAssets.includes(s.instrument));
    } else {
      rawSetups = rawSetups.filter(s => isStrategyVisible(s.strategy_id, hiddenIds));
    }

    const uniqueInstruments = Array.from(new Set(rawSetups.map((s: any) => s.instrument).filter(Boolean)));
    const [, ibkrMap] = await Promise.all([
      prefetchLiveQuotesSWR(uniqueInstruments, 1200),
      prefetchIbkrPriceInfoMap(uniqueInstruments)
    ]);

    const enrichedSetups = rawSetups.map((setup: any) => {
      const { ibkrPrice, isIbkrFresh } = ibkrMap.get(setup.instrument) || { ibkrPrice: null, isIbkrFresh: false };
      const entryPrice = setup.entry_price_recorded || setup.entry_zone_mid;
      const fallbackPrice = (isIbkrFresh && ibkrPrice && ibkrPrice > 0) ? ibkrPrice : (entryPrice || 0);
      const currentPrice = getLiveCurrentPriceSWR(setup.instrument, fallbackPrice);
      let initialStop = setup.initial_stop || setup.stop;
      const risk = Math.abs(entryPrice - initialStop);

      const isLong = setup.bias === 'long';
      const diff = isLong ? (currentPrice - entryPrice) : (entryPrice - currentPrice);
      const unrealizedPL = Number(diff.toFixed(5));
      const unrealizedR = risk > 0 ? Number((diff / risk).toFixed(2)) : 2.0;

      const decimals = setup.market === 'forex' ? 5 : 2;
      const tp2 = setup.tp2 || Number((isLong ? (entryPrice + risk * 3.0) : (entryPrice - risk * 3.0)).toFixed(decimals));

      return {
        ...setup,
        tp2,
        current_price: currentPrice,
        ibkr_price: ibkrPrice,
        is_ibkr_fresh: isIbkrFresh,
        feed_source: getLiveFeedSource(setup.instrument),
        unrealized_pl: unrealizedPL,
        unrealizedR: unrealizedR,
        is_breakeven: 1,
        asset_display_enabled: !disabledAssets.includes(setup.instrument)
      };
    });

    res.json({
      setups: enrichedSetups,
      count: enrichedSetups.length,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error', details: error instanceof Error ? error.message : String(error) });
  }
});

router.get('/accelerate/past-setups', async (req: Request, res: Response) => {
  try {
    const market = (req.query.market as string) || 'all';
    const role = (req.query.role as string) || 'trader';
    const email = (req.query.email as string) || (req.query.userEmail as string) || '';
    const limit = parseInt(req.query.limit as string) || 50;
    let setups;
    if (market === 'all') {
      setups = await queries.getAllPastSetups(limit);
    } else {
      setups = await queries.getPastSetups(market, limit);
    }
    
    const hiddenIds = await queries.getHiddenStrategyIdsForRole(role, email);
    const disabledAssets = await queries.getDisabledDisplayAssets();
    if (role !== 'super_admin') {
      setups = setups.filter(s => isStrategyVisible(s.strategy_id, hiddenIds) && !disabledAssets.includes(s.instrument));
    } else {
      setups = setups.filter(s => isStrategyVisible(s.strategy_id, hiddenIds));
    }
    
    res.json({ setups, count: setups.length });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error', details: error instanceof Error ? error.message : String(error) });
  }
});

router.get('/setups/:id', async (req: Request, res: Response) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const market = (req.query.market as string) || 'futures';
    
    const setup = await queries.getSetupById(id, market);
    if (!setup) {
      return res.status(404).json({ error: 'Setup not found' });
    }
    
    const history = await queries.getSetupHistory(id, market);
    const outcomes = await queries.getOutcomesBySetup(id);
    
    res.json({ setup, history, outcomes });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error', details: error instanceof Error ? error.message : String(error) });
  }
});

router.get('/candles/:instrument', async (req: Request, res: Response) => {
  try {
    const rawParam = Array.isArray(req.params.instrument) ? req.params.instrument[0] : req.params.instrument;
    const instrument = decodeURIComponent(rawParam);
    const timeframe = (req.query.timeframe as any) || '15m';
    const requestedCount = parseInt(req.query.count as string) || 150;
    const count = Math.max(10, Math.min(requestedCount, 1200));

    // Never let a cold upstream quote stall a fast cached candle response
    const fastQuote = getFastCachedQuoteDetails(instrument);
    const quotePromise = fastQuote
      ? Promise.resolve(fastQuote)
      : Promise.race([
          getLiveQuoteDetails(instrument).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 300)),
        ]);

    const [candles, quote] = await Promise.all([
      getLiveCandles(instrument, timeframe, count),
      quotePromise,
    ]);
    const isForex = instrument.includes('/');
    const feedSource = getLiveFeedSource(instrument);
    const isCt = isForex ? isCtraderConnected() : feedSource === 'synthesized_cfd';
    const provider = isForex
      ? (isCt ? 'IC MARKETS RAW ECN' : 'TWELVE DATA')
      : (feedSource === 'synthesized_cfd' ? 'SYNTHESIZED CFD (IC MARKETS)' : 'FUTURES (DELAYED)');
    const marketOpen = isTradingSessionActive(isForex ? 'forex' : 'futures');
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      instrument,
      timeframe,
      candles,
      quote,
      provider,
      feed_source: feedSource,
      isCtrader: isCt,
      serverTimeMs: Date.now(),
      marketOpen,
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch candles', details: error instanceof Error ? error.message : String(error) });
  }
});

router.get('/quotes', async (req: Request, res: Response) => {
  try {
    const rawList = typeof req.query.instruments === 'string' ? req.query.instruments : '';
    const instruments = Array.from(
      new Set(
        rawList
          .split(',')
          .map((s) => decodeURIComponent(s.trim()))
          .filter(Boolean)
      )
    ).slice(0, 12);

    if (instruments.length === 0) {
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ quotes: {}, serverTimeMs: Date.now() });
    }

    await prefetchLiveQuotes(instruments).catch(() => {});

    const quotes: Record<string, { quote: any; provider: string; feed_source: string; isCtrader: boolean; marketOpen: boolean }> = {};
    await Promise.all(
      instruments.map(async (instrument) => {
        const quote = getFastCachedQuoteDetails(instrument) ?? (await getLiveQuoteDetails(instrument).catch(() => null));
        const isForex = instrument.includes('/');
        const feedSource = getLiveFeedSource(instrument);
        const isCt = isForex ? isCtraderConnected() : feedSource === 'synthesized_cfd';
        quotes[instrument] = {
          quote,
          provider: isForex
            ? (isCt ? 'IC MARKETS RAW ECN' : 'TWELVE DATA')
            : (feedSource === 'synthesized_cfd' ? 'SYNTHESIZED CFD (IC MARKETS)' : 'FUTURES (DELAYED)'),
          feed_source: feedSource,
          isCtrader: isCt,
          marketOpen: isTradingSessionActive(isForex ? 'forex' : 'futures'),
        };
      })
    );

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      quotes,
      serverTimeMs: Date.now(),
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch batch quotes', details: error instanceof Error ? error.message : String(error) });
  }
});

router.post('/candles/warm', async (req: Request, res: Response) => {
  try {
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    const validTfs = new Set(['1m', '5m', '15m', '1h', '4h', '1d']);
    const items = rawItems
      .filter((it: any) => it && typeof it.instrument === 'string' && validTfs.has(it.timeframe))
      .slice(0, 16)
      .map((it: any) => ({
        instrument: String(it.instrument),
        timeframe: it.timeframe as '1m' | '5m' | '15m' | '1h' | '4h' | '1d',
        count: typeof it.count === 'number' ? Math.min(Math.max(it.count, 50), 400) : 300,
      }));

    if (items.length > 0) {
      warmChartCandles(items).catch(() => {});
    }
    res.status(202).json({ accepted: items.length });
  } catch (error) {
    res.status(500).json({ error: 'Failed to queue candle warm-up' });
  }
});

router.get('/quote/:instrument', async (req: Request, res: Response) => {
  try {
    const rawParam = Array.isArray(req.params.instrument) ? req.params.instrument[0] : req.params.instrument;
    const instrument = decodeURIComponent(rawParam);
    const quote = await getLiveQuoteDetails(instrument).catch(() => null);
    const isForex = instrument.includes('/');
    const feedSource = getLiveFeedSource(instrument);
    const isCt = isForex ? isCtraderConnected() : feedSource === 'synthesized_cfd';
    const provider = isForex
      ? (isCt ? 'IC MARKETS RAW ECN' : 'TWELVE DATA')
      : (feedSource === 'synthesized_cfd' ? 'SYNTHESIZED CFD (IC MARKETS)' : 'FUTURES (DELAYED)');
    const marketOpen = isTradingSessionActive(isForex ? 'forex' : 'futures');
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      instrument,
      quote,
      provider,
      feed_source: feedSource,
      isCtrader: isCt,
      serverTimeMs: Date.now(),
      marketOpen,
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch quote', details: error instanceof Error ? error.message : String(error) });
  }
});

router.get('/accelerate/decision-matrix', async (req: Request, res: Response) => {
  try {
    const market = (req.query.market as string) || 'all';
    const role = (req.query.role as string) || 'trader';
    const email = (req.query.email as string) || (req.query.userEmail as string) || '';
    
    let [rawSetups, hiddenIds, disabledAssets] = await Promise.all([
      market === 'all' ? queries.getAllActiveSetups() : queries.getActiveSetups(market),
      queries.getHiddenStrategyIdsForRole(role, email),
      queries.getDisabledDisplayAssets()
    ]);

    if (role !== 'super_admin') {
      rawSetups = rawSetups.filter(s => isStrategyVisible(s.strategy_id, hiddenIds) && !disabledAssets.includes(s.instrument));
    } else {
      rawSetups = rawSetups.filter(s => isStrategyVisible(s.strategy_id, hiddenIds));
    }

    const uniqueInstruments = Array.from(new Set(rawSetups.map((s: any) => s.instrument).filter(Boolean)));
    const [, ibkrMap] = await Promise.all([
      prefetchLiveQuotesSWR(uniqueInstruments, 1200),
      prefetchIbkrPriceInfoMap(uniqueInstruments)
    ]);

    const priceMap: Record<string, number> = {};
    const enrichedSetups = rawSetups.map((setup: any) => {
      const { ibkrPrice, isIbkrFresh } = ibkrMap.get(setup.instrument) || { ibkrPrice: null, isIbkrFresh: false };
      const entryPrice = setup.entry_price_recorded || setup.entry_zone_mid;
      const fallbackPrice = (isIbkrFresh && ibkrPrice && ibkrPrice > 0) ? ibkrPrice : (entryPrice || 0);
      const currentPrice = getLiveCurrentPriceSWR(setup.instrument, fallbackPrice);
      if (currentPrice) {
        priceMap[setup.instrument] = currentPrice;
      }
      return {
        ...setup,
        current_price: currentPrice,
        ibkr_price: ibkrPrice,
        is_ibkr_fresh: isIbkrFresh,
        feed_source: getLiveFeedSource(setup.instrument)
      };
    });

    const matrixItems = calculateAssetMatrix(enrichedSetups, priceMap);
    const topFocus = matrixItems.length > 0 ? matrixItems[0] : null;

    res.json({
      matrix: matrixItems,
      topFocus,
      count: matrixItems.length,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({ error: 'Internal server error', details: error instanceof Error ? error.message : String(error) });
  }
});

router.get('/diagnostics/ibkr', (req: Request, res: Response) => {
  try {
    res.json(getIBKRGatewayStatus());
  } catch (error: any) {
    res.status(500).json({ error: error.message || String(error) });
  }
});

router.get('/scan-status', async (_req: Request, res: Response) => {
  try {
    const now = new Date();
    const currentKz = getCurrentKillzone(now);
    const nextBoundary = getNextKillzoneBoundary(now);
    
    // Fetch last completed publish runs from DB
    const recentRuns = await queries.getRecentPublishRuns(10);
    const lastRun = recentRuns.find((r: any) => r.run_state !== 'running' && r.run_state !== 'failed') || (recentRuns.length > 0 ? recentRuns[0] : null);
    const lastScheduledRun = recentRuns.find((r: any) => (r.trigger_type === 'scheduled' || !r.trigger_type) && r.run_state !== 'running') || null;
    const lastManualRun = recentRuns.find((r: any) => r.trigger_type === 'manual' && r.run_state !== 'running') || null;

    // Dynamic pre-news scan status
    const earlyStatus = earlyScanService.getStatus(now);

    res.json({
      success: true,
      serverTime: now.toISOString(),
      currentKillzone: currentKz,
      nextBoundary,
      lastRun: lastRun ? {
        id: lastRun.id,
        run_timestamp: lastRun.run_timestamp,
        created_at: lastRun.created_at,
        killzone: lastRun.killzone,
        market: lastRun.market,
        trigger_type: lastRun.trigger_type || 'scheduled',
        run_mode: lastRun.run_mode,
        run_state: lastRun.run_state,
        setups_created: lastRun.setups_created || 0,
        setups_invalidated: lastRun.setups_invalidated || 0,
        setups_preserved: lastRun.setups_preserved || 0
      } : null,
      lastScheduledRun: lastScheduledRun ? {
        id: lastScheduledRun.id,
        run_timestamp: lastScheduledRun.run_timestamp,
        created_at: lastScheduledRun.created_at,
        killzone: lastScheduledRun.killzone,
        market: lastScheduledRun.market,
        trigger_type: 'scheduled',
        setups_created: lastScheduledRun.setups_created || 0
      } : null,
      lastManualRun: lastManualRun ? {
        id: lastManualRun.id,
        run_timestamp: lastManualRun.run_timestamp,
        created_at: lastManualRun.created_at,
        killzone: lastManualRun.killzone,
        market: lastManualRun.market,
        trigger_type: 'manual',
        setups_created: lastManualRun.setups_created || 0
      } : null,
      earlyScan: {
        hasEarlyScanToday: earlyStatus.hasEarlyScanToday,
        isEarlyScanNeeded: earlyStatus.isEarlyScanNeeded,
        hasCompletedToday: earlyStatus.hasCompletedToday,
        scanHour: earlyStatus.scanHour,
        scanMinute: earlyStatus.scanMinute,
        earlyScanTimeET: earlyStatus.earlyScanTimeET,
        isStandardTimeScan: earlyStatus.isStandardTimeScan
      }
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || String(error) });
  }
});

// ============================================================================
// PUBLIC / CLIENT VERIFIED RECORD WALL ROUTES
// ============================================================================

router.get('/record-wall', async (req: Request, res: Response) => {
  try {
    const summaryOnly = req.query.summaryOnly === '1' || req.query.summaryOnly === 'true';
    if (summaryOnly) {
      const { getPublicRecordWallSummary } = await import('../analytics/daily-ledger-service');
      const summary = await getPublicRecordWallSummary();
      return res.json({
        success: true,
        isAvailable: Boolean(summary.enabled && summary.publishedDayCount > 0),
        enabled: summary.enabled,
        publishedDayCount: summary.publishedDayCount,
        availableDays: summary.availableDays,
      });
    }

    const { getPublicRecordWall } = await import('../analytics/daily-ledger-service');
    const day = req.query.day ? String(req.query.day) : undefined;
    const market = (req.query.market ? String(req.query.market) : 'all') as 'all' | 'futures' | 'forex';
    const style = (req.query.style ? String(req.query.style) : 'all') as 'all' | 'intraday' | 'scalp' | 'swing';
    const status = req.query.status ? String(req.query.status) : 'all';

    const wall = await getPublicRecordWall({ day, market, style, status });
    return res.json({ success: true, ...wall });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error?.message || String(error) });
  }
});

router.get('/record-wall/:day/export', async (req: Request, res: Response) => {
  try {
    const day = String(req.params.day || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      return res.status(400).json({ success: false, error: 'Valid YYYY-MM-DD day parameter is required' });
    }
    const { getPublicRecordWallDay, formatDailyLedgerCsv } = await import('../analytics/daily-ledger-service');
    const market = (req.query.market ? String(req.query.market) : 'all') as 'all' | 'futures' | 'forex';
    const style = (req.query.style ? String(req.query.style) : 'all') as 'all' | 'intraday' | 'scalp' | 'swing';
    const status = req.query.status ? String(req.query.status) : 'all';

    const result = await getPublicRecordWallDay(day, { market, style, status });
    if (!result.enabled || !result.published || !result.ledger) {
      return res.status(404).json({ success: false, error: 'Published record wall day not found or disabled' });
    }

    const csv = formatDailyLedgerCsv(result.ledger);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="manna-verified-record-${day}.csv"`);
    return res.send(csv);
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error?.message || String(error) });
  }
});

router.get('/record-wall/:day', async (req: Request, res: Response) => {
  try {
    const day = String(req.params.day || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      return res.status(400).json({ success: false, error: 'Valid YYYY-MM-DD day parameter is required' });
    }
    const { getPublicRecordWallDay } = await import('../analytics/daily-ledger-service');
    const market = (req.query.market ? String(req.query.market) : 'all') as 'all' | 'futures' | 'forex';
    const style = (req.query.style ? String(req.query.style) : 'all') as 'all' | 'intraday' | 'scalp' | 'swing';
    const status = req.query.status ? String(req.query.status) : 'all';

    const result = await getPublicRecordWallDay(day, { market, style, status });
    if (!result.enabled || !result.published || !result.ledger) {
      return res.status(404).json({ success: false, error: 'Published record wall day not found or disabled' });
    }

    return res.json({ success: true, ...result });
  } catch (error: any) {
    return res.status(500).json({ success: false, error: error?.message || String(error) });
  }
});

export default router;

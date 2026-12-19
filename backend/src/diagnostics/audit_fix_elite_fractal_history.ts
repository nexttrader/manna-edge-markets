import dotenv from 'dotenv';
import path from 'path';
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import { queryDb } from '../db/database';
import { getInstrumentSpread } from '../discovery/spread-helper';
import { resolveYahooSymbol } from '../analytics/candle-excursion-service';
import {
  checkTradeSpansTier1News,
  findFirstFutures410CloseBetween,
} from '../scheduler/elite-fractal-news';

interface Bar {
  ts: number;
  iso: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

const YAHOO_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
  Accept: 'application/json',
};

async function fetchYahooBars(instrument: string, interval: '1m' | '5m' | '15m', range: string): Promise<Bar[]> {
  const sym = resolveYahooSymbol(instrument);
  const url = `https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?interval=${interval}&range=${range}`;
  try {
    const res = await fetch(url, { headers: YAHOO_HEADERS });
    if (!res.ok) {
      console.warn(`[fetch] ${instrument} (${sym}) ${interval}/${range} -> HTTP ${res.status}`);
      return [];
    }
    const json: any = await res.json();
    const r = json?.chart?.result?.[0];
    const q = r?.indicators?.quote?.[0];
    const ts: number[] = r?.timestamp || [];
    const bars: Bar[] = [];
    for (let i = 0; i < ts.length; i++) {
      const o = q?.open?.[i];
      const h = q?.high?.[i];
      const l = q?.low?.[i];
      const c = q?.close?.[i];
      if (o != null && h != null && l != null && c != null && Number.isFinite(c) && h > 0 && l > 0) {
        bars.push({
          ts: ts[i] * 1000,
          iso: new Date(ts[i] * 1000).toISOString(),
          open: Number(o),
          high: Number(h),
          low: Number(l),
          close: Number(c),
        });
      }
    }
    bars.sort((a, b) => a.ts - b.ts);
    return bars;
  } catch (err: any) {
    console.warn(`[fetch] ${instrument} (${sym}) ${interval}/${range} failed: ${err?.message}`);
    return [];
  }
}

function getBestBarStream(
  entryMs: number,
  exitMs: number,
  bars1m: Bar[],
  bars5m: Bar[],
  bars15m: Bar[]
): { bars: Bar[]; tf: '1m' | '5m' | '15m' | 'none' } {
  const pick = (list: Bar[], padMs: number) => {
    if (!list.length) return [];
    const first = list[0].ts;
    const last = list[list.length - 1].ts;
    // Must cover entry time (within tolerance)
    if (first > entryMs + padMs || last < entryMs) return [];
    return list.filter((b) => b.ts >= entryMs - padMs && b.ts <= exitMs + padMs * 2);
  };
  const m1 = pick(bars1m, 60_000);
  if (m1.length >= 2) return { bars: m1, tf: '1m' };
  const m5 = pick(bars5m, 5 * 60_000);
  if (m5.length >= 2) return { bars: m5, tf: '5m' };
  const m15 = pick(bars15m, 15 * 60_000);
  if (m15.length >= 2) return { bars: m15, tf: '15m' };
  return { bars: [], tf: 'none' };
}

function roundPx(v: number, instrument: string, market: string): number {
  const digits = instrument.includes('JPY') ? 3 : market === 'forex' ? 5 : 2;
  return Number(v.toFixed(digits));
}

async function run() {
  const dryRun = process.argv.includes('--dry-run');
  console.log(`\n=== Elite Fractal Historical Audit & Fix (${dryRun ? 'DRY RUN' : 'APPLYING TO SUPABASE'}) ===\n`);

  const rows = await queryDb<any>(
    `SELECT * FROM superadmin_edge_setups WHERE signal_state IN ('resolved', 'invalidated') ORDER BY COALESCE(entry_triggered_at, created_at) ASC`
  );
  console.log(`Loaded ${rows.length} resolved/invalidated Elite Fractal rows.`);

  const instruments = Array.from(new Set(rows.map((r: any) => String(r.instrument))));
  console.log(`Preloading historical Yahoo Finance candles for ${instruments.length} instruments...`);

  const bars1mMap = new Map<string, Bar[]>();
  const bars5mMap = new Map<string, Bar[]>();
  const bars15mMap = new Map<string, Bar[]>();

  for (const inst of instruments) {
    const [b1, b5] = await Promise.all([
      fetchYahooBars(inst, '1m', '7d'),
      fetchYahooBars(inst, '5m', '60d'),
    ]);
    bars1mMap.set(inst, b1);
    bars5mMap.set(inst, b5);
    bars15mMap.set(inst, []); // fallback populated only if needed
    console.log(
      `  ${inst.padEnd(8)} -> 1m: ${String(b1.length).padStart(5)} bars | 5m: ${String(b5.length).padStart(5)} bars` +
        (b5.length ? ` (from ${b5[0].iso.slice(0, 10)})` : '')
    );
    await new Promise((r) => setTimeout(r, 120));
  }

  const nowIso = new Date().toISOString();
  const stats = {
    total: rows.length,
    verified_1m: 0,
    verified_5m: 0,
    verified_15m: 0,
    corrected_mae_stop: 0,
    legacy_no_candles: 0,
    changed: 0,
    win_to_loss: 0,
    loss_to_win: 0,
    tp2_to_tp1: 0,
    tp1_to_tp2: 0,
    newsTagged: 0,
    futures410Captured: 0,
    tpAnchoredCount: 0,
    beforeR_all: 0,
    afterR_all: 0,
    beforeR_fx: 0,
    afterR_fx: 0,
    beforeR_fut: 0,
    afterR_fut: 0,
    beforeWins_fx: 0,
    afterWins_fx: 0,
    beforeWins_fut: 0,
    afterWins_fut: 0,
    changes: [] as Array<{
      id: string;
      instrument: string;
      market: string;
      date: string;
      from: string;
      to: string;
      fromR: number;
      toR: number;
      status: string;
      reason: string;
    }>,
  };

  for (const row of rows) {
    const market: 'forex' | 'futures' = row.market === 'forex' || String(row.instrument).includes('/') ? 'forex' : 'futures';
    const isLong = String(row.bias || 'short').toLowerCase() === 'long';
    const inst = String(row.instrument);
    const spread = getInstrumentSpread(inst);

    let meta: any = {};
    try {
      meta = row.metadata ? JSON.parse(row.metadata) : {};
    } catch {
      meta = {};
    }

    // Save raw pre-audit snapshot once (idempotent!)
    if (!meta.raw_pre_audit) {
      meta.raw_pre_audit = {
        invalidation_reason: row.invalidation_reason || meta.outcome_type || null,
        exit_reason: row.exit_reason || null,
        exit_price: row.exit_price ?? meta.exit_price ?? null,
        resolved_at: row.resolved_at || null,
        realized_r: row.realized_r ?? meta.realized_r ?? null,
        mae: row.mae ?? meta.mae_r ?? null,
        mfe: row.mfe ?? meta.mfe_r ?? null,
        tp1: row.tp1 ?? null,
        tp2: row.tp2 ?? null,
        captured_at: nowIso,
      };
    }

    const raw = meta.raw_pre_audit;
    const rawReason = String(raw.invalidation_reason || 'sl_hit').toLowerCase();
    const rawR = Number(raw.realized_r ?? (rawReason.includes('tp2') ? 2.2 : rawReason.includes('tp1') ? 1.6 : rawReason.includes('be') ? 0 : -1));
    const rawMae = raw.mae !== null && raw.mae !== undefined && Number.isFinite(Number(raw.mae)) ? Number(raw.mae) : null;

    const entryPrice = Number(row.entry_price_recorded || row.entry_zone_mid || 0);
    const initialStop = Number(row.initial_stop || row.stop || 0);
    const r1 = Number(row.r_multiple_1 || 2.0);
    const r2 = Number(row.r_multiple_2 || 3.0);
    const risk = entryPrice > 0 && initialStop > 0 ? Math.abs(entryPrice - initialStop) : 0;

    // Anchored TP1 & TP2 from actual recorded fill price
    const anchoredTp1 = risk > 0 ? roundPx(isLong ? entryPrice + r1 * risk : entryPrice - r1 * risk, inst, market) : Number(row.tp1 || 0);
    const anchoredTp2 = risk > 0 ? roundPx(isLong ? entryPrice + r2 * risk : entryPrice - r2 * risk, inst, market) : Number(row.tp2 || 0);
    const origTp1 = Number(raw.tp1 || row.tp1 || 0);
    const tpMismatchR = risk > 0 && origTp1 > 0 ? Math.abs((isLong ? origTp1 - entryPrice : entryPrice - origTp1) / risk - r1) : 0;
    if (tpMismatchR > 0.08) {
      stats.tpAnchoredCount++;
      meta.recalculated_tp1_from_fill = anchoredTp1;
      meta.recalculated_tp2_from_fill = anchoredTp2;
      meta.orig_tp1_r_from_fill = Number(((isLong ? origTp1 - entryPrice : entryPrice - origTp1) / risk).toFixed(2));
    }

    const entryTimeIso = row.entry_triggered_at || row.created_at;
    const origExitIso = raw.resolved_at || row.resolved_at || entryTimeIso;
    const entryMs = new Date(entryTimeIso).getTime();
    const origExitMs = new Date(origExitIso).getTime();

    // News window check (spans ±5m around official CPI, NFP, FOMC)
    const news = checkTradeSpansTier1News(new Date(entryMs), new Date(origExitMs), 5, 5);
    const isNewsWindow = news.spansNews ? 1 : 0;
    const newsEventName = news.eventName || null;
    if (news.spansNews) stats.newsTagged++;

    // Historical candle replay
    const { bars, tf } = getBestBarStream(
      entryMs,
      Math.max(origExitMs, entryMs + 48 * 3_600_000),
      bars1mMap.get(inst) || [],
      bars5mMap.get(inst) || [],
      bars15mMap.get(inst) || []
    );

    let newReason = rawReason;
    let newR = rawR;
    let newExitPrice = Number(raw.exit_price || row.exit_price || entryPrice);
    let newResolvedAt = origExitIso;
    let newMae = rawMae;
    let newMfe = raw.mfe !== null && raw.mfe !== undefined ? Number(raw.mfe) : null;
    let auditStatus = 'legacy_no_candles';
    let correctionReason = '';

    // Capture Futures 4:10 PM ET close price even if outcome itself didn't change
    const f410 = market === 'futures' ? findFirstFutures410CloseBetween(entryMs, origExitMs) : null;

    if (tf !== 'none' && bars.length > 0 && risk > 0) {
      auditStatus = tf === '1m' ? 'verified_1m' : tf === '5m' ? 'verified_5m' : 'verified_15m';
      if (tf === '1m') stats.verified_1m++;
      else if (tf === '5m') stats.verified_5m++;
      else stats.verified_15m++;

      // Replay strictly chronologically with Bid/Ask spread adjustment & SL-first conservative tie-breaking
      let hitTp1 = false;
      let tp1AtIso: string | null = null;
      let resolved = false;
      let maxFavR = 0;
      let maxAdvR = 0;

      // Also track exact 4:10 PM ET bar price if this futures trade crossed 4:10 PM ET
      let close410Bar: Bar | null = null;

      for (const b of bars) {
        if (b.ts < entryMs) continue;

        if (f410 && !close410Bar && b.ts <= f410.closeMs) {
          close410Bar = b;
        } else if (f410 && !close410Bar && b.ts > f410.closeMs) {
          close410Bar = b;
        }

        // For SHORT: exit price is Ask = bidCandle + spread. For LONG: exit price is Bid = bidCandle.
        const barHigh = isLong ? b.high : b.high + spread;
        const barLow = isLong ? b.low : b.low + spread;

        const adv = isLong ? Math.max(0, entryPrice - barLow) : Math.max(0, barHigh - entryPrice);
        const fav = isLong ? Math.max(0, barHigh - entryPrice) : Math.max(0, entryPrice - barLow);
        if (adv / risk > maxAdvR) maxAdvR = adv / risk;
        if (fav / risk > maxFavR) maxFavR = fav / risk;

        const activeStop = hitTp1 ? entryPrice : initialStop;

        const hitSl = isLong ? barLow <= activeStop : barHigh >= activeStop;
        const hitTarget2 = isLong ? barHigh >= anchoredTp2 : barLow <= anchoredTp2;
        const hitTarget1 = !hitTp1 && (isLong ? barHigh >= anchoredTp1 : barLow <= anchoredTp1);

        // SL-first conservative tie-break inside the same candle
        if (hitSl) {
          resolved = true;
          newExitPrice = activeStop;
          newResolvedAt = b.iso;
          if (hitTp1) {
            newReason = 'tp1_hit';
            newR = Number((0.80 * r1).toFixed(2));
          } else {
            newReason = 'sl_hit';
            newR = -1.0;
          }
          break;
        }

        if (hitTarget2) {
          resolved = true;
          newReason = 'tp2_hit';
          newR = Number(((0.80 * r1) + (0.20 * r2)).toFixed(2));
          newExitPrice = anchoredTp2;
          newResolvedAt = b.iso;
          break;
        }

        if (hitTarget1) {
          hitTp1 = true;
          tp1AtIso = b.iso;
        }
      }

      if (resolved) {
        newMae = Number(maxAdvR.toFixed(2));
        newMfe = Number(maxFavR.toFixed(2));
        if (tp1AtIso) meta.tp1_hit_at_verified = tp1AtIso;
        if (newReason !== rawReason || Math.abs(newR - rawR) > 0.01) {
          correctionReason = `Chronological ${tf} candle replay with spread (${spread}) & anchored TP`;
        }
      } else {
        // Candles didn't reach either level (e.g. Yahoo futures lag / end-of-window gap) — fall back to raw unless MAE>=1.0
        if ((rawReason.includes('tp1') || rawReason.includes('tp2')) && rawMae !== null && rawMae >= 1.0) {
          newReason = 'sl_hit';
          newR = -1.0;
          newExitPrice = initialStop;
          auditStatus = 'corrected_mae_stop';
          correctionReason = `Recorded MAE (${rawMae.toFixed(2)}R) breached stop loss (-1.00R) before exit`;
        }
      }

      // Store verified 4:10 PM ET Futures close snapshot if trade crossed 4:10 PM ET
      if (f410 && close410Bar) {
        // If trade actually hit SL/TP before 4:10 PM ET during verified replay, mark no overnight hold
        const finalExitMs = new Date(newResolvedAt).getTime();
        if (finalExitMs > f410.closeMs) {
          const px410 = isLong ? close410Bar.close : close410Bar.close + spread;
          const r410Raw = (isLong ? px410 - entryPrice : entryPrice - px410) / risk;
          // If TP1 was already hit BEFORE 4:10 PM ET, 80% is already banked!
          const tp1Before410 = tp1AtIso && new Date(tp1AtIso).getTime() <= f410.closeMs;
          const r410 = tp1Before410
            ? Number((0.80 * r1 + 0.20 * Math.max(0, r410Raw)).toFixed(2))
            : Number(Math.max(-1.0, Math.min(r2, r410Raw)).toFixed(2));
          meta.futures_410pm_et_price = roundPx(px410, inst, market);
          meta.futures_410pm_et_r = r410;
          meta.futures_410pm_et_at = new Date(f410.closeMs).toISOString();
          meta.futures_410pm_et_date = f410.dateStr;
          meta.futures_410pm_et_tf = tf;
          stats.futures410Captured++;
        }
      }
    } else {
      // No candle data (>60 days old) — still fix indisputable MAE >= 1.00R wins!
      if ((rawReason.includes('tp1') || rawReason.includes('tp2')) && rawMae !== null && rawMae >= 1.0) {
        newReason = 'sl_hit';
        newR = -1.0;
        newExitPrice = initialStop;
        auditStatus = 'corrected_mae_stop';
        stats.corrected_mae_stop++;
        correctionReason = `Legacy (>60d) win had recorded MAE=${rawMae.toFixed(2)}R >= 1.00R — flipped to SL`;
      } else {
        stats.legacy_no_candles++;
      }
    }

    // Track before/after stats
    stats.beforeR_all += rawR;
    stats.afterR_all += newR;
    if (market === 'forex') {
      stats.beforeR_fx += rawR;
      stats.afterR_fx += newR;
      if (rawR > 0) stats.beforeWins_fx++;
      if (newR > 0) stats.afterWins_fx++;
    } else {
      stats.beforeR_fut += rawR;
      stats.afterR_fut += newR;
      if (rawR > 0) stats.beforeWins_fut++;
      if (newR > 0) stats.afterWins_fut++;
    }

    const wasChanged = newReason !== rawReason || Math.abs(newR - rawR) > 0.01;
    if (wasChanged) {
      stats.changed++;
      if (rawR > 0 && newR < 0) stats.win_to_loss++;
      else if (rawR < 0 && newR > 0) stats.loss_to_win++;
      else if (rawReason.includes('tp2') && newReason.includes('tp1')) stats.tp2_to_tp1++;
      else if (rawReason.includes('tp1') && newReason.includes('tp2')) stats.tp1_to_tp2++;
      stats.changes.push({
        id: row.id,
        instrument: inst,
        market,
        date: String(origExitIso).slice(0, 10),
        from: rawReason,
        to: newReason,
        fromR: rawR,
        toR: newR,
        status: auditStatus,
        reason: correctionReason,
      });
    }

    // Update metadata cleanly
    meta.outcome_type = newReason;
    meta.realized_r = newR;
    meta.exit_price = newExitPrice;
    meta.exit_time = newResolvedAt;
    meta.mae_r = newMae;
    meta.mfe_r = newMfe;
    meta.spread_at_entry = spread;
    meta.is_news_window = Boolean(isNewsWindow);
    meta.news_event_name = newsEventName;
    meta.audit_status = auditStatus;
    meta.audit_verified_at = nowIso;
    meta.audit_changed = wasChanged;
    if (correctionReason) meta.audit_correction_reason = correctionReason;
    if (newReason === 'sl_hit') {
      delete meta.tp1_hit_at;
    }

    const durMin = Number((Math.max(1, new Date(newResolvedAt).getTime() - entryMs) / 60000).toFixed(1));

    if (!dryRun) {
      await queryDb(
        `UPDATE superadmin_edge_setups
         SET invalidation_reason = ?,
             exit_reason = ?,
             exit_price = ?,
             resolved_at = ?,
             realized_r = ?,
             mae = ?,
             mfe = ?,
             duration_min = ?,
             tp1 = ?,
             tp2 = ?,
             spread_at_entry = ?,
             is_news_window = ?,
             news_event_name = ?,
             audit_status = ?,
             audit_verified_at = ?,
             metadata = ?
         WHERE id = ?`,
        [
          newReason,
          newReason,
          newExitPrice,
          newResolvedAt,
          newR,
          newMae,
          newMfe,
          durMin,
          anchoredTp1,
          anchoredTp2,
          spread,
          isNewsWindow,
          newsEventName,
          auditStatus,
          nowIso,
          JSON.stringify(meta),
          row.id,
        ]
      );
    }
  }

  console.log('\n=== AUDIT SUMMARY ===');
  console.log(`Total trades audited:       ${stats.total}`);
  console.log(`  Verified via 1m candles:  ${stats.verified_1m}`);
  console.log(`  Verified via 5m candles:  ${stats.verified_5m}`);
  console.log(`  Verified via 15m candles: ${stats.verified_15m}`);
  console.log(`  Legacy MAE>=1R fixed:     ${stats.corrected_mae_stop}`);
  console.log(`  Legacy (>60d no candles): ${stats.legacy_no_candles}`);
  console.log(`Outcomes corrected:         ${stats.changed}`);
  console.log(`  Win -> Loss (SL first):   ${stats.win_to_loss}`);
  console.log(`  Loss -> Win (no SL hit):  ${stats.loss_to_win}`);
  console.log(`  TP2 -> TP1:               ${stats.tp2_to_tp1}`);
  console.log(`  TP1 -> TP2:               ${stats.tp1_to_tp2}`);
  console.log(`TP anchored to fill price:  ${stats.tpAnchoredCount}`);
  console.log(`Tier-1 News (±5m) tagged:   ${stats.newsTagged}`);
  console.log(`Futures 4:10 PM ET prices:  ${stats.futures410Captured}`);
  console.log('\n--- Total R (All-Time) ---');
  console.log(`  ALL:     ${stats.beforeR_all.toFixed(2)}R  -->  ${stats.afterR_all.toFixed(2)}R`);
  console.log(`  FOREX:   ${stats.beforeR_fx.toFixed(2)}R (${stats.beforeWins_fx}W)  -->  ${stats.afterR_fx.toFixed(2)}R (${stats.afterWins_fx}W)`);
  console.log(`  FUTURES: ${stats.beforeR_fut.toFixed(2)}R (${stats.beforeWins_fut}W)  -->  ${stats.afterR_fut.toFixed(2)}R (${stats.afterWins_fut}W)`);

  if (stats.changes.length > 0) {
    console.log('\n--- Sample Corrections (first 25) ---');
    for (const c of stats.changes.slice(0, 25)) {
      console.log(`  ${c.date} | ${c.instrument.padEnd(7)} | ${c.from.padEnd(7)} (${c.fromR.toFixed(2)}R) -> ${c.to.padEnd(7)} (${c.toR.toFixed(2)}R) | ${c.status}`);
    }
  }
  console.log('\nDone.');
  process.exit(0);
}

run().catch((err) => {
  console.error('Audit script failed:', err);
  process.exit(1);
});

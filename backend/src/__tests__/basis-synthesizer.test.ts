import assert from 'node:assert/strict';
import {
    roundToTick,
    updateBasisFromAlignedBars,
    synthesizeFuturesQuote,
    synthesizeFuturesCandles,
    getFreshBasis,
    getBasisSynthesizerStatus,
    resetBasisSynthesizerForTests,
} from '../discovery/basis-synthesizer';
import type { Candle } from '../discovery/types';

function makeBar(iso: string, close: number, spread = 1): Candle {
    return {
        timestamp: iso,
        open: close,
        high: close + spread,
        low: close - spread,
        close,
        volume: 100,
    };
}

resetBasisSynthesizerForTests();

// 1. Exact CME tick rounding
assert.equal(roundToTick(21450.13, 0.25, 2), 21450.25, 'NQ should round to 0.25 tick');
assert.equal(roundToTick(21450.11, 0.25, 2), 21450.0, 'NQ should round down to 0.25 tick');
assert.equal(roundToTick(44123.6, 1.0, 0), 44124, 'YM should round to 1.0 tick');
assert.equal(roundToTick(2415.07, 0.1, 2), 2415.1, 'RTY should round to 0.10 tick');
assert.equal(roundToTick(54.123, 0.005, 3), 54.125, 'SI should round to 0.005 tick');
assert.equal(roundToTick(71.234, 0.01, 2), 71.23, 'CL should round to 0.01 tick');

// 2. Timestamp-aligned rolling median basis (ignores unmatched bars & spikes)
const futBars: Candle[] = [
    makeBar('2026-12-10T14:30:00.000Z', 21100.0),
    makeBar('2026-12-10T14:31:00.000Z', 21102.0),
    makeBar('2026-12-10T14:32:00.000Z', 21105.0),
    makeBar('2026-12-10T14:33:00.000Z', 21140.0), // one-bar spike (+35 above normal basis)
    makeBar('2026-12-10T14:34:00.000Z', 21106.0),
    makeBar('2026-12-10T14:59:00.000Z', 21999.0), // unmatched timestamp — must be ignored
];
const cfdBars: Candle[] = [
    makeBar('2026-12-10T14:30:00.000Z', 21000.0), // basis 100
    makeBar('2026-12-10T14:31:00.000Z', 21001.5), // basis 100.5
    makeBar('2026-12-10T14:32:00.000Z', 21004.0), // basis 101
    makeBar('2026-12-10T14:33:00.000Z', 21005.0), // basis 135 (spike!)
    makeBar('2026-12-10T14:34:00.000Z', 21005.0), // basis 101
];

const nowMs = Date.parse('2026-12-10T14:35:00.000Z');
const st = updateBasisFromAlignedBars('NQ', futBars, cfdBars, nowMs);
assert.ok(st, 'Expected basis state to be created');
assert.equal(st!.sampleCount, 5, 'Should match 5 aligned bars and ignore unmatched 14:59 bar');
assert.equal(st!.basis, 101, 'Rolling median must reject single-bar spike (135)');

// 3. Synthesized live quote shifts by basis and rounds to tick size
const synthQuote = synthesizeFuturesQuote(
    'NQ',
    { price: 21010.1, bid: 21009.8, ask: 21010.4, spread: 0.6, timestamp: '2026-12-10T14:35:00.000Z' },
    nowMs
);
assert.ok(synthQuote, 'Expected synthesized quote');
assert.equal(synthQuote!.bid, 21110.75);
assert.equal(synthQuote!.ask, 21111.5);
assert.equal(synthQuote!.price, 21111.25);

// 4. Synthesized OHLC candles shift consistently
const synthCandles = synthesizeFuturesCandles('NQ', [makeBar('2026-12-10T14:35:00.000Z', 21010, 2)], nowMs);
assert.ok(synthCandles && synthCandles.length === 1);
assert.equal(synthCandles![0].open, 21111);
assert.equal(synthCandles![0].high, 21113);
assert.equal(synthCandles![0].low, 21109);
assert.equal(synthCandles![0].close, 21111);

// 5. Rollover jump-guard resets window on Dec 14-style +268.8 pt contract switch
const rollFut: Candle[] = [makeBar('2026-12-14T16:30:00.000Z', 21370.0)];
const rollCfd: Candle[] = [makeBar('2026-12-14T16:30:00.000Z', 21001.2)]; // basis jumps to 368.8 (+267.8!)
const rollTime = Date.parse('2026-12-14T16:31:00.000Z');
const afterRoll = updateBasisFromAlignedBars('NQ', rollFut, rollCfd, rollTime);
assert.ok(afterRoll);
assert.equal(afterRoll!.sampleCount, 1, 'Rollover jump must reset sample window to 1');
assert.equal(afterRoll!.basis, 368.8, 'Basis must jump cleanly to new contract instead of blending');
assert.ok(afterRoll!.lastRolloverResetAt, 'Rollover reset timestamp should be recorded');

// 6. Stale basis (>45m) is rejected safely so caller falls back
assert.equal(getFreshBasis('NQ', rollTime + 46 * 60_000), null, 'Stale basis must return null');
assert.equal(
    synthesizeFuturesQuote(
        'NQ',
        { price: 21010, bid: 21009.75, ask: 21010.25, spread: 0.5 },
        rollTime + 46 * 60_000
    ),
    null
);

// 7. Unsupported instrument (ZN) returns null
assert.equal(updateBasisFromAlignedBars('ZN', futBars, cfdBars, nowMs), null);

// 8. Status snapshot reports mode + instruments
const status = getBasisSynthesizerStatus(rollTime);
assert.ok(status.instruments.NQ);
assert.equal(status.instruments.NQ.basis, 368.8);

console.log('ALL BASIS SYNTHESIZER TESTS PASSED');

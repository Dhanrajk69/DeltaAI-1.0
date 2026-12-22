import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getHistoryDepthConfig,
  normalizeCandleRows,
  dedupeAndSortCandles,
  computeBackwardChunkWindow,
  prependOlderCandles,
  mergeLiveTailCandle,
  isCandleSeriesStaleOrMismatched,
} from '../src/utils/candleHistory';

test('getHistoryDepthConfig configures target historical depth per timeframe', () => {
  assert.equal(getHistoryDepthConfig('1m').targetDays, 2);
  assert.equal(getHistoryDepthConfig('5m').targetDays, 7);
  assert.ok(getHistoryDepthConfig('5m').targetBars >= 2000);
  assert.equal(getHistoryDepthConfig('15m').targetDays, 14);
  const h1 = getHistoryDepthConfig('1h');
  const h4 = getHistoryDepthConfig('4h');
  assert.ok(h1.targetDays >= 30 && h1.targetDays <= 90);
  assert.ok(h4.targetDays >= 30 && h4.targetDays <= 90);
});

test('normalizeCandleRows deduplicates by timestamp and sorts oldest -> newest', () => {
  const rows = [
    { time: 1700000600, open: 102, high: 105, low: 101, close: 104, volume: 10 },
    { time: 1700000300, open: 100, high: 103, low: 99, close: 102, volume: 8 },
    { time: 1700000300, open: 100, high: 104, low: 99, close: 103, volume: 12 }, // duplicate, later wins
    { time: 1700000900, open: 0, high: 0, low: 0, close: 0, volume: 0 }, // invalid
  ];
  const out = normalizeCandleRows(rows);
  assert.equal(out.length, 2);
  assert.equal(out[0].time, 1700000300 * 1000);
  assert.equal(out[0].close, 103);
  assert.equal(out[1].time, 1700000600 * 1000);
});

test('computeBackwardChunkWindow steps endSec strictly to earliestFetchedTimestamp - 1', () => {
  const earliestMs = 1_700_000_000_000;
  const win = computeBackwardChunkWindow(earliestMs, 300, 1500);
  assert.equal(win.endSec, 1_699_999_999);
  assert.equal(win.startSec, win.endSec - 300 * 1500 + 300);
});

test('prependOlderCandles preserves existing tail bars on timestamp overlap and counts added bars', () => {
  const existing = [
    { time: 3000, open: 10, high: 12, low: 9, close: 11.5, volume: 5 },
    { time: 4000, open: 11.5, high: 13, low: 11, close: 12, volume: 7 },
  ];
  const older = [
    { time: 1000, open: 8, high: 9, low: 7, close: 8.5, volume: 3 },
    { time: 2000, open: 8.5, high: 10, low: 8, close: 10, volume: 4 },
    { time: 3000, open: 10, high: 11, low: 9, close: 10.2, volume: 2 }, // stale overlap; existing must win
  ];
  const { merged, addedCount } = prependOlderCandles(existing, older);
  assert.equal(addedCount, 2);
  assert.deepEqual(merged.map((c) => c.time), [1000, 2000, 3000, 4000]);
  assert.equal(merged[2].close, 11.5);
});

test('mergeLiveTailCandle updates active bar and spawns new bars WITHOUT truncating deep history', () => {
  const interval = 300_000;
  const baseTime = 1_700_000_100_000;
  const history = Array.from({ length: 2000 }, (_, i) => ({
    time: baseTime + i * interval,
    open: 80000,
    high: 80100,
    low: 79900,
    close: 80050,
    volume: 10,
  }));

  const lastBarTime = history[history.length - 1].time;
  // Same bucket tick updates in-place
  const updated = mergeLiveTailCandle(history, 80200, interval, lastBarTime + 10_000);
  assert.equal(updated.length, 2000);
  assert.equal(updated[updated.length - 1].close, 80200);
  assert.equal(updated[updated.length - 1].high, 80200);

  // Next bucket rolls over and keeps ALL 2000 historical candles + 1 new candle
  const rolled = mergeLiveTailCandle(updated, 80250, interval, lastBarTime + interval + 5_000);
  assert.equal(rolled.length, 2001);
  assert.equal(rolled[0].time, baseTime);
  assert.equal(rolled[rolled.length - 1].close, 80250);
});

test('dedupeAndSortCandles handles empty and unsorted inputs safely', () => {
  assert.deepEqual(dedupeAndSortCandles([]), []);
  const sorted = dedupeAndSortCandles([{ time: 50 }, { time: 10 }, { time: 30 }, { time: 10 }]);
  assert.deepEqual(sorted.map((x) => x.time), [10, 30, 50]);
});

test('isCandleSeriesStaleOrMismatched detects >2% price gap and >2x timeframe staleness', () => {
  const interval = 300_000; // 5m
  const nowMs = 1_750_000_000_000;
  const freshSeries = [{ time: nowMs - interval, close: 70000 }];

  // Healthy live tick within 2% and within 2x interval -> false
  assert.equal(isCandleSeriesStaleOrMismatched(freshSeries, 70450, interval, nowMs), false);

  // Price gap > 2% (e.g., ~$1,800 gap on ~$70k BTC) -> true
  assert.equal(isCandleSeriesStaleOrMismatched(freshSeries, 72000, interval, nowMs), true);

  // Last candle older than 2x timeframe interval (>10m for 5m) -> true
  const staleSeries = [{ time: nowMs - (interval * 2 + 1000), close: 70000 }];
  assert.equal(isCandleSeriesStaleOrMismatched(staleSeries, 70050, interval, nowMs), true);
});

test('mergeLiveTailCandle discards cached series instead of bridging >2% or stale gaps', () => {
  const interval = 300_000;
  const nowMs = 1_750_000_000_000;
  const oldCandles = [
    { time: nowMs - interval * 2, open: 68500, high: 68600, low: 68400, close: 68500, volume: 10 },
    { time: nowMs - interval, open: 68500, high: 68600, low: 68400, close: 68500, volume: 12 },
  ];

  // >2% jump (~$1,600+ away) discards series so caller refetches fresh REST candles
  const afterGap = mergeLiveTailCandle(oldCandles, 70200, interval, nowMs);
  assert.deepEqual(afterGap, []);

  // >2x interval staleness also discards cached series
  const staleCandles = [
    { time: nowMs - interval * 3, open: 70000, high: 70100, low: 69900, close: 70000, volume: 10 },
  ];
  const afterStale = mergeLiveTailCandle(staleCandles, 70050, interval, nowMs);
  assert.deepEqual(afterStale, []);
});


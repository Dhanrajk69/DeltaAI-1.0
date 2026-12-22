import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateChartDataHealth,
  applyAnnotationDensityBudget,
  sliceReplayCandles,
  appendChartDiagnosticEvent,
  findGlobalIndexForTime,
  normalizeDrawingSymbolKey,
} from '../src/utils/chartEnhancements';

test('evaluateChartDataHealth distinguishes DISCONNECTED, STALE, DELAYED, and LIVE strictly', () => {
  const now = 1_700_000_000_000;

  const disconnected = evaluateChartDataHealth({
    wsStatus: 'DISCONNECTED',
    packetGapMs: 100,
    lastCandleTimeMs: now - 10_000,
    timeframe: '5m',
    nowMs: now,
  });
  assert.equal(disconnected.status, 'DISCONNECTED');
  assert.equal(disconnected.isStale, true);

  const stalePacket = evaluateChartDataHealth({
    wsStatus: 'CONNECTED',
    packetGapMs: 20_000,
    lastCandleTimeMs: now - 10_000,
    timeframe: '5m',
    nowMs: now,
  });
  assert.equal(stalePacket.status, 'STALE');
  assert.equal(stalePacket.isStale, true);

  const staleCandle = evaluateChartDataHealth({
    wsStatus: 'CONNECTED',
    packetGapMs: 500,
    lastCandleTimeMs: now - 20 * 60_000,
    timeframe: '5m',
    nowMs: now,
  });
  assert.equal(staleCandle.status, 'STALE');
  assert.equal(staleCandle.isStale, true);

  const delayed = evaluateChartDataHealth({
    wsStatus: 'CONNECTED',
    packetGapMs: 7_500,
    lastCandleTimeMs: now - 15_000,
    timeframe: '5m',
    nowMs: now,
  });
  assert.equal(delayed.status, 'DELAYED');
  assert.equal(delayed.isStale, false);

  const live = evaluateChartDataHealth({
    wsStatus: 'CONNECTED',
    packetGapMs: 350,
    lastCandleTimeMs: now - 15_000,
    timeframe: '5m',
    nowMs: now,
  });
  assert.equal(live.status, 'LIVE');
  assert.equal(live.isStale, false);
});

test('applyAnnotationDensityBudget caps layers cleanly and preserves most recent items', () => {
  const items = Array.from({ length: 15 }, (_, i) => i + 1);
  assert.deepEqual(applyAnnotationDensityBudget(items, 'COMPACT', 'bos'), [14, 15]);
  assert.deepEqual(applyAnnotationDensityBudget(items, 'STANDARD', 'bos'), [11, 12, 13, 14, 15]);
  assert.equal(applyAnnotationDensityBudget(items, 'FULL', 'bos').length, 15);
  assert.deepEqual(applyAnnotationDensityBudget([], 'COMPACT', 'bos'), []);
});

test('sliceReplayCandles guarantees strict zero look-ahead and boundary clamping', () => {
  const bars = [10, 20, 30, 40, 50];
  assert.deepEqual(sliceReplayCandles(bars, 2), [10, 20, 30]);
  assert.deepEqual(sliceReplayCandles(bars, -5), [10]);
  assert.deepEqual(sliceReplayCandles(bars, 99), [10, 20, 30, 40, 50]);
  assert.deepEqual(sliceReplayCandles([], 3), []);
});

test('appendChartDiagnosticEvent prepends newest and caps ring buffer size', () => {
  let events = appendChartDiagnosticEvent([], { category: 'SYMBOL', message: 'BTC' }, 3);
  events = appendChartDiagnosticEvent(events, { category: 'TIMEFRAME', message: '5m' }, 3);
  events = appendChartDiagnosticEvent(events, { category: 'HEALTH', message: 'LIVE' }, 3);
  events = appendChartDiagnosticEvent(events, { category: 'REPLAY', message: 'ENTER' }, 3);

  assert.equal(events.length, 3);
  assert.equal(events[0].message, 'ENTER');
  assert.equal(events[2].message, '5m');
});

test('findGlobalIndexForTime locates nearest bar index accurately', () => {
  const candles = [
    { time: 1000 },
    { time: 2000 },
    { time: 3000 },
    { time: 4000 },
  ];
  assert.equal(findGlobalIndexForTime(candles, 500), 0);
  assert.equal(findGlobalIndexForTime(candles, 2000), 1);
  assert.equal(findGlobalIndexForTime(candles, 2900), 2);
  assert.equal(findGlobalIndexForTime(candles, 9999), 3);
});

test('normalizeDrawingSymbolKey normalizes symbols cleanly', () => {
  assert.equal(normalizeDrawingSymbolKey('btc-usdt'), 'BTCUSDT');
  assert.equal(normalizeDrawingSymbolKey('ETH/USD'), 'ETHUSD');
});

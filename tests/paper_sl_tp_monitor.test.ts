import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  evaluatePaperPositionSlTp,
  getCandleBarDurationMs,
  normalizeCandleTimestampMs,
} from '../src/utils/paperSlTpMonitor.ts';
import { PaperDailyGuardService } from '../src/server/dailyGuardService.ts';

const OPENED_AT = Date.UTC(2026, 11, 26, 10, 0, 0);

test('1. SHORT triggers SL_HIT when liveMark crosses above active SL (reported BTCUSDT scenario)', () => {
  const res = evaluatePaperPositionSlTp({
    position: {
      id: 'pos-btc-short-18',
      symbol: 'BTCUSDT',
      side: 'SHORT',
      mode: 'PAPER',
      entryPrice: 48950,
      stopLoss: 49010,
      takeProfit: 48700,
      size: 0.018,
      openedAt: OPENED_AT,
    },
    liveMark: 49024.56,
  });
  assert.ok(res);
  assert.equal(res.trigger, 'SL_HIT');
  assert.equal(res.crossedBy, 'LIVE_MARK');
  assert.equal(res.triggerPrice, 49010);
  assert.equal(res.exitPrice, 49024.56);
});

test('2. SHORT triggers SL_HIT on intra-bar candle high spike even if liveMark retreated below SL', () => {
  const res = evaluatePaperPositionSlTp({
    position: {
      id: 'pos-btc-short-spike',
      symbol: 'BTCUSDT',
      side: 'SHORT',
      mode: 'PAPER',
      entryPrice: 48950,
      stopLoss: 49010,
      takeProfit: 48700,
      openedAt: OPENED_AT,
    },
    liveMark: 48995,
    candleHigh: 49088.86,
    candleLow: 48920,
    candleStartMs: OPENED_AT,
    candleDurationMs: 300_000,
  });
  assert.ok(res);
  assert.equal(res.trigger, 'SL_HIT');
  assert.equal(res.crossedBy, 'CANDLE_HIGH');
  assert.equal(res.exitPrice, 49010);
});

test('3. SHORT triggers TP_HIT when liveMark or candle low <= activeTp', () => {
  const byMark = evaluatePaperPositionSlTp({
    position: { id: 's1', symbol: 'BTCUSDT', side: 'SHORT', mode: 'PAPER', stopLoss: 49010, takeProfit: 48700, openedAt: OPENED_AT },
    liveMark: 48695,
  });
  assert.ok(byMark);
  assert.equal(byMark.trigger, 'TP_HIT');
  assert.equal(byMark.crossedBy, 'LIVE_MARK');

  const byLow = evaluatePaperPositionSlTp({
    position: { id: 's2', symbol: 'BTCUSDT', side: 'SHORT', mode: 'PAPER', stopLoss: 49010, takeProfit: 48700, openedAt: OPENED_AT },
    liveMark: 48740,
    candleLow: 48690,
    candleStartMs: OPENED_AT,
    candleDurationMs: 300_000,
  });
  assert.ok(byLow);
  assert.equal(byLow.trigger, 'TP_HIT');
  assert.equal(byLow.crossedBy, 'CANDLE_LOW');
});

test('4. LONG triggers SL_HIT on liveMark/bar low <= activeSl and TP_HIT on liveMark/bar high >= activeTp', () => {
  const slMark = evaluatePaperPositionSlTp({
    position: { id: 'l1', symbol: 'ETHUSDT', side: 'LONG', mode: 'PAPER', stopLoss: 2500, takeProfit: 2600, openedAt: OPENED_AT },
    liveMark: 2498.5,
  });
  assert.ok(slMark);
  assert.equal(slMark.trigger, 'SL_HIT');
  assert.equal(slMark.crossedBy, 'LIVE_MARK');

  const slLow = evaluatePaperPositionSlTp({
    position: { id: 'l2', symbol: 'ETHUSDT', side: 'LONG', mode: 'PAPER', stopLoss: 2500, takeProfit: 2600, openedAt: OPENED_AT },
    liveMark: 2510,
    candleLow: 2495,
    candleStartMs: OPENED_AT,
    candleDurationMs: 300_000,
  });
  assert.ok(slLow);
  assert.equal(slLow.trigger, 'SL_HIT');
  assert.equal(slLow.crossedBy, 'CANDLE_LOW');

  const tpMark = evaluatePaperPositionSlTp({
    position: { id: 'l3', symbol: 'ETHUSDT', side: 'LONG', mode: 'PAPER', stopLoss: 2500, takeProfit: 2600, openedAt: OPENED_AT },
    liveMark: 2602,
  });
  assert.ok(tpMark);
  assert.equal(tpMark.trigger, 'TP_HIT');
  assert.equal(tpMark.crossedBy, 'LIVE_MARK');

  const tpHigh = evaluatePaperPositionSlTp({
    position: { id: 'l4', symbol: 'ETHUSDT', side: 'LONG', mode: 'PAPER', stopLoss: 2500, takeProfit: 2600, openedAt: OPENED_AT },
    liveMark: 2580,
    candleHigh: 2610,
    candleStartMs: OPENED_AT,
    candleDurationMs: 300_000,
  });
  assert.ok(tpHigh);
  assert.equal(tpHigh.trigger, 'TP_HIT');
  assert.equal(tpHigh.crossedBy, 'CANDLE_HIGH');
});

test('5. SL takes priority over TP when both cross inside the same bar', () => {
  const res = evaluatePaperPositionSlTp({
    position: { id: 'both-1', symbol: 'BTCUSDT', side: 'SHORT', mode: 'PAPER', stopLoss: 49010, takeProfit: 48700, openedAt: OPENED_AT },
    liveMark: 48850,
    candleHigh: 49050,
    candleLow: 48650,
    candleStartMs: OPENED_AT,
    candleDurationMs: 300_000,
  });
  assert.ok(res);
  assert.equal(res.trigger, 'SL_HIT');
});

test('6. Stale candle strictly before position.openedAt does NOT trigger SL/TP', () => {
  const res = evaluatePaperPositionSlTp({
    position: { id: 'fresh-1', symbol: 'BTCUSDT', side: 'SHORT', mode: 'PAPER', stopLoss: 49010, takeProfit: 48700, openedAt: OPENED_AT },
    liveMark: 48950,
    candleHigh: 49200,
    candleStartMs: OPENED_AT - 600_000, // ended 5m before open
    candleDurationMs: 300_000,
  });
  assert.equal(res, null);
});

test('7. Strict isolation: LIVE positions and option legs are NEVER evaluated', () => {
  assert.equal(
    evaluatePaperPositionSlTp({
      position: { id: 'live-1', symbol: 'BTCUSDT', side: 'SHORT', mode: 'LIVE', stopLoss: 49010, openedAt: OPENED_AT },
      liveMark: 49999,
    }),
    null
  );
  assert.equal(
    evaluatePaperPositionSlTp({
      position: { id: 'opt-1', symbol: 'C-BTC-50000-261226', side: 'SHORT', mode: 'PAPER', stopLoss: 100, openedAt: OPENED_AT },
      liveMark: 500,
    }),
    null
  );
  assert.equal(
    evaluatePaperPositionSlTp({
      position: { id: 'opt-2', symbol: 'BTCUSDT', isOption: true, side: 'LONG', mode: 'PAPER', stopLoss: 49010, openedAt: OPENED_AT },
      liveMark: 40000,
    }),
    null
  );
});

test('8. Timestamp normalization & candle duration helpers', () => {
  assert.equal(normalizeCandleTimestampMs(1798278000), 1798278000_000); // sec -> ms
  assert.equal(normalizeCandleTimestampMs(1798278000_000), 1798278000_000); // ms
  assert.equal(normalizeCandleTimestampMs(1798278000_000_000), 1798278000_000); // us -> ms
  assert.equal(getCandleBarDurationMs('candlestick_1m'), 60_000);
  assert.equal(getCandleBarDurationMs('candlestick_5m'), 300_000);
  assert.equal(getCandleBarDurationMs('candlestick_15m'), 900_000);
});

test('9. SL_HIT close records loss in PaperDailyGuardService without duplicating tradesToday', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-sltp-guard-'));
  try {
    const svc = new PaperDailyGuardService({
      filePath: path.join(tmpDir, 'paper_daily_guard.json'),
    });
    const opened = svc.recordExecutedTrade(
      { id: 'pos-sl-1', positionId: 'pos-sl-1', symbol: 'BTCUSDT', timestamp: OPENED_AT, status: 'EXECUTED' },
      OPENED_AT
    );
    assert.equal(opened.tradesToday, 1);
    assert.equal(opened.consecutiveLosses, 0);

    const closed = svc.recordClosedOutcome(
      { id: 'th-paper-pos-sl-1', positionId: 'pos-sl-1', symbol: 'BTCUSDT', timestamp: OPENED_AT + 15_000, pnl: -12.5, reason: 'SL_HIT @ $49010.00' },
      OPENED_AT + 15_000
    );
    assert.equal(closed.tradesToday, 1); // NOT double-counted
    assert.equal(closed.lossesToday, 1);
    assert.equal(closed.consecutiveLosses, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

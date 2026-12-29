import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_BE_TRIGGER_R,
  DEFAULT_MAX_FEE_RATIO,
  evaluateFeeEfficiencyGate,
  runUnifiedStrategyBacktest,
} from '../src/utils/backtestEngine.ts';
import {
  runHistoricalBacktest,
  type DeltaOhlcvCandle,
} from '../src/server/historicalBacktestEngine.ts';

function buildSyntheticCandles(count: number, startSec = 1_760_000_000, stepSec = 300): DeltaOhlcvCandle[] {
  const out: DeltaOhlcvCandle[] = [];
  let px = 90_000;
  for (let i = 0; i < count; i += 1) {
    // Alternating micro swings to trigger EMA 9/21 crossovers
    const wave = Math.sin(i / 6) * 180 + Math.sin(i / 2.2) * 80;
    const open = px;
    const close = +(90_000 + wave + (i * 2.5)).toFixed(2);
    const high = +(Math.max(open, close) + 75).toFixed(2);
    const low = +(Math.min(open, close) - 75).toFixed(2);
    out.push({
      time: startSec + i * stepSec,
      open,
      high,
      low,
      close,
      volume: 100 + (i % 50) * 5,
    });
    px = close;
  }
  return out;
}

test('evaluateFeeEfficiencyGate calculates exact roundTripCost and filters high-fee trades', () => {
  assert.equal(DEFAULT_MAX_FEE_RATIO, 0.15);
  assert.equal(DEFAULT_BE_TRIGGER_R, 1.0);

  // Tight $15 Micro 5m BTC trade: entry $90,000, slDist $225, 1.5R target = $90,337.50
  // Maker entry (0.02%) + Taker exit (0.059%) + 18% GST + 2bps exit slippage
  const micro = evaluateFeeEfficiencyGate({
    enabled: true,
    maxFeeRatio: 0.15,
    entryPrice: 90_000,
    targetExitPrice: 90_337.5,
    contracts: 10,
    contractValue: 0.001, // 0.01 BTC
    entryFeeRate: 0.0002,
    exitFeeRate: 0.00059,
    gstRate: 0.18,
    slippageRate: 0.0002,
    includeEntrySlippage: false,
    includeExitSlippage: true,
  });
  const expectedCost =
    900 * 0.0002 + 903.375 * 0.00059 + (900 * 0.0002 + 903.375 * 0.00059) * 0.18 + 903.375 * 0.0002;
  assert.ok(Math.abs(micro.roundTripCostUsd - expectedCost) < 0.01);
  assert.ok(micro.feeRatio > 0.15, `Expected feeRatio > 0.15, got ${micro.feeRatio}`);
  assert.equal(micro.skipped, true);
  assert.equal(micro.reason, 'SKIPPED_HIGH_FEE_DRAG');

  // Same trade with gate OFF -> never skipped
  const disabled = evaluateFeeEfficiencyGate({
    enabled: false,
    maxFeeRatio: 0.15,
    entryPrice: 90_000,
    targetExitPrice: 90_337.5,
    contracts: 10,
    contractValue: 0.001,
    entryFeeRate: 0.0002,
    exitFeeRate: 0.00059,
    gstRate: 0.18,
    slippageRate: 0.0002,
    includeEntrySlippage: false,
    includeExitSlippage: true,
  });
  assert.equal(disabled.skipped, false);
  assert.equal(disabled.reason, null);

  // Wide $50 Swing 15m/1H BTC trade: slDist $800, 2.25R blended target = $91,800, Maker+Maker
  const swing = evaluateFeeEfficiencyGate({
    enabled: true,
    maxFeeRatio: 0.15,
    entryPrice: 90_000,
    targetExitPrice: 91_800,
    contracts: 10,
    contractValue: 0.001,
    entryFeeRate: 0.0002,
    exitFeeRate: 0.0002,
    gstRate: 0.18,
    slippageRate: 0.0002,
    includeEntrySlippage: false,
    includeExitSlippage: false,
  });
  assert.ok(swing.feeRatio < 0.05, `Expected swing feeRatio < 0.05, got ${swing.feeRatio}`);
  assert.equal(swing.skipped, false);
  assert.equal(swing.reason, null);
});

test('runUnifiedStrategyBacktest logs SKIPPED_HIGH_FEE_DRAG and exposes fee-drag + BE trigger metrics', () => {
  const candles = buildSyntheticCandles(360);

  const baseline = runUnifiedStrategyBacktest({
    symbol: 'BTCUSD',
    timeframe: '5m',
    days: 14,
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    candles,
    initialCapitalUsd: 1000,
    leverage: 10,
    riskPerTradePct: 1.0,
    enableFeeEfficiencyGate: false,
    beTriggerR: 1.0,
  });

  const filtered = runUnifiedStrategyBacktest({
    symbol: 'BTCUSD',
    timeframe: '5m',
    days: 14,
    strategyMode: 'EMA_9_21_MOMENTUM_5M',
    candles,
    initialCapitalUsd: 1000,
    leverage: 10,
    riskPerTradePct: 1.0,
    enableFeeEfficiencyGate: true,
    maxFeeRatio: 0.15,
    beTriggerR: 1.2,
  });

  // Verify summary fields always exist
  assert.equal(typeof baseline.grossProfitUsd, 'number');
  assert.equal(typeof baseline.totalDragUsd, 'number');
  assert.equal(typeof baseline.feeDragPct, 'number');
  assert.equal(typeof baseline.avgR, 'number');
  assert.equal(typeof baseline.beStopCount, 'number');
  assert.equal(baseline.beTriggerR, 1.0);
  assert.equal(filtered.beTriggerR, 1.2);
  assert.equal(filtered.feeEfficiencyGate?.enabled, true);
  assert.equal(filtered.feeEfficiencyGate?.maxFeeRatio, 0.15);

  if (baseline.totalTrades > 0) {
    assert.ok(
      filtered.totalTrades <= baseline.totalTrades,
      'Fee efficiency gate should not increase executed trade count'
    );
    assert.ok(
      (filtered.skippedHighFeeCount ?? 0) > 0,
      'Expected tight 5m micro trades to be logged as SKIPPED_HIGH_FEE_DRAG under 15% cap'
    );
    const firstSkip = filtered.skippedTrades?.[0];
    assert.ok(firstSkip);
    assert.equal(firstSkip.reason, 'SKIPPED_HIGH_FEE_DRAG');
    assert.ok(firstSkip.roundTripCostUsd > 0);
    assert.ok(firstSkip.feeRatio > 0.15);
  }
});

test('runHistoricalBacktest passes beTriggerR & fee gate through for side-by-side 5m vs 15m comparison', () => {
  const m5 = buildSyntheticCandles(360, 1_760_000_000, 300);
  const m15 = buildSyntheticCandles(120, 1_760_000_000, 900);

  const res5m = runHistoricalBacktest({
    symbol: 'BTCUSD',
    timeframe: '5m',
    days: 2,
    strategyMode: 'UNIFIED_MTF_PULLBACK',
    candles: m5,
    enableFeeEfficiencyGate: true,
    maxFeeRatio: 0.15,
    beTriggerR: 1.5,
  });
  const res15m = runHistoricalBacktest({
    symbol: 'BTCUSD',
    timeframe: '15m',
    days: 2,
    strategyMode: 'UNIFIED_MTF_PULLBACK',
    candles: m15,
    enableFeeEfficiencyGate: true,
    maxFeeRatio: 0.15,
    beTriggerR: 1.5,
  });

  assert.equal(res5m.timeframe, '5m');
  assert.equal(res15m.timeframe, '15m');
  assert.equal(res5m.beTriggerR, 1.5);
  assert.equal(res15m.beTriggerR, 1.5);
  assert.equal(res5m.feeEfficiencyGate?.enabled, true);
  assert.equal(res15m.feeEfficiencyGate?.enabled, true);
  assert.equal(typeof res5m.feeDragPct, 'number');
  assert.equal(typeof res15m.feeDragPct, 'number');
});

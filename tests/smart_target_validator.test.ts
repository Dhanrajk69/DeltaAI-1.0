import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SMART_TARGET_RULES,
  formatSmartTargetDiagnostics,
  resolveSmartTargetStrategyKey,
  validateAllStrategiesTargetFeasibility,
  validateSmartTarget,
} from '../src/utils/smartTargetValidator';

test('resolveSmartTargetStrategyKey maps all 4 strategies accurately', () => {
  assert.equal(resolveSmartTargetStrategyKey('EMA_9_21_MOMENTUM_5M'), 'MICRO_15');
  assert.equal(resolveSmartTargetStrategyKey('PERP_MICRO_15'), 'MICRO_15');
  assert.equal(resolveSmartTargetStrategyKey('CAMARILLA_SNAPBACK_25'), 'SNAP_25');
  assert.equal(resolveSmartTargetStrategyKey('PERP_CAMARILLA_25'), 'SNAP_25');
  assert.equal(resolveSmartTargetStrategyKey('UNIFIED_MTF_PULLBACK'), 'SWING_50');
  assert.equal(resolveSmartTargetStrategyKey('PERP_STANDARD_50'), 'SWING_50');
  assert.equal(resolveSmartTargetStrategyKey('SMC_FVG_SWEEP'), 'SMC_FVG');
  assert.equal(resolveSmartTargetStrategyKey('PERP_SMC_FVG_SWEEP'), 'SMC_FVG');
});

test('LONG & SHORT net-of-fees target calculations include fees, GST, and slippage across Delta pairs', () => {
  const cases: Array<{
    symbol: string;
    entry: number;
    contracts: number;
    expectedCoinQty: number;
    atr: number;
    side: 'LONG' | 'SHORT';
    targetUsd: number;
  }> = [
    { symbol: 'BTCUSD', entry: 90000, contracts: 40, expectedCoinQty: 0.04, atr: 280, side: 'LONG', targetUsd: 15 },
    { symbol: 'BTCUSD', entry: 90000, contracts: 40, expectedCoinQty: 0.04, atr: 280, side: 'SHORT', targetUsd: 15 },
    { symbol: 'ETHUSD', entry: 3000, contracts: 120, expectedCoinQty: 1.2, atr: 18, side: 'LONG', targetUsd: 25 },
    { symbol: 'SOLUSD', entry: 150, contracts: 200, expectedCoinQty: 20, atr: 1.4, side: 'SHORT', targetUsd: 25 },
    { symbol: 'XRPUSD', entry: 2.0, contracts: 2000, expectedCoinQty: 2000, atr: 0.02, side: 'LONG', targetUsd: 50 },
  ];

  for (const c of cases) {
    const res = validateSmartTarget({
      strategyType: c.targetUsd === 50 ? 'PERP_STANDARD_50' : c.targetUsd === 25 ? 'PERP_CAMARILLA_25' : 'PERP_MICRO_15',
      symbol: c.symbol,
      side: c.side,
      mode: 'PAPER',
      entryPrice: c.entry,
      contracts: c.contracts,
      atr: c.atr,
    });

    assert.equal(res.coinQty, c.expectedCoinQty, `${c.symbol} coinQty mismatch`);
    assert.ok(res.feesUsd > 0, `${c.symbol} fees should be positive`);
    assert.ok(res.gstUsd > 0, `${c.symbol} GST should be positive`);
    assert.ok(res.slippageUsd > 0, `${c.symbol} slippage should be positive`);
    assert.ok(res.expectedGrossAtTargetUsd > res.expectedNetAtTargetUsd, `${c.symbol} gross must exceed net`);
    // Rounded to tick size, net profit must meet or beat target USD (within $0.02 float rounding).
    assert.ok(
      res.expectedNetAtTargetUsd >= res.targetProfitUsd - 0.02,
      `${c.symbol} ${c.side} net ${res.expectedNetAtTargetUsd} below target ${res.targetProfitUsd}`
    );
    if (c.side === 'LONG') {
      assert.ok(res.targetExitPrice > res.entryPrice);
      assert.ok(res.milestones.tp1 > res.entryPrice);
      assert.ok(res.milestones.tp2 > res.milestones.tp1);
      assert.ok(res.milestones.tp3 > res.milestones.tp2);
      assert.ok(res.milestones.tp4Runner >= res.milestones.tp3);
      assert.ok(res.milestones.initialStopLoss < res.entryPrice);
    } else {
      assert.ok(res.targetExitPrice < res.entryPrice);
      assert.ok(res.milestones.tp1 < res.entryPrice);
      assert.ok(res.milestones.tp2 < res.milestones.tp1);
      assert.ok(res.milestones.tp3 < res.milestones.tp2);
      assert.ok(res.milestones.tp4Runner <= res.milestones.tp3);
      assert.ok(res.milestones.initialStopLoss > res.entryPrice);
    }
    assert.equal(res.milestones.monotonicOrderValid, true);
    assert.equal(res.runnerProtected, true);
  }
});

test('detects mathematically unreachable SHORT target instead of silently clamping to tickSize', () => {
  // 1 contract of BTCUSD = 0.001 BTC; at $50,000, max possible gross profit on SHORT is $50.
  // Asking for $50 net after fees/GST/slippage is impossible without price <= 0.
  const res = validateSmartTarget({
    strategyType: 'PERP_STANDARD_50',
    symbol: 'BTCUSD',
    side: 'SHORT',
    mode: 'PAPER',
    entryPrice: 50000,
    contracts: 1,
    atr: 500,
  });

  assert.equal(res.isUnreachablePrice, true);
  assert.equal(res.status, 'INFEASIBLE');
  assert.equal(res.passed, false);
  assert.equal(res.feasibilityLabel, 'FAILED');
  assert.equal(res.action, 'SKIP TRADE');
  assert.ok(res.reasonCodes.includes('SHORT_TARGET_BELOW_ZERO'));
  // Must NOT silently alter target profit or increase position size.
  assert.equal(res.targetProfitUsd, 50);
  assert.equal(res.contracts, 1);
});

test('MICRO_15 enforces short-range ATR feasibility thresholds', () => {
  const feasible = validateSmartTarget({
    strategyType: 'EMA_9_21_MOMENTUM_5M',
    symbol: 'BTCUSD',
    side: 'LONG',
    mode: 'PAPER',
    entryPrice: 90000,
    contracts: 50, // 0.05 BTC -> ~$300 gross for $15 net -> ~1.1x ATR
    atr: 350,
  });
  assert.equal(feasible.status, 'FEASIBLE');
  assert.equal(feasible.action, 'ALLOW TRADE');
  assert.equal(feasible.feasibilityLabel, 'PASSED');

  const extended = validateSmartTarget({
    strategyType: 'EMA_9_21_MOMENTUM_5M',
    symbol: 'BTCUSD',
    side: 'LONG',
    mode: 'PAPER',
    entryPrice: 90000,
    contracts: 25, // 0.025 BTC -> ~$700+ move -> ~2.9x ATR
    atr: 250,
  });
  assert.equal(extended.status, 'EXTENDED');
  assert.equal(extended.action, 'ALLOW WITH CAUTION');
  assert.equal(extended.feasibilityLabel, 'EXTENDED');

  const infeasible = validateSmartTarget({
    strategyType: 'EMA_9_21_MOMENTUM_5M',
    symbol: 'BTCUSD',
    side: 'LONG',
    mode: 'PAPER',
    entryPrice: 90000,
    contracts: 10, // 0.01 BTC -> ~$1,700+ move -> > 3.5x ATR
    atr: 250,
  });
  assert.equal(infeasible.status, 'INFEASIBLE');
  assert.equal(infeasible.action, 'SKIP TRADE');
  assert.equal(infeasible.feasibilityLabel, 'FAILED');
});

test('SNAP_25 checks mean-reversion anchor overshoot and wrong-side anchor', () => {
  const overshoot = validateSmartTarget({
    strategyType: 'CAMARILLA_SNAPBACK_25',
    symbol: 'BTCUSD',
    side: 'LONG',
    mode: 'PAPER',
    entryPrice: 90000,
    contracts: 30, // 0.03 BTC -> ~$960 move
    atr: 400, // 2.4x ATR (comfortably under 3.2x ATR)
    meanReversionAnchorPrice: 90350, // $350 away -> overshoot ~2.7x > 2.2x infeasible
  });
  assert.equal(overshoot.status, 'INFEASIBLE');
  assert.ok(overshoot.reasonCodes.includes('SNAP_EXCEEDS_MEAN_REVERSION'));

  const wrongSide = validateSmartTarget({
    strategyType: 'CAMARILLA_SNAPBACK_25',
    symbol: 'BTCUSD',
    side: 'LONG',
    mode: 'PAPER',
    entryPrice: 90000,
    contracts: 40,
    atr: 400,
    meanReversionAnchorPrice: 89500, // below entry for LONG
  });
  assert.equal(wrongSide.status, 'EXTENDED');
  assert.ok(wrongSide.reasonCodes.includes('SNAP_ANCHOR_WRONG_SIDE'));
});

test('SWING_50 downgrades when trend support is missing or ADX is weak', () => {
  const noTrend = validateSmartTarget({
    strategyType: 'UNIFIED_MTF_PULLBACK',
    symbol: 'BTCUSD',
    side: 'LONG',
    mode: 'PAPER',
    entryPrice: 90000,
    contracts: 50,
    atr: 350,
    hasTrendSupport: false,
  });
  assert.equal(noTrend.status, 'EXTENDED');
  assert.ok(noTrend.reasonCodes.includes('SWING_NO_TREND_SUPPORT'));

  const weakAdx = validateSmartTarget({
    strategyType: 'UNIFIED_MTF_PULLBACK',
    symbol: 'BTCUSD',
    side: 'LONG',
    mode: 'PAPER',
    entryPrice: 90000,
    contracts: 50,
    atr: 350,
    hasTrendSupport: true,
    trendStrengthAdx: 13.5,
  });
  assert.equal(weakAdx.status, 'EXTENDED');
  assert.ok(weakAdx.reasonCodes.includes('SWING_WEAK_ADX'));
});

test('SMC_FVG checks liquidity pool / FVG distance ratio', () => {
  const extended = validateSmartTarget({
    strategyType: 'SMC_FVG_SWEEP',
    symbol: 'BTCUSD',
    side: 'SHORT',
    mode: 'PAPER',
    entryPrice: 90000,
    contracts: 35, // ~$850 move
    atr: 300, // ~2.8x ATR (OK)
    liquidityPoolPrice: 89400, // $600 away -> ~1.4x (> 1.25x EXTENDED, <= 1.8x)
  });
  assert.equal(extended.status, 'EXTENDED');
  assert.ok(extended.reasonCodes.includes('SMC_EXTENDS_PAST_LIQUIDITY'));

  const infeasible = validateSmartTarget({
    strategyType: 'SMC_FVG_SWEEP',
    symbol: 'BTCUSD',
    side: 'SHORT',
    mode: 'PAPER',
    entryPrice: 90000,
    contracts: 35,
    atr: 300,
    liquidityPoolPrice: 89650, // $350 away -> ~2.4x (> 1.8x INFEASIBLE)
  });
  assert.equal(infeasible.status, 'INFEASIBLE');
  assert.ok(infeasible.reasonCodes.includes('SMC_EXCEEDS_LIQUIDITY_POOL'));
});

test('validateAllStrategiesTargetFeasibility evaluates all 4 strategies with strict Paper/Live mode isolation and diagnostics format', () => {
  const paper = validateAllStrategiesTargetFeasibility({
    symbol: 'BTCUSD',
    side: 'LONG',
    mode: 'PAPER',
    entryPrice: 90000,
    contracts: 50,
    atr: 350,
  });
  const live = validateAllStrategiesTargetFeasibility({
    symbol: 'BTCUSD',
    side: 'LONG',
    mode: 'LIVE',
    entryPrice: 90000,
    contracts: 15,
    atr: 350,
  });

  for (const key of Object.keys(SMART_TARGET_RULES) as Array<keyof typeof SMART_TARGET_RULES>) {
    assert.equal(paper[key].mode, 'PAPER');
    assert.equal(live[key].mode, 'LIVE');
    assert.equal(paper[key].contracts, 50);
    assert.equal(live[key].contracts, 15);
    assert.notEqual(paper[key].requiredMovementPoints, live[key].requiredMovementPoints);

    const lines = formatSmartTargetDiagnostics(paper[key]);
    assert.ok(lines.some((l) => l.startsWith('Strategy: ')));
    assert.ok(lines.some((l) => l.startsWith('Target Profit: ')));
    assert.ok(lines.some((l) => l.startsWith('Required Movement: ')));
    assert.ok(lines.some((l) => l.startsWith('Target / ATR: ')));
    assert.ok(lines.some((l) => l.startsWith('Target Feasibility: ')));
    assert.ok(lines.some((l) => l.startsWith('Reason: ')));
    assert.ok(lines.some((l) => l.startsWith('Action: ')));
  }
});

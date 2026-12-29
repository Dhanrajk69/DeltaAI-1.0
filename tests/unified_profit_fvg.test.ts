import assert from 'node:assert/strict';
import {
  DEFAULT_STRATEGY_TARGETS,
  resolveStrategyTargetUsd,
  computeTargetPriceForNetProfit,
  computeNetProfitEngineEvaluation,
  calculateProfitLadder,
} from '../src/utils/profitLadder';
import { evaluateSmcFvgSweep, type Candle } from '../src/utils/fvgDetector';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

console.log('\n=== UNIFIED PROFIT ENGINE ($15/$25/$50) & SMC FVG TESTS ===');

test('1. Independent SMC FVG target resolution (never inherits $50 Swing or other strategies)', () => {
  const customTargets = {
    micro15Usd: 15,
    snapback25Usd: 25,
    swing50Usd: 50,
    fvgSweepUsd: 15,
    extendedRunnerEnabled: false,
  };
  assert.equal(resolveStrategyTargetUsd('EMA_9_21_MOMENTUM_5M', undefined, customTargets), 15);
  assert.equal(resolveStrategyTargetUsd('CAMARILLA_SNAPBACK_25', undefined, customTargets), 25);
  assert.equal(resolveStrategyTargetUsd('UNIFIED_MTF_PULLBACK', undefined, customTargets), 50);
  assert.equal(resolveStrategyTargetUsd('SMC_FVG_SWEEP', undefined, customTargets), 15);

  const fvg50 = { ...customTargets, fvgSweepUsd: 50 };
  assert.equal(resolveStrategyTargetUsd('SMC_FVG_SWEEP', undefined, fvg50), 50);
  assert.equal(resolveStrategyTargetUsd('PERP_SMC_FVG_SWEEP', 25, fvg50), 25);
});

test('2. Exact Net Profit Target Price (LONG & SHORT) covers fees + 18% GST + funding + slippage', () => {
  const longTarget = computeTargetPriceForNetProfit({
    side: 'LONG',
    symbol: 'BTCUSD',
    entryPrice: 80000,
    contracts: 100, // 0.1 BTC
    desiredNetProfitUsd: 50,
    accruedFundingUsd: 1.5,
    estimatedSlippagePct: 0.0002,
  });
  assert.ok(longTarget.targetExitPrice > 80500, 'LONG target must exceed raw +$500 move to cover fees, GST, funding, slippage');
  assert.ok(longTarget.expectedNetAtTargetUsd >= 50, `Expected net >= $50, got ${longTarget.expectedNetAtTargetUsd}`);
  assert.ok(longTarget.gstUsd > 0 && longTarget.estimatedExitFeeUsd > 0);

  const shortTarget = computeTargetPriceForNetProfit({
    side: 'SHORT',
    symbol: 'BTCUSD',
    entryPrice: 80000,
    contracts: 100, // 0.1 BTC
    desiredNetProfitUsd: 25,
    accruedFundingUsd: 0.75,
    estimatedSlippagePct: 0.0002,
  });
  assert.ok(shortTarget.targetExitPrice < 79750, 'SHORT target must go further down to cover fees, GST, funding, slippage');
  assert.ok(shortTarget.expectedNetAtTargetUsd >= 25, `Expected net >= $25, got ${shortTarget.expectedNetAtTargetUsd}`);
});

test('3. Milestones STEP 00..03 trigger 100% full exit when Extended Runner is OFF, and hold when ON', () => {
  const offEval = computeNetProfitEngineEvaluation({
    side: 'LONG',
    strategyType: 'PERP_SMC_FVG_SWEEP',
    symbol: 'BTCUSD',
    entryPrice: 80000,
    markPrice: 80800, // +$80 gross on 0.1 BTC -> well above $25 net
    contracts: 100,
    strategyTargetsConfig: { ...DEFAULT_STRATEGY_TARGETS, fvgSweepUsd: 25, extendedRunnerEnabled: false },
    isTradeActive: true,
  });
  assert.equal(offEval.selectedTargetUsd, 25);
  assert.equal(offEval.extendedRunnerEnabled, false);
  assert.equal(offEval.shouldTriggerFullTargetExit, true);
  assert.ok(offEval.targetMilestones.some((m) => m.code === 'STEP_00' && m.completed));
  assert.ok(offEval.targetMilestones.some((m) => m.code === 'STEP_03' && m.completed));
  assert.ok(!offEval.targetMilestones.some((m) => m.code === 'STEP_04'), 'STEP_04 hidden when runner is OFF');

  const onEval = computeNetProfitEngineEvaluation({
    side: 'LONG',
    strategyType: 'PERP_SMC_FVG_SWEEP',
    symbol: 'BTCUSD',
    entryPrice: 80000,
    markPrice: 80800,
    contracts: 100,
    strategyTargetsConfig: { ...DEFAULT_STRATEGY_TARGETS, fvgSweepUsd: 25, extendedRunnerEnabled: true },
    isTradeActive: true,
  });
  assert.equal(onEval.extendedRunnerEnabled, true);
  assert.equal(onEval.shouldTriggerFullTargetExit, false);
  assert.ok(onEval.targetMilestones.some((m) => m.code === 'STEP_04'));

  const ladderIntegrated = calculateProfitLadder({
    side: 'LONG',
    entryPrice: 80000,
    initialStopLoss: 79500,
    stopLoss: 79500,
    markPrice: 81500, // +3.0R target reached
    size: 0.1,
    contracts: 100,
    symbol: 'BTCUSD',
    strategyType: 'PERP_SMC_FVG_SWEEP',
    strategyTargetsConfig: { ...DEFAULT_STRATEGY_TARGETS, fvgSweepUsd: 25, extendedRunnerEnabled: false },
    isTradeActive: true,
  });
  assert.equal(ladderIntegrated.targetExitPrice, 81500);
  assert.equal(ladderIntegrated.selectedTargetUsd, 150);
  assert.equal(ladderIntegrated.shouldTriggerFullTargetExit, true);
  assert.ok(ladderIntegrated.netProfitBreakdown);
});

test('4. evaluateSmcFvgSweep enriches signal with fvgIntelligence without altering 50% CE entry rules', () => {
  const DAY1_START = 1700006400; // UTC 00:00
  const DAY2_START = DAY1_START + 86400;
  const candles: Candle[] = [];
  for (let i = 0; i < 24; i++) {
    const t = DAY1_START + i * 3600;
    const low = i === 10 ? 69500 : 69800;
    const high = i === 18 ? 70600 : 70300;
    candles.push({ time: t, open: 70000, high, low, close: 70050, volume: 200 });
  }
  let t = DAY2_START;
  candles.push({ time: t, open: 70100, high: 70220, low: 70040, close: 70180, volume: 200 }); t += 900;
  candles.push({ time: t, open: 70180, high: 70320, low: 70120, close: 70280, volume: 200 }); t += 900;
  candles.push({ time: t, open: 70280, high: 70460, low: 70240, close: 70420, volume: 200 }); t += 900;
  candles.push({ time: t, open: 70420, high: 70740, low: 70480, close: 70520, volume: 380 }); t += 900;
  candles.push({ time: t, open: 70520, high: 70530, low: 69880, close: 69920, volume: 520 }); t += 900;
  candles.push({ time: t, open: 69920, high: 70140, low: 69860, close: 69960, volume: 260 });

  const fvgResult = evaluateSmcFvgSweep({
    symbol: 'BTCUSDT',
    candles,
  });
  assert.ok(fvgResult.fvg, 'Valid Bearish FVG must be detected');
  assert.ok(fvgResult.fvgIntelligence, 'fvgIntelligence must be populated on SmcFvgSweepResult');
  assert.ok(['PREMIUM', 'EQUILIBRIUM', 'DISCOUNT'].includes(fvgResult.fvgIntelligence.zoneType));
});

console.log(`ALL ${passed} UNIFIED PROFIT & FVG TESTS PASSED.\n`);

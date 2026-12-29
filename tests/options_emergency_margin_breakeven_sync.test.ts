import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeOptionsDrawdownPct,
  computeOptionsPayoffMetrics,
  evaluateStrategyEmergencyRisk,
  resolveAuthoritativeBasketMarginUsd,
} from '../src/utils/optionsStrategyPayoffEngine';

test('computeOptionsDrawdownPct uses maxDefinedLossUsd denominator and never clamps to $1.00', () => {
  // -$0.82 loss on -$4.15 max loss => 19.76%, well below 55%
  const ddSigned = computeOptionsDrawdownPct({
    netUnrealizedPnlUsd: -0.82,
    maxDefinedLossUsd: -4.15,
    totalBasketMarginUsd: 0.5,
  });
  assert.equal(ddSigned, 19.76);

  const ddPositive = computeOptionsDrawdownPct({
    netUnrealizedPnlUsd: -0.82,
    maxDefinedLossUsd: 4.15,
    totalBasketMarginUsd: 0.5,
  });
  assert.equal(ddPositive, 19.76);

  // Positive or zero PnL => 0% drawdown
  assert.equal(
    computeOptionsDrawdownPct({
      netUnrealizedPnlUsd: 1.25,
      maxDefinedLossUsd: 4.15,
      totalBasketMarginUsd: 25,
    }),
    0
  );

  // Falls back to totalBasketMarginUsd only when maxDefinedLossUsd is undefined/null/0
  const ddFallback = computeOptionsDrawdownPct({
    netUnrealizedPnlUsd: -5.0,
    maxDefinedLossUsd: 0,
    totalBasketMarginUsd: 25,
  });
  assert.equal(ddFallback, 20);

  const ddFallbackNull = computeOptionsDrawdownPct({
    netUnrealizedPnlUsd: -2.5,
    maxDefinedLossUsd: null,
    totalBasketMarginUsd: 10,
  });
  assert.equal(ddFallbackNull, 25);

  // Returns 0% (not divided by $1.00) when both maxLoss and margin are absent/0
  assert.equal(
    computeOptionsDrawdownPct({
      netUnrealizedPnlUsd: -0.82,
      maxDefinedLossUsd: null,
      totalBasketMarginUsd: 0,
    }),
    0
  );
});

test('evaluateStrategyEmergencyRisk clears false EMERGENCY when drawdown < 55% and triggers at >= 55%', () => {
  // Construct a payoffMetrics matching the reported Iron Condor scenario:
  // -$0.82 net loss, $4.15 max loss, $0.50 stale margin field
  const safePayoff = {
    isMaxProfitBounded: true,
    maxProfitStatus: 'FINITE' as const,
    maxPossibleGrossProfitUsd: 0.85,
    maxPossibleNetProfitUsd: 0.85,
    isMaxLossBounded: true,
    maxLossStatus: 'FINITE' as const,
    maxDefinedLossUsd: 4.15,
    breakevens: [48582.96, 50417.04],
    netDebitOrCreditUsd: 0.85,
    isNetCredit: true,
    grossPnlUsd: -0.65,
    entryFeesUsd: 0.085,
    estimatedExitFeesUsd: 0.085,
    totalEstimatedFeesUsd: 0.17,
    estimatedNetPnlUsd: -0.82,
    realizedNetPnlUsd: 0,
    targetBasis: 'PCT_OF_MAX_PROFIT' as const,
    pctOfMaxProfitApplicable: true,
    pctOfMaxProfitLabel: '50% of Max Profit',
    configuredTargetPct: 50,
    alternativeTargetValue: null,
    configuredTargetUsd: 0.425,
    targetProgressPct: 0,
    remainingEstimatedProfitToTargetUsd: 1.245,
    isProfitTargetReached: false,
    marginRequiredUsd: 0.5,
    availableMarginUsd: 1000,
    marginUtilizationPct: 0.05,
    activationBlocked: false,
    requiresAlternativeTargetBasis: false,
    blockReasons: [],
    hasUndefinedRiskShortLeg: false,
    valuationSource: 'ESTIMATED_MODEL' as const,
  };

  const safeCheck = evaluateStrategyEmergencyRisk({
    payoffMetrics: safePayoff,
    policy: {
      enabled: true,
      maxStrategyLossUsd: null,
      maxDrawdownPctOfMargin: 55,
      marginExhaustionCeilingPct: 85,
      unhedgedShortAlert: true,
      autoTriggerCoordinatedExit: true,
    },
    accountTotalMarginUsedUsd: 25,
    accountTotalWalletEquityUsd: 1000,
    legs: [
      { symbol: 'P-BTC-48500-311226', type: 'PUT', action: 'SELL', contracts: 50 },
      { symbol: 'P-BTC-48400-311226', type: 'PUT', action: 'BUY', contracts: 50 },
      { symbol: 'C-BTC-50500-311226', type: 'CALL', action: 'SELL', contracts: 50 },
      { symbol: 'C-BTC-50600-311226', type: 'CALL', action: 'BUY', contracts: 50 },
    ],
  });
  assert.equal(safeCheck.strategyDrawdownPct, 19.76);
  assert.equal(safeCheck.triggered, false);
  assert.equal(safeCheck.shouldExitAllLegs, false);
  assert.equal(safeCheck.severity, 'NORMAL');
  assert.equal(safeCheck.reasons.length, 0);

  // Real emergency breach: -$2.50 / $4.15 = 60.24% >= 55%
  const breachCheck = evaluateStrategyEmergencyRisk({
    payoffMetrics: {
      ...safePayoff,
      estimatedNetPnlUsd: -2.5,
    },
    policy: {
      enabled: true,
      maxStrategyLossUsd: null,
      maxDrawdownPctOfMargin: 55,
      marginExhaustionCeilingPct: 85,
      unhedgedShortAlert: true,
      autoTriggerCoordinatedExit: true,
    },
    accountTotalMarginUsedUsd: 25,
    accountTotalWalletEquityUsd: 1000,
  });
  assert.equal(breachCheck.strategyDrawdownPct, 60.24);
  assert.equal(breachCheck.triggered, true);
  assert.equal(breachCheck.shouldExitAllLegs, true);
  assert.equal(breachCheck.severity, 'EMERGENCY');
});

test('resolveAuthoritativeBasketMarginUsd unifies risk gate and leg card margins', () => {
  // 4 legs x 50 cts x $0.50/lot spread margin => $25.00 total ($6.25/leg)
  const scaled = resolveAuthoritativeBasketMarginUsd({
    legs: [
      { contracts: 50 },
      { contracts: 50 },
      { contracts: 50 },
      { contracts: 50 },
    ],
    netSpreadMarginPerLotUsd: 0.5,
    explicitBasketMarginUsd: 0.5,
  });
  assert.equal(scaled, 25.0);
  assert.equal(+(scaled / 4).toFixed(2), 6.25);

  // Explicit per-leg netMarginRequiredUsd sums authoritatively
  const fromLegs = resolveAuthoritativeBasketMarginUsd({
    legs: [
      { contracts: 50, netMarginRequiredUsd: 6.25 },
      { contracts: 50, netMarginRequiredUsd: 6.25 },
      { contracts: 50, netMarginRequiredUsd: 6.25 },
      { contracts: 50, netMarginRequiredUsd: 6.25 },
    ],
    netSpreadMarginPerLotUsd: 0.5,
    explicitBasketMarginUsd: 0.5,
  });
  assert.equal(fromLegs, 25.0);

  // Fallback to explicit basket margin when legs have no margin/per-lot info
  const fallback = resolveAuthoritativeBasketMarginUsd({
    legs: [{ contracts: 1 }],
    netSpreadMarginPerLotUsd: 0,
    explicitBasketMarginUsd: 12.34,
  });
  assert.equal(fallback, 12.34);
});

test('computeOptionsPayoffMetrics computes fee-adjusted breakevens distinct from raw strikes', () => {
  const payoff = computeOptionsPayoffMetrics({
    legs: [
      { symbol: 'P-BTC-48500-311226', type: 'PUT', action: 'SELL', strike: 48500, contracts: 50, contractValue: 0.001, entryPremium: 240, markPremium: 240 },
      { symbol: 'P-BTC-48400-311226', type: 'PUT', action: 'BUY', strike: 48400, contracts: 50, contractValue: 0.001, entryPremium: 190, markPremium: 190 },
      { symbol: 'C-BTC-50500-311226', type: 'CALL', action: 'SELL', strike: 50500, contracts: 50, contractValue: 0.001, entryPremium: 230, markPremium: 230 },
      { symbol: 'C-BTC-50600-311226', type: 'CALL', action: 'BUY', strike: 50600, contracts: 50, contractValue: 0.001, entryPremium: 180, markPremium: 180 },
    ],
    currentSpot: 49500,
    targetPct: 50,
    targetBasis: 'PCT_OF_MAX_PROFIT',
    marginRequiredUsd: 25,
    availableMarginUsd: 1000,
  });

  assert.equal(payoff.breakevens.length, 2);
  assert.ok(payoff.breakevens[0] < 48500, `Expected lower BE < 48500, got ${payoff.breakevens[0]}`);
  assert.ok(payoff.breakevens[1] > 50500, `Expected upper BE > 50500, got ${payoff.breakevens[1]}`);
  assert.equal(payoff.marginRequiredUsd, 25);
});

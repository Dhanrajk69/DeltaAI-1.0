import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOptionsDiagnosticsLines,
  computeAdaptiveOptionsPositionSize,
  computeOptionsNetStrategyPnl,
  computeOptionsStrategyPerformance,
  evaluateOptionsAdjustmentAdvisory,
  evaluateOptionsChainFreshness,
  evaluateOptionsStagedProfitPlan,
  recommendOptionsStrategy,
  reconcileMultiLegExecution,
  validateOptionsStrategyRisk,
  type OptionsChainLegQuote,
} from '../src/utils/optionsLabIntelligence';

const NOW = 1_750_000_000_000;

function makeFreshSpread(overrides?: Partial<OptionsChainLegQuote>): OptionsChainLegQuote[] {
  return [
    {
      symbol: 'C-BTC-90000-281226',
      type: 'CALL',
      action: 'BUY',
      strike: 90000,
      contracts: 10,
      contractValue: 0.001,
      entryPremium: 1200,
      markPremium: 1350,
      bestBid: 1330,
      bestAsk: 1360,
      bidSize: 20,
      askSize: 20,
      iv: 0.55,
      dte: 4,
      quoteTimestampMs: NOW - 5_000,
      ...overrides,
    },
    {
      symbol: 'C-BTC-92000-281226',
      type: 'CALL',
      action: 'SELL',
      strike: 92000,
      contracts: 10,
      contractValue: 0.001,
      entryPremium: 600,
      markPremium: 680,
      bestBid: 665,
      bestAsk: 695,
      bidSize: 20,
      askSize: 20,
      iv: 0.57,
      dte: 4,
      quoteTimestampMs: NOW - 5_000,
    },
  ];
}

test('P0-1: evaluateOptionsChainFreshness blocks stale, missing, wide-spread, and below-minQty quotes', () => {
  const fresh = evaluateOptionsChainFreshness({
    legs: makeFreshSpread(),
    nowMs: NOW,
    requireQuoteTimestamp: true,
  });
  assert.equal(fresh.passed, true);

  const stale = evaluateOptionsChainFreshness({
    legs: makeFreshSpread({ quoteTimestampMs: NOW - 60_000 }),
    nowMs: NOW,
    requireQuoteTimestamp: true,
  });
  assert.equal(stale.passed, false);
  assert.equal(stale.isStaleOrUnavailable, true);
  assert.equal(stale.staleLegs.length, 1);

  const wide = evaluateOptionsChainFreshness({
    legs: makeFreshSpread({ bestBid: 1000, bestAsk: 1400, markPremium: 1200 }),
    nowMs: NOW,
  });
  assert.equal(wide.passed, false);
  assert.equal(wide.wideSpreadLegs.length, 1);

  const belowMin = evaluateOptionsChainFreshness({
    legs: makeFreshSpread({ contracts: 1, minOrderQty: 5 }),
    nowMs: NOW,
  });
  assert.equal(belowMin.passed, false);
  assert.equal(belowMin.minQtyInvalidLegs.length, 1);
});

test('P0-2: computeOptionsNetStrategyPnl differentiates mark P&L vs executable bid/ask liquidation P&L', () => {
  // Single long call where mark looks profitable ($1050 > $1000), but bid is below entry ($970 < $1000)!
  const res = computeOptionsNetStrategyPnl({
    mode: 'PAPER',
    legs: [
      {
        symbol: 'C-BTC-90000-281226',
        type: 'CALL',
        action: 'BUY',
        strike: 90000,
        contracts: 100, // 0.1 BTC
        contractValue: 0.001,
        entryPremium: 1000,
        markPremium: 1050,
        bestBid: 970,
        bestAsk: 1130,
      },
    ],
  });

  assert.equal(res.mode, 'PAPER');
  assert.ok(res.netMarkStrategyPnlUsd > 0);
  assert.ok(res.netLiquidationStrategyPnlUsd < 0);
  assert.equal(res.markVsLiquidationDivergence, true);
  assert.ok(res.totalFeesUsd > 0);
  assert.ok(res.totalGstUsd > 0);
  assert.ok(res.totalEstimatedSlippageUsd > 0);
  assert.ok(res.liquidationDragUsd > 0);
});

test('P0-3: reconcileMultiLegExecution detects unhedged short exposure, orders BUY first, and handles timeouts', () => {
  const unhedged = reconcileMultiLegExecution({
    mode: 'PAPER',
    executionStartedAtMs: NOW - 3_000,
    nowMs: NOW,
    legs: [
      {
        symbol: 'C-BTC-92000-281226',
        action: 'SELL',
        type: 'CALL',
        targetContracts: 10,
        filledContracts: 10,
        state: 'FILLED',
        updatedAtMs: NOW - 1_000,
      },
      {
        symbol: 'C-BTC-90000-281226',
        action: 'BUY',
        type: 'CALL',
        targetContracts: 10,
        filledContracts: 0,
        state: 'FAILED',
        updatedAtMs: NOW - 1_000,
      },
    ],
  });

  assert.equal(unhedged.status, 'UNHEDGED_EXPOSURE');
  assert.equal(unhedged.hasUnhedgedShortExposure, true);
  assert.equal(unhedged.unhedgedShortContracts, 10);
  assert.equal(unhedged.safeToProceed, false);
  // Protective BUY leg must be sequenced BEFORE short leg!
  assert.ok(unhedged.recommendedFillSequence[0].startsWith('BUY '));
  assert.ok(unhedged.emergencyActions.some((a) => a.action === 'CLOSE_SHORT_EXPOSURE'));

  const timedOut = reconcileMultiLegExecution({
    mode: 'PAPER',
    executionStartedAtMs: NOW - 20_000,
    nowMs: NOW,
    timeoutMs: 15_000,
    legs: [
      {
        symbol: 'C-BTC-90000-281226',
        action: 'BUY',
        type: 'CALL',
        targetContracts: 10,
        filledContracts: 4,
        state: 'PARTIAL',
        updatedAtMs: NOW - 18_000,
      },
    ],
  });
  assert.equal(timedOut.status, 'TIMEOUT');
  assert.deepEqual(timedOut.timedOutLegs, ['C-BTC-90000-281226']);
});

test('P0-4: validateOptionsStrategyRisk blocks uncovered short risk & insufficient collateral', () => {
  const nakedShort = validateOptionsStrategyRisk({
    mode: 'PAPER',
    legs: [
      {
        symbol: 'C-BTC-95000-281226',
        type: 'CALL',
        action: 'SELL',
        strike: 95000,
        contracts: 5,
        contractValue: 0.001,
        entryPremium: 500,
        markPremium: 500,
        bestBid: 490,
        bestAsk: 510,
        iv: 0.6,
        dte: 3,
        quoteTimestampMs: NOW,
      },
    ],
    underlyingSpot: 90000,
    maxTheoreticalLossUsd: null,
    marginRequiredUsd: 100,
    availableCollateralUsd: 500,
    nowMs: NOW,
  });
  assert.equal(nakedShort.passed, false);
  assert.equal(nakedShort.isDefinedRisk, false);
  assert.ok(nakedShort.blockCodes.includes('UNBOUNDED_RISK_BLOCKED'));

  const validSpread = validateOptionsStrategyRisk({
    mode: 'PAPER',
    legs: makeFreshSpread(),
    underlyingSpot: 90500,
    maxTheoreticalLossUsd: 6,
    marginRequiredUsd: 6,
    availableCollateralUsd: 500,
    maxRiskBudgetUsd: 30,
    nowMs: NOW,
  });
  assert.equal(validSpread.passed, true);
  assert.equal(validSpread.isDefinedRisk, true);
  assert.notEqual(validSpread.greeksSummary.netDelta, null);
});

test('P1-5: recommendOptionsStrategy maps market & IV regimes to defined-risk candidates', () => {
  const bullLowIv = recommendOptionsStrategy({ trendBias: 'BULLISH', adx14: 28, ivPct: 35, historicalVolPct: 42 });
  assert.equal(bullLowIv.primaryStrategy, 'Bull Call Debit Spread');

  const bullHighIv = recommendOptionsStrategy({ trendBias: 'BULLISH', adx14: 26, ivPct: 72, historicalVolPct: 50 });
  assert.equal(bullHighIv.primaryStrategy, 'Bull Put Credit Spread');

  const rangeHighIv = recommendOptionsStrategy({ trendBias: 'NEUTRAL', adx14: 13, ivPct: 70, historicalVolPct: 45 });
  assert.equal(rangeHighIv.primaryStrategy, 'Defined-Risk Iron Condor');

  const bigMoveLowIv = recommendOptionsStrategy({ trendBias: 'NEUTRAL', expectedLargeMove: true, ivPct: 32, historicalVolPct: 38 });
  assert.equal(bigMoveLowIv.primaryStrategy, 'Long Strangle');
});

test('P1-6: computeAdaptiveOptionsPositionSize matches exact risk/liquidity example ($30/$10=3, liq=2 -> 2)', () => {
  const riskOnly = computeAdaptiveOptionsPositionSize({
    mode: 'PAPER',
    approvedRiskBudgetUsd: 30,
    maxNetLossPerLotUsd: 10,
    marginPerLotUsd: 10,
    availableMarginUsd: 500,
  });
  assert.equal(riskOnly.approved, true);
  assert.equal(riskOnly.riskBasedLots, 3);
  assert.equal(riskOnly.approvedLots, 3);
  assert.equal(riskOnly.limitingFactor, 'RISK');

  const liquidityCapped = computeAdaptiveOptionsPositionSize({
    mode: 'PAPER',
    approvedRiskBudgetUsd: 30,
    maxNetLossPerLotUsd: 10,
    marginPerLotUsd: 10,
    availableMarginUsd: 500,
    maxLiquidityLots: 2,
  });
  assert.equal(liquidityCapped.approved, true);
  assert.equal(liquidityCapped.riskBasedLots, 3);
  assert.equal(liquidityCapped.approvedLots, 2);
  assert.equal(liquidityCapped.limitingFactor, 'LIQUIDITY');
  assert.equal(liquidityCapped.totalMaxLossUsd, 20);
});

test('P1-7: evaluateOptionsStagedProfitPlan handles TP1/TP2/TP3, trailing profit, max-loss, expiry, and IV crush', () => {
  const tp1 = evaluateOptionsStagedProfitPlan({
    mode: 'PAPER',
    maxProfitUsd: 100,
    maxLossUsd: 50,
    currentNetLiquidationPnlUsd: 32,
  });
  assert.equal(tp1.exitSignal, 'PARTIAL_TP1');
  assert.equal(tp1.tp1Hit, true);
  assert.ok(tp1.trailingFloorUsd !== null && tp1.trailingFloorUsd > 0);

  const trailProtect = evaluateOptionsStagedProfitPlan({
    mode: 'PAPER',
    maxProfitUsd: 100,
    maxLossUsd: 50,
    peakNetLiquidationPnlUsd: 60,
    currentNetLiquidationPnlUsd: 35, // below 60 * 0.65 = 39
  });
  assert.equal(trailProtect.exitSignal, 'TRAILING_PROTECT');

  const maxLoss = evaluateOptionsStagedProfitPlan({
    mode: 'PAPER',
    maxProfitUsd: 100,
    maxLossUsd: 50,
    currentNetLiquidationPnlUsd: -36, // <= -35
  });
  assert.equal(maxLoss.exitSignal, 'MAX_LOSS_EXIT');

  const expiryExit = evaluateOptionsStagedProfitPlan({
    mode: 'PAPER',
    maxProfitUsd: 100,
    maxLossUsd: 50,
    currentNetLiquidationPnlUsd: 10,
    hoursToExpiry: 3,
  });
  assert.equal(expiryExit.exitSignal, 'EXPIRY_EXIT');

  const ivCrush = evaluateOptionsStagedProfitPlan({
    mode: 'PAPER',
    maxProfitUsd: 100,
    maxLossUsd: 50,
    currentNetLiquidationPnlUsd: 12,
    ivCrushRiskDetected: true,
  });
  assert.equal(ivCrush.exitSignal, 'IV_CRUSH_EXIT');
});

test('P1-8: evaluateOptionsAdjustmentAdvisory refuses risk expansion & unreconciled legs', () => {
  const blocksMoreRisk = evaluateOptionsAdjustmentAdvisory({
    mode: 'PAPER',
    currentMaxLossUsd: 20,
    proposedMaxLossUsd: 40,
    availableCollateralUsd: 500,
    netDelta: 0.1,
    dteDays: 3,
    allLegsReconciled: true,
  });
  assert.equal(blocksMoreRisk.approvedBySafetyRules, false);
  assert.equal(blocksMoreRisk.increasesRisk, true);
  assert.equal(blocksMoreRisk.advisoryOnly, true);

  const rollSoon = evaluateOptionsAdjustmentAdvisory({
    mode: 'PAPER',
    currentMaxLossUsd: 20,
    proposedMaxLossUsd: 20,
    availableCollateralUsd: 500,
    netDelta: 0.1,
    dteDays: 1.0,
    allLegsReconciled: true,
  });
  assert.equal(rollSoon.recommendedAction, 'ROLL_EXPIRY');
  assert.equal(rollSoon.approvedBySafetyRules, true);
});

test('P2-9: computeOptionsStrategyPerformance strictly isolates PAPER vs LIVE & formats diagnostics', () => {
  const trades = [
    { mode: 'PAPER' as const, strategyName: 'Iron Condor 2-DTE', netPnlUsd: 18, feesUsd: 1.2, slippageUsd: 0.5, openedAtMs: NOW - 7_200_000, closedAtMs: NOW },
    { mode: 'PAPER' as const, strategyName: 'Iron Condor 2-DTE', netPnlUsd: -6, feesUsd: 1.1, slippageUsd: 0.4, openedAtMs: NOW - 3_600_000, closedAtMs: NOW },
    { mode: 'LIVE' as const, strategyName: 'Iron Condor 2-DTE', netPnlUsd: 99, feesUsd: 2.0, slippageUsd: 0.8, openedAtMs: NOW - 3_600_000, closedAtMs: NOW },
  ];

  const paperStats = computeOptionsStrategyPerformance(trades, 'PAPER');
  const liveStats = computeOptionsStrategyPerformance(trades, 'LIVE');

  assert.equal(paperStats.length, 1);
  assert.equal(paperStats[0].trades, 2);
  assert.equal(paperStats[0].netPnlUsd, 12);
  assert.equal(paperStats[0].winRatePct, 50);
  assert.equal(paperStats[0].profitFactor, 3);
  assert.equal(paperStats[0].maxDrawdownUsd, 6);

  assert.equal(liveStats.length, 1);
  assert.equal(liveStats[0].trades, 1);
  assert.equal(liveStats[0].netPnlUsd, 99);

  const legs = makeFreshSpread();
  const lines = buildOptionsDiagnosticsLines({
    mode: 'PAPER',
    strategyName: 'Bull Call Debit Spread',
    chain: evaluateOptionsChainFreshness({ legs, nowMs: NOW }),
    pnl: computeOptionsNetStrategyPnl({ mode: 'PAPER', legs }),
    risk: validateOptionsStrategyRisk({ mode: 'PAPER', legs, underlyingSpot: 90500, maxTheoreticalLossUsd: 6, marginRequiredUsd: 6, availableCollateralUsd: 500, nowMs: NOW }),
    sizing: computeAdaptiveOptionsPositionSize({ mode: 'PAPER', approvedRiskBudgetUsd: 30, maxNetLossPerLotUsd: 10, marginPerLotUsd: 10, availableMarginUsd: 500 }),
    recommendation: recommendOptionsStrategy({ trendBias: 'BULLISH', adx14: 28, ivPct: 38 }),
  });
  assert.equal(lines.length, 6);
  assert.ok(lines[0].startsWith('Mode: PAPER'));
});

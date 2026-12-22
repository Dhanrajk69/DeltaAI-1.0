import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  computeOptionBidAskSpreadPct,
  computeOptionMidPrice,
  computeOptionsBasketMidMtm,
  evaluateOptionsLabCprRouting,
  formatExpiryDdMmYy,
  isOptionTickerLiquid,
  resolveOptionsLabTargetExpiry,
  selectLiveDebitSpreadFromChain,
  selectLiveIronCondorFromChain,
  type LiveOptionChainTicker,
} from '../src/utils/optionsExpiryUtils';
import { buildOptionsProfitLadder } from '../src/utils/optionsProfitLadder';
import { computeOptionsPayoffMetrics } from '../src/utils/optionsStrategyPayoffEngine';
import {
  computeMarketableLimitPrice,
  executeMultiLegOptionsAtomic,
  type AtomicOptionLegInput,
} from '../src/server/multiLegOptionsExecutor';
import { releaseOptionsLockAtomic } from '../src/server/engineStateStore';
import { OPTIONS_LAB_CONTEXT } from '../src/utils/strategyContext';

async function runTests() {
  console.log('--- Running Options Lab Isolated CPR & 2-Wave Maker Atomic Tests ---');

  // 1. Verify OPTIONS_LAB_CONTEXT defaults & thresholds (SL: NONE, 12h 0-DTE/2-DTE rule, +50% unified target)
  assert.strictEqual(OPTIONS_LAB_CONTEXT.defaultTradingMode, 'LIVE');
  assert.strictEqual(OPTIONS_LAB_CONTEXT.enforcesHardHtfBearishLongBlock, false);
  assert.strictEqual(OPTIONS_LAB_CONTEXT.narrowCprMaxWidthPct, 0.25);
  assert.strictEqual(OPTIONS_LAB_CONTEXT.wideCprMinWidthPct, 0.45);
  assert.strictEqual(OPTIONS_LAB_CONTEXT.maxBidAskSpreadPct, 1.5);
  assert.strictEqual(OPTIONS_LAB_CONTEXT.zeroDteMinHoursRemaining, 12);
  assert.strictEqual(OPTIONS_LAB_CONTEXT.rollForwardDteDays, 2);
  assert.strictEqual(OPTIONS_LAB_CONTEXT.preExpiryGammaExitHours, 0);
  assert.strictEqual(OPTIONS_LAB_CONTEXT.disablePreExpiryForcedExit, true);
  assert.strictEqual(OPTIONS_LAB_CONTEXT.noStopLoss, true);
  assert.strictEqual(OPTIONS_LAB_CONTEXT.stopLossLabel, 'SL: NONE (DEFINED RISK / EXPIRY)');
  assert.strictEqual(OPTIONS_LAB_CONTEXT.profitTargetPct, 50);
  assert.strictEqual(OPTIONS_LAB_CONTEXT.simultaneousAllLegClose, true);
  assert.deepStrictEqual(OPTIONS_LAB_CONTEXT.profitLadderPct, [50, 50, 50, 50]);
  assert.strictEqual(OPTIONS_LAB_CONTEXT.basketStopLossPct, null);

  // Verify 12h 0-DTE / 2-DTE rollover rule around 12:00 UTC settlement
  const atZeroUtc = Date.UTC(2026, 10, 17, 0, 0, 0); // 12.0h remaining before 12:00 UTC -> 0-DTE
  const zeroDteResolved = resolveOptionsLabTargetExpiry(atZeroUtc);
  assert.strictEqual(zeroDteResolved.isZeroDte, true);
  assert.strictEqual(zeroDteResolved.rolledTo2Dte, false);
  assert.strictEqual(zeroDteResolved.expiry.dte, 0);

  const atThreeUtc = Date.UTC(2026, 10, 17, 3, 0, 0); // 9.0h remaining (<12h) -> 2-DTE rollover
  const twoDteResolved = resolveOptionsLabTargetExpiry(atThreeUtc);
  assert.strictEqual(twoDteResolved.isZeroDte, false);
  assert.strictEqual(twoDteResolved.rolledTo2Dte, true);
  assert.strictEqual(twoDteResolved.expiry.dte, 2);
  console.log('✓ 1. OPTIONS_LAB_CONTEXT (SL: NONE, 12h 0-DTE/2-DTE rollover, +50% unified target) verified');

  // 2. CPR-Only Strategy Routing (Narrow / Moderate / Wide)
  const narrowBull = evaluateOptionsLabCprRouting({
    cprWidthPct: 0.18,
    spotPrice: 91200,
    tc: 90800,
    bc: 90636,
    pivot: 90718,
    r1: 92000,
    s1: 89500,
  });
  assert.strictEqual(narrowBull.regime, 'NARROW_BREAKOUT');
  assert.strictEqual(narrowBull.recommendedStrategy, 'Bull Call Spread');
  assert.strictEqual(narrowBull.allowAutoPilot, true);

  const narrowBear = evaluateOptionsLabCprRouting({
    cprWidthPct: 0.18,
    spotPrice: 90100,
    tc: 90800,
    bc: 90636,
    pivot: 90718,
    r1: 92000,
    s1: 89500,
  });
  assert.strictEqual(narrowBear.regime, 'NARROW_BREAKOUT');
  assert.strictEqual(narrowBear.recommendedStrategy, 'Bear Put Spread');
  assert.strictEqual(narrowBear.allowAutoPilot, true);

  const narrowInside = evaluateOptionsLabCprRouting({
    cprWidthPct: 0.18,
    spotPrice: 90700,
    tc: 90800,
    bc: 90636,
  });
  assert.strictEqual(narrowInside.allowAutoPilot, false);

  const moderate = evaluateOptionsLabCprRouting({
    cprWidthPct: 0.34,
    spotPrice: 91200,
    tc: 90900,
    bc: 90600,
  });
  assert.strictEqual(moderate.regime, 'MODERATE_NEUTRAL');
  assert.strictEqual(moderate.allowAutoPilot, false);
  assert.strictEqual(
    moderate.statusMessage,
    'CPR NEUTRAL — AWAITING NARROW (<0.25%) OR WIDE (>=0.45%) CPR'
  );

  const wide = evaluateOptionsLabCprRouting({
    cprWidthPct: 0.55,
    spotPrice: 90700,
    tc: 91000,
    bc: 90500,
    r1: 92000,
    s1: 89000,
  });
  assert.strictEqual(wide.regime, 'WIDE_RANGE');
  assert.strictEqual(wide.recommendedStrategy, 'Iron Condor');
  assert.strictEqual(wide.allowAutoPilot, true);
  console.log('✓ 2. CPR-Only routing (Narrow / Moderate / Wide) verified');

  // 3. Liquidity Filter (<= 1.5% bid-ask spread + active OI/depth) & Strike Engines
  const futureMs = Date.now() + 4 * 86_400_000;
  const safeExp = formatExpiryDdMmYy(futureMs);
  const spot = 90000;

  const makeTicker = (
    type: 'call_options' | 'put_options',
    strike: number,
    delta: number,
    bid: number,
    ask: number,
    oi = 250
  ): LiveOptionChainTicker => ({
    symbol: `${type === 'call_options' ? 'C' : 'P'}-BTC-${strike}-${safeExp}`,
    productId: strike + (type === 'call_options' ? 100000 : 200000),
    contractType: type,
    underlying: 'BTC',
    strikePrice: strike,
    expiryDdMmYy: safeExp,
    markPrice: (bid + ask) / 2,
    spotPrice: spot,
    bestBid: bid,
    bestAsk: ask,
    openInterest: oi,
    volume: 100,
    bidSize: 20,
    askSize: 20,
    delta,
    gamma: 0.0001,
    theta: -30,
    vega: 12,
    contractValue: 0.001,
  });

  // Illiquid wide-spread option (>1.5%) must fail liquidity guard
  const illiquidCall = makeTicker('call_options', 90000, 0.5, 1000, 1040, 200);
  assert.ok(computeOptionBidAskSpreadPct(illiquidCall) > 1.5);
  assert.strictEqual(isOptionTickerLiquid(illiquidCall, 1.5), false);

  // Liquid option (<=1.5%) passes liquidity guard
  const liquidCall = makeTicker('call_options', 90000, 0.5, 1000, 1010, 200);
  assert.strictEqual(computeOptionMidPrice(liquidCall), 1005);
  assert.strictEqual(isOptionTickerLiquid(liquidCall, 1.5), true);

  // Build liquid BTC chain (>= 2 DTE)
  const btcChain: LiveOptionChainTicker[] = [
    // Calls
    makeTicker('call_options', 90000, 0.50, 2000, 2020, 500), // 0.50Δ Long Call
    makeTicker('call_options', 91000, 0.35, 1450, 1465, 400),
    makeTicker('call_options', 92000, 0.25, 1000, 1010, 450), // 0.25Δ Short Call for Bull Call Spread
    makeTicker('call_options', 93000, 0.18, 600, 606, 400),   // 0.18Δ Short Call outside R1=92500
    makeTicker('call_options', 94000, 0.10, 320, 324, 350),   // +$1,000 BTC Long Call Wing
    // Puts
    makeTicker('put_options', 90000, -0.50, 1980, 2000, 500), // -0.50Δ Long Put
    makeTicker('put_options', 89000, -0.35, 1400, 1414, 400),
    makeTicker('put_options', 88000, -0.25, 950, 960, 450),   // -0.25Δ Short Put for Bear Put Spread
    makeTicker('put_options', 87000, -0.18, 580, 586, 400),   // -0.18Δ Short Put outside S1=87500
    makeTicker('put_options', 86000, -0.10, 300, 304, 350),   // -$1,000 BTC Long Put Wing
  ];

  // Test Debit Spread (Bull Call Spread): 0.45–0.55Δ Long + 0.20–0.30Δ Short
  const bullSpread = selectLiveDebitSpreadFromChain({
    tickers: btcChain,
    underlying: 'BTC',
    strategyName: 'Bull Call Spread',
    walletEquityUsd: 1000,
    fallbackSpotPrice: spot,
    maxBidAskSpreadPct: 1.5,
  });
  assert.ok(bullSpread, 'Bull Call Spread should resolve on liquid chain');
  assert.strictEqual(bullSpread!.longStrike, 90000);
  assert.strictEqual(bullSpread!.shortStrike, 92000);
  assert.strictEqual(bullSpread!.liquidityGuardPassed, true);
  assert.ok(bullSpread!.maxLegSpreadPct <= 1.5);
  assert.strictEqual(bullSpread!.exceedsOnePctRiskCap, false);

  // Test Credit Spread (Iron Condor): 0.16–0.20Δ outside R1/S1 + $1,000 BTC wings
  const icSetup = selectLiveIronCondorFromChain({
    tickers: btcChain,
    underlying: 'BTC',
    walletEquityUsd: 1000,
    fallbackSpotPrice: spot,
    r1: 92500,
    s1: 87500,
    maxBidAskSpreadPct: 1.5,
  });
  assert.ok(icSetup, 'Iron Condor should resolve on liquid chain');
  assert.strictEqual(icSetup!.shortCallStrike, 93000);
  assert.strictEqual(icSetup!.longCallStrike, 94000);
  assert.strictEqual(icSetup!.shortPutStrike, 87000);
  assert.strictEqual(icSetup!.longPutStrike, 86000);
  assert.strictEqual(icSetup!.liquidityGuardPassed, true);
  assert.ok(icSetup!.maxLegSpreadPct <= 1.5);
  console.log('✓ 3. Liquidity-filtered Strike Engine (Debit + Iron Condor R1/S1 + $1k wings) verified');

  // 4. Simultaneous All-Leg Marketable IOC Execution & Atomic Rollback Guard
  const testLegs: AtomicOptionLegInput[] = [
    {
      legId: 'long-1',
      productId: 190000,
      symbol: `C-BTC-90000-${safeExp}`,
      side: 'buy',
      contracts: 1,
      bestBid: 2000,
      bestAsk: 2020,
      markPrice: 2010,
      strike: 90000,
      expiryTimestampMs: futureMs,
    },
    {
      legId: 'short-1',
      productId: 192000,
      symbol: `C-BTC-92000-${safeExp}`,
      side: 'sell',
      contracts: 1,
      bestBid: 1000,
      bestAsk: 1010,
      markPrice: 1005,
      strike: 92000,
      expiryTimestampMs: futureMs,
    },
  ];

  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deltaai-cpr-test-'));
  try {
    // 4a. Happy path: All legs dispatch simultaneously as marketable IOC limit orders and fill cleanly
    const dispatchedPayloads: any[] = [];
    const atomicSuccess = await executeMultiLegOptionsAtomic({
      dataDir: tmpDataDir,
      strategyName: 'Test Bull Call Spread',
      legs: testLegs,
      apiKey: 'test-key',
      apiSecret: 'test-secret',
      environment: 'PROD',
      skipExchangeLockCheck: true,
      dispatchOrder: async ({ orderPayload }) => {
        dispatchedPayloads.push(orderPayload);
        return {
          ok: true,
          orderId: `ord-${dispatchedPayloads.length}`,
          state: 'closed',
          orderResult: {
            id: `ord-${dispatchedPayloads.length}`,
            state: 'closed',
            size: orderPayload.size,
            unfilled_size: 0,
            average_fill_price: Number(orderPayload.limit_price),
          },
        };
      },
    });
    assert.strictEqual(atomicSuccess.ok, true);
    assert.strictEqual(atomicSuccess.executedLegs.length, 2);
    assert.strictEqual(dispatchedPayloads[0].side, 'buy');
    assert.strictEqual(dispatchedPayloads[0].order_type, 'limit_order');
    assert.strictEqual(dispatchedPayloads[0].time_in_force, 'ioc');
    assert.strictEqual(
      Number(dispatchedPayloads[0].limit_price),
      computeMarketableLimitPrice('buy', 2000, 2020, 2010)
    );
    assert.strictEqual(dispatchedPayloads[1].side, 'sell');

    releaseOptionsLockAtomic(tmpDataDir, 'CLOSED');

    // 4b. Failure path: Long leg fills, Short leg rejects -> immediate reduce_only rollback of filled leg
    const rollbackPayloads: any[] = [];
    const auditEntries: any[] = [];
    const atomicRollback = await executeMultiLegOptionsAtomic({
      dataDir: tmpDataDir,
      strategyName: 'Test Rollback Spread',
      legs: testLegs,
      apiKey: 'test-key',
      apiSecret: 'test-secret',
      environment: 'PROD',
      skipExchangeLockCheck: true,
      dispatchOrder: async ({ orderPayload }) => {
        rollbackPayloads.push(orderPayload);
        if (orderPayload.reduce_only) {
          return {
            ok: true,
            orderId: 'rb-1',
            state: 'closed',
            orderResult: { id: 'rb-1', state: 'closed', size: orderPayload.size, unfilled_size: 0 },
          };
        }
        if (orderPayload.side === 'buy') {
          return {
            ok: true,
            orderId: 'w1-1',
            state: 'closed',
            orderResult: { id: 'w1-1', state: 'closed', size: orderPayload.size, unfilled_size: 0 },
          };
        }
        return { ok: false, error: 'Simulated Short leg rejection', code: 'SHORT_LEG_REJECTED' };
      },
      appendAuditLog: (entry) => auditEntries.push(entry),
    });
    assert.strictEqual(atomicRollback.ok, false);
    assert.strictEqual(atomicRollback.code, 'ATOMIC_SPREAD_ROLLBACK');
    assert.strictEqual(atomicRollback.rollbackExecuted, true);
    assert.ok(rollbackPayloads.some((p) => p.reduce_only === true && p.side === 'sell'));
    assert.ok(auditEntries.some((e) => e.type === 'ATOMIC_SPREAD_ROLLBACK'));
    console.log('✓ 4. Simultaneous All-Leg Marketable IOC Execution & Atomic Rollback Guard verified');
  } finally {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }

  // 5. Net Basket Mid-Price MTM & Unified +50% All-Leg Basket Profit Target (SL: NONE)
  const mtmDebitGain = computeOptionsBasketMidMtm([
    {
      action: 'BUY',
      contracts: 10,
      contractValue: 0.001,
      entryPrice: 2000,
      bestBid: 2590,
      bestAsk: 2610, // mid = 2600 (+$6.00)
    },
    {
      action: 'SELL',
      contracts: 10,
      contractValue: 0.001,
      entryPrice: 1000,
      bestBid: 1090,
      bestAsk: 1110, // mid = 1100 (-$1.00)
    },
  ]);
  // Net entry debit = $10.00, Net mid PnL = +$5.00 => +50% ROI
  assert.strictEqual(mtmDebitGain.netMidPnlUsd, 5);
  assert.strictEqual(mtmDebitGain.midPriceRoiPct, 50);

  const testLegsForPayoff = [
    {
      id: 'l1',
      type: 'CALL' as const,
      action: 'BUY' as const,
      strike: 90000,
      expiry: safeExp,
      contracts: 10,
      contractValue: 0.001,
      symbol: `C-BTC-90000-${safeExp}`,
      entryPremium: 2000,
      markPremium: 2600,
      delta: 0.5,
      gamma: 0.0001,
      theta: -30,
      vega: 12,
      iv: 55,
    },
    {
      id: 'l2',
      type: 'CALL' as const,
      action: 'SELL' as const,
      strike: 92000,
      expiry: safeExp,
      contracts: 10,
      contractValue: 0.001,
      symbol: `C-BTC-92000-${safeExp}`,
      entryPremium: 1000,
      markPremium: 1100,
      delta: 0.25,
      gamma: 0.0001,
      theta: -20,
      vega: 10,
      iv: 52,
    },
  ];

  const unifiedPayoff = computeOptionsPayoffMetrics({
    legs: testLegsForPayoff.map((l) => ({
      id: l.id,
      symbol: l.symbol,
      type: l.type,
      action: l.action,
      strike: l.strike,
      contracts: l.contracts,
      contractValue: l.contractValue,
      entryPremium: l.entryPremium,
      markPremium: l.markPremium,
    })),
    currentSpot: 91500,
    targetPct: 50,
    targetBasis: 'PCT_OF_MAX_PROFIT',
  });

  const ladder = buildOptionsProfitLadder(
    {
      id: 'pos-test-1',
      symbol: 'BTC/USDT',
      strategyName: 'Bull Call Spread',
      regime: 'TRENDING',
      mode: 'LIVE',
      status: 'ACTIVE',
      openedAt: Date.now(),
      entryUnderlyingPrice: 90000,
      expiryDate: safeExp,
      dte: 4,
      legs: testLegsForPayoff,
      netDelta: 0.25,
      netGamma: 0,
      netTheta: -10,
      netVega: 2,
      netPremiumUsd: -10,
      maxRiskUsd: 10,
      maxProfitUsd: 10,
      maxProfitTargetPercent: 50,
      currentProfitPercent: 50,
      unrealisedPnlUsd: 5,
      marginRequiredUsd: 10.5,
      breakevenLower: 91000,
      breakevenUpper: 92000,
      slBreakevenActive: false,
      partialBooked: false,
      aiDirective: 'Bull Call Spread',
    } as any,
    91500,
    85,
    true,
    unifiedPayoff
  );
  assert.strictEqual(ladder.profitTargetPct, 50);
  assert.deepStrictEqual(
    ladder.steps.map((s) => s.targetPct),
    [50, 50, 50, 50]
  );
  assert.strictEqual(ladder.stopLossLabel, 'SL: NONE (DEFINED RISK / EXPIRY)');
  assert.strictEqual(ladder.liveProfitUsd, 5);
  assert.strictEqual(
    ladder.payoffMetrics.maxPossibleNetProfitUsd,
    unifiedPayoff.maxPossibleNetProfitUsd
  );
  assert.strictEqual(
    ladder.profitTargetUsd,
    +(unifiedPayoff.configuredTargetUsd || 0).toFixed(2)
  );
  console.log('✓ 5. Real-Time Mid-Price MTM & Unified +50% Basket Target (SL: NONE) verified');

  console.log('=== ALL OPTIONS LAB TESTS PASSED ===');
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});

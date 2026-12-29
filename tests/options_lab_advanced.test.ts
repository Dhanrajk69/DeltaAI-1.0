import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  tryAcquireOptionsLockAtomic,
  releaseOptionsLockAtomic,
  loadEngineState,
  isOptionsLockActive,
} from '../src/server/engineStateStore';
import {
  executeMultiLegOptionsAtomic,
  type AtomicOptionLegInput,
} from '../src/server/multiLegOptionsExecutor';
import {
  executeCoordinatedAllLegExit,
  acquirePaperOptionsLock,
} from '../src/server/optionsStrategyCoordinator';
import {
  resolveOptionsLabTargetExpiry,
  verifyOptionsContractsStrict,
  formatExpiryDdMmYy,
  type StrictChainTickerInput,
} from '../src/utils/optionsExpiryUtils';
import {
  computeOptionsPayoffMetrics,
  evaluateStrategyEmergencyRisk,
  estimateOptionsLegFeeUsd,
} from '../src/utils/optionsStrategyPayoffEngine';
import { buildOptionsProfitLadder } from '../src/utils/optionsProfitLadder';
import {
  computeBlackScholesGreeks,
  computeStrategyGreeksReport,
  computeSpotIvScenarioMatrix,
  evaluateOptionsVolAndLiquidity,
} from '../src/utils/optionsGreeksEngine';
import {
  recordOptionsTradeDna,
  loadOptionsTradeDnaHistory,
  computeOptionsPerformanceAnalytics,
} from '../src/server/optionsTradeDnaStore';
import type { OptionsTradeDnaRecord } from '../src/types';

let passed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

function makeTempDir(prefix = 'deltaai-opt-adv-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function main() {
  console.log('\n=== DELTAAI OPTIONS LAB ADVANCED SPECIFICATION TESTS (MODULES 1-14) ===');

  await test('1. Single Active Strategy Lock blocks duplicates, reconciles uncertain IOC fills, & preserves RECOVERY_REQUIRED on failed rollback', async () => {
    const tmpDir = makeTempDir();
    try {
      const first = tryAcquireOptionsLockAtomic(tmpDir, {
        activeStrategyName: 'Iron Condor',
        strategyGroupId: 'grp-ic-1',
        mode: 'LIVE',
        underlying: 'BTC',
        expiry: '201226',
        targetPct: 50,
      });
      assert.equal(first.acquired, true);
      assert.equal(isOptionsLockActive(first.lock), true);

      // Concurrent / duplicate acquisition MUST be rejected while active
      const dup = tryAcquireOptionsLockAtomic(tmpDir, {
        activeStrategyName: 'Bull Call Spread',
        strategyGroupId: 'grp-bcs-2',
        mode: 'LIVE',
        underlying: 'BTC',
        expiry: '201226',
        targetPct: 50,
      });
      assert.equal(dup.acquired, false);
      assert.match(dup.reason || '', /Per-symbol lock: active BTC option already open in LIVE mode/i);

      releaseOptionsLockAtomic(tmpDir, 'CLOSED');
      assert.equal(isOptionsLockActive(loadEngineState(tmpDir).optionsStrategyLock), false);

      const safeExpMs = Date.now() + 3 * 86_400_000;
      const safeExpDdMmYy = formatExpiryDdMmYy(safeExpMs);
      const legs: AtomicOptionLegInput[] = [
        {
          legId: 'leg-1',
          productId: 1001,
          symbol: `C-BTC-92000-${safeExpDdMmYy}`,
          side: 'sell',
          contracts: 5,
          bestBid: 800,
          bestAsk: 820,
          markPrice: 810,
          strike: 92000,
          expiryTimestampMs: safeExpMs,
        },
        {
          legId: 'leg-2',
          productId: 1002,
          symbol: `C-BTC-93000-${safeExpDdMmYy}`,
          side: 'buy',
          contracts: 5,
          bestBid: 450,
          bestAsk: 465,
          markPrice: 457.5,
          strike: 93000,
          expiryTimestampMs: safeExpMs,
        },
      ];

      // Case A: Leg 1 returns uncertain 'open' then reconciles to filled via getOrderStatus; Leg 2 rejects -> clean rollback releases lock
      let statusChecked = false;
      const rbPayloads: any[] = [];
      const resCleanRb = await executeMultiLegOptionsAtomic({
        dataDir: tmpDir,
        strategyName: 'Bear Call Spread',
        legs,
        apiKey: 'k',
        apiSecret: 's',
        environment: 'TESTNET',
        skipExchangeLockCheck: true,
        dispatchOrder: async ({ orderPayload }) => {
          if (orderPayload.reduce_only) {
            rbPayloads.push(orderPayload);
            return {
              ok: true,
              orderId: 'rb-ok-1',
              state: 'closed',
              orderResult: { id: 'rb-ok-1', state: 'closed', size: orderPayload.size, unfilled_size: 0 },
            };
          }
          if (orderPayload.product_id === 1001) {
            return {
              ok: true,
              orderId: 'uncertain-1',
              state: 'open',
              orderResult: { id: 'uncertain-1', state: 'open', size: 5, unfilled_size: 5 },
            };
          }
          return {
            ok: false,
            errorCode: 'IOC_REJECT',
            errorMessage: 'Simulated Wing Reject',
          };
        },
        getOrderStatus: async ({ orderId }) => {
          statusChecked = true;
          assert.equal(orderId, 'uncertain-1');
          return {
            ok: true,
            orderId: 'uncertain-1',
            state: 'closed',
            orderResult: {
              id: 'uncertain-1',
              state: 'closed',
              size: 5,
              unfilled_size: 0,
              average_fill_price: 802,
            },
          };
        },
      });

      assert.equal(statusChecked, true);
      assert.equal(resCleanRb.ok, false);
      assert.equal(resCleanRb.code, 'ATOMIC_SPREAD_ROLLBACK');
      assert.equal(resCleanRb.rollbackExecuted, true);
      assert.equal(rbPayloads.length, 1);
      assert.equal(rbPayloads[0].reduce_only, true);
      assert.equal(isOptionsLockActive(loadEngineState(tmpDir).optionsStrategyLock), false);

      // Case B: Rollback unwind fails -> lock MUST stay HELD in RECOVERY_REQUIRED
      const resFailedRb = await executeMultiLegOptionsAtomic({
        dataDir: tmpDir,
        strategyName: 'Bear Call Spread',
        legs,
        apiKey: 'k',
        apiSecret: 's',
        environment: 'TESTNET',
        skipExchangeLockCheck: true,
        dispatchOrder: async ({ orderPayload }) => {
          if (orderPayload.reduce_only) {
            return { ok: false, errorMessage: 'Exchange timeout during unwind' };
          }
          if (orderPayload.product_id === 1001) {
            return {
              ok: true,
              orderId: 'ord-leg-1',
              state: 'closed',
              orderResult: { id: 'ord-leg-1', state: 'closed', size: 5, unfilled_size: 0, average_fill_price: 805 },
            };
          }
          return { ok: false, errorMessage: 'Wing reject' };
        },
      });

      assert.equal(resFailedRb.ok, false);
      assert.equal(resFailedRb.code, 'RECOVERY_REQUIRED');
      const heldState = loadEngineState(tmpDir).optionsStrategyLock;
      assert.equal(heldState.status, 'LOCKED');
      assert.equal(heldState.lifecycleState, 'RECOVERY_REQUIRED');
      assert.equal(isOptionsLockActive(heldState), true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('2. Expiry 12-hour rollover (0-DTE vs 2-DTE) & strict contract verification without silent substitution', () => {
    // 23:00 UTC -> 13h before next day's 12:00 UTC? Wait: 23:00 UTC is AFTER today's 12:00 UTC (-11h), so <12h triggers 2-DTE.
    // 2026-12-17 00:00:00 UTC (05:30 IST) -> exactly 12.0h before 12:00 UTC (17:30 IST) -> 0-DTE
    const exact12hMs = Date.UTC(2026, 11, 17, 0, 0, 0);
    const res12h = resolveOptionsLabTargetExpiry(exact12hMs);
    assert.equal(res12h.dteLabel, '0-DTE');
    assert.equal(res12h.isZeroDte, true);
    assert.equal(res12h.rolledTo2Dte, false);
    assert.equal(res12h.targetDdMmYy, '171226');

    // 2026-12-17 00:01:00 UTC -> 11.98h remaining (<12h) -> auto-roll to 2-DTE (191226)
    const under12hMs = Date.UTC(2026, 11, 17, 0, 1, 0);
    const resUnder12h = resolveOptionsLabTargetExpiry(under12hMs);
    assert.equal(resUnder12h.dteLabel, '2-DTE');
    assert.equal(resUnder12h.rolledTo2Dte, true);
    assert.equal(resUnder12h.targetDdMmYy, '191226');
    assert.equal(resUnder12h.badgeText, 'EXPIRY: 2-DTE (<12H TO 0-DTE EXPIRY)');

    const refNow = Date.UTC(2026, 11, 17, 6, 0, 0); // <12h to today's 12:00 UTC -> expects 191226 (2-DTE)
    const validTicker: StrictChainTickerInput = {
      symbol: 'C-BTC-92000-191226',
      productId: 5001,
      strikePrice: 92000,
      optionType: 'CALL',
      expiryDdMmYy: '191226',
      contractValue: 0.001,
      bestBid: 1000,
      bestAsk: 1015,
      markPrice: 1007.5,
      openInterest: 150,
      volume24h: 80,
      quoteTimestampMs: refNow - 5_000,
    };

    const okCheck = verifyOptionsContractsStrict({
      requestedLegs: [
        { symbol: 'C-BTC-92000-191226', type: 'CALL', action: 'BUY', strike: 92000, expiryDdMmYy: '191226', contracts: 5 },
      ],
      liveChain: [validTicker],
      nowMs: refNow,
    });
    assert.equal(okCheck.valid, true);
    assert.equal(okCheck.matchedContracts.length, 1);

    // Reject missing strike (do NOT silently substitute 92000 for 92500)
    const missingStrike = verifyOptionsContractsStrict({
      requestedLegs: [
        { type: 'CALL', action: 'BUY', strike: 92500, expiryDdMmYy: '191226', contracts: 5 },
      ],
      liveChain: [validTicker],
      nowMs: refNow,
    });
    assert.equal(missingStrike.valid, false);
    assert.ok(missingStrike.rejectionReasons.some((r) => /silent strike substitution prohibited/i.test(r)));

    // Reject stale quote (>45s) & missing contractValue
    const staleAndMissingSpec = verifyOptionsContractsStrict({
      requestedLegs: [
        { symbol: 'C-BTC-92000-191226', type: 'CALL', action: 'BUY', strike: 92000, expiryDdMmYy: '191226', contracts: 5 },
      ],
      liveChain: [
        { ...validTicker, quoteTimestampMs: refNow - 60_000 },
      ],
      nowMs: refNow,
    });
    assert.equal(staleAndMissingSpec.valid, false);
    assert.ok(staleAndMissingSpec.rejectionReasons.some((r) => /Stale contract quote/i.test(r)));

    const missingMult = verifyOptionsContractsStrict({
      requestedLegs: [
        { symbol: 'C-BTC-92000-191226', type: 'CALL', action: 'BUY', strike: 92000, expiryDdMmYy: '191226', contracts: 5 },
      ],
      liveChain: [
        { ...validTicker, contractValue: 0 },
      ],
      nowMs: refNow,
    });
    assert.equal(missingMult.valid, false);
    assert.ok(missingMult.rejectionReasons.some((r) => /Missing verified contractValue/i.test(r)));
  });

  await test('3. Payoff Engine computes fee-aware +50% net target, blocks unbounded PCT_OF_MAX_PROFIT, & separates Gross/Fees/EstNet/RealizedNet', () => {
    // Bounded Bull Call Spread (100 contracts * 0.001 = 0.1 BTC): Buy 90k Call @ 1000, Sell 92k Call @ 500
    // Gross debit = -$50. Max gross payoff at 92k = ($2000 - $500) * 0.1 = +$150.
    const bullSpread = computeOptionsPayoffMetrics({
      legs: [
        { symbol: 'C-BTC-90000-191226', type: 'CALL', action: 'BUY', strike: 90000, contracts: 100, contractValue: 0.001, entryPremium: 1000, markPremium: 1300 },
        { symbol: 'C-BTC-92000-191226', type: 'CALL', action: 'SELL', strike: 92000, contracts: 100, contractValue: 0.001, entryPremium: 500, markPremium: 550 },
      ],
      currentSpot: 91000,
      targetPct: 50,
      targetBasis: 'PCT_OF_MAX_PROFIT',
    });

    assert.equal(bullSpread.isMaxProfitBounded, true);
    assert.equal(bullSpread.isMaxLossBounded, true);
    assert.equal(bullSpread.maxPossibleGrossProfitUsd, 150);
    assert.ok(bullSpread.maxPossibleNetProfitUsd !== null && bullSpread.maxPossibleNetProfitUsd < 150);
    assert.equal(bullSpread.pctOfMaxProfitApplicable, true);
    assert.equal(bullSpread.activationBlocked, false);
    const expectedTarget = +(bullSpread.maxPossibleNetProfitUsd! * 0.5).toFixed(4);
    assert.ok(Math.abs((bullSpread.configuredTargetUsd || 0) - expectedTarget) < 0.001);
    assert.equal(bullSpread.grossPnlUsd, 25); // (1300-1000)*0.1 + (500-550)*0.1 = +30 - 5 = +25
    assert.ok(bullSpread.entryFeesUsd > 0 && bullSpread.estimatedExitFeesUsd > 0);
    assert.equal(
      +bullSpread.estimatedNetPnlUsd.toFixed(4),
      +(bullSpread.grossPnlUsd - bullSpread.totalEstimatedFeesUsd).toFixed(4)
    );
    assert.equal(bullSpread.realizedNetPnlUsd, 0);
    assert.equal(bullSpread.breakevens.length, 1);
    assert.ok(bullSpread.breakevens[0] > 90500 && bullSpread.breakevens[0] < 90600);

    // Unbounded upside (Long Call) MUST mark PCT_OF_MAX_PROFIT as NOT APPLICABLE and block activation until alternative basis chosen
    const longCallBlocked = computeOptionsPayoffMetrics({
      legs: [
        { symbol: 'C-BTC-90000-191226', type: 'CALL', action: 'BUY', strike: 90000, contracts: 50, contractValue: 0.001, entryPremium: 1000, markPremium: 1000 },
      ],
      currentSpot: 90000,
      targetPct: 50,
      targetBasis: 'PCT_OF_MAX_PROFIT',
    });
    assert.equal(longCallBlocked.isMaxProfitBounded, false);
    assert.equal(longCallBlocked.maxProfitStatus, 'UNBOUNDED_UPSIDE');
    assert.equal(longCallBlocked.pctOfMaxProfitApplicable, false);
    assert.match(longCallBlocked.pctOfMaxProfitLabel, /NOT APPLICABLE/i);
    assert.equal(longCallBlocked.requiresAlternativeTargetBasis, true);
    assert.equal(longCallBlocked.activationBlocked, true);

    // Switching to FIXED_NET_USD unblocks Long Call with explicit net dollar target
    const longCallFixed = computeOptionsPayoffMetrics({
      legs: [
        { symbol: 'C-BTC-90000-191226', type: 'CALL', action: 'BUY', strike: 90000, contracts: 50, contractValue: 0.001, entryPremium: 1000, markPremium: 1400 },
      ],
      currentSpot: 90800,
      targetBasis: 'FIXED_NET_USD',
      alternativeTargetValue: 18,
    });
    assert.equal(longCallFixed.activationBlocked, false);
    assert.equal(longCallFixed.configuredTargetUsd, 18);
    assert.ok(longCallFixed.targetProgressPct > 90);

    // Ladder preserves SL: NONE & fee-aware target
    const ladder = buildOptionsProfitLadder(
      {
        id: 'p1',
        symbol: 'BTC/USDT',
        strategyName: 'Bull Call Spread',
        category: 'Directional',
        mode: 'PAPER',
        status: 'ACTIVE',
        openedAt: Date.now(),
        underlyingPrice: 91600,
        entryUnderlyingPrice: 90000,
        marketOutlook: 'Bullish',
        volatilityOutlook: 'Normal',
        confidence: 85,
        signalStrength: 'Strong',
        lotSize: 100,
        leverage: 1,
        maxProfitTargetPercent: 50,
        currentProfitPercent: 60,
        netPremiumCollectedOrPaid: -50,
        unrealisedPnlUsd: 90,
        realisedPnlUsd: 0,
        maxRiskUsd: 50,
        maxProfitUsd: 150,
        usedMarginUsd: 55,
        riskStatus: 'Normal',
        marginStatus: 'Safe',
        rollingRequired: false,
        expiryStatus: 'Healthy',
        aiVerdict: 'Hold',
        greeks: {
          netDelta: 0.25,
          netGamma: 0,
          netTheta: -5,
          netVega: 2,
          averageIv: 50,
          thetaStatus: 'Negative',
          vegaStatus: 'Healthy',
        },
        legs: [
          { id: 'l1', type: 'CALL', action: 'BUY', strike: 90000, expiry: '19-DEC-2026', dte: 2, contracts: 100, contractValue: 0.001, symbol: 'C-BTC-90000-191226', entryPremium: 1000, markPremium: 1900, premiumEntry: 1000, premiumCurrent: 1900, delta: 0.5, gamma: 0.0001, theta: -20, vega: 8, iv: 50 },
          { id: 'l2', type: 'CALL', action: 'SELL', strike: 92000, expiry: '19-DEC-2026', dte: 2, contracts: 100, contractValue: 0.001, symbol: 'C-BTC-92000-191226', entryPremium: 500, markPremium: 500, premiumEntry: 500, premiumCurrent: 500, delta: 0.25, gamma: 0.0001, theta: -15, vega: 6, iv: 50 },
        ],
      } as any,
      91600,
      85,
      true
    );
    assert.equal(ladder.stopLossLabel, 'SL: NONE (DEFINED RISK / EXPIRY)');
    assert.equal(ladder.isProfitTargetReached, true);
    assert.ok(ladder.payoffMetrics.entryFeesUsd > 0);
  });

  await test('4. Coordinated All-Leg Exit & Idempotent Recovery closes ONLY residual legs before releasing lock & recording Trade DNA', async () => {
    const tmpDir = makeTempDir();
    try {
      const safeExp = formatExpiryDdMmYy(Date.now() + 2 * 86_400_000);
      tryAcquireOptionsLockAtomic(tmpDir, {
        activeStrategyName: 'Iron Condor',
        strategyGroupId: 'grp-coord-1',
        mode: 'LIVE',
        underlying: 'BTC',
        expiry: safeExp,
        targetPct: 50,
      });

      const leg1Sym = `C-BTC-93000-${safeExp}`;
      const leg2Sym = `C-BTC-94000-${safeExp}`;
      let exchangeOpen = [
        { product_id: 2001, product_symbol: leg1Sym, size: -10, entry_price: 400, mark_price: 250, contract_value: 0.001 },
        { product_id: 2002, product_symbol: leg2Sym, size: 10, entry_price: 200, mark_price: 120, contract_value: 0.001 },
      ];

      const dispatchedAttempt1: any[] = [];
      const exit1 = await executeCoordinatedAllLegExit({
        mode: 'LIVE',
        strategyName: 'Iron Condor',
        strategyGroupId: 'grp-coord-1',
        reason: 'PROFIT_TARGET_50_PCT',
        deps: {
          dataDir: tmpDir,
          apiKey: 'k',
          apiSecret: 's',
          environment: 'TESTNET',
          fetchSignedGet: async (_k, _s, reqPath) => {
            if (reqPath.includes('/v2/orders')) return { ok: true, json: { result: [] } };
            return { ok: true, json: { result: exchangeOpen } };
          },
          dispatchOrder: async ({ orderPayload }) => {
            dispatchedAttempt1.push(orderPayload);
            if (orderPayload.product_symbol === leg1Sym) {
              // Leg 1 succeeds -> removed from open positions
              exchangeOpen = exchangeOpen.filter((r) => r.product_symbol !== leg1Sym);
              return { ok: true, orderId: 'exit-1', state: 'closed', orderResult: { id: 'exit-1', unfilled_size: 0 } };
            }
            // Leg 2 fails on attempt 1
            return { ok: false, errorMessage: 'Simulated partial exit failure' };
          },
        },
      });

      assert.equal(exit1.ok, false);
      assert.equal(exit1.lifecycleState, 'RECOVERY_REQUIRED');
      assert.equal(exit1.lockStatus, 'LOCKED');
      assert.equal(exit1.residualLegsCount, 1);
      assert.equal(loadEngineState(tmpDir).optionsStrategyLock.lifecycleState, 'RECOVERY_REQUIRED');

      // Retry recovery exit: MUST dispatch ONLY for residual leg2Sym (NOT leg1Sym)
      const dispatchedAttempt2: any[] = [];
      const exit2 = await executeCoordinatedAllLegExit({
        mode: 'LIVE',
        strategyName: 'Iron Condor',
        strategyGroupId: 'grp-coord-1',
        reason: 'RECOVERY_RETRY',
        deps: {
          dataDir: tmpDir,
          apiKey: 'k',
          apiSecret: 's',
          environment: 'TESTNET',
          fetchSignedGet: async (_k, _s, reqPath) => {
            if (reqPath.includes('/v2/orders')) return { ok: true, json: { result: [] } };
            return { ok: true, json: { result: exchangeOpen } };
          },
          dispatchOrder: async ({ orderPayload }) => {
            dispatchedAttempt2.push(orderPayload);
            exchangeOpen = exchangeOpen.filter((r) => r.product_symbol !== orderPayload.product_symbol);
            return { ok: true, orderId: 'exit-2', state: 'closed', orderResult: { id: 'exit-2', unfilled_size: 0 } };
          },
        },
      });

      assert.equal(exit2.ok, true);
      assert.equal(exit2.lifecycleState, 'CLOSED');
      assert.equal(exit2.lockStatus, 'RELEASED');
      assert.equal(dispatchedAttempt2.length, 1);
      assert.equal(dispatchedAttempt2[0].product_symbol, leg2Sym);
      assert.equal(dispatchedAttempt2[0].reduce_only, true);
      assert.equal(isOptionsLockActive(loadEngineState(tmpDir).optionsStrategyLock), false);

      // Verify Trade DNA logged automatically on recovery completion
      const history = loadOptionsTradeDnaHistory(tmpDir, 20);
      assert.equal(history.length, 1);
      assert.equal(history[0].recoveryTriggered, true);
      assert.equal(history[0].lifecycleState, 'CLOSED');

      // Also verify PAPER lock acquisition + clean exit
      const paperAcq = acquirePaperOptionsLock({
        dataDir: tmpDir,
        strategyName: 'Bull Call Spread',
        strategyGroupId: 'paper-grp-1',
        underlying: 'BTC',
        expiry: safeExp,
        legs: [{ symbol: leg1Sym, isShort: false, contracts: 10, entryPrice: 400, contractValue: 0.001 }],
      });
      assert.equal(paperAcq.acquired, true);
      const paperExit = await executeCoordinatedAllLegExit({
        mode: 'PAPER',
        strategyName: 'Bull Call Spread',
        strategyGroupId: 'paper-grp-1',
        reason: 'PAPER_TARGET_HIT',
        fallbackLegs: [{ symbol: leg1Sym, isShort: false, contracts: 10, entryPrice: 400, exitRefPrice: 650, contractValue: 0.001 }],
        deps: {
          dataDir: tmpDir,
          apiKey: '',
          apiSecret: '',
          environment: 'TESTNET',
          fetchSignedGet: async () => ({ ok: true, json: { result: [] } }),
          dispatchOrder: async () => ({ ok: true }),
        },
      });
      assert.equal(paperExit.ok, true);
      assert.equal(paperExit.lockStatus, 'RELEASED');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('5. Greeks Engine (no fabrication when IV/spot missing), Scenario Matrix, & Vol/Liquidity INSUFFICIENT_HISTORY', () => {
    // Valid Black-Scholes analytical Greeks
    const bs = computeBlackScholesGreeks({
      type: 'CALL',
      spot: 90000,
      strike: 90000,
      timeToExpiryYears: 2 / 365,
      ivDecimal: 0.55,
    });
    assert.ok(bs && bs.isValid);
    assert.ok(bs!.delta > 0.48 && bs!.delta < 0.6);
    assert.ok(bs!.thetaPerDay < 0);
    assert.ok(bs!.vegaPer1Pct > 0);

    // Strategy Greeks scales by signed contractValue and marks MISSING without fabricating zeros when IV missing
    const nowMs = Date.now();
    const missingReport = computeStrategyGreeksReport(
      [
        {
          id: 'leg-missing-iv',
          symbol: 'C-BTC-90000-191226',
          type: 'CALL',
          action: 'BUY',
          strike: 90000,
          contracts: 100,
          contractValue: 0.001,
          entryPremium: 1200,
          expiryTimestampUtc: nowMs + 2 * 86_400_000,
          iv: null,
        },
      ],
      90000,
      nowMs
    );
    assert.equal(missingReport.hasMissingGreeks, true);
    assert.equal(missingReport.dataConfidence, 'INCOMPLETE');
    assert.equal(missingReport.netDelta, null);
    assert.equal(missingReport.netTheta, null);
    assert.equal(missingReport.legs[0].greeksSource, 'MISSING');
    assert.ok(missingReport.legs[0].missingFields.includes('impliedVolatility'));

    // With IV present, model estimates are labeled ESTIMATED_MODEL and scaled properly
    const estimatedReport = computeStrategyGreeksReport(
      [
        {
          id: 'leg-est-iv',
          symbol: 'C-BTC-90000-191226',
          type: 'CALL',
          action: 'BUY',
          strike: 90000,
          contracts: 100,
          contractValue: 0.001,
          entryPremium: 1200,
          expiryTimestampUtc: nowMs + 2 * 86_400_000,
          iv: 55,
          greeksSource: 'ESTIMATED_MODEL',
        },
      ],
      90000,
      nowMs
    );
    assert.equal(estimatedReport.hasEstimatedGreeks, true);
    assert.equal(estimatedReport.dataConfidence, 'MODEL_ESTIMATED');
    assert.ok(estimatedReport.netDelta !== null && estimatedReport.netDelta > 0.045 && estimatedReport.netDelta < 0.065);

    // Scenario matrix labels every cell SIMULATED
    const matrix = computeSpotIvScenarioMatrix({
      legs: [
        {
          symbol: 'C-BTC-90000-191226',
          type: 'CALL',
          action: 'BUY',
          strike: 90000,
          contracts: 100,
          contractValue: 0.001,
          entryPremium: 1200,
          expiryTimestampUtc: nowMs + 2 * 86_400_000,
          iv: 55,
        },
      ],
      currentSpot: 90000,
      nowMs,
      spotShocksPct: [-5, 0, 5],
      ivShocksPct: [-10, 0, 10],
    });
    assert.equal(matrix.cells.length, 9);
    assert.ok(matrix.cells.every((c) => c.valuationSource === 'SIMULATED'));
    assert.match(matrix.disclaimer, /SIMULATOR/i);

    // Vol & Liquidity marks INSUFFICIENT_HISTORY when <20 IV history samples
    const liqLowHist = evaluateOptionsVolAndLiquidity({
      contracts: [
        {
          symbol: 'C-BTC-90000-191226',
          type: 'CALL',
          strike: 90000,
          bestBid: 1190,
          bestAsk: 1210,
          markPrice: 1200,
          bidSize: 50,
          askSize: 50,
          openInterest: 200,
          volume24h: 120,
          iv: 55,
          quoteTimestampMs: nowMs - 2000,
          requestedContracts: 10,
        },
      ],
      historicalVolPct: 48,
      ivHistorySamplesPct: [45, 50, 52],
      nowMs,
    });
    assert.equal(liqLowHist.passed, true);
    assert.equal(liqLowHist.ivRankStatus, 'INSUFFICIENT_HISTORY');
    assert.equal(liqLowHist.ivRankPct, null);
  });

  await test('6. Deterministic Emergency Risk Monitor (AI-independent) & Isolated Options Trade DNA Analytics', () => {
    // Emergency Risk triggers deterministically on drawdown / margin exhaustion without AI
    const losingPayoff = computeOptionsPayoffMetrics({
      legs: [
        { symbol: 'C-BTC-90000-191226', type: 'CALL', action: 'SELL', strike: 90000, contracts: 100, contractValue: 0.001, entryPremium: 800, markPremium: 1600 },
      ],
      currentSpot: 91200,
      targetBasis: 'FIXED_NET_USD',
      alternativeTargetValue: 30,
      marginRequiredUsd: 100,
      availableMarginUsd: 110,
    });
    const emergency = evaluateStrategyEmergencyRisk({
      payoffMetrics: losingPayoff,
      policy: {
        enabled: true,
        maxStrategyLossUsd: 60,
        maxDrawdownPctOfMargin: 55,
        marginExhaustionCeilingPct: 85,
        unhedgedShortAlert: true,
        autoTriggerCoordinatedExit: true,
      },
      accountTotalMarginUsedUsd: 95,
      accountTotalWalletEquityUsd: 100,
      legs: [{ symbol: 'C-BTC-90000-191226', type: 'CALL', action: 'SELL', contracts: 100 }],
    });
    assert.equal(emergency.triggered, true);
    assert.equal(emergency.severity, 'EMERGENCY');
    assert.equal(emergency.shouldExitAllLegs, true);
    assert.ok(emergency.unhedgedShortSymbols.includes('C-BTC-90000-191226'));
    assert.ok(emergency.reasons.length >= 3);

    // Isolated Options Trade DNA journal + analytics
    const tmpDir = makeTempDir();
    try {
      const baseTime = Date.now() - 3_600_000;
      const makeRecord = (id: string, net: number, fees: number): OptionsTradeDnaRecord => ({
        dnaId: id,
        strategyGroupId: `grp-${id}`,
        strategyName: 'Iron Condor',
        mode: 'PAPER',
        underlying: 'BTC',
        expiry: '191226',
        expiryMode: '2-DTE',
        openedAt: baseTime,
        closedAt: baseTime + 1_800_000,
        lifecycleState: 'CLOSED',
        entrySpot: 90000,
        exitSpot: 90100,
        legs: [],
        maxPossibleNetProfitUsd: 40,
        targetBasis: 'PCT_OF_MAX_PROFIT',
        configuredTargetPct: 50,
        configuredTargetUsd: 20,
        triggerReason: net > 0 ? 'PROFIT_TARGET_50_PCT' : 'EMERGENCY_EXIT',
        partialFillsCount: 0,
        recoveryTriggered: false,
        grossRealizedPnlUsd: net + fees,
        totalFeesAndGstUsd: fees,
        realizedNetPnlUsd: net,
        roiPctOfMargin: 15,
        volatilityRegime: 'ELEVATED_SELLERS',
        configSnapshot: {},
      });

      recordOptionsTradeDna(tmpDir, makeRecord('d1', 22.5, 1.5));
      recordOptionsTradeDna(tmpDir, makeRecord('d2', -10.0, 1.2));
      recordOptionsTradeDna(tmpDir, makeRecord('d3', 19.5, 1.3));

      const history = loadOptionsTradeDnaHistory(tmpDir, 50);
      assert.equal(history.length, 3);
      const analytics = computeOptionsPerformanceAnalytics(history);
      assert.equal(analytics.totalTrades, 3);
      assert.equal(analytics.winningTrades, 2);
      assert.equal(analytics.losingTrades, 1);
      assert.equal(analytics.realizedNetPnlUsd, 32);
      assert.equal(analytics.totalFeesPaidUsd, 4);
      assert.equal(analytics.winRatePct, 66.7);
      assert.equal(analytics.profitFactor, 4.2);
      assert.ok(analytics.byStrategy['Iron Condor']);
      assert.ok(analytics.byExpiryMode['2-DTE']);

      const estFee = estimateOptionsLegFeeUsd({
        premium: 1000,
        contracts: 100,
        contractValue: 0.001,
        isMaker: false,
      });
      assert.ok(estFee > 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await test('7. Per-symbol / per-underlying & Paper/Live isolated Options locks allow independent concurrent option baskets', () => {
    const tmpDir = makeTempDir();
    try {
      const liveBtc = tryAcquireOptionsLockAtomic(tmpDir, {
        activeStrategyName: 'Bull Call Spread',
        strategyGroupId: 'grp-live-btc',
        mode: 'LIVE',
        underlying: 'BTC',
        expiry: '201226',
        legs: [{ legId: 'l1', symbol: 'C-BTC-92000-201226', side: 'buy', orderedQty: 5, filledQty: 5, status: 'FILLED' }],
      });
      assert.equal(liveBtc.acquired, true);

      // Duplicate LIVE BTC option contract / underlying MUST be blocked with exact conflict message
      const dupLiveBtc = tryAcquireOptionsLockAtomic(tmpDir, {
        activeStrategyName: 'Iron Condor',
        strategyGroupId: 'grp-live-btc-2',
        mode: 'LIVE',
        underlying: 'BTC',
        expiry: '201226',
        legs: [{ legId: 'l2', symbol: 'C-BTC-92000-201226', side: 'sell', orderedQty: 5, filledQty: 5, status: 'FILLED' }],
      });
      assert.equal(dupLiveBtc.acquired, false);
      assert.equal(dupLiveBtc.reason, 'Per-symbol lock: active BTC option already open in LIVE mode');

      // LIVE ETH option MUST succeed while LIVE BTC option is open
      const liveEth = tryAcquireOptionsLockAtomic(tmpDir, {
        activeStrategyName: 'Bear Put Spread',
        strategyGroupId: 'grp-live-eth',
        mode: 'LIVE',
        underlying: 'ETH',
        expiry: '201226',
        legs: [{ legId: 'l3', symbol: 'P-ETH-3200-201226', side: 'buy', orderedQty: 5, filledQty: 5, status: 'FILLED' }],
      });
      assert.equal(liveEth.acquired, true);

      // PAPER BTC option MUST succeed while LIVE BTC option is open (strict _paper vs _live isolation)
      const paperBtc = tryAcquireOptionsLockAtomic(tmpDir, {
        activeStrategyName: 'Iron Condor',
        strategyGroupId: 'grp-paper-btc',
        mode: 'PAPER',
        underlying: 'BTC',
        expiry: '201226',
        legs: [{ legId: 'l4', symbol: 'C-BTC-92000-201226', side: 'sell', orderedQty: 5, filledQty: 5, status: 'FILLED' }],
      });
      assert.equal(paperBtc.acquired, true);

      // Releasing LIVE BTC must preserve LIVE ETH and PAPER BTC locks
      releaseOptionsLockAtomic(tmpDir, 'CLOSED', Date.now(), { mode: 'LIVE', underlying: 'BTC', strategyGroupId: 'grp-live-btc' });
      const stAfter = loadEngineState(tmpDir);
      assert.equal(isOptionsLockActive(stAfter.optionsLocksByKey?.['LIVE:BTC'], 'LIVE', 'BTC'), false);
      assert.equal(isOptionsLockActive(stAfter.optionsLocksByKey?.['LIVE:ETH'], 'LIVE', 'ETH'), true);
      assert.equal(isOptionsLockActive(stAfter.optionsLocksByKey?.['PAPER:BTC'], 'PAPER', 'BTC'), true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  console.log(`\nALL OPTIONS LAB ADVANCED TESTS PASSED (${passed}/${passed})\n`);
}

main().catch((err) => {
  console.error('\nTEST SUITE FAILED:', err);
  process.exit(1);
});

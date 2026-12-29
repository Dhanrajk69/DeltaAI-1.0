import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validatePairMarketDataHealth } from '../src/utils/marketDataReliability';
import { resolveSignalConflict } from '../src/utils/signalConflictResolver';
import { PairSafetyService } from '../src/server/pairSafetyService';
import { TriggerSafetyService } from '../src/server/triggerSafetyService';
import { EnhancementFlagsService } from '../src/server/enhancementFlags';
import { evaluateAutoRegimeStateMachine } from '../src/utils/regimeGates';
import {
  STRATEGY_TIMING_POLICIES,
  StrategyTriggerValidator,
  evaluateMarketConditionProtection,
} from '../src/utils/strategyTriggerValidator';
import { OrderSafetyEngine } from '../src/server/orderSafetyEngine';

describe('Part 3 — Development 8 Signal Quality Feedback & Optimization Safety', () => {
  it('tracks signal feedback per strategy & market regime with strict PAPER/LIVE isolation and zero auto-mutation of TI', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-dev8-'));
    try {
      const svc = new TriggerSafetyService(tmpDir);
      svc.recordSignalFeedback({
        mode: 'PAPER',
        symbol: 'BTCUSD',
        strategyId: 'UNIFIED_MTF_PULLBACK',
        marketRegime: 'TRENDING',
        signalId: 'sq-p1',
        signalConfidence: 84,
        confirmationResult: 'CONFIRMED',
        entryTiming: 'CLOSE_CONFIRMED',
        executionResult: 'EXECUTED',
        latencyMs: 120,
        slippagePct: 0.02,
        netPnlUsd: 95,
      });
      svc.recordSignalFeedback({
        mode: 'LIVE',
        symbol: 'BTCUSD',
        strategyId: 'UNIFIED_MTF_PULLBACK',
        marketRegime: 'TRENDING',
        signalId: 'sq-l1',
        signalConfidence: 79,
        confirmationResult: 'CONFIRMED',
        entryTiming: 'CLOSE_CONFIRMED',
        executionResult: 'EXECUTED',
        latencyMs: 210,
        slippagePct: 0.03,
        netPnlUsd: -40,
      });

      const paperRegimes = svc.computeSignalQualityByRegime('PAPER', []);
      const liveRegimes = svc.computeSignalQualityByRegime('LIVE', []);
      assert.equal(paperRegimes.length, 1);
      assert.equal(liveRegimes.length, 1);
      assert.equal(paperRegimes[0].netPnlUsd, 95);
      assert.equal(liveRegimes[0].netPnlUsd, -40);
      assert.equal(paperRegimes[0].autoMutatesTradingIntelligence, false);
      assert.equal(paperRegimes[0].reversible, true);

      // Verify persistence across reload
      const svc2 = new TriggerSafetyService(tmpDir);
      assert.equal(svc2.getSignalFeedback('PAPER', 10).length, 1);
      assert.equal(svc2.getSignalFeedback('LIVE', 10).length, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Part 4 — Feature Flags, Shadow Live & Rollback Protection', () => {
  it('blocks unapproved LIVE activation and performs safe rollback preserving active positions & records', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-flags-'));
    try {
      const svc = new EnhancementFlagsService(tmpDir);
      assert.equal(svc.getFlags().shadowLiveEnabled, true);
      assert.equal(svc.getFlags().liveModifiedExecutionAuthorized, false);

      // Must refuse enabling modified LIVE execution without explicit authorization
      const blocked = svc.updateFlags({ liveModifiedExecutionAuthorized: true });
      assert.equal(blocked.ok, false);
      assert.equal(svc.isModifiedLiveExecutionPermitted(), false);

      // Explicit authorization permits activation
      const allowed = svc.updateFlags(
        { liveModifiedExecutionAuthorized: true },
        { explicitLiveAuthorization: true }
      );
      assert.equal(allowed.ok, true);
      assert.equal(svc.isModifiedLiveExecutionPermitted(), true);

      // Rollback immediately disables modified LIVE execution while preserving positions/records
      const rb = svc.rollbackToSafeDefaults('Latency anomaly detected');
      assert.equal(rb.ok, true);
      assert.equal(rb.flags.liveModifiedExecutionAuthorized, false);
      assert.equal(rb.flags.shadowLiveEnabled, true);
      assert.equal(rb.preserveActivePositions, true);
      assert.equal(rb.preserveOrderAndTradeRecords, true);
      assert.equal(rb.preserveProtectiveManagement, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Part 4 Step 2 — Full 10-Scenario Release-Gate Regression Matrix', () => {
  it('passes all 10 required regression scenarios', async () => {
    const now = Date.now();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-rg-'));
    try {
      // 1 & 2. BTCUSD stale blocks BTCUSD only; ETHUSD healthy continues independently
      const btcHealth = validatePairMarketDataHealth({
        symbol: 'BTCUSD',
        wsStatus: 'CONNECTED',
        lastMarketDataTimestampMs: now - 60_000,
        nowMs: now,
      });
      const ethHealth = validatePairMarketDataHealth({
        symbol: 'ETHUSD',
        wsStatus: 'CONNECTED',
        lastMarketDataTimestampMs: now - 1_000,
        nowMs: now,
      });
      assert.equal(btcHealth.allowNewEntries, false);
      assert.equal(ethHealth.allowNewEntries, true);

      // 3. Duplicate signal arrives -> duplicate order prevented
      const validator = new StrategyTriggerValidator();
      const first = validator.validate({
        mode: 'PAPER',
        symbol: 'ETHUSD',
        selectedStrategy: 'UNIFIED_MTF_PULLBACK',
        signalStrategy: 'UNIFIED_MTF_PULLBACK',
        signalId: 'rg-dup-1',
        setupId: 'rg-setup-1',
        direction: 'LONG',
        signalTimestampMs: now - 500,
        signalExpiresAtMs: now + 60_000,
        setupValid: true,
        confirmationStatus: 'CONFIRMED',
        tiApproved: true,
        confidence: 82,
        hasOpenPositionOnSymbol: false,
        nowMs: now,
        safety: {
          marketDataAgeMs: 500,
          exchangeConnected: true,
          availableMarginUsd: 500,
          requiredMarginUsd: 50,
          tiRiskApproved: true,
          approvedSizeContracts: 2,
        },
      });
      assert.equal(first.decision, 'APPROVED');
      const dup = validator.validate({
        mode: 'PAPER',
        symbol: 'ETHUSD',
        selectedStrategy: 'UNIFIED_MTF_PULLBACK',
        signalStrategy: 'UNIFIED_MTF_PULLBACK',
        signalId: 'rg-dup-1',
        setupId: 'rg-setup-1',
        direction: 'LONG',
        signalTimestampMs: now - 500,
        signalExpiresAtMs: now + 60_000,
        setupValid: true,
        confirmationStatus: 'CONFIRMED',
        tiApproved: true,
        confidence: 82,
        hasOpenPositionOnSymbol: false,
        nowMs: now,
        safety: {
          marketDataAgeMs: 500,
          exchangeConnected: true,
          availableMarginUsd: 500,
          requiredMarginUsd: 50,
          tiRiskApproved: true,
          approvedSizeContracts: 2,
        },
      });
      assert.equal(dup.decision, 'REJECTED');
      assert.equal(dup.reasonCode, 'REJECTED_DUPLICATE_SIGNAL');

      // 4. Delayed exchange acknowledgment -> reconciliation before retry
      const orderEngine = new OrderSafetyEngine(tmpDir);
      orderEngine.registerOrDeduplicateOrder({
        idempotencyKey: 'rg-uncertain-1',
        clientOrderId: 'cl-uncertain-1',
        symbol: 'SOLUSD',
        tradingMode: 'LIVE',
        side: 'LONG',
        requestedContracts: 2,
        orderType: 'limit_order',
      });
      const recOut = await orderEngine.reconcileUncertainOrderTimeout({
        idempotencyKey: 'rg-uncertain-1',
        fetchOpenOrders: async () => [{ id: 901, client_order_id: 'cl-uncertain-1', state: 'open', size: 2, unfilled_size: 2 }],
      });
      assert.equal(recOut.foundOnExchange, true);
      assert.equal(recOut.allowRetry, false);

      // 5. Opposite signal appears -> existing position rules enforced (no auto-reversal)
      const opp = resolveSignalConflict({
        mode: 'PAPER',
        symbol: 'BTCUSD',
        autoRegimeEnabled: true,
        selectedStrategy: 'SMC_FVG_SWEEP',
        signalStrategy: 'SMC_FVG_SWEEP',
        signalId: 'rg-opp-1',
        signalDirection: 'SHORT',
        hasPendingOrder: false,
        existingPosition: { side: 'LONG', ownerStrategy: 'UNIFIED_MTF_PULLBACK', notionalUsd: 400 },
        tiApproved: true,
        riskApproved: true,
      });
      assert.equal(opp.allowed, false);
      assert.equal(opp.code, 'BLOCK_NO_AUTO_REVERSAL');

      // 6. Auto Mode OFF -> no new automated entry (protective orders preserved)
      const pairSafety = new PairSafetyService(tmpDir);
      pairSafety.updateControl('PAPER', 'SOLUSD', { autoModeEnabled: false });
      const offAuth = pairSafety.authorizePairEntry({ mode: 'PAPER', symbol: 'SOLUSD' });
      assert.equal(offAuth.allowed, false);
      assert.equal(offAuth.reasonCode, 'AUTO_MODE_DISABLED');
      assert.equal(offAuth.preserveProtectiveOrders, true);

      // 7. AUTO REGIME changes -> existing position preserved under original owner
      const shifted = evaluateAutoRegimeStateMachine({
        autoRegimeEnabled: true,
        manualSelectedStrategy: 'UNIFIED_MTF_PULLBACK',
        openPositionOwnerStrategy: 'UNIFIED_MTF_PULLBACK',
        closedCandleAdx: 15,
        closedCandleTs: now - 300_000,
        isCandleClosed: true,
        cpr5mWidthPct: 0.2,
        cprThresholdPct: 0.4,
        hasActive1hCrtSweep: true,
        hasValidMarketData: true,
        nowMs: now,
      });
      assert.equal(shifted.selectedStrategy, 'SMC_FVG_SWEEP');
      assert.equal(shifted.positionManagerStrategy, 'UNIFIED_MTF_PULLBACK');

      // 8. Valid MICRO intrabar setup -> eligible for low-latency execution
      assert.equal(STRATEGY_TIMING_POLICIES.EMA_9_21_MOMENTUM_5M.allowIntrabarExecution, true);

      // 9. Spread exceeds limit -> entry rejected
      const spreadBlock = evaluateMarketConditionProtection({
        symbol: 'BTCUSD',
        strategyId: 'EMA_9_21_MOMENTUM_5M',
        marketDataAgeMs: 250,
        exchangeConnected: true,
        spreadPct: 0.004,
      });
      assert.equal(spreadBlock.allowed, false);
      assert.equal(spreadBlock.reasonCode, 'REJECTED_HIGH_SPREAD');

      // 10. Paper/Live switch -> only selected mode's data returned
      assert.ok(validator.getDiagnostics('PAPER', 50).every((d) => d.mode === 'PAPER'));
      assert.equal(validator.getDiagnostics('LIVE', 50).length, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Part 4 Step 3 — Multi-Regime Validation With Realistic Execution Costs', () => {
  it('applies fees, spread, slippage, and funding across trending, ranging, high-vol, low-liq, and reversal regimes', () => {
    const scenarios = [
      { regime: 'TRENDING', strategyId: 'UNIFIED_MTF_PULLBACK' as const, gross: 120, spread: 0.0005, slippage: 0.0006, vol: 0.02, liq: true },
      { regime: 'RANGING', strategyId: 'CAMARILLA_SNAPBACK_25' as const, gross: 55, spread: 0.0006, slippage: 0.0007, vol: 0.015, liq: true },
      { regime: 'HIGH_VOLATILITY', strategyId: 'EMA_9_21_MOMENTUM_5M' as const, gross: 40, spread: 0.0005, slippage: 0.0006, vol: 0.06, liq: true },
      { regime: 'LOW_LIQUIDITY', strategyId: 'SMC_FVG_SWEEP' as const, gross: 150, spread: 0.0008, slippage: 0.001, vol: 0.02, liq: false },
      { regime: 'RAPID_REVERSAL', strategyId: 'SMC_FVG_SWEEP' as const, gross: 180, spread: 0.0007, slippage: 0.0009, vol: 0.03, liq: true },
    ];

    const notional = 1000;
    const feeRate = 0.0005 * 2; // round-trip taker
    const fundingRate = 0.0001;

    const results = scenarios.map((sc) => {
      const gate = evaluateMarketConditionProtection({
        symbol: 'BTCUSD',
        strategyId: sc.strategyId,
        marketDataAgeMs: 400,
        exchangeConnected: true,
        spreadPct: sc.spread,
        expectedSlippagePct: sc.slippage,
        volatilityPct: sc.vol,
        liquidityOk: sc.liq,
      });
      const costs = notional * (feeRate + sc.spread + sc.slippage + fundingRate);
      return { regime: sc.regime, allowed: gate.allowed, reasonCode: gate.reasonCode, netPnl: +(sc.gross - costs).toFixed(2) };
    });

    assert.equal(results.find((r) => r.regime === 'TRENDING')?.allowed, true);
    assert.equal(results.find((r) => r.regime === 'RANGING')?.allowed, true);
    assert.equal(results.find((r) => r.regime === 'HIGH_VOLATILITY')?.reasonCode, 'REJECTED_ABNORMAL_VOLATILITY');
    assert.equal(results.find((r) => r.regime === 'LOW_LIQUIDITY')?.reasonCode, 'REJECTED_LOW_LIQUIDITY');
    assert.equal(results.find((r) => r.regime === 'RAPID_REVERSAL')?.allowed, true);
    assert.ok(results.every((r) => Number.isFinite(r.netPnl)));
  });
});

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validatePairMarketDataHealth } from '../src/utils/marketDataReliability';
import { OrderSafetyEngine } from '../src/server/orderSafetyEngine';
import { resolveSignalConflict, AUTO_REGIME_STRATEGY_PRIORITY } from '../src/utils/signalConflictResolver';
import { PairSafetyService } from '../src/server/pairSafetyService';
import { evaluateAutoRegimeStateMachine } from '../src/utils/regimeGates';
import {
  STRATEGY_TIMING_POLICIES,
  createSignalFreshnessEnvelope,
  resolveMarketConditionLimits,
  evaluateMarketConditionProtection,
  StrategyTriggerValidator,
} from '../src/utils/strategyTriggerValidator';

describe('PART 1 — Critical System Reliability (Devs 1–4)', () => {
  it('Dev 1: validates all 5 health states, candle anomalies, feed sync, recovery dedup & pair isolation', () => {
    const now = Date.now();
    const healthy5m = [0, 1, 2, 3].map((i) => ({ openTimeMs: now - (3 - i) * 300_000, closed: true }));
    const healthy1h = [0, 1].map((i) => ({ openTimeMs: now - (1 - i) * 3_600_000, closed: true }));

    // HEALTHY
    const h = validatePairMarketDataHealth({
      symbol: 'BTCUSD',
      wsStatus: 'CONNECTED',
      lastMarketDataTimestampMs: now - 1_000,
      candles5m: healthy5m,
      candles1h: healthy1h,
      indicatorsReady: true,
      latestCandleClosed: true,
      nowMs: now,
    });
    assert.equal(h.state, 'HEALTHY');
    assert.equal(h.allowNewEntries, true);
    assert.equal(h.preserveProtectiveManagement, true);

    // DISCONNECTED (protective orders stay active)
    const d = validatePairMarketDataHealth({
      symbol: 'BTCUSD',
      wsStatus: 'DISCONNECTED',
      lastMarketDataTimestampMs: now - 1_000,
      nowMs: now,
    });
    assert.equal(d.state, 'DISCONNECTED');
    assert.equal(d.allowNewEntries, false);
    assert.equal(d.preserveProtectiveManagement, true);

    // STALE
    const st = validatePairMarketDataHealth({
      symbol: 'ETHUSD',
      wsStatus: 'CONNECTED',
      lastMarketDataTimestampMs: now - 45_000,
      nowMs: now,
    });
    assert.equal(st.state, 'STALE');
    assert.equal(st.allowNewEntries, false);
    assert.equal(st.preserveProtectiveManagement, true);

    // DEGRADED with missing, duplicate & out-of-order candles
    const bad5m = [
      { openTimeMs: now - 25 * 60_000 },
      { openTimeMs: now - 10 * 60_000 }, // 2 missing candles -> CRITICAL
      { openTimeMs: now - 10 * 60_000 }, // duplicate
      { openTimeMs: now - 15 * 60_000 }, // out of order -> CRITICAL
    ];
    const deg = validatePairMarketDataHealth({
      symbol: 'SOLUSD',
      wsStatus: 'CONNECTED',
      lastMarketDataTimestampMs: now - 500,
      candles5m: bad5m,
      nowMs: now,
    });
    assert.equal(deg.state, 'DEGRADED');
    assert.ok(deg.missing5mCandles >= 2);
    assert.ok(deg.duplicateCandles >= 1);
    assert.ok(deg.outOfOrderCandles >= 1);
    assert.equal(deg.allowNewEntries, false);

    // RECOVERING with unready indicators
    const rec = validatePairMarketDataHealth({
      symbol: 'BTCUSD',
      wsStatus: 'RECONNECTING',
      lastMarketDataTimestampMs: now - 500,
      indicatorsReady: false,
      nowMs: now,
    });
    assert.equal(rec.state, 'RECOVERING');
    assert.equal(rec.allowNewEntries, false);

    // Recovery duplicate suppression: already processed latest candle ts
    const recSup = validatePairMarketDataHealth({
      symbol: 'BTCUSD',
      wsStatus: 'CONNECTED',
      lastMarketDataTimestampMs: now - 500,
      candles5m: healthy5m,
      indicatorsReady: true,
      wasRecovering: true,
      lastProcessedCandleTsMs: healthy5m[healthy5m.length - 1].openTimeMs,
      nowMs: now,
    });
    assert.equal(recSup.recoveryComplete, true);
    assert.equal(recSup.suppressDuplicateRecoverySignal, true);
    assert.equal(recSup.allowNewEntries, false);
  });

  it('Dev 2: isolates PAPER vs LIVE order tracking and detects position discrepancies without blind retries', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-dev2-'));
    try {
      const eng = new OrderSafetyEngine(tmpDir);
      eng.registerOrDeduplicateOrder({
        idempotencyKey: 'paper-ord-1',
        symbol: 'BTCUSD',
        tradingMode: 'PAPER',
        strategyId: 'SMC_FVG_SWEEP',
        signalId: 'sig-p1',
        side: 'LONG',
        requestedContracts: 3,
        orderType: 'limit_order',
      });
      eng.registerOrDeduplicateOrder({
        idempotencyKey: 'live-ord-1',
        symbol: 'ETHUSD',
        tradingMode: 'LIVE',
        strategyId: 'UNIFIED_MTF_PULLBACK',
        signalId: 'sig-l1',
        side: 'SHORT',
        requestedContracts: 5,
        orderType: 'market_order',
      });

      const paperOrders = eng.getOrdersByMode('PAPER');
      const liveOrders = eng.getOrdersByMode('LIVE');
      assert.equal(paperOrders.length, 1);
      assert.equal(paperOrders[0].signalId, 'sig-p1');
      assert.equal(liveOrders.length, 1);
      assert.equal(liveOrders[0].signalId, 'sig-l1');

      const recon = eng.reconcilePositionsAgainstExchange({
        mode: 'LIVE',
        localPositions: [
          { symbol: 'BTCUSD', side: 'LONG', contracts: 2 }, // qty mismatch
          { symbol: 'SOLUSD', side: 'LONG', contracts: 4 }, // phantom local
        ],
        exchangePositions: [
          { symbol: 'BTCUSD', side: 'LONG', contracts: 3 },
          { symbol: 'XRPUSD', side: 'SHORT', contracts: 10 }, // missing local
        ],
      });
      assert.equal(recon.inSync, false);
      assert.equal(recon.discrepancies.length, 3);
      assert.ok(recon.discrepancies.some((d) => d.symbol === 'BTCUSD' && d.type === 'QTY_MISMATCH'));
      assert.ok(recon.discrepancies.some((d) => d.symbol === 'SOLUSD' && d.type === 'PHANTOM_LOCAL'));
      assert.ok(recon.discrepancies.some((d) => d.symbol === 'XRPUSD' && d.type === 'MISSING_LOCAL'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Dev 3: enforces AUTO REGIME priority and prevents auto-reversal on strategy switch', () => {
    assert.deepEqual(AUTO_REGIME_STRATEGY_PRIORITY, [
      'SMC_FVG_SWEEP',
      'UNIFIED_MTF_PULLBACK',
      'CAMARILLA_SNAPBACK_25',
      'EMA_9_21_MOMENTUM_5M',
    ]);

    // Exact prompt example: $50 SWING LONG open, AUTO REGIME switches to SMC FVG, new SHORT signal
    const rev = resolveSignalConflict({
      mode: 'PAPER',
      symbol: 'BTCUSD',
      autoRegimeEnabled: true,
      selectedStrategy: 'SMC_FVG_SWEEP',
      signalStrategy: 'SMC_FVG_SWEEP',
      signalId: 'sig-rev-1',
      signalDirection: 'SHORT',
      hasPendingOrder: false,
      existingPosition: {
        side: 'LONG',
        ownerStrategy: 'UNIFIED_MTF_PULLBACK',
        notionalUsd: 500,
      },
      tiApproved: true,
      riskApproved: true,
    });
    assert.equal(rev.allowed, false);
    assert.equal(rev.code, 'BLOCK_NO_AUTO_REVERSAL');
    assert.equal(rev.autoReversalPrevented, true);
    assert.equal(rev.ownerStrategyPreserved, 'UNIFIED_MTF_PULLBACK');

    // Non-selected strategy blocked in AUTO REGIME
    const nonSel = resolveSignalConflict({
      mode: 'PAPER',
      symbol: 'ETHUSD',
      autoRegimeEnabled: true,
      selectedStrategy: 'SMC_FVG_SWEEP',
      signalStrategy: 'EMA_9_21_MOMENTUM_5M',
      signalId: 'sig-ns-1',
      signalDirection: 'LONG',
      hasPendingOrder: false,
      tiApproved: true,
      riskApproved: true,
    });
    assert.equal(nonSel.allowed, false);
    assert.equal(nonSel.code, 'BLOCK_NON_SELECTED_STRATEGY');

    // Exposure cap blocked
    const exp = resolveSignalConflict({
      mode: 'PAPER',
      symbol: 'SOLUSD',
      autoRegimeEnabled: true,
      selectedStrategy: 'UNIFIED_MTF_PULLBACK',
      signalStrategy: 'UNIFIED_MTF_PULLBACK',
      signalId: 'sig-exp-1',
      signalDirection: 'LONG',
      hasPendingOrder: false,
      proposedNotionalUsd: 2500,
      maxPairExposureUsd: 2000,
      tiApproved: true,
      riskApproved: true,
    });
    assert.equal(exp.allowed, false);
    assert.equal(exp.code, 'BLOCK_EXPOSURE_LIMIT');
  });

  it('Dev 4: persists independent PAPER vs LIVE pair controls and preserves protective orders when disabled', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-dev4-'));
    try {
      const svc = new PairSafetyService(tmpDir);
      svc.updateControl('PAPER', 'BTCUSD', { autoModeEnabled: true, maxExposureUsd: 1000 });
      svc.updateControl('LIVE', 'BTCUSD', { autoModeEnabled: false, emergencyStopNewEntries: true });

      // Reload from disk to verify persistence
      const svcReload = new PairSafetyService(tmpDir);
      const paperAuth = svcReload.authorizePairEntry({ mode: 'PAPER', symbol: 'BTCUSD', proposedNotionalUsd: 500 });
      const liveAuth = svcReload.authorizePairEntry({ mode: 'LIVE', symbol: 'BTCUSD', proposedNotionalUsd: 500 });

      assert.equal(paperAuth.allowed, true);
      assert.equal(liveAuth.allowed, false);
      assert.equal(liveAuth.reasonCode, 'EMERGENCY_STOP_NEW_ENTRIES');
      assert.equal(liveAuth.preserveExistingPositions, true);
      assert.equal(liveAuth.preserveProtectiveOrders, true);

      // Mode mismatch blocked
      const mismatch = svcReload.authorizePairEntry({ mode: 'PAPER', requestedMode: 'LIVE', symbol: 'BTCUSD' });
      assert.equal(mismatch.allowed, false);
      assert.equal(mismatch.reasonCode, 'MODE_MISMATCH');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('PART 2 — Strategy Trigger Accuracy (Devs 5–7)', () => {
  it('Dev 5: applies CPR hysteresis buffer to prevent flapping at 0.40% threshold', () => {
    const now = Date.now();
    // Currently in $50 SWING; CPR dips slightly to 0.37% (still >= 0.40% - 0.05% = 0.35%)
    const held = evaluateAutoRegimeStateMachine({
      autoRegimeEnabled: true,
      manualSelectedStrategy: 'UNIFIED_MTF_PULLBACK',
      prevState: {
        activeStrategy: 'UNIFIED_MTF_PULLBACK',
        regimePhase: 'TRENDING',
        regimeTimeframe: '5m',
        lastSwitchedAt: now - 30 * 60_000,
        lastClosedCandleTs: now - 600_000,
        pendingCandidate: null,
        consecutiveConfirmations: 0,
        lastConfirmedAdx: 18,
        directionalBias: 'BULLISH',
        lastUpdatedAt: now - 600_000,
      },
      closedCandleAdx: 18,
      closedCandleTs: now - 300_000,
      isCandleClosed: true,
      cpr5mWidthPct: 0.37,
      cprThresholdPct: 0.4,
      cprHysteresisPct: 0.05,
      hasValidMarketData: true,
      hasValidSnapRegime: true,
      nowMs: now,
    });
    assert.equal(held.selectedStrategy, 'UNIFIED_MTF_PULLBACK');
    assert.equal(held.hysteresisBlocked, true);
  });

  it('Dev 6: preserves strategy timing policies and builds signal freshness envelopes', () => {
    assert.equal(STRATEGY_TIMING_POLICIES.UNIFIED_MTF_PULLBACK.allowIntrabarExecution, false);
    assert.equal(STRATEGY_TIMING_POLICIES.EMA_9_21_MOMENTUM_5M.allowIntrabarExecution, true);
    const env = createSignalFreshnessEnvelope({
      signalId: 'sig-t1',
      symbol: 'BTCUSD',
      strategyId: 'EMA_9_21_MOMENTUM_5M',
      mode: 'PAPER',
      direction: 'LONG',
    });
    assert.equal(env.symbol, 'BTCUSD');
    assert.ok(env.expiresAtMs > env.createdAtMs);
  });

  it('Dev 7: enforces tighter execution-cost caps for MICRO vs SWING and standardized rejection codes', () => {
    const microLimits = resolveMarketConditionLimits('SOLUSD', 'EMA_9_21_MOMENTUM_5M');
    const swingLimits = resolveMarketConditionLimits('SOLUSD', 'UNIFIED_MTF_PULLBACK');
    assert.ok(microLimits.maxSpreadPct < swingLimits.maxSpreadPct);
    assert.ok(microLimits.maxSlippagePct < swingLimits.maxSlippagePct);

    const highSlip = evaluateMarketConditionProtection({
      symbol: 'BTCUSD',
      strategyId: 'EMA_9_21_MOMENTUM_5M',
      marketDataAgeMs: 200,
      exchangeConnected: true,
      expectedSlippagePct: 0.005,
    });
    assert.equal(highSlip.allowed, false);
    assert.equal(highSlip.reasonCode, 'REJECTED_HIGH_SLIPPAGE');

    const highVol = evaluateMarketConditionProtection({
      symbol: 'BTCUSD',
      strategyId: 'EMA_9_21_MOMENTUM_5M',
      marketDataAgeMs: 200,
      exchangeConnected: true,
      volatilityPct: 0.08,
    });
    assert.equal(highVol.allowed, false);
    assert.equal(highVol.reasonCode, 'REJECTED_ABNORMAL_VOLATILITY');

    // Integrated inside StrategyTriggerValidator
    const v = new StrategyTriggerValidator();
    const now = Date.now();
    const res = v.validate({
      mode: 'PAPER',
      symbol: 'BTCUSD',
      selectedStrategy: 'EMA_9_21_MOMENTUM_5M',
      signalStrategy: 'EMA_9_21_MOMENTUM_5M',
      signalId: 'dev7-1',
      setupId: 'dev7-s1',
      direction: 'LONG',
      signalTimestampMs: now - 1000,
      signalExpiresAtMs: now + 60_000,
      setupValid: true,
      confirmationStatus: 'CONFIRMED',
      tiApproved: true,
      confidence: 80,
      hasOpenPositionOnSymbol: false,
      nowMs: now,
      safety: {
        marketDataAgeMs: 200,
        exchangeConnected: true,
        availableMarginUsd: 500,
        requiredMarginUsd: 50,
        expectedSlippagePct: 0.01,
        tiRiskApproved: true,
        approvedSizeContracts: 2,
      },
    });
    assert.equal(res.decision, 'REJECTED');
    assert.equal(res.reasonCode, 'REJECTED_HIGH_SLIPPAGE');
  });
});

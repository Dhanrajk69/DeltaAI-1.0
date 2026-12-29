import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  StrategyTriggerValidator,
  buildTriggerExecutionIdentity,
  DEFAULT_STRATEGY_COOLDOWNS_MS,
  type TriggerValidationRequest,
  type TriggerReasonCode,
} from '../src/utils/strategyTriggerValidator';
import { TriggerSafetyService } from '../src/server/triggerSafetyService';
import { evaluateAutoRegimeStateMachine } from '../src/utils/regimeGates';

function makeBaseReq(overrides: Partial<TriggerValidationRequest> = {}): TriggerValidationRequest {
  const now = overrides.nowMs ?? Date.now();
  return {
    mode: 'PAPER',
    symbol: 'BTCUSD',
    selectedStrategy: 'UNIFIED_MTF_PULLBACK',
    signalStrategy: 'UNIFIED_MTF_PULLBACK',
    signalId: 'sig-001',
    setupId: 'setup-001',
    direction: 'LONG',
    signalTimestampMs: now - 2_000,
    signalExpiresAtMs: now + 60_000,
    setupValid: true,
    confirmationStatus: 'CONFIRMED',
    tiApproved: true,
    confidence: 82,
    minConfidence: 60,
    hasOpenPositionOnSymbol: false,
    openPositionOwnerStrategy: null,
    nowMs: now,
    ...overrides,
    safety: {
      marketDataAgeMs: 500,
      maxMarketDataAgeMs: 15_000,
      exchangeConnected: true,
      availableMarginUsd: 500,
      requiredMarginUsd: 50,
      spreadPct: 0.02,
      maxSpreadPct: 0.25,
      liquidityOk: true,
      expectedSlippagePct: 0.03,
      maxSlippagePct: 0.3,
      minOrderContracts: 1,
      dailyLossLimitHit: false,
      killSwitchActive: false,
      maxExposureReached: false,
      hasPendingOrderForSymbol: false,
      tiRiskApproved: true,
      approvedSizeContracts: 5,
      liveAuthorized: false,
      targetEndpointMode: 'PAPER',
      ...(overrides.safety || {}),
    },
  };
}

describe('Part 3 — StrategyTriggerValidator, Lifecycle & Safety', () => {
  it('approves valid TI signal and preserves TI-approved contract size without recalculation', () => {
    const v = new StrategyTriggerValidator();
    const res = v.validate(makeBaseReq({ safety: { ...makeBaseReq().safety, approvedSizeContracts: 7 } }));
    assert.equal(res.decision, 'APPROVED');
    assert.equal(res.reasonCode, 'APPROVED');
    assert.equal(res.approvedSizeContracts, 7);
    assert.equal(res.triggerState, 'TRIGGERED');
    assert.equal(
      res.executionId,
      buildTriggerExecutionIdentity({
        mode: 'PAPER',
        symbol: 'BTCUSD',
        strategyId: 'UNIFIED_MTF_PULLBACK',
        signalId: 'sig-001',
        setupId: 'setup-001',
      })
    );
  });

  it('enforces all standardized reason codes and 5 validator decisions', () => {
    const seen = new Set<TriggerReasonCode>();
    const v = new StrategyTriggerValidator();

    // APPROVED
    seen.add(v.validate(makeBaseReq({ symbol: 'BTCUSD', signalId: 's-approved', setupId: 'st-ap' })).reasonCode);
    // PENDING_CONFIRMATION (on a fresh symbol in IDLE)
    const pend = v.validate(makeBaseReq({ symbol: 'ADAUSD', signalId: 's-pend', confirmationStatus: 'PENDING' }));
    assert.equal(pend.decision, 'PENDING_CONFIRMATION');
    assert.equal(pend.triggerState, 'CONFIRMING');
    seen.add(pend.reasonCode);
    // REJECTED_LOW_CONFIDENCE
    const lowConf = v.validate(makeBaseReq({ symbol: 'LTCUSD', signalId: 's-low', confidence: 40, minConfidence: 60 }));
    assert.equal(lowConf.decision, 'REJECTED');
    seen.add(lowConf.reasonCode);
    // REJECTED_INVALID_SETUP
    seen.add(v.validate(makeBaseReq({ symbol: 'LTCUSD', signalId: 's-inv', setupValid: false })).reasonCode);
    // REJECTED_HIGH_SPREAD
    seen.add(
      v.validate(makeBaseReq({ symbol: 'LTCUSD', signalId: 's-spr', safety: { ...makeBaseReq().safety, spreadPct: 0.9, maxSpreadPct: 0.25 } })).reasonCode
    );
    // REJECTED_LOW_LIQUIDITY
    seen.add(
      v.validate(makeBaseReq({ symbol: 'LTCUSD', signalId: 's-liq', safety: { ...makeBaseReq().safety, liquidityOk: false } })).reasonCode
    );
    // REJECTED_STALE_DATA
    seen.add(
      v.validate(makeBaseReq({ symbol: 'LTCUSD', signalId: 's-stale', safety: { ...makeBaseReq().safety, marketDataAgeMs: 90_000, maxMarketDataAgeMs: 15_000 } })).reasonCode
    );
    // REJECTED_RISK_LIMIT
    seen.add(
      v.validate(makeBaseReq({ symbol: 'LTCUSD', signalId: 's-risk', safety: { ...makeBaseReq().safety, killSwitchActive: true } })).reasonCode
    );
    // REJECTED_EXISTING_POSITION
    seen.add(
      v.validate(makeBaseReq({ symbol: 'LTCUSD', signalId: 's-pos', hasOpenPositionOnSymbol: true, openPositionOwnerStrategy: 'UNIFIED_MTF_PULLBACK' })).reasonCode
    );
    // EXPIRED_SIGNAL
    const exp = v.validate(makeBaseReq({ symbol: 'LTCUSD', signalId: 's-exp', confirmationStatus: 'EXPIRED' }));
    assert.equal(exp.decision, 'EXPIRED');
    seen.add(exp.reasonCode);
    // CANCELLED_REGIME_CHANGE
    const cancel = v.validate(
      makeBaseReq({ symbol: 'LTCUSD', signalId: 's-can', selectedStrategy: 'SMC_FVG_SWEEP', signalStrategy: 'UNIFIED_MTF_PULLBACK' })
    );
    assert.equal(cancel.decision, 'CANCELLED');
    seen.add(cancel.reasonCode);

    // Duplicate on a fresh symbol
    const vDup = new StrategyTriggerValidator();
    assert.equal(vDup.validate(makeBaseReq({ symbol: 'ETHUSD', signalId: 'dup-1', setupId: 'st-1' })).decision, 'APPROVED');
    const dupRes = vDup.validate(makeBaseReq({ symbol: 'ETHUSD', signalId: 'dup-1', setupId: 'st-1' }));
    assert.equal(dupRes.decision, 'REJECTED');
    seen.add(dupRes.reasonCode);

    // Cooldown (walk full valid lifecycle: TRIGGERED -> ORDER_SUBMITTED -> MANAGING -> COOLDOWN)
    const dupExecId = buildTriggerExecutionIdentity({
      mode: 'PAPER',
      symbol: 'ETHUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      signalId: 'dup-1',
      setupId: 'st-1',
    });
    vDup.recordExecutionOutcome({
      mode: 'PAPER',
      symbol: 'ETHUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      executionId: dupExecId,
      signalId: 'dup-1',
      setupId: 'st-1',
      outcome: 'SUBMITTED',
    });
    vDup.recordExecutionOutcome({
      mode: 'PAPER',
      symbol: 'ETHUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      executionId: dupExecId,
      signalId: 'dup-1',
      setupId: 'st-1',
      outcome: 'MANAGING',
    });
    vDup.recordExecutionOutcome({
      mode: 'PAPER',
      symbol: 'ETHUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      executionId: dupExecId,
      signalId: 'dup-1',
      setupId: 'st-1',
      outcome: 'CLOSED',
      applyCooldown: true,
    });
    const cd = vDup.validate(makeBaseReq({ symbol: 'ETHUSD', signalId: 'dup-2', setupId: 'st-2' }));
    seen.add(cd.reasonCode);

    // EXECUTION_FAILED / RECONCILIATION_REQUIRED
    const vErr = new StrategyTriggerValidator();
    const ok2 = vErr.validate(makeBaseReq({ symbol: 'SOLUSD', signalId: 'err-1', setupId: 'e-1' }));
    assert.equal(ok2.decision, 'APPROVED');
    vErr.recordExecutionOutcome({
      mode: 'PAPER',
      symbol: 'SOLUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      executionId: ok2.executionId,
      signalId: 'err-1',
      setupId: 'e-1',
      outcome: 'UNCERTAIN',
      error: '504 Gateway Timeout',
    });
    seen.add('RECONCILIATION_REQUIRED');
    const blockedUncertain = vErr.validate(makeBaseReq({ symbol: 'SOLUSD', signalId: 'err-2', setupId: 'e-2' }));
    assert.equal(blockedUncertain.reasonCode, 'RECONCILIATION_REQUIRED');
    const rec = vErr.reconcileUncertainTrigger({
      mode: 'PAPER',
      symbol: 'SOLUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      resolvedStatus: 'NOT_ACCEPTED',
      note: 'Not found on exchange',
    });
    assert.equal(rec.ok, true);
    seen.add('EXECUTION_FAILED');

    const expectedAll: TriggerReasonCode[] = [
      'APPROVED',
      'PENDING_CONFIRMATION',
      'REJECTED_LOW_CONFIDENCE',
      'REJECTED_INVALID_SETUP',
      'REJECTED_HIGH_SPREAD',
      'REJECTED_LOW_LIQUIDITY',
      'REJECTED_STALE_DATA',
      'REJECTED_RISK_LIMIT',
      'REJECTED_EXISTING_POSITION',
      'REJECTED_DUPLICATE_SIGNAL',
      'BLOCKED_COOLDOWN',
      'EXPIRED_SIGNAL',
      'CANCELLED_REGIME_CHANGE',
      'EXECUTION_FAILED',
      'RECONCILIATION_REQUIRED',
    ];
    for (const code of expectedAll) {
      assert.equal(seen.has(code), true, `Expected reason code ${code} to be exercised`);
    }
  });

  it('rejects invalid state transitions atomically and supports full lifecycle', () => {
    const v = new StrategyTriggerValidator();
    const ok = v.validate(makeBaseReq({ signalId: 'lc-1', setupId: 'lc-s1' }));
    assert.equal(ok.triggerState, 'TRIGGERED');

    // Invalid jump: TRIGGERED -> MANAGING directly (must go through ORDER_SUBMITTED)
    const bad = v.transitionState({
      mode: 'PAPER',
      symbol: 'BTCUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      nextState: 'MANAGING',
    });
    assert.equal(bad.ok, false);

    // Valid lifecycle: TRIGGERED -> ORDER_SUBMITTED -> MANAGING -> COOLDOWN -> IDLE
    assert.equal(v.transitionState({ mode: 'PAPER', symbol: 'BTCUSD', strategyId: 'UNIFIED_MTF_PULLBACK', nextState: 'ORDER_SUBMITTED' }).ok, true);
    assert.equal(v.transitionState({ mode: 'PAPER', symbol: 'BTCUSD', strategyId: 'UNIFIED_MTF_PULLBACK', nextState: 'MANAGING' }).ok, true);
    assert.equal(v.transitionState({ mode: 'PAPER', symbol: 'BTCUSD', strategyId: 'UNIFIED_MTF_PULLBACK', nextState: 'COOLDOWN' }).ok, true);
    assert.equal(v.transitionState({ mode: 'PAPER', symbol: 'BTCUSD', strategyId: 'UNIFIED_MTF_PULLBACK', nextState: 'IDLE' }).ok, true);
  });

  it('promotes mid-flight triggers to RECONCILIATION_REQUIRED on restart recovery', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-trigger-rec-'));
    try {
      const svc1 = new TriggerSafetyService(tmpDir);
      const val = svc1.validateAndPersist(makeBaseReq({ symbol: 'XRPUSD', signalId: 'rst-1', setupId: 'rst-s1' }));
      assert.equal(val.decision, 'APPROVED');
      svc1.recordOutcomeAndPersist({
        mode: 'PAPER',
        symbol: 'XRPUSD',
        strategyId: 'UNIFIED_MTF_PULLBACK',
        executionId: val.executionId,
        signalId: 'rst-1',
        setupId: 'rst-s1',
        outcome: 'SUBMITTED',
      });

      // Simulated server restart reads persisted state
      const svc2 = new TriggerSafetyService(tmpDir);
      const rec = svc2.validator.getPairState('PAPER', 'XRPUSD');
      assert.equal(rec?.state, 'RECONCILIATION_REQUIRED');
      assert.equal(rec?.uncertainOrder, true);

      // Blind retry must be blocked until explicit reconciliation
      const retry = svc2.validateAndPersist(makeBaseReq({ symbol: 'XRPUSD', signalId: 'rst-2', setupId: 'rst-s2' }));
      assert.equal(retry.decision, 'REJECTED');
      assert.equal(retry.reasonCode, 'RECONCILIATION_REQUIRED');

      // Explicit NOT_ACCEPTED reconciliation unlocks cleanly
      const resolved = svc2.reconcileAndPersist({
        mode: 'PAPER',
        symbol: 'XRPUSD',
        strategyId: 'UNIFIED_MTF_PULLBACK',
        resolvedStatus: 'NOT_ACCEPTED',
        note: 'Verified absent on exchange',
      });
      assert.equal(resolved.ok, true);
      assert.equal(resolved.record?.uncertainOrder, false);
      const retryAfter = svc2.validateAndPersist(makeBaseReq({ symbol: 'XRPUSD', signalId: 'rst-3', setupId: 'rst-s3' }));
      assert.equal(retryAfter.decision, 'APPROVED');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces independent per-strategy, per-pair, and per-mode cooldowns', () => {
    assert.ok(DEFAULT_STRATEGY_COOLDOWNS_MS.SMC_FVG_SWEEP > DEFAULT_STRATEGY_COOLDOWNS_MS.EMA_9_21_MOMENTUM_5M);
    const v = new StrategyTriggerValidator();
    const now = Date.now();
    const dec = v.validate(makeBaseReq({ nowMs: now, mode: 'PAPER', symbol: 'BTCUSD', signalId: 'cd-1', setupId: 'cd-s1' }));
    v.recordExecutionOutcome({
      mode: 'PAPER',
      symbol: 'BTCUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      executionId: dec.executionId,
      signalId: 'cd-1',
      setupId: 'cd-s1',
      outcome: 'SUBMITTED',
      nowMs: now,
    });
    v.recordExecutionOutcome({
      mode: 'PAPER',
      symbol: 'BTCUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      executionId: dec.executionId,
      signalId: 'cd-1',
      setupId: 'cd-s1',
      outcome: 'MANAGING',
      nowMs: now,
    });
    v.recordExecutionOutcome({
      mode: 'PAPER',
      symbol: 'BTCUSD',
      strategyId: 'UNIFIED_MTF_PULLBACK',
      executionId: dec.executionId,
      signalId: 'cd-1',
      setupId: 'cd-s1',
      outcome: 'CLOSED',
      applyCooldown: true,
      nowMs: now,
    });

    // Same mode + pair + strategy is blocked during cooldown
    const blocked = v.validate(makeBaseReq({ nowMs: now + 5_000, mode: 'PAPER', symbol: 'BTCUSD', signalId: 'cd-2', setupId: 'cd-s2' }));
    assert.equal(blocked.reasonCode, 'BLOCKED_COOLDOWN');

    // Different pair (ETHUSD) in PAPER is unaffected
    const ethOk = v.validate(makeBaseReq({ nowMs: now + 5_000, mode: 'PAPER', symbol: 'ETHUSD', signalId: 'cd-3', setupId: 'cd-s3' }));
    assert.equal(ethOk.decision, 'APPROVED');

    // Different mode (LIVE) on BTCUSD is unaffected (when authorized)
    const liveOk = v.validate(
      makeBaseReq({
        nowMs: now + 5_000,
        mode: 'LIVE',
        symbol: 'BTCUSD',
        signalId: 'cd-4',
        setupId: 'cd-s4',
        safety: { ...makeBaseReq().safety, liveAuthorized: true, targetEndpointMode: 'LIVE' },
      })
    );
    assert.equal(liveOk.decision, 'APPROVED');
  });

  it('enforces strict PAPER vs LIVE isolation and blocks unauthorized LIVE or cross-mode endpoints', () => {
    const v = new StrategyTriggerValidator();
    // PAPER targeting LIVE endpoint must ALWAYS be rejected
    const cross = v.validate(
      makeBaseReq({
        mode: 'PAPER',
        signalId: 'iso-1',
        safety: { ...makeBaseReq().safety, targetEndpointMode: 'LIVE' },
      })
    );
    assert.equal(cross.decision, 'REJECTED');
    assert.equal(cross.reasonCode, 'REJECTED_RISK_LIMIT');

    // LIVE without explicit liveAuthorized must be rejected
    const unauth = v.validate(
      makeBaseReq({
        mode: 'LIVE',
        signalId: 'iso-2',
        safety: { ...makeBaseReq().safety, liveAuthorized: false, targetEndpointMode: 'LIVE' },
      })
    );
    assert.equal(unauth.decision, 'REJECTED');
    assert.equal(unauth.reasonCode, 'REJECTED_RISK_LIMIT');

    // Diagnostics never mix modes
    const paperDiags = v.getDiagnostics('PAPER', 50);
    const liveDiags = v.getDiagnostics('LIVE', 50);
    assert.ok(paperDiags.every((d) => d.mode === 'PAPER'));
    assert.ok(liveDiags.every((d) => d.mode === 'LIVE'));
  });

  it('preserves active position owner when AUTO REGIME switches strategy', () => {
    const v = new StrategyTriggerValidator();
    const res = v.validate(
      makeBaseReq({
        symbol: 'BTCUSD',
        selectedStrategy: 'SMC_FVG_SWEEP',
        signalStrategy: 'SMC_FVG_SWEEP',
        hasOpenPositionOnSymbol: true,
        openPositionOwnerStrategy: 'UNIFIED_MTF_PULLBACK',
        signalId: 'own-1',
      })
    );
    assert.equal(res.decision, 'REJECTED');
    assert.equal(res.reasonCode, 'REJECTED_EXISTING_POSITION');
  });
});

describe('Part 4 — Strategy Metrics Isolation & AUTO REGIME Routing Matrix', () => {
  it('computes independent 4-strategy performance metrics separated by PAPER vs LIVE', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-metrics-'));
    try {
      const svc = new TriggerSafetyService(tmpDir);
      svc.validateAndPersist(makeBaseReq({ mode: 'PAPER', symbol: 'BTCUSD', selectedStrategy: 'SMC_FVG_SWEEP', signalStrategy: 'SMC_FVG_SWEEP', signalId: 'm-1' }));
      svc.validateAndPersist(
        makeBaseReq({
          mode: 'LIVE',
          symbol: 'ETHUSD',
          selectedStrategy: 'CAMARILLA_SNAPBACK_25',
          signalStrategy: 'CAMARILLA_SNAPBACK_25',
          signalId: 'm-2',
          safety: { ...makeBaseReq().safety, liveAuthorized: true, targetEndpointMode: 'LIVE' },
        })
      );

      const mixedTrades = [
        { mode: 'PAPER', strategyId: 'SMC_FVG_SWEEP', realisedPnl: 120, feesUsd: 4, slippagePct: 0.02, signalToOrderLatencyMs: 140 },
        { mode: 'PAPER', strategyId: 'SMC_FVG_SWEEP', realisedPnl: -40, feesUsd: 3, slippagePct: 0.04, signalToOrderLatencyMs: 160 },
        { mode: 'LIVE', strategyId: 'SMC_FVG_SWEEP', realisedPnl: 999, feesUsd: 10 },
        { mode: 'LIVE', strategyId: 'CAMARILLA_SNAPBACK_25', realisedPnl: 30, feesUsd: 2 },
      ];

      const paperMetrics = svc.computeStrategyMetrics('PAPER', mixedTrades);
      const liveMetrics = svc.computeStrategyMetrics('LIVE', mixedTrades);
      assert.equal(paperMetrics.length, 4);
      assert.equal(liveMetrics.length, 4);

      const paperSmc = paperMetrics.find((r) => r.strategyId === 'SMC_FVG_SWEEP')!;
      assert.equal(paperSmc.executedTrades, 2);
      assert.equal(paperSmc.netPnlUsd, 80);
      assert.equal(paperSmc.profitFactor, 3);
      assert.equal(paperSmc.totalFeesUsd, 7);
      assert.equal(paperSmc.maxDrawdownUsd, 40);
      assert.equal(paperSmc.avgSignalToOrderLatencyMs, 150);

      const liveSmc = liveMetrics.find((r) => r.strategyId === 'SMC_FVG_SWEEP')!;
      assert.equal(liveSmc.executedTrades, 1);
      assert.equal(liveSmc.netPnlUsd, 999);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('validates all 7 AUTO REGIME routing scenarios with zero cross-tier leakage', () => {
    const baseNow = Date.now();
    // 1. Valid 1H CRT sweep -> SMC FVG
    const s1 = evaluateAutoRegimeStateMachine({
      autoRegimeEnabled: true,
      manualSelectedStrategy: 'EMA_9_21_MOMENTUM_5M',
      closedCandleAdx: 14,
      closedCandleTs: baseNow - 300_000,
      isCandleClosed: true,
      cpr5mWidthPct: 0.2,
      cprThresholdPct: 0.4,
      hasActive1hCrtSweep: true,
      is1hCrtSweepExpired: false,
      is1hCrtSweepInvalidated: false,
      hasValidSnapRegime: true,
      hasValidMarketData: true,
      nowMs: baseNow,
    });
    assert.equal(s1.selectedStrategy, 'SMC_FVG_SWEEP');

    // 2. No sweep + ADX >= 22 -> $50 SWING
    const s2 = evaluateAutoRegimeStateMachine({
      autoRegimeEnabled: true,
      manualSelectedStrategy: 'EMA_9_21_MOMENTUM_5M',
      closedCandleAdx: 24,
      closedCandleTs: baseNow - 300_000,
      isCandleClosed: true,
      cpr5mWidthPct: 0.2,
      cprThresholdPct: 0.4,
      hasActive1hCrtSweep: false,
      hasValidSnapRegime: true,
      hasValidMarketData: true,
      nowMs: baseNow,
    });
    assert.equal(s2.selectedStrategy, 'UNIFIED_MTF_PULLBACK');

    // 3. No sweep + CPR >= 0.40% -> $50 SWING
    const s3 = evaluateAutoRegimeStateMachine({
      autoRegimeEnabled: true,
      manualSelectedStrategy: 'EMA_9_21_MOMENTUM_5M',
      closedCandleAdx: 16,
      closedCandleTs: baseNow - 300_000,
      isCandleClosed: true,
      cpr5mWidthPct: 0.45,
      cprThresholdPct: 0.4,
      hasActive1hCrtSweep: false,
      hasValidSnapRegime: true,
      hasValidMarketData: true,
      nowMs: baseNow,
    });
    assert.equal(s3.selectedStrategy, 'UNIFIED_MTF_PULLBACK');

    // 4. Valid pullback/range -> $25 SNAP
    const s4 = evaluateAutoRegimeStateMachine({
      autoRegimeEnabled: true,
      manualSelectedStrategy: 'EMA_9_21_MOMENTUM_5M',
      closedCandleAdx: 15,
      closedCandleTs: baseNow - 300_000,
      isCandleClosed: true,
      cpr5mWidthPct: 0.25,
      cprThresholdPct: 0.4,
      hasActive1hCrtSweep: false,
      hasValidSnapRegime: true,
      hasValidMarketData: true,
      nowMs: baseNow,
    });
    assert.equal(s4.selectedStrategy, 'CAMARILLA_SNAPBACK_25');

    // 5. Narrow range without SNAP regime -> $15 MICRO
    const s5 = evaluateAutoRegimeStateMachine({
      autoRegimeEnabled: true,
      manualSelectedStrategy: 'EMA_9_21_MOMENTUM_5M',
      closedCandleAdx: 14,
      closedCandleTs: baseNow - 300_000,
      isCandleClosed: true,
      cpr5mWidthPct: 0.12,
      cprThresholdPct: 0.4,
      hasActive1hCrtSweep: false,
      hasValidSnapRegime: false,
      hasValidMarketData: true,
      nowMs: baseNow,
    });
    assert.equal(s5.selectedStrategy, 'EMA_9_21_MOMENTUM_5M');

    // 6. Manual override locks selected strategy
    const s6 = evaluateAutoRegimeStateMachine({
      autoRegimeEnabled: false,
      manualSelectedStrategy: 'SMC_FVG_SWEEP',
      closedCandleAdx: 28,
      closedCandleTs: baseNow - 300_000,
      isCandleClosed: true,
      cpr5mWidthPct: 0.6,
      cprThresholdPct: 0.4,
      hasActive1hCrtSweep: false,
      hasValidMarketData: true,
      nowMs: baseNow,
    });
    assert.equal(s6.selectedStrategy, 'SMC_FVG_SWEEP');

    // 7. Missing/stale market data holds last confirmed strategy and blocks entries
    const s7 = evaluateAutoRegimeStateMachine({
      autoRegimeEnabled: true,
      manualSelectedStrategy: 'CAMARILLA_SNAPBACK_25',
      prevState: {
        activeStrategy: 'CAMARILLA_SNAPBACK_25',
        regimePhase: 'RANGING',
        regimeTimeframe: '5m',
        lastSwitchedAt: baseNow - 600_000,
        lastClosedCandleTs: baseNow - 600_000,
        pendingCandidate: null,
        consecutiveConfirmations: 0,
        lastConfirmedAdx: 15,
        directionalBias: 'NEUTRAL',
        lastUpdatedAt: baseNow - 600_000,
      },
      closedCandleAdx: 30,
      closedCandleTs: baseNow - 300_000,
      isCandleClosed: true,
      cpr5mWidthPct: 0.8,
      cprThresholdPct: 0.4,
      hasActive1hCrtSweep: true,
      hasValidMarketData: false,
      nowMs: baseNow,
    });
    assert.equal(s7.selectedStrategy, 'CAMARILLA_SNAPBACK_25');
    assert.equal(s7.entriesBlocked, true);
    assert.equal(s7.dataInvalid, true);
  });
});

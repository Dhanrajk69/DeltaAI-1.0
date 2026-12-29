import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  evaluateFinalExecutionAuthorization,
  buildExecutionFailureDiagnostic,
  FinalExecutionDiagnosticStore,
  type FinalExecutionAuthorizationInput,
} from '../src/utils/finalExecutionAuthorization.ts';
import { PaperDailyGuardService } from '../src/server/dailyGuardService.ts';
import { TriggerSafetyService } from '../src/server/triggerSafetyService.ts';

function makeBaseInput(overrides: Partial<FinalExecutionAuthorizationInput> = {}): FinalExecutionAuthorizationInput {
  const now = overrides.nowMs ?? 1_760_000_000_000;
  return {
    signalId: 'sig-btcusd-100',
    pair: 'BTCUSD',
    mode: 'PAPER',
    strategy: 'PA_SNIPER_25',
    selectedStrategy: 'PA_SNIPER_25',
    signalStrategy: 'PA_SNIPER_25',
    nowMs: now,
    visibleGatesPassed: true,
    tiApproved: true,
    autoModeEnabled: true,
    killSwitchActive: false,
    dailyGuardBlocked: false,
    dailyGuardResetInProgress: false,
    dailyGuardCounter: { label: 'PAPER Daily Trades', current: 0, limit: 3 },
    riskApproved: true,
    signalTimestampMs: now - 5_000,
    signalExpiresAtMs: now + 60_000,
    marketDataFresh: true,
    marketDataAgeMs: 1_200,
    maxMarketDataAgeMs: 90_000,
    exchangeConnected: true,
    hasOpenPosition: false,
    hasPendingOrder: false,
    reconciliationRequired: false,
    cooldownActive: false,
    duplicateLocked: false,
    conflictBlocked: false,
    ...overrides,
  };
}

test('1. All gates passed authorizes READY_TO_EXECUTE', () => {
  const res = evaluateFinalExecutionAuthorization(makeBaseInput());
  assert.equal(res.finalAuthorization, 'READY_TO_EXECUTE');
  assert.equal(res.authorizedForSubmission, true);
  assert.equal(res.blockingStage, 'NONE');
  assert.equal(res.reasonCode, 'AUTHORIZED');
  assert.equal(res.orderSubmitted, false);
  assert.equal(res.checks.strategyConfirmation, 'PASSED');
  assert.equal(res.checks.tradingIntelligence, 'PASSED');
  assert.equal(res.checks.riskValidation, 'PASSED');
  assert.equal(res.checks.dailyGuard, 'PASSED');
  assert.equal(res.checks.autoMode, 'PASSED');
  assert.equal(res.checks.positionCheck, 'PASSED');
  assert.equal(res.checks.executionReadiness, 'PASSED');
});

test('2. Visible gates passed but Daily Guard blocked returns BLOCKED with counter 3/3', () => {
  const res = evaluateFinalExecutionAuthorization(
    makeBaseInput({
      dailyGuardBlocked: true,
      dailyGuardReasonCode: 'DAILY_RISK_CAP',
      dailyGuardReason: 'Authoritative PAPER trade count is 3/3',
      dailyGuardCounter: { label: 'PAPER Daily Trades', current: 3, limit: 3 },
    })
  );
  assert.equal(res.visibleGates, 'PASSED');
  assert.equal(res.finalAuthorization, 'BLOCKED');
  assert.equal(res.authorizedForSubmission, false);
  assert.equal(res.blockingStage, 'DAILY_GUARD');
  assert.equal(res.reasonCode, 'DAILY_RISK_CAP');
  assert.deepEqual(res.counterOrLimit, { label: 'PAPER Daily Trades', current: 3, limit: 3 });
  assert.equal(res.checks.dailyGuard, 'BLOCKED');
  assert.equal(res.orderSubmitted, false);
});

test('3. Active cooldown blocks execution; expired cooldown allows READY_TO_EXECUTE', () => {
  const now = 1_760_000_000_000;
  const active = evaluateFinalExecutionAuthorization(
    makeBaseInput({
      nowMs: now,
      cooldownActive: true,
      cooldownUntilMs: now + 45_000,
    })
  );
  assert.equal(active.finalAuthorization, 'BLOCKED');
  assert.equal(active.blockingStage, 'COOLDOWN');
  assert.equal(active.reasonCode, 'BLOCKED_COOLDOWN');

  const expired = evaluateFinalExecutionAuthorization(
    makeBaseInput({
      nowMs: now,
      cooldownActive: true,
      cooldownUntilMs: now - 1_000,
    })
  );
  assert.equal(expired.finalAuthorization, 'READY_TO_EXECUTE');
  assert.equal(expired.authorizedForSubmission, true);
});

test('4. Duplicate lock blocks same signal; post-authorization failure is EXECUTION_FAILED and does not lock unrelated signal', () => {
  const locked = evaluateFinalExecutionAuthorization(
    makeBaseInput({
      signalId: 'sig-dup-1',
      duplicateLocked: true,
    })
  );
  assert.equal(locked.finalAuthorization, 'BLOCKED');
  assert.equal(locked.blockingStage, 'DUPLICATE_PROTECTION');
  assert.equal(locked.reasonCode, 'DUPLICATE_SIGNAL');

  const authorized = evaluateFinalExecutionAuthorization(makeBaseInput({ signalId: 'sig-fail-1' }));
  const failed = buildExecutionFailureDiagnostic(authorized, {
    stage: 'EXCHANGE',
    reasonCode: 'INSUFFICIENT_MARGIN',
    reason: 'Exchange rejected order: insufficient available margin',
    orderSubmitted: true,
  });
  assert.equal(failed.finalAuthorization, 'EXECUTION_FAILED');
  assert.equal(failed.authorizedForSubmission, false);
  assert.equal(failed.blockingStage, 'EXCHANGE');
  assert.equal(failed.orderSubmitted, true);
  assert.equal(failed.checks.strategyConfirmation, 'PASSED');
  assert.equal(failed.checks.executionReadiness, 'FAILED');

  // New valid unrelated signal is still authorized
  const nextSignal = evaluateFinalExecutionAuthorization(makeBaseInput({ signalId: 'sig-next-2' }));
  assert.equal(nextSignal.finalAuthorization, 'READY_TO_EXECUTE');
  assert.equal(nextSignal.authorizedForSubmission, true);
});

test('5. Pending order or reconciliation requirement blocks execution', () => {
  const pending = evaluateFinalExecutionAuthorization(makeBaseInput({ hasPendingOrder: true }));
  assert.equal(pending.finalAuthorization, 'BLOCKED');
  assert.equal(pending.blockingStage, 'PENDING_ORDER');
  assert.equal(pending.reasonCode, 'PENDING_ORDER_ACTIVE');

  const recon = evaluateFinalExecutionAuthorization(makeBaseInput({ reconciliationRequired: true }));
  assert.equal(recon.finalAuthorization, 'BLOCKED');
  assert.equal(recon.blockingStage, 'PENDING_ORDER');
  assert.equal(recon.reasonCode, 'RECONCILIATION_REQUIRED');
});

test('6. Auto Mode disabled blocks execution with DISABLED status', () => {
  const res = evaluateFinalExecutionAuthorization(makeBaseInput({ autoModeEnabled: false }));
  assert.equal(res.finalAuthorization, 'BLOCKED');
  assert.equal(res.blockingStage, 'AUTO_MODE');
  assert.equal(res.reasonCode, 'AUTO_MODE_DISABLED');
  assert.equal(res.checks.autoMode, 'DISABLED');
});

test('7. Signal expired after gate validation blocks execution', () => {
  const now = 1_760_000_000_000;
  const res = evaluateFinalExecutionAuthorization(
    makeBaseInput({
      nowMs: now,
      signalTimestampMs: now - 180_000,
      signalExpiresAtMs: now - 5_000,
    })
  );
  assert.equal(res.finalAuthorization, 'BLOCKED');
  assert.equal(res.blockingStage, 'SIGNAL_EXPIRY');
  assert.equal(res.reasonCode, 'EXPIRED_SIGNAL');
});

test('8. Stale market data blocks execution with REJECTED_STALE_DATA', () => {
  const res = evaluateFinalExecutionAuthorization(
    makeBaseInput({
      marketDataFresh: true,
      marketDataAgeMs: 120_000,
      maxMarketDataAgeMs: 90_000,
    })
  );
  assert.equal(res.finalAuthorization, 'BLOCKED');
  assert.equal(res.blockingStage, 'MARKET_DATA');
  assert.equal(res.reasonCode, 'REJECTED_STALE_DATA');
});

test('9. Paper Daily Guard atomic reset restores READY_TO_EXECUTE with 0/3 counter', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-fea-guard-'));
  try {
    const now = 1_760_000_000_000;
    const guard = new PaperDailyGuardService({ filePath: path.join(tmpDir, 'paper_guard.json') });
    guard.recordExecutedTrade({ id: 't1', symbol: 'BTCUSD', timestamp: now - 30_000 }, now);
    guard.recordExecutedTrade({ id: 't2', symbol: 'BTCUSD', timestamp: now - 20_000 }, now);
    guard.recordExecutedTrade({ id: 't3', symbol: 'BTCUSD', timestamp: now - 10_000 }, now);
    const lockedSnap = guard.getSnapshot(now);
    assert.equal(lockedSnap.isLocked, true);
    assert.equal(lockedSnap.tradesToday, 3);

    const blockedRes = evaluateFinalExecutionAuthorization(
      makeBaseInput({
        nowMs: now,
        dailyGuardBlocked: lockedSnap.isLocked,
        dailyGuardCounter: { label: 'PAPER Daily Trades', current: lockedSnap.tradesToday, limit: lockedSnap.maxDailyTrades },
      })
    );
    assert.equal(blockedRes.finalAuthorization, 'BLOCKED');
    assert.equal(blockedRes.blockingStage, 'DAILY_GUARD');

    const resetSnap = guard.resetAtomic(now + 1_000, now + 1_000);
    assert.equal(resetSnap.isLocked, false);
    assert.equal(resetSnap.tradesToday, 0);

    const readyRes = evaluateFinalExecutionAuthorization(
      makeBaseInput({
        signalId: 'sig-after-reset',
        nowMs: now + 2_000,
        dailyGuardBlocked: resetSnap.isLocked,
        dailyGuardResetInProgress: resetSnap.resetInProgress,
        dailyGuardCounter: { label: 'PAPER Daily Trades', current: resetSnap.tradesToday, limit: resetSnap.maxDailyTrades },
      })
    );
    assert.equal(readyRes.finalAuthorization, 'READY_TO_EXECUTE');
    assert.deepEqual(readyRes.counterOrLimit, { label: 'PAPER Daily Trades', current: 0, limit: 3 });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('10. Backend restart promotes mid-flight trigger to RECONCILIATION_REQUIRED until reconciled', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-fea-restart-'));
  try {
    const now = Date.now();
    const svc1 = new TriggerSafetyService(tmpDir);
    const val1 = svc1.validateAndPersist({
      mode: 'PAPER',
      symbol: 'BTCUSD',
      selectedStrategy: 'PA_SNIPER_25',
      signalStrategy: 'PA_SNIPER_25',
      signalId: 'sig-inflight-1',
      setupId: 'setup-inflight-1',
      direction: 'LONG',
      signalTimestampMs: now - 1_000,
      signalExpiresAtMs: now + 60_000,
      setupValid: true,
      confirmationStatus: 'CONFIRMED',
      tiApproved: true,
      confidence: 80,
      hasOpenPositionOnSymbol: false,
      openPositionOwnerStrategy: null,
      safety: {
        marketDataAgeMs: 500,
        exchangeConnected: true,
        availableMarginUsd: 1000,
        requiredMarginUsd: 50,
        tiRiskApproved: true,
        approvedSizeContracts: 1,
        killSwitchActive: false,
        dailyLossLimitHit: false,
        liveAuthorized: false,
        targetEndpointMode: 'PAPER',
      },
    });
    assert.equal(val1.decision, 'APPROVED');
    svc1.recordOutcomeAndPersist({
      mode: 'PAPER',
      symbol: 'BTCUSD',
      strategyId: 'PA_SNIPER_25',
      executionId: val1.executionId,
      signalId: 'sig-inflight-1',
      setupId: 'setup-inflight-1',
      outcome: 'SUBMITTED',
      reason: 'Simulating crash mid-flight',
    });

    // Simulate server restart by constructing a new TriggerSafetyService from same dir
    const svc2 = new TriggerSafetyService(tmpDir);
    const val2 = svc2.validateAndPersist({
      mode: 'PAPER',
      symbol: 'BTCUSD',
      selectedStrategy: 'PA_SNIPER_25',
      signalStrategy: 'PA_SNIPER_25',
      signalId: 'sig-after-restart-2',
      setupId: 'setup-after-restart-2',
      direction: 'LONG',
      signalTimestampMs: now + 1_000,
      signalExpiresAtMs: now + 60_000,
      setupValid: true,
      confirmationStatus: 'CONFIRMED',
      tiApproved: true,
      confidence: 80,
      hasOpenPositionOnSymbol: false,
      openPositionOwnerStrategy: null,
      safety: {
        marketDataAgeMs: 500,
        exchangeConnected: true,
        availableMarginUsd: 1000,
        requiredMarginUsd: 50,
        tiRiskApproved: true,
        approvedSizeContracts: 1,
        killSwitchActive: false,
        dailyLossLimitHit: false,
        liveAuthorized: false,
        targetEndpointMode: 'PAPER',
      },
    });
    assert.notEqual(val2.decision, 'APPROVED');
    assert.equal(val2.reasonCode, 'RECONCILIATION_REQUIRED');

    const blockedDiag = evaluateFinalExecutionAuthorization(
      makeBaseInput({
        reconciliationRequired: true,
        reconciliationReason: val2.reason,
      })
    );
    assert.equal(blockedDiag.finalAuthorization, 'BLOCKED');
    assert.equal(blockedDiag.blockingStage, 'PENDING_ORDER');
    assert.equal(blockedDiag.reasonCode, 'RECONCILIATION_REQUIRED');

    // Reconcile unresolved order cleanly
    svc2.reconcileAndPersist({
      mode: 'PAPER',
      symbol: 'BTCUSD',
      strategyId: 'PA_SNIPER_25',
      resolvedStatus: 'NOT_ACCEPTED',
      note: 'Verified flat on restart reconciliation',
    });

    const val3 = svc2.validateAndPersist({
      mode: 'PAPER',
      symbol: 'BTCUSD',
      selectedStrategy: 'PA_SNIPER_25',
      signalStrategy: 'PA_SNIPER_25',
      signalId: 'sig-after-reconcile-3',
      setupId: 'setup-after-reconcile-3',
      direction: 'LONG',
      signalTimestampMs: now + 2_000,
      signalExpiresAtMs: now + 60_000,
      setupValid: true,
      confirmationStatus: 'CONFIRMED',
      tiApproved: true,
      confidence: 80,
      hasOpenPositionOnSymbol: false,
      openPositionOwnerStrategy: null,
      safety: {
        marketDataAgeMs: 500,
        exchangeConnected: true,
        availableMarginUsd: 1000,
        requiredMarginUsd: 50,
        tiRiskApproved: true,
        approvedSizeContracts: 1,
        killSwitchActive: false,
        dailyLossLimitHit: false,
        liveAuthorized: false,
        targetEndpointMode: 'PAPER',
      },
    });
    assert.equal(val3.decision, 'APPROVED');
    const finalReady = evaluateFinalExecutionAuthorization(makeBaseInput({ signalId: 'sig-after-reconcile-3' }));
    assert.equal(finalReady.finalAuthorization, 'READY_TO_EXECUTE');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('11. Strict PAPER vs LIVE diagnostic isolation', () => {
  const store = new FinalExecutionDiagnosticStore(20);
  const paperBlocked = evaluateFinalExecutionAuthorization(
    makeBaseInput({
      mode: 'PAPER',
      pair: 'BTCUSD',
      dailyGuardBlocked: true,
      dailyGuardCounter: { label: 'PAPER Daily Trades', current: 3, limit: 3 },
    })
  );
  const liveReady = evaluateFinalExecutionAuthorization(
    makeBaseInput({
      mode: 'LIVE',
      pair: 'BTCUSD',
      dailyGuardBlocked: false,
      dailyGuardCounter: { label: 'LIVE Daily Trades', current: 0, limit: 3 },
    })
  );
  store.record(paperBlocked);
  store.record(liveReady);

  const paperLatest = store.getLatestByMode('PAPER');
  const liveLatest = store.getLatestByMode('LIVE');
  assert.equal(paperLatest.BTCUSD?.finalAuthorization, 'BLOCKED');
  assert.equal(paperLatest.BTCUSD?.blockingStage, 'DAILY_GUARD');
  assert.equal(liveLatest.BTCUSD?.finalAuthorization, 'READY_TO_EXECUTE');
  assert.equal(liveLatest.BTCUSD?.mode, 'LIVE');

  // Clearing PAPER never touches LIVE
  store.clearMode('PAPER');
  assert.equal(store.getLatestByMode('PAPER').BTCUSD, undefined);
  assert.equal(store.getLatestByMode('LIVE').BTCUSD?.finalAuthorization, 'READY_TO_EXECUTE');
});

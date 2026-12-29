import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evaluateFinalExecutionAuthorization,
  buildExecutionFailureDiagnostic,
  type FinalExecutionAuthorizationInput,
} from '../src/utils/finalExecutionAuthorization.ts';
import {
  formatFinalExecutionTooltip,
  formatFinalExecutionVerdictLabel,
  getPairContextualActionSpec,
  mergePairExecutionAuthorization,
  type ModeDailyGuardSummary,
} from '../src/utils/pairExecutionDiagnostics.ts';

function makeGuard(overrides: Partial<ModeDailyGuardSummary> = {}): ModeDailyGuardSummary {
  return {
    mode: 'PAPER',
    utcDate: '2026-12-27',
    tradesToday: 0,
    maxDailyTrades: 3,
    remainingTrades: 3,
    consecutiveLosses: 0,
    maxConsecutiveLosses: 2,
    isDailyCapReached: false,
    isLossStreakLocked: false,
    isDrawdownLocked: false,
    isKillSwitchActive: false,
    isLocked: false,
    resetInProgress: false,
    lockType: 'NONE',
    lockReason: null,
    resetsInLabel: '5h 00m (00:00 UTC)',
    dailyDrawdownPct: null,
    maxDailyDrawdownPct: null,
    ...overrides,
  };
}

function makeAuthInput(overrides: Partial<FinalExecutionAuthorizationInput> = {}): FinalExecutionAuthorizationInput {
  const now = overrides.nowMs ?? 1_760_000_000_000;
  return {
    signalId: 'sig-btcusd-1',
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
    marketDataAgeMs: 1_000,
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

test('1. Pair matrix never shows READY when authoritative mode Daily Guard is locked', () => {
  const readyAuth = evaluateFinalExecutionAuthorization(makeAuthInput());
  assert.equal(readyAuth.finalAuthorization, 'READY_TO_EXECUTE');

  const merged = mergePairExecutionAuthorization({
    symbol: 'BTCUSD',
    mode: 'PAPER',
    armed: true,
    diagnosticState: 'READY',
    primaryBlocker: 'NONE',
    reason: 'Ready',
    riskValidationStatus: 'CLEAR',
    executionReadiness: 'READY',
    uncertainOrder: false,
    cooldownRemainingSec: 0,
    dataHealth: 'HEALTHY',
    dailyGuard: makeGuard({
      mode: 'PAPER',
      tradesToday: 3,
      maxDailyTrades: 3,
      remainingTrades: 0,
      isDailyCapReached: true,
      isLocked: true,
      lockType: 'DAILY_TRADE_CAP',
      lockReason: 'Authoritative PAPER trade count is 3/3',
    }),
    finalAuth: readyAuth,
  });

  assert.equal(merged.finalAuthorization, 'BLOCKED');
  assert.equal(merged.blockingStage, 'DAILY_GUARD');
  assert.equal(merged.finalReasonCode, 'DAILY_RISK_CAP');
  assert.equal(merged.executionReadiness, 'BLOCKED');
  assert.equal(merged.dailyGuardLocked, true);
  assert.deepEqual(merged.counterOrLimit, {
    label: 'PAPER Daily Trades',
    current: 3,
    limit: 3,
  });
});

test('2. Resetting PAPER Daily Guard clears stale pre-reset DAILY_GUARD block without affecting LIVE', () => {
  const staleBlockedAuth = evaluateFinalExecutionAuthorization(
    makeAuthInput({
      mode: 'PAPER',
      dailyGuardBlocked: true,
      dailyGuardReasonCode: 'DAILY_RISK_CAP',
      dailyGuardReason: 'Authoritative PAPER trade count is 3/3',
      dailyGuardCounter: { label: 'PAPER Daily Trades', current: 3, limit: 3 },
    })
  );

  // PAPER after reset (0/3 unlocked)
  const paperPostReset = mergePairExecutionAuthorization({
    symbol: 'ETHUSD',
    mode: 'PAPER',
    armed: true,
    diagnosticState: 'WAITING',
    primaryBlocker: 'AWAITING_EVALUATION',
    reason: 'Armed — awaiting next closed-candle evaluation.',
    riskValidationStatus: 'CLEAR',
    executionReadiness: 'WAITING',
    uncertainOrder: false,
    cooldownRemainingSec: 0,
    dataHealth: 'HEALTHY',
    dailyGuard: makeGuard({ mode: 'PAPER', tradesToday: 0, isLocked: false }),
    finalAuth: staleBlockedAuth,
  });

  assert.equal(paperPostReset.finalAuthorization, 'WAITING');
  assert.equal(paperPostReset.dailyGuardLocked, false);

  // Meanwhile LIVE remains strictly isolated with its own counters
  const liveMerged = mergePairExecutionAuthorization({
    symbol: 'ETHUSD',
    mode: 'LIVE',
    armed: true,
    diagnosticState: 'READY',
    primaryBlocker: 'NONE',
    reason: 'LIVE checks passed',
    riskValidationStatus: 'CLEAR',
    executionReadiness: 'READY',
    uncertainOrder: false,
    cooldownRemainingSec: 0,
    dataHealth: 'HEALTHY',
    dailyGuard: makeGuard({ mode: 'LIVE', tradesToday: 1, maxDailyTrades: 3, remainingTrades: 2 }),
    finalAuth: evaluateFinalExecutionAuthorization(
      makeAuthInput({
        mode: 'LIVE',
        pair: 'ETHUSD',
        dailyGuardCounter: { label: 'LIVE Daily Trades', current: 1, limit: 3 },
      })
    ),
  });

  assert.equal(liveMerged.finalAuthorization, 'READY_TO_EXECUTE');
  assert.equal(liveMerged.executionReadiness, 'READY');
  assert.equal(liveMerged.counterOrLimit?.label, 'LIVE Daily Trades');
});

test('3. EXECUTION_FAILED propagates cleanly with Reconcile action eligibility', () => {
  const baseAuth = evaluateFinalExecutionAuthorization(makeAuthInput({ mode: 'LIVE', pair: 'SOLUSD' }));
  const failedAuth = buildExecutionFailureDiagnostic(baseAuth, {
    stage: 'EXCHANGE',
    reasonCode: 'EXCHANGE_TIMEOUT',
    reason: 'Delta Exchange order endpoint timed out',
    orderSubmitted: true,
  });

  const merged = mergePairExecutionAuthorization({
    symbol: 'SOLUSD',
    mode: 'LIVE',
    armed: true,
    diagnosticState: 'READY',
    primaryBlocker: 'NONE',
    reason: 'Ready',
    riskValidationStatus: 'CLEAR',
    executionReadiness: 'READY',
    uncertainOrder: false,
    cooldownRemainingSec: 0,
    dataHealth: 'HEALTHY',
    dailyGuard: makeGuard({ mode: 'LIVE' }),
    finalAuth: failedAuth,
  });

  assert.equal(merged.finalAuthorization, 'EXECUTION_FAILED');
  assert.equal(merged.blockingStage, 'EXCHANGE');
  assert.equal(merged.finalReasonCode, 'EXCHANGE_TIMEOUT');
  assert.equal(merged.orderSubmitted, true);

  const action = getPairContextualActionSpec({
    mode: 'LIVE',
    blockingStage: merged.blockingStage,
    finalAuthorization: merged.finalAuthorization,
    finalReasonCode: merged.finalReasonCode,
    primaryBlocker: merged.primaryBlocker,
    riskValidationStatus: merged.riskValidationStatus,
  });
  assert.equal(action.canReconcile, true);
  assert.equal(action.preferredAction, 'RECONCILE');
});

test('4. Contextual action spec surfaces View Guard for Daily Guard/Cooldown and Reconcile for Reconciliation', () => {
  const guardAction = getPairContextualActionSpec({
    mode: 'PAPER',
    blockingStage: 'DAILY_GUARD',
    finalAuthorization: 'BLOCKED',
    finalReasonCode: 'DAILY_RISK_CAP',
    dailyGuardLocked: true,
  });
  assert.equal(guardAction.canViewGuard, true);
  assert.equal(guardAction.canReconcile, false);
  assert.equal(guardAction.preferredAction, 'VIEW_GUARD');
  assert.equal(guardAction.guardLabel, 'PAPER Guard');

  const cooldownAction = getPairContextualActionSpec({
    mode: 'LIVE',
    blockingStage: 'COOLDOWN',
    finalAuthorization: 'BLOCKED',
    finalReasonCode: 'BLOCKED_COOLDOWN',
    cooldownActive: true,
  });
  assert.equal(cooldownAction.canViewGuard, true);
  assert.equal(cooldownAction.preferredAction, 'VIEW_GUARD');
  assert.equal(cooldownAction.guardLabel, 'LIVE Guard');

  const reconcileAction = getPairContextualActionSpec({
    mode: 'LIVE',
    blockingStage: 'PENDING_ORDER',
    finalAuthorization: 'BLOCKED',
    finalReasonCode: 'RECONCILIATION_REQUIRED',
    uncertainOrder: true,
  });
  assert.equal(reconcileAction.canReconcile, true);
  assert.equal(reconcileAction.preferredAction, 'RECONCILE');
});

test('5. Verdict label and tooltip formatter include stage, code, counter, and timestamp', () => {
  assert.equal(formatFinalExecutionVerdictLabel('READY_TO_EXECUTE'), 'READY TO EXECUTE');
  assert.equal(formatFinalExecutionVerdictLabel('EXECUTION_FAILED'), 'EXECUTION FAILED');

  const tip = formatFinalExecutionTooltip({
    symbol: 'BTCUSD',
    mode: 'LIVE',
    finalAuthorization: 'BLOCKED',
    blockingStage: 'DAILY_GUARD',
    finalReasonCode: 'DAILY_RISK_CAP',
    finalReason: 'LIVE trade cap reached (3/3)',
    counterOrLimit: { label: 'LIVE Daily Trades', current: 3, limit: 3 },
    dailyGuardSummary: 'LIVE Trades 3/3 · SL Streak 0/2 · LOCKED (DAILY_TRADE_CAP)',
    finalAuthTimestamp: 1_760_000_000_000,
  });

  assert.match(tip, /BTCUSD \(LIVE\) — BLOCKED/);
  assert.match(tip, /Blocking Stage: DAILY_GUARD \(DAILY_RISK_CAP\)/);
  assert.match(tip, /Counter \/ Limit: LIVE Daily Trades 3\/3/);
  assert.match(tip, /Detail: LIVE trade cap reached \(3\/3\)/);
  assert.match(tip, /UTC/);
});

/**
 * Final Execution Authorization & Structured Diagnostics
 * -------------------------------------------------------
 * Single authoritative decision gate between visible strategy gates and
 * order submission. Strictly mode-isolated (PAPER vs LIVE).
 *
 * Guarantees:
 * - Never authorizes execution when ANY mandatory check fails, signal expired,
 *   market data is stale, Auto Mode is disabled, or an unresolved lock exists.
 * - Never silently skips a blocked trade: always emits a structured diagnostic
 *   with exact blockingStage, reasonCode, reason, counterOrLimit, and orderSubmitted.
 * - Classifies post-authorization dispatch errors as EXECUTION_FAILED rather
 *   than strategy-gate failures.
 */

export type ExecutionMode = 'PAPER' | 'LIVE';

export type FinalExecutionCheckStatus =
  | 'PASSED'
  | 'BLOCKED'
  | 'WAITING'
  | 'DISABLED'
  | 'FAILED';

export type FinalExecutionVerdict =
  | 'READY_TO_EXECUTE'
  | 'BLOCKED'
  | 'EXECUTION_FAILED';

export type FinalExecutionBlockingStage =
  | 'NONE'
  | 'STRATEGY_CONFIRMATION'
  | 'TRADING_INTELLIGENCE'
  | 'STRATEGY_ROUTING'
  | 'DAILY_GUARD'
  | 'AUTO_MODE'
  | 'COOLDOWN'
  | 'DUPLICATE_PROTECTION'
  | 'POSITION_CHECK'
  | 'PENDING_ORDER'
  | 'RISK_ENGINE'
  | 'SIGNAL_EXPIRY'
  | 'MARKET_DATA'
  | 'ORDER_ENGINE'
  | 'EXCHANGE';

export interface FinalExecutionChecksBreakdown {
  strategyConfirmation: FinalExecutionCheckStatus;
  tradingIntelligence: FinalExecutionCheckStatus;
  riskValidation: FinalExecutionCheckStatus;
  dailyGuard: FinalExecutionCheckStatus;
  autoMode: FinalExecutionCheckStatus;
  positionCheck: FinalExecutionCheckStatus;
  executionReadiness: FinalExecutionCheckStatus;
}

export interface FinalExecutionCounterOrLimit {
  label: string;
  current: number;
  limit: number;
}

export interface FinalExecutionDiagnostic {
  signalId: string;
  pair: string;
  mode: ExecutionMode;
  strategy: string;
  timestamp: number;
  visibleGates: 'PASSED' | 'WAITING' | 'BLOCKED';
  checks: FinalExecutionChecksBreakdown;
  finalAuthorization: FinalExecutionVerdict;
  authorizedForSubmission: boolean;
  blockingStage: FinalExecutionBlockingStage;
  reasonCode: string;
  reason: string;
  counterOrLimit: FinalExecutionCounterOrLimit | null;
  orderSubmitted: boolean;
}

export interface FinalExecutionAuthorizationInput {
  signalId: string;
  pair: string;
  mode: ExecutionMode;
  strategy: string;
  selectedStrategy?: string;
  signalStrategy?: string;
  nowMs?: number;

  // 1. Visible strategy gates & Trading Intelligence
  visibleGatesPassed: boolean;
  visibleGatesStatus?: 'PASSED' | 'WAITING' | 'BLOCKED';
  visibleGatesReason?: string | null;
  tiApproved: boolean;
  tiReason?: string | null;

  // 2. Authorization & kill switch
  autoModeEnabled: boolean;
  autoModeReason?: string | null;
  killSwitchActive?: boolean;
  killSwitchReason?: string | null;

  // 3. Daily Guard (strictly mode-specific!)
  dailyGuardBlocked?: boolean;
  dailyGuardResetInProgress?: boolean;
  dailyGuardReasonCode?: string | null;
  dailyGuardReason?: string | null;
  dailyGuardCounter?: FinalExecutionCounterOrLimit | null;

  // 4. Risk Engine & Margin
  riskApproved: boolean;
  riskReasonCode?: string | null;
  riskReason?: string | null;
  riskCounter?: FinalExecutionCounterOrLimit | null;

  // 5. Signal Freshness & Expiry
  signalTimestampMs?: number;
  signalExpiresAtMs?: number;
  maxSignalAgeMs?: number;

  // 6. Market Data & Exchange Connectivity
  marketDataFresh: boolean;
  marketDataAgeMs?: number;
  maxMarketDataAgeMs?: number;
  marketDataReason?: string | null;
  exchangeConnected?: boolean;
  exchangeReason?: string | null;

  // 7. Position, Pending Order, Cooldown & Duplicate Protection
  hasOpenPosition?: boolean;
  openPositionReason?: string | null;
  hasPendingOrder?: boolean;
  pendingOrderReason?: string | null;
  reconciliationRequired?: boolean;
  reconciliationReason?: string | null;
  cooldownActive?: boolean;
  cooldownUntilMs?: number;
  cooldownReason?: string | null;
  duplicateLocked?: boolean;
  duplicateReason?: string | null;
  conflictBlocked?: boolean;
  conflictReasonCode?: string | null;
  conflictReason?: string | null;
}

function normPair(pair: string): string {
  return String(pair || 'BTCUSD').trim().toUpperCase();
}

function normMode(mode: string): ExecutionMode {
  return String(mode || '').toUpperCase() === 'LIVE' ? 'LIVE' : 'PAPER';
}

export function evaluateFinalExecutionAuthorization(
  input: FinalExecutionAuthorizationInput
): FinalExecutionDiagnostic {
  const nowMs = input.nowMs ?? Date.now();
  const mode = normMode(input.mode);
  const pair = normPair(input.pair);
  const strategy = String(input.strategy || input.selectedStrategy || 'UNKNOWN');
  const signalId = String(input.signalId || `sig-${pair}-${nowMs}`);
  const visibleGates: 'PASSED' | 'WAITING' | 'BLOCKED' = input.visibleGatesPassed
    ? 'PASSED'
    : input.visibleGatesStatus || 'WAITING';

  const cooldownStillActive = Boolean(
    input.cooldownActive &&
      (input.cooldownUntilMs === undefined || input.cooldownUntilMs <= 0 || nowMs < input.cooldownUntilMs)
  );

  const signalExpired = Boolean(
    (typeof input.signalExpiresAtMs === 'number' && input.signalExpiresAtMs > 0 && nowMs > input.signalExpiresAtMs) ||
      (typeof input.signalTimestampMs === 'number' &&
        input.signalTimestampMs > 0 &&
        typeof input.maxSignalAgeMs === 'number' &&
        input.maxSignalAgeMs > 0 &&
        nowMs - input.signalTimestampMs > input.maxSignalAgeMs)
  );

  const dataStale = Boolean(
    !input.marketDataFresh ||
      (typeof input.marketDataAgeMs === 'number' &&
        typeof input.maxMarketDataAgeMs === 'number' &&
        input.maxMarketDataAgeMs > 0 &&
        input.marketDataAgeMs > input.maxMarketDataAgeMs)
  );

  const strategyMismatch = Boolean(
    input.selectedStrategy &&
      input.signalStrategy &&
      input.selectedStrategy !== input.signalStrategy
  );

  const exchangeReady = input.exchangeConnected !== false;

  const checks: FinalExecutionChecksBreakdown = {
    strategyConfirmation: input.visibleGatesPassed && !strategyMismatch ? 'PASSED' : strategyMismatch ? 'BLOCKED' : visibleGates,
    tradingIntelligence: input.tiApproved ? 'PASSED' : 'BLOCKED',
    riskValidation: !input.killSwitchActive && input.riskApproved ? 'PASSED' : 'BLOCKED',
    dailyGuard: !input.dailyGuardBlocked && !input.dailyGuardResetInProgress ? 'PASSED' : 'BLOCKED',
    autoMode: input.autoModeEnabled ? 'PASSED' : 'DISABLED',
    positionCheck:
      !input.hasOpenPosition && !input.hasPendingOrder && !input.reconciliationRequired && !input.duplicateLocked && !input.conflictBlocked
        ? 'PASSED'
        : 'BLOCKED',
    executionReadiness: !signalExpired && !dataStale && !cooldownStillActive && exchangeReady ? 'PASSED' : 'BLOCKED',
  };

  const block = (
    blockingStage: FinalExecutionBlockingStage,
    reasonCode: string,
    reason: string,
    counterOrLimit: FinalExecutionCounterOrLimit | null = null
  ): FinalExecutionDiagnostic => ({
    signalId,
    pair,
    mode,
    strategy,
    timestamp: nowMs,
    visibleGates,
    checks,
    finalAuthorization: 'BLOCKED',
    authorizedForSubmission: false,
    blockingStage,
    reasonCode,
    reason,
    counterOrLimit,
    orderSubmitted: false,
  });

  // Deterministic fail-closed evaluation order (highest-priority safety locks first)
  if (input.killSwitchActive) {
    return block(
      'RISK_ENGINE',
      'KILL_SWITCH',
      input.killSwitchReason || `${mode} Kill Switch is active — automated execution halted.`
    );
  }

  if (input.dailyGuardResetInProgress) {
    return block(
      'DAILY_GUARD',
      'DAILY_GUARD_RESET_IN_PROGRESS',
      `${mode} Daily Guard reset transaction is in progress; retry momentarily.`,
      input.dailyGuardCounter ?? null
    );
  }

  if (input.dailyGuardBlocked) {
    return block(
      'DAILY_GUARD',
      input.dailyGuardReasonCode || 'DAILY_RISK_CAP',
      input.dailyGuardReason ||
        (input.dailyGuardCounter
          ? `Authoritative ${mode} trade count is ${input.dailyGuardCounter.current}/${input.dailyGuardCounter.limit}`
          : `Authoritative ${mode} Daily Guard is locked.`),
      input.dailyGuardCounter ?? null
    );
  }

  if (!input.autoModeEnabled) {
    return block(
      'AUTO_MODE',
      'AUTO_MODE_DISABLED',
      input.autoModeReason || `Auto-Pilot is disabled for ${mode} ${pair}.`
    );
  }

  if (strategyMismatch) {
    return block(
      'STRATEGY_ROUTING',
      'STRATEGY_MISMATCH',
      `Selected strategy (${input.selectedStrategy}) differs from approved signal strategy (${input.signalStrategy}).`
    );
  }

  if (!input.visibleGatesPassed) {
    return block(
      'STRATEGY_CONFIRMATION',
      'STRATEGY_GATES_PENDING',
      input.visibleGatesReason || `Strategy gates are not fully confirmed on ${pair}.`
    );
  }

  if (!input.tiApproved) {
    return block(
      'TRADING_INTELLIGENCE',
      'TI_NOT_APPROVED',
      input.tiReason || `Trading Intelligence has not approved ${mode} ${pair} entry.`
    );
  }

  if (input.reconciliationRequired) {
    return block(
      'PENDING_ORDER',
      'RECONCILIATION_REQUIRED',
      input.reconciliationReason || `Unresolved order on ${mode} ${pair} requires reconciliation before retry.`
    );
  }

  if (input.hasPendingOrder) {
    return block(
      'PENDING_ORDER',
      'PENDING_ORDER_ACTIVE',
      input.pendingOrderReason || `Pending order already active on ${mode} ${pair}.`
    );
  }

  if (input.hasOpenPosition) {
    return block(
      'POSITION_CHECK',
      'EXISTING_POSITION',
      input.openPositionReason || `Open position already active on ${mode} ${pair}.`
    );
  }

  if (input.duplicateLocked) {
    return block(
      'DUPLICATE_PROTECTION',
      'DUPLICATE_SIGNAL',
      input.duplicateReason || `Signal ${signalId} is already locked/processed on ${mode} ${pair}.`
    );
  }

  if (input.conflictBlocked) {
    return block(
      'POSITION_CHECK',
      input.conflictReasonCode || 'SIGNAL_CONFLICT',
      input.conflictReason || `Signal conflict resolver blocked ${mode} ${pair} entry.`
    );
  }

  if (cooldownStillActive) {
    const remSec =
      typeof input.cooldownUntilMs === 'number' && input.cooldownUntilMs > nowMs
        ? Math.ceil((input.cooldownUntilMs - nowMs) / 1000)
        : 0;
    return block(
      'COOLDOWN',
      'BLOCKED_COOLDOWN',
      input.cooldownReason ||
        `${mode} cooldown active on ${pair}${remSec > 0 ? ` (${remSec}s remaining)` : ''}.`
    );
  }

  if (!input.riskApproved) {
    return block(
      'RISK_ENGINE',
      input.riskReasonCode || 'RISK_LIMIT_BLOCKED',
      input.riskReason || `Risk engine blocked ${mode} ${pair} entry.`,
      input.riskCounter ?? null
    );
  }

  if (signalExpired) {
    return block(
      'SIGNAL_EXPIRY',
      'EXPIRED_SIGNAL',
      `Signal ${signalId} expired before order submission.`
    );
  }

  if (dataStale) {
    return block(
      'MARKET_DATA',
      'REJECTED_STALE_DATA',
      input.marketDataReason ||
        (typeof input.marketDataAgeMs === 'number'
          ? `Market data became stale (${Math.round(input.marketDataAgeMs)}ms old) on ${pair}.`
          : `Market data feed is stale or unavailable on ${pair}.`)
    );
  }

  if (!exchangeReady) {
    return block(
      'EXCHANGE',
      'EXCHANGE_DISCONNECTED',
      input.exchangeReason || `Exchange connectivity unavailable for ${mode} ${pair}.`
    );
  }

  return {
    signalId,
    pair,
    mode,
    strategy,
    timestamp: nowMs,
    visibleGates: 'PASSED',
    checks: {
      strategyConfirmation: 'PASSED',
      tradingIntelligence: 'PASSED',
      riskValidation: 'PASSED',
      dailyGuard: 'PASSED',
      autoMode: 'PASSED',
      positionCheck: 'PASSED',
      executionReadiness: 'PASSED',
    },
    finalAuthorization: 'READY_TO_EXECUTE',
    authorizedForSubmission: true,
    blockingStage: 'NONE',
    reasonCode: 'AUTHORIZED',
    reason: `All mandatory ${mode} validations passed — authorized for order submission.`,
    counterOrLimit: input.dailyGuardCounter ?? null,
    orderSubmitted: false,
  };
}

/**
 * Converts an already-authorized decision into an EXECUTION_FAILED diagnostic
 * when order submission fails or is rejected by the exchange/order engine.
 */
export function buildExecutionFailureDiagnostic(
  base: FinalExecutionDiagnostic,
  params: {
    stage: 'ORDER_ENGINE' | 'EXCHANGE';
    reasonCode: string;
    reason: string;
    orderSubmitted: boolean;
    nowMs?: number;
  }
): FinalExecutionDiagnostic {
  return {
    ...base,
    timestamp: params.nowMs ?? Date.now(),
    checks: {
      ...base.checks,
      executionReadiness: 'FAILED',
    },
    finalAuthorization: 'EXECUTION_FAILED',
    authorizedForSubmission: false,
    blockingStage: params.stage,
    reasonCode: params.reasonCode,
    reason: params.reason,
    orderSubmitted: params.orderSubmitted,
  };
}

/**
 * Mode-isolated diagnostic ring buffer so high PAPER activity never evicts LIVE records.
 */
export class FinalExecutionDiagnosticStore {
  private readonly maxPerMode: number;
  private readonly latestByMode: Record<ExecutionMode, Record<string, FinalExecutionDiagnostic>> = {
    PAPER: {},
    LIVE: {},
  };
  private readonly historyByMode: Record<ExecutionMode, FinalExecutionDiagnostic[]> = {
    PAPER: [],
    LIVE: [],
  };

  constructor(maxPerMode = 120) {
    this.maxPerMode = Math.max(20, maxPerMode);
  }

  public record(diag: FinalExecutionDiagnostic): void {
    const mode = normMode(diag.mode);
    const pair = normPair(diag.pair);
    this.latestByMode[mode][pair] = diag;
    const list = this.historyByMode[mode];
    // Avoid spamming identical consecutive records for the same pair/stage/reasonCode
    const prev = list.length > 0 ? list[list.length - 1] : null;
    if (
      prev &&
      prev.pair === pair &&
      prev.signalId === diag.signalId &&
      prev.finalAuthorization === diag.finalAuthorization &&
      prev.blockingStage === diag.blockingStage &&
      prev.reasonCode === diag.reasonCode &&
      prev.orderSubmitted === diag.orderSubmitted
    ) {
      list[list.length - 1] = diag;
      return;
    }
    list.push(diag);
    if (list.length > this.maxPerMode) {
      list.splice(0, list.length - this.maxPerMode);
    }
  }

  public getLatestByMode(mode: ExecutionMode): Record<string, FinalExecutionDiagnostic> {
    return { ...this.latestByMode[normMode(mode)] };
  }

  public getHistoryByMode(mode: ExecutionMode, limit = 50): FinalExecutionDiagnostic[] {
    const list = this.historyByMode[normMode(mode)];
    return list.slice(-Math.max(1, limit)).reverse();
  }

  public clearMode(mode: ExecutionMode): void {
    const m = normMode(mode);
    this.latestByMode[m] = {};
    this.historyByMode[m] = [];
  }
}

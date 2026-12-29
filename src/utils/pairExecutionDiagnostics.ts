import type {
  FinalExecutionBlockingStage,
  FinalExecutionChecksBreakdown,
  FinalExecutionCounterOrLimit,
  FinalExecutionDiagnostic,
  FinalExecutionVerdict,
} from './finalExecutionAuthorization';

export type MatrixBackendVerdict = FinalExecutionVerdict | 'STANDBY' | 'WAITING';

export interface ModeDailyGuardSummary {
  mode: 'PAPER' | 'LIVE';
  utcDate: string;
  tradesToday: number;
  maxDailyTrades: number;
  remainingTrades: number;
  consecutiveLosses: number;
  maxConsecutiveLosses: number;
  lossesToday?: number;
  dailyLosses?: number;
  maxDailyLosses?: number;
  isDailyCapReached: boolean;
  isLossStreakLocked: boolean;
  isDrawdownLocked: boolean;
  isKillSwitchActive: boolean;
  isLocked: boolean;
  resetInProgress: boolean;
  lockType: string;
  lockReason: string | null;
  resetsInLabel: string | null;
  dailyDrawdownPct: number | null;
  maxDailyDrawdownPct: number | null;
}

export interface MergedPairExecutionState {
  diagnosticState: string;
  primaryBlocker: string;
  reason: string;
  riskValidationStatus: string;
  executionReadiness: string;
  finalAuthorization: MatrixBackendVerdict;
  blockingStage: FinalExecutionBlockingStage;
  finalReasonCode: string;
  finalReason: string;
  counterOrLimit: FinalExecutionCounterOrLimit | null;
  finalChecks: FinalExecutionChecksBreakdown | null;
  finalAuthTimestamp: number | null;
  orderSubmitted: boolean;
  dailyGuardLocked: boolean;
  dailyGuardSummary: string;
}

export interface PairContextualActionSpec {
  canReconcile: boolean;
  canViewGuard: boolean;
  preferredAction: 'RECONCILE' | 'VIEW_GUARD' | null;
  guardLabel: string;
}

function inferBlockingStageFromBlocker(blockerRaw: string | null | undefined): FinalExecutionBlockingStage {
  const b = String(blockerRaw || '').trim().toUpperCase();
  if (!b || b === 'NONE' || b === 'AUTHORIZED' || b === 'APPROVED') return 'NONE';
  if (b.includes('KILL_SWITCH') || b.includes('RISK') || b.includes('DRAWDOWN') || b.includes('API_KEY') || b.includes('MARGIN') || b.includes('FEASIB')) {
    return 'RISK_ENGINE';
  }
  if (b.includes('DAILY_GUARD') || b.includes('DAILY_RISK_CAP') || b.includes('DAILY_TRADE_CAP') || b.includes('CONSECUTIVE_SL') || b.includes('CONSECUTIVE_LOSS')) {
    return 'DAILY_GUARD';
  }
  if (b.includes('RECONCIL') || b.includes('PENDING_ORDER') || b.includes('UNCERTAIN')) {
    return 'PENDING_ORDER';
  }
  if (b.includes('COOLDOWN')) return 'COOLDOWN';
  if (b.includes('DUPLICATE')) return 'DUPLICATE_PROTECTION';
  if (b.includes('POSITION') || b.includes('CONFLICT')) return 'POSITION_CHECK';
  if (b.includes('EXPIRED')) return 'SIGNAL_EXPIRY';
  if (b.includes('STALE') || b.includes('DISCONNECTED') || b.includes('MARKET_DATA')) return 'MARKET_DATA';
  if (b.includes('TI_') || b.includes('TRADING_INTELLIGENCE') || b.includes('INTELLIGENCE')) return 'TRADING_INTELLIGENCE';
  if (b.includes('STRATEGY_MISMATCH') || b.includes('ROUTING')) return 'STRATEGY_ROUTING';
  if (b.includes('NOT_ARMED') || b.includes('AUTO_MODE')) return 'AUTO_MODE';
  if (b.includes('EXCHANGE')) return 'EXCHANGE';
  if (b.includes('ORDER_')) return 'ORDER_ENGINE';
  return 'STRATEGY_CONFIRMATION';
}

export function buildModeDailyGuardSummaryText(guard: ModeDailyGuardSummary): string {
  const dailyLossCount = guard.lossesToday ?? guard.dailyLosses ?? guard.consecutiveLosses;
  const maxDailyLosses = guard.maxDailyLosses ?? guard.maxConsecutiveLosses;
  const parts: string[] = [
    `${guard.mode} Trades ${guard.tradesToday}/${guard.maxDailyTrades}`,
    `Losses ${dailyLossCount}/${maxDailyLosses}`,
    `SL Streak ${guard.consecutiveLosses}/${guard.maxConsecutiveLosses}`,
  ];
  if (guard.isKillSwitchActive) {
    parts.push('Kill Switch ACTIVE');
  } else if (guard.resetInProgress) {
    parts.push('Reset in progress');
  } else if (guard.isLocked) {
    parts.push(`LOCKED (${guard.lockType})`);
  } else {
    parts.push('CLEAR');
  }
  return parts.join(' · ');
}

export function mergePairExecutionAuthorization(params: {
  symbol: string;
  mode: 'PAPER' | 'LIVE';
  armed: boolean;
  diagnosticState: string;
  primaryBlocker: string;
  reason: string;
  riskValidationStatus: string;
  executionReadiness: string;
  uncertainOrder: boolean;
  cooldownRemainingSec: number;
  liveCredsMissing?: boolean;
  reconciliationPaused?: boolean;
  reconciliationReason?: string | null;
  dataHealth?: string;
  dailyGuard: ModeDailyGuardSummary;
  finalAuth: FinalExecutionDiagnostic | null;
}): MergedPairExecutionState {
  const {
    symbol,
    mode,
    armed,
    uncertainOrder,
    cooldownRemainingSec,
    liveCredsMissing = false,
    reconciliationPaused = false,
    reconciliationReason = null,
    dataHealth = 'HEALTHY',
    dailyGuard,
    finalAuth,
  } = params;

  let diagnosticState = String(params.diagnosticState || (armed ? 'WAITING' : 'STANDBY'));
  let primaryBlocker = String(params.primaryBlocker || (armed ? 'AWAITING_EVALUATION' : 'NOT_ARMED'));
  let reason = String(params.reason || '');
  let riskValidationStatus = String(params.riskValidationStatus || 'CLEAR');
  let executionReadiness = String(params.executionReadiness || (armed ? 'WAITING' : 'STANDBY'));

  const dailyGuardSummary = buildModeDailyGuardSummaryText(dailyGuard);
  const tradesCounter: FinalExecutionCounterOrLimit = {
    label: `${mode} Daily Trades`,
    current: dailyGuard.tradesToday,
    limit: dailyGuard.maxDailyTrades,
  };
  const slCounter: FinalExecutionCounterOrLimit = {
    label: `${mode} Consecutive Losses`,
    current: dailyGuard.consecutiveLosses,
    limit: dailyGuard.maxConsecutiveLosses,
  };

  // Ignore a stale pre-reset DAILY_GUARD record if the authoritative mode guard is now unlocked
  const effectiveFinalAuth =
    finalAuth &&
    finalAuth.blockingStage === 'DAILY_GUARD' &&
    !dailyGuard.isLocked &&
    !dailyGuard.resetInProgress
      ? null
      : finalAuth;

  // 1. Live mode-level hard locks always dominate (fail-closed, strict PAPER vs LIVE isolation)
  if (dailyGuard.isKillSwitchActive) {
    return {
      diagnosticState: 'BLOCKED',
      primaryBlocker: 'KILL_SWITCH',
      reason: `${mode} Kill Switch is active — reset to resume entries.`,
      riskValidationStatus: 'BLOCKED_KILL_SWITCH',
      executionReadiness: 'BLOCKED',
      finalAuthorization: 'BLOCKED',
      blockingStage: 'RISK_ENGINE',
      finalReasonCode: 'KILL_SWITCH',
      finalReason: `${mode} Kill Switch is active — automated execution halted.`,
      counterOrLimit: tradesCounter,
      finalChecks: effectiveFinalAuth?.checks ?? null,
      finalAuthTimestamp: effectiveFinalAuth?.timestamp ?? null,
      orderSubmitted: false,
      dailyGuardLocked: true,
      dailyGuardSummary,
    };
  }

  if (dailyGuard.resetInProgress) {
    return {
      diagnosticState: 'BLOCKED',
      primaryBlocker: 'DAILY_GUARD_RESET_IN_PROGRESS',
      reason: `${mode} Daily Guard reset transaction in progress.`,
      riskValidationStatus: 'BLOCKED_DAILY_GUARD',
      executionReadiness: 'BLOCKED',
      finalAuthorization: 'BLOCKED',
      blockingStage: 'DAILY_GUARD',
      finalReasonCode: 'DAILY_GUARD_RESET_IN_PROGRESS',
      finalReason: `${mode} Daily Guard reset transaction is in progress; retry momentarily.`,
      counterOrLimit: tradesCounter,
      finalChecks: effectiveFinalAuth?.checks ?? null,
      finalAuthTimestamp: effectiveFinalAuth?.timestamp ?? null,
      orderSubmitted: false,
      dailyGuardLocked: true,
      dailyGuardSummary,
    };
  }

  if (dailyGuard.isDrawdownLocked) {
    const ddText =
      typeof dailyGuard.dailyDrawdownPct === 'number' && typeof dailyGuard.maxDailyDrawdownPct === 'number'
        ? `${dailyGuard.dailyDrawdownPct.toFixed(2)}% <= ${dailyGuard.maxDailyDrawdownPct.toFixed(1)}%`
        : 'Daily drawdown limit reached';
    return {
      diagnosticState: 'BLOCKED',
      primaryBlocker: 'DAILY_DRAWDOWN_LIMIT',
      reason: dailyGuard.lockReason || `${mode} Daily drawdown cap breached (${ddText}).`,
      riskValidationStatus: 'BLOCKED_DAILY_DRAWDOWN',
      executionReadiness: 'BLOCKED',
      finalAuthorization: 'BLOCKED',
      blockingStage: 'DAILY_GUARD',
      finalReasonCode: 'DAILY_DRAWDOWN_LIMIT',
      finalReason: dailyGuard.lockReason || `${mode} Daily drawdown cap breached (${ddText}).`,
      counterOrLimit: tradesCounter,
      finalChecks: effectiveFinalAuth?.checks ?? null,
      finalAuthTimestamp: effectiveFinalAuth?.timestamp ?? null,
      orderSubmitted: false,
      dailyGuardLocked: true,
      dailyGuardSummary,
    };
  }

  if (dailyGuard.isLocked) {
    const isLossLock = dailyGuard.isLossStreakLocked && !dailyGuard.isDailyCapReached;
    const reasonCode = isLossLock ? 'CONSECUTIVE_SL_LOCK' : 'DAILY_RISK_CAP';
    const guardMsg =
      dailyGuard.lockReason ||
      (isLossLock
        ? `${mode} Daily Guard locked: ${dailyGuard.consecutiveLosses}/${dailyGuard.maxConsecutiveLosses} consecutive losses.`
        : `${mode} Daily Guard trade cap reached (${dailyGuard.tradesToday}/${dailyGuard.maxDailyTrades}).`);
    return {
      diagnosticState: 'BLOCKED',
      primaryBlocker: reasonCode,
      reason: guardMsg,
      riskValidationStatus: isLossLock ? 'BLOCKED_CONSECUTIVE_SL' : 'BLOCKED_DAILY_GUARD',
      executionReadiness: 'BLOCKED',
      finalAuthorization: 'BLOCKED',
      blockingStage: 'DAILY_GUARD',
      finalReasonCode: reasonCode,
      finalReason: guardMsg,
      counterOrLimit: isLossLock ? slCounter : tradesCounter,
      finalChecks: effectiveFinalAuth?.checks ?? null,
      finalAuthTimestamp: effectiveFinalAuth?.timestamp ?? null,
      orderSubmitted: false,
      dailyGuardLocked: true,
      dailyGuardSummary,
    };
  }

  if (liveCredsMissing && armed) {
    return {
      diagnosticState: 'BLOCKED',
      primaryBlocker: 'API_KEY_REQUIRED',
      reason: 'Delta Exchange LIVE API Key & Secret required in Settings.',
      riskValidationStatus: 'BLOCKED_API_KEYS',
      executionReadiness: 'BLOCKED',
      finalAuthorization: 'BLOCKED',
      blockingStage: 'RISK_ENGINE',
      finalReasonCode: 'API_KEY_REQUIRED',
      finalReason: 'Delta Exchange LIVE API credentials missing or unconfigured.',
      counterOrLimit: null,
      finalChecks: effectiveFinalAuth?.checks ?? null,
      finalAuthTimestamp: effectiveFinalAuth?.timestamp ?? null,
      orderSubmitted: false,
      dailyGuardLocked: false,
      dailyGuardSummary,
    };
  }

  if (uncertainOrder || reconciliationPaused) {
    const recMsg =
      (reconciliationReason && reconciliationReason.trim()) ||
      `Unresolved ${mode} order/position discrepancy on ${symbol} requires reconciliation before new entries.`;
    return {
      diagnosticState: 'BLOCKED',
      primaryBlocker: 'RECONCILIATION_REQUIRED',
      reason: recMsg,
      riskValidationStatus: 'RECONCILIATION_REQUIRED',
      executionReadiness: 'RECONCILING',
      finalAuthorization: 'BLOCKED',
      blockingStage: 'PENDING_ORDER',
      finalReasonCode: 'RECONCILIATION_REQUIRED',
      finalReason: recMsg,
      counterOrLimit: null,
      finalChecks: effectiveFinalAuth?.checks ?? null,
      finalAuthTimestamp: effectiveFinalAuth?.timestamp ?? null,
      orderSubmitted: false,
      dailyGuardLocked: false,
      dailyGuardSummary,
    };
  }

  if (cooldownRemainingSec > 0) {
    const cdReason = `${mode} symbol cooldown active on ${symbol} (${cooldownRemainingSec}s remaining).`;
    return {
      diagnosticState: 'BLOCKED',
      primaryBlocker: 'BLOCKED_COOLDOWN',
      reason: cdReason,
      riskValidationStatus,
      executionReadiness: 'COOLDOWN',
      finalAuthorization: 'BLOCKED',
      blockingStage: 'COOLDOWN',
      finalReasonCode: 'BLOCKED_COOLDOWN',
      finalReason: cdReason,
      counterOrLimit: effectiveFinalAuth?.counterOrLimit ?? tradesCounter,
      finalChecks: effectiveFinalAuth?.checks ?? null,
      finalAuthTimestamp: effectiveFinalAuth?.timestamp ?? null,
      orderSubmitted: false,
      dailyGuardLocked: false,
      dailyGuardSummary,
    };
  }

  // 2. If backend engine recorded an explicit FinalExecutionDiagnostic for this pair + mode, sync with it
  if (effectiveFinalAuth) {
    if (effectiveFinalAuth.finalAuthorization === 'EXECUTION_FAILED') {
      return {
        diagnosticState: 'BLOCKED',
        primaryBlocker: effectiveFinalAuth.reasonCode || effectiveFinalAuth.blockingStage,
        reason: effectiveFinalAuth.reason,
        riskValidationStatus,
        executionReadiness: 'BLOCKED',
        finalAuthorization: 'EXECUTION_FAILED',
        blockingStage: effectiveFinalAuth.blockingStage,
        finalReasonCode: effectiveFinalAuth.reasonCode,
        finalReason: effectiveFinalAuth.reason,
        counterOrLimit: effectiveFinalAuth.counterOrLimit ?? tradesCounter,
        finalChecks: effectiveFinalAuth.checks,
        finalAuthTimestamp: effectiveFinalAuth.timestamp,
        orderSubmitted: effectiveFinalAuth.orderSubmitted,
        dailyGuardLocked: false,
        dailyGuardSummary,
      };
    }

    if (effectiveFinalAuth.finalAuthorization === 'BLOCKED') {
      if (!armed && effectiveFinalAuth.blockingStage === 'AUTO_MODE') {
        return {
          diagnosticState: 'STANDBY',
          primaryBlocker: 'NOT_ARMED',
          reason: `${mode} Auto-Pilot is OFF for ${symbol}.`,
          riskValidationStatus,
          executionReadiness: 'STANDBY',
          finalAuthorization: 'STANDBY',
          blockingStage: 'AUTO_MODE',
          finalReasonCode: 'AUTO_MODE_DISABLED',
          finalReason: effectiveFinalAuth.reason,
          counterOrLimit: tradesCounter,
          finalChecks: effectiveFinalAuth.checks,
          finalAuthTimestamp: effectiveFinalAuth.timestamp,
          orderSubmitted: false,
          dailyGuardLocked: false,
          dailyGuardSummary,
        };
      }
      return {
        diagnosticState: 'BLOCKED',
        primaryBlocker: effectiveFinalAuth.reasonCode || effectiveFinalAuth.blockingStage,
        reason: effectiveFinalAuth.reason,
        riskValidationStatus,
        executionReadiness: 'BLOCKED',
        finalAuthorization: 'BLOCKED',
        blockingStage: effectiveFinalAuth.blockingStage,
        finalReasonCode: effectiveFinalAuth.reasonCode,
        finalReason: effectiveFinalAuth.reason,
        counterOrLimit: effectiveFinalAuth.counterOrLimit ?? tradesCounter,
        finalChecks: effectiveFinalAuth.checks,
        finalAuthTimestamp: effectiveFinalAuth.timestamp,
        orderSubmitted: effectiveFinalAuth.orderSubmitted,
        dailyGuardLocked: false,
        dailyGuardSummary,
      };
    }

    // READY_TO_EXECUTE only permitted if row is armed, healthy data, clear risk, and not blocked
    if (
      effectiveFinalAuth.finalAuthorization === 'READY_TO_EXECUTE' &&
      armed &&
      dataHealth !== 'STALE' &&
      dataHealth !== 'DISCONNECTED' &&
      riskValidationStatus === 'CLEAR' &&
      diagnosticState !== 'BLOCKED'
    ) {
      return {
        diagnosticState: 'READY',
        primaryBlocker: 'NONE',
        reason: effectiveFinalAuth.reason,
        riskValidationStatus: 'CLEAR',
        executionReadiness: 'READY',
        finalAuthorization: 'READY_TO_EXECUTE',
        blockingStage: 'NONE',
        finalReasonCode: 'AUTHORIZED',
        finalReason: effectiveFinalAuth.reason,
        counterOrLimit: effectiveFinalAuth.counterOrLimit ?? tradesCounter,
        finalChecks: effectiveFinalAuth.checks,
        finalAuthTimestamp: effectiveFinalAuth.timestamp,
        orderSubmitted: effectiveFinalAuth.orderSubmitted,
        dailyGuardLocked: false,
        dailyGuardSummary,
      };
    }
  }

  // 3. Fallback when no explicit FinalExecutionDiagnostic has been emitted yet this cycle
  if (!armed) {
    return {
      diagnosticState: 'STANDBY',
      primaryBlocker: 'NOT_ARMED',
      reason: `${mode} Auto-Pilot is OFF for ${symbol}.`,
      riskValidationStatus,
      executionReadiness: 'STANDBY',
      finalAuthorization: 'STANDBY',
      blockingStage: 'AUTO_MODE',
      finalReasonCode: 'NOT_ARMED',
      finalReason: `${mode} Auto-Pilot is OFF for ${symbol}.`,
      counterOrLimit: tradesCounter,
      finalChecks: null,
      finalAuthTimestamp: null,
      orderSubmitted: false,
      dailyGuardLocked: false,
      dailyGuardSummary,
    };
  }

  if (dataHealth === 'STALE' || dataHealth === 'DISCONNECTED') {
    const mdReason = `${symbol} market data feed is ${dataHealth.toLowerCase()} — awaiting fresh candles.`;
    return {
      diagnosticState: 'BLOCKED',
      primaryBlocker: `MARKET_DATA_${dataHealth}`,
      reason: mdReason,
      riskValidationStatus,
      executionReadiness: 'BLOCKED',
      finalAuthorization: 'BLOCKED',
      blockingStage: 'MARKET_DATA',
      finalReasonCode: `MARKET_DATA_${dataHealth}`,
      finalReason: mdReason,
      counterOrLimit: tradesCounter,
      finalChecks: null,
      finalAuthTimestamp: null,
      orderSubmitted: false,
      dailyGuardLocked: false,
      dailyGuardSummary,
    };
  }

  if (diagnosticState === 'BLOCKED' || riskValidationStatus !== 'CLEAR') {
    const stage = inferBlockingStageFromBlocker(primaryBlocker || riskValidationStatus);
    return {
      diagnosticState: 'BLOCKED',
      primaryBlocker,
      reason,
      riskValidationStatus,
      executionReadiness: 'BLOCKED',
      finalAuthorization: 'BLOCKED',
      blockingStage: stage,
      finalReasonCode: primaryBlocker,
      finalReason: reason,
      counterOrLimit: tradesCounter,
      finalChecks: null,
      finalAuthTimestamp: null,
      orderSubmitted: false,
      dailyGuardLocked: false,
      dailyGuardSummary,
    };
  }

  if (diagnosticState === 'READY' && riskValidationStatus === 'CLEAR') {
    return {
      diagnosticState: 'READY',
      primaryBlocker: 'NONE',
      reason,
      riskValidationStatus: 'CLEAR',
      executionReadiness: 'READY',
      finalAuthorization: 'READY_TO_EXECUTE',
      blockingStage: 'NONE',
      finalReasonCode: 'AUTHORIZED',
      finalReason: reason || `All mandatory ${mode} validations passed for ${symbol}.`,
      counterOrLimit: tradesCounter,
      finalChecks: null,
      finalAuthTimestamp: null,
      orderSubmitted: false,
      dailyGuardLocked: false,
      dailyGuardSummary,
    };
  }

  return {
    diagnosticState,
    primaryBlocker,
    reason,
    riskValidationStatus,
    executionReadiness: 'WAITING',
    finalAuthorization: 'WAITING',
    blockingStage: 'NONE',
    finalReasonCode: primaryBlocker || 'AWAITING_EVALUATION',
    finalReason: reason || `Armed — awaiting next closed-candle evaluation for ${symbol}.`,
    counterOrLimit: tradesCounter,
    finalChecks: null,
    finalAuthTimestamp: null,
    orderSubmitted: false,
    dailyGuardLocked: false,
    dailyGuardSummary,
  };
}

export function getPairContextualActionSpec(params: {
  mode: 'PAPER' | 'LIVE';
  blockingStage?: FinalExecutionBlockingStage | string | null;
  finalAuthorization?: MatrixBackendVerdict | string | null;
  finalReasonCode?: string | null;
  primaryBlocker?: string | null;
  riskValidationStatus?: string | null;
  uncertainOrder?: boolean;
  cooldownActive?: boolean;
  dailyGuardLocked?: boolean;
}): PairContextualActionSpec {
  const stage = String(params.blockingStage || 'NONE').toUpperCase();
  const code = String(params.finalReasonCode || params.primaryBlocker || '').toUpperCase();
  const risk = String(params.riskValidationStatus || '').toUpperCase();
  const verdict = String(params.finalAuthorization || '').toUpperCase();

  const canReconcile = Boolean(
    params.uncertainOrder ||
      risk === 'RECONCILIATION_REQUIRED' ||
      stage === 'PENDING_ORDER' ||
      stage === 'EXCHANGE' ||
      code.includes('RECONCIL') ||
      code.includes('PENDING_ORDER') ||
      verdict === 'EXECUTION_FAILED'
  );

  const canViewGuard = Boolean(
    params.dailyGuardLocked ||
      params.cooldownActive ||
      stage === 'DAILY_GUARD' ||
      stage === 'RISK_ENGINE' ||
      stage === 'COOLDOWN' ||
      code.includes('DAILY') ||
      code.includes('SL_LOCK') ||
      code.includes('KILL_SWITCH') ||
      code.includes('COOLDOWN') ||
      code.includes('DRAWDOWN')
  );

  const preferredAction: 'RECONCILE' | 'VIEW_GUARD' | null = canReconcile
    ? 'RECONCILE'
    : canViewGuard
    ? 'VIEW_GUARD'
    : null;

  return {
    canReconcile,
    canViewGuard,
    preferredAction,
    guardLabel: `${params.mode === 'LIVE' ? 'LIVE' : 'PAPER'} Guard`,
  };
}

export function formatFinalExecutionVerdictLabel(verdict?: MatrixBackendVerdict | string | null): string {
  const v = String(verdict || '').toUpperCase();
  if (v === 'READY_TO_EXECUTE' || v === 'READY') return 'READY TO EXECUTE';
  if (v === 'EXECUTION_FAILED') return 'EXECUTION FAILED';
  if (v === 'BLOCKED') return 'BLOCKED';
  if (v === 'STANDBY') return 'STANDBY';
  return 'WAITING';
}

export function formatBlockingStageShort(stage?: FinalExecutionBlockingStage | string | null): string {
  const s = String(stage || '').toUpperCase();
  if (!s || s === 'NONE') return '';
  return s.replace(/_/g, ' ');
}

export function formatFinalExecutionTooltip(params: {
  symbol: string;
  mode: 'PAPER' | 'LIVE';
  finalAuthorization?: MatrixBackendVerdict | string | null;
  blockingStage?: FinalExecutionBlockingStage | string | null;
  finalReasonCode?: string | null;
  finalReason?: string | null;
  reason?: string | null;
  counterOrLimit?: FinalExecutionCounterOrLimit | null;
  cooldownRemainingSec?: number;
  dailyGuardSummary?: string | null;
  finalAuthTimestamp?: number | null;
}): string {
  const lines: string[] = [
    `${params.symbol} (${params.mode}) — ${formatFinalExecutionVerdictLabel(params.finalAuthorization)}`,
  ];
  const stage = String(params.blockingStage || 'NONE').toUpperCase();
  if (stage !== 'NONE') {
    lines.push(`Blocking Stage: ${stage}${params.finalReasonCode ? ` (${params.finalReasonCode})` : ''}`);
  } else if (params.finalReasonCode) {
    lines.push(`Code: ${params.finalReasonCode}`);
  }
  if (params.counterOrLimit) {
    lines.push(
      `Counter / Limit: ${params.counterOrLimit.label} ${params.counterOrLimit.current}/${params.counterOrLimit.limit}`
    );
  }
  if (params.cooldownRemainingSec && params.cooldownRemainingSec > 0) {
    lines.push(`Cooldown Remaining: ${params.cooldownRemainingSec}s`);
  }
  if (params.dailyGuardSummary) {
    lines.push(`Guard: ${params.dailyGuardSummary}`);
  }
  const msg = params.finalReason || params.reason;
  if (msg) {
    lines.push(`Detail: ${msg}`);
  }
  if (params.finalAuthTimestamp && Number.isFinite(params.finalAuthTimestamp)) {
    try {
      lines.push(`Evaluated: ${new Date(params.finalAuthTimestamp).toISOString().replace('T', ' ').slice(0, 19)} UTC`);
    } catch {
      // Ignore formatting error
    }
  }
  return lines.join('\n');
}

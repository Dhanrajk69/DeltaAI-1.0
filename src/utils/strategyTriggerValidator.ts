import type { StrategyContextId } from './strategyContext';

export type TriggerTradingMode = 'PAPER' | 'LIVE';

/**
 * Standardized Trigger Reason Codes (shared across Part 3 validation & Part 4 diagnostics).
 */
export type TriggerReasonCode =
  | 'APPROVED'
  | 'PENDING_CONFIRMATION'
  | 'REJECTED_LOW_CONFIDENCE'
  | 'REJECTED_INVALID_SETUP'
  | 'REJECTED_HIGH_SPREAD'
  | 'REJECTED_LOW_LIQUIDITY'
  | 'REJECTED_HIGH_SLIPPAGE'
  | 'REJECTED_ABNORMAL_VOLATILITY'
  | 'REJECTED_STALE_DATA'
  | 'REJECTED_RISK_LIMIT'
  | 'REJECTED_EXISTING_POSITION'
  | 'REJECTED_DUPLICATE_SIGNAL'
  | 'BLOCKED_COOLDOWN'
  | 'EXPIRED_SIGNAL'
  | 'CANCELLED_REGIME_CHANGE'
  | 'EXECUTION_FAILED'
  | 'RECONCILIATION_REQUIRED';

export type TriggerDecisionStatus =
  | 'APPROVED'
  | 'PENDING_CONFIRMATION'
  | 'REJECTED'
  | 'EXPIRED'
  | 'CANCELLED';

/**
 * Complete Part 3 Trigger Lifecycle State Machine.
 */
export type TriggerLifecycleState =
  | 'IDLE'
  | 'REGIME_SELECTED'
  | 'SETUP_DETECTED'
  | 'CONFIRMING'
  | 'READY'
  | 'RISK_VALIDATION'
  | 'TRIGGERED'
  | 'ORDER_SUBMITTED'
  | 'MANAGING'
  | 'COOLDOWN'
  | 'REJECTED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'EXECUTION_FAILED'
  | 'RECONCILIATION_REQUIRED';

const EXCEPTION_STATES: ReadonlySet<TriggerLifecycleState> = new Set([
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
  'EXECUTION_FAILED',
  'RECONCILIATION_REQUIRED',
]);

/**
 * Strict atomic state transition table. Invalid transitions are explicitly rejected.
 */
export const VALID_TRIGGER_TRANSITIONS: Record<TriggerLifecycleState, ReadonlySet<TriggerLifecycleState>> = {
  IDLE: new Set(['REGIME_SELECTED', 'SETUP_DETECTED', 'COOLDOWN', 'REJECTED', 'CANCELLED']),
  REGIME_SELECTED: new Set(['IDLE', 'SETUP_DETECTED', 'CONFIRMING', 'COOLDOWN', 'CANCELLED', 'REJECTED']),
  SETUP_DETECTED: new Set(['CONFIRMING', 'READY', 'REJECTED', 'EXPIRED', 'CANCELLED']),
  CONFIRMING: new Set(['READY', 'SETUP_DETECTED', 'REJECTED', 'EXPIRED', 'CANCELLED']),
  READY: new Set(['RISK_VALIDATION', 'REJECTED', 'EXPIRED', 'CANCELLED']),
  RISK_VALIDATION: new Set(['TRIGGERED', 'REJECTED', 'EXPIRED', 'CANCELLED']),
  TRIGGERED: new Set(['ORDER_SUBMITTED', 'EXECUTION_FAILED', 'RECONCILIATION_REQUIRED', 'CANCELLED']),
  ORDER_SUBMITTED: new Set(['MANAGING', 'COOLDOWN', 'EXECUTION_FAILED', 'RECONCILIATION_REQUIRED', 'CANCELLED']),
  MANAGING: new Set(['COOLDOWN', 'IDLE', 'RECONCILIATION_REQUIRED']),
  COOLDOWN: new Set(['IDLE', 'REGIME_SELECTED', 'SETUP_DETECTED']),
  // Exception states recover cleanly to IDLE (or REGIME_SELECTED/COOLDOWN) after resolution.
  // RECONCILIATION_REQUIRED MUST transition only via explicit reconciliation to MANAGING/EXECUTION_FAILED/CANCELLED/IDLE.
  REJECTED: new Set(['IDLE', 'REGIME_SELECTED', 'SETUP_DETECTED', 'COOLDOWN']),
  EXPIRED: new Set(['IDLE', 'REGIME_SELECTED', 'SETUP_DETECTED', 'COOLDOWN']),
  CANCELLED: new Set(['IDLE', 'REGIME_SELECTED', 'SETUP_DETECTED', 'COOLDOWN']),
  EXECUTION_FAILED: new Set(['IDLE', 'REGIME_SELECTED', 'COOLDOWN', 'RECONCILIATION_REQUIRED']),
  RECONCILIATION_REQUIRED: new Set(['MANAGING', 'EXECUTION_FAILED', 'CANCELLED', 'COOLDOWN', 'IDLE']),
};

/**
 * States that lock the execution identity / pair against blind duplicate retries.
 */
const IN_FLIGHT_OR_LOCKED_STATES: ReadonlySet<TriggerLifecycleState> = new Set([
  'TRIGGERED',
  'ORDER_SUBMITTED',
  'MANAGING',
  'RECONCILIATION_REQUIRED',
]);

/**
 * Independent configurable cooldown defaults per strategy (milliseconds).
 * Avoids hardcoding one universal cooldown across all four strategies.
 */
export const DEFAULT_STRATEGY_COOLDOWNS_MS: Record<StrategyContextId, number> = {
  SMC_FVG_SWEEP: 30 * 60 * 1000,         // 30m — institutional liquidity sweep setups
  UNIFIED_MTF_PULLBACK: 20 * 60 * 1000,  // 20m — $50 SWING 15m/1H trend setups
  PA_SNIPER_25: 15 * 60 * 1000,          // 15m — $25 PA SNIPER pure price action setups
  CAMARILLA_SNAPBACK_25: 15 * 60 * 1000, // 15m — $25 SNAP legacy mean-reversion setups
  EMA_9_21_MOMENTUM_5M: 10 * 60 * 1000,  // 10m — $15 MICRO fast 5m momentum setups
};

export interface StrategyCooldownConfig {
  byStrategyMs?: Partial<Record<StrategyContextId, number>>;
  byPairMs?: Record<string, number>;
}

export interface TriggerExecutionIdentityInput {
  mode: TriggerTradingMode;
  symbol: string;
  strategyId: StrategyContextId;
  signalId: string;
  setupId: string;
}

/**
 * Deterministic immutable execution identity used for persistent idempotency.
 */
export function buildTriggerExecutionIdentity(input: TriggerExecutionIdentityInput): string {
  const mode = input.mode === 'LIVE' ? 'LIVE' : 'PAPER';
  const symbol = normalizeTriggerSymbol(input.symbol);
  const strategy = String(input.strategyId || 'EMA_9_21_MOMENTUM_5M').trim().toUpperCase();
  const signalId = String(input.signalId || 'NOSIG').trim();
  const setupId = String(input.setupId || 'NOSETUP').trim();
  return `${mode}::${symbol}::${strategy}::${signalId}::${setupId}`;
}

export function normalizeTriggerSymbol(raw: string): string {
  const s = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.endsWith('USDT')) return `${s.slice(0, -4)}USD`;
  return s || 'BTCUSD';
}

export function makeModePairKey(mode: TriggerTradingMode, symbol: string): string {
  return `${mode === 'LIVE' ? 'LIVE' : 'PAPER'}::${normalizeTriggerSymbol(symbol)}`;
}

export function makeCooldownKey(
  mode: TriggerTradingMode,
  symbol: string,
  strategyId: StrategyContextId
): string {
  return `${mode === 'LIVE' ? 'LIVE' : 'PAPER'}::${normalizeTriggerSymbol(symbol)}::${strategyId}`;
}

export interface TriggerStateRecord {
  mode: TriggerTradingMode; // Immutable mode identifier
  symbol: string;
  strategyId: StrategyContextId;
  state: TriggerLifecycleState;
  signalId: string | null;
  setupId: string | null;
  executionId: string | null;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  approvedSizeContracts: number | null;
  lastReasonCode: TriggerReasonCode | null;
  lastReason: string;
  lastError: string | null;
  exchangeOrderId: string | null;
  uncertainOrder: boolean;
  updatedAtMs: number;
  lastTransitionAtMs: number;
  history: Array<{
    from: TriggerLifecycleState | null;
    to: TriggerLifecycleState;
    reasonCode: TriggerReasonCode | null;
    note: string;
    timestampMs: number;
  }>;
}

export interface TriggerDiagnosticEvent {
  id: string;
  mode: TriggerTradingMode; // Immutable mode identifier
  symbol: string;
  strategyId: StrategyContextId;
  signalId: string | null;
  setupId: string | null;
  executionId: string | null;
  decision: TriggerDecisionStatus | 'EXECUTION_OUTCOME' | 'RECONCILED' | 'STATE_TRANSITION';
  reasonCode: TriggerReasonCode;
  reason: string;
  triggerState: TriggerLifecycleState;
  timestampMs: number;
  details?: Record<string, unknown>;
}

export interface ExecutionSafetySnapshot {
  marketDataAgeMs: number;
  maxMarketDataAgeMs?: number;
  exchangeConnected: boolean;
  availableMarginUsd: number;
  requiredMarginUsd: number;
  spreadPct?: number;
  maxSpreadPct?: number;
  liquidityOk?: boolean;
  expectedSlippagePct?: number;
  maxSlippagePct?: number;
  volatilityPct?: number;
  maxVolatilityPct?: number;
  marketDataGapDetected?: boolean;
  minOrderContracts?: number;
  dailyLossLimitHit?: boolean;
  killSwitchActive?: boolean;
  maxExposureReached?: boolean;
  hasPendingOrderForSymbol?: boolean;
  tiRiskApproved: boolean;
  approvedSizeContracts: number; // Authoritative size from Trading Intelligence (never recalculated)
  liveAuthorized?: boolean;      // Mandatory explicit authorization for LIVE order submission
  targetEndpointMode?: TriggerTradingMode; // Safety guard ensuring PAPER never hits LIVE endpoint
}

// ============================================================================
// Development 6 — Smart Entry Timing (Confirmation vs Execution Separation)
// ============================================================================

export interface StrategyTimingPolicy {
  strategyId: StrategyContextId;
  requiresClosedCandleConfirmation: boolean;
  allowIntrabarExecution: boolean;
  defaultSignalTtlMs: number;
  description: string;
}

export const STRATEGY_TIMING_POLICIES: Record<StrategyContextId, StrategyTimingPolicy> = {
  SMC_FVG_SWEEP: {
    strategyId: 'SMC_FVG_SWEEP',
    requiresClosedCandleConfirmation: true,
    allowIntrabarExecution: true,
    defaultSignalTtlMs: 30 * 60 * 1000,
    description: 'Confirmed CRT/FVG setup; eligible intrabar price interaction allowed after confirmation',
  },
  UNIFIED_MTF_PULLBACK: {
    strategyId: 'UNIFIED_MTF_PULLBACK',
    requiresClosedCandleConfirmation: true,
    allowIntrabarExecution: false,
    defaultSignalTtlMs: 15 * 60 * 1000,
    description: 'Confirmed swing/pullback close required before entry dispatch',
  },
  PA_SNIPER_25: {
    strategyId: 'PA_SNIPER_25',
    requiresClosedCandleConfirmation: true,
    allowIntrabarExecution: false,
    defaultSignalTtlMs: 10 * 60 * 1000,
    description: '$25 PA SNIPER pure price action: closed-candle sweep, BOS/CHoCH, displacement & FVG confirmation required',
  },
  CAMARILLA_SNAPBACK_25: {
    strategyId: 'CAMARILLA_SNAPBACK_25',
    requiresClosedCandleConfirmation: true,
    allowIntrabarExecution: true,
    defaultSignalTtlMs: 10 * 60 * 1000,
    description: 'Confirmed reversal/pullback; intrabar entry allowed once confirmation completes',
  },
  EMA_9_21_MOMENTUM_5M: {
    strategyId: 'EMA_9_21_MOMENTUM_5M',
    requiresClosedCandleConfirmation: true,
    allowIntrabarExecution: true,
    defaultSignalTtlMs: 5 * 60 * 1000,
    description: 'Low-latency intrabar entry immediately after mandatory confirmation',
  },
};

export interface SignalFreshnessEnvelope {
  signalId: string;
  symbol: string;
  strategyId: StrategyContextId;
  mode: TriggerTradingMode;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  createdAtMs: number;
  confirmedAtMs: number | null;
  expiresAtMs: number;
  expiryCondition: string;
  triggerState: TriggerLifecycleState;
}

export function createSignalFreshnessEnvelope(params: {
  signalId: string;
  symbol: string;
  strategyId: StrategyContextId;
  mode: TriggerTradingMode;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  createdAtMs?: number;
  confirmedAtMs?: number | null;
  ttlMs?: number;
  expiryCondition?: string;
  triggerState?: TriggerLifecycleState;
}): SignalFreshnessEnvelope {
  const createdAtMs = params.createdAtMs ?? Date.now();
  const policy = STRATEGY_TIMING_POLICIES[params.strategyId];
  const ttlMs = params.ttlMs ?? policy.defaultSignalTtlMs;
  return {
    signalId: params.signalId,
    symbol: normalizeTriggerSymbol(params.symbol),
    strategyId: params.strategyId,
    mode: params.mode === 'LIVE' ? 'LIVE' : 'PAPER',
    direction: params.direction,
    createdAtMs,
    confirmedAtMs: params.confirmedAtMs ?? null,
    expiresAtMs: createdAtMs + Math.max(1000, ttlMs),
    expiryCondition: params.expiryCondition || `Expires after ${Math.round(ttlMs / 60_000)}m or setup invalidation`,
    triggerState: params.triggerState || 'SETUP_DETECTED',
  };
}

// ============================================================================
// Development 7 — Market Condition Protection (Pair & Strategy Specific)
// MICRO enforces tighter spread/slippage limits than SWING.
// ============================================================================

export interface MarketConditionLimits {
  maxSpreadPct: number;
  maxSlippagePct: number;
  maxVolatilityPct: number;
  maxMarketDataAgeMs: number;
}

export const DEFAULT_STRATEGY_MARKET_LIMITS: Record<StrategyContextId, MarketConditionLimits> = {
  EMA_9_21_MOMENTUM_5M: {
    maxSpreadPct: 0.0008,   // 0.08% — tightest execution cost cap for $15 MICRO
    maxSlippagePct: 0.001,  // 0.10%
    maxVolatilityPct: 0.025, // 2.5% per-bar range cap
    maxMarketDataAgeMs: 12_000,
  },
  PA_SNIPER_25: {
    maxSpreadPct: 0.0012,   // 0.12%
    maxSlippagePct: 0.0015, // 0.15%
    maxVolatilityPct: 0.035,
    maxMarketDataAgeMs: 15_000,
  },
  CAMARILLA_SNAPBACK_25: {
    maxSpreadPct: 0.0012,   // 0.12%
    maxSlippagePct: 0.0015, // 0.15%
    maxVolatilityPct: 0.035,
    maxMarketDataAgeMs: 15_000,
  },
  UNIFIED_MTF_PULLBACK: {
    maxSpreadPct: 0.002,    // 0.20% — wider tolerance for $50 SWING
    maxSlippagePct: 0.0025, // 0.25%
    maxVolatilityPct: 0.05,
    maxMarketDataAgeMs: 20_000,
  },
  SMC_FVG_SWEEP: {
    maxSpreadPct: 0.002,    // 0.20%
    maxSlippagePct: 0.0025, // 0.25%
    maxVolatilityPct: 0.055,
    maxMarketDataAgeMs: 20_000,
  },
};

export const DEFAULT_PAIR_MARKET_OVERRIDES: Record<string, Partial<MarketConditionLimits>> = {
  BTCUSD: { maxSpreadPct: 0.0006, maxSlippagePct: 0.0008 },
  ETHUSD: { maxSpreadPct: 0.0009, maxSlippagePct: 0.0012 },
  SOLUSD: { maxSpreadPct: 0.0018, maxSlippagePct: 0.0022 },
  XRPUSD: { maxSpreadPct: 0.002, maxSlippagePct: 0.0025 },
};

export function resolveMarketConditionLimits(
  symbol: string,
  strategyId: StrategyContextId,
  overrides?: Partial<MarketConditionLimits>
): MarketConditionLimits {
  const norm = normalizeTriggerSymbol(symbol);
  const stratLimits = DEFAULT_STRATEGY_MARKET_LIMITS[strategyId];
  const pairLimits = DEFAULT_PAIR_MARKET_OVERRIDES[norm] || {};
  // Respect strategy sensitivity: use tighter of strategy vs pair cap for spread/slippage on MICRO
  const isMicro = strategyId === 'EMA_9_21_MOMENTUM_5M';
  const baseSpread =
    pairLimits.maxSpreadPct !== undefined
      ? isMicro
        ? Math.min(stratLimits.maxSpreadPct, pairLimits.maxSpreadPct)
        : Math.max(stratLimits.maxSpreadPct, pairLimits.maxSpreadPct)
      : stratLimits.maxSpreadPct;
  const baseSlippage =
    pairLimits.maxSlippagePct !== undefined
      ? isMicro
        ? Math.min(stratLimits.maxSlippagePct, pairLimits.maxSlippagePct)
        : Math.max(stratLimits.maxSlippagePct, pairLimits.maxSlippagePct)
      : stratLimits.maxSlippagePct;

  return {
    maxSpreadPct: overrides?.maxSpreadPct ?? baseSpread,
    maxSlippagePct: overrides?.maxSlippagePct ?? baseSlippage,
    maxVolatilityPct: overrides?.maxVolatilityPct ?? pairLimits.maxVolatilityPct ?? stratLimits.maxVolatilityPct,
    maxMarketDataAgeMs: overrides?.maxMarketDataAgeMs ?? pairLimits.maxMarketDataAgeMs ?? stratLimits.maxMarketDataAgeMs,
  };
}

export function evaluateMarketConditionProtection(params: {
  symbol: string;
  strategyId: StrategyContextId;
  marketDataAgeMs: number;
  exchangeConnected: boolean;
  spreadPct?: number;
  liquidityOk?: boolean;
  expectedSlippagePct?: number;
  volatilityPct?: number;
  marketDataGapDetected?: boolean;
  limitsOverride?: Partial<MarketConditionLimits>;
}): {
  allowed: boolean;
  reasonCode: TriggerReasonCode;
  reason: string;
  limits: MarketConditionLimits;
} {
  const limits = resolveMarketConditionLimits(params.symbol, params.strategyId, params.limitsOverride);
  if (!params.exchangeConnected) {
    return {
      allowed: false,
      reasonCode: 'EXECUTION_FAILED',
      reason: 'Exchange connectivity unavailable',
      limits,
    };
  }
  if (params.marketDataGapDetected || !Number.isFinite(params.marketDataAgeMs) || params.marketDataAgeMs > limits.maxMarketDataAgeMs) {
    return {
      allowed: false,
      reasonCode: 'REJECTED_STALE_DATA',
      reason: params.marketDataGapDetected
        ? `Market-data gap detected on ${normalizeTriggerSymbol(params.symbol)}`
        : `Market data stale (${Math.round(params.marketDataAgeMs)}ms > ${limits.maxMarketDataAgeMs}ms)`,
      limits,
    };
  }
  if (typeof params.spreadPct === 'number' && params.spreadPct > limits.maxSpreadPct) {
    return {
      allowed: false,
      reasonCode: 'REJECTED_HIGH_SPREAD',
      reason: `Spread ${(params.spreadPct * 100).toFixed(3)}% exceeds ${params.strategyId} max ${(limits.maxSpreadPct * 100).toFixed(3)}%`,
      limits,
    };
  }
  if (params.liquidityOk === false) {
    return {
      allowed: false,
      reasonCode: 'REJECTED_LOW_LIQUIDITY',
      reason: `Insufficient order-book liquidity on ${normalizeTriggerSymbol(params.symbol)}`,
      limits,
    };
  }
  if (typeof params.expectedSlippagePct === 'number' && params.expectedSlippagePct > limits.maxSlippagePct) {
    return {
      allowed: false,
      reasonCode: 'REJECTED_HIGH_SLIPPAGE',
      reason: `Expected slippage ${(params.expectedSlippagePct * 100).toFixed(3)}% exceeds ${params.strategyId} cap ${(limits.maxSlippagePct * 100).toFixed(3)}%`,
      limits,
    };
  }
  if (typeof params.volatilityPct === 'number' && params.volatilityPct > limits.maxVolatilityPct) {
    return {
      allowed: false,
      reasonCode: 'REJECTED_ABNORMAL_VOLATILITY',
      reason: `Abnormal volatility ${(params.volatilityPct * 100).toFixed(2)}% exceeds ${params.strategyId} cap ${(limits.maxVolatilityPct * 100).toFixed(2)}%`,
      limits,
    };
  }
  return {
    allowed: true,
    reasonCode: 'APPROVED',
    reason: 'Market conditions within configured safety bounds',
    limits,
  };
}

export interface TriggerValidationRequest {
  mode: TriggerTradingMode;
  symbol: string;
  selectedStrategy: StrategyContextId;
  signalStrategy: StrategyContextId;
  signalId: string;
  setupId: string;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  signalTimestampMs: number;
  signalExpiresAtMs: number;
  maxSignalTtlMs?: number;
  setupValid: boolean;
  confirmationStatus: 'PENDING' | 'CONFIRMED' | 'INVALIDATED' | 'EXPIRED';
  tiApproved: boolean;
  confidence: number;
  minConfidence?: number;
  hasOpenPositionOnSymbol: boolean;
  openPositionOwnerStrategy?: StrategyContextId | null;
  allowAdditionalEntryWithOpenPosition?: boolean;
  safety: ExecutionSafetySnapshot;
  nowMs?: number;
}

export interface TriggerValidationDecision {
  decision: TriggerDecisionStatus;
  reasonCode: TriggerReasonCode;
  reason: string;
  mode: TriggerTradingMode;
  symbol: string;
  strategyId: StrategyContextId;
  signalId: string;
  setupId: string;
  executionId: string;
  approvedSizeContracts: number | null;
  triggerState: TriggerLifecycleState;
  timestampMs: number;
  details: Record<string, unknown>;
}

export interface TriggerValidatorPersistedSnapshot {
  version: number;
  pairStates: TriggerStateRecord[];
  executedIds: Array<{ executionId: string; mode: TriggerTradingMode; status: TriggerLifecycleState; timestampMs: number }>;
  cooldowns: Array<{ key: string; mode: TriggerTradingMode; symbol: string; strategyId: StrategyContextId; untilMs: number; reason: string }>;
  diagnostics: TriggerDiagnosticEvent[];
  duplicateBlocksByMode: { PAPER: number; LIVE: number };
  updatedAtMs: number;
}

export interface ExecutionOutcomeInput {
  mode: TriggerTradingMode;
  symbol: string;
  strategyId: StrategyContextId;
  executionId: string;
  signalId: string;
  setupId: string;
  outcome: 'SUBMITTED' | 'MANAGING' | 'CLOSED' | 'FAILED' | 'UNCERTAIN';
  exchangeOrderId?: string | null;
  error?: string | null;
  reason?: string;
  applyCooldown?: boolean;
  nowMs?: number;
}

const MAX_DIAGNOSTICS_PER_MODE = 250;
const MAX_EXECUTED_IDS = 1500;
const MAX_HISTORY_PER_PAIR = 30;

/**
 * Central Trigger Validation Layer & Lifecycle State Manager.
 * - Reuses Trading Intelligence approval & approved position size (ZERO duplicate signal engine or sizing).
 * - Strictly isolates trigger states, idempotency, cooldowns, and diagnostics by PAPER vs LIVE.
 * - Atomic validated state transitions; blocks blind duplicate retries on uncertain orders.
 */
export class StrategyTriggerValidator {
  private pairStates = new Map<string, TriggerStateRecord>();
  private executedIds = new Map<string, { mode: TriggerTradingMode; status: TriggerLifecycleState; timestampMs: number }>();
  private cooldowns = new Map<string, { mode: TriggerTradingMode; symbol: string; strategyId: StrategyContextId; untilMs: number; reason: string }>();
  private diagnostics: TriggerDiagnosticEvent[] = [];
  private duplicateBlocksByMode: { PAPER: number; LIVE: number } = { PAPER: 0, LIVE: 0 };
  private cooldownConfig: StrategyCooldownConfig;

  constructor(cooldownConfig?: StrategyCooldownConfig) {
    this.cooldownConfig = cooldownConfig || {};
  }

  public updateCooldownConfig(config: StrategyCooldownConfig): void {
    this.cooldownConfig = {
      byStrategyMs: { ...(this.cooldownConfig.byStrategyMs || {}), ...(config.byStrategyMs || {}) },
      byPairMs: { ...(this.cooldownConfig.byPairMs || {}), ...(config.byPairMs || {}) },
    };
  }

  public getConfiguredCooldownMs(symbol: string, strategyId: StrategyContextId): number {
    const sym = normalizeTriggerSymbol(symbol);
    const pairOverride = this.cooldownConfig.byPairMs?.[`${sym}::${strategyId}`] ?? this.cooldownConfig.byPairMs?.[sym];
    if (typeof pairOverride === 'number' && Number.isFinite(pairOverride) && pairOverride >= 0) {
      return pairOverride;
    }
    const stratOverride = this.cooldownConfig.byStrategyMs?.[strategyId];
    if (typeof stratOverride === 'number' && Number.isFinite(stratOverride) && stratOverride >= 0) {
      return stratOverride;
    }
    return DEFAULT_STRATEGY_COOLDOWNS_MS[strategyId] ?? 15 * 60 * 1000;
  }

  public getPairState(mode: TriggerTradingMode, symbol: string): TriggerStateRecord | null {
    const rec = this.pairStates.get(makeModePairKey(mode, symbol));
    return rec ? { ...rec, history: [...rec.history] } : null;
  }

  public getAllPairStates(mode: TriggerTradingMode): TriggerStateRecord[] {
    const m: TriggerTradingMode = mode === 'LIVE' ? 'LIVE' : 'PAPER';
    return Array.from(this.pairStates.values())
      .filter((r) => r.mode === m)
      .map((r) => ({ ...r, history: [...r.history] }));
  }

  public getDiagnostics(mode: TriggerTradingMode, limit: number = 100): TriggerDiagnosticEvent[] {
    const m: TriggerTradingMode = mode === 'LIVE' ? 'LIVE' : 'PAPER';
    return this.diagnostics
      .filter((e) => e.mode === m)
      .slice(-Math.max(1, Math.min(250, limit)))
      .reverse();
  }

  public getCooldownUntilMs(
    mode: TriggerTradingMode,
    symbol: string,
    strategyId: StrategyContextId,
    nowMs: number = Date.now()
  ): number {
    const entry = this.cooldowns.get(makeCooldownKey(mode, symbol, strategyId));
    if (!entry || entry.untilMs <= nowMs) return 0;
    return entry.untilMs;
  }

  public getActiveCooldowns(mode: TriggerTradingMode, nowMs: number = Date.now()) {
    const m: TriggerTradingMode = mode === 'LIVE' ? 'LIVE' : 'PAPER';
    return Array.from(this.cooldowns.values())
      .filter((c) => c.mode === m && c.untilMs > nowMs)
      .map((c) => ({ ...c, remainingMs: c.untilMs - nowMs }));
  }

  public getDuplicateBlockCount(mode: TriggerTradingMode): number {
    return mode === 'LIVE' ? this.duplicateBlocksByMode.LIVE : this.duplicateBlocksByMode.PAPER;
  }

  public startCooldown(params: {
    mode: TriggerTradingMode;
    symbol: string;
    strategyId: StrategyContextId;
    durationMs?: number;
    reason?: string;
    nowMs?: number;
  }): number {
    const nowMs = params.nowMs ?? Date.now();
    const mode: TriggerTradingMode = params.mode === 'LIVE' ? 'LIVE' : 'PAPER';
    const symbol = normalizeTriggerSymbol(params.symbol);
    const dur =
      typeof params.durationMs === 'number' && Number.isFinite(params.durationMs) && params.durationMs >= 0
        ? params.durationMs
        : this.getConfiguredCooldownMs(symbol, params.strategyId);
    const untilMs = nowMs + dur;
    const key = makeCooldownKey(mode, symbol, params.strategyId);
    this.cooldowns.set(key, {
      mode,
      symbol,
      strategyId: params.strategyId,
      untilMs,
      reason: params.reason || `Strategy cooldown (${Math.round(dur / 60_000)}m)`,
    });
    return untilMs;
  }

  private ensurePairState(mode: TriggerTradingMode, symbol: string, strategyId: StrategyContextId, nowMs: number): TriggerStateRecord {
    const key = makeModePairKey(mode, symbol);
    let rec = this.pairStates.get(key);
    if (!rec) {
      rec = {
        mode,
        symbol: normalizeTriggerSymbol(symbol),
        strategyId,
        state: 'IDLE',
        signalId: null,
        setupId: null,
        executionId: null,
        direction: 'NEUTRAL',
        approvedSizeContracts: null,
        lastReasonCode: null,
        lastReason: 'Idle',
        lastError: null,
        exchangeOrderId: null,
        uncertainOrder: false,
        updatedAtMs: nowMs,
        lastTransitionAtMs: nowMs,
        history: [],
      };
      this.pairStates.set(key, rec);
    }
    return rec;
  }

  /**
   * Atomic validated state transition. Invalid transitions are rejected cleanly without mutating state.
   */
  public transitionState(params: {
    mode: TriggerTradingMode;
    symbol: string;
    strategyId: StrategyContextId;
    nextState: TriggerLifecycleState;
    reasonCode?: TriggerReasonCode | null;
    note?: string;
    signalId?: string | null;
    setupId?: string | null;
    executionId?: string | null;
    direction?: 'LONG' | 'SHORT' | 'NEUTRAL';
    approvedSizeContracts?: number | null;
    exchangeOrderId?: string | null;
    lastError?: string | null;
    nowMs?: number;
  }): { ok: boolean; record: TriggerStateRecord; error?: string } {
    const nowMs = params.nowMs ?? Date.now();
    const mode: TriggerTradingMode = params.mode === 'LIVE' ? 'LIVE' : 'PAPER';
    const symbol = normalizeTriggerSymbol(params.symbol);
    const rec = this.ensurePairState(mode, symbol, params.strategyId, nowMs);

    if (rec.state !== params.nextState) {
      const allowed = VALID_TRIGGER_TRANSITIONS[rec.state];
      if (!allowed || !allowed.has(params.nextState)) {
        return {
          ok: false,
          record: { ...rec, history: [...rec.history] },
          error: `Invalid trigger transition ${rec.state} -> ${params.nextState} for ${mode} ${symbol}`,
        };
      }
    }

    const from = rec.state;
    rec.state = params.nextState;
    rec.strategyId = params.strategyId;
    rec.updatedAtMs = nowMs;
    if (from !== params.nextState) {
      rec.lastTransitionAtMs = nowMs;
      rec.history.push({
        from,
        to: params.nextState,
        reasonCode: params.reasonCode ?? null,
        note: params.note || `${from} -> ${params.nextState}`,
        timestampMs: nowMs,
      });
      if (rec.history.length > MAX_HISTORY_PER_PAIR) {
        rec.history = rec.history.slice(-MAX_HISTORY_PER_PAIR);
      }
    }
    if (params.signalId !== undefined) rec.signalId = params.signalId;
    if (params.setupId !== undefined) rec.setupId = params.setupId;
    if (params.executionId !== undefined) rec.executionId = params.executionId;
    if (params.direction !== undefined) rec.direction = params.direction;
    if (params.approvedSizeContracts !== undefined) rec.approvedSizeContracts = params.approvedSizeContracts;
    if (params.exchangeOrderId !== undefined) rec.exchangeOrderId = params.exchangeOrderId;
    if (params.lastError !== undefined) rec.lastError = params.lastError;
    if (params.reasonCode !== undefined) rec.lastReasonCode = params.reasonCode;
    if (params.note) rec.lastReason = params.note;
    rec.uncertainOrder = params.nextState === 'RECONCILIATION_REQUIRED';

    return { ok: true, record: { ...rec, history: [...rec.history] } };
  }

  private pushDiagnostic(event: Omit<TriggerDiagnosticEvent, 'id'>): void {
    const entry: TriggerDiagnosticEvent = {
      id: `td-${event.mode.toLowerCase()}-${event.timestampMs}-${Math.random().toString(36).slice(2, 7)}`,
      ...event,
    };
    this.diagnostics.push(entry);
    // Keep separate bounded caps for PAPER and LIVE so high volume in one mode never evicts the other
    const paper = this.diagnostics.filter((d) => d.mode === 'PAPER');
    const live = this.diagnostics.filter((d) => d.mode === 'LIVE');
    if (paper.length > MAX_DIAGNOSTICS_PER_MODE || live.length > MAX_DIAGNOSTICS_PER_MODE) {
      this.diagnostics = [
        ...paper.slice(-MAX_DIAGNOSTICS_PER_MODE),
        ...live.slice(-MAX_DIAGNOSTICS_PER_MODE),
      ].sort((a, b) => a.timestampMs - b.timestampMs);
    }
  }

  /**
   * Central Trigger Validation entrypoint.
   * Evaluates every Part 3 safety rule against the already-approved TI signal.
   */
  public validate(req: TriggerValidationRequest): TriggerValidationDecision {
    const nowMs = req.nowMs ?? Date.now();
    const mode: TriggerTradingMode = req.mode === 'LIVE' ? 'LIVE' : 'PAPER';
    const symbol = normalizeTriggerSymbol(req.symbol);
    const strategyId = req.signalStrategy;
    const executionId = buildTriggerExecutionIdentity({
      mode,
      symbol,
      strategyId,
      signalId: req.signalId,
      setupId: req.setupId,
    });
    const rec = this.ensurePairState(mode, symbol, strategyId, nowMs);

    const finalize = (
      decision: TriggerDecisionStatus,
      reasonCode: TriggerReasonCode,
      reason: string,
      targetState: TriggerLifecycleState,
      details: Record<string, unknown> = {}
    ): TriggerValidationDecision => {
      // Never clobber MANAGING / RECONCILIATION_REQUIRED / ORDER_SUBMITTED when rejecting a new candidate
      const shouldPreserveActiveState =
        decision !== 'APPROVED' &&
        (rec.state === 'MANAGING' || rec.state === 'RECONCILIATION_REQUIRED' || rec.state === 'ORDER_SUBMITTED');

      let resultingState: TriggerLifecycleState = rec.state;
      if (!shouldPreserveActiveState) {
        const moved = this.transitionState({
          mode,
          symbol,
          strategyId,
          nextState: targetState,
          reasonCode,
          note: reason,
          signalId: req.signalId,
          setupId: req.setupId,
          executionId,
          direction: req.direction,
          approvedSizeContracts: decision === 'APPROVED' ? req.safety.approvedSizeContracts : null,
          nowMs,
        });
        resultingState = moved.record.state;
      }

      if (decision === 'APPROVED') {
        this.executedIds.set(executionId, { mode, status: resultingState, timestampMs: nowMs });
        if (this.executedIds.size > MAX_EXECUTED_IDS) {
          const oldest = Array.from(this.executedIds.entries()).sort((a, b) => a[1].timestampMs - b[1].timestampMs);
          for (const [k] of oldest.slice(0, this.executedIds.size - MAX_EXECUTED_IDS)) {
            this.executedIds.delete(k);
          }
        }
      }

      this.pushDiagnostic({
        mode,
        symbol,
        strategyId,
        signalId: req.signalId,
        setupId: req.setupId,
        executionId,
        decision,
        reasonCode,
        reason,
        triggerState: resultingState,
        timestampMs: nowMs,
        details,
      });

      return {
        decision,
        reasonCode,
        reason,
        mode,
        symbol,
        strategyId,
        signalId: req.signalId,
        setupId: req.setupId,
        executionId,
        approvedSizeContracts: decision === 'APPROVED' ? req.safety.approvedSizeContracts : null,
        triggerState: resultingState,
        timestampMs: nowMs,
        details,
      };
    };

    // 1. Critical Paper/Live Execution Endpoint Safety Rule
    if (mode === 'PAPER' && req.safety.targetEndpointMode === 'LIVE') {
      return finalize(
        'REJECTED',
        'REJECTED_RISK_LIMIT',
        'CRITICAL ISOLATION BLOCK: Paper execution attempted to target LIVE order endpoint',
        'REJECTED',
        { targetEndpointMode: req.safety.targetEndpointMode }
      );
    }
    if (mode === 'LIVE' && req.safety.liveAuthorized === false) {
      return finalize(
        'REJECTED',
        'REJECTED_RISK_LIMIT',
        'LIVE execution blocked: explicit Live Mode authorization required',
        'REJECTED',
        { liveAuthorized: false }
      );
    }

    // 2. Kill switch & daily loss cap
    if (req.safety.killSwitchActive) {
      return finalize('REJECTED', 'REJECTED_RISK_LIMIT', `${mode} Kill Switch active`, 'REJECTED', { killSwitchActive: true });
    }
    if (req.safety.dailyLossLimitHit) {
      return finalize('REJECTED', 'REJECTED_RISK_LIMIT', `${mode} daily loss limit reached`, 'REJECTED', { dailyLossLimitHit: true });
    }

    // 3. Uncertain order / reconciliation lock — NEVER resubmit blindly
    if (rec.state === 'RECONCILIATION_REQUIRED' || rec.uncertainOrder) {
      return finalize(
        'REJECTED',
        'RECONCILIATION_REQUIRED',
        `Execution locked: uncertain order requires exchange reconciliation before retrying (${mode} ${symbol})`,
        'RECONCILIATION_REQUIRED',
        { priorExecutionId: rec.executionId }
      );
    }

    // 4. Signal freshness & expiry
    const maxTtl = req.maxSignalTtlMs ?? 300_000;
    if (
      req.confirmationStatus === 'EXPIRED' ||
      nowMs > req.signalExpiresAtMs ||
      (req.signalTimestampMs > 0 && nowMs - req.signalTimestampMs > maxTtl)
    ) {
      return finalize('EXPIRED', 'EXPIRED_SIGNAL', `Signal expired (TTL ${Math.round(maxTtl / 1000)}s exceeded)`, 'EXPIRED', {
        signalTimestampMs: req.signalTimestampMs,
        signalExpiresAtMs: req.signalExpiresAtMs,
      });
    }

    // 5. Strategy eligibility / regime-change cancellation
    if (req.signalStrategy !== req.selectedStrategy) {
      return finalize(
        'CANCELLED',
        'CANCELLED_REGIME_CHANGE',
        `Cancelled: regime switched to ${req.selectedStrategy} (signal belonged to ${req.signalStrategy})`,
        'CANCELLED',
        { selectedStrategy: req.selectedStrategy, signalStrategy: req.signalStrategy }
      );
    }

    // 6. Duplicate execution identity protection (idempotency across WS, candles, refreshes, workers)
    if (this.executedIds.has(executionId)) {
      if (mode === 'LIVE') this.duplicateBlocksByMode.LIVE += 1;
      else this.duplicateBlocksByMode.PAPER += 1;
      return finalize(
        'REJECTED',
        'REJECTED_DUPLICATE_SIGNAL',
        `Duplicate execution blocked for identity ${executionId}`,
        EXCEPTION_STATES.has(rec.state) ? rec.state : 'REJECTED',
        { duplicateOf: executionId }
      );
    }

    // 7. In-flight order lock (never allow overlapping submissions on same mode::pair)
    if (rec.state === 'TRIGGERED' || rec.state === 'ORDER_SUBMITTED') {
      if (mode === 'LIVE') this.duplicateBlocksByMode.LIVE += 1;
      else this.duplicateBlocksByMode.PAPER += 1;
      return finalize(
        'REJECTED',
        'REJECTED_DUPLICATE_SIGNAL',
        `In-flight trigger already active for ${mode} ${symbol} (${rec.state})`,
        rec.state,
        { activeState: rec.state }
      );
    }

    // 8. Market-data freshness
    const maxDataAge = req.safety.maxMarketDataAgeMs ?? 15_000;
    if (!Number.isFinite(req.safety.marketDataAgeMs) || req.safety.marketDataAgeMs < 0 || req.safety.marketDataAgeMs > maxDataAge) {
      return finalize(
        'REJECTED',
        'REJECTED_STALE_DATA',
        `Market data stale (${Math.round(req.safety.marketDataAgeMs)}ms > ${maxDataAge}ms)`,
        'REJECTED',
        { marketDataAgeMs: req.safety.marketDataAgeMs, maxMarketDataAgeMs: maxDataAge }
      );
    }

    // 9. Per-mode + per-pair + per-strategy cooldown
    const cooldownUntil = this.getCooldownUntilMs(mode, symbol, strategyId, nowMs);
    if (cooldownUntil > 0) {
      const remSec = Math.ceil((cooldownUntil - nowMs) / 1000);
      return finalize(
        'REJECTED',
        'BLOCKED_COOLDOWN',
        `${strategyId} cooldown active on ${mode} ${symbol} (${remSec}s left)`,
        'COOLDOWN',
        { cooldownUntilMs: cooldownUntil, remainingSec: remSec }
      );
    }

    // 10. Existing position restrictions (preserve ownership; block unauthorized conflicting entries)
    if (req.hasOpenPositionOnSymbol && req.allowAdditionalEntryWithOpenPosition !== true) {
      return finalize(
        'REJECTED',
        'REJECTED_EXISTING_POSITION',
        `Existing open position on ${mode} ${symbol} (owner: ${req.openPositionOwnerStrategy || 'UNKNOWN'}) — preserved without reversal`,
        'REJECTED',
        { openPositionOwnerStrategy: req.openPositionOwnerStrategy || null }
      );
    }
    if (req.safety.hasPendingOrderForSymbol) {
      return finalize(
        'REJECTED',
        'REJECTED_EXISTING_POSITION',
        `Pending order already open on ${mode} ${symbol}`,
        'REJECTED',
        { hasPendingOrderForSymbol: true }
      );
    }

    // 11. Setup validity & confirmation status
    if (!req.setupValid || req.confirmationStatus === 'INVALIDATED' || (req.direction !== 'LONG' && req.direction !== 'SHORT')) {
      return finalize(
        'REJECTED',
        'REJECTED_INVALID_SETUP',
        req.confirmationStatus === 'INVALIDATED'
          ? 'Setup invalidated prior to execution'
          : 'No valid confirmed setup / trade direction',
        'REJECTED',
        { setupValid: req.setupValid, confirmationStatus: req.confirmationStatus, direction: req.direction }
      );
    }
    if (req.confirmationStatus === 'PENDING') {
      if (rec.state === 'IDLE') {
        this.transitionState({ mode, symbol, strategyId, nextState: 'SETUP_DETECTED', note: 'Setup detected (pending confirm)', nowMs });
      }
      return finalize(
        'PENDING_CONFIRMATION',
        'PENDING_CONFIRMATION',
        `Awaiting entry confirmation for ${strategyId} on ${symbol}`,
        'CONFIRMING',
        { direction: req.direction }
      );
    }

    // 12. Trading Intelligence confidence threshold (reusing existing TI score)
    const minConf = req.minConfidence ?? 60;
    if (!Number.isFinite(req.confidence) || req.confidence < minConf) {
      return finalize(
        'REJECTED',
        'REJECTED_LOW_CONFIDENCE',
        `TI confidence ${Math.round(req.confidence || 0)} below minimum ${minConf}`,
        'REJECTED',
        { confidence: req.confidence, minConfidence: minConf }
      );
    }

    // 13. Exchange execution readiness & Development 7 Market Condition Protection
    const mcCheck = evaluateMarketConditionProtection({
      symbol,
      strategyId,
      marketDataAgeMs: req.safety.marketDataAgeMs,
      exchangeConnected: req.safety.exchangeConnected,
      spreadPct: req.safety.spreadPct,
      liquidityOk: req.safety.liquidityOk,
      expectedSlippagePct: req.safety.expectedSlippagePct,
      volatilityPct: req.safety.volatilityPct,
      marketDataGapDetected: req.safety.marketDataGapDetected,
      limitsOverride: {
        maxSpreadPct: req.safety.maxSpreadPct,
        maxSlippagePct: req.safety.maxSlippagePct,
        maxVolatilityPct: req.safety.maxVolatilityPct,
        maxMarketDataAgeMs: req.safety.maxMarketDataAgeMs,
      },
    });
    if (!mcCheck.allowed) {
      return finalize(
        'REJECTED',
        mcCheck.reasonCode,
        mcCheck.reason,
        mcCheck.reasonCode === 'EXECUTION_FAILED' ? 'EXECUTION_FAILED' : 'REJECTED',
        {
          spreadPct: req.safety.spreadPct,
          expectedSlippagePct: req.safety.expectedSlippagePct,
          volatilityPct: req.safety.volatilityPct,
          limits: mcCheck.limits,
        }
      );
    }
    if (!req.tiApproved || !req.safety.tiRiskApproved) {
      return finalize(
        'REJECTED',
        'REJECTED_RISK_LIMIT',
        'Trading Intelligence risk validation not approved',
        'REJECTED',
        { tiApproved: req.tiApproved, tiRiskApproved: req.safety.tiRiskApproved }
      );
    }
    if (req.safety.maxExposureReached) {
      return finalize('REJECTED', 'REJECTED_RISK_LIMIT', 'Maximum permitted exposure reached', 'REJECTED', {
        maxExposureReached: true,
      });
    }
    if (req.safety.availableMarginUsd < req.safety.requiredMarginUsd) {
      return finalize(
        'REJECTED',
        'REJECTED_RISK_LIMIT',
        `Insufficient margin ($${req.safety.availableMarginUsd.toFixed(2)} < $${req.safety.requiredMarginUsd.toFixed(2)})`,
        'REJECTED',
        { availableMarginUsd: req.safety.availableMarginUsd, requiredMarginUsd: req.safety.requiredMarginUsd }
      );
    }
    const minOrder = req.safety.minOrderContracts ?? 1;
    if (!Number.isFinite(req.safety.approvedSizeContracts) || req.safety.approvedSizeContracts < minOrder) {
      return finalize(
        'REJECTED',
        'REJECTED_RISK_LIMIT',
        `TI-approved size ${req.safety.approvedSizeContracts} below exchange minimum ${minOrder}`,
        'REJECTED',
        { approvedSizeContracts: req.safety.approvedSizeContracts, minOrderContracts: minOrder }
      );
    }

    // Walk lifecycle atomically to READY -> RISK_VALIDATION -> TRIGGERED
    if (rec.state === 'IDLE') {
      this.transitionState({ mode, symbol, strategyId, nextState: 'SETUP_DETECTED', note: 'Setup detected', nowMs });
    }
    if (rec.state === 'REGIME_SELECTED') {
      this.transitionState({ mode, symbol, strategyId, nextState: 'SETUP_DETECTED', note: 'Setup detected', nowMs });
    }
    if (rec.state === 'SETUP_DETECTED' || rec.state === 'CONFIRMING') {
      this.transitionState({ mode, symbol, strategyId, nextState: 'READY', note: 'Setup confirmed', nowMs });
    }
    if (rec.state === 'READY') {
      this.transitionState({ mode, symbol, strategyId, nextState: 'RISK_VALIDATION', note: 'Risk checks passed', nowMs });
    }
    if (IN_FLIGHT_OR_LOCKED_STATES.has(rec.state)) {
      return finalize('REJECTED', 'REJECTED_DUPLICATE_SIGNAL', `State locked (${rec.state})`, rec.state);
    }
    return finalize(
      'APPROVED',
      'APPROVED',
      `Approved for ${mode} execution (${strategyId} ${req.direction} · ${req.safety.approvedSizeContracts} cts)`,
      'TRIGGERED',
      { approvedSizeContracts: req.safety.approvedSizeContracts, confidence: req.confidence }
    );
  }

  /**
   * Records order submission / fill / failure / uncertain timeout outcome safely.
   * Uncertain outcomes enter RECONCILIATION_REQUIRED and block blind retries.
   */
  public recordExecutionOutcome(input: ExecutionOutcomeInput): TriggerStateRecord {
    const nowMs = input.nowMs ?? Date.now();
    const mode: TriggerTradingMode = input.mode === 'LIVE' ? 'LIVE' : 'PAPER';
    const symbol = normalizeTriggerSymbol(input.symbol);
    let nextState: TriggerLifecycleState = 'ORDER_SUBMITTED';
    let reasonCode: TriggerReasonCode = 'APPROVED';
    let note = input.reason || `Execution outcome: ${input.outcome}`;

    if (input.outcome === 'SUBMITTED') {
      nextState = 'ORDER_SUBMITTED';
      reasonCode = 'APPROVED';
    } else if (input.outcome === 'MANAGING') {
      nextState = 'MANAGING';
      reasonCode = 'APPROVED';
    } else if (input.outcome === 'CLOSED') {
      nextState = 'COOLDOWN';
      reasonCode = 'BLOCKED_COOLDOWN';
      if (input.applyCooldown !== false) {
        this.startCooldown({ mode, symbol, strategyId: input.strategyId, nowMs, reason: input.reason || 'Post-trade cooldown' });
      }
    } else if (input.outcome === 'FAILED') {
      nextState = 'EXECUTION_FAILED';
      reasonCode = 'EXECUTION_FAILED';
      note = input.error || note;
    } else {
      nextState = 'RECONCILIATION_REQUIRED';
      reasonCode = 'RECONCILIATION_REQUIRED';
      note = input.error || 'Order status uncertain — reconcile with exchange before retry';
    }

    const res = this.transitionState({
      mode,
      symbol,
      strategyId: input.strategyId,
      nextState,
      reasonCode,
      note,
      signalId: input.signalId,
      setupId: input.setupId,
      executionId: input.executionId,
      exchangeOrderId: input.exchangeOrderId ?? undefined,
      lastError: input.error ?? null,
      nowMs,
    });

    const existingExec = this.executedIds.get(input.executionId);
    if (existingExec) {
      this.executedIds.set(input.executionId, { mode, status: res.record.state, timestampMs: nowMs });
    }

    this.pushDiagnostic({
      mode,
      symbol,
      strategyId: input.strategyId,
      signalId: input.signalId,
      setupId: input.setupId,
      executionId: input.executionId,
      decision: 'EXECUTION_OUTCOME',
      reasonCode,
      reason: note,
      triggerState: res.record.state,
      timestampMs: nowMs,
      details: { exchangeOrderId: input.exchangeOrderId || null, error: input.error || null },
    });

    return res.record;
  }

  /**
   * Explicitly resolves a RECONCILIATION_REQUIRED state once exchange order status is known.
   */
  public reconcileUncertainTrigger(params: {
    mode: TriggerTradingMode;
    symbol: string;
    strategyId: StrategyContextId;
    resolvedStatus: 'ACCEPTED_OPEN' | 'NOT_ACCEPTED' | 'CANCELLED';
    exchangeOrderId?: string | null;
    note?: string;
    nowMs?: number;
  }): { ok: boolean; record: TriggerStateRecord; error?: string } {
    const nowMs = params.nowMs ?? Date.now();
    const mode: TriggerTradingMode = params.mode === 'LIVE' ? 'LIVE' : 'PAPER';
    const symbol = normalizeTriggerSymbol(params.symbol);
    const rec = this.ensurePairState(mode, symbol, params.strategyId, nowMs);
    const target: TriggerLifecycleState =
      params.resolvedStatus === 'ACCEPTED_OPEN'
        ? 'MANAGING'
        : params.resolvedStatus === 'CANCELLED'
        ? 'CANCELLED'
        : 'EXECUTION_FAILED';

    const moved = this.transitionState({
      mode,
      symbol,
      strategyId: params.strategyId,
      nextState: target,
      reasonCode: params.resolvedStatus === 'ACCEPTED_OPEN' ? 'APPROVED' : 'EXECUTION_FAILED',
      note: params.note || `Reconciled as ${params.resolvedStatus}`,
      exchangeOrderId: params.exchangeOrderId ?? rec.exchangeOrderId,
      lastError: params.resolvedStatus === 'ACCEPTED_OPEN' ? null : params.note || null,
      nowMs,
    });
    if (moved.ok && params.resolvedStatus === 'NOT_ACCEPTED' && rec.executionId) {
      // Only allow fresh retry once reconciliation proves the exchange NEVER accepted the order
      this.executedIds.delete(rec.executionId);
    }
    if (moved.ok) {
      this.pushDiagnostic({
        mode,
        symbol,
        strategyId: params.strategyId,
        signalId: rec.signalId,
        setupId: rec.setupId,
        executionId: rec.executionId,
        decision: 'RECONCILED',
        reasonCode: params.resolvedStatus === 'ACCEPTED_OPEN' ? 'APPROVED' : 'EXECUTION_FAILED',
        reason: params.note || `Reconciled uncertain order as ${params.resolvedStatus}`,
        triggerState: moved.record.state,
        timestampMs: nowMs,
      });
    }
    return moved;
  }

  /**
   * Serializes complete state for durable persistence across restarts & UI refreshes.
   */
  public toSnapshot(nowMs: number = Date.now()): TriggerValidatorPersistedSnapshot {
    return {
      version: 1,
      pairStates: Array.from(this.pairStates.values()),
      executedIds: Array.from(this.executedIds.entries()).map(([executionId, v]) => ({
        executionId,
        ...v,
      })),
      cooldowns: Array.from(this.cooldowns.entries())
        .filter(([, v]) => v.untilMs > nowMs)
        .map(([key, v]) => ({ key, ...v })),
      diagnostics: this.diagnostics.slice(-MAX_DIAGNOSTICS_PER_MODE * 2),
      duplicateBlocksByMode: { ...this.duplicateBlocksByMode },
      updatedAtMs: nowMs,
    };
  }

  /**
   * Restores state from disk. Any record interrupted mid-flight (TRIGGERED or ORDER_SUBMITTED)
   * is automatically promoted to RECONCILIATION_REQUIRED so restart recovery never resubmits blindly.
   */
  public hydrateFromSnapshot(snapshot: Partial<TriggerValidatorPersistedSnapshot> | null | undefined, nowMs: number = Date.now()): number {
    if (!snapshot || typeof snapshot !== 'object') return 0;
    let promotedCount = 0;

    this.pairStates.clear();
    if (Array.isArray(snapshot.pairStates)) {
      for (const raw of snapshot.pairStates) {
        if (!raw || !raw.symbol) continue;
        const mode: TriggerTradingMode = raw.mode === 'LIVE' ? 'LIVE' : 'PAPER';
        const key = makeModePairKey(mode, raw.symbol);
        const cloned: TriggerStateRecord = {
          ...raw,
          mode,
          symbol: normalizeTriggerSymbol(raw.symbol),
          history: Array.isArray(raw.history) ? raw.history.slice(-MAX_HISTORY_PER_PAIR) : [],
        };
        if (cloned.state === 'TRIGGERED' || cloned.state === 'ORDER_SUBMITTED') {
          promotedCount += 1;
          cloned.state = 'RECONCILIATION_REQUIRED';
          cloned.uncertainOrder = true;
          cloned.lastReasonCode = 'RECONCILIATION_REQUIRED';
          cloned.lastReason = 'Restart recovery: pending execution promoted to RECONCILIATION_REQUIRED';
          cloned.updatedAtMs = nowMs;
          cloned.history.push({
            from: raw.state,
            to: 'RECONCILIATION_REQUIRED',
            reasonCode: 'RECONCILIATION_REQUIRED',
            note: 'Restart recovery requires reconciliation before retry',
            timestampMs: nowMs,
          });
        }
        this.pairStates.set(key, cloned);
      }
    }

    this.executedIds.clear();
    if (Array.isArray(snapshot.executedIds)) {
      for (const e of snapshot.executedIds) {
        if (e?.executionId) {
          this.executedIds.set(e.executionId, {
            mode: e.mode === 'LIVE' ? 'LIVE' : 'PAPER',
            status: e.status,
            timestampMs: e.timestampMs || nowMs,
          });
        }
      }
    }

    this.cooldowns.clear();
    if (Array.isArray(snapshot.cooldowns)) {
      for (const c of snapshot.cooldowns) {
        if (c?.key && c.untilMs > nowMs) {
          this.cooldowns.set(c.key, {
            mode: c.mode === 'LIVE' ? 'LIVE' : 'PAPER',
            symbol: normalizeTriggerSymbol(c.symbol),
            strategyId: c.strategyId,
            untilMs: c.untilMs,
            reason: c.reason || 'Persisted cooldown',
          });
        }
      }
    }

    this.diagnostics = Array.isArray(snapshot.diagnostics) ? snapshot.diagnostics : [];
    this.duplicateBlocksByMode = {
      PAPER: Number(snapshot.duplicateBlocksByMode?.PAPER || 0),
      LIVE: Number(snapshot.duplicateBlocksByMode?.LIVE || 0),
    };
    return promotedCount;
  }
}

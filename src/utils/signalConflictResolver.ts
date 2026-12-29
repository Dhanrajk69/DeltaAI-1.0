import type { StrategyContextId } from './strategyContext';

/**
 * Development 3 — Intelligent Signal Conflict Resolver
 * Enforces AUTO REGIME priority, prevents unintended simultaneous/conflicting entries,
 * and prohibits automatic reversals solely due to strategy switching.
 */

export const AUTO_REGIME_STRATEGY_PRIORITY: ReadonlyArray<StrategyContextId> = [
  'SMC_FVG_SWEEP',
  'UNIFIED_MTF_PULLBACK',
  'CAMARILLA_SNAPBACK_25',
  'EMA_9_21_MOMENTUM_5M',
];

export type SignalConflictCode =
  | 'CLEAR'
  | 'BLOCK_NON_SELECTED_STRATEGY'
  | 'BLOCK_DUPLICATE_SIGNAL'
  | 'BLOCK_PENDING_ORDER'
  | 'BLOCK_EXISTING_POSITION'
  | 'BLOCK_NO_AUTO_REVERSAL'
  | 'BLOCK_EXPOSURE_LIMIT'
  | 'BLOCK_TI_NOT_APPROVED';

export interface SignalConflictCheckInput {
  mode: 'PAPER' | 'LIVE';
  symbol: string;
  autoRegimeEnabled: boolean;
  selectedStrategy: StrategyContextId;
  signalStrategy: StrategyContextId;
  signalId: string;
  signalDirection: 'LONG' | 'SHORT';
  hasPendingOrder: boolean;
  recentSignalIds?: ReadonlySet<string> | ReadonlyArray<string>;
  existingPosition?: {
    side: 'LONG' | 'SHORT';
    ownerStrategy: StrategyContextId;
    notionalUsd: number;
  } | null;
  proposedNotionalUsd?: number;
  maxPairExposureUsd?: number | null;
  tiApproved: boolean;
  riskApproved: boolean;
  explicitReversalPermitted?: boolean;
}

export interface SignalConflictResolution {
  allowed: boolean;
  code: SignalConflictCode;
  action: 'ALLOW_ENTRY' | 'PRESERVE_EXISTING_POSITION' | 'REJECT_CONFLICT';
  ownerStrategyPreserved: StrategyContextId | null;
  autoReversalPrevented: boolean;
  reason: string;
}

export function getStrategyPriorityRank(strategy: StrategyContextId): number {
  const idx = AUTO_REGIME_STRATEGY_PRIORITY.indexOf(strategy);
  return idx >= 0 ? idx + 1 : 99;
}

export function resolveSignalConflict(input: SignalConflictCheckInput): SignalConflictResolution {
  const symbol = String(input.symbol || 'BTCUSD').toUpperCase();
  const recentSet =
    input.recentSignalIds instanceof Set
      ? input.recentSignalIds
      : new Set(input.recentSignalIds || []);

  // 1. Only the currently selected strategy may initiate a new AUTO REGIME entry
  if (input.autoRegimeEnabled && input.signalStrategy !== input.selectedStrategy) {
    return {
      allowed: false,
      code: 'BLOCK_NON_SELECTED_STRATEGY',
      action: input.existingPosition ? 'PRESERVE_EXISTING_POSITION' : 'REJECT_CONFLICT',
      ownerStrategyPreserved: input.existingPosition?.ownerStrategy ?? null,
      autoReversalPrevented: false,
      reason: `AUTO REGIME selected ${input.selectedStrategy} (P${getStrategyPriorityRank(input.selectedStrategy)}); ignored entry from ${input.signalStrategy} (P${getStrategyPriorityRank(input.signalStrategy)}) on ${input.mode} ${symbol}`,
    };
  }

  // 2. Repeated/duplicate signal check
  if (input.signalId && recentSet.has(input.signalId)) {
    return {
      allowed: false,
      code: 'BLOCK_DUPLICATE_SIGNAL',
      action: input.existingPosition ? 'PRESERVE_EXISTING_POSITION' : 'REJECT_CONFLICT',
      ownerStrategyPreserved: input.existingPosition?.ownerStrategy ?? null,
      autoReversalPrevented: false,
      reason: `Duplicate signal ${input.signalId} already processed on ${input.mode} ${symbol}`,
    };
  }

  // 3. Pending order conflict check
  if (input.hasPendingOrder) {
    return {
      allowed: false,
      code: 'BLOCK_PENDING_ORDER',
      action: input.existingPosition ? 'PRESERVE_EXISTING_POSITION' : 'REJECT_CONFLICT',
      ownerStrategyPreserved: input.existingPosition?.ownerStrategy ?? null,
      autoReversalPrevented: false,
      reason: `Pending order already active on ${input.mode} ${symbol}`,
    };
  }

  // 4. Existing position & strategy ownership preservation (no automatic reversal on regime switch!)
  if (input.existingPosition) {
    const isOppositeDirection = input.existingPosition.side !== input.signalDirection;
    const isDifferentOwner = input.existingPosition.ownerStrategy !== input.signalStrategy;

    if (isOppositeDirection && !input.explicitReversalPermitted) {
      return {
        allowed: false,
        code: 'BLOCK_NO_AUTO_REVERSAL',
        action: 'PRESERVE_EXISTING_POSITION',
        ownerStrategyPreserved: input.existingPosition.ownerStrategy,
        autoReversalPrevented: true,
        reason: isDifferentOwner
          ? `No auto-reversal: ${input.existingPosition.ownerStrategy} ${input.existingPosition.side} on ${input.mode} ${symbol} preserved despite ${input.signalStrategy} ${input.signalDirection}`
          : `Opposite signal ${input.signalDirection} blocked while ${input.existingPosition.ownerStrategy} ${input.existingPosition.side} is open on ${input.mode} ${symbol}`,
      };
    }

    if (!isOppositeDirection || !input.explicitReversalPermitted) {
      return {
        allowed: false,
        code: 'BLOCK_EXISTING_POSITION',
        action: 'PRESERVE_EXISTING_POSITION',
        ownerStrategyPreserved: input.existingPosition.ownerStrategy,
        autoReversalPrevented: false,
        reason: `Existing position (${input.existingPosition.ownerStrategy} ${input.existingPosition.side}) remains managed by its original strategy on ${input.mode} ${symbol}`,
      };
    }
  }

  // 5. Trading Intelligence & risk approval required before entry/explicit reversal
  if (!input.tiApproved || !input.riskApproved) {
    return {
      allowed: false,
      code: 'BLOCK_TI_NOT_APPROVED',
      action: input.existingPosition ? 'PRESERVE_EXISTING_POSITION' : 'REJECT_CONFLICT',
      ownerStrategyPreserved: input.existingPosition?.ownerStrategy ?? null,
      autoReversalPrevented: Boolean(input.existingPosition),
      reason: `Entry blocked on ${input.mode} ${symbol}: Trading Intelligence or risk approval missing`,
    };
  }

  // 6. Pair-level maximum exposure check
  const currentExposure = Number(input.existingPosition?.notionalUsd || 0);
  const proposedExposure = Number(input.proposedNotionalUsd || 0);
  const maxExposure =
    typeof input.maxPairExposureUsd === 'number' && Number.isFinite(input.maxPairExposureUsd) && input.maxPairExposureUsd > 0
      ? input.maxPairExposureUsd
      : null;

  if (maxExposure !== null && currentExposure + proposedExposure > maxExposure) {
    return {
      allowed: false,
      code: 'BLOCK_EXPOSURE_LIMIT',
      action: input.existingPosition ? 'PRESERVE_EXISTING_POSITION' : 'REJECT_CONFLICT',
      ownerStrategyPreserved: input.existingPosition?.ownerStrategy ?? null,
      autoReversalPrevented: false,
      reason: `Pair exposure $${(currentExposure + proposedExposure).toFixed(2)} exceeds limit $${maxExposure.toFixed(2)} on ${input.mode} ${symbol}`,
    };
  }

  return {
    allowed: true,
    code: 'CLEAR',
    action: 'ALLOW_ENTRY',
    ownerStrategyPreserved: null,
    autoReversalPrevented: false,
    reason: `Authorized ${input.signalStrategy} ${input.signalDirection} on ${input.mode} ${symbol}`,
  };
}

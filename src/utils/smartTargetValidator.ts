import {
  DELTA_GST_RATE,
  DELTA_MAKER_FEE_RATE,
  DELTA_TAKER_FEE_RATE,
  computeAutoRiskMarginContracts,
  computePairCoinQty,
  getPairSpec,
  type AutoRiskMarginContractsResult,
} from './pairSpecs';
import {
  DEFAULT_ESTIMATED_SLIPPAGE_PCT,
  roundPriceToTickSize,
} from './profitLadderMath';
import {
  computeTargetPriceForNetProfit,
  computeStrategyTargetLadderLevels,
  resolveStrategyTargetUsd,
  type ProfitLadderSide,
} from './profitLadder';
import type { StrategyTargetsConfig } from '../types';

/**
 * Unified Smart Target Validation Layer for all 4 DeltaAI strategies:
 * - MICRO_15 ($15 MICRO)
 * - SNAP_25  ($25 SNAP)
 * - SWING_50 ($50 SWING)
 * - SMC_FVG  (SMC FVG)
 *
 * Reuses `pairSpecs.ts` and `profitLadder.ts` directly — zero duplicated P&L math.
 * Advisory / validation layer only: never alters USD targets, leverage, or
 * Trading Intelligence position sizing.
 */

export type SmartTargetStrategyKey = 'MICRO_15' | 'SNAP_25' | 'SWING_50' | 'SMC_FVG';

export type TargetFeasibilityStatus = 'FEASIBLE' | 'EXTENDED' | 'INFEASIBLE';

export type TargetFeasibilityLabel = 'PASSED' | 'EXTENDED' | 'FAILED';

export type TargetFeasibilityAction =
  | 'ALLOW TRADE'
  | 'ALLOW WITH CAUTION'
  | 'SKIP TRADE';

export interface StrategyFeasibilityRule {
  key: SmartTargetStrategyKey;
  displayLabel: string;
  ladderStrategyType:
    | 'PERP_MICRO_15'
    | 'PERP_CAMARILLA_25'
    | 'PERP_STANDARD_50'
    | 'PERP_SMC_FVG_SWEEP';
  defaultTargetUsd: number;
  /** Maximum target / ATR ratio considered comfortably FEASIBLE. */
  feasibleMaxAtrRatio: number;
  /** Maximum target / ATR ratio allowed with caution (EXTENDED); above = INFEASIBLE. */
  extendedMaxAtrRatio: number;
  /** Maximum target distance (% of entry) considered comfortably FEASIBLE. */
  feasibleMaxDistancePct: number;
  /** Maximum target distance (% of entry) allowed with caution (EXTENDED); above = INFEASIBLE. */
  extendedMaxDistancePct: number;
  /** Optional overshoot ratio against strategy anchor (mean-reversion or FVG/liquidity pool). */
  anchorExtendedRatio?: number;
  anchorInfeasibleRatio?: number;
  focusDescription: string;
}

export const SMART_TARGET_RULES: Record<SmartTargetStrategyKey, StrategyFeasibilityRule> = {
  MICRO_15: {
    key: 'MICRO_15',
    displayLabel: '$15 MICRO',
    ladderStrategyType: 'PERP_MICRO_15',
    defaultTargetUsd: 15,
    feasibleMaxAtrRatio: 2.5,
    extendedMaxAtrRatio: 3.5,
    feasibleMaxDistancePct: 1.2,
    extendedMaxDistancePct: 2.0,
    focusDescription: 'Short-range intraday target feasibility',
  },
  SNAP_25: {
    key: 'SNAP_25',
    displayLabel: '$25 PA SNIPER',
    ladderStrategyType: 'PERP_CAMARILLA_25',
    defaultTargetUsd: 25,
    feasibleMaxAtrRatio: 3.2,
    extendedMaxAtrRatio: 4.5,
    feasibleMaxDistancePct: 2.0,
    extendedMaxDistancePct: 3.2,
    anchorExtendedRatio: 1.5,
    anchorInfeasibleRatio: 2.2,
    focusDescription: '$25 PA SNIPER Pure Price Action target feasibility',
  },
  SWING_50: {
    key: 'SWING_50',
    displayLabel: '$50 SWING',
    ladderStrategyType: 'PERP_STANDARD_50',
    defaultTargetUsd: 50,
    feasibleMaxAtrRatio: 5.0,
    extendedMaxAtrRatio: 7.5,
    feasibleMaxDistancePct: 4.0,
    extendedMaxDistancePct: 6.5,
    focusDescription: 'Trend-supported swing target feasibility',
  },
  SMC_FVG: {
    key: 'SMC_FVG',
    displayLabel: 'SMC FVG',
    ladderStrategyType: 'PERP_SMC_FVG_SWEEP',
    defaultTargetUsd: 25,
    feasibleMaxAtrRatio: 4.5,
    extendedMaxAtrRatio: 6.5,
    feasibleMaxDistancePct: 3.5,
    extendedMaxDistancePct: 5.5,
    anchorExtendedRatio: 1.25,
    anchorInfeasibleRatio: 1.8,
    focusDescription: 'FVG & liquidity-pool target feasibility',
  },
};

export const SMART_TARGET_STRATEGY_ORDER: readonly SmartTargetStrategyKey[] = [
  'MICRO_15',
  'SNAP_25',
  'SWING_50',
  'SMC_FVG',
] as const;

export function resolveSmartTargetStrategyKey(
  strategyType?: string | null
): SmartTargetStrategyKey {
  const mode = String(strategyType || '').trim().toUpperCase();
  if (mode.includes('SMC') || mode.includes('FVG')) {
    return 'SMC_FVG';
  }
  if (mode.includes('PA_SNIPER') || mode.includes('PA SNIPER') || mode.includes('CAMARILLA') || mode.includes('SNAP') || mode.includes('25')) {
    return 'SNAP_25';
  }
  if (
    mode.includes('SWING') ||
    mode.includes('UNIFIED_MTF') ||
    mode.includes('STANDARD_50') ||
    mode.includes('TIER_50') ||
    mode.includes('MICRO_50') ||
    mode.includes('50')
  ) {
    return 'SWING_50';
  }
  return 'MICRO_15';
}

export interface SmartTargetMilestonesSummary {
  step0BreakEvenLock: number;
  tp1: number;
  tp2: number;
  tp3: number;
  tp4Runner: number;
  tp1NetUsd: number;
  tp2NetUsd: number;
  tp3NetUsd: number;
  tp4NetUsd: number;
  initialStopLoss: number;
  monotonicOrderValid: boolean;
  runnerProtected: boolean;
}

export interface SmartTargetValidationInput {
  strategyType?: string;
  symbol: string;
  side: ProfitLadderSide;
  mode: 'PAPER' | 'LIVE';
  entryPrice: number;
  contracts: number;
  /** Optional explicit USD target override; defaults to existing configured strategy target. */
  desiredNetProfitUsd?: number;
  strategyTargetsConfig?: Partial<StrategyTargetsConfig>;
  /** 5M (or active timeframe) ATR in quote price units. */
  atr?: number;
  /** Optional initial stop loss to verify SL < Entry < TP1 < TP2 < TP3 < TP4 (reversed for SHORT). */
  stopLoss?: number;
  initialStopLoss?: number;
  /** Optional strategy-specific structure references (read-only feasibility checks). */
  meanReversionAnchorPrice?: number;
  hasTrendSupport?: boolean;
  trendStrengthAdx?: number;
  fvgTargetPrice?: number;
  liquidityPoolPrice?: number;
  /** Optional fee / slippage overrides matching profitLadder.ts defaults. */
  isMakerEntry?: boolean;
  entryFeeRate?: number;
  exitFeeRate?: number;
  gstRate?: number;
  estimatedSlippagePct?: number;
  accruedFundingUsd?: number;
  estimatedFundingRate?: number;
  expectedFundingIntervals?: number;
  tickSize?: number;
  coinQty?: number;
  usdInrRate?: number;
}

export interface SmartTargetValidationResult {
  strategyKey: SmartTargetStrategyKey;
  strategyLabel: string;
  symbol: string;
  side: ProfitLadderSide;
  mode: 'PAPER' | 'LIVE';
  entryPrice: number;
  contracts: number;
  contractSize: number;
  coinQty: number;
  tickSize: number;
  targetProfitUsd: number;
  targetExitPrice: number;
  isUnreachablePrice: boolean;
  requiredMovementPoints: number;
  targetDistancePct: number;
  atr: number;
  targetAtrRatio: number | null;
  entryFeeUsd: number;
  exitFeeUsd: number;
  feesUsd: number;
  gstUsd: number;
  slippageUsd: number;
  fundingUsd: number;
  totalCostsUsd: number;
  expectedGrossAtTargetUsd: number;
  expectedNetAtTargetUsd: number;
  milestones: SmartTargetMilestonesSummary;
  runnerProtected: boolean;
  structureAnchorPrice: number | null;
  structureDistancePoints: number | null;
  structureOvershootRatio: number | null;
  status: TargetFeasibilityStatus;
  passed: boolean;
  feasibilityLabel: TargetFeasibilityLabel;
  reason: string;
  reasonCodes: string[];
  action: TargetFeasibilityAction;
  diagnosticsLines: string[];
}

function isPositiveFinite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function promoteWorstStatus(
  current: TargetFeasibilityStatus,
  next: TargetFeasibilityStatus
): TargetFeasibilityStatus {
  const rank: Record<TargetFeasibilityStatus, number> = {
    FEASIBLE: 0,
    EXTENDED: 1,
    INFEASIBLE: 2,
  };
  return rank[next] > rank[current] ? next : current;
}

/**
 * Evaluates whether a strategy's existing net-of-fees USD profit target is
 * realistically reachable given approved position sizing, Delta contract specs,
 * ATR volatility, and strategy-specific market structure.
 */
export function validateSmartTarget(
  input: SmartTargetValidationInput
): SmartTargetValidationResult {
  const strategyKey = resolveSmartTargetStrategyKey(input.strategyType);
  const rule = SMART_TARGET_RULES[strategyKey];
  const spec = getPairSpec(input.symbol);
  const isShort = input.side === 'SHORT';
  const mode: 'PAPER' | 'LIVE' = input.mode === 'LIVE' ? 'LIVE' : 'PAPER';

  const rawEntry = isPositiveFinite(input.entryPrice) ? input.entryPrice : 0;
  const tickSize = isPositiveFinite(input.tickSize) ? input.tickSize : spec.tickSize;
  const entryPrice = rawEntry > 0 ? roundPriceToTickSize(rawEntry, tickSize) : 0;
  const contracts = Math.max(1, Math.round(Number(input.contracts) || 1));
  const coinQty = isPositiveFinite(input.coinQty)
    ? input.coinQty
    : computePairCoinQty(contracts, spec.pair);

  const targetProfitUsd = resolveStrategyTargetUsd(
    rule.ladderStrategyType,
    input.desiredNetProfitUsd,
    input.strategyTargetsConfig
  );

  const entryFeeRate =
    typeof input.entryFeeRate === 'number' && input.entryFeeRate >= 0
      ? input.entryFeeRate
      : input.isMakerEntry === false
      ? DELTA_TAKER_FEE_RATE
      : DELTA_MAKER_FEE_RATE;
  const exitFeeRate =
    typeof input.exitFeeRate === 'number' && input.exitFeeRate >= 0
      ? input.exitFeeRate
      : DELTA_TAKER_FEE_RATE;
  const gstRate =
    typeof input.gstRate === 'number' && input.gstRate >= 0
      ? input.gstRate
      : DELTA_GST_RATE;
  const estimatedSlippagePct =
    typeof input.estimatedSlippagePct === 'number' && input.estimatedSlippagePct >= 0
      ? input.estimatedSlippagePct
      : DEFAULT_ESTIMATED_SLIPPAGE_PCT;

  const fundingUsdEstimate =
    typeof input.accruedFundingUsd === 'number' && Number.isFinite(input.accruedFundingUsd)
      ? input.accruedFundingUsd
      : entryPrice *
        coinQty *
        (input.estimatedFundingRate ?? 0) *
        (input.expectedFundingIntervals ?? 0);

  const breakevenOptions = {
    isMakerEntry: input.isMakerEntry,
    entryFeeRate,
    exitFeeRate,
    gstRate,
    estimatedSlippagePct,
    accruedFundingUsd: input.accruedFundingUsd,
    estimatedFundingRate: input.estimatedFundingRate,
    expectedFundingIntervals: input.expectedFundingIntervals,
  };

  // Detect mathematically unreachable SHORT target before profitLadder clamps to tickSize.
  const entryFeeBasePre = entryPrice * coinQty * entryFeeRate;
  const entryGstPre = entryFeeBasePre * gstRate;
  const exitCostRatePre = exitFeeRate * (1 + gstRate) + estimatedSlippagePct;
  const fixedEntryAndFundingPre = entryFeeBasePre + entryGstPre + fundingUsdEstimate;
  const shortNumerator =
    entryPrice * coinQty - fixedEntryAndFundingPre - targetProfitUsd;
  const shortUnclampedTarget =
    coinQty > 0 ? shortNumerator / Math.max(1e-9, coinQty * (1 + exitCostRatePre)) : 0;

  const targetCalc = computeTargetPriceForNetProfit({
    side: input.side,
    entryPrice: entryPrice > 0 ? entryPrice : 1,
    contracts,
    coinQty,
    symbol: spec.pair,
    tickSize,
    desiredNetProfitUsd: targetProfitUsd,
    ...breakevenOptions,
  });

  const isUnreachablePrice =
    entryPrice <= 0 ||
    (isShort
      ? shortNumerator <= 0 ||
        shortUnclampedTarget <= tickSize ||
        targetCalc.targetExitPrice <= tickSize ||
        targetCalc.targetExitPrice >= entryPrice
      : targetCalc.targetExitPrice <= entryPrice);

  const requiredMovementPoints =
    entryPrice > 0
      ? +Math.abs(targetCalc.targetExitPrice - entryPrice).toFixed(spec.decimals)
      : 0;
  const targetDistancePct =
    entryPrice > 0 ? +((requiredMovementPoints / entryPrice) * 100).toFixed(3) : 0;

  const atr = isPositiveFinite(input.atr) ? input.atr : 0;
  const targetAtrRatio =
    atr > 0 && requiredMovementPoints > 0
      ? +(requiredMovementPoints / atr).toFixed(2)
      : null;

  // Reuse profitLadder.ts for TP1/TP2/TP3/TP4 & stop-loss / runner ordering check.
  const ladder = computeStrategyTargetLadderLevels({
    side: input.side,
    entryPrice: entryPrice > 0 ? entryPrice : 1,
    contracts,
    strategyType: rule.ladderStrategyType,
    strategyTargetUsd: targetProfitUsd,
    usdInrRate: input.usdInrRate,
    symbol: spec.pair,
    tickSize,
    initialStopLoss: input.initialStopLoss,
    stopLoss: input.stopLoss,
    atr5m: atr > 0 ? atr : undefined,
    breakevenOptions,
  });

  const slValid = isShort
    ? ladder.initialStopLoss > entryPrice
    : ladder.initialStopLoss < entryPrice;
  const monotonicOrderValid =
    entryPrice > 0 &&
    !isUnreachablePrice &&
    (isShort
      ? entryPrice > ladder.tp1 &&
        ladder.tp1 > ladder.tp2 &&
        ladder.tp2 > ladder.tp3 &&
        ladder.tp3 >= ladder.tp4
      : entryPrice < ladder.tp1 &&
        ladder.tp1 < ladder.tp2 &&
        ladder.tp2 < ladder.tp3 &&
        ladder.tp3 <= ladder.tp4);

  // Runner is protected when STEP 04 locks full target floor below/above runner extension
  // and initial stop loss sits strictly on the risk side of entry.
  const runnerProtected = Boolean(
    slValid &&
      monotonicOrderValid &&
      (isShort ? ladder.tp4 <= ladder.tp3 : ladder.tp4 >= ladder.tp3)
  );

  let status: TargetFeasibilityStatus = 'FEASIBLE';
  const reasonCodes: string[] = [];
  const reasons: string[] = [];

  if (entryPrice <= 0) {
    status = promoteWorstStatus(status, 'INFEASIBLE');
    reasonCodes.push('INVALID_ENTRY_PRICE');
    reasons.push('Entry price unavailable or invalid.');
  } else if (isUnreachablePrice) {
    status = promoteWorstStatus(status, 'INFEASIBLE');
    reasonCodes.push(isShort ? 'SHORT_TARGET_BELOW_ZERO' : 'INVALID_TARGET_DIRECTION');
    reasons.push(
      isShort
        ? `$${targetProfitUsd.toFixed(2)} SHORT target requires price <= $${tickSize} with ${contracts} ct (${coinQty} ${spec.baseAsset}) — unreachable without impossible price drop.`
        : `Computed LONG target $${targetCalc.targetExitPrice} is not above entry $${entryPrice}.`
    );
  }

  // ATR ratio feasibility check (primary volatility-normalized check).
  if (!isUnreachablePrice && targetAtrRatio !== null) {
    if (targetAtrRatio > rule.extendedMaxAtrRatio) {
      status = promoteWorstStatus(status, 'INFEASIBLE');
      reasonCodes.push('TARGET_EXCEEDS_MAX_ATR');
      reasons.push(
        `Required move (${targetAtrRatio.toFixed(2)}× ATR) exceeds ${rule.displayLabel} max limit of ${rule.extendedMaxAtrRatio.toFixed(1)}× ATR.`
      );
    } else if (targetAtrRatio > rule.feasibleMaxAtrRatio) {
      status = promoteWorstStatus(status, 'EXTENDED');
      reasonCodes.push('TARGET_EXTENDED_ATR');
      reasons.push(
        `Required move (${targetAtrRatio.toFixed(2)}× ATR) is extended beyond ${rule.feasibleMaxAtrRatio.toFixed(1)}× ATR comfort band.`
      );
    }
  }

  // Percentage distance feasibility check (protects when ATR is missing or tiny).
  if (!isUnreachablePrice) {
    if (targetDistancePct > rule.extendedMaxDistancePct) {
      status = promoteWorstStatus(status, 'INFEASIBLE');
      reasonCodes.push('TARGET_EXCEEDS_MAX_DISTANCE_PCT');
      reasons.push(
        `Target distance (${targetDistancePct.toFixed(2)}%) exceeds ${rule.displayLabel} max ${rule.extendedMaxDistancePct.toFixed(1)}% cap.`
      );
    } else if (targetDistancePct > rule.feasibleMaxDistancePct) {
      status = promoteWorstStatus(status, 'EXTENDED');
      reasonCodes.push('TARGET_EXTENDED_DISTANCE_PCT');
      reasons.push(
        `Target distance (${targetDistancePct.toFixed(2)}%) exceeds ${rule.feasibleMaxDistancePct.toFixed(1)}% comfort band.`
      );
    }
  }

  // Strategy-specific market structure checks (Phase 3).
  let structureAnchorPrice: number | null = null;
  let structureDistancePoints: number | null = null;
  let structureOvershootRatio: number | null = null;

  if (!isUnreachablePrice && strategyKey === 'SNAP_25') {
    const anchor = input.meanReversionAnchorPrice;
    if (isPositiveFinite(anchor)) {
      const aligned = isShort ? anchor < entryPrice : anchor > entryPrice;
      if (!aligned) {
        status = promoteWorstStatus(status, 'EXTENDED');
        reasonCodes.push('SNAP_ANCHOR_WRONG_SIDE');
        reasons.push(
          `Mean-reversion anchor ($${roundPriceToTickSize(anchor, tickSize)}) is not on the ${input.side} profit side of entry.`
        );
      } else {
        const roundedAnchor = roundPriceToTickSize(anchor, tickSize);
        structureAnchorPrice = roundedAnchor;
        structureDistancePoints = +Math.abs(roundedAnchor - entryPrice).toFixed(
          spec.decimals
        );
        structureOvershootRatio =
          structureDistancePoints > 0
            ? +(requiredMovementPoints / structureDistancePoints).toFixed(2)
            : null;
        if (
          structureOvershootRatio !== null &&
          rule.anchorInfeasibleRatio &&
          structureOvershootRatio > rule.anchorInfeasibleRatio
        ) {
          status = promoteWorstStatus(status, 'INFEASIBLE');
          reasonCodes.push('SNAP_EXCEEDS_MEAN_REVERSION');
          reasons.push(
            `Target requires ${structureOvershootRatio.toFixed(2)}× distance to mean-reversion anchor.`
          );
        } else if (
          structureOvershootRatio !== null &&
          rule.anchorExtendedRatio &&
          structureOvershootRatio > rule.anchorExtendedRatio
        ) {
          status = promoteWorstStatus(status, 'EXTENDED');
          reasonCodes.push('SNAP_EXTENDS_PAST_MEAN');
          reasons.push(
            `Target extends ${structureOvershootRatio.toFixed(2)}× beyond mean-reversion anchor.`
          );
        }
      }
    }
  } else if (!isUnreachablePrice && strategyKey === 'SWING_50') {
    if (input.hasTrendSupport === false) {
      status = promoteWorstStatus(status, 'EXTENDED');
      reasonCodes.push('SWING_NO_TREND_SUPPORT');
      reasons.push('Higher-timeframe trend support is not confirmed for swing target.');
    } else if (
      typeof input.trendStrengthAdx === 'number' &&
      Number.isFinite(input.trendStrengthAdx) &&
      input.trendStrengthAdx > 0 &&
      input.trendStrengthAdx < 18
    ) {
      status = promoteWorstStatus(status, 'EXTENDED');
      reasonCodes.push('SWING_WEAK_ADX');
      reasons.push(
        `ADX (${input.trendStrengthAdx.toFixed(1)}) is below swing expansion strength (18.0).`
      );
    }
  } else if (!isUnreachablePrice && strategyKey === 'SMC_FVG') {
    const candidateAnchor = isPositiveFinite(input.liquidityPoolPrice)
      ? input.liquidityPoolPrice
      : isPositiveFinite(input.fvgTargetPrice)
      ? input.fvgTargetPrice
      : 0;
    if (candidateAnchor > 0) {
      const aligned = isShort ? candidateAnchor < entryPrice : candidateAnchor > entryPrice;
      if (!aligned) {
        status = promoteWorstStatus(status, 'EXTENDED');
        reasonCodes.push('SMC_LIQUIDITY_WRONG_SIDE');
        reasons.push(
          `Liquidity/FVG target ($${roundPriceToTickSize(candidateAnchor, tickSize)}) is not on the ${input.side} profit side of entry.`
        );
      } else {
        const roundedAnchor = roundPriceToTickSize(candidateAnchor, tickSize);
        structureAnchorPrice = roundedAnchor;
        structureDistancePoints = +Math.abs(roundedAnchor - entryPrice).toFixed(
          spec.decimals
        );
        structureOvershootRatio =
          structureDistancePoints > 0
            ? +(requiredMovementPoints / structureDistancePoints).toFixed(2)
            : null;
        if (
          structureOvershootRatio !== null &&
          rule.anchorInfeasibleRatio &&
          structureOvershootRatio > rule.anchorInfeasibleRatio
        ) {
          status = promoteWorstStatus(status, 'INFEASIBLE');
          reasonCodes.push('SMC_EXCEEDS_LIQUIDITY_POOL');
          reasons.push(
            `Target requires ${structureOvershootRatio.toFixed(2)}× distance to FVG / liquidity pool.`
          );
        } else if (
          structureOvershootRatio !== null &&
          rule.anchorExtendedRatio &&
          structureOvershootRatio > rule.anchorExtendedRatio
        ) {
          status = promoteWorstStatus(status, 'EXTENDED');
          reasonCodes.push('SMC_EXTENDS_PAST_LIQUIDITY');
          reasons.push(
            `Target extends ${structureOvershootRatio.toFixed(2)}× beyond FVG / liquidity pool.`
          );
        }
      }
    }
  }

  // Flag missing monotonic ladder protection if target was otherwise valid.
  if (!isUnreachablePrice && !monotonicOrderValid) {
    status = promoteWorstStatus(status, 'INFEASIBLE');
    reasonCodes.push('INVALID_MILESTONE_ORDER');
    reasons.push('TP1/TP2/TP3/Runner milestone ordering is invalid for this direction.');
  }

  const passed = status !== 'INFEASIBLE';
  const feasibilityLabel: TargetFeasibilityLabel =
    status === 'FEASIBLE' ? 'PASSED' : status === 'EXTENDED' ? 'EXTENDED' : 'FAILED';
  const action: TargetFeasibilityAction =
    status === 'FEASIBLE'
      ? 'ALLOW TRADE'
      : status === 'EXTENDED'
      ? 'ALLOW WITH CAUTION'
      : 'SKIP TRADE';

  const reason =
    reasons.length > 0
      ? reasons.join(' ')
      : targetAtrRatio !== null
      ? `Target move (${targetAtrRatio.toFixed(2)}× ATR, ${targetDistancePct.toFixed(2)}%) fits within ${rule.displayLabel} feasibility band.`
      : `Target move (${targetDistancePct.toFixed(2)}%) fits within ${rule.displayLabel} feasibility band (ATR unavailable).`;

  const feesUsd = +(targetCalc.entryFeeUsd + targetCalc.estimatedExitFeeUsd).toFixed(4);
  const totalCostsUsd = +(
    feesUsd +
    targetCalc.gstUsd +
    targetCalc.slippageUsd +
    targetCalc.fundingUsd
  ).toFixed(4);

  const result: SmartTargetValidationResult = {
    strategyKey,
    strategyLabel: rule.displayLabel,
    symbol: spec.pair,
    side: input.side,
    mode,
    entryPrice,
    contracts,
    contractSize: spec.contractSize,
    coinQty: targetCalc.coinQty,
    tickSize,
    targetProfitUsd,
    targetExitPrice: targetCalc.targetExitPrice,
    isUnreachablePrice,
    requiredMovementPoints,
    targetDistancePct,
    atr,
    targetAtrRatio,
    entryFeeUsd: targetCalc.entryFeeUsd,
    exitFeeUsd: targetCalc.estimatedExitFeeUsd,
    feesUsd,
    gstUsd: targetCalc.gstUsd,
    slippageUsd: targetCalc.slippageUsd,
    fundingUsd: targetCalc.fundingUsd,
    totalCostsUsd,
    expectedGrossAtTargetUsd: targetCalc.expectedGrossAtTargetUsd,
    expectedNetAtTargetUsd: targetCalc.expectedNetAtTargetUsd,
    milestones: {
      step0BreakEvenLock: ladder.step1LockPrice,
      tp1: ladder.tp1,
      tp2: ladder.tp2,
      tp3: ladder.tp3,
      tp4Runner: ladder.tp4,
      tp1NetUsd: ladder.targetProfitUsds[0],
      tp2NetUsd: ladder.targetProfitUsds[1],
      tp3NetUsd: ladder.targetProfitUsds[2],
      tp4NetUsd: ladder.targetProfitUsds[3],
      initialStopLoss: ladder.initialStopLoss,
      monotonicOrderValid,
      runnerProtected,
    },
    runnerProtected,
    structureAnchorPrice,
    structureDistancePoints,
    structureOvershootRatio,
    status,
    passed,
    feasibilityLabel,
    reason,
    reasonCodes: reasonCodes.length > 0 ? reasonCodes : ['WITHIN_FEASIBILITY_BAND'],
    action,
    diagnosticsLines: [],
  };

  result.diagnosticsLines = formatSmartTargetDiagnostics(result);
  return result;
}

/**
 * Formats diagnostics lines matching the exact Phase 4 readout contract.
 */
export function formatSmartTargetDiagnostics(
  result: Pick<
    SmartTargetValidationResult,
    | 'strategyLabel'
    | 'targetProfitUsd'
    | 'requiredMovementPoints'
    | 'targetDistancePct'
    | 'targetAtrRatio'
    | 'feasibilityLabel'
    | 'reason'
    | 'action'
  >
): string[] {
  const atrText =
    result.targetAtrRatio !== null ? `${result.targetAtrRatio.toFixed(2)}× ATR` : 'N/A';
  return [
    `Strategy: ${result.strategyLabel}`,
    `Target Profit: $${result.targetProfitUsd.toFixed(2)}`,
    `Required Movement: $${result.requiredMovementPoints} (${result.targetDistancePct.toFixed(2)}%)`,
    `Target / ATR: ${atrText}`,
    `Target Feasibility: ${result.feasibilityLabel}`,
    `Reason: ${result.reason}`,
    `Action: ${result.action}`,
  ];
}

/**
 * Evaluates all 4 existing strategies simultaneously for side-by-side diagnostics
 * without mutating any targets, leverage, or sizing.
 */
export function validateAllStrategiesTargetFeasibility(
  baseInput: Omit<SmartTargetValidationInput, 'strategyType' | 'desiredNetProfitUsd'>
): Record<SmartTargetStrategyKey, SmartTargetValidationResult> {
  return {
    MICRO_15: validateSmartTarget({
      ...baseInput,
      strategyType: SMART_TARGET_RULES.MICRO_15.ladderStrategyType,
    }),
    SNAP_25: validateSmartTarget({
      ...baseInput,
      strategyType: SMART_TARGET_RULES.SNAP_25.ladderStrategyType,
    }),
    SWING_50: validateSmartTarget({
      ...baseInput,
      strategyType: SMART_TARGET_RULES.SWING_50.ladderStrategyType,
    }),
    SMC_FVG: validateSmartTarget({
      ...baseInput,
      strategyType: SMART_TARGET_RULES.SMC_FVG.ladderStrategyType,
    }),
  };
}

/* ============================================================================
 * Strategy-Based Adaptive Position Sizing (extends computeAutoRiskMarginContracts)
 * Zero duplicate sizing math: calls the single authoritative calculator in
 * `pairSpecs.ts`, then runs `validateSmartTarget` on the approved contract size.
 * Never increases position size to force a closer target.
 * ============================================================================ */

export interface StrategyAdaptiveSizingProfile {
  key: SmartTargetStrategyKey;
  displayLabel: string;
  /** Fraction of Trading Intelligence approved risk budget (always <= 1.0). */
  riskMultiplier: number;
  /** Maximum share of equity allocated to margin for this strategy (%). */
  maxMarginUtilPct: number;
  /** Maximum total portfolio notional exposure as a multiple of equity. */
  maxNotionalEquityMult: number;
  /** ATR % of entry price above which volatility damping activates. */
  highVolAtrPctThreshold: number;
  /** Extreme ATR % threshold where full damping applies. */
  extremeVolAtrPctThreshold: number;
  /** Minimum volatility scaling factor during extreme volatility spikes. */
  minVolatilityScale: number;
}

export const STRATEGY_ADAPTIVE_SIZING_PROFILES: Record<
  SmartTargetStrategyKey,
  StrategyAdaptiveSizingProfile
> = {
  MICRO_15: {
    key: 'MICRO_15',
    displayLabel: '$15 MICRO',
    riskMultiplier: 0.7,
    maxMarginUtilPct: 35,
    maxNotionalEquityMult: 4.0,
    highVolAtrPctThreshold: 0.8,
    extremeVolAtrPctThreshold: 1.8,
    minVolatilityScale: 0.65,
  },
  SNAP_25: {
    key: 'SNAP_25',
    displayLabel: '$25 SNAP',
    riskMultiplier: 0.8,
    maxMarginUtilPct: 40,
    maxNotionalEquityMult: 5.0,
    highVolAtrPctThreshold: 1.0,
    extremeVolAtrPctThreshold: 2.2,
    minVolatilityScale: 0.6,
  },
  SWING_50: {
    key: 'SWING_50',
    displayLabel: '$50 SWING',
    riskMultiplier: 1.0,
    maxMarginUtilPct: 50,
    maxNotionalEquityMult: 6.0,
    highVolAtrPctThreshold: 1.5,
    extremeVolAtrPctThreshold: 3.0,
    minVolatilityScale: 0.7,
  },
  SMC_FVG: {
    key: 'SMC_FVG',
    displayLabel: 'SMC FVG',
    riskMultiplier: 0.9,
    maxMarginUtilPct: 45,
    maxNotionalEquityMult: 5.5,
    highVolAtrPctThreshold: 1.2,
    extremeVolAtrPctThreshold: 2.5,
    minVolatilityScale: 0.65,
  },
};

export function computeVolatilityRiskScale(
  entryPrice: number,
  atr: number,
  profile: StrategyAdaptiveSizingProfile
): number {
  if (!isPositiveFinite(entryPrice) || !isPositiveFinite(atr)) {
    return 1.0;
  }
  const atrPct = (atr / entryPrice) * 100;
  if (atrPct <= profile.highVolAtrPctThreshold) {
    return 1.0;
  }
  if (atrPct >= profile.extremeVolAtrPctThreshold) {
    return profile.minVolatilityScale;
  }
  const span = Math.max(
    0.01,
    profile.extremeVolAtrPctThreshold - profile.highVolAtrPctThreshold
  );
  const ratio = (atrPct - profile.highVolAtrPctThreshold) / span;
  return +(1.0 - ratio * (1.0 - profile.minVolatilityScale)).toFixed(3);
}

export interface AdaptiveStrategySizingInput {
  strategyType?: string;
  symbol: string;
  side: ProfitLadderSide;
  mode: 'PAPER' | 'LIVE';
  entryPrice: number;
  slDistanceUsd: number;
  atr?: number;
  leverage: number;
  /** Mode-isolated account balances & exposure */
  availableMarginUsd: number;
  availableEquityUsd: number;
  currentMarginUsedUsd?: number;
  existingExposureUsd?: number;
  maxLiquidityContracts?: number;
  /** Optional strategy default fixed lot ceiling (only tightens, never bypasses risk/margin/exposure caps) */
  maxContracts?: number;
  /** Authoritative strategy default fixed lot count (50 / 75 / 100 / 100) evaluated before risk-margin */
  defaultFixedContracts?: number;
  /** Optional strategy mode ID used to resolve defaultFixedContracts */
  strategyMode?: string;
  /** Approved Trading Intelligence max risk % (hard-capped at <= 1.0%) */
  maxRiskPerTradePct?: number;
  /** Optional override for strategy target config */
  desiredNetProfitUsd?: number;
  strategyTargetsConfig?: Partial<StrategyTargetsConfig>;
  /** Optional structure checks passed straight through to Smart Target Validator */
  stopLoss?: number;
  initialStopLoss?: number;
  meanReversionAnchorPrice?: number;
  hasTrendSupport?: boolean;
  trendStrengthAdx?: number;
  fvgTargetPrice?: number;
  liquidityPoolPrice?: number;
  usdInrRate?: number;
}

export interface AdaptiveStrategySizingResult {
  strategyKey: SmartTargetStrategyKey;
  strategyLabel: string;
  symbol: string;
  side: ProfitLadderSide;
  mode: 'PAPER' | 'LIVE';
  approved: boolean;
  decision: 'ALLOW_TRADE' | 'ALLOW_WITH_CAUTION' | 'SKIP_TRADE';
  approvedContracts: number;
  sizing: AutoRiskMarginContractsResult;
  targetValidation: SmartTargetValidationResult;
  profile: StrategyAdaptiveSizingProfile;
  atrPct: number | null;
  volatilityScale: number;
  skipReasonCode: string | null;
  skipReason: string | null;
  summaryLine: string;
}

/**
 * Selects the largest risk-compliant contract size via the authoritative
 * `computeAutoRiskMarginContracts` engine, then validates the strategy's
 * configured USD profit target at THAT exact size (never upsizing to force a target).
 */
export function computeAdaptiveStrategyPositionSize(
  input: AdaptiveStrategySizingInput
): AdaptiveStrategySizingResult {
  const strategyKey = resolveSmartTargetStrategyKey(input.strategyType);
  const profile = STRATEGY_ADAPTIVE_SIZING_PROFILES[strategyKey];
  const rule = SMART_TARGET_RULES[strategyKey];
  const mode: 'PAPER' | 'LIVE' = input.mode === 'LIVE' ? 'LIVE' : 'PAPER';

  const safeEntry = isPositiveFinite(input.entryPrice) ? input.entryPrice : 0;
  const safeAtr = isPositiveFinite(input.atr) ? input.atr : 0;
  const atrPct =
    safeEntry > 0 && safeAtr > 0 ? +((safeAtr / safeEntry) * 100).toFixed(3) : null;
  const volatilityScale = computeVolatilityRiskScale(safeEntry, safeAtr, profile);

  const availEquity = Math.max(
    0,
    Number(input.availableEquityUsd || input.availableMarginUsd || 0)
  );
  const maxPortfolioExposureUsd =
    availEquity > 0 ? availEquity * profile.maxNotionalEquityMult : undefined;

  const hasStrategyDefaultBase =
    (typeof input.defaultFixedContracts === 'number' &&
      Number.isFinite(input.defaultFixedContracts) &&
      input.defaultFixedContracts > 0) ||
    (typeof input.strategyMode === 'string' && input.strategyMode.trim().length > 0);

  // Single authoritative risk-margin-exposure-liquidity sizing calculation
  const sizing = computeAutoRiskMarginContracts({
    pair: input.symbol,
    availableMarginUsd: Math.max(0, Number(input.availableMarginUsd || 0)),
    availableEquityUsd: availEquity,
    markPrice: safeEntry > 0 ? safeEntry : 1,
    slDistanceUsd: input.slDistanceUsd,
    atr14: safeAtr > 0 ? safeAtr : undefined,
    leverage: input.leverage,
    maxRiskPerTradePct: input.maxRiskPerTradePct,
    maxMarginUtilPct: hasStrategyDefaultBase ? 50 : profile.maxMarginUtilPct,
    strategyRiskMultiplier: profile.riskMultiplier,
    volatilityScale,
    currentMarginUsedUsd: input.currentMarginUsedUsd,
    existingExposureUsd: input.existingExposureUsd,
    maxPortfolioExposureUsd,
    maxLiquidityContracts: input.maxLiquidityContracts,
    maxContracts: input.maxContracts,
    defaultFixedContracts: input.defaultFixedContracts,
    strategyMode: input.strategyMode,
    mode,
  });

  // Validate configured USD target at the approved size — NEVER upsize to force a closer target.
  const targetValidation = validateSmartTarget({
    strategyType: rule.ladderStrategyType,
    symbol: input.symbol,
    side: input.side,
    mode,
    entryPrice: safeEntry,
    contracts: sizing.effectiveContracts,
    desiredNetProfitUsd: input.desiredNetProfitUsd,
    strategyTargetsConfig: input.strategyTargetsConfig,
    atr: safeAtr > 0 ? safeAtr : undefined,
    stopLoss: input.stopLoss,
    initialStopLoss: input.initialStopLoss,
    meanReversionAnchorPrice: input.meanReversionAnchorPrice,
    hasTrendSupport: input.hasTrendSupport,
    trendStrengthAdx: input.trendStrengthAdx,
    fvgTargetPrice: input.fvgTargetPrice,
    liquidityPoolPrice: input.liquidityPoolPrice,
    usdInrRate: input.usdInrRate,
  });

  let approved = true;
  let skipReasonCode: string | null = null;
  let skipReason: string | null = null;

  if (sizing.minQtyViolatesRiskLimit) {
    approved = false;
    skipReasonCode = 'RISK_CAP';
    skipReason = sizing.rejectionReason || 'Minimum contract violates equity risk limit.';
  } else if (sizing.minQtyViolatesMarginLimit) {
    approved = false;
    skipReasonCode = 'MARGIN_CAP';
    skipReason = sizing.rejectionReason || 'Minimum contract violates remaining margin cap.';
  } else if (sizing.minQtyViolatesExposureLimit) {
    approved = false;
    skipReasonCode = 'EXPOSURE_CAP';
    skipReason = sizing.rejectionReason || 'Minimum contract violates portfolio exposure cap.';
  } else if (sizing.minQtyViolatesLiquidityLimit) {
    approved = false;
    skipReasonCode = 'LIQUIDITY_CAP';
    skipReason = sizing.rejectionReason || 'Minimum contract violates liquidity cap.';
  } else if (targetValidation.status === 'INFEASIBLE') {
    approved = false;
    skipReasonCode = 'TARGET_INFEASIBLE';
    skipReason = `${profile.displayLabel} target $${targetValidation.targetProfitUsd.toFixed(2)} is unrealistic at approved size ${sizing.effectiveContracts} ct (${sizing.limitingFactor}): ${targetValidation.reason}`;
  }

  const decision: AdaptiveStrategySizingResult['decision'] = !approved
    ? 'SKIP_TRADE'
    : targetValidation.status === 'EXTENDED'
    ? 'ALLOW_WITH_CAUTION'
    : 'ALLOW_TRADE';

  const summaryLine = approved
    ? `[${mode}] ${profile.displayLabel}: ${sizing.effectiveContracts} ct (${sizing.coinQty} ${sizing.baseAsset}) · Limit ${sizing.limitingFactor} · Risk ${(sizing.effectiveRiskPct ?? 0).toFixed(2)}% · Target ${targetValidation.status}`
    : `[${mode}] ${profile.displayLabel}: SKIP (${skipReasonCode}) · ${skipReason}`;

  return {
    strategyKey,
    strategyLabel: profile.displayLabel,
    symbol: sizing.pair,
    side: input.side,
    mode,
    approved,
    decision,
    approvedContracts: approved ? sizing.effectiveContracts : 0,
    sizing,
    targetValidation,
    profile,
    atrPct,
    volatilityScale,
    skipReasonCode,
    skipReason,
    summaryLine,
  };
}

/**
 * Evaluates adaptive strategy position sizing across all 4 strategies for the
 * current pair & trading mode without mutating balances, targets, or leverage.
 */
export function computeAllStrategiesAdaptiveSizing(
  baseInput: Omit<AdaptiveStrategySizingInput, 'strategyType' | 'desiredNetProfitUsd'>
): Record<SmartTargetStrategyKey, AdaptiveStrategySizingResult> {
  return {
    MICRO_15: computeAdaptiveStrategyPositionSize({
      ...baseInput,
      strategyType: SMART_TARGET_RULES.MICRO_15.ladderStrategyType,
    }),
    SNAP_25: computeAdaptiveStrategyPositionSize({
      ...baseInput,
      strategyType: SMART_TARGET_RULES.SNAP_25.ladderStrategyType,
    }),
    SWING_50: computeAdaptiveStrategyPositionSize({
      ...baseInput,
      strategyType: SMART_TARGET_RULES.SWING_50.ladderStrategyType,
    }),
    SMC_FVG: computeAdaptiveStrategyPositionSize({
      ...baseInput,
      strategyType: SMART_TARGET_RULES.SMC_FVG.ladderStrategyType,
    }),
  };
}

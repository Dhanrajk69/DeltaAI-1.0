import {
  OptionProfitTargetBasis,
  OptionValuationSource,
  OptionsEmergencyRiskPolicy,
  OptionsPayoffMetrics,
} from '../types';
import {
  DELTA_GST_RATE,
  DELTA_MAKER_FEE_RATE,
  DELTA_TAKER_FEE_RATE,
} from './pairSpecs';

export interface OptionsPayoffLegInput {
  id?: string;
  symbol?: string;
  type: 'CALL' | 'PUT';
  action: 'BUY' | 'SELL';
  strike: number;
  contracts: number;
  contractValue?: number | null;
  entryPremium: number;
  markPremium?: number;
  bestBid?: number;
  bestAsk?: number;
  feePaidUsd?: number;
  realizedNetUsd?: number;
  pnlSource?: 'EXCHANGE_LIVE' | 'THEORETICAL';
}

export interface ComputeOptionsPayoffInput {
  legs: OptionsPayoffLegInput[];
  currentSpot?: number;
  targetPct?: number; // Default 50%
  targetBasis?: OptionProfitTargetBasis;
  alternativeTargetValue?: number | null;
  marginRequiredUsd?: number;
  availableMarginUsd?: number;
  isMakerEntry?: boolean;
  isTakerExit?: boolean;
  feePerSideUsdOverride?: number;
}

export const DEFAULT_OPTIONS_EMERGENCY_POLICY: OptionsEmergencyRiskPolicy = {
  enabled: true,
  maxStrategyLossUsd: null,
  maxDrawdownPctOfMargin: 55,
  marginExhaustionCeilingPct: 85,
  unhedgedShortAlert: true,
  autoTriggerCoordinatedExit: true,
};

export interface StrategyEmergencyEvaluation {
  triggered: boolean;
  severity: 'NORMAL' | 'WARNING' | 'EMERGENCY';
  shouldExitAllLegs: boolean;
  reasons: string[];
  accountMarginUtilPct: number;
  strategyDrawdownPct: number;
  unhedgedShortSymbols: string[];
}

/**
 * Single authoritative strategy drawdown percentage calculator:
 *   drawdownPct = Math.abs(Math.min(0, netUnrealizedPnl)) / Math.abs(maxLoss) * 100
 * Falls back to totalBasketMargin ONLY when maxLoss is undefined or 0.
 * Never clamps tiny margins to $1.00 (which caused -$0.82 losses to report 82.3% drawdown).
 */
export function computeOptionsDrawdownPct(params: {
  netUnrealizedPnlUsd: number;
  maxDefinedLossUsd?: number | null;
  totalBasketMarginUsd?: number | null;
}): number {
  const pnl = Number(params.netUnrealizedPnlUsd) || 0;
  if (pnl >= 0) return 0;
  const maxLossAbs =
    typeof params.maxDefinedLossUsd === 'number' &&
    Number.isFinite(params.maxDefinedLossUsd) &&
    params.maxDefinedLossUsd !== 0
      ? Math.abs(params.maxDefinedLossUsd)
      : 0;
  const marginFallbackAbs =
    typeof params.totalBasketMarginUsd === 'number' &&
    Number.isFinite(params.totalBasketMarginUsd) &&
    params.totalBasketMarginUsd > 0
      ? Math.abs(params.totalBasketMarginUsd)
      : 0;
  const denominator = maxLossAbs > 0 ? maxLossAbs : marginFallbackAbs;
  if (!(denominator > 0)) return 0;
  return +((Math.abs(Math.min(0, pnl)) / denominator) * 100).toFixed(2);
}

/**
 * Resolves the single authoritative basket margin requirement shared across
 * Options Lab Risk Gates, Strategy Risk Snapshot, and Leg cards.
 * - Uses per-leg explicit margins when provided (live-chain previews).
 * - Otherwise scales netSpreadMarginPerLotUsd by actual leg contract count
 *   (so e.g. 4 legs x 50 cts x $0.50/lot = $25.00 total, $6.25 per leg).
 * - Falls back to explicitBasketMarginUsd only when leg-based calculation is unavailable.
 */
export function resolveAuthoritativeBasketMarginUsd(params: {
  legs?: Array<{ contracts?: number; netMarginRequiredUsd?: number | null }>;
  netSpreadMarginPerLotUsd?: number | null;
  explicitBasketMarginUsd?: number | null;
}): number {
  const legs = Array.isArray(params.legs) ? params.legs : [];
  if (legs.length > 0) {
    const legMarginSum = legs.reduce((sum, l) => {
      const m = Number(l.netMarginRequiredUsd);
      return Number.isFinite(m) && m > 0 ? sum + m : sum;
    }, 0);
    if (legMarginSum > 0) {
      return +legMarginSum.toFixed(2);
    }
    const perLot = Number(params.netSpreadMarginPerLotUsd);
    if (Number.isFinite(perLot) && perLot > 0) {
      const maxLegContracts = legs.reduce(
        (m, l) => Math.max(m, Math.abs(Number(l.contracts || 0))),
        0
      );
      if (maxLegContracts > 0) {
        return +(maxLegContracts * perLot).toFixed(2);
      }
    }
  }
  const explicit = Number(params.explicitBasketMarginUsd);
  if (Number.isFinite(explicit) && explicit > 0) {
    return +explicit.toFixed(2);
  }
  return 0;
}

/**
 * Estimates Delta Exchange India Options fees (maker or taker + 18% GST).
 * Note: Delta options fee is capped by both notional and premium rules depending on tier;
 * here we calculate the fee consistently on option premium notional with 18% GST fallback,
 * or exact exchange fee when passed in.
 */
export function estimateOptionsLegFeeUsd(params: {
  premium: number;
  contracts: number;
  contractValue: number;
  isMaker?: boolean;
}): number {
  const prem = Math.max(0, Number(params.premium) || 0);
  const qty = Math.max(0, Number(params.contracts) || 0);
  const mult = Math.max(0, Number(params.contractValue) || 0);
  const rate = params.isMaker ? DELTA_MAKER_FEE_RATE : DELTA_TAKER_FEE_RATE;
  const grossNotional = prem * qty * mult;
  // Minimum realistic fee floor for tiny premiums is still proportional to notional
  return +(grossNotional * rate * (1 + DELTA_GST_RATE)).toFixed(4);
}

/**
 * Resolves exact contract multiplier ONLY from explicit contractValue or verified BTC/ETH option symbol.
 * Never guesses unknown multipliers silently.
 */
export function resolveVerifiedOptionContractValue(leg: {
  symbol?: string;
  contractValue?: number | null;
}): number | null {
  const explicit = Number(leg.contractValue);
  if (Number.isFinite(explicit) && explicit > 0) {
    return explicit;
  }
  const sym = String(leg.symbol || '').trim().toUpperCase();
  if (/^(?:C|P)-BTC-/.test(sym)) return 0.001;
  if (/^(?:C|P)-ETH-/.test(sym)) return 0.01;
  return null;
}

/**
 * Computes exact expiration payoff at underlying price S across all option legs (USD).
 */
export function evaluatePortfolioExpirationGrossPnlAtSpot(
  legs: Array<OptionsPayoffLegInput & { verifiedContractValue: number }>,
  spot: number
): number {
  let totalUsd = 0;
  for (const leg of legs) {
    const qty = Math.max(0, leg.contracts) * leg.verifiedContractValue;
    const intrinsic =
      leg.type === 'CALL'
        ? Math.max(0, spot - leg.strike)
        : Math.max(0, leg.strike - spot);
    const diff =
      leg.action === 'BUY'
        ? intrinsic - leg.entryPremium
        : leg.entryPremium - intrinsic;
    totalUsd += diff * qty;
  }
  return +totalUsd.toFixed(6);
}

/**
 * Authoritative Multi-Leg Options Payoff, Max-Profit, Undefined-Risk & Target Engine.
 * - Preserves +50% of Maximum Possible Net Strategy Profit as default target for bounded-profit strategies.
 * - Marks 50%-of-Max-Profit NOT APPLICABLE for unbounded max-profit strategies (e.g. Long Call, Long Straddle)
 *   and requires explicit alternative target basis (`FIXED_NET_USD`, `PREMIUM_ROI_PCT`, `MARGIN_ROI_PCT`).
 * - Blocks activation if contract specifications are missing or invalid.
 */
export function computeOptionsPayoffMetrics(
  input: ComputeOptionsPayoffInput
): OptionsPayoffMetrics {
  const targetPctRaw = Number(input.targetPct);
  const configuredTargetPct =
    Number.isFinite(targetPctRaw) && targetPctRaw > 0
      ? Math.min(100, Math.max(5, targetPctRaw))
      : 50;
  const targetBasis: OptionProfitTargetBasis = input.targetBasis || 'PCT_OF_MAX_PROFIT';
  const alternativeTargetValue =
    Number.isFinite(Number(input.alternativeTargetValue)) &&
    Number(input.alternativeTargetValue) > 0
      ? Number(input.alternativeTargetValue)
      : null;

  const blockReasons: string[] = [];
  if (!Array.isArray(input.legs) || input.legs.length === 0) {
    blockReasons.push('No option legs provided for strategy.');
  }

  const verifiedLegs: Array<OptionsPayoffLegInput & { verifiedContractValue: number }> = [];
  let hasUndefinedRiskShortLeg = false;
  let longCallQty = 0;
  let shortCallQty = 0;
  let longPutQty = 0;
  let shortPutQty = 0;

  let totalEntryFeesUsd = 0;
  let totalEstimatedExitFeesUsd = 0;
  let netDebitOrCreditUsd = 0;
  let grossPnlUsd = 0;
  let realizedNetPnlUsd = 0;
  let totalEstimatedPremiumMarginUsd = 0;
  let allExchangeConfirmed = true;

  for (let i = 0; i < (input.legs || []).length; i++) {
    const leg = input.legs[i];
    const mult = resolveVerifiedOptionContractValue(leg);
    if (!mult || mult <= 0) {
      blockReasons.push(
        `Missing verified contractValue specification for leg ${leg.symbol || `#${i + 1}`}.`
      );
      continue;
    }
    if (!Number.isFinite(leg.strike) || leg.strike <= 0) {
      blockReasons.push(
        `Invalid or missing strike price for leg ${leg.symbol || `#${i + 1}`}.`
      );
      continue;
    }
    if (!Number.isFinite(leg.contracts) || leg.contracts <= 0) {
      blockReasons.push(
        `Invalid contract quantity (${leg.contracts}) for leg ${leg.symbol || `#${i + 1}`}.`
      );
      continue;
    }
    if (!Number.isFinite(leg.entryPremium) || leg.entryPremium < 0) {
      blockReasons.push(
        `Invalid entry premium (${leg.entryPremium}) for leg ${leg.symbol || `#${i + 1}`}.`
      );
      continue;
    }

    const coinQty = leg.contracts * mult;
    if (leg.type === 'CALL') {
      if (leg.action === 'BUY') longCallQty += coinQty;
      else shortCallQty += coinQty;
    } else {
      if (leg.action === 'BUY') longPutQty += coinQty;
      else shortPutQty += coinQty;
    }

    const mark =
      Number.isFinite(Number(leg.markPremium)) && Number(leg.markPremium) >= 0
        ? Number(leg.markPremium)
        : leg.entryPremium;

    const legCashflow =
      leg.action === 'SELL'
        ? leg.entryPremium * coinQty
        : -leg.entryPremium * coinQty;
    netDebitOrCreditUsd += legCashflow;

    const legGross =
      leg.action === 'BUY'
        ? (mark - leg.entryPremium) * coinQty
        : (leg.entryPremium - mark) * coinQty;
    grossPnlUsd += legGross;

    if (leg.pnlSource !== 'EXCHANGE_LIVE') {
      allExchangeConfirmed = false;
    }
    if (Number.isFinite(Number(leg.realizedNetUsd))) {
      realizedNetPnlUsd += Number(leg.realizedNetUsd);
    }

    const entryFee =
      Number.isFinite(Number(leg.feePaidUsd)) && Number(leg.feePaidUsd) >= 0
        ? Number(leg.feePaidUsd)
        : estimateOptionsLegFeeUsd({
            premium: leg.entryPremium,
            contracts: leg.contracts,
            contractValue: mult,
            isMaker: input.isMakerEntry ?? false,
          });

    // At exit: use bid for closing long, ask for closing short, fallback to mark
    const realisticExitPrem =
      leg.action === 'BUY'
        ? Number.isFinite(Number(leg.bestBid)) && Number(leg.bestBid) > 0
          ? Number(leg.bestBid)
          : mark
        : Number.isFinite(Number(leg.bestAsk)) && Number(leg.bestAsk) > 0
        ? Number(leg.bestAsk)
        : mark;

    const exitFee = estimateOptionsLegFeeUsd({
      premium: realisticExitPrem,
      contracts: leg.contracts,
      contractValue: mult,
      isMaker: !(input.isTakerExit ?? true),
    });

    totalEntryFeesUsd += entryFee;
    totalEstimatedExitFeesUsd += exitFee;

    if (leg.action === 'BUY') {
      totalEstimatedPremiumMarginUsd += leg.entryPremium * coinQty;
    } else {
      const spotRef = Number(input.currentSpot) || leg.strike;
      totalEstimatedPremiumMarginUsd += spotRef * coinQty * 0.1;
    }

    verifiedLegs.push({
      ...leg,
      verifiedContractValue: mult,
    });
  }

  // Unhedged short detection
  const netShortCallQty = shortCallQty - longCallQty;
  const netShortPutQty = shortPutQty - longPutQty;
  if (netShortCallQty > 1e-9 || netShortPutQty > 1e-9) {
    hasUndefinedRiskShortLeg = true;
  }

  if (blockReasons.length > 0 || verifiedLegs.length === 0) {
    const marginReq = Math.max(0, Number(input.marginRequiredUsd) || 0);
    const availMargin = Math.max(0, Number(input.availableMarginUsd) || 0);
    return {
      isMaxProfitBounded: false,
      maxProfitStatus: 'INVALID_SPECS',
      maxPossibleGrossProfitUsd: null,
      maxPossibleNetProfitUsd: null,
      isMaxLossBounded: false,
      maxLossStatus: 'INVALID_SPECS',
      maxDefinedLossUsd: null,
      breakevens: [],
      netDebitOrCreditUsd: +netDebitOrCreditUsd.toFixed(4),
      isNetCredit: netDebitOrCreditUsd >= 0,
      grossPnlUsd: +grossPnlUsd.toFixed(4),
      entryFeesUsd: +totalEntryFeesUsd.toFixed(4),
      estimatedExitFeesUsd: +totalEstimatedExitFeesUsd.toFixed(4),
      totalEstimatedFeesUsd: +(totalEntryFeesUsd + totalEstimatedExitFeesUsd).toFixed(4),
      estimatedNetPnlUsd: +(grossPnlUsd - totalEntryFeesUsd - totalEstimatedExitFeesUsd).toFixed(4),
      realizedNetPnlUsd: +realizedNetPnlUsd.toFixed(4),
      targetBasis,
      pctOfMaxProfitApplicable: false,
      pctOfMaxProfitLabel: 'INVALID CONTRACT SPECS',
      configuredTargetPct,
      alternativeTargetValue,
      configuredTargetUsd: null,
      targetProgressPct: 0,
      remainingEstimatedProfitToTargetUsd: null,
      isProfitTargetReached: false,
      marginRequiredUsd: +marginReq.toFixed(2),
      availableMarginUsd: +availMargin.toFixed(2),
      marginUtilizationPct:
        availMargin > 0 ? +((marginReq / availMargin) * 100).toFixed(2) : 0,
      activationBlocked: true,
      requiresAlternativeTargetBasis: false,
      blockReasons,
      hasUndefinedRiskShortLeg,
      valuationSource: allExchangeConfirmed ? 'EXCHANGE_CONFIRMED' : 'ESTIMATED_MODEL',
    };
  }

  // Exact inflection points across 0 and all unique strikes
  const uniqueStrikes = Array.from(
    new Set<number>([0, ...verifiedLegs.map((l) => l.strike)])
  ).sort((a, b) => a - b);

  const upperWingSpot =
    (uniqueStrikes[uniqueStrikes.length - 1] || 1000) * 1.5 + 1000;
  const samplePoints = [...uniqueStrikes, upperWingSpot];

  // Analytical upside slope (per $1 spot increase above max strike)
  // Above highest strike, every CALL has slope +1 (BUY) / -1 (SELL), PUTs have slope 0.
  const upsideSlopePerDollar = longCallQty - shortCallQty;
  const isUpsideProfitUnbounded = upsideSlopePerDollar > 1e-9;
  const isUpsideLossUnbounded = upsideSlopePerDollar < -1e-9;

  // Evaluate payoff at every inflection vertex
  const vertexPayoffs = samplePoints.map((spot) => ({
    spot,
    pnl: evaluatePortfolioExpirationGrossPnlAtSpot(verifiedLegs, spot),
  }));

  let maxPossibleGrossProfitUsd: number | null = null;
  let maxPossibleNetProfitUsd: number | null = null;
  let isMaxProfitBounded = !isUpsideProfitUnbounded;
  let maxProfitStatus: OptionsPayoffMetrics['maxProfitStatus'] = isUpsideProfitUnbounded
    ? 'UNBOUNDED_UPSIDE'
    : 'FINITE';

  // At expiration, a bounded-profit strategy reaches peak gross PnL at one of the finite inflection vertices (0 or a strike)
  if (isMaxProfitBounded) {
    const maxVertexGross = Math.max(...vertexPayoffs.map((v) => v.pnl));
    maxPossibleGrossProfitUsd = +maxVertexGross.toFixed(4);
    // Subtract entry fees + realistic closing fees (or 0 closing fee if held to OTM settlement; conservative includes exit cost)
    const conservativeFees = totalEntryFeesUsd + totalEstimatedExitFeesUsd;
    maxPossibleNetProfitUsd = +(maxVertexGross - conservativeFees).toFixed(4);
    if (maxPossibleNetProfitUsd <= 0) {
      // Negative expectancy after fees still reports finite theoretical max net profit
      maxPossibleNetProfitUsd = +maxPossibleNetProfitUsd.toFixed(4);
    }
  }

  let isMaxLossBounded = !isUpsideLossUnbounded;
  let maxLossStatus: OptionsPayoffMetrics['maxLossStatus'] = isUpsideLossUnbounded
    ? 'UNDEFINED_RISK'
    : 'FINITE';
  let maxDefinedLossUsd: number | null = null;
  if (isMaxLossBounded) {
    const minVertexGross = Math.min(...vertexPayoffs.map((v) => v.pnl));
    const worstNet = minVertexGross - (totalEntryFeesUsd + totalEstimatedExitFeesUsd);
    maxDefinedLossUsd = +Math.abs(Math.min(0, worstNet)).toFixed(4);
  }

  // Piecewise linear breakevens at expiration (after total fee drag)
  const totalEstFees = totalEntryFeesUsd + totalEstimatedExitFeesUsd;
  const breakevens: number[] = [];
  for (let i = 0; i < samplePoints.length - 1; i++) {
    const s1 = samplePoints[i];
    const s2 = samplePoints[i + 1];
    const y1 = evaluatePortfolioExpirationGrossPnlAtSpot(verifiedLegs, s1) - totalEstFees;
    const y2 = evaluatePortfolioExpirationGrossPnlAtSpot(verifiedLegs, s2) - totalEstFees;

    if (Math.abs(y1) < 1e-6 && s1 > 0) {
      breakevens.push(+s1.toFixed(2));
    } else if ((y1 < 0 && y2 > 0) || (y1 > 0 && y2 < 0)) {
      const t = Math.abs(y1) / (Math.abs(y1) + Math.abs(y2));
      const be = s1 + t * (s2 - s1);
      if (be > 0) breakevens.push(+be.toFixed(2));
    }
  }
  const dedupedBreakevens = Array.from(new Set(breakevens.map((b) => +b.toFixed(2)))).sort(
    (a, b) => a - b
  );

  // Target Basis Evaluation
  const pctOfMaxProfitApplicable =
    isMaxProfitBounded &&
    maxPossibleNetProfitUsd !== null &&
    maxPossibleNetProfitUsd > 0;
  const pctOfMaxProfitLabel = pctOfMaxProfitApplicable
    ? `${configuredTargetPct}% of Max Possible Net Profit ($${maxPossibleNetProfitUsd!.toFixed(2)})`
    : 'NOT APPLICABLE (Unbounded Max Profit)';

  let configuredTargetUsd: number | null = null;
  let requiresAlternativeTargetBasis = false;

  const marginRequiredUsd =
    Number.isFinite(Number(input.marginRequiredUsd)) &&
    Number(input.marginRequiredUsd) > 0
      ? Number(input.marginRequiredUsd)
      : +totalEstimatedPremiumMarginUsd.toFixed(2);
  const availableMarginUsd = Math.max(0, Number(input.availableMarginUsd) || 0);
  const marginUtilizationPct =
    availableMarginUsd > 0
      ? +((marginRequiredUsd / availableMarginUsd) * 100).toFixed(2)
      : 0;

  if (targetBasis === 'PCT_OF_MAX_PROFIT') {
    if (pctOfMaxProfitApplicable && maxPossibleNetProfitUsd !== null) {
      configuredTargetUsd = +(maxPossibleNetProfitUsd * (configuredTargetPct / 100)).toFixed(4);
    } else {
      requiresAlternativeTargetBasis = true;
      blockReasons.push(
        '50% of Max Profit target is NOT APPLICABLE because strategy max profit is unbounded. Select Fixed Net USD, % of Premium Paid, or % of Margin ROI target basis before activating.'
      );
    }
  } else if (targetBasis === 'FIXED_NET_USD') {
    if (alternativeTargetValue && alternativeTargetValue > 0) {
      configuredTargetUsd = +alternativeTargetValue.toFixed(4);
    } else {
      requiresAlternativeTargetBasis = true;
      blockReasons.push('Fixed Net USD target basis requires a positive USD profit target.');
    }
  } else if (targetBasis === 'PREMIUM_ROI_PCT') {
    const premBase = Math.abs(netDebitOrCreditUsd);
    const pct = alternativeTargetValue ?? configuredTargetPct;
    if (premBase > 0 && pct > 0) {
      configuredTargetUsd = +(premBase * (pct / 100)).toFixed(4);
    } else {
      requiresAlternativeTargetBasis = true;
      blockReasons.push('Premium ROI target basis requires positive net option premium and target %.');
    }
  } else if (targetBasis === 'MARGIN_ROI_PCT') {
    const pct = alternativeTargetValue ?? configuredTargetPct;
    if (marginRequiredUsd > 0 && pct > 0) {
      configuredTargetUsd = +(marginRequiredUsd * (pct / 100)).toFixed(4);
    } else {
      requiresAlternativeTargetBasis = true;
      blockReasons.push('Margin ROI target basis requires positive margin requirement and target %.');
    }
  }

  const estimatedNetPnlUsd = +(grossPnlUsd - totalEstFees).toFixed(4);
  const targetProgressPct =
    configuredTargetUsd && configuredTargetUsd > 0
      ? +((estimatedNetPnlUsd / configuredTargetUsd) * 100).toFixed(2)
      : 0;
  const remainingEstimatedProfitToTargetUsd =
    configuredTargetUsd && configuredTargetUsd > 0
      ? +Math.max(0, configuredTargetUsd - estimatedNetPnlUsd).toFixed(4)
      : null;
  const isProfitTargetReached =
    configuredTargetUsd !== null &&
    configuredTargetUsd > 0 &&
    estimatedNetPnlUsd >= configuredTargetUsd;

  const valuationSource: OptionValuationSource = allExchangeConfirmed
    ? 'EXCHANGE_CONFIRMED'
    : 'ESTIMATED_MODEL';

  return {
    isMaxProfitBounded,
    maxProfitStatus,
    maxPossibleGrossProfitUsd,
    maxPossibleNetProfitUsd,
    isMaxLossBounded,
    maxLossStatus,
    maxDefinedLossUsd,
    breakevens: dedupedBreakevens,
    netDebitOrCreditUsd: +netDebitOrCreditUsd.toFixed(4),
    isNetCredit: netDebitOrCreditUsd >= 0,
    grossPnlUsd: +grossPnlUsd.toFixed(4),
    entryFeesUsd: +totalEntryFeesUsd.toFixed(4),
    estimatedExitFeesUsd: +totalEstimatedExitFeesUsd.toFixed(4),
    totalEstimatedFeesUsd: +totalEstFees.toFixed(4),
    estimatedNetPnlUsd,
    realizedNetPnlUsd: +realizedNetPnlUsd.toFixed(4),
    targetBasis,
    pctOfMaxProfitApplicable,
    pctOfMaxProfitLabel,
    configuredTargetPct,
    alternativeTargetValue,
    configuredTargetUsd,
    targetProgressPct,
    remainingEstimatedProfitToTargetUsd,
    isProfitTargetReached,
    marginRequiredUsd: +marginRequiredUsd.toFixed(2),
    availableMarginUsd: +availableMarginUsd.toFixed(2),
    marginUtilizationPct,
    activationBlocked: blockReasons.length > 0,
    requiresAlternativeTargetBasis,
    blockReasons,
    hasUndefinedRiskShortLeg,
    valuationSource,
  };
}

/**
 * Deterministic Strategy-Level Emergency Risk Monitor (Module 1):
 * Strictly separate from individual-leg stop-loss (NO per-leg SL is ever created or permitted).
 * Operates independently of AI availability.
 */
export function evaluateStrategyEmergencyRisk(params: {
  payoffMetrics: OptionsPayoffMetrics;
  policy?: Partial<OptionsEmergencyRiskPolicy>;
  accountTotalMarginUsedUsd?: number;
  accountTotalWalletEquityUsd?: number;
  legs?: Array<{ symbol?: string; type: 'CALL' | 'PUT'; action: 'BUY' | 'SELL'; contracts: number }>;
}): StrategyEmergencyEvaluation {
  const policy: OptionsEmergencyRiskPolicy = {
    ...DEFAULT_OPTIONS_EMERGENCY_POLICY,
    ...(params.policy || {}),
  };

  const reasons: string[] = [];
  const pm = params.payoffMetrics;
  const pnl = pm.estimatedNetPnlUsd;
  const strategyDrawdownPct = computeOptionsDrawdownPct({
    netUnrealizedPnlUsd: pnl,
    maxDefinedLossUsd: pm.maxDefinedLossUsd,
    totalBasketMarginUsd: pm.marginRequiredUsd,
  });

  const totalEq = Math.max(0, Number(params.accountTotalWalletEquityUsd) || 0);
  const totalUsed = Math.max(0, Number(params.accountTotalMarginUsedUsd) || 0);
  const accountMarginUtilPct =
    totalEq > 0
      ? +((totalUsed / totalEq) * 100).toFixed(2)
      : pm.marginUtilizationPct;

  const unhedgedShortSymbols: string[] = [];
  if (Array.isArray(params.legs)) {
    const shortCalls = params.legs.filter((l) => l.type === 'CALL' && l.action === 'SELL');
    const longCalls = params.legs.filter((l) => l.type === 'CALL' && l.action === 'BUY');
    const shortPuts = params.legs.filter((l) => l.type === 'PUT' && l.action === 'SELL');
    const longPuts = params.legs.filter((l) => l.type === 'PUT' && l.action === 'BUY');
    const scQty = shortCalls.reduce((s, l) => s + l.contracts, 0);
    const lcQty = longCalls.reduce((s, l) => s + l.contracts, 0);
    const spQty = shortPuts.reduce((s, l) => s + l.contracts, 0);
    const lpQty = longPuts.reduce((s, l) => s + l.contracts, 0);
    if (scQty > lcQty) {
      shortCalls.forEach((l) => l.symbol && unhedgedShortSymbols.push(l.symbol));
    }
    if (spQty > lpQty) {
      shortPuts.forEach((l) => l.symbol && unhedgedShortSymbols.push(l.symbol));
    }
  }

  let triggered = false;

  if (policy.enabled) {
    if (
      policy.maxStrategyLossUsd !== null &&
      policy.maxStrategyLossUsd > 0 &&
      pnl <= -Math.abs(policy.maxStrategyLossUsd)
    ) {
      triggered = true;
      reasons.push(
        `Strategy net drawdown ($${pnl.toFixed(2)}) breached hard strategy emergency cap (-$${Math.abs(policy.maxStrategyLossUsd).toFixed(2)}).`
      );
    }

    if (
      policy.maxDrawdownPctOfMargin !== null &&
      policy.maxDrawdownPctOfMargin > 0 &&
      strategyDrawdownPct >= policy.maxDrawdownPctOfMargin
    ) {
      triggered = true;
      reasons.push(
        `Strategy drawdown ${strategyDrawdownPct.toFixed(1)}% of margin/risk reached emergency limit (${policy.maxDrawdownPctOfMargin}%).`
      );
    }

    if (
      accountMarginUtilPct >= policy.marginExhaustionCeilingPct &&
      accountMarginUtilPct > 0
    ) {
      triggered = true;
      reasons.push(
        `Account margin utilization ${accountMarginUtilPct.toFixed(1)}% breached emergency ceiling (${policy.marginExhaustionCeilingPct}%).`
      );
    }
  }

  if (policy.unhedgedShortAlert && unhedgedShortSymbols.length > 0) {
    reasons.push(
      `Warning: Unhedged short exposure detected (${unhedgedShortSymbols.join(', ')}) — undefined risk monitor active.`
    );
  }

  const severity: StrategyEmergencyEvaluation['severity'] = triggered
    ? 'EMERGENCY'
    : reasons.length > 0 || strategyDrawdownPct >= 30
    ? 'WARNING'
    : 'NORMAL';

  return {
    triggered,
    severity,
    shouldExitAllLegs: triggered && policy.autoTriggerCoordinatedExit,
    reasons,
    accountMarginUtilPct,
    strategyDrawdownPct,
    unhedgedShortSymbols,
  };
}

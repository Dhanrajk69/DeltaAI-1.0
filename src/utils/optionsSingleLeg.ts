import type { OptionStrategyName } from '../types';

export const SINGLE_LEG_MIN_RISK_PCT = 1;
export const SINGLE_LEG_MAX_RISK_PCT = 2;
export const SINGLE_LEG_DEFAULT_RISK_PCT = 1;
export const SINGLE_LEG_DEFAULT_STOP_PCT = 50;
export const SINGLE_LEG_MIN_RR_RATIO = 2;

export const SINGLE_LEG_STRATEGIES: readonly OptionStrategyName[] = ['Long Call', 'Long Put'] as const;

export function isSingleLegOptionStrategy(strategyName?: string | null): boolean {
  const norm = String(strategyName || '').trim().toLowerCase();
  return norm === 'long call' || norm === 'long put';
}

export function clampSingleLegRiskPercent(rawRiskPct?: number | null): number {
  const n = Number(rawRiskPct);
  if (!Number.isFinite(n) || n <= 0) return SINGLE_LEG_DEFAULT_RISK_PCT;
  return +Math.min(SINGLE_LEG_MAX_RISK_PCT, Math.max(SINGLE_LEG_MIN_RISK_PCT, n)).toFixed(2);
}

export interface SingleLegRiskSizingInput {
  accountBalanceUsd: number;
  riskPercent?: number | null;
  entryPremium: number;
  contractMultiplier: number;
  stopLossPct?: number | null;
}

export interface SingleLegRiskSizingResult {
  accountBalanceUsd: number;
  riskPercent: number;
  maxRiskUsd: number;
  twoPctCapUsd: number;
  entryPremium: number;
  contractMultiplier: number;
  riskPerContractUsd: number;
  lots: number;
  maxDefinedLossUsd: number;
  oneLotMaxLossUsd: number;
  actualRiskPctOfBalance: number;
  exceedsTwoPctForOneLot: boolean;
  exceedsSelectedCapForOneLot: boolean;
  canExecute: boolean;
  blockReason: string | null;
  /** Minimum 1:2 Risk-to-Reward (2R) Suggestion metrics */
  rrRatioMin: number;
  suggestedStopLossPct: number;
  suggestedStopPremium: number;
  suggestedExitRiskUsd: number;
  suggestedTwoRTargetPremium: number;
  suggestedTwoRTargetProfitUsd: number;
  fullDefinedTwoRTargetPremium: number;
  fullDefinedTwoRProfitUsd: number;
  recommendedPremiumRoiTargetPct: number;
}

/**
 * Pure deterministic 1%-2% risk-based lot sizing & minimum 1:2 R:R suggestion
 * for defined-risk Single-Leg Long Call / Long Put orders.
 *
 * Exact formula:
 * - maxRiskUSD = accountBalance * (riskPercent / 100)   [riskPercent clamped strictly 1%..2%, default 1%]
 * - riskPerContract = entryPremium * contractMultiplier
 * - lots = Math.floor(maxRiskUSD / riskPerContract)
 * - Blocks order if lots < 1 or if 1 lot exceeds 2% max risk cap ('Risk exceeds 2% cap for 1 lot').
 */
export function calculateSingleLegRiskSizing(
  input: SingleLegRiskSizingInput
): SingleLegRiskSizingResult {
  const accountBalanceUsd = Math.max(0, Number(input.accountBalanceUsd) || 0);
  const riskPercent = clampSingleLegRiskPercent(input.riskPercent);
  const entryPremium = Math.max(0, Number(input.entryPremium) || 0);
  const contractMultiplier =
    Number(input.contractMultiplier) > 0 && Number.isFinite(Number(input.contractMultiplier))
      ? Number(input.contractMultiplier)
      : 0.001;

  const maxRiskUsd = +(accountBalanceUsd * (riskPercent / 100)).toFixed(4);
  const twoPctCapUsd = +(accountBalanceUsd * 0.02).toFixed(4);
  const riskPerContractUsd = +(entryPremium * contractMultiplier).toFixed(6);

  const lots =
    accountBalanceUsd > 0 && riskPerContractUsd > 0
      ? Math.floor(maxRiskUsd / riskPerContractUsd)
      : 0;

  const oneLotMaxLossUsd = +riskPerContractUsd.toFixed(2);
  const exceedsTwoPctForOneLot =
    accountBalanceUsd <= 0 || riskPerContractUsd <= 0 || riskPerContractUsd > twoPctCapUsd + 1e-6;
  const exceedsSelectedCapForOneLot =
    accountBalanceUsd <= 0 || riskPerContractUsd <= 0 || lots < 1;

  let blockReason: string | null = null;
  if (accountBalanceUsd <= 0) {
    blockReason = 'Insufficient active account balance for single-leg lot sizing.';
  } else if (riskPerContractUsd <= 0) {
    blockReason = 'Valid option entry premium and contract multiplier are required.';
  } else if (exceedsTwoPctForOneLot) {
    blockReason = 'Risk exceeds 2% cap for 1 lot';
  } else if (lots < 1) {
    blockReason = `Risk exceeds ${riskPercent.toFixed(1)}% cap for 1 lot ($${riskPerContractUsd.toFixed(2)} > $${maxRiskUsd.toFixed(2)}). Increase risk cap up to 2% or wait for a lower-premium strike.`;
  }

  const canExecute = !exceedsTwoPctForOneLot && !exceedsSelectedCapForOneLot && lots >= 1;
  const maxDefinedLossUsd = +(lots * riskPerContractUsd).toFixed(2);
  const effectiveLotsForRr = Math.max(1, lots);
  const rrDefinedRiskBaseUsd = +(effectiveLotsForRr * riskPerContractUsd).toFixed(2);
  const actualRiskPctOfBalance =
    accountBalanceUsd > 0 ? +((maxDefinedLossUsd / accountBalanceUsd) * 100).toFixed(2) : 0;

  const rawStopPct = Number(input.stopLossPct);
  const suggestedStopLossPct =
    Number.isFinite(rawStopPct) && rawStopPct >= 10 && rawStopPct <= 90
      ? Math.round(rawStopPct)
      : SINGLE_LEG_DEFAULT_STOP_PCT;

  const stopRatio = suggestedStopLossPct / 100;
  const suggestedStopPremium = +(entryPremium * (1 - stopRatio)).toFixed(2);
  const suggestedExitRiskUsd = +(rrDefinedRiskBaseUsd * stopRatio).toFixed(2);
  const suggestedTwoRTargetPremium = +(entryPremium * (1 + SINGLE_LEG_MIN_RR_RATIO * stopRatio)).toFixed(2);
  const suggestedTwoRTargetProfitUsd = +(suggestedExitRiskUsd * SINGLE_LEG_MIN_RR_RATIO).toFixed(2);

  // Full defined-risk 1:2 R:R (target >= 2x full premium paid)
  const fullDefinedTwoRTargetPremium = +(entryPremium * (1 + SINGLE_LEG_MIN_RR_RATIO)).toFixed(2);
  const fullDefinedTwoRProfitUsd = +(rrDefinedRiskBaseUsd * SINGLE_LEG_MIN_RR_RATIO).toFixed(2);

  return {
    accountBalanceUsd: +accountBalanceUsd.toFixed(2),
    riskPercent,
    maxRiskUsd: +maxRiskUsd.toFixed(2),
    twoPctCapUsd: +twoPctCapUsd.toFixed(2),
    entryPremium: +entryPremium.toFixed(2),
    contractMultiplier,
    riskPerContractUsd: +riskPerContractUsd.toFixed(4),
    lots,
    maxDefinedLossUsd,
    oneLotMaxLossUsd,
    actualRiskPctOfBalance,
    exceedsTwoPctForOneLot,
    exceedsSelectedCapForOneLot,
    canExecute,
    blockReason,
    rrRatioMin: SINGLE_LEG_MIN_RR_RATIO,
    suggestedStopLossPct,
    suggestedStopPremium,
    suggestedExitRiskUsd,
    suggestedTwoRTargetPremium,
    suggestedTwoRTargetProfitUsd,
    fullDefinedTwoRTargetPremium,
    fullDefinedTwoRProfitUsd,
    recommendedPremiumRoiTargetPct: 200,
  };
}

export interface ValidateSingleLegOrderInput {
  strategyName?: string | null;
  optionType: 'CALL' | 'PUT' | string;
  side?: 'buy' | 'sell' | 'BUY' | 'SELL' | 'LONG' | 'SHORT' | string;
  action?: 'BUY' | 'SELL' | string;
  accountBalanceUsd: number;
  riskPercent?: number | null;
  entryPremium: number;
  contractMultiplier: number;
  requestedLots?: number | null;
}

export interface ValidateSingleLegOrderResult {
  valid: boolean;
  code?: 'NAKED_SHORT_OPTION_PROHIBITED' | 'INVALID_OPTION_TYPE' | 'RISK_EXCEEDS_2PCT_CAP' | 'RISK_SIZING_BLOCKED';
  error?: string;
  sizing?: SingleLegRiskSizingResult;
}

/**
 * Enforces strictly defined-risk single-leg Long Call / Long Put execution rules:
 * 1) Naked short calls and naked short puts (any 1-leg SELL/SHORT) are unconditionally prohibited.
 * 2) Lot size is determined by 1%-2% risk cap; orders where lots < 1 or 1 lot > 2% equity are blocked.
 */
export function validateSingleLegOptionOrder(
  input: ValidateSingleLegOrderInput
): ValidateSingleLegOrderResult {
  const normSide = String(input.side || input.action || 'BUY').trim().toUpperCase();
  if (normSide === 'SELL' || normSide === 'SHORT') {
    return {
      valid: false,
      code: 'NAKED_SHORT_OPTION_PROHIBITED',
      error:
        'Naked short calls and naked short puts are prohibited in Single-Leg Options Lab. Only defined-risk Long Call and Long Put (BUY) strategies are permitted.',
    };
  }

  const stratLower = String(input.strategyName || '').trim().toLowerCase();
  const optTypeUpper = String(input.optionType || '').trim().toUpperCase();
  const normalizedType = optTypeUpper.startsWith('P') ? 'PUT' : optTypeUpper.startsWith('C') ? 'CALL' : '';
  if (!normalizedType) {
    return {
      valid: false,
      code: 'INVALID_OPTION_TYPE',
      error: 'Single-leg option must explicitly specify CALL or PUT.',
    };
  }
  if (stratLower === 'long call' && normalizedType !== 'CALL') {
    return {
      valid: false,
      code: 'INVALID_OPTION_TYPE',
      error: 'Long Call strategy requires a CALL option contract.',
    };
  }
  if (stratLower === 'long put' && normalizedType !== 'PUT') {
    return {
      valid: false,
      code: 'INVALID_OPTION_TYPE',
      error: 'Long Put strategy requires a PUT option contract.',
    };
  }

  const sizing = calculateSingleLegRiskSizing({
    accountBalanceUsd: input.accountBalanceUsd,
    riskPercent: input.riskPercent,
    entryPremium: input.entryPremium,
    contractMultiplier: input.contractMultiplier,
  });

  if (!sizing.canExecute) {
    return {
      valid: false,
      code: sizing.exceedsTwoPctForOneLot ? 'RISK_EXCEEDS_2PCT_CAP' : 'RISK_SIZING_BLOCKED',
      error: sizing.blockReason || 'Risk exceeds 2% cap for 1 lot',
      sizing,
    };
  }

  if (
    Number.isFinite(Number(input.requestedLots)) &&
    Number(input.requestedLots) > 0 &&
    Number(input.requestedLots) * sizing.riskPerContractUsd > sizing.twoPctCapUsd + 1e-6
  ) {
    return {
      valid: false,
      code: 'RISK_EXCEEDS_2PCT_CAP',
      error: 'Risk exceeds 2% cap for 1 lot',
      sizing,
    };
  }

  return {
    valid: true,
    sizing,
  };
}

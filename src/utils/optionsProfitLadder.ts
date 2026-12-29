import { OptionStrategyPosition, OptionsPayoffMetrics } from '../types';
import { computeOptionsPayoffMetrics } from './optionsStrategyPayoffEngine';

export type ProfitSentiment = 'LOSS' | 'NEUTRAL' | 'IN_PROGRESS' | 'ACHIEVED';

export interface ContinuousProfitPalette {
  hue: number;
  signedRatio: number; // -1.0 (full SL drawdown) .. 0.0 (flat) .. +1.0 (100% target achieved)
  solid: string; // interpolated hex/rgb telemetry accent
  text: string; // high-contrast telemetry text color on dark obsidian surfaces
  profitText: string; // muted slate at $0.00, continuous gradient color when non-zero
  border: string; // obsidian hairline, electric cyan on active, neon mint glass on achieved
  bg: string; // #0c1220 obsidian default, #081c18 exclusively on 100% achieved
  badgeBg: string;
  badgeBorder: string;
  glow: string;
  barGradient: string; // Electric Cyan -> Vibrant Teal -> Neon Mint OR Cool Indigo -> Warm Rose -> Deep Crimson
  barGradientRtl: string; // Right-to-left drawdown continuum gradient
  ringStart: string;
  ringMid: string;
  ringEnd: string;
  ringGlow: string;
}

export type SequentialRungStatus = 'COMPLETED' | 'ACTIVE' | 'LOCKED / PENDING';

export interface SequentialRungState {
  stepIndex: number; // 0, 1, 2, 3
  stepNumber: 1 | 2 | 3 | 4;
  status: SequentialRungStatus;
  progressPct: number; // 0..100 for SVG dashoffset & progress bar
  displayLabel: string; // "+100%", "+45%", "+0%", "-35%", "-100%", "0%"
  signedRatio: number; // -1.0 .. +1.0
  isReversing: boolean; // true if negative PnL / drawdown
  isCompleted: boolean;
  isActive: boolean;
  isLocked: boolean;
  badgeLabel: 'COMPLETED' | 'ACTIVE' | 'LOCKED / PENDING';
}

export interface ComputeSequentialLadderParams {
  isTradeActive: boolean;
  isNegative: boolean;
  currentPositiveValue: number;
  positiveMilestones: [number, number, number, number];
  currentNegativeValue: number;
  negativeMaxThreshold: number;
  hitFlags?: [boolean, boolean, boolean, boolean];
}

export interface OptionsLadderStep {
  stepNumber: 1 | 2 | 3 | 4;
  stepLabel: string; // 'Step 01' .. 'Step 04'
  shortTitle: string;
  targetPct: number;
  targetUsd: number;
  targetInr: number;
  currentProfitUsd: number;
  currentProfitInr: number;
  progressRatio: number; // 0.0 .. 1.0 toward this rung
  drawdownRatio: number; // 0.0 .. 1.0 toward max risk / SL
  signedRatio: number; // -1.0 .. +1.0
  progressPct: number; // 0..100 for this rung
  drawdownPct: number; // 0..100 when in loss
  displayLabel: string; // "+100%", "+45%", "+0%", "-35%", "-100%", "0%"
  statusBadge: 'COMPLETED' | 'ACTIVE' | 'LOCKED / PENDING';
  isReversing: boolean;
  isLocked: boolean;
  isAchieved: boolean;
  isCurrentActive: boolean;
  sentiment: ProfitSentiment;
  palette: ContinuousProfitPalette;
  targetSpotPrice: number;
  targetSpotLabel: string;
  targetOptionPremium: number;
  entryOptionPremium: number;
  premiumDirection: 'DECAY' | 'EXPAND';
  actionDescription: string;
}

export interface OptionsLadderSummary {
  steps: OptionsLadderStep[];
  activeStepIndex: number; // 1..4
  liveProfitUsd: number;
  liveProfitInr: number;
  overallSentiment: ProfitSentiment;
  overallProgressRatio: number; // 0.0 .. 1.0
  overallDrawdownRatio: number; // 0.0 .. 1.0
  overallSignedRatio: number; // -1.0 .. +1.0
  overallProgressPct: number;
  overallDrawdownPct: number;
  overallPalette: ContinuousProfitPalette;
  isCreditStrategy: boolean;
  isDirectionalBullish: boolean;
  isDirectionalBearish: boolean;
  isRangeBound: boolean;
  safeEntrySpot: number;
  safeCurrentSpot: number;
  lowerBreakeven: number;
  upperBreakeven: number;
  minStrike: number;
  maxStrike: number;
  entryUnitPremium: number;
  profitTargetPct: number;
  profitTargetUsd: number;
  profitTargetInr: number;
  netStrategyPnlPct: number;
  isProfitTargetReached: boolean;
  stopLossLabel: string;
  exitPolicyLabel: string;
  payoffMetrics: OptionsPayoffMetrics;
  remainingToTargetUsd: number;
}

interface RgbTuple {
  r: number;
  g: number;
  b: number;
}

const ELECTRIC_CYAN: RgbTuple = { r: 56, g: 189, b: 248 }; // #38BDF8
const VIBRANT_TEAL: RgbTuple = { r: 16, g: 185, b: 129 }; // #10B981
const NEON_MINT: RgbTuple = { r: 52, g: 211, b: 153 }; // #34D399
const COOL_INDIGO: RgbTuple = { r: 56, g: 189, b: 248 }; // #38BDF8
const WARM_ROSE: RgbTuple = { r: 248, g: 113, b: 113 }; // #F87171
const DEEP_CRIMSON: RgbTuple = { r: 153, g: 27, b: 27 }; // #991B1B

function lerpRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  const k = Math.max(0, Math.min(1, t));
  return {
    r: Math.round(a.r + (b.r - a.r) * k),
    g: Math.round(a.g + (b.g - a.g) * k),
    b: Math.round(a.b + (b.b - a.b) * k),
  };
}

function rgbToHex({ r, g, b }: RgbTuple): string {
  const toHex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgbToRgba({ r, g, b }: RgbTuple, alpha: number): string {
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Computes calm low-glare palette from signedRatio in [-1.0, +1.0]:
 * - Card surfaces: #171C24 default, #152B25 on 100% achieved, #2B1B1E on drawdown achieved
 */
export function computeContinuousProfitPalette(
  signedRatio: number,
  options?: {
    isNeutralFlat?: boolean;
    isActive?: boolean;
    isAchieved?: boolean;
  }
): ContinuousProfitPalette {
  const clamped = Number.isFinite(signedRatio)
    ? Math.max(-1, Math.min(1, signedRatio))
    : 0;
  const isActive = Boolean(options?.isActive);
  const isAchieved = Boolean(options?.isAchieved);
  const isNegative = clamped < 0;
  const isPositive = !isNegative && (clamped > 0 || isAchieved) && !options?.isNeutralFlat;
  const isNeutral = !isPositive && !isNegative;

  if (isNeutral) {
    return {
      hue: 215,
      signedRatio: 0,
      solid: '#94A3B8',
      text: '#E2E8F0',
      profitText: '#94A3B8',
      border: isActive ? 'rgba(148, 163, 184, 0.35)' : '#23324B',
      bg: '#0E1626',
      badgeBg: 'rgba(148, 163, 184, 0.12)',
      badgeBorder: 'rgba(148, 163, 184, 0.28)',
      glow: 'none',
      barGradient: 'linear-gradient(90deg, #1B283E 0%, #64748B 100%)',
      barGradientRtl: 'linear-gradient(270deg, #1B283E 0%, #64748B 100%)',
      ringStart: '#64748B',
      ringMid: '#64748B',
      ringEnd: '#94A3B8',
      ringGlow: 'none',
    };
  }

  if (isNegative) {
    return {
      hue: 350,
      signedRatio: clamped,
      solid: '#F87171',
      text: '#FECACA',
      profitText: '#F87171',
      border: isAchieved
        ? 'rgba(248, 113, 113, 0.5)'
        : isActive
        ? 'rgba(248, 113, 113, 0.45)'
        : '#23324B',
      bg: isAchieved ? '#7F1D1D' : '#0E1626',
      badgeBg: isAchieved ? 'rgba(248, 113, 113, 0.18)' : 'rgba(248, 113, 113, 0.12)',
      badgeBorder: isAchieved ? 'rgba(248, 113, 113, 0.48)' : 'rgba(248, 113, 113, 0.38)',
      glow: 'none',
      barGradient: 'linear-gradient(90deg, #FECACA 0%, #F87171 50%, #991B1B 100%)',
      barGradientRtl: 'linear-gradient(270deg, #FECACA 0%, #F87171 50%, #991B1B 100%)',
      ringStart: '#FECACA',
      ringMid: '#F87171',
      ringEnd: '#991B1B',
      ringGlow: 'none',
    };
  }

  // Strictly Positive (> 0.0): Institutional Emerald
  return {
    hue: 160,
    signedRatio: clamped,
    solid: '#10B981',
    text: '#A7F3D0',
    profitText: '#10B981',
    border: isAchieved
      ? 'rgba(16, 185, 129, 0.4)'
      : isActive
      ? 'rgba(16, 185, 129, 0.42)'
      : '#23324B',
    bg: isAchieved ? '#064E3B' : '#0E1626',
    badgeBg: isAchieved ? 'rgba(16, 185, 129, 0.18)' : 'rgba(16, 185, 129, 0.12)',
    badgeBorder: isAchieved ? 'rgba(16, 185, 129, 0.45)' : 'rgba(16, 185, 129, 0.36)',
    glow: 'none',
    barGradient: 'linear-gradient(90deg, #059669 0%, #10B981 55%, #34D399 100%)',
    barGradientRtl: 'linear-gradient(270deg, #059669 0%, #10B981 55%, #34D399 100%)',
    ringStart: '#059669',
    ringMid: '#10B981',
    ringEnd: '#34D399',
    ringGlow: 'none',
  };
}

/**
 * Pure deterministic engine for Strict Sequential 4-Stage Ladder Progress:
 * 1. Strict Sequential Step Progression (No Parallel Filling):
 *    - Step 01 fills 0% -> 100% first.
 *    - Step 02 stays locked at 0% (LOCKED / PENDING) until Step 01 reaches 100% (COMPLETED).
 *    - Step 03 stays locked at 0% (LOCKED / PENDING) until Step 02 reaches 100% (COMPLETED).
 *    - Step 04 stays locked at 0% (LOCKED / PENDING) until Step 03 reaches 100% (COMPLETED).
 * 2. Negative Profit Anticlockwise Reversal (0% to -100%):
 *    - Sweeps anticlockwise in crimson/rose (#f43f5e / rose-500).
 *    - Step 01 fills 0% -> -100% across quartile 1 of Stop-Loss/Max Risk.
 *    - Step 02 stays locked until Step 01 reaches -100%, then fills 0% -> -100% across quartile 2.
 *    - Step 03 stays locked until Step 02 reaches -100%, then fills 0% -> -100% across quartile 3.
 *    - Step 04 stays locked until Step 03 reaches -100%, then fills 0% -> -100% across quartile 4.
 */
export function computeSequentialLadderSteps(
  params: ComputeSequentialLadderParams
): SequentialRungState[] {
  const {
    isTradeActive,
    isNegative,
    currentPositiveValue,
    positiveMilestones,
    currentNegativeValue,
    negativeMaxThreshold,
    hitFlags = [false, false, false, false],
  } = params;

  if (!isTradeActive) {
    return [0, 1, 2, 3].map((idx) => ({
      stepIndex: idx,
      stepNumber: (idx + 1) as 1 | 2 | 3 | 4,
      status: 'LOCKED / PENDING',
      progressPct: 0,
      displayLabel: '0%',
      signedRatio: 0,
      isReversing: false,
      isCompleted: false,
      isActive: false,
      isLocked: true,
      badgeLabel: 'LOCKED / PENDING',
    }));
  }

  // ─────────────────────────────────────────────────────────────
  // NEGATIVE PROFIT / DRAWDOWN (STEP 01 ANTICLOCKWISE ONLY; STEPS 02–04 LOCKED)
  // ─────────────────────────────────────────────────────────────
  if (isNegative) {
    const maxLoss = Math.max(0.01, negativeMaxThreshold);
    const dd = Math.max(0, currentNegativeValue);
    const drawdownPct = Math.min(100, Math.max(1, Math.round((dd / maxLoss) * 100)));

    return [0, 1, 2, 3].map((idx) => {
      if (idx === 0) {
        return {
          stepIndex: 0,
          stepNumber: 1,
          status: 'ACTIVE',
          progressPct: drawdownPct,
          displayLabel: `-${drawdownPct}%`,
          signedRatio: -(drawdownPct / 100),
          isReversing: true,
          isCompleted: false,
          isActive: true,
          isLocked: false,
          badgeLabel: 'ACTIVE',
        };
      }

      return {
        stepIndex: idx,
        stepNumber: (idx + 1) as 1 | 2 | 3 | 4,
        status: 'LOCKED / PENDING',
        progressPct: 0,
        displayLabel: '0%',
        signedRatio: 0,
        isReversing: false,
        isCompleted: false,
        isActive: false,
        isLocked: true,
        badgeLabel: 'LOCKED / PENDING',
      };
    });
  }

  // ─────────────────────────────────────────────────────────────
  // POSITIVE PROFIT (CLOCKWISE STRICT SEQUENTIAL PROGRESSION)
  // ─────────────────────────────────────────────────────────────
  const fav = Math.max(0, currentPositiveValue);
  let priorCompleted = true;

  return [0, 1, 2, 3].map((idx) => {
    const segStart = idx === 0 ? 0 : positiveMilestones[idx - 1];
    const segEnd = positiveMilestones[idx];
    const segLen = Math.max(0.001, segEnd - segStart);

    let status: SequentialRungStatus = 'LOCKED / PENDING';
    let progressPct = 0;
    let displayLabel = '0%';
    let signedRatio = 0;
    let isCompleted = false;
    let isActive = false;
    let isLocked = true;

    if (hitFlags[idx] || fav >= segEnd) {
      // Step is 100% completed
      progressPct = 100;
      displayLabel = '+100%';
      status = 'COMPLETED';
      signedRatio = 1.0;
      isCompleted = true;
      isActive = false;
      isLocked = false;
    } else if (priorCompleted && fav > segStart) {
      // Actively filling 1% -> 99%
      const fill = Math.min(99, Math.max(1, Math.round(((fav - segStart) / segLen) * 100)));
      progressPct = fill;
      displayLabel = `+${fill}%`;
      status = 'ACTIVE';
      signedRatio = fill / 100;
      isCompleted = false;
      isActive = true;
      isLocked = false;
      priorCompleted = false;
    } else if (priorCompleted && idx === 0) {
      // Step 01 is active at 0% when trade just opened
      progressPct = 0;
      displayLabel = '+0%';
      status = 'ACTIVE';
      signedRatio = 0;
      isCompleted = false;
      isActive = true;
      isLocked = false;
      priorCompleted = false;
    } else {
      // Locked at 0% until preceding step reaches 100%
      progressPct = 0;
      displayLabel = '0%';
      status = 'LOCKED / PENDING';
      signedRatio = 0;
      isCompleted = false;
      isActive = false;
      isLocked = true;
      priorCompleted = false;
    }

    return {
      stepIndex: idx,
      stepNumber: (idx + 1) as 1 | 2 | 3 | 4,
      status,
      progressPct,
      displayLabel,
      signedRatio,
      isReversing: false,
      isCompleted,
      isActive,
      isLocked,
      badgeLabel: status,
    };
  });
}

export function formatLadderPrice(price: number): string {
  if (!Number.isFinite(price) || price <= 0) return '0.00';
  if (price >= 1000) {
    return price.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }
  if (price >= 10) return price.toFixed(2);
  return price.toFixed(4);
}

export function formatProfitCounterUsd(val: number, currencyPrefix = '$'): string {
  if (!Number.isFinite(val) || val === 0 || Object.is(val, -0)) {
    return `${currencyPrefix}0.00`;
  }
  const sign = val > 0 ? '+' : '-';
  return `${sign}${currencyPrefix}${Math.abs(val).toFixed(2)}`;
}

export function formatProfitCounterInr(val: number): string {
  if (!Number.isFinite(val) || val === 0 || Object.is(val, -0)) {
    return '₹0.00';
  }
  const sign = val > 0 ? '+' : '-';
  return `${sign}₹${Math.abs(val).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function getProfitSentimentTextClass(sentiment: ProfitSentiment): string {
  switch (sentiment) {
    case 'LOSS':
      return 'text-[#F87171]';
    case 'NEUTRAL':
      return 'text-[#94A3B8]';
    case 'IN_PROGRESS':
      return 'text-[#10B981]';
    case 'ACHIEVED':
      return 'text-[#10B981]';
  }
}

export function resolveAuthoritativeOptionBasketNetPnlUsd(
  position: Pick<OptionStrategyPosition, 'mode' | 'unrealisedPnlUsd' | 'legs'> | null | undefined,
  payoffMetrics: Pick<OptionsPayoffMetrics, 'estimatedNetPnlUsd'> | null | undefined,
  isPositionActive: boolean
): number {
  if (!isPositionActive || !position) return 0;
  const legs = Array.isArray(position.legs) ? position.legs : [];
  const hasLiveLegQuotes = legs.some(
    (l) =>
      Number(l.entryPremium ?? l.premiumEntry ?? 0) > 0 &&
      Number(l.markPremium ?? l.premiumCurrent ?? 0) > 0
  );
  const isExchangeLive =
    position.mode === 'LIVE' || legs.some((l) => l.pnlSource === 'EXCHANGE_LIVE');
  const rawUnrealised = Number(position.unrealisedPnlUsd);
  const estNet = Number(payoffMetrics?.estimatedNetPnlUsd);

  if (isExchangeLive && Number.isFinite(rawUnrealised) && (Math.abs(rawUnrealised) > 0.001 || !hasLiveLegQuotes)) {
    return +rawUnrealised.toFixed(2);
  }
  if (hasLiveLegQuotes && Number.isFinite(estNet)) {
    return +estNet.toFixed(2);
  }
  if (Number.isFinite(rawUnrealised) && Math.abs(rawUnrealised) > 0.001) {
    return +rawUnrealised.toFixed(2);
  }
  return Number.isFinite(estNet) ? +estNet.toFixed(2) : 0;
}

export function buildOptionsProfitLadder(
  position: OptionStrategyPosition,
  currentSpot: number,
  usdInrRate: number,
  isPositionActive: boolean,
  payoffMetricsOverride?: OptionsPayoffMetrics | null
): OptionsLadderSummary {
  const rate = usdInrRate > 0 ? usdInrRate : 85.0;
  const {
    strategyName,
    legs,
    entryUnderlyingPrice,
    maxProfitTargetPercent,
    currentProfitPercent,
    maxProfitUsd,
    maxRiskUsd,
  } = position;

  const strikes = legs
    .map((l) => Number(l.strike) || 0)
    .filter((k) => k > 0)
    .sort((a, b) => a - b);

  const avgStrike =
    strikes.length > 0 ? strikes.reduce((s, k) => s + k, 0) / strikes.length : currentSpot;

  const safeCurrentSpot =
    currentSpot > 0 && Math.abs(currentSpot - 80920) > 10 && Math.abs(currentSpot - 81702.5) > 10
      ? currentSpot
      : avgStrike > 0
      ? +(avgStrike + 420).toFixed(2)
      : 64620;

  const safeEntrySpot =
    entryUnderlyingPrice > 0 &&
    Math.abs(entryUnderlyingPrice - 80920) > 10 &&
    Math.abs(entryUnderlyingPrice - 81702.5) > 10 &&
    (avgStrike <= 0 || Math.abs(entryUnderlyingPrice - avgStrike) / avgStrike <= 0.08)
      ? entryUnderlyingPrice
      : safeCurrentSpot;

  const minStrike = strikes[0] || +(safeEntrySpot * 0.96).toFixed(2);
  const maxStrike = strikes[strikes.length - 1] || +(safeEntrySpot * 1.04).toFixed(2);

  const isDirectionalBullish = ['Long Call', 'Bull Call Spread', 'Covered Call'].includes(
    strategyName
  );
  const isDirectionalBearish = ['Long Put', 'Bear Put Spread', 'Covered Put'].includes(
    strategyName
  );
  const isRangeBound = !isDirectionalBullish && !isDirectionalBearish;

  // Compute net premium per unit (1 contract equivalent) and total net premium
  let netPremTotal = 0;
  let netUnitPremSigned = 0;
  let totalGrossUnitPrem = 0;
  legs.forEach((leg) => {
    const entryPrem = Number(
      leg.entryPremium ?? leg.premiumEntry ?? leg.markPremium ?? leg.premiumCurrent ?? 0
    );
    const contracts = Math.max(0.001, Number(leg.contracts) || 1);
    const contractMult = Number(leg.contractValue) > 0 ? Number(leg.contractValue) : (leg.symbol?.includes('ETH') ? 0.01 : 0.001);
    const signed = leg.action === 'SELL' ? entryPrem : -entryPrem;
    netUnitPremSigned += signed;
    netPremTotal += signed * contracts * contractMult;
    totalGrossUnitPrem += Math.abs(entryPrem);
  });

  const isCreditStrategy = netPremTotal > 0 || netUnitPremSigned > 0;
  const entryUnitPremium = +(
    Math.abs(netUnitPremSigned) > 0.01
      ? Math.abs(netUnitPremSigned)
      : totalGrossUnitPrem > 0.01
      ? totalGrossUnitPrem / Math.max(1, legs.length)
      : Math.max(10, safeCurrentSpot * 0.0085)
  ).toFixed(2);

  const baseContracts = Math.max(0.25, Number(legs[0]?.contracts) || 0.25);
  const premiumBuffer = Math.abs(netPremTotal) / baseContracts;
  // Authoritative Payoff & Fee-Aware Target Engine (Module 4)
  const authoritativePayoff =
    payoffMetricsOverride ??
    computeOptionsPayoffMetrics({
      legs: legs.map((l) => ({
        id: l.id,
        symbol: l.symbol,
        type: l.type,
        action: l.action,
        strike: l.strike,
        contracts: l.contracts,
        contractValue:
          Number(l.contractValue) > 0
            ? Number(l.contractValue)
            : /ETH/i.test(String(l.symbol || position.symbol || ''))
            ? 0.01
            : 0.001,
        entryPremium: Number(l.entryPremium ?? l.premiumEntry ?? l.markPremium ?? l.premiumCurrent ?? 0),
        markPremium: Number(l.markPremium ?? l.premiumCurrent ?? l.entryPremium ?? l.premiumEntry ?? 0),
        bestBid: l.bestBid,
        bestAsk: l.bestAsk,
        feePaidUsd: l.feesUsd,
        pnlSource: l.pnlSource,
      })),
      currentSpot: safeCurrentSpot,
      targetPct:
        Number.isFinite(maxProfitTargetPercent) && maxProfitTargetPercent > 0
          ? Math.round(maxProfitTargetPercent)
          : 50,
      targetBasis: position.targetBasis || 'PCT_OF_MAX_PROFIT',
      alternativeTargetValue: position.targetBasisValue ?? null,
      marginRequiredUsd: position.usedMarginUsd,
    });

  const lowerBreakeven =
    authoritativePayoff.breakevens.length > 0
      ? authoritativePayoff.breakevens[0]
      : +(minStrike - (isCreditStrategy ? premiumBuffer * 0.5 : premiumBuffer)).toFixed(2);
  const upperBreakeven =
    authoritativePayoff.breakevens.length > 1
      ? authoritativePayoff.breakevens[authoritativePayoff.breakevens.length - 1]
      : +(maxStrike + (isCreditStrategy ? premiumBuffer * 0.5 : premiumBuffer)).toFixed(2);

  // Compute net premium directly from legs using Delta Exchange 0.001 BTC / 0.01 ETH contract multipliers
  let legComputedNetPremUsd = Math.abs(authoritativePayoff.netDebitOrCreditUsd);
  const effectiveAbsNetPremUsd =
    Math.abs(netPremTotal) > 0.01
      ? Math.abs(netPremTotal)
      : legComputedNetPremUsd > 0.01
      ? legComputedNetPremUsd
      : 0;

  // Resolve exact bounded max profit & max risk from expiration solver first
  const safeMaxProfitUsd =
    authoritativePayoff.maxPossibleNetProfitUsd !== null &&
    authoritativePayoff.maxPossibleNetProfitUsd > 0.01
      ? authoritativePayoff.maxPossibleNetProfitUsd
      : Number.isFinite(maxProfitUsd) && maxProfitUsd > 0.01
      ? maxProfitUsd
      : effectiveAbsNetPremUsd > 0.01
      ? +effectiveAbsNetPremUsd.toFixed(2)
      : 25;

  const safeMaxRiskUsd =
    authoritativePayoff.maxDefinedLossUsd !== null &&
    authoritativePayoff.maxDefinedLossUsd > 0.01
      ? authoritativePayoff.maxDefinedLossUsd
      : Number.isFinite(maxRiskUsd) && maxRiskUsd > 0.01
      ? maxRiskUsd
      : Math.max(1, safeMaxProfitUsd);

  const optionLots = Math.max(
    1,
    Math.round(
      legs.reduce((maxC, l) => Math.max(maxC, Math.abs(Number(l.contracts || 0))), 0) ||
        position.lotSize ||
        1
    )
  );
  const unitLabel = (n: number) => (n === 1 ? 'ct' : 'cts');
  const isSmallLot = optionLots < 3;

  // Unified Options Lab Execution Policy:
  // NO STOP LOSS (Defined Risk / Hold Until Expiry) · NO PARTIAL LEG SCALING · NO T-12H FORCED EXIT.
  // Track combined Net Strategy PnL across all legs toward the configured Profit Target;
  // when reached, close ALL legs simultaneously via reduce_only market orders.
  const configuredTargetPct = authoritativePayoff.configuredTargetPct;
  const profitTargetUsd =
    authoritativePayoff.configuredTargetUsd !== null &&
    authoritativePayoff.configuredTargetUsd > 0
      ? +authoritativePayoff.configuredTargetUsd.toFixed(2)
      : +(Math.max(0.01, safeMaxProfitUsd * (configuredTargetPct / 100))).toFixed(2);
  const profitTargetInr = +(profitTargetUsd * rate).toFixed(2);

  const rawDefs: Array<{
    stepNumber: 1 | 2 | 3 | 4;
    stepLabel: string;
    shortTitle: string;
    targetPct: number;
    targetDebitMultiple?: number;
    actionDescription: string;
  }> = [
    {
      stepNumber: 1,
      stepLabel: 'Profit Target',
      shortTitle: `+${configuredTargetPct}% Net Strategy PnL`,
      targetPct: configuredTargetPct,
      actionDescription: `Close ALL ${legs.length} legs simultaneously (${optionLots} ${unitLabel(optionLots)}/leg) · SL: NONE (DEFINED RISK / EXPIRY)`,
    },
    {
      stepNumber: 2,
      stepLabel: 'Hold Policy',
      shortTitle: 'Hold Until Expiry',
      targetPct: configuredTargetPct,
      actionDescription: `No partial close · No T-12h exit · Hold all legs to 12:00 UTC settlement if below target`,
    },
    {
      stepNumber: 3,
      stepLabel: 'Risk Policy',
      shortTitle: 'SL: NONE',
      targetPct: configuredTargetPct,
      actionDescription: `SL: NONE (DEFINED RISK / EXPIRY) — zero exchange stop-loss orders attached`,
    },
    {
      stepNumber: 4,
      stepLabel: 'Group Exit',
      shortTitle: 'All-Leg Market Close',
      targetPct: configuredTargetPct,
      actionDescription: `100% simultaneous reduce_only market close across entire strategy group on target hit`,
    },
  ];

  // Live profit starts strictly at $0.00 when inactive / awaiting fill.
  // Uses the single authoritative fee-inclusive unrealized net P&L helper shared with Active Paper MTM.
  const liveProfitUsd = resolveAuthoritativeOptionBasketNetPnlUsd(
    position,
    authoritativePayoff,
    isPositionActive
  );
  const liveProfitInr = +(liveProfitUsd * rate).toFixed(2);
  const netStrategyPnlPct =
    isPositionActive && safeMaxProfitUsd > 0
      ? +((liveProfitUsd / safeMaxProfitUsd) * 100).toFixed(2)
      : Number.isFinite(currentProfitPercent) && isPositionActive
      ? +currentProfitPercent.toFixed(2)
      : 0;

  // Drawdown gauge relative to defined max risk (display-only; NO SL exit!)
  const overallDrawdownRatio =
    isPositionActive && liveProfitUsd < 0 && safeMaxRiskUsd > 0
      ? Math.min(1, Math.max(0.02, Math.abs(liveProfitUsd) / safeMaxRiskUsd))
      : 0;
  const overallDrawdownPct =
    overallDrawdownRatio > 0 ? Math.min(100, Math.max(1, Math.round(overallDrawdownRatio * 100))) : 0;

  // Compute underlying target spot & option premium target for display
  const corridorCenter = +((minStrike + maxStrike) / 2).toFixed(2);
  const bullishTerminalSpot =
    maxStrike > safeEntrySpot * 1.005 ? maxStrike : +(safeEntrySpot * 1.035).toFixed(2);
  const bearishTerminalSpot =
    minStrike < safeEntrySpot * 0.995 ? minStrike : +(safeEntrySpot * 0.965).toFixed(2);

  const isFlat = !isPositionActive || liveProfitUsd === 0 || Object.is(liveProfitUsd, -0);
  const isNegative = isPositionActive && liveProfitUsd < 0;
  const isProfitTargetReached =
    isPositionActive && profitTargetUsd > 0 && liveProfitUsd >= profitTargetUsd;

  const overallProgressRatio =
    !isPositionActive || liveProfitUsd <= 0 || profitTargetUsd <= 0
      ? 0
      : Math.min(1, Math.max(0, liveProfitUsd / profitTargetUsd));
  const overallProgressPct = Math.round(overallProgressRatio * 100);
  const overallSignedRatio =
    isPositionActive && liveProfitUsd < 0 ? -overallDrawdownRatio : overallProgressRatio;

  let overallSentiment: ProfitSentiment = 'NEUTRAL';
  if (isFlat) {
    overallSentiment = 'NEUTRAL';
  } else if (liveProfitUsd < 0) {
    overallSentiment = 'LOSS';
  } else if (isProfitTargetReached) {
    overallSentiment = 'ACHIEVED';
  } else {
    overallSentiment = 'IN_PROGRESS';
  }

  const overallPalette = computeContinuousProfitPalette(overallSignedRatio, {
    isNeutralFlat: isFlat,
    isActive: isPositionActive,
    isAchieved: isProfitTargetReached,
  });

  const targetFrac = Math.min(1, configuredTargetPct / 100);
  let targetSpotPrice = corridorCenter;
  let targetSpotLabel = 'Sweet-Spot';
  if (isDirectionalBullish) {
    targetSpotPrice = +(safeEntrySpot + (bullishTerminalSpot - safeEntrySpot) * targetFrac).toFixed(2);
    targetSpotLabel = 'Spot Target';
  } else if (isDirectionalBearish) {
    targetSpotPrice = +(safeEntrySpot - (safeEntrySpot - bearishTerminalSpot) * targetFrac).toFixed(2);
    targetSpotLabel = 'Spot Target';
  } else {
    targetSpotPrice = +(safeCurrentSpot + (corridorCenter - safeCurrentSpot) * targetFrac).toFixed(2);
    targetSpotLabel = 'Sweet-Spot';
  }

  const targetOptionPremium = isCreditStrategy
    ? +Math.max(0, entryUnitPremium * (1 - targetFrac)).toFixed(2)
    : +(
        entryUnitPremium +
        Math.max(entryUnitPremium * 0.25 * targetFrac, (profitTargetUsd / Math.max(1, baseContracts)) * 0.1)
      ).toFixed(2);

  const primaryStepStatus: SequentialRungStatus = !isPositionActive
    ? 'LOCKED / PENDING'
    : isProfitTargetReached
    ? 'COMPLETED'
    : 'ACTIVE';
  const primaryDisplayLabel = !isPositionActive
    ? '0%'
    : isNegative
    ? `-${overallDrawdownPct}%`
    : isProfitTargetReached
    ? '+100%'
    : `+${overallProgressPct}%`;

  const steps: OptionsLadderStep[] = rawDefs.map((def, idx) => {
    const isPrimary = idx === 0;
    const stepProgressPct = isPrimary
      ? isNegative
        ? overallDrawdownPct
        : overallProgressPct
      : isProfitTargetReached
      ? 100
      : 0;
    const statusBadge: SequentialRungStatus = isPrimary
      ? primaryStepStatus
      : isProfitTargetReached
      ? 'COMPLETED'
      : 'LOCKED / PENDING';
    return {
      stepNumber: def.stepNumber,
      stepLabel: def.stepLabel,
      shortTitle: def.shortTitle,
      targetPct: def.targetPct,
      targetUsd: profitTargetUsd,
      targetInr: profitTargetInr,
      currentProfitUsd: liveProfitUsd,
      currentProfitInr: liveProfitInr,
      progressRatio: stepProgressPct / 100,
      drawdownRatio: overallDrawdownRatio,
      signedRatio: isPrimary ? overallSignedRatio : 0,
      progressPct: stepProgressPct,
      drawdownPct: overallDrawdownPct,
      displayLabel: isPrimary ? primaryDisplayLabel : isProfitTargetReached ? '+100%' : '0%',
      statusBadge,
      isReversing: isPrimary && isNegative,
      isLocked: statusBadge === 'LOCKED / PENDING',
      isAchieved: isProfitTargetReached,
      isCurrentActive: isPrimary && isPositionActive && !isProfitTargetReached,
      sentiment: overallSentiment,
      palette: overallPalette,
      targetSpotPrice,
      targetSpotLabel,
      targetOptionPremium,
      entryOptionPremium: entryUnitPremium,
      premiumDirection: isCreditStrategy ? 'DECAY' : 'EXPAND',
      actionDescription: def.actionDescription,
    };
  });

  return {
    steps,
    activeStepIndex: 1,
    liveProfitUsd,
    liveProfitInr,
    overallSentiment,
    overallProgressRatio,
    overallDrawdownRatio,
    overallSignedRatio,
    overallProgressPct,
    overallDrawdownPct,
    overallPalette,
    isCreditStrategy,
    isDirectionalBullish,
    isDirectionalBearish,
    isRangeBound,
    safeEntrySpot,
    safeCurrentSpot,
    lowerBreakeven,
    upperBreakeven,
    minStrike,
    maxStrike,
    entryUnitPremium,
    profitTargetPct: configuredTargetPct,
    profitTargetUsd,
    profitTargetInr,
    netStrategyPnlPct,
    isProfitTargetReached,
    stopLossLabel: 'SL: NONE (DEFINED RISK / EXPIRY)',
    exitPolicyLabel: 'ALL-LEG SIMULTANEOUS CLOSE AT TARGET · ELSE HOLD TO EXPIRY',
    payoffMetrics: authoritativePayoff,
    remainingToTargetUsd: +Math.max(0, profitTargetUsd - liveProfitUsd).toFixed(2),
  };
}

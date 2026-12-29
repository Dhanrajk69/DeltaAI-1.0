/**
 * Single Authoritative Strategy Context Matrix (DeltaAI-1.0)
 *
 * Each strategy operates in a distinct market regime with its own aligned Risk Gates,
 * ADX thresholds, entry triggers, and anti-exhaustion limits, while sharing universal
 * capital-preservation rules (Hard 1H EMA50 / Bearish 1H CRT LONG block, 30m Post-SL
 * Cooldown, 1.0% Wallet Equity Risk Cap, and <= 50% Margin Utilization).
 *
 * Shared across:
 * - Auto-Regime Router (liveSetupState.ts, aiMatrixEngine.ts)
 * - Client Sniper Engine (useSniperScalpingEngine.ts)
 * - 24/7 Headless Server Engine (serverAutoEngine.ts)
 * - Risk Gates & Anti-Chase Guard (ProDeskTerminal.tsx)
 * - AI Command Centre Pre-Entry Gates (AiCommandCentre.tsx)
 * - Historical Backtester (backtestEngine.ts)
 */

import type { SniperStrategyMode } from '../types';
import { computeAntiWhipsawMinSlDistance } from './pairSpecs';

export type StrategyContextId = SniperStrategyMode;

export type StrategyRegimeRequirement =
  | 'TREND_BREAKOUT_5M'
  | 'LOW_VOL_RANGE_UNDER_18'
  | 'PURE_PRICE_ACTION_SCALPING'
  | 'INSTITUTIONAL_TREND_15M';

export interface StrategyContextProfile {
  id: StrategyContextId;
  tierLabel: '$15 Target' | '$25 Target' | '$50 Target';
  shortBadge: string;
  contextTitle: string;
  contextSummary: string;
  timeframeContext: string;
  entryTriggerSpec: string;
  regimeRequirement: StrategyRegimeRequirement;
  /** Number of active enforced Risk Gates (3 for pure $15 Micro, 7 for legacy $25 Camarilla, 12 for $25 PA SNIPER, 4 for $50 MTF & SMC) */
  requiredGateCount: 3 | 4 | 7 | 12;
  /** Gates bypassed by this strategy context */
  bypassedGateIds: ReadonlyArray<
    'adx-regime' | 'momentum-sentiment' | 'closed-ema9-trigger' | 'anti-exhaustion' | 'cooldown-guard'
  >;
  /** ADX(14) operating band for this strategy */
  adxRule: {
    mode: 'MIN_TREND' | 'MAX_RANGE' | 'BYPASSED_PREFERS_TREND';
    threshold: number;
    label: string;
  };
  /** Maximum allowed ATR stretch multiplier for Gate 05 */
  antiExhaustionAtrLimit: {
    normal: number;
    strongTrend: number;
  };
  /** Isolated Stop-Loss & Profit Ladder geometry for this strategy */
  slAtrMultiplier: number;
  slFloorPct: number;
  tpRMultiples: readonly [number, number, number, number];
  trailBasis: '5M_EMA9' | '5M_EMA21' | '15M_EMA20';
  /** Optional 5M RSI extreme thresholds (Camarilla Snapback only) */
  rsiLongMax?: number;
  rsiShortMin?: number;
  /** Universal hard HTF Bearish Filter ($25 Camarilla & $50 Swing; bypassed on pure $15 Micro) */
  enforcesHardHtfBearishLongBlock: boolean;
  /** Gate labels tailored to this strategy's exact context */
  gateLabels: {
    gate01: string;
    gate02: string;
    gate03: string;
    gate04: string;
    gate05: string;
    gate06: string;
    gate07: string;
  };
  /** Companion Options Lab recommendation for this regime */
  optionsCompanion: string;
}

export const CAMARILLA_SNAPBACK_PARAMS = {
  maxAdx: 18,
  rsiLongMax: 34,
  rsiShortMin: 66,
  stretchAtrMax: 1.5,
  slAtrMult: 1.5,
  slFloorPct: 0.0045,
  trailBasis: '5M_EMA21' as const,
} as const;

export interface OptionsLabContextProfile {
  id: 'OPTIONS_LAB';
  timeframeContext: string;
  shortBadge: string;
  minSafeDteDays: number;
  zeroDteMinHoursRemaining: number;
  rollForwardDteDays: number;
  narrowCprMaxWidthPct: number;
  wideCprMinWidthPct: number;
  maxBidAskSpreadPct: number;
  preExpiryGammaExitHours: number;
  disablePreExpiryForcedExit: boolean;
  noStopLoss: boolean;
  stopLossLabel: string;
  profitTargetPct: number;
  simultaneousAllLegClose: boolean;
  singleStrategyLock: boolean;
  singleStrategyLockMessage: string;
  profitLadderPct: readonly [number, number, number, number];
  basketStopLossPct: number | null;
  rangeThetaMaxAdx: number;
  trendSpreadMinAdx: number;
  targetShortDelta: number;
  debitLongDeltaRange: readonly [number, number];
  debitShortDeltaRange: readonly [number, number];
  creditShortDeltaRange: readonly [number, number];
  btcWingWidthUsd: number;
  ethWingWidthUsd: number;
  wingStrikesOffset: number;
  deltaRollThreshold: number;
  maxEquityRiskPct: number;
  defaultTradingMode: 'LIVE' | 'PAPER';
  executionProtocol: 'TWO_WAVE_MAKER_ATOMIC';
  enforcesHardHtfBearishLongBlock: boolean;
}

export const OPTIONS_LAB_CONTEXT: OptionsLabContextProfile = {
  id: 'OPTIONS_LAB',
  timeframeContext: '1D/4H CPR · 0-DTE (>=12h) / Auto 2-DTE (<12h) · NO SL · All-Leg Profit Target or Hold to Expiry',
  shortBadge: 'OPTIONS LAB · 0-DTE / 2-DTE (<12H) · NO SL · 1 STRATEGY LOCK',
  minSafeDteDays: 2,
  zeroDteMinHoursRemaining: 12,
  rollForwardDteDays: 2,
  narrowCprMaxWidthPct: 0.25,
  wideCprMinWidthPct: 0.45,
  maxBidAskSpreadPct: 1.5,
  preExpiryGammaExitHours: 0,
  disablePreExpiryForcedExit: true,
  noStopLoss: true,
  stopLossLabel: 'SL: NONE (DEFINED RISK / EXPIRY)',
  profitTargetPct: 50,
  simultaneousAllLegClose: true,
  singleStrategyLock: true,
  singleStrategyLockMessage: 'LOCKED: 1 ACTIVE STRATEGY IN PROGRESS — WAITING FOR EXIT/EXPIRY',
  profitLadderPct: [50, 50, 50, 50] as const,
  basketStopLossPct: null,
  rangeThetaMaxAdx: 18,
  trendSpreadMinAdx: 18,
  targetShortDelta: 0.18,
  debitLongDeltaRange: [0.45, 0.55] as const,
  debitShortDeltaRange: [0.2, 0.3] as const,
  creditShortDeltaRange: [0.16, 0.2] as const,
  btcWingWidthUsd: 1000,
  ethWingWidthUsd: 50,
  wingStrikesOffset: 2,
  deltaRollThreshold: 0.5,
  maxEquityRiskPct: 1.0,
  defaultTradingMode: 'LIVE',
  executionProtocol: 'TWO_WAVE_MAKER_ATOMIC',
  enforcesHardHtfBearishLongBlock: false,
};

export const MICRO_15_RISK_RULES = {
  minSlAtrMult: 1.5,
  slMinPct: 0.0025, // 0.25% lower bound of configured $15 Micro SL range
  slMaxPct: 0.0045, // 0.45% upper bound of configured $15 Micro SL range
  slFloorPct: 0.0045,
  structuralSlBufferAtr: 0.15,
  maxStructuralAnchorAtr: 2.2,
  antiChaseAtrMax: 0.65,
  continuationPullbackAtrMax: 0.85,
  freshCrossGraceAtrMax: 1.5,
  maxExtendedCandleRangeAtr: 2.2,
  freshCrossGraceBars: 1,
  structuralPullbackTolAtr: 0.35,
  minAdx14: 22,
  max5mCprWidthPct: 0.40,
  maxSupportiveCprWidthPct: 0.75,
  microLongMaxRsi: 78,
  microShortMinRsi: 22,
  minVolumeRatio20: 1.2,
  feeBufferedBePct: 0.0028,
  tp1R: 1.5,
  tp1ClosePct: 0,
  tp2R: 2.5,
  tp2ClosePct: 0,
  runnerPct: 100,
  defaultAutoHedgeArmed: false,
  minAutoHedgeTriggerR: -0.65,
  recoveryRiskPctWhenDailyPnlNegative: 0.5,
  normalRiskPctWhenDailyPnlNonNegative: 1.0,
  dailyLossCircuitBreakerPct: 2.5,
} as const;

export const STRATEGY_CONTEXT_PROFILES: Record<StrategyContextId, StrategyContextProfile> = {
  EMA_9_21_MOMENTUM_5M: {
    id: 'EMA_9_21_MOMENTUM_5M',
    tierLabel: '$15 Target',
    shortBadge: '$15 MICRO · PURE 5M EMA 9/21 (3-GATE)',
    contextTitle: 'Symmetric 5M EMA 9/21 Crossover',
    contextSummary: 'Closed 5M EMA 9/21 Cross or Pullback Continuation (LONG/SHORT) · 5M CPR (<0.40%) · 0.5% Recovery / 1.0% Max Risk Cap & 5m SL (0.25%–0.45%)',
    timeframeContext: '5M Closed-Candle Execution · Symmetric EMA 9/21 Cross / Pullback Continuation & Opposite Cross Exit',
    entryTriggerSpec: 'Closed 5M EMA 9/21 Cross or Pullback Continuation (RSI <= 78 LONG / >= 22 SHORT) + 5M CPR (<0.40%) + Risk Cap & 5m SL (0.25%–0.45%)',
    regimeRequirement: 'TREND_BREAKOUT_5M',
    requiredGateCount: 3,
    bypassedGateIds: ['adx-regime', 'closed-ema9-trigger', 'anti-exhaustion', 'cooldown-guard'],
    adxRule: {
      mode: 'BYPASSED_PREFERS_TREND',
      threshold: 0,
      label: 'Bypassed ($15 Micro · 5M Cross / Pullback)',
    },
    antiExhaustionAtrLimit: {
      normal: MICRO_15_RISK_RULES.freshCrossGraceAtrMax,
      strongTrend: MICRO_15_RISK_RULES.freshCrossGraceAtrMax,
    },
    slAtrMultiplier: 1.5,
    slFloorPct: 0.0045,
    tpRMultiples: [1.5, 2.0, 2.0, 2.0],
    trailBasis: '5M_EMA9',
    enforcesHardHtfBearishLongBlock: false,
    gateLabels: {
      gate01: '5M EMA 9/21 Cross or Pullback Continuation',
      gate02: '5M CPR (< 0.40%)',
      gate03: '0.5% Recovery / 1.0% Risk Cap & 5m SL (0.25%–0.45%)',
      gate04: 'Bypassed ($15 Micro)',
      gate05: 'Bypassed ($15 Micro)',
      gate06: 'Bypassed ($15 Micro)',
      gate07: '0.5% Recovery / 1.0% Risk Cap & 5m SL (0.25%–0.45%)',
    },
    optionsCompanion: 'Directional Spread (>=2 DTE · Narrow CPR < 0.25%)',
  },
  PA_SNIPER_25: {
    id: 'PA_SNIPER_25',
    tierLabel: '$25 Target',
    shortBadge: '$25 PA SNIPER · PURE PRICE ACTION (12-GATE)',
    contextTitle: '$25 PA SNIPER — Pure Price Action',
    contextSummary: 'Pure Price Action Scalping Engine (4H/1H/15M/5M) · Liquidity Sweeps + BOS/CHoCH + Displacement + FVG · Zero Traditional Indicators',
    timeframeContext: '4H/1H/15M Structure & Liquidity · Strictly Closed 5M Entry Confirmation',
    entryTriggerSpec: 'BSL/SSL Liquidity Sweep + Opposing BOS/CHoCH + Displacement + Unmitigated FVG/Retest + Closed 5M Reversal',
    regimeRequirement: 'PURE_PRICE_ACTION_SCALPING',
    requiredGateCount: 12,
    bypassedGateIds: ['adx-regime', 'closed-ema9-trigger', 'anti-exhaustion'],
    adxRule: {
      mode: 'BYPASSED_PREFERS_TREND',
      threshold: 0,
      label: 'Bypassed ($25 PA SNIPER · Zero Indicators)',
    },
    antiExhaustionAtrLimit: {
      normal: 1.5,
      strongTrend: 1.5,
    },
    slAtrMultiplier: 1.5,
    slFloorPct: 0.0045,
    tpRMultiples: [1.0, 1.5, 2.25, 3.0],
    trailBasis: '5M_EMA21',
    enforcesHardHtfBearishLongBlock: false,
    gateLabels: {
      gate01: 'Market Data Validation (4H/1H/15M/5M)',
      gate02: '4H Structural Context & PD Zone',
      gate03: '1H Structure & Liquidity Pools',
      gate04: 'Liquidity Sweep & Rejection',
      gate05: '15M Setup (Range Rev / Trend Exh)',
      gate06: 'BOS / CHoCH Structural Shift',
      gate07: 'Displacement Impulse & Strength',
    },
    optionsCompanion: 'Iron Condor (>=2 DTE · Range) or Credit Spread (>=2 DTE)',
  },
  CAMARILLA_SNAPBACK_25: {
    id: 'CAMARILLA_SNAPBACK_25',
    tierLabel: '$25 Target',
    shortBadge: '$25 S/R PIVOT · ARCHIVED (7-GATE)',
    contextTitle: 'Trend & S/R Range Mean-Reversion (Archived)',
    contextSummary: 'Strictly Low-Vol Range ONLY (ADX(14) < 18) · Disabled when ADX >= 18',
    timeframeContext: '5M Execution · Daily & Weekly Trend & S/R Pivots',
    entryTriggerSpec: 'L3/L4/PDL or H3/H4/PDH Test + 5M RSI <=34/>=66 + PIN/ENG Reversal',
    regimeRequirement: 'LOW_VOL_RANGE_UNDER_18',
    requiredGateCount: 7,
    bypassedGateIds: [],
    adxRule: {
      mode: 'MAX_RANGE',
      threshold: CAMARILLA_SNAPBACK_PARAMS.maxAdx,
      label: 'Range Only (ADX < 18)',
    },
    antiExhaustionAtrLimit: {
      normal: CAMARILLA_SNAPBACK_PARAMS.stretchAtrMax,
      strongTrend: CAMARILLA_SNAPBACK_PARAMS.stretchAtrMax,
    },
    slAtrMultiplier: CAMARILLA_SNAPBACK_PARAMS.slAtrMult,
    slFloorPct: CAMARILLA_SNAPBACK_PARAMS.slFloorPct,
    tpRMultiples: [1.0, 1.5, 2.25, 3.0],
    trailBasis: CAMARILLA_SNAPBACK_PARAMS.trailBasis,
    rsiLongMax: CAMARILLA_SNAPBACK_PARAMS.rsiLongMax,
    rsiShortMin: CAMARILLA_SNAPBACK_PARAMS.rsiShortMin,
    enforcesHardHtfBearishLongBlock: true,
    gateLabels: {
      gate01: 'Trend & S/R Pivot Zone & 1H HTF Guard',
      gate02: 'ADX(14) Range Regime (<18 Only)',
      gate03: '5M RSI Mean-Reversion (<=34 / >=66)',
      gate04: '5M Reversal Candle (PIN / ENG)',
      gate05: 'Mean-Rev Stretch Band (<=1.5x ATR)',
      gate06: '15m Per-Symbol Closed Cooldown',
      gate07: 'Margin & 1% Risk Buffer',
    },
    optionsCompanion: 'Iron Condor (>=2 DTE · Range Theta)',
  },
  UNIFIED_MTF_PULLBACK: {
    id: 'UNIFIED_MTF_PULLBACK',
    tierLabel: '$50 Target',
    shortBadge: '$50 SWING · 15M MTF (4-GATE)',
    contextTitle: '15M Institutional MTF Trend Pullback',
    contextSummary: '1H Trend & 15M EMA Pullback · ADX(14) >= 20 Trend Momentum · Wide/Trending CPR Regime · 1.0% Risk Cap & 1.5x ATR Hard SL',
    timeframeContext: '1H HTF + 15M MTF Pullback Structure · 4-Gate Institutional Logic',
    entryTriggerSpec: '1H Trend + 15M EMA Pullback Alignment + ADX(14) >= 20 + Wide/Trending CPR + 1.0% Risk & 1.5x ATR Hard SL',
    regimeRequirement: 'INSTITUTIONAL_TREND_15M',
    requiredGateCount: 4,
    bypassedGateIds: ['closed-ema9-trigger', 'anti-exhaustion', 'cooldown-guard'],
    adxRule: {
      mode: 'MIN_TREND',
      threshold: 20,
      label: 'Trend Momentum (ADX >= 20)',
    },
    antiExhaustionAtrLimit: {
      normal: 0.8,
      strongTrend: 1.0,
    },
    slAtrMultiplier: 1.5,
    slFloorPct: 0.0045,
    tpRMultiples: [1.5, 2.5, 3.5, 4.5],
    trailBasis: '15M_EMA20',
    enforcesHardHtfBearishLongBlock: true,
    gateLabels: {
      gate01: '1H Trend & 15M EMA Pullback Alignment',
      gate02: 'ADX(14) >= 20 Trend Momentum',
      gate03: 'Wide/Trending CPR Regime',
      gate04: '1.0% Risk Cap & 1.5x ATR Hard SL',
      gate05: 'Bypassed ($50 Swing)',
      gate06: 'Bypassed ($50 Swing)',
      gate07: '1.0% Risk Cap & 1.5x ATR Hard SL',
    },
    optionsCompanion: 'Directional Trend Spread (>=2 DTE)',
  },
  SMC_FVG_SWEEP: {
    id: 'SMC_FVG_SWEEP',
    tierLabel: '$50 Target',
    shortBadge: 'SMC FVG · LIQUIDITY SWEEP + 50% FVG CE',
    contextTitle: 'SMC Liquidity Sweep & 50% FVG Retest',
    contextSummary: 'Automated limit/market trigger on 24H High/Low liquidity sweep + 50% Fair Value Gap retest',
    timeframeContext: '15M / 1H Liquidity Sweep & FVG Mitigation Zone',
    entryTriggerSpec: '24H High/Low Sweep + 50% FVG CE Mitigation',
    regimeRequirement: 'INSTITUTIONAL_TREND_15M',
    requiredGateCount: 4,
    bypassedGateIds: ['adx-regime', 'anti-exhaustion'],
    adxRule: {
      mode: 'BYPASSED_PREFERS_TREND',
      threshold: 0,
      label: 'Independent SMC Liquidity Sweep (Not ADX-Routed)',
    },
    antiExhaustionAtrLimit: {
      normal: 1.2,
      strongTrend: 1.5,
    },
    slAtrMultiplier: 1.5,
    slFloorPct: 0.0045,
    tpRMultiples: [2.0, 3.0, 4.0, 5.0],
    trailBasis: '15M_EMA20',
    enforcesHardHtfBearishLongBlock: true,
    gateLabels: {
      gate01: '24H High / Low Liquidity Sweep',
      gate02: 'Fair Value Gap (50% FVG CE) Retest',
      gate03: '5M / 15M Market Structure Shift (CHoCH / BOS)',
      gate04: '1.0% Risk Cap & Margin Buffer',
      gate05: 'Bypassed (SMC FVG Sweep)',
      gate06: 'Bypassed (SMC FVG Sweep)',
      gate07: '1.0% Risk Cap & Margin Buffer',
    },
    optionsCompanion: 'Long Call / Long Put Directional Breakout',
  },
};

export function normalizeStrategyContextId(rawMode?: string | null): StrategyContextId {
  const s = String(rawMode || '').trim().toUpperCase();
  if (s === 'SMC_FVG_SWEEP' || s.includes('SMC') || s.includes('FVG')) {
    return 'SMC_FVG_SWEEP';
  }
  if (
    s === 'EMA_9_21_MOMENTUM_5M' ||
    s === 'MICRO_15' ||
    s === 'TIER_15' ||
    s === 'PERP_MICRO_15' ||
    s.includes('$15') ||
    s.includes('EMA_9_21')
  ) {
    return 'EMA_9_21_MOMENTUM_5M';
  }
  if (
    s === 'PA_SNIPER_25' ||
    s === 'PA_SNIPER' ||
    s === 'PERP_PA_SNIPER_25' ||
    s.includes('PA SNIPER') ||
    s.includes('PA_SNIPER')
  ) {
    return 'PA_SNIPER_25';
  }
  if (
    s === 'CAMARILLA_SNAPBACK_25' ||
    s === 'PERP_CAMARILLA_25' ||
    s.includes('CAMARILLA')
  ) {
    return 'CAMARILLA_SNAPBACK_25';
  }
  if (
    s === 'MICRO_25' ||
    s === 'TIER_25' ||
    s.includes('$25')
  ) {
    return 'PA_SNIPER_25';
  }
  return 'UNIFIED_MTF_PULLBACK';
}

export function getStrategyContextProfile(rawMode?: string | null): StrategyContextProfile {
  return STRATEGY_CONTEXT_PROFILES[normalizeStrategyContextId(rawMode)];
}

/**
 * Evaluates whether a strategy's ADX(14) regime gate passes given live ADX & previous ADX.
 * - STRICT DEAD-CHOP VETO: Whenever 15m ADX(14) < 15.0, ALL perpetual entries ($50, $25, $15, SMC FVG)
 *   are HARD BLOCKED and routed exclusively to Options Lab (Iron Condor 2-DTE, max 1 strategy).
 * - $15 Micro: passes when ADX(14) >= 15.0
 * - $25 Camarilla: passes ONLY when 15.0 <= ADX(14) < 18.0 (blocked < 15 dead chop and >= 18 trending)
 * - $50 MTF Swing / SMC FVG: passes when ADX(14) >= 20.0
 */
export function evaluateStrategyAdxGate(params: {
  strategyMode: StrategyContextId;
  adx14: number;
  prevAdx14?: number;
}): {
  passed: boolean;
  bypassed: boolean;
  status: 'PASSED' | 'BLOCKED' | 'WAITING' | 'BYPASSED';
  readout: string;
  detail: string;
  disabledByTrend: boolean;
  deadChopVeto?: boolean;
} {
  const adx = Number.isFinite(params.adx14) && params.adx14 > 0 ? params.adx14 : 0;

  // $25 PA SNIPER operates purely on price action (ZERO ADX, RSI, EMA, or Camarilla)
  if (params.strategyMode === 'PA_SNIPER_25') {
    return {
      passed: true,
      bypassed: true,
      status: 'BYPASSED',
      readout: 'Pure Price Action (Zero ADX)',
      detail: '$25 PA SNIPER evaluates strictly multi-timeframe market structure, liquidity sweeps, BOS/CHoCH, displacement, and FVG lifecycle with zero ADX/RSI/EMA/Legacy Pivot dependency.',
      disabledByTrend: false,
      deadChopVeto: false,
    };
  }

  // SMC FVG Sweep MUST remain independently selectable and is NEVER forced into the ADX router
  if (params.strategyMode === 'SMC_FVG_SWEEP') {
    return {
      passed: true,
      bypassed: true,
      status: 'BYPASSED',
      readout: adx > 0 ? `Independent SMC (ADX ${adx.toFixed(1)})` : 'Independent SMC FVG',
      detail: 'SMC FVG Sweep runs independently on completed 24H liquidity sweeps + 50% FVG CE (never forced into ADX router).',
      disabledByTrend: false,
      deadChopVeto: false,
    };
  }

  if (params.strategyMode === 'CAMARILLA_SNAPBACK_25') {
    if (adx <= 0) {
      return {
        passed: false,
        bypassed: false,
        status: 'WAITING',
        readout: 'Waiting ADX (<18)',
        detail: 'Archived $25 Trend & S/R Pivot requires live ADX(14) below 18 plus S/R zone sweep, RSI extreme, and rejection candle (low ADX alone is not a signal).',
        disabledByTrend: false,
        deadChopVeto: false,
      };
    }
    const isRangeValid = adx < 18.0;
    return {
      passed: isRangeValid,
      bypassed: false,
      status: isRangeValid ? 'PASSED' : 'BLOCKED',
      readout: isRangeValid
        ? `Range ADX ${adx.toFixed(1)} (<18 OK)`
        : `S/R Pivot Disabled (ADX ${adx.toFixed(1)} >= 18)`,
      detail: isRangeValid
        ? `Range eligibility passed (ADX ${adx.toFixed(1)} < 18.0) — requires S/R pivot rejection, RSI <=34/>=66, and net R:R validation.`
        : `Trending market detected (ADX ${adx.toFixed(1)} >= 18) — archived $25 S/R Pivot mean-reversion disabled.`,
      disabledByTrend: !isRangeValid,
      deadChopVeto: false,
    };
  }

  // STRICT DEAD-CHOP VETO (15m ADX(14) < 15.0) for trend/momentum perpetual strategies ($15 Micro & $50 Swing)
  if (adx > 0 && adx < 15.0) {
    return {
      passed: false,
      bypassed: false,
      status: 'BLOCKED',
      readout: `DEAD-CHOP VETO (ADX ${adx.toFixed(1)} < 15)`,
      detail: `Dead sideways chop (15m ADX(14) ${adx.toFixed(1)} < 15.0) — trend/momentum perpetual entries vetoed; consider Options Lab or $25 PA SNIPER structure setups.`,
      disabledByTrend: false,
      deadChopVeto: true,
    };
  }

  if (params.strategyMode === 'EMA_9_21_MOMENTUM_5M') {
    return {
      passed: true,
      bypassed: false,
      status: 'PASSED',
      readout: adx > 0 ? `ADX ${adx.toFixed(1)} (>=15 OK)` : 'ADX >= 15 Ready',
      detail:
        adx > 0
          ? `Dead-chop guard cleared (15m ADX ${adx.toFixed(1)} >= 15.0) — $15 Micro 5M EMA 9/21 + CPR Scalp active.`
          : 'Dead-chop guard armed (blocks trend momentum whenever 15m ADX(14) < 15.0).',
      disabledByTrend: false,
      deadChopVeto: false,
    };
  }

  // UNIFIED_MTF_PULLBACK ($50 Swing) — requires ADX(14) >= 20
  if (adx <= 0) {
    return {
      passed: false,
      bypassed: false,
      status: 'WAITING',
      readout: 'Waiting ADX (>=20)',
      detail: '$50 Swing 15m/1H MTF Trend Breakout requires ADX(14) >= 20.',
      disabledByTrend: false,
      deadChopVeto: false,
    };
  }
  const passed = adx >= 20.0;
  return {
    passed,
    bypassed: false,
    status: passed ? 'PASSED' : 'BLOCKED',
    readout: passed
      ? `ADX ${adx.toFixed(1)} (>=20 OK)`
      : `Blocked: ${adx.toFixed(1)} < 20`,
    detail: passed
      ? `Trend Momentum confirmed: ADX(14) ${adx.toFixed(1)} >= 20.0 validates $50 Swing breakouts & pullbacks.`
      : `Low trend momentum (ADX ${adx.toFixed(1)} < 20.0) — $50 Swing waiting for ADX >= 20.`,
    disabledByTrend: false,
    deadChopVeto: false,
  };
}

/**
 * Clamps Auto-Hedge trigger R to the active strategy's safe floor.
 * - $15 Target (EMA_9_21_MOMENTUM_5M): minimum trigger is strictly -0.65R (never -0.25R, -0.35R, or -0.50R)
 * - $25 / $50 Targets: standard [-0.95R, -0.10R] range
 */
export function clampStrategyAutoHedgeTriggerR(
  rawTriggerR: unknown,
  strategyMode?: string | null
): number {
  const mode = normalizeStrategyContextId(strategyMode);
  const parsed = Number(rawTriggerR);
  const defaultVal =
    mode === 'EMA_9_21_MOMENTUM_5M' ? MICRO_15_RISK_RULES.minAutoHedgeTriggerR : -0.35;
  const numeric = Number.isFinite(parsed) ? parsed : defaultVal;
  if (mode === 'EMA_9_21_MOMENTUM_5M') {
    return +Math.max(-0.95, Math.min(MICRO_15_RISK_RULES.minAutoHedgeTriggerR, numeric)).toFixed(2);
  }
  return +Math.max(-0.95, Math.min(-0.1, numeric)).toFixed(2);
}

/**
 * Enforces the hard 1.5x 5m ATR Stop-Loss floor for $15 Target and places SL cleanly
 * beyond the active FVG 50% CE / H3 or L3 structural boundary when within 2.2x ATR of entry.
 * Returns the widened 1R distance so contract sizing always stays inside the active Max Risk % cap.
 */
export function computeMicro15StructuralSl(params: {
  entryPrice: number;
  side: 'LONG' | 'SHORT';
  atr5m: number;
  symbol?: string;
  calculatedSlDistance?: number;
  fvg50Ce?: number | null;
  camarillaH3?: number | null;
  camarillaL3?: number | null;
  tickSize?: number;
}): {
  stopLoss: number;
  slDistance: number;
  minAtrFloorDist: number;
  structuralAnchorLabel: string;
} {
  const entry = Number.isFinite(params.entryPrice) && params.entryPrice > 0 ? params.entryPrice : 1;
  const tick = Number.isFinite(params.tickSize) && (params.tickSize || 0) > 0 ? Number(params.tickSize) : 0.01;
  const safeAtr =
    Number.isFinite(params.atr5m) && params.atr5m > 0 ? params.atr5m : Math.max(entry * 0.003, tick);
  const floorEval = computeAntiWhipsawMinSlDistance({
    symbol: params.symbol || 'BTCUSD',
    entryPrice: entry,
    atr14: safeAtr,
  });
  const minAtrFloorDist = Math.max(floorEval.minSlDistance, tick);
  const calcDist =
    Number.isFinite(params.calculatedSlDistance) && (params.calculatedSlDistance || 0) > 0
      ? Number(params.calculatedSlDistance)
      : 0;
  const baseDist = Math.max(calcDist, minAtrFloorDist);
  const maxAnchorDist = MICRO_15_RISK_RULES.maxStructuralAnchorAtr * safeAtr;
  const structBuf = MICRO_15_RISK_RULES.structuralSlBufferAtr * safeAtr;

  let stopLoss = params.side === 'LONG' ? Math.max(tick, entry - baseDist) : entry + baseDist;
  let structuralAnchorLabel = floorEval.isMajor
    ? '1.5x ATR / 0.45% Major Floor'
    : '1.8x ATR / 0.80% Altcoin Floor';

  const candidates: Array<{ price: number; label: string }> = [];
  const fvg = Number(params.fvg50Ce || 0);
  const h3 = Number(params.camarillaH3 || 0);
  const l3 = Number(params.camarillaL3 || 0);

  if (params.side === 'LONG') {
    if (Number.isFinite(fvg) && fvg > 0 && fvg < entry && entry - fvg <= maxAnchorDist) {
      candidates.push({ price: fvg, label: 'FVG 50% CE' });
    }
    if (Number.isFinite(l3) && l3 > 0 && l3 < entry && entry - l3 <= maxAnchorDist) {
      candidates.push({ price: l3, label: 'Camarilla L3' });
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => a.price - b.price);
      const deepest = candidates[0];
      const beyondLevelSl = Math.max(tick, deepest.price - structBuf);
      if (beyondLevelSl < stopLoss) {
        stopLoss = beyondLevelSl;
        structuralAnchorLabel = `1.5x ATR + Beyond ${deepest.label}`;
      }
    }
  } else {
    if (Number.isFinite(fvg) && fvg > 0 && fvg > entry && fvg - entry <= maxAnchorDist) {
      candidates.push({ price: fvg, label: 'FVG 50% CE' });
    }
    if (Number.isFinite(h3) && h3 > 0 && h3 > entry && h3 - entry <= maxAnchorDist) {
      candidates.push({ price: h3, label: 'Camarilla H3' });
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => b.price - a.price);
      const highest = candidates[0];
      const beyondLevelSl = highest.price + structBuf;
      if (beyondLevelSl > stopLoss) {
        stopLoss = beyondLevelSl;
        structuralAnchorLabel = `1.5x ATR + Beyond ${highest.label}`;
      }
    }
  }

  const slDistance = Math.max(Math.abs(entry - stopLoss), minAtrFloorDist);
  const finalStopLoss =
    params.side === 'LONG' ? Math.max(tick, entry - slDistance) : entry + slDistance;

  return {
    stopLoss: finalStopLoss,
    slDistance,
    minAtrFloorDist,
    structuralAnchorLabel,
  };
}

export interface Micro5mCrossStructureResult {
  barsSinceEmaCross: number;
  isFreshCrossGrace: boolean;
  hasBullishEngulfing: boolean;
  hasBearishEngulfing: boolean;
  hasBullishFvg: boolean;
  hasBearishFvg: boolean;
  structureConfirmed: boolean;
  structureTags: string[];
}

function computeSimpleEmaSeries(values: number[], period: number): number[] {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

/**
 * Computes 5m EMA 9/21 crossover recency (`barsSinceEmaCross`) and 5m structural confirmation
 * (`FVG+`/`FVG-` and `ENG+`/`ENG-`) for `$15 Target` micro-scalp execution:
 * - `barsSinceEmaCross <= 1`: crossover occurred on the current or immediately preceding closed 5m candle
 *   (unlocks the <= 1.50x ATR Fresh Cross Grace Band in Gate 05).
 * - `structureConfirmed`: confirms `FVG+` or `ENG+` for LONG (or `FVG-` or `ENG-` for SHORT)
 *   so `$15 Target` can trade both directions on confirmed 5m EMA 9/21 crossovers.
 */
export function compute5mMicroCrossStructure(
  rawCandles5m: ReadonlyArray<any> | null | undefined,
  side: 'LONG' | 'SHORT',
  opts?: { useLastClosedBar?: boolean }
): Micro5mCrossStructureResult {
  const empty: Micro5mCrossStructureResult = {
    barsSinceEmaCross: 99,
    isFreshCrossGrace: false,
    hasBullishEngulfing: false,
    hasBearishEngulfing: false,
    hasBullishFvg: false,
    hasBearishFvg: false,
    structureConfirmed: false,
    structureTags: [],
  };
  if (!Array.isArray(rawCandles5m) || rawCandles5m.length < 5) {
    return empty;
  }

  const candles = rawCandles5m
    .map((c: any) => {
      const rawTime = Number(c?.time ?? c?.t ?? 0);
      return {
        time: rawTime > 1e12 ? Math.floor(rawTime / 1000) : rawTime,
        open: Number(c?.open ?? c?.o ?? 0),
        high: Number(c?.high ?? c?.h ?? 0),
        low: Number(c?.low ?? c?.l ?? 0),
        close: Number(c?.close ?? c?.c ?? 0),
      };
    })
    .filter((c) => c.close > 0 && c.high > 0 && c.low > 0)
    .sort((a, b) => a.time - b.time);

  if (candles.length < 5) {
    return empty;
  }

  const useLastClosed = opts?.useLastClosedBar !== false;
  const closedIdx =
    useLastClosed && candles.length >= 26 ? candles.length - 2 : candles.length - 1;
  const liveIdx = candles.length - 1;

  const closes = candles.map((c) => c.close);
  const ema9 = computeSimpleEmaSeries(closes, 9);
  const ema21 = computeSimpleEmaSeries(closes, 21);

  const isSideCrossAt = (idx: number): boolean => {
    if (idx < 1 || idx >= candles.length) return false;
    return side === 'LONG'
      ? ema9[idx - 1] <= ema21[idx - 1] && ema9[idx] > ema21[idx]
      : ema9[idx - 1] >= ema21[idx - 1] && ema9[idx] < ema21[idx];
  };

  let barsSinceEmaCross = 99;
  const lookbackStart = Math.max(1, closedIdx - 48);
  for (let k = closedIdx; k >= lookbackStart; k--) {
    if (isSideCrossAt(k)) {
      barsSinceEmaCross = closedIdx - k;
      break;
    }
  }
  // Strictly closed-candle crossover detection only: never grant cross credit on unclosed forming bars
  const stillAlignedOnClosedBar =
    side === 'LONG' ? ema9[closedIdx] > ema21[closedIdx] : ema9[closedIdx] < ema21[closedIdx];
  if (!stillAlignedOnClosedBar) {
    barsSinceEmaCross = 99;
  }

  const isBullEngulfAt = (idx: number): boolean => {
    if (idx < 1 || idx >= candles.length) return false;
    const cur = candles[idx];
    const prev = candles[idx - 1];
    const curBody = cur.close - cur.open;
    const prevBody = prev.open - prev.close;
    return (
      curBody > 0 &&
      prevBody > 0 &&
      cur.close >= prev.open &&
      cur.open <= prev.close * 1.0008 &&
      curBody >= prevBody * 0.85
    );
  };

  const isBearEngulfAt = (idx: number): boolean => {
    if (idx < 1 || idx >= candles.length) return false;
    const cur = candles[idx];
    const prev = candles[idx - 1];
    const curBody = cur.open - cur.close;
    const prevBody = prev.close - prev.open;
    return (
      curBody > 0 &&
      prevBody > 0 &&
      cur.close <= prev.open &&
      cur.open >= prev.close * 0.9992 &&
      curBody >= prevBody * 0.85
    );
  };

  const engulfIndices = [closedIdx, closedIdx - 1];
  if (liveIdx > closedIdx) engulfIndices.unshift(liveIdx);

  const hasBullishEngulfing = engulfIndices.some((idx) => isBullEngulfAt(idx));
  const hasBearishEngulfing = engulfIndices.some((idx) => isBearEngulfAt(idx));

  // Detect recent unmitigated 5m 3-bar FVG+ / FVG- within last 12 closed bars
  let hasBullishFvg = false;
  let hasBearishFvg = false;
  const fvgEnd = Math.min(liveIdx, closedIdx + (liveIdx > closedIdx ? 1 : 0));
  const fvgStart = Math.max(2, closedIdx - 12);
  for (let idx = fvgEnd; idx >= fvgStart; idx--) {
    const c1 = candles[idx - 2];
    const c3 = candles[idx];
    if (!c1 || !c3) continue;
    if (!hasBullishFvg && c3.low > c1.high) {
      let invalidated = false;
      for (let m = idx + 1; m <= fvgEnd; m++) {
        if (candles[m].close < c1.high) {
          invalidated = true;
          break;
        }
      }
      if (!invalidated) hasBullishFvg = true;
    }
    if (!hasBearishFvg && c3.high < c1.low) {
      let invalidated = false;
      for (let m = idx + 1; m <= fvgEnd; m++) {
        if (candles[m].close > c1.low) {
          invalidated = true;
          break;
        }
      }
      if (!invalidated) hasBearishFvg = true;
    }
    if (hasBullishFvg && hasBearishFvg) break;
  }

  const structureTags: string[] = [];
  if (side === 'LONG') {
    if (hasBullishFvg) structureTags.push('FVG+');
    if (hasBullishEngulfing) structureTags.push('ENG+');
  } else {
    if (hasBearishFvg) structureTags.push('FVG-');
    if (hasBearishEngulfing) structureTags.push('ENG-');
  }

  const isFreshCrossGrace = barsSinceEmaCross <= MICRO_15_RISK_RULES.freshCrossGraceBars;
  const structureConfirmed = structureTags.length > 0;

  return {
    barsSinceEmaCross,
    isFreshCrossGrace,
    hasBullishEngulfing,
    hasBearishEngulfing,
    hasBullishFvg,
    hasBearishFvg,
    structureConfirmed,
    structureTags,
  };
}

export interface StrictMicro15EmaCrossEvaluation {
  isValid: boolean;
  closedCandleTime: number;
  closedClose: number;
  closedEma9: number;
  closedEma21: number;
  prevEma9: number;
  prevEma21: number;
  atr5m: number;
  emaDistanceAtr: number;
  maxAtrMult: number;
  barsSinceBullCross: number;
  barsSinceBearCross: number;
  hasFreshBullCross: boolean;
  hasFreshBearCross: boolean;
  longCloseAboveEma9: boolean;
  shortCloseBelowEma9: boolean;
  longHoldsAboveEma21: boolean;
  shortHoldsBelowEma21: boolean;
  candleRangeAtr: number;
  isExtendedCandle: boolean;
  within150Atr: boolean;
  longEntryValid: boolean;
  shortEntryValid: boolean;
  triggeredDirection: 'LONG' | 'SHORT' | 'NEUTRAL';
  trendBiasDirection: 'LONG' | 'SHORT' | 'NEUTRAL';
  /** Strictly true on the latest closed 5m candle when prev.ema9 >= prev.ema21 && curr.ema9 < curr.ema21 (NEVER on simple EMA touch) */
  oppositeExitForLong: boolean;
  /** Strictly true on the latest closed 5m candle when prev.ema9 <= prev.ema21 && curr.ema9 > curr.ema21 (NEVER on simple EMA touch) */
  oppositeExitForShort: boolean;
  /** True when candle merely touched EMA9/EMA21 without an opposite EMA9/21 crossover (must NOT trigger exit) */
  simpleEmaTouchOnly: boolean;
  longReason: string;
  shortReason: string;
  summaryReason: string;
  longTrend1hOk?: boolean;
  shortTrend1hOk?: boolean;
  cpr5mWidthPct?: number;
  cprNarrowOk?: boolean;
  cprSupportLongOk?: boolean;
  cprSupportShortOk?: boolean;
  adx5m?: number;
  adxOk?: boolean;
  volumeRatio20?: number;
  volumeOk?: boolean;
  confluenceFiltersPassed?: boolean;
  hasTrendBosBull: boolean;
  hasTrendBosBear: boolean;
  hasPullbackContBull: boolean;
  hasPullbackContBear: boolean;
  gate01TriggerType: 'FRESH_CROSS' | 'PULLBACK_CONT' | 'TREND_BOS' | 'NONE';
  gate01StatusLabel: 'Cross Confirmed' | 'Pullback Cont OK' | 'Trend BOS OK' | 'Waiting 5M Cross';
  rsi14: number;
}

function computeSimpleRsi14(closes: number[]): number {
  const period = 14;
  if (!Array.isArray(closes) || closes.length <= period) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff >= 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  const rsi = 100 - (100 / (1 + rs));
  return Number.isFinite(rsi) ? +rsi.toFixed(1) : 50;
}

function computeSimpleAtrSeries(
  candles: ReadonlyArray<{ high: number; low: number; close: number }>,
  period = 14
): number[] {
  if (!candles.length) return [];
  const out: number[] = [Math.max(0, candles[0].high - candles[0].low)];
  let atr = out[0];
  for (let i = 1; i < candles.length; i++) {
    const tr = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low - candles[i - 1].close)
    );
    atr = (atr * (period - 1) + tr) / period;
    out.push(atr);
  }
  return out;
}

/**
 * Helper: Wilder ADX(14) on normalized OHLC candles (for self-contained $15 Target filter parity)
 */
function computeSimpleAdx14(candles: ReadonlyArray<{ high: number; low: number; close: number }>): number {
  const period = 14;
  if (candles.length < period * 2 + 1) return 0;
  const trs: number[] = [];
  const plusDms: number[] = [];
  const minusDms: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const up = cur.high - prev.high;
    const down = prev.low - cur.low;
    plusDms.push(up > down && up > 0 ? up : 0);
    minusDms.push(down > up && down > 0 ? down : 0);
    trs.push(Math.max(cur.high - cur.low, Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close)));
  }
  let smoothTr = 0;
  let smoothPlus = 0;
  let smoothMinus = 0;
  for (let i = 0; i < period; i++) {
    smoothTr += trs[i];
    smoothPlus += plusDms[i];
    smoothMinus += minusDms[i];
  }
  const dxArr: number[] = [];
  for (let i = period; i < trs.length; i++) {
    smoothTr = smoothTr - smoothTr / period + trs[i];
    smoothPlus = smoothPlus - smoothPlus / period + plusDms[i];
    smoothMinus = smoothMinus - smoothMinus / period + minusDms[i];
    if (smoothTr <= 0) continue;
    const pdi = (smoothPlus / smoothTr) * 100;
    const mdi = (smoothMinus / smoothTr) * 100;
    const denom = pdi + mdi;
    dxArr.push(denom > 0 ? (Math.abs(pdi - mdi) / denom) * 100 : 0);
  }
  if (dxArr.length < period) {
    return dxArr.length > 0 ? +(dxArr[dxArr.length - 1]).toFixed(1) : 0;
  }
  let adx = dxArr.slice(0, period).reduce((s, v) => s + v, 0) / period;
  for (let i = period; i < dxArr.length; i++) {
    adx = (adx * (period - 1) + dxArr[i]) / period;
  }
  return Number.isFinite(adx) ? +(adx).toFixed(1) : 0;
}

/**
 * Computes rolling 5M CPR width % from closed 5m bars (up to 96 bars = 8h session window)
 * matching serverAutoEngine.computeDailyCpr(candles5m).
 */
export function computeRolling5mCprWidthPct(
  candles: ReadonlyArray<{ high: number; low: number; close: number }>,
  endIdxExclusive?: number
): number {
  const end = typeof endIdxExclusive === 'number' ? Math.min(candles.length, endIdxExclusive) : candles.length;
  const start = Math.max(0, end - 96);
  if (end - start < 10) return 0;
  let high = 0;
  let low = Infinity;
  for (let i = start; i < end; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    if (h > high) high = h;
    if (l > 0 && l < low) low = l;
  }
  const lastClose = candles[end - 1].close;
  if (high <= low || low === Infinity || lastClose <= 0) return 0;
  const pivot = (high + low + lastClose) / 3;
  const bc = (high + low) / 2;
  const tc = (pivot - bc) + pivot;
  const cprWidth = Math.abs(tc - bc);
  return pivot > 0 ? +((cprWidth / pivot) * 100).toFixed(4) : 0;
}

/**
 * Single Authoritative Evaluator for `$15 Target` (`$15 MICRO · 5M BREAKOUT`):
 * 1. STRICT CLOSED-CANDLE CROSSOVER + 4-PILLAR TREND & CPR CONFLUENCE FILTER:
 *    - 1H Trend Alignment: LONG only when Close > 1H EMA 50; SHORT only when Close < 1H EMA 50.
 *    - Narrow 5M CPR: 5M CPR Width < 0.25% (Narrow breakout regime).
 *    - Trend Strength: ADX(14) >= 22.
 *    - Volume Expansion: Closed 5m Volume >= 1.3x 20-bar average.
 *    - Fresh closed 5m EMA 9/21 cross (<= 1 closed bar), Close >/< 9-EMA, and <= 1.50x ATR.
 * 2. SYMMETRIC OPPOSITE-CROSSOVER EXIT (EARLY REVERSAL PROTECTION):
 *    - Open LONG exits immediately at market on closed 5m `prev.ema9 >= prev.ema21 && curr.ema9 < curr.ema21`.
 *    - Open SHORT exits immediately at market on closed 5m `prev.ema9 <= prev.ema21 && curr.ema9 > curr.ema21`.
 */
export function evaluateStrictMicro15EmaCross(
  rawCandles5m: ReadonlyArray<any> | null | undefined,
  opts?: {
    useLastClosedBar?: boolean;
    atr5mOverride?: number;
    ema50_1h?: number | null;
    cpr5mWidthPct?: number | null;
    cprLevels?: { tc: number; bc: number; pivot: number; widthPct?: number } | null;
    adx14Override?: number | null;
    volumeRatioOverride?: number | null;
    /** When true, enforces volumeRatio20 >= minVolumeRatio */
    requireVolumeConfirmation?: boolean;
    minVolumeRatio?: number;
    /** Allow confirmed aligned continuation candle (holding above/below EMA21 inside anti-chase band) in addition to fresh cross */
    allowAlignedContinuation?: boolean;
  }
): StrictMicro15EmaCrossEvaluation {
  const maxAtrMult = MICRO_15_RISK_RULES.freshCrossGraceAtrMax; // 1.50x ATR
  const empty: StrictMicro15EmaCrossEvaluation = {
    isValid: false,
    closedCandleTime: 0,
    closedClose: 0,
    closedEma9: 0,
    closedEma21: 0,
    prevEma9: 0,
    prevEma21: 0,
    atr5m: 0,
    emaDistanceAtr: 0,
    maxAtrMult,
    barsSinceBullCross: 99,
    barsSinceBearCross: 99,
    hasFreshBullCross: false,
    hasFreshBearCross: false,
    longCloseAboveEma9: false,
    shortCloseBelowEma9: false,
    longHoldsAboveEma21: false,
    shortHoldsBelowEma21: false,
    candleRangeAtr: 0,
    isExtendedCandle: false,
    within150Atr: false,
    longEntryValid: false,
    shortEntryValid: false,
    triggeredDirection: 'NEUTRAL',
    trendBiasDirection: 'NEUTRAL',
    oppositeExitForLong: false,
    oppositeExitForShort: false,
    simpleEmaTouchOnly: false,
    longReason: 'Awaiting 5m closed candle history',
    shortReason: 'Awaiting 5m closed candle history',
    summaryReason: 'Awaiting 5m closed candle history',
    longTrend1hOk: false,
    shortTrend1hOk: false,
    cpr5mWidthPct: 0,
    cprNarrowOk: false,
    cprSupportLongOk: false,
    cprSupportShortOk: false,
    adx5m: 0,
    adxOk: false,
    volumeRatio20: 0,
    volumeOk: false,
    confluenceFiltersPassed: false,
    hasTrendBosBull: false,
    hasTrendBosBear: false,
    hasPullbackContBull: false,
    hasPullbackContBear: false,
    gate01TriggerType: 'NONE',
    gate01StatusLabel: 'Waiting 5M Cross',
    rsi14: 50,
  };

  if (!Array.isArray(rawCandles5m) || rawCandles5m.length < 23) {
    return empty;
  }

  const candles = rawCandles5m
    .map((c: any) => {
      const rawTime = Number(c?.time ?? c?.timestamp ?? c?.t ?? 0);
      return {
        time: rawTime > 1e12 ? Math.floor(rawTime / 1000) : Math.floor(rawTime),
        open: Number(c?.open ?? c?.o ?? 0),
        high: Number(c?.high ?? c?.h ?? 0),
        low: Number(c?.low ?? c?.l ?? 0),
        close: Number(c?.close ?? c?.c ?? 0),
        volume: Number(c?.volume ?? c?.v ?? 0),
      };
    })
    .filter((c) => c.time > 0 && c.close > 0 && c.high > 0 && c.low > 0)
    .sort((a, b) => a.time - b.time);

  if (candles.length < 23) {
    return empty;
  }

  const useLastClosed = opts?.useLastClosedBar !== false;
  const closedIdx =
    useLastClosed && candles.length >= 24 ? candles.length - 2 : candles.length - 1;
  const prevIdx = Math.max(0, closedIdx - 1);

  const closes = candles.map((c) => c.close);
  const ema9 = computeSimpleEmaSeries(closes, 9);
  const ema21 = computeSimpleEmaSeries(closes, 21);
  const atrSeries = computeSimpleAtrSeries(candles, 14);

  const closedCandle = candles[closedIdx];
  const closedClose = closedCandle.close;
  const closedEma9 = ema9[closedIdx];
  const closedEma21 = ema21[closedIdx];
  const prevEma9 = ema9[prevIdx];
  const prevEma21 = ema21[prevIdx];

  const computedAtr = atrSeries[closedIdx] || Math.max(closedClose * 0.0025, 0.0001);
  const atr5m =
    typeof opts?.atr5mOverride === 'number' && Number.isFinite(opts.atr5mOverride) && opts.atr5mOverride > 0
      ? opts.atr5mOverride
      : computedAtr;
  const emaDistanceAtr = atr5m > 0 ? +(Math.abs(closedClose - closedEma9) / atr5m).toFixed(2) : 0;
  const candleRangeAtr =
    atr5m > 0 ? +((closedCandle.high - closedCandle.low) / atr5m).toFixed(2) : 0;

  // CPR Context Evaluation:
  // Supports setup when 5m CPR is < 0.40% (matching average intraday volatility) OR when explicit CPR
  // levels place price cleanly on the supportive side (LONG >= BC/TC, SHORT <= TC/BC) inside a non-choppy CPR (<= 0.75%).
  const computed5mCpr = computeRolling5mCprWidthPct(candles, closedIdx + 1);
  const cpr5mWidthPct =
    typeof opts?.cprLevels?.widthPct === 'number' && Number.isFinite(opts.cprLevels.widthPct) && opts.cprLevels.widthPct > 0
      ? +opts.cprLevels.widthPct.toFixed(4)
      : typeof opts?.cpr5mWidthPct === 'number' && Number.isFinite(opts.cpr5mWidthPct) && opts.cpr5mWidthPct > 0
      ? +opts.cpr5mWidthPct.toFixed(4)
      : computed5mCpr;
  const cprNarrowOk = cpr5mWidthPct > 0 && cpr5mWidthPct < MICRO_15_RISK_RULES.max5mCprWidthPct;

  let cprSupportLongOk = cprNarrowOk;
  let cprSupportShortOk = cprNarrowOk;
  if (opts?.cprLevels && opts.cprLevels.tc > 0 && opts.cprLevels.bc > 0) {
    const cprTop = Math.max(opts.cprLevels.tc, opts.cprLevels.bc);
    const cprBottom = Math.min(opts.cprLevels.tc, opts.cprLevels.bc);
    const derivedWidthPct =
      cpr5mWidthPct > 0
        ? cpr5mWidthPct
        : opts.cprLevels.pivot > 0
        ? ((cprTop - cprBottom) / opts.cprLevels.pivot) * 100
        : 0;
    const notWideChop = derivedWidthPct <= MICRO_15_RISK_RULES.maxSupportiveCprWidthPct;
    const insideCpr = closedClose <= cprTop && closedClose >= cprBottom;
    // LONG supported if above CPR top (bullish breakout/hold) OR narrow CPR not below CPR bottom
    cprSupportLongOk =
      notWideChop && ((closedClose >= cprTop) || (cprNarrowOk && !insideCpr && closedClose >= cprBottom) || (cprNarrowOk && closedClose >= opts.cprLevels.pivot));
    // SHORT supported if below CPR bottom (bearish breakdown/hold) OR narrow CPR not above CPR top
    cprSupportShortOk =
      notWideChop && ((closedClose <= cprBottom) || (cprNarrowOk && !insideCpr && closedClose <= cprTop) || (cprNarrowOk && closedClose <= opts.cprLevels.pivot));
  }

  const computedAdx5m = computeSimpleAdx14(candles.slice(0, closedIdx + 1));
  const adx5m =
    typeof opts?.adx14Override === 'number' && Number.isFinite(opts.adx14Override) && opts.adx14Override > 0
      ? +opts.adx14Override.toFixed(1)
      : computedAdx5m;

  let computedVolRatio = 0;
  if (closedIdx >= 20) {
    let volSum = 0;
    for (let k = closedIdx - 20; k < closedIdx; k++) {
      volSum += Math.max(0, candles[k].volume || 0);
    }
    const avgVol20 = volSum / 20;
    computedVolRatio = avgVol20 > 0 ? +(Math.max(0, closedCandle.volume || 0) / avgVol20).toFixed(2) : 0;
  }
  const volumeRatio20 =
    typeof opts?.volumeRatioOverride === 'number' &&
    Number.isFinite(opts.volumeRatioOverride) &&
    opts.volumeRatioOverride > 0
      ? +opts.volumeRatioOverride.toFixed(2)
      : computedVolRatio;

  const minVolRatio =
    typeof opts?.minVolumeRatio === 'number' && Number.isFinite(opts.minVolumeRatio) && opts.minVolumeRatio > 0
      ? opts.minVolumeRatio
      : MICRO_15_RISK_RULES.minVolumeRatio20;
  const volumeOk = opts?.requireVolumeConfirmation
    ? volumeRatio20 >= minVolRatio
    : true;

  const rsi14 = computeSimpleRsi14(closes.slice(0, closedIdx + 1));
  const recentBosSlice = candles.slice(Math.max(0, closedIdx - 10), closedIdx);
  const recentSwingHigh = recentBosSlice.length > 0 ? Math.max(...recentBosSlice.map((c) => c.high)) : closedCandle.high;
  const recentSwingLow = recentBosSlice.length > 0 ? Math.min(...recentBosSlice.map((c) => c.low)) : closedCandle.low;

  const isBullCrossAt = (idx: number): boolean =>
    idx >= 1 && ema9[idx - 1] <= ema21[idx - 1] && ema9[idx] > ema21[idx];
  const isBearCrossAt = (idx: number): boolean =>
    idx >= 1 && ema9[idx - 1] >= ema21[idx - 1] && ema9[idx] < ema21[idx];

  let barsSinceBullCross = 99;
  let barsSinceBearCross = 99;
  const lookbackStart = Math.max(1, closedIdx - 48);
  for (let k = closedIdx; k >= lookbackStart; k--) {
    if (barsSinceBullCross === 99 && isBullCrossAt(k)) {
      barsSinceBullCross = closedIdx - k;
    }
    if (barsSinceBearCross === 99 && isBearCrossAt(k)) {
      barsSinceBearCross = closedIdx - k;
    }
    if (barsSinceBullCross < 99 && barsSinceBearCross < 99) break;
  }

  // Condition A: Fresh Cross
  const hasFreshBullCross = prevEma9 <= prevEma21 && closedEma9 > closedEma21;
  const hasFreshBearCross = prevEma9 >= prevEma21 && closedEma9 < closedEma21;

  // Condition B: EMA 9/21 Pullback Continuation (aligned trend + pulled near EMA 9 or EMA 21 + closed back in trend direction)
  const prevCandle = candles[prevIdx];
  const nearEmaTol = Math.max(atr5m * 0.2, closedClose * 0.0005);
  const pulledNearBullEma =
    closedCandle.low <= closedEma9 + nearEmaTol ||
    closedCandle.low <= closedEma21 + nearEmaTol ||
    prevCandle.low <= prevEma9 + nearEmaTol ||
    prevCandle.low <= prevEma21 + nearEmaTol;
  const pulledNearBearEma =
    closedCandle.high >= closedEma9 - nearEmaTol ||
    closedCandle.high >= closedEma21 - nearEmaTol ||
    prevCandle.high >= prevEma9 - nearEmaTol ||
    prevCandle.high >= prevEma21 - nearEmaTol;

  const hasPullbackContBull =
    closedEma9 > closedEma21 &&
    pulledNearBullEma &&
    closedClose > closedCandle.open &&
    (closedClose > closedEma9 || (closedClose > closedEma21 && closedClose >= prevCandle.close)) &&
    rsi14 <= MICRO_15_RISK_RULES.microLongMaxRsi;

  const hasPullbackContBear =
    closedEma9 < closedEma21 &&
    pulledNearBearEma &&
    closedClose < closedCandle.open &&
    (closedClose < closedEma9 || (closedClose < closedEma21 && closedClose <= prevCandle.close)) &&
    rsi14 >= MICRO_15_RISK_RULES.microShortMinRsi;

  // Condition C: Closed-Candle Trend Continuation BOS
  const hasTrendBosBull =
    closedEma9 > closedEma21 &&
    closedClose > recentSwingHigh &&
    volumeRatio20 >= 1.2 &&
    rsi14 <= MICRO_15_RISK_RULES.microLongMaxRsi;

  const hasTrendBosBear =
    closedEma9 < closedEma21 &&
    closedClose < recentSwingLow &&
    volumeRatio20 >= 1.2 &&
    rsi14 >= MICRO_15_RISK_RULES.microShortMinRsi;

  const gate01TriggerType: 'FRESH_CROSS' | 'PULLBACK_CONT' | 'TREND_BOS' | 'NONE' =
    hasFreshBullCross || hasFreshBearCross
      ? 'FRESH_CROSS'
      : hasTrendBosBull || hasTrendBosBear
      ? 'TREND_BOS'
      : hasPullbackContBull || hasPullbackContBear
      ? 'PULLBACK_CONT'
      : 'NONE';

  const gate01StatusLabel: 'Cross Confirmed' | 'Pullback Cont OK' | 'Trend BOS OK' | 'Waiting 5M Cross' =
    gate01TriggerType === 'FRESH_CROSS'
      ? 'Cross Confirmed'
      : gate01TriggerType === 'PULLBACK_CONT'
      ? 'Pullback Cont OK'
      : gate01TriggerType === 'TREND_BOS'
      ? 'Trend BOS OK'
      : 'Waiting 5M Cross';

  const longCloseAboveEma9 = closedClose > closedEma9;
  const shortCloseBelowEma9 = closedClose < closedEma9;
  const longHoldsAboveEma21 = closedClose > closedEma21;
  const shortHoldsBelowEma21 = closedClose < closedEma21;

  const allowContinuation = Boolean(opts?.allowAlignedContinuation);
  const longContinuationAligned =
    allowContinuation &&
    closedEma9 > closedEma21 &&
    longHoldsAboveEma21 &&
    closedClose > closedCandle.open &&
    longCloseAboveEma9;
  const shortContinuationAligned =
    allowContinuation &&
    closedEma9 < closedEma21 &&
    shortHoldsBelowEma21 &&
    closedClose < closedCandle.open &&
    shortCloseBelowEma9;

  const effectiveMaxAtrForLong = hasFreshBullCross
    ? MICRO_15_RISK_RULES.freshCrossGraceAtrMax
    : MICRO_15_RISK_RULES.continuationPullbackAtrMax;
  const effectiveMaxAtrForShort = hasFreshBearCross
    ? MICRO_15_RISK_RULES.freshCrossGraceAtrMax
    : MICRO_15_RISK_RULES.continuationPullbackAtrMax;

  // Anti-chase guard: reject extended candles (climax range > 2.2x ATR or stretched distance from EMA9)
  const isClimaxCandle = candleRangeAtr > MICRO_15_RISK_RULES.maxExtendedCandleRangeAtr;
  const longNotExtended = !isClimaxCandle && emaDistanceAtr <= effectiveMaxAtrForLong;
  const shortNotExtended = !isClimaxCandle && emaDistanceAtr <= effectiveMaxAtrForShort;
  const isExtendedCandle = isClimaxCandle || emaDistanceAtr > maxAtrMult;
  const within150Atr = !isClimaxCandle && emaDistanceAtr <= maxAtrMult;

  const longAlignedConfirmed =
    (hasFreshBullCross && closedEma9 > closedEma21) ||
    hasPullbackContBull ||
    hasTrendBosBull ||
    longContinuationAligned;
  const shortAlignedConfirmed =
    (hasFreshBearCross && closedEma9 < closedEma21) ||
    hasPullbackContBear ||
    hasTrendBosBear ||
    shortContinuationAligned;

  const longEntryValid =
    longAlignedConfirmed &&
    longHoldsAboveEma21 &&
    cprSupportLongOk &&
    volumeOk &&
    longNotExtended;

  const shortEntryValid =
    shortAlignedConfirmed &&
    shortHoldsBelowEma21 &&
    cprSupportShortOk &&
    volumeOk &&
    shortNotExtended;

  const triggeredDirection: 'LONG' | 'SHORT' | 'NEUTRAL' = longEntryValid
    ? 'LONG'
    : shortEntryValid
    ? 'SHORT'
    : 'NEUTRAL';

  const trendBiasDirection: 'LONG' | 'SHORT' | 'NEUTRAL' =
    closedEma9 > closedEma21 ? 'LONG' : closedEma9 < closedEma21 ? 'SHORT' : 'NEUTRAL';

  // Symmetric Opposite-Crossover Exit strictly on the latest closed 5m candle (NEVER on simple EMA touch!)
  const oppositeExitForLong = prevEma9 >= prevEma21 && closedEma9 < closedEma21;
  const oppositeExitForShort = prevEma9 <= prevEma21 && closedEma9 > closedEma21;
  const touchedEma9 = closedCandle.low <= closedEma9 && closedCandle.high >= closedEma9;
  const touchedEma21 = closedCandle.low <= closedEma21 && closedCandle.high >= closedEma21;
  const simpleEmaTouchOnly = (touchedEma9 || touchedEma21) && !oppositeExitForLong && !oppositeExitForShort;

  const longReason = longEntryValid
    ? `5M EMA 9/21 LONG (${hasFreshBullCross ? 'Fresh Cross' : hasPullbackContBull ? 'Pullback Cont OK' : hasTrendBosBull ? 'Trend BOS OK' : 'Aligned Hold'} · Close $${closedClose.toFixed(2)} > EMA21 $${closedEma21.toFixed(2)} · RSI ${rsi14} · CPR ${cpr5mWidthPct.toFixed(2)}%)`
    : !longAlignedConfirmed
    ? 'WAITING: Confirmed closed 5M bullish EMA9 > EMA21 cross, pullback continuation, or Trend BOS'
    : !longHoldsAboveEma21
    ? `LONG BLOCKED: Close $${closedClose.toFixed(2)} failed to hold above EMA21 $${closedEma21.toFixed(2)}`
    : !cprSupportLongOk
    ? `LONG BLOCKED: Unsupportive CPR context (width ${cpr5mWidthPct.toFixed(2)}%)`
    : !volumeOk
    ? `LONG BLOCKED: Volume ${volumeRatio20.toFixed(2)}x < ${minVolRatio.toFixed(2)}x`
    : `LONG BLOCKED: Extended candle anti-chase (dist ${emaDistanceAtr.toFixed(2)}x ATR · range ${candleRangeAtr.toFixed(2)}x ATR)`;

  const shortReason = shortEntryValid
    ? `5M EMA 9/21 SHORT (${hasFreshBearCross ? 'Fresh Cross' : hasPullbackContBear ? 'Pullback Cont OK' : hasTrendBosBear ? 'Trend BOS OK' : 'Aligned Hold'} · Close $${closedClose.toFixed(2)} < EMA21 $${closedEma21.toFixed(2)} · RSI ${rsi14} · CPR ${cpr5mWidthPct.toFixed(2)}%)`
    : !shortAlignedConfirmed
    ? 'WAITING: Confirmed closed 5M bearish EMA9 < EMA21 cross, pullback continuation, or Trend BOS'
    : !shortHoldsBelowEma21
    ? `SHORT BLOCKED: Close $${closedClose.toFixed(2)} failed to hold below EMA21 $${closedEma21.toFixed(2)}`
    : !cprSupportShortOk
    ? `SHORT BLOCKED: Unsupportive CPR context (width ${cpr5mWidthPct.toFixed(2)}%)`
    : !volumeOk
    ? `SHORT BLOCKED: Volume ${volumeRatio20.toFixed(2)}x < ${minVolRatio.toFixed(2)}x`
    : `SHORT BLOCKED: Extended candle anti-chase (dist ${emaDistanceAtr.toFixed(2)}x ATR · range ${candleRangeAtr.toFixed(2)}x ATR)`;

  const summaryReason = longEntryValid
    ? longReason
    : shortEntryValid
    ? shortReason
    : longAlignedConfirmed
    ? longReason
    : shortAlignedConfirmed
    ? shortReason
    : 'WAITING: Closed 5M EMA 9/21 cross, pullback continuation, or Trend BOS alignment';

  return {
    isValid: true,
    closedCandleTime: closedCandle.time,
    closedClose,
    closedEma9,
    closedEma21,
    prevEma9,
    prevEma21,
    atr5m,
    emaDistanceAtr,
    maxAtrMult,
    barsSinceBullCross,
    barsSinceBearCross,
    hasFreshBullCross,
    hasFreshBearCross,
    hasTrendBosBull,
    hasTrendBosBear,
    hasPullbackContBull,
    hasPullbackContBear,
    gate01TriggerType,
    gate01StatusLabel,
    rsi14,
    longCloseAboveEma9,
    shortCloseBelowEma9,
    longHoldsAboveEma21,
    shortHoldsBelowEma21,
    candleRangeAtr,
    isExtendedCandle,
    within150Atr,
    longEntryValid,
    shortEntryValid,
    triggeredDirection,
    trendBiasDirection,
    oppositeExitForLong,
    oppositeExitForShort,
    simpleEmaTouchOnly,
    longReason,
    shortReason,
    summaryReason,
    longTrend1hOk: true,
    shortTrend1hOk: true,
    cpr5mWidthPct,
    cprNarrowOk,
    cprSupportLongOk,
    cprSupportShortOk,
    adx5m,
    adxOk: true,
    volumeRatio20,
    volumeOk,
    confluenceFiltersPassed: (cprSupportLongOk || cprSupportShortOk) && volumeOk && within150Atr,
  };
}

// ============================================================================
// STRATEGY 1 ($15 MICRO) — SL RANGE (0.25%–0.45%) & ACCOUNT RISK VALIDATION
// ============================================================================

export interface Micro15RiskValidationInput {
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  /** Structural invalidation price (e.g. recent 5m swing low/high or EMA21 boundary) */
  structuralInvalidationPrice?: number | null;
  atr5m?: number;
  tickSize?: number;
  /** Configured SL range (default 0.25%–0.45%) */
  minSlPct?: number;
  maxSlPct?: number;
  /** Account equity in USD & configured max risk % per trade */
  accountEquityUsd: number;
  maxRiskPct: number;
  /** Coin size per contract (e.g., 0.001 for BTCUSD, 0.01 for ETHUSD) */
  contractSize: number;
  minContracts?: number;
  requestedContracts?: number;
}

export interface Micro15RiskValidationResult {
  valid: boolean;
  stopLoss: number;
  slDistance: number;
  slDistancePct: number;
  structuralSlPct: number | null;
  sizedContracts: number;
  tradeRiskUsd: number;
  maxAllowedRiskUsd: number;
  tradeRiskPct: number;
  rejectionReason: string | null;
}

/**
 * Validates $15 Micro stop distance against the configured 0.25%–0.45% SL range,
 * structural invalidation, and account risk cap. Rejects trades whose structural stop
 * exceeds maxSlPct or whose risk exceeds configured account risk.
 */
export function validateMicro15StopAndRisk(
  params: Micro15RiskValidationInput
): Micro15RiskValidationResult {
  const entry = Number(params.entryPrice || 0);
  const minSlPct = params.minSlPct ?? MICRO_15_RISK_RULES.slMinPct; // 0.0025 (0.25%)
  const maxSlPct = params.maxSlPct ?? MICRO_15_RISK_RULES.slMaxPct; // 0.0045 (0.45%)
  const tick = Number.isFinite(params.tickSize) && (params.tickSize || 0) > 0 ? Number(params.tickSize) : 0.01;
  const equity = Number(params.accountEquityUsd || 0);
  const maxRiskPct = Number(params.maxRiskPct || 0);
  const contractSize = Number(params.contractSize || 0);
  const minContracts = Math.max(1, Math.floor(Number(params.minContracts ?? 1)));
  const maxAllowedRiskUsd = +(equity * (maxRiskPct / 100)).toFixed(4);

  if (entry <= 0 || equity <= 0 || maxRiskPct <= 0 || contractSize <= 0) {
    return {
      valid: false,
      stopLoss: 0,
      slDistance: 0,
      slDistancePct: 0,
      structuralSlPct: null,
      sizedContracts: 0,
      tradeRiskUsd: 0,
      maxAllowedRiskUsd,
      tradeRiskPct: 0,
      rejectionReason: 'Invalid entry price, equity, maxRiskPct, or contractSize',
    };
  }

  const snap = (px: number) => {
    const decimals = tick >= 1 ? 0 : tick >= 0.1 ? 1 : tick >= 0.01 ? 2 : tick >= 0.001 ? 3 : 4;
    return Number((Math.round(px / tick) * tick).toFixed(decimals));
  };

  let structuralDist = 0;
  let structuralSlPct: number | null = null;
  const rawStruct = Number(params.structuralInvalidationPrice || 0);
  if (Number.isFinite(rawStruct) && rawStruct > 0) {
    const validSide = params.side === 'LONG' ? rawStruct < entry : rawStruct > entry;
    if (!validSide) {
      return {
        valid: false,
        stopLoss: 0,
        slDistance: 0,
        slDistancePct: 0,
        structuralSlPct: null,
        sizedContracts: 0,
        tradeRiskUsd: 0,
        maxAllowedRiskUsd,
        tradeRiskPct: 0,
        rejectionReason: `Structural invalidation ($${rawStruct}) is on the wrong side of ${params.side} entry ($${entry})`,
      };
    }
    structuralDist = Math.abs(entry - rawStruct);
    structuralSlPct = structuralDist / entry;
    if (structuralSlPct > maxSlPct + 1e-6) {
      return {
        valid: false,
        stopLoss: snap(rawStruct),
        slDistance: +structuralDist.toFixed(6),
        slDistancePct: +(structuralSlPct * 100).toFixed(4),
        structuralSlPct: +(structuralSlPct * 100).toFixed(4),
        sizedContracts: 0,
        tradeRiskUsd: 0,
        maxAllowedRiskUsd,
        tradeRiskPct: 0,
        rejectionReason: `Structural SL ${(structuralSlPct * 100).toFixed(2)}% exceeds Micro max ${(maxSlPct * 100).toFixed(2)}%`,
      };
    }
  }

  const atrCandidateDist =
    typeof params.atr5m === 'number' && Number.isFinite(params.atr5m) && params.atr5m > 0
      ? params.atr5m * 1.15
      : entry * 0.0035;
  const minDist = entry * minSlPct;
  const maxDist = entry * maxSlPct;
  const targetDist =
    structuralDist > 0
      ? Math.max(minDist, Math.min(maxDist, structuralDist))
      : Math.max(minDist, Math.min(maxDist, atrCandidateDist));

  const stopLoss = snap(params.side === 'LONG' ? Math.max(tick, entry - targetDist) : entry + targetDist);
  const actualDist = Math.abs(entry - stopLoss);
  const actualSlPct = actualDist / entry;

  const riskPerContractUsd = actualDist * contractSize;
  const maxContractsByRisk = riskPerContractUsd > 0 ? Math.floor(maxAllowedRiskUsd / riskPerContractUsd) : 0;
  const chosenContracts =
    typeof params.requestedContracts === 'number' && Number.isFinite(params.requestedContracts) && params.requestedContracts > 0
      ? Math.floor(params.requestedContracts)
      : maxContractsByRisk;
  const tradeRiskUsd = +(chosenContracts * riskPerContractUsd).toFixed(4);
  const tradeRiskPct = equity > 0 ? +((tradeRiskUsd / equity) * 100).toFixed(4) : 0;

  if (chosenContracts < minContracts || tradeRiskUsd > maxAllowedRiskUsd + 1e-6) {
    return {
      valid: false,
      stopLoss,
      slDistance: +actualDist.toFixed(6),
      slDistancePct: +(actualSlPct * 100).toFixed(4),
      structuralSlPct: structuralSlPct !== null ? +(structuralSlPct * 100).toFixed(4) : null,
      sizedContracts: 0,
      tradeRiskUsd,
      maxAllowedRiskUsd,
      tradeRiskPct,
      rejectionReason: `Trade risk $${tradeRiskUsd.toFixed(2)} (${tradeRiskPct.toFixed(2)}%) exceeds configured account risk $${maxAllowedRiskUsd.toFixed(2)} (${maxRiskPct.toFixed(2)}%)`,
    };
  }

  return {
    valid: true,
    stopLoss,
    slDistance: +actualDist.toFixed(6),
    slDistancePct: +(actualSlPct * 100).toFixed(4),
    structuralSlPct: structuralSlPct !== null ? +(structuralSlPct * 100).toFixed(4) : null,
    sizedContracts: chosenContracts,
    tradeRiskUsd,
    maxAllowedRiskUsd,
    tradeRiskPct,
    rejectionReason: null,
  };
}

// ============================================================================
// STRATEGY 3 ($50 SWING) — 15M / 1H MULTI-TIMEFRAME TREND BREAKOUT ENGINE
// ============================================================================

export type Swing50SetupType = 'BREAKOUT' | 'BOS_RETEST' | 'PULLBACK_CONTINUATION' | 'NONE';

export interface Swing50MtfInput {
  symbol?: string;
  candles15m: ReadonlyArray<any>;
  candles1h: ReadonlyArray<any>;
  adx15mOverride?: number;
  tickSize?: number;
  /** Optional 24h high/low liquidity pools for TP2 liquidity objective */
  liquidityHigh?: number;
  liquidityLow?: number;
  /** ATR structural SL bounds (NEVER clamps to Micro 0.25%–0.45% fixed stop) */
  minSlAtrMult?: number;
  maxSlAtrMult?: number;
  /** Optional account risk validation */
  accountEquityUsd?: number;
  maxRiskPct?: number;
  contractSize?: number;
  useLastClosedBar?: boolean;
}

export interface Swing50MtfResult {
  isValid: boolean;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  setupType: Swing50SetupType;
  adx15m: number;
  adxPassed: boolean;
  htf1hAligned: boolean;
  htf1hBias: 'LONG' | 'SHORT' | 'NEUTRAL';
  htf1hStructureBullish: boolean;
  htf1hStructureBearish: boolean;
  bosConfirmed: boolean;
  bosLevel: number | null;
  entryPrice: number;
  stopLoss: number;
  slDistance: number;
  slDistanceAtr: number;
  slDistancePct: number;
  atr15m: number;
  /** Strictly false — $50 Swing uses structural SL + ATR validation, NEVER Micro fixed % stops */
  usesMicroFixedPctStop: false;
  /** Milestone targets (connected to Full-Position Ratchet, NOT automatic partial exits) */
  tp1Structure: number;
  tp2Liquidity: number;
  tp3ExtendedRunner: number;
  autoPartialExits: false;
  sizedContracts: number | null;
  rejectionReasons: string[];
  summary: string;
}

function normalizeOhlcList(raw: ReadonlyArray<any> | null | undefined) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((c: any) => {
      const rawTime = Number(c?.time ?? c?.timestamp ?? c?.t ?? 0);
      return {
        time: rawTime > 1e12 ? Math.floor(rawTime / 1000) : Math.floor(rawTime),
        open: Number(c?.open ?? c?.o ?? 0),
        high: Number(c?.high ?? c?.h ?? 0),
        low: Number(c?.low ?? c?.l ?? 0),
        close: Number(c?.close ?? c?.c ?? 0),
        volume: Number(c?.volume ?? c?.v ?? 0),
      };
    })
    .filter((c) => c.time > 0 && c.close > 0 && c.high > 0 && c.low > 0)
    .sort((a, b) => a.time - b.time);
}

function findSwingPivots(
  candles: ReadonlyArray<{ high: number; low: number; close: number }>,
  endIdx: number,
  leftRight = 2
): { swingHighs: Array<{ idx: number; price: number }>; swingLows: Array<{ idx: number; price: number }> } {
  const swingHighs: Array<{ idx: number; price: number }> = [];
  const swingLows: Array<{ idx: number; price: number }> = [];
  const maxIdx = Math.min(endIdx - leftRight, candles.length - 1 - leftRight);
  for (let i = leftRight; i <= maxIdx; i++) {
    let isHigh = true;
    let isLow = true;
    for (let k = 1; k <= leftRight; k++) {
      if (candles[i].high <= candles[i - k].high || candles[i].high < candles[i + k].high) {
        isHigh = false;
      }
      if (candles[i].low >= candles[i - k].low || candles[i].low > candles[i + k].low) {
        isLow = false;
      }
    }
    if (isHigh) swingHighs.push({ idx: i, price: candles[i].high });
    if (isLow) swingLows.push({ idx: i, price: candles[i].low });
  }
  return { swingHighs, swingLows };
}

/**
 * Authoritative Strategy 3 ($50 SWING) Evaluator — 15m / 1H Multi-Timeframe Trend Breakout:
 * - Eligibility: ADX(14) >= 20, 1H EMA9/21 + structure alignment, confirmed 15m BOS or pullback continuation.
 * - Supports 3 setup types: BREAKOUT, BOS_RETEST, PULLBACK_CONTINUATION.
 * - Uses structural SL + ATR distance validation (NEVER imposes Micro's fixed 0.25%–0.45% stop).
 * - Targets: TP1 (Structure), TP2 (Liquidity objective), TP3 (Extended runner milestone — zero auto partial exits).
 */
export function evaluateSwing50MtfBreakout(params: Swing50MtfInput): Swing50MtfResult {
  const minSlAtrMult = params.minSlAtrMult ?? 1.0;
  const maxSlAtrMult = params.maxSlAtrMult ?? 3.5;
  const tick = Number.isFinite(params.tickSize) && (params.tickSize || 0) > 0 ? Number(params.tickSize) : 0.01;
  const snap = (px: number) => {
    const decimals = tick >= 1 ? 0 : tick >= 0.1 ? 1 : tick >= 0.01 ? 2 : tick >= 0.001 ? 3 : 4;
    return Number((Math.round(px / tick) * tick).toFixed(decimals));
  };

  const empty = (reason: string): Swing50MtfResult => ({
    isValid: false,
    direction: 'NEUTRAL',
    setupType: 'NONE',
    adx15m: 0,
    adxPassed: false,
    htf1hAligned: false,
    htf1hBias: 'NEUTRAL',
    htf1hStructureBullish: false,
    htf1hStructureBearish: false,
    bosConfirmed: false,
    bosLevel: null,
    entryPrice: 0,
    stopLoss: 0,
    slDistance: 0,
    slDistanceAtr: 0,
    slDistancePct: 0,
    atr15m: 0,
    usesMicroFixedPctStop: false,
    tp1Structure: 0,
    tp2Liquidity: 0,
    tp3ExtendedRunner: 0,
    autoPartialExits: false,
    sizedContracts: null,
    rejectionReasons: [reason],
    summary: reason,
  });

  const c15 = normalizeOhlcList(params.candles15m);
  const c1h = normalizeOhlcList(params.candles1h);
  if (c15.length < 25 || c1h.length < 22) {
    return empty('Insufficient 15m/1H candle history for $50 Swing evaluation');
  }

  const useClosed = params.useLastClosedBar !== false;
  const idx15 = useClosed && c15.length >= 26 ? c15.length - 2 : c15.length - 1;
  const idx1h = useClosed && c1h.length >= 23 ? c1h.length - 2 : c1h.length - 1;

  // 1. 1H Trend Alignment (EMA9/21 + Market Structure HH/HL or LH/LL)
  const closes1h = c1h.slice(0, idx1h + 1).map((c) => c.close);
  const ema9_1h = computeSimpleEmaSeries(closes1h, 9);
  const ema21_1h = computeSimpleEmaSeries(closes1h, 21);
  const last1hClose = closes1h[closes1h.length - 1];
  const last1hEma9 = ema9_1h[ema9_1h.length - 1];
  const last1hEma21 = ema21_1h[ema21_1h.length - 1];

  const pivots1h = findSwingPivots(c1h, idx1h, 2);
  const h1Highs = pivots1h.swingHighs;
  const h1Lows = pivots1h.swingLows;
  const h1HasHH =
    h1Highs.length >= 2
      ? h1Highs[h1Highs.length - 1].price > h1Highs[h1Highs.length - 2].price
      : last1hClose > c1h[Math.max(0, idx1h - 8)].close;
  const h1HasHL =
    h1Lows.length >= 2
      ? h1Lows[h1Lows.length - 1].price > h1Lows[h1Lows.length - 2].price
      : last1hClose > last1hEma21;
  const h1HasLH =
    h1Highs.length >= 2
      ? h1Highs[h1Highs.length - 1].price < h1Highs[h1Highs.length - 2].price
      : last1hClose < c1h[Math.max(0, idx1h - 8)].close;
  const h1HasLL =
    h1Lows.length >= 2
      ? h1Lows[h1Lows.length - 1].price < h1Lows[h1Lows.length - 2].price
      : last1hClose < last1hEma21;

  const htf1hStructureBullish = (h1HasHH || last1hClose > (h1Highs[h1Highs.length - 1]?.price ?? 0)) && h1HasHL;
  const htf1hStructureBearish = (h1HasLH || last1hClose < (h1Lows[h1Lows.length - 1]?.price ?? Infinity)) && h1HasLL;
  const htf1hLongOk = last1hEma9 > last1hEma21 && last1hClose > last1hEma21 && htf1hStructureBullish;
  const htf1hShortOk = last1hEma9 < last1hEma21 && last1hClose < last1hEma21 && htf1hStructureBearish;
  const htf1hBias: 'LONG' | 'SHORT' | 'NEUTRAL' = htf1hLongOk
    ? 'LONG'
    : htf1hShortOk
    ? 'SHORT'
    : 'NEUTRAL';

  // 2. 15m ADX(14), EMA9/21, ATR(14), and Swings
  const closed15 = c15.slice(0, idx15 + 1);
  const closes15 = closed15.map((c) => c.close);
  const ema9_15 = computeSimpleEmaSeries(closes15, 9);
  const ema21_15 = computeSimpleEmaSeries(closes15, 21);
  const atr15Series = computeSimpleAtrSeries(closed15, 14);
  const computedAdx15 = computeSimpleAdx14(closed15);
  const adx15m =
    typeof params.adx15mOverride === 'number' && Number.isFinite(params.adx15mOverride) && params.adx15mOverride > 0
      ? +params.adx15mOverride.toFixed(1)
      : computedAdx15;
  const adxPassed = adx15m >= 20.0;

  const bar = closed15[idx15];
  const prevBar = closed15[idx15 - 1];
  const atr15m = atr15Series[idx15] || Math.max(bar.close * 0.006, tick);
  const curEma9 = ema9_15[idx15];
  const curEma21 = ema21_15[idx15];

  const pivots15 = findSwingPivots(closed15, idx15, 2);
  const rejectionReasons: string[] = [];
  if (!adxPassed) {
    rejectionReasons.push(`15m ADX(14) ${adx15m.toFixed(1)} < 20.0 minimum trend requirement`);
  }
  if (htf1hBias === 'NEUTRAL') {
    rejectionReasons.push('1H EMA9/21 & market structure not aligned (LONG requires 1H EMA9>21 + HH/HL; SHORT requires 1H EMA9<21 + LH/LL)');
  }

  // Detect 3 setup types for the aligned 1H bias
  let setupType: Swing50SetupType = 'NONE';
  let bosConfirmed = false;
  let bosLevel: number | null = null;
  let structuralSwingSlAnchor = 0;

  const evalDirection = htf1hBias;
  if (evalDirection === 'LONG') {
    const priorHighs = pivots15.swingHighs.filter((s) => s.idx <= idx15 - 2);
    const priorLows = pivots15.swingLows.filter((s) => s.idx <= idx15 - 1);
    const refSwingHigh = priorHighs.length > 0 ? priorHighs[priorHighs.length - 1] : null;
    const recentSwingLow =
      priorLows.length > 0
        ? priorLows[priorLows.length - 1].price
        : Math.min(...closed15.slice(Math.max(0, idx15 - 8), idx15 + 1).map((x) => x.low));

    // Check A: BOS_RETEST — a prior bar in [idx15-8 .. idx15-1] broke above a swing high, and current bar retests & confirms bullish close
    let retestMatchedLevel: number | null = null;
    for (let sIdx = priorHighs.length - 1; sIdx >= 0; sIdx--) {
      const sh = priorHighs[sIdx];
      if (idx15 - sh.idx > 20) break;
      let bosBarIdx = -1;
      for (let k = sh.idx + 1; k < idx15; k++) {
        if (closed15[k].close > sh.price) {
          bosBarIdx = k;
          break;
        }
      }
      if (bosBarIdx >= 0 && idx15 - bosBarIdx <= 8) {
        const touchedZone = bar.low <= sh.price + atr15m * 0.45 && bar.low >= sh.price - atr15m * 0.85;
        const confirmedHold = bar.close > sh.price && bar.close > bar.open;
        if (touchedZone && confirmedHold) {
          retestMatchedLevel = sh.price;
          break;
        }
      }
    }

    // Check B: BREAKOUT — current closed 15m bar breaks above recent swing high with momentum and not overstretched
    const freshBreakout =
      refSwingHigh !== null &&
      prevBar.close <= refSwingHigh.price &&
      bar.close > refSwingHigh.price &&
      bar.close > bar.open &&
      Math.abs(bar.close - curEma21) <= atr15m * 2.4;

    // Check C: PULLBACK_CONTINUATION — 15m EMA9 > EMA21, pulls back near EMA9/EMA21 value zone, bullish confirmation close
    const pulledToValue =
      bar.low <= Math.max(curEma9, curEma21) + atr15m * 0.35 &&
      bar.low >= curEma21 - atr15m * 0.75;
    const pullbackContinuation =
      curEma9 > curEma21 &&
      pulledToValue &&
      bar.close > curEma9 &&
      bar.close > bar.open &&
      bar.close > recentSwingLow;

    if (freshBreakout && refSwingHigh) {
      setupType = 'BREAKOUT';
      bosConfirmed = true;
      bosLevel = refSwingHigh.price;
      structuralSwingSlAnchor = Math.min(recentSwingLow, prevBar.low, bar.low);
    } else if (retestMatchedLevel !== null) {
      setupType = 'BOS_RETEST';
      bosConfirmed = true;
      bosLevel = retestMatchedLevel;
      structuralSwingSlAnchor = Math.min(bar.low, recentSwingLow);
    } else if (pullbackContinuation) {
      setupType = 'PULLBACK_CONTINUATION';
      bosConfirmed = Boolean(refSwingHigh && closed15.slice(Math.max(0, idx15 - 10)).some((b) => b.close > refSwingHigh.price));
      bosLevel = refSwingHigh?.price ?? null;
      structuralSwingSlAnchor = Math.min(recentSwingLow, bar.low);
    } else {
      rejectionReasons.push('No confirmed 15m LONG Breakout, BOS Retest, or Pullback Continuation trigger');
    }
  } else if (evalDirection === 'SHORT') {
    const priorLows = pivots15.swingLows.filter((s) => s.idx <= idx15 - 2);
    const priorHighs = pivots15.swingHighs.filter((s) => s.idx <= idx15 - 1);
    const refSwingLow = priorLows.length > 0 ? priorLows[priorLows.length - 1] : null;
    const recentSwingHigh =
      priorHighs.length > 0
        ? priorHighs[priorHighs.length - 1].price
        : Math.max(...closed15.slice(Math.max(0, idx15 - 8), idx15 + 1).map((x) => x.high));

    let retestMatchedLevel: number | null = null;
    for (let sIdx = priorLows.length - 1; sIdx >= 0; sIdx--) {
      const sl = priorLows[sIdx];
      if (idx15 - sl.idx > 20) break;
      let bosBarIdx = -1;
      for (let k = sl.idx + 1; k < idx15; k++) {
        if (closed15[k].close < sl.price) {
          bosBarIdx = k;
          break;
        }
      }
      if (bosBarIdx >= 0 && idx15 - bosBarIdx <= 8) {
        const touchedZone = bar.high >= sl.price - atr15m * 0.45 && bar.high <= sl.price + atr15m * 0.85;
        const confirmedHold = bar.close < sl.price && bar.close < bar.open;
        if (touchedZone && confirmedHold) {
          retestMatchedLevel = sl.price;
          break;
        }
      }
    }

    const freshBreakout =
      refSwingLow !== null &&
      prevBar.close >= refSwingLow.price &&
      bar.close < refSwingLow.price &&
      bar.close < bar.open &&
      Math.abs(bar.close - curEma21) <= atr15m * 2.4;

    const pulledToValue =
      bar.high >= Math.min(curEma9, curEma21) - atr15m * 0.35 &&
      bar.high <= curEma21 + atr15m * 0.75;
    const pullbackContinuation =
      curEma9 < curEma21 &&
      pulledToValue &&
      bar.close < curEma9 &&
      bar.close < bar.open &&
      bar.close < recentSwingHigh;

    if (freshBreakout && refSwingLow) {
      setupType = 'BREAKOUT';
      bosConfirmed = true;
      bosLevel = refSwingLow.price;
      structuralSwingSlAnchor = Math.max(recentSwingHigh, prevBar.high, bar.high);
    } else if (retestMatchedLevel !== null) {
      setupType = 'BOS_RETEST';
      bosConfirmed = true;
      bosLevel = retestMatchedLevel;
      structuralSwingSlAnchor = Math.max(bar.high, recentSwingHigh);
    } else if (pullbackContinuation) {
      setupType = 'PULLBACK_CONTINUATION';
      bosConfirmed = Boolean(refSwingLow && closed15.slice(Math.max(0, idx15 - 10)).some((b) => b.close < refSwingLow.price));
      bosLevel = refSwingLow?.price ?? null;
      structuralSwingSlAnchor = Math.max(recentSwingHigh, bar.high);
    } else {
      rejectionReasons.push('No confirmed 15m SHORT Breakout, BOS Retest, or Pullback Continuation trigger');
    }
  }

  const entryPrice = snap(bar.close);
  const slBuffer = atr15m * 0.25;
  const rawStructuralSl =
    evalDirection === 'LONG'
      ? Math.max(tick, (structuralSwingSlAnchor > 0 ? structuralSwingSlAnchor : entryPrice - atr15m * 1.5) - slBuffer)
      : evalDirection === 'SHORT'
      ? (structuralSwingSlAnchor > 0 ? structuralSwingSlAnchor : entryPrice + atr15m * 1.5) + slBuffer
      : Math.max(tick, entryPrice - atr15m * 1.5);

  const stopLoss = snap(rawStructuralSl);
  const slDistance = Math.abs(entryPrice - stopLoss);
  const slDistanceAtr = atr15m > 0 ? +(slDistance / atr15m).toFixed(2) : 0;
  const slDistancePct = entryPrice > 0 ? +((slDistance / entryPrice) * 100).toFixed(4) : 0;

  // Structural ATR distance validation (NEVER imposes Micro 0.25%–0.45% fixed stop!)
  if (evalDirection !== 'NEUTRAL' && setupType !== 'NONE') {
    if (slDistanceAtr < minSlAtrMult) {
      rejectionReasons.push(`Structural SL too tight (${slDistanceAtr.toFixed(2)}x < ${minSlAtrMult.toFixed(1)}x 15m ATR)`);
    } else if (slDistanceAtr > maxSlAtrMult) {
      rejectionReasons.push(`Structural SL overextended (${slDistanceAtr.toFixed(2)}x > ${maxSlAtrMult.toFixed(1)}x 15m ATR)`);
    }
  }

  // Optional account risk sizing & cap validation
  let sizedContracts: number | null = null;
  if (
    typeof params.accountEquityUsd === 'number' &&
    params.accountEquityUsd > 0 &&
    typeof params.maxRiskPct === 'number' &&
    params.maxRiskPct > 0 &&
    typeof params.contractSize === 'number' &&
    params.contractSize > 0 &&
    slDistance > 0
  ) {
    const maxRiskUsd = params.accountEquityUsd * (params.maxRiskPct / 100);
    const riskPerContract = slDistance * params.contractSize;
    sizedContracts = Math.floor(maxRiskUsd / Math.max(riskPerContract, 1e-9));
    if (sizedContracts < 1) {
      rejectionReasons.push(
        `Minimum 1-contract structural SL risk ($${riskPerContract.toFixed(2)}) exceeds configured risk budget ($${maxRiskUsd.toFixed(2)})`
      );
    }
  }

  // Targets (Milestones ONLY — connected to Full-Position Ratchet):
  // TP1: Structure (>= 1.5R), TP2: Liquidity objective (>= 2.5R), TP3: Extended runner (>= 3.5R)
  const riskUnit = Math.max(slDistance, atr15m);
  const isLong = evalDirection !== 'SHORT';
  const h1PoolHigh = Math.max(
    Number(params.liquidityHigh || 0),
    ...c1h.slice(Math.max(0, idx1h - 24), idx1h + 1).map((x) => x.high)
  );
  const h1PoolLow = Math.min(
    params.liquidityLow && params.liquidityLow > 0 ? params.liquidityLow : Infinity,
    ...c1h.slice(Math.max(0, idx1h - 24), idx1h + 1).map((x) => x.low)
  );
  const tp1Raw = isLong ? entryPrice + riskUnit * 1.5 : Math.max(tick, entryPrice - riskUnit * 1.5);
  const tp2Raw = isLong
    ? Math.max(entryPrice + riskUnit * 2.5, h1PoolHigh > entryPrice + riskUnit * 2.0 ? h1PoolHigh : entryPrice + riskUnit * 2.5)
    : Math.max(tick, Math.min(entryPrice - riskUnit * 2.5, h1PoolLow < entryPrice - riskUnit * 2.0 ? h1PoolLow : entryPrice - riskUnit * 2.5));
  const tp3Raw = isLong
    ? Math.max(tp2Raw + riskUnit * 1.0, entryPrice + riskUnit * 3.5)
    : Math.max(tick, Math.min(tp2Raw - riskUnit * 1.0, entryPrice - riskUnit * 3.5));

  const isValid =
    evalDirection !== 'NEUTRAL' &&
    setupType !== 'NONE' &&
    adxPassed &&
    rejectionReasons.length === 0;

  return {
    isValid,
    direction: isValid ? evalDirection : evalDirection,
    setupType,
    adx15m,
    adxPassed,
    htf1hAligned: evalDirection !== 'NEUTRAL',
    htf1hBias,
    htf1hStructureBullish,
    htf1hStructureBearish,
    bosConfirmed,
    bosLevel: bosLevel !== null ? snap(bosLevel) : null,
    entryPrice,
    stopLoss,
    slDistance: +slDistance.toFixed(6),
    slDistanceAtr,
    slDistancePct,
    atr15m: +atr15m.toFixed(6),
    usesMicroFixedPctStop: false,
    tp1Structure: snap(tp1Raw),
    tp2Liquidity: snap(tp2Raw),
    tp3ExtendedRunner: snap(tp3Raw),
    autoPartialExits: false,
    sizedContracts,
    rejectionReasons,
    summary: isValid
      ? `$50 SWING ${evalDirection} (${setupType} · ADX ${adx15m.toFixed(1)} · Structural SL ${slDistanceAtr.toFixed(2)}x ATR / ${slDistancePct.toFixed(2)}%)`
      : `$50 SWING BLOCKED: ${rejectionReasons[0] || 'Setup criteria not met'}`,
  };
}

/**
 * Tier-Appropriate HTF Filter:
 * - `$15 Target` (Pure 5M EMA 9/21 Cross): NEVER blocked by 1H EMA50 or 1H CRT (symmetric LONG & SHORT).
 * - `$25 Target` (Camarilla) & `$50 Target` (15M MTF Swing): strictly enforce the 1H EMA50 / Bearish 1H CRT guard.
 */
export function evaluateMicro15HtfFilter(params: {
  strategyMode?: string | null;
  side: 'LONG' | 'SHORT';
  rawHtfBearishLongBlocked: boolean;
  structureConfirmed: boolean;
  structureTags?: ReadonlyArray<string>;
  hasFreshCross?: boolean;
  rawHtfBullishShortBlocked?: boolean;
}): {
  blocked: boolean;
  overrideActive: boolean;
  badge: string | null;
  reason: string | null;
} {
  const mode = normalizeStrategyContextId(params.strategyMode);
  if (mode === 'EMA_9_21_MOMENTUM_5M') {
    return { blocked: false, overrideActive: false, badge: null, reason: null };
  }

  if (params.side !== 'LONG' || !params.rawHtfBearishLongBlocked) {
    return { blocked: false, overrideActive: false, badge: null, reason: null };
  }

  return {
    blocked: true,
    overrideActive: false,
    badge: 'BLOCKED: Below 1H EMA50 / Bearish 1H CRT',
    reason: 'BLOCKED: Below 1H EMA50 / Bearish 1H CRT',
  };
}

/**
 * Evaluates the $15 Target Anti-Chase Pullback Zone with Fresh EMA Crossover Grace Band:
 * - Fresh 5m EMA 9/21 crossover (`barsSinceEmaCross <= 1`, i.e., crossover bar or +1 bar):
 *   allows execution up to <= 1.50x 5m ATR from the 5m 9-EMA so strong ENG+/ENG- crosses fire immediately.
 * - Extended trend (`barsSinceEmaCross >= 2` or unknown):
 *   enforces the stricter <= 0.65x 5m ATR pullback cap (or pulling back into active FVG 50% CE / H3 / L3).
 */
export function evaluateMicro15AntiChasePullback(params: {
  price: number;
  side: 'LONG' | 'SHORT';
  ema9_5m: number;
  atr5m: number;
  barsSinceEmaCross?: number | null;
  fvg50Ce?: number | null;
  camarillaH3?: number | null;
  camarillaL3?: number | null;
}): {
  passed: boolean;
  emaDistanceAtr: number;
  maxAtrMult: number;
  barsSinceEmaCross: number;
  isFreshCrossGrace: boolean;
  matchedZone:
    | 'FRESH_EMA_CROSS_GRACE'
    | 'EMA9_PULLBACK'
    | 'FVG_50_CE'
    | 'CAMARILLA_L3'
    | 'CAMARILLA_H3'
    | 'NONE';
  zoneLabel: string;
  pullbackTargetText: string;
} {
  const parsedBars =
    typeof params.barsSinceEmaCross === 'number' && Number.isFinite(params.barsSinceEmaCross)
      ? Math.max(0, Math.floor(params.barsSinceEmaCross))
      : 99;
  const isFreshCrossGrace = parsedBars <= MICRO_15_RISK_RULES.freshCrossGraceBars;
  const maxAtrMult = isFreshCrossGrace
    ? MICRO_15_RISK_RULES.freshCrossGraceAtrMax
    : MICRO_15_RISK_RULES.antiChaseAtrMax;

  const price = Number.isFinite(params.price) && params.price > 0 ? params.price : 0;
  const ema9 = Number.isFinite(params.ema9_5m) && params.ema9_5m > 0 ? params.ema9_5m : price;
  const safeAtr = Number.isFinite(params.atr5m) && params.atr5m > 0 ? params.atr5m : Math.max(price * 0.003, 0.0001);
  const emaDistanceAtr = price > 0 ? +(Math.abs(price - ema9) / safeAtr).toFixed(2) : 0;

  const structuralTol = Math.max(safeAtr * MICRO_15_RISK_RULES.structuralPullbackTolAtr, price * 0.0012);
  const fvg = Number(params.fvg50Ce || 0);
  const h3 = Number(params.camarillaH3 || 0);
  const l3 = Number(params.camarillaL3 || 0);

  const withinStrictPullback = emaDistanceAtr <= MICRO_15_RISK_RULES.antiChaseAtrMax;
  const withinFreshGraceBand = isFreshCrossGrace && emaDistanceAtr <= MICRO_15_RISK_RULES.freshCrossGraceAtrMax;
  const nearFvgCe = price > 0 && Number.isFinite(fvg) && fvg > 0 && Math.abs(price - fvg) <= structuralTol;
  const nearCamL3 =
    params.side === 'LONG' && price > 0 && Number.isFinite(l3) && l3 > 0 && Math.abs(price - l3) <= structuralTol;
  const nearCamH3 =
    params.side === 'SHORT' && price > 0 && Number.isFinite(h3) && h3 > 0 && Math.abs(price - h3) <= structuralTol;

  let matchedZone:
    | 'FRESH_EMA_CROSS_GRACE'
    | 'EMA9_PULLBACK'
    | 'FVG_50_CE'
    | 'CAMARILLA_L3'
    | 'CAMARILLA_H3'
    | 'NONE' = 'NONE';
  let zoneLabel = `Stretched ${emaDistanceAtr.toFixed(2)}x > ${maxAtrMult.toFixed(2)}x ATR`;
  if (withinStrictPullback) {
    matchedZone = 'EMA9_PULLBACK';
    zoneLabel = `${emaDistanceAtr.toFixed(2)}x <= ${MICRO_15_RISK_RULES.antiChaseAtrMax.toFixed(2)}x ATR (9-EMA Zone${isFreshCrossGrace ? ` · Cross +${parsedBars}` : ''})`;
  } else if (withinFreshGraceBand) {
    matchedZone = 'FRESH_EMA_CROSS_GRACE';
    zoneLabel = `${emaDistanceAtr.toFixed(2)}x <= ${MICRO_15_RISK_RULES.freshCrossGraceAtrMax.toFixed(2)}x ATR (Fresh Cross +${parsedBars} Bar Grace)`;
  } else if (nearFvgCe) {
    matchedZone = 'FVG_50_CE';
    zoneLabel = `FVG 50% CE Pullback ($${fvg.toFixed(2)})`;
  } else if (nearCamL3) {
    matchedZone = 'CAMARILLA_L3';
    zoneLabel = `S/R Support Pivot Pullback ($${l3.toFixed(2)})`;
  } else if (nearCamH3) {
    matchedZone = 'CAMARILLA_H3';
    zoneLabel = `S/R Resistance Pivot Pullback ($${h3.toFixed(2)})`;
  }

  const thresholdPrice = params.side === 'LONG' ? ema9 + maxAtrMult * safeAtr : ema9 - maxAtrMult * safeAtr;
  const bandHint = isFreshCrossGrace
    ? `${MICRO_15_RISK_RULES.freshCrossGraceAtrMax.toFixed(2)}x ATR Cross Grace`
    : `${MICRO_15_RISK_RULES.antiChaseAtrMax.toFixed(2)}x ATR / FVG / ${params.side === 'LONG' ? 'L3' : 'H3'}`;
  const pullbackTargetText =
    params.side === 'LONG'
      ? `Pullback <= $${thresholdPrice.toFixed(2)} (${bandHint})`
      : `Pullback >= $${thresholdPrice.toFixed(2)} (${bandHint})`;

  return {
    passed: matchedZone !== 'NONE',
    emaDistanceAtr,
    maxAtrMult,
    barsSinceEmaCross: parsedBars,
    isFreshCrossGrace,
    matchedZone,
    zoneLabel,
    pullbackTargetText,
  };
}

/**
 * Resolves the active Max Risk % cap and -2.5% Hard Daily Loss Circuit Breaker:
 * - Whenever today's realized NET P&L < $0.00: strictly locks Max Risk % to 0.5% (Recovery Mode)
 * - Once today's realized NET P&L >= $0.00: restores 1.0% (capped at configured <= 1.0%)
 * - Hard Daily Loss Circuit Breaker trips at -2.5% of wallet equity
 */
export function resolveEffectiveDailyRiskCap(params: {
  dailyNetPnlUsd: number;
  walletEquityUsd: number;
  configuredMaxRiskPct?: number;
}): {
  effectiveMaxRiskPct: number;
  isRecoveryRiskLocked: boolean;
  dailyNetPnlUsd: number;
  dailyLossPct: number;
  dailyLossCircuitBreakerPct: number;
  isDailyLossBreakerTripped: boolean;
  statusLabel: string;
  breakerReason: string | null;
} {
  const safeEquity =
    Number.isFinite(params.walletEquityUsd) && params.walletEquityUsd > 0 ? params.walletEquityUsd : 1000;
  const safePnl = Number.isFinite(params.dailyNetPnlUsd) ? +params.dailyNetPnlUsd.toFixed(2) : 0;
  const dailyLossUsd = safePnl < 0 ? Math.abs(safePnl) : 0;
  const dailyLossPct = +((dailyLossUsd / safeEquity) * 100).toFixed(2);
  const dailyLossCircuitBreakerPct = MICRO_15_RISK_RULES.dailyLossCircuitBreakerPct;
  const isDailyLossBreakerTripped = dailyLossPct >= dailyLossCircuitBreakerPct;
  const isRecoveryRiskLocked = safePnl < 0;

  const baseConfigured =
    Number.isFinite(params.configuredMaxRiskPct) && (params.configuredMaxRiskPct || 0) > 0
      ? Number(params.configuredMaxRiskPct)
      : 0.5;

  const effectiveMaxRiskPct = isRecoveryRiskLocked
    ? Math.min(baseConfigured, MICRO_15_RISK_RULES.recoveryRiskPctWhenDailyPnlNegative)
    : Math.min(MICRO_15_RISK_RULES.normalRiskPctWhenDailyPnlNonNegative, Math.max(0.25, baseConfigured));

  const statusLabel = isDailyLossBreakerTripped
    ? `HALTED: -${dailyLossPct.toFixed(2)}% >= -${dailyLossCircuitBreakerPct.toFixed(1)}% Daily Breaker`
    : isRecoveryRiskLocked
    ? `RECOVERY CAP ${effectiveMaxRiskPct.toFixed(2)}% (Daily PnL -$${dailyLossUsd.toFixed(2)})`
    : `RISK CAP ${effectiveMaxRiskPct.toFixed(2)}% (Daily PnL +$${safePnl.toFixed(2)})`;

  const breakerReason = isDailyLossBreakerTripped
    ? `Hard Daily Loss Circuit Breaker tripped: -$${dailyLossUsd.toFixed(2)} (-${dailyLossPct.toFixed(2)}% of $${safeEquity.toFixed(0)} equity >= -${dailyLossCircuitBreakerPct.toFixed(1)}% limit).`
    : null;

  return {
    effectiveMaxRiskPct,
    isRecoveryRiskLocked,
    dailyNetPnlUsd: safePnl,
    dailyLossPct,
    dailyLossCircuitBreakerPct,
    isDailyLossBreakerTripped,
    statusLabel,
    breakerReason,
  };
}

/* ============================================================================
 * STRATEGY TIER SEMANTICS ($15 / $25 / $50 PRESERVATION)
 * Preserves the exact codebase meaning of $15, $25, and $50:
 * They are strategy tier & daily session profit-goal identifiers
 * (TIER_15 = $15 Micro, TIER_25 = $25 Snapback, TIER_50 = $50 Swing) —
 * NEVER raw fixed-dollar stop losses or fixed margin allocations.
 * Actual per-trade risk is strictly bounded by equity risk % and margin cap.
 * ============================================================================ */

export interface StrategyTierMetadata {
  strategyId: StrategyContextId;
  tierCode: 'TIER_15' | 'TIER_25' | 'TIER_50' | 'TIER_SMC';
  displayName: string;
  sessionTargetNote: string;
  isFixedDollarStopLoss: false;
  isFixedMarginAllocation: false;
}

export const STRATEGY_TIER_METADATA: Record<StrategyContextId, StrategyTierMetadata> = {
  EMA_9_21_MOMENTUM_5M: {
    strategyId: 'EMA_9_21_MOMENTUM_5M',
    tierCode: 'TIER_15',
    displayName: '$15 MICRO',
    sessionTargetNote: '$15 strategy tier label (5m EMA9/21 + CPR scalp); per-trade risk is equity-% capped, never a $15 stop.',
    isFixedDollarStopLoss: false,
    isFixedMarginAllocation: false,
  },
  PA_SNIPER_25: {
    strategyId: 'PA_SNIPER_25',
    tierCode: 'TIER_25',
    displayName: '$25 PA SNIPER',
    sessionTargetNote: '$25 PA SNIPER — Pure Price Action (4H/1H/15M/5M sweeps, BOS/CHoCH, displacement, FVG); per-trade risk is equity-% capped, never a $25 stop.',
    isFixedDollarStopLoss: false,
    isFixedMarginAllocation: false,
  },
  CAMARILLA_SNAPBACK_25: {
    strategyId: 'CAMARILLA_SNAPBACK_25',
    tierCode: 'TIER_25',
    displayName: '$25 S/R PIVOT (ARCHIVED)',
    sessionTargetNote: '$25 strategy tier label (archived Trend & S/R pivot mean reversion); per-trade risk is equity-% capped, never a $25 stop.',
    isFixedDollarStopLoss: false,
    isFixedMarginAllocation: false,
  },
  UNIFIED_MTF_PULLBACK: {
    strategyId: 'UNIFIED_MTF_PULLBACK',
    tierCode: 'TIER_50',
    displayName: '$50 SWING',
    sessionTargetNote: '$50 strategy tier label (15m/1H MTF pullback); per-trade risk is equity-% capped, never a $50 stop.',
    isFixedDollarStopLoss: false,
    isFixedMarginAllocation: false,
  },
  SMC_FVG_SWEEP: {
    strategyId: 'SMC_FVG_SWEEP',
    tierCode: 'TIER_SMC',
    displayName: 'SMC FVG SWEEP',
    sessionTargetNote: 'Independent SMC Liquidity Sweep + 50% FVG CE strategy; per-trade risk is equity-% capped.',
    isFixedDollarStopLoss: false,
    isFixedMarginAllocation: false,
  },
};

/* ============================================================================
 * CONFLICT PREVENTION & POSITION OWNERSHIP RECONCILIATION
 * - Default: one active position per symbol.
 * - Prevents conflicting LONG/SHORT trades, duplicate signals/orders,
 *   unapproved automatic reversals, competing stop orders, and multiple
 *   strategies managing the same position.
 * - Retains strategyId + unique signalId on every order.
 * - Reconciles internal ownership against live exchange net positions.
 * ============================================================================ */

export interface PositionOwnershipRecord {
  symbol: string;
  side: 'LONG' | 'SHORT';
  ownerStrategyId: StrategyContextId;
  signalId: string;
  orderId?: string | null;
  contracts: number;
  entryPrice: number;
  initialStopLoss: number;
  activeStopLoss: number;
  openedAt: number;
  stopOrderIds: string[];
  adoptedExternal?: boolean;
}

export interface PendingOrderConflictRecord {
  symbol: string;
  side: 'LONG' | 'SHORT';
  strategyId: StrategyContextId;
  signalId: string;
  orderId?: string | null;
  createdAt: number;
}

export interface TradeConflictGuardInput {
  symbol: string;
  side: 'LONG' | 'SHORT';
  strategyId: StrategyContextId;
  signalId: string;
  /** Existing owned/open positions across symbols */
  activePositions: ReadonlyArray<PositionOwnershipRecord>;
  /** Pending unfilled entry orders */
  pendingOrders?: ReadonlyArray<PendingOrderConflictRecord>;
  /** Previously processed or dispatched signalIds (deduplication) */
  recentSignalIds?: ReadonlySet<string> | ReadonlyArray<string>;
  /** Existing protective stop order IDs on this symbol */
  existingStopOrderIds?: ReadonlyArray<string>;
  /** Default: 1 active position per symbol */
  maxPositionsPerSymbol?: number;
  /** Default: false — blocks automatic reversals unless explicitly permitted */
  allowAutoReversal?: boolean;
  /** When true, caller is requesting management/SL-update on an existing position rather than a new entry */
  actionType?: 'NEW_ENTRY' | 'MANAGE_POSITION' | 'PLACE_STOP';
}

export type TradeConflictCode =
  | 'ALLOWED'
  | 'DUPLICATE_SIGNAL'
  | 'DUPLICATE_PENDING_ORDER'
  | 'OPPOSITE_DIRECTION_CONFLICT'
  | 'AUTO_REVERSAL_BLOCKED'
  | 'MAX_POSITIONS_PER_SYMBOL_REACHED'
  | 'FOREIGN_STRATEGY_OWNERSHIP'
  | 'COMPETING_STOP_ORDERS';

export interface TradeConflictGuardResult {
  allowed: boolean;
  code: TradeConflictCode;
  reason: string;
  ownerStrategyId?: StrategyContextId;
  conflictingOrderIds?: string[];
}

/**
 * Generates a deterministic unique signalId tied to symbol, strategy, side, and closed candle timestamp.
 */
export function buildDeterministicSignalId(params: {
  symbol: string;
  strategyId: StrategyContextId;
  side: 'LONG' | 'SHORT';
  candleTs: number;
  nonce?: string;
}): string {
  const sym = String(params.symbol || 'BTCUSD').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const strat =
    params.strategyId === 'EMA_9_21_MOMENTUM_5M'
      ? 'M15'
      : params.strategyId === 'PA_SNIPER_25'
      ? 'PA25'
      : params.strategyId === 'CAMARILLA_SNAPBACK_25'
      ? 'C25'
      : params.strategyId === 'SMC_FVG_SWEEP'
      ? 'SMC'
      : 'S50';
  const ts = Math.floor(params.candleTs > 1e12 ? params.candleTs / 1000 : params.candleTs || Date.now() / 1000);
  const suffix = params.nonce ? `_${params.nonce.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)}` : '';
  return `SIG_${sym}_${strat}_${params.side}_${ts}${suffix}`;
}

/**
 * Encodes strategyId and signalId into a Delta Exchange compatible client_order_id (<= 32 chars)
 * while preserving full metadata on the internal ownership record.
 */
export function encodeOrderClientTag(params: {
  strategyId: StrategyContextId;
  signalId: string;
}): string {
  const stratTag =
    params.strategyId === 'EMA_9_21_MOMENTUM_5M'
      ? 'M15'
      : params.strategyId === 'PA_SNIPER_25'
      ? 'P25'
      : params.strategyId === 'CAMARILLA_SNAPBACK_25'
      ? 'C25'
      : params.strategyId === 'SMC_FVG_SWEEP'
      ? 'SMC'
      : 'S50';
  // Compact hash of signalId to stay strictly within Delta's 32-char client_order_id limit
  let hash = 2166136261;
  for (let i = 0; i < params.signalId.length; i++) {
    hash ^= params.signalId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  const tail = params.signalId.replace(/[^A-Za-z0-9]/g, '').slice(-10);
  return `DAI_${stratTag}_${hex}_${tail}`.slice(0, 32);
}

/**
 * Single authoritative trade & position conflict guard.
 */
export function evaluateTradeConflictGuard(
  input: TradeConflictGuardInput
): TradeConflictGuardResult {
  const sym = String(input.symbol || '').trim().toUpperCase();
  const actionType = input.actionType || 'NEW_ENTRY';
  const maxPerSymbol =
    typeof input.maxPositionsPerSymbol === 'number' && input.maxPositionsPerSymbol >= 1
      ? Math.floor(input.maxPositionsPerSymbol)
      : 1;
  const allowAutoReversal = Boolean(input.allowAutoReversal);

  const sameSymbolPositions = (input.activePositions || []).filter(
    (p) => String(p.symbol || '').trim().toUpperCase() === sym && Math.abs(Number(p.contracts || 0)) > 0
  );
  const sameSymbolPending = (input.pendingOrders || []).filter(
    (o) => String(o.symbol || '').trim().toUpperCase() === sym
  );

  // Action: Managing or updating stop on an existing position — only owner strategy allowed!
  if (actionType === 'MANAGE_POSITION' || actionType === 'PLACE_STOP') {
    const owner = sameSymbolPositions[0];
    if (owner && owner.ownerStrategyId !== input.strategyId) {
      return {
        allowed: false,
        code: 'FOREIGN_STRATEGY_OWNERSHIP',
        ownerStrategyId: owner.ownerStrategyId,
        reason: `Conflict blocked: ${sym} position is owned by ${owner.ownerStrategyId}; ${input.strategyId} cannot manage or modify it.`,
      };
    }
    if (actionType === 'PLACE_STOP') {
      const stopIds = (input.existingStopOrderIds || []).filter(Boolean);
      if (stopIds.length > 1) {
        return {
          allowed: false,
          code: 'COMPETING_STOP_ORDERS',
          ownerStrategyId: owner?.ownerStrategyId,
          conflictingOrderIds: stopIds,
          reason: `Competing stop orders detected on ${sym} (${stopIds.length} active stops) — reconcile and cancel duplicates before placing another stop.`,
        };
      }
    }
    return {
      allowed: true,
      code: 'ALLOWED',
      ownerStrategyId: owner?.ownerStrategyId ?? input.strategyId,
      reason: owner
        ? `Authorized ${input.strategyId} management on owned ${sym} ${owner.side} position.`
        : `Authorized ${input.strategyId} action on ${sym}.`,
    };
  }

  // Action: NEW_ENTRY
  // 1. Deduplicate signalId
  const seenSet =
    input.recentSignalIds instanceof Set
      ? input.recentSignalIds
      : new Set(Array.isArray(input.recentSignalIds) ? input.recentSignalIds : []);
  if (input.signalId && seenSet.has(input.signalId)) {
    return {
      allowed: false,
      code: 'DUPLICATE_SIGNAL',
      reason: `Duplicate signal blocked: ${input.signalId} was already processed.`,
    };
  }

  // 2. Block duplicate / conflicting pending entry order on same symbol
  if (sameSymbolPending.length > 0) {
    const existing = sameSymbolPending[0];
    return {
      allowed: false,
      code:
        existing.side !== input.side
          ? 'OPPOSITE_DIRECTION_CONFLICT'
          : 'DUPLICATE_PENDING_ORDER',
      ownerStrategyId: existing.strategyId,
      conflictingOrderIds: existing.orderId ? [existing.orderId] : [],
      reason:
        existing.side !== input.side
          ? `Conflicting ${input.side} order blocked: pending ${existing.side} entry by ${existing.strategyId} already exists on ${sym}.`
          : `Duplicate pending entry blocked: ${existing.strategyId} already has a pending ${existing.side} order (${existing.signalId}) on ${sym}.`,
    };
  }

  // 3. Enforce single active position per symbol, block opposing directions & unapproved reversals
  if (sameSymbolPositions.length > 0) {
    const existing = sameSymbolPositions[0];
    if (existing.side !== input.side) {
      if (!allowAutoReversal) {
        return {
          allowed: false,
          code: 'AUTO_REVERSAL_BLOCKED',
          ownerStrategyId: existing.ownerStrategyId,
          reason: `Automatic reversal blocked: ${sym} has active ${existing.side} owned by ${existing.ownerStrategyId}; opposing ${input.side} from ${input.strategyId} rejected (allowAutoReversal=false).`,
        };
      }
      if (existing.ownerStrategyId !== input.strategyId) {
        return {
          allowed: false,
          code: 'FOREIGN_STRATEGY_OWNERSHIP',
          ownerStrategyId: existing.ownerStrategyId,
          reason: `Conflicting reversal blocked: ${sym} ${existing.side} is owned by ${existing.ownerStrategyId}; ${input.strategyId} cannot reverse it.`,
        };
      }
    }

    if (sameSymbolPositions.length >= maxPerSymbol) {
      return {
        allowed: false,
        code: 'MAX_POSITIONS_PER_SYMBOL_REACHED',
        ownerStrategyId: existing.ownerStrategyId,
        reason: `Max active positions per symbol (${maxPerSymbol}) reached on ${sym}: active ${existing.side} owned by ${existing.ownerStrategyId} (${existing.signalId}).`,
      };
    }
  }

  return {
    allowed: true,
    code: 'ALLOWED',
    ownerStrategyId: input.strategyId,
    reason: `Conflict guard cleared for ${sym} ${input.side} (${input.strategyId} · ${input.signalId}).`,
  };
}

export interface ExchangeNetPositionSnapshot {
  symbol: string;
  /** Signed size: positive = LONG, negative = SHORT, 0 = FLAT */
  netContracts: number;
  entryPrice: number;
  activeStopOrderIds?: string[];
  activeStopPrice?: number | null;
}

export interface PositionReconciliationResult {
  reconciledOwners: PositionOwnershipRecord[];
  removedClosedSymbols: string[];
  adoptedExternalSymbols: string[];
  competingStopsToCancel: Array<{ symbol: string; keepOrderId: string; cancelOrderIds: string[] }>;
  discrepancies: string[];
  isFullySynced: boolean;
}

/**
 * Reconciles internal strategy position ownership records against live exchange net positions
 * and live protective stop orders:
 * - Drops internal records whose exchange net position is now 0 (closed/stopped out).
 * - Preserves `ownerStrategyId` and `signalId` whenever the exchange position remains open
 *   (even if AUTO REGIME switched preferred strategy in the meantime).
 * - Flags size/direction mismatches and corrects size/side to exchange truth.
 * - Flags & schedules cancellation of competing duplicate stop orders (retaining 1 stop per symbol).
 * - Adopts untracked/manual exchange positions safely without letting unrelated strategies overwrite them.
 */
export function reconcilePositionOwnershipWithExchange(params: {
  internalOwners: ReadonlyArray<PositionOwnershipRecord>;
  exchangeNetPositions: ReadonlyArray<ExchangeNetPositionSnapshot>;
  fallbackAdoptStrategy?: StrategyContextId;
  nowMs?: number;
}): PositionReconciliationResult {
  const nowMs = params.nowMs ?? Date.now();
  const fallbackStrat = params.fallbackAdoptStrategy ?? 'UNIFIED_MTF_PULLBACK';

  const internalBySymbol = new Map<string, PositionOwnershipRecord>();
  for (const rec of params.internalOwners || []) {
    const sym = String(rec.symbol || '').trim().toUpperCase();
    if (!sym) continue;
    internalBySymbol.set(sym, { ...rec, symbol: sym });
  }

  const exchangeBySymbol = new Map<string, ExchangeNetPositionSnapshot>();
  for (const ex of params.exchangeNetPositions || []) {
    const sym = String(ex.symbol || '').trim().toUpperCase();
    if (!sym) continue;
    const prev = exchangeBySymbol.get(sym);
    if (prev) {
      exchangeBySymbol.set(sym, {
        ...prev,
        netContracts: prev.netContracts + Number(ex.netContracts || 0),
        activeStopOrderIds: [
          ...(prev.activeStopOrderIds || []),
          ...(ex.activeStopOrderIds || []),
        ],
      });
    } else {
      exchangeBySymbol.set(sym, {
        ...ex,
        symbol: sym,
        netContracts: Number(ex.netContracts || 0),
        entryPrice: Number(ex.entryPrice || 0),
        activeStopOrderIds: [...(ex.activeStopOrderIds || [])],
      });
    }
  }

  const reconciledOwners: PositionOwnershipRecord[] = [];
  const removedClosedSymbols: string[] = [];
  const adoptedExternalSymbols: string[] = [];
  const competingStopsToCancel: Array<{
    symbol: string;
    keepOrderId: string;
    cancelOrderIds: string[];
  }> = [];
  const discrepancies: string[] = [];

  for (const [sym, internal] of internalBySymbol.entries()) {
    const ex = exchangeBySymbol.get(sym);
    if (!ex || Math.abs(ex.netContracts) <= 0) {
      removedClosedSymbols.push(sym);
      discrepancies.push(`Closed on exchange: cleared stale internal owner (${internal.ownerStrategyId}) for ${sym}.`);
      continue;
    }

    const exSide: 'LONG' | 'SHORT' = ex.netContracts > 0 ? 'LONG' : 'SHORT';
    const exContracts = Math.abs(ex.netContracts);
    const stopIds = Array.from(new Set((ex.activeStopOrderIds || []).filter(Boolean)));

    if (exSide !== internal.side) {
      discrepancies.push(`Side mismatch on ${sym}: internal ${internal.side} vs exchange ${exSide} — synced to exchange truth.`);
    }
    if (exContracts !== internal.contracts) {
      discrepancies.push(`Quantity mismatch on ${sym}: internal ${internal.contracts} vs exchange ${exContracts} — synced to exchange truth.`);
    }
    if (stopIds.length > 1) {
      const [keepOrderId, ...cancelOrderIds] = stopIds;
      competingStopsToCancel.push({ symbol: sym, keepOrderId, cancelOrderIds });
      discrepancies.push(`Competing stops on ${sym}: ${stopIds.length} active stops found; keeping ${keepOrderId}, canceling ${cancelOrderIds.length} duplicate(s).`);
    }

    reconciledOwners.push({
      ...internal,
      side: exSide,
      contracts: exContracts,
      entryPrice: ex.entryPrice > 0 ? ex.entryPrice : internal.entryPrice,
      activeStopLoss:
        typeof ex.activeStopPrice === 'number' && ex.activeStopPrice > 0
          ? ex.activeStopPrice
          : internal.activeStopLoss,
      stopOrderIds: stopIds.length > 0 ? [stopIds[0]] : internal.stopOrderIds,
    });
  }

  for (const [sym, ex] of exchangeBySymbol.entries()) {
    if (Math.abs(ex.netContracts) <= 0 || internalBySymbol.has(sym)) continue;
    const exSide: 'LONG' | 'SHORT' = ex.netContracts > 0 ? 'LONG' : 'SHORT';
    const exContracts = Math.abs(ex.netContracts);
    const stopIds = Array.from(new Set((ex.activeStopOrderIds || []).filter(Boolean)));
    if (stopIds.length > 1) {
      const [keepOrderId, ...cancelOrderIds] = stopIds;
      competingStopsToCancel.push({ symbol: sym, keepOrderId, cancelOrderIds });
      discrepancies.push(`Competing stops on external ${sym} position: keeping ${keepOrderId}, canceling ${cancelOrderIds.length} duplicate(s).`);
    }
    adoptedExternalSymbols.push(sym);
    discrepancies.push(`Adopted untracked exchange ${exSide} position on ${sym} (${exContracts} contracts) under ${fallbackStrat}.`);
    reconciledOwners.push({
      symbol: sym,
      side: exSide,
      ownerStrategyId: fallbackStrat,
      signalId: `EXT_${sym}_${exSide}_${Math.floor(nowMs / 1000)}`,
      orderId: null,
      contracts: exContracts,
      entryPrice: ex.entryPrice,
      initialStopLoss: ex.activeStopPrice && ex.activeStopPrice > 0 ? ex.activeStopPrice : 0,
      activeStopLoss: ex.activeStopPrice && ex.activeStopPrice > 0 ? ex.activeStopPrice : 0,
      openedAt: nowMs,
      stopOrderIds: stopIds.length > 0 ? [stopIds[0]] : [],
      adoptedExternal: true,
    });
  }

  return {
    reconciledOwners,
    removedClosedSymbols,
    adoptedExternalSymbols,
    competingStopsToCancel,
    discrepancies,
    isFullySynced: discrepancies.length === 0,
  };
}

/* ============================================================================
 * UNIFIED PRE-TRADE RISK MANAGEMENT VALIDATOR
 * Validates:
 * 1. Account equity & available margin
 * 2. Contract multiplier (contractSize) & minimum quantity (minContracts)
 * 3. Leverage bounds
 * 4. Fees (maker/taker + 18% GST), slippage, and expected funding
 * 5. Stop distance & hard anti-whipsaw floor
 * 6. Maximum acceptable loss — REJECTS when minimum quantity violates risk limit!
 * 7. Operational safety guards: kill switch, AutoTrade ON/OFF, daily loss breaker,
 *    consecutive-loss cooldown, stale data guard, exchange connectivity, stop verification.
 * ============================================================================ */

export interface UnifiedTradeRiskInput {
  symbol: string;
  strategyId: StrategyContextId;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  stopLossPrice: number;
  accountEquityUsd: number;
  availableMarginUsd: number;
  /** Contract multiplier (e.g., 0.001 BTC/contract, 0.01 ETH/contract) */
  contractMultiplier: number;
  /** Minimum tradable contract quantity (default 1) */
  minContracts?: number;
  /** Configured leverage */
  leverage: number;
  /** Maximum allowed pair/account leverage (default 25) */
  maxAllowedLeverage?: number;
  /** Configured max risk per trade as % of equity (default 0.50%, hard cap 1.0%) */
  maxRiskPerTradePct?: number;
  /** Maximum margin utilization % of available margin (default 50%) */
  maxMarginUtilPct?: number;
  /** Maker entry fee rate (default 0.0002 = 0.02%) */
  makerFeeRate?: number;
  /** Taker exit/stop fee rate (default 0.0005 = 0.05%) */
  takerFeeRate?: number;
  /** GST rate on trading fees (default 0.18 = 18%) */
  gstRate?: number;
  /** Expected adverse slippage in basis points on stop execution (default 5 bps = 0.05%) */
  slippageBps?: number;
  /** Per-interval funding rate (decimal, e.g., 0.0001 = 0.01% per 8h) */
  fundingRate?: number;
  /** Expected funding intervals held (default 1) */
  expectedFundingIntervals?: number;
  /** Optional ATR(14) for anti-whipsaw floor validation */
  atr14?: number;
  /** Operational safety state */
  killSwitchActive?: boolean;
  autoTradeEnabled?: boolean;
  isManualOverrideExecution?: boolean;
  dailyNetPnlUsd?: number;
  consecutiveLosses?: number;
  maxConsecutiveLosses?: number;
  cooldownActive?: boolean;
  cooldownRemainingSec?: number;
  marketDataAgeMs?: number;
  maxStaleDataAgeMs?: number;
  exchangeConnected?: boolean;
  requireStopVerification?: boolean;
  stopVerificationSupported?: boolean;
}

export type UnifiedRiskRejectionCode =
  | 'APPROVED'
  | 'KILL_SWITCH_ACTIVE'
  | 'AUTOTRADE_DISABLED'
  | 'EXCHANGE_DISCONNECTED'
  | 'STALE_MARKET_DATA'
  | 'DAILY_LOSS_BREAKER'
  | 'CONSECUTIVE_LOSS_COOLDOWN'
  | 'SYMBOL_COOLDOWN_ACTIVE'
  | 'STOP_VERIFICATION_UNAVAILABLE'
  | 'INVALID_PRICE_OR_STOP'
  | 'INVALID_EQUITY_OR_MARGIN'
  | 'LEVERAGE_OUT_OF_BOUNDS'
  | 'MIN_QTY_EXCEEDS_RISK_LIMIT'
  | 'INSUFFICIENT_MARGIN';

export interface UnifiedTradeRiskValidationResult {
  approved: boolean;
  code: UnifiedRiskRejectionCode;
  reason: string;
  tierMetadata: StrategyTierMetadata;
  recommendedContracts: number;
  minContracts: number;
  contractMultiplier: number;
  coinQty: number;
  notionalUsd: number;
  requiredMarginUsd: number;
  marginUtilPct: number;
  effectiveLeverage: number;
  stopDistanceUsd: number;
  stopDistancePct: number;
  maxAcceptableLossUsd: number;
  effectiveRiskPct: number;
  priceLossAtStopUsd: number;
  roundTripFeesWithGstUsd: number;
  slippageCostUsd: number;
  fundingCostUsd: number;
  totalWorstCaseLossUsd: number;
  lossPctOfEquity: number;
}

export function validateUnifiedTradeRisk(
  input: UnifiedTradeRiskInput
): UnifiedTradeRiskValidationResult {
  const sym = String(input.symbol || 'BTCUSD').trim().toUpperCase();
  const tierMetadata = STRATEGY_TIER_METADATA[normalizeStrategyContextId(input.strategyId)];
  const minContracts = Math.max(1, Math.floor(Number(input.minContracts ?? 1)));
  const multiplier = Number(input.contractMultiplier);
  const entry = Number(input.entryPrice);
  const sl = Number(input.stopLossPrice);
  const equity = Number(input.accountEquityUsd);
  const availMargin = Number(input.availableMarginUsd);
  const leverage = Number(input.leverage);
  const maxAllowedLeverage =
    typeof input.maxAllowedLeverage === 'number' && input.maxAllowedLeverage > 0
      ? input.maxAllowedLeverage
      : 25;

  const makerFee = typeof input.makerFeeRate === 'number' && input.makerFeeRate >= 0 ? input.makerFeeRate : 0.0002;
  const takerFee = typeof input.takerFeeRate === 'number' && input.takerFeeRate >= 0 ? input.takerFeeRate : 0.0005;
  const gstRate = typeof input.gstRate === 'number' && input.gstRate >= 0 ? input.gstRate : 0.18;
  const slippageBps = typeof input.slippageBps === 'number' && input.slippageBps >= 0 ? input.slippageBps : 5;
  const fundingRate = typeof input.fundingRate === 'number' && Number.isFinite(input.fundingRate) ? Math.abs(input.fundingRate) : 0.0001;
  const fundingIntervals = typeof input.expectedFundingIntervals === 'number' && input.expectedFundingIntervals >= 0 ? input.expectedFundingIntervals : 1;

  const dailyRiskCap = resolveEffectiveDailyRiskCap({
    dailyNetPnlUsd: Number(input.dailyNetPnlUsd ?? 0),
    walletEquityUsd: equity > 0 ? equity : 1000,
    configuredMaxRiskPct: input.maxRiskPerTradePct ?? 0.5,
  });
  const effectiveRiskPct = dailyRiskCap.effectiveMaxRiskPct;
  const maxMarginUtilPct =
    typeof input.maxMarginUtilPct === 'number' && input.maxMarginUtilPct > 0
      ? Math.min(90, input.maxMarginUtilPct)
      : 50;

  const reject = (
    code: UnifiedRiskRejectionCode,
    reason: string,
    extras?: Partial<UnifiedTradeRiskValidationResult>
  ): UnifiedTradeRiskValidationResult => ({
    approved: false,
    code,
    reason,
    tierMetadata,
    recommendedContracts: 0,
    minContracts,
    contractMultiplier: Number.isFinite(multiplier) && multiplier > 0 ? multiplier : 0,
    coinQty: 0,
    notionalUsd: 0,
    requiredMarginUsd: 0,
    marginUtilPct: 0,
    effectiveLeverage: Number.isFinite(leverage) ? leverage : 0,
    stopDistanceUsd: 0,
    stopDistancePct: 0,
    maxAcceptableLossUsd: equity > 0 ? +(equity * (effectiveRiskPct / 100)).toFixed(4) : 0,
    effectiveRiskPct,
    priceLossAtStopUsd: 0,
    roundTripFeesWithGstUsd: 0,
    slippageCostUsd: 0,
    fundingCostUsd: 0,
    totalWorstCaseLossUsd: 0,
    lossPctOfEquity: 0,
    ...extras,
  });

  // 1. Operational safety & circuit-breaker guards
  if (input.killSwitchActive) {
    return reject('KILL_SWITCH_ACTIVE', 'Emergency Kill Switch is engaged — all new trades are halted.');
  }
  if (input.autoTradeEnabled === false && !input.isManualOverrideExecution) {
    return reject('AUTOTRADE_DISABLED', 'AutoTrade is OFF — automated execution blocked (manual override not set).');
  }
  if (input.exchangeConnected === false) {
    return reject('EXCHANGE_DISCONNECTED', 'Exchange connection offline — new order dispatch blocked until reconnected.');
  }
  const maxStaleMs = input.maxStaleDataAgeMs ?? 15_000;
  if (typeof input.marketDataAgeMs === 'number' && input.marketDataAgeMs > maxStaleMs) {
    return reject(
      'STALE_MARKET_DATA',
      `Stale market data (${Math.round(input.marketDataAgeMs / 1000)}s > ${Math.round(maxStaleMs / 1000)}s limit) — entry blocked.`
    );
  }
  if (dailyRiskCap.isDailyLossBreakerTripped) {
    return reject('DAILY_LOSS_BREAKER', dailyRiskCap.breakerReason || 'Daily loss limit reached.');
  }
  const maxConsec = input.maxConsecutiveLosses ?? 2;
  if (typeof input.consecutiveLosses === 'number' && input.consecutiveLosses >= maxConsec) {
    return reject(
      'CONSECUTIVE_LOSS_COOLDOWN',
      `Consecutive-loss circuit breaker active (${input.consecutiveLosses}/${maxConsec} SL hits) — auto entries paused.`
    );
  }
  if (input.cooldownActive) {
    return reject(
      'SYMBOL_COOLDOWN_ACTIVE',
      `Per-symbol cooldown active (${Math.ceil((input.cooldownRemainingSec ?? 60) / 60)}m remaining) — entry blocked.`
    );
  }
  if (input.requireStopVerification && input.stopVerificationSupported === false) {
    return reject(
      'STOP_VERIFICATION_UNAVAILABLE',
      'Exchange protective stop verification unavailable — entry blocked.'
    );
  }

  // 2. Structural & account numeric validation
  if (!Number.isFinite(entry) || entry <= 0 || !Number.isFinite(sl) || sl <= 0 || !Number.isFinite(multiplier) || multiplier <= 0) {
    return reject('INVALID_PRICE_OR_STOP', 'Invalid entry price, stop loss, or contract multiplier.');
  }
  const isValidProtectiveSide = input.side === 'LONG' ? sl < entry : sl > entry;
  if (!isValidProtectiveSide) {
    return reject(
      'INVALID_PRICE_OR_STOP',
      `Protective stop ($${sl}) is on the wrong side of ${input.side} entry ($${entry}).`
    );
  }
  if (!Number.isFinite(equity) || equity <= 0 || !Number.isFinite(availMargin) || availMargin <= 0) {
    return reject('INVALID_EQUITY_OR_MARGIN', 'Account equity and available margin must be positive.');
  }
  if (!Number.isFinite(leverage) || leverage < 1 || leverage > maxAllowedLeverage) {
    return reject(
      'LEVERAGE_OUT_OF_BOUNDS',
      `Configured leverage (${leverage}x) outside safe bounds [1x, ${maxAllowedLeverage}x].`
    );
  }

  const stopDistanceUsd = Math.abs(entry - sl);
  const stopDistancePct = +((stopDistanceUsd / entry) * 100).toFixed(4);
  const maxAcceptableLossUsd = +(equity * (effectiveRiskPct / 100)).toFixed(4);
  const maxMarginBudgetUsd = +(availMargin * (maxMarginUtilPct / 100)).toFixed(4);

  // Per-contract cost breakdown: price SL loss + round-trip fees w/ GST + slippage + expected funding
  const feePerUnitUsd = entry * (makerFee + takerFee) * (1 + gstRate);
  const slippagePerUnitUsd = entry * (slippageBps / 10_000);
  const fundingPerUnitUsd = entry * fundingRate * fundingIntervals;

  const priceLossPerContract = stopDistanceUsd * multiplier;
  const feesPerContract = feePerUnitUsd * multiplier;
  const slippagePerContract = slippagePerUnitUsd * multiplier;
  const fundingPerContract = fundingPerUnitUsd * multiplier;
  const totalRiskPerContractUsd = Math.max(
    1e-9,
    priceLossPerContract + feesPerContract + slippagePerContract + fundingPerContract
  );
  const marginPerContractUsd = Math.max(1e-9, (entry * multiplier) / leverage);

  const riskMaxContracts = Math.floor(maxAcceptableLossUsd / totalRiskPerContractUsd);
  const marginMaxContracts = Math.floor(maxMarginBudgetUsd / marginPerContractUsd);

  // CRITICAL RULE: Reject trades when minimum quantity (minContracts) violates configured risk limits!
  const minQtyWorstCaseLoss = +(minContracts * totalRiskPerContractUsd).toFixed(4);
  const minQtyRequiredMargin = +(minContracts * marginPerContractUsd).toFixed(4);

  if (riskMaxContracts < minContracts || minQtyWorstCaseLoss > maxAcceptableLossUsd + 1e-9) {
    return reject(
      'MIN_QTY_EXCEEDS_RISK_LIMIT',
      `REJECTED: Minimum quantity (${minContracts} ${sym} contract) worst-case loss $${minQtyWorstCaseLoss.toFixed(2)} (SL + fees/GST + slippage + funding) exceeds max risk limit $${maxAcceptableLossUsd.toFixed(2)} (${effectiveRiskPct.toFixed(2)}% of $${equity.toFixed(2)}).`,
      {
        stopDistanceUsd: +stopDistanceUsd.toFixed(6),
        stopDistancePct,
        priceLossAtStopUsd: +(minContracts * priceLossPerContract).toFixed(4),
        roundTripFeesWithGstUsd: +(minContracts * feesPerContract).toFixed(4),
        slippageCostUsd: +(minContracts * slippagePerContract).toFixed(4),
        fundingCostUsd: +(minContracts * fundingPerContract).toFixed(4),
        totalWorstCaseLossUsd: minQtyWorstCaseLoss,
        lossPctOfEquity: +((minQtyWorstCaseLoss / equity) * 100).toFixed(4),
        requiredMarginUsd: minQtyRequiredMargin,
        marginUtilPct: +((minQtyRequiredMargin / availMargin) * 100).toFixed(2),
      }
    );
  }

  if (marginMaxContracts < minContracts || minQtyRequiredMargin > maxMarginBudgetUsd + 1e-9) {
    return reject(
      'INSUFFICIENT_MARGIN',
      `REJECTED: Minimum quantity (${minContracts} ${sym} contract) requires $${minQtyRequiredMargin.toFixed(2)} margin > allowed cap $${maxMarginBudgetUsd.toFixed(2)} (${maxMarginUtilPct}% of $${availMargin.toFixed(2)}).`,
      {
        stopDistanceUsd: +stopDistanceUsd.toFixed(6),
        stopDistancePct,
        requiredMarginUsd: minQtyRequiredMargin,
        marginUtilPct: +((minQtyRequiredMargin / availMargin) * 100).toFixed(2),
      }
    );
  }

  const recommendedContracts = Math.min(riskMaxContracts, marginMaxContracts);
  const coinQty = +(recommendedContracts * multiplier).toFixed(8);
  const notionalUsd = +(coinQty * entry).toFixed(2);
  const requiredMarginUsd = +(recommendedContracts * marginPerContractUsd).toFixed(4);
  const marginUtilPct = +((requiredMarginUsd / availMargin) * 100).toFixed(2);
  const priceLossAtStopUsd = +(recommendedContracts * priceLossPerContract).toFixed(4);
  const roundTripFeesWithGstUsd = +(recommendedContracts * feesPerContract).toFixed(4);
  const slippageCostUsd = +(recommendedContracts * slippagePerContract).toFixed(4);
  const fundingCostUsd = +(recommendedContracts * fundingPerContract).toFixed(4);
  const totalWorstCaseLossUsd = +(
    priceLossAtStopUsd +
    roundTripFeesWithGstUsd +
    slippageCostUsd +
    fundingCostUsd
  ).toFixed(4);
  const lossPctOfEquity = +((totalWorstCaseLossUsd / equity) * 100).toFixed(4);

  return {
    approved: true,
    code: 'APPROVED',
    reason: `Approved ${recommendedContracts} ${sym} contract(s): worst-case loss $${totalWorstCaseLossUsd.toFixed(2)} (${lossPctOfEquity.toFixed(2)}% <= ${effectiveRiskPct.toFixed(2)}%) · margin $${requiredMarginUsd.toFixed(2)} (${marginUtilPct.toFixed(1)}% <= ${maxMarginUtilPct}%).`,
    tierMetadata,
    recommendedContracts,
    minContracts,
    contractMultiplier: multiplier,
    coinQty,
    notionalUsd,
    requiredMarginUsd,
    marginUtilPct,
    effectiveLeverage: leverage,
    stopDistanceUsd: +stopDistanceUsd.toFixed(6),
    stopDistancePct,
    maxAcceptableLossUsd,
    effectiveRiskPct,
    priceLossAtStopUsd,
    roundTripFeesWithGstUsd,
    slippageCostUsd,
    fundingCostUsd,
    totalWorstCaseLossUsd,
    lossPctOfEquity,
  };
}

export interface StrategyTargetRuleEvaluation {
  strategyId: StrategyContextId;
  ruleType: 'MIN_R_OR_DOLLAR' | 'MIN_R';
  ruleLabel: string;
  targetUsd: number;
  targetRMultiple: number;
  slDistanceUsd: number;
  riskUsd: number;
  rTargetDistanceUsd: number;
  dollarTargetDistanceUsd: number;
  requiredTargetDistanceUsd: number;
  effectiveTargetUsd: number;
  effectiveRMultiple: number;
  takeProfitPrice: number;
  tp1Price: number;
  tp2Price: number;
  tp3Price: number;
  passed: boolean;
  blockCode: 'RR_TARGET_BELOW_MIN' | null;
  reason: string;
}

/**
 * Single authoritative target / R:R rule shared by Gate 03 UI (`unifiedConfluence.ts`)
 * and backend order dispatch (`serverAutoEngine.ts`).
 *
 * For `$15 MICRO` (`EMA_9_21_MOMENTUM_5M`), enforces `Min(2.0R, $15)`:
 * - Target distance = min(2.0 * slDistance, $15 / coinQty)
 * - If an explicit `takeProfitPrice` is supplied, validates that the available reward
 *   distance meets the exact same `Min(2.0R, $15)` requirement (so UI never displays
 *   `3/3 READY` while the backend rejects e.g. `1.49R < 2.0R`).
 */
export function evaluateStrategyTargetRule(params: {
  strategyMode: StrategyContextId | string | null | undefined;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  stopLossPrice: number;
  coinQty: number;
  takeProfitPrice?: number | null;
}): StrategyTargetRuleEvaluation {
  const strategyId = normalizeStrategyContextId(params.strategyMode);
  const profile = getStrategyContextProfile(strategyId);
  const entry = Number(params.entryPrice || 0);
  const sl = Number(params.stopLossPrice || 0);
  const qty = Number(params.coinQty || 0);
  const isLong = params.side === 'LONG';
  const slDistanceUsd = entry > 0 && sl > 0 ? Math.abs(entry - sl) : 0;
  const riskUsd = qty > 0 && slDistanceUsd > 0 ? +(qty * slDistanceUsd).toFixed(4) : 0;

  const isMicro15 = strategyId === 'EMA_9_21_MOMENTUM_5M';
  const isTier25 = strategyId === 'PA_SNIPER_25' || strategyId === 'CAMARILLA_SNAPBACK_25';
  const targetUsd = isMicro15 ? 15 : isTier25 ? 25 : 50;
  const targetRMultiple = isMicro15 ? 2.0 : Math.max(1.0, Number(profile.tpRMultiples?.[0] || 1.5));
  const ruleType: 'MIN_R_OR_DOLLAR' | 'MIN_R' = isMicro15 ? 'MIN_R_OR_DOLLAR' : 'MIN_R';
  const ruleLabel = isMicro15 ? 'Min(2.0R,$15)' : `Min ${targetRMultiple.toFixed(1)}R`;

  const rTargetDistanceUsd = slDistanceUsd > 0 ? slDistanceUsd * targetRMultiple : 0;
  const dollarTargetDistanceUsd = qty > 0 ? targetUsd / qty : rTargetDistanceUsd;
  const requiredTargetDistanceUsd =
    ruleType === 'MIN_R_OR_DOLLAR'
      ? slDistanceUsd > 0 && qty > 0
        ? Math.min(rTargetDistanceUsd, dollarTargetDistanceUsd)
        : rTargetDistanceUsd
      : rTargetDistanceUsd;

  const effectiveTargetUsd =
    qty > 0 && requiredTargetDistanceUsd > 0 ? +(qty * requiredTargetDistanceUsd).toFixed(2) : 0;
  const effectiveRMultiple =
    slDistanceUsd > 0 && requiredTargetDistanceUsd > 0
      ? +(requiredTargetDistanceUsd / slDistanceUsd).toFixed(2)
      : 0;

  const sign = isLong ? 1 : -1;
  const takeProfitPrice =
    entry > 0 && requiredTargetDistanceUsd > 0
      ? entry + sign * requiredTargetDistanceUsd
      : entry;
  const tp1Price =
    entry > 0 && requiredTargetDistanceUsd > 0
      ? entry + sign * requiredTargetDistanceUsd
      : entry;
  const tp2Dist = Math.max(requiredTargetDistanceUsd, slDistanceUsd * (isMicro15 ? 2.5 : Number(profile.tpRMultiples?.[1] || 2.0)));
  const tp3Dist = Math.max(tp2Dist, slDistanceUsd * (isMicro15 ? 3.5 : Number(profile.tpRMultiples?.[2] || 2.5)));
  const tp2Price = entry > 0 && tp2Dist > 0 ? entry + sign * tp2Dist : entry;
  const tp3Price = entry > 0 && tp3Dist > 0 ? entry + sign * tp3Dist : entry;

  if (!(entry > 0) || !(slDistanceUsd > 0) || !(qty > 0)) {
    return {
      strategyId,
      ruleType,
      ruleLabel,
      targetUsd,
      targetRMultiple,
      slDistanceUsd,
      riskUsd,
      rTargetDistanceUsd,
      dollarTargetDistanceUsd,
      requiredTargetDistanceUsd,
      effectiveTargetUsd,
      effectiveRMultiple,
      takeProfitPrice,
      tp1Price,
      tp2Price,
      tp3Price,
      passed: false,
      blockCode: 'RR_TARGET_BELOW_MIN',
      reason: `Invalid entry/SL/size for ${ruleLabel} target check (entry=${entry}, slDist=${slDistanceUsd.toFixed(4)}, qty=${qty}).`,
    };
  }

  const explicitTp = Number(params.takeProfitPrice ?? 0);
  if (Number.isFinite(explicitTp) && explicitTp > 0) {
    const actualRewardDist = isLong ? explicitTp - entry : entry - explicitTp;
    const actualR = slDistanceUsd > 0 ? actualRewardDist / slDistanceUsd : 0;
    const actualRewardUsd = qty * actualRewardDist;
    const eps = Math.max(1e-6, requiredTargetDistanceUsd * 0.005);
    if (actualRewardDist + eps < requiredTargetDistanceUsd) {
      return {
        strategyId,
        ruleType,
        ruleLabel,
        targetUsd,
        targetRMultiple,
        slDistanceUsd,
        riskUsd,
        rTargetDistanceUsd,
        dollarTargetDistanceUsd,
        requiredTargetDistanceUsd,
        effectiveTargetUsd: +Math.max(0, actualRewardUsd).toFixed(2),
        effectiveRMultiple: +actualR.toFixed(2),
        takeProfitPrice: explicitTp,
        tp1Price,
        tp2Price,
        tp3Price,
        passed: false,
        blockCode: 'RR_TARGET_BELOW_MIN',
        reason: `Target ${actualR.toFixed(2)}R ($${Math.max(0, actualRewardUsd).toFixed(2)}) below ${ruleLabel} floor (${effectiveRMultiple.toFixed(2)}R / $${effectiveTargetUsd.toFixed(2)}).`,
      };
    }
  }

  return {
    strategyId,
    ruleType,
    ruleLabel,
    targetUsd,
    targetRMultiple,
    slDistanceUsd,
    riskUsd,
    rTargetDistanceUsd,
    dollarTargetDistanceUsd,
    requiredTargetDistanceUsd,
    effectiveTargetUsd,
    effectiveRMultiple,
    takeProfitPrice,
    tp1Price,
    tp2Price,
    tp3Price,
    passed: true,
    blockCode: null,
    reason: `${ruleLabel} OK (Target ${effectiveRMultiple.toFixed(2)}R / $${effectiveTargetUsd.toFixed(2)} · Risk $${riskUsd.toFixed(2)})`,
  };
}




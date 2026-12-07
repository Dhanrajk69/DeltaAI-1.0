import type { OptionStrategyPosition } from '../types';
import {
  PAIR_SPECS,
  getPairSpec,
  roundPriceToPairTick,
  formatPairPrice,
  computePairCoinQty,
  getTickDecimals,
} from './pairSpecs';

export { PAIR_SPECS, getPairSpec, roundPriceToPairTick, formatPairPrice, computePairCoinQty };

export type ProfitLadderSide = 'LONG' | 'SHORT';

export type ProfitLadderStrategyType =
  | 'PERP_MICRO_15'
  | 'PERP_CAMARILLA_25'
  | 'PERP_STANDARD_50'
  | 'OPTIONS'
  | 'MANUAL';

export type ProfitLadderStepStatus = 'COMPLETED' | 'ACTIVE' | 'LOCKED';

export type ProfitLadderDirectionTone = 'PROFIT' | 'DRAWDOWN' | 'NEUTRAL';

export type HybridRunnerExitReason =
  | 'HYBRID_RUNNER_OPPOSITE_9_21_EMA_CROSS'
  | 'HYBRID_RUNNER_TRAIL_SL_HIT'
  | null;

export interface ProfitLadderPalette {
  solid: string;
  stroke: string;
  track: string;
  text: string;
  profitText: string;
  barGradient: string;
  glow: string;
}

export interface Closed5mEmaAtrSnapshot {
  ema9: number;
  ema21: number;
  atr5m: number;
  closedCandleTime: number;
  closedClose: number;
  isValid: boolean;
}

export interface HybridRunnerEvalInput {
  side: ProfitLadderSide;
  entryPrice: number;
  tp2: number;
  tp3: number;
  currentActiveSl: number;
  markPrice: number;
  tp3Hit: boolean;
  ema9_5m?: number;
  ema21_5m?: number;
  atr5m?: number;
  isNewClosed5mBar?: boolean;
}

export interface HybridRunnerEvalResult {
  runnerActive: boolean;
  slFloor: number;
  emaStop: number | null;
  nextActiveSl: number;
  shouldRatchetSl: boolean;
  oppositeEmaCrossExit: boolean;
  trailSlBreachedExit: boolean;
  shouldExitRunner: boolean;
  exitReason: HybridRunnerExitReason;
  modeLabel: string;
}

export interface ProfitLadderStep {
  stepNumber: 1 | 2 | 3 | 4;
  stepLabel: string;
  shortTitle: string;
  rMultiple: number;            // 1.00, 1.50, 2.25, 3.00 (reference) for Perps/Manual; 0.25..0.85 for Options
  milestonePct: number;         // 25, 50, 70, 85 for Options; 100, 150, 225, 300 (%R) for Perps
  targetPrice: number;          // Authoritative monotonic target price (or target spot for Options)
  targetOptionPremium?: number; // For Options strategies
  targetProfitUsd: number;
  targetProfitInr: number;
  currentProfitUsd: number;
  currentProfitInr: number;
  remainingDistancePrice: number;
  remainingDistancePct: number;
  closePct: number;             // 25/25/25/25 when lots >= 4; 0/0/0/100 when lots < 4
  closeContracts: number;
  trailInstruction: string;     // e.g. "SL → Breakeven+Fees", "SL → TP1", "SL → TP2", "9 EMA Trail + Opposite Cross"
  actionLabel: string;          // Concise human-readable execution action
  lotBadge: string;             // e.g. "Close 25% (2 cts)" or "100% RUNNER (2 cts)"
  status: ProfitLadderStepStatus;
  progressPct: number;          // 0..100 (or drawdown % on Step 01 when isReversing)
  isReversing: boolean;         // True ONLY on Step 01 during drawdown (anticlockwise rose ring)
  displayLabel: string;         // "COMPLETED" | "42%" | "-18%" | "RUN" | "0%"
  palette: ProfitLadderPalette;
  // Hybrid Runner metadata (populated on Step 04 for Perpetuals & Manual)
  isRunnerStep?: boolean;
  runnerTitle?: string;         // "STEP 04 · TREND RUNNER (25% QTY)" | "STEP 04 · TREND RUNNER (100% RUNNER)"
  runnerModeLabel?: string;     // "9 EMA TRAIL · OPPOSITE CROSS EXIT"
  guaranteedFloorPrice?: number;
  activeRunnerTrailSl?: number;
  currentRMultiple?: number;
}

export interface ProfitLadderInput {
  side: ProfitLadderSide;
  entryPrice: number;
  stopLoss: number;             // Initial stop loss (anchors 1R riskDistance)
  activeStopLoss?: number;      // Live ratcheted stop loss (optional; defaults to stopLoss)
  size: number;
  contracts?: number;
  markPrice: number;
  strategyType: ProfitLadderStrategyType;
  symbol?: string;
  isTradeActive?: boolean;
  unrealizedPnlUsd?: number;
  optionPosition?: OptionStrategyPosition | null;
  maxProfitUsd?: number;
  maxRiskUsd?: number;
  hitFlags?: [boolean, boolean, boolean, boolean];
  highestStageReached?: 0 | 1 | 2 | 3 | 4;
  usdInrRate?: number;
  currencyPrefix?: string;
  netBreakevenPrice?: number;
  totalFrictionUsd?: number;
  ema9_5m?: number;
  ema21_5m?: number;
  atr5m?: number;
  earlyBeArmed?: boolean;
  autoHedgeArmed?: boolean;
  autoHedgeTriggerR?: number;
  hedgeStatusOverride?: string;
}

export interface ProfitLadderResult {
  side: ProfitLadderSide;
  strategyType: ProfitLadderStrategyType;
  strategyLabel: string;
  isTradeActive: boolean;
  isDrawdown: boolean;
  isSmallLotTrailMode: boolean; // True when lots < 4 (1–3 cts: SL ratchet + 100% Runner)
  lots: number;
  entryPrice: number;
  markPrice: number;
  stopLoss: number;
  activeStopLoss: number;
  riskDistance: number;
  tp1: number;
  tp2: number;
  tp3: number;
  tp4: number;                  // Reference 3.00R projection (Step 04 is uncapped Runner)
  livePnlUsd: number;
  livePnlInr: number;
  overallProgressPct: number;   // 0..100 positive progress across Entry -> TP3/Runner
  drawdownPct: number;          // 0..100 adverse distance Entry -> StopLoss
  continuumPositionPct: number; // 0 (SL) .. 25 (Entry) .. 100 (Runner)
  activeStepIndex: 1 | 2 | 3 | 4;
  highestStageReached: 0 | 1 | 2 | 3 | 4;
  earlyBeArmed?: boolean;
  protectedSlLabel: string;
  allCompleted: boolean;
  directionBadgeText: string;   // e.g. "SHORT · IN PROFIT (+38%)" or "SHORT · DRAWDOWN (-22%)"
  directionBadgeTone: ProfitLadderDirectionTone;
  overallPalette: ProfitLadderPalette;
  steps: [ProfitLadderStep, ProfitLadderStep, ProfitLadderStep, ProfitLadderStep];
  // Hybrid Runner live state
  isRunnerActive: boolean;
  runnerFloorPrice: number;
  activeRunnerTrailSl: number;
  runnerModeLabel: string;
  // Options-specific summary fields when strategyType === 'OPTIONS'
  maxProfitUsd?: number;
  maxRiskUsd?: number;
  lowerBreakeven?: number;
  upperBreakeven?: number;
  // Auto-Hedge Shield Telemetry
  autoHedgeArmed?: boolean;
  autoHedgeTriggerR?: number;
  currentDrawdownR?: number;
  hedgeFiring?: boolean;
  hedgeTriggerPrice?: number;
  hedgeStatus?: string;
  hedgeSymbol?: string;
}

export const HYBRID_RUNNER_MODE_FULL = 'MODE: RUNNER (9 EMA TRAIL + OPPOSITE CROSS)';
export const HYBRID_RUNNER_MODE_SHORT = '100% Runner · 9 EMA Trail + Opposite Cross Exit';
export const HYBRID_RUNNER_ATR_MULTIPLIER = 0.15;

const PERP_R_MULTIPLES: readonly [number, number, number, number] = [1.5, 2.5, 3.5, 4.5];
const OPTIONS_MILESTONE_PCTS: readonly [number, number, number, number] = [25, 50, 70, 85];
const LARGE_LOT_PCTS: readonly [number, number, number, number] = [25, 25, 25, 25];

const PALETTE_CYAN: ProfitLadderPalette = {
  solid: '#38BDF8',
  stroke: '#38BDF8',
  track: 'rgba(56, 189, 248, 0.14)',
  text: '#7DD3FC',
  profitText: '#38BDF8',
  barGradient: 'linear-gradient(90deg, #0284C7 0%, #38BDF8 100%)',
  glow: 'rgba(56, 189, 248, 0.24)',
};

const PALETTE_TEAL: ProfitLadderPalette = {
  solid: '#14B8A6',
  stroke: '#14B8A6',
  track: 'rgba(20, 184, 166, 0.14)',
  text: '#5EEAD4',
  profitText: '#2DD4BF',
  barGradient: 'linear-gradient(90deg, #38BDF8 0%, #14B8A6 100%)',
  glow: 'rgba(20, 184, 166, 0.24)',
};

const PALETTE_EMERALD: ProfitLadderPalette = {
  solid: '#10B981',
  stroke: '#10B981',
  track: 'rgba(16, 185, 129, 0.14)',
  text: '#6EE7B7',
  profitText: '#34D399',
  barGradient: 'linear-gradient(90deg, #14B8A6 0%, #10B981 100%)',
  glow: 'rgba(16, 185, 129, 0.26)',
};

const PALETTE_DRAWDOWN: ProfitLadderPalette = {
  solid: '#F43F5E',
  stroke: '#F43F5E',
  track: 'rgba(244, 63, 94, 0.16)',
  text: '#FDA4AF',
  profitText: '#FB7185',
  barGradient: 'linear-gradient(90deg, #FB7185 0%, #F43F5E 55%, #BE123C 100%)',
  glow: 'rgba(244, 63, 94, 0.28)',
};

const PALETTE_LOCKED: ProfitLadderPalette = {
  solid: '#475569',
  stroke: '#475569',
  track: 'rgba(148, 163, 184, 0.10)',
  text: '#94A3B8',
  profitText: '#94A3B8',
  barGradient: 'linear-gradient(90deg, #334155 0%, #475569 100%)',
  glow: 'rgba(148, 163, 184, 0.08)',
};

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

export function getPriceDecimals(price: number, symbol?: string): number {
  if (symbol) {
    const spec = getPairSpec(symbol);
    return Math.max(2, spec.decimals, getTickDecimals(spec.tickSize));
  }
  const abs = Math.abs(price || 0);
  if (abs >= 1000) return 2;
  if (abs >= 10) return 2;
  if (abs >= 1) return 3;
  if (abs >= 0.1) return 4;
  return 5;
}

export function roundPrice(price: number, referencePrice?: number, symbol?: string): number {
  if (symbol) {
    return roundPriceToPairTick(price, symbol);
  }
  const decimals = getPriceDecimals(referencePrice ?? price);
  const factor = 10 ** decimals;
  return Math.round(price * factor) / factor;
}

export function formatLadderPriceValue(price: number, symbol?: string): string {
  if (!Number.isFinite(price)) return '0.00';
  if (symbol) {
    return formatPairPrice(price, symbol);
  }
  const decimals = getPriceDecimals(price);
  return price.toLocaleString('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatSignedUsd(amount: number, currencyPrefix = '$'): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  if (safe === 0 || Object.is(safe, -0)) return `${currencyPrefix}0.00`;
  const sign = safe > 0 ? '+' : '-';
  return `${sign}${currencyPrefix}${Math.abs(safe).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatSignedInr(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  if (safe === 0 || Object.is(safe, -0)) return '₹0.00';
  const sign = safe > 0 ? '+' : '-';
  return `${sign}₹${Math.abs(safe).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Computes fee-adjusted breakeven price covering Delta Exchange India taker/maker
 * round-trip fees + 18% GST (~0.12% buffer).
 */
export function computeFeeAdjustedBreakeven(
  entryPrice: number,
  side: ProfitLadderSide,
  feeBufferPct = 0.0012
): number {
  const safeEntry = Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : 0;
  if (safeEntry <= 0) return 0;
  const raw = side === 'SHORT' ? safeEntry * (1 - feeBufferPct) : safeEntry * (1 + feeBufferPct);
  return roundPrice(raw, safeEntry);
}

/**
 * Computes Step 01 (TP1) cushioned Stop-Loss = Entry ± (Fees + 0.10% wick cushion)
 * positioned on the protective side of Entry (below Entry for LONG, above Entry for SHORT)
 * so minor 5m wick pullbacks do not prematurely scratch out the remaining 75% contracts at $0.00.
 * Exact Breakeven+Fees / TP1 lock engages cleanly on Step 02 (TP2).
 */
export function computeStep1CushionedStopLoss(
  entryPrice: number,
  side: ProfitLadderSide,
  symbol?: string,
  feeBufferPct = 0.0012,
  wickCushionPct = 0.0010
): number {
  const safeEntry = Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : 0;
  if (safeEntry <= 0) return 0;
  const totalOffsetPct = Math.max(0, feeBufferPct) + Math.max(0, wickCushionPct);
  const raw =
    side === 'SHORT'
      ? safeEntry * (1 + totalOffsetPct)
      : safeEntry * (1 - totalOffsetPct);
  return symbol ? roundPriceToPairTick(raw, symbol) : roundPrice(raw, safeEntry);
}

/**
 * Strictly monotonic forward-only Stop-Loss Ratchet calculator:
 * - Step 0: Initial SL
 * - Step 1 locked: Breakeven + fee buffer (entry + feeBuffer for LONG, entry - feeBuffer for SHORT)
 * - Step 2 locked: Lock TP1 price
 * - Step 3 / Step 4 locked: Lock TP2 floor or tighter 9-EMA trail
 *   (Math.max(prevLockedSl, candidateSl) for LONG; Math.min(prevLockedSl, candidateSl) for SHORT)
 * NEVER reverts to a looser or previous stop-loss level.
 */
function snapToDeltaTickSize(price: number, referencePrice?: number, symbol?: string): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  if (symbol) {
    return roundPriceToPairTick(price, symbol);
  }
  const ref = Math.abs(referencePrice ?? price);
  if (ref >= 1000) {
    return Number((Math.round(price * 2) / 2).toFixed(1));
  }
  if (ref >= 10) {
    return Number((Math.round(price * 20) / 20).toFixed(2));
  }
  return roundPrice(price, ref);
}

export function computeMonotonicLockedStopLoss(params: {
  side: ProfitLadderSide;
  entryPrice: number;
  initialSl: number;
  tp1: number;
  tp2: number;
  highestStepReached: 0 | 1 | 2 | 3 | 4;
  prevLockedSl?: number;
  ema9_5m?: number;
  atr5m?: number;
  symbol?: string;
}): number {
  const { side, entryPrice, initialSl, tp1, tp2, highestStepReached, prevLockedSl, ema9_5m, atr5m, symbol } = params;
  const isShort = side === 'SHORT';
  const safeRef = entryPrice > 0 ? entryPrice : initialSl > 0 ? initialSl : 1;
  const step1CushionedSl = snapToDeltaTickSize(
    computeStep1CushionedStopLoss(entryPrice, side, symbol),
    safeRef,
    symbol
  );
  const beWithFees = snapToDeltaTickSize(computeFeeAdjustedBreakeven(entryPrice, side), safeRef, symbol);

  let stepTargetSl = initialSl;
  if (highestStepReached >= 3) {
    // Step 3 / Step 4 locked: TP2 floor or tighter 9-EMA trail
    let candidate = tp2;
    if (typeof ema9_5m === 'number' && Number.isFinite(ema9_5m) && ema9_5m > 0) {
      const safeAtr = typeof atr5m === 'number' && Number.isFinite(atr5m) && atr5m > 0 ? atr5m : 0;
      const emaStop = isShort
        ? ema9_5m + HYBRID_RUNNER_ATR_MULTIPLIER * safeAtr
        : ema9_5m - HYBRID_RUNNER_ATR_MULTIPLIER * safeAtr;
      candidate = isShort ? Math.min(tp2, emaStop) : Math.max(tp2, emaStop);
    }
    stepTargetSl = snapToDeltaTickSize(candidate, safeRef, symbol);
  } else if (highestStepReached === 2) {
    // Step 2 locked: Lock exact Breakeven+Fees / TP1 profit floor
    const step2Target = isShort ? Math.min(tp1, beWithFees) : Math.max(tp1, beWithFees);
    stepTargetSl = snapToDeltaTickSize(step2Target, safeRef, symbol);
  } else if (highestStepReached === 1) {
    // Step 1 locked: Entry ± (Fees + 0.10% cushion) so minor 5m wicks don't scratch out remaining 75%
    stepTargetSl = step1CushionedSl;
  } else {
    stepTargetSl = snapToDeltaTickSize(initialSl, safeRef, symbol);
  }

  if (typeof prevLockedSl === 'number' && Number.isFinite(prevLockedSl) && prevLockedSl > 0) {
    const tightened = isShort
      ? Math.min(prevLockedSl, stepTargetSl)
      : Math.max(prevLockedSl, stepTargetSl);
    return snapToDeltaTickSize(tightened, safeRef, symbol);
  }

  return snapToDeltaTickSize(stepTargetSl, safeRef, symbol);
}

/**
 * Computes exact closed-bar 5m EMA(9), EMA(21), and ATR(14) from raw 5m candle arrays.
 * Strictly drops the latest still-forming candle so trailing stops and 9/21 crossovers
 * only evaluate confirmed 5m bar closes.
 */
export function computeClosed5mEmaAtr(rawCandles5m: any[]): Closed5mEmaAtrSnapshot {
  if (!Array.isArray(rawCandles5m) || rawCandles5m.length < 3) {
    return {
      ema9: 0,
      ema21: 0,
      atr5m: 0,
      closedCandleTime: 0,
      closedClose: 0,
      isValid: false,
    };
  }

  const normalized: Array<{ time: number; high: number; low: number; close: number }> = [];
  for (const c of rawCandles5m) {
    if (!c) continue;
    const rawTime = Number(c.time ?? c.timestamp ?? c.t ?? 0);
    const timeSec = rawTime > 1e12 ? Math.floor(rawTime / 1000) : Math.floor(rawTime);
    const high = Number(c.high ?? c.h ?? 0);
    const low = Number(c.low ?? c.l ?? 0);
    const close = Number(c.close ?? c.c ?? 0);
    if (timeSec > 0 && Number.isFinite(high) && Number.isFinite(low) && Number.isFinite(close) && close > 0) {
      normalized.push({ time: timeSec, high, low, close });
    }
  }

  if (normalized.length < 3) {
    return {
      ema9: 0,
      ema21: 0,
      atr5m: 0,
      closedCandleTime: 0,
      closedClose: 0,
      isValid: false,
    };
  }

  // Sort ascending by time and deduplicate timestamps
  normalized.sort((a, b) => a.time - b.time);
  const deduped: typeof normalized = [];
  for (const bar of normalized) {
    if (deduped.length > 0 && deduped[deduped.length - 1].time === bar.time) {
      deduped[deduped.length - 1] = bar;
    } else {
      deduped.push(bar);
    }
  }

  // Exclude the latest forming candle; evaluate strictly on closed 5m bars
  const closedBars = deduped.length >= 2 ? deduped.slice(0, -1) : deduped;
  if (closedBars.length < 2) {
    return {
      ema9: 0,
      ema21: 0,
      atr5m: 0,
      closedCandleTime: 0,
      closedClose: 0,
      isValid: false,
    };
  }

  const calcEma = (values: number[], period: number): number => {
    if (values.length === 0) return 0;
    const seedLen = Math.min(period, values.length);
    let ema = 0;
    for (let i = 0; i < seedLen; i++) ema += values[i];
    ema /= seedLen;
    const k = 2 / (period + 1);
    for (let i = seedLen; i < values.length; i++) {
      ema = values[i] * k + ema * (1 - k);
    }
    return ema;
  };

  const closes = closedBars.map((b) => b.close);
  const ema9 = calcEma(closes, 9);
  const ema21 = calcEma(closes, 21);

  // Wilder / SMA ATR(14) on closed 5m candles
  const trueRanges: number[] = [];
  for (let i = 1; i < closedBars.length; i++) {
    const curr = closedBars[i];
    const prev = closedBars[i - 1];
    const tr = Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prev.close),
      Math.abs(curr.low - prev.close)
    );
    if (Number.isFinite(tr) && tr >= 0) {
      trueRanges.push(tr);
    }
  }
  const atrPeriod = 14;
  let atr5m = 0;
  if (trueRanges.length > 0) {
    const slice = trueRanges.slice(-atrPeriod);
    atr5m = slice.reduce((acc, v) => acc + v, 0) / slice.length;
  }

  const lastClosed = closedBars[closedBars.length - 1];
  return {
    ema9: roundPrice(ema9, lastClosed.close),
    ema21: roundPrice(ema21, lastClosed.close),
    atr5m: roundPrice(atr5m, lastClosed.close),
    closedCandleTime: lastClosed.time,
    closedClose: lastClosed.close,
    isValid: ema9 > 0 && ema21 > 0,
  };
}

export interface Closed5mEmaCrossoverSnapshot {
  prevEma9: number;
  prevEma21: number;
  closedEma9: number;
  closedEma21: number;
  closedClose: number;
  closedVwap: number;
  closedCandleTime: number;
  atr5m: number;
  longCross: boolean;
  shortCross: boolean;
  oppositeLongCrossExit: boolean;
  oppositeShortCrossExit: boolean;
  isValid: boolean;
}

export function computeClosed5mEmaCrossover(rawCandles5m: any[]): Closed5mEmaCrossoverSnapshot {
  if (!Array.isArray(rawCandles5m) || rawCandles5m.length < 5) {
    return {
      prevEma9: 0,
      prevEma21: 0,
      closedEma9: 0,
      closedEma21: 0,
      closedClose: 0,
      closedVwap: 0,
      closedCandleTime: 0,
      atr5m: 0,
      longCross: false,
      shortCross: false,
      oppositeLongCrossExit: false,
      oppositeShortCrossExit: false,
      isValid: false,
    };
  }

  const normalized: Array<{ time: number; high: number; low: number; close: number; volume?: number }> = [];
  for (const c of rawCandles5m) {
    if (!c) continue;
    const rawTime = Number(c.time ?? c.timestamp ?? c.t ?? 0);
    const timeSec = rawTime > 1e12 ? Math.floor(rawTime / 1000) : Math.floor(rawTime);
    const high = Number(c.high ?? c.h ?? 0);
    const low = Number(c.low ?? c.l ?? 0);
    const close = Number(c.close ?? c.c ?? 0);
    const volume = Number(c.volume ?? c.v ?? 1);
    if (timeSec > 0 && Number.isFinite(high) && Number.isFinite(low) && Number.isFinite(close) && close > 0) {
      normalized.push({ time: timeSec, high, low, close, volume });
    }
  }

  if (normalized.length < 5) {
    return {
      prevEma9: 0,
      prevEma21: 0,
      closedEma9: 0,
      closedEma21: 0,
      closedClose: 0,
      closedVwap: 0,
      closedCandleTime: 0,
      atr5m: 0,
      longCross: false,
      shortCross: false,
      oppositeLongCrossExit: false,
      oppositeShortCrossExit: false,
      isValid: false,
    };
  }

  normalized.sort((a, b) => a.time - b.time);
  const deduped: typeof normalized = [];
  for (const bar of normalized) {
    if (deduped.length > 0 && deduped[deduped.length - 1].time === bar.time) {
      deduped[deduped.length - 1] = bar;
    } else {
      deduped.push(bar);
    }
  }

  const closedBars = deduped.length >= 2 ? deduped.slice(0, -1) : deduped;
  if (closedBars.length < 3) {
    return {
      prevEma9: 0,
      prevEma21: 0,
      closedEma9: 0,
      closedEma21: 0,
      closedClose: 0,
      closedVwap: 0,
      closedCandleTime: 0,
      atr5m: 0,
      longCross: false,
      shortCross: false,
      oppositeLongCrossExit: false,
      oppositeShortCrossExit: false,
      isValid: false,
    };
  }

  const calcEmaSeries = (values: number[], period: number): number[] => {
    if (values.length === 0) return [];
    const series: number[] = new Array(values.length).fill(0);
    const seedLen = Math.min(period, values.length);
    let ema = 0;
    for (let i = 0; i < seedLen; i++) ema += values[i];
    ema /= seedLen;
    series[seedLen - 1] = ema;
    const k = 2 / (period + 1);
    for (let i = seedLen; i < values.length; i++) {
      ema = values[i] * k + ema * (1 - k);
      series[i] = ema;
    }
    for (let i = 0; i < seedLen - 1; i++) series[i] = series[seedLen - 1];
    return series;
  };

  const closes = closedBars.map((b) => b.close);
  const ema9Series = calcEmaSeries(closes, 9);
  const ema21Series = calcEmaSeries(closes, 21);

  const n = closedBars.length;
  const closedBar = closedBars[n - 1];
  const closedEma9 = ema9Series[n - 1];
  const closedEma21 = ema21Series[n - 1];
  const prevEma9 = ema9Series[n - 2];
  const prevEma21 = ema21Series[n - 2];

  let cumTpVol = 0;
  let cumVol = 0;
  for (const b of closedBars.slice(-288)) {
    const tp = (b.high + b.low + b.close) / 3;
    const vol = b.volume || 1;
    cumTpVol += tp * vol;
    cumVol += vol;
  }
  const closedVwap = cumVol > 0 ? cumTpVol / cumVol : closedBar.close;

  const trueRanges: number[] = [];
  for (let i = 1; i < closedBars.length; i++) {
    const curr = closedBars[i];
    const prev = closedBars[i - 1];
    const tr = Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prev.close),
      Math.abs(curr.low - prev.close)
    );
    if (Number.isFinite(tr) && tr >= 0) trueRanges.push(tr);
  }
  let atr5m = 0;
  if (trueRanges.length > 0) {
    const slice = trueRanges.slice(-14);
    atr5m = slice.reduce((acc, v) => acc + v, 0) / slice.length;
  }

  const longCross =
    prevEma9 <= prevEma21 &&
    closedEma9 > closedEma21 &&
    closedBar.close > closedEma9 &&
    closedBar.close > closedVwap;

  const shortCross =
    prevEma9 >= prevEma21 &&
    closedEma9 < closedEma21 &&
    closedBar.close < closedEma9 &&
    closedBar.close < closedVwap;

  const oppositeLongCrossExit = prevEma9 >= prevEma21 && closedEma9 < closedEma21;
  const oppositeShortCrossExit = prevEma9 <= prevEma21 && closedEma9 > closedEma21;

  return {
    prevEma9: roundPrice(prevEma9, closedBar.close),
    prevEma21: roundPrice(prevEma21, closedBar.close),
    closedEma9: roundPrice(closedEma9, closedBar.close),
    closedEma21: roundPrice(closedEma21, closedBar.close),
    closedClose: closedBar.close,
    closedVwap: roundPrice(closedVwap, closedBar.close),
    closedCandleTime: closedBar.time,
    atr5m: roundPrice(atr5m, closedBar.close),
    longCross,
    shortCross,
    oppositeLongCrossExit,
    oppositeShortCrossExit,
    isValid: closedEma9 > 0 && closedEma21 > 0,
  };
}

/**
 * Resolves Delta Exchange India contract unit value per 1 perpetual contract.
 */
export function computePerpContractValue(symbol?: string): number {
  return getPairSpec(symbol).contractSize;
}

/**
 * Dynamic ATR Stop-Loss + Auto Lot Scaling:
 * - Initial SL distance = Math.max(1.5 * atr5m, markPrice * 0.0045) (tick-rounded per pair)
 *   so normal 5m candle noise does not stop out valid trades.
 * - Auto Lot Scaling = Math.max(1, Math.floor(riskBudgetUsd / (slDistance * contractValue)))
 *   so wider SLs never increase total USD risk exposure beyond 1.0% equity risk budget.
 */
export function computeDynamicAtrSlAndContracts(params: {
  entryPrice: number;
  side: ProfitLadderSide;
  atr5m?: number;
  symbol?: string;
  riskBudgetUsd?: number;
  maxContracts?: number;
}): {
  slDistance: number;
  stopLoss: number;
  contracts: number;
  coinSize: number;
  contractValue: number;
} {
  const { entryPrice, side, atr5m = 0, symbol = 'BTCUSD', riskBudgetUsd = 15, maxContracts } = params;
  const spec = getPairSpec(symbol);
  const refEntry = Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : 80000;
  const safeAtr5m = Number.isFinite(atr5m) && atr5m > 0 ? atr5m : refEntry * 0.003;
  const rawMinDist = Math.max(1.5 * safeAtr5m, refEntry * 0.0045, spec.tickSize);
  const slDistance = roundPriceToPairTick(rawMinDist, spec.pair);
  const stopLoss = roundPriceToPairTick(
    Math.max(spec.tickSize, side === 'LONG' ? refEntry - slDistance : refEntry + slDistance),
    spec.pair
  );
  const contractValue = spec.contractSize;
  const perContractRiskUsd = Math.max(1e-6, slDistance * contractValue);
  let contracts = Math.max(1, Math.floor(Math.max(1, riskBudgetUsd) / perContractRiskUsd));
  if (typeof maxContracts === 'number' && Number.isFinite(maxContracts) && maxContracts >= 1) {
    contracts = Math.min(contracts, Math.floor(maxContracts));
  }
  const coinSize = +(contracts * contractValue).toFixed(6);
  return { slDistance, stopLoss, contracts, coinSize, contractValue };
}

/**
 * Counts consecutive closed same-direction 5m candles (anti-exhaustion streak check >= 8).
 */
export function evaluateConsecutiveSameDirection5mBars(rawCandles5m: any[]): {
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  consecutiveCount: number;
  isExhausted: boolean;
} {
  if (!Array.isArray(rawCandles5m) || rawCandles5m.length < 3) {
    return { direction: 'NEUTRAL', consecutiveCount: 0, isExhausted: false };
  }
  const normalized = rawCandles5m
    .map((c) => ({
      time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
      open: Number(c?.open ?? c?.o ?? 0),
      close: Number(c?.close ?? c?.c ?? 0),
    }))
    .filter((c) => c.time > 0 && c.open > 0 && c.close > 0)
    .sort((a, b) => a.time - b.time);

  const closedBars = normalized.length >= 2 ? normalized.slice(0, -1) : normalized;
  if (closedBars.length === 0) {
    return { direction: 'NEUTRAL', consecutiveCount: 0, isExhausted: false };
  }

  const last = closedBars[closedBars.length - 1];
  if (last.close === last.open) {
    return { direction: 'NEUTRAL', consecutiveCount: 0, isExhausted: false };
  }
  const dir: 'LONG' | 'SHORT' = last.close > last.open ? 'LONG' : 'SHORT';
  let count = 0;
  for (let i = closedBars.length - 1; i >= 0; i--) {
    const b = closedBars[i];
    if (dir === 'LONG' && b.close > b.open) count++;
    else if (dir === 'SHORT' && b.close < b.open) count++;
    else break;
  }
  return {
    direction: dir,
    consecutiveCount: count,
    isExhausted: count >= 8,
  };
}

/**
 * Computes closed 15m EMA(9) and EMA(21) alignment so 5m entries never fight 15m trend.
 */
export function computeClosed15mEmaAlignment(rawCandles15m: any[]): {
  isValid: boolean;
  ema9: number;
  ema21: number;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
} {
  if (!Array.isArray(rawCandles15m) || rawCandles15m.length < 22) {
    return { isValid: false, ema9: 0, ema21: 0, direction: 'NEUTRAL' };
  }
  const normalized = rawCandles15m
    .map((c) => ({
      time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
      close: Number(c?.close ?? c?.c ?? 0),
    }))
    .filter((c) => c.time > 0 && c.close > 0)
    .sort((a, b) => a.time - b.time);
  const closed = normalized.length >= 2 ? normalized.slice(0, -1) : normalized;
  if (closed.length < 21) {
    return { isValid: false, ema9: 0, ema21: 0, direction: 'NEUTRAL' };
  }
  const calcEma = (vals: number[], period: number): number => {
    const seedLen = Math.min(period, vals.length);
    let ema = 0;
    for (let i = 0; i < seedLen; i++) ema += vals[i];
    ema /= seedLen;
    const k = 2 / (period + 1);
    for (let i = seedLen; i < vals.length; i++) {
      ema = vals[i] * k + ema * (1 - k);
    }
    return ema;
  };
  const closes = closed.map((b) => b.close);
  const ema9 = calcEma(closes, 9);
  const ema21 = calcEma(closes, 21);
  return {
    isValid: ema9 > 0 && ema21 > 0,
    ema9: roundPrice(ema9, closes[closes.length - 1]),
    ema21: roundPrice(ema21, closes[closes.length - 1]),
    direction: ema9 > ema21 ? 'LONG' : ema9 < ema21 ? 'SHORT' : 'NEUTRAL',
  };
}

/**
 * Computes closed 1H EMA(20) slope alignment for HTF trend confluence.
 * - LONG requires positive 1H EMA-20 slope (ema20Curr > ema20Prev) and price not deeply below EMA-20.
 * - SHORT requires negative 1H EMA-20 slope (ema20Curr < ema20Prev) and price not deeply above EMA-20.
 */
export function computeClosed1hEma20Slope(rawCandles1h: any[]): {
  isValid: boolean;
  ema20Curr: number;
  ema20Prev: number;
  slopePct: number;
  close1h: number;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
} {
  if (!Array.isArray(rawCandles1h) || rawCandles1h.length < 22) {
    return { isValid: false, ema20Curr: 0, ema20Prev: 0, slopePct: 0, close1h: 0, direction: 'NEUTRAL' };
  }
  const normalized = rawCandles1h
    .map((c) => ({
      time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
      close: Number(c?.close ?? c?.c ?? 0),
    }))
    .filter((c) => c.time > 0 && Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.time - b.time);

  const closed = normalized.length >= 2 ? normalized.slice(0, -1) : normalized;
  if (closed.length < 21) {
    return { isValid: false, ema20Curr: 0, ema20Prev: 0, slopePct: 0, close1h: 0, direction: 'NEUTRAL' };
  }

  const closes = closed.map((b) => b.close);
  const period = 20;
  let ema = 0;
  for (let i = 0; i < period; i++) ema += closes[i];
  ema /= period;
  const k = 2 / (period + 1);
  let prevEma = ema;
  for (let i = period; i < closes.length; i++) {
    prevEma = ema;
    ema = closes[i] * k + ema * (1 - k);
  }

  const close1h = closes[closes.length - 1];
  const slopePct = prevEma > 0 ? +(((ema - prevEma) / prevEma) * 100).toFixed(4) : 0;
  let direction: 'LONG' | 'SHORT' | 'NEUTRAL' = 'NEUTRAL';
  if (ema > prevEma && close1h >= ema * 0.9985) {
    direction = 'LONG';
  } else if (ema < prevEma && close1h <= ema * 1.0015) {
    direction = 'SHORT';
  }

  return {
    isValid: ema > 0 && prevEma > 0,
    ema20Curr: roundPrice(ema, close1h),
    ema20Prev: roundPrice(prevEma, close1h),
    slopePct,
    close1h,
    direction,
  };
}

/**
 * Computes closed 5m Volume vs 20-bar Volume SMA ratio.
 * Trend-following entries require latest closed 5m volume >= 1.2x SMA(20).
 */
export function computeClosed5mVolumeRatio(rawCandles5m: any[]): {
  isValid: boolean;
  latestVolume: number;
  sma20Volume: number;
  ratio: number;
  passed: boolean;
} {
  if (!Array.isArray(rawCandles5m) || rawCandles5m.length < 22) {
    return { isValid: false, latestVolume: 0, sma20Volume: 0, ratio: 0, passed: true };
  }
  const normalized = rawCandles5m
    .map((c) => ({
      time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
      volume: Number(c?.volume ?? c?.v ?? 0),
    }))
    .filter((c) => c.time > 0 && Number.isFinite(c.volume) && c.volume >= 0)
    .sort((a, b) => a.time - b.time);

  const closed = normalized.length >= 2 ? normalized.slice(0, -1) : normalized;
  if (closed.length < 21) {
    return { isValid: false, latestVolume: 0, sma20Volume: 0, ratio: 0, passed: true };
  }

  const latestVolume = closed[closed.length - 1].volume;
  const baseline20 = closed.slice(-21, -1);
  const sma20Volume = baseline20.reduce((sum, b) => sum + b.volume, 0) / baseline20.length;
  if (sma20Volume <= 0) {
    return { isValid: false, latestVolume, sma20Volume: 0, ratio: 1, passed: true };
  }
  const ratio = +(latestVolume / sma20Volume).toFixed(2);
  return {
    isValid: true,
    latestVolume: +latestVolume.toFixed(2),
    sma20Volume: +sma20Volume.toFixed(2),
    ratio,
    passed: ratio >= 1.2,
  };
}

/**
 * Computes Wilder ADX(14) on closed candles and classifies the market regime:
 * - ADX(14) >= 22 -> TREND_FOLLOWING (allow breakout/momentum trend entries)
 * - ADX(14) < 20  -> CAMARILLA_MEAN_REVERSION (Auto-Regime switches to Camarilla H3/L3 snapback)
 * - 20 <= ADX < 22 -> TRANSITION
 */
export function computeClosedAdx14(rawCandles: any[]): {
  isValid: boolean;
  adx14: number;
  plusDi: number;
  minusDi: number;
  regime: 'TREND_FOLLOWING' | 'CAMARILLA_MEAN_REVERSION' | 'TRANSITION';
} {
  if (!Array.isArray(rawCandles) || rawCandles.length < 20) {
    return { isValid: false, adx14: 0, plusDi: 0, minusDi: 0, regime: 'TRANSITION' };
  }
  const normalized = rawCandles
    .map((c) => ({
      time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
      high: Number(c?.high ?? c?.h ?? 0),
      low: Number(c?.low ?? c?.l ?? 0),
      close: Number(c?.close ?? c?.c ?? 0),
    }))
    .filter((c) => c.time > 0 && c.high > 0 && c.low > 0 && c.close > 0)
    .sort((a, b) => a.time - b.time);

  const closed = normalized.length >= 2 ? normalized.slice(0, -1) : normalized;
  if (closed.length < 18) {
    return { isValid: false, adx14: 0, plusDi: 0, minusDi: 0, regime: 'TRANSITION' };
  }

  const period = 14;
  const trList: number[] = [];
  const plusDmList: number[] = [];
  const minusDmList: number[] = [];

  for (let i = 1; i < closed.length; i++) {
    const curr = closed[i];
    const prev = closed[i - 1];
    const tr = Math.max(
      curr.high - curr.low,
      Math.abs(curr.high - prev.close),
      Math.abs(curr.low - prev.close)
    );
    const upMove = curr.high - prev.high;
    const downMove = prev.low - curr.low;
    trList.push(tr);
    plusDmList.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDmList.push(downMove > upMove && downMove > 0 ? downMove : 0);
  }

  if (trList.length < period) {
    return { isValid: false, adx14: 0, plusDi: 0, minusDi: 0, regime: 'TRANSITION' };
  }

  let smoothTr = 0;
  let smoothPlusDm = 0;
  let smoothMinusDm = 0;
  for (let i = 0; i < period; i++) {
    smoothTr += trList[i];
    smoothPlusDm += plusDmList[i];
    smoothMinusDm += minusDmList[i];
  }

  const dxList: number[] = [];
  let lastPlusDi = 0;
  let lastMinusDi = 0;

  for (let i = period; i < trList.length; i++) {
    smoothTr = smoothTr - smoothTr / period + trList[i];
    smoothPlusDm = smoothPlusDm - smoothPlusDm / period + plusDmList[i];
    smoothMinusDm = smoothMinusDm - smoothMinusDm / period + minusDmList[i];
    const plusDi = smoothTr > 0 ? (smoothPlusDm / smoothTr) * 100 : 0;
    const minusDi = smoothTr > 0 ? (smoothMinusDm / smoothTr) * 100 : 0;
    const diSum = plusDi + minusDi;
    const dx = diSum > 0 ? (Math.abs(plusDi - minusDi) / diSum) * 100 : 0;
    dxList.push(dx);
    lastPlusDi = plusDi;
    lastMinusDi = minusDi;
  }

  let adx14 = 0;
  if (dxList.length >= period) {
    let adx = dxList.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < dxList.length; i++) {
      adx = (adx * (period - 1) + dxList[i]) / period;
    }
    adx14 = +adx.toFixed(1);
  } else if (dxList.length > 0) {
    adx14 = +(dxList.reduce((a, b) => a + b, 0) / dxList.length).toFixed(1);
  }

  const regime =
    adx14 >= 22
      ? 'TREND_FOLLOWING'
      : adx14 < 20
      ? 'CAMARILLA_MEAN_REVERSION'
      : 'TRANSITION';

  return {
    isValid: adx14 > 0,
    adx14,
    plusDi: +lastPlusDi.toFixed(1),
    minusDi: +lastMinusDi.toFixed(1),
    regime,
  };
}

/**
 * Deterministic Hybrid Runner Evaluator for Step 04 (after TP3 / 2.25R is reached).
 *
 * Guarantees:
 * 1. Hard minimum Stop-Loss floor locked at TP2 (1.50R) the moment TP3 is reached.
 * 2. Fast 9 EMA trailing on closed 5m bars:
 *    - LONG:  emaStop = ema9_5m - 0.15 * atr5m; activeSL = max(activeSL, slFloor, emaStop) (upward only)
 *    - SHORT: emaStop = ema9_5m + 0.15 * atr5m; activeSL = min(activeSL, slFloor, emaStop) (downward only)
 * 3. Immediate runner exit upon whichever occurs FIRST:
 *    - Opposite 5m 9/21 EMA Cross on closed 5m bar (EMA9 < EMA21 for LONG, EMA9 > EMA21 for SHORT), OR
 *    - Live price breaches the ratcheted Trailing Stop-Loss (guaranteed >= TP2 for LONG / <= TP2 for SHORT).
 */
export function evaluateHybridRunnerStep4(input: HybridRunnerEvalInput): HybridRunnerEvalResult {
  const {
    side,
    entryPrice,
    tp2,
    currentActiveSl,
    markPrice,
    tp3Hit,
    ema9_5m,
    ema21_5m,
    atr5m,
    isNewClosed5mBar = true,
  } = input;

  const isLong = side === 'LONG';
  const safeRef = entryPrice > 0 ? entryPrice : markPrice > 0 ? markPrice : 1;
  const slFloor = roundPrice(tp2, safeRef);
  const runnerActive = Boolean(tp3Hit);

  const hasValidEma9 = typeof ema9_5m === 'number' && Number.isFinite(ema9_5m) && ema9_5m > 0;
  const hasValidEma21 = typeof ema21_5m === 'number' && Number.isFinite(ema21_5m) && ema21_5m > 0;
  const safeAtr5m = typeof atr5m === 'number' && Number.isFinite(atr5m) && atr5m > 0 ? atr5m : 0;

  const emaStop = hasValidEma9
    ? roundPrice(
        isLong
          ? ema9_5m! - HYBRID_RUNNER_ATR_MULTIPLIER * safeAtr5m
          : ema9_5m! + HYBRID_RUNNER_ATR_MULTIPLIER * safeAtr5m,
        safeRef
      )
    : null;

  const prevSl = Number.isFinite(currentActiveSl) && currentActiveSl > 0 ? currentActiveSl : 0;
  let nextActiveSl = prevSl > 0 ? roundPrice(prevSl, safeRef) : slFloor;
  let shouldRatchetSl = false;

  if (runnerActive) {
    if (isLong) {
      // Strictly monotonic upward ratchet; never drops below TP2 floor or prior SL
      const floorProtected = prevSl > 0 ? Math.max(prevSl, slFloor) : slFloor;
      const candidate =
        emaStop !== null && isNewClosed5mBar
          ? Math.max(floorProtected, emaStop)
          : floorProtected;
      nextActiveSl = roundPrice(candidate, safeRef);
      shouldRatchetSl = prevSl <= 0 || nextActiveSl > prevSl + 1e-6;
    } else {
      // Strictly monotonic downward ratchet; never rises above TP2 floor or prior SL
      const floorProtected = prevSl > 0 ? Math.min(prevSl, slFloor) : slFloor;
      const candidate =
        emaStop !== null && isNewClosed5mBar
          ? Math.min(floorProtected, emaStop)
          : floorProtected;
      nextActiveSl = roundPrice(candidate, safeRef);
      shouldRatchetSl = prevSl <= 0 || nextActiveSl < prevSl - 1e-6;
    }
  }

  const oppositeEmaCrossExit =
    runnerActive &&
    isNewClosed5mBar &&
    hasValidEma9 &&
    hasValidEma21 &&
    (isLong ? ema9_5m! < ema21_5m! : ema9_5m! > ema21_5m!);

  const trailSlBreachedExit =
    runnerActive &&
    Number.isFinite(markPrice) &&
    markPrice > 0 &&
    nextActiveSl > 0 &&
    (isLong ? markPrice <= nextActiveSl : markPrice >= nextActiveSl);

  const shouldExitRunner = oppositeEmaCrossExit || trailSlBreachedExit;
  const exitReason: HybridRunnerExitReason = oppositeEmaCrossExit
    ? 'HYBRID_RUNNER_OPPOSITE_9_21_EMA_CROSS'
    : trailSlBreachedExit
    ? 'HYBRID_RUNNER_TRAIL_SL_HIT'
    : null;

  return {
    runnerActive,
    slFloor,
    emaStop,
    nextActiveSl,
    shouldRatchetSl,
    oppositeEmaCrossExit,
    trailSlBreachedExit,
    shouldExitRunner,
    exitReason,
    modeLabel: HYBRID_RUNNER_MODE_FULL,
  };
}

/**
 * Resolves the authoritative integer contract / lot count for dynamic 4-stage sizing.
 * - Uses explicit `contracts` when provided (> 0).
 * - For Options, uses option leg contract size when present.
 * - For Perpetuals, maps Delta Exchange India contract step sizes cleanly:
 *   BTC = 0.001, ETH = 0.01, XRP = 10, DOGE = 100, SOL/AVAX/others = 1.
 */
export function resolveContractLots(
  size: number,
  contracts?: number,
  symbol?: string,
  strategyType?: ProfitLadderStrategyType,
  optionPosition?: OptionStrategyPosition | null
): number {
  if (typeof contracts === 'number' && Number.isFinite(contracts) && contracts > 0) {
    return Math.max(1, Math.round(contracts));
  }

  if (strategyType === 'OPTIONS' && optionPosition) {
    const legContracts = optionPosition.legs?.reduce(
      (maxC, leg) => Math.max(maxC, Math.abs(Number(leg.contracts || 0))),
      0
    );
    if (legContracts && legContracts > 0) {
      return Math.max(1, Math.round(legContracts));
    }
    if (optionPosition.lotSize > 0) {
      return Math.max(1, Math.round(optionPosition.lotSize));
    }
  }

  const absSize = Math.abs(Number(size || 0));
  if (!Number.isFinite(absSize) || absSize <= 0) return 1;

  if (absSize < 1) {
    const step = getPairSpec(symbol).contractSize;
    return Math.max(1, Math.round(absSize / step));
  }

  return Math.max(1, Math.round(absSize));
}

export interface StageSizingPlan {
  closePct: number;
  closeContracts: number;
  trailInstruction: string;
  actionLabel: string;
  lotBadge: string;
}

/**
 * Computes exact per-stage contract exit quantities and SL trail rules for the
 * Hybrid Runner Strategy:
 * - lots >= 4: 25% / 25% / 25% / 25% across Steps 01–04 with exact integer counts summing to `lots`.
 *   Early BE (+0.65R): Ratchet SL → Breakeven+Fees ahead of TP1
 *   Step 01 (1.00R): Close 25%, SL → Breakeven+Fees
 *   Step 02 (1.50R): Close 25%, SL → TP1
 *   Step 03 (2.25R): Close 25%, SL Floor → TP2 & Activate Runner
 *   Step 04 (Runner): Hold 25% uncapped Trend Runner (9 EMA Trail + Opposite Cross Exit)
 * - lots < 4 (1–3 cts): Keep 100% open through Steps 01–03 while automatically ratcheting SL
 *   (SL → Breakeven+Fees, SL → TP1, SL → TP2), then transition into 100% uncapped Trend Runner in Step 04.
 */
export function buildStageSizingPlans(
  lots: number
): [StageSizingPlan, StageSizingPlan, StageSizingPlan, StageSizingPlan] {
  const safeLots = Math.max(1, Math.round(lots));
  const unit = (n: number) => (n === 1 ? 'ct' : 'cts');

  if (safeLots < 4) {
    const holdText = `Hold ${safeLots} ${unit(safeLots)}`;
    return [
      {
        closePct: 0,
        closeContracts: 0,
        trailInstruction: 'SL → Entry ± (Fees+0.10%)',
        actionLabel: 'Auto-Ratchet SL → Cushioned BE (Fees+0.10%)',
        lotBadge: `SL Ratchet · ${holdText}`,
      },
      {
        closePct: 0,
        closeContracts: 0,
        trailInstruction: 'SL → TP1 / Exact BE+',
        actionLabel: 'Auto-Ratchet SL → Exact BE+ / TP1 Lock',
        lotBadge: `SL Ratchet · ${holdText}`,
      },
      {
        closePct: 0,
        closeContracts: 0,
        trailInstruction: 'SL → TP2 Floor',
        actionLabel: 'Lock Floor TP2 · Activate Runner',
        lotBadge: `Floor TP2 · ${holdText}`,
      },
      {
        closePct: 100,
        closeContracts: safeLots,
        trailInstruction: '9 EMA Trail + Opposite Cross',
        actionLabel: `100% Runner (${safeLots} ${unit(safeLots)}) · 9 EMA Trail`,
        lotBadge: `100% RUNNER (${safeLots} ${unit(safeLots)})`,
      },
    ];
  }

  // lots >= 4: 25% / 25% / 25% / 25% exact integer allocation summing strictly to safeLots
  const base = Math.floor(safeLots / 4);
  const rem = safeLots % 4;
  const q1 = base + (rem >= 2 ? 1 : 0);
  const q2 = base + (rem >= 3 ? 1 : 0);
  const q3 = base;
  const q4 = safeLots - q1 - q2 - q3; // Runner keeps any remaining odd lot (>= base >= 1)

  const quantities: [number, number, number, number] = [q1, q2, q3, q4];
  const trails: [string, string, string, string] = [
    'SL → Entry ± (Fees+0.10%)',
    'SL → TP1 / Exact BE+',
    'SL → TP2 Floor',
    '9 EMA Trail + Opposite Cross',
  ];

  const plans: StageSizingPlan[] = [0, 1, 2, 3].map((idx) => {
    const pct = LARGE_LOT_PCTS[idx];
    const qty = quantities[idx];
    const trail = trails[idx];
    const qtyLabel = `${qty} ${unit(qty)}`;

    if (idx === 3) {
      return {
        closePct: pct,
        closeContracts: qty,
        trailInstruction: trail,
        actionLabel: `Hold 25% Runner (${qtyLabel}) · 9 EMA Trail`,
        lotBadge: `25% QTY (${qtyLabel})`,
      };
    }

    return {
      closePct: pct,
      closeContracts: qty,
      trailInstruction: trail,
      actionLabel: `Close 25% (${qtyLabel}) · ${trail}`,
      lotBadge: `Close 25% (${qtyLabel})`,
    };
  });

  return plans as [StageSizingPlan, StageSizingPlan, StageSizingPlan, StageSizingPlan];
}

function getProfitPaletteForProgress(
  _progressPct: number,
  isCompleted: boolean,
  livePnlUsd = 0
): ProfitLadderPalette {
  if (isCompleted || livePnlUsd > 0) return PALETTE_EMERALD;
  if (livePnlUsd < 0) return PALETTE_DRAWDOWN;
  return PALETTE_LOCKED;
}

function getStrategyDisplayLabel(
  strategyType: ProfitLadderStrategyType,
  optionPosition?: OptionStrategyPosition | null
): string {
  switch (strategyType) {
    case 'PERP_MICRO_15':
      return '$15 Target · 5m EMA 9/21 Cross';
    case 'PERP_CAMARILLA_25':
      return '$25 Target · Camarilla Snapback';
    case 'PERP_STANDARD_50':
      return '$50 Target · 15m MTF Pullback';
    case 'OPTIONS':
      return optionPosition?.strategyName || 'Options Lab';
    case 'MANUAL':
      return 'Manual Order';
  }
}

export function resolveStrategyTargetUsd(
  strategyType?: ProfitLadderStrategyType | string,
  explicitTargetUsd?: number
): 15 | 25 | 50 {
  if (explicitTargetUsd === 15 || explicitTargetUsd === 25 || explicitTargetUsd === 50) {
    return explicitTargetUsd;
  }
  const mode = String(strategyType || '').toUpperCase();
  if (
    mode.includes('25') ||
    mode === 'PERP_CAMARILLA_25' ||
    mode === 'CAMARILLA_SNAPBACK_25' ||
    mode === 'TIER_25' ||
    mode === 'MICRO_25'
  ) {
    return 25;
  }
  if (
    mode.includes('50') ||
    mode === 'PERP_STANDARD_50' ||
    mode === 'UNIFIED_MTF_PULLBACK' ||
    mode === 'TIER_50' ||
    mode === 'MICRO_50' ||
    mode === 'STANDARD_50'
  ) {
    return 50;
  }
  return 15;
}

/**
 * R-Multiple & ATR Ladder Target Formula (1.5R / 2.5R / 3.5R):
 * - Replaces unrealistic fixed-$50 division by small contract counts.
 * - slDistance = Math.max(1.5 * atr5m, entryPrice * 0.0045) (tick-rounded per pair)
 * - STEP 01 (TP1 · 1.5R): Entry ± 1.5 * slDistance -> Lock SL to Entry ± (Fees + 0.10%)
 * - STEP 02 (TP2 · 2.5R): Entry ± 2.5 * slDistance -> Lock SL to TP1 / Exact BE+
 * - STEP 03 (TP3 · 3.5R): Entry ± 3.5 * slDistance -> Lock SL to TP2 Floor
 * - STEP 04 (Runner · 25% Qty Trail): Uncapped 9-EMA trail above TP3
 */
export function computeStrategyTargetLadderLevels(params: {
  side: ProfitLadderSide;
  entryPrice: number;
  contracts: number;
  strategyType?: ProfitLadderStrategyType | string;
  strategyTargetUsd?: number;
  usdInrRate?: number;
  symbol?: string;
  stopLoss?: number;
  slDistance?: number;
  atr5m?: number;
}) {
  const isShort = params.side === 'SHORT';
  const spec = getPairSpec(params.symbol);
  const rawEntry = Number.isFinite(params.entryPrice) && params.entryPrice > 0 ? params.entryPrice : 1;
  const safeEntry = roundPriceToPairTick(rawEntry, spec.pair);
  const safeContracts = Math.max(1, Math.round(Number(params.contracts) || 1));
  const strategyTargetUsd = resolveStrategyTargetUsd(
    params.strategyType,
    params.strategyTargetUsd
  );
  const coinQty = computePairCoinQty(safeContracts, spec.pair);

  // Authoritative ATR + 0.45% anti-noise SL distance (never dividing fixed $50 by tiny contract counts)
  const rawSl = Number.isFinite(params.stopLoss) && (params.stopLoss || 0) > 0 ? Number(params.stopLoss) : 0;
  const slScaleValid = rawSl > 0 && rawSl / safeEntry >= 0.4 && rawSl / safeEntry <= 2.5;
  const explicitSlDist =
    Number.isFinite(params.slDistance) && (params.slDistance || 0) > 0
      ? Number(params.slDistance)
      : slScaleValid
      ? Math.abs(safeEntry - rawSl)
      : 0;
  const safeAtr5m = Number.isFinite(params.atr5m) && (params.atr5m || 0) > 0 ? Number(params.atr5m) : 0;
  const atrFloorDist = Math.max(1.5 * safeAtr5m, safeEntry * 0.0045, spec.tickSize);
  const effectiveSlDist = roundPriceToPairTick(
    Math.max(explicitSlDist, atrFloorDist),
    spec.pair
  );

  const tp1Move = 1.5 * effectiveSlDist;
  const tp2Move = 2.5 * effectiveSlDist;
  const tp3Move = 3.5 * effectiveSlDist;
  const tp4Move = 4.5 * effectiveSlDist;

  const tp1 = roundPriceToPairTick(
    Math.max(spec.tickSize, isShort ? safeEntry - tp1Move : safeEntry + tp1Move),
    spec.pair
  );
  const tp2 = roundPriceToPairTick(
    Math.max(spec.tickSize, isShort ? safeEntry - tp2Move : safeEntry + tp2Move),
    spec.pair
  );
  const tp3 = roundPriceToPairTick(
    Math.max(spec.tickSize, isShort ? safeEntry - tp3Move : safeEntry + tp3Move),
    spec.pair
  );
  const tp4 = roundPriceToPairTick(
    Math.max(spec.tickSize, isShort ? safeEntry - tp4Move : safeEntry + tp4Move),
    spec.pair
  );

  const safeFx =
    Number.isFinite(params.usdInrRate) && (params.usdInrRate || 0) > 0
      ? Number(params.usdInrRate)
      : 85.0;
  const tp1Usd = +(Math.abs(tp1 - safeEntry) * coinQty).toFixed(2);
  const tp2Usd = +(Math.abs(tp2 - safeEntry) * coinQty).toFixed(2);
  const tp3Usd = +(Math.abs(tp3 - safeEntry) * coinQty).toFixed(2);
  const tp4Usd = +(Math.abs(tp4 - safeEntry) * coinQty).toFixed(2);

  return {
    strategyTargetUsd,
    contracts: safeContracts,
    contractSize: spec.contractSize,
    tickSize: spec.tickSize,
    coinQty,
    btcQty: coinQty,
    slDistance: effectiveSlDist,
    fullTargetMove: roundPriceToPairTick(tp3Move, spec.pair),
    tp1Move: roundPriceToPairTick(tp1Move, spec.pair),
    tp2Move: roundPriceToPairTick(tp2Move, spec.pair),
    tp3Move: roundPriceToPairTick(tp3Move, spec.pair),
    tp4Move: roundPriceToPairTick(tp4Move, spec.pair),
    tp1,
    tp2,
    tp3,
    tp4,
    targetProfitUsds: [tp1Usd, tp2Usd, tp3Usd, tp4Usd] as [number, number, number, number],
    targetProfitInrs: [
      +(tp1Usd * safeFx).toFixed(2),
      +(tp2Usd * safeFx).toFixed(2),
      +(tp3Usd * safeFx).toFixed(2),
      +(tp4Usd * safeFx).toFixed(2),
    ] as [number, number, number, number],
  };
}

/**
 * Authoritative Single Global 4-Stage Profit Ladder Calculator (Hybrid Runner Strategy).
 */
export function calculateProfitLadder(input: ProfitLadderInput): ProfitLadderResult {
  const {
    side,
    strategyType,
    symbol,
    isTradeActive = false,
    optionPosition = null,
    hitFlags,
    usdInrRate = 85.0,
    ema9_5m,
    ema21_5m,
    atr5m,
  } = input;

  const isShort = side === 'SHORT';
  const safeUsdInr = Number.isFinite(usdInrRate) && usdInrRate > 0 ? usdInrRate : 85.0;
  const lots = resolveContractLots(input.size, input.contracts, symbol, strategyType, optionPosition);
  const sizingPlans = buildStageSizingPlans(lots);
  const strategyLabel = getStrategyDisplayLabel(strategyType, optionPosition);

  // ═════════════════════════════════════════════════════════════════
  // BRANCH A: OPTIONS STRATEGIES (25% / 50% / 70% / 85% Max Profit)
  // ═════════════════════════════════════════════════════════════════
  if (strategyType === 'OPTIONS') {
    const safeEntry =
      Number.isFinite(input.entryPrice) && input.entryPrice > 0
        ? input.entryPrice
        : optionPosition?.entryUnderlyingPrice || input.markPrice || 1;
    const safeMark =
      Number.isFinite(input.markPrice) && input.markPrice > 0
        ? input.markPrice
        : optionPosition?.underlyingPrice || safeEntry;

    const safeMaxProfitUsd = Math.max(
      1,
      Number(input.maxProfitUsd ?? optionPosition?.maxProfitUsd ?? 100)
    );
    const safeMaxRiskUsd = Math.max(
      1,
      Number(input.maxRiskUsd ?? optionPosition?.maxRiskUsd ?? safeMaxProfitUsd * 1.5)
    );

    const rawLivePnlUsd = isTradeActive
      ? Number(input.unrealizedPnlUsd ?? optionPosition?.unrealisedPnlUsd ?? 0)
      : 0;
    const livePnlUsd = Number.isFinite(rawLivePnlUsd) ? +rawLivePnlUsd.toFixed(2) : 0;
    const livePnlInr = +(livePnlUsd * safeUsdInr).toFixed(2);

    const riskDistance = Math.max(
      input.stopLoss > 0 ? Math.abs(safeEntry - input.stopLoss) : safeEntry * 0.015,
      safeEntry * 0.0025
    );
    const effectiveSl = roundPrice(isShort ? safeEntry + riskDistance : safeEntry - riskDistance, safeEntry);
    const activeSl =
      typeof input.activeStopLoss === 'number' && Number.isFinite(input.activeStopLoss) && input.activeStopLoss > 0
        ? roundPrice(input.activeStopLoss, safeEntry)
        : effectiveSl;

    const optTargetPrices = OPTIONS_MILESTONE_PCTS.map((_, i) => {
      const mult = PERP_R_MULTIPLES[i];
      const raw = isShort ? safeEntry - riskDistance * mult : safeEntry + riskDistance * mult;
      return roundPrice(raw, safeEntry);
    }) as [number, number, number, number];

    const netEntryPrem = Math.abs(optionPosition?.netPremiumCollectedOrPaid || 0);
    const isCreditStrategy = (optionPosition?.netPremiumCollectedOrPaid || 0) >= 0;

    const targetProfitUsds = OPTIONS_MILESTONE_PCTS.map(
      (pct) => +((safeMaxProfitUsd * pct) / 100).toFixed(2)
    ) as [number, number, number, number];

    const isDrawdown = isTradeActive && livePnlUsd < 0;
    const isInProfit = isTradeActive && livePnlUsd > 0;
    const drawdownPct = isDrawdown
      ? clamp(Math.round((Math.abs(livePnlUsd) / safeMaxRiskUsd) * 100), 1, 100)
      : 0;

    const maxLadderUsd = targetProfitUsds[3];
    const overallProgressPct =
      isTradeActive && !isDrawdown && maxLadderUsd > 0
        ? clamp(Math.round((Math.max(0, livePnlUsd) / maxLadderUsd) * 100), 0, 100)
        : 0;

    const computedOptStage = (() => {
      if (livePnlUsd >= targetProfitUsds[3]) return 4;
      if (livePnlUsd >= targetProfitUsds[2]) return 3;
      if (livePnlUsd >= targetProfitUsds[1]) return 2;
      if (livePnlUsd >= targetProfitUsds[0]) return 1;
      return 0;
    })();
    const highestStageReached = Math.max(0, Math.min(4, Math.max(input.highestStageReached ?? 0, computedOptStage))) as 0 | 1 | 2 | 3 | 4;

    const steps = buildSequentialSteps({
      isTradeActive,
      isDrawdown,
      drawdownPct,
      currentValue: livePnlUsd,
      thresholds: targetProfitUsds,
      targetPrices: optTargetPrices,
      targetProfitUsds,
      livePnlUsd,
      safeUsdInr,
      safeEntry,
      safeMark,
      isShort,
      sizingPlans,
      rMultiples: [0.25, 0.5, 0.7, 0.85],
      milestonePcts: OPTIONS_MILESTONE_PCTS,
      shortTitles: ['25% Max Profit', '50% Max Profit', '70% Max Profit', '85% Max Profit'],
      hitFlags,
      highestStageReached,
      isHybridRunnerStrategy: false,
      lots,
      optionPremiumResolver: (pct) => {
        if (netEntryPrem <= 0) return undefined;
        const prem = isCreditStrategy
          ? Math.max(0.01, netEntryPrem * (1 - pct / 100))
          : netEntryPrem * (1 + pct / 100);
        return +prem.toFixed(2);
      },
    });

    const activeStepIdx = resolveActiveStepIndex(steps);
    const allCompleted = steps.every((s) => s.status === 'COMPLETED');

    const directionBadgeTone: ProfitLadderDirectionTone = !isTradeActive
      ? 'NEUTRAL'
      : isDrawdown
      ? 'DRAWDOWN'
      : isInProfit
      ? 'PROFIT'
      : 'NEUTRAL';

    const directionBadgeText = !isTradeActive
      ? `${side} · STANDBY`
      : isDrawdown
      ? `${side} · DRAWDOWN (-${drawdownPct}%)`
      : isInProfit
      ? `${side} · IN PROFIT (+${overallProgressPct}%)`
      : `${side} · FLAT (0%)`;

    const overallPalette = !isTradeActive
      ? PALETTE_LOCKED
      : isDrawdown
      ? PALETTE_DRAWDOWN
      : getProfitPaletteForProgress(overallProgressPct, allCompleted, livePnlUsd);

    const continuumPositionPct = !isTradeActive
      ? 25
      : isDrawdown
      ? clamp(Math.round(25 - (drawdownPct / 100) * 25), 0, 25)
      : clamp(Math.round(25 + (overallProgressPct / 100) * 75), 25, 100);

    const protectedSlLabel = (() => {
      const slVal = activeSl || effectiveSl;
      if (highestStageReached >= 3) {
        return `PROTECTED BY 9-EMA TRAIL SL: $${formatLadderPriceValue(slVal)}`;
      } else if (highestStageReached === 2) {
        return `PROTECTED BY STAGE 2 SL (TP1): $${formatLadderPriceValue(slVal)}`;
      } else if (highestStageReached === 1) {
        return `PROTECTED BY BREAKEVEN SL: $${formatLadderPriceValue(slVal)}`;
      } else {
        return `PROTECTED BY INITIAL SL: $${formatLadderPriceValue(slVal)}`;
      }
    })();

    return {
      side,
      strategyType,
      strategyLabel,
      isTradeActive,
      isDrawdown,
      isSmallLotTrailMode: lots < 4,
      lots,
      entryPrice: roundPrice(safeEntry, safeEntry),
      markPrice: roundPrice(safeMark, safeEntry),
      stopLoss: effectiveSl,
      activeStopLoss: activeSl,
      riskDistance: roundPrice(riskDistance, safeEntry),
      tp1: optTargetPrices[0],
      tp2: optTargetPrices[1],
      tp3: optTargetPrices[2],
      tp4: optTargetPrices[3],
      livePnlUsd,
      livePnlInr,
      overallProgressPct,
      drawdownPct,
      continuumPositionPct,
      activeStepIndex: activeStepIdx,
      highestStageReached,
      protectedSlLabel,
      allCompleted,
      directionBadgeText,
      directionBadgeTone,
      overallPalette,
      steps,
      isRunnerActive: false,
      runnerFloorPrice: optTargetPrices[1],
      activeRunnerTrailSl: activeSl,
      runnerModeLabel: HYBRID_RUNNER_MODE_FULL,
      maxProfitUsd: safeMaxProfitUsd,
      maxRiskUsd: safeMaxRiskUsd,
    };
  }

  // ═════════════════════════════════════════════════════════════════
  // BRANCH B: PERPETUALS ($15 / $25 / $50 Strategy Targets) & MANUAL
  //           UNIFIED STRATEGY-TARGET LADDER FORMULA
  // ═════════════════════════════════════════════════════════════════
  const pairSpec = getPairSpec(symbol);
  const rawSafeMark =
    Number.isFinite(input.markPrice) && input.markPrice > 0
      ? input.markPrice
      : Number.isFinite(input.entryPrice) && input.entryPrice > 0
      ? input.entryPrice
      : 1;
  const safeMark = roundPriceToPairTick(rawSafeMark, pairSpec.pair);

  // Guard against cross-pair stale entry prices (e.g. BTC $44k entry vs PAXG $3.7k or AVAX $5.5 mark)
  const rawEntryIn = Number.isFinite(input.entryPrice) && input.entryPrice > 0 ? input.entryPrice : safeMark;
  const entryMatchesMarkScale =
    safeMark > 0 && rawEntryIn > 0 && rawEntryIn / safeMark >= 0.4 && rawEntryIn / safeMark <= 2.5;
  const safeEntry = roundPriceToPairTick(
    !isTradeActive && !entryMatchesMarkScale ? safeMark : rawEntryIn,
    pairSpec.pair
  );

  const rawSlIn = Number.isFinite(input.stopLoss) && input.stopLoss > 0 ? input.stopLoss : 0;
  const rawRiskDist = rawSlIn > 0 ? Math.abs(safeEntry - rawSlIn) : 0;

  // Authoritative risk distance: locked to exact |entry - SL| when stopLoss is provided
  const safeAtrFloor = typeof atr5m === 'number' && Number.isFinite(atr5m) && atr5m > 0 ? 1.5 * atr5m : 0;
  const riskDistance = roundPriceToPairTick(
    rawRiskDist > 0 ? rawRiskDist : Math.max(safeAtrFloor, safeEntry * 0.0045, pairSpec.tickSize),
    pairSpec.pair
  );
  const effectiveSl = rawSlIn > 0 ? roundPriceToPairTick(rawSlIn, pairSpec.pair) : roundPriceToPairTick(
    Math.max(pairSpec.tickSize, isShort ? safeEntry + riskDistance : safeEntry - riskDistance),
    pairSpec.pair
  );

  // R-Multiple & ATR Ladder Targets (1.5R / 2.5R / 3.5R):
  // TP1 = Entry ± 1.5 * riskDistance
  // TP2 = Entry ± 2.5 * riskDistance
  // TP3 = Entry ± 3.5 * riskDistance
  const strategyLevels = computeStrategyTargetLadderLevels({
    side,
    entryPrice: safeEntry,
    contracts: lots,
    strategyType,
    usdInrRate: safeUsdInr,
    symbol: pairSpec.pair,
    stopLoss: effectiveSl,
    slDistance: riskDistance,
    atr5m,
  });

  const { tp1, tp2, tp3, tp4, targetProfitUsds, coinQty } = strategyLevels;

  const targetPrices: [number, number, number, number] = [tp1, tp2, tp3, tp3];
  const priceDistances: [number, number, number, number] = [
    Math.abs(tp1 - safeEntry),
    Math.abs(tp2 - safeEntry),
    Math.abs(tp3 - safeEntry),
    Math.abs(tp3 - safeEntry),
  ];

  // Exact coin-denominated position size for USD PnL calculations
  const effectiveCoinSize = coinQty;

  // Favorable price movement from entry (positive = in profit, negative = moving toward SL)
  const favorableMove = isTradeActive ? (isShort ? safeEntry - safeMark : safeMark - safeEntry) : 0;
  const fullTargetDist = Math.max(1e-9, Math.abs(tp3 - safeEntry));
  const currentRMultiple = riskDistance > 0 ? +(favorableMove / riskDistance).toFixed(2) : 0;

  // Live PnL USD: prefer authoritative exchange/engine unrealizedPnlUsd when trade is active; fallback to price delta * size
  const computedLivePnlUsd = isTradeActive
    ? typeof input.unrealizedPnlUsd === 'number' && Number.isFinite(input.unrealizedPnlUsd)
      ? +input.unrealizedPnlUsd.toFixed(2)
      : +(favorableMove * effectiveCoinSize).toFixed(2)
    : 0;
  const livePnlInr = +(computedLivePnlUsd * safeUsdInr).toFixed(2);

  // Drawdown / Profit check strictly governed by live PnL zero-crossing (> 0 green, < 0 red, === 0 neutral)
  const slDistance = Math.max(1e-9, Math.abs(effectiveSl - safeEntry));
  const isPriceAdverse = favorableMove < 0;
  const isPnlNegative = computedLivePnlUsd < 0;
  const isDrawdown = isTradeActive && isPnlNegative;
  const isInProfit = isTradeActive && computedLivePnlUsd > 0;

  const priceDrawdownPct = (Math.abs(safeMark - safeEntry) / slDistance) * 100;
  const pnlDrawdownPct =
    slDistance * effectiveCoinSize > 0
      ? (Math.abs(computedLivePnlUsd) / (slDistance * effectiveCoinSize)) * 100
      : 0;
  const drawdownPct = isDrawdown
    ? clamp(Math.round(pnlDrawdownPct > 0 ? pnlDrawdownPct : isPriceAdverse ? priceDrawdownPct : 1), 1, 100)
    : 0;

  // Evaluate price-based milestone hits for BOTH LONG & SHORT (independent of temporary pullbacks)
  const hitTp1Now = isTradeActive && (Boolean(hitFlags?.[0]) || (isShort ? safeMark <= tp1 + 1e-9 : safeMark >= tp1 - 1e-9));
  const hitTp2Now = isTradeActive && (Boolean(hitFlags?.[1]) || (isShort ? safeMark <= tp2 + 1e-9 : safeMark >= tp2 - 1e-9));
  const hitTp3Now = isTradeActive && (Boolean(hitFlags?.[2]) || (isShort ? safeMark <= tp3 + 1e-9 : safeMark >= tp3 - 1e-9));

  // Monotonic step progression: Step 4 (Runner) is achieved & locked once Step 3 (TP3) is reached
  const computedStage: 0 | 1 | 2 | 3 | 4 =
    Boolean(hitFlags?.[3]) || hitTp3Now
      ? 4
      : hitTp2Now
      ? 2
      : hitTp1Now
      ? 1
      : 0;
  const highestStageReached = Math.max(
    0,
    Math.min(4, Math.max(input.highestStageReached ?? 0, computedStage))
  ) as 0 | 1 | 2 | 3 | 4;

  const tp3ReachedNow = isTradeActive && (highestStageReached >= 3 || hitTp3Now);
  const runnerExited = Boolean(hitFlags?.[3]);
  const isRunnerActive = isTradeActive && tp3ReachedNow && !runnerExited;

  const rawProvidedSl =
    typeof input.activeStopLoss === 'number' && Number.isFinite(input.activeStopLoss) && input.activeStopLoss > 0
      ? input.activeStopLoss
      : 0;
  const providedSlMatchesScale =
    safeEntry > 0 && rawProvidedSl > 0 && rawProvidedSl / safeEntry >= 0.4 && rawProvidedSl / safeEntry <= 2.5;
  const providedActiveSl = providedSlMatchesScale
    ? roundPriceToPairTick(rawProvidedSl, pairSpec.pair)
    : effectiveSl;

  // Evaluate Hybrid Runner Step 04 trailing SL
  const runnerEval = evaluateHybridRunnerStep4({
    side,
    entryPrice: safeEntry,
    tp2,
    tp3,
    currentActiveSl: providedActiveSl,
    markPrice: safeMark,
    tp3Hit: tp3ReachedNow,
    ema9_5m,
    ema21_5m,
    atr5m,
    isNewClosed5mBar: true,
  });

  const activeRunnerTrailSl = roundPriceToPairTick(
    tp3ReachedNow
      ? runnerEval.nextActiveSl
      : runnerEval.emaStop !== null
      ? isShort
        ? Math.min(tp3, runnerEval.emaStop)
        : Math.max(tp3, runnerEval.emaStop)
      : tp3,
    pairSpec.pair
  );

  // Strictly monotonic locked Stop-Loss derived from highestStageReached (NEVER reverts looser)
  const displayActiveStopLoss = isTradeActive
    ? computeMonotonicLockedStopLoss({
        side,
        entryPrice: safeEntry,
        initialSl: effectiveSl,
        tp1,
        tp2,
        highestStepReached: highestStageReached,
        prevLockedSl: providedActiveSl,
        ema9_5m,
        atr5m,
        symbol: pairSpec.pair,
      })
    : effectiveSl;

  const overallProgressPct =
    isTradeActive && !isDrawdown
      ? clamp(Math.round((Math.max(0, favorableMove) / fullTargetDist) * 100), 0, 100)
      : 0;

  const steps = buildSequentialSteps({
    isTradeActive,
    isDrawdown,
    drawdownPct,
    currentValue: Math.max(0, favorableMove),
    thresholds: priceDistances,
    targetPrices,
    targetProfitUsds,
    livePnlUsd: computedLivePnlUsd,
    safeUsdInr,
    safeEntry,
    safeMark,
    isShort,
    sizingPlans,
    rMultiples: [1.5, 2.5, 3.5, 4.5],
    milestonePcts: [150, 250, 350, 450],
    shortTitles: [
      'TP1 · 1.5R Target',
      'TP2 · 2.5R Target',
      'TP3 · 3.5R Target',
      'Runner · 25% Qty Trail',
    ],
    hitFlags,
    highestStageReached,
    isHybridRunnerStrategy: true,
    lots,
    runnerFloorPrice: tp3,
    activeRunnerTrailSl,
    currentRMultiple,
  });

  const activeStepIdx = resolveActiveStepIndex(steps);
  const allCompleted = steps.every((s) => s.status === 'COMPLETED');

  const directionBadgeTone: ProfitLadderDirectionTone = !isTradeActive
    ? 'NEUTRAL'
    : isDrawdown
    ? 'DRAWDOWN'
    : isInProfit
    ? 'PROFIT'
    : 'NEUTRAL';

  const directionBadgeText = !isTradeActive
    ? `${side} · STANDBY`
    : isDrawdown
    ? `${side} · DRAWDOWN (-${drawdownPct}%)`
    : isRunnerActive && isInProfit
    ? `${side} · RUNNER ACTIVE (+${overallProgressPct}%)`
    : isInProfit
    ? `${side} · IN PROFIT (+${overallProgressPct}%)`
    : `${side} · FLAT (0%)`;

  const overallPalette = !isTradeActive
    ? PALETTE_LOCKED
    : isDrawdown
    ? PALETTE_DRAWDOWN
    : isRunnerActive && isInProfit
    ? PALETTE_EMERALD
    : getProfitPaletteForProgress(overallProgressPct, allCompleted, computedLivePnlUsd);

  const continuumPositionPct = !isTradeActive
    ? 25
    : isDrawdown
    ? clamp(Math.round(25 - (drawdownPct / 100) * 25), 0, 25)
    : clamp(Math.round(25 + (overallProgressPct / 100) * 75), 25, 100);

  const feeAdjustedBe = computeFeeAdjustedBreakeven(safeEntry, side);
  const earlyBeArmed =
    Boolean(input.earlyBeArmed) ||
    (isTradeActive && !isDrawdown && favorableMove >= 0.35 * fullTargetDist) ||
    (isTradeActive &&
      providedActiveSl > 0 &&
      Math.abs(providedActiveSl - effectiveSl) > 1e-6 &&
      (isShort ? providedActiveSl <= feeAdjustedBe + 1e-6 : providedActiveSl >= feeAdjustedBe - 1e-6));

  const protectedSlLabel = (() => {
    const slVal = displayActiveStopLoss || effectiveSl;
    if (highestStageReached >= 3) {
      return `PROTECTED BY 9-EMA TRAIL SL: $${formatLadderPriceValue(slVal, pairSpec.pair)}`;
    } else if (highestStageReached === 2) {
      return `PROTECTED BY STAGE 2 SL (TP1): $${formatLadderPriceValue(slVal, pairSpec.pair)}`;
    } else if (highestStageReached === 1) {
      return `PROTECTED BY BREAKEVEN+FEES SL: $${formatLadderPriceValue(slVal, pairSpec.pair)}`;
    } else if (earlyBeArmed) {
      return `EARLY BE+FEES LOCKED: $${formatLadderPriceValue(slVal, pairSpec.pair)}`;
    } else {
      return `PROTECTED BY INITIAL SL: $${formatLadderPriceValue(slVal, pairSpec.pair)}`;
    }
  })();

  const rawTriggerR = typeof input.autoHedgeTriggerR === 'number' && Number.isFinite(input.autoHedgeTriggerR)
    ? input.autoHedgeTriggerR
    : -0.35;
  const autoHedgeTriggerR = +Math.max(-0.95, Math.min(-0.1, rawTriggerR > 0 ? -rawTriggerR : rawTriggerR)).toFixed(2);
  const triggerMag = Math.abs(autoHedgeTriggerR);
  const currentDrawdownR =
    isTradeActive && riskDistance > 0
      ? +((isShort ? safeEntry - safeMark : safeMark - safeEntry) / riskDistance).toFixed(2)
      : 0;
  const hedgeTriggerPrice = roundPriceToPairTick(
    Math.max(
      pairSpec.tickSize,
      isShort ? safeEntry + triggerMag * riskDistance : safeEntry - triggerMag * riskDistance
    ),
    pairSpec.pair
  );
  const hedgeSymbol = pairSpec.pair === 'BTCUSD' ? 'BTCUSDT' : pairSpec.pair;
  const autoHedgeArmed = Boolean(input.autoHedgeArmed);
  const hedgeFiring = Boolean(autoHedgeArmed && isTradeActive && currentDrawdownR <= autoHedgeTriggerR);
  const defaultHedgeStatus = autoHedgeArmed
    ? (hedgeFiring ? 'FIRING' : 'STANDBY')
    : 'OFF';
  const hedgeStatus = input.hedgeStatusOverride || defaultHedgeStatus;

  return {
    side,
    strategyType,
    strategyLabel,
    isTradeActive,
    isDrawdown,
    isSmallLotTrailMode: lots < 4,
    lots,
    entryPrice: safeEntry,
    markPrice: safeMark,
    stopLoss: effectiveSl,
    activeStopLoss: displayActiveStopLoss,
    riskDistance,
    tp1,
    tp2,
    tp3,
    tp4,
    livePnlUsd: computedLivePnlUsd,
    livePnlInr,
    overallProgressPct,
    drawdownPct,
    continuumPositionPct,
    activeStepIndex: activeStepIdx,
    highestStageReached,
    earlyBeArmed,
    protectedSlLabel,
    allCompleted,
    directionBadgeText,
    directionBadgeTone,
    overallPalette,
    steps,
    isRunnerActive,
    runnerFloorPrice: tp3,
    activeRunnerTrailSl,
    runnerModeLabel: HYBRID_RUNNER_MODE_FULL,
    autoHedgeArmed,
    autoHedgeTriggerR,
    currentDrawdownR,
    hedgeFiring,
    hedgeTriggerPrice,
    hedgeStatus,
    hedgeSymbol,
  };
}

interface BuildStepsParams {
  isTradeActive: boolean;
  isDrawdown: boolean;
  drawdownPct: number;
  currentValue: number;
  thresholds: [number, number, number, number];
  targetPrices: [number, number, number, number];
  targetProfitUsds: [number, number, number, number];
  livePnlUsd: number;
  safeUsdInr: number;
  safeEntry: number;
  safeMark: number;
  isShort: boolean;
  sizingPlans: [StageSizingPlan, StageSizingPlan, StageSizingPlan, StageSizingPlan];
  rMultiples: readonly [number, number, number, number];
  milestonePcts: readonly [number, number, number, number];
  shortTitles: [string, string, string, string];
  hitFlags?: [boolean, boolean, boolean, boolean];
  highestStageReached: 0 | 1 | 2 | 3 | 4;
  isHybridRunnerStrategy: boolean;
  lots: number;
  runnerFloorPrice?: number;
  activeRunnerTrailSl?: number;
  currentRMultiple?: number;
  optionPremiumResolver?: (milestonePct: number) => number | undefined;
}

function buildSequentialSteps(
  params: BuildStepsParams
): [ProfitLadderStep, ProfitLadderStep, ProfitLadderStep, ProfitLadderStep] {
  const {
    isTradeActive,
    isDrawdown,
    drawdownPct,
    currentValue,
    thresholds,
    targetPrices,
    targetProfitUsds,
    livePnlUsd,
    safeUsdInr,
    safeEntry,
    safeMark,
    isShort,
    sizingPlans,
    rMultiples,
    milestonePcts,
    shortTitles,
    hitFlags,
    highestStageReached,
    isHybridRunnerStrategy,
    lots,
    runnerFloorPrice,
    activeRunnerTrailSl,
    currentRMultiple = 0,
    optionPremiumResolver,
  } = params;

  const built: ProfitLadderStep[] = [];

  for (let i = 0; i < 4; i++) {
    const stepNum = (i + 1) as 1 | 2 | 3 | 4;
    const prevThreshold = i === 0 ? 0 : thresholds[i - 1];
    const currThreshold = thresholds[i];
    const span = Math.max(1e-9, currThreshold - prevThreshold);
    const targetPrice = targetPrices[i];
    const targetProfitUsd = targetProfitUsds[i];
    const targetProfitInr = +(targetProfitUsd * safeUsdInr).toFixed(2);
    const plan = sizingPlans[i];
    const isStep4Runner = isHybridRunnerStrategy && stepNum === 4;

    const rawRemainingPrice = isShort
      ? Math.max(0, safeMark - targetPrice)
      : Math.max(0, targetPrice - safeMark);
    const remainingDistancePrice = roundPrice(rawRemainingPrice, safeEntry);
    const remainingDistancePct =
      safeMark > 0 ? +((rawRemainingPrice / safeMark) * 100).toFixed(2) : 0;

    let status: ProfitLadderStepStatus = 'LOCKED';
    let progressPct = 0;
    let isReversing = false;
    let displayLabel = '0%';
    let palette = PALETTE_LOCKED;
    let stepCurrentProfitUsd = 0;

    if (!isTradeActive) {
      status = 'LOCKED';
      progressPct = 0;
      isReversing = false;
      displayLabel = isStep4Runner ? 'RUN' : '0%';
      palette = PALETTE_LOCKED;
      stepCurrentProfitUsd = 0;
    } else if (stepNum <= highestStageReached) {
      // Permanently locked / achieved: NEVER unlocks or reverts backward on temporary pullbacks
      status = 'COMPLETED';
      progressPct = 100;
      isReversing = false;
      displayLabel = isStep4Runner ? 'LOCKED' : 'ACHIEVED';
      palette = PALETTE_EMERALD;
      stepCurrentProfitUsd = targetProfitUsd;
    } else if (isDrawdown && i === 0 && highestStageReached === 0) {
      status = 'ACTIVE';
      progressPct = drawdownPct;
      isReversing = true;
      displayLabel = `-${drawdownPct}%`;
      palette = PALETTE_DRAWDOWN;
      stepCurrentProfitUsd = livePnlUsd;
    } else if (stepNum === highestStageReached + 1) {
      status = 'ACTIVE';
      const rawSegPct = ((currentValue - prevThreshold) / span) * 100;
      progressPct = clamp(Math.round(rawSegPct), 0, 99);
      isReversing = false;
      displayLabel = isStep4Runner && currentRMultiple >= 2 ? `${currentRMultiple.toFixed(1)}R` : `${progressPct}%`;
      palette = getProfitPaletteForProgress(progressPct, false, livePnlUsd);
      stepCurrentProfitUsd = isDrawdown
        ? livePnlUsd
        : +Math.max(0, Math.min(targetProfitUsd, livePnlUsd)).toFixed(2);
    } else {
      status = 'LOCKED';
      progressPct = 0;
      isReversing = false;
      displayLabel = isStep4Runner ? 'RUN' : 'PENDING';
      palette = PALETTE_LOCKED;
      stepCurrentProfitUsd = 0;
    }

    built.push({
      stepNumber: stepNum,
      stepLabel: `STEP 0${stepNum}`,
      shortTitle: shortTitles[i],
      rMultiple: rMultiples[i],
      milestonePct: milestonePcts[i],
      targetPrice,
      targetOptionPremium: optionPremiumResolver ? optionPremiumResolver(milestonePcts[i]) : undefined,
      targetProfitUsd,
      targetProfitInr,
      currentProfitUsd: stepCurrentProfitUsd,
      currentProfitInr: +(stepCurrentProfitUsd * safeUsdInr).toFixed(2),
      remainingDistancePrice,
      remainingDistancePct,
      closePct: plan.closePct,
      closeContracts: plan.closeContracts,
      trailInstruction: plan.trailInstruction,
      actionLabel: plan.actionLabel,
      lotBadge: plan.lotBadge,
      status,
      progressPct,
      isReversing,
      displayLabel,
      palette,
      ...(isStep4Runner
        ? {
            isRunnerStep: true,
            runnerTitle:
              lots < 4
                ? 'STEP 04 · TREND RUNNER (100% RUNNER)'
                : 'STEP 04 · TREND RUNNER (25% QTY)',
            runnerModeLabel: HYBRID_RUNNER_MODE_SHORT,
            guaranteedFloorPrice: runnerFloorPrice ?? targetPrices[1],
            activeRunnerTrailSl: activeRunnerTrailSl ?? runnerFloorPrice ?? targetPrices[1],
            currentRMultiple,
          }
        : {}),
    });
  }

  return built as [ProfitLadderStep, ProfitLadderStep, ProfitLadderStep, ProfitLadderStep];
}

function resolveActiveStepIndex(
  steps: [ProfitLadderStep, ProfitLadderStep, ProfitLadderStep, ProfitLadderStep]
): 1 | 2 | 3 | 4 {
  const active = steps.find((s) => s.status === 'ACTIVE');
  if (active) return active.stepNumber;
  if (steps.every((s) => s.status === 'COMPLETED')) return 4;
  return 1;
}

export function computeCanonicalCprWidthPct(tc: number, bc: number, pivot: number): number {
  if (!pivot || pivot <= 0) return 0;
  return +((Math.abs(tc - bc) / pivot) * 100).toFixed(3);
}

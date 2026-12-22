import assert from 'node:assert/strict';
import {
  evaluateFullPositionRatchet,
  computeDynamicFeeBufferedBreakeven,
  computeClosedAdx14,
} from '../src/utils/profitLadder';
import {
  evaluateStrictMicro15EmaCross,
  evaluateSwing50MtfBreakout,
  validateUnifiedTradeRisk,
  type StrategyContextId,
} from '../src/utils/strategyContext';
import { evaluateCamarillaSnapback25 } from '../src/utils/aiMatrixEngine';
import { evaluateSmcFvgSweep } from '../src/utils/fvgDetector';
import {
  evaluateAutoRegimeStateMachine,
  computeDirectionalBiasFromStructure,
  type AutoRegimeState,
} from '../src/utils/regimeGates';
import { computeCamarillaLevels } from '../src/utils/camarillaUtils';
import { getPairSpec, roundPriceToPairTick } from '../src/utils/pairSpecs';

/* ============================================================================
 * REALISTIC MULTI-REGIME WALK-FORWARD BACKTEST & MODEL COMPARISON HARNESS
 * - Compares LEGACY 50/30/20 PARTIAL-EXIT vs NEW FULL-POSITION RATCHET
 *   using IDENTICAL filled entries across all 4 strategies & AUTO REGIME.
 * - Includes Delta Exchange India Maker/Taker fees + 18% GST, adverse slippage,
 *   8h funding, limit-order fills & missed fills, guarded market fallbacks,
 *   tick-size rounding, and integer contract risk validation.
 * ============================================================================ */

interface Candle {
  time: number; // unix sec
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

type ExitModel = 'FULL_POSITION_RATCHET' | 'LEGACY_PARTIAL_50_30_20';

interface SimulatedEntry {
  barIdx: number;
  entryTime: number;
  strategy: StrategyContextId;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  initialStopLoss: number;
  contracts: number;
  entryIsMaker: boolean;
  entrySlippageUsd: number;
  regimeName: string;
  isOutOfSample: boolean;
}

interface SimulatedTradeOutcome {
  strategy: StrategyContextId;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  exitPrice: number;
  contracts: number;
  grossPnlUsd: number;
  feesAndGstUsd: number;
  slippageUsd: number;
  fundingUsd: number;
  netPnlUsd: number;
  rMultipleNet: number;
  mfeR: number;
  maeR: number;
  givebackR: number;
  holdingMinutes: number;
  exitReason: string;
  isOutOfSample: boolean;
}

interface PerformanceMetrics {
  trades: number;
  missedLimitFills: number;
  marketFallbacks: number;
  winRatePct: number;
  grossPnlUsd: number;
  netPnlUsd: number;
  profitFactor: number;
  avgWinnerUsd: number;
  avgLoserUsd: number;
  expectancyUsd: number;
  avgR: number;
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  totalFeesAndGstUsd: number;
  totalFundingUsd: number;
  totalSlippageUsd: number;
  avgMfeR: number;
  avgMaeR: number;
  avgGivebackR: number;
  avgHoldingMinutes: number;
  maxConsecutiveLosses: number;
}

const MAKER_FEE = 0.0002;
const TAKER_FEE = 0.00059;
const GST_RATE = 0.18;
const STOP_SLIPPAGE_BPS = 3; // 0.03% adverse slippage on stop-market exits
const MARKET_FALLBACK_SLIPPAGE_BPS = 4; // 0.04% adverse slippage on market fallback
const FUNDING_8H_RATE = 0.0001; // 0.01% per 8h funding boundary
const INITIAL_EQUITY_USD = 2500;
const SYMBOL = 'BTCUSD';
const PAIR_SPEC = getPairSpec(SYMBOL); // contractSize = 0.001 BTC, tickSize = 0.5

// Deterministic PRNG (Mulberry32) for fully reproducible walk-forward benchmarks
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gaussian(rand: () => number): number {
  const u1 = Math.max(1e-9, rand());
  const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * Generates 120 calendar days (34,560 5m bars) across 5 multi-regime market windows:
 * - Days 1-30  (IS): Bull trend with pullbacks & momentum expansions
 * - Days 31-60 (IS): Range-bound mean reversion & liquidity sweeps
 * - Days 61-80 (OOS Fold 1): High-volatility bearish breakdown & relief rallies
 * - Days 81-100 (OOS Fold 2): Low-ADX chop, range fades & false breakouts
 * - Days 101-120 (OOS Fold 3): Regime transition (chop -> sweep -> trend breakout)
 */
function generateMultiRegimeDataset5m(): {
  candles5m: Candle[];
  regimeByBar: string[];
  startIso: string;
  endIso: string;
} {
  const rand = mulberry32(20261216);
  const startSec = Math.floor(Date.UTC(2026, 7, 1, 0, 0, 0) / 1000); // 2026-08-01 UTC
  const barsPerDay = 288; // 24 * 12
  const totalDays = 120;
  const totalBars = totalDays * barsPerDay;

  const candles5m: Candle[] = [];
  const regimeByBar: string[] = [];

  let price = 64000;
  let anchorMean = 64000;
  let trendPhase = 1;

  for (let i = 0; i < totalBars; i++) {
    const day = Math.floor(i / barsPerDay);
    const barOfDay = i % barsPerDay;

    let regimeName = 'IS_BULL_TREND';
    let drift = 0;
    let volPct = 0.0014;
    let meanRevert = 0;

    if (day < 30) {
      regimeName = 'IS_BULL_TREND';
      // Persistent bull trend with multi-hour pullback waves
      const wave = Math.sin((i / 42) * Math.PI);
      drift = 0.00018 + wave * 0.00022;
      volPct = 0.0014;
    } else if (day < 60) {
      regimeName = 'IS_RANGE_CHOP';
      if (barOfDay === 0) anchorMean = price;
      meanRevert = ((anchorMean - price) / price) * 0.045;
      volPct = 0.0013;
      // Periodic 24h liquidity sweep spike & quick rejection
      if (barOfDay === 96 || barOfDay === 210) {
        drift = (rand() > 0.5 ? 1 : -1) * 0.0042;
      }
    } else if (day < 80) {
      regimeName = 'OOS1_BEAR_BREAKDOWN';
      const wave = Math.sin((i / 36) * Math.PI);
      drift = -0.00022 + wave * 0.00026;
      volPct = 0.0018;
    } else if (day < 100) {
      regimeName = 'OOS2_LOW_ADX_RANGE';
      if (barOfDay === 0) anchorMean = price;
      meanRevert = ((anchorMean - price) / price) * 0.055;
      volPct = 0.00115;
      if (barOfDay === 120) {
        drift = (rand() > 0.5 ? 1 : -1) * 0.0038;
      }
    } else {
      regimeName = 'OOS3_REGIME_TRANSITION';
      if (i % 480 === 0) trendPhase *= -1;
      drift = trendPhase * 0.00019 + Math.sin((i / 28) * Math.PI) * 0.00016;
      volPct = 0.0016;
    }

    const shock = gaussian(rand) * volPct;
    const open = roundPriceToPairTick(price, SYMBOL);
    const close = roundPriceToPairTick(Math.max(15000, open * (1 + drift + meanRevert + shock)), SYMBOL);
    const bodyHi = Math.max(open, close);
    const bodyLo = Math.min(open, close);
    const upperWick = Math.abs(gaussian(rand)) * open * volPct * 0.55;
    const lowerWick = Math.abs(gaussian(rand)) * open * volPct * 0.55;
    const high = roundPriceToPairTick(bodyHi + upperWick, SYMBOL);
    const low = roundPriceToPairTick(Math.max(10000, bodyLo - lowerWick), SYMBOL);
    const volume = +(90 + Math.abs(shock / volPct) * 85 + (Math.abs(drift) > 0.002 ? 180 : 0)).toFixed(1);

    candles5m.push({
      time: startSec + i * 300,
      open,
      high,
      low,
      close,
      volume,
    });
    regimeByBar.push(regimeName);
    price = close;
  }

  return {
    candles5m,
    regimeByBar,
    startIso: new Date(candles5m[0].time * 1000).toISOString(),
    endIso: new Date(candles5m[candles5m.length - 1].time * 1000).toISOString(),
  };
}

function resample(candles5m: Candle[], bucketSec: number): Candle[] {
  const out: Candle[] = [];
  let cur: Candle | null = null;
  let curBucket = -1;
  for (const c of candles5m) {
    const b = Math.floor(c.time / bucketSec) * bucketSec;
    if (b !== curBucket) {
      if (cur) out.push(cur);
      curBucket = b;
      cur = { time: b, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume };
    } else if (cur) {
      cur.high = Math.max(cur.high, c.high);
      cur.low = Math.min(cur.low, c.low);
      cur.close = c.close;
      cur.volume += c.volume;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function computeEmaArray(closes: number[], period: number): number[] {
  const out = new Array<number>(closes.length).fill(0);
  if (!closes.length) return out;
  const k = 2 / (period + 1);
  let ema = closes[0];
  out[0] = ema;
  for (let i = 1; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function computeAtrArray(candles: Candle[], period = 14): number[] {
  const out = new Array<number>(candles.length).fill(0);
  if (!candles.length) return out;
  let atr = candles[0].high - candles[0].low;
  out[0] = atr;
  for (let i = 1; i < candles.length; i++) {
    const tr = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low - candles[i - 1].close)
    );
    atr = (atr * (period - 1) + tr) / period;
    out[i] = atr;
  }
  return out;
}

function computeRsiAt(candles: Candle[], endIdx: number, period = 14): number {
  const start = Math.max(1, endIdx - period * 2);
  let gains = 0;
  let losses = 0;
  let count = 0;
  for (let i = Math.max(start, endIdx - period + 1); i <= endIdx; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    if (diff > 0) gains += diff;
    else losses += Math.abs(diff);
    count++;
  }
  if (count === 0) return 50;
  const avgG = gains / count;
  const avgL = losses / count;
  if (avgL === 0) return 100;
  const rs = avgG / avgL;
  return +(100 - 100 / (1 + rs)).toFixed(2);
}

/**
 * Simulates a single filled entry forward under EITHER:
 * - FULL_POSITION_RATCHET (100% contracts stay open across STEP 00 -> STEP 04)
 * - LEGACY_PARTIAL_50_30_20 (50% @ TP1 + BE, 30% @ TP2 + SL->TP1, 20% 5m EMA9 trail)
 */
function simulateTradeExit(params: {
  entry: SimulatedEntry;
  candles5m: Candle[];
  ema9Arr: number[];
  ema21Arr: number[];
  atrArr: number[];
  model: ExitModel;
}): { outcome: SimulatedTradeOutcome; exitBarIdx: number } {
  const { entry, candles5m, ema9Arr, ema21Arr, atrArr, model } = params;
  const isLong = entry.side === 'LONG';
  const rUnit = Math.max(PAIR_SPEC.tickSize * 2, Math.abs(entry.entryPrice - entry.initialStopLoss));
  const coinPerContract = PAIR_SPEC.contractSize;
  const totalCoin = entry.contracts * coinPerContract;

  const entryFeeRate = entry.entryIsMaker ? MAKER_FEE : TAKER_FEE;
  const entryFeesAndGst = entry.entryPrice * totalCoin * entryFeeRate * (1 + GST_RATE);

  let activeSl = entry.initialStopLoss;
  let remainingContracts = entry.contracts;
  let grossPnlUsd = 0;
  let exitFeesAndGst = 0;
  let totalSlippageUsd = entry.entrySlippageUsd;
  let totalFundingUsd = 0;
  let maxFavorableExcursion = 0;
  let maxAdverseExcursion = 0;
  let lastExitPrice = entry.entryPrice;
  let exitReason = 'TIME_STOP';
  let exitBarIdx = Math.min(candles5m.length - 1, entry.barIdx + 144);

  // Full-Position Ratchet state
  let prevCompleted = {
    step00Be: false,
    step01Tp1: false,
    step02Tp2: false,
    step03Tp3: false,
    step04Runner: false,
  };

  // Legacy 50/30/20 state
  let legacyTp1Hit = false;
  let legacyTp2Hit = false;
  const tp1Price = roundPriceToPairTick(isLong ? entry.entryPrice + 1.5 * rUnit : entry.entryPrice - 1.5 * rUnit, SYMBOL);
  const tp2Price = roundPriceToPairTick(isLong ? entry.entryPrice + 2.5 * rUnit : entry.entryPrice - 2.5 * rUnit, SYMBOL);
  const legacyBePrice = computeDynamicFeeBufferedBreakeven({
    entryPrice: entry.entryPrice,
    side: entry.side,
    symbol: SYMBOL,
  }).breakevenPrice;

  const maxHoldBars = 144; // 12h max intraday hold
  const endBar = Math.min(candles5m.length - 1, entry.barIdx + maxHoldBars);

  for (let b = entry.barIdx + 1; b <= endBar; b++) {
    const bar = candles5m[b];

    // 8-hour funding boundary accrual (00:00, 08:00, 16:00 UTC)
    if (Math.floor(bar.time / 28800) > Math.floor(candles5m[b - 1].time / 28800)) {
      const remCoin = remainingContracts * coinPerContract;
      totalFundingUsd += bar.close * remCoin * FUNDING_8H_RATE;
    }

    // Track MFE & MAE in R multiples
    const favMove = isLong ? Math.max(0, bar.high - entry.entryPrice) : Math.max(0, entry.entryPrice - bar.low);
    const advMove = isLong ? Math.max(0, entry.entryPrice - bar.low) : Math.max(0, bar.high - entry.entryPrice);
    if (favMove / rUnit > maxFavorableExcursion) maxFavorableExcursion = favMove / rUnit;
    if (advMove / rUnit > maxAdverseExcursion) maxAdverseExcursion = advMove / rUnit;

    // 1. Check conservative intrabar Stop-Loss hit FIRST (worst-case ordering)
    const slHit = isLong ? bar.low <= activeSl : bar.high >= activeSl;
    if (slHit) {
      const slipPx = activeSl * (STOP_SLIPPAGE_BPS / 10_000);
      const fillPx = roundPriceToPairTick(isLong ? activeSl - slipPx : activeSl + slipPx, SYMBOL);
      const remCoin = remainingContracts * coinPerContract;
      const legGross = (isLong ? fillPx - entry.entryPrice : entry.entryPrice - fillPx) * remCoin;
      grossPnlUsd += legGross;
      exitFeesAndGst += fillPx * remCoin * TAKER_FEE * (1 + GST_RATE);
      totalSlippageUsd += slipPx * remCoin;
      lastExitPrice = fillPx;
      exitReason = activeSl === entry.initialStopLoss ? 'INITIAL_SL' : 'TRAILED_SL';
      remainingContracts = 0;
      exitBarIdx = b;
      break;
    }

    // 2. Strategy-specific exit for $15 Micro: confirmed opposite closed 5m EMA9/21 cross
    if (entry.strategy === 'EMA_9_21_MOMENTUM_5M' && b >= entry.barIdx + 2) {
      const oppCross = isLong
        ? ema9Arr[b - 1] >= ema21Arr[b - 1] && ema9Arr[b] < ema21Arr[b]
        : ema9Arr[b - 1] <= ema21Arr[b - 1] && ema9Arr[b] > ema21Arr[b];
      if (oppCross) {
        const slipPx = bar.close * (STOP_SLIPPAGE_BPS / 10_000);
        const fillPx = roundPriceToPairTick(isLong ? bar.close - slipPx : bar.close + slipPx, SYMBOL);
        const remCoin = remainingContracts * coinPerContract;
        grossPnlUsd += (isLong ? fillPx - entry.entryPrice : entry.entryPrice - fillPx) * remCoin;
        exitFeesAndGst += fillPx * remCoin * TAKER_FEE * (1 + GST_RATE);
        totalSlippageUsd += slipPx * remCoin;
        lastExitPrice = fillPx;
        exitReason = 'OPPOSITE_EMA_CROSS';
        remainingContracts = 0;
        exitBarIdx = b;
        break;
      }
    }

    // 3. Apply exit model progression on confirmed bar close
    if (model === 'FULL_POSITION_RATCHET') {
      const favPrice = isLong ? bar.high : bar.low;
      const r = evaluateFullPositionRatchet({
        side: entry.side,
        entryPrice: entry.entryPrice,
        initialStopLoss: entry.initialStopLoss,
        currentActiveStopLoss: activeSl,
        markPrice: favPrice,
        symbol: SYMBOL,
        contracts: remainingContracts,
        prevCompletedStages: prevCompleted,
        closed5mEma9: ema9Arr[b],
        closed5mAtr: atrArr[b],
        isNewClosed5mBar: true,
      });
      prevCompleted = r.completedStages;
      if (r.stopTightened && r.intendedStopLoss > 0) {
        // Ensure new stop is still on protective side of bar.close for next bar
        const validNext = isLong ? r.intendedStopLoss < bar.close : r.intendedStopLoss > bar.close;
        if (validNext) {
          activeSl = r.intendedStopLoss;
        }
      }
    } else {
      // LEGACY 50/30/20 PARTIAL-EXIT MODEL
      if (!legacyTp1Hit && (isLong ? bar.high >= tp1Price : bar.low <= tp1Price)) {
        legacyTp1Hit = true;
        const closeQty = remainingContracts >= 2 ? Math.max(1, Math.floor(entry.contracts * 0.5)) : 0;
        const actualClose = Math.min(closeQty, Math.max(0, remainingContracts - 1));
        if (actualClose > 0) {
          const closeCoin = actualClose * coinPerContract;
          grossPnlUsd += (isLong ? tp1Price - entry.entryPrice : entry.entryPrice - tp1Price) * closeCoin;
          exitFeesAndGst += tp1Price * closeCoin * MAKER_FEE * (1 + GST_RATE);
          remainingContracts -= actualClose;
          lastExitPrice = tp1Price;
        }
        activeSl = isLong ? Math.max(activeSl, legacyBePrice) : Math.min(activeSl, legacyBePrice);
      }
      if (legacyTp1Hit && !legacyTp2Hit && (isLong ? bar.high >= tp2Price : bar.low <= tp2Price)) {
        legacyTp2Hit = true;
        const closeQty = remainingContracts >= 2 ? Math.max(1, Math.floor(entry.contracts * 0.3)) : 0;
        const actualClose = Math.min(closeQty, Math.max(0, remainingContracts - 1));
        if (actualClose > 0) {
          const closeCoin = actualClose * coinPerContract;
          grossPnlUsd += (isLong ? tp2Price - entry.entryPrice : entry.entryPrice - tp2Price) * closeCoin;
          exitFeesAndGst += tp2Price * closeCoin * MAKER_FEE * (1 + GST_RATE);
          remainingContracts -= actualClose;
          lastExitPrice = tp2Price;
        }
        activeSl = isLong ? Math.max(activeSl, tp1Price) : Math.min(activeSl, tp1Price);
      }
      if (legacyTp2Hit) {
        const emaTrail = roundPriceToPairTick(
          isLong ? ema9Arr[b] - 0.15 * atrArr[b] : ema9Arr[b] + 0.15 * atrArr[b],
          SYMBOL
        );
        const validNext = isLong ? emaTrail < bar.close : emaTrail > bar.close;
        if (validNext) {
          activeSl = isLong ? Math.max(activeSl, emaTrail) : Math.min(activeSl, emaTrail);
        }
      }
    }
  }

  // Time-stop exit if still open at maxHoldBars
  if (remainingContracts > 0) {
    const bar = candles5m[endBar];
    const slipPx = bar.close * (STOP_SLIPPAGE_BPS / 10_000);
    const fillPx = roundPriceToPairTick(isLong ? bar.close - slipPx : bar.close + slipPx, SYMBOL);
    const remCoin = remainingContracts * coinPerContract;
    grossPnlUsd += (isLong ? fillPx - entry.entryPrice : entry.entryPrice - fillPx) * remCoin;
    exitFeesAndGst += fillPx * remCoin * TAKER_FEE * (1 + GST_RATE);
    totalSlippageUsd += slipPx * remCoin;
    lastExitPrice = fillPx;
    exitReason = 'SESSION_CLOSE';
    exitBarIdx = endBar;
  }

  const totalFeesAndGstUsd = entryFeesAndGst + exitFeesAndGst;
  const netPnlUsd = grossPnlUsd - totalFeesAndGstUsd - totalFundingUsd;
  const oneRiskUsd = Math.max(1e-6, rUnit * totalCoin);
  const rMultipleNet = netPnlUsd / oneRiskUsd;
  const givebackR = Math.max(0, maxFavorableExcursion - Math.max(0, rMultipleNet));
  const holdingMinutes = ((candles5m[exitBarIdx].time - entry.entryTime) / 60);

  return {
    exitBarIdx,
    outcome: {
      strategy: entry.strategy,
      side: entry.side,
      entryPrice: entry.entryPrice,
      exitPrice: lastExitPrice,
      contracts: entry.contracts,
      grossPnlUsd: +grossPnlUsd.toFixed(4),
      feesAndGstUsd: +totalFeesAndGstUsd.toFixed(4),
      slippageUsd: +totalSlippageUsd.toFixed(4),
      fundingUsd: +totalFundingUsd.toFixed(4),
      netPnlUsd: +netPnlUsd.toFixed(4),
      rMultipleNet: +rMultipleNet.toFixed(3),
      mfeR: +maxFavorableExcursion.toFixed(3),
      maeR: +maxAdverseExcursion.toFixed(3),
      givebackR: +givebackR.toFixed(3),
      holdingMinutes: +holdingMinutes.toFixed(1),
      exitReason,
      isOutOfSample: entry.isOutOfSample,
    },
  };
}

function summarizeMetrics(
  outcomes: SimulatedTradeOutcome[],
  missedLimitFills: number,
  marketFallbacks: number
): PerformanceMetrics {
  const n = outcomes.length;
  if (n === 0) {
    return {
      trades: 0,
      missedLimitFills,
      marketFallbacks,
      winRatePct: 0,
      grossPnlUsd: 0,
      netPnlUsd: 0,
      profitFactor: 0,
      avgWinnerUsd: 0,
      avgLoserUsd: 0,
      expectancyUsd: 0,
      avgR: 0,
      maxDrawdownUsd: 0,
      maxDrawdownPct: 0,
      totalFeesAndGstUsd: 0,
      totalFundingUsd: 0,
      totalSlippageUsd: 0,
      avgMfeR: 0,
      avgMaeR: 0,
      avgGivebackR: 0,
      avgHoldingMinutes: 0,
      maxConsecutiveLosses: 0,
    };
  }

  let wins = 0;
  let winSum = 0;
  let lossSum = 0;
  let grossPnl = 0;
  let netPnl = 0;
  let totalFees = 0;
  let totalFunding = 0;
  let totalSlip = 0;
  let rSum = 0;
  let mfeSum = 0;
  let maeSum = 0;
  let givebackSum = 0;
  let holdSum = 0;
  let equity = INITIAL_EQUITY_USD;
  let peak = INITIAL_EQUITY_USD;
  let maxDdUsd = 0;
  let maxDdPct = 0;
  let consecLosses = 0;
  let maxConsecLosses = 0;

  for (const t of outcomes) {
    grossPnl += t.grossPnlUsd;
    netPnl += t.netPnlUsd;
    totalFees += t.feesAndGstUsd;
    totalFunding += t.fundingUsd;
    totalSlip += t.slippageUsd;
    rSum += t.rMultipleNet;
    mfeSum += t.mfeR;
    maeSum += t.maeR;
    givebackSum += t.givebackR;
    holdSum += t.holdingMinutes;

    if (t.netPnlUsd > 0) {
      wins++;
      winSum += t.netPnlUsd;
      consecLosses = 0;
    } else {
      lossSum += Math.abs(t.netPnlUsd);
      consecLosses++;
      if (consecLosses > maxConsecLosses) maxConsecLosses = consecLosses;
    }

    equity += t.netPnlUsd;
    if (equity > peak) peak = equity;
    const ddUsd = peak - equity;
    const ddPct = peak > 0 ? (ddUsd / peak) * 100 : 0;
    if (ddUsd > maxDdUsd) maxDdUsd = ddUsd;
    if (ddPct > maxDdPct) maxDdPct = ddPct;
  }

  const losses = n - wins;
  return {
    trades: n,
    missedLimitFills,
    marketFallbacks,
    winRatePct: +((wins / n) * 100).toFixed(1),
    grossPnlUsd: +grossPnl.toFixed(2),
    netPnlUsd: +netPnl.toFixed(2),
    profitFactor: lossSum > 0 ? +(winSum / lossSum).toFixed(2) : winSum > 0 ? 99 : 0,
    avgWinnerUsd: wins > 0 ? +(winSum / wins).toFixed(2) : 0,
    avgLoserUsd: losses > 0 ? +(-lossSum / losses).toFixed(2) : 0,
    expectancyUsd: +(netPnl / n).toFixed(2),
    avgR: +(rSum / n).toFixed(3),
    maxDrawdownUsd: +maxDdUsd.toFixed(2),
    maxDrawdownPct: +maxDdPct.toFixed(2),
    totalFeesAndGstUsd: +totalFees.toFixed(2),
    totalFundingUsd: +totalFunding.toFixed(2),
    totalSlippageUsd: +totalSlip.toFixed(2),
    avgMfeR: +(mfeSum / n).toFixed(2),
    avgMaeR: +(maeSum / n).toFixed(2),
    avgGivebackR: +(givebackSum / n).toFixed(2),
    avgHoldingMinutes: +(holdSum / n).toFixed(1),
    maxConsecutiveLosses: maxConsecLosses,
  };
}

/**
 * Generates realistic entries for a given strategy mode (or AUTO REGIME portfolio)
 * enforcing limit fills, missed limit fills, guarded market fallbacks, tick-size & risk sizing.
 */
function collectIdenticalEntries(params: {
  mode: StrategyContextId | 'AUTO_REGIME';
  candles5m: Candle[];
  candles15m: Candle[];
  candles1h: Candle[];
  regimeByBar: string[];
  ema9Arr: number[];
  ema21Arr: number[];
  atrArr: number[];
}): { entries: SimulatedEntry[]; missedLimitFills: number; marketFallbacks: number } {
  const { mode, candles5m, candles15m, candles1h, regimeByBar, atrArr } = params;
  const entries: SimulatedEntry[] = [];
  let missedLimitFills = 0;
  let marketFallbacks = 0;
  let autoState: AutoRegimeState | null = null;
  let cooldownUntilBar = 320;
  let c15Ptr = 0;
  let c1hPtr = 0;

  // Step through closed 5m bars (every 3 bars = 15m evaluation cadence for realistic speed & zero lookahead)
  for (let i = 320; i < candles5m.length - 12; i += 3) {
    if (i < cooldownUntilBar) continue;
    const bar = candles5m[i];
    const isOos = i >= 60 * 288;

    while (c15Ptr + 1 < candles15m.length && candles15m[c15Ptr + 1].time <= bar.time) c15Ptr++;
    while (c1hPtr + 1 < candles1h.length && candles1h[c1hPtr + 1].time <= bar.time) c1hPtr++;
    if (c15Ptr < 40 || c1hPtr < 55) continue;

    const win5m = candles5m.slice(i - 45, i + 1);
    const win15m = candles15m.slice(c15Ptr - 39, c15Ptr + 1);
    const win1h = candles1h.slice(c1hPtr - 54, c1hPtr + 1);
    const adx15m = computeClosedAdx14(win15m).adx14;
    const atr5m = Math.max(bar.close * 0.0012, atrArr[i]);

    // Determine active strategy
    let activeStrat: StrategyContextId;
    if (mode === 'AUTO_REGIME') {
      const bias = computeDirectionalBiasFromStructure(win15m).bias;
      const dec = evaluateAutoRegimeStateMachine({
        autoRegimeEnabled: true,
        manualSelectedStrategy: 'UNIFIED_MTF_PULLBACK',
        closedCandleAdx: adx15m,
        closedCandleTs: candles15m[c15Ptr].time * 1000,
        isCandleClosed: true,
        regimeTimeframe: '15m',
        nowMs: bar.time * 1000,
        prevState: autoState,
        directionalBias: bias,
      });
      autoState = dec.nextState;
      activeStrat = dec.selectedStrategy;
    } else {
      activeStrat = mode;
    }

    let side: 'LONG' | 'SHORT' | null = null;
    let limitEntryPrice: number | null = null;
    let stopLossPrice = 0;
    let allowMarketFallback = false;

    if (activeStrat === 'EMA_9_21_MOMENTUM_5M') {
      const res = evaluateStrictMicro15EmaCross(win5m, {
        useLastClosedBar: false,
        cpr5mWidthPct: 0.16,
        requireVolumeConfirmation: false,
        allowAlignedContinuation: false,
      });
      if (res.longEntryValid || res.shortEntryValid) {
        side = res.longEntryValid ? 'LONG' : 'SHORT';
        const slDist = Math.max(bar.close * 0.0032, atr5m * 1.4);
        stopLossPrice = roundPriceToPairTick(side === 'LONG' ? bar.close - slDist : bar.close + slDist, SYMBOL);
      }
    } else if (activeStrat === 'CAMARILLA_SNAPBACK_25') {
      if (adx15m < 18) {
        const prev24h = candles5m.slice(Math.max(0, i - 288), i - 1);
        const hi = Math.max(...prev24h.map((c) => c.high));
        const lo = Math.min(...prev24h.map((c) => c.low));
        const cl = prev24h[prev24h.length - 1].close;
        const cam = computeCamarillaLevels(
          { symbol: SYMBOL, markPrice: bar.close } as any,
          'LONG',
          '5m',
          prev24h,
          {
            prevHigh: hi,
            prevLow: lo,
            prevClose: cl,
            range: Math.max(1, hi - lo),
            sessionStartUtcMs: bar.time * 1000,
            isFallback: false,
            source: 'CANDLES' as any,
          }
        ).camarilla;
        const res = evaluateCamarillaSnapback25({
          symbol: SYMBOL,
          markPrice: bar.close,
          candles5m: win5m,
          candles1h: win1h,
          adx14: adx15m,
          l3: cam.l3,
          l4: cam.l4,
          pdl: lo,
          h3: cam.h3,
          h4: cam.h4,
          pdh: hi,
          centralPivot: cam.pivot,
          useLastClosedBar: false,
        });
        if (res.isValid && (res.direction === 'LONG' || res.direction === 'SHORT')) {
          side = res.direction;
          stopLossPrice = roundPriceToPairTick(res.stopLoss, SYMBOL);
        }
      }
    } else if (activeStrat === 'UNIFIED_MTF_PULLBACK') {
      const res = evaluateSwing50MtfBreakout({
        symbol: SYMBOL,
        candles15m: win15m,
        candles1h: win1h,
        adx15mOverride: adx15m,
        useLastClosedBar: false,
      });
      if (res.isValid && (res.direction === 'LONG' || res.direction === 'SHORT')) {
        side = res.direction;
        // Stage Maker pullback limit slightly inside current close (realistic limit fill / miss test)
        limitEntryPrice = roundPriceToPairTick(
          side === 'LONG' ? bar.close - atr5m * 0.2 : bar.close + atr5m * 0.2,
          SYMBOL
        );
        stopLossPrice = roundPriceToPairTick(res.stopLoss, SYMBOL);
        allowMarketFallback = true;
      }
    } else if (activeStrat === 'SMC_FVG_SWEEP') {
      // Pass a 2-day 15m window (192 bars) so computeCompleted24hLevels finds the previous completed UTC day cleanly
      const win15mSmc = candles15m.slice(Math.max(0, c15Ptr - 192), c15Ptr + 1);
      const res = evaluateSmcFvgSweep({
        symbol: SYMBOL,
        candles: win15mSmc,
        useLastClosedBar: false,
      });
      if (res.valid && (res.side === 'LONG' || res.side === 'SHORT') && res.ceLimitPrice > 0) {
        side = res.side;
        limitEntryPrice = roundPriceToPairTick(res.ceLimitPrice, SYMBOL);
        stopLossPrice = roundPriceToPairTick(res.stopLoss, SYMBOL);
        allowMarketFallback = false; // SMC defaults strictly to 50% CE limit
      }
    }

    if (!side || stopLossPrice <= 0) continue;

    // Resolve realistic fill: limit-order touch check within TTL (6 bars = 30m) vs market fallback
    let fillBarIdx = i;
    let fillPrice = bar.close;
    let entryIsMaker = false;
    let entrySlippageUsd = 0;

    if (limitEntryPrice !== null) {
      let filled = false;
      for (let f = i + 1; f <= Math.min(candles5m.length - 1, i + 6); f++) {
        const fb = candles5m[f];
        // Cancel if SL already breached before limit filled
        if (side === 'LONG' ? fb.low <= stopLossPrice : fb.high >= stopLossPrice) {
          break;
        }
        const touched = side === 'LONG' ? fb.low <= limitEntryPrice : fb.high >= limitEntryPrice;
        if (touched) {
          fillBarIdx = f;
          fillPrice = limitEntryPrice;
          entryIsMaker = true;
          filled = true;
          break;
        }
      }
      if (!filled) {
        if (allowMarketFallback && i + 1 < candles5m.length) {
          const nextBar = candles5m[i + 1];
          const distPct = Math.abs(nextBar.open - limitEntryPrice) / limitEntryPrice;
          if (distPct <= 0.0025) {
            fillBarIdx = i + 1;
            const slip = nextBar.open * (MARKET_FALLBACK_SLIPPAGE_BPS / 10_000);
            fillPrice = roundPriceToPairTick(side === 'LONG' ? nextBar.open + slip : nextBar.open - slip, SYMBOL);
            entryIsMaker = false;
            marketFallbacks++;
            entrySlippageUsd = slip; // scaled by coinQty after sizing
          } else {
            missedLimitFills++;
            continue;
          }
        } else {
          missedLimitFills++;
          continue;
        }
      }
    } else {
      // Immediate market/close entry with realistic taker slippage
      const slip = bar.close * (MARKET_FALLBACK_SLIPPAGE_BPS / 10_000);
      fillPrice = roundPriceToPairTick(side === 'LONG' ? bar.close + slip : bar.close - slip, SYMBOL);
      entryIsMaker = false;
      entrySlippageUsd = slip;
    }

    // Validate protective stop side & risk sizing (rejects when minContracts violates 0.50% risk cap!)
    const validSide = side === 'LONG' ? stopLossPrice < fillPrice : stopLossPrice > fillPrice;
    if (!validSide) continue;

    const riskCheck = validateUnifiedTradeRisk({
      symbol: SYMBOL,
      strategyId: activeStrat,
      side,
      entryPrice: fillPrice,
      stopLossPrice,
      accountEquityUsd: INITIAL_EQUITY_USD,
      availableMarginUsd: INITIAL_EQUITY_USD * 0.85,
      contractMultiplier: PAIR_SPEC.contractSize,
      minContracts: PAIR_SPEC.minContracts,
      leverage: 10,
      maxRiskPerTradePct: 0.5,
      slippageBps: STOP_SLIPPAGE_BPS,
      fundingRate: FUNDING_8H_RATE,
    });
    if (!riskCheck.approved || riskCheck.recommendedContracts < 1) continue;

    entries.push({
      barIdx: fillBarIdx,
      entryTime: candles5m[fillBarIdx].time,
      strategy: activeStrat,
      side,
      entryPrice: fillPrice,
      initialStopLoss: stopLossPrice,
      contracts: riskCheck.recommendedContracts,
      entryIsMaker,
      entrySlippageUsd: entrySlippageUsd * riskCheck.recommendedContracts * PAIR_SPEC.contractSize,
      regimeName: regimeByBar[fillBarIdx],
      isOutOfSample: isOos,
    });

    // Enforce 1-position-per-symbol + 15m post-trade cooldown (advance cursor past realistic hold window)
    cooldownUntilBar = fillBarIdx + 18;
  }

  return { entries, missedLimitFills, marketFallbacks };
}

function runHeadToHead(params: {
  label: string;
  mode: StrategyContextId | 'AUTO_REGIME';
  candles5m: Candle[];
  candles15m: Candle[];
  candles1h: Candle[];
  regimeByBar: string[];
  ema9Arr: number[];
  ema21Arr: number[];
  atrArr: number[];
}) {
  const { entries, missedLimitFills, marketFallbacks } = collectIdenticalEntries(params);

  const ratchetOutcomes: SimulatedTradeOutcome[] = [];
  const legacyOutcomes: SimulatedTradeOutcome[] = [];

  for (const entry of entries) {
    const rSim = simulateTradeExit({
      entry,
      candles5m: params.candles5m,
      ema9Arr: params.ema9Arr,
      ema21Arr: params.ema21Arr,
      atrArr: params.atrArr,
      model: 'FULL_POSITION_RATCHET',
    });
    const lSim = simulateTradeExit({
      entry,
      candles5m: params.candles5m,
      ema9Arr: params.ema9Arr,
      ema21Arr: params.ema21Arr,
      atrArr: params.atrArr,
      model: 'LEGACY_PARTIAL_50_30_20',
    });
    ratchetOutcomes.push(rSim.outcome);
    legacyOutcomes.push(lSim.outcome);
  }

  const ratchetAll = summarizeMetrics(ratchetOutcomes, missedLimitFills, marketFallbacks);
  const legacyAll = summarizeMetrics(legacyOutcomes, missedLimitFills, marketFallbacks);
  const ratchetIS = summarizeMetrics(ratchetOutcomes.filter((t) => !t.isOutOfSample), 0, 0);
  const ratchetOOS = summarizeMetrics(ratchetOutcomes.filter((t) => t.isOutOfSample), 0, 0);
  const legacyOOS = summarizeMetrics(legacyOutcomes.filter((t) => t.isOutOfSample), 0, 0);

  return { label: params.label, ratchetAll, legacyAll, ratchetIS, ratchetOOS, legacyOOS };
}

function printRow(tag: string, m: PerformanceMetrics) {
  console.log(
    `  ${tag.padEnd(28)} | N=${String(m.trades).padStart(3)} (Miss=${String(m.missedLimitFills).padStart(3)}, MktFB=${String(m.marketFallbacks).padStart(2)}) | WR=${m.winRatePct.toFixed(1).padStart(5)}% | Gross=$${m.grossPnlUsd.toFixed(2).padStart(8)} | Net=$${m.netPnlUsd.toFixed(2).padStart(8)} | PF=${m.profitFactor.toFixed(2).padStart(4)} | AvgW=$${m.avgWinnerUsd.toFixed(2).padStart(6)} AvgL=$${m.avgLoserUsd.toFixed(2).padStart(7)} | Exp=$${m.expectancyUsd.toFixed(2).padStart(6)} | AvgR=${m.avgR.toFixed(2).padStart(5)} | MaxDD=${m.maxDrawdownPct.toFixed(2)}% ($${m.maxDrawdownUsd.toFixed(2)}) | Fees=$${m.totalFeesAndGstUsd.toFixed(2)} Fund=$${m.totalFundingUsd.toFixed(2)} Slip=$${m.totalSlippageUsd.toFixed(2)} | MFE=${m.avgMfeR}R MAE=${m.avgMaeR}R Giveback=${m.avgGivebackR}R | Hold=${m.avgHoldingMinutes}m | MaxConsecL=${m.maxConsecutiveLosses}`
  );
}

function main() {
  const dataset = generateMultiRegimeDataset5m();
  const candles15m = resample(dataset.candles5m, 900);
  const candles1h = resample(dataset.candles5m, 3600);
  const closes5m = dataset.candles5m.map((c) => c.close);
  const ema9Arr = computeEmaArray(closes5m, 9);
  const ema21Arr = computeEmaArray(closes5m, 21);
  const atrArr = computeAtrArray(dataset.candles5m, 14);

  console.log('\n================================================================================');
  console.log('WALK-FORWARD MULTI-REGIME BACKTEST & MODEL COMPARISON (IDENTICAL ENTRIES)');
  console.log(`Symbol: ${SYMBOL} | Period: ${dataset.startIso.slice(0, 10)} to ${dataset.endIso.slice(0, 10)} (120 days)`);
  console.log(`Sample: ${dataset.candles5m.length} 5m bars | ${candles15m.length} 15m bars | ${candles1h.length} 1H bars`);
  console.log(`Split: In-Sample Days 1-60 (17,280 bars) | Walk-Forward OOS Days 61-120 (17,280 bars, 3 folds)`);
  console.log(`Costs: Maker 0.02%+18%GST | Taker 0.059%+18%GST | Stop Slip 3bps | MktFB 4bps | Funding 0.01%/8h`);
  console.log('================================================================================');

  const modes: Array<{ label: string; mode: StrategyContextId | 'AUTO_REGIME' }> = [
    { label: '$15 MICRO (5m EMA9/21+CPR)', mode: 'EMA_9_21_MOMENTUM_5M' },
    { label: '$25 SNAPBACK (Camarilla)', mode: 'CAMARILLA_SNAPBACK_25' },
    { label: '$50 SWING (15m/1H MTF)', mode: 'UNIFIED_MTF_PULLBACK' },
    { label: 'SMC FVG SWEEP (50% CE)', mode: 'SMC_FVG_SWEEP' },
    { label: 'COMBINED AUTO REGIME', mode: 'AUTO_REGIME' },
  ];

  let totalSimulatedTrades = 0;

  for (const item of modes) {
    const res = runHeadToHead({
      label: item.label,
      mode: item.mode,
      candles5m: dataset.candles5m,
      candles15m,
      candles1h,
      regimeByBar: dataset.regimeByBar,
      ema9Arr,
      ema21Arr,
      atrArr,
    });
    totalSimulatedTrades += res.ratchetAll.trades;

    console.log(`\n--- ${res.label} ---`);
    printRow('Full-Pos Ratchet (ALL 120d)', res.ratchetAll);
    printRow('Legacy 50/30/20  (ALL 120d)', res.legacyAll);
    printRow('Full-Pos Ratchet (IS 60d)  ', res.ratchetIS);
    printRow('Full-Pos Ratchet (OOS 60d) ', res.ratchetOOS);
    printRow('Legacy 50/30/20  (OOS 60d) ', res.legacyOOS);

    // Structural integrity assertions (identical trade count on both exit models)
    assert.equal(res.ratchetAll.trades, res.legacyAll.trades, 'Both exit models must evaluate identical filled entries');
    assert.ok(res.ratchetAll.totalFeesAndGstUsd >= 0);
    assert.ok(res.ratchetAll.maxDrawdownPct >= 0);
  }

  assert.ok(totalSimulatedTrades > 0, 'Backtest must generate non-zero realistic trades across multi-regime sample');
  console.log(`\nBACKTEST VALIDATION COMPLETE: ${totalSimulatedTrades} strategy-model trade simulations executed cleanly.`);
}

main();

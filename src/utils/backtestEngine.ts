import {
  OhlcCandle,
  computeAdxSeries,
  computeAtrSeries,
  computeDailyCprStats,
  computeEmaSeries,
  computeRsiSeries,
  computeSessionVwapSeries,
  evaluateAutoRegimeRouter,
  evaluateUnifiedRegimeRouter,
  normalizeCandleTimeSec,
  resampleCandlesToBucketSec,
} from './aiMatrixEngine.ts';
import type {
  BacktestEquityPoint,
  BacktestSkippedTradeRecord,
  BacktestTradeRecord,
  HistoricalBacktestStrategyMode,
  HistoricalBacktestSummary,
  HistoricalResolution,
} from '../server/historicalBacktestEngine.ts';
import {
  CAMARILLA_SNAPBACK_PARAMS,
  MICRO_15_RISK_RULES,
  STRATEGY_CONTEXT_PROFILES,
  computeRolling5mCprWidthPct,
} from './strategyContext.ts';
import { evaluatePaSniper25 } from './paSniperEngine.ts';

export const DELTA_MAKER_FEE_RATE = 0.0002; // 0.02% post_only maker fee (+18% GST = 0.0236%)
export const DELTA_TAKER_FEE_RATE_UNIFIED = 0.00059; // 0.059% taker fee (+18% GST = 0.06962%) - SL/market exits only
export const DELTA_GST_RATE_UNIFIED = 0.18; // 18% GST on trading fees
export const FEE_ADJUSTED_BE_BUFFER = 0.0028; // Entry ± 0.28% Fee-Buffered Breakeven (guarantees >= +$0.10 net after fees + 18% GST)
export const TP1_R_MULTIPLE = 1.5; // TP1 at +1.5R: close 50% (Maker) & move SL to Fee-Buffered BE (±0.28%)
export const TP2_R_MULTIPLE = 2.5; // TP2 at +2.5R: close 30% (Maker), ratchet SL to TP1 (+1.5R) & trail remaining 20% on 5m 9-EMA
export const TP3_R_MULTIPLE = 3.5; // TP3 at +3.5R: runner milestone / non-runner target
export const EMA921_BE_OFFSET_USD_BTC = 35; // Legacy BTC fee+GST reference offset
export const EMA921_PARTIAL_PTS_BTC = 100; // Legacy BTC partial reference pts
export const EMA921_RUNNER_PTS_BTC = 220; // Legacy BTC runner reference pts
export const MAX_TRADES_PER_UTC_DAY = 3;
export const POST_SL_COOLDOWN_BARS = 2; // 30 minutes (2 x 15m bars)
export const PENDING_LIMIT_TTL_BARS = 2; // 10 minutes (2 x 5m candles)
export const DEFAULT_MAX_FEE_RATIO = 0.15; // 15% max round-trip cost relative to expected gross target
export const DEFAULT_BE_TRIGGER_R = 1.0; // Step 01 BE Trigger (R), testable at 1.0R / 1.2R / 1.5R

export interface FeeEfficiencyGateEvaluation {
  enabled: boolean;
  maxFeeRatio: number;
  expectedGrossRewardUsd: number;
  estimatedEntryFeeUsd: number;
  estimatedExitFeeUsd: number;
  estimatedGstUsd: number;
  estimatedSlippageUsd: number;
  roundTripCostUsd: number;
  feeRatio: number;
  feeRatioPct: number;
  skipped: boolean;
  reason: 'SKIPPED_HIGH_FEE_DRAG' | null;
}

/**
 * Pure Fee-to-Target Efficiency Gate for Backtester / Analytics.
 * Computes roundTripCost = estimatedEntryFee + estimatedExitFee + gst + slippage
 * and skips candidate trades when roundTripCost / expectedGrossReward > maxFeeRatio.
 */
export function evaluateFeeEfficiencyGate(params: {
  enabled?: boolean;
  maxFeeRatio?: number;
  entryPrice: number;
  targetExitPrice: number;
  contracts: number;
  contractValue: number;
  entryFeeRate: number;
  exitFeeRate: number;
  gstRate: number;
  slippageRate: number;
  includeEntrySlippage?: boolean;
  includeExitSlippage?: boolean;
}): FeeEfficiencyGateEvaluation {
  const enabled = Boolean(params.enabled);
  const maxFeeRatio =
    typeof params.maxFeeRatio === 'number' && Number.isFinite(params.maxFeeRatio) && params.maxFeeRatio > 0
      ? Math.max(0.01, Math.min(1.0, params.maxFeeRatio))
      : DEFAULT_MAX_FEE_RATIO;
  const coinQty = Math.max(0, Number(params.contracts) || 0) * Math.max(0, Number(params.contractValue) || 0);
  const entryNotional = Math.max(0, Number(params.entryPrice) || 0) * coinQty;
  const exitNotional = Math.max(0, Number(params.targetExitPrice) || 0) * coinQty;
  const expectedGrossRewardUsd = Math.abs((Number(params.targetExitPrice) || 0) - (Number(params.entryPrice) || 0)) * coinQty;

  const estimatedEntryFeeUsd = entryNotional * Math.max(0, Number(params.entryFeeRate) || 0);
  const estimatedExitFeeUsd = exitNotional * Math.max(0, Number(params.exitFeeRate) || 0);
  const estimatedGstUsd = (estimatedEntryFeeUsd + estimatedExitFeeUsd) * Math.max(0, Number(params.gstRate) || 0);
  const slipRate = Math.max(0, Number(params.slippageRate) || 0);
  const estimatedSlippageUsd =
    (params.includeEntrySlippage ? entryNotional * slipRate : 0) +
    (params.includeExitSlippage ? exitNotional * slipRate : 0);
  const roundTripCostUsd =
    estimatedEntryFeeUsd + estimatedExitFeeUsd + estimatedGstUsd + estimatedSlippageUsd;

  const feeRatio =
    expectedGrossRewardUsd > 0 ? roundTripCostUsd / expectedGrossRewardUsd : roundTripCostUsd > 0 ? Infinity : 0;
  const skipped = enabled && feeRatio > maxFeeRatio;

  return {
    enabled,
    maxFeeRatio,
    expectedGrossRewardUsd: +expectedGrossRewardUsd.toFixed(4),
    estimatedEntryFeeUsd: +estimatedEntryFeeUsd.toFixed(4),
    estimatedExitFeeUsd: +estimatedExitFeeUsd.toFixed(4),
    estimatedGstUsd: +estimatedGstUsd.toFixed(4),
    estimatedSlippageUsd: +estimatedSlippageUsd.toFixed(4),
    roundTripCostUsd: +roundTripCostUsd.toFixed(4),
    feeRatio: Number.isFinite(feeRatio) ? +feeRatio.toFixed(4) : 9.9999,
    feeRatioPct: Number.isFinite(feeRatio) ? +(feeRatio * 100).toFixed(1) : 999.9,
    skipped,
    reason: skipped ? 'SKIPPED_HIGH_FEE_DRAG' : null,
  };
}

export const BACKTEST_CONTRACT_VALUE_MAP: Record<string, number> = {
  BTCUSD: 0.001,
  ETHUSD: 0.01,
  SOLUSD: 1,
  XRPUSD: 10,
  DOGEUSD: 100,
  AVAXUSD: 1,
};

function normalizeBacktestSymbol(symbol: string): string {
  const clean = String(symbol || 'BTCUSD').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.endsWith('USDT')) {
    const mapped = `${clean.slice(0, -4)}USD`;
    if (mapped in BACKTEST_CONTRACT_VALUE_MAP) return mapped;
  }
  if (clean in BACKTEST_CONTRACT_VALUE_MAP) return clean;
  return 'BTCUSD';
}

type ActiveSingleStrategy =
  | 'UNIFIED_MTF_PULLBACK'
  | 'PA_SNIPER_25'
  | 'CAMARILLA_SNAPBACK_25'
  | 'EMA_9_21_MOMENTUM_5M'
  | 'SMC_FVG_SWEEP';

function getStrategyDisplayLabel(
  mode: ActiveSingleStrategy
): '$50 Target · 15m MTF' | '$25 PA SNIPER' | '$25 S/R Pivot (Archived)' | '$15 Target · 5m EMA' | 'SMC FVG Sweep' {
  if (mode === 'PA_SNIPER_25') return '$25 PA SNIPER';
  if (mode === 'CAMARILLA_SNAPBACK_25') return '$25 S/R Pivot (Archived)';
  if (mode === 'EMA_9_21_MOMENTUM_5M') return '$15 Target · 5m EMA';
  if (mode === 'SMC_FVG_SWEEP') return 'SMC FVG Sweep';
  return '$50 Target · 15m MTF';
}

export interface UnifiedBacktestParams {
  symbol: string;
  timeframe: HistoricalResolution;
  days: number;
  strategyMode: HistoricalBacktestStrategyMode;
  candles: OhlcCandle[];
  initialCapitalUsd?: number;
  leverage?: number;
  riskPerTradePct?: number;
  takerFeeRate?: number;
  makerFeeRate?: number;
  gstRate?: number;
  slippageBps?: number;
  usdInrRate?: number;
  enableFeeEfficiencyGate?: boolean;
  maxFeeRatio?: number;
  beTriggerR?: number;
}

/**
 * Unified Multi-Timeframe ($50 MTF), $25 Camarilla Snapback, $15 5m EMA 9/21 Cross,
 * and AI Auto-Regime Router (All 3 Strategies with 10% hysteresis) Backtest Simulation Engine
 */
export function runUnifiedStrategyBacktest(
  params: UnifiedBacktestParams
): HistoricalBacktestSummary {
  const symbol = normalizeBacktestSymbol(params.symbol);
  const candles = [...params.candles]
    .map((c) => ({ ...c, time: normalizeCandleTimeSec(c.time) }))
    .filter((c) => c.close > 0)
    .sort((a, b) => a.time - b.time);

  const initialCapitalUsd = Math.max(50, Number(params.initialCapitalUsd || 1000));
  const leverage = Math.max(1, Math.min(25, Number(params.leverage || 10)));
  const riskPerTradePct = Math.max(0.25, Math.min(3, Number(params.riskPerTradePct || 1.0)));
  const takerFeeRate = params.takerFeeRate ?? DELTA_TAKER_FEE_RATE_UNIFIED;
  const makerFeeRate = params.makerFeeRate ?? DELTA_MAKER_FEE_RATE;
  const gstRate = params.gstRate ?? DELTA_GST_RATE_UNIFIED;
  const slippageRate = (params.slippageBps ?? 2) / 10_000;
  const usdInrRate = params.usdInrRate && params.usdInrRate > 0 ? params.usdInrRate : 85.0;
  const contractVal = BACKTEST_CONTRACT_VALUE_MAP[symbol] ?? 0.001;
  const isBtc = symbol.includes('BTC');
  const enableFeeEfficiencyGate = Boolean(params.enableFeeEfficiencyGate);
  const maxFeeRatio =
    typeof params.maxFeeRatio === 'number' && Number.isFinite(params.maxFeeRatio) && params.maxFeeRatio > 0
      ? Math.max(0.01, Math.min(1.0, params.maxFeeRatio))
      : DEFAULT_MAX_FEE_RATIO;
  const beTriggerR =
    typeof params.beTriggerR === 'number' && Number.isFinite(params.beTriggerR) && params.beTriggerR > 0
      ? Math.max(0.5, Math.min(3.0, params.beTriggerR))
      : DEFAULT_BE_TRIGGER_R;

  const isAutoRegimeRouter = params.strategyMode === 'AI_AUTO_REGIME_ROUTER';
  const fixedStrategy: ActiveSingleStrategy =
    params.strategyMode === 'EMA_9_21_MOMENTUM_5M'
      ? 'EMA_9_21_MOMENTUM_5M'
      : params.strategyMode === 'PA_SNIPER_25'
      ? 'PA_SNIPER_25'
      : params.strategyMode === 'CAMARILLA_SNAPBACK_25' ||
        params.strategyMode === 'CAMARILLA_CPR_SNIPER'
      ? 'CAMARILLA_SNAPBACK_25'
      : params.strategyMode === 'CRT_FVG_SNIPER'
      ? 'UNIFIED_MTF_PULLBACK'
      : 'UNIFIED_MTF_PULLBACK';

  if (candles.length < 20) {
    return {
      symbol,
      timeframe: params.timeframe,
      days: params.days,
      strategyMode: params.strategyMode,
      candlesCount: candles.length,
      startIso: candles[0] ? new Date(candles[0].time * 1000).toISOString() : new Date().toISOString(),
      endIso: candles[candles.length - 1]
        ? new Date(candles[candles.length - 1].time * 1000).toISOString()
        : new Date().toISOString(),
      initialCapitalUsd,
      finalEquityUsd: initialCapitalUsd,
      netProfitUsd: 0,
      netProfitInr: 0,
      returnPct: 0,
      totalTrades: 0,
      wins: 0,
      losses: 0,
      winRatePct: 0,
      profitFactor: 0,
      maxDrawdownPct: 0,
      maxDrawdownUsd: 0,
      sharpeRatio: 0,
      totalFeesUsd: 0,
      totalGstUsd: 0,
      totalSlippageUsd: 0,
      avgWinUsd: 0,
      avgLossUsd: 0,
      expectancyUsd: 0,
      grossProfitUsd: 0,
      totalDragUsd: 0,
      feeDragPct: 0,
      avgR: 0,
      beStopCount: 0,
      slHitCount: 0,
      tpHitCount: 0,
      beTriggerR,
      feeEfficiencyGate: {
        enabled: enableFeeEfficiencyGate,
        maxFeeRatio,
        skippedCount: 0,
      },
      skippedHighFeeCount: 0,
      skippedTrades: [],
      usdInrRate,
      note: 'Insufficient historical OHLCV candles returned for this range.',
      equityCurve: [],
      trades: [],
    };
  }

  const closes = candles.map((c) => c.close);
  const ema9 = computeEmaSeries(closes, 9);
  const ema21 = computeEmaSeries(closes, 21);
  const atr14 = computeAtrSeries(candles, 14);
  const adx14 = computeAdxSeries(candles, 14);
  const rsi14 = computeRsiSeries(closes, 14);
  const vwap = computeSessionVwapSeries(candles);
  const dailyCpr = computeDailyCprStats(candles);

  // Precompute 15m EMA 50 and 15m ADX(14) aligned by bar timestamp
  const candles15m = resampleCandlesToBucketSec(candles, 900);
  const ema50_15mSeries = computeEmaSeries(candles15m.map((c) => c.close), 50);
  const adx14_15mSeries = computeAdxSeries(candles15m, 14);
  const ema50_15mAtBar: number[] = new Array(candles.length).fill(0);
  const adx15mAtBar: number[] = new Array(candles.length).fill(0);
  {
    let ptr15 = 0;
    for (let i = 0; i < candles.length; i += 1) {
      while (ptr15 + 1 < candles15m.length && candles15m[ptr15 + 1].time <= candles[i].time) {
        ptr15 += 1;
      }
      ema50_15mAtBar[i] = ema50_15mSeries[ptr15] ?? candles[i].close;
      adx15mAtBar[i] = adx14_15mSeries[ptr15] ?? (adx14[i] || 20);
    }
  }

  // Precompute closed-bar 1H Close & 1H EMA(50) Macro Trend Filter aligned strictly without lookahead
  const candles1h = resampleCandlesToBucketSec(candles, 3600);
  const candles4h = resampleCandlesToBucketSec(candles, 14400);
  const ema50_1hSeries = computeEmaSeries(candles1h.map((c) => c.close), 50);
  const close1hAtBar: number[] = new Array(candles.length).fill(0);
  const ema50_1hAtBar: number[] = new Array(candles.length).fill(0);
  const has1hEma50AtBar: boolean[] = new Array(candles.length).fill(false);
  {
    let ptr1h = -1;
    for (let i = 0; i < candles.length; i += 1) {
      // Advance ptr1h only to 1H bars that have fully closed at or before candles[i].time
      while (ptr1h + 1 < candles1h.length && candles1h[ptr1h + 1].time + 3600 <= candles[i].time) {
        ptr1h += 1;
      }
      if (ptr1h >= 0) {
        close1hAtBar[i] = candles1h[ptr1h].close;
        ema50_1hAtBar[i] = ema50_1hSeries[ptr1h] ?? candles1h[ptr1h].close;
        has1hEma50AtBar[i] = ptr1h >= 10;
      } else {
        close1hAtBar[i] = candles[i].close;
        ema50_1hAtBar[i] = candles[i].close;
        has1hEma50AtBar[i] = false;
      }
    }
  }

  // Precompute daily Camarilla H3/H4/L3/L4/PDH/PDL/P pivots from previous UTC day
  const dailyCamarillaByDay = new Map<
    string,
    { h3: number; h4: number; l3: number; l4: number; pdh: number; pdl: number; pivot: number }
  >();
  {
    const dayOhlc = new Map<string, { high: number; low: number; close: number }>();
    const orderedDays: string[] = [];
    for (const c of candles) {
      const dk = new Date(c.time * 1000).toISOString().slice(0, 10);
      const ex = dayOhlc.get(dk);
      if (!ex) {
        orderedDays.push(dk);
        dayOhlc.set(dk, { high: c.high, low: c.low, close: c.close });
      } else {
        ex.high = Math.max(ex.high, c.high);
        ex.low = Math.min(ex.low, c.low);
        ex.close = c.close;
      }
    }
    for (let d = 1; d < orderedDays.length; d += 1) {
      const prev = dayOhlc.get(orderedDays[d - 1])!;
      const range = Math.max(prev.high - prev.low, prev.close * 0.002);
      const pivot = (prev.high + prev.low + prev.close) / 3;
      dailyCamarillaByDay.set(orderedDays[d], {
        h3: prev.close + range * (1.1 / 4),
        h4: prev.close + range * (1.1 / 2),
        l3: prev.close - range * (1.1 / 4),
        l4: prev.close - range * (1.1 / 2),
        pdh: prev.high,
        pdl: prev.low,
        pivot,
      });
    }
  }

  interface PendingLimitOrder {
    side: 'LONG' | 'SHORT';
    limitPrice: number;
    stopLoss: number;
    tp1Price: number;
    tp2Price: number;
    takeProfit: number; // TP3 (3.5R)
    beTriggerPrice: number;
    feeBePrice: number;
    partialBankPct: number; // 0.50 (50% at TP1)
    tp2BankPct: number; // 0.25 (25% at TP2)
    expiresAtIdx: number;
    grade: string;
    executedStrategy: ActiveSingleStrategy;
  }

  interface OpenSimTrade {
    side: 'LONG' | 'SHORT';
    executedStrategy: ActiveSingleStrategy;
    entryTime: number;
    entryPrice: number;
    stopLoss: number;
    initialStopLoss: number;
    tp1Price: number;
    tp2Price: number;
    takeProfit: number; // TP3 (3.5R)
    beTriggerPrice: number;
    feeBePrice: number;
    movedToBe: boolean;
    tp1Booked: boolean;
    tp2Booked: boolean;
    emaTrailActive: boolean;
    trailWithEma21: boolean;
    uncappedRunner?: boolean;
    partialBankPct: number;
    tp2BankPct: number;
    remainingFraction: number;
    partialGrossUsd: number;
    partialFeeUsd: number;
    partialGstUsd: number;
    partialSlippageUsd: number;
    partialNetUsd: number;
    realizedExitNotionalWeighted: number;
    contracts: number;
    riskPerUnitWithFees: number;
    isMakerEntry: boolean;
    grade?: string;
  }

  let equity = initialCapitalUsd;
  let peakEquity = initialCapitalUsd;
  let maxDrawdownUsd = 0;
  let maxDrawdownPct = 0;
  let openTrade: OpenSimTrade | null = null;
  let pendingLimit: PendingLimitOrder | null = null;
  let cooldownUntilIdx = 0;
  let currentRoutedStrategy: ActiveSingleStrategy = fixedStrategy;
  const tradesPerUtcDay = new Map<string, number>();

  const trades: BacktestTradeRecord[] = [];
  const skippedTrades: BacktestSkippedTradeRecord[] = [];
  const rawEquityCurve: BacktestEquityPoint[] = [];
  const dailyEndEquity = new Map<string, number>();

  /**
   * Fee-Inclusive 1.0R Position Sizer:
   * Includes round-trip Maker Entry + worst-case Taker Stop-Loss fees (+18% GST) + SL slippage
   * directly inside the 1R denominator so a full Stop-Loss exit NEVER exceeds -1.00R (-1.0% capital).
   */
  const computeFeeInclusiveContracts = (
    entryPrice: number,
    stopDist: number,
    isMakerEntry: boolean,
    maxLev: number
  ) => {
    const riskBudgetUsd = equity * (riskPerTradePct / 100);
    const entryFeeRate = isMakerEntry ? makerFeeRate : takerFeeRate;
    const roundTripFeePerUnit =
      entryPrice * ((entryFeeRate + takerFeeRate) * (1 + gstRate) + slippageRate);
    const riskPerUnitWithFees = stopDist + roundTripFeePerUnit;
    const riskContracts = Math.floor(riskBudgetUsd / (riskPerUnitWithFees * contractVal));
    const maxMarginContracts = Math.floor((equity * 0.85 * maxLev) / (entryPrice * contractVal));
    const contracts = Math.max(1, Math.min(riskContracts, Math.max(1, maxMarginContracts)));
    return { contracts, riskPerUnitWithFees };
  };

  /**
   * Books a partial Take-Profit leg at Delta India's Maker Limit rate (0.02% + 18% GST, 0 slippage).
   */
  const bookPartialLeg = (exitPrice: number, fractionToClose: number) => {
    if (!openTrade || fractionToClose <= 0 || openTrade.remainingFraction <= 0) return;
    const closeFraction = Math.min(fractionToClose, openTrade.remainingFraction);
    const totalCoinQty = openTrade.contracts * contractVal;
    const bankCoinQty = totalCoinQty * closeFraction;
    const bankEntryNotional = openTrade.entryPrice * bankCoinQty;
    const bankExitNotional = exitPrice * bankCoinQty;
    const grossPnlUsd =
      openTrade.side === 'LONG'
        ? (exitPrice - openTrade.entryPrice) * bankCoinQty
        : (openTrade.entryPrice - exitPrice) * bankCoinQty;
    const entryFeeRate = openTrade.isMakerEntry ? makerFeeRate : takerFeeRate;
    // TP limit exits always execute at Maker rate (0.02% + 18% GST), zero slippage
    const feeUsd = bankEntryNotional * entryFeeRate + bankExitNotional * makerFeeRate;
    const gstUsd = feeUsd * gstRate;
    const netPnlUsd = grossPnlUsd - feeUsd - gstUsd;

    equity = Math.max(1, equity + netPnlUsd);
    if (equity > peakEquity) peakEquity = equity;

    openTrade.partialGrossUsd += grossPnlUsd;
    openTrade.partialFeeUsd += feeUsd;
    openTrade.partialGstUsd += gstUsd;
    openTrade.partialNetUsd += netPnlUsd;
    openTrade.realizedExitNotionalWeighted += bankExitNotional;
    openTrade.remainingFraction = Math.max(0, +(openTrade.remainingFraction - closeFraction).toFixed(4));
  };

  const closeOpenTrade = (
    bar: OhlcCandle,
    rawExitPrice: number,
    exitReason: BacktestTradeRecord['exitReason'],
    isMakerExit: boolean
  ) => {
    if (!openTrade) return;
    const exitPrice = isMakerExit
      ? rawExitPrice
      : openTrade.side === 'LONG'
      ? rawExitPrice * (1 - slippageRate)
      : rawExitPrice * (1 + slippageRate);

    const totalCoinQty = openTrade.contracts * contractVal;
    const remCoinQty = totalCoinQty * openTrade.remainingFraction;
    const entryNotional = openTrade.entryPrice * remCoinQty;
    const exitNotional = exitPrice * remCoinQty;
    const totalAvgNotional =
      (openTrade.entryPrice * totalCoinQty +
        exitNotional +
        openTrade.realizedExitNotionalWeighted) /
      2;

    const remGrossPnlUsd =
      openTrade.side === 'LONG'
        ? (exitPrice - openTrade.entryPrice) * remCoinQty
        : (openTrade.entryPrice - exitPrice) * remCoinQty;

    const entryFeeRate = openTrade.isMakerEntry ? makerFeeRate : takerFeeRate;
    const exitFeeRate = isMakerExit ? makerFeeRate : takerFeeRate;
    const remFeeUsd = entryNotional * entryFeeRate + exitNotional * exitFeeRate;
    const remGstUsd = remFeeUsd * gstRate;
    const remSlippageUsd = isMakerExit ? 0 : exitNotional * slippageRate;
    const remNetPnlUsd = remGrossPnlUsd - remFeeUsd - remGstUsd;

    equity = Math.max(1, equity + remNetPnlUsd);
    if (equity > peakEquity) peakEquity = equity;
    const ddUsd = Math.max(0, peakEquity - equity);
    const ddPct = peakEquity > 0 ? (ddUsd / peakEquity) * 100 : 0;
    if (ddUsd > maxDrawdownUsd) maxDrawdownUsd = ddUsd;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    const totalGrossUsd = openTrade.partialGrossUsd + remGrossPnlUsd;
    const totalFeeUsd = openTrade.partialFeeUsd + remFeeUsd;
    const totalGstUsd = openTrade.partialGstUsd + remGstUsd;
    const totalSlippageUsd = openTrade.partialSlippageUsd + remSlippageUsd;
    const totalNetPnlUsd = openTrade.partialNetUsd + remNetPnlUsd;
    const netPnlInr = totalNetPnlUsd * usdInrRate;

    // Fee-inclusive 1.0R denominator ensures a full Stop-Loss exit never reads worse than -1.00R
    const riskDollars = Math.max(0.01, openTrade.riskPerUnitWithFees * totalCoinQty);
    const rMultiple = +(totalNetPnlUsd / riskDollars).toFixed(2);

    trades.push({
      id: `bt-${trades.length + 1}-${bar.time}`,
      symbol,
      side: openTrade.side,
      strategyMode: openTrade.executedStrategy,
      executedStrategyLabel: getStrategyDisplayLabel(openTrade.executedStrategy),
      entryTime: openTrade.entryTime,
      exitTime: bar.time,
      entryTimeIso: new Date(openTrade.entryTime * 1000).toISOString(),
      exitTimeIso: new Date(bar.time * 1000).toISOString(),
      entryPrice: +openTrade.entryPrice.toFixed(openTrade.entryPrice >= 100 ? 2 : 4),
      exitPrice: +exitPrice.toFixed(exitPrice >= 100 ? 2 : 4),
      stopLoss: +openTrade.stopLoss.toFixed(openTrade.stopLoss >= 100 ? 2 : 4),
      takeProfit: +openTrade.takeProfit.toFixed(openTrade.takeProfit >= 100 ? 2 : 4),
      contracts: openTrade.contracts,
      notionalUsd: +totalAvgNotional.toFixed(2),
      grossPnlUsd: +totalGrossUsd.toFixed(4),
      feeUsd: +totalFeeUsd.toFixed(4),
      gstUsd: +totalGstUsd.toFixed(4),
      slippageUsd: +totalSlippageUsd.toFixed(4),
      netPnlUsd: +totalNetPnlUsd.toFixed(4),
      netPnlInr: +netPnlInr.toFixed(2),
      rMultiple,
      exitReason,
      grade: openTrade.grade,
    });

    openTrade = null;
  };

  for (let i = 0; i < candles.length; i += 1) {
    const bar = candles[i];
    const dayKey = new Date(bar.time * 1000).toISOString().slice(0, 10);
    const dayCount = tradesPerUtcDay.get(dayKey) || 0;

    // 1. Check resting post_only limit order fill or expiration ($50 MTF Maker Pullback)
    if (!openTrade && pendingLimit) {
      if (i > pendingLimit.expiresAtIdx || dayCount >= MAX_TRADES_PER_UTC_DAY || i < cooldownUntilIdx) {
        pendingLimit = null;
      } else {
        const touched =
          pendingLimit.side === 'LONG'
            ? bar.low <= pendingLimit.limitPrice && bar.high >= pendingLimit.limitPrice
            : bar.high >= pendingLimit.limitPrice && bar.low <= pendingLimit.limitPrice;
        if (touched) {
          const entryPrice = pendingLimit.limitPrice;
          const stopDist = Math.max(
            Math.abs(entryPrice - pendingLimit.stopLoss),
            entryPrice * (isBtc ? 0.0085 : 0.0055)
          );
          const { contracts, riskPerUnitWithFees } = computeFeeInclusiveContracts(
            entryPrice,
            stopDist,
            true,
            leverage
          );

          openTrade = {
            side: pendingLimit.side,
            executedStrategy: pendingLimit.executedStrategy,
            entryTime: bar.time,
            entryPrice,
            stopLoss: pendingLimit.stopLoss,
            initialStopLoss: pendingLimit.stopLoss,
            tp1Price: pendingLimit.tp1Price,
            tp2Price: pendingLimit.tp2Price,
            takeProfit: pendingLimit.takeProfit,
            beTriggerPrice: pendingLimit.beTriggerPrice,
            feeBePrice: pendingLimit.feeBePrice,
            movedToBe: false,
            tp1Booked: false,
            tp2Booked: false,
            emaTrailActive: false,
            trailWithEma21: false,
            partialBankPct: pendingLimit.partialBankPct,
            tp2BankPct: pendingLimit.tp2BankPct,
            remainingFraction: 1,
            partialGrossUsd: 0,
            partialFeeUsd: 0,
            partialGstUsd: 0,
            partialSlippageUsd: 0,
            partialNetUsd: 0,
            realizedExitNotionalWeighted: 0,
            contracts,
            riskPerUnitWithFees,
            isMakerEntry: true,
            grade: pendingLimit.grade,
          };
          tradesPerUtcDay.set(dayKey, dayCount + 1);
          pendingLimit = null;
        }
      }
    }

    // 2. Manage active trade conservatively
    if (openTrade) {
      // PURE SYMMETRIC $15 TARGET EXIT ENGINE (NO multi-stage partial TP ladder overrides):
      // Exit ONLY on 1.5x ATR hard protective SL OR closed 5m Opposite EMA 9/21 Crossover.
      if (openTrade.executedStrategy === 'EMA_9_21_MOMENTUM_5M') {
        if (openTrade.side === 'LONG') {
          if (bar.low <= openTrade.stopLoss) {
            closeOpenTrade(bar, openTrade.stopLoss, 'SL_HIT', false);
          } else if (
            i >= 1 &&
            bar.time > openTrade.entryTime &&
            ema9[i - 1] >= ema21[i - 1] &&
            ema9[i] < ema21[i]
          ) {
            const oppReason: BacktestTradeRecord['exitReason'] =
              bar.close > openTrade.entryPrice ? 'TP_HIT' : 'SL_HIT';
            closeOpenTrade(bar, bar.close, oppReason, false);
          }
        } else {
          if (bar.high >= openTrade.stopLoss) {
            closeOpenTrade(bar, openTrade.stopLoss, 'SL_HIT', false);
          } else if (
            i >= 1 &&
            bar.time > openTrade.entryTime &&
            ema9[i - 1] <= ema21[i - 1] &&
            ema9[i] > ema21[i]
          ) {
            const oppReason: BacktestTradeRecord['exitReason'] =
              bar.close < openTrade.entryPrice ? 'TP_HIT' : 'SL_HIT';
            closeOpenTrade(bar, bar.close, oppReason, false);
          }
        }
      } else {
        const trailEmaVal = openTrade.trailWithEma21 ? ema21[i] : ema9[i];

        if (openTrade.side === 'LONG') {
          if (bar.low <= openTrade.stopLoss) {
            const reason: BacktestTradeRecord['exitReason'] =
              openTrade.tp2Booked && openTrade.stopLoss >= openTrade.tp1Price
                ? 'TP_HIT'
                : openTrade.movedToBe
                ? 'BE_STOP'
                : 'SL_HIT';
            closeOpenTrade(bar, openTrade.stopLoss, reason, false);
            if (reason === 'SL_HIT') cooldownUntilIdx = i + POST_SL_COOLDOWN_BARS;
          } else if (!openTrade.uncappedRunner && bar.high >= openTrade.takeProfit) {
            // Fixed-target strategies: fill any unbooked TP1 (50%) and TP2 (30%) Maker legs before closing remainder at TP3
            if (!openTrade.tp1Booked && openTrade.partialBankPct > 0) {
              bookPartialLeg(openTrade.tp1Price, openTrade.partialBankPct);
              openTrade.tp1Booked = true;
              openTrade.movedToBe = true;
            }
            if (!openTrade.tp2Booked && openTrade.tp2BankPct > 0) {
              bookPartialLeg(openTrade.tp2Price, openTrade.tp2BankPct);
              openTrade.tp2Booked = true;
            }
            closeOpenTrade(bar, openTrade.takeProfit, 'TP_HIT', true);
            cooldownUntilIdx = i + 1;
          } else {
            // Step 01 BE Trigger (default 1.0R, testable at 1.2R / 1.5R): move SL to Fee-Buffered BE
            if (!openTrade.movedToBe && bar.high >= openTrade.beTriggerPrice) {
              openTrade.stopLoss = Math.max(openTrade.stopLoss, openTrade.feeBePrice);
              openTrade.movedToBe = true;
            }
            // TP1 (+1.5R): Close 50% (Maker) and ensure SL is at least Fee-Buffered Breakeven
            if (!openTrade.tp1Booked && bar.high >= openTrade.tp1Price) {
              bookPartialLeg(openTrade.tp1Price, openTrade.partialBankPct);
              openTrade.tp1Booked = true;
              openTrade.stopLoss = Math.max(openTrade.stopLoss, openTrade.feeBePrice);
              openTrade.movedToBe = true;
            }
            // TP2 (+2.5R): Close 30% (Maker), ratchet SL to TP1 (+1.5R), and trail remaining 20% strictly on 5m 9-EMA
            if (openTrade.tp1Booked && !openTrade.tp2Booked && bar.high >= openTrade.tp2Price) {
              bookPartialLeg(openTrade.tp2Price, openTrade.tp2BankPct);
              openTrade.tp2Booked = true;
              openTrade.stopLoss = Math.max(openTrade.stopLoss, openTrade.tp1Price);
              openTrade.emaTrailActive = true;
            }
            if (openTrade.emaTrailActive && trailEmaVal > openTrade.stopLoss) {
              const candidateTrail = trailEmaVal;
              if (candidateTrail > openTrade.stopLoss && candidateTrail < bar.close) {
                openTrade.stopLoss = candidateTrail;
              }
            }
          }
        } else {
          if (bar.high >= openTrade.stopLoss) {
            const reason: BacktestTradeRecord['exitReason'] =
              openTrade.tp2Booked && openTrade.stopLoss <= openTrade.tp1Price
                ? 'TP_HIT'
                : openTrade.movedToBe
                ? 'BE_STOP'
                : 'SL_HIT';
            closeOpenTrade(bar, openTrade.stopLoss, reason, false);
            if (reason === 'SL_HIT') cooldownUntilIdx = i + POST_SL_COOLDOWN_BARS;
          } else if (!openTrade.uncappedRunner && bar.low <= openTrade.takeProfit) {
            if (!openTrade.tp1Booked && openTrade.partialBankPct > 0) {
              bookPartialLeg(openTrade.tp1Price, openTrade.partialBankPct);
              openTrade.tp1Booked = true;
              openTrade.movedToBe = true;
            }
            if (!openTrade.tp2Booked && openTrade.tp2BankPct > 0) {
              bookPartialLeg(openTrade.tp2Price, openTrade.tp2BankPct);
              openTrade.tp2Booked = true;
            }
            closeOpenTrade(bar, openTrade.takeProfit, 'TP_HIT', true);
            cooldownUntilIdx = i + 1;
          } else {
            // Step 01 BE Trigger (default 1.0R, testable at 1.2R / 1.5R): move SL to Fee-Buffered BE
            if (!openTrade.movedToBe && bar.low <= openTrade.beTriggerPrice) {
              openTrade.stopLoss = Math.min(openTrade.stopLoss, openTrade.feeBePrice);
              openTrade.movedToBe = true;
            }
            // TP1 (+1.5R): Close 50% (Maker) and ensure SL is at least Fee-Buffered Breakeven
            if (!openTrade.tp1Booked && bar.low <= openTrade.tp1Price) {
              bookPartialLeg(openTrade.tp1Price, openTrade.partialBankPct);
              openTrade.tp1Booked = true;
              openTrade.stopLoss = Math.min(openTrade.stopLoss, openTrade.feeBePrice);
              openTrade.movedToBe = true;
            }
            // TP2 (+2.5R): Close 30% (Maker), ratchet SL to TP1 (+1.5R), and trail remaining 20% strictly on 5m 9-EMA
            if (openTrade.tp1Booked && !openTrade.tp2Booked && bar.low <= openTrade.tp2Price) {
              bookPartialLeg(openTrade.tp2Price, openTrade.tp2BankPct);
              openTrade.tp2Booked = true;
              openTrade.stopLoss = Math.min(openTrade.stopLoss, openTrade.tp1Price);
              openTrade.emaTrailActive = true;
            }
            if (openTrade.emaTrailActive && trailEmaVal < openTrade.stopLoss) {
              const candidateTrail = trailEmaVal;
              if (candidateTrail < openTrade.stopLoss && candidateTrail > bar.close) {
                openTrade.stopLoss = candidateTrail;
              }
            }
          }
        }
      }
    }

    // 3. Determine active strategy on this bar (dynamic AI Auto-Regime Router with 10% hysteresis or fixed mode)
    if (!openTrade && !pendingLimit && i >= 25 && i >= cooldownUntilIdx && i < candles.length - 1) {
      const adx5m = adx14[i] || 0;
      const adx15m = adx15mAtBar[i] || adx5m;
      const atr = Math.max(atr14[i] || bar.close * 0.002, bar.close * 0.001);
      const ema50_15m = ema50_15mAtBar[i] || bar.close;
      const pivCpr = dailyCpr.get(dayKey);
      const camPiv = dailyCamarillaByDay.get(dayKey);
      const cprWidthPct = pivCpr?.cprWidthPct ?? 0.42;

      // 1H EMA(50) Macro Trend Filter (strictly closed 1H bar to prevent falling-knife counter-trend trades)
      const long1hMacroOk = !has1hEma50AtBar[i] || close1hAtBar[i] > ema50_1hAtBar[i];
      const short1hMacroOk = !has1hEma50AtBar[i] || close1hAtBar[i] < ema50_1hAtBar[i];

      if (isAutoRegimeRouter) {
        const routerEval = evaluateAutoRegimeRouter({
          markPrice: bar.close,
          adx15m,
          adx5m,
          dailyCprWidthPct: cprWidthPct,
          cpr5mWidthPct: cprWidthPct,
          is15mMtfAligned: bar.close > ema50_15m || bar.close < ema50_15m,
          ema50_15m,
          sessionVwap: vwap[i] || bar.close,
          currentMode: currentRoutedStrategy,
        });
        if (routerEval.shouldSwitch) {
          currentRoutedStrategy = routerEval.recommendedMode;
        }
      } else {
        currentRoutedStrategy = fixedStrategy;
      }

      const activeEngine = currentRoutedStrategy;

      // ── ENGINE A: $15 Target · Pure Symmetric 5m EMA 9/21 Crossover (Narrow 5M CPR <0.25% · 1.0% Risk · 1.5x ATR Hard SL) ──
      if (activeEngine === 'EMA_9_21_MOMENTUM_5M') {
        const bullCrossNow = ema9[i - 1] <= ema21[i - 1] && ema9[i] > ema21[i];
        const bearCrossNow = ema9[i - 1] >= ema21[i - 1] && ema9[i] < ema21[i];

        // Narrow 5M CPR (< 0.25%) — NO 1H EMA50, NO ADX >= 22, NO Volume >= 1.3x blocks
        const rolling5mCprWidth = computeRolling5mCprWidthPct(candles, i + 1);
        const effective5mCprWidth = rolling5mCprWidth > 0 ? rolling5mCprWidth : cprWidthPct;
        const microNarrowCprOk =
          effective5mCprWidth > 0 && effective5mCprWidth < MICRO_15_RISK_RULES.max5mCprWidthPct;

        const longConfirmed = bullCrossNow && microNarrowCprOk;
        const shortConfirmed = bearCrossNow && microNarrowCprOk;

        if (longConfirmed || shortConfirmed) {
          const side: 'LONG' | 'SHORT' = longConfirmed ? 'LONG' : 'SHORT';
          const entryPrice = bar.close;
          const microProfile = STRATEGY_CONTEXT_PROFILES.EMA_9_21_MOMENTUM_5M;
          const slDist = Math.max(
            atr * microProfile.slAtrMultiplier, // 1.5x ATR hard protective SL
            entryPrice * microProfile.slFloorPct
          );
          const sign = side === 'LONG' ? 1 : -1;
          const stopLoss = entryPrice - sign * slDist;

          const { contracts, riskPerUnitWithFees } = computeFeeInclusiveContracts(
            entryPrice,
            slDist,
            true,
            Math.max(leverage, 25)
          );
          const tpRefPrice = entryPrice + sign * (slDist * TP3_R_MULTIPLE);
          // $15 Micro exits via Taker opposite EMA cross / SL; estimate expected reward at realistic 1.5R target
          const expectedMicroTargetPx = entryPrice + sign * (slDist * TP1_R_MULTIPLE);
          const feeGate = evaluateFeeEfficiencyGate({
            enabled: enableFeeEfficiencyGate,
            maxFeeRatio,
            entryPrice,
            targetExitPrice: expectedMicroTargetPx,
            contracts,
            contractValue: contractVal,
            entryFeeRate: makerFeeRate,
            exitFeeRate: takerFeeRate,
            gstRate,
            slippageRate,
            includeEntrySlippage: false,
            includeExitSlippage: true,
          });

          if (feeGate.skipped) {
            skippedTrades.push({
              id: `skip-${skippedTrades.length + 1}-${bar.time}`,
              time: bar.time,
              timeIso: new Date(bar.time * 1000).toISOString(),
              symbol,
              side,
              strategyMode: 'EMA_9_21_MOMENTUM_5M',
              executedStrategyLabel: getStrategyDisplayLabel('EMA_9_21_MOMENTUM_5M'),
              reason: 'SKIPPED_HIGH_FEE_DRAG',
              entryPrice: +entryPrice.toFixed(entryPrice >= 100 ? 2 : 4),
              stopLoss: +stopLoss.toFixed(stopLoss >= 100 ? 2 : 4),
              takeProfit: +expectedMicroTargetPx.toFixed(expectedMicroTargetPx >= 100 ? 2 : 4),
              contracts,
              expectedGrossRewardUsd: feeGate.expectedGrossRewardUsd,
              estimatedEntryFeeUsd: feeGate.estimatedEntryFeeUsd,
              estimatedExitFeeUsd: feeGate.estimatedExitFeeUsd,
              estimatedGstUsd: feeGate.estimatedGstUsd,
              estimatedSlippageUsd: feeGate.estimatedSlippageUsd,
              roundTripCostUsd: feeGate.roundTripCostUsd,
              feeRatio: feeGate.feeRatio,
              feeRatioPct: feeGate.feeRatioPct,
              maxFeeRatio,
            });
          } else {
            openTrade = {
              side,
              executedStrategy: 'EMA_9_21_MOMENTUM_5M',
              entryTime: bar.time,
              entryPrice,
              stopLoss,
              initialStopLoss: stopLoss,
              tp1Price: entryPrice + sign * (slDist * TP1_R_MULTIPLE),
              tp2Price: entryPrice + sign * (slDist * TP2_R_MULTIPLE),
              takeProfit: tpRefPrice,
              beTriggerPrice: entryPrice + sign * (slDist * beTriggerR),
              feeBePrice: entryPrice * (1 + sign * FEE_ADJUSTED_BE_BUFFER),
              movedToBe: false,
              tp1Booked: false,
              tp2Booked: false,
              emaTrailActive: false,
              trailWithEma21: false,
              uncappedRunner: true,
              partialBankPct: 0, // Pure symmetric opposite-cross exit — zero partial TP overrides
              tp2BankPct: 0,
              remainingFraction: 1,
              partialGrossUsd: 0,
              partialFeeUsd: 0,
              partialGstUsd: 0,
              partialSlippageUsd: 0,
              partialNetUsd: 0,
              realizedExitNotionalWeighted: 0,
              contracts,
              riskPerUnitWithFees,
              isMakerEntry: true,
              grade: 'A',
            };
            tradesPerUtcDay.set(dayKey, dayCount + 1);
          }
        }
      }

      // ── ENGINE B-PA: $25 PA SNIPER — Pure Price Action (Zero Indicators, Causal Closed-Bar Slice) ──
      else if (activeEngine === 'PA_SNIPER_25' && dayCount < MAX_TRADES_PER_UTC_DAY) {
        const closed15Slice = candles15m.filter((c) => c.time + 900 <= bar.time + 300).slice(-120);
        const closed1hSlice = candles1h.filter((c) => c.time + 3600 <= bar.time + 300).slice(-96);
        const closed4hSlice = candles4h.filter((c) => c.time + 14400 <= bar.time + 300).slice(-60);
        const closed5mSlice = candles.slice(Math.max(0, i + 1 - 160), i + 1);
        const paEval = evaluatePaSniper25({
          symbol,
          candles4h: closed4hSlice,
          candles1h: closed1hSlice,
          candles15m: closed15Slice,
          candles5m: closed5mSlice,
          liveMarkPrice: bar.close,
          excludeFormingBar: false,
          skipStalenessCheck: true,
          nowMs: bar.time * 1000,
        });
        if (
          paEval.verdict === 'QUALIFIED' &&
          (paEval.direction === 'LONG' || paEval.direction === 'SHORT') &&
          paEval.invalidationPrice > 0
        ) {
          const side = paEval.direction;
          const entryPrice = bar.close;
          const stopLoss = paEval.invalidationPrice;
          const effRiskDist = Math.max(Math.abs(entryPrice - stopLoss), entryPrice * 0.0015);
          const [paTp1R, paTp2R, paTp3R] = STRATEGY_CONTEXT_PROFILES.PA_SNIPER_25.tpRMultiples;
          const sign = side === 'LONG' ? 1 : -1;
          const tp1Price = entryPrice + sign * (effRiskDist * paTp1R);
          const tp2Price = entryPrice + sign * (effRiskDist * paTp2R);
          const tp3Price = entryPrice + sign * (effRiskDist * paTp3R);
          const feeBePrice =
            side === 'LONG'
              ? entryPrice * (1 + FEE_ADJUSTED_BE_BUFFER)
              : entryPrice * (1 - FEE_ADJUSTED_BE_BUFFER);
          const { contracts, riskPerUnitWithFees } = computeFeeInclusiveContracts(
            entryPrice,
            effRiskDist,
            true,
            Math.max(leverage, 15)
          );
          const blendedTargetPx = 0.5 * tp1Price + 0.25 * tp2Price + 0.25 * tp3Price;
          const feeGate = evaluateFeeEfficiencyGate({
            enabled: enableFeeEfficiencyGate,
            maxFeeRatio,
            entryPrice,
            targetExitPrice: blendedTargetPx,
            contracts,
            contractValue: contractVal,
            entryFeeRate: makerFeeRate,
            exitFeeRate: makerFeeRate,
            gstRate,
            slippageRate,
            includeEntrySlippage: false,
            includeExitSlippage: false,
          });
          if (feeGate.skipped) {
            skippedTrades.push({
              id: `skip-${skippedTrades.length + 1}-${bar.time}`,
              time: bar.time,
              timeIso: new Date(bar.time * 1000).toISOString(),
              symbol,
              side,
              strategyMode: 'PA_SNIPER_25',
              executedStrategyLabel: getStrategyDisplayLabel('PA_SNIPER_25'),
              reason: 'SKIPPED_HIGH_FEE_DRAG',
              entryPrice: +entryPrice.toFixed(entryPrice >= 100 ? 2 : 4),
              stopLoss: +stopLoss.toFixed(stopLoss >= 100 ? 2 : 4),
              takeProfit: +tp3Price.toFixed(tp3Price >= 100 ? 2 : 4),
              contracts,
              expectedGrossRewardUsd: feeGate.expectedGrossRewardUsd,
              estimatedEntryFeeUsd: feeGate.estimatedEntryFeeUsd,
              estimatedExitFeeUsd: feeGate.estimatedExitFeeUsd,
              estimatedGstUsd: feeGate.estimatedGstUsd,
              estimatedSlippageUsd: feeGate.estimatedSlippageUsd,
              roundTripCostUsd: feeGate.roundTripCostUsd,
              feeRatio: feeGate.feeRatio,
              feeRatioPct: feeGate.feeRatioPct,
              maxFeeRatio,
            });
          } else {
            openTrade = {
              side,
              executedStrategy: 'PA_SNIPER_25',
              entryTime: bar.time,
              entryPrice,
              stopLoss,
              initialStopLoss: stopLoss,
              tp1Price,
              tp2Price,
              takeProfit: tp3Price,
              beTriggerPrice: entryPrice + sign * (effRiskDist * beTriggerR),
              feeBePrice,
              movedToBe: false,
              tp1Booked: false,
              tp2Booked: false,
              emaTrailActive: false,
              trailWithEma21: true,
              partialBankPct: 0.5,
              tp2BankPct: 0.25,
              remainingFraction: 1,
              partialGrossUsd: 0,
              partialFeeUsd: 0,
              partialGstUsd: 0,
              partialSlippageUsd: 0,
              partialNetUsd: 0,
              realizedExitNotionalWeighted: 0,
              contracts,
              riskPerUnitWithFees,
              isMakerEntry: true,
              grade: paEval.score.tier === 'HIGH_QUALITY' ? 'A+' : 'A',
            };
            tradesPerUtcDay.set(dayKey, dayCount + 1);
          }
        }
      }

      // ── ENGINE B: $25 Target · Camarilla Snapback (Strictly Low-Vol Range ADX < 18 + 1H EMA50 LONG Filter) ──
      else if (activeEngine === 'CAMARILLA_SNAPBACK_25' && camPiv && dayCount < MAX_TRADES_PER_UTC_DAY) {
        const prevBar = candles[i - 1];
        const rsi = rsi14[i] ?? 50;
        const effectiveAdxForCam = adx15m > 0 ? adx15m : adx5m;
        const isStrictRangeUnder18 = effectiveAdxForCam > 0 && effectiveAdxForCam < 18;

        if (isStrictRangeUnder18) {
          const nearOversoldPivot =
            bar.low <= camPiv.l3 * 1.0015 ||
            bar.low <= camPiv.l4 * 1.002 ||
            bar.low <= camPiv.pdl * 1.0015;
          const nearOverboughtPivot =
            bar.high >= camPiv.h3 * 0.9985 ||
            bar.high >= camPiv.h4 * 0.998 ||
            bar.high >= camPiv.pdh * 0.9985;

          const candleRange = Math.max(bar.high - bar.low, bar.close * 0.0005);
          const lowerWick = Math.min(bar.open, bar.close) - bar.low;
          const upperWick = bar.high - Math.max(bar.open, bar.close);
          const bullPinOrEng =
            (bar.close > bar.open && lowerWick / candleRange >= 0.35) ||
            (bar.close > bar.open && prevBar.close < prevBar.open && bar.close >= prevBar.open);
          const bearPinOrEng =
            (bar.close < bar.open && upperWick / candleRange >= 0.35) ||
            (bar.close < bar.open && prevBar.close > prevBar.open && bar.close <= prevBar.open);

          const camEma9DistAtr = atr > 0 ? Math.abs(bar.close - ema9[i]) / atr : 0;
          const camStretchOk = camEma9DistAtr <= CAMARILLA_SNAPBACK_PARAMS.stretchAtrMax;

          // Hard 1H EMA50 Bearish Filter: block counter-trend falling-knife LONGs; allow SHORT fades
          const longSnapback =
            long1hMacroOk &&
            nearOversoldPivot &&
            rsi <= CAMARILLA_SNAPBACK_PARAMS.rsiLongMax &&
            bullPinOrEng &&
            camStretchOk;
          const shortSnapback =
            nearOverboughtPivot &&
            rsi >= CAMARILLA_SNAPBACK_PARAMS.rsiShortMin &&
            bearPinOrEng &&
            camStretchOk;

          if (longSnapback || shortSnapback) {
            const side: 'LONG' | 'SHORT' = longSnapback ? 'LONG' : 'SHORT';
            const entryPrice = bar.close;
            const slDist = Math.max(
              CAMARILLA_SNAPBACK_PARAMS.slAtrMult * atr,
              entryPrice * CAMARILLA_SNAPBACK_PARAMS.slFloorPct
            );
            const stopLoss =
              side === 'LONG'
                ? Math.min(bar.low - slDist, entryPrice - slDist * 1.2)
                : Math.max(bar.high + slDist, entryPrice + slDist * 1.2);
            const effRiskDist = Math.max(Math.abs(entryPrice - stopLoss), slDist);

            // Camarilla Profit Ladder: TP1 at VWAP/EMA21 (>=1.0R), TP2 at Central Pivot P (>=1.5R), TP3 (2.25R)
            const [camTp1R, camTp2R, camTp3R] = STRATEGY_CONTEXT_PROFILES.CAMARILLA_SNAPBACK_25.tpRMultiples;
            const sign = side === 'LONG' ? 1 : -1;
            const vwapRef = vwap[i] || ema21[i] || entryPrice;
            const tp1Price =
              side === 'LONG'
                ? Math.max(entryPrice + effRiskDist * camTp1R, vwapRef)
                : Math.min(entryPrice - effRiskDist * camTp1R, vwapRef);
            const tp2Price =
              side === 'LONG'
                ? Math.max(tp1Price + effRiskDist * 0.5, camPiv.pivot || entryPrice + effRiskDist * camTp2R)
                : Math.min(tp1Price - effRiskDist * 0.5, camPiv.pivot || entryPrice - effRiskDist * camTp2R);
            const tp3Price = entryPrice + sign * (effRiskDist * camTp3R);
            const feeBePrice =
              side === 'LONG'
                ? entryPrice * (1 + FEE_ADJUSTED_BE_BUFFER)
                : entryPrice * (1 - FEE_ADJUSTED_BE_BUFFER);

            const { contracts, riskPerUnitWithFees } = computeFeeInclusiveContracts(
              entryPrice,
              effRiskDist,
              true,
              Math.max(leverage, 15)
            );
            const blendedTargetPx = 0.5 * tp1Price + 0.25 * tp2Price + 0.25 * tp3Price;
            const feeGate = evaluateFeeEfficiencyGate({
              enabled: enableFeeEfficiencyGate,
              maxFeeRatio,
              entryPrice,
              targetExitPrice: blendedTargetPx,
              contracts,
              contractValue: contractVal,
              entryFeeRate: makerFeeRate,
              exitFeeRate: makerFeeRate,
              gstRate,
              slippageRate,
              includeEntrySlippage: false,
              includeExitSlippage: false,
            });
            if (feeGate.skipped) {
              skippedTrades.push({
                id: `skip-${skippedTrades.length + 1}-${bar.time}`,
                time: bar.time,
                timeIso: new Date(bar.time * 1000).toISOString(),
                symbol,
                side,
                strategyMode: 'CAMARILLA_SNAPBACK_25',
                executedStrategyLabel: getStrategyDisplayLabel('CAMARILLA_SNAPBACK_25'),
                reason: 'SKIPPED_HIGH_FEE_DRAG',
                entryPrice: +entryPrice.toFixed(entryPrice >= 100 ? 2 : 4),
                stopLoss: +stopLoss.toFixed(stopLoss >= 100 ? 2 : 4),
                takeProfit: +tp3Price.toFixed(tp3Price >= 100 ? 2 : 4),
                contracts,
                expectedGrossRewardUsd: feeGate.expectedGrossRewardUsd,
                estimatedEntryFeeUsd: feeGate.estimatedEntryFeeUsd,
                estimatedExitFeeUsd: feeGate.estimatedExitFeeUsd,
                estimatedGstUsd: feeGate.estimatedGstUsd,
                estimatedSlippageUsd: feeGate.estimatedSlippageUsd,
                roundTripCostUsd: feeGate.roundTripCostUsd,
                feeRatio: feeGate.feeRatio,
                feeRatioPct: feeGate.feeRatioPct,
                maxFeeRatio,
              });
            } else {
              openTrade = {
                side,
                executedStrategy: 'CAMARILLA_SNAPBACK_25',
                entryTime: bar.time,
                entryPrice,
                stopLoss,
                initialStopLoss: stopLoss,
                tp1Price,
                tp2Price,
                takeProfit: tp3Price,
                beTriggerPrice: entryPrice + sign * (effRiskDist * beTriggerR),
                feeBePrice,
                movedToBe: false,
                tp1Booked: false,
                tp2Booked: false,
                emaTrailActive: false,
                trailWithEma21: true,
                partialBankPct: 0.5,
                tp2BankPct: 0.25,
                remainingFraction: 1,
                partialGrossUsd: 0,
                partialFeeUsd: 0,
                partialGstUsd: 0,
                partialSlippageUsd: 0,
                partialNetUsd: 0,
                realizedExitNotionalWeighted: 0,
                contracts,
                riskPerUnitWithFees,
                isMakerEntry: true,
                grade: rsi <= 28 || rsi >= 72 ? 'A+' : 'A',
              };
              tradesPerUtcDay.set(dayKey, dayCount + 1);
            }
          }
        }
      }

      // ── ENGINE C: $50 Target · 15m MTF Pullback (+ 1H EMA50 Macro Trend Filter) ──
      else if (
        activeEngine === 'UNIFIED_MTF_PULLBACK' &&
        i >= 50 &&
        i < candles.length - 2 &&
        dayCount < MAX_TRADES_PER_UTC_DAY
      ) {
        const atrPct = bar.close > 0 ? (atr / bar.close) * 100 : 0;
        if (adx15m >= 22 && atrPct >= 0.25) {
          const windowCandles = candles.slice(Math.max(0, i - 240), i + 1);
          const router = evaluateUnifiedRegimeRouter({
            symbol,
            markPrice: bar.close,
            candles15m: windowCandles,
            dailyCprWidthPct: pivCpr?.cprWidthPct,
            dailyCprPercentile: pivCpr?.cprPercentile,
          });

          // Isolated $50 MTF Swing SL: 1.5x ATR (0.45% floor) + <= 1.0x ATR Anti-Exhaustion
          const mtfProfile = STRATEGY_CONTEXT_PROFILES.UNIFIED_MTF_PULLBACK;
          const minStopDist = Math.max(atr * mtfProfile.slAtrMultiplier, bar.close * mtfProfile.slFloorPct);
          const mtfEma9DistAtr = atr > 0 ? Math.abs(bar.close - ema9[i]) / atr : 0;
          const mtfAntiExhaustionOk = mtfEma9DistAtr <= mtfProfile.antiExhaustionAtrLimit.strongTrend;
          const recentWindow = candles.slice(Math.max(0, i - 5), i + 1);
          const swingLow = Math.min(...recentWindow.map((c) => c.low));
          const swingHigh = Math.max(...recentWindow.map((c) => c.high));

          const bullAligned = bar.close > ema50_15m && bar.close > vwap[i] && ema9[i] >= ema21[i] * 0.999;
          const bearAligned = bar.close < ema50_15m && bar.close < vwap[i] && ema9[i] <= ema21[i] * 1.001;

          // 1H EMA50 Macro Trend Filter: strictly require 1H Close > 1H EMA50 for LONG and < for SHORT
          const wantLong = mtfAntiExhaustionOk && long1hMacroOk && ((!router.isNoTrade && router.direction === 'LONG') || bullAligned);
          const wantShort = mtfAntiExhaustionOk && short1hMacroOk && ((!router.isNoTrade && router.direction === 'SHORT') || bearAligned);

          if (wantLong && rsi14[i] >= 48 && rsi14[i] <= 72) {
            const limitPx =
              router.pullbackEntryZone > 0
                ? router.pullbackEntryZone
                : Math.min(bar.close, (ema9[i] + ema21[i]) / 2);
            const sl = Math.min(limitPx - minStopDist, swingLow - atr * 0.2);
            const rDist = Math.max(limitPx - sl, minStopDist);
            const tp1Price = limitPx + rDist * TP1_R_MULTIPLE;
            const tp2Price = limitPx + rDist * TP2_R_MULTIPLE;
            const tp3Price = limitPx + rDist * TP3_R_MULTIPLE;
            const blendedTargetPx = 0.5 * tp1Price + 0.25 * tp2Price + 0.25 * tp3Price;
            const { contracts: estContracts } = computeFeeInclusiveContracts(limitPx, rDist, true, leverage);
            const feeGate = evaluateFeeEfficiencyGate({
              enabled: enableFeeEfficiencyGate,
              maxFeeRatio,
              entryPrice: limitPx,
              targetExitPrice: blendedTargetPx,
              contracts: estContracts,
              contractValue: contractVal,
              entryFeeRate: makerFeeRate,
              exitFeeRate: makerFeeRate,
              gstRate,
              slippageRate,
              includeEntrySlippage: false,
              includeExitSlippage: false,
            });
            if (feeGate.skipped) {
              skippedTrades.push({
                id: `skip-${skippedTrades.length + 1}-${bar.time}`,
                time: bar.time,
                timeIso: new Date(bar.time * 1000).toISOString(),
                symbol,
                side: 'LONG',
                strategyMode: 'UNIFIED_MTF_PULLBACK',
                executedStrategyLabel: getStrategyDisplayLabel('UNIFIED_MTF_PULLBACK'),
                reason: 'SKIPPED_HIGH_FEE_DRAG',
                entryPrice: +limitPx.toFixed(limitPx >= 100 ? 2 : 4),
                stopLoss: +sl.toFixed(sl >= 100 ? 2 : 4),
                takeProfit: +tp3Price.toFixed(tp3Price >= 100 ? 2 : 4),
                contracts: estContracts,
                expectedGrossRewardUsd: feeGate.expectedGrossRewardUsd,
                estimatedEntryFeeUsd: feeGate.estimatedEntryFeeUsd,
                estimatedExitFeeUsd: feeGate.estimatedExitFeeUsd,
                estimatedGstUsd: feeGate.estimatedGstUsd,
                estimatedSlippageUsd: feeGate.estimatedSlippageUsd,
                roundTripCostUsd: feeGate.roundTripCostUsd,
                feeRatio: feeGate.feeRatio,
                feeRatioPct: feeGate.feeRatioPct,
                maxFeeRatio,
              });
            } else {
              pendingLimit = {
                side: 'LONG',
                limitPrice: limitPx,
                stopLoss: sl,
                tp1Price,
                tp2Price,
                takeProfit: tp3Price,
                beTriggerPrice: limitPx + rDist * beTriggerR,
                feeBePrice: limitPx * (1 + FEE_ADJUSTED_BE_BUFFER),
                partialBankPct: 0.5,
                tp2BankPct: 0.25,
                expiresAtIdx: i + PENDING_LIMIT_TTL_BARS,
                grade: adx15m >= 28 ? 'A+' : 'A',
                executedStrategy: 'UNIFIED_MTF_PULLBACK',
              };
            }
          } else if (wantShort && rsi14[i] <= 52 && rsi14[i] >= 28) {
            const limitPx =
              router.pullbackEntryZone > 0
                ? router.pullbackEntryZone
                : Math.max(bar.close, (ema9[i] + ema21[i]) / 2);
            const sl = Math.max(limitPx + minStopDist, swingHigh + atr * 0.2);
            const rDist = Math.max(sl - limitPx, minStopDist);
            const tp1Price = limitPx - rDist * TP1_R_MULTIPLE;
            const tp2Price = limitPx - rDist * TP2_R_MULTIPLE;
            const tp3Price = limitPx - rDist * TP3_R_MULTIPLE;
            const blendedTargetPx = 0.5 * tp1Price + 0.25 * tp2Price + 0.25 * tp3Price;
            const { contracts: estContracts } = computeFeeInclusiveContracts(limitPx, rDist, true, leverage);
            const feeGate = evaluateFeeEfficiencyGate({
              enabled: enableFeeEfficiencyGate,
              maxFeeRatio,
              entryPrice: limitPx,
              targetExitPrice: blendedTargetPx,
              contracts: estContracts,
              contractValue: contractVal,
              entryFeeRate: makerFeeRate,
              exitFeeRate: makerFeeRate,
              gstRate,
              slippageRate,
              includeEntrySlippage: false,
              includeExitSlippage: false,
            });
            if (feeGate.skipped) {
              skippedTrades.push({
                id: `skip-${skippedTrades.length + 1}-${bar.time}`,
                time: bar.time,
                timeIso: new Date(bar.time * 1000).toISOString(),
                symbol,
                side: 'SHORT',
                strategyMode: 'UNIFIED_MTF_PULLBACK',
                executedStrategyLabel: getStrategyDisplayLabel('UNIFIED_MTF_PULLBACK'),
                reason: 'SKIPPED_HIGH_FEE_DRAG',
                entryPrice: +limitPx.toFixed(limitPx >= 100 ? 2 : 4),
                stopLoss: +sl.toFixed(sl >= 100 ? 2 : 4),
                takeProfit: +tp3Price.toFixed(tp3Price >= 100 ? 2 : 4),
                contracts: estContracts,
                expectedGrossRewardUsd: feeGate.expectedGrossRewardUsd,
                estimatedEntryFeeUsd: feeGate.estimatedEntryFeeUsd,
                estimatedExitFeeUsd: feeGate.estimatedExitFeeUsd,
                estimatedGstUsd: feeGate.estimatedGstUsd,
                estimatedSlippageUsd: feeGate.estimatedSlippageUsd,
                roundTripCostUsd: feeGate.roundTripCostUsd,
                feeRatio: feeGate.feeRatio,
                feeRatioPct: feeGate.feeRatioPct,
                maxFeeRatio,
              });
            } else {
              pendingLimit = {
                side: 'SHORT',
                limitPrice: limitPx,
                stopLoss: sl,
                tp1Price,
                tp2Price,
                takeProfit: tp3Price,
                beTriggerPrice: limitPx - rDist * beTriggerR,
                feeBePrice: limitPx * (1 - FEE_ADJUSTED_BE_BUFFER),
                partialBankPct: 0.5,
                tp2BankPct: 0.25,
                expiresAtIdx: i + PENDING_LIMIT_TTL_BARS,
                grade: adx15m >= 28 ? 'A+' : 'A',
                executedStrategy: 'UNIFIED_MTF_PULLBACK',
              };
            }
          }
        }
      }
    }

    const ddPctNow = peakEquity > 0 ? Math.max(0, ((peakEquity - equity) / peakEquity) * 100) : 0;
    dailyEndEquity.set(dayKey, equity);
    rawEquityCurve.push({
      time: bar.time,
      timestampIso: new Date(bar.time * 1000).toISOString(),
      equityUsd: +equity.toFixed(2),
      cumulativePnlUsd: +(equity - initialCapitalUsd).toFixed(2),
      drawdownPct: +ddPctNow.toFixed(2),
    });
  }

  if (openTrade) {
    closeOpenTrade(candles[candles.length - 1], candles[candles.length - 1].close, 'END_OF_RANGE', false);
    const lastBar = candles[candles.length - 1];
    const ddPctNow = peakEquity > 0 ? Math.max(0, ((peakEquity - equity) / peakEquity) * 100) : 0;
    rawEquityCurve[rawEquityCurve.length - 1] = {
      time: lastBar.time,
      timestampIso: new Date(lastBar.time * 1000).toISOString(),
      equityUsd: +equity.toFixed(2),
      cumulativePnlUsd: +(equity - initialCapitalUsd).toFixed(2),
      drawdownPct: +ddPctNow.toFixed(2),
    };
  }

  const equityCurve: BacktestEquityPoint[] = [];
  if (rawEquityCurve.length <= 180) {
    equityCurve.push(...rawEquityCurve);
  } else {
    const stride = (rawEquityCurve.length - 1) / 179;
    for (let k = 0; k < 180; k += 1) {
      equityCurve.push(rawEquityCurve[Math.round(k * stride)]);
    }
  }

  const winsList = trades.filter((t) => t.netPnlUsd > 0);
  const lossesList = trades.filter((t) => t.netPnlUsd <= 0);
  const totalTrades = trades.length;
  const wins = winsList.length;
  const losses = lossesList.length;
  const winRatePct = totalTrades > 0 ? +((wins / totalTrades) * 100).toFixed(1) : 0;
  const grossWinUsd = winsList.reduce((acc, t) => acc + t.netPnlUsd, 0);
  const grossLossAbsUsd = Math.abs(lossesList.reduce((acc, t) => acc + t.netPnlUsd, 0));
  const profitFactor =
    grossLossAbsUsd > 0 ? +(grossWinUsd / grossLossAbsUsd).toFixed(2) : grossWinUsd > 0 ? 9.99 : 0;

  const totalFeesUsd = +trades.reduce((acc, t) => acc + t.feeUsd, 0).toFixed(4);
  const totalGstUsd = +trades.reduce((acc, t) => acc + t.gstUsd, 0).toFixed(4);
  const totalSlippageUsd = +trades.reduce((acc, t) => acc + t.slippageUsd, 0).toFixed(4);
  const grossProfitUsd = +trades.reduce((acc, t) => acc + t.grossPnlUsd, 0).toFixed(2);
  const totalDragUsd = +(totalFeesUsd + totalGstUsd + totalSlippageUsd).toFixed(2);
  const feeDragPct =
    grossProfitUsd > 0
      ? +((totalDragUsd / grossProfitUsd) * 100).toFixed(1)
      : totalDragUsd > 0
      ? 999.9
      : 0;
  const avgR =
    totalTrades > 0
      ? +(trades.reduce((acc, t) => acc + t.rMultiple, 0) / totalTrades).toFixed(2)
      : 0;
  const beStopCount = trades.filter((t) => t.exitReason === 'BE_STOP').length;
  const slHitCount = trades.filter((t) => t.exitReason === 'SL_HIT').length;
  const tpHitCount = trades.filter((t) => t.exitReason === 'TP_HIT').length;
  const netProfitUsd = +(equity - initialCapitalUsd).toFixed(2);
  const netProfitInr = +(netProfitUsd * usdInrRate).toFixed(2);
  const returnPct = +((netProfitUsd / initialCapitalUsd) * 100).toFixed(2);
  const avgWinUsd = wins > 0 ? +(grossWinUsd / wins).toFixed(2) : 0;
  const avgLossUsd = losses > 0 ? +(-grossLossAbsUsd / losses).toFixed(2) : 0;
  const expectancyUsd = totalTrades > 0 ? +(netProfitUsd / totalTrades).toFixed(2) : 0;

  const dailyEquities = Array.from(dailyEndEquity.values());
  const dailyReturns: number[] = [];
  for (let d = 1; d < dailyEquities.length; d += 1) {
    if (dailyEquities[d - 1] > 0) {
      dailyReturns.push((dailyEquities[d] - dailyEquities[d - 1]) / dailyEquities[d - 1]);
    }
  }
  let sharpeRatio = 0;
  if (dailyReturns.length >= 2) {
    const mean = dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length;
    const variance =
      dailyReturns.reduce((acc, r) => acc + (r - mean) ** 2, 0) / (dailyReturns.length - 1);
    const std = Math.sqrt(variance);
    sharpeRatio = std > 1e-8 ? +((mean / std) * Math.sqrt(365)).toFixed(2) : 0;
  }

  return {
    symbol,
    timeframe: params.timeframe,
    days: params.days,
    strategyMode: params.strategyMode,
    candlesCount: candles.length,
    startIso: new Date(candles[0].time * 1000).toISOString(),
    endIso: new Date(candles[candles.length - 1].time * 1000).toISOString(),
    initialCapitalUsd,
    finalEquityUsd: +equity.toFixed(2),
    netProfitUsd,
    netProfitInr,
    returnPct,
    grossProfitUsd,
    totalDragUsd,
    feeDragPct,
    totalTrades,
    wins,
    losses,
    winRatePct,
    profitFactor,
    avgR,
    beStopCount,
    slHitCount,
    tpHitCount,
    maxDrawdownPct: +maxDrawdownPct.toFixed(2),
    maxDrawdownUsd: +maxDrawdownUsd.toFixed(2),
    sharpeRatio,
    totalFeesUsd,
    totalGstUsd,
    totalSlippageUsd,
    avgWinUsd,
    avgLossUsd,
    expectancyUsd,
    beTriggerR,
    feeEfficiencyGate: {
      enabled: enableFeeEfficiencyGate,
      maxFeeRatio,
      skippedCount: skippedTrades.length,
    },
    skippedHighFeeCount: skippedTrades.length,
    skippedTrades,
    usdInrRate,
    equityCurve,
    trades,
  };
}

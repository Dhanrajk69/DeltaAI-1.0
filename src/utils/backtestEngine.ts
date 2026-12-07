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
  BacktestTradeRecord,
  HistoricalBacktestStrategyMode,
  HistoricalBacktestSummary,
  HistoricalResolution,
} from '../server/historicalBacktestEngine.ts';

export const DELTA_MAKER_FEE_RATE = 0.0002; // 0.02% post_only maker fee (0.0236% incl. 18% GST)
export const DELTA_TAKER_FEE_RATE_UNIFIED = 0.00059; // 0.059% taker fee
export const DELTA_GST_RATE_UNIFIED = 0.18; // 18% GST on trading fees
export const FEE_ADJUSTED_BE_BUFFER = 0.0015; // Entry ± 0.15% fee+GST buffer
export const EMA921_BE_OFFSET_USD_BTC = 35; // Entry ± $35 fee+GST breakeven on BTC
export const EMA921_PARTIAL_PTS_BTC = 100; // +100 pts (~1.1R) 60% partial bank on BTC
export const EMA921_RUNNER_PTS_BTC = 220; // +220 pts (2.5R) 40% runner target on BTC
export const MAX_TRADES_PER_UTC_DAY = 3;
export const POST_SL_COOLDOWN_BARS = 2; // 30 minutes (2 x 15m bars)
export const PENDING_LIMIT_TTL_BARS = 2; // 10 minutes (2 x 5m candles)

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
  | 'CAMARILLA_SNAPBACK_25'
  | 'EMA_9_21_MOMENTUM_5M';

function getStrategyDisplayLabel(
  mode: ActiveSingleStrategy
): '$50 Target · 15m MTF' | '$25 Target · Camarilla' | '$15 Target · 5m EMA' {
  if (mode === 'CAMARILLA_SNAPBACK_25') return '$25 Target · Camarilla';
  if (mode === 'EMA_9_21_MOMENTUM_5M') return '$15 Target · 5m EMA';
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

  const isAutoRegimeRouter = params.strategyMode === 'AI_AUTO_REGIME_ROUTER';
  const fixedStrategy: ActiveSingleStrategy =
    params.strategyMode === 'EMA_9_21_MOMENTUM_5M'
      ? 'EMA_9_21_MOMENTUM_5M'
      : params.strategyMode === 'CAMARILLA_SNAPBACK_25' ||
        params.strategyMode === 'CAMARILLA_CPR_SNIPER'
      ? 'CAMARILLA_SNAPBACK_25'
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
      usdInrRate,
      note: 'Insufficient historical OHLCV candles returned for this range.',
      equityCurve: [],
      trades: [],
    };
  }

  const closes = candles.map((c) => c.close);
  const ema9 = computeEmaSeries(closes, 9);
  const ema20 = computeEmaSeries(closes, 20);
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
    takeProfit: number;
    tp1Price: number;
    feeBePrice: number;
    partialBankPct: number;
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
    takeProfit: number;
    tp1Price: number;
    beTriggerPrice: number;
    feeBePrice: number;
    movedToBe: boolean;
    partialBooked: boolean;
    emaTrailActive: boolean;
    trailWithEma21: boolean;
    partialBankPct: number;
    remainingFraction: number;
    partialGrossUsd: number;
    partialFeeUsd: number;
    partialGstUsd: number;
    partialSlippageUsd: number;
    partialNetUsd: number;
    contracts: number;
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
  const rawEquityCurve: BacktestEquityPoint[] = [];
  const dailyEndEquity = new Map<string, number>();

  const bookPartialBank = (exitPrice: number) => {
    if (!openTrade || openTrade.partialBankPct <= 0 || openTrade.partialBooked) return;
    const bankFraction = openTrade.partialBankPct;
    const totalCoinQty = openTrade.contracts * contractVal;
    const bankCoinQty = totalCoinQty * bankFraction;
    const bankEntryNotional = openTrade.entryPrice * bankCoinQty;
    const bankExitNotional = exitPrice * bankCoinQty;
    const grossPnlUsd =
      openTrade.side === 'LONG'
        ? (exitPrice - openTrade.entryPrice) * bankCoinQty
        : (openTrade.entryPrice - exitPrice) * bankCoinQty;
    const entryFeeRate = openTrade.isMakerEntry ? makerFeeRate : takerFeeRate;
    const feeUsd = bankEntryNotional * entryFeeRate + bankExitNotional * makerFeeRate;
    const gstUsd = feeUsd * gstRate;
    const netPnlUsd = grossPnlUsd - feeUsd - gstUsd;

    equity = Math.max(1, equity + netPnlUsd);
    if (equity > peakEquity) peakEquity = equity;

    openTrade.partialGrossUsd += grossPnlUsd;
    openTrade.partialFeeUsd += feeUsd;
    openTrade.partialGstUsd += gstUsd;
    openTrade.partialNetUsd += netPnlUsd;
    openTrade.partialBooked = true;
    openTrade.remainingFraction = Math.max(0.1, +(1 - bankFraction).toFixed(2));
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
        exitPrice * remCoinQty +
        openTrade.tp1Price * totalCoinQty * (1 - openTrade.remainingFraction)) /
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

    const riskDist = Math.max(
      Math.abs(openTrade.entryPrice - openTrade.initialStopLoss),
      openTrade.entryPrice * 0.001
    );
    const riskDollars = Math.max(0.01, riskDist * totalCoinQty);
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
          const riskBudgetUsd = equity * (riskPerTradePct / 100);
          const stopDist = Math.max(
            Math.abs(entryPrice - pendingLimit.stopLoss),
            entryPrice * (isBtc ? 0.0085 : 0.0055)
          );
          const riskContracts = Math.floor(riskBudgetUsd / (stopDist * contractVal));
          const maxMarginContracts = Math.floor(
            (equity * 0.85 * leverage) / (entryPrice * contractVal)
          );
          const contracts = Math.max(1, Math.min(riskContracts, Math.max(1, maxMarginContracts)));
          const beTriggerPrice =
            pendingLimit.side === 'LONG'
              ? entryPrice + stopDist * 0.75
              : entryPrice - stopDist * 0.75;

          openTrade = {
            side: pendingLimit.side,
            executedStrategy: pendingLimit.executedStrategy,
            entryTime: bar.time,
            entryPrice,
            stopLoss: pendingLimit.stopLoss,
            initialStopLoss: pendingLimit.stopLoss,
            takeProfit: pendingLimit.takeProfit,
            tp1Price: pendingLimit.tp1Price,
            beTriggerPrice,
            feeBePrice: pendingLimit.feeBePrice,
            movedToBe: false,
            partialBooked: false,
            emaTrailActive: false,
            trailWithEma21: false,
            partialBankPct: pendingLimit.partialBankPct,
            remainingFraction: 1,
            partialGrossUsd: 0,
            partialFeeUsd: 0,
            partialGstUsd: 0,
            partialSlippageUsd: 0,
            partialNetUsd: 0,
            contracts,
            isMakerEntry: true,
            grade: pendingLimit.grade,
          };
          tradesPerUtcDay.set(dayKey, dayCount + 1);
          pendingLimit = null;
        }
      }
    }

    // 2. Manage active trade conservatively (check SL before TP)
    if (openTrade) {
      const riskDist = Math.abs(openTrade.entryPrice - openTrade.initialStopLoss);
      const trailEmaVal = openTrade.trailWithEma21 ? ema21[i] : ema9[i];

      if (openTrade.side === 'LONG') {
        if (bar.low <= openTrade.stopLoss) {
          const reason = openTrade.movedToBe ? 'BE_STOP' : 'SL_HIT';
          closeOpenTrade(bar, openTrade.stopLoss, reason, false);
          if (reason === 'SL_HIT') cooldownUntilIdx = i + POST_SL_COOLDOWN_BARS;
        } else if (bar.high >= openTrade.takeProfit) {
          if (openTrade.partialBankPct > 0 && !openTrade.partialBooked && bar.high >= openTrade.tp1Price) {
            bookPartialBank(openTrade.tp1Price);
            openTrade.movedToBe = true;
          }
          closeOpenTrade(bar, openTrade.takeProfit, 'TP_HIT', true);
          cooldownUntilIdx = i + 1;
        } else {
          // Stage 1: +0.75R BE ratchet (for $50 MTF) or TP1 hit
          if (!openTrade.movedToBe && riskDist > 0 && bar.high >= openTrade.beTriggerPrice) {
            openTrade.stopLoss = Math.max(openTrade.stopLoss, openTrade.feeBePrice);
            openTrade.movedToBe = true;
          }
          // Partial TP1 harvest
          if (!openTrade.partialBooked && openTrade.partialBankPct > 0 && bar.high >= openTrade.tp1Price) {
            bookPartialBank(openTrade.tp1Price);
            openTrade.stopLoss = Math.max(openTrade.stopLoss, openTrade.feeBePrice);
            openTrade.movedToBe = true;
            openTrade.emaTrailActive = true;
          } else if (openTrade.emaTrailActive && trailEmaVal > openTrade.stopLoss) {
            const candidateTrail = openTrade.trailWithEma21 ? trailEmaVal : trailEmaVal * 0.999;
            if (candidateTrail > openTrade.stopLoss && candidateTrail < bar.close) {
              openTrade.stopLoss = candidateTrail;
            }
          }
        }
      } else {
        if (bar.high >= openTrade.stopLoss) {
          const reason = openTrade.movedToBe ? 'BE_STOP' : 'SL_HIT';
          closeOpenTrade(bar, openTrade.stopLoss, reason, false);
          if (reason === 'SL_HIT') cooldownUntilIdx = i + POST_SL_COOLDOWN_BARS;
        } else if (bar.low <= openTrade.takeProfit) {
          if (openTrade.partialBankPct > 0 && !openTrade.partialBooked && bar.low <= openTrade.tp1Price) {
            bookPartialBank(openTrade.tp1Price);
            openTrade.movedToBe = true;
          }
          closeOpenTrade(bar, openTrade.takeProfit, 'TP_HIT', true);
          cooldownUntilIdx = i + 1;
        } else {
          if (!openTrade.movedToBe && riskDist > 0 && bar.low <= openTrade.beTriggerPrice) {
            openTrade.stopLoss = Math.min(openTrade.stopLoss, openTrade.feeBePrice);
            openTrade.movedToBe = true;
          }
          if (!openTrade.partialBooked && openTrade.partialBankPct > 0 && bar.low <= openTrade.tp1Price) {
            bookPartialBank(openTrade.tp1Price);
            openTrade.stopLoss = Math.min(openTrade.stopLoss, openTrade.feeBePrice);
            openTrade.movedToBe = true;
            openTrade.emaTrailActive = true;
          } else if (openTrade.emaTrailActive && trailEmaVal < openTrade.stopLoss) {
            const candidateTrail = openTrade.trailWithEma21 ? trailEmaVal : trailEmaVal * 1.001;
            if (candidateTrail < openTrade.stopLoss && candidateTrail > bar.close) {
              openTrade.stopLoss = candidateTrail;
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

      if (isAutoRegimeRouter) {
        const routerEval = evaluateAutoRegimeRouter({
          markPrice: bar.close,
          adx15m,
          adx5m,
          dailyCprWidthPct: cprWidthPct,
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

      // ── ENGINE A: $15 Target · 5m EMA 9/21 Cross ────────────────────────────
      if (activeEngine === 'EMA_9_21_MOMENTUM_5M') {
        const bullCross = ema9[i - 1] <= ema21[i - 1] && ema9[i] > ema21[i];
        const bearCross = ema9[i - 1] >= ema21[i - 1] && ema9[i] < ema21[i];
        const ema21Up = ema21[i] > ema21[i - 2];
        const ema21Down = ema21[i] < ema21[i - 2];

        // 1.3x volume confirmation (or pass if historical candle feed omits volume)
        const volWindow = candles.slice(Math.max(0, i - 20), i);
        const avgVol =
          volWindow.length > 0
            ? volWindow.reduce((s, c) => s + (c.volume || 0), 0) / volWindow.length
            : 0;
        const volOk = avgVol <= 0 || (bar.volume || 0) >= avgVol * 1.15;
        const cprOk = isAutoRegimeRouter ? cprWidthPct <= 0.55 : cprWidthPct <= 0.65;

        const longConfirmed =
          bullCross &&
          bar.close > bar.open &&
          ema21Up &&
          bar.close > vwap[i] &&
          bar.close > ema50_15m &&
          adx5m >= 20 &&
          volOk &&
          cprOk;

        const shortConfirmed =
          bearCross &&
          bar.close < bar.open &&
          ema21Down &&
          bar.close < vwap[i] &&
          bar.close < ema50_15m &&
          adx5m >= 20 &&
          volOk &&
          cprOk;

        if (longConfirmed || shortConfirmed) {
          const side: 'LONG' | 'SHORT' = longConfirmed ? 'LONG' : 'SHORT';
          const entryPrice = bar.close;
          const swingBars = candles.slice(Math.max(0, i - 3), i + 1);
          const swingLow = Math.min(...swingBars.map((c) => c.low));
          const swingHigh = Math.max(...swingBars.map((c) => c.high));

          const atrStopDist = isBtc
            ? Math.min(110, Math.max(85, atr * 1.2))
            : Math.max(atr * 1.2, entryPrice * 0.0012);
          const swingRoom = isBtc ? Math.min(15, atr * 0.15) : atr * 0.15;
          let stopLoss =
            side === 'LONG'
              ? Math.min(entryPrice - atrStopDist, swingLow - swingRoom)
              : Math.max(entryPrice + atrStopDist, swingHigh + swingRoom);
          if (isBtc) {
            const d = Math.abs(entryPrice - stopLoss);
            const swingDist =
              side === 'LONG' ? Math.abs(entryPrice - swingLow) : Math.abs(swingHigh - entryPrice);
            if (d > 115 && swingDist <= 105) {
              stopLoss = side === 'LONG' ? entryPrice - 110 : entryPrice + 110;
            } else if (d < 85) {
              stopLoss = side === 'LONG' ? entryPrice - 85 : entryPrice + 85;
            }
          }

          const slDist = Math.max(Math.abs(entryPrice - stopLoss), atrStopDist);
          const riskBudgetUsd = equity * (riskPerTradePct / 100);
          const riskContracts = Math.floor(riskBudgetUsd / (slDist * contractVal));
          const maxMarginContracts = Math.floor(
            (equity * 0.85 * Math.max(leverage, 25)) / (entryPrice * contractVal)
          );
          const contracts = Math.max(1, Math.min(riskContracts, Math.max(1, maxMarginContracts)));
          const tp1Dist = isBtc ? EMA921_PARTIAL_PTS_BTC : slDist * 1.15;
          const tp4Dist = isBtc ? EMA921_RUNNER_PTS_BTC : slDist * 2.5;
          const beOffset = isBtc ? EMA921_BE_OFFSET_USD_BTC : entryPrice * 0.00042;
          const sign = side === 'LONG' ? 1 : -1;

          openTrade = {
            side,
            executedStrategy: 'EMA_9_21_MOMENTUM_5M',
            entryTime: bar.time,
            entryPrice,
            stopLoss,
            initialStopLoss: stopLoss,
            takeProfit: entryPrice + sign * tp4Dist,
            tp1Price: entryPrice + sign * tp1Dist,
            beTriggerPrice: entryPrice + sign * tp1Dist,
            feeBePrice: entryPrice + sign * beOffset,
            movedToBe: false,
            partialBooked: false,
            emaTrailActive: false,
            trailWithEma21: true,
            partialBankPct: 0.6,
            remainingFraction: 1,
            partialGrossUsd: 0,
            partialFeeUsd: 0,
            partialGstUsd: 0,
            partialSlippageUsd: 0,
            partialNetUsd: 0,
            contracts,
            isMakerEntry: false,
            grade: adx5m >= 28 ? 'A+' : 'A',
          };
          tradesPerUtcDay.set(dayKey, dayCount + 1);
        }
      }

      // ── ENGINE B: $25 Target · Camarilla Snapback (Mean-Reversion) ──────────
      else if (activeEngine === 'CAMARILLA_SNAPBACK_25' && camPiv && dayCount < MAX_TRADES_PER_UTC_DAY) {
        const prevBar = candles[i - 1];
        const rsi = rsi14[i] ?? 50;
        const isRangeOrWideCpr = adx5m < 22 || cprWidthPct > 0.75;

        if (isRangeOrWideCpr) {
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

          const longSnapback = nearOversoldPivot && rsi <= 36 && bullPinOrEng;
          const shortSnapback = nearOverboughtPivot && rsi >= 64 && bearPinOrEng;

          if (longSnapback || shortSnapback) {
            const side: 'LONG' | 'SHORT' = longSnapback ? 'LONG' : 'SHORT';
            const entryPrice = bar.close;
            const slDist = Math.max(0.5 * atr, entryPrice * 0.0018);
            const stopLoss =
              side === 'LONG'
                ? Math.min(bar.low - slDist, entryPrice - slDist * 1.2)
                : Math.max(bar.high + slDist, entryPrice + slDist * 1.2);
            const effRiskDist = Math.max(Math.abs(entryPrice - stopLoss), slDist);

            // TP1 at Session VWAP / EMA21 (BE + Fees ratchet), TP2 at Central Pivot P
            const rawTp1 = side === 'LONG' ? Math.max(vwap[i], ema21[i]) : Math.min(vwap[i], ema21[i]);
            const tp1Price =
              side === 'LONG'
                ? Math.max(rawTp1, entryPrice + effRiskDist * 1.15)
                : Math.min(rawTp1, entryPrice - effRiskDist * 1.15);
            const tp2Price =
              side === 'LONG'
                ? Math.max(camPiv.pivot, tp1Price + effRiskDist * 0.85)
                : Math.min(camPiv.pivot, tp1Price - effRiskDist * 0.85);
            const feeBePrice =
              side === 'LONG'
                ? entryPrice * (1 + FEE_ADJUSTED_BE_BUFFER)
                : entryPrice * (1 - FEE_ADJUSTED_BE_BUFFER);

            const riskBudgetUsd = equity * (riskPerTradePct / 100);
            const riskContracts = Math.floor(riskBudgetUsd / (effRiskDist * contractVal));
            const maxMarginContracts = Math.floor(
              (equity * 0.85 * Math.max(leverage, 15)) / (entryPrice * contractVal)
            );
            const contracts = Math.max(1, Math.min(riskContracts, Math.max(1, maxMarginContracts)));

            openTrade = {
              side,
              executedStrategy: 'CAMARILLA_SNAPBACK_25',
              entryTime: bar.time,
              entryPrice,
              stopLoss,
              initialStopLoss: stopLoss,
              takeProfit: tp2Price,
              tp1Price,
              beTriggerPrice: tp1Price,
              feeBePrice,
              movedToBe: false,
              partialBooked: false,
              emaTrailActive: false,
              trailWithEma21: true,
              partialBankPct: 0.5,
              remainingFraction: 1,
              partialGrossUsd: 0,
              partialFeeUsd: 0,
              partialGstUsd: 0,
              partialSlippageUsd: 0,
              partialNetUsd: 0,
              contracts,
              isMakerEntry: true,
              grade: rsi <= 28 || rsi >= 72 ? 'A+' : 'A',
            };
            tradesPerUtcDay.set(dayKey, dayCount + 1);
          }
        }
      }

      // ── ENGINE C: $50 Target · 15m MTF Pullback ─────────────────────────────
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

          // Max(2.2 * atr5m, price * 0.0085) Stop-Loss
          const minStopDist = Math.max(atr * 2.2, bar.close * (isBtc ? 0.0085 : 0.0055));
          const recentWindow = candles.slice(Math.max(0, i - 5), i + 1);
          const swingLow = Math.min(...recentWindow.map((c) => c.low));
          const swingHigh = Math.max(...recentWindow.map((c) => c.high));

          const bullAligned = bar.close > ema50_15m && bar.close > vwap[i] && ema9[i] >= ema21[i] * 0.999;
          const bearAligned = bar.close < ema50_15m && bar.close < vwap[i] && ema9[i] <= ema21[i] * 1.001;

          const wantLong = (!router.isNoTrade && router.direction === 'LONG') || bullAligned;
          const wantShort = (!router.isNoTrade && router.direction === 'SHORT') || bearAligned;

          if (wantLong && rsi14[i] >= 48 && rsi14[i] <= 72) {
            const limitPx =
              router.pullbackEntryZone > 0
                ? router.pullbackEntryZone
                : Math.min(bar.close, (ema9[i] + ema21[i]) / 2);
            const sl = Math.min(limitPx - minStopDist, swingLow - atr * 0.2);
            const rDist = Math.max(limitPx - sl, minStopDist);
            pendingLimit = {
              side: 'LONG',
              limitPrice: limitPx,
              stopLoss: sl,
              takeProfit: limitPx + rDist * 2.25,
              tp1Price: limitPx + rDist * 1.25,
              feeBePrice: limitPx * (1 + FEE_ADJUSTED_BE_BUFFER),
              partialBankPct: 0.4,
              expiresAtIdx: i + PENDING_LIMIT_TTL_BARS,
              grade: adx15m >= 28 ? 'A+' : 'A',
              executedStrategy: 'UNIFIED_MTF_PULLBACK',
            };
          } else if (wantShort && rsi14[i] <= 52 && rsi14[i] >= 28) {
            const limitPx =
              router.pullbackEntryZone > 0
                ? router.pullbackEntryZone
                : Math.max(bar.close, (ema9[i] + ema21[i]) / 2);
            const sl = Math.max(limitPx + minStopDist, swingHigh + atr * 0.2);
            const rDist = Math.max(sl - limitPx, minStopDist);
            pendingLimit = {
              side: 'SHORT',
              limitPrice: limitPx,
              stopLoss: sl,
              takeProfit: limitPx - rDist * 2.25,
              tp1Price: limitPx - rDist * 1.25,
              feeBePrice: limitPx * (1 - FEE_ADJUSTED_BE_BUFFER),
              partialBankPct: 0.4,
              expiresAtIdx: i + PENDING_LIMIT_TTL_BARS,
              grade: adx15m >= 28 ? 'A+' : 'A',
              executedStrategy: 'UNIFIED_MTF_PULLBACK',
            };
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
    totalTrades,
    wins,
    losses,
    winRatePct,
    profitFactor,
    maxDrawdownPct: +maxDrawdownPct.toFixed(2),
    maxDrawdownUsd: +maxDrawdownUsd.toFixed(2),
    sharpeRatio,
    totalFeesUsd,
    totalGstUsd,
    totalSlippageUsd,
    avgWinUsd,
    avgLossUsd,
    expectancyUsd,
    usdInrRate,
    equityCurve,
    trades,
  };
}

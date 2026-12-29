import {
  evaluateMarketRegime,
  clampAutoRegimeCprThresholdPct,
  type UnifiedMarketRegime,
} from './regimeGates';
import type { SniperStrategyMode } from '../types';
import { detectCandleRangeTheorySweeps } from './crtDetector';
import {
  CAMARILLA_SNAPBACK_PARAMS,
  MICRO_15_RISK_RULES,
  STRATEGY_CONTEXT_PROFILES,
  compute5mMicroCrossStructure,
  computeMicro15StructuralSl,
  evaluateMicro15AntiChasePullback,
  evaluateStrictMicro15EmaCross,
} from './strategyContext';
import {
  evaluateSnapbackV2Regime,
  type SnapbackV2Result,
} from './snapbackV2Regime';

export interface OhlcCandle {
  time: number; // UNIX seconds or ms (normalized internally)
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export type RegimeDirection = 'LONG' | 'SHORT' | 'NEUTRAL';
export type RegimeRouteDestination =
  | 'PERPETUALS'
  | 'OPTIONS_DEBIT_SPREAD'
  | 'NO_TRADE';

export interface UnifiedMtfBias {
  bias4h: RegimeDirection;
  bias1h: RegimeDirection;
  bias15m: RegimeDirection;
  bias5m: RegimeDirection;
  regime4H: 'BULLISH' | 'BEARISH' | 'CHOP' | 'PULLBACK / TRANSITION';
  regime1H: 'BULLISH' | 'BEARISH' | 'CHOP';
  regime15M: 'BULLISH' | 'BEARISH' | 'CHOP';
  regime5M: 'BULLISH' | 'BEARISH' | 'CHOP';
  rawRegime4H: 'BULLISH' | 'BEARISH' | 'CHOP';
  is4hPullbackTransition: boolean;
  isCounterTrendDowngraded: boolean;
  ema20_4h: number;
  ema50_4h: number;
  close1h: number;
  ema50_1h: number;
  close15m: number;
  ema20_15m: number;
  ema50_15m: number;
  close5m: number;
  ema9_5m: number;
  ema21_5m: number;
  sessionVwap: number;
}

export interface UnifiedRegimeRouterResult {
  statusLabel: string; // e.g. "BLOCKED: HTF 4H CONFLICT" | "PERPETUALS · 15M BULL PULLBACK" | "OPTIONS LAB · BULL CALL SPREAD"
  isNoTrade: boolean;
  noTradeReasons: string[];
  routeDestination: RegimeRouteDestination;
  recommendedOptionsStrategy: 'Bull Call Spread' | 'Bear Put Spread' | null;
  direction: RegimeDirection;
  mtfBias: UnifiedMtfBias;
  // Multi-timeframe telemetry
  close1h: number;
  ema50_1h: number;
  sessionVwap: number;
  bias1h: RegimeDirection;
  ema20_4h: number;
  ema50_4h: number;
  bias4h: RegimeDirection;
  ema20_15m: number;
  atr14_15m: number;
  atrPct_15m: number;
  adx14_15m: number;
  // Daily CPR telemetry
  cprWidthPct: number;
  cprPercentile: number;
  cprClassification: 'NARROW' | 'NORMAL' | 'WIDE';
  isWideCpr: boolean;
  isHighVolatility: boolean;
  // Execution guidance for Perpetuals 15m Maker Pullback
  pullbackEntryZone: number;
  swingInvalidation: number;
  atrStopDistance: number;
  recommendedStopLoss: number;
  feeAdjustedBePrice: number;
  tp1Target: number; // +1.35R
  tp2Target: number; // +2.50R
  tp3Target: number; // +3.25R
}

export function normalizeCandleTimeSec(t: number): number {
  return t > 1e12 ? Math.floor(t / 1000) : Math.floor(t);
}

export function computeEmaSeries(values: number[], period: number): number[] {
  const out: number[] = new Array(values.length).fill(0);
  if (values.length === 0) return out;
  const k = 2 / (period + 1);
  out[0] = values[0];
  for (let i = 1; i < values.length; i += 1) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

export function computeAtrSeries(candles: OhlcCandle[], period = 14): number[] {
  const out: number[] = new Array(candles.length).fill(0);
  if (candles.length === 0) return out;
  let atr = Math.max(0, candles[0].high - candles[0].low);
  out[0] = atr;
  for (let i = 1; i < candles.length; i += 1) {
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

export function computeAdxSeries(candles: OhlcCandle[], period = 14): number[] {
  const n = candles.length;
  const out: number[] = new Array(n).fill(0);
  if (n < 2) return out;

  const trArr = new Array(n).fill(0);
  const plusDmArr = new Array(n).fill(0);
  const minusDmArr = new Array(n).fill(0);

  for (let i = 1; i < n; i += 1) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const upMove = cur.high - prev.high;
    const downMove = prev.low - cur.low;
    plusDmArr[i] = upMove > downMove && upMove > 0 ? upMove : 0;
    minusDmArr[i] = downMove > upMove && downMove > 0 ? downMove : 0;
    trArr[i] = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prev.close),
      Math.abs(cur.low - prev.close)
    );
  }

  let smoothTr = 0;
  let smoothPlusDm = 0;
  let smoothMinusDm = 0;
  const initEnd = Math.min(period, n - 1);
  for (let i = 1; i <= initEnd; i += 1) {
    smoothTr += trArr[i];
    smoothPlusDm += plusDmArr[i];
    smoothMinusDm += minusDmArr[i];
  }

  const dxArr = new Array(n).fill(0);
  for (let i = 1; i < n; i += 1) {
    if (i > period) {
      smoothTr = smoothTr - smoothTr / period + trArr[i];
      smoothPlusDm = smoothPlusDm - smoothPlusDm / period + plusDmArr[i];
      smoothMinusDm = smoothMinusDm - smoothMinusDm / period + minusDmArr[i];
    }
    if (i >= initEnd && smoothTr > 0) {
      const plusDi = (smoothPlusDm / smoothTr) * 100;
      const minusDi = (smoothMinusDm / smoothTr) * 100;
      const sumDi = plusDi + minusDi;
      dxArr[i] = sumDi > 0 ? (Math.abs(plusDi - minusDi) / sumDi) * 100 : 0;
    }
  }

  let adx = 0;
  const adxStart = Math.min(n - 1, initEnd + period - 1);
  let seedCount = 0;
  for (let i = initEnd; i <= adxStart; i += 1) {
    adx += dxArr[i];
    seedCount += 1;
  }
  if (seedCount > 0) {
    adx /= seedCount;
  }
  for (let i = initEnd; i < n; i += 1) {
    if (i <= adxStart) {
      out[i] = dxArr[i];
    } else {
      adx = ((adx * (period - 1)) + dxArr[i]) / period;
      out[i] = adx;
    }
  }
  return out;
}

export function computeSessionVwapSeries(candles: OhlcCandle[]): number[] {
  const out: number[] = new Array(candles.length).fill(0);
  let curDay = '';
  let cumPv = 0;
  let cumVol = 0;

  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    const tSec = normalizeCandleTimeSec(c.time);
    const dayKey = new Date(tSec * 1000).toISOString().slice(0, 10);
    if (dayKey !== curDay) {
      curDay = dayKey;
      cumPv = 0;
      cumVol = 0;
    }
    const typical = (c.high + c.low + c.close) / 3;
    const vol = Math.max(Number(c.volume || 1), 1);
    cumPv += typical * vol;
    cumVol += vol;
    out[i] = cumVol > 0 ? cumPv / cumVol : c.close;
  }
  return out;
}

export function computeRsiSeries(closes: number[], period = 14): number[] {
  const out: number[] = new Array(closes.length).fill(50);
  if (closes.length <= period) return out;
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i += 1) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) avgGain += diff;
    else avgLoss += Math.abs(diff);
  }
  avgGain /= period;
  avgLoss /= period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < closes.length; i += 1) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? Math.abs(diff) : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export interface DailyCprDayStats {
  dayKey: string;
  pivot: number;
  bc: number;
  tc: number;
  h3: number;
  h4: number;
  l3: number;
  l4: number;
  cprWidth: number;
  cprWidthPct: number;
  cprPercentile: number;
  isWideCpr: boolean;
}

export function computeDailyCprStats(candles: OhlcCandle[]): Map<string, DailyCprDayStats> {
  const dayOhlc = new Map<string, { high: number; low: number; close: number }>();
  const orderedDays: string[] = [];

  for (const c of candles) {
    const tSec = normalizeCandleTimeSec(c.time);
    const dayKey = new Date(tSec * 1000).toISOString().slice(0, 10);
    const existing = dayOhlc.get(dayKey);
    if (!existing) {
      orderedDays.push(dayKey);
      dayOhlc.set(dayKey, { high: c.high, low: c.low, close: c.close });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
    }
  }

  const widthHistory: number[] = [];
  const pivotsByDay = new Map<string, DailyCprDayStats>();

  for (let i = 1; i < orderedDays.length; i += 1) {
    const prev = dayOhlc.get(orderedDays[i - 1])!;
    const range = Math.max(prev.high - prev.low, prev.close * 0.002);
    const pivot = (prev.high + prev.low + prev.close) / 3;
    const bcRaw = (prev.high + prev.low) / 2;
    const tcRaw = 2 * pivot - bcRaw;
    const bc = Math.min(bcRaw, tcRaw);
    const tc = Math.max(bcRaw, tcRaw);
    const cprWidth = Math.abs(tc - bc);
    const cprWidthPct = pivot > 0 ? (cprWidth / pivot) * 100 : 0.25;

    widthHistory.push(cprWidthPct);
    const windowWidths = widthHistory.slice(-30);
    let cprPercentile = 50;
    if (windowWidths.length >= 3) {
      const belowOrEq = windowWidths.filter((w) => w <= cprWidthPct).length;
      cprPercentile = Math.round((belowOrEq / windowWidths.length) * 100);
    } else {
      cprPercentile = cprWidthPct >= 0.45 ? 85 : cprWidthPct <= 0.18 ? 20 : 50;
    }

    const isWideCpr = cprPercentile >= 80 || cprWidthPct >= 0.45;
    pivotsByDay.set(orderedDays[i], {
      dayKey: orderedDays[i],
      pivot,
      bc,
      tc,
      h3: prev.close + range * (1.1 / 4),
      h4: prev.close + range * (1.1 / 2),
      l3: prev.close - range * (1.1 / 4),
      l4: prev.close - range * (1.1 / 2),
      cprWidth,
      cprWidthPct: +cprWidthPct.toFixed(4),
      cprPercentile,
      isWideCpr,
    });
  }

  return pivotsByDay;
}

export function resampleCandlesToBucketSec(candles: OhlcCandle[], bucketSec: number): OhlcCandle[] {
  if (!candles || candles.length === 0 || bucketSec <= 0) return [];
  const sorted = [...candles]
    .map((c) => ({ ...c, time: normalizeCandleTimeSec(c.time) }))
    .filter((c) => c.time > 0 && c.close > 0)
    .sort((a, b) => a.time - b.time);

  const buckets = new Map<number, OhlcCandle>();
  for (const c of sorted) {
    const bTime = Math.floor(c.time / bucketSec) * bucketSec;
    const existing = buckets.get(bTime);
    if (!existing) {
      buckets.set(bTime, {
        time: bTime,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: Number(c.volume || 0),
      });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume = Number(existing.volume || 0) + Number(c.volume || 0);
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

function roundPx(val: number, ref: number): number {
  const decimals = ref < 1 ? 4 : ref < 10 ? 3 : 2;
  return +val.toFixed(decimals);
}

export function evaluateUnifiedRegimeRouter(params: {
  symbol?: string;
  markPrice: number;
  candles15m?: OhlcCandle[];
  candles1h?: OhlcCandle[];
  candles4h?: OhlcCandle[];
  candles5m?: OhlcCandle[];
  dailyCprWidthPct?: number;
  dailyCprPercentile?: number;
  aiMatrixScore?: number;
  allowCounterTrendScalps?: boolean;
  sniperStrategyMode?: string;
}): UnifiedRegimeRouterResult {
  const sym = String(params.symbol || 'BTCUSDT').toUpperCase();
  const isBtc = sym.includes('BTC') || (!sym && params.markPrice >= 15000);

  const base15m =
    params.candles15m && params.candles15m.length >= 15
      ? params.candles15m
      : params.candles5m && params.candles5m.length >= 15
      ? resampleCandlesToBucketSec(params.candles5m, 900)
      : params.candles1h || [];

  const candles15m = [...base15m]
    .map((c) => ({ ...c, time: normalizeCandleTimeSec(c.time) }))
    .filter((c) => c.close > 0)
    .sort((a, b) => a.time - b.time);

  const candles1h =
    params.candles1h && params.candles1h.length >= 5
      ? [...params.candles1h].map((c) => ({ ...c, time: normalizeCandleTimeSec(c.time) })).sort((a, b) => a.time - b.time)
      : resampleCandlesToBucketSec(candles15m, 3600);

  const candles4h =
    params.candles4h && params.candles4h.length >= 5
      ? [...params.candles4h].map((c) => ({ ...c, time: normalizeCandleTimeSec(c.time) })).sort((a, b) => a.time - b.time)
      : resampleCandlesToBucketSec(candles1h.length >= 5 ? candles1h : candles15m, 14400);

  const latestMark =
    params.markPrice > 0
      ? params.markPrice
      : candles15m[candles15m.length - 1]?.close || candles1h[candles1h.length - 1]?.close || 80000;

  // 15m EMA20, EMA50, ATR(14), ADX(14), Session VWAP
  const closes15m = candles15m.map((c) => c.close);
  const ema20_15mArr = computeEmaSeries(closes15m, 20);
  const ema50_15mArr = computeEmaSeries(closes15m, 50);
  const atr14_15mArr = computeAtrSeries(candles15m, 14);
  const adx14_15mArr = computeAdxSeries(candles15m, 14);
  const vwap15mArr = computeSessionVwapSeries(candles15m);

  const ema20_15m = ema20_15mArr[ema20_15mArr.length - 1] || latestMark;
  const ema50_15m = ema50_15mArr[ema50_15mArr.length - 1] || ema20_15m;
  const close15m = closes15m[closes15m.length - 1] || latestMark;
  const atr14_15m = atr14_15mArr[atr14_15mArr.length - 1] || latestMark * 0.004;
  const adx14_15m = +(adx14_15mArr[adx14_15mArr.length - 1] || 0).toFixed(2);
  const prevAdx14_15m = +(
    adx14_15mArr[Math.max(0, adx14_15mArr.length - 2)] ?? adx14_15m
  ).toFixed(2);
  const unifiedRegimeEval = evaluateMarketRegime({
    adx: adx14_15m,
    prevAdx: prevAdx14_15m,
  });
  const atrPct_15m = latestMark > 0 ? +((atr14_15m / latestMark) * 100).toFixed(3) : 0;

  // 5m trend alignment check
  const candles5mClean = (params.candles5m || []).filter((c) => c.close > 0);
  const closes5m = candles5mClean.map((c) => c.close);
  const ema9_5mArr = closes5m.length > 0 ? computeEmaSeries(closes5m, 9) : [];
  const ema21_5mArr = closes5m.length > 0 ? computeEmaSeries(closes5m, 21) : [];
  const close5m = closes5m[closes5m.length - 1] || latestMark;
  const ema9_5m = ema9_5mArr[ema9_5mArr.length - 1] || close5m;
  const ema21_5m = ema21_5mArr[ema21_5mArr.length - 1] || close5m;

  let bias15m: RegimeDirection = 'NEUTRAL';
  if (close15m >= ema20_15m && ema20_15m >= ema50_15m) bias15m = 'LONG';
  else if (close15m <= ema20_15m && ema20_15m <= ema50_15m) bias15m = 'SHORT';

  let bias5m: RegimeDirection = 'NEUTRAL';
  if (closes5m.length < 5) {
    bias5m = bias15m;
  } else if (ema9_5m >= ema21_5m || close5m >= ema21_5m) {
    bias5m = 'LONG';
  } else if (ema9_5m <= ema21_5m || close5m <= ema21_5m) {
    bias5m = 'SHORT';
  }

  const is15mAnd5mBullish = bias15m === 'LONG' && (closes5m.length < 5 || bias5m === 'LONG');
  const is15mAnd5mBearish = bias15m === 'SHORT' && (closes5m.length < 5 || bias5m === 'SHORT');

  // Session VWAP (prefer 15m session VWAP, else 1H session VWAP)
  const vwap1hArr = computeSessionVwapSeries(candles1h);
  const sessionVwap =
    vwap15mArr[vwap15mArr.length - 1] ||
    vwap1hArr[vwap1hArr.length - 1] ||
    latestMark;

  // 1H Close vs 1H EMA 50, Session VWAP, & Active Bearish 1H CRT Sweep
  const closes1h = candles1h.map((c) => c.close);
  const ema50_1hArr = computeEmaSeries(closes1h, 50);
  const close1h = closes1h[closes1h.length - 1] || latestMark;
  const ema50_1h = ema50_1hArr[ema50_1hArr.length - 1] || close1h;
  const crt1hEval = detectCandleRangeTheorySweeps(candles1h as any);
  const isBelow1hEma50 = candles1h.length >= 2 && close1h > 0 && ema50_1h > 0 && close1h < ema50_1h;
  const hasBearish1hCrt = crt1hEval.activeBias === 'BEARISH';
  const htfBearishLongBlocked = isBelow1hEma50 || hasBearish1hCrt;

  let bias1h: RegimeDirection = 'NEUTRAL';
  if (htfBearishLongBlocked) {
    // Hard HTF Bearish Filter: block bullish 1H classification while 1H Close < 1H EMA50 or Bearish 1H CRT is active
    bias1h = close1h <= ema50_1h || hasBearish1hCrt ? 'SHORT' : 'NEUTRAL';
  } else if (close1h > ema50_1h && close1h > sessionVwap) {
    bias1h = 'LONG';
  } else if (close1h < ema50_1h && close1h < sessionVwap) {
    bias1h = 'SHORT';
  }

  // 4H EMA 20 vs EMA 50 (Single Unified Source of Truth for 4H Bias)
  const closes4h = candles4h.map((c) => c.close);
  const ema20_4hArr = computeEmaSeries(closes4h, 20);
  const ema50_4hArr = computeEmaSeries(closes4h, 50);
  const ema20_4h = ema20_4hArr[ema20_4hArr.length - 1] || latestMark;
  const ema50_4h = ema50_4hArr[ema50_4hArr.length - 1] || latestMark;

  let bias4h: RegimeDirection = 'NEUTRAL';
  if (ema20_4h > ema50_4h) bias4h = 'LONG';
  else if (ema20_4h < ema50_4h) bias4h = 'SHORT';

  const rawRegime4H: 'BULLISH' | 'BEARISH' | 'CHOP' =
    bias4h === 'LONG' ? 'BULLISH' : bias4h === 'SHORT' ? 'BEARISH' : 'CHOP';
  const regime1H: 'BULLISH' | 'BEARISH' | 'CHOP' =
    bias1h === 'LONG' ? 'BULLISH' : bias1h === 'SHORT' ? 'BEARISH' : 'CHOP';
  const regime15M: 'BULLISH' | 'BEARISH' | 'CHOP' =
    bias15m === 'LONG' ? 'BULLISH' : bias15m === 'SHORT' ? 'BEARISH' : 'CHOP';
  const regime5M: 'BULLISH' | 'BEARISH' | 'CHOP' =
    bias5m === 'LONG' ? 'BULLISH' : bias5m === 'SHORT' ? 'BEARISH' : 'CHOP';

  const hasCounterTrendOverride = Boolean(params.allowCounterTrendScalps);
  const is15mPullbackMode = params.sniperStrategyMode === 'UNIFIED_MTF_PULLBACK';
  const aiMatrixBullOrHigh =
    typeof params.aiMatrixScore === 'number' &&
    Number.isFinite(params.aiMatrixScore) &&
    params.aiMatrixScore >= 120;

  // Honor [x] Counter-Trend Override OR explicit 15m MTF Pullback mode with verified AI Matrix >= 120/180 and ADX >= 22
  const isCounterTrendDowngraded =
    (hasCounterTrendOverride || (is15mPullbackMode && aiMatrixBullOrHigh && adx14_15m >= 22)) &&
    ((bias1h === 'LONG' && (hasCounterTrendOverride || is15mAnd5mBullish) && bias4h !== 'LONG') ||
      (bias1h === 'SHORT' && (hasCounterTrendOverride || is15mAnd5mBearish) && bias4h !== 'SHORT'));

  const is4hPullbackTransition = isCounterTrendDowngraded;
  const regime4H: 'BULLISH' | 'BEARISH' | 'CHOP' | 'PULLBACK / TRANSITION' =
    is4hPullbackTransition ? 'PULLBACK / TRANSITION' : rawRegime4H;

  const mtfBias: UnifiedMtfBias = {
    bias4h,
    bias1h,
    bias15m,
    bias5m,
    regime4H,
    regime1H,
    regime15M,
    regime5M,
    rawRegime4H,
    is4hPullbackTransition,
    isCounterTrendDowngraded,
    ema20_4h: roundPx(ema20_4h, latestMark),
    ema50_4h: roundPx(ema50_4h, latestMark),
    close1h: roundPx(close1h, latestMark),
    ema50_1h: roundPx(ema50_1h, latestMark),
    close15m: roundPx(close15m, latestMark),
    ema20_15m: roundPx(ema20_15m, latestMark),
    ema50_15m: roundPx(ema50_15m, latestMark),
    close5m: roundPx(close5m, latestMark),
    ema9_5m: roundPx(ema9_5m, latestMark),
    ema21_5m: roundPx(ema21_5m, latestMark),
    sessionVwap: roundPx(sessionVwap, latestMark),
  };

  // Daily CPR statistics
  const cprSource = candles15m.length >= 20 ? candles15m : candles1h;
  const dailyCprMap = computeDailyCprStats(cprSource);
  const latestDayStats = Array.from(dailyCprMap.values()).pop();
  const cprWidthPct =
    typeof params.dailyCprWidthPct === 'number' && Number.isFinite(params.dailyCprWidthPct)
      ? +params.dailyCprWidthPct.toFixed(4)
      : latestDayStats?.cprWidthPct ?? 0.24;
  const cprPercentile =
    typeof params.dailyCprPercentile === 'number' && Number.isFinite(params.dailyCprPercentile)
      ? Math.round(params.dailyCprPercentile)
      : latestDayStats?.cprPercentile ?? (cprWidthPct >= 0.45 ? 85 : cprWidthPct <= 0.18 ? 20 : 50);

  const isWideCpr = cprPercentile >= 80 || cprWidthPct >= 0.45;
  const isNarrowCpr = !isWideCpr && (cprPercentile <= 25 || cprWidthPct <= 0.18);
  const cprClassification: 'NARROW' | 'NORMAL' | 'WIDE' = isWideCpr
    ? 'WIDE'
    : isNarrowCpr
    ? 'NARROW'
    : 'NORMAL';
  const isHighVolatility = atrPct_15m >= 1.25;

  // Hard Regime Gating Rules
  const noTradeReasons: string[] = [];
  if (candles15m.length < 15) {
    noTradeReasons.push('Insufficient 15m candles (< 15 bars)');
  }
  if (!unifiedRegimeEval.perpAllowed) {
    noTradeReasons.push(`15M ${unifiedRegimeEval.regimeLabel} (ADX ${adx14_15m.toFixed(1)})`);
  }
  if (atrPct_15m < 0.30) {
    noTradeReasons.push(`15M ATR% ${atrPct_15m.toFixed(2)}% < 0.30%`);
  }
  if (!is4hPullbackTransition && (bias4h === 'NEUTRAL' || bias1h === 'NEUTRAL' || bias4h !== bias1h)) {
    noTradeReasons.push(`4H (${bias4h}) / 1H (${bias1h}) trend conflict`);
  }
  if (htfBearishLongBlocked && (bias15m === 'LONG' || bias5m === 'LONG') && bias1h !== 'SHORT') {
    noTradeReasons.push('BLOCKED: Below 1H EMA50 / Bearish 1H CRT');
  }

  const isNoTrade = noTradeReasons.length > 0;
  const rawDir: RegimeDirection = isNoTrade ? 'NEUTRAL' : bias1h;
  const direction: RegimeDirection = htfBearishLongBlocked && rawDir === 'LONG' ? 'NEUTRAL' : rawDir;

  let routeDestination: RegimeRouteDestination = 'NO_TRADE';
  let recommendedOptionsStrategy: 'Bull Call Spread' | 'Bear Put Spread' | null = null;
  let statusLabel = 'BLOCKED: HTF 4H CONFLICT';

  if (isNoTrade) {
    if (!unifiedRegimeEval.perpAllowed) {
      statusLabel = `NO TRADE (${unifiedRegimeEval.regimeLabel} · ADX ${adx14_15m.toFixed(1)})`;
    } else if (candles15m.length < 15) {
      statusLabel = 'AWAITING 15M CANDLE HISTORY';
    } else if (!is4hPullbackTransition && (bias4h === 'NEUTRAL' || bias1h === 'NEUTRAL' || bias4h !== bias1h)) {
      statusLabel = 'NO TRADE (CHOP / LOW VOLATILITY)';
    } else if (atrPct_15m < 0.30) {
      statusLabel = `BLOCKED: LOW 15M ATR (${atrPct_15m.toFixed(2)}% < 0.30%)`;
    } else {
      statusLabel = `BLOCKED: ${noTradeReasons[0] || 'GATE PENDING'}`;
    }
  } else {
    if (isWideCpr || isHighVolatility) {
      routeDestination = 'OPTIONS_DEBIT_SPREAD';
      recommendedOptionsStrategy = direction === 'LONG' ? 'Bull Call Spread' : 'Bear Put Spread';
      statusLabel =
        direction === 'LONG'
          ? 'OPTIONS LAB · BULL CALL SPREAD'
          : 'OPTIONS LAB · BEAR PUT SPREAD';
    } else {
      routeDestination = 'PERPETUALS';
      statusLabel =
        direction === 'LONG'
          ? is4hPullbackTransition
            ? 'PERPETUALS · 15M BULL PULLBACK (4H PULLBACK / TRANSITION)'
            : 'PERPETUALS · 15M BULL PULLBACK'
          : is4hPullbackTransition
          ? 'PERPETUALS · 15M BEAR PULLBACK (4H PULLBACK / TRANSITION)'
          : 'PERPETUALS · 15M BEAR PULLBACK';
    }
  }

  // 15m swing invalidation over last 6 bars
  const recentBars = candles15m.slice(-6);
  const recentSwingLow =
    recentBars.length > 0 ? Math.min(...recentBars.map((b) => b.low)) : latestMark * 0.994;
  const recentSwingHigh =
    recentBars.length > 0 ? Math.max(...recentBars.map((b) => b.high)) : latestMark * 1.006;

  const minStopPct = isBtc ? 0.0055 : 0.0045;
  const atrStopDistance = Math.max(atr14_15m * 1.5, latestMark * minStopPct);

  // Pullback maker zone sits in the 15M EMA20 / Session VWAP band
  const rawZone =
    direction === 'LONG'
      ? Math.min(latestMark * 0.9995, (ema20_15m * 0.65 + sessionVwap * 0.35))
      : direction === 'SHORT'
      ? Math.max(latestMark * 1.0005, (ema20_15m * 0.65 + sessionVwap * 0.35))
      : (ema20_15m + sessionVwap) / 2;

  // Keep limit pullback realistic (within 1.5x ATR of live price)
  const maxOffset = Math.max(atr14_15m * 1.25, latestMark * 0.004);
  const pullbackEntryZone = roundPx(
    direction === 'LONG'
      ? Math.max(latestMark - maxOffset, Math.min(latestMark * 0.9994, rawZone))
      : direction === 'SHORT'
      ? Math.min(latestMark + maxOffset, Math.max(latestMark * 1.0006, rawZone))
      : rawZone,
    latestMark
  );

  const swingInvalidation = roundPx(
    direction === 'SHORT' ? recentSwingHigh : recentSwingLow,
    latestMark
  );

  const recommendedStopLoss = roundPx(
    direction === 'SHORT'
      ? Math.max(pullbackEntryZone + atrStopDistance, recentSwingHigh + atr14_15m * 0.25)
      : Math.min(pullbackEntryZone - atrStopDistance, recentSwingLow - atr14_15m * 0.25),
    latestMark
  );

  const actualRiskDist = Math.max(
    Math.abs(pullbackEntryZone - recommendedStopLoss),
    atrStopDistance
  );

  const feeAdjustedBePrice = roundPx(
    direction === 'SHORT'
      ? pullbackEntryZone * (1 - 0.0022)
      : pullbackEntryZone * (1 + 0.0022),
    latestMark
  );

  const tp1Target = roundPx(
    direction === 'SHORT'
      ? pullbackEntryZone - actualRiskDist * 1.5
      : pullbackEntryZone + actualRiskDist * 1.5,
    latestMark
  );
  const tp2Target = roundPx(
    direction === 'SHORT'
      ? pullbackEntryZone - actualRiskDist * 2.5
      : pullbackEntryZone + actualRiskDist * 2.5,
    latestMark
  );
  const tp3Target = roundPx(
    direction === 'SHORT'
      ? pullbackEntryZone - actualRiskDist * 3.5
      : pullbackEntryZone + actualRiskDist * 3.5,
    latestMark
  );

  return {
    statusLabel,
    isNoTrade,
    noTradeReasons,
    routeDestination,
    recommendedOptionsStrategy,
    direction,
    mtfBias,
    close1h: roundPx(close1h, latestMark),
    ema50_1h: roundPx(ema50_1h, latestMark),
    sessionVwap: roundPx(sessionVwap, latestMark),
    bias1h,
    ema20_4h: roundPx(ema20_4h, latestMark),
    ema50_4h: roundPx(ema50_4h, latestMark),
    bias4h,
    ema20_15m: roundPx(ema20_15m, latestMark),
    atr14_15m: roundPx(atr14_15m, latestMark),
    atrPct_15m,
    adx14_15m,
    cprWidthPct,
    cprPercentile,
    cprClassification,
    isWideCpr,
    isHighVolatility,
    pullbackEntryZone,
    swingInvalidation,
    atrStopDistance: roundPx(atrStopDistance, latestMark),
    recommendedStopLoss,
    feeAdjustedBePrice,
    tp1Target,
    tp2Target,
    tp3Target,
  };
}

export interface Ema921MomentumCrossResult {
  hasConfirmedCross: boolean;
  filtersPassed: boolean;
  direction: RegimeDirection;
  crossDirection: RegimeDirection;
  statusLabel: string;
  rejectionReasons: string[];
  entryPrice: number;
  stopLoss: number;
  feeAdjustedBePrice: number;
  tp1Target: number; // +100 pts (~1.1R) - 60% Maker Limit Partial Bank
  tp2Target: number;
  tp3Target: number;
  tp4Target: number; // +220 pts (2.5R) - 40% EMA 21 Runner
  partialClosePct: number;
  runnerPct: number;
  ema9_5m: number;
  ema21_5m: number;
  ema21Prev2_5m: number;
  ema21SlopeUp: boolean;
  ema21SlopeDown: boolean;
  ema50_15m: number;
  sessionVwap: number;
  adx14_5m: number;
  atr14_5m: number;
  barBodyConfirmed: boolean;
  vwapAligned: boolean;
  ema50Aligned: boolean;
  slDistancePts: number;
  tp1DistancePts: number;
  tp4DistancePts: number;
  beOffsetPts: number;
  barsSinceEmaCross?: number;
  isFreshCrossGrace?: boolean;
  microStructureConfirmed?: boolean;
  microStructureTags?: string[];
  closedCandleTime?: number;
  oppositeExitForLong?: boolean;
  oppositeExitForShort?: boolean;
}

/**
 * Filtered 5m EMA 9/21 Momentum Cross (100pt Scalp + Runner):
 * - Confirmed 5m bar-close EMA 9/21 crossover + candle body confirmation (no mid-bar flicker)
 * - EMA 21 directional slope (EMA21[t] > EMA21[t-2] for LONG; inverse for SHORT)
 * - Session VWAP & 15m EMA 50 alignment (LONG above both; SHORT below both)
 * - 5m ADX(14) >= 20
 * - SL: 1.2x 5m ATR(14) beyond crossover swing (~85-110 pts BTC)
 * - TP1: 60% partial bank @ +100 pts (~1.1R) maker limit -> SL to Entry +/- $35 -> 40% EMA 21 runner toward +220 pts (2.5R)
 */
export function evaluateEma921MomentumCross5m(params: {
  symbol?: string;
  markPrice: number;
  candles5m: OhlcCandle[];
  candles15m?: OhlcCandle[];
  useLastClosedBar?: boolean;
  lotSizeBtc?: number;
}): Ema921MomentumCrossResult {
  const sym = String(params.symbol || 'BTCUSDT').toUpperCase();
  const isBtc = sym.includes('BTC') || (!sym && params.markPrice >= 15000);

  const sorted5m = [...(params.candles5m || [])]
    .map((c) => ({ ...c, time: normalizeCandleTimeSec(c.time) }))
    .filter((c) => c.close > 0)
    .sort((a, b) => a.time - b.time);

  const sorted15m =
    params.candles15m && params.candles15m.length >= 10
      ? [...params.candles15m]
          .map((c) => ({ ...c, time: normalizeCandleTimeSec(c.time) }))
          .filter((c) => c.close > 0)
          .sort((a, b) => a.time - b.time)
      : resampleCandlesToBucketSec(sorted5m, 900);

  const latestMark =
    params.markPrice > 0
      ? params.markPrice
      : sorted5m[sorted5m.length - 1]?.close || 80000;

  const defaultLotBtc = params.lotSizeBtc && params.lotSizeBtc > 0 ? params.lotSizeBtc : (isBtc ? 0.09 : 0.1);
  const defaultRoundTripFee = latestMark * defaultLotBtc * 0.000472;
  const defaultTp1Pts = roundPx((15.00 + defaultRoundTripFee) / defaultLotBtc, latestMark);

  const fallbackFixedBuf = isBtc ? 50 : Math.min(50, latestMark * 0.0006);
  const fallbackSlDist = roundPx(latestMark * 0.0085 + fallbackFixedBuf, latestMark);

  if (sorted5m.length < 25) {
    return {
      hasConfirmedCross: false,
      filtersPassed: false,
      direction: 'NEUTRAL',
      crossDirection: 'NEUTRAL',
      statusLabel: 'NO TRADE (INSUFFICIENT 5M BARS)',
      rejectionReasons: ['Insufficient 5m candles (< 25 bars)'],
      entryPrice: roundPx(latestMark, latestMark),
      stopLoss: roundPx(latestMark - fallbackSlDist, latestMark),
      feeAdjustedBePrice: roundPx(latestMark + (isBtc ? 35 : latestMark * 0.00042), latestMark),
      tp1Target: roundPx(latestMark + fallbackSlDist * 1.0, latestMark),
      tp2Target: roundPx(latestMark + fallbackSlDist * 1.5, latestMark),
      tp3Target: roundPx(latestMark + fallbackSlDist * 2.25, latestMark),
      tp4Target: roundPx(latestMark + fallbackSlDist * 3.0, latestMark),
      partialClosePct: 25,
      runnerPct: 25,
      ema9_5m: roundPx(latestMark, latestMark),
      ema21_5m: roundPx(latestMark, latestMark),
      ema21Prev2_5m: roundPx(latestMark, latestMark),
      ema21SlopeUp: false,
      ema21SlopeDown: false,
      ema50_15m: roundPx(latestMark, latestMark),
      sessionVwap: roundPx(latestMark, latestMark),
      adx14_5m: 0,
      atr14_5m: 0,
      barBodyConfirmed: false,
      vwapAligned: false,
      ema50Aligned: false,
      slDistancePts: fallbackSlDist,
      tp1DistancePts: fallbackSlDist,
      tp4DistancePts: roundPx(fallbackSlDist * 3.0, latestMark),
      beOffsetPts: isBtc ? 35 : roundPx(latestMark * 0.00042, latestMark),
      barsSinceEmaCross: 99,
      isFreshCrossGrace: false,
      microStructureConfirmed: false,
      microStructureTags: [],
    };
  }

  // Evaluate on last CLOSED 5m bar in live mode (n - 2) or exact bar in closed-bar simulation (n - 1)
  const closedIdx =
    params.useLastClosedBar && sorted5m.length >= 26
      ? sorted5m.length - 2
      : sorted5m.length - 1;

  const closes5m = sorted5m.map((c) => c.close);
  const ema9Arr = computeEmaSeries(closes5m, 9);
  const ema21Arr = computeEmaSeries(closes5m, 21);
  const atr5mArr = computeAtrSeries(sorted5m, 14);
  const adx5mArr = computeAdxSeries(sorted5m, 14);
  const vwap5mArr = computeSessionVwapSeries(sorted5m);

  const bar = sorted5m[closedIdx];
  const prevIdx = Math.max(0, closedIdx - 1);
  const prev2Idx = Math.max(0, closedIdx - 2);

  const ema9Cur = ema9Arr[closedIdx];
  const ema9Prev = ema9Arr[prevIdx];
  const ema21Cur = ema21Arr[closedIdx];
  const ema21Prev = ema21Arr[prevIdx];
  const ema21Prev2 = ema21Arr[prev2Idx];

  const adx14_5m = +(adx5mArr[closedIdx] || 0).toFixed(2);
  const atr14_5m = atr5mArr[closedIdx] || (isBtc ? 78 : bar.close * 0.001);
  const sessionVwap = vwap5mArr[closedIdx] || bar.close;

  // 15m EMA 20 & 50 aligned up to closed 5m bar time
  const aligned15m = sorted15m.filter((c) => c.time <= bar.time + 899);
  const target15m = aligned15m.length > 0 ? aligned15m : sorted15m;
  const closes15m = target15m.map((c) => c.close);
  const ema20_15mArr = computeEmaSeries(closes15m, 20);
  const ema50_15mArr = computeEmaSeries(closes15m, 50);
  const ema20_15m = ema20_15mArr[ema20_15mArr.length - 1] || bar.close;
  const ema50_15m = ema50_15mArr[ema50_15mArr.length - 1] || bar.close;
  const lastClose15m = closes15m[closes15m.length - 1] || bar.close;
  const adx14_15mArr = computeAdxSeries(target15m, 14);
  const adx14_15m = +(adx14_15mArr[adx14_15mArr.length - 1] || adx14_5m).toFixed(2);
  const prevAdx14_15m = +(
    adx14_15mArr[Math.max(0, adx14_15mArr.length - 2)] ?? adx14_15m
  ).toFixed(2);

  // STRICT SYMMETRIC CLOSED-CANDLE 5M EMA 9/21 CROSSOVER ($15 Target):
  // - LONG ONLY when fresh closed 5m cross prev.ema9 <= prev.ema21 && curr.ema9 > curr.ema21 (<= 1 closed bar),
  //   with curr.close > curr.ema9 and distance <= 1.50x ATR.
  // - SHORT ONLY when fresh closed 5m cross prev.ema9 >= prev.ema21 && curr.ema9 < curr.ema21 (<= 1 closed bar),
  //   with curr.close < curr.ema9 and distance <= 1.50x ATR.
  // - Stale EMA alignment (barsSinceCross >= 2) NEVER stages or fires an entry.
  const microProfile = STRATEGY_CONTEXT_PROFILES.EMA_9_21_MOMENTUM_5M;
  const strictCross = evaluateStrictMicro15EmaCross(sorted5m, {
    useLastClosedBar: params.useLastClosedBar,
    atr5mOverride: atr14_5m,
  });

  const crossDirection: RegimeDirection = strictCross.hasFreshBullCross
    ? 'LONG'
    : strictCross.hasFreshBearCross
    ? 'SHORT'
    : 'NEUTRAL';

  const trendDir: RegimeDirection =
    strictCross.triggeredDirection !== 'NEUTRAL'
      ? strictCross.triggeredDirection
      : crossDirection !== 'NEUTRAL'
      ? crossDirection
      : strictCross.trendBiasDirection !== 'NEUTRAL'
      ? strictCross.trendBiasDirection
      : 'LONG';

  const ema21SlopeUp = ema21Cur >= ema21Prev2;
  const ema21SlopeDown = ema21Cur <= ema21Prev2;

  const isLongBias = trendDir === 'LONG';
  const sideDir: 'LONG' | 'SHORT' = isLongBias ? 'LONG' : 'SHORT';

  // Derive nearest unmitigated 5m FVG 50% CE & Daily Camarilla H3/L3 structural boundaries for 1.5x ATR SL placement
  let activeFvg50Ce = 0;
  for (let idx = closedIdx; idx >= Math.max(2, closedIdx - 36); idx--) {
    const c1 = sorted5m[idx - 2];
    const c3 = sorted5m[idx];
    if (!c1 || !c3) continue;
    if (isLongBias && c3.low > c1.high) {
      const ce = (c3.low + c1.high) / 2;
      if (ce > 0 && Math.abs(bar.close - ce) <= atr14_5m * 2.5) {
        activeFvg50Ce = ce;
        break;
      }
    } else if (!isLongBias && c3.high < c1.low) {
      const ce = (c3.high + c1.low) / 2;
      if (ce > 0 && Math.abs(bar.close - ce) <= atr14_5m * 2.5) {
        activeFvg50Ce = ce;
        break;
      }
    }
  }
  const dayBuckets = new Map<string, { high: number; low: number; close: number }>();
  for (let idx = 0; idx <= closedIdx; idx++) {
    const c = sorted5m[idx];
    const dayKey = new Date(c.time * 1000).toISOString().slice(0, 10);
    const prev = dayBuckets.get(dayKey);
    if (!prev) {
      dayBuckets.set(dayKey, { high: c.high, low: c.low, close: c.close });
    } else {
      prev.high = Math.max(prev.high, c.high);
      prev.low = Math.min(prev.low, c.low);
      prev.close = c.close;
    }
  }
  const dayKeys = Array.from(dayBuckets.keys()).sort();
  const prevDayOhlc = dayKeys.length >= 2 ? dayBuckets.get(dayKeys[dayKeys.length - 2]) : null;
  const prevDayRange = prevDayOhlc ? Math.max(0, prevDayOhlc.high - prevDayOhlc.low) : 0;
  const camH3 = prevDayOhlc && prevDayRange > 0 ? prevDayOhlc.close + (prevDayRange * 1.1) / 4 : 0;
  const camL3 = prevDayOhlc && prevDayRange > 0 ? prevDayOhlc.close - (prevDayRange * 1.1) / 4 : 0;

  const microCrossStruct = compute5mMicroCrossStructure(sorted5m, sideDir, {
    useLastClosedBar: params.useLastClosedBar,
  });

  const activeBarsSinceCross = isLongBias
    ? strictCross.barsSinceBullCross
    : strictCross.barsSinceBearCross;
  const hasFreshClosedCross = isLongBias
    ? strictCross.hasFreshBullCross
    : strictCross.hasFreshBearCross;
  const closeConfirmsEma9 = isLongBias
    ? strictCross.longCloseAboveEma9
    : strictCross.shortCloseBelowEma9;
  const ema9DistAtr5m = strictCross.emaDistanceAtr;
  const withinCrossDistanceCap = strictCross.within150Atr;

  const barBodyConfirmed = closeConfirmsEma9;
  const vwapAligned = isLongBias ? bar.close >= sessionVwap : bar.close <= sessionVwap;
  const ema50Aligned = hasFreshClosedCross;

  const rejectionReasons: string[] = [];
  if (!hasFreshClosedCross) {
    rejectionReasons.push(isLongBias ? strictCross.longReason : strictCross.shortReason);
  }
  if (hasFreshClosedCross && !closeConfirmsEma9) {
    rejectionReasons.push(
      isLongBias
        ? `Closed 5m close ($${bar.close.toFixed(2)}) must be > 9-EMA ($${ema9Cur.toFixed(2)})`
        : `Closed 5m close ($${bar.close.toFixed(2)}) must be < 9-EMA ($${ema9Cur.toFixed(2)})`
    );
  }
  if (hasFreshClosedCross && !withinCrossDistanceCap) {
    rejectionReasons.push(
      `Distance stretched (${ema9DistAtr5m.toFixed(2)}x > ${MICRO_15_RISK_RULES.freshCrossGraceAtrMax.toFixed(2)}x 5M ATR)`
    );
  }

  const hasConfirmedCross = strictCross.hasFreshBullCross || strictCross.hasFreshBearCross;
  const filtersPassed = strictCross.longEntryValid || strictCross.shortEntryValid;

  const entryPrice = roundPx(bar.close, bar.close);
  const swingBars = sorted5m.slice(Math.max(0, closedIdx - 3), closedIdx + 1);
  const swingLow = Math.min(...swingBars.map((b) => b.low));
  const swingHigh = Math.max(...swingBars.map((b) => b.high));

  // Hard 1.5x 5M ATR minimum SL floor placed cleanly beyond FVG 50% CE / H3 or L3 structural boundary
  const swingRoomBuffer = atr14_5m * 0.2;
  const swingCandidateDist = isLongBias
    ? Math.max(0, entryPrice - (swingLow - swingRoomBuffer))
    : Math.max(0, swingHigh + swingRoomBuffer - entryPrice);
  const structuralSl = computeMicro15StructuralSl({
    entryPrice,
    side: sideDir,
    atr5m: atr14_5m,
    calculatedSlDistance: Math.min(swingCandidateDist, Math.max(atr14_5m * 2.2, entryPrice * 0.012)),
    fvg50Ce: activeFvg50Ce,
    camarillaH3: camH3,
    camarillaL3: camL3,
  });

  const stopLoss = roundPx(structuralSl.stopLoss, entryPrice);
  const slDistancePts = roundPx(
    Math.max(Math.abs(entryPrice - stopLoss), structuralSl.minAtrFloorDist),
    entryPrice
  );

  const [tp1R, tp2R, tp3R, tp4R] = microProfile.tpRMultiples;
  const tp1DistancePts = roundPx(slDistancePts * tp1R, entryPrice);
  const tp2DistancePts = roundPx(slDistancePts * tp2R, entryPrice);
  const tp3DistancePts = roundPx(slDistancePts * tp3R, entryPrice);
  const tp4DistancePts = roundPx(slDistancePts * tp4R, entryPrice);
  const beOffsetPts = isBtc
    ? Math.max(35, roundPx(entryPrice * 0.0005, entryPrice))
    : roundPx(entryPrice * 0.0005, entryPrice);

  const sign = isLongBias ? 1 : -1;
  const tp1Target = roundPx(entryPrice + sign * tp1DistancePts, entryPrice);
  const tp2Target = roundPx(entryPrice + sign * tp2DistancePts, entryPrice);
  const tp3Target = roundPx(entryPrice + sign * tp3DistancePts, entryPrice);
  const tp4Target = roundPx(entryPrice + sign * tp4DistancePts, entryPrice);
  const feeAdjustedBePrice = roundPx(entryPrice + sign * beOffsetPts, entryPrice);

  const statusLabel = filtersPassed
    ? `5M EMA 9/21 FRESH CROSS ${strictCross.triggeredDirection} (Bar +${activeBarsSinceCross} · ${ema9DistAtr5m.toFixed(2)}x ATR) · +$15 TARGET`
    : hasConfirmedCross
    ? `5M CROSS FILTERED (${rejectionReasons[0] || 'PENDING CLOSE / ATR'})`
    : `5M EMA 9/21 STANDBY · ${rejectionReasons[0] || 'AWAITING FRESH CLOSED CROSS'}`;

  return {
    hasConfirmedCross,
    filtersPassed,
    direction: strictCross.triggeredDirection,
    crossDirection,
    statusLabel,
    rejectionReasons,
    entryPrice,
    stopLoss,
    feeAdjustedBePrice,
    tp1Target,
    tp2Target,
    tp3Target,
    tp4Target,
    partialClosePct: 70,
    runnerPct: 30,
    ema9_5m: roundPx(ema9Cur, entryPrice),
    ema21_5m: roundPx(ema21Cur, entryPrice),
    ema21Prev2_5m: roundPx(ema21Prev2, entryPrice),
    ema21SlopeUp,
    ema21SlopeDown,
    ema50_15m: roundPx(ema50_15m, entryPrice),
    sessionVwap: roundPx(sessionVwap, entryPrice),
    adx14_5m,
    atr14_5m: roundPx(atr14_5m, entryPrice),
    barBodyConfirmed,
    vwapAligned,
    ema50Aligned,
    slDistancePts,
    tp1DistancePts,
    tp4DistancePts,
    beOffsetPts,
    barsSinceEmaCross: activeBarsSinceCross,
    isFreshCrossGrace: hasFreshClosedCross,
    microStructureConfirmed: microCrossStruct.structureConfirmed,
    microStructureTags: microCrossStruct.structureTags,
    closedCandleTime: strictCross.closedCandleTime,
    oppositeExitForLong: strictCross.oppositeExitForLong,
    oppositeExitForShort: strictCross.oppositeExitForShort,
  };
}

export interface CamarillaSnapback25Result {
  isValid: boolean;
  filtersPassed: boolean;
  direction: RegimeDirection;
  side: 'LONG' | 'SHORT' | 'NEUTRAL';
  adx14?: number;
  adxBelow18Passed?: boolean;
  rsi5m: number;
  rsi14_5m: number;
  pattern: 'PIN+' | 'ENG+' | 'PIN-' | 'ENG-' | 'NONE';
  patternTag: 'PIN+' | 'ENG+' | 'PIN-' | 'ENG-' | 'NONE';
  zoneMatched: string;
  activeZoneLabel: string;
  zoneTested: boolean;
  hasRejectionPattern: boolean;
  closeBackInsideZone?: boolean;
  rsiExtremePassed: boolean;
  opposing1hTrendBlocked?: boolean;
  opposing1hTrendReason?: string | null;
  netRrAfterCosts?: number;
  minNetRrRequired?: number;
  rrAfterCostsPassed?: boolean;
  autoPartialExits?: false;
  entryPrice: number;
  stopLoss: number;
  slPrice: number;
  feeAdjustedBePrice: number;
  tp1Target: number;
  tp2Target: number;
  tp3Target: number;
  tp4Target: number;
  tp1Price: number;
  tp2Price: number;
  tp3Price: number;
  tp4Price: number;
  ema21_5m: number;
  sessionVwap: number;
  atr14_5m: number;
  centralPivot: number;
  statusLabel: string;
  rejectionReasons: string[];
  /** Additive Snapback V2 dual-regime classification (Regime A/B/C + Volatility + Logs). */
  snapbackV2?: SnapbackV2Result;
}

/**
 * Evaluates the $25 Target (`Camarilla Snapback`) Mean-Reversion Strategy:
 * - Session goal: +$25.00 / +₹2,125, 15x Isolated
 * - LONG fade: L3 / L4 / PDL oversold zone + PIN+ or ENG+ candle + 5m RSI <= 32
 * - SHORT fade: H3 / H4 / PDH / Virgin CPR overbought zone + PIN- or ENG- candle + 5m RSI >= 68
 * - SL: 0.5 * atr5m beyond extreme wick
 * - TP1: VWAP / EMA21 + BE+Fees ratchet
 * - TP2: Central Pivot P
 */
export function evaluateCamarillaSnapback25(params: {
  symbol?: string;
  markPrice: number;
  candles5m: OhlcCandle[];
  candles1h?: OhlcCandle[];
  /** Explicit ADX(14) override (required < 18 for eligibility) */
  adx14?: number;
  /** Optional explicit strong opposing 1H trend state */
  htf1hStrongTrend?: 'STRONG_BULLISH' | 'STRONG_BEARISH' | 'NEUTRAL';
  l3: number;
  l4: number;
  pdl: number;
  h3: number;
  h4: number;
  pdh: number;
  centralPivot: number;
  virginCprZones?: Array<{ tc: number; bc: number; pivot: number; isVirgin?: boolean }>;
  useLastClosedBar?: boolean;
  /** Round-trip fee + GST + slippage fraction (default ~0.113% Delta Maker+Taker+18%GST+2bps slippage) */
  roundTripCostPct?: number;
  /** Minimum acceptable net reward-to-risk after fees and slippage (default 1.2) */
  minNetRr?: number;
  /** Optional external global volatility safety status (Part 2 / Part 3 Volatility Protection) */
  isVolatilityUnsafe?: boolean;
  volatilityRegime?: 'COMPRESSED' | 'NORMAL' | 'ELEVATED' | 'EXTREME';
  volatilityReason?: string | null;
}): CamarillaSnapback25Result {
  const sym = String(params.symbol || 'BTCUSDT').toUpperCase();
  const isBtc = sym.includes('BTC') || (!sym && params.markPrice >= 15000);
  const minNetRr =
    typeof params.minNetRr === 'number' && Number.isFinite(params.minNetRr) && params.minNetRr > 0
      ? params.minNetRr
      : 1.2;
  const roundTripCostPct =
    typeof params.roundTripCostPct === 'number' && Number.isFinite(params.roundTripCostPct) && params.roundTripCostPct >= 0
      ? params.roundTripCostPct
      : 0.00115; // Maker 0.02% + Taker 0.059% + 18% GST + 0.02% slippage

  const sorted5m = [...(params.candles5m || [])]
    .map((c) => ({ ...c, time: normalizeCandleTimeSec(c.time) }))
    .filter((c) => c.close > 0)
    .sort((a, b) => a.time - b.time);

  const latestMark =
    params.markPrice > 0
      ? params.markPrice
      : sorted5m[sorted5m.length - 1]?.close || 80000;

  if (sorted5m.length < 16) {
    const slDist = roundPx(latestMark * 0.0035, latestMark);
    const slPx = roundPx(latestMark - slDist, latestMark);
    const tp1Px = roundPx(latestMark + slDist * 1.2, latestMark);
    const tp2Px = roundPx(params.centralPivot > 0 ? params.centralPivot : latestMark + slDist * 2.0, latestMark);
    const tp3Px = roundPx(latestMark + slDist * 2.5, latestMark);
    const tp4Px = roundPx(latestMark + slDist * 3.0, latestMark);
    return {
      isValid: false,
      filtersPassed: false,
      direction: 'NEUTRAL',
      side: 'NEUTRAL',
      adx14: typeof params.adx14 === 'number' ? params.adx14 : 0,
      adxBelow18Passed: false,
      rsi5m: 50,
      rsi14_5m: 50,
      pattern: 'NONE',
      patternTag: 'NONE',
      zoneMatched: 'NONE',
      activeZoneLabel: 'NONE',
      zoneTested: false,
      hasRejectionPattern: false,
      closeBackInsideZone: false,
      rsiExtremePassed: false,
      opposing1hTrendBlocked: false,
      opposing1hTrendReason: null,
      netRrAfterCosts: 0,
      minNetRrRequired: minNetRr,
      rrAfterCostsPassed: false,
      autoPartialExits: false,
      entryPrice: roundPx(latestMark, latestMark),
      stopLoss: slPx,
      slPrice: slPx,
      feeAdjustedBePrice: roundPx(latestMark + (isBtc ? 35 : latestMark * 0.00042), latestMark),
      tp1Target: tp1Px,
      tp2Target: tp2Px,
      tp3Target: tp3Px,
      tp4Target: tp4Px,
      tp1Price: tp1Px,
      tp2Price: tp2Px,
      tp3Price: tp3Px,
      tp4Price: tp4Px,
      ema21_5m: roundPx(latestMark, latestMark),
      sessionVwap: roundPx(latestMark, latestMark),
      atr14_5m: slDist,
      centralPivot: roundPx(params.centralPivot || latestMark, latestMark),
      statusLabel: 'CAMARILLA SNAPBACK · INSUFFICIENT 5M BARS',
      rejectionReasons: ['Insufficient 5m candles (< 16 bars)'],
    };
  }

  const closedIdx =
    params.useLastClosedBar && sorted5m.length >= 17
      ? sorted5m.length - 2
      : sorted5m.length - 1;
  const prevIdx = Math.max(0, closedIdx - 1);

  const closes5m = sorted5m.map((c) => c.close);
  const ema21Arr = computeEmaSeries(closes5m, 21);
  const atr5mArr = computeAtrSeries(sorted5m, 14);
  const vwap5mArr = computeSessionVwapSeries(sorted5m);
  const rsi5mArr = computeRsiSeries(closes5m, 14);

  const bar = sorted5m[closedIdx];
  const prevBar = sorted5m[prevIdx];
  const ema21_5m = ema21Arr[closedIdx] || bar.close;
  const sessionVwap = vwap5mArr[closedIdx] || bar.close;
  const atr14_5m = atr5mArr[closedIdx] || (isBtc ? 80 : bar.close * 0.0025);
  const rsi5m = +(rsi5mArr[closedIdx] ?? 50).toFixed(1);

  // 1. ADX(14) < 18 Eligibility (strictly required; low ADX alone is never a signal)
  const hasExplicitAdx = typeof params.adx14 === 'number' && Number.isFinite(params.adx14) && params.adx14 > 0;
  const effectiveAdx14 = hasExplicitAdx ? +Number(params.adx14).toFixed(1) : 0;
  const adxBelow18Passed = !hasExplicitAdx || effectiveAdx14 < CAMARILLA_SNAPBACK_PARAMS.maxAdx;

  // 2. Opposing Strong 1H Trend Filter (avoid fading strong opposing 1H trends)
  let htf1hStrongTrend: 'STRONG_BULLISH' | 'STRONG_BEARISH' | 'NEUTRAL' = params.htf1hStrongTrend || 'NEUTRAL';
  if (htf1hStrongTrend === 'NEUTRAL' && Array.isArray(params.candles1h) && params.candles1h.length >= 22) {
    const sorted1h = [...params.candles1h]
      .map((c) => ({ ...c, time: normalizeCandleTimeSec(c.time) }))
      .filter((c) => c.close > 0)
      .sort((a, b) => a.time - b.time);
    const closed1h = sorted1h.length >= 23 ? sorted1h.slice(0, -1) : sorted1h;
    const c1hCloses = closed1h.map((c) => c.close);
    const e9_1h = computeEmaSeries(c1hCloses, 9);
    const e21_1h = computeEmaSeries(c1hCloses, 21);
    const e50_1h = computeEmaSeries(c1hCloses, Math.min(50, c1hCloses.length));
    const last1h = c1hCloses.length - 1;
    const prev1h = Math.max(0, last1h - 3);
    const slopePct1h = e21_1h[prev1h] > 0 ? ((e21_1h[last1h] - e21_1h[prev1h]) / e21_1h[prev1h]) * 100 : 0;
    if (
      c1hCloses[last1h] > e9_1h[last1h] &&
      e9_1h[last1h] > e21_1h[last1h] &&
      e21_1h[last1h] >= e50_1h[last1h] &&
      slopePct1h >= 0.35
    ) {
      htf1hStrongTrend = 'STRONG_BULLISH';
    } else if (
      c1hCloses[last1h] < e9_1h[last1h] &&
      e9_1h[last1h] < e21_1h[last1h] &&
      e21_1h[last1h] <= e50_1h[last1h] &&
      slopePct1h <= -0.35
    ) {
      htf1hStrongTrend = 'STRONG_BEARISH';
    }
  }

  const barRange = Math.max(0.0001, bar.high - bar.low);
  const bodySize = Math.abs(bar.close - bar.open);
  const lowerWick = Math.min(bar.open, bar.close) - bar.low;
  const upperWick = bar.high - Math.max(bar.open, bar.close);

  // Confirmed Pin Bar or Engulfing Rejection
  const isPinPlus = lowerWick >= barRange * 0.45 && bar.close >= bar.low + barRange * 0.55;
  const isEngPlus =
    bar.close > bar.open &&
    prevBar.close <= prevBar.open &&
    bar.close >= prevBar.open &&
    bodySize >= Math.abs(prevBar.close - prevBar.open) * 0.9;

  const isPinMinus = upperWick >= barRange * 0.45 && bar.close <= bar.high - barRange * 0.55;
  const isEngMinus =
    bar.close < bar.open &&
    prevBar.close >= prevBar.open &&
    bar.close <= prevBar.open &&
    bodySize >= Math.abs(prevBar.close - prevBar.open) * 0.9;

  // Test/sweep relevant Camarilla level AND close back above/below rejection zone
  const zoneTol = Math.max(atr14_5m * 0.45, bar.close * 0.0022);
  const closeReclaimSlack = Math.max(atr14_5m * 0.05, bar.close * 0.0002);

  const testedL3 = params.l3 > 0 && bar.low <= params.l3 + zoneTol;
  const closedAboveL3 = params.l3 > 0 && bar.close >= params.l3 - closeReclaimSlack;
  const nearL3 = testedL3 && closedAboveL3;

  const testedL4 = params.l4 > 0 && bar.low <= params.l4 + zoneTol;
  const closedAboveL4 = params.l4 > 0 && bar.close >= params.l4 - closeReclaimSlack;
  const nearL4 = testedL4 && closedAboveL4;

  const testedPdl = params.pdl > 0 && bar.low <= params.pdl + zoneTol;
  const closedAbovePdl = params.pdl > 0 && bar.close >= params.pdl - closeReclaimSlack;
  const nearPdl = testedPdl && closedAbovePdl;

  const testedH3 = params.h3 > 0 && bar.high >= params.h3 - zoneTol;
  const closedBelowH3 = params.h3 > 0 && bar.close <= params.h3 + closeReclaimSlack;
  const nearH3 = testedH3 && closedBelowH3;

  const testedH4 = params.h4 > 0 && bar.high >= params.h4 - zoneTol;
  const closedBelowH4 = params.h4 > 0 && bar.close <= params.h4 + closeReclaimSlack;
  const nearH4 = testedH4 && closedBelowH4;

  const testedPdh = params.pdh > 0 && bar.high >= params.pdh - zoneTol;
  const closedBelowPdh = params.pdh > 0 && bar.close <= params.pdh + closeReclaimSlack;
  const nearPdh = testedPdh && closedBelowPdh;

  const nearVirginCprCeiling = (params.virginCprZones || []).some(
    (z) =>
      z.isVirgin !== false &&
      z.pivot > bar.close * 0.995 &&
      bar.high >= Math.min(z.bc, z.tc) - zoneTol &&
      bar.close <= Math.max(z.bc, z.tc) + closeReclaimSlack
  );
  const nearVirginCprFloor = (params.virginCprZones || []).some(
    (z) =>
      z.isVirgin !== false &&
      z.pivot < bar.close * 1.005 &&
      bar.low <= Math.max(z.bc, z.tc) + zoneTol &&
      bar.close >= Math.min(z.bc, z.tc) - closeReclaimSlack
  );

  const anyLongZoneTouched = testedL3 || testedL4 || testedPdl || nearVirginCprFloor;
  const anyShortZoneTouched = testedH3 || testedH4 || testedPdh || nearVirginCprCeiling;
  const inOversoldZone = nearL3 || nearL4 || nearPdl || nearVirginCprFloor;
  const inOverboughtZone = nearH3 || nearH4 || nearPdh || nearVirginCprCeiling;

  const longZoneName = nearL3 ? 'L3' : nearL4 ? 'L4' : nearPdl ? 'PDL' : nearVirginCprFloor ? 'Virgin CPR' : 'L3/L4/PDL';
  const shortZoneName = nearH3 ? 'H3' : nearH4 ? 'H4' : nearPdh ? 'PDH' : nearVirginCprCeiling ? 'Virgin CPR' : 'H3/H4/PDH';

  const longPattern: 'PIN+' | 'ENG+' | 'NONE' = isPinPlus ? 'PIN+' : isEngPlus ? 'ENG+' : 'NONE';
  const shortPattern: 'PIN-' | 'ENG-' | 'NONE' = isPinMinus ? 'PIN-' : isEngMinus ? 'ENG-' : 'NONE';

  const longRsiOk = rsi5m <= CAMARILLA_SNAPBACK_PARAMS.rsiLongMax;
  const shortRsiOk = rsi5m >= CAMARILLA_SNAPBACK_PARAMS.rsiShortMin;

  const longOpposing1hBlocked = htf1hStrongTrend === 'STRONG_BEARISH';
  const shortOpposing1hBlocked = htf1hStrongTrend === 'STRONG_BULLISH';

  const rawLongQualified = adxBelow18Passed && inOversoldZone && longPattern !== 'NONE' && longRsiOk && !longOpposing1hBlocked;
  const rawShortQualified = adxBelow18Passed && inOverboughtZone && shortPattern !== 'NONE' && shortRsiOk && !shortOpposing1hBlocked;

  const preferLong =
    rawLongQualified ||
    (!rawShortQualified && (rsi5m < 50 || Math.abs(bar.close - params.l3) <= Math.abs(bar.close - params.h3)));

  const direction: RegimeDirection = rawLongQualified
    ? 'LONG'
    : rawShortQualified
    ? 'SHORT'
    : preferLong
    ? 'LONG'
    : 'SHORT';

  const isLong = direction === 'LONG';
  const pattern = isLong ? longPattern : shortPattern;
  const zoneMatched = isLong ? longZoneName : shortZoneName;
  const zoneTested = isLong ? anyLongZoneTouched : anyShortZoneTouched;
  const closeBackInsideZone = isLong ? inOversoldZone : inOverboughtZone;
  const hasRejectionPattern = pattern !== 'NONE';
  const rsiExtremePassed = isLong ? longRsiOk : shortRsiOk;
  const opposing1hTrendBlocked = isLong ? longOpposing1hBlocked : shortOpposing1hBlocked;
  const opposing1hTrendReason = opposing1hTrendBlocked
    ? isLong
      ? 'Opposing strong 1H bearish trend blocks LONG mean-reversion fade'
      : 'Opposing strong 1H bullish trend blocks SHORT mean-reversion fade'
    : null;

  const entryPrice = roundPx(bar.close, bar.close);
  const slBuffer = Math.max(
    0.5 * atr14_5m,
    entryPrice * 0.0025
  );
  const minRiskDist = Math.max(
    atr14_5m * 1.0,
    entryPrice * 0.003
  );
  const structuralSl = isLong ? Math.min(bar.low, entryPrice) - slBuffer : Math.max(bar.high, entryPrice) + slBuffer;
  const riskDist = Math.max(Math.abs(entryPrice - structuralSl), minRiskDist);
  const stopLoss = roundPx(isLong ? entryPrice - riskDist : entryPrice + riskDist, entryPrice);

  // Mean-reversion milestone targets (NOT automatic partial exits — connected to Full-Position Ratchet!)
  const pivotRef = params.centralPivot > 0 ? params.centralPivot : (params.h3 + params.l3) / 2;
  const meanRevTarget1 = isLong ? Math.max(sessionVwap, ema21_5m) : Math.min(sessionVwap, ema21_5m);
  const structuralMeanTarget = isLong
    ? Math.max(meanRevTarget1, pivotRef)
    : Math.min(meanRevTarget1, pivotRef);

  // Net Reward-to-Risk after fees and slippage measured to the actual mean-reversion target (Central Pivot / VWAP / EMA21)
  const frictionPerUnit = entryPrice * roundTripCostPct;
  const grossRewardToMean = isLong
    ? Math.max(0, structuralMeanTarget - entryPrice)
    : Math.max(0, entryPrice - structuralMeanTarget);
  const netRewardToMean = Math.max(0, grossRewardToMean - frictionPerUnit);
  const netRiskWithCosts = riskDist + frictionPerUnit;
  const netRrAfterCosts = netRiskWithCosts > 0 ? +(netRewardToMean / netRiskWithCosts).toFixed(2) : 0;
  const rrAfterCostsPassed = netRrAfterCosts >= minNetRr;

  const tp1Raw = isLong
    ? Math.max(entryPrice + riskDist * 1.5, meanRevTarget1)
    : Math.min(entryPrice - riskDist * 1.5, meanRevTarget1);
  const tp2Raw = isLong
    ? Math.max(tp1Raw + riskDist * 1.0, pivotRef)
    : Math.min(tp1Raw - riskDist * 1.0, pivotRef);
  const tp3Raw = isLong
    ? Math.max(tp2Raw + riskDist * 1.0, params.h3 > tp2Raw ? params.h3 : tp2Raw + riskDist * 1.0)
    : Math.min(tp2Raw - riskDist * 1.0, params.l3 < tp2Raw ? params.l3 : tp2Raw - riskDist * 1.0);
  const tp4Raw = isLong ? tp3Raw + riskDist * 1.0 : tp3Raw - riskDist * 1.0;

  const rejectionReasons: string[] = [];
  if (!adxBelow18Passed) {
    rejectionReasons.push(`ADX(14) ${effectiveAdx14.toFixed(1)} >= ${CAMARILLA_SNAPBACK_PARAMS.maxAdx} (trending regime)`);
  }
  if (opposing1hTrendBlocked && opposing1hTrendReason) {
    rejectionReasons.push(opposing1hTrendReason);
  }
  if (isLong) {
    if (!anyLongZoneTouched) rejectionReasons.push('Price did not test or sweep L3/L4/PDL support zone');
    else if (!inOversoldZone) rejectionReasons.push('Candle failed to close back above L3 rejection zone');
    if (longPattern === 'NONE') rejectionReasons.push('Awaiting confirmed 5m PIN+ or ENG+ rejection candle');
    if (!longRsiOk) rejectionReasons.push(`5m RSI (${rsi5m}) > ${CAMARILLA_SNAPBACK_PARAMS.rsiLongMax} oversold threshold`);
  } else {
    if (!anyShortZoneTouched) rejectionReasons.push('Price did not test or sweep H3/H4/PDH resistance zone');
    else if (!inOverboughtZone) rejectionReasons.push('Candle failed to close back below H3 rejection zone');
    if (shortPattern === 'NONE') rejectionReasons.push('Awaiting confirmed 5m PIN- or ENG- rejection candle');
    if (!shortRsiOk) rejectionReasons.push(`5m RSI (${rsi5m}) < ${CAMARILLA_SNAPBACK_PARAMS.rsiShortMin} overbought threshold`);
  }
  if (!rrAfterCostsPassed) {
    rejectionReasons.push(
      `Net R:R after fees & slippage (${netRrAfterCosts.toFixed(2)}R) < ${minNetRr.toFixed(2)}R minimum`
    );
  }

  const filtersPassed =
    (isLong ? rawLongQualified : rawShortQualified) &&
    rrAfterCostsPassed &&
    rejectionReasons.length === 0;

  const beOffsetPts = roundPx(Math.max(frictionPerUnit, entryPrice * 0.00045), entryPrice);
  const feeAdjustedBePrice = roundPx(isLong ? entryPrice + beOffsetPts : entryPrice - beOffsetPts, entryPrice);

  const statusLabel = filtersPassed
    ? `CAMARILLA SNAPBACK ${direction} (${zoneMatched} · ${pattern} · RSI ${rsi5m} · Net ${netRrAfterCosts.toFixed(2)}R)`
    : `CAMARILLA SNAPBACK BLOCKED (${zoneMatched} · RSI ${rsi5m}) · ${rejectionReasons[0] || 'AWAITING FADE'}`;

  const tp1Px = roundPx(tp1Raw, entryPrice);
  const tp2Px = roundPx(tp2Raw, entryPrice);
  const tp3Px = roundPx(tp3Raw, entryPrice);
  const tp4Px = roundPx(tp4Raw, entryPrice);

  // Additive Snapback V2 Dual-Regime Intelligence Engine (reuses already-computed closed bars, RSI, ATR, ADX, L3/H3)
  const closedSlice5m = sorted5m.slice(0, closedIdx + 1);
  const rsiSlice5m = rsi5mArr.slice(0, closedIdx + 1);
  const snapbackV2 = evaluateSnapbackV2Regime({
    symbol: sym,
    timeframe: '5m',
    closedCandles5m: closedSlice5m,
    rsiSeries5m: rsiSlice5m,
    adx14: effectiveAdx14,
    atr14_5m,
    l3: params.l3,
    h3: params.h3,
    isVolatilityUnsafe: params.isVolatilityUnsafe,
    volatilityRegime: params.volatilityRegime,
    volatilityReason: params.volatilityReason,
    rsiLongMax: CAMARILLA_SNAPBACK_PARAMS.rsiLongMax,
    rsiShortMin: CAMARILLA_SNAPBACK_PARAMS.rsiShortMin,
    rangeReversal: {
      filtersPassed,
      direction,
      zoneMatched,
      pattern,
      rsi5m,
      stopLoss,
      entryPrice,
      rrAfterCostsPassed,
      rejectionReasons,
    },
  });

  return {
    isValid: filtersPassed,
    filtersPassed,
    direction,
    side: filtersPassed ? direction : direction,
    adx14: effectiveAdx14,
    adxBelow18Passed,
    rsi5m,
    rsi14_5m: rsi5m,
    pattern,
    patternTag: pattern,
    zoneMatched,
    activeZoneLabel: zoneMatched,
    zoneTested,
    hasRejectionPattern,
    closeBackInsideZone,
    rsiExtremePassed,
    opposing1hTrendBlocked,
    opposing1hTrendReason,
    netRrAfterCosts,
    minNetRrRequired: minNetRr,
    rrAfterCostsPassed,
    autoPartialExits: false,
    entryPrice,
    stopLoss,
    slPrice: stopLoss,
    feeAdjustedBePrice,
    tp1Target: tp1Px,
    tp2Target: tp2Px,
    tp3Target: tp3Px,
    tp4Target: tp4Px,
    tp1Price: tp1Px,
    tp2Price: tp2Px,
    tp3Price: tp3Px,
    tp4Price: tp4Px,
    ema21_5m: roundPx(ema21_5m, entryPrice),
    sessionVwap: roundPx(sessionVwap, entryPrice),
    atr14_5m: roundPx(atr14_5m, entryPrice),
    centralPivot: roundPx(pivotRef, entryPrice),
    statusLabel,
    rejectionReasons,
    snapbackV2,
  };
}

export interface AutoRegimeStrategyScores {
  mtf50Score: number;      // 0..100% for $50 Target (15m MTF Pullback)
  camarilla25Score: number; // 0..100% for $25 Target (Camarilla Snapback)
  ema15Score: number;      // 0..100% for $15 Target (5m EMA 9/21 Cross)
}

export interface AutoRegimeEvaluationResult {
  recommendedMode: SniperStrategyMode;
  highestScoringMode: SniperStrategyMode;
  scores: AutoRegimeStrategyScores;
  suitabilityStripText: string;
  shouldSwitch: boolean;
  switchLogReason: string;
  routeReason: 'STRONG TREND ROUTED' | 'NARROW CPR BREAKOUT ROUTED' | 'RANGE / WIDE CPR ROUTED' | 'SMC FVG SWEEP ROUTED';
  badgeLabel: string;
  adx15m: number;
  adx5m: number;
  dailyCprWidthPct: number;
  priceAlignedWith15mEma50AndVwap: boolean;
  camarillaDisabledByTrend?: boolean;
}

/**
 * Evaluates live market direction & volatility on every 5m candle close using the deterministic
 * 4-tier AUTO REGIME priority hierarchy:
 *   Priority 1: SMC_FVG_SWEEP         (valid, non-expired, non-invalidated 1H 24-bar volume CRT sweep)
 *   Priority 2: UNIFIED_MTF_PULLBACK  ($50 SWING when ADX(14) >= 22 OR 5M CPR >= cprThresholdPct)
 *   Priority 3: CAMARILLA_SNAPBACK_25 ($25 SNAP when valid SNAP mean-reversion/pullback regime)
 *   Priority 4: EMA_9_21_MOMENTUM_5M  ($15 MICRO narrow-range fallback)
 */
export function evaluateAutoRegimeRouter(params: {
  markPrice: number;
  adx15m: number;
  adx5m: number;
  dailyCprWidthPct: number;
  cpr5mWidthPct?: number;
  is15mMtfAligned?: boolean;
  ema50_15m: number;
  sessionVwap: number;
  currentMode?: SniperStrategyMode;
  autoRegimeEnabled?: boolean;
  hasActive1hCrtSweep?: boolean;
  is1hCrtSweepExpired?: boolean;
  is1hCrtSweepInvalidated?: boolean;
  active1hCrtBias?: 'BULLISH' | 'BEARISH' | 'NEUTRAL' | null;
  hasValidSnapRegime?: boolean;
  preferPaSniper25?: boolean;
  hasValidPaStructureRegime?: boolean;
  hasValidMarketData?: boolean;
  cprThresholdPct?: number | null;
}): AutoRegimeEvaluationResult {
  const {
    markPrice,
    adx15m,
    adx5m,
    dailyCprWidthPct,
    cpr5mWidthPct,
    is15mMtfAligned,
    ema50_15m,
    sessionVwap,
    currentMode,
    autoRegimeEnabled,
    hasActive1hCrtSweep,
    is1hCrtSweepExpired,
    is1hCrtSweepInvalidated,
    active1hCrtBias,
    hasValidSnapRegime,
    preferPaSniper25,
    hasValidPaStructureRegime,
    hasValidMarketData,
    cprThresholdPct,
  } = params;
  const aboveBoth = markPrice > ema50_15m && markPrice > sessionVwap;
  const belowBoth = markPrice < ema50_15m && markPrice < sessionVwap;
  const priceAlignedWith15mEma50AndVwap = aboveBoth || belowBoth;

  const clampScore = (v: number) => Math.max(12, Math.min(98, Math.round(v)));

  const effectiveAdx = adx15m > 0 ? adx15m : adx5m;
  const hasValidAdx = Number.isFinite(effectiveAdx) && effectiveAdx > 0;
  const dataInvalid = hasValidMarketData === false || !hasValidAdx;
  const effectiveCpr5mWidth =
    typeof cpr5mWidthPct === 'number' && Number.isFinite(cpr5mWidthPct) && cpr5mWidthPct > 0
      ? cpr5mWidthPct
      : dailyCprWidthPct;
  const effectiveCprThresholdPct = clampAutoRegimeCprThresholdPct(cprThresholdPct);
  const isWideCprSwing =
    Number.isFinite(effectiveCpr5mWidth) &&
    effectiveCpr5mWidth > 0 &&
    effectiveCpr5mWidth >= effectiveCprThresholdPct;
  const paRoutingActive = Boolean(preferPaSniper25 && typeof hasValidPaStructureRegime === 'boolean');
  const isSwingPriority2 = paRoutingActive
    ? isWideCprSwing || (!hasValidPaStructureRegime && hasValidAdx && effectiveAdx >= 22)
    : hasValidAdx && (effectiveAdx >= 22 || isWideCprSwing);
  const isRangeAdx = hasValidAdx && effectiveAdx < 18;
  const isSnapPriority3 = paRoutingActive
    ? !isWideCprSwing && hasValidPaStructureRegime === true
    : !isSwingPriority2 &&
      (hasValidSnapRegime === true || (hasValidSnapRegime === undefined && isRangeAdx));
  const camarillaDisabledByTrend = paRoutingActive
    ? !hasValidPaStructureRegime
    : isSwingPriority2 || effectiveAdx >= 18;
  const isNarrow5mCpr = effectiveCpr5mWidth < effectiveCprThresholdPct;
  const mtf15mTrendAligned =
    typeof is15mMtfAligned === 'boolean' ? is15mMtfAligned : priceAlignedWith15mEma50AndVwap;

  // 1. $50 Swing (Priority 2: ADX >= 22 OR 5M CPR >= threshold)
  let rawMtf50 = 28;
  if (isSwingPriority2) {
    rawMtf50 = 86 + Math.min(12, Math.max(0, effectiveAdx - 22) * 1.1);
    if (mtf15mTrendAligned) rawMtf50 += 3;
    if (isWideCprSwing) rawMtf50 += 2;
  } else if (hasValidAdx && effectiveAdx >= 18) {
    rawMtf50 = 52 + Math.min(16, (effectiveAdx - 18) * 3.0);
  } else {
    rawMtf50 = 22 + Math.max(0, (effectiveAdx - 10) * 1.5);
  }

  // 2. $15 Micro (Priority 4: narrow-range fallback when 5M CPR < threshold)
  let rawEma15 = 28;
  if (!isSwingPriority2 && !isSnapPriority3) {
    rawEma15 = 86 + (isNarrow5mCpr ? 8 : 2);
  } else if (isSwingPriority2) {
    rawEma15 = 56 + (isNarrow5mCpr ? 8 : 0);
  } else {
    rawEma15 = 30 + (isNarrow5mCpr ? 8 : 0);
  }

  // 3. $25 Snapback (Priority 3: valid SNAP mean-reversion/pullback regime)
  let rawCam25 = 12;
  if (isSnapPriority3) {
    rawCam25 = 86 + Math.min(12, Math.max(0, 18 - effectiveAdx) * 1.6);
  } else {
    rawCam25 = 12;
  }

  // Enforce deterministic priority score dominance (P2 > P3 > P4)
  if (isSwingPriority2) {
    rawMtf50 = Math.max(rawMtf50, 86, rawEma15 + 16, rawCam25 + 24);
    rawCam25 = 12;
  } else if (isSnapPriority3) {
    rawCam25 = Math.max(rawCam25, 86, rawMtf50 + 18, rawEma15 + 18);
  } else if (hasValidAdx) {
    rawEma15 = Math.max(rawEma15, 86, rawMtf50 + 16, rawCam25 + 24);
    rawCam25 = 12;
  }

  const scores: AutoRegimeStrategyScores = {
    mtf50Score: clampScore(rawMtf50),
    camarilla25Score: clampScore(rawCam25),
    ema15Score: clampScore(rawEma15),
  };

  const scoreForMode = (m: SniperStrategyMode) =>
    m === 'SMC_FVG_SWEEP'
      ? scores.mtf50Score
      : m === 'UNIFIED_MTF_PULLBACK'
      ? scores.mtf50Score
      : m === 'PA_SNIPER_25' || m === 'CAMARILLA_SNAPBACK_25'
      ? scores.camarilla25Score
      : scores.ema15Score;

  const highestScoringMode: SniperStrategyMode = dataInvalid
    ? currentMode || 'EMA_9_21_MOMENTUM_5M'
    : isSwingPriority2
    ? 'UNIFIED_MTF_PULLBACK'
    : isSnapPriority3
    ? preferPaSniper25 || currentMode === 'PA_SNIPER_25'
      ? 'PA_SNIPER_25'
      : 'CAMARILLA_SNAPBACK_25'
    : 'EMA_9_21_MOMENTUM_5M';

  const highestScore = scoreForMode(highestScoringMode);
  const currentScore = currentMode ? scoreForMode(currentMode) : 0;
  const leadOverCurrent = currentMode ? highestScore - currentScore : 100;
  const isAutoMode = autoRegimeEnabled === true;
  const hasValidSweep =
    hasActive1hCrtSweep === true &&
    is1hCrtSweepExpired !== true &&
    is1hCrtSweepInvalidated !== true;
  const isIndependentSmcSelected = !isAutoMode && currentMode === 'SMC_FVG_SWEEP';
  const isAutoSmcSweepActive = isAutoMode && hasValidSweep;
  const isAutoSmcFallback = isAutoMode && currentMode === 'SMC_FVG_SWEEP' && !hasValidSweep;
  const autoSmcFallbackTarget: SniperStrategyMode =
    isWideCprSwing || (hasValidAdx && effectiveAdx >= 22)
      ? 'UNIFIED_MTF_PULLBACK'
      : hasValidSnapRegime === true
      ? currentMode === 'PA_SNIPER_25'
        ? 'PA_SNIPER_25'
        : 'CAMARILLA_SNAPBACK_25'
      : 'EMA_9_21_MOMENTUM_5M';
  const forceExitCamarillaInTrend =
    camarillaDisabledByTrend && currentMode === 'CAMARILLA_SNAPBACK_25';
  const shouldSwitch = dataInvalid || isIndependentSmcSelected
    ? false
    : isAutoSmcSweepActive
    ? currentMode !== 'SMC_FVG_SWEEP'
    : isAutoSmcFallback
    ? true
    : !currentMode ||
      forceExitCamarillaInTrend ||
      (highestScoringMode !== currentMode && leadOverCurrent >= 10);

  const recommendedMode = dataInvalid
    ? currentMode || 'EMA_9_21_MOMENTUM_5M'
    : isIndependentSmcSelected || isAutoSmcSweepActive
    ? 'SMC_FVG_SWEEP'
    : isAutoSmcFallback
    ? autoSmcFallbackTarget
    : shouldSwitch
    ? highestScoringMode
    : (currentMode || highestScoringMode);

  const modeMeta = (m: SniperStrategyMode) => {
    if (dataInvalid) {
      return {
        routeReason: 'RANGE / WIDE CPR ROUTED' as const,
        badgeLabel: `DATA UNAVAILABLE · HOLDING ${m}`,
        switchLogReason: `Missing/stale market data — holding last confirmed ${m} (new entries blocked)`,
      };
    }
    if (m === 'SMC_FVG_SWEEP') {
      if (isAutoSmcSweepActive) {
        const biasTag =
          active1hCrtBias && active1hCrtBias !== 'NEUTRAL' ? ` · ${active1hCrtBias}` : '';
        return {
          routeReason: 'SMC FVG SWEEP ROUTED' as const,
          badgeLabel: `AUTO-ROUTED [P1]: SMC FVG SWEEP · 1H CRT ACTIVE${biasTag}`,
          switchLogReason: `AUTO REGIME [P1] → SMC_FVG_SWEEP (active 1H 24-bar volume CRT sweep${biasTag})`,
        };
      }
      return {
        routeReason: 'SMC FVG SWEEP ROUTED' as const,
        badgeLabel: `SMC FVG SWEEP · INDEPENDENT (ADX ${effectiveAdx.toFixed(1)})`,
        switchLogReason: `SMC FVG SWEEP Independent Mode (Liquidity Sweep + 50% FVG CE)`,
      };
    }
    if (m === 'UNIFIED_MTF_PULLBACK') {
      const trig = isWideCprSwing
        ? `5M CPR ${effectiveCpr5mWidth.toFixed(2)}% ≥ ${effectiveCprThresholdPct.toFixed(2)}%`
        : `ADX ${effectiveAdx.toFixed(1)} ≥ 22`;
      return {
        routeReason: 'STRONG TREND ROUTED' as const,
        badgeLabel: `AUTO-ROUTED [P2]: $50 SWING (${trig})`,
        switchLogReason: `AUTO REGIME [P2] → $50 SWING (${trig})`,
      };
    }
    if (m === 'EMA_9_21_MOMENTUM_5M') {
      return {
        routeReason: 'NARROW CPR BREAKOUT ROUTED' as const,
        badgeLabel: `AUTO-ROUTED [P4]: $15 MICRO (CPR ${effectiveCpr5mWidth.toFixed(2)}% < ${effectiveCprThresholdPct.toFixed(2)}%)`,
        switchLogReason: `AUTO REGIME [P4] → $15 MICRO (narrow-range fallback · CPR ${effectiveCpr5mWidth.toFixed(2)}% < ${effectiveCprThresholdPct.toFixed(2)}%)`,
      };
    }
    if (m === 'PA_SNIPER_25') {
      return {
        routeReason: 'RANGE / WIDE CPR ROUTED' as const,
        badgeLabel: `$25 PA SNIPER — PURE PRICE ACTION`,
        switchLogReason: `$25 PA SNIPER — Pure Price Action (Liquidity Sweep + CHoCH/BOS + FVG)`,
      };
    }
    return {
      routeReason: 'RANGE / WIDE CPR ROUTED' as const,
      badgeLabel: `AUTO-ROUTED [P3]: $25 S/R PIVOT (ADX ${effectiveAdx.toFixed(1)} < 18)`,
      switchLogReason: `AUTO REGIME [P3] → $25 S/R PIVOT (valid range/mean-reversion · ADX ${effectiveAdx.toFixed(1)} < 18)`,
    };
  };

  const meta = modeMeta(recommendedMode);
  const suitabilityStripText = `$50 Swing (ADX≥22|CPR≥${effectiveCprThresholdPct.toFixed(2)}%): ${scores.mtf50Score}% · $25 Snap (Range): ${camarillaDisabledByTrend ? 'OFF' : `${scores.camarilla25Score}%`} · $15 Micro (Fallback): ${scores.ema15Score}%`;

  return {
    recommendedMode,
    highestScoringMode,
    scores,
    suitabilityStripText,
    shouldSwitch,
    switchLogReason: meta.switchLogReason,
    routeReason: meta.routeReason,
    badgeLabel: meta.badgeLabel,
    adx15m,
    adx5m,
    dailyCprWidthPct,
    priceAlignedWith15mEma50AndVwap,
    camarillaDisabledByTrend,
  };
}



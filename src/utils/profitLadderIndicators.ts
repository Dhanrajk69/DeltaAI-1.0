import { evaluateMarketRegime, type UnifiedMarketRegime } from './regimeGates';
import { roundPrice } from './profitLadderMath';

export interface Closed5mEmaAtrSnapshot {
  ema9: number;
  ema21: number;
  atr5m: number;
  closedCandleTime: number;
  closedClose: number;
  isValid: boolean;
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
  prevEma20: number;
  prevEma21: number;
  prevClose: number;
  prevOpen: number;
  closedEma9: number;
  closedEma20: number;
  closedEma21: number;
  closedOpen: number;
  closedClose: number;
  closedVwap: number;
  closedCandleTime: number;
  atr5m: number;
  longCross: boolean;
  shortCross: boolean;
  longReclaimConfirmed: boolean;
  shortRejectionConfirmed: boolean;
  oppositeLongCrossExit: boolean;
  oppositeShortCrossExit: boolean;
  isValid: boolean;
}

export function computeClosed5mEmaCrossover(rawCandles5m: any[]): Closed5mEmaCrossoverSnapshot {
  if (!Array.isArray(rawCandles5m) || rawCandles5m.length < 5) {
    return {
      prevEma9: 0,
      prevEma20: 0,
      prevEma21: 0,
      prevClose: 0,
      prevOpen: 0,
      closedEma9: 0,
      closedEma20: 0,
      closedEma21: 0,
      closedOpen: 0,
      closedClose: 0,
      closedVwap: 0,
      closedCandleTime: 0,
      atr5m: 0,
      longCross: false,
      shortCross: false,
      longReclaimConfirmed: false,
      shortRejectionConfirmed: false,
      oppositeLongCrossExit: false,
      oppositeShortCrossExit: false,
      isValid: false,
    };
  }

  const normalized: Array<{ time: number; open: number; high: number; low: number; close: number; volume?: number }> = [];
  for (const c of rawCandles5m) {
    if (!c) continue;
    const rawTime = Number(c.time ?? c.timestamp ?? c.t ?? 0);
    const timeSec = rawTime > 1e12 ? Math.floor(rawTime / 1000) : Math.floor(rawTime);
    const high = Number(c.high ?? c.h ?? 0);
    const low = Number(c.low ?? c.l ?? 0);
    const close = Number(c.close ?? c.c ?? 0);
    const open = Number(c.open ?? c.o ?? c.close ?? 0);
    const volume = Number(c.volume ?? c.v ?? 1);
    if (timeSec > 0 && Number.isFinite(high) && Number.isFinite(low) && Number.isFinite(close) && close > 0) {
      normalized.push({ time: timeSec, open, high, low, close, volume });
    }
  }

  if (normalized.length < 5) {
    return {
      prevEma9: 0,
      prevEma20: 0,
      prevEma21: 0,
      prevClose: 0,
      prevOpen: 0,
      closedEma9: 0,
      closedEma20: 0,
      closedEma21: 0,
      closedOpen: 0,
      closedClose: 0,
      closedVwap: 0,
      closedCandleTime: 0,
      atr5m: 0,
      longCross: false,
      shortCross: false,
      longReclaimConfirmed: false,
      shortRejectionConfirmed: false,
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
      prevEma20: 0,
      prevEma21: 0,
      prevClose: 0,
      prevOpen: 0,
      closedEma9: 0,
      closedEma20: 0,
      closedEma21: 0,
      closedOpen: 0,
      closedClose: 0,
      closedVwap: 0,
      closedCandleTime: 0,
      atr5m: 0,
      longCross: false,
      shortCross: false,
      longReclaimConfirmed: false,
      shortRejectionConfirmed: false,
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
  const ema20Series = calcEmaSeries(closes, 20);
  const ema21Series = calcEmaSeries(closes, 21);

  const n = closedBars.length;
  const closedBar = closedBars[n - 1];
  const prevBar = closedBars[n - 2];
  const closedEma9 = ema9Series[n - 1];
  const closedEma20 = ema20Series[n - 1];
  const closedEma21 = ema21Series[n - 1];
  const prevEma9 = ema9Series[n - 2];
  const prevEma20 = ema20Series[n - 2];
  const prevEma21 = ema21Series[n - 2];
  const prevClose = prevBar.close;
  const prevOpen = prevBar.open;
  const lastClose = closedBar.close;
  const lastOpen = closedBar.open;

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

  // Requirement 3: CLOSED REJECTION / RECLAIM CANDLE CONFIRMATION (NO INTRABAR WICK TRAPS)
  // - LONG: prevClose <= prevEma9 && lastClose > lastEma9 && lastClose > lastOpen
  // - SHORT: prevClose >= prevEma9 && lastClose < lastEma9 && lastClose < lastOpen
  const longReclaimConfirmed =
    prevClose <= prevEma9 &&
    lastClose > closedEma9 &&
    lastClose > lastOpen;

  const shortRejectionConfirmed =
    prevClose >= prevEma9 &&
    lastClose < closedEma9 &&
    lastClose < lastOpen;

  const longCross =
    prevEma9 <= prevEma21 &&
    closedEma9 > closedEma21 &&
    lastClose > closedEma9 &&
    lastClose > closedVwap &&
    longReclaimConfirmed;

  const shortCross =
    prevEma9 >= prevEma21 &&
    closedEma9 < closedEma21 &&
    lastClose < closedEma9 &&
    lastClose < closedVwap &&
    shortRejectionConfirmed;

  const oppositeLongCrossExit = prevEma9 >= prevEma21 && closedEma9 < closedEma21;
  const oppositeShortCrossExit = prevEma9 <= prevEma21 && closedEma9 > closedEma21;

  return {
    prevEma9: roundPrice(prevEma9, closedBar.close),
    prevEma20: roundPrice(prevEma20, closedBar.close),
    prevEma21: roundPrice(prevEma21, closedBar.close),
    prevClose: roundPrice(prevClose, closedBar.close),
    prevOpen: roundPrice(prevOpen, closedBar.close),
    closedEma9: roundPrice(closedEma9, closedBar.close),
    closedEma20: roundPrice(closedEma20, closedBar.close),
    closedEma21: roundPrice(closedEma21, closedBar.close),
    closedOpen: roundPrice(lastOpen, closedBar.close),
    closedClose: closedBar.close,
    closedVwap: roundPrice(closedVwap, closedBar.close),
    closedCandleTime: closedBar.time,
    atr5m: roundPrice(atr5m, closedBar.close),
    longCross,
    shortCross,
    longReclaimConfirmed,
    shortRejectionConfirmed,
    oppositeLongCrossExit,
    oppositeShortCrossExit,
    isValid: closedEma9 > 0 && closedEma21 > 0,
  };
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

export interface Closed15mMtfTrendResult {
  isValid: boolean;
  closedClose: number;
  ema20: number;
  ema50: number;
  adx14: number;
  prevAdx14?: number;
  unifiedRegime?: UnifiedMarketRegime;
  perpAllowed?: boolean;
  maxAtrMultiplier?: 0.8 | 1.0;
  isUptrend: boolean;   // 15m close > 15m EMA20 && 15m EMA20 > 15m EMA50
  isDowntrend: boolean; // 15m close < 15m EMA20 && 15m EMA20 < 15m EMA50
  isChoppy: boolean;    // !regimeEval.perpAllowed (RANGE_THETA: adx < 15 || (adx < 18 && adx <= prevAdx))
  longAllowed: boolean; // isUptrend && !isChoppy
  shortAllowed: boolean;// isDowntrend && !isChoppy
  reason: string;
}

/**
 * Requirement 1: STRICT MULTI-TIMEFRAME TREND FILTER (15M + 5M ALIGNMENT)
 * - Only allow LONG entries when 15m close > 15m EMA20 AND 15m EMA20 > 15m EMA50 (confirmed uptrend).
 * - Only allow SHORT entries when 15m close < 15m EMA20 AND 15m EMA20 < 15m EMA50 (confirmed downtrend).
 * - Uses unified evaluateMarketRegime: blocks directional perpetuals only in RANGE_THETA (ADX < 15 or flat < 18).
 */
export function computeClosed15mMtfTrend(rawCandles15m: any[]): Closed15mMtfTrendResult {
  if (!Array.isArray(rawCandles15m) || rawCandles15m.length < 15) {
    return {
      isValid: false,
      closedClose: 0,
      ema20: 0,
      ema50: 0,
      adx14: 0,
      prevAdx14: 0,
      unifiedRegime: 'RANGE_THETA',
      perpAllowed: false,
      maxAtrMultiplier: 0.8,
      isUptrend: false,
      isDowntrend: false,
      isChoppy: true,
      longAllowed: false,
      shortAllowed: false,
      reason: 'Insufficient 15m candles (< 15 bars)',
    };
  }

  const normalized = rawCandles15m
    .map((c) => ({
      time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
      open: Number(c?.open ?? c?.o ?? c?.close ?? 0),
      high: Number(c?.high ?? c?.h ?? 0),
      low: Number(c?.low ?? c?.l ?? 0),
      close: Number(c?.close ?? c?.c ?? 0),
      volume: Number(c?.volume ?? c?.v ?? 1),
    }))
    .filter((c) => c.time > 0 && c.close > 0 && c.high > 0 && c.low > 0)
    .sort((a, b) => a.time - b.time);

  const deduped: typeof normalized = [];
  for (const bar of normalized) {
    if (deduped.length > 0 && deduped[deduped.length - 1].time === bar.time) {
      deduped[deduped.length - 1] = bar;
    } else {
      deduped.push(bar);
    }
  }

  // Strictly evaluate on closed 15m bars
  const closedBars = deduped.length >= 2 ? deduped.slice(0, -1) : deduped;
  if (closedBars.length < 10) {
    return {
      isValid: false,
      closedClose: 0,
      ema20: 0,
      ema50: 0,
      adx14: 0,
      isUptrend: false,
      isDowntrend: false,
      isChoppy: true,
      longAllowed: false,
      shortAllowed: false,
      reason: 'Insufficient closed 15m bars (< 10 bars)',
    };
  }

  const closes = closedBars.map((b) => b.close);
  const lastClosedBar = closedBars[closedBars.length - 1];
  const closedClose = lastClosedBar.close;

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

  const ema20 = roundPrice(calcEma(closes, 20), closedClose);
  const ema50 = roundPrice(calcEma(closes, 50), closedClose);

  // Unified ADX(14) regime classification on closed 15m candles
  const adxRes = computeClosedAdx14(rawCandles15m);
  const adx14 = adxRes.isValid ? adxRes.adx14 : 0;
  const prevAdx14 = adxRes.isValid ? adxRes.prevAdx14 : adx14;
  const regimeEval = evaluateMarketRegime({ adx: adx14, prevAdx: prevAdx14 });
  const isChoppy = !regimeEval.perpAllowed;

  // Strict uptrend and downtrend rules
  const isUptrend = closedClose > ema20 && ema20 > ema50;
  const isDowntrend = closedClose < ema20 && ema20 < ema50;

  const longAllowed = isUptrend && !isChoppy;
  const shortAllowed = isDowntrend && !isChoppy;

  let reason = '';
  if (isChoppy) {
    reason = `15m ${regimeEval.regimeLabel}: ADX(14) ${adx14.toFixed(1)} (prev ${prevAdx14.toFixed(1)})`;
  } else if (isUptrend) {
    reason = `15m Uptrend (${regimeEval.shortLabel}): Close (${closedClose}) > EMA20 (${ema20}) > EMA50 (${ema50})`;
  } else if (isDowntrend) {
    reason = `15m Downtrend (${regimeEval.shortLabel}): Close (${closedClose}) < EMA20 (${ema20}) < EMA50 (${ema50})`;
  } else {
    reason = `15m MTF Flat/Divergent (${regimeEval.shortLabel}): EMA20 ${ema20}, EMA50 ${ema50}, Close ${closedClose}`;
  }

  return {
    isValid: ema20 > 0 && ema50 > 0,
    closedClose,
    ema20,
    ema50,
    adx14,
    prevAdx14,
    unifiedRegime: regimeEval.regime,
    perpAllowed: regimeEval.perpAllowed,
    maxAtrMultiplier: regimeEval.maxAtrMultiplier,
    isUptrend,
    isDowntrend,
    isChoppy,
    longAllowed,
    shortAllowed,
    reason,
  };
}

export interface AntiExhaustionPullbackZoneResult {
  isLongExhausted: boolean;
  isShortExhausted: boolean;
  longEma20Stretched: boolean;
  shortEma20Stretched: boolean;
  longVwapStretched: boolean;
  shortVwapStretched: boolean;
  ema20Dist: number;
  vwapDist: number;
  atr14_5m: number;
  maxAtrMultiplier: number;
  emaDistanceAtr: number;
  maxPullbackThreshold: number;
  isWithinLongZone: boolean;
  isWithinShortZone: boolean;
  reason?: string;
}

/**
 * Requirement 2: DYNAMIC ANTI-EXHAUSTION PULLBACK ZONE (<= 0.8x ATR when ADX < 22, <= 1.0x ATR when ADX >= 22)
 * - Uses unified maxAtrMultiplier from evaluateMarketRegime.
 */
export function evaluateAntiExhaustionPullbackZone(
  closedClose: number,
  emaRef: number,
  closedVwap: number,
  atr14_5m: number,
  maxAtrMultiplier = 0.8
): AntiExhaustionPullbackZoneResult {
  const safeMult = Number.isFinite(maxAtrMultiplier) && maxAtrMultiplier > 0 ? maxAtrMultiplier : 0.8;
  const maxThreshold = atr14_5m > 0 ? safeMult * atr14_5m : 0;
  const ema20DistLong = closedClose - emaRef;
  const ema20DistShort = emaRef - closedClose;
  const vwapDistLong = closedClose - closedVwap;
  const vwapDistShort = closedVwap - closedClose;
  const emaDistanceAtr =
    atr14_5m > 0 && emaRef > 0 && closedClose > 0
      ? +(Math.abs(closedClose - emaRef) / Math.max(atr14_5m, 0.0001)).toFixed(3)
      : 0;

  const longEma20Stretched = maxThreshold > 0 && ema20DistLong > maxThreshold;
  const shortEma20Stretched = maxThreshold > 0 && ema20DistShort > maxThreshold;
  const longVwapStretched = maxThreshold > 0 && vwapDistLong > maxThreshold;
  const shortVwapStretched = maxThreshold > 0 && vwapDistShort > maxThreshold;

  const isLongExhausted = longEma20Stretched || longVwapStretched;
  const isShortExhausted = shortEma20Stretched || shortVwapStretched;

  const multStr = `${safeMult.toFixed(1)}x`;
  let reason = `Pullback Zone Clear (<= ${multStr} ATR)`;
  if (longEma20Stretched) {
    reason = `Exhaustion Top Blocked: Close - EMA (${ema20DistLong.toFixed(1)}) > ${multStr} ATR (${maxThreshold.toFixed(1)})`;
  } else if (shortEma20Stretched) {
    reason = `Exhaustion Bottom Blocked: EMA - Close (${ema20DistShort.toFixed(1)}) > ${multStr} ATR (${maxThreshold.toFixed(1)})`;
  } else if (longVwapStretched) {
    reason = `Exhaustion Top Blocked: Close - VWAP (${vwapDistLong.toFixed(1)}) > ${multStr} ATR (${maxThreshold.toFixed(1)})`;
  } else if (shortVwapStretched) {
    reason = `Exhaustion Bottom Blocked: VWAP - Close (${vwapDistShort.toFixed(1)}) > ${multStr} ATR (${maxThreshold.toFixed(1)})`;
  }

  return {
    isLongExhausted,
    isShortExhausted,
    longEma20Stretched,
    shortEma20Stretched,
    longVwapStretched,
    shortVwapStretched,
    ema20Dist: closedClose - emaRef,
    vwapDist: closedClose - closedVwap,
    atr14_5m,
    maxAtrMultiplier: safeMult,
    emaDistanceAtr,
    maxPullbackThreshold: maxThreshold,
    isWithinLongZone: !isLongExhausted,
    isWithinShortZone: !isShortExhausted,
    reason,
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
 * Computes closed-bar 1H EMA(50) Macro Trend Filter for directional strategies
 * ($50 Target 15m MTF Pullback & $25 Target Camarilla Snapback):
 * - LONG  entries strictly require 1H Close > 1H EMA50
 * - SHORT entries strictly require 1H Close < 1H EMA50
 * Prevents counter-trend falling-knife entries during strong macro trends.
 */
export function computeClosed1hEma50Trend(rawCandles1h: any[]): {
  isValid: boolean;
  close1h: number;
  ema50_1h: number;
  longAllowed: boolean;
  shortAllowed: boolean;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
} {
  if (!Array.isArray(rawCandles1h) || rawCandles1h.length < 52) {
    return {
      isValid: false,
      close1h: 0,
      ema50_1h: 0,
      longAllowed: false,
      shortAllowed: false,
      direction: 'NEUTRAL',
    };
  }
  const normalized = rawCandles1h
    .map((c) => ({
      time: Number(c?.time ?? c?.timestamp ?? c?.t ?? 0),
      close: Number(c?.close ?? c?.c ?? 0),
    }))
    .filter((c) => c.time > 0 && c.close > 0)
    .sort((a, b) => a.time - b.time);

  // Drop the currently forming 1H candle to avoid repainting / lookahead
  const closed = normalized.length >= 2 ? normalized.slice(0, -1) : normalized;
  const period = 50;
  if (closed.length < period) {
    return {
      isValid: false,
      close1h: 0,
      ema50_1h: 0,
      longAllowed: false,
      shortAllowed: false,
      direction: 'NEUTRAL',
    };
  }

  let ema = 0;
  for (let i = 0; i < period; i++) ema += closed[i].close;
  ema /= period;
  const k = 2 / (period + 1);
  for (let i = period; i < closed.length; i++) {
    ema = closed[i].close * k + ema * (1 - k);
  }

  const close1h = closed[closed.length - 1].close;
  const roundedEma50 = roundPrice(ema, close1h);
  const longAllowed = close1h > ema;
  const shortAllowed = close1h < ema;
  const direction: 'LONG' | 'SHORT' | 'NEUTRAL' = longAllowed
    ? 'LONG'
    : shortAllowed
    ? 'SHORT'
    : 'NEUTRAL';

  return {
    isValid: ema > 0 && close1h > 0,
    close1h: roundPrice(close1h, close1h),
    ema50_1h: roundedEma50,
    longAllowed,
    shortAllowed,
    direction,
  };
}

/**
 * Computes closed 5m Volume vs 20-bar Volume SMA ratio.
 * Trend-following entries require latest closed 5m volume >= 1.2x SMA(20).
 */
export function computeClosed5mVolumeRatio(
  rawCandles5m: any[],
  minRatio = 1.2
): {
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
    passed: ratio >= minRatio,
  };
}

/**
 * Computes Wilder ADX(14) & previous bar ADX(14) on closed candles and classifies via unified evaluateMarketRegime:
 * - 'RANGE_THETA':     adx < 15 || (adx < 18 && adx <= prevAdx)
 * - 'EARLY_EXPANSION': adx >= 15 && adx < 18 && adx > prevAdx
 * - 'MODERATE_TREND':  adx >= 18 && adx < 22
 * - 'STRONG_TREND':    adx >= 22
 */
export function computeClosedAdx14(rawCandles: any[]): {
  isValid: boolean;
  adx14: number;
  prevAdx14: number;
  plusDi: number;
  minusDi: number;
  regime: 'TREND_FOLLOWING' | 'CAMARILLA_MEAN_REVERSION' | 'TRANSITION';
  unifiedRegime: UnifiedMarketRegime;
  perpAllowed: boolean;
  maxAtrMultiplier: 0.8 | 1.0;
} {
  if (!Array.isArray(rawCandles) || rawCandles.length < 20) {
    return {
      isValid: false,
      adx14: 0,
      prevAdx14: 0,
      plusDi: 0,
      minusDi: 0,
      regime: 'TRANSITION',
      unifiedRegime: 'RANGE_THETA',
      perpAllowed: false,
      maxAtrMultiplier: 0.8,
    };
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
    return {
      isValid: false,
      adx14: 0,
      prevAdx14: 0,
      plusDi: 0,
      minusDi: 0,
      regime: 'TRANSITION',
      unifiedRegime: 'RANGE_THETA',
      perpAllowed: false,
      maxAtrMultiplier: 0.8,
    };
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
    return {
      isValid: false,
      adx14: 0,
      prevAdx14: 0,
      plusDi: 0,
      minusDi: 0,
      regime: 'TRANSITION',
      unifiedRegime: 'RANGE_THETA',
      perpAllowed: false,
      maxAtrMultiplier: 0.8,
    };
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
  let prevAdx14 = 0;
  if (dxList.length >= period) {
    let adx = dxList.slice(0, period).reduce((a, b) => a + b, 0) / period;
    let prevAdx = adx;
    for (let i = period; i < dxList.length; i++) {
      prevAdx = adx;
      adx = (adx * (period - 1) + dxList[i]) / period;
    }
    adx14 = +adx.toFixed(1);
    prevAdx14 = +prevAdx.toFixed(1);
  } else if (dxList.length > 0) {
    const avg = dxList.reduce((a, b) => a + b, 0) / dxList.length;
    const prevAvg =
      dxList.length > 1
        ? dxList.slice(0, -1).reduce((a, b) => a + b, 0) / (dxList.length - 1)
        : avg;
    adx14 = +avg.toFixed(1);
    prevAdx14 = +prevAvg.toFixed(1);
  }

  const unifiedEval = evaluateMarketRegime({ adx: adx14, prevAdx: prevAdx14 });
  const regime: 'TREND_FOLLOWING' | 'CAMARILLA_MEAN_REVERSION' | 'TRANSITION' =
    unifiedEval.regime === 'STRONG_TREND' || unifiedEval.regime === 'MODERATE_TREND'
      ? 'TREND_FOLLOWING'
      : unifiedEval.regime === 'EARLY_EXPANSION'
      ? 'TRANSITION'
      : 'CAMARILLA_MEAN_REVERSION';

  return {
    isValid: adx14 > 0,
    adx14,
    prevAdx14,
    plusDi: +lastPlusDi.toFixed(1),
    minusDi: +lastMinusDi.toFixed(1),
    regime,
    unifiedRegime: unifiedEval.regime,
    perpAllowed: unifiedEval.perpAllowed,
    maxAtrMultiplier: unifiedEval.maxAtrMultiplier,
  };
}

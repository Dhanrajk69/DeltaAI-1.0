import type { Candle } from '../types';
import type { Normalized1DCandle } from './dailyAnchorUtils';

export type Ema7dRegime = 'BULLISH' | 'BEARISH';

export interface Ema7dPoint {
  ema7d: number;
  regime: Ema7dRegime;
  deltaPct: number;
}

export interface Ema7dSegment {
  regime: Ema7dRegime;
  points: Array<{ index: number; value: number }>;
}

export interface Ema7dTransition {
  index: number;
  time: number;
  price: number;
  fromRegime: Ema7dRegime;
  toRegime: Ema7dRegime;
}

export const DEFAULT_EMA7D_BULL_COLOR = '#10B981';
export const DEFAULT_EMA7D_BEAR_COLOR = '#F87171';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const EMA_7D_PERIOD = 7;
const EMA_7D_K = 2 / (EMA_7D_PERIOD + 1); // 0.25

function roundPrice(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return +val.toFixed(val >= 100 ? 2 : 4);
}

/**
 * Computes a true 7-day EMA across any chart timeframe (1m through 1D),
 * anchoring intraday bars to official settled UTC daily closes so the
 * developing 7-day EMA updates smoothly on every bar and matches the exact
 * 1D 7-period EMA at each daily close.
 */
export function compute7DayEmaSeries(
  candles: Candle[],
  timeframe: string,
  dailyCandles1d: Normalized1DCandle[] = []
): Ema7dPoint[] {
  if (!Array.isArray(candles) || candles.length === 0) return [];

  const normTf = String(timeframe || '5m').trim().toUpperCase();
  const sortedDaily = [...(dailyCandles1d || [])]
    .filter((d) => d && d.timeMs > 0 && d.close > 0)
    .sort((a, b) => a.timeMs - b.timeMs);

  const emaValues: number[] = new Array(candles.length);

  if (normTf === '1D' || normTf === 'D') {
    // Seed from historical 1D bars strictly earlier than candles[0] when available
    const firstCandleDay = Math.floor(candles[0].time / ONE_DAY_MS) * ONE_DAY_MS;
    const preHistory = sortedDaily.filter((d) => d.timeMs < firstCandleDay);

    let runningEma: number;
    if (preHistory.length > 0) {
      const seedLen = Math.min(EMA_7D_PERIOD, preHistory.length);
      runningEma =
        preHistory.slice(0, seedLen).reduce((sum, d) => sum + d.close, 0) / seedLen;
      for (let i = seedLen; i < preHistory.length; i++) {
        runningEma = preHistory[i].close * EMA_7D_K + runningEma * (1 - EMA_7D_K);
      }
      for (let i = 0; i < candles.length; i++) {
        runningEma = candles[i].close * EMA_7D_K + runningEma * (1 - EMA_7D_K);
        emaValues[i] = roundPrice(runningEma);
      }
    } else {
      runningEma = candles[0].close;
      for (let i = 0; i < candles.length; i++) {
        runningEma =
          i === 0
            ? candles[0].close
            : candles[i].close * EMA_7D_K + runningEma * (1 - EMA_7D_K);
        emaValues[i] = roundPrice(runningEma);
      }
    }
  } else if (sortedDaily.length >= 2) {
    // Roll official 7-day EMA across UTC daily candles
    const settledDailyEma: Array<{ dayStartMs: number; ema: number }> = [];
    const seedLen = Math.min(EMA_7D_PERIOD, sortedDaily.length);
    let dailyEma =
      sortedDaily.slice(0, seedLen).reduce((sum, d) => sum + d.close, 0) / seedLen;

    for (let i = 0; i < sortedDaily.length; i++) {
      if (i >= seedLen) {
        dailyEma = sortedDaily[i].close * EMA_7D_K + dailyEma * (1 - EMA_7D_K);
      } else if (i > 0) {
        // Progressive warmup for early days
        const partialAvg =
          sortedDaily.slice(0, i + 1).reduce((sum, d) => sum + d.close, 0) / (i + 1);
        dailyEma = partialAvg;
      } else {
        dailyEma = sortedDaily[0].close;
      }
      settledDailyEma.push({ dayStartMs: sortedDaily[i].timeMs, ema: dailyEma });
    }

    // For each intraday candle on UTC day D, project developing 7D EMA from prior settled UTC day's 7D EMA
    let dailyPtr = 0;
    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const barDayStart = Math.floor(c.time / ONE_DAY_MS) * ONE_DAY_MS;

      // Advance pointer to the latest daily candle strictly before barDayStart
      while (
        dailyPtr + 1 < settledDailyEma.length &&
        settledDailyEma[dailyPtr + 1].dayStartMs < barDayStart
      ) {
        dailyPtr += 1;
      }

      const prevAnchor =
        settledDailyEma[dailyPtr].dayStartMs < barDayStart
          ? settledDailyEma[dailyPtr].ema
          : settledDailyEma[0].ema;

      const developing7dEma = c.close * EMA_7D_K + prevAnchor * (1 - EMA_7D_K);
      emaValues[i] = roundPrice(developing7dEma);
    }
  } else {
    // Immediate fallback before 1D cache resolves: compute 7-period EMA over visible bars
    let fallbackEma = candles[0].close;
    for (let i = 0; i < candles.length; i++) {
      fallbackEma =
        i === 0
          ? candles[0].close
          : candles[i].close * EMA_7D_K + fallbackEma * (1 - EMA_7D_K);
      emaValues[i] = roundPrice(fallbackEma);
    }
  }

  return candles.map((c, i) => {
    const ema7d = emaValues[i];
    const prevEma = i > 0 ? emaValues[i - 1] : ema7d;
    const isBullish =
      c.close > ema7d || (Math.abs(c.close - ema7d) < 1e-8 && ema7d >= prevEma);
    const regime: Ema7dRegime = isBullish ? 'BULLISH' : 'BEARISH';
    const deltaPct = ema7d > 0 ? +(((c.close - ema7d) / ema7d) * 100).toFixed(2) : 0;
    return { ema7d, regime, deltaPct };
  });
}

/**
 * Splits a candle series with `ema7d` and `ema7dRegime` into contiguous
 * color-coded polyline segments (sharing boundary vertices for seamless joins)
 * and identifies exact regime-flip transition points.
 */
export function buildEma7dRegimeSegments(
  candles: Array<{ time: number; ema7d?: number; ema7dRegime?: Ema7dRegime }>
): { segments: Ema7dSegment[]; transitions: Ema7dTransition[] } {
  const segments: Ema7dSegment[] = [];
  const transitions: Ema7dTransition[] = [];

  if (!Array.isArray(candles) || candles.length === 0) {
    return { segments, transitions };
  }

  let currentSeg: Ema7dSegment | null = null;
  let prevPoint: { index: number; value: number; regime: Ema7dRegime } | null = null;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (typeof c.ema7d !== 'number' || !Number.isFinite(c.ema7d) || c.ema7d <= 0) {
      continue;
    }
    const regime: Ema7dRegime = c.ema7dRegime || 'BULLISH';

    if (!currentSeg) {
      currentSeg = { regime, points: [{ index: i, value: c.ema7d }] };
      segments.push(currentSeg);
    } else if (currentSeg.regime === regime) {
      currentSeg.points.push({ index: i, value: c.ema7d });
    } else {
      // Regime flipped: bridge cleanly from previous vertex so there is zero gap in the line
      if (prevPoint) {
        transitions.push({
          index: i,
          time: c.time,
          price: c.ema7d,
          fromRegime: prevPoint.regime,
          toRegime: regime,
        });
        currentSeg = {
          regime,
          points: [
            { index: prevPoint.index, value: prevPoint.value },
            { index: i, value: c.ema7d },
          ],
        };
      } else {
        currentSeg = { regime, points: [{ index: i, value: c.ema7d }] };
      }
      segments.push(currentSeg);
    }

    prevPoint = { index: i, value: c.ema7d, regime };
  }

  return { segments, transitions };
}

/**
 * Pure, visual-only Trading Desk chart indicator:
 * Squeeze Momentum Indicator [LazyBear] (BB 20, 2.0 / KC 20, 1.5 True Range)
 *
 * Strictly presentation-only: NEVER imported by Risk Gates, AUTO-PILOT,
 * Sniper Engine, Options Lab, or any backend execution module.
 */

export interface BasicOhlcvBar {
  time: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export type SqueezeBarColor = 'LIME' | 'GREEN' | 'RED' | 'MAROON';

export interface SqueezeMomentumPoint {
  value?: number;
  prevValue?: number;
  color?: SqueezeBarColor;
  sqzOn: boolean;
  sqzOff: boolean;
  noSqz: boolean;
  state: 'ON' | 'OFF' | 'NONE';
}

/**
 * TradingView-compatible linear regression value at offset 0 over the last `length` points:
 * linreg(src, length, 0) = intercept + slope * (length - 1).
 */
function linregAtEnd(values: ReadonlyArray<number>, endIndex: number, length: number): number | undefined {
  if (length <= 0 || endIndex < length - 1) return undefined;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  const start = endIndex - length + 1;
  for (let i = 0; i < length; i++) {
    const y = values[start + i];
    if (!Number.isFinite(y)) return undefined;
    sumX += i;
    sumY += y;
    sumXY += i * y;
    sumXX += i * i;
  }
  const denom = length * sumXX - sumX * sumX;
  if (denom === 0) return sumY / length;
  const slope = (length * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / length;
  return intercept + slope * (length - 1);
}

/**
 * Implements LazyBear's Squeeze Momentum Indicator:
 * - Bollinger Bands: length = 20, mult = 2.0 (population stdev)
 * - Keltner Channels: length = 20, mult = 1.5 (SMA of True Range)
 * - sqzOn  = lowerBB > lowerKC && upperBB < upperKC (compression -> black dot)
 * - sqzOff = lowerBB < lowerKC && upperBB > upperKC (release -> grey dot)
 * - Momentum = linreg(close - avg(avg(highest(high, kcLen), lowest(low, kcLen)), sma(close, kcLen)), kcLen, 0)
 */
export function computeSqueezeMomentum(
  candles: ReadonlyArray<Pick<BasicOhlcvBar, 'high' | 'low' | 'close'>>,
  options?: {
    bbLength?: number;
    bbMult?: number;
    kcLength?: number;
    kcMult?: number;
  }
): SqueezeMomentumPoint[] {
  const n = candles?.length ?? 0;
  if (n === 0) return [];

  const bbLen = options?.bbLength ?? 20;
  const bbMult = options?.bbMult ?? 2.0;
  const kcLen = options?.kcLength ?? 20;
  const kcMult = options?.kcMult ?? 1.5;

  const tr: number[] = new Array(n);
  const deltaSrc: number[] = new Array(n).fill(Number.NaN);
  const out: SqueezeMomentumPoint[] = new Array(n);

  let bbSum = 0;
  let bbSumSq = 0;
  let kcCloseSum = 0;
  let kcTrSum = 0;
  let prevVal: number | undefined;

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const prevClose = i > 0 ? candles[i - 1].close : c.close;
    const barTr =
      i === 0
        ? c.high - c.low
        : Math.max(
            c.high - c.low,
            Math.abs(c.high - prevClose),
            Math.abs(c.low - prevClose)
          );
    tr[i] = Number.isFinite(barTr) && barTr >= 0 ? barTr : 0;

    // BB sliding window
    bbSum += c.close;
    bbSumSq += c.close * c.close;
    if (i >= bbLen) {
      const oldBb = candles[i - bbLen].close;
      bbSum -= oldBb;
      bbSumSq -= oldBb * oldBb;
    }

    // KC sliding window
    kcCloseSum += c.close;
    kcTrSum += tr[i];
    if (i >= kcLen) {
      kcCloseSum -= candles[i - kcLen].close;
      kcTrSum -= tr[i - kcLen];
    }

    let sqzOn = false;
    let sqzOff = false;
    let noSqz = true;

    if (i >= bbLen - 1 && i >= kcLen - 1) {
      const basis = bbSum / bbLen;
      const variance = Math.max(0, bbSumSq / bbLen - basis * basis);
      const dev = bbMult * Math.sqrt(variance);
      const upperBB = basis + dev;
      const lowerBB = basis - dev;

      const ma = kcCloseSum / kcLen;
      const rangema = kcTrSum / kcLen;
      const upperKC = ma + rangema * kcMult;
      const lowerKC = ma - rangema * kcMult;

      sqzOn = lowerBB > lowerKC && upperBB < upperKC;
      sqzOff = lowerBB < lowerKC && upperBB > upperKC;
      noSqz = !sqzOn && !sqzOff;
    }

    if (i >= kcLen - 1) {
      let hi = -Infinity;
      let lo = Infinity;
      for (let j = i - kcLen + 1; j <= i; j++) {
        if (candles[j].high > hi) hi = candles[j].high;
        if (candles[j].low < lo) lo = candles[j].low;
      }
      const ma = kcCloseSum / kcLen;
      const midDonchian = (hi + lo) / 2;
      deltaSrc[i] = c.close - (midDonchian + ma) / 2;
    }

    const regVal = linregAtEnd(deltaSrc, i, kcLen);
    let value: number | undefined;
    let color: SqueezeBarColor | undefined;

    if (regVal !== undefined && Number.isFinite(regVal)) {
      value = +regVal.toFixed(4);
      const cmpPrev = prevVal ?? 0;
      if (value > 0) {
        color = value > cmpPrev ? 'LIME' : 'GREEN';
      } else {
        color = value < cmpPrev ? 'RED' : 'MAROON';
      }
    }

    out[i] = {
      value,
      prevValue: prevVal,
      color,
      sqzOn,
      sqzOff,
      noSqz,
      state: sqzOn ? 'ON' : sqzOff ? 'OFF' : 'NONE',
    };

    if (value !== undefined) {
      prevVal = value;
    }
  }

  return out;
}

import {
  type OhlcCandle,
  computeAdxSeries,
  computeAtrSeries,
  computeEmaSeries,
  computeRsiSeries,
  computeSessionVwapSeries,
  normalizeCandleTimeSec,
  resampleCandlesToBucketSec,
} from '../utils/aiMatrixEngine';
import { computeCandleBlockCpr, computeCprRegime } from '../utils/camarillaUtils';
import { dedupeAndSortCandles, isCandleSeriesStaleOrMismatched } from '../utils/candleHistory';
import { detectFairValueGaps } from '../utils/fvgDetector';
import {
  analyzeCandlestickIntelligence,
  analyzeLiquidity,
  analyzeMarketStructure,
  analyzeSupportResistance,
  getClosedCandles,
} from '../utils/priceActionEngine';
import {
  MICRO_15_RISK_RULES,
  computeRolling5mCprWidthPct,
  evaluateStrictMicro15EmaCross,
} from '../utils/strategyContext';

export {
  computeAdxSeries,
  computeAtrSeries,
  computeEmaSeries,
  computeRsiSeries,
  computeSessionVwapSeries,
  normalizeCandleTimeSec,
  resampleCandlesToBucketSec,
  computeCandleBlockCpr,
  computeCprRegime,
  dedupeAndSortCandles,
  isCandleSeriesStaleOrMismatched,
  detectFairValueGaps,
  analyzeCandlestickIntelligence,
  analyzeLiquidity,
  analyzeMarketStructure,
  analyzeSupportResistance,
  getClosedCandles,
  MICRO_15_RISK_RULES,
  computeRolling5mCprWidthPct,
  evaluateStrictMicro15EmaCross,
};

export interface AdxWithDiPoint {
  adx: number;
  plusDi: number;
  minusDi: number;
}

/**
 * Non-duplicating Wilder ADX + +DI / -DI helper wrapping the exact Wilder smoothing math
 * used in `aiMatrixEngine.computeAdxSeries`, exposing +DI and -DI for MTF directional consistency checks.
 */
export function computeAdxWithDiSeries(candles: OhlcCandle[], period = 14): AdxWithDiPoint[] {
  const n = candles.length;
  const out: AdxWithDiPoint[] = Array.from({ length: n }, () => ({ adx: 0, plusDi: 0, minusDi: 0 }));
  if (n < 2) return out;

  const trArr = new Array<number>(n).fill(0);
  const plusDmArr = new Array<number>(n).fill(0);
  const minusDmArr = new Array<number>(n).fill(0);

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

  const dxArr = new Array<number>(n).fill(0);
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
      out[i].plusDi = +plusDi.toFixed(2);
      out[i].minusDi = +minusDi.toFixed(2);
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
  if (seedCount > 0) adx /= seedCount;

  for (let i = initEnd; i < n; i += 1) {
    if (i <= adxStart) {
      out[i].adx = +dxArr[i].toFixed(2);
    } else {
      adx = (adx * (period - 1) + dxArr[i]) / period;
      out[i].adx = +adx.toFixed(2);
    }
  }
  return out;
}

export function normalizeAndSortMicroCandles(raw: ReadonlyArray<OhlcCandle> | null | undefined): OhlcCandle[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const mapped: OhlcCandle[] = [];
  for (const c of raw) {
    if (!c) continue;
    const t = normalizeCandleTimeSec(Number(c.time));
    const open = Number(c.open);
    const high = Number(c.high);
    const low = Number(c.low);
    const close = Number(c.close);
    const volume = Number(c.volume ?? 0);
    if (!Number.isFinite(t) || t <= 0 || !Number.isFinite(close) || close <= 0) continue;
    if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low)) continue;
    mapped.push({
      time: t,
      open,
      high: Math.max(high, open, close),
      low: Math.min(low, open, close),
      close,
      volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
    });
  }
  return dedupeAndSortCandles(mapped);
}

export function extractClosedMicroCandles(
  raw: ReadonlyArray<OhlcCandle> | null | undefined,
  candlesAreClosed = false
): OhlcCandle[] {
  const sorted = normalizeAndSortMicroCandles(raw);
  if (sorted.length === 0) return [];
  if (candlesAreClosed) return sorted;
  return getClosedCandles(sorted, true);
}

export function isMicroTimeframeStale(
  closedCandles: ReadonlyArray<OhlcCandle>,
  timeframeSec: number,
  nowMs: number,
  maxAllowedStaleBars = 3
): boolean {
  if (closedCandles.length === 0) return true;
  const lastSec = closedCandles[closedCandles.length - 1].time;
  const ageSec = Math.floor(nowMs / 1000) - lastSec;
  // Closed candle is naturally >= 1 bar old, allow forming bar + grace bars
  return ageSec > timeframeSec * (maxAllowedStaleBars + 1);
}

export function buildMicroClosedBarCacheKey(
  symbol: string,
  timeframe: '4H' | '1H' | '15M' | '5M',
  closedCandles: ReadonlyArray<OhlcCandle>
): string {
  const last = closedCandles[closedCandles.length - 1];
  const prev = closedCandles.length >= 2 ? closedCandles[closedCandles.length - 2] : undefined;
  return `${symbol.toUpperCase()}|${timeframe}|${closedCandles.length}|${last?.time ?? 0}|${last?.close ?? 0}|${prev?.time ?? 0}`;
}

export function createClosedCandleCache<T>(maxEntries = 128) {
  const map = new Map<string, T>();
  return {
    get(key: string): T | undefined {
      return map.get(key);
    },
    set(key: string, value: T): T {
      if (map.size >= maxEntries) {
        const firstKey = map.keys().next().value;
        if (firstKey !== undefined) map.delete(firstKey);
      }
      map.set(key, Object.freeze(value) as T);
      return value;
    },
    clear() {
      map.clear();
    },
    size() {
      return map.size;
    },
  };
}

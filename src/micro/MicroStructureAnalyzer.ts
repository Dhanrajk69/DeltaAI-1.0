import type { OhlcCandle } from '../utils/aiMatrixEngine';
import {
  analyzeLiquidity,
  analyzeMarketStructure,
  analyzeSupportResistance,
  buildMicroClosedBarCacheKey,
  computeAtrSeries,
  computeEmaSeries,
  createClosedCandleCache,
  extractClosedMicroCandles,
  isMicroTimeframeStale,
} from './indicatorBridge';
import type { Micro1HStructure, Micro1HStructureAnalysis } from './types';

const ONE_HOUR_SEC = 3_600;
const MIN_1H_BARS = 24;

const cache1h = createClosedCandleCache<Micro1HStructureAnalysis>(128);

export function clearMicro1hCache(): void {
  cache1h.clear();
}

/**
 * MicroStructureAnalyzer — 1H Causal Market Structure Validation.
 * - Uses strictly closed 1H candles (zero look-ahead).
 * - Evaluates BOS/CHoCH, HH/HL/LH/LL swings, liquidity sweeps, EMA alignment,
 *   S&R levels, and continuation vs exhaustion.
 */
export function analyzeMicro1hStructure(params: {
  symbol: string;
  candles1h?: OhlcCandle[] | null;
  nowMs?: number;
  candlesAreClosed?: boolean;
}): Micro1HStructureAnalysis {
  const symbol = String(params.symbol || 'BTCUSD').toUpperCase();
  const nowMs = params.nowMs ?? Date.now();
  const closed = extractClosedMicroCandles(params.candles1h, Boolean(params.candlesAreClosed));

  if (closed.length < MIN_1H_BARS) {
    return Object.freeze({
      timeframe: '1H',
      structure: 'MIXED_STRUCTURE',
      lastStructureEvent: 'NONE',
      hasBosBull: false,
      hasBosBear: false,
      hasChochBull: false,
      hasChochBear: false,
      hhHlCount: 0,
      lhLlCount: 0,
      liquiditySweepSide: 'NONE',
      ema9: 0,
      ema21: 0,
      emaAligned: 'NEUTRAL',
      exhaustionDetected: false,
      continuationIntact: false,
      nearestSupport: null,
      nearestResistance: null,
      lastClosedTimeSec: closed.length > 0 ? closed[closed.length - 1].time : 0,
      candleCount: closed.length,
      dataValid: false,
      isStale: false,
      isMissing: true,
      evidence: [`1H closed candles insufficient (${closed.length}/${MIN_1H_BARS} required)`],
      fromCache: false,
    });
  }

  const isStale = isMicroTimeframeStale(closed, ONE_HOUR_SEC, nowMs, 3);
  const cacheKey = `${buildMicroClosedBarCacheKey(symbol, '1H', closed)}|${isStale ? 'S' : 'F'}`;
  const hit = cache1h.get(cacheKey);
  if (hit) {
    return { ...hit, fromCache: true };
  }

  const closes = closed.map((c) => c.close);
  const lastIdx = closed.length - 1;
  const lastCandle = closed[lastIdx];
  const lastClose = lastCandle.close;

  const ema9Series = computeEmaSeries(closes, 9);
  const ema21Series = computeEmaSeries(closes, 21);
  const atrSeries = computeAtrSeries(closed, 14);
  const ema9 = +ema9Series[lastIdx].toFixed(4);
  const ema21 = +ema21Series[lastIdx].toFixed(4);
  const atr1h = Math.max(atrSeries[lastIdx] || 0, lastClose * 0.002);

  const ms = analyzeMarketStructure(closed, { useLastClosedBar: false });
  const liquidity = analyzeLiquidity(closed, { useLastClosedBar: false });
  const srLevels = analyzeSupportResistance(closed, { useLastClosedBar: false });

  const latestBos = ms.bosEvents[ms.bosEvents.length - 1];
  const latestChoch = ms.chochEvents[ms.chochEvents.length - 1];
  const hasBosBull = Boolean(latestBos && latestBos.type === 'BULL' && (!latestChoch || latestBos.index >= latestChoch.index));
  const hasBosBear = Boolean(latestBos && latestBos.type === 'BEAR' && (!latestChoch || latestBos.index >= latestChoch.index));
  const hasChochBull = Boolean(latestChoch && latestChoch.type === 'BULL' && (!latestBos || latestChoch.index >= latestBos.index));
  const hasChochBear = Boolean(latestChoch && latestChoch.type === 'BEAR' && (!latestBos || latestChoch.index >= latestBos.index));

  const hhHlCount =
    ms.swingHighs.slice(-3).filter((s) => s.label === 'HH').length +
    ms.swingLows.slice(-3).filter((s) => s.label === 'HL').length;
  const lhLlCount =
    ms.swingHighs.slice(-3).filter((s) => s.label === 'LH').length +
    ms.swingLows.slice(-3).filter((s) => s.label === 'LL').length;

  const recentSslSweep = liquidity.find(
    (l) => l.swept && l.sweptByReclaim && (l.type === 'SSL' || l.type === 'EQL')
  );
  const recentBslSweep = liquidity.find(
    (l) => l.swept && l.sweptByReclaim && (l.type === 'BSL' || l.type === 'EQH')
  );
  const liquiditySweepSide: 'BULLISH_SSL_SWEEP' | 'BEARISH_BSL_SWEEP' | 'NONE' = recentSslSweep
    ? 'BULLISH_SSL_SWEEP'
    : recentBslSweep
    ? 'BEARISH_BSL_SWEEP'
    : 'NONE';

  const emaAligned: 'BULLISH' | 'BEARISH' | 'NEUTRAL' =
    ema9 > ema21 && lastClose >= ema21
      ? 'BULLISH'
      : ema9 < ema21 && lastClose <= ema21
      ? 'BEARISH'
      : 'NEUTRAL';

  // Exhaustion check: wide blow-off candle (> 2.2x ATR) with opposing long wick > 50% of range
  const range = Math.max(0.0001, lastCandle.high - lastCandle.low);
  const upperWick = lastCandle.high - Math.max(lastCandle.open, lastCandle.close);
  const lowerWick = Math.min(lastCandle.open, lastCandle.close) - lastCandle.low;
  const exhaustionDetected =
    range > atr1h * 2.2 &&
    ((emaAligned === 'BULLISH' && upperWick / range > 0.5) ||
      (emaAligned === 'BEARISH' && lowerWick / range > 0.5));

  let structure: Micro1HStructure = 'MIXED_STRUCTURE';
  if (
    ms.trendBias === 'BULLISH' &&
    (hasBosBull || hasChochBull || hhHlCount >= 2) &&
    emaAligned !== 'BEARISH'
  ) {
    structure = 'BULLISH_STRUCTURE';
  } else if (
    ms.trendBias === 'BEARISH' &&
    (hasBosBear || hasChochBear || lhLlCount >= 2) &&
    emaAligned !== 'BULLISH'
  ) {
    structure = 'BEARISH_STRUCTURE';
  }

  const continuationIntact =
    !exhaustionDetected &&
    ((structure === 'BULLISH_STRUCTURE' && emaAligned === 'BULLISH') ||
      (structure === 'BEARISH_STRUCTURE' && emaAligned === 'BEARISH'));

  const supportsBelow = srLevels
    .filter((l) => (l.type === 'DEMAND' || l.type === 'PDL' || l.type === 'PWL' || l.type === 'BREAKOUT_RETEST') && l.priceHigh <= lastClose)
    .map((l) => ({ price: (l.priceLow + l.priceHigh) / 2 }))
    .sort((a, b) => b.price - a.price);
  const resistancesAbove = srLevels
    .filter((l) => (l.type === 'SUPPLY' || l.type === 'PDH' || l.type === 'PWH' || l.type === 'BREAKOUT_RETEST') && l.priceLow >= lastClose)
    .map((l) => ({ price: (l.priceLow + l.priceHigh) / 2 }))
    .sort((a, b) => a.price - b.price);

  const evidence: string[] = [
    `1H Structure: ${structure} (event=${ms.lastStructureEvent}, bias=${ms.trendBias})`,
    `1H Swings (recent 3): HH/HL=${hhHlCount}, LH/LL=${lhLlCount}`,
    `1H EMA9 ${ema9.toFixed(2)} vs EMA21 ${ema21.toFixed(2)} (${emaAligned})`,
    `1H Sweep=${liquiditySweepSide} · Exhaustion=${exhaustionDetected ? 'YES' : 'NO'}`,
  ];
  if (isStale) evidence.push('STALE: Latest closed 1H bar exceeded freshness window');

  const result: Micro1HStructureAnalysis = {
    timeframe: '1H',
    structure,
    lastStructureEvent: ms.lastStructureEvent,
    hasBosBull,
    hasBosBear,
    hasChochBull,
    hasChochBear,
    hhHlCount,
    lhLlCount,
    liquiditySweepSide,
    ema9,
    ema21,
    emaAligned,
    exhaustionDetected,
    continuationIntact,
    nearestSupport: supportsBelow[0]?.price ?? null,
    nearestResistance: resistancesAbove[0]?.price ?? null,
    lastClosedTimeSec: lastCandle.time,
    candleCount: closed.length,
    dataValid: !isStale,
    isStale,
    isMissing: false,
    evidence,
    fromCache: false,
  };

  return cache1h.set(cacheKey, result);
}

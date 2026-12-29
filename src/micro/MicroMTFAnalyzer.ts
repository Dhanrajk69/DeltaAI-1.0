import type { OhlcCandle } from '../utils/aiMatrixEngine';
import {
  analyzeMarketStructure,
  analyzeSupportResistance,
  buildMicroClosedBarCacheKey,
  computeAdxWithDiSeries,
  computeEmaSeries,
  createClosedCandleCache,
  extractClosedMicroCandles,
  isMicroTimeframeStale,
} from './indicatorBridge';
import type { Micro4HBias, Micro4HMtfAnalysis } from './types';

const FOUR_HOUR_SEC = 14_400;
const MIN_4H_BARS = 22;

const cache4h = createClosedCandleCache<Micro4HMtfAnalysis>(128);

export function clearMicro4hCache(): void {
  cache4h.clear();
}

/**
 * MicroMTFAnalyzer — 4H Directional Context Engine.
 * - Uses strictly closed 4H candles (no forming bar / no look-ahead).
 * - Caches immutable snapshot per closed 4H bar key.
 * - Uses ADX(14) strictly as trend strength (NEVER to determine direction alone).
 */
export function analyzeMicro4hMtf(params: {
  symbol: string;
  candles4h?: OhlcCandle[] | null;
  nowMs?: number;
  candlesAreClosed?: boolean;
}): Micro4HMtfAnalysis {
  const symbol = String(params.symbol || 'BTCUSD').toUpperCase();
  const nowMs = params.nowMs ?? Date.now();
  const closed = extractClosedMicroCandles(params.candles4h, Boolean(params.candlesAreClosed));

  if (closed.length < MIN_4H_BARS) {
    return Object.freeze({
      timeframe: '4H',
      bias: 'NEUTRAL',
      ema9: 0,
      ema21: 0,
      adx14: 0,
      plusDi14: 0,
      minusDi14: 0,
      trendStrength: 'WEAK',
      directionalConsistent: false,
      structureBias: 'CHOP',
      swingSequence: [],
      nearestSupport: null,
      nearestResistance: null,
      lastClosedTimeSec: closed.length > 0 ? closed[closed.length - 1].time : 0,
      candleCount: closed.length,
      dataValid: false,
      isStale: false,
      isMissing: true,
      evidence: [`4H closed candles insufficient (${closed.length}/${MIN_4H_BARS} required)`],
      fromCache: false,
    });
  }

  const isStale = isMicroTimeframeStale(closed, FOUR_HOUR_SEC, nowMs, 3);
  const cacheKey = `${buildMicroClosedBarCacheKey(symbol, '4H', closed)}|${isStale ? 'S' : 'F'}`;
  const hit = cache4h.get(cacheKey);
  if (hit) {
    return { ...hit, fromCache: true };
  }

  const closes = closed.map((c) => c.close);
  const ema9Series = computeEmaSeries(closes, 9);
  const ema21Series = computeEmaSeries(closes, 21);
  const adxDiSeries = computeAdxWithDiSeries(closed, 14);
  const lastIdx = closed.length - 1;
  const lastClose = closes[lastIdx];
  const ema9 = +ema9Series[lastIdx].toFixed(4);
  const ema21 = +ema21Series[lastIdx].toFixed(4);
  const { adx: adx14, plusDi: plusDi14, minusDi: minusDi14 } = adxDiSeries[lastIdx];

  const structure = analyzeMarketStructure(closed, { useLastClosedBar: false });
  const srLevels = analyzeSupportResistance(closed, { useLastClosedBar: false });

  const swingLabelsHigh = structure.swingHighs
    .map((s) => s.label)
    .filter((l): l is 'HH' | 'LH' => Boolean(l));
  const swingLabelsLow = structure.swingLows
    .map((s) => s.label)
    .filter((l): l is 'HL' | 'LL' => Boolean(l));
  const swingSequence = [...swingLabelsHigh.slice(-2), ...swingLabelsLow.slice(-2)];

  const recentBullSwing =
    (swingLabelsHigh.slice(-1)[0] === 'HH' || swingLabelsLow.slice(-1)[0] === 'HL') &&
    structure.trendBias !== 'BEARISH';
  const recentBearSwing =
    (swingLabelsLow.slice(-1)[0] === 'LL' || swingLabelsHigh.slice(-1)[0] === 'LH') &&
    structure.trendBias !== 'BULLISH';

  const supportsBelow = srLevels
    .filter((l) => (l.type === 'DEMAND' || l.type === 'PDL' || l.type === 'PWL' || l.type === 'BREAKOUT_RETEST') && l.priceHigh <= lastClose)
    .map((l) => ({ price: (l.priceLow + l.priceHigh) / 2 }))
    .sort((a, b) => b.price - a.price);
  const resistancesAbove = srLevels
    .filter((l) => (l.type === 'SUPPLY' || l.type === 'PDH' || l.type === 'PWH' || l.type === 'BREAKOUT_RETEST') && l.priceLow >= lastClose)
    .map((l) => ({ price: (l.priceLow + l.priceHigh) / 2 }))
    .sort((a, b) => a.price - b.price);

  const emaBull = ema9 > ema21 && lastClose >= ema21;
  const emaBear = ema9 < ema21 && lastClose <= ema21;
  const diBull = plusDi14 > minusDi14 + 1;
  const diBear = minusDi14 > plusDi14 + 1;

  // Trend strength solely from ADX(14) — never dictates direction
  const trendStrength: 'STRONG' | 'MODERATE' | 'WEAK' =
    adx14 >= 25 ? 'STRONG' : adx14 >= 18 ? 'MODERATE' : 'WEAK';

  const bullScore =
    (emaBull ? 1 : 0) +
    (structure.trendBias === 'BULLISH' || recentBullSwing ? 1 : 0) +
    (diBull ? 1 : 0);
  const bearScore =
    (emaBear ? 1 : 0) +
    (structure.trendBias === 'BEARISH' || recentBearSwing ? 1 : 0) +
    (diBear ? 1 : 0);

  let bias: Micro4HBias = 'NEUTRAL';
  if (emaBull && bullScore >= 2 && bearScore === 0) {
    bias = 'BULLISH';
  } else if (emaBear && bearScore >= 2 && bullScore === 0) {
    bias = 'BEARISH';
  } else if (bullScore === 3 && trendStrength !== 'WEAK') {
    bias = 'BULLISH';
  } else if (bearScore === 3 && trendStrength !== 'WEAK') {
    bias = 'BEARISH';
  }

  const directionalConsistent =
    (bias === 'BULLISH' && emaBull && diBull && structure.trendBias === 'BULLISH') ||
    (bias === 'BEARISH' && emaBear && diBear && structure.trendBias === 'BEARISH');

  const evidence: string[] = [
    `4H EMA9 ${ema9.toFixed(2)} ${ema9 > ema21 ? '>' : ema9 < ema21 ? '<' : '='} EMA21 ${ema21.toFixed(2)} (Close ${lastClose.toFixed(2)})`,
    `4H Structure: ${structure.trendBias} (${structure.lastStructureEvent}${swingSequence.length ? ` · ${swingSequence.join('/')}` : ''})`,
    `4H ADX(14): ${adx14.toFixed(1)} [${trendStrength}] · +DI ${plusDi14.toFixed(1)} / -DI ${minusDi14.toFixed(1)}`,
  ];
  if (isStale) {
    evidence.push('STALE: Latest closed 4H bar exceeded freshness window');
  }

  const result: Micro4HMtfAnalysis = {
    timeframe: '4H',
    bias,
    ema9,
    ema21,
    adx14,
    plusDi14,
    minusDi14,
    trendStrength,
    directionalConsistent,
    structureBias: structure.trendBias,
    swingSequence,
    nearestSupport: supportsBelow[0]?.price ?? null,
    nearestResistance: resistancesAbove[0]?.price ?? null,
    lastClosedTimeSec: closed[lastIdx].time,
    candleCount: closed.length,
    dataValid: !isStale,
    isStale,
    isMissing: false,
    evidence,
    fromCache: false,
  };

  return cache4h.set(cacheKey, result);
}

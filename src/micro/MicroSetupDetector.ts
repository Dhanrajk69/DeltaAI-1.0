import type { OhlcCandle } from '../utils/aiMatrixEngine';
import {
  analyzeMarketStructure,
  analyzeSupportResistance,
  buildMicroClosedBarCacheKey,
  computeAdxWithDiSeries,
  computeAtrSeries,
  computeCandleBlockCpr,
  computeEmaSeries,
  computeRolling5mCprWidthPct,
  computeSessionVwapSeries,
  createClosedCandleCache,
  detectFairValueGaps,
  extractClosedMicroCandles,
  isMicroTimeframeStale,
} from './indicatorBridge';
import type { Micro15MSetupAnalysis, Micro15MSetupType } from './types';

const FIFTEEN_MIN_SEC = 900;
const MIN_15M_BARS = 24;

const cache15m = createClosedCandleCache<Micro15MSetupAnalysis>(128);

export function clearMicro15mCache(): void {
  cache15m.clear();
}

/**
 * MicroSetupDetector — 15M Opportunity & Setup Classification Engine.
 * - Uses strictly closed 15M candles.
 * - Evaluates CPR position/width, EMA 9/21, session VWAP, volatility/ATR, breakout,
 *   breakdown, retest, consolidation, false breakout, FVGs, S&R, volume expansion, ADX & DI.
 * - Never triggers setups from EMA crossover alone without compatible price action.
 */
export function detectMicro15mSetup(params: {
  symbol: string;
  candles15m?: OhlcCandle[] | null;
  nowMs?: number;
  candlesAreClosed?: boolean;
}): Micro15MSetupAnalysis {
  const symbol = String(params.symbol || 'BTCUSD').toUpperCase();
  const nowMs = params.nowMs ?? Date.now();
  const closed = extractClosedMicroCandles(params.candles15m, Boolean(params.candlesAreClosed));

  if (closed.length < MIN_15M_BARS) {
    return Object.freeze({
      timeframe: '15M',
      setup: 'NO_VALID_SETUP',
      setupDirection: 'NEUTRAL',
      setupId: `15M:MISSING:${closed.length}`,
      cprPivot: 0,
      cprTc: 0,
      cprBc: 0,
      cprWidthPct: 0,
      priceVsCpr: 'UNKNOWN',
      ema9: 0,
      ema21: 0,
      vwap: 0,
      atr14: 0,
      adx14: 0,
      plusDi14: 0,
      minusDi14: 0,
      volumeRatio20: 0,
      fvgConfluenceBull: false,
      fvgConfluenceBear: false,
      srConfluenceBull: false,
      srConfluenceBear: false,
      isBreakout: false,
      isBreakdown: false,
      isPullback: false,
      isRetest: false,
      isConsolidation: false,
      isFalseBreakout: false,
      invalidationLevel: null,
      lastClosedTimeSec: closed.length > 0 ? closed[closed.length - 1].time : 0,
      candleCount: closed.length,
      dataValid: false,
      isStale: false,
      isMissing: true,
      evidence: [`15M closed candles insufficient (${closed.length}/${MIN_15M_BARS} required)`],
      fromCache: false,
    });
  }

  const isStale = isMicroTimeframeStale(closed, FIFTEEN_MIN_SEC, nowMs, 3);
  const cacheKey = `${buildMicroClosedBarCacheKey(symbol, '15M', closed)}|${isStale ? 'S' : 'F'}`;
  const hit = cache15m.get(cacheKey);
  if (hit) {
    return { ...hit, fromCache: true };
  }

  const lastIdx = closed.length - 1;
  const lastCandle = closed[lastIdx];
  const prevCandle = closed[lastIdx - 1];
  const closes = closed.map((c) => c.close);
  const lastClose = lastCandle.close;

  const ema9Series = computeEmaSeries(closes, 9);
  const ema21Series = computeEmaSeries(closes, 21);
  const atrSeries = computeAtrSeries(closed, 14);
  const adxDiSeries = computeAdxWithDiSeries(closed, 14);
  const vwapSeries = computeSessionVwapSeries(closed);

  const ema9 = +ema9Series[lastIdx].toFixed(4);
  const ema21 = +ema21Series[lastIdx].toFixed(4);
  const atr14 = +(atrSeries[lastIdx] || lastClose * 0.003).toFixed(4);
  const { adx: adx14, plusDi: plusDi14, minusDi: minusDi14 } = adxDiSeries[lastIdx];
  const vwap = +(vwapSeries[lastIdx] || lastClose).toFixed(4);

  // Rolling 15M block CPR + intraday CPR location
  const cprBlock = computeCandleBlockCpr(closed.slice(-32), lastClose);
  const cprWidthPct = cprBlock.widthPct > 0 ? cprBlock.widthPct : computeRolling5mCprWidthPct(closed);
  const cprTop = Math.max(cprBlock.tc, cprBlock.bc);
  const cprBottom = Math.min(cprBlock.tc, cprBlock.bc);
  const priceVsCpr: 'ABOVE_CPR' | 'INSIDE_CPR' | 'BELOW_CPR' | 'UNKNOWN' =
    cprTop > 0 && cprBottom > 0
      ? lastClose > cprTop
        ? 'ABOVE_CPR'
        : lastClose < cprBottom
        ? 'BELOW_CPR'
        : 'INSIDE_CPR'
      : 'UNKNOWN';

  // Volume ratio over prior 20 closed 15m bars
  const volLookback = closed.slice(Math.max(0, lastIdx - 20), lastIdx);
  const avgVol = volLookback.length > 0
    ? volLookback.reduce((s, c) => s + Math.max(0, c.volume || 0), 0) / volLookback.length
    : 0;
  const volumeRatio20 = avgVol > 0 ? +((lastCandle.volume || 0) / avgVol).toFixed(2) : 0;

  // Structure, FVGs & S&R on closed 15m bars
  const ms = analyzeMarketStructure(closed, { useLastClosedBar: false });
  const fvgs = detectFairValueGaps(closed);
  const srLevels = analyzeSupportResistance(closed, { useLastClosedBar: false });

  const recentBox = closed.slice(Math.max(0, lastIdx - 12), lastIdx);
  const priorRangeHigh = Math.max(...recentBox.map((c) => c.high));
  const priorRangeLow = Math.min(...recentBox.map((c) => c.low));
  const boxCompressionAtr = atr14 > 0 ? (priorRangeHigh - priorRangeLow) / atr14 : 99;
  const isConsolidation = boxCompressionAtr <= 2.4 && lastClose <= priorRangeHigh && lastClose >= priorRangeLow;

  const isFalseBreakout =
    (lastCandle.high > priorRangeHigh && lastClose < priorRangeHigh && lastClose < lastCandle.open) ||
    (lastCandle.low < priorRangeLow && lastClose > priorRangeLow && lastClose > lastCandle.open);

  const isBreakout =
    !isFalseBreakout &&
    lastClose > priorRangeHigh &&
    ema9 > ema21 &&
    lastClose > lastCandle.open;
  const isBreakdown =
    !isFalseBreakout &&
    lastClose < priorRangeLow &&
    ema9 < ema21 &&
    lastClose < lastCandle.open;

  const tol = Math.max(atr14 * 0.35, lastClose * 0.0008);
  const touchedBullZone =
    lastCandle.low <= ema9 + tol ||
    lastCandle.low <= ema21 + tol ||
    prevCandle.low <= ema9 + tol ||
    prevCandle.low <= ema21 + tol;
  const touchedBearZone =
    lastCandle.high >= ema9 - tol ||
    lastCandle.high >= ema21 - tol ||
    prevCandle.high >= ema9 - tol ||
    prevCandle.high >= ema21 - tol;

  const isPullbackBull =
    ema9 > ema21 &&
    touchedBullZone &&
    lastClose > ema21 &&
    lastClose >= lastCandle.open &&
    ms.trendBias !== 'BEARISH';
  const isPullbackBear =
    ema9 < ema21 &&
    touchedBearZone &&
    lastClose < ema21 &&
    lastClose <= lastCandle.open &&
    ms.trendBias !== 'BULLISH';
  const isPullback = isPullbackBull || isPullbackBear;

  const bullFvgConfluence = fvgs.some(
    (f) => f.type === 'BULLISH' && f.status !== 'FULLY_MITIGATED' && lastCandle.low <= f.top + tol && lastClose >= f.bottom
  );
  const bearFvgConfluence = fvgs.some(
    (f) => f.type === 'BEARISH' && f.status !== 'FULLY_MITIGATED' && lastCandle.high >= f.bottom - tol && lastClose <= f.top
  );

  const bullSrConfluence = srLevels.some(
    (l) =>
      (l.type === 'DEMAND' || l.type === 'PDL' || l.type === 'PWL' || l.type === 'BREAKOUT_RETEST') &&
      lastCandle.low <= l.priceHigh + tol &&
      lastClose >= l.priceLow - tol * 0.5
  );
  const bearSrConfluence = srLevels.some(
    (l) =>
      (l.type === 'SUPPLY' || l.type === 'PDH' || l.type === 'PWH' || l.type === 'BREAKOUT_RETEST') &&
      lastCandle.high >= l.priceLow - tol &&
      lastClose <= l.priceHigh + tol * 0.5
  );

  const isRetest =
    (isPullbackBull && (bullSrConfluence || bullFvgConfluence)) ||
    (isPullbackBear && (bearSrConfluence || bearFvgConfluence));

  let setup: Micro15MSetupType = 'NO_VALID_SETUP';
  let setupDirection: 'LONG' | 'SHORT' | 'NEUTRAL' = 'NEUTRAL';
  let invalidationLevel: number | null = null;

  if (isFalseBreakout) {
    setup = 'FALSE_BREAKOUT';
    setupDirection = 'NEUTRAL';
  } else if (isBreakout && (priceVsCpr !== 'BELOW_CPR' || bullFvgConfluence || volumeRatio20 >= 1.15)) {
    setup = 'BULLISH_BREAKOUT';
    setupDirection = 'LONG';
    invalidationLevel = +(Math.min(prevCandle.low, lastCandle.low, ema21)).toFixed(4);
  } else if (isBreakdown && (priceVsCpr !== 'ABOVE_CPR' || bearFvgConfluence || volumeRatio20 >= 1.15)) {
    setup = 'BEARISH_BREAKDOWN';
    setupDirection = 'SHORT';
    invalidationLevel = +(Math.max(prevCandle.high, lastCandle.high, ema21)).toFixed(4);
  } else if (isPullbackBull && (bullFvgConfluence || bullSrConfluence || lastClose >= vwap || priceVsCpr === 'ABOVE_CPR')) {
    setup = 'BULLISH_PULLBACK';
    setupDirection = 'LONG';
    invalidationLevel = +(Math.min(lastCandle.low, prevCandle.low, ema21)).toFixed(4);
  } else if (isPullbackBear && (bearFvgConfluence || bearSrConfluence || lastClose <= vwap || priceVsCpr === 'BELOW_CPR')) {
    setup = 'BEARISH_PULLBACK';
    setupDirection = 'SHORT';
    invalidationLevel = +(Math.max(lastCandle.high, prevCandle.high, ema21)).toFixed(4);
  } else if (isConsolidation) {
    setup = 'CONSOLIDATION';
    setupDirection = 'NEUTRAL';
  }

  const setupId = `${setup}:${lastCandle.time}`;
  const evidence: string[] = [
    `15M Setup: ${setup} (${setupDirection}) · CPR=${priceVsCpr} (${cprWidthPct.toFixed(2)}%)`,
    `15M EMA9 ${ema9.toFixed(2)} / EMA21 ${ema21.toFixed(2)} · VWAP ${vwap.toFixed(2)}`,
    `15M ADX ${adx14.toFixed(1)} (+DI ${plusDi14.toFixed(1)} / -DI ${minusDi14.toFixed(1)}) · Vol ${volumeRatio20.toFixed(2)}x`,
    `15M Confluence: FVG(bull=${bullFvgConfluence},bear=${bearFvgConfluence}) · SR(bull=${bullSrConfluence},bear=${bearSrConfluence})`,
  ];
  if (isStale) evidence.push('STALE: Latest closed 15M bar exceeded freshness window');

  const result: Micro15MSetupAnalysis = {
    timeframe: '15M',
    setup,
    setupDirection,
    setupId,
    cprPivot: cprBlock.pivot,
    cprTc: cprTop,
    cprBc: cprBottom,
    cprWidthPct,
    priceVsCpr,
    ema9,
    ema21,
    vwap,
    atr14,
    adx14,
    plusDi14,
    minusDi14,
    volumeRatio20,
    fvgConfluenceBull: bullFvgConfluence,
    fvgConfluenceBear: bearFvgConfluence,
    srConfluenceBull: bullSrConfluence,
    srConfluenceBear: bearSrConfluence,
    isBreakout,
    isBreakdown,
    isPullback,
    isRetest,
    isConsolidation,
    isFalseBreakout,
    invalidationLevel,
    lastClosedTimeSec: lastCandle.time,
    candleCount: closed.length,
    dataValid: !isStale,
    isStale,
    isMissing: false,
    evidence,
    fromCache: false,
  };

  return cache15m.set(cacheKey, result);
}

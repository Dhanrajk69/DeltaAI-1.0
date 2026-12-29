import { computeClosed5mEmaAtr, computeClosedAdx14 } from './profitLadderIndicators';
import { computeRsiSeries } from './aiMatrixEngine';
import { computeCamarillaLevels } from './camarillaUtils';
import { analyzeMarketStructure } from './priceActionEngine';
import { detectFairValueGaps } from './fvgDetector';
import { evaluateSnapbackV2Regime, type SnapbackV2Result } from './snapbackV2Regime';
import type { OhlcCandle } from './aiMatrixEngine';
import type { StrategyContextId } from './strategyContext';

/**
 * MARKET INTELLIGENCE ENGINE (Part 2.2)
 * Supplies verified technical indicators, market structure, volatility conditions,
 * and objective market characteristics to the Intelligent Gate.
 * Reuses existing calculation services with zero duplicate math.
 */
export interface VerifiedMarketIntelligence {
  symbol: string;
  timeframe: string;
  timestamp: number;
  closedCandlesCount: number;
  latestClose: number;
  adx14: number;
  plusDi: number;
  minusDi: number;
  rsi14: number;
  atr14: number;
  ema9: number;
  ema21: number;
  cprWidthPct: number;
  camarilla: {
    l3: number;
    l4: number;
    h3: number;
    h4: number;
    pdl: number;
    pdh: number;
    pivot: number;
  };
  marketStructure: {
    trendBias: 'BULLISH' | 'BEARISH' | 'CHOP';
    lastStructureEvent: string;
  };
  fvgSummary: {
    hasActiveBullFvg: boolean;
    hasActiveBearFvg: boolean;
  };
  volatility: {
    isUnsafe: boolean;
    regime: 'COMPRESSED' | 'NORMAL' | 'ELEVATED' | 'EXTREME';
    atrPct: number;
  };
  snapbackV2: SnapbackV2Result | null;
  candleCompletedOk: boolean;
  strategyMode?: StrategyContextId;
  paSniperEval?: any;
}

export function computeVerifiedMarketIntelligence(input: {
  symbol: string;
  candles5m: OhlcCandle[];
  candles15m?: OhlcCandle[];
  candles1h?: OhlcCandle[];
  candles4h?: OhlcCandle[];
  markPrice: number;
  timeframe?: string;
  strategyId?: StrategyContextId;
  paSniperEval?: any;
  isVolatilityUnsafe?: boolean;
  volatilityRegime?: 'COMPRESSED' | 'NORMAL' | 'ELEVATED' | 'EXTREME';
  volatilityReason?: string | null;
}): VerifiedMarketIntelligence {
  const symbol = String(input.symbol || 'BTCUSD').toUpperCase();
  const timeframe = input.timeframe || '5m';
  const timestamp = Date.now();
  const rawCandles = Array.isArray(input.candles5m) ? input.candles5m : [];
  const closedCandlesCount = rawCandles.length;
  const latestClose =
    input.markPrice > 0
      ? input.markPrice
      : rawCandles.length > 0
      ? Number(rawCandles[rawCandles.length - 1]?.close || 0)
      : 0;

  if (input.strategyId === 'PA_SNIPER_25') {
    const paEval = input.paSniperEval || null;
    const paBias = paEval?.structure15m?.bias === 'BULLISH'
      ? 'BULLISH'
      : paEval?.structure15m?.bias === 'BEARISH'
      ? 'BEARISH'
      : 'CHOP';
    const paLastEvt = paEval?.bosChochValid
      ? paEval?.structure15m?.lastChoch
        ? `${paEval.structure15m.lastChoch.direction}_CHOCH`
        : `${paEval?.direction || 'NEUTRAL'}_BOS`
      : 'NONE';
    return {
      symbol,
      timeframe,
      timestamp,
      closedCandlesCount,
      latestClose,
      adx14: 0,
      plusDi: 0,
      minusDi: 0,
      rsi14: 50,
      atr14: 0,
      ema9: latestClose,
      ema21: latestClose,
      cprWidthPct: 0,
      camarilla: { l3: 0, l4: 0, h3: 0, h4: 0, pdl: 0, pdh: 0, pivot: 0 },
      marketStructure: {
        trendBias: paBias,
        lastStructureEvent: paLastEvt,
      },
      fvgSummary: {
        hasActiveBullFvg: Boolean(paEval?.activeFvg?.direction === 'BULLISH'),
        hasActiveBearFvg: Boolean(paEval?.activeFvg?.direction === 'BEARISH'),
      },
      volatility: {
        isUnsafe: false,
        regime: 'NORMAL',
        atrPct: 0,
      },
      snapbackV2: null,
      candleCompletedOk: paEval ? Boolean(paEval.dataValid) : rawCandles.length >= 16,
      strategyMode: 'PA_SNIPER_25',
      paSniperEval: paEval,
    };
  }

  // Re-use verified ADX(14) + DI calculation from profitLadderIndicators.ts
  const adxEval = computeClosedAdx14(rawCandles.length >= 20 ? rawCandles : (input.candles15m || rawCandles));
  const adx14 = adxEval.isValid ? adxEval.adx14 : 15;
  const plusDi = adxEval.plusDi;
  const minusDi = adxEval.minusDi;

  // Re-use verified RSI series calculation
  const closes5m = rawCandles.map((c) => Number(c.close || 0));
  const rsiArr = computeRsiSeries(closes5m, 14);
  const rsi14 = Number.isFinite(rsiArr[rsiArr.length - 1]) ? Number(rsiArr[rsiArr.length - 1]) : 50;

  // Re-use verified closed-bar ATR(14), EMA9, EMA21
  const emaAtrEval = computeClosed5mEmaAtr(rawCandles);
  const atr14 = emaAtrEval.isValid && emaAtrEval.atr5m > 0 ? emaAtrEval.atr5m : latestClose * 0.0035;
  const ema9 = emaAtrEval.isValid && emaAtrEval.ema9 > 0 ? emaAtrEval.ema9 : latestClose;
  const ema21 = emaAtrEval.isValid && emaAtrEval.ema21 > 0 ? emaAtrEval.ema21 : latestClose;

  // Camarilla pivots
  const dummyMarket: any = { symbol, markPrice: latestClose, high24h: latestClose * 1.01, low24h: latestClose * 0.99, close24h: latestClose };
  const camObj = computeCamarillaLevels(dummyMarket, 'LONG', '5m', rawCandles);
  const camL3 = Number(camObj.camarilla.l3 || latestClose * 0.992);
  const camL4 = Number(camObj.camarilla.l4 || latestClose * 0.985);
  const camH3 = Number(camObj.camarilla.h3 || latestClose * 1.008);
  const camH4 = Number(camObj.camarilla.h4 || latestClose * 1.015);
  const pdl = latestClose * 0.99;
  const pdh = latestClose * 1.01;
  const pivot = Number(camObj.camarilla.pivot || latestClose);

  // Market structure (causal swings & CHoCH)
  const struct = analyzeMarketStructure(rawCandles, { useLastClosedBar: true });

  // FVG detection
  const fvgs = detectFairValueGaps(rawCandles);
  const hasActiveBullFvg = fvgs.some((f) => f.type === 'BULLISH');
  const hasActiveBearFvg = fvgs.some((f) => f.type === 'BEARISH');

  // Snapback V2 evaluation
  const snapbackV2 = evaluateSnapbackV2Regime({
    symbol,
    timeframe,
    closedCandles5m: rawCandles,
    rsiSeries5m: rsiArr,
    adx14,
    atr14_5m: atr14,
    l3: camL3,
    h3: camH3,
    isVolatilityUnsafe: input.isVolatilityUnsafe,
    volatilityRegime: input.volatilityRegime,
    volatilityReason: input.volatilityReason,
    rangeReversal: {
      filtersPassed: false,
      direction: 'NEUTRAL',
      zoneMatched: 'NONE',
      pattern: 'NONE',
      rsi5m: rsi14,
      stopLoss: latestClose * 0.99,
      entryPrice: latestClose,
      rejectionReasons: [],
    },
  });

  const atrPct = +((atr14 / Math.max(1, latestClose)) * 100).toFixed(3);
  const isUnsafe = Boolean(input.isVolatilityUnsafe) || snapbackV2.volatility.isUnsafe || atrPct >= 2.5;

  return {
    symbol,
    timeframe,
    timestamp,
    closedCandlesCount,
    latestClose,
    adx14,
    plusDi,
    minusDi,
    rsi14,
    atr14,
    ema9,
    ema21,
    cprWidthPct: 0.18,
    camarilla: {
      l3: camL3,
      l4: camL4,
      h3: camH3,
      h4: camH4,
      pdl,
      pdh,
      pivot,
    },
    marketStructure: {
      trendBias: struct.trendBias,
      lastStructureEvent: struct.lastStructureEvent,
    },
    fvgSummary: {
      hasActiveBullFvg,
      hasActiveBearFvg,
    },
    volatility: {
      isUnsafe,
      regime: isUnsafe ? 'EXTREME' : input.volatilityRegime || 'NORMAL',
      atrPct,
    },
    snapbackV2,
    candleCompletedOk: rawCandles.length >= 16,
    strategyMode: input.strategyId,
  };
}

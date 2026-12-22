import {
  OhlcCandle,
  computeEmaSeries,
  computeAtrSeries,
  computeAdxSeries,
  normalizeCandleTimeSec,
  resampleCandlesToBucketSec,
} from './aiMatrixEngine';
import { detectFairValueGaps, FairValueGap } from './fvgDetector';

export interface PamModuleToggles {
  marketStructure: boolean;
  liquidity: boolean;
  fvg: boolean;
  orderBlocks: boolean;
  candlestickIntel: boolean;
  supportResistance: boolean;
  multiTimeframe: boolean;
  marketRegime: boolean;
  confluenceScoring: boolean;
}

export const DEFAULT_PAM_TOGGLES: PamModuleToggles = {
  marketStructure: true,
  liquidity: true,
  fvg: true,
  orderBlocks: true,
  candlestickIntel: true,
  supportResistance: true,
  multiTimeframe: true,
  marketRegime: true,
  confluenceScoring: true,
};

export interface PamAnalysisOptions {
  /** Strictly exclude the live forming candle (last element) to prevent repainting. Defaults to true. */
  useLastClosedBar?: boolean;
}

export type MarketStructureType =
  | 'HH'
  | 'HL'
  | 'LH'
  | 'LL'
  | 'BOS_BULL'
  | 'BOS_BEAR'
  | 'CHOCH_BULL'
  | 'CHOCH_BEAR'
  | 'NONE';

export interface SwingPoint {
  index: number;
  price: number;
  time: number;
  label?: 'HH' | 'LH' | 'HL' | 'LL';
}

export interface StructureBreakEvent {
  index: number;
  originIndex: number;
  originPrice: number;
  type: 'BULL' | 'BEAR';
  price: number;
  time: number;
}

export interface MarketStructureResult {
  lastStructureEvent: MarketStructureType;
  swingHighs: SwingPoint[];
  swingLows: SwingPoint[];
  bosEvents: StructureBreakEvent[];
  chochEvents: StructureBreakEvent[];
  trendBias: 'BULLISH' | 'BEARISH' | 'CHOP';
}

export interface LiquidityLevel {
  id: string;
  type: 'BSL' | 'SSL' | 'EQH' | 'EQL';
  price: number;
  time: number;
  startIndex: number;
  startTime: number;
  endIndex: number;
  swept: boolean;
  sweptByReclaim: boolean;
  sweepIndex?: number;
  sweepTime?: number;
  sweepPrice?: number;
}

export interface OrderBlock {
  id: string;
  type: 'BULLISH_OB' | 'BEARISH_OB' | 'BREAKER_BULL' | 'BREAKER_BEAR';
  top: number;
  bottom: number;
  mitigated: boolean;
  invalidated: boolean;
  mitigationIndex?: number;
  mitigationTime?: number;
  breakerIndex?: number;
  startIndex: number;
  startTime: number;
}

export interface CandlestickPatternSignal {
  candleIndex: number;
  time: number;
  pattern:
    | 'PIN_BAR'
    | 'BULL_ENGULFING'
    | 'BEAR_ENGULFING'
    | 'REJECTION'
    | 'INSIDE_BAR'
    | 'DISPLACEMENT'
    | 'NONE';
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  strength: number; // 0-100
  description: string;
}

export interface SupportResistanceLevel {
  id: string;
  type: 'PDH' | 'PDL' | 'PWH' | 'PWL' | 'SUPPLY' | 'DEMAND' | 'BREAKOUT_RETEST';
  priceLow: number;
  priceHigh: number;
  active: boolean;
  retested: boolean;
}

export interface MultiTimeframePaState {
  bias4h: 'LONG' | 'SHORT' | 'NEUTRAL';
  bias1h: 'LONG' | 'SHORT' | 'NEUTRAL';
  bias15m: 'LONG' | 'SHORT' | 'NEUTRAL';
  bias5m: 'LONG' | 'SHORT' | 'NEUTRAL';
  alignmentScore: number; // 0-100
}

export interface MarketRegimeState {
  regime: 'TRENDING' | 'RANGING' | 'TRANSITION' | 'HIGH_VOLATILITY';
  adx: number;
  atrPct: number;
  description: string;
}

export interface StrategyRanking {
  strategyName: '$15 Micro' | '$25 Snapback' | '$50 Swing' | 'SMC FVG Sweep';
  matchScore: number; // 0-100
  eligible: boolean;
  reason: string;
}

export interface PriceActionIntelligenceResult {
  timestamp: number;
  symbol: string;
  markPrice: number;
  evaluatedCandleCount: number;
  lastClosedCandleTime: number;
  isClosedCandleMode: boolean;
  isInsufficientData: boolean;
  confluenceScore: number; // 0-100
  aiAuthorityVerdict:
    | 'EXECUTE_RECOMMENDED'
    | 'ADAPTIVE_HOLD'
    | 'NO_TRADE_CONFLICT'
    | 'KILL_SWITCH_GUARDED';
  recommendedStrategy: '$15 Micro' | '$25 Snapback' | '$50 Swing' | 'SMC FVG Sweep' | 'NO_TRADE';
  strategyRankings: StrategyRanking[];
  marketStructure: MarketStructureResult;
  liquidity: LiquidityLevel[];
  fvgs: FairValueGap[];
  orderBlocks: OrderBlock[];
  candlestickSignals: CandlestickPatternSignal[];
  supportResistance: SupportResistanceLevel[];
  mtfState: MultiTimeframePaState;
  regimeState: MarketRegimeState;
  signalExplanations: string[];
  rejectionReasons: string[];
  auditLogMessage: string;
}

/**
 * Returns a strictly closed-candle slice when `useLastClosedBar` is true (default).
 * Dropping the last forming candle prevents mid-bar repainting and look-ahead flicker.
 */
export function getClosedCandles(
  candles: OhlcCandle[],
  useLastClosedBar = true
): OhlcCandle[] {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  if (!useLastClosedBar || candles.length < 2) return candles;
  return candles.slice(0, candles.length - 1);
}

// ---------------------------------------------------------------------------
// Module 1: Market Structure (HH, HL, LH, LL, BOS, CHoCH — Strictly Causal)
// ---------------------------------------------------------------------------
export function analyzeMarketStructure(
  rawCandles: OhlcCandle[],
  options?: PamAnalysisOptions
): MarketStructureResult {
  const candles = getClosedCandles(rawCandles, options?.useLastClosedBar ?? true);
  const swingHighs: SwingPoint[] = [];
  const swingLows: SwingPoint[] = [];
  const bosEvents: StructureBreakEvent[] = [];
  const chochEvents: StructureBreakEvent[] = [];

  if (candles.length < 10) {
    return {
      lastStructureEvent: 'NONE',
      swingHighs,
      swingLows,
      bosEvents,
      chochEvents,
      trendBias: 'CHOP',
    };
  }

  let trendBias: 'BULLISH' | 'BEARISH' | 'CHOP' = 'CHOP';
  let lastStructureEvent: MarketStructureType = 'NONE';
  let lastSwingHigh: SwingPoint | null = null;
  let lastSwingLow: SwingPoint | null = null;
  let brokenHighIds = new Set<number>();
  let brokenLowIds = new Set<number>();

  // Walk bar-by-bar causally: a 2-bar pivot at `pivotIdx = i - 2` only becomes
  // confirmed at the close of bar `i`, guaranteeing zero look-ahead / repainting.
  for (let i = 4; i < candles.length; i++) {
    const pivotIdx = i - 2;
    const p = candles[pivotIdx];
    const isPivotHigh =
      p.high > candles[pivotIdx - 1].high &&
      p.high > candles[pivotIdx - 2].high &&
      p.high >= candles[pivotIdx + 1].high &&
      p.high >= candles[pivotIdx + 2].high &&
      (p.high > candles[pivotIdx + 1].high || p.high > candles[pivotIdx + 2].high);

    const isPivotLow =
      p.low < candles[pivotIdx - 1].low &&
      p.low < candles[pivotIdx - 2].low &&
      p.low <= candles[pivotIdx + 1].low &&
      p.low <= candles[pivotIdx + 2].low &&
      (p.low < candles[pivotIdx + 1].low || p.low < candles[pivotIdx + 2].low);

    if (isPivotHigh) {
      const label: 'HH' | 'LH' | undefined = lastSwingHigh
        ? p.high >= lastSwingHigh.price
          ? 'HH'
          : 'LH'
        : undefined;
      const sh: SwingPoint = { index: pivotIdx, price: p.high, time: p.time, label };
      swingHighs.push(sh);
      lastSwingHigh = sh;
      if (label) lastStructureEvent = label;
    }

    if (isPivotLow) {
      const label: 'HL' | 'LL' | undefined = lastSwingLow
        ? p.low >= lastSwingLow.price
          ? 'HL'
          : 'LL'
        : undefined;
      const sl: SwingPoint = { index: pivotIdx, price: p.low, time: p.time, label };
      swingLows.push(sl);
      lastSwingLow = sl;
      if (label) lastStructureEvent = label;
    }

    // Confirmed candle-close breaks of the active protected swing high / low
    const closeBar = candles[i];
    if (lastSwingHigh && !brokenHighIds.has(lastSwingHigh.index) && closeBar.close > lastSwingHigh.price) {
      brokenHighIds.add(lastSwingHigh.index);
      const evt: StructureBreakEvent = {
        index: i,
        originIndex: lastSwingHigh.index,
        originPrice: lastSwingHigh.price,
        type: 'BULL',
        price: lastSwingHigh.price,
        time: closeBar.time,
      };
      if (trendBias === 'BEARISH') {
        chochEvents.push(evt);
        lastStructureEvent = 'CHOCH_BULL';
        trendBias = 'BULLISH';
      } else {
        bosEvents.push(evt);
        lastStructureEvent = 'BOS_BULL';
        trendBias = 'BULLISH';
      }
    }

    if (lastSwingLow && !brokenLowIds.has(lastSwingLow.index) && closeBar.close < lastSwingLow.price) {
      brokenLowIds.add(lastSwingLow.index);
      const evt: StructureBreakEvent = {
        index: i,
        originIndex: lastSwingLow.index,
        originPrice: lastSwingLow.price,
        type: 'BEAR',
        price: lastSwingLow.price,
        time: closeBar.time,
      };
      if (trendBias === 'BULLISH') {
        chochEvents.push(evt);
        lastStructureEvent = 'CHOCH_BEAR';
        trendBias = 'BEARISH';
      } else {
        bosEvents.push(evt);
        lastStructureEvent = 'BOS_BEAR';
        trendBias = 'BEARISH';
      }
    }
  }

  return {
    lastStructureEvent,
    swingHighs: swingHighs.slice(-10),
    swingLows: swingLows.slice(-10),
    bosEvents: bosEvents.slice(-5),
    chochEvents: chochEvents.slice(-4),
    trendBias,
  };
}

// ---------------------------------------------------------------------------
// Module 2: Liquidity (Equal Highs/Lows, BSL, SSL, Sweeps + Reclaim)
// ---------------------------------------------------------------------------
export function analyzeLiquidity(
  rawCandles: OhlcCandle[],
  options?: PamAnalysisOptions
): LiquidityLevel[] {
  const candles = getClosedCandles(rawCandles, options?.useLastClosedBar ?? true);
  const candidates: LiquidityLevel[] = [];
  if (candles.length < 15) return candidates;

  const swingHighs: Array<{ index: number; price: number; time: number }> = [];
  const swingLows: Array<{ index: number; price: number; time: number }> = [];

  // Only confirm pivots with at least 2 closed bars after them
  for (let i = 2; i < candles.length - 2; i++) {
    const c = candles[i];
    if (
      c.high > candles[i - 1].high &&
      c.high >= candles[i + 1].high &&
      c.high > candles[i + 2].high
    ) {
      swingHighs.push({ index: i, price: c.high, time: c.time });
    }
    if (
      c.low < candles[i - 1].low &&
      c.low <= candles[i + 1].low &&
      c.low < candles[i + 2].low
    ) {
      swingLows.push({ index: i, price: c.low, time: c.time });
    }
  }

  const lastIdx = candles.length - 1;
  const dedupeAdd = (lvl: LiquidityLevel) => {
    const duplicateIdx = candidates.findIndex(
      (existing) =>
        (existing.type === 'BSL' || existing.type === 'EQH') ===
          (lvl.type === 'BSL' || lvl.type === 'EQH') &&
        Math.abs(existing.price - lvl.price) / Math.max(lvl.price, 1e-8) <= 0.0008
    );
    if (duplicateIdx >= 0) {
      // Keep the most recent/swept pool at that price band
      if (lvl.endIndex >= candidates[duplicateIdx].endIndex) {
        candidates[duplicateIdx] = lvl;
      }
    } else {
      candidates.push(lvl);
    }
  };

  // Equal Highs / BSL pools
  for (let i = 0; i < swingHighs.length; i++) {
    for (let j = i + 1; j < swingHighs.length; j++) {
      const h1 = swingHighs[i];
      const h2 = swingHighs[j];
      if (j - i > 6) continue;
      const pctDiff = Math.abs(h1.price - h2.price) / Math.max(h1.price, 1e-8);
      if (pctDiff <= 0.0018) {
        const avgPrice = (h1.price + h2.price) / 2;
        let swept = false;
        let sweptByReclaim = false;
        let sweepIdx: number | undefined;
        let sweepTime: number | undefined;
        let sweepPrice: number | undefined;

        for (let k = h2.index + 1; k <= lastIdx; k++) {
          if (candles[k].high > avgPrice) {
            swept = true;
            sweepIdx = k;
            sweepTime = candles[k].time;
            sweepPrice = candles[k].high;
            sweptByReclaim = candles[k].close < avgPrice;
            break;
          }
        }

        dedupeAdd({
          id: `bsl-${h1.index}-${h2.index}`,
          type: swept ? 'BSL' : 'EQH',
          price: +avgPrice.toFixed(avgPrice < 10 ? 4 : 2),
          time: h2.time,
          startIndex: h1.index,
          startTime: h1.time,
          endIndex: h2.index,
          swept,
          sweptByReclaim,
          sweepIndex: sweepIdx,
          sweepTime,
          sweepPrice,
        });
      }
    }
  }

  // Equal Lows / SSL pools
  for (let i = 0; i < swingLows.length; i++) {
    for (let j = i + 1; j < swingLows.length; j++) {
      const l1 = swingLows[i];
      const l2 = swingLows[j];
      if (j - i > 6) continue;
      const pctDiff = Math.abs(l1.price - l2.price) / Math.max(l1.price, 1e-8);
      if (pctDiff <= 0.0018) {
        const avgPrice = (l1.price + l2.price) / 2;
        let swept = false;
        let sweptByReclaim = false;
        let sweepIdx: number | undefined;
        let sweepTime: number | undefined;
        let sweepPrice: number | undefined;

        for (let k = l2.index + 1; k <= lastIdx; k++) {
          if (candles[k].low < avgPrice) {
            swept = true;
            sweepIdx = k;
            sweepTime = candles[k].time;
            sweepPrice = candles[k].low;
            sweptByReclaim = candles[k].close > avgPrice;
            break;
          }
        }

        dedupeAdd({
          id: `ssl-${l1.index}-${l2.index}`,
          type: swept ? 'SSL' : 'EQL',
          price: +avgPrice.toFixed(avgPrice < 10 ? 4 : 2),
          time: l2.time,
          startIndex: l1.index,
          startTime: l1.time,
          endIndex: l2.index,
          swept,
          sweptByReclaim,
          sweepIndex: sweepIdx,
          sweepTime,
          sweepPrice,
        });
      }
    }
  }

  return candidates.sort((a, b) => b.endIndex - a.endIndex).slice(0, 6);
}

// ---------------------------------------------------------------------------
// Module 3: FVG (Bullish/Bearish FVG, Mitigation, 50% CE, Invalidation)
// ---------------------------------------------------------------------------
// Handled natively by existing detectFairValueGaps in fvgDetector.ts (called on closed candles).

// ---------------------------------------------------------------------------
// Module 4: Order Blocks (Bullish/Bearish OB, Breaker Blocks, Mitigation)
// ---------------------------------------------------------------------------
export function analyzeOrderBlocks(
  rawCandles: OhlcCandle[],
  options?: PamAnalysisOptions
): OrderBlock[] {
  const candles = getClosedCandles(rawCandles, options?.useLastClosedBar ?? true);
  const orderBlocks: OrderBlock[] = [];
  if (candles.length < 15) return orderBlocks;

  const atrArr = computeAtrSeries(candles, 14);

  for (let i = 3; i < candles.length - 1; i++) {
    const c1 = candles[i - 1]; // Last opposing candle before impulse
    const c2 = candles[i]; // Impulsive displacement candle
    const atr = Math.max(atrArr[i] || c2.high - c2.low || 1e-6, 1e-6);

    const body2 = Math.abs(c2.close - c2.open);
    const range2 = Math.max(c2.high - c2.low, 1e-8);
    const isStrongImpulse = body2 >= range2 * 0.6 && range2 >= atr * 0.9;
    if (!isStrongImpulse) continue;

    // Bullish OB: Bearish candle followed by strong bullish displacement
    if (c1.close < c1.open && c2.close > c2.open && c2.close > c1.high) {
      const top = Math.max(c1.open, c1.close);
      const bottom = Math.min(c1.low, c1.open);
      let mitigated = false;
      let invalidated = false;
      let mitigationIdx: number | undefined;
      let mitigationTime: number | undefined;
      let breakerIdx: number | undefined;

      for (let j = i + 1; j < candles.length; j++) {
        if (!mitigated && candles[j].low <= top) {
          mitigated = true;
          mitigationIdx = j;
          mitigationTime = candles[j].time;
        }
        // Closed completely below OB bottom -> flips into Bearish Breaker Block
        if (candles[j].close < bottom) {
          invalidated = true;
          breakerIdx = j;
          mitigationIdx = j;
          mitigationTime = candles[j].time;
          break;
        }
      }

      orderBlocks.push({
        id: `ob-bull-${i - 1}-${c1.time}`,
        type: invalidated ? 'BREAKER_BEAR' : 'BULLISH_OB',
        top,
        bottom,
        mitigated,
        invalidated,
        mitigationIndex: mitigationIdx,
        mitigationTime,
        breakerIndex: breakerIdx,
        startIndex: i - 1,
        startTime: c1.time,
      });
    }

    // Bearish OB: Bullish candle followed by strong bearish displacement
    if (c1.close > c1.open && c2.close < c2.open && c2.close < c1.low) {
      const top = Math.max(c1.high, c1.open);
      const bottom = Math.min(c1.open, c1.close);
      let mitigated = false;
      let invalidated = false;
      let mitigationIdx: number | undefined;
      let mitigationTime: number | undefined;
      let breakerIdx: number | undefined;

      for (let j = i + 1; j < candles.length; j++) {
        if (!mitigated && candles[j].high >= bottom) {
          mitigated = true;
          mitigationIdx = j;
          mitigationTime = candles[j].time;
        }
        // Closed completely above OB top -> flips into Bullish Breaker Block
        if (candles[j].close > top) {
          invalidated = true;
          breakerIdx = j;
          mitigationIdx = j;
          mitigationTime = candles[j].time;
          break;
        }
      }

      orderBlocks.push({
        id: `ob-bear-${i - 1}-${c1.time}`,
        type: invalidated ? 'BREAKER_BULL' : 'BEARISH_OB',
        top,
        bottom,
        mitigated,
        invalidated,
        mitigationIndex: mitigationIdx,
        mitigationTime,
        breakerIndex: breakerIdx,
        startIndex: i - 1,
        startTime: c1.time,
      });
    }
  }

  // Prioritize active/unmitigated OBs and recent breakers
  const active = orderBlocks.filter((ob) => !ob.invalidated);
  const recentBreakers = orderBlocks.filter((ob) => ob.invalidated).slice(-2);
  return [...active.slice(-4), ...recentBreakers]
    .sort((a, b) => a.startIndex - b.startIndex)
    .slice(-5);
}

// ---------------------------------------------------------------------------
// Module 5: Candlestick Intelligence (Pin Bar, Engulfing, Inside Bar, Displacement)
// ---------------------------------------------------------------------------
export function analyzeCandlestickIntelligence(
  rawCandles: OhlcCandle[],
  options?: PamAnalysisOptions
): CandlestickPatternSignal[] {
  const candles = getClosedCandles(rawCandles, options?.useLastClosedBar ?? true);
  const signals: CandlestickPatternSignal[] = [];
  if (candles.length < 5) return signals;

  const scanStart = Math.max(1, candles.length - 12);
  for (let i = scanStart; i < candles.length; i++) {
    const c = candles[i];
    const prev = candles[i - 1];
    const body = Math.abs(c.close - c.open);
    const range = Math.max(c.high - c.low, 1e-8);
    const prevRange = Math.max(prev.high - prev.low, 1e-8);
    const upperWick = c.high - Math.max(c.open, c.close);
    const lowerWick = Math.min(c.open, c.close) - c.low;

    // Pin Bar / Rejection
    if (lowerWick >= range * 0.65 && body <= range * 0.3) {
      signals.push({
        candleIndex: i,
        time: c.time,
        pattern: 'PIN_BAR',
        bias: 'BULLISH',
        strength: Math.round((lowerWick / range) * 100),
        description: 'Bullish Pin Bar Rejection at lows',
      });
    } else if (upperWick >= range * 0.65 && body <= range * 0.3) {
      signals.push({
        candleIndex: i,
        time: c.time,
        pattern: 'PIN_BAR',
        bias: 'BEARISH',
        strength: Math.round((upperWick / range) * 100),
        description: 'Bearish Pin Bar Rejection at highs',
      });
    }

    // Engulfing
    if (
      c.close > c.open &&
      prev.close < prev.open &&
      c.close >= prev.open &&
      c.open <= prev.close
    ) {
      signals.push({
        candleIndex: i,
        time: c.time,
        pattern: 'BULL_ENGULFING',
        bias: 'BULLISH',
        strength: 85,
        description: 'Bullish Engulfing Candle',
      });
    } else if (
      c.close < c.open &&
      prev.close > prev.open &&
      c.close <= prev.open &&
      c.open >= prev.close
    ) {
      signals.push({
        candleIndex: i,
        time: c.time,
        pattern: 'BEAR_ENGULFING',
        bias: 'BEARISH',
        strength: 85,
        description: 'Bearish Engulfing Candle',
      });
    }

    // Inside Bar
    if (c.high <= prev.high && c.low >= prev.low) {
      signals.push({
        candleIndex: i,
        time: c.time,
        pattern: 'INSIDE_BAR',
        bias: 'NEUTRAL',
        strength: 60,
        description: 'Inside Bar Compression Setup',
      });
    }

    // Displacement (closed-bar momentum expansion)
    if (body >= range * 0.7 && range >= prevRange * 1.45) {
      signals.push({
        candleIndex: i,
        time: c.time,
        pattern: 'DISPLACEMENT',
        bias: c.close > c.open ? 'BULLISH' : 'BEARISH',
        strength: 90,
        description: `High-momentum displacement (${c.close > c.open ? 'Bullish' : 'Bearish'})`,
      });
    }
  }

  return signals;
}

// ---------------------------------------------------------------------------
// Module 6: Support & Resistance (True UTC PDH/PDL, PWH/PWL, Supply/Demand)
// ---------------------------------------------------------------------------
export function analyzeSupportResistance(
  rawCandles: OhlcCandle[],
  options?: PamAnalysisOptions
): SupportResistanceLevel[] {
  const candles = getClosedCandles(rawCandles, options?.useLastClosedBar ?? true);
  const srLevels: SupportResistanceLevel[] = [];
  if (candles.length < 20) return srLevels;

  const latestPrice = candles[candles.length - 1].close;
  const dayBuckets = new Map<string, { high: number; low: number }>();
  const weekBuckets = new Map<string, { high: number; low: number }>();

  for (const c of candles) {
    const tSec = normalizeCandleTimeSec(c.time);
    if (!tSec) continue;
    const d = new Date(tSec * 1000);
    const dayKey = d.toISOString().slice(0, 10);
    const dayEntry = dayBuckets.get(dayKey);
    if (!dayEntry) dayBuckets.set(dayKey, { high: c.high, low: c.low });
    else {
      dayEntry.high = Math.max(dayEntry.high, c.high);
      dayEntry.low = Math.min(dayEntry.low, c.low);
    }

    // ISO week start key (Monday UTC)
    const dayOfWeek = d.getUTCDay() || 7;
    const mondayMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - (dayOfWeek - 1));
    const weekKey = new Date(mondayMs).toISOString().slice(0, 10);
    const weekEntry = weekBuckets.get(weekKey);
    if (!weekEntry) weekBuckets.set(weekKey, { high: c.high, low: c.low });
    else {
      weekEntry.high = Math.max(weekEntry.high, c.high);
      weekEntry.low = Math.min(weekEntry.low, c.low);
    }
  }

  const dayKeys = Array.from(dayBuckets.keys()).sort();
  if (dayKeys.length >= 2) {
    const prevDay = dayBuckets.get(dayKeys[dayKeys.length - 2])!;
    srLevels.push({
      id: 'pdh',
      type: 'PDH',
      priceLow: prevDay.high * 0.9995,
      priceHigh: prevDay.high * 1.0005,
      active: true,
      retested: Math.abs(latestPrice - prevDay.high) / Math.max(prevDay.high, 1e-8) <= 0.0025,
    });
    srLevels.push({
      id: 'pdl',
      type: 'PDL',
      priceLow: prevDay.low * 0.9995,
      priceHigh: prevDay.low * 1.0005,
      active: true,
      retested: Math.abs(latestPrice - prevDay.low) / Math.max(prevDay.low, 1e-8) <= 0.0025,
    });
  } else {
    // Fallback to prior completed rolling window (excluding most recent 6 bars)
    const priorSlice = candles.slice(0, Math.max(10, candles.length - 6));
    const high = Math.max(...priorSlice.map((c) => c.high));
    const low = Math.min(...priorSlice.map((c) => c.low));
    srLevels.push({
      id: 'supply-session',
      type: 'SUPPLY',
      priceLow: high * 0.9995,
      priceHigh: high * 1.0005,
      active: true,
      retested: Math.abs(latestPrice - high) / Math.max(high, 1e-8) <= 0.0025,
    });
    srLevels.push({
      id: 'demand-session',
      type: 'DEMAND',
      priceLow: low * 0.9995,
      priceHigh: low * 1.0005,
      active: true,
      retested: Math.abs(latestPrice - low) / Math.max(low, 1e-8) <= 0.0025,
    });
  }

  const weekKeys = Array.from(weekBuckets.keys()).sort();
  if (weekKeys.length >= 2) {
    const prevWeek = weekBuckets.get(weekKeys[weekKeys.length - 2])!;
    srLevels.push({
      id: 'pwh',
      type: 'PWH',
      priceLow: prevWeek.high * 0.9995,
      priceHigh: prevWeek.high * 1.0005,
      active: true,
      retested: Math.abs(latestPrice - prevWeek.high) / Math.max(prevWeek.high, 1e-8) <= 0.003,
    });
    srLevels.push({
      id: 'pwl',
      type: 'PWL',
      priceLow: prevWeek.low * 0.9995,
      priceHigh: prevWeek.low * 1.0005,
      active: true,
      retested: Math.abs(latestPrice - prevWeek.low) / Math.max(prevWeek.low, 1e-8) <= 0.003,
    });
  }

  return srLevels;
}

// ---------------------------------------------------------------------------
// Module 7: Multi-Timeframe Analysis (4H, 1H, 15M, 5M)
// ---------------------------------------------------------------------------
export function analyzeMultiTimeframe(
  rawCandles5m: OhlcCandle[],
  htf?: {
    candles15m?: OhlcCandle[];
    candles1h?: OhlcCandle[];
    candles4h?: OhlcCandle[];
  },
  options?: PamAnalysisOptions
): MultiTimeframePaState {
  const closedOnly = options?.useLastClosedBar ?? true;
  const candles5m = getClosedCandles(rawCandles5m, closedOnly);
  if (candles5m.length < 15) {
    return {
      bias4h: 'NEUTRAL',
      bias1h: 'NEUTRAL',
      bias15m: 'NEUTRAL',
      bias5m: 'NEUTRAL',
      alignmentScore: 0,
    };
  }

  const candles15m =
    htf?.candles15m && htf.candles15m.length >= 10
      ? getClosedCandles(htf.candles15m, closedOnly)
      : resampleCandlesToBucketSec(candles5m, 900);
  const candles1h =
    htf?.candles1h && htf.candles1h.length >= 10
      ? getClosedCandles(htf.candles1h, closedOnly)
      : resampleCandlesToBucketSec(candles5m, 3600);
  const candles4h =
    htf?.candles4h && htf.candles4h.length >= 10
      ? getClosedCandles(htf.candles4h, closedOnly)
      : resampleCandlesToBucketSec(candles1h.length >= 10 ? candles1h : candles5m, 14400);

  const getBias = (candles: OhlcCandle[]): 'LONG' | 'SHORT' | 'NEUTRAL' => {
    if (candles.length < 10) return 'NEUTRAL';
    const closes = candles.map((c) => c.close);
    const ema20 = computeEmaSeries(closes, 20);
    const ema50 = computeEmaSeries(closes, 50);
    const cur = closes[closes.length - 1];
    const e20 = ema20[ema20.length - 1];
    const e50 = ema50[ema50.length - 1];
    if (cur > e20 && e20 > e50) return 'LONG';
    if (cur < e20 && e20 < e50) return 'SHORT';
    return 'NEUTRAL';
  };

  const bias4h = getBias(candles4h);
  const bias1h = getBias(candles1h);
  const bias15m = getBias(candles15m);
  const bias5m = getBias(candles5m);

  const directional = [bias4h, bias1h, bias15m, bias5m].filter((b) => b !== 'NEUTRAL');
  if (directional.length === 0) {
    return { bias4h, bias1h, bias15m, bias5m, alignmentScore: 25 };
  }

  let pairMatches = 0;
  let totalPairs = 0;
  if (bias4h !== 'NEUTRAL' && bias1h !== 'NEUTRAL') {
    totalPairs++;
    if (bias4h === bias1h) pairMatches++;
  }
  if (bias1h !== 'NEUTRAL' && bias15m !== 'NEUTRAL') {
    totalPairs++;
    if (bias1h === bias15m) pairMatches++;
  }
  if (bias15m !== 'NEUTRAL' && bias5m !== 'NEUTRAL') {
    totalPairs++;
    if (bias15m === bias5m) pairMatches++;
  }

  const alignmentScore =
    totalPairs > 0 ? Math.round((pairMatches / totalPairs) * 100) : 50;

  return {
    bias4h,
    bias1h,
    bias15m,
    bias5m,
    alignmentScore,
  };
}

// ---------------------------------------------------------------------------
// Module 8: Market Regime Detection (Trending, Ranging, Transition, High Volatility)
// ---------------------------------------------------------------------------
export function analyzeMarketRegime(
  rawCandles: OhlcCandle[],
  options?: PamAnalysisOptions
): MarketRegimeState {
  const candles = getClosedCandles(rawCandles, options?.useLastClosedBar ?? true);
  if (candles.length < 15) {
    return {
      regime: 'RANGING',
      adx: 0,
      atrPct: 0,
      description: 'Insufficient closed candles for regime detection',
    };
  }
  const closes = candles.map((c) => c.close);
  const adxArr = computeAdxSeries(candles, 14);
  const atrArr = computeAtrSeries(candles, 14);
  const adx = adxArr[adxArr.length - 1] || 0;
  const atr = atrArr[atrArr.length - 1] || 0;
  const mark = closes[closes.length - 1] || 0;
  const atrPct = mark > 0 ? (atr / mark) * 100 : 0;

  let regime: MarketRegimeState['regime'] = 'RANGING';
  let description = 'Mean-reverting range conditions';

  if (atrPct >= 1.25) {
    regime = 'HIGH_VOLATILITY';
    description = `High volatility regime (ATR% ${atrPct.toFixed(2)}%)`;
  } else if (adx >= 25) {
    regime = 'TRENDING';
    description = `Strong trending regime (ADX ${adx.toFixed(1)})`;
  } else if (adx >= 18) {
    regime = 'TRANSITION';
    description = `Transition regime (ADX ${adx.toFixed(1)})`;
  } else {
    regime = 'RANGING';
    description = `Mean-reverting range (ADX ${adx.toFixed(1)})`;
  }

  return { regime, adx: +adx.toFixed(1), atrPct: +atrPct.toFixed(2), description };
}

// ---------------------------------------------------------------------------
// Module 9: PA Confluence Scoring (0–100) + AI Authority (Assist + Adaptive)
// ---------------------------------------------------------------------------
export function evaluatePriceActionIntelligence(params: {
  symbol?: string;
  markPrice?: number;
  candles5m: OhlcCandle[];
  candles15m?: OhlcCandle[];
  candles1h?: OhlcCandle[];
  candles4h?: OhlcCandle[];
  toggles?: PamModuleToggles;
  useLastClosedBar?: boolean;
}): PriceActionIntelligenceResult {
  const symbol = String(params.symbol || 'BTCUSDT').toUpperCase();
  const useLastClosedBar = params.useLastClosedBar ?? true;
  const closedCandles = getClosedCandles(params.candles5m || [], useLastClosedBar);
  const lastClosedCandle = closedCandles[closedCandles.length - 1];
  const lastClosedCandleTime = lastClosedCandle
    ? normalizeCandleTimeSec(lastClosedCandle.time)
    : 0;
  const markPrice =
    typeof params.markPrice === 'number' && params.markPrice > 0
      ? params.markPrice
      : lastClosedCandle?.close || 0;
  const toggles = params.toggles || DEFAULT_PAM_TOGGLES;

  if (closedCandles.length < 15) {
    const emptyRankings: StrategyRanking[] = [
      { strategyName: '$15 Micro', matchScore: 0, eligible: false, reason: 'Awaiting live closed candles' },
      { strategyName: '$25 Snapback', matchScore: 0, eligible: false, reason: 'Awaiting live closed candles' },
      { strategyName: '$50 Swing', matchScore: 0, eligible: false, reason: 'Awaiting live closed candles' },
      { strategyName: 'SMC FVG Sweep', matchScore: 0, eligible: false, reason: 'Awaiting live closed candles' },
    ];
    return {
      timestamp: Date.now(),
      symbol,
      markPrice,
      evaluatedCandleCount: closedCandles.length,
      lastClosedCandleTime,
      isClosedCandleMode: useLastClosedBar,
      isInsufficientData: true,
      confluenceScore: 0,
      aiAuthorityVerdict: 'ADAPTIVE_HOLD',
      recommendedStrategy: 'NO_TRADE',
      strategyRankings: emptyRankings,
      marketStructure: {
        lastStructureEvent: 'NONE',
        swingHighs: [],
        swingLows: [],
        bosEvents: [],
        chochEvents: [],
        trendBias: 'CHOP',
      },
      liquidity: [],
      fvgs: [],
      orderBlocks: [],
      candlestickSignals: [],
      supportResistance: [],
      mtfState: {
        bias4h: 'NEUTRAL',
        bias1h: 'NEUTRAL',
        bias15m: 'NEUTRAL',
        bias5m: 'NEUTRAL',
        alignmentScore: 0,
      },
      regimeState: {
        regime: 'RANGING',
        adx: 0,
        atrPct: 0,
        description: 'Awaiting >= 15 closed 5m candles from Delta feed',
      },
      signalExplanations: [],
      rejectionReasons: [
        `Insufficient closed 5m candles (${closedCandles.length}/15 required) for ${symbol}`,
      ],
      auditLogMessage: `PA Engine Standby [${symbol}]: ${closedCandles.length}/15 closed candles available`,
    };
  }

  const closedOpts: PamAnalysisOptions = { useLastClosedBar: false }; // Already sliced once above
  const marketStructure: MarketStructureResult = toggles.marketStructure
    ? analyzeMarketStructure(closedCandles, closedOpts)
    : {
        lastStructureEvent: 'NONE',
        swingHighs: [],
        swingLows: [],
        bosEvents: [],
        chochEvents: [],
        trendBias: 'CHOP',
      };

  const liquidity = toggles.liquidity ? analyzeLiquidity(closedCandles, closedOpts) : [];
  const fvgs = toggles.fvg ? detectFairValueGaps(closedCandles as any) : [];
  const orderBlocks = toggles.orderBlocks ? analyzeOrderBlocks(closedCandles, closedOpts) : [];
  const candlestickSignals = toggles.candlestickIntel
    ? analyzeCandlestickIntelligence(closedCandles, closedOpts)
    : [];
  const supportResistance = toggles.supportResistance
    ? analyzeSupportResistance(closedCandles, closedOpts)
    : [];
  const mtfState = toggles.multiTimeframe
    ? analyzeMultiTimeframe(
        closedCandles,
        {
          candles15m: params.candles15m,
          candles1h: params.candles1h,
          candles4h: params.candles4h,
        },
        { useLastClosedBar }
      )
    : {
        bias4h: 'NEUTRAL' as const,
        bias1h: 'NEUTRAL' as const,
        bias15m: 'NEUTRAL' as const,
        bias5m: 'NEUTRAL' as const,
        alignmentScore: 0,
      };
  const regimeState = toggles.marketRegime
    ? analyzeMarketRegime(closedCandles, closedOpts)
    : {
        regime: 'RANGING' as const,
        adx: 0,
        atrPct: 0,
        description: 'Regime module disabled',
      };

  // Strict non-repainting Confluence Scoring (0–100)
  let score = 20;
  if (toggles.marketStructure) {
    if (marketStructure.trendBias !== 'CHOP') score += 18;
    if (marketStructure.bosEvents.length > 0) score += 6;
    if (marketStructure.chochEvents.length > 0) score += 4;
  }
  if (toggles.multiTimeframe) {
    if (mtfState.alignmentScore >= 100) score += 20;
    else if (mtfState.alignmentScore >= 66) score += 14;
    else if (mtfState.alignmentScore >= 50) score += 6;
  }
  if (toggles.fvg && fvgs.length > 0) score += 10;
  if (toggles.orderBlocks && orderBlocks.some((ob) => !ob.invalidated)) score += 6;
  const hasReclaimSweep = liquidity.some((l) => l.swept && l.sweptByReclaim);
  if (toggles.liquidity && hasReclaimSweep) score += 8;
  if (toggles.candlestickIntel && candlestickSignals.some((s) => s.strength >= 85)) score += 6;
  if (toggles.marketRegime && regimeState.regime === 'TRENDING') score += 4;

  const confluenceScore = toggles.confluenceScoring
    ? Math.min(100, Math.max(0, Math.round(score)))
    : 50;

  // Assist + Adaptive strategy match scores (does NOT modify strategy execution rules)
  const hasFreshDisp = candlestickSignals.some((s) => s.pattern === 'DISPLACEMENT');
  const hasRejection = candlestickSignals.some(
    (s) => s.pattern === 'PIN_BAR' || s.pattern === 'BULL_ENGULFING' || s.pattern === 'BEAR_ENGULFING'
  );
  const retestedKeyLevel = supportResistance.some((sr) => sr.retested);

  const smcScore = Math.min(
    98,
    (fvgs.length > 0 ? 35 : 10) +
      (hasReclaimSweep ? 35 : liquidity.some((l) => l.swept) ? 20 : 5) +
      (marketStructure.chochEvents.length > 0 ? 15 : marketStructure.bosEvents.length > 0 ? 10 : 0) +
      (hasFreshDisp ? 13 : 0)
  );
  const snapbackScore = Math.min(
    98,
    (regimeState.regime === 'RANGING' ? 40 : regimeState.regime === 'TRANSITION' ? 22 : 10) +
      (retestedKeyLevel ? 25 : 8) +
      (hasRejection ? 23 : 5) +
      (hasReclaimSweep ? 10 : 0)
  );
  const microScore = Math.min(
    98,
    (marketStructure.trendBias !== 'CHOP' ? 32 : 12) +
      (regimeState.regime === 'TRENDING' ? 28 : regimeState.regime === 'HIGH_VOLATILITY' ? 18 : 10) +
      (mtfState.alignmentScore >= 66 ? 22 : 8) +
      (hasFreshDisp ? 14 : 6)
  );
  const swingScore = Math.min(
    98,
    (mtfState.alignmentScore >= 100 ? 45 : mtfState.alignmentScore >= 66 ? 30 : 10) +
      (marketStructure.trendBias !== 'CHOP' ? 25 : 8) +
      (orderBlocks.some((ob) => !ob.invalidated) ? 14 : 4) +
      (regimeState.regime === 'TRENDING' ? 14 : 6)
  );

  const strategyRankings: StrategyRanking[] = [
    {
      strategyName: 'SMC FVG Sweep',
      matchScore: smcScore,
      eligible: smcScore >= 65 && fvgs.length > 0,
      reason:
        fvgs.length > 0 && hasReclaimSweep
          ? 'Unmitigated FVG + reclaimed liquidity sweep on closed bars'
          : fvgs.length > 0
          ? 'Active FVG zone found; awaiting reclaimed liquidity sweep'
          : 'Awaiting closed-bar FVG & liquidity sweep',
    },
    {
      strategyName: '$25 Snapback',
      matchScore: snapbackScore,
      eligible: snapbackScore >= 65 && regimeState.regime !== 'TRENDING',
      reason:
        regimeState.regime === 'RANGING'
          ? retestedKeyLevel
            ? 'Ranging regime with key PDH/PDL/S&R retest'
            : 'Mean-reverting regime favors Camarilla Snapback'
          : 'Trending regime reduces mean-reversion edge',
    },
    {
      strategyName: '$15 Micro',
      matchScore: microScore,
      eligible: microScore >= 65 && marketStructure.trendBias !== 'CHOP',
      reason:
        marketStructure.trendBias !== 'CHOP'
          ? `Closed-bar ${marketStructure.trendBias} structure (${marketStructure.lastStructureEvent})`
          : 'Choppy market structure — awaiting directional break',
    },
    {
      strategyName: '$50 Swing',
      matchScore: swingScore,
      eligible: swingScore >= 65 && mtfState.alignmentScore >= 66,
      reason:
        mtfState.alignmentScore >= 66
          ? `Strong MTF alignment (${mtfState.alignmentScore}%) across 4H/1H/15M/5M`
          : `MTF conflict (${mtfState.alignmentScore}%) limits swing conviction`,
    },
  ];

  strategyRankings.sort((a, b) => b.matchScore - a.matchScore);

  const signalExplanations: string[] = [];
  const rejectionReasons: string[] = [];
  const top = strategyRankings[0];

  let aiAuthorityVerdict: PriceActionIntelligenceResult['aiAuthorityVerdict'] = 'ADAPTIVE_HOLD';
  let recommendedStrategy: PriceActionIntelligenceResult['recommendedStrategy'] = 'NO_TRADE';

  if (confluenceScore < 55) {
    aiAuthorityVerdict = 'NO_TRADE_CONFLICT';
    recommendedStrategy = 'NO_TRADE';
    rejectionReasons.push(`Low PA Confluence Score (${confluenceScore}/100 < 55 threshold)`);
  } else if (mtfState.alignmentScore < 50 && toggles.multiTimeframe) {
    aiAuthorityVerdict = 'NO_TRADE_CONFLICT';
    recommendedStrategy = 'NO_TRADE';
    rejectionReasons.push(
      `MTF Conflict (${mtfState.alignmentScore}%): 4H=${mtfState.bias4h} / 1H=${mtfState.bias1h} / 15M=${mtfState.bias15m} / 5M=${mtfState.bias5m}`
    );
  } else if (!top.eligible) {
    aiAuthorityVerdict = 'ADAPTIVE_HOLD';
    recommendedStrategy = 'NO_TRADE';
    rejectionReasons.push(`No eligible strategy passed PA gates (${top.strategyName}: ${top.reason})`);
  } else {
    aiAuthorityVerdict = 'EXECUTE_RECOMMENDED';
    recommendedStrategy = top.strategyName;
    signalExplanations.push(
      `Closed-Bar PA Confluence: ${confluenceScore}/100 · Regime: ${regimeState.regime} (ADX ${regimeState.adx})`
    );
    signalExplanations.push(
      `Market Structure: ${marketStructure.trendBias} (${marketStructure.lastStructureEvent}) · ${marketStructure.bosEvents.length} BOS / ${marketStructure.chochEvents.length} CHoCH`
    );
    signalExplanations.push(
      `Top Ranked Strategy: ${recommendedStrategy} (${top.matchScore}% match) — ${top.reason}`
    );
    if (hasReclaimSweep) {
      signalExplanations.push('Confirmed liquidity sweep & reclaim detected on closed candles.');
    }
    if (fvgs.length > 0) {
      signalExplanations.push(`${fvgs.length} unmitigated/partial FVG zone(s) active.`);
    }
  }

  if (regimeState.regime === 'HIGH_VOLATILITY') {
    rejectionReasons.push(`Elevated volatility warning (ATR% ${regimeState.atrPct}%) — verify stops`);
  }

  const auditLogMessage = `PA [${symbol}] closed=${closedCandles.length} · Score=${confluenceScore}/100 · Bias=${marketStructure.trendBias} · Verdict=${aiAuthorityVerdict} · Top=${recommendedStrategy}`;

  return {
    timestamp: Date.now(),
    symbol,
    markPrice,
    evaluatedCandleCount: closedCandles.length,
    lastClosedCandleTime,
    isClosedCandleMode: useLastClosedBar,
    isInsufficientData: false,
    confluenceScore,
    aiAuthorityVerdict,
    recommendedStrategy,
    strategyRankings,
    marketStructure,
    liquidity,
    fvgs,
    orderBlocks,
    candlestickSignals,
    supportResistance,
    mtfState,
    regimeState,
    signalExplanations,
    rejectionReasons,
    auditLogMessage,
  };
}

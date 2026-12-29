/**
 * $25 PA SNIPER — PURE PRICE ACTION ENGINE
 *
 * Strictly zero traditional technical indicators:
 *   NO ADX, NO RSI, NO EMA 9/21, NO Camarilla Pivots, NO ATR, NO indicator scoring.
 *
 * Evaluates raw closed OHLC candles across 4H, 1H, 15M, and 5M using:
 *   - Multi-timeframe market structure (HH / HL / LH / LL, BOS, CHoCH)
 *   - Liquidity engineering & sweeps (BSL, SSL, EQH, EQL, inducement, stop-runs)
 *   - Support / Resistance & Premium / Discount (50% equilibrium dealing range)
 *   - Displacement & FVG lifecycle tracking (creation, mitigation %, invalidation, retest)
 *   - Strictly closed 5M candlestick confirmation (Engulfing, Pin-Bar, Displacement, BOS/CHoCH, FVG Retest)
 *   - Structural invalidation & non-chasing distance validation
 */

export const PA_SNIPER_STRATEGY_ID = 'PA_SNIPER_25' as const;
export const PA_SNIPER_DISPLAY_NAME = '$25 PA SNIPER — PURE PRICE ACTION' as const;
export const PA_SNIPER_BADGE = '$25 PA SNIPER' as const;

export interface PaCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  isClosed?: boolean;
}

export type PaDirection = 'LONG' | 'SHORT' | 'NEUTRAL';
export type PaSetupPathway = 'RANGE_REVERSAL' | 'TREND_EXHAUSTION' | 'NONE';
export type PaStructuralRegime =
  | 'TRENDING_BULLISH'
  | 'TRENDING_BEARISH'
  | 'RANGING'
  | 'TRANSITIONAL'
  | 'EXHAUSTION_POSSIBLE'
  | 'UNCLEAR';

export type PaQualityTier = 'HIGH_QUALITY' | 'QUALIFIED' | 'WAIT' | 'REJECT';
export type PaDecisionVerdict = 'QUALIFIED' | 'WAIT' | 'NO_TRADE';

export interface PaSniperScoreWeights {
  htfContext: number; // max 15
  liquiditySweep: number; // max 20
  bosChoch: number; // max 20
  displacement: number; // max 15
  fvgRetest: number; // max 10
  setup15m: number; // max 10
  entry5m: number; // max 10
}

export interface PaSniperConfig {
  weights: PaSniperScoreWeights;
  thresholds: {
    highQualityMin: number; // 85
    qualifiedMin: number; // 75
    waitMin: number; // 60
  };
  minClosedBars: {
    m5: number;
    m15: number;
    h1: number;
    h4: number;
  };
  maxStaleMs: {
    m5: number;
    m15: number;
    h1: number;
    h4: number;
  };
  signalTtlMs: number;
  eqLevelTolerancePct: number;
  displacementBodyRatioMin: number;
  displacementRangeMedianMultiple: number;
  fvgMinGapMedianMultiple: number;
  maxExtensionMedianMultiple: number;
  minStopDistancePct: number;
  maxStopDistancePct: number;
  minRiskRewardRatio: number;
  maxSpreadPct: number;
}

export const DEFAULT_PA_SNIPER_CONFIG: PaSniperConfig = {
  weights: {
    htfContext: 15,
    liquiditySweep: 20,
    bosChoch: 20,
    displacement: 15,
    fvgRetest: 10,
    setup15m: 10,
    entry5m: 10,
  },
  thresholds: {
    highQualityMin: 85,
    qualifiedMin: 75,
    waitMin: 60,
  },
  minClosedBars: {
    m5: 16,
    m15: 16,
    h1: 12,
    h4: 8,
  },
  maxStaleMs: {
    m5: 20 * 60_000,
    m15: 45 * 60_000,
    h1: 3 * 3600_000,
    h4: 12 * 3600_000,
  },
  signalTtlMs: 15 * 60_000,
  eqLevelTolerancePct: 0.22,
  displacementBodyRatioMin: 0.54,
  displacementRangeMedianMultiple: 1.25,
  fvgMinGapMedianMultiple: 0.15,
  maxExtensionMedianMultiple: 1.85,
  minStopDistancePct: 0.08,
  maxStopDistancePct: 1.85,
  minRiskRewardRatio: 1.25,
  maxSpreadPct: 0.15,
};

export interface PaSwingPoint {
  index: number;
  time: number;
  price: number;
  kind: 'HIGH' | 'LOW';
  label?: 'HH' | 'LH' | 'HL' | 'LL';
}

export interface PaStructureEvent {
  kind: 'BOS' | 'CHOCH';
  direction: 'BULL' | 'BEAR';
  index: number;
  time: number;
  brokenLevel: number;
  closePrice: number;
}

export interface PaLiquidityPool {
  id: string;
  timeframe: '4H' | '1H' | '15M';
  type: 'BSL' | 'SSL' | 'EQH' | 'EQL' | 'INDUCEMENT';
  price: number;
  touchCount: number;
  time: number;
}

export interface PaSweepEvent {
  detected: boolean;
  timeframe: '1H' | '15M' | '5M' | 'NONE';
  direction: 'BULLISH_SSL_SWEEP' | 'BEARISH_BSL_SWEEP' | 'NONE';
  poolType: PaLiquidityPool['type'] | 'SWING_HIGH' | 'SWING_LOW' | 'NONE';
  sweptLevel: number;
  sweepExtreme: number;
  reclaimClose: number;
  rejectedBackInside: boolean;
  wickRejectionRatio: number;
  barsAgo: number;
  sweepTime: number;
  failedReason?: string;
}

export interface PaFvgZone {
  id: string;
  timeframe: '15M' | '5M';
  direction: 'BULLISH' | 'BEARISH';
  upper: number;
  lower: number;
  midpoint: number;
  createdAt: number;
  createdIndex: number;
  mitigationPct: number;
  status: 'UNMITIGATED' | 'PARTIALLY_MITIGATED' | 'FULLY_MITIGATED' | 'INVALIDATED';
  retested: boolean;
  retestHeld: boolean;
  invalidated: boolean;
}

export interface PaDisplacementResult {
  detected: boolean;
  direction: 'BULLISH' | 'BEARISH' | 'NONE';
  bodyRatio: number;
  rangeMultipleVsMedian: number;
  brokeOpposingStructure: boolean;
  candleTime: number;
  score: number;
  reason: string;
}

export interface PaZoneContext {
  rangeHigh: number;
  rangeLow: number;
  equilibrium: number;
  zone: 'PREMIUM' | 'DISCOUNT' | 'EQUILIBRIUM';
  positionPct: number; // 0 = rangeLow, 100 = rangeHigh
}

export interface PaTimeframeStructureSummary {
  timeframe: '4H' | '1H' | '15M' | '5M';
  closedBarsCount: number;
  lastClosedTime: number;
  lastClose: number;
  bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  lastSequenceLabel: string;
  swingHighs: PaSwingPoint[];
  swingLows: PaSwingPoint[];
  lastBos: PaStructureEvent | null;
  lastChoch: PaStructureEvent | null;
  srZones: Array<{ kind: 'RESISTANCE' | 'SUPPORT'; low: number; high: number }>;
  liquidityPools: PaLiquidityPool[];
  dealingRange: PaZoneContext;
  inducementLevel?: number | null;
  supplyZones: Array<{ low: number; high: number }>;
  demandZones: Array<{ low: number; high: number }>;
}

export interface Pa5mConfirmationResult {
  confirmed: boolean;
  direction: PaDirection;
  pattern:
    | 'BULL_ENGULFING'
    | 'BEAR_ENGULFING'
    | 'PIN_BAR_BULL'
    | 'PIN_BAR_BEAR'
    | 'DISPLACEMENT_BULL'
    | 'DISPLACEMENT_BEAR'
    | 'BOS_CHOCH_CONFIRM'
    | 'FVG_RETEST_HOLD'
    | 'NONE';
  lastClosedTime: number;
  entryPrice: number;
  invalidationPrice: number;
  stopDistancePct: number;
  projectedTargetPrice: number;
  riskRewardRatio: number;
  overExtended: boolean;
  extensionMultiple: number;
  reason: string;
}

export interface PaScoreBreakdown {
  htfContext: number; // /15
  liquiditySweep: number; // /20
  bosChoch: number; // /20
  displacement: number; // /15
  fvgRetest: number; // /10
  setup15m: number; // /10
  entry5m: number; // /10
  total: number; // /100
  tier: PaQualityTier;
}

export interface PaSniperInput {
  symbol: string;
  candles4h?: ReadonlyArray<PaCandle> | null;
  candles1h?: ReadonlyArray<PaCandle> | null;
  candles15m?: ReadonlyArray<PaCandle> | null;
  candles5m?: ReadonlyArray<PaCandle> | null;
  liveMarkPrice?: number | null;
  spreadPct?: number | null;
  liquidityOk?: boolean;
  nowMs?: number;
  /** Default true: drops live forming candle unless timestamp confirms it has closed. */
  excludeFormingBar?: boolean;
  /** Useful in backtests / historical unit fixtures where timestamps are in the past relative to wall-clock. */
  skipStalenessCheck?: boolean;
  previousSignal?: {
    signalId: string;
    direction: 'LONG' | 'SHORT';
    pathway: PaSetupPathway;
    createdAtMs: number;
    expiresAtMs: number;
    invalidationPrice: number;
  } | null;
  config?: Partial<PaSniperConfig>;
}

export interface PaSniperEvaluation {
  strategyId: typeof PA_SNIPER_STRATEGY_ID;
  strategyName: typeof PA_SNIPER_DISPLAY_NAME;
  strategyBadge: typeof PA_SNIPER_BADGE;
  symbol: string;
  signalId: string;
  evaluatedAtMs: number;
  lastClosed5mTimeMs: number;
  expiresAtMs: number;
  isExpired: boolean;
  verdict: PaDecisionVerdict;
  direction: PaDirection;
  pathway: PaSetupPathway;
  regime: PaStructuralRegime;
  regimeReason: string;
  dataValid: boolean;
  dataIssues: string[];
  htf4hValid: boolean;
  htf1hValid: boolean;
  sweepValid: boolean;
  setup15mValid: boolean;
  bosChochValid: boolean;
  displacementValid: boolean;
  fvgRetestValid: boolean;
  entry5mValid: boolean;
  executionQualityValid: boolean;
  structure4h: PaTimeframeStructureSummary | null;
  structure1h: PaTimeframeStructureSummary | null;
  structure15m: PaTimeframeStructureSummary | null;
  structure5m: PaTimeframeStructureSummary | null;
  sweep: PaSweepEvent;
  displacement: PaDisplacementResult;
  fvgs: PaFvgZone[];
  activeFvg: PaFvgZone | null;
  entry5m: Pa5mConfirmationResult;
  score: PaScoreBreakdown;
  entryPrice: number;
  invalidationPrice: number;
  projectedTargetPrice: number;
  riskRewardRatio: number;
  hardNoTradeReasons: string[];
  waitReasons: string[];
  noTradeReason: string;
  summaryText: string;
}

// ---------------------------------------------------------------------------
// Helpers (100% Pure OHLC — Zero Technical Indicators)
// ---------------------------------------------------------------------------

export function toEpochMs(rawTime: number): number {
  if (!Number.isFinite(rawTime) || rawTime <= 0) return 0;
  return rawTime > 1e12 ? Math.round(rawTime) : Math.round(rawTime * 1000);
}

function toEpochSec(rawTime: number): number {
  if (!Number.isFinite(rawTime) || rawTime <= 0) return 0;
  return rawTime > 1e12 ? Math.floor(rawTime / 1000) : Math.floor(rawTime);
}

function mergeConfig(partial?: Partial<PaSniperConfig>): PaSniperConfig {
  if (!partial) return DEFAULT_PA_SNIPER_CONFIG;
  return {
    ...DEFAULT_PA_SNIPER_CONFIG,
    ...partial,
    weights: { ...DEFAULT_PA_SNIPER_CONFIG.weights, ...(partial.weights || {}) },
    thresholds: { ...DEFAULT_PA_SNIPER_CONFIG.thresholds, ...(partial.thresholds || {}) },
    minClosedBars: { ...DEFAULT_PA_SNIPER_CONFIG.minClosedBars, ...(partial.minClosedBars || {}) },
    maxStaleMs: { ...DEFAULT_PA_SNIPER_CONFIG.maxStaleMs, ...(partial.maxStaleMs || {}) },
  };
}

function isValidCandle(c: any): c is PaCandle {
  if (!c || typeof c !== 'object') return false;
  const open = Number(c.open);
  const high = Number(c.high);
  const low = Number(c.low);
  const close = Number(c.close);
  const time = Number(c.time);
  return (
    Number.isFinite(time) &&
    time > 0 &&
    Number.isFinite(open) &&
    open > 0 &&
    Number.isFinite(high) &&
    Number.isFinite(low) &&
    Number.isFinite(close) &&
    close > 0 &&
    high >= low &&
    high >= Math.max(open, close) - 1e-9 &&
    low <= Math.min(open, close) + 1e-9
  );
}

export function extractClosedPaBars(
  rawBars: ReadonlyArray<PaCandle> | null | undefined,
  tfSec: number,
  options?: { excludeFormingBar?: boolean; nowMs?: number }
): PaCandle[] {
  if (!Array.isArray(rawBars) || rawBars.length === 0) return [];
  const valid = rawBars
    .filter(isValidCandle)
    .map((c) => ({
      time: toEpochSec(c.time),
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      volume: Number.isFinite(Number(c.volume)) ? Number(c.volume) : 0,
      isClosed: c.isClosed,
    }))
    .sort((a, b) => a.time - b.time);

  // Deduplicate identical timestamps (keep last)
  const deduped: PaCandle[] = [];
  for (const bar of valid) {
    if (deduped.length > 0 && deduped[deduped.length - 1].time === bar.time) {
      deduped[deduped.length - 1] = bar;
    } else {
      deduped.push(bar);
    }
  }

  if (deduped.length === 0) return [];

  const excludeForming = options?.excludeFormingBar !== false;
  if (!excludeForming) {
    return deduped.filter((b) => b.isClosed !== false);
  }

  const last = deduped[deduped.length - 1];
  if (last.isClosed === false) {
    return deduped.slice(0, -1);
  }
  if (last.isClosed === true) {
    return deduped;
  }

  if (options?.nowMs && Number.isFinite(options.nowMs)) {
    const nowSec = Math.floor(options.nowMs / 1000);
    // A candle is closed once its close boundary `bar.time + tfSec` has elapsed.
    if (last.time + tfSec <= nowSec) {
      return deduped;
    }
    return deduped.slice(0, -1);
  }

  // Without explicit `nowMs` or `isClosed: true`, conservatively drop the trailing live bar.
  return deduped.length > 1 ? deduped.slice(0, -1) : [];
}

function median(values: number[]): number {
  const clean = values.filter((v) => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (clean.length === 0) return 0;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 === 0 ? (clean[mid - 1] + clean[mid]) / 2 : clean[mid];
}

function computeMedianBarRange(bars: ReadonlyArray<PaCandle>, lookback = 20): number {
  const slice = bars.slice(-Math.max(4, lookback));
  const m = median(slice.map((b) => b.high - b.low));
  if (m > 0) return m;
  const last = slice[slice.length - 1];
  return last ? Math.max(last.close * 0.002, 1e-8) : 1;
}

function buildDealingRange(
  swingHighs: PaSwingPoint[],
  swingLows: PaSwingPoint[],
  bars: ReadonlyArray<PaCandle>,
  currentPrice: number
): PaZoneContext {
  const recentBars = bars.slice(-24);
  const recentHigh =
    swingHighs.length > 0
      ? Math.max(...swingHighs.slice(-3).map((s) => s.price))
      : Math.max(...recentBars.map((b) => b.high));
  const recentLow =
    swingLows.length > 0
      ? Math.min(...swingLows.slice(-3).map((s) => s.price))
      : Math.min(...recentBars.map((b) => b.low));

  const rangeHigh = Math.max(recentHigh, recentLow + 1e-9);
  const rangeLow = recentLow;
  const span = Math.max(rangeHigh - rangeLow, 1e-9);
  const equilibrium = (rangeHigh + rangeLow) / 2;
  const positionPct = Math.max(0, Math.min(100, ((currentPrice - rangeLow) / span) * 100));

  let zone: PaZoneContext['zone'] = 'EQUILIBRIUM';
  if (positionPct >= 52) zone = 'PREMIUM';
  else if (positionPct <= 48) zone = 'DISCOUNT';

  return {
    rangeHigh,
    rangeLow,
    equilibrium,
    zone,
    positionPct: Number(positionPct.toFixed(1)),
  };
}

// ---------------------------------------------------------------------------
// Structural Timeframe Analyzer (HH/HL/LH/LL, BOS, CHoCH, S/R, Liquidity, S/D)
// ---------------------------------------------------------------------------

export function analyzeTimeframePriceAction(
  timeframe: '4H' | '1H' | '15M' | '5M',
  closedBars: ReadonlyArray<PaCandle>,
  cfg: PaSniperConfig = DEFAULT_PA_SNIPER_CONFIG
): PaTimeframeStructureSummary {
  const pivotSpan = timeframe === '4H' || timeframe === '1H' ? 1 : 2;
  const swingHighs: PaSwingPoint[] = [];
  const swingLows: PaSwingPoint[] = [];
  const bosEvents: PaStructureEvent[] = [];
  const chochEvents: PaStructureEvent[] = [];

  let bias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  let lastSequenceLabel = 'NEUTRAL';
  let lastSwingHigh: PaSwingPoint | null = null;
  let lastSwingLow: PaSwingPoint | null = null;
  const brokenHighIndices = new Set<number>();
  const brokenLowIndices = new Set<number>();

  if (closedBars.length >= pivotSpan * 2 + 3) {
    for (let i = pivotSpan * 2; i < closedBars.length; i++) {
      const pIdx = i - pivotSpan;
      const p = closedBars[pIdx];

      let isHigh = true;
      let isLow = true;
      for (let off = 1; off <= pivotSpan; off++) {
        const left = closedBars[pIdx - off];
        const right = closedBars[pIdx + off];
        if (!left || !right) {
          isHigh = false;
          isLow = false;
          break;
        }
        if (p.high <= left.high || p.high < right.high) isHigh = false;
        if (p.low >= left.low || p.low > right.low) isLow = false;
      }

      if (isHigh) {
        const label: 'HH' | 'LH' = lastSwingHigh && p.high < lastSwingHigh.price ? 'LH' : 'HH';
        const pt: PaSwingPoint = {
          index: pIdx,
          time: p.time,
          price: p.high,
          kind: 'HIGH',
          label: lastSwingHigh ? label : undefined,
        };
        swingHighs.push(pt);
        lastSwingHigh = pt;
        if (pt.label) lastSequenceLabel = pt.label;
      }

      if (isLow) {
        const label: 'HL' | 'LL' = lastSwingLow && p.low > lastSwingLow.price ? 'HL' : 'LL';
        const pt: PaSwingPoint = {
          index: pIdx,
          time: p.time,
          price: p.low,
          kind: 'LOW',
          label: lastSwingLow ? label : undefined,
        };
        swingLows.push(pt);
        lastSwingLow = pt;
        if (pt.label) lastSequenceLabel = pt.label;
      }

      const bar = closedBars[i];
      if (lastSwingHigh && !brokenHighIndices.has(lastSwingHigh.index) && bar.close > lastSwingHigh.price) {
        brokenHighIndices.add(lastSwingHigh.index);
        if (bias === 'BEARISH') {
          chochEvents.push({
            kind: 'CHOCH',
            direction: 'BULL',
            index: i,
            time: bar.time,
            brokenLevel: lastSwingHigh.price,
            closePrice: bar.close,
          });
          lastSequenceLabel = 'CHOCH_BULL';
        } else {
          bosEvents.push({
            kind: 'BOS',
            direction: 'BULL',
            index: i,
            time: bar.time,
            brokenLevel: lastSwingHigh.price,
            closePrice: bar.close,
          });
          lastSequenceLabel = 'BOS_BULL';
        }
        bias = 'BULLISH';
      }

      if (lastSwingLow && !brokenLowIndices.has(lastSwingLow.index) && bar.close < lastSwingLow.price) {
        brokenLowIndices.add(lastSwingLow.index);
        if (bias === 'BULLISH') {
          chochEvents.push({
            kind: 'CHOCH',
            direction: 'BEAR',
            index: i,
            time: bar.time,
            brokenLevel: lastSwingLow.price,
            closePrice: bar.close,
          });
          lastSequenceLabel = 'CHOCH_BEAR';
        } else {
          bosEvents.push({
            kind: 'BOS',
            direction: 'BEAR',
            index: i,
            time: bar.time,
            brokenLevel: lastSwingLow.price,
            closePrice: bar.close,
          });
          lastSequenceLabel = 'BOS_BEAR';
        }
        bias = 'BEARISH';
      }
    }
  }

  // Fallback bias from swing progression if no full close BOS occurred yet
  if (bias === 'NEUTRAL' && swingHighs.length >= 2 && swingLows.length >= 2) {
    const sh1 = swingHighs[swingHighs.length - 1];
    const sh0 = swingHighs[swingHighs.length - 2];
    const sl1 = swingLows[swingLows.length - 1];
    const sl0 = swingLows[swingLows.length - 2];
    if (sh1.price > sh0.price && sl1.price > sl0.price) {
      bias = 'BULLISH';
      lastSequenceLabel = 'HH_HL';
    } else if (sh1.price < sh0.price && sl1.price < sl0.price) {
      bias = 'BEARISH';
      lastSequenceLabel = 'LH_LL';
    }
  }

  const lastBar = closedBars[closedBars.length - 1];
  const lastClose = lastBar ? lastBar.close : 0;
  const lastClosedTime = lastBar ? lastBar.time : 0;
  const medianRange = computeMedianBarRange(closedBars, 20);
  const eqTolerance = Math.max((lastClose * cfg.eqLevelTolerancePct) / 100, medianRange * 0.35);

  const liquidityPools: PaLiquidityPool[] = [];
  if (timeframe !== '5M') {
    const recentHighs = swingHighs.slice(-6);
    const recentLows = swingLows.slice(-6);

    // Detect Equal Highs (EQH) and BSL
    for (let i = 0; i < recentHighs.length; i++) {
      let touches = 1;
      for (let j = i + 1; j < recentHighs.length; j++) {
        if (Math.abs(recentHighs[i].price - recentHighs[j].price) <= eqTolerance) {
          touches++;
        }
      }
      const poolType = touches >= 2 ? 'EQH' : 'BSL';
      liquidityPools.push({
        id: `${timeframe}-${poolType}-${recentHighs[i].index}`,
        timeframe,
        type: poolType,
        price: recentHighs[i].price,
        touchCount: touches,
        time: recentHighs[i].time,
      });
    }

    // Detect Equal Lows (EQL) and SSL
    for (let i = 0; i < recentLows.length; i++) {
      let touches = 1;
      for (let j = i + 1; j < recentLows.length; j++) {
        if (Math.abs(recentLows[i].price - recentLows[j].price) <= eqTolerance) {
          touches++;
        }
      }
      const poolType = touches >= 2 ? 'EQL' : 'SSL';
      liquidityPools.push({
        id: `${timeframe}-${poolType}-${recentLows[i].index}`,
        timeframe,
        type: poolType,
        price: recentLows[i].price,
        touchCount: touches,
        time: recentLows[i].time,
      });
    }
  }

  // Supply & Demand Zones (last opposing candle before a BOS/CHoCH move)
  const supplyZones: Array<{ low: number; high: number }> = [];
  const demandZones: Array<{ low: number; high: number }> = [];
  const allBreaks = [...bosEvents, ...chochEvents].sort((a, b) => a.index - b.index).slice(-4);
  for (const br of allBreaks) {
    for (let k = br.index - 1; k >= Math.max(0, br.index - 6); k--) {
      const c = closedBars[k];
      if (br.direction === 'BULL' && c.close < c.open) {
        demandZones.push({ low: c.low, high: c.high });
        break;
      }
      if (br.direction === 'BEAR' && c.close > c.open) {
        supplyZones.push({ low: c.low, high: c.high });
        break;
      }
    }
  }

  // Major S/R Zones around swings
  const srZones: Array<{ kind: 'RESISTANCE' | 'SUPPORT'; low: number; high: number }> = [];
  for (const sh of swingHighs.slice(-4)) {
    srZones.push({
      kind: 'RESISTANCE',
      low: sh.price - medianRange * 0.25,
      high: sh.price + medianRange * 0.25,
    });
  }
  for (const sl of swingLows.slice(-4)) {
    srZones.push({
      kind: 'SUPPORT',
      low: sl.price - medianRange * 0.25,
      high: sl.price + medianRange * 0.25,
    });
  }

  // Inducement level (minor internal swing right before external extreme)
  let inducementLevel: number | null = null;
  if (bias === 'BULLISH' && swingLows.length >= 2) {
    inducementLevel = swingLows[swingLows.length - 1].price;
  } else if (bias === 'BEARISH' && swingHighs.length >= 2) {
    inducementLevel = swingHighs[swingHighs.length - 1].price;
  }

  const lastBos = bosEvents.length > 0 ? bosEvents[bosEvents.length - 1] : null;
  const lastChoch = chochEvents.length > 0 ? chochEvents[chochEvents.length - 1] : null;

  return {
    timeframe,
    closedBarsCount: closedBars.length,
    lastClosedTime,
    lastClose,
    bias,
    lastSequenceLabel,
    swingHighs: swingHighs.slice(-8),
    swingLows: swingLows.slice(-8),
    lastBos,
    lastChoch,
    srZones,
    liquidityPools,
    dealingRange: buildDealingRange(swingHighs, swingLows, closedBars, lastClose),
    inducementLevel,
    supplyZones,
    demandZones,
  };
}

// ---------------------------------------------------------------------------
// FVG Lifecycle Tracker (Pure Price Action — Zero ATR)
// ---------------------------------------------------------------------------

export function detectPurePaFvgs(
  timeframe: '15M' | '5M',
  closedBars: ReadonlyArray<PaCandle>,
  cfg: PaSniperConfig = DEFAULT_PA_SNIPER_CONFIG
): PaFvgZone[] {
  if (closedBars.length < 6) return [];
  const medianRange = computeMedianBarRange(closedBars, 20);
  const minGap = medianRange * cfg.fvgMinGapMedianMultiple;
  const fvgs: PaFvgZone[] = [];

  for (let i = 2; i < closedBars.length; i++) {
    const c1 = closedBars[i - 2];
    const c3 = closedBars[i];

    // Bullish FVG: c1.high < c3.low
    if (c1.high < c3.low) {
      const gap = c3.low - c1.high;
      if (gap >= minGap) {
        fvgs.push({
          id: `pa-fvg-${timeframe}-bull-${c3.time}-${i}`,
          timeframe,
          direction: 'BULLISH',
          lower: c1.high,
          upper: c3.low,
          midpoint: (c1.high + c3.low) / 2,
          createdAt: c3.time,
          createdIndex: i,
          mitigationPct: 0,
          status: 'UNMITIGATED',
          retested: false,
          retestHeld: false,
          invalidated: false,
        });
      }
    }

    // Bearish FVG: c1.low > c3.high
    if (c1.low > c3.high) {
      const gap = c1.low - c3.high;
      if (gap >= minGap) {
        fvgs.push({
          id: `pa-fvg-${timeframe}-bear-${c3.time}-${i}`,
          timeframe,
          direction: 'BEARISH',
          lower: c3.high,
          upper: c1.low,
          midpoint: (c3.high + c1.low) / 2,
          createdAt: c3.time,
          createdIndex: i,
          mitigationPct: 0,
          status: 'UNMITIGATED',
          retested: false,
          retestHeld: false,
          invalidated: false,
        });
      }
    }
  }

  // Track lifecycle on subsequent closed bars
  for (const fvg of fvgs) {
    const span = Math.max(fvg.upper - fvg.lower, 1e-9);
    for (let j = fvg.createdIndex + 1; j < closedBars.length; j++) {
      const bar = closedBars[j];
      if (fvg.direction === 'BULLISH') {
        if (bar.close < fvg.lower) {
          fvg.status = 'INVALIDATED';
          fvg.invalidated = true;
          fvg.mitigationPct = 100;
          fvg.retestHeld = false;
          break;
        }
        if (bar.low <= fvg.upper) {
          fvg.retested = true;
          const depth = Math.min(span, Math.max(0, fvg.upper - Math.max(fvg.lower, bar.low)));
          const pct = Math.min(99, Math.max(1, Math.round((depth / span) * 100)));
          fvg.mitigationPct = Math.max(fvg.mitigationPct, pct);
          if (bar.close >= fvg.midpoint || bar.close >= fvg.lower) {
            fvg.retestHeld = bar.close >= fvg.upper || (bar.close >= fvg.midpoint && bar.close > bar.open);
          }
          fvg.status = fvg.mitigationPct >= 99 ? 'FULLY_MITIGATED' : 'PARTIALLY_MITIGATED';
        }
      } else {
        if (bar.close > fvg.upper) {
          fvg.status = 'INVALIDATED';
          fvg.invalidated = true;
          fvg.mitigationPct = 100;
          fvg.retestHeld = false;
          break;
        }
        if (bar.high >= fvg.lower) {
          fvg.retested = true;
          const depth = Math.min(span, Math.max(0, Math.min(fvg.upper, bar.high) - fvg.lower));
          const pct = Math.min(99, Math.max(1, Math.round((depth / span) * 100)));
          fvg.mitigationPct = Math.max(fvg.mitigationPct, pct);
          if (bar.close <= fvg.midpoint || bar.close <= fvg.upper) {
            fvg.retestHeld = bar.close <= fvg.lower || (bar.close <= fvg.midpoint && bar.close < bar.open);
          }
          fvg.status = fvg.mitigationPct >= 99 ? 'FULLY_MITIGATED' : 'PARTIALLY_MITIGATED';
        }
      }
    }
  }

  return fvgs.slice(-12);
}

// ---------------------------------------------------------------------------
// Liquidity Sweep & Rejection Analyzer
// ---------------------------------------------------------------------------

function detectBestSweep(
  bars15m: ReadonlyArray<PaCandle>,
  bars5m: ReadonlyArray<PaCandle>,
  struct1h: PaTimeframeStructureSummary,
  struct15m: PaTimeframeStructureSummary
): PaSweepEvent {
  const empty: PaSweepEvent = {
    detected: false,
    timeframe: 'NONE',
    direction: 'NONE',
    poolType: 'NONE',
    sweptLevel: 0,
    sweepExtreme: 0,
    reclaimClose: 0,
    rejectedBackInside: false,
    wickRejectionRatio: 0,
    barsAgo: 99,
    sweepTime: 0,
  };

  // Candidate SSL & BSL levels from 1H + 15M prior swings/pools (excluding the very last 2 bars to prevent self-reference)
  const bslCandidates = [
    ...struct1h.liquidityPools.filter((p) => p.type === 'BSL' || p.type === 'EQH'),
    ...struct15m.liquidityPools.filter((p) => p.type === 'BSL' || p.type === 'EQH'),
  ];
  const sslCandidates = [
    ...struct1h.liquidityPools.filter((p) => p.type === 'SSL' || p.type === 'EQL'),
    ...struct15m.liquidityPools.filter((p) => p.type === 'SSL' || p.type === 'EQL'),
  ];

  // Fallback range boundary levels from earlier 15M bars
  if (bars15m.length >= 12) {
    const prior15m = bars15m.slice(-24, -4);
    if (prior15m.length >= 4) {
      bslCandidates.push({
        id: '15m-range-high',
        timeframe: '15M',
        type: 'BSL',
        price: Math.max(...prior15m.map((b) => b.high)),
        touchCount: 1,
        time: prior15m[prior15m.length - 1].time,
      });
      sslCandidates.push({
        id: '15m-range-low',
        timeframe: '15M',
        type: 'SSL',
        price: Math.min(...prior15m.map((b) => b.low)),
        touchCount: 1,
        time: prior15m[prior15m.length - 1].time,
      });
    }
  }

  let bestValid: PaSweepEvent | null = null;
  let failedSweepReason = '';

  const scanBars = (tf: '15M' | '5M', bars: ReadonlyArray<PaCandle>, lookback: number) => {
    const startIdx = Math.max(4, bars.length - lookback);
    for (let i = bars.length - 1; i >= startIdx; i--) {
      const bar = bars[i];
      const nextBar = i + 1 < bars.length ? bars[i + 1] : null;
      const barsAgo = bars.length - 1 - i;
      const barRange = Math.max(bar.high - bar.low, 1e-9);

      // Check SSL sweep (Bullish sweep)
      for (const pool of sslCandidates) {
        if (pool.time >= bar.time) continue;
        if (bar.low < pool.price) {
          const reclaimedSameBar = bar.close > pool.price;
          const reclaimedNextBar = Boolean(nextBar && nextBar.close > pool.price);
          const lowerWick = Math.min(bar.open, bar.close) - bar.low;
          const wickRatio = lowerWick / barRange;
          if (reclaimedSameBar || reclaimedNextBar) {
            const candidate: PaSweepEvent = {
              detected: true,
              timeframe: tf,
              direction: 'BULLISH_SSL_SWEEP',
              poolType: pool.type,
              sweptLevel: pool.price,
              sweepExtreme: bar.low,
              reclaimClose: reclaimedSameBar ? bar.close : nextBar!.close,
              rejectedBackInside: true,
              wickRejectionRatio: Number(wickRatio.toFixed(2)),
              barsAgo,
              sweepTime: bar.time,
            };
            if (!bestValid || (pool.timeframe === '1H' && bestValid.timeframe !== '1H') || barsAgo < bestValid.barsAgo) {
              bestValid = candidate;
            }
          } else if (!failedSweepReason) {
            failedSweepReason = `SSL break at ${pool.price.toFixed(2)} closed outside without reclaiming inside`;
          }
        }
      }

      // Check BSL sweep (Bearish sweep)
      for (const pool of bslCandidates) {
        if (pool.time >= bar.time) continue;
        if (bar.high > pool.price) {
          const reclaimedSameBar = bar.close < pool.price;
          const reclaimedNextBar = Boolean(nextBar && nextBar.close < pool.price);
          const upperWick = bar.high - Math.max(bar.open, bar.close);
          const wickRatio = upperWick / barRange;
          if (reclaimedSameBar || reclaimedNextBar) {
            const candidate: PaSweepEvent = {
              detected: true,
              timeframe: tf,
              direction: 'BEARISH_BSL_SWEEP',
              poolType: pool.type,
              sweptLevel: pool.price,
              sweepExtreme: bar.high,
              reclaimClose: reclaimedSameBar ? bar.close : nextBar!.close,
              rejectedBackInside: true,
              wickRejectionRatio: Number(wickRatio.toFixed(2)),
              barsAgo,
              sweepTime: bar.time,
            };
            if (!bestValid || (pool.timeframe === '1H' && bestValid.timeframe !== '1H') || barsAgo < bestValid.barsAgo) {
              bestValid = candidate;
            }
          } else if (!failedSweepReason) {
            failedSweepReason = `BSL break at ${pool.price.toFixed(2)} closed outside without reclaiming inside`;
          }
        }
      }
    }
  };

  scanBars('15M', bars15m, 7);
  if (!bestValid) {
    scanBars('5M', bars5m, 10);
  }

  if (bestValid) return bestValid;
  if (failedSweepReason) {
    return { ...empty, failedReason: failedSweepReason };
  }
  return empty;
}

// ---------------------------------------------------------------------------
// Structural Regime Classifier (15M — Pure Price Action)
// ---------------------------------------------------------------------------

function classifyStructuralRegime(
  struct15m: PaTimeframeStructureSummary,
  bars15m: ReadonlyArray<PaCandle>,
  sweep: PaSweepEvent,
  struct4h: PaTimeframeStructureSummary
): { regime: PaStructuralRegime; reason: string } {
  if (bars15m.length < 12) {
    return { regime: 'UNCLEAR', reason: 'Insufficient closed 15M candles for structural regime' };
  }

  const recentBars = bars15m.slice(-20);
  const overallHigh = Math.max(...recentBars.map((b) => b.high));
  const overallLow = Math.min(...recentBars.map((b) => b.low));
  const span = Math.max(overallHigh - overallLow, 1e-9);

  // Measure containment vs directional progression
  const firstHalf = recentBars.slice(0, 10);
  const secondHalf = recentBars.slice(10);
  const firstMid = (Math.max(...firstHalf.map((b) => b.high)) + Math.min(...firstHalf.map((b) => b.low))) / 2;
  const secondMid = (Math.max(...secondHalf.map((b) => b.high)) + Math.min(...secondHalf.map((b) => b.low))) / 2;
  const netShiftRatio = (secondMid - firstMid) / span;

  const lastChoch = struct15m.lastChoch;
  const lastBos = struct15m.lastBos;
  const latestBarTime = bars15m[bars15m.length - 1].time;
  const recentChoch = Boolean(lastChoch && latestBarTime - lastChoch.time <= 6 * 900);
  const recentBos = Boolean(lastBos && latestBarTime - lastBos.time <= 6 * 900);

  // Check conflicting whipsaw (CHoCH bull and bear both very recently with no clean sweep)
  if (recentChoch && recentBos && lastChoch && lastBos && lastChoch.direction !== lastBos.direction && Math.abs(lastChoch.index - lastBos.index) <= 3 && !sweep.detected) {
    return {
      regime: 'TRANSITIONAL',
      reason: 'Conflicting back-to-back 15M CHoCH/BOS flips without clean sweep rejection',
    };
  }

  // Range behavior: low net directional drift & clear containment between highs and lows
  const shPrices = struct15m.swingHighs.slice(-3).map((s) => s.price);
  const slPrices = struct15m.swingLows.slice(-3).map((s) => s.price);
  const isBounded = Math.abs(netShiftRatio) < 0.22;
  if (
    isBounded &&
    (shPrices.length >= 2 || slPrices.length >= 2 || sweep.detected)
  ) {
    return {
      regime: 'RANGING',
      reason: 'Contained 15M dealing range with bounded swings and liquidity boundaries',
    };
  }

  // Exhaustion possible: directional push into HTF extreme + sweep + opposing CHoCH
  if (
    sweep.detected &&
    ((sweep.direction === 'BEARISH_BSL_SWEEP' && netShiftRatio > 0.18) ||
      (sweep.direction === 'BULLISH_SSL_SWEEP' && netShiftRatio < -0.18))
  ) {
    return {
      regime: 'EXHAUSTION_POSSIBLE',
      reason: `Extended ${netShiftRatio > 0 ? 'bullish' : 'bearish'} leg swept ${sweep.poolType} (${sweep.sweptLevel.toFixed(2)}) with rejection back inside`,
    };
  }

  if (struct15m.bias === 'BULLISH' && netShiftRatio >= 0.22) {
    return {
      regime: 'TRENDING_BULLISH',
      reason: `15M bullish HH/HL structure (${struct15m.lastSequenceLabel}) aligned with 4H=${struct4h.bias}`,
    };
  }

  if (struct15m.bias === 'BEARISH' && netShiftRatio <= -0.22) {
    return {
      regime: 'TRENDING_BEARISH',
      reason: `15M bearish LH/LL structure (${struct15m.lastSequenceLabel}) aligned with 4H=${struct4h.bias}`,
    };
  }

  return {
    regime: sweep.detected ? 'EXHAUSTION_POSSIBLE' : 'RANGING',
    reason: sweep.detected
      ? `Liquidity sweep detected at ${sweep.sweptLevel.toFixed(2)} inside mixed structure`
      : '15M balanced swing structure inside dealing range',
  };
}

// ---------------------------------------------------------------------------
// Displacement Analyzer (Pure Candle Body/Range vs Median Range — Zero ATR)
// ---------------------------------------------------------------------------

function detectDisplacement(
  bars15m: ReadonlyArray<PaCandle>,
  bars5m: ReadonlyArray<PaCandle>,
  targetDir: 'LONG' | 'SHORT',
  struct15m: PaTimeframeStructureSummary,
  struct5m: PaTimeframeStructureSummary,
  cfg: PaSniperConfig
): PaDisplacementResult {
  const isBull = targetDir === 'LONG';
  const evalTf = (bars: ReadonlyArray<PaCandle>, struct: PaTimeframeStructureSummary, lookback: number) => {
    const med = computeMedianBarRange(bars, 20);
    const start = Math.max(1, bars.length - lookback);
    let best: PaDisplacementResult | null = null;
    for (let i = bars.length - 1; i >= start; i--) {
      const c = bars[i];
      const range = Math.max(c.high - c.low, 1e-9);
      const body = Math.abs(c.close - c.open);
      const bodyRatio = body / range;
      const mult = range / med;
      const dirOk = isBull ? c.close > c.open : c.close < c.open;
      if (!dirOk) continue;

      const brokeStructure = Boolean(
        (struct.lastChoch && struct.lastChoch.direction === (isBull ? 'BULL' : 'BEAR') && Math.abs(struct.lastChoch.index - i) <= 2) ||
        (struct.lastBos && struct.lastBos.direction === (isBull ? 'BULL' : 'BEAR') && Math.abs(struct.lastBos.index - i) <= 2)
      );

      if (bodyRatio >= cfg.displacementBodyRatioMin && mult >= cfg.displacementRangeMedianMultiple) {
        const rawScore = Math.min(
          15,
          Math.round(7 + (bodyRatio - 0.5) * 12 + Math.min(4, (mult - 1.1) * 3) + (brokeStructure ? 3 : 0))
        );
        const res: PaDisplacementResult = {
          detected: true,
          direction: isBull ? 'BULLISH' : 'BEARISH',
          bodyRatio: Number(bodyRatio.toFixed(2)),
          rangeMultipleVsMedian: Number(mult.toFixed(2)),
          brokeOpposingStructure: brokeStructure,
          candleTime: c.time,
          score: rawScore,
          reason: `Displacement close (${Math.round(bodyRatio * 100)}% body, ${mult.toFixed(2)}x median bar${brokeStructure ? ', broke structure' : ''})`,
        };
        if (!best || res.score > best.score) best = res;
      }
    }
    return best;
  };

  const d15 = evalTf(bars15m, struct15m, 6);
  const d5 = evalTf(bars5m, struct5m, 8);
  if (d15 && (!d5 || d15.score >= d5.score)) return d15;
  if (d5) return d5;

  return {
    detected: false,
    direction: 'NONE',
    bodyRatio: 0,
    rangeMultipleVsMedian: 0,
    brokeOpposingStructure: false,
    candleTime: 0,
    score: 0,
    reason: 'No clean displacement impulse candle with strong body ratio',
  };
}

// ---------------------------------------------------------------------------
// Strictly Closed 5M Entry Confirmation Analyzer
// ---------------------------------------------------------------------------

function evaluate5mEntryConfirmation(
  bars5m: ReadonlyArray<PaCandle>,
  targetDir: 'LONG' | 'SHORT',
  struct5m: PaTimeframeStructureSummary,
  struct15m: PaTimeframeStructureSummary,
  sweep: PaSweepEvent,
  activeFvg: PaFvgZone | null,
  cfg: PaSniperConfig
): Pa5mConfirmationResult {
  const empty: Pa5mConfirmationResult = {
    confirmed: false,
    direction: targetDir,
    pattern: 'NONE',
    lastClosedTime: bars5m.length > 0 ? bars5m[bars5m.length - 1].time : 0,
    entryPrice: bars5m.length > 0 ? bars5m[bars5m.length - 1].close : 0,
    invalidationPrice: 0,
    stopDistancePct: 0,
    projectedTargetPrice: 0,
    riskRewardRatio: 0,
    overExtended: false,
    extensionMultiple: 0,
    reason: 'No confirmed 5M closed candlestick trigger',
  };
  if (bars5m.length < 4) return empty;

  const isBull = targetDir === 'LONG';
  const last = bars5m[bars5m.length - 1];
  const prev = bars5m[bars5m.length - 2];
  const med5m = computeMedianBarRange(bars5m, 20);
  const lastRange = Math.max(last.high - last.low, 1e-9);
  const lastBody = Math.abs(last.close - last.open);
  const prevBody = Math.abs(prev.close - prev.open);

  let pattern: Pa5mConfirmationResult['pattern'] = 'NONE';
  let triggerReason = '';

  // 1. Engulfing
  if (
    isBull &&
    last.close > last.open &&
    prev.close < prev.open &&
    last.close >= prev.open &&
    last.open <= prev.close &&
    lastBody >= prevBody * 0.9
  ) {
    pattern = 'BULL_ENGULFING';
    triggerReason = 'Closed 5M Bullish Engulfing confirmation';
  } else if (
    !isBull &&
    last.close < last.open &&
    prev.close > prev.open &&
    last.close <= prev.open &&
    last.open >= prev.close &&
    lastBody >= prevBody * 0.9
  ) {
    pattern = 'BEAR_ENGULFING';
    triggerReason = 'Closed 5M Bearish Engulfing confirmation';
  }

  // 2. Pin-bar rejection
  if (pattern === 'NONE') {
    const lowerWick = Math.min(last.open, last.close) - last.low;
    const upperWick = last.high - Math.max(last.open, last.close);
    if (isBull && lowerWick >= lastRange * 0.48 && lowerWick >= lastBody * 1.5 && last.close >= last.low + lastRange * 0.55) {
      pattern = 'PIN_BAR_BULL';
      triggerReason = 'Closed 5M Bullish Pin-Bar wick rejection';
    } else if (!isBull && upperWick >= lastRange * 0.48 && upperWick >= lastBody * 1.5 && last.close <= last.high - lastRange * 0.55) {
      pattern = 'PIN_BAR_BEAR';
      triggerReason = 'Closed 5M Bearish Pin-Bar wick rejection';
    }
  }

  // 3. 5M FVG Retest & Hold
  if (pattern === 'NONE' && activeFvg && activeFvg.retestHeld) {
    if (isBull && last.close > last.open && last.low <= activeFvg.upper * 1.001) {
      pattern = 'FVG_RETEST_HOLD';
      triggerReason = 'Closed 5M candle respected bullish FVG retest zone';
    } else if (!isBull && last.close < last.open && last.high >= activeFvg.lower * 0.999) {
      pattern = 'FVG_RETEST_HOLD';
      triggerReason = 'Closed 5M candle respected bearish FVG retest zone';
    }
  }

  // 4. 5M BOS / CHoCH break on recent bar
  if (pattern === 'NONE') {
    const bosMatch =
      (struct5m.lastChoch &&
        struct5m.lastChoch.direction === (isBull ? 'BULL' : 'BEAR') &&
        struct5m.lastChoch.index >= bars5m.length - 2) ||
      (struct5m.lastBos &&
        struct5m.lastBos.direction === (isBull ? 'BULL' : 'BEAR') &&
        struct5m.lastBos.index >= bars5m.length - 2);
    if (bosMatch && (isBull ? last.close > last.open : last.close < last.open)) {
      pattern = 'BOS_CHOCH_CONFIRM';
      triggerReason = `Closed 5M ${isBull ? 'bullish' : 'bearish'} BOS/CHoCH structural confirmation`;
    }
  }

  // 5. 5M Displacement bar in direction
  if (pattern === 'NONE') {
    const bodyRatio = lastBody / lastRange;
    const mult = lastRange / med5m;
    if (
      (isBull ? last.close > last.open : last.close < last.open) &&
      bodyRatio >= cfg.displacementBodyRatioMin &&
      mult >= cfg.displacementRangeMedianMultiple
    ) {
      pattern = isBull ? 'DISPLACEMENT_BULL' : 'DISPLACEMENT_BEAR';
      triggerReason = `Closed 5M displacement candle (${Math.round(bodyRatio * 100)}% body)`;
    }
  }

  const entryPrice = last.close;

  // Structural invalidation: swept extreme or local opposing 5M swing with tiny buffer
  const recentLows = bars5m.slice(-6).map((b) => b.low);
  const recentHighs = bars5m.slice(-6).map((b) => b.high);
  const buffer = med5m * 0.15;
  const rawInvLow = sweep.sweepExtreme > 0 && isBull ? Math.min(sweep.sweepExtreme, Math.min(...recentLows)) : Math.min(...recentLows);
  const rawInvHigh = sweep.sweepExtreme > 0 && !isBull ? Math.max(sweep.sweepExtreme, Math.max(...recentHighs)) : Math.max(...recentHighs);
  const invalidationPrice = isBull ? rawInvLow - buffer : rawInvHigh + buffer;

  const riskDist = isBull ? entryPrice - invalidationPrice : invalidationPrice - entryPrice;
  const stopDistancePct = entryPrice > 0 ? (Math.max(0, riskDist) / entryPrice) * 100 : 0;

  // Check over-extension away from sweep/FVG anchor
  const anchor = activeFvg ? activeFvg.midpoint : sweep.sweptLevel > 0 ? sweep.sweptLevel : entryPrice;
  const distFromAnchor = Math.abs(entryPrice - anchor);
  const med15Anchor = Math.max(med5m * 1.8, 1e-9);
  const extensionMultiple = Number((distFromAnchor / med15Anchor).toFixed(2));
  const overExtended = extensionMultiple > cfg.maxExtensionMedianMultiple;

  // Opposing structural liquidity / equilibrium target projection
  const opposingPool = isBull
    ? struct15m.swingHighs.filter((s) => s.price > entryPrice).sort((a, b) => a.price - b.price)[0]?.price ??
      struct15m.dealingRange.rangeHigh
    : struct15m.swingLows.filter((s) => s.price < entryPrice).sort((a, b) => b.price - a.price)[0]?.price ??
      struct15m.dealingRange.rangeLow;

  const projectedTargetPrice = isBull
    ? Math.max(opposingPool, entryPrice + riskDist * 1.4)
    : Math.min(opposingPool, entryPrice - riskDist * 1.4);
  const rewardDist = isBull ? projectedTargetPrice - entryPrice : entryPrice - projectedTargetPrice;
  const riskRewardRatio = riskDist > 0 ? Number((rewardDist / riskDist).toFixed(2)) : 0;

  const confirmed = pattern !== 'NONE';
  return {
    confirmed,
    direction: targetDir,
    pattern,
    lastClosedTime: last.time,
    entryPrice,
    invalidationPrice,
    stopDistancePct: Number(stopDistancePct.toFixed(3)),
    projectedTargetPrice,
    riskRewardRatio,
    overExtended,
    extensionMultiple,
    reason: confirmed ? triggerReason : 'Awaiting valid closed 5M candlestick confirmation',
  };
}

// ---------------------------------------------------------------------------
// Main Engine Evaluator
// ---------------------------------------------------------------------------

export function evaluatePaSniper25(input: PaSniperInput): PaSniperEvaluation {
  const cfg = mergeConfig(input.config);
  const nowMs = Number.isFinite(input.nowMs) ? Number(input.nowMs) : Date.now();
  const excludeFormingBar = input.excludeFormingBar !== false;

  const bars4h = extractClosedPaBars(input.candles4h, 14400, { excludeFormingBar, nowMs });
  const bars1h = extractClosedPaBars(input.candles1h, 3600, { excludeFormingBar, nowMs });
  const bars15m = extractClosedPaBars(input.candles15m, 900, { excludeFormingBar, nowMs });
  const bars5m = extractClosedPaBars(input.candles5m, 300, { excludeFormingBar, nowMs });

  const dataIssues: string[] = [];
  if (bars4h.length < cfg.minClosedBars.h4) {
    dataIssues.push(`4H closed candles ${bars4h.length} < required ${cfg.minClosedBars.h4}`);
  }
  if (bars1h.length < cfg.minClosedBars.h1) {
    dataIssues.push(`1H closed candles ${bars1h.length} < required ${cfg.minClosedBars.h1}`);
  }
  if (bars15m.length < cfg.minClosedBars.m15) {
    dataIssues.push(`15M closed candles ${bars15m.length} < required ${cfg.minClosedBars.m15}`);
  }
  if (bars5m.length < cfg.minClosedBars.m5) {
    dataIssues.push(`5M closed candles ${bars5m.length} < required ${cfg.minClosedBars.m5}`);
  }

  const last5mMs = bars5m.length > 0 ? toEpochMs(bars5m[bars5m.length - 1].time) : 0;
  const last15mMs = bars15m.length > 0 ? toEpochMs(bars15m[bars15m.length - 1].time) : 0;
  const last1hMs = bars1h.length > 0 ? toEpochMs(bars1h[bars1h.length - 1].time) : 0;
  const last4hMs = bars4h.length > 0 ? toEpochMs(bars4h[bars4h.length - 1].time) : 0;

  if (!input.skipStalenessCheck) {
    if (last5mMs > 0 && nowMs - last5mMs > cfg.maxStaleMs.m5) dataIssues.push('5M candle feed is stale');
    if (last15mMs > 0 && nowMs - last15mMs > cfg.maxStaleMs.m15) dataIssues.push('15M candle feed is stale');
    if (last1hMs > 0 && nowMs - last1hMs > cfg.maxStaleMs.h1) dataIssues.push('1H candle feed is stale');
    if (last4hMs > 0 && nowMs - last4hMs > cfg.maxStaleMs.h4) dataIssues.push('4H candle feed is stale');
  }

  const dataValid = dataIssues.length === 0;
  const structure4h = bars4h.length >= 6 ? analyzeTimeframePriceAction('4H', bars4h, cfg) : null;
  const structure1h = bars1h.length >= 6 ? analyzeTimeframePriceAction('1H', bars1h, cfg) : null;
  const structure15m = bars15m.length >= 6 ? analyzeTimeframePriceAction('15M', bars15m, cfg) : null;
  const structure5m = bars5m.length >= 6 ? analyzeTimeframePriceAction('5M', bars5m, cfg) : null;

  const emptySweep: PaSweepEvent = {
    detected: false,
    timeframe: 'NONE',
    direction: 'NONE',
    poolType: 'NONE',
    sweptLevel: 0,
    sweepExtreme: 0,
    reclaimClose: 0,
    rejectedBackInside: false,
    wickRejectionRatio: 0,
    barsAgo: 99,
    sweepTime: 0,
  };
  const emptyDisp: PaDisplacementResult = {
    detected: false,
    direction: 'NONE',
    bodyRatio: 0,
    rangeMultipleVsMedian: 0,
    brokeOpposingStructure: false,
    candleTime: 0,
    score: 0,
    reason: 'Insufficient market data',
  };
  const emptyEntry: Pa5mConfirmationResult = {
    confirmed: false,
    direction: 'NEUTRAL',
    pattern: 'NONE',
    lastClosedTime: bars5m.length > 0 ? bars5m[bars5m.length - 1].time : 0,
    entryPrice: bars5m.length > 0 ? bars5m[bars5m.length - 1].close : 0,
    invalidationPrice: 0,
    stopDistancePct: 0,
    projectedTargetPrice: 0,
    riskRewardRatio: 0,
    overExtended: false,
    extensionMultiple: 0,
    reason: 'Insufficient data for 5M evaluation',
  };

  if (!dataValid || !structure4h || !structure1h || !structure15m || !structure5m) {
    return {
      strategyId: PA_SNIPER_STRATEGY_ID,
      strategyName: PA_SNIPER_DISPLAY_NAME,
      strategyBadge: PA_SNIPER_BADGE,
      symbol: input.symbol,
      signalId: `pasniper-${input.symbol}-nodata-${last5mMs || nowMs}`,
      evaluatedAtMs: nowMs,
      lastClosed5mTimeMs: last5mMs,
      expiresAtMs: nowMs + cfg.signalTtlMs,
      isExpired: false,
      verdict: 'NO_TRADE',
      direction: 'NEUTRAL',
      pathway: 'NONE',
      regime: 'UNCLEAR',
      regimeReason: dataIssues.join(' | ') || 'Incomplete multi-timeframe candle history',
      dataValid: false,
      dataIssues,
      htf4hValid: false,
      htf1hValid: false,
      sweepValid: false,
      setup15mValid: false,
      bosChochValid: false,
      displacementValid: false,
      fvgRetestValid: false,
      entry5mValid: false,
      executionQualityValid: false,
      structure4h,
      structure1h,
      structure15m,
      structure5m,
      sweep: emptySweep,
      displacement: emptyDisp,
      fvgs: [],
      activeFvg: null,
      entry5m: emptyEntry,
      score: {
        htfContext: 0,
        liquiditySweep: 0,
        bosChoch: 0,
        displacement: 0,
        fvgRetest: 0,
        setup15m: 0,
        entry5m: 0,
        total: 0,
        tier: 'REJECT',
      },
      entryPrice: 0,
      invalidationPrice: 0,
      projectedTargetPrice: 0,
      riskRewardRatio: 0,
      hardNoTradeReasons: dataIssues.length > 0 ? dataIssues : ['Incomplete market structure data'],
      waitReasons: [],
      noTradeReason: dataIssues.join(' | ') || 'Incomplete market structure data',
      summaryText: `${PA_SNIPER_BADGE} NO TRADE — ${dataIssues.join('; ') || 'Incomplete data'}`,
    };
  }

  // 1. Liquidity sweep across 15M/5M against 1H/15M pools
  const sweep = detectBestSweep(bars15m, bars5m, structure1h, structure15m);

  // 2. Structural Market Regime (15M)
  const { regime, reason: regimeReason } = classifyStructuralRegime(
    structure15m,
    bars15m,
    sweep,
    structure4h
  );

  // 3. Determine candidate direction from sweep first, else 15M CHoCH/BOS
  let direction: PaDirection = 'NEUTRAL';
  if (sweep.detected && sweep.rejectedBackInside) {
    direction = sweep.direction === 'BULLISH_SSL_SWEEP' ? 'LONG' : 'SHORT';
  } else if (structure15m.lastChoch) {
    direction = structure15m.lastChoch.direction === 'BULL' ? 'LONG' : 'SHORT';
  } else if (structure15m.lastBos) {
    direction = structure15m.lastBos.direction === 'BULL' ? 'LONG' : 'SHORT';
  } else if (structure4h.bias !== 'NEUTRAL') {
    direction = structure4h.bias === 'BULLISH' ? 'LONG' : 'SHORT';
  }

  // 4. Determine setup pathway (RANGE_REVERSAL vs TREND_EXHAUSTION)
  let pathway: PaSetupPathway = 'NONE';
  if (direction !== 'NEUTRAL') {
    if (regime === 'RANGING') {
      pathway = 'RANGE_REVERSAL';
    } else if (regime === 'EXHAUSTION_POSSIBLE' || sweep.detected) {
      pathway = 'TREND_EXHAUSTION';
    }
  }

  const targetDir: 'LONG' | 'SHORT' = direction === 'SHORT' ? 'SHORT' : 'LONG';
  const isBull = targetDir === 'LONG';

  // 5. BOS / CHoCH check aligned with target direction (on 15M or 5M after sweep)
  const minSweepTime = sweep.detected ? sweep.sweepTime : 0;
  const bos15Aligned = Boolean(
    structure15m.lastBos &&
      structure15m.lastBos.direction === (isBull ? 'BULL' : 'BEAR') &&
      (!sweep.detected || structure15m.lastBos.time >= minSweepTime)
  );
  const choch15Aligned = Boolean(
    structure15m.lastChoch &&
      structure15m.lastChoch.direction === (isBull ? 'BULL' : 'BEAR') &&
      (!sweep.detected || structure15m.lastChoch.time >= minSweepTime)
  );
  const bos5Aligned = Boolean(
    structure5m.lastBos &&
      structure5m.lastBos.direction === (isBull ? 'BULL' : 'BEAR') &&
      (!sweep.detected || structure5m.lastBos.time >= minSweepTime)
  );
  const choch5Aligned = Boolean(
    structure5m.lastChoch &&
      structure5m.lastChoch.direction === (isBull ? 'BULL' : 'BEAR') &&
      (!sweep.detected || structure5m.lastChoch.time >= minSweepTime)
  );
  const bosChochValid =
    direction !== 'NEUTRAL' && (choch15Aligned || bos15Aligned || choch5Aligned || bos5Aligned);

  // 6. Displacement
  const displacement =
    direction === 'NEUTRAL'
      ? emptyDisp
      : detectDisplacement(bars15m, bars5m, targetDir, structure15m, structure5m, cfg);
  const displacementValid = displacement.detected;

  // 7. FVG Lifecycle & Retest Tracker (15M + 5M)
  const fvgs15 = detectPurePaFvgs('15M', bars15m, cfg);
  const fvgs5 = detectPurePaFvgs('5M', bars5m, cfg);
  const allFvgs = [...fvgs15, ...fvgs5].sort((a, b) => b.createdAt - a.createdAt);
  const alignedFvgs = allFvgs.filter((f) => f.direction === (isBull ? 'BULLISH' : 'BEARISH'));

  // Most recent aligned FVG created near/after sweep
  const activeFvg =
    alignedFvgs.find((f) => !f.invalidated && f.status !== 'FULLY_MITIGATED') ||
    alignedFvgs[0] ||
    null;

  // FVG validity rules:
  // - Never triggers entry alone.
  // - If all aligned recent FVGs were invalidated (closed through), or the active FVG is invalidated/100% dead, fail FVG check!
  const recentInvalidatedAligned = alignedFvgs.some(
    (f) => f.invalidated && (!sweep.detected || f.createdAt >= sweep.sweepTime - 3600)
  );
  const hasValidFvg = Boolean(
    activeFvg &&
      !activeFvg.invalidated &&
      activeFvg.status !== 'FULLY_MITIGATED'
  );
  const fvgRetestValid = hasValidFvg && (!recentInvalidatedAligned || Boolean(activeFvg?.retestHeld));

  // 8. Strictly Closed 5M Entry Confirmation
  const entry5m =
    direction === 'NEUTRAL'
      ? emptyEntry
      : evaluate5mEntryConfirmation(bars5m, targetDir, structure5m, structure15m, sweep, activeFvg, cfg);

  // 9. Hard Structural & Trend Continuation Guards
  const hardNoTradeReasons: string[] = [];
  const waitReasons: string[] = [];

  if (regime === 'TRANSITIONAL' || regime === 'UNCLEAR') {
    hardNoTradeReasons.push(`Regime is ${regime}: ${regimeReason}`);
  }

  // Prevent fading clean trend continuation without exhaustion sweep + opposing CHoCH + displacement
  if (
    (regime === 'TRENDING_BULLISH' && targetDir === 'SHORT') ||
    (regime === 'TRENDING_BEARISH' && targetDir === 'LONG')
  ) {
    if (!(sweep.detected && bosChochValid && displacementValid)) {
      hardNoTradeReasons.push(
        `Trend continuation fade veto: 15M ${regime} without sweep + opposing CHoCH + displacement`
      );
    }
  }

  // Also prevent taking opposite counter-trend without valid 4H context (HTF hard conflict guard)
  const htf4hOpposes =
    (isBull && structure4h.bias === 'BEARISH' && structure4h.dealingRange.zone === 'PREMIUM') ||
    (!isBull && structure4h.bias === 'BULLISH' && structure4h.dealingRange.zone === 'DISCOUNT');
  if (htf4hOpposes && !(sweep.detected && (choch15Aligned || choch5Aligned))) {
    hardNoTradeReasons.push(
      `HTF 4H structural conflict: 4H=${structure4h.bias} in ${structure4h.dealingRange.zone} opposes ${targetDir} without sweep+CHoCH`
    );
  }

  if (direction === 'NEUTRAL') {
    hardNoTradeReasons.push('No directional liquidity sweep or structural CHoCH/BOS bias detected');
  }

  if (!sweep.detected || !sweep.rejectedBackInside) {
    hardNoTradeReasons.push(sweep.failedReason || 'No valid BSL/SSL liquidity sweep with rejection back inside');
  }

  if (pathway === 'NONE') {
    hardNoTradeReasons.push(`No valid PA setup pathway (regime=${regime})`);
  }

  if (!bosChochValid) {
    hardNoTradeReasons.push('Missing confirmed BOS/CHoCH structure shift after sweep');
  }

  if (!displacementValid) {
    hardNoTradeReasons.push('Missing strong displacement candle breaking structure');
  }

  if (!fvgRetestValid) {
    if (activeFvg?.invalidated || recentInvalidatedAligned) {
      hardNoTradeReasons.push('Aligned FVG invalidated by opposing candle close through zone');
    } else if (activeFvg?.status === 'FULLY_MITIGATED') {
      hardNoTradeReasons.push('Aligned FVG already 100% mitigated');
    } else {
      waitReasons.push('Awaiting valid unmitigated FVG / retest zone');
    }
  }

  if (!entry5m.confirmed) {
    waitReasons.push('Awaiting valid closed 5M candlestick entry confirmation');
  }

  if (entry5m.overExtended) {
    hardNoTradeReasons.push(
      `Entry over-extended (${entry5m.extensionMultiple}x > max ${cfg.maxExtensionMedianMultiple}x away from anchor)`
    );
  }

  if (entry5m.stopDistancePct > cfg.maxStopDistancePct || entry5m.stopDistancePct < cfg.minStopDistancePct) {
    hardNoTradeReasons.push(
      `Invalid structural stop distance (${entry5m.stopDistancePct}% outside [${cfg.minStopDistancePct}%, ${cfg.maxStopDistancePct}%])`
    );
  }

  if (entry5m.confirmed && entry5m.riskRewardRatio < cfg.minRiskRewardRatio) {
    hardNoTradeReasons.push(
      `Poor entry-to-invalidation R:R (${entry5m.riskRewardRatio} < min ${cfg.minRiskRewardRatio})`
    );
  }

  // Spread & Execution Quality checks
  const spreadPct = Number(input.spreadPct ?? 0);
  const liquidityOk = input.liquidityOk !== false;
  let executionQualityValid = true;
  if (Number.isFinite(spreadPct) && spreadPct > cfg.maxSpreadPct) {
    executionQualityValid = false;
    hardNoTradeReasons.push(`Spread ${spreadPct.toFixed(3)}% exceeds max ${cfg.maxSpreadPct}%`);
  }
  if (!liquidityOk) {
    executionQualityValid = false;
    hardNoTradeReasons.push('Orderbook liquidity check failed');
  }

  // Previous signal expiry / invalidation tracking
  const prevSignal = input.previousSignal;
  let isExpired = false;
  if (prevSignal && prevSignal.expiresAtMs > 0 && nowMs > prevSignal.expiresAtMs) {
    isExpired = true;
  }

  // 10. Compute 100-pt PA Quality Score
  const w = cfg.weights;

  // HTF Context (15): 4H alignment or PD zone + 1H liquidity/zone clarity
  let htfScore = 0;
  if ((isBull && structure4h.bias !== 'BEARISH') || (!isBull && structure4h.bias !== 'BULLISH')) {
    htfScore += 6;
  } else if (sweep.detected) {
    htfScore += 3;
  }
  if ((isBull && structure4h.dealingRange.zone === 'DISCOUNT') || (!isBull && structure4h.dealingRange.zone === 'PREMIUM')) {
    htfScore += 5;
  } else if (structure4h.dealingRange.zone === 'EQUILIBRIUM') {
    htfScore += 2;
  }
  if (structure1h.liquidityPools.length > 0 && !htf4hOpposes) {
    htfScore += 4;
  }
  htfScore = Math.min(w.htfContext, htfScore);

  // Liquidity Sweep (20)
  let sweepScore = 0;
  if (sweep.detected && sweep.rejectedBackInside) {
    sweepScore += 14;
    if (sweep.wickRejectionRatio >= 0.35) sweepScore += 3;
    if (sweep.poolType === 'EQH' || sweep.poolType === 'EQL' || sweep.barsAgo <= 3) sweepScore += 3;
  }
  sweepScore = Math.min(w.liquiditySweep, sweepScore);

  // BOS / CHoCH (20)
  let bosScore = 0;
  if (bosChochValid) {
    bosScore += choch15Aligned ? 16 : bos15Aligned ? 14 : 12;
    if ((choch15Aligned || bos15Aligned) && (choch5Aligned || bos5Aligned)) bosScore += 4;
    else if (sweep.detected) bosScore += 2;
  }
  bosScore = Math.min(w.bosChoch, bosScore);

  // Displacement (15)
  const dispScore = displacementValid ? Math.min(w.displacement, displacement.score) : 0;

  // FVG & Retest (10)
  let fvgScore = 0;
  if (fvgRetestValid && activeFvg) {
    fvgScore += activeFvg.retestHeld ? 10 : activeFvg.retested ? 8 : 7;
  }
  fvgScore = Math.min(w.fvgRetest, fvgScore);

  // 15M Setup (10)
  let setupScore = 0;
  if (pathway !== 'NONE' && regime !== 'TRANSITIONAL' && regime !== 'UNCLEAR') {
    setupScore += 7;
    if (entry5m.riskRewardRatio >= 1.8) setupScore += 3;
    else if (entry5m.riskRewardRatio >= 1.4) setupScore += 2;
  }
  setupScore = Math.min(w.setup15m, setupScore);

  // 5M Entry (10)
  let entryScore = 0;
  if (entry5m.confirmed && !entry5m.overExtended) {
    entryScore +=
      entry5m.pattern === 'BULL_ENGULFING' || entry5m.pattern === 'BEAR_ENGULFING' || entry5m.pattern === 'PIN_BAR_BULL' || entry5m.pattern === 'PIN_BAR_BEAR'
        ? 10
        : 8;
  }
  entryScore = Math.min(w.entry5m, entryScore);

  const totalScore = htfScore + sweepScore + bosScore + dispScore + fvgScore + setupScore + entryScore;

  let tier: PaQualityTier = 'REJECT';
  if (totalScore >= cfg.thresholds.highQualityMin) tier = 'HIGH_QUALITY';
  else if (totalScore >= cfg.thresholds.qualifiedMin) tier = 'QUALIFIED';
  else if (totalScore >= cfg.thresholds.waitMin) tier = 'WAIT';
  else tier = 'REJECT';

  // Hard failures always override score!
  const htf4hValid = !htf4hOpposes;
  const htf1hValid = structure1h.liquidityPools.length > 0 || structure1h.lastBos !== null || structure1h.lastChoch !== null;
  const sweepValid = sweep.detected && sweep.rejectedBackInside;
  const setup15mValid =
    pathway !== 'NONE' &&
    regime !== 'TRANSITIONAL' &&
    regime !== 'UNCLEAR' &&
    !hardNoTradeReasons.some((r) => r.includes('Trend continuation'));
  const entry5mValid =
    entry5m.confirmed &&
    !entry5m.overExtended &&
    entry5m.stopDistancePct >= cfg.minStopDistancePct &&
    entry5m.stopDistancePct <= cfg.maxStopDistancePct &&
    entry5m.riskRewardRatio >= cfg.minRiskRewardRatio;

  let verdict: PaDecisionVerdict = 'NO_TRADE';
  if (hardNoTradeReasons.length > 0) {
    verdict = 'NO_TRADE';
  } else if (waitReasons.length > 0 || tier === 'WAIT') {
    verdict = 'WAIT';
    if (tier === 'WAIT' && waitReasons.length === 0) {
      waitReasons.push(`PA Quality Score ${totalScore}/100 in WAIT band (${cfg.thresholds.waitMin}–${cfg.thresholds.qualifiedMin - 1})`);
    }
  } else if (totalScore >= cfg.thresholds.qualifiedMin) {
    verdict = 'QUALIFIED';
  } else {
    verdict = 'NO_TRADE';
    hardNoTradeReasons.push(`PA Quality Score ${totalScore}/100 below WAIT minimum ${cfg.thresholds.waitMin}`);
  }

  const noTradeReason =
    verdict === 'QUALIFIED'
      ? ''
      : verdict === 'WAIT'
      ? waitReasons.join(' | ')
      : hardNoTradeReasons[0] || `PA Quality Score ${totalScore}/100 insufficient`;

  const expiresAtMs = (last5mMs || nowMs) + cfg.signalTtlMs;
  const signalId = `pasniper-${input.symbol}-${targetDir}-${pathway}-${last5mMs || nowMs}`;

  const summaryText =
    verdict === 'QUALIFIED'
      ? `${PA_SNIPER_BADGE} ${targetDir} (${pathway}) · Score ${totalScore}/100 [${tier}] · ${entry5m.pattern}`
      : verdict === 'WAIT'
      ? `${PA_SNIPER_BADGE} WAIT (${totalScore}/100) — ${noTradeReason}`
      : `${PA_SNIPER_BADGE} NO TRADE (${totalScore}/100) — ${noTradeReason}`;

  return {
    strategyId: PA_SNIPER_STRATEGY_ID,
    strategyName: PA_SNIPER_DISPLAY_NAME,
    strategyBadge: PA_SNIPER_BADGE,
    symbol: input.symbol,
    signalId,
    evaluatedAtMs: nowMs,
    lastClosed5mTimeMs: last5mMs,
    expiresAtMs,
    isExpired,
    verdict,
    direction: direction === 'NEUTRAL' ? 'NEUTRAL' : targetDir,
    pathway,
    regime,
    regimeReason,
    dataValid,
    dataIssues,
    htf4hValid,
    htf1hValid,
    sweepValid,
    setup15mValid,
    bosChochValid,
    displacementValid,
    fvgRetestValid,
    entry5mValid,
    executionQualityValid,
    structure4h,
    structure1h,
    structure15m,
    structure5m,
    sweep,
    displacement,
    fvgs: allFvgs,
    activeFvg,
    entry5m,
    score: {
      htfContext: htfScore,
      liquiditySweep: sweepScore,
      bosChoch: bosScore,
      displacement: dispScore,
      fvgRetest: fvgScore,
      setup15m: setupScore,
      entry5m: entryScore,
      total: totalScore,
      tier,
    },
    entryPrice: entry5m.entryPrice,
    invalidationPrice: entry5m.invalidationPrice,
    projectedTargetPrice: entry5m.projectedTargetPrice,
    riskRewardRatio: entry5m.riskRewardRatio,
    hardNoTradeReasons,
    waitReasons,
    noTradeReason,
    summaryText,
  };
}

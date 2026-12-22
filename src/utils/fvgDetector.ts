import { computeFvgIntelligence, type FvgIntelligenceScore } from './fvgIntelligence';

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export type FvgType = 'BULLISH' | 'BEARISH';
export type FvgStatus = 'ACTIVE' | 'PARTIALLY_MITIGATED' | 'FULLY_MITIGATED';

export interface FairValueGap {
  id: string;
  type: FvgType;
  status: FvgStatus;
  c1Index: number;
  c1Time: number;
  c3Index: number;
  c3Time: number;
  bottom: number;
  top: number;
  ceMidpoint: number; // 50% Consequent Encroachment midpoint
  gapHeight: number;
  gapAtrRatio: number;
  mitigationPct: number; // 0 = untouched ACTIVE, 1..99 = PARTIALLY_MITIGATED depth %, 100 = FULLY_MITIGATED
  ceTouched: boolean; // True if subsequent wicks reached the 50% CE midpoint
  unmitigatedBottom: number; // Remaining unfilled lower bound
  unmitigatedTop: number; // Remaining unfilled upper bound
  firstTouchIndex?: number;
  firstTouchTime?: number;
  mitigationIndex?: number; // Set ONLY when FULLY_MITIGATED (where zone stops extending forward)
  mitigationTime?: number;
  intelligence?: FvgIntelligenceScore;
}

export function detectFairValueGaps(candles: Candle[]): FairValueGap[] {
  if (!Array.isArray(candles) || candles.length < 14) return [];

  // Compute ATR(14) series (Wilder smoothing)
  const atrValues: number[] = new Array(candles.length).fill(0);
  let trSum = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = i > 0 ? candles[i - 1].close : c.open;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
    if (i < 14) {
      trSum += tr;
      atrValues[i] = trSum / (i + 1);
    } else {
      atrValues[i] = (atrValues[i - 1] * 13 + tr) / 14;
    }
  }

  const fvgs: FairValueGap[] = [];

  // Scan closed 3-candle sequences [C1, C2, C3] at indices i-2, i-1, i
  for (let i = 2; i < candles.length; i++) {
    const c1 = candles[i - 2];
    const c3 = candles[i];
    const atr = atrValues[i] || c3.high - c3.low || 1;
    const minGap = 0.25 * atr;

    // Bullish FVG (Demand Imbalance): C1.high < C3.low and gap >= 0.25 * ATR(14)
    if (c1.high < c3.low) {
      const gapHeight = c3.low - c1.high;
      if (gapHeight >= minGap) {
        const bottom = c1.high;
        const top = c3.low;
        const ceMidpoint = (bottom + top) / 2;
        fvgs.push({
          id: `fvg-bull-${i - 2}-${c1.time}`,
          type: 'BULLISH',
          status: 'ACTIVE',
          c1Index: i - 2,
          c1Time: c1.time,
          c3Index: i,
          c3Time: c3.time,
          bottom,
          top,
          ceMidpoint,
          gapHeight,
          gapAtrRatio: +(gapHeight / Math.max(atr, 0.0001)).toFixed(2),
          mitigationPct: 0,
          ceTouched: false,
          unmitigatedBottom: bottom,
          unmitigatedTop: top,
        });
      }
    }

    // Bearish FVG (Supply Imbalance): C1.low > C3.high and gap >= 0.25 * ATR(14)
    if (c1.low > c3.high) {
      const gapHeight = c1.low - c3.high;
      if (gapHeight >= minGap) {
        const bottom = c3.high;
        const top = c1.low;
        const ceMidpoint = (bottom + top) / 2;
        fvgs.push({
          id: `fvg-bear-${i - 2}-${c1.time}`,
          type: 'BEARISH',
          status: 'ACTIVE',
          c1Index: i - 2,
          c1Time: c1.time,
          c3Index: i,
          c3Time: c3.time,
          bottom,
          top,
          ceMidpoint,
          gapHeight,
          gapAtrRatio: +(gapHeight / Math.max(atr, 0.0001)).toFixed(2),
          mitigationPct: 0,
          ceTouched: false,
          unmitigatedBottom: bottom,
          unmitigatedTop: top,
        });
      }
    }
  }

  // Mitigation & Expiry Tracking on subsequent candles (j > c3Index)
  for (const fvg of fvgs) {
    const span = Math.max(fvg.top - fvg.bottom, 0.000001);

    for (let j = fvg.c3Index + 1; j < candles.length; j++) {
      const c = candles[j];

      if (fvg.type === 'BULLISH') {
        // Fully mitigated once a subsequent candle closes completely through the far edge (close < C1.high)
        if (c.close < fvg.bottom) {
          fvg.status = 'FULLY_MITIGATED';
          fvg.mitigationPct = 100;
          fvg.ceTouched = true;
          fvg.unmitigatedTop = fvg.bottom;
          fvg.mitigationIndex = j;
          fvg.mitigationTime = c.time;
          break;
        }

        // Partially mitigated when subsequent candle wicks dip below top outer edge (C3.low)
        if (c.low < fvg.top) {
          if (fvg.status === 'ACTIVE') {
            fvg.status = 'PARTIALLY_MITIGATED';
            fvg.firstTouchIndex = j;
            fvg.firstTouchTime = c.time;
          }
          const penetration = Math.min(span, Math.max(0, fvg.top - Math.max(fvg.bottom, c.low)));
          const pct = Math.min(99, Math.max(1, Math.round((penetration / span) * 100)));
          if (pct > fvg.mitigationPct) {
            fvg.mitigationPct = pct;
          }
          fvg.unmitigatedTop = Math.max(fvg.bottom, Math.min(fvg.unmitigatedTop, c.low));
          if (c.low <= fvg.ceMidpoint) {
            fvg.ceTouched = true;
          }
        }
      } else {
        // Fully mitigated once a subsequent candle closes completely through the far edge (close > C1.low)
        if (c.close > fvg.top) {
          fvg.status = 'FULLY_MITIGATED';
          fvg.mitigationPct = 100;
          fvg.ceTouched = true;
          fvg.unmitigatedBottom = fvg.top;
          fvg.mitigationIndex = j;
          fvg.mitigationTime = c.time;
          break;
        }

        // Partially mitigated when subsequent candle wicks rally above bottom outer edge (C3.high)
        if (c.high > fvg.bottom) {
          if (fvg.status === 'ACTIVE') {
            fvg.status = 'PARTIALLY_MITIGATED';
            fvg.firstTouchIndex = j;
            fvg.firstTouchTime = c.time;
          }
          const penetration = Math.min(span, Math.max(0, Math.min(fvg.top, c.high) - fvg.bottom));
          const pct = Math.min(99, Math.max(1, Math.round((penetration / span) * 100)));
          if (pct > fvg.mitigationPct) {
            fvg.mitigationPct = pct;
          }
          fvg.unmitigatedBottom = Math.min(fvg.top, Math.max(fvg.unmitigatedBottom, c.high));
          if (c.high >= fvg.ceMidpoint) {
            fvg.ceTouched = true;
          }
        }
      }
    }
  }

  // Keep up to the 6 most recent active or partially-mitigated FVGs rendered cleanly on the canvas
  const activeOrPartial = fvgs.filter((f) => f.status !== 'FULLY_MITIGATED');
  activeOrPartial.sort((a, b) => b.c1Index - a.c1Index);
  return activeOrPartial.slice(0, 6);
}

// ---------------------------------------------------------------------------
// STRATEGY 4 — SMC FVG SWEEP (Liquidity Sweep + 50% FVG CE Limit Retest)
// ---------------------------------------------------------------------------

export interface Completed24hLevels {
  dayKey: string; // YYYY-MM-DD (UTC) of the completed 24h window
  windowStartSec: number;
  windowEndSec: number;
  high: number;
  low: number;
  candleCount: number;
}

export type SmcEntryOrderType = 'LIMIT_CE' | 'MARKET_FALLBACK';

export interface SmcFvgSweepSteps {
  completed24h: boolean;
  liquiditySweep: boolean;
  reclaim: boolean;
  displacement: boolean;
  validFvg: boolean;
  structureShift: boolean;
  ceRetestReady: boolean;
}

export interface SmcFvgSweepInput {
  symbol: string;
  candles: Candle[];
  completed24hLevels?: Completed24hLevels | null;
  consumedLiquidityEventIds?: ReadonlySet<string> | readonly string[];
  useLastClosedBar?: boolean;
  sweepLookbackBars?: number;
  minDisplacementBodyAtr?: number;
  minDisplacementRangeAtr?: number;
  minFvgGapAtr?: number;
  slAtrBuffer?: number;
  livePrice?: number;
  allowMarketFallback?: boolean;
  spreadPct?: number;
  estimatedSlippagePct?: number;
  maxSpreadPct?: number;
  maxSlippagePct?: number;
  minRemainingRr?: number;
  feeRateRoundTrip?: number;
  maxOrderTtlMs?: number;
  maxPendingBars?: number;
}

export interface SmcFvgSweepResult {
  valid: boolean;
  side: 'LONG' | 'SHORT' | null;
  strategy: 'SMC_FVG_SWEEP';
  entryOrderType: SmcEntryOrderType;
  entryPrice: number;
  ceLimitPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  autoPartialExits: false;
  riskDistance: number;
  remainingNetRr: number;
  completed24h: Completed24hLevels | null;
  liquidityEventId: string | null;
  duplicateLiquidityEvent: boolean;
  missedRetest: boolean;
  invalidated: boolean;
  sweepCandleIndex: number;
  sweepCandleTime: number;
  sweepExtreme: number;
  displacementIndex: number;
  mssLevel: number;
  mssCandleIndex: number;
  fvg: FairValueGap | null;
  fvgIntelligence?: FvgIntelligenceScore | null;
  steps: SmcFvgSweepSteps;
  marketFallbackAllowed: boolean;
  marketFallbackBlockedReason?: string;
  expiresAtMs: number;
  maxPendingBars: number;
  reason: string;
  failedStep?: string;
}

export interface PendingSmcLimitOrder {
  orderId?: string | number;
  symbol: string;
  side: 'LONG' | 'SHORT';
  liquidityEventId: string;
  ceLimitPrice: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  fvgBottom: number;
  fvgTop: number;
  sweepExtreme: number;
  createdAtMs: number;
  expiresAtMs: number;
  createdBarTime: number;
  maxPendingBars: number;
  size: number;
}

export interface PendingSmcLifecycleResult {
  action: 'KEEP' | 'EXPIRE_STALE' | 'CANCEL_INVALIDATED' | 'CANCEL_MISSED_RETEST';
  reason: string;
}

function toUnixSec(ts: number): number {
  if (!Number.isFinite(ts) || ts <= 0) return 0;
  return ts > 1e12 ? Math.floor(ts / 1000) : Math.floor(ts);
}

function formatUtcDayKey(sec: number): string {
  const d = new Date(sec * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function computeAtrSeries(candles: Candle[]): number[] {
  const atrValues: number[] = new Array(candles.length).fill(0);
  let trSum = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const prevClose = i > 0 ? candles[i - 1].close : c.open;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
    if (i < 14) {
      trSum += tr;
      atrValues[i] = trSum / (i + 1);
    } else {
      atrValues[i] = (atrValues[i - 1] * 13 + tr) / 14;
    }
  }
  return atrValues;
}

/**
 * Computes the frozen high & low of the PREVIOUS COMPLETED 24-hour UTC session
 * `[prevUtcDayStart, currentUtcDayStart)`. Forming/current-day candles NEVER mutate
 * these levels, preventing rolling-24h level drift.
 */
export function computeCompleted24hLevels(
  candles: Candle[],
  referenceTimeSec?: number
): Completed24hLevels | null {
  if (!Array.isArray(candles) || candles.length === 0) return null;

  const latestCandleSec = toUnixSec(candles[candles.length - 1].time);
  const refSec = referenceTimeSec ? toUnixSec(referenceTimeSec) : latestCandleSec;
  if (refSec <= 0) return null;

  const currentUtcDayStart = Math.floor(refSec / 86400) * 86400;
  const prevUtcDayStart = currentUtcDayStart - 86400;

  let high = -Infinity;
  let low = Infinity;
  let candleCount = 0;

  for (const c of candles) {
    const t = toUnixSec(c.time);
    if (t >= prevUtcDayStart && t < currentUtcDayStart) {
      if (c.high > high) high = c.high;
      if (c.low < low) low = c.low;
      candleCount++;
    }
  }

  if (candleCount === 0 || !Number.isFinite(high) || !Number.isFinite(low) || high <= low) {
    return null;
  }

  return {
    dayKey: formatUtcDayKey(prevUtcDayStart),
    windowStartSec: prevUtcDayStart,
    windowEndSec: currentUtcDayStart,
    high,
    low,
    candleCount,
  };
}

/**
 * Filters out insignificant FVGs (`gapAtrRatio < minGapAtr`) and overlapping/nested
 * redundant same-direction FVGs, preserving the strongest/most recent distinct zones.
 */
export function filterSignificantNonOverlappingFvgs(
  fvgs: FairValueGap[],
  options?: { minGapAtr?: number; overlapThreshold?: number }
): FairValueGap[] {
  const minGapAtr = options?.minGapAtr ?? 0.25;
  const overlapThreshold = options?.overlapThreshold ?? 0.35;

  const significant = fvgs
    .filter((f) => f.gapHeight > 0 && f.gapAtrRatio >= minGapAtr && f.status !== 'FULLY_MITIGATED')
    .sort((a, b) => b.c3Index - a.c3Index || b.gapAtrRatio - a.gapAtrRatio);

  const kept: FairValueGap[] = [];
  for (const candidate of significant) {
    let overlapsExisting = false;
    for (const existing of kept) {
      if (existing.type !== candidate.type) continue;
      const overlapBottom = Math.max(existing.bottom, candidate.bottom);
      const overlapTop = Math.min(existing.top, candidate.top);
      const overlapSpan = Math.max(0, overlapTop - overlapBottom);
      const minHeight = Math.max(Math.min(existing.gapHeight, candidate.gapHeight), 1e-8);
      if (overlapSpan / minHeight >= overlapThreshold) {
        overlapsExisting = true;
        break;
      }
    }
    if (!overlapsExisting) {
      kept.push(candidate);
    }
  }

  return kept;
}

function detectAllThreeCandleFvgs(
  candles: Candle[],
  atrValues: number[],
  minGapAtr: number
): FairValueGap[] {
  const fvgs: FairValueGap[] = [];
  for (let i = 2; i < candles.length; i++) {
    const c1 = candles[i - 2];
    const c3 = candles[i];
    const atr = Math.max(atrValues[i] || c3.high - c3.low || 1e-6, 1e-6);
    const minGap = minGapAtr * atr;

    if (c1.high < c3.low) {
      const gapHeight = c3.low - c1.high;
      if (gapHeight >= minGap) {
        const bottom = c1.high;
        const top = c3.low;
        fvgs.push({
          id: `fvg-bull-${i - 2}-${c1.time}`,
          type: 'BULLISH',
          status: 'ACTIVE',
          c1Index: i - 2,
          c1Time: c1.time,
          c3Index: i,
          c3Time: c3.time,
          bottom,
          top,
          ceMidpoint: (bottom + top) / 2,
          gapHeight,
          gapAtrRatio: +(gapHeight / atr).toFixed(2),
          mitigationPct: 0,
          ceTouched: false,
          unmitigatedBottom: bottom,
          unmitigatedTop: top,
        });
      }
    }

    if (c1.low > c3.high) {
      const gapHeight = c1.low - c3.high;
      if (gapHeight >= minGap) {
        const bottom = c3.high;
        const top = c1.low;
        fvgs.push({
          id: `fvg-bear-${i - 2}-${c1.time}`,
          type: 'BEARISH',
          status: 'ACTIVE',
          c1Index: i - 2,
          c1Time: c1.time,
          c3Index: i,
          c3Time: c3.time,
          bottom,
          top,
          ceMidpoint: (bottom + top) / 2,
          gapHeight,
          gapAtrRatio: +(gapHeight / atr).toFixed(2),
          mitigationPct: 0,
          ceTouched: false,
          unmitigatedBottom: bottom,
          unmitigatedTop: top,
        });
      }
    }
  }

  for (const fvg of fvgs) {
    const span = Math.max(fvg.top - fvg.bottom, 1e-8);
    for (let j = fvg.c3Index + 1; j < candles.length; j++) {
      const c = candles[j];
      if (fvg.type === 'BULLISH') {
        if (c.close < fvg.bottom) {
          fvg.status = 'FULLY_MITIGATED';
          fvg.mitigationPct = 100;
          fvg.ceTouched = true;
          fvg.unmitigatedTop = fvg.bottom;
          fvg.mitigationIndex = j;
          fvg.mitigationTime = c.time;
          break;
        }
        if (c.low < fvg.top) {
          if (fvg.status === 'ACTIVE') {
            fvg.status = 'PARTIALLY_MITIGATED';
            fvg.firstTouchIndex = j;
            fvg.firstTouchTime = c.time;
          }
          const penetration = Math.min(span, Math.max(0, fvg.top - Math.max(fvg.bottom, c.low)));
          fvg.mitigationPct = Math.max(
            fvg.mitigationPct,
            Math.min(99, Math.max(1, Math.round((penetration / span) * 100)))
          );
          fvg.unmitigatedTop = Math.max(fvg.bottom, Math.min(fvg.unmitigatedTop, c.low));
          if (c.low <= fvg.ceMidpoint) fvg.ceTouched = true;
        }
      } else {
        if (c.close > fvg.top) {
          fvg.status = 'FULLY_MITIGATED';
          fvg.mitigationPct = 100;
          fvg.ceTouched = true;
          fvg.unmitigatedBottom = fvg.top;
          fvg.mitigationIndex = j;
          fvg.mitigationTime = c.time;
          break;
        }
        if (c.high > fvg.bottom) {
          if (fvg.status === 'ACTIVE') {
            fvg.status = 'PARTIALLY_MITIGATED';
            fvg.firstTouchIndex = j;
            fvg.firstTouchTime = c.time;
          }
          const penetration = Math.min(span, Math.max(0, Math.min(fvg.top, c.high) - fvg.bottom));
          fvg.mitigationPct = Math.max(
            fvg.mitigationPct,
            Math.min(99, Math.max(1, Math.round((penetration / span) * 100)))
          );
          fvg.unmitigatedBottom = Math.min(fvg.top, Math.max(fvg.unmitigatedBottom, c.high));
          if (c.high >= fvg.ceMidpoint) fvg.ceTouched = true;
        }
      }
    }
  }

  return fvgs;
}

/**
 * Evaluates Strategy 4 — SMC FVG SWEEP using the strict 7-step institutional sequence:
 * 1. Previous completed 24-hour High/Low (frozen, non-rolling)
 * 2. Liquidity sweep (wick beyond 24h extreme)
 * 3. Reclaim (close back inside completed 24h range)
 * 4. Meaningful displacement impulse
 * 5. Valid three-candle FVG (significant, non-overlapping, directionally connected)
 * 6. Structure shift (MSS / CHoCH break of prior opposing swing)
 * 7. 50% FVG Consequent Encroachment (CE) limit retest (default LIMIT_CE; guarded MARKET_FALLBACK; never chase missed retest)
 */
export function evaluateSmcFvgSweep(input: SmcFvgSweepInput): SmcFvgSweepResult {
  const {
    symbol,
    candles: rawCandles,
    consumedLiquidityEventIds,
    useLastClosedBar = false,
    sweepLookbackBars = 24,
    minDisplacementBodyAtr = 0.7,
    minDisplacementRangeAtr = 1.15,
    minFvgGapAtr = 0.25,
    slAtrBuffer = 0.25,
    allowMarketFallback = false,
    spreadPct = 0.0002,
    estimatedSlippagePct = 0.0002,
    maxSpreadPct = 0.0004,
    maxSlippagePct = 0.0005,
    minRemainingRr = 1.5,
    feeRateRoundTrip = 0.001,
    maxOrderTtlMs = 90 * 60 * 1000,
    maxPendingBars = 12,
  } = input;

  const emptySteps: SmcFvgSweepSteps = {
    completed24h: false,
    liquiditySweep: false,
    reclaim: false,
    displacement: false,
    validFvg: false,
    structureShift: false,
    ceRetestReady: false,
  };

  const makeReject = (
    reason: string,
    failedStep: string,
    partial?: Partial<SmcFvgSweepResult>
  ): SmcFvgSweepResult => ({
    valid: false,
    side: null,
    strategy: 'SMC_FVG_SWEEP',
    entryOrderType: 'LIMIT_CE',
    entryPrice: 0,
    ceLimitPrice: 0,
    stopLoss: 0,
    tp1: 0,
    tp2: 0,
    tp3: 0,
    autoPartialExits: false,
    riskDistance: 0,
    remainingNetRr: 0,
    completed24h: input.completed24hLevels ?? null,
    liquidityEventId: null,
    duplicateLiquidityEvent: false,
    missedRetest: false,
    invalidated: false,
    sweepCandleIndex: -1,
    sweepCandleTime: 0,
    sweepExtreme: 0,
    displacementIndex: -1,
    mssLevel: 0,
    mssCandleIndex: -1,
    fvg: null,
    steps: { ...emptySteps },
    marketFallbackAllowed: false,
    expiresAtMs: Date.now() + maxOrderTtlMs,
    maxPendingBars,
    reason,
    failedStep,
    ...partial,
  });

  if (!Array.isArray(rawCandles) || rawCandles.length < 15) {
    return makeReject('Insufficient candles for SMC FVG Sweep analysis', 'completed24h');
  }

  const closedCandles =
    useLastClosedBar && rawCandles.length > 15
      ? rawCandles.slice(0, rawCandles.length - 1)
      : rawCandles;

  const completed24h =
    input.completed24hLevels !== undefined
      ? input.completed24hLevels
      : computeCompleted24hLevels(closedCandles);

  if (!completed24h || !(completed24h.high > completed24h.low)) {
    return makeReject(
      'Step 1 failed: No previous completed 24-hour high/low session available',
      'completed24h'
    );
  }

  const consumedSet =
    consumedLiquidityEventIds instanceof Set
      ? consumedLiquidityEventIds
      : new Set(Array.isArray(consumedLiquidityEventIds) ? consumedLiquidityEventIds : []);

  const atrValues = computeAtrSeries(closedCandles);
  const allFvgs = detectAllThreeCandleFvgs(closedCandles, atrValues, minFvgGapAtr);
  const cleanFvgs = filterSignificantNonOverlappingFvgs(allFvgs, {
    minGapAtr: minFvgGapAtr,
    overlapThreshold: 0.35,
  });

  const lastIdx = closedCandles.length - 1;
  const currentPrice =
    Number.isFinite(input.livePrice) && (input.livePrice as number) > 0
      ? (input.livePrice as number)
      : closedCandles[lastIdx].close;
  const searchStart = Math.max(4, lastIdx - sweepLookbackBars);

  const evaluateDirection = (side: 'LONG' | 'SHORT'): SmcFvgSweepResult => {
    const steps: SmcFvgSweepSteps = {
      completed24h: true,
      liquiditySweep: false,
      reclaim: false,
      displacement: false,
      validFvg: false,
      structureShift: false,
      ceRetestReady: false,
    };

    // Step 2: Find most recent liquidity sweep of previous completed 24h Low (LONG) / High (SHORT)
    let sweepIdx = -1;
    for (let i = lastIdx; i >= searchStart; i--) {
      const c = closedCandles[i];
      const cSec = toUnixSec(c.time);
      if (completed24h.windowEndSec > 0 && cSec > 0 && cSec < completed24h.windowEndSec) {
        continue;
      }
      const swept = side === 'LONG' ? c.low < completed24h.low : c.high > completed24h.high;
      if (swept) {
        sweepIdx = i;
        break;
      }
    }

    if (sweepIdx < 0) {
      return makeReject(
        `Step 2 failed: No completed 24h ${side === 'LONG' ? 'Low' : 'High'} liquidity sweep detected`,
        'liquiditySweep',
        { side, completed24h, steps }
      );
    }
    steps.liquiditySweep = true;

    const sweepCandle = closedCandles[sweepIdx];
    const liquidityEventId = `${symbol.toUpperCase()}:${completed24h.dayKey}:${side}:${toUnixSec(sweepCandle.time)}`;

    // Step 3: Reclaim — sweep candle or immediately following closed candle closes strictly back inside 24h range
    let reclaimIdx = -1;
    let sweepExtreme = side === 'LONG' ? sweepCandle.low : sweepCandle.high;
    for (let r = sweepIdx; r <= Math.min(sweepIdx + 2, lastIdx); r++) {
      const rc = closedCandles[r];
      if (side === 'LONG') {
        sweepExtreme = Math.min(sweepExtreme, rc.low);
        if (rc.close > completed24h.low && rc.close < completed24h.high) {
          reclaimIdx = r;
          break;
        }
      } else {
        sweepExtreme = Math.max(sweepExtreme, rc.high);
        if (rc.close < completed24h.high && rc.close > completed24h.low) {
          reclaimIdx = r;
          break;
        }
      }
    }

    if (reclaimIdx < 0) {
      return makeReject(
        `Step 3 failed: Price swept 24h ${side === 'LONG' ? 'Low' : 'High'} without reclaiming back inside range`,
        'reclaim',
        {
          side,
          completed24h,
          liquidityEventId,
          sweepCandleIndex: sweepIdx,
          sweepCandleTime: sweepCandle.time,
          sweepExtreme,
          steps,
        }
      );
    }
    steps.reclaim = true;

    // Step 4: Meaningful displacement after reclaim
    let displacementIdx = -1;
    for (let d = reclaimIdx; d <= Math.min(reclaimIdx + 5, lastIdx); d++) {
      const dc = closedCandles[d];
      const atr = Math.max(atrValues[d] || dc.high - dc.low || 1e-6, 1e-6);
      const body = Math.abs(dc.close - dc.open);
      const range = dc.high - dc.low;
      const rightDir = side === 'LONG' ? dc.close > dc.open : dc.close < dc.open;
      if (
        rightDir &&
        body >= minDisplacementBodyAtr * atr &&
        range >= minDisplacementRangeAtr * atr
      ) {
        displacementIdx = d;
        break;
      }
    }

    if (displacementIdx < 0) {
      return makeReject(
        `Step 4 failed: No meaningful ${side === 'LONG' ? 'bullish' : 'bearish'} displacement candle after reclaim`,
        'displacement',
        {
          side,
          completed24h,
          liquidityEventId,
          sweepCandleIndex: sweepIdx,
          sweepCandleTime: sweepCandle.time,
          sweepExtreme,
          steps,
        }
      );
    }
    steps.displacement = true;

    // Step 5: Valid 3-candle FVG connected to displacement (significant, non-overlapping, directionally aligned)
    const requiredFvgType: FvgType = side === 'LONG' ? 'BULLISH' : 'BEARISH';
    const matchingFvg =
      cleanFvgs.find((f) => {
        if (f.type !== requiredFvgType) return false;
        const c2Index = f.c1Index + 1;
        // Directionally connected to the sweep/displacement impulse
        return c2Index >= Math.max(sweepIdx, reclaimIdx) && c2Index <= displacementIdx + 2;
      }) || null;

    if (!matchingFvg) {
      return makeReject(
        `Step 5 failed: No valid, significant, non-overlapping ${requiredFvgType} FVG connected to displacement`,
        'validFvg',
        {
          side,
          completed24h,
          liquidityEventId,
          sweepCandleIndex: sweepIdx,
          sweepCandleTime: sweepCandle.time,
          sweepExtreme,
          displacementIndex: displacementIdx,
          fvgIntelligence: null,
          steps,
        }
      );
    }
    const fvgIntelligence = computeFvgIntelligence(matchingFvg, closedCandles, completed24h);
    matchingFvg.intelligence = fvgIntelligence;
    steps.validFvg = true;

    // Step 6: Structure Shift (MSS / CHoCH) breaking prior opposing local swing before the sweep
    const rawPriorStart = Math.max(0, sweepIdx - 8);
    const priorSwingEnd = Math.max(rawPriorStart, sweepIdx - 1);
    let priorSwingStart = rawPriorStart;
    if (completed24h.windowEndSec > 0) {
      for (let k = rawPriorStart; k <= priorSwingEnd; k++) {
        if (toUnixSec(closedCandles[k].time) >= completed24h.windowEndSec) {
          priorSwingStart = k;
          break;
        }
      }
    }
    let mssLevel = side === 'LONG' ? -Infinity : Infinity;
    for (let k = priorSwingStart; k <= priorSwingEnd; k++) {
      if (side === 'LONG') {
        if (closedCandles[k].high > mssLevel) mssLevel = closedCandles[k].high;
      } else {
        if (closedCandles[k].low < mssLevel) mssLevel = closedCandles[k].low;
      }
    }

    let mssCandleIdx = -1;
    for (let m = reclaimIdx; m <= lastIdx; m++) {
      const mc = closedCandles[m];
      if (side === 'LONG' ? mc.close > mssLevel : mc.close < mssLevel) {
        mssCandleIdx = m;
        break;
      }
    }

    if (mssCandleIdx < 0 || !Number.isFinite(mssLevel)) {
      return makeReject(
        `Step 6 failed: No Market Structure Shift (MSS/CHoCH) closed beyond ${mssLevel.toFixed(2)}`,
        'structureShift',
        {
          side,
          completed24h,
          liquidityEventId,
          sweepCandleIndex: sweepIdx,
          sweepCandleTime: sweepCandle.time,
          sweepExtreme,
          displacementIndex: displacementIdx,
          mssLevel: Number.isFinite(mssLevel) ? mssLevel : 0,
          fvg: matchingFvg,
          steps,
        }
      );
    }
    steps.structureShift = true;

    // Duplicate Liquidity Event guard
    if (consumedSet.has(liquidityEventId)) {
      return makeReject(
        `Blocked duplicate entry: Liquidity event ${liquidityEventId} already consumed`,
        'duplicateLiquidityEvent',
        {
          side,
          completed24h,
          liquidityEventId,
          duplicateLiquidityEvent: true,
          sweepCandleIndex: sweepIdx,
          sweepCandleTime: sweepCandle.time,
          sweepExtreme,
          displacementIndex: displacementIdx,
          mssLevel,
          mssCandleIndex: mssCandleIdx,
          fvg: matchingFvg,
          steps,
        }
      );
    }

    // Step 7: 50% FVG CE limit pricing, structural SL, milestone targets, invalidation & no-chase checks
    const atrNow = Math.max(atrValues[lastIdx] || matchingFvg.gapHeight || 1e-6, 1e-6);
    const ceLimitPrice = matchingFvg.ceMidpoint;
    const stopLoss =
      side === 'LONG'
        ? Math.min(sweepExtreme, matchingFvg.bottom) - slAtrBuffer * atrNow
        : Math.max(sweepExtreme, matchingFvg.top) + slAtrBuffer * atrNow;

    const riskDistance = Math.abs(ceLimitPrice - stopLoss);
    if (!(riskDistance > 0)) {
      return makeReject('Invalid stop distance for SMC FVG Sweep', 'ceRetestReady', {
        side,
        completed24h,
        liquidityEventId,
        fvg: matchingFvg,
        steps,
      });
    }

    const rangeMid = (completed24h.high + completed24h.low) / 2;
    const tp1 =
      side === 'LONG'
        ? Math.max(ceLimitPrice + riskDistance * 1.5, rangeMid > ceLimitPrice + riskDistance ? rangeMid : ceLimitPrice + riskDistance * 1.5)
        : Math.min(ceLimitPrice - riskDistance * 1.5, rangeMid < ceLimitPrice - riskDistance ? rangeMid : ceLimitPrice - riskDistance * 1.5);
    const tp2 =
      side === 'LONG'
        ? Math.max(ceLimitPrice + riskDistance * 2.5, completed24h.high)
        : Math.min(ceLimitPrice - riskDistance * 2.5, completed24h.low);
    const tp3 =
      side === 'LONG'
        ? Math.max(ceLimitPrice + riskDistance * 3.5, tp2 + riskDistance)
        : Math.min(ceLimitPrice - riskDistance * 3.5, tp2 - riskDistance);

    // Check post-FVG invalidation (closed through far edge or sweep extreme) or missed retest (already hit TP1 before CE touch)
    let invalidated = false;
    let ranToTp1WithoutRetest = false;
    let ceTouchedAfterFvg = false;
    for (let j = matchingFvg.c3Index + 1; j <= lastIdx; j++) {
      const c = closedCandles[j];
      if (side === 'LONG') {
        if (c.close < matchingFvg.bottom || c.low < sweepExtreme) {
          invalidated = true;
          break;
        }
        if (c.low <= ceLimitPrice) ceTouchedAfterFvg = true;
        if (!ceTouchedAfterFvg && c.high >= tp1) {
          ranToTp1WithoutRetest = true;
        }
      } else {
        if (c.close > matchingFvg.top || c.high > sweepExtreme) {
          invalidated = true;
          break;
        }
        if (c.high >= ceLimitPrice) ceTouchedAfterFvg = true;
        if (!ceTouchedAfterFvg && c.low <= tp1) {
          ranToTp1WithoutRetest = true;
        }
      }
    }

    // Also check livePrice for invalidation or missed retest
    if (!invalidated) {
      if (side === 'LONG' && currentPrice <= stopLoss) invalidated = true;
      if (side === 'SHORT' && currentPrice >= stopLoss) invalidated = true;
    }

    if (invalidated) {
      return makeReject(
        'Step 7 failed: Setup invalidated (price breached FVG far edge or sweep extreme)',
        'ceRetestReady',
        {
          side,
          completed24h,
          liquidityEventId,
          invalidated: true,
          sweepCandleIndex: sweepIdx,
          sweepCandleTime: sweepCandle.time,
          sweepExtreme,
          displacementIndex: displacementIdx,
          mssLevel,
          mssCandleIndex: mssCandleIdx,
          fvg: matchingFvg,
          ceLimitPrice,
          stopLoss,
          tp1,
          tp2,
          tp3,
          riskDistance,
          steps,
        }
      );
    }

    // Never chase a missed retest: if price already hit TP1 without filling CE, or live price is already past TP1
    const livePastTp1 = side === 'LONG' ? currentPrice >= tp1 : currentPrice <= tp1;
    if (ranToTp1WithoutRetest || (!ceTouchedAfterFvg && livePastTp1)) {
      return makeReject(
        'Step 7 failed: Missed 50% FVG CE retest — price already reached TP1; never chase',
        'ceRetestReady',
        {
          side,
          completed24h,
          liquidityEventId,
          missedRetest: true,
          sweepCandleIndex: sweepIdx,
          sweepCandleTime: sweepCandle.time,
          sweepExtreme,
          displacementIndex: displacementIdx,
          mssLevel,
          mssCandleIndex: mssCandleIdx,
          fvg: matchingFvg,
          ceLimitPrice,
          stopLoss,
          tp1,
          tp2,
          tp3,
          riskDistance,
          steps,
        }
      );
    }

    // Calculate net remaining R:R for market fallback evaluation vs CE limit entry
    const costAtLimit = ceLimitPrice * feeRateRoundTrip;
    const limitNetRr = (Math.abs(tp1 - ceLimitPrice) - costAtLimit) / (riskDistance + costAtLimit);

    let entryOrderType: SmcEntryOrderType = 'LIMIT_CE';
    let entryPrice = ceLimitPrice;
    let remainingNetRr = +limitNetRr.toFixed(2);
    let marketFallbackAllowed = false;
    let marketFallbackBlockedReason: string | undefined;

    if (allowMarketFallback) {
      // Price must be actively inside or tightly near the CE zone (not chasing extended move away from CE)
      const inOrNearCeZone =
        side === 'LONG'
          ? currentPrice <= matchingFvg.top + 0.15 * atrNow && currentPrice >= matchingFvg.bottom
          : currentPrice >= matchingFvg.bottom - 0.15 * atrNow && currentPrice <= matchingFvg.top;

      const marketRisk = Math.abs(currentPrice - stopLoss);
      const marketReward = side === 'LONG' ? tp1 - currentPrice : currentPrice - tp1;
      const marketCost = currentPrice * (feeRateRoundTrip + estimatedSlippagePct + spreadPct * 0.5);
      const marketNetRr =
        marketRisk > 0 ? (marketReward - marketCost) / (marketRisk + marketCost) : 0;

      if (!inOrNearCeZone) {
        marketFallbackBlockedReason =
          'Market fallback blocked: price is outside FVG CE zone (never chase missed retest)';
      } else if (spreadPct > maxSpreadPct) {
        marketFallbackBlockedReason = `Market fallback blocked: spread ${(spreadPct * 100).toFixed(3)}% > ${(maxSpreadPct * 100).toFixed(3)}%`;
      } else if (estimatedSlippagePct > maxSlippagePct) {
        marketFallbackBlockedReason = `Market fallback blocked: slippage ${(estimatedSlippagePct * 100).toFixed(3)}% > ${(maxSlippagePct * 100).toFixed(3)}%`;
      } else if (marketNetRr < minRemainingRr) {
        marketFallbackBlockedReason = `Market fallback blocked: remaining net R:R ${marketNetRr.toFixed(2)} < ${minRemainingRr.toFixed(2)}`;
      } else {
        marketFallbackAllowed = true;
        entryOrderType = 'MARKET_FALLBACK';
        entryPrice = currentPrice;
        remainingNetRr = +marketNetRr.toFixed(2);
      }
    }

    // Default entry is 50% FVG CE limit order; validate pending order age isn't already stale
    const barsSinceFvg = lastIdx - matchingFvg.c3Index;
    if (barsSinceFvg > maxPendingBars) {
      return makeReject(
        `Step 7 failed: FVG setup expired (${barsSinceFvg} bars > max ${maxPendingBars} bars)`,
        'ceRetestReady',
        {
          side,
          completed24h,
          liquidityEventId,
          missedRetest: true,
          sweepCandleIndex: sweepIdx,
          sweepCandleTime: sweepCandle.time,
          sweepExtreme,
          displacementIndex: displacementIdx,
          mssLevel,
          mssCandleIndex: mssCandleIdx,
          fvg: matchingFvg,
          ceLimitPrice,
          stopLoss,
          tp1,
          tp2,
          tp3,
          riskDistance,
          steps,
        }
      );
    }

    steps.ceRetestReady = true;

    return {
      valid: true,
      side,
      strategy: 'SMC_FVG_SWEEP',
      entryOrderType,
      entryPrice,
      ceLimitPrice,
      stopLoss,
      tp1,
      tp2,
      tp3,
      autoPartialExits: false,
      riskDistance,
      remainingNetRr,
      completed24h,
      liquidityEventId,
      duplicateLiquidityEvent: false,
      missedRetest: false,
      invalidated: false,
      sweepCandleIndex: sweepIdx,
      sweepCandleTime: sweepCandle.time,
      sweepExtreme,
      displacementIndex: displacementIdx,
      mssLevel,
      mssCandleIndex: mssCandleIdx,
      fvg: matchingFvg,
      fvgIntelligence,
      steps,
      marketFallbackAllowed,
      marketFallbackBlockedReason,
      expiresAtMs: Date.now() + maxOrderTtlMs,
      maxPendingBars,
      reason: `SMC FVG Sweep ${side} valid (7/7 steps · ${fvgIntelligence.qualityGrade}) · ${entryOrderType} @ ${entryPrice.toFixed(2)} · SL ${stopLoss.toFixed(2)}`,
    };
  };

  const longEval = evaluateDirection('LONG');
  const shortEval = evaluateDirection('SHORT');

  if (longEval.valid && shortEval.valid) {
    return longEval.sweepCandleIndex >= shortEval.sweepCandleIndex ? longEval : shortEval;
  }
  if (longEval.valid) return longEval;
  if (shortEval.valid) return shortEval;

  // Return the more advanced partial evaluation for clear diagnostics
  const countSteps = (s: SmcFvgSweepSteps) => Object.values(s).filter(Boolean).length;
  return countSteps(longEval.steps) >= countSteps(shortEval.steps) ? longEval : shortEval;
}

/**
 * Evaluates an open pending 50% FVG CE limit order for expiration (stale TTL / max bars),
 * structural invalidation (sweep extreme or FVG far edge breached), or missed retest (TP1 hit before fill).
 */
export function evaluatePendingSmcOrderLifecycle(
  order: PendingSmcLimitOrder,
  state: {
    nowMs: number;
    currentPrice: number;
    latestClosedCandle?: Candle | null;
    barsElapsed?: number;
  }
): PendingSmcLifecycleResult {
  // 1. Expire stale pending orders
  if (state.nowMs >= order.expiresAtMs) {
    return {
      action: 'EXPIRE_STALE',
      reason: `Pending SMC CE limit order expired (TTL reached for ${order.liquidityEventId})`,
    };
  }
  if (
    typeof state.barsElapsed === 'number' &&
    order.maxPendingBars > 0 &&
    state.barsElapsed >= order.maxPendingBars
  ) {
    return {
      action: 'EXPIRE_STALE',
      reason: `Pending SMC CE limit order expired (${state.barsElapsed} bars >= max ${order.maxPendingBars})`,
    };
  }

  // 2. Cancel invalidated pending orders
  const closed = state.latestClosedCandle;
  if (order.side === 'LONG') {
    if (
      state.currentPrice <= order.stopLoss ||
      (closed && (closed.close < order.fvgBottom || closed.low < order.sweepExtreme))
    ) {
      return {
        action: 'CANCEL_INVALIDATED',
        reason: `Pending SMC LONG CE limit invalidated (breached FVG bottom ${order.fvgBottom} or sweep extreme ${order.sweepExtreme})`,
      };
    }
    // 3. Cancel missed retest (price already ran to TP1 without filling CE)
    if (state.currentPrice >= order.tp1 || (closed && closed.high >= order.tp1)) {
      return {
        action: 'CANCEL_MISSED_RETEST',
        reason: `Pending SMC LONG CE limit cancelled — TP1 (${order.tp1}) reached without retest`,
      };
    }
  } else {
    if (
      state.currentPrice >= order.stopLoss ||
      (closed && (closed.close > order.fvgTop || closed.high > order.sweepExtreme))
    ) {
      return {
        action: 'CANCEL_INVALIDATED',
        reason: `Pending SMC SHORT CE limit invalidated (breached FVG top ${order.fvgTop} or sweep extreme ${order.sweepExtreme})`,
      };
    }
    if (state.currentPrice <= order.tp1 || (closed && closed.low <= order.tp1)) {
      return {
        action: 'CANCEL_MISSED_RETEST',
        reason: `Pending SMC SHORT CE limit cancelled — TP1 (${order.tp1}) reached without retest`,
      };
    }
  }

  return {
    action: 'KEEP',
    reason: 'Pending SMC 50% CE limit order remains valid',
  };
}


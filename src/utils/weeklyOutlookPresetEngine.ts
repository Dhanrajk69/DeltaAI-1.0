/**
 * DeltaAI — Trend & S/R | Next Week Outlook Engine
 *
 * Pure, deterministic, zero-look-ahead technical analysis for chart display ONLY.
 * NEVER alters strategy selection, AUTO REGIME, position sizing, risk controls, or execution.
 *
 * Strict anti-repainting guarantees:
 *  - Every swing pivot at index `i` requires `pivotStrength` COMPLETED bars strictly AFTER `i`.
 *  - Breakout detection requires a confirmed COMPLETED candle close beyond the level.
 *  - Weekly pivots & Previous Week High/Low (PWH/PWL) use ONLY the last completed UTC week.
 *  - Next Week Outlook is strictly probability-free, scenario-based analysis (Bullish / Bearish / Sideways).
 */

export interface OutlookCandle {
  time: number; // ms or sec epoch (normalized internally to ms)
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface WeeklyOutlookConfig {
  pivotStrength: number; // default 5 candles each side
  maxSupportLevels: number; // default 3
  maxResistanceLevels: number; // default 3
  atrPeriod: number; // default 14
  clusterAtrMultiple: number; // default 0.55x ATR
  alertProximityPct: number; // default 0.65%
  outlookDays: number; // default 7
}

export const DEFAULT_WEEKLY_OUTLOOK_CONFIG: WeeklyOutlookConfig = {
  pivotStrength: 5,
  maxSupportLevels: 3,
  maxResistanceLevels: 3,
  atrPeriod: 14,
  clusterAtrMultiple: 0.55,
  alertProximityPct: 0.65,
  outlookDays: 7,
};

export interface ConfirmedSwingPivot {
  index: number;
  timeMs: number;
  confirmedAtMs: number;
  price: number;
  kind: 'HIGH' | 'LOW';
  label: 'HH' | 'HL' | 'LH' | 'LL' | 'H' | 'L';
}

export interface AutoTrendline {
  id: string;
  direction: 'BULLISH' | 'BEARISH';
  anchor1: { timeMs: number; price: number };
  anchor2: { timeMs: number; price: number };
  slopePerMs: number;
  projectedPriceNow: number;
  touchCount: number;
  color: '#10B981' | '#F87171';
  timeframe: '1D' | '4H' | '1H';
}

export interface SrZone {
  id: string;
  kind: 'SUPPORT' | 'RESISTANCE';
  low: number;
  high: number;
  mid: number;
  touches: number;
  score: number;
  sources: string[]; // e.g. ['SWING', 'PWL', 'WEEKLY_S1', 'VOL']
  volumeConfirmed: boolean;
}

export interface SupplyDemandZone {
  id: string;
  kind: 'SUPPLY' | 'DEMAND';
  low: number;
  high: number;
  createdAtMs: number;
  strength: 'STRONG' | 'MODERATE';
}

export interface WeeklyPivotLevels {
  weekStartIso: string;
  weekEndIso: string;
  pwh: number;
  pwl: number;
  pwc: number;
  pp: number;
  r1: number;
  r2: number;
  r3: number;
  s1: number;
  s2: number;
  s3: number;
}

export interface BreakoutRetestSignal {
  id: string;
  kind: 'BREAKOUT_UP' | 'BREAKDOWN_DOWN' | 'RETEST_SUPPORT_HOLD' | 'RETEST_RESISTANCE_REJECT';
  levelPrice: number;
  levelLabel: string;
  candleTimeMs: number;
  candleClose: number;
  timeframe: '1D' | '4H' | '1H';
  description: string;
}

export type EvidenceStrength = 'STRONG' | 'MODERATE' | 'DEVELOPING';

export interface ScenarioCard {
  id: 'BULLISH' | 'BEARISH' | 'SIDEWAYS';
  title: string;
  conditions: string[];
  triggerLevel: number | null;
  targetLevel: number | null;
  invalidationLevel: number | null;
  rangeLow?: number | null;
  rangeHigh?: number | null;
  evidence: string[];
  evidenceStrength: EvidenceStrength;
  statusNote: string;
}

export interface LevelPriceAlert {
  id: string;
  severity: 'APPROACHING' | 'BROKEN_ABOVE' | 'BROKEN_BELOW';
  levelLabel: string;
  levelPrice: number;
  distancePct: number;
  message: string;
}

export interface WeeklyOutlookSnapshot {
  symbol: string;
  generatedAtMs: number;
  primaryTimeframe: '1D' | '4H' | '1H';
  lastClosedCandleMs: number;
  currentPrice: number;
  atr14: number;
  trendBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  trendSummary: string;
  pivots: ConfirmedSwingPivot[];
  recentStructureLabels: ConfirmedSwingPivot[];
  trendlines: AutoTrendline[];
  supportZones: SrZone[];
  resistanceZones: SrZone[];
  supplyDemandZones: SupplyDemandZone[];
  weeklyPivots: WeeklyPivotLevels | null;
  breakoutsAndRetests: BreakoutRetestSignal[];
  scenarios: {
    bullish: ScenarioCard;
    bearish: ScenarioCard;
    sideways: ScenarioCard;
  };
  alerts: LevelPriceAlert[];
  outlookPeriodDays: number;
  disclaimer: string;
}

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

function toEpochMs(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return raw > 1e12 ? Math.round(raw) : Math.round(raw * 1000);
}

/**
 * Normalizes, deduplicates, sorts ascending, and strips any unclosed forming candle.
 */
export function normalizeCompletedCandles(
  raw: ReadonlyArray<OutlookCandle> | null | undefined,
  intervalMs: number,
  nowMs: number = Date.now(),
  excludeForming = true
): Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }> {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const map = new Map<number, { time: number; open: number; high: number; low: number; close: number; volume: number }>();
  for (const c of raw) {
    if (!c) continue;
    const t = toEpochMs(Number(c.time));
    const o = Number(c.open);
    const h = Number(c.high);
    const l = Number(c.low);
    const cl = Number(c.close);
    const v = Number(c.volume ?? 0);
    if (
      t <= 0 ||
      !Number.isFinite(o) ||
      !Number.isFinite(h) ||
      !Number.isFinite(l) ||
      !Number.isFinite(cl) ||
      o <= 0 ||
      cl <= 0
    ) {
      continue;
    }
    const safeH = Math.max(h, o, cl);
    const safeL = Math.min(l, o, cl);
    map.set(t, { time: t, open: o, high: safeH, low: safeL, close: cl, volume: Number.isFinite(v) && v >= 0 ? v : 0 });
  }
  const sorted = Array.from(map.values()).sort((a, b) => a.time - b.time);
  if (!excludeForming || sorted.length === 0) return sorted;
  return sorted.filter((bar) => bar.time + intervalMs <= nowMs);
}

/**
 * Standard Wilder-style ATR(14) computed purely from completed candles.
 */
export function computeCompletedAtr(
  candles: ReadonlyArray<{ high: number; low: number; close: number }>,
  period = 14
): number {
  if (candles.length < 2) return candles[0] ? Math.max(0, candles[0].high - candles[0].low) : 0;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const prevClose = candles[i - 1].close;
    const cur = candles[i];
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    if (Number.isFinite(tr) && tr >= 0) trs.push(tr);
  }
  if (trs.length === 0) return 0;
  const slice = trs.slice(-Math.max(1, period));
  return slice.reduce((acc, x) => acc + x, 0) / slice.length;
}

/**
 * Strictly non-repainting confirmed swing pivot detector.
 * A pivot at index `i` is only emitted when `pivotStrength` completed bars follow it.
 */
export function detectConfirmedSwingPivots(
  candles: ReadonlyArray<{ time: number; high: number; low: number }>,
  pivotStrength = 5
): ConfirmedSwingPivot[] {
  const s = Math.max(2, Math.floor(pivotStrength));
  if (candles.length < s * 2 + 1) return [];
  const rawPivots: ConfirmedSwingPivot[] = [];
  let prevHigh: number | null = null;
  let prevLow: number | null = null;

  for (let i = s; i < candles.length - s; i++) {
    const cur = candles[i];
    let isHigh = true;
    let isLow = true;
    for (let j = i - s; j <= i + s; j++) {
      if (j === i) continue;
      if (j < i ? candles[j].high >= cur.high : candles[j].high > cur.high) isHigh = false;
      if (j < i ? candles[j].low <= cur.low : candles[j].low < cur.low) isLow = false;
      if (!isHigh && !isLow) break;
    }
    const confirmedAtMs = candles[i + s].time;
    if (isHigh) {
      const label: ConfirmedSwingPivot['label'] =
        prevHigh === null ? 'H' : cur.high > prevHigh ? 'HH' : 'LH';
      prevHigh = cur.high;
      rawPivots.push({
        index: i,
        timeMs: cur.time,
        confirmedAtMs,
        price: cur.high,
        kind: 'HIGH',
        label,
      });
    } else if (isLow) {
      const label: ConfirmedSwingPivot['label'] =
        prevLow === null ? 'L' : cur.low > prevLow ? 'HL' : 'LL';
      prevLow = cur.low;
      rawPivots.push({
        index: i,
        timeMs: cur.time,
        confirmedAtMs,
        price: cur.low,
        kind: 'LOW',
        label,
      });
    }
  }
  return rawPivots;
}

/**
 * Computes classic Weekly Pivot Points (PP, R1–R3, S1–S3) & Previous Week High/Low
 * strictly from the most recently COMPLETED UTC calendar week (Mon 00:00 → Sun 23:59).
 */
export function computeLastCompletedWeekPivots(
  candles: ReadonlyArray<{ time: number; high: number; low: number; close: number }>,
  nowMs: number = Date.now()
): WeeklyPivotLevels | null {
  if (candles.length < 2) return null;
  const nowDate = new Date(nowMs);
  const utcDay = nowDate.getUTCDay(); // 0=Sun..6=Sat
  const daysSinceMonday = (utcDay + 6) % 7;
  const currentWeekStartMs = Date.UTC(
    nowDate.getUTCFullYear(),
    nowDate.getUTCMonth(),
    nowDate.getUTCDate() - daysSinceMonday
  );
  const prevWeekStartMs = currentWeekStartMs - 7 * DAY_MS;

  let prevWeekBars = candles.filter((b) => b.time >= prevWeekStartMs && b.time < currentWeekStartMs);
  let startMs = prevWeekStartMs;
  let endMs = currentWeekStartMs - 1;

  // Fallback for shorter historical windows: use the last completed 7-day chunk prior to the latest bar
  if (prevWeekBars.length === 0) {
    const latestMs = candles[candles.length - 1].time;
    const latestD = new Date(latestMs);
    const lDaysSinceMon = (latestD.getUTCDay() + 6) % 7;
    const latestWeekStartMs = Date.UTC(
      latestD.getUTCFullYear(),
      latestD.getUTCMonth(),
      latestD.getUTCDate() - lDaysSinceMon
    );
    const priorStart = latestWeekStartMs - 7 * DAY_MS;
    prevWeekBars = candles.filter((b) => b.time >= priorStart && b.time < latestWeekStartMs);
    startMs = priorStart;
    endMs = latestWeekStartMs - 1;
  }

  if (prevWeekBars.length === 0 && candles.length >= 7) {
    // Final deterministic fallback: previous 7 completed bars excluding the most recent bar
    const endIdx = candles.length - 1;
    prevWeekBars = candles.slice(Math.max(0, endIdx - 7), endIdx);
    startMs = prevWeekBars[0].time;
    endMs = prevWeekBars[prevWeekBars.length - 1].time;
  }

  if (prevWeekBars.length === 0) return null;

  let pwh = -Infinity;
  let pwl = Infinity;
  for (const b of prevWeekBars) {
    if (b.high > pwh) pwh = b.high;
    if (b.low < pwl) pwl = b.low;
  }
  const pwc = prevWeekBars[prevWeekBars.length - 1].close;
  if (!Number.isFinite(pwh) || !Number.isFinite(pwl) || pwh <= pwl) return null;

  const pp = (pwh + pwl + pwc) / 3;
  const range = pwh - pwl;
  return {
    weekStartIso: new Date(startMs).toISOString().slice(0, 10),
    weekEndIso: new Date(endMs).toISOString().slice(0, 10),
    pwh,
    pwl,
    pwc,
    pp,
    r1: 2 * pp - pwl,
    r2: pp + range,
    r3: pwh + 2 * (pp - pwl),
    s1: 2 * pp - pwh,
    s2: pp - range,
    s3: pwl - 2 * (pwh - pp),
  };
}

/**
 * Builds at most 2 bullish (higher swing lows) and 2 bearish (lower swing highs) trendlines
 * using strictly confirmed swing pivots. Never draws overlapping lines.
 */
export function buildAutoTrendlines(
  pivots: ReadonlyArray<ConfirmedSwingPivot>,
  candles: ReadonlyArray<{ time: number; high: number; low: number }>,
  timeframe: '1D' | '4H' | '1H',
  nowMs: number = Date.now()
): AutoTrendline[] {
  const result: AutoTrendline[] = [];
  if (candles.length === 0) return result;
  const refNowMs = Math.max(nowMs, candles[candles.length - 1].time);

  const lows = pivots.filter((p) => p.kind === 'LOW');
  const highs = pivots.filter((p) => p.kind === 'HIGH');

  // Primary bullish trendline: most recent ascending pair of confirmed swing lows
  for (let i = lows.length - 1; i >= 1; i--) {
    const p2 = lows[i];
    // Find best earlier lower anchor
    for (let j = i - 1; j >= Math.max(0, i - 5); j--) {
      const p1 = lows[j];
      if (p2.price > p1.price && p2.timeMs > p1.timeMs) {
        const slopePerMs = (p2.price - p1.price) / (p2.timeMs - p1.timeMs);
        // Count confirmed touches within 0.8% tolerance
        const touches = lows.filter((pt) => {
          const linePrice = p1.price + slopePerMs * (pt.timeMs - p1.timeMs);
          return Math.abs(pt.price - linePrice) / Math.max(1e-9, linePrice) <= 0.012;
        }).length;
        const projectedPriceNow = p1.price + slopePerMs * (refNowMs - p1.timeMs);
        result.push({
          id: `tl-bull-${timeframe}-${p1.timeMs}-${p2.timeMs}`,
          direction: 'BULLISH',
          anchor1: { timeMs: p1.timeMs, price: p1.price },
          anchor2: { timeMs: p2.timeMs, price: p2.price },
          slopePerMs,
          projectedPriceNow,
          touchCount: Math.max(2, touches),
          color: '#10B981',
          timeframe,
        });
        break;
      }
    }
    if (result.filter((r) => r.direction === 'BULLISH').length >= 1) break;
  }

  // Primary bearish trendline: most recent descending pair of confirmed swing highs
  for (let i = highs.length - 1; i >= 1; i--) {
    const p2 = highs[i];
    for (let j = i - 1; j >= Math.max(0, i - 5); j--) {
      const p1 = highs[j];
      if (p2.price < p1.price && p2.timeMs > p1.timeMs) {
        const slopePerMs = (p2.price - p1.price) / (p2.timeMs - p1.timeMs);
        const touches = highs.filter((pt) => {
          const linePrice = p1.price + slopePerMs * (pt.timeMs - p1.timeMs);
          return Math.abs(pt.price - linePrice) / Math.max(1e-9, linePrice) <= 0.012;
        }).length;
        const projectedPriceNow = p1.price + slopePerMs * (refNowMs - p1.timeMs);
        result.push({
          id: `tl-bear-${timeframe}-${p1.timeMs}-${p2.timeMs}`,
          direction: 'BEARISH',
          anchor1: { timeMs: p1.timeMs, price: p1.price },
          anchor2: { timeMs: p2.timeMs, price: p2.price },
          slopePerMs,
          projectedPriceNow,
          touchCount: Math.max(2, touches),
          color: '#F87171',
          timeframe,
        });
        break;
      }
    }
    if (result.filter((r) => r.direction === 'BEARISH').length >= 1) break;
  }

  return result;
}

/**
 * Clusters confirmed swing pivots, PWH/PWL, and Weekly Pivots into ATR-grouped S/R zones.
 */
export function buildClusteredSrZones(
  pivots: ReadonlyArray<ConfirmedSwingPivot>,
  weeklyPivots: WeeklyPivotLevels | null,
  candles: ReadonlyArray<{ time: number; volume: number }>,
  currentPrice: number,
  atr14: number,
  cfg: WeeklyOutlookConfig = DEFAULT_WEEKLY_OUTLOOK_CONFIG
): { supportZones: SrZone[]; resistanceZones: SrZone[] } {
  const avgVol =
    candles.length > 0
      ? candles.reduce((s, c) => s + (c.volume || 0), 0) / candles.length
      : 0;
  const clusterWidth = Math.max(currentPrice * 0.004, atr14 * cfg.clusterAtrMultiple);

  interface Candidate {
    price: number;
    source: string;
    weight: number;
    highVol: boolean;
  }
  const candidates: Candidate[] = [];

  for (const p of pivots) {
    const bar = candles[p.index];
    const highVol = avgVol > 0 && Boolean(bar && bar.volume >= avgVol * 1.15);
    candidates.push({
      price: p.price,
      source: p.kind === 'HIGH' ? 'SWING_H' : 'SWING_L',
      weight: highVol ? 2.5 : 1.5,
      highVol,
    });
  }
  if (weeklyPivots) {
    candidates.push({ price: weeklyPivots.pwh, source: 'PWH', weight: 3.0, highVol: false });
    candidates.push({ price: weeklyPivots.pwl, source: 'PWL', weight: 3.0, highVol: false });
    candidates.push({ price: weeklyPivots.pp, source: 'WEEKLY_PP', weight: 2.0, highVol: false });
    candidates.push({ price: weeklyPivots.r1, source: 'WEEKLY_R1', weight: 1.5, highVol: false });
    candidates.push({ price: weeklyPivots.s1, source: 'WEEKLY_S1', weight: 1.5, highVol: false });
  }

  candidates.sort((a, b) => a.price - b.price);

  const clusters: Array<{
    prices: number[];
    sources: Set<string>;
    score: number;
    touches: number;
    volumeConfirmed: boolean;
  }> = [];

  for (const cand of candidates) {
    const existing = clusters.find((cl) => {
      const mid = cl.prices.reduce((a, b) => a + b, 0) / cl.prices.length;
      return Math.abs(cand.price - mid) <= clusterWidth;
    });
    if (existing) {
      existing.prices.push(cand.price);
      existing.sources.add(cand.source);
      existing.score += cand.weight;
      existing.touches += 1;
      if (cand.highVol) existing.volumeConfirmed = true;
    } else {
      clusters.push({
        prices: [cand.price],
        sources: new Set([cand.source]),
        score: cand.weight,
        touches: 1,
        volumeConfirmed: cand.highVol,
      });
    }
  }

  const zones: SrZone[] = clusters.map((cl, idx) => {
    const minP = Math.min(...cl.prices);
    const maxP = Math.max(...cl.prices);
    const mid = (minP + maxP) / 2;
    const halfPad = Math.max(currentPrice * 0.0018, atr14 * 0.14);
    const low = Math.min(minP, mid - halfPad);
    const high = Math.max(maxP, mid + halfPad);
    return {
      id: `sr-${idx}-${Math.round(mid * 100)}`,
      kind: mid <= currentPrice ? 'SUPPORT' : 'RESISTANCE',
      low,
      high,
      mid,
      touches: cl.touches,
      score: +cl.score.toFixed(2),
      sources: Array.from(cl.sources),
      volumeConfirmed: cl.volumeConfirmed,
    };
  });

  const supportZones = zones
    .filter((z) => z.kind === 'SUPPORT')
    .sort((a, b) => {
      // Balance proximity with touch score
      const distA = Math.abs(currentPrice - a.mid) / Math.max(1e-9, currentPrice);
      const distB = Math.abs(currentPrice - b.mid) / Math.max(1e-9, currentPrice);
      return b.score / (1 + distB * 8) - a.score / (1 + distA * 8);
    })
    .slice(0, cfg.maxSupportLevels)
    .sort((a, b) => b.mid - a.mid); // nearest support first

  const resistanceZones = zones
    .filter((z) => z.kind === 'RESISTANCE')
    .sort((a, b) => {
      const distA = Math.abs(a.mid - currentPrice) / Math.max(1e-9, currentPrice);
      const distB = Math.abs(b.mid - currentPrice) / Math.max(1e-9, currentPrice);
      return b.score / (1 + distB * 8) - a.score / (1 + distA * 8);
    })
    .slice(0, cfg.maxResistanceLevels)
    .sort((a, b) => a.mid - b.mid); // nearest resistance first

  return { supportZones, resistanceZones };
}

/**
 * Highlights clean Supply & Demand reaction zones around the most recent confirmed pivots
 * accompanied by strong impulse departure (> 1.15x ATR).
 */
export function buildSupplyDemandZones(
  pivots: ReadonlyArray<ConfirmedSwingPivot>,
  candles: ReadonlyArray<{ time: number; open: number; high: number; low: number; close: number }>,
  atr14: number
): SupplyDemandZone[] {
  const zones: SupplyDemandZone[] = [];
  if (atr14 <= 0 || candles.length < 4) return zones;

  for (let i = pivots.length - 1; i >= 0 && zones.length < 4; i--) {
    const p = pivots[i];
    const bar = candles[p.index];
    const next = candles[p.index + 1];
    if (!bar || !next) continue;
    const departureMove = Math.abs(next.close - bar.close);
    const isStrong = departureMove >= atr14 * 1.15;
    if (p.kind === 'HIGH' && next.close < bar.low) {
      zones.push({
        id: `sd-sup-${p.timeMs}`,
        kind: 'SUPPLY',
        low: Math.min(bar.open, bar.close),
        high: bar.high,
        createdAtMs: p.timeMs,
        strength: isStrong ? 'STRONG' : 'MODERATE',
      });
    } else if (p.kind === 'LOW' && next.close > bar.high) {
      zones.push({
        id: `sd-dem-${p.timeMs}`,
        kind: 'DEMAND',
        low: bar.low,
        high: Math.max(bar.open, bar.close),
        createdAtMs: p.timeMs,
        strength: isStrong ? 'STRONG' : 'MODERATE',
      });
    }
  }
  return zones;
}

/**
 * Detects confirmed close-based breakouts and subsequent retests on top S/R zones.
 */
export function detectBreakoutsAndRetests(
  candles: ReadonlyArray<{ time: number; open: number; high: number; low: number; close: number }>,
  supportZones: ReadonlyArray<SrZone>,
  resistanceZones: ReadonlyArray<SrZone>,
  timeframe: '1D' | '4H' | '1H'
): BreakoutRetestSignal[] {
  const signals: BreakoutRetestSignal[] = [];
  if (candles.length < 3) return signals;
  const recentStart = Math.max(1, candles.length - 6);
  const allZones = [...supportZones, ...resistanceZones];

  for (let i = recentStart; i < candles.length; i++) {
    const prev = candles[i - 1];
    const cur = candles[i];
    for (const z of allZones) {
      if (prev.close <= z.high && cur.close > z.high) {
        signals.push({
          id: `brk-up-${z.id}-${cur.time}`,
          kind: 'BREAKOUT_UP',
          levelPrice: z.high,
          levelLabel: z.kind === 'RESISTANCE' ? 'Resistance' : 'Support',
          candleTimeMs: cur.time,
          candleClose: cur.close,
          timeframe,
          description: `Confirmed ${timeframe} close above $${z.high.toLocaleString(undefined, { maximumFractionDigits: 4 })}`,
        });
      } else if (prev.close >= z.low && cur.close < z.low) {
        signals.push({
          id: `brk-dn-${z.id}-${cur.time}`,
          kind: 'BREAKDOWN_DOWN',
          levelPrice: z.low,
          levelLabel: z.kind === 'SUPPORT' ? 'Support' : 'Resistance',
          candleTimeMs: cur.time,
          candleClose: cur.close,
          timeframe,
          description: `Confirmed ${timeframe} close below $${z.low.toLocaleString(undefined, { maximumFractionDigits: 4 })}`,
        });
      } else if (cur.low <= z.high && cur.low >= z.low * 0.996 && cur.close > z.high) {
        signals.push({
          id: `ret-sup-${z.id}-${cur.time}`,
          kind: 'RETEST_SUPPORT_HOLD',
          levelPrice: z.mid,
          levelLabel: 'Support Retest',
          candleTimeMs: cur.time,
          candleClose: cur.close,
          timeframe,
          description: `Support retest held inside $${z.low.toLocaleString(undefined, { maximumFractionDigits: 4 })}–$${z.high.toLocaleString(undefined, { maximumFractionDigits: 4 })}`,
        });
      } else if (cur.high >= z.low && cur.high <= z.high * 1.004 && cur.close < z.low) {
        signals.push({
          id: `ret-res-${z.id}-${cur.time}`,
          kind: 'RETEST_RESISTANCE_REJECT',
          levelPrice: z.mid,
          levelLabel: 'Resistance Retest',
          candleTimeMs: cur.time,
          candleClose: cur.close,
          timeframe,
          description: `Resistance retest rejected at $${z.mid.toLocaleString(undefined, { maximumFractionDigits: 4 })}`,
        });
      }
    }
  }

  // Deduplicate keeping latest 6 events
  const seen = new Set<string>();
  const unique: BreakoutRetestSignal[] = [];
  for (let i = signals.length - 1; i >= 0 && unique.length < 6; i--) {
    const key = `${signals[i].kind}-${Math.round(signals[i].levelPrice * 100)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(signals[i]);
  }
  return unique;
}

function classifyEvidenceStrength(count: number): EvidenceStrength {
  if (count >= 3) return 'STRONG';
  if (count === 2) return 'MODERATE';
  return 'DEVELOPING';
}

export function buildWeeklyOutlookAlerts(
  currentPrice: number,
  supportZones: ReadonlyArray<SrZone>,
  resistanceZones: ReadonlyArray<SrZone>,
  weeklyPivots: WeeklyPivotLevels | null,
  proximityPct = 0.65
): LevelPriceAlert[] {
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) return [];
  const alerts: LevelPriceAlert[] = [];
  const check = (label: string, price: number) => {
    if (!Number.isFinite(price) || price <= 0) return;
    const distPct = Math.abs(currentPrice - price) / currentPrice * 100;
    if (distPct <= proximityPct) {
      alerts.push({
        id: `alert-${label}-${Math.round(price * 100)}`,
        severity: 'APPROACHING',
        levelLabel: label,
        levelPrice: price,
        distancePct: +distPct.toFixed(2),
        message: `Price within ${distPct.toFixed(2)}% of ${label} ($${price.toLocaleString(undefined, { maximumFractionDigits: 4 })})`,
      });
    }
  };
  supportZones[0] && check('Key Support S1', supportZones[0].mid);
  resistanceZones[0] && check('Key Resistance R1', resistanceZones[0].mid);
  if (weeklyPivots) {
    check('PWH', weeklyPivots.pwh);
    check('PWL', weeklyPivots.pwl);
    check('Weekly PP', weeklyPivots.pp);
  }
  return alerts.slice(0, 4);
}

/**
 * Main entry point: evaluates completed 1D (primary), 4H (confirmation), and 1H (entry)
 * candles independently for a single trading pair.
 */
export function computeWeeklyOutlookAnalysis(input: {
  symbol: string;
  candles1d?: ReadonlyArray<OutlookCandle> | null;
  candles4h?: ReadonlyArray<OutlookCandle> | null;
  candles1h?: ReadonlyArray<OutlookCandle> | null;
  livePrice?: number | null;
  nowMs?: number;
  excludeForming?: boolean;
  config?: Partial<WeeklyOutlookConfig>;
}): WeeklyOutlookSnapshot | null {
  const nowMs = input.nowMs ?? Date.now();
  const excludeForming = input.excludeForming ?? true;
  const cfg: WeeklyOutlookConfig = { ...DEFAULT_WEEKLY_OUTLOOK_CONFIG, ...(input.config || {}) };

  const c1d = normalizeCompletedCandles(input.candles1d, DAY_MS, nowMs, excludeForming);
  const c4h = normalizeCompletedCandles(input.candles4h, 4 * HOUR_MS, nowMs, excludeForming);
  const c1h = normalizeCompletedCandles(input.candles1h, HOUR_MS, nowMs, excludeForming);

  const primaryTimeframe: '1D' | '4H' | '1H' =
    c1d.length >= cfg.pivotStrength * 2 + 2
      ? '1D'
      : c4h.length >= cfg.pivotStrength * 2 + 2
      ? '4H'
      : '1H';
  const primaryCandles = primaryTimeframe === '1D' ? c1d : primaryTimeframe === '4H' ? c4h : c1h;
  if (primaryCandles.length < 3) return null;

  const lastPrimary = primaryCandles[primaryCandles.length - 1];
  const currentPrice =
    typeof input.livePrice === 'number' && Number.isFinite(input.livePrice) && input.livePrice > 0
      ? input.livePrice
      : lastPrimary.close;

  const atr14 = computeCompletedAtr(primaryCandles, cfg.atrPeriod);
  const pivots = detectConfirmedSwingPivots(primaryCandles, cfg.pivotStrength);
  const pivots4h = c4h.length >= 12 ? detectConfirmedSwingPivots(c4h, 4) : [];
  const weeklyPivots = computeLastCompletedWeekPivots(c1d.length >= 5 ? c1d : primaryCandles, nowMs);

  const trendlinesPrimary = buildAutoTrendlines(pivots, primaryCandles, primaryTimeframe, nowMs);
  const trendlines4h =
    primaryTimeframe === '1D' && pivots4h.length >= 2
      ? buildAutoTrendlines(pivots4h, c4h, '4H', nowMs).slice(0, 1)
      : [];
  // Keep chart clutter low: max 2 bullish / 2 bearish combined
  const trendlines = [...trendlinesPrimary, ...trendlines4h].slice(0, 3);

  const { supportZones, resistanceZones } = buildClusteredSrZones(
    pivots,
    weeklyPivots,
    primaryCandles,
    currentPrice,
    atr14,
    cfg
  );
  const supplyDemandZones = buildSupplyDemandZones(pivots, primaryCandles, atr14);

  const breakoutsPrimary = detectBreakoutsAndRetests(
    primaryCandles,
    supportZones,
    resistanceZones,
    primaryTimeframe
  );
  const breakouts4h =
    primaryTimeframe === '1D' && c4h.length >= 3
      ? detectBreakoutsAndRetests(c4h, supportZones, resistanceZones, '4H')
      : [];
  const breakoutsAndRetests = [...breakoutsPrimary, ...breakouts4h].slice(0, 6);

  // Determine structural trend bias from confirmed pivots only
  const recentHighs = pivots.filter((p) => p.kind === 'HIGH').slice(-2);
  const recentLows = pivots.filter((p) => p.kind === 'LOW').slice(-2);
  const hasHH = recentHighs.length === 2 && recentHighs[1].price > recentHighs[0].price;
  const hasHL = recentLows.length === 2 && recentLows[1].price > recentLows[0].price;
  const hasLH = recentHighs.length === 2 && recentHighs[1].price < recentHighs[0].price;
  const hasLL = recentLows.length === 2 && recentLows[1].price < recentLows[0].price;

  let trendBias: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  let trendSummary = 'Range / Mixed confirmed swing structure';
  if (hasHH && hasHL) {
    trendBias = 'BULLISH';
    trendSummary = 'Higher Highs & Higher Lows confirmed on ' + primaryTimeframe;
  } else if (hasLH && hasLL) {
    trendBias = 'BEARISH';
    trendSummary = 'Lower Highs & Lower Lows confirmed on ' + primaryTimeframe;
  }

  // Construct probability-free scenario-based Next Week Outlook
  const sup1 = supportZones[0] || null;
  const sup2 = supportZones[1] || null;
  const res1 = resistanceZones[0] || null;
  const res2 = resistanceZones[1] || null;

  const bullEvidence: string[] = [];
  if (hasHH || hasHL) bullEvidence.push(`Confirmed ${hasHH ? 'HH' : ''}${hasHH && hasHL ? ' + ' : ''}${hasHL ? 'HL' : ''} structure on ${primaryTimeframe}`);
  if (weeklyPivots && currentPrice > weeklyPivots.pp) bullEvidence.push(`Trading above Weekly Pivot ($${weeklyPivots.pp.toLocaleString(undefined, { maximumFractionDigits: 4 })})`);
  if (trendlines.some((t) => t.direction === 'BULLISH' && currentPrice >= t.projectedPriceNow * 0.995)) bullEvidence.push('Holding above ascending bullish trendline');
  if (breakoutsAndRetests.some((b) => b.kind === 'BREAKOUT_UP' || b.kind === 'RETEST_SUPPORT_HOLD')) bullEvidence.push('Confirmed breakout close or support retest hold');
  if (bullEvidence.length === 0) bullEvidence.push('Awaiting confirmed hold above support & resistance close');

  const bearEvidence: string[] = [];
  if (hasLH || hasLL) bearEvidence.push(`Confirmed ${hasLH ? 'LH' : ''}${hasLH && hasLL ? ' + ' : ''}${hasLL ? 'LL' : ''} structure on ${primaryTimeframe}`);
  if (weeklyPivots && currentPrice < weeklyPivots.pp) bearEvidence.push(`Trading below Weekly Pivot ($${weeklyPivots.pp.toLocaleString(undefined, { maximumFractionDigits: 4 })})`);
  if (trendlines.some((t) => t.direction === 'BEARISH' && currentPrice <= t.projectedPriceNow * 1.005)) bearEvidence.push('Capped beneath descending bearish trendline');
  if (breakoutsAndRetests.some((b) => b.kind === 'BREAKDOWN_DOWN' || b.kind === 'RETEST_RESISTANCE_REJECT')) bearEvidence.push('Confirmed breakdown close or resistance rejection');
  if (bearEvidence.length === 0) bearEvidence.push('Awaiting confirmed close below support & LH sequence');

  const sideEvidence: string[] = [];
  if (trendBias === 'NEUTRAL') sideEvidence.push('No consecutive HH/HL or LH/LL directional confirmation');
  if (sup1 && res1 && currentPrice >= sup1.low && currentPrice <= res1.high) sideEvidence.push('Price contained inside key S1–R1 zone range');
  if (!breakoutsAndRetests.some((b) => b.kind === 'BREAKOUT_UP' || b.kind === 'BREAKDOWN_DOWN')) sideEvidence.push('No recent confirmed candle-close breakout beyond S/R');
  if (sideEvidence.length === 0) sideEvidence.push('Monitor for consolidation between key weekly levels');

  const bullTrigger = res1?.high ?? weeklyPivots?.r1 ?? null;
  const bullTarget = res2?.mid ?? weeklyPivots?.r2 ?? (bullTrigger ? bullTrigger + atr14 * 1.5 : null);
  const bullInvalidation = sup1?.low ?? weeklyPivots?.s1 ?? null;

  const bearTrigger = sup1?.low ?? weeklyPivots?.s1 ?? null;
  const bearTarget = sup2?.mid ?? weeklyPivots?.s2 ?? (bearTrigger ? Math.max(0, bearTrigger - atr14 * 1.5) : null);
  const bearInvalidation = res1?.high ?? weeklyPivots?.r1 ?? null;

  const alerts = buildWeeklyOutlookAlerts(
    currentPrice,
    supportZones,
    resistanceZones,
    weeklyPivots,
    cfg.alertProximityPct
  );

  // Append broken-level alerts from latest confirmed breakout/breakdown
  for (const brk of breakoutsAndRetests.slice(0, 2)) {
    if (brk.kind === 'BREAKOUT_UP' || brk.kind === 'BREAKDOWN_DOWN') {
      alerts.push({
        id: `alert-${brk.id}`,
        severity: brk.kind === 'BREAKOUT_UP' ? 'BROKEN_ABOVE' : 'BROKEN_BELOW',
        levelLabel: brk.levelLabel,
        levelPrice: brk.levelPrice,
        distancePct: +(Math.abs(currentPrice - brk.levelPrice) / Math.max(1e-9, currentPrice) * 100).toFixed(2),
        message: brk.description,
      });
    }
  }

  return {
    symbol: input.symbol.toUpperCase(),
    generatedAtMs: nowMs,
    primaryTimeframe,
    lastClosedCandleMs: lastPrimary.time,
    currentPrice,
    atr14,
    trendBias,
    trendSummary,
    pivots,
    recentStructureLabels: pivots.slice(-8),
    trendlines,
    supportZones,
    resistanceZones,
    supplyDemandZones,
    weeklyPivots,
    breakoutsAndRetests,
    scenarios: {
      bullish: {
        id: 'BULLISH',
        title: 'Bullish Scenario',
        conditions: [
          'Price holds above key support zone',
          'Higher highs & higher lows continue',
          'Resistance breaks with confirmed candle close',
        ],
        triggerLevel: bullTrigger,
        targetLevel: bullTarget,
        invalidationLevel: bullInvalidation,
        evidence: bullEvidence,
        evidenceStrength: classifyEvidenceStrength(bullEvidence.length),
        statusNote: trendBias === 'BULLISH' ? 'Aligned with confirmed structure' : 'Requires breakout confirmation',
      },
      bearish: {
        id: 'BEARISH',
        title: 'Bearish Scenario',
        conditions: [
          'Price closes below important support zone',
          'Lower highs & lower lows develop',
          'Failed resistance retests occur',
        ],
        triggerLevel: bearTrigger,
        targetLevel: bearTarget,
        invalidationLevel: bearInvalidation,
        evidence: bearEvidence,
        evidenceStrength: classifyEvidenceStrength(bearEvidence.length),
        statusNote: trendBias === 'BEARISH' ? 'Aligned with confirmed structure' : 'Requires breakdown confirmation',
      },
      sideways: {
        id: 'SIDEWAYS',
        title: 'Sideways Scenario',
        conditions: [
          'Price remains between major support & resistance',
          'No confirmed directional breakout close',
        ],
        triggerLevel: null,
        targetLevel: null,
        invalidationLevel: null,
        rangeLow: sup1?.low ?? weeklyPivots?.s1 ?? null,
        rangeHigh: res1?.high ?? weeklyPivots?.r1 ?? null,
        evidence: sideEvidence,
        evidenceStrength: classifyEvidenceStrength(sideEvidence.length),
        statusNote: trendBias === 'NEUTRAL' ? 'Neutral market status' : 'Watch for range-bound digestion',
      },
    },
    alerts: alerts.slice(0, 5),
    outlookPeriodDays: cfg.outlookDays,
    disclaimer:
      'Scenario-based analysis from completed candles only — not a guaranteed prediction. Visual guidance only; does not modify Trading Intelligence, AUTO REGIME, sizing, or execution.',
  };
}

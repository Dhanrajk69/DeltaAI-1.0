import type { Candle } from '../types';

export interface HistoryDepthConfig {
  historyRes: string;
  chartRes: string;
  candleSec: number;
  targetDays: number;
  chunkBars: number;
  targetBars: number;
  maxChunks: number;
}

export const DEFAULT_MAX_LIVE_HISTORY_BARS = 12_000;

/**
 * Target historical depth and chunk sizing per timeframe for Delta Exchange India
 * `GET /v2/history/candles` pagination.
 *
 * - 1m: 2 days (~2,880 candles)
 * - 5m: 7 days (~2,016 candles)
 * - 15m: 14 days (~1,344 candles)
 * - 1h: 45 days (~1,080 candles)
 * - 4h: 90 days (~540 candles)
 */
export function getHistoryDepthConfig(timeframe: string): HistoryDepthConfig {
  const lower = String(timeframe || '5m').trim().toLowerCase();
  if (lower === '1m' || lower === '1') {
    return { historyRes: '1m', chartRes: '1', candleSec: 60, targetDays: 2, chunkBars: 1500, targetBars: 2880, maxChunks: 4 };
  }
  if (lower === '3m' || lower === '3') {
    return { historyRes: '3m', chartRes: '3', candleSec: 180, targetDays: 4, chunkBars: 1500, targetBars: 1920, maxChunks: 3 };
  }
  if (lower === '5m' || lower === '5') {
    return { historyRes: '5m', chartRes: '5', candleSec: 300, targetDays: 7, chunkBars: 1500, targetBars: 2016, maxChunks: 3 };
  }
  if (lower === '15m' || lower === '15') {
    return { historyRes: '15m', chartRes: '15', candleSec: 900, targetDays: 14, chunkBars: 1500, targetBars: 1344, maxChunks: 3 };
  }
  if (lower === '30m' || lower === '30') {
    return { historyRes: '30m', chartRes: '30', candleSec: 1800, targetDays: 21, chunkBars: 1500, targetBars: 1008, maxChunks: 2 };
  }
  if (lower === '1h' || lower === '60') {
    return { historyRes: '1h', chartRes: '60', candleSec: 3600, targetDays: 45, chunkBars: 1500, targetBars: 1080, maxChunks: 2 };
  }
  if (lower === '2h' || lower === '120') {
    return { historyRes: '2h', chartRes: '120', candleSec: 7200, targetDays: 60, chunkBars: 1000, targetBars: 720, maxChunks: 2 };
  }
  if (lower === '4h' || lower === '240') {
    return { historyRes: '4h', chartRes: '240', candleSec: 14400, targetDays: 90, chunkBars: 1000, targetBars: 540, maxChunks: 2 };
  }
  if (lower === '1d' || lower === 'd') {
    return { historyRes: '1d', chartRes: 'D', candleSec: 86400, targetDays: 180, chunkBars: 500, targetBars: 180, maxChunks: 2 };
  }
  return { historyRes: '5m', chartRes: '5', candleSec: 300, targetDays: 7, chunkBars: 1500, targetBars: 2016, maxChunks: 3 };
}

/**
 * Normalizes raw Delta Exchange candle rows into clean millisecond OHLCV candles,
 * deduplicated by timestamp and sorted strictly ascending (oldest -> newest).
 */
export function normalizeCandleRows(rows: readonly any[]): Candle[] {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const mapped: Candle[] = [];
  for (let i = 0; i < rows.length; i++) {
    const c = rows[i];
    if (!c) continue;
    const rawT = Number(c.time ?? c.t ?? c.timestamp ?? 0);
    if (!Number.isFinite(rawT) || rawT <= 0) continue;
    const timeMs = rawT < 1e11 ? Math.round(rawT * 1000) : Math.round(rawT);
    const open = Number(c.open ?? c.o ?? 0);
    const high = Number(c.high ?? c.h ?? 0);
    const low = Number(c.low ?? c.l ?? 0);
    const close = Number(c.close ?? c.c ?? 0);
    const volume = Number(c.volume ?? c.v ?? 0);
    if (!Number.isFinite(close) || close <= 0) continue;
    mapped.push({
      time: timeMs,
      open: Number.isFinite(open) && open > 0 ? open : close,
      high: Number.isFinite(high) && high > 0 ? Math.max(high, close) : close,
      low: Number.isFinite(low) && low > 0 ? Math.min(low, close) : close,
      close,
      volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
    });
  }
  return dedupeAndSortCandles(mapped);
}

/**
 * Deduplicates candles by timestamp (later entry wins) and sorts ascending (oldest -> newest).
 */
export function dedupeAndSortCandles<T extends { time: number }>(candles: readonly T[]): T[] {
  if (!Array.isArray(candles) || candles.length === 0) return [];
  const byTime = new Map<number, T>();
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (!c || !Number.isFinite(c.time) || c.time <= 0) continue;
    byTime.set(Math.round(c.time), c);
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

/**
 * Computes the next backward `[startSec, endSec]` Unix-second window strictly
 * before `earliestTimeMs` (`end = earliestFetchedTimestamp - 1`).
 */
export function computeBackwardChunkWindow(
  earliestTimeMs: number,
  candleSec: number,
  chunkBars: number
): { startSec: number; endSec: number } {
  const safeCandleSec = Math.max(60, Math.floor(candleSec));
  const safeBars = Math.max(10, Math.min(2000, Math.floor(chunkBars)));
  const earliestSec = Math.floor((earliestTimeMs > 1e11 ? earliestTimeMs : earliestTimeMs * 1000) / 1000);
  const endSec = Math.max(0, earliestSec - 1);
  const startSec = Math.max(0, endSec - safeCandleSec * safeBars + safeCandleSec);
  return { startSec, endSec };
}

/**
 * Prepends an older historical chunk onto existing candles while keeping existing
 * live/tail candles authoritative (never overwriting newer bars).
 */
export function prependOlderCandles<T extends { time: number }>(
  existing: readonly T[],
  olderChunk: readonly T[]
): { merged: T[]; addedCount: number } {
  if (!Array.isArray(olderChunk) || olderChunk.length === 0) {
    return { merged: existing.slice(), addedCount: 0 };
  }
  if (!Array.isArray(existing) || existing.length === 0) {
    const sorted = dedupeAndSortCandles(olderChunk);
    return { merged: sorted, addedCount: sorted.length };
  }
  const byTime = new Map<number, T>();
  for (let i = 0; i < olderChunk.length; i++) {
    const c = olderChunk[i];
    if (c && Number.isFinite(c.time) && c.time > 0) {
      byTime.set(Math.round(c.time), c);
    }
  }
  for (let i = 0; i < existing.length; i++) {
    const c = existing[i];
    if (c && Number.isFinite(c.time) && c.time > 0) {
      // Existing bars win on timestamp collisions so live tail ticks are preserved
      byTime.set(Math.round(c.time), c);
    }
  }
  const merged = Array.from(byTime.values()).sort((a, b) => a.time - b.time);
  return {
    merged,
    addedCount: Math.max(0, merged.length - existing.length),
  };
}

export const MAX_CANDLE_TICK_DEVIATION_RATIO = 0.02;
export const CANDLE_CACHE_RESET_EVENT = 'delta:clear-candle-cache';

export function triggerGlobalCandleCacheReset(reason = 'manual-sync'): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent(CANDLE_CACHE_RESET_EVENT, {
      detail: { reason, timestamp: Date.now() },
    })
  );
}

/**
 * Checks if a cached candle series is stale (> 2x timeframe interval behind `nowMs`)
 * or mismatched (> 2% gap between `livePrice` and the last candle close).
 */
export function isCandleSeriesStaleOrMismatched(
  candles: readonly { time: number; close: number }[] | null | undefined,
  livePrice: number,
  intervalMs: number,
  nowMs: number = Date.now()
): boolean {
  if (!Array.isArray(candles) || candles.length === 0) return true;
  const last = candles[candles.length - 1];
  if (!last || !Number.isFinite(last.close) || last.close <= 0) return true;

  if (Number.isFinite(livePrice) && livePrice > 0) {
    const gapRatio = Math.abs(livePrice - last.close) / livePrice;
    if (gapRatio > MAX_CANDLE_TICK_DEVIATION_RATIO) {
      return true;
    }
  }

  const safeInterval = Math.max(1000, intervalMs);
  const lastTimeMs = last.time < 1e11 ? last.time * 1000 : last.time;
  if (!(lastTimeMs > 0) || nowMs - lastTimeMs > safeInterval * 2) {
    return true;
  }

  return false;
}

/**
 * Merges a live WebSocket/tick price update onto the tail of the historical array
 * without truncating deep historical candles (default cap: 12,000 bars).
 * If the cached candle series is stale (>2x interval) or mismatched (>2% price gap),
 * discards the stale series by returning `[]` so callers trigger a fresh REST fetch.
 */
export function mergeLiveTailCandle(
  prev: readonly Candle[],
  markPrice: number,
  intervalMs: number,
  nowMs: number = Date.now(),
  maxHistoryBars: number = DEFAULT_MAX_LIVE_HISTORY_BARS
): readonly Candle[] {
  if (!prev || prev.length === 0 || !Number.isFinite(markPrice) || markPrice <= 0) {
    return prev;
  }
  const safeInterval = Math.max(1000, intervalMs);

  if (isCandleSeriesStaleOrMismatched(prev, markPrice, safeInterval, nowMs)) {
    return [];
  }

  const currentBucket = Math.floor(nowMs / safeInterval) * safeInterval;
  const lastPrev = prev[prev.length - 1];

  if (
    lastPrev &&
    (lastPrev.time >= currentBucket || Math.abs(currentBucket - lastPrev.time) < safeInterval) &&
    lastPrev.close === markPrice
  ) {
    return prev;
  }

  const copy = prev.slice();
  const last = { ...copy[copy.length - 1] };

  if (last.time >= currentBucket || Math.abs(currentBucket - last.time) < safeInterval) {
    last.close = markPrice;
    if (markPrice > last.high) last.high = markPrice;
    if (markPrice < last.low) last.low = markPrice;
    last.volume = (last.volume || 100) + 1;
    copy[copy.length - 1] = last;
    return copy;
  }

  const newCandle: Candle = {
    time: currentBucket,
    open: last.close,
    high: Math.max(last.close, markPrice),
    low: Math.min(last.close, markPrice),
    close: markPrice,
    volume: 1,
  };
  const cap = Math.max(120, Math.floor(maxHistoryBars));
  const trimmed = copy.length >= cap ? copy.slice(copy.length - cap + 1) : copy;
  return [...trimmed, newCandle];
}


import fs from 'fs';
import path from 'path';

export type MarketTimeframe = '1m' | '5m' | '15m' | '1h' | '4h';

export interface CandleBar {
  time: number; // unix epoch ms (candle open time)
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  confirmed?: boolean;
}

export interface PairMarketFeedStatus {
  symbol: string;
  deltaSymbol: string;
  feedStatus: 'ACTIVE' | 'STALE' | 'DISCONNECTED';
  lastTickAtMs: number;
  lastTickAgeMs: number | null;
  markPrice: number;
  bestBid: number;
  bestAsk: number;
  spreadPct: number;
  lastCandleConfirmedByTf: Record<MarketTimeframe, number>;
  lastCandleConfirmedUtc: string | null;
  candleCountsByTf: Record<MarketTimeframe, number>;
  missingGapsDetected: number;
  lastGapRecoveryAtMs: number;
}

export const DEFAULT_CLOUD_TRACKED_PAIRS = ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD'] as const;

const TF_INTERVAL_MS: Record<MarketTimeframe, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
};

const MAX_BARS_PER_TF: Record<MarketTimeframe, number> = {
  '1m': 360,
  '5m': 360,
  '15m': 288,
  '1h': 168,
  '4h': 120,
};

export function normalizeMarketPairSymbol(raw?: string): string {
  const clean = String(raw || 'BTCUSD')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (!clean) return 'BTCUSD';
  if (clean.endsWith('USDT')) return clean.slice(0, -1);
  if (clean.endsWith('USD')) return clean;
  return `${clean}USD`;
}

export function normalizeCandleTimeMs(rawTs: unknown): number {
  const n = Number(rawTs);
  if (!Number.isFinite(n) || n <= 0) return 0;
  // Delta candles sometimes arrive in seconds (~1.7e9) or microseconds (~1.7e15)
  if (n > 1e14) return Math.floor(n / 1000);
  if (n < 1e11) return Math.floor(n * 1000);
  return Math.floor(n);
}

export function normalizeRawCandleBar(raw: any, tfMs?: number): CandleBar | null {
  if (!raw || typeof raw !== 'object') return null;
  const rawTime = raw.time ?? raw.candle_start_time ?? raw.timestamp ?? raw.t;
  let timeMs = normalizeCandleTimeMs(rawTime);
  if (!timeMs) return null;
  if (tfMs && tfMs > 0) {
    timeMs = Math.floor(timeMs / tfMs) * tfMs;
  }
  const open = Number(raw.open ?? raw.o ?? 0);
  const high = Number(raw.high ?? raw.h ?? 0);
  const low = Number(raw.low ?? raw.l ?? 0);
  const close = Number(raw.close ?? raw.c ?? 0);
  const volume = Number(raw.volume ?? raw.v ?? 0);
  if (!(close > 0) || !(high > 0) || !(low > 0) || !(open > 0)) return null;
  return {
    time: timeMs,
    open,
    high: Math.max(high, open, close),
    low: Math.min(low, open, close),
    close,
    volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
    confirmed: typeof raw.confirmed === 'boolean' ? raw.confirmed : undefined,
  };
}

export class MarketDataService {
  private readonly dataDir?: string;
  private readonly cacheFilePath?: string;
  private candlesByPairTf = new Map<string, CandleBar[]>();
  private lastTickByPair = new Map<
    string,
    { markPrice: number; bestBid: number; bestAsk: number; timestampMs: number }
  >();
  private trackedPairs = new Set<string>(DEFAULT_CLOUD_TRACKED_PAIRS);
  private missingGapsCountByPair = new Map<string, number>();
  private lastGapRecoveryByPair = new Map<string, number>();
  private lastPersistAtMs = 0;

  constructor(dataDir?: string) {
    this.dataDir = dataDir;
    if (dataDir) {
      this.cacheFilePath = path.join(dataDir, 'market-candles-cache.json');
      this.loadFromDisk();
    }
  }

  private keyFor(symbol: string, tf: MarketTimeframe): string {
    return `${normalizeMarketPairSymbol(symbol)}:${tf}`;
  }

  public ensureTrackedPair(symbol: string): string {
    const norm = normalizeMarketPairSymbol(symbol);
    this.trackedPairs.add(norm);
    return norm;
  }

  public getTrackedPairs(): string[] {
    return Array.from(this.trackedPairs);
  }

  public ingestTicker(params: {
    symbol: string;
    markPrice: number;
    bestBid?: number;
    bestAsk?: number;
    timestampMs?: number;
  }): void {
    const sym = normalizeMarketPairSymbol(params.symbol);
    if (!Number.isFinite(params.markPrice) || params.markPrice <= 0) return;
    const prev = this.lastTickByPair.get(sym);
    const ts = Math.max(prev?.timestampMs || 0, params.timestampMs ?? Date.now());
    this.lastTickByPair.set(sym, {
      markPrice: params.markPrice,
      bestBid: Number.isFinite(params.bestBid) && (params.bestBid || 0) > 0 ? Number(params.bestBid) : params.markPrice,
      bestAsk: Number.isFinite(params.bestAsk) && (params.bestAsk || 0) > 0 ? Number(params.bestAsk) : params.markPrice,
      timestampMs: ts,
    });
  }

  public ingestWsCandle(params: {
    symbol: string;
    timeframe: MarketTimeframe;
    candle: any;
    nowMs?: number;
  }): CandleBar | null {
    const sym = this.ensureTrackedPair(params.symbol);
    const tfMs = TF_INTERVAL_MS[params.timeframe];
    const bar = normalizeRawCandleBar(params.candle, tfMs);
    if (!bar) return null;
    const nowMs = params.nowMs ?? Date.now();
    bar.confirmed = bar.time + tfMs <= nowMs;
    this.mergeCandles(sym, params.timeframe, [bar], nowMs);
    return bar;
  }

  public mergeCandles(
    symbol: string,
    tf: MarketTimeframe,
    rawBars: any[],
    nowMs: number = Date.now()
  ): CandleBar[] {
    const sym = this.ensureTrackedPair(symbol);
    const tfMs = TF_INTERVAL_MS[tf];
    const key = this.keyFor(sym, tf);
    const existing = this.candlesByPairTf.get(key) || [];
    const byTime = new Map<number, CandleBar>();

    for (const bar of existing) {
      byTime.set(bar.time, bar);
    }
    for (const raw of rawBars) {
      const norm = normalizeRawCandleBar(raw, tfMs);
      if (!norm) continue;
      norm.confirmed = norm.time + tfMs <= nowMs;
      byTime.set(norm.time, norm);
    }

    const sorted = Array.from(byTime.values())
      .sort((a, b) => a.time - b.time)
      .slice(-MAX_BARS_PER_TF[tf]);
    this.candlesByPairTf.set(key, sorted);

    if (this.cacheFilePath && nowMs - this.lastPersistAtMs >= 15_000) {
      this.persistToDisk(nowMs);
    }
    return sorted;
  }

  public getCandles(symbol: string, tf: MarketTimeframe, limit?: number): CandleBar[] {
    const key = this.keyFor(symbol, tf);
    const list = this.candlesByPairTf.get(key) || [];
    const copy = list.map((c) => ({ ...c }));
    return typeof limit === 'number' && limit > 0 ? copy.slice(-limit) : copy;
  }

  public getLatestConfirmedCandleTs(symbol: string, tf: MarketTimeframe, nowMs: number = Date.now()): number {
    const tfMs = TF_INTERVAL_MS[tf];
    const bars = this.candlesByPairTf.get(this.keyFor(symbol, tf)) || [];
    for (let i = bars.length - 1; i >= 0; i--) {
      const closeTs = bars[i].time + tfMs;
      if (closeTs <= nowMs) return closeTs;
    }
    return 0;
  }

  /**
   * Detects interior gaps or lagging tail behind the current closed bar.
   */
  public detectCandleGaps(
    symbol: string,
    tf: MarketTimeframe,
    nowMs: number = Date.now()
  ): {
    hasGap: boolean;
    missingBarCount: number;
    earliestMissingStartMs: number | null;
    latestClosedBarStartMs: number;
  } {
    const tfMs = TF_INTERVAL_MS[tf];
    const latestClosedBarStartMs = Math.floor(nowMs / tfMs) * tfMs - tfMs;
    const bars = this.candlesByPairTf.get(this.keyFor(symbol, tf)) || [];
    if (bars.length === 0) {
      return {
        hasGap: true,
        missingBarCount: 60,
        earliestMissingStartMs: latestClosedBarStartMs - tfMs * 60,
        latestClosedBarStartMs,
      };
    }

    let missingBarCount = 0;
    let earliestMissingStartMs: number | null = null;
    for (let i = 1; i < bars.length; i++) {
      const diff = bars[i].time - bars[i - 1].time;
      if (diff > tfMs * 1.5) {
        const skipped = Math.max(1, Math.round(diff / tfMs) - 1);
        missingBarCount += skipped;
        if (earliestMissingStartMs === null) {
          earliestMissingStartMs = bars[i - 1].time + tfMs;
        }
      }
    }

    const lastBarTime = bars[bars.length - 1].time;
    if (lastBarTime < latestClosedBarStartMs) {
      const tailMissing = Math.max(1, Math.round((latestClosedBarStartMs - lastBarTime) / tfMs));
      missingBarCount += tailMissing;
      if (earliestMissingStartMs === null) {
        earliestMissingStartMs = lastBarTime + tfMs;
      }
    }

    return {
      hasGap: missingBarCount > 0,
      missingBarCount,
      earliestMissingStartMs,
      latestClosedBarStartMs,
    };
  }

  /**
   * Automatically recovers missing candles via bounded REST calls on startup, reconnect, or gap detection.
   */
  public async recoverMissingCandles(params: {
    pairs: string[];
    timeframes?: MarketTimeframe[];
    fetchHistoryCandles: (symbol: string, tf: MarketTimeframe, startSec: number, endSec: number) => Promise<any[]>;
    nowMs?: number;
    maxConcurrency?: number;
  }): Promise<{ recoveredPairs: number; recoveredBars: number }> {
    const nowMs = params.nowMs ?? Date.now();
    const tfs: MarketTimeframe[] = params.timeframes || ['5m', '15m', '1h'];
    const pairs = Array.from(new Set(params.pairs.map((p) => this.ensureTrackedPair(p))));
    let recoveredPairs = 0;
    let recoveredBars = 0;
    const concurrency = Math.max(1, Math.min(6, params.maxConcurrency ?? 3));

    for (let i = 0; i < pairs.length; i += concurrency) {
      const batch = pairs.slice(i, i + concurrency);
      await Promise.allSettled(
        batch.map(async (sym) => {
          let pairRecoveredAny = false;
          for (const tf of tfs) {
            const gap = this.detectCandleGaps(sym, tf, nowMs);
            if (!gap.hasGap) continue;
            const tfSec = Math.floor(TF_INTERVAL_MS[tf] / 1000);
            const endSec = Math.floor(nowMs / 1000);
            const lookbackBars = Math.min(180, Math.max(40, gap.missingBarCount + 20));
            const startSec = Math.max(0, endSec - lookbackBars * tfSec);
            try {
              const rows = await params.fetchHistoryCandles(sym, tf, startSec, endSec);
              if (Array.isArray(rows) && rows.length > 0) {
                const beforeCount = (this.candlesByPairTf.get(this.keyFor(sym, tf)) || []).length;
                const after = this.mergeCandles(sym, tf, rows, nowMs);
                recoveredBars += Math.max(0, after.length - beforeCount) || rows.length;
                pairRecoveredAny = true;
                this.missingGapsCountByPair.set(sym, (this.missingGapsCountByPair.get(sym) || 0) + gap.missingBarCount);
                this.lastGapRecoveryByPair.set(sym, nowMs);
              }
            } catch {
              // Isolate single pair/timeframe failure so other pairs continue recovering cleanly
            }
          }
          if (pairRecoveredAny) recoveredPairs += 1;
        })
      );
    }
    if (this.cacheFilePath && recoveredBars > 0) {
      this.persistToDisk(nowMs);
    }
    return { recoveredPairs, recoveredBars };
  }

  public getPairFeedStatus(
    symbol: string,
    opts?: {
      nowMs?: number;
      wsConnected?: boolean;
      staleThresholdMs?: number;
      fallbackMarkPrice?: number;
      fallbackBestBid?: number;
      fallbackBestAsk?: number;
      fallbackTickAtMs?: number;
    }
  ): PairMarketFeedStatus {
    const sym = normalizeMarketPairSymbol(symbol);
    const nowMs = opts?.nowMs ?? Date.now();
    const staleThresholdMs = Math.max(15_000, opts?.staleThresholdMs ?? 90_000);
    const tick = this.lastTickByPair.get(sym);
    const lastTickAtMs = Math.max(tick?.timestampMs || 0, opts?.fallbackTickAtMs || 0);
    const lastTickAgeMs = lastTickAtMs > 0 ? Math.max(0, nowMs - lastTickAtMs) : null;
    const markPrice = tick?.markPrice || opts?.fallbackMarkPrice || 0;
    const bestBid = tick?.bestBid || opts?.fallbackBestBid || markPrice;
    const bestAsk = tick?.bestAsk || opts?.fallbackBestAsk || markPrice;
    const mid = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : markPrice;
    const spreadPct = mid > 0 && bestAsk >= bestBid ? +(((bestAsk - bestBid) / mid) * 100).toFixed(4) : 0;

    const tfs: MarketTimeframe[] = ['1m', '5m', '15m', '1h', '4h'];
    const lastCandleConfirmedByTf = {} as Record<MarketTimeframe, number>;
    const candleCountsByTf = {} as Record<MarketTimeframe, number>;
    for (const tf of tfs) {
      lastCandleConfirmedByTf[tf] = this.getLatestConfirmedCandleTs(sym, tf, nowMs);
      candleCountsByTf[tf] = (this.candlesByPairTf.get(this.keyFor(sym, tf)) || []).length;
    }
    const latest5mOr15m = Math.max(lastCandleConfirmedByTf['5m'] || 0, lastCandleConfirmedByTf['15m'] || 0);
    const candleFresh = latest5mOr15m > 0 && nowMs - latest5mOr15m <= 15 * 60_000;
    const tickFresh = lastTickAgeMs !== null && lastTickAgeMs <= staleThresholdMs;
    const wsUp = opts?.wsConnected !== false;

    let feedStatus: 'ACTIVE' | 'STALE' | 'DISCONNECTED' = 'ACTIVE';
    if (!wsUp && !tickFresh && !candleFresh) {
      feedStatus = 'DISCONNECTED';
    } else if (!tickFresh && !candleFresh) {
      feedStatus = 'STALE';
    } else if (lastTickAtMs === 0 && candleCountsByTf['5m'] === 0) {
      feedStatus = 'DISCONNECTED';
    }

    return {
      symbol: sym,
      deltaSymbol: sym,
      feedStatus,
      lastTickAtMs,
      lastTickAgeMs,
      markPrice,
      bestBid,
      bestAsk,
      spreadPct,
      lastCandleConfirmedByTf,
      lastCandleConfirmedUtc: latest5mOr15m > 0 ? new Date(latest5mOr15m).toISOString() : null,
      candleCountsByTf,
      missingGapsDetected: this.missingGapsCountByPair.get(sym) || 0,
      lastGapRecoveryAtMs: this.lastGapRecoveryByPair.get(sym) || 0,
    };
  }

  public persistToDisk(nowMs: number = Date.now()): void {
    if (!this.cacheFilePath) return;
    try {
      const dir = path.dirname(this.cacheFilePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const candlesObj: Record<string, CandleBar[]> = {};
      for (const [k, bars] of this.candlesByPairTf.entries()) {
        candlesObj[k] = bars.slice(-120);
      }
      const ticksObj: Record<string, any> = {};
      for (const [k, v] of this.lastTickByPair.entries()) {
        ticksObj[k] = v;
      }
      const tmp = `${this.cacheFilePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify(
          {
            trackedPairs: Array.from(this.trackedPairs),
            candlesByPairTf: candlesObj,
            lastTickByPair: ticksObj,
            updatedAtMs: nowMs,
          },
          null,
          2
        ),
        'utf8'
      );
      fs.renameSync(tmp, this.cacheFilePath);
      this.lastPersistAtMs = nowMs;
    } catch {
      // non-fatal
    }
  }

  private loadFromDisk(): void {
    if (!this.cacheFilePath || !fs.existsSync(this.cacheFilePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.cacheFilePath, 'utf8'));
      if (Array.isArray(parsed?.trackedPairs)) {
        for (const p of parsed.trackedPairs) {
          this.ensureTrackedPair(String(p));
        }
      }
      if (parsed?.candlesByPairTf && typeof parsed.candlesByPairTf === 'object') {
        for (const [k, rows] of Object.entries(parsed.candlesByPairTf)) {
          if (!Array.isArray(rows)) continue;
          const valid = rows
            .map((r) => normalizeRawCandleBar(r))
            .filter((x): x is CandleBar => x !== null)
            .sort((a, b) => a.time - b.time);
          if (valid.length > 0) this.candlesByPairTf.set(k, valid);
        }
      }
      if (parsed?.lastTickByPair && typeof parsed.lastTickByPair === 'object') {
        for (const [sym, val] of Object.entries(parsed.lastTickByPair)) {
          const v: any = val;
          if (v && Number.isFinite(Number(v.markPrice)) && Number(v.markPrice) > 0) {
            this.lastTickByPair.set(normalizeMarketPairSymbol(sym), {
              markPrice: Number(v.markPrice),
              bestBid: Number(v.bestBid || v.markPrice),
              bestAsk: Number(v.bestAsk || v.markPrice),
              timestampMs: Number(v.timestampMs || 0),
            });
          }
        }
      }
    } catch {
      // non-fatal
    }
  }
}

const marketDataServiceByDir = new Map<string, MarketDataService>();

export function getOrCreateMarketDataService(dataDir: string): MarketDataService {
  const key = path.resolve(dataDir);
  let svc = marketDataServiceByDir.get(key);
  if (!svc) {
    svc = new MarketDataService(dataDir);
    marketDataServiceByDir.set(key, svc);
  }
  return svc;
}

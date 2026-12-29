export interface PaperSlTpPositionLike {
  id?: string;
  symbol?: string;
  rawSymbol?: string;
  product_symbol?: string;
  side?: string;
  mode?: string;
  stopLoss?: number | null;
  activeStopLoss?: number | null;
  takeProfit?: number | null;
  tp4?: number | null;
  entryPrice?: number | null;
  size?: number | null;
  openedAt?: number | string | null;
  isOption?: boolean;
}

export interface PaperSlTpTriggerResult {
  trigger: 'SL_HIT' | 'TP_HIT';
  reason: string;
  triggerPrice: number;
  exitPrice: number;
  crossedBy: 'LIVE_MARK' | 'CANDLE_HIGH' | 'CANDLE_LOW';
}

function isOptionSymbol(sym: string): boolean {
  const upper = sym.trim().toUpperCase();
  return upper.startsWith('C-') || upper.startsWith('P-');
}

function toMs(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return val < 1e12 ? Math.floor(val * 1000) : Math.floor(val);
  }
  if (typeof val === 'string' && val.trim().length > 0) {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

/**
 * Normalizes a candle timestamp to epoch milliseconds.
 * Delta Exchange India candlesticks sometimes send microseconds (>1e15) or seconds (<1e12).
 */
export function normalizeCandleTimestampMs(rawTs: unknown): number {
  const n = Number(rawTs);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (n > 1e15) return Math.floor(n / 1000); // microseconds -> ms
  if (n > 1e12) return Math.floor(n); // already ms
  return Math.floor(n * 1000); // seconds -> ms
}

/**
 * Resolves bar duration in ms from a Delta candlestick channel name (e.g. 'candlestick_5m').
 */
export function getCandleBarDurationMs(channel?: string | null): number {
  const lower = String(channel || '').toLowerCase();
  if (lower.includes('4h')) return 14_400_000;
  if (lower.includes('1h')) return 3_600_000;
  if (lower.includes('30m')) return 1_800_000;
  if (lower.includes('15m')) return 900_000;
  if (lower.includes('5m')) return 300_000;
  if (lower.includes('3m')) return 180_000;
  if (lower.includes('1m')) return 60_000;
  return 300_000;
}

/**
 * Evaluates an open PAPER perpetual position against live mark price and optional
 * intra-bar candle high/low spike. Strictly returns null for LIVE positions and
 * option legs, and checks Stop Loss BEFORE Take Profit for conservative safety.
 */
export function evaluatePaperPositionSlTp(params: {
  position: PaperSlTpPositionLike | null | undefined;
  liveMark?: number | null;
  candleHigh?: number | null;
  candleLow?: number | null;
  candleStartMs?: number | null;
  candleDurationMs?: number | null;
}): PaperSlTpTriggerResult | null {
  const pos = params.position;
  if (!pos || typeof pos !== 'object') return null;

  // Strict PAPER vs LIVE isolation: never evaluate LIVE positions here
  if (String(pos.mode || '').toUpperCase() === 'LIVE') return null;

  // Skip options contracts (only perpetuals use mark/high/low SL/TP auto-triggers)
  const symToken = String(pos.rawSymbol || pos.product_symbol || pos.symbol || '').trim();
  if (pos.isOption || isOptionSymbol(symToken)) return null;

  const sideRaw = String(pos.side || '').trim().toUpperCase();
  if (sideRaw !== 'LONG' && sideRaw !== 'SHORT') return null;

  const activeSl = Number(pos.activeStopLoss ?? pos.stopLoss ?? 0);
  const activeTp = Number(pos.takeProfit ?? pos.tp4 ?? 0);
  const hasSl = Number.isFinite(activeSl) && activeSl > 0;
  const hasTp = Number.isFinite(activeTp) && activeTp > 0;
  if (!hasSl && !hasTp) return null;

  const liveMark =
    typeof params.liveMark === 'number' && Number.isFinite(params.liveMark) && params.liveMark > 0
      ? params.liveMark
      : 0;

  // Only consider candle high/low spikes from a candle overlapping or after position open time
  const openedAtMs = toMs(pos.openedAt);
  const candleStartMs =
    typeof params.candleStartMs === 'number' && Number.isFinite(params.candleStartMs) && params.candleStartMs > 0
      ? normalizeCandleTimestampMs(params.candleStartMs)
      : 0;
  const candleDurationMs =
    typeof params.candleDurationMs === 'number' && Number.isFinite(params.candleDurationMs) && params.candleDurationMs > 0
      ? params.candleDurationMs
      : 300_000;
  const candleOverlapsPosition =
    candleStartMs === 0 || openedAtMs === 0 || candleStartMs + candleDurationMs >= openedAtMs;

  const candleHigh =
    candleOverlapsPosition &&
    typeof params.candleHigh === 'number' &&
    Number.isFinite(params.candleHigh) &&
    params.candleHigh > 0
      ? params.candleHigh
      : 0;
  const candleLow =
    candleOverlapsPosition &&
    typeof params.candleLow === 'number' &&
    Number.isFinite(params.candleLow) &&
    params.candleLow > 0
      ? params.candleLow
      : 0;

  if (liveMark <= 0 && candleHigh <= 0 && candleLow <= 0) return null;

  if (sideRaw === 'SHORT') {
    // SL first (conservative): mark or bar high >= activeSl
    if (hasSl) {
      if (liveMark > 0 && liveMark >= activeSl) {
        return {
          trigger: 'SL_HIT',
          reason: `SL_HIT @ $${activeSl.toFixed(2)} (liveMark $${liveMark.toFixed(2)})`,
          triggerPrice: activeSl,
          exitPrice: liveMark,
          crossedBy: 'LIVE_MARK',
        };
      }
      if (candleHigh > 0 && candleHigh >= activeSl) {
        return {
          trigger: 'SL_HIT',
          reason: `SL_HIT @ $${activeSl.toFixed(2)} (bar high $${candleHigh.toFixed(2)})`,
          triggerPrice: activeSl,
          exitPrice: activeSl,
          crossedBy: 'CANDLE_HIGH',
        };
      }
    }
    if (hasTp) {
      if (liveMark > 0 && liveMark <= activeTp) {
        return {
          trigger: 'TP_HIT',
          reason: `TP_HIT @ $${activeTp.toFixed(2)} (liveMark $${liveMark.toFixed(2)})`,
          triggerPrice: activeTp,
          exitPrice: liveMark,
          crossedBy: 'LIVE_MARK',
        };
      }
      if (candleLow > 0 && candleLow <= activeTp) {
        return {
          trigger: 'TP_HIT',
          reason: `TP_HIT @ $${activeTp.toFixed(2)} (bar low $${candleLow.toFixed(2)})`,
          triggerPrice: activeTp,
          exitPrice: activeTp,
          crossedBy: 'CANDLE_LOW',
        };
      }
    }
    return null;
  }

  // LONG: SL when mark or bar low <= activeSl; TP when mark or bar high >= activeTp
  if (hasSl) {
    if (liveMark > 0 && liveMark <= activeSl) {
      return {
        trigger: 'SL_HIT',
        reason: `SL_HIT @ $${activeSl.toFixed(2)} (liveMark $${liveMark.toFixed(2)})`,
        triggerPrice: activeSl,
        exitPrice: liveMark,
        crossedBy: 'LIVE_MARK',
      };
    }
    if (candleLow > 0 && candleLow <= activeSl) {
      return {
        trigger: 'SL_HIT',
        reason: `SL_HIT @ $${activeSl.toFixed(2)} (bar low $${candleLow.toFixed(2)})`,
        triggerPrice: activeSl,
        exitPrice: activeSl,
        crossedBy: 'CANDLE_LOW',
      };
    }
  }
  if (hasTp) {
    if (liveMark > 0 && liveMark >= activeTp) {
      return {
        trigger: 'TP_HIT',
        reason: `TP_HIT @ $${activeTp.toFixed(2)} (liveMark $${liveMark.toFixed(2)})`,
        triggerPrice: activeTp,
        exitPrice: liveMark,
        crossedBy: 'LIVE_MARK',
      };
    }
    if (candleHigh > 0 && candleHigh >= activeTp) {
      return {
        trigger: 'TP_HIT',
        reason: `TP_HIT @ $${activeTp.toFixed(2)} (bar high $${candleHigh.toFixed(2)})`,
        triggerPrice: activeTp,
        exitPrice: activeTp,
        crossedBy: 'CANDLE_HIGH',
      };
    }
  }
  return null;
}

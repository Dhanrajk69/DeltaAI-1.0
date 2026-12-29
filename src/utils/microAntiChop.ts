import { normalizePairSpecKey } from './pairSpecs';

export type MicroAntiChopMode = 'PAPER' | 'LIVE';

export const MICRO_MAX_TRADES_PER_HOUR = 3;
export const MICRO_SL_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes per-symbol post-SL cooldown

export interface SymbolAntiChopBucket {
  tradeTimestamps: number[];
  lastSlHitAt: number;
}

export interface ModeAntiChopStore {
  bySymbol: Record<string, SymbolAntiChopBucket>;
  tradeTimestamps?: number[];
  lastSlHitAt?: number;
}

export type MicroAntiChopStoreState = Record<MicroAntiChopMode, ModeAntiChopStore>;

export interface SymbolAntiChopStatus {
  symbol: string;
  microTradesLastHour: number;
  maxMicroTradesPerHour: number;
  slCooldownRemainingSec: number;
  lastSlHitAt: number;
  hourlyCapReached: boolean;
  antiChopPassed: boolean;
}

export const EXPECTED_AUTOPILOT_BLOCK_CODES = new Set<string>([
  'MICRO_HOURLY_CAP_REACHED',
  'MICRO_SL_COOLDOWN_ACTIVE',
  'PERP_MICRO_SLOT_OCCUPIED',
  'MARGIN_UTILIZATION_CAP_EXCEEDED',
  'DAILY_RISK_CAP',
  'COOLDOWN_LOCK',
  'THREE_SL_HALT',
  'KILL_SWITCH',
  'SINGLE_ADJUSTMENT_LOCK_ACTIVE',
  'BLIND_MARTINGALE_BLOCKED',
  'OPTIONS_SINGLE_STRATEGY_LOCK',
  'SYMBOL_OPEN',
]);

export function normalizeMicroAntiChopSymbol(symbol?: string | null): string {
  const raw = String(symbol || 'BTCUSD').trim();
  if (!raw) return 'BTCUSD';
  return normalizePairSpecKey(raw);
}

export function createEmptyMicroAntiChopStore(): MicroAntiChopStoreState {
  return {
    PAPER: { bySymbol: {}, tradeTimestamps: [], lastSlHitAt: 0 },
    LIVE: { bySymbol: {}, tradeTimestamps: [], lastSlHitAt: 0 },
  };
}

function normalizeSymbolBuckets(rawBySym: unknown, nowMs: number): Record<string, SymbolAntiChopBucket> {
  const oneHourAgo = nowMs - 60 * 60 * 1000;
  const result: Record<string, SymbolAntiChopBucket> = {};
  if (!rawBySym || typeof rawBySym !== 'object' || Array.isArray(rawBySym)) {
    return result;
  }
  for (const [rawSym, rawBucket] of Object.entries(rawBySym as Record<string, any>)) {
    if (!rawBucket || typeof rawBucket !== 'object') continue;
    const symKey = normalizeMicroAntiChopSymbol(rawSym);
    const prev = result[symKey] || { tradeTimestamps: [], lastSlHitAt: 0 };
    const validTs = Array.isArray(rawBucket.tradeTimestamps)
      ? rawBucket.tradeTimestamps
          .map((t: any) => Number(t))
          .filter((t: number) => Number.isFinite(t) && t >= oneHourAgo && t <= nowMs + 1000)
      : [];
    const slTs = Number(rawBucket.lastSlHitAt || 0);
    result[symKey] = {
      tradeTimestamps: Array.from(new Set([...prev.tradeTimestamps, ...validTs])).sort((a, b) => a - b),
      lastSlHitAt: Math.max(prev.lastSlHitAt, Number.isFinite(slTs) && slTs > 0 ? slTs : 0),
    };
  }
  return result;
}

export function normalizeMicroAntiChopStore(
  parsed: unknown,
  nowMs: number = Date.now()
): MicroAntiChopStoreState {
  const empty = createEmptyMicroAntiChopStore();
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return empty;
  }
  const obj = parsed as Record<string, any>;
  for (const mode of ['PAPER', 'LIVE'] as const) {
    const rawMode = obj[mode];
    if (rawMode && typeof rawMode === 'object') {
      empty[mode] = {
        bySymbol: normalizeSymbolBuckets(rawMode.bySymbol, nowMs),
        tradeTimestamps: [],
        lastSlHitAt: 0,
      };
    }
  }
  return empty;
}

function ensureSymbolBucket(
  store: MicroAntiChopStoreState,
  mode: MicroAntiChopMode,
  symbol?: string | null
): { symKey: string; bucket: SymbolAntiChopBucket } {
  const resolvedMode: MicroAntiChopMode = mode === 'LIVE' ? 'LIVE' : 'PAPER';
  if (!store[resolvedMode] || typeof store[resolvedMode] !== 'object') {
    store[resolvedMode] = { bySymbol: {}, tradeTimestamps: [], lastSlHitAt: 0 };
  }
  if (!store[resolvedMode].bySymbol || typeof store[resolvedMode].bySymbol !== 'object') {
    store[resolvedMode].bySymbol = {};
  }
  const symKey = normalizeMicroAntiChopSymbol(symbol);
  if (!store[resolvedMode].bySymbol[symKey]) {
    store[resolvedMode].bySymbol[symKey] = { tradeTimestamps: [], lastSlHitAt: 0 };
  }
  return { symKey, bucket: store[resolvedMode].bySymbol[symKey] };
}

export function getSymbolAntiChopStatus(
  store: MicroAntiChopStoreState,
  mode: MicroAntiChopMode,
  symbol?: string | null,
  nowMs: number = Date.now()
): SymbolAntiChopStatus {
  const { symKey, bucket } = ensureSymbolBucket(store, mode, symbol);
  const oneHourAgo = nowMs - 60 * 60 * 1000;
  bucket.tradeTimestamps = (Array.isArray(bucket.tradeTimestamps) ? bucket.tradeTimestamps : []).filter(
    (ts) => Number.isFinite(ts) && ts >= oneHourAgo && ts <= nowMs + 1000
  );
  const microTradesLastHour = bucket.tradeTimestamps.length;
  const slCooldownRemainingSec =
    bucket.lastSlHitAt > 0 && nowMs < bucket.lastSlHitAt + MICRO_SL_COOLDOWN_MS
      ? Math.ceil((bucket.lastSlHitAt + MICRO_SL_COOLDOWN_MS - nowMs) / 1000)
      : 0;
  const hourlyCapReached = microTradesLastHour >= MICRO_MAX_TRADES_PER_HOUR;
  return {
    symbol: symKey,
    microTradesLastHour,
    maxMicroTradesPerHour: MICRO_MAX_TRADES_PER_HOUR,
    slCooldownRemainingSec,
    lastSlHitAt: bucket.lastSlHitAt,
    hourlyCapReached,
    antiChopPassed: !hourlyCapReached && slCooldownRemainingSec === 0,
  };
}

export function recordSymbolMicroTradeExecution(
  store: MicroAntiChopStoreState,
  mode: MicroAntiChopMode,
  symbol?: string | null,
  nowMs: number = Date.now()
): SymbolAntiChopStatus {
  const { bucket } = ensureSymbolBucket(store, mode, symbol);
  const oneHourAgo = nowMs - 60 * 60 * 1000;
  bucket.tradeTimestamps = [
    ...(Array.isArray(bucket.tradeTimestamps) ? bucket.tradeTimestamps : []).filter(
      (ts) => Number.isFinite(ts) && ts >= oneHourAgo && ts <= nowMs + 1000
    ),
    nowMs,
  ];
  return getSymbolAntiChopStatus(store, mode, symbol, nowMs);
}

export function recordSymbolMicroSlHit(
  store: MicroAntiChopStoreState,
  mode: MicroAntiChopMode,
  symbol?: string | null,
  nowMs: number = Date.now()
): SymbolAntiChopStatus {
  const { bucket } = ensureSymbolBucket(store, mode, symbol);
  bucket.lastSlHitAt = nowMs;
  return getSymbolAntiChopStatus(store, mode, symbol, nowMs);
}

export function resetModeAntiChopStore(
  store: MicroAntiChopStoreState,
  mode: MicroAntiChopMode
): ModeAntiChopStore {
  const cleared: ModeAntiChopStore = {
    bySymbol: {},
    tradeTimestamps: [],
    lastSlHitAt: 0,
  };
  store[mode === 'LIVE' ? 'LIVE' : 'PAPER'] = cleared;
  return cleared;
}

export interface ClassifiedAutoPilotError {
  isExpectedSafetyBlock: boolean;
  blockCode: string;
  message: string;
  isHourlyCap: boolean;
  isSlotOccupied: boolean;
  isSlCooldown: boolean;
  isMarginCap: boolean;
}

export function classifyExecutionErrorForAutoPilot(err: unknown): ClassifiedAutoPilotError {
  const anyErr = err as Record<string, any> | null | undefined;
  const rawCode = String(anyErr?.code || anyErr?.err?.code || '').trim().toUpperCase();
  const httpStatus = Number(anyErr?.httpStatus ?? anyErr?.status ?? 0);
  const message = String(
    anyErr?.errorMessage ||
      anyErr?.message ||
      (typeof err === 'string' ? err : '') ||
      'Execution blocked by safety guard'
  ).trim();
  const upperMsg = message.toUpperCase();

  const isHourlyCap =
    rawCode === 'MICRO_HOURLY_CAP_REACHED' ||
    upperMsg.includes('MICRO SNIPER TRADES PER HOUR REACHED') ||
    upperMsg.includes('MAX 3 MICRO') ||
    upperMsg.includes('MICRO_HOURLY_CAP_REACHED');
  const isSlotOccupied =
    rawCode === 'PERP_MICRO_SLOT_OCCUPIED' ||
    upperMsg.includes('PER-SYMBOL LOCK:') ||
    upperMsg.includes('ALREADY OPEN IN PAPER MODE') ||
    upperMsg.includes('ALREADY OPEN IN LIVE MODE') ||
    upperMsg.includes('PERP_MICRO_SLOT_OCCUPIED');
  const isSlCooldown =
    rawCode === 'MICRO_SL_COOLDOWN_ACTIVE' ||
    upperMsg.includes('10-MINUTE STOP-LOSS COOLDOWN ACTIVE') ||
    upperMsg.includes('MICRO_SL_COOLDOWN_ACTIVE');
  const isMarginCap =
    rawCode === 'MARGIN_UTILIZATION_CAP_EXCEEDED' ||
    upperMsg.includes('MARGIN PROTECTION:') ||
    upperMsg.includes('MARGIN_UTILIZATION_CAP_EXCEEDED');

  const inferredCode = rawCode
    ? rawCode
    : isHourlyCap
    ? 'MICRO_HOURLY_CAP_REACHED'
    : isSlotOccupied
    ? 'PERP_MICRO_SLOT_OCCUPIED'
    : isSlCooldown
    ? 'MICRO_SL_COOLDOWN_ACTIVE'
    : isMarginCap
    ? 'MARGIN_UTILIZATION_CAP_EXCEEDED'
    : 'EXECUTION_ERROR';

  const isExpectedSafetyBlock =
    EXPECTED_AUTOPILOT_BLOCK_CODES.has(inferredCode) ||
    isHourlyCap ||
    isSlotOccupied ||
    isSlCooldown ||
    isMarginCap ||
    httpStatus === 409 ||
    httpStatus === 429;

  return {
    isExpectedSafetyBlock,
    blockCode: inferredCode,
    message,
    isHourlyCap,
    isSlotOccupied,
    isSlCooldown,
    isMarginCap,
  };
}

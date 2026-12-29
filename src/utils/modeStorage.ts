import type { TradingMode } from '../types';

export type StorageModeSuffix = 'paper' | 'live';

export function getModeSuffix(mode: TradingMode | string | null | undefined): StorageModeSuffix {
  return String(mode || '').toUpperCase() === 'LIVE' ? 'live' : 'paper';
}

export function getPartitionedStorageKey(baseKey: string, mode: TradingMode): string {
  return `${baseKey}_${getModeSuffix(mode)}`;
}

export const MODE_STORAGE_KEYS = {
  sniperAuditLog: (mode: TradingMode) => getPartitionedStorageKey('sniperAuditLog', mode),
  sniperAuditClearedAt: (mode: TradingMode) => getPartitionedStorageKey('sniperAuditClearedAt', mode),
  tradeHistory: (mode: TradingMode) => getPartitionedStorageKey('tradeHistory', mode),
  tradeHistoryClearedAt: (mode: TradingMode) => getPartitionedStorageKey('tradeHistoryClearedAt', mode),
  positions: (mode: TradingMode) => getPartitionedStorageKey('positions', mode),
  optionsLegs: (mode: TradingMode) => getPartitionedStorageKey('optionsLegs', mode),
  dailyTrades: (mode: TradingMode) => getPartitionedStorageKey('dailyTrades', mode),
  dailyLosses: (mode: TradingMode) => getPartitionedStorageKey('dailyLosses', mode),
  cooldown: (mode: TradingMode) => getPartitionedStorageKey('cooldown', mode),
  killSwitch: (mode: TradingMode) => getPartitionedStorageKey('killSwitch', mode),
  circuitBreaker: (mode: TradingMode) => getPartitionedStorageKey('circuitBreaker', mode),
  circuitBreakerReason: (mode: TradingMode) => getPartitionedStorageKey('circuitBreakerReason', mode),
  consecutiveLosses: (mode: TradingMode) => getPartitionedStorageKey('consecutiveLosses', mode),
  manualHardLock: (mode: TradingMode) => getPartitionedStorageKey('manualHardLock', mode),
  killSwitchSessionDate: (mode: TradingMode) => getPartitionedStorageKey('killSwitchSessionDate', mode),
  optionsAutoPilotBySymbol: (mode: TradingMode) => getPartitionedStorageKey('optionsAutoPilotBySymbol', mode),
  optionsAutoCprBySymbol: (mode: TradingMode) => getPartitionedStorageKey('optionsAutoCprBySymbol', mode),
  sniperAutoPairs: (mode: TradingMode) => getPartitionedStorageKey('sniperAutoPairs', mode),
  microAntiChop: (mode: TradingMode) => getPartitionedStorageKey('microAntiChop', mode),
  optionsSingleLegRiskPct: (mode: TradingMode) => getPartitionedStorageKey('optionsSingleLegRiskPct', mode),
  microScalperV2Flags: (mode: TradingMode) => getPartitionedStorageKey('microScalperV2Flags', mode),
  microScalperV2Coordinator: (mode: TradingMode) => getPartitionedStorageKey('microScalperV2Coordinator', mode),
} as const;

export const PAPER_DATA_RESET_EVENT = 'delta:paper-data-reset';
export const PAPER_DAILY_GUARD_RESET_EVENT = 'delta:paper-daily-guard-reset';

export const PAPER_PARTITIONED_KEYS: readonly string[] = [
  MODE_STORAGE_KEYS.sniperAuditLog('PAPER'),
  MODE_STORAGE_KEYS.sniperAuditClearedAt('PAPER'),
  MODE_STORAGE_KEYS.tradeHistory('PAPER'),
  MODE_STORAGE_KEYS.tradeHistoryClearedAt('PAPER'),
  MODE_STORAGE_KEYS.positions('PAPER'),
  MODE_STORAGE_KEYS.optionsLegs('PAPER'),
  MODE_STORAGE_KEYS.dailyTrades('PAPER'),
  MODE_STORAGE_KEYS.dailyLosses('PAPER'),
  MODE_STORAGE_KEYS.cooldown('PAPER'),
  MODE_STORAGE_KEYS.killSwitch('PAPER'),
  MODE_STORAGE_KEYS.circuitBreaker('PAPER'),
  MODE_STORAGE_KEYS.circuitBreakerReason('PAPER'),
  MODE_STORAGE_KEYS.consecutiveLosses('PAPER'),
  MODE_STORAGE_KEYS.manualHardLock('PAPER'),
  MODE_STORAGE_KEYS.killSwitchSessionDate('PAPER'),
  MODE_STORAGE_KEYS.optionsAutoPilotBySymbol('PAPER'),
  MODE_STORAGE_KEYS.optionsAutoCprBySymbol('PAPER'),
  MODE_STORAGE_KEYS.sniperAutoPairs('PAPER'),
  MODE_STORAGE_KEYS.microAntiChop('PAPER'),
  MODE_STORAGE_KEYS.optionsSingleLegRiskPct('PAPER'),
  MODE_STORAGE_KEYS.microScalperV2Flags('PAPER'),
  MODE_STORAGE_KEYS.microScalperV2Coordinator('PAPER'),
  'deltaai_paper_positions',
];

export function readModeJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return (parsed ?? fallback) as T;
  } catch {
    return fallback;
  }
}

export function writeModeJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export function readModeString(key: string, fallback: string | null = null): string | null {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    return raw !== null ? raw : fallback;
  } catch {
    return fallback;
  }
}

export function writeModeString(key: string, value: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (value === null) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

export interface DailyGuardCounterState {
  sessionDate: string;
  count: number;
}

export function readDailyGuardCounter(
  base: 'dailyTrades' | 'dailyLosses',
  mode: TradingMode,
  todaySessionDate: string
): number {
  const key = MODE_STORAGE_KEYS[base](mode);
  const parsed = readModeJson<Partial<DailyGuardCounterState> | number | null>(key, null);
  if (parsed && typeof parsed === 'object') {
    if (parsed.sessionDate === todaySessionDate && Number.isFinite(Number(parsed.count))) {
      return Math.max(0, Math.floor(Number(parsed.count)));
    }
    return 0;
  }
  return 0;
}

export function writeDailyGuardCounter(
  base: 'dailyTrades' | 'dailyLosses',
  mode: TradingMode,
  todaySessionDate: string,
  count: number
): void {
  const key = MODE_STORAGE_KEYS[base](mode);
  writeModeJson(key, {
    sessionDate: todaySessionDate,
    count: Math.max(0, Math.floor(Number(count) || 0)),
  } satisfies DailyGuardCounterState);
}

export interface CooldownPartitionState {
  cooldownUntilMs: number;
  lastTriggerTsMs: number;
  bySymbol?: Record<string, number>;
  slBySymbol?: Record<string, number>;
  tpBySymbol?: Record<string, number>;
}

function sanitizeCooldownSymbolMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    const n = Number(v);
    if (k && Number.isFinite(n) && n > 0) {
      clean[k] = n;
    }
  }
  return clean;
}

export function readCooldownPartition(mode: TradingMode): CooldownPartitionState {
  const key = MODE_STORAGE_KEYS.cooldown(mode);
  const parsed = readModeJson<Partial<CooldownPartitionState> | null>(key, null);
  if (!parsed || typeof parsed !== 'object') {
    return { cooldownUntilMs: 0, lastTriggerTsMs: 0, bySymbol: {}, slBySymbol: {}, tpBySymbol: {} };
  }
  return {
    cooldownUntilMs: Number.isFinite(Number(parsed.cooldownUntilMs)) ? Number(parsed.cooldownUntilMs) : 0,
    lastTriggerTsMs: Number.isFinite(Number(parsed.lastTriggerTsMs)) ? Number(parsed.lastTriggerTsMs) : 0,
    bySymbol: sanitizeCooldownSymbolMap(parsed.bySymbol),
    slBySymbol: sanitizeCooldownSymbolMap(parsed.slBySymbol),
    tpBySymbol: sanitizeCooldownSymbolMap(parsed.tpBySymbol),
  };
}

export function getSymbolCooldownUntilMs(
  partition: CooldownPartitionState,
  symbolKey: string,
  kind: 'SL' | 'TP'
): number {
  const norm = normalizeAutoSymbolKey(symbolKey);
  const base = norm.replace(/USD$/, '');
  if (kind === 'SL') {
    return Math.max(
      Number(partition.slBySymbol?.[norm] || 0),
      Number(partition.slBySymbol?.[base] || 0),
      Number(partition.slBySymbol?.[symbolKey] || 0),
      Number(partition.bySymbol?.[norm] || 0),
      Number(partition.bySymbol?.[base] || 0),
      Number(partition.bySymbol?.[symbolKey] || 0)
    );
  }
  return Math.max(
    Number(partition.tpBySymbol?.[norm] || 0),
    Number(partition.tpBySymbol?.[base] || 0),
    Number(partition.tpBySymbol?.[symbolKey] || 0)
  );
}

export function writeCooldownPartition(mode: TradingMode, next: CooldownPartitionState): void {
  writeModeJson(MODE_STORAGE_KEYS.cooldown(mode), next);
}

export function resetPaperLocalStoragePartition(): string[] {
  if (typeof window === 'undefined') return [];
  const cleared: string[] = [];
  for (const key of PAPER_PARTITIONED_KEYS) {
    try {
      window.localStorage.removeItem(key);
      cleared.push(key);
    } catch {
      // Ignore individual removal failures
    }
  }
  try {
    // Also remove any dynamic *_paper keys without ever touching *_live keys
    for (let i = window.localStorage.length - 1; i >= 0; i--) {
      const k = window.localStorage.key(i);
      if (!k) continue;
      if (k.endsWith('_paper') && !cleared.includes(k)) {
        window.localStorage.removeItem(k);
        cleared.push(k);
      }
    }
    window.dispatchEvent(new CustomEvent(PAPER_DATA_RESET_EVENT, { detail: { cleared, ts: Date.now() } }));
  } catch {
    // Ignore storage enumeration failures
  }
  return cleared;
}

export function resetPaperDailyGuardLocalStorage(
  todaySessionDate?: string,
  meta?: { dailyGuardResetAt?: number; dailyGuard?: unknown }
): void {
  if (typeof window === 'undefined') return;
  const sessionDate = todaySessionDate || new Date().toISOString().slice(0, 10);
  const resetAt =
    meta && typeof meta.dailyGuardResetAt === 'number' && Number.isFinite(meta.dailyGuardResetAt)
      ? Math.floor(meta.dailyGuardResetAt)
      : Date.now();
  try {
    writeDailyGuardCounter('dailyTrades', 'PAPER', sessionDate, 0);
    writeDailyGuardCounter('dailyLosses', 'PAPER', sessionDate, 0);
    writeModeString(MODE_STORAGE_KEYS.consecutiveLosses('PAPER'), '0');
    window.dispatchEvent(
      new CustomEvent(PAPER_DAILY_GUARD_RESET_EVENT, {
        detail: {
          mode: 'PAPER',
          tradesToday: 0,
          dailyLosses: 0,
          consecutiveLosses: 0,
          dailyGuardResetAt: resetAt,
          dailyGuard: meta?.dailyGuard ?? null,
          sessionDate,
          ts: Date.now(),
        },
      })
    );
  } catch {
    // Ignore storage / event dispatch failures
  }
}

/**
 * Normalizes any Delta symbol (e.g. BTCUSDT, BTCUSD, C-BTC-90000-261226)
 * into a canonical per-symbol key (e.g. BTCUSD, ETHUSD, SOLUSD) for Options Lab maps.
 */
export function normalizeAutoSymbolKey(symbol?: string | null): string {
  const raw = String(symbol || '').trim().toUpperCase();
  if (!raw) return 'BTCUSD';
  const optMatch = raw.match(/^(?:C|P)-([A-Z0-9]+)-/);
  if (optMatch && optMatch[1]) return `${optMatch[1]}USD`;
  if (raw.startsWith('BTC')) return 'BTCUSD';
  if (raw.startsWith('ETH')) return 'ETHUSD';
  if (raw.startsWith('SOL')) return 'SOLUSD';
  if (raw.startsWith('XRP')) return 'XRPUSD';
  if (raw.endsWith('USDT')) return `${raw.slice(0, -4)}USD`;
  if (raw.endsWith('USD')) return raw;
  return `${raw}USD`;
}

/**
 * Extracts the underlying asset code (e.g. 'BTC', 'ETH', 'SOL') from an active options position
 * by inspecting its leg symbols first and falling back to position.symbol.
 */
export function getOptionPositionUnderlying(
  pos?: { symbol?: string; legs?: Array<{ symbol?: string }> } | null
): string {
  if (!pos) return '';
  const candidates: string[] = [];
  if (Array.isArray(pos.legs)) {
    for (const leg of pos.legs) {
      if (leg?.symbol) candidates.push(String(leg.symbol).trim().toUpperCase());
    }
  }
  if (pos.symbol) candidates.push(String(pos.symbol).trim().toUpperCase());
  for (const sym of candidates) {
    const optMatch = sym.match(/^(?:C|P)-([A-Z0-9]+)-/);
    if (optMatch && optMatch[1]) return optMatch[1];
    if (sym.startsWith('BTC') || sym.includes('-BTC-')) return 'BTC';
    if (sym.startsWith('ETH') || sym.includes('-ETH-')) return 'ETH';
    if (sym.startsWith('SOL') || sym.includes('-SOL-')) return 'SOL';
    if (sym.startsWith('XRP') || sym.includes('-XRP-')) return 'XRP';
  }
  return '';
}

export function readPerSymbolBoolMap(
  base: 'optionsAutoPilotBySymbol' | 'optionsAutoCprBySymbol',
  mode: TradingMode
): Record<string, boolean> {
  const key = MODE_STORAGE_KEYS[base](mode);
  const parsed = readModeJson<Record<string, unknown> | null>(key, null);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const clean: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(parsed)) {
    if (v === true) {
      clean[normalizeAutoSymbolKey(k)] = true;
    }
  }
  return clean;
}

export function writePerSymbolBool(
  base: 'optionsAutoPilotBySymbol' | 'optionsAutoCprBySymbol',
  mode: TradingMode,
  symbol: string,
  enabled: boolean
): Record<string, boolean> {
  const current = readPerSymbolBoolMap(base, mode);
  const symKey = normalizeAutoSymbolKey(symbol);
  const next: Record<string, boolean> = { ...current };
  if (enabled) {
    next[symKey] = true;
  } else {
    delete next[symKey];
  }
  writeModeJson(MODE_STORAGE_KEYS[base](mode), next);
  return next;
}

export const DEFAULT_SNIPER_AUTO_PAIRS: Record<string, boolean> = {
  BTCUSD: false,
  ETHUSD: false,
  SOLUSD: false,
  XRPUSD: false,
};

export function normalizeSniperPairKey(symbol?: string | null): string {
  const clean = String(symbol || 'BTCUSD')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (!clean) return 'BTCUSD';
  if (clean.endsWith('USDT')) return clean.slice(0, -1);
  if (clean.endsWith('USD')) return clean;
  return `${clean}USD`;
}

export function normalizeSniperAutoPairsMap(raw: unknown): Record<string, boolean> {
  const normalized: Record<string, boolean> = { ...DEFAULT_SNIPER_AUTO_PAIRS };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === 'boolean') {
        normalized[normalizeSniperPairKey(k)] = v;
      }
    }
  }
  return normalized;
}

export function readSniperAutoPairs(mode: TradingMode): Record<string, boolean> {
  const key = MODE_STORAGE_KEYS.sniperAutoPairs(mode);
  const parsed = readModeJson<Record<string, unknown> | null>(key, null);
  return normalizeSniperAutoPairsMap(parsed);
}

export function writeSniperAutoPairs(
  mode: TradingMode,
  map: Record<string, boolean>
): Record<string, boolean> {
  const normalized = normalizeSniperAutoPairsMap(map);
  writeModeJson(MODE_STORAGE_KEYS.sniperAutoPairs(mode), normalized);
  return normalized;
}

/**
 * Shared global closed-position suppression registry (15s TTL).
 * Must exceed deltaCache.ts's 8s /v2/positions/margined cache TTL so stale polls
 * in PortfolioContext, App.tsx, or WebSocket sync can never resurrect a closed position.
 */
export const POSITION_CLOSED_EVENT = 'delta:position-closed';
export const GLOBAL_POSITION_SUPPRESS_TTL_MS = 30_000;

const globalClosedPositionSuppressMap = new Map<string, number>();

function normalizeSuppressionToken(raw?: string | null): string {
  const clean = String(raw || '')
    .trim()
    .toUpperCase();
  if (!clean) return '';
  if (clean.endsWith('USDT') && !clean.startsWith('C-') && !clean.startsWith('P-')) {
    return clean.slice(0, -1);
  }
  return clean;
}

export function markGlobalPositionSuppressed(
  mode: TradingMode,
  identifiers: Array<string | number | null | undefined>,
  ttlMs: number = GLOBAL_POSITION_SUPPRESS_TTL_MS
): void {
  const expiresAt = Date.now() + ttlMs;
  const prefix = mode === 'LIVE' ? 'LIVE:' : 'PAPER:';
  for (const raw of identifiers) {
    const clean = String(raw ?? '').trim();
    if (!clean) continue;
    globalClosedPositionSuppressMap.set(`${prefix}${clean}`, expiresAt);
    globalClosedPositionSuppressMap.set(`${prefix}${clean.toUpperCase()}`, expiresAt);
    const norm = normalizeSuppressionToken(clean);
    if (norm) globalClosedPositionSuppressMap.set(`${prefix}${norm}`, expiresAt);
  }
}

export function clearGlobalPositionSuppressed(
  mode: TradingMode,
  identifiers: Array<string | number | null | undefined>
): void {
  const prefix = mode === 'LIVE' ? 'LIVE:' : 'PAPER:';
  for (const raw of identifiers) {
    const clean = String(raw ?? '').trim();
    if (!clean) continue;
    globalClosedPositionSuppressMap.delete(`${prefix}${clean}`);
    globalClosedPositionSuppressMap.delete(`${prefix}${clean.toUpperCase()}`);
    const norm = normalizeSuppressionToken(clean);
    if (norm) globalClosedPositionSuppressMap.delete(`${prefix}${norm}`);
  }
}

export function isGlobalPositionSuppressed(
  pos: {
    id?: string | null;
    symbol?: string | null;
    rawSymbol?: string | null;
    product_symbol?: string | null;
    product_id?: string | number | null;
    mode?: string | null;
  } | null | undefined,
  modeOverride?: TradingMode
): boolean {
  if (!pos) return false;
  const now = Date.now();
  const targetMode: TradingMode = modeOverride || (pos.mode === 'LIVE' ? 'LIVE' : 'PAPER');
  const prefix = targetMode === 'LIVE' ? 'LIVE:' : 'PAPER:';

  const posTokens = new Set<string>();
  const rawFields = [pos.id, pos.symbol, pos.rawSymbol, pos.product_symbol, pos.product_id];
  for (const f of rawFields) {
    const clean = String(f ?? '').trim();
    if (!clean) continue;
    posTokens.add(clean);
    posTokens.add(clean.toUpperCase());
    const norm = normalizeSuppressionToken(clean);
    if (norm) posTokens.add(norm);
  }

  for (const [fullKey, expiresAt] of globalClosedPositionSuppressMap.entries()) {
    if (now >= expiresAt) {
      globalClosedPositionSuppressMap.delete(fullKey);
      continue;
    }
    if (!fullKey.startsWith(prefix)) continue;
    const key = fullKey.slice(prefix.length);
    if (posTokens.has(key) || posTokens.has(key.toUpperCase())) {
      return true;
    }
    const normKey = normalizeSuppressionToken(key);
    if (normKey && posTokens.has(normKey)) {
      return true;
    }
  }
  return false;
}

export function dispatchPositionClosedEvent(
  mode: TradingMode,
  identifiers: Array<string | number | null | undefined>
): void {
  if (typeof window === 'undefined') return;
  const ids = identifiers
    .map((v) => String(v ?? '').trim())
    .filter(Boolean);
  try {
    window.dispatchEvent(
      new CustomEvent(POSITION_CLOSED_EVENT, {
        detail: { mode, ids, ts: Date.now() },
      })
    );
  } catch {
    // ignore
  }
}

export interface DedupeableClosedTrade {
  id?: string | null;
  positionId?: string | null;
  fillId?: string | null;
  symbol?: string | null;
  side?: string | null;
  size?: number | null;
  entryPrice?: number | null;
  exitPrice?: number | null;
  closedAt?: number | null;
  created_at?: string | null;
  mode?: string | null;
  reason?: string | null;
}

function getTradeClosedMs(t: DedupeableClosedTrade): number {
  if (typeof t.closedAt === 'number' && Number.isFinite(t.closedAt) && t.closedAt > 0) {
    return t.closedAt;
  }
  if (typeof t.created_at === 'string') {
    const parsed = Date.parse(t.created_at);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

function isLocalTempTradeId(id?: string | null): boolean {
  const s = String(id || '');
  return s.startsWith('th-local-') || s.startsWith('th-sniper-');
}

/**
 * Deduplicates closed trade history rows so a single manual/automated close never appears twice
 * (e.g. client `th-local-*` "Manual Close (Paper Demo)" + server `th-paper-*` "Position Closed").
 * Matches by:
 *   1. fillId (exact)
 *   2. id (exact)
 *   3. mode + positionId within 120s exit window
 *   4. mode + normalizedSymbol + side + roundedSize + roundedEntryPrice within 60s exit window
 */
export function dedupeClosedTrades<T extends DedupeableClosedTrade>(trades: T[]): T[] {
  if (!Array.isArray(trades) || trades.length <= 1) return Array.isArray(trades) ? [...trades] : [];

  const sorted = [...trades].sort((a, b) => {
    const aLocal = isLocalTempTradeId(a?.id) ? 1 : 0;
    const bLocal = isLocalTempTradeId(b?.id) ? 1 : 0;
    // Prefer server-authoritative rows over local temp rows when timestamps tie/overlap
    if (aLocal !== bLocal) return aLocal - bLocal;
    return getTradeClosedMs(b) - getTradeClosedMs(a);
  });

  const seenIds = new Set<string>();
  const seenFillIds = new Set<string>();
  const accepted: T[] = [];

  for (const t of sorted) {
    if (!t || typeof t !== 'object') continue;
    const fillId = String(t.fillId || '').trim();
    if (fillId && seenFillIds.has(fillId)) continue;
    const id = String(t.id || '').trim();
    if (id && seenIds.has(id)) continue;

    const mode = String(t.mode || 'LIVE').toUpperCase() === 'PAPER' ? 'PAPER' : 'LIVE';
    const posId = String(t.positionId || '').trim();
    const normSym = normalizeSuppressionToken(t.symbol);
    const side = String(t.side || '').toUpperCase();
    const size = Number(t.size || 0);
    const entryPx = Number(t.entryPrice || 0);
    const closedMs = getTradeClosedMs(t);

    const isDuplicate = accepted.some((existing) => {
      const exMode = String(existing.mode || 'LIVE').toUpperCase() === 'PAPER' ? 'PAPER' : 'LIVE';
      if (exMode !== mode) return false;
      const exClosedMs = getTradeClosedMs(existing);
      const timeDiffMs = Math.abs(closedMs - exClosedMs);

      const exPosId = String(existing.positionId || '').trim();
      if (posId && exPosId && posId === exPosId && timeDiffMs <= 120_000) {
        return true;
      }

      const exSym = normalizeSuppressionToken(existing.symbol);
      const exSide = String(existing.side || '').toUpperCase();
      const exSize = Number(existing.size || 0);
      const exEntry = Number(existing.entryPrice || 0);
      if (
        normSym &&
        exSym === normSym &&
        side &&
        exSide === side &&
        size > 0 &&
        Math.abs(size - exSize) <= Math.max(1e-6, size * 0.001) &&
        entryPx > 0 &&
        exEntry > 0 &&
        Math.abs(entryPx - exEntry) <= Math.max(0.01, entryPx * 0.0005) &&
        timeDiffMs <= 60_000
      ) {
        return true;
      }
      return false;
    });

    if (isDuplicate) continue;
    if (fillId) seenFillIds.add(fillId);
    if (id) seenIds.add(id);
    accepted.push(t);
  }

  return accepted.sort((a, b) => getTradeClosedMs(b) - getTradeClosedMs(a));
}

const manualCloseBarMemory = new Map<string, number>();

export function getManualCloseBarStorageKey(mode: TradingMode): string {
  return mode === 'LIVE' ? 'deltaai_manual_close_bar_live' : 'deltaai_manual_close_bar_paper';
}

export function getCurrent5mBarCloseTs(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 300_000) * 300_000;
}

export function recordManualCloseBarCooldown(
  mode: TradingMode,
  symbol: string,
  barCloseTs: number = getCurrent5mBarCloseTs()
): void {
  const normSym = normalizeSuppressionToken(symbol);
  if (!normSym) return;
  const targetMode: TradingMode = mode === 'LIVE' ? 'LIVE' : 'PAPER';
  const safeBarTs = Number.isFinite(barCloseTs) && barCloseTs > 0 ? Math.floor(barCloseTs) : getCurrent5mBarCloseTs();
  manualCloseBarMemory.set(`${targetMode}:${normSym}`, safeBarTs);
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      const storageKey = getManualCloseBarStorageKey(targetMode);
      const raw = localStorage.getItem(storageKey);
      const parsed = raw ? JSON.parse(raw) : {};
      const map: Record<string, number> = parsed && typeof parsed === 'object' ? { ...parsed } : {};
      map[normSym] = Math.max(Number(map[normSym] || 0), safeBarTs);
      localStorage.setItem(storageKey, JSON.stringify(map));
    } catch {
      // ignore storage errors
    }
  }
}

export function isBarInManualCloseCooldown(
  mode: TradingMode,
  symbol: string,
  barCloseTs: number = getCurrent5mBarCloseTs()
): boolean {
  const normSym = normalizeSuppressionToken(symbol);
  if (!normSym) return false;
  const targetMode: TradingMode = mode === 'LIVE' ? 'LIVE' : 'PAPER';
  const safeBarTs = Number.isFinite(barCloseTs) && barCloseTs > 0 ? Math.floor(barCloseTs) : getCurrent5mBarCloseTs();
  let lastClosedBarTs = Number(manualCloseBarMemory.get(`${targetMode}:${normSym}`) || 0);
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(getManualCloseBarStorageKey(targetMode));
      if (raw) {
        const parsed = JSON.parse(raw);
        const persistedTs = Number(parsed?.[normSym] || 0);
        if (Number.isFinite(persistedTs) && persistedTs > lastClosedBarTs) {
          lastClosedBarTs = persistedTs;
        }
      }
    } catch {
      // ignore storage errors
    }
  }
  return lastClosedBarTs > 0 && safeBarTs <= lastClosedBarTs;
}

export function readClearedAtWatermark(
  base: 'sniperAuditClearedAt' | 'tradeHistoryClearedAt',
  mode: TradingMode
): number {
  const key = MODE_STORAGE_KEYS[base](mode);
  const raw = readModeString(key, null);
  if (!raw) return 0;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function writeClearedAtWatermark(
  base: 'sniperAuditClearedAt' | 'tradeHistoryClearedAt',
  mode: TradingMode,
  tsMs: number | null
): void {
  const key = MODE_STORAGE_KEYS[base](mode);
  if (tsMs === null || !Number.isFinite(tsMs) || tsMs <= 0) {
    writeModeString(key, null);
    return;
  }
  writeModeString(key, String(Math.floor(tsMs)));
}



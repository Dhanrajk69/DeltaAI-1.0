import type { ChartOverlayPreferences, ChartPresetId } from './chartPresets';
import type { WsConnectionStatus } from '../hooks/useDeltaWebSocket';

/* ────────────────────────────── 1. DATA HEALTH MONITORING ────────────────────────────── */

export type ChartDataHealthStatus = 'LIVE' | 'DELAYED' | 'STALE' | 'DISCONNECTED';

export interface ChartDataHealthInput {
  wsStatus?: WsConnectionStatus | string;
  packetGapMs?: number;
  lastCandleTimeMs?: number | null;
  timeframe: string;
  nowMs?: number;
}

export interface ChartDataHealthResult {
  status: ChartDataHealthStatus;
  isStale: boolean;
  packetAgeSec: number;
  candleAgeSec: number | null;
  label: string;
  reason: string;
}

export function getTimeframeDurationMs(timeframe: string): number {
  const tf = String(timeframe || '5m').trim();
  const lower = tf.toLowerCase();
  if (lower === '1m') return 60_000;
  if (lower === '3m') return 180_000;
  if (lower === '5m') return 300_000;
  if (lower === '15m') return 900_000;
  if (lower === '30m') return 1_800_000;
  if (lower === '1h') return 3_600_000;
  if (lower === '2h') return 7_200_000;
  if (lower === '4h') return 14_400_000;
  if (lower === '1d') return 86_400_000;
  return 300_000;
}

export function evaluateChartDataHealth(input: ChartDataHealthInput): ChartDataHealthResult {
  const nowMs = typeof input.nowMs === 'number' && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const packetGapMs =
    typeof input.packetGapMs === 'number' && Number.isFinite(input.packetGapMs) && input.packetGapMs >= 0
      ? input.packetGapMs
      : 0;
  const packetAgeSec = Math.round(packetGapMs / 100) / 10;
  const tfMs = getTimeframeDurationMs(input.timeframe);
  const wsUpper = String(input.wsStatus || 'DISCONNECTED').toUpperCase();
  const isConnected = wsUpper === 'CONNECTED' || wsUpper === 'LIVE' || wsUpper === 'OPEN';

  const candleAgeSec =
    typeof input.lastCandleTimeMs === 'number' && Number.isFinite(input.lastCandleTimeMs) && input.lastCandleTimeMs > 0
      ? Math.max(0, Math.round((nowMs - input.lastCandleTimeMs) / 1000))
      : null;

  if (!isConnected) {
    return {
      status: 'DISCONNECTED',
      isStale: true,
      packetAgeSec,
      candleAgeSec,
      label: 'OFFLINE',
      reason: `WebSocket ${wsUpper} — market feed disconnected`,
    };
  }

  // Strict stale guard: packet age > 15s OR last candle older than 2.5x timeframe interval
  const maxCandleAgeMs = Math.max(tfMs * 2.5, 180_000);
  const delayedCandleAgeMs = Math.max(tfMs * 1.4, 90_000);

  if (packetGapMs >= 15_000) {
    return {
      status: 'STALE',
      isStale: true,
      packetAgeSec,
      candleAgeSec,
      label: 'STALE',
      reason: `No market packet for ${packetAgeSec.toFixed(1)}s`,
    };
  }

  if (candleAgeSec !== null && candleAgeSec * 1000 > maxCandleAgeMs) {
    return {
      status: 'STALE',
      isStale: true,
      packetAgeSec,
      candleAgeSec,
      label: 'STALE',
      reason: `Last candle is ${candleAgeSec}s old (exceeds ${input.timeframe} threshold)`,
    };
  }

  if (packetGapMs >= 5_000 || (candleAgeSec !== null && candleAgeSec * 1000 > delayedCandleAgeMs)) {
    return {
      status: 'DELAYED',
      isStale: false,
      packetAgeSec,
      candleAgeSec,
      label: 'DELAYED',
      reason:
        packetGapMs >= 5_000
          ? `Feed lag ${packetAgeSec.toFixed(1)}s`
          : `Candle age ${candleAgeSec}s`,
    };
  }

  return {
    status: 'LIVE',
    isStale: false,
    packetAgeSec,
    candleAgeSec,
    label: 'LIVE',
    reason: `Healthy feed (${packetAgeSec.toFixed(1)}s gap)`,
  };
}

/* ─────────────────────────── 2. ANNOTATION DENSITY & DECLUTTER ─────────────────────────── */

export type AnnotationDensity = 'COMPACT' | 'STANDARD' | 'FULL';

export type AnnotationLayerKey = 'bos' | 'choch' | 'swings' | 'liquidity' | 'orderBlocks' | 'fvgs' | 'displacement';

export const ANNOTATION_DENSITY_BUDGETS: Record<AnnotationDensity, Record<AnnotationLayerKey, number>> = {
  COMPACT: {
    bos: 2,
    choch: 2,
    swings: 4,
    liquidity: 2,
    orderBlocks: 2,
    fvgs: 2,
    displacement: 2,
  },
  STANDARD: {
    bos: 5,
    choch: 4,
    swings: 10,
    liquidity: 4,
    orderBlocks: 4,
    fvgs: 4,
    displacement: 5,
  },
  FULL: {
    bos: 20,
    choch: 16,
    swings: 40,
    liquidity: 12,
    orderBlocks: 12,
    fvgs: 12,
    displacement: 18,
  },
};

/**
 * Keeps the most recent N items for the given overlay layer and density budget.
 * Never mutates the source array.
 */
export function applyAnnotationDensityBudget<T>(
  items: readonly T[] | null | undefined,
  density: AnnotationDensity,
  layer: AnnotationLayerKey
): T[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const budget = ANNOTATION_DENSITY_BUDGETS[density]?.[layer] ?? ANNOTATION_DENSITY_BUDGETS.STANDARD[layer];
  if (items.length <= budget) return items.slice();
  return items.slice(items.length - budget);
}

/* ──────────────────────────── 3. PROFESSIONAL DRAWING TOOLKIT ──────────────────────────── */

export type ChartDrawingTool = 'SELECT' | 'TRENDLINE' | 'HLINE' | 'RANGE_BOX' | 'RR_LONG' | 'RR_SHORT';

export interface ChartDrawingPoint {
  time: number; // epoch ms
  price: number;
}

export interface ChartDrawingObject {
  id: string;
  symbol: string;
  tool: Exclude<ChartDrawingTool, 'SELECT'>;
  p1: ChartDrawingPoint;
  p2?: ChartDrawingPoint;
  color?: string;
  label?: string;
  createdAt: number;
}

const DRAWINGS_STORAGE_KEY = 'deltaai_chart_drawings_v1';
const MAX_DRAWINGS_PER_SYMBOL = 40;

function safeReadJson<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return (parsed ?? fallback) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota or private mode failures
  }
}

export function normalizeDrawingSymbolKey(symbol: string): string {
  return String(symbol || 'BTCUSDT')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function loadDrawingsForSymbol(symbol: string): ChartDrawingObject[] {
  const all = safeReadJson<Record<string, ChartDrawingObject[]>>(DRAWINGS_STORAGE_KEY, {});
  const list = all[normalizeDrawingSymbolKey(symbol)];
  if (!Array.isArray(list)) return [];
  return list.filter(
    (d) =>
      d &&
      typeof d.id === 'string' &&
      d.p1 &&
      typeof d.p1.time === 'number' &&
      typeof d.p1.price === 'number'
  );
}

export function saveDrawingsForSymbol(symbol: string, drawings: ChartDrawingObject[]): void {
  const all = safeReadJson<Record<string, ChartDrawingObject[]>>(DRAWINGS_STORAGE_KEY, {});
  const key = normalizeDrawingSymbolKey(symbol);
  all[key] = drawings.slice(-MAX_DRAWINGS_PER_SYMBOL);
  safeWriteJson(DRAWINGS_STORAGE_KEY, all);
}

export function clearDrawingsForSymbol(symbol: string): void {
  saveDrawingsForSymbol(symbol, []);
}

export function findGlobalIndexForTime(candles: readonly { time: number }[], timeMs: number): number {
  if (!candles.length) return 0;
  if (timeMs <= candles[0].time) return 0;
  const lastIdx = candles.length - 1;
  if (timeMs >= candles[lastIdx].time) return lastIdx;
  let lo = 0;
  let hi = lastIdx;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const t = candles[mid].time;
    if (t === timeMs) return mid;
    if (t < timeMs) lo = mid + 1;
    else hi = mid - 1;
  }
  if (lo === 0) return 0;
  if (lo >= candles.length) return lastIdx;
  return Math.abs(candles[lo].time - timeMs) < Math.abs(candles[lo - 1].time - timeMs) ? lo : lo - 1;
}

/* ─────────────────────────── 4. ISOLATED HISTORICAL BAR REPLAY ─────────────────────────── */

export const REPLAY_SPEEDS = [
  { label: '0.5x', ms: 1600 },
  { label: '1x', ms: 850 },
  { label: '2x', ms: 420 },
  { label: '4x', ms: 180 },
] as const;

/**
 * Strictly slices frozen historical candles up to `replayIndex` inclusive.
 * Guarantees ZERO look-ahead leakage during replay / visual backtesting.
 */
export function sliceReplayCandles<T>(frozenCandles: readonly T[], replayIndex: number): T[] {
  if (!Array.isArray(frozenCandles) || frozenCandles.length === 0) return [];
  const clamped = Math.max(0, Math.min(frozenCandles.length - 1, Math.floor(replayIndex)));
  return frozenCandles.slice(0, clamped + 1);
}

/* ───────────────────────── 5. PERSISTENT CHART LAYOUT WORKSPACES ───────────────────────── */

export interface ChartLayoutSnapshot {
  id: string;
  name: string;
  timeframe: string;
  chartType: 'CANDLES' | 'HOLLOW' | 'HEIKIN_ASHI' | 'LINE' | 'AREA';
  preset: ChartPresetId;
  overlayPrefs: ChartOverlayPreferences;
  annotationDensity: AnnotationDensity;
  crosshairMode: 'FREE' | 'MAGNET' | 'OFF';
  mtfSyncEnabled: boolean;
  createdAt: number;
}

const LAYOUTS_STORAGE_KEY = 'deltaai_chart_layouts_v1';
const MAX_SAVED_LAYOUTS = 20;

export function loadChartLayouts(): ChartLayoutSnapshot[] {
  const list = safeReadJson<ChartLayoutSnapshot[]>(LAYOUTS_STORAGE_KEY, []);
  if (!Array.isArray(list)) return [];
  return list.filter((l) => l && typeof l.id === 'string' && typeof l.name === 'string');
}

export function saveChartLayout(snapshot: ChartLayoutSnapshot): ChartLayoutSnapshot[] {
  const existing = loadChartLayouts().filter((l) => l.id !== snapshot.id && l.name !== snapshot.name);
  const next = [snapshot, ...existing].slice(0, MAX_SAVED_LAYOUTS);
  safeWriteJson(LAYOUTS_STORAGE_KEY, next);
  return next;
}

export function deleteChartLayout(id: string): ChartLayoutSnapshot[] {
  const next = loadChartLayouts().filter((l) => l.id !== id);
  safeWriteJson(LAYOUTS_STORAGE_KEY, next);
  return next;
}

/* ────────────────────── 6. CHART DIAGNOSTICS & AUDIT TRAIL (RING BUFFER) ────────────────────── */

export type ChartDiagnosticCategory =
  | 'SYMBOL'
  | 'TIMEFRAME'
  | 'HEALTH'
  | 'REPLAY'
  | 'DRAWING'
  | 'LAYOUT'
  | 'PRESET'
  | 'SYNC';

export interface ChartDiagnosticEvent {
  id: string;
  timestamp: number;
  category: ChartDiagnosticCategory;
  message: string;
  severity?: 'INFO' | 'WARN' | 'ERROR';
}

export const MAX_CHART_DIAGNOSTICS = 80;
const DIAGNOSTICS_STORAGE_KEY = 'deltaai_chart_diagnostics_v1';

export function appendChartDiagnosticEvent(
  events: readonly ChartDiagnosticEvent[],
  event: Omit<ChartDiagnosticEvent, 'id' | 'timestamp'> & { id?: string; timestamp?: number },
  maxEntries: number = MAX_CHART_DIAGNOSTICS
): ChartDiagnosticEvent[] {
  const nextEvent: ChartDiagnosticEvent = {
    id: event.id || `diag_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: event.timestamp ?? Date.now(),
    category: event.category,
    message: event.message,
    severity: event.severity || 'INFO',
  };
  const next = [nextEvent, ...events];
  return next.slice(0, Math.max(1, maxEntries));
}

export function loadChartDiagnostics(): ChartDiagnosticEvent[] {
  const list = safeReadJson<ChartDiagnosticEvent[]>(DIAGNOSTICS_STORAGE_KEY, []);
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_CHART_DIAGNOSTICS);
}

export function saveChartDiagnostics(events: readonly ChartDiagnosticEvent[]): void {
  safeWriteJson(DIAGNOSTICS_STORAGE_KEY, events.slice(0, MAX_CHART_DIAGNOSTICS));
}

/* ─────────────────────────── 7. MULTI-TIMEFRAME SYNC BUS ─────────────────────────── */

export const CHART_SYNC_EVENT = 'deltaai:chart-sync';

export interface ChartSyncPayload {
  sourceId: string;
  symbol: string;
  timeMs: number | null;
  price?: number | null;
  type: 'CROSSHAIR' | 'CLEAR';
}

export function broadcastChartSync(payload: ChartSyncPayload): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<ChartSyncPayload>(CHART_SYNC_EVENT, { detail: payload }));
}

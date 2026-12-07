import path from 'path';
import fs from 'fs';
import {
  calculateProfitLadder,
  buildStageSizingPlans,
  computeClosed5mEmaAtr,
  computeClosed5mEmaCrossover,
  computeClosed15mEmaAlignment,
  computeDynamicAtrSlAndContracts,
  computeFeeAdjustedBreakeven,
  computeStep1CushionedStopLoss,
  evaluateConsecutiveSameDirection5mBars,
  evaluateHybridRunnerStep4,
  HYBRID_RUNNER_MODE_FULL,
  type ProfitLadderSide,
} from '../utils/profitLadder';
import {
  getPairSpec,
  roundPriceToPairTick,
  computePairCoinQty,
  normalizeContractsInput,
  normalizeLotSizeByPair,
  computeAutoRiskMarginContracts,
} from '../utils/pairSpecs';
import type {
  StopLossWatchdogStore,
  SyncNativeStopLossDeps,
  SyncNativeStopLossResult,
} from './stopLossWatchdog';

// 24/7 Server-Side Autonomous Sniper & Hybrid Runner Execution Worker State
export interface ServerAutoEngineStatus {
  enabled: boolean;
  running: boolean;
  headlessActive: boolean;
  lastEngineTickAt: number;
  lastCheckMs: number;
  lastCycleDurationMs: number;
  totalCycles: number;
  armedPairs: string[];
  activeTier: string;
  tradingMode: 'PAPER' | 'LIVE';
  lastSignal?: any;
  lastGateEvaluation?: any;
  lastExecution?: any;
  lastError?: string;
  openPosition?: any;
  initialBaselineCandleTs?: number;
  lastProcessedClosedCandleTs?: number;
  latestClosedCandleCloseTs?: number;
  profitLadderState?: {
    symbol: string;
    side: ProfitLadderSide;
    entryPrice: number;
    markPrice: number;
    initialStopLoss: number;
    initialLots: number;
    currentLots: number;
    isSmallLotTrailMode: boolean;
    tp1: number;
    tp2: number;
    tp3: number;
    hitFlags: [boolean, boolean, boolean, boolean];
    highestStageReached: 0 | 1 | 2 | 3 | 4;
    protectedSlLabel: string;
    runnerActive: boolean;
    slFloor: number;
    activeTrailSl: number;
    ema9_5m: number;
    ema21_5m: number;
    atr5m: number;
    modeLabel: string;
    autoHedgeArmed?: boolean;
    hedgeStatus?: string;
    hedgeTriggerPrice?: number;
    hedgeSymbol?: string;
    hedgeActive?: boolean;
    updatedAt: number;
  } | null;
}

export interface ServerAutoEngineDeps {
  resolveCredentials?: () => {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    hasCredentials: boolean;
  };
  resolveProduct?: (rawSymbol: string) => {
    product_id: number;
    symbol: string;
    canonicalSymbol: string;
    contractValue: number;
    tickSize: number;
  };
  fetchSignedGet?: (
    apiKey: string,
    apiSecret: string,
    requestPathWithQuery: string,
    ttlMs?: number
  ) => Promise<{ ok: boolean; status: number; json: any }>;
  dispatchOrder?: (params: {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    orderPayload: Record<string, any>;
  }) => Promise<any>;
  editOrder?: (params: {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    orderId: number | string;
    productId: number;
    stopPrice: string;
    limitPrice?: string;
    size?: number;
    isBracketOrder?: boolean;
    bracketStopLossTriggerMethod?: string;
  }) => Promise<any>;
  cancelOrder?: (params: {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    orderId: number | string;
    productId: number;
  }) => Promise<any>;
  syncStopLoss?: (deps: SyncNativeStopLossDeps) => Promise<SyncNativeStopLossResult>;
  stopLossStore?: StopLossWatchdogStore;
  updateControlState?: (updater: (current: any) => Record<string, any>, updatedBy?: string) => any;
  loadConfig?: () => any;
  saveConfig?: (partial: any) => any;
  appendAuditLog?: (entry: any) => any;
  evaluateMacroBlackout?: (nowMs?: number) => {
    inBlackout: boolean;
    event: any;
    minutesUntilEvent: number | null;
    reason: string | null;
  };
}

interface PersistedRunnerRecord {
  key: string;
  symbol: string;
  side: ProfitLadderSide;
  entryPrice: number;
  initialStopLoss: number;
  initialLots: number;
  earlyBeRatcheted?: boolean;
  tp1Hit: boolean;
  tp2Hit: boolean;
  tp3Hit: boolean;
  tp4Hit: boolean;
  highestStageReached: 0 | 1 | 2 | 3 | 4;
  slFloor: number;
  activeTrailSl: number;
  lastRunner5mBarTime: number;
  activeStopOrderId?: number | string | null;
  updatedAt: number;
  hedgeTriggered?: boolean;
  hedgeActive?: boolean;
  hedgeUnwound?: boolean;
  hedgeSymbol?: string;
  hedgeSide?: 'LONG' | 'SHORT';
  hedgeLots?: number;
  hedgeEntryPrice?: number;
  hedgeTriggerPrice?: number;
  hedgeStatus?: string;
  originalStopLossBeforeHedge?: number;
  widenedStopLoss?: number;
  lastHedgeWaitLogTs?: number;
}

const DEFAULT_AUTO_PILOT_BY_PAIR: Record<string, boolean> = {
  BTCUSD: false,
  ETHUSD: false,
  SOLUSD: false,
  XRPUSD: false,
  DOGEUSD: false,
  AVAXUSD: false,
  PAXGUSD: false,
};

function normalizePairKey(symbol?: string): string {
  const clean = String(symbol || 'BTCUSD')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (!clean) return 'BTCUSD';
  if (clean.endsWith('USDT')) return clean.slice(0, -1);
  if (clean.endsWith('USD')) return clean;
  return `${clean}USD`;
}

function normalizeAutoPilotMap(raw: any): Record<string, boolean> {
  const normalized: Record<string, boolean> = { ...DEFAULT_AUTO_PILOT_BY_PAIR };
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'boolean') {
        normalized[normalizePairKey(k)] = v;
      }
    }
  }
  return normalized;
}

function clampAutoHedgeTriggerR(raw: any): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return -0.35;
  const neg = num > 0 ? -num : num;
  return +Math.max(-0.95, Math.min(-0.1, neg)).toFixed(2);
}

function roundToHalfTick(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  if (price >= 100) return Math.round(price * 2) / 2;
  if (price >= 1) return +(Math.round(price * 100) / 100).toFixed(2);
  return +(Math.round(price * 10000) / 10000).toFixed(4);
}

let serverAutoEngineStatus: ServerAutoEngineStatus = {
  enabled: false,
  running: false,
  headlessActive: true,
  lastEngineTickAt: 0,
  lastCheckMs: 0,
  lastCycleDurationMs: 0,
  totalCycles: 0,
  armedPairs: [],
  activeTier: 'MICRO_15',
  tradingMode: 'LIVE',
  profitLadderState: null,
};

export function getServerAutoEngineStatus(): ServerAutoEngineStatus {
  return { ...serverAutoEngineStatus };
}

export function setServerAutoEngineStatus(patch: Partial<ServerAutoEngineStatus>) {
  serverAutoEngineStatus = { ...serverAutoEngineStatus, ...patch };
}

function isOptionContractSymbol(sym: string): boolean {
  const upper = String(sym || '').trim().toUpperCase();
  return upper.startsWith('C-') || upper.startsWith('P-');
}

function getRunnerStateFilePath(dataDir: string): string {
  return path.join(dataDir, 'analytics', 'hybrid-runner-state.json');
}

function loadRunnerStateMap(dataDir: string): Record<string, PersistedRunnerRecord> {
  const filePath = getRunnerStateFilePath(dataDir);
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, PersistedRunnerRecord>;
    }
  } catch {
    // Non-fatal: start fresh map on corrupted file
  }
  return {};
}

function saveRunnerStateMapAtomic(dataDir: string, map: Record<string, PersistedRunnerRecord>): void {
  const filePath = getRunnerStateFilePath(dataDir);
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(map, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err: any) {
    console.warn('[ServerAutoEngine] Failed to persist hybrid runner state:', err?.message || err);
  }
}

function buildPositionKey(symbol: string, side: ProfitLadderSide, entryPrice: number): string {
  return `${symbol.toUpperCase()}:${side}:${entryPrice.toFixed(2)}`;
}

function compute15mAdx(rawCandles15m: any[]): number {
  if (!Array.isArray(rawCandles15m) || rawCandles15m.length < 28) return 25;
  const closes = rawCandles15m.map((c) => Number(c.close || c.c || 0));
  const highs = rawCandles15m.map((c) => Number(c.high || c.h || 0));
  const lows = rawCandles15m.map((c) => Number(c.low || c.l || 0));

  const n = closes.length;
  const trArr: number[] = [];
  const plusDmArr: number[] = [];
  const minusDmArr: number[] = [];

  for (let i = 1; i < n; i++) {
    const high = highs[i];
    const low = lows[i];
    const prevHigh = highs[i - 1];
    const prevLow = lows[i - 1];
    const prevClose = closes[i - 1];

    const tr = Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose));
    trArr.push(tr);

    const upMove = high - prevHigh;
    const downMove = prevLow - low;
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;
    plusDmArr.push(plusDm);
    minusDmArr.push(minusDm);
  }

  const period = 14;
  if (trArr.length < period * 2) return 25;

  let trSmooth = trArr.slice(0, period).reduce((a, b) => a + b, 0);
  let plusDmSmooth = plusDmArr.slice(0, period).reduce((a, b) => a + b, 0);
  let minusDmSmooth = minusDmArr.slice(0, period).reduce((a, b) => a + b, 0);

  const dxArr: number[] = [];
  for (let i = period; i < trArr.length; i++) {
    trSmooth = trSmooth - trSmooth / period + trArr[i];
    plusDmSmooth = plusDmSmooth - plusDmSmooth / period + plusDmArr[i];
    minusDmSmooth = minusDmSmooth - minusDmSmooth / period + minusDmArr[i];

    const plusDi = trSmooth > 0 ? (plusDmSmooth / trSmooth) * 100 : 0;
    const minusDi = trSmooth > 0 ? (minusDmSmooth / trSmooth) * 100 : 0;
    const diSum = plusDi + minusDi;
    const dx = diSum > 0 ? (Math.abs(plusDi - minusDi) / diSum) * 100 : 0;
    dxArr.push(dx);
  }

  if (dxArr.length < period) return 25;
  let adx = dxArr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < dxArr.length; i++) {
    adx = (adx * (period - 1) + dxArr[i]) / period;
  }
  return Number.isFinite(adx) ? Math.round(adx * 10) / 10 : 25;
}

function computeDailyCpr(
  rawCandles15m: any[],
  fallbackPrice: number
): { cprLow: number; cprHigh: number; pivot: number; cprWidthPct: number; insideCpr: (px: number) => boolean } {
  if (!Array.isArray(rawCandles15m) || rawCandles15m.length < 10) {
    return { cprLow: 0, cprHigh: 0, pivot: fallbackPrice || 0, cprWidthPct: 0, insideCpr: () => false };
  }
  const slice = rawCandles15m.slice(-96);
  let high = 0;
  let low = Infinity;
  for (const c of slice) {
    const h = Number(c.high || c.h || 0);
    const l = Number(c.low || c.l || 0);
    if (h > high) high = h;
    if (l < low && l > 0) low = l;
  }
  const lastClose = Number(slice[slice.length - 1]?.close || slice[slice.length - 1]?.c || fallbackPrice);
  if (high <= low || low === Infinity) {
    return { cprLow: 0, cprHigh: 0, pivot: fallbackPrice || 0, cprWidthPct: 0, insideCpr: () => false };
  }
  const pivot = (high + low + lastClose) / 3;
  const bc = (high + low) / 2;
  const tc = (pivot - bc) + pivot;
  const cprLow = Math.min(bc, tc);
  const cprHigh = Math.max(bc, tc);
  const cprWidthPct = pivot > 0 ? +(((cprHigh - cprLow) / pivot) * 100).toFixed(3) : 0;
  return {
    cprLow,
    cprHigh,
    pivot,
    cprWidthPct,
    insideCpr: (px: number) => px >= cprLow && px <= cprHigh,
  };
}

function compute5mRsi(rawCandles5m: any[], period = 14): number {
  if (!Array.isArray(rawCandles5m) || rawCandles5m.length < period + 2) return 50;
  // Normalize oldest -> newest excluding forming candle
  const sorted = [...rawCandles5m].sort((a, b) => Number(a.time || 0) - Number(b.time || 0));
  const closed = sorted.slice(0, -1);
  if (closed.length < period + 1) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = closed.length - period; i < closed.length; i++) {
    const diff = Number(closed[i].close || closed[i].c || 0) - Number(closed[i - 1].close || closed[i - 1].c || 0);
    if (diff > 0) gains += diff;
    else losses -= diff;
  }
  const avgGain = gains / period;
  const avgLoss = losses / period;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return +(100 - 100 / (1 + rs)).toFixed(1);
}

function compute15mEma50(rawCandles15m: any[], fallbackPrice: number): number {
  if (!Array.isArray(rawCandles15m) || rawCandles15m.length < 5) return fallbackPrice;
  const sorted = [...rawCandles15m].sort((a, b) => Number(a.time || 0) - Number(b.time || 0));
  const closes = sorted.map((c) => Number(c.close || c.c || fallbackPrice)).filter((v) => v > 0);
  if (closes.length === 0) return fallbackPrice;
  const k = 2 / (50 + 1);
  let ema = closes[0];
  for (let i = 1; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
  }
  return +ema.toFixed(2);
}

function evaluateServerCamarillaSnapback25(
  rawCandles5m: any[],
  rawCandles15m: any[],
  closedClose: number,
  closedVwap: number,
  ema21_5m: number,
  atr5m: number
): {
  longSnapback: boolean;
  shortSnapback: boolean;
  zoneHit: string;
  rejectionPattern: string;
  rsi5m: number;
  slDist: number;
  tp1Target: number;
  tp2Target: number;
} {
  const rsi5m = compute5mRsi(rawCandles5m, 14);
  const slice15m = Array.isArray(rawCandles15m) && rawCandles15m.length >= 10 ? rawCandles15m.slice(-96) : rawCandles5m.slice(-96);
  let pdh = closedClose * 1.01;
  let pdl = closedClose * 0.99;
  if (slice15m.length > 0) {
    let hi = 0;
    let lo = Infinity;
    for (const c of slice15m) {
      const h = Number(c.high || c.h || 0);
      const l = Number(c.low || c.l || 0);
      if (h > hi) hi = h;
      if (l < lo && l > 0) lo = l;
    }
    if (hi > lo && lo < Infinity) {
      pdh = hi;
      pdl = lo;
    }
  }
  const range = Math.max(pdh - pdl, closedClose * 0.005);
  const pivotP = +((pdh + pdl + closedClose) / 3).toFixed(2);
  const h3 = +(closedClose + (range * 1.1) / 4).toFixed(2);
  const h4 = +(closedClose + (range * 1.1) / 2).toFixed(2);
  const l3 = +(closedClose - (range * 1.1) / 4).toFixed(2);
  const l4 = +(closedClose - (range * 1.1) / 2).toFixed(2);

  const sorted5m = [...rawCandles5m].sort((a, b) => Number(a.time || 0) - Number(b.time || 0));
  const closedBars = sorted5m.slice(0, -1);
  const lastBar = closedBars[closedBars.length - 1] || {};
  const prevBar = closedBars[closedBars.length - 2] || lastBar;

  const open = Number(lastBar.open || lastBar.o || closedClose);
  const high = Number(lastBar.high || lastBar.h || closedClose);
  const low = Number(lastBar.low || lastBar.l || closedClose);
  const close = Number(lastBar.close || lastBar.c || closedClose);
  const prevOpen = Number(prevBar.open || prevBar.o || open);
  const prevClose = Number(prevBar.close || prevBar.c || close);

  const body = Math.abs(close - open);
  const barRange = Math.max(high - low, 0.01);
  const lowerWick = Math.min(open, close) - low;
  const upperWick = high - Math.max(open, close);

  const isPinBull = lowerWick >= barRange * 0.45 && close >= open;
  const isPinBear = upperWick >= barRange * 0.45 && close <= open;
  const isEngBull = close > open && prevClose < prevOpen && close >= prevOpen && body >= Math.abs(prevClose - prevOpen) * 0.8;
  const isEngBear = close < open && prevClose > prevOpen && close <= prevOpen && body >= Math.abs(prevClose - prevOpen) * 0.8;

  const safeAtr = atr5m > 0 ? atr5m : closedClose * 0.003;
  const nearTol = safeAtr * 0.65;

  const nearL3 = Math.abs(low - l3) <= nearTol || low <= l3;
  const nearL4 = Math.abs(low - l4) <= nearTol || low <= l4;
  const nearPDL = Math.abs(low - pdl) <= nearTol || low <= pdl;

  const nearH3 = Math.abs(high - h3) <= nearTol || high >= h3;
  const nearH4 = Math.abs(high - h4) <= nearTol || high >= h4;
  const nearPDH = Math.abs(high - pdh) <= nearTol || high >= pdh;

  const longZone = nearL4 ? 'L4' : nearPDL ? 'PDL' : nearL3 ? 'L3' : 'NONE';
  const shortZone = nearH4 ? 'H4' : nearPDH ? 'PDH' : nearH3 ? 'H3' : 'NONE';

  const longSnapback = longZone !== 'NONE' && (isPinBull || isEngBull) && rsi5m <= 32;
  const shortSnapback = shortZone !== 'NONE' && (isPinBear || isEngBear) && rsi5m >= 68;

  const slDist = +(0.5 * safeAtr).toFixed(2);
  const tp1Target = closedVwap > 0 ? +closedVwap.toFixed(2) : +ema21_5m.toFixed(2);
  const tp2Target = pivotP;

  return {
    longSnapback,
    shortSnapback,
    zoneHit: longSnapback ? longZone : shortSnapback ? shortZone : 'NONE',
    rejectionPattern: longSnapback
      ? isPinBull
        ? 'PIN+'
        : 'ENG+'
      : shortSnapback
      ? isPinBear
        ? 'PIN-'
        : 'ENG-'
      : 'NONE',
    rsi5m,
    slDist,
    tp1Target,
    tp2Target,
  };
}

/**
 * Initializes the 24/7 server-side execution worker loop in Node.js Express.
 * Runs every 10 seconds non-overlapping when controlState.perpAutoMode === true,
 * managing the 4-Stage Profit Ladder & Hybrid Runner (25%x4, <4ct SL ratchet,
 * TP2 floor lock, 5m 9 EMA monotonic trail via PUT /v2/orders, and immediate
 * market reduce-only exit via POST /v2/orders on Opposite 9/21 EMA Cross or Trail SL breach).
 */
export function initServerAutoEngine(
  _app: any,
  loadControlState: () => any,
  deltaFetch: (url: string, opts?: any) => Promise<any>,
  DATA_DIR: string,
  deps: ServerAutoEngineDeps = {}
) {
  console.log('[ServerAutoEngine] Initializing 24/7 autonomous execution & Hybrid Runner worker loop...');

  let isWorkerBusy = false;
  let isExecutingOrder = false;
  const runnerStateMap: Record<string, PersistedRunnerRecord> = loadRunnerStateMap(DATA_DIR);

  const persistControlPatch = (
    updater: (cur: any) => Record<string, any>,
    updatedBy = 'server-auto-engine'
  ) => {
    if (deps.updateControlState) {
      try {
        return deps.updateControlState(updater, updatedBy);
      } catch (err: any) {
        console.warn('[ServerAutoEngine] updateControlState failed, falling back to atomic disk write:', err?.message || err);
      }
    }
    const ctrlStatePath = path.join(DATA_DIR, 'control-state.json');
    try {
      let cur: any = {};
      if (fs.existsSync(ctrlStatePath)) {
        cur = JSON.parse(fs.readFileSync(ctrlStatePath, 'utf8'));
      }
      const patch = updater(cur) || {};
      const next = {
        ...cur,
        ...patch,
        version: (Number(cur?.version || 0) + 1),
        updatedAt: new Date().toISOString(),
        updatedBy,
      };
      const tmpPath = `${ctrlStatePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), 'utf8');
      fs.renameSync(tmpPath, ctrlStatePath);
      return next;
    } catch (err: any) {
      console.warn('[ServerAutoEngine] Failed to persist control-state patch:', err?.message || err);
      return null;
    }
  };

  // Snapshot latest closed 5m candle timestamp at server startup so restarts never trigger on historical candles
  const startupBaselineCandleTs = Math.floor(Date.now() / 300_000) * 300_000;
  let needsStartupCandleSnapshot = true;
  let latestObservedClosedCandleCloseTs = startupBaselineCandleTs;
  let prevPerpAutoMode = Boolean(loadControlState()?.perpAutoMode);

  persistControlPatch((cur) => ({
    initialBaselineCandleTs: Math.max(Number(cur?.initialBaselineCandleTs || 0), startupBaselineCandleTs),
  }), 'server-startup-baseline');
  serverAutoEngineStatus.initialBaselineCandleTs = Math.max(
    Number(loadControlState()?.initialBaselineCandleTs || 0),
    startupBaselineCandleTs
  );

  const resolveCredentialsSafe = () => {
    if (deps.resolveCredentials) {
      return deps.resolveCredentials();
    }
    const configPath = path.join(DATA_DIR, '.deltaai-server-config.json');
    let apiKey = process.env.DELTA_API_KEY || '';
    let apiSecret = process.env.DELTA_API_SECRET || '';
    if (fs.existsSync(configPath)) {
      try {
        const sc = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        if (sc?.apiKey) apiKey = sc.apiKey;
        if (sc?.apiSecret) apiSecret = sc.apiSecret;
      } catch {
        // ignore parse errors
      }
    }
    return {
      apiKey: String(apiKey).trim(),
      apiSecret: String(apiSecret).trim(),
      environment: 'PROD' as const,
      hasCredentials: Boolean(apiKey && apiSecret),
    };
  };

  /**
   * Ratchets live exchange Stop-Loss using signed PUT /v2/orders when an open
   * stop_loss_order exists, automatically falling back to syncNativeExchangeStopLoss
   * so protection is never dropped.
   */
  const ratchetExchangeStopLoss = async (params: {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    symbol: string;
    productId: number;
    side: ProfitLadderSide;
    remainingContracts: number;
    stopLossPrice: number;
    entryPrice: number;
    record: PersistedRunnerRecord;
  }): Promise<boolean> => {
    const {
      apiKey,
      apiSecret,
      environment,
      symbol,
      productId,
      side,
      remainingContracts,
      stopLossPrice,
      entryPrice,
      record,
    } = params;

    if (!Number.isFinite(stopLossPrice) || stopLossPrice <= 0 || !Number.isFinite(productId) || productId <= 0) {
      return false;
    }

    // ROUND STRICTLY TO 0.5 TICK SIZE FOR BTCUSD: Math.round(price * 2) / 2
    const roundedStop = Math.round(stopLossPrice * 2) / 2;
    const stopPriceStr = roundedStop.toFixed(1);
    const safeContracts = Math.max(1, Math.floor(remainingContracts));

    // 1. Try editing an existing open stop_loss_order in place via signed PUT /v2/orders
    if (deps.editOrder && deps.fetchSignedGet) {
      try {
        let stopOrderId = record.activeStopOrderId ?? null;
        let matchedStopOrder: any = null;
        if (!stopOrderId) {
          const openOrdersRes = await deps.fetchSignedGet(
            apiKey,
            apiSecret,
            `/v2/orders?state=open&product_id=${encodeURIComponent(String(productId))}`
          );
          const ordersList = Array.isArray(openOrdersRes?.json?.result)
            ? openOrdersRes.json.result
            : [];
          const existingStop = ordersList.find((o: any) => {
            const stopType = String(o?.stop_order_type || '').toLowerCase();
            const orderType = String(o?.order_type || '').toLowerCase();
            const isCloseSide = side === 'LONG' ? o?.side === 'sell' : o?.side === 'buy';
            const isBracket = Boolean(o?.is_bracket_order || o?.bracket_order || o?.bracket_stop_loss_price);
            return isCloseSide && (stopType === 'stop_loss_order' || orderType.includes('stop') || isBracket);
          });
          if (existingStop?.id) {
            stopOrderId = existingStop.id;
            matchedStopOrder = existingStop;
          }
        }

        if (stopOrderId) {
          const isBracket = Boolean(
            matchedStopOrder?.is_bracket_order ||
            matchedStopOrder?.bracket_order ||
            matchedStopOrder?.bracket_stop_loss_price
          );
          const editRes = await deps.editOrder({
            apiKey,
            apiSecret,
            environment,
            orderId: stopOrderId,
            productId,
            stopPrice: stopPriceStr,
            size: safeContracts,
            isBracketOrder: isBracket,
            bracketStopLossTriggerMethod: matchedStopOrder?.stop_trigger_method || 'mark_price',
          });
          if (editRes?.ok) {
            record.activeStopOrderId = editRes.orderId ?? stopOrderId;
            record.activeTrailSl = roundedStop;
            if (deps.stopLossStore) {
              const existingStop = deps.stopLossStore.getStop(symbol);
              deps.stopLossStore.upsertStop({
                symbol,
                canonicalSymbol: symbol.endsWith('USD') ? `${symbol}T` : symbol,
                productId,
                side,
                contracts: safeContracts,
                entryPrice,
                stopLossPrice: roundedStop,
                initialRiskPerUnit:
                  existingStop?.initialRiskPerUnit || Math.max(Math.abs(entryPrice - record.initialStopLoss), entryPrice * 0.0025),
                slOrderId: record.activeStopOrderId,
                updatedAt: Date.now(),
                mode: 'LIVE',
              });
            }
            if (deps.saveConfig) {
              deps.saveConfig({
                lockedLadderState: {
                  positionKey: record.key,
                  highestStepReached: record.highestStageReached,
                  lockedStopLoss: roundedStop,
                },
              });
            }
            if (deps.appendAuditLog) {
              deps.appendAuditLog({
                type: 'SL_RATCHET',
                category: 'PROFIT_LADDER',
                title: `PROFIT LADDER STEP ${record.highestStageReached} LOCKED`,
                message: `Stop-Loss ratcheted to $${roundedStop.toFixed(1)} (0.5 tick) on Delta Exchange India for ${symbol} ${side}`,
                symbol,
                side,
                contracts: safeContracts,
                newStopLoss: roundedStop,
                stage: record.highestStageReached,
                mode: 'LIVE',
                timestamp: Date.now(),
              });
            }
            return true;
          }
        }
      } catch {
        // Fall through to full cancel+replace native SL sync below
      }
    }

    // 2. Fallback: native cancel + replace via syncNativeExchangeStopLoss
    if (deps.syncStopLoss && deps.stopLossStore && deps.fetchSignedGet && deps.cancelOrder && deps.dispatchOrder) {
      try {
        const syncRes = await deps.syncStopLoss({
          apiKey,
          apiSecret,
          environment,
          productSymbol: symbol,
          canonicalSymbol: symbol.endsWith('USD') ? `${symbol}T` : symbol,
          productId,
          positionSide: side,
          remainingContracts: safeContracts,
          stopLossPrice: roundedStop,
          entryPrice,
          store: deps.stopLossStore,
          fetchSignedGet: deps.fetchSignedGet,
          cancelOrder: deps.cancelOrder,
          dispatchOrder: deps.dispatchOrder,
        });
        if (syncRes?.ok) {
          record.activeStopOrderId = syncRes.orderId ?? record.activeStopOrderId ?? null;
          record.activeTrailSl = roundedStop;
          if (deps.saveConfig) {
            deps.saveConfig({
              lockedLadderState: {
                positionKey: record.key,
                highestStepReached: record.highestStageReached,
                lockedStopLoss: roundedStop,
              },
            });
          }
          if (deps.appendAuditLog) {
            deps.appendAuditLog({
              type: 'SL_RATCHET',
              category: 'PROFIT_LADDER',
              title: `PROFIT LADDER STEP ${record.highestStageReached} LOCKED`,
              message: `Stop-Loss synced to $${roundedStop.toFixed(1)} (0.5 tick) on Delta Exchange India for ${symbol} ${side}`,
              symbol,
              side,
              contracts: safeContracts,
              newStopLoss: roundedStop,
              stage: record.highestStageReached,
              mode: 'LIVE',
              timestamp: Date.now(),
            });
          }
          return true;
        }
      } catch (err: any) {
        console.warn('[ServerAutoEngine] syncStopLoss fallback error:', err?.message || err);
      }
    }

    return false;
  };

  let lastScanAuditTs = 0;
  const HEADLESS_WORKER_INTERVAL_MS = 5000;

  const runHeadlessEngineCycle = async () => {
    if (isWorkerBusy) return;
    isWorkerBusy = true;
    const startMs = Date.now();
    // Always update headless heartbeat immediately on every 5-second tick
    serverAutoEngineStatus.headlessActive = true;
    serverAutoEngineStatus.lastEngineTickAt = startMs;
    serverAutoEngineStatus.lastCheckMs = startMs;
    serverAutoEngineStatus.totalCycles += 1;

    try {
      const creds = resolveCredentialsSafe();
      const ctrl = loadControlState();
      const cfg = deps.loadConfig ? deps.loadConfig() : {};
      const tradingMode =
        ctrl?.tradingMode === 'PAPER' ? 'PAPER' : creds.hasCredentials ? 'LIVE' : 'PAPER';

      // AUTOMATIC DAILY SESSION NORMALISATION (00:00 UTC / 05:30 AM IST)
      const curSession = new Date().toISOString().slice(0, 10);
      const recordedSession = String(cfg?.killSwitchSessionDate || ctrl?.killSwitchSessionDate || '');
      const isManualHardLock = Boolean(cfg?.manualHardLock || ctrl?.manualHardLock);

      if (recordedSession && recordedSession !== curSession && !isManualHardLock) {
        const needsReset = Boolean(
          ctrl?.killSwitchActive ||
          cfg?.isKillSwitchActive ||
          ctrl?.threeSlLocked ||
          (ctrl?.consecutiveSlCount && ctrl.consecutiveSlCount > 0) ||
          (cfg?.consecutiveLosses && cfg.consecutiveLosses > 0)
        );

        if (needsReset) {
          console.log(
            `[ServerAutoEngine] Session boundary reached (${recordedSession} -> ${curSession}). Auto-normalising Kill Switch & 3-SL lock at 05:30 AM IST (00:00 UTC).`
          );
          persistControlPatch(
            () => ({
              killSwitchActive: false,
              threeSlLocked: false,
              consecutiveSlCount: 0,
              lastStopLossTs: 0,
              lastTakeProfitTs: 0,
              slTimestamps24h: [],
              killSwitchActivatedAt: null,
              killSwitchSessionDate: curSession,
            }),
            'server-daily-normalisation'
          );

          if (deps.saveConfig) {
            deps.saveConfig({
              isKillSwitchActive: false,
              circuitBreakerTripped: false,
              circuitBreakerReason: null,
              consecutiveLosses: 0,
              killSwitchSessionDate: curSession,
            });
          }

          if (deps.appendAuditLog) {
            deps.appendAuditLog({
              type: 'AUTO_SESSION_NORMALISATION',
              category: 'CIRCUIT_BREAKER',
              title: 'SESSION 05:30 AM IST AUTO-NORMALISATION',
              message: `New trading session ${curSession} started (05:30 AM IST / 00:00 UTC rollover). Auto-normalised Kill Switch and reset loss counters.`,
              mode: tradingMode,
              timestamp: Date.now(),
            });
          }
        }
      }

      // Strictly read per-pair autoPilotByPair ONLY — NO legacy global autoPilotArmed override
      const autoPilotByPair = normalizeAutoPilotMap(cfg?.autoPilotByPair);
      const armedPairs = Object.entries(autoPilotByPair)
        .filter(([_, armed]) => armed === true)
        .map(([p]) => normalizePairKey(p));
      const autoHedgeArmed = Boolean(ctrl?.autoHedgeShieldArmed || cfg?.autoHedgeShieldArmed);
      const autoHedgeTriggerR = clampAutoHedgeTriggerR(cfg?.autoHedgeTriggerR ?? -0.35);
      const hasAnyArmedPair = armedPairs.length > 0;
      const killSwitch = Boolean(ctrl?.killSwitchActive || cfg?.isKillSwitchActive);
      const threeSlLocked = Boolean(ctrl?.threeSlLocked || (ctrl?.consecutiveSlCount && ctrl.consecutiveSlCount >= 3));
      const activeTier = String(ctrl?.sniperTier || 'MICRO_15');
      const activeStrategyMode = String(
        ctrl?.sniperStrategyMode || cfg?.activeStrategyMode || 'UNIFIED_MTF_PULLBACK'
      );
      const serverRiskSettings = cfg?.riskSettings || {};
      const lotConfig = {
        capitalAllocationMode:
          cfg?.capitalAllocationMode === 'fixed_lots' ||
          cfg?.lotConfig?.capitalAllocationMode === 'fixed_lots' ||
          cfg?.allocationMode === 'fixed_lots'
            ? 'fixed_lots'
            : 'risk_margin',
        allocationMode:
          cfg?.allocationMode ||
          cfg?.lotConfig?.allocationMode ||
          serverRiskSettings?.allocationMode ||
          'risk_margin',
        lotSizeByPair: normalizeLotSizeByPair(
          cfg?.lotSizeByPair || cfg?.lotConfig?.lotSizeByPair || serverRiskSettings?.lotSizeByPair,
          Number(cfg?.fixedLots || cfg?.lotConfig?.fixedLots || 10)
        ),
        fixedLots: normalizeContractsInput(
          cfg?.fixedLots ?? cfg?.lotConfig?.fixedLots ?? 10,
          'BTCUSD',
          10
        ),
        maxRiskPerTradePct: Number(serverRiskSettings?.maxRiskPerTradePct || 1.0),
        defaultLeverage: Number(
          serverRiskSettings?.defaultLeverage ||
            serverRiskSettings?.globalLeverage ||
            cfg?.globalLeverage ||
            10
        ),
      };

      serverAutoEngineStatus.enabled = hasAnyArmedPair;
      serverAutoEngineStatus.armedPairs = armedPairs;
      serverAutoEngineStatus.tradingMode = tradingMode;
      serverAutoEngineStatus.activeTier = activeTier;
      serverAutoEngineStatus.initialBaselineCandleTs = Number(ctrl?.initialBaselineCandleTs || startupBaselineCandleTs);
      serverAutoEngineStatus.lastProcessedClosedCandleTs = Number(ctrl?.lastProcessedClosedCandleTs || 0);

      // Snapshot fresh baseline when Auto-Pilot transitions from 0 armed pairs -> >=1 armed pair
      if (hasAnyArmedPair && !prevPerpAutoMode) {
        const armBaselineTs = Math.max(
          Math.floor(Date.now() / 300_000) * 300_000,
          latestObservedClosedCandleCloseTs,
          Number(ctrl?.initialBaselineCandleTs || 0)
        );
        persistControlPatch(() => ({ initialBaselineCandleTs: armBaselineTs }), 'server-arm-baseline');
        serverAutoEngineStatus.initialBaselineCandleTs = armBaselineTs;
        prevPerpAutoMode = true;
        serverAutoEngineStatus.lastEngineTickAt = Date.now();
        serverAutoEngineStatus.lastCheckMs = startMs;
        serverAutoEngineStatus.lastCycleDurationMs = Date.now() - startMs;
        return;
      }
      prevPerpAutoMode = hasAnyArmedPair;

      if ((!hasAnyArmedPair && !autoHedgeArmed) || killSwitch || threeSlLocked) {
        serverAutoEngineStatus.running = false;
        serverAutoEngineStatus.lastEngineTickAt = Date.now();
        serverAutoEngineStatus.lastCheckMs = startMs;
        serverAutoEngineStatus.lastCycleDurationMs = Date.now() - startMs;
        return;
      }

      serverAutoEngineStatus.running = true;

      const baseUrl =
        creds.environment === 'TESTNET'
          ? 'https://cdn-ind.testnet.deltaex.org'
          : 'https://api.india.delta.exchange';

      // 1. Fetch authenticated open live positions from Delta Exchange India
      let openPerpPositions: any[] = [];
      if (tradingMode === 'LIVE' && creds.hasCredentials && deps.fetchSignedGet) {
        try {
          const posRes = await deps.fetchSignedGet(
            creds.apiKey,
            creds.apiSecret,
            '/v2/positions/margined'
          );
          const rawPositions = posRes?.ok && Array.isArray(posRes.json?.result)
            ? posRes.json.result
            : [];
          openPerpPositions = rawPositions.filter((p: any) => {
            const sz = Math.abs(Number(p?.size || 0));
            const sym = String(p?.product_symbol || p?.symbol || '').toUpperCase();
            return sz > 0 && sym && !isOptionContractSymbol(sym);
          });
        } catch (err: any) {
          serverAutoEngineStatus.lastError = `Position check error: ${err?.message || 'unknown'}`;
        }
      }

      // If 0 pairs are armed for Auto-Pilot, only continue if Auto-Hedge is armed AND there is an open position to protect
      if (!hasAnyArmedPair && openPerpPositions.length === 0) {
        serverAutoEngineStatus.running = false;
        serverAutoEngineStatus.lastCheckMs = startMs;
        return;
      }

      const canonicalPair = hasAnyArmedPair
        ? armedPairs[(serverAutoEngineStatus.totalCycles || 0) % armedPairs.length]
        : normalizePairKey(openPerpPositions[0]?.product_symbol || openPerpPositions[0]?.symbol || 'BTCUSD');
      const isPairArmedForAutoEntry = armedPairs.includes(canonicalPair);
      const targetSymbol = canonicalPair;
      const primaryPos = openPerpPositions.find((p: any) => {
        const symKey = normalizePairKey(p?.product_symbol || p?.symbol || '');
        return symKey === canonicalPair;
      }) || (autoHedgeArmed && openPerpPositions.length > 0 ? openPerpPositions[0] : null);

      // 1.5 Sync recent fills from Delta Exchange India (/v2/fills) to track SL / TP fills for 3-SL breaker & 30m cooldown
      if (tradingMode === 'LIVE' && creds.hasCredentials && deps.fetchSignedGet) {
        try {
          const fillsRes = await deps.fetchSignedGet(
            creds.apiKey,
            creds.apiSecret,
            '/v2/fills?page_size=20'
          );
          const rawFills = fillsRes?.ok && Array.isArray(fillsRes.json?.result) ? fillsRes.json.result : [];
          if (rawFills.length > 0) {
            const ctrlStatePath = path.join(DATA_DIR, 'control-state.json');
            let ctrl: any = {};
            if (fs.existsSync(ctrlStatePath)) {
              try { ctrl = JSON.parse(fs.readFileSync(ctrlStatePath, 'utf8')); } catch {}
            }
            const processedIds = new Set(ctrl.processedSlIds || []);
            let stateChanged = false;
            const nowSyncMs = Date.now();
            let currentSlCount = Number(ctrl.consecutiveSlCount || 0);
            let lastSlTs = Number(ctrl.lastStopLossTs || 0);
            let lastTpTs = Number(ctrl.lastTakeProfitTs || 0);
            let slTimestamps24h: number[] = Array.isArray(ctrl.slTimestamps24h)
              ? ctrl.slTimestamps24h.filter((ts: any) => typeof ts === 'number' && ts >= nowSyncMs - 86_400_000)
              : [];
            let lastProcessedId = String(ctrl.lastProcessedFillId || '');
            let perpAuto = Boolean(ctrl.perpAutoMode);
            let threeLocked = Boolean(ctrl.threeSlLocked);

            for (const fill of rawFills) {
              const fillId = String(fill?.id || fill?.fill_id || fill?.order_id || '');
              if (!fillId || processedIds.has(fillId) || fillId === lastProcessedId) continue;

              const realizedPnl = Number(fill.realized_pnl || fill.pnl || fill.realizedPnl || 0);
              const orderType = String(fill.order_type || fill.type || fill.orderType || '').toLowerCase();
              const isSl = realizedPnl < 0 && (orderType.includes('stop') || orderType.includes('sl') || fill.is_stop_loss || fill.isStopLoss);
              const isTp = realizedPnl > 0 && (orderType.includes('limit') || orderType.includes('tp') || orderType.includes('take') || fill.is_take_profit);

              if (isSl) {
                const hitTs = Date.now();
                lastSlTs = hitTs;
                slTimestamps24h = [...slTimestamps24h.filter((t) => t >= hitTs - 86_400_000), hitTs];
                currentSlCount = Math.min(3, Math.max(currentSlCount + 1, slTimestamps24h.length));
                if (currentSlCount >= 3 || slTimestamps24h.length >= 3) {
                  threeLocked = true;
                  perpAuto = false;
                }
                processedIds.add(fillId);
                lastProcessedId = fillId;
                stateChanged = true;
                console.log(`[ServerAutoEngine] Detected Stop-Loss Fill #${fillId} (PnL: $${realizedPnl}). 24h SLs: ${slTimestamps24h.length}, Consecutive SLs: ${currentSlCount}. 20m cooldown active.`);
              } else if (isTp) {
                lastTpTs = Date.now();
                currentSlCount = 0; // Reset consecutive SL streak on profitable TP fill (24h rolling timestamps kept)
                processedIds.add(fillId);
                lastProcessedId = fillId;
                stateChanged = true;
                console.log(`[ServerAutoEngine] Detected Take-Profit Fill #${fillId} (PnL: $${realizedPnl}). 15m post-TP cooldown active.`);
              }
            }

            if (stateChanged) {
              ctrl.consecutiveSlCount = currentSlCount;
              ctrl.lastStopLossTs = lastSlTs;
              ctrl.lastTakeProfitTs = lastTpTs;
              ctrl.slTimestamps24h = slTimestamps24h;
              ctrl.lastProcessedFillId = lastProcessedId;
              ctrl.threeSlLocked = threeLocked;
              ctrl.perpAutoMode = perpAuto;
              ctrl.processedSlIds = Array.from(processedIds).slice(-500);
              ctrl.updatedAt = new Date().toISOString();
              const tmpPath = `${ctrlStatePath}.${process.pid}.tmp`;
              fs.writeFileSync(tmpPath, JSON.stringify(ctrl, null, 2), 'utf8');
              fs.renameSync(tmpPath, ctrlStatePath);
            }
          }
        } catch (err: any) {
          console.warn('[ServerAutoEngine] Fills sync error:', err?.message || err);
        }
      }

      // 2. Fetch live 5m & 15m candles from Delta Exchange India
      let candles5m: any[] = [];
      let candles15m: any[] = [];
      try {
        const nowSec = Math.floor(Date.now() / 1000);
        const fromSec = nowSec - 86400; // 24h history
        const normalizedCandleSymbol = String(targetSymbol || 'BTCUSD')
          .trim()
          .toUpperCase()
          .replace(/USDT$/i, 'USD');
        const [res5, res15] = await Promise.all([
          deltaFetch(
            `${baseUrl}/v2/history/candles?resolution=5m&symbol=${encodeURIComponent(normalizedCandleSymbol)}&start=${fromSec}&end=${nowSec}`
          ).catch(() => null),
          deltaFetch(
            `${baseUrl}/v2/history/candles?resolution=15m&symbol=${encodeURIComponent(normalizedCandleSymbol)}&start=${fromSec}&end=${nowSec}`
          ).catch(() => null),
        ]);

        if (res5 && (res5.ok || res5.status === 200)) {
          const d5: any = await res5.json();
          if (Array.isArray(d5?.result)) candles5m = d5.result;
          else if (Array.isArray(d5?.candles)) candles5m = d5.candles;
          else if (Array.isArray(d5)) candles5m = d5;
        }

        if (res15 && (res15.ok || res15.status === 200)) {
          const d15: any = await res15.json();
          if (Array.isArray(d15?.result)) candles15m = d15.result;
          else if (Array.isArray(d15?.candles)) candles15m = d15.candles;
          else if (Array.isArray(d15)) candles15m = d15;
        }
      } catch (err: any) {
        serverAutoEngineStatus.lastError = `Candle fetch error: ${err?.message || 'unknown'}`;
      }

      // Append 24/7 scanner telemetry heartbeat to audit log every 60 seconds
      const nowScanMs = Date.now();
      if (nowScanMs - lastScanAuditTs >= 60_000 && deps.appendAuditLog) {
        lastScanAuditTs = nowScanMs;
        const markVal = Number(
          primaryPos?.mark_price || (candles5m.length > 0 ? candles5m[candles5m.length - 1]?.close : 0) || 0
        );
        const posDesc = primaryPos
          ? `1 open position (${targetSymbol} ${primaryPos.size || 0} cts)`
          : '0 open positions (scanner awaiting next 5m candle close)';
        deps.appendAuditLog({
          type: 'SCANNER_HEARTBEAT',
          category: 'AUTO_PILOT',
          title: '24/7 AUTO-PILOT SCANNER ACTIVE',
          message: `24/7 background worker active [${activeStrategyMode}]. Mark: $${markVal.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}, ${posDesc}`,
          symbol: targetSymbol,
          mode: tradingMode,
          timestamp: nowScanMs,
        });
      }

      // 3. Manage open live perpetual position with 4-Stage Profit Ladder & Hybrid Runner
      if (primaryPos && tradingMode === 'LIVE' && creds.hasCredentials) {
        const rawSize = Number(primaryPos.size || 0);
        const side: ProfitLadderSide = rawSize >= 0 ? 'LONG' : 'SHORT';
        const isLong = side === 'LONG';
        const currentContracts = Math.abs(Math.round(rawSize));
        const productId = Number(primaryPos.product_id || primaryPos.product?.id || 0);
        const entryPrice = Number(primaryPos.entry_price || 0);
        const latestCandleClose =
          candles5m.length > 0 ? Number(candles5m[0]?.close || candles5m[candles5m.length - 1]?.close || 0) : 0;
        const markPrice = Number(primaryPos.mark_price || latestCandleClose || entryPrice);

        if (
          Number.isFinite(entryPrice) &&
          entryPrice > 0 &&
          Number.isFinite(markPrice) &&
          markPrice > 0 &&
          currentContracts > 0 &&
          productId > 0
        ) {
          const posKey = buildPositionKey(targetSymbol, side, entryPrice);
          const closed5m = computeClosed5mEmaAtr(candles5m);

          let record = runnerStateMap[posKey];
          if (!record) {
            const wdEntry = deps.stopLossStore?.getStop(targetSymbol);
            const fallbackSlDist = Math.max(
              closed5m.isValid && closed5m.atr5m > 0 ? 2.2 * closed5m.atr5m : entryPrice * 0.0085,
              entryPrice * 0.0085 + (targetSymbol.includes('BTC') ? 50 : 0)
            );
            const initialSl =
              wdEntry && Number.isFinite(Number(wdEntry.stopLossPrice)) && Number(wdEntry.stopLossPrice) > 0
                ? Number(wdEntry.stopLossPrice)
                : isLong
                ? +(entryPrice - fallbackSlDist).toFixed(2)
                : +(entryPrice + fallbackSlDist).toFixed(2);

            record = {
              key: posKey,
              symbol: targetSymbol,
              side,
              entryPrice,
              initialStopLoss: initialSl,
              initialLots: currentContracts,
              earlyBeRatcheted: false,
              tp1Hit: false,
              tp2Hit: false,
              tp3Hit: false,
              tp4Hit: false,
              highestStageReached: 0,
              slFloor: 0,
              activeTrailSl: initialSl,
              lastRunner5mBarTime: 0,
              activeStopOrderId: wdEntry?.slOrderId ?? null,
              updatedAt: Date.now(),
            };
            runnerStateMap[posKey] = record;
            saveRunnerStateMapAtomic(DATA_DIR, runnerStateMap);
          }

          const ladderStrategyType =
            ctrl?.sniperStrategyMode === 'CAMARILLA_SNAPBACK_25' || activeTier === 'TIER_25'
              ? 'PERP_CAMARILLA_25'
              : ctrl?.sniperStrategyMode === 'UNIFIED_MTF_PULLBACK' || activeTier === 'STANDARD_50' || activeTier === 'TIER_50'
              ? 'PERP_STANDARD_50'
              : 'PERP_MICRO_15';

          const ladder = calculateProfitLadder({
            side,
            entryPrice,
            stopLoss: record.initialStopLoss,
            activeStopLoss: record.activeTrailSl,
            size: computePairCoinQty(currentContracts, targetSymbol),
            contracts: record.initialLots,
            markPrice,
            strategyType: ladderStrategyType,
            symbol: targetSymbol,
            isTradeActive: true,
            hitFlags: [record.tp1Hit, record.tp2Hit, record.tp3Hit, record.tp4Hit],
            highestStageReached: record.highestStageReached ?? 0,
            earlyBeArmed: Boolean(record.earlyBeRatcheted || record.tp1Hit),
            autoHedgeArmed,
            autoHedgeTriggerR,
            hedgeStatusOverride: record.hedgeStatus,
            ema9_5m: closed5m.isValid ? closed5m.ema9 : undefined,
            ema21_5m: closed5m.isValid ? closed5m.ema21 : undefined,
            atr5m: closed5m.isValid ? closed5m.atr5m : undefined,
          });

          record.highestStageReached = Math.max(record.highestStageReached || 0, ladder.highestStageReached) as 0 | 1 | 2 | 3 | 4;

          const isSmallLotMode = record.initialLots < 4;
          const stagePlans = buildStageSizingPlans(record.initialLots);
          const exitOrderSide = isLong ? 'sell' : 'buy';
          const favorableMove = isLong ? markPrice - entryPrice : entryPrice - markPrice;
          const adverseMove = isLong ? entryPrice - markPrice : markPrice - entryPrice;
          const riskDistance = ladder.riskDistance;
          let stateMutated = false;

          // ═══════════════════════════════════════════════════════════
          // AUTO-HEDGE SHIELD (Configurable -R Trigger · Bypasses All Entry Gates · Zero-Margin Reduce-Only Fallback)
          // ═══════════════════════════════════════════════════════════
          const triggerMag = Math.abs(autoHedgeTriggerR);
          const currentR = riskDistance > 0 ? +(favorableMove / riskDistance).toFixed(2) : 0;
          const hedgeTriggerPrice = roundPriceToPairTick(
            isLong ? entryPrice - triggerMag * riskDistance : entryPrice + triggerMag * riskDistance,
            targetSymbol
          );
          const pairedHedgeSymbol = targetSymbol === 'BTCUSD' ? 'BTCUSDT' : targetSymbol === 'BTCUSDT' ? 'BTCUSD' : targetSymbol;

          // Transparent waiting telemetry in Sniper Audit Log (throttled once per 60s when in drawdown before breach)
          if (
            autoHedgeArmed &&
            !record.hedgeTriggered &&
            !record.tp1Hit &&
            riskDistance > 0 &&
            currentR < 0 &&
            currentR > autoHedgeTriggerR
          ) {
            const nowWaitTs = Date.now();
            if (!record.lastHedgeWaitLogTs || nowWaitTs - record.lastHedgeWaitLogTs >= 60_000) {
              record.lastHedgeWaitLogTs = nowWaitTs;
              stateMutated = true;
              persistControlPatch(
                () => ({
                  newEvent: {
                    event: 'AUTO_HEDGE_WAITING',
                    details: {
                      symbol: targetSymbol,
                      currentR,
                      triggerR: autoHedgeTriggerR,
                      triggerPrice: hedgeTriggerPrice,
                      message: `AUTO-HEDGE WAITING @ ${currentR.toFixed(2)}R / Trigger ${autoHedgeTriggerR.toFixed(2)}R ($${hedgeTriggerPrice}) — Monitoring ${targetSymbol} ${side}`,
                    },
                  },
                }),
                'server-auto-hedge'
              );
            }
          }

          // 1. Trigger Condition: STRICTLY breach of autoHedgeTriggerR (e.g. -0.35R).
          // NEVER blocked by entry trend gates (15m EMA 9/21, VWAP Stretch, ADX, or CPR chop filters).
          if (
            autoHedgeArmed &&
            !record.hedgeTriggered &&
            !record.tp1Hit &&
            riskDistance > 0 &&
            currentR <= autoHedgeTriggerR
          ) {
            const contractUnit = getPairSpec(targetSymbol).contractSize;
            const effectiveLev = Math.max(1, Number(cfg?.globalLeverageConfig?.globalLeverage || 25));
            const requiredHedgeMargin = (currentContracts * contractUnit * markPrice) / effectiveLev;
            let availableMargin = 0;
            if (tradingMode === 'LIVE' && creds.hasCredentials && deps.fetchSignedGet) {
              try {
                const balRes = await deps.fetchSignedGet(creds.apiKey, creds.apiSecret, '/v2/wallet/balances');
                if (balRes?.ok && Array.isArray(balRes.json?.result)) {
                  const usdtBal = balRes.json.result.find((b: any) => b.asset_symbol === 'USDT' || b.asset_symbol === 'USD');
                  if (usdtBal && Number.isFinite(Number(usdtBal.available_balance ?? usdtBal.balance))) {
                    availableMargin = Number(usdtBal.available_balance ?? usdtBal.balance);
                  }
                }
              } catch {}
            } else {
              availableMargin = 1000;
            }

            const tickRoundedMark = roundPriceToPairTick(markPrice, targetSymbol);

            if (availableMargin >= requiredHedgeMargin * 1.15 && pairedHedgeSymbol !== targetSymbol) {
              // SUFFICIENT MARGIN: Open opposing hedge leg on paired contract + attach tick-rounded protective SL
              const hedgeOrderSide = isLong ? 'sell' : 'buy';
              const hedgeProtectiveSlSide = isLong ? 'buy' : 'sell';
              const hedgeSlPrice = roundPriceToPairTick(
                isLong ? markPrice + 0.75 * riskDistance : markPrice - 0.75 * riskDistance,
                pairedHedgeSymbol
              );
              const widenedSl = roundPriceToPairTick(
                isLong ? entryPrice - 1.5 * riskDistance : entryPrice + 1.5 * riskDistance,
                targetSymbol
              );

              if (deps.dispatchOrder) {
                await deps.dispatchOrder({
                  apiKey: creds.apiKey,
                  apiSecret: creds.apiSecret,
                  environment: creds.environment,
                  orderPayload: {
                    product_symbol: pairedHedgeSymbol,
                    size: currentContracts,
                    side: hedgeOrderSide,
                    order_type: 'market_order',
                    client_order_id: `srv-auto-hedge-${Date.now()}`,
                  },
                });
                // Attach protective stop-loss on the hedge leg (0.5 tick rounded)
                await deps.dispatchOrder({
                  apiKey: creds.apiKey,
                  apiSecret: creds.apiSecret,
                  environment: creds.environment,
                  orderPayload: {
                    product_symbol: pairedHedgeSymbol,
                    size: currentContracts,
                    side: hedgeProtectiveSlSide,
                    order_type: 'market_order',
                    stop_order_type: 'stop_loss_order',
                    stop_price: String(hedgeSlPrice),
                    reduce_only: true,
                    client_order_id: `srv-auto-hedge-sl-${Date.now()}`,
                  },
                }).catch(() => {});
              }

              // Widen primary SL to -1.5R (0.5 tick rounded) to avoid wicks leaving a naked hedge leg
              await ratchetExchangeStopLoss({
                apiKey: creds.apiKey,
                apiSecret: creds.apiSecret,
                environment: creds.environment,
                symbol: targetSymbol,
                productId,
                side,
                remainingContracts: currentContracts,
                stopLossPrice: widenedSl,
                entryPrice,
                record,
              });

              record.hedgeTriggered = true;
              record.hedgeActive = true;
              record.hedgeUnwound = false;
              record.hedgeSymbol = pairedHedgeSymbol;
              record.hedgeSide = isLong ? 'SHORT' : 'LONG';
              record.hedgeLots = currentContracts;
              record.hedgeEntryPrice = tickRoundedMark;
              record.hedgeTriggerPrice = hedgeTriggerPrice;
              record.originalStopLossBeforeHedge = record.activeTrailSl;
              record.widenedStopLoss = widenedSl;
              record.activeTrailSl = widenedSl;
              record.hedgeStatus = `HEDGED 1:1 ON ${pairedHedgeSymbol} · LOSS FROZEN`;
              stateMutated = true;

              const auditMsg = `AUTO-HEDGE FIRED @ ${currentR.toFixed(2)}R (Trigger ${autoHedgeTriggerR.toFixed(2)}R) — Opened opposing hedge (${currentContracts} cts ${pairedHedgeSymbol} @ $${tickRoundedMark}) + SL @ $${hedgeSlPrice} (Avail Margin: $${availableMargin.toFixed(2)})`;
              persistControlPatch(
                () => ({
                  newEvent: {
                    event: 'AUTO_HEDGE_FIRED',
                    details: {
                      symbol: targetSymbol,
                      hedgeSymbol: pairedHedgeSymbol,
                      mode: 'OPPOSING_HEDGE',
                      currentR,
                      triggerR: autoHedgeTriggerR,
                      contracts: currentContracts,
                      hedgeSlPrice,
                      availableMargin,
                      message: auditMsg,
                    },
                  },
                }),
                'server-auto-hedge'
              );
              serverAutoEngineStatus.lastExecution = {
                stage: 'AUTO_HEDGE_TRIGGERED',
                symbol: targetSymbol,
                hedgeSymbol: pairedHedgeSymbol,
                side: record.hedgeSide,
                contracts: currentContracts,
                triggerPrice: hedgeTriggerPrice,
                widenedSl,
                timestamp: Date.now(),
              };
              console.log(`[ServerAutoEngine] ${auditMsg}`);
            } else {
              // TIGHT MARGIN FALLBACK: Execute zero-margin reduce_only: true 50% partial risk-cut ($0 extra margin required)
              const cutContracts = Math.max(1, Math.floor(currentContracts / 2));
              if (deps.dispatchOrder) {
                await deps.dispatchOrder({
                  apiKey: creds.apiKey,
                  apiSecret: creds.apiSecret,
                  environment: creds.environment,
                  orderPayload: {
                    product_id: productId,
                    product_symbol: targetSymbol,
                    size: cutContracts,
                    side: exitOrderSide,
                    order_type: 'market_order',
                    reduce_only: true,
                    client_order_id: `srv-auto-hedge-cut50-${Date.now()}`,
                  },
                });
              }

              record.hedgeTriggered = true;
              record.hedgeActive = false;
              record.hedgeUnwound = true;
              record.hedgeSymbol = targetSymbol;
              record.hedgeLots = cutContracts;
              record.hedgeEntryPrice = tickRoundedMark;
              record.hedgeTriggerPrice = hedgeTriggerPrice;
              record.hedgeStatus = `REDUCE-ONLY 50% RISK-CUT (${cutContracts} cts)`;
              stateMutated = true;

              const auditMsg = `AUTO-HEDGE FIRED @ ${currentR.toFixed(2)}R (Tight Margin $${availableMargin.toFixed(2)} < $${(requiredHedgeMargin * 1.15).toFixed(2)}) — Executed zero-margin reduce_only 50% partial risk-cut (${cutContracts}/${currentContracts} cts closed @ $${tickRoundedMark})`;
              persistControlPatch(
                () => ({
                  newEvent: {
                    event: 'AUTO_HEDGE_FIRED',
                    details: {
                      symbol: targetSymbol,
                      mode: 'REDUCE_ONLY_50PCT_CUT',
                      currentR,
                      triggerR: autoHedgeTriggerR,
                      cutContracts,
                      totalContracts: currentContracts,
                      availableMargin,
                      message: auditMsg,
                    },
                  },
                }),
                'server-auto-hedge'
              );
              serverAutoEngineStatus.lastExecution = {
                stage: 'AUTO_HEDGE_REDUCE_ONLY_CUT',
                symbol: targetSymbol,
                contracts: cutContracts,
                triggerPrice: hedgeTriggerPrice,
                timestamp: Date.now(),
              };
              console.log(`[ServerAutoEngine] ${auditMsg}`);
            }
          }

          // 2. Auto-Unwind Rules for Active Hedge
          if (record.hedgeActive) {
            // Rule A (Recovery): If price reclaims 5m EMA 21 in favor of primary trade
            const primaryReclaimedEma21 =
              closed5m.isValid &&
              closed5m.ema21 > 0 &&
              (isLong ? markPrice >= closed5m.ema21 : markPrice <= closed5m.ema21);

            // Rule B (Stop-Out): If price continues against primary trade past -1.25R
            const adversePast125R = adverseMove >= 1.25 * riskDistance;

            if (primaryReclaimedEma21) {
              const hedgeCloseSide = record.hedgeSide === 'LONG' ? 'sell' : 'buy';
              if (deps.dispatchOrder) {
                await deps.dispatchOrder({
                  apiKey: creds.apiKey,
                  apiSecret: creds.apiSecret,
                  environment: creds.environment,
                  orderPayload: {
                    product_id: 27,
                    product_symbol: record.hedgeSymbol || pairedHedgeSymbol,
                    size: record.hedgeLots || currentContracts,
                    side: hedgeCloseSide,
                    order_type: 'market_order',
                    reduce_only: true,
                    client_order_id: `srv-hedge-unwind-${Date.now()}`,
                  },
                });
              }

              const restoredSl = record.originalStopLossBeforeHedge || record.initialStopLoss;
              await ratchetExchangeStopLoss({
                apiKey: creds.apiKey,
                apiSecret: creds.apiSecret,
                environment: creds.environment,
                symbol: targetSymbol,
                productId,
                side,
                remainingContracts: currentContracts,
                stopLossPrice: restoredSl,
                entryPrice,
                record,
              });

              record.hedgeActive = false;
              record.hedgeUnwound = true;
              record.activeTrailSl = restoredSl;
              record.hedgeStatus = 'HEDGE UNWOUND';
              stateMutated = true;
              serverAutoEngineStatus.lastExecution = {
                stage: 'AUTO_HEDGE_UNWOUND_RECOVERY',
                symbol: targetSymbol,
                hedgeSymbol: record.hedgeSymbol || pairedHedgeSymbol,
                restoredSl,
                timestamp: Date.now(),
              };
              console.log(
                `[ServerAutoEngine] Auto-Hedge Shield UNWOUND on 5m EMA21 reclaim: Closed hedge leg and restored primary SL to $${restoredSl}`
              );
            } else if (adversePast125R) {
              const primaryCloseSide = exitOrderSide;
              const hedgeCloseSide = record.hedgeSide === 'LONG' ? 'sell' : 'buy';

              if (deps.dispatchOrder) {
                await Promise.allSettled([
                  deps.dispatchOrder({
                    apiKey: creds.apiKey,
                    apiSecret: creds.apiSecret,
                    environment: creds.environment,
                    orderPayload: {
                      product_id: productId,
                      product_symbol: targetSymbol,
                      size: currentContracts,
                      side: primaryCloseSide,
                      order_type: 'market_order',
                      reduce_only: true,
                      client_order_id: `srv-hedge-stop-primary-${Date.now()}`,
                    },
                  }),
                  deps.dispatchOrder({
                    apiKey: creds.apiKey,
                    apiSecret: creds.apiSecret,
                    environment: creds.environment,
                    orderPayload: {
                      product_id: 27,
                      product_symbol: record.hedgeSymbol || pairedHedgeSymbol,
                      size: record.hedgeLots || currentContracts,
                      side: hedgeCloseSide,
                      order_type: 'market_order',
                      reduce_only: true,
                      client_order_id: `srv-hedge-stop-hedge-${Date.now()}`,
                    },
                  }),
                ]);
              }

              if (deps.cancelOrder && record.activeStopOrderId) {
                await deps.cancelOrder({
                  apiKey: creds.apiKey,
                  apiSecret: creds.apiSecret,
                  environment: creds.environment,
                  orderId: record.activeStopOrderId,
                  productId,
                }).catch(() => null);
              }

              record.hedgeActive = false;
              record.hedgeUnwound = true;
              record.tp4Hit = true;
              record.hedgeStatus = 'HEDGE STOPPED AT -1.25R (CLEAN CAP)';
              stateMutated = true;
              serverAutoEngineStatus.lastExecution = {
                stage: 'AUTO_HEDGE_DUAL_STOP_OUT',
                symbol: targetSymbol,
                hedgeSymbol: record.hedgeSymbol || pairedHedgeSymbol,
                timestamp: Date.now(),
              };
              console.log(
                `[ServerAutoEngine] Auto-Hedge Shield DUAL STOP-OUT at -1.25R: Atomically closed both legs to cap net loss.`
              );
            }
          }

          // EARLY BREAKEVEN RATCHET (+0.65R): Tighten SL to cushioned Entry ± (Fees + 0.10%) without scratching out on minor 5m wicks
          if (!record.earlyBeRatcheted && !record.tp1Hit && favorableMove >= 0.65 * ladder.riskDistance) {
            const cushionedBe = computeStep1CushionedStopLoss(entryPrice, side, targetSymbol);
            const nextSl = isLong
              ? Math.max(record.activeTrailSl || 0, cushionedBe)
              : record.activeTrailSl > 0
              ? Math.min(record.activeTrailSl, cushionedBe)
              : cushionedBe;

            const synced = await ratchetExchangeStopLoss({
              apiKey: creds.apiKey,
              apiSecret: creds.apiSecret,
              environment: creds.environment,
              symbol: targetSymbol,
              productId,
              side,
              remainingContracts: currentContracts,
              stopLossPrice: nextSl,
              entryPrice,
              record,
            });

            record.earlyBeRatcheted = true;
            if (synced || (isLong ? nextSl > (record.activeTrailSl || 0) : nextSl < (record.activeTrailSl || Infinity))) {
              record.activeTrailSl = nextSl;
            }
            record.updatedAt = Date.now();
            stateMutated = true;
            serverAutoEngineStatus.lastExecution = {
              stage: 'EARLY_BE_0_65R',
              symbol: targetSymbol,
              side,
              ratchetedSl: nextSl,
              timestamp: Date.now(),
            };
            console.log(`[ServerAutoEngine] +0.65R Cushioned BE Lock armed for ${targetSymbol} ${side}: SL -> $${nextSl} (Entry ± Fees + 0.10% cushion)`);
          }

          // STEP 01 (1.00R / TP1): Close 25% (lots>=4) or Hold (<4 cts) & Ratchet SL -> Entry ± (Fees + 0.10% cushion)
          // Keeps a 0.10% wick cushion beyond fees so minor 5m pullbacks do not scratch out the remaining 75% at $0.00.
          if (!record.tp1Hit && (isLong ? markPrice >= ladder.tp1 : markPrice <= ladder.tp1)) {
            const cushionedSl = computeStep1CushionedStopLoss(entryPrice, side, targetSymbol);
            const nextSl = isLong
              ? Math.max(record.activeTrailSl || 0, cushionedSl)
              : record.activeTrailSl > 0
              ? Math.min(record.activeTrailSl, cushionedSl)
              : cushionedSl;
            const closeQty = isSmallLotMode
              ? 0
              : Math.min(stagePlans[0].closeContracts, Math.max(0, currentContracts - 1));

            if (closeQty > 0 && deps.dispatchOrder) {
              await deps.dispatchOrder({
                apiKey: creds.apiKey,
                apiSecret: creds.apiSecret,
                environment: creds.environment,
                orderPayload: {
                  product_id: productId,
                  product_symbol: targetSymbol,
                  size: closeQty,
                  side: exitOrderSide,
                  order_type: 'market_order',
                  reduce_only: true,
                  client_order_id: `srv-hyb-tp1-${Date.now()}`,
                },
              });
            }

            const remainingAfter = Math.max(1, currentContracts - closeQty);
            await ratchetExchangeStopLoss({
              apiKey: creds.apiKey,
              apiSecret: creds.apiSecret,
              environment: creds.environment,
              symbol: targetSymbol,
              productId,
              side,
              remainingContracts: remainingAfter,
              stopLossPrice: nextSl,
              entryPrice,
              record,
            });

            record.earlyBeRatcheted = true;
            record.tp1Hit = true;
            record.activeTrailSl = nextSl;
            record.updatedAt = Date.now();
            stateMutated = true;
            serverAutoEngineStatus.lastExecution = {
              stage: 'STEP_01_TP1',
              symbol: targetSymbol,
              side,
              closedContracts: closeQty,
              ratchetedSl: nextSl,
              timestamp: Date.now(),
            };
            console.log(`[ServerAutoEngine] STEP 01 (TP1) hit for ${targetSymbol} ${side}: SL -> $${nextSl} (Entry ± Fees + 0.10% wick cushion)`);
          }
          // STEP 02 (1.50R / TP2): Close 25% (lots>=4) or Hold (<4 cts) & Lock Exact Breakeven+Fees / TP1 Floor
          else if (record.tp1Hit && !record.tp2Hit && (isLong ? markPrice >= ladder.tp2 : markPrice <= ladder.tp2)) {
            const exactBeFloor = roundPriceToPairTick(
              computeFeeAdjustedBreakeven(entryPrice, side),
              targetSymbol
            );
            const step2TargetSl = roundPriceToPairTick(
              isLong ? Math.max(ladder.tp1, exactBeFloor) : Math.min(ladder.tp1, exactBeFloor),
              targetSymbol
            );
            const nextSl = isLong
              ? Math.max(record.activeTrailSl || 0, step2TargetSl)
              : record.activeTrailSl > 0
              ? Math.min(record.activeTrailSl, step2TargetSl)
              : step2TargetSl;
            const closeQty = isSmallLotMode
              ? 0
              : Math.min(stagePlans[1].closeContracts, Math.max(0, currentContracts - 1));

            if (closeQty > 0 && deps.dispatchOrder) {
              await deps.dispatchOrder({
                apiKey: creds.apiKey,
                apiSecret: creds.apiSecret,
                environment: creds.environment,
                orderPayload: {
                  product_id: productId,
                  product_symbol: targetSymbol,
                  size: closeQty,
                  side: exitOrderSide,
                  order_type: 'market_order',
                  reduce_only: true,
                  client_order_id: `srv-hyb-tp2-${Date.now()}`,
                },
              });
            }

            const remainingAfter = Math.max(1, currentContracts - closeQty);
            await ratchetExchangeStopLoss({
              apiKey: creds.apiKey,
              apiSecret: creds.apiSecret,
              environment: creds.environment,
              symbol: targetSymbol,
              productId,
              side,
              remainingContracts: remainingAfter,
              stopLossPrice: nextSl,
              entryPrice,
              record,
            });

            record.tp2Hit = true;
            record.activeTrailSl = nextSl;
            record.updatedAt = Date.now();
            stateMutated = true;
            serverAutoEngineStatus.lastExecution = {
              stage: 'STEP_02_TP2',
              symbol: targetSymbol,
              side,
              closedContracts: closeQty,
              ratchetedSl: nextSl,
              timestamp: Date.now(),
            };
          }
          // STEP 03 (2.25R / TP3): Close 25% (lots>=4) or Hold (<4 cts), Lock Hard Floor SL = TP2 & Activate Runner
          else if (record.tp2Hit && !record.tp3Hit && (isLong ? markPrice >= ladder.tp3 : markPrice <= ladder.tp3)) {
            const slFloor = isLong
              ? Math.max(record.activeTrailSl || 0, ladder.tp2)
              : record.activeTrailSl > 0
              ? Math.min(record.activeTrailSl, ladder.tp2)
              : ladder.tp2;
            const closeQty = isSmallLotMode
              ? 0
              : Math.min(stagePlans[2].closeContracts, Math.max(0, currentContracts - 1));

            if (closeQty > 0 && deps.dispatchOrder) {
              await deps.dispatchOrder({
                apiKey: creds.apiKey,
                apiSecret: creds.apiSecret,
                environment: creds.environment,
                orderPayload: {
                  product_id: productId,
                  product_symbol: targetSymbol,
                  size: closeQty,
                  side: exitOrderSide,
                  order_type: 'market_order',
                  reduce_only: true,
                  client_order_id: `srv-hyb-tp3-${Date.now()}`,
                },
              });
            }

            const remainingAfter = Math.max(1, currentContracts - closeQty);
            await ratchetExchangeStopLoss({
              apiKey: creds.apiKey,
              apiSecret: creds.apiSecret,
              environment: creds.environment,
              symbol: targetSymbol,
              productId,
              side,
              remainingContracts: remainingAfter,
              stopLossPrice: slFloor,
              entryPrice,
              record,
            });

            record.tp3Hit = true;
            record.slFloor = ladder.tp2;
            record.activeTrailSl = slFloor;
            record.lastRunner5mBarTime = closed5m.isValid ? closed5m.closedCandleTime : 0;
            record.updatedAt = Date.now();
            stateMutated = true;
            serverAutoEngineStatus.lastExecution = {
              stage: 'STEP_03_TP3_RUNNER_ARMED',
              symbol: targetSymbol,
              side,
              closedContracts: closeQty,
              slFloor: ladder.tp2,
              ratchetedSl: slFloor,
              timestamp: Date.now(),
            };
          }
          // STEP 04: HYBRID TREND RUNNER (Uncapped — Fast 9 EMA Trail on 5m Close + Opposite 9/21 EMA Cross Exit)
          else if (record.tp3Hit && !record.tp4Hit) {
            const isNewClosed5mBar = closed5m.isValid
              ? closed5m.closedCandleTime > (record.lastRunner5mBarTime || 0)
              : false;

            const runnerEval = evaluateHybridRunnerStep4({
              side,
              entryPrice,
              tp2: ladder.tp2,
              tp3: ladder.tp3,
              currentActiveSl: record.activeTrailSl || ladder.tp2,
              markPrice,
              tp3Hit: true,
              ema9_5m: closed5m.isValid ? closed5m.ema9 : undefined,
              ema21_5m: closed5m.isValid ? closed5m.ema21 : undefined,
              atr5m: closed5m.isValid ? closed5m.atr5m : undefined,
              isNewClosed5mBar,
            });

            if (runnerEval.shouldRatchetSl) {
              const synced = await ratchetExchangeStopLoss({
                apiKey: creds.apiKey,
                apiSecret: creds.apiSecret,
                environment: creds.environment,
                symbol: targetSymbol,
                productId,
                side,
                remainingContracts: currentContracts,
                stopLossPrice: runnerEval.nextActiveSl,
                entryPrice,
                record,
              });
              if (synced) {
                record.activeTrailSl = runnerEval.nextActiveSl;
                record.slFloor = runnerEval.slFloor;
                if (closed5m.isValid) record.lastRunner5mBarTime = closed5m.closedCandleTime;
                record.updatedAt = Date.now();
                stateMutated = true;
                console.log(
                  `[ServerAutoEngine][HybridRunner] ${targetSymbol} ${side} 9-EMA Trail SL ratcheted -> $${runnerEval.nextActiveSl} (TP2 Floor: $${runnerEval.slFloor})`
                );
              }
            } else if (isNewClosed5mBar && closed5m.isValid) {
              record.lastRunner5mBarTime = closed5m.closedCandleTime;
              record.updatedAt = Date.now();
              stateMutated = true;
            }

            // Immediate market reduce-only exit on whichever triggers FIRST:
            // Opposite 5m 9/21 EMA Cross OR Price breaching ratcheted Trailing SL
            if (runnerEval.shouldExitRunner && deps.dispatchOrder) {
              const exitRes = await deps.dispatchOrder({
                apiKey: creds.apiKey,
                apiSecret: creds.apiSecret,
                environment: creds.environment,
                orderPayload: {
                  product_id: productId,
                  product_symbol: targetSymbol,
                  size: currentContracts,
                  side: exitOrderSide,
                  order_type: 'market_order',
                  reduce_only: true,
                  client_order_id: `srv-hyb-exit-${Date.now()}`,
                },
              });
              if (exitRes?.ok) {
                record.tp4Hit = true;
                record.updatedAt = Date.now();
                stateMutated = true;
                serverAutoEngineStatus.lastExecution = {
                  stage: 'STEP_04_HYBRID_RUNNER_EXIT',
                  reason: runnerEval.exitReason,
                  symbol: targetSymbol,
                  side,
                  closedContracts: currentContracts,
                  exitPrice: markPrice,
                  activeTrailSl: runnerEval.nextActiveSl,
                  slFloor: runnerEval.slFloor,
                  orderId: exitRes.orderId ?? null,
                  timestamp: Date.now(),
                };
                console.log(
                  `[ServerAutoEngine][HybridRunner] ${targetSymbol} ${side} EXITED (${runnerEval.exitReason}) ${currentContracts} cts @ ~$${markPrice}`
                );
              }
            }
          }

          if (stateMutated) {
            saveRunnerStateMapAtomic(DATA_DIR, runnerStateMap);
            if (deps.saveConfig) {
              deps.saveConfig({
                lockedLadderState: {
                  positionKey: posKey,
                  highestStepReached: record.highestStageReached,
                  lockedStopLoss: record.activeTrailSl,
                },
              });
            }
          }

          serverAutoEngineStatus.profitLadderState = {
            symbol: targetSymbol,
            side,
            entryPrice,
            markPrice,
            initialStopLoss: record.initialStopLoss,
            initialLots: record.initialLots,
            currentLots: currentContracts,
            isSmallLotTrailMode: isSmallLotMode,
            tp1: ladder.tp1,
            tp2: ladder.tp2,
            tp3: ladder.tp3,
            hitFlags: [record.tp1Hit, record.tp2Hit, record.tp3Hit, record.tp4Hit],
            highestStageReached: ladder.highestStageReached,
            protectedSlLabel: ladder.protectedSlLabel,
            runnerActive: record.tp3Hit && !record.tp4Hit,
            slFloor: ladder.tp2,
            activeTrailSl: record.activeTrailSl,
            ema9_5m: closed5m.isValid ? closed5m.ema9 : 0,
            ema21_5m: closed5m.isValid ? closed5m.ema21 : 0,
            atr5m: closed5m.isValid ? closed5m.atr5m : 0,
            modeLabel: HYBRID_RUNNER_MODE_FULL,
            autoHedgeArmed,
            hedgeStatus: record.hedgeStatus || ladder.hedgeStatus || (autoHedgeArmed ? 'STANDBY' : 'OFF'),
            hedgeTriggerPrice: ladder.hedgeTriggerPrice || hedgeTriggerPrice,
            hedgeSymbol: pairedHedgeSymbol,
            hedgeActive: Boolean(record.hedgeActive),
            updatedAt: Date.now(),
          };
        }
      } else {
        // No open perpetual position: clear live ladder state and prune closed runner records
        serverAutoEngineStatus.profitLadderState = null;
        if (Object.keys(runnerStateMap).length > 0 && tradingMode === 'LIVE' && creds.hasCredentials && deps.fetchSignedGet) {
          for (const k of Object.keys(runnerStateMap)) {
            delete runnerStateMap[k];
          }
          saveRunnerStateMapAtomic(DATA_DIR, runnerStateMap);
        }

        // ═════════════════════════════════════════════════════════════════════
        // 4. 24/7 SERVER-SIDE SNIPER AUTOMATED ENTRY EVALUATOR & PRE-TRADE LOCK
        // ═════════════════════════════════════════════════════════════════════
        if (
          tradingMode === 'LIVE' &&
          creds.hasCredentials &&
          isPairArmedForAutoEntry &&
          !killSwitch &&
          !threeSlLocked &&
          !isExecutingOrder &&
          candles5m.length >= 5
        ) {
          const ctrlState = loadControlState();
          const nowMs = Date.now();
          const lastStopLossTs = Number(ctrlState?.lastStopLossTs || 0);
          const lastTakeProfitTs = Number(ctrlState?.lastTakeProfitTs || 0);
          const slTimestamps24h: number[] = Array.isArray(ctrlState?.slTimestamps24h)
            ? ctrlState.slTimestamps24h.filter((ts: any) => typeof ts === 'number' && ts >= nowMs - 86_400_000)
            : [];
          const consecutiveSlCount = Number(ctrlState?.consecutiveSlCount || 0);
          const isPostSlCooldown = lastStopLossTs > 0 && nowMs - lastStopLossTs < 20 * 60 * 1000; // 20m (4x 5m bars)
          const isPostTpCooldown = lastTakeProfitTs > 0 && nowMs - lastTakeProfitTs < 15 * 60 * 1000; // 15m (3x 5m bars)
          const isDaily3SlHalted = consecutiveSlCount >= 3 || slTimestamps24h.length >= 3;

          if (isDaily3SlHalted && !ctrlState?.threeSlLocked) {
            try {
              const ctrlStatePath = path.join(DATA_DIR, 'control-state.json');
              let curCtrl: any = {};
              if (fs.existsSync(ctrlStatePath)) {
                curCtrl = JSON.parse(fs.readFileSync(ctrlStatePath, 'utf8'));
              }
              curCtrl.threeSlLocked = true;
              curCtrl.perpAutoMode = false;
              curCtrl.slTimestamps24h = slTimestamps24h;
              curCtrl.updatedAt = new Date().toISOString();
              const tmpPath = `${ctrlStatePath}.${process.pid}.tmp`;
              fs.writeFileSync(tmpPath, JSON.stringify(curCtrl, null, 2), 'utf8');
              fs.renameSync(tmpPath, ctrlStatePath);
            } catch {}
          }

          const blackoutGuardEnabled = Boolean(cfg?.newsMacroBlackoutGuard);
          const blackoutEval =
            blackoutGuardEnabled && deps.evaluateMacroBlackout
              ? deps.evaluateMacroBlackout(nowMs)
              : { inBlackout: false, event: null, minutesUntilEvent: null, reason: null };

          if (blackoutEval.inBlackout) {
            serverAutoEngineStatus.lastGateEvaluation = {
              timestamp: nowMs,
              symbol: targetSymbol,
              triggeredSide: 'MACRO_BLACKOUT_PAUSED',
              reason: blackoutEval.reason,
              eventTitle: blackoutEval.event?.title || 'HIGH IMPACT MACRO EVENT',
              minutesUntilEvent: blackoutEval.minutesUntilEvent,
            };
          } else if (!isPostSlCooldown && !isPostTpCooldown && !isDaily3SlHalted) {
            const cross = computeClosed5mEmaCrossover(candles5m);

            if (cross.isValid) {
              const closedCandleOpenTsMs =
                cross.closedCandleTime > 1e11 ? cross.closedCandleTime : cross.closedCandleTime * 1000;
              const candleCloseTs = closedCandleOpenTsMs + 5 * 60 * 1000;
              latestObservedClosedCandleCloseTs = Math.max(latestObservedClosedCandleCloseTs, candleCloseTs);
              serverAutoEngineStatus.latestClosedCandleCloseTs = candleCloseTs;

              if (needsStartupCandleSnapshot) {
                needsStartupCandleSnapshot = false;
                const nextBaseline = Math.max(
                  Number(ctrlState?.initialBaselineCandleTs || 0),
                  candleCloseTs,
                  startupBaselineCandleTs
                );
                persistControlPatch(
                  () => ({ initialBaselineCandleTs: nextBaseline }),
                  'server-startup-candle-snapshot'
                );
                serverAutoEngineStatus.initialBaselineCandleTs = nextBaseline;
                serverAutoEngineStatus.lastGateEvaluation = {
                  timestamp: nowMs,
                  candleCloseTs,
                  baselineTs: nextBaseline,
                  triggeredSide: 'BASELINE_AWAITING_NEXT_CANDLE',
                };
              } else {
                const baselineTs = Math.max(
                  Number(ctrlState?.initialBaselineCandleTs || 0),
                  startupBaselineCandleTs
                );
                const lastProcessedTs = Number(ctrlState?.lastProcessedClosedCandleTs || 0);
                const lastEntryTs = Number(ctrlState?.lastEntryCandleTs || 0);
                const candleAgeMs = nowMs - candleCloseTs;
                const isAfterBaseline = candleCloseTs > baselineTs;
                const isUnprocessedCandle = candleCloseTs > lastProcessedTs && candleCloseTs > lastEntryTs;
                const isFreshSignal = candleAgeMs >= 0 && candleAgeMs <= 45_000;

                if (!isAfterBaseline) {
                  serverAutoEngineStatus.lastGateEvaluation = {
                    timestamp: nowMs,
                    candleCloseTs,
                    baselineTs,
                    triggeredSide: 'WAITING_NEW_CANDLE_AFTER_ARM',
                  };
                } else if (!isUnprocessedCandle) {
                  serverAutoEngineStatus.lastGateEvaluation = {
                    timestamp: nowMs,
                    candleCloseTs,
                    lastProcessedTs,
                    triggeredSide: 'ALREADY_PROCESSED_CANDLE',
                  };
                } else if (!isFreshSignal) {
                  // Reject aging signal (> 45s old) and persist closed candle timestamp so it is never re-evaluated
                  persistControlPatch(
                    (cur) => ({
                      lastProcessedClosedCandleTs: Math.max(
                        Number(cur?.lastProcessedClosedCandleTs || 0),
                        candleCloseTs
                      ),
                    }),
                    'server-aging-candle-rejected'
                  );
                  serverAutoEngineStatus.lastProcessedClosedCandleTs = candleCloseTs;
                  serverAutoEngineStatus.lastGateEvaluation = {
                    timestamp: nowMs,
                    candleCloseTs,
                    candleAgeSec: Math.round(candleAgeMs / 1000),
                    triggeredSide: 'REJECTED_AGING_SIGNAL',
                  };
                  console.log(
                    `[ServerAutoEngine] Rejected aging candle ${candleCloseTs} (age=${Math.round(candleAgeMs / 1000)}s > 45s limit).`
                  );
                } else {
                  // Mark this newly closed candle as processed immediately in control-state.json
                  persistControlPatch(
                    (cur) => ({
                      lastProcessedClosedCandleTs: Math.max(
                        Number(cur?.lastProcessedClosedCandleTs || 0),
                        candleCloseTs
                      ),
                    }),
                    'server-candle-evaluated'
                  );
                  serverAutoEngineStatus.lastProcessedClosedCandleTs = candleCloseTs;

                  // Strict Chop, Stretch & Confluence Risk Gates:
                  // 1. 15m ADX(14) & 5m ADX(14)
                  const adx15m = compute15mAdx(candles15m);
                  const adx5m = compute15mAdx(candles5m);
                  const adxPassed = adx15m >= 22;

                  // 2. Daily Central Pivot Range (BC <= price <= TC) & Wide CPR > 0.75% Chop Block
                  const cpr = computeDailyCpr(candles15m, cross.closedClose);
                  const outsideCpr = !cpr.insideCpr(cross.closedClose);
                  const cprNotWideChop = cpr.cprWidthPct <= 0.75;

                  // 3. 15m EMA50 + VWAP alignment & AI 3-Strategy Suitability Scoring & Auto-Switch (only when no position is open)
                  const ema50_15m = compute15mEma50(candles15m, cross.closedClose);
                  const alignedAboveBoth = cross.closedClose > ema50_15m && cross.closedClose > cross.closedVwap;
                  const alignedBelowBoth = cross.closedClose < ema50_15m && cross.closedClose < cross.closedVwap;
                  const priceAlignedBoth = alignedAboveBoth || alignedBelowBoth;
                  let activeStrategyMode = String(ctrlState?.sniperStrategyMode || 'EMA_9_21_MOMENTUM_5M');

                  const clampPct = (v: number) => Math.max(12, Math.min(98, Math.round(v)));
                  let rawMtf50 = 30 + (adx15m >= 24 ? 36 + Math.min(20, (adx15m - 24) * 1.4) : Math.max(0, (adx15m - 14) * 2.2));
                  rawMtf50 += priceAlignedBoth ? 18 : -12;
                  if (cpr.cprWidthPct > 0.75) rawMtf50 -= 14;

                  let rawEma15 = 30 + (cpr.cprWidthPct <= 0.45 ? 34 + Math.min(16, (0.45 - cpr.cprWidthPct) * 40) : cpr.cprWidthPct <= 0.75 ? Math.max(0, (0.75 - cpr.cprWidthPct) * 55) : -15);
                  rawEma15 += adx5m >= 20 ? 22 + Math.min(14, (adx5m - 20) * 1.1) : Math.max(-10, (adx5m - 15) * 2.0);

                  let rawCam25 = 32 + (adx5m < 20 ? 34 + Math.min(20, (20 - adx5m) * 2.2) : -Math.min(16, (adx5m - 20) * 1.1));
                  rawCam25 += cpr.cprWidthPct > 0.75 ? 32 + Math.min(16, (cpr.cprWidthPct - 0.75) * 30) : cpr.cprWidthPct > 0.45 ? 18 : -8;
                  if (!priceAlignedBoth) rawCam25 += 12;

                  if (adx15m >= 24 && priceAlignedBoth) {
                    rawMtf50 = Math.max(rawMtf50, 82, rawEma15 + 14, rawCam25 + 16);
                  } else if (cpr.cprWidthPct <= 0.45 && adx5m >= 20) {
                    rawEma15 = Math.max(rawEma15, 80, rawMtf50 + 14, rawCam25 + 15);
                  } else {
                    rawCam25 = Math.max(rawCam25, 78, rawMtf50 + 14, rawEma15 + 14);
                  }

                  const mtf50Score = clampPct(rawMtf50);
                  const camarilla25Score = clampPct(rawCam25);
                  const ema15Score = clampPct(rawEma15);
                  const suitabilityStripText = `$50 MTF: ${mtf50Score}% · $25 Cam: ${camarilla25Score}% · $15 EMA: ${ema15Score}%`;

                  const getModeScore = (m: string) =>
                    m === 'UNIFIED_MTF_PULLBACK'
                      ? mtf50Score
                      : m === 'CAMARILLA_SNAPBACK_25'
                      ? camarilla25Score
                      : ema15Score;

                  let highestMode = 'CAMARILLA_SNAPBACK_25';
                  let highestReason = `AI SWITCHED → $25 TARGET (${camarilla25Score}% Mean-Rev Score)`;
                  if (mtf50Score >= ema15Score && mtf50Score >= camarilla25Score) {
                    highestMode = 'UNIFIED_MTF_PULLBACK';
                    highestReason = `AI SWITCHED → $50 TARGET (${mtf50Score}% Trend Score)`;
                  } else if (ema15Score >= mtf50Score && ema15Score >= camarilla25Score) {
                    highestMode = 'EMA_9_21_MOMENTUM_5M';
                    highestReason = `AI SWITCHED → $15 TARGET (${ema15Score}% Breakout Score)`;
                  }

                  if (ctrlState?.autoRegimeEnabled !== false) {
                    const curModeScore = getModeScore(activeStrategyMode);
                    const topScore = getModeScore(highestMode);
                    const leadPct = topScore - curModeScore;
                    if (highestMode !== activeStrategyMode && leadPct >= 10) {
                      activeStrategyMode = highestMode;
                      persistControlPatch(
                        () => ({
                          sniperStrategyMode: highestMode,
                          autoRegimeLastRoutedReason: highestReason,
                        }),
                        'server-auto-regime-router'
                      );
                      console.log(`[ServerAutoEngine] ${highestReason} (${suitabilityStripText}, +${leadPct}% lead)`);
                    } else if (!ctrlState?.autoRegimeLastRoutedReason) {
                      persistControlPatch(
                        () => ({
                          autoRegimeLastRoutedReason: highestReason,
                        }),
                        'server-auto-regime-router'
                      );
                    }
                  }

                  // 4. 15m EMA9 / EMA21 Alignment matching 5m EMA9/EMA21 direction
                  const ema15m = computeClosed15mEmaAlignment(candles15m);
                  const ema15mLongOk = !ema15m.isValid || ema15m.direction === 'LONG';
                  const ema15mShortOk = !ema15m.isValid || ema15m.direction === 'SHORT';

                  // 5. Anti-Exhaustion Stretch Gate:
                  //    a) Price stretched > 1.5 * atr5m from 5m VWAP -> STRETCHED
                  //    b) Consecutive same-direction closed 5m candles >= 8 -> STRETCHED
                  const vwapDist = Math.abs(cross.closedClose - cross.closedVwap);
                  const vwapStretched = cross.atr5m > 0 && vwapDist > 1.5 * cross.atr5m;
                  const candleStreak = evaluateConsecutiveSameDirection5mBars(candles5m);
                  const longBarExhausted = candleStreak.direction === 'LONG' && candleStreak.consecutiveCount >= 8;
                  const shortBarExhausted = candleStreak.direction === 'SHORT' && candleStreak.consecutiveCount >= 8;

                  // 6. Directional Trigger + Full Confluence (or $25 Target Camarilla Snapback when active)
                  const camSnap = evaluateServerCamarillaSnapback25(
                    candles5m,
                    candles15m,
                    cross.closedClose,
                    cross.closedVwap,
                    cross.closedEma21,
                    cross.atr5m
                  );
                  const isCamarilla25Active = activeStrategyMode === 'CAMARILLA_SNAPBACK_25';
                  const isLongTrigger = isCamarilla25Active
                    ? camSnap.longSnapback
                    : cross.longCross && outsideCpr && cprNotWideChop && adxPassed && ema15mLongOk && !vwapStretched && !longBarExhausted;
                  const isShortTrigger = isCamarilla25Active
                    ? camSnap.shortSnapback
                    : cross.shortCross && outsideCpr && cprNotWideChop && adxPassed && ema15mShortOk && !vwapStretched && !shortBarExhausted;

                  serverAutoEngineStatus.lastGateEvaluation = {
                    timestamp: nowMs,
                    candleCloseTs,
                    candleAgeSec: Math.round(candleAgeMs / 1000),
                    activeStrategyMode,
                    adx15m,
                    adx5m,
                    adxPassed,
                    cprWidthPct: cpr.cprWidthPct,
                    cprNotWideChop,
                    outsideCpr,
                    ema15mDirection: ema15m.direction,
                    vwapDist: +vwapDist.toFixed(2),
                    vwapStretchLimit: +(1.5 * (cross.atr5m || 0)).toFixed(2),
                    vwapStretched,
                    consecutiveSameDirBars: candleStreak.consecutiveCount,
                    stretchedBlocked: vwapStretched || longBarExhausted || shortBarExhausted,
                    camarillaZoneHit: camSnap.zoneHit,
                    camarillaPattern: camSnap.rejectionPattern,
                    rsi5m: camSnap.rsi5m,
                    postSlCooldownRemainingSec: 0,
                    postTpCooldownRemainingSec: 0,
                    sl24hCount: slTimestamps24h.length,
                    triggeredSide: isLongTrigger ? 'LONG' : isShortTrigger ? 'SHORT' : 'NONE',
                  };

                  if (isLongTrigger || isShortTrigger) {
                    const signalSide: ProfitLadderSide = isLongTrigger ? 'LONG' : 'SHORT';
                    const signalFingerprint = `${targetSymbol}_${signalSide}_${candleCloseTs}`;

                    // ATOMIC SERVER-SIDE PRE-TRADE LOCK
                    isExecutingOrder = true;
                    try {
                      // Step 1: Query live positions and open orders directly from Delta Exchange India
                      if (deps.fetchSignedGet && deps.dispatchOrder) {
                        const [posRes, ordRes] = await Promise.all([
                          deps.fetchSignedGet(creds.apiKey, creds.apiSecret, '/v2/positions/margined'),
                          deps.fetchSignedGet(creds.apiKey, creds.apiSecret, '/v2/orders?state=open'),
                        ]);

                        const livePosList = posRes?.ok && Array.isArray(posRes.json?.result) ? posRes.json.result : [];
                        const hasLivePosition = livePosList.some((p: any) => {
                          const sz = Math.abs(Number(p?.size || 0));
                          const sym = String(p?.product_symbol || p?.symbol || '').toUpperCase();
                          return sz > 0 && !isOptionContractSymbol(sym) && normalizePairKey(sym) === targetSymbol;
                        });

                        const liveOrdList = ordRes?.ok && Array.isArray(ordRes.json?.result) ? ordRes.json.result : [];
                        const hasOpenTargetOrder = liveOrdList.some((o: any) => {
                          const sym = String(o?.product_symbol || o?.symbol || '').toUpperCase();
                          return !isOptionContractSymbol(sym) && normalizePairKey(sym) === targetSymbol;
                        });

                        if (hasLivePosition || hasOpenTargetOrder) {
                          console.log(`[ServerAutoEngine] Pre-trade lock: Aborting ${targetSymbol}, position or open order already exists on exchange.`);
                        } else {
                          // Re-verify candle timestamp, 45s freshness, and fingerprint against latest control-state.json
                          const latestCtrl = loadControlState();
                          const existingFingerprints: string[] = Array.isArray(latestCtrl?.executedSignalFingerprints)
                            ? latestCtrl.executedSignalFingerprints
                            : [];
                          const elapsedBeforeDispatchMs = Date.now() - candleCloseTs;

                          if (
                            candleCloseTs <= Number(latestCtrl?.lastEntryCandleTs || 0) ||
                            candleCloseTs <= Number(latestCtrl?.initialBaselineCandleTs || 0) ||
                            existingFingerprints.includes(signalFingerprint) ||
                            elapsedBeforeDispatchMs > 45_000
                          ) {
                            console.log(
                              `[ServerAutoEngine] Pre-trade lock: Aborting duplicate/aging signal (${signalFingerprint}, age=${Math.round(elapsedBeforeDispatchMs / 1000)}s).`
                            );
                          } else {
                            // Persist lastEntryCandleTs, lastProcessedClosedCandleTs, and executedSignalFingerprints (last 50) atomically BEFORE dispatch
                            persistControlPatch(
                              (cur) => {
                                const prevFp: string[] = Array.isArray(cur?.executedSignalFingerprints)
                                  ? cur.executedSignalFingerprints
                                  : [];
                                const nextFp = [...prevFp.filter((f) => f !== signalFingerprint), signalFingerprint].slice(-50);
                                return {
                                  lastEntryCandleTs: candleCloseTs,
                                  lastProcessedClosedCandleTs: Math.max(
                                    Number(cur?.lastProcessedClosedCandleTs || 0),
                                    candleCloseTs
                                  ),
                                  executedSignalFingerprints: nextFp,
                                };
                              },
                              'server-auto-engine'
                            );

                            // Resolve exact Delta Exchange India product_id, tick size, and contract multiplier for targetSymbol
                            const pairSpec = getPairSpec(targetSymbol);
                            const productMeta = deps.resolveProduct
                              ? deps.resolveProduct(targetSymbol)
                              : {
                                  product_id: targetSymbol === 'BTCUSD' ? 27 : 27,
                                  symbol: targetSymbol,
                                  canonicalSymbol: `${targetSymbol}T`,
                                  contractValue: pairSpec.contractSize,
                                  tickSize: pairSpec.tickSize,
                                };
                            const productId = productMeta.product_id;

                            // Dynamic ATR Stop-Loss + Auto Lot Scaling before dispatching order
                            const orderSide = isLongTrigger ? 'buy' : 'sell';
                            const side: ProfitLadderSide = signalSide;
                            const estEntryPrice = cross.closedClose;
                            const safeAtr = cross.atr5m > 0 ? cross.atr5m : estEntryPrice * 0.005;
                            const riskBudgetUsd =
                              activeStrategyMode === 'UNIFIED_MTF_PULLBACK' || activeTier === 'STANDARD_50'
                                ? 50
                                : isCamarilla25Active || activeTier === 'TIER_25'
                                ? 25
                                : 15;
                            const dynamicRisk = computeDynamicAtrSlAndContracts({
                              entryPrice: estEntryPrice,
                              side,
                              atr5m: safeAtr,
                              symbol: targetSymbol,
                              riskBudgetUsd,
                            });
                            const slDist = isCamarilla25Active
                              ? Math.max(camSnap.slDist, estEntryPrice * 0.0018)
                              : dynamicRisk.slDistance;

                            let orderContracts = dynamicRisk.contracts;
                            if (
                              lotConfig.capitalAllocationMode === 'fixed_lots' ||
                              lotConfig.allocationMode === 'fixed_lots'
                            ) {
                              orderContracts = normalizeContractsInput(
                                lotConfig.lotSizeByPair?.[targetSymbol] ?? lotConfig.fixedLots ?? 10,
                                targetSymbol,
                                10
                              );
                            } else {
                              // Auto Risk-Margin Default: compute contracts from live Delta India margin, equity, maxRiskPerTradePct, and <=50% margin cap
                              let liveAvailMarginUsd = 1000;
                              let liveTotalEquityUsd = 1000;
                              if (tradingMode === 'LIVE') {
                                try {
                                  const balRes = await deps.fetchSignedGet(
                                    creds.apiKey,
                                    creds.apiSecret,
                                    '/v2/wallet/balances'
                                  );
                                  const balances = Array.isArray(balRes?.json?.result)
                                    ? balRes.json.result
                                    : [];
                                  const usdAsset =
                                    balances.find((b: any) =>
                                      ['USD', 'USDT', 'USDC'].includes(
                                        String(b.asset_symbol || b.currency || '').toUpperCase()
                                      )
                                    ) || balances[0];
                                  if (usdAsset) {
                                    const avail = Number(usdAsset.available_balance ?? usdAsset.balance ?? 0);
                                    const eq = Number(usdAsset.balance ?? usdAsset.available_balance ?? 0);
                                    if (Number.isFinite(avail) && avail > 0) liveAvailMarginUsd = avail;
                                    if (Number.isFinite(eq) && eq > 0) liveTotalEquityUsd = Math.max(eq, liveAvailMarginUsd);
                                  }
                                } catch {}
                              }
                              const autoSized = computeAutoRiskMarginContracts({
                                pair: targetSymbol,
                                availableMarginUsd: liveAvailMarginUsd,
                                availableEquityUsd: liveTotalEquityUsd,
                                markPrice: estEntryPrice,
                                slDistanceUsd: slDist,
                                leverage: lotConfig.defaultLeverage || 10,
                                maxRiskPerTradePct: lotConfig.maxRiskPerTradePct || 1.0,
                                maxMarginUtilPct: 50,
                              });
                              orderContracts = autoSized.effectiveContracts;
                            }

                            const stratClientTag =
                              activeStrategyMode === 'UNIFIED_MTF_PULLBACK'
                                ? 'MTF50'
                                : isCamarilla25Active
                                ? 'CAM25'
                                : 'EMA15';

                            const orderRes = await deps.dispatchOrder({
                              apiKey: creds.apiKey,
                              apiSecret: creds.apiSecret,
                              environment: creds.environment,
                              orderPayload: {
                                product_id: productId,
                                product_symbol: productMeta.symbol,
                                size: orderContracts,
                                side: orderSide,
                                order_type: 'market_order',
                                client_order_id: `srv-${stratClientTag}-${Date.now()}`,
                              },
                            });

                            if (orderRes?.ok) {
                              const entryPrice = estEntryPrice;
                              const rawInitialSl = isLongTrigger
                                ? entryPrice - slDist
                                : entryPrice + slDist;
                              const initialSl = roundPriceToPairTick(rawInitialSl, targetSymbol);

                              // Sync initial Stop-Loss protection
                              if (deps.syncStopLoss && deps.stopLossStore && deps.cancelOrder && deps.fetchSignedGet) {
                                await deps.syncStopLoss({
                                  apiKey: creds.apiKey,
                                  apiSecret: creds.apiSecret,
                                  environment: creds.environment,
                                  productSymbol: productMeta.symbol,
                                  canonicalSymbol: productMeta.canonicalSymbol,
                                  productId,
                                  positionSide: side,
                                  remainingContracts: orderContracts,
                                  stopLossPrice: initialSl,
                                  entryPrice,
                                  store: deps.stopLossStore,
                                  fetchSignedGet: deps.fetchSignedGet,
                                  cancelOrder: deps.cancelOrder,
                                  dispatchOrder: deps.dispatchOrder,
                                });
                              }

                              const posKey = buildPositionKey(targetSymbol, side, entryPrice);
                              runnerStateMap[posKey] = {
                                key: posKey,
                                symbol: targetSymbol,
                                side,
                                entryPrice,
                                initialStopLoss: initialSl,
                                initialLots: orderContracts,
                                earlyBeRatcheted: false,
                                tp1Hit: false,
                                tp2Hit: false,
                                tp3Hit: false,
                                tp4Hit: false,
                                highestStageReached: 0,
                                slFloor: 0,
                                activeTrailSl: initialSl,
                                lastRunner5mBarTime: candleCloseTs,
                                activeStopOrderId: null,
                                updatedAt: Date.now(),
                              };
                              saveRunnerStateMapAtomic(DATA_DIR, runnerStateMap);

                              if (deps.saveConfig) {
                                deps.saveConfig({
                                  lockedLadderState: {
                                    positionKey: posKey,
                                    highestStepReached: 0,
                                    lockedStopLoss: initialSl,
                                  },
                                });
                              }

                              const coinQty = computePairCoinQty(orderContracts, targetSymbol);
                              if (deps.appendAuditLog) {
                                deps.appendAuditLog({
                                  type: 'TRADE_ENTRY',
                                  category: 'AUTO_PILOT',
                                  title: `24/7 AUTO-PILOT ENTRY: ${targetSymbol} ${side} ${orderContracts} CTS`,
                                  message: `Headless 24/7 order filled: ${orderContracts} cts (${coinQty.toFixed(4)} ${pairSpec.baseAsset}) ${targetSymbol} ${side} @ ~$${entryPrice.toFixed(2)}, SL: $${initialSl.toFixed(2)} [${activeStrategyMode}]`,
                                  symbol: targetSymbol,
                                  side,
                                  contracts: orderContracts,
                                  price: entryPrice,
                                  stopLoss: initialSl,
                                  mode: 'LIVE',
                                  timestamp: Date.now(),
                                });
                              }

                              serverAutoEngineStatus.lastExecution = {
                                stage: 'ENTRY_EXECUTED',
                                symbol: targetSymbol,
                                side,
                                contracts: orderContracts,
                                riskBudgetUsd,
                                slDist,
                                entryPrice,
                                initialSl,
                                orderId: orderRes.orderId ?? null,
                                candleTs: candleCloseTs,
                                fingerprint: signalFingerprint,
                                timestamp: Date.now(),
                              };
                              console.log(`[ServerAutoEngine] Live Automated Entry Executed (${signalFingerprint}): ${side} ${orderContracts} cts ${targetSymbol} @ ~$${entryPrice}, Dynamic SL: $${initialSl} (Dist $${slDist}, Risk Cap $${riskBudgetUsd})`);
                            }
                          }
                        }
                      }
                    } catch (err: any) {
                      console.warn('[ServerAutoEngine] Automated entry execution error:', err?.message || err);
                    } finally {
                      isExecutingOrder = false;
                    }
                  }
                }
              }
            }
          } else {
            serverAutoEngineStatus.lastGateEvaluation = {
              timestamp: nowMs,
              postSlCooldownRemainingSec: isPostSlCooldown ? Math.ceil((20 * 60 * 1000 - (nowMs - lastStopLossTs)) / 1000) : 0,
              postTpCooldownRemainingSec: isPostTpCooldown ? Math.ceil((15 * 60 * 1000 - (nowMs - lastTakeProfitTs)) / 1000) : 0,
              daily3SlHalted: isDaily3SlHalted,
              sl24hCount: slTimestamps24h.length,
              triggeredSide: 'COOLDOWN_BLOCKED',
            };
          }
        }
      }

      serverAutoEngineStatus.lastEngineTickAt = Date.now();
      serverAutoEngineStatus.lastCheckMs = startMs;
      serverAutoEngineStatus.lastCycleDurationMs = Date.now() - startMs;
    } catch (err: any) {
      serverAutoEngineStatus.lastError = err?.message || 'Worker cycle error';
      serverAutoEngineStatus.running = false;
      serverAutoEngineStatus.lastEngineTickAt = Date.now();
    } finally {
      isWorkerBusy = false;
    }
  };

  // Start headless 24/7 5-second worker immediately on server/PM2 boot (no browser client required)
  console.log(`[ServerAutoEngine] 24/7 Headless Engine hydrated from ~/.deltaai-data/config.json — starting ${HEADLESS_WORKER_INTERVAL_MS / 1000}s background loop.`);
  setTimeout(() => {
    void runHeadlessEngineCycle();
  }, 1500);
  setInterval(() => {
    void runHeadlessEngineCycle();
  }, HEADLESS_WORKER_INTERVAL_MS);
}

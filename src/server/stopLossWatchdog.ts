import fs from 'fs';
import path from 'path';

export interface RecordedPositionStop {
  symbol: string; // e.g. BTCUSD
  canonicalSymbol: string; // e.g. BTCUSDT
  productId?: number;
  side: 'LONG' | 'SHORT';
  contracts: number;
  entryPrice: number;
  stopLossPrice: number;
  initialRiskPerUnit: number;
  slOrderId?: string | number | null;
  updatedAt: number;
  mode: 'LIVE';
}

export interface WatchdogEvaluationPosition {
  symbol: string;
  rawSymbol?: string;
  productId?: number;
  side: 'LONG' | 'SHORT';
  contracts: number;
  entryPrice: number;
  markPrice: number;
  stopLoss?: number;
  unrealisedPnl?: number;
}

export interface HardDrawdownBreachEvaluation {
  shouldTrigger: boolean;
  reason: string | null;
  breachType: 'NONE' | 'SL_BREACH_0_15_PCT' | 'MAX_R_LOSS_1_5R' | 'BOTH';
  breachPctBeyondSl: number;
  rMultiple: number;
  effectiveStopLoss: number;
  markPrice: number;
}

export interface WatchdogExecutionRecord {
  id: string;
  timestamp: number;
  symbol: string;
  side: 'LONG' | 'SHORT';
  contracts: number;
  entryPrice: number;
  stopLossPrice: number;
  markPrice: number;
  breachPctBeyondSl: number;
  rMultiple: number;
  reason: string;
  closeOrderId?: string | number | null;
  ok: boolean;
  error?: string;
}

export const HARD_STOP_SL_BREACH_TOLERANCE_PCT = 0.0015; // 0.15% beyond recorded stop-loss
export const HARD_STOP_MAX_NEGATIVE_R = -1.5; // -1.5R hard loss cap
export const DEFAULT_MANDATORY_SL_DISTANCE_PCT = 0.012; // 1.2% fallback SL if omitted on entry

function normalizePerpSymbolKey(symbol: string): string {
  const s = String(symbol || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (s.endsWith('USDT')) return `${s.slice(0, -4)}USD`;
  return s;
}

/**
 * Pure deterministic evaluator for the 10-second Hard Drawdown Watchdog.
 * Triggers when live mark price breaches recorded stopLoss by > 0.15% OR loss exceeds -1.5R.
 */
export function evaluateHardDrawdownBreach(
  pos: WatchdogEvaluationPosition,
  recordedStop?: RecordedPositionStop | null
): HardDrawdownBreachEvaluation {
  const markPrice = Number(pos.markPrice || 0);
  const entryPrice = Number(pos.entryPrice || recordedStop?.entryPrice || 0);
  const rawSl = Number(recordedStop?.stopLossPrice || pos.stopLoss || 0);

  if (!Number.isFinite(markPrice) || markPrice <= 0 || !Number.isFinite(entryPrice) || entryPrice <= 0) {
    return {
      shouldTrigger: false,
      reason: null,
      breachType: 'NONE',
      breachPctBeyondSl: 0,
      rMultiple: 0,
      effectiveStopLoss: rawSl,
      markPrice,
    };
  }

  const effectiveStopLoss = rawSl > 0 ? rawSl : 0;
  const riskPerUnit =
    recordedStop?.initialRiskPerUnit && recordedStop.initialRiskPerUnit > 0
      ? recordedStop.initialRiskPerUnit
      : effectiveStopLoss > 0
      ? Math.abs(entryPrice - effectiveStopLoss)
      : entryPrice * DEFAULT_MANDATORY_SL_DISTANCE_PCT;

  const adverseDelta = pos.side === 'LONG' ? entryPrice - markPrice : markPrice - entryPrice;
  const rMultiple = riskPerUnit > 0 ? +(-(adverseDelta / riskPerUnit)).toFixed(3) : 0;

  let breachPctBeyondSl = 0;
  let slBreached = false;
  if (effectiveStopLoss > 0) {
    if (pos.side === 'LONG') {
      const diffBelowSl = effectiveStopLoss - markPrice;
      breachPctBeyondSl = diffBelowSl > 0 ? +((diffBelowSl / effectiveStopLoss) * 100).toFixed(4) : 0;
      slBreached = markPrice <= effectiveStopLoss * (1 - HARD_STOP_SL_BREACH_TOLERANCE_PCT);
    } else {
      const diffAboveSl = markPrice - effectiveStopLoss;
      breachPctBeyondSl = diffAboveSl > 0 ? +((diffAboveSl / effectiveStopLoss) * 100).toFixed(4) : 0;
      slBreached = markPrice >= effectiveStopLoss * (1 + HARD_STOP_SL_BREACH_TOLERANCE_PCT);
    }
  }

  const rBreached = rMultiple <= HARD_STOP_MAX_NEGATIVE_R;

  if (!slBreached && !rBreached) {
    return {
      shouldTrigger: false,
      reason: null,
      breachType: 'NONE',
      breachPctBeyondSl,
      rMultiple,
      effectiveStopLoss,
      markPrice,
    };
  }

  const breachType: HardDrawdownBreachEvaluation['breachType'] =
    slBreached && rBreached ? 'BOTH' : slBreached ? 'SL_BREACH_0_15_PCT' : 'MAX_R_LOSS_1_5R';

  const parts: string[] = [];
  if (slBreached) {
    parts.push(
      `Mark $${markPrice.toFixed(2)} breached SL $${effectiveStopLoss.toFixed(2)} by ${breachPctBeyondSl.toFixed(2)}% (> 0.15%)`
    );
  }
  if (rBreached) {
    parts.push(`Loss reached ${rMultiple.toFixed(2)}R (exceeds -1.50R hard limit)`);
  }

  return {
    shouldTrigger: true,
    reason: parts.join(' & '),
    breachType,
    breachPctBeyondSl,
    rMultiple,
    effectiveStopLoss,
    markPrice,
  };
}

/**
 * Computes a mandatory safe Stop-Loss price if an order fill didn't specify one explicitly.
 * When `allowProfitSide` is true (ratcheted/trailed stops), profit-locked stops above entry (LONG)
 * or below entry (SHORT) are preserved instead of reverted to a loss-side fallback.
 */
export function resolveMandatoryStopLossPrice(params: {
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  requestedStopLoss?: number | null;
  fallbackPct?: number;
  allowProfitSide?: boolean;
}): number {
  const entry = Number(params.entryPrice || 0);
  const reqSl = Number(params.requestedStopLoss || 0);
  const pct = params.fallbackPct ?? DEFAULT_MANDATORY_SL_DISTANCE_PCT;
  if (!Number.isFinite(entry) || entry <= 0) return 0;

  if (Number.isFinite(reqSl) && reqSl > 0) {
    const validDirection = params.allowProfitSide
      ? true
      : params.side === 'LONG'
      ? reqSl < entry
      : reqSl > entry;
    if (validDirection) {
      return Number(reqSl.toFixed(entry >= 100 ? 2 : 4));
    }
  }

  const derived = params.side === 'LONG' ? entry * (1 - pct) : entry * (1 + pct);
  return Number(derived.toFixed(entry >= 100 ? 2 : 4));
}

export class StopLossWatchdogStore {
  private filePath: string;
  private records: Map<string, RecordedPositionStop> = new Map();
  private recentExecutions: WatchdogExecutionRecord[] = [];
  private triggerCooldownMap: Map<string, number> = new Map();

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'position-stops.json');
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const list: RecordedPositionStop[] = Array.isArray(parsed.stops) ? parsed.stops : [];
        for (const item of list) {
          if (item && item.symbol && item.stopLossPrice > 0) {
            this.records.set(normalizePerpSymbolKey(item.symbol), item);
          }
        }
        if (Array.isArray(parsed.recentExecutions)) {
          this.recentExecutions = parsed.recentExecutions.slice(0, 50);
        }
      }
    } catch {
      // Non-fatal startup fallback
    }
  }

  private persistToDisk(): void {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        this.filePath,
        JSON.stringify(
          {
            stops: Array.from(this.records.values()),
            recentExecutions: this.recentExecutions.slice(0, 50),
            updatedAt: Date.now(),
          },
          null,
          2
        ),
        'utf8'
      );
    } catch {
      // Non-fatal persistence fallback
    }
  }

  upsertStop(stop: RecordedPositionStop): RecordedPositionStop {
    const key = normalizePerpSymbolKey(stop.symbol);
    const existing = this.records.get(key);
    const samePosition =
      existing &&
      existing.side === stop.side &&
      Math.abs(existing.entryPrice - stop.entryPrice) / Math.max(1, stop.entryPrice) < 0.005;
    const initialRiskPerUnit =
      samePosition && existing.initialRiskPerUnit > 0
        ? existing.initialRiskPerUnit
        : stop.initialRiskPerUnit > 0
        ? stop.initialRiskPerUnit
        : Math.max(Math.abs(stop.entryPrice - stop.stopLossPrice), stop.entryPrice * 0.004);

    const merged: RecordedPositionStop = {
      ...stop,
      symbol: key,
      initialRiskPerUnit,
      updatedAt: Date.now(),
    };
    this.records.set(key, merged);
    this.persistToDisk();
    return merged;
  }

  getStop(symbol: string): RecordedPositionStop | undefined {
    return this.records.get(normalizePerpSymbolKey(symbol));
  }

  removeStop(symbol: string): void {
    const key = normalizePerpSymbolKey(symbol);
    if (this.records.delete(key)) {
      this.persistToDisk();
    }
  }

  listStops(): RecordedPositionStop[] {
    return Array.from(this.records.values());
  }

  reconcileOpenSymbols(openSymbols: string[]): void {
    const openSet = new Set(openSymbols.map(normalizePerpSymbolKey));
    let mutated = false;
    for (const key of Array.from(this.records.keys())) {
      if (!openSet.has(key)) {
        this.records.delete(key);
        mutated = true;
      }
    }
    if (mutated) this.persistToDisk();
  }

  canExecuteWatchdogFor(symbol: string, cooldownMs = 60_000): boolean {
    const key = normalizePerpSymbolKey(symbol);
    const until = this.triggerCooldownMap.get(key) || 0;
    return Date.now() >= until;
  }

  markWatchdogExecuted(record: WatchdogExecutionRecord, cooldownMs = 60_000): void {
    const key = normalizePerpSymbolKey(record.symbol);
    this.triggerCooldownMap.set(key, Date.now() + cooldownMs);
    this.recentExecutions = [record, ...this.recentExecutions].slice(0, 50);
    if (record.ok) {
      this.records.delete(key);
    }
    this.persistToDisk();
  }

  getRecentExecutions(): WatchdogExecutionRecord[] {
    return this.recentExecutions;
  }
}

export type ExchangeStopSyncStatus = 'SYNCED' | 'SYNCING' | 'RETRYING' | 'FAILED' | 'RECONCILING';

export interface SyncNativeStopLossDeps {
  apiKey: string;
  apiSecret: string;
  environment: 'PROD' | 'TESTNET';
  productId?: number;
  productSymbol: string;
  canonicalSymbol: string;
  positionSide: 'LONG' | 'SHORT';
  remainingContracts: number;
  stopLossPrice: number;
  entryPrice: number;
  initialRiskPerUnit?: number;
  allowProfitSide?: boolean;
  timeoutMs?: number;
  clientOrderId?: string;
  store: StopLossWatchdogStore;
  fetchSignedGet: (
    apiKey: string,
    apiSecret: string,
    requestPath: string,
    ttlMsOrOptions?: number | { ttlMs?: number; forceRefresh?: boolean; timeoutMs?: number }
  ) => Promise<{ ok: boolean; status: number; json: any; isTimeout?: boolean }>;
  dispatchOrder: (params: {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    orderPayload: Record<string, any>;
    timeoutMs?: number;
  }) => Promise<{
    ok: boolean;
    httpStatus?: number;
    orderId?: string | number | null;
    orderResult?: any;
    state?: string;
    errorCode?: string;
    errorMessage?: string;
    isTimeout?: boolean;
  }>;
  cancelOrder: (params: {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    orderId: number | string;
    productId: number;
    timeoutMs?: number;
  }) => Promise<{ ok: boolean; status: number; message?: string; isTimeout?: boolean }>;
}

export interface SyncNativeStopLossResult {
  ok: boolean;
  action: 'CREATED' | 'REUSED' | 'CANCELLED_ALL' | 'FAILED';
  orderId?: string | number | null;
  stopLossPrice: number;
  remainingContracts: number;
  cancelledCount: number;
  isTimeout?: boolean;
  oldStopPreserved?: boolean;
  warning?: string;
}

/**
 * Generates a deterministic <= 32 character `client_order_id` for Delta Exchange India `POST /v2/orders`.
 * Deterministic per (productId, side, stopPrice, remainingContracts) so retries and post-timeout
 * reconciliation detect whether a timed-out stop placement already landed on the exchange.
 */
export function buildProtectiveStopClientOrderId(params: {
  productId?: number;
  symbol: string;
  side: 'LONG' | 'SHORT';
  stopPriceStr: string;
  remainingContracts: number;
}): string {
  const idPart = params.productId && params.productId > 0
    ? String(Math.floor(params.productId))
    : normalizePerpSymbolKey(params.symbol).slice(0, 6);
  const dir = params.side === 'LONG' ? 'L' : 'S';
  const cleanPx = String(params.stopPriceStr).replace(/[^0-9.]/g, '').replace('.', 'p');
  const qty = Math.max(1, Math.floor(params.remainingContracts));
  const raw = `sl_${idPart}_${dir}_${cleanPx}_${qty}`;
  if (raw.length <= 32) return raw;
  // Compact FNV-1a 32-bit hex suffix when price string is unusually long
  let hash = 0x811c9dc5;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const hex = hash.toString(16).padStart(8, '0');
  return `sl_${idPart}_${dir}_${qty}_${hex}`.slice(0, 32);
}

/**
 * Filters Delta Exchange India `/v2/orders?state=open` rows down to protective stop-loss orders
 * for the given symbol/product (explicitly excluding `take_profit_order` legs).
 */
export function extractMatchingStopLossOrders(params: {
  openOrders: any[];
  productId?: number;
  symbol: string;
  positionSide: 'LONG' | 'SHORT';
}): any[] {
  const normSym = normalizePerpSymbolKey(params.symbol);
  const closingSide = params.positionSide === 'LONG' ? 'sell' : 'buy';
  return (Array.isArray(params.openOrders) ? params.openOrders : []).filter((ord: any) => {
    const ordSym = normalizePerpSymbolKey(String(ord?.product_symbol || ord?.symbol || ''));
    const pidMatch =
      params.productId && params.productId > 0 && Number(ord?.product_id) === Number(params.productId);
    const symMatch = Boolean(pidMatch || (ordSym && ordSym === normSym));
    if (!symMatch) return false;

    const stopType = String(ord?.stop_order_type || '').toLowerCase();
    if (stopType === 'take_profit_order') return false;
    if (stopType.includes('stop_loss')) return true;

    const isBracket =
      Boolean(ord?.is_bracket_order || ord?.bracket_order) ||
      Number(ord?.bracket_stop_loss_price || 0) > 0;
    if (isBracket) return true;

    const orderType = String(ord?.order_type || ord?.orderType || '').toLowerCase();
    const isReduceOnly = Boolean(ord?.reduce_only || ord?.reduceOnly);
    const hasStopPrice = Number(ord?.stop_price || ord?.stopPrice || 0) > 0;
    const ordSide = String(ord?.side || '').toLowerCase();
    if ((orderType.includes('stop') || hasStopPrice) && isReduceOnly && ordSide === closingSide) {
      return true;
    }
    return false;
  });
}

export function extractStopOrderPrice(ord: any): number {
  const px = Number(
    ord?.stop_price ??
      ord?.stopPrice ??
      ord?.bracket_stop_loss_price ??
      0
  );
  return Number.isFinite(px) && px > 0 ? px : 0;
}

export function extractStopOrderSize(ord: any): number {
  const sz = Number(ord?.unfilled_size ?? ord?.size ?? 0);
  return Number.isFinite(sz) && sz > 0 ? Math.floor(sz) : 0;
}

/**
 * Ensures a single native Delta Exchange India `stop_loss_order` (`reduce_only: true`) exists
 * matching the exact remaining contract size and `stopLossPrice`.
 *
 * SAFETY POLICY (PLACE-BEFORE-CANCEL):
 * - NEVER cancels existing protective stop orders before the replacement stop is confirmed active.
 * - If replacement placement fails or times out, old protective stops remain intact so the position
 *   is never left unprotected.
 */
export async function syncNativeExchangeStopLoss(
  deps: SyncNativeStopLossDeps
): Promise<SyncNativeStopLossResult> {
  const normSym = normalizePerpSymbolKey(deps.productSymbol);
  const remainingContracts = Math.max(0, Math.floor(Number(deps.remainingContracts || 0)));
  const timeoutMs = Math.max(500, Number(deps.timeoutMs || 5000));
  const safeStopPrice =
    remainingContracts > 0
      ? resolveMandatoryStopLossPrice({
          side: deps.positionSide,
          entryPrice: deps.entryPrice,
          requestedStopLoss: deps.stopLossPrice,
          allowProfitSide: deps.allowProfitSide ?? true,
        })
      : 0;

  const existingRecorded = deps.store.getStop(normSym);
  const preservedInitialRisk =
    deps.initialRiskPerUnit && deps.initialRiskPerUnit > 0
      ? deps.initialRiskPerUnit
      : existingRecorded?.initialRiskPerUnit && existingRecorded.initialRiskPerUnit > 0
      ? existingRecorded.initialRiskPerUnit
      : Math.max(Math.abs(deps.entryPrice - safeStopPrice), deps.entryPrice * 0.004);

  // 1. Inspect open orders to find existing protective stop orders for this symbol/product
  let existingSlOrders: any[] = [];
  try {
    const openOrdersRes = await deps.fetchSignedGet(
      deps.apiKey,
      deps.apiSecret,
      '/v2/orders?state=open',
      { forceRefresh: true, timeoutMs }
    );
    if (openOrdersRes.ok && Array.isArray(openOrdersRes.json?.result)) {
      existingSlOrders = extractMatchingStopLossOrders({
        openOrders: openOrdersRes.json.result,
        productId: deps.productId,
        symbol: deps.productSymbol,
        positionSide: deps.positionSide,
      });
    }
  } catch {
    // Non-fatal: continue to place fresh SL if open orders lookup fails
  }

  // If position is fully closed, cancel any lingering stop_loss_order legs and clear registry
  if (remainingContracts <= 0) {
    let cancelledCount = 0;
    for (const ord of existingSlOrders) {
      const ordId = ord?.id || ord?.order_id;
      const ordPid = Number(ord?.product_id || deps.productId || 0);
      if (ordId && ordPid > 0) {
        const cRes = await deps.cancelOrder({
          apiKey: deps.apiKey,
          apiSecret: deps.apiSecret,
          environment: deps.environment,
          orderId: ordId,
          productId: ordPid,
          timeoutMs,
        });
        if (cRes.ok) cancelledCount += 1;
      }
    }
    deps.store.removeStop(normSym);
    return {
      ok: true,
      action: 'CANCELLED_ALL',
      orderId: null,
      stopLossPrice: 0,
      remainingContracts: 0,
      cancelledCount,
    };
  }

  // Check if an exact matching stop_loss_order already exists (same size & within 0.05% stop price)
  const exactMatch = existingSlOrders.find((ord: any) => {
    const ordSize = extractStopOrderSize(ord);
    const ordStopPx = extractStopOrderPrice(ord);
    const priceMatches =
      ordStopPx > 0 && Math.abs(ordStopPx - safeStopPrice) / safeStopPrice <= 0.0005;
    return ordSize === remainingContracts && priceMatches && Boolean(ord?.reduce_only || ord?.is_bracket_order);
  });

  if (exactMatch) {
    const reusedOrderId = exactMatch.id || exactMatch.order_id || null;
    // Exact match is ALREADY confirmed live — safe to cancel duplicate superseded stops now
    let cancelledCount = 0;
    for (const ord of existingSlOrders) {
      const ordId = ord?.id || ord?.order_id;
      if (!ordId || String(ordId) === String(reusedOrderId)) continue;
      if (ord?.is_bracket_order || ord?.bracket_order) continue;
      const ordPid = Number(ord?.product_id || deps.productId || 0);
      if (ordPid > 0) {
        const cRes = await deps.cancelOrder({
          apiKey: deps.apiKey,
          apiSecret: deps.apiSecret,
          environment: deps.environment,
          orderId: ordId,
          productId: ordPid,
          timeoutMs,
        }).catch(() => ({ ok: false, status: 502 }));
        if (cRes.ok) cancelledCount += 1;
      }
    }

    deps.store.upsertStop({
      symbol: normSym,
      canonicalSymbol: deps.canonicalSymbol,
      productId: deps.productId || Number(exactMatch.product_id) || undefined,
      side: deps.positionSide,
      contracts: remainingContracts,
      entryPrice: deps.entryPrice,
      stopLossPrice: extractStopOrderPrice(exactMatch) || safeStopPrice,
      initialRiskPerUnit: preservedInitialRisk,
      slOrderId: reusedOrderId,
      updatedAt: Date.now(),
      mode: 'LIVE',
    });
    return {
      ok: true,
      action: 'REUSED',
      orderId: reusedOrderId,
      stopLossPrice: extractStopOrderPrice(exactMatch) || safeStopPrice,
      remainingContracts,
      cancelledCount,
    };
  }

  // PLACE-BEFORE-CANCEL: Submit fresh native stop_loss_order (reduce_only: true) FIRST!
  const exitSide = deps.positionSide === 'LONG' ? 'sell' : 'buy';
  const stopPriceStr = String(safeStopPrice);
  const clientOrderId =
    deps.clientOrderId ||
    buildProtectiveStopClientOrderId({
      productId: deps.productId,
      symbol: deps.productSymbol,
      side: deps.positionSide,
      stopPriceStr,
      remainingContracts,
    });
  const slPayload: Record<string, any> = {
    product_symbol: deps.productSymbol,
    size: remainingContracts,
    side: exitSide,
    order_type: 'market_order',
    stop_order_type: 'stop_loss_order',
    stop_price: stopPriceStr,
    stop_trigger_method: 'mark_price',
    reduce_only: true,
    client_order_id: clientOrderId,
  };
  if (deps.productId && deps.productId > 0) {
    slPayload.product_id = deps.productId;
  }

  const slRes = await deps.dispatchOrder({
    apiKey: deps.apiKey,
    apiSecret: deps.apiSecret,
    environment: deps.environment,
    orderPayload: slPayload,
    timeoutMs,
  });

  if (!slRes.ok) {
    // CRITICAL: Replacement stop FAILED or TIMED OUT — DO NOT cancel existing protective stops!
    // Persist intended stop in WatchdogStore so the 10s Hard Drawdown Watchdog remains armed.
    const existingLiveOrd = existingSlOrders[0];
    deps.store.upsertStop({
      symbol: normSym,
      canonicalSymbol: deps.canonicalSymbol,
      productId: deps.productId,
      side: deps.positionSide,
      contracts: remainingContracts,
      entryPrice: deps.entryPrice,
      stopLossPrice: existingLiveOrd ? extractStopOrderPrice(existingLiveOrd) || safeStopPrice : safeStopPrice,
      initialRiskPerUnit: preservedInitialRisk,
      slOrderId: existingLiveOrd ? (existingLiveOrd.id || existingLiveOrd.order_id || null) : null,
      updatedAt: Date.now(),
      mode: 'LIVE',
    });
    return {
      ok: false,
      action: 'FAILED',
      orderId: null,
      stopLossPrice: safeStopPrice,
      remainingContracts,
      cancelledCount: 0,
      isTimeout: Boolean(slRes.isTimeout),
      oldStopPreserved: existingSlOrders.length > 0,
      warning: slRes.errorMessage || slRes.errorCode || 'Native stop_loss_order rejected by exchange',
    };
  }

  const newOrderId = slRes.orderId || slRes.orderResult?.id || null;
  const confirmedStopPx = extractStopOrderPrice(slRes.orderResult) || safeStopPrice;

  // ONLY AFTER replacement stop is confirmed live on exchange, cancel superseded old standalone stop orders.
  let cancelledCount = 0;
  for (const ord of existingSlOrders) {
    const ordId = ord?.id || ord?.order_id;
    if (!ordId || (newOrderId != null && String(ordId) === String(newOrderId))) continue;
    if (ord?.is_bracket_order || ord?.bracket_order) continue;
    const ordPid = Number(ord?.product_id || deps.productId || 0);
    if (ordPid > 0) {
      const cRes = await deps.cancelOrder({
        apiKey: deps.apiKey,
        apiSecret: deps.apiSecret,
        environment: deps.environment,
        orderId: ordId,
        productId: ordPid,
        timeoutMs,
      }).catch(() => ({ ok: false, status: 502 }));
      if (cRes.ok) cancelledCount += 1;
    }
  }

  deps.store.upsertStop({
    symbol: normSym,
    canonicalSymbol: deps.canonicalSymbol,
    productId: deps.productId,
    side: deps.positionSide,
    contracts: remainingContracts,
    entryPrice: deps.entryPrice,
    stopLossPrice: confirmedStopPx,
    initialRiskPerUnit: preservedInitialRisk,
    slOrderId: newOrderId,
    updatedAt: Date.now(),
    mode: 'LIVE',
  });

  return {
    ok: true,
    action: 'CREATED',
    orderId: newOrderId,
    stopLossPrice: confirmedStopPx,
    remainingContracts,
    cancelledCount,
  };
}

// ============================================================================
// SINGLE-FLIGHT EXCHANGE STOP-LOSS SYNCHRONIZER (DELTA EXCHANGE INDIA v2)
// ============================================================================

export interface ExchangeStopSyncState {
  key: string;
  symbol: string;
  productId: number;
  side: 'LONG' | 'SHORT';
  intendedStopLoss: number;
  confirmedStopLoss: number | null;
  intendedContracts: number;
  confirmedContracts: number | null;
  status: ExchangeStopSyncStatus;
  orderId: string | number | null;
  clientOrderId: string | null;
  attempts: number;
  lastError: string | null;
  oldStopPreserved: boolean;
  lastAttemptAt: number;
  lastSyncedAt: number | null;
}

export interface ExchangeStopSyncRequest {
  apiKey: string;
  apiSecret: string;
  environment: 'PROD' | 'TESTNET';
  symbol: string;
  productId: number;
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  remainingContracts: number;
  intendedStopLoss: number;
  tickSize: number;
  initialRiskPerUnit?: number;
  requireBeyondEntry?: boolean;
  existingStopOrderId?: string | number | null;
  stageNumForLog?: 0 | 1 | 2 | 3 | 4;
}

export interface ExchangeStopSyncResult {
  ok: boolean;
  status: ExchangeStopSyncStatus;
  intendedStopLoss: number;
  confirmedStopLoss: number | null;
  confirmedContracts: number | null;
  orderId: string | number | null;
  clientOrderId: string | null;
  attempts: number;
  reconciledAfterTimeout: boolean;
  oldStopPreserved: boolean;
  coalesced?: boolean;
  error?: string | null;
  action?: 'ALREADY_SYNCED' | 'EDITED_IN_PLACE' | 'REPLACED_PLACE_BEFORE_CANCEL' | 'RECONCILED_SYNCED' | 'FAILED';
}

export interface ExchangeStopSynchronizerAdapter {
  fetchSignedGet: (
    apiKey: string,
    apiSecret: string,
    requestPath: string,
    ttlMsOrOptions?: number | { ttlMs?: number; forceRefresh?: boolean; timeoutMs?: number }
  ) => Promise<{ ok: boolean; status: number; json: any; isTimeout?: boolean }>;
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
    timeoutMs?: number;
  }) => Promise<{
    ok: boolean;
    httpStatus?: number;
    orderId?: number | string | null;
    upstreamJson?: any;
    errorMessage?: string;
    isTimeout?: boolean;
  }>;
  dispatchOrder: (params: {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    orderPayload: Record<string, any>;
    timeoutMs?: number;
  }) => Promise<{
    ok: boolean;
    httpStatus?: number;
    orderId?: string | number | null;
    orderResult?: any;
    state?: string;
    errorCode?: string;
    errorMessage?: string;
    isTimeout?: boolean;
  }>;
  cancelOrder: (params: {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    orderId: number | string;
    productId: number;
    timeoutMs?: number;
  }) => Promise<{ ok: boolean; status: number; message?: string; isTimeout?: boolean }>;
  stopLossStore?: StopLossWatchdogStore;
  onStateChange?: (state: ExchangeStopSyncState) => void;
  onVerificationFailed?: (state: ExchangeStopSyncState, req: ExchangeStopSyncRequest) => void;
}

export interface ExchangeStopSynchronizerOptions {
  requestTimeoutMs?: number; // Default 5000ms (5 seconds)
  maxRetries?: number; // Default 3
  baseBackoffMs?: number; // Default 300ms
  maxBackoffMs?: number; // Default 2400ms
}

class SyncTimeoutError extends Error {
  readonly isTimeout = true;
  constructor(message: string) {
    super(message);
    this.name = 'TimeoutError';
  }
}

function isTimeoutLikeError(err: any): boolean {
  if (!err) return false;
  if (err.isTimeout === true) return true;
  const name = String(err.name || '').toLowerCase();
  const msg = String(err.message || err.errorMessage || err.errorCode || '').toLowerCase();
  return (
    name.includes('timeout') ||
    name === 'aborterror' ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('aborted')
  );
}

function isNonRetryableExchangeRejection(httpStatus?: number, message?: string): boolean {
  const status = Number(httpStatus || 0);
  const msg = String(message || '').toLowerCase();
  if (msg.includes('open_order_not_found')) return false; // Handled via fallback to standalone stop
  if (status === 401 || status === 403) return true;
  if (
    status === 400 &&
    (msg.includes('unauthorized') ||
      msg.includes('invalid_api_key') ||
      msg.includes('immediate_execution') ||
      msg.includes('invalid_stop_price'))
  ) {
    return true;
  }
  return false;
}

function roundStopPriceToTick(price: number, tickSize: number): { value: number; formatted: string } {
  const tick = Number.isFinite(tickSize) && tickSize > 0 ? tickSize : 0.5;
  const snapped = Math.round(price / tick) * tick;
  const decimals = tick >= 1 ? 0 : tick >= 0.1 ? 1 : tick >= 0.01 ? 2 : tick >= 0.001 ? 3 : 4;
  const value = Number(snapped.toFixed(decimals));
  return { value, formatted: value.toFixed(decimals) };
}

function doesPriceSatisfyTarget(params: {
  side: 'LONG' | 'SHORT';
  exchangeStop: number;
  targetStop: number;
  entryPrice: number;
  tickSize: number;
  requireBeyondEntry?: boolean;
}): boolean {
  const { side, exchangeStop, targetStop, entryPrice, tickSize, requireBeyondEntry = false } = params;
  if (!Number.isFinite(exchangeStop) || exchangeStop <= 0) return false;
  if (!Number.isFinite(targetStop) || targetStop <= 0) return false;
  const tol = Math.max(tickSize * 0.55, targetStop * 0.00015);
  if (side === 'LONG') {
    if (requireBeyondEntry && exchangeStop < entryPrice) return false;
    return exchangeStop >= targetStop - tol;
  }
  if (requireBeyondEntry && exchangeStop > entryPrice) return false;
  return exchangeStop <= targetStop + tol;
}

function isTighterOrDifferentRequest(
  incoming: ExchangeStopSyncRequest,
  current: ExchangeStopSyncRequest
): boolean {
  if (Math.floor(incoming.remainingContracts) !== Math.floor(current.remainingContracts)) {
    return true;
  }
  const tol = Math.max(incoming.tickSize * 0.25, 1e-6);
  if (incoming.side === 'LONG') {
    return incoming.intendedStopLoss > current.intendedStopLoss + tol;
  }
  return incoming.intendedStopLoss < current.intendedStopLoss - tol;
}

/**
 * Authoritative single-flight Exchange Stop-Loss Synchronizer for Delta Exchange India v2.
 *
 * Guarantees:
 * - Single-flight lock per symbol/product (prevents simultaneous stop updates; coalesces newer tighter updates).
 * - 5-second per-request timeout (`requestTimeoutMs = 5000`).
 * - Bounded exponential backoff retries (`maxRetries = 3`).
 * - Idempotent `client_order_id` on `POST /v2/orders`.
 * - Post-timeout reconciliation against live `GET /v2/orders?state=open` — NEVER assumes timed-out writes succeeded.
 * - Strict Place-Before-Cancel — NEVER cancels the old protective stop before replacement is confirmed.
 * - Separate tracking of `intendedStopLoss` vs `confirmedStopLoss` and statuses (`SYNCED | SYNCING | RETRYING | FAILED | RECONCILING`).
 */
export class ExchangeStopLossSynchronizer {
  private readonly adapter: ExchangeStopSynchronizerAdapter;
  private readonly requestTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;

  private readonly states = new Map<string, ExchangeStopSyncState>();
  private readonly inFlight = new Map<
    string,
    {
      request: ExchangeStopSyncRequest;
      promise: Promise<ExchangeStopSyncResult>;
      pendingNext?: {
        request: ExchangeStopSyncRequest;
        waiters: Array<(res: ExchangeStopSyncResult) => void>;
      };
    }
  >();

  constructor(adapter: ExchangeStopSynchronizerAdapter, options: ExchangeStopSynchronizerOptions = {}) {
    this.adapter = adapter;
    this.requestTimeoutMs = Math.max(50, Number(options.requestTimeoutMs ?? 5000));
    this.maxRetries = Math.max(1, Math.floor(Number(options.maxRetries ?? 3)));
    this.baseBackoffMs = Math.max(1, Number(options.baseBackoffMs ?? 300));
    this.maxBackoffMs = Math.max(this.baseBackoffMs, Number(options.maxBackoffMs ?? 2400));
  }

  private getKey(productId: number, symbol: string): string {
    return `${normalizePerpSymbolKey(symbol)}:${Math.floor(productId || 0)}`;
  }

  getState(productId: number, symbol: string): ExchangeStopSyncState | undefined {
    return this.states.get(this.getKey(productId, symbol));
  }

  getStateBySymbol(symbol: string): ExchangeStopSyncState | undefined {
    const norm = normalizePerpSymbolKey(symbol);
    for (const st of this.states.values()) {
      if (normalizePerpSymbolKey(st.symbol) === norm) return st;
    }
    return undefined;
  }

  clearSymbol(symbol: string): void {
    const norm = normalizePerpSymbolKey(symbol);
    for (const [k, st] of Array.from(this.states.entries())) {
      if (normalizePerpSymbolKey(st.symbol) === norm) {
        this.states.delete(k);
      }
    }
  }

  private updateState(
    key: string,
    patch: Partial<ExchangeStopSyncState> & Pick<ExchangeStopSyncState, 'symbol' | 'productId' | 'side'>
  ): ExchangeStopSyncState {
    const prev = this.states.get(key);
    const next: ExchangeStopSyncState = {
      key,
      symbol: normalizePerpSymbolKey(patch.symbol),
      productId: patch.productId,
      side: patch.side,
      intendedStopLoss: patch.intendedStopLoss ?? prev?.intendedStopLoss ?? 0,
      confirmedStopLoss: patch.confirmedStopLoss !== undefined ? patch.confirmedStopLoss : (prev?.confirmedStopLoss ?? null),
      intendedContracts: patch.intendedContracts ?? prev?.intendedContracts ?? 0,
      confirmedContracts:
        patch.confirmedContracts !== undefined ? patch.confirmedContracts : (prev?.confirmedContracts ?? null),
      status: patch.status ?? prev?.status ?? 'SYNCING',
      orderId: patch.orderId !== undefined ? patch.orderId : (prev?.orderId ?? null),
      clientOrderId: patch.clientOrderId !== undefined ? patch.clientOrderId : (prev?.clientOrderId ?? null),
      attempts: patch.attempts ?? prev?.attempts ?? 0,
      lastError: patch.lastError !== undefined ? patch.lastError : (prev?.lastError ?? null),
      oldStopPreserved: patch.oldStopPreserved ?? prev?.oldStopPreserved ?? false,
      lastAttemptAt: patch.lastAttemptAt ?? Date.now(),
      lastSyncedAt: patch.lastSyncedAt !== undefined ? patch.lastSyncedAt : (prev?.lastSyncedAt ?? null),
    };
    this.states.set(key, next);
    try {
      this.adapter.onStateChange?.(next);
    } catch {
      // Non-fatal UI/state callback error
    }
    return next;
  }

  private withTimeout<T>(op: () => Promise<T>, label: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new SyncTimeoutError(`${label} timed out after ${this.requestTimeoutMs}ms`));
        }
      }, this.requestTimeoutMs);

      Promise.resolve()
        .then(op)
        .then(
          (val) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(val);
            }
          },
          (err) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(err);
            }
          }
        );
    });
  }

  private async sleep(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Single-flight entry point. Prevents simultaneous exchange writes for the same position.
   * Identical/looser duplicate calls await the active sync; newer tighter or resized calls
   * coalesce into ONE follow-up execution immediately after the in-flight call completes.
   */
  async syncStopLoss(request: ExchangeStopSyncRequest): Promise<ExchangeStopSyncResult> {
    const key = this.getKey(request.productId, request.symbol);
    const { value: roundedStop } = roundStopPriceToTick(request.intendedStopLoss, request.tickSize);
    const safeContracts = Math.max(1, Math.floor(Number(request.remainingContracts || 0)));
    const normalizedReq: ExchangeStopSyncRequest = {
      ...request,
      intendedStopLoss: roundedStop,
      remainingContracts: safeContracts,
    };

    const active = this.inFlight.get(key);
    if (active) {
      const compareAgainst = active.pendingNext?.request ?? active.request;
      if (!isTighterOrDifferentRequest(normalizedReq, compareAgainst)) {
        // Duplicate or looser simultaneous request — coalesce onto existing in-flight or queued sync
        const res = await active.promise;
        return { ...res, coalesced: true };
      }

      // Newer tighter stop or updated quantity arrived while in-flight -> coalesce into single pendingNext
      this.updateState(key, {
        symbol: normalizedReq.symbol,
        productId: normalizedReq.productId,
        side: normalizedReq.side,
        intendedStopLoss: normalizedReq.intendedStopLoss,
        intendedContracts: normalizedReq.remainingContracts,
      });

      return new Promise<ExchangeStopSyncResult>((resolve) => {
        if (active.pendingNext) {
          active.pendingNext.request = normalizedReq;
          active.pendingNext.waiters.push(resolve);
        } else {
          active.pendingNext = {
            request: normalizedReq,
            waiters: [resolve],
          };
        }
      });
    }

    const runnerPromise = this.executeSingleFlight(key, normalizedReq);
    this.inFlight.set(key, {
      request: normalizedReq,
      promise: runnerPromise,
    });

    try {
      const primaryResult = await runnerPromise;
      return primaryResult;
    } finally {
      const slot = this.inFlight.get(key);
      const queued = slot?.pendingNext;
      this.inFlight.delete(key);
      if (queued) {
        // Drain the single coalesced newer request without blocking caller's return
        void this.syncStopLoss(queued.request).then((queuedRes) => {
          for (const resolveWaiter of queued.waiters) {
            resolveWaiter(queuedRes);
          }
        });
      }
    }
  }

  private async fetchOpenStopOrders(req: ExchangeStopSyncRequest): Promise<{
    ok: boolean;
    orders: any[];
    isTimeout: boolean;
    error?: string;
  }> {
    try {
      const res = await this.withTimeout(
        () =>
          this.adapter.fetchSignedGet(req.apiKey, req.apiSecret, '/v2/orders?state=open', {
            forceRefresh: true,
            timeoutMs: this.requestTimeoutMs,
          }),
        'GET /v2/orders?state=open'
      );
      if (res?.isTimeout) {
        return { ok: false, orders: [], isTimeout: true, error: 'Open orders query timed out' };
      }
      if (!res?.ok) {
        return {
          ok: false,
          orders: [],
          isTimeout: false,
          error: `GET /v2/orders failed with status ${res?.status ?? 'unknown'}`,
        };
      }
      const list = Array.isArray(res.json?.result) ? res.json.result : [];
      const matching = extractMatchingStopLossOrders({
        openOrders: list,
        productId: req.productId,
        symbol: req.symbol,
        positionSide: req.side,
      });
      return { ok: true, orders: matching, isTimeout: false };
    } catch (err: any) {
      return {
        ok: false,
        orders: [],
        isTimeout: isTimeoutLikeError(err),
        error: err?.message || 'Failed to query open orders',
      };
    }
  }

  private findVerifiedMatchingOrder(params: {
    orders: any[];
    req: ExchangeStopSyncRequest;
    targetStop: number;
    clientOrderId: string;
  }): any | null {
    const { orders, req, targetStop, clientOrderId } = params;
    // Prefer exact client_order_id match first if it also satisfies price + remainingContracts
    for (const ord of orders) {
      const px = extractStopOrderPrice(ord);
      const sz = extractStopOrderSize(ord);
      const cidMatch = String(ord?.client_order_id || '') === clientOrderId;
      if (
        cidMatch &&
        sz === req.remainingContracts &&
        doesPriceSatisfyTarget({
          side: req.side,
          exchangeStop: px,
          targetStop,
          entryPrice: req.entryPrice,
          tickSize: req.tickSize,
          requireBeyondEntry: req.requireBeyondEntry,
        })
      ) {
        return ord;
      }
    }
    // Otherwise any protective stop order matching exact remainingContracts and satisfying targetStop
    for (const ord of orders) {
      const px = extractStopOrderPrice(ord);
      const sz = extractStopOrderSize(ord);
      if (
        sz === req.remainingContracts &&
        doesPriceSatisfyTarget({
          side: req.side,
          exchangeStop: px,
          targetStop,
          entryPrice: req.entryPrice,
          tickSize: req.tickSize,
          requireBeyondEntry: req.requireBeyondEntry,
        })
      ) {
        return ord;
      }
    }
    return null;
  }

  private async cancelSupersededOrders(params: {
    orders: any[];
    keepOrderId: string | number | null;
    req: ExchangeStopSyncRequest;
  }): Promise<number> {
    let cancelled = 0;
    for (const ord of params.orders) {
      const ordId = ord?.id ?? ord?.order_id;
      if (!ordId) continue;
      if (params.keepOrderId != null && String(ordId) === String(params.keepOrderId)) continue;
      if (ord?.is_bracket_order || ord?.bracket_order) continue;
      const ordPid = Number(ord?.product_id || params.req.productId || 0);
      if (ordPid <= 0) continue;
      try {
        const res = await this.withTimeout(
          () =>
            this.adapter.cancelOrder({
              apiKey: params.req.apiKey,
              apiSecret: params.req.apiSecret,
              environment: params.req.environment,
              orderId: ordId,
              productId: ordPid,
              timeoutMs: this.requestTimeoutMs,
            }),
          `DELETE /v2/orders (${ordId})`
        );
        if (res?.ok) cancelled += 1;
      } catch {
        // Non-fatal cleanup error; primary protective stop is already confirmed active
      }
    }
    return cancelled;
  }

  private persistWatchdogStop(params: {
    req: ExchangeStopSyncRequest;
    stopPrice: number;
    orderId: string | number | null;
  }): void {
    if (!this.adapter.stopLossStore) return;
    const normSym = normalizePerpSymbolKey(params.req.symbol);
    const existing = this.adapter.stopLossStore.getStop(normSym);
    this.adapter.stopLossStore.upsertStop({
      symbol: normSym,
      canonicalSymbol: normSym.endsWith('USD') ? `${normSym}T` : normSym,
      productId: params.req.productId,
      side: params.req.side,
      contracts: params.req.remainingContracts,
      entryPrice: params.req.entryPrice,
      stopLossPrice: params.stopPrice,
      initialRiskPerUnit:
        params.req.initialRiskPerUnit && params.req.initialRiskPerUnit > 0
          ? params.req.initialRiskPerUnit
          : existing?.initialRiskPerUnit && existing.initialRiskPerUnit > 0
          ? existing.initialRiskPerUnit
          : Math.max(Math.abs(params.req.entryPrice - params.stopPrice), params.req.entryPrice * 0.004),
      slOrderId: params.orderId,
      updatedAt: Date.now(),
      mode: 'LIVE',
    });
  }

  private async executeSingleFlight(
    key: string,
    req: ExchangeStopSyncRequest
  ): Promise<ExchangeStopSyncResult> {
    const { value: targetStop, formatted: stopPriceStr } = roundStopPriceToTick(
      req.intendedStopLoss,
      req.tickSize
    );
    const clientOrderId = buildProtectiveStopClientOrderId({
      productId: req.productId,
      symbol: req.symbol,
      side: req.side,
      stopPriceStr,
      remainingContracts: req.remainingContracts,
    });

    const prevState = this.states.get(key);
    let lastConfirmedStop: number | null = prevState?.confirmedStopLoss ?? null;
    let lastConfirmedContracts: number | null = prevState?.confirmedContracts ?? null;
    let lastOrderId: string | number | null = prevState?.orderId ?? req.existingStopOrderId ?? null;
    let oldStopPreserved = Boolean(lastOrderId);
    let lastError: string | null = null;
    let reconciledAfterTimeout = false;
    let attempts = 0;

    this.updateState(key, {
      symbol: req.symbol,
      productId: req.productId,
      side: req.side,
      intendedStopLoss: targetStop,
      intendedContracts: req.remainingContracts,
      clientOrderId,
      status: 'SYNCING',
      lastError: null,
      lastAttemptAt: Date.now(),
    });

    for (let attempt = 1; attempt <= this.maxRetries; attempt += 1) {
      attempts = attempt;
      if (attempt > 1) {
        // Catch-up preemption: if a newer tighter milestone arrived while retrying an obsolete step,
        // stop retrying the obsolete step immediately and hand off to the queued higher milestone.
        const activeSlot = this.inFlight.get(key);
        if (activeSlot?.pendingNext) {
          const nextReq = activeSlot.pendingNext.request;
          return {
            ok: false,
            status: 'RETRYING',
            intendedStopLoss: nextReq.intendedStopLoss,
            confirmedStopLoss: lastConfirmedStop,
            confirmedContracts: lastConfirmedContracts,
            orderId: lastOrderId,
            clientOrderId,
            attempts: attempt - 1,
            reconciledAfterTimeout,
            oldStopPreserved,
            coalesced: true,
            error: `Superseded by tighter catch-up stop $${nextReq.intendedStopLoss}`,
            action: 'FAILED',
          };
        }
        const backoff = Math.min(this.maxBackoffMs, this.baseBackoffMs * Math.pow(2, attempt - 2));
        this.updateState(key, {
          symbol: req.symbol,
          productId: req.productId,
          side: req.side,
          status: 'RETRYING',
          attempts: attempt,
          lastError,
          lastAttemptAt: Date.now(),
        });
        await this.sleep(backoff);
      }

      // STEP 1: Inspect live open stop orders on Delta Exchange India
      const openCheck = await this.fetchOpenStopOrders(req);
      const existingOrders = openCheck.ok ? openCheck.orders : [];
      if (existingOrders.length > 0) {
        oldStopPreserved = true;
        const firstExisting = existingOrders[0];
        const firstPx = extractStopOrderPrice(firstExisting);
        const firstSz = extractStopOrderSize(firstExisting);
        if (firstPx > 0) {
          lastConfirmedStop = roundStopPriceToTick(firstPx, req.tickSize).value;
          lastConfirmedContracts = firstSz || lastConfirmedContracts;
          lastOrderId = firstExisting.id ?? firstExisting.order_id ?? lastOrderId;
        }
      }

      if (!openCheck.ok) {
        lastError = openCheck.error || 'Failed to inspect open stop orders';
        // Cannot verify open orders; if disconnected/timeout, continue bounded retry unless exhausted
        continue;
      }

      // Check if exchange ALREADY has a protective stop matching targetStop AND exact remainingContracts
      const alreadySynced = this.findVerifiedMatchingOrder({
        orders: existingOrders,
        req,
        targetStop,
        clientOrderId,
      });
      if (alreadySynced) {
        const confirmedPx = roundStopPriceToTick(extractStopOrderPrice(alreadySynced), req.tickSize).value;
        const confirmedId = alreadySynced.id ?? alreadySynced.order_id ?? null;
        await this.cancelSupersededOrders({ orders: existingOrders, keepOrderId: confirmedId, req });
        this.persistWatchdogStop({ req, stopPrice: confirmedPx, orderId: confirmedId });
        this.updateState(key, {
          symbol: req.symbol,
          productId: req.productId,
          side: req.side,
          intendedStopLoss: targetStop,
          confirmedStopLoss: confirmedPx,
          intendedContracts: req.remainingContracts,
          confirmedContracts: req.remainingContracts,
          status: 'SYNCED',
          orderId: confirmedId,
          clientOrderId,
          attempts,
          lastError: null,
          oldStopPreserved: true,
          lastSyncedAt: Date.now(),
        });
        return {
          ok: true,
          status: 'SYNCED',
          intendedStopLoss: targetStop,
          confirmedStopLoss: confirmedPx,
          confirmedContracts: req.remainingContracts,
          orderId: confirmedId,
          clientOrderId,
          attempts,
          reconciledAfterTimeout,
          oldStopPreserved: true,
          action: reconciledAfterTimeout ? 'RECONCILED_SYNCED' : 'ALREADY_SYNCED',
        };
      }

      // STEP 2: Attempt IN-PLACE EDIT via PUT /v2/orders (or PUT /v2/orders/bracket) if an existing stop exists
      const primaryOrder = existingOrders[0] || null;
      let timedOutDuringWrite = false;
      let nonRetryableFailure = false;

      if (primaryOrder && (primaryOrder.id || primaryOrder.order_id) && this.adapter.editOrder) {
        const primaryId = primaryOrder.id ?? primaryOrder.order_id;
        const isBracket = Boolean(
          primaryOrder.is_bracket_order ||
            primaryOrder.bracket_order ||
            Number(primaryOrder.bracket_stop_loss_price || 0) > 0
        );
        const primaryOrderType = String(primaryOrder.order_type || primaryOrder.orderType || '').toLowerCase();
        const needsLimit =
          primaryOrderType === 'stop_limit_order' ||
          primaryOrderType === 'limit_order' ||
          Number(primaryOrder.bracket_stop_loss_limit_price || 0) > 0;

        try {
          const editRes = await this.withTimeout(
            () =>
              this.adapter.editOrder!({
                apiKey: req.apiKey,
                apiSecret: req.apiSecret,
                environment: req.environment,
                orderId: primaryId,
                productId: req.productId,
                stopPrice: stopPriceStr,
                limitPrice: needsLimit ? stopPriceStr : undefined,
                size: req.remainingContracts,
                isBracketOrder: isBracket,
                bracketStopLossTriggerMethod: primaryOrder.stop_trigger_method || 'mark_price',
                timeoutMs: this.requestTimeoutMs,
              }),
            isBracket ? 'PUT /v2/orders/bracket' : 'PUT /v2/orders'
          );

          if (editRes?.isTimeout) {
            timedOutDuringWrite = true;
            lastError = editRes.errorMessage || 'PUT stop-loss update timed out';
          } else if (editRes?.ok) {
            // Read back open orders to verify actual exchange stop & size confirmation
            const verifyCheck = await this.fetchOpenStopOrders(req);
            const verifiedOrd = verifyCheck.ok
              ? this.findVerifiedMatchingOrder({
                  orders: verifyCheck.orders,
                  req,
                  targetStop,
                  clientOrderId,
                })
              : null;
            const respStopPx = Number(
              editRes.upstreamJson?.result?.bracket_stop_loss_price ??
                editRes.upstreamJson?.result?.stop_price ??
                0
            );
            const verifiedPx = verifiedOrd
              ? roundStopPriceToTick(extractStopOrderPrice(verifiedOrd), req.tickSize).value
              : respStopPx > 0 &&
                doesPriceSatisfyTarget({
                  side: req.side,
                  exchangeStop: respStopPx,
                  targetStop,
                  entryPrice: req.entryPrice,
                  tickSize: req.tickSize,
                  requireBeyondEntry: req.requireBeyondEntry,
                })
              ? roundStopPriceToTick(respStopPx, req.tickSize).value
              : null;

            if (verifiedPx !== null) {
              const confirmedId = verifiedOrd?.id ?? editRes.orderId ?? primaryId;
              await this.cancelSupersededOrders({
                orders: verifyCheck.ok ? verifyCheck.orders : existingOrders,
                keepOrderId: confirmedId,
                req,
              });
              this.persistWatchdogStop({ req, stopPrice: verifiedPx, orderId: confirmedId });
              this.updateState(key, {
                symbol: req.symbol,
                productId: req.productId,
                side: req.side,
                intendedStopLoss: targetStop,
                confirmedStopLoss: verifiedPx,
                intendedContracts: req.remainingContracts,
                confirmedContracts: req.remainingContracts,
                status: 'SYNCED',
                orderId: confirmedId,
                clientOrderId,
                attempts,
                lastError: null,
                oldStopPreserved: true,
                lastSyncedAt: Date.now(),
              });
              return {
                ok: true,
                status: 'SYNCED',
                intendedStopLoss: targetStop,
                confirmedStopLoss: verifiedPx,
                confirmedContracts: req.remainingContracts,
                orderId: confirmedId,
                clientOrderId,
                attempts,
                reconciledAfterTimeout,
                oldStopPreserved: true,
                action: 'EDITED_IN_PLACE',
              };
            }
            lastError = 'Exchange edit response did not confirm target protective stop';
          } else {
            lastError = editRes?.errorMessage || `PUT order rejected (HTTP ${editRes?.httpStatus ?? 'unknown'})`;
            if (isNonRetryableExchangeRejection(editRes?.httpStatus, lastError)) {
              nonRetryableFailure = true;
            }
          }
        } catch (err: any) {
          if (isTimeoutLikeError(err)) {
            timedOutDuringWrite = true;
          }
          lastError = err?.message || 'PUT stop-loss request error';
        }
      }

      // If PUT timed out, RECONCILE immediately before deciding whether to place a replacement!
      if (timedOutDuringWrite) {
        const reconciled = await this.reconcileAfterTimeout({
          key,
          req,
          targetStop,
          clientOrderId,
          attempts,
          lastConfirmedStop,
          lastConfirmedContracts,
          lastOrderId,
          oldStopPreserved,
        });
        if (reconciled.syncedResult) {
          return reconciled.syncedResult;
        }
        reconciledAfterTimeout = true;
        if (reconciled.error) lastError = reconciled.error;
        continue; // Retry with backoff (or preempt immediately if tighter catch-up arrived)
      }

      if (nonRetryableFailure) {
        break;
      }

      // Skip POST for obsolete earlier step if a tighter catch-up milestone is already queued
      if (this.inFlight.get(key)?.pendingNext) {
        continue;
      }

      // STEP 3: PLACE-BEFORE-CANCEL via POST /v2/orders with idempotent `client_order_id`
      // NEVER cancels existing protective stops before replacement is confirmed!
      const exitSide = req.side === 'LONG' ? 'sell' : 'buy';
      const orderPayload: Record<string, any> = {
        product_id: req.productId,
        product_symbol: normalizePerpSymbolKey(req.symbol),
        size: req.remainingContracts,
        side: exitSide,
        order_type: 'market_order',
        stop_order_type: 'stop_loss_order',
        stop_price: stopPriceStr,
        stop_trigger_method: 'mark_price',
        reduce_only: true,
        client_order_id: clientOrderId,
      };

      let placeTimedOut = false;
      try {
        const placeRes = await this.withTimeout(
          () =>
            this.adapter.dispatchOrder({
              apiKey: req.apiKey,
              apiSecret: req.apiSecret,
              environment: req.environment,
              orderPayload,
              timeoutMs: this.requestTimeoutMs,
            }),
          'POST /v2/orders (protective stop)'
        );

        if (placeRes?.isTimeout) {
          placeTimedOut = true;
          lastError = placeRes.errorMessage || 'POST protective stop timed out';
        } else if (placeRes?.ok) {
          const newOrderId = placeRes.orderId ?? placeRes.orderResult?.id ?? null;
          const respStopPx = extractStopOrderPrice(placeRes.orderResult) || targetStop;
          const verifiedPx = roundStopPriceToTick(respStopPx, req.tickSize).value;

          if (
            doesPriceSatisfyTarget({
              side: req.side,
              exchangeStop: verifiedPx,
              targetStop,
              entryPrice: req.entryPrice,
              tickSize: req.tickSize,
              requireBeyondEntry: req.requireBeyondEntry,
            })
          ) {
            // ONLY NOW that replacement stop is confirmed live, cancel superseded old stops!
            await this.cancelSupersededOrders({
              orders: existingOrders,
              keepOrderId: newOrderId,
              req,
            });
            this.persistWatchdogStop({ req, stopPrice: verifiedPx, orderId: newOrderId });
            this.updateState(key, {
              symbol: req.symbol,
              productId: req.productId,
              side: req.side,
              intendedStopLoss: targetStop,
              confirmedStopLoss: verifiedPx,
              intendedContracts: req.remainingContracts,
              confirmedContracts: req.remainingContracts,
              status: 'SYNCED',
              orderId: newOrderId,
              clientOrderId,
              attempts,
              lastError: null,
              oldStopPreserved: true,
              lastSyncedAt: Date.now(),
            });
            return {
              ok: true,
              status: 'SYNCED',
              intendedStopLoss: targetStop,
              confirmedStopLoss: verifiedPx,
              confirmedContracts: req.remainingContracts,
              orderId: newOrderId,
              clientOrderId,
              attempts,
              reconciledAfterTimeout,
              oldStopPreserved: true,
              action: 'REPLACED_PLACE_BEFORE_CANCEL',
            };
          }
          lastError = 'Placed stop order did not confirm target stop price';
        } else {
          lastError = placeRes?.errorMessage || placeRes?.errorCode || 'POST stop_loss_order rejected by exchange';
          if (isNonRetryableExchangeRejection(placeRes?.httpStatus, lastError)) {
            break;
          }
        }
      } catch (err: any) {
        if (isTimeoutLikeError(err)) {
          placeTimedOut = true;
        }
        lastError = err?.message || 'POST stop-loss network error';
      }

      // If POST timed out, ALWAYS reconcile against exchange open orders (never assume success or blindly double-place!)
      if (placeTimedOut) {
        const reconciled = await this.reconcileAfterTimeout({
          key,
          req,
          targetStop,
          clientOrderId,
          attempts,
          lastConfirmedStop,
          lastConfirmedContracts,
          lastOrderId,
          oldStopPreserved,
        });
        if (reconciled.syncedResult) {
          return reconciled.syncedResult;
        }
        reconciledAfterTimeout = true;
        if (reconciled.error) lastError = reconciled.error;
      }
    }

    // All bounded retries exhausted OR non-retryable rejection:
    // NEVER cancel old protective stop! Preserve lastConfirmedStop separately from intendedStopLoss,
    // persist watchdog protection, mark FAILED, and invoke fail-safe/alert callback.
    const failedState = this.updateState(key, {
      symbol: req.symbol,
      productId: req.productId,
      side: req.side,
      intendedStopLoss: targetStop,
      confirmedStopLoss: lastConfirmedStop,
      intendedContracts: req.remainingContracts,
      confirmedContracts: lastConfirmedContracts,
      status: 'FAILED',
      orderId: lastOrderId,
      clientOrderId,
      attempts,
      lastError: lastError || 'Protective stop synchronization failed verification',
      oldStopPreserved,
      lastAttemptAt: Date.now(),
    });

    this.persistWatchdogStop({
      req,
      stopPrice: lastConfirmedStop && lastConfirmedStop > 0 ? lastConfirmedStop : targetStop,
      orderId: lastOrderId,
    });

    try {
      this.adapter.onVerificationFailed?.(failedState, req);
    } catch {
      // Non-fatal fail-safe callback error
    }

    return {
      ok: false,
      status: 'FAILED',
      intendedStopLoss: targetStop,
      confirmedStopLoss: lastConfirmedStop,
      confirmedContracts: lastConfirmedContracts,
      orderId: lastOrderId,
      clientOrderId,
      attempts,
      reconciledAfterTimeout,
      oldStopPreserved,
      error: failedState.lastError,
      action: 'FAILED',
    };
  }

  private async reconcileAfterTimeout(params: {
    key: string;
    req: ExchangeStopSyncRequest;
    targetStop: number;
    clientOrderId: string;
    attempts: number;
    lastConfirmedStop: number | null;
    lastConfirmedContracts: number | null;
    lastOrderId: string | number | null;
    oldStopPreserved: boolean;
  }): Promise<{ syncedResult?: ExchangeStopSyncResult; error?: string }> {
    const { key, req, targetStop, clientOrderId, attempts } = params;
    this.updateState(key, {
      symbol: req.symbol,
      productId: req.productId,
      side: req.side,
      intendedStopLoss: targetStop,
      intendedContracts: req.remainingContracts,
      status: 'RECONCILING',
      attempts,
      lastAttemptAt: Date.now(),
    });

    const check = await this.fetchOpenStopOrders(req);
    if (!check.ok) {
      return { error: check.error || 'Post-timeout reconciliation failed to reach exchange' };
    }

    const verifiedOrd = this.findVerifiedMatchingOrder({
      orders: check.orders,
      req,
      targetStop,
      clientOrderId,
    });
    if (!verifiedOrd) {
      return { error: 'Post-timeout reconciliation confirmed stop was NOT applied on exchange' };
    }

    const confirmedPx = roundStopPriceToTick(extractStopOrderPrice(verifiedOrd), req.tickSize).value;
    const confirmedId = verifiedOrd.id ?? verifiedOrd.order_id ?? null;
    // Safe to cancel any superseded duplicate stop orders now that target stop is confirmed live
    await this.cancelSupersededOrders({ orders: check.orders, keepOrderId: confirmedId, req });
    this.persistWatchdogStop({ req, stopPrice: confirmedPx, orderId: confirmedId });

    this.updateState(key, {
      symbol: req.symbol,
      productId: req.productId,
      side: req.side,
      intendedStopLoss: targetStop,
      confirmedStopLoss: confirmedPx,
      intendedContracts: req.remainingContracts,
      confirmedContracts: req.remainingContracts,
      status: 'SYNCED',
      orderId: confirmedId,
      clientOrderId,
      attempts,
      lastError: null,
      oldStopPreserved: true,
      lastSyncedAt: Date.now(),
    });

    return {
      syncedResult: {
        ok: true,
        status: 'SYNCED',
        intendedStopLoss: targetStop,
        confirmedStopLoss: confirmedPx,
        confirmedContracts: req.remainingContracts,
        orderId: confirmedId,
        clientOrderId,
        attempts,
        reconciledAfterTimeout: true,
        oldStopPreserved: true,
        action: 'RECONCILED_SYNCED',
      },
    };
  }
}


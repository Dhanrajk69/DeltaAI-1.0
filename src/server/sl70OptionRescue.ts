import fs from 'fs';
import path from 'path';
import { computeOptionDteDays, MIN_SAFE_OPTION_DTE_DAYS } from './multiLegOptionsExecutor';
import { roundPriceToPairTick } from '../utils/pairSpecs';
import type { PushNotificationInput } from './notificationHub';

export const SL70_TRIGGER_RATIO = 0.70;
export const SL70_MIN_ABS_DELTA = 0.40;
export const SL70_MAX_ABS_DELTA = 0.50;
export const SL70_TARGET_ABS_DELTA = 0.45;
export const SL70_MIN_DTE_DAYS = MIN_SAFE_OPTION_DTE_DAYS; // >= 2 DTE
// Delta Exchange India option taker fee (0.03% of underlying or capped at 10% of premium) + 18% GST
const OPTION_FEE_PCT_OF_PREMIUM_WITH_GST = 0.035;

export type Sl70RescuePerpSymbol = 'BTCUSD' | 'ETHUSD';
export type Sl70RescueUnderlying = 'BTC' | 'ETH';
export type Sl70RescueType = 'COVERED_CALL' | 'COVERED_PUT';

export interface Sl70OptionRescuePair {
  id: string;
  pairKey: string; // e.g. "BTCUSD_LONG"
  perpSymbol: Sl70RescuePerpSymbol;
  underlying: Sl70RescueUnderlying;
  perpSide: 'LONG' | 'SHORT';
  perpProductId: number;
  perpPositionFingerprint: string;
  perpEntryPrice: number;
  perpHardSlPrice: number;
  slDistance: number;
  triggerPrice70R: number;
  triggeredAtMarkPrice: number;
  rescueType: Sl70RescueType;
  optionSymbol: string;
  optionProductId: number;
  optionType: 'C' | 'P';
  optionStrike: number;
  optionDelta: number;
  optionDteDays: number;
  contracts: number;
  optionGrossPremium: number;
  estFeeWithGstPerCoin: number;
  netOptionPremium: number;
  adjustedBreakevenPrice: number;
  sellOrderId: string | number | null;
  status: 'ACTIVE' | 'UNWOUND' | 'UNWIND_FAILED';
  triggeredAt: number;
  unwoundAt?: number;
  unwindReason?: string;
  unwindOrderId?: string | number | null;
  unwindError?: string;
}

export interface Sl70OptionRescueStore {
  activeByPairKey: Record<string, Sl70OptionRescuePair>;
  triggeredFingerprints: string[];
  history: Sl70OptionRescuePair[];
  updatedAt: number;
}

export interface SelectedRescueOptionContract {
  productId: number;
  symbol: string;
  optionType: 'C' | 'P';
  underlying: Sl70RescueUnderlying;
  strike: number;
  absDelta: number;
  rawDelta: number;
  dteDays: number;
  bestBid: number;
  bestAsk: number;
  markPrice: number;
  spreadPct: number;
}

export interface Sl70RescueEngineDeps {
  dataDir: string;
  apiKey: string;
  apiSecret: string;
  environment: 'PROD' | 'TESTNET';
  baseUrl: string;
  deltaFetch: (url: string, init?: any) => Promise<any>;
  fetchSignedGet: (
    apiKey: string,
    apiSecret: string,
    requestPathWithQuery: string,
    ttlMsOrOptions?: number | { ttlMs?: number; forceRefresh?: boolean }
  ) => Promise<any>;
  dispatchOrder: (params: {
    apiKey: string;
    apiSecret: string;
    environment: 'PROD' | 'TESTNET';
    orderPayload: Record<string, any>;
  }) => Promise<any>;
  appendAuditLog?: (entry: Record<string, any>) => any;
  pushNotification?: (input: PushNotificationInput) => any;
}

const STORE_FILENAME = 'sl70-option-rescue.json';

function getStorePath(dataDir: string): string {
  return path.join(dataDir, STORE_FILENAME);
}

/**
 * Strictly restricts the 70% SL Option Rescue module to BTCUSD and ETHUSD perpetuals only.
 * Altcoins with thin option liquidity are always rejected (`null`).
 */
export function normalizeEligibleSl70Perp(
  rawSymbol?: string | null
): { perpSymbol: Sl70RescuePerpSymbol; underlying: Sl70RescueUnderlying } | null {
  const clean = String(rawSymbol || '').trim().toUpperCase();
  if (!clean || clean.startsWith('C-') || clean.startsWith('P-')) return null;
  if (clean === 'BTCUSD' || clean === 'BTCUSDT') {
    return { perpSymbol: 'BTCUSD', underlying: 'BTC' };
  }
  if (clean === 'ETHUSD' || clean === 'ETHUSDT') {
    return { perpSymbol: 'ETHUSD', underlying: 'ETH' };
  }
  return null;
}

export function buildPerpPositionFingerprint(
  perpSymbol: Sl70RescuePerpSymbol,
  perpSide: 'LONG' | 'SHORT',
  entryPrice: number
): string {
  // Quantize entry slightly so minor exchange rounding jitter never re-triggers on the same position
  const quantizedEntry = perpSymbol === 'BTCUSD'
    ? Math.round(entryPrice)
    : Math.round(entryPrice * 10) / 10;
  return `${perpSymbol}:${perpSide}:${quantizedEntry}`;
}

/**
 * Computes symmetric 0.70R drawdown trigger level and adjusted breakeven preview.
 * - LONG perpetual:  Trigger = Entry - 0.70 * (Entry - HardSL), Adjusted BE = Entry - NetPremium
 * - SHORT perpetual: Trigger = Entry + 0.70 * (HardSL - Entry), Adjusted BE = Entry + NetPremium
 */
export function computeSl70TriggerGeometry(params: {
  perpSymbol: Sl70RescuePerpSymbol;
  perpSide: 'LONG' | 'SHORT';
  entryPrice: number;
  hardSlPrice: number;
}): {
  valid: boolean;
  slDistance: number;
  triggerPrice70R: number;
  rescueType: Sl70RescueType;
  optionType: 'C' | 'P';
} {
  const { perpSymbol, perpSide, entryPrice, hardSlPrice } = params;
  const isLong = perpSide === 'LONG';
  const rescueType: Sl70RescueType = isLong ? 'COVERED_CALL' : 'COVERED_PUT';
  const optionType: 'C' | 'P' = isLong ? 'C' : 'P';

  if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(hardSlPrice) || hardSlPrice <= 0) {
    return { valid: false, slDistance: 0, triggerPrice70R: 0, rescueType, optionType };
  }

  const slDistance = isLong ? entryPrice - hardSlPrice : hardSlPrice - entryPrice;
  if (!Number.isFinite(slDistance) || slDistance <= 0) {
    return { valid: false, slDistance: 0, triggerPrice70R: 0, rescueType, optionType };
  }

  const rawTrigger = isLong
    ? entryPrice - SL70_TRIGGER_RATIO * slDistance
    : entryPrice + SL70_TRIGGER_RATIO * slDistance;
  const triggerPrice70R = roundPriceToPairTick(rawTrigger, perpSymbol);

  return {
    valid: true,
    slDistance: +slDistance.toFixed(4),
    triggerPrice70R,
    rescueType,
    optionType,
  };
}

export function loadSl70RescueStore(dataDir: string): Sl70OptionRescueStore {
  const filePath = getStorePath(dataDir);
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        return {
          activeByPairKey:
            parsed.activeByPairKey && typeof parsed.activeByPairKey === 'object'
              ? parsed.activeByPairKey
              : {},
          triggeredFingerprints: Array.isArray(parsed.triggeredFingerprints)
            ? parsed.triggeredFingerprints.filter((f: any) => typeof f === 'string').slice(-200)
            : [],
          history: Array.isArray(parsed.history) ? parsed.history.slice(-100) : [],
          updatedAt: Number(parsed.updatedAt || Date.now()),
        };
      }
    }
  } catch (err: any) {
    console.warn('[Sl70OptionRescue] Failed to load state store:', err?.message || err);
  }
  return {
    activeByPairKey: {},
    triggeredFingerprints: [],
    history: [],
    updatedAt: Date.now(),
  };
}

export function saveSl70RescueStoreAtomic(dataDir: string, store: Sl70OptionRescueStore): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const filePath = getStorePath(dataDir);
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    const payload: Sl70OptionRescueStore = {
      activeByPairKey: store.activeByPairKey || {},
      triggeredFingerprints: (store.triggeredFingerprints || []).slice(-200),
      history: (store.history || []).slice(-100),
      updatedAt: Date.now(),
    };
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err: any) {
    console.warn('[Sl70OptionRescue] Failed to persist state store:', err?.message || err);
  }
}

export function getSl70RescuePublicSnapshot(dataDir: string, armed: boolean): {
  armed: boolean;
  eligiblePairs: Sl70RescuePerpSymbol[];
  triggerRatio: number;
  deltaBand: [number, number];
  minDteDays: number;
  activePairs: Sl70OptionRescuePair[];
  recentHistory: Sl70OptionRescuePair[];
  updatedAt: number;
} {
  const store = loadSl70RescueStore(dataDir);
  const activePairs = Object.values(store.activeByPairKey).filter(
    (p) => p && (p.status === 'ACTIVE' || p.status === 'UNWIND_FAILED')
  );
  return {
    armed: Boolean(armed),
    eligiblePairs: ['BTCUSD', 'ETHUSD'],
    triggerRatio: SL70_TRIGGER_RATIO,
    deltaBand: [SL70_MIN_ABS_DELTA, SL70_MAX_ABS_DELTA],
    minDteDays: SL70_MIN_DTE_DAYS,
    activePairs,
    recentHistory: [...store.history].reverse().slice(0, 20),
    updatedAt: store.updatedAt,
  };
}

/**
 * Selects the optimal 0.40Δ–0.50Δ Call (for Long perp) or Put (for Short perp)
 * with strictly >= 2 DTE from Delta Exchange India's live option ticker chain.
 */
export async function selectSl70RescueOptionFromChain(params: {
  underlying: Sl70RescueUnderlying;
  optionType: 'C' | 'P';
  baseUrl: string;
  deltaFetch: (url: string, init?: any) => Promise<any>;
}): Promise<SelectedRescueOptionContract | null> {
  const { underlying, optionType, baseUrl, deltaFetch } = params;
  const contractType = optionType === 'C' ? 'call_options' : 'put_options';
  const url = `${baseUrl}/v2/tickers?contract_types=${contractType}&underlying_asset_symbols=${underlying}`;

  const res = await deltaFetch(url, { signal: AbortSignal.timeout(12_000) }).catch(() => null);
  if (!res || (!res.ok && res.status !== 200)) return null;
  const json: any = await res.json().catch(() => null);
  const tickers: any[] = Array.isArray(json?.result) ? json.result : [];
  if (tickers.length === 0) return null;

  const nowMs = Date.now();
  const candidates: SelectedRescueOptionContract[] = [];

  for (const tk of tickers) {
    const sym = String(tk?.symbol || tk?.product_symbol || '').trim().toUpperCase();
    if (!sym.startsWith(`${optionType}-${underlying}-`)) continue;

    const productId = Number(tk?.product_id || tk?.id || 0);
    if (!Number.isFinite(productId) || productId <= 0) continue;

    const dteDays = computeOptionDteDays({
      symbol: sym,
      settlementTime: tk?.settlement_time,
      nowMs,
    });
    if (dteDays === null || dteDays < SL70_MIN_DTE_DAYS) continue;

    const rawDelta = Number(tk?.greeks?.delta ?? tk?.delta ?? NaN);
    if (!Number.isFinite(rawDelta)) continue;
    const absDelta = Math.abs(rawDelta);
    if (absDelta < SL70_MIN_ABS_DELTA || absDelta > SL70_MAX_ABS_DELTA) continue;

    const q = tk?.quotes || {};
    const bestBid = Number(q?.best_bid ?? tk?.best_bid ?? 0);
    const bestAsk = Number(q?.best_ask ?? tk?.best_ask ?? 0);
    const markPrice = Number(tk?.mark_price ?? tk?.close ?? 0);
    const effectivePremium = bestBid > 0 ? bestBid : markPrice;
    if (!Number.isFinite(effectivePremium) || effectivePremium <= 0) continue;

    const strike = Number(tk?.strike_price ?? sym.split('-')[2] ?? 0);
    const mid = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : effectivePremium;
    const spreadPct =
      bestBid > 0 && bestAsk > 0 && mid > 0 ? ((bestAsk - bestBid) / mid) * 100 : 12;

    candidates.push({
      productId,
      symbol: sym,
      optionType,
      underlying,
      strike: Number.isFinite(strike) ? strike : 0,
      absDelta: +absDelta.toFixed(4),
      rawDelta: +rawDelta.toFixed(4),
      dteDays: +dteDays.toFixed(2),
      bestBid: Number.isFinite(bestBid) ? bestBid : 0,
      bestAsk: Number.isFinite(bestAsk) ? bestAsk : 0,
      markPrice: Number.isFinite(markPrice) && markPrice > 0 ? markPrice : effectivePremium,
      spreadPct: +spreadPct.toFixed(2),
    });
  }

  if (candidates.length === 0) return null;

  // Prefer nearest valid expiry >= 2 DTE (within 14 DTE), closest delta to 0.45Δ, and tightest spread
  candidates.sort((a, b) => {
    const aNearBucket = Math.floor(a.dteDays);
    const bNearBucket = Math.floor(b.dteDays);
    if (aNearBucket !== bNearBucket) {
      return aNearBucket - bNearBucket;
    }
    const deltaDistA = Math.abs(a.absDelta - SL70_TARGET_ABS_DELTA);
    const deltaDistB = Math.abs(b.absDelta - SL70_TARGET_ABS_DELTA);
    if (Math.abs(deltaDistA - deltaDistB) > 0.015) {
      return deltaDistA - deltaDistB;
    }
    return a.spreadPct - b.spreadPct;
  });

  return candidates[0];
}

/**
 * Resolves the live exchange Hard 1.0R Stop Loss price for an open perpetual position
 * without ever modifying or widening it.
 */
async function resolveLivePerpHardStopLoss(params: {
  pos: any;
  perpSymbol: Sl70RescuePerpSymbol;
  perpSide: 'LONG' | 'SHORT';
  entryPrice: number;
  runnerInitialSl?: number;
  deps: Sl70RescueEngineDeps;
}): Promise<number> {
  const { pos, perpSide, entryPrice, runnerInitialSl, deps } = params;
  const isLong = perpSide === 'LONG';
  const isValidSl = (px: number) =>
    Number.isFinite(px) && px > 0 && (isLong ? px < entryPrice : px > entryPrice);

  // 1. Live exchange open stop / bracket order on Delta Exchange India
  const productId = Number(pos?.product_id || 0);
  if (productId > 0) {
    try {
      const ordRes = await deps.fetchSignedGet(
        deps.apiKey,
        deps.apiSecret,
        `/v2/orders?state=open&product_id=${encodeURIComponent(String(productId))}`,
        5000
      );
      const orders = Array.isArray(ordRes?.json?.result) ? ordRes.json.result : [];
      const closeSide = isLong ? 'sell' : 'buy';
      for (const ord of orders) {
        const ordSide = String(ord?.side || '').toLowerCase();
        const isStopOrder =
          String(ord?.stop_order_type || '').toLowerCase().includes('stop_loss') ||
          Boolean(ord?.stop_price) ||
          Boolean(ord?.bracket_stop_loss_price);
        if (!isStopOrder) continue;
        if (ordSide && ordSide !== closeSide && !ord?.bracket_stop_loss_price) continue;
        const candidateSl = Number(
          ord?.bracket_stop_loss_price ?? ord?.stop_price ?? ord?.stop_loss_price ?? 0
        );
        if (isValidSl(candidateSl)) return candidateSl;
      }
    } catch {
      // Fallback to runner/position metadata below
    }
  }

  // 2. Position inline stop-loss metadata or Profit Ladder runner initial SL
  const inlineCandidates = [
    Number(pos?.stop_loss_price ?? pos?.stopLoss ?? pos?.bracket_stop_loss_price ?? 0),
    Number(runnerInitialSl || 0),
  ];
  for (const c of inlineCandidates) {
    if (isValidSl(c)) return c;
  }

  return 0;
}

/**
 * Submits an immediate `reduce_only: true` market close (`side: 'buy'`) for a paired
 * short Call or short Put option leg so zero naked short option exposure ever remains.
 */
async function executeLinkedShortOptionUnwind(params: {
  pair: Sl70OptionRescuePair;
  liveOptionPos: any | null;
  reason: string;
  deps: Sl70RescueEngineDeps;
  store: Sl70OptionRescueStore;
}): Promise<{ ok: boolean; unwound: boolean; orderId?: string | number | null; error?: string }> {
  const { pair, liveOptionPos, reason, deps, store } = params;
  const nowMs = Date.now();
  const rescueLabel = pair.rescueType === 'COVERED_CALL' ? 'Covered Call' : 'Covered Put';

  const liveSignedSize = liveOptionPos ? Number(liveOptionPos?.size ?? liveOptionPos?.contracts ?? 0) : 0;
  // Short option positions have negative size on Delta Exchange India
  const liveShortQty = liveSignedSize < 0 ? Math.max(1, Math.round(Math.abs(liveSignedSize))) : 0;

  if (!liveOptionPos || liveShortQty <= 0) {
    const finalized: Sl70OptionRescuePair = {
      ...pair,
      status: 'UNWOUND',
      unwoundAt: nowMs,
      unwindReason: `${reason} (Option leg already closed on exchange)`,
    };
    delete store.activeByPairKey[pair.pairKey];
    store.history.push(finalized);
    saveSl70RescueStoreAtomic(deps.dataDir, store);
    return { ok: true, unwound: false };
  }

  const optProductId = Number(liveOptionPos?.product_id || pair.optionProductId);
  const optSymbol = String(liveOptionPos?.product_symbol || liveOptionPos?.symbol || pair.optionSymbol).toUpperCase();

  const unwindRes = await deps.dispatchOrder({
    apiKey: deps.apiKey,
    apiSecret: deps.apiSecret,
    environment: deps.environment,
    orderPayload: {
      product_id: optProductId,
      product_symbol: optSymbol,
      size: liveShortQty,
      side: 'buy',
      order_type: 'market_order',
      reduce_only: true,
      client_order_id: `sl70-unwind-${pair.underlying.toLowerCase()}-${nowMs}`.slice(0, 32),
    },
  });

  if (unwindRes?.ok) {
    const unwindOrderId = unwindRes?.orderId ?? unwindRes?.orderResult?.id ?? null;
    const finalized: Sl70OptionRescuePair = {
      ...pair,
      status: 'UNWOUND',
      unwoundAt: nowMs,
      unwindReason: reason,
      unwindOrderId,
      unwindError: undefined,
    };
    delete store.activeByPairKey[pair.pairKey];
    store.history.push(finalized);
    saveSl70RescueStoreAtomic(deps.dataDir, store);

    const msg = `Linked Exit Safety Guard closed ${liveShortQty} cts short ${optSymbol} (${rescueLabel}) via reduce_only market buy after ${pair.perpSymbol} ${pair.perpSide} exited (${reason}). Zero naked short option exposure remains.`;
    deps.appendAuditLog?.({
      type: 'SL70_RESCUE_LINKED_UNWIND',
      category: 'SL70_OPTION_RESCUE',
      title: `LINKED OPTION UNWOUND · ${pair.perpSymbol} ${rescueLabel}`,
      message: msg,
      symbol: pair.perpSymbol,
      optionSymbol: optSymbol,
      contracts: liveShortQty,
      reason,
      unwindOrderId,
      mode: 'LIVE',
      timestamp: nowMs,
    });
    deps.pushNotification?.({
      title: `LINKED ${rescueLabel.toUpperCase()} CLOSED · ${pair.perpSymbol} ${pair.perpSide}`,
      message: msg,
      type: 'RISK',
      category: 'EXECUTIONS',
      severity: 'CRITICAL',
      symbol: pair.perpSymbol,
      strategy: `70% SL ${rescueLabel} Rescue`,
      fingerprint: `SL70_UNWIND:${pair.id}:${unwindOrderId || nowMs}`,
      permanentDedup: true,
    });

    return { ok: true, unwound: true, orderId: unwindOrderId };
  }

  const errMsg =
    unwindRes?.errorMessage ||
    unwindRes?.error ||
    `Exchange rejected reduce_only market buy for ${optSymbol}.`;
  store.activeByPairKey[pair.pairKey] = {
    ...pair,
    status: 'UNWIND_FAILED',
    unwindReason: reason,
    unwindError: errMsg,
  };
  saveSl70RescueStoreAtomic(deps.dataDir, store);

  const failMsg = `URGENT: ${pair.perpSymbol} ${pair.perpSide} closed (${reason}), but linked reduce_only market buy for ${liveShortQty} cts short ${optSymbol} failed (${errMsg}). Engine will retry automatically—verify zero naked short option exposure.`;
  deps.appendAuditLog?.({
    type: 'SL70_RESCUE_UNWIND_FAILED',
    category: 'SL70_OPTION_RESCUE',
    title: `LINKED OPTION UNWIND RETRY REQUIRED · ${optSymbol}`,
    message: failMsg,
    symbol: pair.perpSymbol,
    optionSymbol: optSymbol,
    contracts: liveShortQty,
    error: errMsg,
    mode: 'LIVE',
    timestamp: nowMs,
  });
  deps.pushNotification?.({
    title: `ACTION REQUIRED: UNWIND SHORT ${optSymbol}`,
    message: failMsg,
    type: 'RISK',
    category: 'EXECUTIONS',
    severity: 'CRITICAL',
    symbol: pair.perpSymbol,
    strategy: `70% SL ${rescueLabel} Rescue`,
    fingerprint: `SL70_UNWIND_FAIL:${pair.id}`,
    cooldownMs: 30_000,
  });

  return { ok: false, unwound: false, error: errMsg };
}

/**
 * Called immediately from manual close endpoints (`POST /api/positions/close` and
 * `POST /api/delta/close-position`) so closing a BTCUSD or ETHUSD perpetual
 * instantly unwinds any linked short Call or short Put rescue option leg.
 */
export async function unwindLinkedSl70RescueOptionForPerp(params: {
  rawPerpSymbol: string;
  perpSide?: 'LONG' | 'SHORT';
  reason: string;
  deps: Sl70RescueEngineDeps;
}): Promise<{
  hadLinkedRescue: boolean;
  unwound: boolean;
  optionSymbol?: string;
  unwindOrderId?: string | number | null;
  error?: string;
}> {
  const eligible = normalizeEligibleSl70Perp(params.rawPerpSymbol);
  if (!eligible) {
    return { hadLinkedRescue: false, unwound: false };
  }

  const store = loadSl70RescueStore(params.deps.dataDir);
  const matchingPairs = Object.values(store.activeByPairKey).filter(
    (p) =>
      p &&
      p.perpSymbol === eligible.perpSymbol &&
      (!params.perpSide || p.perpSide === params.perpSide)
  );

  if (matchingPairs.length === 0) {
    return { hadLinkedRescue: false, unwound: false };
  }

  // Fetch fresh open option positions from Delta Exchange India
  let openOptionPositions: any[] = [];
  try {
    const posRes = await params.deps.fetchSignedGet(
      params.deps.apiKey,
      params.deps.apiSecret,
      '/v2/positions/margined',
      { forceRefresh: true }
    );
    const rows = posRes?.ok && Array.isArray(posRes.json?.result) ? posRes.json.result : [];
    openOptionPositions = rows.filter((r: any) => {
      const sym = String(r?.product_symbol || r?.symbol || '').toUpperCase();
      return Math.abs(Number(r?.size || r?.contracts || 0)) > 0 && (sym.startsWith('C-') || sym.startsWith('P-'));
    });
  } catch {
    // Proceed using persisted optionProductId if fresh fetch fails
  }

  let anyUnwound = false;
  let lastOptionSym: string | undefined;
  let lastOrderId: string | number | null | undefined;
  let lastError: string | undefined;

  for (const pair of matchingPairs) {
    const liveOpt =
      openOptionPositions.find(
        (op: any) =>
          Number(op?.product_id || 0) === pair.optionProductId ||
          String(op?.product_symbol || op?.symbol || '').toUpperCase() === pair.optionSymbol
      ) || {
        product_id: pair.optionProductId,
        product_symbol: pair.optionSymbol,
        size: -Math.abs(pair.contracts),
      };

    const res = await executeLinkedShortOptionUnwind({
      pair,
      liveOptionPos: liveOpt,
      reason: params.reason,
      deps: params.deps,
      store,
    });
    lastOptionSym = pair.optionSymbol;
    if (res.unwound) {
      anyUnwound = true;
      lastOrderId = res.orderId;
    }
    if (!res.ok && res.error) {
      lastError = res.error;
    }
  }

  return {
    hadLinkedRescue: true,
    unwound: anyUnwound,
    optionSymbol: lastOptionSym,
    unwindOrderId: lastOrderId,
    error: lastError,
  };
}

/**
 * Main headless cycle invoked by `serverAutoEngine.ts`:
 * 1. Linked Exit Safety Guard: ALWAYS checks every ACTIVE rescue pair; if its paired BTCUSD/ETHUSD
 *    perpetual is no longer open (1.0R Hard SL hit or external/manual close), immediately submits
 *    a `reduce_only: true` market close for the paired short Call/Put leg.
 * 2. Symmetric 0.70R Drawdown Trigger (only when `armed === true`): monitors open BTCUSD & ETHUSD
 *    perpetuals and sells a 1:1 equal-lot 0.40Δ–0.50Δ Call (Long) or Put (Short) with >= 2 DTE
 *    at most once per perpetual position without modifying the Hard 1.0R Stop Loss.
 */
export async function evaluateAndRunSl70OptionRescueCycle(params: {
  armed: boolean;
  openPerpPositions: any[];
  openOptionPositions: any[];
  runnerInitialSlByPosKey?: Record<string, number>;
  deps: Sl70RescueEngineDeps;
}): Promise<{
  activePairs: Sl70OptionRescuePair[];
  triggeredCount: number;
  unwoundCount: number;
}> {
  const { armed, openPerpPositions, openOptionPositions, runnerInitialSlByPosKey = {}, deps } = params;
  const store = loadSl70RescueStore(deps.dataDir);
  let triggeredCount = 0;
  let unwoundCount = 0;

  // Index currently open BTCUSD / ETHUSD perpetuals by `${perpSymbol}_${perpSide}`
  const openEligiblePerpByKey = new Map<string, any>();
  for (const pos of openPerpPositions) {
    const rawSym = String(pos?.product_symbol || pos?.symbol || '').toUpperCase();
    const eligible = normalizeEligibleSl70Perp(rawSym);
    if (!eligible) continue;
    const signedSize = Number(pos?.size ?? pos?.contracts ?? 0);
    if (!Number.isFinite(signedSize) || signedSize === 0) continue;
    const perpSide: 'LONG' | 'SHORT' = signedSize > 0 ? 'LONG' : 'SHORT';
    openEligiblePerpByKey.set(`${eligible.perpSymbol}_${perpSide}`, pos);
  }

  // 1. LINKED EXIT SAFETY GUARD (Runs unconditionally even if toggle was turned OFF after rescue fired)
  const activePairsSnapshot = Object.values(store.activeByPairKey);
  for (const pair of activePairsSnapshot) {
    if (!pair) continue;
    const stillOpenPerp = openEligiblePerpByKey.get(pair.pairKey);
    if (stillOpenPerp) {
      // Perpetual is still open; check if it's a brand-new position with different entry price
      const liveEntry = Number(stillOpenPerp?.entry_price ?? stillOpenPerp?.entryPrice ?? 0);
      const liveFp = buildPerpPositionFingerprint(pair.perpSymbol, pair.perpSide, liveEntry);
      if (liveEntry > 0 && liveFp === pair.perpPositionFingerprint) {
        continue; // Same perpetual still open — keep rescue active
      }
    }

    // Paired perpetual is closed (1.0R Hard SL hit, TP hit, or manual/external close) -> UNWIND short option immediately!
    const liveOptionPos =
      openOptionPositions.find(
        (op: any) =>
          Number(op?.product_id || 0) === pair.optionProductId ||
          String(op?.product_symbol || op?.symbol || '').toUpperCase() === pair.optionSymbol
      ) || null;

    const unwindRes = await executeLinkedShortOptionUnwind({
      pair,
      liveOptionPos,
      reason: stillOpenPerp ? 'Paired perpetual replaced / exited' : '1.0R Hard SL hit or perpetual closed',
      deps,
      store,
    });
    if (unwindRes.unwound) {
      unwoundCount += 1;
    }
  }

  // 2. SYMMETRIC 0.70R DRAWDOWN TRIGGER (Only when armed === true, BTCUSD & ETHUSD only)
  if (!armed) {
    return {
      activePairs: Object.values(store.activeByPairKey),
      triggeredCount,
      unwoundCount,
    };
  }

  for (const [pairKey, pos] of openEligiblePerpByKey.entries()) {
    // At most once per active perpetual position
    if (store.activeByPairKey[pairKey]) continue;

    const rawSym = String(pos?.product_symbol || pos?.symbol || '').toUpperCase();
    const eligible = normalizeEligibleSl70Perp(rawSym);
    if (!eligible) continue;

    const signedSize = Number(pos?.size ?? pos?.contracts ?? 0);
    const perpSide: 'LONG' | 'SHORT' = signedSize > 0 ? 'LONG' : 'SHORT';
    const perpContracts = Math.max(1, Math.round(Math.abs(signedSize)));
    const entryPrice = Number(pos?.entry_price ?? pos?.entryPrice ?? 0);
    const markPrice = Number(pos?.mark_price ?? pos?.markPrice ?? 0);
    const perpProductId = Number(pos?.product_id || 0);

    if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(markPrice) || markPrice <= 0) {
      continue;
    }

    const fingerprint = buildPerpPositionFingerprint(eligible.perpSymbol, perpSide, entryPrice);
    if (store.triggeredFingerprints.includes(fingerprint)) {
      continue; // Already rescued this exact perpetual position once
    }

    const runnerKey = `${eligible.perpSymbol}_${perpSide}`;
    const hardSlPrice = await resolveLivePerpHardStopLoss({
      pos,
      perpSymbol: eligible.perpSymbol,
      perpSide,
      entryPrice,
      runnerInitialSl: runnerInitialSlByPosKey[runnerKey],
      deps,
    });

    const geom = computeSl70TriggerGeometry({
      perpSymbol: eligible.perpSymbol,
      perpSide,
      entryPrice,
      hardSlPrice,
    });
    if (!geom.valid) continue;

    // Check symmetric 0.70R drawdown breach while keeping Hard 1.0R SL strictly untouched
    const reached70R =
      perpSide === 'LONG'
        ? markPrice <= geom.triggerPrice70R && markPrice > hardSlPrice
        : markPrice >= geom.triggerPrice70R && markPrice < hardSlPrice;

    if (!reached70R) continue;

    // Select equal-lot (1:1 contract ratio) 0.40Δ–0.50Δ Call (Long) or Put (Short) with >= 2 DTE
    const selectedOpt = await selectSl70RescueOptionFromChain({
      underlying: eligible.underlying,
      optionType: geom.optionType,
      baseUrl: deps.baseUrl,
      deltaFetch: deps.deltaFetch,
    });

    if (!selectedOpt) {
      const rescueName = geom.rescueType === 'COVERED_CALL' ? 'Covered Call' : 'Covered Put';
      deps.pushNotification?.({
        title: `70% SL ${rescueName.toUpperCase()} SKIPPED · ${eligible.perpSymbol}`,
        message: `${eligible.perpSymbol} ${perpSide} reached 0.70R trigger ($${geom.triggerPrice70R.toLocaleString()}), but no liquid 0.40–0.50Δ ${geom.optionType === 'C' ? 'Call' : 'Put'} option (>= 2 DTE) was available. Hard 1.0R SL ($${hardSlPrice.toLocaleString()}) remains active.`,
        type: 'RISK',
        category: 'EXECUTIONS',
        severity: 'WARNING',
        symbol: eligible.perpSymbol,
        strategy: `70% SL ${rescueName} Rescue`,
        fingerprint: `SL70_NO_OPT:${fingerprint}`,
        cooldownMs: 300_000,
      });
      continue;
    }

    const nowMs = Date.now();
    // Sell equal-lot (1:1) option at market for immediate protection
    const sellRes = await deps.dispatchOrder({
      apiKey: deps.apiKey,
      apiSecret: deps.apiSecret,
      environment: deps.environment,
      orderPayload: {
        product_id: selectedOpt.productId,
        product_symbol: selectedOpt.symbol,
        size: perpContracts,
        side: 'sell',
        order_type: 'market_order',
        reduce_only: false,
        client_order_id: `sl70-${eligible.underlying.toLowerCase()}${geom.optionType.toLowerCase()}-${nowMs}`.slice(0, 32),
      },
    });

    const rescueLabel = geom.rescueType === 'COVERED_CALL' ? 'Covered Call' : 'Covered Put';
    if (!sellRes?.ok) {
      const errMsg =
        sellRes?.errorMessage ||
        sellRes?.error ||
        `Exchange rejected 70% SL ${rescueLabel} sell order for ${selectedOpt.symbol}.`;
      deps.appendAuditLog?.({
        type: 'SL70_RESCUE_REJECTED',
        category: 'SL70_OPTION_RESCUE',
        title: `70% SL ${rescueLabel.toUpperCase()} REJECTED · ${eligible.perpSymbol}`,
        message: `Failed to sell ${perpContracts}x ${selectedOpt.symbol} at 0.70R drawdown ($${markPrice.toFixed(2)}): ${errMsg}. Hard 1.0R SL ($${hardSlPrice.toFixed(2)}) remains active.`,
        symbol: eligible.perpSymbol,
        optionSymbol: selectedOpt.symbol,
        error: errMsg,
        mode: 'LIVE',
        timestamp: nowMs,
      });
      deps.pushNotification?.({
        title: `70% SL ${rescueLabel.toUpperCase()} REJECTED · ${eligible.perpSymbol}`,
        message: `Could not sell ${perpContracts} cts ${selectedOpt.symbol} (${selectedOpt.absDelta.toFixed(2)}Δ, ${selectedOpt.dteDays.toFixed(1)} DTE): ${errMsg}. Hard 1.0R SL ($${hardSlPrice.toLocaleString()}) remains active.`,
        type: 'RISK',
        category: 'EXECUTIONS',
        severity: 'WARNING',
        symbol: eligible.perpSymbol,
        strategy: `70% SL ${rescueLabel} Rescue`,
        fingerprint: `SL70_REJ:${fingerprint}`,
        cooldownMs: 120_000,
      });
      continue;
    }

    const fillPremium = Number(
      sellRes?.orderResult?.average_fill_price ||
        sellRes?.orderResult?.limit_price ||
        selectedOpt.bestBid ||
        selectedOpt.markPrice ||
        0
    );
    const grossPremium = Number.isFinite(fillPremium) && fillPremium > 0 ? fillPremium : selectedOpt.markPrice;
    const estFeeWithGstPerCoin = +(grossPremium * OPTION_FEE_PCT_OF_PREMIUM_WITH_GST).toFixed(2);
    const netOptionPremium = +Math.max(0, grossPremium - estFeeWithGstPerCoin).toFixed(2);
    const adjustedBreakevenPrice = roundPriceToPairTick(
      perpSide === 'LONG' ? entryPrice - netOptionPremium : entryPrice + netOptionPremium,
      eligible.perpSymbol
    );

    const newPair: Sl70OptionRescuePair = {
      id: `sl70-${eligible.perpSymbol}-${perpSide}-${nowMs}`,
      pairKey,
      perpSymbol: eligible.perpSymbol,
      underlying: eligible.underlying,
      perpSide,
      perpProductId,
      perpPositionFingerprint: fingerprint,
      perpEntryPrice: entryPrice,
      perpHardSlPrice: hardSlPrice,
      slDistance: geom.slDistance,
      triggerPrice70R: geom.triggerPrice70R,
      triggeredAtMarkPrice: markPrice,
      rescueType: geom.rescueType,
      optionSymbol: selectedOpt.symbol,
      optionProductId: selectedOpt.productId,
      optionType: geom.optionType,
      optionStrike: selectedOpt.strike,
      optionDelta: selectedOpt.absDelta,
      optionDteDays: selectedOpt.dteDays,
      contracts: perpContracts,
      optionGrossPremium: +grossPremium.toFixed(2),
      estFeeWithGstPerCoin,
      netOptionPremium,
      adjustedBreakevenPrice,
      sellOrderId: sellRes?.orderId ?? sellRes?.orderResult?.id ?? null,
      status: 'ACTIVE',
      triggeredAt: nowMs,
    };

    store.activeByPairKey[pairKey] = newPair;
    store.triggeredFingerprints.push(fingerprint);
    saveSl70RescueStoreAtomic(deps.dataDir, store);
    triggeredCount += 1;

    const beFormula = perpSide === 'LONG' ? 'Entry - Net Premium' : 'Entry + Net Premium';
    const message = `Triggered 0.70R ${rescueLabel} Rescue on ${eligible.perpSymbol} ${perpSide} @ $${markPrice.toLocaleString()} (0.70R level $${geom.triggerPrice70R.toLocaleString()}). Sold ${perpContracts} cts (1:1) ${selectedOpt.symbol} (${selectedOpt.absDelta.toFixed(2)}Δ, ${selectedOpt.dteDays.toFixed(1)} DTE) @ $${grossPremium.toFixed(2)} (Net Premium $${netOptionPremium.toFixed(2)}). Adjusted Net Breakeven (${beFormula}): $${adjustedBreakevenPrice.toLocaleString()}. Hard 1.0R SL ($${hardSlPrice.toLocaleString()}) remains active with linked reduce_only option unwind armed.`;

    deps.appendAuditLog?.({
      type: `SL70_${geom.rescueType}_TRIGGERED`,
      category: 'SL70_OPTION_RESCUE',
      title: `70% SL ${rescueLabel.toUpperCase()} ARMED · ${eligible.perpSymbol} ${perpSide}`,
      message,
      symbol: eligible.perpSymbol,
      optionSymbol: selectedOpt.symbol,
      contracts: perpContracts,
      optionDelta: selectedOpt.absDelta,
      optionDteDays: selectedOpt.dteDays,
      netOptionPremium,
      adjustedBreakevenPrice,
      perpHardSlPrice: hardSlPrice,
      sellOrderId: newPair.sellOrderId,
      mode: 'LIVE',
      timestamp: nowMs,
    });

    deps.pushNotification?.({
      title: `70% SL ${rescueLabel.toUpperCase()} RESCUE · ${eligible.perpSymbol} ${perpSide}`,
      message,
      type: 'TRADE',
      category: 'EXECUTIONS',
      severity: 'CRITICAL',
      symbol: eligible.perpSymbol,
      strategy: `70% SL ${rescueLabel} Rescue`,
      fingerprint: `SL70_TRIG:${newPair.id}`,
      permanentDedup: true,
    });
  }

  return {
    activePairs: Object.values(store.activeByPairKey),
    triggeredCount,
    unwoundCount,
  };
}

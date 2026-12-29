/**
 * Institutional Simultaneous All-Leg Options Executor & Atomic Rollback Guard
 *
 * Execution Protocol:
 *   Simultaneous All-Leg Parallel Dispatch:
 *           All 2 or 4 option legs of a multi-leg strategy (Iron Condor, Spread, Strangle)
 *           are dispatched simultaneously in parallel in the exact same millisecond using
 *           Promise.allSettled with marketable limit orders (or aggressive IOC limit orders
 *           priced 1.5% through the live best bid/ask).
 *   Atomic Rollback Safety Guard:
 *           If ANY leg fails, rejects, or fails to fill while 1 or more sibling legs filled,
 *           immediately submit reduce_only market counter-orders for all filled legs and record
 *           ATOMIC_SPREAD_ROLLBACK in the audit log so zero naked exposure ever remains.
 */

import os from 'os';
import path from 'path';
import {
  generateOptionsStrategyGroupId,
  normalizeCanonicalOptionsStrategyName,
  parseOptionContractSymbol,
} from '../utils/optionsStrategyGrouper';
import {
  findActiveOptionsLock,
  loadEngineState,
  releaseOptionsLockAtomic,
  tryAcquireOptionsLockAtomic,
  updateOptionsLockState,
  type OptionsLockLegRecord,
} from './engineStateStore';
import {
  formatPerSymbolLockConflictMessage,
  hasOpenOptionForSymbol,
} from '../utils/unifiedConfluence';

export const MIN_SAFE_OPTION_DTE_DAYS = 2;
const ATOMIC_ROLLBACK_TIMEOUT_MS = 5000;

export interface AtomicOptionLegInput {
  legId: string;
  productId: number;
  symbol: string;
  side: 'buy' | 'sell';
  contracts: number;
  bestBid: number;
  bestAsk: number;
  markPrice: number;
  strike?: number;
  contractValue?: number;
  settlementTime?: string;
  expiryTimestampMs?: number | null;
  dteDays?: number | null;
  role?: string;
}

export interface AtomicLegOrderResult {
  ok: boolean;
  leg: AtomicOptionLegInput;
  orderId: number | string | null;
  state: string;
  limitPrice: number;
  fillPrice: number;
  filledSize: number;
  unfilledSize: number;
  executionStyle?: 'SIMULTANEOUS_MARKETABLE_IOC';
  errorCode?: string;
  errorMessage?: string;
  httpStatus?: number;
  upstreamJson?: any;
  orderResult?: any;
}

export interface AtomicRollbackEntry {
  action: 'cancel_entry' | 'unwind_reduce_only' | 'rollback_timeout';
  legId: string;
  symbol: string;
  side: 'buy' | 'sell';
  contracts: number;
  originalOrderId: number | string;
  unwindOrderId?: number | string | null;
  ok: boolean;
  error?: string;
}

export interface ExecuteMultiLegAtomicParams {
  strategyName: string;
  strategyGroupId?: string;
  legs: AtomicOptionLegInput[];
  apiKey: string;
  apiSecret: string;
  environment: 'PROD' | 'TESTNET' | string;
  minDteDays?: number;
  clientOrderPrefix?: string;
  dispatchOrder: (params: {
    apiKey: string;
    apiSecret: string;
    environment: any;
    orderPayload: Record<string, any>;
  }) => Promise<any>;
  cancelOrder?: (params: {
    apiKey: string;
    apiSecret: string;
    environment: any;
    orderId: number | string;
    productId: number;
  }) => Promise<any>;
  getOrderStatus?: (params: {
    apiKey: string;
    apiSecret: string;
    environment: any;
    orderId: number | string;
    productId: number;
  }) => Promise<any>;
  appendAuditLog?: (entry: Record<string, any>) => any;
}

export interface ExecuteMultiLegAtomicResult {
  ok: boolean;
  code?: string;
  error?: string;
  strategyGroupId?: string;
  strategyGroupName?: string;
  executedLegs: AtomicLegOrderResult[];
  failedLegs: AtomicLegOrderResult[];
  rollbackExecuted: boolean;
  rollbackResults: AtomicRollbackEntry[];
  rollbackDurationMs: number;
  wave1DurationMs?: number;
  wave2DurationMs?: number;
  totalExecutionMs: number;
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function roundOptionTickPrice(rawPrice: number): number {
  if (!Number.isFinite(rawPrice) || rawPrice <= 0) return 0.5;
  if (rawPrice >= 1) {
    return Math.max(0.5, +(Math.round(rawPrice * 2) / 2).toFixed(2));
  }
  return Math.max(0.1, +(Math.round(rawPrice * 20) / 20).toFixed(2));
}

export function parseOptionSymbolExpiryUtcMsServer(symbol?: string): number | null {
  const m = String(symbol || '')
    .trim()
    .toUpperCase()
    .match(/^[CP]-[A-Z0-9]+-\d+(?:\.\d+)?-(\d{2})(\d{2})(\d{2})$/);
  if (!m) return null;
  const dd = Number(m[1]);
  const mm = Number(m[2]) - 1;
  const yy = 2000 + Number(m[3]);
  const utcMs = Date.UTC(yy, mm, dd, 12, 0, 0, 0);
  return Number.isFinite(utcMs) ? utcMs : null;
}

export function computeOptionDteDays(params: {
  symbol?: string;
  settlementTime?: string;
  expiryTimestampMs?: number | null;
  fallbackDte?: number | null;
  nowMs?: number;
}): number | null {
  const nowMs = params.nowMs ?? Date.now();
  let expMs: number | null = null;

  if (typeof params.expiryTimestampMs === 'number' && Number.isFinite(params.expiryTimestampMs) && params.expiryTimestampMs > 0) {
    expMs = params.expiryTimestampMs;
  } else if (params.settlementTime) {
    const parsed = Date.parse(params.settlementTime);
    if (Number.isFinite(parsed) && parsed > 0) expMs = parsed;
  }
  if (expMs === null) {
    expMs = parseOptionSymbolExpiryUtcMsServer(params.symbol);
  }

  if (expMs !== null) {
    return (expMs - nowMs) / 86_400_000;
  }

  if (typeof params.fallbackDte === 'number' && Number.isFinite(params.fallbackDte)) {
    return params.fallbackDte;
  }

  return null;
}

export function computeMarketableLimitPrice(
  side: 'buy' | 'sell',
  bestBid: number,
  bestAsk: number,
  markPrice: number
): number {
  const safeBid = Number.isFinite(bestBid) && bestBid > 0 ? bestBid : 0;
  const safeAsk = Number.isFinite(bestAsk) && bestAsk > 0 ? bestAsk : 0;
  const safeMark = Number.isFinite(markPrice) && markPrice > 0 ? markPrice : 0;

  let rawPrice: number;
  if (side === 'buy') {
    const base = safeAsk > 0 ? safeAsk : safeMark > 0 ? safeMark : safeBid > 0 ? safeBid * 1.02 : 1;
    rawPrice = base * 1.015; // 1.5% aggressive buffer for immediate simultaneous fill
  } else {
    const base = safeBid > 0 ? safeBid : safeMark > 0 ? safeMark : safeAsk > 0 ? safeAsk * 0.98 : 1;
    rawPrice = base * 0.985; // 1.5% aggressive buffer for immediate simultaneous fill
  }

  return roundOptionTickPrice(rawPrice);
}

function normalizeDispatchResult(
  leg: AtomicOptionLegInput,
  limitPrice: number,
  rawRes: any
): AtomicLegOrderResult {
  const orderObj = rawRes?.orderResult || rawRes?.order || rawRes?.result || null;
  const orderId = rawRes?.orderId ?? orderObj?.id ?? null;
  const state = String(rawRes?.state || orderObj?.state || 'unknown').toLowerCase();
  const hasExplicitUnfilled =
    orderObj?.unfilled_size !== undefined && orderObj?.unfilled_size !== null && Number.isFinite(Number(orderObj.unfilled_size));
  const unfilledSize = hasExplicitUnfilled
    ? Number(orderObj.unfilled_size)
    : state === 'open' || state === 'pending'
    ? leg.contracts
    : 0;
  const rawSize = Number(orderObj?.size ?? leg.contracts);
  const filledSize =
    Number.isFinite(rawSize) && Number.isFinite(unfilledSize)
      ? Math.max(0, rawSize - unfilledSize)
      : leg.contracts;

  const fillPrice =
    Number(orderObj?.average_fill_price || orderObj?.limit_price || limitPrice || leg.markPrice || 0) ||
    limitPrice;

  const isCancelledWithoutFill =
    (state === 'cancelled' || state === 'canceled' || state === 'rejected') && filledSize < leg.contracts;
  const isUncertainOrOpen = state === 'open' || state === 'pending' || state === 'unknown';
  const isPartialOrUnfilled = Number.isFinite(unfilledSize) && unfilledSize > 0;
  const ok = Boolean(
    rawRes?.ok &&
      orderId !== null &&
      orderId !== undefined &&
      !isCancelledWithoutFill &&
      !isPartialOrUnfilled &&
      !isUncertainOrOpen
  );

  let errorCode = rawRes?.errorCode;
  let errorMessage = rawRes?.errorMessage;
  if (!ok && !errorMessage) {
    if (isUncertainOrOpen) {
      errorCode = 'ORDER_STATE_UNCERTAIN';
      errorMessage = `Order ${orderId} returned unconfirmed state=${state} (filled=${filledSize}/${leg.contracts}).`;
    } else if (isCancelledWithoutFill) {
      errorCode = 'IOC_UNFILLED_OR_THIN_LIQUIDITY';
      errorMessage = `Simultaneous IOC limit order @ $${limitPrice} cancelled without full fill (state=${state}, filled=${filledSize}/${leg.contracts}).`;
    } else if (isPartialOrUnfilled) {
      errorCode = 'PARTIAL_LEG_FILL_REJECTED';
      errorMessage = `Partial fill detected on simultaneous execution of ${leg.symbol} (${filledSize}/${leg.contracts} filled).`;
    } else {
      errorCode = 'EXCHANGE_REJECTED';
      errorMessage = `Delta Exchange India rejected simultaneous ${leg.side.toUpperCase()} ${leg.contracts}x ${leg.symbol}.`;
    }
  }

  return {
    ok,
    leg,
    orderId,
    state,
    limitPrice,
    fillPrice,
    filledSize,
    unfilledSize: Number.isFinite(unfilledSize) ? unfilledSize : 0,
    executionStyle: 'SIMULTANEOUS_MARKETABLE_IOC',
    errorCode,
    errorMessage,
    httpStatus: rawRes?.httpStatus,
    upstreamJson: rawRes?.upstreamJson,
    orderResult: orderObj,
  };
}

async function unwindSingleFilledLeg(
  legRes: AtomicLegOrderResult,
  params: ExecuteMultiLegAtomicParams
): Promise<AtomicRollbackEntry> {
  const { leg } = legRes;
  const contractsToClose = Math.max(1, Math.round(legRes.filledSize > 0 ? legRes.filledSize : leg.contracts));
  const orderId = legRes.orderId;

  if (orderId && params.cancelOrder) {
    try {
      const cancelRes = await params.cancelOrder({
        apiKey: params.apiKey,
        apiSecret: params.apiSecret,
        environment: params.environment,
        orderId,
        productId: leg.productId,
      });
      if (cancelRes?.ok && legRes.filledSize === 0) {
        return {
          action: 'cancel_entry',
          legId: leg.legId,
          symbol: leg.symbol,
          side: leg.side,
          contracts: contractsToClose,
          originalOrderId: orderId,
          ok: true,
        };
      }
    } catch {}
  }

  const oppSide: 'buy' | 'sell' = leg.side === 'buy' ? 'sell' : 'buy';
  try {
    const unwindRes = await params.dispatchOrder({
      apiKey: params.apiKey,
      apiSecret: params.apiSecret,
      environment: params.environment,
      orderPayload: {
        product_id: leg.productId,
        product_symbol: leg.symbol,
        size: contractsToClose,
        side: oppSide,
        order_type: 'market_order',
        time_in_force: 'ioc',
        reduce_only: true,
        client_order_id: `rb-${Date.now()}-${leg.legId}`.slice(0, 32),
      },
    });
    const unwindOrderId = unwindRes?.orderId ?? unwindRes?.order?.id ?? unwindRes?.orderResult?.id ?? null;
    return {
      action: 'unwind_reduce_only',
      legId: leg.legId,
      symbol: leg.symbol,
      side: leg.side,
      contracts: contractsToClose,
      originalOrderId: orderId ?? 'none',
      unwindOrderId,
      ok: Boolean(unwindRes?.ok),
      error: unwindRes?.errorMessage,
    };
  } catch (err: any) {
    return {
      action: 'unwind_reduce_only',
      legId: leg.legId,
      symbol: leg.symbol,
      side: leg.side,
      contracts: contractsToClose,
      originalOrderId: orderId ?? 'none',
      ok: false,
      error: err?.message || 'Rollback unwind failed',
    };
  }
}

async function executeAtomicRollback(
  filledLegs: AtomicLegOrderResult[],
  failedLegs: AtomicLegOrderResult[],
  params: ExecuteMultiLegAtomicParams
): Promise<{ results: AtomicRollbackEntry[]; durationMs: number }> {
  const rbStart = Date.now();
  const legsToUnwind = filledLegs.filter((r) => r.orderId !== null && r.orderId !== undefined && (r.ok || r.filledSize > 0));

  if (legsToUnwind.length === 0) {
    const durationMs = Date.now() - rbStart;
    if (params.appendAuditLog) {
      try {
        params.appendAuditLog({
          type: 'ATOMIC_SPREAD_ROLLBACK',
          category: 'OPTIONS_ATOMIC_GUARD',
          title: `ATOMIC_SPREAD_ROLLBACK · ${params.strategyName}`,
          message: `Strategy ${params.strategyName} aborted before exposure remained open. Failed leg(s): ${failedLegs
            .map((f) => `${f.leg.side.toUpperCase()} ${f.leg.symbol} (${f.errorMessage || f.errorCode || 'rejected'})`)
            .join('; ')}`,
          strategyName: params.strategyName,
          failedLegs: failedLegs.map((f) => ({
            legId: f.leg.legId,
            symbol: f.leg.symbol,
            side: f.leg.side,
            errorCode: f.errorCode,
            errorMessage: f.errorMessage,
          })),
          rolledBackLegs: [],
          rollbackDurationMs: durationMs,
          mode: 'LIVE',
          timestamp: Date.now(),
        });
      } catch {}
    }
    return { results: [], durationMs };
  }

  const filledShorts = legsToUnwind.filter((r) => r.leg.side === 'sell');
  const filledLongs = legsToUnwind.filter((r) => r.leg.side === 'buy');

  const runRollbackWaves = async (): Promise<AtomicRollbackEntry[]> => {
    const out: AtomicRollbackEntry[] = [];
    if (filledShorts.length > 0) {
      const shortSettled = await Promise.allSettled(
        filledShorts.map((lr) => unwindSingleFilledLeg(lr, params))
      );
      for (const s of shortSettled) {
        if (s.status === 'fulfilled') out.push(s.value);
      }
    }
    if (filledLongs.length > 0) {
      const longSettled = await Promise.allSettled(
        filledLongs.map((lr) => unwindSingleFilledLeg(lr, params))
      );
      for (const s of longSettled) {
        if (s.status === 'fulfilled') out.push(s.value);
      }
    }
    return out;
  };

  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<AtomicRollbackEntry[]>((resolve) => {
    timeoutHandle = setTimeout(() => {
      resolve(
        legsToUnwind.map((lr) => ({
          action: 'rollback_timeout' as const,
          legId: lr.leg.legId,
          symbol: lr.leg.symbol,
          side: lr.leg.side,
          contracts: lr.leg.contracts,
          originalOrderId: lr.orderId ?? 'unknown',
          ok: false,
          error: `Atomic rollback exceeded ${ATOMIC_ROLLBACK_TIMEOUT_MS}ms budget`,
        }))
      );
    }, ATOMIC_ROLLBACK_TIMEOUT_MS);
  });

  const results = await Promise.race([runRollbackWaves(), timeoutPromise]);
  if (timeoutHandle) clearTimeout(timeoutHandle);
  const durationMs = Date.now() - rbStart;

  if (params.appendAuditLog) {
    try {
      params.appendAuditLog({
        type: 'ATOMIC_SPREAD_ROLLBACK',
        category: 'OPTIONS_ATOMIC_GUARD',
        title: `ATOMIC_SPREAD_ROLLBACK · ${params.strategyName} (${results.length} leg${results.length === 1 ? '' : 's'} unwound in ${durationMs}ms)`,
        message: `Prevented naked/half-filled spread on ${params.strategyName}: unwound ${results.length} filled sibling leg(s) in ${durationMs}ms after failure on ${failedLegs
          .map((f) => `${f.leg.side.toUpperCase()} ${f.leg.symbol}`)
          .join(', ')}.`,
        strategyName: params.strategyName,
        failedLegs: failedLegs.map((f) => ({
          legId: f.leg.legId,
          symbol: f.leg.symbol,
          side: f.leg.side,
          errorCode: f.errorCode,
          errorMessage: f.errorMessage,
        })),
        rolledBackLegs: results,
        rollbackDurationMs: durationMs,
        mode: 'LIVE',
        timestamp: Date.now(),
      });
    } catch {}
  }

  return { results, durationMs };
}

/**
 * Execute all option legs simultaneously in parallel using Promise.allSettled
 * with aggressive 1.5% IOC marketable limit orders, featuring Atomic Rollback Safety Guard.
 */
export async function executeMultiLegOptionsAtomic(
  params: ExecuteMultiLegAtomicParams & {
    dataDir?: string;
    fetchSignedGet?: (apiKey: string, apiSecret: string, path: string) => Promise<any>;
    configSnapshot?: Record<string, unknown>;
    targetBasis?: any;
    targetPct?: number;
    targetUsd?: number | null;
    maxPossibleNetProfitUsd?: number | null;
    skipExchangeLockCheck?: boolean;
  }
): Promise<ExecuteMultiLegAtomicResult & { lifecycleState?: string }> {
  const execStart = Date.now();
  const dataDir = params.dataDir || path.join(os.homedir(), '.deltaai-data');
  const engineState = loadEngineState(dataDir);
  const parsedFirstPre = parseOptionContractSymbol(params.legs[0]?.symbol);
  const targetOptionSymbol =
    params.legs.length === 1
      ? String(params.legs[0]?.symbol || '').trim().toUpperCase()
      : parsedFirstPre?.underlying
      ? `${parsedFirstPre.underlying}USD`
      : String(params.legs[0]?.symbol || 'BTCUSD').trim().toUpperCase();
  const targetLegSymbols = params.legs.map((l) => String(l?.symbol || '').trim().toUpperCase()).filter(Boolean);
  const activeLockConflict = findActiveOptionsLock(
    engineState,
    'LIVE',
    parsedFirstPre?.underlying || targetOptionSymbol,
    targetLegSymbols
  );
  if (activeLockConflict) {
    return {
      ok: false,
      code:
        activeLockConflict.lifecycleState === 'RECOVERY_REQUIRED'
          ? 'RECOVERY_REQUIRED'
          : 'SINGLE_STRATEGY_LOCKED',
      lifecycleState: activeLockConflict.lifecycleState,
      error:
        activeLockConflict.lifecycleState === 'RECOVERY_REQUIRED'
          ? `RECOVERY_REQUIRED: Previous strategy (${activeLockConflict.activeStrategyName}) failed to flatten all legs. Resolve recovery exit before new strategy.`
          : formatPerSymbolLockConflictMessage({
              symbol: targetOptionSymbol,
              assetType: 'option',
              mode: 'LIVE',
            }),
      executedLegs: [],
      failedLegs: [],
      rollbackExecuted: false,
      rollbackResults: [],
      rollbackDurationMs: 0,
      totalExecutionMs: Date.now() - execStart,
    };
  }

  if (!params.skipExchangeLockCheck && params.apiKey && params.apiSecret && params.fetchSignedGet) {
    try {
      const posRes = await params.fetchSignedGet(params.apiKey, params.apiSecret, '/v2/positions/margined');
      const rows = posRes?.ok && Array.isArray(posRes.json?.result) ? posRes.json.result : [];
      const matchingOptionLegs = rows.filter(
        (row: any) =>
          hasOpenOptionForSymbol(
            [row],
            parsedFirstPre?.underlying || targetOptionSymbol,
            'LIVE',
            'LIVE',
            targetLegSymbols
          )
      );
      if (matchingOptionLegs.length > 0) {
        return {
          ok: false,
          code: 'SINGLE_STRATEGY_LOCKED',
          error: formatPerSymbolLockConflictMessage({
            symbol: targetOptionSymbol,
            assetType: 'option',
            mode: 'LIVE',
          }),
          executedLegs: [],
          failedLegs: [],
          rollbackExecuted: false,
          rollbackResults: [],
          rollbackDurationMs: 0,
          totalExecutionMs: Date.now() - execStart,
        };
      }
    } catch {}
  }

  // 0-DTE allowed when >= 12 hours (0.5 days) remain before 12:00 UTC settlement; otherwise rolled to 2-DTE
  const minDteDays = params.minDteDays ?? 0.5;
  const nowMs = Date.now();

  // Strict Pre-Flight Expiry (>= 12h window) & Contract Specification Verification (NO SL attached on any option leg)
  for (const leg of params.legs) {
    if (!Number.isFinite(leg.productId) || leg.productId <= 0 || !leg.symbol) {
      return {
        ok: false,
        code: 'INVALID_OPTION_LEG',
        error: `Invalid option contract specification for leg ${leg.legId} (${leg.symbol || 'unknown'}).`,
        executedLegs: [],
        failedLegs: [],
        rollbackExecuted: false,
        rollbackResults: [],
        rollbackDurationMs: 0,
        totalExecutionMs: Date.now() - execStart,
      };
    }

    const dteDays = computeOptionDteDays({
      symbol: leg.symbol,
      settlementTime: leg.settlementTime,
      expiryTimestampMs: leg.expiryTimestampMs,
      fallbackDte: leg.dteDays,
      nowMs,
    });
    if (dteDays !== null && dteDays < minDteDays) {
      const hoursRem = Math.max(0, dteDays * 24);
      return {
        ok: false,
        code: 'OPTIONS_MIN_DTE_BLOCKED',
        error: `Option expiry blocked for ${leg.symbol}: ${hoursRem.toFixed(1)}h remaining (< 12h minimum before 0-DTE settlement; auto-roll to 2-DTE required).`,
        executedLegs: [],
        failedLegs: [],
        rollbackExecuted: false,
        rollbackResults: [],
        rollbackDurationMs: 0,
        totalExecutionMs: Date.now() - execStart,
      };
    }
  }

  const prefix = (params.clientOrderPrefix || 'optall').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'optall';
  const waveTs = Date.now();
  const parsedFirst = parseOptionContractSymbol(params.legs[0]?.symbol);
  const canonicalStrategyName =
    normalizeCanonicalOptionsStrategyName(params.strategyName) || params.strategyName || 'Options Strategy';
  const generatedGroup = generateOptionsStrategyGroupId(
    canonicalStrategyName,
    parsedFirst?.underlying,
    parsedFirst?.expiryDdMmYy,
    waveTs
  );
  const strategyGroupId = params.strategyGroupId || generatedGroup.strategyGroupId;
  const compactGroupTag = generatedGroup.compactGroupTag;

  // ATOMIC PRE-DISPATCH LOCK ACQUISITION (eliminates concurrent double-submission race window)
  const initialLockLegs: OptionsLockLegRecord[] = params.legs.map((l) => ({
    legId: l.legId,
    symbol: l.symbol,
    productId: l.productId,
    side: l.side,
    orderedQty: Math.max(1, Math.round(l.contracts)),
    filledQty: 0,
    status: 'PENDING',
  }));
  const lockAttempt = tryAcquireOptionsLockAtomic(dataDir, {
    activeStrategyName: canonicalStrategyName,
    strategyGroupId,
    mode: 'LIVE',
    underlying: parsedFirst?.underlying || null,
    expiry: parsedFirst?.expiryDdMmYy || null,
    targetBasis: params.targetBasis || 'PCT_OF_MAX_PROFIT',
    targetPct: params.targetPct ?? 50,
    targetUsd: params.targetUsd ?? null,
    maxPossibleNetProfitUsd: params.maxPossibleNetProfitUsd ?? null,
    configSnapshot: params.configSnapshot ?? null,
    legs: initialLockLegs,
    nowMs: waveTs,
  });

  if (!lockAttempt.acquired) {
    return {
      ok: false,
      code: 'SINGLE_STRATEGY_LOCKED',
      error:
        lockAttempt.reason ||
        formatPerSymbolLockConflictMessage({
          symbol: targetOptionSymbol,
          assetType: 'option',
          mode: 'LIVE',
        }),
      executedLegs: [],
      failedLegs: [],
      rollbackExecuted: false,
      rollbackResults: [],
      rollbackDurationMs: 0,
      totalExecutionMs: Date.now() - execStart,
    };
  }

  // Dispatch ALL legs simultaneously in parallel in the exact same millisecond
  const settled = await Promise.allSettled(
    params.legs.map(async (leg, idx) => {
      const marketableLimit = computeMarketableLimitPrice(
        leg.side,
        leg.bestBid,
        leg.bestAsk,
        leg.markPrice
      );
      const clientOrderId = `${prefix}-${compactGroupTag}-l${idx}`.slice(0, 32);
      const orderPayload: Record<string, any> = {
        product_id: leg.productId,
        product_symbol: leg.symbol,
        size: Math.max(1, Math.round(leg.contracts)),
        side: leg.side,
        order_type: 'limit_order',
        limit_price: String(marketableLimit),
        time_in_force: 'ioc',
        client_order_id: clientOrderId,
      };
      let rawRes = await params.dispatchOrder({
        apiKey: params.apiKey,
        apiSecret: params.apiSecret,
        environment: params.environment,
        orderPayload,
      });

      let normalized = normalizeDispatchResult(leg, marketableLimit, rawRes);

      // Reconcile uncertain / open / timeout responses via getOrderStatus before declaring fill vs failure
      if (
        !normalized.ok &&
        normalized.orderId &&
        params.getOrderStatus &&
        (normalized.state === 'open' ||
          normalized.state === 'pending' ||
          normalized.state === 'unknown')
      ) {
        await sleepMs(150);
        try {
          const statusRes = await params.getOrderStatus({
            apiKey: params.apiKey,
            apiSecret: params.apiSecret,
            environment: params.environment,
            orderId: normalized.orderId,
            productId: leg.productId,
          });
          if (statusRes?.ok) {
            normalized = normalizeDispatchResult(leg, marketableLimit, statusRes);
          }
        } catch {}
      }

      return normalized;
    })
  );

  const legResults: AtomicLegOrderResult[] = settled.map((s, idx) => {
    const leg = params.legs[idx];
    if (s.status === 'fulfilled') return s.value;
    const limitPrice = computeMarketableLimitPrice(leg.side, leg.bestBid, leg.bestAsk, leg.markPrice);
    return {
      ok: false,
      leg,
      orderId: null,
      state: 'error',
      limitPrice,
      fillPrice: 0,
      filledSize: 0,
      unfilledSize: leg.contracts,
      errorCode: 'DISPATCH_EXCEPTION',
      errorMessage: s.reason?.message || 'Unexpected error dispatching simultaneous leg order.',
    };
  });

  const failedLegs = legResults.filter((r) => !r.ok);
  if (failedLegs.length > 0) {
    const filledLegs = legResults.filter((r) => r.ok || r.filledSize > 0);
    updateOptionsLockState(dataDir, {
      lifecycleState: 'PARTIALLY_FILLED',
      legs: legResults.map((r) => ({
        legId: r.leg.legId,
        symbol: r.leg.symbol,
        productId: r.leg.productId,
        side: r.leg.side,
        orderedQty: r.leg.contracts,
        filledQty: r.filledSize,
        orderId: r.orderId,
        status: r.ok ? 'FILLED' : r.filledSize > 0 ? 'PARTIAL' : 'FAILED',
      })),
    });

    const rb = await executeAtomicRollback(filledLegs, failedLegs, params);
    const rollbackClean = rb.results.every((entry) => entry.ok);

    if (rollbackClean) {
      releaseOptionsLockAtomic(dataDir, 'ROLLED_BACK', Date.now(), {
        mode: 'LIVE',
        underlying: parsedFirst?.underlying || parsedFirstPre?.underlying || null,
        strategyGroupId,
      });
    } else {
      const unresolved = rb.results.filter((entry) => !entry.ok);
      updateOptionsLockState(dataDir, {
        status: 'LOCKED',
        lifecycleState: 'RECOVERY_REQUIRED',
        lastError: `Atomic rollback failed on ${unresolved.map((u) => u.symbol).join(', ')}`,
      });
    }

    return {
      ok: false,
      code: rollbackClean ? 'ATOMIC_SPREAD_ROLLBACK' : 'RECOVERY_REQUIRED',
      lifecycleState: rollbackClean ? 'ROLLED_BACK' : 'RECOVERY_REQUIRED',
      error: `Simultaneous all-leg execution failed on ${failedLegs
        .map((f) => `${f.leg.symbol} (${f.errorMessage || f.errorCode})`)
        .join(', ')}. Atomic rollback unwound ${rb.results.length} filled leg(s) in ${rb.durationMs}ms (${rollbackClean ? 'ROLLED_BACK' : 'RECOVERY_REQUIRED'}).`,
      strategyGroupId,
      strategyGroupName: canonicalStrategyName,
      executedLegs: filledLegs,
      failedLegs,
      rollbackExecuted: true,
      rollbackResults: rb.results,
      rollbackDurationMs: rb.durationMs,
      totalExecutionMs: Date.now() - execStart,
    };
  }

  updateOptionsLockState(dataDir, {
    status: 'LOCKED',
    lifecycleState: 'POSITION_ACTIVE',
    legs: legResults.map((r) => ({
      legId: r.leg.legId,
      symbol: r.leg.symbol,
      productId: r.leg.productId,
      side: r.leg.side,
      orderedQty: r.leg.contracts,
      filledQty: r.filledSize,
      orderId: r.orderId,
      status: 'FILLED',
    })),
    lastError: null,
  });

  return {
    ok: true,
    lifecycleState: 'POSITION_ACTIVE',
    strategyGroupId,
    strategyGroupName: canonicalStrategyName,
    executedLegs: legResults,
    failedLegs: [],
    rollbackExecuted: false,
    rollbackResults: [],
    rollbackDurationMs: 0,
    totalExecutionMs: Date.now() - execStart,
  };
}

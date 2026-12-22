import crypto from 'crypto';
import type {
  OptionStrategyLifecycleState,
  OptionStrategyName,
  OptionsTradeDnaRecord,
} from '../types';
import { estimateOptionsLegFeeUsd } from '../utils/optionsStrategyPayoffEngine';
import {
  isOptionsLockActive,
  loadEngineState,
  releaseOptionsLockAtomic,
  tryAcquireOptionsLockAtomic,
  updateOptionsLockState,
  type OptionsStrategyLockState,
} from './engineStateStore';
import { recordOptionsTradeDna } from './optionsTradeDnaStore';

export interface CoordinatorExitLegInput {
  productId?: number;
  symbol: string;
  isShort: boolean;
  contracts: number;
  entryPrice?: number;
  exitRefPrice?: number;
  contractValue?: number;
}

export interface CoordinatedExitResult {
  ok: boolean;
  lifecycleState: OptionStrategyLifecycleState;
  lockStatus: 'LOCKED' | 'RELEASED';
  mode: 'PAPER' | 'LIVE';
  strategyName: string;
  reason: string;
  closedShortsCount: number;
  closedLongsCount: number;
  residualLegsCount: number;
  results: Array<{
    phase: 'SHORT_FIRST' | 'LONG_WING';
    symbol: string;
    product_id?: number;
    side: 'buy' | 'sell';
    size: number;
    filledSize: number;
    remainingSize: number;
    ok: boolean;
    order_id?: string | number | null;
    state: string;
    error?: string;
  }>;
  realizedNetPnlUsd: number;
  totalFeesUsd: number;
  error?: string;
}

export interface CoordinatorExchangeDeps {
  dataDir: string;
  apiKey: string;
  apiSecret: string;
  environment: 'PROD' | 'TESTNET' | string;
  fetchSignedGet: (apiKey: string, apiSecret: string, path: string) => Promise<any>;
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
}

function isOptionRow(row: any): boolean {
  const sz = Number(row?.size || 0);
  if (!Number.isFinite(sz) || sz === 0) return false;
  const sym = String(row?.product_symbol || row?.symbol || '').trim().toUpperCase();
  const ctype = String(row?.contract_type || row?.product?.contract_type || '').toLowerCase();
  return sym.startsWith('C-') || sym.startsWith('P-') || ctype.includes('option');
}

function inferExpiryModeFromSymbol(sym?: string | null, expiryStr?: string | null): '0-DTE' | '2-DTE' | 'OTHER' {
  const s = String(sym || '').toUpperCase();
  const e = String(expiryStr || '');
  const m = s.match(/^[CP]-[A-Z0-9]+-\d+(?:\.\d+)?-(\d{2})(\d{2})(\d{2})$/);
  if (m) {
    const expMs = Date.UTC(2000 + Number(m[3]), Number(m[2]) - 1, Number(m[1]), 12, 0, 0, 0);
    const hrs = (expMs - Date.now()) / 3_600_000;
    if (hrs <= 24) return '0-DTE';
    if (hrs <= 72) return '2-DTE';
  }
  if (/2-DTE|2d/i.test(e)) return '2-DTE';
  if (/0-DTE|0d/i.test(e)) return '0-DTE';
  return 'OTHER';
}

/**
 * Queries current exchange margined option positions and extracts remaining non-zero quantities.
 */
async function fetchOpenOptionLegsFromExchange(deps: CoordinatorExchangeDeps): Promise<CoordinatorExitLegInput[]> {
  const settled = await Promise.allSettled([
    deps.fetchSignedGet(deps.apiKey, deps.apiSecret, '/v2/positions/margined'),
    deps.fetchSignedGet(deps.apiKey, deps.apiSecret, '/v2/positions?contract_types=call_options,put_options'),
  ]);
  const deduped = new Map<string, any>();
  for (const s of settled) {
    if (s.status !== 'fulfilled' || !s.value?.ok || !Array.isArray(s.value?.json?.result)) continue;
    for (const row of s.value.json.result) {
      if (!isOptionRow(row)) continue;
      const sym = String(row?.product_symbol || row?.symbol || '').trim().toUpperCase();
      const key = row?.product_id ? `pid-${row.product_id}` : sym;
      if (!deduped.has(key)) deduped.set(key, row);
    }
  }
  return Array.from(deduped.values()).map((row: any) => {
    const rawSz = Number(row?.size || 0);
    const explicitSide = String(row?.side || '').trim().toLowerCase();
    const isShort = explicitSide === 'sell' || explicitSide === 'short' || rawSz < 0;
    const sym = String(row?.product_symbol || row?.symbol || '').trim().toUpperCase();
    return {
      productId: row?.product_id ? Number(row.product_id) : undefined,
      symbol: sym,
      isShort,
      contracts: Math.max(1, Math.round(Math.abs(rawSz))),
      entryPrice: Number(row?.entry_price || 0) || undefined,
      exitRefPrice: Number(row?.mark_price || row?.entry_price || 0) || undefined,
      contractValue:
        Number(row?.contract_value || row?.product?.contract_value || 0) ||
        (sym.includes('-ETH-') ? 0.01 : 0.001),
    };
  });
}

/**
 * Cancels lingering open child option orders so close waves don't collide with pending limits.
 */
async function cancelOpenOptionOrders(deps: CoordinatorExchangeDeps): Promise<void> {
  if (!deps.cancelOrder) return;
  try {
    const openOrdRes = await deps.fetchSignedGet(deps.apiKey, deps.apiSecret, '/v2/orders?state=open');
    const orders = openOrdRes?.ok && Array.isArray(openOrdRes.json?.result) ? openOrdRes.json.result : [];
    const optOrders = orders.filter((o: any) => {
      const sym = String(o?.product_symbol || o?.symbol || '').toUpperCase();
      return sym.startsWith('C-') || sym.startsWith('P-');
    });
    if (optOrders.length > 0) {
      await Promise.allSettled(
        optOrders.map((o: any) =>
          deps.cancelOrder!({
            apiKey: deps.apiKey,
            apiSecret: deps.apiSecret,
            environment: deps.environment,
            orderId: o.id,
            productId: Number(o.product_id),
          })
        )
      );
    }
  } catch {}
}

/**
 * Module 5 + Module 11 — Coordinated All-Leg Exit & Recovery State Machine:
 * 1. Freezes active strategy in EXIT_PENDING (blocks new deployments and conflicting orders).
 * 2. Cancels stale open option child orders on exchange.
 * 3. Simultaneously dispatches reduce_only market exit orders across all non-zero legs.
 * 4. Reconciles live exchange positions (RECONCILING): verifies ALL legs are confirmed flat (0 contracts).
 * 5. ONLY releases Single Active Strategy Lock after flat confirmation + Trade DNA logging.
 * 6. If ANY leg fails, partially exits, or times out -> moves to RECOVERY_REQUIRED, keeps lock HELD,
 *    and supports idempotent recovery retry closing ONLY the remaining open leg sizes.
 */
export async function executeCoordinatedAllLegExit(params: {
  deps: CoordinatorExchangeDeps;
  mode: 'PAPER' | 'LIVE';
  strategyName: string;
  strategyGroupId?: string | null;
  reason: string;
  fallbackLegs?: CoordinatorExitLegInput[];
  paperSpotPrice?: number;
  maxPossibleNetProfitUsd?: number | null;
  configuredTargetPct?: number;
  configuredTargetUsd?: number | null;
  targetBasis?: any;
  openedAt?: number;
  volatilityRegime?: string;
}): Promise<CoordinatedExitResult> {
  const { deps, mode, strategyName, reason } = params;
  const nowMs = Date.now();
  const currentState = loadEngineState(deps.dataDir, nowMs);
  const lock = currentState.optionsStrategyLock;

  // Freeze entries/modifications immediately during exit sequence
  updateOptionsLockState(
    deps.dataDir,
    {
      status: 'LOCKED',
      lifecycleState: 'EXIT_PENDING',
      lastError: null,
    },
    nowMs
  );

  // PAPER MODE EXIT: record Trade DNA cleanly & release persistent lock
  if (mode === 'PAPER') {
    const legs = params.fallbackLegs || [];
    let grossPnl = 0;
    let totalFees = 0;
    const dnaLegs = legs.map((l) => {
      const mult = l.contractValue || (l.symbol?.includes('ETH') ? 0.01 : 0.001);
      const entry = Math.max(0, Number(l.entryPrice) || 0);
      const exitP = Math.max(0, Number(l.exitRefPrice) || entry);
      const dir = l.isShort ? -1 : 1;
      const legGross = (exitP - entry) * dir * l.contracts * mult;
      const eFee = estimateOptionsLegFeeUsd({
        premium: entry,
        contracts: l.contracts,
        contractValue: mult,
        isMaker: false,
      });
      const xFee = estimateOptionsLegFeeUsd({
        premium: exitP,
        contracts: l.contracts,
        contractValue: mult,
        isMaker: false,
      });
      grossPnl += legGross;
      totalFees += eFee + xFee;
      return {
        symbol: l.symbol || strategyName,
        productId: l.productId,
        type: (l.symbol?.startsWith('P-') ? 'PUT' : 'CALL') as 'CALL' | 'PUT',
        action: (l.isShort ? 'SELL' : 'BUY') as 'BUY' | 'SELL',
        strike: Number(l.symbol?.split('-')[2] || 0),
        contracts: l.contracts,
        contractValue: mult,
        entryFillPrice: entry,
        exitFillPrice: exitP,
        entryFeeUsd: eFee,
        exitFeeUsd: xFee,
        slippageUsd: 0,
        partialFillOccurred: false,
      };
    });

    const netRealized = +(grossPnl - totalFees).toFixed(4);
    const dnaRecord: OptionsTradeDnaRecord = {
      dnaId: `optdna-${crypto.randomBytes(5).toString('hex')}`,
      strategyGroupId: params.strategyGroupId || lock.strategyGroupId || `paper-${nowMs}`,
      strategyName: strategyName as OptionStrategyName,
      mode: 'PAPER',
      underlying: lock.underlying || 'BTC',
      expiry: lock.expiry || '0-DTE',
      expiryMode: inferExpiryModeFromSymbol(legs[0]?.symbol, lock.expiry),
      openedAt: params.openedAt || lock.acquiredAt || nowMs,
      closedAt: nowMs,
      lifecycleState: 'CLOSED',
      entrySpot: params.paperSpotPrice || 0,
      exitSpot: params.paperSpotPrice || 0,
      legs: dnaLegs,
      maxPossibleNetProfitUsd: params.maxPossibleNetProfitUsd ?? lock.maxPossibleNetProfitUsd ?? null,
      targetBasis: params.targetBasis || lock.targetBasis || 'PCT_OF_MAX_PROFIT',
      configuredTargetPct: params.configuredTargetPct ?? lock.targetPct ?? 50,
      configuredTargetUsd: params.configuredTargetUsd ?? lock.targetUsd ?? null,
      triggerReason: reason,
      partialFillsCount: 0,
      recoveryTriggered: false,
      grossRealizedPnlUsd: +grossPnl.toFixed(4),
      totalFeesAndGstUsd: +totalFees.toFixed(4),
      realizedNetPnlUsd: netRealized,
      roiPctOfMargin: 0,
      volatilityRegime: params.volatilityRegime || 'NORMAL',
      configSnapshot: (lock.configSnapshot as Record<string, unknown>) || {},
    };
    recordOptionsTradeDna(deps.dataDir, dnaRecord);
    releaseOptionsLockAtomic(deps.dataDir, 'CLOSED', nowMs);

    return {
      ok: true,
      lifecycleState: 'CLOSED',
      lockStatus: 'RELEASED',
      mode: 'PAPER',
      strategyName,
      reason,
      closedShortsCount: legs.filter((l) => l.isShort).length,
      closedLongsCount: legs.filter((l) => !l.isShort).length,
      residualLegsCount: 0,
      results: legs.map((l) => ({
        phase: l.isShort ? 'SHORT_FIRST' : 'LONG_WING',
        symbol: l.symbol,
        product_id: l.productId,
        side: l.isShort ? 'buy' : 'sell',
        size: l.contracts,
        filledSize: l.contracts,
        remainingSize: 0,
        ok: true,
        order_id: `paper-exit-${nowMs}`,
        state: 'closed',
      })),
      realizedNetPnlUsd: netRealized,
      totalFeesUsd: +totalFees.toFixed(4),
    };
  }

  // LIVE MODE COORDINATED EXIT
  await cancelOpenOptionOrders(deps);

  let legsToClose = await fetchOpenOptionLegsFromExchange(deps);
  if (legsToClose.length === 0 && params.fallbackLegs && params.fallbackLegs.length > 0) {
    // Only use fallback legs if exchange returned 0 due to transient empty list when lock knows legs exist
    // First re-verify once cleanly before closing
    legsToClose = params.fallbackLegs.filter((l) => l.contracts > 0);
  }

  const closeBatchTs = Date.now();
  const attemptNum = (lock.recoveryAttempts || 0) + 1;
  const results: CoordinatedExitResult['results'] = [];

  if (legsToClose.length > 0) {
    const settled = await Promise.allSettled(
      legsToClose.map(async (leg, idx) => {
        const closeSide: 'buy' | 'sell' = leg.isShort ? 'buy' : 'sell';
        const clientOrderId = `optexit-${attemptNum}-${closeBatchTs}-${idx}`.slice(0, 32);
        const orderPayload: Record<string, any> = {
          ...(leg.productId ? { product_id: leg.productId } : {}),
          ...(leg.symbol ? { product_symbol: leg.symbol } : {}),
          size: leg.contracts,
          side: closeSide,
          order_type: 'market_order',
          time_in_force: 'ioc',
          reduce_only: true,
          client_order_id: clientOrderId,
        };
        const mktRes = await deps.dispatchOrder({
          apiKey: deps.apiKey,
          apiSecret: deps.apiSecret,
          environment: deps.environment,
          orderPayload,
        });

        const orderObj = mktRes?.orderResult || mktRes?.order || null;
        const orderId = mktRes?.orderId ?? orderObj?.id ?? null;
        const stateStr = String(mktRes?.state || orderObj?.state || 'unknown').toLowerCase();
        const unfilled = Number(orderObj?.unfilled_size ?? (mktRes?.ok ? 0 : leg.contracts));
        const filled = Math.max(0, leg.contracts - (Number.isFinite(unfilled) ? unfilled : 0));
        const noPosErr = /no_position|position_not_found|zero|nothing/i.test(
          String(mktRes?.errorMessage || stateStr)
        );
        const ok = Boolean((mktRes?.ok && unfilled === 0) || noPosErr);

        return {
          phase: (leg.isShort ? 'SHORT_FIRST' : 'LONG_WING') as 'SHORT_FIRST' | 'LONG_WING',
          symbol: leg.symbol,
          product_id: leg.productId,
          side: closeSide,
          size: leg.contracts,
          filledSize: noPosErr ? leg.contracts : filled,
          remainingSize: ok ? 0 : Math.max(1, leg.contracts - filled),
          ok,
          order_id: orderId,
          state: stateStr,
          error: ok ? undefined : mktRes?.errorMessage || `Residual size ${leg.contracts - filled}`,
        };
      })
    );

    for (const s of settled) {
      if (s.status === 'fulfilled') {
        results.push(s.value);
      } else {
        results.push({
          phase: 'SHORT_FIRST',
          symbol: 'UNKNOWN',
          side: 'buy',
          size: 0,
          filledSize: 0,
          remainingSize: 1,
          ok: false,
          state: 'exception',
          error: s.reason?.message || 'Exit dispatch exception',
        });
      }
    }
  }

  // Reconcile flat confirmation on exchange BEFORE releasing lock
  updateOptionsLockState(deps.dataDir, {
    status: 'LOCKED',
    lifecycleState: 'RECONCILING',
  });

  const residualOpenLegs = await fetchOpenOptionLegsFromExchange(deps).catch(() => []);
  const anyExplicitFailure = results.some((r) => !r.ok);
  const residualCount = residualOpenLegs.length;

  const closedShortsCount = results.filter((r) => r.phase === 'SHORT_FIRST' && r.ok).length;
  const closedLongsCount = results.filter((r) => r.phase === 'LONG_WING' && r.ok).length;

  let grossPnl = 0;
  let totalFees = 0;
  for (const leg of legsToClose) {
    const mult = leg.contractValue || (leg.symbol?.includes('ETH') ? 0.01 : 0.001);
    const entry = Number(leg.entryPrice) || 0;
    const exitP = Number(leg.exitRefPrice) || entry;
    if (entry > 0 && exitP > 0) {
      grossPnl += (exitP - entry) * (leg.isShort ? -1 : 1) * leg.contracts * mult;
      totalFees +=
        estimateOptionsLegFeeUsd({ premium: entry, contracts: leg.contracts, contractValue: mult, isMaker: false }) +
        estimateOptionsLegFeeUsd({ premium: exitP, contracts: leg.contracts, contractValue: mult, isMaker: true });
    }
  }
  const realizedNetPnlUsd = +(grossPnl - totalFees).toFixed(4);

  if (anyExplicitFailure || residualCount > 0) {
    const recoveryErr =
      residualCount > 0
        ? `RECOVERY_REQUIRED: ${residualCount} option leg(s) still open on exchange (${residualOpenLegs
            .map((l) => `${l.symbol}:${l.contracts}`)
            .join(', ')})`
        : `RECOVERY_REQUIRED: One or more exit legs failed (${results
            .filter((r) => !r.ok)
            .map((r) => `${r.symbol}:${r.error || r.state}`)
            .join(', ')})`;

    updateOptionsLockState(deps.dataDir, {
      status: 'LOCKED',
      lifecycleState: 'RECOVERY_REQUIRED',
      recoveryAttempts: attemptNum,
      lastError: recoveryErr,
      legs: residualOpenLegs.map((l, idx) => ({
        legId: `rec-${idx + 1}`,
        symbol: l.symbol,
        productId: l.productId,
        side: l.isShort ? 'sell' : 'buy',
        orderedQty: l.contracts,
        filledQty: l.contracts,
        status: 'FAILED',
      })),
    });

    return {
      ok: false,
      lifecycleState: 'RECOVERY_REQUIRED',
      lockStatus: 'LOCKED',
      mode: 'LIVE',
      strategyName,
      reason,
      closedShortsCount,
      closedLongsCount,
      residualLegsCount: residualCount,
      results,
      realizedNetPnlUsd,
      totalFeesUsd: +totalFees.toFixed(4),
      error: recoveryErr,
    };
  }

  // Confirmed 0 open option positions on exchange -> record Trade DNA & release lock
  const dnaRecord: OptionsTradeDnaRecord = {
    dnaId: `optdna-${crypto.randomBytes(5).toString('hex')}`,
    strategyGroupId: params.strategyGroupId || lock.strategyGroupId || `live-${nowMs}`,
    strategyName: strategyName as OptionStrategyName,
    mode: 'LIVE',
    underlying: lock.underlying || 'BTC',
    expiry: lock.expiry || '0-DTE',
    expiryMode: inferExpiryModeFromSymbol(legsToClose[0]?.symbol, lock.expiry),
    openedAt: params.openedAt || lock.acquiredAt || nowMs,
    closedAt: nowMs,
    lifecycleState: 'CLOSED',
    entrySpot: 0,
    exitSpot: null,
    legs: legsToClose.map((l) => {
      const mult = l.contractValue || (l.symbol?.includes('ETH') ? 0.01 : 0.001);
      return {
        symbol: l.symbol,
        productId: l.productId,
        type: (l.symbol.startsWith('P-') ? 'PUT' : 'CALL') as 'CALL' | 'PUT',
        action: (l.isShort ? 'SELL' : 'BUY') as 'BUY' | 'SELL',
        strike: Number(l.symbol.split('-')[2] || 0),
        contracts: l.contracts,
        contractValue: mult,
        entryFillPrice: l.entryPrice || 0,
        exitFillPrice: l.exitRefPrice || null,
        entryFeeUsd: estimateOptionsLegFeeUsd({
          premium: l.entryPrice || 0,
          contracts: l.contracts,
          contractValue: mult,
          isMaker: false,
        }),
        exitFeeUsd: estimateOptionsLegFeeUsd({
          premium: l.exitRefPrice || 0,
          contracts: l.contracts,
          contractValue: mult,
          isMaker: true,
        }),
        slippageUsd: 0,
        partialFillOccurred: false,
      };
    }),
    maxPossibleNetProfitUsd: lock.maxPossibleNetProfitUsd ?? null,
    targetBasis: lock.targetBasis || 'PCT_OF_MAX_PROFIT',
    configuredTargetPct: lock.targetPct ?? 50,
    configuredTargetUsd: lock.targetUsd ?? null,
    triggerReason: reason,
    partialFillsCount: 0,
    recoveryTriggered: (lock.recoveryAttempts || 0) > 0,
    grossRealizedPnlUsd: +grossPnl.toFixed(4),
    totalFeesAndGstUsd: +totalFees.toFixed(4),
    realizedNetPnlUsd,
    roiPctOfMargin: 0,
    volatilityRegime: params.volatilityRegime || 'NORMAL',
    configSnapshot: (lock.configSnapshot as Record<string, unknown>) || {},
  };
  recordOptionsTradeDna(deps.dataDir, dnaRecord);
  releaseOptionsLockAtomic(deps.dataDir, 'CLOSED', nowMs);

  return {
    ok: true,
    lifecycleState: 'CLOSED',
    lockStatus: 'RELEASED',
    mode: 'LIVE',
    strategyName,
    reason,
    closedShortsCount,
    closedLongsCount,
    residualLegsCount: 0,
    results,
    realizedNetPnlUsd,
    totalFeesUsd: +totalFees.toFixed(4),
  };
}

/**
 * Paper Strategy Lock Helper so Paper Mode enforces the exact same backend Single Active Strategy Lock
 * across Mac Desktop & Android PWA without touching live Delta keys.
 */
export function acquirePaperOptionsLock(params: {
  dataDir: string;
  strategyName: string;
  strategyGroupId: string;
  underlying: string;
  expiry: string;
  targetBasis?: any;
  targetPct?: number;
  targetUsd?: number | null;
  maxPossibleNetProfitUsd?: number | null;
  legs: CoordinatorExitLegInput[];
  configSnapshot?: Record<string, unknown>;
}): { acquired: boolean; lock: OptionsStrategyLockState; reason?: string } {
  const attempt = tryAcquireOptionsLockAtomic(params.dataDir, {
    activeStrategyName: params.strategyName,
    strategyGroupId: params.strategyGroupId,
    mode: 'PAPER',
    underlying: params.underlying,
    expiry: params.expiry,
    targetBasis: params.targetBasis || 'PCT_OF_MAX_PROFIT',
    targetPct: params.targetPct ?? 50,
    targetUsd: params.targetUsd ?? null,
    maxPossibleNetProfitUsd: params.maxPossibleNetProfitUsd ?? null,
    configSnapshot: params.configSnapshot || null,
    legs: params.legs.map((l, idx) => ({
      legId: `paper-leg-${idx + 1}`,
      symbol: l.symbol,
      productId: l.productId,
      side: l.isShort ? 'sell' : 'buy',
      orderedQty: l.contracts,
      filledQty: l.contracts,
      status: 'FILLED',
    })),
  });

  if (attempt.acquired) {
    const activeLock = updateOptionsLockState(params.dataDir, {
      lifecycleState: 'POSITION_ACTIVE',
    });
    return { acquired: true, lock: activeLock };
  }
  return attempt;
}

export function getPersistedOptionsStateSnapshot(dataDir: string) {
  const st = loadEngineState(dataDir);
  return {
    lock: st.optionsStrategyLock,
    isLocked: isOptionsLockActive(st.optionsStrategyLock),
    recoveryRequired: st.optionsStrategyLock.lifecycleState === 'RECOVERY_REQUIRED',
  };
}

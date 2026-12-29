import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { ClosedTrade } from '../types';
import { formatUtcIso, formatIstIso, rowsToCsv } from './analyticsWarehouse';
import { classifyCanonicalTradeStrategy } from '../utils/formatters';
import {
  evaluateAccountCapitalExposure,
  type AccountCapitalExposureReport,
  type CapitalExposurePositionInput,
} from './strategyDriftMonitor';
import {
  evaluateTradeConflictGuard,
  validateUnifiedTradeRisk,
  type TradeConflictGuardInput,
  type TradeConflictGuardResult,
  type UnifiedTradeRiskInput,
  type UnifiedTradeRiskValidationResult,
} from '../utils/strategyContext';

/* ============================================================================
 * DELTAAI — UNIFIED RELIABILITY, MONITORING, RECOVERY, JOURNAL & VERSIONING
 * Reuses the single existing execution engine (`serverAutoEngine.ts`) and
 * existing disk persistence (`DATA_DIR`). Never creates a duplicate engine
 * and never enables live automated trading by default.
 * ============================================================================ */

// ----------------------------------------------------------------------------
// 1. EXCHANGE RECONCILIATION
// ----------------------------------------------------------------------------

export type ReconciliationDiscrepancyCode =
  | 'POSITION_MISSING_ON_EXCHANGE'
  | 'UNTRACKED_EXCHANGE_POSITION'
  | 'SIDE_MISMATCH'
  | 'QUANTITY_MISMATCH'
  | 'ENTRY_PRICE_DRIFT'
  | 'MISSING_PROTECTIVE_STOP'
  | 'STOP_SIZE_MISMATCH'
  | 'STOP_PRICE_DRIFT'
  | 'COMPETING_STOP_ORDERS'
  | 'ORPHAN_OPEN_ORDER';

export type DiscrepancySeverity = 'CRITICAL' | 'WARNING';

export interface ReconciliationDiscrepancy {
  id: string;
  code: ReconciliationDiscrepancyCode;
  severity: DiscrepancySeverity;
  symbol: string;
  message: string;
  internalValue?: string | number | null;
  exchangeValue?: string | number | null;
  detectedAt: number;
}

export interface InternalTrackedPosition {
  symbol: string;
  side: 'LONG' | 'SHORT';
  contracts: number;
  entryPrice: number;
  initialStopLoss: number;
  activeStopLoss: number;
  highestStageReached: 0 | 1 | 2 | 3 | 4;
  ownerStrategyId: string;
  signalId?: string | null;
  activeStopOrderId?: string | number | null;
  configVersionId?: string | null;
  openedAt?: number;
}

export interface ExchangeActualPosition {
  symbol: string;
  side: 'LONG' | 'SHORT';
  contracts: number;
  entryPrice: number;
  markPrice?: number;
  productId?: number;
}

export interface ExchangeActualOrder {
  orderId: string | number;
  clientOrderId?: string | null;
  symbol: string;
  side: 'buy' | 'sell';
  size: number;
  unfilledSize?: number;
  orderType?: string;
  stopOrderType?: string | null;
  stopPrice?: number | null;
  limitPrice?: number | null;
  reduceOnly?: boolean;
  state?: string;
}

export interface ExchangeReconciliationResult {
  status: 'CLEAN' | 'DISCREPANCY_PAUSED' | 'EXCHANGE_UNAVAILABLE';
  reconciledAt: number;
  newEntriesPaused: boolean;
  pauseReason: string | null;
  discrepancies: ReconciliationDiscrepancy[];
  internalPositionCount: number;
  exchangePositionCount: number;
  openOrderCount: number;
  protectiveStopCount: number;
  summary: string;
}

function normSym(sym?: string): string {
  return String(sym || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
}

function isProtectiveStopOrder(ord: ExchangeActualOrder, posSide?: 'LONG' | 'SHORT'): boolean {
  const stopType = String(ord.stopOrderType || '').toLowerCase();
  const orderType = String(ord.orderType || '').toLowerCase();
  if (stopType.includes('take_profit')) return false;
  const isStop = stopType === 'stop_loss_order' || orderType.includes('stop') || Number(ord.stopPrice || 0) > 0;
  if (!isStop) return false;
  if (!posSide) return true;
  const closeSide = posSide === 'LONG' ? 'sell' : 'buy';
  return String(ord.side || '').toLowerCase() === closeSide;
}

/**
 * Authoritatively reconciles internal tracked positions against actual exchange
 * positions, open orders, protective stop-loss orders, quantities, and entry prices.
 * Pauses new entries immediately when ANY critical discrepancy is detected.
 */
export function reconcileExchangeState(params: {
  internalPositions: InternalTrackedPosition[];
  exchangePositions: ExchangeActualPosition[];
  exchangeOpenOrders: ExchangeActualOrder[];
  exchangeReachable?: boolean;
  entryPriceDriftTolerancePct?: number;
  stopPriceDriftTolerancePct?: number;
  nowMs?: number;
}): ExchangeReconciliationResult {
  const nowMs = params.nowMs ?? Date.now();
  const entryTolPct = params.entryPriceDriftTolerancePct ?? 0.35;
  const stopTolPct = params.stopPriceDriftTolerancePct ?? 0.25;

  if (params.exchangeReachable === false) {
    return {
      status: 'EXCHANGE_UNAVAILABLE',
      reconciledAt: nowMs,
      newEntriesPaused: true,
      pauseReason: 'Exchange API unreachable during reconciliation — new entries paused until connectivity is verified.',
      discrepancies: [],
      internalPositionCount: params.internalPositions.length,
      exchangePositionCount: 0,
      openOrderCount: 0,
      protectiveStopCount: 0,
      summary: 'Exchange unreachable — entries paused.',
    };
  }

  const discrepancies: ReconciliationDiscrepancy[] = [];
  const internalBySym = new Map<string, InternalTrackedPosition>();
  for (const p of params.internalPositions) {
    if (Math.abs(Number(p.contracts || 0)) > 0) {
      internalBySym.set(normSym(p.symbol), p);
    }
  }

  const exchangeBySym = new Map<string, ExchangeActualPosition>();
  for (const p of params.exchangePositions) {
    if (Math.abs(Number(p.contracts || 0)) > 0) {
      exchangeBySym.set(normSym(p.symbol), p);
    }
  }

  const openOrdersBySym = new Map<string, ExchangeActualOrder[]>();
  let totalProtectiveStops = 0;
  for (const ord of params.exchangeOpenOrders || []) {
    const sym = normSym(ord.symbol);
    if (!sym) continue;
    const arr = openOrdersBySym.get(sym) || [];
    arr.push(ord);
    openOrdersBySym.set(sym, arr);
    if (isProtectiveStopOrder(ord)) totalProtectiveStops += 1;
  }

  const allSymbols = new Set<string>([
    ...internalBySym.keys(),
    ...exchangeBySym.keys(),
    ...openOrdersBySym.keys(),
  ]);

  const pushDisc = (
    code: ReconciliationDiscrepancyCode,
    severity: DiscrepancySeverity,
    symbol: string,
    message: string,
    internalValue?: string | number | null,
    exchangeValue?: string | number | null
  ) => {
    discrepancies.push({
      id: `disc-${code}-${symbol}-${nowMs}-${discrepancies.length}`,
      code,
      severity,
      symbol,
      message,
      internalValue: internalValue ?? null,
      exchangeValue: exchangeValue ?? null,
      detectedAt: nowMs,
    });
  };

  for (const sym of allSymbols) {
    const intPos = internalBySym.get(sym);
    const exPos = exchangeBySym.get(sym);
    const symOrders = openOrdersBySym.get(sym) || [];

    if (intPos && !exPos) {
      pushDisc(
        'POSITION_MISSING_ON_EXCHANGE',
        'CRITICAL',
        sym,
        `Internal engine tracks ${intPos.side} ${intPos.contracts} cts on ${sym}, but exchange reports 0 net position.`,
        `${intPos.side} ${intPos.contracts}`,
        0
      );
      continue;
    }

    if (!intPos && exPos) {
      pushDisc(
        'UNTRACKED_EXCHANGE_POSITION',
        'CRITICAL',
        sym,
        `Exchange holds untracked ${exPos.side} ${exPos.contracts} cts @ $${exPos.entryPrice} on ${sym}.`,
        0,
        `${exPos.side} ${exPos.contracts}`
      );
    }

    if (intPos && exPos) {
      if (intPos.side !== exPos.side) {
        pushDisc(
          'SIDE_MISMATCH',
          'CRITICAL',
          sym,
          `Position side mismatch on ${sym}: internal ${intPos.side} vs exchange ${exPos.side}.`,
          intPos.side,
          exPos.side
        );
      }

      const intQty = Math.abs(Number(intPos.contracts || 0));
      const exQty = Math.abs(Number(exPos.contracts || 0));
      if (Math.abs(intQty - exQty) > 1e-6) {
        pushDisc(
          'QUANTITY_MISMATCH',
          'CRITICAL',
          sym,
          `Contract quantity mismatch on ${sym}: internal ${intQty} vs exchange ${exQty}.`,
          intQty,
          exQty
        );
      }

      if (intPos.entryPrice > 0 && exPos.entryPrice > 0) {
        const driftPct = (Math.abs(intPos.entryPrice - exPos.entryPrice) / exPos.entryPrice) * 100;
        if (driftPct > entryTolPct) {
          pushDisc(
            'ENTRY_PRICE_DRIFT',
            'WARNING',
            sym,
            `Entry price drift on ${sym} (${driftPct.toFixed(2)}% > ${entryTolPct}% tolerance).`,
            intPos.entryPrice,
            exPos.entryPrice
          );
        }
      }
    }

    // Protective stop-loss audit for every live exchange position
    if (exPos) {
      const stops = symOrders.filter((o) => isProtectiveStopOrder(o, exPos.side));
      if (stops.length === 0) {
        pushDisc(
          'MISSING_PROTECTIVE_STOP',
          'CRITICAL',
          sym,
          `Open ${exPos.side} ${exPos.contracts} cts on ${sym} has NO active exchange protective stop-loss order.`,
          intPos?.activeStopLoss ?? null,
          null
        );
      } else {
        if (stops.length > 1) {
          pushDisc(
            'COMPETING_STOP_ORDERS',
            'CRITICAL',
            sym,
            `Detected ${stops.length} competing stop-loss orders on ${sym}; duplicate stops must be cancelled.`,
            1,
            stops.length
          );
        }
        const primaryStop = stops[0];
        const stopSize = Math.abs(Number(primaryStop.unfilledSize ?? primaryStop.size ?? 0));
        const exQty = Math.abs(Number(exPos.contracts || 0));
        if (Math.abs(stopSize - exQty) > 1e-6) {
          pushDisc(
            'STOP_SIZE_MISMATCH',
            'CRITICAL',
            sym,
            `Protective stop size (${stopSize}) does not match live exchange position (${exQty}) on ${sym}.`,
            exQty,
            stopSize
          );
        }

        const liveStopPx = Number(primaryStop.stopPrice || 0);
        if (intPos && intPos.activeStopLoss > 0 && liveStopPx > 0) {
          const slDriftPct = (Math.abs(intPos.activeStopLoss - liveStopPx) / liveStopPx) * 100;
          if (slDriftPct > stopTolPct) {
            pushDisc(
              'STOP_PRICE_DRIFT',
              'WARNING',
              sym,
              `Active SL drift on ${sym}: internal $${intPos.activeStopLoss} vs exchange $${liveStopPx} (${slDriftPct.toFixed(2)}%).`,
              intPos.activeStopLoss,
              liveStopPx
            );
          }
        }
      }
    } else if (symOrders.length > 0) {
      // No open position on symbol, check for orphan reduce-only / protective stops
      const orphanReduceOnly = symOrders.filter((o) => o.reduceOnly || isProtectiveStopOrder(o));
      if (orphanReduceOnly.length > 0) {
        pushDisc(
          'ORPHAN_OPEN_ORDER',
          'WARNING',
          sym,
          `${orphanReduceOnly.length} orphan reduce-only/stop order(s) remain open on ${sym} with zero position.`,
          0,
          orphanReduceOnly.length
        );
      }
    }
  }

  const criticalCount = discrepancies.filter((d) => d.severity === 'CRITICAL').length;
  const newEntriesPaused = criticalCount > 0;
  const pauseReason = newEntriesPaused
    ? `Exchange reconciliation paused new entries: ${criticalCount} critical discrepanc${criticalCount === 1 ? 'y' : 'ies'} (${discrepancies
        .filter((d) => d.severity === 'CRITICAL')
        .map((d) => `${d.symbol}:${d.code}`)
        .join(', ')}).`
    : null;

  return {
    status: newEntriesPaused ? 'DISCREPANCY_PAUSED' : 'CLEAN',
    reconciledAt: nowMs,
    newEntriesPaused,
    pauseReason,
    discrepancies,
    internalPositionCount: internalBySym.size,
    exchangePositionCount: exchangeBySym.size,
    openOrderCount: (params.exchangeOpenOrders || []).length,
    protectiveStopCount: totalProtectiveStops,
    summary: newEntriesPaused
      ? pauseReason!
      : discrepancies.length > 0
      ? `Reconciled with ${discrepancies.length} non-critical warning(s).`
      : `Reconciled cleanly (${exchangeBySym.size} exchange pos, ${totalProtectiveStops} protective stops).`,
  };
}

// ----------------------------------------------------------------------------
// 2. DISASTER RECOVERY
// ----------------------------------------------------------------------------

export type RecoveryPhase =
  | 'COLD_BOOT'
  | 'PENDING_EXCHANGE_RECONCILIATION'
  | 'RECONCILED_READY'
  | 'RECOVERY_PAUSED_DISCREPANCY';

export interface DisasterRecoverySnapshot {
  version: number;
  savedAt: number;
  autoTradeState: {
    perpAutoMode: boolean;
    optionsAutoMode: boolean;
    autoRegimeEnabled: boolean;
    activeStrategyId: string;
    regimeTimeframe: string;
    killSwitchActive: boolean;
    tradingMode: 'PAPER' | 'LIVE';
  };
  activePositions: InternalTrackedPosition[];
  recentOrderClientIds: string[];
  activeConfigVersionId: string | null;
}

export interface DisasterRecoveryRuntimeState {
  phase: RecoveryPhase;
  bootedAt: number;
  recoveredFromDisk: boolean;
  recoveredPositionCount: number;
  recoveredAutoTradeEnabled: boolean;
  recoveredStrategyId: string;
  reconciledAt: number | null;
  executionBlockedUntilReconciled: boolean;
  duplicatePreventionIds: string[];
  lastRecoverySummary: string;
  restoredPositions: InternalTrackedPosition[];
}

export class DisasterRecoveryManager {
  private readonly filePath: string;
  private state: DisasterRecoveryRuntimeState;
  private dedupOrderIds = new Set<string>();

  constructor(dataDir: string, nowMs: number = Date.now()) {
    const dir = path.join(dataDir, 'reliability');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.filePath = path.join(dir, 'disaster_recovery_snapshot.json');
    this.state = {
      phase: 'COLD_BOOT',
      bootedAt: nowMs,
      recoveredFromDisk: false,
      recoveredPositionCount: 0,
      recoveredAutoTradeEnabled: false,
      recoveredStrategyId: 'UNIFIED_MTF_PULLBACK',
      reconciledAt: null,
      executionBlockedUntilReconciled: true,
      duplicatePreventionIds: [],
      lastRecoverySummary: 'Initialized — awaiting startup recovery load.',
      restoredPositions: [],
    };
  }

  persistSnapshot(snapshot: Omit<DisasterRecoverySnapshot, 'version' | 'savedAt'>, nowMs: number = Date.now()): DisasterRecoverySnapshot {
    for (const cid of snapshot.recentOrderClientIds || []) {
      if (cid) this.dedupOrderIds.add(cid);
    }
    const mergedClientIds = Array.from(this.dedupOrderIds).slice(-250);
    const full: DisasterRecoverySnapshot = {
      version: 1,
      savedAt: nowMs,
      autoTradeState: snapshot.autoTradeState,
      activePositions: snapshot.activePositions,
      recentOrderClientIds: mergedClientIds,
      activeConfigVersionId: snapshot.activeConfigVersionId ?? null,
    };
    try {
      const tmp = `${this.filePath}.${process.pid}.${nowMs}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(full, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch (err: any) {
      console.warn('[DisasterRecovery] Failed to persist recovery snapshot:', err?.message || err);
    }
    return full;
  }

  /**
   * Restores persisted active positions, Profit Ladder stages, initial/active SL,
   * strategy ownership, AutoTrade state, and order deduplication IDs after restart.
   * Always holds new execution in PENDING_EXCHANGE_RECONCILIATION until verified.
   */
  recoverOnStartup(
    fallbackRunnerPositions: InternalTrackedPosition[] = [],
    fallbackControl?: Partial<DisasterRecoverySnapshot['autoTradeState']>,
    nowMs: number = Date.now()
  ): DisasterRecoveryRuntimeState {
    let loaded: DisasterRecoverySnapshot | null = null;
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        if (raw.trim()) {
          loaded = JSON.parse(raw) as DisasterRecoverySnapshot;
        }
      }
    } catch {
      loaded = null;
    }

    const posMap = new Map<string, InternalTrackedPosition>();
    for (const p of loaded?.activePositions || []) {
      if (Math.abs(Number(p.contracts || 0)) > 0) {
        posMap.set(normSym(p.symbol), p);
      }
    }
    for (const p of fallbackRunnerPositions || []) {
      if (Math.abs(Number(p.contracts || 0)) > 0 && !posMap.has(normSym(p.symbol))) {
        posMap.set(normSym(p.symbol), p);
      }
    }

    for (const cid of loaded?.recentOrderClientIds || []) {
      if (cid) this.dedupOrderIds.add(cid);
    }

    const restoredPositions = Array.from(posMap.values());
    const recoveredAutoTrade = Boolean(
      loaded?.autoTradeState?.perpAutoMode ?? fallbackControl?.perpAutoMode ?? false
    );
    const recoveredStrategy = String(
      loaded?.autoTradeState?.activeStrategyId || fallbackControl?.activeStrategyId || 'UNIFIED_MTF_PULLBACK'
    );

    this.state = {
      phase: 'PENDING_EXCHANGE_RECONCILIATION',
      bootedAt: nowMs,
      recoveredFromDisk: Boolean(loaded || restoredPositions.length > 0),
      recoveredPositionCount: restoredPositions.length,
      recoveredAutoTradeEnabled: recoveredAutoTrade,
      recoveredStrategyId: recoveredStrategy,
      reconciledAt: null,
      executionBlockedUntilReconciled: true,
      duplicatePreventionIds: Array.from(this.dedupOrderIds).slice(-100),
      lastRecoverySummary: `Recovered ${restoredPositions.length} active position(s), strategy=${recoveredStrategy}, AutoTrade=${recoveredAutoTrade ? 'ON' : 'OFF'}. Execution held pending exchange reconciliation.`,
      restoredPositions,
    };

    return this.getState();
  }

  completeExchangeReconciliation(
    reconciliation: ExchangeReconciliationResult,
    nowMs: number = Date.now()
  ): DisasterRecoveryRuntimeState {
    if (reconciliation.status === 'CLEAN') {
      this.state = {
        ...this.state,
        phase: 'RECONCILED_READY',
        reconciledAt: nowMs,
        executionBlockedUntilReconciled: false,
        lastRecoverySummary: `Startup exchange reconciliation CLEAN at ${formatUtcIso(nowMs)}. Ready to resume.`,
      };
    } else {
      this.state = {
        ...this.state,
        phase: 'RECOVERY_PAUSED_DISCREPANCY',
        reconciledAt: nowMs,
        executionBlockedUntilReconciled: true,
        lastRecoverySummary:
          reconciliation.pauseReason ||
          'Exchange reconciliation detected discrepancies after restart — new entries remain paused.',
      };
    }
    return this.getState();
  }

  isDuplicateOrderDuringRecovery(clientOrderId: string): boolean {
    if (!clientOrderId) return false;
    return this.dedupOrderIds.has(clientOrderId);
  }

  registerSubmittedOrderClientId(clientOrderId: string): void {
    if (!clientOrderId) return;
    this.dedupOrderIds.add(clientOrderId);
    this.state.duplicatePreventionIds = Array.from(this.dedupOrderIds).slice(-100);
  }

  canResumeNewOrderExecution(): { allowed: boolean; reason: string | null } {
    if (this.state.executionBlockedUntilReconciled || this.state.phase !== 'RECONCILED_READY') {
      return {
        allowed: false,
        reason: `Disaster recovery gate active (${this.state.phase}): ${this.state.lastRecoverySummary}`,
      };
    }
    return { allowed: true, reason: null };
  }

  getState(): DisasterRecoveryRuntimeState {
    return {
      ...this.state,
      duplicatePreventionIds: [...this.state.duplicatePreventionIds],
      restoredPositions: this.state.restoredPositions.map((p) => ({ ...p })),
    };
  }
}

// ----------------------------------------------------------------------------
// 3. EXECUTION WATCHDOG
// ----------------------------------------------------------------------------

export type WatchdogHealthLevel = 'HEALTHY' | 'DEGRADED' | 'CRITICAL';

export interface WatchdogAlert {
  id: string;
  code:
    | 'ENGINE_STALLED'
    | 'SLOW_PROCESSING_DELAY'
    | 'MARKET_DATA_STALE'
    | 'HIGH_API_LATENCY'
    | 'API_CONNECTIVITY_FAILURE'
    | 'STOP_SYNC_UNVERIFIED'
    | 'POSITION_UPDATE_STALE'
    | 'RECONCILIATION_DISCREPANCY';
  severity: 'CRITICAL' | 'WARNING' | 'INFO';
  message: string;
  triggeredAt: number;
}

export interface WatchdogSnapshot {
  health: WatchdogHealthLevel;
  evaluatedAt: number;
  engineHeartbeatAgeMs: number;
  lastCycleDurationMs: number;
  marketDataAgeMs: number;
  marketDataConnected: boolean;
  avgApiLatencyMs: number;
  p95ApiLatencyMs: number;
  consecutiveApiErrors: number;
  positionUpdateAgeMs: number;
  stopSyncSummary: {
    synced: number;
    retrying: number;
    failed: number;
    unverified: number;
  };
  alerts: WatchdogAlert[];
  entriesRecommendedPaused: boolean;
}

export interface WatchdogThresholds {
  maxEngineHeartbeatAgeMs: number;
  maxCycleDurationMs: number;
  maxMarketDataAgeMs: number;
  maxApiLatencyMs: number;
  maxConsecutiveApiErrors: number;
  maxPositionUpdateAgeMs: number;
}

const DEFAULT_WATCHDOG_THRESHOLDS: WatchdogThresholds = {
  maxEngineHeartbeatAgeMs: 30_000,
  maxCycleDurationMs: 8_000,
  maxMarketDataAgeMs: 15_000,
  maxApiLatencyMs: 2_500,
  maxConsecutiveApiErrors: 3,
  maxPositionUpdateAgeMs: 30_000,
};

export class ExecutionWatchdogMonitor {
  private readonly thresholds: WatchdogThresholds;
  private lastTickAt: number;
  private lastCycleDurationMs = 0;
  private lastMarketDataAt: number;
  private marketDataConnected = true;
  private lastPositionUpdateAt: number;
  private apiLatencySamples: number[] = [];
  private consecutiveApiErrors = 0;
  private stopSyncSummary = { synced: 0, retrying: 0, failed: 0, unverified: 0 };
  private reconciliationPaused = false;
  private reconciliationReason: string | null = null;
  private lastAlertHistory: WatchdogAlert[] = [];

  constructor(thresholds?: Partial<WatchdogThresholds>, nowMs: number = Date.now()) {
    this.thresholds = { ...DEFAULT_WATCHDOG_THRESHOLDS, ...(thresholds || {}) };
    this.lastTickAt = nowMs;
    this.lastMarketDataAt = nowMs;
    this.lastPositionUpdateAt = nowMs;
  }

  recordEngineTick(cycleDurationMs: number, nowMs: number = Date.now()): void {
    this.lastTickAt = nowMs;
    this.lastCycleDurationMs = Math.max(0, Math.round(cycleDurationMs));
  }

  recordMarketDataHeartbeat(connected: boolean, nowMs: number = Date.now()): void {
    this.marketDataConnected = connected;
    if (connected) {
      this.lastMarketDataAt = nowMs;
    }
  }

  recordApiCall(latencyMs: number, ok: boolean): void {
    if (Number.isFinite(latencyMs) && latencyMs >= 0) {
      this.apiLatencySamples.push(Math.round(latencyMs));
      if (this.apiLatencySamples.length > 50) {
        this.apiLatencySamples.shift();
      }
    }
    if (ok) {
      this.consecutiveApiErrors = 0;
    } else {
      this.consecutiveApiErrors += 1;
    }
  }

  recordPositionUpdate(nowMs: number = Date.now()): void {
    this.lastPositionUpdateAt = nowMs;
  }

  recordStopSyncStatus(summary: { synced: number; retrying: number; failed: number; unverified: number }): void {
    this.stopSyncSummary = { ...summary };
  }

  recordReconciliationStatus(paused: boolean, reason: string | null): void {
    this.reconciliationPaused = paused;
    this.reconciliationReason = reason;
  }

  evaluate(nowMs: number = Date.now()): WatchdogSnapshot {
    const alerts: WatchdogAlert[] = [];
    const engineAge = Math.max(0, nowMs - this.lastTickAt);
    const mdAge = Math.max(0, nowMs - this.lastMarketDataAt);
    const posAge = Math.max(0, nowMs - this.lastPositionUpdateAt);

    const sortedLat = [...this.apiLatencySamples].sort((a, b) => a - b);
    const avgApiLatencyMs =
      sortedLat.length > 0 ? Math.round(sortedLat.reduce((s, v) => s + v, 0) / sortedLat.length) : 0;
    const p95ApiLatencyMs =
      sortedLat.length > 0 ? sortedLat[Math.min(sortedLat.length - 1, Math.floor(sortedLat.length * 0.95))] : 0;

    if (engineAge > this.thresholds.maxEngineHeartbeatAgeMs) {
      alerts.push({
        id: `wd-stall-${nowMs}`,
        code: 'ENGINE_STALLED',
        severity: 'CRITICAL',
        message: `Execution engine heartbeat stale (${Math.round(engineAge / 1000)}s > ${Math.round(
          this.thresholds.maxEngineHeartbeatAgeMs / 1000
        )}s).`,
        triggeredAt: nowMs,
      });
    }

    if (this.lastCycleDurationMs > this.thresholds.maxCycleDurationMs) {
      alerts.push({
        id: `wd-slow-${nowMs}`,
        code: 'SLOW_PROCESSING_DELAY',
        severity: 'WARNING',
        message: `Worker cycle delay elevated (${this.lastCycleDurationMs}ms > ${this.thresholds.maxCycleDurationMs}ms).`,
        triggeredAt: nowMs,
      });
    }

    if (!this.marketDataConnected || mdAge > this.thresholds.maxMarketDataAgeMs) {
      alerts.push({
        id: `wd-md-${nowMs}`,
        code: 'MARKET_DATA_STALE',
        severity: 'CRITICAL',
        message: !this.marketDataConnected
          ? 'Market data feed disconnected — new entries paused.'
          : `Market data feed stale (${Math.round(mdAge / 1000)}s > ${Math.round(
              this.thresholds.maxMarketDataAgeMs / 1000
            )}s).`,
        triggeredAt: nowMs,
      });
    }

    if (this.consecutiveApiErrors >= this.thresholds.maxConsecutiveApiErrors) {
      alerts.push({
        id: `wd-apierr-${nowMs}`,
        code: 'API_CONNECTIVITY_FAILURE',
        severity: 'CRITICAL',
        message: `Exchange API reported ${this.consecutiveApiErrors} consecutive failures.`,
        triggeredAt: nowMs,
      });
    } else if (p95ApiLatencyMs > this.thresholds.maxApiLatencyMs) {
      alerts.push({
        id: `wd-lat-${nowMs}`,
        code: 'HIGH_API_LATENCY',
        severity: 'INFO',
        message: `Exchange API p95 latency informational (${p95ApiLatencyMs}ms > ${this.thresholds.maxApiLatencyMs}ms).`,
        triggeredAt: nowMs,
      });
    }

    if (this.stopSyncSummary.failed > 0 || this.stopSyncSummary.unverified > 0) {
      alerts.push({
        id: `wd-sl-${nowMs}`,
        code: 'STOP_SYNC_UNVERIFIED',
        severity: 'CRITICAL',
        message: `Protective stop synchronization unverified (failed=${this.stopSyncSummary.failed}, unverified=${this.stopSyncSummary.unverified}).`,
        triggeredAt: nowMs,
      });
    }

    if (posAge > this.thresholds.maxPositionUpdateAgeMs) {
      alerts.push({
        id: `wd-pos-${nowMs}`,
        code: 'POSITION_UPDATE_STALE',
        severity: 'WARNING',
        message: `Position feed update delayed (${Math.round(posAge / 1000)}s).`,
        triggeredAt: nowMs,
      });
    }

    if (this.reconciliationPaused) {
      alerts.push({
        id: `wd-rec-${nowMs}`,
        code: 'RECONCILIATION_DISCREPANCY',
        severity: 'CRITICAL',
        message: this.reconciliationReason || 'Exchange reconciliation discrepancy active.',
        triggeredAt: nowMs,
      });
    }

    const hasCritical = alerts.some((a) => a.severity === 'CRITICAL');
    const hasWarning = alerts.some((a) => a.severity === 'WARNING');
    const health: WatchdogHealthLevel = hasCritical ? 'CRITICAL' : hasWarning ? 'DEGRADED' : 'HEALTHY';

    if (alerts.length > 0) {
      this.lastAlertHistory = [...alerts, ...this.lastAlertHistory].slice(0, 50);
    }

    return {
      health,
      evaluatedAt: nowMs,
      engineHeartbeatAgeMs: engineAge,
      lastCycleDurationMs: this.lastCycleDurationMs,
      marketDataAgeMs: mdAge,
      marketDataConnected: this.marketDataConnected,
      avgApiLatencyMs,
      p95ApiLatencyMs,
      consecutiveApiErrors: this.consecutiveApiErrors,
      positionUpdateAgeMs: posAge,
      stopSyncSummary: { ...this.stopSyncSummary },
      alerts,
      entriesRecommendedPaused: hasCritical,
    };
  }

  getAlertHistory(): WatchdogAlert[] {
    return [...this.lastAlertHistory];
  }
}

// ----------------------------------------------------------------------------
// 4. EMERGENCY PROTECTION FAIL-SAFE POLICY
// ----------------------------------------------------------------------------

export type EmergencyFailureType =
  | 'MISSING_STOP'
  | 'REJECTED_STOP'
  | 'EXCHANGE_DISCONNECTED'
  | 'POSITION_MISMATCH';

/**
 * Explicit policy controlling whether emergency protection may ever auto-close
 * existing positions. Defaults strictly to 'NEVER' (pause new entries + repair
 * protective stops only; NEVER auto-close existing positions without explicit policy).
 */
export type EmergencyAutoClosePolicy = 'NEVER' | 'EXPLICIT_CLOSE_UNPROTECTED_AFTER_RETRIES';

export interface EmergencyProtectionConfig {
  autoClosePolicy: EmergencyAutoClosePolicy;
  maxStopRepairRetries: number;
  pauseNewEntriesOnUnverifiedProtection: boolean;
  updatedAt: number;
  updatedBy: string;
}

export interface EmergencyProtectionAction {
  failureType: EmergencyFailureType;
  symbol: string;
  pauseNewEntries: boolean;
  attemptStopRepair: boolean;
  reconcileBeforeResume: boolean;
  allowAutoClosePosition: boolean;
  alertSeverity: 'CRITICAL';
  procedureSteps: string[];
  reason: string;
}

export const DEFAULT_EMERGENCY_PROTECTION_CONFIG: EmergencyProtectionConfig = {
  autoClosePolicy: 'NEVER',
  maxStopRepairRetries: 3,
  pauseNewEntriesOnUnverifiedProtection: true,
  updatedAt: Date.now(),
  updatedBy: 'system-default',
};

export function evaluateEmergencyProtectionPolicy(params: {
  failureType: EmergencyFailureType;
  symbol: string;
  retriesExhausted?: boolean;
  config?: Partial<EmergencyProtectionConfig>;
}): EmergencyProtectionAction {
  const cfg: EmergencyProtectionConfig = {
    ...DEFAULT_EMERGENCY_PROTECTION_CONFIG,
    ...(params.config || {}),
  };
  const sym = normSym(params.symbol || 'ALL');
  const retriesExhausted = Boolean(params.retriesExhausted);

  // NEVER auto-close unless explicit policy is configured AND protection retries are exhausted on an unprotected position
  const explicitAutoCloseAuthorized =
    cfg.autoClosePolicy === 'EXPLICIT_CLOSE_UNPROTECTED_AFTER_RETRIES' &&
    retriesExhausted &&
    (params.failureType === 'MISSING_STOP' || params.failureType === 'REJECTED_STOP');

  switch (params.failureType) {
    case 'MISSING_STOP':
      return {
        failureType: 'MISSING_STOP',
        symbol: sym,
        pauseNewEntries: true,
        attemptStopRepair: !retriesExhausted,
        reconcileBeforeResume: true,
        allowAutoClosePosition: explicitAutoCloseAuthorized,
        alertSeverity: 'CRITICAL',
        procedureSteps: [
          '1. Immediately pause all new automated entries.',
          `2. Attempt Place-Before-Cancel protective stop placement on ${sym} (up to ${cfg.maxStopRepairRetries} retries).`,
          '3. Verify active reduce-only stop order on Delta Exchange /v2/orders.',
          explicitAutoCloseAuthorized
            ? '4. Explicit policy EXPLICIT_CLOSE_UNPROTECTED_AFTER_RETRIES active after retry exhaustion: authorized protective close.'
            : '4. Auto-close policy is NEVER: keep existing position open, keep entries paused, alert operator immediately.',
        ],
        reason: explicitAutoCloseAuthorized
          ? `Missing stop on ${sym} after retry exhaustion; explicit emergency auto-close policy authorized.`
          : `Missing protective stop on ${sym}: new entries paused and stop repair triggered (existing position NOT auto-closed).`,
      };

    case 'REJECTED_STOP':
      return {
        failureType: 'REJECTED_STOP',
        symbol: sym,
        pauseNewEntries: true,
        attemptStopRepair: !retriesExhausted,
        reconcileBeforeResume: true,
        allowAutoClosePosition: explicitAutoCloseAuthorized,
        alertSeverity: 'CRITICAL',
        procedureSteps: [
          '1. Immediately pause all new automated entries.',
          `2. Re-snap stop price to protective tick boundary and retry placement on ${sym}.`,
          '3. Preserve any existing confirmed exchange stop order (never cancel before replacement confirms).',
          explicitAutoCloseAuthorized
            ? '4. Explicit policy authorized close after all stop retries rejected.'
            : '4. Auto-close policy is NEVER: retain existing position and escalate critical alert to operator.',
        ],
        reason: `Stop order rejected on ${sym}: new entries paused; preserving existing protection without unauthorized close.`,
      };

    case 'EXCHANGE_DISCONNECTED':
      return {
        failureType: 'EXCHANGE_DISCONNECTED',
        symbol: sym,
        pauseNewEntries: true,
        attemptStopRepair: false,
        reconcileBeforeResume: true,
        allowAutoClosePosition: false, // NEVER auto-close blindly during disconnect
        alertSeverity: 'CRITICAL',
        procedureSteps: [
          '1. Immediately pause all new automated entries.',
          '2. Never report SYNCED while exchange connectivity is down.',
          '3. Hold existing positions untouched (do NOT blind-close during outage).',
          '4. Run full exchange reconciliation automatically upon reconnect before resuming.',
        ],
        reason: 'Exchange disconnected: new entries paused; full reconciliation required on reconnect.',
      };

    case 'POSITION_MISMATCH':
      return {
        failureType: 'POSITION_MISMATCH',
        symbol: sym,
        pauseNewEntries: true,
        attemptStopRepair: true,
        reconcileBeforeResume: true,
        allowAutoClosePosition: false, // NEVER auto-close on mismatch without explicit manual review
        alertSeverity: 'CRITICAL',
        procedureSteps: [
          '1. Immediately pause all new automated entries.',
          `2. Reconcile internal quantity and ownership on ${sym} to live exchange net position.`,
          `3. Resync protective stop order quantity to match actual exchange contracts on ${sym}.`,
          '4. Keep existing position open (no unauthorized close) until discrepancy clears.',
        ],
        reason: `Position mismatch detected on ${sym}: new entries paused and protective stop resync queued.`,
      };
  }
}

// ----------------------------------------------------------------------------
// 5. MARKET DATA VALIDATION (PRE-ENTRY HARD GATE -> NO TRADE ON INVALID/STALE)
// ----------------------------------------------------------------------------

export interface MarketCandleSample {
  time: number; // unix sec or ms
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface MarketDataValidationInput {
  symbol: string;
  timeframeSec: number; // e.g. 300 for 5m, 900 for 15m
  candles: MarketCandleSample[];
  markPrice: number;
  bestBid?: number;
  bestAsk?: number;
  volume24hUsd?: number;
  lastTickTimestampMs: number;
  nowMs?: number;
  providerAvailable?: boolean;
  secondaryReferencePrice?: number;
  sourceLabel?: string;
  minCandlesRequired?: number;
  maxTickAgeMs?: number;
  maxCandleStalenessMultiplier?: number; // default 2.5x bar interval
  maxAllowedMissingBars?: number; // default 1
  maxSingleBarJumpPct?: number; // default 4.5%
  maxMarkDeviationFromClosePct?: number; // default 1.5%
  maxSpreadPct?: number; // default 0.04% (0.04)
  minVolume24hUsd?: number; // default $500,000
}

export interface MarketDataViolation {
  code:
    | 'STALE_TICK'
    | 'FUTURE_TIMESTAMP'
    | 'INSUFFICIENT_CANDLES'
    | 'MALFORMED_CANDLE'
    | 'NON_MONOTONIC_TIMESTAMPS'
    | 'MISSING_CANDLE_GAPS'
    | 'STALE_CANDLE_FEED'
    | 'ABNORMAL_PRICE_JUMP'
    | 'MARK_CLOSE_DEVIATION'
    | 'INVALID_QUOTE_BOOK'
    | 'SPREAD_TOO_WIDE'
    | 'LOW_LIQUIDITY'
    | 'MISSING_CRITICAL_DATA'
    | 'PROVIDER_UNAVAILABLE'
    | 'FEED_CONSISTENCY_MISMATCH';
  message: string;
}

export interface MarketDataConfidenceChecks {
  sourceReliability: boolean;
  timestampFreshness: boolean;
  missingData: boolean;
  candleCompleteness: boolean;
  spreadValidity: boolean;
  feedConsistency: boolean;
  abnormalPriceJumps: boolean;
  providerAvailability: boolean;
}

export interface MarketDataValidationResult {
  valid: boolean;
  verdict: 'ALLOW' | 'NO_TRADE';
  symbol: string;
  checkedAt: number;
  tickAgeMs: number;
  spreadPct: number | null;
  missingBarGaps: number;
  maxObservedBarJumpPct: number;
  confidenceScore: number;
  confidenceLevel: 'HIGH' | 'MEDIUM' | 'LOW' | 'INVALID';
  checks: MarketDataConfidenceChecks;
  violations: MarketDataViolation[];
  summary: string;
}

function toMs(ts: number): number {
  if (!Number.isFinite(ts) || ts <= 0) return 0;
  return ts < 1e12 ? Math.floor(ts * 1000) : Math.floor(ts);
}

/**
 * Validates timestamps, candle completeness, gaps, abnormal price jumps, spread,
 * and liquidity prior to ANY entry. Invalid or stale data strictly returns NO_TRADE.
 */
export function validateMarketDataPreEntry(input: MarketDataValidationInput): MarketDataValidationResult {
  const nowMs = input.nowMs ?? Date.now();
  const sym = normSym(input.symbol);
  const violations: MarketDataViolation[] = [];

  const minCandles = input.minCandlesRequired ?? 20;
  const maxTickAgeMs = input.maxTickAgeMs ?? 15_000;
  const tfMs = Math.max(60_000, Number(input.timeframeSec || 300) * 1000);
  const maxCandleAgeMs = tfMs * (input.maxCandleStalenessMultiplier ?? 2.5);
  const maxAllowedGaps = input.maxAllowedMissingBars ?? 1;
  const maxJumpPct = input.maxSingleBarJumpPct ?? 4.5;
  const maxMarkDevPct = input.maxMarkDeviationFromClosePct ?? 1.5;
  const maxSpreadPct = input.maxSpreadPct ?? 0.04;
  const minVol24h = input.minVolume24hUsd ?? 500_000;

  // 0. Provider availability check
  const providerAvailable = input.providerAvailable !== false;
  if (!providerAvailable) {
    violations.push({
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Market data provider unavailable — new entries paused (no fallback fabrication).',
    });
  }

  // 1. Tick timestamp freshness & future-skew check
  const tickMs = toMs(input.lastTickTimestampMs);
  const tickAgeMs = tickMs > 0 ? nowMs - tickMs : Number.POSITIVE_INFINITY;
  if (tickMs <= 0 || tickAgeMs > maxTickAgeMs) {
    violations.push({
      code: 'STALE_TICK',
      message: `Market tick stale (${Number.isFinite(tickAgeMs) ? Math.round(tickAgeMs / 1000) + 's' : 'missing'} > ${Math.round(
        maxTickAgeMs / 1000
      )}s limit).`,
    });
  } else if (tickAgeMs < -5_000) {
    violations.push({
      code: 'FUTURE_TIMESTAMP',
      message: `Market tick timestamp is ${Math.abs(Math.round(tickAgeMs / 1000))}s in the future.`,
    });
  }

  // 2. Candle completeness, ordering, gap detection, and abnormal price jumps
  const candles = Array.isArray(input.candles) ? input.candles : [];
  let missingBarGaps = 0;
  let maxObservedBarJumpPct = 0;
  let malformedCount = 0;
  let nonMonotonic = false;

  if (candles.length < minCandles) {
    violations.push({
      code: 'INSUFFICIENT_CANDLES',
      message: `Insufficient candles (${candles.length} < ${minCandles} required).`,
    });
  } else {
    let prevMs = 0;
    let prevClose = 0;

    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const cMs = toMs(c.time);
      const validOhlc =
        cMs > 0 &&
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close) &&
        c.open > 0 &&
        c.high > 0 &&
        c.low > 0 &&
        c.close > 0 &&
        c.high >= Math.max(c.open, c.close) &&
        c.low <= Math.min(c.open, c.close);

      if (!validOhlc) {
        malformedCount += 1;
        continue;
      }

      if (prevMs > 0) {
        const deltaMs = cMs - prevMs;
        if (deltaMs <= 0) {
          nonMonotonic = true;
        } else if (deltaMs > tfMs * 1.5) {
          const skipped = Math.max(1, Math.round(deltaMs / tfMs) - 1);
          missingBarGaps += skipped;
        }
      }

      if (prevClose > 0) {
        const jumpPct = (Math.abs(c.close - prevClose) / prevClose) * 100;
        if (jumpPct > maxObservedBarJumpPct) {
          maxObservedBarJumpPct = +jumpPct.toFixed(3);
        }
      }

      prevMs = cMs;
      prevClose = c.close;
    }

    if (malformedCount > 0) {
      violations.push({
        code: 'MALFORMED_CANDLE',
        message: `Detected ${malformedCount} malformed or incomplete OHLC candle(s).`,
      });
    }
    if (nonMonotonic) {
      violations.push({
        code: 'NON_MONOTONIC_TIMESTAMPS',
        message: 'Candle timestamps are duplicate or out of chronological order.',
      });
    }
    if (missingBarGaps > maxAllowedGaps) {
      violations.push({
        code: 'MISSING_CANDLE_GAPS',
        message: `Detected ${missingBarGaps} missing candle gap(s) (> ${maxAllowedGaps} allowed).`,
      });
    }

    const latestMs = toMs(candles[candles.length - 1]?.time || 0);
    if (latestMs > 0 && nowMs - latestMs > maxCandleAgeMs) {
      violations.push({
        code: 'STALE_CANDLE_FEED',
        message: `Latest candle is stale (${Math.round((nowMs - latestMs) / 1000)}s old > ${Math.round(
          maxCandleAgeMs / 1000
        )}s).`,
      });
    }

    if (maxObservedBarJumpPct > maxJumpPct) {
      violations.push({
        code: 'ABNORMAL_PRICE_JUMP',
        message: `Abnormal single-bar price jump (${maxObservedBarJumpPct.toFixed(2)}% > ${maxJumpPct}% cap).`,
      });
    }

    const lastClose = Number(candles[candles.length - 1]?.close || 0);
    if (lastClose > 0 && input.markPrice > 0) {
      const markDevPct = (Math.abs(input.markPrice - lastClose) / lastClose) * 100;
      if (markDevPct > maxMarkDevPct) {
        violations.push({
          code: 'MARK_CLOSE_DEVIATION',
          message: `Mark price deviates ${markDevPct.toFixed(2)}% from latest candle close (> ${maxMarkDevPct}% limit).`,
        });
      }
    }
  }

  // Secondary cross-feed consistency check
  if (
    typeof input.secondaryReferencePrice === 'number' &&
    Number.isFinite(input.secondaryReferencePrice) &&
    input.secondaryReferencePrice > 0 &&
    Number.isFinite(input.markPrice) &&
    input.markPrice > 0
  ) {
    const crossDevPct = (Math.abs(input.markPrice - input.secondaryReferencePrice) / input.secondaryReferencePrice) * 100;
    if (crossDevPct > maxMarkDevPct) {
      violations.push({
        code: 'FEED_CONSISTENCY_MISMATCH',
        message: `Primary mark deviates ${crossDevPct.toFixed(2)}% from secondary reference feed.`,
      });
    }
  }

  // 3. Order-book spread check (never treat missing/NaN mark or quote as 0)
  let spreadPct: number | null = null;
  if (!Number.isFinite(input.markPrice) || input.markPrice <= 0) {
    violations.push({
      code: 'INVALID_QUOTE_BOOK',
      message: 'Mark price is missing or non-positive.',
    });
  } else if (input.bestBid !== undefined || input.bestAsk !== undefined) {
    const bid = Number(input.bestBid ?? NaN);
    const ask = Number(input.bestAsk ?? NaN);
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0 || ask < bid) {
      violations.push({
        code: 'INVALID_QUOTE_BOOK',
        message: `Invalid bid/ask quote book (bid=${bid}, ask=${ask}).`,
      });
    } else {
      const mid = (bid + ask) / 2;
      spreadPct = +(((ask - bid) / mid) * 100).toFixed(4);
      if (spreadPct > maxSpreadPct) {
        violations.push({
          code: 'SPREAD_TOO_WIDE',
          message: `Live bid-ask spread ${spreadPct.toFixed(4)}% exceeds ${maxSpreadPct}% guard.`,
        });
      }
    }
  }

  // 4. Liquidity check
  if (input.volume24hUsd !== undefined && Number.isFinite(input.volume24hUsd) && input.volume24hUsd < minVol24h) {
    violations.push({
      code: 'LOW_LIQUIDITY',
      message: `24h volume ($${Math.round(input.volume24hUsd).toLocaleString()}) below minimum liquidity floor ($${minVol24h.toLocaleString()}).`,
    });
  }

  const codes = new Set(violations.map((v) => v.code));
  const checks: MarketDataConfidenceChecks = {
    sourceReliability: !codes.has('LOW_LIQUIDITY') && !codes.has('INVALID_QUOTE_BOOK'),
    timestampFreshness: !codes.has('STALE_TICK') && !codes.has('FUTURE_TIMESTAMP') && !codes.has('STALE_CANDLE_FEED'),
    missingData:
      Number.isFinite(input.markPrice) &&
      input.markPrice > 0 &&
      candles.length > 0 &&
      !codes.has('MISSING_CRITICAL_DATA') &&
      !codes.has('MALFORMED_CANDLE'),
    candleCompleteness: !codes.has('INSUFFICIENT_CANDLES') && !codes.has('MISSING_CANDLE_GAPS') && !codes.has('NON_MONOTONIC_TIMESTAMPS'),
    spreadValidity: !codes.has('SPREAD_TOO_WIDE') && !codes.has('INVALID_QUOTE_BOOK'),
    feedConsistency: !codes.has('MARK_CLOSE_DEVIATION') && !codes.has('FEED_CONSISTENCY_MISMATCH'),
    abnormalPriceJumps: !codes.has('ABNORMAL_PRICE_JUMP'),
    providerAvailability: providerAvailable,
  };

  let confidenceScore = 100;
  for (const ok of Object.values(checks)) {
    if (!ok) confidenceScore -= 18;
  }
  confidenceScore = Math.max(0, Math.min(100, confidenceScore - Math.max(0, violations.length - 1) * 5));
  const valid = violations.length === 0;
  const confidenceLevel: MarketDataValidationResult['confidenceLevel'] = !valid
    ? 'INVALID'
    : confidenceScore >= 85
    ? 'HIGH'
    : confidenceScore >= 65
    ? 'MEDIUM'
    : 'LOW';

  return {
    valid,
    verdict: valid ? 'ALLOW' : 'NO_TRADE',
    symbol: sym,
    checkedAt: nowMs,
    tickAgeMs: Number.isFinite(tickAgeMs) ? Math.max(0, Math.round(tickAgeMs)) : -1,
    spreadPct,
    missingBarGaps,
    maxObservedBarJumpPct,
    confidenceScore,
    confidenceLevel,
    checks,
    violations,
    summary: valid
      ? `${sym} market data validated (confidence ${confidenceScore}/100, tick ${Math.max(0, Math.round(tickAgeMs))}ms, spread ${spreadPct !== null ? spreadPct.toFixed(4) + '%' : 'N/A'}).`
      : `NO TRADE on ${sym}: ${violations.map((v) => v.code).join(', ')}`,
  };
}

// ----------------------------------------------------------------------------
// 6. AUDITABLE TRADE JOURNAL (APPEND-ONLY JSONL)
// ----------------------------------------------------------------------------

export type TradeJournalEventType =
  | 'SIGNAL'
  | 'ORDER_SUBMITTED'
  | 'FILL'
  | 'STOP_UPDATE'
  | 'PROFIT_LADDER_TRANSITION'
  | 'FEE_ACCRUAL'
  | 'FUNDING_COST'
  | 'SLIPPAGE_RECORD'
  | 'EXIT_CLOSED'
  | 'RECONCILIATION_EVENT'
  | 'EMERGENCY_ACTION'
  | 'CONFIG_CHANGE';

export interface TradeJournalEntry {
  journalId: string;
  seq: number;
  timestampMs: number;
  timestampUtc: string;
  timestampIst: string;
  eventType: TradeJournalEventType;
  symbol: string;
  strategyId: string;
  side?: 'LONG' | 'SHORT' | 'NEUTRAL';
  mode: 'PAPER' | 'LIVE';
  configVersionId?: string | null;
  signalId?: string | null;
  orderId?: string | null;
  clientOrderId?: string | null;
  price?: number | null;
  contracts?: number | null;
  initialStopLoss?: number | null;
  activeStopLoss?: number | null;
  ladderStage?: string | null;
  feeUsd?: number;
  fundingUsd?: number;
  slippageUsd?: number;
  netPnlUsd?: number | null;
  rMultiple?: number | null;
  mfeR?: number | null;
  maeR?: number | null;
  holdingMinutes?: number | null;
  exitReason?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
}

export class TradeJournalStore {
  private readonly filePath: string;
  private entries: TradeJournalEntry[] = [];
  private nextSeq = 1;

  constructor(dataDir: string) {
    const dir = path.join(dataDir, 'reliability');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.filePath = path.join(dir, 'trade_journal.jsonl');
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const lines = raw.split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as TradeJournalEntry;
          if (parsed && parsed.journalId) {
            this.entries.push(parsed);
            if (parsed.seq >= this.nextSeq) {
              this.nextSeq = parsed.seq + 1;
            }
          }
        } catch {
          // Skip malformed partial lines
        }
      }
      if (this.entries.length > 5000) {
        this.entries = this.entries.slice(-5000);
      }
    } catch {
      // Ignore read errors
    }
  }

  record(
    input: Omit<TradeJournalEntry, 'journalId' | 'seq' | 'timestampMs' | 'timestampUtc' | 'timestampIst'> & {
      timestampMs?: number;
    }
  ): TradeJournalEntry {
    const ts = input.timestampMs ?? Date.now();
    const seq = this.nextSeq++;
    const entry: TradeJournalEntry = {
      ...input,
      journalId: `JRN-${ts}-${seq}`,
      seq,
      timestampMs: ts,
      timestampUtc: formatUtcIso(ts),
      timestampIst: formatIstIso(ts),
      symbol: normSym(input.symbol || 'SYSTEM'),
      strategyId: String(input.strategyId || 'SYSTEM'),
      feeUsd: Number.isFinite(input.feeUsd) ? Number(input.feeUsd) : 0,
      fundingUsd: Number.isFinite(input.fundingUsd) ? Number(input.fundingUsd) : 0,
      slippageUsd: Number.isFinite(input.slippageUsd) ? Number(input.slippageUsd) : 0,
    };

    this.entries.push(entry);
    if (this.entries.length > 5000) {
      this.entries.shift();
    }

    try {
      fs.appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, 'utf8');
    } catch (err: any) {
      console.warn('[TradeJournal] Failed to append entry:', err?.message || err);
    }

    return entry;
  }

  query(filters?: {
    symbol?: string;
    strategyId?: string;
    eventType?: TradeJournalEventType | 'ALL';
    mode?: 'PAPER' | 'LIVE' | 'ALL';
    limit?: number;
  }): { total: number; entries: TradeJournalEntry[] } {
    const symFilter = filters?.symbol && filters.symbol !== 'ALL' ? normSym(filters.symbol) : null;
    const stratFilter =
      filters?.strategyId && filters.strategyId !== 'ALL' ? String(filters.strategyId).trim().toUpperCase() : null;
    const typeFilter = filters?.eventType && filters.eventType !== 'ALL' ? filters.eventType : null;
    const modeFilter = filters?.mode && filters.mode !== 'ALL' ? filters.mode : null;
    const limit = Math.max(1, Math.min(1000, Number(filters?.limit || 200)));

    const matched = this.entries.filter((e) => {
      if (symFilter && normSym(e.symbol) !== symFilter) return false;
      if (stratFilter && e.strategyId.toUpperCase() !== stratFilter) return false;
      if (typeFilter && e.eventType !== typeFilter) return false;
      if (modeFilter && e.mode !== modeFilter) return false;
      return true;
    });

    return {
      total: matched.length,
      entries: matched.slice(-limit).reverse(),
    };
  }

  exportCsv(limit = 2000): string {
    const rows = this.entries.slice(-limit).map((e) => ({
      seq: e.seq,
      journalId: e.journalId,
      timestampUtc: e.timestampUtc,
      timestampIst: e.timestampIst,
      eventType: e.eventType,
      mode: e.mode,
      symbol: e.symbol,
      strategyId: e.strategyId,
      side: e.side || '',
      configVersionId: e.configVersionId || '',
      signalId: e.signalId || '',
      orderId: e.orderId || '',
      price: e.price ?? '',
      contracts: e.contracts ?? '',
      initialStopLoss: e.initialStopLoss ?? '',
      activeStopLoss: e.activeStopLoss ?? '',
      ladderStage: e.ladderStage || '',
      feeUsd: e.feeUsd ?? 0,
      fundingUsd: e.fundingUsd ?? 0,
      slippageUsd: e.slippageUsd ?? 0,
      netPnlUsd: e.netPnlUsd ?? '',
      rMultiple: e.rMultiple ?? '',
      mfeR: e.mfeR ?? '',
      maeR: e.maeR ?? '',
      holdingMinutes: e.holdingMinutes ?? '',
      exitReason: e.exitReason || '',
      summary: e.summary,
    }));

    return rowsToCsv(rows, [
      'seq',
      'journalId',
      'timestampUtc',
      'timestampIst',
      'eventType',
      'mode',
      'symbol',
      'strategyId',
      'side',
      'configVersionId',
      'signalId',
      'orderId',
      'price',
      'contracts',
      'initialStopLoss',
      'activeStopLoss',
      'ladderStage',
      'feeUsd',
      'fundingUsd',
      'slippageUsd',
      'netPnlUsd',
      'rMultiple',
      'mfeR',
      'maeR',
      'holdingMinutes',
      'exitReason',
      'summary',
    ]);
  }
}

// ----------------------------------------------------------------------------
// 7. STRATEGY ANALYTICS DASHBOARD COMPUTATION
// ----------------------------------------------------------------------------

export interface StrategyPerformanceRow {
  strategyKey: string;
  strategyLabel: string;
  trades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  grossPnlUsd: number;
  netPnlUsd: number;
  totalFeesUsd: number;
  totalFundingUsd: number;
  totalSlippageUsd: number;
  expectancyUsd: number;
  profitFactor: number;
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  averageR: number;
  avgWinnerUsd: number;
  avgLoserUsd: number;
  avgMfeR: number;
  avgMaeR: number;
  avgHoldingMinutes: number;
  maxConsecutiveLosses: number;
}

export interface StrategyAnalyticsDashboard {
  generatedAt: number;
  startingEquityUsd: number;
  combined: StrategyPerformanceRow;
  byStrategy: StrategyPerformanceRow[];
}

export interface AnalyticsTradeInput {
  id?: string;
  strategyId?: string;
  strategyMode?: string;
  reason?: string;
  symbol?: string;
  netPnlUsd: number;
  grossPnlUsd?: number;
  feeUsd?: number;
  fundingUsd?: number;
  slippageUsd?: number;
  rMultiple?: number | null;
  mfeR?: number | null;
  maeR?: number | null;
  holdingMinutes?: number | null;
  closedAt?: number;
}

function normalizeStrategyBucket(t: AnalyticsTradeInput): { key: string; label: string } {
  const raw = `${t.strategyId || ''} ${t.strategyMode || ''} ${t.reason || ''}`.toUpperCase();
  if (raw.includes('SMC') || raw.includes('FVG')) {
    return { key: 'SMC_FVG_SWEEP', label: 'SMC FVG Sweep' };
  }
  if (raw.includes('MICRO') || raw.includes('EMA_9_21') || raw.includes('$15') || raw.includes('TIER_15')) {
    return { key: 'EMA_9_21_MOMENTUM_5M', label: '$15 Micro · 5m EMA' };
  }
  if (raw.includes('PA_SNIPER') || raw.includes('PA SNIPER')) {
    return { key: 'PA_SNIPER_25', label: '$25 PA SNIPER · Pure PA' };
  }
  if (raw.includes('SNAPBACK') || raw.includes('CAMARILLA') || raw.includes('$25') || raw.includes('TIER_25')) {
    return { key: 'PA_SNIPER_25', label: '$25 PA SNIPER · Pure PA' };
  }
  if (raw.includes('SWING') || raw.includes('MTF') || raw.includes('$50') || raw.includes('STANDARD_50') || raw.includes('TIER_50')) {
    return { key: 'UNIFIED_MTF_PULLBACK', label: '$50 Swing · 15m/1H MTF' };
  }
  if (raw.includes('OPTION') || raw.includes('CONDOR') || raw.includes('SPREAD') || raw.includes('STRANGLE')) {
    return { key: 'OPTIONS_LAB', label: 'Options Lab' };
  }
  const canonical = classifyCanonicalTradeStrategy({
    strategyMode: t.strategyMode,
    reason: t.reason,
    symbol: t.symbol || '',
  } as any);
  if (canonical.code === 'EMA_15') return { key: 'EMA_9_21_MOMENTUM_5M', label: '$15 Micro · 5m EMA' };
  if (canonical.code === 'CAMARILLA_25') return { key: 'CAMARILLA_SNAPBACK_25', label: '$25 Snapback · Camarilla' };
  if (canonical.code === 'MTF_50') return { key: 'UNIFIED_MTF_PULLBACK', label: '$50 Swing · 15m/1H MTF' };
  if (canonical.code === 'OPTIONS_LAB') return { key: 'OPTIONS_LAB', label: 'Options Lab' };
  return { key: 'MANUAL_OTHER', label: 'Manual / Other' };
}

function aggregateRow(
  strategyKey: string,
  strategyLabel: string,
  trades: AnalyticsTradeInput[],
  startingEquityUsd: number
): StrategyPerformanceRow {
  const ordered = [...trades].sort((a, b) => Number(a.closedAt || 0) - Number(b.closedAt || 0));
  const n = ordered.length;
  if (n === 0) {
    return {
      strategyKey,
      strategyLabel,
      trades: 0,
      wins: 0,
      losses: 0,
      winRatePct: 0,
      grossPnlUsd: 0,
      netPnlUsd: 0,
      totalFeesUsd: 0,
      totalFundingUsd: 0,
      totalSlippageUsd: 0,
      expectancyUsd: 0,
      profitFactor: 0,
      maxDrawdownUsd: 0,
      maxDrawdownPct: 0,
      averageR: 0,
      avgWinnerUsd: 0,
      avgLoserUsd: 0,
      avgMfeR: 0,
      avgMaeR: 0,
      avgHoldingMinutes: 0,
      maxConsecutiveLosses: 0,
    };
  }

  let wins = 0;
  let winSum = 0;
  let lossSum = 0;
  let grossSum = 0;
  let netSum = 0;
  let feeSum = 0;
  let fundSum = 0;
  let slipSum = 0;
  let rSum = 0;
  let rCount = 0;
  let mfeSum = 0;
  let mfeCount = 0;
  let maeSum = 0;
  let maeCount = 0;
  let holdSum = 0;
  let holdCount = 0;
  let equity = Math.max(100, startingEquityUsd);
  let peak = equity;
  let maxDdUsd = 0;
  let maxDdPct = 0;
  let consecL = 0;
  let maxConsecL = 0;

  for (const t of ordered) {
    const net = Number(t.netPnlUsd || 0);
    const fee = Math.abs(Number(t.feeUsd || 0));
    const fund = Math.abs(Number(t.fundingUsd || 0));
    const slip = Math.abs(Number(t.slippageUsd || 0));
    const gross = Number.isFinite(t.grossPnlUsd) ? Number(t.grossPnlUsd) : net + fee + fund;

    grossSum += gross;
    netSum += net;
    feeSum += fee;
    fundSum += fund;
    slipSum += slip;

    if (net > 0) {
      wins += 1;
      winSum += net;
      consecL = 0;
    } else if (net < 0) {
      lossSum += Math.abs(net);
      consecL += 1;
      if (consecL > maxConsecL) maxConsecL = consecL;
    }

    if (typeof t.rMultiple === 'number' && Number.isFinite(t.rMultiple)) {
      rSum += t.rMultiple;
      rCount += 1;
    }
    if (typeof t.mfeR === 'number' && Number.isFinite(t.mfeR)) {
      mfeSum += t.mfeR;
      mfeCount += 1;
    }
    if (typeof t.maeR === 'number' && Number.isFinite(t.maeR)) {
      maeSum += t.maeR;
      maeCount += 1;
    }
    if (typeof t.holdingMinutes === 'number' && Number.isFinite(t.holdingMinutes) && t.holdingMinutes >= 0) {
      holdSum += t.holdingMinutes;
      holdCount += 1;
    }

    equity += net;
    if (equity > peak) peak = equity;
    const ddUsd = Math.max(0, peak - equity);
    const ddPct = peak > 0 ? (ddUsd / peak) * 100 : 0;
    if (ddUsd > maxDdUsd) maxDdUsd = ddUsd;
    if (ddPct > maxDdPct) maxDdPct = ddPct;
  }

  const losses = n - wins;
  return {
    strategyKey,
    strategyLabel,
    trades: n,
    wins,
    losses,
    winRatePct: +((wins / n) * 100).toFixed(1),
    grossPnlUsd: +grossSum.toFixed(2),
    netPnlUsd: +netSum.toFixed(2),
    totalFeesUsd: +feeSum.toFixed(2),
    totalFundingUsd: +fundSum.toFixed(2),
    totalSlippageUsd: +slipSum.toFixed(2),
    expectancyUsd: +(netSum / n).toFixed(2),
    profitFactor: lossSum > 0 ? +(winSum / lossSum).toFixed(2) : winSum > 0 ? 99 : 0,
    maxDrawdownUsd: +maxDdUsd.toFixed(2),
    maxDrawdownPct: +maxDdPct.toFixed(2),
    averageR: rCount > 0 ? +(rSum / rCount).toFixed(3) : 0,
    avgWinnerUsd: wins > 0 ? +(winSum / wins).toFixed(2) : 0,
    avgLoserUsd: losses > 0 ? +(-lossSum / losses).toFixed(2) : 0,
    avgMfeR: mfeCount > 0 ? +(mfeSum / mfeCount).toFixed(2) : 0,
    avgMaeR: maeCount > 0 ? +(maeSum / maeCount).toFixed(2) : 0,
    avgHoldingMinutes: holdCount > 0 ? +(holdSum / holdCount).toFixed(1) : 0,
    maxConsecutiveLosses: maxConsecL,
  };
}

export function computeStrategyAnalyticsDashboard(params: {
  closedTrades?: ClosedTrade[];
  journalExitEntries?: TradeJournalEntry[];
  startingEquityUsd?: number;
  nowMs?: number;
}): StrategyAnalyticsDashboard {
  const nowMs = params.nowMs ?? Date.now();
  const startingEquityUsd = Math.max(100, Number(params.startingEquityUsd || 1000));
  const unified: AnalyticsTradeInput[] = [];
  const seenKeys = new Set<string>();

  // 1. Ingest authoritative journal EXIT_CLOSED records (richest MFE/MAE/R/funding/slippage telemetry)
  for (const j of params.journalExitEntries || []) {
    if (j.eventType !== 'EXIT_CLOSED') continue;
    const key = j.orderId || j.signalId || j.journalId;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    unified.push({
      id: key,
      strategyId: j.strategyId,
      symbol: j.symbol,
      reason: j.exitReason || j.summary,
      netPnlUsd: Number(j.netPnlUsd || 0),
      feeUsd: Number(j.feeUsd || 0),
      fundingUsd: Number(j.fundingUsd || 0),
      slippageUsd: Number(j.slippageUsd || 0),
      rMultiple: j.rMultiple ?? null,
      mfeR: j.mfeR ?? null,
      maeR: j.maeR ?? null,
      holdingMinutes: j.holdingMinutes ?? null,
      closedAt: j.timestampMs,
    });
  }

  // 2. Merge closed trades from trade history store
  for (const t of params.closedTrades || []) {
    const anyT = t as any;
    const key = String(anyT.orderId || anyT.id || `${t.symbol}-${t.closedAt}`);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const holdMin =
      Number(anyT.openedAt || 0) > 0 && Number(t.closedAt || 0) >= Number(anyT.openedAt || 0)
        ? +((Number(t.closedAt) - Number(anyT.openedAt)) / 60_000).toFixed(2)
        : Number(anyT.durationSec || 0) > 0
        ? +(Number(anyT.durationSec) / 60).toFixed(2)
        : null;
    const net = Number(anyT.netPnlUsd ?? t.realisedPnl ?? 0);
    const fee = Math.abs(Number(anyT.feesUsd ?? anyT.commission ?? 0));
    const funding = Math.abs(Number(anyT.fundingUsd ?? 0));
    const slippage = Math.abs(Number(anyT.slippageUsd ?? 0));
    const riskUsd = Math.abs(Number(anyT.initialRiskUsd ?? 0));
    const derivedR =
      typeof anyT.rMultiple === 'number'
        ? anyT.rMultiple
        : riskUsd > 0
        ? +(net / riskUsd).toFixed(3)
        : null;

    unified.push({
      id: key,
      strategyId: anyT.strategyId || anyT.strategy,
      strategyMode: anyT.strategyMode,
      reason: t.reason,
      symbol: t.symbol,
      netPnlUsd: net,
      grossPnlUsd: Number.isFinite(anyT.grossPnlUsd) ? Number(anyT.grossPnlUsd) : net + fee + funding,
      feeUsd: fee,
      fundingUsd: funding,
      slippageUsd: slippage,
      rMultiple: derivedR,
      mfeR: typeof anyT.mfeR === 'number' ? anyT.mfeR : null,
      maeR: typeof anyT.maeR === 'number' ? anyT.maeR : null,
      holdingMinutes: holdMin,
      closedAt: Number(t.closedAt || 0),
    });
  }

  const buckets = new Map<string, { label: string; rows: AnalyticsTradeInput[] }>([
    ['EMA_9_21_MOMENTUM_5M', { label: '$15 Micro · 5m EMA', rows: [] }],
    ['PA_SNIPER_25', { label: '$25 PA SNIPER · Pure PA', rows: [] }],
    ['UNIFIED_MTF_PULLBACK', { label: '$50 Swing · 15m/1H MTF', rows: [] }],
    ['SMC_FVG_SWEEP', { label: 'SMC FVG Sweep', rows: [] }],
    ['OPTIONS_LAB', { label: 'Options Lab', rows: [] }],
  ]);

  for (const item of unified) {
    const b = normalizeStrategyBucket(item);
    if (!buckets.has(b.key)) {
      buckets.set(b.key, { label: b.label, rows: [] });
    }
    buckets.get(b.key)!.rows.push(item);
  }

  const byStrategy = Array.from(buckets.entries()).map(([key, val]) =>
    aggregateRow(key, val.label, val.rows, startingEquityUsd)
  );

  return {
    generatedAt: nowMs,
    startingEquityUsd,
    combined: aggregateRow('COMBINED', 'Combined Portfolio (All Strategies)', unified, startingEquityUsd),
    byStrategy,
  };
}

// ----------------------------------------------------------------------------
// 8. CONFIGURATION VERSIONING & ROLLBACK (WITH OPEN-POSITION PRESERVATION)
// ----------------------------------------------------------------------------

export interface ConfigFieldDiff {
  field: string;
  before: unknown;
  after: unknown;
}

export interface StrategyConfigVersionRecord {
  versionId: string;
  versionNumber: number;
  createdAt: number;
  createdUtc: string;
  author: string;
  note: string;
  rolledBackFromVersionId?: string | null;
  configHash: string;
  config: Record<string, unknown>;
  changes: ConfigFieldDiff[];
}

export interface TradeConfigurationSnapshot {
  strategyId: string;
  strategyVersion: string;
  entryConditions: Record<string, unknown>;
  sizingConfig: Record<string, unknown>;
  slPolicy: {
    initialStopLoss: number;
    activeSlPolicy: string;
    stopDistanceUsd?: number;
  };
  targetProfile: {
    profileLabel: string;
    targetNetProfitUsd: number;
    extendedRunnerEnabled: boolean;
  };
  ladderConfig: Record<string, unknown>;
  adaptiveConfigVersion: string;
  entryTimestampMs: number;
}

export interface OpenPositionFrozenConfig {
  positionKey: string;
  symbol: string;
  configVersionId: string;
  lockedAt: number;
  frozenConfig: Record<string, unknown>;
  tradeSnapshot?: TradeConfigurationSnapshot;
}

interface PersistedConfigVersionPayload {
  activeVersionId: string | null;
  versions: StrategyConfigVersionRecord[];
  openPositionConfigs: Record<string, OpenPositionFrozenConfig>;
}

function diffFlatConfig(
  prev: Record<string, unknown>,
  next: Record<string, unknown>
): ConfigFieldDiff[] {
  const keys = new Set<string>([...Object.keys(prev || {}), ...Object.keys(next || {})]);
  const diffs: ConfigFieldDiff[] = [];
  for (const k of Array.from(keys).sort()) {
    const a = prev?.[k];
    const b = next?.[k];
    if (JSON.stringify(a) !== JSON.stringify(b)) {
      diffs.push({ field: k, before: a ?? null, after: b ?? null });
    }
  }
  return diffs;
}

export class StrategyConfigVersionStore {
  private readonly filePath: string;
  private payload: PersistedConfigVersionPayload = {
    activeVersionId: null,
    versions: [],
    openPositionConfigs: {},
  };

  constructor(dataDir: string) {
    const dir = path.join(dataDir, 'reliability');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.filePath = path.join(dir, 'config_versions.json');
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw) as PersistedConfigVersionPayload;
      if (parsed && Array.isArray(parsed.versions)) {
        this.payload = {
          activeVersionId: parsed.activeVersionId || parsed.versions[parsed.versions.length - 1]?.versionId || null,
          versions: parsed.versions,
          openPositionConfigs: parsed.openPositionConfigs || {},
        };
      }
    } catch {
      // ignore
    }
  }

  private persist(nowMs: number = Date.now()): void {
    try {
      const tmp = `${this.filePath}.${process.pid}.${nowMs}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.payload, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch (err: any) {
      console.warn('[ConfigVersionStore] Failed to persist config_versions.json:', err?.message || err);
    }
  }

  getActiveVersion(): StrategyConfigVersionRecord | null {
    if (!this.payload.activeVersionId) {
      return this.payload.versions[this.payload.versions.length - 1] || null;
    }
    return this.payload.versions.find((v) => v.versionId === this.payload.activeVersionId) || null;
  }

  saveVersion(params: {
    config: Record<string, unknown>;
    author: string;
    note: string;
    rolledBackFromVersionId?: string | null;
    nowMs?: number;
  }): { version: StrategyConfigVersionRecord; created: boolean } {
    const nowMs = params.nowMs ?? Date.now();
    const cleanConfig = JSON.parse(JSON.stringify(params.config || {})) as Record<string, unknown>;
    const hash = crypto.createHash('sha256').update(JSON.stringify(cleanConfig)).digest('hex').slice(0, 12);
    const current = this.getActiveVersion();

    if (current && current.configHash === hash && !params.rolledBackFromVersionId) {
      return { version: current, created: false };
    }

    const versionNumber = this.payload.versions.length + 1;
    const versionId = `cfg-v${versionNumber}`;
    const changes = current ? diffFlatConfig(current.config, cleanConfig) : diffFlatConfig({}, cleanConfig);

    const record: StrategyConfigVersionRecord = {
      versionId,
      versionNumber,
      createdAt: nowMs,
      createdUtc: formatUtcIso(nowMs),
      author: String(params.author || 'operator').slice(0, 64),
      note: String(params.note || 'Updated strategy configuration').slice(0, 200),
      rolledBackFromVersionId: params.rolledBackFromVersionId ?? null,
      configHash: hash,
      config: cleanConfig,
      changes,
    };

    this.payload.versions.push(record);
    if (this.payload.versions.length > 200) {
      this.payload.versions = this.payload.versions.slice(-200);
    }
    this.payload.activeVersionId = versionId;
    this.persist(nowMs);
    return { version: record, created: true };
  }

  /**
   * Freezes the active config version and full per-trade immutable snapshot for a
   * newly confirmed position so subsequent config edits or rollbacks NEVER mutate
   * rules governing already-open positions.
   */
  bindConfigToOpenPosition(
    positionKey: string,
    symbol: string,
    nowMs: number = Date.now(),
    tradeSnapshot?: TradeConfigurationSnapshot
  ): OpenPositionFrozenConfig | null {
    if (this.payload.openPositionConfigs[positionKey]) {
      return this.payload.openPositionConfigs[positionKey];
    }
    let active = this.getActiveVersion();
    if (!active && tradeSnapshot) {
      active = this.saveVersion({
        config: {
          strategyId: tradeSnapshot.strategyId,
          strategyVersion: tradeSnapshot.strategyVersion,
          targetNetProfitUsd: tradeSnapshot.targetProfile.targetNetProfitUsd,
          extendedRunnerEnabled: tradeSnapshot.targetProfile.extendedRunnerEnabled,
          adaptiveConfigVersion: tradeSnapshot.adaptiveConfigVersion,
        },
        author: 'system-auto-bootstrap',
        note: `Auto-bootstrapped config version for ${tradeSnapshot.strategyId}`,
        nowMs,
      }).version;
    }
    if (!active) return null;

    const clonedSnapshot = tradeSnapshot
      ? (JSON.parse(JSON.stringify(tradeSnapshot)) as TradeConfigurationSnapshot)
      : undefined;

    const frozen: OpenPositionFrozenConfig = {
      positionKey,
      symbol: normSym(symbol),
      configVersionId: active.versionId,
      lockedAt: nowMs,
      frozenConfig: JSON.parse(JSON.stringify(active.config)),
      ...(clonedSnapshot ? { tradeSnapshot: clonedSnapshot } : {}),
    };
    this.payload.openPositionConfigs[positionKey] = frozen;
    this.persist(nowMs);
    return frozen;
  }

  getOpenPositionConfig(positionKey: string): OpenPositionFrozenConfig | null {
    const rec = this.payload.openPositionConfigs[positionKey];
    return rec ? (JSON.parse(JSON.stringify(rec)) as OpenPositionFrozenConfig) : null;
  }

  releaseClosedPositionConfig(positionKey: string, nowMs: number = Date.now()): void {
    if (this.payload.openPositionConfigs[positionKey]) {
      delete this.payload.openPositionConfigs[positionKey];
      this.persist(nowMs);
    }
  }

  /**
   * Rolls active strategy configuration back to any prior versionId by creating
   * a new auditable version entry while preserving all frozen open-position configs.
   */
  rollbackToVersion(
    targetVersionId: string,
    author = 'operator',
    nowMs: number = Date.now()
  ): { ok: boolean; version?: StrategyConfigVersionRecord; error?: string; preservedOpenPositions: number } {
    const target = this.payload.versions.find((v) => v.versionId === targetVersionId);
    if (!target) {
      return {
        ok: false,
        error: `Configuration version ${targetVersionId} not found.`,
        preservedOpenPositions: Object.keys(this.payload.openPositionConfigs).length,
      };
    }

    const { version } = this.saveVersion({
      config: target.config,
      author,
      note: `Rollback to ${target.versionId} (${target.note})`,
      rolledBackFromVersionId: target.versionId,
      nowMs,
    });

    return {
      ok: true,
      version,
      preservedOpenPositions: Object.keys(this.payload.openPositionConfigs).length,
    };
  }

  getSnapshot(): {
    activeVersionId: string | null;
    activeVersion: StrategyConfigVersionRecord | null;
    versions: StrategyConfigVersionRecord[];
    openPositionConfigs: OpenPositionFrozenConfig[];
  } {
    return {
      activeVersionId: this.payload.activeVersionId,
      activeVersion: this.getActiveVersion(),
      versions: [...this.payload.versions].reverse(),
      openPositionConfigs: Object.values(this.payload.openPositionConfigs),
    };
  }
}

// ----------------------------------------------------------------------------
// 9. VALIDATED POSITION STATE MACHINE (15 LIFECYCLE STATES)
// ----------------------------------------------------------------------------

export type PositionLifecycleState =
  | 'IDLE'
  | 'SIGNAL_DETECTED'
  | 'VALIDATING'
  | 'APPROVED'
  | 'ORDER_PENDING'
  | 'PARTIALLY_FILLED'
  | 'POSITION_ACTIVE'
  | 'PROFIT_MANAGEMENT'
  | 'EXIT_PENDING'
  | 'RECONCILING'
  | 'CLOSED'
  | 'REJECTED'
  | 'CANCEL_PENDING'
  | 'FAILED'
  | 'RECOVERY_REQUIRED';

export const REQUIRED_POSITION_LIFECYCLE_STATES: readonly PositionLifecycleState[] = [
  'IDLE',
  'SIGNAL_DETECTED',
  'VALIDATING',
  'APPROVED',
  'ORDER_PENDING',
  'PARTIALLY_FILLED',
  'POSITION_ACTIVE',
  'PROFIT_MANAGEMENT',
  'EXIT_PENDING',
  'RECONCILING',
  'CLOSED',
  'REJECTED',
  'CANCEL_PENDING',
  'FAILED',
  'RECOVERY_REQUIRED',
];

const VALID_POSITION_TRANSITIONS: Record<PositionLifecycleState, ReadonlySet<PositionLifecycleState>> = {
  IDLE: new Set(['SIGNAL_DETECTED']),
  SIGNAL_DETECTED: new Set(['VALIDATING', 'REJECTED', 'FAILED']),
  VALIDATING: new Set(['APPROVED', 'REJECTED', 'FAILED', 'RECOVERY_REQUIRED']),
  APPROVED: new Set(['ORDER_PENDING', 'CANCEL_PENDING', 'REJECTED', 'FAILED']),
  ORDER_PENDING: new Set(['PARTIALLY_FILLED', 'POSITION_ACTIVE', 'CANCEL_PENDING', 'REJECTED', 'FAILED', 'RECOVERY_REQUIRED']),
  PARTIALLY_FILLED: new Set(['PARTIALLY_FILLED', 'POSITION_ACTIVE', 'CANCEL_PENDING', 'EXIT_PENDING', 'RECONCILING', 'RECOVERY_REQUIRED']),
  POSITION_ACTIVE: new Set(['PROFIT_MANAGEMENT', 'EXIT_PENDING', 'RECONCILING', 'RECOVERY_REQUIRED']),
  PROFIT_MANAGEMENT: new Set(['PROFIT_MANAGEMENT', 'EXIT_PENDING', 'RECONCILING', 'RECOVERY_REQUIRED']),
  EXIT_PENDING: new Set(['RECONCILING', 'RECOVERY_REQUIRED', 'FAILED']),
  CANCEL_PENDING: new Set(['REJECTED', 'RECONCILING', 'CLOSED', 'FAILED', 'RECOVERY_REQUIRED']),
  RECONCILING: new Set(['POSITION_ACTIVE', 'PROFIT_MANAGEMENT', 'EXIT_PENDING', 'CLOSED', 'RECOVERY_REQUIRED', 'FAILED']),
  RECOVERY_REQUIRED: new Set(['RECONCILING', 'POSITION_ACTIVE', 'EXIT_PENDING', 'FAILED']),
  CLOSED: new Set([]),
  REJECTED: new Set([]),
  FAILED: new Set([]),
};

export interface PositionStateTransitionEntry {
  from: PositionLifecycleState | null;
  to: PositionLifecycleState;
  timestampMs: number;
  idempotencyKey?: string;
  note: string;
}

export interface PositionLifecycleRecord {
  tradeId: string;
  positionKey: string | null;
  symbol: string;
  side: 'LONG' | 'SHORT';
  strategyId: string;
  signalId: string;
  state: PositionLifecycleState;
  requestedContracts: number;
  filledContracts: number;
  remainingContracts: number;
  exchangePositionConfirmedFlat: boolean;
  openOrdersReconciled: boolean;
  configVersionId: string | null;
  orderIds: string[];
  lastEventKey: string | null;
  lastError: string | null;
  createdAtMs: number;
  updatedAtMs: number;
  history: PositionStateTransitionEntry[];
}

export interface PositionTransitionResult {
  ok: boolean;
  idempotent: boolean;
  reason: string;
  record: PositionLifecycleRecord | null;
}

export class PositionStateMachineStore {
  private readonly filePath: string;
  private records = new Map<string, PositionLifecycleRecord>();

  constructor(dataDir: string) {
    const dir = path.join(dataDir, 'reliability');
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.filePath = path.join(dir, 'position_state_machine.json');
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.records)) {
        for (const r of parsed.records) {
          if (r && typeof r.tradeId === 'string') {
            this.records.set(r.tradeId, r);
          }
        }
      }
    } catch {
      // ignore read errors
    }
  }

  private persist(nowMs: number = Date.now()): void {
    try {
      const list = Array.from(this.records.values())
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
        .slice(0, 300);
      const tmp = `${this.filePath}.${process.pid}.${nowMs}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ records: list, updatedAtMs: nowMs }, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // ignore write errors
    }
  }

  createOrGetSignalTrade(params: {
    tradeId: string;
    symbol: string;
    side: 'LONG' | 'SHORT';
    strategyId: string;
    signalId: string;
    requestedContracts: number;
    configVersionId?: string | null;
    nowMs?: number;
  }): PositionLifecycleRecord {
    const existing = this.records.get(params.tradeId);
    if (existing) return existing;
    const nowMs = params.nowMs ?? Date.now();
    const rec: PositionLifecycleRecord = {
      tradeId: params.tradeId,
      positionKey: null,
      symbol: normSym(params.symbol),
      side: params.side,
      strategyId: String(params.strategyId),
      signalId: String(params.signalId),
      state: 'IDLE',
      requestedContracts: Math.max(0, Math.round(params.requestedContracts || 0)),
      filledContracts: 0,
      remainingContracts: Math.max(0, Math.round(params.requestedContracts || 0)),
      exchangePositionConfirmedFlat: false,
      openOrdersReconciled: false,
      configVersionId: params.configVersionId ?? null,
      orderIds: [],
      lastEventKey: null,
      lastError: null,
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      history: [{ from: null, to: 'IDLE', timestampMs: nowMs, note: 'Initialized trade lifecycle' }],
    };
    this.records.set(params.tradeId, rec);
    this.transition(params.tradeId, 'SIGNAL_DETECTED', {
      note: `Signal ${params.signalId} detected for ${params.symbol} ${params.side} (${params.strategyId})`,
      idempotencyKey: `sig:${params.signalId}`,
      nowMs,
    });
    return this.records.get(params.tradeId)!;
  }

  transition(
    tradeId: string,
    nextState: PositionLifecycleState,
    opts?: {
      note?: string;
      idempotencyKey?: string;
      positionKey?: string | null;
      requestedContracts?: number;
      filledContracts?: number;
      orderId?: string | null;
      configVersionId?: string | null;
      lastError?: string | null;
      exchangePositionConfirmedFlat?: boolean;
      openOrdersReconciled?: boolean;
      nowMs?: number;
    }
  ): PositionTransitionResult {
    const rec = this.records.get(tradeId);
    if (!rec) {
      return { ok: false, idempotent: false, reason: `Unknown tradeId ${tradeId}`, record: null };
    }
    const nowMs = opts?.nowMs ?? Date.now();

    if (rec.state === nextState && (!opts?.idempotencyKey || rec.lastEventKey === opts.idempotencyKey)) {
      return { ok: true, idempotent: true, reason: `Idempotent transition ${nextState}`, record: { ...rec } };
    }

    const allowed = VALID_POSITION_TRANSITIONS[rec.state];
    if (!allowed || !allowed.has(nextState)) {
      return {
        ok: false,
        idempotent: false,
        reason: `INVALID_STATE_TRANSITION: ${rec.state} -> ${nextState} is not permitted.`,
        record: { ...rec },
      };
    }

    // HARD INVARIANT: Never mark a position CLOSED until exchange position is confirmed flat and relevant orders reconciled
    if (nextState === 'CLOSED') {
      const flatConfirmed = opts?.exchangePositionConfirmedFlat === true || rec.exchangePositionConfirmedFlat;
      const ordersReconciled = opts?.openOrdersReconciled === true || rec.openOrdersReconciled;
      if (!flatConfirmed || !ordersReconciled) {
        return {
          ok: false,
          idempotent: false,
          reason:
            'EXCHANGE_FLAT_CONFIRMATION_REQUIRED: Cannot mark position CLOSED until exchange position is confirmed flat and relevant orders are reconciled.',
          record: { ...rec },
        };
      }
      rec.exchangePositionConfirmedFlat = true;
      rec.openOrdersReconciled = true;
    }

    const prevState = rec.state;
    rec.state = nextState;
    rec.updatedAtMs = nowMs;
    if (opts?.idempotencyKey) rec.lastEventKey = opts.idempotencyKey;
    if (opts?.positionKey !== undefined) rec.positionKey = opts.positionKey;
    if (typeof opts?.requestedContracts === 'number' && Number.isFinite(opts.requestedContracts)) {
      rec.requestedContracts = Math.max(0, Math.round(opts.requestedContracts));
    }
    if (typeof opts?.filledContracts === 'number' && Number.isFinite(opts.filledContracts)) {
      rec.filledContracts = Math.max(0, Math.round(opts.filledContracts));
      rec.remainingContracts = Math.max(0, rec.requestedContracts - rec.filledContracts);
    }
    if (opts?.orderId) {
      const oid = String(opts.orderId);
      if (!rec.orderIds.includes(oid)) rec.orderIds.push(oid);
    }
    if (opts?.configVersionId !== undefined) rec.configVersionId = opts.configVersionId;
    if (opts?.lastError !== undefined) rec.lastError = opts.lastError;
    if (opts?.exchangePositionConfirmedFlat !== undefined) {
      rec.exchangePositionConfirmedFlat = opts.exchangePositionConfirmedFlat;
    }
    if (opts?.openOrdersReconciled !== undefined) {
      rec.openOrdersReconciled = opts.openOrdersReconciled;
    }

    rec.history.push({
      from: prevState,
      to: nextState,
      timestampMs: nowMs,
      ...(opts?.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
      note: opts?.note || `Transitioned ${prevState} -> ${nextState}`,
    });
    if (rec.history.length > 40) rec.history = rec.history.slice(-40);

    this.persist(nowMs);
    return { ok: true, idempotent: false, reason: `Transitioned ${prevState} -> ${nextState}`, record: { ...rec } };
  }

  findActiveBySymbol(symbol: string): PositionLifecycleRecord | null {
    const sym = normSym(symbol);
    const terminal = new Set<PositionLifecycleState>(['CLOSED', 'REJECTED', 'FAILED']);
    const matches = Array.from(this.records.values())
      .filter((r) => r.symbol === sym && !terminal.has(r.state))
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    return matches[0] ? { ...matches[0] } : null;
  }

  findActiveByPositionKey(positionKey: string): PositionLifecycleRecord | null {
    const terminal = new Set<PositionLifecycleState>(['CLOSED', 'REJECTED', 'FAILED']);
    const matches = Array.from(this.records.values())
      .filter((r) => r.positionKey === positionKey && !terminal.has(r.state))
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    return matches[0] ? { ...matches[0] } : null;
  }

  getRecord(tradeId: string): PositionLifecycleRecord | null {
    const rec = this.records.get(tradeId);
    return rec ? { ...rec } : null;
  }

  getSnapshot(): { active: PositionLifecycleRecord[]; recent: PositionLifecycleRecord[] } {
    const terminal = new Set<PositionLifecycleState>(['CLOSED', 'REJECTED', 'FAILED']);
    const all = Array.from(this.records.values()).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    return {
      active: all.filter((r) => !terminal.has(r.state)).slice(0, 25),
      recent: all.slice(0, 40),
    };
  }
}

// ----------------------------------------------------------------------------
// 10. CENTRAL TRADE ORCHESTRATOR
// ----------------------------------------------------------------------------

export interface CentralTradeOrchestrationRequest {
  hub: ReliabilityRuntimeHub;
  tradeId: string;
  signalId: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  strategyId: string;
  strategyVersion?: string;
  candleCloseTs: number;
  maxSignalAgeMs?: number;
  mode: 'PAPER' | 'LIVE';
  /** Caller module identity — AI modules are strictly blocked from direct execution authority */
  callerModule: 'SERVER_AUTO_ENGINE' | 'ORDER_ROUTER' | 'AI_MODULE' | 'STRATEGY_MODULE';
  marketData: MarketDataValidationInput | MarketDataValidationResult;
  conflictGuard: TradeConflictGuardInput;
  riskGuardian: UnifiedTradeRiskInput;
  capitalExposure: {
    openPositions: CapitalExposurePositionInput[];
    equityUsd: number;
    availableMarginUsd: number;
    btcEthCorrelation: number | null;
    correlationReliable?: boolean;
    maxExposureUsd?: number;
    maxMarginUtilPct?: number;
    maxAggregateStopRiskPct?: number;
  };
  nowMs?: number;
  /** Pre-sized contracts computed by the authoritative instrument-aware sizing engine */
  requestedContracts?: number;
  /**
   * @deprecated Safety invariant: `preserveRequestedContracts` can NEVER override a lower
   * Risk Engine `recommendedContracts` or bypass a Risk Engine rejection (including
   * `MIN_QTY_EXCEEDS_RISK_LIMIT`). Retained strictly as an optional upper-bound hint:
   * `effectiveApprovedContracts = min(requestedContracts, riskValidation.recommendedContracts)`.
   */
  preserveRequestedContracts?: boolean;
}

export interface CentralTradeOrchestrationResult {
  authorized: boolean;
  tradeId: string;
  state: PositionLifecycleState;
  code: string;
  reason: string;
  marketDataValidation: MarketDataValidationResult;
  conflictCheck: TradeConflictGuardResult | null;
  riskValidation: UnifiedTradeRiskValidationResult | null;
  capitalExposureReport: AccountCapitalExposureReport;
  approvedContracts: number;
  configVersionId: string | null;
}

/**
 * Single authoritative Trade Orchestrator governing every perpetuals entry signal.
 * Enforces: caller authority (blocks direct strategy/AI submission), signal freshness &
 * uniqueness, reliability recovery/reconciliation pause, market data confidence,
 * single-position conflict guard, centralized capital reservation, and independent
 * deterministic Risk Guardian approval.
 */
export function authorizeCentralTradeExecution(
  req: CentralTradeOrchestrationRequest
): CentralTradeOrchestrationResult {
  const nowMs = req.nowMs ?? Date.now();
  const sym = normSym(req.symbol);
  const maxAgeMs = req.maxSignalAgeMs ?? 90_000;
  const activeCfgVer = req.hub.configVersions.getActiveVersion()?.versionId || null;

  const emptyRisk = null;
  const emptyConflict = null;

  const mdResult: MarketDataValidationResult =
    'verdict' in req.marketData && 'confidenceScore' in req.marketData
      ? req.marketData
      : validateMarketDataPreEntry({ ...req.marketData, nowMs });
  req.hub.lastMarketDataValidationBySymbol[sym] = mdResult;

  const tradeRec = req.hub.positionStates.createOrGetSignalTrade({
    tradeId: req.tradeId,
    symbol: sym,
    side: req.side,
    strategyId: req.strategyId,
    signalId: req.signalId,
    requestedContracts: Math.max(1, Number(req.riskGuardian.minContracts || 1)),
    configVersionId: activeCfgVer,
    nowMs,
  });

  if (tradeRec.state === 'SIGNAL_DETECTED') {
    req.hub.positionStates.transition(req.tradeId, 'VALIDATING', {
      note: `Orchestrator validating ${sym} ${req.side} from ${req.callerModule}`,
      idempotencyKey: `val:${req.signalId}`,
      nowMs,
    });
  }

  const baseExposure = evaluateAccountCapitalExposure({
    openPositions: req.capitalExposure.openPositions,
    equityUsd: req.capitalExposure.equityUsd,
    availableMarginUsd: req.capitalExposure.availableMarginUsd,
    btcEthCorrelation: req.capitalExposure.btcEthCorrelation,
    correlationReliable: req.capitalExposure.correlationReliable,
    maxExposureUsd: req.capitalExposure.maxExposureUsd,
    maxMarginUtilPct: req.capitalExposure.maxMarginUtilPct,
    maxAggregateStopRiskPct: req.capitalExposure.maxAggregateStopRiskPct,
  });
  req.hub.lastCapitalExposure = baseExposure;

  const reject = (
    code: string,
    reason: string,
    conflictCheck: TradeConflictGuardResult | null = emptyConflict,
    riskValidation: UnifiedTradeRiskValidationResult | null = emptyRisk,
    exposureReport: AccountCapitalExposureReport = baseExposure
  ): CentralTradeOrchestrationResult => {
    req.hub.positionStates.transition(req.tradeId, 'REJECTED', {
      lastError: `${code}: ${reason}`,
      note: reason,
      idempotencyKey: `rej:${req.signalId}:${code}`,
      nowMs,
    });
    try {
      req.hub.journal.record({
        eventType: 'SIGNAL',
        symbol: sym,
        strategyId: req.strategyId,
        side: req.side,
        mode: req.mode,
        configVersionId: activeCfgVer,
        signalId: req.signalId,
        summary: `ORCHESTRATOR REJECTED [${code}]: ${reason}`,
        timestampMs: nowMs,
      });
    } catch {
      // Failure isolation: journal disk errors must not crash orchestrator
    }
    return {
      authorized: false,
      tradeId: req.tradeId,
      state: 'REJECTED',
      code,
      reason,
      marketDataValidation: mdResult,
      conflictCheck,
      riskValidation,
      capitalExposureReport: exposureReport,
      approvedContracts: 0,
      configVersionId: activeCfgVer,
    };
  };

  // 1. Caller authority boundary: AI or isolated strategy modules cannot directly dispatch orders
  if (req.callerModule === 'AI_MODULE') {
    return reject('UNAUTHORIZED_DIRECT_SUBMISSION', 'AI modules are strictly read-only and may never submit exchange orders directly.');
  }

  // 2. Signal freshness check
  const signalAgeMs = req.candleCloseTs > 0 ? nowMs - req.candleCloseTs : 0;
  if (req.candleCloseTs > 0 && signalAgeMs > maxAgeMs) {
    return reject(
      'STALE_SIGNAL',
      `Signal expired (${Math.round(signalAgeMs / 1000)}s > ${Math.round(maxAgeMs / 1000)}s window).`
    );
  }

  // 3. Recovery, Exchange Reconciliation & Watchdog Pause Gate
  const relStatus = req.hub.getPublicStatus();
  if (relStatus.newEntriesPaused) {
    return reject('RELIABILITY_PAUSE', relStatus.pauseReasons[0] || 'Reliability gate paused new entries.');
  }

  // 4. Market Data Confidence Gate
  if (!mdResult.valid || mdResult.verdict === 'NO_TRADE') {
    return reject('MARKET_DATA_CONFIDENCE_FAILED', mdResult.summary);
  }

  // 5. Conflict Guard & Position Ownership Verification
  const conflictCheck = evaluateTradeConflictGuard(req.conflictGuard);
  if (!conflictCheck.allowed) {
    return reject(conflictCheck.code, conflictCheck.reason, conflictCheck);
  }

  // 6. Independent Deterministic Risk Guardian (AI-independent — NEVER bypassed!)
  const riskValidation = validateUnifiedTradeRisk({
    ...req.riskGuardian,
    marketDataAgeMs: mdResult.tickAgeMs >= 0 ? mdResult.tickAgeMs : req.riskGuardian.marketDataAgeMs,
  });
  if (!riskValidation.approved || riskValidation.recommendedContracts < 1) {
    return reject(riskValidation.code, riskValidation.reason, conflictCheck, riskValidation);
  }

  // requestedContracts acts strictly as an upper bound (strategy default);
  // it can NEVER exceed riskValidation.recommendedContracts.
  const hasValidRequested =
    typeof req.requestedContracts === 'number' &&
    Number.isFinite(req.requestedContracts) &&
    req.requestedContracts >= 1;
  const effectiveApprovedContracts = hasValidRequested
    ? Math.min(Math.floor(Number(req.requestedContracts)), riskValidation.recommendedContracts)
    : riskValidation.recommendedContracts;
  if (effectiveApprovedContracts < Math.max(1, Number(req.riskGuardian.minContracts || 1))) {
    return reject(
      'MIN_QTY_EXCEEDS_RISK_LIMIT',
      `Requested quantity (${req.requestedContracts}) clamped by Risk Engine (${riskValidation.recommendedContracts}) falls below minimum ${req.riskGuardian.minContracts || 1} ct.`,
      conflictCheck,
      riskValidation
    );
  }
  const dynMult = Math.max(
    1e-10,
    Number(riskValidation.contractMultiplier || req.riskGuardian.contractMultiplier || 0)
  );
  const dynEntry = Math.max(0, Number(req.riskGuardian.entryPrice || 0));
  const dynLev = Math.max(1, Number(req.riskGuardian.leverage || 1));
  const wasClampedBelowRiskRec = effectiveApprovedContracts < riskValidation.recommendedContracts;
  const proposedNotionalUsd = wasClampedBelowRiskRec
    ? +(effectiveApprovedContracts * dynMult * dynEntry).toFixed(2)
    : riskValidation.notionalUsd;
  const proposedMarginUsd = wasClampedBelowRiskRec
    ? +(proposedNotionalUsd / dynLev).toFixed(4)
    : riskValidation.requiredMarginUsd;
  const proposedMaxLossUsd = wasClampedBelowRiskRec
    ? +(
        effectiveApprovedContracts *
        dynMult *
        Math.abs(dynEntry - Number(req.riskGuardian.stopLossPrice || dynEntry))
      ).toFixed(4)
    : riskValidation.totalWorstCaseLossUsd;

  // 7. Centralized Account Capital Exposure & Capital Reservation Gate (prevents multi-strategy double-spend)
  const reservedExposure = evaluateAccountCapitalExposure({
    openPositions: req.capitalExposure.openPositions,
    equityUsd: req.capitalExposure.equityUsd,
    availableMarginUsd: req.capitalExposure.availableMarginUsd,
    btcEthCorrelation: req.capitalExposure.btcEthCorrelation,
    correlationReliable: req.capitalExposure.correlationReliable,
    maxExposureUsd: req.capitalExposure.maxExposureUsd,
    maxMarginUtilPct: req.capitalExposure.maxMarginUtilPct,
    maxAggregateStopRiskPct: req.capitalExposure.maxAggregateStopRiskPct,
    proposedTrade: {
      symbol: sym,
      strategyId: req.strategyId,
      notionalUsd: proposedNotionalUsd,
      marginUsd: proposedMarginUsd,
      estimatedMaxLossUsd: proposedMaxLossUsd,
    },
  });
  req.hub.lastCapitalExposure = reservedExposure;

  if (!reservedExposure.capitalReservationOk) {
    return reject(
      'CAPITAL_EXPOSURE_LIMIT',
      reservedExposure.reservationRejectionReason || 'Centralized capital reservation rejected concurrent margin allocation.',
      conflictCheck,
      riskValidation,
      reservedExposure
    );
  }

  // 8. Authorize & advance state machine to APPROVED
  req.hub.positionStates.transition(req.tradeId, 'APPROVED', {
    requestedContracts: effectiveApprovedContracts,
    configVersionId: activeCfgVer,
    note: `Central orchestrator approved ${effectiveApprovedContracts} ${sym} cts (${req.strategyId})`,
    idempotencyKey: `app:${req.signalId}`,
    nowMs,
  });

  try {
    req.hub.journal.record({
      eventType: 'SIGNAL',
      symbol: sym,
      strategyId: req.strategyId,
      side: req.side,
      mode: req.mode,
      configVersionId: activeCfgVer,
      signalId: req.signalId,
      contracts: effectiveApprovedContracts,
      summary: `ORCHESTRATOR APPROVED: ${sym} ${req.side} ${effectiveApprovedContracts} cts (MD Confidence ${mdResult.confidenceScore}/100, Worst-Case Risk $${proposedMaxLossUsd.toFixed(2)})`,
      timestampMs: nowMs,
    });
  } catch {
    // Non-blocking isolation
  }

  return {
    authorized: true,
    tradeId: req.tradeId,
    state: 'APPROVED',
    code: 'APPROVED',
    reason: `Authorized ${effectiveApprovedContracts} ${sym} contract(s) via Central Trade Orchestrator.`,
    marketDataValidation: mdResult,
    conflictCheck,
    riskValidation,
    capitalExposureReport: reservedExposure,
    approvedContracts: effectiveApprovedContracts,
    configVersionId: activeCfgVer,
  };
}

// ----------------------------------------------------------------------------
// UNIFIED SINGLETON RUNTIME REGISTRY (SHARED BY server.ts & serverAutoEngine.ts)
// ----------------------------------------------------------------------------

export interface ReliabilityRuntimeHub {
  dataDir: string;
  recovery: DisasterRecoveryManager;
  watchdog: ExecutionWatchdogMonitor;
  watchdogsByMode: {
    LIVE: ExecutionWatchdogMonitor;
    PAPER: ExecutionWatchdogMonitor;
  };
  getWatchdogForMode: (mode: 'LIVE' | 'PAPER') => ExecutionWatchdogMonitor;
  journal: TradeJournalStore;
  configVersions: StrategyConfigVersionStore;
  positionStates: PositionStateMachineStore;
  emergencyConfig: EmergencyProtectionConfig;
  lastReconciliation: ExchangeReconciliationResult | null;
  lastReconciliationByMode: {
    LIVE: ExchangeReconciliationResult | null;
    PAPER: ExchangeReconciliationResult | null;
  };
  lastCapitalExposure: AccountCapitalExposureReport | null;
  lastMarketDataValidationBySymbol: Record<string, MarketDataValidationResult>;
  lastEmergencyActions: EmergencyProtectionAction[];
  setEmergencyConfig: (patch: Partial<EmergencyProtectionConfig>, updatedBy?: string) => EmergencyProtectionConfig;
  recordEmergencyAction: (action: EmergencyProtectionAction) => void;
  getPublicStatus: (mode?: 'LIVE' | 'PAPER') => {
    reconciliation: ExchangeReconciliationResult | null;
    recovery: DisasterRecoveryRuntimeState;
    watchdog: WatchdogSnapshot;
    watchdogsByMode: {
      LIVE: WatchdogSnapshot;
      PAPER: WatchdogSnapshot;
    };
    watchdogAlertHistory: WatchdogAlert[];
    emergencyConfig: EmergencyProtectionConfig;
    recentEmergencyActions: EmergencyProtectionAction[];
    marketDataValidation: Record<string, MarketDataValidationResult>;
    positionStates: { active: PositionLifecycleRecord[]; recent: PositionLifecycleRecord[] };
    capitalExposure: AccountCapitalExposureReport | null;
    newEntriesPaused: boolean;
    pauseReasons: string[];
    activeConfigVersionId: string | null;
    preservedOpenPositionConfigCount: number;
  };
}

let singletonHub: ReliabilityRuntimeHub | null = null;

export function getOrCreateReliabilityHub(dataDir: string): ReliabilityRuntimeHub {
  if (singletonHub && singletonHub.dataDir === dataDir) {
    return singletonHub;
  }

  const recovery = new DisasterRecoveryManager(dataDir);
  const watchdog = new ExecutionWatchdogMonitor();
  const watchdogsByMode = {
    LIVE: new ExecutionWatchdogMonitor(),
    PAPER: new ExecutionWatchdogMonitor(),
  };
  const journal = new TradeJournalStore(dataDir);
  const configVersions = new StrategyConfigVersionStore(dataDir);
  const positionStates = new PositionStateMachineStore(dataDir);

  const emergencyPolicyFile = path.join(dataDir, 'reliability', 'emergency_policy.json');
  let emergencyConfig: EmergencyProtectionConfig = { ...DEFAULT_EMERGENCY_PROTECTION_CONFIG };
  try {
    if (fs.existsSync(emergencyPolicyFile)) {
      const parsed = JSON.parse(fs.readFileSync(emergencyPolicyFile, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        emergencyConfig = {
          ...DEFAULT_EMERGENCY_PROTECTION_CONFIG,
          autoClosePolicy:
            parsed.autoClosePolicy === 'EXPLICIT_CLOSE_UNPROTECTED_AFTER_RETRIES'
              ? 'EXPLICIT_CLOSE_UNPROTECTED_AFTER_RETRIES'
              : 'NEVER',
          maxStopRepairRetries: Math.max(1, Math.min(5, Number(parsed.maxStopRepairRetries || 3))),
          pauseNewEntriesOnUnverifiedProtection:
            parsed.pauseNewEntriesOnUnverifiedProtection !== false,
          updatedAt: Number(parsed.updatedAt || Date.now()),
          updatedBy: String(parsed.updatedBy || 'persisted'),
        };
      }
    }
  } catch {
    // keep safe defaults
  }

  const hub: ReliabilityRuntimeHub = {
    dataDir,
    recovery,
    watchdog,
    watchdogsByMode,
    getWatchdogForMode(mode) {
      return mode === 'PAPER' ? watchdogsByMode.PAPER : watchdogsByMode.LIVE;
    },
    journal,
    configVersions,
    positionStates,
    emergencyConfig,
    lastReconciliation: null,
    lastReconciliationByMode: {
      LIVE: null,
      PAPER: null,
    },
    lastCapitalExposure: null,
    lastMarketDataValidationBySymbol: {},
    lastEmergencyActions: [],
    setEmergencyConfig(patch, updatedBy = 'operator') {
      const next: EmergencyProtectionConfig = {
        ...hub.emergencyConfig,
        ...(patch.autoClosePolicy === 'NEVER' ||
        patch.autoClosePolicy === 'EXPLICIT_CLOSE_UNPROTECTED_AFTER_RETRIES'
          ? { autoClosePolicy: patch.autoClosePolicy }
          : {}),
        ...(typeof patch.maxStopRepairRetries === 'number'
          ? { maxStopRepairRetries: Math.max(1, Math.min(5, Math.round(patch.maxStopRepairRetries))) }
          : {}),
        ...(typeof patch.pauseNewEntriesOnUnverifiedProtection === 'boolean'
          ? { pauseNewEntriesOnUnverifiedProtection: patch.pauseNewEntriesOnUnverifiedProtection }
          : {}),
        updatedAt: Date.now(),
        updatedBy: String(updatedBy || 'operator').slice(0, 64),
      };
      hub.emergencyConfig = next;
      try {
        const tmp = `${emergencyPolicyFile}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
        fs.renameSync(tmp, emergencyPolicyFile);
      } catch {
        // ignore write errors
      }
      journal.record({
        eventType: 'CONFIG_CHANGE',
        symbol: 'SYSTEM',
        strategyId: 'EMERGENCY_PROTECTION',
        mode: 'PAPER',
        summary: `Emergency policy updated: autoClosePolicy=${next.autoClosePolicy}, maxRetries=${next.maxStopRepairRetries}`,
        metadata: { ...next },
      });
      return next;
    },
    recordEmergencyAction(action) {
      hub.lastEmergencyActions = [action, ...hub.lastEmergencyActions].slice(0, 30);
      journal.record({
        eventType: 'EMERGENCY_ACTION',
        symbol: action.symbol,
        strategyId: 'EMERGENCY_PROTECTION',
        mode: 'PAPER',
        summary: action.reason,
        metadata: {
          failureType: action.failureType,
          pauseNewEntries: action.pauseNewEntries,
          attemptStopRepair: action.attemptStopRepair,
          allowAutoClosePosition: action.allowAutoClosePosition,
        },
      });
    },
    getPublicStatus(mode?: 'LIVE' | 'PAPER') {
      const wd = mode ? watchdogsByMode[mode].evaluate() : watchdog.evaluate();
      const liveWd = watchdogsByMode.LIVE.evaluate();
      const paperWd = watchdogsByMode.PAPER.evaluate();
      const effectiveRec = mode ? hub.lastReconciliationByMode[mode] ?? hub.lastReconciliation : hub.lastReconciliation;
      const recState = recovery.getState();
      const pauseReasons: string[] = [];
      if (recState.executionBlockedUntilReconciled && mode !== 'PAPER') {
        pauseReasons.push(`Recovery: ${recState.lastRecoverySummary}`);
      }
      if (effectiveRec?.newEntriesPaused && effectiveRec.pauseReason) {
        pauseReasons.push(effectiveRec.pauseReason);
      }
      if (wd.entriesRecommendedPaused) {
        for (const a of wd.alerts.filter((al) => al.severity === 'CRITICAL')) {
          pauseReasons.push(`Watchdog(${a.code}): ${a.message}`);
        }
      }
      const cfgSnap = configVersions.getSnapshot();
      return {
        reconciliation: effectiveRec,
        recovery: recState,
        watchdog: wd,
        watchdogsByMode: {
          LIVE: liveWd,
          PAPER: paperWd,
        },
        watchdogAlertHistory: (mode ? watchdogsByMode[mode] : watchdog).getAlertHistory().slice(0, 25),
        emergencyConfig: { ...hub.emergencyConfig },
        recentEmergencyActions: [...hub.lastEmergencyActions],
        marketDataValidation: { ...hub.lastMarketDataValidationBySymbol },
        positionStates: positionStates.getSnapshot(),
        capitalExposure: hub.lastCapitalExposure,
        newEntriesPaused: pauseReasons.length > 0,
        pauseReasons,
        activeConfigVersionId: cfgSnap.activeVersionId,
        preservedOpenPositionConfigCount: cfgSnap.openPositionConfigs.length,
      };
    },
  };

  singletonHub = hub;
  return hub;
}

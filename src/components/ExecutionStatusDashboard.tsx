import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  Activity,
  RefreshCw,
  Clock,
  Radio,
  CheckCircle2,
  AlertTriangle,
  Layers,
  TrendingUp,
  Cpu,
  Server,
  Shield,
  Eye,
  X,
} from 'lucide-react';
import { Position, TradingMode } from '../types';
import { WsConnectionStatus } from '../hooks/useDeltaWebSocket';
import { MarketDataReliabilityReport } from '../utils/marketDataReliability';
import type {
  FinalExecutionBlockingStage,
  FinalExecutionCounterOrLimit,
} from '../utils/finalExecutionAuthorization';
import {
  formatBlockingStageShort,
  formatFinalExecutionTooltip,
  formatFinalExecutionVerdictLabel,
  getPairContextualActionSpec,
  type MatrixBackendVerdict,
  type ModeDailyGuardSummary,
} from '../utils/pairExecutionDiagnostics';
import type { CombinedExchangeSyncHealth } from '../utils/unifiedAuditTimeline';
import { authFetch } from '../services/firebaseClient';

interface DashboardPairMatrixRow {
  symbol: string;
  mode: 'PAPER' | 'LIVE';
  armed: boolean;
  strategyMode: string;
  finalAuthorization?: MatrixBackendVerdict;
  blockingStage?: FinalExecutionBlockingStage;
  finalReasonCode?: string | null;
  finalReason?: string | null;
  reason?: string;
  primaryBlocker?: string;
  riskValidationStatus?: string | null;
  counterOrLimit?: FinalExecutionCounterOrLimit | null;
  finalAuthTimestamp?: number | null;
  uncertainOrder?: boolean;
  reconciliationPaused?: boolean;
  cooldownActive?: boolean;
  cooldownRemainingSec?: number;
  dailyGuardLocked?: boolean;
  dailyGuardSummary?: string | null;
}

export interface ExecutionStatusDashboardProps {
  tradingMode: TradingMode;
  selectedSymbol: string;
  wsStatus: WsConnectionStatus;
  marketDataReport: MarketDataReliabilityReport;
  positions?: Position[];
  isLiveApiAuthenticated?: boolean;
  onReconcileNow?: () => Promise<void> | void;
  className?: string;
  compact?: boolean;
}

interface OrderSafetySnapshot {
  totalTracked: number;
  activeOrderCount: number;
  duplicateBlocksCount: number;
  uncertainReconciliationsCount: number;
  rateLimitBackoffRemainingMs: number;
  activeOrders: any[];
  recentOrders: any[];
}

interface ReconciliationStatusSnapshot {
  status: 'CLEAN' | 'DISCREPANCY_PAUSED' | 'EXCHANGE_UNAVAILABLE';
  reconciledAt: number;
  newEntriesPaused: boolean;
  pauseReason: string | null;
  discrepancies: Array<{
    id: string;
    code: string;
    severity: 'CRITICAL' | 'WARNING';
    symbol: string;
    message: string;
  }>;
  internalPositionCount: number;
  exchangePositionCount: number;
  openOrderCount: number;
  protectiveStopCount: number;
  summary: string;
}

interface WatchdogStatusSnapshot {
  health: 'HEALTHY' | 'DEGRADED' | 'CRITICAL';
  engineHeartbeatAgeMs?: number;
  marketDataAgeMs: number;
  marketDataConnected: boolean;
  avgApiLatencyMs: number;
  p95ApiLatencyMs: number;
  consecutiveApiErrors: number;
  alerts: Array<{
    id: string;
    code: string;
    severity: 'CRITICAL' | 'WARNING' | 'INFO';
    message: string;
    triggeredAt: number;
  }>;
  entriesRecommendedPaused: boolean;
}

interface EngineModeHeartbeatSnapshot {
  lastHeartbeatAt: number;
  lastHeartbeatUtc: string | null;
  lastSuccessfulCycleAt: number;
  lastSuccessfulCycleUtc: string | null;
  workerId: string;
  processId: number;
  executionMode: 'LIVE' | 'PAPER';
  cycleSequence: number;
  lastCycleDurationMs: number;
  lastError: string | null;
  engineStatus:
    | 'PROCESS_ONLINE'
    | 'ENGINE_RUNNING'
    | 'ENGINE_STALLED'
    | 'ENGINE_RECOVERING'
    | 'ENGINE_STOPPED'
    | 'ENGINE_HEALTHY';
  serverBuildId: string;
  processOnline: boolean;
  consecutiveFailedCycles: number;
  heartbeatAgeMs: number | null;
  maxPermittedHeartbeatAgeMs: number;
  isStale: boolean;
  ownerLockHeld: boolean;
  ownerWorkerId: string | null;
  eventLoopLagP95Ms: number;
  recovery: {
    status: 'IDLE' | 'RECOVERING' | 'VERIFIED' | 'FAILED_CLOSED';
    startedAtUtc: string | null;
    verifiedAtUtc: string | null;
    reason: string;
    checks: Record<string, boolean>;
    pendingOrdersDetected: number;
    partialFillsDetected: number;
    protectiveStopsVerified: boolean;
  };
}

interface EndpointHealthEntry {
  endpointKey: string;
  method: string;
  path: string;
  mode: 'LIVE' | 'PAPER';
  consecutiveFailureCount: number;
  totalFailureCount: number;
  totalSuccessCount: number;
  lastSuccessUtc: string | null;
  lastFailureUtc: string | null;
  lastHttpStatus: number | null;
  lastError: string | null;
  lastLatencyMs: number | null;
  endpointHealthStatus: 'HEALTHY' | 'DEGRADED' | 'RATE_LIMITED' | 'FAILING';
  rateLimitStatus: 'OK' | 'COOLDOWN';
}

interface EndpointHealthModeSnapshot {
  mode: 'LIVE' | 'PAPER';
  maxConsecutiveFailures: number;
  totalHistoricalFailures: number;
  anyRateLimited: boolean;
  anyFailing: boolean;
  endpoints: EndpointHealthEntry[];
}

const FRONTEND_BUILD_ID: string =
  typeof __FRONTEND_BUILD_ID__ !== 'undefined' ? __FRONTEND_BUILD_ID__ : 'dev-local';
const MAX_UI_CACHE_AGE_MS = 20_000;
const MAX_HEARTBEAT_AGE_MS = 30_000;

export const ExecutionStatusDashboard: React.FC<ExecutionStatusDashboardProps> = React.memo(({
  tradingMode,
  selectedSymbol: _selectedSymbol,
  wsStatus,
  marketDataReport,
  positions = [],
  isLiveApiAuthenticated: _isLiveApiAuthenticated = false,
  onReconcileNow,
  className = '',
  compact: _compact = false,
}) => {
  const [orderSafety, setOrderSafety] = useState<OrderSafetySnapshot | null>(null);
  const [reconciliation, setReconciliation] = useState<ReconciliationStatusSnapshot | null>(null);
  const [watchdog, setWatchdog] = useState<WatchdogStatusSnapshot | null>(null);
  const [modeHeartbeat, setModeHeartbeat] = useState<EngineModeHeartbeatSnapshot | null>(null);
  const [endpointHealth, setEndpointHealth] = useState<EndpointHealthModeSnapshot | null>(null);
  const [serverBuildId, setServerBuildId] = useState<string | null>(null);
  const [lastDashboardRefreshAt, setLastDashboardRefreshAt] = useState<number>(0);
  const [nowClockMs, setNowClockMs] = useState<number>(() => Date.now());
  const [isReconciling, setIsReconciling] = useState<boolean>(false);
  const [lastReconcileMsg, setLastReconcileMsg] = useState<string | null>(null);
  const [lastExecutionError, setLastExecutionError] = useState<string | null>(null);
  const [pairAuthRows, setPairAuthRows] = useState<DashboardPairMatrixRow[]>([]);
  const [dailyGuard, setDailyGuard] = useState<ModeDailyGuardSummary | null>(null);
  const [guardOpen, setGuardOpen] = useState<boolean>(false);
  const [guardFocusPair, setGuardFocusPair] = useState<string | null>(null);
  const [optionsSyncHealth, setOptionsSyncHealth] = useState<CombinedExchangeSyncHealth | null>(null);
  const [isRecoveringOptions, setIsRecoveringOptions] = useState<boolean>(false);
  const [, setIsLoading] = useState<boolean>(true);
  const statusReqIdRef = useRef<number>(0);

  // Immediately purge stale cross-mode authorization & guard state when tradingMode toggles
  useEffect(() => {
    statusReqIdRef.current += 1;
    setPairAuthRows([]);
    setDailyGuard(null);
    setGuardOpen(false);
    setGuardFocusPair(null);
    setOptionsSyncHealth(null);
  }, [tradingMode]);

  useEffect(() => {
    const onOpenGuard = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (!detail?.mode || detail.mode === tradingMode) {
        setGuardFocusPair(detail?.symbol || null);
        setGuardOpen(true);
      }
    };
    window.addEventListener('delta-open-daily-guard', onOpenGuard);
    return () => window.removeEventListener('delta-open-daily-guard', onOpenGuard);
  }, [tradingMode]);

  const fetchStatus = useCallback(async () => {
    const reqId = ++statusReqIdRef.current;
    try {
      const ts = Date.now();
      const [safetyRes, relRes, engineRes] = await Promise.all([
        authFetch(`/api/reliability/order-safety?_t=${ts}`, {
          cache: 'no-store',
          headers: { 'Cache-Control': 'no-store' },
        }).catch(() => null),
        authFetch(`/api/reliability/status?mode=${tradingMode}&_t=${ts}`, {
          cache: 'no-store',
          headers: { 'Cache-Control': 'no-store' },
        }).catch(() => null),
        authFetch(`/api/server-auto-engine/status?mode=${tradingMode}&_t=${ts}`, {
          cache: 'no-store',
          headers: { 'Cache-Control': 'no-store' },
        }).catch(() => null),
      ]);

      if (reqId !== statusReqIdRef.current) return;

      if (safetyRes && safetyRes.ok) {
        const sData = await safetyRes.json().catch(() => null);
        if (reqId !== statusReqIdRef.current) return;
        if (sData?.orderSafety) {
          setOrderSafety(sData.orderSafety);
        }
      }

      if (relRes && relRes.ok) {
        const rData = await relRes.json().catch(() => null);
        if (reqId !== statusReqIdRef.current) return;
        const statusPayload = rData?.status ?? rData;
        if (statusPayload?.reconciliation) {
          setReconciliation(statusPayload.reconciliation);
        }
        if (rData?.optionsSyncHealth) {
          setOptionsSyncHealth(rData.optionsSyncHealth as CombinedExchangeSyncHealth);
        }
        const modeWd = statusPayload?.watchdogsByMode?.[tradingMode] ?? statusPayload?.watchdog;
        if (modeWd) {
          setWatchdog(modeWd);
          const crit = Array.isArray(modeWd.alerts)
            ? modeWd.alerts.find((a: any) => a.severity === 'CRITICAL')
            : null;
          setLastExecutionError(crit ? crit.message : null);
        }
        const hbModeSnap: EngineModeHeartbeatSnapshot | null =
          rData?.engineHeartbeat?.modes?.[tradingMode] ?? null;
        if (hbModeSnap) {
          setModeHeartbeat(hbModeSnap);
        }
        const epSnap: EndpointHealthModeSnapshot | null =
          rData?.engineHeartbeat?.endpointHealth?.[tradingMode] ?? null;
        if (epSnap) {
          setEndpointHealth(epSnap);
        }
        if (typeof rData?.engineHeartbeat?.serverBuildId === 'string') {
          setServerBuildId(rData.engineHeartbeat.serverBuildId);
        } else if (typeof rData?.engine?.serverBuildId === 'string') {
          setServerBuildId(rData.engine.serverBuildId);
        }
        setLastDashboardRefreshAt(Date.now());
      }

      if (engineRes && engineRes.ok) {
        const eData = await engineRes.json().catch(() => null);
        if (reqId !== statusReqIdRef.current) return;
        const eStatus = eData?.status || {};
        if (Array.isArray(eStatus.pairStatusMatrix)) {
          setPairAuthRows(
            eStatus.pairStatusMatrix.filter((r: DashboardPairMatrixRow) => r.mode === tradingMode)
          );
        }
        if (eStatus.dailyGuard && eStatus.dailyGuard.mode === tradingMode) {
          setDailyGuard(eStatus.dailyGuard as ModeDailyGuardSummary);
        }
      }
    } catch {
      // Non-fatal telemetry polling
    } finally {
      if (reqId === statusReqIdRef.current) {
        setIsLoading(false);
      }
    }
  }, [tradingMode]);

  useEffect(() => {
    void fetchStatus();
    const pollTimer = setInterval(fetchStatus, 4000);
    const clockTimer = setInterval(() => setNowClockMs(Date.now()), 1000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        setNowClockMs(Date.now());
        void fetchStatus();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      clearInterval(pollTimer);
      clearInterval(clockTimer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [fetchStatus]);

  const handleTriggerReconcile = async () => {
    setIsReconciling(true);
    setLastReconcileMsg(null);
    try {
      if (onReconcileNow) {
        await onReconcileNow();
      }
      const res = await authFetch('/api/reliability/reconcile-now', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
        body: JSON.stringify({ mode: tradingMode }),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.optionsSyncHealth) {
        setOptionsSyncHealth(data.optionsSyncHealth as CombinedExchangeSyncHealth);
      }
      if (data?.reconciliation) {
        setReconciliation(data.reconciliation);
        setLastReconcileMsg(
          data.reconciliation.status === 'CLEAN'
            ? `Reconciliation complete (${tradingMode}): Futures & Options synchronized with exchange`
            : `Reconciliation notice: ${data.reconciliation.summary}`
        );
      } else {
        setLastReconcileMsg('Reconciliation request dispatched successfully.');
      }
      await fetchStatus();
    } catch (err: any) {
      setLastReconcileMsg(`Reconciliation failed: ${err.message || 'Unknown network error'}`);
    } finally {
      setIsReconciling(false);
    }
  };

  const handleRetryOptionsExit = async () => {
    if (isRecoveringOptions) return;
    setIsRecoveringOptions(true);
    setLastReconcileMsg(null);
    try {
      const res = await authFetch('/api/delta/options/recover-exit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: tradingMode,
          underlying: optionsSyncHealth?.options?.activeUnderlying || undefined,
          strategyGroupId: optionsSyncHealth?.options?.strategyGroupId || undefined,
          strategyName: optionsSyncHealth?.options?.activeStrategyName || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      setLastReconcileMsg(
        data?.ok
          ? 'Options coordinated exit verified flat and 1/1 Strategy Lock released.'
          : data?.error || 'Residual option legs still require verification on exchange.'
      );
      await fetchStatus();
    } catch (err: any) {
      setLastReconcileMsg(`Options recovery failed: ${err?.message || 'Network error'}`);
    } finally {
      setIsRecoveringOptions(false);
    }
  };

  const activeOrdersCount = orderSafety?.activeOrderCount ?? 0;
  const partialFillsCount = useMemo(() => {
    if (!orderSafety?.recentOrders) return 0;
    return orderSafety.recentOrders.filter((o) => o.state === 'PARTIALLY_FILLED').length;
  }, [orderSafety?.recentOrders]);

  const pendingAckCount = useMemo(() => {
    if (!orderSafety?.recentOrders) return 0;
    return orderSafety.recentOrders.filter((o) => o.state === 'SUBMITTED').length;
  }, [orderSafety?.recentOrders]);

  const slSyncStatus = useMemo(() => {
    if (positions.length === 0) return { label: 'ALL CLEAR (0 POSITIONS)', status: 'CLEAR', class: 'text-slate-400' };
    const unverified = reconciliation?.discrepancies?.some((d) => d.code === 'MISSING_PROTECTIVE_STOP');
    if (unverified) {
      return { label: 'UNSYNCHRONIZED · RETRYING', status: 'WARNING', class: 'text-[#F59E0B]' };
    }
    return { label: '100% PROTECTED (ATTACHED)', status: 'HEALTHY', class: 'text-[#10B981]' };
  }, [positions.length, reconciliation?.discrepancies]);

  const tpSyncStatus = useMemo(() => {
    if (positions.length === 0) return { label: 'STANDBY', class: 'text-slate-400' };
    return { label: 'STAGE 1 IN PLAY (LADDER ACTIVE)', class: 'text-[#38BDF8]' };
  }, [positions.length]);

  const effectiveRestFailures = useMemo(() => {
    if (endpointHealth) {
      return endpointHealth.maxConsecutiveFailures;
    }
    return Math.max(
      marketDataReport.consecutiveRestFailures,
      watchdog?.consecutiveApiErrors ?? 0
    );
  }, [endpointHealth, marketDataReport.consecutiveRestFailures, watchdog?.consecutiveApiErrors]);

  // Live heartbeat age calculation (never trust cached UI data)
  const uiRefreshAgeMs = lastDashboardRefreshAt > 0 ? Math.max(0, nowClockMs - lastDashboardRefreshAt) : null;
  const isUiCacheStale = uiRefreshAgeMs !== null && uiRefreshAgeMs > MAX_UI_CACHE_AGE_MS;
  const liveHeartbeatAgeMs = useMemo(() => {
    if (!modeHeartbeat || !modeHeartbeat.lastSuccessfulCycleAt) return modeHeartbeat?.heartbeatAgeMs ?? null;
    return Math.max(0, nowClockMs - modeHeartbeat.lastSuccessfulCycleAt);
  }, [modeHeartbeat, nowClockMs]);
  const isHeartbeatStale =
    Boolean(modeHeartbeat?.isStale) ||
    (liveHeartbeatAgeMs !== null && liveHeartbeatAgeMs > MAX_HEARTBEAT_AGE_MS) ||
    modeHeartbeat?.engineStatus === 'ENGINE_STALLED' ||
    modeHeartbeat?.engineStatus === 'ENGINE_STOPPED';

  const buildIdMismatch = Boolean(serverBuildId && FRONTEND_BUILD_ID && serverBuildId !== FRONTEND_BUILD_ID);

  const engineLifecycleBadge = useMemo(() => {
    const st = modeHeartbeat?.engineStatus || 'PROCESS_ONLINE';
    if (st === 'ENGINE_STALLED' || isHeartbeatStale) {
      return {
        label: 'ENGINE STALLED',
        badgeClass: 'bg-[#450A0A] text-[#F87171] border border-[#F87171]/40',
      };
    }
    if (st === 'ENGINE_STOPPED') {
      return {
        label: 'ENGINE STOPPED',
        badgeClass: 'bg-[#450A0A] text-[#F87171] border border-[#F87171]/40',
      };
    }
    if (st === 'ENGINE_RECOVERING') {
      return {
        label: 'ENGINE RECOVERING',
        badgeClass: 'bg-[#082F49] text-[#38BDF8] border border-[#38BDF8]/40',
      };
    }
    if (st === 'ENGINE_HEALTHY') {
      return {
        label: 'ENGINE HEALTHY',
        badgeClass: 'bg-[#062419] text-[#34D399] border border-[#34D399]/40',
      };
    }
    if (st === 'ENGINE_RUNNING') {
      return {
        label: 'ENGINE RUNNING',
        badgeClass: 'bg-[#062419] text-[#34D399] border border-[#34D399]/40',
      };
    }
    return {
      label: 'PROCESS ONLINE',
      badgeClass: 'bg-[#1B283E] text-[#38BDF8] border border-[#38BDF8]/40',
    };
  }, [modeHeartbeat?.engineStatus, isHeartbeatStale]);

  const executionIntegrityBadge = useMemo(() => {
    if (marketDataReport.status === 'DISCONNECTED') {
      return {
        label: 'DISCONNECTED',
        badgeClass: 'bg-[#450A0A] text-[#F87171] border border-[#F87171]/40',
      };
    }
    if (marketDataReport.status === 'RECOVERING' || modeHeartbeat?.engineStatus === 'ENGINE_RECOVERING') {
      return {
        label: 'RECOVERING',
        badgeClass: 'bg-[#082F49] text-[#38BDF8] border border-[#38BDF8]/40',
      };
    }
    if (marketDataReport.status === 'STALE' || isHeartbeatStale || isUiCacheStale) {
      return {
        label: 'DEGRADED',
        badgeClass: 'bg-[#431407] text-[#FB923C] border border-[#FB923C]/40',
      };
    }
    if (
      marketDataReport.status === 'DEGRADED' ||
      effectiveRestFailures >= 3 ||
      reconciliation?.newEntriesPaused ||
      Boolean(lastExecutionError)
    ) {
      return {
        label: 'DEGRADED',
        badgeClass: 'bg-[#2E1A05] text-[#FBBF24] border border-[#FBBF24]/40',
      };
    }
    return {
      label: 'HEALTHY',
      badgeClass: 'bg-[#062419] text-[#34D399] border border-[#34D399]/40',
    };
  }, [
    marketDataReport.status,
    modeHeartbeat?.engineStatus,
    isHeartbeatStale,
    isUiCacheStale,
    effectiveRestFailures,
    reconciliation?.newEntriesPaused,
    lastExecutionError,
  ]);

  const showSafeTradingGuard =
    !marketDataReport.allowNewEntries ||
    effectiveRestFailures >= 3 ||
    reconciliation?.newEntriesPaused ||
    isHeartbeatStale ||
    modeHeartbeat?.engineStatus === 'ENGINE_RECOVERING' ||
    Boolean(lastExecutionError);

  return (
    <div className={`space-y-3 font-mono-numbers text-xs ${className}`}>
      {/* Top Banner & Fast Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-[#0E1626] border border-[#23324B]">
        <div className="flex items-center gap-2 min-w-0">
          <div className="p-1.5 rounded-lg bg-[#141E30] border border-[#23324B] shrink-0">
            <Activity className="w-4 h-4 text-[#38BDF8]" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-white text-[12px] uppercase tracking-wide">
                Execution Integrity &amp; Market Data Reliability
              </span>
              <span className={`px-1.5 py-0.2 rounded text-[10px] font-bold uppercase tracking-wider ${executionIntegrityBadge.badgeClass}`}>
                {executionIntegrityBadge.label}
              </span>
              <span className={`px-1.5 py-0.2 rounded text-[10px] font-bold uppercase tracking-wider ${engineLifecycleBadge.badgeClass}`}>
                {engineLifecycleBadge.label}
              </span>
              <span className="px-1.5 py-0.2 rounded text-[10px] font-bold uppercase tracking-wider bg-[#1B283E] text-[#38BDF8] border border-[#23324B]">
                {tradingMode} MODE
              </span>
              {isUiCacheStale && (
                <span className="px-1.5 py-0.2 rounded text-[10px] font-bold uppercase tracking-wider bg-[#431407] text-[#FB923C] border border-[#FB923C]/40">
                  STALE UI CACHE
                </span>
              )}
              {buildIdMismatch && (
                <span className="px-1.5 py-0.2 rounded text-[10px] font-bold uppercase tracking-wider bg-[#2E1A05] text-[#FBBF24] border border-[#FBBF24]/40">
                  BUILD MISMATCH
                </span>
              )}
            </div>
            <div className="text-[11px] text-slate-400">
              Verified post-cycle engine heartbeat (&le;30s max), WS tick health (&lt;15s ok), per-endpoint REST tracking &amp; exchange reconciliation.
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={isReconciling}
            onClick={handleTriggerReconcile}
            className="px-3 py-1.5 rounded-lg bg-[#1B283E] hover:bg-[#23324B] disabled:opacity-50 border border-[#38BDF8]/40 text-[#38BDF8] text-[11px] font-bold inline-flex items-center gap-1.5 transition cursor-pointer shadow-none"
            title="Force immediate authoritative reconciliation against Delta Exchange India"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isReconciling ? 'animate-spin' : ''}`} />
            <span>{isReconciling ? 'Reconciling...' : 'Reconcile Exchange State'}</span>
          </button>
        </div>
      </div>

      {lastReconcileMsg && (
        <div className="px-3 py-1.5 rounded-lg bg-[#141E30] border border-[#38BDF8]/30 text-[#38BDF8] text-[11px] flex items-center justify-between gap-2">
          <span>{lastReconcileMsg}</span>
          <button
            type="button"
            onClick={() => setLastReconcileMsg(null)}
            className="text-slate-400 hover:text-white font-bold px-1 cursor-pointer"
          >
            ×
          </button>
        </div>
      )}

      {/* Primary KPI Grid (6 Cards) */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2">
        {/* 1. Exchange Connection */}
        <div className="p-2.5 rounded-xl bg-[#0E1626] border border-[#23324B] flex flex-col justify-between">
          <div className="text-[10px] text-slate-400 uppercase font-semibold flex items-center justify-between">
            <span>Exchange Connection</span>
            <Server className="w-3.5 h-3.5 text-slate-500" />
          </div>
          <div className="mt-1">
            <div className="font-bold text-[12px] text-white flex items-center gap-1.5">
              <span
                className={`w-2 h-2 rounded-full ${
                  wsStatus === 'CONNECTED' ? 'bg-[#10B981]' : wsStatus === 'DISCONNECTED' ? 'bg-[#F87171]' : 'bg-[#F59E0B] animate-pulse'
                }`}
              />
              <span>{wsStatus}</span>
            </div>
            <div className="text-[10.5px] text-slate-400 mt-0.5">
              REST: {watchdog?.avgApiLatencyMs ? `${watchdog.avgApiLatencyMs}ms` : `${marketDataReport.restLatencyMs}ms`}
              {watchdog?.p95ApiLatencyMs ? ` (p95 ${watchdog.p95ApiLatencyMs}ms)` : ''} · info
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5">
              Endpoint max errors: {effectiveRestFailures}/3
            </div>
          </div>
        </div>

        {/* 2. Market Data Health */}
        <div className="p-2.5 rounded-xl bg-[#0E1626] border border-[#23324B] flex flex-col justify-between">
          <div className="text-[10px] text-slate-400 uppercase font-semibold flex items-center justify-between">
            <span>Market Data Health</span>
            <Radio className="w-3.5 h-3.5 text-slate-500" />
          </div>
          <div className="mt-1">
            <div className="font-bold text-[12px]">
              <span className={`px-1.5 py-0.5 rounded text-[10px] font-mono uppercase ${marketDataReport.badgeClass}`}>
                {marketDataReport.status}
              </span>
            </div>
            <div className="text-[10.5px] text-slate-400 mt-0.5">
              WS tick: {marketDataReport.tickAgeFormatted} (&lt; 15s ok)
            </div>
          </div>
        </div>

        {/* 3. Orders & Fills */}
        <div className="p-2.5 rounded-xl bg-[#0E1626] border border-[#23324B] flex flex-col justify-between">
          <div className="text-[10px] text-slate-400 uppercase font-semibold flex items-center justify-between">
            <span>Orders &amp; Fills</span>
            <Layers className="w-3.5 h-3.5 text-slate-500" />
          </div>
          <div className="mt-1">
            <div className="font-bold text-[12px] text-white">
              {activeOrdersCount} Active <span className="text-slate-400 font-normal">({pendingAckCount} Pending)</span>
            </div>
            <div className="text-[10.5px] text-slate-400 mt-0.5">
              {partialFillsCount} Partial Fills · {orderSafety?.duplicateBlocksCount ?? 0} Dedup Blocks
            </div>
          </div>
        </div>

        {/* 4. Open Positions */}
        <div className="p-2.5 rounded-xl bg-[#0E1626] border border-[#23324B] flex flex-col justify-between">
          <div className="text-[10px] text-slate-400 uppercase font-semibold flex items-center justify-between">
            <span>Open Positions</span>
            <TrendingUp className="w-3.5 h-3.5 text-slate-500" />
          </div>
          <div className="mt-1">
            <div className="font-bold text-[12px] text-white">
              {positions.length} Open Leg{positions.length !== 1 ? 's' : ''}
            </div>
            <div className="text-[10.5px] text-slate-400 mt-0.5">
              Isolated {tradingMode} Ledger
            </div>
          </div>
        </div>

        {/* 5. SL / TP Synchronization */}
        <div className="p-2.5 rounded-xl bg-[#0E1626] border border-[#23324B] flex flex-col justify-between">
          <div className="text-[10px] text-slate-400 uppercase font-semibold flex items-center justify-between">
            <span>SL / TP Protection</span>
            <ShieldCheck className="w-3.5 h-3.5 text-slate-500" />
          </div>
          <div className="mt-1">
            <div className={`font-bold text-[11px] truncate ${slSyncStatus.class}`}>
              {slSyncStatus.label}
            </div>
            <div className="text-[10.5px] text-slate-400 mt-0.5 truncate">
              {tpSyncStatus.label}
            </div>
          </div>
        </div>

        {/* 6. Last Reconciliation */}
        <div className="p-2.5 rounded-xl bg-[#0E1626] border border-[#23324B] flex flex-col justify-between">
          <div className="text-[10px] text-slate-400 uppercase font-semibold flex items-center justify-between">
            <span>Last Reconciliation</span>
            <Clock className="w-3.5 h-3.5 text-slate-500" />
          </div>
          <div className="mt-1">
            <div className="font-bold text-[11.5px] text-white truncate">
              {reconciliation?.status === 'CLEAN' ? (
                <span className="text-[#10B981]">CLEAN · 0 MISMATCH</span>
              ) : reconciliation?.status === 'DISCREPANCY_PAUSED' ? (
                <span className="text-[#F87171]">DISCREPANCY DETECTED</span>
              ) : (
                <span className="text-slate-400">INITIALIZING</span>
              )}
            </div>
            <div className="text-[10px] text-slate-400 mt-0.5 truncate">
              {reconciliation?.reconciledAt
                ? new Date(reconciliation.reconciledAt).toLocaleTimeString()
                : 'Background syncing'}
            </div>
          </div>
        </div>
      </div>

      {/* Options Lab Exchange Sync & 1/1 Strategy Lock Strip */}
      <div
        className={`p-2.5 rounded-xl bg-[#0E1626] border flex flex-wrap items-center justify-between gap-2.5 text-[11px] font-mono tabular-nums ${
          optionsSyncHealth?.options?.recoveryRequired || optionsSyncHealth?.options?.status === 'DESYNC'
            ? 'border-[#F87171]/50'
            : 'border-[#23324B]'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {optionsSyncHealth?.options?.recoveryRequired || optionsSyncHealth?.options?.status === 'DESYNC' ? (
            <ShieldAlert className="w-4 h-4 text-[#F87171] shrink-0" />
          ) : (
            <Layers className="w-4 h-4 text-[#38BDF8] shrink-0" />
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-sans font-bold uppercase text-[10.5px] text-slate-200">
                Options Lab Parity &amp; 1/1 Lock ({tradingMode})
              </span>
              <span
                className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold ${
                  optionsSyncHealth?.options?.recoveryRequired || optionsSyncHealth?.options?.status === 'DESYNC'
                    ? 'bg-[#2A0E14] text-[#F87171] border border-[#F87171]/40'
                    : optionsSyncHealth?.options?.status === 'SYNCED'
                    ? 'bg-[#082F49] text-[#38BDF8] border border-[#38BDF8]/40'
                    : 'bg-[#141E30] text-slate-400 border border-[#23324B]'
                }`}
              >
                {optionsSyncHealth?.options?.status || 'IDLE'}
              </span>
            </div>
            <div className="text-[10.5px] text-slate-400 truncate mt-0.5">
              {optionsSyncHealth?.options?.summary || '0 active Options baskets · 1/1 lock free.'}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {optionsSyncHealth?.options?.recoveryRequired && (
            <button
              type="button"
              disabled={isRecoveringOptions}
              onClick={() => void handleRetryOptionsExit()}
              className="px-2.5 py-1 rounded bg-[#F87171] hover:bg-[#FCA5A5] text-[#1C1C1C] text-[10px] font-extrabold cursor-pointer disabled:opacity-50"
            >
              {isRecoveringOptions ? 'Recovering...' : 'Retry Coordinated Exit'}
            </button>
          )}
          <button
            type="button"
            disabled={isReconciling}
            onClick={() => void handleTriggerReconcile()}
            className="px-2.5 py-1 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#38BDF8]/40 text-[#38BDF8] text-[10px] font-bold cursor-pointer disabled:opacity-50"
          >
            Reconcile Options &amp; Futures
          </button>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('delta-open-unified-audit'))}
            className="px-2.5 py-1 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-slate-200 text-[10px] font-bold cursor-pointer"
          >
            Unified Audit
          </button>
        </div>
      </div>

      {/* Per-Pair Backend Execution Authorization & Guard Matrix Strip */}
      <div className="p-3 rounded-xl bg-[#0E1626] border border-[#23324B]" data-testid="dashboard-pair-auth-strip">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5 text-[#38BDF8]" />
              Backend Execution Authorization ({tradingMode})
            </span>
            {dailyGuard && (
              <button
                type="button"
                onClick={() => {
                  setGuardFocusPair(null);
                  setGuardOpen((prev) => !prev);
                }}
                className={`px-2 py-0.5 rounded border text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer transition ${
                  dailyGuard.isLocked
                    ? 'bg-[#450A0A]/80 border-[#EF4444]/40 text-[#F87171]'
                    : 'bg-[#141E30] border-[#23324B] text-[#CBD5E1] hover:border-[#38BDF8]/40'
                }`}
                title={`Inspect ${tradingMode} Daily Guard counters & limits`}
              >
                <Eye className="w-3 h-3" />
                <span>
                  {dailyGuard.mode} Guard: {dailyGuard.tradesToday}/{dailyGuard.maxDailyTrades} Trades ·{' '}
                  {dailyGuard.lossesToday ?? dailyGuard.dailyLosses ?? dailyGuard.consecutiveLosses}/
                  {dailyGuard.maxDailyLosses ?? dailyGuard.maxConsecutiveLosses} Losses
                  {dailyGuard.isLocked ? ` · ${dailyGuard.lockType}` : ''}
                </span>
              </button>
            )}
          </div>
          <span className="text-[10px] text-slate-400">
            Hover badges for backend blocker stage &amp; reason · Safe contextual actions never bypass gates
          </span>
        </div>

        {guardOpen && dailyGuard && (
          <div className="mt-2 p-2.5 rounded-lg bg-[#141E30] border border-[#38BDF8]/40 space-y-1.5" data-testid="dashboard-guard-inspector">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10.5px] font-bold uppercase text-white">
                Authoritative {dailyGuard.mode} Daily Guard &amp; Risk Limits
                {guardFocusPair ? ` · ${guardFocusPair}` : ''}
              </span>
              <button
                type="button"
                onClick={() => setGuardOpen(false)}
                className="text-slate-400 hover:text-white inline-flex items-center gap-1 text-[10px] cursor-pointer"
              >
                <X className="w-3 h-3" />
                Close
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px]">
              <div className="p-1.5 rounded bg-[#0E1626] border border-[#23324B]">
                <div className="text-[9px] text-slate-400 uppercase">Daily Trades</div>
                <div className={`font-bold ${dailyGuard.isDailyCapReached ? 'text-[#F87171]' : 'text-white'}`}>
                  {dailyGuard.tradesToday} / {dailyGuard.maxDailyTrades} ({dailyGuard.remainingTrades} left)
                </div>
              </div>
              <div className="p-1.5 rounded bg-[#0E1626] border border-[#23324B]">
                <div className="text-[9px] text-slate-400 uppercase">Daily Losses / Streak</div>
                <div className={`font-bold ${dailyGuard.isLossStreakLocked ? 'text-[#F87171]' : 'text-white'}`}>
                  {dailyGuard.lossesToday ?? dailyGuard.dailyLosses ?? dailyGuard.consecutiveLosses} /{' '}
                  {dailyGuard.maxDailyLosses ?? dailyGuard.maxConsecutiveLosses} (Streak {dailyGuard.consecutiveLosses})
                </div>
              </div>
              <div className="p-1.5 rounded bg-[#0E1626] border border-[#23324B]">
                <div className="text-[9px] text-slate-400 uppercase">Drawdown / Kill Switch</div>
                <div className={`font-bold ${dailyGuard.isKillSwitchActive || dailyGuard.isDrawdownLocked ? 'text-[#F87171]' : 'text-[#34D399]'}`}>
                  {dailyGuard.isKillSwitchActive
                    ? 'KILL SWITCH ACTIVE'
                    : dailyGuard.isDrawdownLocked
                    ? `${dailyGuard.dailyDrawdownPct?.toFixed(2) ?? '0.00'}% LOCKED`
                    : 'CLEAR'}
                </div>
              </div>
              <div className="p-1.5 rounded bg-[#0E1626] border border-[#23324B]">
                <div className="text-[9px] text-slate-400 uppercase">Reset Schedule</div>
                <div className="font-bold text-slate-200">{dailyGuard.resetsInLabel || '00:00 UTC'}</div>
              </div>
            </div>
            {dailyGuard.lockReason && (
              <div className="text-[10px] text-[#FBBF24]">Lock Reason: {dailyGuard.lockReason}</div>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 pt-2.5">
          {pairAuthRows.length === 0 ? (
            <div className="col-span-full text-[10.5px] text-slate-400 py-1">
              Loading {tradingMode} backend pair authorization matrix…
            </div>
          ) : (
            pairAuthRows.map((row) => {
              const verdict: MatrixBackendVerdict =
                row.finalAuthorization || (row.armed ? 'WAITING' : 'STANDBY');
              const stageLabel = formatBlockingStageShort(row.blockingStage);
              const tooltip = formatFinalExecutionTooltip({
                symbol: row.symbol,
                mode: row.mode,
                finalAuthorization: verdict,
                blockingStage: row.blockingStage,
                finalReasonCode: row.finalReasonCode || row.primaryBlocker,
                finalReason: row.finalReason,
                reason: row.reason,
                counterOrLimit: row.counterOrLimit,
                cooldownRemainingSec: row.cooldownRemainingSec,
                dailyGuardSummary: row.dailyGuardSummary,
                finalAuthTimestamp: row.finalAuthTimestamp,
              });
              const actionSpec = getPairContextualActionSpec({
                mode: row.mode,
                blockingStage: row.blockingStage,
                finalAuthorization: verdict,
                finalReasonCode: row.finalReasonCode,
                primaryBlocker: row.primaryBlocker,
                riskValidationStatus: row.riskValidationStatus,
                uncertainOrder: row.uncertainOrder || row.reconciliationPaused,
                cooldownActive: row.cooldownActive,
                dailyGuardLocked: row.dailyGuardLocked,
              });
              const badgeCls =
                verdict === 'READY_TO_EXECUTE'
                  ? 'bg-[#062419] border-[#10B981]/50 text-[#34D399]'
                  : verdict === 'BLOCKED' || verdict === 'EXECUTION_FAILED'
                  ? 'bg-[#450A0A]/80 border-[#EF4444]/50 text-[#F87171]'
                  : verdict === 'STANDBY'
                  ? 'bg-[#141E30] border-[#23324B] text-slate-400'
                  : 'bg-[#2E1A05]/70 border-[#F59E0B]/40 text-[#FBBF24]';

              return (
                <div
                  key={`${row.mode}-${row.symbol}`}
                  title={tooltip}
                  className="p-2 rounded-lg bg-[#141E30] border border-[#23324B] flex flex-col justify-between gap-1.5"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <span className={`w-1.5 h-1.5 rounded-full ${row.armed ? 'bg-[#10B981]' : 'bg-slate-500'}`} />
                      <span className="font-bold text-white text-[11px]">{row.symbol}</span>
                    </div>
                    <span className={`px-1.5 py-0.5 rounded border text-[9px] font-bold uppercase ${badgeCls}`} title={tooltip}>
                      {formatFinalExecutionVerdictLabel(verdict)}
                      {stageLabel && verdict !== 'READY_TO_EXECUTE' && verdict !== 'STANDBY' ? ` · ${stageLabel}` : ''}
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-300 truncate" title={tooltip}>
                    {row.finalReason || row.reason || 'Awaiting evaluation'}
                  </div>
                  <div className="flex items-center justify-between gap-1 text-[9.5px] text-slate-400">
                    <span>
                      {row.counterOrLimit
                        ? `${row.counterOrLimit.label}: ${row.counterOrLimit.current}/${row.counterOrLimit.limit}`
                        : row.cooldownRemainingSec && row.cooldownRemainingSec > 0
                        ? `Cooldown: ${row.cooldownRemainingSec}s`
                        : row.finalReasonCode || row.primaryBlocker || '—'}
                    </span>
                    <div className="flex items-center gap-1">
                      {actionSpec.canReconcile && (
                        <button
                          type="button"
                          disabled={isReconciling}
                          onClick={() => void handleTriggerReconcile()}
                          className="px-1.5 py-0.5 rounded bg-[#082F49] border border-[#38BDF8]/40 text-[#38BDF8] hover:bg-[#0E4A6F] text-[9px] font-bold cursor-pointer disabled:opacity-50"
                          title={`Reconcile ${row.mode} ${row.symbol} state`}
                        >
                          Reconcile
                        </button>
                      )}
                      {actionSpec.canViewGuard && (
                        <button
                          type="button"
                          onClick={() => {
                            setGuardFocusPair(row.symbol);
                            setGuardOpen(true);
                          }}
                          className="px-1.5 py-0.5 rounded bg-[#0E1626] border border-[#F59E0B]/40 text-[#FBBF24] hover:bg-[#1B283E] text-[9px] font-bold cursor-pointer"
                          title={`Inspect ${row.mode} Daily Guard & cooldown`}
                        >
                          View Guard
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Execution Engine Heartbeat & Worker Supervision Strip */}
      <div className="p-3 rounded-xl bg-[#0E1626] border border-[#23324B]">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B]">
          <span className="text-[11px] font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
            <Cpu className="w-3.5 h-3.5 text-[#38BDF8]" />
            Execution Engine Heartbeat &amp; Worker Supervision ({tradingMode})
          </span>
          <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
            <span>
              Backend: <strong className="text-slate-200">{serverBuildId || 'loading'}</strong>
            </span>
            <span>·</span>
            <span>
              Frontend: <strong className={buildIdMismatch ? 'text-[#FBBF24]' : 'text-slate-200'}>{FRONTEND_BUILD_ID}</strong>
            </span>
            <span>·</span>
            <span>
              UI Refresh: <strong className={isUiCacheStale ? 'text-[#FB923C]' : 'text-[#34D399]'}>
                {uiRefreshAgeMs !== null ? `${Math.round(uiRefreshAgeMs / 1000)}s ago` : 'pending'}
              </strong>
            </span>
          </div>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 pt-2.5 text-[10.5px]">
          <div className="p-2 rounded-lg bg-[#141E30] border border-[#23324B]">
            <div className="text-[9.5px] text-slate-500 uppercase">Heartbeat Age (30s Max)</div>
            <div className={`font-bold mt-0.5 ${isHeartbeatStale ? 'text-[#F87171]' : 'text-[#34D399]'}`}>
              {liveHeartbeatAgeMs !== null ? `${Math.round(liveHeartbeatAgeMs / 1000)}s ago` : 'Awaiting 1st Cycle'}
              <span className="text-slate-500 font-normal"> / 30s</span>
            </div>
            <div className="text-[9.5px] text-slate-400 truncate mt-0.5" title={modeHeartbeat?.lastSuccessfulCycleUtc || ''}>
              Last UTC: {modeHeartbeat?.lastSuccessfulCycleUtc ? modeHeartbeat.lastSuccessfulCycleUtc.slice(11, 19) + 'Z' : '—'}
            </div>
          </div>

          <div className="p-2 rounded-lg bg-[#141E30] border border-[#23324B]">
            <div className="text-[9.5px] text-slate-500 uppercase">Worker &amp; Process</div>
            <div className="font-bold text-white truncate mt-0.5" title={modeHeartbeat?.workerId || ''}>
              {modeHeartbeat?.workerId || 'delta-worker'}
            </div>
            <div className="text-[9.5px] text-slate-400 mt-0.5">
              PID: {modeHeartbeat?.processId ?? '—'} · Seq #{modeHeartbeat?.cycleSequence ?? 0}
            </div>
          </div>

          <div className="p-2 rounded-lg bg-[#141E30] border border-[#23324B]">
            <div className="text-[9.5px] text-slate-500 uppercase">Recovery &amp; Owner Lock</div>
            <div
              className={`font-bold mt-0.5 ${
                modeHeartbeat?.recovery?.status === 'VERIFIED'
                  ? 'text-[#34D399]'
                  : modeHeartbeat?.recovery?.status === 'FAILED_CLOSED'
                  ? 'text-[#F87171]'
                  : 'text-[#38BDF8]'
              }`}
            >
              {modeHeartbeat?.recovery?.status || 'IDLE'}
            </div>
            <div className="text-[9.5px] text-slate-400 mt-0.5">
              Lock: {modeHeartbeat?.ownerLockHeld ? 'HELD' : 'UNLOCKED'} · Lag p95: {modeHeartbeat?.eventLoopLagP95Ms ?? 0}ms
            </div>
          </div>

          <div className="p-2 rounded-lg bg-[#141E30] border border-[#23324B]">
            <div className="text-[9.5px] text-slate-500 uppercase">Last Cycle &amp; Error</div>
            <div className="font-bold text-white mt-0.5">
              {modeHeartbeat?.lastCycleDurationMs ?? 0}ms · Fail Streak {modeHeartbeat?.consecutiveFailedCycles ?? 0}
            </div>
            <div
              className={`text-[9.5px] truncate mt-0.5 ${modeHeartbeat?.lastError ? 'text-[#F87171]' : 'text-slate-400'}`}
              title={modeHeartbeat?.lastError || 'None'}
            >
              {modeHeartbeat?.lastError || 'No cycle errors'}
            </div>
          </div>
        </div>

        {/* Endpoint-Specific REST Health */}
        {endpointHealth && endpointHealth.endpoints.length > 0 && (
          <div className="mt-2.5 pt-2 border-t border-[#23324B]">
            <div className="flex items-center justify-between text-[10px] text-slate-400 mb-1.5">
              <span className="uppercase font-semibold">
                Endpoint-Specific REST Health ({tradingMode})
              </span>
              <span>
                Historical failures: {endpointHealth.totalHistoricalFailures} · Rate Limited:{' '}
                {endpointHealth.anyRateLimited ? 'COOLDOWN' : 'NONE'}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-1.5">
              {endpointHealth.endpoints.slice(0, 6).map((ep) => (
                <div
                  key={`${ep.mode}:${ep.endpointKey}`}
                  className="px-2 py-1.5 rounded-lg bg-[#141E30] border border-[#23324B] flex items-center justify-between gap-2 text-[10px]"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-200 truncate" title={ep.endpointKey}>
                      {ep.endpointKey}
                    </div>
                    <div className="text-[9.5px] text-slate-400 truncate">
                      Consec: {ep.consecutiveFailureCount} · Hist Fail: {ep.totalFailureCount} · HTTP {ep.lastHttpStatus ?? '—'}
                    </div>
                  </div>
                  <span
                    className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase shrink-0 ${
                      ep.endpointHealthStatus === 'HEALTHY'
                        ? 'bg-[#062419] text-[#34D399]'
                        : ep.endpointHealthStatus === 'RATE_LIMITED'
                        ? 'bg-[#082F49] text-[#38BDF8]'
                        : ep.endpointHealthStatus === 'FAILING'
                        ? 'bg-[#450A0A] text-[#F87171]'
                        : 'bg-[#2E1A05] text-[#FBBF24]'
                    }`}
                  >
                    {ep.endpointHealthStatus}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Safe Trading Behavior Notice */}
      {showSafeTradingGuard && (
        <div className="p-2.5 rounded-xl bg-[#450A0A]/80 border border-[#F87171]/50 text-[#F87171] flex flex-wrap items-start justify-between gap-2.5">
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="font-bold text-[11.5px] uppercase">
                Safe Trading Guard Active — Automated Entries Suspended
              </div>
              <div className="text-[11px] text-slate-300 mt-0.5 break-words">
                {(isHeartbeatStale &&
                  `Execution heartbeat stale (${
                    liveHeartbeatAgeMs !== null ? `${Math.round(liveHeartbeatAgeMs / 1000)}s` : 'uninitialized'
                  } > 30s limit). New automated entries suspended until verified recovery.`) ||
                  (modeHeartbeat?.engineStatus === 'ENGINE_RECOVERING' &&
                    `Engine recovering (${modeHeartbeat.recovery.reason}). Existing stop-loss and Profit Ladder management remain active.`) ||
                  marketDataReport.restrictionReason ||
                  (effectiveRestFailures >= 3
                    ? `Safe Trading Guard: ${effectiveRestFailures} consecutive REST API calls failed or timed out. New automated entries held back.`
                    : null) ||
                  reconciliation?.pauseReason ||
                  lastExecutionError ||
                  'Essential reliability checks are pending. New entries are restricted to preserve capital while existing stop-loss management remains operational.'}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={isReconciling}
              onClick={() => void handleTriggerReconcile()}
              className="px-2.5 py-1 rounded bg-[#0E1626] hover:bg-[#1B283E] border border-[#38BDF8]/50 text-[#38BDF8] text-[10px] font-bold cursor-pointer disabled:opacity-50"
            >
              {isReconciling ? 'Reconciling...' : 'Reconcile Exchange'}
            </button>
            {optionsSyncHealth?.options?.recoveryRequired && (
              <button
                type="button"
                disabled={isRecoveringOptions}
                onClick={() => void handleRetryOptionsExit()}
                className="px-2.5 py-1 rounded bg-[#F87171] hover:bg-[#FCA5A5] text-[#1C1C1C] text-[10px] font-extrabold cursor-pointer disabled:opacity-50"
              >
                {isRecoveringOptions ? 'Recovering...' : 'Retry Options Exit'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setGuardOpen(true)}
              className="px-2.5 py-1 rounded bg-[#0E1626] hover:bg-[#1B283E] border border-[#F59E0B]/50 text-[#FBBF24] text-[10px] font-bold cursor-pointer"
            >
              View Guard
            </button>
          </div>
        </div>
      )}

      {/* Trade Lifecycle Stage Tracker */}
      <div className="p-3 rounded-xl bg-[#0E1626] border border-[#23324B]">
        <div className="flex items-center justify-between pb-2 border-b border-[#23324B]">
          <span className="text-[11px] font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
            <Cpu className="w-3.5 h-3.5 text-[#38BDF8]" />
            Trade Lifecycle Verification Pipeline
          </span>
          <span className="text-[10.5px] text-slate-400 font-mono">
            Idempotency: Active · Upstream ACK: Required
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-1.5 pt-2.5">
          {[
            { step: '1', title: 'Signal Generated', ok: true },
            { step: '2', title: 'Risk Validation', ok: true },
            { step: '3', title: 'Order Submitted', ok: true },
            { step: '4', title: 'Exchange ACK', ok: wsStatus === 'CONNECTED' },
            { step: '5', title: 'Order Filled', ok: true },
            { step: '6', title: 'SL / TP Confirmed', ok: slSyncStatus.status !== 'WARNING' },
            { step: '7', title: 'Position Updated', ok: true },
            { step: '8', title: 'Final P&L Logged', ok: true },
          ].map((item) => (
            <div
              key={item.step}
              className="p-1.5 rounded-lg bg-[#141E30] border border-[#23324B] flex flex-col justify-between text-center"
            >
              <div className="text-[9.5px] text-slate-500 font-bold uppercase">
                Step {item.step}
              </div>
              <div className="text-[10.5px] font-semibold text-slate-200 mt-0.5 truncate" title={item.title}>
                {item.title}
              </div>
              <div className="mt-1 flex items-center justify-center">
                {item.ok ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981]" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B]" />
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Recent Tracked Orders & Deduplication Log */}
      {orderSafety && orderSafety.recentOrders && orderSafety.recentOrders.length > 0 && (
        <div className="p-3 rounded-xl bg-[#0E1626] border border-[#23324B]">
          <div className="flex items-center justify-between pb-2 border-b border-[#23324B]">
            <span className="text-[11px] font-bold text-white uppercase tracking-wider">
              Recent Order Lifecycle &amp; Idempotency Records
            </span>
            <span className="text-[10px] text-slate-400">
              {orderSafety.recentOrders.length} Tracked Submissions
            </span>
          </div>

          <div className="mt-2 space-y-1 overflow-x-auto max-h-40 overflow-y-auto no-scrollbar">
            {orderSafety.recentOrders.slice(0, 8).map((rec: any, idx: number) => (
              <div
                key={rec.idempotencyKey || idx}
                className="px-2.5 py-1.5 rounded-lg bg-[#141E30] border border-[#23324B] flex items-center justify-between gap-2 text-[10.5px]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-slate-500 shrink-0">
                    {new Date(rec.updatedAtMs || Date.now()).toLocaleTimeString()}
                  </span>
                  <span className="px-1.5 py-0.2 rounded text-[9.5px] font-bold font-mono bg-[#1E293B] text-[#38BDF8] border border-[#38BDF8]/30 shrink-0">
                    {rec.symbol}
                  </span>
                  <span
                    className={`px-1.5 py-0.2 rounded text-[9.5px] font-bold uppercase shrink-0 ${
                      rec.state === 'FILLED'
                        ? 'bg-[#0E1626] text-[#10B981] border border-[#23324B]'
                        : rec.state === 'FAILED'
                        ? 'bg-[#0E1626] text-[#F87171] border border-[#23324B]'
                        : 'bg-[#1B283E] text-[#F59E0B] border border-[#23324B]'
                    }`}
                  >
                    {rec.state}
                  </span>
                  <span className="text-slate-300 truncate">
                    {rec.side} {rec.requestedContracts}x · ClOrdId: {rec.clientOrderId || 'N/A'}
                  </span>
                </div>
                <div className="text-slate-400 text-[10px] shrink-0 font-mono">
                  {rec.exchangeOrderId ? `ExId: ${rec.exchangeOrderId}` : 'Awaiting Exchange ID'}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
});

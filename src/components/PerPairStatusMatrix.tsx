import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  RefreshCw,
  ShieldAlert,
  CheckCircle2,
  Clock,
  PauseCircle,
  Activity,
  ChevronDown,
  ChevronRight,
  BarChart3,
  ListChecks,
  AlertTriangle,
  Shield,
  RotateCcw,
  Eye,
  X,
} from 'lucide-react';
import { TradingMode } from '../types';
import type {
  FinalExecutionBlockingStage,
  FinalExecutionChecksBreakdown,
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
import { authFetch } from '../services/firebaseClient';

export interface PairStatusMatrixRow {
  symbol: string;
  mode: 'PAPER' | 'LIVE';
  armed: boolean;
  strategyMode: string;
  autoRegimeEnabled: boolean;
  regimePhase: string | null;
  adx14: number | null;
  cpr5mWidthPct?: number | null;
  crtSweepStatus?: string | null;
  directionalBias: string | null;
  signalDirection?: string | null;
  confidenceScore?: number | null;
  entryConfirmation?: string | null;
  dataHealth?: string | null;
  signalStatus?: string | null;
  executionReadiness?: string | null;
  lastError?: string | null;
  riskValidationStatus?: string | null;
  diagnosticState: string;
  primaryBlocker: string;
  reason: string;
  finalAuthorization?: MatrixBackendVerdict;
  blockingStage?: FinalExecutionBlockingStage;
  finalReasonCode?: string | null;
  finalReason?: string | null;
  counterOrLimit?: FinalExecutionCounterOrLimit | null;
  finalChecks?: FinalExecutionChecksBreakdown | null;
  finalAuthTimestamp?: number | null;
  orderSubmitted?: boolean;
  dailyGuardLocked?: boolean;
  dailyGuardSummary?: string | null;
  reconciliationPaused?: boolean;
  routingReason?: string | null;
  skippedTiers?: string[];
  triggerState?: string;
  lastReasonCode?: string | null;
  uncertainOrder?: boolean;
  cooldownActive?: boolean;
  cooldownRemainingSec?: number;
  lastSwitchedAt?: number | null;
  passedCount: number | null;
  requiredCount: number | null;
  nextCandleCloseUtc: string | null;
  updatedAt: number | null;
}

export interface TriggerDiagnosticRow {
  id: string;
  mode: 'PAPER' | 'LIVE';
  symbol: string;
  strategyId: string;
  signalId: string | null;
  setupId: string | null;
  executionId: string | null;
  decision: string;
  reasonCode: string;
  reason: string;
  triggerState: string;
  timestampMs: number;
}

export interface StrategyMetricRow {
  strategyId: string;
  mode: 'PAPER' | 'LIVE';
  totalSignals: number;
  confirmedSignals: number;
  rejectedSignals: number;
  executedTrades: number;
  duplicateAttemptsBlocked: number;
  avgSignalToOrderLatencyMs: number | null;
  orderRejectionRatePct: number;
  avgSlippagePct: number;
  totalFeesUsd: number;
  netPnlUsd: number;
  profitFactor: number | null;
  maxDrawdownUsd: number;
  expectancyUsd: number;
}

export interface SignalQualityRegimeRow {
  strategyId: string;
  mode: 'PAPER' | 'LIVE';
  marketRegime: string;
  sampleCount: number;
  confirmedCount: number;
  executedCount: number;
  rejectedCount: number;
  avgConfidence: number;
  avgLatencyMs: number | null;
  avgSlippagePct: number;
  netPnlUsd: number;
  expectancyUsd: number;
  recommendationNote: string;
  autoMutatesTradingIntelligence: boolean;
}

export interface EnhancementFlagsState {
  marketDataHealthMonitor: boolean;
  orderPositionReconciliation: boolean;
  signalConflictResolver: boolean;
  perPairAutoModeSafety: boolean;
  adaptiveAutoRegimeTransition: boolean;
  smartEntryTiming: boolean;
  marketConditionProtection: boolean;
  signalQualityFeedback: boolean;
  triggerHealthDashboard: boolean;
  shadowLiveEnabled: boolean;
  liveModifiedExecutionAuthorized: boolean;
  configVersion: string;
  lastRollbackAtMs: number | null;
}

interface PerPairStatusMatrixProps {
  tradingMode: TradingMode;
  selectedSymbol?: string;
  onSelectSymbol?: (symbol: string) => void;
}

type MatrixSubTab = 'MATRIX' | 'TRIGGER_LOG' | 'METRICS' | 'SAFETY';

function formatStrategyShort(mode: string): string {
  const s = String(mode || '').toUpperCase();
  if (s.includes('SMC') || s.includes('FVG')) return 'SMC FVG';
  if (s.includes('PA_SNIPER') || s.includes('PA SNIPER') || s.includes('CAMARILLA') || s.includes('SNAPBACK') || s.includes('25')) return '$25 PA';
  if (s.includes('EMA_9_21') || s.includes('MICRO') || s.includes('15')) return '$15 MICRO';
  return '$50 SWING';
}

function normalizeStrategyContextId(mode: string): string {
  const s = String(mode || '').toUpperCase();
  if (s.includes('SMC') || s.includes('FVG')) return 'SMC_FVG_SWEEP';
  if (s.includes('PA_SNIPER') || s.includes('PA SNIPER')) return 'PA_SNIPER_25';
  if (s.includes('CAMARILLA') || s.includes('SNAPBACK') || s.includes('25')) return 'PA_SNIPER_25';
  if (s.includes('EMA_9_21') || s.includes('MICRO') || s.includes('15')) return 'EMA_9_21_MOMENTUM_5M';
  return 'UNIFIED_MTF_PULLBACK';
}

function formatAge(ts: number | null | undefined): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return '—';
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  return `${hr}h ago`;
}

function formatCooldown(sec: number | undefined): string {
  if (!sec || sec <= 0) return '—';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

function formatTimeUtc(ts: number): string {
  try {
    return new Date(ts).toISOString().slice(11, 19) + 'Z';
  } catch {
    return '—';
  }
}

function getBlockerTone(state: string, blocker: string): { badge: string; icon: React.ReactNode } {
  const st = String(state || '').toUpperCase();
  const bl = String(blocker || '').toUpperCase();
  if (st === 'READY' || st === 'EXECUTED' || st === 'MANAGING' || bl === 'NONE' || bl === 'APPROVED') {
    return {
      badge: 'bg-[#10B981]/15 border-[#10B981]/40 text-[#34D399]',
      icon: <CheckCircle2 className="w-3 h-3 text-[#10B981] shrink-0" />,
    };
  }
  if (
    st === 'BLOCKED' ||
    st === 'RECONCILIATION_REQUIRED' ||
    st === 'EXECUTION_FAILED' ||
    bl === 'KILL_SWITCH' ||
    bl === 'DAILY_DRAWDOWN_LIMIT' ||
    bl === 'CONSECUTIVE_SL_LOCK' ||
    bl === 'API_KEY_REQUIRED' ||
    bl.includes('ERROR') ||
    bl.includes('REJECTED') ||
    bl === 'RECONCILIATION_REQUIRED'
  ) {
    return {
      badge: 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#F87171]',
      icon: <ShieldAlert className="w-3 h-3 text-[#F87171] shrink-0" />,
    };
  }
  if (st === 'STANDBY' || bl === 'NOT_ARMED') {
    return {
      badge: 'bg-[#1B283E] border-[#23324B] text-[#94A3B8]',
      icon: <PauseCircle className="w-3 h-3 text-[#64748B] shrink-0" />,
    };
  }
  return {
    badge: 'bg-[#F59E0B]/15 border-[#F59E0B]/40 text-[#FBBF24]',
    icon: <Clock className="w-3 h-3 text-[#F59E0B] shrink-0" />,
  };
}

function getTriggerStateClass(state: string | undefined): string {
  const s = String(state || 'IDLE').toUpperCase();
  if (s === 'MANAGING' || s === 'TRIGGERED' || s === 'ORDER_SUBMITTED') return 'text-[#34D399]';
  if (s === 'RECONCILIATION_REQUIRED' || s === 'EXECUTION_FAILED' || s === 'REJECTED') return 'text-[#F87171]';
  if (s === 'COOLDOWN' || s === 'CONFIRMING' || s === 'READY' || s === 'RISK_VALIDATION') return 'text-[#FBBF24]';
  return 'text-[#94A3B8]';
}

function getBackendVerdictStyle(verdict?: MatrixBackendVerdict | string | null): {
  badgeClass: string;
  dotClass: string;
} {
  const v = String(verdict || '').toUpperCase();
  if (v === 'READY_TO_EXECUTE' || v === 'READY') {
    return {
      badgeClass: 'bg-[#062419] border-[#10B981]/50 text-[#34D399]',
      dotClass: 'bg-[#10B981]',
    };
  }
  if (v === 'EXECUTION_FAILED' || v === 'BLOCKED') {
    return {
      badgeClass: 'bg-[#450A0A]/80 border-[#EF4444]/50 text-[#F87171]',
      dotClass: 'bg-[#F87171]',
    };
  }
  if (v === 'STANDBY') {
    return {
      badgeClass: 'bg-[#141E30] border-[#23324B] text-[#94A3B8]',
      dotClass: 'bg-[#64748B]',
    };
  }
  return {
    badgeClass: 'bg-[#2E1A05]/70 border-[#F59E0B]/40 text-[#FBBF24]',
    dotClass: 'bg-[#F59E0B]',
  };
}

export const PerPairStatusMatrix: React.FC<PerPairStatusMatrixProps> = ({
  tradingMode,
  selectedSymbol,
  onSelectSymbol,
}) => {
  const [viewMode, setViewMode] = useState<'PAPER' | 'LIVE'>(
    tradingMode === 'PAPER' ? 'PAPER' : 'LIVE'
  );
  const [subTab, setSubTab] = useState<MatrixSubTab>('MATRIX');
  const [rows, setRows] = useState<PairStatusMatrixRow[]>([]);
  const [dailyGuard, setDailyGuard] = useState<ModeDailyGuardSummary | null>(null);
  const [guardInspectorOpen, setGuardInspectorOpen] = useState<boolean>(false);
  const [guardInspectorPair, setGuardInspectorPair] = useState<string | null>(null);
  const [reconcileBanner, setReconcileBanner] = useState<string | null>(null);
  const [triggerLogs, setTriggerLogs] = useState<TriggerDiagnosticRow[]>([]);
  const [duplicateBlocks, setDuplicateBlocks] = useState<number>(0);
  const [metrics, setMetrics] = useState<StrategyMetricRow[]>([]);
  const [regimeQuality, setRegimeQuality] = useState<SignalQualityRegimeRow[]>([]);
  const [flags, setFlags] = useState<EnhancementFlagsState | null>(null);
  const [rollbackBusy, setRollbackBusy] = useState<boolean>(false);
  const [cprThresholdPct, setCprThresholdPct] = useState<number>(0.4);
  const [autoRegimeEnabled, setAutoRegimeEnabled] = useState<boolean>(true);
  const [expandedSymbol, setExpandedSymbol] = useState<string | null>(null);
  const [reconcilingSymbol, setReconcilingSymbol] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [metricsLoading, setMetricsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [lastFetchedAt, setLastFetchedAt] = useState<number | null>(null);

  // Race-safe request counters so delayed prior-mode responses are discarded immediately
  const matrixReqIdRef = useRef<number>(0);
  const metricsReqIdRef = useRef<number>(0);

  useEffect(() => {
    setViewMode(tradingMode === 'PAPER' ? 'PAPER' : 'LIVE');
  }, [tradingMode]);

  // Clear previous mode data immediately when switching PAPER <-> LIVE
  const handleSwitchMode = useCallback((nextMode: 'PAPER' | 'LIVE') => {
    if (nextMode === viewMode) return;
    matrixReqIdRef.current += 1;
    metricsReqIdRef.current += 1;
    setRows([]);
    setDailyGuard(null);
    setGuardInspectorOpen(false);
    setGuardInspectorPair(null);
    setReconcileBanner(null);
    setTriggerLogs([]);
    setMetrics([]);
    setRegimeQuality([]);
    setDuplicateBlocks(0);
    setExpandedSymbol(null);
    setError(null);
    setViewMode(nextMode);
  }, [viewMode]);

  const fetchMatrix = useCallback(async (modeToLoad: 'PAPER' | 'LIVE') => {
    const reqId = ++matrixReqIdRef.current;
    setLoading(true);
    try {
      const res = await authFetch(`/api/server-auto-engine/status?mode=${modeToLoad}`, {
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (reqId !== matrixReqIdRef.current) return;

      const status = json?.status || {};
      const nextRows: PairStatusMatrixRow[] = (
        Array.isArray(status.pairStatusMatrix) ? status.pairStatusMatrix : []
      ).filter((r: PairStatusMatrixRow) => r.mode === modeToLoad);
      const nextLogs: TriggerDiagnosticRow[] = (
        Array.isArray(status.triggerDiagnostics) ? status.triggerDiagnostics : []
      ).filter((d: TriggerDiagnosticRow) => d.mode === modeToLoad);

      setRows(nextRows);
      setDailyGuard(
        status.dailyGuard && status.dailyGuard.mode === modeToLoad
          ? (status.dailyGuard as ModeDailyGuardSummary)
          : null
      );
      setTriggerLogs(nextLogs.slice().reverse());
      setDuplicateBlocks(Number(status.triggerDuplicateBlocks || 0));
      if (typeof status.autoRegimeCprThresholdPct === 'number') {
        setCprThresholdPct(status.autoRegimeCprThresholdPct);
      }
      if (typeof status.autoRegimeEnabled === 'boolean') {
        setAutoRegimeEnabled(status.autoRegimeEnabled);
      }
      setLastFetchedAt(Date.now());
      setError(null);
    } catch (err: any) {
      if (reqId !== matrixReqIdRef.current) return;
      setError(err?.message || 'Unable to load per-pair status');
    } finally {
      if (reqId === matrixReqIdRef.current) setLoading(false);
    }
  }, []);

  const fetchMetrics = useCallback(async (modeToLoad: 'PAPER' | 'LIVE') => {
    const reqId = ++metricsReqIdRef.current;
    setMetricsLoading(true);
    try {
      const [metricsRes, qualityRes] = await Promise.all([
        authFetch(`/api/diagnostics/strategy-metrics?mode=${modeToLoad}`, { cache: 'no-store' }),
        authFetch(`/api/diagnostics/signal-quality?mode=${modeToLoad}`, { cache: 'no-store' }),
      ]);
      if (!metricsRes.ok) throw new Error(`HTTP ${metricsRes.status}`);
      const json = await metricsRes.json();
      const qJson = qualityRes.ok ? await qualityRes.json().catch(() => ({})) : {};
      if (reqId !== metricsReqIdRef.current) return;
      const list: StrategyMetricRow[] = (Array.isArray(json?.metrics) ? json.metrics : []).filter(
        (m: StrategyMetricRow) => m.mode === modeToLoad
      );
      const qList: SignalQualityRegimeRow[] = (
        Array.isArray(qJson?.regimeSummaries) ? qJson.regimeSummaries : []
      ).filter((r: SignalQualityRegimeRow) => r.mode === modeToLoad);
      setMetrics(list);
      setRegimeQuality(qList);
      if (typeof json?.duplicateBlocks === 'number') {
        setDuplicateBlocks(json.duplicateBlocks);
      }
    } catch (err: any) {
      if (reqId !== metricsReqIdRef.current) return;
      setError(err?.message || 'Unable to load strategy metrics');
    } finally {
      if (reqId === metricsReqIdRef.current) setMetricsLoading(false);
    }
  }, []);

  const fetchFlags = useCallback(async () => {
    try {
      const res = await authFetch('/api/diagnostics/feature-flags', { cache: 'no-store' });
      if (!res.ok) return;
      const json = await res.json();
      if (json?.flags) setFlags(json.flags);
    } catch {}
  }, []);

  const handleSafeRollback = useCallback(async () => {
    setRollbackBusy(true);
    try {
      const res = await authFetch('/api/diagnostics/feature-flags/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Operator safe rollback from Trigger Health Dashboard' }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.success) throw new Error(json?.error || `HTTP ${res.status}`);
      if (json?.flags) setFlags(json.flags);
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Rollback failed');
    } finally {
      setRollbackBusy(false);
    }
  }, []);

  const handleReconcile = useCallback(
    async (
      row: PairStatusMatrixRow,
      resolvedStatus: 'ACCEPTED_OPEN' | 'NOT_ACCEPTED'
    ) => {
      setReconcilingSymbol(row.symbol);
      try {
        const res = await authFetch('/api/diagnostics/trigger/reconcile', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            mode: viewMode,
            symbol: row.symbol,
            strategyId: normalizeStrategyContextId(row.strategyMode),
            resolvedStatus,
            note: `Resolved via diagnostics UI as ${resolvedStatus}`,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json?.success) {
          throw new Error(json?.error || `HTTP ${res.status}`);
        }
        await fetchMatrix(viewMode);
        setReconcileBanner(`${viewMode} ${row.symbol} trigger state reconciled (${resolvedStatus}).`);
      } catch (err: any) {
        setError(err?.message || 'Reconciliation failed');
      } finally {
        setReconcilingSymbol(null);
      }
    },
    [viewMode, fetchMatrix]
  );

  const handleExchangeReconcile = useCallback(
    async (symbol: string) => {
      setReconcilingSymbol(symbol);
      setReconcileBanner(null);
      try {
        const res = await authFetch('/api/reliability/reconcile-now', {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
          body: JSON.stringify({ mode: viewMode }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(json?.error || `HTTP ${res.status}`);
        }
        const statusSummary = json?.reconciliation?.summary || `Exchange state synchronized for ${viewMode}.`;
        setReconcileBanner(`${viewMode} (${symbol}): ${statusSummary}`);
        await fetchMatrix(viewMode);
      } catch (err: any) {
        setError(err?.message || 'Exchange reconciliation failed');
      } finally {
        setReconcilingSymbol(null);
      }
    },
    [viewMode, fetchMatrix]
  );

  useEffect(() => {
    void fetchMatrix(viewMode);
    if (subTab === 'METRICS') void fetchMetrics(viewMode);
    if (subTab === 'SAFETY') void fetchFlags();
    const id = setInterval(() => {
      void fetchMatrix(viewMode);
      if (subTab === 'METRICS') void fetchMetrics(viewMode);
      if (subTab === 'SAFETY') void fetchFlags();
    }, 4000);
    return () => clearInterval(id);
  }, [viewMode, subTab, fetchMatrix, fetchMetrics, fetchFlags]);

  useEffect(() => {
    const handleThresholdUpdate = (e: Event) => {
      const next = Number((e as CustomEvent)?.detail?.thresholdPct);
      if (Number.isFinite(next) && next > 0) setCprThresholdPct(next);
    };
    window.addEventListener('delta:auto-regime-cpr-threshold-updated', handleThresholdUpdate);
    return () =>
      window.removeEventListener('delta:auto-regime-cpr-threshold-updated', handleThresholdUpdate);
  }, []);

  const armedCount = rows.filter((r) => r.armed).length;
  const blockedCount = rows.filter((r) => r.diagnosticState === 'BLOCKED').length;
  const reconcileCount = rows.filter((r) => r.uncertainOrder).length;

  return (
    <div className="space-y-2 font-mono text-[11px]" data-testid="per-pair-status-matrix">
      {/* Header, Sub-Tabs & Active-Mode Paper/Live Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[#23324B]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-slate-300 font-bold">
            <Activity className="w-3.5 h-3.5 text-[#38BDF8]" />
            AUTO REGIME Diagnostics
          </span>
          <span className="text-[9.5px] text-[#94A3B8]">
            Armed <strong className="text-[#10B981]">{armedCount}/{rows.length}</strong>
          </span>
          {blockedCount > 0 && (
            <span className="text-[9.5px] text-[#F87171]">
              Blocked <strong>{blockedCount}</strong>
            </span>
          )}
          {reconcileCount > 0 && (
            <span className="inline-flex items-center gap-1 text-[9.5px] text-[#FBBF24]">
              <AlertTriangle className="w-3 h-3" />
              Reconcile <strong>{reconcileCount}</strong>
            </span>
          )}
          {duplicateBlocks > 0 && (
            <span className="text-[9.5px] text-[#94A3B8]">
              Dup Blocks <strong className="text-slate-200">{duplicateBlocks}</strong>
            </span>
          )}
          <span className="text-[9.5px] text-[#94A3B8]">
            CPR <strong className="text-[#38BDF8]">{cprThresholdPct.toFixed(2)}%</strong> ·{' '}
            {autoRegimeEnabled ? 'AUTO' : 'MANUAL'}
          </span>
          {dailyGuard && (
            <button
              type="button"
              onClick={() => {
                setGuardInspectorPair(null);
                setGuardInspectorOpen((prev) => !prev);
              }}
              className={`px-1.5 py-0.5 rounded border text-[9.5px] font-bold inline-flex items-center gap-1 cursor-pointer transition ${
                dailyGuard.isLocked
                  ? 'bg-[#450A0A]/80 border-[#EF4444]/40 text-[#F87171] hover:bg-[#450A0A]'
                  : 'bg-[#141E30] border-[#23324B] text-[#CBD5E1] hover:border-[#38BDF8]/40'
              }`}
              title={`Inspect authoritative ${viewMode} Daily Guard & risk limits`}
            >
              <Shield className="w-2.5 h-2.5" />
              <span>
                {viewMode} Guard {dailyGuard.tradesToday}/{dailyGuard.maxDailyTrades}T ·{' '}
                {dailyGuard.lossesToday ?? dailyGuard.dailyLosses ?? dailyGuard.consecutiveLosses}/
                {dailyGuard.maxDailyLosses ?? dailyGuard.maxConsecutiveLosses}L
              </span>
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Sub-view selector */}
          <div className="inline-flex items-center gap-0.5 p-0.5 rounded bg-[#141E30] border border-[#23324B]">
            <button
              type="button"
              onClick={() => setSubTab('MATRIX')}
              className={`px-2 py-0.5 rounded text-[9.5px] font-bold transition cursor-pointer inline-flex items-center gap-1 ${
                subTab === 'MATRIX'
                  ? 'bg-[#1B283E] text-white border border-[#334869]'
                  : 'text-[#64748B] hover:text-slate-200 border border-transparent'
              }`}
            >
              <Activity className="w-2.5 h-2.5" />
              Pairs
            </button>
            <button
              type="button"
              onClick={() => setSubTab('TRIGGER_LOG')}
              className={`px-2 py-0.5 rounded text-[9.5px] font-bold transition cursor-pointer inline-flex items-center gap-1 ${
                subTab === 'TRIGGER_LOG'
                  ? 'bg-[#1B283E] text-white border border-[#334869]'
                  : 'text-[#64748B] hover:text-slate-200 border border-transparent'
              }`}
            >
              <ListChecks className="w-2.5 h-2.5" />
              Trigger Log ({triggerLogs.length})
            </button>
            <button
              type="button"
              onClick={() => setSubTab('METRICS')}
              className={`px-2 py-0.5 rounded text-[9.5px] font-bold transition cursor-pointer inline-flex items-center gap-1 ${
                subTab === 'METRICS'
                  ? 'bg-[#1B283E] text-white border border-[#334869]'
                  : 'text-[#64748B] hover:text-slate-200 border border-transparent'
              }`}
            >
              <BarChart3 className="w-2.5 h-2.5" />
              Quality &amp; Metrics
            </button>
            <button
              type="button"
              onClick={() => setSubTab('SAFETY')}
              className={`px-2 py-0.5 rounded text-[9.5px] font-bold transition cursor-pointer inline-flex items-center gap-1 ${
                subTab === 'SAFETY'
                  ? 'bg-[#1B283E] text-white border border-[#334869]'
                  : 'text-[#64748B] hover:text-slate-200 border border-transparent'
              }`}
            >
              <Shield className="w-2.5 h-2.5" />
              Safety &amp; Flags
            </button>
          </div>

          {/* Paper / Live Toggle */}
          <div
            className="inline-flex items-center gap-0.5 p-0.5 rounded bg-[#141E30] border border-[#23324B]"
            role="group"
            aria-label="Pair matrix mode"
          >
            {(['PAPER', 'LIVE'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => handleSwitchMode(m)}
                className={`px-2 py-0.5 rounded text-[9.5px] font-bold uppercase transition cursor-pointer ${
                  viewMode === m
                    ? m === 'LIVE'
                      ? 'bg-[#EF4444]/20 text-[#F87171] border border-[#EF4444]/40'
                      : 'bg-[#38BDF8]/20 text-[#38BDF8] border border-[#38BDF8]/40'
                    : 'text-[#64748B] hover:text-slate-200 border border-transparent'
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              void fetchMatrix(viewMode);
              if (subTab === 'METRICS') void fetchMetrics(viewMode);
            }}
            disabled={loading || metricsLoading}
            className="px-2 py-0.5 rounded bg-[#141E30] border border-[#23324B] text-[9.5px] text-slate-300 hover:text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            title="Refresh diagnostics"
          >
            <RefreshCw className={`w-3 h-3 ${loading || metricsLoading ? 'animate-spin' : ''}`} />
            {lastFetchedAt ? formatAge(lastFetchedAt) : 'Sync'}
          </button>
        </div>
      </div>

      {error && (
        <div className="px-2.5 py-1.5 rounded bg-[#EF4444]/10 border border-[#EF4444]/30 text-[#F87171] text-[10px]">
          {error}
        </div>
      )}

      {reconcileBanner && (
        <div className="px-2.5 py-1.5 rounded bg-[#141E30] border border-[#38BDF8]/30 text-[#38BDF8] text-[10px] flex items-center justify-between gap-2">
          <span>{reconcileBanner}</span>
          <button
            type="button"
            onClick={() => setReconcileBanner(null)}
            className="text-slate-400 hover:text-white cursor-pointer"
            aria-label="Dismiss reconciliation notice"
          >
            <X className="w-3 h-3" />
          </button>
        </div>
      )}

      {guardInspectorOpen && dailyGuard && (
        <div className="p-2.5 rounded-md border border-[#38BDF8]/40 bg-[#0F172A] space-y-2" data-testid="matrix-guard-inspector">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-[#23324B]">
            <div className="flex items-center gap-2">
              <Shield className={`w-3.5 h-3.5 ${dailyGuard.isLocked ? 'text-[#F87171]' : 'text-[#34D399]'}`} />
              <span className="text-[10px] font-bold uppercase tracking-wider text-white">
                Authoritative {viewMode} Daily Guard Inspector
                {guardInspectorPair ? ` · ${guardInspectorPair}` : ''}
              </span>
              <span
                className={`px-1.5 py-0.5 rounded border text-[9px] font-bold uppercase ${
                  dailyGuard.isLocked
                    ? 'bg-[#450A0A]/80 border-[#EF4444]/40 text-[#F87171]'
                    : 'bg-[#062419] border-[#10B981]/40 text-[#34D399]'
                }`}
              >
                {dailyGuard.isLocked ? `LOCKED · ${dailyGuard.lockType}` : 'CLEAR'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setGuardInspectorOpen(false)}
              className="px-1.5 py-0.5 rounded bg-[#141E30] border border-[#23324B] text-[9.5px] text-slate-300 hover:text-white inline-flex items-center gap-1 cursor-pointer"
            >
              <X className="w-3 h-3" />
              Close
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px]">
            <div className="p-1.5 rounded bg-[#141E30] border border-[#23324B]">
              <div className="text-[9px] text-[#94A3B8] uppercase">Daily Trades ({dailyGuard.mode})</div>
              <div className={`font-bold ${dailyGuard.isDailyCapReached ? 'text-[#F87171]' : 'text-white'}`}>
                {dailyGuard.tradesToday} / {dailyGuard.maxDailyTrades}
              </div>
            </div>
            <div className="p-1.5 rounded bg-[#141E30] border border-[#23324B]">
              <div className="text-[9px] text-[#94A3B8] uppercase">Daily Losses / Streak</div>
              <div className={`font-bold ${dailyGuard.isLossStreakLocked ? 'text-[#F87171]' : 'text-white'}`}>
                {dailyGuard.lossesToday ?? dailyGuard.dailyLosses ?? dailyGuard.consecutiveLosses} /{' '}
                {dailyGuard.maxDailyLosses ?? dailyGuard.maxConsecutiveLosses} (Streak {dailyGuard.consecutiveLosses})
              </div>
            </div>
            <div className="p-1.5 rounded bg-[#141E30] border border-[#23324B]">
              <div className="text-[9px] text-[#94A3B8] uppercase">Kill Switch / Drawdown</div>
              <div className={`font-bold ${dailyGuard.isKillSwitchActive || dailyGuard.isDrawdownLocked ? 'text-[#F87171]' : 'text-[#34D399]'}`}>
                {dailyGuard.isKillSwitchActive
                  ? 'KILL SWITCH ACTIVE'
                  : dailyGuard.isDrawdownLocked
                  ? `${dailyGuard.dailyDrawdownPct?.toFixed(2) ?? '0.00'}% LOCKED`
                  : 'OK'}
              </div>
            </div>
            <div className="p-1.5 rounded bg-[#141E30] border border-[#23324B]">
              <div className="text-[9px] text-[#94A3B8] uppercase">UTC Reset Window</div>
              <div className="font-bold text-[#CBD5E1]">{dailyGuard.resetsInLabel || '00:00 UTC'}</div>
            </div>
          </div>
          {dailyGuard.lockReason && (
            <div className="text-[10px] text-[#FBBF24] font-sans">
              Active Lock Reason: {dailyGuard.lockReason}
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 1: Expanded Per-Pair Diagnostics Matrix */}
      {subTab === 'MATRIX' && (
        <div className="overflow-x-auto rounded-md border border-[#23324B] bg-[#0B1220]">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#141E30] border-b border-[#23324B] text-[9px] uppercase tracking-wider text-[#94A3B8]">
                <th className="py-1.5 px-2 font-semibold w-5"></th>
                <th className="py-1.5 px-2 font-semibold">Pair</th>
                <th className="py-1.5 px-2 font-semibold">Strategy</th>
                <th className="py-1.5 px-2 font-semibold">Data Health</th>
                <th className="py-1.5 px-2 font-semibold">ADX / CPR / Sweep</th>
                <th className="py-1.5 px-2 font-semibold">Signal / Trigger</th>
                <th className="py-1.5 px-2 font-semibold">Backend Auth</th>
                <th className="py-1.5 px-2 font-semibold">Blocker &amp; Actions</th>
                <th className="py-1.5 px-2 font-semibold text-right">Updated</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-4 px-3 text-center text-[#64748B] text-[10.5px]">
                    {loading ? `Loading ${viewMode} pair diagnostics…` : `No ${viewMode} pair telemetry available yet.`}
                  </td>
                </tr>
              ) : (
                rows.map((row) => {
                  const isSelected =
                    selectedSymbol &&
                    selectedSymbol.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/USDT$/, 'USD') ===
                      row.symbol;
                  const isExpanded = expandedSymbol === row.symbol;
                  const tone = getBlockerTone(row.diagnosticState, row.primaryBlocker);
                  const trigState = row.triggerState || 'IDLE';
                  const backendVerdict: MatrixBackendVerdict =
                    row.finalAuthorization ||
                    (row.executionReadiness === 'READY'
                      ? 'READY_TO_EXECUTE'
                      : row.diagnosticState === 'BLOCKED'
                      ? 'BLOCKED'
                      : !row.armed
                      ? 'STANDBY'
                      : 'WAITING');
                  const verdictStyle = getBackendVerdictStyle(backendVerdict);
                  const stageLabel = formatBlockingStageShort(row.blockingStage);
                  const verdictTooltip = formatFinalExecutionTooltip({
                    symbol: row.symbol,
                    mode: row.mode,
                    finalAuthorization: backendVerdict,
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
                    finalAuthorization: backendVerdict,
                    finalReasonCode: row.finalReasonCode,
                    primaryBlocker: row.primaryBlocker,
                    riskValidationStatus: row.riskValidationStatus,
                    uncertainOrder: row.uncertainOrder || row.reconciliationPaused,
                    cooldownActive: row.cooldownActive,
                    dailyGuardLocked: row.dailyGuardLocked,
                  });
                  return (
                    <React.Fragment key={`${row.mode}-${row.symbol}`}>
                      <tr
                        onClick={() => {
                          setExpandedSymbol((prev) => (prev === row.symbol ? null : row.symbol));
                          onSelectSymbol?.(row.symbol);
                        }}
                        className={`border-b border-[#23324B]/60 last:border-b-0 transition cursor-pointer hover:bg-[#141E30]/80 ${
                          isSelected ? 'bg-[#1B283E]/55' : ''
                        }`}
                      >
                        <td className="py-1.5 px-2 text-[#64748B]">
                          {isExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                        </td>
                        <td className="py-1.5 px-2 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                                row.armed ? 'bg-[#10B981]' : 'bg-[#64748B]'
                              }`}
                            />
                            <span className="font-bold text-slate-100">{row.symbol}</span>
                            <span className={`text-[9px] ${row.armed ? 'text-[#34D399]' : 'text-[#64748B]'}`}>
                              {row.armed ? 'ON' : 'OFF'}
                            </span>
                          </div>
                        </td>
                        <td className="py-1.5 px-2 whitespace-nowrap">
                          <span className="text-[#E2E8F0] font-semibold">
                            {formatStrategyShort(row.strategyMode)}
                          </span>
                          <span className="ml-1 text-[9px] text-[#64748B]">
                            {row.autoRegimeEnabled ? 'AUTO' : 'MAN'}
                          </span>
                        </td>
                        <td className="py-1.5 px-2 whitespace-nowrap">
                          <span
                            className={`text-[9.5px] font-bold ${
                              row.dataHealth === 'HEALTHY'
                                ? 'text-[#34D399]'
                                : row.dataHealth === 'DEGRADED' || row.dataHealth === 'RECOVERING'
                                ? 'text-[#FBBF24]'
                                : 'text-[#F87171]'
                            }`}
                          >
                            {row.dataHealth || 'HEALTHY'}
                          </span>
                        </td>
                        <td className="py-1.5 px-2 whitespace-nowrap text-[#CBD5E1] tabular-nums">
                          <span className="text-[#38BDF8]">
                            {row.adx14 !== null ? row.adx14.toFixed(1) : '—'}
                          </span>
                          <span className="text-[#64748B]"> / </span>
                          <span>
                            {typeof row.cpr5mWidthPct === 'number' ? `${row.cpr5mWidthPct.toFixed(2)}%` : '—'}
                          </span>
                          <span className="text-[#64748B]"> / </span>
                          <span
                            className={`text-[9px] font-bold ${
                              row.crtSweepStatus === 'ACTIVE' ? 'text-[#34D399]' : 'text-[#64748B]'
                            }`}
                          >
                            {row.crtSweepStatus || 'NONE'}
                          </span>
                        </td>
                        <td className="py-1.5 px-2 whitespace-nowrap tabular-nums">
                          <span className={`font-bold text-[9.5px] ${getTriggerStateClass(trigState)}`}>
                            {row.signalStatus || trigState}
                          </span>
                          <span className="ml-1 text-[9px] text-[#64748B]">{trigState}</span>
                          {row.cooldownActive && (
                            <span className="ml-1.5 text-[9px] text-[#FBBF24]">
                              CD {formatCooldown(row.cooldownRemainingSec)}
                            </span>
                          )}
                        </td>
                        <td className="py-1.5 px-2 whitespace-nowrap" title={verdictTooltip}>
                          <div className="inline-flex items-center gap-1.5">
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9px] font-bold uppercase tracking-wide ${verdictStyle.badgeClass}`}
                              title={verdictTooltip}
                            >
                              <span className={`w-1.5 h-1.5 rounded-full ${verdictStyle.dotClass}`} />
                              <span>{formatFinalExecutionVerdictLabel(backendVerdict)}</span>
                              {stageLabel && backendVerdict !== 'READY_TO_EXECUTE' && backendVerdict !== 'STANDBY' && (
                                <span className="opacity-80">· {stageLabel}</span>
                              )}
                            </span>
                            {row.counterOrLimit && (
                              <span className="text-[9px] text-[#94A3B8] tabular-nums">
                                {row.counterOrLimit.current}/{row.counterOrLimit.limit}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-1.5 px-2 max-w-[360px]">
                          <div className="flex items-center justify-between gap-1.5">
                            <div className="flex items-center gap-1.5 min-w-0" title={verdictTooltip}>
                              <span
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9px] font-bold shrink-0 ${tone.badge}`}
                              >
                                {tone.icon}
                                {row.finalReasonCode || row.lastError || row.lastReasonCode || row.primaryBlocker}
                              </span>
                              <span className="text-[#CBD5E1] font-sans text-[10px] truncate" title={verdictTooltip}>
                                {row.finalReason || row.reason}
                              </span>
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {actionSpec.canReconcile && (
                                <button
                                  type="button"
                                  disabled={reconcilingSymbol === row.symbol}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleExchangeReconcile(row.symbol);
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-[#082F49] border border-[#38BDF8]/40 text-[#38BDF8] hover:bg-[#0E4A6F] text-[9px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                  title={`Safely reconcile ${row.mode} ${row.symbol} order/position state`}
                                >
                                  <RefreshCw className={`w-2.5 h-2.5 ${reconcilingSymbol === row.symbol ? 'animate-spin' : ''}`} />
                                  Reconcile
                                </button>
                              )}
                              {actionSpec.canViewGuard && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setGuardInspectorPair(row.symbol);
                                    setGuardInspectorOpen(true);
                                  }}
                                  className="px-1.5 py-0.5 rounded bg-[#141E30] border border-[#F59E0B]/40 text-[#FBBF24] hover:bg-[#1B283E] text-[9px] font-bold inline-flex items-center gap-1 cursor-pointer"
                                  title={`Inspect ${row.mode} Daily Guard & cooldown status for ${row.symbol}`}
                                >
                                  <Eye className="w-2.5 h-2.5" />
                                  View Guard
                                </button>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="py-1.5 px-2 text-right whitespace-nowrap text-[#64748B] tabular-nums text-[9.5px]">
                          {formatAge(row.updatedAt)}
                        </td>
                      </tr>

                      {/* Expandable Strategy Selection Explanation, Gate Breakdown & Safe Reconciliation */}
                      {isExpanded && (
                        <tr className="bg-[#0F172A] border-b border-[#23324B]/80">
                          <td colSpan={9} className="px-4 py-2.5">
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-[10px]">
                              <div className="space-y-1">
                                <div className="text-[9px] uppercase tracking-wider text-[#94A3B8] font-bold">
                                  Selection Explanation
                                </div>
                                <div className="text-[#38BDF8]">
                                  {row.routingReason || 'No active routing note'}
                                </div>
                                <div className="text-[#94A3B8]">
                                  Last switch: <span className="text-slate-200">{row.lastSwitchedAt ? formatAge(row.lastSwitchedAt) : '—'}</span>
                                </div>
                                <div className="text-[#94A3B8]">
                                  Confirmation: <span className="text-slate-200">{row.entryConfirmation || '—'}</span>
                                </div>
                              </div>

                              <div className="space-y-1">
                                <div className="text-[9px] uppercase tracking-wider text-[#94A3B8] font-bold">
                                  Higher-Priority Tiers Skipped
                                </div>
                                {Array.isArray(row.skippedTiers) && row.skippedTiers.length > 0 ? (
                                  <ul className="space-y-0.5 text-[#CBD5E1] font-sans text-[10px]">
                                    {row.skippedTiers.map((t, idx) => (
                                      <li key={idx}>• {t}</li>
                                    ))}
                                  </ul>
                                ) : (
                                  <div className="text-[#34D399]">Highest eligible tier active (Priority 1).</div>
                                )}
                              </div>

                              <div className="space-y-1.5">
                                <div className="text-[9px] uppercase tracking-wider text-[#94A3B8] font-bold">
                                  Authoritative Backend Gate Breakdown ({row.mode})
                                </div>
                                <div className="text-[#CBD5E1] font-sans text-[10px]">{row.finalReason || row.reason}</div>
                                {row.finalChecks && (
                                  <div className="grid grid-cols-2 gap-1 text-[9px]">
                                    {[
                                      ['Strategy', row.finalChecks.strategyConfirmation],
                                      ['Intelligence', row.finalChecks.tradingIntelligence],
                                      ['Risk Engine', row.finalChecks.riskValidation],
                                      ['Daily Guard', row.finalChecks.dailyGuard],
                                      ['Auto Mode', row.finalChecks.autoMode],
                                      ['Position Check', row.finalChecks.positionCheck],
                                      ['Readiness', row.finalChecks.executionReadiness],
                                    ].map(([lbl, st]) => (
                                      <div
                                        key={String(lbl)}
                                        className="px-1.5 py-0.5 rounded bg-[#141E30] border border-[#23324B] flex items-center justify-between gap-1"
                                      >
                                        <span className="text-[#94A3B8]">{lbl}</span>
                                        <span
                                          className={`font-bold ${
                                            st === 'PASSED'
                                              ? 'text-[#34D399]'
                                              : st === 'BLOCKED' || st === 'FAILED'
                                              ? 'text-[#F87171]'
                                              : st === 'WAITING'
                                              ? 'text-[#FBBF24]'
                                              : 'text-[#94A3B8]'
                                          }`}
                                        >
                                          {st}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                                {row.uncertainOrder && (
                                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                    <button
                                      type="button"
                                      disabled={reconcilingSymbol === row.symbol}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void handleReconcile(row, 'NOT_ACCEPTED');
                                      }}
                                      className="px-2 py-0.5 rounded bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#F87171] hover:bg-[#EF4444]/25 text-[9.5px] font-bold cursor-pointer disabled:opacity-50"
                                    >
                                      Mark Not Accepted
                                    </button>
                                    <button
                                      type="button"
                                      disabled={reconcilingSymbol === row.symbol}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void handleReconcile(row, 'ACCEPTED_OPEN');
                                      }}
                                      className="px-2 py-0.5 rounded bg-[#10B981]/15 border border-[#10B981]/40 text-[#34D399] hover:bg-[#10B981]/25 text-[9.5px] font-bold cursor-pointer disabled:opacity-50"
                                    >
                                      Mark Accepted
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* SUB-TAB 2: Strictly Isolated Trigger Diagnostics Log (never merged with Sniper Auto Logs or Trade History) */}
      {subTab === 'TRIGGER_LOG' && (
        <div className="overflow-x-auto rounded-md border border-[#23324B] bg-[#0B1220] max-h-[300px] overflow-y-auto">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 bg-[#141E30] z-10">
              <tr className="border-b border-[#23324B] text-[9px] uppercase tracking-wider text-[#94A3B8]">
                <th className="py-1.5 px-2.5 font-semibold">Time (UTC)</th>
                <th className="py-1.5 px-2.5 font-semibold">Pair</th>
                <th className="py-1.5 px-2.5 font-semibold">Strategy</th>
                <th className="py-1.5 px-2.5 font-semibold">Decision</th>
                <th className="py-1.5 px-2.5 font-semibold">Reason Code</th>
                <th className="py-1.5 px-2.5 font-semibold">State</th>
                <th className="py-1.5 px-2.5 font-semibold">Details</th>
              </tr>
            </thead>
            <tbody>
              {triggerLogs.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-4 px-3 text-center text-[#64748B] text-[10.5px]">
                    No {viewMode} trigger validation events recorded yet.
                  </td>
                </tr>
              ) : (
                triggerLogs.map((ev) => (
                  <tr key={ev.id} className="border-b border-[#23324B]/50 last:border-b-0">
                    <td className="py-1.5 px-2.5 whitespace-nowrap text-[#94A3B8] tabular-nums text-[9.5px]">
                      {formatTimeUtc(ev.timestampMs)}
                    </td>
                    <td className="py-1.5 px-2.5 whitespace-nowrap font-bold text-slate-100">
                      {ev.symbol}
                    </td>
                    <td className="py-1.5 px-2.5 whitespace-nowrap text-[#CBD5E1]">
                      {formatStrategyShort(ev.strategyId)}
                    </td>
                    <td className="py-1.5 px-2.5 whitespace-nowrap text-[9.5px] font-bold">
                      <span
                        className={
                          ev.decision === 'APPROVED'
                            ? 'text-[#34D399]'
                            : ev.decision === 'PENDING_CONFIRMATION'
                            ? 'text-[#FBBF24]'
                            : 'text-[#F87171]'
                        }
                      >
                        {ev.decision}
                      </span>
                    </td>
                    <td className="py-1.5 px-2.5 whitespace-nowrap text-[9.5px] text-slate-200 font-semibold">
                      {ev.reasonCode}
                    </td>
                    <td className={`py-1.5 px-2.5 whitespace-nowrap text-[9.5px] font-bold ${getTriggerStateClass(ev.triggerState)}`}>
                      {ev.triggerState}
                    </td>
                    <td className="py-1.5 px-2.5 font-sans text-[10px] text-[#CBD5E1] max-w-[340px] truncate" title={ev.reason}>
                      {ev.reason}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* SUB-TAB 3: Independent 4-Strategy Performance Metrics + Per-Regime Signal Quality Feedback */}
      {subTab === 'METRICS' && (
        <div className="space-y-2">
          <div className="overflow-x-auto rounded-md border border-[#23324B] bg-[#0B1220]">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#141E30] border-b border-[#23324B] text-[9px] uppercase tracking-wider text-[#94A3B8]">
                  <th className="py-1.5 px-2.5 font-semibold">Strategy ({viewMode})</th>
                  <th className="py-1.5 px-2 text-right font-semibold">Signals</th>
                  <th className="py-1.5 px-2 text-right font-semibold">Conf / Rej</th>
                  <th className="py-1.5 px-2 text-right font-semibold">Trades</th>
                  <th className="py-1.5 px-2 text-right font-semibold">Dup Blk</th>
                  <th className="py-1.5 px-2 text-right font-semibold">Latency</th>
                  <th className="py-1.5 px-2 text-right font-semibold">Rej %</th>
                  <th className="py-1.5 px-2 text-right font-semibold">Slip %</th>
                  <th className="py-1.5 px-2 text-right font-semibold">Fees</th>
                  <th className="py-1.5 px-2 text-right font-semibold">Net P&amp;L</th>
                  <th className="py-1.5 px-2 text-right font-semibold">PF</th>
                  <th className="py-1.5 px-2 text-right font-semibold">Max DD</th>
                  <th className="py-1.5 px-2.5 text-right font-semibold">Expectancy</th>
                </tr>
              </thead>
              <tbody>
                {metrics.length === 0 ? (
                  <tr>
                    <td colSpan={13} className="py-4 px-3 text-center text-[#64748B] text-[10.5px]">
                      {metricsLoading ? `Loading ${viewMode} strategy metrics…` : `No ${viewMode} strategy metrics yet.`}
                    </td>
                  </tr>
                ) : (
                  metrics.map((m) => (
                    <tr key={`${m.mode}-${m.strategyId}`} className="border-b border-[#23324B]/60 last:border-b-0">
                      <td className="py-1.5 px-2.5 whitespace-nowrap font-bold text-slate-100">
                        {formatStrategyShort(m.strategyId)}
                      </td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-slate-200">{m.totalSignals}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums">
                        <span className="text-[#34D399]">{m.confirmedSignals}</span>
                        <span className="text-[#64748B]"> / </span>
                        <span className="text-[#F87171]">{m.rejectedSignals}</span>
                      </td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-slate-200">{m.executedTrades}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-[#FBBF24]">{m.duplicateAttemptsBlocked}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-[#94A3B8]">
                        {m.avgSignalToOrderLatencyMs !== null ? `${m.avgSignalToOrderLatencyMs}ms` : '—'}
                      </td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-[#94A3B8]">
                        {m.orderRejectionRatePct.toFixed(1)}%
                      </td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-[#94A3B8]">
                        {m.avgSlippagePct.toFixed(3)}%
                      </td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-[#94A3B8]">
                        ${m.totalFeesUsd.toFixed(2)}
                      </td>
                      <td
                        className={`py-1.5 px-2 text-right tabular-nums font-bold ${
                          m.netPnlUsd > 0 ? 'text-[#34D399]' : m.netPnlUsd < 0 ? 'text-[#F87171]' : 'text-slate-300'
                        }`}
                      >
                        ${m.netPnlUsd.toFixed(2)}
                      </td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-slate-200">
                        {m.profitFactor !== null ? m.profitFactor.toFixed(2) : '—'}
                      </td>
                      <td className="py-1.5 px-2 text-right tabular-nums text-[#F87171]">
                        ${m.maxDrawdownUsd.toFixed(2)}
                      </td>
                      <td
                        className={`py-1.5 px-2.5 text-right tabular-nums ${
                          m.expectancyUsd > 0 ? 'text-[#34D399]' : m.expectancyUsd < 0 ? 'text-[#F87171]' : 'text-slate-300'
                        }`}
                      >
                        ${m.expectancyUsd.toFixed(2)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {regimeQuality.length > 0 && (
            <div className="overflow-x-auto rounded-md border border-[#23324B] bg-[#0B1220]">
              <div className="px-2.5 py-1 bg-[#141E30] border-b border-[#23324B] flex items-center justify-between text-[9px] uppercase tracking-wider text-[#94A3B8]">
                <span className="font-bold">Signal Quality Feedback by Regime ({viewMode})</span>
                <span className="text-[#38BDF8]">Read-only · Never auto-mutates TI</span>
              </div>
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#23324B] text-[9px] text-[#94A3B8]">
                    <th className="py-1 px-2.5">Strategy</th>
                    <th className="py-1 px-2">Regime</th>
                    <th className="py-1 px-2 text-right">Samples</th>
                    <th className="py-1 px-2 text-right">Net P&amp;L</th>
                    <th className="py-1 px-2 text-right">Expectancy</th>
                    <th className="py-1 px-2.5">Walk-Forward Recommendation</th>
                  </tr>
                </thead>
                <tbody>
                  {regimeQuality.map((q) => (
                    <tr key={`${q.mode}-${q.strategyId}-${q.marketRegime}`} className="border-b border-[#23324B]/50 last:border-b-0">
                      <td className="py-1 px-2.5 font-bold text-slate-200">{formatStrategyShort(q.strategyId)}</td>
                      <td className="py-1 px-2 text-[#CBD5E1]">{q.marketRegime}</td>
                      <td className="py-1 px-2 text-right tabular-nums text-[#94A3B8]">{q.executedCount}</td>
                      <td className={`py-1 px-2 text-right tabular-nums font-bold ${q.netPnlUsd >= 0 ? 'text-[#34D399]' : 'text-[#F87171]'}`}>
                        ${q.netPnlUsd.toFixed(2)}
                      </td>
                      <td className="py-1 px-2 text-right tabular-nums text-slate-200">${q.expectancyUsd.toFixed(2)}</td>
                      <td className="py-1 px-2.5 font-sans text-[10px] text-[#CBD5E1]">{q.recommendationNote}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 4: Part 4 Enhancement Flags, Shadow Live Status & Safe Rollback Protection */}
      {subTab === 'SAFETY' && (
        <div className="rounded-md border border-[#23324B] bg-[#0B1220] p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B]">
            <div className="space-y-0.5">
              <div className="text-[10px] uppercase tracking-wider font-bold text-slate-200">
                Release Gate &amp; Rollback Protection
              </div>
              <div className="text-[10px] text-[#94A3B8] font-sans">
                Shadow Live: <strong className="text-[#38BDF8]">{flags?.shadowLiveEnabled !== false ? 'ENABLED (No live orders sent)' : 'OFF'}</strong> · Modified Live Execution:{' '}
                <strong className={flags?.liveModifiedExecutionAuthorized ? 'text-[#F87171]' : 'text-[#34D399]'}>
                  {flags?.liveModifiedExecutionAuthorized ? 'AUTHORIZED' : 'GUARDED (Requires explicit approval)'}
                </strong>
              </div>
            </div>
            <button
              type="button"
              disabled={rollbackBusy}
              onClick={() => void handleSafeRollback()}
              className="px-2.5 py-1 rounded bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#F87171] hover:bg-[#EF4444]/25 text-[9.5px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="w-3 h-3" />
              {rollbackBusy ? 'Rolling Back…' : 'Safe Rollback'}
            </button>
          </div>
          {flags && (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[9.5px]">
              {[
                ['1. Data Health Monitor', flags.marketDataHealthMonitor],
                ['2. Order/Pos Reconciliation', flags.orderPositionReconciliation],
                ['3. Signal Conflict Resolver', flags.signalConflictResolver],
                ['4. Per-Pair Safety Controls', flags.perPairAutoModeSafety],
                ['5. Adaptive Regime Hysteresis', flags.adaptiveAutoRegimeTransition],
                ['6. Smart Entry Timing', flags.smartEntryTiming],
                ['7. Market Condition Guard', flags.marketConditionProtection],
                ['8. Signal Quality Feedback', flags.signalQualityFeedback],
                ['9. Trigger Health Dashboard', flags.triggerHealthDashboard],
              ].map(([label, enabled]) => (
                <div key={String(label)} className="px-2 py-1 rounded bg-[#141E30] border border-[#23324B] flex items-center justify-between gap-2">
                  <span className="text-[#CBD5E1] truncate">{String(label)}</span>
                  <span className={`font-bold ${enabled ? 'text-[#34D399]' : 'text-[#64748B]'}`}>
                    {enabled ? 'ON' : 'OFF'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

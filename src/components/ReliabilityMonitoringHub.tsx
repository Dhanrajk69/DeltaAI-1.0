import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  Activity,
  RefreshCw,
  Download,
  RotateCcw,
  Save,
  AlertTriangle,
  Database,
  Layers,
  BookOpen,
  History,
  CheckCircle2,
  Brain,
  Sliders,
  TrendingUp,
  Server,
  Clock,
} from 'lucide-react';
import type { ClosedTrade, MarketTicker, Position, TradingMode } from '../types';
import { getMarketTicker } from '../utils/marketUtils';
import { PriceActionIntelligenceHub } from './PriceActionIntelligenceHub';
import { ControlObservabilityPanel } from './ControlObservabilityPanel';
import { TradeAuditTimelinePanel } from './TradeAuditTimelinePanel';
import { AiDecisionIntelligencePanel } from './AiDecisionIntelligencePanel';
import { authFetch } from '../services/firebaseClient';

export type ReliabilitySectionTab =
  | 'watchdog'
  | 'control'
  | 'timeline'
  | 'analytics'
  | 'journal'
  | 'versions'
  | 'intelligence'
  | 'simulator'
  | 'drift';

interface ReliabilityMonitoringHubProps {
  defaultSection?: ReliabilitySectionTab;
  closedTrades?: ClosedTrade[];
  positions?: Position[];
  portfolio?: {
    totalEquity?: number;
    availableBalance?: number;
    usedMargin?: number;
    unrealisedPnl?: number;
    realisedPnl?: number;
  } | null;
  consecutiveLosses?: number;
  startingEquityUsd?: number;
  tradingMode?: TradingMode;
  activeStrategyConfig?: Record<string, unknown>;
  embedded?: boolean;
  markets?: Record<string, MarketTicker>;
  defaultSymbol?: string;
}

interface ReliabilityStatusPayload {
  reconciliation: {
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
  } | null;
  recovery: {
    phase: string;
    bootedAt: number;
    recoveredFromDisk: boolean;
    recoveredPositionCount: number;
    recoveredAutoTradeEnabled: boolean;
    recoveredStrategyId: string;
    reconciledAt: number | null;
    executionBlockedUntilReconciled: boolean;
    lastRecoverySummary: string;
  };
  watchdog: {
    health: 'HEALTHY' | 'DEGRADED' | 'CRITICAL';
    evaluatedAt: number;
    engineHeartbeatAgeMs: number;
    lastCycleDurationMs: number;
    marketDataAgeMs: number;
    marketDataConnected: boolean;
    avgApiLatencyMs: number;
    p95ApiLatencyMs: number;
    consecutiveApiErrors: number;
    positionUpdateAgeMs: number;
    stopSyncSummary: { synced: number; retrying: number; failed: number; unverified: number };
    alerts: Array<{ id: string; code: string; severity: 'CRITICAL' | 'WARNING' | 'INFO'; message: string; triggeredAt: number }>;
  };
  emergencyConfig: {
    autoClosePolicy: 'NEVER' | 'EXPLICIT_CLOSE_UNPROTECTED_AFTER_RETRIES';
    maxStopRepairRetries: number;
    pauseNewEntriesOnUnverifiedProtection: boolean;
    updatedAt: number;
    updatedBy: string;
  };
  recentEmergencyActions: Array<{
    failureType: string;
    symbol: string;
    pauseNewEntries: boolean;
    allowAutoClosePosition: boolean;
    reason: string;
  }>;
  marketDataValidation: Record<
    string,
    {
      valid: boolean;
      verdict: 'ALLOW' | 'NO_TRADE';
      symbol: string;
      tickAgeMs: number;
      spreadPct: number | null;
      confidenceScore?: number;
      confidenceLevel?: 'HIGH' | 'MEDIUM' | 'LOW' | 'INVALID';
      checks?: Record<string, boolean>;
      summary: string;
    }
  >;
  positionStates?: {
    active: Array<{
      tradeId: string;
      symbol: string;
      side: 'LONG' | 'SHORT';
      strategyId: string;
      state: string;
      requestedContracts: number;
      filledContracts: number;
      exchangePositionConfirmedFlat: boolean;
      openOrdersReconciled: boolean;
      updatedAtMs: number;
    }>;
    recent: Array<{
      tradeId: string;
      symbol: string;
      side: 'LONG' | 'SHORT';
      strategyId: string;
      state: string;
      requestedContracts: number;
      filledContracts: number;
      exchangePositionConfirmedFlat: boolean;
      openOrdersReconciled: boolean;
      updatedAtMs: number;
    }>;
  };
  capitalExposure?: {
    equityUsd: number;
    usedMarginUsd: number;
    availableMarginUsd: number;
    openPositionNotionalUsd: number;
    estimatedMaxLossAtStopsUsd: number;
    aggregateRiskPct: number;
    marginUtilizationPct: number;
    correlatedExposureUsd: number | null;
    correlationReliable: boolean;
    exposureBySymbol: Record<string, {
      symbol: string;
      side: 'LONG' | 'SHORT' | 'MIXED';
      notionalUsd: number;
      marginUsd: number;
      estimatedMaxLossUsd: number;
    }>;
    exposureByStrategy: Record<string, {
      strategyId: string;
      positions: number;
      notionalUsd: number;
      marginUsd: number;
      estimatedMaxLossUsd: number;
    }>;
  } | null;
  newEntriesPaused: boolean;
  pauseReasons: string[];
  activeConfigVersionId: string | null;
  preservedOpenPositionConfigCount: number;
}

interface StrategyRow {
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
  avgMfeR: number;
  avgMaeR: number;
  avgHoldingMinutes: number;
  maxConsecutiveLosses: number;
}

interface JournalRow {
  journalId: string;
  seq: number;
  timestampUtc: string;
  timestampIst: string;
  eventType: string;
  symbol: string;
  strategyId: string;
  side?: string;
  mode: string;
  configVersionId?: string | null;
  price?: number | null;
  contracts?: number | null;
  activeStopLoss?: number | null;
  ladderStage?: string | null;
  feeUsd?: number;
  fundingUsd?: number;
  slippageUsd?: number;
  netPnlUsd?: number | null;
  exitReason?: string | null;
  summary: string;
}

interface ConfigVersionRow {
  versionId: string;
  versionNumber: number;
  createdUtc: string;
  author: string;
  note: string;
  rolledBackFromVersionId?: string | null;
  configHash: string;
  changes: Array<{ field: string; before: unknown; after: unknown }>;
}

const fmtSignedUsd = (v: number) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;
const EMPTY_CLOSED_TRADES: ClosedTrade[] = [];

export const ReliabilityMonitoringHub: React.FC<ReliabilityMonitoringHubProps> = ({
  defaultSection = 'watchdog',
  closedTrades = EMPTY_CLOSED_TRADES,
  positions = [],
  portfolio = null,
  consecutiveLosses = 0,
  startingEquityUsd = 1000,
  tradingMode = 'PAPER',
  activeStrategyConfig,
  embedded = false,
  markets,
  defaultSymbol = 'BTCUSDT',
}) => {
  const closedTradesRef = useRef<ClosedTrade[]>(closedTrades);
  closedTradesRef.current = closedTrades;
  const closedTradesKey = useMemo(
    () =>
      closedTrades
        .map((t) => `${t.id ?? ''}:${t.closedAt ?? 0}:${Number(t.realisedPnl ?? 0)}`)
        .join('|'),
    [closedTrades]
  );
  const [section, setSection] = useState<ReliabilitySectionTab>(defaultSection);
  const [loading, setLoading] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [relStatus, setRelStatus] = useState<ReliabilityStatusPayload | null>(null);

  const [analytics, setAnalytics] = useState<{ combined: StrategyRow; byStrategy: StrategyRow[] } | null>(null);
  const [journalRows, setJournalRows] = useState<JournalRow[]>([]);
  const [journalTotal, setJournalTotal] = useState(0);
  const [journalTypeFilter, setJournalTypeFilter] = useState<string>('ALL');

  const [versions, setVersions] = useState<ConfigVersionRow[]>([]);
  const [activeVersionId, setActiveVersionId] = useState<string | null>(null);
  const [openFrozenConfigs, setOpenFrozenConfigs] = useState<
    Array<{
      positionKey: string;
      symbol: string;
      configVersionId: string;
      tradeSnapshot?: {
        strategyId: string;
        strategyVersion: string;
        slPolicy: { initialStopLoss: number; activeSlPolicy: string };
        targetProfile: { profileLabel: string; targetNetProfitUsd: number };
        adaptiveConfigVersion: string;
      };
    }>
  >([]);
  const [versionNote, setVersionNote] = useState('');

  // Phase 2/3/4 Telemetry States
  const [intelSymbol, setIntelSymbol] = useState(defaultSymbol || 'BTCUSDT');
  const liveIntelTicker = useMemo(
    () => (markets ? getMarketTicker(markets, intelSymbol) : undefined),
    [markets, intelSymbol]
  );
  const liveIntelMarkPrice = Number(liveIntelTicker?.markPrice || liveIntelTicker?.indexPrice || 0);
  const [intelData, setIntelData] = useState<any>(null);
  const [aiAnalysis, setAiAnalysis] = useState<any>(null);
  const [adaptiveMode, setAdaptiveMode] = useState<'ASSIST' | 'SHADOW_ADAPTIVE' | 'APPROVED_ADAPTIVE'>('ASSIST');
  const [aiRunning, setAiRunning] = useState(false);

  const [whatIfTarget, setWhatIfTarget] = useState<number>(25);
  const [whatIfSlippageBps, setWhatIfSlippageBps] = useState<number>(2);
  const [whatIfRunner, setWhatIfRunner] = useState<boolean>(false);
  const [whatIfStrategy, setWhatIfStrategy] = useState<string>('ALL');
  const [whatIfResult, setWhatIfResult] = useState<any>(null);

  const [reportPeriod, setReportPeriod] = useState<'DAILY' | 'WEEKLY' | 'MONTHLY'>('DAILY');
  const [periodicReport, setPeriodicReport] = useState<any>(null);
  const [driftEval, setDriftEval] = useState<any>(null);
  const [orderSafety, setOrderSafety] = useState<any>(null);

  const fetchStatus = useCallback(async () => {
    try {
      const r = await authFetch(`/api/reliability/status?_t=${Date.now()}`, {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-store' },
      });
      if (r.ok) {
        const d = await r.json();
        if (d?.status) setRelStatus(d.status);
      }
    } catch {
      // ignore transient poll failures
    }
  }, []);

  const fetchAnalytics = useCallback(async () => {
    try {
      const r = await authFetch('/api/reliability/strategy-analytics', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ closedTrades: closedTradesRef.current, startingEquityUsd }),
        cache: 'no-store',
      });
      if (r.ok) {
        const d = await r.json();
        if (d?.dashboard) setAnalytics(d.dashboard);
      }
    } catch {
      // ignore
    }
  }, [closedTradesKey, startingEquityUsd]);

  const fetchJournal = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ eventType: journalTypeFilter, limit: '150' });
      const r = await authFetch(`/api/reliability/journal?${qs.toString()}`, { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        setJournalRows(Array.isArray(d?.entries) ? d.entries : []);
        setJournalTotal(Number(d?.total || 0));
      }
    } catch {
      // ignore
    }
  }, [journalTypeFilter]);

  const fetchVersions = useCallback(async () => {
    try {
      const r = await authFetch('/api/reliability/config-versions', { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        setVersions(Array.isArray(d?.versions) ? d.versions : []);
        setActiveVersionId(d?.activeVersionId || null);
        setOpenFrozenConfigs(Array.isArray(d?.openPositionConfigs) ? d.openPositionConfigs : []);
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchIntelligence = useCallback(async () => {
    try {
      const r = await authFetch(`/api/intelligence/market?symbol=${encodeURIComponent(intelSymbol)}`, { cache: 'no-store' });
      if (r.ok) {
        const d = await r.json();
        setIntelData(d);
        if (d?.adaptive?.mode) setAdaptiveMode(d.adaptive.mode);
      }
    } catch {}
  }, [intelSymbol]);

  const fetchDriftAndReports = useCallback(async () => {
    try {
      const currentTrades = closedTradesRef.current;
      const [rDrift, rReport, rSafety] = await Promise.all([
        authFetch('/api/intelligence/drift', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ closedTrades: currentTrades, strategyId: 'ALL', minSampleSize: 15 }),
        }),
        authFetch('/api/intelligence/reports', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ period: reportPeriod, closedTrades: currentTrades }),
        }),
        authFetch('/api/reliability/order-safety', { cache: 'no-store' }),
      ]);
      if (rDrift.ok) {
        const d = await rDrift.json();
        setDriftEval(d?.evaluation || null);
      }
      if (rReport.ok) {
        const d = await rReport.json();
        setPeriodicReport(d?.report || null);
      }
      if (rSafety.ok) {
        const d = await rSafety.json();
        setOrderSafety(d?.orderSafety || null);
      }
    } catch {}
  }, [closedTradesKey, reportPeriod]);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      await Promise.all([
        fetchStatus(),
        fetchAnalytics(),
        fetchJournal(),
        fetchVersions(),
        fetchIntelligence(),
        fetchDriftAndReports(),
      ]);
    } finally {
      setLoading(false);
    }
  }, [fetchStatus, fetchAnalytics, fetchJournal, fetchVersions, fetchIntelligence, fetchDriftAndReports]);

  const refreshAllRef = useRef(refreshAll);
  refreshAllRef.current = refreshAll;

  useEffect(() => {
    void refreshAllRef.current();
    const timer = setInterval(() => {
      void fetchStatus();
    }, 15_000);
    return () => clearInterval(timer);
  }, [fetchStatus]);

  const journalMountedRef = useRef(false);
  useEffect(() => {
    if (!journalMountedRef.current) {
      journalMountedRef.current = true;
      return;
    }
    void fetchJournal();
  }, [fetchJournal]);

  const intelMountedRef = useRef(false);
  useEffect(() => {
    if (!intelMountedRef.current) {
      intelMountedRef.current = true;
      return;
    }
    void fetchIntelligence();
  }, [fetchIntelligence]);

  const driftMountedRef = useRef(false);
  useEffect(() => {
    if (!driftMountedRef.current) {
      driftMountedRef.current = true;
      return;
    }
    void fetchDriftAndReports();
  }, [fetchDriftAndReports]);

  const analyticsMountedRef = useRef(false);
  useEffect(() => {
    if (!analyticsMountedRef.current) {
      analyticsMountedRef.current = true;
      return;
    }
    void fetchAnalytics();
  }, [fetchAnalytics]);

  const handleRunAiAnalyst = async () => {
    setAiRunning(true);
    try {
      const r = await authFetch('/api/intelligence/ai-analyst', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol: intelSymbol, mode: adaptiveMode }),
      });
      if (r.ok) {
        const d = await r.json();
        setAiAnalysis(d?.analysis || null);
      }
    } catch {
      setActionMsg('Failed to contact AI Analyst endpoint.');
    } finally {
      setAiRunning(false);
    }
  };

  const handleAdaptiveModeChange = async (mode: 'ASSIST' | 'SHADOW_ADAPTIVE' | 'APPROVED_ADAPTIVE') => {
    setAdaptiveMode(mode);
    try {
      await authFetch('/api/intelligence/adaptive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, author: 'web-operator' }),
      });
      setActionMsg(`AI Analyst adaptive mode updated to ${mode}.`);
    } catch {}
  };

  const handleRunWhatIf = async () => {
    setLoading(true);
    try {
      const r = await authFetch('/api/intelligence/what-if', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          closedTrades,
          scenario: {
            targetUsd: whatIfTarget,
            slippageBps: whatIfSlippageBps,
            extendedRunnerEnabled: whatIfRunner,
            strategyFilter: whatIfStrategy,
          },
        }),
      });
      if (r.ok) {
        const d = await r.json();
        setWhatIfResult(d?.simulation || null);
      }
    } catch {
      setActionMsg('Failed to run What-If simulation.');
    } finally {
      setLoading(false);
    }
  };

  const handleReconcileNow = async () => {
    setLoading(true);
    setActionMsg(null);
    try {
      const r = await authFetch('/api/reliability/reconcile-now', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: tradingMode }),
      });
      const d = await r.json();
      if (d?.status) setRelStatus(d.status);
      setActionMsg(d?.reconciliation?.summary || 'Reconciliation completed.');
      void fetchJournal();
    } catch {
      setActionMsg('Failed to contact reconciliation endpoint.');
    } finally {
      setLoading(false);
    }
  };

  const handleEmergencyPolicyChange = async (policy: 'NEVER' | 'EXPLICIT_CLOSE_UNPROTECTED_AFTER_RETRIES') => {
    setLoading(true);
    setActionMsg(null);
    try {
      const r = await authFetch('/api/reliability/emergency-policy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ autoClosePolicy: policy, author: 'web-operator' }),
      });
      const d = await r.json();
      if (d?.status) setRelStatus(d.status);
      setActionMsg(`Emergency auto-close policy set to ${policy}.`);
      void fetchJournal();
    } catch {
      setActionMsg('Failed to update emergency protection policy.');
    } finally {
      setLoading(false);
    }
  };

  const handleSaveConfigVersion = async () => {
    setLoading(true);
    setActionMsg(null);
    try {
      const cfg = activeStrategyConfig || {
        tradingMode,
        snapshotAt: new Date().toISOString(),
      };
      const r = await authFetch('/api/reliability/config-versions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          config: cfg,
          author: 'web-operator',
          note: versionNote.trim() || 'Operator checkpoint snapshot',
        }),
      });
      const d = await r.json();
      if (d?.snapshot) {
        setVersions(d.snapshot.versions || []);
        setActiveVersionId(d.snapshot.activeVersionId || null);
      }
      setVersionNote('');
      setActionMsg(
        d?.created
          ? `Saved configuration ${d.version?.versionId}.`
          : `Configuration matches active ${d.version?.versionId} (no new diff).`
      );
      void fetchJournal();
    } catch {
      setActionMsg('Failed to save configuration version.');
    } finally {
      setLoading(false);
    }
  };

  const handleRollbackVersion = async (versionId: string) => {
    setLoading(true);
    setActionMsg(null);
    try {
      const r = await authFetch('/api/reliability/config-versions/rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ versionId, author: 'web-operator' }),
      });
      const d = await r.json();
      if (d?.snapshot) {
        setVersions(d.snapshot.versions || []);
        setActiveVersionId(d.snapshot.activeVersionId || null);
        setOpenFrozenConfigs(d.snapshot.openPositionConfigs || []);
      }
      setActionMsg(
        d?.ok
          ? `Rolled back to ${versionId} (created ${d.version?.versionId}; preserved ${d.preservedOpenPositions} open-position config(s)).`
          : d?.error || 'Rollback failed.'
      );
      void fetchJournal();
    } catch {
      setActionMsg('Rollback request failed.');
    } finally {
      setLoading(false);
    }
  };

  const healthColor =
    relStatus?.watchdog?.health === 'CRITICAL'
      ? 'text-[#F87171]'
      : relStatus?.watchdog?.health === 'DEGRADED'
      ? 'text-[#F59E0B]'
      : 'text-[#10B981]';

  return (
    <div className={embedded ? 'w-full min-w-0' : 'w-full max-w-[1440px] mx-auto space-y-5 min-w-0'}>
      {!embedded && (
        <div className="space-y-1 min-w-0">
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-[#F8FAFC] leading-tight font-display">
            Intel &amp; Drift Lab
          </h1>
          <p className="text-sm text-[#94A3B8]">
            Execution watchdog, exchange reconciliation, AI regime intelligence, strategy drift monitoring, and config versioning.
          </p>
        </div>
      )}
    <section className="rounded-xl bg-[#0E1626] border border-[#23324B] p-5 space-y-5">
      {/* Header & Section Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-[#23324B] pb-4">
        <div>
          <h3 className="text-base font-semibold text-slate-100">
            Reliability, Execution Watchdog &amp; Strategy Audit Console
          </h3>
          <p className="text-xs text-slate-400 mt-0.5">
            Exchange reconciliation · Disaster recovery · Watchdog telemetry · Emergency fail-safes · Trade journal · Config versions
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#141E30] border border-[#23324B]">
            {(
              [
                { id: 'watchdog', label: 'Health & Recovery', icon: Activity },
                { id: 'control', label: 'Control & Parity', icon: Server },
                { id: 'timeline', label: 'Risk & Audit Timeline', icon: Clock },
                { id: 'intelligence', label: 'Market Intel & AI', icon: Brain },
                { id: 'analytics', label: 'Strategy Analytics', icon: Layers },
                { id: 'simulator', label: 'What-If Simulator', icon: Sliders },
                { id: 'drift', label: 'Drift & Reports', icon: TrendingUp },
                { id: 'journal', label: 'Trade Journal', icon: BookOpen },
                { id: 'versions', label: 'Config Versions', icon: History },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = section === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSection(tab.id)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    active
                      ? 'bg-[#23324B] text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={loading}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#141E30] border border-[#23324B] text-xs font-medium text-slate-200 hover:border-slate-500 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {actionMsg && (
        <div className="rounded-lg bg-[#141E30] border border-[#23324B] px-4 py-2.5 text-xs text-slate-200 flex items-center justify-between gap-3">
          <span>{actionMsg}</span>
          <button
            type="button"
            onClick={() => setActionMsg(null)}
            className="text-slate-400 hover:text-slate-200 text-xs"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* BLOCK 3: CONTROL OBSERVABILITY, PARITY, ALERTS & BACKUP */}
      {section === 'control' && (
        <ControlObservabilityPanel
          tradingMode={tradingMode}
          onActionMessage={(msg) => setActionMsg(msg)}
        />
      )}

      {/* BLOCK 3: ENVIRONMENT-SCOPED RISK & IMMUTABLE TRADE AUDIT TIMELINE */}
      {section === 'timeline' && (
        <TradeAuditTimelinePanel
          tradingMode={tradingMode}
          positions={positions}
          closedTrades={closedTrades}
          journalRows={journalRows}
          portfolio={portfolio}
          consecutiveLosses={consecutiveLosses}
          capitalExposure={relStatus?.capitalExposure ?? null}
          onReconcileNow={handleReconcileNow}
        />
      )}

      {/* TAB 1: WATCHDOG, RECONCILIATION, DISASTER RECOVERY & EMERGENCY PROTECTION */}
      {section === 'watchdog' && (
        <div className="space-y-5">
          {/* Top KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4">
              <div className="text-xs text-slate-400">Watchdog Health</div>
              <div className={`text-lg font-semibold mt-1 font-mono tabular-nums ${healthColor}`}>
                {relStatus?.watchdog?.health || 'INITIALIZING'}
              </div>
              <div className="text-xs text-slate-400 mt-1 font-mono tabular-nums">
                Tick {Math.round((relStatus?.watchdog?.engineHeartbeatAgeMs || 0) / 1000)}s ago · Cycle{' '}
                {relStatus?.watchdog?.lastCycleDurationMs || 0}ms
              </div>
            </div>

            <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4">
              <div className="text-xs text-slate-400">Exchange Reconciliation</div>
              <div
                className={`text-lg font-semibold mt-1 font-mono tabular-nums ${
                  relStatus?.reconciliation?.newEntriesPaused ? 'text-[#F87171]' : 'text-[#10B981]'
                }`}
              >
                {relStatus?.reconciliation?.status || 'PENDING'}
              </div>
              <div className="text-xs text-slate-400 mt-1 font-mono tabular-nums">
                ExPos {relStatus?.reconciliation?.exchangePositionCount ?? 0} · Stops{' '}
                {relStatus?.reconciliation?.protectiveStopCount ?? 0} · Disc{' '}
                {relStatus?.reconciliation?.discrepancies?.length ?? 0}
              </div>
            </div>

            <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4">
              <div className="text-xs text-slate-400">Disaster Recovery</div>
              <div
                className={`text-lg font-semibold mt-1 font-mono tabular-nums ${
                  relStatus?.recovery?.executionBlockedUntilReconciled ? 'text-[#F59E0B]' : 'text-[#10B981]'
                }`}
              >
                {relStatus?.recovery?.phase === 'RECONCILED_READY' ? 'RECONCILED' : relStatus?.recovery?.phase || 'BOOT'}
              </div>
              <div className="text-xs text-slate-400 mt-1 font-mono tabular-nums">
                Restored {relStatus?.recovery?.recoveredPositionCount ?? 0} pos · Active Cfg{' '}
                {relStatus?.activeConfigVersionId || 'v1'}
              </div>
            </div>

            <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4">
              <div className="text-xs text-slate-400">API Latency & Stop Sync</div>
              <div className="text-lg font-semibold mt-1 font-mono tabular-nums text-slate-100">
                {relStatus?.watchdog?.avgApiLatencyMs ?? 0}ms avg / {relStatus?.watchdog?.p95ApiLatencyMs ?? 0}ms p95
              </div>
              <div className="text-xs text-slate-400 mt-1 font-mono tabular-nums">
                Synced {relStatus?.watchdog?.stopSyncSummary?.synced ?? 0} · Failed{' '}
                {relStatus?.watchdog?.stopSyncSummary?.failed ?? 0} · Errors{' '}
                {relStatus?.watchdog?.consecutiveApiErrors ?? 0}
              </div>
            </div>
          </div>

          {/* Entry Pause / Discrepancy Banner */}
          {relStatus?.newEntriesPaused && (
            <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-[#F87171] shrink-0 mt-0.5" />
                <div>
                  <div className="text-sm font-semibold text-[#F87171]">
                    New Automated Entries Paused by Reliability Guard
                  </div>
                  <ul className="text-xs text-slate-300 mt-1 space-y-0.5">
                    {relStatus.pauseReasons.map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleReconcileNow()}
                disabled={loading}
                className="px-4 py-2 rounded-lg bg-[#23324B] hover:bg-slate-700 text-xs font-medium text-white whitespace-nowrap shrink-0"
              >
                Reconcile Now
              </button>
            </div>
          )}

          {/* Split Controls: Reconciliation + Emergency Protection Policy */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Database className="w-4 h-4 text-slate-300" />
                  <h4 className="text-sm font-semibold text-slate-100">Exchange Reconciliation & Recovery</h4>
                </div>
                <button
                  type="button"
                  onClick={() => void handleReconcileNow()}
                  disabled={loading}
                  className="px-3 py-1.5 rounded-md bg-[#0E1626] border border-[#23324B] text-xs font-medium text-slate-200 hover:border-slate-500 whitespace-nowrap"
                >
                  Run Reconciliation
                </button>
              </div>
              <p className="text-xs text-slate-400">
                {relStatus?.reconciliation?.summary || 'No reconciliation snapshot recorded yet.'}
              </p>
              <p className="text-xs text-slate-400">
                Recovery: {relStatus?.recovery?.lastRecoverySummary || 'Awaiting startup status.'}
              </p>
              {relStatus?.reconciliation?.discrepancies && relStatus.reconciliation.discrepancies.length > 0 ? (
                <div className="border-t border-[#23324B] pt-2.5 space-y-1.5">
                  {relStatus.reconciliation.discrepancies.map((d) => (
                    <div key={d.id} className="text-xs flex items-start justify-between gap-2">
                      <span className={d.severity === 'CRITICAL' ? 'text-[#F87171]' : 'text-[#F59E0B]'}>
                        {d.symbol} · {d.code}
                      </span>
                      <span className="text-slate-300 text-right">{d.message}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex items-center gap-1.5 text-xs text-[#10B981]">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Zero active position or protective-stop discrepancies.</span>
                </div>
              )}
            </div>

            <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-3">
              <div className="flex items-center gap-2">
                {relStatus?.emergencyConfig?.autoClosePolicy === 'NEVER' ? (
                  <ShieldCheck className="w-4 h-4 text-[#10B981]" />
                ) : (
                  <ShieldAlert className="w-4 h-4 text-[#F59E0B]" />
                )}
                <h4 className="text-sm font-semibold text-slate-100">Emergency Protection Fail-Safe Policy</h4>
              </div>
              <p className="text-xs text-slate-400">
                Missing/rejected stops, exchange disconnections, and position mismatches always pause new entries. Existing positions are NEVER auto-closed unless explicitly enabled below.
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => void handleEmergencyPolicyChange('NEVER')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                    relStatus?.emergencyConfig?.autoClosePolicy === 'NEVER'
                      ? 'bg-[#23324B] border-slate-400 text-white'
                      : 'bg-[#0E1626] border-[#23324B] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Never Auto-Close (Default Safe)
                </button>
                <button
                  type="button"
                  onClick={() => void handleEmergencyPolicyChange('EXPLICIT_CLOSE_UNPROTECTED_AFTER_RETRIES')}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors whitespace-nowrap ${
                    relStatus?.emergencyConfig?.autoClosePolicy === 'EXPLICIT_CLOSE_UNPROTECTED_AFTER_RETRIES'
                      ? 'bg-[#23324B] border-[#F59E0B] text-[#F59E0B]'
                      : 'bg-[#0E1626] border-[#23324B] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Explicit Close Only After Stop Retries Exhausted
                </button>
              </div>
              <div className="text-xs text-slate-400 font-mono tabular-nums">
                Active Policy: {relStatus?.emergencyConfig?.autoClosePolicy || 'NEVER'} · Stop Repair Retries:{' '}
                {relStatus?.emergencyConfig?.maxStopRepairRetries ?? 3}
              </div>
            </div>
          </div>

          {/* Market Data Pre-Entry Validation Summary & Active Watchdog Alerts */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2.5">
              <h4 className="text-sm font-semibold text-slate-100">Market Data Confidence & Pre-Entry Validation</h4>
              {relStatus && Object.keys(relStatus.marketDataValidation || {}).length > 0 ? (
                <div className="divide-y divide-[#23324B]">
                  {Object.values(relStatus.marketDataValidation).map((mv) => (
                    <div key={mv.symbol} className="py-2 space-y-1 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-slate-200">{mv.symbol}</span>
                        <span className={mv.valid ? 'text-[#10B981]' : 'text-[#F87171]'}>
                          {mv.verdict} · {mv.confidenceScore !== undefined ? `${mv.confidenceScore}/100 (${mv.confidenceLevel})` : ''} · {mv.summary}
                        </span>
                      </div>
                      {mv.checks && (
                        <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
                          {Object.entries(mv.checks).map(([chkKey, passed]) => (
                            <span
                              key={chkKey}
                              className={`px-1.5 py-0.5 rounded border ${
                                passed
                                  ? 'border-[#10B981]/30 text-[#10B981]'
                                  : 'border-[#F87171]/40 text-[#F87171]'
                              }`}
                            >
                              {chkKey}: {passed ? 'OK' : 'FAIL'}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-400">
                  Pre-entry validator checks provider availability, tick freshness, candle completeness, gap continuity, abnormal jumps, spread, and feed consistency before every signal dispatch.
                </p>
              )}
            </div>

            <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2.5">
              <h4 className="text-sm font-semibold text-slate-100">Active Watchdog Alerts</h4>
              {relStatus?.watchdog?.alerts && relStatus.watchdog.alerts.length > 0 ? (
                <div className="divide-y divide-[#23324B]">
                  {relStatus.watchdog.alerts.map((al) => (
                    <div key={al.id} className="py-2 text-xs flex items-start justify-between gap-2">
                      <span className={al.severity === 'CRITICAL' ? 'text-[#F87171] font-mono' : al.severity === 'INFO' ? 'text-slate-400 font-mono' : 'text-[#F59E0B] font-mono'}>
                        {al.code}
                      </span>
                      <span className="text-slate-300 text-right">{al.message}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[#10B981]">No active watchdog alerts — engine operating within latency and freshness bounds.</p>
              )}
            </div>
          </div>

          {/* Account Capital Exposure & Position State Machine */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-semibold text-slate-100">Account-Level Capital Exposure</h4>
                <span className="text-[11px] font-mono text-slate-400">
                  Single-Authority Reservation
                </span>
              </div>
              {relStatus?.capitalExposure ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs font-mono tabular-nums">
                    <div className="rounded bg-[#0E1626] border border-[#23324B] p-2.5">
                      <div className="text-[10px] text-slate-400 font-sans">Used / Avail Margin</div>
                      <div className="text-slate-100 mt-0.5">
                        ${relStatus.capitalExposure.usedMarginUsd.toFixed(2)} / ${relStatus.capitalExposure.availableMarginUsd.toFixed(2)}
                      </div>
                    </div>
                    <div className="rounded bg-[#0E1626] border border-[#23324B] p-2.5">
                      <div className="text-[10px] text-slate-400 font-sans">Open Notional</div>
                      <div className="text-slate-100 mt-0.5">
                        ${relStatus.capitalExposure.openPositionNotionalUsd.toFixed(2)}
                      </div>
                    </div>
                    <div className="rounded bg-[#0E1626] border border-[#23324B] p-2.5">
                      <div className="text-[10px] text-slate-400 font-sans">Max Loss @ Stops</div>
                      <div className="text-[#F59E0B] mt-0.5">
                        ${relStatus.capitalExposure.estimatedMaxLossAtStopsUsd.toFixed(2)} ({relStatus.capitalExposure.aggregateRiskPct.toFixed(2)}%)
                      </div>
                    </div>
                    <div className="rounded bg-[#0E1626] border border-[#23324B] p-2.5">
                      <div className="text-[10px] text-slate-400 font-sans">Margin Utilization</div>
                      <div className="text-slate-100 mt-0.5">
                        {relStatus.capitalExposure.marginUtilizationPct.toFixed(1)}%
                      </div>
                    </div>
                    <div className="rounded bg-[#0E1626] border border-[#23324B] p-2.5 col-span-2 sm:col-span-2">
                      <div className="text-[10px] text-slate-400 font-sans">Correlated Exposure (BTC+ETH)</div>
                      <div className="text-slate-200 mt-0.5">
                        {relStatus.capitalExposure.correlationReliable && relStatus.capitalExposure.correlatedExposureUsd !== null
                          ? `$${relStatus.capitalExposure.correlatedExposureUsd.toFixed(2)}`
                          : 'N/A (Correlation Data Unavailable)'}
                      </div>
                    </div>
                  </div>
                  {(Object.keys(relStatus.capitalExposure.exposureBySymbol || {}).length > 0 ||
                    Object.keys(relStatus.capitalExposure.exposureByStrategy || {}).length > 0) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono">
                      <div className="rounded bg-[#0E1626] border border-[#23324B] p-2 space-y-1">
                        <div className="text-slate-400 font-sans">By Symbol</div>
                        {Object.values(relStatus.capitalExposure.exposureBySymbol || {}).map((s) => (
                          <div key={s.symbol} className="flex justify-between text-slate-200">
                            <span>{s.symbol} ({s.side})</span>
                            <span>${s.notionalUsd.toFixed(0)} · SL -${s.estimatedMaxLossUsd.toFixed(2)}</span>
                          </div>
                        ))}
                      </div>
                      <div className="rounded bg-[#0E1626] border border-[#23324B] p-2 space-y-1">
                        <div className="text-slate-400 font-sans">By Strategy</div>
                        {Object.values(relStatus.capitalExposure.exposureByStrategy || {}).map((st) => (
                          <div key={st.strategyId} className="flex justify-between text-slate-200">
                            <span className="truncate max-w-[140px]">{st.strategyId}</span>
                            <span>${st.marginUsd.toFixed(0)} margin</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-xs text-slate-400">
                  Account-level exposure snapshot populates automatically during active cycle evaluation and portfolio risk checks.
                </p>
              )}
            </div>

            <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-sm font-semibold text-slate-100">Position State Machine Lifecycle</h4>
                <span className="text-[11px] font-mono text-slate-400">
                  Active {relStatus?.positionStates?.active?.length ?? 0} · Recent {relStatus?.positionStates?.recent?.length ?? 0}
                </span>
              </div>
              {relStatus?.positionStates?.recent && relStatus.positionStates.recent.length > 0 ? (
                <div className="divide-y divide-[#23324B] max-h-56 overflow-y-auto">
                  {relStatus.positionStates.recent.slice(0, 12).map((ps) => (
                    <div key={ps.tradeId} className="py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-mono text-slate-200">
                          {ps.symbol} {ps.side} · {ps.strategyId}
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono">
                          Fill {ps.filledContracts}/{ps.requestedContracts} cts · Flat:{ps.exchangePositionConfirmedFlat ? 'YES' : 'NO'} · OrdRec:{ps.openOrdersReconciled ? 'YES' : 'NO'}
                        </div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded font-mono text-[11px] whitespace-nowrap border ${
                          ps.state === 'CLOSED'
                            ? 'border-slate-500/40 text-slate-300'
                            : ps.state === 'RECOVERY_REQUIRED' || ps.state === 'FAILED' || ps.state === 'REJECTED'
                            ? 'border-[#F87171]/50 text-[#F87171]'
                            : 'border-[#10B981]/50 text-[#10B981]'
                        }`}
                      >
                        {ps.state}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-400">
                  Every trade transitions deterministically across IDLE, SIGNAL_DETECTED, VALIDATING, APPROVED, ORDER_PENDING, PARTIALLY_FILLED, POSITION_ACTIVE, PROFIT_MANAGEMENT, EXIT_PENDING, RECONCILING, and CLOSED (only after exchange flat &amp; order reconciliation).
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: STRATEGY ANALYTICS (INDIVIDUAL & COMBINED) */}
      {section === 'analytics' && (
        <div className="space-y-4">
          {analytics && (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
              {[
                { label: 'Net P&L', value: fmtSignedUsd(analytics.combined.netPnlUsd), tone: analytics.combined.netPnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]' },
                { label: 'Trades', value: String(analytics.combined.trades), tone: 'text-slate-100' },
                { label: 'Expectancy', value: fmtSignedUsd(analytics.combined.expectancyUsd), tone: analytics.combined.expectancyUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]' },
                { label: 'Profit Factor', value: analytics.combined.profitFactor.toFixed(2), tone: 'text-slate-100' },
                { label: 'Max Drawdown', value: `${analytics.combined.maxDrawdownPct.toFixed(2)}%`, tone: 'text-[#F87171]' },
                { label: 'Average R', value: `${analytics.combined.averageR >= 0 ? '+' : ''}${analytics.combined.averageR.toFixed(2)}R`, tone: 'text-slate-100' },
                { label: 'Avg MFE / MAE', value: `${analytics.combined.avgMfeR.toFixed(2)}R / ${analytics.combined.avgMaeR.toFixed(2)}R`, tone: 'text-slate-100' },
                { label: 'Avg Hold', value: `${analytics.combined.avgHoldingMinutes.toFixed(1)}m`, tone: 'text-slate-100' },
              ].map((kpi) => (
                <div key={kpi.label} className="rounded-lg bg-[#141E30] border border-[#23324B] p-3">
                  <div className="text-[11px] text-slate-400">{kpi.label}</div>
                  <div className={`text-sm font-semibold font-mono tabular-nums mt-1 ${kpi.tone}`}>{kpi.value}</div>
                </div>
              ))}
            </div>
          )}

          <div className="overflow-x-auto rounded-lg bg-[#141E30] border border-[#23324B]">
            <table className="w-full text-xs text-left">
              <thead className="border-b border-[#23324B] text-slate-400">
                <tr>
                  <th className="px-3 py-2.5 font-medium">Strategy</th>
                  <th className="px-3 py-2.5 font-medium text-right">Trades</th>
                  <th className="px-3 py-2.5 font-medium text-right">Win %</th>
                  <th className="px-3 py-2.5 font-medium text-right">Net P&L</th>
                  <th className="px-3 py-2.5 font-medium text-right">Expectancy</th>
                  <th className="px-3 py-2.5 font-medium text-right">PF</th>
                  <th className="px-3 py-2.5 font-medium text-right">Max DD</th>
                  <th className="px-3 py-2.5 font-medium text-right">Avg R</th>
                  <th className="px-3 py-2.5 font-medium text-right">MFE / MAE</th>
                  <th className="px-3 py-2.5 font-medium text-right">Hold Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#23324B] font-mono tabular-nums">
                {analytics ? (
                  [analytics.combined, ...analytics.byStrategy].map((row) => (
                    <tr key={row.strategyKey} className={row.strategyKey === 'COMBINED' ? 'bg-[#0E1626] font-semibold' : 'hover:bg-[#19253B]'}>
                      <td className="px-3 py-2.5 font-sans text-slate-200">{row.strategyLabel}</td>
                      <td className="px-3 py-2.5 text-right text-slate-200">{row.trades}</td>
                      <td className="px-3 py-2.5 text-right text-slate-300">{row.winRatePct.toFixed(1)}%</td>
                      <td className={`px-3 py-2.5 text-right ${row.netPnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                        {fmtSignedUsd(row.netPnlUsd)}
                      </td>
                      <td className={`px-3 py-2.5 text-right ${row.expectancyUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                        {fmtSignedUsd(row.expectancyUsd)}
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-200">{row.profitFactor.toFixed(2)}</td>
                      <td className="px-3 py-2.5 text-right text-[#F87171]">
                        {row.maxDrawdownPct.toFixed(2)}% (${row.maxDrawdownUsd.toFixed(2)})
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-200">
                        {row.averageR >= 0 ? '+' : ''}
                        {row.averageR.toFixed(2)}R
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-300">
                        {row.avgMfeR.toFixed(2)}R / {row.avgMaeR.toFixed(2)}R
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-300">{row.avgHoldingMinutes.toFixed(1)}m</td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={10} className="px-3 py-6 text-center text-slate-400 font-sans">
                      Loading strategy performance breakdown...
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: AUDITABLE TRADE JOURNAL */}
      {section === 'journal' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                'ALL',
                'SIGNAL',
                'ORDER_SUBMITTED',
                'FILL',
                'STOP_UPDATE',
                'PROFIT_LADDER_TRANSITION',
                'EXIT_CLOSED',
                'RECONCILIATION_EVENT',
                'EMERGENCY_ACTION',
                'CONFIG_CHANGE',
              ].map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setJournalTypeFilter(t)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap ${
                    journalTypeFilter === t
                      ? 'bg-[#23324B] text-white'
                      : 'bg-[#141E30] border border-[#23324B] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {t.replace(/_/g, ' ')}
                </button>
              ))}
            </div>

            <a
              href="/api/reliability/journal.csv"
              download="deltaai-trade-journal.csv"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141E30] border border-[#23324B] text-xs font-medium text-slate-200 hover:border-slate-500 whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV ({journalTotal})</span>
            </a>
          </div>

          <div className="overflow-x-auto rounded-lg bg-[#141E30] border border-[#23324B]">
            <table className="w-full text-xs text-left">
              <thead className="border-b border-[#23324B] text-slate-400">
                <tr>
                  <th className="px-3 py-2.5 font-medium">Seq / UTC</th>
                  <th className="px-3 py-2.5 font-medium">Event</th>
                  <th className="px-3 py-2.5 font-medium">Symbol</th>
                  <th className="px-3 py-2.5 font-medium">Strategy / Cfg</th>
                  <th className="px-3 py-2.5 font-medium text-right">Price / SL</th>
                  <th className="px-3 py-2.5 font-medium text-right">Costs (Fee/Fund/Slip)</th>
                  <th className="px-3 py-2.5 font-medium">Summary</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#23324B]">
                {journalRows.length > 0 ? (
                  journalRows.slice(0, 60).map((row) => (
                    <tr key={row.journalId} className="hover:bg-[#19253B]">
                      <td className="px-3 py-2 font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        #{row.seq} · {row.timestampUtc.slice(11, 19)}
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-200 whitespace-nowrap">{row.eventType}</td>
                      <td className="px-3 py-2 font-mono text-slate-200 whitespace-nowrap">{row.symbol}</td>
                      <td className="px-3 py-2 text-slate-300 whitespace-nowrap">
                        {row.strategyId}
                        {row.configVersionId ? ` · ${row.configVersionId}` : ''}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                        {row.price ? `$${row.price.toFixed(2)}` : '—'}
                        {row.activeStopLoss ? ` / SL $${row.activeStopLoss.toFixed(2)}` : ''}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                        ${(row.feeUsd || 0).toFixed(2)} / ${(row.fundingUsd || 0).toFixed(2)} / ${(row.slippageUsd || 0).toFixed(2)}
                      </td>
                      <td className="px-3 py-2 text-slate-300 max-w-md truncate" title={row.summary}>
                        {row.summary}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={7} className="px-3 py-6 text-center text-slate-400">
                      No journal entries recorded yet for this filter. Signals, orders, fills, stop updates, Profit Ladder transitions, costs, and exits appear here automatically.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: CONFIGURATION VERSIONING & ROLLBACK */}
      {section === 'versions' && (
        <div className="space-y-4">
          <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 flex flex-col md:flex-row md:items-center gap-3">
            <input
              type="text"
              value={versionNote}
              onChange={(e) => setVersionNote(e.target.value)}
              placeholder="Optional change note for new configuration version..."
              className="flex-1 rounded-lg bg-[#0E1626] border border-[#23324B] px-3 py-2 text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-slate-400"
            />
            <button
              type="button"
              onClick={() => void handleSaveConfigVersion()}
              disabled={loading}
              className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#23324B] hover:bg-slate-700 text-xs font-medium text-white whitespace-nowrap shrink-0"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Save Config Version</span>
            </button>
          </div>

          <div className="text-xs text-slate-400 flex flex-wrap items-center gap-3">
            <span>Active Version: <strong className="text-slate-200 font-mono">{activeVersionId || 'None'}</strong></span>
            <span>·</span>
            <span>
              Frozen Open-Position Configs Preserved:{' '}
              <strong className="text-slate-200 font-mono">{openFrozenConfigs.length}</strong>
            </span>
          </div>

          {openFrozenConfigs.length > 0 && (
            <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-3.5 space-y-2">
              <div className="text-xs font-semibold text-slate-200">
                Immutable Open-Position Trade Snapshots (Isolated from New Config / Rollback Changes)
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs font-mono">
                {openFrozenConfigs.map((oc) => (
                  <div key={oc.positionKey} className="rounded bg-[#0E1626] border border-[#23324B] p-2.5 space-y-1">
                    <div className="flex justify-between text-slate-100">
                      <span>{oc.symbol} · {oc.tradeSnapshot?.strategyId || 'FROZEN'}</span>
                      <span className="text-[#10B981]">{oc.configVersionId}</span>
                    </div>
                    {oc.tradeSnapshot && (
                      <div className="text-[11px] text-slate-400">
                        SL ${oc.tradeSnapshot.slPolicy.initialStopLoss.toFixed(2)} ({oc.tradeSnapshot.slPolicy.activeSlPolicy}) · Target {oc.tradeSnapshot.targetProfile.profileLabel} · Adaptive {oc.tradeSnapshot.adaptiveConfigVersion}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="divide-y divide-[#23324B] rounded-lg bg-[#141E30] border border-[#23324B]">
            {versions.length > 0 ? (
              versions.slice(0, 20).map((v) => {
                const isActive = v.versionId === activeVersionId;
                return (
                  <div key={v.versionId} className="p-4 flex flex-col md:flex-row md:items-start md:justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-mono font-semibold text-slate-100">{v.versionId}</span>
                        <span className="text-slate-500">·</span>
                        <span className="text-slate-400 font-mono">{v.createdUtc.replace('T', ' ').slice(0, 19)} UTC</span>
                        <span className="text-slate-500">·</span>
                        <span className="text-slate-400">{v.author}</span>
                        {isActive && <span className="text-[#10B981] font-medium">· Active</span>}
                      </div>
                      <div className="text-xs text-slate-200">{v.note}</div>
                      {v.changes.length > 0 && (
                        <div className="text-[11px] font-mono text-slate-400">
                          {v.changes
                            .slice(0, 4)
                            .map((c) => `${c.field}: ${JSON.stringify(c.before)} → ${JSON.stringify(c.after)}`)
                            .join(' | ')}
                        </div>
                      )}
                    </div>

                    {!isActive && (
                      <button
                        type="button"
                        onClick={() => void handleRollbackVersion(v.versionId)}
                        disabled={loading}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0E1626] border border-[#23324B] text-xs font-medium text-slate-200 hover:border-slate-500 whitespace-nowrap shrink-0"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Rollback</span>
                      </button>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="p-6 text-center text-xs text-slate-400">
                No configuration versions saved yet.
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: MARKET INTELLIGENCE & READ-ONLY AI ANALYST */}
      {section === 'intelligence' && (
        <div className="space-y-6">
          <PriceActionIntelligenceHub
            symbol={intelSymbol}
            onSelectSymbol={setIntelSymbol}
            markPrice={liveIntelMarkPrice}
          />
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[#141E30] border border-[#23324B] p-4">
            <div className="flex flex-wrap items-center gap-2">
              {['BTCUSDT', 'ETHUSDT', 'SOLUSDT'].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setIntelSymbol(s)}
                  className={`px-3 py-1.5 rounded-md text-xs font-mono font-medium transition-colors ${
                    intelSymbol === s ? 'bg-[#23324B] text-white' : 'bg-[#0E1626] border border-[#23324B] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {s}
                </button>
              ))}
              {intelData?.snapshot && (
                <span className={`text-xs font-mono px-2.5 py-1 rounded border ${
                  intelData.snapshot.isStale || !intelData.snapshot.eligibleForTrading
                    ? 'border-[#F87171]/50 text-[#F87171]'
                    : 'border-[#10B981]/50 text-[#10B981]'
                }`}>
                  Age {(intelData.snapshot.dataAgeMs / 1000).toFixed(1)}s · Quality {intelData.snapshot.dataQualityScore}/100 · {intelData.snapshot.eligibleForTrading ? 'ELIGIBLE' : 'STALE / BLOCKED'}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(['ASSIST', 'SHADOW_ADAPTIVE', 'APPROVED_ADAPTIVE'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => void handleAdaptiveModeChange(m)}
                  className={`px-2.5 py-1.5 rounded-md text-[11px] font-mono border ${
                    adaptiveMode === m
                      ? 'bg-[#23324B] border-slate-400 text-white'
                      : 'bg-[#0E1626] border-[#23324B] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {m}
                </button>
              ))}
              <button
                type="button"
                onClick={() => void handleRunAiAnalyst()}
                disabled={aiRunning}
                className="px-3 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
              >
                {aiRunning ? 'Analyzing...' : 'Run AI Analysis'}
              </button>
            </div>
          </div>

          {intelData?.adaptive?.governance && (
            <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2 font-mono">
                <span className="text-slate-400 font-sans">Adaptive Governance Stage:</span>
                <span className="px-2 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-slate-100">
                  {intelData.adaptive.governance.stage}
                </span>
                <span className="text-slate-400">
                  ({intelData.adaptive.governance.configVersionTag})
                </span>
              </div>
              <div className="text-[11px] font-mono text-slate-400">
                AI Self-Promotion: BLOCKED · Bound Expansion: BLOCKED
                {intelData.adaptive.governance.lastRollback
                  ? ` · Last Auto-Rollback: ${intelData.adaptive.governance.lastRollback.reason}`
                  : ''}
              </div>
            </div>
          )}

          {intelData?.snapshot && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-3.5">
                <div className="text-[11px] text-slate-400 uppercase">Observed OI & Regime</div>
                <div className="text-sm font-mono font-semibold text-slate-100 mt-1">{intelData.snapshot.openInterest.oiPriceRegime}</div>
                <div className="text-xs font-mono text-slate-400 mt-1">
                  15m OI {intelData.snapshot.openInterest.oiChange15mPct >= 0 ? '+' : ''}{intelData.snapshot.openInterest.oiChange15mPct}% · 1h {intelData.snapshot.openInterest.oiChange1hPct}%
                </div>
              </div>
              <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-3.5">
                <div className="text-[11px] text-slate-400 uppercase">Order Flow & Liquidity</div>
                <div className="text-sm font-mono font-semibold text-slate-100 mt-1">
                  {intelData.snapshot.orderFlow.liquidityGrade} · {intelData.snapshot.orderFlow.spreadBps} bps
                </div>
                <div className="text-xs font-mono text-slate-400 mt-1">
                  Imbalance {intelData.snapshot.orderFlow.imbalanceRatio} · Vol {intelData.snapshot.volatility.regime}
                </div>
              </div>
              <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-3.5">
                <div className="text-[11px] text-slate-400 uppercase">Funding & Carry</div>
                <div className="text-sm font-mono font-semibold text-slate-100 mt-1">{intelData.snapshot.funding.crowdingBias}</div>
                <div className="text-xs font-mono text-slate-400 mt-1">
                  Rate {(intelData.snapshot.funding.fundingRate * 100).toFixed(4)}% · Carry ${intelData.snapshot.funding.estimatedIntervalCostUsd}/1k
                </div>
              </div>
              <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-3.5">
                <div className="text-[11px] text-slate-400 uppercase">
                  Liquidations ({intelData.snapshot.liquidations.sourceMode})
                </div>
                <div className="text-sm font-mono font-semibold text-amber-300 mt-1">
                  +${intelData.snapshot.liquidations.estimatedClusterAboveUsd.toLocaleString()} / -${intelData.snapshot.liquidations.estimatedClusterBelowUsd.toLocaleString()}
                </div>
                <div className="text-[11px] text-slate-400 mt-1 truncate" title={intelData.snapshot.liquidations.notes}>
                  {intelData.snapshot.liquidations.notes}
                </div>
              </div>
            </div>
          )}

          {Array.isArray(intelData?.rankedStrategies) && (
            <div className="rounded-lg bg-[#141E30] border border-[#23324B] overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="border-b border-[#23324B] text-slate-400">
                  <tr>
                    <th className="px-3 py-2">Rank</th>
                    <th className="px-3 py-2">Strategy</th>
                    <th className="px-3 py-2 text-right">Score</th>
                    <th className="px-3 py-2 text-center">Deterministic Gate</th>
                    <th className="px-3 py-2">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#23324B]">
                  {intelData.rankedStrategies.map((r: any) => (
                    <tr key={r.strategyId}>
                      <td className="px-3 py-2 font-mono text-slate-300">#{r.rank} ({r.tier})</td>
                      <td className="px-3 py-2 font-medium text-slate-100">{r.label}</td>
                      <td className="px-3 py-2 text-right font-mono text-slate-200">{r.qualityScore}/100</td>
                      <td className={`px-3 py-2 text-center font-mono ${r.deterministicPassed ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                        {r.deterministicPassed ? 'PASSED' : 'BLOCKED'}
                      </td>
                      <td className="px-3 py-2 text-slate-400">{r.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#23324B] pb-2">
              <span className="text-xs font-semibold text-slate-200">
                AI Market Analyst Output {aiAnalysis ? `(${aiAnalysis.modelUsed} · ${aiAnalysis.mode})` : ''}
              </span>
              <span className="text-[11px] font-mono text-amber-300">
                READ-ONLY GUARD: CANNOT EXECUTE TRADES OR MODIFY/REMOVE SL
              </span>
            </div>
            {aiAnalysis ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                <div>
                  <div className="font-semibold text-emerald-400 mb-1">Observed Facts</div>
                  <ul className="list-disc pl-4 space-y-1 text-slate-300">
                    {aiAnalysis.facts.map((f: string, idx: number) => <li key={idx}>{f}</li>)}
                  </ul>
                  <div className="font-semibold text-amber-300 mt-3 mb-1">Model Estimates</div>
                  <ul className="list-disc pl-4 space-y-1 text-slate-300">
                    {aiAnalysis.estimates.map((e: string, idx: number) => <li key={idx}>{e}</li>)}
                  </ul>
                </div>
                <div>
                  <div className="font-semibold text-sky-400 mb-1">Recommendations & No-Trade Context</div>
                  <ul className="list-disc pl-4 space-y-1 text-slate-300">
                    {aiAnalysis.recommendations.map((rec: string, idx: number) => <li key={idx}>{rec}</li>)}
                  </ul>
                  {aiAnalysis.noTradeReason && (
                    <div className="mt-2 p-2 rounded bg-[#0E1626] border border-[#F87171]/40 text-[#F87171]">
                      No-Trade Reason: {aiAnalysis.noTradeReason}
                    </div>
                  )}
                  {aiAnalysis.riskWarnings?.length > 0 && (
                    <div className="mt-2 text-amber-300 space-y-0.5">
                      {aiAnalysis.riskWarnings.map((w: string, i: number) => <div key={i}>⚠ {w}</div>)}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <p className="text-xs text-slate-400">
                Click Run AI Analysis to evaluate live telemetry with separated Facts, Estimates, Assumptions, and Risk Warnings.
              </p>
            )}
          </div>

          <AiDecisionIntelligencePanel
            tradingMode={tradingMode}
            symbol={intelSymbol}
            activeStrategyMode={String(activeStrategyConfig?.sniperStrategyMode || '')}
            closedTrades={closedTrades}
            journalRows={journalRows}
            intelSnapshot={intelData?.snapshot || null}
            rankedStrategies={intelData?.rankedStrategies || null}
            aiAnalysis={aiAnalysis}
            adaptiveMode={adaptiveMode}
            markPrice={
              markets
                ? Number(getMarketTicker(markets, intelSymbol)?.markPrice || 0) || null
                : null
            }
          />
        </div>
      )}

      {/* TAB 6: ISOLATED WHAT-IF SIMULATOR */}
      {section === 'simulator' && (
        <div className="space-y-4">
          <div className="rounded-lg bg-amber-950/20 border border-amber-500/40 px-4 py-2.5 text-xs text-amber-200 font-medium">
            ISOLATED HYPOTHETICAL SIMULATION — Results never modify live records, journal entries, or Trade DNA analytics.
          </div>
          <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 flex flex-wrap items-end gap-4">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Strategy Filter</label>
              <select
                value={whatIfStrategy}
                onChange={(e) => setWhatIfStrategy(e.target.value)}
                className="bg-[#0E1626] border border-[#23324B] rounded px-3 py-1.5 text-xs text-slate-200"
              >
                <option value="ALL">ALL STRATEGIES</option>
                <option value="EMA_9_21_MOMENTUM_5M">$15 Micro (EMA)</option>
                <option value="PA_SNIPER_25">$25 PA SNIPER (Pure PA)</option>
                <option value="CAMARILLA_SNAPBACK_25">$25 Trend &amp; S/R Pivot</option>
                <option value="UNIFIED_MTF_PULLBACK">$50 Swing</option>
                <option value="SMC_FVG_SWEEP">SMC FVG Sweep</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Target Override ($)</label>
              <div className="flex items-center gap-1">
                {[15, 25, 50].map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setWhatIfTarget(v)}
                    className={`px-2.5 py-1.5 rounded text-xs font-mono border ${
                      whatIfTarget === v ? 'bg-[#23324B] border-slate-400 text-white' : 'bg-[#0E1626] border-[#23324B] text-slate-400'
                    }`}
                  >
                    ${v}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Extra Slippage (bps)</label>
              <input
                type="number"
                min={0}
                max={25}
                value={whatIfSlippageBps}
                onChange={(e) => setWhatIfSlippageBps(Math.max(0, Number(e.target.value) || 0))}
                className="w-20 bg-[#0E1626] border border-[#23324B] rounded px-2.5 py-1.5 text-xs font-mono text-slate-200"
              />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer pb-1.5">
              <input
                type="checkbox"
                checked={whatIfRunner}
                onChange={(e) => setWhatIfRunner(e.target.checked)}
              />
              <span>Extended Runner</span>
            </label>
            <button
              type="button"
              onClick={() => void handleRunWhatIf()}
              className="px-4 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
            >
              Run Simulation
            </button>
          </div>

          {whatIfResult && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-3.5">
                <div className="text-[11px] text-slate-400">Baseline Net P&L ({whatIfResult.tradesEvaluated} trades)</div>
                <div className="text-base font-mono font-semibold text-slate-100 mt-1">{fmtSignedUsd(whatIfResult.baseline.netPnlUsd)}</div>
              </div>
              <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-3.5">
                <div className="text-[11px] text-slate-400">Simulated Net P&L</div>
                <div className={`text-base font-mono font-semibold mt-1 ${whatIfResult.simulated.netPnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                  {fmtSignedUsd(whatIfResult.simulated.netPnlUsd)} (Δ {fmtSignedUsd(whatIfResult.simulated.deltaNetPnlUsd)})
                </div>
              </div>
              <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-3.5">
                <div className="text-[11px] text-slate-400">Win % / Profit Factor</div>
                <div className="text-base font-mono font-semibold text-slate-100 mt-1">
                  {whatIfResult.simulated.winRatePct}% · PF {whatIfResult.simulated.profitFactor}
                </div>
              </div>
              <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-3.5">
                <div className="text-[11px] text-slate-400">Simulated Max DD</div>
                <div className="text-base font-mono font-semibold text-[#F87171] mt-1">
                  -${whatIfResult.simulated.maxDrawdownUsd.toFixed(2)}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 7: DRIFT MONITOR, PERIODIC REPORTS & ORDER SAFETY */}
      {section === 'drift' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-slate-100">Strategy Drift Monitor</h4>
                <span className={`text-xs font-mono px-2 py-0.5 rounded border ${
                  driftEval?.status === 'DRIFT_ALERT'
                    ? 'border-[#F87171]/50 text-[#F87171]'
                    : driftEval?.status === 'INSUFFICIENT_DATA'
                    ? 'border-amber-400/40 text-amber-300'
                    : 'border-[#10B981]/50 text-[#10B981]'
                }`}>
                  {driftEval?.status || 'LOADING'} ({driftEval?.sampleSize ?? 0}/{driftEval?.minSampleSize ?? 15})
                </span>
              </div>
              <p className="text-xs text-slate-400">{driftEval?.summary || 'Checking closed trade sample size...'}</p>
              {driftEval?.alerts?.length > 0 && (
                <div className="space-y-1 pt-1 border-t border-[#23324B]">
                  {driftEval.alerts.map((a: any) => (
                    <div key={a.alertKey} className="text-xs text-[#F87171] font-mono">
                      [{a.metric}] {a.message}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2.5">
              <h4 className="text-sm font-semibold text-slate-100">Order Safety & Reconciliation Engine</h4>
              <div className="grid grid-cols-3 gap-2 text-xs font-mono">
                <div className="p-2 rounded bg-[#0E1626] border border-[#23324B]">
                  <div className="text-[10px] text-slate-400">Active Tracked</div>
                  <div className="text-sm text-slate-100">{orderSafety?.activeOrderCount ?? 0}</div>
                </div>
                <div className="p-2 rounded bg-[#0E1626] border border-[#23324B]">
                  <div className="text-[10px] text-slate-400">Duplicates Blocked</div>
                  <div className="text-sm text-emerald-400">{orderSafety?.duplicateBlocksCount ?? 0}</div>
                </div>
                <div className="p-2 rounded bg-[#0E1626] border border-[#23324B]">
                  <div className="text-[10px] text-slate-400">Timeout Reconciles</div>
                  <div className="text-sm text-amber-300">{orderSafety?.uncertainReconciliationsCount ?? 0}</div>
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-sm font-semibold text-slate-100">Periodic Performance Report</h4>
              <div className="flex items-center gap-1">
                {(['DAILY', 'WEEKLY', 'MONTHLY'] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setReportPeriod(p)}
                    className={`px-2.5 py-1 rounded text-[11px] font-mono ${
                      reportPeriod === p ? 'bg-[#23324B] text-white' : 'bg-[#0E1626] text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
            {periodicReport && (
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs font-mono">
                <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B]">
                  <div className="text-[10px] text-slate-400">Trades / Win%</div>
                  <div className="text-sm text-slate-100 mt-0.5">{periodicReport.tradesCount} · {periodicReport.winRatePct}%</div>
                </div>
                <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B]">
                  <div className="text-[10px] text-slate-400">Net P&L</div>
                  <div className={`text-sm mt-0.5 ${periodicReport.netPnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                    {fmtSignedUsd(periodicReport.netPnlUsd)}
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B]">
                  <div className="text-[10px] text-slate-400">Expectancy</div>
                  <div className="text-sm text-slate-100 mt-0.5">{fmtSignedUsd(periodicReport.expectancyUsd)}</div>
                </div>
                <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B]">
                  <div className="text-[10px] text-slate-400">Profit Factor</div>
                  <div className="text-sm text-slate-100 mt-0.5">{periodicReport.profitFactor}</div>
                </div>
                <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B]">
                  <div className="text-[10px] text-slate-400">Max DD</div>
                  <div className="text-sm text-[#F87171] mt-0.5">-${periodicReport.maxDrawdownUsd.toFixed(2)}</div>
                </div>
              </div>
            )}
            {periodicReport?.insufficientDataNotice && (
              <div className="text-xs text-amber-300">{periodicReport.insufficientDataNotice}</div>
            )}
          </div>
        </div>
      )}
    </section>
    </div>
  );
};

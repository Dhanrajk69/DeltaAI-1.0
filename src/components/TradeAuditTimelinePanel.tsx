import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Shield,
  TrendingUp,
  TrendingDown,
  Clock,
  Layers,
  Lock,
  ArrowRight,
  AlertTriangle,
  RefreshCw,
  Download,
  CheckCircle2,
  ShieldAlert,
  Search,
} from 'lucide-react';
import type {
  ClosedTrade,
  OptionAuditLog,
  Position,
  TradingMode,
} from '../types';
import { filterTradesByMode } from '../utils/modeIsolation';
import { computePairCoinQty } from '../utils/pairSpecs';
import {
  buildUnifiedAuditTimeline,
  evaluateCombinedExchangeSyncHealth,
  type CombinedExchangeSyncHealth,
  type UnifiedAnalyticsEventInput,
  type UnifiedAuditDomain,
  type UnifiedAuditTimelineEntry,
  type UnifiedJournalRowInput,
  type UnifiedSuggestedActionId,
} from '../utils/unifiedAuditTimeline';
import { authFetch } from '../services/firebaseClient';

interface CapitalExposureLike {
  equityUsd: number;
  usedMarginUsd: number;
  availableMarginUsd: number;
  openPositionNotionalUsd: number;
  estimatedMaxLossAtStopsUsd: number;
  aggregateRiskPct: number;
  marginUtilizationPct: number;
  exposureBySymbol: Record<string, { symbol: string; side: string; notionalUsd: number; marginUsd: number; estimatedMaxLossUsd: number }>;
  exposureByStrategy: Record<string, { strategyId: string; positions: number; notionalUsd: number; marginUsd: number; estimatedMaxLossUsd: number }>;
}

export interface TradeAuditTimelinePanelProps {
  tradingMode: TradingMode;
  positions?: Position[];
  closedTrades?: ClosedTrade[];
  journalRows?: UnifiedJournalRowInput[];
  optionsAuditLogs?: Array<OptionAuditLog & { mode?: string }>;
  analyticsEvents?: UnifiedAnalyticsEventInput[];
  portfolio?: {
    totalEquity?: number;
    availableBalance?: number;
    usedMargin?: number;
    unrealisedPnl?: number;
    realisedPnl?: number;
  } | null;
  consecutiveLosses?: number;
  capitalExposure?: CapitalExposureLike | null;
  compact?: boolean;
  defaultDomainFilter?: 'ALL' | 'FUTURES' | 'OPTIONS';
  onReconcileNow?: () => Promise<void> | void;
  onActionTriggered?: (actionId: UnifiedSuggestedActionId, entry?: UnifiedAuditTimelineEntry) => void;
}

type CategoryFilter = 'ALL' | 'ORDERS_FILLS' | 'SL_RATCHET_ROLLS' | 'BLOCKS_SYNC';

const fmtUsd = (v: number): string => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;
const fmtPrice = (v: number): string => {
  if (!Number.isFinite(v) || v <= 0) return '—';
  const abs = Math.abs(v);
  const decimals = abs >= 100 ? 2 : abs >= 1 ? 3 : 5;
  return `$${v.toFixed(decimals)}`;
};

const computePositionNotionalUsd = (p: Position): number => {
  const direct = Number(p.notionalUsd);
  if (Number.isFinite(direct) && direct > 0) return Math.abs(direct);
  const price = Number(p.markPrice || p.entryPrice || 0);
  const contracts = Math.abs(Number(p.size || 0));
  if (!(price > 0) || !(contracts > 0)) return 0;
  const coinQty = computePairCoinQty(contracts, p.symbol);
  return Math.abs(coinQty * price);
};

export const TradeAuditTimelinePanel: React.FC<TradeAuditTimelinePanelProps> = ({
  tradingMode,
  positions = [],
  closedTrades = [],
  journalRows = [],
  optionsAuditLogs = [],
  analyticsEvents = [],
  portfolio,
  consecutiveLosses = 0,
  capitalExposure,
  compact = false,
  defaultDomainFilter = 'ALL',
  onReconcileNow,
  onActionTriggered,
}) => {
  const [selectedTradeId, setSelectedTradeId] = useState<string>('LATEST');
  const [domainFilter, setDomainFilter] = useState<'ALL' | 'FUTURES' | 'OPTIONS'>(defaultDomainFilter);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('ALL');
  const [symbolQuery, setSymbolQuery] = useState<string>('');
  const [serverTimeline, setServerTimeline] = useState<UnifiedAuditTimelineEntry[]>([]);
  const [serverSyncHealth, setServerSyncHealth] = useState<CombinedExchangeSyncHealth | null>(null);
  const [isLoadingServer, setIsLoadingServer] = useState<boolean>(false);
  const [isReconciling, setIsReconciling] = useState<boolean>(false);
  const [isRetryingOptExit, setIsRetryingOptExit] = useState<boolean>(false);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const reqEpochRef = useRef<number>(0);

  const fetchUnifiedServerTimeline = useCallback(async () => {
    const epoch = ++reqEpochRef.current;
    setIsLoadingServer(true);
    try {
      const res = await authFetch(
        `/api/execution/unified-timeline?mode=${tradingMode}&limit=200&_t=${Date.now()}`,
        { cache: 'no-store', headers: { 'Cache-Control': 'no-store' } }
      );
      if (!res.ok || epoch !== reqEpochRef.current) return;
      const data = await res.json().catch(() => null);
      if (epoch !== reqEpochRef.current || !data?.success) return;
      if (Array.isArray(data.timeline)) {
        setServerTimeline(data.timeline);
      }
      if (data.syncHealth) {
        setServerSyncHealth(data.syncHealth as CombinedExchangeSyncHealth);
      }
    } catch {
      // Non-fatal fallback to local client props
    } finally {
      if (epoch === reqEpochRef.current) {
        setIsLoadingServer(false);
      }
    }
  }, [tradingMode]);

  useEffect(() => {
    reqEpochRef.current += 1;
    setServerTimeline([]);
    setServerSyncHealth(null);
    setActionFeedback(null);
    void fetchUnifiedServerTimeline();
    const timer = window.setInterval(() => {
      void fetchUnifiedServerTimeline();
    }, 8000);
    return () => window.clearInterval(timer);
  }, [fetchUnifiedServerTimeline]);

  const handleRunCombinedReconcile = useCallback(async () => {
    if (isReconciling) return;
    setIsReconciling(true);
    setActionFeedback(null);
    try {
      if (onReconcileNow) {
        await onReconcileNow();
      }
      const res = await authFetch('/api/reliability/reconcile-now', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: tradingMode }),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.optionsSyncHealth) {
        setServerSyncHealth(data.optionsSyncHealth as CombinedExchangeSyncHealth);
      }
      if (data?.reconciliation?.summary) {
        setActionFeedback(
          `${data.reconciliation.summary}${
            data?.optionsSyncHealth?.options?.summary ? ` · Options: ${data.optionsSyncHealth.options.summary}` : ''
          }`
        );
      } else {
        setActionFeedback(`Exchange reconciliation completed for ${tradingMode}.`);
      }
      await fetchUnifiedServerTimeline();
    } catch (err: any) {
      setActionFeedback(`Reconciliation failed: ${err?.message || 'Network error'}`);
    } finally {
      setIsReconciling(false);
    }
  }, [isReconciling, onReconcileNow, tradingMode, fetchUnifiedServerTimeline]);

  const handleRetryOptionsExit = useCallback(async () => {
    if (isRetryingOptExit) return;
    setIsRetryingOptExit(true);
    setActionFeedback(null);
    try {
      const res = await authFetch('/api/delta/options/recover-exit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: tradingMode,
          underlying: serverSyncHealth?.options?.activeUnderlying || undefined,
          strategyGroupId: serverSyncHealth?.options?.strategyGroupId || undefined,
          strategyName: serverSyncHealth?.options?.activeStrategyName || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.ok) {
        setActionFeedback('Options coordinated exit verified flat and 1/1 Strategy Lock released.');
      } else {
        setActionFeedback(data?.error || 'Residual option legs remain on exchange; retry after checking order status.');
      }
      await fetchUnifiedServerTimeline();
    } catch (err: any) {
      setActionFeedback(`Options recovery failed: ${err?.message || 'Network error'}`);
    } finally {
      setIsRetryingOptExit(false);
    }
  }, [isRetryingOptExit, tradingMode, serverSyncHealth, fetchUnifiedServerTimeline]);

  const handleTimelineAction = useCallback(
    async (actionId: UnifiedSuggestedActionId, entry?: UnifiedAuditTimelineEntry) => {
      if (actionId === 'RECONCILE_EXCHANGE' || actionId === 'SYNC_ACCOUNT') {
        await handleRunCombinedReconcile();
      } else if (actionId === 'RETRY_OPTIONS_EXIT') {
        await handleRetryOptionsExit();
      } else if (actionId === 'REFRESH_OPTIONS_CHAIN') {
        window.dispatchEvent(new CustomEvent('delta-refresh-options-chain'));
        setActionFeedback('Triggered live Options chain refresh.');
      } else if (actionId === 'OPEN_OPTIONS_LAB') {
        window.dispatchEvent(new CustomEvent('delta-navigate-tab', { detail: { tab: 'options-lab' } }));
      } else if (actionId === 'VIEW_GUARD') {
        window.dispatchEvent(new CustomEvent('delta-open-daily-guard', { detail: { mode: tradingMode, symbol: entry?.symbol } }));
      }
      onActionTriggered?.(actionId, entry);
    },
    [handleRunCombinedReconcile, handleRetryOptionsExit, tradingMode, onActionTriggered]
  );

  // Strictly scope runtime records to active environment (Live vs Paper)
  const scopedClosedTrades = useMemo(
    () => filterTradesByMode(closedTrades, tradingMode),
    [closedTrades, tradingMode]
  );

  const scopedJournal = useMemo(
    () => journalRows.filter((r) => String(r.mode || '').toUpperCase() === tradingMode),
    [journalRows, tradingMode]
  );

  // Merge backend unified timeline + real-time client events cleanly
  const mergedUnifiedTimeline = useMemo(() => {
    const localEntries = buildUnifiedAuditTimeline({
      mode: tradingMode,
      journalRows: scopedJournal,
      closedTrades: scopedClosedTrades,
      optionsAuditLogs,
      analyticsEvents,
      limit: 200,
    });

    const combined = [...serverTimeline, ...localEntries];
    const dedupMap = new Map<string, UnifiedAuditTimelineEntry>();
    for (const item of combined) {
      if (item.mode !== tradingMode) continue;
      if (!dedupMap.has(item.id)) {
        dedupMap.set(item.id, item);
      }
    }
    return Array.from(dedupMap.values()).sort((a, b) => b.timestampMs - a.timestampMs);
  }, [tradingMode, serverTimeline, scopedJournal, scopedClosedTrades, optionsAuditLogs, analyticsEvents]);

  const counts = useMemo(() => {
    let futures = 0;
    let options = 0;
    let blockers = 0;
    for (const item of mergedUnifiedTimeline) {
      if (item.domain === 'FUTURES') futures += 1;
      else if (item.domain === 'OPTIONS') options += 1;
      if (item.category === 'BLOCKER') blockers += 1;
    }
    return { total: mergedUnifiedTimeline.length, futures, options, blockers };
  }, [mergedUnifiedTimeline]);

  const filteredTimeline = useMemo(() => {
    const q = symbolQuery.trim().toUpperCase();
    return mergedUnifiedTimeline.filter((entry) => {
      if (domainFilter !== 'ALL' && entry.domain !== domainFilter) return false;
      if (categoryFilter === 'ORDERS_FILLS') {
        if (entry.category !== 'ORDER' && entry.category !== 'FILL' && entry.category !== 'SETTLEMENT') return false;
      } else if (categoryFilter === 'SL_RATCHET_ROLLS') {
        if (entry.category !== 'SL_TP_RATCHET') return false;
      } else if (categoryFilter === 'BLOCKS_SYNC') {
        if (entry.category !== 'BLOCKER' && entry.category !== 'RECONCILE') return false;
      }
      if (q) {
        const hay = `${entry.symbol} ${entry.strategyId} ${entry.eventType} ${entry.summary} ${entry.orderId || ''} ${entry.clientOrderId || ''}`.toUpperCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [mergedUnifiedTimeline, domainFilter, categoryFilter, symbolQuery]);

  const effectiveSyncHealth = useMemo(() => {
    if (serverSyncHealth && serverSyncHealth.mode === tradingMode) {
      return serverSyncHealth;
    }
    return evaluateCombinedExchangeSyncHealth({
      mode: tradingMode,
      futuresPositions: positions,
    });
  }, [serverSyncHealth, tradingMode, positions]);

  // Derive Risk & Exposure metrics from actual runtime state (when not compact)
  const exposureMetrics = useMemo(() => {
    const totalEquity = Number(portfolio?.totalEquity ?? capitalExposure?.equityUsd ?? 0);
    const usedMargin = Number(
      portfolio?.usedMargin ??
        positions.reduce((s, p) => s + Math.abs(Number(p.margin || p.usedMarginUsd || 0)), 0)
    );
    const availableMargin = Number(
      portfolio?.availableBalance ?? Math.max(0, totalEquity - usedMargin)
    );
    const unrealizedPnl = positions.reduce(
      (s, p) => s + Number(p.unrealisedPnl ?? p.unrealized_pnl ?? 0),
      0
    );
    const realizedPnl = scopedClosedTrades.reduce(
      (s, t) => s + Number(t.realisedPnl ?? 0),
      0
    );

    const startOfUtcDay = new Date();
    startOfUtcDay.setUTCHours(0, 0, 0, 0);
    const dailyTrades = scopedClosedTrades.filter(
      (t) => Number(t.closedAt || 0) >= startOfUtcDay.getTime()
    );
    const dailyRealizedPnl = dailyTrades.reduce((s, t) => s + Number(t.realisedPnl ?? 0), 0);
    const dailyPnl = dailyRealizedPnl + unrealizedPnl;
    const dailyLoss = dailyPnl < 0 ? Math.abs(dailyPnl) : 0;

    const totalOpenExposure = positions.reduce((s, p) => s + computePositionNotionalUsd(p), 0);

    const bySymbol = new Map<string, { symbol: string; notional: number; margin: number; side: string }>();
    const byStrategy = new Map<string, { strategy: string; count: number; notional: number; margin: number }>();

    for (const p of positions) {
      const sym = String(p.symbol || 'UNKNOWN').toUpperCase();
      const notional = computePositionNotionalUsd(p);
      const margin = Math.abs(Number(p.margin || p.usedMarginUsd || 0));
      const existingSym = bySymbol.get(sym);
      bySymbol.set(sym, {
        symbol: sym,
        notional: (existingSym?.notional || 0) + notional,
        margin: (existingSym?.margin || 0) + margin,
        side: existingSym && existingSym.side !== p.side ? 'MIXED' : p.side,
      });

      const stratKey = String((p as any).strategyMode || (p as any).strategy || 'MANUAL_OR_EXCHANGE');
      const existingStrat = byStrategy.get(stratKey);
      byStrategy.set(stratKey, {
        strategy: stratKey,
        count: (existingStrat?.count || 0) + 1,
        notional: (existingStrat?.notional || 0) + notional,
        margin: (existingStrat?.margin || 0) + margin,
      });
    }

    const largestSymbolNotional = Math.max(
      0,
      ...Array.from(bySymbol.values()).map((x) => x.notional)
    );
    const concentrationPct =
      totalOpenExposure > 0 ? (largestSymbolNotional / totalOpenExposure) * 100 : 0;
    const riskUtilPct = totalEquity > 0 ? (usedMargin / totalEquity) * 100 : 0;

    return {
      totalEquity,
      usedMargin,
      availableMargin,
      unrealizedPnl,
      realizedPnl,
      dailyPnl,
      dailyLoss,
      totalOpenExposure,
      concentrationPct,
      riskUtilPct,
      bySymbol: Array.from(bySymbol.values()).sort((a, b) => b.notional - a.notional),
      byStrategy: Array.from(byStrategy.values()).sort((a, b) => b.notional - a.notional),
    };
  }, [positions, scopedClosedTrades, portfolio, capitalExposure]);

  // Select trade to display immutable Initial SL vs Active Trailed SL timeline
  const selectedClosedTrade = useMemo(() => {
    if (scopedClosedTrades.length === 0) return null;
    if (selectedTradeId === 'LATEST') {
      return [...scopedClosedTrades].sort((a, b) => Number(b.closedAt || 0) - Number(a.closedAt || 0))[0];
    }
    return scopedClosedTrades.find((t) => String(t.id) === selectedTradeId) || scopedClosedTrades[0];
  }, [scopedClosedTrades, selectedTradeId]);

  const selectedTradeJournalEvents = useMemo(() => {
    if (!selectedClosedTrade) return [];
    const openT = Number(selectedClosedTrade.openedAt || 0);
    const closeT = Number(selectedClosedTrade.closedAt || 0);
    if (!(openT > 0) || !(closeT > 0)) return [];
    const sym = String(selectedClosedTrade.symbol || '').toUpperCase();
    return scopedJournal.filter((j) => {
      if (String(j.symbol || '').toUpperCase() !== sym) return false;
      const jt = Date.parse(j.timestampUtc);
      if (!Number.isFinite(jt)) return false;
      return jt >= openT - 120_000 && jt <= closeT + 120_000;
    });
  }, [selectedClosedTrade, scopedJournal]);

  const initialSlValue = useMemo(() => {
    if (!selectedClosedTrade) return null;
    const t = selectedClosedTrade as any;
    const direct = Number(t.initialStopLoss ?? t.initialSL ?? t.stopLossInitial ?? t.stopLoss ?? 0);
    if (direct > 0) return direct;
    const slEv = [...selectedTradeJournalEvents]
      .sort((a, b) => Date.parse(a.timestampUtc) - Date.parse(b.timestampUtc))
      .find(
        (e) =>
          (e.eventType.includes('ENTRY') || e.eventType.includes('INITIAL') || e.eventType.includes('STOP_SYNC')) &&
          typeof e.activeStopLoss === 'number' &&
          e.activeStopLoss > 0
      );
    return slEv?.activeStopLoss ?? null;
  }, [selectedClosedTrade, selectedTradeJournalEvents]);

  const finalActiveSlValue = useMemo(() => {
    if (!selectedClosedTrade) return null;
    const t = selectedClosedTrade as any;
    const direct = Number(t.activeStopLoss ?? t.trailingStopLoss ?? t.finalStopLoss ?? t.stopLoss ?? 0);
    if (direct > 0) return direct;
    const trailEvs = [...selectedTradeJournalEvents]
      .sort((a, b) => Date.parse(a.timestampUtc) - Date.parse(b.timestampUtc))
      .filter(
        (e) =>
          (e.eventType.includes('TRAIL') || e.eventType.includes('LADDER') || e.eventType.includes('EXIT')) &&
          typeof e.activeStopLoss === 'number' &&
          e.activeStopLoss > 0
      );
    return trailEvs.length > 0 ? trailEvs[trailEvs.length - 1].activeStopLoss ?? null : null;
  }, [selectedClosedTrade, selectedTradeJournalEvents]);

  const renderDomainTag = (domain: UnifiedAuditDomain) => {
    if (domain === 'OPTIONS') {
      return (
        <span className="px-1.5 py-0.5 rounded bg-[#082F49] border border-[#38BDF8]/40 font-mono text-[9.5px] font-bold text-[#38BDF8] shrink-0">
          OPTIONS
        </span>
      );
    }
    if (domain === 'FUTURES') {
      return (
        <span className="px-1.5 py-0.5 rounded bg-[#062419] border border-[#10B981]/40 font-mono text-[9.5px] font-bold text-[#10B981] shrink-0">
          FUTURES
        </span>
      );
    }
    return (
      <span className="px-1.5 py-0.5 rounded bg-[#141E30] border border-[#23324B] font-mono text-[9.5px] font-bold text-slate-400 shrink-0">
        SYSTEM
      </span>
    );
  };

  return (
    <div className="space-y-4">
      {/* 1. RISK & EXPOSURE DASHBOARD (Environment-Scoped, full view only) */}
      {!compact && (
        <div className="rounded-xl bg-[#141E30] border border-[#23324B] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#23324B] pb-3">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-[#38BDF8]" />
              <div>
                <h4 className="text-sm font-semibold text-slate-100">
                  Risk &amp; Exposure Dashboard ({tradingMode} Runtime)
                </h4>
                <p className="text-[11px] text-slate-400">
                  Live data strictly isolated to {tradingMode} accounts, positions &amp; closed fills
                </p>
              </div>
            </div>
            <span className="px-2 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-[10px] font-mono text-slate-300 tabular-nums">
              Margin Utilization: {exposureMetrics.riskUtilPct.toFixed(1)}%
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
            {[
              { label: 'Total Open Exposure', value: `$${exposureMetrics.totalOpenExposure.toFixed(2)}`, tone: 'text-slate-100' },
              { label: 'Available Margin', value: `$${exposureMetrics.availableMargin.toFixed(2)}`, tone: 'text-slate-100' },
              { label: 'Used Margin', value: `$${exposureMetrics.usedMargin.toFixed(2)}`, tone: 'text-amber-300' },
              { label: 'Unrealized P&L', value: fmtUsd(exposureMetrics.unrealizedPnl), tone: exposureMetrics.unrealizedPnl >= 0 ? 'text-[#10B981]' : 'text-[#F87171]' },
              { label: 'Realized P&L', value: fmtUsd(exposureMetrics.realizedPnl), tone: exposureMetrics.realizedPnl >= 0 ? 'text-[#10B981]' : 'text-[#F87171]' },
              { label: 'Daily P&L (UTC)', value: fmtUsd(exposureMetrics.dailyPnl), tone: exposureMetrics.dailyPnl >= 0 ? 'text-[#10B981]' : 'text-[#F87171]' },
              { label: 'Daily Loss', value: `$${exposureMetrics.dailyLoss.toFixed(2)}`, tone: exposureMetrics.dailyLoss > 0 ? 'text-[#F87171]' : 'text-slate-300' },
              { label: 'Consecutive Losses', value: String(consecutiveLosses), tone: consecutiveLosses >= 2 ? 'text-[#F87171]' : 'text-slate-100' },
              { label: 'Concentration', value: `${exposureMetrics.concentrationPct.toFixed(1)}%`, tone: exposureMetrics.concentrationPct >= 80 && positions.length > 1 ? 'text-[#FBBF24]' : 'text-slate-200' },
              { label: 'Open Positions', value: String(positions.length), tone: 'text-[#38BDF8]' },
            ].map((kpi) => (
              <div key={kpi.label} className="rounded-lg bg-[#0E1626] border border-[#23324B] p-2.5">
                <div className="text-[10.5px] text-slate-400">{kpi.label}</div>
                <div className={`text-sm font-semibold font-mono tabular-nums mt-0.5 ${kpi.tone}`}>
                  {kpi.value}
                </div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="rounded-lg bg-[#0E1626] border border-[#23324B] p-3">
              <div className="text-[11px] font-semibold text-slate-300 mb-2 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span>Instrument-Wise Exposure</span>
              </div>
              {exposureMetrics.bySymbol.length === 0 ? (
                <div className="text-[11px] text-slate-500">Zero open positions in {tradingMode} mode.</div>
              ) : (
                <div className="space-y-1.5 font-mono text-[11px] tabular-nums">
                  {exposureMetrics.bySymbol.map((row) => (
                    <div key={row.symbol} className="flex items-center justify-between border-b border-[#23324B]/60 pb-1 last:border-0">
                      <span className="text-slate-200">{row.symbol} <span className="text-slate-500">({row.side})</span></span>
                      <span className="text-slate-300">${row.notional.toFixed(2)} · Mgn ${row.margin.toFixed(2)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-lg bg-[#0E1626] border border-[#23324B] p-3">
              <div className="text-[11px] font-semibold text-slate-300 mb-2 flex items-center gap-1.5">
                <TrendingUp className="w-3.5 h-3.5 text-[#10B981]" />
                <span>Strategy-Wise Exposure</span>
              </div>
              {exposureMetrics.byStrategy.length === 0 ? (
                <div className="text-[11px] text-slate-500">Zero active strategy allocations in {tradingMode} mode.</div>
              ) : (
                <div className="space-y-1.5 font-mono text-[11px] tabular-nums">
                  {exposureMetrics.byStrategy.map((row) => (
                    <div key={row.strategy} className="flex items-center justify-between border-b border-[#23324B]/60 pb-1 last:border-0">
                      <span className="text-slate-200 truncate max-w-[55%]">{row.strategy} ({row.count})</span>
                      <span className="text-slate-300">${row.notional.toFixed(2)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 2. UNIFIED FUTURES + OPTIONS LIVE TRADE & ORDER AUDIT TIMELINE */}
      <div className="rounded-xl bg-[#141E30] border border-[#23324B] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#23324B] pb-3">
          <div className="flex items-center gap-2 min-w-0">
            <Clock className="w-4 h-4 text-[#38BDF8] shrink-0" />
            <div className="min-w-0">
              <h4 className="text-sm font-semibold text-slate-100 truncate">
                Unified Live Trade &amp; Order Audit Timeline ({tradingMode})
              </h4>
              <p className="text-[11px] text-slate-400">
                Chronological Futures &amp; Options orders, fills, <strong className="text-slate-200">Initial SL</strong> vs <strong className="text-slate-200">Active Trailed SL</strong>, reconciliations &amp; blockers
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={isReconciling}
              onClick={() => void handleRunCombinedReconcile()}
              className="px-2.5 py-1 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#38BDF8]/40 text-[#38BDF8] text-[10.5px] font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3 h-3 ${isReconciling ? 'animate-spin' : ''}`} />
              <span>{isReconciling ? 'Reconciling...' : 'Reconcile Futures & Options'}</span>
            </button>
            <button
              type="button"
              disabled={isLoadingServer}
              onClick={() => void fetchUnifiedServerTimeline()}
              className="px-2 py-1 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-slate-300 text-[10.5px] font-semibold inline-flex items-center gap-1 cursor-pointer"
              title="Refresh unified timeline from backend"
            >
              <RefreshCw className={`w-3 h-3 ${isLoadingServer ? 'animate-spin' : ''}`} />
              <span>Sync</span>
            </button>
            {!compact && (
              <a
                href="/api/reliability/journal.csv"
                className="px-2 py-1 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-slate-300 text-[10.5px] font-semibold inline-flex items-center gap-1"
              >
                <Download className="w-3 h-3" />
                <span>CSV</span>
              </a>
            )}
          </div>
        </div>

        {/* Combined Futures + Options Exchange Sync Health Strip */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px] font-mono tabular-nums">
          <div className="rounded-lg bg-[#0E1626] border border-[#23324B] px-3 py-2 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] uppercase text-slate-400 font-sans font-semibold flex items-center gap-1.5">
                {effectiveSyncHealth.futures.status === 'DISCREPANCY_PAUSED' ||
                effectiveSyncHealth.futures.status === 'EXCHANGE_UNAVAILABLE' ? (
                  <ShieldAlert className="w-3.5 h-3.5 text-[#F87171]" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981]" />
                )}
                <span>Futures Exchange Parity</span>
              </div>
              <div className="text-[11px] text-slate-200 truncate mt-0.5" title={effectiveSyncHealth.futures.summary}>
                {effectiveSyncHealth.futures.summary}
              </div>
            </div>
            <span
              className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold shrink-0 ${
                effectiveSyncHealth.futures.status === 'DISCREPANCY_PAUSED' ||
                effectiveSyncHealth.futures.status === 'EXCHANGE_UNAVAILABLE'
                  ? 'bg-[#2A0E14] text-[#F87171] border border-[#F87171]/40'
                  : 'bg-[#062419] text-[#34D399] border border-[#10B981]/30'
              }`}
            >
              {effectiveSyncHealth.futures.status}
            </span>
          </div>

          <div className="rounded-lg bg-[#0E1626] border border-[#23324B] px-3 py-2 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-[10px] uppercase text-slate-400 font-sans font-semibold flex items-center gap-1.5">
                {effectiveSyncHealth.options.recoveryRequired || effectiveSyncHealth.options.status === 'DESYNC' ? (
                  <ShieldAlert className="w-3.5 h-3.5 text-[#F87171]" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#38BDF8]" />
                )}
                <span>Options Lab Sync &amp; 1/1 Lock</span>
              </div>
              <div className="text-[11px] text-slate-200 truncate mt-0.5" title={effectiveSyncHealth.options.summary}>
                {effectiveSyncHealth.options.summary}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {effectiveSyncHealth.options.recoveryRequired && (
                <button
                  type="button"
                  disabled={isRetryingOptExit}
                  onClick={() => void handleRetryOptionsExit()}
                  className="px-2 py-0.5 rounded bg-[#F87171] hover:bg-[#FCA5A5] text-[#1C1C1C] text-[9.5px] font-extrabold cursor-pointer disabled:opacity-50"
                >
                  {isRetryingOptExit ? 'Closing...' : 'Retry Exit'}
                </button>
              )}
              <span
                className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold ${
                  effectiveSyncHealth.options.recoveryRequired || effectiveSyncHealth.options.status === 'DESYNC'
                    ? 'bg-[#2A0E14] text-[#F87171] border border-[#F87171]/40'
                    : effectiveSyncHealth.options.status === 'SYNCED'
                    ? 'bg-[#082F49] text-[#38BDF8] border border-[#38BDF8]/40'
                    : 'bg-[#141E30] text-slate-400 border border-[#23324B]'
                }`}
              >
                {effectiveSyncHealth.options.status}
              </span>
            </div>
          </div>
        </div>

        {actionFeedback && (
          <div className="rounded-lg bg-[#0E1626] border border-[#38BDF8]/40 px-3 py-1.5 text-[11px] text-slate-200 flex items-center justify-between gap-2">
            <span>{actionFeedback}</span>
            <button
              type="button"
              onClick={() => setActionFeedback(null)}
              className="text-[10px] text-slate-400 hover:text-white cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Filter Toolbar: Domain + Event Category + Search */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex items-center gap-1 p-0.5 rounded-md bg-[#0E1626] border border-[#23324B]" role="group" aria-label="Filter audit domain">
              {(
                [
                  { id: 'ALL' as const, label: `All (${counts.total})` },
                  { id: 'FUTURES' as const, label: `Futures (${counts.futures})` },
                  { id: 'OPTIONS' as const, label: `Options Lab (${counts.options})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setDomainFilter(tab.id)}
                  className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase cursor-pointer transition ${
                    domainFilter === tab.id
                      ? 'bg-[#1B283E] text-[#38BDF8] border border-[#38BDF8]/40'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="inline-flex items-center gap-1 p-0.5 rounded-md bg-[#0E1626] border border-[#23324B]" role="group" aria-label="Filter audit category">
              {(
                [
                  { id: 'ALL' as const, label: 'All Events' },
                  { id: 'ORDERS_FILLS' as const, label: 'Orders & Fills' },
                  { id: 'SL_RATCHET_ROLLS' as const, label: 'SL / Ratchet / Rolls' },
                  { id: 'BLOCKS_SYNC' as const, label: `Blocks & Sync (${counts.blockers})` },
                ] as const
              ).map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategoryFilter(cat.id)}
                  className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase cursor-pointer transition ${
                    categoryFilter === cat.id
                      ? 'bg-[#1B283E] text-[#10B981] border border-[#10B981]/40'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>
          </div>

          <div className="relative flex items-center">
            <Search className="w-3 h-3 text-slate-500 absolute left-2 pointer-events-none" />
            <input
              type="text"
              value={symbolQuery}
              onChange={(e) => setSymbolQuery(e.target.value)}
              placeholder="Filter symbol, order ID..."
              aria-label="Filter timeline by symbol or order ID"
              className="pl-6 pr-2 py-1 rounded-md bg-[#0E1626] border border-[#23324B] text-[11px] font-mono text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-[#38BDF8] w-44"
            />
          </div>
        </div>

        {/* Immutable Initial SL vs Active Trailed SL Trade Inspector (Full view) */}
        {!compact && selectedClosedTrade && (
          <div className="rounded-lg bg-[#0E1626] border border-[#23324B] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-mono text-xs">
                <span className="font-bold text-white">{selectedClosedTrade.symbol}</span>
                <span className={selectedClosedTrade.side === 'LONG' ? 'text-[#10B981]' : 'text-[#F87171]'}>
                  {selectedClosedTrade.side === 'LONG' ? <TrendingUp className="w-3.5 h-3.5 inline mr-0.5" /> : <TrendingDown className="w-3.5 h-3.5 inline mr-0.5" />}
                  {selectedClosedTrade.side}
                </span>
                <span className="text-slate-400">
                  Entry {fmtPrice(Number(selectedClosedTrade.entryPrice || 0))} → Exit {fmtPrice(Number(selectedClosedTrade.exitPrice || 0))}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {scopedClosedTrades.length > 0 && (
                  <select
                    aria-label="Select closed trade for audit timeline"
                    value={selectedTradeId}
                    onChange={(e) => setSelectedTradeId(e.target.value)}
                    className="rounded-md bg-[#141E30] border border-[#23324B] px-2 py-1 text-[10.5px] font-mono text-slate-200"
                  >
                    <option value="LATEST">Latest Closed Trade</option>
                    {scopedClosedTrades.slice(0, 20).map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.symbol} · {t.side} · {fmtUsd(Number(t.realisedPnl || 0))}
                      </option>
                    ))}
                  </select>
                )}
                <span className={`font-mono text-xs font-bold tabular-nums ${Number(selectedClosedTrade.realisedPnl || 0) >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                  Final P&amp;L: {fmtUsd(Number(selectedClosedTrade.realisedPnl || 0))}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px] font-mono tabular-nums">
              <div className="rounded-md bg-[#141E30] border border-[#23324B] px-3 py-2 flex items-center justify-between">
                <span className="text-slate-400 inline-flex items-center gap-1">
                  <Lock className="w-3 h-3 text-slate-400" />
                  Initial SL (Immutable)
                </span>
                <span className="text-slate-100 font-semibold">
                  {initialSlValue ? fmtPrice(initialSlValue) : 'Not recorded'}
                </span>
              </div>
              <div className="rounded-md bg-[#141E30] border border-[#23324B] px-3 py-2 flex items-center justify-between">
                <span className="text-slate-400 inline-flex items-center gap-1">
                  <ArrowRight className="w-3 h-3 text-[#38BDF8]" />
                  Active / Final Trailed SL
                </span>
                <span className="text-[#38BDF8] font-semibold">
                  {finalActiveSlValue ? fmtPrice(finalActiveSlValue) : 'Not recorded'}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Chronological Unified Stream */}
        <div className={`space-y-1.5 overflow-y-auto pr-1 ${compact ? 'max-h-64' : 'max-h-80'}`}>
          {filteredTimeline.length === 0 ? (
            <div className="rounded-lg bg-[#0E1626] border border-[#23324B] px-3 py-4 text-[11px] text-slate-400 flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                <span>
                  No {domainFilter === 'ALL' ? '' : `${domainFilter} `}audit events matching current filters in {tradingMode} mode.
                </span>
              </span>
              {(domainFilter !== 'ALL' || categoryFilter !== 'ALL' || symbolQuery) && (
                <button
                  type="button"
                  onClick={() => {
                    setDomainFilter('ALL');
                    setCategoryFilter('ALL');
                    setSymbolQuery('');
                  }}
                  className="text-[#38BDF8] hover:text-[#7DD3FC] font-semibold cursor-pointer"
                >
                  Reset Filters
                </button>
              )}
            </div>
          ) : (
            filteredTimeline.slice(0, 80).map((ev) => (
              <div
                key={ev.id}
                className={`rounded-lg bg-[#0E1626] border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] ${
                  ev.category === 'BLOCKER' ? 'border-[#F87171]/40' : 'border-[#23324B]'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
                  <span className="font-mono text-[10px] text-slate-500 shrink-0 tabular-nums" title={ev.timestampIst}>
                    {ev.timestampUtc?.slice(11, 19) || '—'}Z
                  </span>
                  {renderDomainTag(ev.domain)}
                  <span
                    className={`px-1.5 py-0.5 rounded bg-[#141E30] border border-[#23324B] font-mono text-[9.5px] font-bold shrink-0 ${
                      ev.category === 'BLOCKER'
                        ? 'text-[#F87171]'
                        : ev.category === 'SL_TP_RATCHET'
                        ? 'text-[#F59E0B]'
                        : ev.category === 'SETTLEMENT' || ev.category === 'FILL'
                        ? 'text-[#10B981]'
                        : 'text-[#38BDF8]'
                    }`}
                  >
                    {ev.eventType}
                  </span>
                  <span className="font-mono font-semibold text-slate-100 shrink-0">{ev.symbol}</span>
                  <span className="text-slate-300 truncate max-w-[480px]" title={ev.summary}>
                    {ev.summary}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-slate-400 shrink-0 tabular-nums">
                  {ev.domain === 'OPTIONS' ? (
                    <span className="text-[#10B981]">SL: NONE</span>
                  ) : (
                    <>
                      {ev.initialStopLoss ? <span title="Initial Stop-Loss">InitSL ${ev.initialStopLoss}</span> : null}
                      {ev.activeStopLoss ? <span className="text-[#38BDF8]" title="Active Trailed Stop-Loss">ActSL ${ev.activeStopLoss}</span> : null}
                    </>
                  )}
                  {ev.ladderStage ? <span className="text-[#F59E0B]">{ev.ladderStage}</span> : null}
                  {ev.orderId ? <span className="text-slate-500" title={`Client ID: ${ev.clientOrderId || 'N/A'}`}>#{String(ev.orderId).slice(-8)}</span> : null}
                  {ev.netPnlUsd !== null && ev.netPnlUsd !== undefined ? (
                    <span className={`font-bold ${ev.netPnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                      {fmtUsd(ev.netPnlUsd)}
                    </span>
                  ) : null}
                  {ev.actionSpec && (
                    <button
                      type="button"
                      onClick={() => void handleTimelineAction(ev.actionSpec!.actionId, ev)}
                      title={ev.actionSpec.reason}
                      className="px-2 py-0.5 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#38BDF8]/45 text-[#38BDF8] text-[9.5px] font-bold cursor-pointer"
                    >
                      {ev.actionSpec.label}
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

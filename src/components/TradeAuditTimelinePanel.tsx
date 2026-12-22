import React, { useMemo, useState } from 'react';
import {
  Shield,
  TrendingUp,
  TrendingDown,
  Clock,
  Layers,
  Lock,
  ArrowRight,
  AlertTriangle,
} from 'lucide-react';
import type { ClosedTrade, Position, TradingMode } from '../types';
import { filterTradesByMode } from '../utils/modeIsolation';

interface JournalRowLike {
  journalId: string;
  timestampUtc: string;
  timestampIst: string;
  eventType: string;
  symbol: string;
  strategyId: string;
  side?: string;
  mode: string;
  price?: number | null;
  contracts?: number | null;
  activeStopLoss?: number | null;
  ladderStage?: string | null;
  netPnlUsd?: number | null;
  exitReason?: string | null;
  summary: string;
}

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

interface TradeAuditTimelinePanelProps {
  tradingMode: TradingMode;
  positions?: Position[];
  closedTrades?: ClosedTrade[];
  journalRows?: JournalRowLike[];
  portfolio?: {
    totalEquity?: number;
    availableBalance?: number;
    usedMargin?: number;
    unrealisedPnl?: number;
    realisedPnl?: number;
  } | null;
  consecutiveLosses?: number;
  capitalExposure?: CapitalExposureLike | null;
}

const fmtUsd = (v: number): string => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`;

export const TradeAuditTimelinePanel: React.FC<TradeAuditTimelinePanelProps> = ({
  tradingMode,
  positions = [],
  closedTrades = [],
  journalRows = [],
  portfolio,
  consecutiveLosses = 0,
  capitalExposure,
}) => {
  const [selectedTradeId, setSelectedTradeId] = useState<string>('LATEST');

  // Strictly scope runtime records to active environment (Live vs Paper)
  const scopedClosedTrades = useMemo(
    () => filterTradesByMode(closedTrades, tradingMode),
    [closedTrades, tradingMode]
  );

  const scopedJournal = useMemo(
    () => journalRows.filter((r) => String(r.mode || '').toUpperCase() === tradingMode),
    [journalRows, tradingMode]
  );

  // Derive Risk & Exposure metrics from actual runtime state (no mock values)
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

    const totalOpenExposure = positions.reduce((s, p) => {
      const notional = Math.abs(
        Number(p.notionalUsd || Number(p.size || 0) * Number(p.markPrice || p.entryPrice || 0))
      );
      return s + notional;
    }, 0);

    const bySymbol = new Map<string, { symbol: string; notional: number; margin: number; side: string }>();
    const byStrategy = new Map<string, { strategy: string; count: number; notional: number; margin: number }>();

    for (const p of positions) {
      const sym = String(p.symbol || 'UNKNOWN').toUpperCase();
      const notional = Math.abs(Number(p.notionalUsd || Number(p.size || 0) * Number(p.markPrice || p.entryPrice || 0)));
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

  const initialSlValue = useMemo(() => {
    if (!selectedClosedTrade) return null;
    const t = selectedClosedTrade as any;
    return Number(t.initialStopLoss ?? t.initialSL ?? t.stopLossInitial ?? t.stopLoss ?? 0) || null;
  }, [selectedClosedTrade]);

  const finalActiveSlValue = useMemo(() => {
    if (!selectedClosedTrade) return null;
    const t = selectedClosedTrade as any;
    return Number(t.activeStopLoss ?? t.trailingStopLoss ?? t.finalStopLoss ?? t.stopLoss ?? 0) || null;
  }, [selectedClosedTrade]);

  return (
    <div className="space-y-5">
      {/* 1. RISK & EXPOSURE DASHBOARD (Environment-Scoped) */}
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
          <span className="px-2 py-0.5 rounded bg-[#0E1626] border border-[#23324B] text-[10px] font-mono text-slate-300">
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

        {/* Instrument & Strategy Exposure Breakdown */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-lg bg-[#0E1626] border border-[#23324B] p-3">
            <div className="text-[11px] font-semibold text-slate-300 mb-2 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span>Instrument-Wise Exposure</span>
            </div>
            {exposureMetrics.bySymbol.length === 0 ? (
              <div className="text-[11px] text-slate-500">Zero open positions in {tradingMode} mode.</div>
            ) : (
              <div className="space-y-1.5 font-mono text-[11px]">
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
              <div className="space-y-1.5 font-mono text-[11px]">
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

      {/* 2. TRADE AUDIT TIMELINE (Initial SL vs Active Trailed SL Preserved) */}
      <div className="rounded-xl bg-[#141E30] border border-[#23324B] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#23324B] pb-3">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-[#38BDF8]" />
            <div>
              <h4 className="text-sm font-semibold text-slate-100">
                Immutable Trade Audit Timeline ({tradingMode})
              </h4>
              <p className="text-[11px] text-slate-400">
                Preserves historical <strong className="text-slate-200">Initial SL</strong> separately from <strong className="text-slate-200">Active Trailed SL</strong> updates
              </p>
            </div>
          </div>

          {scopedClosedTrades.length > 0 && (
            <select
              value={selectedTradeId}
              onChange={(e) => setSelectedTradeId(e.target.value)}
              className="rounded-md bg-[#0E1626] border border-[#23324B] px-2.5 py-1.5 text-[11px] font-mono text-slate-200"
            >
              <option value="LATEST">Latest Closed Trade</option>
              {scopedClosedTrades.slice(0, 20).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.symbol} · {t.side} · {fmtUsd(Number(t.realisedPnl || 0))}
                </option>
              ))}
            </select>
          )}
        </div>

        {selectedClosedTrade ? (
          <div className="rounded-lg bg-[#0E1626] border border-[#23324B] p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-mono text-xs">
                <span className="font-bold text-white">{selectedClosedTrade.symbol}</span>
                <span className={selectedClosedTrade.side === 'LONG' ? 'text-[#10B981]' : 'text-[#F87171]'}>
                  {selectedClosedTrade.side === 'LONG' ? <TrendingUp className="w-3.5 h-3.5 inline mr-0.5" /> : <TrendingDown className="w-3.5 h-3.5 inline mr-0.5" />}
                  {selectedClosedTrade.side}
                </span>
                <span className="text-slate-400">
                  Entry ${Number(selectedClosedTrade.entryPrice || 0).toFixed(2)} → Exit ${Number(selectedClosedTrade.exitPrice || 0).toFixed(2)}
                </span>
              </div>
              <span className={`font-mono text-xs font-bold ${Number(selectedClosedTrade.realisedPnl || 0) >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                Final P&amp;L: {fmtUsd(Number(selectedClosedTrade.realisedPnl || 0))}
              </span>
            </div>

            {/* Explicit Initial SL vs Active Trailed SL Separation Banner */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px] font-mono">
              <div className="rounded-md bg-[#141E30] border border-[#23324B] px-3 py-2 flex items-center justify-between">
                <span className="text-slate-400 inline-flex items-center gap-1">
                  <Lock className="w-3 h-3 text-slate-400" />
                  Initial SL (Immutable)
                </span>
                <span className="text-slate-100 font-semibold">
                  {initialSlValue ? `$${initialSlValue.toFixed(2)}` : 'Not recorded'}
                </span>
              </div>
              <div className="rounded-md bg-[#141E30] border border-[#23324B] px-3 py-2 flex items-center justify-between">
                <span className="text-slate-400 inline-flex items-center gap-1">
                  <ArrowRight className="w-3 h-3 text-[#38BDF8]" />
                  Active / Final Trailed SL
                </span>
                <span className="text-[#38BDF8] font-semibold">
                  {finalActiveSlValue ? `$${finalActiveSlValue.toFixed(2)}` : 'Not recorded'}
                </span>
              </div>
            </div>

            <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-3 pt-1">
              <span>Opened: {selectedClosedTrade.openedAt ? new Date(selectedClosedTrade.openedAt).toLocaleString() : 'N/A'}</span>
              <span>Closed: {selectedClosedTrade.closedAt ? new Date(selectedClosedTrade.closedAt).toLocaleString() : 'N/A'}</span>
              <span>Source: {selectedClosedTrade.source || tradingMode}</span>
              <span>Exit Reason: {selectedClosedTrade.reason || 'Recorded close'}</span>
            </div>
          </div>
        ) : (
          <div className="rounded-lg bg-[#0E1626] border border-[#23324B] px-4 py-4 text-xs text-slate-400">
            No closed trades recorded yet in <strong className="text-slate-200">{tradingMode}</strong> mode. Actual events will appear here automatically upon execution.
          </div>
        )}

        {/* Chronological Event Stream from Backend Audit Journal */}
        <div className="space-y-1.5 max-h-60 overflow-y-auto">
          {scopedJournal.length === 0 ? (
            <div className="rounded-lg bg-[#0E1626] border border-[#23324B] px-3 py-3 text-[11px] text-slate-500 flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>No journaled lifecycle events recorded for {tradingMode} mode yet.</span>
            </div>
          ) : (
            scopedJournal.slice(0, 25).map((ev) => (
              <div
                key={ev.journalId}
                className="rounded-lg bg-[#0E1626] border border-[#23324B] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-mono text-[10px] text-slate-500 shrink-0">
                    {ev.timestampUtc?.slice(11, 19) || '—'} UTC
                  </span>
                  <span className="px-1.5 py-0.5 rounded bg-[#141E30] border border-[#23324B] font-mono text-[9.5px] font-bold text-[#38BDF8] shrink-0">
                    {ev.eventType}
                  </span>
                  <span className="font-mono font-semibold text-slate-200 shrink-0">{ev.symbol}</span>
                  <span className="text-slate-300 truncate">{ev.summary}</span>
                </div>
                <div className="font-mono text-[10px] text-slate-400 shrink-0">
                  {ev.activeStopLoss ? `SL $${ev.activeStopLoss}` : ''}
                  {ev.ladderStage ? ` · ${ev.ladderStage}` : ''}
                  {ev.netPnlUsd !== null && ev.netPnlUsd !== undefined ? ` · ${fmtUsd(ev.netPnlUsd)}` : ''}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

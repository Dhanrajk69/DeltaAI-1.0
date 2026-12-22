import React, { useMemo, useState, useEffect, useCallback } from 'react';
import {
  ResponsiveContainer,
  ComposedChart,
  Bar,
  Line,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Cell,
} from 'recharts';
import { RefreshCw, ArrowUpRight, Filter, Calendar, ChevronDown, ChevronRight } from 'lucide-react';
import type { ClosedTrade, MarketTicker, PortfolioData, Position, TradingMode } from '../types';
import {
  isOpeningFillRecord,
  resolveTradeOutcomeStatusBadge,
  getPnlColorClass,
} from '../utils/formatters';
import { resolveLiveUsdInrRate } from '../utils/marketUtils';
import { reconcileTradeHistoryWithPositions } from '../utils/tradeHistoryReconciler';
import {
  groupMultiLegOptionsTrades,
  OPTIONS_USD_TO_INR_RATE,
} from '../utils/optionsStrategyGrouper';
import {
  fetchDeltaTradeHistory,
  fetchModeTrades,
  getStoredDeltaCredentials,
} from '../services/deltaExchangeService';
import { filterTradesByMode } from '../utils/modeIsolation';
import { ConvictionPnlHeatmap } from './ConvictionPnlHeatmap';

export type PerformanceGranularity = 'DAILY' | 'WEEKLY' | 'MONTHLY';

interface PerformanceDashboardProps {
  history: ClosedTrade[];
  portfolio: PortfolioData;
  positions: Position[];
  tradingMode: TradingMode;
  currencyPrefix: string;
  exchangeRate: number;
  markets: Record<string, MarketTicker>;
  onRefresh?: () => void;
  onNavigateToDesk?: () => void;
}

interface PeriodBucket {
  key: string;
  label: string;
  sortTs: number;
  trades: number;
  wins: number;
  losses: number;
  breakevens: number;
  winRatePct: number;
  grossProfitUsd: number;
  grossLossUsd: number;
  feesUsd: number;
  netPnlUsd: number;
  cumulativePnlUsd: number;
  drawdownUsd: number;
  drawdownPct: number;
  profitFactor: number;
}

interface SymbolBreakdownRow {
  symbol: string;
  trades: number;
  wins: number;
  losses: number;
  breakevens: number;
  winRatePct: number;
  grossProfitUsd: number;
  grossLossUsd: number;
  feesUsd: number;
  netPnlUsd: number;
  profitFactor: number;
}

interface EnrichedClosedTrade {
  trade: ClosedTrade;
  timestampMs: number;
  netPnlUsd: number;
  feeUsd: number;
  outcome: 'WIN' | 'LOSS' | 'BREAKEVEN';
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function toIstDateParts(tsMs: number): { year: number; month: number; day: number; dayOfWeek: number } {
  const d = new Date(tsMs + IST_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth(),
    day: d.getUTCDate(),
    dayOfWeek: d.getUTCDay(),
  };
}

function getBucketDescriptor(
  tsMs: number,
  granularity: PerformanceGranularity
): { key: string; label: string; sortTs: number } {
  const { year, month, day, dayOfWeek } = toIstDateParts(tsMs);

  if (granularity === 'DAILY') {
    const mm = String(month + 1).padStart(2, '0');
    const dd = String(day).padStart(2, '0');
    const sortTs = Date.UTC(year, month, day);
    return {
      key: `${year}-${mm}-${dd}`,
      label: `${dd} ${MONTH_NAMES[month]}`,
      sortTs,
    };
  }

  if (granularity === 'WEEKLY') {
    // Anchor week to Monday in IST
    const daysSinceMonday = (dayOfWeek + 6) % 7;
    const mondayUtc = Date.UTC(year, month, day - daysSinceMonday);
    const mon = new Date(mondayUtc);
    const mYear = mon.getUTCFullYear();
    const mMonth = mon.getUTCMonth();
    const mDay = mon.getUTCDate();
    const mm = String(mMonth + 1).padStart(2, '0');
    const dd = String(mDay).padStart(2, '0');
    return {
      key: `${mYear}-W-${mm}-${dd}`,
      label: `Wk ${dd} ${MONTH_NAMES[mMonth]}`,
      sortTs: mondayUtc,
    };
  }

  const mm = String(month + 1).padStart(2, '0');
  const sortTs = Date.UTC(year, month, 1);
  return {
    key: `${year}-${mm}`,
    label: `${MONTH_NAMES[month]} ${year}`,
    sortTs,
  };
}

function formatMoney(usdValue: number, displayCurrency: 'INR' | 'USD', usdInrRate: number, signed = true): string {
  const converted = displayCurrency === 'INR' ? usdValue * usdInrRate : usdValue;
  const safe = Number.isFinite(converted) ? converted : 0;
  const isZero = Math.abs(safe) < 0.005;
  const symbol = displayCurrency === 'INR' ? '₹' : '$';
  const sign = isZero || !signed ? '' : safe > 0 ? '+' : '-';
  const formatted = Math.abs(safe).toLocaleString(displayCurrency === 'INR' ? 'en-IN' : 'en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${sign}${symbol}${formatted}`;
}

function formatAxisMoney(usdValue: number, displayCurrency: 'INR' | 'USD', usdInrRate: number): string {
  const val = displayCurrency === 'INR' ? usdValue * usdInrRate : usdValue;
  const sym = displayCurrency === 'INR' ? '₹' : '$';
  const abs = Math.abs(val);
  const sign = val < 0 ? '-' : '';
  if (abs >= 100000) return `${sign}${sym}${(abs / 1000).toFixed(0)}k`;
  if (abs >= 1000) return `${sign}${sym}${(abs / 1000).toFixed(1)}k`;
  return `${sign}${sym}${abs.toFixed(0)}`;
}

function formatRatio(val: number | null, suffix = ''): string {
  if (val === null || !Number.isFinite(val)) return '—';
  if (val === Infinity) return '∞';
  return `${val.toFixed(2)}${suffix}`;
}

export const PerformanceDashboard: React.FC<PerformanceDashboardProps> = ({
  history,
  portfolio,
  positions,
  tradingMode,
  currencyPrefix,
  exchangeRate,
  markets,
  onRefresh,
  onNavigateToDesk,
}) => {
  const [granularity, setGranularity] = useState<PerformanceGranularity>('DAILY');
  const [selectedSymbolFilter, setSelectedSymbolFilter] = useState<string>('ALL');
  const [displayCurrency, setDisplayCurrency] = useState<'INR' | 'USD'>(
    currencyPrefix === '₹' ? 'INR' : 'USD'
  );
  const [breakdownTab, setBreakdownTab] = useState<'PERIOD' | 'SYMBOL'>('PERIOD');
  const [syncedFills, setSyncedFills] = useState<ClosedTrade[]>([]);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [expandedStrategyGroups, setExpandedStrategyGroups] = useState<Record<string, boolean>>({});

  const toggleStrategyGroup = (groupKey: string) => {
    setExpandedStrategyGroups((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  };

  useEffect(() => {
    setDisplayCurrency(currencyPrefix === '₹' ? 'INR' : 'USD');
  }, [currencyPrefix]);

  const liveUsdInrRate = useMemo(
    () => resolveLiveUsdInrRate(markets, exchangeRate > 1 ? exchangeRate : 85.04).rate,
    [markets, exchangeRate]
  );

  const loadSyncedFills = useCallback(async () => {
    setSyncedFills([]);
    setIsSyncing(true);
    try {
      if (tradingMode === 'PAPER') {
        const res = await fetchModeTrades('PAPER');
        if (res.success && Array.isArray(res.tradeHistory)) {
          setSyncedFills(filterTradesByMode(res.tradeHistory as ClosedTrade[], 'PAPER'));
        }
      } else {
        const creds = getStoredDeltaCredentials();
        const res = await fetchDeltaTradeHistory(creds, 'LIVE');
        if (res.success && Array.isArray(res.tradeHistory)) {
          setSyncedFills(filterTradesByMode(res.tradeHistory as ClosedTrade[], 'LIVE'));
        }
      }
    } catch {
      // Keep cleared/last same-mode state on network blip
    } finally {
      setIsSyncing(false);
    }
  }, [tradingMode]);

  useEffect(() => {
    void loadSyncedFills();
  }, [loadSyncedFills]);

  // Deduplicate split partial fills, reconcile opening fills, and group multi-leg options strategies as ONE trade
  const mergedHistory = useMemo<ClosedTrade[]>(() => {
    const modeSynced = filterTradesByMode(syncedFills, tradingMode);
    const modeLocal = filterTradesByMode(history, tradingMode);
    const combined = [...modeSynced, ...modeLocal];
    const modePositions = Array.isArray(positions)
      ? positions.filter((p) => (tradingMode === 'PAPER' ? p.mode !== 'LIVE' : p.mode === 'LIVE'))
      : [];
    const reconciled = reconcileTradeHistoryWithPositions(combined, modePositions, {
      positionsAuthoritative: true,
    });
    return filterTradesByMode(groupMultiLegOptionsTrades(reconciled), tradingMode);
  }, [tradingMode, syncedFills, history, positions]);

  const availableSymbols = useMemo(() => {
    const set = new Set<string>();
    for (const item of mergedHistory) {
      if (item.symbol) set.add(String(item.symbol).toUpperCase());
    }
    return Array.from(set).sort();
  }, [mergedHistory]);

  // Filter by symbol & separate opening fills (`Entry Open`) from closed trades
  const { closedTrades, openingFillsCount } = useMemo(() => {
    const closed: EnrichedClosedTrade[] = [];
    let openingCount = 0;

    for (const trade of mergedHistory) {
      if (
        selectedSymbolFilter !== 'ALL' &&
        String(trade.symbol || '').toUpperCase() !== selectedSymbolFilter
      ) {
        continue;
      }

      if (isOpeningFillRecord(trade)) {
        openingCount += 1;
        continue;
      }

      const ts = Number(trade.closedAt || trade.openedAt || 0);
      if (!Number.isFinite(ts) || ts <= 0) continue;

      const isGroupedOpt = Boolean(trade.isStrategyGroupSummary);
      const feeUsd = Math.abs(
        Number(isGroupedOpt ? (trade.totalGroupFeesWithGstUsd ?? trade.commission ?? 0) : (trade.commission || 0))
      );
      const rawPnlUsd = Number(isGroupedOpt ? (trade.netStrategyPnlUsd ?? trade.realisedPnl ?? 0) : (trade.realisedPnl || 0));
      const netPnlUsd = isGroupedOpt
        ? rawPnlUsd
        : trade.source === 'DELTA_FILL' && feeUsd > 0 && !trade.feesAlreadyDeducted
        ? rawPnlUsd - feeUsd
        : rawPnlUsd;

      const badge = resolveTradeOutcomeStatusBadge(trade);
      const outcome: 'WIN' | 'LOSS' | 'BREAKEVEN' = isGroupedOpt
        ? netPnlUsd > 0
          ? 'WIN'
          : 'LOSS'
        : badge.tone === 'PROFIT'
        ? 'WIN'
        : badge.tone === 'LOSS'
        ? 'LOSS'
        : 'BREAKEVEN';

      closed.push({
        trade,
        timestampMs: ts,
        netPnlUsd: Number(netPnlUsd.toFixed(4)),
        feeUsd,
        outcome,
      });
    }

    // Sort chronologically ascending for equity curve & drawdown math
    closed.sort((a, b) => a.timestampMs - b.timestampMs);
    return { closedTrades: closed, openingFillsCount: openingCount };
  }, [mergedHistory, selectedSymbolFilter]);

  const tableSummaryRow = useMemo(() => {
    let grossProfit = 0;
    let grossLoss = 0;
    let totalNet = 0;
    let winsCount = 0;
    let lossesCount = 0;
    for (const item of closedTrades) {
      const p = item.netPnlUsd;
      totalNet += p;
      if (p > 0) {
        grossProfit += p;
        winsCount++;
      } else if (p < 0) {
        grossLoss += Math.abs(p);
        lossesCount++;
      }
    }
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 99.9 : 0;
    const avgTradePnl = closedTrades.length > 0 ? totalNet / closedTrades.length : 0;
    return {
      count: closedTrades.length,
      winsCount,
      lossesCount,
      grossProfit,
      grossLoss,
      totalNet,
      profitFactor,
      avgTradePnl,
    };
  }, [closedTrades]);

  const equityBaseUsd = useMemo(() => {
    const raw = Number(portfolio?.totalEquity || portfolio?.walletBalance || portfolio?.initialCapital || 0);
    return raw > 10 ? raw : 1000;
  }, [portfolio?.totalEquity, portfolio?.walletBalance, portfolio?.initialCapital]);

  // Build Daily / Weekly / Monthly series
  const periodSeries = useMemo<PeriodBucket[]>(() => {
    if (closedTrades.length === 0) return [];
    const bucketMap = new Map<
      string,
      {
        key: string;
        label: string;
        sortTs: number;
        trades: number;
        wins: number;
        losses: number;
        breakevens: number;
        grossProfitUsd: number;
        grossLossUsd: number;
        feesUsd: number;
        netPnlUsd: number;
      }
    >();

    for (const item of closedTrades) {
      const desc = getBucketDescriptor(item.timestampMs, granularity);
      let entry = bucketMap.get(desc.key);
      if (!entry) {
        entry = {
          key: desc.key,
          label: desc.label,
          sortTs: desc.sortTs,
          trades: 0,
          wins: 0,
          losses: 0,
          breakevens: 0,
          grossProfitUsd: 0,
          grossLossUsd: 0,
          feesUsd: 0,
          netPnlUsd: 0,
        };
        bucketMap.set(desc.key, entry);
      }

      entry.trades += 1;
      entry.feesUsd += item.feeUsd;
      entry.netPnlUsd += item.netPnlUsd;
      if (item.outcome === 'WIN') {
        entry.wins += 1;
        entry.grossProfitUsd += Math.max(0, item.netPnlUsd);
      } else if (item.outcome === 'LOSS') {
        entry.losses += 1;
        entry.grossLossUsd += Math.min(0, item.netPnlUsd);
      } else {
        entry.breakevens += 1;
      }
    }

    const sorted = Array.from(bucketMap.values()).sort((a, b) => a.sortTs - b.sortTs);
    let cumulative = 0;
    let peak = 0;

    return sorted.map((b) => {
      cumulative = Number((cumulative + b.netPnlUsd).toFixed(4));
      if (cumulative > peak) peak = cumulative;
      const drawdownUsd = Number((cumulative - peak).toFixed(4)); // <= 0
      const peakEquity = Math.max(1, equityBaseUsd + peak);
      const drawdownPct = Number(((drawdownUsd / peakEquity) * 100).toFixed(2));
      const decidedTrades = b.wins + b.losses;
      const winRatePct = decidedTrades > 0 ? Number(((b.wins / decidedTrades) * 100).toFixed(1)) : 0;
      const absLoss = Math.abs(b.grossLossUsd);
      const profitFactor =
        absLoss > 0
          ? Number((b.grossProfitUsd / absLoss).toFixed(2))
          : b.grossProfitUsd > 0
          ? Infinity
          : 0;

      return {
        ...b,
        netPnlUsd: Number(b.netPnlUsd.toFixed(2)),
        grossProfitUsd: Number(b.grossProfitUsd.toFixed(2)),
        grossLossUsd: Number(b.grossLossUsd.toFixed(2)),
        feesUsd: Number(b.feesUsd.toFixed(4)),
        cumulativePnlUsd: Number(cumulative.toFixed(2)),
        drawdownUsd: Number(drawdownUsd.toFixed(2)),
        drawdownPct,
        winRatePct,
        profitFactor,
      };
    });
  }, [closedTrades, granularity, equityBaseUsd]);

  // Symbol breakdown table
  const symbolBreakdown = useMemo<SymbolBreakdownRow[]>(() => {
    const map = new Map<string, SymbolBreakdownRow>();
    for (const item of closedTrades) {
      const sym = String(item.trade.symbol || 'UNKNOWN').toUpperCase();
      let row = map.get(sym);
      if (!row) {
        row = {
          symbol: sym,
          trades: 0,
          wins: 0,
          losses: 0,
          breakevens: 0,
          winRatePct: 0,
          grossProfitUsd: 0,
          grossLossUsd: 0,
          feesUsd: 0,
          netPnlUsd: 0,
          profitFactor: 0,
        };
        map.set(sym, row);
      }
      row.trades += 1;
      row.feesUsd += item.feeUsd;
      row.netPnlUsd += item.netPnlUsd;
      if (item.outcome === 'WIN') {
        row.wins += 1;
        row.grossProfitUsd += Math.max(0, item.netPnlUsd);
      } else if (item.outcome === 'LOSS') {
        row.losses += 1;
        row.grossLossUsd += Math.min(0, item.netPnlUsd);
      } else {
        row.breakevens += 1;
      }
    }

    return Array.from(map.values())
      .map((r) => {
        const decided = r.wins + r.losses;
        const absLoss = Math.abs(r.grossLossUsd);
        return {
          ...r,
          winRatePct: decided > 0 ? Number(((r.wins / decided) * 100).toFixed(1)) : 0,
          netPnlUsd: Number(r.netPnlUsd.toFixed(2)),
          grossProfitUsd: Number(r.grossProfitUsd.toFixed(2)),
          grossLossUsd: Number(r.grossLossUsd.toFixed(2)),
          feesUsd: Number(r.feesUsd.toFixed(4)),
          profitFactor:
            absLoss > 0
              ? Number((r.grossProfitUsd / absLoss).toFixed(2))
              : r.grossProfitUsd > 0
              ? Infinity
              : 0,
        };
      })
      .sort((a, b) => b.netPnlUsd - a.netPnlUsd);
  }, [closedTrades]);

  // Core Summary & Risk-Adjusted Return Metrics
  const summary = useMemo(() => {
    const totalClosed = closedTrades.length;
    let wins = 0;
    let losses = 0;
    let breakevens = 0;
    let grossProfitUsd = 0;
    let grossLossUsd = 0;
    let totalFeesUsd = 0;
    let netPnlUsd = 0;
    let bestTradeUsd = 0;
    let worstTradeUsd = 0;

    let runningEq = 0;
    let peakEq = 0;
    let maxDrawdownUsd = 0;
    let maxDrawdownPct = 0;

    let maxWinStreak = 0;
    let maxLossStreak = 0;
    let curWinStreak = 0;
    let curLossStreak = 0;

    for (const item of closedTrades) {
      netPnlUsd += item.netPnlUsd;
      totalFeesUsd += item.feeUsd;
      if (item.netPnlUsd > bestTradeUsd) bestTradeUsd = item.netPnlUsd;
      if (item.netPnlUsd < worstTradeUsd) worstTradeUsd = item.netPnlUsd;

      if (item.outcome === 'WIN') {
        wins += 1;
        grossProfitUsd += Math.max(0, item.netPnlUsd);
        curWinStreak += 1;
        curLossStreak = 0;
        if (curWinStreak > maxWinStreak) maxWinStreak = curWinStreak;
      } else if (item.outcome === 'LOSS') {
        losses += 1;
        grossLossUsd += Math.min(0, item.netPnlUsd);
        curLossStreak += 1;
        curWinStreak = 0;
        if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak;
      } else {
        breakevens += 1;
      }

      runningEq += item.netPnlUsd;
      if (runningEq > peakEq) peakEq = runningEq;
      const dd = peakEq - runningEq;
      if (dd > maxDrawdownUsd) {
        maxDrawdownUsd = dd;
        const ddPct = (dd / Math.max(1, equityBaseUsd + peakEq)) * 100;
        if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;
      }
    }

    const decidedTrades = wins + losses;
    const winRatePct = decidedTrades > 0 ? (wins / decidedTrades) * 100 : 0;
    const avgWinUsd = wins > 0 ? grossProfitUsd / wins : 0;
    const avgLossUsd = losses > 0 ? Math.abs(grossLossUsd) / losses : 0;
    const payoffRatio = avgLossUsd > 0 ? avgWinUsd / avgLossUsd : avgWinUsd > 0 ? Infinity : 0;
    const absGrossLoss = Math.abs(grossLossUsd);
    const profitFactor =
      absGrossLoss > 0 ? grossProfitUsd / absGrossLoss : grossProfitUsd > 0 ? Infinity : 0;
    const expectancyUsd = totalClosed > 0 ? netPnlUsd / totalClosed : 0;
    const recoveryFactor =
      maxDrawdownUsd > 0 ? netPnlUsd / maxDrawdownUsd : netPnlUsd > 0 ? Infinity : 0;

    // Risk-adjusted period return ratios (Sharpe, Sortino, Calmar) computed from active granularity buckets
    const periodsPerYear = granularity === 'DAILY' ? 365 : granularity === 'WEEKLY' ? 52 : 12;
    const periodReturns = periodSeries.map((b) => b.netPnlUsd / Math.max(1, equityBaseUsd));
    let sharpeRatio: number | null = null;
    let sortinoRatio: number | null = null;
    let calmarRatio: number | null = null;

    if (periodReturns.length >= 2) {
      const mean = periodReturns.reduce((s, r) => s + r, 0) / periodReturns.length;
      const variance =
        periodReturns.reduce((s, r) => s + (r - mean) ** 2, 0) / (periodReturns.length - 1);
      const stdDev = Math.sqrt(variance);
      if (stdDev > 1e-9) {
        sharpeRatio = (mean / stdDev) * Math.sqrt(periodsPerYear);
      }

      const downsideSq =
        periodReturns.reduce((s, r) => (r < 0 ? s + r * r : s), 0) / periodReturns.length;
      const downsideDev = Math.sqrt(downsideSq);
      if (downsideDev > 1e-9) {
        sortinoRatio = (mean / downsideDev) * Math.sqrt(periodsPerYear);
      } else if (mean > 0) {
        sortinoRatio = Infinity;
      }

      const annualizedReturnPct = mean * periodsPerYear * 100;
      if (maxDrawdownPct > 0.01) {
        calmarRatio = annualizedReturnPct / maxDrawdownPct;
      } else if (annualizedReturnPct > 0) {
        calmarRatio = Infinity;
      }
    }

    const bestPeriod =
      periodSeries.length > 0
        ? periodSeries.reduce((best, b) => (b.netPnlUsd > best.netPnlUsd ? b : best), periodSeries[0])
        : null;
    const worstPeriod =
      periodSeries.length > 0
        ? periodSeries.reduce((worst, b) => (b.netPnlUsd < worst.netPnlUsd ? b : worst), periodSeries[0])
        : null;

    const currentStreakLabel =
      curWinStreak > 0
        ? `${curWinStreak}W`
        : curLossStreak > 0
        ? `${curLossStreak}L`
        : 'Flat';

    return {
      totalClosed,
      wins,
      losses,
      breakevens,
      winRatePct,
      grossProfitUsd,
      grossLossUsd,
      totalFeesUsd,
      netPnlUsd,
      avgWinUsd,
      avgLossUsd,
      payoffRatio,
      profitFactor,
      expectancyUsd,
      recoveryFactor,
      maxDrawdownUsd,
      maxDrawdownPct,
      sharpeRatio,
      sortinoRatio,
      calmarRatio,
      bestTradeUsd,
      worstTradeUsd,
      bestPeriod,
      worstPeriod,
      maxWinStreak,
      maxLossStreak,
      currentStreakLabel,
    };
  }, [closedTrades, periodSeries, granularity, equityBaseUsd]);

  const [selectedTradeItem, setSelectedTradeItem] = useState<ClosedTrade | null>(null);

  const handleRefreshAll = () => {
    void loadSyncedFills();
    onRefresh?.();
  };

  const granularityLabel =
    granularity === 'DAILY' ? 'Daily' : granularity === 'WEEKLY' ? 'Weekly' : 'Monthly';

  return (
    <div className="w-full max-w-[1440px] mx-auto space-y-5">
      {/* Unboxed Editorial Page Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-[#F8FAFC] leading-tight font-display">
            Performance Dashboard
          </h1>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[#94A3B8] tabular-nums">
            <span>{tradingMode === 'LIVE' ? 'Live Account Ledger' : 'Paper Simulation Ledger'}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-xs">{summary.totalClosed} closed trades</span>
            {openingFillsCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-xs">{openingFillsCount} opening fills excluded</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="font-mono text-xs">{periodSeries.length} {granularityLabel.toLowerCase()} periods</span>
          </div>
        </div>

        {/* Single-Line Interactive Controls */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Granularity Segmented Control */}
          <div
            role="tablist"
            aria-label="Chart Timeframe"
            className="segmented-track"
          >
            {(['DAILY', 'WEEKLY', 'MONTHLY'] as PerformanceGranularity[]).map((mode) => (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={granularity === mode}
                onClick={() => setGranularity(mode)}
                className={`whitespace-nowrap shrink-0 ${
                  granularity === mode
                    ? 'segmented-tab-active'
                    : 'segmented-tab'
                }`}
              >
                {mode === 'DAILY' ? 'Daily' : mode === 'WEEKLY' ? 'Weekly' : 'Monthly'}
              </button>
            ))}
          </div>

          {/* Symbol Filter */}
          <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#0E1626] border border-[#23324B] text-xs text-[#E2E8F0]">
            <Filter className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
            <select
              aria-label="Filter by Instrument"
              value={selectedSymbolFilter}
              onChange={(e) => setSelectedSymbolFilter(e.target.value)}
              className="bg-transparent text-xs font-medium text-[#E2E8F0] focus:outline-none cursor-pointer"
            >
              <option value="ALL" className="bg-[#0E1626] text-[#E2E8F0]">
                All Pairs
              </option>
              {availableSymbols.map((sym) => (
                <option key={sym} value={sym} className="bg-[#0E1626] text-[#E2E8F0]">
                  {sym}
                </option>
              ))}
            </select>
          </label>

          {/* Currency Switch */}
          <div className="segmented-track">
            {(['INR', 'USD'] as const).map((cur) => (
              <button
                key={cur}
                type="button"
                onClick={() => setDisplayCurrency(cur)}
                className={`whitespace-nowrap shrink-0 ${
                  displayCurrency === cur
                    ? 'segmented-tab-active'
                    : 'segmented-tab'
                }`}
              >
                {cur === 'INR' ? '₹ INR' : '$ USD'}
              </button>
            ))}
          </div>

          {/* Refresh Action */}
          <button
            type="button"
            onClick={handleRefreshAll}
            disabled={isSyncing}
            className="btn-card-action inline-flex items-center gap-1.5 px-3 py-2 text-xs whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin text-[#38BDF8]' : 'text-[#38BDF8]'}`} />
            <span>{isSyncing ? 'Syncing' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* ROW 1: 3 Equal-Width Primary Summary Cards */}
      <section
        aria-label="Trade History Statistics"
        className="grid grid-cols-1 md:grid-cols-3 gap-4"
      >
        <div className="panel-delta p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium">
            <span>Total Trades</span>
            <span className="font-mono tabular-nums text-[11px] text-[#64748B]">
              {selectedSymbolFilter === 'ALL' ? 'All Pairs' : selectedSymbolFilter}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-3xl font-semibold font-mono tabular-nums text-[#F8FAFC]">
              {summary.totalClosed}
            </span>
            <span className="text-xs font-mono tabular-nums text-[#94A3B8]">
              {summary.wins}W · {summary.losses}L · {summary.breakevens}BE
            </span>
          </div>
          <div className="text-[11px] text-[#64748B] font-mono tabular-nums pt-2 border-t border-[#23324B]/80">
            {mergedHistory.length} ledger records
            {openingFillsCount > 0 ? ` (${openingFillsCount} opening fills excluded)` : ''}
          </div>
        </div>

        <div className="panel-delta p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium">
            <span>Win Rate</span>
            <span className="font-mono tabular-nums text-[11px] text-[#64748B]">
              {summary.wins + summary.losses} decided
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span
              className={`text-3xl font-semibold font-mono tabular-nums ${
                summary.totalClosed === 0
                  ? 'text-[#F8FAFC]'
                  : summary.winRatePct >= 50
                  ? 'text-[#10B981]'
                  : 'text-[#F87171]'
              }`}
            >
              {summary.totalClosed > 0 ? `${summary.winRatePct.toFixed(1)}%` : '0.0%'}
            </span>
            <span className="text-xs font-mono tabular-nums text-[#94A3B8]">
              Streak {summary.currentStreakLabel}
            </span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-[#060B14] overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${
                summary.winRatePct >= 50 ? 'bg-[#10B981]' : 'bg-[#F87171]'
              }`}
              style={{ width: `${Math.min(100, Math.max(0, summary.winRatePct))}%` }}
            />
          </div>
        </div>

        <div className="panel-delta p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-medium">
            <span>Profit Factor</span>
            <span className="font-mono tabular-nums text-[11px] text-[#64748B]">
              Gross Profit / Loss
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span
              className={`text-3xl font-semibold font-mono tabular-nums ${
                summary.profitFactor === Infinity || summary.profitFactor >= 1.5
                  ? 'text-[#10B981]'
                  : summary.profitFactor >= 1.0
                  ? 'text-[#38BDF8]'
                  : summary.totalClosed > 0
                  ? 'text-[#F87171]'
                  : 'text-[#E2E8F0]'
              }`}
            >
              {summary.totalClosed > 0 ? formatRatio(summary.profitFactor) : '0.00'}
            </span>
            <span className="text-xs font-mono tabular-nums text-[#94A3B8]">
              Payoff {formatRatio(summary.payoffRatio, 'x')}
            </span>
          </div>
          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums pt-2 border-t border-[#23324B]">
            <span className="text-[#10B981]">
              +{formatMoney(summary.grossProfitUsd, displayCurrency, liveUsdInrRate, false)}
            </span>
            <span className="text-[#F87171]">
              -{formatMoney(Math.abs(summary.grossLossUsd), displayCurrency, liveUsdInrRate, false)}
            </span>
          </div>
        </div>
      </section>

      {/* ROW 2: 4 Equal-Width Secondary Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
          <div className="text-xs font-medium text-[#94A3B8]">Net Realized PnL</div>
          <div className={`text-2xl font-semibold font-mono tabular-nums ${getPnlColorClass(summary.netPnlUsd)}`}>
            {formatMoney(summary.netPnlUsd, displayCurrency, liveUsdInrRate)}
          </div>
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-mono tabular-nums pt-1.5 border-t border-[#23324B]">
            <span>
              {displayCurrency === 'INR'
                ? formatMoney(summary.netPnlUsd, 'USD', liveUsdInrRate)
                : formatMoney(summary.netPnlUsd, 'INR', liveUsdInrRate)}
            </span>
            <span>Fees {formatMoney(summary.totalFeesUsd, displayCurrency, liveUsdInrRate, false)}</span>
          </div>
        </div>

        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
          <div className="text-xs font-medium text-[#94A3B8]">Expectancy / Trade</div>
          <div className="flex items-baseline justify-between gap-2">
            <span className={`text-2xl font-semibold font-mono tabular-nums ${getPnlColorClass(summary.expectancyUsd)}`}>
              {summary.totalClosed > 0
                ? formatMoney(summary.expectancyUsd, displayCurrency, liveUsdInrRate)
                : '—'}
            </span>
            <span className="text-xs font-mono tabular-nums text-[#94A3B8]">
              {summary.totalClosed > 0 ? `${summary.wins}W/${summary.losses}L` : 'No trades'}
            </span>
          </div>
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-mono tabular-nums pt-1.5 border-t border-[#23324B]">
            <span className="text-[#10B981]">{summary.wins}W</span>
            <span className="text-[#F87171]">{summary.losses}L</span>
            <span className="text-[#94A3B8]">{summary.breakevens}BE</span>
            <span>{summary.currentStreakLabel}</span>
          </div>
        </div>

        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
          <div className="text-xs font-medium text-[#94A3B8]">Sharpe Ratio</div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold font-mono tabular-nums text-[#38BDF8]">
              {formatRatio(summary.sharpeRatio)}
            </span>
            <span className="text-xs text-[#94A3B8] font-mono">{granularityLabel}</span>
          </div>
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-mono tabular-nums pt-1.5 border-t border-[#23324B]">
            <span>Sortino {formatRatio(summary.sortinoRatio)}</span>
            <span>PF {formatRatio(summary.profitFactor)}</span>
          </div>
        </div>

        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 space-y-2 flex flex-col justify-between">
          <div className="text-xs font-medium text-[#94A3B8]">Max Drawdown</div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold font-mono tabular-nums text-[#F87171]">
              {summary.maxDrawdownUsd > 0
                ? `-${formatMoney(summary.maxDrawdownUsd, displayCurrency, liveUsdInrRate, false)}`
                : formatMoney(0, displayCurrency, liveUsdInrRate, false)}
            </span>
            <span className="text-xs text-[#94A3B8] font-mono tabular-nums">
              {summary.maxDrawdownPct > 0 ? `-${summary.maxDrawdownPct.toFixed(2)}%` : '0.00%'}
            </span>
          </div>
          <div className="flex items-center justify-between text-xs text-[#94A3B8] font-mono tabular-nums pt-1.5 border-t border-[#23324B]">
            <span>Payoff {formatRatio(summary.payoffRatio, 'x')}</span>
            <span>Calmar {formatRatio(summary.calmarRatio)}</span>
          </div>
        </div>
      </div>

      {/* Empty State vs Spacious Full-Width & 2-Column Content */}
      {closedTrades.length === 0 ? (
        <div className="space-y-5">
          <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-10 text-center space-y-3">
            <Calendar className="w-8 h-8 text-[#64748B] mx-auto" />
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-[#E2E8F0]">No closed trades recorded yet</h2>
              <p className="text-xs text-[#94A3B8] max-w-md mx-auto leading-relaxed">
                {selectedSymbolFilter !== 'ALL'
                  ? `No completed trades found for ${selectedSymbolFilter}. Switch to All Pairs or close a position to populate Daily, Weekly, and Monthly PnL curves.`
                  : 'Daily, Weekly, and Monthly realized PnL charts, win-rate progression, and risk-adjusted ratios populate automatically once positions close.'}
              </p>
            </div>
            <div className="flex items-center justify-center gap-2 pt-2">
              {selectedSymbolFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setSelectedSymbolFilter('ALL')}
                  className="px-4 py-2 rounded-lg bg-[#1B283E] hover:bg-[#23324B] border border-[#23324B] text-xs font-medium text-[#E2E8F0] transition-colors cursor-pointer"
                >
                  Show All Pairs
                </button>
              )}
              {onNavigateToDesk && (
                <button
                  type="button"
                  onClick={onNavigateToDesk}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#38BDF8] hover:bg-[#7DD3FC] text-xs font-bold text-[#082F49] transition-colors cursor-pointer"
                >
                  <span>Open Trading Desk</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
          <ConvictionPnlHeatmap
            history={mergedHistory}
            currencyPrefix={displayCurrency === 'INR' ? '₹' : '$'}
            exchangeRate={liveUsdInrRate}
            tradingMode={tradingMode}
            onNavigateToDesk={onNavigateToDesk}
          />
        </div>
      ) : (
        <>
          {/* Full-Width Primary Chart: Realized PnL & Cumulative Equity */}
          <section className="rounded-lg bg-[#141E30] border border-[#23324B] p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-[#E2E8F0]">
                  {granularityLabel} Realized PnL &amp; Cumulative Equity
                </h2>
                <p className="text-xs text-[#94A3B8]">
                  Net closed-trade PnL per {granularityLabel.toLowerCase()} bucket with cumulative equity curve
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs text-[#94A3B8] font-mono shrink-0">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-[#10B981]" />
                  Profit
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-[#F87171]" />
                  Loss
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-0.5 bg-[#38BDF8]" />
                  Cumulative
                </span>
              </div>
            </div>

            <div className="w-full h-[320px]">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={periodSeries} margin={{ top: 10, right: 16, left: 4, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#23324B" vertical={false} />
                  <XAxis
                    dataKey="label"
                    stroke="#64748B"
                    tick={{ fill: '#94A3B8', fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
                    tickLine={false}
                    axisLine={{ stroke: '#23324B' }}
                  />
                  <YAxis
                    stroke="#64748B"
                    tick={{ fill: '#94A3B8', fontSize: 11, fontFamily: 'JetBrains Mono, monospace' }}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v) => formatAxisMoney(Number(v), displayCurrency, liveUsdInrRate)}
                    width={64}
                  />
                  <ReferenceLine y={0} stroke="#23324B" strokeDasharray="4 4" />
                  <Tooltip
                    cursor={{ fill: 'rgba(147, 160, 180, 0.08)' }}
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const row = payload[0]?.payload as PeriodBucket | undefined;
                      if (!row) return null;
                      return (
                        <div className="rounded-lg bg-[#0E1626] border border-[#23324B] px-3 py-2.5 text-xs font-mono tabular-nums space-y-1">
                          <div className="font-semibold text-[#E2E8F0] pb-1 border-b border-[#23324B]">
                            {row.label} · {row.trades} {row.trades === 1 ? 'trade' : 'trades'}
                          </div>
                          <div className="flex items-center justify-between gap-5">
                            <span className="text-[#94A3B8]">Period PnL</span>
                            <span className={`font-semibold ${getPnlColorClass(row.netPnlUsd)}`}>
                              {formatMoney(row.netPnlUsd, displayCurrency, liveUsdInrRate)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-5">
                            <span className="text-[#94A3B8]">Cumulative</span>
                            <span className="text-[#38BDF8] font-semibold">
                              {formatMoney(row.cumulativePnlUsd, displayCurrency, liveUsdInrRate)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-5">
                            <span className="text-[#94A3B8]">Win Rate</span>
                            <span className="text-[#E2E8F0]">
                              {row.winRatePct.toFixed(1)}% ({row.wins}W / {row.losses}L)
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-5">
                            <span className="text-[#94A3B8]">Fees Paid</span>
                            <span className="text-[#F59E0B]">
                              {formatMoney(row.feesUsd, displayCurrency, liveUsdInrRate, false)}
                            </span>
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Bar dataKey="netPnlUsd" maxBarSize={38} radius={[4, 4, 0, 0]}>
                    {periodSeries.map((entry) => (
                      <Cell
                        key={entry.key}
                        fill={
                          entry.netPnlUsd > 0
                            ? '#10B981'
                            : entry.netPnlUsd < 0
                            ? '#F87171'
                            : '#64748B'
                        }
                        fillOpacity={0.85}
                      />
                    ))}
                  </Bar>
                  <Line
                    type="monotone"
                    dataKey="cumulativePnlUsd"
                    stroke="#38BDF8"
                    strokeWidth={2}
                    dot={{ r: 2.5, fill: '#38BDF8', strokeWidth: 0 }}
                    activeDot={{ r: 5, fill: '#38BDF8', stroke: '#060B14', strokeWidth: 2 }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </section>

          {/* Secondary Charts: Balanced 2-Column Row (Win Rate + Drawdown) */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Win Rate & Outcome Mix */}
            <section className="rounded-lg bg-[#141E30] border border-[#23324B] p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#E2E8F0]">
                    Win Rate &amp; Outcome Mix
                  </h2>
                  <p className="text-xs text-[#94A3B8]">
                    {granularityLabel} Wins / Losses / Breakevens with Win % trend
                  </p>
                </div>
                <span className="text-xs font-mono tabular-nums text-[#F59E0B] shrink-0">
                  {summary.winRatePct.toFixed(1)}%
                </span>
              </div>

              <div className="w-full h-[250px]">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={periodSeries} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#23324B" vertical={false} />
                    <XAxis
                      dataKey="label"
                      stroke="#64748B"
                      tick={{ fill: '#94A3B8', fontSize: 10.5, fontFamily: 'JetBrains Mono, monospace' }}
                      tickLine={false}
                      axisLine={{ stroke: '#23324B' }}
                    />
                    <YAxis
                      yAxisId="counts"
                      stroke="#64748B"
                      allowDecimals={false}
                      tick={{ fill: '#94A3B8', fontSize: 10.5, fontFamily: 'JetBrains Mono, monospace' }}
                      tickLine={false}
                      axisLine={false}
                      width={36}
                    />
                    <YAxis
                      yAxisId="pct"
                      orientation="right"
                      domain={[0, 100]}
                      stroke="#64748B"
                      tick={{ fill: '#F59E0B', fontSize: 10.5, fontFamily: 'JetBrains Mono, monospace' }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v) => `${v}%`}
                      width={42}
                    />
                    <ReferenceLine yAxisId="pct" y={50} stroke="#23324B" strokeDasharray="3 3" />
                    <Tooltip
                      cursor={{ fill: 'rgba(147, 160, 180, 0.08)' }}
                      content={({ active, payload }) => {
                        if (!active || !payload || payload.length === 0) return null;
                        const row = payload[0]?.payload as PeriodBucket | undefined;
                        if (!row) return null;
                        return (
                          <div className="rounded-lg bg-[#0E1626] border border-[#23324B] px-3 py-2 text-xs font-mono tabular-nums space-y-1">
                            <div className="font-semibold text-[#E2E8F0] pb-1 border-b border-[#23324B]">
                              {row.label}
                            </div>
                            <div className="flex justify-between gap-4">
                              <span className="text-[#10B981]">Wins</span>
                              <span className="text-[#E2E8F0]">{row.wins}</span>
                            </div>
                            <div className="flex justify-between gap-4">
                              <span className="text-[#F87171]">Losses</span>
                              <span className="text-[#E2E8F0]">{row.losses}</span>
                            </div>
                            <div className="flex justify-between gap-4">
                              <span className="text-[#94A3B8]">Breakeven</span>
                              <span className="text-[#E2E8F0]">{row.breakevens}</span>
                            </div>
                            <div className="flex justify-between gap-4 pt-1 border-t border-[#23324B]">
                              <span className="text-[#F59E0B]">Win Rate</span>
                              <span className="text-[#F59E0B] font-semibold">{row.winRatePct.toFixed(1)}%</span>
                            </div>
                          </div>
                        );
                      }}
                    />
                    <Bar yAxisId="counts" dataKey="wins" stackId="a" fill="#10B981" maxBarSize={24} />
                    <Bar yAxisId="counts" dataKey="losses" stackId="a" fill="#F87171" maxBarSize={24} />
                    <Bar yAxisId="counts" dataKey="breakevens" stackId="a" fill="#64748B" maxBarSize={24} radius={[3, 3, 0, 0]} />
                    <Line
                      yAxisId="pct"
                      type="monotone"
                      dataKey="winRatePct"
                      stroke="#F59E0B"
                      strokeWidth={2}
                      dot={{ r: 2.5, fill: '#F59E0B', strokeWidth: 0 }}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </section>

            {/* Underwater Drawdown Curve */}
            <section className="rounded-lg bg-[#141E30] border border-[#23324B] p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#E2E8F0]">
                    Underwater Drawdown Curve
                  </h2>
                  <p className="text-xs text-[#94A3B8]">
                    Realized peak-to-trough drawdown depth across {granularityLabel.toLowerCase()} periods
                  </p>
                </div>
                <span className="text-xs font-mono tabular-nums text-[#F87171] shrink-0">
                  -{summary.maxDrawdownPct.toFixed(2)}%
                </span>
              </div>

              <div className="w-full h-[250px]">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={periodSeries} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
                    <defs>
                      <linearGradient id="perfDashDrawdownFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#F87171" stopOpacity={0.35} />
                        <stop offset="95%" stopColor="#F87171" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#23324B" vertical={false} />
                    <XAxis
                      dataKey="label"
                      stroke="#64748B"
                      tick={{ fill: '#94A3B8', fontSize: 10.5, fontFamily: 'JetBrains Mono, monospace' }}
                      tickLine={false}
                      axisLine={{ stroke: '#23324B' }}
                    />
                    <YAxis
                      stroke="#64748B"
                      tick={{ fill: '#94A3B8', fontSize: 10.5, fontFamily: 'JetBrains Mono, monospace' }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v) => formatAxisMoney(Number(v), displayCurrency, liveUsdInrRate)}
                      width={60}
                    />
                    <ReferenceLine y={0} stroke="#23324B" />
                    <Tooltip
                      content={({ active, payload }) => {
                        if (!active || !payload || payload.length === 0) return null;
                        const row = payload[0]?.payload as PeriodBucket | undefined;
                        if (!row) return null;
                        return (
                          <div className="rounded-lg bg-[#0E1626] border border-[#23324B] px-3 py-2 text-xs font-mono tabular-nums space-y-1">
                            <div className="font-semibold text-[#E2E8F0] pb-1 border-b border-[#23324B]">
                              {row.label}
                            </div>
                            <div className="flex justify-between gap-4">
                              <span className="text-[#94A3B8]">Drawdown</span>
                              <span className="text-[#F87171] font-semibold">
                                {formatMoney(row.drawdownUsd, displayCurrency, liveUsdInrRate)}
                              </span>
                            </div>
                            <div className="flex justify-between gap-4">
                              <span className="text-[#94A3B8]">Depth %</span>
                              <span className="text-[#F87171]">{row.drawdownPct.toFixed(2)}%</span>
                            </div>
                          </div>
                        );
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="drawdownUsd"
                      stroke="#F87171"
                      strokeWidth={2}
                      fill="url(#perfDashDrawdownFill)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </section>
          </div>

          {/* Risk Summary & Performance Ledger: Balanced 2-Column Row */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
            {/* Risk-Adjusted Return Summary */}
            <section className="xl:col-span-5 rounded-lg bg-[#141E30] border border-[#23324B] p-5 flex flex-col justify-between">
              <div>
                <h2 className="text-sm font-display font-semibold text-[#E2E8F0]">
                  Risk-Adjusted Return Summary
                </h2>
                <p className="text-xs text-[#94A3B8] mt-0.5 mb-3">
                  Computed from {summary.totalClosed} closed trades across {periodSeries.length} {granularityLabel.toLowerCase()} periods
                </p>

                <dl className="divide-y divide-[#23324B] text-xs font-mono tabular-nums">
                  {[
                    {
                      label: `Annualized Sharpe (${granularityLabel})`,
                      value: formatRatio(summary.sharpeRatio),
                      tone: summary.sharpeRatio !== null && summary.sharpeRatio > 1 ? 'text-[#10B981]' : 'text-[#E2E8F0]',
                    },
                    {
                      label: `Annualized Sortino (${granularityLabel})`,
                      value: formatRatio(summary.sortinoRatio),
                      tone: summary.sortinoRatio !== null && summary.sortinoRatio > 1.5 ? 'text-[#10B981]' : 'text-[#E2E8F0]',
                    },
                    {
                      label: 'Calmar Ratio',
                      value: formatRatio(summary.calmarRatio),
                      tone: 'text-[#E2E8F0]',
                    },
                    {
                      label: 'Profit Factor',
                      value: formatRatio(summary.profitFactor),
                      tone: summary.profitFactor >= 1.5 ? 'text-[#10B981]' : summary.profitFactor < 1 ? 'text-[#F87171]' : 'text-[#E2E8F0]',
                    },
                    {
                      label: 'Payoff Ratio (Avg Win / Avg Loss)',
                      value: formatRatio(summary.payoffRatio, 'x'),
                      tone: 'text-[#E2E8F0]',
                    },
                    {
                      label: 'Recovery Factor',
                      value: formatRatio(summary.recoveryFactor),
                      tone: 'text-[#E2E8F0]',
                    },
                    {
                      label: 'Average Winning Trade',
                      value: formatMoney(summary.avgWinUsd, displayCurrency, liveUsdInrRate),
                      tone: 'text-[#10B981]',
                    },
                    {
                      label: 'Average Losing Trade',
                      value: summary.avgLossUsd > 0 ? `-${formatMoney(summary.avgLossUsd, displayCurrency, liveUsdInrRate, false)}` : formatMoney(0, displayCurrency, liveUsdInrRate, false),
                      tone: summary.avgLossUsd > 0 ? 'text-[#F87171]' : 'text-[#94A3B8]',
                    },
                    {
                      label: 'Best / Worst Closed Trade',
                      value: `${formatMoney(summary.bestTradeUsd, displayCurrency, liveUsdInrRate)} / ${formatMoney(summary.worstTradeUsd, displayCurrency, liveUsdInrRate)}`,
                      tone: 'text-[#E2E8F0]',
                    },
                    {
                      label: `Best / Worst ${granularityLabel.slice(0, -2) || granularityLabel}`,
                      value:
                        summary.bestPeriod && summary.worstPeriod
                          ? `${summary.bestPeriod.label} (${formatMoney(summary.bestPeriod.netPnlUsd, displayCurrency, liveUsdInrRate)}) · ${summary.worstPeriod.label} (${formatMoney(summary.worstPeriod.netPnlUsd, displayCurrency, liveUsdInrRate)})`
                          : '—',
                      tone: 'text-[#E2E8F0]',
                    },
                    {
                      label: 'Longest Win / Loss Streak',
                      value: `${summary.maxWinStreak}W / ${summary.maxLossStreak}L`,
                      tone: 'text-[#E2E8F0]',
                    },
                  ].map((item) => (
                    <div key={item.label} className="py-2 flex items-center justify-between gap-3">
                      <dt className="text-[#94A3B8] font-sans">{item.label}</dt>
                      <dd className={`font-semibold text-right ${item.tone}`}>{item.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </section>

            {/* Period / Instrument Breakdown Table with Click-to-Expand Trade History */}
            <section className="xl:col-span-7 rounded-lg bg-[#141E30] border border-[#23324B] p-5 flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#23324B]">
                <div>
                  <h2 className="text-sm font-display font-semibold text-[#E2E8F0]">
                    {breakdownTab === 'PERIOD'
                      ? `${granularityLabel} Performance Ledger`
                      : breakdownTab === 'SYMBOL'
                      ? 'Instrument Performance Breakdown'
                      : 'Closed Trade Ledger (Click row to inspect)'}
                  </h2>
                  <p className="text-xs text-[#94A3B8]">
                    Click any trade row below to inspect detailed entry, exit, fees &amp; strategy metadata
                  </p>
                </div>

                <div className="inline-flex flex-wrap items-center p-0.5 rounded-md bg-[#060B14] border border-[#23324B]">
                  <button
                    type="button"
                    onClick={() => setBreakdownTab('PERIOD')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      breakdownTab === 'PERIOD'
                        ? 'bg-[#1B283E] text-[#38BDF8]'
                        : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                    }`}
                  >
                    By {granularityLabel}
                  </button>
                  <button
                    type="button"
                    onClick={() => setBreakdownTab('SYMBOL')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      breakdownTab === 'SYMBOL'
                        ? 'bg-[#1B283E] text-[#38BDF8]'
                        : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                    }`}
                  >
                    By Instrument ({symbolBreakdown.length})
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto mt-2 flex-1 max-h-[380px] overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                  <thead>
                    <tr className="sticky top-0 bg-[#0E1626] z-10 border-b border-[#23324B] text-[11px] font-sans text-[#94A3B8]">
                      <th className="sticky left-0 z-20 bg-[#0E1626] py-2 pr-3 pl-1 font-medium border-r border-[#23324B] sm:border-r-0 whitespace-nowrap">Time / Instrument</th>
                      <th className="py-2 px-2 text-center font-medium">Side</th>
                      <th className="py-2 px-2.5 text-right font-medium">Entry / Exit</th>
                      <th className="py-2 px-2.5 text-right font-medium">Size / Fees</th>
                      <th className="py-2 pl-2.5 text-right font-medium">Net PnL</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#23324B]/70">
                    {breakdownTab === 'PERIOD' && closedTrades.length > 0 ? (
                      [...closedTrades].reverse().map((item, idx) => {
                        const tr = item.trade;
                        const isMultiLegGroup = Boolean(
                          tr.isStrategyGroupSummary && tr.childLegs && tr.childLegs.length > 0
                        );
                        const isExpanded = isMultiLegGroup && Boolean(expandedStrategyGroups[tr.id]);
                        const sideStr = String(tr.side || (Number(tr.realisedPnl || 0) >= 0 ? 'LONG' : 'SHORT')).toUpperCase();
                        const isLong = sideStr.includes('BUY') || sideStr.includes('LONG');
                        const entryPx = Number(tr.entryPrice || 0);
                        const exitPx = Number(tr.exitPrice || 0);
                        const badge = resolveTradeOutcomeStatusBadge(tr);
                        const netInr = isMultiLegGroup
                          ? Number(tr.netStrategyPnlInr ?? +(item.netPnlUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2))
                          : +(item.netPnlUsd * liveUsdInrRate).toFixed(2);

                        return (
                          <React.Fragment key={`trade-row-${tr.fillId || tr.orderId || tr.id || idx}`}>
                            <tr
                              onClick={() =>
                                isMultiLegGroup ? toggleStrategyGroup(tr.id) : setSelectedTradeItem(tr)
                              }
                              className={isMultiLegGroup ? 'bg-[#0E1626]/60 cursor-pointer' : 'cursor-pointer'}
                              title={
                                isMultiLegGroup
                                  ? 'Click to expand individual multi-leg option fills'
                                  : 'Click to view detailed trade metadata, entry/exit prices, fees, and strategy tags'
                              }
                            >
                              <td className="sticky left-0 z-10 bg-[#141E30] py-2.5 pr-3 pl-1 whitespace-nowrap border-r border-[#23324B] sm:border-r-0">
                                <div className="flex items-center gap-1.5">
                                  {isMultiLegGroup && (
                                    <span className="text-[#38BDF8] shrink-0">
                                      {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                                    </span>
                                  )}
                                  <div>
                                    <div className="font-semibold text-[#E2E8F0]">
                                      {isMultiLegGroup
                                        ? `${tr.strategyDisplayLabel || tr.strategyGroupName} (${tr.underlyingSymbol || 'OPT'})`
                                        : tr.symbol || 'PERP'}
                                    </div>
                                    <div className="text-[10px] text-[#94A3B8]">
                                      {new Date(Number(tr.closedAt || tr.openedAt || Date.now())).toLocaleString('en-IN', {
                                        month: 'short',
                                        day: '2-digit',
                                        hour: '2-digit',
                                        minute: '2-digit',
                                        hour12: false,
                                      })}
                                      {isMultiLegGroup && (
                                        <span className="ml-1.5 text-[#38BDF8]">
                                          · {tr.strategyLegCount || tr.childLegs?.length} legs
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td className="py-2 px-2 text-center whitespace-nowrap">
                                {isMultiLegGroup ? (
                                  <span
                                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold ${badge.badgeClass}`}
                                  >
                                    <span className={`w-1.5 h-1.5 rounded-full ${badge.dotClass}`} />
                                    <span>{badge.label}</span>
                                  </span>
                                ) : (
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                      isLong
                                        ? 'bg-[#0E1626] text-[#10B981] border border-[#23324B]'
                                        : 'bg-[#0E1626] text-[#F87171] border border-[#23324B]'
                                    }`}
                                  >
                                    {isLong ? 'LONG' : 'SHORT'}
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-2.5 text-right whitespace-nowrap">
                                {isMultiLegGroup ? (
                                  <div>
                                    <div className="text-[#E2E8F0]">
                                      {tr.expiryDdMmYy || 'Expiry Cycle'}
                                    </div>
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedTradeItem(tr);
                                      }}
                                      className="text-[10px] text-[#38BDF8] hover:text-[#7DD3FC] underline cursor-pointer"
                                    >
                                      Inspect Group
                                    </button>
                                  </div>
                                ) : (
                                  <>
                                    <div className="text-[#E2E8F0]">
                                      {entryPx > 0 ? `$${entryPx.toLocaleString()}` : '—'} → {exitPx > 0 ? `$${exitPx.toLocaleString()}` : '—'}
                                    </div>
                                    <div className="text-[10px] text-[#94A3B8]">
                                      {badge.label}
                                    </div>
                                  </>
                                )}
                              </td>
                              <td className="py-2 px-2.5 text-right whitespace-nowrap">
                                <div className="text-[#E2E8F0]">{tr.size || 1}x</div>
                                <div className="text-[10px] text-[#F59E0B]">
                                  {isMultiLegGroup ? 'Fee+GST' : 'Fee'} ${item.feeUsd.toFixed(2)}
                                </div>
                              </td>
                              <td className={`py-2.5 pl-2.5 text-right font-semibold whitespace-nowrap ${getPnlColorClass(item.netPnlUsd)}`}>
                                {isMultiLegGroup ? (
                                  <div className="leading-tight">
                                    <div>
                                      {item.netPnlUsd >= 0 ? '+$' : '-$'}{Math.abs(item.netPnlUsd).toFixed(2)}
                                    </div>
                                    <div className="text-[10px] opacity-85">
                                      {netInr >= 0 ? '+₹' : '-₹'}{Math.abs(netInr).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                                    </div>
                                  </div>
                                ) : (
                                  formatMoney(item.netPnlUsd, displayCurrency, liveUsdInrRate)
                                )}
                              </td>
                            </tr>
                            {isMultiLegGroup && isExpanded && tr.childLegs?.map((leg, lIdx) => {
                              const legPnl = Number(leg.realisedPnl || 0);
                              const legInr = +(legPnl * OPTIONS_USD_TO_INR_RATE).toFixed(2);
                              return (
                                <tr
                                  key={`pd-leg-${tr.id}-${leg.id || lIdx}`}
                                  className="bg-[#060B14] text-[11px]"
                                >
                                  <td className="sticky left-0 z-10 bg-[#060B14] py-1.5 pr-3 pl-6 whitespace-nowrap">
                                    <span className="text-[#64748B] mr-1.5">└</span>
                                    <span className="font-semibold text-[#E2E8F0]">{leg.symbol}</span>
                                  </td>
                                  <td className="py-1.5 px-2 text-center whitespace-nowrap">
                                    <span
                                      className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold ${
                                        leg.side === 'LONG'
                                          ? 'bg-[#0E1626] text-[#10B981] border border-[#23324B]'
                                          : 'bg-[#0E1626] text-[#F87171] border border-[#23324B]'
                                      }`}
                                    >
                                      {leg.side}
                                    </span>
                                  </td>
                                  <td className="py-1.5 px-2.5 text-right whitespace-nowrap text-[#E2E8F0]">
                                    ${Number(leg.entryPrice || 0).toFixed(2)} → ${Number(leg.exitPrice || 0).toFixed(2)}
                                  </td>
                                  <td className="py-1.5 px-2.5 text-right whitespace-nowrap text-[#94A3B8]">
                                    {leg.size}x · Fee ${Math.abs(Number(leg.commission || 0)).toFixed(2)}
                                  </td>
                                  <td className={`py-1.5 pl-2.5 text-right font-semibold whitespace-nowrap ${getPnlColorClass(legPnl)}`}>
                                    <div>{legPnl >= 0 ? '+$' : '-$'}{Math.abs(legPnl).toFixed(2)}</div>
                                    <div className="text-[9.5px] opacity-75">
                                      {legInr >= 0 ? '+₹' : '-₹'}{Math.abs(legInr).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </React.Fragment>
                        );
                      })
                    ) : breakdownTab === 'SYMBOL' ? (
                      symbolBreakdown.map((row) => (
                        <tr key={row.symbol}>
                          <td className="py-2.5 pr-3 font-semibold text-[#E2E8F0] whitespace-nowrap">
                            {row.symbol}
                          </td>
                          <td className="py-2.5 px-2.5 text-right text-[#E2E8F0]">
                            {row.trades} <span className="text-[#64748B]">({row.wins}W/{row.losses}L)</span>
                          </td>
                          <td className="py-2.5 px-2.5 text-right text-[#E2E8F0]">
                            {row.winRatePct.toFixed(1)}%
                          </td>
                          <td className="py-2.5 px-2.5 text-right text-[#10B981]">
                            {formatMoney(row.grossProfitUsd, displayCurrency, liveUsdInrRate)}
                          </td>
                          <td className="py-2.5 px-2.5 text-right text-[#F87171]">
                            {formatMoney(row.grossLossUsd, displayCurrency, liveUsdInrRate)}
                          </td>
                          <td className="py-2.5 px-2.5 text-right text-[#E2E8F0]">
                            {formatRatio(row.profitFactor)}
                          </td>
                          <td className={`py-2.5 pl-2.5 text-right font-semibold whitespace-nowrap ${getPnlColorClass(row.netPnlUsd)}`}>
                            {formatMoney(row.netPnlUsd, displayCurrency, liveUsdInrRate)}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-[#64748B]">
                          No closed trades found.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          {/* Full-Width Signal Grade Conviction vs Realized PnL Heatmap */}
          <div className="w-full min-w-0">
            <ConvictionPnlHeatmap
              history={mergedHistory}
              currencyPrefix={displayCurrency === 'INR' ? '₹' : '$'}
              exchangeRate={liveUsdInrRate}
              tradingMode={tradingMode}
              onNavigateToDesk={onNavigateToDesk}
            />
          </div>
        </>
      )}

      {/* Click-to-Expand Trade Detail Modal */}
      {selectedTradeItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Trade Inspection Modal"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0A101D]/85 animate-fadeIn"
          onClick={() => setSelectedTradeItem(null)}
        >
          <div
            className="w-full max-w-lg rounded-md bg-[#141E30] border border-[#23324B] p-5 space-y-4 font-sans text-left text-[#E2E8F0] shadow-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-[#23324B]">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-[#1B283E] border border-[#38BDF8]/50 text-[#38BDF8] font-mono font-bold text-xs">
                  {selectedTradeItem.symbol || 'PERP'}
                </span>
                <h3 className="text-base font-display font-semibold text-[#E2E8F0]">Trade Metadata Inspection</h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTradeItem(null)}
                className="w-7 h-7 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0] flex items-center justify-center text-sm transition cursor-pointer"
              >
                ✕
              </button>
            </div>

            {(() => {
              const tr = selectedTradeItem;
              const isGroupedOpt = Boolean(tr.isStrategyGroupSummary && tr.childLegs && tr.childLegs.length > 0);
              const rawPnl = Number(tr.realisedPnl || 0);
              const fee = Math.abs(
                Number(isGroupedOpt ? (tr.totalGroupFeesWithGstUsd ?? tr.commission ?? 0) : (tr.commission || 0))
              );
              const netPnl = isGroupedOpt
                ? Number(tr.netStrategyPnlUsd ?? rawPnl)
                : tr.source === 'DELTA_FILL' && fee > 0 && !tr.feesAlreadyDeducted
                ? rawPnl - fee
                : rawPnl;
              const netInr = isGroupedOpt
                ? Number(tr.netStrategyPnlInr ?? +(netPnl * OPTIONS_USD_TO_INR_RATE).toFixed(2))
                : +(netPnl * liveUsdInrRate).toFixed(2);
              const badge = resolveTradeOutcomeStatusBadge(tr);
              const entry = Number(tr.entryPrice || 0);
              const exit = Number(tr.exitPrice || 0);
              const qty = Number(tr.size || 1);

              return (
                <div className="space-y-3 font-mono text-xs tabular-nums">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B] space-y-1">
                      <div className="text-[10px] text-[#94A3B8] uppercase font-sans">
                        {isGroupedOpt ? 'Net Strategy PnL (USD / INR)' : 'Net Realized PnL'}
                      </div>
                      <div className={`text-lg font-bold ${getPnlColorClass(netPnl)}`}>
                        {isGroupedOpt ? (
                          <span>
                            {netPnl >= 0 ? '+$' : '-$'}{Math.abs(netPnl).toFixed(2)}{' '}
                            <span className="text-xs opacity-85">
                              ({netInr >= 0 ? '+₹' : '-₹'}{Math.abs(netInr).toLocaleString('en-IN', { maximumFractionDigits: 0 })})
                            </span>
                          </span>
                        ) : (
                          formatMoney(netPnl, displayCurrency, liveUsdInrRate)
                        )}
                      </div>
                      <div className="text-[10px] text-[#64748B]">
                        {isGroupedOpt
                          ? `Group Fee + 18% GST: $${fee.toFixed(2)}`
                          : `Gross: $${rawPnl.toFixed(2)} · Fee: $${fee.toFixed(2)}`}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B] space-y-1">
                      <div className="text-[10px] text-[#94A3B8] uppercase font-sans">Outcome &amp; Status</div>
                      <div className="pt-0.5">
                        <span className={`px-2 py-1 rounded border text-[11px] font-bold ${badge.badgeClass}`}>
                          {badge.label}
                        </span>
                      </div>
                      <div className="text-[10px] text-[#64748B]">
                        {isGroupedOpt
                          ? `${tr.strategyDisplayLabel || tr.strategyGroupName} · 1 Scored Trade`
                          : `Source: ${tr.source || 'LEDGER'}`}
                      </div>
                    </div>
                  </div>

                  {isGroupedOpt && tr.childLegs && (
                    <div className="p-3 rounded-md bg-[#060B14] border border-[#38BDF8]/40 space-y-2">
                      <div className="text-[11px] font-bold text-[#38BDF8] font-sans uppercase tracking-wider pb-1 border-b border-[#23324B]">
                        Individual Strategy Leg Fills ({tr.childLegs.length})
                      </div>
                      <div className="space-y-1.5 max-h-44 overflow-y-auto">
                        {tr.childLegs.map((leg, lIdx) => {
                          const legPnl = Number(leg.realisedPnl || 0);
                          return (
                            <div
                              key={`modal-leg-${leg.id || lIdx}`}
                              className="flex items-center justify-between text-[11px] py-1 border-b border-[#23324B]/70 last:border-b-0"
                            >
                              <div>
                                <div className="text-[#E2E8F0] font-semibold">{leg.symbol}</div>
                                <div className="text-[10px] text-[#94A3B8]">
                                  {leg.side} · {leg.size}x · ${Number(leg.entryPrice || 0).toFixed(2)} → ${Number(leg.exitPrice || 0).toFixed(2)}
                                </div>
                              </div>
                              <div className={`text-right font-bold ${getPnlColorClass(legPnl)}`}>
                                <div>{legPnl >= 0 ? '+$' : '-$'}{Math.abs(legPnl).toFixed(2)}</div>
                                <div className="text-[9.5px] text-[#64748B]">Fee ${Math.abs(Number(leg.commission || 0)).toFixed(2)}</div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="p-3 rounded-md bg-[#060B14] border border-[#23324B] space-y-2">
                    <div className="text-[11px] font-bold text-[#38BDF8] font-sans uppercase tracking-wider pb-1 border-b border-[#23324B]">
                      Execution Geometry &amp; Identifiers
                    </div>
                    <div className="grid grid-cols-2 gap-y-1.5 gap-x-4 text-[11px]">
                      <div className="flex justify-between">
                        <span className="text-[#94A3B8]">Entry Price:</span>
                        <span className="text-[#E2E8F0] font-bold">{entry > 0 ? `$${entry.toLocaleString()}` : '—'}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[#94A3B8]">Exit Price:</span>
                        <span className="text-[#E2E8F0] font-bold">{exit > 0 ? `$${exit.toLocaleString()}` : '—'}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[#94A3B8]">Contract Qty:</span>
                        <span className="text-[#E2E8F0]">{qty}x</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[#94A3B8]">Side / Type:</span>
                        <span className="text-[#E2E8F0]">{String(tr.side || 'LONG').toUpperCase()}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[#94A3B8]">{isGroupedOpt ? 'Group ID:' : 'Fill ID:'}</span>
                        <span className="text-[#38BDF8] truncate max-w-[140px]">
                          {isGroupedOpt ? (tr.strategyGroupId || tr.id) : (tr.fillId || tr.orderId || tr.id || '—')}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-[#94A3B8]">Timestamp:</span>
                        <span className="text-[#E2E8F0]">
                          {new Date(Number(tr.closedAt || tr.openedAt || Date.now())).toLocaleString('en-IN', {
                            timeZone: 'Asia/Kolkata',
                            dateStyle: 'medium',
                            timeStyle: 'medium',
                          })}
                        </span>
                      </div>
                    </div>
                  </div>

                  {tr.reason && (
                    <div className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B] space-y-1">
                      <div className="text-[10px] text-[#94A3B8] uppercase font-sans">Strategy &amp; Reason Tag</div>
                      <div className="text-[11px] text-[#F59E0B] font-mono break-words">
                        {tr.reason}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => setSelectedTradeItem(null)}
                className="px-4 py-2 rounded-md bg-[#38BDF8] hover:bg-[#7DD3FC] text-[#082F49] font-semibold text-xs border-0 shadow-none transition cursor-pointer"
              >
                Close Inspector
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

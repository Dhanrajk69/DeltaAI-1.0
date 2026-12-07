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
import { RefreshCw, ArrowUpRight, Filter, Calendar } from 'lucide-react';
import type { ClosedTrade, MarketTicker, PortfolioData, Position, TradingMode } from '../types';
import {
  isOpeningFillRecord,
  resolveTradeOutcomeStatusBadge,
  getPnlColorClass,
} from '../utils/formatters';
import { resolveLiveUsdInrRate } from '../utils/marketUtils';
import {
  fetchDeltaTradeHistory,
  getStoredDeltaCredentials,
} from '../services/deltaExchangeService';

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

  useEffect(() => {
    setDisplayCurrency(currencyPrefix === '₹' ? 'INR' : 'USD');
  }, [currencyPrefix]);

  const liveUsdInrRate = useMemo(
    () => resolveLiveUsdInrRate(markets, exchangeRate > 1 ? exchangeRate : 85.04).rate,
    [markets, exchangeRate]
  );

  const loadSyncedFills = useCallback(async () => {
    if (tradingMode !== 'LIVE') {
      setSyncedFills([]);
      return;
    }
    setIsSyncing(true);
    try {
      const creds = getStoredDeltaCredentials();
      const res = await fetchDeltaTradeHistory(creds);
      if (res.success && Array.isArray(res.tradeHistory)) {
        setSyncedFills(res.tradeHistory);
      }
    } catch {
      // Keep existing state on network blip
    } finally {
      setIsSyncing(false);
    }
  }, [tradingMode]);

  useEffect(() => {
    void loadSyncedFills();
  }, [loadSyncedFills]);

  // Deduplicate app history + live synced fills
  const mergedHistory = useMemo<ClosedTrade[]>(() => {
    const combined = tradingMode === 'LIVE' ? [...syncedFills, ...history] : [...history];
    const byKey = new Map<string, ClosedTrade>();
    for (const item of combined) {
      if (!item) continue;
      const key = item.fillId
        ? `fill:${item.fillId}`
        : item.orderId
        ? `order:${item.orderId}`
        : item.id;
      if (!key || byKey.has(key)) continue;
      byKey.set(key, item);
    }
    return Array.from(byKey.values()).sort(
      (a, b) => Number(b.closedAt || b.openedAt || 0) - Number(a.closedAt || a.openedAt || 0)
    );
  }, [tradingMode, syncedFills, history]);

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

      const feeUsd = Math.abs(Number(trade.commission || 0));
      const rawPnlUsd = Number(trade.realisedPnl || 0);
      const netPnlUsd =
        trade.source === 'DELTA_FILL' && feeUsd > 0 ? rawPnlUsd - feeUsd : rawPnlUsd;

      const badge = resolveTradeOutcomeStatusBadge(trade);
      const outcome: 'WIN' | 'LOSS' | 'BREAKEVEN' =
        badge.tone === 'PROFIT'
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
    <div className="w-full max-w-[1440px] mx-auto px-4 sm:px-6 py-5 space-y-5">
      {/* Header Row */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-4 border-b border-slate-800/80">
        <div className="space-y-1 min-w-0">
          <h1 className="text-xl sm:text-2xl font-semibold tracking-tight text-slate-100">
            Performance Dashboard
          </h1>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 font-mono tabular-nums">
            <span>{tradingMode === 'LIVE' ? 'Live Account Ledger' : 'Paper Simulation Ledger'}</span>
            <span aria-hidden="true">·</span>
            <span>{summary.totalClosed} closed trades</span>
            {openingFillsCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>{openingFillsCount} opening fills excluded</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span>{periodSeries.length} {granularityLabel.toLowerCase()} periods</span>
          </div>
        </div>

        {/* Single-Line Interactive Controls */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {/* Granularity Segmented Control */}
          <div
            role="tablist"
            aria-label="Chart Timeframe"
            className="inline-flex items-center p-0.5 rounded-lg bg-[#0D1524] border border-slate-800"
          >
            {(['DAILY', 'WEEKLY', 'MONTHLY'] as PerformanceGranularity[]).map((mode) => (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={granularity === mode}
                onClick={() => setGranularity(mode)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  granularity === mode
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/40'
                    : 'text-slate-400 hover:text-slate-100 border border-transparent'
                }`}
              >
                {mode === 'DAILY' ? 'Daily' : mode === 'WEEKLY' ? 'Weekly' : 'Monthly'}
              </button>
            ))}
          </div>

          {/* Symbol Filter */}
          <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0D1524] border border-slate-800 text-xs text-slate-300">
            <Filter className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <select
              aria-label="Filter by Instrument"
              value={selectedSymbolFilter}
              onChange={(e) => setSelectedSymbolFilter(e.target.value)}
              className="bg-transparent text-xs font-medium text-slate-100 focus:outline-none cursor-pointer"
            >
              <option value="ALL" className="bg-[#0B1220] text-slate-100">
                All Pairs
              </option>
              {availableSymbols.map((sym) => (
                <option key={sym} value={sym} className="bg-[#0B1220] text-slate-100">
                  {sym}
                </option>
              ))}
            </select>
          </label>

          {/* Currency Switch */}
          <div className="inline-flex items-center p-0.5 rounded-lg bg-[#0D1524] border border-slate-800">
            {(['INR', 'USD'] as const).map((cur) => (
              <button
                key={cur}
                type="button"
                onClick={() => setDisplayCurrency(cur)}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  displayCurrency === cur
                    ? 'bg-slate-800 text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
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
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700/80 text-xs font-medium text-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin text-cyan-400' : 'text-slate-400'}`} />
            <span>{isSyncing ? 'Syncing' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Trade History Stats Section (Total Trades, Win-Rate %, Profit Factor) */}
      <section
        aria-label="Trade History Statistics"
        className="grid grid-cols-1 md:grid-cols-3 gap-3.5"
      >
        <div className="rounded-xl bg-[#0B1220] border border-slate-800/90 p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between text-xs text-slate-400 font-medium">
            <span>Total Trades</span>
            <span className="font-mono tabular-nums text-[11px] text-slate-500">
              {selectedSymbolFilter === 'ALL' ? 'All Instruments' : selectedSymbolFilter}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-3xl font-semibold font-mono tabular-nums text-slate-100">
              {summary.totalClosed}
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              {summary.wins}W · {summary.losses}L · {summary.breakevens}BE
            </span>
          </div>
          <div className="text-[11px] text-slate-500 font-mono tabular-nums pt-1.5 border-t border-slate-800/70">
            Parsed from {mergedHistory.length} ledger records
            {openingFillsCount > 0 ? ` (${openingFillsCount} entry opens excluded)` : ''}
          </div>
        </div>

        <div className="rounded-xl bg-[#0B1220] border border-slate-800/90 p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between text-xs text-slate-400 font-medium">
            <span>Win-Rate Percentage</span>
            <span className="font-mono tabular-nums text-[11px] text-slate-500">
              Decided: {summary.wins + summary.losses}
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span
              className={`text-3xl font-semibold font-mono tabular-nums ${
                summary.totalClosed === 0
                  ? 'text-slate-300'
                  : summary.winRatePct >= 50
                  ? 'text-emerald-400'
                  : 'text-rose-400'
              }`}
            >
              {summary.totalClosed > 0 ? `${summary.winRatePct.toFixed(1)}%` : '0.0%'}
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              Streak {summary.currentStreakLabel}
            </span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-slate-900 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${
                summary.winRatePct >= 50 ? 'bg-emerald-500' : 'bg-rose-500'
              }`}
              style={{ width: `${Math.min(100, Math.max(0, summary.winRatePct))}%` }}
            />
          </div>
        </div>

        <div className="rounded-xl bg-[#0B1220] border border-slate-800/90 p-4 flex flex-col justify-between gap-2">
          <div className="flex items-center justify-between text-xs text-slate-400 font-medium">
            <span>Profit Factor</span>
            <span className="font-mono tabular-nums text-[11px] text-slate-500">
              Gross Profit / Gross Loss
            </span>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <span
              className={`text-3xl font-semibold font-mono tabular-nums ${
                summary.profitFactor === Infinity || summary.profitFactor >= 1.5
                  ? 'text-emerald-400'
                  : summary.profitFactor >= 1.0
                  ? 'text-cyan-300'
                  : summary.totalClosed > 0
                  ? 'text-rose-400'
                  : 'text-slate-300'
              }`}
            >
              {summary.totalClosed > 0 ? formatRatio(summary.profitFactor) : '0.00'}
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-400">
              Payoff {formatRatio(summary.payoffRatio, 'x')}
            </span>
          </div>
          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums pt-1.5 border-t border-slate-800/70">
            <span className="text-emerald-400">
              +{formatMoney(summary.grossProfitUsd, displayCurrency, liveUsdInrRate, false)}
            </span>
            <span className="text-rose-400">
              -{formatMoney(Math.abs(summary.grossLossUsd), displayCurrency, liveUsdInrRate, false)}
            </span>
          </div>
        </div>
      </section>

      {/* Top 4-Column KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <div className="rounded-xl bg-[#0B1220] border border-slate-800/90 p-4 space-y-1.5">
          <div className="text-xs font-medium text-slate-400">Net Realized PnL</div>
          <div className={`text-2xl font-semibold font-mono tabular-nums ${getPnlColorClass(summary.netPnlUsd)}`}>
            {formatMoney(summary.netPnlUsd, displayCurrency, liveUsdInrRate)}
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums pt-1 border-t border-slate-800/70">
            <span>
              {displayCurrency === 'INR'
                ? formatMoney(summary.netPnlUsd, 'USD', liveUsdInrRate)
                : formatMoney(summary.netPnlUsd, 'INR', liveUsdInrRate)}
            </span>
            <span>Fees {formatMoney(summary.totalFeesUsd, displayCurrency, liveUsdInrRate, false)}</span>
          </div>
        </div>

        <div className="rounded-xl bg-[#0B1220] border border-slate-800/90 p-4 space-y-1.5">
          <div className="text-xs font-medium text-slate-400">Win Rate & Expectancy</div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold font-mono tabular-nums text-slate-100">
              {summary.totalClosed > 0 ? `${summary.winRatePct.toFixed(1)}%` : '—'}
            </span>
            <span className={`text-xs font-mono tabular-nums ${getPnlColorClass(summary.expectancyUsd)}`}>
              {summary.totalClosed > 0
                ? `${formatMoney(summary.expectancyUsd, displayCurrency, liveUsdInrRate)} / trade`
                : 'No closed trades'}
            </span>
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums pt-1 border-t border-slate-800/70">
            <span className="text-emerald-400">{summary.wins}W</span>
            <span className="text-rose-400">{summary.losses}L</span>
            <span className="text-slate-400">{summary.breakevens}BE</span>
            <span>Streak {summary.currentStreakLabel}</span>
          </div>
        </div>

        <div className="rounded-xl bg-[#0B1220] border border-slate-800/90 p-4 space-y-1.5">
          <div className="text-xs font-medium text-slate-400">Risk-Adjusted Return</div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold font-mono tabular-nums text-cyan-300">
              {formatRatio(summary.sharpeRatio)}
            </span>
            <span className="text-xs text-slate-400 font-mono">Sharpe ({granularityLabel})</span>
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums pt-1 border-t border-slate-800/70">
            <span>Sortino {formatRatio(summary.sortinoRatio)}</span>
            <span>PF {formatRatio(summary.profitFactor)}</span>
          </div>
        </div>

        <div className="rounded-xl bg-[#0B1220] border border-slate-800/90 p-4 space-y-1.5">
          <div className="text-xs font-medium text-slate-400">Max Drawdown & Payoff</div>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold font-mono tabular-nums text-rose-400">
              {summary.maxDrawdownUsd > 0
                ? `-${formatMoney(summary.maxDrawdownUsd, displayCurrency, liveUsdInrRate, false)}`
                : formatMoney(0, displayCurrency, liveUsdInrRate, false)}
            </span>
            <span className="text-xs text-slate-400 font-mono tabular-nums">
              {summary.maxDrawdownPct > 0 ? `-${summary.maxDrawdownPct.toFixed(2)}%` : '0.00%'}
            </span>
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums pt-1 border-t border-slate-800/70">
            <span>Payoff {formatRatio(summary.payoffRatio, 'x')}</span>
            <span>Calmar {formatRatio(summary.calmarRatio)}</span>
          </div>
        </div>
      </div>

      {/* Empty State vs Charts */}
      {closedTrades.length === 0 ? (
        <div className="rounded-xl bg-[#0B1220] border border-slate-800/90 p-10 text-center space-y-3">
          <Calendar className="w-7 h-7 text-slate-500 mx-auto" />
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-100">No closed trades recorded yet</h2>
            <p className="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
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
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-100 transition-colors cursor-pointer"
              >
                Show All Pairs
              </button>
            )}
            {onNavigateToDesk && (
              <button
                type="button"
                onClick={onNavigateToDesk}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-medium text-white transition-colors cursor-pointer"
              >
                <span>Open Trading Desk</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Primary Chart: Daily / Weekly / Monthly Realized PnL + Cumulative Curve */}
          <section className="rounded-xl bg-[#0B1220] border border-slate-800/90 p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  {granularityLabel} Realized PnL & Cumulative Equity
                </h2>
                <p className="text-xs text-slate-400">
                  Net closed-trade PnL per {granularityLabel.toLowerCase()} bucket overlaid with cumulative realized curve
                </p>
              </div>
              <div className="flex items-center gap-4 text-[11px] text-slate-400 font-mono">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />
                  Profit Period
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-rose-500" />
                  Loss Period
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-0.5 bg-cyan-400" />
                  Cumulative PnL
                </span>
              </div>
            </div>

            <div className="w-full h-[320px]">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={periodSeries} margin={{ top: 10, right: 16, left: 4, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                  <XAxis
                    dataKey="label"
                    stroke="#64748B"
                    tick={{ fill: '#94A3B8', fontSize: 11, fontFamily: 'monospace' }}
                    tickLine={false}
                    axisLine={{ stroke: '#1E293B' }}
                  />
                  <YAxis
                    stroke="#64748B"
                    tick={{ fill: '#94A3B8', fontSize: 11, fontFamily: 'monospace' }}
                    tickLine={false}
                    axisLine={false}
                    tickFormatter={(v) => formatAxisMoney(Number(v), displayCurrency, liveUsdInrRate)}
                    width={64}
                  />
                  <ReferenceLine y={0} stroke="#475569" strokeDasharray="4 4" />
                  <Tooltip
                    cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                    content={({ active, payload }) => {
                      if (!active || !payload || payload.length === 0) return null;
                      const row = payload[0]?.payload as PeriodBucket | undefined;
                      if (!row) return null;
                      return (
                        <div className="rounded-lg bg-[#060B14]/95 border border-slate-700 px-3 py-2.5 text-xs font-mono tabular-nums shadow-xl space-y-1">
                          <div className="font-semibold text-slate-100 pb-1 border-b border-slate-800">
                            {row.label} · {row.trades} {row.trades === 1 ? 'trade' : 'trades'}
                          </div>
                          <div className="flex items-center justify-between gap-5">
                            <span className="text-slate-400">Period PnL</span>
                            <span className={`font-semibold ${getPnlColorClass(row.netPnlUsd)}`}>
                              {formatMoney(row.netPnlUsd, displayCurrency, liveUsdInrRate)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-5">
                            <span className="text-slate-400">Cumulative</span>
                            <span className="text-cyan-300 font-semibold">
                              {formatMoney(row.cumulativePnlUsd, displayCurrency, liveUsdInrRate)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-5">
                            <span className="text-slate-400">Win Rate</span>
                            <span className="text-slate-200">
                              {row.winRatePct.toFixed(1)}% ({row.wins}W / {row.losses}L)
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-5">
                            <span className="text-slate-400">Fees Paid</span>
                            <span className="text-amber-300">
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
                            ? '#F43F5E'
                            : '#64748B'
                        }
                        fillOpacity={0.85}
                      />
                    ))}
                  </Bar>
                  <Line
                    type="monotone"
                    dataKey="cumulativePnlUsd"
                    stroke="#22D3EE"
                    strokeWidth={2}
                    dot={{ r: 2.5, fill: '#22D3EE', strokeWidth: 0 }}
                    activeDot={{ r: 5, fill: '#22D3EE', stroke: '#060B14', strokeWidth: 2 }}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </section>

          {/* Secondary Charts: Win-Rate Progression + Underwater Drawdown */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Win Rate & Outcome Mix */}
            <section className="rounded-xl bg-[#0B1220] border border-slate-800/90 p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-100">
                    {granularityLabel} Win Rate & Trade Outcomes
                  </h2>
                  <p className="text-xs text-slate-400">
                    Stacked Wins, Losses, Breakevens with period Win Rate (%)
                  </p>
                </div>
                <span className="text-xs font-mono tabular-nums text-amber-300">
                  Avg {summary.winRatePct.toFixed(1)}%
                </span>
              </div>

              <div className="w-full h-[230px]">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={periodSeries} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                    <XAxis
                      dataKey="label"
                      stroke="#64748B"
                      tick={{ fill: '#94A3B8', fontSize: 10.5, fontFamily: 'monospace' }}
                      tickLine={false}
                      axisLine={{ stroke: '#1E293B' }}
                    />
                    <YAxis
                      yAxisId="counts"
                      stroke="#64748B"
                      allowDecimals={false}
                      tick={{ fill: '#94A3B8', fontSize: 10.5, fontFamily: 'monospace' }}
                      tickLine={false}
                      axisLine={false}
                      width={36}
                    />
                    <YAxis
                      yAxisId="pct"
                      orientation="right"
                      domain={[0, 100]}
                      stroke="#64748B"
                      tick={{ fill: '#F59E0B', fontSize: 10.5, fontFamily: 'monospace' }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v) => `${v}%`}
                      width={42}
                    />
                    <ReferenceLine yAxisId="pct" y={50} stroke="#334155" strokeDasharray="3 3" />
                    <Tooltip
                      cursor={{ fill: 'rgba(148, 163, 184, 0.08)' }}
                      content={({ active, payload }) => {
                        if (!active || !payload || payload.length === 0) return null;
                        const row = payload[0]?.payload as PeriodBucket | undefined;
                        if (!row) return null;
                        return (
                          <div className="rounded-lg bg-[#060B14]/95 border border-slate-700 px-3 py-2 text-xs font-mono tabular-nums shadow-xl space-y-1">
                            <div className="font-semibold text-slate-100 pb-1 border-b border-slate-800">
                              {row.label}
                            </div>
                            <div className="flex justify-between gap-4">
                              <span className="text-emerald-400">Wins</span>
                              <span className="text-slate-100">{row.wins}</span>
                            </div>
                            <div className="flex justify-between gap-4">
                              <span className="text-rose-400">Losses</span>
                              <span className="text-slate-100">{row.losses}</span>
                            </div>
                            <div className="flex justify-between gap-4">
                              <span className="text-slate-400">Breakeven</span>
                              <span className="text-slate-200">{row.breakevens}</span>
                            </div>
                            <div className="flex justify-between gap-4 pt-1 border-t border-slate-800">
                              <span className="text-amber-300">Win Rate</span>
                              <span className="text-amber-200 font-semibold">{row.winRatePct.toFixed(1)}%</span>
                            </div>
                          </div>
                        );
                      }}
                    />
                    <Bar yAxisId="counts" dataKey="wins" stackId="a" fill="#10B981" maxBarSize={24} />
                    <Bar yAxisId="counts" dataKey="losses" stackId="a" fill="#F43F5E" maxBarSize={24} />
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
            <section className="rounded-xl bg-[#0B1220] border border-slate-800/90 p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-100">
                    Peak-to-Trough Drawdown
                  </h2>
                  <p className="text-xs text-slate-400">
                    Realized underwater drawdown curve across {granularityLabel.toLowerCase()} closures
                  </p>
                </div>
                <span className="text-xs font-mono tabular-nums text-rose-400">
                  Max -{summary.maxDrawdownPct.toFixed(2)}%
                </span>
              </div>

              <div className="w-full h-[230px]">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={periodSeries} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
                    <defs>
                      <linearGradient id="perfDashDrawdownFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#F43F5E" stopOpacity={0.35} />
                        <stop offset="95%" stopColor="#F43F5E" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" vertical={false} />
                    <XAxis
                      dataKey="label"
                      stroke="#64748B"
                      tick={{ fill: '#94A3B8', fontSize: 10.5, fontFamily: 'monospace' }}
                      tickLine={false}
                      axisLine={{ stroke: '#1E293B' }}
                    />
                    <YAxis
                      stroke="#64748B"
                      tick={{ fill: '#94A3B8', fontSize: 10.5, fontFamily: 'monospace' }}
                      tickLine={false}
                      axisLine={false}
                      tickFormatter={(v) => formatAxisMoney(Number(v), displayCurrency, liveUsdInrRate)}
                      width={60}
                    />
                    <ReferenceLine y={0} stroke="#475569" />
                    <Tooltip
                      content={({ active, payload }) => {
                        if (!active || !payload || payload.length === 0) return null;
                        const row = payload[0]?.payload as PeriodBucket | undefined;
                        if (!row) return null;
                        return (
                          <div className="rounded-lg bg-[#060B14]/95 border border-slate-700 px-3 py-2 text-xs font-mono tabular-nums shadow-xl space-y-1">
                            <div className="font-semibold text-slate-100 pb-1 border-b border-slate-800">
                              {row.label}
                            </div>
                            <div className="flex justify-between gap-4">
                              <span className="text-slate-400">Drawdown</span>
                              <span className="text-rose-400 font-semibold">
                                {formatMoney(row.drawdownUsd, displayCurrency, liveUsdInrRate)}
                              </span>
                            </div>
                            <div className="flex justify-between gap-4">
                              <span className="text-slate-400">Depth %</span>
                              <span className="text-rose-300">{row.drawdownPct.toFixed(2)}%</span>
                            </div>
                          </div>
                        );
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="drawdownUsd"
                      stroke="#F43F5E"
                      strokeWidth={2}
                      fill="url(#perfDashDrawdownFill)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </section>
          </div>

          {/* Bottom Split: Risk-Adjusted Summary + Period/Symbol Performance Table */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
            {/* Risk-Adjusted Return Summary */}
            <section className="xl:col-span-5 rounded-xl bg-[#0B1220] border border-slate-800/90 p-4 sm:p-5 flex flex-col justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  Risk-Adjusted Return Summary
                </h2>
                <p className="text-xs text-slate-400 mt-0.5 mb-3">
                  Computed from {summary.totalClosed} closed trades across {periodSeries.length} {granularityLabel.toLowerCase()} periods
                </p>

                <dl className="divide-y divide-slate-800/70 text-xs font-mono tabular-nums">
                  {[
                    {
                      label: `Annualized Sharpe (${granularityLabel})`,
                      value: formatRatio(summary.sharpeRatio),
                      tone: summary.sharpeRatio !== null && summary.sharpeRatio > 1 ? 'text-emerald-400' : 'text-slate-100',
                    },
                    {
                      label: `Annualized Sortino (${granularityLabel})`,
                      value: formatRatio(summary.sortinoRatio),
                      tone: summary.sortinoRatio !== null && summary.sortinoRatio > 1.5 ? 'text-emerald-400' : 'text-slate-100',
                    },
                    {
                      label: 'Calmar Ratio',
                      value: formatRatio(summary.calmarRatio),
                      tone: 'text-slate-100',
                    },
                    {
                      label: 'Profit Factor',
                      value: formatRatio(summary.profitFactor),
                      tone: summary.profitFactor >= 1.5 ? 'text-emerald-400' : summary.profitFactor < 1 ? 'text-rose-400' : 'text-slate-100',
                    },
                    {
                      label: 'Payoff Ratio (Avg Win / Avg Loss)',
                      value: formatRatio(summary.payoffRatio, 'x'),
                      tone: 'text-slate-100',
                    },
                    {
                      label: 'Recovery Factor',
                      value: formatRatio(summary.recoveryFactor),
                      tone: 'text-slate-100',
                    },
                    {
                      label: 'Average Winning Trade',
                      value: formatMoney(summary.avgWinUsd, displayCurrency, liveUsdInrRate),
                      tone: 'text-emerald-400',
                    },
                    {
                      label: 'Average Losing Trade',
                      value: summary.avgLossUsd > 0 ? `-${formatMoney(summary.avgLossUsd, displayCurrency, liveUsdInrRate, false)}` : formatMoney(0, displayCurrency, liveUsdInrRate, false),
                      tone: summary.avgLossUsd > 0 ? 'text-rose-400' : 'text-slate-400',
                    },
                    {
                      label: 'Best / Worst Closed Trade',
                      value: `${formatMoney(summary.bestTradeUsd, displayCurrency, liveUsdInrRate)} / ${formatMoney(summary.worstTradeUsd, displayCurrency, liveUsdInrRate)}`,
                      tone: 'text-slate-200',
                    },
                    {
                      label: `Best / Worst ${granularityLabel.slice(0, -2) || granularityLabel}`,
                      value:
                        summary.bestPeriod && summary.worstPeriod
                          ? `${summary.bestPeriod.label} (${formatMoney(summary.bestPeriod.netPnlUsd, displayCurrency, liveUsdInrRate)}) · ${summary.worstPeriod.label} (${formatMoney(summary.worstPeriod.netPnlUsd, displayCurrency, liveUsdInrRate)})`
                          : '—',
                      tone: 'text-slate-200',
                    },
                    {
                      label: 'Longest Win / Loss Streak',
                      value: `${summary.maxWinStreak}W / ${summary.maxLossStreak}L`,
                      tone: 'text-slate-200',
                    },
                  ].map((item) => (
                    <div key={item.label} className="py-2 flex items-center justify-between gap-3">
                      <dt className="text-slate-400 font-sans">{item.label}</dt>
                      <dd className={`font-semibold text-right ${item.tone}`}>{item.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </section>

            {/* Period / Instrument Breakdown Table with Click-to-Expand Trade History */}
            <section className="xl:col-span-7 rounded-xl bg-[#0B1220] border border-slate-800/90 p-4 sm:p-5 flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800/80">
                <div>
                  <h2 className="text-sm font-semibold text-slate-100">
                    {breakdownTab === 'PERIOD'
                      ? `${granularityLabel} Performance Ledger`
                      : breakdownTab === 'SYMBOL'
                      ? 'Instrument Performance Breakdown'
                      : 'Closed Trade Ledger (Click row to inspect)'}
                  </h2>
                  <p className="text-xs text-slate-400">
                    Click any trade row below to inspect detailed entry, exit, fees &amp; strategy metadata
                  </p>
                </div>

                <div className="inline-flex items-center p-0.5 rounded-lg bg-[#060B14] border border-slate-800">
                  <button
                    type="button"
                    onClick={() => setBreakdownTab('PERIOD')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      breakdownTab === 'PERIOD'
                        ? 'bg-slate-800 text-slate-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    By {granularityLabel}
                  </button>
                  <button
                    type="button"
                    onClick={() => setBreakdownTab('SYMBOL')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      breakdownTab === 'SYMBOL'
                        ? 'bg-slate-800 text-slate-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    By Instrument
                  </button>
                  <button
                    type="button"
                    onClick={() => setBreakdownTab('PERIOD' as any)}
                    className="px-2.5 py-1 text-xs font-medium rounded-md text-cyan-300 hover:bg-cyan-500/20 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    title="Inspect individual closed trades"
                    onClickCapture={() => setBreakdownTab('PERIOD' as any)}
                  >
                    All Fills ({closedTrades.length})
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto mt-2 flex-1 max-h-[380px] overflow-y-auto">
                <table className="w-full text-left border-collapse text-xs font-mono tabular-nums">
                  <thead>
                    <tr className="sticky top-0 bg-[#0B1220] z-10 border-b border-slate-800 text-[11px] font-sans text-slate-400">
                      <th className="py-2 pr-3 font-medium">Time / Instrument</th>
                      <th className="py-2 px-2 text-center font-medium">Side</th>
                      <th className="py-2 px-2.5 text-right font-medium">Entry / Exit</th>
                      <th className="py-2 px-2.5 text-right font-medium">Size / Fees</th>
                      <th className="py-2 pl-2.5 text-right font-medium">Net PnL</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {breakdownTab === 'PERIOD' && closedTrades.length > 0 ? (
                      [...closedTrades].reverse().map((item, idx) => {
                        const tr = item.trade;
                        const sideStr = String(tr.side || (Number(tr.realisedPnl || 0) >= 0 ? 'LONG' : 'SHORT')).toUpperCase();
                        const isLong = sideStr.includes('BUY') || sideStr.includes('LONG');
                        const entryPx = Number(tr.entryPrice || 0);
                        const exitPx = Number(tr.exitPrice || 0);
                        const badge = resolveTradeOutcomeStatusBadge(tr);

                        return (
                          <tr
                            key={`trade-row-${tr.fillId || tr.orderId || tr.id || idx}`}
                            onClick={() => setSelectedTradeItem(tr)}
                            className="hover:bg-cyan-950/20 transition-colors cursor-pointer group"
                            title="Click to view detailed trade metadata, entry/exit prices, fees, and strategy tags"
                          >
                            <td className="py-2.5 pr-3 whitespace-nowrap">
                              <div className="font-semibold text-slate-100 group-hover:text-cyan-300 transition-colors">
                                {tr.symbol || 'PERP'}
                              </div>
                              <div className="text-[10px] text-slate-400">
                                {new Date(Number(tr.closedAt || tr.openedAt || Date.now())).toLocaleString('en-IN', {
                                  month: 'short',
                                  day: '2-digit',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                  hour12: false,
                                })}
                              </div>
                            </td>
                            <td className="py-2 px-2 text-center whitespace-nowrap">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                  isLong
                                    ? 'bg-emerald-950 text-emerald-300 border border-emerald-800/60'
                                    : 'bg-rose-950 text-rose-300 border border-rose-800/60'
                                }`}
                              >
                                {isLong ? 'LONG' : 'SHORT'}
                              </span>
                            </td>
                            <td className="py-2 px-2.5 text-right whitespace-nowrap">
                              <div className="text-slate-200">
                                {entryPx > 0 ? `$${entryPx.toLocaleString()}` : '—'} → {exitPx > 0 ? `$${exitPx.toLocaleString()}` : '—'}
                              </div>
                              <div className="text-[10px] text-slate-400">
                                {badge.label}
                              </div>
                            </td>
                            <td className="py-2 px-2.5 text-right whitespace-nowrap">
                              <div className="text-slate-300">{tr.size || 1}x</div>
                              <div className="text-[10px] text-amber-300/90">
                                Fee ${item.feeUsd.toFixed(2)}
                              </div>
                            </td>
                            <td className={`py-2.5 pl-2.5 text-right font-semibold whitespace-nowrap ${getPnlColorClass(item.netPnlUsd)}`}>
                              {formatMoney(item.netPnlUsd, displayCurrency, liveUsdInrRate)}
                            </td>
                          </tr>
                        );
                      })
                    ) : breakdownTab === 'SYMBOL' ? (
                      symbolBreakdown.map((row) => (
                        <tr key={row.symbol} className="hover:bg-slate-900/50 transition-colors">
                          <td className="py-2.5 pr-3 font-semibold text-slate-100 whitespace-nowrap">
                            {row.symbol}
                          </td>
                          <td className="py-2.5 px-2.5 text-right text-slate-300">
                            {row.trades} <span className="text-slate-500">({row.wins}W/{row.losses}L)</span>
                          </td>
                          <td className="py-2.5 px-2.5 text-right text-slate-200">
                            {row.winRatePct.toFixed(1)}%
                          </td>
                          <td className="py-2.5 px-2.5 text-right text-emerald-400">
                            {formatMoney(row.grossProfitUsd, displayCurrency, liveUsdInrRate)}
                          </td>
                          <td className="py-2.5 px-2.5 text-right text-rose-400">
                            {formatMoney(row.grossLossUsd, displayCurrency, liveUsdInrRate)}
                          </td>
                          <td className="py-2.5 px-2.5 text-right text-slate-300">
                            {formatRatio(row.profitFactor)}
                          </td>
                          <td className={`py-2.5 pl-2.5 text-right font-semibold whitespace-nowrap ${getPnlColorClass(row.netPnlUsd)}`}>
                            {formatMoney(row.netPnlUsd, displayCurrency, liveUsdInrRate)}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-slate-500">
                          No closed trades found.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </>
      )}

      {/* Click-to-Expand Trade Detail Modal */}
      {selectedTradeItem && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Trade Inspection Modal"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-fadeIn"
          onClick={() => setSelectedTradeItem(null)}
        >
          <div
            className="w-full max-w-lg rounded-2xl bg-[#080D1A] border border-cyan-500/40 shadow-2xl p-5 space-y-4 font-sans text-left text-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 rounded bg-cyan-500/25 border border-cyan-400/50 text-cyan-200 font-mono font-bold text-xs">
                  {selectedTradeItem.symbol || 'PERP'}
                </span>
                <h3 className="text-base font-semibold text-white">Trade Metadata Inspection</h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTradeItem(null)}
                className="w-7 h-7 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white flex items-center justify-center text-sm transition"
              >
                ✕
              </button>
            </div>

            {(() => {
              const tr = selectedTradeItem;
              const rawPnl = Number(tr.realisedPnl || 0);
              const fee = Math.abs(Number(tr.commission || 0));
              const netPnl = tr.source === 'DELTA_FILL' && fee > 0 ? rawPnl - fee : rawPnl;
              const badge = resolveTradeOutcomeStatusBadge(tr);
              const entry = Number(tr.entryPrice || 0);
              const exit = Number(tr.exitPrice || 0);
              const qty = Number(tr.size || 1);

              return (
                <div className="space-y-3 font-mono text-xs tabular-nums">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="p-2.5 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1">
                      <div className="text-[10px] text-slate-400 uppercase font-sans">Net Realized PnL</div>
                      <div className={`text-lg font-bold ${getPnlColorClass(netPnl)}`}>
                        {formatMoney(netPnl, displayCurrency, liveUsdInrRate)}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        Gross: ${rawPnl.toFixed(2)} · Fee: ${fee.toFixed(2)}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1">
                      <div className="text-[10px] text-slate-400 uppercase font-sans">Outcome &amp; Status</div>
                      <div className="pt-0.5">
                        <span className={`px-2 py-1 rounded border text-[11px] font-bold ${badge.badgeClass}`}>
                          {badge.label}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-500">
                        Source: {tr.source || 'LEDGER'}
                      </div>
                    </div>
                  </div>

                  <div className="p-3 rounded-xl bg-slate-900/80 border border-slate-800/90 space-y-2">
                    <div className="text-[11px] font-bold text-cyan-300 font-sans uppercase tracking-wider pb-1 border-b border-slate-800">
                      Execution Geometry &amp; Identifiers
                    </div>
                    <div className="grid grid-cols-2 gap-y-1.5 gap-x-4 text-[11px]">
                      <div className="flex justify-between">
                        <span className="text-slate-400">Entry Price:</span>
                        <span className="text-slate-100 font-bold">{entry > 0 ? `$${entry.toLocaleString()}` : '—'}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Exit Price:</span>
                        <span className="text-slate-100 font-bold">{exit > 0 ? `$${exit.toLocaleString()}` : '—'}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Contract Qty:</span>
                        <span className="text-slate-200">{qty}x</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Side / Type:</span>
                        <span className="text-slate-200">{String(tr.side || 'LONG').toUpperCase()}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Fill ID:</span>
                        <span className="text-cyan-400">{tr.fillId || tr.orderId || tr.id || '—'}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Timestamp:</span>
                        <span className="text-slate-300">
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
                    <div className="p-2.5 rounded-xl bg-slate-900/80 border border-slate-800 space-y-1">
                      <div className="text-[10px] text-slate-400 uppercase font-sans">Strategy &amp; Reason Tag</div>
                      <div className="text-[11px] text-amber-200 font-mono break-words">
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
                className="px-4 py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white font-semibold text-xs transition cursor-pointer shadow-md shadow-cyan-500/20"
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

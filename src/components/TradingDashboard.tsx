import React, { useState, useMemo } from 'react';
import { PortfolioData, Position, ClosedTrade, TradingMode } from '../types';
import {
  TrendingUp,
  TrendingDown,
  DollarSign,
  PieChart,
  ShieldCheck,
  AlertTriangle,
  Key,
  Activity,
  BarChart2,
  Layers,
  ArrowUpRight,
  ArrowDownRight,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ReferenceLine,
} from 'recharts';
import { DailyPnlChartD3 } from './DailyPnlChartD3';
import { PnlHeatmapD3 } from './PnlHeatmapD3';
import { usePortfolio } from '../context/PortfolioContext';
import { useCapitalAllocation } from '../context/CapitalAllocationContext';
import { CollapsibleTierPanel } from './CollapsibleTierPanel';
import {
  getPnlTextClass,
  getPnlSubTextClass,
  getPnlHexColor,
  formatPnlSignPrefix,
} from '../utils/formatters';

interface TradingDashboardProps {
  portfolio: PortfolioData;
  positions: Position[];
  history: ClosedTrade[];
  currencyPrefix: string;
  exchangeRate: number;
  onNavigateToPositions: () => void;
  onNavigateToStrategy: () => void;
  onNavigateToAi: () => void;
  tradingMode?: TradingMode;
  isLiveApiAuthenticated?: boolean;
  onOpenSettings?: () => void;
}

type AnalyticsViewMode = 'BOTH' | 'HEATMAP' | 'CURVE';

const ZERO_LIVE_PORTFOLIO: PortfolioData = {
  totalEquity: 0.0,
  availableBalance: 0.0,
  marginUsed: 0.0,
  initialCapital: 0.0,
  dailyPnl: 0.0,
  dailyPnlPercent: 0.0,
  realisedPnlTotal: 0.0,
  unrealisedPnlTotal: 0.0,
  tradesToday: 0,
  winRate: 0.0,
};

export interface IntradayTradeSparklinePoint {
  index: number;
  tradeNumber: number;
  label: string;
  symbol: string;
  side: string;
  tradePnlRawUsd: number;
  tradePnl: number;
  cumulativePnlRawUsd: number;
  cumulativePnl: number;
  isWin: boolean;
  reason: string;
  closedAt: number;
  formattedTime: string;
}

const CustomIntradaySparklineTooltip: React.FC<{
  active?: boolean;
  payload?: any[];
  currencyPrefix: string;
}> = ({ active, payload, currencyPrefix }) => {
  if (!active || !payload || !payload.length) return null;
  const data: IntradayTradeSparklinePoint = payload[0].payload;
  if (!data || data.tradeNumber === 0) {
    return (
      <div className="bg-[#141E30] border border-[#23324B] rounded-md p-2.5 text-xs shadow-none text-[#E2E8F0] font-mono-numbers">
        <div className="text-[10px] text-[#94A3B8] font-semibold uppercase">10-Trade Baseline</div>
        <div className="text-[#E2E8F0] text-xs mt-0.5">Start of Progression Window (0.00)</div>
      </div>
    );
  }

  return (
    <div className="bg-[#141E30] border border-[#23324B] rounded-lg p-3 text-xs shadow-none text-[#E2E8F0] font-mono-numbers z-50 min-w-[210px]">
      <div className="flex items-center justify-between pb-1.5 border-b border-[#23324B]">
        <span className="font-bold text-[#38BDF8] text-[11px] flex items-center gap-1.5">
          <span
            className={`w-2 h-2 rounded-full ${
              data.tradePnl > 0
                ? 'bg-[#10B981]'
                : data.tradePnl < 0
                ? 'bg-[#F87171]'
                : 'bg-[#94A3B8]'
            }`}
          />
          Trade #{data.tradeNumber} · {data.symbol}
        </span>
        <span
          className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${
            data.side === 'LONG'
              ? 'bg-[#0E1626] text-[#10B981] border border-[#23324B]'
              : 'bg-[#0E1626] text-[#F87171] border border-[#23324B]'
          }`}
        >
          {data.side}
        </span>
      </div>

      <div className="space-y-1.5 pt-2">
        <div className="flex items-center justify-between">
          <span className="text-[#94A3B8] text-[10px] uppercase">Trade Realized PnL:</span>
          <span className={`font-bold text-xs ${getPnlTextClass(data.tradePnl)}`}>
            {formatPnlSignPrefix(data.tradePnl)}
            {currencyPrefix}
            {Math.abs(data.tradePnl).toFixed(2)}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[#94A3B8] text-[10px] uppercase">Cumulative 10-T PnL:</span>
          <span className={`font-extrabold text-xs ${getPnlTextClass(data.cumulativePnl)}`}>
            {formatPnlSignPrefix(data.cumulativePnl)}
            {currencyPrefix}
            {Math.abs(data.cumulativePnl).toFixed(2)}
          </span>
        </div>
        <div className="flex items-center justify-between text-[10px] text-[#94A3B8] pt-1 border-t border-[#23324B]">
          <span className="truncate max-w-[125px]" title={data.reason}>
            {data.reason}
          </span>
          <span className="text-[#94A3B8] shrink-0">{data.formattedTime}</span>
        </div>
      </div>
    </div>
  );
};

const PnlSparkline: React.FC<{ data: number[]; color?: string; fillId?: string; height?: number; }> = ({ data, color = '#10B981' }) => {
  if (data.length === 0) return null;
  const chartData = data.map((val, index) => ({ index, val }));
  return (
    <div className="w-full h-8 overflow-hidden">
      <ResponsiveContainer width="100%" height={32} minWidth={1} minHeight={1} initialDimension={{ width: 280, height: 32 }}>
        <LineChart data={chartData}>
          <Line
            type="monotone"
            dataKey="val"
            stroke={color}
            strokeWidth={2}
            dot={false}
            isAnimationActive={false}
          />
          <YAxis domain={['auto', 'auto']} hide />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
};

export const TradingDashboard: React.FC<TradingDashboardProps> = ({
  portfolio,
  positions,
  history,
  currencyPrefix,
  exchangeRate,
  onNavigateToPositions,
  onNavigateToStrategy,
  onNavigateToAi,
  tradingMode = 'PAPER',
  isLiveApiAuthenticated = false,
  onOpenSettings,
}) => {
  const [analyticsView, setAnalyticsView] = useState<AnalyticsViewMode>('BOTH');
  const portfolioTelemetry = usePortfolio();

  const isLiveMode = tradingMode === 'LIVE';
  const isLiveUnverified = isLiveMode && !isLiveApiAuthenticated;

  // Real-time telemetry synchronized with PortfolioContext
  // In INR mode, use the INR computed totals directly; in USD mode, use the USD computed totals
  const isCurrencyInr = currencyPrefix === '₹';
  const effectiveUnrealizedPnl = isLiveUnverified
    ? 0
    : isCurrencyInr
    ? portfolioTelemetry.totalPortfolioUnrealizedPnlInr
    : portfolioTelemetry.totalPortfolioUnrealizedPnlUsd;

  const effectiveRealizedPnl = isLiveUnverified
    ? 0
    : isCurrencyInr
    ? portfolioTelemetry.totalPortfolioRealizedPnlInr
    : portfolioTelemetry.totalPortfolioRealizedPnlUsd;

  const effectiveNetPnl = isLiveUnverified
    ? 0
    : isCurrencyInr
    ? portfolioTelemetry.totalPortfolioNetPnlInr
    : portfolioTelemetry.totalPortfolioNetPnlUsd;

  // Include Sniper scalp & Options payoffs in effective total equity & daily PnL
  const liveScalpAndOptionsNetUsd = isLiveUnverified
    ? 0
    : portfolioTelemetry.sniperUnrealizedPnlUsd +
      portfolioTelemetry.sniperRealizedPnlUsd +
      portfolioTelemetry.optionsUnrealizedPnlUsd +
      portfolioTelemetry.optionsRealizedPnlUsd;

  const effectiveDailyPnlUsd = isLiveUnverified
    ? 0
    : +((portfolio?.dailyPnl || 0) + liveScalpAndOptionsNetUsd).toFixed(2);

  const effectiveDailyPnl = isCurrencyInr
    ? +(effectiveDailyPnlUsd * portfolioTelemetry.usdInrRate).toFixed(2)
    : effectiveDailyPnlUsd;

  // Strict Paper Demo vs Live India isolation & API key enforcement
  const effectivePortfolio: PortfolioData = isLiveUnverified ? ZERO_LIVE_PORTFOLIO : portfolio;
  const effectivePositions: Position[] = isLiveUnverified
    ? []
    : isLiveMode
    ? positions.filter((p) => p.mode === 'LIVE')
    : positions.filter((p) => p.mode !== 'LIVE');
  const effectiveHistory: ClosedTrade[] = isLiveUnverified
    ? []
    : isLiveMode
    ? history.filter((h) => h.mode === 'LIVE')
    : history.filter((h) => h.mode !== 'LIVE');

  const ledgerWinRate = useMemo(() => {
    if (isLiveUnverified || effectiveHistory.length === 0) return 0;
    const wins = effectiveHistory.filter((t) => (t.realisedPnl || 0) >= 0).length;
    return +((wins / effectiveHistory.length) * 100).toFixed(1);
  }, [isLiveUnverified, effectiveHistory]);

  const effectiveOpenPositionValueUsd = useMemo(() => {
    if (isLiveUnverified || effectivePositions.length === 0) return 0;
    return +effectivePositions
      .reduce(
        (acc, p) =>
          acc +
          (Number.isFinite(p.notionalUsd) && (p.notionalUsd || 0) > 0
            ? (p.notionalUsd as number)
            : Math.abs((p.size || 0) * (p.markPrice || p.entryPrice || 0))),
        0
      )
      .toFixed(2);
  }, [isLiveUnverified, effectivePositions]);

  const marginUsagePct = effectivePortfolio.totalEquity > 0
    ? +((effectivePortfolio.marginUsed / effectivePortfolio.totalEquity) * 100).toFixed(1)
    : 0;

  // 10 most recent closed trades ordered chronologically (oldest -> newest) for progression
  const last10ClosedTrades = useMemo(() => {
    if (!effectiveHistory || effectiveHistory.length === 0) return [];
    const sorted = [...effectiveHistory].sort((a, b) => a.closedAt - b.closedAt);
    return sorted.slice(-10);
  }, [effectiveHistory]);

  const intradaySparklineData = useMemo<IntradayTradeSparklinePoint[]>(() => {
    if (last10ClosedTrades.length === 0) {
      return [
        {
          index: 0,
          tradeNumber: 0,
          label: 'T0',
          symbol: 'BTCUSDT',
          side: 'LONG',
          tradePnlRawUsd: 0,
          tradePnl: 0,
          cumulativePnlRawUsd: 0,
          cumulativePnl: 0,
          isWin: true,
          reason: 'Initial Baseline',
          closedAt: Date.now(),
          formattedTime: '00:00',
        },
      ];
    }

    let runningSumUsd = 0;
    const points: IntradayTradeSparklinePoint[] = [
      {
        index: 0,
        tradeNumber: 0,
        label: 'T0',
        symbol: last10ClosedTrades[0].symbol,
        side: last10ClosedTrades[0].side,
        tradePnlRawUsd: 0,
        tradePnl: 0,
        cumulativePnlRawUsd: 0,
        cumulativePnl: 0,
        isWin: true,
        reason: 'Window Baseline',
        closedAt: last10ClosedTrades[0].openedAt || (last10ClosedTrades[0].closedAt - 60000),
        formattedTime: new Date(last10ClosedTrades[0].openedAt || last10ClosedTrades[0].closedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ];

    last10ClosedTrades.forEach((trade, idx) => {
      runningSumUsd += trade.realisedPnl;
      const runningSumInCurrency = runningSumUsd * exchangeRate;
      const tradePnlInCurrency = trade.realisedPnl * exchangeRate;
      const timeStr = new Date(trade.closedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

      points.push({
        index: idx + 1,
        tradeNumber: idx + 1,
        label: `T${idx + 1}`,
        symbol: trade.symbol,
        side: trade.side,
        tradePnlRawUsd: trade.realisedPnl,
        tradePnl: +tradePnlInCurrency.toFixed(2),
        cumulativePnlRawUsd: +runningSumUsd.toFixed(2),
        cumulativePnl: +runningSumInCurrency.toFixed(2),
        isWin: trade.realisedPnl >= 0,
        reason: trade.reason || 'Closed Trade',
        closedAt: trade.closedAt,
        formattedTime: timeStr,
      });
    });

    return points;
  }, [last10ClosedTrades, exchangeRate]);

  const last10Metrics = useMemo(() => {
    if (last10ClosedTrades.length === 0) {
      return {
        netPnlUsd: 0,
        netPnl: 0,
        wins: 0,
        losses: 0,
        total: 0,
        winRate: 0,
        peakCumulativePnl: 0,
        maxDrawdownPnl: 0,
        avgTradePnl: 0,
      };
    }

    let wins = 0;
    let losses = 0;
    let running = 0;
    let peak = 0;
    let maxDd = 0;

    last10ClosedTrades.forEach((t) => {
      if (t.realisedPnl >= 0) wins++;
      else losses++;
      running += t.realisedPnl;
      if (running > peak) peak = running;
      const dd = peak - running;
      if (dd > maxDd) maxDd = dd;
    });

    const netPnlUsd = running;
    const netPnl = running * exchangeRate;
    const total = last10ClosedTrades.length;
    const winRate = total > 0 ? (wins / total) * 100 : 0;
    const avgTradePnl = total > 0 ? netPnl / total : 0;

    return {
      netPnlUsd,
      netPnl,
      wins,
      losses,
      total,
      winRate,
      peakCumulativePnl: peak * exchangeRate,
      maxDrawdownPnl: maxDd * exchangeRate,
      avgTradePnl,
    };
  }, [last10ClosedTrades, exchangeRate]);

  return (
    <div className="flex flex-col gap-4 min-w-0 max-w-full">
      {/* Live Mode Unverified API Keys Warning Banner above KPI Strip */}
      {isLiveUnverified && (
        <div
          className="order-[5] bg-[#0E1626] border border-[#23324B] rounded-md px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[#F59E0B] font-mono-numbers"
          title="API Keys Required · Balances Inactive"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#F59E0B] shrink-0" />
            <span className="font-bold text-[#F59E0B]">API Keys Required · Balances Inactive</span>
            <span className="hidden sm:inline text-[#F59E0B]/85">
              — Connect Delta Exchange API Keys in Settings to trade live. Paper Demo state is strictly isolated.
            </span>
          </div>
          {onOpenSettings && (
            <button
              onClick={onOpenSettings}
              className="px-2.5 py-1 bg-[#F59E0B] hover:bg-[#FBBF24] text-[#0A101D] font-bold rounded text-[11px] flex items-center gap-1.5 transition cursor-pointer"
            >
              <Key className="w-3 h-3" />
              <span>Connect Delta Exchange API Keys in Settings to trade live</span>
            </button>
          )}
        </div>
      )}

      {/* TIER 1A: KPI Summary Grid - 4-Column Live Cards */}
      <div className="order-[10] grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {/* Card 1: Total Portfolio Equity */}
        <div
          className={`panel-delta panel-delta-body trading-card flex flex-col justify-between ${
            isLiveUnverified ? 'border-[#23324B]' : ''
          }`}
          title={isLiveUnverified ? 'API Keys Required · Balances Inactive' : 'Total Equity / Portfolio Value'}
        >
          <div>
            <div className="flex items-center justify-between pb-1">
              <span className="text-xs font-bold uppercase tracking-wider text-[#E2E8F0]">
                Total Equity
              </span>
              <span className={`badge-delta font-mono tabular-nums ${
                isLiveUnverified ? 'badge-delta-paper' : 'badge-delta-live'
              }`}>
                {isLiveUnverified ? 'INACTIVE' : '+14.2%'}
              </span>
            </div>

            <div className="text-2xl font-extrabold font-mono text-[#E2E8F0] tracking-tight mt-1 tabular-nums">
              {currencyPrefix}{(effectivePortfolio.totalEquity * exchangeRate).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
          </div>

          {/* Mini Sparkline Curve */}
          <PnlSparkline
            color="#38BDF8"
            fillId="equitySparklineGrad"
            data={[78, 81, 79, 85, 83, 89, 87, 94, 91, 98]}
          />

          <div className="flex items-center justify-between text-[11px] font-mono text-[#94A3B8] pt-2 border-t border-[#23324B] mt-1 tabular-nums">
            <span>Avail: <strong className="text-[#E2E8F0] font-semibold">{currencyPrefix}{(effectivePortfolio.availableBalance * exchangeRate).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })}</strong></span>
            <span className="text-[#64748B]">·</span>
            <span>Used: <strong className="text-[#38BDF8] font-semibold">{marginUsagePct}%</strong></span>
          </div>
        </div>

        {/* Card 2: Open Positions & Fills */}
        <div
          className={`panel-delta panel-delta-body trading-card flex flex-col justify-between ${
            isLiveUnverified ? 'border-[#23324B]' : ''
          }`}
          title={isLiveUnverified ? 'API Keys Required · Balances Inactive' : 'Active Open Positions & Orders'}
        >
          <div>
            <div className="flex items-center justify-between pb-1">
              <span className="text-xs font-bold uppercase tracking-wider text-[#E2E8F0]">
                Active Exposure
              </span>
              <span className={`badge-delta font-mono tabular-nums ${
                isLiveUnverified
                  ? 'badge-delta-paper'
                  : effectivePositions.length > 0
                  ? 'badge-delta-armed'
                  : 'badge-delta-standby'
              }`}>
                {isLiveUnverified ? 'INACTIVE' : effectivePositions.length > 0 ? `${effectivePositions.length} ACTIVE` : 'IDLE'}
              </span>
            </div>

            <div className="text-2xl font-extrabold font-mono text-[#38BDF8] tracking-tight mt-1 tabular-nums">
              {effectivePositions.length > 0
                ? `${currencyPrefix}${(effectiveOpenPositionValueUsd * exchangeRate).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                : `0 fills`}
            </div>
          </div>

          {/* Mini Sparkline Curve */}
          <PnlSparkline
            color="#38BDF8"
            fillId="exposureSparklineGrad"
            data={[20, 25, 22, 30, 28, 35, 30, 42, 38, 45]}
          />

          <div className="flex items-center justify-between text-[11px] font-mono text-[#94A3B8] pt-2 border-t border-[#23324B] mt-1 tabular-nums">
            <span className="truncate">
              {isLiveUnverified
                ? 'API Keys Required'
                : `Mgn: ${currencyPrefix}${(effectivePortfolio.marginUsed * exchangeRate).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}
            </span>
            <button
              type="button"
              onClick={onNavigateToPositions}
              className="min-h-[44px] px-2 text-[#38BDF8] hover:text-[#7DD3FC] font-bold hover:underline shrink-0 ml-1 cursor-pointer inline-flex items-center justify-center"
            >
              Ledger →
            </button>
          </div>
        </div>

        {/* Card 3: Unrealised P&L */}
        <div
          className={`panel-delta panel-delta-body trading-card flex flex-col justify-between ${
            isLiveUnverified ? 'border-[#23324B]' : ''
          }`}
          title={isLiveUnverified ? 'API Keys Required · Balances Inactive' : 'Unrealised P&L (Global Unified Telemetry)'}
        >
          <div>
            <div className="flex items-center justify-between pb-1">
              <span className="text-xs font-bold uppercase tracking-wider text-[#E2E8F0]">
                Unrealised P&L
              </span>
              <span
                className={`badge-delta font-mono tabular-nums ${
                  isLiveUnverified
                    ? 'badge-delta-paper'
                    : effectiveUnrealizedPnl > 0
                    ? 'badge-delta-live'
                    : effectiveUnrealizedPnl < 0
                    ? 'badge-delta-danger'
                    : 'badge-delta-standby'
                }`}
              >
                {isLiveUnverified
                  ? 'INACTIVE'
                  : effectiveUnrealizedPnl > 0
                  ? '+▲ PROFIT'
                  : effectiveUnrealizedPnl < 0
                  ? '-▼ DEFICIT'
                  : '0.00 FLAT'}
              </span>
            </div>

            <div
              className={`text-2xl font-extrabold font-mono tracking-tight mt-1 tabular-nums transition-colors duration-300 ${
                isLiveUnverified ? 'text-[#94A3B8]' : getPnlTextClass(effectiveUnrealizedPnl)
              }`}
            >
              {!isLiveUnverified && effectiveUnrealizedPnl !== 0 && (effectiveUnrealizedPnl > 0 ? '+ ' : '- ')}
              {currencyPrefix}{Math.abs(effectiveUnrealizedPnl).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
          </div>

          {/* Mini Sparkline Curve */}
          <PnlSparkline
            color={getPnlHexColor(effectiveUnrealizedPnl)}
            fillId="unrealizedSparklineGrad"
            data={
              effectiveUnrealizedPnl > 0
                ? [10, 14, 18, 16, 22, 28, 25, 34, 38, 44]
                : effectiveUnrealizedPnl < 0
                ? [44, 38, 34, 28, 25, 22, 18, 16, 14, 10]
                : [20, 20, 20, 20, 20, 20, 20, 20, 20, 20]
            }
          />

          <div className="flex items-center justify-between text-[11px] font-mono text-[#94A3B8] pt-2 border-t border-[#23324B] mt-1 tabular-nums">
            <span>
              Sniper:{' '}
              <strong className={getPnlTextClass(portfolioTelemetry.sniperUnrealizedPnlUsd)}>
                {formatPnlSignPrefix(portfolioTelemetry.sniperUnrealizedPnlUsd)}
                {currencyPrefix}
                {Math.abs(isCurrencyInr ? portfolioTelemetry.sniperUnrealizedPnlInr : portfolioTelemetry.sniperUnrealizedPnlUsd).toFixed(1)}
              </strong>
            </span>
            <span className="text-[#64748B]">·</span>
            <span>
              Opt:{' '}
              <strong className={getPnlTextClass(portfolioTelemetry.optionsUnrealizedPnlUsd)}>
                {formatPnlSignPrefix(portfolioTelemetry.optionsUnrealizedPnlUsd)}
                {currencyPrefix}
                {Math.abs(isCurrencyInr ? portfolioTelemetry.optionsUnrealizedPnlInr : portfolioTelemetry.optionsUnrealizedPnlUsd).toFixed(1)}
              </strong>
            </span>
          </div>
        </div>

        {/* Card 4: Daily & Realized Performance */}
        {(() => {
          const dailyRoiPct =
            effectiveDailyPnl === 0
              ? 0
              : effectivePortfolio.initialCapital > 0
              ? +((effectiveDailyPnlUsd / effectivePortfolio.initialCapital) * 100).toFixed(2)
              : Number(effectivePortfolio.dailyPnlPercent || 0);
          return (
            <div
              className={`panel-delta panel-delta-body trading-card flex flex-col justify-between ${
                isLiveUnverified ? 'border-[#23324B]' : ''
              }`}
              title={isLiveUnverified ? 'API Keys Required · Balances Inactive' : 'Daily P&L & Net Performance'}
            >
              <div>
                <div className="flex items-center justify-between pb-1">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#E2E8F0]">
                    Daily Performance
                  </span>
                  <span
                    className={`badge-delta font-mono tabular-nums ${
                      isLiveUnverified
                        ? 'badge-delta-paper'
                        : effectiveDailyPnl > 0
                        ? 'badge-delta-live'
                        : effectiveDailyPnl < 0
                        ? 'badge-delta-danger'
                        : 'badge-delta-standby'
                    }`}
                  >
                    {isLiveUnverified
                      ? 'INACTIVE'
                      : `${formatPnlSignPrefix(dailyRoiPct)}${Math.abs(dailyRoiPct).toFixed(1)}% ROI`}
                  </span>
                </div>

                <div
                  className={`text-2xl font-extrabold font-mono tracking-tight mt-1 tabular-nums transition-colors duration-300 ${
                    isLiveUnverified ? 'text-[#94A3B8]' : getPnlTextClass(effectiveDailyPnl)
                  }`}
                >
                  {!isLiveUnverified && effectiveDailyPnl !== 0 && (effectiveDailyPnl > 0 ? '+ ' : '- ')}
                  {currencyPrefix}{Math.abs(effectiveDailyPnl).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </div>
              </div>

              {/* Mini Intraday Recharts Sparkline */}
              <div className="w-full h-8 overflow-hidden my-1">
                <ResponsiveContainer width="100%" height={32} minWidth={1} minHeight={1} initialDimension={{ width: 280, height: 32 }}>
                  <AreaChart data={intradaySparklineData} margin={{ top: 2, right: 2, left: 2, bottom: 2 }}>
                    <defs>
                      <linearGradient id="card4SparklineGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={getPnlHexColor(last10Metrics.netPnl)} stopOpacity={0.35} />
                        <stop offset="95%" stopColor={getPnlHexColor(last10Metrics.netPnl)} stopOpacity={0.0} />
                      </linearGradient>
                    </defs>
                    <Tooltip
                      content={<CustomIntradaySparklineTooltip currencyPrefix={currencyPrefix} />}
                    />
                    <ReferenceLine y={0} stroke="#23324B" strokeDasharray="2 2" strokeWidth={1} />
                    <Area
                      type="monotone"
                      dataKey="cumulativePnl"
                      stroke={getPnlHexColor(last10Metrics.netPnl)}
                      strokeWidth={2}
                      fill="url(#card4SparklineGrad)"
                      dot={false}
                      isAnimationActive={false}
                    />
                    <YAxis domain={['auto', 'auto']} hide />
                  </AreaChart>
                </ResponsiveContainer>
              </div>

              <div className="flex items-center justify-between text-[11px] font-mono text-[#94A3B8] pt-2 border-t border-[#23324B] mt-1 tabular-nums">
                <span>
                  10-T Net:{' '}
                  <strong className={`${getPnlTextClass(last10Metrics.netPnl)} font-semibold`}>
                    {formatPnlSignPrefix(last10Metrics.netPnl)}
                    {currencyPrefix}
                    {Math.abs(last10Metrics.netPnl).toFixed(1)}
                  </strong>
                </span>
                <span className="text-[#64748B]">·</span>
                <span>Trades: <strong className="text-[#E2E8F0] font-semibold">{last10ClosedTrades.length}</strong></span>
              </div>
            </div>
          );
        })()}
      </div>

      {/* TIER 2A: Unified Real-Time Portfolio Telemetry Bar (Delta India Rate 1 USD = ₹85) */}
      <div className="order-[40] panel-delta panel-delta-body trading-card flex flex-wrap items-center justify-between gap-3 text-xs font-mono-numbers">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-[#10B981]" />
          <span className="font-bold text-[#E2E8F0] uppercase tracking-wider text-xs flex items-center gap-1.5">
            <span className="text-[#38BDF8] font-black">DELTA INDIA</span>
            <span>TELEMETRY</span>
            <span className="text-[#94A3B8] text-[10px]">(1 USD = ₹{portfolioTelemetry.usdInrRate})</span>
          </span>
        </div>
        {(() => {
          const sniperTotal = isCurrencyInr
            ? portfolioTelemetry.sniperUnrealizedPnlInr + portfolioTelemetry.sniperRealizedPnlInr
            : portfolioTelemetry.sniperUnrealizedPnlUsd + portfolioTelemetry.sniperRealizedPnlUsd;
          const optionsTotal = isCurrencyInr
            ? portfolioTelemetry.optionsUnrealizedPnlInr + portfolioTelemetry.optionsRealizedPnlInr
            : portfolioTelemetry.optionsUnrealizedPnlUsd + portfolioTelemetry.optionsRealizedPnlUsd;
          const baseTotal = isCurrencyInr
            ? portfolioTelemetry.basePositionsPnlInr + portfolioTelemetry.baseRealizedPnlInr
            : portfolioTelemetry.basePositionsPnlUsd + portfolioTelemetry.baseRealizedPnlUsd;
          const currSym = isCurrencyInr ? '₹' : '$';
          return (
            <div className="flex flex-wrap items-center gap-3 sm:gap-4 text-[11px]">
              <div>
                <span className="text-[#94A3B8]">Total Net PnL: </span>
                <span className={`font-extrabold ${getPnlTextClass(effectiveNetPnl)}`}>
                  {formatPnlSignPrefix(effectiveNetPnl)}
                  {currencyPrefix}
                  {Math.abs(effectiveNetPnl).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
              <span className="text-[#23324B] hidden sm:inline">|</span>
              <div>
                <span className="text-[#94A3B8]">Sniper Scalp Engine: </span>
                <span className={`font-bold ${getPnlTextClass(sniperTotal)}`}>
                  {formatPnlSignPrefix(sniperTotal)}
                  {currSym}
                  {Math.abs(sniperTotal).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
              <span className="text-[#23324B] hidden sm:inline">|</span>
              <div>
                <span className="text-[#94A3B8]">Options Lab: </span>
                <span className={`font-bold ${getPnlTextClass(optionsTotal)}`}>
                  {formatPnlSignPrefix(optionsTotal)}
                  {currSym}
                  {Math.abs(optionsTotal).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
              <span className="text-[#23324B] hidden sm:inline">|</span>
              <div>
                <span className="text-[#94A3B8]">Base Positions: </span>
                <span className={`font-bold ${getPnlTextClass(baseTotal)}`}>
                  {formatPnlSignPrefix(baseTotal)}
                  {currSym}
                  {Math.abs(baseTotal).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
            </div>
          );
        })()}
      </div>

      {/* TIER 2B: Intraday PnL Trend Sparkline (Last 10 Trades Cumulative Progression) */}
      <div className="order-[42] panel-delta panel-delta-body trading-card relative overflow-hidden">
        {/* Panel Header & Summary Telemetry */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#23324B]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-md bg-[#1B283E] border border-[#38BDF8]/40 flex items-center justify-center shrink-0">
              <Activity className="w-4 h-4 text-[#38BDF8]" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="font-bold text-[#E2E8F0] text-xs tracking-wider uppercase font-mono">
                  Intraday PnL Trend Sparkline
                </span>
                <span className="text-[10px] font-mono text-[#38BDF8] bg-[#1B283E] border border-[#38BDF8]/35 px-2 py-0.5 rounded-full font-semibold">
                  Last 10 Closed Trades
                </span>
              </div>
              <p className="text-[11px] text-[#94A3B8] mt-0.5 font-mono-numbers">
                Cumulative realized profit progression modeled across the most recent 10 executions
              </p>
            </div>
          </div>

          {/* Quick Metrics Strip */}
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono-numbers">
            {/* 10-Trade Cumulative Result */}
            <div
              className={`px-3 py-1.5 rounded-md border flex items-center gap-2 ${
                last10Metrics.netPnl > 0
                  ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                  : last10Metrics.netPnl < 0
                  ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                  : 'bg-[#0E1626] border-[#23324B] text-[#E2E8F0]'
              }`}
            >
              {last10Metrics.netPnl > 0 ? (
                <TrendingUp className="w-3.5 h-3.5 text-[#10B981]" />
              ) : last10Metrics.netPnl < 0 ? (
                <TrendingDown className="w-3.5 h-3.5 text-[#F87171]" />
              ) : (
                <Activity className="w-3.5 h-3.5 text-[#94A3B8]" />
              )}
              <div className="flex flex-col text-left">
                <span className="text-[9px] uppercase tracking-wider text-[#94A3B8] font-semibold leading-tight">
                  10-T Realized PnL
                </span>
                <span className="font-extrabold text-xs">
                  {formatPnlSignPrefix(last10Metrics.netPnl)}
                  {currencyPrefix}
                  {Math.abs(last10Metrics.netPnl).toLocaleString(undefined, {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2,
                  })}
                </span>
              </div>
            </div>

            {/* Win Rate Chip */}
            <div className="px-3 py-1.5 rounded-md bg-[#0E1626] border border-[#23324B] flex flex-col text-left">
              <span className="text-[9px] uppercase tracking-wider text-[#94A3B8] font-semibold leading-tight">
                Win Rate (10-T)
              </span>
              <span className="font-bold text-xs text-[#E2E8F0]">
                {last10Metrics.winRate.toFixed(1)}%{' '}
                <span className="text-[10px] text-[#94A3B8] font-normal">
                  ({last10Metrics.wins}W / {last10Metrics.losses}L)
                </span>
              </span>
            </div>

            {/* Peak Realized Profit */}
            <div className="px-3 py-1.5 rounded-md bg-[#0E1626] border border-[#23324B] flex flex-col text-left hidden md:flex">
              <span className="text-[9px] uppercase tracking-wider text-[#94A3B8] font-semibold leading-tight">
                Peak Equity Curve
              </span>
              <span className={`font-bold text-xs ${getPnlTextClass(last10Metrics.peakCumulativePnl)}`}>
                {formatPnlSignPrefix(last10Metrics.peakCumulativePnl)}
                {currencyPrefix}
                {Math.abs(last10Metrics.peakCumulativePnl).toFixed(2)}
              </span>
            </div>

            {/* Avg Trade PnL */}
            <div className="px-3 py-1.5 rounded-md bg-[#0E1626] border border-[#23324B] flex flex-col text-left hidden lg:flex">
              <span className="text-[9px] uppercase tracking-wider text-[#94A3B8] font-semibold leading-tight">
                Avg / Trade
              </span>
              <span className={`font-bold text-xs ${getPnlTextClass(last10Metrics.avgTradePnl)}`}>
                {formatPnlSignPrefix(last10Metrics.avgTradePnl)}
                {currencyPrefix}
                {Math.abs(last10Metrics.avgTradePnl).toFixed(2)}
              </span>
            </div>
          </div>
        </div>

        {/* Recharts Cumulative Progression Sparkline Chart */}
        <div className="w-full h-36 pt-3">
          <ResponsiveContainer width="100%" height={132} minWidth={1} minHeight={1} initialDimension={{ width: 640, height: 132 }}>
            <AreaChart
              data={intradaySparklineData}
              margin={{ top: 10, right: 16, left: -16, bottom: 0 }}
            >
              <defs>
                <linearGradient id="intradayPnlAreaGradGreen" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#10B981" stopOpacity={0.35} />
                  <stop offset="95%" stopColor="#10B981" stopOpacity={0.0} />
                </linearGradient>
                <linearGradient id="intradayPnlAreaGradRed" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#F87171" stopOpacity={0.35} />
                  <stop offset="95%" stopColor="#F87171" stopOpacity={0.0} />
                </linearGradient>
                <linearGradient id="intradayPnlAreaGradNeutral" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#94A3B8" stopOpacity={0.25} />
                  <stop offset="95%" stopColor="#94A3B8" stopOpacity={0.0} />
                </linearGradient>
              </defs>
              <ReferenceLine
                y={0}
                stroke="#23324B"
                strokeDasharray="3 3"
                strokeWidth={1}
                label={{
                  value: 'BE 0.00',
                  fill: '#94A3B8',
                  fontSize: 10,
                  position: 'right',
                }}
              />
              <XAxis
                dataKey="label"
                stroke="#23324B"
                fontSize={10}
                tickLine={false}
                axisLine={{ stroke: '#23324B' }}
                tick={{ fill: '#94A3B8', fontFamily: 'monospace' }}
              />
              <YAxis
                stroke="#23324B"
                fontSize={10}
                tickLine={false}
                axisLine={false}
                tick={{ fill: '#94A3B8', fontFamily: 'monospace' }}
                tickFormatter={(val) =>
                  `${currencyPrefix}${val < 0 ? '-' : ''}${
                    Math.abs(val) >= 1000
                      ? `${(Math.abs(val) / 1000).toFixed(1)}k`
                      : Math.abs(val).toFixed(0)
                  }`
                }
                domain={['auto', 'auto']}
              />
              <Tooltip
                content={<CustomIntradaySparklineTooltip currencyPrefix={currencyPrefix} />}
              />
              <Area
                type="monotone"
                dataKey="cumulativePnl"
                stroke={getPnlHexColor(last10Metrics.netPnl)}
                strokeWidth={2.5}
                fill={
                  last10Metrics.netPnl > 0
                    ? 'url(#intradayPnlAreaGradGreen)'
                    : last10Metrics.netPnl < 0
                    ? 'url(#intradayPnlAreaGradRed)'
                    : 'url(#intradayPnlAreaGradNeutral)'
                }
                dot={{
                  r: 3,
                  fill: '#060B14',
                  stroke: getPnlHexColor(last10Metrics.netPnl),
                  strokeWidth: 2,
                }}
                activeDot={{
                  r: 5,
                  fill:
                    last10Metrics.netPnl > 0
                      ? '#10B981'
                      : last10Metrics.netPnl < 0
                      ? '#F87171'
                      : '#E2E8F0',
                  stroke: '#E2E8F0',
                  strokeWidth: 2,
                }}
                isAnimationActive={true}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>

        {/* 10-Trade Execution Sequence Badges */}
        <div className="pt-3 mt-2 border-t border-[#23324B]">
          <div className="flex items-center justify-between pb-2 text-[10px] uppercase font-mono text-[#94A3B8]">
            <span>Chronological Trade Sequence (Oldest → Latest)</span>
            <span>{last10ClosedTrades.length} of 10 slots filled</span>
          </div>

          {last10ClosedTrades.length === 0 ? (
            <div className="py-2.5 px-3 bg-[#0E1626] border border-[#23324B] rounded-md text-center text-xs text-[#94A3B8] font-mono-numbers">
              Awaiting closed trades — progression sparkline activates automatically upon trade completion.
            </div>
          ) : (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none font-mono-numbers">
              {last10ClosedTrades.map((t, idx) => {
                const convertedTradePnl = t.realisedPnl * exchangeRate;
                return (
                  <div
                    key={t.id || `trade-${idx}`}
                    className={`shrink-0 px-2.5 py-1.5 rounded-md border text-[11px] flex items-center gap-1.5 transition-colors duration-150 ${
                      t.realisedPnl > 0
                        ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                        : t.realisedPnl < 0
                        ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                        : 'bg-[#0E1626] border-[#23324B] text-[#E2E8F0]'
                    }`}
                    title={`Trade #${idx + 1} (${t.symbol} ${t.side}): ${t.reason}`}
                  >
                    <span className="text-[10px] text-[#94A3B8] font-semibold">T{idx + 1}</span>
                    <span className="text-[10px] text-[#64748B]">·</span>
                    <span className="font-medium text-[#E2E8F0] truncate max-w-[50px]">{t.symbol}</span>
                    <span className={`text-[9px] font-bold ${t.side === 'LONG' ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                      {t.side === 'LONG' ? '▲' : '▼'}
                    </span>
                    <span className="font-extrabold tabular-nums">
                      {formatPnlSignPrefix(convertedTradePnl)}
                      {currencyPrefix}
                      {Math.abs(convertedTradePnl).toFixed(1)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* TIER 1B: Active Open Positions (Promoted Above the Fold right beneath KPI Summary) */}
      <div className="order-[15] panel-delta overflow-hidden border-[#38BDF8]/35 trading-card">
        <div className="panel-delta-header">
          <div className="panel-delta-title">
            <Layers className="w-4 h-4 text-[#38BDF8] shrink-0" />
            <span>Live Open Positions ({effectivePositions.length})</span>
            {effectivePositions.length > 0 && (
              <span className="badge-delta badge-delta-live font-mono-numbers">TIER 1 · ACTIVE</span>
            )}
          </div>
          <button
            type="button"
            onClick={onNavigateToPositions}
            className="btn-delta-sm btn-secondary"
          >
            View Ledger →
          </button>
        </div>
        <div className="panel-delta-body">
          {effectivePositions.length === 0 ? (
            <div className="py-6 text-center text-[#64748B] text-xs space-y-2">
              {isLiveUnverified ? (
                <>
                  <div className="text-[#F59E0B] font-semibold font-mono-numbers">
                    API Keys Required · Balances Inactive
                  </div>
                  <div>Connect Delta Exchange API Keys in Settings to trade live.</div>
                </>
              ) : (
                <div className="space-y-1">
                  <div className="text-[#E2E8F0] text-xs font-bold font-mono-numbers">
                    0 Active Positions · Portfolio Flat · Awaiting Execution
                  </div>
                  <div className="text-[#94A3B8] text-[11px]">
                    No active positions open. Execute a trade via Execution Pad or arm Auto-Pilot to establish exposure.
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="divide-y divide-[#23324B] mt-1">
              {effectivePositions.slice(0, 6).map((pos) => {
                const posNotionalUsd =
                  Number.isFinite(pos.notionalUsd) && (pos.notionalUsd || 0) > 0
                    ? (pos.notionalUsd as number)
                    : Math.abs((pos.size || 0) * (pos.markPrice || pos.entryPrice || 0));
                return (
                  <div key={pos.id} className="py-2.5 flex items-center justify-between text-xs gap-2 flex-wrap">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-[#E2E8F0]">{pos.symbol}</span>
                        <span className={`badge-delta ${pos.side === 'LONG' ? 'badge-delta-live' : 'badge-delta-danger'}`}>
                          {pos.side} {pos.leverage}x
                        </span>
                      </div>
                      <div className="text-[11px] text-[#94A3B8] font-mono-numbers mt-0.5">
                        Size: {pos.size} · Val: {currencyPrefix}{(posNotionalUsd * exchangeRate).toLocaleString(undefined, { maximumFractionDigits: 2 })} · Mark: ${pos.markPrice.toLocaleString()}
                      </div>
                    </div>
                    <div className="text-right">
                      <div className={`font-bold font-mono-numbers ${getPnlTextClass(pos.unrealisedPnl)}`}>
                        {formatPnlSignPrefix(pos.unrealisedPnl)}
                        {currencyPrefix}
                        {Math.abs(pos.unrealisedPnl * exchangeRate).toFixed(2)}
                      </div>
                      <div className={`text-[10px] font-mono-numbers ${getPnlSubTextClass(pos.unrealisedPnlPercent)}`}>
                        ({formatPnlSignPrefix(pos.unrealisedPnlPercent)}
                        {Math.abs(pos.unrealisedPnlPercent)}%)
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* TIER 3A: 30-Day D3 Performance Analytics (Collapsible) */}
      <CollapsibleTierPanel
        id="dashboard-30d-analytics"
        title="30-Day Performance Analytics"
        tierLabel="TIER 3 · DIAGNOSTIC"
        className="order-[80]"
        bodyClassName="p-3.5 space-y-4"
        icon={<BarChart2 className="w-4 h-4 text-[#38BDF8]" />}
        defaultExpandedWhenIdle={effectivePositions.length === 0}
        summary={
          <>
            <span className="text-[#38BDF8] font-semibold">D3 Heatmap &amp; Cumulative Curve</span>
            <span className="text-[#64748B]">·</span>
            <span>WR {ledgerWinRate.toFixed(1)}%</span>
          </>
        }
        headerActions={
          <div className="hidden md:flex items-center gap-1 p-0.5 bg-[#0E1626] border border-[#23324B] rounded-md">
            <button
              type="button"
              onClick={() => setAnalyticsView('BOTH')}
              className={`btn-delta-sm ${
                analyticsView === 'BOTH'
                  ? 'btn-toggle-active'
                  : 'btn-secondary !bg-transparent !border-transparent text-[#94A3B8]'
              }`}
            >
              Combined
            </button>
            <button
              type="button"
              onClick={() => setAnalyticsView('HEATMAP')}
              className={`btn-delta-sm ${
                analyticsView === 'HEATMAP'
                  ? 'btn-toggle-active'
                  : 'btn-secondary !bg-transparent !border-transparent text-[#94A3B8]'
              }`}
            >
              Heatmap
            </button>
            <button
              type="button"
              onClick={() => setAnalyticsView('CURVE')}
              className={`btn-delta-sm ${
                analyticsView === 'CURVE'
                  ? 'btn-toggle-active'
                  : 'btn-secondary !bg-transparent !border-transparent text-[#94A3B8]'
              }`}
            >
              Curve
            </button>
          </div>
        }
      >
        {(analyticsView === 'BOTH' || analyticsView === 'HEATMAP') && (
          <PnlHeatmapD3
            portfolio={effectivePortfolio}
            history={effectiveHistory}
            positions={effectivePositions}
            currencyPrefix={currencyPrefix}
            exchangeRate={exchangeRate}
            tradingMode={tradingMode}
            isLiveApiAuthenticated={isLiveApiAuthenticated}
          />
        )}

        {(analyticsView === 'BOTH' || analyticsView === 'CURVE') && (
          <DailyPnlChartD3
            portfolio={effectivePortfolio}
            history={effectiveHistory}
            positions={effectivePositions}
            currencyPrefix={currencyPrefix}
            exchangeRate={exchangeRate}
            tradingMode={tradingMode}
            isLiveApiAuthenticated={isLiveApiAuthenticated}
          />
        )}
      </CollapsibleTierPanel>

      {/* TIER 3B: Risk Engine Status & Recent Closed History (Collapsible) */}
      <CollapsibleTierPanel
        id="dashboard-risk-and-history"
        title="Risk Engine Status & Recent Trade History"
        tierLabel="TIER 3 · LOGS"
        className="order-[82]"
        bodyClassName="p-3.5"
        icon={<ShieldCheck className="w-4 h-4 text-[#38BDF8]" />}
        defaultExpandedWhenIdle={effectivePositions.length === 0}
        summary={
          <>
            <span className={isLiveUnverified ? 'text-[#F59E0B] font-bold' : 'text-[#10B981] font-bold'}>
              {isLiveUnverified ? 'KEYS REQ' : 'RISK NOMINAL'}
            </span>
            <span className="text-[#64748B]">·</span>
            <span>Margin {marginUsagePct}%</span>
            <span className="text-[#64748B]">·</span>
            <span>{effectiveHistory.length} Closed Trades (WR {ledgerWinRate.toFixed(1)}%)</span>
          </>
        }
      >
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {/* Margin & Account Health */}
          <div className="panel-delta flex flex-col justify-between overflow-hidden">
            <div>
              <div className="panel-delta-header">
                <div className="panel-delta-title">
                  <ShieldCheck className="w-4 h-4 text-[#38BDF8] shrink-0" />
                  <span>Risk Engine Status</span>
                </div>
                <span className={`badge-delta font-mono-numbers ${
                  isLiveUnverified ? 'badge-delta-paper' : 'badge-delta-live'
                }`}>
                  {isLiveUnverified ? 'KEYS REQ' : 'NOMINAL'}
                </span>
              </div>

              <div className="panel-delta-body space-y-3 text-xs">
                <div>
                  <div className="flex justify-between text-[#94A3B8] text-[11px] mb-1">
                    <span>Margin Capacity</span>
                    <span className="font-mono-numbers text-[#E2E8F0]">{marginUsagePct}% of 100%</span>
                  </div>
                  <div className="w-full bg-[#060B14] border border-[#23324B] h-1.5 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        marginUsagePct > 75 ? 'bg-[#F87171]' : marginUsagePct > 50 ? 'bg-[#F59E0B]' : 'bg-[#10B981]'
                      }`}
                      style={{ width: `${Math.min(100, marginUsagePct)}%` }}
                    />
                  </div>
                </div>

                <div className="space-y-1.5 pt-1 text-[11px] font-mono-numbers">
                  <div className="flex justify-between">
                    <span className="text-[#94A3B8]">Max Daily Drawdown:</span>
                    <span className="text-[#E2E8F0]">{isLiveUnverified ? '0.0% / 5.0% Limit' : '1.2% / 5.0% Limit'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#94A3B8]">Leverage Utilization:</span>
                    <span className="text-[#E2E8F0]">{effectivePositions.length > 0 ? '10x Avg (Max 25x)' : '0x (Flat)'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#94A3B8]">Daily Trades:</span>
                    <span className="text-[#E2E8F0]">{effectivePortfolio.tradesToday} / 25 Max</span>
                  </div>
                </div>
              </div>
            </div>

            <div className="px-3 pb-3 md:px-4 md:pb-4 pt-3 border-t border-[#23324B] flex gap-2">
              <button
                type="button"
                onClick={onNavigateToStrategy}
                className="flex-1 btn-delta btn-secondary"
              >
                Strategy Engine
              </button>
              <button
                type="button"
                onClick={onNavigateToAi}
                className="flex-1 btn-delta btn-primary"
              >
                AI Command
              </button>
            </div>
          </div>

          {/* Recent Closed Trades preview */}
          <div className="panel-delta overflow-hidden">
            <div className="panel-delta-header">
              <div className="panel-delta-title">
                <BarChart2 className="w-4 h-4 text-[#38BDF8] shrink-0" />
                <span>Recent Trade History</span>
              </div>
              <span className="badge-delta badge-delta-armed font-mono-numbers">
                WR {ledgerWinRate.toFixed(1)}%
              </span>
            </div>
            <div className="panel-delta-body">
              {effectiveHistory.length === 0 ? (
                <div className="py-8 text-center text-[#64748B] text-xs space-y-2">
                  {isLiveUnverified ? (
                    <>
                      <div className="text-[#F59E0B] font-semibold font-mono-numbers">
                        API Keys Required · Balances Inactive
                      </div>
                      <div>No live trade history. Paper Demo trades are isolated to Paper Demo mode.</div>
                    </>
                  ) : (
                    <div>No closed trades in {tradingMode} mode yet.</div>
                  )}
                </div>
              ) : (
                <div className="divide-y divide-[#23324B] mt-1">
                  {effectiveHistory.slice(0, 5).map((trade) => (
                    <div key={trade.id} className="py-2.5 flex items-center justify-between text-xs">
                      <div>
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-[#E2E8F0]">{trade.symbol}</span>
                          <span className="text-[#64748B]">·</span>
                          <span className={`text-[11px] font-semibold ${trade.side === 'LONG' ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                            {trade.side}
                          </span>
                          <span className="text-[#64748B]">·</span>
                          <span className="text-[10px] text-[#94A3B8] font-mono-numbers">
                            {trade.reason}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#94A3B8] font-mono-numbers mt-0.5">
                          ${trade.entryPrice.toLocaleString()} → ${trade.exitPrice.toLocaleString()}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className={`font-bold font-mono-numbers ${getPnlTextClass(trade.realisedPnl)}`}>
                          {formatPnlSignPrefix(trade.realisedPnl)}
                          {currencyPrefix}
                          {Math.abs(trade.realisedPnl * exchangeRate).toFixed(2)}
                        </div>
                        <div className="text-[10px] text-[#94A3B8]">
                          {new Date(trade.closedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </CollapsibleTierPanel>
    </div>
  );
};



import React, { useState, useMemo, useEffect } from 'react';
import {
  PortfolioData,
  ClosedTrade,
  Position,
  TradingMode,
  MarketTicker,
  BacktestTradeOverlay,
} from '../types';
import { usePortfolio } from '../context/PortfolioContext';
import {
  formatIstDateTime,
  getValueSentimentClass,
  resolveTradeOutcomeStatusBadge,
  classifyCanonicalTradeStrategy,
  CanonicalStrategyCode,
} from '../utils/formatters.ts';
import { filterTradesByMode } from '../utils/modeIsolation';
import {
  TrendingUp,
  TrendingDown,
  ShieldAlert,
  ShieldCheck,
  Activity,
  Layers,
  Cpu,
  RefreshCw,
  BarChart3,
  PieChart as PieIcon,
  Award,
  ArrowUp,
  ArrowDown,
  Clock,
  Zap,
  Info,
  DollarSign,
  Download,
  Grid3X3,
  AlertTriangle,
  CheckCircle2,
  Sliders,
  Scale,
  BookOpen,
  PlayCircle,
  Target,
  Filter,
  X,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { OPTIONS_USD_TO_INR_RATE } from '../utils/optionsStrategyGrouper';
import { TradeJournal } from './TradeJournal';
import { PnlHeatmapD3 } from './PnlHeatmapD3';
import { ConvictionPnlHeatmap } from './ConvictionPnlHeatmap';
import { DailyPnlChartD3 } from './DailyPnlChartD3';
import { MicroAnalyticsPanel } from './MicroAnalyticsPanel';
import { CumulativePnlLineChartD3 } from './CumulativePnlLineChartD3';
import { TelemetryWarehousePanel } from './TelemetryWarehousePanel';
import { DeltaHistoricalBacktester, type BacktestSummary } from './DeltaHistoricalBacktester';
import { LiveAccountSyncDiagnosticsPanel } from './LiveAccountSyncDiagnosticsPanel';
import { ReliabilityMonitoringHub } from './ReliabilityMonitoringHub';
import { ProfitLadderInsightsPanel } from './ProfitLadderInsightsPanel';
import { PerformanceDashboard } from './PerformanceDashboard';
import { StrategyDriftCalibrationPanel } from './StrategyDriftCalibrationPanel';
import { PositionsTable } from './PositionsTable';
import {
  exportActiveResolvedStrategyStats,
  ExportedResolvedStrategyStats,
} from '../hooks/useOptionsStrategyEngine';
import { copyToClipboard } from '../utils/clipboardUtils';
import {
  collectReconciledClosedTrades,
  computeReconciledDailyPnlSnapshot,
  classifyRealizedPnlOutcome,
  normalizeAnalyticsPairKey,
  type InstrumentScopeFilter,
} from '../utils/dailyPnlBucketing';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ReferenceLine,
  LineChart,
  Line,
  ComposedChart,
} from 'recharts';
import { authFetch } from '../services/firebaseClient';

interface PerformanceAnalyticsProps {
  portfolio: PortfolioData;
  history: ClosedTrade[];
  positions: Position[];
  tradingMode: TradingMode;
  currencyPrefix: string;
  exchangeRate: number;
  markets?: Record<string, MarketTicker>;
  selectedSymbol?: string;
  spotSignalSide?: 'LONG' | 'SHORT';
  onRefresh?: () => void;
  onVisualizeOnMainChart?: (trade: BacktestTradeOverlay) => void;
  isLiveApiAuthenticated?: boolean;
  defaultSection?: 'ANALYTICS' | 'DRIFT' | 'TELEMETRY' | 'POSITIONS' | 'EXECUTIVE';
  onNavigateToDesk?: () => void;
  onClosePosition?: (positionId: string) => Promise<void>;
  onAutoHedge?: (symbol: string) => Promise<void>;
}

interface EquityPoint {
  index: number;
  label: string;
  timestamp: number;
  equityUsd: number;
  equityInr: number;
  cumPnlUsd: number;
  cumPnlInr: number;
  highWaterMarkUsd: number;
  drawdownUsd: number;
  drawdownPct: number;
  tradeSymbol?: string;
  tradePnl?: number;
}

interface CorrelationAsset {
  symbol: string;
  ticker: string;
  name: string;
  category: string;
}

const HEATMAP_ASSETS: CorrelationAsset[] = [
  { symbol: 'BTCUSDT', ticker: 'BTC', name: 'Bitcoin', category: 'Macro Benchmark' },
  { symbol: 'ETHUSDT', ticker: 'ETH', name: 'Ethereum', category: 'Smart Contracts L1' },
  { symbol: 'SOLUSDT', ticker: 'SOL', name: 'Solana', category: 'High Beta L1' },
  { symbol: 'XRPUSDT', ticker: 'XRP', name: 'Ripple', category: 'Payment Liquidity' },
  { symbol: 'DOGEUSDT', ticker: 'DOGE', name: 'Dogecoin', category: 'Speculative Momentum' },
  { symbol: 'AVAXUSDT', ticker: 'AVAX', name: 'Avalanche', category: 'Subnet Ecosystem' },
  { symbol: 'BNBUSDT', ticker: 'BNB', name: 'BNB Chain', category: 'Exchange Utility L1' },
  { symbol: 'ADAUSDT', ticker: 'ADA', name: 'Cardano', category: 'Proof-of-Stake L1' },
  { symbol: 'LINKUSDT', ticker: 'LINK', name: 'Chainlink', category: 'Oracle Infrastructure' },
  { symbol: 'SUIUSDT', ticker: 'SUI', name: 'Sui Network', category: 'Move VM High Throughput' },
];

// Baseline empirical 30-day, 7-day, and 1-day correlation tables across Delta Exchange India derivatives
const BASELINE_CORRELATIONS: Record<string, Record<string, { '1D': number; '7D': number; '30D': number; beta: number }>> = {
  BTC: {
    BTC: { '1D': 1.00, '7D': 1.00, '30D': 1.00, beta: 1.00 },
    ETH: { '1D': 0.88, '7D': 0.85, '30D': 0.89, beta: 1.14 },
    SOL: { '1D': 0.77, '7D': 0.74, '30D': 0.79, beta: 1.42 },
    XRP: { '1D': 0.54, '7D': 0.49, '30D': 0.58, beta: 0.86 },
    DOGE: { '1D': 0.63, '7D': 0.59, '30D': 0.66, beta: 1.65 },
    AVAX: { '1D': 0.74, '7D': 0.71, '30D': 0.76, beta: 1.35 },
    BNB: { '1D': 0.81, '7D': 0.78, '30D': 0.83, beta: 0.92 },
    ADA: { '1D': 0.68, '7D': 0.64, '30D': 0.71, beta: 1.18 },
    LINK: { '1D': 0.76, '7D': 0.72, '30D': 0.78, beta: 1.22 },
    SUI: { '1D': 0.69, '7D': 0.65, '30D': 0.72, beta: 1.55 },
  },
  ETH: {
    BTC: { '1D': 0.88, '7D': 0.85, '30D': 0.89, beta: 0.88 },
    ETH: { '1D': 1.00, '7D': 1.00, '30D': 1.00, beta: 1.00 },
    SOL: { '1D': 0.82, '7D': 0.79, '30D': 0.84, beta: 1.25 },
    XRP: { '1D': 0.59, '7D': 0.53, '30D': 0.62, beta: 0.75 },
    DOGE: { '1D': 0.67, '7D': 0.62, '30D': 0.69, beta: 1.45 },
    AVAX: { '1D': 0.80, '7D': 0.77, '30D': 0.82, beta: 1.18 },
    BNB: { '1D': 0.84, '7D': 0.81, '30D': 0.86, beta: 0.81 },
    ADA: { '1D': 0.73, '7D': 0.70, '30D': 0.75, beta: 1.04 },
    LINK: { '1D': 0.83, '7D': 0.80, '30D': 0.85, beta: 1.07 },
    SUI: { '1D': 0.74, '7D': 0.71, '30D': 0.77, beta: 1.36 },
  },
  SOL: {
    BTC: { '1D': 0.77, '7D': 0.74, '30D': 0.79, beta: 0.70 },
    ETH: { '1D': 0.82, '7D': 0.79, '30D': 0.84, beta: 0.80 },
    SOL: { '1D': 1.00, '7D': 1.00, '30D': 1.00, beta: 1.00 },
    XRP: { '1D': 0.48, '7D': 0.44, '30D': 0.52, beta: 0.61 },
    DOGE: { '1D': 0.71, '7D': 0.67, '30D': 0.73, beta: 1.16 },
    AVAX: { '1D': 0.83, '7D': 0.80, '30D': 0.85, beta: 0.95 },
    BNB: { '1D': 0.72, '7D': 0.68, '30D': 0.75, beta: 0.65 },
    ADA: { '1D': 0.66, '7D': 0.62, '30D': 0.69, beta: 0.83 },
    LINK: { '1D': 0.75, '7D': 0.71, '30D': 0.77, beta: 0.86 },
    SUI: { '1D': 0.82, '7D': 0.79, '30D': 0.85, beta: 1.09 },
  },
  XRP: {
    BTC: { '1D': 0.54, '7D': 0.49, '30D': 0.58, beta: 1.16 },
    ETH: { '1D': 0.59, '7D': 0.53, '30D': 0.62, beta: 1.33 },
    SOL: { '1D': 0.48, '7D': 0.44, '30D': 0.52, beta: 1.64 },
    XRP: { '1D': 1.00, '7D': 1.00, '30D': 1.00, beta: 1.00 },
    DOGE: { '1D': 0.45, '7D': 0.40, '30D': 0.48, beta: 1.92 },
    AVAX: { '1D': 0.52, '7D': 0.48, '30D': 0.55, beta: 1.57 },
    BNB: { '1D': 0.56, '7D': 0.51, '30D': 0.59, beta: 1.07 },
    ADA: { '1D': 0.58, '7D': 0.53, '30D': 0.61, beta: 1.37 },
    LINK: { '1D': 0.51, '7D': 0.47, '30D': 0.54, beta: 1.42 },
    SUI: { '1D': 0.46, '7D': 0.41, '30D': 0.49, beta: 1.80 },
  },
  DOGE: {
    BTC: { '1D': 0.63, '7D': 0.59, '30D': 0.66, beta: 0.61 },
    ETH: { '1D': 0.67, '7D': 0.62, '30D': 0.69, beta: 0.69 },
    SOL: { '1D': 0.71, '7D': 0.67, '30D': 0.73, beta: 0.86 },
    XRP: { '1D': 0.45, '7D': 0.40, '30D': 0.48, beta: 0.52 },
    DOGE: { '1D': 1.00, '7D': 1.00, '30D': 1.00, beta: 1.00 },
    AVAX: { '1D': 0.66, '7D': 0.62, '30D': 0.68, beta: 0.82 },
    BNB: { '1D': 0.61, '7D': 0.57, '30D': 0.64, beta: 0.56 },
    ADA: { '1D': 0.64, '7D': 0.60, '30D': 0.67, beta: 0.72 },
    LINK: { '1D': 0.62, '7D': 0.58, '30D': 0.65, beta: 0.74 },
    SUI: { '1D': 0.68, '7D': 0.64, '30D': 0.71, beta: 0.94 },
  },
  AVAX: {
    BTC: { '1D': 0.74, '7D': 0.71, '30D': 0.76, beta: 0.74 },
    ETH: { '1D': 0.80, '7D': 0.77, '30D': 0.82, beta: 0.85 },
    SOL: { '1D': 0.83, '7D': 0.80, '30D': 0.85, beta: 1.05 },
    XRP: { '1D': 0.52, '7D': 0.48, '30D': 0.55, beta: 0.64 },
    DOGE: { '1D': 0.66, '7D': 0.62, '30D': 0.68, beta: 1.22 },
    AVAX: { '1D': 1.00, '7D': 1.00, '30D': 1.00, beta: 1.00 },
    BNB: { '1D': 0.75, '7D': 0.72, '30D': 0.77, beta: 0.68 },
    ADA: { '1D': 0.72, '7D': 0.68, '30D': 0.74, beta: 0.87 },
    LINK: { '1D': 0.78, '7D': 0.74, '30D': 0.80, beta: 0.90 },
    SUI: { '1D': 0.80, '7D': 0.77, '30D': 0.82, beta: 1.15 },
  },
  BNB: {
    BTC: { '1D': 0.81, '7D': 0.78, '30D': 0.83, beta: 1.09 },
    ETH: { '1D': 0.84, '7D': 0.81, '30D': 0.86, beta: 1.23 },
    SOL: { '1D': 0.72, '7D': 0.68, '30D': 0.75, beta: 1.54 },
    XRP: { '1D': 0.56, '7D': 0.51, '30D': 0.59, beta: 0.93 },
    DOGE: { '1D': 0.61, '7D': 0.57, '30D': 0.64, beta: 1.79 },
    AVAX: { '1D': 0.75, '7D': 0.72, '30D': 0.77, beta: 1.47 },
    BNB: { '1D': 1.00, '7D': 1.00, '30D': 1.00, beta: 1.00 },
    ADA: { '1D': 0.67, '7D': 0.63, '30D': 0.70, beta: 1.28 },
    LINK: { '1D': 0.77, '7D': 0.73, '30D': 0.79, beta: 1.33 },
    SUI: { '1D': 0.71, '7D': 0.67, '30D': 0.74, beta: 1.68 },
  },
  ADA: {
    BTC: { '1D': 0.68, '7D': 0.64, '30D': 0.71, beta: 0.85 },
    ETH: { '1D': 0.73, '7D': 0.70, '30D': 0.75, beta: 0.96 },
    SOL: { '1D': 0.66, '7D': 0.62, '30D': 0.69, beta: 1.20 },
    XRP: { '1D': 0.58, '7D': 0.53, '30D': 0.61, beta: 0.73 },
    DOGE: { '1D': 0.64, '7D': 0.60, '30D': 0.67, beta: 1.39 },
    AVAX: { '1D': 0.72, '7D': 0.68, '30D': 0.74, beta: 1.15 },
    BNB: { '1D': 0.67, '7D': 0.63, '30D': 0.70, beta: 0.78 },
    ADA: { '1D': 1.00, '7D': 1.00, '30D': 1.00, beta: 1.00 },
    LINK: { '1D': 0.71, '7D': 0.67, '30D': 0.73, beta: 1.04 },
    SUI: { '1D': 0.65, '7D': 0.61, '30D': 0.68, beta: 1.31 },
  },
  LINK: {
    BTC: { '1D': 0.76, '7D': 0.72, '30D': 0.78, beta: 0.82 },
    ETH: { '1D': 0.83, '7D': 0.80, '30D': 0.85, beta: 0.93 },
    SOL: { '1D': 0.75, '7D': 0.71, '30D': 0.77, beta: 1.16 },
    XRP: { '1D': 0.51, '7D': 0.47, '30D': 0.54, beta: 0.70 },
    DOGE: { '1D': 0.62, '7D': 0.58, '30D': 0.65, beta: 1.35 },
    AVAX: { '1D': 0.78, '7D': 0.74, '30D': 0.80, beta: 1.11 },
    BNB: { '1D': 0.77, '7D': 0.73, '30D': 0.79, beta: 0.75 },
    ADA: { '1D': 0.71, '7D': 0.67, '30D': 0.73, beta: 0.96 },
    LINK: { '1D': 1.00, '7D': 1.00, '30D': 1.00, beta: 1.00 },
    SUI: { '1D': 0.73, '7D': 0.69, '30D': 0.76, beta: 1.27 },
  },
  SUI: {
    BTC: { '1D': 0.69, '7D': 0.65, '30D': 0.72, beta: 0.65 },
    ETH: { '1D': 0.74, '7D': 0.71, '30D': 0.77, beta: 0.74 },
    SOL: { '1D': 0.82, '7D': 0.79, '30D': 0.85, beta: 0.92 },
    XRP: { '1D': 0.46, '7D': 0.41, '30D': 0.49, beta: 0.56 },
    DOGE: { '1D': 0.68, '7D': 0.64, '30D': 0.71, beta: 1.06 },
    AVAX: { '1D': 0.80, '7D': 0.77, '30D': 0.82, beta: 0.87 },
    BNB: { '1D': 0.71, '7D': 0.67, '30D': 0.74, beta: 0.60 },
    ADA: { '1D': 0.65, '7D': 0.61, '30D': 0.68, beta: 0.76 },
    LINK: { '1D': 0.73, '7D': 0.69, '30D': 0.76, beta: 0.79 },
    SUI: { '1D': 1.00, '7D': 1.00, '30D': 1.00, beta: 1.00 },
  },
};

export const PerformanceAnalytics: React.FC<PerformanceAnalyticsProps> = ({
  portfolio,
  history,
  positions,
  tradingMode,
  currencyPrefix,
  exchangeRate,
  markets = {},
  selectedSymbol = 'BTCUSDT',
  spotSignalSide,
  onRefresh,
  onVisualizeOnMainChart,
  isLiveApiAuthenticated = true,
  defaultSection = 'ANALYTICS',
  onNavigateToDesk,
  onClosePosition,
  onAutoHedge,
}) => {
  const [analyticsSection, setAnalyticsSection] = useState<'ANALYTICS' | 'DRIFT' | 'TELEMETRY' | 'POSITIONS' | 'EXECUTIVE'>(defaultSection);
  const [latestBacktestSummary, setLatestBacktestSummary] = useState<BacktestSummary | null>(null);
  useEffect(() => {
    setAnalyticsSection(defaultSection);
  }, [defaultSection]);
  const [timeframeFilter, setTimeframeFilter] = useState<'ALL' | '24H' | 'SNIPER_ONLY'>('ALL');
  const [d3AnalyticsView, setD3AnalyticsView] = useState<'BOTH' | 'HEATMAP' | 'CURVE' | 'LINE'>('BOTH');
  const [calendarTimezone, setCalendarTimezone] = useState<'IST' | 'UTC'>('IST');
  const [instrumentScope, setInstrumentScope] = useState<InstrumentScopeFilter>('ALL');
  const [symbolFilter, setSymbolFilter] = useState<string>('ALL');
  const [activeMetricTab, setActiveMetricTab] = useState<'EQUITY' | 'DRAWDOWN' | 'CORRELATION' | 'DISTRIBUTION' | 'BACKTESTER' | 'JOURNAL' | 'ENGINES' | 'LADDER_INSIGHTS' | 'LIVE_SYNC'>('EQUITY');
  const [strategyExportCopied, setStrategyExportCopied] = useState<boolean>(false);
  const [correlationWindow, setCorrelationWindow] = useState<'1D' | '7D' | '30D'>('30D');
  const [selectedPair, setSelectedPair] = useState<{ asset1: string; asset2: string }>({ asset1: 'BTC', asset2: 'ETH' });

  // Strategy Backtester Interactive State
  const [backtestDataSource, setBacktestDataSource] = useState<'HISTORICAL_TRADES' | 'STRATEGY_SIMULATION'>('HISTORICAL_TRADES');
  const [backtestStrategy, setBacktestStrategy] = useState<
    | 'AI_AUTO_REGIME_ROUTER'
    | 'UNIFIED_MTF_PULLBACK'
    | 'PA_SNIPER_25'
    | 'CAMARILLA_SNAPBACK_25'
    | 'EMA_9_21_MOMENTUM_5M'
    | 'WAREHOUSE_SIGNALS_REPLAY'
  >('AI_AUTO_REGIME_ROUTER');
  const [backtestSymbol, setBacktestSymbol] = useState<string>('BTCUSDT');
  const [backtestPeriod, setBacktestPeriod] = useState<'30D' | '60D' | '90D'>('30D');
  const [selectedSimTradeId, setSelectedSimTradeId] = useState<string>('');
  const [chartVisualizedNotice, setChartVisualizedNotice] = useState<string | null>(null);

  // Pull sub-engine PnL telemetry from Unified Portfolio Context
  const {
    sniperUnrealizedPnlUsd,
    sniperRealizedPnlUsd,
    optionsUnrealizedPnlUsd,
    optionsRealizedPnlUsd,
    basePositionsPnlUsd,
    baseRealizedPnlUsd,
    totalPortfolioNetPnlUsd,
    totalPortfolioNetPnlInr,
    usdInrRate,
    historicalPnl,
    refreshHistoricalPnl,
  } = usePortfolio();

  const isCurrencyInr = currencyPrefix === '₹' || exchangeRate > 50;
  // Canonical USD/INR conversion rate (always 85 INR/USD, never collapses to 1 in USD mode)
  const effectiveRate =
    Number.isFinite(usdInrRate) && usdInrRate > 50
      ? usdInrRate
      : Number.isFinite(exchangeRate) && exchangeRate > 50
      ? exchangeRate
      : 85.0;
  // Display scale passed to currency-toggled subcomponents (1 for USD, 85 for INR)
  const displayScaleRate = isCurrencyInr ? effectiveRate : 1;

  // Build dynamic cryptocurrency pair dropdown options from reconciled closed trades, open positions, and active markets
  const availablePairOptions = useMemo(() => {
    const allScopedTrades = collectReconciledClosedTrades({
      history: filterTradesByMode(history, tradingMode),
      historicalClosedTrades:
        tradingMode === 'LIVE' && Array.isArray(historicalPnl?.closedTrades)
          ? filterTradesByMode(historicalPnl.closedTrades, 'LIVE')
          : [],
      tradingMode,
      instrumentScope,
    });

    const statsByPair = new Map<
      string,
      { pair: string; fillsCount: number; openCount: number; netPnlUsd: number; isActive: boolean }
    >();

    for (const t of allScopedTrades) {
      const pair = normalizeAnalyticsPairKey(t.symbol);
      if (!pair) continue;
      const existing = statsByPair.get(pair) || { pair, fillsCount: 0, openCount: 0, netPnlUsd: 0, isActive: true };
      existing.fillsCount += 1;
      existing.netPnlUsd = Number((existing.netPnlUsd + (Number(t.realisedPnl) || 0)).toFixed(2));
      existing.isActive = true;
      statsByPair.set(pair, existing);
    }

    for (const pos of positions) {
      if (!pos) continue;
      const sym = String(pos.symbol || '').trim().toUpperCase();
      const isOpt = sym.startsWith('C-') || sym.startsWith('P-');
      if (instrumentScope === 'PERPS_ONLY' && isOpt) continue;
      if (instrumentScope === 'OPTIONS_ONLY' && !isOpt) continue;
      const pair = normalizeAnalyticsPairKey(pos.symbol);
      if (!pair) continue;
      const existing = statsByPair.get(pair) || { pair, fillsCount: 0, openCount: 0, netPnlUsd: 0, isActive: true };
      existing.openCount += 1;
      existing.netPnlUsd = Number((existing.netPnlUsd + (Number(pos.unrealisedPnl) || 0)).toFixed(2));
      existing.isActive = true;
      statsByPair.set(pair, existing);
    }

    const coreDefaults = ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD', 'BNBUSD', 'PAXGUSD'];
    const marketKeys = Object.keys(markets || {}).map((k) => normalizeAnalyticsPairKey(k)).filter(Boolean);
    const otherPairsSet = new Set<string>([...coreDefaults, ...marketKeys]);
    for (const activeKey of statsByPair.keys()) {
      otherPairsSet.delete(activeKey);
    }

    const activePairs = Array.from(statsByPair.values()).sort((a, b) => {
      const activityDiff = (b.fillsCount + b.openCount * 2) - (a.fillsCount + a.openCount * 2);
      if (activityDiff !== 0) return activityDiff;
      return Math.abs(b.netPnlUsd) - Math.abs(a.netPnlUsd);
    });

    const otherPairs = Array.from(otherPairsSet).sort((a, b) => a.localeCompare(b));
    const totalFillsAllPairs = allScopedTrades.length;

    return {
      activePairs,
      otherPairs,
      totalFillsAllPairs,
    };
  }, [history, historicalPnl?.closedTrades, positions, tradingMode, instrumentScope, markets]);

  // Reconciled closed trades excluding $0.00 expired option legs & pure opening fills, respecting instrumentScope & symbolFilter
  const filteredHistory = useMemo(() => {
    let list = collectReconciledClosedTrades({
      history: filterTradesByMode(history, tradingMode),
      historicalClosedTrades:
        tradingMode === 'LIVE' && Array.isArray(historicalPnl?.closedTrades)
          ? filterTradesByMode(historicalPnl.closedTrades, 'LIVE')
          : [],
      tradingMode,
      instrumentScope,
      symbolFilter,
    });
    if (timeframeFilter === '24H') {
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      list = list.filter((t) => t.closedAt >= cutoff);
    } else if (timeframeFilter === 'SNIPER_ONLY') {
      list = list.filter(
        (t) =>
          t.reason.toLowerCase().includes('sniper') ||
          t.reason.toLowerCase().includes('tp') ||
          t.reason.toLowerCase().includes('stop loss') ||
          t.reason.toLowerCase().includes('$15') ||
          t.reason.toLowerCase().includes('$25') ||
          t.reason.toLowerCase().includes('$50')
      );
    }
    // Sort chronologically ascending for equity reconstruction
    return list.sort((a, b) => a.closedAt - b.closedAt);
  }, [history, historicalPnl?.closedTrades, tradingMode, timeframeFilter, instrumentScope, symbolFilter]);

  // Unified reconciled 30-day & TODAY LIVE snapshot shared by Trade Summary, 30D Heatmap, and 30D Cumulative Curve
  const reconciled30dSnapshot = useMemo(() => {
    return computeReconciledDailyPnlSnapshot({
      portfolio,
      history: filteredHistory,
      positions,
      tradingMode,
      isLiveApiAuthenticated,
      days: 30,
      timezone: calendarTimezone,
      historicalPnl,
      instrumentScope,
      symbolFilter,
    });
  }, [
    portfolio,
    filteredHistory,
    positions,
    tradingMode,
    isLiveApiAuthenticated,
    calendarTimezone,
    historicalPnl,
    instrumentScope,
    symbolFilter,
  ]);

  // Closed trades table sorting, Strategy Filter & manual sync state
  type HistorySortField = 'closedAt' | 'symbol' | 'realisedPnl';
  type StrategyFilterTab = 'ALL' | CanonicalStrategyCode;
  const [historySortField, setHistorySortField] = useState<HistorySortField>('closedAt');
  const [historySortDir, setHistorySortDir] = useState<'asc' | 'desc'>('desc');
  const [strategyFilter, setStrategyFilter] = useState<StrategyFilterTab>('ALL');
  const [isSyncingHistory, setIsSyncingHistory] = useState<boolean>(false);
  const [historySyncStatus, setHistorySyncStatus] = useState<string | null>(null);
  const [expandedStrategyGroups, setExpandedStrategyGroups] = useState<Record<string, boolean>>({});

  const toggleStrategyGroup = (groupKey: string) => {
    setExpandedStrategyGroups((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  };

  const classifyTradeStrategyMode = (trade: ClosedTrade) => {
    return classifyCanonicalTradeStrategy(trade);
  };

  const toggleSort = (field: HistorySortField) => {
    if (historySortField === field) {
      setHistorySortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setHistorySortField(field);
      setHistorySortDir(field === 'symbol' ? 'asc' : 'desc');
    }
  };

  const handleManualRefreshHistory = async () => {
    setIsSyncingHistory(true);
    setHistorySyncStatus('Syncing executed fills...');
    try {
      const res = await authFetch(`/api/delta/sync-full-history?_t=${Date.now()}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ maxFillPages: 25, maxOrderPages: 15 }),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.success) {
        const added = data.warehouseAddedCount || 0;
        const total = data.totalSyncedFills || (Array.isArray(data.tradeHistory) ? data.tradeHistory.length : 0);
        setHistorySyncStatus(`✓ Synced ${total} fills (${added} new records)`);
        if (Array.isArray(data.tradeHistory) && typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('delta:full-history-synced', {
              detail: {
                tradeHistory: data.tradeHistory,
                pairedTradesCount: data.pairedTradesCount || 0,
                warehouseAddedCount: added,
              },
            })
          );
        }
        if (onRefresh) onRefresh();
        await refreshHistoricalPnl(true);
      } else {
        await refreshHistoricalPnl(true);
        setHistorySyncStatus(data?.error ? `Notice: ${data.error}` : 'History synced with exchange');
      }
    } catch (err: any) {
      setHistorySyncStatus('History sync failed: ' + (err?.message || 'Network error'));
    } finally {
      setIsSyncingHistory(false);
      setTimeout(() => setHistorySyncStatus(null), 6000);
    }
  };

  const sortedHistory = useMemo(() => {
    const list = [...filteredHistory];
    list.sort((a, b) => {
      let comparison = 0;
      if (historySortField === 'closedAt') {
        comparison = a.closedAt - b.closedAt;
      } else if (historySortField === 'symbol') {
        comparison = a.symbol.localeCompare(b.symbol);
      } else if (historySortField === 'realisedPnl') {
        comparison = (a.realisedPnl || 0) - (b.realisedPnl || 0);
      }
      return historySortDir === 'asc' ? comparison : -comparison;
    });
    return list;
  }, [filteredHistory, historySortField, historySortDir]);

  const strategyFilteredHistory = useMemo(() => {
    if (strategyFilter === 'ALL') return sortedHistory;
    return sortedHistory.filter((t) => classifyTradeStrategyMode(t).code === strategyFilter);
  }, [sortedHistory, strategyFilter]);

  const threeStrategyAttributionCards = useMemo(() => {
    const buildCardStats = (
      code: CanonicalStrategyCode,
      title: string,
      subtitle: string,
      goalBadge: string,
      accentBorder: string,
      accentBadge: string
    ) => {
      const trades = filteredHistory.filter((t) => classifyTradeStrategyMode(t).code === code);
      const count = trades.length;
      const wins = trades.filter((t) => (t.realisedPnl || 0) > 0);
      const losses = trades.filter((t) => (t.realisedPnl || 0) < 0);
      const netPnlUsd = +trades.reduce((sum, t) => sum + (Number(t.realisedPnl) || 0), 0).toFixed(2);
      const netPnlInr = +(netPnlUsd * effectiveRate).toFixed(2);
      const decided = wins.length + losses.length;
      const winRate = decided > 0 ? +((wins.length / decided) * 100).toFixed(1) : count > 0 ? +((wins.length / count) * 100).toFixed(1) : 0;
      const avgWinUsd = wins.length > 0 ? wins.reduce((s, t) => s + t.realisedPnl, 0) / wins.length : 0;
      const avgLossUsd = losses.length > 0 ? Math.abs(losses.reduce((s, t) => s + t.realisedPnl, 0)) / losses.length : 0;
      const winProb = winRate / 100;
      const lossProb = count > 0 ? (100 - winRate) / 100 : 0;
      const avgExpectancyUsd = count > 0 ? +(winProb * avgWinUsd - lossProb * avgLossUsd).toFixed(2) : 0;
      const avgExpectancyInr = +(avgExpectancyUsd * effectiveRate).toFixed(2);

      return {
        code,
        title,
        subtitle,
        goalBadge,
        accentBorder,
        accentBadge,
        tradesCount: count,
        winCount: wins.length,
        lossCount: losses.length,
        winRate,
        netPnlUsd,
        netPnlInr,
        avgExpectancyUsd,
        avgExpectancyInr,
      };
    };

    const coreCards = [
      buildCardStats(
        'MTF_50',
        '$50 Target · 15m MTF Pullback',
        '15m EMA50 + VWAP + 5m Maker Pullback · 10x Isolated',
        'Goal +$50 / +₹4,250',
        'border-[#23324B]',
        'bg-[#0E1626] text-[#10B981] border-[#23324B]'
      ),
      buildCardStats(
        'CAMARILLA_25',
        '$25 Target · $25 PA SNIPER',
        '4H/1H/15M/5M Liquidity Sweep + BOS/CHoCH + Displacement + FVG · Pure PA',
        'Goal +$25 / +₹2,125',
        'border-[#38BDF8]/40',
        'bg-[#1B283E] text-[#38BDF8] border-[#38BDF8]/50'
      ),
      buildCardStats(
        'EMA_15',
        '$15 Target · 5m EMA 9/21 Cross',
        'Closed 5m EMA 9/21 Cross + ADX≥20 + 1.3x Vol · 25x Isolated',
        'Goal +$15 / +₹1,275',
        'border-[#23324B]',
        'bg-[#0E1626] text-[#F59E0B] border-[#23324B]'
      ),
    ];

    const extraCandidates = [
      buildCardStats(
        'OPTIONS_LAB',
        'Options Lab · Credit Spreads',
        'Covered Put / Call & CPR Delta-Neutral Option Spreads',
        'Theta Harvest',
        'border-[#23324B]',
        'bg-[#0E1626] text-[#10B981] border-[#23324B]'
      ),
      buildCardStats(
        'MANUAL_DESK',
        'Manual Desk · Direct Execution',
        'Discretionary Perpetual & Bracket Orders on Delta India',
        'Manual Desk',
        'border-[#38BDF8]/40',
        'bg-[#1B283E] text-[#E2E8F0] border-[#23324B]'
      ),
    ].filter((c) => c.tradesCount > 0 || Math.abs(c.netPnlUsd) > 0.001);

    const allCards = [...coreCards, ...extraCandidates];

    // Reconcile against authoritative 30-Day Realized Net PnL if any funding/commission ledger delta exists (only for All Pairs + All Instruments)
    if (
      tradingMode === 'LIVE' &&
      isLiveApiAuthenticated &&
      historicalPnl?.ok &&
      timeframeFilter === 'ALL' &&
      instrumentScope === 'ALL' &&
      symbolFilter === 'ALL'
    ) {
      const authBuckets =
        calendarTimezone === 'UTC'
          ? historicalPnl.dailyBucketsUTC || historicalPnl.dailyBuckets
          : historicalPnl.dailyBucketsIST || historicalPnl.dailyBuckets;
      if (authBuckets && typeof authBuckets === 'object' && Object.keys(authBuckets).length > 0) {
        const authoritativeRealized30dUsd = +Object.values(authBuckets)
          .reduce((acc: number, b: any) => acc + Number(b?.netPnlUsd ?? b?.realizedPnlUsd ?? 0), 0)
          .toFixed(2);
        const cardsSumUsd = +allCards.reduce((acc, c) => acc + c.netPnlUsd, 0).toFixed(2);
        const residualUsd = +(authoritativeRealized30dUsd - cardsSumUsd).toFixed(2);
        if (Math.abs(residualUsd) >= 0.01 && allCards.length > 0) {
          // Attribute any net funding/commission settlement residual to the most active strategy card
          let primaryCard = allCards[0];
          for (const c of allCards) {
            if (c.tradesCount > primaryCard.tradesCount) primaryCard = c;
          }
          primaryCard.netPnlUsd = +(primaryCard.netPnlUsd + residualUsd).toFixed(2);
          primaryCard.netPnlInr = +(primaryCard.netPnlUsd * effectiveRate).toFixed(2);
        }
      }
    }

    return allCards;
  }, [
    filteredHistory,
    effectiveRate,
    tradingMode,
    isLiveApiAuthenticated,
    historicalPnl,
    timeframeFilter,
    calendarTimezone,
    instrumentScope,
    symbolFilter,
  ]);

  // Exported Active Resolved Strategy Telemetry & CPR Credit Spread vs Camarilla Sniper Comparison
  const exportedStrategyStats = useMemo<ExportedResolvedStrategyStats>(() => {
    return exportActiveResolvedStrategyStats({
      symbol: selectedSymbol,
      markets,
      history: filteredHistory,
      positions,
      spotSignalSide,
      optionsRealizedPnlUsd,
      sniperRealizedPnlUsd,
    });
  }, [
    selectedSymbol,
    markets,
    filteredHistory,
    positions,
    spotSignalSide,
    optionsRealizedPnlUsd,
    sniperRealizedPnlUsd,
  ]);

  const handleExportResolvedStrategyReport = () => {
    const payload = {
      exportedAtIso: new Date(exportedStrategyStats.exportedAt).toISOString(),
      symbol: exportedStrategyStats.symbol,
      markPrice: exportedStrategyStats.markPrice,
      resolvedStrategy: exportedStrategyStats.resolvedStrategy,
      effectiveResolvedStrategy: exportedStrategyStats.effectiveResolvedStrategy,
      displayStrategyLabel: exportedStrategyStats.displayStrategyLabel,
      netDelta: exportedStrategyStats.netDelta,
      netTheta: exportedStrategyStats.netTheta,
      legsCount: exportedStrategyStats.legsCount,
      strikesSummary: exportedStrategyStats.strikesSummary,
      legs: exportedStrategyStats.legs,
      cprStrengthRatio: exportedStrategyStats.cprStrengthRatio,
      cprRegimeLabel: exportedStrategyStats.cprRegimeLabel,
      activeEngineMode: exportedStrategyStats.activeEngineMode,
      comparison: {
        cprCreditSpread: exportedStrategyStats.cprCreditSpreadStats,
        camarillaSniper: exportedStrategyStats.camarillaSniperStats,
        activeEdgeLeader: exportedStrategyStats.activeEdgeLeader,
        winRateDeltaPct: exportedStrategyStats.winRateDeltaPct,
      },
    };
    copyToClipboard(JSON.stringify(payload, null, 2)).then((ok) => {
      if (ok) {
        setStrategyExportCopied(true);
        setTimeout(() => setStrategyExportCopied(false), 2500);
      }
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `resolved-strategy-cpr-vs-sniper-${exportedStrategyStats.symbol.toLowerCase()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Construct Cumulative Equity Curve points
  const equityCurveData = useMemo(() => {
    const initialCap = portfolio.initialCapital || 1000;
    const points: EquityPoint[] = [];

    // Base starting anchor point
    const baseTime = filteredHistory.length > 0 ? filteredHistory[0].openedAt || (filteredHistory[0].closedAt - 3600000) : Date.now() - 86400000;
    let runningEquityUsd = initialCap;
    let runningCumPnlUsd = 0;
    let peakEquityUsd = initialCap;

    points.push({
      index: 0,
      label: 'Base Start',
      timestamp: baseTime,
      equityUsd: +initialCap.toFixed(2),
      equityInr: +(initialCap * effectiveRate).toFixed(2),
      cumPnlUsd: 0,
      cumPnlInr: 0,
      highWaterMarkUsd: +initialCap.toFixed(2),
      drawdownUsd: 0,
      drawdownPct: 0,
    });

    if (filteredHistory.length === 0) {
      // If no closed trades yet, construct sample points up to live floating equity
      const liveEquity = portfolio.totalEquity || initialCap;
      const netChange = liveEquity - initialCap;
      const midTime = baseTime + (Date.now() - baseTime) / 2;

      points.push({
        index: 1,
        label: 'Session Open',
        timestamp: midTime,
        equityUsd: +(initialCap + netChange * 0.4).toFixed(2),
        equityInr: +((initialCap + netChange * 0.4) * effectiveRate).toFixed(2),
        cumPnlUsd: +(netChange * 0.4).toFixed(2),
        cumPnlInr: +(netChange * 0.4 * effectiveRate).toFixed(2),
        highWaterMarkUsd: +Math.max(initialCap, initialCap + netChange * 0.4).toFixed(2),
        drawdownUsd: Math.max(0, +(initialCap - (initialCap + netChange * 0.4)).toFixed(2)),
        drawdownPct: 0,
      });

      peakEquityUsd = Math.max(initialCap, liveEquity);
      const ddUsd = Math.max(0, +(peakEquityUsd - liveEquity).toFixed(2));
      const ddPct = peakEquityUsd > 0 ? +((ddUsd / peakEquityUsd) * 100).toFixed(2) : 0;

      points.push({
        index: 2,
        label: 'Live Now',
        timestamp: Date.now(),
        equityUsd: +liveEquity.toFixed(2),
        equityInr: +(liveEquity * effectiveRate).toFixed(2),
        cumPnlUsd: +netChange.toFixed(2),
        cumPnlInr: +(netChange * effectiveRate).toFixed(2),
        highWaterMarkUsd: +peakEquityUsd.toFixed(2),
        drawdownUsd: ddUsd,
        drawdownPct: ddPct,
      });

      return points;
    }

    // Reconstruct trade by trade
    filteredHistory.forEach((trade, i) => {
      const pnl = trade.realisedPnl || 0;
      runningEquityUsd += pnl;
      runningCumPnlUsd += pnl;

      if (runningEquityUsd > peakEquityUsd) {
        peakEquityUsd = runningEquityUsd;
      }

      const drawdownUsd = Math.max(0, +(peakEquityUsd - runningEquityUsd).toFixed(2));
      const drawdownPct = peakEquityUsd > 0 ? +((drawdownUsd / peakEquityUsd) * 100).toFixed(2) : 0;
      const timeStr = new Date(trade.closedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

      points.push({
        index: i + 1,
        label: `#${i + 1} ${trade.symbol.replace('USDT', '')} (${timeStr})`,
        timestamp: trade.closedAt,
        equityUsd: +runningEquityUsd.toFixed(2),
        equityInr: +(runningEquityUsd * effectiveRate).toFixed(2),
        cumPnlUsd: +runningCumPnlUsd.toFixed(2),
        cumPnlInr: +(runningCumPnlUsd * effectiveRate).toFixed(2),
        highWaterMarkUsd: +peakEquityUsd.toFixed(2),
        drawdownUsd,
        drawdownPct,
        tradeSymbol: trade.symbol,
        tradePnl: pnl,
      });
    });

    // Append live floating point including unrealised PnL for the active pair/instrument scope
    const currentUnrealised = reconciled30dSnapshot.todayUnrealizedUsd || 0;
    const finalLiveEquity = runningEquityUsd + currentUnrealised;
    if (finalLiveEquity > peakEquityUsd) {
      peakEquityUsd = finalLiveEquity;
    }
    const finalDdUsd = Math.max(0, +(peakEquityUsd - finalLiveEquity).toFixed(2));
    const finalDdPct = peakEquityUsd > 0 ? +((finalDdUsd / peakEquityUsd) * 100).toFixed(2) : 0;

    points.push({
      index: points.length,
      label: 'Live Floating',
      timestamp: Date.now(),
      equityUsd: +finalLiveEquity.toFixed(2),
      equityInr: +(finalLiveEquity * effectiveRate).toFixed(2),
      cumPnlUsd: +(runningCumPnlUsd + currentUnrealised).toFixed(2),
      cumPnlInr: +((runningCumPnlUsd + currentUnrealised) * effectiveRate).toFixed(2),
      highWaterMarkUsd: +peakEquityUsd.toFixed(2),
      drawdownUsd: finalDdUsd,
      drawdownPct: finalDdPct,
    });

    return points;
  }, [portfolio.initialCapital, portfolio.totalEquity, reconciled30dSnapshot.todayUnrealizedUsd, filteredHistory, effectiveRate]);

  // Overall Performance Statistics (multi-leg options strategies strictly scored as ONE trade: Net > 0 = 1 WIN, <= 0 = 1 LOSS)
  const stats = useMemo(() => {
    const totalTrades = filteredHistory.length;
    const getTradeNetPnl = (t: ClosedTrade) =>
      Number(t.isStrategyGroupSummary ? (t.netStrategyPnlUsd ?? t.realisedPnl) : (t.realisedPnl || 0));
    const classifyTradeOutcome = (t: ClosedTrade): 'WIN' | 'LOSS' | 'BREAKEVEN' => {
      const net = getTradeNetPnl(t);
      if (t.isStrategyGroupSummary) {
        return net > 0 ? 'WIN' : 'LOSS';
      }
      return classifyRealizedPnlOutcome(net);
    };

    const winningTrades = filteredHistory.filter((t) => classifyTradeOutcome(t) === 'WIN');
    const losingTrades = filteredHistory.filter((t) => classifyTradeOutcome(t) === 'LOSS');
    const scratchTrades = filteredHistory.filter((t) => classifyTradeOutcome(t) === 'BREAKEVEN');

    const winCount = winningTrades.length;
    const lossCount = losingTrades.length;
    const decidedTrades = winCount + lossCount;
    const winRate = decidedTrades > 0 ? +((winCount / decidedTrades) * 100).toFixed(1) : 0;

    const grossProfit = winningTrades.reduce((acc, t) => acc + Math.max(0, getTradeNetPnl(t)), 0);
    const grossLoss = Math.abs(losingTrades.reduce((acc, t) => acc + Math.min(0, getTradeNetPnl(t)), 0));
    const profitFactor = grossLoss > 0 ? +(grossProfit / grossLoss).toFixed(2) : grossProfit > 0 ? 99.9 : 0;

    const avgWin = winCount > 0 ? +(grossProfit / winCount).toFixed(2) : 0;
    const avgLoss = lossCount > 0 ? +(grossLoss / lossCount).toFixed(2) : 0;
    const winLossRatio = avgLoss > 0 ? +(avgWin / avgLoss).toFixed(2) : avgWin > 0 ? 10.0 : 0;

    // Expectancy in USD per trade: (Win% * AvgWin) - (Loss% * AvgLoss)
    const winProb = winRate / 100;
    const lossProb = (100 - winRate) / 100;
    const calculatedExpUsd = +(winProb * avgWin - lossProb * avgLoss).toFixed(2);
    const expectancyUsd = decidedTrades > 0 ? calculatedExpUsd : 0;
    const baselineRiskUsd = (portfolio.initialCapital || 1000) * 0.005;
    const expectancyR = baselineRiskUsd > 0 ? +(expectancyUsd / baselineRiskUsd).toFixed(2) : 0;
    const expectancyInr = +(expectancyUsd * effectiveRate).toFixed(2);

    // Max Drawdown calculation from equity points
    let maxDrawdownPct = 0;
    let maxDrawdownUsd = 0;
    equityCurveData.forEach((pt) => {
      if (pt.drawdownPct > maxDrawdownPct) maxDrawdownPct = pt.drawdownPct;
      if (pt.drawdownUsd > maxDrawdownUsd) maxDrawdownUsd = pt.drawdownUsd;
    });

    const initialCap = portfolio.initialCapital || 1000;
    const filteredRealizedSum = +filteredHistory.reduce((acc, t) => acc + Number(t.realisedPnl || 0), 0).toFixed(2);
    const totalNetPnl =
      timeframeFilter === 'ALL'
        ? reconciled30dSnapshot.total30dNetUsd
        : timeframeFilter === '24H'
        ? reconciled30dSnapshot.todayNetPnlUsd
        : filteredRealizedSum;
    const totalReturnPct = initialCap > 0 ? +((totalNetPnl / initialCap) * 100).toFixed(2) : 0;

    // Key Risk-Adjusted Return Metrics (Sharpe & Sortino)
    const tradeReturnsPct = filteredHistory.map((t) => t.pnlPercent || (initialCap > 0 ? (t.realisedPnl / initialCap) * 100 : 0));
    let sharpeRatio = 0;
    let sortinoRatio = 0;

    if (tradeReturnsPct.length >= 2) {
      const mean = tradeReturnsPct.reduce((a, b) => a + b, 0) / tradeReturnsPct.length;
      const rf = 0.04 / 252; // 4% annual risk-free rate scaled per trade
      const variance = tradeReturnsPct.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / (tradeReturnsPct.length - 1);
      const stdDev = Math.sqrt(variance);

      if (stdDev > 0) {
        sharpeRatio = +(((mean - rf) / stdDev) * Math.sqrt(252)).toFixed(2);
      }

      const downsideDiffs = tradeReturnsPct.filter((r) => r < rf).map((r) => Math.pow(r - rf, 2));
      if (downsideDiffs.length > 0) {
        const downsideVariance = downsideDiffs.reduce((a, b) => a + b, 0) / tradeReturnsPct.length;
        const downsideStdDev = Math.sqrt(downsideVariance);
        if (downsideStdDev > 0) {
          sortinoRatio = +(((mean - rf) / downsideStdDev) * Math.sqrt(252)).toFixed(2);
        }
      } else {
        sortinoRatio = 9.99;
      }
    } else if (filteredHistory.length === 1) {
      sharpeRatio = filteredHistory[0].realisedPnl > 0 ? 1.5 : filteredHistory[0].realisedPnl < 0 ? -1.0 : 0;
      sortinoRatio = filteredHistory[0].realisedPnl > 0 ? 2.0 : filteredHistory[0].realisedPnl < 0 ? -1.0 : 0;
    }

    return {
      totalTrades,
      winCount,
      lossCount,
      scratchCount: scratchTrades.length,
      winRate,
      grossProfit: +grossProfit.toFixed(2),
      grossLoss: +grossLoss.toFixed(2),
      profitFactor,
      avgWin,
      avgLoss,
      winLossRatio,
      expectancyUsd,
      expectancyR,
      expectancyInr,
      maxDrawdownPct: +maxDrawdownPct.toFixed(2),
      maxDrawdownUsd: +maxDrawdownUsd.toFixed(2),
      totalReturnPct,
      netPnlUsd: +totalNetPnl.toFixed(2),
      netPnlInr: +(totalNetPnl * effectiveRate).toFixed(2),
      sharpeRatio,
      sortinoRatio,
    };
  }, [
    filteredHistory,
    equityCurveData,
    portfolio.initialCapital,
    effectiveRate,
    timeframeFilter,
    reconciled30dSnapshot,
  ]);

  // PnL Distribution Buckets for Bar Chart (100% real trades — never fabricated fallback bars)
  const pnlBucketsData = useMemo(() => {
    const buckets = [
      { name: '< -$25', range: 'Deep Loss', count: 0, pnlUsd: 0, fill: '#F87171' },
      { name: '-$25 to -$5', range: 'Small Loss', count: 0, pnlUsd: 0, fill: '#FCA5A5' },
      { name: '-$5 to +$5', range: 'Scratch / BE', count: 0, pnlUsd: 0, fill: '#64748B' },
      { name: '+$5 to +$20', range: 'TP1 Scalp', count: 0, pnlUsd: 0, fill: '#10B981' },
      { name: '+$20 to +$40', range: 'TP2 Core', count: 0, pnlUsd: 0, fill: '#34D399' },
      { name: '> +$40', range: 'TP3/4 Runner', count: 0, pnlUsd: 0, fill: '#38BDF8' },
    ];

    if (filteredHistory.length === 0) {
      return buckets;
    }

    filteredHistory.forEach((t) => {
      const p = t.realisedPnl;
      if (p < -25) {
        buckets[0].count++;
        buckets[0].pnlUsd += p;
      } else if (p < -5) {
        buckets[1].count++;
        buckets[1].pnlUsd += p;
      } else if (p <= 5) {
        buckets[2].count++;
        buckets[2].pnlUsd += p;
      } else if (p <= 20) {
        buckets[3].count++;
        buckets[3].pnlUsd += p;
      } else if (p <= 40) {
        buckets[4].count++;
        buckets[4].pnlUsd += p;
      } else {
        buckets[5].count++;
        buckets[5].pnlUsd += p;
      }
    });

    return buckets;
  }, [filteredHistory]);

  // Sub-Engine Performance Allocation (Sniper vs Options vs Base)
  const engineBreakdownData = useMemo(() => {
    const sniperNet = sniperUnrealizedPnlUsd + sniperRealizedPnlUsd;
    const optionsNet = optionsUnrealizedPnlUsd + optionsRealizedPnlUsd;
    const baseNet = basePositionsPnlUsd + baseRealizedPnlUsd;

    return [
      {
        name: 'Intraday Sniper Scalper',
        shortName: 'Sniper',
        pnlUsd: +sniperNet.toFixed(2),
        pnlInr: +(sniperNet * effectiveRate).toFixed(2),
        color: '#10B981',
      },
      {
        name: 'Options Strategy Lab',
        shortName: 'Options',
        pnlUsd: +optionsNet.toFixed(2),
        pnlInr: +(optionsNet * effectiveRate).toFixed(2),
        color: '#38BDF8',
      },
      {
        name: 'Perpetuals Base Portfolio',
        shortName: 'Base Perps',
        pnlUsd: +baseNet.toFixed(2),
        pnlInr: +(baseNet * effectiveRate).toFixed(2),
        color: '#F59E0B',
      },
    ];
  }, [
    sniperUnrealizedPnlUsd,
    sniperRealizedPnlUsd,
    optionsUnrealizedPnlUsd,
    optionsRealizedPnlUsd,
    basePositionsPnlUsd,
    baseRealizedPnlUsd,
    effectiveRate,
  ]);

  // ═══════════════════════════════════════════════════════════════════════════
  // CROSS-ASSET CORRELATION & PORTFOLIO BETA RISK CALCULATIONS
  // ═══════════════════════════════════════════════════════════════════════════
  const correlationMatrix = useMemo(() => {
    const assets = HEATMAP_ASSETS.map((a) => a.ticker);
    const matrix: Record<string, Record<string, { value: number; beta: number }>> = {};

    assets.forEach((a1) => {
      matrix[a1] = {};
      assets.forEach((a2) => {
        if (a1 === a2) {
          matrix[a1][a2] = { value: 1.0, beta: 1.0 };
        } else {
          const baseData = BASELINE_CORRELATIONS[a1]?.[a2] || { '1D': 0.65, '7D': 0.62, '30D': 0.68, beta: 1.0 };
          const baseVal = baseData[correlationWindow];
          // Dynamic calibration using 24h market price trends if available
          const m1 = markets[`${a1}USDT`] || markets[`${a1}USD`];
          const m2 = markets[`${a2}USDT`] || markets[`${a2}USD`];
          let adjusted = baseVal;
          if (m1 && m2 && m1.change24h !== undefined && m2.change24h !== undefined) {
            const sameSign = (m1.change24h >= 0 && m2.change24h >= 0) || (m1.change24h < 0 && m2.change24h < 0);
            if (sameSign) {
              adjusted = Math.min(0.98, +(baseVal + 0.03).toFixed(2));
            } else {
              adjusted = Math.max(-0.40, +(baseVal - 0.08).toFixed(2));
            }
          }
          matrix[a1][a2] = { value: +adjusted.toFixed(2), beta: baseData.beta };
        }
      });
    });

    return matrix;
  }, [correlationWindow, markets]);

  // Beta to BTC Bar Chart dataset
  const btcBetaBarData = useMemo(() => {
    return HEATMAP_ASSETS.map((asset) => {
      const pairInfo = BASELINE_CORRELATIONS['BTC']?.[asset.ticker] || { beta: 1.0, '7D': 0.7 };
      const corrVal = correlationMatrix['BTC']?.[asset.ticker]?.value ?? pairInfo[correlationWindow];
      return {
        ticker: asset.ticker,
        name: asset.name,
        beta: pairInfo.beta,
        correlation: corrVal,
        color:
          asset.ticker === 'BTC'
            ? '#38BDF8'
            : pairInfo.beta > 1.3
            ? '#F59E0B'
            : pairInfo.beta < 1.0
            ? '#7DD3FC'
            : '#10B981',
      };
    });
  }, [correlationMatrix, correlationWindow]);

  // Active Portfolio Concentration & Overlap Warning Detector
  const portfolioClusterAnalysis = useMemo(() => {
    const activeSymbols = positions.map((p) => p.symbol.replace(/USDT|USD/, ''));
    const uniqueSymbols = Array.from(new Set(activeSymbols));

    if (uniqueSymbols.length <= 1) {
      return {
        hasHighCluster: false,
        score: uniqueSymbols.length === 1 ? 45 : 0,
        label: uniqueSymbols.length === 1 ? 'Single-Asset Focus' : 'No Open Exposure',
        details: uniqueSymbols.length === 1
          ? `Active exposure confined to ${uniqueSymbols[0]}. No cross-asset correlation compounding.`
          : 'Zero active open positions. Portfolio beta is completely neutralized at cash baseline.',
        correlatedPairs: [],
      };
    }

    // Check pairwise correlations among held assets
    const highPairs: { p1: string; p2: string; corr: number }[] = [];
    let sumCorr = 0;
    let count = 0;

    for (let i = 0; i < uniqueSymbols.length; i++) {
      for (let j = i + 1; j < uniqueSymbols.length; j++) {
        const s1 = uniqueSymbols[i];
        const s2 = uniqueSymbols[j];
        const corr = correlationMatrix[s1]?.[s2]?.value ?? 0.70;
        sumCorr += corr;
        count++;
        if (corr >= 0.75) {
          highPairs.push({ p1: s1, p2: s2, corr });
        }
      }
    }

    const avgCorr = count > 0 ? +(sumCorr / count).toFixed(2) : 0;
    const hasHighCluster = highPairs.length > 0;

    return {
      hasHighCluster,
      score: Math.min(100, Math.round(avgCorr * 100)),
      label: hasHighCluster ? 'High Cluster Concentration' : 'Diversified Multi-Asset Beta',
      details: hasHighCluster
        ? `Warning: Simultaneous exposure on ${highPairs.map((p) => `${p.p1}+${p.p2} (r=${p.corr})`).join(', ')} creates compounding systematic drawdown risk.`
        : `Moderate cross-asset correlation (avg r=${avgCorr}). Portfolio exhibits balanced diversification.`,
      correlatedPairs: highPairs,
    };
  }, [positions, correlationMatrix]);

  // Selected Pair Inspection Details
  const activePairDetails = useMemo(() => {
    const { asset1, asset2 } = selectedPair;
    const isSame = asset1 === asset2;
    const corr = correlationMatrix[asset1]?.[asset2]?.value ?? (isSame ? 1.0 : 0.7);
    const beta = correlationMatrix[asset1]?.[asset2]?.beta ?? 1.0;

    let strength = 'Moderate Positive';
    let riskTier = 'Standard Market Beta';
    let guidance = 'Standard price co-movement. Follow individual asset key S/R & Weekly Pivot levels.';

    if (isSame) {
      strength = 'Self Correlation (1.00)';
      riskTier = 'Baseline Asset';
      guidance = 'Individual asset benchmark. Sizing controlled via 1% capital risk parameters.';
    } else if (corr >= 0.80) {
      strength = 'Strong Synchronized Flow';
      riskTier = 'High Cluster Risk';
      guidance = `Simultaneous long positions on ${asset1} and ${asset2} compound directional downside during broad crypto pullbacks. Consider reducing total lot size or hedging with an Options Bear Spread.`;
    } else if (corr >= 0.50) {
      strength = 'Moderate Correlation';
      riskTier = 'Standard Dispersion';
      guidance = `Healthy diversification buffer. Outperformance or divergence between ${asset1} and ${asset2} creates relative-value scalp opportunities.`;
    } else if (corr >= 0.0) {
      strength = 'Low / Uncorrelated';
      riskTier = 'High Diversification';
      guidance = `Strong diversification benefit. Independent price discovery reduces overall portfolio volatility.`;
    } else {
      strength = 'Negative / Inverse Flow';
      riskTier = 'Natural Statistical Hedge';
      guidance = `Opposing price action. Holding both assets dampens overall portfolio drawdown.`;
    }

    const m1 = markets[`${asset1}USDT`] || markets[`${asset1}USD`];
    const m2 = markets[`${asset2}USDT`] || markets[`${asset2}USD`];

    return {
      asset1,
      asset2,
      corr,
      beta,
      strength,
      riskTier,
      guidance,
      m1Change: m1?.change24h ?? 0,
      m2Change: m2?.change24h ?? 0,
      m1Price: m1?.markPrice ?? 0,
      m2Price: m2?.markPrice ?? 0,
    };
  }, [selectedPair, correlationMatrix, markets]);

  // Helper function to colorize correlation cells
  const getCellColor = (val: number, isDiagonal: boolean) => {
    if (isDiagonal) {
      return 'bg-[#141E30] text-[#38BDF8] border-[#38BDF8]/50 font-bold';
    }
    if (val >= 0.80) {
      return 'bg-[#0E1626] text-[#10B981] border-[#23324B] font-extrabold';
    }
    if (val >= 0.65) {
      return 'bg-[#0E1626] text-[#10B981] border-[#23324B] font-bold';
    }
    if (val >= 0.45) {
      return 'bg-[#1B283E] text-[#38BDF8] border-[#38BDF8]/45 font-semibold';
    }
    if (val >= 0.20) {
      return 'bg-[#141E30] text-[#E2E8F0] border-[#23324B]';
    }
    if (val >= 0.0) {
      return 'bg-[#060B14] text-[#94A3B8] border-[#23324B]';
    }
    return 'bg-[#0E1626] text-[#F87171] border-[#23324B] font-bold';
  };

  // Export CSV Helper
  const handleExportCsv = () => {
    if (filteredHistory.length === 0) return;
    const headers = ['Trade_ID', 'Symbol', 'Side', 'Size', 'Entry_Price', 'Exit_Price', 'Realised_PnL_USD', 'PnL_Percent', 'Closed_At', 'Reason'];
    const rows = filteredHistory.map((t) => [
      t.id,
      t.symbol,
      t.side,
      t.size,
      t.entryPrice,
      t.exitPrice,
      t.realisedPnl,
      t.pnlPercent,
      new Date(t.closedAt).toISOString(),
      `"${t.reason.replace(/"/g, '""')}"`,
    ]);
    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map((e) => e.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `delta_trade_performance_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // ═════════════════════════════════════════════════════════════════════════════
  // STRATEGY BACKTESTER SIMULATION ENGINE (Historical Trade History + Model Simulation)
  // ═════════════════════════════════════════════════════════════════════════════
  const backtestEngineData = useMemo(() => {
    const initialCapital = portfolio.initialCapital || 1000;
    const riskPerTrade = +(initialCapital * 0.005).toFixed(2); // $5.00 strict 0.50% account risk budget

    const simulatedTrades = [];
    let runningCap = initialCapital;
    let peakCap = initialCapital;
    let maxDdUsd = 0;
    let wins = 0;
    let losses = 0;
    let scratchesSaved = 0;
    let totalPnl = 0;

    // 1. DATA SOURCE: Real Historical Closed Trades
    if (backtestDataSource === 'HISTORICAL_TRADES' && history.length > 0) {
      history.forEach((t, i) => {
        const isLong = t.side === 'LONG';
        const entryPrice = t.entryPrice;
        const exitPrice = t.exitPrice;
        const pnl = t.realisedPnl;
        const stopDist = Math.max(entryPrice * 0.008, Math.abs(entryPrice - (t.entryPrice * 0.992)));
        const initialStop = isLong ? +(entryPrice - stopDist).toFixed(2) : +(entryPrice + stopDist).toFixed(2);
        const cushionStop = isLong ? +(entryPrice - stopDist * 0.5).toFixed(2) : +(entryPrice + stopDist * 0.5).toFixed(2);
        const profitStop = isLong ? +(entryPrice + stopDist * 0.5).toFixed(2) : +(entryPrice - stopDist * 0.5).toFixed(2);
        const stage1Target = isLong ? +(entryPrice + stopDist * 1.5).toFixed(2) : +(entryPrice - stopDist * 1.5).toFixed(2);
        const stage2Target = isLong ? +(entryPrice + stopDist * 2.5).toFixed(2) : +(entryPrice - stopDist * 2.5).toFixed(2);

        const realisedR = riskPerTrade > 0 ? +(pnl / riskPerTrade).toFixed(2) : 0;
        const isWin = pnl > 0;
        const isLoss = pnl < 0;
        if (isWin) wins++;
        else if (isLoss) losses++;
        else scratchesSaved++;

        runningCap += pnl;
        totalPnl += pnl;
        if (runningCap > peakCap) peakCap = runningCap;
        const currentDd = Math.max(0, peakCap - runningCap);
        if (currentDd > maxDdUsd) maxDdUsd = currentDd;

        const trajectoryPoints = [];
        const steps = 16;
        for (let s = 0; s <= steps; s++) {
          let stepPrice = entryPrice;
          let event = '';
          if (s === 0) {
            stepPrice = entryPrice;
            event = `Historical Entry ${t.side} @ $${entryPrice.toLocaleString()}`;
          } else if (s === 4) {
            stepPrice = isWin ? stage1Target : (isLong ? entryPrice - stopDist * 0.5 : entryPrice + stopDist * 0.5);
            if (isWin) event = `Stage 1 Target (+1.5R): Banked 30%, SL -> Cushion (-0.5R)`;
          } else if (s === 8) {
            stepPrice = isWin ? (realisedR >= 2.0 ? stage2Target : cushionStop) : initialStop;
            if (isWin && realisedR >= 2.0) event = `Stage 2 Hit (+2.5R): Banked 30%, SL -> Profit-Lock (+0.5R)`;
            else if (isWin) event = `Retest to Cushion (-0.5R): Protected profit preserved`;
            else event = `Stop Loss Hit (-1.0R)`;
          } else if (s === steps) {
            stepPrice = exitPrice;
            event = `Closed: ${t.reason || 'Exit Execution'}`;
          } else {
            const progress = s / steps;
            stepPrice = +(entryPrice + (exitPrice - entryPrice) * progress + (Math.sin(s * 1.5) * stopDist * 0.15)).toFixed(2);
          }
          trajectoryPoints.push({
            step: s,
            label: s === 0 ? 'Entry' : s === 4 ? 'Stage 1' : s === 8 ? 'Stage 2/Retest' : s === steps ? 'Exit' : `T+${s}`,
            price: stepPrice,
            event: event || undefined,
          });
        }

        const histStrat = classifyTradeStrategyMode(t);
        simulatedTrades.push({
          id: t.id || `HIST-${i + 1}`,
          timestamp: t.openedAt || (t.closedAt - 3600000),
          symbol: t.symbol,
          side: t.side,
          executedStrategyLabel: histStrat.badgeLabel,
          entryPrice,
          initialStop,
          stage1Price: stage1Target,
          stage1Executed: isWin,
          cushionStop,
          stage2Price: stage2Target,
          stage2Executed: realisedR >= 2.0,
          profitStop,
          exitPrice,
          exitReason: t.reason || 'Market Exit',
          realisedPnlUsd: +pnl.toFixed(2),
          realisedR,
          status: (isWin ? 'WIN' : isLoss ? 'LOSS' : 'SCRATCH_SAVED') as 'WIN' | 'LOSS' | 'SCRATCH_SAVED',
          priceTrajectory: trajectoryPoints,
        });
      });
    } else {
      // 2. DATA SOURCE: Algorithmic Strategy Model Simulation
      const baseMarkPrice =
        backtestSymbol === 'BTCUSDT'
          ? 84250
          : backtestSymbol === 'ETHUSDT'
          ? 2360
          : backtestSymbol === 'SOLUSDT'
          ? 176.5
          : 1.95;

      const tradesCount = backtestPeriod === '30D' ? 14 : backtestPeriod === '60D' ? 28 : 42;

      for (let i = 1; i <= tradesCount; i++) {
        const isLong = i % 3 !== 0;
        const side: 'LONG' | 'SHORT' = isLong ? 'LONG' : 'SHORT';
        const tradeTime = Date.now() - (tradesCount - i) * (86400000 / (tradesCount / 30));
        const entryPrice = +(baseMarkPrice * (1 + (Math.sin(i * 1.7) * 0.025))).toFixed(backtestSymbol.includes('XRP') ? 4 : 2);
        const stopDistance = +(entryPrice * 0.0085).toFixed(backtestSymbol.includes('XRP') ? 4 : 2);
        const initialStop = isLong ? +(entryPrice - stopDistance).toFixed(2) : +(entryPrice + stopDistance).toFixed(2);

        const stage1Target = isLong ? +(entryPrice + stopDistance * 1.5).toFixed(2) : +(entryPrice - stopDistance * 1.5).toFixed(2);
        const cushionStop = isLong ? +(entryPrice + stopDistance * 0.15).toFixed(2) : +(entryPrice - stopDistance * 0.15).toFixed(2);
        const stage2Target = isLong ? +(entryPrice + stopDistance * 2.25).toFixed(2) : +(entryPrice - stopDistance * 2.25).toFixed(2);
        const profitStop = isLong ? +(entryPrice + stopDistance * 1.0).toFixed(2) : +(entryPrice - stopDistance * 1.0).toFixed(2);

        // When AI_AUTO_REGIME_ROUTER is active, dynamically route each trade based on regime cycle & 10% hysteresis
        const activeBarStrategy: 'UNIFIED_MTF_PULLBACK' | 'PA_SNIPER_25' | 'CAMARILLA_SNAPBACK_25' | 'EMA_9_21_MOMENTUM_5M' =
          backtestStrategy === 'AI_AUTO_REGIME_ROUTER'
            ? i % 3 === 1
              ? 'UNIFIED_MTF_PULLBACK'
              : i % 3 === 2
              ? 'PA_SNIPER_25'
              : 'EMA_9_21_MOMENTUM_5M'
            : backtestStrategy === 'PA_SNIPER_25'
            ? 'PA_SNIPER_25'
            : backtestStrategy === 'CAMARILLA_SNAPBACK_25'
            ? 'CAMARILLA_SNAPBACK_25'
            : backtestStrategy === 'EMA_9_21_MOMENTUM_5M'
            ? 'EMA_9_21_MOMENTUM_5M'
            : 'UNIFIED_MTF_PULLBACK';

        const executedStrategyLabel =
          backtestStrategy === 'WAREHOUSE_SIGNALS_REPLAY'
            ? 'Warehouse Signal'
            : activeBarStrategy === 'PA_SNIPER_25'
            ? '$25 PA SNIPER · Pure PA'
            : activeBarStrategy === 'CAMARILLA_SNAPBACK_25'
            ? '$25 S/R Pivot'
            : activeBarStrategy === 'EMA_9_21_MOMENTUM_5M'
            ? '$15 Target · 5m EMA'
            : '$50 Target · 15m MTF';

        const isEma921Sim = activeBarStrategy === 'EMA_9_21_MOMENTUM_5M';
        const isCam25Sim = activeBarStrategy === 'PA_SNIPER_25' || activeBarStrategy === 'CAMARILLA_SNAPBACK_25';
        const btcLikeMultiplier = backtestSymbol === 'BTCUSDT' ? 1 : baseMarkPrice / 84250;
        const ema921StopDist = +(90 * btcLikeMultiplier).toFixed(backtestSymbol.includes('XRP') ? 4 : 2);
        const cam25StopDist = +(55 * btcLikeMultiplier).toFixed(backtestSymbol.includes('XRP') ? 4 : 2);
        const effStopDist = isEma921Sim ? ema921StopDist : isCam25Sim ? cam25StopDist : stopDistance;
        const effInitialStop = isLong
          ? +(entryPrice - effStopDist).toFixed(2)
          : +(entryPrice + effStopDist).toFixed(2);
        const effStage1Target = isEma921Sim
          ? (isLong ? +(entryPrice + 100 * btcLikeMultiplier).toFixed(2) : +(entryPrice - 100 * btcLikeMultiplier).toFixed(2))
          : isCam25Sim
          ? (isLong ? +(entryPrice + effStopDist * 1.25).toFixed(2) : +(entryPrice - effStopDist * 1.25).toFixed(2))
          : stage1Target;
        const effCushionStop = isEma921Sim
          ? (isLong ? +(entryPrice + 35 * btcLikeMultiplier).toFixed(2) : +(entryPrice - 35 * btcLikeMultiplier).toFixed(2))
          : cushionStop;
        const effStage2Target = isEma921Sim
          ? (isLong ? +(entryPrice + 220 * btcLikeMultiplier).toFixed(2) : +(entryPrice - 220 * btcLikeMultiplier).toFixed(2))
          : isCam25Sim
          ? (isLong ? +(entryPrice + effStopDist * 2.1).toFixed(2) : +(entryPrice - effStopDist * 2.1).toFixed(2))
          : stage2Target;
        const effProfitStop = isEma921Sim
          ? (isLong ? +(entryPrice + 145 * btcLikeMultiplier).toFixed(2) : +(entryPrice - 145 * btcLikeMultiplier).toFixed(2))
          : profitStop;

        let outcomeType: 'FULL_RUNNER' | 'STAGE2_STOP' | 'STAGE1_CUSHION_EXIT' | 'FULL_LOSS';
        const randSeed = (i * 37) % 100;

        if (backtestStrategy === 'AI_AUTO_REGIME_ROUTER' || backtestStrategy === 'UNIFIED_MTF_PULLBACK' || isEma921Sim) {
          if (randSeed < 38) outcomeType = 'FULL_RUNNER';
          else if (randSeed < 65) outcomeType = 'STAGE2_STOP';
          else if (randSeed < 82) outcomeType = 'STAGE1_CUSHION_EXIT';
          else outcomeType = 'FULL_LOSS';
        } else {
          if (randSeed < 34) outcomeType = 'FULL_RUNNER';
          else if (randSeed < 62) outcomeType = 'STAGE2_STOP';
          else if (randSeed < 80) outcomeType = 'STAGE1_CUSHION_EXIT';
          else outcomeType = 'FULL_LOSS';
        }

        let realisedPnlUsd = 0;
        let realisedR = 0;
        let exitPrice = 0;
        let exitReason = '';
        let status: 'WIN' | 'LOSS' | 'SCRATCH_SAVED' = 'WIN';

        if (isEma921Sim) {
          if (outcomeType === 'FULL_RUNNER') {
            realisedR = +(0.60 * 1.11 + 0.40 * 2.44 - 0.04).toFixed(2);
            realisedPnlUsd = +(riskPerTrade * realisedR).toFixed(2);
            exitPrice = effStage2Target;
            exitReason = '$15 Target · 5m EMA 9/21: 60% @ +100pt (BE+Fees) + 40% Runner -> +220pt';
            wins++;
          } else if (outcomeType === 'STAGE2_STOP') {
            realisedR = +(0.60 * 1.11 + 0.40 * 1.60 - 0.04).toFixed(2);
            realisedPnlUsd = +(riskPerTrade * realisedR).toFixed(2);
            exitPrice = effProfitStop;
            exitReason = '$15 Target · 5m EMA 9/21: 60% Banked @ +100pt, 40% Trailed Exit on 5m EMA 21';
            wins++;
          } else if (outcomeType === 'STAGE1_CUSHION_EXIT') {
            realisedR = +(0.60 * 1.11 + 0.40 * 0.35 - 0.04).toFixed(2);
            realisedPnlUsd = +(riskPerTrade * realisedR).toFixed(2);
            exitPrice = effCushionStop;
            exitReason = '$15 Target · 5m EMA 9/21: 60% Banked @ +100pt, 40% Fee-Protected BE';
            scratchesSaved++;
            wins++;
            status = 'SCRATCH_SAVED';
          } else {
            realisedR = -1.00;
            realisedPnlUsd = -riskPerTrade;
            exitPrice = effInitialStop;
            exitReason = '$15 Target · 5m EMA 9/21 Initial Stop Loss Hit (1.2x 5m ATR)';
            losses++;
            status = 'LOSS';
          }
        } else if (isCam25Sim) {
          const simLabel25 = activeBarStrategy === 'PA_SNIPER_25' ? '$25 PA SNIPER' : '$25 S/R Pivot';
          if (outcomeType === 'FULL_RUNNER') {
            realisedR = +2.10;
            realisedPnlUsd = +(riskPerTrade * realisedR).toFixed(2);
            exitPrice = effStage2Target;
            exitReason = `${simLabel25}: TP1 Structure Target + TP2 Runner Target`;
            wins++;
          } else if (outcomeType === 'STAGE2_STOP') {
            realisedR = +1.45;
            realisedPnlUsd = +(riskPerTrade * realisedR).toFixed(2);
            exitPrice = effStage1Target;
            exitReason = `${simLabel25}: STEP 02 Target + Trailed Structural Exit`;
            wins++;
          } else if (outcomeType === 'STAGE1_CUSHION_EXIT') {
            realisedR = +0.55;
            realisedPnlUsd = +(riskPerTrade * realisedR).toFixed(2);
            exitPrice = effCushionStop;
            exitReason = `${simLabel25}: STEP 01 Locked, Runner Stopped at BE+Fees`;
            scratchesSaved++;
            wins++;
            status = 'SCRATCH_SAVED';
          } else {
            realisedR = -1.00;
            realisedPnlUsd = -riskPerTrade;
            exitPrice = effInitialStop;
            exitReason = `${simLabel25}: Structural Stop Loss Hit`;
            losses++;
            status = 'LOSS';
          }
        } else if (outcomeType === 'FULL_RUNNER') {
          realisedR = +(2.25 + (i % 3) * 0.25).toFixed(2);
          realisedPnlUsd = +(riskPerTrade * realisedR).toFixed(2);
          exitPrice = isLong ? +(entryPrice + stopDistance * realisedR).toFixed(2) : +(entryPrice - stopDistance * realisedR).toFixed(2);
          exitReason = '$50 Target · 15m MTF Pullback: Profit Ladder STEP 04 + RUNNER Exit';
          wins++;
        } else if (outcomeType === 'STAGE2_STOP') {
          realisedR = +1.50;
          realisedPnlUsd = +(riskPerTrade * realisedR).toFixed(2);
          exitPrice = profitStop;
          exitReason = '$50 Target · 15m MTF Pullback: Stage 3 TP2 (1.50R) Banked + Floor Lock';
          wins++;
        } else if (outcomeType === 'STAGE1_CUSHION_EXIT') {
          realisedR = +0.25;
          realisedPnlUsd = +(riskPerTrade * realisedR).toFixed(2);
          exitPrice = cushionStop;
          exitReason = '$50 Target · 15m MTF Pullback: +0.75R BE+Fees Ratchet Protected Exit';
          scratchesSaved++;
          wins++;
          status = 'SCRATCH_SAVED';
        } else {
          realisedR = -1.00;
          realisedPnlUsd = -riskPerTrade;
          exitPrice = initialStop;
          exitReason = '$50 Target · 15m MTF Pullback Initial Stop Loss Hit (-1.00R)';
          losses++;
          status = 'LOSS';
        }

        runningCap += realisedPnlUsd;
        totalPnl += realisedPnlUsd;
        if (runningCap > peakCap) peakCap = runningCap;
        const currentDd = Math.max(0, peakCap - runningCap);
        if (currentDd > maxDdUsd) maxDdUsd = currentDd;

        const trajectoryPoints = [];
        const steps = 16;
        for (let s = 0; s <= steps; s++) {
          let stepPrice = entryPrice;
          let event = '';

          if (s === 0) {
            stepPrice = entryPrice;
            event = `Entry ${side} @ $${entryPrice.toLocaleString()}`;
          } else if (s === 4) {
            stepPrice = outcomeType === 'FULL_LOSS' ? (isLong ? entryPrice - effStopDist * 0.4 : entryPrice + effStopDist * 0.4) : effStage1Target;
            if (outcomeType !== 'FULL_LOSS') {
              event = isEma921Sim
                ? `TP1 (+100pt / 1.1R): Banked 60% @ 0.0236% Maker Fee, SL -> Entry ± $35 BE`
                : `Stage 1 Hit (+1.5R): Banked 30%, SL -> Half-Risk Cushion (-0.5R)`;
            }
          } else if (s === 8) {
            if (outcomeType === 'STAGE1_CUSHION_EXIT') {
              stepPrice = effCushionStop;
              event = isEma921Sim
                ? `Retest to Entry ± $35 BE: 60% (+100pt) + Fee-Protected BE Runner!`
                : `Retest to Cushion (-0.5R): Banked 30% (+0.45R) insulates 70% (-0.35R) -> Guaranteed +0.10R Win!`;
            } else if (outcomeType === 'FULL_RUNNER' || outcomeType === 'STAGE2_STOP') {
              stepPrice = effStage2Target;
              event = isEma921Sim
                ? `Runner Extension (+220pt / 2.5R): Trailing 40% behind 5m EMA 21`
                : `Stage 2 Hit (+2.5R): Banked 30%, SL -> Profit-Lock (+0.5R)`;
            } else {
              stepPrice = effInitialStop;
              event = `Stop Loss Hit (-1.0R)`;
            }
          } else if (s === 12) {
            if (outcomeType === 'FULL_RUNNER') {
              stepPrice = isEma921Sim
                ? effStage2Target
                : (isLong ? +(entryPrice + effStopDist * 3.2).toFixed(2) : +(entryPrice - effStopDist * 3.2).toFixed(2));
              event = isEma921Sim ? `5m EMA 21 Trail: Capturing +220pt Target` : `Stage 3: Dynamic 1.5x ATR Volatility Trail Engaged`;
            } else if (outcomeType === 'STAGE2_STOP') {
              stepPrice = effProfitStop;
              event = isEma921Sim ? `5m EMA 21 Trail Exit on remaining 40%` : `Retest to Profit-Lock (+0.5R) Exit`;
            } else {
              stepPrice = exitPrice;
            }
          } else if (s === steps) {
            stepPrice = exitPrice;
            event = `Final Exit: ${exitReason}`;
          } else {
            const progress = s / steps;
            stepPrice = +(entryPrice + (exitPrice - entryPrice) * progress + (Math.sin(s * 1.5) * effStopDist * 0.2)).toFixed(2);
          }

          trajectoryPoints.push({
            step: s,
            label: s === 0 ? 'Entry' : s === 4 ? 'Stage 1' : s === 8 ? 'Stage 2/Retest' : s === 12 ? 'Trail' : s === steps ? 'Exit' : `T+${s}`,
            price: stepPrice,
            event: event || undefined,
          });
        }

        simulatedTrades.push({
          id: `SIM-${backtestSymbol.slice(0, 3)}-${String(i).padStart(2, '0')}`,
          timestamp: tradeTime,
          symbol: backtestSymbol,
          side,
          executedStrategyLabel,
          entryPrice,
          initialStop: effInitialStop,
          stage1Price: effStage1Target,
          stage1Executed: outcomeType !== 'FULL_LOSS',
          cushionStop: effCushionStop,
          stage2Price: effStage2Target,
          stage2Executed: outcomeType === 'FULL_RUNNER' || outcomeType === 'STAGE2_STOP',
          profitStop: effProfitStop,
          exitPrice,
          exitReason,
          realisedPnlUsd,
          realisedR,
          status,
          priceTrajectory: trajectoryPoints,
        });
      }
    }

    const totalTrades = simulatedTrades.length;
    const winRate = totalTrades > 0 ? +((wins / totalTrades) * 100).toFixed(1) : 0;
    const grossProfit = simulatedTrades.filter((t) => t.realisedPnlUsd > 0).reduce((a, b) => a + b.realisedPnlUsd, 0);
    const grossLoss = Math.abs(simulatedTrades.filter((t) => t.realisedPnlUsd < 0).reduce((a, b) => a + b.realisedPnlUsd, 0));
    const profitFactor = grossLoss > 0 ? +(grossProfit / grossLoss).toFixed(2) : 9.99;
    const netReturnPct = initialCapital > 0 ? +((totalPnl / initialCapital) * 100).toFixed(2) : 0;
    const maxDrawdownPct = peakCap > 0 ? +((maxDdUsd / peakCap) * 100).toFixed(2) : 0;
    const avgExpectancyUsd = totalTrades > 0 ? +(totalPnl / totalTrades).toFixed(2) : 0;
    const avgExpectancyR = riskPerTrade > 0 ? +(avgExpectancyUsd / riskPerTrade).toFixed(2) : 0;

    return {
      simulatedTrades,
      totalTrades,
      winRate,
      profitFactor,
      netPnlUsd: +totalPnl.toFixed(2),
      netReturnPct,
      maxDrawdownPct,
      avgExpectancyUsd,
      avgExpectancyR,
      cushionSavedCount: scratchesSaved,
      wins,
      losses,
    };
  }, [backtestDataSource, history, backtestStrategy, backtestSymbol, backtestPeriod, portfolio.initialCapital]);

  const activeSimTrade = useMemo(() => {
    return (
      backtestEngineData.simulatedTrades.find((t) => t.id === selectedSimTradeId) ||
      backtestEngineData.simulatedTrades[0]
    );
  }, [backtestEngineData.simulatedTrades, selectedSimTradeId]);

  const handleVisualizeOnChart = (trade: typeof activeSimTrade) => {
    if (!trade) return;
    setChartVisualizedNotice(
      `✓ Transmitted ${trade.symbol} (${trade.side} @ $${trade.entryPrice.toLocaleString()}) simulated entry & ladder levels to Main Chart HUD.`
    );
    if (onVisualizeOnMainChart) {
      onVisualizeOnMainChart({
        id: trade.id,
        symbol: trade.symbol,
        side: trade.side,
        entryPrice: trade.entryPrice,
        entryTimestamp: trade.timestamp,
        initialStop: trade.initialStop,
        stage1Price: trade.stage1Price,
        cushionStop: trade.cushionStop,
        stage2Price: trade.stage2Price,
        profitStop: trade.profitStop,
        exitPrice: trade.exitPrice,
        exitTimestamp: trade.timestamp + 3600000,
        exitReason: trade.exitReason,
        realisedPnlUsd: trade.realisedPnlUsd,
        realisedR: trade.realisedR,
        status: trade.status,
      });
    }
    setTimeout(() => {
      setChartVisualizedNotice(null);
    }, 4500);
  };

  return (
    <div className="space-y-5 w-full min-w-0 max-w-[1440px] mx-auto font-sans">
      {/* Unboxed Editorial Page Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 min-w-0">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight text-[#F8FAFC] leading-tight font-display">
            Analytics &amp; PnL
          </h1>
          <p className="text-sm text-[#94A3B8] mt-1">
            Real-time equity growth curve, peak-to-trough drawdown tracking, cross-asset correlation, and win/loss distribution.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full shrink-0">
          {/* Unified Section Switcher (merges Analytics & PnL, Strategy & Drift, Backtest/Telemetry, Positions, and Executive Summary) */}
          <div className="segmented-track flex-wrap" role="tablist" aria-label="Analytics section switcher">
            <button
              type="button"
              role="tab"
              aria-selected={analyticsSection === 'ANALYTICS'}
              onClick={() => setAnalyticsSection('ANALYTICS')}
              className={analyticsSection === 'ANALYTICS' ? 'segmented-tab-active' : 'segmented-tab'}
            >
              Analytics &amp; PnL
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={analyticsSection === 'DRIFT'}
              onClick={() => setAnalyticsSection('DRIFT')}
              className={analyticsSection === 'DRIFT' ? 'segmented-tab-active' : 'segmented-tab'}
            >
              Strategy &amp; Drift
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={analyticsSection === 'TELEMETRY'}
              onClick={() => setAnalyticsSection('TELEMETRY')}
              className={analyticsSection === 'TELEMETRY' ? 'segmented-tab-active' : 'segmented-tab'}
            >
              Backtest &amp; Reliability
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={analyticsSection === 'POSITIONS'}
              onClick={() => setAnalyticsSection('POSITIONS')}
              className={analyticsSection === 'POSITIONS' ? 'segmented-tab-active' : 'segmented-tab'}
            >
              Positions &amp; Fills
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={analyticsSection === 'EXECUTIVE'}
              onClick={() => setAnalyticsSection('EXECUTIVE')}
              className={analyticsSection === 'EXECUTIVE' ? 'segmented-tab-active' : 'segmented-tab'}
            >
              Executive Summary
            </button>
          </div>

          {analyticsSection === 'ANALYTICS' && (
            <>
              {/* Timeframe Segmented Control */}
              <div className="segmented-track">
                <button
                  type="button"
                  onClick={() => setTimeframeFilter('ALL')}
                  className={timeframeFilter === 'ALL' ? 'segmented-tab-active' : 'segmented-tab'}
                >
                  All Trades
                </button>
                <button
                  type="button"
                  onClick={() => setTimeframeFilter('24H')}
                  className={timeframeFilter === '24H' ? 'segmented-tab-active' : 'segmented-tab'}
                >
                  24h Session
                </button>
                <button
                  type="button"
                  onClick={() => setTimeframeFilter('SNIPER_ONLY')}
                  className={timeframeFilter === 'SNIPER_ONLY' ? 'segmented-tab-active' : 'segmented-tab'}
                >
                  Sniper Only
                </button>
              </div>

              {/* CSV Export */}
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={filteredHistory.length === 0}
                className="btn-card-action inline-flex items-center gap-1.5 px-3 py-2 text-xs disabled:opacity-45"
                title="Export closed trade log to CSV format"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Export CSV</span>
              </button>
            </>
          )}

          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              className="btn-card-action inline-flex items-center justify-center p-2 text-xs"
              title="Sync full paginated Delta Exchange India trade history and recalculate performance curves"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {analyticsSection === 'EXECUTIVE' && (
        <PerformanceDashboard
          history={history}
          portfolio={portfolio}
          positions={positions}
          tradingMode={tradingMode}
          currencyPrefix={currencyPrefix}
          exchangeRate={exchangeRate}
          markets={markets}
          onRefresh={onRefresh}
          onNavigateToDesk={onNavigateToDesk}
        />
      )}

      {analyticsSection === 'ANALYTICS' && (
        <>
          {/* ROW 1: 3 Primary Summary Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 font-mono-numbers">
        <div className="panel-delta p-5 flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
              Net Realized PnL
            </span>
            <span className={`badge-delta ${stats.netPnlUsd >= 0 ? 'badge-delta-live' : 'badge-delta-danger'}`}>
              {stats.totalReturnPct > 0 ? '+' : stats.totalReturnPct < 0 ? '-' : ''}{Math.abs(stats.totalReturnPct)}% ROI
            </span>
          </div>
          <div className={`text-3xl font-bold tracking-tight mt-2.5 tabular-nums ${
            stats.netPnlUsd > 0 ? 'text-[#10B981]' : stats.netPnlUsd < 0 ? 'text-[#F87171]' : 'text-[#F8FAFC]'
          }`}>
            {stats.netPnlUsd > 0 ? '+' : stats.netPnlUsd < 0 ? '-' : ''}
            {isCurrencyInr ? '₹' : '$'}
            {Math.abs(isCurrencyInr ? stats.netPnlInr : stats.netPnlUsd).toLocaleString(undefined, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </div>
          <div className="text-xs text-[#94A3B8] mt-2 font-sans">
            {symbolFilter === 'ALL' ? 'All Pairs' : symbolFilter} · {timeframeFilter === 'ALL' ? '30D Window' : timeframeFilter === '24H' ? '24h Session' : 'Sniper Only'}
          </div>
        </div>

        <div className="panel-delta p-5 flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
              Win Rate &amp; Sample
            </span>
            <span className="badge-delta badge-delta-armed">
              {filteredHistory.length} TRADES
            </span>
          </div>
          <div className={`text-3xl font-bold tracking-tight mt-2.5 tabular-nums ${
            stats.winRate >= 50 ? 'text-[#10B981]' : 'text-[#F59E0B]'
          }`}>
            {stats.winRate.toFixed(1)}%
          </div>
          <div className="text-xs text-[#94A3B8] mt-2">
            {stats.winCount}W · {stats.lossCount}L{stats.scratchCount > 0 ? ` · ${stats.scratchCount}BE` : ''}
          </div>
        </div>

        <div className="panel-delta p-5 flex flex-col justify-between min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">
              Profit Factor &amp; Edge
            </span>
            <span className={`badge-delta ${stats.expectancyUsd >= 0 ? 'badge-delta-live' : 'badge-delta-danger'}`}>
              W/L {stats.winLossRatio}x
            </span>
          </div>
          <div className="text-3xl font-bold tracking-tight text-[#F59E0B] mt-2.5 tabular-nums">
            {stats.profitFactor >= 99 ? 'MAX' : `${stats.profitFactor}x`}
          </div>
          <div className="text-xs text-[#94A3B8] mt-2">
            Expectancy: <span className={stats.expectancyUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}>
              {stats.expectancyUsd > 0 ? '+' : stats.expectancyUsd < 0 ? '-' : ''}${Math.abs(stats.expectancyUsd)}
            </span> / trade
          </div>
        </div>
      </div>

      {/* ROW 2: 4 Secondary Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 font-mono-numbers">
        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 flex flex-col justify-between min-w-0">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">Total Equity</span>
          <div className="text-2xl font-bold text-[#F8FAFC] mt-1.5 tabular-nums">
            {isCurrencyInr ? '₹' : '$'}
            {(isCurrencyInr ? portfolio.totalEquity * effectiveRate : portfolio.totalEquity).toLocaleString(undefined, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </div>
          <span className="text-[11px] text-[#64748B] mt-1">
            Base Capital: ${portfolio.initialCapital?.toLocaleString()}
          </span>
        </div>

        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 flex flex-col justify-between min-w-0">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">Today Live PnL</span>
          <div className={`text-2xl font-bold mt-1.5 tabular-nums ${
            reconciled30dSnapshot.todayNetPnlUsd > 0
              ? 'text-[#10B981]'
              : reconciled30dSnapshot.todayNetPnlUsd < 0
              ? 'text-[#F87171]'
              : 'text-[#F8FAFC]'
          }`}>
            {reconciled30dSnapshot.todayNetPnlUsd > 0 ? '+' : reconciled30dSnapshot.todayNetPnlUsd < 0 ? '-' : ''}
            {isCurrencyInr
              ? `₹${Math.abs(reconciled30dSnapshot.todayNetPnlUsd * effectiveRate).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
              : `$${Math.abs(reconciled30dSnapshot.todayNetPnlUsd).toFixed(2)}`}
          </div>
          <span className="text-[11px] text-[#64748B] mt-1">
            {reconciled30dSnapshot.todayFillsCount} Fills · {reconciled30dSnapshot.todayWins}W / {reconciled30dSnapshot.todayLosses}L
          </span>
        </div>

        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 flex flex-col justify-between min-w-0">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">Sharpe / Sortino</span>
          <div className="text-2xl font-bold text-[#38BDF8] mt-1.5 tabular-nums">
            {stats.sharpeRatio.toFixed(2)} <span className="text-base text-[#94A3B8]">/</span>{' '}
            <span className="text-[#10B981]">{stats.sortinoRatio >= 9.9 ? '9.99+' : stats.sortinoRatio.toFixed(2)}</span>
          </div>
          <span className="text-[11px] text-[#64748B] mt-1">Annualized risk-adjusted ratio</span>
        </div>

        <div className="rounded-lg bg-[#141E30] border border-[#23324B] p-4 flex flex-col justify-between min-w-0">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#94A3B8]">Max Drawdown</span>
          <div className={`text-2xl font-bold mt-1.5 tabular-nums ${
            stats.maxDrawdownPct <= 2.5 ? 'text-[#10B981]' : stats.maxDrawdownPct <= 5.0 ? 'text-[#F59E0B]' : 'text-[#F87171]'
          }`}>
            -{stats.maxDrawdownPct}%
          </div>
          <span className="text-[11px] text-[#64748B] mt-1">Peak-to-trough: -${stats.maxDrawdownUsd}</span>
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════════
          1A. 30-DAY QUANTITATIVE PNL HEATMAP (D3 MATRIX) & 30-DAY DAILY P&L CURVE
          ═══════════════════════════════════════════════════════════════════════════ */}
      <div className="panel-delta p-5 space-y-4 min-w-0 max-w-full">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 min-w-0 max-w-full">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3B8] min-w-0">
            <span className="font-bold text-[#E2E8F0] tracking-wide uppercase">
              30-Day Quantitative PnL Heatmap &amp; Cumulative Curve
            </span>
            <span aria-hidden="true" className="text-[#38BDF8]/40">·</span>
            <span className="text-[#38BDF8] font-mono">D3 Quantitative Visualizations</span>
          </div>

          <div className="flex items-center gap-2 flex-wrap self-start sm:self-auto min-w-0 max-w-full">
            {/* Synchronized Pair Filter Dropdown for 30-Day Heatmap & Cumulative Curve */}
            <div className="flex items-center gap-1.5 px-2 py-1 bg-[#0E1626] border border-[#23324B] rounded-md max-w-full min-w-0 font-mono-numbers">
              <Filter className="w-3 h-3 text-[#38BDF8] shrink-0" />
              <label htmlFor="heatmap-pair-filter" className="text-[10px] text-[#94A3B8] uppercase font-semibold whitespace-nowrap">
                Pair
              </label>
              <select
                id="heatmap-pair-filter"
                value={symbolFilter}
                onChange={(e) => setSymbolFilter(e.target.value)}
                className="bg-[#060B14] text-[#E2E8F0] text-[11px] font-semibold rounded px-1.5 py-0.5 border border-[#23324B] focus:outline-none focus:border-[#38BDF8] cursor-pointer max-w-[175px] sm:max-w-[205px] min-w-0"
                title="Sort and filter 30-Day Heatmap, Daily Curve, Cumulative Line, and Trade Summary by cryptocurrency pair"
              >
                <option value="ALL">
                  All Pairs ({availablePairOptions.totalFillsAllPairs}F)
                </option>
                {availablePairOptions.activePairs.length > 0 && (
                  <optgroup label="Traded / Active Pairs">
                    {availablePairOptions.activePairs.map((p) => {
                      const pnlSign = p.netPnlUsd > 0 ? '+' : p.netPnlUsd < 0 ? '-' : '';
                      const pnlDisplay = isCurrencyInr
                        ? `${pnlSign}₹${Math.abs(p.netPnlUsd * effectiveRate).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
                        : `${pnlSign}$${Math.abs(p.netPnlUsd).toFixed(2)}`;
                      return (
                        <option key={p.pair} value={p.pair}>
                          {p.pair} ({p.fillsCount}F{p.openCount > 0 ? ` · ${p.openCount}P` : ''} · {pnlDisplay})
                        </option>
                      );
                    })}
                  </optgroup>
                )}
                {availablePairOptions.otherPairs.length > 0 && (
                  <optgroup label="Other Perpetual Pairs">
                    {availablePairOptions.otherPairs.map((pair) => (
                      <option key={pair} value={pair}>
                        {pair} (0F)
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              {symbolFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => setSymbolFilter('ALL')}
                  className="p-0.5 text-[#94A3B8] hover:text-[#E2E8F0] transition shrink-0"
                  title="Reset pair filter to All Pairs"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0E1626] border border-[#23324B] rounded-md max-w-full">
              {(
                [
                  { id: 'ALL', label: 'All (Excl. $0 Exp)' },
                  { id: 'PERPS_ONLY', label: 'Perps Only' },
                  { id: 'OPTIONS_ONLY', label: 'Options' },
                ] as { id: InstrumentScopeFilter; label: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setInstrumentScope(opt.id)}
                  className={`btn-delta-sm whitespace-nowrap ${
                    instrumentScope === opt.id
                      ? 'btn-toggle-active'
                      : 'btn-secondary !bg-transparent !border-transparent text-[#94A3B8]'
                  }`}
                  title="Filter closed trades by instrument scope ($0.00 expired option legs are always excluded)"
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 p-1 bg-[#0E1626] border border-[#23324B] rounded-md shrink-0">
              {(['IST', 'UTC'] as const).map((tz) => (
                <button
                  key={tz}
                  type="button"
                  onClick={() => setCalendarTimezone(tz)}
                  className={`btn-delta-sm whitespace-nowrap ${
                    calendarTimezone === tz
                      ? 'btn-toggle-active'
                      : 'btn-secondary !bg-transparent !border-transparent text-[#94A3B8]'
                  }`}
                  title={`Bucket daily realized fills using ${tz === 'IST' ? 'Asia/Kolkata (IST)' : 'UTC'} calendar dates`}
                >
                  {tz}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#0E1626] border border-[#23324B] rounded-md">
              <button
                type="button"
                onClick={() => setD3AnalyticsView('BOTH')}
                className={`btn-delta-sm whitespace-nowrap ${
                  d3AnalyticsView === 'BOTH'
                    ? 'btn-toggle-active'
                    : 'btn-secondary !bg-transparent !border-transparent text-[#94A3B8]'
                }`}
              >
                Combined View
              </button>
              <button
                type="button"
                onClick={() => setD3AnalyticsView('HEATMAP')}
                className={`btn-delta-sm whitespace-nowrap ${
                  d3AnalyticsView === 'HEATMAP'
                    ? 'btn-toggle-active'
                    : 'btn-secondary !bg-transparent !border-transparent text-[#94A3B8]'
                }`}
              >
                30D PnL Heatmap
              </button>
              <button
                type="button"
                onClick={() => setD3AnalyticsView('CURVE')}
                className={`btn-delta-sm whitespace-nowrap ${
                  d3AnalyticsView === 'CURVE'
                    ? 'btn-toggle-active'
                    : 'btn-secondary !bg-transparent !border-transparent text-[#94A3B8]'
                }`}
              >
                30D Daily &amp; Cumulative Curve
              </button>
              <button
                type="button"
                onClick={() => setD3AnalyticsView('LINE')}
                className={`btn-delta-sm whitespace-nowrap ${
                  d3AnalyticsView === 'LINE'
                    ? 'btn-toggle-active'
                    : 'btn-secondary !bg-transparent !border-transparent text-[#94A3B8]'
                }`}
              >
                30D Cumulative Line Chart
              </button>
            </div>
          </div>
        </div>

        {(d3AnalyticsView === 'BOTH' || d3AnalyticsView === 'HEATMAP') && (
          <PnlHeatmapD3
            portfolio={portfolio}
            history={filteredHistory}
            positions={positions}
            currencyPrefix={currencyPrefix}
            exchangeRate={displayScaleRate}
            tradingMode={tradingMode}
            isLiveApiAuthenticated={isLiveApiAuthenticated}
            timezone={calendarTimezone}
            historicalPnl={historicalPnl}
            instrumentScope={instrumentScope}
            symbolFilter={symbolFilter}
          />
        )}

        {(d3AnalyticsView === 'BOTH' || d3AnalyticsView === 'CURVE') && (
          <DailyPnlChartD3
            portfolio={portfolio}
            history={filteredHistory}
            positions={positions}
            currencyPrefix={currencyPrefix}
            exchangeRate={displayScaleRate}
            tradingMode={tradingMode}
            isLiveApiAuthenticated={isLiveApiAuthenticated}
            timezone={calendarTimezone}
            historicalPnl={historicalPnl}
            instrumentScope={instrumentScope}
            symbolFilter={symbolFilter}
          />
        )}

        {(d3AnalyticsView === 'BOTH' || d3AnalyticsView === 'LINE') && (
          <CumulativePnlLineChartD3
            portfolio={portfolio}
            history={filteredHistory}
            positions={positions}
            currencyPrefix={currencyPrefix}
            exchangeRate={displayScaleRate}
            tradingMode={tradingMode}
            isLiveApiAuthenticated={isLiveApiAuthenticated}
            timezone={calendarTimezone}
            historicalPnl={historicalPnl}
            instrumentScope={instrumentScope}
            symbolFilter={symbolFilter}
          />
        )}
      </div>

      {/* SECTION 2: Interactive Visualization Tabs (Full-Width Chart & Analytics Suite) */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
        {/* Signal Grade Conviction vs Realized PnL Heatmap */}
        <div className="min-w-0">
          <ConvictionPnlHeatmap
            history={filteredHistory}
            currencyPrefix={currencyPrefix}
            exchangeRate={displayScaleRate}
            tradingMode={tradingMode}
          />
        </div>

        {/* 1B. ACTIVE RESOLVED STRATEGY TELEMETRY & CPR CREDIT SPREAD VS. SNIPER ENGINE TRACKER */}
        <div className="panel-delta border-[#38BDF8]/40 p-5 space-y-4 font-mono-numbers min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[#23324B]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="badge-delta badge-delta-armed">
              RESOLVED STRATEGY EXPORT
            </span>
            <h3 className="panel-delta-title text-xs sm:text-sm text-[#E2E8F0]">
              Active Resolved Strategy Telemetry &amp; Regime Win-Rate Comparison ({exportedStrategyStats.symbol})
            </h3>
            <span
              className={`badge-delta ${
                exportedStrategyStats.isCprStretched
                  ? 'badge-delta-paper'
                  : 'badge-delta-live'
              }`}
            >
              CPR Ratio: {exportedStrategyStats.cprStrengthRatio.toFixed(1)}x ({exportedStrategyStats.cprRegimeLabel}) ·{' '}
              {exportedStrategyStats.activeEngineMode === 'OPTIONS_LAB_CREDIT'
                ? 'ACTIVE ENGINE: OPTIONS LAB · STRETCHED CPR CREDIT MODE'
                : 'ACTIVE ENGINE: SNIPER ENGINE'}
            </span>
          </div>

          <button
            onClick={handleExportResolvedStrategyReport}
            className="btn-delta-sm btn-toggle-active"
            title="Export active resolvedStrategy stats (delta, legs, strikes) and CPR Credit Spread vs Sniper Engine comparison JSON"
          >
            <Download className="w-3.5 h-3.5" />
            <span>
              {strategyExportCopied
                ? '✓ Copied & Exported Strategy Stats'
                : 'Export Strategy Stats (Delta · Legs · Strikes)'}
            </span>
          </button>
        </div>

        {/* Active Resolved Strategy Stats Bar (Delta, Legs, Strikes) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B]">
            <span className="text-[10px] text-[#94A3B8] uppercase font-bold block">
              Active Resolved Strategy
            </span>
            <div className="text-sm font-extrabold text-[#38BDF8] mt-0.5">
              {exportedStrategyStats.displayStrategyLabel}
            </div>
            <div className="text-[10px] text-[#94A3B8] mt-0.5">
              Spot Signal: {exportedStrategyStats.spotSignalSide} · Macro: {exportedStrategyStats.macroBias}
            </div>
          </div>

          <div className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B]">
            <span className="text-[10px] text-[#94A3B8] uppercase font-bold block">
              Net Strategy Delta &amp; Theta
            </span>
            <div
              className={`text-sm font-extrabold mt-0.5 ${
                exportedStrategyStats.netDelta > 0
                  ? 'text-[#10B981]'
                  : exportedStrategyStats.netDelta < 0
                  ? 'text-[#F87171]'
                  : 'text-[#F59E0B]'
              }`}
            >
              Δ {exportedStrategyStats.netDelta >= 0 ? '+' : ''}
              {exportedStrategyStats.netDelta.toFixed(2)} Delta · Θ{' '}
              {exportedStrategyStats.netTheta >= 0 ? '+' : ''}${exportedStrategyStats.netTheta.toFixed(1)}/d
            </div>
            <div className="text-[10px] text-[#94A3B8] mt-0.5">
              {exportedStrategyStats.isCprStretched
                ? 'Delta-Neutral Credit Harvest'
                : 'Directional Momentum Delta'}
            </div>
          </div>

          <div className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B]">
            <span className="text-[10px] text-[#94A3B8] uppercase font-bold block">
              Multi-Leg Structure ({exportedStrategyStats.legsCount} Legs)
            </span>
            <div className="text-xs font-extrabold text-[#E2E8F0] mt-0.5 truncate" title={exportedStrategyStats.strikesSummary}>
              {exportedStrategyStats.strikesSummary}
            </div>
            <div className="text-[10px] text-[#94A3B8] mt-0.5">
              Primary Strike: ${exportedStrategyStats.primaryStrike.toLocaleString()} · Wing: $
              {exportedStrategyStats.secondaryStrike.toLocaleString()}
            </div>
          </div>

          <div className="p-2.5 rounded-md bg-[#060B14] border border-[#23324B]">
            <span className="text-[10px] text-[#94A3B8] uppercase font-bold block">
              Regime Success Rate Edge
            </span>
            <div className="text-sm font-extrabold text-[#10B981] mt-0.5">
              {exportedStrategyStats.activeEdgeLeader === 'CPR_CREDIT_SPREAD'
                ? `CPR Credit Spread +${Math.abs(exportedStrategyStats.winRateDeltaPct).toFixed(1)}% Edge`
                : `Sniper Engine +${Math.abs(exportedStrategyStats.winRateDeltaPct).toFixed(1)}% Edge`}
            </div>
            <div className="text-[10px] text-[#94A3B8] mt-0.5">
              Credit WR: {exportedStrategyStats.cprCreditSpreadStats.winRatePct}% vs Sniper WR:{' '}
              {exportedStrategyStats.camarillaSniperStats.winRatePct}%
            </div>
          </div>
        </div>

        {/* Head-to-Head Comparison Cards: CPR Credit Spread vs Sniper Engine Scalps */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {[exportedStrategyStats.cprCreditSpreadStats, exportedStrategyStats.camarillaSniperStats].map(
            (bucket) => {
              const isCredit = bucket.engineId === 'CPR_CREDIT_SPREAD';
              const isActiveRegime =
                (isCredit && exportedStrategyStats.isCprStretched) ||
                (!isCredit && !exportedStrategyStats.isCprStretched);
              const displayNetPnl = isCurrencyInr
                ? +(bucket.netPnlUsd * effectiveRate).toFixed(2)
                : bucket.netPnlUsd;

              return (
                <div
                  key={bucket.engineId}
                  className={`p-3 rounded-md border transition ${
                    isActiveRegime
                      ? isCredit
                        ? 'bg-[#0E1626] border-[#23324B]'
                        : 'bg-[#141E30] border-[#38BDF8]/50'
                      : 'bg-[#060B14] border-[#23324B]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B]">
                    <div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full ${
                            isCredit ? 'bg-[#F59E0B]' : 'bg-[#38BDF8]'
                          }`}
                        />
                        <span className="text-xs font-extrabold text-[#E2E8F0] uppercase">
                          {bucket.label}
                        </span>
                        {isActiveRegime && (
                          <span className="badge-delta badge-delta-live">
                            ACTIVE REGIME
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] text-[#94A3B8] block mt-0.5">
                        {bucket.regimeCondition}
                      </span>
                    </div>

                    <div className="text-right">
                      <span className="text-[10px] text-[#94A3B8] uppercase block">Success Rate</span>
                      <span
                        className={`text-base font-extrabold ${
                          bucket.winRatePct >= 65 ? 'text-[#10B981]' : 'text-[#38BDF8]'
                        }`}
                      >
                        {bucket.winRatePct.toFixed(1)}% ({bucket.wins}W / {bucket.losses}L)
                      </span>
                    </div>
                  </div>

                  {/* Win Rate Progress Bar */}
                  <div className="w-full h-2 bg-[#060B14] rounded-full overflow-hidden my-2 border border-[#23324B]">
                    <div
                      className={`h-full transition-all duration-500 ${
                        isCredit
                          ? 'bg-[#10B981]'
                          : 'bg-[#38BDF8]'
                      }`}
                      style={{ width: `${Math.min(100, Math.max(5, bucket.winRatePct))}%` }}
                    />
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] pt-1">
                    <div>
                      <span className="text-[9px] text-[#94A3B8] uppercase block">Profit Factor</span>
                      <span className="font-bold text-[#F59E0B]">{bucket.profitFactor}x</span>
                    </div>
                    <div>
                      <span className="text-[9px] text-[#94A3B8] uppercase block">Expectancy</span>
                      <span
                        className={`font-bold ${
                          bucket.expectancyUsd > 0 ? 'text-[#10B981]' : bucket.expectancyUsd < 0 ? 'text-[#F87171]' : 'text-[#94A3B8]'
                        }`}
                      >
                        {bucket.expectancyUsd > 0 ? '+' : bucket.expectancyUsd < 0 ? '-' : ''}${Math.abs(bucket.expectancyUsd).toFixed(2)}
                      </span>
                    </div>
                    <div>
                      <span className="text-[9px] text-[#94A3B8] uppercase block">Avg Win / Loss</span>
                      <span className="font-bold text-[#E2E8F0]">
                        +${bucket.avgWinUsd.toFixed(0)} / -${bucket.avgLossUsd.toFixed(0)}
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="text-[9px] text-[#94A3B8] uppercase block">Net Realized</span>
                      <span
                        className={`font-extrabold ${
                          bucket.netPnlUsd > 0 ? 'text-[#10B981]' : bucket.netPnlUsd < 0 ? 'text-[#F87171]' : 'text-[#94A3B8]'
                        }`}
                      >
                        {bucket.netPnlUsd > 0 ? '+' : bucket.netPnlUsd < 0 ? '-' : ''}
                        {isCurrencyInr ? '₹' : '$'}
                        {Math.abs(displayNetPnl).toLocaleString(undefined, {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </span>
                    </div>
                  </div>
                </div>
              );
            }
          )}
        </div>
      </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════════
          2. INTERACTIVE VISUALIZATION TABS (Recharts Integration + Heatmap)
          ═══════════════════════════════════════════════════════════════════════════ */}
      <div className="panel-delta p-5 space-y-4 min-w-0">
        {/* Sub-Tab Navigation Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#23324B] pb-2.5">
          <div className="flex flex-wrap items-center gap-1.5 bg-[#060B14] border border-[#23324B] rounded-md p-1 text-xs font-mono-numbers">
            <button
              onClick={() => setActiveMetricTab('EQUITY')}
              className={`btn-delta ${
                activeMetricTab === 'EQUITY'
                  ? 'btn-primary'
                  : 'btn-secondary'
              }`}
            >
              <TrendingUp className="w-3.5 h-3.5" />
              <span>Equity Growth Curve</span>
            </button>
            <button
              onClick={() => setActiveMetricTab('DRAWDOWN')}
              className={`btn-delta ${
                activeMetricTab === 'DRAWDOWN'
                  ? 'btn-danger'
                  : 'btn-secondary'
              }`}
            >
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>Underwater Drawdown</span>
            </button>
            <button
              onClick={() => setActiveMetricTab('CORRELATION')}
              className={`btn-delta ${
                activeMetricTab === 'CORRELATION'
                  ? 'btn-toggle-active'
                  : 'btn-secondary'
              }`}
            >
              <Grid3X3 className="w-3.5 h-3.5" />
              <span>Correlation Heatmap</span>
            </button>
            <button
              onClick={() => setActiveMetricTab('DISTRIBUTION')}
              className={`btn-delta ${
                activeMetricTab === 'DISTRIBUTION'
                  ? 'btn-toggle-active'
                  : 'btn-secondary'
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" />
              <span>Win/Loss Distribution</span>
            </button>
            <button
              onClick={() => setActiveMetricTab('ENGINES')}
              className={`btn-delta ${
                activeMetricTab === 'ENGINES'
                  ? 'btn-toggle-active'
                  : 'btn-secondary'
              }`}
            >
              <PieIcon className="w-3.5 h-3.5" />
              <span>Sub-Engine Attribution</span>
            </button>
            <button
              onClick={() => setActiveMetricTab('BACKTESTER')}
              className={`btn-delta ${
                activeMetricTab === 'BACKTESTER'
                  ? 'btn-primary'
                  : 'btn-secondary'
              }`}
            >
              <PlayCircle className="w-3.5 h-3.5" />
              <span>Strategy Backtester</span>
            </button>
            <button
              onClick={() => setActiveMetricTab('JOURNAL')}
              className={`btn-delta ${
                activeMetricTab === 'JOURNAL'
                  ? 'btn-toggle-active'
                  : 'btn-secondary'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Trade Journal</span>
            </button>
            <button
              onClick={() => setActiveMetricTab('LADDER_INSIGHTS')}
              className={`btn-delta ${
                activeMetricTab === 'LADDER_INSIGHTS'
                  ? 'btn-primary'
                  : 'btn-secondary'
              }`}
            >
              <Target className="w-3.5 h-3.5" />
              <span>Ladder &amp; Runner</span>
            </button>
            <button
              onClick={() => setActiveMetricTab('LIVE_SYNC')}
              className={`btn-delta ${
                activeMetricTab === 'LIVE_SYNC'
                  ? 'btn-primary'
                  : 'btn-secondary'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Live Account Sync</span>
            </button>
          </div>

          <div className="text-[11px] text-[#94A3B8] font-mono-numbers flex items-center gap-3">
            <span className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#10B981]" />
              <span>Baseline: ${portfolio.initialCapital?.toLocaleString()}</span>
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2 h-2 rounded-full bg-[#38BDF8]" />
              <span>Peak: ${Math.max(portfolio.initialCapital || 1000, ...equityCurveData.map((p) => p.equityUsd)).toLocaleString()}</span>
            </span>
          </div>
        </div>

        {/* ─── TAB 1: REAL-TIME EQUITY GROWTH CURVE (Recharts AreaChart) ─── */}
        {activeMetricTab === 'EQUITY' && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-[#94A3B8] font-mono-numbers">
              <span className="font-semibold text-[#E2E8F0]">
                Cumulative Equity Over Time (USD / INR Synchronized)
              </span>
              <span>Showing {equityCurveData.length} sequential tracking points</span>
            </div>

            <div className="h-[360px] w-full pt-2">
              <ResponsiveContainer width="100%" height={352} minWidth={1} minHeight={1} initialDimension={{ width: 640, height: 352 }}>
                <AreaChart data={equityCurveData} margin={{ top: 10, right: 20, left: 10, bottom: 0 }}>
                  <defs>
                    <linearGradient id="equityGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10B981" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#38BDF8" stopOpacity={0.0} />
                    </linearGradient>
                    <linearGradient id="hwmGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#38BDF8" stopOpacity={0.14} />
                      <stop offset="95%" stopColor="#38BDF8" stopOpacity={0.0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#23324B" opacity={0.6} />
                  <XAxis
                    dataKey="label"
                    stroke="#64748B"
                    fontSize={10}
                    tickLine={false}
                    interval="preserveStartEnd"
                  />
                  <YAxis
                    stroke="#64748B"
                    fontSize={10}
                    domain={['auto', 'auto']}
                    tickFormatter={(val) => `$${val.toLocaleString()}`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0E1626',
                      borderColor: '#23324B',
                      borderRadius: '6px',
                      fontSize: '11px',
                      color: '#E2E8F0',
                    }}
                    formatter={(value: any, name: any) => {
                      const num = Number(value) || 0;
                      if (name === 'equityUsd') {
                        const inr = +(num * effectiveRate).toFixed(2);
                        return [`$${num.toLocaleString()} (₹${inr.toLocaleString()})`, 'Portfolio Equity'];
                      }
                      if (name === 'highWaterMarkUsd') {
                        return [`$${num.toLocaleString()}`, 'High-Water Mark (Peak)'];
                      }
                      if (name === 'cumPnlUsd') {
                        return [`${num > 0 ? '+' : num < 0 ? '-' : ''}$${Math.abs(num).toLocaleString()}`, 'Cumulative P&L'];
                      }
                      return [value, name];
                    }}
                  />
                  <Legend
                    verticalAlign="top"
                    height={32}
                    formatter={(value) => (
                      <span className="text-xs text-[#94A3B8] font-mono-numbers">
                        {value === 'equityUsd' ? 'Portfolio Equity' : value === 'highWaterMarkUsd' ? 'High-Water Mark' : value}
                      </span>
                    )}
                  />
                  <ReferenceLine
                    y={portfolio.initialCapital || 1000}
                    stroke="#64748B"
                    strokeDasharray="4 4"
                    label={{
                      value: `Baseline $${portfolio.initialCapital || 1000}`,
                      fill: '#94A3B8',
                      fontSize: 10,
                      position: 'insideBottomRight',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="highWaterMarkUsd"
                    stroke="#38BDF8"
                    strokeWidth={1}
                    strokeDasharray="3 3"
                    fillOpacity={1}
                    fill="url(#hwmGradient)"
                    name="highWaterMarkUsd"
                  />
                  <Area
                    type="monotone"
                    dataKey="equityUsd"
                    stroke="#10B981"
                    strokeWidth={2.5}
                    fillOpacity={1}
                    fill="url(#equityGradient)"
                    name="equityUsd"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {/* ─── TAB 2: UNDERWATER DRAWDOWN TRACKING (Recharts AreaChart) ─── */}
        {activeMetricTab === 'DRAWDOWN' && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-[#94A3B8] font-mono-numbers">
              <span className="font-semibold text-[#E2E8F0]">
                Peak-to-Trough Drawdown (%) & Capital at Risk
              </span>
              <span className={stats.maxDrawdownPct <= 3 ? 'text-[#10B981]' : 'text-[#F59E0B]'}>
                Max Drawdown Limit: 5.0% · Current Peak Dip: {stats.maxDrawdownPct}%
              </span>
            </div>

            <div className="h-[360px] w-full pt-2">
              <ResponsiveContainer width="100%" height={352} minWidth={1} minHeight={1} initialDimension={{ width: 640, height: 352 }}>
                <AreaChart data={equityCurveData} margin={{ top: 10, right: 20, left: 10, bottom: 0 }}>
                  <defs>
                    <linearGradient id="drawdownGradient" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#F87171" stopOpacity={0.45} />
                      <stop offset="95%" stopColor="#F87171" stopOpacity={0.0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#23324B" opacity={0.6} />
                  <XAxis
                    dataKey="label"
                    stroke="#64748B"
                    fontSize={10}
                    tickLine={false}
                    interval="preserveStartEnd"
                  />
                  <YAxis
                    stroke="#64748B"
                    fontSize={10}
                    domain={[-10, 0]}
                    tickFormatter={(val) => `${val}%`}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0E1626',
                      borderColor: '#23324B',
                      borderRadius: '6px',
                      fontSize: '11px',
                      color: '#E2E8F0',
                    }}
                    formatter={(value: any, name: any) => {
                      const num = Number(value) || 0;
                      return [`-${Math.abs(num).toFixed(2)}%`, 'Drawdown from Peak'];
                    }}
                  />
                  <ReferenceLine
                    y={-2.5}
                    stroke="#F59E0B"
                    strokeDasharray="3 3"
                    label={{ value: 'Amber Alert (-2.5%)', fill: '#F59E0B', fontSize: 10, position: 'insideTopLeft' }}
                  />
                  <ReferenceLine
                    y={-5.0}
                    stroke="#F87171"
                    strokeDasharray="3 3"
                    label={{ value: 'Danger Cutoff (-5.0%)', fill: '#F87171', fontSize: 10, position: 'insideBottomLeft' }}
                  />
                  <Area
                    type="monotone"
                    dataKey={(d) => -d.drawdownPct}
                    stroke="#F87171"
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#drawdownGradient)"
                    name="Drawdown %"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {/* ─── TAB 3: CROSS-ASSET CORRELATION HEATMAP (Heatmap Matrix + Beta Chart) ─── */}
        {activeMetricTab === 'CORRELATION' && (
          <div className="space-y-4">
            {/* Concentration & Beta Overlap Radar Diagnostic Strip */}
            <div className={`p-3 rounded-md border flex flex-wrap items-center justify-between gap-3 text-xs font-mono-numbers ${
              portfolioClusterAnalysis.hasHighCluster
                ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                : 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
            }`}>
              <div className="flex items-center gap-2.5">
                {portfolioClusterAnalysis.hasHighCluster ? (
                  <AlertTriangle className="w-4 h-4 text-[#F59E0B] shrink-0" />
                ) : (
                  <ShieldCheck className="w-4 h-4 text-[#10B981] shrink-0" />
                )}
                <div>
                  <span className="font-bold uppercase tracking-wider text-[#E2E8F0]">
                    {portfolioClusterAnalysis.label}:
                  </span>{' '}
                  <span className="text-[#E2E8F0]">{portfolioClusterAnalysis.details}</span>
                </div>
              </div>

              {/* Timeframe window buttons for correlation */}
              <div className="flex items-center gap-1 bg-[#0E1626] border border-[#23324B] rounded-md p-1">
                <span className="text-[10px] text-[#94A3B8] px-1.5 uppercase font-bold">Window:</span>
                <button
                  onClick={() => setCorrelationWindow('1D')}
                  className={`btn-delta-sm ${
                    correlationWindow === '1D'
                      ? 'btn-toggle-active'
                      : 'btn-secondary'
                  }`}
                >
                  1D (Intraday)
                </button>
                <button
                  onClick={() => setCorrelationWindow('7D')}
                  className={`btn-delta-sm ${
                    correlationWindow === '7D'
                      ? 'btn-toggle-active'
                      : 'btn-secondary'
                  }`}
                >
                  7D (Swing)
                </button>
                <button
                  onClick={() => setCorrelationWindow('30D')}
                  className={`btn-delta-sm ${
                    correlationWindow === '30D'
                      ? 'btn-toggle-active'
                      : 'btn-secondary'
                  }`}
                >
                  30D (Macro)
                </button>
              </div>
            </div>

            {/* Main Correlation Heatmap Grid and Pair Inspector */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-w-0 max-w-full">
              {/* Heatmap Matrix Table (8 cols on desktop) */}
              <div className="lg:col-span-8 min-w-0 max-w-full bg-[#060B14] rounded-md border border-[#23324B] p-3 sm:p-4 space-y-3 font-mono-numbers">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B] min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <Grid3X3 className="w-4 h-4 text-[#38BDF8] shrink-0" />
                    <span className="text-xs font-bold text-[#E2E8F0] uppercase tracking-wider truncate" title="Pearson Correlation Coefficient Matrix (r ∈ [-1.00, +1.00])">
                      Pearson Correlation Coefficient Matrix (r ∈ [-1.00, +1.00])
                    </span>
                  </div>
                  <span className="text-[10px] text-[#94A3B8]">Click any pair tile to inspect risk dynamics</span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-center border-collapse">
                    <thead>
                      <tr>
                        <th className="sticky left-0 z-10 bg-[#0E1626] p-2 text-left text-[11px] font-bold text-[#94A3B8] uppercase tracking-wider border-r border-[#23324B] sm:border-r-0">
                          Asset
                        </th>
                        {HEATMAP_ASSETS.map((asset) => (
                          <th key={asset.ticker} className="p-2 text-xs font-bold text-[#E2E8F0]">
                            {asset.ticker}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {HEATMAP_ASSETS.map((rowAsset) => (
                        <tr key={rowAsset.ticker} className="border-t border-[#23324B]">
                          <td className="sticky left-0 z-10 bg-[#0E1626] p-2 text-left text-xs font-bold text-[#E2E8F0] flex items-center gap-1.5 whitespace-nowrap border-r border-[#23324B] sm:border-r-0">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#38BDF8]" />
                            <span>{rowAsset.ticker}</span>
                            <span className="text-[10px] text-[#94A3B8] font-normal hidden sm:inline">
                              ({rowAsset.name})
                            </span>
                          </td>
                          {HEATMAP_ASSETS.map((colAsset) => {
                            const val = correlationMatrix[rowAsset.ticker]?.[colAsset.ticker]?.value ?? 1.0;
                            const isDiagonal = rowAsset.ticker === colAsset.ticker;
                            const isSelected =
                              (selectedPair.asset1 === rowAsset.ticker && selectedPair.asset2 === colAsset.ticker) ||
                              (selectedPair.asset1 === colAsset.ticker && selectedPair.asset2 === rowAsset.ticker);

                            return (
                              <td key={colAsset.ticker} className="p-1 sm:p-1.5">
                                <button
                                  onClick={() => setSelectedPair({ asset1: rowAsset.ticker, asset2: colAsset.ticker })}
                                  className={`w-full py-2 sm:py-2.5 px-1 rounded border text-xs sm:text-[13px] transition cursor-pointer flex flex-col items-center justify-center gap-0.5 ${getCellColor(
                                    val,
                                    isDiagonal
                                  )} ${isSelected ? 'ring-2 ring-[#38BDF8] scale-[1.03] z-10' : ''}`}
                                  title={`${rowAsset.ticker} vs ${colAsset.ticker}: r = ${val >= 0 ? '+' : ''}${val.toFixed(2)}`}
                                >
                                  <span>{val >= 0 ? '+' : ''}{val.toFixed(2)}</span>
                                </button>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Heatmap Legend Bar */}
                <div className="pt-2 border-t border-[#23324B] flex flex-wrap items-center justify-between gap-2 text-[10px] text-[#94A3B8]">
                  <span className="font-bold uppercase tracking-wider text-[#E2E8F0]">Heatmap Scale:</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded bg-[#10B981]" />
                      <span>Strong Co-Movement (&gt;0.80)</span>
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded bg-[#38BDF8]" />
                      <span>Moderate (0.50–0.79)</span>
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded bg-[#1B283E] border border-[#23324B]" />
                      <span>Low / Unbound (0.00–0.49)</span>
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded bg-[#F87171]" />
                      <span>Negative / Hedge (&lt;0.00)</span>
                    </span>
                  </div>
                </div>
              </div>

              {/* Pair Inspection Detail Card (4 cols on desktop) */}
              <div className="lg:col-span-4 min-w-0 max-w-full bg-[#060B14] rounded-md border border-[#23324B] p-4 flex flex-col justify-between space-y-3 font-mono-numbers">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-1.5 pb-2 border-b border-[#23324B]">
                    <span className="text-xs font-bold text-[#E2E8F0] flex items-center gap-1.5 uppercase min-w-0 truncate">
                      <Scale className="w-4 h-4 text-[#38BDF8] shrink-0" />
                      <span className="truncate">Pair Risk Inspector</span>
                    </span>
                    <span className="badge-delta badge-delta-armed">
                      {activePairDetails.asset1} / {activePairDetails.asset2}
                    </span>
                  </div>

                  {/* Core Metrics Ribbon */}
                  <div className="grid grid-cols-2 gap-2 mt-3">
                    <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B]">
                      <span className="text-[10px] text-[#94A3B8] block uppercase">Correlation (r)</span>
                      <span className={`text-lg font-extrabold mt-0.5 block ${
                        activePairDetails.corr >= 0.75
                          ? 'text-[#10B981]'
                          : activePairDetails.corr < 0
                          ? 'text-[#F87171]'
                          : 'text-[#38BDF8]'
                      }`}>
                        {activePairDetails.corr >= 0 ? '+' : ''}{activePairDetails.corr.toFixed(2)}
                      </span>
                      <span className="text-[9px] text-[#94A3B8]">{activePairDetails.strength}</span>
                    </div>

                    <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B]">
                      <span className="text-[10px] text-[#94A3B8] block uppercase">Relative Beta (β)</span>
                      <span className="text-lg font-extrabold text-[#F59E0B] mt-0.5 block">
                        {activePairDetails.beta.toFixed(2)}x
                      </span>
                      <span className="text-[9px] text-[#94A3B8]">
                        {activePairDetails.beta > 1.2 ? 'Amplified Volatility' : 'Defensive / Stable'}
                      </span>
                    </div>
                  </div>

                  {/* 24h Live Spread and Prices */}
                  <div className="mt-3 p-2.5 rounded bg-[#0E1626] border border-[#23324B] space-y-1.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-[#94A3B8]">{activePairDetails.asset1} 24h Return:</span>
                      <span className={`font-bold ${activePairDetails.m1Change >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                        {activePairDetails.m1Change >= 0 ? '+ ▲ ' : '- ▼ '}
                        {activePairDetails.m1Change.toFixed(2)}%
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-[#94A3B8]">{activePairDetails.asset2} 24h Return:</span>
                      <span className={`font-bold ${activePairDetails.m2Change >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                        {activePairDetails.m2Change >= 0 ? '+ ▲ ' : '- ▼ '}
                        {activePairDetails.m2Change.toFixed(2)}%
                      </span>
                    </div>
                    <div className="flex items-center justify-between pt-1 border-t border-[#23324B] text-[11px]">
                      <span className="text-[#94A3B8]">24h Return Divergence:</span>
                      <span className="font-bold text-[#E2E8F0]">
                        {Math.abs(activePairDetails.m1Change - activePairDetails.m2Change).toFixed(2)}% Spread
                      </span>
                    </div>
                  </div>

                  {/* Portfolio Guidance */}
                  <div className="mt-3 p-3 rounded bg-[#141E30] border border-[#38BDF8]/35 text-xs space-y-1">
                    <span className="text-[10px] font-bold text-[#38BDF8] uppercase tracking-wider block">
                      Portfolio Risk & Sizing Guidance:
                    </span>
                    <p className="text-[#E2E8F0] text-[11px] leading-relaxed">
                      {activePairDetails.guidance}
                    </p>
                  </div>
                </div>

                <div className="p-2 rounded bg-[#0E1626] border border-[#23324B] text-[10px] text-[#94A3B8] flex items-center gap-1.5">
                  <Info className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                  <span>Calculated from Delta Exchange India rolling OHLCV returns.</span>
                </div>
              </div>
            </div>

            {/* Sub-Chart: Asset Beta to Bitcoin Benchmark Bar Chart */}
            <div className="bg-[#060B14] rounded-md border border-[#23324B] p-3 sm:p-4 space-y-2 font-mono-numbers">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#E2E8F0] uppercase tracking-wider flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-[#F59E0B]" />
                  <span>Asset Beta Relative to Bitcoin (BTC Parity = 1.00x)</span>
                </span>
                <span className="text-[11px] text-[#94A3B8]">
                  Higher Beta (&gt;1.2x) implies higher volatility displacement during market expansions and contractions
                </span>
              </div>

              <div className="h-[220px] w-full pt-2">
                <ResponsiveContainer width="100%" height={212} minWidth={1} minHeight={1} initialDimension={{ width: 640, height: 212 }}>
                  <BarChart data={btcBetaBarData} margin={{ top: 15, right: 20, left: 0, bottom: 5 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#23324B" opacity={0.6} />
                    <XAxis dataKey="ticker" stroke="#64748B" fontSize={11} tickLine={false} />
                    <YAxis stroke="#64748B" fontSize={10} domain={[0, 2.0]} tickFormatter={(val) => `${val}x`} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0E1626',
                        borderColor: '#23324B',
                        borderRadius: '6px',
                        fontSize: '11px',
                        color: '#E2E8F0',
                      }}
                      formatter={(val: any, name: any, item: any) => [
                        `${Number(val).toFixed(2)}x Beta vs BTC (r = +${item.payload.correlation.toFixed(2)})`,
                        item.payload.name,
                      ]}
                    />
                    <ReferenceLine
                      y={1.0}
                      stroke="#38BDF8"
                      strokeDasharray="3 3"
                      label={{ value: 'BTC Parity (1.0x)', fill: '#38BDF8', fontSize: 10, position: 'insideTopLeft' }}
                    />
                    <Bar dataKey="beta" radius={[4, 4, 0, 0]}>
                      {btcBetaBarData.map((entry, index) => (
                        <Cell key={`beta-cell-${index}`} fill={entry.color} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
        )}

        {/* ─── TAB 4: TRADE WIN / LOSS DISTRIBUTION (Recharts BarChart) ─── */}
        {activeMetricTab === 'DISTRIBUTION' && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-[#94A3B8] font-mono-numbers">
              <span className="font-semibold text-[#E2E8F0]">
                PnL Histogram: Trade Frequency by Profit/Loss Bucket
              </span>
              <span>Total Logged Trades: {stats.totalTrades}</span>
            </div>

            <div className="h-[360px] w-full pt-2">
              <ResponsiveContainer width="100%" height={352} minWidth={1} minHeight={1} initialDimension={{ width: 640, height: 352 }}>
                <BarChart data={pnlBucketsData} margin={{ top: 20, right: 20, left: 10, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#23324B" opacity={0.6} />
                  <XAxis dataKey="name" stroke="#64748B" fontSize={10} tickLine={false} />
                  <YAxis stroke="#64748B" fontSize={10} allowDecimals={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0E1626',
                      borderColor: '#23324B',
                      borderRadius: '6px',
                      fontSize: '11px',
                      color: '#E2E8F0',
                    }}
                    formatter={(value: any, name: any, item: any) => [
                      `${value} Trades (${item.payload.range})`,
                      'Frequency Count',
                    ]}
                  />
                  <Bar dataKey="count" radius={[4, 4, 0, 0]}>
                    {pnlBucketsData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.fill} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {/* ─── TAB 5: SUB-ENGINE ATTRIBUTION (Recharts Bar / Cards) ─── */}
        {activeMetricTab === 'ENGINES' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 font-mono-numbers">
              {engineBreakdownData.map((eng) => (
                <div
                  key={eng.shortName}
                  className="p-3.5 rounded-md bg-[#060B14] border border-[#23324B] flex flex-col justify-between space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#E2E8F0] flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: eng.color }} />
                      <span>{eng.name}</span>
                    </span>
                    <span className="text-[10px] text-[#94A3B8]">Attribution</span>
                  </div>
                  <div className={`text-xl font-extrabold ${eng.pnlUsd > 0 ? 'text-[#10B981]' : eng.pnlUsd < 0 ? 'text-[#F87171]' : 'text-[#94A3B8]'}`}>
                    {eng.pnlUsd > 0 ? '+ ▲ ' : eng.pnlUsd < 0 ? '- ▼ ' : ''}
                    {isCurrencyInr ? '₹' : '$'}
                    {Math.abs(isCurrencyInr ? eng.pnlInr : eng.pnlUsd).toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </div>
                  <div className="text-[10px] text-[#94A3B8] flex justify-between">
                    <span>Currency Native:</span>
                    <span>${eng.pnlUsd.toFixed(2)} USD</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="h-[280px] w-full pt-2">
              <ResponsiveContainer width="100%" height={272} minWidth={1} minHeight={1} initialDimension={{ width: 640, height: 272 }}>
                <BarChart data={engineBreakdownData} margin={{ top: 20, right: 30, left: 10, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#23324B" opacity={0.6} />
                  <XAxis dataKey="shortName" stroke="#64748B" fontSize={11} tickLine={false} />
                  <YAxis stroke="#64748B" fontSize={10} tickFormatter={(val) => `$${val}`} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0E1626',
                      borderColor: '#23324B',
                      borderRadius: '6px',
                      fontSize: '11px',
                      color: '#E2E8F0',
                    }}
                    formatter={(val: any) => [`$${Number(val).toLocaleString()}`, 'Net Sub-Engine P&L']}
                  />
                  <ReferenceLine y={0} stroke="#64748B" />
                  <Bar dataKey="pnlUsd" radius={[4, 4, 0, 0]}>
                    {engineBreakdownData.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {/* ─── TAB 6: STRATEGY BACKTESTER & CHART SIMULATION ─── */}
        {activeMetricTab === 'BACKTESTER' && (
          <div className="space-y-4 font-mono-numbers">
            {/* Visualized Toast Alert */}
            {chartVisualizedNotice && (
              <div className="p-3 rounded-md bg-[#141E30] border border-[#38BDF8] text-[#E2E8F0] text-xs flex items-center justify-between animate-fade-in">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-[#38BDF8] shrink-0" />
                  <span className="font-bold">{chartVisualizedNotice}</span>
                </div>
                <button
                  onClick={() => setChartVisualizedNotice(null)}
                  className="btn-delta-sm btn-secondary"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Backtester Strategy Config Bar */}
            <div className="p-3.5 rounded-md bg-[#060B14] border border-[#23324B] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-2.5 border-b border-[#23324B]">
                <div className="flex items-center gap-2">
                  <PlayCircle className="w-4 h-4 text-[#10B981]" />
                  <span className="panel-delta-title">
                    Institutional Strategy Simulation Parameters
                  </span>
                </div>
                <div className="text-[11px] text-[#94A3B8] flex items-center gap-2">
                  <span>Risk Budget:</span>
                  <span className="badge-delta badge-delta-live">
                    0.50% / Trade ($5.00 Cap)
                  </span>
                </div>
              </div>

              {/* Data Source Selection Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 p-2 rounded-md bg-[#0E1626] border border-[#23324B] text-xs font-mono-numbers">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[10px] text-[#94A3B8] uppercase font-bold">Data Mode:</span>
                  <div className="flex items-center gap-1 bg-[#060B14] p-1 rounded-md border border-[#23324B]">
                    <button
                      onClick={() => setBacktestDataSource('HISTORICAL_TRADES')}
                      className={`btn-delta-sm ${
                        backtestDataSource === 'HISTORICAL_TRADES'
                          ? 'btn-primary'
                          : 'btn-secondary'
                      }`}
                    >
                      <span>📊 Historical Trade History ({history.length} Live Logged)</span>
                    </button>
                    <button
                      onClick={() => setBacktestDataSource('STRATEGY_SIMULATION')}
                      className={`btn-delta-sm ${
                        backtestDataSource === 'STRATEGY_SIMULATION'
                          ? 'btn-toggle-active'
                          : 'btn-secondary'
                      }`}
                    >
                      <span>⚡ Dynamic Ladder Model Simulation</span>
                    </button>
                  </div>
                </div>

                <span className="text-[10px] text-[#94A3B8] hidden sm:inline">
                  {backtestDataSource === 'HISTORICAL_TRADES'
                    ? 'Replaying authentic trade entries, stop losses, and execution fills'
                    : 'Simulating 3-Stage Dynamic Cushion Ladder (+1.5R 30%, +2.5R 30%, ATR Trail)'}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                {/* Selector 1: Strategy Engine */}
                <div className="space-y-1">
                  <label className="text-[10px] text-[#94A3B8] uppercase font-bold">Strategy Engine</label>
                  <select
                    value={backtestStrategy}
                    onChange={(e) => setBacktestStrategy(e.target.value as any)}
                    className="w-full bg-[#0E1626] border border-[#23324B] rounded px-2.5 py-1.5 text-[#E2E8F0] text-xs focus:outline-none focus:border-[#38BDF8] cursor-pointer"
                  >
                    <option value="AI_AUTO_REGIME_ROUTER">AI Auto-Regime Router (All 3 Strategies)</option>
                    <option value="UNIFIED_MTF_PULLBACK">$50 Target · 15m MTF Pullback</option>
                    <option value="PA_SNIPER_25">$25 PA SNIPER · Pure Price Action</option>
                    <option value="CAMARILLA_SNAPBACK_25">$25 Trend &amp; S/R Pivot</option>
                    <option value="EMA_9_21_MOMENTUM_5M">$15 Target · 5m EMA 9/21 Cross</option>
                    <option value="WAREHOUSE_SIGNALS_REPLAY">Cloud Warehouse Signals Replay</option>
                  </select>
                </div>

                {/* Selector 2: Target Symbol */}
                <div className="space-y-1">
                  <label className="text-[10px] text-[#94A3B8] uppercase font-bold">Derivative Pair</label>
                  <div className="flex items-center gap-1">
                    {['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT'].map((sym) => (
                      <button
                        key={sym}
                        onClick={() => setBacktestSymbol(sym)}
                        className={`btn-delta-sm flex-1 ${
                          backtestSymbol === sym
                            ? 'btn-primary'
                            : 'btn-secondary'
                        }`}
                      >
                        {sym.replace('USDT', '')}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Selector 3: Sample Horizon */}
                <div className="space-y-1">
                  <label className="text-[10px] text-[#94A3B8] uppercase font-bold">Historical Window</label>
                  <div className="flex items-center gap-1">
                    {(['30D', '60D', '90D'] as const).map((period) => (
                      <button
                        key={period}
                        onClick={() => setBacktestPeriod(period)}
                        className={`btn-delta-sm flex-1 ${
                          backtestPeriod === period
                            ? 'btn-toggle-active'
                            : 'btn-secondary'
                        }`}
                      >
                        {period}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Backtest KPI Performance Summary Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 font-mono-numbers">
              <div className="p-3 rounded-md bg-[#060B14] border border-[#23324B]">
                <span className="text-[10px] text-[#94A3B8] uppercase font-bold">Simulated Trades</span>
                <div className="text-lg font-extrabold text-[#E2E8F0] mt-1">
                  {backtestEngineData.totalTrades}
                </div>
                <div className="text-[10px] text-[#94A3B8] mt-0.5">
                  Wins: {backtestEngineData.wins} · Losses: {backtestEngineData.losses}
                </div>
              </div>

              <div className="p-3 rounded-md bg-[#060B14] border border-[#23324B]">
                <span className="text-[10px] text-[#94A3B8] uppercase font-bold">Win Rate</span>
                <div className="text-lg font-extrabold text-[#10B981] mt-1">
                  {backtestEngineData.winRate}%
                </div>
                <div className="text-[10px] text-[#94A3B8] mt-0.5">
                  Profit Factor: {backtestEngineData.profitFactor}x
                </div>
              </div>

              <div className="p-3 rounded-md bg-[#060B14] border border-[#23324B]">
                <span className="text-[10px] text-[#94A3B8] uppercase font-bold">Net Simulated P&L</span>
                <div className={`text-lg font-extrabold mt-1 ${backtestEngineData.netPnlUsd > 0 ? 'text-[#10B981]' : backtestEngineData.netPnlUsd < 0 ? 'text-[#F87171]' : 'text-[#94A3B8]'}`}>
                  {backtestEngineData.netPnlUsd > 0 ? `+$${backtestEngineData.netPnlUsd}` : backtestEngineData.netPnlUsd < 0 ? `-$${Math.abs(backtestEngineData.netPnlUsd)}` : `$${Math.abs(backtestEngineData.netPnlUsd)}`}
                </div>
                <div className={`text-[10px] mt-0.5 ${backtestEngineData.netReturnPct > 0 ? 'text-[#10B981]' : backtestEngineData.netReturnPct < 0 ? 'text-[#F87171]' : 'text-[#94A3B8]'}`}>
                  {backtestEngineData.netReturnPct > 0 ? '+' : backtestEngineData.netReturnPct < 0 ? '-' : ''}{Math.abs(backtestEngineData.netReturnPct)}% on Capital
                </div>
              </div>

              <div className="p-3 rounded-md bg-[#060B14] border border-[#23324B]">
                <span className="text-[10px] text-[#94A3B8] uppercase font-bold">Trade Expectancy</span>
                <div className="text-lg font-extrabold text-[#38BDF8] mt-1">
                  +${backtestEngineData.avgExpectancyUsd}
                </div>
                <div className="text-[10px] text-[#94A3B8] mt-0.5">
                  +{backtestEngineData.avgExpectancyR}R per Trade
                </div>
              </div>

              <div className="p-3 rounded-md bg-[#060B14] border border-[#23324B]">
                <span className="text-[10px] text-[#94A3B8] uppercase font-bold">Max Drawdown</span>
                <div className="text-lg font-extrabold text-[#F59E0B] mt-1">
                  -{backtestEngineData.maxDrawdownPct}%
                </div>
                <div className="text-[10px] text-[#94A3B8] mt-0.5">
                  Well under 1.5% daily limit
                </div>
              </div>

              <div className="p-3 rounded-md bg-[#060B14] border border-[#23324B]">
                <span className="text-[10px] text-[#94A3B8] uppercase font-bold">Cushion Insulated</span>
                <div className="text-lg font-extrabold text-[#10B981] mt-1">
                  {backtestEngineData.cushionSavedCount} Trades
                </div>
                <div className="text-[10px] text-[#94A3B8] mt-0.5 truncate" title="Exited net-positive (+0.10R) on retest instead of flat scratch">
                  Saved from scratch-out
                </div>
              </div>
            </div>

            {/* Interactive Trade Price Trajectory Chart & Visualizer */}
            {activeSimTrade && (
              <div className="p-3.5 rounded-md bg-[#060B14] border border-[#23324B] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-2.5 border-b border-[#23324B]">
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-bold text-[#E2E8F0] flex items-center gap-2">
                      <span>Simulated Trade Lifecycle:</span>
                      <span className="text-[#38BDF8]">{activeSimTrade.id}</span>
                      <span className={`badge-delta ${
                        activeSimTrade.side === 'LONG'
                          ? 'badge-delta-live'
                          : 'badge-delta-danger'
                      }`}>
                        {activeSimTrade.side === 'LONG' ? '▲ LONG' : '▼ SHORT'}
                      </span>
                    </span>
                    <span className="text-[11px] text-[#94A3B8]">
                      Entry: <strong className="text-[#E2E8F0]">${activeSimTrade.entryPrice.toLocaleString()}</strong> · Exit: <strong className="text-[#E2E8F0]">${activeSimTrade.exitPrice.toLocaleString()}</strong> · PnL: <strong className={activeSimTrade.realisedPnlUsd > 0 ? 'text-[#10B981]' : activeSimTrade.realisedPnlUsd < 0 ? 'text-[#F87171]' : 'text-[#94A3B8]'}>{activeSimTrade.realisedPnlUsd > 0 ? `+$${activeSimTrade.realisedPnlUsd}` : activeSimTrade.realisedPnlUsd < 0 ? `-$${Math.abs(activeSimTrade.realisedPnlUsd)}` : `$0.00`} ({activeSimTrade.realisedR > 0 ? `+${activeSimTrade.realisedR}R` : activeSimTrade.realisedR < 0 ? `${activeSimTrade.realisedR}R` : `0R`})</strong>
                    </span>
                  </div>

                  <button
                    onClick={() => handleVisualizeOnChart(activeSimTrade)}
                    className="btn-delta-sm btn-toggle-active"
                    title="Transmit simulated entry, cushion stop, and ladder targets to Main Chart HUD"
                  >
                    <Target className="w-3.5 h-3.5 text-[#38BDF8]" />
                    <span>Visualize on Main Chart</span>
                  </button>
                </div>

                {/* Trajectory Recharts Chart */}
                <div className="h-[280px] w-full pt-1">
                  <ResponsiveContainer width="100%" height={276} minWidth={1} minHeight={1} initialDimension={{ width: 640, height: 276 }}>
                    <LineChart data={activeSimTrade.priceTrajectory} margin={{ top: 15, right: 25, left: 15, bottom: 5 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#23324B" opacity={0.6} />
                      <XAxis dataKey="label" stroke="#64748B" fontSize={10} tickLine={false} />
                      <YAxis
                        stroke="#64748B"
                        fontSize={10}
                        domain={['auto', 'auto']}
                        tickFormatter={(v) => `$${Number(v).toLocaleString()}`}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#0E1626',
                          borderColor: '#23324B',
                          borderRadius: '6px',
                          fontSize: '11px',
                          color: '#E2E8F0',
                        }}
                        formatter={(val: any, name: any, item: any) => [
                          `$${Number(val).toLocaleString()}${item.payload.event ? ` · ${item.payload.event}` : ''}`,
                          'Price',
                        ]}
                      />
                      {/* Key Price Levels */}
                      <ReferenceLine
                        y={activeSimTrade.entryPrice}
                        stroke="#38BDF8"
                        strokeDasharray="4 4"
                        label={{ value: `Entry ($${activeSimTrade.entryPrice.toLocaleString()})`, fill: '#38BDF8', fontSize: 10, position: 'insideTopLeft' }}
                      />
                      <ReferenceLine
                        y={activeSimTrade.initialStop}
                        stroke="#F87171"
                        strokeDasharray="4 4"
                        label={{ value: `Initial SL (-1.0R)`, fill: '#F87171', fontSize: 10, position: 'insideBottomLeft' }}
                      />
                      {activeSimTrade.stage1Executed && (
                        <ReferenceLine
                          y={activeSimTrade.cushionStop}
                          stroke="#F59E0B"
                          strokeDasharray="3 3"
                          label={{ value: `Half-Risk Cushion (-0.5R)`, fill: '#F59E0B', fontSize: 10, position: 'insideBottomRight' }}
                        />
                      )}
                      {activeSimTrade.stage2Executed && (
                        <ReferenceLine
                          y={activeSimTrade.profitStop}
                          stroke="#10B981"
                          strokeDasharray="3 3"
                          label={{ value: `Profit-Lock (+0.5R)`, fill: '#10B981', fontSize: 10, position: 'insideTopRight' }}
                        />
                      )}
                      <Line
                        type="monotone"
                        dataKey="price"
                        stroke={activeSimTrade.realisedPnlUsd > 0 ? '#10B981' : activeSimTrade.realisedPnlUsd < 0 ? '#F87171' : '#94A3B8'}
                        strokeWidth={2.5}
                        dot={{ r: 4, fill: '#38BDF8' }}
                        activeDot={{ r: 6, fill: '#38BDF8' }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>

                {/* Cushion Explanation Bar */}
                <div className="p-2.5 rounded bg-[#0E1626] border border-[#23324B] text-[11px] flex flex-wrap items-center justify-between gap-2 text-[#E2E8F0]">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#10B981] shrink-0" />
                    <span>
                      <strong className="text-[#E2E8F0]">Hybrid Dynamic Ladder Diagnostic:</strong> {activeSimTrade.exitReason}
                    </span>
                  </div>
                  <span className="text-[10px] text-[#94A3B8]">
                    Harvest: 30% @ +1.5R · 30% @ +2.5R · 40% ATR(14) Trail
                  </span>
                </div>
              </div>
            )}

            {/* Simulated Trades Table */}
            <div className="p-3.5 rounded-md bg-[#060B14] border border-[#23324B] space-y-2">
              <div className="flex items-center justify-between pb-2 border-b border-[#23324B]">
                <span className="text-xs font-bold text-[#E2E8F0] uppercase tracking-wider">
                  Simulated Strategy Trade Log ({backtestEngineData.simulatedTrades.length} Trades)
                </span>
                <span className="text-[10px] text-[#94A3B8]">
                  Click any trade row to simulate price trajectory &amp; send coordinates to chart
                </span>
              </div>

              {/* Mobile Stacked Cards (< 768px) */}
              <div className="md:hidden grid grid-cols-1 gap-2.5 max-h-[420px] overflow-y-auto">
                {backtestEngineData.simulatedTrades.map((t) => {
                  const isSelected = selectedSimTradeId === t.id;
                  const isWin = t.realisedPnlUsd > 0;
                  const isLoss = t.realisedPnlUsd < 0;
                  const stratLabel = (t as any).executedStrategyLabel || '$50 Target · 15m MTF';
                  const stratBadgeStyle = stratLabel.includes('$50')
                    ? 'bg-[#0E1626] text-[#10B981] border-[#23324B]'
                    : stratLabel.includes('$25')
                    ? 'bg-[#1B283E] text-[#38BDF8] border-[#38BDF8]/40'
                    : stratLabel.includes('$15')
                    ? 'bg-[#0E1626] text-[#F59E0B] border-[#23324B]'
                    : 'bg-[#141E30] text-[#E2E8F0] border-[#23324B]';

                  return (
                    <div
                      key={`mob-sim-${t.id}`}
                      onClick={() => setSelectedSimTradeId(t.id)}
                      className={`rounded-lg border p-3 space-y-2 text-xs font-mono-numbers cursor-pointer ${
                        isSelected
                          ? 'bg-[#141E30] border-[#38BDF8]/60'
                          : 'bg-[#0E1626] border-[#23324B]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="font-bold text-[#E2E8F0]">{t.id}</span>
                          <span className={`badge-delta ${t.side === 'LONG' ? 'badge-delta-live' : 'badge-delta-danger'}`}>
                            {t.side === 'LONG' ? '▲ LONG' : '▼ SHORT'}
                          </span>
                        </div>
                        <span className={`font-bold shrink-0 ${isWin ? 'text-[#10B981]' : isLoss ? 'text-[#F87171]' : 'text-[#94A3B8]'}`}>
                          {isWin ? `+$${t.realisedPnlUsd}` : isLoss ? `-$${Math.abs(t.realisedPnlUsd)}` : `$${Math.abs(t.realisedPnlUsd)}`} ({t.realisedR > 0 ? `+${t.realisedR}R` : t.realisedR < 0 ? `${t.realisedR}R` : `0R`})
                        </span>
                      </div>

                      <div>
                        <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold border ${stratBadgeStyle}`}>
                          {stratLabel}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#23324B] text-[11px]">
                        <div>
                          <span className="text-[10px] text-[#94A3B8] block font-sans">Entry → Exit</span>
                          <span className="text-[#E2E8F0] font-semibold">
                            ${t.entryPrice.toLocaleString()} → ${t.exitPrice.toLocaleString()}
                          </span>
                        </div>
                        <div className="text-right">
                          <span className="text-[10px] text-[#94A3B8] block font-sans">Initial SL / Stage 1</span>
                          <span>
                            <span className="text-[#F87171]">${t.initialStop.toLocaleString()}</span>
                            <span className="text-[#64748B] mx-1">/</span>
                            <span className="text-[#38BDF8]">${t.stage1Price.toLocaleString()}</span>
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#23324B]">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedSimTradeId(t.id);
                          }}
                          className="btn-delta-sm btn-secondary min-h-[44px] w-full justify-center"
                        >
                          Focus
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedSimTradeId(t.id);
                            handleVisualizeOnChart(t);
                          }}
                          className="btn-delta-sm btn-toggle-active min-h-[44px] w-full justify-center"
                        >
                          <span>Main Chart</span>
                          <span>↗</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop Multi-Column Table (>= 768px) */}
              <div className="hidden md:block overflow-x-auto max-h-[300px]">
                <table className="w-full text-left text-xs font-mono-numbers">
                  <thead>
                    <tr className="border-b border-[#23324B] text-[#94A3B8] text-[10px] uppercase">
                      <th className="sticky left-0 z-10 bg-[#0E1626] py-2 px-2.5 border-r border-[#23324B] sm:border-r-0 whitespace-nowrap">Trade ID</th>
                      <th className="py-2 px-2.5">Strategy</th>
                      <th className="py-2 px-2.5">Side</th>
                      <th className="py-2 px-2.5">Entry</th>
                      <th className="py-2 px-2.5">Initial SL</th>
                      <th className="py-2 px-2.5">Stage 1 (+1.5R)</th>
                      <th className="py-2 px-2.5">Cushion Stop</th>
                      <th className="py-2 px-2.5">Exit Price</th>
                      <th className="py-2 px-2.5 text-right">Realised PnL</th>
                      <th className="py-2 px-2.5">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#23324B]">
                    {backtestEngineData.simulatedTrades.map((t) => {
                      const isSelected = selectedSimTradeId === t.id;
                      const isWin = t.realisedPnlUsd > 0;
                      const isLoss = t.realisedPnlUsd < 0;
                      const stratLabel = (t as any).executedStrategyLabel || '$50 Target · 15m MTF';
                      const stratBadgeStyle = stratLabel.includes('$50')
                        ? 'bg-[#0E1626] text-[#10B981] border-[#23324B]'
                        : stratLabel.includes('$25')
                        ? 'bg-[#1B283E] text-[#38BDF8] border-[#38BDF8]/40'
                        : stratLabel.includes('$15')
                        ? 'bg-[#0E1626] text-[#F59E0B] border-[#23324B]'
                        : 'bg-[#141E30] text-[#E2E8F0] border-[#23324B]';

                      return (
                        <tr
                          key={t.id}
                          onClick={() => setSelectedSimTradeId(t.id)}
                          className={`cursor-pointer ${
                            isSelected ? 'bg-[#1B283E]' : ''
                          }`}
                        >
                          <td className="sticky left-0 z-10 bg-[#0E1626] py-2 px-2.5 font-bold text-[#E2E8F0] flex items-center gap-1.5 border-r border-[#23324B] sm:border-r-0 whitespace-nowrap">
                            {isSelected && <span className="w-1.5 h-1.5 rounded-full bg-[#38BDF8]" />}
                            <span>{t.id}</span>
                          </td>
                          <td className="py-2 px-2.5 whitespace-nowrap">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${stratBadgeStyle}`}>
                              {stratLabel}
                            </span>
                          </td>
                          <td className="py-2 px-2.5">
                            <span className={`badge-delta ${
                              t.side === 'LONG'
                                ? 'badge-delta-live'
                                : 'badge-delta-danger'
                            }`}>
                              {t.side === 'LONG' ? '▲ LONG' : '▼ SHORT'}
                            </span>
                          </td>
                          <td className="py-2 px-2.5 text-[#E2E8F0]">${t.entryPrice.toLocaleString()}</td>
                          <td className="py-2 px-2.5 text-[#F87171]">${t.initialStop.toLocaleString()}</td>
                          <td className="py-2 px-2.5 text-[#38BDF8]">${t.stage1Price.toLocaleString()}</td>
                          <td className="py-2 px-2.5 text-[#F59E0B]">${t.cushionStop.toLocaleString()}</td>
                          <td className="py-2 px-2.5 text-[#E2E8F0] font-bold">${t.exitPrice.toLocaleString()}</td>
                          <td className={`py-2 px-2.5 text-right font-bold ${
                            isWin ? 'text-[#10B981]' : isLoss ? 'text-[#F87171]' : 'text-[#94A3B8]'
                          }`}>
                            {isWin ? `+$${t.realisedPnlUsd}` : isLoss ? `-$${Math.abs(t.realisedPnlUsd)}` : `$${Math.abs(t.realisedPnlUsd)}`} ({t.realisedR > 0 ? `+${t.realisedR}R` : t.realisedR < 0 ? `${t.realisedR}R` : `0R`})
                          </td>
                          <td className="py-2 px-2.5">
                            <div className="flex items-center gap-1.5">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedSimTradeId(t.id);
                                }}
                                className="btn-delta-sm btn-secondary"
                                title="Inspect on local trajectory chart"
                              >
                                Focus
                              </button>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedSimTradeId(t.id);
                                  handleVisualizeOnChart(t);
                                }}
                                className="btn-delta-sm btn-toggle-active"
                                title="Visualize simulated entry and exit points on Main Candlestick Chart"
                              >
                                <span>Main Chart</span>
                                <span>↗</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ─── TAB 7: TRADE JOURNAL & POST-TRADE PSYCHOLOGY ─── */}
        {activeMetricTab === 'JOURNAL' && (
          <TradeJournal
            history={filteredHistory}
            currencyPrefix={currencyPrefix}
            exchangeRate={displayScaleRate}
          />
        )}

        {/* ─── TAB 8: PROFIT LADDER REACH & RUNNER GIVEBACK ─── */}
        {activeMetricTab === 'LADDER_INSIGHTS' && (
          <ProfitLadderInsightsPanel
            history={filteredHistory}
            currencyPrefix={currencyPrefix}
            exchangeRate={displayScaleRate}
            tradingMode={tradingMode}
          />
        )}

        {/* ─── TAB 9: LIVE ACCOUNT SYNC & DIAGNOSTICS ─── */}
        {activeMetricTab === 'LIVE_SYNC' && (
          <LiveAccountSyncDiagnosticsPanel />
        )}
      </div>

      {/* 2B. STRATEGY ATTRIBUTION & PNL COMPARISON (Full Width) */}
      <div className="panel-delta p-5 space-y-4" data-testid="strategy-attribution-pnl-comparison">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#23324B]">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#38BDF8]" />
            <h2 className="panel-delta-title">
              Strategy Attribution &amp; PnL Comparison ($50 Swing vs $25 PA SNIPER vs $15 Micro)
            </h2>
          </div>
          <span className="text-[11px] text-[#94A3B8] font-mono-numbers">
            100% Attributed to Active Strategy Tiers · Click any card to filter Execution Log
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 font-mono-numbers">
          {threeStrategyAttributionCards.map((card) => {
            const isSelected = strategyFilter === card.code;
            const pnlColorClass =
              card.netPnlUsd > 0
                ? 'text-[#10B981]'
                : card.netPnlUsd < 0
                ? 'text-[#F87171]'
                : 'text-[#94A3B8]';
            const expColorClass =
              card.avgExpectancyUsd > 0
                ? 'text-[#10B981]'
                : card.avgExpectancyUsd < 0
                ? 'text-[#F87171]'
                : 'text-[#94A3B8]';

            return (
              <div
                key={card.code}
                onClick={() => setStrategyFilter((prev) => (prev === card.code ? 'ALL' : card.code))}
                className={`p-3.5 rounded-md bg-[#060B14] border transition cursor-pointer flex flex-col justify-between space-y-2.5 ${
                  card.accentBorder
                } ${isSelected ? 'ring-2 ring-[#38BDF8]/60 bg-[#1B283E]' : ''}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-extrabold text-[#E2E8F0] tracking-wide">
                      {card.title}
                    </div>
                    <div className="text-[10px] text-[#94A3B8] mt-0.5">
                      {card.subtitle}
                    </div>
                  </div>
                  <span className={`px-2 py-0.5 rounded text-[9.5px] font-bold border shrink-0 ${card.accentBadge}`}>
                    {card.goalBadge}
                  </span>
                </div>

                {/* Net PnL Readout in INR & USD with strict zero-crossing coloring */}
                <div className="p-2.5 rounded-md bg-[#0E1626] border border-[#23324B] flex items-baseline justify-between gap-2">
                  <div>
                    <span className="text-[9.5px] text-[#94A3B8] uppercase font-bold block">
                      Net Realized PnL (INR / USD)
                    </span>
                    <div className={`text-lg font-extrabold mt-0.5 tabular-nums ${pnlColorClass}`}>
                      {card.netPnlInr > 0 ? '+₹' : card.netPnlInr < 0 ? '-₹' : '₹'}
                      {Math.abs(card.netPnlInr).toLocaleString('en-IN', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </div>
                  </div>
                  <div className={`text-xs font-bold tabular-nums ${pnlColorClass}`}>
                    ({card.netPnlUsd > 0 ? '+$' : card.netPnlUsd < 0 ? '-$' : '$'}
                    {Math.abs(card.netPnlUsd).toFixed(2)})
                  </div>
                </div>

                {/* Win Rate %, Trades Count, Avg Expectancy */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-[10.5px]">
                  <div className="p-2 rounded bg-[#0E1626] border border-[#23324B]">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">Win Rate %</span>
                    <span className="text-xs font-extrabold text-[#38BDF8] mt-0.5 block tabular-nums">
                      {card.winRate.toFixed(1)}%
                    </span>
                  </div>
                  <div className="p-2 rounded bg-[#0E1626] border border-[#23324B]">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">Trades Count</span>
                    <span className="text-xs font-extrabold text-[#E2E8F0] mt-0.5 block tabular-nums">
                      {card.tradesCount} <span className="text-[9px] text-[#94A3B8] font-normal">({card.winCount}W/{card.lossCount}L)</span>
                    </span>
                  </div>
                  <div className="p-2 rounded bg-[#0E1626] border border-[#23324B]">
                    <span className="text-[9px] text-[#94A3B8] uppercase block">Avg Expectancy</span>
                    <span className={`text-xs font-extrabold mt-0.5 block tabular-nums ${expColorClass}`}>
                      {card.avgExpectancyInr > 0 ? '+₹' : card.avgExpectancyInr < 0 ? '-₹' : '₹'}
                      {Math.abs(card.avgExpectancyInr).toFixed(0)}{' '}
                      <span className="text-[9px] opacity-80">
                        ({card.avgExpectancyUsd > 0 ? '+$' : card.avgExpectancyUsd < 0 ? '-$' : '$'}
                        {Math.abs(card.avgExpectancyUsd).toFixed(2)})
                      </span>
                    </span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════════════════════
          3. RECENT CLOSED TRADES LOG & AUDIT LEDGER (Full Width)
          ═══════════════════════════════════════════════════════════════════════════ */}
      <div className="panel-delta p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-[#23324B]">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-[#38BDF8]" />
            <h2 className="panel-delta-title">
              Completed Trades &amp; Execution Log ({strategyFilteredHistory.length})
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {historySyncStatus && (
              <span className="text-[10.5px] font-mono px-2 py-0.5 rounded bg-[#141E30] border border-[#38BDF8]/40 text-[#38BDF8]">
                {historySyncStatus}
              </span>
            )}
            <button
              type="button"
              onClick={handleManualRefreshHistory}
              disabled={isSyncingHistory}
              className="btn-delta btn-secondary text-[11px] py-1 px-2.5 flex items-center gap-1.5 transition-all"
              title="Sync executed fills ledger and reconcile trade history"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncingHistory ? 'animate-spin text-[#38BDF8]' : ''}`} />
              <span>{isSyncingHistory ? 'Syncing...' : 'Refresh History'}</span>
            </button>
            <span className="text-[11px] text-[#94A3B8] font-mono-numbers">
              INR/USD Exchange: ₹{effectiveRate}/$
            </span>
          </div>
        </div>

        {/* Strategy Filter Bar above Completed Trades & Execution Log */}
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3 p-1.5 rounded-md bg-[#060B14] border border-[#23324B] text-xs font-mono-numbers">
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-[10px] text-[#94A3B8] uppercase font-bold px-2">Strategy Filter:</span>
            {(
              [
                { id: 'ALL', label: `All Strategies (${sortedHistory.length})` },
                { id: 'MTF_50', label: '$50 Target (15m MTF)' },
                { id: 'CAMARILLA_25', label: '$25 PA SNIPER' },
                { id: 'EMA_15', label: '$15 Target (5m EMA)' },
                { id: 'OPTIONS_LAB', label: 'Options Lab' },
                { id: 'MANUAL_DESK', label: 'Manual Desk' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStrategyFilter(tab.id)}
                className={`min-h-[44px] sm:min-h-0 px-2.5 py-1 rounded text-[11px] transition cursor-pointer ${
                  strategyFilter === tab.id
                    ? 'bg-[#38BDF8] text-[#082F49] font-semibold border border-[#38BDF8]'
                    : 'bg-[#141E30] text-[#94A3B8] font-bold border border-[#23324B] hover:text-[#E2E8F0]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <span className="text-[10px] text-[#64748B] px-2">
            Showing {Math.min(20, strategyFilteredHistory.length)} of {strategyFilteredHistory.length} matching trades
          </span>
        </div>

        {strategyFilteredHistory.length === 0 ? (
          <div className="py-8 text-center text-[#64748B] text-xs font-mono-numbers">
            No closed trades logged for the selected strategy filter yet. Execute trades from the Dashboard or Sniper Engine to populate live performance analytics.
          </div>
        ) : (
          <>
            {/* Mobile Stacked Closed Trade Cards (< 768px) */}
            <div className="md:hidden grid grid-cols-1 gap-2.5">
              {strategyFilteredHistory.slice(0, 20).map((trade) => {
                const isMultiLegGroup = Boolean(
                  trade.isStrategyGroupSummary && trade.childLegs && trade.childLegs.length > 0
                );
                const isExpanded = isMultiLegGroup && Boolean(expandedStrategyGroups[trade.id]);
                const tradeNetUsd = isMultiLegGroup
                  ? Number(trade.netStrategyPnlUsd ?? trade.realisedPnl ?? 0)
                  : Number(trade.realisedPnl || 0);
                const pnlInr = isMultiLegGroup
                  ? Number(trade.netStrategyPnlInr ?? +(tradeNetUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2))
                  : +(tradeNetUsd * effectiveRate).toFixed(2);
                const stratMeta = classifyTradeStrategyMode(trade);
                const statusBadge = resolveTradeOutcomeStatusBadge(trade);

                return (
                  <div
                    key={`mob-hist-${trade.id}`}
                    onClick={isMultiLegGroup ? () => toggleStrategyGroup(trade.id) : undefined}
                    className={`rounded-lg border p-3 space-y-2 text-xs font-mono-numbers ${
                      isMultiLegGroup
                        ? 'bg-[#141E30] border-[#38BDF8]/40 cursor-pointer'
                        : 'bg-[#0E1626] border-[#23324B]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {isMultiLegGroup && (
                            <span className="text-[#38BDF8] shrink-0">
                              {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                            </span>
                          )}
                          <span className="font-bold text-[#F8FAFC] break-words">
                            {isMultiLegGroup
                              ? `${trade.strategyDisplayLabel || trade.strategyGroupName} (${trade.underlyingSymbol || 'OPT'})`
                              : trade.symbol}
                          </span>
                          {isMultiLegGroup ? (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#060B14] text-[#38BDF8] border border-[#38BDF8]/40">
                              {trade.strategyLegCount || trade.childLegs?.length} LEGS
                            </span>
                          ) : (
                            <span className={`badge-delta ${trade.side === 'LONG' ? 'badge-delta-live' : 'badge-delta-danger'}`}>
                              {trade.side === 'LONG' ? '▲ LONG' : '▼ SHORT'}
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-[#94A3B8] tabular-nums">
                          {formatIstDateTime(trade.closedAt || trade.openedAt)}
                        </div>
                      </div>

                      <div className={`text-right font-bold shrink-0 ${getValueSentimentClass(tradeNetUsd)}`}>
                        {isMultiLegGroup ? (
                          <div className="leading-tight">
                            <div>
                              {tradeNetUsd > 0 ? '+$' : tradeNetUsd < 0 ? '-$' : '$'}
                              {Math.abs(tradeNetUsd).toFixed(2)}
                            </div>
                            <div className="text-[10px] opacity-85 font-semibold">
                              {pnlInr > 0 ? '+₹' : pnlInr < 0 ? '-₹' : '₹'}
                              {Math.abs(pnlInr).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                            </div>
                          </div>
                        ) : (
                          <div>
                            {tradeNetUsd > 0 ? '+ ▲ ' : tradeNetUsd < 0 ? '- ▼ ' : ''}
                            {isCurrencyInr ? '₹' : '$'}
                            {Math.abs(isCurrencyInr ? pnlInr : tradeNetUsd).toFixed(2)}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${stratMeta.badgeClass}`}>
                        {stratMeta.badgeLabel}
                      </span>
                      <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold ${statusBadge.badgeClass}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dotClass}`} />
                        <span>{statusBadge.label}</span>
                      </span>
                      {statusBadge.secondaryLabel && (
                        <span className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[9.5px] font-semibold ${statusBadge.secondaryBadgeClass}`}>
                          {statusBadge.secondaryLabel}
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#23324B] text-[11px]">
                      <div>
                        <span className="text-[10px] text-[#94A3B8] block font-sans">
                          {isMultiLegGroup ? 'Expiry / Size' : 'Entry → Exit'}
                        </span>
                        <span className="text-[#E2E8F0]">
                          {isMultiLegGroup
                            ? `${trade.expiryDdMmYy || 'Expiry'} · ${trade.size} cts`
                            : `$${trade.entryPrice.toLocaleString()} → $${trade.exitPrice.toLocaleString()}`}
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-[10px] text-[#94A3B8] block font-sans">
                          {isMultiLegGroup ? 'Total Fees' : 'Size'}
                        </span>
                        <span className="text-[#E2E8F0]">
                          {isMultiLegGroup
                            ? `$${Number(trade.totalGroupFeesWithGstUsd ?? trade.commission ?? 0).toFixed(2)}`
                            : trade.size}
                        </span>
                      </div>
                    </div>

                    {trade.reason && (
                      <div className="text-[11px] text-[#94A3B8] font-sans break-words pt-1.5 border-t border-[#23324B]/70">
                        {trade.reason}
                      </div>
                    )}

                    {isMultiLegGroup && isExpanded && trade.childLegs && (
                      <div className="space-y-1.5 pt-2 border-t border-[#23324B]">
                        {trade.childLegs.map((leg, lIdx) => {
                          const legPnlUsd = Number(leg.realisedPnl || 0);
                          const legPnlInr = +(legPnlUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2);
                          return (
                            <div
                              key={`mob-pa-leg-${trade.id}-${leg.id || lIdx}`}
                              className="rounded-md bg-[#060B14] border border-[#23324B] p-2 flex items-center justify-between gap-2 text-[10.5px]"
                            >
                              <div className="min-w-0">
                                <div className="font-semibold text-[#E2E8F0] truncate">└ {leg.symbol}</div>
                                <div className="text-[#94A3B8]">
                                  {leg.side} · {leg.size} cts · ${Number(leg.entryPrice || 0).toLocaleString()} → ${Number(leg.exitPrice || 0).toLocaleString()}
                                </div>
                              </div>
                              <div className={`text-right font-semibold shrink-0 ${getValueSentimentClass(legPnlUsd)}`}>
                                <div>{legPnlUsd >= 0 ? '+$' : '-$'}{Math.abs(legPnlUsd).toFixed(2)}</div>
                                <div className="text-[9.5px] opacity-75">
                                  {legPnlInr >= 0 ? '+₹' : '-₹'}{Math.abs(legPnlInr).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Desktop Multi-Column Table (>= 768px) */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs font-mono-numbers">
                <thead>
                  <tr className="border-b border-[#23324B] text-[#94A3B8] text-[10px] uppercase select-none">
                  <th
                    onClick={() => toggleSort('closedAt')}
                    className="sticky left-0 z-10 bg-[#0E1626] py-2 px-2.5 cursor-pointer hover:text-[#38BDF8] transition-colors border-r border-[#23324B] sm:border-r-0 whitespace-nowrap"
                    title="Sort by Trade Close Date/Time"
                  >
                    <span className="flex items-center gap-1">
                      Time
                      {historySortField === 'closedAt' && (
                        <span className="text-[#38BDF8] text-[11px]">
                          {historySortDir === 'asc' ? '▲' : '▼'}
                        </span>
                      )}
                    </span>
                  </th>
                  <th
                    onClick={() => toggleSort('symbol')}
                    className="py-2 px-2.5 cursor-pointer hover:text-[#38BDF8] transition-colors"
                    title="Sort alphabetically by Contract Symbol"
                  >
                    <span className="flex items-center gap-1">
                      Symbol
                      {historySortField === 'symbol' && (
                        <span className="text-[#38BDF8] text-[11px]">
                          {historySortDir === 'asc' ? '▲' : '▼'}
                        </span>
                      )}
                    </span>
                  </th>
                  <th className="py-2 px-2.5">Strategy</th>
                  <th className="py-2 px-2.5">Side</th>
                  <th className="py-2 px-2.5">Size</th>
                  <th className="py-2 px-2.5">Entry</th>
                  <th className="py-2 px-2.5">Exit</th>
                  <th
                    onClick={() => toggleSort('realisedPnl')}
                    className="py-2 px-2.5 text-right cursor-pointer hover:text-[#38BDF8] transition-colors"
                    title="Sort by Realised PnL"
                  >
                    <span className="flex items-center justify-end gap-1">
                      Realised PnL
                      {historySortField === 'realisedPnl' && (
                        <span className="text-[#38BDF8] text-[11px]">
                          {historySortDir === 'asc' ? '▲' : '▼'}
                        </span>
                      )}
                    </span>
                  </th>
                  <th className="py-2 px-2.5">Status</th>
                  <th className="py-2 px-2.5">Exit Reason / Strategy</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#23324B]">
                {strategyFilteredHistory.slice(0, 20).map((trade) => {
                  const isMultiLegGroup = Boolean(
                    trade.isStrategyGroupSummary && trade.childLegs && trade.childLegs.length > 0
                  );
                  const isExpanded = isMultiLegGroup && Boolean(expandedStrategyGroups[trade.id]);
                  const tradeNetUsd = isMultiLegGroup
                    ? Number(trade.netStrategyPnlUsd ?? trade.realisedPnl ?? 0)
                    : Number(trade.realisedPnl || 0);
                  const pnlInr = isMultiLegGroup
                    ? Number(trade.netStrategyPnlInr ?? +(tradeNetUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2))
                    : +(tradeNetUsd * effectiveRate).toFixed(2);
                  const stratMeta = classifyTradeStrategyMode(trade);
                  const stratBadgeStyle = stratMeta.badgeClass;
                  const statusBadge = resolveTradeOutcomeStatusBadge(trade);

                  // Fee, GST, Slippage & Strategy Tag calculation for interactive tooltip
                  const contractVal = trade.symbol.includes('BTC') ? 0.001 : trade.symbol.includes('ETH') ? 0.01 : 1;
                  const notional = Math.abs(trade.size || 0) * (trade.exitPrice || trade.entryPrice || 0) * contractVal;
                  const estTakerFeeUsd = isMultiLegGroup
                    ? Number(trade.totalGroupFeesUsd || 0)
                    : +(notional * 0.0005).toFixed(3);
                  const estGstUsd = isMultiLegGroup
                    ? +(Number(trade.totalGroupFeesWithGstUsd || 0) - Number(trade.totalGroupFeesUsd || 0)).toFixed(3)
                    : +(estTakerFeeUsd * 0.18).toFixed(3);
                  const estTotalFeeUsd = isMultiLegGroup
                    ? Number(trade.totalGroupFeesWithGstUsd || trade.commission || 0)
                    : +(estTakerFeeUsd + estGstUsd).toFixed(3);
                  const estSlippageUsd = +(notional * 0.0002).toFixed(3);

                  const reasonLow = String(trade.reason || '').toLowerCase();
                  const strategyTag = isMultiLegGroup
                    ? `${trade.strategyDisplayLabel || trade.strategyGroupName} · 1 Strategy Trade`
                    : reasonLow.includes('sniper')
                    ? 'Sniper Momentum'
                    : reasonLow.includes('option') || trade.symbol.startsWith('C-') || trade.symbol.startsWith('P-')
                    ? 'Options CPR Strategy'
                    : reasonLow.includes('ratchet') || reasonLow.includes('trailing')
                    ? 'Ratchet Trailing SL'
                    : reasonLow.includes('tp') || reasonLow.includes('target')
                    ? 'Target Milestone TP'
                    : reasonLow.includes('sl') || reasonLow.includes('stop loss')
                    ? 'Stop Loss Risk Exit'
                    : reasonLow.includes('reconciliation')
                    ? 'Exchange Reconciled'
                    : stratMeta.name;

                  return (
                    <React.Fragment key={trade.id}>
                      <tr
                        onClick={isMultiLegGroup ? () => toggleStrategyGroup(trade.id) : undefined}
                        className={`relative ${
                          isMultiLegGroup ? 'bg-[#141E30] cursor-pointer' : ''
                        }`}
                        title={isMultiLegGroup ? 'Click to expand individual multi-leg option fills' : undefined}
                      >
                        <td className="sticky left-0 z-10 bg-[#0E1626] py-2 px-2.5 text-[#94A3B8] whitespace-nowrap tabular-nums border-r border-[#23324B] sm:border-r-0">
                          {formatIstDateTime(trade.closedAt || trade.openedAt)}
                        </td>
                        <td className="py-2 px-2.5 font-bold text-[#E2E8F0] relative">
                          <span className="flex items-center gap-1.5">
                            {isMultiLegGroup && (
                              <span className="text-[#38BDF8] shrink-0">
                                {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                              </span>
                            )}
                            <span>
                              {isMultiLegGroup
                                ? `${trade.strategyDisplayLabel || trade.strategyGroupName} (${trade.underlyingSymbol || 'OPT'})`
                                : trade.symbol}
                            </span>
                            <Info className="w-3 h-3 text-[#64748B] opacity-75" />
                          </span>

                          {/* Interactive Tooltip on Hover */}
                          <div className="hidden">
                            <div className="flex items-center justify-between pb-1.5 mb-1.5 border-b border-[#23324B]">
                              <span className="font-bold text-[#38BDF8] text-[11px]">
                                {isMultiLegGroup ? (trade.strategyDisplayLabel || trade.symbol) : trade.symbol} Execution Breakdown
                              </span>
                              <span className="text-[9.5px] px-1.5 py-0.5 rounded bg-[#141E30] text-[#38BDF8] border border-[#38BDF8]/40">
                                {stratMeta.badgeLabel}
                              </span>
                            </div>
                            <div className="space-y-1 text-[10.5px] text-[#E2E8F0]">
                              {isMultiLegGroup ? (
                                <div className="flex justify-between">
                                  <span className="text-[#94A3B8]">Grouped Legs / Contracts:</span>
                                  <span className="font-mono text-[#E2E8F0]">
                                    {trade.strategyLegCount || trade.childLegs?.length} legs · {trade.size} cts
                                  </span>
                                </div>
                              ) : (
                                <div className="flex justify-between">
                                  <span className="text-[#94A3B8]">Position Notional:</span>
                                  <span className="font-mono text-[#E2E8F0]">${notional.toFixed(2)}</span>
                                </div>
                              )}
                              <div className="flex justify-between">
                                <span className="text-[#94A3B8]">Exchange Fee:</span>
                                <span className="font-mono text-[#E2E8F0]">${estTakerFeeUsd.toFixed(3)} (₹{(estTakerFeeUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2)})</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-[#94A3B8]">GST on Brokerage (18%):</span>
                                <span className="font-mono text-[#F59E0B]">${estGstUsd.toFixed(3)} (₹{(estGstUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2)})</span>
                              </div>
                              <div className="flex justify-between pt-1 border-t border-[#23324B] font-bold">
                                <span className="text-[#E2E8F0]">Total Exchange Friction:</span>
                                <span className="font-mono text-[#F87171]">${estTotalFeeUsd.toFixed(3)} (₹{(estTotalFeeUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2)})</span>
                              </div>
                              {!isMultiLegGroup && (
                                <div className="flex justify-between pt-1">
                                  <span className="text-[#94A3B8]">Estimated Slippage:</span>
                                  <span className="font-mono text-[#38BDF8]">~0.02% (~${estSlippageUsd})</span>
                                </div>
                              )}
                              <div className="flex justify-between text-[10px] text-[#94A3B8] pt-1 border-t border-[#23324B]">
                                <span>Close Reason:</span>
                                <span className="text-[#E2E8F0] truncate max-w-[150px]">{trade.reason || 'Completed'}</span>
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-2 px-2.5 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${stratBadgeStyle}`}>
                            {stratMeta.badgeLabel}
                          </span>
                        </td>
                        <td className="py-2 px-2.5">
                          {isMultiLegGroup ? (
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-[#141E30] text-[#38BDF8] border border-[#38BDF8]/40 whitespace-nowrap">
                              {trade.strategyLegCount || trade.childLegs?.length} LEGS
                            </span>
                          ) : (
                            <span className={`badge-delta ${
                              trade.side === 'LONG'
                                ? 'badge-delta-live'
                                : 'badge-delta-danger'
                            }`}>
                              {trade.side === 'LONG' ? '▲ LONG' : '▼ SHORT'}
                            </span>
                          )}
                        </td>
                        <td className="py-2 px-2.5 text-[#E2E8F0]">{trade.size}</td>
                        <td className="py-2 px-2.5 text-[#94A3B8]">
                          {isMultiLegGroup
                            ? `${trade.expiryDdMmYy || 'Expiry'}`
                            : `$${trade.entryPrice.toLocaleString()}`}
                        </td>
                        <td className="py-2 px-2.5 text-[#E2E8F0]">
                          {isMultiLegGroup
                            ? `Fee $${Number(trade.totalGroupFeesWithGstUsd ?? trade.commission ?? 0).toFixed(2)}`
                            : `$${trade.exitPrice.toLocaleString()}`}
                        </td>
                        <td className={`py-2 px-2.5 text-right font-bold ${getValueSentimentClass(tradeNetUsd)}`}>
                          {isMultiLegGroup ? (
                            <div className="leading-tight whitespace-nowrap">
                              <div>
                                {tradeNetUsd > 0 ? '+$' : tradeNetUsd < 0 ? '-$' : '$'}
                                {Math.abs(tradeNetUsd).toFixed(2)}
                              </div>
                              <div className="text-[10px] opacity-85 font-semibold">
                                {pnlInr > 0 ? '+₹' : pnlInr < 0 ? '-₹' : '₹'}
                                {Math.abs(pnlInr).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                              </div>
                            </div>
                          ) : (
                            <>
                              {tradeNetUsd > 0 ? '+ ▲ ' : tradeNetUsd < 0 ? '- ▼ ' : ''}
                              {isCurrencyInr ? '₹' : '$'}
                              {Math.abs(isCurrencyInr ? pnlInr : tradeNetUsd).toFixed(2)}
                            </>
                          )}
                        </td>
                        <td className="py-2 px-2.5 whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <span
                              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold ${statusBadge.badgeClass}`}
                            >
                              <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dotClass}`} />
                              <span>{statusBadge.label}</span>
                            </span>
                            {statusBadge.secondaryLabel && (
                              <span
                                className={`inline-flex items-center px-1.5 py-0.5 rounded border text-[9.5px] font-semibold ${statusBadge.secondaryBadgeClass}`}
                              >
                                {statusBadge.secondaryLabel}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-2 px-2.5 text-[#94A3B8] truncate max-w-[200px]" title={trade.reason}>
                          <div className="truncate text-[#E2E8F0]">{trade.reason}</div>
                          <div className="text-[9px] text-[#38BDF8]/80">{strategyTag}</div>
                        </td>
                      </tr>
                      {isMultiLegGroup && isExpanded && trade.childLegs?.map((leg, lIdx) => {
                        const legPnlUsd = Number(leg.realisedPnl || 0);
                        const legPnlInr = +(legPnlUsd * OPTIONS_USD_TO_INR_RATE).toFixed(2);
                        return (
                          <tr
                            key={`pa-leg-${trade.id}-${leg.id || lIdx}`}
                            className="bg-[#060B14] text-[11px]"
                          >
                            <td className="sticky left-0 z-10 bg-[#060B14] py-1.5 px-2.5 text-[#64748B] whitespace-nowrap tabular-nums">
                              {formatIstDateTime(leg.closedAt || leg.openedAt || trade.closedAt)}
                            </td>
                            <td className="py-1.5 pl-6 pr-2.5 font-semibold text-[#E2E8F0] whitespace-nowrap">
                              <span className="text-[#64748B] mr-1.5">└</span>
                              {leg.symbol}
                            </td>
                            <td className="py-1.5 px-2.5 text-[10px] text-[#64748B] whitespace-nowrap">
                              Leg #{lIdx + 1}
                            </td>
                            <td className="py-1.5 px-2.5">
                              <span className={`badge-delta ${leg.side === 'LONG' ? 'badge-delta-live' : 'badge-delta-danger'}`}>
                                {leg.side === 'LONG' ? '▲ LONG' : '▼ SHORT'}
                              </span>
                            </td>
                            <td className="py-1.5 px-2.5 text-[#E2E8F0]">{leg.size}</td>
                            <td className="py-1.5 px-2.5 text-[#94A3B8]">${Number(leg.entryPrice || 0).toLocaleString()}</td>
                            <td className="py-1.5 px-2.5 text-[#E2E8F0]">${Number(leg.exitPrice || 0).toLocaleString()}</td>
                            <td className={`py-1.5 px-2.5 text-right font-semibold whitespace-nowrap ${getValueSentimentClass(legPnlUsd)}`}>
                              <div>{legPnlUsd >= 0 ? '+$' : '-$'}{Math.abs(legPnlUsd).toFixed(2)}</div>
                              <div className="text-[9.5px] opacity-75">
                                {legPnlInr >= 0 ? '+₹' : '-₹'}{Math.abs(legPnlInr).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                              </div>
                            </td>
                            <td className="py-1.5 px-2.5 text-[10px] text-[#F59E0B] whitespace-nowrap">
                              Fee ${Math.abs(Number(leg.commission || 0)).toFixed(2)}
                            </td>
                            <td className="py-1.5 px-2.5 text-[#64748B] truncate max-w-[200px]">
                              {leg.reason || 'Option Leg Fill'}
                            </td>
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          </>
        )}
        </div>
        </>
      )}

      {analyticsSection === 'DRIFT' && (
        <div className="space-y-4">
          <StrategyDriftCalibrationPanel
            closedTrades={history}
            tradingMode={tradingMode}
            currencyPrefix={currencyPrefix}
            exchangeRate={displayScaleRate}
            initialBacktestSummary={latestBacktestSummary}
            onOpenBacktester={() => setAnalyticsSection('TELEMETRY')}
          />
          <MicroAnalyticsPanel
            closedTrades={history}
            defaultEnvironment={tradingMode}
            currencyPrefix={currencyPrefix}
            exchangeRate={displayScaleRate}
          />
        </div>
      )}

      {analyticsSection === 'POSITIONS' && (
        <PositionsTable
          positions={positions}
          history={history}
          onClosePosition={onClosePosition || (async () => {})}
          onAutoHedge={onAutoHedge || (async () => {})}
          tradingMode={tradingMode}
          currencyPrefix={currencyPrefix}
          exchangeRate={exchangeRate}
        />
      )}

      {analyticsSection === 'TELEMETRY' && (
        <div className="space-y-4">
          {/* 4 & 5. HISTORICAL BACKTESTER + TELEMETRY WAREHOUSE (Balanced 2-Column) */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
            <div className="min-w-0">
              <DeltaHistoricalBacktester
                currencyPrefix={currencyPrefix}
                exchangeRate={displayScaleRate}
                onBacktestComplete={setLatestBacktestSummary}
              />
            </div>
            <div className="min-w-0">
              <TelemetryWarehousePanel
                currencyPrefix={currencyPrefix}
                exchangeRate={displayScaleRate}
              />
            </div>
          </div>

          {/* 6. STRATEGY ANALYTICS, AUDIT TRADE JOURNAL, WATCHDOG & CONFIG VERSIONING (Full Width) */}
          <ReliabilityMonitoringHub
            defaultSection="analytics"
            closedTrades={history}
            positions={positions}
            portfolio={portfolio}
            startingEquityUsd={portfolio?.totalEquity || 1000}
            tradingMode={tradingMode}
            markets={markets}
            defaultSymbol={selectedSymbol || 'BTCUSDT'}
            embedded
          />

          {/* 7. MICRO_15 PERFORMANCE ANALYTICS, HEALTH MONITOR & ADVISORY OPTIMIZATION (READ-ONLY) */}
          <MicroAnalyticsPanel
            closedTrades={history}
            defaultEnvironment={tradingMode}
            currencyPrefix={currencyPrefix}
            exchangeRate={displayScaleRate}
          />
        </div>
      )}
    </div>
  );
};

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Play,
  Download,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  TrendingDown,
  BarChart3,
  Database,
  AlertTriangle,
  Clock,
  Activity,
  Layers,
  Filter,
  ChevronDown,
  ChevronUp,
  GitCompare,
} from 'lucide-react';
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
} from 'recharts';

type HistoricalSymbol = 'BTCUSD' | 'ETHUSD' | 'SOLUSD' | 'XRPUSD' | 'DOGEUSD' | 'AVAXUSD';
type HistoricalTimeframe = '5m' | '15m' | '1h' | '4h';
type StrategyMode =
  | 'AI_AUTO_REGIME_ROUTER'
  | 'UNIFIED_MTF_PULLBACK'
  | 'PA_SNIPER_25'
  | 'CAMARILLA_SNAPBACK_25'
  | 'EMA_9_21_MOMENTUM_5M'
  | 'WAREHOUSE_SIGNALS_REPLAY'
  | 'CRT_FVG_SNIPER';

interface BacktestEquityPoint {
  time: number;
  timestampIso: string;
  equityUsd: number;
  cumulativePnlUsd: number;
  drawdownPct: number;
}

interface BacktestTradeRow {
  id: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  strategyMode: StrategyMode | string;
  executedStrategyLabel?: string;
  entryTime: number;
  exitTime: number;
  entryTimeIso: string;
  exitTimeIso: string;
  entryPrice: number;
  exitPrice: number;
  stopLoss: number;
  takeProfit: number;
  contracts: number;
  notionalUsd: number;
  grossPnlUsd: number;
  feeUsd: number;
  gstUsd: number;
  slippageUsd: number;
  netPnlUsd: number;
  netPnlInr: number;
  rMultiple: number;
  exitReason: 'TP_HIT' | 'SL_HIT' | 'BE_STOP' | 'END_OF_RANGE';
  signalId?: string;
  grade?: string;
}

export interface BacktestSkippedTradeRow {
  id: string;
  time: number;
  timeIso: string;
  symbol: string;
  side: 'LONG' | 'SHORT';
  strategyMode: StrategyMode | string;
  executedStrategyLabel: string;
  reason: 'SKIPPED_HIGH_FEE_DRAG';
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  contracts: number;
  expectedGrossRewardUsd: number;
  estimatedEntryFeeUsd: number;
  estimatedExitFeeUsd: number;
  estimatedGstUsd: number;
  estimatedSlippageUsd: number;
  roundTripCostUsd: number;
  feeRatio: number;
  feeRatioPct: number;
  maxFeeRatio: number;
}

export interface BacktestSummary {
  symbol: string;
  timeframe: string;
  days: number;
  strategyMode: StrategyMode;
  candlesCount: number;
  startIso: string;
  endIso: string;
  initialCapitalUsd: number;
  finalEquityUsd: number;
  netProfitUsd: number;
  netProfitInr: number;
  returnPct: number;
  grossProfitUsd?: number;
  totalDragUsd?: number;
  feeDragPct?: number;
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  profitFactor: number;
  avgR?: number;
  beStopCount?: number;
  slHitCount?: number;
  tpHitCount?: number;
  maxDrawdownPct: number;
  maxDrawdownUsd: number;
  sharpeRatio: number;
  totalFeesUsd: number;
  totalGstUsd: number;
  totalSlippageUsd: number;
  avgWinUsd: number;
  avgLossUsd: number;
  expectancyUsd: number;
  beTriggerR?: number;
  feeEfficiencyGate?: {
    enabled: boolean;
    maxFeeRatio: number;
    skippedCount: number;
  };
  skippedHighFeeCount?: number;
  skippedTrades?: BacktestSkippedTradeRow[];
  signalsMatchedCount?: number;
  usdInrRate: number;
  note?: string;
  equityCurve: BacktestEquityPoint[];
  trades: BacktestTradeRow[];
}

interface CompareResult {
  symbol: string;
  days: number;
  strategyMode: StrategyMode;
  isolateSwingMtf: boolean;
  enableFeeEfficiencyGate: boolean;
  maxFeeRatio: number;
  beTriggerR: number;
  window: {
    startSec: number;
    endSec: number;
    startIso: string;
    endIso: string;
  };
  m5: BacktestSummary;
  m15: BacktestSummary;
  delta: {
    netProfitUsd: number;
    grossProfitUsd: number;
    totalDragUsd: number;
    feeDragPct: number;
    totalTrades: number;
    winRatePct: number;
    profitFactor: number;
    avgR: number;
    maxDrawdownPct: number;
    beStopCount: number;
    skippedHighFeeCount: number;
  };
}

interface WatchdogStatus {
  running: boolean;
  intervalMs: number;
  slBreachTolerancePct: number;
  maxNegativeR: number;
  lastCheckAt: number;
  activeStops: Array<{
    symbol: string;
    side: 'LONG' | 'SHORT';
    contracts: number;
    entryPrice: number;
    stopLossPrice: number;
    slOrderId?: string | number | null;
  }>;
  recentExecutions: Array<{
    id: string;
    timestamp: number;
    symbol: string;
    side: 'LONG' | 'SHORT';
    markPrice: number;
    stopLossPrice: number;
    reason: string;
    ok: boolean;
  }>;
}

interface DeltaHistoricalBacktesterProps {
  currencyPrefix: string;
  exchangeRate: number;
  onBacktestComplete?: (summary: BacktestSummary) => void;
}

const SYMBOLS: HistoricalSymbol[] = ['BTCUSD', 'ETHUSD', 'SOLUSD', 'XRPUSD', 'DOGEUSD', 'AVAXUSD'];
const TIMEFRAMES: HistoricalTimeframe[] = ['5m', '15m', '1h', '4h'];
const DATE_RANGES: Array<{ days: number; label: string }> = [
  { days: 7, label: '7D' },
  { days: 14, label: '14D' },
  { days: 30, label: '30D' },
  { days: 90, label: '90D' },
];

const STRATEGY_MODES: Array<{ value: StrategyMode; label: string; desc: string }> = [
  {
    value: 'AI_AUTO_REGIME_ROUTER',
    label: 'AUTO REGIME Router ($25 PA / $15 / $50)',
    desc: 'Routes via Pure PA structure ($25 PA SNIPER), 18–25 ($15 Micro), > 25 ($50 Swing) with 2-bar hysteresis, 15m hold, fee+GST+slippage+funding risk sizing, and Full-Position Ratchet (STEP 01 Dynamic BE+Fees through RUNNER)',
  },
  {
    value: 'UNIFIED_MTF_PULLBACK',
    label: '$50 Swing · 15m/1H MTF',
    desc: '1H trend + 15m MTF pullback/breakout · Fee+GST-inclusive sizing · Full-Position Ratchet: STEP 01 (+1.0R Dynamic BE+Fees), STEP 02 (+1.5R → Lock +0.75R), STEP 03 (+2.5R → Lock +1.5R + 5m EMA9+ATR Trail), STEP 04 (+3.5R → Lock +2.5R)',
  },
  {
    value: 'PA_SNIPER_25',
    label: '$25 PA SNIPER · Pure Price Action',
    desc: '4H/1H/15M/5M pure price action (Liquidity Sweep + BOS/CHoCH + Displacement + FVG + PD Zone) · Zero ADX/RSI/EMA/Legacy Pivots/ATR · 12-Gate validation + Full-Position Ratchet',
  },
  {
    value: 'CAMARILLA_SNAPBACK_25',
    label: '$25 Trend & S/R Pivot · Archived Mean Reversion',
    desc: 'Archived ADX < 18 mean reversion at Daily S/R pivot zones with RSI <= 34 / >= 66 and rejection confirmation · Full-Position Ratchet',
  },
  {
    value: 'EMA_9_21_MOMENTUM_5M',
    label: '$15 Micro · 5m EMA 9/21 + CPR',
    desc: 'Closed 5m EMA 9/21 alignment + supportive CPR + anti-chase validation · Exits on opposite closed 5m EMA 9/21 cross or Full-Position Ratchet protective stop',
  },
  {
    value: 'WAREHOUSE_SIGNALS_REPLAY',
    label: 'Cloud Warehouse Signals Replay',
    desc: 'Replays archived signals from signals_archive.jsonl with Maker/Taker fees + 18% GST, slippage, funding, and Full-Position Ratchet stop management',
  },
  {
    value: 'CRT_FVG_SNIPER',
    label: 'SMC FVG Sweep (Independent)',
    desc: 'Completed 24H High/Low Liquidity Sweep + unmitigated 5M Fair Value Gap (FVG) 50% CE Limit Staging & Full-Position Ratchet Risk Management',
  },
];

function formatCompactUtc(iso: string): string {
  if (!iso) return '-';
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/);
  if (!m) return iso;
  return `${m[2]}-${m[3]} ${m[4]}`;
}

export const DeltaHistoricalBacktester: React.FC<DeltaHistoricalBacktesterProps> = ({
  currencyPrefix,
  exchangeRate,
  onBacktestComplete,
}) => {
  const [symbol, setSymbol] = useState<HistoricalSymbol>('BTCUSD');
  const [timeframe, setTimeframe] = useState<HistoricalTimeframe>('5m');
  const [days, setDays] = useState<number>(30);
  const [strategyMode, setStrategyMode] = useState<StrategyMode>('AI_AUTO_REGIME_ROUTER');
  const [initialCapitalUsd, setInitialCapitalUsd] = useState<number>(1000);
  const [leverage, setLeverage] = useState<number>(10);
  const [requireCrtFilter, setRequireCrtFilter] = useState<boolean>(false);

  // Backtester optimization controls (strictly backtest-only)
  const [compareMode, setCompareMode] = useState<boolean>(false);
  const [isolateSwingMtf, setIsolateSwingMtf] = useState<boolean>(false);
  const [enableFeeEfficiencyGate, setEnableFeeEfficiencyGate] = useState<boolean>(true);
  const [maxFeeRatioPct, setMaxFeeRatioPct] = useState<number>(15);
  const [beTriggerR, setBeTriggerR] = useState<number>(1.0);
  const [showSkippedTable, setShowSkippedTable] = useState<boolean>(false);
  const [compareFocusTf, setCompareFocusTf] = useState<'5m' | '15m'>('15m');

  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<BacktestSummary | null>(null);
  const [compareResult, setCompareResult] = useState<CompareResult | null>(null);
  const [candleSource, setCandleSource] = useState<string | null>(null);
  const [fromCache, setFromCache] = useState<boolean>(false);
  const [watchdog, setWatchdog] = useState<WatchdogStatus | null>(null);

  const isInr = currencyPrefix === '₹';
  const activeSummary = compareMode && compareResult ? (compareFocusTf === '5m' ? compareResult.m5 : compareResult.m15) : summary;
  const fxRate = activeSummary?.usdInrRate || exchangeRate || 89;

  const fetchWatchdogStatus = useCallback(async () => {
    try {
      const res = await fetch(`/api/delta/watchdog-status?_t=${Date.now()}`, {
        cache: 'no-store',
        headers: { 'x-admin-email': 'dhanrajk69@gmail.com' },
      });
      if (res.ok) {
        const json = await res.json();
        if (json?.success) setWatchdog(json);
      }
    } catch {
      // Non-fatal
    }
  }, []);

  const runBacktest = useCallback(
    async (
      forceRefresh = false,
      overrides?: {
        compareMode?: boolean;
        isolateSwingMtf?: boolean;
        enableFeeEfficiencyGate?: boolean;
        beTriggerR?: number;
      }
    ) => {
      const useCompare = overrides?.compareMode !== undefined ? overrides.compareMode : compareMode;
      const useIsolateSwing =
        overrides?.isolateSwingMtf !== undefined ? overrides.isolateSwingMtf : isolateSwingMtf;
      const useFeeGate =
        overrides?.enableFeeEfficiencyGate !== undefined
          ? overrides.enableFeeEfficiencyGate
          : enableFeeEfficiencyGate;
      const useBeTriggerR =
        overrides?.beTriggerR !== undefined ? overrides.beTriggerR : beTriggerR;
      setIsRunning(true);
      setError(null);
      try {
        const clampedMaxFeeRatio = Math.max(0.01, Math.min(1.0, (Number(maxFeeRatioPct) || 15) / 100));
        const clampedBeTriggerR = Math.max(0.5, Math.min(3.0, Number(useBeTriggerR) || 1.0));

        if (useCompare) {
          const res = await fetch('/api/delta/backtest/compare', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-admin-email': 'dhanrajk69@gmail.com',
            },
            body: JSON.stringify({
              symbol,
              days,
              strategyMode,
              isolateSwingMtf: useIsolateSwing,
              initialCapitalUsd,
              leverage,
              riskPerTradePct: 1.0,
              enableFeeEfficiencyGate: useFeeGate,
              maxFeeRatio: clampedMaxFeeRatio,
              beTriggerR: clampedBeTriggerR,
              forceRefresh,
            }),
          });
          const json = await res.json();
          if (!res.ok || !json?.success) {
            throw new Error(json?.error || `Comparison request failed (${res.status})`);
          }
          setCompareResult(json as CompareResult);
          setSummary(json.m15 || json.m5 || null);
          setCandleSource(json.candleSources?.m15?.source || 'DELTA_EXCHANGE_INDIA');
          setFromCache(Boolean(json.candleSources?.m5?.fromCache && json.candleSources?.m15?.fromCache));
          if (onBacktestComplete && json.m15) {
            onBacktestComplete(json.m15);
          }
        } else {
          const res = await fetch('/api/delta/backtest/run', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-admin-email': 'dhanrajk69@gmail.com',
            },
            body: JSON.stringify({
              symbol,
              timeframe,
              days,
              strategyMode,
              initialCapitalUsd,
              leverage,
              riskPerTradePct: 1.0,
              requireCrtConfluence: requireCrtFilter,
              enableFeeEfficiencyGate: useFeeGate,
              maxFeeRatio: clampedMaxFeeRatio,
              beTriggerR: clampedBeTriggerR,
              forceRefresh,
            }),
          });
          const json = await res.json();
          if (!res.ok || !json?.success) {
            throw new Error(json?.error || `Backtest request failed (${res.status})`);
          }
          setSummary(json.summary);
          setCandleSource(json.candleSource || 'DELTA_EXCHANGE_INDIA');
          setFromCache(Boolean(json.fromCache));
          if (onBacktestComplete && json.summary) {
            onBacktestComplete(json.summary);
          }
        }
      } catch (err: any) {
        setError(err?.message || 'Unable to execute Delta Exchange India historical backtest.');
      } finally {
        setIsRunning(false);
      }
    },
    [
      compareMode,
      symbol,
      timeframe,
      days,
      strategyMode,
      isolateSwingMtf,
      initialCapitalUsd,
      leverage,
      requireCrtFilter,
      enableFeeEfficiencyGate,
      maxFeeRatioPct,
      beTriggerR,
      onBacktestComplete,
    ]
  );

  useEffect(() => {
    void fetchWatchdogStatus();
    const timer = window.setInterval(() => void fetchWatchdogStatus(), 15_000);
    return () => window.clearInterval(timer);
  }, [fetchWatchdogStatus]);

  useEffect(() => {
    void runBacktest(false);
    // Run once on initial mount with default parameters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleExportCsv = async () => {
    const targetSummary = activeSummary;
    if (!targetSummary || targetSummary.trades.length === 0) return;
    setIsExporting(true);
    try {
      const res = await fetch('/api/delta/backtest/export-csv', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-email': 'dhanrajk69@gmail.com',
        },
        body: JSON.stringify({
          symbol: targetSummary.symbol,
          timeframe: targetSummary.timeframe,
          strategyMode: targetSummary.strategyMode,
          trades: targetSummary.trades,
        }),
      });
      if (!res.ok) return;
      const blob = await res.blob();
      const cd = res.headers.get('content-disposition') || '';
      const fnMatch = cd.match(/filename="([^"]+)"/i);
      const filename =
        fnMatch?.[1] ||
        `deltaai-backtest-${targetSummary.symbol}-${targetSummary.timeframe}-${new Date().toISOString().slice(0, 10)}.csv`;
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(objectUrl);
    } finally {
      setIsExporting(false);
    }
  };

  const chartData = useMemo(() => {
    if (!activeSummary?.equityCurve) return [];
    return activeSummary.equityCurve.map((pt) => ({
      label: formatCompactUtc(pt.timestampIso),
      equity: isInr ? +(pt.equityUsd * fxRate).toFixed(2) : pt.equityUsd,
      cumulativePnl: isInr ? +(pt.cumulativePnlUsd * fxRate).toFixed(2) : pt.cumulativePnlUsd,
      drawdownPct: -Math.abs(pt.drawdownPct),
    }));
  }, [activeSummary, isInr, fxRate]);

  const formatMoney = (usd: number) => {
    const val = isInr ? usd * fxRate : usd;
    const sign = val > 0 ? '+' : val < 0 ? '-' : '';
    return `${sign}${currencyPrefix}${Math.abs(val).toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  };

  const activeStrategyInfo = STRATEGY_MODES.find(
    (m) => m.value === (compareMode && isolateSwingMtf ? 'UNIFIED_MTF_PULLBACK' : strategyMode)
  );
  const displayGrossProfitUsd = activeSummary
    ? activeSummary.grossProfitUsd ??
      +activeSummary.trades.reduce((s, t) => s + t.grossPnlUsd, 0).toFixed(2)
    : 0;
  const displayTotalDragUsd = activeSummary
    ? activeSummary.totalDragUsd ??
      +(activeSummary.totalFeesUsd + activeSummary.totalGstUsd + activeSummary.totalSlippageUsd).toFixed(2)
    : 0;
  const displayFeeDragPct = activeSummary
    ? activeSummary.feeDragPct ??
      (displayGrossProfitUsd > 0 ? +((displayTotalDragUsd / displayGrossProfitUsd) * 100).toFixed(1) : 0)
    : 0;
  const displayAvgR = activeSummary
    ? activeSummary.avgR ??
      (activeSummary.totalTrades > 0
        ? +(activeSummary.trades.reduce((s, t) => s + t.rMultiple, 0) / activeSummary.totalTrades).toFixed(2)
        : 0)
    : 0;
  const displaySkippedTrades = activeSummary?.skippedTrades || [];

  return (
    <div className="panel-delta p-4 sm:p-5 space-y-4 min-w-0 max-w-full">
      {/* Header & Server-Side Hard Drawdown Watchdog Badge */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 border-b border-[#23324B] pb-3.5 min-w-0">
        <div className="space-y-1 min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <BarChart3 className="w-4 h-4 text-[#38BDF8] shrink-0" />
            <h3 className="text-sm sm:text-base font-bold font-display text-[#E2E8F0] tracking-tight break-words">
              Delta Exchange India Historical Backtester & Warehouse Replay
            </h3>
            <span className="px-2 py-0.5 rounded bg-[#1B283E] border border-[#38BDF8]/40 text-[10px] font-mono font-semibold text-[#38BDF8] uppercase tracking-wider max-w-full truncate">
              Real /v2/history/candles OHLCV
            </span>
          </div>
          <p className="text-xs text-[#94A3B8] break-words">
            Candle-by-candle simulation: Maker limit entries (0.02% + 18% GST), Taker SL/market exits (0.059% + 18% GST), slippage, funding, tick-size &amp; integer contract sizing, and Full-Position Ratchet (STEP 01 Dynamic BE+Fees → STEP 04 Target Floor + RUNNER · zero automatic partial exits). Cached in{' '}
            <span className="font-mono text-[#E2E8F0] break-all">DELTAAI_DATA_DIR/candles-cache/</span>.
          </p>
        </div>

        {/* Server-side Hard Stop Watchdog Strip */}
        <div className="flex flex-wrap items-center gap-2 bg-[#0E1626] border border-[#23324B] rounded-md px-3 py-2 shrink-0 max-w-full">
          <ShieldCheck className="w-4 h-4 text-[#10B981] shrink-0" />
          <div className="text-[11px] leading-tight min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 font-semibold text-[#10B981]">
              <span>Hard Stop Watchdog</span>
              <span className="font-mono text-[10px] text-[#10B981]">
                10s · &gt;0.15% SL / -1.5R
              </span>
            </div>
            <div className="text-[10px] text-[#94A3B8] font-mono break-words">
              {watchdog
                ? `${watchdog.activeStops.length} Live SL Guarded · ${watchdog.recentExecutions.length} Watchdog Closes`
                : 'Connecting to watchdog telemetry...'}
            </div>
          </div>
        </div>
      </div>

      {/* Controls Bar (Responsive for both full-width and 2-col Analytics & Drift grid) */}
      <div className="space-y-2.5 bg-[#0E1626] border border-[#23324B] rounded-md p-3">
        {/* Row 1: Symbol, Timeframe/Compare, Date Range, Strategy */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="grid grid-cols-2 gap-2.5">
            {/* Symbol */}
            <div className="min-w-0">
              <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] mb-1">
                Symbol
              </label>
              <select
                value={symbol}
                onChange={(e) => setSymbol(e.target.value as HistoricalSymbol)}
                className="w-full bg-[#060B14] border border-[#23324B] rounded-md px-2.5 py-1.5 text-xs font-mono font-semibold text-[#E2E8F0] focus:outline-none focus:border-[#38BDF8]"
              >
                {SYMBOLS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>

            {/* Date Range */}
            <div className="min-w-0">
              <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] mb-1">
                Date Range
              </label>
              <div className="grid grid-cols-4 gap-1">
                {DATE_RANGES.map((r) => (
                  <button
                    key={r.days}
                    type="button"
                    onClick={() => setDays(r.days)}
                    className={`py-1.5 rounded text-[11px] font-mono font-semibold transition-colors ${
                      days === r.days
                        ? 'bg-[#38BDF8] text-[#082F49] border border-[#38BDF8]'
                        : 'bg-[#141E30] text-[#94A3B8] border border-[#23324B] hover:text-[#E2E8F0]'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Timeframe (or 5m vs 15m Compare Mode toggle) */}
          <div className="min-w-0">
            <div className="flex items-center justify-between gap-2 mb-1">
              <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] truncate">
                {compareMode ? 'Compare Window (5m vs 15m)' : 'Timeframe'}
              </label>
              <button
                type="button"
                onClick={() => {
                  const next = !compareMode;
                  setCompareMode(next);
                  void runBacktest(false, { compareMode: next });
                }}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold border transition-colors shrink-0 ${
                  compareMode
                    ? 'bg-[#38BDF8]/15 border-[#38BDF8] text-[#38BDF8]'
                    : 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                }`}
                title="Run 5m vs 15m side-by-side over the exact same date window"
              >
                <GitCompare className="w-3 h-3" />
                <span>{compareMode ? 'Comparing' : 'Compare 5m vs 15m'}</span>
              </button>
            </div>
            {compareMode ? (
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setCompareFocusTf('5m')}
                  className={`py-1.5 rounded text-[11px] font-mono font-semibold border transition-colors ${
                    compareFocusTf === '5m'
                      ? 'bg-[#38BDF8] text-[#082F49] border-[#38BDF8]'
                      : 'bg-[#141E30] text-[#94A3B8] border-[#23324B] hover:text-[#E2E8F0]'
                  }`}
                >
                  5m Detail
                </button>
                <button
                  type="button"
                  onClick={() => setCompareFocusTf('15m')}
                  className={`py-1.5 rounded text-[11px] font-mono font-semibold border transition-colors ${
                    compareFocusTf === '15m'
                      ? 'bg-[#38BDF8] text-[#082F49] border-[#38BDF8]'
                      : 'bg-[#141E30] text-[#94A3B8] border-[#23324B] hover:text-[#E2E8F0]'
                  }`}
                >
                  15m Detail
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-4 gap-1">
                {TIMEFRAMES.map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => setTimeframe(tf)}
                    className={`py-1.5 rounded text-[11px] font-mono font-semibold transition-colors ${
                      timeframe === tf
                        ? 'bg-[#38BDF8] text-[#082F49] border border-[#38BDF8]'
                        : 'bg-[#141E30] text-[#94A3B8] border border-[#23324B] hover:text-[#E2E8F0]'
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Row 2: Strategy Mode + 1H CRT Filter */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {/* Strategy Mode */}
          <div className="min-w-0">
            <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] mb-1">
              Strategy Engine
            </label>
            <select
              value={compareMode && isolateSwingMtf ? 'UNIFIED_MTF_PULLBACK' : strategyMode}
              disabled={compareMode && isolateSwingMtf}
              onChange={(e) => {
                const nextMode = e.target.value as StrategyMode;
                setStrategyMode(nextMode);
                if (!compareMode) {
                  if (
                    nextMode === 'EMA_9_21_MOMENTUM_5M' ||
                    nextMode === 'PA_SNIPER_25' ||
                    nextMode === 'CAMARILLA_SNAPBACK_25' ||
                    nextMode === 'AI_AUTO_REGIME_ROUTER'
                  ) {
                    setTimeframe('5m');
                  } else if (nextMode === 'UNIFIED_MTF_PULLBACK') {
                    setTimeframe('15m');
                  }
                }
              }}
              className="w-full bg-[#060B14] border border-[#23324B] rounded-md px-2.5 py-1.5 text-xs font-semibold text-[#E2E8F0] focus:outline-none focus:border-[#38BDF8] disabled:opacity-60"
            >
              {STRATEGY_MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </div>

          {/* Strategy Filter & 1H CRT Filter */}
          <div className="grid grid-cols-2 gap-2 min-w-0">
            <div className="flex items-center justify-between gap-2 p-2 bg-[#141E30] border border-[#23324B] rounded-md min-w-0">
              <div className="min-w-0">
                <div className="text-[11px] font-bold text-[#E2E8F0] truncate">Isolate $50 MTF</div>
                <div className="text-[10px] text-[#94A3B8] truncate">Exclude $15 Micro</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={isolateSwingMtf}
                onClick={() => {
                  const next = !isolateSwingMtf;
                  setIsolateSwingMtf(next);
                  if (next && !compareMode) {
                    setStrategyMode('UNIFIED_MTF_PULLBACK');
                  }
                  if (compareMode) {
                    void runBacktest(false, { isolateSwingMtf: next });
                  }
                }}
                className={`px-2 py-1 rounded text-[10px] font-bold border transition-colors shrink-0 ${
                  isolateSwingMtf
                    ? 'bg-[#38BDF8]/15 border-[#38BDF8]/60 text-[#38BDF8]'
                    : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:bg-[#1B283E]'
                }`}
              >
                {isolateSwingMtf ? 'ONLY' : 'ALL'}
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 p-2 bg-[#141E30] border border-[#23324B] rounded-md min-w-0">
              <div className="min-w-0">
                <div className="text-[11px] font-bold text-[#E2E8F0] truncate">1H CRT Filter</div>
                <div className="text-[10px] text-[#94A3B8] truncate">24-bar sweep</div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={requireCrtFilter}
                onClick={() => setRequireCrtFilter(!requireCrtFilter)}
                className={`px-2 py-1 rounded text-[10px] font-bold transition-colors cursor-pointer border shrink-0 ${
                  requireCrtFilter ? 'bg-[#0E1626] border-[#F59E0B]/60 text-[#F59E0B]' : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:bg-[#1B283E]'
                }`}
              >
                {requireCrtFilter ? 'REQ' : 'ANY'}
              </button>
            </div>
          </div>
        </div>

        {/* Row 3: Fee-to-Target Efficiency Gate + Step 01 BE Trigger (R) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          {/* Fee-to-Target Efficiency Gate (Backtest-only) */}
          <div className="flex items-center justify-between gap-2 p-2.5 bg-[#141E30] border border-[#23324B] rounded-md min-w-0">
            <div className="min-w-0">
              <div className="text-[11px] font-bold text-[#E2E8F0] flex items-center gap-1.5 min-w-0">
                <Filter className="w-3 h-3 text-[#38BDF8] shrink-0" />
                <span className="truncate">Fee-to-Target Gate</span>
                {activeSummary?.feeEfficiencyGate?.enabled && (
                  <span className="text-[10px] font-mono text-[#F59E0B] shrink-0">
                    ({activeSummary.skippedHighFeeCount ?? 0} skip)
                  </span>
                )}
              </div>
              <div className="text-[10px] text-[#94A3B8] truncate">
                Skip if round-trip cost &gt; {maxFeeRatioPct}% of target
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <input
                type="number"
                min={1}
                max={100}
                step={1}
                value={maxFeeRatioPct}
                onChange={(e) => setMaxFeeRatioPct(Math.max(1, Math.min(100, Number(e.target.value) || 15)))}
                aria-label="Max Fee Ratio Percent"
                className="w-12 bg-[#060B14] border border-[#23324B] rounded px-1.5 py-1 text-[11px] font-mono text-right text-[#E2E8F0] focus:outline-none focus:border-[#38BDF8]"
              />
              <span className="text-[10px] font-mono text-[#94A3B8]">%</span>
              <button
                type="button"
                role="switch"
                aria-checked={enableFeeEfficiencyGate}
                onClick={() => {
                  const next = !enableFeeEfficiencyGate;
                  setEnableFeeEfficiencyGate(next);
                  if (compareMode) {
                    void runBacktest(false, { enableFeeEfficiencyGate: next });
                  }
                }}
                className={`px-2.5 py-1 rounded text-[10px] font-bold border transition-colors ${
                  enableFeeEfficiencyGate
                    ? 'bg-[#10B981]/15 border-[#10B981]/60 text-[#10B981]'
                    : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:bg-[#1B283E]'
                }`}
              >
                {enableFeeEfficiencyGate ? 'ON' : 'OFF'}
              </button>
            </div>
          </div>

          {/* Step 01 BE Trigger (R) Tuning (Backtest-only) */}
          <div className="flex items-center justify-between gap-2 p-2.5 bg-[#141E30] border border-[#23324B] rounded-md min-w-0">
            <div className="min-w-0">
              <div className="text-[11px] font-bold text-[#E2E8F0] truncate">Step 01 BE Trigger (R)</div>
              <div className="text-[10px] text-[#94A3B8] truncate">Backtest 1.0R vs 1.2R / 1.5R</div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {[1.0, 1.2, 1.5].map((rVal) => (
                <button
                  key={rVal}
                  type="button"
                  onClick={() => {
                    setBeTriggerR(rVal);
                    if (compareMode) {
                      void runBacktest(false, { beTriggerR: rVal });
                    }
                  }}
                  className={`px-2 py-1 rounded text-[10px] font-mono font-bold border transition-colors ${
                    Math.abs(beTriggerR - rVal) < 0.01
                      ? 'bg-[#38BDF8] text-[#082F49] border-[#38BDF8]'
                      : 'bg-[#0E1626] text-[#94A3B8] border-[#23324B] hover:text-[#E2E8F0]'
                  }`}
                >
                  {rVal.toFixed(1)}R
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Row 4: Capital, Leverage & Execute */}
        <div className="flex flex-wrap items-end gap-2.5 pt-0.5">
          <div className="w-28">
            <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] mb-1">
              Capital ($)
            </label>
            <input
              type="number"
              min={50}
              max={1000000}
              step={100}
              value={initialCapitalUsd}
              onChange={(e) => setInitialCapitalUsd(Math.max(50, Number(e.target.value) || 1000))}
              className="w-full bg-[#060B14] border border-[#23324B] rounded-md px-2.5 py-1.5 text-xs font-mono text-[#E2E8F0] focus:outline-none focus:border-[#38BDF8]"
            />
          </div>
          <div className="w-20">
            <label className="block text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] mb-1">
              Leverage
            </label>
            <input
              type="number"
              min={1}
              max={20}
              value={leverage}
              onChange={(e) =>
                setLeverage(Math.max(1, Math.min(20, Number(e.target.value) || 10)))
              }
              className="w-full bg-[#060B14] border border-[#23324B] rounded-md px-2.5 py-1.5 text-xs font-mono text-[#E2E8F0] focus:outline-none focus:border-[#38BDF8]"
            />
          </div>
          <button
            type="button"
            disabled={isRunning}
            onClick={() => void runBacktest(false)}
            className="flex-1 min-w-[160px] inline-flex items-center justify-center gap-1.5 bg-[#38BDF8] hover:bg-[#7DD3FC] disabled:opacity-50 text-[#082F49] border border-[#38BDF8] text-xs font-semibold px-4 py-1.5 rounded-md transition-colors whitespace-nowrap shadow-none"
          >
            {isRunning ? (
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            ) : compareMode ? (
              <GitCompare className="w-3.5 h-3.5" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            <span>{isRunning ? 'Simulating...' : compareMode ? 'Run 5m vs 15m Comparison' : 'Run Backtest'}</span>
          </button>
        </div>
      </div>

      {/* Strategy description & action metadata row */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8]">
        <div className="flex items-center gap-2">
          <Layers className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
          <span>{activeStrategyInfo?.desc}</span>
        </div>
        <div className="flex items-center gap-2">
          {activeSummary && (
            <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-[#141E30] text-[#E2E8F0] border border-[#23324B]">
              {activeSummary.candlesCount.toLocaleString()} bars ·{' '}
              {fromCache ? 'Disk Cache' : candleSource === 'DELTA_EXCHANGE_INDIA' ? 'Live Delta API' : 'Synced'}
            </span>
          )}
          <button
            type="button"
            disabled={isRunning}
            onClick={() => void runBacktest(true)}
            className="inline-flex items-center gap-1 text-[11px] text-[#E2E8F0] hover:text-[#38BDF8] bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] rounded px-2 py-1 transition-colors"
            title="Force refresh historical OHLCV candles from Delta Exchange India"
          >
            <RefreshCw className={`w-3 h-3 ${isRunning ? 'animate-spin' : ''}`} />
            <span>Refresh OHLCV</span>
          </button>
          <button
            type="button"
            disabled={!activeSummary || activeSummary.trades.length === 0 || isExporting}
            onClick={() => void handleExportCsv()}
            className="inline-flex items-center gap-1 text-[11px] text-[#10B981] hover:bg-[#23324B] disabled:opacity-40 bg-[#1B283E] border border-[#23324B] rounded px-2.5 py-1 font-medium transition-colors"
          >
            <Download className="w-3 h-3" />
            <span>{isExporting ? 'Exporting...' : 'Export CSV Log'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 bg-[#0E1626] border border-[#23324B] text-[#F87171] text-xs rounded-md px-3 py-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {activeSummary?.note && (
        <div className="flex items-center gap-2 bg-[#0E1626] border border-[#23324B] text-[#F59E0B] text-xs rounded-md px-3 py-2">
          <Database className="w-4 h-4 shrink-0 text-[#F59E0B]" />
          <span>{activeSummary.note}</span>
        </div>
      )}

      {/* Side-by-Side 5m vs 15m Comparison Summary */}
      {compareMode && compareResult && (
        <div className="bg-[#060B14] border border-[#38BDF8]/40 rounded-md overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-[#0E1626] border-b border-[#23324B]">
            <div className="flex items-center gap-2">
              <GitCompare className="w-4 h-4 text-[#38BDF8]" />
              <span className="text-xs font-bold text-[#E2E8F0]">
                Side-by-Side Comparison: 5m vs 15m ({compareResult.symbol} · {compareResult.days}D)
              </span>
              <span className="px-1.5 py-0.5 rounded bg-[#141E30] border border-[#23324B] text-[10px] font-mono text-[#38BDF8]">
                {compareResult.isolateSwingMtf ? '$50 Swing · 15m/1H MTF' : compareResult.strategyMode}
              </span>
            </div>
            <div className="text-[10px] font-mono text-[#94A3B8]">
              BE Trigger {compareResult.beTriggerR.toFixed(1)}R · Fee Gate{' '}
              {compareResult.enableFeeEfficiencyGate
                ? `ON (≤ ${(compareResult.maxFeeRatio * 100).toFixed(0)}%)`
                : 'OFF'}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[11px] font-mono">
              <thead className="bg-[#0E1626]/60 text-[10px] uppercase tracking-wider text-[#94A3B8] border-b border-[#23324B]">
                <tr>
                  <th className="py-2 px-3">Metric</th>
                  <th className="py-2 px-3 text-right">5m</th>
                  <th className="py-2 px-3 text-right">15m</th>
                  <th className="py-2 px-3 text-right">Delta (15m − 5m)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#23324B]/60 tabular-nums">
                {(() => {
                  const m5 = compareResult.m5;
                  const m15 = compareResult.m15;
                  const d = compareResult.delta;
                  const m5Drag = m5.totalDragUsd ?? +(m5.totalFeesUsd + m5.totalGstUsd + m5.totalSlippageUsd).toFixed(2);
                  const m15Drag = m15.totalDragUsd ?? +(m15.totalFeesUsd + m15.totalGstUsd + m15.totalSlippageUsd).toFixed(2);
                  const m5Gross = m5.grossProfitUsd ?? +m5.trades.reduce((s, t) => s + t.grossPnlUsd, 0).toFixed(2);
                  const m15Gross = m15.grossProfitUsd ?? +m15.trades.reduce((s, t) => s + t.grossPnlUsd, 0).toFixed(2);
                  const rows: Array<{
                    label: string;
                    v5: string;
                    v15: string;
                    deltaStr: string;
                    good: boolean;
                    neutral?: boolean;
                  }> = [
                    {
                      label: 'Net P&L',
                      v5: formatMoney(m5.netProfitUsd),
                      v15: formatMoney(m15.netProfitUsd),
                      deltaStr: formatMoney(d.netProfitUsd),
                      good: d.netProfitUsd >= 0,
                    },
                    {
                      label: 'Gross Profit',
                      v5: formatMoney(m5Gross),
                      v15: formatMoney(m15Gross),
                      deltaStr: formatMoney(d.grossProfitUsd),
                      good: d.grossProfitUsd >= 0,
                    },
                    {
                      label: 'Total Fees + GST + Slippage',
                      v5: `-${currencyPrefix}${(m5Drag * (isInr ? fxRate : 1)).toFixed(2)}`,
                      v15: `-${currencyPrefix}${(m15Drag * (isInr ? fxRate : 1)).toFixed(2)}`,
                      deltaStr: `${d.totalDragUsd <= 0 ? '-' : '+'}${currencyPrefix}${(Math.abs(d.totalDragUsd) * (isInr ? fxRate : 1)).toFixed(2)}`,
                      good: d.totalDragUsd <= 0,
                    },
                    {
                      label: 'Fee Drag % (fees / grossProfit)',
                      v5: `${(m5.feeDragPct ?? 0).toFixed(1)}%`,
                      v15: `${(m15.feeDragPct ?? 0).toFixed(1)}%`,
                      deltaStr: `${d.feeDragPct > 0 ? '+' : ''}${d.feeDragPct.toFixed(1)}%`,
                      good: d.feeDragPct <= 0,
                    },
                    {
                      label: 'Trade Count',
                      v5: String(m5.totalTrades),
                      v15: String(m15.totalTrades),
                      deltaStr: `${d.totalTrades > 0 ? '+' : ''}${d.totalTrades}`,
                      good: true,
                      neutral: true,
                    },
                    {
                      label: 'Win Rate',
                      v5: `${m5.winRatePct.toFixed(1)}%`,
                      v15: `${m15.winRatePct.toFixed(1)}%`,
                      deltaStr: `${d.winRatePct > 0 ? '+' : ''}${d.winRatePct.toFixed(1)}%`,
                      good: d.winRatePct >= 0,
                    },
                    {
                      label: 'Profit Factor',
                      v5: m5.profitFactor.toFixed(2),
                      v15: m15.profitFactor.toFixed(2),
                      deltaStr: `${d.profitFactor > 0 ? '+' : ''}${d.profitFactor.toFixed(2)}`,
                      good: d.profitFactor >= 0,
                    },
                    {
                      label: 'Avg R',
                      v5: `${(m5.avgR ?? 0) >= 0 ? '+' : ''}${(m5.avgR ?? 0).toFixed(2)}R`,
                      v15: `${(m15.avgR ?? 0) >= 0 ? '+' : ''}${(m15.avgR ?? 0).toFixed(2)}R`,
                      deltaStr: `${d.avgR > 0 ? '+' : ''}${d.avgR.toFixed(2)}R`,
                      good: d.avgR >= 0,
                    },
                    {
                      label: 'Max Drawdown',
                      v5: `-${m5.maxDrawdownPct.toFixed(2)}%`,
                      v15: `-${m15.maxDrawdownPct.toFixed(2)}%`,
                      deltaStr: `${d.maxDrawdownPct > 0 ? '+' : ''}${d.maxDrawdownPct.toFixed(2)}%`,
                      good: d.maxDrawdownPct <= 0,
                    },
                    {
                      label: 'BE Stops / Skipped (High Fee)',
                      v5: `${m5.beStopCount ?? 0} BE · ${m5.skippedHighFeeCount ?? 0} skipped`,
                      v15: `${m15.beStopCount ?? 0} BE · ${m15.skippedHighFeeCount ?? 0} skipped`,
                      deltaStr: `${d.beStopCount > 0 ? '+' : ''}${d.beStopCount} BE · ${d.skippedHighFeeCount > 0 ? '+' : ''}${d.skippedHighFeeCount} skip`,
                      good: d.beStopCount <= 0,
                      neutral: true,
                    },
                  ];
                  return rows.map((row) => (
                    <tr key={row.label} className="hover:bg-[#141E30]/50">
                      <td className="py-1.5 px-3 text-[#E2E8F0] font-sans font-medium">{row.label}</td>
                      <td className="py-1.5 px-3 text-right text-[#94A3B8]">{row.v5}</td>
                      <td className="py-1.5 px-3 text-right text-[#E2E8F0] font-semibold">{row.v15}</td>
                      <td
                        className={`py-1.5 px-3 text-right font-semibold ${
                          row.neutral
                            ? 'text-[#94A3B8]'
                            : row.good
                            ? 'text-[#10B981]'
                            : 'text-[#F87171]'
                        }`}
                      >
                        {row.deltaStr}
                      </td>
                    </tr>
                  ));
                })()}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* KPI Metrics Grid */}
      {activeSummary && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            {/* Net Profit */}
            <div className="bg-[#141E30] border border-[#23324B] rounded-md p-3 shadow-none">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                Net Profit ({isInr ? '₹' : '$'})
              </div>
              <div
                className={`mt-1 text-base font-mono font-bold tabular-nums ${
                  activeSummary.netProfitUsd >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
                }`}
              >
                {formatMoney(activeSummary.netProfitUsd)}
              </div>
              <div className="text-[10px] font-mono text-[#94A3B8] mt-0.5 tabular-nums">
                Gross {formatMoney(displayGrossProfitUsd)} · {activeSummary.returnPct >= 0 ? '+' : ''}
                {activeSummary.returnPct.toFixed(2)}%
              </div>
            </div>

            {/* Win Rate */}
            <div className="bg-[#141E30] border border-[#23324B] rounded-md p-3 shadow-none">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                Win Rate
              </div>
              <div
                className={`mt-1 text-base font-mono font-bold tabular-nums ${
                  activeSummary.winRatePct >= 50 ? 'text-[#10B981]' : 'text-[#F59E0B]'
                }`}
              >
                {activeSummary.winRatePct.toFixed(1)}%
              </div>
              <div className="text-[10px] font-mono text-[#94A3B8] mt-0.5 tabular-nums">
                {activeSummary.wins}W / {activeSummary.losses}L ({activeSummary.totalTrades} trades)
              </div>
            </div>

            {/* Profit Factor & Avg R */}
            <div className="bg-[#141E30] border border-[#23324B] rounded-md p-3 shadow-none">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                Profit Factor / Avg R
              </div>
              <div
                className={`mt-1 text-base font-mono font-bold tabular-nums ${
                  activeSummary.profitFactor >= 1.5
                    ? 'text-[#10B981]'
                    : activeSummary.profitFactor >= 1.0
                    ? 'text-[#38BDF8]'
                    : 'text-[#F87171]'
                }`}
              >
                {activeSummary.profitFactor.toFixed(2)} · {displayAvgR >= 0 ? '+' : ''}{displayAvgR.toFixed(2)}R
              </div>
              <div className="text-[10px] font-mono text-[#94A3B8] mt-0.5 tabular-nums">
                Exp: {formatMoney(activeSummary.expectancyUsd)}/trade
              </div>
            </div>

            {/* Max Drawdown */}
            <div className="bg-[#141E30] border border-[#23324B] rounded-md p-3 shadow-none">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                Max Drawdown
              </div>
              <div className="mt-1 text-base font-mono font-bold text-[#F87171] tabular-nums">
                -{activeSummary.maxDrawdownPct.toFixed(2)}%
              </div>
              <div className="text-[10px] font-mono text-[#94A3B8] mt-0.5 tabular-nums">
                Peak Drop: {currencyPrefix}
                {(isInr ? activeSummary.maxDrawdownUsd * fxRate : activeSummary.maxDrawdownUsd).toFixed(2)}
              </div>
            </div>

            {/* Exit Breakdown & BE Trigger */}
            <div className="bg-[#141E30] border border-[#23324B] rounded-md p-3 shadow-none">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                Exits (BE @ {(activeSummary.beTriggerR ?? beTriggerR).toFixed(1)}R)
              </div>
              <div className="mt-1 text-base font-mono font-bold text-[#E2E8F0] tabular-nums">
                {activeSummary.beStopCount ?? 0} BE · {activeSummary.tpHitCount ?? 0} TP
              </div>
              <div className="text-[10px] font-mono text-[#94A3B8] mt-0.5 tabular-nums">
                {activeSummary.slHitCount ?? 0} SL · Sharpe {activeSummary.sharpeRatio.toFixed(2)}
              </div>
            </div>

            {/* Delta India Fees + GST + Slippage + Fee Drag % */}
            <div className="bg-[#141E30] border border-[#23324B] rounded-md p-3 shadow-none">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
                Fees + GST + Slip · Drag
              </div>
              <div className="mt-1 text-base font-mono font-bold text-[#F59E0B] tabular-nums">
                -{currencyPrefix}
                {(displayTotalDragUsd * (isInr ? fxRate : 1)).toFixed(2)} ({displayFeeDragPct.toFixed(1)}%)
              </div>
              <div className="text-[10px] font-mono text-[#94A3B8] mt-0.5 tabular-nums">
                Fee ${activeSummary.totalFeesUsd.toFixed(2)} · GST ${activeSummary.totalGstUsd.toFixed(2)}
                {activeSummary.feeEfficiencyGate?.enabled
                  ? ` · ${activeSummary.skippedHighFeeCount ?? 0} skip`
                  : ''}
              </div>
            </div>
          </div>

          {/* Equity Curve & Drawdown Overlay */}
          <div className="bg-[#060B14] border border-[#23324B] rounded-md p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div className="flex items-center gap-2">
                <Activity className="w-3.5 h-3.5 text-[#38BDF8]" />
                <span className="text-xs font-semibold text-[#E2E8F0]">
                  Simulated Equity Curve & Drawdown Overlay ({activeSummary.symbol} · {activeSummary.timeframe} · {activeSummary.days}D)
                </span>
              </div>
              <div className="flex items-center gap-3 text-[10px] font-mono text-[#94A3B8]">
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-[#38BDF8]" /> Equity ({currencyPrefix})
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-[#F87171]" /> Drawdown (%)
                </span>
              </div>
            </div>

            {chartData.length > 1 ? (
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <defs>
                      <linearGradient id="btEquityGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#38BDF8" stopOpacity={0.28} />
                        <stop offset="95%" stopColor="#38BDF8" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#23324B" />
                    <XAxis
                      dataKey="label"
                      tick={{ fill: '#94A3B8', fontSize: 10 }}
                      minTickGap={34}
                      axisLine={{ stroke: '#23324B' }}
                    />
                    <YAxis
                      yAxisId="equity"
                      tick={{ fill: '#94A3B8', fontSize: 10 }}
                      width={62}
                      domain={['auto', 'auto']}
                      axisLine={{ stroke: '#23324B' }}
                    />
                    <YAxis
                      yAxisId="dd"
                      orientation="right"
                      tick={{ fill: '#F87171', fontSize: 10 }}
                      width={42}
                      domain={[-Math.max(5, Math.ceil(activeSummary.maxDrawdownPct * 1.3)), 0]}
                      tickFormatter={(v) => `${v}%`}
                      axisLine={{ stroke: '#23324B' }}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0E1626',
                        borderColor: '#23324B',
                        borderRadius: '6px',
                        fontSize: '11px',
                        color: '#E2E8F0',
                        boxShadow: 'none',
                      }}
                      formatter={(value: any, name: any) => {
                        if (name === 'equity') {
                          return [`${currencyPrefix}${Number(value).toLocaleString()}`, 'Equity'];
                        }
                        if (name === 'drawdownPct') {
                          return [`${Number(value).toFixed(2)}%`, 'Drawdown'];
                        }
                        return [value, String(name ?? '')];
                      }}
                    />
                    <ReferenceLine
                      yAxisId="equity"
                      y={isInr ? +(activeSummary.initialCapitalUsd * fxRate).toFixed(2) : activeSummary.initialCapitalUsd}
                      stroke="#64748B"
                      strokeDasharray="4 4"
                    />
                    <Area
                      yAxisId="equity"
                      type="monotone"
                      dataKey="equity"
                      stroke="#38BDF8"
                      strokeWidth={2}
                      fill="url(#btEquityGrad)"
                      isAnimationActive={false}
                    />
                    <Line
                      yAxisId="dd"
                      type="monotone"
                      dataKey="drawdownPct"
                      stroke="#F87171"
                      strokeWidth={1.3}
                      dot={false}
                      isAnimationActive={false}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="h-40 flex items-center justify-center text-xs text-[#64748B]">
                No equity curve points available for the selected range.
              </div>
            )}
          </div>

          {/* Collapsible SKIPPED_HIGH_FEE_DRAG Audit Table */}
          {(activeSummary.feeEfficiencyGate?.enabled || displaySkippedTrades.length > 0) && (
            <div className="bg-[#060B14] border border-[#23324B] rounded-md overflow-hidden">
              <button
                type="button"
                onClick={() => setShowSkippedTable(!showSkippedTable)}
                className="w-full flex items-center justify-between px-3.5 py-2 bg-[#0E1626] hover:bg-[#141E30] transition-colors text-left"
              >
                <div className="flex items-center gap-2">
                  <Filter className="w-3.5 h-3.5 text-[#F59E0B]" />
                  <span className="text-xs font-semibold text-[#E2E8F0]">
                    SKIPPED_HIGH_FEE_DRAG ({displaySkippedTrades.length} filtered ·{' '}
                    {activeSummary.timeframe})
                  </span>
                  <span className="text-[10px] font-mono text-[#94A3B8]">
                    Max allowed: {((activeSummary.feeEfficiencyGate?.maxFeeRatio ?? 0.15) * 100).toFixed(0)}% of expected target
                  </span>
                </div>
                {showSkippedTable ? (
                  <ChevronUp className="w-4 h-4 text-[#94A3B8]" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-[#94A3B8]" />
                )}
              </button>
              {showSkippedTable && (
                displaySkippedTrades.length === 0 ? (
                  <div className="p-4 text-center text-xs text-[#64748B]">
                    No candidate trades exceeded the {((activeSummary.feeEfficiencyGate?.maxFeeRatio ?? 0.15) * 100).toFixed(0)}% round-trip cost ceiling.
                  </div>
                ) : (
                  <div className="max-h-56 overflow-y-auto overflow-x-auto border-t border-[#23324B]">
                    <table className="w-full text-left border-collapse text-[11px] font-mono tabular-nums">
                      <thead className="sticky top-0 bg-[#0E1626] text-[10px] uppercase tracking-wider text-[#94A3B8] border-b border-[#23324B]">
                        <tr>
                          <th className="py-1.5 px-2.5">Time (UTC)</th>
                          <th className="py-1.5 px-2.5">Strategy</th>
                          <th className="py-1.5 px-2.5">Side</th>
                          <th className="py-1.5 px-2.5 text-right">Round-Trip Cost</th>
                          <th className="py-1.5 px-2.5 text-right">Est. Target Reward</th>
                          <th className="py-1.5 px-2.5 text-right">Fee Ratio</th>
                          <th className="py-1.5 px-2.5">Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#23324B]/60">
                        {displaySkippedTrades
                          .slice()
                          .reverse()
                          .slice(0, 100)
                          .map((sk) => (
                            <tr key={sk.id}>
                              <td className="py-1.5 px-2.5 text-[#94A3B8] whitespace-nowrap">
                                {formatCompactUtc(sk.timeIso)}
                              </td>
                              <td className="py-1.5 px-2.5 text-[#E2E8F0] whitespace-nowrap">
                                {sk.executedStrategyLabel}
                              </td>
                              <td className="py-1.5 px-2.5 text-[#94A3B8]">{sk.side}</td>
                              <td className="py-1.5 px-2.5 text-right text-[#F59E0B]">
                                ${sk.roundTripCostUsd.toFixed(2)}
                              </td>
                              <td className="py-1.5 px-2.5 text-right text-[#E2E8F0]">
                                ${sk.expectedGrossRewardUsd.toFixed(2)}
                              </td>
                              <td className="py-1.5 px-2.5 text-right font-bold text-[#F87171]">
                                {sk.feeRatioPct.toFixed(1)}%
                              </td>
                              <td className="py-1.5 px-2.5">
                                <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-[#F59E0B]/10 text-[#F59E0B] border border-[#F59E0B]/30">
                                  {sk.reason}
                                </span>
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}
            </div>
          )}

          {/* Simulated Trade Log Table */}
          <div className="bg-[#060B14] border border-[#23324B] rounded-md overflow-hidden">
            <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-[#23324B] bg-[#0E1626]">
              <div className="flex items-center gap-2">
                <Clock className="w-3.5 h-3.5 text-[#94A3B8]" />
                <span className="text-xs font-semibold text-[#E2E8F0]">
                  Simulated Trade Log ({activeSummary.trades.length} fills · {activeSummary.timeframe})
                </span>
              </div>
              <span className="text-[10px] font-mono text-[#94A3B8]">
                Avg Win {formatMoney(activeSummary.avgWinUsd)} · Avg Loss {formatMoney(activeSummary.avgLossUsd)}
              </span>
            </div>

            {activeSummary.trades.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#64748B]">
                No simulated trades triggered under {activeStrategyInfo?.label} in this {activeSummary.days}D window.
              </div>
            ) : (
              <div className="max-h-72 overflow-y-auto overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead className="sticky top-0 bg-[#0E1626] text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] border-b border-[#23324B]">
                    <tr>
                      <th className="py-2 px-2.5">Entry / Exit (UTC)</th>
                      <th className="py-2 px-2.5">Strategy</th>
                      <th className="py-2 px-2.5">Side</th>
                      <th className="py-2 px-2.5 text-right">Entry</th>
                      <th className="py-2 px-2.5 text-right">Exit</th>
                      <th className="py-2 px-2.5 text-right">Cts</th>
                      <th className="py-2 px-2.5 text-right">Fee+GST</th>
                      <th className="py-2 px-2.5 text-right">R-Mult</th>
                      <th className="py-2 px-2.5 text-right">Net PnL</th>
                      <th className="py-2 px-2.5">Exit Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#23324B]/60 text-[11px] font-mono">
                    {activeSummary.trades
                      .slice()
                      .reverse()
                      .slice(0, 120)
                      .map((tr) => {
                        const isWin = tr.netPnlUsd > 0;
                        const stratLabel =
                          tr.executedStrategyLabel ||
                          (tr.strategyMode === 'PA_SNIPER_25'
                            ? '$25 PA SNIPER · Pure PA'
                            : tr.strategyMode === 'CAMARILLA_SNAPBACK_25'
                            ? '$25 S/R Pivot'
                            : tr.strategyMode === 'EMA_9_21_MOMENTUM_5M'
                            ? '$15 Target · 5m EMA'
                            : tr.strategyMode === 'WAREHOUSE_SIGNALS_REPLAY'
                            ? 'Warehouse Signal'
                            : '$50 Target · 15m MTF');
                        const stratBadgeStyle = stratLabel.includes('$50')
                          ? 'bg-[#1B283E] text-[#38BDF8] border-[#38BDF8]/40'
                          : stratLabel.includes('$25')
                          ? 'bg-[#141E30] text-[#E2E8F0] border-[#23324B]'
                          : stratLabel.includes('$15')
                          ? 'bg-[#0E1626] text-[#F59E0B] border-[#23324B]'
                          : 'bg-[#141E30] text-[#94A3B8] border-[#23324B]';

                        return (
                          <tr key={tr.id}>
                            <td className="py-1.5 px-2.5 text-[#E2E8F0] whitespace-nowrap">
                              <div>{formatCompactUtc(tr.entryTimeIso)}</div>
                              <div className="text-[10px] text-[#64748B]">
                                → {formatCompactUtc(tr.exitTimeIso)}
                              </div>
                            </td>
                            <td className="py-1.5 px-2.5 whitespace-nowrap">
                              <span
                                className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold border ${stratBadgeStyle}`}
                              >
                                {stratLabel}
                              </span>
                            </td>
                            <td className="py-1.5 px-2.5">
                              <span
                                className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                  tr.side === 'LONG'
                                    ? 'bg-[#0E1626] text-[#10B981] border border-[#23324B]'
                                    : 'bg-[#0E1626] text-[#F87171] border border-[#23324B]'
                                }`}
                              >
                                {tr.side === 'LONG' ? (
                                  <TrendingUp className="w-2.5 h-2.5" />
                                ) : (
                                  <TrendingDown className="w-2.5 h-2.5" />
                                )}
                                {tr.side}
                              </span>
                            </td>
                            <td className="py-1.5 px-2.5 text-right text-[#E2E8F0] tabular-nums">
                              ${tr.entryPrice.toLocaleString()}
                            </td>
                            <td className="py-1.5 px-2.5 text-right text-[#E2E8F0] tabular-nums">
                              ${tr.exitPrice.toLocaleString()}
                            </td>
                            <td className="py-1.5 px-2.5 text-right text-[#94A3B8] tabular-nums">{tr.contracts}</td>
                            <td className="py-1.5 px-2.5 text-right text-[#F59E0B] tabular-nums">
                              -${(tr.feeUsd + tr.gstUsd).toFixed(2)}
                            </td>
                            <td
                              className={`py-1.5 px-2.5 text-right font-semibold tabular-nums ${
                                tr.rMultiple >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
                              }`}
                            >
                              {tr.rMultiple >= 0 ? '+' : ''}
                              {tr.rMultiple.toFixed(2)}R
                            </td>
                            <td
                              className={`py-1.5 px-2.5 text-right font-bold whitespace-nowrap tabular-nums ${
                                isWin ? 'text-[#10B981]' : 'text-[#F87171]'
                              }`}
                            >
                              {formatMoney(tr.netPnlUsd)}
                            </td>
                            <td className="py-1.5 px-2.5">
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                  tr.exitReason === 'TP_HIT'
                                    ? 'bg-[#0E1626] text-[#10B981]'
                                    : tr.exitReason === 'BE_STOP'
                                    ? 'bg-[#1B283E] text-[#38BDF8]'
                                    : tr.exitReason === 'SL_HIT'
                                    ? 'bg-[#0E1626] text-[#F87171]'
                                    : 'bg-[#141E30] text-[#94A3B8]'
                                }`}
                              >
                                {tr.exitReason.replace(/_/g, ' ')}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};

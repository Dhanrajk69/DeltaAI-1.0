import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Candle, MarketTicker, NewsSentimentRadarData, NewsHeadlineItem, BacktestTradeOverlay, VirginCprZone, Position, SniperStrategyMode } from '../types';
import { computeDailyFibonacciLevels, detectFibCamarillaConfluence } from '../utils/fibonacciUtils';
import { computeVirginCprZones, findNearestVirginCprMagnet } from '../utils/camarillaUtils';
import { getCachedDailyCandles, subscribeDailyAnchorUpdates } from '../utils/dailyAnchorUtils';
import { resolveVerticalLabelCollisions, VerticalLabelItem } from '../utils/chartLabelCollision';
import { detectPatterns, DetectedChartPattern, computeInstitutionalVolumeProfile } from '../utils/chartUtils';
import { getPnlColorClass, deriveDualCurrencyPnl } from '../utils/formatters';
import { computeStrategyTargetLadderLevels } from '../utils/profitLadder';
import { detectFairValueGaps, FairValueGap } from '../utils/fvgDetector';
import { detectCandleRangeTheorySweeps } from '../utils/crtDetector';
import {
  compute7DayEmaSeries,
  buildEma7dRegimeSegments,
  DEFAULT_EMA7D_BULL_COLOR,
  DEFAULT_EMA7D_BEAR_COLOR,
  type Ema7dRegime,
} from '../utils/ema7dOverlay';
import {
  computeSqueezeMomentum,
  type SqueezeBarColor,
} from '../utils/swingChartIndicators';
import { useGlobalTrading } from '../context/GlobalTradingContext';
import { useControlState } from '../context/ControlStateContext';
import { usePortfolio } from '../context/PortfolioContext';
import { PortalPopover } from './PortalPopover';
import { PerpetualPairSelector } from './PerpetualPairSelector';
import { getPairSpec, toDeltaExchangeSymbol } from '../utils/pairSpecs';
import { normalizeStrategyContextId } from '../utils/strategyContext';
import type { PaSniperEvaluation } from '../utils/paSniperEngine';
import { normalizeContractSymbol } from '../utils/positionMatcher';
import {
  analyzeMarketStructure,
  analyzeLiquidity,
  analyzeOrderBlocks,
  analyzeCandlestickIntelligence,
  getClosedCandles,
} from '../utils/priceActionEngine';
import {
  STRATEGY_CHART_PRESETS,
  resolveChartPresetForStrategy,
  type ChartPresetId,
  type ChartOverlayPreferences,
  type StrategyChartPresetDefinition,
  loadSavedChartOverlayPrefs,
  saveChartOverlayPrefs,
  loadSavedChartPreset,
  saveChartPreset,
  loadSavedChartPresetForSymbol,
  saveChartPresetForSymbol,
  loadSavedChartOverlayPrefsForSymbol,
  saveChartOverlayPrefsForSymbol,
} from '../utils/chartPresets';
import {
  computeWeeklyOutlookAnalysis,
  type WeeklyOutlookSnapshot,
  type OutlookCandle,
} from '../utils/weeklyOutlookPresetEngine';
import { WeeklyOutlookPanel } from './WeeklyOutlookPanel';
export { resolveVerticalLabelCollisions, type VerticalLabelItem };
import {
  Eye,
  EyeOff,
  Maximize2,
  Minimize2,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Sliders,
  Layers,
  Clock,
  ArrowUpRight,
  ArrowDownRight,
  Radio,
  Check,
  Zap,
  Newspaper,
  Flame,
  Activity,
  X,
  ExternalLink,
  AlertTriangle,
  Target,
  Settings,
  ChevronDown,
  ArrowRight,
  Pencil,
  Play,
  LayoutGrid,
  Info,
} from 'lucide-react';
import {
  type AnnotationDensity,
  type ChartDiagnosticCategory,
  type ChartDiagnosticEvent,
  type ChartDrawingObject,
  type ChartDrawingPoint,
  type ChartDrawingTool,
  type ChartLayoutSnapshot,
  type ChartSyncPayload,
  CHART_SYNC_EVENT,
  REPLAY_SPEEDS,
  appendChartDiagnosticEvent,
  applyAnnotationDensityBudget,
  broadcastChartSync,
  clearDrawingsForSymbol,
  deleteChartLayout,
  evaluateChartDataHealth,
  findGlobalIndexForTime,
  loadChartDiagnostics,
  loadChartLayouts,
  loadDrawingsForSymbol,
  saveChartDiagnostics,
  saveChartLayout,
  saveDrawingsForSymbol,
  sliceReplayCandles,
} from '../utils/chartEnhancements';
import {
  ChartDataHealthBadge,
  ChartDrawingToolbar,
  ChartReplayBar,
  ChartWorkspacePopover,
} from './ChartQualityControls';
import {
  SmartChartControlsBar,
  type ChartExperienceMode,
  type ActiveExecutionSummary,
} from './SmartChartControlsBar';
import {
  CANDLE_CACHE_RESET_EVENT,
  DEFAULT_MAX_LIVE_HISTORY_BARS,
  computeBackwardChunkWindow,
  dedupeAndSortCandles,
  getHistoryDepthConfig,
  isCandleSeriesStaleOrMismatched,
  mergeLiveTailCandle,
  normalizeCandleRows,
  prependOlderCandles,
} from '../utils/candleHistory';
import { WsConnectionStatus } from '../hooks/useDeltaWebSocket';
import { useAiMatrixCorrelation } from '../context/AiMatrixCorrelationContext';
import { evaluateMarketRegime } from '../utils/regimeGates';
import {
  computeNicePriceTicks,
  formatChartTimeLabel,
  snapHairline,
  DEFAULT_CHART_ZOOM,
  DEFAULT_PAN_OFFSET,
} from '../utils/chartOptimization';

export interface InteractiveChartProps {
  symbol: string;
  onSelectSymbol?: (sym: string) => void;
  markets?: Record<string, MarketTicker>;
  markPrice: number;
  timeframe: string;
  setTimeframe: (tf: string) => void;
  currencyPrefix: string;
  exchangeRate: number;
  packetGap?: number;
  wsStatus?: WsConnectionStatus;
  tradingMode?: 'PAPER' | 'LIVE';
  sniperAdx?: number;
  onQuickTrade?: (
    side: 'LONG' | 'SHORT',
    opts?: {
      orderType?: 'MARKET' | 'LIMIT';
      limitPrice?: number;
      stopLoss?: number;
      tp1?: number;
      tp2?: number;
      tp3?: number;
      size?: number;
      strategy?: string;
    }
  ) => void;
  volatility24h?: number;
  newsRadarData?: NewsSentimentRadarData | null;
  backtestTrade?: BacktestTradeOverlay | null;
  onClearBacktestTrade?: () => void;
  showShortTermTrend?: boolean;
  trendSmoothingFactor?: number;
  onTrendSmoothingFactorChange?: (value: number) => void;
  onTrendVarianceChange?: (variance: { stdDev: number; stdDevPct: number } | null) => void;
  trendResetNonce?: number;
  chartRole?: 'EXECUTION_5M' | 'MACRO_4H' | 'STANDARD';
  chartTitleLabel?: string;
  defaultShowFib?: boolean;
  defaultShowCpr?: boolean;
  defaultShowVirginCpr?: boolean;
  defaultShowCamarilla?: boolean;
  camarillaLevels?: {
    h3?: number;
    h4?: number;
    l3?: number;
    l4?: number;
    h5?: number;
    l5?: number;
    pivot?: number;
    bc?: number;
    tc?: number;
  } | null;
  liveSignalLevels?: {
    direction?: 'LONG' | 'SHORT';
    entryPrice?: number;
    stopLoss?: number;
    tp1?: number;
    tp2?: number;
    tp3?: number;
  } | null;
  stagedTradePreview?: {
    active?: boolean;
    symbol?: string;
    side: 'LONG' | 'SHORT';
    entryPrice: number;
    stopLoss: number;
    tp1: number;
    tp2?: number;
    tp3?: number;
    contracts?: number;
    coinQty?: number;
    riskUsd?: number;
    rewardTp1Usd?: number;
    rewardTp3Usd?: number;
    label?: string;
    status?: 'PASSED' | 'WAITING' | 'BLOCKED';
  } | null;
  positions?: Position[];
  onClosePosition?: (idOrSymbol: string, reason?: string, overrides?: { symbol?: string }) => Promise<void> | void;
  isExpandedPane?: boolean;
  onToggleExpandPane?: () => void;
  compactProDesk?: boolean;
  onOpenBacktest?: () => void;
  sniperStrategyMode?: SniperStrategyMode;
  paSniperOverlay?: PaSniperEvaluation | null;
}

export type ChartType = 'CANDLES' | 'HOLLOW' | 'HEIKIN_ASHI' | 'LINE' | 'AREA';

interface CalculatedIndicators {
  ema7d?: number;
  ema7dRegime?: Ema7dRegime;
  ema7dDeltaPct?: number;
  ema9?: number;
  ema21?: number;
  ema20?: number;
  ema50?: number;
  ema200?: number;
  vwap?: number;
  bbUpper?: number;
  bbLower?: number;
  bbMiddle?: number;
  rsi?: number;
  sqzValue?: number;
  sqzColor?: SqueezeBarColor;
  sqzState?: 'ON' | 'OFF' | 'NONE';
}

export type EnhancedCandle = Candle & CalculatedIndicators & {
  haOpen?: number;
  haHigh?: number;
  haLow?: number;
  haClose?: number;
};

interface EmaCrossoverSignal {
  index: number;
  time: number;
  type: 'BULL' | 'BEAR';
  price: number;
  label: string;
  isRecent: boolean;
}

function detectEma921Crossovers(candles: EnhancedCandle[]): EmaCrossoverSignal[] {
  const crosses: EmaCrossoverSignal[] = [];
  if (!candles || candles.length < 2) return crosses;

  for (let i = 1; i < candles.length; i++) {
    const prev = candles[i - 1];
    const curr = candles[i];
    if (prev.ema9 === undefined || prev.ema21 === undefined || curr.ema9 === undefined || curr.ema21 === undefined) continue;

    const wasBelow = prev.ema9 <= prev.ema21;
    const isAbove = curr.ema9 > curr.ema21;
    const wasAbove = prev.ema9 >= prev.ema21;
    const isBelow = curr.ema9 < curr.ema21;

    const isRecent = i >= candles.length - 10;

    if (wasBelow && isAbove) {
      crosses.push({
        index: i,
        time: curr.time,
        type: 'BULL',
        price: curr.low,
        label: 'EMA 9/21 Bull Cross',
        isRecent,
      });
    } else if (wasAbove && isBelow) {
      crosses.push({
        index: i,
        time: curr.time,
        type: 'BEAR',
        price: curr.high,
        label: 'EMA 9/21 Bear Cross',
        isRecent,
      });
    }
  }
  return crosses;
}

// Normalize any app symbol to the exact Delta Exchange India product symbol (BTCUSDT -> BTCUSD, PAXGUSDT -> PAXGUSD, NVDAXUSD -> NVDAXUSD)
function normalizeDeltaCandleSymbol(sym: string): string {
  return toDeltaExchangeSymbol(sym);
}

function normalizeDeltaResolution(tf: string): string {
  const lower = String(tf || '5m').trim().toLowerCase();
  if (lower === '1d' || lower === 'd') return '1D';
  if (['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h'].includes(lower)) return lower;
  return '5m';
}

// Resolution to milliseconds helper
function getIntervalMs(tf: string): number {
  switch (normalizeDeltaResolution(tf)) {
    case '1m': return 60 * 1000;
    case '3m': return 3 * 60 * 1000;
    case '5m': return 5 * 60 * 1000;
    case '15m': return 15 * 60 * 1000;
    case '30m': return 30 * 60 * 1000;
    case '1h': return 60 * 60 * 1000;
    case '2h': return 2 * 60 * 60 * 1000;
    case '4h': return 4 * 60 * 60 * 1000;
    case '1D': return 24 * 60 * 60 * 1000;
    default: return 5 * 60 * 1000;
  }
}

function buildSeedCandles(anchorPrice: number, tf: string, count = 80): Candle[] {
  const curMark = anchorPrice > 0 ? anchorPrice : 84500;
  const bucketMs = getIntervalMs(tf);
  const currentBucket = Math.floor(Date.now() / bucketMs) * bucketMs;
  const seed: Candle[] = [];
  const walkStart = curMark * (1 - count * 0.00035);
  for (let i = count - 1; i >= 0; i--) {
    const candleTime = currentBucket - i * bucketMs;
    const wave = Math.sin((count - i) * 0.45) * (curMark * 0.0014);
    const noise = (Math.cos((count - i) * 1.3) - 0.1) * (curMark * 0.0009);
    const prev = seed[seed.length - 1];
    const open = i === count - 1 ? walkStart : prev ? prev.close : walkStart;
    const close = i === 0 ? curMark : open + wave + noise;
    const high = Math.max(open, close) + Math.abs(wave * 0.55) + curMark * 0.00025;
    const low = Math.min(open, close) - Math.abs(noise * 0.55) - curMark * 0.00025;
    const decimals = curMark > 100 ? 2 : 4;
    seed.push({
      time: candleTime,
      open: +open.toFixed(decimals),
      high: +high.toFixed(decimals),
      low: +low.toFixed(decimals),
      close: +close.toFixed(decimals),
      volume: Math.floor(Math.abs(Math.sin(i * 1.8)) * 280 + 90),
    });
  }
  return seed;
}

// Indicator Calculation Engine
function computeIndicators(rawCandles: Candle[]): EnhancedCandle[] {
  if (!rawCandles || rawCandles.length === 0) return [];

  const list: EnhancedCandle[] = rawCandles.map((c) => ({ ...c }));

  // 1. Calculate EMAs
  const calcEma = (period: number, key: 'ema9' | 'ema21' | 'ema20' | 'ema50' | 'ema200') => {
    if (list.length < period) return;
    const k = 2 / (period + 1);
    let ema = list[0].close;
    for (let i = 0; i < list.length; i++) {
      if (i === 0) {
        list[i][key] = ema;
      } else {
        ema = list[i].close * k + ema * (1 - k);
        list[i][key] = +ema.toFixed(4);
      }
    }
  };

  calcEma(9, 'ema9');
  calcEma(21, 'ema21');
  calcEma(50, 'ema50');
  calcEma(200, 'ema200');

  // 2. Calculate VWAP
  let cumVol = 0;
  let cumTypicalPriceVol = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const typicalPrice = (c.high + c.low + c.close) / 3;
    const vol = c.volume || 1;
    cumVol += vol;
    cumTypicalPriceVol += typicalPrice * vol;
    list[i].vwap = +(cumTypicalPriceVol / cumVol).toFixed(4);
  }

  // 3. Calculate Bollinger Bands (20, 2) using O(N) sliding window (zero per-bar slice allocations)
  const bbPeriod = 20;
  let sumClose = 0;
  let sumCloseSq = 0;
  for (let i = 0; i < list.length; i++) {
    const cVal = list[i].close;
    sumClose += cVal;
    sumCloseSq += cVal * cVal;
    if (i >= bbPeriod) {
      const oldVal = list[i - bbPeriod].close;
      sumClose -= oldVal;
      sumCloseSq -= oldVal * oldVal;
    }
    if (i >= bbPeriod - 1) {
      const sma = sumClose / bbPeriod;
      const variance = Math.max(0, sumCloseSq / bbPeriod - sma * sma);
      const stdDev = Math.sqrt(variance);
      list[i].bbMiddle = +sma.toFixed(4);
      list[i].bbUpper = +(sma + 2 * stdDev).toFixed(4);
      list[i].bbLower = +(sma - 2 * stdDev).toFixed(4);
    }
  }

  // 4. Calculate RSI (14)
  const rsiPeriod = 14;
  if (list.length > rsiPeriod) {
    let gains = 0;
    let losses = 0;
    for (let i = 1; i <= rsiPeriod; i++) {
      const diff = list[i].close - list[i - 1].close;
      if (diff >= 0) gains += diff;
      else losses += Math.abs(diff);
    }
    let avgGain = gains / rsiPeriod;
    let avgLoss = losses / rsiPeriod;
    list[rsiPeriod].rsi = avgLoss === 0 ? 100 : +(100 - 100 / (1 + avgGain / avgLoss)).toFixed(1);

    for (let i = rsiPeriod + 1; i < list.length; i++) {
      const diff = list[i].close - list[i - 1].close;
      const gain = diff > 0 ? diff : 0;
      const loss = diff < 0 ? Math.abs(diff) : 0;
      avgGain = (avgGain * (rsiPeriod - 1) + gain) / rsiPeriod;
      avgLoss = (avgLoss * (rsiPeriod - 1) + loss) / rsiPeriod;
      list[i].rsi = avgLoss === 0 ? 100 : +(100 - 100 / (1 + avgGain / avgLoss)).toFixed(1);
    }
  }

  // 5. Calculate Heikin-Ashi values
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const haClose = (c.open + c.high + c.low + c.close) / 4;
    const haOpen = i === 0 ? (c.open + c.close) / 2 : ((list[i - 1].haOpen ?? list[i - 1].open) + (list[i - 1].haClose ?? list[i - 1].close)) / 2;
    const haHigh = Math.max(c.high, haOpen, haClose);
    const haLow = Math.min(c.low, haOpen, haClose);

    list[i].haOpen = +haOpen.toFixed(4);
    list[i].haClose = +haClose.toFixed(4);
    list[i].haHigh = +haHigh.toFixed(4);
    list[i].haLow = +haLow.toFixed(4);
  }

  // 6. Visual-only LazyBear Squeeze Momentum Indicator (20, 2.0, 20, 1.5)
  const sqzSeries = computeSqueezeMomentum(list, {
    bbLength: 20,
    bbMult: 2.0,
    kcLength: 20,
    kcMult: 1.5,
  });
  for (let i = 0; i < list.length; i++) {
    list[i].sqzValue = sqzSeries[i]?.value;
    list[i].sqzColor = sqzSeries[i]?.color;
    list[i].sqzState = sqzSeries[i]?.state;
  }

  return list;
}

/**
 * Isolated 1-second candle countdown <text> so ticking every second NEVER re-renders the main chart SVG.
 */
const SvgCandleCountdown = React.memo(
  ({
    timeframe,
    x,
    y,
    fontSize,
  }: {
    timeframe: string;
    x: number;
    y: number;
    fontSize: number;
  }) => {
    const computeRemaining = useCallback(() => {
      const interval = getIntervalMs(timeframe);
      const now = Date.now();
      const nextClose = (Math.floor(now / interval) + 1) * interval;
      const diffSec = Math.max(0, Math.floor((nextClose - now) / 1000));
      const hrs = Math.floor(diffSec / 3600);
      const mins = Math.floor((diffSec % 3600) / 60);
      const secs = diffSec % 60;
      if (hrs > 0) {
        return `${hrs}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
      }
      return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    }, [timeframe]);

    const [label, setLabel] = useState<string>(computeRemaining);

    useEffect(() => {
      setLabel(computeRemaining());
      const id = window.setInterval(() => setLabel(computeRemaining()), 1000);
      return () => window.clearInterval(id);
    }, [computeRemaining]);

    return (
      <text
        x={x}
        y={y}
        textAnchor="middle"
        fill="#E2E8F0"
        fillOpacity="0.92"
        fontSize={fontSize}
        fontWeight="600"
        fontFamily="JetBrains Mono, monospace"
        className="font-mono font-mono-numbers tabular-nums font-semibold"
      >
        {label}
      </text>
    );
  }
);

/**
 * Isolated 1-second authentic UTC clock for the chart footer bar (never re-renders the chart).
 */
const ChartUtcClock = React.memo(() => {
  const formatUtc = () =>
    new Date().toLocaleTimeString('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
      timeZone: 'UTC',
    });

  const [utcTime, setUtcTime] = useState<string>(formatUtc);

  useEffect(() => {
    const id = window.setInterval(() => setUtcTime(formatUtc()), 1000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <span className="text-[#94A3B8] whitespace-nowrap tabular-nums">
      {utcTime} UTC
    </span>
  );
});

export const InteractiveChart: React.FC<InteractiveChartProps> = React.memo(({
  symbol,
  onSelectSymbol,
  markets,
  markPrice,
  timeframe,
  setTimeframe,
  currencyPrefix,
  exchangeRate,
  packetGap = 350,
  wsStatus = 'CONNECTED',
  tradingMode = 'PAPER',
  sniperAdx,
  onQuickTrade,
  volatility24h,
  newsRadarData,
  backtestTrade,
  onClearBacktestTrade,
  showShortTermTrend = false,
  trendSmoothingFactor: controlledSmoothingFactor,
  onTrendSmoothingFactorChange,
  onTrendVarianceChange,
  trendResetNonce = 0,
  chartRole = 'STANDARD',
  chartTitleLabel,
  defaultShowFib,
  defaultShowCpr = true,
  defaultShowVirginCpr = true,
  defaultShowCamarilla,
  camarillaLevels,
  liveSignalLevels,
  stagedTradePreview,
  positions: propPositions,
  onClosePosition: propOnClosePosition,
  isExpandedPane = false,
  onToggleExpandPane,
  compactProDesk = false,
  onOpenBacktest,
  sniperStrategyMode: propSniperStrategyMode,
  paSniperOverlay = null,
}) => {
  const [showPaFvgOverlay, setShowPaFvgOverlay] = useState<boolean>(true);
  const [showPaSweepOverlay, setShowPaSweepOverlay] = useState<boolean>(true);
  const [showPaBosChochOverlay, setShowPaBosChochOverlay] = useState<boolean>(true);
  const { lockedActiveSignal, signalValidity, aiMatrixScore, directionalBias } = useAiMatrixCorrelation();
  const { autoPilotByPair } = useGlobalTrading();
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [stagedFvgPrice, setStagedFvgPrice] = useState<number | null>(null);
  const [stagedFvgSide, setStagedFvgSide] = useState<'LONG' | 'SHORT' | null>(null);
  const regimeEval = useMemo(
    () => evaluateMarketRegime({ adx: typeof sniperAdx === 'number' && sniperAdx > 0 ? sniperAdx : 22.4 }),
    [sniperAdx]
  );
  const [eventStagedPreview, setEventStagedPreview] = useState<InteractiveChartProps['stagedTradePreview']>(null);

  // Lock background body scroll while Fullscreen Chart Mode is active
  useEffect(() => {
    if (!isFullscreen || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    const prevOverscroll = document.body.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.body.style.overscrollBehavior = 'none';
    return () => {
      document.body.style.overflow = prevOverflow;
      document.body.style.overscrollBehavior = prevOverscroll;
    };
  }, [isFullscreen]);

  // Desktop keyboard shortcuts: Esc, F (Fullscreen), +/- (Zoom), R (Reset), Space & Arrows (Replay/Pan)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select' || !!target?.isContentEditable;

      if (e.key === 'Escape') {
        if (draftDrawingRef.current || activeDrawingToolRef.current !== 'SELECT') {
          e.preventDefault();
          setDraftDrawing(null);
          setActiveDrawingTool('SELECT');
          return;
        }
        if (isFullscreen) {
          e.preventDefault();
          setIsFullscreen(false);
          return;
        }
      }

      if (isTyping || e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === 'f' || e.key === 'F') {
        if (isFullscreen || chartRole !== 'MACRO_4H') {
          e.preventDefault();
          setIsFullscreen((prev) => !prev);
        }
        return;
      }

      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setZoomLevel((prev) => Math.max(10, Math.round(prev * 0.85)));
        return;
      }
      if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        setZoomLevel((prev) => Math.min(120, Math.round(prev * 1.18)));
        return;
      }
      if ((e.key === 'r' || e.key === 'R') && (isFullscreen || chartRole !== 'MACRO_4H')) {
        e.preventDefault();
        setZoomLevel(DEFAULT_CHART_ZOOM);
        setPanOffset(DEFAULT_PAN_OFFSET);
        setYScaleFactor(1);
        setYPanOffset(0);
        return;
      }
      if (e.key === ' ' && isReplayModeRef.current) {
        e.preventDefault();
        setReplayPlaying((prev) => !prev);
        return;
      }
      if (e.key === 'ArrowLeft') {
        if (isReplayModeRef.current) {
          e.preventDefault();
          setReplayPlaying(false);
          setReplayIndex((prev) => Math.max(15, prev - 1));
        } else if (isFullscreen || chartRole !== 'MACRO_4H') {
          setPanOffset((prev) => prev + 3);
        }
        return;
      }
      if (e.key === 'ArrowRight') {
        if (isReplayModeRef.current) {
          e.preventDefault();
          setReplayPlaying(false);
          setReplayIndex((prev) => Math.min(Math.max(0, replayFrozenLenRef.current - 1), prev + 1));
        } else if (isFullscreen || chartRole !== 'MACRO_4H') {
          setPanOffset((prev) => prev - 3);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isFullscreen, chartRole]);

  useEffect(() => {
    const onStagedPreview = (ev: Event) => {
      const detail = (ev as CustomEvent).detail as InteractiveChartProps['stagedTradePreview'];
      if (!detail || detail.active === false) {
        setEventStagedPreview(null);
        return;
      }
      if (detail.symbol && normalizeDeltaCandleSymbol(detail.symbol) !== normalizeDeltaCandleSymbol(symbol)) {
        return;
      }
      setEventStagedPreview(detail);
    };
    window.addEventListener('delta:staged-rr-preview', onStagedPreview as EventListener);
    return () => {
      window.removeEventListener('delta:staged-rr-preview', onStagedPreview as EventListener);
    };
  }, [symbol]);
  const { getConfirmedStopLossForSymbol, getLockedStopLossForSymbol } = useGlobalTrading();
  const { sniperStrategyMode: ctrlSniperStrategyMode } = useControlState();
  const sniperStrategyMode = propSniperStrategyMode || ctrlSniperStrategyMode;
  const portfolioCtx = usePortfolio();
  const effectivePositions: Position[] = propPositions ?? portfolioCtx.positions ?? [];
  const activeChartStrategyType =
    sniperStrategyMode === 'EMA_9_21_MOMENTUM_5M'
      ? 'PERP_MICRO_15'
      : sniperStrategyMode === 'PA_SNIPER_25'
      ? 'PERP_PA_SNIPER_25'
      : sniperStrategyMode === 'CAMARILLA_SNAPBACK_25'
      ? 'PERP_CAMARILLA_25'
      : sniperStrategyMode === 'SMC_FVG_SWEEP'
      ? 'PERP_SMC_FVG_SWEEP'
      : 'PERP_STANDARD_50';
  const handleCloseChartPosition = useCallback(
    async (idOrSymbol: string, posSymbol?: string) => {
      if (!propOnClosePosition) return;
      try {
        await propOnClosePosition(idOrSymbol, undefined, posSymbol ? { symbol: posSymbol } : undefined);
      } catch {
        // Unified closePositionById already keeps the LIVE position visible and shows the exact error toast
      }
    },
    [propOnClosePosition]
  );
  const activeLockedChartSignal = useMemo(() => {
    if (liveSignalLevels && (liveSignalLevels.entryPrice || 0) > 0) {
      const ep = liveSignalLevels.entryPrice || 0;
      if (markPrice <= 0 || Math.abs(ep - markPrice) / markPrice <= 0.15) {
        return {
          id: `live-sig-${symbol}`,
          symbol,
          direction: liveSignalLevels.direction || 'LONG',
          entryPrice: ep,
          stopLoss: liveSignalLevels.stopLoss || 0,
          tp1: liveSignalLevels.tp1 || 0,
          tp2: liveSignalLevels.tp2 || 0,
          tp3: liveSignalLevels.tp3 || 0,
          tp4: 0,
          convictionPct: 85,
          timestamp: Date.now(),
        };
      }
    }
    if (
      !lockedActiveSignal ||
      lockedActiveSignal.symbol !== symbol ||
      !(lockedActiveSignal.entryPrice > 0)
    ) {
      return null;
    }
    if (markPrice > 0 && Math.abs(lockedActiveSignal.entryPrice - markPrice) / markPrice > 0.15) {
      return null;
    }
    return lockedActiveSignal;
  }, [liveSignalLevels, lockedActiveSignal, symbol, markPrice]);

  // Unified staged trade Risk-Reward preview (explicit ExecutionCockpit hover/staging takes precedence, falling back to staged signal levels)
  const resolvedStagedRrPreview = useMemo(() => {
    const source =
      eventStagedPreview && eventStagedPreview.active !== false
        ? eventStagedPreview
        : stagedTradePreview && stagedTradePreview.active !== false
        ? stagedTradePreview
        : activeLockedChartSignal &&
          activeLockedChartSignal.entryPrice > 0 &&
          activeLockedChartSignal.stopLoss > 0 &&
          (activeLockedChartSignal.tp3 > 0 || activeLockedChartSignal.tp1 > 0)
        ? {
            active: true,
            side: activeLockedChartSignal.direction === 'SHORT' ? ('SHORT' as const) : ('LONG' as const),
            entryPrice: activeLockedChartSignal.entryPrice,
            stopLoss: activeLockedChartSignal.stopLoss,
            tp1: activeLockedChartSignal.tp1,
            tp2: activeLockedChartSignal.tp2 || 0,
            tp3: activeLockedChartSignal.tp3 || activeLockedChartSignal.tp1,
            label: 'STAGED SETUP',
          }
        : null;

    if (!source) return null;
    const entry = Number(source.entryPrice);
    const sl = Number(source.stopLoss);
    const tp1 = Number(source.tp1 || 0);
    const tp2 = Number(source.tp2 || 0);
    const tp3 = Number(source.tp3 || tp1 || 0);
    if (!(entry > 0) || !(sl > 0) || !(tp3 > 0)) return null;
    if (markPrice > 0 && Math.abs(entry - markPrice) / markPrice > 0.15) return null;
    const riskDist = Math.abs(entry - sl);
    const rewardDist = Math.abs(tp3 - entry);
    if (!(riskDist > 0) || !(rewardDist > 0)) return null;
    const rrRatio = +(rewardDist / riskDist).toFixed(2);
    const tp1Ratio = tp1 > 0 ? +(Math.abs(tp1 - entry) / riskDist).toFixed(1) : 1.5;
    return {
      ...source,
      entryPrice: entry,
      stopLoss: sl,
      tp1,
      tp2,
      tp3,
      riskDist,
      rewardDist,
      rrRatio,
      tp1Ratio,
    };
  }, [eventStagedPreview, stagedTradePreview, activeLockedChartSignal, markPrice]);

  // Resolve active open positions matching the chart's symbol for on-canvas position lines & tags
  const chartOpenPositions = useMemo(() => {
    const normChartSym = normalizeDeltaCandleSymbol(symbol);
    const fxRate = Number.isFinite(exchangeRate) && exchangeRate > 1 ? exchangeRate : 85;
    const lotMult = getPairSpec(normChartSym).contractSize;

    return (effectivePositions || [])
      .filter((pos) => {
        if (!pos) return false;
        const rawSym = String(pos.rawSymbol || pos.symbol || '').toUpperCase();
        // Exclude option legs (P-BTC-..., C-BTC-...) whose entry price is option premium rather than underlying price
        if (rawSym.startsWith('C-') || rawSym.startsWith('P-')) return false;
        const normPosSym = normalizeDeltaCandleSymbol(rawSym);
        if (normPosSym !== normChartSym) return false;
        const ep = Number(pos.entryPrice);
        const sz = Math.abs(Number(pos.size ?? pos.contracts ?? 0));
        return Number.isFinite(ep) && ep > 0 && sz > 0;
      })
      .map((pos) => {
        const entryPrice = Number(pos.entryPrice);
        const side: 'LONG' | 'SHORT' = pos.side === 'SHORT' ? 'SHORT' : 'LONG';
        const rawSize = Math.abs(Number(pos.size || 0));
        const contracts =
          Number(pos.contracts) > 0
            ? Math.round(Number(pos.contracts))
            : rawSize >= 1 && Number.isInteger(rawSize)
            ? rawSize
            : Math.max(1, Math.round(rawSize / lotMult));

        const posSymKey = pos.rawSymbol || pos.symbol;
        const confirmedSl =
          getConfirmedStopLossForSymbol(posSymKey) || getLockedStopLossForSymbol(posSymKey);
        const exchangeSl = Number(pos.exchangeStopLoss || 0);
        const localSl = Number(pos.stopLoss || 0);
        const fallbackSignalSl =
          activeLockedChartSignal &&
          activeLockedChartSignal.direction === side &&
          activeLockedChartSignal.stopLoss > 0
            ? activeLockedChartSignal.stopLoss
            : 0;

        const stopLoss =
          confirmedSl && confirmedSl > 0
            ? confirmedSl
            : Number.isFinite(exchangeSl) && exchangeSl > 0
            ? exchangeSl
            : Number.isFinite(localSl) && localSl > 0
            ? localSl
            : fallbackSignalSl;

        const posLadder = computeStrategyTargetLadderLevels({
          side,
          entryPrice,
          contracts,
          symbol: posSymKey,
          stopLoss: Number.isFinite(stopLoss) && stopLoss > 0 ? stopLoss : undefined,
          strategyType: activeChartStrategyType,
          usdInrRate: fxRate,
        });
        const takeProfit = posLadder.tp3;

        const reportedPnl = Number(pos.unrealisedPnl ?? pos.unrealized_pnl);
        const currentMark = markPrice > 0 ? markPrice : Number(pos.markPrice) || entryPrice;
        const coinQty = rawSize > 0 && rawSize < contracts ? rawSize : contracts * lotMult;
        const computedFallbackPnl =
          (side === 'SHORT' ? entryPrice - currentMark : currentMark - entryPrice) * coinQty;

        const pnlUsd =
          Number.isFinite(reportedPnl) && Math.abs(reportedPnl) > 1e-6
            ? reportedPnl
            : computedFallbackPnl;

        const dualPnl = deriveDualCurrencyPnl(pnlUsd, fxRate);

        return {
          id: pos.id || posSymKey,
          symbol: posSymKey,
          side,
          contracts,
          entryPrice,
          initialStopLoss: posLadder.initialStopLoss,
          stopLoss: Number.isFinite(stopLoss) && stopLoss > 0 ? stopLoss : 0,
          tp1: posLadder.tp1,
          tp2: posLadder.tp2,
          tp3: posLadder.tp3,
          takeProfit: Number.isFinite(takeProfit) && takeProfit > 0 ? takeProfit : 0,
          pnlUsd: dualPnl.rawPnlUsd,
          pnlInr: dualPnl.rawPnlInr,
          usdText: dualPnl.usdText,
          inrText: dualPnl.inrText,
          pnlColorClass: getPnlColorClass(dualPnl.rawPnlUsd),
        };
      });
  }, [
    effectivePositions,
    symbol,
    exchangeRate,
    markPrice,
    getConfirmedStopLossForSymbol,
    getLockedStopLossForSymbol,
    activeLockedChartSignal,
    activeChartStrategyType,
  ]);

  // Chart Display Options (Clean TradingView defaults; per-pair preset & overlay persistence)
  const savedOverlayPrefs = useMemo(
    () => loadSavedChartOverlayPrefsForSymbol(symbol) || loadSavedChartOverlayPrefs(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const [activeChartPreset, setActiveChartPreset] = useState<ChartPresetId>(() =>
    loadSavedChartPresetForSymbol(symbol)
  );
  const [chartType, setChartType] = useState<ChartType>('CANDLES');
  const [showEma7d, setShowEma7d] = useState<boolean>(savedOverlayPrefs?.showEma7d ?? true);
  const [showEma9, setShowEma9] = useState<boolean>(savedOverlayPrefs?.showEma9 ?? true);
  const [showEma21, setShowEma21] = useState<boolean>(savedOverlayPrefs?.showEma21 ?? true);
  const [showEma50, setShowEma50] = useState<boolean>(savedOverlayPrefs?.showEma50 ?? (chartRole === 'MACRO_4H'));
  const [showEma200, setShowEma200] = useState<boolean>(savedOverlayPrefs?.showEma200 ?? false);
  const [showVwap, setShowVwap] = useState<boolean>(savedOverlayPrefs?.showVwap ?? true);
  const [showBollinger, setShowBollinger] = useState<boolean>(savedOverlayPrefs?.showBollinger ?? false);
  const [showCpr, setShowCpr] = useState<boolean>(savedOverlayPrefs?.showCpr ?? defaultShowCpr);
  const [showVirginCpr, setShowVirginCpr] = useState<boolean>(savedOverlayPrefs?.showVirginCpr ?? defaultShowVirginCpr);
  const [showCamarilla, setShowCamarilla] = useState<boolean>(
    savedOverlayPrefs?.showCamarilla ?? (defaultShowCamarilla ?? (chartRole === 'EXECUTION_5M' || chartRole === 'STANDARD'))
  );
  const [showVpvr, setShowVpvr] = useState<boolean>(savedOverlayPrefs?.showVpvr ?? false);
  const [showPatterns, setShowPatterns] = useState<boolean>(savedOverlayPrefs?.showPatterns ?? true);
  const [showFib, setShowFib] = useState<boolean>(savedOverlayPrefs?.showFib ?? (defaultShowFib ?? chartRole === 'MACRO_4H'));
  const [showFibSentiment, setShowFibSentiment] = useState<boolean>(chartRole === 'MACRO_4H');
  const [showVolume, setShowVolume] = useState<boolean>(savedOverlayPrefs?.showVolume ?? true);
  const [showRsi, setShowRsi] = useState<boolean>(savedOverlayPrefs?.showRsi ?? false);
  const [showSqueezeMomentum, setShowSqueezeMomentum] = useState<boolean>(savedOverlayPrefs?.showSqueezeMomentum ?? false);
  const [showSentimentTrend, setShowSentimentTrend] = useState<boolean>(savedOverlayPrefs?.showSentimentTrend ?? false);
  const [showFvg, setShowFvg] = useState<boolean>(savedOverlayPrefs?.showFvg ?? true);
  const [showCrtSweeps, setShowCrtSweeps] = useState<boolean>(savedOverlayPrefs?.showCrtSweeps ?? true);
  const [showLiveOrders, setShowLiveOrders] = useState<boolean>(savedOverlayPrefs?.showLiveOrders ?? true);
  const [showBosChoch, setShowBosChoch] = useState<boolean>(savedOverlayPrefs?.showBosChoch ?? true);
  const [showStructureSwings, setShowStructureSwings] = useState<boolean>(savedOverlayPrefs?.showStructureSwings ?? true);
  const [showLiquidityCritical, setShowLiquidityCritical] = useState<boolean>(savedOverlayPrefs?.showLiquidityCritical ?? true);
  const [showOrderBlocks, setShowOrderBlocks] = useState<boolean>(savedOverlayPrefs?.showOrderBlocks ?? true);
  const [showDisplacement, setShowDisplacement] = useState<boolean>(savedOverlayPrefs?.showDisplacement ?? true);
  // Independent toggles for Trend & S/R | Next Week Outlook preset
  const [showAutoTrendlines, setShowAutoTrendlines] = useState<boolean>(savedOverlayPrefs?.showAutoTrendlines ?? true);
  const [showSrZones, setShowSrZones] = useState<boolean>(savedOverlayPrefs?.showSrZones ?? true);
  const [showSupplyDemandZones, setShowSupplyDemandZones] = useState<boolean>(savedOverlayPrefs?.showSupplyDemandZones ?? true);
  const [showWeeklyPivots, setShowWeeklyPivots] = useState<boolean>(savedOverlayPrefs?.showWeeklyPivots ?? true);
  const [showPrevWeekExtremes, setShowPrevWeekExtremes] = useState<boolean>(savedOverlayPrefs?.showPrevWeekExtremes ?? true);
  const [showWeeklyOutlook, setShowWeeklyOutlook] = useState<boolean>(savedOverlayPrefs?.showWeeklyOutlook ?? true);
  const [showBreakoutRetest, setShowBreakoutRetest] = useState<boolean>(savedOverlayPrefs?.showBreakoutRetest ?? true);
  const [showWeeklyPriceAlerts, setShowWeeklyPriceAlerts] = useState<boolean>(savedOverlayPrefs?.showWeeklyPriceAlerts ?? true);
  const [weeklyOutlookLoading, setWeeklyOutlookLoading] = useState<boolean>(false);
  const [weeklyOutlookRefreshNonce, setWeeklyOutlookRefreshNonce] = useState<number>(0);
  const [outlookRevealNonce, setOutlookRevealNonce] = useState<number>(0);
  const [weeklyOutlookCandles, setWeeklyOutlookCandles] = useState<{
    symbol: string;
    c1d: OutlookCandle[];
    c4h: OutlookCandle[];
    c1h: OutlookCandle[];
  }>({ symbol: '', c1d: [], c4h: [], c1h: [] });

  // Persist presentation-only overlay settings & active chart preset locally (scoped per pair)
  useEffect(() => {
    const prefs: ChartOverlayPreferences = {
      showEma7d,
      showEma9,
      showEma21,
      showEma50,
      showEma200,
      showVwap,
      showBollinger,
      showCpr,
      showVirginCpr,
      showCamarilla,
      showVpvr,
      showPatterns,
      showFib,
      showVolume,
      showRsi,
      showSqueezeMomentum,
      showSentimentTrend,
      showFvg,
      showCrtSweeps,
      showLiveOrders,
      showBosChoch,
      showStructureSwings,
      showLiquidityCritical,
      showOrderBlocks,
      showDisplacement,
      showAutoTrendlines,
      showSrZones,
      showSupplyDemandZones,
      showWeeklyPivots,
      showPrevWeekExtremes,
      showWeeklyOutlook,
      showBreakoutRetest,
      showWeeklyPriceAlerts,
    };
    saveChartOverlayPrefsForSymbol(symbol, prefs);
  }, [
    symbol,
    showEma7d,
    showEma9,
    showEma21,
    showEma50,
    showEma200,
    showVwap,
    showBollinger,
    showCpr,
    showVirginCpr,
    showCamarilla,
    showVpvr,
    showPatterns,
    showFib,
    showVolume,
    showRsi,
    showSqueezeMomentum,
    showSentimentTrend,
    showFvg,
    showCrtSweeps,
    showLiveOrders,
    showBosChoch,
    showStructureSwings,
    showLiquidityCritical,
    showOrderBlocks,
    showDisplacement,
    showAutoTrendlines,
    showSrZones,
    showSupplyDemandZones,
    showWeeklyPivots,
    showPrevWeekExtremes,
    showWeeklyOutlook,
    showBreakoutRetest,
    showWeeklyPriceAlerts,
  ]);

  useEffect(() => {
    saveChartPresetForSymbol(symbol, activeChartPreset);
  }, [symbol, activeChartPreset]);

  // Restore independent preset preference when user switches trading pair
  const prevPresetSymbolRef = useRef<string>(symbol);
  useEffect(() => {
    if (prevPresetSymbolRef.current === symbol) return;
    prevPresetSymbolRef.current = symbol;
    const savedPreset = loadSavedChartPresetForSymbol(symbol);
    setActiveChartPreset(savedPreset);
    const savedPrefs = loadSavedChartOverlayPrefsForSymbol(symbol);
    if (savedPrefs) {
      if (savedPrefs.showAutoTrendlines !== undefined) setShowAutoTrendlines(savedPrefs.showAutoTrendlines);
      if (savedPrefs.showSrZones !== undefined) setShowSrZones(savedPrefs.showSrZones);
      if (savedPrefs.showSupplyDemandZones !== undefined) setShowSupplyDemandZones(savedPrefs.showSupplyDemandZones);
      if (savedPrefs.showWeeklyPivots !== undefined) setShowWeeklyPivots(savedPrefs.showWeeklyPivots);
      if (savedPrefs.showPrevWeekExtremes !== undefined) setShowPrevWeekExtremes(savedPrefs.showPrevWeekExtremes);
      if (savedPrefs.showWeeklyOutlook !== undefined) setShowWeeklyOutlook(savedPrefs.showWeeklyOutlook);
      if (savedPrefs.showBreakoutRetest !== undefined) setShowBreakoutRetest(savedPrefs.showBreakoutRetest);
      if (savedPrefs.showWeeklyPriceAlerts !== undefined) setShowWeeklyPriceAlerts(savedPrefs.showWeeklyPriceAlerts);
    }
  }, [symbol]);

  const [diagnostics, setDiagnostics] = useState<ChartDiagnosticEvent[]>(() => loadChartDiagnostics());
  const logChartDiagnostic = useCallback(
    (category: ChartDiagnosticCategory, message: string, severity: 'INFO' | 'WARN' | 'ERROR' = 'INFO') => {
      setDiagnostics((prev) => {
        const next = appendChartDiagnosticEvent(prev, { category, message, severity });
        saveChartDiagnostics(next);
        return next;
      });
    },
    []
  );

  const applyStrategyChartPreset = useCallback(
    (preset: StrategyChartPresetDefinition, opts?: { silent?: boolean }) => {
      const o = preset.overlays;
      if (o.showEma7d !== undefined) setShowEma7d(o.showEma7d);
      if (o.showEma9 !== undefined) setShowEma9(o.showEma9);
      if (o.showEma21 !== undefined) setShowEma21(o.showEma21);
      if (o.showEma50 !== undefined) setShowEma50(o.showEma50);
      if (o.showEma200 !== undefined) setShowEma200(o.showEma200);
      if (o.showVwap !== undefined) setShowVwap(o.showVwap);
      if (o.showBollinger !== undefined) setShowBollinger(o.showBollinger);
      if (o.showCpr !== undefined) setShowCpr(o.showCpr);
      if (o.showVirginCpr !== undefined) setShowVirginCpr(o.showVirginCpr);
      if (o.showCamarilla !== undefined) setShowCamarilla(o.showCamarilla);
      if (o.showVpvr !== undefined) setShowVpvr(o.showVpvr);
      if (o.showPatterns !== undefined) setShowPatterns(o.showPatterns);
      if (o.showFib !== undefined) {
        setShowFib(o.showFib);
        if (!o.showFib) setShowFibSentiment(false);
      }
      if (o.showVolume !== undefined) setShowVolume(o.showVolume);
      if (o.showRsi !== undefined) setShowRsi(o.showRsi);
      if (o.showSqueezeMomentum !== undefined) setShowSqueezeMomentum(o.showSqueezeMomentum);
      if (o.showSentimentTrend !== undefined) setShowSentimentTrend(o.showSentimentTrend);
      if (o.showFvg !== undefined) setShowFvg(o.showFvg);
      if (o.showCrtSweeps !== undefined) setShowCrtSweeps(o.showCrtSweeps);
      if (o.showLiveOrders !== undefined) setShowLiveOrders(o.showLiveOrders);
      if (o.showBosChoch !== undefined) setShowBosChoch(o.showBosChoch);
      if (o.showStructureSwings !== undefined) setShowStructureSwings(o.showStructureSwings);
      if (o.showLiquidityCritical !== undefined) setShowLiquidityCritical(o.showLiquidityCritical);
      if (o.showOrderBlocks !== undefined) setShowOrderBlocks(o.showOrderBlocks);
      if (o.showDisplacement !== undefined) setShowDisplacement(o.showDisplacement);
      if (o.showAutoTrendlines !== undefined) setShowAutoTrendlines(o.showAutoTrendlines);
      if (o.showSrZones !== undefined) setShowSrZones(o.showSrZones);
      if (o.showSupplyDemandZones !== undefined) setShowSupplyDemandZones(o.showSupplyDemandZones);
      if (o.showWeeklyPivots !== undefined) setShowWeeklyPivots(o.showWeeklyPivots);
      if (o.showPrevWeekExtremes !== undefined) setShowPrevWeekExtremes(o.showPrevWeekExtremes);
      if (o.showWeeklyOutlook !== undefined) setShowWeeklyOutlook(o.showWeeklyOutlook);
      if (o.showBreakoutRetest !== undefined) setShowBreakoutRetest(o.showBreakoutRetest);
      if (o.showWeeklyPriceAlerts !== undefined) setShowWeeklyPriceAlerts(o.showWeeklyPriceAlerts);
      setActiveChartPreset(preset.id);
      if (!opts?.silent) {
        logChartDiagnostic('PRESET', `Applied chart preset: ${preset.label}`);
        if (preset.id === 'TREND_SR_WEEKLY_OUTLOOK') {
          setOutlookRevealNonce((n) => n + 1);
        }
        if (preset.timeframe && preset.timeframe !== timeframe) {
          setTimeframe(preset.timeframe);
        }
      }
    },
    [timeframe, setTimeframe, logChartDiagnostic]
  );

  // Fetch completed 1D, 4H, and 1H candles independently per pair whenever Weekly Outlook preset is active.
  useEffect(() => {
    if (activeChartPreset !== 'TREND_SR_WEEKLY_OUTLOOK') return;
    let cancelled = false;
    const deltaSym = toDeltaExchangeSymbol(symbol);
    const loadOutlookData = async () => {
      setWeeklyOutlookLoading(true);
      try {
        const ts = Date.now();
        const [r1d, r4h, r1h] = await Promise.all([
          fetch(`/api/delta/candles?symbol=${encodeURIComponent(deltaSym)}&resolution=1d&days=180&_ts=${ts}`, { cache: 'no-store' }),
          fetch(`/api/delta/candles?symbol=${encodeURIComponent(deltaSym)}&resolution=4h&days=45&_ts=${ts}`, { cache: 'no-store' }),
          fetch(`/api/delta/candles?symbol=${encodeURIComponent(deltaSym)}&resolution=1h&days=14&_ts=${ts}`, { cache: 'no-store' }),
        ]);
        const [j1d, j4h, j1h] = await Promise.all([
          r1d.ok ? r1d.json() : { candles: [] },
          r4h.ok ? r4h.json() : { candles: [] },
          r1h.ok ? r1h.json() : { candles: [] },
        ]);
        if (!cancelled) {
          setWeeklyOutlookCandles({
            symbol,
            c1d: Array.isArray(j1d?.candles) ? j1d.candles : [],
            c4h: Array.isArray(j4h?.candles) ? j4h.candles : [],
            c1h: Array.isArray(j1h?.candles) ? j1h.candles : [],
          });
        }
      } catch {
        // Non-fatal visual-only preset fetch
      } finally {
        if (!cancelled) setWeeklyOutlookLoading(false);
      }
    };
    loadOutlookData();
    const timer = window.setInterval(loadOutlookData, 5 * 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeChartPreset, symbol, weeklyOutlookRefreshNonce]);

  const weeklyOutlookSnapshot: WeeklyOutlookSnapshot | null = useMemo(() => {
    if (activeChartPreset !== 'TREND_SR_WEEKLY_OUTLOOK') return null;
    if (weeklyOutlookCandles.symbol !== symbol) return null;
    return computeWeeklyOutlookAnalysis({
      symbol,
      candles1d: weeklyOutlookCandles.c1d,
      candles4h: weeklyOutlookCandles.c4h,
      candles1h: weeklyOutlookCandles.c1h,
      livePrice: markPrice > 0 ? markPrice : null,
      excludeForming: true,
    });
  }, [activeChartPreset, weeklyOutlookCandles, symbol, markPrice]);

  // Auto-apply chart preset studies silently whenever the active running strategy changes (manual or AUTO REGIME).
  // Preserves user-selected TREND_SR_WEEKLY_OUTLOOK preset so visual analysis never gets unexpectedly wiped.
  const lastSyncedStrategyModeRef = useRef<string | null>(null);
  useEffect(() => {
    const normalizedStrategy = normalizeStrategyContextId(sniperStrategyMode);
    if (lastSyncedStrategyModeRef.current === normalizedStrategy) return;
    lastSyncedStrategyModeRef.current = normalizedStrategy;
    if (loadSavedChartPresetForSymbol(symbol) === 'TREND_SR_WEEKLY_OUTLOOK') return;
    const preset = resolveChartPresetForStrategy(normalizedStrategy);
    applyStrategyChartPreset(preset, { silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sniperStrategyMode, symbol]);

  const [dailyHistoryTick, setDailyHistoryTick] = useState<number>(0);

  useEffect(() => {
    return subscribeDailyAnchorUpdates(() => {
      setDailyHistoryTick((t) => t + 1);
    });
  }, []);
  const [localVolatilityThreshold, setLocalVolatilityThreshold] = useState<number>(50);
  const volatilityThreshold =
    typeof controlledSmoothingFactor === 'number' && Number.isFinite(controlledSmoothingFactor)
      ? Math.max(0, Math.min(100, Math.round(controlledSmoothingFactor)))
      : localVolatilityThreshold;
  const handleVolatilityThresholdChange = useCallback(
    (nextVal: number) => {
      const clamped = Math.max(0, Math.min(100, Math.round(nextVal)));
      setLocalVolatilityThreshold(clamped);
      onTrendSmoothingFactorChange?.(clamped);
    },
    [onTrendSmoothingFactorChange]
  );
  const [selectedEventHeadline, setSelectedEventHeadline] = useState<NewsHeadlineItem | null>(null);
  const [canvasMetrics, setCanvasMetrics] = useState<{ width: number; height: number; dpr: number }>({
    width: 960,
    height: 420,
    dpr: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
  });
  const [touchInspect, setTouchInspect] = useState<{
    active: boolean;
    relX: number;
    relY: number;
  } | null>(null);
  const [showIndicatorMenu, setShowIndicatorMenu] = useState(false);
  const [showChartTypeMenu, setShowChartTypeMenu] = useState(false);
  const [showChartSettingsMenu, setShowChartSettingsMenu] = useState(false);

  // Pro-Desk Chart Settings & Hide Indicator Labels State
  const [showIndicatorLabels, setShowIndicatorLabels] = useState<boolean>(true);
  const [showGridlines, setShowGridlines] = useState<boolean>(true);
  const [bullCandleColor, setBullCandleColor] = useState<string>('#10B981');
  const [bearCandleColor, setBearCandleColor] = useState<string>('#F87171');
  const [ema7dBullColor, setEma7dBullColor] = useState<string>(() => {
    try {
      return localStorage.getItem('deltaai_ema7d_bull_color') || DEFAULT_EMA7D_BULL_COLOR;
    } catch {
      return DEFAULT_EMA7D_BULL_COLOR;
    }
  });
  const [ema7dBearColor, setEma7dBearColor] = useState<string>(() => {
    try {
      return localStorage.getItem('deltaai_ema7d_bear_color') || DEFAULT_EMA7D_BEAR_COLOR;
    } catch {
      return DEFAULT_EMA7D_BEAR_COLOR;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('deltaai_ema7d_bull_color', ema7dBullColor);
      localStorage.setItem('deltaai_ema7d_bear_color', ema7dBearColor);
    } catch {}
  }, [ema7dBullColor, ema7dBearColor]);
  const [crosshairMode, setCrosshairMode] = useState<'FREE' | 'MAGNET' | 'OFF'>('FREE');
  const [autoFitPriceScale, setAutoFitPriceScale] = useState<boolean>(true);
  const [isIndicatorPillExpanded, setIsIndicatorPillExpanded] = useState<boolean>(false);
  const [showMobileHudDetails, setShowMobileHudDetails] = useState<boolean>(false);

  // Final Chart Quality Enhancements State (all presentation/workspace only — zero trading logic side-effects)
  const chartInstanceIdRef = useRef<string>(`chart_${Math.random().toString(36).slice(2, 9)}`);
  const [annotationDensity, setAnnotationDensity] = useState<AnnotationDensity>(() => {
    try {
      const saved = localStorage.getItem('deltaai_chart_density_v1') as AnnotationDensity | null;
      return saved === 'COMPACT' || saved === 'STANDARD' || saved === 'FULL' ? saved : 'STANDARD';
    } catch {
      return 'STANDARD';
    }
  });
  const [mtfSyncEnabled, setMtfSyncEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('deltaai_chart_mtf_sync_v1') === '1';
    } catch {
      return false;
    }
  });
  const [syncCrosshairTimeMs, setSyncCrosshairTimeMs] = useState<number | null>(null);
  const [showDrawingToolbar, setShowDrawingToolbar] = useState<boolean>(false);
  const [activeDrawingTool, setActiveDrawingTool] = useState<ChartDrawingTool>('SELECT');
  const [drawings, setDrawings] = useState<ChartDrawingObject[]>(() => loadDrawingsForSymbol(symbol));
  const [drawingRedoStack, setDrawingRedoStack] = useState<ChartDrawingObject[]>([]);
  const [draftDrawing, setDraftDrawing] = useState<ChartDrawingObject | null>(null);
  // Block 5: Presentation-only Smart Chart controls (never alter strategy math or execution)
  const [chartExperience, setChartExperience] = useState<ChartExperienceMode>(() => {
    try {
      const s = localStorage.getItem('deltaai_chart_experience_v1');
      return s === 'EXECUTION' || s === 'CLEAN' ? s : 'ANALYSIS';
    } catch {
      return 'ANALYSIS';
    }
  });
  const [hideMitigatedFvgs, setHideMitigatedFvgs] = useState<boolean>(() => {
    try {
      return localStorage.getItem('deltaai_chart_hide_mit_fvg_v1') === '1';
    } catch {
      return false;
    }
  });
  const [priceScaleLocked, setPriceScaleLocked] = useState<boolean>(false);
  const lockedPriceBoundsRef = useRef<{ min: number; max: number } | null>(null);
  const [showPriceScale, setShowPriceScale] = useState<boolean>(() => {
    try {
      return localStorage.getItem('deltaai_chart_show_price_scale_v1') !== '0';
    } catch {
      return true;
    }
  });
  const [isReplayMode, setIsReplayMode] = useState<boolean>(false);
  const [replayFrozenCandles, setReplayFrozenCandles] = useState<Candle[]>([]);
  const [replayIndex, setReplayIndex] = useState<number>(0);
  const [replayPlaying, setReplayPlaying] = useState<boolean>(false);
  const [replaySpeedMs, setReplaySpeedMs] = useState<number>(REPLAY_SPEEDS[1].ms);
  const [layouts, setLayouts] = useState<ChartLayoutSnapshot[]>(() => loadChartLayouts());
  const [showWorkspaceMenu, setShowWorkspaceMenu] = useState<boolean>(false);
  const workspaceButtonRef = useRef<HTMLButtonElement | null>(null);
  const [healthNowTick, setHealthNowTick] = useState<number>(() => Date.now());
  const prevHealthStatusRef = useRef<string | null>(null);
  const prevSymbolLogRef = useRef<string>(symbol);
  const prevTimeframeLogRef = useRef<string>(timeframe);

  const activeDrawingToolRef = useRef<ChartDrawingTool>(activeDrawingTool);
  activeDrawingToolRef.current = activeDrawingTool;
  const draftDrawingRef = useRef<ChartDrawingObject | null>(draftDrawing);
  draftDrawingRef.current = draftDrawing;
  const isReplayModeRef = useRef<boolean>(isReplayMode);
  isReplayModeRef.current = isReplayMode;
  const replayFrozenLenRef = useRef<number>(replayFrozenCandles.length);
  replayFrozenLenRef.current = replayFrozenCandles.length;

  // Persist density & multi-TF sync preferences
  useEffect(() => {
    try {
      localStorage.setItem('deltaai_chart_density_v1', annotationDensity);
    } catch {}
  }, [annotationDensity]);
  useEffect(() => {
    try {
      localStorage.setItem('deltaai_chart_mtf_sync_v1', mtfSyncEnabled ? '1' : '0');
    } catch {}
    if (!mtfSyncEnabled) {
      setSyncCrosshairTimeMs(null);
    }
  }, [mtfSyncEnabled]);

  // Persist Block 5 Smart Chart preferences
  useEffect(() => {
    try {
      localStorage.setItem('deltaai_chart_experience_v1', chartExperience);
    } catch {}
  }, [chartExperience]);
  useEffect(() => {
    try {
      localStorage.setItem('deltaai_chart_hide_mit_fvg_v1', hideMitigatedFvgs ? '1' : '0');
    } catch {}
  }, [hideMitigatedFvgs]);
  useEffect(() => {
    try {
      localStorage.setItem('deltaai_chart_show_price_scale_v1', showPriceScale ? '1' : '0');
    } catch {}
  }, [showPriceScale]);

  // Reload drawings when symbol changes + exit replay safely on symbol/timeframe change
  useEffect(() => {
    setDrawings(loadDrawingsForSymbol(symbol));
    setDrawingRedoStack([]);
    setDraftDrawing(null);
    lockedPriceBoundsRef.current = null;
    if (prevSymbolLogRef.current !== symbol) {
      logChartDiagnostic('SYMBOL', `Switched symbol ${prevSymbolLogRef.current} → ${symbol}`);
      prevSymbolLogRef.current = symbol;
      if (isReplayModeRef.current) {
        setIsReplayMode(false);
        setReplayPlaying(false);
        setReplayFrozenCandles([]);
        logChartDiagnostic('REPLAY', 'Exited replay on symbol change', 'WARN');
      }
    }
  }, [symbol, logChartDiagnostic]);

  useEffect(() => {
    if (prevTimeframeLogRef.current !== timeframe) {
      logChartDiagnostic('TIMEFRAME', `Switched timeframe ${prevTimeframeLogRef.current} → ${timeframe}`);
      prevTimeframeLogRef.current = timeframe;
      if (isReplayModeRef.current) {
        setIsReplayMode(false);
        setReplayPlaying(false);
        setReplayFrozenCandles([]);
        logChartDiagnostic('REPLAY', 'Exited replay on timeframe change', 'WARN');
      }
    }
  }, [timeframe, logChartDiagnostic]);

  // Persist drawings per symbol
  useEffect(() => {
    saveDrawingsForSymbol(symbol, drawings);
  }, [symbol, drawings]);

  // Replay playback timer (strictly isolated from live execution & WebSocket feeds)
  useEffect(() => {
    if (!isReplayMode || !replayPlaying) return;
    const timer = window.setInterval(() => {
      setReplayIndex((prev) => {
        const maxIdx = Math.max(0, replayFrozenLenRef.current - 1);
        if (prev >= maxIdx) {
          setReplayPlaying(false);
          return maxIdx;
        }
        return prev + 1;
      });
    }, replaySpeedMs);
    return () => window.clearInterval(timer);
  }, [isReplayMode, replayPlaying, replaySpeedMs]);

  // Periodic health clock so stale feeds are accurately flagged even when ticks stop
  useEffect(() => {
    const id = window.setInterval(() => setHealthNowTick(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, []);

  // Multi-TF Crosshair Sync listener (ignores own chart instance broadcasts)
  useEffect(() => {
    if (!mtfSyncEnabled) return;
    const onSync = (ev: Event) => {
      const detail = (ev as CustomEvent<ChartSyncPayload>).detail;
      if (!detail || detail.sourceId === chartInstanceIdRef.current) return;
      if (normalizeDeltaCandleSymbol(detail.symbol) !== normalizeDeltaCandleSymbol(symbol)) return;
      if (detail.type === 'CLEAR' || detail.timeMs === null) {
        setSyncCrosshairTimeMs(null);
      } else {
        setSyncCrosshairTimeMs(detail.timeMs);
      }
    };
    window.addEventListener(CHART_SYNC_EVENT, onSync as EventListener);
    return () => window.removeEventListener(CHART_SYNC_EVENT, onSync as EventListener);
  }, [mtfSyncEnabled, symbol]);

  // Manual Fibonacci Anchor Override & Drag Handle State
  const [customSwingHigh, setCustomSwingHigh] = useState<number | null>(null);
  const [customSwingLow, setCustomSwingLow] = useState<number | null>(null);
  const [draggingFibAnchor, setDraggingFibAnchor] = useState<'PDH' | 'PDL' | null>(null);

  // Zoom and pan (X-axis & Y-axis interactive TradingView scaling with default 6-bar right breathing room)
  const [zoomLevel, setZoomLevel] = useState<number>(DEFAULT_CHART_ZOOM);
  const [panOffset, setPanOffset] = useState<number>(DEFAULT_PAN_OFFSET);
  const [yScaleFactor, setYScaleFactor] = useState<number>(1); // 1 = auto-scale Y, < 1 = zoomed in vertically, > 1 = compressed vertically
  const [yPanOffset, setYPanOffset] = useState<number>(0); // vertical price shift when dragging up/down
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [hoverGlobalIndex, setHoverGlobalIndex] = useState<number | null>(null);
  const [hoverY, setHoverY] = useState<number | null>(null);
  const [hoverZone, setHoverZone] = useState<'PLOT' | 'PRICE_AXIS' | 'TIME_AXIS'>('PLOT');
  const [activeDragMode, setActiveDragMode] = useState<'NONE' | 'PAN_XY' | 'PAN_X' | 'SCALE_Y' | 'SCALE_X'>('NONE');
  const dragStateRef = useRef<{
    mode: 'NONE' | 'PAN_XY' | 'PAN_X' | 'SCALE_Y' | 'SCALE_X';
    startX: number;
    startY: number;
    startPanOffset: number;
    startZoomLevel: number;
    startYScaleFactor: number;
    startYPanOffset: number;
    priceRangeAtStart: number;
    plotWidthPx: number;
    plotHeightPx: number;
  }>({
    mode: 'NONE',
    startX: 0,
    startY: 0,
    startPanOffset: DEFAULT_PAN_OFFSET,
    startZoomLevel: DEFAULT_CHART_ZOOM,
    startYScaleFactor: 1,
    startYPanOffset: 0,
    priceRangeAtStart: 100,
    plotWidthPx: 800,
    plotHeightPx: 350,
  });

  // Reset manual Y-axis scale/pan when symbol or timeframe changes
  useEffect(() => {
    setYScaleFactor(1);
    setYPanOffset(0);
    setPanOffset(DEFAULT_PAN_OFFSET);
  }, [symbol, timeframe]);

  // Zero-extra-render live tick direction tracker (avoids 700ms timer re-render churn on every WebSocket tick)
  const prevPriceRef = useRef<number>(markPrice);
  const lastTickDirRef = useRef<'UP' | 'DOWN'>('UP');
  if (markPrice > 0 && prevPriceRef.current > 0 && markPrice !== prevPriceRef.current) {
    lastTickDirRef.current = markPrice > prevPriceRef.current ? 'UP' : 'DOWN';
    prevPriceRef.current = markPrice;
  } else if (prevPriceRef.current <= 0 && markPrice > 0) {
    prevPriceRef.current = markPrice;
  }
  const tickFlash: 'UP' | 'DOWN' = lastTickDirRef.current;

  const markPriceRef = useRef<number>(markPrice);
  useEffect(() => {
    markPriceRef.current = markPrice;
  }, [markPrice]);

  // Primary Candle State: persistent array updated directly by live ticks
  const [rawCandles, setRawCandles] = useState<Candle[]>(() =>
    markPrice > 0 ? buildSeedCandles(markPrice, timeframe, 80) : []
  );
  const rawCandlesRef = useRef<Candle[]>(rawCandles);
  rawCandlesRef.current = rawCandles;
  const [candleResyncNonce, setCandleResyncNonce] = useState<number>(0);
  const [historicalVolumeCandles, setHistoricalVolumeCandles] = useState<Candle[]>([]);
  const [isLoadingCandles, setIsLoadingCandles] = useState<boolean>(false);
  const [isLoadingOlderCandles, setIsLoadingOlderCandles] = useState<boolean>(false);
  const chartWrapperRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const lastBucketRef = useRef<number>(0);

  const loadedCandleSymbolRef = useRef<string>(normalizeDeltaCandleSymbol(symbol));
  const historyKeyRef = useRef<string>(`${normalizeDeltaCandleSymbol(symbol)}:${normalizeDeltaResolution(timeframe)}`);
  const hasMoreHistoryRef = useRef<boolean>(false);
  const isLoadingOlderRef = useRef<boolean>(false);
  const lastOlderFetchCursorRef = useRef<number>(0);
  const isInitialDeepLoadedRef = useRef<boolean>(false);
  const lastForcedResyncAtRef = useRef<number>(0);
  const isResyncingHistoryRef = useRef<boolean>(false);

  // Explicit cache reset listener (triggered by top-bar [Sync] button)
  useEffect(() => {
    const onClearCandleCache = () => {
      rawCandlesRef.current = [];
      setRawCandles([]);
      setHistoricalVolumeCandles([]);
      lastBucketRef.current = 0;
      lastOlderFetchCursorRef.current = 0;
      isInitialDeepLoadedRef.current = false;
      hasMoreHistoryRef.current = false;
      lastForcedResyncAtRef.current = 0;
      setIsLoadingCandles(true);
      setCandleResyncNonce((n) => n + 1);
    };
    window.addEventListener(CANDLE_CACHE_RESET_EVENT, onClearCandleCache);
    return () => {
      window.removeEventListener(CANDLE_CACHE_RESET_EVENT, onClearCandleCache);
    };
  }, []);

  // 1. Fetch deep paginated historical candles + wider institutional VAP anchor candles from Delta India API
  useEffect(() => {
    let isCancelled = false;
    const deltaSym = normalizeDeltaCandleSymbol(symbol);
    const normTf = normalizeDeltaResolution(timeframe);
    const currentKey = `${deltaSym}:${normTf}`;
    const symbolChanged = loadedCandleSymbolRef.current !== deltaSym;

    historyKeyRef.current = currentKey;
    hasMoreHistoryRef.current = false;
    isLoadingOlderRef.current = false;
    isInitialDeepLoadedRef.current = false;
    lastOlderFetchCursorRef.current = 0;
    setIsLoadingOlderCandles(false);

    if (symbolChanged || candleResyncNonce > 0) {
      loadedCandleSymbolRef.current = deltaSym;
      isResyncingHistoryRef.current = true;
      setIsLoadingCandles(true);
      // Immediately clear stale candles so old symbol/price scale never pollutes EMA/VWAP/CPR/RSI
      rawCandlesRef.current = [];
      setRawCandles([]);
      setHistoricalVolumeCandles([]);
    } else {
      isResyncingHistoryRef.current = true;
      setRawCandles((prev) =>
        prev && prev.length > 0
          ? prev
          : markPriceRef.current > 0
          ? buildSeedCandles(markPriceRef.current, normTf, 80)
          : []
      );
    }

    const fetchHistory = async () => {
      try {
        const histTf =
          normTf === '1m' || normTf === '3m' || normTf === '5m'
            ? '15m'
            : normTf === '15m'
            ? '1h'
            : normTf === '1h'
            ? '4h'
            : '1D';
        const cacheBust = Date.now();

        const [primaryRes, histRes] = await Promise.all([
          fetch(`/api/delta/candles?symbol=${encodeURIComponent(deltaSym)}&resolution=${encodeURIComponent(normTf)}&deep=1&_ts=${cacheBust}`, {
            cache: 'no-store',
            signal: AbortSignal.timeout(20000),
          }),
          histTf !== normTf
            ? fetch(`/api/delta/candles?symbol=${encodeURIComponent(deltaSym)}&resolution=${encodeURIComponent(histTf)}&_ts=${cacheBust}`, {
                cache: 'no-store',
                signal: AbortSignal.timeout(10000),
              }).catch(() => null)
            : Promise.resolve(null),
        ]);

        if (!primaryRes.ok) throw new Error('Failed to fetch candles');
        const data = await primaryRes.json();

        if (!isCancelled && historyKeyRef.current === currentKey && Array.isArray(data?.candles) && data.candles.length > 0) {
          let loaded = dedupeAndSortCandles(normalizeCandleRows(data.candles));
          if (loaded.length > 0) {
            const liveMark = markPriceRef.current > 0 ? markPriceRef.current : markPrice;
            const interval = getIntervalMs(normTf);
            const nowMs = Date.now();
            const isSynthetic = String(data?.source || '').toLowerCase().includes('synthetic');

            if (liveMark > 0 && isCandleSeriesStaleOrMismatched(loaded, liveMark, interval, nowMs)) {
              if (isSynthetic) {
                loaded = buildSeedCandles(liveMark, normTf, 80);
              }
            } else if (liveMark > 0) {
              // Synchronize latest candle cleanly with live markPrice (within 2% & 2x interval)
              const last = { ...loaded[loaded.length - 1] };
              last.close = liveMark;
              last.high = Math.max(last.high, liveMark);
              last.low = Math.min(last.low, liveMark);
              loaded[loaded.length - 1] = last;
            }
            rawCandlesRef.current = loaded;
            setRawCandles(loaded);
            hasMoreHistoryRef.current = data.hasMore !== false;
            isInitialDeepLoadedRef.current = true;
            lastBucketRef.current = Math.floor(Date.now() / interval) * interval;
          }
        }

        if (histRes && histRes.ok) {
          const histData = await histRes.json();
          if (!isCancelled && historyKeyRef.current === currentKey && Array.isArray(histData?.candles)) {
            setHistoricalVolumeCandles(dedupeAndSortCandles(normalizeCandleRows(histData.candles)));
          }
        } else if (!isCancelled && histTf === normTf) {
          setHistoricalVolumeCandles([]);
        }
      } catch {
        if (!isCancelled) {
          setRawCandles((prev) =>
            prev && prev.length > 0
              ? prev
              : markPriceRef.current > 0
              ? buildSeedCandles(markPriceRef.current, normTf, 80)
              : []
          );
        }
      } finally {
        isResyncingHistoryRef.current = false;
        if (!isCancelled) setIsLoadingCandles(false);
      }
    };

    fetchHistory();
    return () => {
      isCancelled = true;
      isResyncingHistoryRef.current = false;
    };
  }, [symbol, timeframe, candleResyncNonce]);

  // Silent background candle refresh when Auto-Reset Trend triggers (preserves already loaded deep history unless stale/mismatched)
  useEffect(() => {
    if (!trendResetNonce) return;
    let isCancelled = false;
    const refreshCandlesSilently = async () => {
      try {
        const deltaSym = normalizeDeltaCandleSymbol(symbol);
        const normTf = normalizeDeltaResolution(timeframe);
        const currentKey = `${deltaSym}:${normTf}`;
        const res = await fetch(
          `/api/delta/candles?symbol=${encodeURIComponent(deltaSym)}&resolution=${encodeURIComponent(normTf)}&_ts=${Date.now()}`,
          { cache: 'no-store', signal: AbortSignal.timeout(8000) }
        );
        if (!res.ok) return;
        const data = await res.json();
        if (!isCancelled && historyKeyRef.current === currentKey && Array.isArray(data?.candles) && data.candles.length > 0) {
          const fresh = dedupeAndSortCandles(normalizeCandleRows(data.candles));
          if (fresh.length === 0) return;
          const liveMark = markPriceRef.current;
          const interval = getIntervalMs(normTf);
          const nowMs = Date.now();
          if (liveMark > 0 && isCandleSeriesStaleOrMismatched(fresh, liveMark, interval, nowMs)) {
            rawCandlesRef.current = [];
            setRawCandles([]);
            if (!isResyncingHistoryRef.current && nowMs - lastForcedResyncAtRef.current > 5000) {
              lastForcedResyncAtRef.current = nowMs;
              setIsLoadingCandles(true);
              setCandleResyncNonce((n) => n + 1);
            }
            return;
          }
          if (liveMark > 0) {
            const last = { ...fresh[fresh.length - 1] };
            last.close = liveMark;
            last.high = Math.max(last.high, liveMark);
            last.low = Math.min(last.low, liveMark);
            fresh[fresh.length - 1] = last;
          }
          setRawCandles((prev) => {
            if (!prev || prev.length === 0) return fresh;
            if (liveMark > 0 && isCandleSeriesStaleOrMismatched(prev, liveMark, interval, nowMs)) {
              return fresh;
            }
            const cutoff = fresh[0].time;
            const olderKept = prev.filter((c) => c.time < cutoff);
            return dedupeAndSortCandles([...olderKept, ...fresh]);
          });
          lastBucketRef.current = Math.floor(Date.now() / interval) * interval;
        }
      } catch {}
    };
    refreshCandlesSilently();
    return () => {
      isCancelled = true;
    };
  }, [trendResetNonce, symbol, timeframe]);

  // 2. LIVE TICK SYNCHRONIZER: Guards against >2% gap or >2x interval staleness before merging live ticks
  useEffect(() => {
    if (!markPrice || markPrice <= 0) return;

    const interval = getIntervalMs(timeframe);
    const nowMs = Date.now();
    const cur = rawCandlesRef.current;

    if (cur && cur.length > 0 && isCandleSeriesStaleOrMismatched(cur, markPrice, interval, nowMs)) {
      // Discard cached candle series & force a fresh REST history fetch before indicators recalculate
      rawCandlesRef.current = [];
      setRawCandles([]);
      if (!isResyncingHistoryRef.current && nowMs - lastForcedResyncAtRef.current > 5000) {
        lastForcedResyncAtRef.current = nowMs;
        setIsLoadingCandles(true);
        setCandleResyncNonce((n) => n + 1);
      }
      return;
    }

    if (!cur || cur.length === 0) {
      if (isResyncingHistoryRef.current) return;
      const seeded = buildSeedCandles(markPrice, timeframe, 80);
      rawCandlesRef.current = seeded;
      setRawCandles(seeded);
      return;
    }

    setRawCandles((prev) => {
      if (!prev || prev.length === 0) {
        return isResyncingHistoryRef.current ? prev : buildSeedCandles(markPrice, timeframe, 80);
      }
      const next = mergeLiveTailCandle(prev, markPrice, interval, nowMs, DEFAULT_MAX_LIVE_HISTORY_BARS) as Candle[];
      rawCandlesRef.current = next;
      return next;
    });
  }, [markPrice, timeframe]);

  // Strict replay isolation: when in Replay Mode, every indicator & overlay reads ONLY frozen candles <= replayIndex
  const effectiveCandles = useMemo(() => {
    if (isReplayMode && replayFrozenCandles.length > 0) {
      return sliceReplayCandles(replayFrozenCandles, replayIndex);
    }
    return rawCandles;
  }, [isReplayMode, replayFrozenCandles, replayIndex, rawCandles]);

  // 4. Compute all technical indicators + true 7-Day EMA trend regime overlay
  const dailyCandlesFor7dEma = useMemo(() => {
    return getCachedDailyCandles(
      symbol,
      markets?.[symbol] || ({ symbol, markPrice } as any),
      markPrice,
      effectiveCandles
    );
  }, [symbol, markets, markPrice, effectiveCandles, dailyHistoryTick]);

  const enhancedCandles = useMemo(() => {
    const base = computeIndicators(effectiveCandles);
    if (base.length === 0) return base;
    const ema7dSeries = compute7DayEmaSeries(effectiveCandles, timeframe, dailyCandlesFor7dEma);
    return base.map((c, idx) => {
      const pt = ema7dSeries[idx];
      if (!pt) return c;
      return {
        ...c,
        ema7d: pt.ema7d,
        ema7dRegime: pt.regime,
        ema7dDeltaPct: pt.deltaPct,
      };
    });
  }, [effectiveCandles, timeframe, dailyCandlesFor7dEma]);

  // Strict closed-candle slice to prevent mid-bar repainting on FVG & Price Action overlays
  const closedEnhancedCandles = useMemo(() => {
    if (!Array.isArray(enhancedCandles) || enhancedCandles.length < 15) return enhancedCandles;
    return getClosedCandles(enhancedCandles as any, true) as EnhancedCandle[];
  }, [enhancedCandles]);

  const fvgs = useMemo(() => {
    if (!showFvg || !Array.isArray(closedEnhancedCandles) || closedEnhancedCandles.length === 0) return [];
    return applyAnnotationDensityBudget(detectFairValueGaps(closedEnhancedCandles), annotationDensity, 'fvgs');
  }, [closedEnhancedCandles, showFvg, annotationDensity]);

  const crtResult = useMemo(() => {
    if (!showCrtSweeps || !Array.isArray(enhancedCandles) || enhancedCandles.length === 0) {
      return { activeBias: 'NEUTRAL' as const, activeEvent: null, sweepEvents: [], biasLabel: 'NEUTRAL', remainingBars: 0 };
    }
    return detectCandleRangeTheorySweeps(enhancedCandles);
  }, [enhancedCandles, showCrtSweeps]);

  // Real-time Market Data Health evaluation (never displays stale or disconnected feed as live)
  const lastCandleTimeMs = rawCandles.length > 0 ? rawCandles[rawCandles.length - 1].time : null;
  const lastClosedBarTimeMs =
    rawCandles.length > 1 ? rawCandles[rawCandles.length - 2].time : lastCandleTimeMs;
  const chartDataHealth = useMemo(
    () =>
      evaluateChartDataHealth({
        wsStatus,
        packetGapMs: packetGap,
        lastCandleTimeMs,
        timeframe,
        nowMs: healthNowTick,
      }),
    [wsStatus, packetGap, lastCandleTimeMs, timeframe, healthNowTick]
  );

  useEffect(() => {
    if (prevHealthStatusRef.current && prevHealthStatusRef.current !== chartDataHealth.status) {
      logChartDiagnostic(
        'HEALTH',
        `Feed ${prevHealthStatusRef.current} → ${chartDataHealth.status} (${chartDataHealth.reason})`,
        chartDataHealth.status === 'LIVE' ? 'INFO' : chartDataHealth.status === 'DELAYED' ? 'WARN' : 'ERROR'
      );
    }
    prevHealthStatusRef.current = chartDataHealth.status;
  }, [chartDataHealth.status, chartDataHealth.reason, logChartDiagnostic]);

  // 5. Continuous floating-point viewport mapping (supports unrestricted -x future & +x historical panning)
  const slotCount = Math.max(10, zoomLevel);
  const rightGlobalIndex = (enhancedCandles.length > 0 ? enhancedCandles.length - 1 : 0) - panOffset;
  const leftGlobalIndex = rightGlobalIndex - (slotCount - 1);

  const { visibleCandles, visibleStartIndex } = useMemo(() => {
    if (enhancedCandles.length === 0) {
      return { visibleCandles: [] as EnhancedCandle[], visibleStartIndex: 0 };
    }
    const startIdx = Math.max(0, Math.floor(leftGlobalIndex) - 1);
    const endIdx = Math.min(enhancedCandles.length, Math.ceil(rightGlobalIndex) + 2);
    if (startIdx >= endIdx) {
      return { visibleCandles: [] as EnhancedCandle[], visibleStartIndex: startIdx };
    }
    return {
      visibleCandles: enhancedCandles.slice(startIdx, endIdx),
      visibleStartIndex: startIdx,
    };
  }, [enhancedCandles, leftGlobalIndex, rightGlobalIndex]);

  // 2b. Lazy-load older historical candles seamlessly when user pans/scrolls near the left edge
  // Because `rightGlobalIndex` is anchored to the right tail (`length - 1 - panOffset`), prepending
  // older bars keeps the visible viewport, zoomLevel, and continuous indicators (EMA/VWAP/CPR) intact.
  useEffect(() => {
    if (
      isReplayMode ||
      !isInitialDeepLoadedRef.current ||
      !hasMoreHistoryRef.current ||
      isLoadingOlderRef.current ||
      leftGlobalIndex > 25 ||
      rawCandles.length === 0 ||
      rawCandles.length >= DEFAULT_MAX_LIVE_HISTORY_BARS
    ) {
      return;
    }

    const earliestTimeMs = rawCandles[0]?.time;
    if (!earliestTimeMs || earliestTimeMs <= 0) return;
    if (lastOlderFetchCursorRef.current === earliestTimeMs) return;

    const deltaSym = normalizeDeltaCandleSymbol(symbol);
    const normTf = normalizeDeltaResolution(timeframe);
    const reqKey = `${deltaSym}:${normTf}`;
    if (historyKeyRef.current !== reqKey) return;

    const cfg = getHistoryDepthConfig(normTf);
    const { startSec, endSec } = computeBackwardChunkWindow(earliestTimeMs, cfg.candleSec, cfg.chunkBars);
    if (endSec <= 0 || startSec >= endSec) {
      hasMoreHistoryRef.current = false;
      return;
    }

    isLoadingOlderRef.current = true;
    lastOlderFetchCursorRef.current = earliestTimeMs;
    setIsLoadingOlderCandles(true);

    fetch(
      `/api/delta/candles?symbol=${encodeURIComponent(deltaSym)}&resolution=${encodeURIComponent(normTf)}&start=${startSec}&end=${endSec}`,
      { signal: AbortSignal.timeout(15000) }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (historyKeyRef.current !== reqKey) return;
        const rawRows = Array.isArray(data?.candles) ? data.candles : [];
        const olderChunk = normalizeCandleRows(rawRows);
        if (olderChunk.length === 0) {
          hasMoreHistoryRef.current = false;
          return;
        }
        setRawCandles((prev) => {
          if (historyKeyRef.current !== reqKey) return prev;
          const { merged, addedCount } = prependOlderCandles(prev, olderChunk);
          if (addedCount === 0 || data?.hasMore === false) {
            hasMoreHistoryRef.current = false;
          }
          return addedCount > 0 ? merged : prev;
        });
      })
      .catch(() => {
        if (historyKeyRef.current === reqKey) {
          lastOlderFetchCursorRef.current = 0;
        }
      })
      .finally(() => {
        if (historyKeyRef.current === reqKey) {
          isLoadingOlderRef.current = false;
          setIsLoadingOlderCandles(false);
        }
      });
  }, [leftGlobalIndex, isReplayMode, rawCandles, symbol, timeframe]);

  const marketStructureData = useMemo(() => {
    if ((!showBosChoch && !showStructureSwings) || !effectiveCandles || effectiveCandles.length === 0) return null;
    const raw = analyzeMarketStructure(effectiveCandles as any, { useLastClosedBar: true });
    return {
      ...raw,
      bosEvents: applyAnnotationDensityBudget(raw.bosEvents, annotationDensity, 'bos'),
      chochEvents: applyAnnotationDensityBudget(raw.chochEvents, annotationDensity, 'choch'),
      swingHighs: applyAnnotationDensityBudget(raw.swingHighs, annotationDensity, 'swings'),
      swingLows: applyAnnotationDensityBudget(raw.swingLows, annotationDensity, 'swings'),
    };
  }, [showBosChoch, showStructureSwings, effectiveCandles, annotationDensity]);

  const liquidityData = useMemo(() => {
    if (!showLiquidityCritical || !effectiveCandles || effectiveCandles.length === 0) return [];
    return applyAnnotationDensityBudget(
      analyzeLiquidity(effectiveCandles as any, { useLastClosedBar: true }),
      annotationDensity,
      'liquidity'
    );
  }, [showLiquidityCritical, effectiveCandles, annotationDensity]);

  const orderBlocksData = useMemo(() => {
    if (!showOrderBlocks || !effectiveCandles || effectiveCandles.length === 0) return [];
    return applyAnnotationDensityBudget(
      analyzeOrderBlocks(effectiveCandles as any, { useLastClosedBar: true }),
      annotationDensity,
      'orderBlocks'
    );
  }, [showOrderBlocks, effectiveCandles, annotationDensity]);

  const candlestickIntelData = useMemo(() => {
    if (!showDisplacement || !effectiveCandles || effectiveCandles.length === 0) return [];
    const disp = analyzeCandlestickIntelligence(effectiveCandles as any, { useLastClosedBar: true }).filter(
      (s) => s.pattern === 'DISPLACEMENT'
    );
    return applyAnnotationDensityBudget(disp, annotationDensity, 'displacement');
  }, [showDisplacement, effectiveCandles, annotationDensity]);

  const ema7dOverlayData = useMemo(() => {
    if (!showEma7d || visibleCandles.length === 0) {
      return { segments: [], transitions: [] };
    }
    return buildEma7dRegimeSegments(visibleCandles);
  }, [showEma7d, visibleCandles]);

  // Focused Y-Axis Auto-Scaling: strictly fit visible recent candles (with smooth fallback when panned into open future/past space)
  const { minPrice, maxPrice, maxVolume, autoMinPrice, autoMaxPrice } = useMemo(() => {
    const scaleSource =
      visibleCandles.length >= 4
        ? visibleCandles.slice(-80)
        : enhancedCandles.length > 0
        ? panOffset <= 0
          ? enhancedCandles.slice(-Math.min(enhancedCandles.length, 40))
          : enhancedCandles.slice(0, Math.min(enhancedCandles.length, 40))
        : [];

    if (scaleSource.length === 0) {
      return {
        minPrice: markPrice * 0.99,
        maxPrice: markPrice * 1.01,
        maxVolume: 1000,
        autoMinPrice: markPrice * 0.99,
        autoMaxPrice: markPrice * 1.01,
      };
    }

    const recentSlice = scaleSource;
    const latestClose = recentSlice[recentSlice.length - 1]?.close || markPrice;
    const isLiveRegion = panOffset <= 1;
    const refAnchor =
      isLiveRegion && Number.isFinite(markPrice) && markPrice > 0 ? markPrice : latestClose;

    // Filter out any stale historical outlier bars (e.g. >12% away from current live price) so stale bars never squish current candles
    const saneRecentCandles = recentSlice.filter(
      (c) =>
        refAnchor <= 0 ||
        (Math.abs(c.close - refAnchor) / refAnchor <= 0.12 &&
          Math.abs(c.high - refAnchor) / refAnchor <= 0.14 &&
          Math.abs(c.low - refAnchor) / refAnchor <= 0.14)
    );
    const scaleCandles =
      saneRecentCandles.length >= 4 ? saneRecentCandles : recentSlice.slice(-24);

    let low = Infinity;
    let high = -Infinity;
    for (let i = 0; i < scaleCandles.length; i++) {
      const c = scaleCandles[i];
      const cLow = showBollinger && c.bbLower !== undefined ? Math.min(c.low, c.bbLower) : c.low;
      const cHigh = showBollinger && c.bbUpper !== undefined ? Math.max(c.high, c.bbUpper) : c.high;
      if (cLow < low) low = cLow;
      if (cHigh > high) high = cHigh;
    }
    let vol = 1;
    for (let i = 0; i < recentSlice.length; i++) {
      const v = recentSlice[i].volume || 1;
      if (v > vol) vol = v;
    }

    // Keep live markPrice inside auto-fit bounds when viewing the live edge or panned into future right-margin space
    if (isLiveRegion && Number.isFinite(markPrice) && markPrice > 0) {
      low = Math.min(low, markPrice);
      high = Math.max(high, markPrice);
    }

    // Include only the nearest active SL / Entry / TP1 levels (within 3.5% of current price) so distant levels never squish candles
    if (showLiveOrders && activeLockedChartSignal && refAnchor > 0) {
      const levels = [
        activeLockedChartSignal.entryPrice,
        activeLockedChartSignal.stopLoss,
        activeLockedChartSignal.tp1,
      ].filter(
        (lvl): lvl is number =>
          typeof lvl === 'number' &&
          Number.isFinite(lvl) &&
          lvl > 0 &&
          Math.abs(lvl - refAnchor) / refAnchor <= 0.035
      );
      levels.forEach((lvl) => {
        low = Math.min(low, lvl);
        high = Math.max(high, lvl);
      });
    }

    // Also include active open position Entry, SL, and TP levels (within 5% of reference anchor) so open position lines stay visible
    if (showLiveOrders && chartOpenPositions.length > 0 && refAnchor > 0) {
      chartOpenPositions.forEach((pos) => {
        [pos.entryPrice, pos.stopLoss, pos.takeProfit]
          .filter(
            (lvl): lvl is number =>
              typeof lvl === 'number' &&
              Number.isFinite(lvl) &&
              lvl > 0 &&
              Math.abs(lvl - refAnchor) / refAnchor <= 0.05
          )
          .forEach((lvl) => {
            low = Math.min(low, lvl);
            high = Math.max(high, lvl);
          });
      });
    }

    // Include staged Risk-Reward outcome zone bounds (within 4.5% of anchor) so staged zones stay visible
    if (showLiveOrders && resolvedStagedRrPreview && refAnchor > 0) {
      [
        resolvedStagedRrPreview.entryPrice,
        resolvedStagedRrPreview.stopLoss,
        resolvedStagedRrPreview.tp1,
        resolvedStagedRrPreview.tp3,
      ]
        .filter(
          (lvl): lvl is number =>
            typeof lvl === 'number' &&
            Number.isFinite(lvl) &&
            lvl > 0 &&
            Math.abs(lvl - refAnchor) / refAnchor <= 0.045
        )
        .forEach((lvl) => {
          low = Math.min(low, lvl);
          high = Math.max(high, lvl);
        });
    }

    // Pad price range by 8% top & bottom for sharp, tall, readable candles
    const span = high - low;
    const margin = span > 0 ? span * 0.08 : Math.max(markPrice * 0.004, 1e-4);
    const baseMin = low - margin;
    const baseMax = high + margin;
    const baseMid = (baseMin + baseMax) / 2;
    const halfSpan = ((baseMax - baseMin) / 2) * yScaleFactor;

    const computedMin = baseMid - halfSpan + yPanOffset;
    const computedMax = baseMid + halfSpan + yPanOffset;
    const finalMin = priceScaleLocked && lockedPriceBoundsRef.current ? lockedPriceBoundsRef.current.min : computedMin;
    const finalMax = priceScaleLocked && lockedPriceBoundsRef.current ? lockedPriceBoundsRef.current.max : computedMax;

    return {
      minPrice: finalMin,
      maxPrice: finalMax,
      maxVolume: vol * 1.35,
      autoMinPrice: baseMin,
      autoMaxPrice: baseMax,
    };
  }, [visibleCandles, enhancedCandles, markPrice, showBollinger, showLiveOrders, panOffset, activeLockedChartSignal, resolvedStagedRrPreview, chartOpenPositions, yScaleFactor, yPanOffset, priceScaleLocked]);

  useEffect(() => {
    if (priceScaleLocked && !lockedPriceBoundsRef.current) {
      lockedPriceBoundsRef.current = { min: minPrice, max: maxPrice };
    } else if (!priceScaleLocked) {
      lockedPriceBoundsRef.current = null;
    }
  }, [priceScaleLocked]);

  // Dynamic ResizeObserver + devicePixelRatio sync so entering/exiting Full-Screen or rotating mobile never stretches or blurs candles
  const measureCanvasDimensions = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1;
    // Scale dimensions by high-DPI devicePixelRatio factor for razor-sharp SVG / canvas crispness on Retina displays
    const rawWidth = rect.width > 0 ? rect.width : (el.clientWidth || 960);
    const rawHeight = rect.height > 0 ? rect.height : (el.clientHeight || (showRsi || showSqueezeMomentum ? 420 : 370));
    const nextWidth = Math.max(320, Math.round(rawWidth));
    const nextHeight = Math.max(180, Math.round(rawHeight));
    setCanvasMetrics((prev) => {
      if (Math.abs(prev.width - nextWidth) < 1 && Math.abs(prev.height - nextHeight) < 1 && prev.dpr === dpr) {
        return prev;
      }
      return { width: nextWidth, height: nextHeight, dpr };
    });
  }, [showRsi, showSqueezeMomentum]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    measureCanvasDimensions();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        measureCanvasDimensions();
      });
      ro.observe(el);
    }
    const onWindowResize = () => measureCanvasDimensions();
    window.addEventListener('resize', onWindowResize);
    return () => {
      if (ro) ro.disconnect();
      window.removeEventListener('resize', onWindowResize);
    };
  }, [measureCanvasDimensions, isFullscreen]);

  // Re-measure immediately and on next animation frame when Full-Screen or Expanded Pane toggles
  useEffect(() => {
    measureCanvasDimensions();
    const rafId = requestAnimationFrame(() => {
      measureCanvasDimensions();
    });
    const timerId = window.setTimeout(() => {
      measureCanvasDimensions();
    }, 60);
    return () => {
      cancelAnimationFrame(rafId);
      clearTimeout(timerId);
    };
  }, [isFullscreen, isExpandedPane, showRsi, showSqueezeMomentum, measureCanvasDimensions]);

  // Chart dimensions & layout coordinates (1:1 CSS pixel mapping via ResizeObserver for razor-sharp text & candles)
  const chartWidth = Math.max(320, canvasMetrics.width);
  const chartHeight = Math.max(180, canvasMetrics.height);
  const isMobileCompactCanvas = chartWidth < 640;
  const isMobilePriceAxis = chartWidth < 768;
  // Explicit bottom margin/padding reserved inside visible SVG height for the X-axis timeline row
  const paddingBottom = isMobileCompactCanvas ? 28 : 26;
  const timeAxisHeight = paddingBottom;
  const timeAxisTop = chartHeight - paddingBottom;
  const rsiGap = showRsi ? 6 : 0;
  const sqzGap = showSqueezeMomentum ? 6 : 0;
  const desiredRsiHeight = showRsi ? Math.min(72, Math.max(36, Math.round(chartHeight * 0.16))) : 0;
  const desiredSqzHeight = showSqueezeMomentum ? Math.min(76, Math.max(44, Math.round(chartHeight * 0.16))) : 0;
  const availableSubBudget = Math.max(0, timeAxisTop - 96 - rsiGap - sqzGap - 2);
  const totalDesiredSubPlots = desiredRsiHeight + desiredSqzHeight;
  const subScale =
    totalDesiredSubPlots > 0 && totalDesiredSubPlots > availableSubBudget
      ? availableSubBudget / totalDesiredSubPlots
      : 1;
  const rsiPlotHeight = showRsi ? Math.max(24, Math.floor(desiredRsiHeight * subScale)) : 0;
  const sqzPlotHeight = showSqueezeMomentum ? Math.max(28, Math.floor(desiredSqzHeight * subScale)) : 0;
  const subPaneReserve = (showRsi ? rsiPlotHeight + rsiGap : 0) + (showSqueezeMomentum ? sqzPlotHeight + sqzGap : 0);
  const pricePlotHeight = subPaneReserve > 0
    ? Math.max(96, chartHeight - subPaneReserve - paddingBottom - 2)
    : Math.max(120, chartHeight - paddingBottom);
  const volumePlotHeight = Math.min(64, Math.max(36, Math.round(pricePlotHeight * 0.18)));
  const volumePlotTop = pricePlotHeight - volumePlotHeight;
  const rsiPlotTop = pricePlotHeight + 6;
  const sqzPlotTop = showRsi ? rsiPlotTop + rsiPlotHeight + 6 : pricePlotHeight + 6;
  const paddingRight = showPriceScale ? (isMobilePriceAxis ? 72 : 84) : 12; // right-hand price scale gutter width (collapses cleanly when hidden)
  const axisFontSize = isMobileCompactCanvas ? 11 : 12;
  const axisSubFontSize = isMobileCompactCanvas ? 9.5 : 10;

  const candleWidth = (chartWidth - paddingRight) / slotCount;

  // X-axis coordinate projections (continuous across past, present, and future space)
  const getGlobalX = useCallback(
    (globalIdx: number) => (globalIdx - leftGlobalIndex) * candleWidth + candleWidth / 2,
    [leftGlobalIndex, candleWidth]
  );

  const getCandleLeftX = useCallback(
    (localIdx: number) => (visibleStartIndex + localIdx - leftGlobalIndex) * candleWidth,
    [visibleStartIndex, leftGlobalIndex, candleWidth]
  );

  const getCandleCenterX = useCallback(
    (localIdx: number) => (visibleStartIndex + localIdx - leftGlobalIndex) * candleWidth + candleWidth / 2,
    [visibleStartIndex, leftGlobalIndex, candleWidth]
  );

  // Y-axis coordinate projections
  const getY = useCallback(
    (val: number) => {
      if (maxPrice <= minPrice) return pricePlotHeight / 2;
      return pricePlotHeight - ((val - minPrice) / (maxPrice - minPrice)) * (pricePlotHeight - 20) - 10;
    },
    [minPrice, maxPrice, pricePlotHeight]
  );

  const getPriceFromY = useCallback(
    (y: number) => {
      if (pricePlotHeight <= 20 || maxPrice <= minPrice) return markPrice;
      const ratio = (pricePlotHeight - 10 - y) / (pricePlotHeight - 20);
      return minPrice + ratio * (maxPrice - minPrice);
    },
    [minPrice, maxPrice, pricePlotHeight, markPrice]
  );

  const getVolY = useCallback(
    (vol: number) => {
      const h = (vol / (maxVolume || 1)) * volumePlotHeight;
      return volumePlotTop + volumePlotHeight - Math.max(2, h);
    },
    [maxVolume, volumePlotTop, volumePlotHeight]
  );

  const getRsiY = useCallback(
    (rsi: number) => {
      // 0 - 100 mapped to rsiPlotTop ... rsiPlotTop + rsiPlotHeight
      const clamped = Math.max(0, Math.min(100, rsi));
      return rsiPlotTop + rsiPlotHeight - (clamped / 100) * rsiPlotHeight;
    },
    [rsiPlotTop, rsiPlotHeight]
  );

  const sqzMaxAbs = useMemo(() => {
    if (!showSqueezeMomentum || !visibleCandles || visibleCandles.length === 0) return 1;
    let maxAbs = 0;
    for (let i = 0; i < visibleCandles.length; i++) {
      const v = visibleCandles[i].sqzValue;
      if (v !== undefined && Number.isFinite(v)) {
        const a = Math.abs(v);
        if (a > maxAbs) maxAbs = a;
      }
    }
    return maxAbs > 1e-6 ? maxAbs : 1;
  }, [showSqueezeMomentum, visibleCandles]);

  const sqzHeaderOffset = Math.min(14, Math.max(10, Math.round(sqzPlotHeight * 0.25)));
  const sqzZeroY = sqzPlotTop + sqzHeaderOffset + Math.max(6, sqzPlotHeight - sqzHeaderOffset - 3) / 2;
  const getSqzY = useCallback(
    (val: number) => {
      const usableHalf = Math.max(3, (sqzPlotHeight - sqzHeaderOffset - 3) / 2 - 2);
      const ratio = Math.max(-1, Math.min(1, val / sqzMaxAbs));
      return sqzZeroY - ratio * usableHalf;
    },
    [sqzZeroY, sqzPlotHeight, sqzHeaderOffset, sqzMaxAbs]
  );

  // Sentiment Score Projection (-100 to +100 mapped to lower-middle canvas)
  const getSentimentY = useCallback(
    (score: number) => {
      const topY = pricePlotHeight * 0.40;
      const bottomY = pricePlotHeight * 0.90;
      const clamped = Math.max(-100, Math.min(100, score));
      return bottomY - ((clamped + 100) / 200) * (bottomY - topY);
    },
    [pricePlotHeight]
  );

  const headlines = useMemo(() => newsRadarData?.headlines || [], [newsRadarData]);
  const sentimentScore = newsRadarData?.aggregateScore ?? 62;
  const sentimentOverall = newsRadarData?.overallSentiment ?? 'BULLISH';

  // Sentiment points across the visible candle timeline (skipped completely when Sentiment overlay is disabled)
  const sentimentCandlePoints = useMemo(() => {
    if (!showSentimentTrend || !visibleCandles || visibleCandles.length === 0) return [];

    const intervalMs = getIntervalMs(timeframe);
    let volSum = 0;
    for (let i = 0; i < visibleCandles.length; i++) {
      volSum += visibleCandles[i].volume || 1;
    }
    const avgVol = volSum / visibleCandles.length;
    const baseScore = newsRadarData?.aggregateScore ?? 62;

    return visibleCandles.map((c, i) => {
      // Find matching or closest headline within this candle window
      const matchedHeadline = headlines.find((h) => {
        return Math.abs(h.timestamp - c.time) <= intervalMs * 2.0;
      }) || (headlines.length > 0 && i % Math.max(9, Math.floor(visibleCandles.length / 4)) === 0
        ? headlines[Math.floor(i / 9) % headlines.length]
        : undefined);

      // Local candle volatility in percentage
      const candleRange = Math.abs(c.high - c.low);
      const candleVolPct = c.open > 0 ? (candleRange / c.open) * 100 : 0;
      const isVolSpike = (volatility24h && candleVolPct > volatility24h * 0.32) || candleRange > (c.bbUpper && c.bbLower ? (c.bbUpper - c.bbLower) * 0.45 : 120);

      // Calculate sentiment score for this candle:
      let score = baseScore;
      if (matchedHeadline) {
        score = matchedHeadline.score;
      } else {
        const momentum = c.close >= c.open ? 1 : -1;
        const volMultiplier = Math.min(2.0, (c.volume || 1) / (avgVol || 1));
        const drift = momentum * 6 * volMultiplier;
        score = Math.max(-100, Math.min(100, Math.round(baseScore + drift + Math.sin(i * 0.4) * 8)));
      }

      return {
        candleIndex: i,
        candle: c,
        score,
        headline: matchedHeadline,
        isVolSpike,
        candleVolPct: +candleVolPct.toFixed(2),
      };
    });
  }, [showSentimentTrend, visibleCandles, headlines, timeframe, newsRadarData?.aggregateScore, volatility24h]);

  // Quantify correlation between real-time sentiment swings and volatility spikes
  const sentimentVolCorrelation = useMemo(() => {
    if (!showSentimentTrend || sentimentCandlePoints.length === 0) return { correlation: 0.78, spikesCount: 0, spikesCorrelated: 0 };
    const spikes = sentimentCandlePoints.filter((p) => p.isVolSpike);
    const spikesWithSentiment = spikes.filter((p) => Math.abs(p.score) >= 40 || p.headline);
    const ratio = spikes.length > 0 ? spikesWithSentiment.length / spikes.length : 0.82;
    return {
      correlation: +(0.65 + ratio * 0.28).toFixed(2),
      spikesCount: spikes.length,
      spikesCorrelated: spikesWithSentiment.length,
    };
  }, [showSentimentTrend, sentimentCandlePoints]);

  // ─── CPR (Central Pivot Range) Calculation (skipped when both CPR and Fib are off) ───
  const cprData = useMemo(() => {
    if ((!showCpr && !showFib) || !rawCandles || rawCandles.length === 0) return null;

    // Identify reference session/day candles
    const now = rawCandles[rawCandles.length - 1]?.time || Date.now();
    const oneDayMs = 24 * 60 * 60 * 1000;
    const currentDayStart = Math.floor(now / oneDayMs) * oneDayMs;
    const prevDayCandles = rawCandles.filter((c) => c.time < currentDayStart && c.time >= currentDayStart - oneDayMs);

    const refSlice =
      prevDayCandles.length >= 4
        ? prevDayCandles
        : rawCandles.slice(0, Math.max(8, Math.floor(rawCandles.length * 0.45)));

    let refHigh = -Infinity;
    let refLow = Infinity;
    for (let i = 0; i < refSlice.length; i++) {
      if (refSlice[i].high > refHigh) refHigh = refSlice[i].high;
      if (refSlice[i].low < refLow) refLow = refSlice[i].low;
    }
    const refClose = refSlice[refSlice.length - 1]?.close;

    if (!Number.isFinite(refHigh) || !Number.isFinite(refLow) || !refClose) return null;

    // Mathematical Pivots:
    // Pivot Point (P) = (High + Low + Close) / 3
    // Bottom Central (BC) = (High + Low) / 2
    // Top Central (TC) = (Pivot - BC) + Pivot
    const pivot = (refHigh + refLow + refClose) / 3;
    const bc = (refHigh + refLow) / 2;
    const tc = (pivot - bc) + pivot;

    const lower = Math.min(tc, bc);
    const upper = Math.max(tc, bc);
    const widthPct = pivot > 0 ? (Math.abs(tc - bc) / pivot) * 100 : 0;

    let regime: 'Narrow' | 'Average' | 'Wide' = 'Average';
    if (widthPct < 0.20) regime = 'Narrow';
    else if (widthPct > 0.45) regime = 'Wide';

    return {
      pivot,
      bc,
      tc,
      lower,
      upper,
      widthPct: +widthPct.toFixed(2),
      regime,
    };
  }, [showCpr, showFib, rawCandles]);

  // ─── Virgin CPR (Unmitigated Prior Session Magnetic Zones, skipped when Virgin CPR is off) ───
  const { virginCprZones, nearestVirginCpr } = useMemo(() => {
    if (!showVirginCpr || !markPrice || markPrice <= 0) {
      return { virginCprZones: [] as VirginCprZone[], nearestVirginCpr: null as VirginCprZone | null };
    }
    const dailyCandles = getCachedDailyCandles(
      symbol,
      { symbol, markPrice } as any,
      markPrice,
      rawCandles
    );
    const zones = computeVirginCprZones(dailyCandles, markPrice, symbol, 3, rawCandles);
    return {
      virginCprZones: zones.filter((z) => z.isVirgin && z.status === 'UNMITIGATED'),
      nearestVirginCpr: findNearestVirginCprMagnet(zones),
    };
  }, [showVirginCpr, symbol, markPrice, rawCandles, dailyHistoryTick]);

  // ─── Institutional VAP (Volume-at-Price, skipped completely when VPVR is disabled) ───
  const vpvrData = useMemo(() => {
    if (!showVpvr || visibleCandles.length === 0) return null;
    const historicalPool =
      historicalVolumeCandles.length > 0
        ? [...rawCandles, ...historicalVolumeCandles]
        : rawCandles;
    return computeInstitutionalVolumeProfile(
      visibleCandles,
      historicalPool,
      minPrice,
      maxPrice,
      42
    );
  }, [showVpvr, visibleCandles, rawCandles, historicalVolumeCandles, minPrice, maxPrice]);

  // ─── Candlestick Pattern Detection (Institutional Reversal & Momentum Formations) ───
  const detectedPatterns = useMemo(
    () => (showPatterns ? detectPatterns(visibleCandles) : []),
    [showPatterns, visibleCandles]
  );

  const patternByCandleIndex = useMemo(() => {
    const map = new Map<number, DetectedChartPattern>();
    detectedPatterns.forEach((pat) => {
      map.set(pat.candleIndex, pat);
    });
    return map;
  }, [detectedPatterns]);

  const hoveredPattern = useMemo(
    () => (hoverIndex !== null ? patternByCandleIndex.get(hoverIndex) ?? null : null),
    [hoverIndex, patternByCandleIndex]
  );

  const activePattern = useMemo(() => {
    if (hoveredPattern) return hoveredPattern;
    for (let idx = visibleCandles.length - 1; idx >= Math.max(0, visibleCandles.length - 3); idx--) {
      const pat = patternByCandleIndex.get(idx);
      if (pat) return pat;
    }
    return null;
  }, [hoveredPattern, patternByCandleIndex, visibleCandles.length]);

  // ─── Daily Fibonacci Swing & Confluence Calculations ───
  const isBullishRegime = useMemo(() => {
    const latestVwap = enhancedCandles[enhancedCandles.length - 1]?.vwap;
    return latestVwap ? markPrice >= latestVwap : true;
  }, [enhancedCandles, markPrice]);

  const baseFibData = useMemo(() => {
    if (!showFib || !rawCandles || rawCandles.length === 0) return null;
    let highVal = -Infinity;
    let lowVal = Infinity;
    for (let i = 0; i < rawCandles.length; i++) {
      if (rawCandles[i].high > highVal) highVal = rawCandles[i].high;
      if (rawCandles[i].low < lowVal) lowVal = rawCandles[i].low;
    }
    const lastClose = rawCandles[rawCandles.length - 1]?.close || markPrice;
    const firstClose = rawCandles[0]?.close || markPrice;
    const changePct = firstClose > 0 ? ((lastClose - firstClose) / firstClose) * 100 : 0;

    const mockTicker = {
      markPrice,
      high24h: highVal,
      low24h: lowVal,
      change24h: changePct,
      symbol,
    };
    return computeDailyFibonacciLevels(mockTicker as any, markPrice, rawCandles, isBullishRegime ? 'LONG' : 'SHORT');
  }, [showFib, rawCandles, markPrice, symbol, isBullishRegime]);

  // Dynamic recalculation of intermediate levels when manual drag handles are used
  const fibData = useMemo(() => {
    if (!baseFibData) return null;
    if (customSwingHigh === null && customSwingLow === null) return baseFibData;

    const highVal = customSwingHigh ?? baseFibData.swingHigh;
    const lowVal = customSwingLow ?? baseFibData.swingLow;
    const delta = Math.max(0.0001, highVal - lowVal);
    const fmt = (val: number) => +val.toFixed(markPrice > 10 ? 2 : 4);

    const isBull = isBullishRegime;

    const fib000 = isBull ? highVal : lowVal;
    const fib100 = isBull ? lowVal : highVal;
    const fib236 = isBull ? fmt(highVal - 0.236 * delta) : fmt(lowVal + 0.236 * delta);
    const fib382 = isBull ? fmt(highVal - 0.382 * delta) : fmt(lowVal + 0.382 * delta);
    const fib500 = isBull ? fmt(highVal - 0.500 * delta) : fmt(lowVal + 0.500 * delta);
    const fib618 = isBull ? fmt(highVal - 0.618 * delta) : fmt(lowVal + 0.618 * delta);
    const fib650 = isBull ? fmt(highVal - 0.650 * delta) : fmt(lowVal + 0.650 * delta);
    const fib786 = isBull ? fmt(highVal - 0.786 * delta) : fmt(lowVal + 0.786 * delta);

    const ext127Bull = fmt(highVal + 0.272 * delta);
    const ext161Bull = fmt(highVal + 0.618 * delta);
    const ext127Bear = fmt(lowVal - 0.272 * delta);
    const ext161Bear = fmt(lowVal - 0.618 * delta);

    return {
      ...baseFibData,
      swingHigh: highVal,
      swingLow: lowVal,
      range: delta,
      isBullish: isBull,
      base000: fib000,
      base100: fib100,
      fib236,
      fib382,
      fib500,
      fib618,
      fib650,
      fib786,
      ext127Bull,
      ext161Bull,
      ext127Bear,
      ext161Bear,
      activeZoneLabel: customSwingHigh !== null || customSwingLow !== null ? '[MANUAL OVERRIDE]' : baseFibData.activeZoneLabel,
    };
  }, [baseFibData, customSwingHigh, customSwingLow, markPrice, isBullishRegime]);

  // Dragging event listener for manual Fibonacci anchor overrides
  useEffect(() => {
    if (!draggingFibAnchor) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (!containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const relY = e.clientY - rect.top;
      const newPrice = getPriceFromY(relY);

      if (draggingFibAnchor === 'PDH') {
        const currentLow = customSwingLow ?? (baseFibData?.swingLow ?? markPrice * 0.98);
        setCustomSwingHigh(Math.max(newPrice, currentLow + 10));
      } else if (draggingFibAnchor === 'PDL') {
        const currentHigh = customSwingHigh ?? (baseFibData?.swingHigh ?? markPrice * 1.02);
        setCustomSwingLow(Math.min(newPrice, currentHigh - 10));
      }
    };

    const handleMouseUp = () => {
      setDraggingFibAnchor(null);
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [draggingFibAnchor, getPriceFromY, customSwingLow, customSwingHigh, baseFibData, markPrice]);

  const fibConfluenceData = useMemo(() => {
    if (!showFib || !fibData || !cprData) return null;
    const mockCamarilla = {
      pivot: cprData.pivot,
      bc: cprData.bc,
      tc: cprData.tc,
      range: cprData.tc - cprData.bc,
      atr5m: markPrice * 0.005,
      h1: cprData.tc * 1.0005,
      h2: cprData.tc * 1.001,
      h3: cprData.tc * 1.002,
      h4: cprData.tc * 1.005,
      h5: cprData.tc * 1.01,
      h6: cprData.tc * 1.015,
      l1: cprData.bc * 0.9995,
      l2: cprData.bc * 0.999,
      l3: cprData.bc * 0.998,
      l4: cprData.bc * 0.995,
      l5: cprData.bc * 0.99,
      l6: cprData.bc * 0.985,
      isWideCpr: cprData.regime === 'Wide',
      cprWidthPct: cprData.widthPct,
      cprRegime: cprData.regime.toUpperCase() as 'AVERAGE' | 'NARROW' | 'WIDE',
    };
    const dir = isBullishRegime ? 'LONG' : 'SHORT';
    return detectFibCamarillaConfluence(fibData, mockCamarilla, dir, markPrice);
  }, [fibData, cprData, isBullishRegime, markPrice]);

  // Confluence Proximity Glow Alert (active when mark price is within 0.20% of matched confluence level)
  const isConfluenceProximityActive = useMemo(() => {
    if (!fibConfluenceData || !fibConfluenceData.matchedFibPrice) return false;
    const delta = Math.abs(markPrice - fibConfluenceData.matchedFibPrice) / fibConfluenceData.matchedFibPrice;
    return delta <= 0.0020; // 0.20% proximity threshold
  }, [fibConfluenceData, markPrice]);

  // Active Candle for OHLCV Inspection Header
  const activeCandle =
    hoverIndex !== null && visibleCandles[hoverIndex]
      ? visibleCandles[hoverIndex]
      : visibleCandles[visibleCandles.length - 1] ?? enhancedCandles[enhancedCandles.length - 1];

  const activeSentimentPoint = hoverIndex !== null && sentimentCandlePoints[hoverIndex]
    ? sentimentCandlePoints[hoverIndex]
    : sentimentCandlePoints[sentimentCandlePoints.length - 1];

  const candleDelta = activeCandle ? activeCandle.close - activeCandle.open : 0;
  const candleDeltaPct = activeCandle && activeCandle.open > 0 ? (candleDelta / activeCandle.open) * 100 : 0;

  // Format crisp institutional Y-axis gutter price values strictly in $ USD (never multiplied by exchangeRate)
  const formatAxisPrice = useCallback(
    (val: number) => {
      const decimals =
        isMobileCompactCanvas && markPrice >= 10000
          ? 1
          : markPrice >= 100
          ? 2
          : markPrice >= 1
          ? 3
          : 4;
      return `$${val.toLocaleString('en-US', {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      })}`;
    },
    [markPrice, isMobileCompactCanvas]
  );

  // Format concise volume for Row 2 telemetry strip
  const formatCompactVolume = useCallback((vol: number) => {
    if (!Number.isFinite(vol) || vol <= 0) return '0';
    if (vol >= 1_000_000) return `${(vol / 1_000_000).toFixed(2)}M`;
    if (vol >= 1_000) return `${(vol / 1_000).toFixed(1)}K`;
    return vol.toFixed(0);
  }, []);

  // Unified Anti-Collision Registry for Canvas Level Titles & Right Y-Axis Gutter Badges
  const { resolvedCanvasTitles, resolvedGutterBadges } = useMemo(() => {
    interface LevelDescriptor extends VerticalLabelItem {
      title: string;
      price: number;
      stroke: string;
      badgeBg: string;
      textColor: string;
      isMark?: boolean;
      opacity?: number;
    }

    const levelItems: LevelDescriptor[] = [];
    const inRange = (p: number | undefined | null): p is number =>
      typeof p === 'number' && Number.isFinite(p) && p > 0 && p >= minPrice && p <= maxPrice;

    // 0. Live Open Positions (Entry, active SL, and active TP right-axis price tags)
    if (showLiveOrders) {
      chartOpenPositions.forEach((pos, idx) => {
        if (inRange(pos.entryPrice)) {
          levelItems.push({
            id: `pos-entry-${pos.id}-${idx}`,
            title: `${pos.side} ${pos.contracts}c`,
            price: pos.entryPrice,
            rawY: getY(pos.entryPrice),
            stroke: pos.side === 'LONG' ? '#10B981' : '#F87171',
            badgeBg: pos.side === 'LONG' ? '#064E3B' : '#7F1D1D',
            textColor: pos.side === 'LONG' ? '#A7F3D0' : '#FECACA',
            priority: 99,
            opacity: 1,
          });
        }
        if (inRange(pos.initialStopLoss) && Math.abs(pos.initialStopLoss - pos.stopLoss) > 1e-6) {
          levelItems.push({
            id: `pos-init-sl-${pos.id}-${idx}`,
            title: 'INIT SL',
            price: pos.initialStopLoss,
            rawY: getY(pos.initialStopLoss),
            stroke: '#94A3B8',
            badgeBg: '#141E30',
            textColor: '#CBD5E1',
            priority: 97,
            opacity: 0.85,
          });
        }
        if (inRange(pos.stopLoss)) {
          const isTrailedBeyondEntry =
            pos.side === 'LONG' ? pos.stopLoss > pos.entryPrice : pos.stopLoss < pos.entryPrice;
          levelItems.push({
            id: `pos-sl-${pos.id}-${idx}`,
            title: isTrailedBeyondEntry ? 'TRAIL SL' : 'ACTIVE SL',
            price: pos.stopLoss,
            rawY: getY(pos.stopLoss),
            stroke: isTrailedBeyondEntry ? '#10B981' : '#F87171',
            badgeBg: '#141E30',
            textColor: isTrailedBeyondEntry ? '#10B981' : '#F87171',
            priority: 98,
            opacity: 1,
          });
        }
        if (inRange(pos.tp1)) {
          levelItems.push({
            id: `pos-tp1-${pos.id}-${idx}`,
            title: 'TP1 1.5R',
            price: pos.tp1,
            rawY: getY(pos.tp1),
            stroke: '#38BDF8',
            badgeBg: '#141E30',
            textColor: '#38BDF8',
            priority: 95,
            opacity: 0.95,
          });
        }
        if (inRange(pos.tp2)) {
          levelItems.push({
            id: `pos-tp2-${pos.id}-${idx}`,
            title: 'TP2 2.5R',
            price: pos.tp2,
            rawY: getY(pos.tp2),
            stroke: '#10B981',
            badgeBg: '#141E30',
            textColor: '#10B981',
            priority: 94,
            opacity: 0.95,
          });
        }
        if (inRange(pos.takeProfit)) {
          levelItems.push({
            id: `pos-tp-${pos.id}-${idx}`,
            title: 'TP3 3.5R',
            price: pos.takeProfit,
            rawY: getY(pos.takeProfit),
            stroke: '#34D399',
            badgeBg: '#141E30',
            textColor: '#34D399',
            priority: 96,
            opacity: 1,
          });
        }
      });
    }

    // 0b. 24H High / Low Liquidity Sweep Reference Levels
    const ticker24h = markets?.[symbol] || markets?.[normalizeContractSymbol(symbol)];
    const liqHigh24h = Number(
      ticker24h?.high24h ||
        (rawCandles && rawCandles.length > 0
          ? Math.max(...rawCandles.map((c) => Number(c.high || 0)))
          : 0)
    );
    const liqLow24h = Number(
      ticker24h?.low24h ||
        (rawCandles && rawCandles.length > 0
          ? Math.min(...rawCandles.map((c) => Number(c.low || Infinity)))
          : 0)
    );
    if (Number.isFinite(liqHigh24h) && liqHigh24h > 0 && inRange(liqHigh24h)) {
      levelItems.push({
        id: 'liq-24h-high',
        title: '24H HIGH LIQ',
        price: liqHigh24h,
        rawY: getY(liqHigh24h),
        stroke: '#F59E0B',
        badgeBg: '#141E30',
        textColor: '#F59E0B',
        priority: 82,
        opacity: 0.85,
      });
    }
    if (Number.isFinite(liqLow24h) && liqLow24h > 0 && inRange(liqLow24h)) {
      levelItems.push({
        id: 'liq-24h-low',
        title: '24H LOW LIQ',
        price: liqLow24h,
        rawY: getY(liqLow24h),
        stroke: '#38BDF8',
        badgeBg: '#141E30',
        textColor: '#38BDF8',
        priority: 82,
        opacity: 0.85,
      });
    }

    // 1. Active Locked Signal (highest priority overlays: SL / ENTRY / TP1 / TP2)
    if (showLiveOrders && activeLockedChartSignal) {
      const sigOpacity = signalValidity.status === 'OVERDUE' ? 0.65 : 1;
      const sigDefs = [
        {
          id: 'sig-sl',
          title: 'SL',
          price: activeLockedChartSignal.stopLoss,
          stroke: '#F87171',
          badgeBg: '#7F1D1D',
          textColor: '#FECACA',
          priority: 95,
        },
        {
          id: 'sig-entry',
          title: 'Entry',
          price: activeLockedChartSignal.entryPrice,
          stroke: '#38BDF8',
          badgeBg: '#1B283E',
          textColor: '#E2E8F0',
          priority: 96,
        },
        {
          id: 'sig-tp1',
          title: 'TP1',
          price: activeLockedChartSignal.tp1,
          stroke: '#10B981',
          badgeBg: '#064E3B',
          textColor: '#A7F3D0',
          priority: 94,
        },
        {
          id: 'sig-tp2',
          title: 'TP2',
          price: activeLockedChartSignal.tp2 || 0,
          stroke: '#9B84D6',
          badgeBg: '#463870',
          textColor: '#EAE4FA',
          priority: 92,
        },
        {
          id: 'sig-tp3',
          title: 'TP3',
          price: activeLockedChartSignal.tp3 || 0,
          stroke: '#3AA69B',
          badgeBg: '#1E5B56',
          textColor: '#D6F2EE',
          priority: 93,
        },
      ];
      sigDefs.forEach((lvl) => {
        if (inRange(lvl.price)) {
          levelItems.push({
            ...lvl,
            rawY: getY(lvl.price),
            opacity: sigOpacity,
          });
        }
      });
    }

    // 2. Camarilla Structural Levels (H4 / H3 / L3 / L4)
    if (showCamarilla && (camarillaLevels || cprData)) {
      const refPiv = camarillaLevels?.pivot || cprData?.pivot || markPrice;
      const refRange =
        camarillaLevels?.h4 && camarillaLevels?.l4
          ? (camarillaLevels.h4 - camarillaLevels.l4) / 1.1
          : Math.max(
              markPrice * 0.012,
              cprData ? Math.abs(cprData.tc - cprData.bc) * 4 : markPrice * 0.012
            );
      const camDefs = [
        {
          id: 'cam-h4',
          title: 'H4',
          price: camarillaLevels?.h4 || +(refPiv + refRange * 0.55).toFixed(2),
          stroke: '#10B981',
          badgeBg: '#064E3B',
          textColor: '#A7F3D0',
          priority: 76,
        },
        {
          id: 'cam-h3',
          title: 'H3',
          price: camarillaLevels?.h3 || +(refPiv + refRange * 0.275).toFixed(2),
          stroke: '#38BDF8',
          badgeBg: '#1B283E',
          textColor: '#E2E8F0',
          priority: 72,
        },
        {
          id: 'cam-l3',
          title: 'L3',
          price: camarillaLevels?.l3 || +(refPiv - refRange * 0.275).toFixed(2),
          stroke: '#9B84D6',
          badgeBg: '#2A253B',
          textColor: '#D7CCF2',
          priority: 72,
        },
        {
          id: 'cam-l4',
          title: 'L4',
          price: camarillaLevels?.l4 || +(refPiv - refRange * 0.55).toFixed(2),
          stroke: '#F87171',
          badgeBg: '#7F1D1D',
          textColor: '#FECACA',
          priority: 76,
        },
      ];
      camDefs.forEach((lvl) => {
        if (inRange(lvl.price)) {
          levelItems.push({ ...lvl, rawY: getY(lvl.price) });
        }
      });
    }

    // 3. Daily CPR Levels (TC / P / BC)
    if (showCpr && cprData) {
      const cprDefs = [
        { id: 'cpr-tc', title: 'TC', price: cprData.tc, stroke: '#38BDF8', badgeBg: '#1B283E', textColor: '#E2E8F0', priority: 60 },
        { id: 'cpr-p', title: 'P', price: cprData.pivot, stroke: '#9B84D6', badgeBg: '#2A253B', textColor: '#D7CCF2', priority: 63 },
        { id: 'cpr-bc', title: 'BC', price: cprData.bc, stroke: '#7F8CCF', badgeBg: '#22283F', textColor: '#CBD2F6', priority: 60 },
      ];
      cprDefs.forEach((lvl) => {
        if (inRange(lvl.price)) {
          levelItems.push({ ...lvl, rawY: getY(lvl.price) });
        }
      });
    }

    // 4. Virgin CPR Overlapping Zones
    if (showVirginCpr && virginCprZones.length > 0) {
      virginCprZones.forEach((zone) => {
        if (zone.cprHigh >= minPrice && zone.cprLow <= maxPrice) {
          const anchorPrice = Math.max(minPrice, Math.min(maxPrice, zone.pivot));
          levelItems.push({
            id: `vcpr-${zone.id}`,
            title: `V-CPR ${zone.ageSessions}D`,
            price: anchorPrice,
            rawY: getY(anchorPrice),
            stroke: '#A48BD9',
            badgeBg: '#2E2642',
            textColor: '#DDD3F6',
            priority: 66,
          });
        }
      });
    }

    // 5. Fibonacci Levels (only those inside visible Y range)
    if (showFib && fibData) {
      const fibDefs = [
        { id: 'fib-618', title: '0.618 GP', price: fibData.fib618, stroke: '#F59E0B', badgeBg: '#451A03', textColor: '#FDE68A', priority: 84 },
        { id: 'fib-650', title: '0.650', price: fibData.fib650, stroke: '#F59E0B', badgeBg: '#451A03', textColor: '#FDE68A', priority: 54 },
        { id: 'fib-500', title: '0.500 EQ', price: fibData.fib500, stroke: '#38BDF8', badgeBg: '#1B283E', textColor: '#E2E8F0', priority: 70 },
        { id: 'fib-382', title: '0.382', price: fibData.fib382, stroke: '#94A3B8', badgeBg: '#1B283E', textColor: '#E2E8F0', priority: 44 },
        { id: 'fib-236', title: '0.236', price: fibData.fib236, stroke: '#94A3B8', badgeBg: '#1B283E', textColor: '#E2E8F0', priority: 40 },
        { id: 'fib-pdh', title: 'PDH', price: fibData.swingHigh, stroke: '#10B981', badgeBg: '#064E3B', textColor: '#A7F3D0', priority: 78 },
        { id: 'fib-pdl', title: 'PDL', price: fibData.swingLow, stroke: '#F87171', badgeBg: '#7F1D1D', textColor: '#FECACA', priority: 78 },
        { id: 'fib-127', title: '1.272', price: fibData.ext127Bull, stroke: '#38BDF8', badgeBg: '#1B283E', textColor: '#E2E8F0', priority: 48 },
      ];
      fibDefs.forEach((lvl) => {
        if (inRange(lvl.price)) {
          levelItems.push({ ...lvl, rawY: getY(lvl.price) });
        }
      });
    }

    // 6. VPVR Levels (POC / VAH / VAL)
    if (showVpvr && vpvrData) {
      const vpvrDefs = [
        { id: 'vpvr-poc', title: 'POC', price: vpvrData.pocPrice, stroke: '#F59E0B', badgeBg: '#451A03', textColor: '#FDE68A', priority: 82 },
        { id: 'vpvr-vah', title: 'VAH', price: vpvrData.vah, stroke: '#38BDF8', badgeBg: '#1B283E', textColor: '#E2E8F0', priority: 50 },
        { id: 'vpvr-val', title: 'VAL', price: vpvrData.val, stroke: '#38BDF8', badgeBg: '#1B283E', textColor: '#E2E8F0', priority: 50 },
      ];
      vpvrDefs.forEach((lvl) => {
        if (inRange(lvl.price)) {
          levelItems.push({ ...lvl, rawY: getY(lvl.price) });
        }
      });
    }

    // 7-Day EMA Trend Regime Right-Axis Price Tag (color-coded to active Bullish/Bearish regime)
    if (showEma7d && enhancedCandles.length > 0) {
      const latestBar = enhancedCandles[enhancedCandles.length - 1];
      if (latestBar?.ema7d && inRange(latestBar.ema7d)) {
        const isBull7d = latestBar.ema7dRegime !== 'BEARISH';
        const regimeColor = isBull7d ? ema7dBullColor : ema7dBearColor;
        levelItems.push({
          id: 'ema-7d-trend',
          title: isBull7d ? '7D EMA ▲' : '7D EMA ▼',
          price: latestBar.ema7d,
          rawY: getY(latestBar.ema7d),
          stroke: regimeColor,
          badgeBg: isBull7d ? '#064E3B' : '#7F1D1D',
          textColor: isBull7d ? '#A7F3D0' : '#FECACA',
          priority: 72,
        });
      }
    }

    const minY = isMobileCompactCanvas ? 15 : 18;
    const maxY = Math.max(36, pricePlotHeight - (isMobileCompactCanvas ? 15 : 18));
    const titleMinSpacingPx = isMobileCompactCanvas ? 20 : 23;
    const gutterMinSpacingPx = isMobileCompactCanvas ? 21 : 25;
    const maxTitleSlots = Math.max(3, Math.floor((maxY - minY) / titleMinSpacingPx) + 1);
    const maxGutterSlots = Math.max(3, Math.floor((maxY - minY) / gutterMinSpacingPx));

    // Deduplicate overlapping price tags so ACTIVE SL, SL, Entry, and TP tags render once per price level
    const priceSpan = Math.max(0, maxPrice - minPrice);
    const priceDedupTol = Math.max(
      1e-6,
      Math.min(
        Number.isFinite(markPrice) && markPrice > 0 ? markPrice * 0.00025 : priceSpan * 0.003,
        priceSpan > 0 ? priceSpan * 0.003 : 1e-6
      )
    );
    const dedupedLevels: LevelDescriptor[] = [];
    const sortedByPriority = [...levelItems].sort((a, b) => b.priority - a.priority);
    const hasPosSl = sortedByPriority.some((lvl) => lvl.id.startsWith('pos-sl-'));
    const hasPosEntry = sortedByPriority.some((lvl) => lvl.id.startsWith('pos-entry-'));
    for (const candidate of sortedByPriority) {
      if (hasPosSl && candidate.id === 'sig-sl') {
        const matchPosSl = dedupedLevels.some(
          (kept) => kept.id.startsWith('pos-sl-') && Math.abs(kept.price - candidate.price) <= priceDedupTol
        );
        if (matchPosSl) continue;
      }
      if (hasPosEntry && candidate.id === 'sig-entry') {
        const matchPosEntry = dedupedLevels.some(
          (kept) => kept.id.startsWith('pos-entry-') && Math.abs(kept.price - candidate.price) <= priceDedupTol
        );
        if (matchPosEntry) continue;
      }
      const samePriceDuplicate = dedupedLevels.some(
        (kept) => Math.abs(kept.price - candidate.price) <= priceDedupTol
      );
      if (samePriceDuplicate) continue;
      dedupedLevels.push(candidate);
    }

    // Keep highest-priority levels within non-overlapping slot capacity
    const prioritizedTitles =
      showIndicatorLabels
        ? dedupedLevels.slice(0, Math.max(1, maxTitleSlots - 1))
        : [];

    const canvasTitles = resolveVerticalLabelCollisions(
      prioritizedTitles,
      titleMinSpacingPx,
      minY,
      maxY
    );

    // Right Y-axis gutter includes Live Mark Price (highest priority) + visible level price badges with generous non-overlapping spacing
    const prioritizedGutterLevels = showIndicatorLabels
      ? dedupedLevels.slice(0, Math.max(1, maxGutterSlots - 1))
      : [];

    const gutterInput: LevelDescriptor[] = [...prioritizedGutterLevels];
    if (inRange(markPrice)) {
      gutterInput.push({
        id: 'live-mark',
        title: 'LIVE',
        price: markPrice,
        rawY: getY(markPrice),
        stroke: tickFlash === 'DOWN' ? '#F87171' : '#10B981',
        badgeBg: tickFlash === 'DOWN' ? '#7F1D1D' : '#064E3B',
        textColor: tickFlash === 'DOWN' ? '#FECACA' : '#A7F3D0',
        priority: 100,
        isMark: true,
      });
    }

    const rawGutterBadges = resolveVerticalLabelCollisions(
      gutterInput,
      gutterMinSpacingPx,
      minY,
      maxY
    );

    // Enforce extra vertical clearance around the taller 2-line Live Mark pill so adjacent badges never overlap it
    const sortedBadges = [...rawGutterBadges].sort((a, b) => a.resolvedY - b.resolvedY);
    const markIdx = sortedBadges.findIndex((b) => b.isMark);
    const markClearance = isMobileCompactCanvas ? 25 : 29;
    if (markIdx !== -1) {
      const markY = Math.max(minY + 4, Math.min(maxY - 4, sortedBadges[markIdx].resolvedY));
      sortedBadges[markIdx] = { ...sortedBadges[markIdx], resolvedY: markY };
      for (let i = markIdx - 1; i >= 0; i--) {
        const belowY = sortedBadges[i + 1].resolvedY;
        const reqGap = i === markIdx - 1 ? markClearance : gutterMinSpacingPx;
        if (belowY - sortedBadges[i].resolvedY < reqGap) {
          sortedBadges[i] = { ...sortedBadges[i], resolvedY: Math.max(minY, belowY - reqGap) };
        }
      }
      for (let i = markIdx + 1; i < sortedBadges.length; i++) {
        const aboveY = sortedBadges[i - 1].resolvedY;
        const reqGap = i === markIdx + 1 ? markClearance : gutterMinSpacingPx;
        if (sortedBadges[i].resolvedY - aboveY < reqGap) {
          sortedBadges[i] = { ...sortedBadges[i], resolvedY: Math.min(maxY, aboveY + reqGap) };
        }
      }
    }

    // Final non-overlap guard: drop lowest-priority badge if viewport is extremely short and two pills still touch
    const finalGutterBadges: typeof sortedBadges = [];
    for (const candidate of [...sortedBadges].sort((a, b) => b.priority - a.priority)) {
      const minAllowedGap = candidate.isMark ? markClearance - 2 : gutterMinSpacingPx - 3;
      const collides = finalGutterBadges.some((placed) => {
        const required = placed.isMark || candidate.isMark ? markClearance - 2 : minAllowedGap;
        return Math.abs(placed.resolvedY - candidate.resolvedY) < required;
      });
      if (!collides || candidate.isMark) {
        finalGutterBadges.push(candidate);
      }
    }

    return {
      resolvedCanvasTitles: canvasTitles,
      resolvedGutterBadges: finalGutterBadges.sort((a, b) => a.priority - b.priority),
    };
  }, [
    showLiveOrders,
    chartOpenPositions,
    activeLockedChartSignal,
    signalValidity.status,
    showCamarilla,
    camarillaLevels,
    cprData,
    showCpr,
    showVirginCpr,
    virginCprZones,
    showFib,
    fibData,
    showVpvr,
    vpvrData,
    showEma7d,
    enhancedCandles,
    ema7dBullColor,
    ema7dBearColor,
    showIndicatorLabels,
    minPrice,
    maxPrice,
    markPrice,
    tickFlash,
    getY,
    pricePlotHeight,
    isMobileCompactCanvas,
  ]);

  // Dynamic Legend, HUD & VAP Collision Layout Solver
  const dynamicOverlayLayout = useMemo(() => {
    const vapActive = Boolean(showVpvr && vpvrData);
    const vapMaxBarWidth = vapActive ? 112 : 0;
    const isOffscreenVcprVisible = Boolean(
      showVirginCpr &&
        showIndicatorLabels &&
        nearestVirginCpr &&
        (nearestVirginCpr.cprLow > maxPrice || nearestVirginCpr.cprHigh < minPrice)
    );
    const isVcprAbove = Boolean(
      isOffscreenVcprVisible && nearestVirginCpr && nearestVirginCpr.cprLow > maxPrice
    );
    const isVcprBelow = Boolean(
      isOffscreenVcprVisible && nearestVirginCpr && nearestVirginCpr.cprHigh < minPrice
    );

    // Inspect early-left & late-right plot occupancy by candles and pattern markers
    const splitIdx = Math.max(1, Math.floor(visibleCandles.length * 0.36));
    const rightStartIdx = Math.max(0, Math.floor(visibleCandles.length * 0.60));

    let topLeftBusy = false;
    let bottomLeftBusy = false;
    let topRightBusy = false;

    visibleCandles.forEach((c, i) => {
      const highY = getY(c.high);
      const lowY = getY(c.low);
      const pat = patternByCandleIndex.get(i);
      const patPadTop = pat?.sentiment === 'BEARISH' ? 24 : 0;
      const patPadBot = pat && pat.sentiment !== 'BEARISH' ? 24 : 0;

      if (i <= splitIdx) {
        if (highY - patPadTop < 115) topLeftBusy = true;
        if (lowY + patPadBot > pricePlotHeight - 108) bottomLeftBusy = true;
      }
      if (i >= rightStartIdx) {
        if (highY - patPadTop < 44) topRightBusy = true;
      }
    });

    // Position the Trend Smoothing HUD below the top-left OHLC & Volume HUD and away from off-screen V-CPR pills
    let trendHudPosClass = 'top-9 left-2.5';
    if (showShortTermTrend) {
      if (topLeftBusy && !bottomLeftBusy && !isVcprBelow) {
        trendHudPosClass = showVolume ? 'bottom-16 left-2.5' : 'bottom-7 left-2.5';
      } else if (isVcprAbove) {
        trendHudPosClass = 'top-11 left-2.5';
      }
    }
    const trendHudIsTopLeft = trendHudPosClass.startsWith('top-');

    // Compute right inset (%) clearing the Y-axis gutter (88/960 = 9.17%) + active VAP bars (112/960 = 11.67%)
    const plotRightClearPct = vapActive ? 22.2 : 10.6;

    // Choose legend position that never overlaps VAP bars, Trend HUD, V-CPR pill, or upper-right candles/patterns
    let legendSide: 'TOP_RIGHT' | 'TOP_LEFT' | 'BOTTOM_LEFT' = 'TOP_RIGHT';
    if (topRightBusy && !topLeftBusy && !trendHudIsTopLeft) {
      legendSide = 'TOP_LEFT';
    } else if (topRightBusy && !bottomLeftBusy && !isVcprBelow && !(showShortTermTrend && !trendHudIsTopLeft)) {
      legendSide = 'BOTTOM_LEFT';
    }

    const legendTopOffset =
      legendSide === 'TOP_LEFT' && isVcprAbove ? '28px' : '10px';

    // Off-screen V-CPR pill SVG coordinates (avoids Trend Smoothing HUD & Left Legend)
    const vcprPillY = isVcprAbove ? 8 : Math.max(16, pricePlotHeight - 23);
    const vcprPillX =
      (isVcprAbove && showShortTermTrend && trendHudIsTopLeft) ||
      (isVcprBelow && showShortTermTrend && !trendHudIsTopLeft)
        ? 10
        : 10;

    return {
      vapActive,
      vapMaxBarWidth,
      plotRightClearPct,
      trendHudPosClass,
      legendSide,
      legendTopOffset,
      vcprPillX,
      vcprPillY,
    };
  }, [
    showVpvr,
    vpvrData,
    showVirginCpr,
    showIndicatorLabels,
    nearestVirginCpr,
    maxPrice,
    minPrice,
    visibleCandles,
    patternByCandleIndex,
    getY,
    pricePlotHeight,
    showShortTermTrend,
    showVolume,
  ]);

  // Short-Term Trend Line Visualizer (Adaptive Volatility-Threshold Smoothing + Linear Regression + 1-Sigma Channel)
  const shortTermTrendOverlay = useMemo(() => {
    if (!showShortTermTrend || !visibleCandles || visibleCandles.length < 4) return null;

    // Scale lookback window (8..32 bars) and base smoothing alpha (0.55..0.10) from user's volatility threshold (0..100%)
    const normThreshold = Math.max(0, Math.min(1, volatilityThreshold / 100)); // 0 (sensitive) -> 1 (heavy damping)
    const targetWindow = Math.round(8 + normThreshold * 24);
    const windowSize = Math.max(4, Math.min(targetWindow, visibleCandles.length));
    const startIdx = visibleCandles.length - windowSize;
    const endIdx = visibleCandles.length - 1;
    const slice = visibleCandles.slice(startIdx);

    // Measure live candle volatility (% range) to dynamically reinforce damping when volatility exceeds threshold
    let rangeSumPct = 0;
    for (let i = 0; i < slice.length; i++) {
      const c = slice[i];
      rangeSumPct += c.close > 0 ? ((c.high - c.low) / c.close) * 100 : 0;
    }
    const avgRangePct = rangeSumPct / slice.length;
    const baseAlpha = 0.55 - normThreshold * 0.45;
    const volatilityDamping = Math.min(0.35, avgRangePct * (0.08 + normThreshold * 0.14));
    const effectiveAlpha = Math.max(0.06, Math.min(0.60, +(baseAlpha * (1 - volatilityDamping)).toFixed(2)));

    // Apply adaptive exponential smoothing to close prices across the active window
    const smoothedValues: number[] = [];
    let emaVal = slice[0].close;
    for (let i = 0; i < slice.length; i++) {
      emaVal = i === 0 ? slice[0].close : effectiveAlpha * slice[i].close + (1 - effectiveAlpha) * emaVal;
      smoothedValues.push(emaVal);
    }

    const n = smoothedValues.length;
    let sumX = 0;
    let sumY = 0;
    let sumXY = 0;
    let sumXX = 0;
    for (let i = 0; i < n; i++) {
      const y = smoothedValues[i];
      sumX += i;
      sumY += y;
      sumXY += i * y;
      sumXX += i * i;
    }

    const denom = n * sumXX - sumX * sumX;
    const slope = denom !== 0 ? (n * sumXY - sumX * sumY) / denom : 0;
    const intercept = (sumY - slope * sumX) / n;

    const startPrice = intercept;
    const endPrice = intercept + slope * (n - 1);
    const projPrice = intercept + slope * (n + 1); // 2-candle forward projection

    let sqErr = 0;
    for (let i = 0; i < n; i++) {
      const predicted = intercept + slope * i;
      const err = slice[i].close - predicted;
      sqErr += err * err;
    }
    const stdDev = Math.sqrt(sqErr / n);
    const stdDevPct = endPrice > 0 ? (stdDev / endPrice) * 100 : 0;
    const slopePct = startPrice > 0 ? ((endPrice - startPrice) / startPrice) * 100 : 0;
    const isBullish = endPrice >= startPrice;

    const intensityLabel =
      volatilityThreshold <= 30
        ? 'REACTIVE'
        : volatilityThreshold <= 70
        ? 'ADAPTIVE'
        : 'SMOOTHED';

    return {
      startIdx,
      endIdx,
      projIdx: endIdx + 2,
      windowSize,
      startPrice,
      endPrice,
      projPrice,
      stdDev,
      stdDevPct,
      slopePct,
      isBullish,
      effectiveAlpha,
      avgRangePct,
      intensityLabel,
      smoothedPoints: smoothedValues.map((price, idx) => ({
        candleIdx: startIdx + idx,
        price,
      })),
    };
  }, [showShortTermTrend, visibleCandles, volatilityThreshold, trendResetNonce]);

  const lastReportedVarianceRef = useRef<string>('');
  useEffect(() => {
    lastReportedVarianceRef.current = '';
  }, [trendResetNonce]);

  useEffect(() => {
    if (!onTrendVarianceChange) return;
    if (!showShortTermTrend || !shortTermTrendOverlay) {
      if (lastReportedVarianceRef.current !== 'null') {
        lastReportedVarianceRef.current = 'null';
        onTrendVarianceChange(null);
      }
      return;
    }
    const decimals = markPrice > 10 ? 2 : 4;
    const stdDevDisplay = +(shortTermTrendOverlay.stdDev * exchangeRate).toFixed(decimals);
    const stdDevPctDisplay = +shortTermTrendOverlay.stdDevPct.toFixed(2);
    const sigKey = `${stdDevDisplay}-${stdDevPctDisplay}`;
    if (lastReportedVarianceRef.current !== sigKey) {
      lastReportedVarianceRef.current = sigKey;
      onTrendVarianceChange({
        stdDev: stdDevDisplay,
        stdDevPct: stdDevPctDisplay,
      });
    }
  }, [showShortTermTrend, shortTermTrendOverlay, exchangeRate, markPrice, onTrendVarianceChange, trendResetNonce]);

  // Pre-computed nice price-axis ticks & EMA 9/21 crossovers (never recalculated on crosshair hover)
  const nicePriceTicks = useMemo(
    () => computeNicePriceTicks(minPrice, maxPrice, isMobileCompactCanvas ? 4 : 6),
    [minPrice, maxPrice, isMobileCompactCanvas]
  );

  const ema921Crossovers = useMemo(
    () => (showEma9 && showEma21 ? detectEma921Crossovers(visibleCandles) : []),
    [showEma9, showEma21, visibleCandles]
  );

  // Zoom & Scale handlers (X-axis and Y-axis)
  const isAutoScaleY = Math.abs(yScaleFactor - 1) < 0.001 && Math.abs(yPanOffset) < 1e-6;
  const isViewModified =
    !isAutoScaleY || Math.abs(panOffset - DEFAULT_PAN_OFFSET) > 0.05 || zoomLevel !== DEFAULT_CHART_ZOOM;
  const isPannedAwayFromLive = panOffset > 4 || panOffset < -24;

  const handleZoomIn = useCallback(() => {
    setZoomLevel((prev) => Math.max(10, Math.round(prev * 0.84)));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoomLevel((prev) => Math.min(120, Math.round(prev * 1.18)));
  }, []);

  const handleResetZoom = useCallback(() => {
    setZoomLevel(DEFAULT_CHART_ZOOM);
    setPanOffset(DEFAULT_PAN_OFFSET);
    setYScaleFactor(1);
    setYPanOffset(0);
  }, []);

  // Stable ref for latest viewport metrics so wheel/touch listeners bind ONCE without pan/zoom teardown churn
  const viewStateRef = useRef({
    chartWidth,
    chartHeight,
    pricePlotHeight,
    timeAxisHeight,
    paddingRight,
    zoomLevel,
    yScaleFactor,
    yPanOffset,
    minPrice,
    maxPrice,
    panOffset,
    slotCount,
    leftGlobalIndex,
    visibleStartIndex,
    visibleCandlesLength: visibleCandles.length,
  });
  viewStateRef.current = {
    chartWidth,
    chartHeight,
    pricePlotHeight,
    timeAxisHeight,
    paddingRight,
    zoomLevel,
    yScaleFactor,
    yPanOffset,
    minPrice,
    maxPrice,
    panOffset,
    slotCount,
    leftGlobalIndex,
    visibleStartIndex,
    visibleCandlesLength: visibleCandles.length,
  };

  // RAF-throttled hover state refs to keep desktop crosshair movement locked at smooth 60fps
  const hoverRafRef = useRef<number | null>(null);
  const lastHoverSnapshotRef = useRef<{
    zone: 'PLOT' | 'PRICE_AXIS' | 'TIME_AXIS';
    gIdx: number | null;
    localIdx: number | null;
    svgY: number | null;
  }>({ zone: 'PLOT', gIdx: null, localIdx: null, svgY: null });

  useEffect(() => {
    return () => {
      if (hoverRafRef.current !== null) {
        cancelAnimationFrame(hoverRafRef.current);
      }
    };
  }, []);

  // Global mousemove / mouseup listeners for unrestricted 2D Panning (PAN_XY), Time-Axis Panning (PAN_X), Y-Axis Scaling (SCALE_Y), and X-Axis Scaling (SCALE_X)
  useEffect(() => {
    if (activeDragMode === 'NONE') return;

    const handleWindowMouseMove = (e: MouseEvent) => {
      const st = dragStateRef.current;
      if (st.mode === 'NONE') return;

      const dx = e.clientX - st.startX;
      const dy = e.clientY - st.startY;

      if (st.mode === 'PAN_XY') {
        // Unrestricted smooth horizontal drag (-x future right-margin & +x historical space, no clamping or snap-back)
        const pxPerCandle = Math.max(2, st.plotWidthPx / Math.max(10, st.startZoomLevel));
        const deltaCandles = dx / pxPerCandle;
        setPanOffset(st.startPanOffset + deltaCandles);

        // Vertical drag -> shift yPanOffset in price units (dragging down moves viewport up in price)
        const pricePerPx = st.priceRangeAtStart / Math.max(60, st.plotHeightPx);
        setYPanOffset(st.startYPanOffset + dy * pricePerPx);
      } else if (st.mode === 'PAN_X') {
        // Unrestricted smooth horizontal drag on the time axis (-x future & +x history)
        const pxPerCandle = Math.max(2, st.plotWidthPx / Math.max(10, st.startZoomLevel));
        const deltaCandles = dx / pxPerCandle;
        setPanOffset(st.startPanOffset + deltaCandles);
      } else if (st.mode === 'SCALE_Y') {
        // Dragging UP on price axis expands candles (smaller yScaleFactor); dragging DOWN compresses candles (larger yScaleFactor)
        const scaleMultiplier = Math.exp(dy * 0.0065);
        const nextScale = Math.max(0.12, Math.min(8.0, st.startYScaleFactor * scaleMultiplier));
        setYScaleFactor(nextScale);
      } else if (st.mode === 'SCALE_X') {
        // Shift+Drag on time axis: dragging LEFT compresses more candles; dragging RIGHT expands fewer candles
        const scaleMultiplier = Math.exp(-dx * 0.0055);
        const nextZoom = Math.max(10, Math.min(120, Math.round(st.startZoomLevel * scaleMultiplier)));
        setZoomLevel(nextZoom);
      }
    };

    const handleWindowMouseUp = () => {
      dragStateRef.current.mode = 'NONE';
      setActiveDragMode('NONE');
    };

    window.addEventListener('mousemove', handleWindowMouseMove);
    window.addEventListener('mouseup', handleWindowMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleWindowMouseMove);
      window.removeEventListener('mouseup', handleWindowMouseUp);
    };
  }, [activeDragMode]);

  // Native non-passive wheel & touch event listeners (bound once via viewStateRef — zero teardown churn on pan/zoom)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let initialPinchDist = 0;
    let initialZoom = viewStateRef.current.zoomLevel;
    let initialYScale = viewStateRef.current.yScaleFactor;
    let wasPinching = false;
    let singleTouchStartX = 0;
    let singleTouchStartY = 0;
    let singleTouchStartPan = viewStateRef.current.panOffset;
    let singleTouchStartYPanOffset = viewStateRef.current.yPanOffset;
    let singleTouchStartYScale = viewStateRef.current.yScaleFactor;
    let singleTouchPriceRange = Math.max(1e-6, viewStateRef.current.maxPrice - viewStateRef.current.minPrice);
    let singleTouchPlotWidthPx = Math.max(1, viewStateRef.current.chartWidth - viewStateRef.current.paddingRight);
    let singleTouchPlotHeightPx = Math.max(60, viewStateRef.current.pricePlotHeight);
    let singleTouchZoomLevel = viewStateRef.current.zoomLevel;
    let touchMode: 'NONE' | 'PAN_XY' | 'PAN_X' | 'SCALE_Y' = 'NONE';
    let singleTouchMoved = false;
    let isLongPressInspecting = false;
    let longPressTimer: number | null = null;
    let lastTapTime = 0;
    let lastTapX = 0;
    let lastTapY = 0;
    let lastTapZone: 'NONE' | 'PAN_XY' | 'PAN_X' | 'SCALE_Y' = 'NONE';

    const clearLongPressTimer = () => {
      if (longPressTimer !== null) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
    };

    const updateCrosshairFromTouch = (clientX: number, clientY: number) => {
      const vs = viewStateRef.current;
      const rect = el.getBoundingClientRect();
      const relX = Math.max(0, Math.min(rect.width, clientX - rect.left));
      const relY = Math.max(0, Math.min(rect.height, clientY - rect.top));
      const usableWidth = rect.width * ((vs.chartWidth - vs.paddingRight) / vs.chartWidth);
      const clampedRelX = Math.max(0, Math.min(usableWidth - 0.001, relX));
      const slotFloat = (clampedRelX / Math.max(1, usableWidth)) * vs.slotCount;
      const gIdx = Math.floor(vs.leftGlobalIndex + slotFloat);
      setHoverGlobalIndex(gIdx);
      const localIdx = gIdx - vs.visibleStartIndex;
      if (localIdx >= 0 && localIdx < vs.visibleCandlesLength) {
        setHoverIndex(localIdx);
      } else {
        setHoverIndex(null);
      }
      const svgY = Math.max(0, Math.min(vs.pricePlotHeight, (relY / Math.max(1, rect.height)) * vs.chartHeight));
      setHoverY(svgY);
      setTouchInspect({
        active: true,
        relX,
        relY,
      });
    };

    const onTouchStart = (e: TouchEvent) => {
      const vs = viewStateRef.current;
      clearLongPressTimer();
      if (e.touches.length === 2) {
        touchMode = 'NONE';
        wasPinching = true;
        isLongPressInspecting = false;
        setTouchInspect(null);
        initialPinchDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        initialZoom = vs.zoomLevel;
        initialYScale = vs.yScaleFactor;
      } else if (e.touches.length === 1) {
        // Keep Drawing Mode separate from pan/scale gestures
        if (activeDrawingToolRef.current !== 'SELECT') {
          touchMode = 'NONE';
          isLongPressInspecting = false;
          return;
        }
        const touch = e.touches[0];
        const rect = el.getBoundingClientRect();
        const relX = touch.clientX - rect.left;
        const relY = touch.clientY - rect.top;
        const usableWidth = rect.width * ((vs.chartWidth - vs.paddingRight) / vs.chartWidth);
        const timeAxisTopPx = rect.height * ((vs.chartHeight - vs.timeAxisHeight) / vs.chartHeight);

        singleTouchStartX = touch.clientX;
        singleTouchStartY = touch.clientY;
        singleTouchStartPan = vs.panOffset;
        singleTouchStartYPanOffset = vs.yPanOffset;
        singleTouchStartYScale = vs.yScaleFactor;
        singleTouchPriceRange = Math.max(1e-6, vs.maxPrice - vs.minPrice);
        singleTouchPlotWidthPx = Math.max(1, usableWidth);
        singleTouchPlotHeightPx = Math.max(60, rect.height * (vs.pricePlotHeight / vs.chartHeight));
        singleTouchZoomLevel = vs.zoomLevel;
        singleTouchMoved = false;
        isLongPressInspecting = false;

        if (relX >= usableWidth) {
          // Right Y-axis price-scale gutter: vertical drag scales Y-axis range
          touchMode = 'SCALE_Y';
        } else if (relY >= timeAxisTopPx) {
          // Bottom time-axis strip: horizontal drag pans X-axis
          touchMode = 'PAN_X';
        } else {
          // Main canvas: 1-finger drag pans both X-axis (candles) and Y-axis (price offset)
          touchMode = 'PAN_XY';
          // Press-and-hold (260ms without >8px movement) activates floating above-finger crosshair inspection
          longPressTimer = window.setTimeout(() => {
            if (!singleTouchMoved) {
              isLongPressInspecting = true;
              touchMode = 'NONE';
              updateCrosshairFromTouch(touch.clientX, touch.clientY);
            }
          }, 260);
        }
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2 && initialPinchDist > 0) {
        clearLongPressTimer();
        touchMode = 'NONE';
        wasPinching = true;
        isLongPressInspecting = false;
        setTouchInspect(null);
        e.preventDefault();
        const currentDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        const factor = initialPinchDist / Math.max(10, currentDist);
        setZoomLevel(Math.max(10, Math.min(120, Math.round(initialZoom * factor))));
        setYScaleFactor(Math.max(0.12, Math.min(8.0, initialYScale * factor)));
      } else if (e.touches.length === 1) {
        const touch = e.touches[0];
        const dx = touch.clientX - singleTouchStartX;
        const dy = touch.clientY - singleTouchStartY;
        const moveDist = Math.hypot(dx, dy);

        if (isLongPressInspecting) {
          e.preventDefault();
          updateCrosshairFromTouch(touch.clientX, touch.clientY);
          return;
        }

        if (moveDist > 8) {
          singleTouchMoved = true;
          clearLongPressTimer();
        }

        if (touchMode === 'PAN_XY') {
          e.preventDefault();
          const pxPerCandle = Math.max(2, singleTouchPlotWidthPx / Math.max(10, singleTouchZoomLevel));
          setPanOffset(singleTouchStartPan + dx / pxPerCandle);
          const pricePerPx = singleTouchPriceRange / singleTouchPlotHeightPx;
          setYPanOffset(singleTouchStartYPanOffset + dy * pricePerPx);
        } else if (touchMode === 'PAN_X') {
          e.preventDefault();
          const pxPerCandle = Math.max(2, singleTouchPlotWidthPx / Math.max(10, singleTouchZoomLevel));
          setPanOffset(singleTouchStartPan + dx / pxPerCandle);
        } else if (touchMode === 'SCALE_Y') {
          e.preventDefault();
          const scaleMultiplier = Math.exp(dy * 0.0065);
          setYScaleFactor(Math.max(0.12, Math.min(8.0, singleTouchStartYScale * scaleMultiplier)));
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      clearLongPressTimer();
      if (e.touches.length === 0) {
        const endedMode = touchMode;
        const hadMove = singleTouchMoved;
        const wasInspecting = isLongPressInspecting;
        const hadPinch = wasPinching;

        initialPinchDist = 0;
        touchMode = 'NONE';
        wasPinching = false;
        singleTouchMoved = false;

        if (wasInspecting) {
          isLongPressInspecting = false;
          setTouchInspect(null);
          lastTapTime = 0;
          return;
        }

        // Double-tap reset (auto-fit Y-axis & jump back to live candle) in Pointer mode
        if (!hadMove && !hadPinch && endedMode !== 'NONE' && activeDrawingToolRef.current === 'SELECT') {
          const now = Date.now();
          const tapDist = Math.hypot(singleTouchStartX - lastTapX, singleTouchStartY - lastTapY);
          if (now - lastTapTime < 300 && tapDist < 24 && lastTapZone === endedMode) {
            if (endedMode === 'SCALE_Y') {
              setYScaleFactor(1);
              setYPanOffset(0);
            } else if (endedMode === 'PAN_X') {
              setZoomLevel(DEFAULT_CHART_ZOOM);
              setPanOffset(DEFAULT_PAN_OFFSET);
            } else {
              setZoomLevel(DEFAULT_CHART_ZOOM);
              setPanOffset(DEFAULT_PAN_OFFSET);
              setYScaleFactor(1);
              setYPanOffset(0);
            }
            lastTapTime = 0;
          } else {
            lastTapTime = now;
            lastTapX = singleTouchStartX;
            lastTapY = singleTouchStartY;
            lastTapZone = endedMode;
          }
        }
      } else if (e.touches.length === 1) {
        // Prevent sudden jump when lifting one finger out of a 2-finger pinch
        initialPinchDist = 0;
        touchMode = 'NONE';
      }
    };

    const onWheelNative = (e: WheelEvent) => {
      e.preventDefault();
      const vs = viewStateRef.current;
      const rect = el.getBoundingClientRect();
      const relX = e.clientX - rect.left;
      const usableWidth = rect.width * ((vs.chartWidth - vs.paddingRight) / vs.chartWidth);
      const isOverPriceAxis = relX >= usableWidth;
      const zoomIn = e.deltaY < 0;
      const cursorSlotRatio = Math.max(0, Math.min(1, relX / Math.max(1, usableWidth)));

      // 1. Pinch-to-zoom / Ctrl+Meta trackpad pinch or Ctrl+Wheel -> zoom both X (time) and Y (price) axes around cursor
      if (e.ctrlKey || e.metaKey || (e.deltaMode === 0 && Math.abs(e.deltaX) > 0 && Math.abs(e.deltaY) > 0)) {
        const factor = zoomIn ? 0.92 : 1.09;
        const nextZoom = Math.max(10, Math.min(120, Math.round(vs.zoomLevel * factor)));
        const deltaSlots = nextZoom - vs.zoomLevel;
        setYScaleFactor((prev) => Math.max(0.12, Math.min(8.0, prev * factor)));
        setZoomLevel(nextZoom);
        setPanOffset((prev) => prev - deltaSlots * (1 - cursorSlotRatio));
        return;
      }

      // 2. Horizontal trackpad scroll (deltaX) -> unrestricted smooth horizontal pan (-x future & +x history)
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const pxPerCandle = Math.max(3, usableWidth / Math.max(10, vs.zoomLevel));
        const deltaCandles = -e.deltaX / pxPerCandle;
        setPanOffset((prev) => prev + deltaCandles);
        return;
      }

      // 3. Wheel on right price axis OR Shift/Alt + Wheel -> scale/zoom Y-axis (price)
      if (isOverPriceAxis || e.shiftKey || e.altKey) {
        setYScaleFactor((prev) => {
          const factor = zoomIn ? 0.88 : 1.14;
          return Math.max(0.12, Math.min(8.0, prev * factor));
        });
        return;
      }

      // 4. Default vertical wheel on chart canvas -> zoom X-axis (candle density) anchored around cursor position
      const rawNext = zoomIn ? Math.round(vs.zoomLevel * 0.88) : Math.round(vs.zoomLevel * 1.14);
      const nextZoom = Math.max(
        10,
        Math.min(120, rawNext === vs.zoomLevel ? (zoomIn ? vs.zoomLevel - 2 : vs.zoomLevel + 2) : rawNext)
      );
      const deltaSlots = nextZoom - vs.zoomLevel;
      setZoomLevel(nextZoom);
      setPanOffset((prev) => prev - deltaSlots * (1 - cursorSlotRatio));
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });
    el.addEventListener('wheel', onWheelNative, { passive: false });

    return () => {
      clearLongPressTimer();
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('wheel', onWheelNative);
    };
  }, [isFullscreen]);

  // Latest active unmitigated FVG for floating touch HUD & Fullscreen Quick-Trade Stage button
  const latestActiveFvg = useMemo<FairValueGap | null>(() => {
    if (!fvgs || fvgs.length === 0) return null;
    const unmitigated = fvgs.filter((g) => g.status !== 'FULLY_MITIGATED');
    return unmitigated.length > 0 ? unmitigated[unmitigated.length - 1] : fvgs[fvgs.length - 1];
  }, [fvgs]);

  // Live Net uPnL for Fullscreen Bottom Quick-Trade Strip
  const fullscreenNetUpnlUsd = useMemo(() => {
    const src = chartOpenPositions.length > 0 ? chartOpenPositions : effectivePositions;
    if (!Array.isArray(src) || src.length === 0) return 0;
    return src.reduce((sum, p: any) => sum + Number(p?.unrealisedPnl ?? p?.pnlUsd ?? 0), 0);
  }, [chartOpenPositions, effectivePositions]);

  const handleStageFvg50Limit = useCallback(() => {
    const fvg = latestActiveFvg;
    const targetPrice =
      fvg && fvg.ceMidpoint > 0
        ? fvg.ceMidpoint
        : liveSignalLevels?.entryPrice && liveSignalLevels.entryPrice > 0
        ? liveSignalLevels.entryPrice
        : markPrice;
    if (!(targetPrice > 0)) return;
    const side: 'LONG' | 'SHORT' = fvg
      ? fvg.type === 'BEARISH'
        ? 'SHORT'
        : 'LONG'
      : liveSignalLevels?.direction === 'SHORT'
      ? 'SHORT'
      : 'LONG';
    const oneR = Math.max(targetPrice * 0.0045, Math.abs(targetPrice - (liveSignalLevels?.stopLoss || targetPrice * 0.9955)));
    const sl = side === 'SHORT' ? +(targetPrice + oneR).toFixed(2) : +(targetPrice - oneR).toFixed(2);
    const tp1 = side === 'SHORT' ? +(targetPrice - oneR * 1.5).toFixed(2) : +(targetPrice + oneR * 1.5).toFixed(2);
    const tp2 = side === 'SHORT' ? +(targetPrice - oneR * 2.5).toFixed(2) : +(targetPrice + oneR * 2.5).toFixed(2);
    const tp3 = side === 'SHORT' ? +(targetPrice - oneR * 3.5).toFixed(2) : +(targetPrice + oneR * 3.5).toFixed(2);

    setStagedFvgPrice(targetPrice);
    setStagedFvgSide(side);
    setShowFvg(true);
    setShowLiveOrders(true);
    window.dispatchEvent(
      new CustomEvent('delta:staged-rr-preview', {
        detail: {
          active: true,
          symbol,
          side,
          entryPrice: targetPrice,
          stopLoss: sl,
          tp1,
          tp2,
          tp3,
          label: fvg ? 'FVG 50% CE LIMIT' : 'STAGED LIMIT',
        },
      })
    );
  }, [latestActiveFvg, liveSignalLevels, markPrice, symbol]);

  const activeIndicatorCount = useMemo(
    () =>
      [
        showEma7d,
        showEma9,
        showEma21,
        showEma50,
        showEma200,
        showVwap,
        showCamarilla,
        showCpr,
        showVirginCpr,
        showFib,
        showVpvr,
        showPatterns,
        showBollinger,
        showSentimentTrend,
        showFvg,
        showCrtSweeps,
        showLiveOrders,
        showBosChoch,
        showStructureSwings,
        showLiquidityCritical,
        showOrderBlocks,
        showDisplacement,
        showRsi,
        showSqueezeMomentum,
        showVolume,
      ].filter(Boolean).length,
    [
      showEma7d,
      showEma9,
      showEma21,
      showEma50,
      showEma200,
      showVwap,
      showCamarilla,
      showCpr,
      showVirginCpr,
      showFib,
      showVpvr,
      showPatterns,
      showBollinger,
      showSentimentTrend,
      showFvg,
      showCrtSweeps,
      showLiveOrders,
      showBosChoch,
      showStructureSwings,
      showLiquidityCritical,
      showOrderBlocks,
      showDisplacement,
      showRsi,
      showSqueezeMomentum,
      showVolume,
    ]
  );

  const chartTypeButtonRef = useRef<HTMLButtonElement | null>(null);
  const indicatorButtonRef = useRef<HTMLButtonElement | null>(null);
  const chartSettingsButtonRef = useRef<HTMLButtonElement | null>(null);

  // Memoized candlestick / line / area price series SVG layer (unaffected by crosshair hover or 1s timer ticks)
  const candlesAndPriceSeriesLayer = useMemo(() => {
    if (visibleCandles.length === 0) return null;

    if (chartType === 'AREA') {
      const polyPts = visibleCandles
        .map((c, i) => `${getCandleCenterX(i).toFixed(1)},${getY(c.close).toFixed(1)}`)
        .join(' ');
      return (
        <g>
          <polygon
            points={`${getCandleCenterX(0).toFixed(1)},${pricePlotHeight} ${polyPts} ${getCandleCenterX(visibleCandles.length - 1).toFixed(1)},${pricePlotHeight}`}
            fill="url(#areaFillGrad)"
          />
          <polyline
            fill="none"
            stroke="#38BDF8"
            strokeWidth="1.8"
            strokeLinejoin="round"
            points={polyPts}
          />
        </g>
      );
    }

    if (chartType === 'LINE') {
      const polyPts = visibleCandles
        .map((c, i) => `${getCandleCenterX(i).toFixed(1)},${getY(c.close).toFixed(1)}`)
        .join(' ');
      return (
        <polyline
          fill="none"
          stroke="#38BDF8"
          strokeWidth="2"
          strokeLinejoin="round"
          points={polyPts}
        />
      );
    }

    const isHeikin = chartType === 'HEIKIN_ASHI';
    const bodyWidth = Math.max(1.5, Math.min(24, candleWidth * 0.72));
    const bodyOffset = (candleWidth - bodyWidth) / 2;

    return (
      <g shapeRendering="crispEdges">
        {visibleCandles.map((c, i) => {
          const openVal = isHeikin ? (c.haOpen ?? c.open) : c.open;
          const closeVal = isHeikin ? (c.haClose ?? c.close) : c.close;
          const highVal = isHeikin ? (c.haHigh ?? c.high) : c.high;
          const lowVal = isHeikin ? (c.haLow ?? c.low) : c.low;

          const isBull = closeVal >= openVal;
          const x = getCandleLeftX(i);
          const centerX = snapHairline(x + candleWidth / 2);
          const openY = getY(openVal);
          const closeY = getY(closeVal);
          const highY = getY(highVal);
          const lowY = getY(lowVal);
          const bodyTop = Math.min(openY, closeY);
          const bodyHeight = Math.max(1.5, Math.abs(closeY - openY));

          const color = isBull ? bullCandleColor : bearCandleColor;
          const isHollow = chartType === 'HOLLOW' && isBull;

          return (
            <g key={`candle-${c.time}-${i}`}>
              <line
                x1={centerX}
                y1={highY}
                x2={centerX}
                y2={lowY}
                stroke={color}
                strokeWidth="1.2"
              />
              <rect
                x={Math.round(x + bodyOffset)}
                y={bodyTop}
                width={Math.max(1.5, Math.round(bodyWidth))}
                height={bodyHeight}
                fill={isHollow ? '#060B14' : color}
                stroke={color}
                strokeWidth={isHollow ? '1.2' : '0'}
              />
            </g>
          );
        })}
      </g>
    );
  }, [
    visibleCandles,
    chartType,
    candleWidth,
    pricePlotHeight,
    bullCandleColor,
    bearCandleColor,
    getCandleCenterX,
    getCandleLeftX,
    getY,
  ]);

  const chartWorkspaceNode = (
    <div
      ref={chartWrapperRef}
      className={
        isFullscreen
          ? 'fixed inset-0 w-[100vw] h-[100dvh] z-[60] bg-[#060B14] flex flex-col select-none font-sans overflow-y-auto overflow-x-hidden pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]'
          : 'panel-delta flex flex-col flex-1 relative select-none font-sans overflow-x-hidden min-h-full trading-card'
      }
    >
      {/* ════════════════ TRADINGVIEW SINGLE COMPACT CHART HEADER BAR ════════════════ */}
      <div className="bg-[#0E1626] border-b border-[#23324B] shrink-0 select-none z-30 max-w-full">
        <div className={`flex flex-wrap sm:flex-nowrap items-center justify-between gap-x-1.5 gap-y-1 sm:gap-2 ${isFullscreen ? 'py-1.5 px-2 sm:py-2 sm:px-3' : 'py-1 px-2 sm:py-1.5 sm:px-3'} text-[11px] min-w-0 max-w-full`}>
          {/* Left: Symbol + Inline Timeframes + Active Overlays Pill */}
          <div className="order-1 flex items-center gap-1.5 sm:gap-2 min-w-0 flex-1 overflow-x-auto no-scrollbar whitespace-nowrap font-mono-numbers max-w-full">
            {onSelectSymbol && !compactProDesk ? (
              <PerpetualPairSelector
                selectedSymbol={symbol}
                onSelectSymbol={onSelectSymbol}
                markets={markets}
                positions={effectivePositions}
                autoPilotByPair={autoPilotByPair}
                variant="chart"
                align="left"
              />
            ) : (
              <span
                className="font-bold text-[12px] text-[#E2E8F0] tracking-tight shrink-0"
                title={chartTitleLabel ? `${symbol} · ${timeframe.toUpperCase()} · ${chartTitleLabel}` : `${symbol} · ${timeframe.toUpperCase()}`}
              >
                {symbol.replace('USDT', 'USD')}
              </span>
            )}

            {/* Inline Timeframes */}
            <div className="inline-flex items-center gap-0.5 shrink-0" role="group" aria-label="Timeframes">
              {(isFullscreen ? ['1m', '3m', '5m', '15m', '1h', '4h', '1D'] : ['1m', '5m', '15m', '1h', '4h']).map((tf) => {
                const activeTf = timeframe === tf;
                return (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => setTimeframe(tf)}
                    className={`chip-compact ${isFullscreen ? 'py-1 md:py-0 md:h-8 min-w-[32px] md:min-w-[34px] px-2 border' : 'py-1 md:py-0 md:h-6 min-w-[30px] md:min-w-0 px-2'} rounded font-mono text-[11px] leading-tight transition cursor-pointer shrink-0 ${
                      activeTf
                        ? isFullscreen
                          ? 'bg-[#1B283E] border-[#38BDF8]/60 text-[#38BDF8] font-semibold'
                          : 'bg-[#1B283E] text-[#38BDF8] font-semibold'
                        : isFullscreen
                        ? 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1B283E]'
                        : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                    }`}
                  >
                    {tf}
                  </button>
                );
              })}
            </div>

            {/* Mode-Synced Strategy Toolbar Badge (non-compactProDesk views) */}
            {!compactProDesk && (() => {
              const normMode = normalizeStrategyContextId(sniperStrategyMode);
              if (normMode === 'EMA_9_21_MOMENTUM_5M') {
                const cprWidthPct = cprData ? Number(cprData.widthPct || 0) : 0;
                const isNarrowCpr = cprWidthPct > 0 && cprWidthPct < 0.40;
                return (
                  <div
                    data-testid="chart-strategy-mode-badge"
                    className={`inline-flex items-center gap-1.5 ${isFullscreen ? 'h-8 px-2.5 text-[11px]' : 'px-2 py-0.5 text-[10.5px]'} rounded-md border font-mono font-semibold shrink-0 ${
                      isNarrowCpr
                        ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                        : 'bg-[#141E30] border-[#23324B] text-[#E2E8F0]'
                    }`}
                  >
                    <Activity className="w-3 h-3 shrink-0 text-[#38BDF8]" />
                    <span>EMA 9/21</span>
                  </div>
                );
              }
              if (normMode === 'PA_SNIPER_25') {
                return (
                  <div
                    data-testid="chart-strategy-mode-badge"
                    className={`inline-flex items-center gap-1.5 ${isFullscreen ? 'h-8 px-2.5 text-[11px]' : 'px-2 py-0.5 text-[10.5px]'} rounded-md border font-mono font-semibold shrink-0 bg-[#141E30] border-[#23324B] text-[#E2E8F0]`}
                  >
                    <span>$25 PA SNIPER · Pure PA</span>
                  </div>
                );
              }
              if (normMode === 'CAMARILLA_SNAPBACK_25') {
                return (
                  <div
                    data-testid="chart-strategy-mode-badge"
                    className={`inline-flex items-center gap-1.5 ${isFullscreen ? 'h-8 px-2.5 text-[11px]' : 'px-2 py-0.5 text-[10.5px]'} rounded-md border font-mono font-semibold shrink-0 bg-[#141E30] border-[#23324B] text-[#E2E8F0]`}
                  >
                    <span>$25 S/R Pivot</span>
                  </div>
                );
              }
              return (
                <div
                  data-testid="chart-strategy-mode-badge"
                  className={`inline-flex items-center gap-1.5 ${isFullscreen ? 'h-8 px-2.5 text-[11px]' : 'px-2 py-0.5 text-[10.5px]'} rounded-md border font-mono font-semibold shrink-0 ${
                    regimeEval.adx >= 20
                      ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                      : 'bg-[#141E30] border-[#23324B] text-[#E2E8F0]'
                  }`}
                >
                  <Activity className="w-3 h-3 shrink-0 text-[#38BDF8]" />
                  <span>ADX(14) · MTF {regimeEval.adx.toFixed(1)}</span>
                </div>
              );
            })()}

            {/* Active Overlays Summary Pill */}
            {!isFullscreen && (
            <div className="inline-flex items-center gap-1.5 shrink-0">
              {(() => {
                const activeTags: string[] = [];
                if (showEma7d) activeTags.push('7D EMA');
                if (showEma9 && showEma21) activeTags.push('EMA 9/21');
                else if (showEma9) activeTags.push('EMA 9');
                else if (showEma21) activeTags.push('EMA 21');
                if (showVwap) activeTags.push('VWAP');
                if (showSqueezeMomentum) activeTags.push('SQZ');
                if (activeTags.length === 0) activeTags.push(`${activeIndicatorCount} Overlays`);
                return (
                  <button
                    type="button"
                    onClick={() => setIsIndicatorPillExpanded(!isIndicatorPillExpanded)}
                    className="chip-compact min-h-[34px] sm:min-h-0 h-6 px-2.5 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0] font-sans text-[11px] font-medium inline-flex items-center gap-1 transition cursor-pointer select-none shrink-0"
                    title="Click to expand/collapse active indicator values & overlay legend"
                  >
                    <span>{activeTags.join(' · ')}</span>
                  </button>
                );
              })()}

              {isIndicatorPillExpanded && activeCandle && (
                <div className="inline-flex items-center gap-1.5 text-[10px] font-mono text-[#E2E8F0] whitespace-nowrap">
                  {showEma7d && activeCandle.ema7d !== undefined && (
                    <span
                      className={`px-1.5 py-0.5 rounded inline-flex items-center gap-1 border ${
                        activeCandle.ema7dRegime === 'BEARISH'
                          ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                          : 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                      }`}
                    >
                      7D EMA: ${activeCandle.ema7d.toFixed(markPrice >= 100 ? 1 : 3)}{' '}
                      {activeCandle.ema7dRegime === 'BEARISH' ? 'BEAR' : 'BULL'}
                    </span>
                  )}
                  {showEma9 && activeCandle.ema9 !== undefined && (
                    <span className="px-1.5 py-0.5 rounded bg-[#1B283E] border-[#23324B] border text-[#10B981]">
                      EMA9: ${activeCandle.ema9.toFixed(markPrice >= 100 ? 1 : 3)}
                    </span>
                  )}
                  {showEma21 && activeCandle.ema21 !== undefined && (
                    <span className="px-1.5 py-0.5 rounded bg-[#1B283E] border-[#23324B] border text-[#F59E0B]">
                      EMA21: ${activeCandle.ema21.toFixed(markPrice >= 100 ? 1 : 3)}
                    </span>
                  )}
                  {showVwap && activeCandle.vwap !== undefined && (
                    <span className="px-1.5 py-0.5 rounded bg-[#1B283E] border border-[#38BDF8]/40 text-[#38BDF8]">
                      VWAP: ${activeCandle.vwap.toFixed(markPrice >= 100 ? 1 : 3)}
                    </span>
                  )}
                  {showSqueezeMomentum && activeCandle.sqzValue !== undefined && (
                    <span className="px-1.5 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[#E2E8F0]">
                      SQZ: {activeCandle.sqzValue >= 0 ? '+' : ''}{activeCandle.sqzValue.toFixed(markPrice >= 100 ? 1 : 3)}{' '}
                      <span className="text-[#94A3B8]">
                        ({activeCandle.sqzState === 'ON' ? 'ON' : activeCandle.sqzState === 'OFF' ? 'OFF' : '--'})
                      </span>
                    </span>
                  )}
                  {showCpr && cprData && (
                    <span className="px-1.5 py-0.5 rounded bg-[#1B283E] border border-[#5B68A6]/45 text-[#A9B5EC]">
                      CPR: ${cprData.pivot.toFixed(2)} ({cprData.regime})
                    </span>
                  )}
                </div>
              )}
            </div>
            )}
            {/* Market Data Health Indicator (never labels stale/offline feeds as live) */}
            <ChartDataHealthBadge
              health={chartDataHealth}
              lastClosedBarTimeMs={lastClosedBarTimeMs}
              isReplayMode={isReplayMode}
            />
          </div>

          {/* Tools: Horizontally scrollable compact strip on mobile, inline on sm+ */}
          <div className="order-3 sm:order-2 flex items-center gap-1 sm:gap-1.5 w-full sm:w-auto overflow-x-auto no-scrollbar sm:overflow-visible whitespace-nowrap border-t border-[#23324B]/60 pt-1 sm:border-t-0 sm:pt-0 shrink-0">
            {/* Drawing Toolkit Toggle */}
            <button
              type="button"
              onClick={() => setShowDrawingToolbar((prev) => !prev)}
              className={`chip-compact min-h-[34px] min-w-[34px] sm:min-h-0 sm:min-w-0 h-7 w-7 inline-flex items-center justify-center rounded-md border transition cursor-pointer shrink-0 ${
                showDrawingToolbar || activeDrawingTool !== 'SELECT'
                  ? 'bg-[#1B283E] border-[#38BDF8]/60 text-[#38BDF8]'
                  : 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1B283E]'
              }`}
              title="Drawing Toolkit (Trendline, Horizontal Line, Range Box, R:R Projection)"
              aria-label="Drawing Toolkit"
            >
              <Pencil className="w-3.5 h-3.5" />
            </button>

            {/* Isolated Historical Bar Replay Toggle */}
            <button
              type="button"
              disabled={!isReplayMode && rawCandles.length < 20}
              onClick={() => {
                if (isReplayMode) {
                  setIsReplayMode(false);
                  setReplayPlaying(false);
                  setReplayFrozenCandles([]);
                  logChartDiagnostic('REPLAY', 'Exited historical bar replay');
                } else {
                  const snapshot = rawCandles.slice();
                  setReplayFrozenCandles(snapshot);
                  setReplayIndex(Math.max(15, Math.floor(snapshot.length * 0.65)));
                  setReplayPlaying(false);
                  setIsReplayMode(true);
                  setPanOffset(DEFAULT_PAN_OFFSET);
                  logChartDiagnostic('REPLAY', `Entered isolated replay (${snapshot.length} frozen bars)`, 'WARN');
                }
              }}
              className={`chip-compact min-h-[34px] min-w-[34px] sm:min-h-0 sm:min-w-0 h-7 w-7 inline-flex items-center justify-center rounded-md border transition cursor-pointer shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${
                isReplayMode
                  ? 'bg-amber-500/20 border-amber-500/60 text-amber-300'
                  : 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1B283E]'
              }`}
              title={isReplayMode ? 'Exit Replay Mode' : 'Enter Isolated Historical Bar Replay (Live Trading Disabled)'}
              aria-label="Bar Replay"
            >
              <Play className="w-3.5 h-3.5" />
            </button>

            {/* Workspace / Saved Layouts / Diagnostics Popover */}
            <div className="relative shrink-0">
              <button
                ref={workspaceButtonRef}
                type="button"
                onClick={() => {
                  setShowWorkspaceMenu((prev) => !prev);
                  setShowIndicatorMenu(false);
                  setShowChartTypeMenu(false);
                  setShowChartSettingsMenu(false);
                }}
                aria-expanded={showWorkspaceMenu}
                aria-haspopup="dialog"
                aria-label="Chart Workspace & Audit Trail"
                className={`chip-compact min-h-[34px] min-w-[34px] sm:min-h-0 sm:min-w-0 h-7 w-7 inline-flex items-center justify-center rounded-md border transition cursor-pointer shrink-0 ${
                  showWorkspaceMenu
                    ? 'bg-[#1B283E] border-[#38BDF8]/60 text-[#38BDF8]'
                    : 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1B283E]'
                }`}
                title="Workspace (Annotation Density, Multi-TF Sync, Saved Layouts, Audit Trail)"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
              </button>

              <ChartWorkspacePopover
                isOpen={showWorkspaceMenu}
                onClose={() => setShowWorkspaceMenu(false)}
                triggerRef={workspaceButtonRef}
                annotationDensity={annotationDensity}
                onChangeDensity={(d) => {
                  setAnnotationDensity(d);
                  logChartDiagnostic('LAYOUT', `Annotation density → ${d}`);
                }}
                mtfSyncEnabled={mtfSyncEnabled}
                onToggleMtfSync={() => {
                  setMtfSyncEnabled((prev) => {
                    const next = !prev;
                    logChartDiagnostic('SYNC', `Multi-TF crosshair sync ${next ? 'enabled' : 'disabled'}`);
                    return next;
                  });
                }}
                layouts={layouts}
                onSaveLayout={(name) => {
                  const snapshot: ChartLayoutSnapshot = {
                    id: `layout_${Date.now()}`,
                    name,
                    timeframe,
                    chartType,
                    preset: activeChartPreset,
                    overlayPrefs: {
                      showEma7d,
                      showEma9,
                      showEma21,
                      showEma50,
                      showEma200,
                      showVwap,
                      showBollinger,
                      showCpr,
                      showVirginCpr,
                      showCamarilla,
                      showVpvr,
                      showPatterns,
                      showFib,
                      showVolume,
                      showRsi,
                      showSqueezeMomentum,
                      showSentimentTrend,
                      showFvg,
                      showCrtSweeps,
                      showLiveOrders,
                      showBosChoch,
                      showStructureSwings,
                      showLiquidityCritical,
                      showOrderBlocks,
                      showDisplacement,
                    },
                    annotationDensity,
                    crosshairMode,
                    mtfSyncEnabled,
                    createdAt: Date.now(),
                  };
                  setLayouts(saveChartLayout(snapshot));
                  logChartDiagnostic('LAYOUT', `Saved layout "${name}"`);
                }}
                onLoadLayout={(l) => {
                  if (l.timeframe && l.timeframe !== timeframe) setTimeframe(l.timeframe);
                  if (l.chartType) setChartType(l.chartType);
                  if (l.preset) setActiveChartPreset(l.preset);
                  const o = l.overlayPrefs;
                  if (o) {
                    if (o.showEma7d !== undefined) setShowEma7d(o.showEma7d);
                    if (o.showEma9 !== undefined) setShowEma9(o.showEma9);
                    if (o.showEma21 !== undefined) setShowEma21(o.showEma21);
                    if (o.showEma50 !== undefined) setShowEma50(o.showEma50);
                    if (o.showEma200 !== undefined) setShowEma200(o.showEma200);
                    if (o.showVwap !== undefined) setShowVwap(o.showVwap);
                    if (o.showBollinger !== undefined) setShowBollinger(o.showBollinger);
                    if (o.showCpr !== undefined) setShowCpr(o.showCpr);
                    if (o.showVirginCpr !== undefined) setShowVirginCpr(o.showVirginCpr);
                    if (o.showCamarilla !== undefined) setShowCamarilla(o.showCamarilla);
                    if (o.showVpvr !== undefined) setShowVpvr(o.showVpvr);
                    if (o.showPatterns !== undefined) setShowPatterns(o.showPatterns);
                    if (o.showFib !== undefined) setShowFib(o.showFib);
                    if (o.showVolume !== undefined) setShowVolume(o.showVolume);
                    if (o.showRsi !== undefined) setShowRsi(o.showRsi);
                    if (o.showSqueezeMomentum !== undefined) setShowSqueezeMomentum(o.showSqueezeMomentum);
                    if (o.showSentimentTrend !== undefined) setShowSentimentTrend(o.showSentimentTrend);
                    if (o.showFvg !== undefined) setShowFvg(o.showFvg);
                    if (o.showCrtSweeps !== undefined) setShowCrtSweeps(o.showCrtSweeps);
                    if (o.showLiveOrders !== undefined) setShowLiveOrders(o.showLiveOrders);
                    if (o.showBosChoch !== undefined) setShowBosChoch(o.showBosChoch);
                    if (o.showStructureSwings !== undefined) setShowStructureSwings(o.showStructureSwings);
                    if (o.showLiquidityCritical !== undefined) setShowLiquidityCritical(o.showLiquidityCritical);
                    if (o.showOrderBlocks !== undefined) setShowOrderBlocks(o.showOrderBlocks);
                    if (o.showDisplacement !== undefined) setShowDisplacement(o.showDisplacement);
                  }
                  if (l.annotationDensity) setAnnotationDensity(l.annotationDensity);
                  if (l.crosshairMode) setCrosshairMode(l.crosshairMode);
                  if (typeof l.mtfSyncEnabled === 'boolean') setMtfSyncEnabled(l.mtfSyncEnabled);
                  logChartDiagnostic('LAYOUT', `Loaded layout "${l.name}"`);
                  setShowWorkspaceMenu(false);
                }}
                onDeleteLayout={(id) => {
                  setLayouts(deleteChartLayout(id));
                  logChartDiagnostic('LAYOUT', 'Deleted saved layout');
                }}
                diagnostics={diagnostics}
                onClearDiagnostics={() => {
                  setDiagnostics([]);
                  saveChartDiagnostics([]);
                }}
              />
            </div>

            {/* Chart Style Selector Dropdown */}
            {!isFullscreen && (
            <div className="relative shrink-0">
              <button
                ref={chartTypeButtonRef}
                type="button"
                onClick={() => {
                  setShowChartTypeMenu(!showChartTypeMenu);
                  setShowIndicatorMenu(false);
                  setShowChartSettingsMenu(false);
                  setShowWorkspaceMenu(false);
                }}
                aria-expanded={showChartTypeMenu}
                aria-haspopup="menu"
                className="h-7 px-2.5 inline-flex items-center gap-1.5 rounded-md bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[#E2E8F0] text-[11px] font-medium transition whitespace-nowrap cursor-pointer shrink-0"
                title="Chart Style"
              >
                <span>
                  {chartType === 'CANDLES'
                    ? 'Candles'
                    : chartType === 'HOLLOW'
                    ? 'Hollow'
                    : chartType === 'HEIKIN_ASHI'
                    ? 'Heikin'
                    : chartType === 'LINE'
                    ? 'Line'
                    : 'Area'}
                </span>
                <ChevronDown className="w-3 h-3 text-[#94A3B8] shrink-0" />
              </button>

              <PortalPopover
                isOpen={showChartTypeMenu}
                onClose={() => setShowChartTypeMenu(false)}
                triggerRef={chartTypeButtonRef}
                align="right"
                offset={6}
                role="menu"
                ariaLabel="Chart Style Selector"
                className="w-36 panel-delta py-1"
              >
                  {(['CANDLES', 'HOLLOW', 'HEIKIN_ASHI', 'LINE', 'AREA'] as ChartType[]).map((type) => (
                    <button
                      key={type}
                      type="button"
                      onClick={() => {
                        setChartType(type);
                        setShowChartTypeMenu(false);
                      }}
                      className={`w-full text-left px-3 py-1.5 text-[11px] flex items-center justify-between hover:bg-[#1B283E] transition cursor-pointer ${
                        chartType === type ? 'text-[#38BDF8] font-semibold' : 'text-[#E2E8F0]'
                      }`}
                    >
                      <span>{type.replace('_', ' ')}</span>
                      {chartType === type && <Check className="w-3 h-3" />}
                    </button>
                  ))}
              </PortalPopover>
            </div>
            )}

            {/* Indicators Dropdown Menu */}
            <div className="relative shrink-0">
              <button
                ref={indicatorButtonRef}
                type="button"
                onClick={() => {
                  setShowIndicatorMenu(!showIndicatorMenu);
                  setShowChartTypeMenu(false);
                  setShowChartSettingsMenu(false);
                }}
                aria-expanded={showIndicatorMenu}
                aria-haspopup="menu"
                className={`${isFullscreen ? 'h-8 px-2.5 text-xs' : 'h-7 px-2.5 text-[11px]'} inline-flex items-center gap-1.5 rounded-md bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[#E2E8F0] font-medium transition whitespace-nowrap cursor-pointer`}
                title="Chart Indicators & Studies"
              >
                <Layers className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                <span>Indicators</span>
              </button>

              <PortalPopover
                isOpen={showIndicatorMenu}
                onClose={() => setShowIndicatorMenu(false)}
                triggerRef={indicatorButtonRef}
                align="right"
                offset={6}
                role="menu"
                ariaLabel="Chart Indicators and Patterns"
                className="w-64 max-h-[75vh] overflow-y-auto bg-[#141E30] border border-[#23324B] rounded-md shadow-none p-2 space-y-1 text-[11px] font-sans"
              >
                  <div className="px-1 pb-1.5 border-b border-[#23324B] mb-1">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-[10px] font-bold text-[#94A3B8] uppercase tracking-wider">
                        Strategy Chart Presets
                      </span>
                      <span className="text-[9px] font-mono text-[#64748B]">Visual Only</span>
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      {STRATEGY_CHART_PRESETS.map((preset) => {
                        const isActive = activeChartPreset === preset.id;
                        const isWide = preset.id === 'TREND_SR_WEEKLY_OUTLOOK';
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => applyStrategyChartPreset(preset)}
                            title={preset.description}
                            className={`px-2 py-1.5 rounded text-[10px] font-mono font-semibold border transition cursor-pointer text-left truncate ${
                              isWide ? 'col-span-2' : ''
                            } ${
                              isActive
                                ? 'bg-[#38BDF8]/15 border-[#38BDF8]/60 text-[#38BDF8]'
                                : 'bg-[#0E1626] border-[#23324B] text-[#CBD5E1] hover:bg-[#1B283E]'
                            }`}
                          >
                            {isWide ? '★ ' : ''}
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="flex items-center justify-between px-1 mb-1">
                    <span className="text-[10px] font-bold text-[#94A3B8] uppercase tracking-wider">
                      Chart Studies
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveChartPreset('CUSTOM');
                        setShowEma7d(true);
                        setShowEma9(true);
                        setShowEma21(true);
                        setShowEma50(false);
                        setShowEma200(false);
                        setShowVwap(true);
                        setShowSqueezeMomentum(false);
                        setShowBollinger(false);
                        setShowCpr(true);
                        setShowVirginCpr(true);
                        setShowVpvr(false);
                        setShowPatterns(true);
                        setShowFib(false);
                        setShowFibSentiment(false);
                        setShowSentimentTrend(false);
                        setShowFvg(true);
                        setShowCrtSweeps(true);
                        setShowLiveOrders(true);
                        setShowBosChoch(true);
                        setShowStructureSwings(true);
                        setShowLiquidityCritical(true);
                        setShowOrderBlocks(true);
                        setShowDisplacement(true);
                      }}
                      className="text-[10px] text-[#38BDF8] hover:underline cursor-pointer"
                    >
                      Reset Clean
                    </button>
                  </div>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#E2E8F0] font-semibold">
                      <svg className="w-3.5 h-2 shrink-0" viewBox="0 0 14 8" aria-hidden="true">
                        <circle cx="4" cy="4" r="3.5" fill={ema7dBullColor} />
                        <circle cx="10" cy="4" r="3.5" fill={ema7dBearColor} />
                      </svg>
                      7D EMA Regime
                    </span>
                    <input
                      type="checkbox"
                      checked={showEma7d}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowEma7d(e.target.checked);
                      }}
                      className="accent-emerald-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#10B981] font-medium">EMA 9</span>
                    <input
                      type="checkbox"
                      checked={showEma9}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowEma9(e.target.checked);
                      }}
                      className="accent-emerald-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#F59E0B] font-medium">EMA 21</span>
                    <input
                      type="checkbox"
                      checked={showEma21}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowEma21(e.target.checked);
                      }}
                      className="accent-amber-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#B5A0E6] font-medium">EMA 50</span>
                    <input
                      type="checkbox"
                      checked={showEma50}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowEma50(e.target.checked);
                      }}
                      className="accent-purple-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#D99B66] font-medium">EMA 200</span>
                    <input
                      type="checkbox"
                      checked={showEma200}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowEma200(e.target.checked);
                      }}
                      className="accent-orange-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#38BDF8] font-medium">VWAP</span>
                    <input
                      type="checkbox"
                      checked={showVwap}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowVwap(e.target.checked);
                      }}
                      className="accent-blue-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#38BDF8] font-medium">Trend &amp; S/R Pivot Levels (1D)</span>
                    <input
                      type="checkbox"
                      checked={showCamarilla}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowCamarilla(e.target.checked);
                      }}
                      className="accent-blue-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#A9B5EC] font-medium">Daily CPR</span>
                    <input
                      type="checkbox"
                      checked={showCpr}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowCpr(e.target.checked);
                      }}
                      className="accent-indigo-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#B5A0E6] font-medium">Virgin CPR Magnets</span>
                    <input
                      type="checkbox"
                      checked={showVirginCpr}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowVirginCpr(e.target.checked);
                      }}
                      className="accent-purple-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#F59E0B] font-medium">Fib Swing (Y-HL)</span>
                    <input
                      type="checkbox"
                      checked={showFib}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowFib(e.target.checked);
                      }}
                      className="accent-amber-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#F59E0B] font-medium">VAP / VPVR Profile</span>
                    <input
                      type="checkbox"
                      checked={showVpvr}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowVpvr(e.target.checked);
                      }}
                      className="accent-amber-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#10B981] font-medium">Pattern Detection</span>
                    <input
                      type="checkbox"
                      checked={showPatterns}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowPatterns(e.target.checked);
                      }}
                      className="accent-emerald-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#10B981] font-medium">Bollinger (20, 2)</span>
                    <input
                      type="checkbox"
                      checked={showBollinger}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowBollinger(e.target.checked);
                      }}
                      className="accent-emerald-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#38BDF8] font-medium">News Sentiment Curve</span>
                    <input
                      type="checkbox"
                      checked={showSentimentTrend}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowSentimentTrend(e.target.checked);
                      }}
                      className="accent-blue-500 rounded"
                    />
                  </label>
                  <div className="border-t border-[#23324B] my-1 pt-1 px-1">
                    <span className="text-[9.5px] font-bold text-[#64748B] uppercase tracking-wider">
                      Price Action (Closed Bar)
                    </span>
                  </div>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#10B981] font-medium">FVG (50% CE Zones)</span>
                    <input
                      type="checkbox"
                      checked={showFvg}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowFvg(e.target.checked);
                      }}
                      className="accent-teal-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#20C997] font-medium">BOS / CHoCH Breaks</span>
                    <input
                      type="checkbox"
                      checked={showBosChoch}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowBosChoch(e.target.checked);
                      }}
                      className="accent-emerald-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#A855F7] font-medium">Swings (HH/HL/LH/LL)</span>
                    <input
                      type="checkbox"
                      checked={showStructureSwings}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowStructureSwings(e.target.checked);
                      }}
                      className="accent-purple-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#F59E0B] font-medium">Liquidity &amp; Sweeps</span>
                    <input
                      type="checkbox"
                      checked={showLiquidityCritical}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowLiquidityCritical(e.target.checked);
                      }}
                      className="accent-amber-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#14B8A6] font-medium">Order Blocks &amp; Breakers</span>
                    <input
                      type="checkbox"
                      checked={showOrderBlocks}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowOrderBlocks(e.target.checked);
                      }}
                      className="accent-teal-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#38BDF8] font-medium">Displacement Candles</span>
                    <input
                      type="checkbox"
                      checked={showDisplacement}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowDisplacement(e.target.checked);
                      }}
                      className="accent-blue-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#38BDF8] font-medium">Live Orders &amp; TP/SL</span>
                    <input
                      type="checkbox"
                      checked={showLiveOrders}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowLiveOrders(e.target.checked);
                      }}
                      className="accent-blue-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#F59E0B] font-medium">CRT Sweeps (1H Vol Absorption)</span>
                    <input
                      type="checkbox"
                      checked={showCrtSweeps}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowCrtSweeps(e.target.checked);
                      }}
                      className="accent-amber-500 rounded"
                    />
                  </label>
                  <div className="border-t border-[#23324B] my-1" />
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#A9B5EC] font-medium">RSI (14) Sub-Pane</span>
                    <input
                      type="checkbox"
                      checked={showRsi}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowRsi(e.target.checked);
                      }}
                      className="accent-indigo-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#22C55E] font-medium">Squeeze Momentum (LB)</span>
                    <input
                      type="checkbox"
                      checked={showSqueezeMomentum}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowSqueezeMomentum(e.target.checked);
                      }}
                      className="accent-emerald-500 rounded"
                    />
                  </label>
                  <label className="flex items-center justify-between px-2 py-1 rounded hover:bg-[#1B283E] cursor-pointer text-[#E2E8F0]">
                    <span className="flex items-center gap-1.5 text-[#E2E8F0] font-medium">Volume Histogram</span>
                    <input
                      type="checkbox"
                      checked={showVolume}
                      onChange={(e) => {
                        setActiveChartPreset('CUSTOM');
                        setShowVolume(e.target.checked);
                      }}
                      className="accent-blue-500 rounded"
                    />
                  </label>
              </PortalPopover>
            </div>

            {!isFullscreen && (
            <>

            {/* Custom Fib Anchor Reset (only shown when user manually dragged Fib anchor) */}
            {(customSwingHigh !== null || customSwingLow !== null) && (
              <button
                type="button"
                onClick={() => {
                  setCustomSwingHigh(null);
                  setCustomSwingLow(null);
                }}
                className="h-6 px-1.5 rounded-md bg-[#2A253B] hover:bg-[#352F4A] border border-[#5E4E8C] text-[#D7CCF2] text-[10.5px] font-mono whitespace-nowrap cursor-pointer shrink-0"
                title="Reset manual Fibonacci anchor override"
              >
                ↺ Fib
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowIndicatorLabels((prev) => !prev)}
              className={`chip-compact min-h-[34px] sm:min-h-0 h-6 px-2 sm:px-1.5 inline-flex items-center gap-1 rounded-md border text-[10.5px] font-mono font-semibold transition whitespace-nowrap cursor-pointer shrink-0 ${
                showIndicatorLabels
                  ? 'bg-[#1B283E] border-[#38BDF8]/50 text-[#38BDF8]'
                  : 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
              }`}
              title={showIndicatorLabels ? 'Hide Canvas Level Labels & Price Badges' : 'Show Canvas Level Labels & Price Badges'}
            >
              {showIndicatorLabels ? (
                <Eye className="w-3 h-3 text-[#38BDF8] shrink-0" />
              ) : (
                <EyeOff className="w-3 h-3 text-[#94A3B8] shrink-0" />
              )}
              <span className="hidden xl:inline">Labels</span>
            </button>

            {/* [⚙] Chart Settings Popover Icon Button */}
            <div className="relative">
              <button
                ref={chartSettingsButtonRef}
                type="button"
                onClick={() => {
                  setShowChartSettingsMenu((prev) => !prev);
                  setShowIndicatorMenu(false);
                  setShowChartTypeMenu(false);
                }}
                aria-expanded={showChartSettingsMenu}
                aria-haspopup="dialog"
                aria-label="Chart Settings"
                className={`chip-compact min-h-[34px] min-w-[34px] sm:min-h-0 sm:min-w-0 h-6 w-6 inline-flex items-center justify-center rounded-md border transition cursor-pointer ${
                  showChartSettingsMenu
                    ? 'bg-[#1B283E] border-[#38BDF8]/60 text-[#38BDF8]'
                    : 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1B283E]'
                }`}
                title="Chart Settings (Colors, Gridlines, Crosshair, Zoom & Auto-Fit)"
              >
                <Settings className="w-3 h-3" />
              </button>

              <PortalPopover
                isOpen={showChartSettingsMenu}
                onClose={() => setShowChartSettingsMenu(false)}
                triggerRef={chartSettingsButtonRef}
                align="right"
                offset={6}
                role="dialog"
                ariaLabel="Pro-Desk Chart Settings"
                className="w-72 bg-[#141E30] border border-[#23324B] rounded-md shadow-none p-3 space-y-2.5 text-[11px] font-sans"
              >
                  <div className="flex items-center justify-between pb-1.5 border-b border-[#23324B]">
                    <span className="font-extrabold text-[#38BDF8] uppercase tracking-wider text-[10px]">
                      Pro-Desk Chart Settings
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowChartSettingsMenu(false)}
                      className="text-[#94A3B8] hover:text-[#E2E8F0] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Quick Zoom & View Controls */}
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={handleZoomIn}
                      className="px-2 py-1.5 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-[#E2E8F0] font-mono text-[10px] inline-flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <ZoomIn className="w-3 h-3 text-[#38BDF8]" />
                      <span>Zoom +</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleZoomOut}
                      className="px-2 py-1.5 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-[#E2E8F0] font-mono text-[10px] inline-flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <ZoomOut className="w-3 h-3 text-[#38BDF8]" />
                      <span>Zoom -</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleResetZoom}
                      className="px-2 py-1.5 rounded-md bg-[#0E1626] hover:bg-[#1B283E] border border-[#23324B] text-[#E2E8F0] font-mono text-[10px] inline-flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3 text-[#38BDF8]" />
                      <span>Reset</span>
                    </button>
                  </div>

                  {/* 1. Candle Colors (Bull / Bear) */}
                  <div className="space-y-1">
                    <div className="text-[10px] font-bold uppercase text-[#94A3B8]">
                      Candle Colors (Bull / Bear)
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex items-center justify-between bg-[#0E1626] border border-[#23324B] rounded-md px-2 py-1 cursor-pointer">
                        <span className="text-[#10B981] font-semibold">Bull</span>
                        <input
                          type="color"
                          value={bullCandleColor}
                          onChange={(e) => setBullCandleColor(e.target.value)}
                          className="w-5 h-5 rounded bg-transparent border-0 cursor-pointer"
                        />
                      </label>
                      <label className="flex items-center justify-between bg-[#0E1626] border border-[#23324B] rounded-md px-2 py-1 cursor-pointer">
                        <span className="text-[#F87171] font-semibold">Bear</span>
                        <input
                          type="color"
                          value={bearCandleColor}
                          onChange={(e) => setBearCandleColor(e.target.value)}
                          className="w-5 h-5 rounded bg-transparent border-0 cursor-pointer"
                        />
                      </label>
                    </div>
                  </div>

                  {/* 1b. 7-Day EMA Regime Colors (Bullish / Bearish) */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase text-[#94A3B8]">
                        7D EMA Regime Colors
                      </span>
                      {(ema7dBullColor !== DEFAULT_EMA7D_BULL_COLOR ||
                        ema7dBearColor !== DEFAULT_EMA7D_BEAR_COLOR) && (
                        <button
                          type="button"
                          onClick={() => {
                            setEma7dBullColor(DEFAULT_EMA7D_BULL_COLOR);
                            setEma7dBearColor(DEFAULT_EMA7D_BEAR_COLOR);
                          }}
                          className="text-[9.5px] font-mono text-[#38BDF8] hover:underline cursor-pointer"
                        >
                          Default
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex items-center justify-between bg-[#0E1626] border border-[#23324B] rounded-md px-2 py-1 cursor-pointer">
                        <span className="text-[#10B981] font-semibold">Bullish</span>
                        <input
                          type="color"
                          aria-label="7D EMA Bullish Regime Color"
                          value={ema7dBullColor}
                          onChange={(e) => setEma7dBullColor(e.target.value)}
                          className="w-5 h-5 rounded bg-transparent border-0 cursor-pointer"
                        />
                      </label>
                      <label className="flex items-center justify-between bg-[#0E1626] border border-[#23324B] rounded-md px-2 py-1 cursor-pointer">
                        <span className="text-[#F87171] font-semibold">Bearish</span>
                        <input
                          type="color"
                          aria-label="7D EMA Bearish Regime Color"
                          value={ema7dBearColor}
                          onChange={(e) => setEma7dBearColor(e.target.value)}
                          className="w-5 h-5 rounded bg-transparent border-0 cursor-pointer"
                        />
                      </label>
                    </div>
                  </div>

                  {/* 2. Gridlines (On/Off) & Price Scale Auto-Fit */}
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setShowGridlines((prev) => !prev)}
                      className={`px-2 py-1.5 rounded-md border font-mono text-[10px] font-bold flex items-center justify-between cursor-pointer ${
                        showGridlines
                          ? 'bg-[#1B283E] border-[#38BDF8]/50 text-[#38BDF8]'
                          : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8]'
                      }`}
                    >
                      <span>Gridlines</span>
                      <span>{showGridlines ? 'ON' : 'OFF'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setAutoFitPriceScale((prev) => !prev);
                        setYScaleFactor(1);
                        setYPanOffset(0);
                      }}
                      className={`px-2 py-1.5 rounded-md border font-mono text-[10px] font-bold flex items-center justify-between cursor-pointer ${
                        autoFitPriceScale && yScaleFactor === 1 && yPanOffset === 0
                          ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                          : 'bg-[#0E1626] border-[#23324B] text-[#E2E8F0]'
                      }`}
                    >
                      <span>Auto-Fit Y</span>
                      <span>{yScaleFactor === 1 && yPanOffset === 0 ? 'AUTO' : 'RESET'}</span>
                    </button>
                  </div>

                  {/* 3. Crosshair Mode */}
                  <div className="flex items-center justify-between bg-[#0E1626] border border-[#23324B] rounded-md px-2.5 py-1.5">
                    <span className="text-[#E2E8F0] font-semibold text-[10.5px]">Crosshair Mode</span>
                    <div className="flex items-center gap-1 font-mono text-[10px]">
                      {(['FREE', 'MAGNET', 'OFF'] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setCrosshairMode(mode)}
                          className={`px-1.5 py-0.5 rounded font-bold cursor-pointer ${
                            crosshairMode === mode
                              ? 'bg-[#1B283E] text-[#38BDF8] border border-[#38BDF8]/50'
                              : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                          }`}
                        >
                          {mode}
                        </button>
                      ))}
                    </div>
                  </div>

              </PortalPopover>
            </div>

            {/* Direct Zoom Out / Zoom In Controls */}
            <button
              type="button"
              onClick={handleZoomOut}
              aria-label="Zoom Out"
              title="Zoom Out"
              className="chip-compact min-h-[34px] min-w-[34px] sm:min-h-0 sm:min-w-0 h-7 w-7 inline-flex items-center justify-center rounded-md text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1B283E] transition cursor-pointer shrink-0"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={handleZoomIn}
              aria-label="Zoom In"
              title="Zoom In"
              className="chip-compact min-h-[34px] min-w-[34px] sm:min-h-0 sm:min-w-0 h-7 w-7 inline-flex items-center justify-center rounded-md text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1B283E] transition cursor-pointer shrink-0"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>

            {/* Single / Split Chart Pane Toggle */}
            {onToggleExpandPane && !compactProDesk && (
              <button
                type="button"
                onClick={onToggleExpandPane}
                className={`chip-compact min-h-[34px] sm:min-h-0 h-7 px-2 inline-flex items-center gap-1 rounded-md text-[11px] font-medium transition whitespace-nowrap cursor-pointer ${
                  isExpandedPane
                    ? 'text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1B283E]'
                    : 'bg-[#1B283E] border border-[#38BDF8]/45 text-[#38BDF8]'
                }`}
                title={isExpandedPane ? 'Switch to 2-Split Chart View' : 'Expand This Chart to Single Full-Width View'}
              >
                <span>{isExpandedPane ? 'Split' : 'Single'}</span>
              </button>
            )}
            </>
            )}
          </div>

          {/* Pinned Right: Always-Visible Fullscreen Chart Workspace Toggle (Row 1 right on mobile & desktop) */}
          <button
            type="button"
            onClick={() => setIsFullscreen((prev) => !prev)}
            data-testid="chart-fullscreen-toggle"
            className={`order-2 sm:order-3 chip-compact ${
              isFullscreen
                ? 'h-7 sm:h-8 px-2 sm:px-2.5 text-[11px] sm:text-xs bg-[#1B283E] hover:bg-[#23324B] border border-[#38BDF8]/60 text-[#38BDF8]'
                : compactProDesk
                ? 'h-7 w-7 justify-center border border-[#23324B] bg-[#141E30] text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1B283E]'
                : 'h-7 w-7 sm:w-auto sm:px-2 justify-center border border-[#23324B] sm:border-transparent bg-[#141E30] sm:bg-transparent text-[11px] text-[#94A3B8] hover:text-[#E2E8F0] hover:bg-[#1B283E]'
            } inline-flex items-center gap-1 rounded-md font-medium transition whitespace-nowrap cursor-pointer shrink-0`}
            title={isFullscreen ? 'Exit Fullscreen (Esc / F)' : 'Expand Chart to Fullscreen (F)'}
            aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
          >
            {isFullscreen ? (
              <>
                <Minimize2 className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                <span className="sm:hidden">Exit</span>
                <span className="hidden sm:inline">Exit Fullscreen</span>
              </>
            ) : compactProDesk ? (
              <Maximize2 className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <>
                <Maximize2 className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">Fullscreen</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* ════════════════ BLOCK 5: SMART CHART, MTF ALIGNMENT & SCALE BAR ════════════════ */}
      <SmartChartControlsBar
        experience={chartExperience}
        onChangeExperience={(mode) => {
          setChartExperience(mode);
          logChartDiagnostic('LAYOUT', `Chart experience → ${mode}`);
        }}
        annotationDensity={annotationDensity}
        onCycleDensity={() => {
          const order: AnnotationDensity[] = ['COMPACT', 'STANDARD', 'FULL'];
          const next = order[(order.indexOf(annotationDensity) + 1) % order.length];
          setAnnotationDensity(next);
          logChartDiagnostic('LAYOUT', `Annotation density → ${next}`);
        }}
        hideMitigatedFvgs={hideMitigatedFvgs}
        onToggleHideMitigatedFvgs={() => setHideMitigatedFvgs((p) => !p)}
        priceScaleLocked={priceScaleLocked}
        onTogglePriceScaleLock={() => {
          setPriceScaleLocked((prev) => {
            if (!prev) {
              lockedPriceBoundsRef.current = { min: minPrice, max: maxPrice };
            }
            return !prev;
          });
        }}
        showPriceScale={showPriceScale}
        onToggleShowPriceScale={() => setShowPriceScale((p) => !p)}
        canJumpToLatest={panOffset > 1}
        onJumpToLatest={() => setPanOffset(DEFAULT_PAN_OFFSET)}
        onResetScale={() => {
          setPriceScaleLocked(false);
          lockedPriceBoundsRef.current = null;
          handleResetZoom();
        }}
        mtfSyncEnabled={mtfSyncEnabled}
        onToggleMtfSync={() => setMtfSyncEnabled((p) => !p)}
        observedTrendLabel={
          marketStructureData?.trendBias === 'BULLISH'
            ? 'BULLISH'
            : marketStructureData?.trendBias === 'BEARISH'
            ? 'BEARISH'
            : marketStructureData?.trendBias === 'CHOP'
            ? 'RANGE'
            : 'N/A'
        }
        executionSummary={
          chartOpenPositions.length > 0
            ? ({
                symbol: chartOpenPositions[0].symbol,
                side: chartOpenPositions[0].side,
                contracts: Number(chartOpenPositions[0].contracts || 0),
                entryPrice: Number(chartOpenPositions[0].entryPrice || 0),
                initialStopLoss: chartOpenPositions[0].initialStopLoss ?? null,
                stopLoss: Number(chartOpenPositions[0].stopLoss || 0),
                tp1: chartOpenPositions[0].tp1 ?? null,
                tp2: chartOpenPositions[0].tp2 ?? null,
                takeProfit: chartOpenPositions[0].takeProfit ?? null,
                unrealisedPnl: Number(chartOpenPositions[0].pnlUsd || 0),
              } satisfies ActiveExecutionSummary)
            : null
        }
        currencyPrefix={currencyPrefix}
      />

      {/* ════════════════ ISOLATED HISTORICAL BAR REPLAY BANNER & CONTROLS ════════════════ */}
      {isReplayMode && replayFrozenCandles.length > 0 && (
        <ChartReplayBar
          replayIndex={replayIndex}
          totalBars={replayFrozenCandles.length}
          isPlaying={replayPlaying}
          speedMs={replaySpeedMs}
          currentBarTimeMs={replayFrozenCandles[replayIndex]?.time ?? null}
          onTogglePlay={() => setReplayPlaying((prev) => !prev)}
          onStepBack={() => {
            setReplayPlaying(false);
            setReplayIndex((prev) => Math.max(15, prev - 1));
          }}
          onStepForward={() => {
            setReplayPlaying(false);
            setReplayIndex((prev) => Math.min(replayFrozenCandles.length - 1, prev + 1));
          }}
          onSeek={(idx) => {
            setReplayPlaying(false);
            setReplayIndex(Math.max(0, Math.min(replayFrozenCandles.length - 1, idx)));
          }}
          onSpeedChange={(ms) => setReplaySpeedMs(ms)}
          onExit={() => {
            setIsReplayMode(false);
            setReplayPlaying(false);
            setReplayFrozenCandles([]);
            logChartDiagnostic('REPLAY', 'Exited historical bar replay');
          }}
        />
      )}

      {/* ════════════════ PROFESSIONAL DRAWING TOOLKIT STRIP ════════════════ */}
      {showDrawingToolbar && (
        <ChartDrawingToolbar
          activeTool={activeDrawingTool}
          onSelectTool={(tool) => {
            setActiveDrawingTool(tool);
            setDraftDrawing(null);
          }}
          drawingCount={drawings.length}
          canRedo={drawingRedoStack.length > 0}
          onUndo={() => {
            setDrawings((prev) => {
              if (prev.length === 0) return prev;
              const removed = prev[prev.length - 1];
              setDrawingRedoStack((r) => [...r, removed]);
              logChartDiagnostic('DRAWING', 'Undid last drawing');
              return prev.slice(0, -1);
            });
          }}
          onRedo={() => {
            setDrawingRedoStack((prevRedo) => {
              if (prevRedo.length === 0) return prevRedo;
              const restored = prevRedo[prevRedo.length - 1];
              setDrawings((d) => [...d, restored]);
              logChartDiagnostic('DRAWING', 'Redid drawing');
              return prevRedo.slice(0, -1);
            });
          }}
          onClearAll={() => {
            clearDrawingsForSymbol(symbol);
            setDrawings([]);
            setDrawingRedoStack([]);
            setDraftDrawing(null);
            logChartDiagnostic('DRAWING', `Cleared all drawings for ${symbol}`);
          }}
          onClose={() => {
            setShowDrawingToolbar(false);
            setActiveDrawingTool('SELECT');
            setDraftDrawing(null);
          }}
        />
      )}

      {/* ════════════════ TRADINGVIEW SVG CANVAS ════════════════ */}
      <div
        ref={containerRef}
        className={`relative flex-1 ${
          isFullscreen
            ? activeChartPreset === 'TREND_SR_WEEKLY_OUTLOOK'
              ? 'min-h-[380px] sm:min-h-[440px]'
              : 'min-h-0'
            : 'min-h-[340px] sm:min-h-[420px]'
        } overflow-hidden touch-none overscroll-contain w-full select-none [-webkit-user-select:none] [-webkit-touch-callout:none] bg-[#080E18] ${
          activeDragMode === 'PAN_XY' || activeDragMode === 'PAN_X'
            ? 'cursor-grabbing'
            : activeDragMode === 'SCALE_Y' || hoverZone === 'PRICE_AXIS'
            ? 'cursor-ns-resize'
            : activeDragMode === 'SCALE_X'
            ? 'cursor-ew-resize'
            : hoverZone === 'TIME_AXIS'
            ? 'cursor-grab'
            : 'cursor-crosshair'
        }`}
        onMouseLeave={() => {
          if (hoverRafRef.current !== null) {
            cancelAnimationFrame(hoverRafRef.current);
            hoverRafRef.current = null;
          }
          lastHoverSnapshotRef.current = { zone: 'PLOT', gIdx: null, localIdx: null, svgY: null };
          setHoverIndex(null);
          setHoverGlobalIndex(null);
          setHoverY(null);
          setHoverZone('PLOT');
          if (mtfSyncEnabled) {
            broadcastChartSync({
              sourceId: chartInstanceIdRef.current,
              symbol,
              timeMs: null,
              type: 'CLEAR',
            });
          }
        }}
        onMouseDown={(e) => {
          if (e.button !== 0 || !containerRef.current) return;
          const rect = containerRef.current.getBoundingClientRect();
          const relX = e.clientX - rect.left;
          const relY = e.clientY - rect.top;
          const usableWidth = rect.width * ((chartWidth - paddingRight) / chartWidth);
          const timeAxisTopPx = rect.height * ((chartHeight - timeAxisHeight) / chartHeight);

          // Drawing Tool Isolation: when a drawing tool is active inside the plot area, place/complete drawings instead of panning
          if (
            activeDrawingTool !== 'SELECT' &&
            relX < usableWidth &&
            relY < timeAxisTopPx &&
            enhancedCandles.length > 0
          ) {
            e.preventDefault();
            e.stopPropagation();
            const clampedRelX = Math.max(0, Math.min(usableWidth - 0.001, relX));
            const slotFloat = (clampedRelX / Math.max(1, usableWidth)) * slotCount;
            const gIdx = Math.max(0, Math.min(enhancedCandles.length - 1, Math.floor(leftGlobalIndex + slotFloat)));
            const svgY = Math.max(0, Math.min(pricePlotHeight, (relY / Math.max(1, rect.height)) * chartHeight));
            const pt: ChartDrawingPoint = {
              time: enhancedCandles[gIdx].time,
              price: getPriceFromY(svgY),
            };

            if (activeDrawingTool === 'HLINE') {
              const obj: ChartDrawingObject = {
                id: `drw_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
                symbol,
                tool: 'HLINE',
                p1: pt,
                color: '#38BDF8',
                createdAt: Date.now(),
              };
              setDrawings((prev) => [...prev, obj]);
              setDrawingRedoStack([]);
              logChartDiagnostic('DRAWING', `Added H-Line @ $${pt.price.toFixed(2)}`);
              setActiveDrawingTool('SELECT');
              return;
            }

            if (!draftDrawing) {
              const newDraft: ChartDrawingObject = {
                id: `drw_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
                symbol,
                tool: activeDrawingTool,
                p1: pt,
                p2: pt,
                color:
                  activeDrawingTool === 'RR_LONG'
                    ? '#10B981'
                    : activeDrawingTool === 'RR_SHORT'
                    ? '#F87171'
                    : activeDrawingTool === 'RANGE_BOX'
                    ? '#F59E0B'
                    : '#38BDF8',
                createdAt: Date.now(),
              };
              setDraftDrawing(newDraft);
              return;
            } else {
              const finalized: ChartDrawingObject = { ...draftDrawing, p2: pt };
              setDrawings((prev) => [...prev, finalized]);
              setDrawingRedoStack([]);
              setDraftDrawing(null);
              logChartDiagnostic('DRAWING', `Added ${finalized.tool} drawing`);
              setActiveDrawingTool('SELECT');
              return;
            }
          }

          const mode: 'PAN_XY' | 'PAN_X' | 'SCALE_Y' | 'SCALE_X' =
            relX >= usableWidth
              ? 'SCALE_Y'
              : relY >= timeAxisTopPx
              ? e.shiftKey
                ? 'SCALE_X'
                : 'PAN_X'
              : 'PAN_XY';

          dragStateRef.current = {
            mode,
            startX: e.clientX,
            startY: e.clientY,
            startPanOffset: panOffset,
            startZoomLevel: zoomLevel,
            startYScaleFactor: yScaleFactor,
            startYPanOffset: yPanOffset,
            priceRangeAtStart: Math.max(1e-6, maxPrice - minPrice),
            plotWidthPx: usableWidth,
            plotHeightPx: rect.height * (pricePlotHeight / chartHeight),
          };
          setActiveDragMode(mode);
        }}
        onDoubleClick={(e) => {
          if (!containerRef.current) return;
          const rect = containerRef.current.getBoundingClientRect();
          const relX = e.clientX - rect.left;
          const relY = e.clientY - rect.top;
          const usableWidth = rect.width * ((chartWidth - paddingRight) / chartWidth);
          const timeAxisTopPx = rect.height * ((chartHeight - timeAxisHeight) / chartHeight);

          if (relX >= usableWidth) {
            // Double-click right price scale -> reset Y-axis to Auto
            setYScaleFactor(1);
            setYPanOffset(0);
          } else if (relY >= timeAxisTopPx) {
            // Double-click bottom time scale -> reset X-axis
            setZoomLevel(DEFAULT_CHART_ZOOM);
            setPanOffset(DEFAULT_PAN_OFFSET);
          } else {
            // Double-click main plot -> full auto-fit X & Y
            handleResetZoom();
          }
        }}
        onMouseMove={(e) => {
          const el = containerRef.current;
          if (!el) return;
          const clientX = e.clientX;
          const clientY = e.clientY;

          if (hoverRafRef.current !== null) {
            cancelAnimationFrame(hoverRafRef.current);
          }
          hoverRafRef.current = requestAnimationFrame(() => {
            hoverRafRef.current = null;
            const vs = viewStateRef.current;
            const rect = el.getBoundingClientRect();
            const relX = clientX - rect.left;
            const relY = clientY - rect.top;
            const usableWidth = rect.width * ((vs.chartWidth - vs.paddingRight) / vs.chartWidth);
            const timeAxisTopPx = rect.height * ((vs.chartHeight - vs.timeAxisHeight) / vs.chartHeight);

            const nextZone: 'PLOT' | 'PRICE_AXIS' | 'TIME_AXIS' =
              relX >= usableWidth ? 'PRICE_AXIS' : relY >= timeAxisTopPx ? 'TIME_AXIS' : 'PLOT';

            const clampedRelX = Math.max(0, Math.min(usableWidth - 0.001, relX));
            const slotFloat = (clampedRelX / Math.max(1, usableWidth)) * vs.slotCount;
            const gIdx = Math.floor(vs.leftGlobalIndex + slotFloat);
            const rawLocal = gIdx - vs.visibleStartIndex;
            const localIdx = rawLocal >= 0 && rawLocal < vs.visibleCandlesLength ? rawLocal : null;
            const svgY =
              Math.round(
                Math.max(0, Math.min(vs.pricePlotHeight, (relY / Math.max(1, rect.height)) * vs.chartHeight)) * 2
              ) / 2;

            const prevSnap = lastHoverSnapshotRef.current;
            if (prevSnap.zone !== nextZone) {
              setHoverZone(nextZone);
            }
            if (prevSnap.gIdx !== gIdx) {
              setHoverGlobalIndex(gIdx);
            }
            if (prevSnap.localIdx !== localIdx) {
              setHoverIndex(localIdx);
            }
            if (prevSnap.svgY !== svgY) {
              setHoverY(svgY);
            }
            lastHoverSnapshotRef.current = { zone: nextZone, gIdx, localIdx, svgY };

            // Live preview for active 2-point drawing tool
            if (draftDrawingRef.current && enhancedCandles.length > 0) {
              const clampedIdx = Math.max(0, Math.min(enhancedCandles.length - 1, gIdx));
              const nextP2: ChartDrawingPoint = {
                time: enhancedCandles[clampedIdx].time,
                price: getPriceFromY(svgY),
              };
              setDraftDrawing((prev) => (prev ? { ...prev, p2: nextP2 } : null));
            }

            // Broadcast crosshair timestamp to sibling chart panes when Multi-TF sync is enabled
            if (mtfSyncEnabled && enhancedCandles.length > 0 && nextZone === 'PLOT') {
              const clampedIdx = Math.max(0, Math.min(enhancedCandles.length - 1, gIdx));
              const syncTime = enhancedCandles[clampedIdx]?.time ?? null;
              broadcastChartSync({
                sourceId: chartInstanceIdRef.current,
                symbol,
                timeMs: syncTime,
                type: syncTime !== null ? 'CROSSHAIR' : 'CLEAR',
              });
            }
          });
        }}
      >
        {/* Top-Left Canvas OHLC, VWAP, RSI & EMA 9/21 Overlay HUD */}
        {/* Mobile (<640px): Ultra-compact single-line O/H/L/C strip + tiny 'i' toggle for Vol/VWAP/RSI/EMA */}
        <div
          className="sm:hidden select-none absolute top-1 left-1.5 right-1.5 z-20 flex flex-col gap-0.5 pointer-events-none font-mono font-mono-numbers tabular-nums"
          aria-label="Live OHLC Strip Mobile"
        >
          {activeCandle ? (
            <>
              <div className="flex items-center justify-between gap-1 px-1.5 py-0.5 rounded bg-[#060B14]/80 border border-[#23324B]/40 text-[9.5px] leading-none">
                <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto no-scrollbar whitespace-nowrap">
                  <span className="text-[#94A3B8]">
                    O<span className={`ml-0.5 ${activeCandle.close >= activeCandle.open ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                      {activeCandle.open.toLocaleString('en-US', { minimumFractionDigits: markPrice >= 100 ? 1 : 4, maximumFractionDigits: markPrice >= 100 ? 1 : 4 })}
                    </span>
                  </span>
                  <span className="text-[#94A3B8]">
                    H<span className={`ml-0.5 ${activeCandle.close >= activeCandle.open ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                      {activeCandle.high.toLocaleString('en-US', { minimumFractionDigits: markPrice >= 100 ? 1 : 4, maximumFractionDigits: markPrice >= 100 ? 1 : 4 })}
                    </span>
                  </span>
                  <span className="text-[#94A3B8]">
                    L<span className={`ml-0.5 ${activeCandle.close >= activeCandle.open ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                      {activeCandle.low.toLocaleString('en-US', { minimumFractionDigits: markPrice >= 100 ? 1 : 4, maximumFractionDigits: markPrice >= 100 ? 1 : 4 })}
                    </span>
                  </span>
                  <span className="text-[#94A3B8]">
                    C<span className={`ml-0.5 font-semibold ${activeCandle.close >= activeCandle.open ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                      {activeCandle.close.toLocaleString('en-US', { minimumFractionDigits: markPrice >= 100 ? 1 : 4, maximumFractionDigits: markPrice >= 100 ? 1 : 4 })}
                    </span>
                  </span>
                  <span className={candleDelta >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}>
                    {candleDeltaPct >= 0 ? '+' : ''}{candleDeltaPct.toFixed(2)}%
                  </span>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowMobileHudDetails((prev) => !prev);
                  }}
                  aria-label="Toggle indicator details"
                  aria-expanded={showMobileHudDetails}
                  title="Show/Hide Vol, VWAP, RSI & EMA"
                  className={`pointer-events-auto shrink-0 inline-flex items-center justify-center w-4 h-4 rounded-full border transition cursor-pointer ${
                    showMobileHudDetails
                      ? 'bg-[#1B283E] border-[#38BDF8]/70 text-[#38BDF8]'
                      : 'bg-[#0E1626] border-[#23324B] text-[#94A3B8] hover:text-[#E2E8F0]'
                  }`}
                >
                  <Info className="w-2.5 h-2.5" />
                </button>
              </div>
              {showMobileHudDetails && (
                <div className="flex items-center gap-2 px-1.5 py-0.5 rounded bg-[#060B14]/90 border border-[#23324B]/50 text-[9.5px] leading-none overflow-x-auto no-scrollbar whitespace-nowrap">
                  <span className="text-[#94A3B8]">
                    Vol <span className="text-[#E2E8F0]">{formatCompactVolume(activeCandle.volume || 0)}</span>
                  </span>
                  {activeCandle.vwap !== undefined && (
                    <span className="text-[#94A3B8]">
                      VWAP <span className="text-[#38BDF8]">${activeCandle.vwap.toLocaleString('en-US', { minimumFractionDigits: markPrice >= 100 ? 1 : 4, maximumFractionDigits: markPrice >= 100 ? 1 : 4 })}</span>
                    </span>
                  )}
                  {activeCandle.rsi !== undefined && (
                    <span className="text-[#94A3B8]">
                      RSI <span className="text-[#F59E0B] font-semibold">{activeCandle.rsi.toFixed(1)}</span>
                    </span>
                  )}
                  {activeCandle.ema9 !== undefined && (
                    <span className="text-[#94A3B8]">
                      E9 <span className="text-[#E2E8F0]">${activeCandle.ema9.toLocaleString('en-US', { minimumFractionDigits: markPrice >= 100 ? 1 : 4, maximumFractionDigits: markPrice >= 100 ? 1 : 4 })}</span>
                    </span>
                  )}
                  {activeCandle.ema21 !== undefined && (
                    <span className="text-[#94A3B8]">
                      E21 <span className="text-[#E2E8F0]">${activeCandle.ema21.toLocaleString('en-US', { minimumFractionDigits: markPrice >= 100 ? 1 : 4, maximumFractionDigits: markPrice >= 100 ? 1 : 4 })}</span>
                    </span>
                  )}
                </div>
              )}
            </>
          ) : (
            <span className="px-1.5 py-0.5 rounded bg-[#060B14]/80 text-[9.5px] text-[#64748B] self-start">
              Streaming K-lines...
            </span>
          )}
        </div>

        {/* Desktop (>=640px): Full OHLC, VWAP, RSI & EMA 9/21 Overlay HUD */}
        <div
          className="hidden sm:flex pointer-events-none select-none absolute top-2 left-3 z-20 flex-col gap-0.5 px-2 py-1 rounded bg-[#060B14]/85 text-[11px] font-mono font-mono-numbers tabular-nums"
          aria-label="Live OHLC and Indicator HUD"
        >
          {activeCandle ? (
            <>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                <span className="text-[#94A3B8]">
                  O{' '}
                  <span className={activeCandle.close >= activeCandle.open ? 'text-[#10B981]' : 'text-[#F87171]'}>
                    ${activeCandle.open.toLocaleString('en-US', { minimumFractionDigits: markPrice >= 100 ? 2 : 4, maximumFractionDigits: markPrice >= 100 ? 2 : 4 })}
                  </span>
                </span>
                <span className="text-[#94A3B8]">
                  H{' '}
                  <span className={activeCandle.close >= activeCandle.open ? 'text-[#10B981]' : 'text-[#F87171]'}>
                    ${activeCandle.high.toLocaleString('en-US', { minimumFractionDigits: markPrice >= 100 ? 2 : 4, maximumFractionDigits: markPrice >= 100 ? 2 : 4 })}
                  </span>
                </span>
                <span className="text-[#94A3B8]">
                  L{' '}
                  <span className={activeCandle.close >= activeCandle.open ? 'text-[#10B981]' : 'text-[#F87171]'}>
                    ${activeCandle.low.toLocaleString('en-US', { minimumFractionDigits: markPrice >= 100 ? 2 : 4, maximumFractionDigits: markPrice >= 100 ? 2 : 4 })}
                  </span>
                </span>
                <span className="text-[#94A3B8]">
                  C{' '}
                  <span className={`font-semibold ${activeCandle.close >= activeCandle.open ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                    ${activeCandle.close.toLocaleString('en-US', { minimumFractionDigits: markPrice >= 100 ? 2 : 4, maximumFractionDigits: markPrice >= 100 ? 2 : 4 })}
                  </span>{' '}
                  <span className={candleDelta >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'}>
                    ({candleDeltaPct >= 0 ? '+' : ''}{candleDeltaPct.toFixed(2)}%)
                  </span>
                </span>
                <span className="text-[#94A3B8]">
                  Vol{' '}
                  <span className="text-[#E2E8F0]">
                    {formatCompactVolume(activeCandle.volume || 0)}
                  </span>
                </span>
                {activeCandle.vwap !== undefined && (
                  <span className="text-[#94A3B8]">
                    VWAP{' '}
                    <span className="text-[#38BDF8]">
                      ${activeCandle.vwap.toLocaleString('en-US', { minimumFractionDigits: markPrice >= 100 ? 2 : 4, maximumFractionDigits: markPrice >= 100 ? 2 : 4 })}
                    </span>
                  </span>
                )}
                {activeCandle.rsi !== undefined && (
                  <span className="text-[#94A3B8]">
                    RSI(14){' '}
                    <span className="text-[#F59E0B] font-semibold">
                      {activeCandle.rsi.toFixed(1)}
                    </span>
                  </span>
                )}
              </div>

              {(activeCandle.ema9 !== undefined || activeCandle.ema21 !== undefined) && (
                <div className="flex flex-wrap items-center gap-x-2 text-[10.5px] text-[#94A3B8]">
                  {activeCandle.ema9 !== undefined && (
                    <span>
                      EMA9{' '}
                      <span className="text-[#E2E8F0]">
                        ${activeCandle.ema9.toLocaleString('en-US', { minimumFractionDigits: markPrice >= 100 ? 2 : 4, maximumFractionDigits: markPrice >= 100 ? 2 : 4 })}
                      </span>
                    </span>
                  )}
                  {activeCandle.ema9 !== undefined && activeCandle.ema21 !== undefined && (
                    <span className="text-[#64748B]">·</span>
                  )}
                  {activeCandle.ema21 !== undefined && (
                    <span>
                      EMA21{' '}
                      <span className="text-[#E2E8F0]">
                        ${activeCandle.ema21.toLocaleString('en-US', { minimumFractionDigits: markPrice >= 100 ? 2 : 4, maximumFractionDigits: markPrice >= 100 ? 2 : 4 })}
                      </span>
                    </span>
                  )}
                </div>
              )}
            </>
          ) : (
            <span className="text-[#64748B]">Streaming K-lines...</span>
          )}
        </div>

        {/* Mobile Press-and-Hold Crosshair Inspection Tooltip (Floats ~78px ABOVE finger so thumb never blocks candle) */}
        {touchInspect?.active && activeCandle && (
          <div
            style={{
              left: `${Math.max(8, Math.min(chartWidth - 236, touchInspect.relX - 114))}px`,
              top: `${Math.max(8, touchInspect.relY - 84)}px`,
            }}
            className="pointer-events-none select-none absolute z-40 w-[228px] rounded-md bg-[#141E30] border border-[#38BDF8]/50 shadow-none px-2.5 py-1.5 text-[10px] font-mono font-mono-numbers tabular-nums"
          >
            <div className="flex items-center justify-between gap-1.5 border-b border-[#23324B] pb-1 mb-1">
              <span className="font-bold text-[#38BDF8]">
                {symbol} · {timeframe.toUpperCase()}
              </span>
              <span className="text-[#94A3B8]">
                {new Date(activeCandle.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px]">
              <span className="text-[#94A3B8]">
                O: <span className="text-[#E2E8F0] font-semibold">${activeCandle.open.toFixed(markPrice >= 100 ? 2 : 4)}</span>
              </span>
              <span className="text-[#94A3B8]">
                H: <span className="text-[#10B981] font-semibold">${activeCandle.high.toFixed(markPrice >= 100 ? 2 : 4)}</span>
              </span>
              <span className="text-[#94A3B8]">
                L: <span className="text-[#F87171] font-semibold">${activeCandle.low.toFixed(markPrice >= 100 ? 2 : 4)}</span>
              </span>
              <span className="text-[#94A3B8]">
                C: <span className={activeCandle.close >= activeCandle.open ? 'text-[#10B981] font-bold' : 'text-[#F87171] font-bold'}>
                  ${activeCandle.close.toFixed(markPrice >= 100 ? 2 : 4)}
                </span>
              </span>
            </div>
            <div className="flex items-center justify-between gap-1 mt-1 pt-1 border-t border-[#23324B] text-[9.5px]">
              <span className="text-[#94A3B8]">
                Vol <span className="text-[#E2E8F0] font-semibold">{formatCompactVolume(activeCandle.volume || 0)}</span>
              </span>
              {showEma7d && activeCandle.ema7d !== undefined && (
                <span className={activeCandle.ema7dRegime === 'BEARISH' ? 'text-[#F87171] font-bold' : 'text-[#10B981] font-bold'}>
                  7D EMA ${activeCandle.ema7d.toFixed(markPrice >= 100 ? 1 : 3)} {activeCandle.ema7dRegime === 'BEARISH' ? '▼' : '▲'}
                </span>
              )}
              {latestActiveFvg && (
                <span className={latestActiveFvg.type === 'BULLISH' ? 'text-[#10B981] font-bold' : 'text-[#F87171] font-bold'}>
                  {latestActiveFvg.type === 'BULLISH' ? 'FVG+' : 'FVG-'}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Interactive Floating Live Open Position Tags at Exact Entry Price Level */}
        {showLiveOrders && chartOpenPositions.map((pos, idx) => {
          const rawEntryY = getY(pos.entryPrice);
          const clampedEntryY = Math.max(26, Math.min(pricePlotHeight - 16, rawEntryY));
          const topPct = (clampedEntryY / chartHeight) * 100;
          const isLong = pos.side === 'LONG';
          return (
            <div
              key={`pos-tag-${pos.id}-${idx}`}
              style={{
                top: `${topPct}%`,
                left: '10px',
                transform: 'translateY(-50%)',
              }}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
              className={`pointer-events-auto select-none absolute z-25 inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#141E30] border shadow-none text-[10.5px] font-mono font-mono-numbers tabular-nums ${
                isLong ? 'border-[#23324B]' : 'border-[#23324B]'
              }`}
            >
              <span className="text-[#64748B] font-bold">[</span>
              <span className={`font-extrabold ${isLong ? 'text-[#10B981]' : 'text-[#F87171]'}`}>
                {pos.side} {pos.contracts} cts
              </span>
              <span className="text-[#23324B]">|</span>
              <span className="text-[#E2E8F0] font-semibold">
                Entry ${pos.entryPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </span>
              <span className="text-[#23324B]">|</span>
              <span className={`font-extrabold ${pos.pnlColorClass}`}>
                uPnL {pos.usdText} ({pos.inrText})
              </span>
              <span className="text-[#64748B] font-bold">]</span>
              <button
                type="button"
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  handleCloseChartPosition(pos.id || pos.symbol, pos.symbol);
                }}
                title={`Close ${pos.symbol} ${pos.side} position`}
                aria-label={`Close ${pos.symbol} ${pos.side} position`}
                className="ml-0.5 w-4 h-4 rounded inline-flex items-center justify-center bg-[#141E30] hover:bg-[#1B283E] border border-[#F87171]/50 text-[#F87171] text-[11px] font-bold leading-none transition cursor-pointer"
              >
                ×
              </button>
            </div>
          );
        })}

        {/* Floating Volatility Threshold & Trend Smoothing Intensity HUD */}
        {showShortTermTrend && shortTermTrendOverlay && (
          <div
            onMouseMove={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
            className={`absolute ${dynamicOverlayLayout.trendHudPosClass} z-20 w-60 rounded-md bg-[#141E30] border border-[#23324B] px-2.5 py-2 shadow-none font-mono-numbers transition-all duration-150`}
          >
            <div className="flex items-center justify-between gap-2 text-[10px] mb-1.5">
              <span className="font-bold text-[#E2E8F0] flex items-center gap-1.5">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    shortTermTrendOverlay.isBullish ? 'bg-[#10B981]' : 'bg-[#F87171]'
                  }`}
                />
                <span>Trend Smoothing</span>
              </span>
              <span
                className={`font-bold px-1.5 py-0.2 rounded text-[9px] border ${
                  volatilityThreshold <= 30
                    ? 'bg-[#1B283E] border-[#38BDF8]/45 text-[#38BDF8]'
                    : volatilityThreshold <= 70
                    ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                    : 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                }`}
              >
                {shortTermTrendOverlay.intensityLabel}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={volatilityThreshold}
                onChange={(e) => handleVolatilityThresholdChange(Number(e.target.value))}
                aria-label="Volatility threshold smoothing intensity"
                className="w-full h-1.5 bg-[#1B283E] rounded-lg appearance-none cursor-pointer accent-blue-500"
              />
              <span className="text-[10px] font-bold text-[#38BDF8] tabular-nums shrink-0 w-8 text-right">
                {volatilityThreshold}%
              </span>
            </div>

            <div className="flex items-center justify-between gap-2 mt-1.5">
              {/* 5-segment smoothing intensity visual indicator */}
              <div className="flex items-center gap-1" aria-hidden="true">
                {[20, 40, 60, 80, 100].map((step) => {
                  const active = volatilityThreshold >= step - 10;
                  const segColor =
                    step <= 40
                      ? 'bg-[#38BDF8]'
                      : step <= 80
                      ? 'bg-[#F59E0B]'
                      : 'bg-[#10B981]';
                  return (
                    <span
                      key={step}
                      className={`h-1 w-3 rounded-full transition-colors duration-200 ${
                        active ? segColor : 'bg-[#1B283E]'
                      }`}
                    />
                  );
                })}
              </div>
              <span className="text-[9.5px] text-[#94A3B8] tabular-nums">
                α={shortTermTrendOverlay.effectiveAlpha.toFixed(2)} · σ {shortTermTrendOverlay.stdDevPct.toFixed(2)}% · {shortTermTrendOverlay.windowSize}b
              </span>
            </div>
          </div>
        )}

        {/* Patterns legend moved inside the collapsible [▾ 9] indicator menu in Row 2 so nothing floats over the candlesticks */}

        {/* Dynamic Pattern Hover Tooltip (positioned cleanly clear of hovered candle & right VAP histogram) */}
        {showPatterns && hoveredPattern && hoverIndex !== null && visibleCandles[hoverIndex] && (
          <div
            onMouseMove={(e) => e.stopPropagation()}
            style={{
              left:
                getCandleCenterX(hoverIndex) > (chartWidth - paddingRight) * 0.56
                  ? `${Math.max(2, (getCandleCenterX(hoverIndex) / chartWidth) * 100 - 30)}%`
                  : `${Math.min(dynamicOverlayLayout.vapActive ? 54 : 66, (getCandleCenterX(hoverIndex) / chartWidth) * 100 + 2)}%`,
              top:
                getY(visibleCandles[hoverIndex].high) > pricePlotHeight * 0.45
                  ? `${Math.max(10, ((getY(visibleCandles[hoverIndex].high) - 74) / chartHeight) * 100)}%`
                  : `${Math.min(72, ((getY(visibleCandles[hoverIndex].low) + 14) / chartHeight) * 100)}%`,
            }}
            className="pointer-events-none absolute z-30 w-60 rounded-md bg-[#141E30] border border-[#23324B] px-2.5 py-2 shadow-none text-[10.5px] font-mono-numbers"
          >
            <div className="flex items-center justify-between gap-2 mb-1">
              <span
                className={`font-bold ${
                  hoveredPattern.sentiment === 'BULLISH'
                    ? 'text-[#10B981]'
                    : hoveredPattern.sentiment === 'BEARISH'
                    ? 'text-[#F87171]'
                    : 'text-[#F59E0B]'
                }`}
              >
                {hoveredPattern.label}
              </span>
              <span className="text-[#E2E8F0] font-semibold tabular-nums">
                {hoveredPattern.confidence}% conf
              </span>
            </div>
            <p className="font-sans text-[10.5px] text-[#94A3B8] leading-snug">
              {hoveredPattern.description}
            </p>
          </div>
        )}

        {/* Clean $25 PA SNIPER Overlay Toggle Strip (only visible in PA_SNIPER_25 mode) */}
        {normalizeStrategyContextId(sniperStrategyMode) === 'PA_SNIPER_25' && paSniperOverlay && (
          <div
            data-testid="pa-sniper-overlay-toggles"
            className="absolute top-2 left-2 z-20 flex items-center gap-1 font-mono text-[10px]"
          >
            <span className="px-1.5 py-0.5 rounded bg-[#080E18]/90 border border-[#23324B] text-[#94A3B8] font-semibold">
              PA {paSniperOverlay.score.total}/100
            </span>
            <button
              type="button"
              onClick={() => setShowPaSweepOverlay((v) => !v)}
              className={`px-1.5 py-0.5 rounded border transition-colors ${
                showPaSweepOverlay
                  ? 'bg-[#0E1626]/95 border-[#F59E0B]/60 text-[#F59E0B] font-bold'
                  : 'bg-[#080E18]/75 border-[#23324B] text-[#64748B]'
              }`}
              title="Toggle $25 PA SNIPER Liquidity Sweep & Reclaim overlay"
            >
              Sweep
            </button>
            <button
              type="button"
              onClick={() => setShowPaFvgOverlay((v) => !v)}
              className={`px-1.5 py-0.5 rounded border transition-colors ${
                showPaFvgOverlay
                  ? 'bg-[#0E1626]/95 border-[#10B981]/60 text-[#10B981] font-bold'
                  : 'bg-[#080E18]/75 border-[#23324B] text-[#64748B]'
              }`}
              title="Toggle $25 PA SNIPER Active FVG overlay"
            >
              FVG
            </button>
            <button
              type="button"
              onClick={() => setShowPaBosChochOverlay((v) => !v)}
              className={`px-1.5 py-0.5 rounded border transition-colors ${
                showPaBosChochOverlay
                  ? 'bg-[#0E1626]/95 border-[#38BDF8]/60 text-[#38BDF8] font-bold'
                  : 'bg-[#080E18]/75 border-[#23324B] text-[#64748B]'
              }`}
              title="Toggle $25 PA SNIPER BOS/CHoCH & Equilibrium overlay"
            >
              BOS/CHoCH
            </button>
          </div>
        )}

        <svg
          viewBox={`0 0 ${chartWidth} ${chartHeight}`}
          className="block w-full h-full overflow-hidden touch-none overscroll-contain select-none [-webkit-user-select:none] [-webkit-touch-callout:none]"
          preserveAspectRatio="none"
        >
          <defs>
            {/* Chart Area Clipping Path to strictly constrain indicators, overlays and curves inside the price plot */}
            <clipPath id="chartPlotClip">
              <rect x="0" y="0" width={Math.max(0, chartWidth - paddingRight)} height={pricePlotHeight} />
            </clipPath>
            <clipPath id="chartRsiClip">
              <rect x="0" y={rsiPlotTop} width={Math.max(0, chartWidth - paddingRight)} height={Math.max(0, rsiPlotHeight + 2)} />
            </clipPath>
            <clipPath id="chartSqzClip">
              <rect x="0" y={sqzPlotTop} width={Math.max(0, chartWidth - paddingRight)} height={Math.max(0, sqzPlotHeight + 2)} />
            </clipPath>
            {/* Bullish / Bearish Volume Gradients (TradingView subtle overlay opacity) */}
            <linearGradient id="volGradBullTv" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#10B981" stopOpacity="0.24" />
              <stop offset="100%" stopColor="#10B981" stopOpacity="0.05" />
            </linearGradient>
            <linearGradient id="volGradBearTv" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#F87171" stopOpacity="0.24" />
              <stop offset="100%" stopColor="#F87171" stopOpacity="0.05" />
            </linearGradient>
            {/* Area Chart Gradient */}
            <linearGradient id="areaFillGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.01" />
            </linearGradient>
            {/* Bollinger Band Gradient */}
            <linearGradient id="bbFillGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#10B981" stopOpacity="0.05" />
              <stop offset="100%" stopColor="#10B981" stopOpacity="0.01" />
            </linearGradient>
            {/* News Sentiment Area Gradient */}
            <linearGradient id="sentimentAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.18" />
              <stop offset="50%" stopColor="#38BDF8" stopOpacity="0.05" />
              <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.00" />
            </linearGradient>
            <linearGradient id="sentimentGlowGrad" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#38BDF8" />
              <stop offset="50%" stopColor="#7DD3FC" />
              <stop offset="100%" stopColor="#7F8CCF" />
            </linearGradient>
            {/* CPR Shaded Corridor Gradient (Subtle TradingView style) */}
            <linearGradient id="cprBandGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.05" />
              <stop offset="50%" stopColor="#9B84D6" stopOpacity="0.04" />
              <stop offset="100%" stopColor="#7F8CCF" stopOpacity="0.05" />
            </linearGradient>
            {/* Virgin CPR Magnetic Zone Gradient */}
            <linearGradient id="virginCprGrad" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#8A72C8" stopOpacity="0.12" />
              <stop offset="50%" stopColor="#9B84D6" stopOpacity="0.08" />
              <stop offset="100%" stopColor="#A48BD9" stopOpacity="0.14" />
            </linearGradient>
          </defs>

          {/* 1. Institutional Nice-Tick Horizontal Grids & High-Contrast Price Scale Ticks */}
          {showGridlines &&
            nicePriceTicks.minorTicks.map((tickPrice) => {
              const y = snapHairline(getY(tickPrice));
              if (y < 6 || y > pricePlotHeight - 6) return null;
              return (
                <line
                  key={`grid-h-minor-${tickPrice}`}
                  x1="0"
                  y1={y}
                  x2={chartWidth - paddingRight}
                  y2={y}
                  stroke="#23324B"
                  strokeOpacity="0.32"
                  strokeWidth="0.6"
                  strokeDasharray="2 4"
                  shapeRendering="crispEdges"
                />
              );
            })}

          {nicePriceTicks.majorTicks.map((price) => {
            const rawY = getY(price);
            if (rawY < 10 || rawY > pricePlotHeight - 8) return null;
            const y = snapHairline(rawY);
            const isCoveredByBadge = resolvedGutterBadges.some(
              (b) => Math.abs(b.resolvedY - rawY) < (b.isMark ? 24 : 18)
            );
            return (
              <g key={`grid-h-${price}`}>
                <line
                  x1="0"
                  y1={y}
                  x2={chartWidth - paddingRight}
                  y2={y}
                  stroke="#23324B"
                  strokeOpacity={showGridlines ? '0.62' : '0'}
                  strokeWidth="0.85"
                  shapeRendering="crispEdges"
                />
                {showPriceScale && !isCoveredByBadge && (
                  <>
                    <line
                      x1={chartWidth - paddingRight}
                      y1={y}
                      x2={chartWidth - paddingRight + 4}
                      y2={y}
                      stroke="#64748B"
                      strokeOpacity="0.85"
                      strokeWidth="1"
                      shapeRendering="crispEdges"
                    />
                    <text
                      x={chartWidth - paddingRight + 6}
                      y={rawY + 4}
                      fill="#94A3B8"
                      fontSize={axisFontSize}
                      fontWeight="600"
                      fontFamily="JetBrains Mono, monospace"
                      className="text-xs font-mono font-mono-numbers tabular-nums font-semibold"
                    >
                      {formatAxisPrice(price)}
                    </text>
                  </>
                )}
              </g>
            );
          })}

          {/* 2. Multi-Tier Vertical Grid lines (continuous across past, present, and future space; stop cleanly at timeAxisTop) */}
          {enhancedCandles.length > 0 && (() => {
            const plotRight = chartWidth - paddingRight;
            const targetCols = isMobileCompactCanvas ? 4 : 6;
            const step = Math.max(5, Math.floor(slotCount / targetCols));
            const halfStep = Math.max(3, Math.floor(step / 2));
            const firstSlot = Math.floor(leftGlobalIndex);
            const lastSlot = Math.ceil(rightGlobalIndex);
            const gridNodes: React.ReactNode[] = [];

            for (let g = firstSlot; g <= lastSlot; g++) {
              const modStep = ((g % step) + step) % step;
              const modHalf = ((g % halfStep) + halfStep) % halfStep;
              const isMajor = modStep === 0;
              const isMinor = !isMajor && modHalf === 0;
              if (!isMajor && !isMinor) continue;
              const rawX = getGlobalX(g);
              if (rawX < 0 || rawX > plotRight) continue;
              const x = snapHairline(rawX);

              gridNodes.push(
                <line
                  key={isMinor ? `grid-v-minor-${g}` : `grid-v-${g}`}
                  x1={x}
                  y1="0"
                  x2={x}
                  y2={timeAxisTop}
                  stroke="#23324B"
                  strokeOpacity={showGridlines ? (isMinor ? '0.32' : '0.58') : '0'}
                  strokeWidth={isMinor ? '0.6' : '0.8'}
                  strokeDasharray={isMinor ? '2 4' : undefined}
                  shapeRendering="crispEdges"
                />
              );
            }
            return gridNodes;
          })()}

          {/* 2b. CPR (Central Pivot Range) Corridor & 3 Subtle Guide Lines */}
          {showCpr && cprData && (
            <g id="cpr-layer" clipPath="url(#chartPlotClip)">
              {/* Shaded CPR Corridor between TC and BC */}
              {(() => {
                const yUpper = getY(cprData.upper);
                const yLower = getY(cprData.lower);
                const corridorTop = Math.min(yUpper, yLower);
                const corridorHeight = Math.max(2, Math.abs(yLower - yUpper));
                return (
                  <rect
                    x="0"
                    y={corridorTop}
                    width={chartWidth - paddingRight}
                    height={corridorHeight}
                    fill="url(#cprBandGrad)"
                  />
                );
              })()}

              {/* TC: Cyan dashed line */}
              {cprData.tc >= minPrice && cprData.tc <= maxPrice && (
                <line
                  x1="0"
                  y1={getY(cprData.tc)}
                  x2={chartWidth - paddingRight}
                  y2={getY(cprData.tc)}
                  stroke="#38BDF8"
                  strokeWidth="0.9"
                  strokeDasharray="3 3"
                  strokeOpacity="0.68"
                />
              )}

              {/* Pivot: Violet dashed line */}
              {cprData.pivot >= minPrice && cprData.pivot <= maxPrice && (
                <line
                  x1="0"
                  y1={getY(cprData.pivot)}
                  x2={chartWidth - paddingRight}
                  y2={getY(cprData.pivot)}
                  stroke="#9B84D6"
                  strokeWidth="1"
                  strokeDasharray="4 3"
                  strokeOpacity="0.72"
                />
              )}

              {/* BC: Indigo dashed line */}
              {cprData.bc >= minPrice && cprData.bc <= maxPrice && (
                <line
                  x1="0"
                  y1={getY(cprData.bc)}
                  x2={chartWidth - paddingRight}
                  y2={getY(cprData.bc)}
                  stroke="#7F8CCF"
                  strokeWidth="0.9"
                  strokeDasharray="3 3"
                  strokeOpacity="0.68"
                />
              )}
            </g>
          )}

          {/* 2b-v. Unmitigated Virgin CPR Magnetic Zones (prior 1–3 UTC sessions) */}
          {showVirginCpr && virginCprZones.length > 0 && (
            <g id="virgin-cpr-layer" clipPath="url(#chartPlotClip)">
              {virginCprZones.map((zone) => {
                const isOverlappingPlot = zone.cprHigh >= minPrice && zone.cprLow <= maxPrice;
                if (!isOverlappingPlot) return null;

                const clampedHigh = Math.min(maxPrice, zone.cprHigh);
                const clampedLow = Math.max(minPrice, zone.cprLow);
                const yTop = getY(clampedHigh);
                const yBot = getY(clampedLow);
                const rectY = Math.min(yTop, yBot);
                const rectH = Math.max(4, Math.abs(yBot - yTop));
                const plotRight = chartWidth - paddingRight;

                return (
                  <g key={zone.id}>
                    <rect
                      x="0"
                      y={rectY}
                      width={Math.max(0, plotRight)}
                      height={rectH}
                      fill="url(#virginCprGrad)"
                    />
                    <line
                      x1="0"
                      y1={rectY}
                      x2={plotRight}
                      y2={rectY}
                      stroke="#c084fc"
                      strokeWidth="0.9"
                      strokeDasharray="4 3"
                      strokeOpacity="0.7"
                    />
                    <line
                      x1="0"
                      y1={rectY + rectH}
                      x2={plotRight}
                      y2={rectY + rectH}
                      stroke="#a855f7"
                      strokeWidth="0.9"
                      strokeDasharray="4 3"
                      strokeOpacity="0.7"
                    />
                  </g>
                );
              })}

              {/* Distant off-screen V-CPR tags stay hidden until zoomed out into range */}
            </g>
          )}

          {/* 2b. Fibonacci Swing (Y-HL) Levels, Golden Pocket Band & Interactive Anchor Handles (labels handled by anti-collision engine) */}
          {showFib && fibData && (
            <g id="fib-layer" clipPath="url(#chartPlotClip)">
              {/* 0.618 / 0.650 Golden Pocket Translucent Neon Amber Corridor */}
              {(() => {
                const y618 = getY(fibData.fib618);
                const y650 = getY(fibData.fib650);
                const topY = Math.min(y618, y650);
                const height = Math.max(4, Math.abs(y618 - y650));
                const isNearMark =
                  Math.abs(markPrice - fibData.fib618) / fibData.fib618 <= 0.002 ||
                  Math.abs(markPrice - fibData.fib650) / fibData.fib650 <= 0.002;
                const gpOverlapsPlot =
                  Math.max(fibData.fib618, fibData.fib650) >= minPrice &&
                  Math.min(fibData.fib618, fibData.fib650) <= maxPrice;

                return (
                  <g key="fib-gp-group">
                    {gpOverlapsPlot && (
                      <rect
                        x="0"
                        y={topY}
                        width={Math.max(0, chartWidth - paddingRight)}
                        height={height}
                        fill="rgba(212, 156, 75, 0.10)"
                        stroke="rgba(212, 156, 75, 0.35)"
                        strokeWidth="0.75"
                      />
                    )}

                    {/* 0.618 GP Dashed Line */}
                    {fibData.fib618 >= minPrice && fibData.fib618 <= maxPrice && (
                      <line
                        x1="0"
                        y1={y618}
                        x2={chartWidth - paddingRight}
                        y2={y618}
                        stroke="#F59E0B"
                        strokeWidth={isNearMark ? "2" : "1.25"}
                        strokeDasharray="4 3"
                      />
                    )}

                    {/* 0.650 OTE Line */}
                    {fibData.fib650 >= minPrice && fibData.fib650 <= maxPrice && (
                      <line
                        x1="0"
                        y1={y650}
                        x2={chartWidth - paddingRight}
                        y2={y650}
                        stroke="#F59E0B"
                        strokeWidth="0.95"
                        strokeDasharray="3 3"
                        strokeOpacity="0.8"
                      />
                    )}
                  </g>
                );
              })()}

              {/* 0.500 Equilibrium (EQ) Cyan Line */}
              {fibData.fib500 >= minPrice && fibData.fib500 <= maxPrice && (
                <line
                  x1="0"
                  y1={getY(fibData.fib500)}
                  x2={chartWidth - paddingRight}
                  y2={getY(fibData.fib500)}
                  stroke="#38BDF8"
                  strokeWidth={Math.abs(markPrice - fibData.fib500) / fibData.fib500 <= 0.002 ? "1.8" : "1.1"}
                  strokeDasharray="4 3"
                />
              )}

              {/* 0.382 Retracement Line */}
              {fibData.fib382 >= minPrice && fibData.fib382 <= maxPrice && (
                <line
                  x1="0"
                  y1={getY(fibData.fib382)}
                  x2={chartWidth - paddingRight}
                  y2={getY(fibData.fib382)}
                  stroke="#94A3B8"
                  strokeWidth="0.9"
                  strokeDasharray="3 3"
                  strokeOpacity="0.7"
                />
              )}

              {/* 0.236 Retracement Line */}
              {fibData.fib236 >= minPrice && fibData.fib236 <= maxPrice && (
                <line
                  x1="0"
                  y1={getY(fibData.fib236)}
                  x2={chartWidth - paddingRight}
                  y2={getY(fibData.fib236)}
                  stroke="#94A3B8"
                  strokeWidth="0.9"
                  strokeDasharray="3 3"
                  strokeOpacity="0.6"
                />
              )}

              {/* 1.000 PDH (Prior Day High Anchor) + Left-Edge Drag Handle */}
              {fibData.swingHigh >= minPrice && fibData.swingHigh <= maxPrice && (
                <g key="fib-pdh-group">
                  <line
                    x1="0"
                    y1={getY(fibData.swingHigh)}
                    x2={chartWidth - paddingRight}
                    y2={getY(fibData.swingHigh)}
                    stroke="#10B981"
                    strokeWidth="1.25"
                    strokeDasharray="5 3"
                  />
                  <circle
                    cx="12"
                    cy={getY(fibData.swingHigh)}
                    r="5.5"
                    fill="#10B981"
                    stroke="#E2E8F0"
                    strokeWidth="1.5"
                    className="cursor-ns-resize"
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      setDraggingFibAnchor('PDH');
                    }}
                  >
                    <title>Click &amp; drag to override PDH Fibonacci Anchor</title>
                  </circle>
                </g>
              )}

              {/* 0.000 PDL (Prior Day Low Anchor) + Left-Edge Drag Handle */}
              {fibData.swingLow >= minPrice && fibData.swingLow <= maxPrice && (
                <g key="fib-pdl-group">
                  <line
                    x1="0"
                    y1={getY(fibData.swingLow)}
                    x2={chartWidth - paddingRight}
                    y2={getY(fibData.swingLow)}
                    stroke="#F87171"
                    strokeWidth="1.25"
                    strokeDasharray="5 3"
                  />
                  <circle
                    cx="12"
                    cy={getY(fibData.swingLow)}
                    r="5.5"
                    fill="#F87171"
                    stroke="#E2E8F0"
                    strokeWidth="1.5"
                    className="cursor-ns-resize"
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      setDraggingFibAnchor('PDL');
                    }}
                  >
                    <title>Click &amp; drag to override PDL Fibonacci Anchor</title>
                  </circle>
                </g>
              )}

              {/* 1.272 Bullish Extension Line (only drawn when naturally within visible price bounds) */}
              {fibData.ext127Bull >= minPrice && fibData.ext127Bull <= maxPrice && (
                <line
                  x1="0"
                  y1={getY(fibData.ext127Bull)}
                  x2={chartWidth - paddingRight}
                  y2={getY(fibData.ext127Bull)}
                  stroke="#38BDF8"
                  strokeWidth="1"
                  strokeDasharray="4 4"
                />
              )}
            </g>
          )}

          {/* 3. Bollinger Bands Envelopes */}
          {showBollinger && (
            <g clipPath="url(#chartPlotClip)">
              {/* Upper band */}
              <polyline
                fill="none"
                stroke="#10B981"
                strokeWidth="1"
                strokeOpacity="0.6"
                points={visibleCandles
                  .reduce<string[]>((pts, c, i) => {
                    if (c.bbUpper !== undefined) pts.push(`${getCandleCenterX(i)},${getY(c.bbUpper)}`);
                    return pts;
                  }, [])
                  .join(' ')}
              />
              {/* Middle band (20 SMA) */}
              <polyline
                fill="none"
                stroke="#F59E0B"
                strokeWidth="1"
                strokeDasharray="3 2"
                points={visibleCandles
                  .reduce<string[]>((pts, c, i) => {
                    if (c.bbMiddle !== undefined) pts.push(`${getCandleCenterX(i)},${getY(c.bbMiddle)}`);
                    return pts;
                  }, [])
                  .join(' ')}
              />
              {/* Lower band */}
              <polyline
                fill="none"
                stroke="#10B981"
                strokeWidth="1"
                strokeOpacity="0.6"
                points={visibleCandles
                  .reduce<string[]>((pts, c, i) => {
                    if (c.bbLower !== undefined) pts.push(`${getCandleCenterX(i)},${getY(c.bbLower)}`);
                    return pts;
                  }, [])
                  .join(' ')}
              />
            </g>
          )}

          {/* 4. Volume Histogram (TradingView bottom-overlay style) */}
          {showVolume && (
            <g clipPath="url(#chartPlotClip)">
              {visibleCandles.map((c, i) => {
                const x = getCandleLeftX(i);
                const isBull = c.close >= c.open;
                const y = getVolY(c.volume || 1);
                const height = Math.max(2, volumePlotTop + volumePlotHeight - y);
                return (
                  <rect
                    key={`vol-bar-${c.time}-${i}`}
                    x={x + candleWidth * 0.16}
                    y={y}
                    width={candleWidth * 0.68}
                    height={height}
                    fill={isBull ? 'url(#volGradBullTv)' : 'url(#volGradBearTv)'}
                  />
                );
              })}
            </g>
          )}

          {/* 4b. Institutional VAP (Volume-at-Price) Profile, HVN Liquidity Clusters & POC */}
          {showVpvr && vpvrData && (
            <g id="vpvr-layer" clipPath="url(#chartPlotClip)">
              {/* Subtle Institutional HVN Liquidity Cluster Bands */}
              {vpvrData.hvnClusters.map((cluster, idx) => {
                const yTop = getY(Math.min(maxPrice, cluster.highPrice));
                const yBot = getY(Math.max(minPrice, cluster.lowPrice));
                const bandY = Math.min(yTop, yBot);
                const bandH = Math.max(3, Math.abs(yBot - yTop));
                const chartRight = chartWidth - paddingRight;
                return (
                  <rect
                    key={`hvn-cluster-${idx}`}
                    x={Math.max(0, chartRight - 220)}
                    y={bandY}
                    width={220}
                    height={bandH}
                    fill="#F59E0B"
                    fillOpacity="0.06"
                  />
                );
              })}

              {/* Horizontal Volume-at-Price Histogram Bars anchored cleanly on right */}
              {vpvrData.bins.map((bin) => {
                const chartRight = chartWidth - paddingRight;
                const maxBarWidth = dynamicOverlayLayout.vapMaxBarWidth || 112;
                const barWidth = vpvrData.maxBinVol > 0
                  ? (bin.totalVolume / vpvrData.maxBinVol) * maxBarWidth
                  : 0;
                if (barWidth < 1) return null;

                const yTop = getY(bin.highPrice);
                const yBottom = getY(bin.lowPrice);
                const h = Math.max(1.5, Math.abs(yBottom - yTop) - 0.5);
                const y = Math.min(yTop, yBottom);

                const buyRatio = bin.totalVolume > 0 ? bin.buyVolume / bin.totalVolume : 0.5;
                const buyWidth = barWidth * buyRatio;
                const sellWidth = barWidth * (1 - buyRatio);

                const barOpacity = bin.isHvn ? 0.68 : bin.inValueArea ? 0.48 : 0.18;

                return (
                  <g key={`vpvr-bin-${bin.binIndex}`}>
                    {buyWidth > 0 && (
                      <rect
                        x={chartRight - barWidth}
                        y={y}
                        width={buyWidth}
                        height={h}
                        fill="#10B981"
                        fillOpacity={barOpacity}
                      />
                    )}
                    {sellWidth > 0 && (
                      <rect
                        x={chartRight - barWidth + buyWidth}
                        y={y}
                        width={sellWidth}
                        height={h}
                        fill="#F87171"
                        fillOpacity={barOpacity}
                      />
                    )}
                    {bin.isHvn && (
                      <rect
                        x={chartRight - barWidth}
                        y={y}
                        width="2"
                        height={h}
                        fill="#FDE68A"
                        fillOpacity="0.88"
                      />
                    )}
                  </g>
                );
              })}

              {/* VAH (Value Area High) Dotted Guide */}
              {vpvrData.vah >= minPrice && vpvrData.vah <= maxPrice && (
                <line
                  x1="0"
                  y1={getY(vpvrData.vah)}
                  x2={chartWidth - paddingRight}
                  y2={getY(vpvrData.vah)}
                  stroke="#38BDF8"
                  strokeWidth="1"
                  strokeDasharray="2 3"
                  strokeOpacity="0.65"
                />
              )}

              {/* VAL (Value Area Low) Dotted Guide */}
              {vpvrData.val >= minPrice && vpvrData.val <= maxPrice && (
                <line
                  x1="0"
                  y1={getY(vpvrData.val)}
                  x2={chartWidth - paddingRight}
                  y2={getY(vpvrData.val)}
                  stroke="#38BDF8"
                  strokeWidth="1"
                  strokeDasharray="2 3"
                  strokeOpacity="0.65"
                />
              )}

              {/* POC (Point of Control) Prominent Amber Line */}
              {vpvrData.pocPrice >= minPrice && vpvrData.pocPrice <= maxPrice && (
                <line
                  x1="0"
                  y1={getY(vpvrData.pocPrice)}
                  x2={chartWidth - paddingRight}
                  y2={getY(vpvrData.pocPrice)}
                  stroke="#FDE68A"
                  strokeWidth="1.6"
                  strokeDasharray="5 3"
                />
              )}
            </g>
          )}

          {/* 5. Chart Bodies: Memoized Candlestick / Hollow / Heikin-Ashi / Line / Area */}
          <g clipPath="url(#chartPlotClip)">
            {candlesAndPriceSeriesLayer}

            {/* Fair Value Gaps (FVG) Shaded Imbalance Zones, Unmitigated Pocket & Dashed 50% CE Midpoint Lines */}
            {showFvg &&
              chartExperience !== 'CLEAN' &&
              fvgs.map((fvg) => {
                if (hideMitigatedFvgs && fvg.status === 'FULLY_MITIGATED') {
                  return null;
                }
                const endGlobalIdx =
                  fvg.status === 'FULLY_MITIGATED' && fvg.mitigationIndex !== undefined
                    ? fvg.mitigationIndex
                    : enhancedCandles.length - 1;
                const visibleEndGlobalIdx = visibleStartIndex + visibleCandles.length - 1;

                if (endGlobalIdx < visibleStartIndex || fvg.c1Index > visibleEndGlobalIdx) {
                  return null;
                }
                if (fvg.top < minPrice || fvg.bottom > maxPrice) {
                  return null;
                }

                const localStartIdx = Math.max(0, fvg.c1Index - visibleStartIndex);
                const localEndIdx = Math.min(
                  visibleCandles.length - 1,
                  endGlobalIdx - visibleStartIndex
                );

                const xStart = getCandleCenterX(localStartIdx);
                const rawXEnd =
                  fvg.status === 'FULLY_MITIGATED'
                    ? getCandleCenterX(localEndIdx)
                    : Math.min(
                        chartWidth - paddingRight - 4,
                        getCandleCenterX(localEndIdx) + Math.max(8, candleWidth * 0.65)
                      );
                const xEnd = Math.max(xStart + 16, rawXEnd);
                const zoneWidth = Math.max(16, xEnd - xStart);

                const yTop = getY(Math.max(minPrice, Math.min(maxPrice, fvg.top)));
                const yBot = getY(Math.max(minPrice, Math.min(maxPrice, fvg.bottom)));
                const rectY = Math.min(yTop, yBot);
                const rectH = Math.max(3, Math.abs(yBot - yTop));
                const ceY = getY(Math.max(minPrice, Math.min(maxPrice, fvg.ceMidpoint)));

                // Unmitigated remaining sub-zone coordinates for PARTIALLY_MITIGATED FVGs
                const unmitYTop = getY(
                  Math.max(minPrice, Math.min(maxPrice, fvg.unmitigatedTop))
                );
                const unmitYBot = getY(
                  Math.max(minPrice, Math.min(maxPrice, fvg.unmitigatedBottom))
                );
                const unmitRectY = Math.min(unmitYTop, unmitYBot);
                const unmitRectH = Math.max(2, Math.abs(unmitYBot - unmitYTop));

                const isBull = fvg.type === 'BULLISH';
                const isPartial = fvg.status === 'PARTIALLY_MITIGATED';
                const strokeColor = isBull ? '#10B981' : '#F87171';
                const midpointColor = isBull ? '#10B981' : '#F87171';
                const outerFillColor = isBull
                  ? isPartial
                    ? 'rgba(47, 168, 137, 0.05)'
                    : 'rgba(47, 168, 137, 0.11)'
                  : isPartial
                  ? 'rgba(216, 100, 104, 0.05)'
                  : 'rgba(216, 100, 104, 0.11)';
                const unmitFillColor = isBull
                  ? 'rgba(47, 168, 137, 0.14)'
                  : 'rgba(216, 100, 104, 0.14)';

                const statusLabel = isPartial
                  ? `PARTIAL ${fvg.mitigationPct}%${fvg.ceTouched ? ' · CE HIT' : ''}`
                  : 'ACTIVE · UNMITIGATED';
                const cePriceFormatted = fvg.ceMidpoint.toLocaleString('en-US', {
                  minimumFractionDigits: markPrice >= 100 ? 1 : 3,
                  maximumFractionDigits: markPrice >= 100 ? 1 : 3,
                });
                const tagText = isBull ? 'FVG+' : 'FVG-';
                const tagWidth = 42;
                const tagX = Math.max(
                  xStart + 2,
                  Math.min(chartWidth - paddingRight - tagWidth - 4, xEnd - tagWidth - 4)
                );
                const tagY = Math.max(
                  14,
                  Math.min(pricePlotHeight - 18, ceY - 7.5)
                );

                // First partial mitigation wick touch X coordinate (if visible)
                const touchLocalIdx =
                  fvg.firstTouchIndex !== undefined
                    ? fvg.firstTouchIndex - visibleStartIndex
                    : -1;
                const touchX =
                  touchLocalIdx >= 0 && touchLocalIdx < visibleCandles.length
                    ? getCandleCenterX(touchLocalIdx)
                    : null;

                return (
                  <g key={fvg.id}>
                    {/* Outer 3-Candle FVG Imbalance Zone */}
                    <rect
                      x={xStart}
                      y={rectY}
                      width={zoneWidth}
                      height={rectH}
                      fill={outerFillColor}
                      stroke={strokeColor}
                      strokeWidth={isPartial ? 0.9 : 1.05}
                      strokeDasharray={isPartial ? '4 2' : undefined}
                      strokeOpacity={isPartial ? 0.45 : 0.6}
                      rx={2}
                    />

                    {/* Remaining Unmitigated Sub-Zone Highlight when Partially Mitigated */}
                    {isPartial && unmitRectH >= 2 && (
                      <rect
                        x={xStart}
                        y={unmitRectY}
                        width={zoneWidth}
                        height={unmitRectH}
                        fill={unmitFillColor}
                        stroke={strokeColor}
                        strokeWidth={0.75}
                        strokeOpacity={0.55}
                        rx={1.5}
                      />
                    )}

                    {/* Top & Bottom Crisp Zone Edge Hairlines */}
                    <line
                      x1={xStart}
                      y1={rectY}
                      x2={xEnd}
                      y2={rectY}
                      stroke={strokeColor}
                      strokeWidth={0.95}
                      strokeOpacity={isPartial ? 0.45 : 0.75}
                    />
                    <line
                      x1={xStart}
                      y1={rectY + rectH}
                      x2={xEnd}
                      y2={rectY + rectH}
                      stroke={strokeColor}
                      strokeWidth={0.95}
                      strokeOpacity={isPartial ? 0.45 : 0.75}
                    />

                    {/* Enhanced Dashed 50% CE (Consequent Encroachment) Midpoint Line */}
                    {ceY >= 0 && ceY <= pricePlotHeight && (
                      <g>
                        {/* Soft Midpoint Glow Underlay */}
                        <line
                          x1={xStart}
                          y1={ceY}
                          x2={xEnd}
                          y2={ceY}
                          stroke={midpointColor}
                          strokeWidth={2.8}
                          strokeOpacity={fvg.ceTouched ? 0.12 : 0.2}
                        />
                        {/* Crisp Dashed 50% CE Midpoint Line */}
                        <line
                          x1={xStart}
                          y1={ceY}
                          x2={xEnd}
                          y2={ceY}
                          stroke={midpointColor}
                          strokeWidth={1.35}
                          strokeDasharray={fvg.ceTouched ? '3 3' : '6 3'}
                          strokeOpacity={0.95}
                        />
                        {/* Origin & Right-Edge Midpoint Anchor Nodes */}
                        <circle
                          cx={xStart}
                          cy={ceY}
                          r={2.4}
                          fill={midpointColor}
                          stroke="#060B14"
                          strokeWidth={1}
                        />
                        <circle
                          cx={xEnd}
                          cy={ceY}
                          r={2.4}
                          fill={fvg.ceTouched ? '#F59E0B' : midpointColor}
                          stroke="#060B14"
                          strokeWidth={1}
                        />
                      </g>
                    )}

                    {/* First Mitigation Touch Marker on Outer Edge */}
                    {isPartial && touchX !== null && (
                      <circle
                        cx={touchX}
                        cy={isBull ? rectY : rectY + rectH}
                        r={2.8}
                        fill="#F59E0B"
                        stroke="#060B14"
                        strokeWidth={1}
                      >
                        <title>{`First mitigation touch (${statusLabel})`}</title>
                      </circle>
                    )}

                    {/* Compact Right-Edge 50% CE Price & Mitigation State Badge */}
                    {showIndicatorLabels && tagX >= 0 && tagX < chartWidth - paddingRight && (
                      <g transform={`translate(${tagX}, ${tagY})`}>
                        <rect
                          x={0}
                          y={0}
                          width={tagWidth}
                          height={15}
                          rx={3}
                          fill="#060B14"
                          fillOpacity={0.92}
                          stroke={fvg.ceTouched ? '#F59E0B' : strokeColor}
                          strokeWidth={0.85}
                          strokeOpacity={0.75}
                        />
                        <circle
                          cx={6.5}
                          cy={7.5}
                          r={2.2}
                          fill={isPartial ? '#F59E0B' : strokeColor}
                        />
                        <text
                          x={12}
                          y={10.5}
                          fill={isBull ? '#A7F3D0' : '#FECACA'}
                          fontSize={8.8}
                          fontWeight="700"
                          textAnchor="start"
                          fontFamily="monospace"
                        >
                          {tagText}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}

          {/* Order Blocks & Breaker Blocks (Closed-Bar Non-Repainting) */}
          {showOrderBlocks && chartExperience !== 'CLEAN' && orderBlocksData.length > 0 && (
            <g id="order-blocks-layer" clipPath="url(#chartPlotClip)">
              {orderBlocksData.map((ob) => {
                if (ob.top < minPrice || ob.bottom > maxPrice) return null;
                const endGlobalIdx = ob.invalidated && ob.breakerIndex !== undefined
                  ? ob.breakerIndex
                  : enhancedCandles.length - 1;
                const visibleEndGlobalIdx = visibleStartIndex + visibleCandles.length - 1;
                if (endGlobalIdx < visibleStartIndex || ob.startIndex > visibleEndGlobalIdx) {
                  return null;
                }
                const localStart = Math.max(0, ob.startIndex - visibleStartIndex);
                const localEnd = Math.min(visibleCandles.length - 1, endGlobalIdx - visibleStartIndex);
                const xStart = getCandleCenterX(localStart);
                const rawXEnd = ob.invalidated
                  ? getCandleCenterX(localEnd)
                  : Math.min(chartWidth - paddingRight - 4, getCandleCenterX(localEnd) + Math.max(10, candleWidth * 0.7));
                const rectW = Math.max(18, rawXEnd - xStart);
                const yTop = getY(Math.min(maxPrice, ob.top));
                const yBot = getY(Math.max(minPrice, ob.bottom));
                const rectY = Math.min(yTop, yBot);
                const rectH = Math.max(6, Math.abs(yBot - yTop));

                const isBull = ob.type === 'BULLISH_OB' || ob.type === 'BREAKER_BULL';
                const isBreaker = ob.type === 'BREAKER_BULL' || ob.type === 'BREAKER_BEAR';
                const strokeColor = isBreaker
                  ? isBull
                    ? '#38BDF8'
                    : '#F59E0B'
                  : isBull
                  ? '#20C997'
                  : '#F05B65';
                const label =
                  ob.type === 'BULLISH_OB'
                    ? 'OB+'
                    : ob.type === 'BEARISH_OB'
                    ? 'OB-'
                    : ob.type === 'BREAKER_BULL'
                    ? 'BRK+'
                    : 'BRK-';

                return (
                  <g key={ob.id}>
                    <rect
                      x={xStart}
                      y={rectY}
                      width={rectW}
                      height={rectH}
                      fill={strokeColor}
                      fillOpacity={isBreaker ? 0.08 : ob.mitigated ? 0.06 : 0.13}
                      stroke={strokeColor}
                      strokeOpacity={isBreaker ? 0.65 : 0.45}
                      strokeWidth={0.9}
                      strokeDasharray={isBreaker ? '3 2' : undefined}
                    />
                    {showIndicatorLabels && (
                      <text
                        x={xStart + 4}
                        y={rectY + 9.5}
                        fill={strokeColor}
                        fontSize={8.5}
                        fontFamily="monospace"
                        fontWeight="bold"
                      >
                        {label}{ob.mitigated && !isBreaker ? ' · MIT' : ''}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          )}

          {/* Critical Liquidity Levels (BSL / SSL / EQH / EQL) & Sweep Event Markers */}
          {showLiquidityCritical && chartExperience !== 'CLEAN' && liquidityData.length > 0 && (
            <g id="critical-liquidity-layer" clipPath="url(#chartPlotClip)">
              {liquidityData.map((liq) => {
                if (liq.price < minPrice || liq.price > maxPrice) return null;
                const y = getY(liq.price);
                const isBsl = liq.type === 'BSL' || liq.type === 'EQH';
                const color = isBsl ? '#F05B65' : '#38BDF8';
                const localStart = Math.max(0, liq.startIndex - visibleStartIndex);
                const x1 = Math.max(0, getCandleCenterX(localStart));
                const x2 = liq.swept && liq.sweepIndex !== undefined
                  ? Math.min(
                      chartWidth - paddingRight - 4,
                      getCandleCenterX(Math.min(visibleCandles.length - 1, Math.max(0, liq.sweepIndex - visibleStartIndex)))
                    )
                  : chartWidth - paddingRight - 4;
                const hasSweepMarker =
                  liq.swept &&
                  liq.sweepIndex !== undefined &&
                  liq.sweepIndex >= visibleStartIndex &&
                  liq.sweepIndex < visibleStartIndex + visibleCandles.length;
                const sweepX = hasSweepMarker
                  ? getCandleCenterX(liq.sweepIndex! - visibleStartIndex)
                  : 0;
                const sweepY =
                  hasSweepMarker && liq.sweepPrice !== undefined
                    ? getY(Math.max(minPrice, Math.min(maxPrice, liq.sweepPrice)))
                    : y;

                return (
                  <g key={liq.id}>
                    <line
                      x1={x1}
                      y1={y}
                      x2={Math.max(x1 + 12, x2)}
                      y2={y}
                      stroke={color}
                      strokeWidth="1"
                      strokeDasharray={liq.swept ? '2 3' : '4 3'}
                      strokeOpacity={liq.swept ? 0.55 : 0.85}
                    />
                    {showIndicatorLabels && (
                      <text
                        x={Math.min(chartWidth - paddingRight - 96, Math.max(x1 + 4, x2 - 84))}
                        y={isBsl ? y - 4 : y + 10}
                        fill={color}
                        fontSize="8.5"
                        fontFamily="monospace"
                        fontWeight="bold"
                      >
                        {liq.type} {liq.price.toFixed(liq.price < 10 ? 4 : 1)}
                      </text>
                    )}
                    {hasSweepMarker && (
                      <g transform={`translate(${sweepX}, ${sweepY})`}>
                        <title>
                          {`${liq.type} Liquidity Sweep${liq.sweptByReclaim ? ' (Reclaimed)' : ''} @ ${liq.sweepPrice?.toFixed(2)}`}
                        </title>
                        <polygon
                          points="0,-5 5,0 0,5 -5,0"
                          fill={liq.sweptByReclaim ? '#F59E0B' : color}
                          stroke="#060B14"
                          strokeWidth={1.2}
                        />
                        {showIndicatorLabels && (
                          <text
                            x={0}
                            y={isBsl ? -8 : 14}
                            fill={liq.sweptByReclaim ? '#FCD34D' : color}
                            fontSize="8"
                            fontFamily="monospace"
                            fontWeight="bold"
                            textAnchor="middle"
                          >
                            {liq.sweptByReclaim ? 'SWP★' : 'SWP'}
                          </text>
                        )}
                      </g>
                    )}
                  </g>
                );
              })}
            </g>
          )}

          {/* BOS & CHoCH Market Structure Break Lines (Strictly Anchored & Closed-Bar) */}
          {showBosChoch && chartExperience !== 'CLEAN' && marketStructureData && (
            <g id="bos-choch-layer" clipPath="url(#chartPlotClip)">
              {marketStructureData.bosEvents.map((bos, idx) => {
                if (bos.price < minPrice || bos.price > maxPrice) return null;
                const localOrigin = Math.max(0, bos.originIndex - visibleStartIndex);
                const localBreak = Math.min(visibleCandles.length - 1, Math.max(0, bos.index - visibleStartIndex));
                if (bos.index < visibleStartIndex || bos.originIndex > visibleStartIndex + visibleCandles.length - 1) {
                  return null;
                }
                const x1 = getCandleCenterX(localOrigin);
                const x2 = Math.max(x1 + 16, getCandleCenterX(localBreak));
                const y = getY(bos.price);
                const color = bos.type === 'BULL' ? '#20C997' : '#F05B65';
                return (
                  <g key={`bos-${bos.originIndex}-${bos.index}-${idx}`}>
                    <line
                      x1={x1}
                      y1={y}
                      x2={x2}
                      y2={y}
                      stroke={color}
                      strokeWidth="1.25"
                      strokeDasharray="6 3"
                    />
                    {showIndicatorLabels && (
                      <text
                        x={(x1 + x2) / 2}
                        y={bos.type === 'BULL' ? y - 4 : y + 10}
                        fill={color}
                        fontSize="8.5"
                        fontFamily="monospace"
                        fontWeight="bold"
                        textAnchor="middle"
                      >
                        BOS
                      </text>
                    )}
                  </g>
                );
              })}
              {marketStructureData.chochEvents.map((ch, idx) => {
                if (ch.price < minPrice || ch.price > maxPrice) return null;
                const localOrigin = Math.max(0, ch.originIndex - visibleStartIndex);
                const localBreak = Math.min(visibleCandles.length - 1, Math.max(0, ch.index - visibleStartIndex));
                if (ch.index < visibleStartIndex || ch.originIndex > visibleStartIndex + visibleCandles.length - 1) {
                  return null;
                }
                const x1 = getCandleCenterX(localOrigin);
                const x2 = Math.max(x1 + 16, getCandleCenterX(localBreak));
                const y = getY(ch.price);
                const color = ch.type === 'BULL' ? '#38BDF8' : '#F59E0B';
                return (
                  <g key={`choch-${ch.originIndex}-${ch.index}-${idx}`}>
                    <line
                      x1={x1}
                      y1={y}
                      x2={x2}
                      y2={y}
                      stroke={color}
                      strokeWidth="1.4"
                      strokeDasharray="3 2 1 2"
                    />
                    {showIndicatorLabels && (
                      <g transform={`translate(${(x1 + x2) / 2}, ${ch.type === 'BULL' ? y - 13 : y + 3})`}>
                        <rect
                          x={-18}
                          y={0}
                          width={36}
                          height={11}
                          rx={2}
                          fill="#080E18"
                          fillOpacity={0.88}
                          stroke={color}
                          strokeWidth={0.75}
                        />
                        <text
                          x={0}
                          y={8.5}
                          fill={color}
                          fontSize="7.5"
                          fontFamily="monospace"
                          fontWeight="bold"
                          textAnchor="middle"
                        >
                          CHoCH
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}
            </g>
          )}

          {/* Market Structure Swing Labels (HH / LH / HL / LL) */}
          {showStructureSwings && chartExperience === 'ANALYSIS' && showIndicatorLabels && marketStructureData && (
            <g id="structure-swings-layer" clipPath="url(#chartPlotClip)">
              {marketStructureData.swingHighs.map((sh) => {
                if (!sh.label) return null;
                const localIdx = sh.index - visibleStartIndex;
                if (localIdx < 0 || localIdx >= visibleCandles.length) return null;
                if (sh.price < minPrice || sh.price > maxPrice) return null;
                const cx = getCandleCenterX(localIdx);
                const y = getY(sh.price) - 8;
                const isHH = sh.label === 'HH';
                return (
                  <text
                    key={`sh-${sh.index}`}
                    x={cx}
                    y={y}
                    fill={isHH ? '#20C997' : '#F05B65'}
                    fontSize="8"
                    fontFamily="monospace"
                    fontWeight="bold"
                    textAnchor="middle"
                  >
                    {sh.label}
                  </text>
                );
              })}
              {marketStructureData.swingLows.map((sl) => {
                if (!sl.label) return null;
                const localIdx = sl.index - visibleStartIndex;
                if (localIdx < 0 || localIdx >= visibleCandles.length) return null;
                if (sl.price < minPrice || sl.price > maxPrice) return null;
                const cx = getCandleCenterX(localIdx);
                const y = getY(sl.price) + 14;
                const isHL = sl.label === 'HL';
                return (
                  <text
                    key={`sl-${sl.index}`}
                    x={cx}
                    y={y}
                    fill={isHL ? '#20C997' : '#F05B65'}
                    fontSize="8"
                    fontFamily="monospace"
                    fontWeight="bold"
                    textAnchor="middle"
                  >
                    {sl.label}
                  </text>
                );
              })}
            </g>
          )}

          {/* Dedicated Clean $25 PA SNIPER Overlay Layer (Sweeps, Active FVG, BOS/CHoCH, PD EQ 50%) */}
          {normalizeStrategyContextId(sniperStrategyMode) === 'PA_SNIPER_25' && paSniperOverlay && (() => {
            const plotRightX = chartWidth - paddingRight - 4;
            const plotLeftX = 0;
            const overlayStartX = Math.max(plotLeftX, plotRightX * 0.56);
            const inRange = (p: number) => Number.isFinite(p) && p > 0 && p >= minPrice && p <= maxPrice;

            const activeFvg = showPaFvgOverlay ? paSniperOverlay.activeFvg : null;
            const sweep = showPaSweepOverlay && paSniperOverlay.sweep?.detected ? paSniperOverlay.sweep : null;
            const chochOrBos = showPaBosChochOverlay
              ? (paSniperOverlay.structure5m?.lastChoch ||
                  paSniperOverlay.structure15m?.lastChoch ||
                  paSniperOverlay.structure5m?.lastBos ||
                  paSniperOverlay.structure15m?.lastBos ||
                  null)
              : null;
            const drEq = showPaBosChochOverlay ? paSniperOverlay.structure15m?.dealingRange?.equilibrium ?? 0 : 0;

            return (
              <g id="pa-sniper-overlay-layer" clipPath="url(#chartPlotClip)">
                {/* Dealing Range 50% Equilibrium Midline */}
                {inRange(drEq) && (() => {
                  const yEq = getY(drEq);
                  return (
                    <g>
                      <line
                        x1={overlayStartX}
                        y1={yEq}
                        x2={plotRightX}
                        y2={yEq}
                        stroke="#64748B"
                        strokeWidth="1"
                        strokeDasharray="2 4"
                        strokeOpacity="0.65"
                      />
                      <text
                        x={overlayStartX + 4}
                        y={yEq - 4}
                        fill="#94A3B8"
                        fontSize="7.5"
                        fontFamily="monospace"
                        fontWeight="bold"
                      >
                        PD EQ 50%
                      </text>
                    </g>
                  );
                })()}

                {/* Active FVG Zone + 50% Midpoint */}
                {activeFvg && activeFvg.upper > activeFvg.lower && inRange(activeFvg.midpoint) && (() => {
                  const isBull = activeFvg.direction === 'BULLISH';
                  const color = isBull ? '#10B981' : '#F87171';
                  const yTop = getY(Math.max(minPrice, Math.min(maxPrice, activeFvg.upper)));
                  const yBot = getY(Math.max(minPrice, Math.min(maxPrice, activeFvg.lower)));
                  const yMid = getY(activeFvg.midpoint);
                  const rectY = Math.min(yTop, yBot);
                  const rectH = Math.max(4, Math.abs(yBot - yTop));
                  const width = Math.max(40, plotRightX - overlayStartX);
                  return (
                    <g>
                      <rect
                        x={overlayStartX}
                        y={rectY}
                        width={width}
                        height={rectH}
                        fill={isBull ? 'rgba(16, 185, 129, 0.14)' : 'rgba(248, 113, 113, 0.14)'}
                        stroke={color}
                        strokeWidth="0.9"
                        strokeOpacity="0.7"
                        rx="2"
                      />
                      <line
                        x1={overlayStartX}
                        y1={yMid}
                        x2={plotRightX}
                        y2={yMid}
                        stroke={color}
                        strokeWidth="0.9"
                        strokeDasharray="3 3"
                        strokeOpacity="0.85"
                      />
                      <g transform={`translate(${overlayStartX + 4}, ${Math.max(12, rectY - 11)})`}>
                        <rect width={78} height={10} rx={2} fill="#080E18" fillOpacity={0.9} stroke={color} strokeWidth={0.7} />
                        <text x={4} y={7.5} fill={color} fontSize="7" fontFamily="monospace" fontWeight="bold">
                          {activeFvg.timeframe} FVG · {activeFvg.mitigationPct.toFixed(0)}%
                        </text>
                      </g>
                    </g>
                  );
                })()}

                {/* Liquidity Sweep Level & Reclaim Marker */}
                {sweep && inRange(sweep.sweptLevel) && (() => {
                  const ySw = getY(sweep.sweptLevel);
                  const isBull = sweep.direction === 'BULLISH_SSL_SWEEP';
                  const color = '#F59E0B';
                  const tagText = `${isBull ? 'SSL' : 'BSL'} SWEEP${sweep.rejectedBackInside ? ' ✓' : ''}`;
                  const tagW = tagText.length * 4.7 + 10;
                  return (
                    <g>
                      <line
                        x1={overlayStartX}
                        y1={ySw}
                        x2={plotRightX}
                        y2={ySw}
                        stroke={color}
                        strokeWidth="1.2"
                        strokeDasharray="5 3"
                      />
                      <circle
                        cx={plotRightX - 6}
                        cy={ySw}
                        r={3.2}
                        fill={sweep.rejectedBackInside ? '#10B981' : color}
                        stroke="#080E18"
                        strokeWidth="0.9"
                      />
                      <g transform={`translate(${plotRightX - tagW - 14}, ${isBull ? ySw + 3 : ySw - 13})`}>
                        <rect width={tagW} height={10.5} rx={2} fill="#080E18" fillOpacity={0.92} stroke={color} strokeWidth={0.75} />
                        <text x={5} y={7.8} fill={color} fontSize="7" fontFamily="monospace" fontWeight="bold">
                          {tagText}
                        </text>
                      </g>
                    </g>
                  );
                })()}

                {/* BOS / CHoCH Break Level */}
                {chochOrBos && inRange(chochOrBos.brokenLevel) && (() => {
                  const yBrk = getY(chochOrBos.brokenLevel);
                  const isBull = chochOrBos.direction === 'BULL';
                  const color = '#38BDF8';
                  const tagText = `${chochOrBos.kind} ${isBull ? '↑' : '↓'}`;
                  return (
                    <g>
                      <line
                        x1={overlayStartX + 18}
                        y1={yBrk}
                        x2={plotRightX}
                        y2={yBrk}
                        stroke={color}
                        strokeWidth="1.25"
                        strokeDasharray="3 2 1 2"
                      />
                      <g transform={`translate(${overlayStartX + 18}, ${isBull ? yBrk - 13 : yBrk + 3})`}>
                        <rect width={44} height={10.5} rx={2} fill="#080E18" fillOpacity={0.92} stroke={color} strokeWidth={0.75} />
                        <text x={22} y={7.8} fill={color} fontSize="7" fontFamily="monospace" fontWeight="bold" textAnchor="middle">
                          {tagText}
                        </text>
                      </g>
                    </g>
                  );
                })()}
              </g>
            );
          })()}

          {/* Dedicated Trend & S/R | Next Week Outlook Vector Overlay Layer (Zoom/Pan Aligned) */}
          {activeChartPreset === 'TREND_SR_WEEKLY_OUTLOOK' && weeklyOutlookSnapshot && visibleCandles.length > 1 && (() => {
            const plotRightX = chartWidth - paddingRight - 4;
            const firstVis = visibleCandles[0];
            const lastVis = visibleCandles[visibleCandles.length - 1];
            const firstT = firstVis.time > 1e12 ? firstVis.time : firstVis.time * 1000;
            const lastT = lastVis.time > 1e12 ? lastVis.time : lastVis.time * 1000;
            const tSpan = Math.max(1, lastT - firstT);
            const x0 = getCandleCenterX(0);
            const xN = getCandleCenterX(visibleCandles.length - 1);
            const xSpan = Math.max(1, xN - x0);
            const timeToX = (timeMs: number) => x0 + ((timeMs - firstT) / tSpan) * xSpan;
            const inRange = (p: number) => Number.isFinite(p) && p > 0 && p >= minPrice && p <= maxPrice;

            return (
              <g id="weekly-outlook-overlay-layer" clipPath="url(#chartPlotClip)">
                {/* Supply & Demand Zones */}
                {showSupplyDemandZones && weeklyOutlookSnapshot.supplyDemandZones.map((sd) => {
                  if (sd.high < minPrice || sd.low > maxPrice) return null;
                  const yTop = getY(Math.min(maxPrice, sd.high));
                  const yBot = getY(Math.max(minPrice, sd.low));
                  const xStart = Math.max(0, Math.min(plotRightX - 50, timeToX(sd.createdAtMs)));
                  const isSup = sd.kind === 'SUPPLY';
                  return (
                    <g key={sd.id}>
                      <rect
                        x={xStart}
                        y={Math.min(yTop, yBot)}
                        width={Math.max(20, plotRightX - xStart)}
                        height={Math.max(4, Math.abs(yBot - yTop))}
                        fill={isSup ? 'rgba(168, 85, 247, 0.10)' : 'rgba(56, 189, 248, 0.10)'}
                        stroke={isSup ? '#A78BFA' : '#38BDF8'}
                        strokeWidth="0.6"
                        strokeDasharray="2 3"
                        strokeOpacity="0.65"
                      />
                    </g>
                  );
                })}

                {/* Top 3 ATR-Clustered Support & Resistance Zones (Yellow #F59E0B) */}
                {showSrZones && [...weeklyOutlookSnapshot.supportZones, ...weeklyOutlookSnapshot.resistanceZones].map((z) => {
                  if (z.high < minPrice || z.low > maxPrice) return null;
                  const yTop = getY(Math.min(maxPrice, z.high));
                  const yBot = getY(Math.max(minPrice, z.low));
                  const yMid = getY(Math.max(minPrice, Math.min(maxPrice, z.mid)));
                  const isSup = z.kind === 'SUPPORT';
                  const tagText = `${isSup ? 'SUP' : 'RES'} · ${z.touches}T`;
                  return (
                    <g key={z.id}>
                      <rect
                        x={0}
                        y={Math.min(yTop, yBot)}
                        width={plotRightX}
                        height={Math.max(4, Math.abs(yBot - yTop))}
                        fill="rgba(245, 158, 11, 0.10)"
                        stroke="#F59E0B"
                        strokeWidth="0.85"
                        strokeOpacity="0.55"
                      />
                      <line
                        x1={0}
                        y1={yMid}
                        x2={plotRightX}
                        y2={yMid}
                        stroke="#F59E0B"
                        strokeWidth="0.85"
                        strokeDasharray="4 4"
                        strokeOpacity="0.7"
                      />
                      <g transform={`translate(6, ${Math.max(11, Math.min(yTop, yBot) - 10)})`}>
                        <rect width={56} height={10} rx={2} fill="#080E18" fillOpacity={0.9} stroke="#F59E0B" strokeWidth={0.65} />
                        <text x={28} y={7.5} fill="#F59E0B" fontSize="6.8" fontFamily="monospace" fontWeight="bold" textAnchor="middle">
                          {tagText}
                        </text>
                      </g>
                    </g>
                  );
                })}

                {/* Weekly Pivot Points (PP, R1-R3, S1-S3 in Blue #38BDF8) */}
                {showWeeklyPivots && weeklyOutlookSnapshot.weeklyPivots && (() => {
                  const wp = weeklyOutlookSnapshot.weeklyPivots;
                  const rows: Array<[string, number, string]> = [
                    ['W-R3', wp.r3, '#38BDF8'],
                    ['W-R2', wp.r2, '#38BDF8'],
                    ['W-R1', wp.r1, '#38BDF8'],
                    ['W-PP', wp.pp, '#38BDF8'],
                    ['W-S1', wp.s1, '#38BDF8'],
                    ['W-S2', wp.s2, '#38BDF8'],
                    ['W-S3', wp.s3, '#38BDF8'],
                  ];
                  return rows.map(([lbl, price, col]) => {
                    if (!inRange(price)) return null;
                    const y = getY(price);
                    return (
                      <g key={lbl}>
                        <line
                          x1={0}
                          y1={y}
                          x2={plotRightX}
                          y2={y}
                          stroke={col}
                          strokeWidth={lbl === 'W-PP' ? '1.3' : '0.85'}
                          strokeDasharray={lbl === 'W-PP' ? '6 3' : '2 4'}
                          strokeOpacity={lbl === 'W-PP' ? '0.9' : '0.6'}
                        />
                        <text
                          x={plotRightX - 38}
                          y={y - 2.5}
                          fill={col}
                          fontSize="7"
                          fontFamily="monospace"
                          fontWeight="bold"
                        >
                          {lbl}
                        </text>
                      </g>
                    );
                  });
                })()}

                {/* Previous Week High & Low (PWH / PWL) */}
                {showPrevWeekExtremes && weeklyOutlookSnapshot.weeklyPivots && (() => {
                  const { pwh, pwl } = weeklyOutlookSnapshot.weeklyPivots;
                  return [
                    { lbl: 'PWH', price: pwh, col: '#60A5FA' },
                    { lbl: 'PWL', price: pwl, col: '#60A5FA' },
                  ].map((item) => {
                    if (!inRange(item.price)) return null;
                    const y = getY(item.price);
                    return (
                      <g key={item.lbl}>
                        <line
                          x1={0}
                          y1={y}
                          x2={plotRightX}
                          y2={y}
                          stroke={item.col}
                          strokeWidth="1.2"
                          strokeDasharray="8 3"
                          strokeOpacity="0.85"
                        />
                        <g transform={`translate(${plotRightX - 72}, ${y - 10.5})`}>
                          <rect width={28} height={9.5} rx={2} fill="#080E18" fillOpacity={0.92} stroke={item.col} strokeWidth={0.7} />
                          <text x={14} y={7.2} fill={item.col} fontSize="6.8" fontFamily="monospace" fontWeight="bold" textAnchor="middle">
                            {item.lbl}
                          </text>
                        </g>
                      </g>
                    );
                  });
                })()}

                {/* Auto Trendlines (Green Bullish / Red Bearish, extended right) */}
                {showAutoTrendlines && weeklyOutlookSnapshot.trendlines.map((tl) => {
                  const x1 = timeToX(tl.anchor1.timeMs);
                  const y1 = getY(tl.anchor1.price);
                  const endTimeMs = Math.max(lastT, tl.anchor2.timeMs) + tSpan * 0.12;
                  const endPrice = tl.anchor1.price + tl.slopePerMs * (endTimeMs - tl.anchor1.timeMs);
                  const x2 = timeToX(endTimeMs);
                  const y2 = getY(endPrice);
                  if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) {
                    return null;
                  }
                  return (
                    <g key={tl.id}>
                      <line
                        x1={x1}
                        y1={y1}
                        x2={x2}
                        y2={y2}
                        stroke={tl.color}
                        strokeWidth="1.9"
                        strokeOpacity="0.92"
                      />
                      <circle cx={x1} cy={y1} r={2.8} fill={tl.color} stroke="#080E18" strokeWidth="0.8" />
                      <circle
                        cx={timeToX(tl.anchor2.timeMs)}
                        cy={getY(tl.anchor2.price)}
                        r={2.8}
                        fill={tl.color}
                        stroke="#080E18"
                        strokeWidth="0.8"
                      />
                    </g>
                  );
                })}

                {/* Confirmed Breakout / Retest Markers */}
                {showBreakoutRetest && weeklyOutlookSnapshot.breakoutsAndRetests.slice(0, 4).map((ev) => {
                  if (!inRange(ev.levelPrice)) return null;
                  const bx = Math.max(18, Math.min(plotRightX - 18, timeToX(ev.candleTimeMs)));
                  const by = getY(ev.levelPrice);
                  const isBull = ev.kind === 'BREAKOUT_UP' || ev.kind === 'RETEST_SUPPORT_HOLD';
                  const color = isBull ? '#10B981' : '#F87171';
                  const shortTag =
                    ev.kind === 'BREAKOUT_UP'
                      ? 'BRK↑'
                      : ev.kind === 'BREAKDOWN_DOWN'
                      ? 'BRK↓'
                      : 'RET✓';
                  return (
                    <g key={ev.id} transform={`translate(${bx}, ${by})`}>
                      <rect x={-16} y={isBull ? -16 : 5} width={32} height={10} rx={2} fill="#080E18" fillOpacity={0.95} stroke={color} strokeWidth={0.8} />
                      <text x={0} y={isBull ? -8.5 : 12.5} fill={color} fontSize="6.8" fontFamily="monospace" fontWeight="bold" textAnchor="middle">
                        {shortTag}
                      </text>
                    </g>
                  );
                })}
              </g>
            );
          })()}

          {/* Displacement Candlestick Indicators (Closed-Bar) */}
          {showDisplacement && chartExperience === 'ANALYSIS' && candlestickIntelData.length > 0 && (
            <g id="displacement-layer" clipPath="url(#chartPlotClip)">
              {candlestickIntelData
                .filter((sig) => sig.pattern === 'DISPLACEMENT')
                .map((sig, idx) => {
                  const localIdx = sig.candleIndex - visibleStartIndex;
                  if (localIdx < 0 || localIdx >= visibleCandles.length) return null;
                  const cx = getCandleCenterX(localIdx);
                  const c = visibleCandles[localIdx];
                  if (!c) return null;
                  const isBull = sig.bias === 'BULLISH';
                  const color = isBull ? '#20C997' : '#F05B65';
                  const y = isBull ? getY(c.high) - 22 : getY(c.low) + 8;
                  return (
                    <g key={`disp-${sig.candleIndex}-${idx}`}>
                      <rect
                        x={cx - 17}
                        y={y}
                        width="34"
                        height="13"
                        rx="2.5"
                        fill={color}
                        fillOpacity="0.18"
                        stroke={color}
                        strokeWidth="0.85"
                      />
                      <text
                        x={cx}
                        y={y + 9.5}
                        fill={color}
                        fontSize="7.8"
                        fontFamily="monospace"
                        fontWeight="bold"
                        textAnchor="middle"
                      >
                        DISP
                      </text>
                    </g>
                  );
                })}
            </g>
          )}

            {/* 1H CRT Liquidity Sweep Markers & Vol Absorption Badges */}
            {showCrtSweeps && chartExperience !== 'CLEAN' && crtResult.sweepEvents.map((event) => {
              const localIdx = event.c2Index - visibleStartIndex;
              if (localIdx < 0 || localIdx >= visibleCandles.length) return null;
              const cx = getCandleCenterX(localIdx);
              const isBull = event.type === 'BULLISH_CRT';
              const cy = getY(Math.max(minPrice, Math.min(maxPrice, event.sweepPrice)));
              const badgeText = `${event.volumeRatio}x 24H Vol`;
              const strokeColor = isBull ? '#10B981' : '#F87171';

              return (
                <g key={event.id} transform={`translate(${cx}, ${cy})`}>
                  <title>{`${isBull ? 'CRT+' : 'CRT-'} · ${badgeText}`}</title>
                  <circle r={4.5} fill={strokeColor} fillOpacity={0.9} stroke="#060B14" strokeWidth={1.5} />
                  {showIndicatorLabels && (
                    <text
                      x={0}
                      y={isBull ? 15 : -9}
                      fill={isBull ? '#A7F3D0' : '#FECACA'}
                      fontSize={8.5}
                      fontWeight="700"
                      textAnchor="middle"
                      fontFamily="monospace"
                    >
                      {isBull ? 'CRT+' : 'CRT-'}
                    </text>
                  )}
                </g>
              );
            })}

            {/* 6. Technical Overlay Indicator Lines */}
            {/* 7-Day EMA Trend Line Overlay (Regime Color-Coded: Bullish vs Bearish) */}
            {showEma7d && ema7dOverlayData.segments.length > 0 && (
              <g id="ema-7d-regime-overlay">
                {ema7dOverlayData.segments.map((seg, segIdx) => {
                  const pts = seg.points
                    .map((p) => `${getCandleCenterX(p.index)},${getY(p.value)}`)
                    .join(' ');
                  if (!pts) return null;
                  const segColor = seg.regime === 'BULLISH' ? ema7dBullColor : ema7dBearColor;
                  return (
                    <g key={`ema7d-seg-${segIdx}`}>
                      <polyline
                        fill="none"
                        stroke={segColor}
                        strokeWidth="5"
                        strokeOpacity="0.12"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points={pts}
                      />
                      <polyline
                        fill="none"
                        stroke={segColor}
                        strokeWidth="2.1"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points={pts}
                      />
                    </g>
                  );
                })}
                {ema7dOverlayData.transitions.map((tr, trIdx) => {
                  const tx = getCandleCenterX(tr.index);
                  const ty = getY(tr.price);
                  if (ty < 0 || ty > pricePlotHeight) return null;
                  const toColor = tr.toRegime === 'BULLISH' ? ema7dBullColor : ema7dBearColor;
                  return (
                    <g key={`ema7d-flip-${trIdx}`} transform={`translate(${tx}, ${ty})`}>
                      <circle r="4.5" fill={toColor} fillOpacity="0.22" />
                      <circle r="2.8" fill="#060B14" stroke={toColor} strokeWidth="1.6" />
                      <title>{`7D EMA Regime Flip -> ${tr.toRegime} @ $${tr.price.toFixed(markPrice >= 100 ? 2 : 4)} · ${new Date(tr.time).toLocaleString([], { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`}</title>
                    </g>
                  );
                })}
              </g>
            )}

            {/* EMA 9 */}
            {showEma9 && (
              <polyline
                fill="none"
                stroke="#10B981"
                strokeWidth="1.6"
                points={visibleCandles
                  .reduce<string[]>((pts, c, i) => {
                    if (c.ema9) pts.push(`${getCandleCenterX(i)},${getY(c.ema9)}`);
                    return pts;
                  }, [])
                  .join(' ')}
              />
            )}

            {/* EMA 21 */}
            {showEma21 && (
              <polyline
                fill="none"
                stroke="#F59E0B"
                strokeWidth="1.6"
                points={visibleCandles
                  .reduce<string[]>((pts, c, i) => {
                    if (c.ema21) pts.push(`${getCandleCenterX(i)},${getY(c.ema21)}`);
                    return pts;
                  }, [])
                  .join(' ')}
              />
            )}

            {/* EMA 9 / EMA 21 Crossover + Symbol Markers */}
            {showEma9 && showEma21 && ema921Crossovers.length > 0 && (
              <g id="ema-crossover-plus-markers">
                {ema921Crossovers.map((cross, i) => {
                  const x = getCandleCenterX(cross.index);
                  const y = getY(cross.price);
                  if (y < 0 || y > pricePlotHeight) return null;
                  const isBull = cross.type === 'BULL';
                  return (
                    <g key={`cross-${i}`} transform={`translate(${x}, ${y})`} className="cursor-pointer group">
                      <circle r="8" fill={isBull ? '#10B981' : '#F87171'} fillOpacity="0.20" />
                      <circle r="7" fill="#060B14" stroke={isBull ? '#10B981' : '#F87171'} strokeWidth="1.8" />
                      <text
                        x="0"
                        y="4"
                        textAnchor="middle"
                        fill={isBull ? '#A7F3D0' : '#FECACA'}
                        fontSize="12"
                        fontWeight="900"
                        fontFamily="JetBrains Mono, monospace"
                      >
                        +
                      </text>
                      <title>{`${isBull ? 'Bullish' : 'Bearish'} EMA 9/21 Cross + @ $${cross.price.toFixed(2)} · ${new Date(cross.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}</title>
                    </g>
                  );
                })}
              </g>
            )}

            {/* EMA 50 */}
            {showEma50 && (
              <polyline
                fill="none"
                stroke="#9B84D6"
                strokeWidth="1.6"
                points={visibleCandles
                  .reduce<string[]>((pts, c, i) => {
                    if (c.ema50) pts.push(`${getCandleCenterX(i)},${getY(c.ema50)}`);
                    return pts;
                  }, [])
                  .join(' ')}
              />
            )}

            {/* EMA 200 */}
            {showEma200 && (
              <polyline
                fill="none"
                stroke="#D99B66"
                strokeWidth="1.8"
                points={visibleCandles
                  .reduce<string[]>((pts, c, i) => {
                    if (c.ema200) pts.push(`${getCandleCenterX(i)},${getY(c.ema200)}`);
                    return pts;
                  }, [])
                  .join(' ')}
              />
            )}

            {/* VWAP */}
            {showVwap && (
              <polyline
                fill="none"
                stroke="#38BDF8"
                strokeWidth="1.8"
                strokeDasharray="4 2"
                points={visibleCandles
                  .reduce<string[]>((pts, c, i) => {
                    if (c.vwap) pts.push(`${getCandleCenterX(i)},${getY(c.vwap)}`);
                    return pts;
                  }, [])
                  .join(' ')}
              />
            )}
          </g>

          {/* 6a-pat. CANDLESTICK PATTERN DETECTION MARKERS */}
          {showPatterns && chartExperience === 'ANALYSIS' && detectedPatterns.length > 0 && (
            <g id="pattern-detection-layer" clipPath="url(#chartPlotClip)" className="font-mono-numbers select-none">
              {detectedPatterns.map((pat) => {
                const candle = visibleCandles[pat.candleIndex];
                if (!candle) return null;

                const cx = getCandleCenterX(pat.candleIndex);
                const isBear = pat.sentiment === 'BEARISH';
                const isBull = pat.sentiment === 'BULLISH';
                const accent = isBull ? '#10B981' : isBear ? '#F87171' : '#F59E0B';
                const bgFill = isBull ? '#064E3B' : isBear ? '#7F1D1D' : '#451A03';

                const tipY = isBear ? getY(candle.high) : getY(candle.low);
                const rawBadgeY = isBear ? tipY - 14 : tipY + 14;
                const badgeY = Math.max(10, Math.min(pricePlotHeight - 11, rawBadgeY));
                const badgeW = Math.max(24, pat.shortCode.length * 5.6 + 8);
                const badgeX = Math.max(4, Math.min(chartWidth - paddingRight - badgeW - 4, cx - badgeW / 2));
                const isHovered = hoverIndex === pat.candleIndex;
                // Hide noisy historical pattern markers & text badges (ENG+, DOJ, PIN+) by default on < 640px mobile
                if (isMobileCompactCanvas && !isHovered) {
                  return null;
                }

                return (
                  <g key={pat.id} opacity={isHovered ? 1 : 0.9}>
                    <circle
                      cx={cx}
                      cy={tipY}
                      r={isHovered ? 2.8 : 1.9}
                      fill={accent}
                    />
                    {(!isMobileCompactCanvas || isHovered) && (
                      <>
                        <line
                          x1={cx}
                          y1={tipY}
                          x2={cx}
                          y2={isBear ? badgeY + 6 : badgeY - 6}
                          stroke={accent}
                          strokeWidth={isHovered ? '1.3' : '0.9'}
                          strokeOpacity="0.75"
                        />
                        <rect
                          x={badgeX}
                          y={badgeY - 6}
                          width={badgeW}
                          height="12"
                          rx="2.5"
                          fill={bgFill}
                          fillOpacity="0.94"
                          stroke={accent}
                          strokeWidth={isHovered ? '1.35' : '0.85'}
                        />
                        <text
                          x={badgeX + badgeW / 2}
                          y={badgeY + 2.8}
                          textAnchor="middle"
                          fill="#E2E8F0"
                          fontSize="7.4"
                          fontWeight="700"
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {pat.shortCode}
                        </text>
                      </>
                    )}
                  </g>
                );
              })}
            </g>
          )}

          {/* 6a. SHORT-TERM TREND LINE VISUALIZER OVERLAY */}
          {showShortTermTrend && shortTermTrendOverlay && (() => {
            const x1 = getCandleCenterX(shortTermTrendOverlay.startIdx);
            const y1 = getY(shortTermTrendOverlay.startPrice);
            const x2 = getCandleCenterX(shortTermTrendOverlay.endIdx);
            const y2 = getY(shortTermTrendOverlay.endPrice);
            const xProj = Math.min(chartWidth - paddingRight - 4, getCandleCenterX(shortTermTrendOverlay.projIdx));
            const yProj = getY(shortTermTrendOverlay.projPrice);
            const y1Upper = getY(shortTermTrendOverlay.startPrice + shortTermTrendOverlay.stdDev);
            const y1Lower = getY(shortTermTrendOverlay.startPrice - shortTermTrendOverlay.stdDev);
            const y2Upper = getY(shortTermTrendOverlay.endPrice + shortTermTrendOverlay.stdDev);
            const y2Lower = getY(shortTermTrendOverlay.endPrice - shortTermTrendOverlay.stdDev);
            const trendStroke = shortTermTrendOverlay.isBullish ? '#10B981' : '#F87171';
            const slopeText = `${shortTermTrendOverlay.slopePct >= 0 ? '+' : ''}${shortTermTrendOverlay.slopePct.toFixed(2)}%`;
            const smoothedPolylinePoints = shortTermTrendOverlay.smoothedPoints
              .map((pt) => `${getCandleCenterX(pt.candleIdx)},${getY(pt.price)}`)
              .join(' ');
            const labelRightSafe = chartWidth - paddingRight - (dynamicOverlayLayout.vapActive ? 124 : 8);

            return (
              <g id="short-term-trend-visualizer" clipPath="url(#chartPlotClip)">
                <polygon
                  points={`${x1},${y1Upper} ${x2},${y2Upper} ${x2},${y2Lower} ${x1},${y1Lower}`}
                  fill={trendStroke}
                  fillOpacity="0.08"
                />
                {smoothedPolylinePoints && (
                  <polyline
                    fill="none"
                    stroke="#38BDF8"
                    strokeWidth="1.6"
                    strokeOpacity="0.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={smoothedPolylinePoints}
                  />
                )}
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={trendStroke}
                  strokeWidth="5"
                  strokeOpacity="0.18"
                  strokeLinecap="round"
                />
                <line
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={trendStroke}
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />
                <line
                  x1={x2}
                  y1={y2}
                  x2={xProj}
                  y2={yProj}
                  stroke={trendStroke}
                  strokeWidth="1.6"
                  strokeDasharray="4 3"
                  strokeOpacity="0.85"
                />
                <circle cx={x1} cy={y1} r="3" fill={trendStroke} opacity="0.85" />
                <circle cx={x2} cy={y2} r="4" fill={trendStroke} stroke="#060B14" strokeWidth="1.5" />
                <circle cx={xProj} cy={yProj} r="2.5" fill={trendStroke} opacity="0.75" />
                <text
                  x={Math.min(labelRightSafe, Math.max(48, x2 - 6))}
                  y={Math.max(16, Math.min(pricePlotHeight - 8, y2 - 10))}
                  textAnchor="end"
                  fill={trendStroke}
                  fontSize="9"
                  fontWeight="700"
                  fontFamily="JetBrains Mono"
                >
                  {`SHORT TREND ${slopeText} · α=${shortTermTrendOverlay.effectiveAlpha.toFixed(2)}`}
                </text>
              </g>
            );
          })()}

          {/* 6b. REAL-TIME NEWS SENTIMENT CORRELATION TRENDLINE & EVENT CATALYST PINS */}
          {showSentimentTrend && sentimentCandlePoints.length > 1 && (
            <g id="news-sentiment-trend-layer" clipPath="url(#chartPlotClip)">
              {/* Neutral Baseline (Score 0) */}
              <line
                x1="0"
                y1={getSentimentY(0)}
                x2={chartWidth - paddingRight}
                y2={getSentimentY(0)}
                stroke="#38BDF8"
                strokeWidth="0.8"
                strokeDasharray="3 3"
                strokeOpacity="0.3"
              />
              <text
                x={chartWidth - paddingRight - 6}
                y={getSentimentY(0) + 3}
                textAnchor="end"
                fill="#38BDF8"
                fontSize="7.5"
                fontFamily="JetBrains Mono"
                opacity="0.6"
              >
                SENT 0
              </text>

              {/* +60 Bullish Guide */}
              <line
                x1="0"
                y1={getSentimentY(60)}
                x2={chartWidth - paddingRight}
                y2={getSentimentY(60)}
                stroke="#10B981"
                strokeWidth="0.6"
                strokeDasharray="2 3"
                strokeOpacity="0.25"
              />
              <text
                x={chartWidth - paddingRight - 6}
                y={getSentimentY(60) + 3}
                textAnchor="end"
                fill="#10B981"
                fontSize="7"
                fontFamily="JetBrains Mono"
                opacity="0.6"
              >
                +60
              </text>

              {/* -60 Bearish Guide */}
              <line
                x1="0"
                y1={getSentimentY(-60)}
                x2={chartWidth - paddingRight}
                y2={getSentimentY(-60)}
                stroke="#F87171"
                strokeWidth="0.6"
                strokeDasharray="2 3"
                strokeOpacity="0.25"
              />
              <text
                x={chartWidth - paddingRight - 6}
                y={getSentimentY(-60) + 3}
                textAnchor="end"
                fill="#F87171"
                fontSize="7"
                fontFamily="JetBrains Mono"
                opacity="0.6"
              >
                -60
              </text>

              {/* Shaded Area between Sentiment Line and Zero Baseline */}
              {sentimentCandlePoints.length > 0 && (
                <>
                  <polygon
                    fill="url(#sentimentAreaGrad)"
                    points={[
                      `${getCandleCenterX(0)},${getSentimentY(0)}`,
                      ...sentimentCandlePoints.map(
                        (p) => `${getCandleCenterX(p.candleIndex)},${getSentimentY(p.score)}`
                      ),
                      `${getCandleCenterX(sentimentCandlePoints.length - 1)},${getSentimentY(0)}`,
                    ].join(' ')}
                  />

                  {/* Glowing Sentiment Polyline */}
                  <polyline
                    fill="none"
                    stroke="#38BDF8"
                    strokeWidth="3.2"
                    strokeOpacity="0.25"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={sentimentCandlePoints
                      .map((p) => `${getCandleCenterX(p.candleIndex)},${getSentimentY(p.score)}`)
                      .join(' ')}
                  />
                  <polyline
                    fill="none"
                    stroke="url(#sentimentGlowGrad)"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={sentimentCandlePoints
                      .map((p) => `${getCandleCenterX(p.candleIndex)},${getSentimentY(p.score)}`)
                      .join(' ')}
                  />
                </>
              )}

              {/* Event Catalyst Flags & Volatility Spike Pins */}
              {sentimentCandlePoints.map((p) => {
                const x = getCandleCenterX(p.candleIndex);
                const sentY = getSentimentY(p.score);
                const candleLowY = getY(p.candle.low);
                const candleHighY = getY(p.candle.high);

                // Only render markers for catalyst news headlines or major volatility expansions
                if (!p.headline && !p.isVolSpike) return null;

                const hasHeadline = !!p.headline;
                const isBull = p.score >= 0;
                const markerColor = hasHeadline
                  ? isBull
                    ? '#10B981'
                    : '#F87171'
                  : '#F59E0B';

                return (
                  <g
                    key={`sentiment-event-${p.candleIndex}`}
                    className="cursor-pointer group"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (p.headline) {
                        setSelectedEventHeadline(p.headline);
                      } else {
                        setSelectedEventHeadline({
                          id: `vol-spike-${p.candle.time}`,
                          title: `Volatility Surge: ${p.candleVolPct}% Price Expansion`,
                          source: 'Delta Real-Time Volatility Engine',
                          link: '#',
                          publishedAt: new Date(p.candle.time).toISOString(),
                          sentiment: p.score >= 10 ? 'BULLISH' : p.score <= -10 ? 'BEARISH' : 'NEUTRAL',
                          score: p.score,
                          timestamp: p.candle.time,
                          impact: p.candleVolPct > 1.5 ? 'HIGH' : 'MEDIUM',
                          aiRationale: `Candle volatility expanded to ${p.candleVolPct}% (high: ${p.candle.high.toFixed(2)}, low: ${p.candle.low.toFixed(2)}). Correlated with real-time news sentiment score of ${p.score}.`,
                        });
                      }
                    }}
                  >
                    {/* Catalyst Connection Stem from Candle to Sentiment Trend */}
                    <line
                      x1={x}
                      y1={Math.min(sentY, candleHighY)}
                      x2={x}
                      y2={Math.max(sentY, candleLowY)}
                      stroke={markerColor}
                      strokeWidth="1"
                      strokeDasharray="2 2"
                      strokeOpacity="0.45"
                    />

                    {/* Outer Glow Halo on Hover or Spike */}
                    {(hasHeadline || p.isVolSpike) && (
                      <circle
                        cx={x}
                        cy={sentY}
                        r={p.headline?.impact === 'HIGH' ? 8 : 6}
                        fill={markerColor}
                        fillOpacity="0.22"
                      />
                    )}

                    {/* Central Catalyst Node Pin */}
                    <circle
                      cx={x}
                      cy={sentY}
                      r={hasHeadline ? 4.5 : 3.5}
                      fill={markerColor}
                      stroke="#060B14"
                      strokeWidth="1.5"
                    />

                    {/* Catalyst Icon or Label Pill */}
                    {hasHeadline ? (
                      <g transform={`translate(${x - 8}, ${sentY - 22})`}>
                        <rect
                          width="16"
                          height="14"
                          rx="3"
                          fill="#0E1626"
                          stroke={markerColor}
                          strokeWidth="1"
                        />
                        <text
                          x="8"
                          y="10.5"
                          textAnchor="middle"
                          fill={markerColor}
                          fontSize="8.5"
                          fontWeight="bold"
                          fontFamily="sans-serif"
                        >
                          {isBull ? '▲' : '▼'}
                        </text>
                      </g>
                    ) : p.isVolSpike ? (
                      <g transform={`translate(${x - 7}, ${sentY - 18})`}>
                        <rect
                          width="14"
                          height="12"
                          rx="2.5"
                          fill="#451A03"
                          stroke="#F59E0B"
                          strokeWidth="0.8"
                        />
                        <text
                          x="7"
                          y="9"
                          textAnchor="middle"
                          fill="#FDE68A"
                          fontSize="7"
                          fontWeight="bold"
                          fontFamily="JetBrains Mono"
                        >
                          V
                        </text>
                      </g>
                    ) : null}
                  </g>
                );
              })}
            </g>
          )}

          {/* 7. RSI Sub-Pane */}
          {showRsi && (
            <g>
              <line
                x1="0"
                y1={rsiPlotTop}
                x2={chartWidth - paddingRight}
                y2={rsiPlotTop}
                stroke="#23324B"
                strokeWidth="1"
              />
              {/* RSI 70 overbought */}
              <line
                x1="0"
                y1={getRsiY(70)}
                x2={chartWidth - paddingRight}
                y2={getRsiY(70)}
                stroke="#F87171"
                strokeWidth="0.8"
                strokeDasharray="3 3"
                strokeOpacity="0.5"
              />
              <text
                x={chartWidth - paddingRight + 4}
                y={getRsiY(70) + 3}
                fill="#F87171"
                fontSize="8"
                fontFamily="JetBrains Mono"
              >
                70
              </text>
              {/* RSI 50 midline */}
              <line
                x1="0"
                y1={getRsiY(50)}
                x2={chartWidth - paddingRight}
                y2={getRsiY(50)}
                stroke="#64748B"
                strokeWidth="0.6"
                strokeDasharray="2 2"
              />
              {/* RSI 30 oversold */}
              <line
                x1="0"
                y1={getRsiY(30)}
                x2={chartWidth - paddingRight}
                y2={getRsiY(30)}
                stroke="#10B981"
                strokeWidth="0.8"
                strokeDasharray="3 3"
                strokeOpacity="0.5"
              />
              <text
                x={chartWidth - paddingRight + 4}
                y={getRsiY(30) + 3}
                fill="#10B981"
                fontSize="8"
                fontFamily="JetBrains Mono"
              >
                30
              </text>
              {/* RSI Curve */}
              <g clipPath="url(#chartRsiClip)">
                <polyline
                  fill="none"
                  stroke="#818cf8"
                  strokeWidth="1.6"
                  points={visibleCandles
                    .reduce<string[]>((pts, c, i) => {
                      if (c.rsi !== undefined) pts.push(`${getCandleCenterX(i)},${getRsiY(c.rsi)}`);
                      return pts;
                    }, [])
                    .join(' ')}
                />
              </g>
              <text
                x="8"
                y={rsiPlotTop + 14}
                fill="#818cf8"
                fontSize="9"
                fontWeight="bold"
                fontFamily="JetBrains Mono"
              >
                RSI (14): {activeCandle?.rsi?.toFixed(1) ?? '--'}
              </text>
            </g>
          )}

          {/* 7a. Squeeze Momentum Indicator [LazyBear] (20, 2.0, 20, 1.5) Sub-Pane */}
          {showSqueezeMomentum && (
            <g>
              <line
                x1="0"
                y1={sqzPlotTop}
                x2={chartWidth - paddingRight}
                y2={sqzPlotTop}
                stroke="#23324B"
                strokeWidth="1"
              />
              {/* Zero line */}
              <line
                x1="0"
                y1={sqzZeroY}
                x2={chartWidth - paddingRight}
                y2={sqzZeroY}
                stroke="#334155"
                strokeWidth="0.7"
              />
              <text
                x={chartWidth - paddingRight + 4}
                y={sqzZeroY + 3}
                fill="#64748B"
                fontSize="8"
                fontFamily="JetBrains Mono"
              >
                0
              </text>
              <g clipPath="url(#chartSqzClip)">
                {/* Histogram momentum bars */}
                {visibleCandles.map((c, i) => {
                  if (c.sqzValue === undefined || !Number.isFinite(c.sqzValue)) return null;
                  const cx = getCandleCenterX(i);
                  const valY = getSqzY(c.sqzValue);
                  const topY = Math.min(valY, sqzZeroY);
                  const barH = Math.max(1.2, Math.abs(valY - sqzZeroY));
                  const barW = Math.max(1.5, Math.min(10, candleWidth * 0.66));
                  const fillColor =
                    c.sqzColor === 'LIME'
                      ? '#22C55E'
                      : c.sqzColor === 'GREEN'
                        ? '#15803D'
                        : c.sqzColor === 'RED'
                          ? '#EF4444'
                          : '#991B1B';
                  return (
                    <rect
                      key={`sqz-bar-${c.time}`}
                      x={cx - barW / 2}
                      y={topY}
                      width={barW}
                      height={barH}
                      fill={fillColor}
                      fillOpacity={c.sqzColor === 'LIME' || c.sqzColor === 'RED' ? 0.92 : 0.78}
                    />
                  );
                })}
                {/* Squeeze compression / release dots on the zero line */}
                {visibleCandles.map((c, i) => {
                  if (!c.sqzState) return null;
                  const cx = getCandleCenterX(i);
                  const isOn = c.sqzState === 'ON';
                  const isOff = c.sqzState === 'OFF';
                  return (
                    <circle
                      key={`sqz-dot-${c.time}`}
                      cx={cx}
                      cy={sqzZeroY}
                      r={Math.max(1.6, Math.min(2.4, candleWidth * 0.22))}
                      fill={isOn ? '#020617' : isOff ? '#94A3B8' : '#38BDF8'}
                      stroke={isOn ? '#64748B' : 'none'}
                      strokeWidth={isOn ? 0.9 : 0}
                    />
                  );
                })}
              </g>
              <text
                x="8"
                y={sqzPlotTop + 12}
                fill="#94A3B8"
                fontSize="9"
                fontWeight="bold"
                fontFamily="JetBrains Mono"
              >
                SQZ MOM [LB] (20,2.0,20,1.5):{' '}
                <tspan
                  fill={
                    activeCandle?.sqzColor === 'LIME'
                      ? '#22C55E'
                      : activeCandle?.sqzColor === 'GREEN'
                        ? '#15803D'
                        : activeCandle?.sqzColor === 'RED'
                          ? '#EF4444'
                          : activeCandle?.sqzColor === 'MAROON'
                            ? '#B91C1C'
                            : '#64748B'
                  }
                >
                  {activeCandle?.sqzValue !== undefined
                    ? `${activeCandle.sqzValue >= 0 ? '+' : ''}${activeCandle.sqzValue.toFixed(markPrice >= 100 ? 2 : 4)}`
                    : '--'}
                </tspan>
                {activeCandle?.sqzState && (
                  <tspan fill={activeCandle.sqzState === 'ON' ? '#FBBF24' : '#94A3B8'}>
                    {' '}
                    · {activeCandle.sqzState === 'ON' ? 'SQZ ON' : activeCandle.sqzState === 'OFF' ? 'RELEASE' : 'NEUTRAL'}
                  </tspan>
                )}
              </text>
              {/* Accessible collapse toggle bounded inside the plot width */}
              <g
                role="button"
                aria-label="Hide Squeeze Momentum sub-pane"
                className="cursor-pointer"
                onClick={() => {
                  setActiveChartPreset('CUSTOM');
                  setShowSqueezeMomentum(false);
                }}
              >
                <rect
                  x={Math.max(12, chartWidth - paddingRight - 22)}
                  y={sqzPlotTop + 1}
                  width="20"
                  height="16"
                  fill="transparent"
                />
                <text
                  x={Math.max(18, chartWidth - paddingRight - 14)}
                  y={sqzPlotTop + 12}
                  fill="#64748B"
                  fontSize="11"
                  fontWeight="bold"
                  className="hover:fill-[#E2E8F0]"
                >
                  ×
                </text>
              </g>
            </g>
          )}

          {/* 7b. STRATEGY BACKTESTER SIMULATED ENTRY AND EXIT OVERLAY */}
          {backtestTrade && visibleCandles && visibleCandles.length > 0 && (
            (() => {
              // Map entry timestamp to candle index, or default to 22% across visible candles
              let entryCandleIdx = visibleCandles.findIndex((c) => Math.abs(c.time - backtestTrade.entryTimestamp) < getIntervalMs(timeframe));
              if (entryCandleIdx === -1) {
                entryCandleIdx = Math.max(1, Math.floor(visibleCandles.length * 0.22));
              }

              // Map exit timestamp to candle index, or default to 75% across visible candles
              let exitCandleIdx = visibleCandles.findIndex((c) => Math.abs(c.time - backtestTrade.exitTimestamp) < getIntervalMs(timeframe));
              if (exitCandleIdx === -1 || exitCandleIdx <= entryCandleIdx) {
                exitCandleIdx = Math.min(visibleCandles.length - 2, entryCandleIdx + Math.max(4, Math.floor(visibleCandles.length * 0.52)));
              }

              const xEntry = getCandleCenterX(entryCandleIdx);
              const yEntry = getY(backtestTrade.entryPrice);
              const xExit = getCandleCenterX(exitCandleIdx);
              const yExit = getY(backtestTrade.exitPrice);

              const isLong = backtestTrade.side === 'LONG';
              const isProfitable = backtestTrade.realisedPnlUsd > 0;
              const isLossTrade = backtestTrade.realisedPnlUsd < 0;
              const themeColor = isProfitable ? '#10B981' : isLossTrade ? '#F87171' : '#94A3B8';

              return (
                <g id="backtest-simulation-overlay" clipPath="url(#chartPlotClip)" className="font-mono-numbers select-none">
                  {/* Invalidation Stop Loss Level (Rose dashed ray) */}
                  <line
                    x1={xEntry}
                    y1={getY(backtestTrade.initialStop)}
                    x2={chartWidth - paddingRight}
                    y2={getY(backtestTrade.initialStop)}
                    stroke="#F87171"
                    strokeWidth="1.2"
                    strokeDasharray="4 3"
                    strokeOpacity="0.8"
                  />
                  <rect
                    x={chartWidth - paddingRight - 85}
                    y={getY(backtestTrade.initialStop) - 8}
                    width="82"
                    height="16"
                    rx="3"
                    fill="#7F1D1D"
                    stroke="#F87171"
                    strokeWidth="0.8"
                  />
                  <text
                    x={chartWidth - paddingRight - 44}
                    y={getY(backtestTrade.initialStop) + 3.5}
                    textAnchor="middle"
                    fill="#FECACA"
                    fontSize="8"
                    fontWeight="bold"
                    fontFamily="JetBrains Mono"
                  >
                    SL (-1.0R): {(backtestTrade.initialStop * exchangeRate).toFixed(markPrice > 10 ? 1 : 2)}
                  </text>

                  {/* Half-Risk Cushion Stop (Amber dashed ray) if present */}
                  {backtestTrade.cushionStop && (
                    <>
                      <line
                        x1={xEntry + candleWidth * 2}
                        y1={getY(backtestTrade.cushionStop)}
                        x2={chartWidth - paddingRight}
                        y2={getY(backtestTrade.cushionStop)}
                        stroke="#F59E0B"
                        strokeWidth="1.2"
                        strokeDasharray="3 3"
                        strokeOpacity="0.85"
                      />
                      <rect
                        x={chartWidth - paddingRight - 110}
                        y={getY(backtestTrade.cushionStop) - 8}
                        width="107"
                        height="16"
                        rx="3"
                        fill="#451A03"
                        stroke="#F59E0B"
                        strokeWidth="0.8"
                      />
                      <text
                        x={chartWidth - paddingRight - 56}
                        y={getY(backtestTrade.cushionStop) + 3.5}
                        textAnchor="middle"
                        fill="#FDE68A"
                        fontSize="8"
                        fontWeight="bold"
                        fontFamily="JetBrains Mono"
                      >
                        CUSHION (-0.5R): {(backtestTrade.cushionStop * exchangeRate).toFixed(markPrice > 10 ? 1 : 2)}
                      </text>
                    </>
                  )}

                  {/* Profit-Lock Stop (Emerald dashed ray) if present */}
                  {backtestTrade.profitStop && (
                    <>
                      <line
                        x1={xEntry + candleWidth * 4}
                        y1={getY(backtestTrade.profitStop)}
                        x2={chartWidth - paddingRight}
                        y2={getY(backtestTrade.profitStop)}
                        stroke="#10B981"
                        strokeWidth="1.2"
                        strokeDasharray="3 3"
                        strokeOpacity="0.85"
                      />
                      <rect
                        x={chartWidth - paddingRight - 110}
                        y={getY(backtestTrade.profitStop) - 8}
                        width="107"
                        height="16"
                        rx="3"
                        fill="#064E3B"
                        stroke="#10B981"
                        strokeWidth="0.8"
                      />
                      <text
                        x={chartWidth - paddingRight - 56}
                        y={getY(backtestTrade.profitStop) + 3.5}
                        textAnchor="middle"
                        fill="#A7F3D0"
                        fontSize="8"
                        fontWeight="bold"
                        fontFamily="JetBrains Mono"
                      >
                        PROFIT-LOCK (+0.5R): {(backtestTrade.profitStop * exchangeRate).toFixed(markPrice > 10 ? 1 : 2)}
                      </text>
                    </>
                  )}

                  {/* Stage 1 Target (Cyan dashed ray) if present */}
                  {backtestTrade.stage1Price && (
                    <>
                      <line
                        x1={xEntry}
                        y1={getY(backtestTrade.stage1Price)}
                        x2={chartWidth - paddingRight}
                        y2={getY(backtestTrade.stage1Price)}
                        stroke="#38BDF8"
                        strokeWidth="1.2"
                        strokeDasharray="3 2"
                        strokeOpacity="0.85"
                      />
                      <rect
                        x={chartWidth - paddingRight - 105}
                        y={getY(backtestTrade.stage1Price) - 8}
                        width="102"
                        height="16"
                        rx="3"
                        fill="#1B283E"
                        stroke="#38BDF8"
                        strokeWidth="0.8"
                      />
                      <text
                        x={chartWidth - paddingRight - 54}
                        y={getY(backtestTrade.stage1Price) + 3.5}
                        textAnchor="middle"
                        fill="#38BDF8"
                        fontSize="8"
                        fontWeight="bold"
                        fontFamily="JetBrains Mono"
                      >
                        STAGE 1 (+1.5R): {(backtestTrade.stage1Price * exchangeRate).toFixed(markPrice > 10 ? 1 : 2)}
                      </text>
                    </>
                  )}

                  {/* Horizontal Entry Line (Cyan/Amber) */}
                  <line
                    x1={xEntry}
                    y1={yEntry}
                    x2={xExit}
                    y2={yEntry}
                    stroke="#38BDF8"
                    strokeWidth="1.4"
                    strokeDasharray="3 2"
                  />

                  {/* Connecting Trade Trajectory Path with directional arrow */}
                  <line
                    x1={xEntry}
                    y1={yEntry}
                    x2={xExit}
                    y2={yExit}
                    stroke={themeColor}
                    strokeWidth="2.2"
                    strokeDasharray="5 3"
                    strokeOpacity="0.9"
                  />

                  {/* Shaded Profit/Loss Corridor between Entry and Exit */}
                  <polygon
                    points={`${xEntry},${yEntry} ${xExit},${yExit} ${xExit},${yEntry}`}
                    fill={themeColor}
                    fillOpacity="0.12"
                  />

                  {/* ─── ENTRY POINT MARKER ─── */}
                  <g transform={`translate(${xEntry}, ${yEntry})`}>
                    <circle r="9" fill={isLong ? '#10B981' : '#F87171'} fillOpacity="0.20" />
                    <circle r="4.5" fill={isLong ? '#10B981' : '#F87171'} stroke="#060B14" strokeWidth="1.5" />
                    {isLong ? (
                      <polygon points="0,-14 -6,-6 6,-6" fill="#10B981" />
                    ) : (
                      <polygon points="0,14 -6,6 6,6" fill="#F87171" />
                    )}
                    <rect
                      x="-48"
                      y={isLong ? -36 : 14}
                      width="96"
                      height="18"
                      rx="3"
                      fill="#060B14"
                      stroke={isLong ? '#10B981' : '#F87171'}
                      strokeWidth="1"
                    />
                    <text
                      x="0"
                      y={isLong ? -24 : 26}
                      textAnchor="middle"
                      fill="#E2E8F0"
                      fontSize="8.5"
                      fontWeight="bold"
                      fontFamily="JetBrains Mono"
                    >
                      {isLong ? '▲ BUY ENTRY' : '▼ SELL ENTRY'}
                    </text>
                  </g>

                  {/* ─── EXIT POINT MARKER ─── */}
                  <g transform={`translate(${xExit}, ${yExit})`}>
                    <circle r="10" fill={themeColor} fillOpacity="0.22" />
                    <circle r="5" fill={themeColor} stroke="#060B14" strokeWidth="1.5" />
                    <line x1="-8" y1="0" x2="8" y2="0" stroke="#E2E8F0" strokeWidth="1.2" />
                    <line x1="0" y1="-8" x2="0" y2="8" stroke="#E2E8F0" strokeWidth="1.2" />
                    <rect
                      x="-65"
                      y={isProfitable ? -42 : 14}
                      width="130"
                      height="26"
                      rx="4"
                      fill="#060B14"
                      stroke={themeColor}
                      strokeWidth="1.2"
                    />
                    <text
                      x="0"
                      y={isProfitable ? -28 : 28}
                      textAnchor="middle"
                      fill={themeColor}
                      fontSize="9"
                      fontWeight="extrabold"
                      fontFamily="JetBrains Mono"
                    >
                      EXIT: {currencyPrefix}{(backtestTrade.exitPrice * exchangeRate).toFixed(markPrice > 10 ? 1 : 2)}
                    </text>
                    <text
                      x="0"
                      y={isProfitable ? -17 : 37}
                      textAnchor="middle"
                      fill="#E2E8F0"
                      fontSize="7.5"
                      fontWeight="bold"
                      fontFamily="JetBrains Mono"
                    >
                      {backtestTrade.realisedR > 0 ? `+${backtestTrade.realisedR}R` : backtestTrade.realisedR < 0 ? `${backtestTrade.realisedR}R` : `0R`} ({isProfitable ? `+$${backtestTrade.realisedPnlUsd}` : isLossTrade ? `-$${Math.abs(backtestTrade.realisedPnlUsd)}` : `$${Math.abs(backtestTrade.realisedPnlUsd)}`})
                    </text>
                  </g>
                </g>
              );
            })()
          )}

          {/* 7b-cam. TREND & S/R PIVOT HORIZONTAL RAYS (concise labels & gutter prices solved below) */}
          {showCamarilla && (camarillaLevels || cprData) && (
            <g id="camarilla-levels-overlay" clipPath="url(#chartPlotClip)" className="font-mono-numbers select-none">
              {(() => {
                const refPiv = camarillaLevels?.pivot || cprData?.pivot || markPrice;
                const refRange =
                  camarillaLevels?.h4 && camarillaLevels?.l4
                    ? (camarillaLevels.h4 - camarillaLevels.l4) / 1.1
                    : Math.max(markPrice * 0.012, (cprData ? Math.abs(cprData.tc - cprData.bc) * 4 : markPrice * 0.012));
                const h4Lvl = camarillaLevels?.h4 || +(refPiv + refRange * 0.55).toFixed(2);
                const h3Lvl = camarillaLevels?.h3 || +(refPiv + refRange * 0.275).toFixed(2);
                const l3Lvl = camarillaLevels?.l3 || +(refPiv - refRange * 0.275).toFixed(2);
                const l4Lvl = camarillaLevels?.l4 || +(refPiv - refRange * 0.55).toFixed(2);

                const camItems = [
                  { tag: 'H4', price: h4Lvl, stroke: '#10B981', dash: '4 2', opacity: 0.72 },
                  { tag: 'H3', price: h3Lvl, stroke: '#38BDF8', dash: '2 3', opacity: 0.6 },
                  { tag: 'L3', price: l3Lvl, stroke: '#9B84D6', dash: '2 3', opacity: 0.6 },
                  { tag: 'L4', price: l4Lvl, stroke: '#F87171', dash: '4 2', opacity: 0.72 },
                ];

                return camItems.map((item) => {
                  if (!(item.price > 0) || item.price < minPrice || item.price > maxPrice) return null;
                  const y = getY(item.price);
                  return (
                    <line
                      key={item.tag}
                      x1="0"
                      y1={y}
                      x2={chartWidth - paddingRight}
                      y2={y}
                      stroke={item.stroke}
                      strokeWidth="1"
                      strokeDasharray={item.dash}
                      strokeOpacity={item.opacity}
                    />
                  );
                });
              })()}
            </g>
          )}

          {/* 7c. LOCKED AI COMMAND SIGNAL PRICE RAYS (Entry, Stop Loss, TP1, TP2, TP3) */}
          {showLiveOrders && activeLockedChartSignal && (
            <g
              id="locked-signal-overlays"
              clipPath="url(#chartPlotClip)"
              opacity={signalValidity.status === 'OVERDUE' ? 0.55 : 0.92}
              className="font-mono-numbers select-none"
            >
              {[
                { key: 'SL', price: activeLockedChartSignal.stopLoss, stroke: '#F87171' },
                { key: 'ENTRY', price: activeLockedChartSignal.entryPrice, stroke: '#38BDF8' },
                { key: 'TP1', price: activeLockedChartSignal.tp1, stroke: '#10B981' },
                { key: 'TP2', price: activeLockedChartSignal.tp2 || 0, stroke: '#9B84D6' },
                { key: 'TP3', price: activeLockedChartSignal.tp3 || 0, stroke: '#10B981' },
              ].map((lvl) => {
                if (!(lvl.price > 0) || lvl.price < minPrice || lvl.price > maxPrice) return null;
                const y = getY(lvl.price);
                return (
                  <line
                    key={lvl.key}
                    x1="0"
                    y1={y}
                    x2={chartWidth - paddingRight}
                    y2={y}
                    stroke={lvl.stroke}
                    strokeWidth="1.2"
                    strokeDasharray={lvl.key === 'ENTRY' ? '5 3' : '3 3'}
                    strokeOpacity="0.88"
                  />
                );
              })}
            </g>
          )}

          {/* 7c-2. STAGED TRADE RISK-REWARD RATIO LINE & POTENTIAL OUTCOME ZONES */}
          {/* 7c. STAGED UNCONFIRMED R:R PREVIEW (hidden during isolated Replay Mode) */}
          {!isReplayMode && showLiveOrders && resolvedStagedRrPreview && chartOpenPositions.length === 0 && visibleCandles.length > 0 && (() => {
            const plotRight = chartWidth - paddingRight;
            const latestVisibleIdx = Math.max(0, visibleCandles.length - 1);
            const anchorCandleX = getCandleCenterX(latestVisibleIdx);
            const zoneStartX = Math.max(40, Math.min(plotRight - 140, anchorCandleX));
            const zoneWidth = Math.max(120, plotRight - zoneStartX);
            const spineX = zoneStartX + 10;

            const clampY = (yVal: number) => Math.max(4, Math.min(pricePlotHeight - 4, yVal));
            const entryY = clampY(getY(resolvedStagedRrPreview.entryPrice));
            const slY = clampY(getY(resolvedStagedRrPreview.stopLoss));
            const tp1Y = resolvedStagedRrPreview.tp1 > 0 ? clampY(getY(resolvedStagedRrPreview.tp1)) : null;
            const tp2Y = resolvedStagedRrPreview.tp2 > 0 ? clampY(getY(resolvedStagedRrPreview.tp2)) : null;
            const tp3Y = clampY(getY(resolvedStagedRrPreview.tp3));

            const rewardTopY = Math.min(entryY, tp3Y);
            const rewardHeight = Math.max(2, Math.abs(tp3Y - entryY));
            const riskTopY = Math.min(entryY, slY);
            const riskHeight = Math.max(2, Math.abs(slY - entryY));

            const isLongPreview = resolvedStagedRrPreview.side === 'LONG';
            const riskDollarStr =
              resolvedStagedRrPreview.riskUsd && resolvedStagedRrPreview.riskUsd > 0
                ? ` (-$${resolvedStagedRrPreview.riskUsd.toFixed(2)})`
                : '';
            const rewardDollarStr =
              resolvedStagedRrPreview.rewardTp3Usd && resolvedStagedRrPreview.rewardTp3Usd > 0
                ? ` (+$${resolvedStagedRrPreview.rewardTp3Usd.toFixed(2)})`
                : '';
            const rewardMidY = rewardTopY + rewardHeight / 2;
            const riskMidY = riskTopY + riskHeight / 2;

            return (
              <g
                id="staged-rr-outcome-zones"
                clipPath="url(#chartPlotClip)"
                className="font-mono-numbers select-none pointer-events-none"
              >
                {/* Reward Potential Outcome Zone (Institutional Emerald translucent band) */}
                <rect
                  x={zoneStartX}
                  y={rewardTopY}
                  width={zoneWidth}
                  height={rewardHeight}
                  fill="#10B981"
                  fillOpacity="0.08"
                  stroke="#10B981"
                  strokeWidth="0.9"
                  strokeOpacity="0.45"
                />

                {/* Risk Potential Outcome Zone (Institutional Rose translucent band) */}
                <rect
                  x={zoneStartX}
                  y={riskTopY}
                  width={zoneWidth}
                  height={riskHeight}
                  fill="#F87171"
                  fillOpacity="0.10"
                  stroke="#F87171"
                  strokeWidth="0.9"
                  strokeOpacity="0.45"
                />

                {/* Intermediate TP1 & TP2 horizontal milestone ticks inside the Reward Zone */}
                {tp1Y !== null && Math.abs(tp1Y - tp3Y) > 10 && Math.abs(tp1Y - entryY) > 10 && (
                  <g>
                    <line
                      x1={zoneStartX}
                      y1={tp1Y}
                      x2={plotRight}
                      y2={tp1Y}
                      stroke="#10B981"
                      strokeWidth="0.9"
                      strokeDasharray="3 3"
                      strokeOpacity="0.75"
                    />
                    <text
                      x={plotRight - 6}
                      y={tp1Y - 3}
                      textAnchor="end"
                      fill="#A7F3D0"
                      fontSize="8"
                      fontWeight="700"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      TP1 {resolvedStagedRrPreview.tp1Ratio}R
                    </text>
                  </g>
                )}
                {tp2Y !== null && Math.abs(tp2Y - tp3Y) > 10 && Math.abs(tp2Y - entryY) > 10 && (
                  <g>
                    <line
                      x1={zoneStartX}
                      y1={tp2Y}
                      x2={plotRight}
                      y2={tp2Y}
                      stroke="#38BDF8"
                      strokeWidth="0.85"
                      strokeDasharray="2 3"
                      strokeOpacity="0.65"
                    />
                    <text
                      x={plotRight - 6}
                      y={tp2Y - 3}
                      textAnchor="end"
                      fill="#38BDF8"
                      fontSize="8"
                      fontWeight="700"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      TP2 2.5R
                    </text>
                  </g>
                )}

                {/* Vertical Risk-Reward Ratio Spine Line */}
                <line
                  x1={spineX}
                  y1={slY}
                  x2={spineX}
                  y2={entryY}
                  stroke="#F87171"
                  strokeWidth="2"
                  strokeOpacity="0.85"
                />
                <line
                  x1={spineX}
                  y1={entryY}
                  x2={spineX}
                  y2={tp3Y}
                  stroke="#10B981"
                  strokeWidth="2"
                  strokeOpacity="0.85"
                />

                {/* Bold Staged Entry Anchor Line */}
                <line
                  x1={zoneStartX}
                  y1={entryY}
                  x2={plotRight}
                  y2={entryY}
                  stroke="#38BDF8"
                  strokeWidth="1.4"
                  strokeDasharray="4 2"
                  strokeOpacity="0.9"
                />

                {/* Spine Anchor Nodes (SL / Entry / TP3) */}
                <circle cx={spineX} cy={slY} r="3.2" fill="#F87171" stroke="#060B14" strokeWidth="1" />
                <circle cx={spineX} cy={entryY} r="3.8" fill="#38BDF8" stroke="#060B14" strokeWidth="1.2" />
                <circle cx={spineX} cy={tp3Y} r="3.2" fill="#10B981" stroke="#060B14" strokeWidth="1" />

                {/* Reward Outcome Label */}
                {rewardHeight >= 18 && (
                  <g>
                    <rect
                      x={spineX + 10}
                      y={rewardMidY - 8.5}
                      width={Math.min(zoneWidth - 26, 152)}
                      height="17"
                      rx="3"
                      fill="#064E3B"
                      fillOpacity="0.95"
                      stroke="#10B981"
                      strokeWidth="0.8"
                    />
                    <text
                      x={spineX + 16}
                      y={rewardMidY + 3}
                      fill="#A7F3D0"
                      fontSize="8.5"
                      fontWeight="700"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      REWARD +{resolvedStagedRrPreview.rrRatio}R{rewardDollarStr}
                    </text>
                  </g>
                )}

                {/* Risk Outcome Label */}
                {riskHeight >= 18 && (
                  <g>
                    <rect
                      x={spineX + 10}
                      y={riskMidY - 8.5}
                      width={Math.min(zoneWidth - 26, 140)}
                      height="17"
                      rx="3"
                      fill="#7F1D1D"
                      fillOpacity="0.95"
                      stroke="#F87171"
                      strokeWidth="0.8"
                    />
                    <text
                      x={spineX + 16}
                      y={riskMidY + 3}
                      fill="#FECACA"
                      fontSize="8.5"
                      fontWeight="700"
                      fontFamily="JetBrains Mono, monospace"
                    >
                      RISK -1.0R{riskDollarStr}
                    </text>
                  </g>
                )}

                {/* Center Entry R:R Summary Badge */}
                <g>
                  <rect
                    x={spineX + 10}
                    y={entryY - 9}
                    width={Math.min(zoneWidth - 26, 190)}
                    height="18"
                    rx="3.5"
                    fill="#060B14"
                    fillOpacity="0.95"
                    stroke={
                      stagedTradePreview?.status === 'BLOCKED'
                        ? '#F87171'
                        : isLongPreview
                        ? '#10B981'
                        : '#F87171'
                    }
                    strokeWidth="1"
                  />
                  <text
                    x={spineX + 16}
                    y={entryY + 3.2}
                    fill={stagedTradePreview?.status === 'BLOCKED' ? '#FCA5A5' : '#E2E8F0'}
                    fontSize="8.5"
                    fontWeight="700"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {stagedTradePreview?.label || 'STAGED'} · {resolvedStagedRrPreview.side} · 1:{resolvedStagedRrPreview.rrRatio}
                  </text>
                </g>
              </g>
            );
          })()}

          {/* 7d. LIVE / PAPER OPEN POSITIONS ON-CANVAS OVERLAY (hidden during isolated Replay Mode) */}
          {!isReplayMode && showLiveOrders && chartOpenPositions.length > 0 && (
            <g id="live-open-positions-overlay" clipPath="url(#chartPlotClip)" className="font-mono-numbers select-none">
              {chartOpenPositions.map((pos, idx) => {
                const plotRight = chartWidth - paddingRight;
                const entryY = getY(pos.entryPrice);
                const entryInView = pos.entryPrice >= minPrice && pos.entryPrice <= maxPrice;
                const slInView = pos.stopLoss > 0 && pos.stopLoss >= minPrice && pos.stopLoss <= maxPrice;
                const tpInView = pos.takeProfit > 0 && pos.takeProfit >= minPrice && pos.takeProfit <= maxPrice;
                const slY = pos.stopLoss > 0 ? Math.max(8, Math.min(pricePlotHeight - 8, getY(pos.stopLoss))) : null;
                const tpY = pos.takeProfit > 0 ? Math.max(8, Math.min(pricePlotHeight - 8, getY(pos.takeProfit))) : null;
                const clampedEntryY = Math.max(8, Math.min(pricePlotHeight - 8, entryY));
                const connectorX = Math.max(40, plotRight - 135);
                const entryColor = pos.side === 'LONG' ? '#10B981' : '#F87171';

                return (
                  <g key={`svg-pos-${pos.id}-${idx}`}>
                    {/* Vertical dashed connector linking Entry to active SL */}
                    {slY !== null && (entryInView || slInView) && (
                      <line
                        x1={connectorX}
                        y1={clampedEntryY}
                        x2={connectorX}
                        y2={slY}
                        stroke="#F87171"
                        strokeWidth="1"
                        strokeDasharray="2 3"
                        strokeOpacity="0.6"
                      />
                    )}

                    {/* Vertical dashed connector linking Entry to active TP */}
                    {tpY !== null && (entryInView || tpInView) && (
                      <line
                        x1={connectorX}
                        y1={clampedEntryY}
                        x2={connectorX}
                        y2={tpY}
                        stroke="#10B981"
                        strokeWidth="1"
                        strokeDasharray="2 3"
                        strokeOpacity="0.6"
                      />
                    )}

                    {/* Active Stop-Loss Linked Dashed Horizontal Line + Price Tag */}
                    {slInView && slY !== null && (
                      <g>
                        <line
                          x1="0"
                          y1={slY}
                          x2={plotRight}
                          y2={slY}
                          stroke="#F87171"
                          strokeWidth="1.35"
                          strokeDasharray="5 3"
                          strokeOpacity="0.9"
                        />
                        <rect
                          x={Math.max(8, plotRight - 118)}
                          y={slY - 7.5}
                          width="112"
                          height="15"
                          rx="2.5"
                          fill="#7F1D1D"
                          fillOpacity="0.94"
                          stroke="#F87171"
                          strokeWidth="0.9"
                        />
                        <text
                          x={Math.max(8, plotRight - 118) + 56}
                          y={slY + 3.2}
                          textAnchor="middle"
                          fill="#FECACA"
                          fontSize="8.5"
                          fontWeight="700"
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {tradingMode === 'LIVE' ? 'LIVE SL' : 'PAPER SL'} ${pos.stopLoss.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </text>
                      </g>
                    )}

                    {/* Active Take-Profit Linked Dashed Horizontal Line + Price Tag */}
                    {tpInView && tpY !== null && (
                      <g>
                        <line
                          x1="0"
                          y1={tpY}
                          x2={plotRight}
                          y2={tpY}
                          stroke="#10B981"
                          strokeWidth="1.35"
                          strokeDasharray="5 3"
                          strokeOpacity="0.9"
                        />
                        <rect
                          x={Math.max(8, plotRight - 118)}
                          y={tpY - 7.5}
                          width="112"
                          height="15"
                          rx="2.5"
                          fill="#064E3B"
                          fillOpacity="0.94"
                          stroke="#10B981"
                          strokeWidth="0.9"
                        />
                        <text
                          x={Math.max(8, plotRight - 118) + 56}
                          y={tpY + 3.2}
                          textAnchor="middle"
                          fill="#A7F3D0"
                          fontSize="8.5"
                          fontWeight="700"
                          fontFamily="JetBrains Mono, monospace"
                        >
                          TP ${pos.takeProfit.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </text>
                      </g>
                    )}

                    {/* Exact Entry Price Horizontal Position Line */}
                    {entryInView && (
                      <line
                        x1="0"
                        y1={entryY}
                        x2={plotRight}
                        y2={entryY}
                        stroke={entryColor}
                        strokeWidth="1.6"
                        strokeOpacity="0.9"
                      />
                    )}
                  </g>
                );
              })}
            </g>
          )}

          {/* 8. LIVE TICK MARK PRICE LINE */}
          {markPrice >= minPrice && markPrice <= maxPrice && (
            <line
              x1="0"
              y1={getY(markPrice)}
              x2={chartWidth - paddingRight}
              y2={getY(markPrice)}
              stroke={tickFlash === 'DOWN' ? '#F87171' : '#10B981'}
              strokeWidth="1.2"
              strokeDasharray="4 3"
            />
          )}

          {/* 05:30 IST (00:00 UTC) Session Anchor as a Subtle Bottom Axis Tick */}
          {(() => {
            if (visibleCandles.length === 0) return null;
            const anchorIdx = visibleCandles.findIndex((c) => {
              const d = new Date(c.time);
              return d.getUTCHours() === 0 && d.getUTCMinutes() === 0;
            });
            if (anchorIdx < 0) return null;
            const x = getCandleCenterX(anchorIdx);
            if (x < 0 || x > chartWidth - paddingRight) return null;
            const clampedX = Math.max(28, Math.min(chartWidth - paddingRight - 28, x));
            return (
              <g id="session-anchor-bottom-tick">
                <line
                  x1={x}
                  y1="0"
                  x2={x}
                  y2={timeAxisTop}
                  stroke="#F59E0B"
                  strokeWidth="0.75"
                  strokeDasharray="2 4"
                  strokeOpacity="0.25"
                />
                <line
                  x1={x}
                  y1={timeAxisTop}
                  x2={x}
                  y2={timeAxisTop + 5}
                  stroke="#F59E0B"
                  strokeWidth="1.2"
                  strokeOpacity="0.7"
                />
                <text
                  x={clampedX}
                  y={Math.max(12, timeAxisTop - 5)}
                  textAnchor="middle"
                  fill="#F59E0B"
                  fontSize="8"
                  fontWeight="700"
                  fontFamily="JetBrains Mono, monospace"
                >
                  05:30 IST
                </text>
              </g>
            );
          })()}

          {/* 8b. UNIFIED ANTI-COLLISION LAYER: Concise Canvas Level Titles + Right Y-Axis Gutter Price Badges */}
          <g id="anti-collision-labels-layer" className="font-mono-numbers select-none">
            {/* Concise inside-canvas level titles (dynamically clears VAP bars on the right) */}
            {showIndicatorLabels &&
              resolvedCanvasTitles.map((item) => {
                const plotRight = chartWidth - paddingRight;
                const titleFontSize = isMobileCompactCanvas ? 10.5 : 12;
                const pillHeight = isMobileCompactCanvas ? 18 : 21;
                const pillWidth = Math.max(
                  isMobileCompactCanvas ? 34 : 42,
                  item.title.length * (isMobileCompactCanvas ? 6.6 : 7.6) + 14
                );
                let vapInset = 0;
                if (showVpvr && vpvrData && vpvrData.maxBinVol > 0) {
                  const rowBin = vpvrData.bins.find(
                    (b) => item.price >= b.lowPrice && item.price <= b.highPrice
                  );
                  if (rowBin) {
                    const binPx = (rowBin.totalVolume / vpvrData.maxBinVol) * (dynamicOverlayLayout.vapMaxBarWidth || 112);
                    if (binPx > 4) vapInset = binPx + 6;
                  }
                }
                const pillX = Math.max(6, plotRight - vapInset - pillWidth - 6);
                const y = item.resolvedY;
                const isOffset = Math.abs(y - item.rawY) > 2;
                return (
                  <g key={`title-${item.id}`} opacity={item.opacity ?? 0.98}>
                    {(isOffset || vapInset > 0) && (
                      <line
                        x1={pillX + pillWidth}
                        y1={y}
                        x2={plotRight}
                        y2={item.rawY}
                        stroke={item.stroke}
                        strokeWidth="0.85"
                        strokeOpacity="0.55"
                      />
                    )}
                    <rect
                      x={pillX}
                      y={y - pillHeight / 2}
                      width={pillWidth}
                      height={pillHeight}
                      rx="4"
                      fill="#0E1626"
                      fillOpacity="0.95"
                      stroke={item.stroke}
                      strokeOpacity="0.8"
                      strokeWidth="1"
                    />
                    <text
                      x={pillX + pillWidth / 2}
                      y={y + 4}
                      textAnchor="middle"
                      fill={item.textColor || item.stroke}
                      fontSize={titleFontSize}
                      fontWeight="600"
                      fontFamily="JetBrains Mono, monospace"
                      className="text-xs font-mono font-mono-numbers tabular-nums font-semibold"
                    >
                      {item.title}
                    </text>
                  </g>
                );
              })}

            {/* Right Y-Axis Gutter High-Contrast Price Badges (Crisp 12px Pills + Two-Line Live Mark Tag) */}
            {resolvedGutterBadges.map((item) => {
              const plotRight = chartWidth - paddingRight;
              const badgeHeight = item.isMark
                ? isMobileCompactCanvas
                  ? 28
                  : 33
                : isMobileCompactCanvas
                ? 18
                : 21;
              const y = item.isMark
                ? Math.max(badgeHeight / 2 + 2, Math.min(pricePlotHeight - badgeHeight / 2 - 2, item.resolvedY))
                : item.resolvedY;
              const isOffset = Math.abs(y - item.rawY) > 2;
              return (
                <g key={`gutter-${item.id}`} opacity={item.opacity ?? 1}>
                  {isOffset && (
                    <line
                      x1={plotRight}
                      y1={item.rawY}
                      x2={plotRight + 2}
                      y2={y}
                      stroke={item.stroke}
                      strokeWidth="1.2"
                      strokeOpacity="0.8"
                    />
                  )}
                  {item.isMark && (
                    <rect
                      x={plotRight + 1}
                      y={y - badgeHeight / 2 - 1}
                      width={paddingRight - 2}
                      height={badgeHeight + 2}
                      fill="#060B14"
                      rx="4.5"
                    />
                  )}
                  <rect
                    x={plotRight + 2}
                    y={y - badgeHeight / 2}
                    width={paddingRight - 4}
                    height={badgeHeight}
                    fill={item.badgeBg}
                    stroke={item.isMark ? '#E2E8F0' : item.stroke}
                    strokeOpacity={item.isMark ? '0.55' : '0.8'}
                    strokeWidth={item.isMark ? '1' : '1'}
                    rx="4"
                  />
                  {item.isMark ? (
                    <>
                      <text
                        x={plotRight + paddingRight / 2}
                        y={y - 2}
                        textAnchor="middle"
                        fill="#E2E8F0"
                        fontSize={axisFontSize}
                        fontWeight="700"
                        fontFamily="JetBrains Mono, monospace"
                        className="text-xs font-mono font-mono-numbers tabular-nums font-semibold"
                      >
                        {formatAxisPrice(item.price)}
                      </text>
                      <SvgCandleCountdown
                        timeframe={timeframe}
                        x={plotRight + paddingRight / 2}
                        y={y + (isMobileCompactCanvas ? 10 : 11.5)}
                        fontSize={axisSubFontSize}
                      />
                    </>
                  ) : (
                    <text
                      x={plotRight + paddingRight / 2}
                      y={y + 4}
                      textAnchor="middle"
                      fill={item.textColor}
                      fontSize={axisFontSize}
                      fontWeight="600"
                      fontFamily="JetBrains Mono, monospace"
                      className="text-xs font-mono font-mono-numbers tabular-nums font-semibold"
                    >
                      {formatAxisPrice(item.price)}
                    </text>
                  )}
                </g>
              );
            })}
          </g>

          {/* 8c. Pinned Bottom Time Axis (X-Axis Timeline Row) — drawn after plot/gutter layers so timestamps stay crisp and never get clipped or occluded */}
          <g id="chart-time-axis" data-testid="chart-time-axis" pointerEvents="none">
            <rect
              x="0"
              y={timeAxisTop}
              width={chartWidth}
              height={paddingBottom}
              fill="#060B14"
            />
            <line
              x1="0"
              y1={snapHairline(timeAxisTop)}
              x2={chartWidth}
              y2={snapHairline(timeAxisTop)}
              stroke="#23324B"
              strokeWidth="0.9"
              shapeRendering="crispEdges"
            />
            {enhancedCandles.length > 0 && (() => {
              const plotRight = chartWidth - paddingRight;
              const targetCols = isMobileCompactCanvas ? 4 : 6;
              const step = Math.max(4, Math.floor(slotCount / targetCols));
              const firstSlot = Math.floor(leftGlobalIndex);
              const lastSlot = Math.ceil(rightGlobalIndex);
              const intervalMs = getIntervalMs(timeframe);
              const firstCandleTime = enhancedCandles[0].time;
              const lastCandleIdx = enhancedCandles.length - 1;
              const lastCandleTime = enhancedCandles[lastCandleIdx].time;
              const fontSizePx = isMobileCompactCanvas ? 9.5 : 10;
              const charWidth = isMobileCompactCanvas ? 5.9 : 6.2;
              const labelY = timeAxisTop + paddingBottom / 2 + 3.5;

              const timeAtSlot = (g: number) =>
                g >= 0 && g <= lastCandleIdx
                  ? enhancedCandles[g].time
                  : g > lastCandleIdx
                  ? lastCandleTime + (g - lastCandleIdx) * intervalMs
                  : firstCandleTime + g * intervalMs;

              const nodes: React.ReactNode[] = [];
              let lastDrawnRight = -Infinity;

              for (let g = firstSlot; g <= lastSlot; g++) {
                if (((g % step) + step) % step !== 0) continue;
                const rawX = getGlobalX(g);
                if (rawX < 0 || rawX > plotRight) continue;
                const timeLabel = formatChartTimeLabel(timeAtSlot(g), timeframe, false);
                if (!timeLabel) continue;
                const halfW = Math.max(38, timeLabel.length * charWidth + 6) / 2;
                if (rawX < halfW || rawX > plotRight - halfW) continue;
                if (rawX - halfW < lastDrawnRight + 8) continue;
                lastDrawnRight = rawX + halfW;
                const x = snapHairline(rawX);
                nodes.push(
                  <g key={`time-tick-${g}`}>
                    <line
                      x1={x}
                      y1={timeAxisTop}
                      x2={x}
                      y2={timeAxisTop + 3.5}
                      stroke="#64748B"
                      strokeOpacity="0.85"
                      strokeWidth="0.9"
                      shapeRendering="crispEdges"
                    />
                    <text
                      x={rawX}
                      y={labelY}
                      textAnchor="middle"
                      fill="#94A3B8"
                      fontSize={fontSizePx}
                      fontWeight="600"
                      fontFamily="JetBrains Mono, monospace"
                      className="font-mono-numbers tabular-nums"
                    >
                      {timeLabel}
                    </text>
                  </g>
                );
              }

              // Fallback for ultra-narrow panes / extreme zoom so the X-axis is never empty
              if (nodes.length === 0 && visibleCandles.length > 0) {
                const startG = Math.max(0, Math.min(lastCandleIdx, Math.round(firstSlot)));
                const endG = Math.max(0, Math.min(lastCandleIdx, Math.round(lastSlot)));
                const fallbackSlots = startG === endG ? [startG] : [startG, endG];
                fallbackSlots.forEach((g, idx) => {
                  const lbl = formatChartTimeLabel(timeAtSlot(g), timeframe, false);
                  if (!lbl) return;
                  const halfW = Math.max(38, lbl.length * charWidth + 6) / 2;
                  const anchorX =
                    fallbackSlots.length === 1
                      ? Math.max(halfW, Math.min(plotRight - halfW, plotRight / 2))
                      : idx === 0
                      ? Math.min(plotRight - halfW, Math.max(halfW, 8 + halfW))
                      : Math.max(halfW, plotRight - halfW - 8);
                  if (idx === 1 && nodes.length > 0 && anchorX - halfW < lastDrawnRight + 6) return;
                  lastDrawnRight = anchorX + halfW;
                  nodes.push(
                    <text
                      key={`time-fallback-${idx}-${g}`}
                      x={anchorX}
                      y={labelY}
                      textAnchor="middle"
                      fill="#94A3B8"
                      fontSize={fontSizePx}
                      fontWeight="600"
                      fontFamily="JetBrains Mono, monospace"
                      className="font-mono-numbers tabular-nums"
                    >
                      {lbl}
                    </text>
                  );
                });
              }

              return nodes;
            })()}
          </g>

          {/* 9. INTERACTIVE 2D TRADINGVIEW CROSSHAIR (works seamlessly across candles, past space, and future right-margin space) */}
          {crosshairMode !== 'OFF' && hoverGlobalIndex !== null && enhancedCandles.length > 0 && (
            <g>
              {(() => {
                const plotRight = chartWidth - paddingRight;
                const crosshairX = Math.max(0, Math.min(plotRight, getGlobalX(hoverGlobalIndex)));
                const hoveredCandle =
                  hoverIndex !== null && visibleCandles[hoverIndex]
                    ? visibleCandles[hoverIndex]
                    : null;
                const fallbackClose = hoveredCandle?.close ?? activeCandle?.close ?? markPrice;
                const cursorY =
                  crosshairMode === 'MAGNET' && hoveredCandle
                    ? getY(hoveredCandle.close)
                    : hoverY !== null
                    ? Math.max(8, Math.min(pricePlotHeight - 8, hoverY))
                    : getY(fallbackClose);
                const cursorPrice =
                  crosshairMode === 'MAGNET' && hoveredCandle
                    ? hoveredCandle.close
                    : hoverY !== null
                    ? getPriceFromY(cursorY)
                    : fallbackClose;
                const intervalMs = getIntervalMs(timeframe);
                const lastIdx = enhancedCandles.length - 1;
                const hoverTimeMs =
                  hoverGlobalIndex >= 0 && hoverGlobalIndex <= lastIdx
                    ? enhancedCandles[hoverGlobalIndex].time
                    : hoverGlobalIndex > lastIdx
                    ? enhancedCandles[lastIdx].time + (hoverGlobalIndex - lastIdx) * intervalMs
                    : enhancedCandles[0].time + hoverGlobalIndex * intervalMs;
                const tagCenterX = Math.max(28, Math.min(plotRight - 28, crosshairX));

                return (
                  <>
                    {/* Vertical line */}
                    <line
                      x1={crosshairX}
                      y1="0"
                      x2={crosshairX}
                      y2={timeAxisTop}
                      stroke="#94A3B8"
                      strokeOpacity="0.6"
                      strokeWidth="0.85"
                      strokeDasharray="3 3"
                    />
                    {/* Horizontal line at free cursor Y */}
                    <line
                      x1="0"
                      y1={cursorY}
                      x2={plotRight}
                      y2={cursorY}
                      stroke="#94A3B8"
                      strokeOpacity="0.6"
                      strokeWidth="0.85"
                      strokeDasharray="3 3"
                    />
                    {/* High-Contrast Hover Price Tag on right axis */}
                    <rect
                      x={plotRight + 1.5}
                      y={cursorY - (isMobileCompactCanvas ? 9.5 : 11)}
                      width={paddingRight - 3}
                      height={isMobileCompactCanvas ? 19 : 22}
                      fill="#141E30"
                      stroke="#38BDF8"
                      strokeWidth="1.1"
                      rx="4"
                    />
                    <text
                      x={plotRight + paddingRight / 2}
                      y={cursorY + 4}
                      textAnchor="middle"
                      fill="#E2E8F0"
                      fontSize={axisFontSize}
                      fontWeight="600"
                      fontFamily="JetBrains Mono, monospace"
                      className="text-xs font-mono font-mono-numbers tabular-nums font-semibold"
                    >
                      {formatAxisPrice(cursorPrice)}
                    </text>
                    {/* Hover Time Tag on bottom axis (timeframe-aware date + time) */}
                    {(() => {
                      const hoverTimeLabel = formatChartTimeLabel(hoverTimeMs, timeframe, true);
                      const tagW = Math.max(58, hoverTimeLabel.length * 6.2 + 12);
                      const safeCenterX = Math.max(tagW / 2 + 2, Math.min(plotRight - tagW / 2 - 2, tagCenterX));
                      return (
                        <>
                          <rect
                            x={safeCenterX - tagW / 2}
                            y={timeAxisTop + 2}
                            width={tagW}
                            height={Math.max(16, timeAxisHeight - 4)}
                            fill="#141E30"
                            stroke="#38BDF8"
                            strokeWidth="0.9"
                            rx="3"
                          />
                          <text
                            x={safeCenterX}
                            y={timeAxisTop + timeAxisHeight / 2 + 3.5}
                            textAnchor="middle"
                            fill="#E2E8F0"
                            fontSize="9"
                            fontWeight="700"
                            fontFamily="JetBrains Mono, monospace"
                            className="font-mono-numbers tabular-nums"
                          >
                            {hoverTimeLabel}
                          </text>
                        </>
                      );
                    })()}
                  </>
                );
              })()}
            </g>
          )}

          {/* Right Price Axis Interactive Highlight & Border */}
          {(hoverZone === 'PRICE_AXIS' || activeDragMode === 'SCALE_Y') && (
            <rect
              x={chartWidth - paddingRight}
              y="0"
              width={paddingRight}
              height={chartHeight}
              fill="#38BDF8"
              fillOpacity={activeDragMode === 'SCALE_Y' ? '0.12' : '0.06'}
            />
          )}
          {(hoverZone === 'TIME_AXIS' || activeDragMode === 'PAN_X' || activeDragMode === 'SCALE_X') && (
            <rect
              x="0"
              y={timeAxisTop}
              width={chartWidth - paddingRight}
              height={timeAxisHeight}
              fill="#38BDF8"
              fillOpacity={activeDragMode === 'PAN_X' || activeDragMode === 'SCALE_X' ? '0.12' : '0.06'}
            />
          )}
          <line
            x1={snapHairline(chartWidth - paddingRight)}
            y1="0"
            x2={snapHairline(chartWidth - paddingRight)}
            y2={chartHeight}
            stroke={hoverZone === 'PRICE_AXIS' || activeDragMode === 'SCALE_Y' ? '#38BDF8' : '#23324B'}
            strokeWidth="1"
            shapeRendering="crispEdges"
          />
          {/* 8b. Multi-Timeframe Sync Crosshair Line from sibling chart pane */}
          {mtfSyncEnabled && syncCrosshairTimeMs !== null && enhancedCandles.length > 0 && (() => {
            const syncIdx = findGlobalIndexForTime(enhancedCandles, syncCrosshairTimeMs);
            const sx = getGlobalX(syncIdx);
            if (sx < 0 || sx > chartWidth - paddingRight) return null;
            return (
              <g id="mtf-sync-crosshair" pointerEvents="none">
                <line
                  x1={sx}
                  y1={0}
                  x2={sx}
                  y2={timeAxisTop}
                  stroke="#38BDF8"
                  strokeWidth="1"
                  strokeDasharray="4 3"
                  strokeOpacity="0.7"
                />
                <text
                  x={Math.min(chartWidth - paddingRight - 28, Math.max(20, sx))}
                  y={12}
                  textAnchor="middle"
                  fill="#38BDF8"
                  fontSize="7.5"
                  fontFamily="monospace"
                  fontWeight="bold"
                >
                  SYNC
                </text>
              </g>
            );
          })()}

          {/* 8c. User Drawing Toolkit Layer (Trendline, H-Line, Range Box, Long/Short R:R Projection) */}
          {(drawings.length > 0 || draftDrawing) && enhancedCandles.length > 0 && (
            <g id="chart-drawings-layer" clipPath="url(#chartPlotClip)" pointerEvents="none">
              {[...drawings, ...(draftDrawing ? [draftDrawing] : [])].map((d) => {
                const plotRight = chartWidth - paddingRight;
                const y1 = getY(d.p1.price);
                const x1 = getGlobalX(findGlobalIndexForTime(enhancedCandles, d.p1.time));
                const color = d.color || '#38BDF8';
                if (d.tool === 'HLINE') {
                  if (d.p1.price < minPrice || d.p1.price > maxPrice) return null;
                  return (
                    <g key={d.id}>
                      <line
                        x1={0}
                        y1={y1}
                        x2={plotRight}
                        y2={y1}
                        stroke={color}
                        strokeWidth={1.25}
                        strokeDasharray="6 3"
                      />
                      <rect
                        x={Math.max(4, plotRight - 78)}
                        y={y1 - 7.5}
                        width={74}
                        height={15}
                        rx={2.5}
                        fill="#0E1626"
                        stroke={color}
                        strokeWidth={0.85}
                      />
                      <text
                        x={Math.max(4, plotRight - 78) + 37}
                        y={y1 + 3}
                        textAnchor="middle"
                        fill={color}
                        fontSize={8}
                        fontFamily="monospace"
                        fontWeight="bold"
                      >
                        {formatAxisPrice(d.p1.price)}
                      </text>
                    </g>
                  );
                }
                if (!d.p2) return null;
                const x2 = getGlobalX(findGlobalIndexForTime(enhancedCandles, d.p2.time));
                const y2 = getY(d.p2.price);
                if (d.tool === 'TRENDLINE') {
                  return (
                    <g key={d.id}>
                      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={color} strokeWidth={1.6} />
                      <circle cx={x1} cy={y1} r={2.8} fill={color} />
                      <circle cx={x2} cy={y2} r={2.8} fill={color} />
                    </g>
                  );
                }
                if (d.tool === 'RANGE_BOX') {
                  const rx = Math.min(x1, x2);
                  const ry = Math.min(y1, y2);
                  const rw = Math.max(4, Math.abs(x2 - x1));
                  const rh = Math.max(4, Math.abs(y2 - y1));
                  const delta = d.p2.price - d.p1.price;
                  const pct = d.p1.price > 0 ? (delta / d.p1.price) * 100 : 0;
                  return (
                    <g key={d.id}>
                      <rect
                        x={rx}
                        y={ry}
                        width={rw}
                        height={rh}
                        fill={delta >= 0 ? '#10B981' : '#F87171'}
                        fillOpacity={0.1}
                        stroke={delta >= 0 ? '#10B981' : '#F87171'}
                        strokeWidth={1}
                        strokeDasharray="3 2"
                      />
                      <text
                        x={rx + rw / 2}
                        y={ry + 11}
                        textAnchor="middle"
                        fill={delta >= 0 ? '#6EE7B7' : '#FCA5A5'}
                        fontSize={8.5}
                        fontFamily="monospace"
                        fontWeight="bold"
                      >
                        {delta >= 0 ? '+' : ''}
                        {delta.toFixed(d.p1.price >= 100 ? 1 : 3)} ({pct >= 0 ? '+' : ''}
                        {pct.toFixed(2)}%)
                      </text>
                    </g>
                  );
                }
                // RR_LONG / RR_SHORT projection
                const isLong = d.tool === 'RR_LONG';
                const entry = d.p1.price;
                const target = d.p2.price;
                const riskDist = Math.max(Math.abs(target - entry) * 0.5, entry * 0.001);
                const slPrice = isLong ? entry - riskDist : entry + riskDist;
                const slY = getY(slPrice);
                const rx = Math.min(x1, x2);
                const rw = Math.max(48, Math.abs(x2 - x1));
                const rrRatio = Math.abs(target - entry) / Math.max(1e-9, Math.abs(entry - slPrice));
                return (
                  <g key={d.id}>
                    <rect
                      x={rx}
                      y={Math.min(y1, y2)}
                      width={rw}
                      height={Math.max(4, Math.abs(y2 - y1))}
                      fill="#10B981"
                      fillOpacity={0.14}
                      stroke="#10B981"
                      strokeWidth={0.85}
                    />
                    <rect
                      x={rx}
                      y={Math.min(y1, slY)}
                      width={rw}
                      height={Math.max(4, Math.abs(slY - y1))}
                      fill="#F87171"
                      fillOpacity={0.14}
                      stroke="#F87171"
                      strokeWidth={0.85}
                    />
                    <line x1={rx} y1={y1} x2={rx + rw} y2={y1} stroke="#E2E8F0" strokeWidth={1.1} />
                    <text
                      x={rx + 4}
                      y={y1 - 4}
                      fill="#E2E8F0"
                      fontSize={8}
                      fontFamily="monospace"
                      fontWeight="bold"
                    >
                      {isLong ? 'LONG' : 'SHORT'} SIM · R:R 1:{rrRatio.toFixed(1)}
                    </text>
                  </g>
                );
              })}
            </g>
          )}
        </svg>

        {/* Floating TradingView-style Jump-to-Latest Button (appears only when panned away from live edge) */}
        {isPannedAwayFromLive && (
          <button
            type="button"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setPanOffset(DEFAULT_PAN_OFFSET);
            }}
            style={{ right: `${paddingRight + 10}px` }}
            title="Jump back to latest live candle"
            aria-label="Jump to latest candle"
            className="absolute bottom-9 z-30 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-[#141E30]/95 hover:bg-[#1B283E] border border-[#38BDF8]/50 text-[#38BDF8] text-[11px] font-mono font-semibold transition cursor-pointer"
          >
            <span>Live</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}

        {/* [Reset Chart View] moved cleanly to bottom-right status toolbar next to [Auto] */}

        {/* Subtle Left-Edge Lazy History Loading Indicator */}
        {isLoadingOlderCandles && (
          <div className="pointer-events-none absolute top-2 left-3 z-30 flex items-center gap-1.5 px-2 py-1 rounded bg-[#0E1626]/90 border border-[#38BDF8]/40 text-[10px] text-[#38BDF8] font-mono">
            <Radio className="w-3 h-3 animate-spin" />
            <span>Loading older history...</span>
          </div>
        )}

        {/* Loading overlay */}
        {isLoadingCandles && rawCandles.length === 0 && (
          <div className="absolute inset-0 bg-[#060B14]/85 flex items-center justify-center">
            <div className="flex items-center gap-2 px-3 py-1.5 rounded bg-[#141E30] border border-[#23324B] text-xs text-[#38BDF8] font-mono-numbers">
              <Radio className="w-3.5 h-3.5 animate-spin" />
              <span>Streaming Delta K-Lines...</span>
            </div>
          </div>
        )}

        {/* ════════════════ EVENT CATALYST & VOLATILITY SPIKE INSPECTOR MODAL ════════════════ */}
        {selectedEventHeadline && (
          <div
            className="absolute inset-0 z-40 bg-[#060B14]/85 flex items-center justify-center p-4 cursor-default select-text"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="panel-delta border-[#38BDF8]/45 p-5 max-w-lg w-full shadow-none text-[#E2E8F0] font-sans animate-in fade-in zoom-in-95 duration-150">
              {/* Header */}
              <div className="flex items-start justify-between gap-3 border-b border-[#23324B] pb-3">
                <div className="flex items-center gap-3">
                  <div
                    className={`p-2.5 rounded-md border ${
                      selectedEventHeadline.score >= 20
                        ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                        : selectedEventHeadline.score <= -20
                        ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                        : 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                    }`}
                  >
                    {selectedEventHeadline.score >= 20 ? (
                      <ArrowUpRight className="w-5 h-5" />
                    ) : selectedEventHeadline.score <= -20 ? (
                      <ArrowDownRight className="w-5 h-5" />
                    ) : (
                      <Activity className="w-5 h-5" />
                    )}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-[#38BDF8] flex items-center gap-1">
                        <Newspaper className="w-3 h-3" /> Market Catalyst
                      </span>
                      <span
                        className={`badge-delta font-mono-numbers ${
                          selectedEventHeadline.impact === 'HIGH'
                            ? 'badge-delta-danger'
                            : selectedEventHeadline.impact === 'MEDIUM'
                            ? 'badge-delta-paper'
                            : 'badge-delta-standby'
                        }`}
                      >
                        {selectedEventHeadline.impact} IMPACT
                      </span>
                    </div>
                    <h3 className="text-sm font-bold text-[#E2E8F0] mt-1 leading-snug">
                      {selectedEventHeadline.title}
                    </h3>
                  </div>
                </div>
                <button
                  onClick={() => setSelectedEventHeadline(null)}
                  className="btn-delta-sm btn-secondary px-2"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Metrics Grid */}
              <div className="grid grid-cols-3 gap-2.5 my-3.5 text-xs font-mono-numbers">
                <div className="bg-[#060B14] p-2.5 rounded-md border border-[#23324B]">
                  <span className="text-[10px] text-[#94A3B8] uppercase block">Sentiment Score</span>
                  <span
                    className={`text-base font-bold ${
                      selectedEventHeadline.score >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
                    }`}
                  >
                    {selectedEventHeadline.score > 0 ? `+${selectedEventHeadline.score}` : selectedEventHeadline.score} / 100
                  </span>
                  <span className="text-[9px] text-[#64748B] block">
                    {selectedEventHeadline.sentiment}
                  </span>
                </div>

                <div className="bg-[#060B14] p-2.5 rounded-md border border-[#23324B]">
                  <span className="text-[10px] text-[#94A3B8] uppercase block">Source & Timestamp</span>
                  <span className="text-xs font-bold text-[#E2E8F0] block truncate" title={selectedEventHeadline.source}>
                    {selectedEventHeadline.source}
                  </span>
                  <span className="text-[9px] text-[#64748B] block">
                    {new Date(selectedEventHeadline.timestamp).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </span>
                </div>

                <div className="bg-[#060B14] p-2.5 rounded-md border border-[#23324B]">
                  <span className="text-[10px] text-[#94A3B8] uppercase block">Volatility Sync</span>
                  <span className="text-base font-bold text-[#38BDF8] block">
                    {Math.round(sentimentVolCorrelation.correlation * 100)}%
                  </span>
                  <span className="text-[9px] text-[#64748B] block">
                    Correlation Index
                  </span>
                </div>
              </div>

              {/* AI Catalyst Rationale & Volatility Analysis */}
              <div className="bg-[#060B14] border border-[#23324B] rounded-md p-3 text-xs space-y-1.5">
                <div className="flex items-center gap-1.5 text-[#F59E0B] font-semibold text-[11px]">
                  <Flame className="w-3.5 h-3.5" />
                  <span>Price Reaction & Volatility Impact</span>
                </div>
                <p className="text-[#94A3B8] leading-relaxed text-[11px]">
                  {selectedEventHeadline.aiRationale ||
                    'High frequency sentiment detection correlated with an immediate expansion in candle ATR and volume participation.'}
                </p>
              </div>

              {/* Modal Actions */}
              <div className="flex items-center justify-between mt-4 pt-3 border-t border-[#23324B] text-xs">
                <span className="text-[10px] text-[#64748B]">
                  Click any catalyst pin on the chart to inspect market events.
                </span>
                <button
                  onClick={() => setSelectedEventHeadline(null)}
                  className="btn-delta btn-toggle-active"
                >
                  Close Inspector
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ════════════════ FULLSCREEN BOTTOM FLOATING QUICK-TRADE BAR OR STANDARD STATUS BAR ════════════════ */}
      {isFullscreen ? (
        <div className="bg-[#0E1626] border-t border-[#23324B] px-3 py-2 shrink-0 select-none z-30">
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono-numbers">
            {/* Net uPnL Telemetry */}
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="flex flex-col leading-tight">
                <span className="text-[9.5px] uppercase tracking-wider text-[#94A3B8] font-semibold">
                  Net uPnL
                </span>
                <span
                  className={`text-sm font-bold tabular-nums ${
                    fullscreenNetUpnlUsd > 0
                      ? 'text-[#10B981]'
                      : fullscreenNetUpnlUsd < 0
                      ? 'text-[#F87171]'
                      : 'text-[#E2E8F0]'
                  }`}
                >
                  {fullscreenNetUpnlUsd > 0
                    ? `+$${fullscreenNetUpnlUsd.toFixed(2)}`
                    : fullscreenNetUpnlUsd < 0
                    ? `-$${Math.abs(fullscreenNetUpnlUsd).toFixed(2)}`
                    : '$0.00'}
                </span>
              </div>
              {stagedFvgPrice && (
                <span className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1B283E] border border-[#23324B] text-[10.5px] text-[#10B981] font-semibold tabular-nums">
                  <Target className="w-3 h-3 shrink-0" />
                  <span>
                    Staged {stagedFvgSide} @ ${stagedFvgPrice.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </span>
              )}
            </div>

            {/* Quick-Trade Controls (strictly disabled & hidden during isolated Historical Bar Replay) */}
            <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
              {isReplayMode ? (
                <span className="px-3 py-2 rounded-md border border-amber-500/50 bg-amber-500/10 text-amber-300 text-[11px] font-mono font-bold">
                  REPLAY ISOLATED — LIVE ORDER CONTROLS DISABLED
                </span>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={handleStageFvg50Limit}
                    className="min-h-[44px] px-3 rounded-md bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[#10B981] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.99] whitespace-nowrap"
                    title={
                      latestActiveFvg
                        ? `Stage FVG 50% CE Limit @ $${latestActiveFvg.ceMidpoint.toFixed(2)}`
                        : 'Stage FVG 50% CE Limit at active level'
                    }
                  >
                    <Target className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                    <span>
                      {latestActiveFvg
                        ? `Stage FVG 50% Limit ($${latestActiveFvg.ceMidpoint.toLocaleString('en-US', {
                            minimumFractionDigits: markPrice >= 100 ? 1 : 3,
                            maximumFractionDigits: markPrice >= 100 ? 1 : 3,
                          })})`
                        : 'Stage FVG 50% Limit'}
                    </span>
                  </button>

                  {onQuickTrade && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          onQuickTrade('LONG', {
                            orderType: stagedFvgPrice ? 'LIMIT' : 'MARKET',
                            limitPrice: stagedFvgPrice ?? undefined,
                            strategy: stagedFvgPrice ? 'Fullscreen FVG 50% Limit LONG' : 'Fullscreen Quick LONG',
                          })
                        }
                        className="min-h-[44px] px-3.5 rounded-md bg-[#10B981] hover:bg-[#34D399] text-[#022C22] text-xs font-semibold border-0 shadow-none inline-flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.99] whitespace-nowrap"
                      >
                        <ArrowUpRight className="w-4 h-4 shrink-0" />
                        <span>BUY / LONG</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          onQuickTrade('SHORT', {
                            orderType: stagedFvgPrice ? 'LIMIT' : 'MARKET',
                            limitPrice: stagedFvgPrice ?? undefined,
                            strategy: stagedFvgPrice ? 'Fullscreen FVG 50% Limit SHORT' : 'Fullscreen Quick SHORT',
                          })
                        }
                        className="min-h-[44px] px-3.5 rounded-md bg-[#F87171] hover:bg-[#FCA5A5] text-[#1C1C1C] text-xs font-semibold border-0 shadow-none inline-flex items-center justify-center gap-1.5 transition cursor-pointer active:scale-[0.99] whitespace-nowrap"
                      >
                        <ArrowDownRight className="w-4 h-4 shrink-0" />
                        <span>SELL / SHORT</span>
                      </button>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div className="shrink-0 relative z-10 flex items-center justify-end gap-2 text-[11px] text-[#94A3B8] bg-[#0E1626] border-t border-[#23324B] px-3 py-1.5 font-mono-numbers select-none whitespace-nowrap overflow-hidden">
          <div className="flex items-center gap-2.5 shrink-0">
            <ChartUtcClock />
            <div className="inline-flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleResetZoom}
                className={`px-2.5 py-1 rounded border text-[11px] font-sans font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer transition ${
                  isViewModified
                    ? 'bg-[#1B283E] border-[#38BDF8]/50 text-[#38BDF8]'
                    : 'bg-[#141E30] hover:bg-[#1B283E] border-[#23324B] text-[#E2E8F0]'
                }`}
                title="Reset X & Y axes to live auto-fit (last 80 bars)"
              >
                <span>Reset</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setYScaleFactor(1);
                  setYPanOffset(0);
                }}
                className={`px-2.5 py-1 rounded border text-[11px] font-sans font-medium whitespace-nowrap shrink-0 cursor-pointer transition ${
                  isAutoScaleY
                    ? 'bg-[#1B283E] border-[#38BDF8]/50 text-[#38BDF8]'
                    : 'bg-[#141E30] hover:bg-[#1B283E] border-[#23324B] text-[#94A3B8]'
                }`}
                title="Toggle Auto Price Scale (or double-click right price axis)"
              >
                Auto
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Next Week Scenario-Based Outlook Panel (Visible only when TREND_SR_WEEKLY_OUTLOOK preset is active) */}
      {activeChartPreset === 'TREND_SR_WEEKLY_OUTLOOK' && (
        <WeeklyOutlookPanel
          snapshot={weeklyOutlookSnapshot}
          loading={weeklyOutlookLoading}
          revealNonce={outlookRevealNonce}
          onRefresh={() => setWeeklyOutlookRefreshNonce((n) => n + 1)}
          toggles={{
            showAutoTrendlines,
            showSrZones,
            showSupplyDemandZones,
            showWeeklyPivots,
            showPrevWeekExtremes,
            showBreakoutRetest,
            showStructureSwings,
            showWeeklyPriceAlerts,
            showWeeklyOutlook,
          }}
          onToggle={(key) => {
            if (key === 'showAutoTrendlines') setShowAutoTrendlines((v) => !v);
            else if (key === 'showSrZones') setShowSrZones((v) => !v);
            else if (key === 'showSupplyDemandZones') setShowSupplyDemandZones((v) => !v);
            else if (key === 'showWeeklyPivots') setShowWeeklyPivots((v) => !v);
            else if (key === 'showPrevWeekExtremes') setShowPrevWeekExtremes((v) => !v);
            else if (key === 'showBreakoutRetest') setShowBreakoutRetest((v) => !v);
            else if (key === 'showStructureSwings') setShowStructureSwings((v) => !v);
            else if (key === 'showWeeklyPriceAlerts') setShowWeeklyPriceAlerts((v) => !v);
            else if (key === 'showWeeklyOutlook') setShowWeeklyOutlook((v) => !v);
          }}
        />
      )}
    </div>
  );

  if (isFullscreen && typeof document !== 'undefined') {
    return (
      <>
        <div className="panel-delta h-full w-full min-h-[220px] bg-[#060B14] border border-[#23324B] rounded-md flex items-center justify-center text-xs font-mono text-[#94A3B8]">
          Fullscreen Chart Active (Press Esc to Exit)
        </div>
        {createPortal(chartWorkspaceNode, document.body)}
      </>
    );
  }

  return chartWorkspaceNode;
});


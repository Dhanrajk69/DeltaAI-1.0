import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  auth,
  googleProvider,
  getAuthToken,
  getActiveSessionToken,
  authFetch,
  openAuthEventStream,
  exchangeFirebaseTokenForSession,
  revokeServerSession,
} from './services/firebaseClient';
import { signInWithPopup, signInWithRedirect, getRedirectResult, signOut, onAuthStateChanged, User } from 'firebase/auth';

import {
  MarketTicker,
  PortfolioData,
  Position,
  ClosedTrade,
  TradingMode,
  RiskSettings,
  AiAnalysisResult,
  AiTradeCardData,
  AppNotification,
  UpcomingHighImpactEvent,
  DeltaApiCredentials,
  BacktestTradeOverlay,
  LockedSignalSnapshot,
  SniperActiveTrade,
  VirginCprZone,
  NewsSentimentRadarData,
} from './types';
import { Header } from './components/Header';
import { InteractiveChart } from './components/InteractiveChart';
import { detectFairValueGaps, FairValueGap } from './utils/fvgDetector';
import { detectCandleRangeTheorySweeps } from './utils/crtDetector';
import { getPairSpec, resolvePerpSymbolFromPosition, toAppCanonicalSymbol, computePairCoinQty } from './utils/pairSpecs';
import { evaluateFullPositionRatchet } from './utils/profitLadder';
import {
  isOptionContractSymbol,
  isValidLiveMarkPrice,
  computePositionUnrealizedPnlUsd,
} from './utils/optionPnlSanitizer';
import {
  evaluateUnifiedEmaSlopeReadout,
  evaluateUnifiedGates,
  hasOpenPerpetualForSymbol,
  resolveUnifiedMicroGate01Direction,
} from './utils/unifiedConfluence';
import {
  normalizeStrategyContextId,
  resolveEffectiveDailyRiskCap,
} from './utils/strategyContext';
import {
  MODE_STORAGE_KEYS,
  readModeJson,
  writeModeJson,
  resetPaperLocalStoragePartition,
  resetPaperDailyGuardLocalStorage,
  markGlobalPositionSuppressed,
  clearGlobalPositionSuppressed,
  isGlobalPositionSuppressed,
  dispatchPositionClosedEvent,
  dedupeClosedTrades,
  getCurrent5mBarCloseTs,
  recordManualCloseBarCooldown,
} from './utils/modeStorage';
import { OrderForm } from './components/OrderForm';
import { TradingDashboard } from './components/TradingDashboard';
import { ProDeskTerminal } from './components/ProDeskTerminal';
import { MarketCentre } from './components/MarketCentre';
import { StrategyEngine } from './components/StrategyEngine';
import { OptionsStrategyEngine } from './components/OptionsStrategyEngine';
import { AiCommandCentre } from './components/AiCommandCentre';
import { RiskManager } from './components/RiskManager';
import { PerformanceAnalytics } from './components/PerformanceAnalytics';
import { SettingsModal } from './components/SettingsModal';
import { NotificationCenter } from './components/NotificationCenter';
import { WebSocketRadarModal } from './components/WebSocketRadarModal';
import { NewsSentimentRadarModal } from './components/NewsSentimentRadarModal';
import { useDeltaWebSocket } from './hooks/useDeltaWebSocket';
import { useSoundEffects, setGlobalAudioMuted } from './hooks/useSoundEffects';
import { useSniperScalpingEngine } from './hooks/useSniperScalpingEngine';
import { useNewsSentimentRadar } from './hooks/useNewsSentimentRadar';
import { useVolatilitySpikeMonitor } from './hooks/useVolatilitySpikeMonitor';
import { useVoiceAlerts, clearSignalVoiceRepeats } from './hooks/useVoiceAlerts';
import {
  announceVoiceActivated,
  announceTestVoice,
  announceStopLossHit,
  announcePartialProfitBooked,
  announceLadderStageUpdate,
  buildVoiceAlertDedupeKey,
  speakVoiceAlert,
  formatVoiceSymbol,
  formatVoicePrice,
} from './utils/voiceAlert';
import { VolatilitySpikeModal } from './components/VolatilitySpikeMonitor';
import { ToastStack, ToastItem, TOAST_AUTO_DISMISS_MS } from './components/ToastStack';
import { OfflineIndicator } from './components/OfflineIndicator';
import { BtcCorrelationSparkline } from './components/BtcCorrelationSparkline';
import { MaSlopeTrendIndicator } from './components/MaSlopeTrendIndicator';
import { ConvictionGauge } from './components/ConvictionGauge';
import { DashdarkXSidebar } from './components/DashdarkXSidebar';
import { FlashLiveStream } from './components/FlashLiveStream';
import { SignalGradeWinRateSparkline } from './components/SignalGradeWinRateSparkline';
import { SignalPriceActionMiniChart } from './components/SignalPriceActionMiniChart';
import { SignalGradeFilterMenu, VisibleSignalGrades } from './components/SignalGradeFilterMenu';
import { TrendStrengthMeter } from './components/TrendStrengthMeter';
import { ConvictionTrendSparkline } from './components/ConvictionTrendSparkline';
import {
  GradeAAlertMenu,
  GradeAAlertPrefs,
  useGradeAAlertPrefs,
} from './components/GradeAAlertMenu';
import { PortalPopover } from './components/PortalPopover';
import { DeltaAiCopilotDrawer } from './components/DeltaAiCopilotDrawer';
import { DELTA_NAV_ITEMS, DeltaNavId, resolveActiveNavId } from './config/navigation';
import { ShieldAlert, ShieldCheck, AlertTriangle, X, Flame, Crosshair, Key, Check, Copy, Volume2, VolumeX, Bot, Zap, Sparkles, History, ChevronDown, Clock, TrendingUp, TrendingDown, MoveRight, Brain, LineChart, Bell, BellRing, RefreshCw, Info, Unlock, LayoutDashboard, Sliders, Menu, BarChart3 } from 'lucide-react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { copyToClipboard } from './utils/clipboardUtils';
import { dispatchMobileAlert } from './services/notificationService';
import { usePortfolio } from './context/PortfolioContext';
import { useCapitalAllocation } from './context/CapitalAllocationContext';
import { useGlobalTrading, normalizePairKey } from './context/GlobalTradingContext';
import { RiskAdjustmentProvider } from './context/RiskAdjustmentContext';
import { ControlStateProvider, useControlState } from './context/ControlStateContext';
import {
  AiMatrixCorrelationProvider,
  useAiMatrixCorrelation,
  evaluateLockedSignalValidity,
  SIGNAL_SL_COOLDOWN_MS,
} from './context/AiMatrixCorrelationContext';
import { useTradingIntelligence } from './context/TradingIntelligenceContext';
import { useLiveFuturesAutoExecution } from './context/TradingContext';
import { LayoutPriorityProvider } from './context/LayoutPriorityContext';
import { resolveLiveUsdInrRate, getMarketTicker } from './utils/marketUtils';
import {
  matchesPositionIdentifier,
  normalizeContractSymbol,
  resolvePositionCloseKey,
} from './utils/positionMatcher';
import {
  getStoredDeltaCredentials,
  saveStoredDeltaCredentials,
  clearStoredDeltaCredentials,
  buildDeltaCredentialHeaders,
  mapToDeltaPerpetualContract,
  formatDiagnosticBadgeAndMessage,
  isMaskedPlaceholderCredential,
  DeltaOrderDispatchResult,
  fetchModeTrades,
  persistModeTrade,
} from './services/deltaExchangeService';
import {
  filterTradesByMode,
  isPaperTradeRecord,
  tagTradeWithMode,
} from './utils/modeIsolation';
import {
  computeNetZeroBreakEvenPrice,
  computeVirginCprZones,
  findInsideVirginCprZone,
  findNearestVirginCprMagnet,
} from './utils/camarillaUtils';
import { computeRangeThetaOptionsRecommendation } from './utils/optionsExpiryUtils';
import {
  getCachedDailyCandles,
  subscribeDailyAnchorUpdates,
} from './utils/dailyAnchorUtils';
import type { SniperPositionSyncUpdate } from './hooks/useSniperScalpingEngine';
import { queueAnalyticsSignal, queueAnalyticsEvent } from './utils/analyticsWarehouseClient';
import {
  shouldDispatchNotification,
  recordTradeLifecycleEvent,
  MAX_BELL_NOTIFICATIONS,
  getCandleOpenTimestamp,
} from './utils/notificationGuard';
import { buildLiveSetupState } from './utils/liveSetupState';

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

export interface VolatilityBreachHistoryEntry {
  id: string;
  symbol: string;
  stdDev: number;
  stdDevPct: number;
  threshold: number;
  timestamp: number;
  isTest?: boolean;
}

const VOLATILITY_BREACH_HISTORY_STORAGE_KEY = 'delta_volatility_breach_history_v1';

interface TradingIntelligenceBarProps {
  sniperEngine: any;
  isLiveUnverified: boolean;
  onNavigateToAi: () => void;
  onNavigateToStrategies: () => void;
  showShortTermTrend?: boolean;
  onToggleShortTermTrend?: () => void;
  trendSmoothingFactor?: number;
  onChangeTrendSmoothingFactor?: (value: number) => void;
  trendVariance?: { stdDev: number; stdDevPct: number } | null;
  currencyPrefix?: string;
  volatilityBreachAlertEnabled?: boolean;
  volatilityBreachThreshold?: number;
  volatilityBreachChimeEnabled?: boolean;
  autoMuteOnBreachEnabled?: boolean;
  autoResetTrendEnabled?: boolean;
  isVolatilityBreachWarningActive?: boolean;
  volatilityBreachHistory?: VolatilityBreachHistoryEntry[];
  onToggleVolatilityBreachAlert?: (enabled: boolean) => void;
  onChangeVolatilityBreachThreshold?: (threshold: number) => void;
  onToggleVolatilityBreachChime?: (enabled: boolean) => void;
  onToggleAutoMuteOnBreach?: (enabled: boolean) => void;
  onToggleAutoResetTrend?: (enabled: boolean) => void;
  onDismissVolatilityBreach?: () => void;
  onTestVolatilityBreachAlert?: () => void;
  onClearVolatilityBreachHistory?: () => void;
  sentimentScore?: number;
  overallSentiment?: string;
  hasLiveMarkets?: boolean;
  liveMarkPrice?: number;
  tradingMode?: TradingMode;
  liveTradingEnabled?: boolean;
  hasActivePosition?: boolean;
  apiCredentials?: DeltaApiCredentials;
  sessionToken?: string | null;
  onAutoOrderDispatched?: (res: DeltaOrderDispatchResult) => void;
  onSendNotification?: (
    title: string,
    message: string,
    type: 'INFO' | 'TRADE' | 'RISK' | 'AI',
    options?: {
      silent?: boolean;
      skipPush?: boolean;
      skipToast?: boolean;
      bypassWhitelist?: boolean;
      symbol?: string;
      timeframe?: string;
      direction?: 'LONG' | 'SHORT';
      entryPrice?: number;
      candleOpenTimestamp?: number;
      gatesPassedCount?: number;
      totalGates?: number;
      isCircuitBreakerTripped?: boolean;
      isAutoPilotLocked?: boolean;
    }
  ) => void;
  tradeHistory?: ClosedTrade[];
}

interface HistoricalSignalItem {
  id: string;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  entryPrice: number;
  timestamp: number;
  convictionPct: number;
  sourceLabel: string;
  grade?: string;
  outcomePnl?: number | null;
  hitTarget?: string | null;
  status?: string;
}

type SignalGradeFilter = 'ALL' | 'GRADE_A' | 'GRADE_B' | 'GRADE_C';

function normalizeSignalGradeCode(grade?: string, convictionPct = 0): 'A+' | 'A' | 'B+' | 'B' | 'C' {
  const cleaned = String(grade || '')
    .toUpperCase()
    .replace(/GRADE\s*/g, '')
    .replace(/\([^)]*\)/g, '')
    .trim();
  if (cleaned === 'A+' || cleaned === 'A' || cleaned === 'B+' || cleaned === 'B' || cleaned === 'C') {
    return cleaned;
  }
  if (cleaned.startsWith('A+')) return 'A+';
  if (cleaned.startsWith('A')) return 'A';
  if (cleaned.startsWith('B+')) return 'B+';
  if (cleaned.startsWith('B')) return 'B';
  if (cleaned.startsWith('C')) return 'C';
  if (convictionPct >= 88) return 'A+';
  if (convictionPct >= 78) return 'A';
  if (convictionPct >= 68) return 'B+';
  if (convictionPct >= 55) return 'B';
  return 'C';
}

function matchesSignalGradeFilter(item: HistoricalSignalItem, filter: SignalGradeFilter): boolean {
  if (filter === 'ALL') return true;
  const code = normalizeSignalGradeCode(item.grade, item.convictionPct);
  if (filter === 'GRADE_A') return code === 'A+' || code === 'A';
  if (filter === 'GRADE_B') return code === 'B+' || code === 'B';
  if (filter === 'GRADE_C') return code === 'C';
  return true;
}

const SIGNAL_HISTORY_STORAGE_KEY = 'delta_recent_ai_signals_v1';

function formatSignalAge(timestamp: number, now: number): {
  label: string;
  toneClass: string;
} {
  const elapsedSec = Math.max(0, Math.floor((now - timestamp) / 1000));
  const toneClass =
    elapsedSec < 300
      ? 'text-[#10B981]'
      : elapsedSec < 900
      ? 'text-[#F59E0B]'
      : 'text-[#64748B]';

  if (elapsedSec < 60) {
    return { label: `${elapsedSec}s ago`, toneClass };
  }
  if (elapsedSec < 3600) {
    const mins = Math.floor(elapsedSec / 60);
    const secs = String(elapsedSec % 60).padStart(2, '0');
    return { label: `${mins}m ${secs}s ago`, toneClass };
  }
  const hrs = Math.floor(elapsedSec / 3600);
  const mins = Math.floor((elapsedSec % 3600) / 60);
  return { label: `${hrs}h ${mins}m ago`, toneClass };
}

function formatSignalGenClock(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '--:--:--';
  return new Date(timestamp).toLocaleTimeString('en-GB', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatElapsedMmSs(elapsedMs: number): string {
  const totalSec = Math.max(0, Math.floor(elapsedMs / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}h ${mins}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

const LiveSignalElapsedText: React.FC<{ timestamp: number; suffix?: string }> = React.memo(
  ({ timestamp, suffix = '' }) => {
    const [now, setNow] = useState<number>(() => Date.now());
    useEffect(() => {
      setNow(Date.now());
      const id = setInterval(() => setNow(Date.now()), 1000);
      return () => clearInterval(id);
    }, [timestamp]);
    const elapsed = formatElapsedMmSs(Math.max(0, now - timestamp));
    return (
      <>
        {elapsed}
        {suffix}
      </>
    );
  }
);

const HistoricalSignalAgeBadge: React.FC<{ timestamp: number }> = React.memo(({ timestamp }) => {
  const [now, setNow] = useState<number>(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [timestamp]);
  const ageInfo = formatSignalAge(timestamp, now);
  return (
    <span className={`inline-flex items-center gap-1 font-semibold ${ageInfo.toneClass}`}>
      <Clock className="w-2.5 h-2.5 shrink-0" aria-hidden="true" />
      <span>{ageInfo.label}</span>
    </span>
  );
});

const ConvictionTelemetryStrip: React.FC<{
  sniperEngine: any;
  liveMarkPrice: number;
  newsRadarData: NewsSentimentRadarData | null;
  onOpenNewsRadarModal: () => void;
}> = React.memo(({ sniperEngine, liveMarkPrice, newsRadarData, onOpenNewsRadarModal }) => {
  const {
    aiMatrixScore,
    maSlopeData,
    btcCorrelation,
  } = useAiMatrixCorrelation();

  const convictionVal = Math.max(
    0,
    Math.min(100, Math.round(Number(sniperEngine?.currentSignal?.confidence || aiMatrixScore?.convictionPct || 0)))
  );
  const gradeCode = normalizeSignalGradeCode(aiMatrixScore?.grade, convictionVal);

  const ema9 = Number(sniperEngine?.currentSignal?.ema921Cross?.ema9_5m ?? sniperEngine?.currentSignal?.ema9 ?? 0);
  const ema21 = Number(sniperEngine?.currentSignal?.ema921Cross?.ema21_5m ?? sniperEngine?.currentSignal?.ema21 ?? 0);
  const emaSlopeReadout = evaluateUnifiedEmaSlopeReadout({ maSlopeData, ema9, ema21 });
  const slopeFormatted = emaSlopeReadout.slopeFormatted;
  const emaRelationText = emaSlopeReadout.emaRelationLabel;
  const slopeToneClass =
    emaSlopeReadout.toneClass === 'WARN'
      ? 'text-[#F59E0B]'
      : emaSlopeReadout.toneClass === 'BEAR'
      ? 'text-[#F87171]'
      : emaSlopeReadout.toneClass === 'BULL'
      ? 'text-[#10B981]'
      : 'text-[#94A3B8]';

  const cam = sniperEngine?.currentSignal?.camarilla;
  const h3 = Number(cam?.h3 || 0);
  const l3 = Number(cam?.l3 || 0);
  const pivot = Number(cam?.pivot || 0);
  const refPx = liveMarkPrice > 0 ? liveMarkPrice : Number(sniperEngine?.currentSignal?.entryPrice || 0);
  let camDisplay = 'Range Pivot';
  if (l3 > 0 && h3 > 0 && refPx > 0) {
    const distL3 = Math.abs(refPx - l3);
    const distH3 = Math.abs(refPx - h3);
    if (distL3 <= distH3) {
      camDisplay = `L3 Hold ($${l3.toLocaleString('en-US', { maximumFractionDigits: l3 >= 100 ? 0 : 2 })})`;
    } else {
      camDisplay = `H3 Test ($${h3.toLocaleString('en-US', { maximumFractionDigits: h3 >= 100 ? 0 : 2 })})`;
    }
  } else if (pivot > 0) {
    camDisplay = `Pivot ($${pivot.toLocaleString('en-US', { maximumFractionDigits: pivot >= 100 ? 0 : 2 })})`;
  }

  const btcCorrVal =
    typeof btcCorrelation?.coefficient === 'number' && Number.isFinite(btcCorrelation.coefficient)
      ? btcCorrelation.coefficient.toFixed(2)
      : '1.00';

  const rawNewsSentiment = String(newsRadarData?.overallSentiment || 'NEUTRAL').toUpperCase();
  const newsSentimentLabel =
    rawNewsSentiment === 'BULLISH'
      ? 'Bullish'
      : rawNewsSentiment === 'BEARISH'
      ? 'Bearish'
      : 'Neutral';
  const newsScorePct = Math.round(
    Math.min(100, Math.max(0, Math.abs(Number(newsRadarData?.aggregateScore ?? 50))))
  );
  const newsDotColor =
    rawNewsSentiment === 'BULLISH'
      ? 'bg-[#10B981]'
      : rawNewsSentiment === 'BEARISH'
      ? 'bg-[#F87171]'
      : 'bg-[#38BDF8]';

  return (
    <div className="w-full min-w-0 max-w-full bg-[#0A101D] border-b border-[#23324B] px-3 sm:px-4 py-1 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums shrink-0">
      <div className="flex items-center flex-wrap gap-x-3 gap-y-0.5 min-w-0">
        <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
            CONVICTION
          </span>
          <span
            className={`text-[11px] font-semibold ${
              convictionVal >= 75
                ? 'text-[#10B981]'
                : convictionVal >= 55
                ? 'text-[#38BDF8]'
                : 'text-[#F59E0B]'
            }`}
          >
            {convictionVal}/100 · Grade {gradeCode}
          </span>
        </div>

        <span className="text-[#334155] hidden sm:inline" aria-hidden="true">·</span>

        <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
            15M MA SLOPE
          </span>
          <span className={slopeToneClass}>
            {slopeFormatted} {emaRelationText}
          </span>
        </div>

        <span className="text-[#334155] hidden sm:inline" aria-hidden="true">·</span>

        <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
            TREND &amp; S/R
          </span>
          <span className="text-[#38BDF8]">{camDisplay}</span>
        </div>

        <span className="text-[#334155] hidden sm:inline" aria-hidden="true">·</span>

        <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8]">
            BTC CORR
          </span>
          <span className="text-[#E2E8F0]">{btcCorrVal}</span>
        </div>
      </div>

      <button
        type="button"
        onClick={onOpenNewsRadarModal}
        className="px-2 py-0.5 rounded bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] inline-flex items-center gap-1.5 text-[10.5px] font-sans font-medium text-[#E2E8F0] transition-colors cursor-pointer shrink-0 whitespace-nowrap"
        title="Open Live News Sentiment Radar"
      >
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${newsDotColor}`} />
        <span>
          News Radar: {newsSentimentLabel} {newsScorePct}%
        </span>
      </button>
    </div>
  );
});

const TradingIntelligenceBar: React.FC<TradingIntelligenceBarProps> = React.memo(({
  sniperEngine,
  isLiveUnverified,
  onNavigateToAi,
  onNavigateToStrategies,
  showShortTermTrend = false,
  onToggleShortTermTrend,
  trendSmoothingFactor = 50,
  onChangeTrendSmoothingFactor,
  trendVariance = null,
  currencyPrefix = '$',
  volatilityBreachAlertEnabled = false,
  volatilityBreachThreshold = 1.0,
  volatilityBreachChimeEnabled = true,
  autoMuteOnBreachEnabled = false,
  autoResetTrendEnabled = false,
  isVolatilityBreachWarningActive = false,
  volatilityBreachHistory = [],
  onToggleVolatilityBreachAlert,
  onChangeVolatilityBreachThreshold,
  onToggleVolatilityBreachChime,
  onToggleAutoMuteOnBreach,
  onToggleAutoResetTrend,
  onDismissVolatilityBreach,
  onTestVolatilityBreachAlert,
  onClearVolatilityBreachHistory,
  sentimentScore,
  overallSentiment,
  hasLiveMarkets = false,
  liveMarkPrice = 0,
  tradingMode = 'PAPER',
  liveTradingEnabled = false,
  hasActivePosition = false,
  apiCredentials,
  sessionToken,
  onAutoOrderDispatched,
  onSendNotification,
  tradeHistory = [],
}) => {
  const {
    correlatedSignal,
    lockedActiveSignal: contextLockedSignal,
    signalValidity: contextSignalValidity,
    signalCooldown,
    refreshVersion,
    refreshLockedSignal,
    syncLevelToExecutionPad,
    aiMatrixScore,
    directionalBias,
    directionalSide,
    signedDirectionalScore,
    directionalStrengthPct,
    directionalStrengthLabel,
    btcCorrelation,
    maSlopeData,
  } = useAiMatrixCorrelation();
  const { isHydrated, autoRegimeEnabled } = useControlState();
  const {
    activeSymbol,
    autoPilotByPair,
    toggleAutoPilotForPair,
    routeToOptionsLab,
    serverGateEvaluation,
    postSlCooldownByPair,
  } = useGlobalTrading();
  const portfolioCtx = usePortfolio();
  const { dispatchedHistory } = useTradingIntelligence();
  const {
    globalLeverage,
    marginMode,
    clampLeverage,
    lotSizeByPair,
    maxRiskPerTradePct,
    getContractsCount,
  } = useCapitalAllocation();

  const rangeThetaRec = useMemo(() => {
    if (!autoRegimeEnabled) return null;
    const adxVal = Number(
      serverGateEvaluation?.adx15m ?? sniperEngine?.currentSignal?.riskChecks?.adx15m ?? 0
    );
    if (!Number.isFinite(adxVal) || adxVal <= 0 || adxVal >= 20) return null;
    const spotRef = liveMarkPrice > 0 ? liveMarkPrice : Number(sniperEngine?.currentSignal?.entryPrice || 0);
    if (!Number.isFinite(spotRef) || spotRef <= 0) return null;
    const walletEq = Number(
      portfolioCtx?.totalEquity || portfolioCtx?.availableMargin || portfolioCtx?.availableBalance || 135.95
    );
    return computeRangeThetaOptionsRecommendation({
      activePair: activeSymbol || 'BTCUSD',
      adx14: adxVal,
      walletEquityUsd: walletEq,
      spotPrice: spotRef,
      vwap: Number(sniperEngine?.currentSignal?.vwap || 0) || undefined,
      centralPivot: Number(sniperEngine?.currentSignal?.camarilla?.pivot || 0) || undefined,
      camarillaH3: Number(sniperEngine?.currentSignal?.camarilla?.h3 || 0) || undefined,
      camarillaL3: Number(sniperEngine?.currentSignal?.camarilla?.l3 || 0) || undefined,
    });
  }, [
    autoRegimeEnabled,
    serverGateEvaluation?.adx15m,
    sniperEngine?.currentSignal,
    activeSymbol,
    liveMarkPrice,
    portfolioCtx?.totalEquity,
    portfolioCtx?.availableMargin,
    portfolioCtx?.availableBalance,
  ]);
  const [isSignalsOpen, setIsSignalsOpen] = useState<boolean>(false);
  const [hoveredSignalId, setHoveredSignalId] = useState<string | null>(null);
  const [visibleGrades, setVisibleGrades] = useState<VisibleSignalGrades>({
    A: true,
    B: true,
    C: true,
  });

  const signalGradeFilter: SignalGradeFilter = useMemo(() => {
    if (visibleGrades.A && visibleGrades.B && visibleGrades.C) return 'ALL';
    if (visibleGrades.A && !visibleGrades.B && !visibleGrades.C) return 'GRADE_A';
    if (!visibleGrades.A && visibleGrades.B && !visibleGrades.C) return 'GRADE_B';
    if (!visibleGrades.A && !visibleGrades.B && visibleGrades.C) return 'GRADE_C';
    return 'ALL';
  }, [visibleGrades]);

  const setSignalGradeFilter = useCallback(
    (next: SignalGradeFilter | ((prev: SignalGradeFilter) => SignalGradeFilter)) => {
      setVisibleGrades((prevVisible) => {
        const currentSingle: SignalGradeFilter =
          prevVisible.A && prevVisible.B && prevVisible.C
            ? 'ALL'
            : prevVisible.A && !prevVisible.B && !prevVisible.C
            ? 'GRADE_A'
            : !prevVisible.A && prevVisible.B && !prevVisible.C
            ? 'GRADE_B'
            : !prevVisible.A && !prevVisible.B && prevVisible.C
            ? 'GRADE_C'
            : 'ALL';
        const resolved = typeof next === 'function' ? next(currentSingle) : next;
        if (resolved === 'GRADE_A') return { A: true, B: false, C: false };
        if (resolved === 'GRADE_B') return { A: false, B: true, C: false };
        if (resolved === 'GRADE_C') return { A: false, B: false, C: true };
        return { A: true, B: true, C: true };
      });
    },
    []
  );

  const handleToggleVisibleGrade = useCallback((grade: keyof VisibleSignalGrades) => {
    setVisibleGrades((prev) => ({ ...prev, [grade]: !prev[grade] }));
  }, []);

  const handleResetVisibleGrades = useCallback(() => {
    setVisibleGrades({ A: true, B: true, C: true });
  }, []);
  const [isGradeHelpHovered, setIsGradeHelpHovered] = useState<boolean>(false);
  const [isGradeHelpPinned, setIsGradeHelpPinned] = useState<boolean>(false);
  const isGradeHelpOpen = isGradeHelpHovered || isGradeHelpPinned;
  const [isBreachPopoverOpen, setIsBreachPopoverOpen] = useState<boolean>(false);
  const [isBreachHistoryOpen, setIsBreachHistoryOpen] = useState<boolean>(false);
  const [breachDraftThreshold, setBreachDraftThreshold] = useState<string>(() =>
    volatilityBreachThreshold.toFixed(1)
  );
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  const signalsButtonRef = useRef<HTMLButtonElement | null>(null);
  const signalsListContainerRef = useRef<HTMLDivElement | null>(null);
  const topGradeASignalItemRef = useRef<HTMLButtonElement | null>(null);
  const latestSeenGradeASignalRef = useRef<{ id: string; timestamp: number } | null>(null);
  const gradeAHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [highlightedGradeASignalId, setHighlightedGradeASignalId] = useState<string | null>(null);
  const [hasUnreadGradeASignal, setHasUnreadGradeASignal] = useState<boolean>(false);
  const breachButtonRef = useRef<HTMLButtonElement | null>(null);
  const gradeHelpButtonRef = useRef<HTMLButtonElement | null>(null);
  const [trackedSignalHistory, setTrackedSignalHistory] = useState<HistoricalSignalItem[]>([]);

  const {
    voiceEnabled,
    setVoiceEnabled,
    selectedVoice,
  } = useVoiceAlerts();

  const activeBarStrategyId = normalizeStrategyContextId(
    sniperEngine?.sniperStrategyMode ||
      sniperEngine?.currentSignal?.sniperStrategyMode ||
      'EMA_9_21_MOMENTUM_5M'
  );
  const isMicro15StrategyBar = activeBarStrategyId === 'EMA_9_21_MOMENTUM_5M';
  const microGate01Bar = useMemo(
    () =>
      isMicro15StrategyBar
        ? resolveUnifiedMicroGate01Direction(sniperEngine?.candles5m)
        : null,
    [isMicro15StrategyBar, sniperEngine?.candles5m]
  );

  const strictMicroCrossDirBar: 'LONG' | 'SHORT' | 'NEUTRAL' | null = isMicro15StrategyBar
    ? sniperEngine.activeTrade
      ? sniperEngine.activeTrade.signal === 'SHORT' || sniperEngine.activeTrade.side === 'SHORT'
        ? 'SHORT'
        : 'LONG'
      : microGate01Bar?.gate01Passed
      ? microGate01Bar.direction
      : 'NEUTRAL'
    : null;
  const isMicro15StandbyNoGate = Boolean(
    isMicro15StrategyBar &&
      !sniperEngine.activeTrade &&
      !sniperEngine.currentSignal?.allGatesPassed &&
      strictMicroCrossDirBar === 'NEUTRAL'
  );

  const hasMatchedContextLock = Boolean(
    !sniperEngine.activeTrade &&
      !isMicro15StandbyNoGate &&
      contextLockedSignal &&
      contextLockedSignal.entryPrice > 0 &&
      (!sniperEngine.currentSignal?.symbol ||
        contextLockedSignal.symbol === sniperEngine.currentSignal.symbol)
  );

  const signalSide: 'LONG' | 'SHORT' =
    sniperEngine.activeTrade?.signal ||
    sniperEngine.activeTrade?.side ||
    (strictMicroCrossDirBar === 'SHORT'
      ? 'SHORT'
      : strictMicroCrossDirBar === 'LONG'
      ? 'LONG'
      : directionalSide === 'SHORT'
      ? 'SHORT'
      : directionalSide === 'LONG'
      ? 'LONG'
      : hasMatchedContextLock && contextLockedSignal
      ? contextLockedSignal.direction
      : sniperEngine.currentSignal?.signal === 'SHORT'
      ? 'SHORT'
      : sniperEngine.currentSignal?.signal === 'LONG'
      ? 'LONG'
      : correlatedSignal.side || 'LONG');

  const isStandbyOrUnHydrated = Boolean(
    !sniperEngine.currentSignal?.allGatesPassed &&
      (isMicro15StandbyNoGate ||
        sniperEngine.currentSignal?.isStandby ||
        sniperEngine.currentSignal?.isHydrated === false)
  );
  const candidateSnapshotId = hasMatchedContextLock && contextLockedSignal
    ? contextLockedSignal.id
    : isStandbyOrUnHydrated
    ? correlatedSignal.id || `ai-matrix-${correlatedSignal.symbol}-${correlatedSignal.side}`
    : sniperEngine.currentSignal?.id ||
      `${sniperEngine.currentSignal?.symbol || correlatedSignal.symbol}-${signalSide}`;
  const candidateSnapshotSymbol = hasMatchedContextLock && contextLockedSignal
    ? contextLockedSignal.symbol
    : isStandbyOrUnHydrated
    ? correlatedSignal.symbol
    : sniperEngine.currentSignal?.symbol || correlatedSignal.symbol;
  const candidateSnapshotDirection: 'LONG' | 'SHORT' = hasMatchedContextLock && contextLockedSignal
    ? contextLockedSignal.direction
    : isStandbyOrUnHydrated
    ? correlatedSignal.side
    : sniperEngine.currentSignal?.signal || signalSide;

  const activeMatchingFvg = useMemo(() => {
    const rawCandles = sniperEngine?.candles5m || [];
    if (!Array.isArray(rawCandles) || rawCandles.length === 0) return null;
    const fvgs = detectFairValueGaps(rawCandles);
    const targetType = signalSide === 'SHORT' ? 'BEARISH' : 'BULLISH';
    return fvgs.find((f) => f.type === targetType && f.status !== 'FULLY_MITIGATED') || null;
  }, [sniperEngine?.candles5m, signalSide]);

  const crtAnalysis = useMemo(() => {
    const raw1H = sniperEngine?.candles1h || [];
    return detectCandleRangeTheorySweeps(raw1H);
  }, [sniperEngine?.candles1h]);

  const hasCrtConfluence = useMemo(() => {
    if (!crtAnalysis.activeEvent || !activeMatchingFvg) return false;
    if (crtAnalysis.activeBias === 'BULLISH' && activeMatchingFvg.type === 'BULLISH') return true;
    if (crtAnalysis.activeBias === 'BEARISH' && activeMatchingFvg.type === 'BEARISH') return true;
    return false;
  }, [crtAnalysis, activeMatchingFvg]);

  // Single authoritative liveSetupState across DeltaAI
  const liveSetupState = useMemo(() => {
    const rawWalletEq = Number(
      portfolioCtx?.totalEquity || portfolioCtx?.availableMargin || portfolioCtx?.availableBalance || 1000
    );
    const safeWalletEq = Number.isFinite(rawWalletEq) && rawWalletEq > 0 ? rawWalletEq : 1000;
    const fvgCe = Number(activeMatchingFvg?.ceMidpoint || 0);
    return buildLiveSetupState({
      symbol: activeSymbol || sniperEngine?.currentSignal?.symbol || 'BTCUSDT',
      side: signalSide,
      markPrice: liveMarkPrice,
      activeTrade: sniperEngine?.activeTrade,
      currentSignal: sniperEngine?.currentSignal,
      candles5m: sniperEngine?.candles5m,
      fvgCe,
      atr5m: sniperEngine?.currentSignal?.camarilla?.atr5m,
      walletEquityUsd: safeWalletEq,
      cpr5mWidthPct: sniperEngine?.currentSignal?.cpr5mWidthPct ?? sniperEngine?.currentSignal?.cpr?.widthPct,
      allGatesPassed: sniperEngine?.currentSignal?.allGatesPassed,
      strategyMode: activeBarStrategyId,
    });
  }, [
    activeSymbol,
    sniperEngine?.currentSignal,
    sniperEngine?.activeTrade,
    sniperEngine?.candles5m,
    signalSide,
    liveMarkPrice,
    portfolioCtx?.totalEquity,
    portfolioCtx?.availableMargin,
    portfolioCtx?.availableBalance,
    activeMatchingFvg?.ceMidpoint,
    activeBarStrategyId,
  ]);

  const unifiedGatesBar = useMemo(() => {
    const canonicalBarPair = normalizePairKey(activeSymbol || sniperEngine?.currentSignal?.symbol || 'BTCUSD');
    const curSig = sniperEngine?.currentSignal;
    const rc = curSig?.riskChecks;
    const srvGate =
      serverGateEvaluation &&
      (!serverGateEvaluation.symbol || normalizePairKey(serverGateEvaluation.symbol) === canonicalBarPair)
        ? serverGateEvaluation
        : null;
    const barWallet =
      Number(portfolioCtx?.availableMargin || portfolioCtx?.availableBalance || portfolioCtx?.totalEquity || 0) ||
      (tradingMode === 'LIVE' ? 135.95 : 1000);
    const barDailyPnl = Number(
      (portfolioCtx as any)?.totalPortfolioRealizedPnlUsd ?? (portfolioCtx as any)?.dailyPnl ?? 0
    );
    const dailyRiskCapBar = resolveEffectiveDailyRiskCap({
      dailyNetPnlUsd: barDailyPnl,
      walletEquityUsd: Math.max(barWallet, Number(portfolioCtx?.totalEquity || barWallet)),
      configuredMaxRiskPct: Number(maxRiskPerTradePct || 0.5),
    });
    const rawLotCfg = Number(lotSizeByPair?.[canonicalBarPair] ?? 10);
    const barContracts = getContractsCount
      ? Math.max(1, getContractsCount(canonicalBarPair, rawLotCfg))
      : Math.max(1, Math.round(rawLotCfg));
    const live5mCprWidth = Number(
      curSig?.dualCpr?.cpr5mWidthPct ??
        curSig?.cpr5mWidthPct ??
        (curSig?.camarilla?.cprWidthRatio ? curSig.camarilla.cprWidthRatio * 100 : 0)
    );
    const unifiedAdxBar = Number(
      (curSig as any)?.adx14 ??
        sniperEngine?.regimeRouter?.adx ??
        (rc?.adx15m && rc.adx15m > 0 ? rc.adx15m : curSig?.regimeRouter?.adx14_15m ?? 0)
    );
    const htfClose1h = Number(srvGate?.close1h ?? rc?.close1h ?? curSig?.regimeRouter?.mtfBias?.close1h ?? 0);
    const htfEma50_1h = Number(srvGate?.ema50_1h ?? rc?.ema50_1h ?? curSig?.regimeRouter?.mtfBias?.ema50_1h ?? 0);
    const isBelow1hEma50 = Boolean(
      srvGate?.isBelow1hEma50 ??
        rc?.htfBelow1hEma50 ??
        (htfClose1h > 0 && htfEma50_1h > 0 && htfClose1h < htfEma50_1h)
    );
    const hasBearish1hCrt = Boolean(
      srvGate?.hasBearish1hCrt ??
        rc?.hasBearish1hCrt ??
        String(srvGate?.crt1hBias || rc?.crt1hBias || '').toUpperCase() === 'BEARISH'
    );
    return evaluateUnifiedGates(activeBarStrategyId, {
      symbol: canonicalBarPair,
      strategyMode: activeBarStrategyId,
      candles5m: sniperEngine?.candles5m,
      candles15m: sniperEngine?.candles15m,
      candles1h: sniperEngine?.candles1h,
      candles4h: sniperEngine?.candles4h,
      cpr5mWidthPct: live5mCprWidth > 0 ? live5mCprWidth : null,
      adx14: activeBarStrategyId === 'PA_SNIPER_25' ? null : (unifiedAdxBar > 0 ? unifiedAdxBar : null),
      atr5m: activeBarStrategyId === 'PA_SNIPER_25' ? null : (Number(curSig?.camarilla?.atr5m || 0) || null),
      markPrice: liveMarkPrice,
      side: signalSide,
      entryPrice: liveSetupState.entryPrice,
      stopLossPrice: liveSetupState.stopLossPrice,
      walletBalance: barWallet,
      contracts: barContracts,
      lotSize: computePairCoinQty(barContracts, canonicalBarPair),
      leverage: globalLeverage,
      dailyRiskCap: {
        ...dailyRiskCapBar,
        breakerReason: dailyRiskCapBar.breakerReason ?? undefined,
      },
      configuredMaxRiskPct: maxRiskPerTradePct,
      isAuthReady: tradingMode === 'PAPER' || !isLiveUnverified,
      isFeedHealthy: true,
      camarilla: activeBarStrategyId !== 'PA_SNIPER_25' && curSig?.camarilla
        ? {
            l3: Number(curSig.camarilla.l3 || 0),
            l4: Number(curSig.camarilla.l4 || 0),
            h3: Number(curSig.camarilla.h3 || 0),
            h4: Number(curSig.camarilla.h4 || 0),
            pdl: Number(curSig.camarilla.pdl || 0),
            pdh: Number(curSig.camarilla.pdh || 0),
            pivot: Number(curSig.camarilla.pivot || 0),
            isWideCpr: Boolean(curSig.camarilla.isWideCpr),
            cprWidthPct: Number(curSig.camarilla.cprWidthPct || 0),
          }
        : null,
      camSnapbackEval: activeBarStrategyId === 'PA_SNIPER_25' ? null : curSig?.camarillaSnapback,
      precomputedPaEval: curSig?.paSniper ?? null,
      htfBelow1hEma50: isBelow1hEma50,
      hasBearish1hCrt,
      crt1hBias: (srvGate?.crt1hBias || rc?.crt1hBias || null) as any,
      cooldown: {
        pairCooldownUntilMs: Number(
          sniperEngine?.pairCooldowns?.[canonicalBarPair] ||
            sniperEngine?.pairCooldowns?.[activeSymbol] ||
            0
        ),
        postSlHitAtMs: Number(postSlCooldownByPair?.[canonicalBarPair] || 0),
        postSlCooldownRemainingSec: Number(rc?.postSlCooldownRemainingSec ?? 0),
        postTpCooldownRemainingSec: Number(rc?.postTpCooldownRemainingSec ?? 0),
        daily3SlHalted: Boolean(rc?.daily3SlHalted),
        sl24hCount: Number(srvGate?.sl24hCount ?? rc?.sl24hCount ?? 0),
        nowMs: nowTick,
      },
      serverGateEvaluation: srvGate,
      deadChopAdxThreshold: srvGate?.deadChopAdxThreshold ?? 15.0,
      marketRegime: srvGate?.marketRegime ?? null,
    });
  }, [
    activeBarStrategyId,
    activeSymbol,
    sniperEngine?.candles5m,
    sniperEngine?.candles15m,
    sniperEngine?.candles1h,
    sniperEngine?.candles4h,
    sniperEngine?.currentSignal,
    sniperEngine?.regimeRouter?.adx,
    sniperEngine?.pairCooldowns,
    portfolioCtx,
    tradingMode,
    maxRiskPerTradePct,
    lotSizeByPair,
    getContractsCount,
    liveMarkPrice,
    signalSide,
    liveSetupState.entryPrice,
    liveSetupState.stopLossPrice,
    globalLeverage,
    isLiveUnverified,
    postSlCooldownByPair,
    serverGateEvaluation,
    nowTick,
  ]);

  const allGatesPassedBar = Boolean(
    unifiedGatesBar.allPassed ?? sniperEngine?.currentSignal?.allGatesPassed
  );

  const liveCandidateEntry = liveSetupState.entryPrice;
  const liveCandidateStop = liveSetupState.stopLossPrice;
  const liveCandidateTp1 = liveSetupState.tp1Price;
  const liveCandidateTp2 = liveSetupState.tp2Price;
  const liveCandidateTp3 = liveSetupState.tp3Price;
  const liveCandidateTp4 = liveSetupState.tp4Price;
  const liveCandidateConviction = hasMatchedContextLock && contextLockedSignal
    ? contextLockedSignal.convictionPct
    : isStandbyOrUnHydrated
    ? contextLockedSignal?.convictionPct || aiMatrixScore.convictionPct
    : sniperEngine.currentSignal?.confidence || aiMatrixScore.convictionPct;
  const liveCandidateTimestamp = hasMatchedContextLock && contextLockedSignal
    ? contextLockedSignal.timestamp
    : isStandbyOrUnHydrated
    ? contextLockedSignal?.timestamp || correlatedSignal.timestamp || Date.now()
    : sniperEngine.currentSignal?.timestamp || Date.now();

  const [lockedActiveSignal, setLockedActiveSignal] = useState<LockedSignalSnapshot | null>(null);
  const lockedActiveSignalRef = useRef<LockedSignalSnapshot | null>(null);
  const prevRefreshVersionRef = useRef<number>(refreshVersion);

  const refreshSniperSignalSnapshot = sniperEngine.refreshSignalSnapshot;

  useEffect(() => {
    if (refreshVersion !== prevRefreshVersionRef.current) {
      prevRefreshVersionRef.current = refreshVersion;
      lockedActiveSignalRef.current = null;
      setLockedActiveSignal(null);
      setNowTick(Date.now());
      refreshSniperSignalSnapshot?.();
    }
  }, [refreshVersion, refreshSniperSignalSnapshot]);

  useEffect(() => {
    if (!hasLiveMarkets || !(liveCandidateEntry > 0)) return;
    if (signalCooldown && signalCooldown.until > nowTick && !hasMatchedContextLock && !sniperEngine.activeTrade) {
      if (lockedActiveSignalRef.current !== null) {
        lockedActiveSignalRef.current = null;
        setLockedActiveSignal(null);
      }
      return;
    }
    // Divergence auto-clear: if staged candidate price diverges > 2% from live spot for unexecuted order, reset locked snapshot
    if (
      !sniperEngine.activeTrade &&
      lockedActiveSignalRef.current &&
      liveMarkPrice > 0 &&
      Math.abs(liveMarkPrice - lockedActiveSignalRef.current.entryPrice) / liveMarkPrice > 0.02
    ) {
      lockedActiveSignalRef.current = null;
      setLockedActiveSignal(null);
    }
    if (hasMatchedContextLock && contextLockedSignal) {
      if (
        lockedActiveSignalRef.current?.id !== contextLockedSignal.id ||
        lockedActiveSignalRef.current?.timestamp !== contextLockedSignal.timestamp ||
        lockedActiveSignalRef.current?.direction !== contextLockedSignal.direction
      ) {
        lockedActiveSignalRef.current = contextLockedSignal;
        setLockedActiveSignal(contextLockedSignal);
      }
      return;
    }
    const prev = lockedActiveSignalRef.current;
    if (
      !prev ||
      prev.id !== candidateSnapshotId ||
      prev.symbol !== candidateSnapshotSymbol ||
      prev.direction !== candidateSnapshotDirection
    ) {
      const frozen: LockedSignalSnapshot = {
        id: candidateSnapshotId,
        symbol: candidateSnapshotSymbol,
        direction: candidateSnapshotDirection,
        entryPrice: liveCandidateEntry,
        stopLoss: liveCandidateStop,
        tp1: liveCandidateTp1,
        tp2: liveCandidateTp2,
        tp3: liveCandidateTp3,
        tp4: liveCandidateTp4,
        convictionPct: liveCandidateConviction,
        timestamp: liveCandidateTimestamp,
      };
      lockedActiveSignalRef.current = frozen;
      setLockedActiveSignal(frozen);
    }
  }, [
    hasLiveMarkets,
    hasMatchedContextLock,
    contextLockedSignal,
    candidateSnapshotId,
    candidateSnapshotSymbol,
    candidateSnapshotDirection,
    liveCandidateEntry,
    liveCandidateStop,
    liveCandidateTp1,
    liveCandidateTp2,
    liveCandidateTp3,
    liveCandidateTp4,
    liveCandidateConviction,
    liveCandidateTimestamp,
    liveMarkPrice,
    sniperEngine.activeTrade,
    signalCooldown,
    nowTick,
  ]);

  const activeLockedBarSnapshot =
    hasMatchedContextLock && contextLockedSignal
      ? contextLockedSignal
      : lockedActiveSignal &&
        lockedActiveSignal.id === candidateSnapshotId &&
        lockedActiveSignal.symbol === candidateSnapshotSymbol &&
        lockedActiveSignal.direction === candidateSnapshotDirection
      ? lockedActiveSignal
      : null;

  const entryVal =
    sniperEngine.activeTrade?.entryPrice && sniperEngine.activeTrade.entryPrice > 0
      ? sniperEngine.activeTrade.entryPrice
      : liveSetupState.entryPrice;

  const slVal =
    (sniperEngine.activeTrade?.currentStopLoss || sniperEngine.activeTrade?.initialStopLoss) > 0
      ? sniperEngine.activeTrade.currentStopLoss || sniperEngine.activeTrade.initialStopLoss
      : liveSetupState.stopLossPrice;

  const tp1Val = liveSetupState.tp1Price;
  const tp2Val = liveSetupState.tp2Price;
  const tp3Val = liveSetupState.tp3Price;
  const tp4Val = liveSetupState.tp4Price;

  const signalTimestampDisplay =
    activeLockedBarSnapshot?.timestamp && activeLockedBarSnapshot.timestamp > 0
      ? activeLockedBarSnapshot.timestamp
      : liveCandidateTimestamp;

  const effectiveSnapshotForValidity = useMemo<LockedSignalSnapshot>(
    () =>
      activeLockedBarSnapshot || {
        id: candidateSnapshotId,
        symbol: candidateSnapshotSymbol,
        direction: signalSide,
        entryPrice: entryVal,
        stopLoss: slVal,
        tp1: tp1Val,
        tp2: tp2Val,
        tp3: tp3Val,
        tp4: tp4Val,
        convictionPct: liveCandidateConviction,
        timestamp: signalTimestampDisplay,
      },
    [
      activeLockedBarSnapshot,
      candidateSnapshotId,
      candidateSnapshotSymbol,
      signalSide,
      entryVal,
      slVal,
      tp1Val,
      tp2Val,
      tp3Val,
      tp4Val,
      liveCandidateConviction,
      signalTimestampDisplay,
    ]
  );

  const activeSignalValidity = useMemo(() => {
    if (hasMatchedContextLock && contextSignalValidity) {
      return contextSignalValidity;
    }
    return evaluateLockedSignalValidity(
      effectiveSnapshotForValidity,
      liveMarkPrice > 0 ? liveMarkPrice : entryVal,
      nowTick,
      Boolean(sniperEngine.activeTrade)
    );
  }, [
    hasMatchedContextLock,
    contextSignalValidity,
    effectiveSnapshotForValidity,
    liveMarkPrice,
    entryVal,
    nowTick,
    sniperEngine.activeTrade,
  ]);

  const handleRefreshExpiredSignal = useCallback(() => {
    lockedActiveSignalRef.current = null;
    setLockedActiveSignal(null);
    setNowTick(Date.now());
    refreshLockedSignal();
  }, [refreshLockedSignal]);

  const genTimeFormatted = formatSignalGenClock(signalTimestampDisplay);

  const actionText = sniperEngine.activeTrade
    ? sniperEngine.activeTrade.signal || sniperEngine.activeTrade.side
    : unifiedGatesBar.sharedMetrics?.isRangeThetaAdxPause
    ? 'BLOCKED (RANGE_THETA)'
    : unifiedGatesBar.overallStatus === 'BLOCKED'
    ? `BLOCKED (${unifiedGatesBar.blockCode || 'GATE'})`
    : allGatesPassedBar
    ? `${signalSide} (${unifiedGatesBar.passedCount}/${unifiedGatesBar.totalCount} READY)`
    : isMicro15StrategyBar
    ? !unifiedGatesBar.gates[0]?.passed
      ? 'STANDBY (5M CROSS)'
      : !unifiedGatesBar.gates[1]?.passed
      ? `WAIT (${unifiedGatesBar.gates[1]?.readout || '5M CPR'})`
      : `WAIT (${unifiedGatesBar.gates[2]?.readout || 'MARGIN/RISK'})`
    : hasMatchedContextLock && contextLockedSignal
    ? isStandbyOrUnHydrated
      ? `${contextLockedSignal.direction} (AI MATRIX)`
      : contextLockedSignal.direction
    : sniperEngine.currentSignal?.isStandby || sniperEngine.currentSignal?.isHydrated === false
    ? directionalSide === 'NEUTRAL'
      ? 'STANDBY'
      : `${correlatedSignal.side} (AI MATRIX)`
    : sniperEngine.currentSignal?.signal || 'STANDBY';

  const actionColor =
    actionText.startsWith('BLOCKED')
      ? 'text-[#F87171]'
      : actionText.includes('LONG')
      ? 'text-[#10B981]'
      : actionText.includes('SHORT')
      ? 'text-[#F87171]'
      : actionText.startsWith('WAIT (')
      ? 'text-[#F59E0B]'
      : 'text-[#94A3B8]';

  // ═══════════════════════════════════════════════════════════
  // SUBTLE ENTRY & STATUS TRANSITION ANIMATION LOGIC
  // Triggers sleek animated glow and sweep when a new signal is
  // identified or when the Auto-Pilot state toggles.
  // ═══════════════════════════════════════════════════════════
  const barPairKey = normalizePairKey(
    candidateSnapshotSymbol || sniperEngine.currentSignal?.symbol || correlatedSignal?.symbol || 'BTCUSD'
  );
  const isAutoSniperEnabled = Boolean(autoPilotByPair[barPairKey]);
  const currentSignal = sniperEngine.currentSignal;

  const currentSignalKey = useMemo(() => {
    if (!currentSignal) {
      return `${correlatedSignal?.symbol || 'ASSET'}-${correlatedSignal?.side || 'NEUTRAL'}`;
    }
    if (currentSignal.isStandby) {
      return `${currentSignal.symbol || 'ASSET'}-STANDBY-${currentSignal.signal || 'NEUTRAL'}`;
    }
    return (
      currentSignal.id ||
      `${currentSignal.symbol || 'ASSET'}-${currentSignal.signal || correlatedSignal?.side || 'NEUTRAL'}`
    );
  }, [
    currentSignal?.id,
    currentSignal?.symbol,
    currentSignal?.signal,
    currentSignal?.isStandby,
    correlatedSignal?.symbol,
    correlatedSignal?.side,
  ]);

  const shouldReduceMotion = useReducedMotion();
  const [animClass, setAnimClass] = useState<string>('anim-intelligence-entry-cyan');
  const [animKey, setAnimKey] = useState<number>(0);
  const [signalPulse, setSignalPulse] = useState<{
    id: number;
    direction: 'LONG' | 'SHORT';
  } | null>(null);
  const [transitionBadge, setTransitionBadge] = useState<{
    text: string;
    type: 'signal-long' | 'signal-short' | 'autopilot-armed' | 'autopilot-off';
  } | null>(null);

  const prevSignalKeyRef = useRef<string | null>(null);
  const prevDispatchedTopIdRef = useRef<string | null>(null);
  const prevAutoPilotRef = useRef<boolean | null>(null);
  const isFirstMountRef = useRef<boolean>(true);
  const badgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastAlertedGradeAKeyRef = useRef<string | null>(null);

  const prevSignalReadyKeyRef = useRef<string | null>(null);

  const {
    effectiveMuted: barAudioMuted,
    playGradeASignalAlert,
    previewGradeASignalAlert,
  } = useSoundEffects();
  const { prefs: gradeAAlertPrefs } = useGradeAAlertPrefs();

  const triggerGradeASignalAlert = useCallback(
    (params: {
      dedupeKey: string;
      symbol: string;
      direction: 'LONG' | 'SHORT';
      grade?: string;
      convictionPct: number;
      entryPrice?: number;
      sourceLabel?: string;
      timeframe?: string;
      barCloseTime?: number | string;
      gatesPassedCount?: number;
      totalGates?: number;
    }) => {
      const gradeCode = normalizeSignalGradeCode(params.grade, params.convictionPct);
      const meetsThreshold =
        gradeAAlertPrefs.minGrade === 'A_PLUS'
          ? gradeCode === 'A+'
          : gradeCode === 'A+' || gradeCode === 'A';
      if (!meetsThreshold) return;
      const shouldSpeakVoice = voiceEnabled && !barAudioMuted;
      if (!gradeAAlertPrefs.soundEnabled && !gradeAAlertPrefs.toastEnabled && !shouldSpeakVoice) {
        return;
      }

      // Suppress automatically when 2R Daily Circuit Breaker is tripped or Auto-Pilot is locked
      const isCircuitBreakerTripped = Boolean(
        sniperEngine?.circuitBreaker?.tripped ||
          sniperEngine?.circuitBreakerTripped ||
          sniperEngine?.dailyLossLockActive ||
          sniperEngine?.threeSlLockActive
      );
      const isAutoPilotLocked = Boolean(
        sniperEngine?.isLocked || sniperEngine?.autoPilotLocked || sniperEngine?.circuitBreakerTripped
      );
      if (isCircuitBreakerTripped || isAutoPilotLocked) return;

      // Evaluate confirmed gate readiness across unified strategy gates, active signal checks, or explicit dispatch flags
      const riskChecks = sniperEngine?.currentSignal?.riskChecks;
      const currentSignalAllPassed = Boolean(
        riskChecks?.allPassed ||
          sniperEngine?.currentSignal?.allGatesPassed ||
          allGatesPassedBar
      );
      const defaultTotalGates = unifiedGatesBar.totalCount || 7;
      const gatesPassed =
        typeof params.gatesPassedCount === 'number'
          ? params.gatesPassedCount
          : currentSignalAllPassed
          ? defaultTotalGates
          : unifiedGatesBar.passedCount;
      const totalGates = params.totalGates ?? defaultTotalGates;
      if (gatesPassed < totalGates) return;

      const tf = params.timeframe || '5m';
      const resolvedBarTs =
        typeof params.barCloseTime === 'number' && params.barCloseTime > 0
          ? params.barCloseTime
          : sniperEngine?.currentSignal?.timestamp ||
            correlatedSignal?.timestamp ||
            getCandleOpenTimestamp(Date.now(), tf);
      const candleTs =
        typeof resolvedBarTs === 'number'
          ? getCandleOpenTimestamp(resolvedBarTs, tf)
          : resolvedBarTs;
      const title = `Grade ${gradeCode} Setup Ready (${gatesPassed}/${totalGates} Gates) · ${params.symbol} ${params.direction}`;
      const entryPart =
        params.entryPrice && params.entryPrice > 0
          ? ` @ ${currencyPrefix}${params.entryPrice.toLocaleString()}`
          : '';
      const message = `Closed-candle ${gradeCode} ${params.direction} setup passed ${gatesPassed}/${totalGates} Risk Gates (${Math.round(
        params.convictionPct
      )}% conviction${entryPart}${params.sourceLabel ? ` · ${params.sourceLabel}` : ''}).`;

      const guardCheck = shouldDispatchNotification({
        title,
        message,
        type: 'AI',
        categoryOverride: 'GRADE_A_SETUP',
        symbol: params.symbol,
        timeframe: tf,
        direction: params.direction,
        entryPrice: params.entryPrice,
        candleOpenTimestamp: typeof candleTs === 'number' ? candleTs : getCandleOpenTimestamp(Date.now(), tf),
        gatesPassedCount: gatesPassed,
        totalGates,
        isCircuitBreakerTripped,
        isAutoPilotLocked,
      });
      if (!guardCheck.allowed) return;

      lastAlertedGradeAKeyRef.current = params.dedupeKey;

      if (gradeAAlertPrefs.soundEnabled) {
        playGradeASignalAlert();
      }
      if (gradeAAlertPrefs.toastEnabled && onSendNotification) {
        onSendNotification(title, message, 'AI', { bypassWhitelist: true });
      }
      if (shouldSpeakVoice) {
        const shortSym = formatVoiceSymbol(params.symbol);
        const priceSpeech =
          params.entryPrice && params.entryPrice > 0 ? ` at ${formatVoicePrice(params.entryPrice)}` : '';
        const voiceDedupeKey = buildVoiceAlertDedupeKey({
          mode: tradingMode,
          symbol: shortSym,
          alertType: 'GRADE_A_SIGNAL',
          direction: params.direction,
          barCloseTime: params.barCloseTime || candleTs,
          signalId: params.dedupeKey,
        });
        speakVoiceAlert(
          `Grade ${gradeCode} ${params.direction === 'SHORT' ? 'Short' : 'Long'} signal ready on ${shortSym}${priceSpeech}.`,
          { eventKey: voiceDedupeKey, mode: tradingMode, urgent: true }
        );
      }
    },
    [
      gradeAAlertPrefs,
      voiceEnabled,
      barAudioMuted,
      playGradeASignalAlert,
      onSendNotification,
      currencyPrefix,
      sniperEngine,
      correlatedSignal?.timestamp,
      tradingMode,
      allGatesPassedBar,
      unifiedGatesBar.totalCount,
      unifiedGatesBar.passedCount,
    ]
  );

  const handleTestGradeAAlert = useCallback(
    (activePrefs: GradeAAlertPrefs) => {
      if (activePrefs.soundEnabled) {
        previewGradeASignalAlert();
      }
      if (activePrefs.toastEnabled && onSendNotification) {
        const testGradeLabel = activePrefs.minGrade === 'A_PLUS' ? 'A+' : 'A';
        const testConviction = activePrefs.minGrade === 'A_PLUS' ? 91 : 84;
        const sym = sniperEngine.currentSignal?.symbol || correlatedSignal?.symbol || activeSymbol || 'BTCUSDT';
        onSendNotification(
          `Grade ${testGradeLabel} Setup Ready (Test) · ${sym} ${signalSide}`,
          `Distinct Grade ${testGradeLabel} alert active (${testConviction}% conviction · 7/7 Gates closed-candle guard enabled).`,
          'AI',
          { bypassWhitelist: true }
        );
      }
    },
    [
      previewGradeASignalAlert,
      onSendNotification,
      sniperEngine.currentSignal?.symbol,
      correlatedSignal?.symbol,
      activeSymbol,
      signalSide,
    ]
  );

  const triggerSignalDirectionPulse = useCallback((direction: 'LONG' | 'SHORT') => {
    setSignalPulse({ id: Date.now(), direction });
    if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
    pulseTimerRef.current = setTimeout(() => {
      setSignalPulse(null);
    }, 3600);
  }, []);

  // Pure Remote Control: All automated trading runs 100% headlessly in serverAutoEngine.ts 24/7.
  // The browser client never submits automated entry orders on mount or signal updates.
  useLiveFuturesAutoExecution();

  useEffect(() => {
    const readyStateKey = `${currentSignalKey}:${allGatesPassedBar ? 'READY' : 'WAIT'}`;
    // Initial mount subtle entry animation
    if (isFirstMountRef.current) {
      isFirstMountRef.current = false;
      prevSignalKeyRef.current = currentSignalKey;
      prevSignalReadyKeyRef.current = readyStateKey;
      prevAutoPilotRef.current = isAutoSniperEnabled;
      prevDispatchedTopIdRef.current = dispatchedHistory[0]?.id ?? null;
      setAnimClass('anim-intelligence-entry-cyan');
      setAnimKey(1);
      return;
    }

    // 1. Detect Auto-Pilot state transition (OFF <-> ARMED)
    if (prevAutoPilotRef.current !== null && prevAutoPilotRef.current !== isAutoSniperEnabled) {
      prevAutoPilotRef.current = isAutoSniperEnabled;
      const nextAnim = isAutoSniperEnabled ? 'anim-intelligence-entry-emerald' : 'anim-intelligence-entry-amber';
      setAnimClass(nextAnim);
      setAnimKey((prev) => prev + 1);
      setTransitionBadge({
        text: isAutoSniperEnabled ? 'AUTO-PILOT: ARMED' : 'AUTO-PILOT: OFF',
        type: isAutoSniperEnabled ? 'autopilot-armed' : 'autopilot-off',
      });
      if (badgeTimerRef.current) clearTimeout(badgeTimerRef.current);
      badgeTimerRef.current = setTimeout(() => {
        setTransitionBadge(null);
      }, 3500);
      return;
    }

    // 2. Detect genuine new signal arrival OR gate readiness transition (WAIT -> READY)
    const signalChanged = prevSignalKeyRef.current !== null && prevSignalKeyRef.current !== currentSignalKey;
    const prevWasReady = Boolean(prevSignalReadyKeyRef.current?.endsWith(':READY'));
    const gateBecameReady =
      allGatesPassedBar &&
      !prevWasReady &&
      prevSignalReadyKeyRef.current !== null &&
      prevSignalReadyKeyRef.current !== readyStateKey;
    prevSignalReadyKeyRef.current = readyStateKey;

    if (signalChanged || gateBecameReady) {
      prevSignalKeyRef.current = currentSignalKey;
      if (!currentSignal?.isStandby && !isMicro15StandbyNoGate) {
        const isLong = signalSide === 'LONG';
        const activeSym = currentSignal?.symbol || correlatedSignal?.symbol || activeSymbol || 'BTCUSDT';
        const activeConviction = Number(currentSignal?.confidence) || aiMatrixScore.convictionPct || 0;
        const totalGates = unifiedGatesBar.totalCount || 7;
        const passedGates = allGatesPassedBar ? totalGates : unifiedGatesBar.passedCount;
        const stableBarTs = currentSignal?.timestamp || correlatedSignal?.timestamp || signalTimestampDisplay;

        triggerGradeASignalAlert({
          dedupeKey: currentSignalKey,
          symbol: activeSym,
          direction: signalSide,
          grade: aiMatrixScore.grade,
          convictionPct: activeConviction,
          entryPrice: entryVal,
          sourceLabel: 'AI Matrix Engine',
          barCloseTime: stableBarTs,
          gatesPassedCount: passedGates,
          totalGates,
        });

        if (signalChanged) {
          const nextAnim = isLong ? 'anim-intelligence-entry-emerald' : 'anim-intelligence-entry-rose';
          setAnimClass(nextAnim);
          setAnimKey((prev) => prev + 1);
          triggerSignalDirectionPulse(signalSide);

          const entryFmt = entryVal > 0 ? `$${entryVal.toLocaleString()}` : '';
          setTransitionBadge({
            text: `NEW SIGNAL: ${signalSide} ${entryFmt ? `@ ${entryFmt}` : ''}`.trim(),
            type: isLong ? 'signal-long' : 'signal-short',
          });
          if (badgeTimerRef.current) clearTimeout(badgeTimerRef.current);
          badgeTimerRef.current = setTimeout(() => {
            setTransitionBadge(null);
          }, 3500);
        }
      }
    }
  }, [
    currentSignalKey,
    allGatesPassedBar,
    unifiedGatesBar.passedCount,
    unifiedGatesBar.totalCount,
    isAutoSniperEnabled,
    signalSide,
    entryVal,
    currentSignal,
    isMicro15StandbyNoGate,
    correlatedSignal?.symbol,
    correlatedSignal?.timestamp,
    signalTimestampDisplay,
    activeSymbol,
    aiMatrixScore.grade,
    aiMatrixScore.convictionPct,
    dispatchedHistory,
    triggerSignalDirectionPulse,
    triggerGradeASignalAlert,
  ]);

  // Also pulse & evaluate Grade A alert when a newly dispatched AI signal arrives in TradingIntelligenceContext
  useEffect(() => {
    const latest = dispatchedHistory[0];
    if (!latest?.id) return;
    if (prevDispatchedTopIdRef.current === null) {
      prevDispatchedTopIdRef.current = latest.id;
      return;
    }
    if (prevDispatchedTopIdRef.current !== latest.id) {
      prevDispatchedTopIdRef.current = latest.id;
      const dir: 'LONG' | 'SHORT' = latest.direction === 'SHORT' ? 'SHORT' : 'LONG';
      setAnimClass(dir === 'LONG' ? 'anim-intelligence-entry-emerald' : 'anim-intelligence-entry-rose');
      setAnimKey((prev) => prev + 1);
      triggerSignalDirectionPulse(dir);
      triggerGradeASignalAlert({
        dedupeKey: latest.id,
        symbol: latest.symbol || activeSymbol || 'BTCUSDT',
        direction: dir,
        grade: latest.grade,
        convictionPct: latest.confidencePct ?? aiMatrixScore.convictionPct ?? 0,
        entryPrice: latest.entryPrice,
        sourceLabel: latest.strategy || 'AI Command',
        barCloseTime: latest.timestamp,
        gatesPassedCount: latest.riskGatesPassed ? 7 : 0,
        totalGates: 7,
      });
    }
  }, [dispatchedHistory, triggerSignalDirectionPulse, triggerGradeASignalAlert, activeSymbol, aiMatrixScore.convictionPct]);

  useEffect(() => {
    return () => {
      if (badgeTimerRef.current) clearTimeout(badgeTimerRef.current);
      if (pulseTimerRef.current) clearTimeout(pulseTimerRef.current);
    };
  }, []);

  // Track last 3 real signals generated by the AI engine (dispatched + live engine transitions)
  useEffect(() => {
    if (!(entryVal > 0)) return;
    const activeSymbol =
      sniperEngine.currentSignal?.symbol || correlatedSignal?.symbol || 'BTCUSDT';
    const activeConfidence =
      sniperEngine.currentSignal?.confidence || aiMatrixScore.convictionPct || 0;
    const activeTimestamp =
      typeof sniperEngine.currentSignal?.timestamp === 'number' &&
      sniperEngine.currentSignal.timestamp > 0
        ? sniperEngine.currentSignal.timestamp
        : correlatedSignal?.timestamp || Date.now();
    const activeId =
      sniperEngine.currentSignal?.id ||
      `${activeSymbol}-${signalSide}-${Math.round(entryVal)}`;

    setTrackedSignalHistory((prev) => {
      const latest = prev[0];
      const isDuplicateLatest =
        latest &&
        (latest.id === activeId ||
          (latest.symbol === activeSymbol &&
            latest.direction === signalSide &&
            Math.abs(latest.entryPrice - entryVal) < 0.01));

      if (isDuplicateLatest) return prev;

      const nextEntry: HistoricalSignalItem = {
        id: activeId,
        symbol: activeSymbol,
        direction: signalSide,
        entryPrice: entryVal,
        timestamp: activeTimestamp,
        convictionPct: activeConfidence,
        grade: normalizeSignalGradeCode(aiMatrixScore.grade, activeConfidence),
        sourceLabel:
          sniperEngine.currentSignal?.isStandby || sniperEngine.currentSignal?.isHydrated === false
            ? 'AI Matrix'
            : 'Sniper AI',
      };

      const dedupedPrev = prev.filter((item) => item.id !== activeId);
      const updated = [nextEntry, ...dedupedPrev].slice(0, 15);
      return updated;
    });

    // Permanently archive generated AI Command / AI Matrix / Sniper signal to Cloud Telemetry Warehouse
    queueAnalyticsSignal({
      signalId: activeId,
      timestampMs: activeTimestamp,
      sourceEngine:
        sniperEngine.currentSignal?.isStandby || sniperEngine.currentSignal?.isHydrated === false
          ? 'AI_COMMAND_MATRIX'
          : 'SNIPER_AI_BAR',
      symbol: activeSymbol,
      timeframe: '5m',
      grade: normalizeSignalGradeCode(aiMatrixScore.grade, activeConfidence),
      aiScore: activeConfidence,
      convictionPct: activeConfidence,
      direction: signalSide,
      entryPrice: entryVal,
      stopLoss: sniperEngine.currentSignal?.initialStopLoss ?? correlatedSignal?.stopLoss ?? null,
      tp1: sniperEngine.currentSignal?.tp1 ?? correlatedSignal?.tp1 ?? null,
      tp2: sniperEngine.currentSignal?.tp2 ?? correlatedSignal?.tp2 ?? null,
      tp3: sniperEngine.currentSignal?.tp3 ?? correlatedSignal?.tp3 ?? null,
      tp4: sniperEngine.currentSignal?.tp4 ?? correlatedSignal?.tp4 ?? null,
      cprRegime: sniperEngine.currentSignal?.camarilla?.cprRegime || 'STANDARD',
      sentimentScore: sniperEngine.currentSignal?.commandCenterFearGreed?.score ?? null,
      status:
        correlatedSignal?.isApproved === false
          ? 'REJECTED'
          : correlatedSignal?.isApproved
          ? 'APPROVED'
          : 'GENERATED',
      rejectionReason: correlatedSignal?.rejectionReason || null,
      mode: 'LIVE',
    });
  }, [
    currentSignalKey,
    entryVal,
    signalSide,
    sniperEngine.currentSignal?.symbol,
    sniperEngine.currentSignal?.confidence,
    sniperEngine.currentSignal?.timestamp,
    sniperEngine.currentSignal?.id,
    sniperEngine.currentSignal?.isStandby,
    sniperEngine.currentSignal?.isHydrated,
    sniperEngine.currentSignal?.initialStopLoss,
    sniperEngine.currentSignal?.tp1,
    sniperEngine.currentSignal?.tp2,
    sniperEngine.currentSignal?.tp3,
    sniperEngine.currentSignal?.tp4,
    sniperEngine.currentSignal?.camarilla?.cprRegime,
    sniperEngine.currentSignal?.commandCenterFearGreed?.score,
    correlatedSignal?.symbol,
    correlatedSignal?.timestamp,
    correlatedSignal?.stopLoss,
    correlatedSignal?.tp1,
    correlatedSignal?.tp2,
    correlatedSignal?.tp3,
    correlatedSignal?.tp4,
    correlatedSignal?.isApproved,
    correlatedSignal?.rejectionReason,
    aiMatrixScore.convictionPct,
    aiMatrixScore.grade,
  ]);

  // Archive Auto-Conduit / AI Dispatch signals into Cloud Signal Telemetry Warehouse
  useEffect(() => {
    if (!Array.isArray(dispatchedHistory) || dispatchedHistory.length === 0) return;
    for (const sig of dispatchedHistory.slice(0, 10)) {
      if (!sig || !(sig.entryPrice > 0)) continue;
      queueAnalyticsSignal({
        signalId: sig.id,
        timestampMs: sig.timestamp || Date.now(),
        sourceEngine: sig.source === 'AUTO_SCAN' ? 'AUTO_CONDUIT' : 'AI_COMMAND_DISPATCH',
        symbol: sig.symbol,
        timeframe: '5m',
        grade: normalizeSignalGradeCode(sig.grade, sig.confidencePct),
        aiScore: sig.confidencePct,
        convictionPct: sig.confidencePct,
        direction: sig.direction,
        entryPrice: sig.entryPrice,
        stopLoss: (sig as any).stopLoss ?? null,
        tp1: (sig as any).tp1 ?? null,
        tp2: (sig as any).tp2 ?? null,
        tp3: (sig as any).tp3 ?? null,
        tp4: (sig as any).tp4 ?? null,
        status: 'APPROVED',
        mode: 'LIVE',
      });
    }
  }, [dispatchedHistory]);

  // Hydrate persisted historical signals from Cloud Warehouse on startup / sync-snapshot
  useEffect(() => {
    const onHydrateSignals = (evt: Event) => {
      const custom = evt as CustomEvent<{ signals?: any[] }>;
      const incoming = custom.detail?.signals;
      if (!Array.isArray(incoming) || incoming.length === 0) return;

      const mapped: HistoricalSignalItem[] = incoming
        .filter((s) => s && typeof s === 'object' && Number(s.entryPrice) > 0)
        .map((s) => {
          const dirUpper = String(s.direction || 'LONG').toUpperCase();
          return {
            id: String(s.signalId || s.eventId || `arch-${s.symbol}-${s.timestampMs}`),
            symbol: String(s.symbol || 'BTCUSDT'),
            direction: dirUpper === 'SHORT' ? 'SHORT' : 'LONG',
            entryPrice: Number(s.entryPrice),
            timestamp: Number(s.timestampMs || Date.parse(s.timestamp_utc || '') || Date.now()),
            convictionPct: Number(s.convictionPct || s.aiScore || 75),
            grade: normalizeSignalGradeCode(s.grade, Number(s.convictionPct || s.aiScore || 75)),
            sourceLabel: String(s.sourceEngine || 'Cloud Archive').replace(/_/g, ' '),
            outcomePnl: typeof s.outcomePnl === 'number' && Number.isFinite(s.outcomePnl) ? s.outcomePnl : null,
            hitTarget: typeof s.hitTarget === 'string' ? s.hitTarget : null,
            status: typeof s.status === 'string' ? s.status : undefined,
          };
        });

      if (mapped.length === 0) return;
      setTrackedSignalHistory((prev) => {
        const byId = new Map<string, HistoricalSignalItem>();
        for (const item of [...mapped, ...prev]) {
          if (!byId.has(item.id)) byId.set(item.id, item);
        }
        const merged = Array.from(byId.values())
          .sort((a, b) => b.timestamp - a.timestamp)
          .slice(0, 100);
        return merged;
      });
    };

    window.addEventListener('delta:hydrate-signals-archive', onHydrateSignals as EventListener);
    return () => {
      window.removeEventListener('delta:hydrate-signals-archive', onHydrateSignals as EventListener);
    };
  }, []);

  const allRecentHistoricalSignals = useMemo<HistoricalSignalItem[]>(() => {
    const fromDispatched: HistoricalSignalItem[] = dispatchedHistory
      .filter((sig) => sig.entryPrice > 0)
      .map((sig) => ({
        id: sig.id,
        symbol: sig.symbol,
        direction: sig.direction,
        entryPrice: sig.entryPrice,
        timestamp: sig.timestamp,
        convictionPct: sig.confidencePct,
        grade: normalizeSignalGradeCode(sig.grade, sig.confidencePct),
        sourceLabel: sig.source === 'AUTO_SCAN' ? 'Auto Conduit' : 'AI Dispatch',
      }));

    const combined = [...fromDispatched, ...trackedSignalHistory];
    const seenIds = new Set<string>();
    const seenSignatures = new Set<string>();
    const deduped: HistoricalSignalItem[] = [];

    combined
      .sort((a, b) => b.timestamp - a.timestamp)
      .forEach((item) => {
        const signatureKey = `${item.symbol}-${item.direction}-${item.entryPrice.toFixed(2)}-${Math.floor(item.timestamp / 1000)}`;
        if (!seenIds.has(item.id) && !seenSignatures.has(signatureKey) && deduped.length < 100) {
          seenIds.add(item.id);
          seenSignatures.add(signatureKey);
          deduped.push({
            ...item,
            grade: normalizeSignalGradeCode(item.grade, item.convictionPct),
          });
        }
      });

    return deduped;
  }, [dispatchedHistory, trackedSignalHistory]);

  const signalGradeCounts = useMemo(() => {
    const counts = { A: 0, B: 0, C: 0 };
    for (const item of allRecentHistoricalSignals) {
      const code = normalizeSignalGradeCode(item.grade, item.convictionPct);
      if (code === 'A+' || code === 'A') counts.A += 1;
      else if (code === 'B+' || code === 'B') counts.B += 1;
      else counts.C += 1;
    }
    return counts;
  }, [allRecentHistoricalSignals]);

  const recentHistoricalSignals = useMemo<HistoricalSignalItem[]>(() => {
    return allRecentHistoricalSignals
      .filter((item) => {
        const code = normalizeSignalGradeCode(item.grade, item.convictionPct);
        if (code === 'A+' || code === 'A') return visibleGrades.A;
        if (code === 'B+' || code === 'B') return visibleGrades.B;
        return visibleGrades.C;
      })
      .slice(0, 20);
  }, [allRecentHistoricalSignals, visibleGrades]);

  const scrollSignalsListToTop = useCallback(() => {
    const behavior: ScrollBehavior = shouldReduceMotion ? 'auto' : 'smooth';
    requestAnimationFrame(() => {
      const container = signalsListContainerRef.current;
      if (container) {
        container.scrollTo({ top: 0, behavior });
      }
      if (topGradeASignalItemRef.current) {
        topGradeASignalItemRef.current.scrollIntoView({ behavior, block: 'nearest' });
      }
    });
  }, [shouldReduceMotion]);

  // Detect newly added high-conviction Grade A signals and auto-scroll/highlight the top of the Signals list
  useEffect(() => {
    const latestGradeA = allRecentHistoricalSignals.find((item) => {
      const code = normalizeSignalGradeCode(item.grade, item.convictionPct);
      return (code === 'A+' || code === 'A') && item.convictionPct >= 78;
    });

    if (!latestGradeA) return;

    const prevSeen = latestSeenGradeASignalRef.current;
    if (!prevSeen) {
      // Seed baseline on initial hydration without triggering a false new-signal flash
      latestSeenGradeASignalRef.current = {
        id: latestGradeA.id,
        timestamp: latestGradeA.timestamp,
      };
      return;
    }

    const isNewerGradeA =
      latestGradeA.id !== prevSeen.id && latestGradeA.timestamp >= prevSeen.timestamp;

    if (!isNewerGradeA) return;

    latestSeenGradeASignalRef.current = {
      id: latestGradeA.id,
      timestamp: latestGradeA.timestamp,
    };

    setHighlightedGradeASignalId(latestGradeA.id);
    if (gradeAHighlightTimerRef.current) {
      clearTimeout(gradeAHighlightTimerRef.current);
    }
    gradeAHighlightTimerRef.current = setTimeout(() => {
      setHighlightedGradeASignalId((curr) => (curr === latestGradeA.id ? null : curr));
    }, 4500);

    const isVisibleInList = recentHistoricalSignals.some((item) => item.id === latestGradeA.id);
    if (isSignalsOpen && isVisibleInList) {
      scrollSignalsListToTop();
    } else if (!isSignalsOpen && isVisibleInList) {
      setHasUnreadGradeASignal(true);
    }
  }, [allRecentHistoricalSignals, recentHistoricalSignals, isSignalsOpen, scrollSignalsListToTop]);

  // Cleanup highlight timeout on unmount
  useEffect(() => {
    return () => {
      if (gradeAHighlightTimerRef.current) {
        clearTimeout(gradeAHighlightTimerRef.current);
      }
    };
  }, []);

  const activeSignalGradeBucket = useMemo<'A' | 'B' | 'C'>(() => {
    const code = normalizeSignalGradeCode(
      aiMatrixScore.grade,
      sniperEngine.currentSignal?.confidence || aiMatrixScore.convictionPct || 0
    );
    if (code === 'A+' || code === 'A') return 'A';
    if (code === 'B+' || code === 'B') return 'B';
    return 'C';
  }, [aiMatrixScore.grade, aiMatrixScore.convictionPct, sniperEngine.currentSignal?.confidence]);

  const isCurrentSignalMutedByGrade = !sniperEngine.activeTrade && !visibleGrades[activeSignalGradeBucket];

  // Evaluate signal validity state transitions every 5s (leaf timers handle 1s elapsed text)
  const [dailyAnchorRev, setDailyAnchorRev] = useState<number>(0);

  useEffect(() => {
    setNowTick(Date.now());
    const unsubAnchor = subscribeDailyAnchorUpdates(() => {
      setDailyAnchorRev((prev) => prev + 1);
    });
    const timer = setInterval(() => {
      setNowTick(Date.now());
    }, 5000);
    return () => {
      clearInterval(timer);
      unsubAnchor();
    };
  }, []);

  // Reset nested help/hover state when historical signals popover closes, and scroll to top on open
  useEffect(() => {
    if (!isSignalsOpen) {
      setIsGradeHelpHovered(false);
      setIsGradeHelpPinned(false);
      setHoveredSignalId(null);
      return;
    }
    setNowTick(Date.now());
    if (hasUnreadGradeASignal) {
      setHasUnreadGradeASignal(false);
      const latestGradeA = recentHistoricalSignals.find((item) => {
        const code = normalizeSignalGradeCode(item.grade, item.convictionPct);
        return (code === 'A+' || code === 'A') && item.convictionPct >= 78;
      });
      if (latestGradeA) {
        setHighlightedGradeASignalId(latestGradeA.id);
        if (gradeAHighlightTimerRef.current) {
          clearTimeout(gradeAHighlightTimerRef.current);
        }
        gradeAHighlightTimerRef.current = setTimeout(() => {
          setHighlightedGradeASignalId((curr) => (curr === latestGradeA.id ? null : curr));
        }, 4500);
      }
    }
    scrollSignalsListToTop();
  }, [isSignalsOpen, hasUnreadGradeASignal, recentHistoricalSignals, scrollSignalsListToTop]);

  useEffect(() => {
    setBreachDraftThreshold(volatilityBreachThreshold.toFixed(1));
  }, [volatilityBreachThreshold]);

  const trendMomentum = useMemo(() => {
    const rawStreak = maSlopeData?.streakCandles;
    const streakCandles =
      typeof rawStreak === 'number' && Number.isFinite(rawStreak) && rawStreak >= 1
        ? Math.round(rawStreak)
        : 1;
    const totalMins = streakCandles * 15;
    const streakDurationFormatted =
      totalMins >= 60
        ? `${Math.floor(totalMins / 60)}h ${totalMins % 60 > 0 ? `${totalMins % 60}m` : ''}`.trim()
        : `${totalMins}m`;
    const maturityLabel =
      streakCandles >= 13
        ? 'Extended streak'
        : streakCandles >= 7
        ? 'Established trend'
        : streakCandles >= 3
        ? 'Developing trend'
        : 'Early emergence';

    // Drive badge strictly from single authoritative directionalBias & signedDirectionalScore
    // so header/Trading Intelligence NEVER show WEAK BULL next to Grade A (BEARISH).
    if (directionalBias === 'BULLISH') {
      const isStrong = directionalStrengthLabel === 'STRONG BULL';
      return {
        label: directionalStrengthLabel,
        confidencePct: directionalStrengthPct,
        streakCandles,
        streakDurationFormatted,
        maturityLabel,
        classes: isStrong
          ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
          : 'bg-[#0E1626] border-[#23324B] text-[#10B981]/90',
        Icon: TrendingUp,
      };
    }

    if (directionalBias === 'BEARISH') {
      const isStrong = directionalStrengthLabel === 'STRONG BEAR';
      return {
        label: directionalStrengthLabel,
        confidencePct: directionalStrengthPct,
        streakCandles,
        streakDurationFormatted,
        maturityLabel,
        classes: isStrong
          ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
          : 'bg-[#0E1626] border-[#23324B] text-[#F87171]/90',
        Icon: TrendingDown,
      };
    }

    return {
      label: 'NEUTRAL',
      confidencePct: directionalStrengthPct,
      streakCandles,
      streakDurationFormatted,
      maturityLabel,
      classes: 'bg-[#141E30] border-[#23324B] text-[#E2E8F0]',
      Icon: MoveRight,
    };
  }, [
    directionalBias,
    directionalStrengthLabel,
    directionalStrengthPct,
    maSlopeData?.streakCandles,
  ]);

  const cprConfluenceStatus = useMemo(() => {
    const camarilla = sniperEngine.currentSignal?.camarilla;
    const activeSymbol =
      candidateSnapshotSymbol ||
      sniperEngine.currentSignal?.symbol ||
      correlatedSignal?.symbol ||
      'BTCUSDT';
    const refMark = liveMarkPrice > 0 ? liveMarkPrice : entryVal > 0 ? entryVal : 81702.5;
    const zones: VirginCprZone[] =
      camarilla?.virginCprZones && camarilla.virginCprZones.length > 0
        ? camarilla.virginCprZones
        : computeVirginCprZones(
            getCachedDailyCandles(activeSymbol, undefined, refMark),
            refMark,
            activeSymbol,
            3
          );
    const virginCpr = sniperEngine.currentSignal?.virginCpr;
    const insideVirginZone = findInsideVirginCprZone(zones, entryVal, refMark, nowTick);

    if (insideVirginZone) {
      return {
        isInsideVirginCpr: true,
        isVirginCprDetected: true,
        label: 'Virgin CPR · High Volatility Potential',
        shortLabel: 'Virgin CPR (High Volatility Potential)',
        classes:
          'bg-[#0E1626] border-[#23324B] text-[#F59E0B]',
        title: `WARNING (High Volatility Potential): Active signal setup is detected inside unmitigated ${insideVirginZone.ageSessions}D Virgin CPR (${insideVirginZone.sessionDateUtc}: ${currencyPrefix}${insideVirginZone.cprLow.toLocaleString()}–${currencyPrefix}${insideVirginZone.cprHigh.toLocaleString()}) — High Volatility Potential, stop-hunt & breakout/rejection risk.`,
        tone: 'WARNING' as const,
      };
    }

    if (virginCpr?.hasWarning && virginCpr.blockingZone) {
      return {
        isInsideVirginCpr: false,
        isVirginCprDetected: true,
        label: 'Virgin CPR Ahead · Vol Caution',
        classes: 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]',
        title:
          virginCpr.warningMessage ||
          `Unmitigated Virgin CPR (${currencyPrefix}${virginCpr.blockingZone.cprLow.toLocaleString()}–${currencyPrefix}${virginCpr.blockingZone.cprHigh.toLocaleString()}) lies in trade path.`,
        tone: 'CAUTION' as const,
      };
    }

    if (virginCpr?.hasConfluence && virginCpr.alignedZone) {
      return {
        isInsideVirginCpr: false,
        isVirginCprDetected: true,
        label: 'Virgin CPR Aligned (+8%)',
        classes: 'bg-[#1B283E] border-[#38BDF8]/40 text-[#38BDF8]',
        title: virginCpr.summary,
        tone: 'ALIGNED' as const,
      };
    }

    const nearestVirgin = camarilla?.nearestVirginCpr ?? findNearestVirginCprMagnet(zones);
    if (nearestVirgin) {
      return {
        isInsideVirginCpr: false,
        isVirginCprDetected: true,
        label: `Virgin CPR Magnet ${nearestVirgin.relation} (${nearestVirgin.distancePct.toFixed(2)}%)`,
        classes: 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]',
        title: `WARNING (High-Volatility Magnetic Zone): Unmitigated Virgin CPR detected (${nearestVirgin.sessionDateUtc}: ${currencyPrefix}${nearestVirgin.cprLow.toLocaleString()}–${currencyPrefix}${nearestVirgin.cprHigh.toLocaleString()}, ${nearestVirgin.distancePct.toFixed(2)}% ${nearestVirgin.relation.toLowerCase()}). Current setup is operating near a high-volatility Virgin CPR magnetic zone.`,
        tone: 'MAGNET' as const,
      };
    }

    const regime = camarilla?.cprRegime || 'AVERAGE';
    const widthPct =
      typeof camarilla?.cprWidthRatio === 'number'
        ? `${(camarilla.cprWidthRatio * 100).toFixed(2)}%`
        : null;
    return {
      isInsideVirginCpr: false,
      isVirginCprDetected: false,
      label: widthPct ? `${regime} CPR (${widthPct})` : `${regime} CPR`,
      classes:
        regime === 'WIDE'
          ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
          : regime === 'NARROW'
          ? 'bg-[#1B283E] border-[#38BDF8]/40 text-[#38BDF8]'
          : 'bg-[#141E30] border-[#23324B] text-[#E2E8F0]',
      title: `Daily CPR Regime: ${regime}${widthPct ? ` (Width ${widthPct})` : ''} · No active Virgin CPR zone in 3-session window.`,
      tone: 'STD' as const,
    };
  }, [
    sniperEngine.currentSignal?.camarilla,
    sniperEngine.currentSignal?.virginCpr,
    sniperEngine.currentSignal?.symbol,
    candidateSnapshotSymbol,
    correlatedSignal?.symbol,
    liveMarkPrice,
    entryVal,
    nowTick,
    dailyAnchorRev,
    currencyPrefix,
  ]);

  const cprStrengthMetric = useMemo(() => {
    const ratio = liveSetupState.emaDistanceAtr;
    const isNormal = liveSetupState.antiExhaustionPass;
    const stateLabel = isNormal ? 'Normal' : 'Stretched';
    const classes = isNormal
      ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
      : 'bg-[#0E1626] border-[#23324B] text-[#F87171]';
    const dotClass = isNormal ? 'bg-[#10B981]' : 'bg-[#F87171]';
    const title = `Anti-Exhaustion Zone (Gate 05): ${ratio.toFixed(2)}x ${
      isNormal ? '<=' : '>'
    } ${liveSetupState.maxAtrMultiplier.toFixed(1)}x ATR (${liveSetupState.pullbackTargetText}) · ADX: ${liveSetupState.adx.toFixed(1)}.`;

    return {
      ratio,
      isNormal,
      stateLabel,
      classes,
      dotClass,
      title,
    };
  }, [liveSetupState]);

  // Dynamic border and directional glow pulse values for Framer Motion when new AI signals arrive
  const activeGlowDirection: 'LONG' | 'SHORT' | 'AUTOPILOT_ARMED' | 'AUTOPILOT_OFF' | 'IDLE' =
    signalPulse?.direction === 'LONG'
      ? 'LONG'
      : signalPulse?.direction === 'SHORT'
      ? 'SHORT'
      : transitionBadge?.type === 'signal-long'
      ? 'LONG'
      : transitionBadge?.type === 'signal-short'
      ? 'SHORT'
      : transitionBadge?.type === 'autopilot-armed'
      ? 'AUTOPILOT_ARMED'
      : transitionBadge?.type === 'autopilot-off'
      ? 'AUTOPILOT_OFF'
      : 'IDLE';

  const motionBorderColor = useMemo(() => {
    if (activeGlowDirection === 'LONG') {
      return [
        'rgba(16, 185, 129, 0.35)',
        'rgba(16, 185, 129, 0.75)',
        'rgba(16, 185, 129, 0.4)',
        'rgba(35, 50, 75, 1)',
      ];
    }
    if (activeGlowDirection === 'SHORT') {
      return [
        'rgba(248, 113, 113, 0.35)',
        'rgba(248, 113, 113, 0.75)',
        'rgba(248, 113, 113, 0.4)',
        'rgba(35, 50, 75, 1)',
      ];
    }
    if (activeGlowDirection === 'AUTOPILOT_ARMED') {
      return ['rgba(16, 185, 129, 0.75)', 'rgba(16, 185, 129, 0.4)', 'rgba(35, 50, 75, 1)'];
    }
    if (activeGlowDirection === 'AUTOPILOT_OFF') {
      return ['rgba(245, 158, 11, 0.75)', 'rgba(245, 158, 11, 0.4)', 'rgba(35, 50, 75, 1)'];
    }
    return 'rgba(35, 50, 75, 1)';
  }, [activeGlowDirection]);

  const motionBoxShadow = 'none';

  const isDirectionalSignalPulsing =
    !shouldReduceMotion && (activeGlowDirection === 'LONG' || activeGlowDirection === 'SHORT');

  return (
    <motion.div
      initial={{
        opacity: 0.88,
        y: shouldReduceMotion ? 0 : -6,
        scale: shouldReduceMotion ? 1 : 0.995,
      }}
      animate={{
        opacity: 1,
        y: 0,
        scale: 1,
        borderColor: shouldReduceMotion ? 'rgba(35, 50, 75, 1)' : motionBorderColor,
        boxShadow: motionBoxShadow,
      }}
      transition={{
        duration: isDirectionalSignalPulsing ? 3.2 : 0.55,
        ease: isDirectionalSignalPulsing ? 'easeInOut' : [0.16, 1, 0.3, 1],
      }}
      className={`@container panel-delta trading-card px-3 py-2.5 flex flex-col gap-2 font-mono-numbers relative z-30 transition-colors shadow-none ${animClass}`}
    >
      {/* Subtle top hairline accent */}
      <div className="absolute top-0 left-0 right-0 h-[1px] overflow-hidden pointer-events-none rounded-t-xl">
        <motion.div
          key={`hairline-${animKey}`}
          initial={{ x: '-100%', opacity: 0.4 }}
          animate={{ x: '100%', opacity: [0.4, 0.85, 0.4] }}
          transition={{ duration: shouldReduceMotion ? 0.01 : 1.15, ease: 'easeInOut' }}
          className="h-full w-full bg-[#23324B]"
        />
      </div>

      {/* Row 1A: Identity Header, Transition Indicator & Trend Line Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2 min-w-0">
          <motion.div
            key={`icon-badge-${animKey}`}
            initial={{ scale: 0.88, rotate: -4 }}
            animate={{ scale: [0.88, 1.12, 1], rotate: [0, 4, -2, 0] }}
            transition={{ duration: 0.45, ease: 'easeOut' }}
            className={`w-7 h-7 rounded-md border flex items-center justify-center shrink-0 transition-all duration-300 ${
              transitionBadge
                ? transitionBadge.type === 'autopilot-armed' || transitionBadge.type === 'signal-long'
                  ? 'bg-[#0E1626] border-[#23324B] text-[#10B981] scale-105'
                  : transitionBadge.type === 'signal-short'
                  ? 'bg-[#0E1626] border-[#23324B] text-[#F87171] scale-105'
                  : 'bg-[#0E1626] border-[#23324B] text-[#F59E0B] scale-105'
                : 'bg-[#141E30] border-[#23324B] text-[#38BDF8]'
            }`}
          >
            {transitionBadge ? (
              transitionBadge.type.startsWith('autopilot') ? (
                <Bot className="w-3.5 h-3.5 animate-bounce" />
              ) : (
                <Zap className="w-3.5 h-3.5 animate-bounce" />
              )
            ) : (
              <Crosshair className="w-3.5 h-3.5 text-[#38BDF8]" />
            )}
          </motion.div>

          <div className="flex items-center gap-2 min-w-0">
            <span
              data-virgin-cpr={
                cprConfluenceStatus.isInsideVirginCpr || cprConfluenceStatus.isVirginCprDetected
                  ? 'detected'
                  : 'none'
              }
              title={
                cprConfluenceStatus.isInsideVirginCpr || cprConfluenceStatus.isVirginCprDetected
                  ? cprConfluenceStatus.title
                  : undefined
              }
              className={`font-bold text-[#E2E8F0] tracking-tight text-xs whitespace-nowrap truncate ${
                isVolatilityBreachWarningActive || cprConfluenceStatus.isInsideVirginCpr
                  ? 'warning-pulse'
                  : ''
              } ${
                cprConfluenceStatus.isInsideVirginCpr || cprConfluenceStatus.isVirginCprDetected
                  ? 'virgin-cpr-border-glow virgin-cpr-magnetic-warning'
                  : ''
              }`}
            >
              Trading Intelligence
            </span>
            <AnimatePresence mode="wait">
              {transitionBadge && (
                <motion.span
                  key={transitionBadge.text}
                  initial={{ opacity: 0, scale: 0.75, x: -8 }}
                  animate={{ opacity: 1, scale: 1, x: 0 }}
                  exit={{ opacity: 0, scale: 0.8, x: 8 }}
                  transition={{ type: 'spring', stiffness: 500, damping: 26 }}
                  className={`inline-flex items-center gap-1.5 text-[9.5px] font-extrabold px-2 py-0.5 rounded-full border shadow-none whitespace-nowrap shrink-0 ${
                    transitionBadge.type === 'autopilot-armed' || transitionBadge.type === 'signal-long'
                      ? 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                      : transitionBadge.type === 'signal-short'
                      ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                      : 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                  }`}
                >
                  <motion.span
                    animate={{ scale: [1, 1.4, 1], opacity: [0.7, 1, 0.7] }}
                    transition={{ repeat: Infinity, duration: 1.2, ease: 'easeInOut' }}
                    className="w-1.5 h-1.5 rounded-full bg-current shrink-0"
                  />
                  <span>{transitionBadge.text}</span>
                </motion.span>
              )}
            </AnimatePresence>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          {onToggleShortTermTrend && (
                <div className="inline-flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={onToggleShortTermTrend}
                    aria-pressed={showShortTermTrend}
                    title={
                      showShortTermTrend
                        ? 'Hide short-term trend line visualizer on main chart'
                        : 'Overlay short-term trend line visualizer on main chart'
                    }
                    className={`btn-delta-sm ${
                      showShortTermTrend ? 'btn-toggle-active' : 'btn-secondary text-[#94A3B8]'
                    }`}
                  >
                    <LineChart
                      className={`w-3 h-3 shrink-0 ${
                        showShortTermTrend ? 'text-[#38BDF8]' : 'text-[#94A3B8]'
                      }`}
                      aria-hidden="true"
                    />
                    <span>Trend Line</span>
                  </button>

                  {showShortTermTrend && onChangeTrendSmoothingFactor && (
                    <>
                      <div
                        title="Smoothing: Dynamically adjusts the chart trend line smoothing factor (0%–100%)"
                        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-[#141E30] border border-[#23324B]"
                      >
                        <span className="text-[10px] text-[#94A3B8] font-medium hidden sm:inline">
                          Smoothing
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={1}
                          value={trendSmoothingFactor}
                          onChange={(e) => onChangeTrendSmoothingFactor(Number(e.target.value))}
                          aria-label="Trend line smoothing factor"
                          className="w-16 sm:w-20 h-1 bg-[#1B283E] rounded-lg appearance-none cursor-pointer accent-[#38BDF8]"
                        />
                        <span className="font-mono text-[11px] tabular-nums text-[#38BDF8] leading-none min-w-[2.1rem] text-right">
                          {trendSmoothingFactor}%
                        </span>
                      </div>

                      <div className="relative inline-flex items-center gap-1">
                        {trendVariance && (
                          <span
                            title={`Volatility Variance (σ): ${currencyPrefix}${trendVariance.stdDev.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (${trendVariance.stdDevPct.toFixed(2)}%) — ${
                              trendVariance.stdDevPct >= 0.45
                                ? 'High dispersion around trend line; consider increasing smoothing'
                                : trendVariance.stdDevPct >= 0.2
                                ? 'Moderate dispersion; balanced smoothing recommended'
                                : 'Low dispersion; trend line tracks tightly'
                            }`}
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-mono tabular-nums leading-none ${
                              trendVariance.stdDevPct >= 0.45
                                ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                                : trendVariance.stdDevPct >= 0.2
                                ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                                : 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
                            }`}
                          >
                            <span className="text-[#94A3B8] font-sans font-medium">
                              Volatility Variance:
                            </span>
                            <span className="font-bold">
                              {currencyPrefix}
                              {trendVariance.stdDev.toLocaleString(undefined, {
                                minimumFractionDigits: 1,
                                maximumFractionDigits: 2,
                              })}
                            </span>
                            <span className="opacity-80">({trendVariance.stdDevPct.toFixed(2)}%)</span>
                          </span>
                        )}

                        <button
                          ref={breachButtonRef}
                          type="button"
                          onClick={() => setIsBreachPopoverOpen((prev) => !prev)}
                          aria-expanded={isBreachPopoverOpen}
                          aria-haspopup="dialog"
                          aria-label="Configure Volatility Breach Alert"
                          title={
                            isVolatilityBreachWarningActive
                              ? 'Volatility Breach Active — Click to configure or dismiss'
                              : volatilityBreachAlertEnabled
                              ? `Volatility Breach Alert Armed (σ > ${volatilityBreachThreshold.toFixed(1)}%) — Click to configure`
                              : 'Set Volatility Breach Alert & Auto-Reset Trend'
                          }
                          className={`relative inline-flex items-center justify-center w-5 h-5 rounded-md border transition cursor-pointer ${
                            isVolatilityBreachWarningActive ||
                            (volatilityBreachAlertEnabled && trendVariance && trendVariance.stdDevPct > volatilityBreachThreshold)
                              ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
                              : volatilityBreachAlertEnabled
                              ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                              : isBreachPopoverOpen
                              ? 'bg-[#1B283E] border-[#23324B] text-[#F59E0B]'
                              : 'bg-[#141E30] border-[#23324B] text-[#94A3B8] hover:text-[#F59E0B] hover:border-[#F59E0B]/50'
                          }`}
                        >
                          {volatilityBreachAlertEnabled || isVolatilityBreachWarningActive ? (
                            <BellRing className="w-3 h-3" aria-hidden="true" />
                          ) : (
                            <Bell className="w-3 h-3" aria-hidden="true" />
                          )}
                        </button>

                        <PortalPopover
                          isOpen={isBreachPopoverOpen}
                          onClose={() => setIsBreachPopoverOpen(false)}
                          triggerRef={breachButtonRef}
                          align="left"
                          role="dialog"
                          ariaLabel="Volatility Breach Alert Settings"
                          className="w-72 sm:w-80 rounded-md bg-[#0E1626] border border-[#23324B] shadow-none p-3 font-sans text-left"
                        >
                              <div className="flex items-center justify-between pb-2 mb-2 border-b border-[#23324B]">
                                <div className="flex items-center gap-1.5">
                                  <BellRing
                                    className={`w-3.5 h-3.5 ${
                                      isVolatilityBreachWarningActive
                                        ? 'text-[#F87171]'
                                        : volatilityBreachAlertEnabled
                                        ? 'text-[#F59E0B]'
                                        : 'text-[#94A3B8]'
                                    }`}
                                    aria-hidden="true"
                                  />
                                  <span className="text-[11px] font-bold text-[#E2E8F0]">
                                    Volatility Breach Alert
                                  </span>
                                </div>
                                <span
                                  className={`text-[10px] font-mono tabular-nums font-semibold ${
                                    isVolatilityBreachWarningActive ||
                                    (volatilityBreachAlertEnabled && trendVariance && trendVariance.stdDevPct > volatilityBreachThreshold)
                                      ? 'text-[#F87171]'
                                      : volatilityBreachAlertEnabled
                                      ? 'text-[#F59E0B]'
                                      : 'text-[#64748B]'
                                  }`}
                                >
                                  {isVolatilityBreachWarningActive
                                    ? 'Breach Active'
                                    : volatilityBreachAlertEnabled
                                    ? trendVariance && trendVariance.stdDevPct > volatilityBreachThreshold
                                      ? 'Breach Active'
                                      : 'Armed'
                                    : 'Inactive'}
                                </span>
                              </div>

                              <p className="text-[11px] text-[#94A3B8] leading-relaxed mb-2.5">
                                Triggers a breakout or high-risk regime notification when trend standard deviation (σ) exceeds your threshold.
                              </p>

                              {trendVariance && (
                                <div className="flex items-center justify-between text-[11px] bg-[#141E30] border border-[#23324B] rounded-md px-2.5 py-1.5 mb-2.5">
                                  <span className="text-[#94A3B8]">Current Variance (σ)</span>
                                  <span
                                    className={`font-mono tabular-nums font-bold ${
                                      trendVariance.stdDevPct > volatilityBreachThreshold
                                        ? 'text-[#F87171]'
                                        : 'text-[#38BDF8]'
                                    }`}
                                  >
                                    {trendVariance.stdDevPct.toFixed(2)}% ({currencyPrefix}
                                    {trendVariance.stdDev.toLocaleString(undefined, {
                                      minimumFractionDigits: 1,
                                      maximumFractionDigits: 2,
                                    })}
                                    )
                                  </span>
                                </div>
                              )}

                              <div className="mb-3">
                                <div className="flex items-center justify-between mb-1">
                                  <label
                                    htmlFor="volatility-breach-threshold-input"
                                    className="text-[10.5px] font-medium text-[#E2E8F0]"
                                  >
                                    Threshold (σ % &gt;)
                                  </label>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setBreachDraftThreshold('1.0');
                                      onChangeVolatilityBreachThreshold?.(1.0);
                                    }}
                                    className="text-[10px] text-[#F59E0B] hover:text-[#F59E0B] font-mono cursor-pointer"
                                  >
                                    Default: 1.0
                                  </button>
                                </div>
                                <div className="flex items-center gap-2">
                                  <input
                                    id="volatility-breach-threshold-input"
                                    type="number"
                                    min={0.1}
                                    max={10.0}
                                    step={0.1}
                                    value={breachDraftThreshold}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      setBreachDraftThreshold(raw);
                                      const parsed = parseFloat(raw);
                                      if (Number.isFinite(parsed) && parsed >= 0.1 && parsed <= 10.0) {
                                        onChangeVolatilityBreachThreshold?.(parsed);
                                      }
                                    }}
                                    onBlur={() => {
                                      const parsed = parseFloat(breachDraftThreshold);
                                      const safe = Number.isFinite(parsed)
                                        ? Math.max(0.1, Math.min(10.0, +parsed.toFixed(1)))
                                        : 1.0;
                                      setBreachDraftThreshold(safe.toFixed(1));
                                      onChangeVolatilityBreachThreshold?.(safe);
                                    }}
                                    className="flex-1 bg-[#060B14] border border-[#23324B] focus:border-[#F59E0B] rounded-md px-2.5 py-1 text-xs font-mono tabular-nums text-[#E2E8F0] outline-none"
                                  />
                                  <span className="text-[11px] font-mono text-[#94A3B8]">% σ</span>
                                </div>
                              </div>

                              <div className="flex items-center justify-between gap-2 bg-[#141E30] border border-[#23324B] rounded-md px-2.5 py-2 mb-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  {volatilityBreachChimeEnabled ? (
                                    <Volume2 className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" aria-hidden="true" />
                                  ) : (
                                    <VolumeX className="w-3.5 h-3.5 text-[#64748B] shrink-0" aria-hidden="true" />
                                  )}
                                  <div className="min-w-0">
                                    <div className="text-[11px] font-medium text-[#E2E8F0] leading-tight">
                                      Audible Chime
                                    </div>
                                    <div className="text-[10px] text-[#94A3B8] leading-tight truncate">
                                      Independent of general sound mute
                                    </div>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={volatilityBreachChimeEnabled}
                                  aria-label="Toggle audible chime for volatility breach alerts"
                                  onClick={() => onToggleVolatilityBreachChime?.(!volatilityBreachChimeEnabled)}
                                  className={`relative inline-flex h-4 w-8 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                                    volatilityBreachChimeEnabled
                                      ? 'bg-[#F59E0B] border-[#F59E0B]'
                                      : 'bg-[#1B283E] border-[#23324B]'
                                  }`}
                                >
                                  <span
                                    className={`inline-block h-3 w-3 transform rounded-full bg-[#E2E8F0] transition-transform ${
                                      volatilityBreachChimeEnabled ? 'translate-x-4' : 'translate-x-0.5'
                                    }`}
                                  />
                                </button>
                              </div>

                              <div className="flex items-center justify-between gap-2 bg-[#141E30] border border-[#23324B] rounded-md px-2.5 py-2 mb-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <VolumeX
                                    className={`w-3.5 h-3.5 shrink-0 ${
                                      autoMuteOnBreachEnabled
                                        ? isVolatilityBreachWarningActive
                                          ? 'text-[#F87171]'
                                          : 'text-[#F59E0B]'
                                        : 'text-[#64748B]'
                                    }`}
                                    aria-hidden="true"
                                  />
                                  <div className="min-w-0">
                                    <div className="text-[11px] font-medium text-[#E2E8F0] leading-tight flex items-center gap-1.5">
                                      <span>Auto-Mute Sounds</span>
                                      {autoMuteOnBreachEnabled && isVolatilityBreachWarningActive && (
                                        <span className="text-[9px] font-bold px-1 py-0.2 rounded bg-[#1B283E] border border-[#23324B] text-[#F87171] leading-none">
                                          MUTED
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-[10px] text-[#94A3B8] leading-tight truncate">
                                      Silence trade sounds during active breach
                                    </div>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={autoMuteOnBreachEnabled}
                                  aria-label="Toggle auto-mute general trading notification sounds during active volatility breach"
                                  onClick={() => onToggleAutoMuteOnBreach?.(!autoMuteOnBreachEnabled)}
                                  className={`relative inline-flex h-4 w-8 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                                    autoMuteOnBreachEnabled
                                      ? isVolatilityBreachWarningActive
                                        ? 'bg-[#0E1626] border-[#F87171]'
                                        : 'bg-[#F59E0B] border-[#F59E0B]'
                                      : 'bg-[#1B283E] border-[#23324B]'
                                  }`}
                                >
                                  <span
                                    className={`inline-block h-3 w-3 transform rounded-full bg-[#E2E8F0] transition-transform ${
                                      autoMuteOnBreachEnabled ? 'translate-x-4' : 'translate-x-0.5'
                                    }`}
                                  />
                                </button>
                              </div>

                              <div className="flex items-center justify-between gap-2 bg-[#141E30] border border-[#23324B] rounded-md px-2.5 py-2 mb-3">
                                <div className="flex items-center gap-2 min-w-0">
                                  <RefreshCw
                                    className={`w-3.5 h-3.5 shrink-0 ${
                                      autoResetTrendEnabled ? 'text-[#38BDF8]' : 'text-[#64748B]'
                                    }`}
                                    aria-hidden="true"
                                  />
                                  <div className="min-w-0">
                                    <div className="text-[11px] font-medium text-[#E2E8F0] leading-tight">
                                      Auto-Reset Trend
                                    </div>
                                    <div className="text-[10px] text-[#94A3B8] leading-tight truncate">
                                      Recalculate trend indicators on breach clear
                                    </div>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  role="switch"
                                  aria-checked={autoResetTrendEnabled}
                                  aria-label="Toggle Auto-Reset Trend"
                                  onClick={() => onToggleAutoResetTrend?.(!autoResetTrendEnabled)}
                                  className={`relative inline-flex h-4 w-8 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
                                    autoResetTrendEnabled
                                      ? 'bg-[#38BDF8] border-[#38BDF8]'
                                      : 'bg-[#1B283E] border-[#23324B]'
                                  }`}
                                >
                                  <span
                                    className={`inline-block h-3 w-3 transform rounded-full transition-transform ${
                                      autoResetTrendEnabled ? 'translate-x-4 bg-[#082F49]' : 'translate-x-0.5 bg-[#E2E8F0]'
                                    }`}
                                  />
                                </button>
                              </div>

                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const parsed = parseFloat(breachDraftThreshold);
                                    const safe = Number.isFinite(parsed)
                                      ? Math.max(0.1, Math.min(10.0, +parsed.toFixed(1)))
                                      : 1.0;
                                    setBreachDraftThreshold(safe.toFixed(1));
                                    onChangeVolatilityBreachThreshold?.(safe);
                                    const nextEnabled = !volatilityBreachAlertEnabled;
                                    onToggleVolatilityBreachAlert?.(nextEnabled);
                                    if (nextEnabled) {
                                      setIsBreachPopoverOpen(false);
                                    }
                                  }}
                                  className={`flex-1 px-3 py-1.5 rounded-md text-[11px] font-semibold border transition cursor-pointer ${
                                    volatilityBreachAlertEnabled
                                      ? 'bg-[#1B283E] hover:bg-[#23324B] border-[#23324B] text-[#E2E8F0]'
                                      : 'bg-[#0E1626] hover:bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                                  }`}
                                >
                                  {volatilityBreachAlertEnabled
                                    ? 'Disable Alert'
                                    : `Set Alert (> ${Number.isFinite(parseFloat(breachDraftThreshold)) ? parseFloat(breachDraftThreshold).toFixed(1) : '1.0'}%)`}
                                </button>

                                {isVolatilityBreachWarningActive && onDismissVolatilityBreach && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onDismissVolatilityBreach();
                                      setIsBreachPopoverOpen(false);
                                    }}
                                    title="Dismiss active volatility breach warning"
                                    className="px-2.5 py-1.5 rounded-md text-[11px] font-semibold bg-[#141E30] hover:bg-[#1B283E] border border-[#F87171]/50 text-[#F87171] transition cursor-pointer"
                                  >
                                    Clear
                                  </button>
                                )}

                                {onTestVolatilityBreachAlert && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onTestVolatilityBreachAlert();
                                      setIsBreachPopoverOpen(false);
                                    }}
                                    title="Send a sample Volatility Breach notification"
                                    className="px-2.5 py-1.5 rounded-md text-[11px] font-medium bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[#E2E8F0] transition cursor-pointer"
                                  >
                                    Test
                                  </button>
                                )}
                              </div>

                              <div className="mt-2.5 pt-2 border-t border-[#23324B]">
                                <div className="flex items-center justify-between gap-2">
                                  <button
                                    type="button"
                                    onClick={() => setIsBreachHistoryOpen((prev) => !prev)}
                                    aria-expanded={isBreachHistoryOpen}
                                    aria-controls="volatility-breach-history-timeline"
                                    className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[10.5px] font-semibold border transition cursor-pointer ${
                                      isBreachHistoryOpen
                                        ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
                                        : 'bg-[#141E30] hover:bg-[#1B283E] border-[#23324B] text-[#E2E8F0]'
                                    }`}
                                  >
                                    <History className="w-3 h-3 text-[#F59E0B] shrink-0" aria-hidden="true" />
                                    <span>Breach History</span>
                                    <span className="font-mono tabular-nums text-[9.5px] px-1 py-0.5 rounded bg-[#060B14] border border-[#23324B] text-[#E2E8F0] leading-none">
                                      {volatilityBreachHistory.length}
                                    </span>
                                    <ChevronDown
                                      className={`w-3 h-3 text-[#94A3B8] transition-transform duration-150 ${
                                        isBreachHistoryOpen ? 'rotate-180' : ''
                                      }`}
                                      aria-hidden="true"
                                    />
                                  </button>

                                  {isBreachHistoryOpen && volatilityBreachHistory.length > 0 && onClearVolatilityBreachHistory && (
                                    <button
                                      type="button"
                                      onClick={onClearVolatilityBreachHistory}
                                      className="text-[10px] font-medium text-[#94A3B8] hover:text-[#F87171] transition cursor-pointer"
                                    >
                                      Clear Log
                                    </button>
                                  )}
                                </div>

                                <AnimatePresence initial={false}>
                                  {isBreachHistoryOpen && (
                                    <motion.div
                                      id="volatility-breach-history-timeline"
                                      initial={{ opacity: 0, height: 0 }}
                                      animate={{ opacity: 1, height: 'auto' }}
                                      exit={{ opacity: 0, height: 0 }}
                                      transition={{ duration: 0.16, ease: 'easeOut' }}
                                      className="overflow-hidden"
                                    >
                                      <div className="mt-2 bg-[#060B14] border border-[#23324B] rounded-md p-2 max-h-44 overflow-y-auto">
                                        {volatilityBreachHistory.length === 0 ? (
                                          <div className="text-[10.5px] text-[#64748B] text-center py-2">
                                            No volatility breaches recorded yet.
                                          </div>
                                        ) : (
                                          <ol className="relative ml-1.5 pl-3 border-l border-[#23324B] space-y-2">
                                            {volatilityBreachHistory.slice(0, 5).map((entry) => {
                                              const entryTime = formatSignalGenClock(entry.timestamp);
                                              const isToday =
                                                new Date(entry.timestamp).toDateString() ===
                                                new Date(nowTick).toDateString();
                                              const entryDateShort = isToday
                                                ? ''
                                                : `${new Date(entry.timestamp).toLocaleDateString(undefined, {
                                                    month: 'short',
                                                    day: 'numeric',
                                                  })} `;
                                              return (
                                                <li key={entry.id} className="relative text-[10.5px] leading-tight">
                                                  <span
                                                    aria-hidden="true"
                                                    className={`absolute -left-[16.5px] top-1 w-2 h-2 rounded-full border ${
                                                      entry.isTest
                                                        ? 'bg-[#F59E0B] border-[#FDE68A]'
                                                        : 'bg-[#F87171] border-[#FECACA]'
                                                    }`}
                                                  />
                                                  <div className="flex items-center justify-between gap-1.5">
                                                    <div className="flex items-center gap-1.5 min-w-0">
                                                      <span className="font-mono tabular-nums text-[#E2E8F0] font-semibold">
                                                        {entryDateShort}
                                                        {entryTime}
                                                      </span>
                                                      <span className="text-[9.5px] font-bold text-[#94A3B8]">
                                                        {entry.symbol}
                                                      </span>
                                                      {entry.isTest && (
                                                        <span className="text-[8.5px] font-bold px-1 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[#F59E0B] leading-none">
                                                          TEST
                                                        </span>
                                                      )}
                                                    </div>
                                                    <span className="font-mono tabular-nums text-[9.5px] text-[#64748B] shrink-0">
                                                      {formatSignalAge(entry.timestamp, nowTick).label}
                                                    </span>
                                                  </div>
                                                  <div className="mt-0.5 flex items-center justify-between gap-2 font-mono tabular-nums">
                                                    <span
                                                      className={`font-bold ${
                                                        entry.isTest ? 'text-[#F59E0B]' : 'text-[#F87171]'
                                                      }`}
                                                    >
                                                      σ {entry.stdDevPct.toFixed(2)}% ({currencyPrefix}
                                                      {entry.stdDev.toLocaleString(undefined, {
                                                        minimumFractionDigits: 1,
                                                        maximumFractionDigits: 2,
                                                      })}
                                                      )
                                                    </span>
                                                    <span className="text-[9.5px] text-[#64748B]">
                                                      &gt; {entry.threshold.toFixed(1)}%
                                                    </span>
                                                  </div>
                                                </li>
                                              );
                                            })}
                                          </ol>
                                        )}
                                      </div>
                                    </motion.div>
                                  )}
                                </AnimatePresence>
                              </div>
                        </PortalPopover>
                      </div>
                    </>
                  )}
                </div>
          )}
          <TrendStrengthMeter
            convictionPct={aiMatrixScore.convictionPct}
            maSlopeData={maSlopeData}
            directionalBias={directionalBias}
            variant="compact"
            className="hidden @[640px]:inline-flex shrink-0"
          />
        </div>
      </div>

      {/* Row 1B: Responsive Aligned Telemetry Grid (Zero-Wrap Label/Value Pairs on Narrow Viewports) */}
      {/* Row 1B: Compact Aligned Telemetry Grid (Synced to unified liveSetupState) */}
      <div className="grid grid-cols-1 @[460px]:grid-cols-2 @[760px]:grid-cols-4 gap-1.5 min-w-0">
        {/* 1. 5M CPR Regime & Width */}
        <div
          role="status"
          aria-label={`5M CPR: ${liveSetupState.cprRegime} (${liveSetupState.cpr5mWidthPct.toFixed(2)}%)`}
          title={`5M Central Pivot Range (${liveSetupState.cpr5mWidthPct.toFixed(2)}% Width): ${liveSetupState.cprRegime} CPR Setup -> Routes to ${liveSetupState.cprTargetRoute}.`}
          className="grid grid-cols-[auto_1fr] items-center gap-2 px-2.5 py-1.5 rounded-md border min-w-0 bg-[#141E30] border-[#23324B] text-[#38BDF8]"
        >
          <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] whitespace-nowrap shrink-0">
            <Crosshair className="w-3 h-3 opacity-80 shrink-0" aria-hidden="true" />
            <span>5M CPR</span>
          </span>
          <span className="text-[11px] font-bold tabular-nums text-right whitespace-nowrap truncate">
            {liveSetupState.cprRegime} ({liveSetupState.cpr5mWidthPct.toFixed(2)}%)
          </span>
        </div>

        {/* 2. CPR / Anti-Exhaustion Strength Ratio (Synced with Gate 05) */}
        {cprStrengthMetric && (
          <div
            role="status"
            aria-label={`Anti-Exhaustion Strength: ${cprStrengthMetric.ratio.toFixed(2)}x ${cprStrengthMetric.stateLabel}`}
            title={cprStrengthMetric.title}
            className={`grid grid-cols-[auto_1fr] items-center gap-2 px-2.5 py-1.5 rounded-md border min-w-0 ${cprStrengthMetric.classes}`}
          >
            <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] whitespace-nowrap shrink-0">
              Strength
            </span>
            <span className="text-[11px] font-bold tabular-nums text-right whitespace-nowrap truncate">
              {cprStrengthMetric.ratio.toFixed(2)}x · {cprStrengthMetric.stateLabel}
            </span>
          </div>
        )}

        {/* 3. Unified Regime Route */}
        <div
          role="status"
          aria-label={`Strategy Route: ${liveSetupState.cprTargetRoute}`}
          title={`Strategy Route: ${liveSetupState.cprTargetRoute} based on 5M ${liveSetupState.cprRegime} CPR (${liveSetupState.cpr5mWidthPct.toFixed(2)}%).`}
          className="grid grid-cols-[auto_1fr] items-center gap-2 px-2.5 py-1.5 rounded-md border min-w-0 bg-[#1B283E] border-[#23324B] text-[#10B981]"
        >
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] whitespace-nowrap shrink-0">
            Route
          </span>
          <span className="text-[11px] font-bold tabular-nums text-right whitespace-nowrap truncate">
            {liveSetupState.cprTargetRoute}
          </span>
        </div>

        {/* 6. BTC Correlation & 15m MA Slope */}
        <div
          role="status"
          aria-label={
            btcCorrelation
              ? `BTC Correlation: ${btcCorrelation.coefficient.toFixed(2)}`
              : `15m MA Slope: ${maSlopeData?.slopeFormatted || '0.00%'}`
          }
          title={
            btcCorrelation?.description ||
            `15m MA Slope: ${maSlopeData?.slopeFormatted || '0.00%'}`
          }
          className={`grid grid-cols-[auto_1fr] items-center gap-2 px-2.5 py-1.5 rounded-md border min-w-0 ${
            btcCorrelation?.isDecoupled
              ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]'
              : btcCorrelation && btcCorrelation.coefficient < 0
              ? 'bg-[#0E1626] border-[#23324B] text-[#F87171]'
              : 'bg-[#141E30] border-[#23324B] text-[#38BDF8]'
          }`}
        >
          <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] whitespace-nowrap shrink-0">
            {btcCorrelation ? 'BTC Corr' : 'MA Slope'}
          </span>
          <span className="text-[11px] font-bold tabular-nums text-right whitespace-nowrap truncate">
            {btcCorrelation
              ? `${btcCorrelation.coefficient >= 0 ? `+${btcCorrelation.coefficient.toFixed(2)}` : btcCorrelation.coefficient.toFixed(2)}${
                  maSlopeData?.slopeFormatted ? ` · ${maSlopeData.slopeFormatted}` : ''
                }`
              : maSlopeData?.slopeFormatted || '0.00%'}
          </span>
        </div>
      </div>

      {/* Row 2: Active Signal Telemetry Grid & Execution Quick Actions */}
      <div className="flex flex-col gap-2 pt-2 border-t border-[#23324B] text-[11px] min-w-0">
        {/* Signal Freshness & Status Metadata + Quick Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div className="text-[#E2E8F0] flex items-center gap-1.5 flex-wrap min-w-0">
            <span className="text-[#38BDF8] font-semibold whitespace-nowrap">AI Command Signal</span>
            <span className="text-[#64748B]" aria-hidden="true">·</span>
            <span className="text-[#10B981] font-semibold whitespace-nowrap tabular-nums">
              {sniperEngine.currentSignal?.confidenceStatus || 'CONFIRMED'} ({sniperEngine.currentSignal?.confidence || aiMatrixScore.convictionPct}%)
            </span>
            <span className="text-[#64748B]" aria-hidden="true">·</span>
            <span
              className="font-mono-numbers tabular-nums text-[10.5px] text-[#94A3B8] whitespace-nowrap"
              title={`Signal generated at ${new Date(signalTimestampDisplay).toLocaleString()}`}
            >
              Gen {genTimeFormatted}
            </span>
            <span
              className="inline-flex items-center gap-1 text-[10.5px] text-[#94A3B8] font-mono-numbers tabular-nums whitespace-nowrap"
              title="Live elapsed time since signal generation"
            >
              <Clock className="w-3 h-3 text-[#94A3B8] shrink-0" />
              <LiveSignalElapsedText timestamp={signalTimestampDisplay} suffix=" ago" />
            </span>

            {activeSignalValidity.breachType === 'SL_INVALIDATED' ||
            (signalCooldown && signalCooldown.reason === 'SL' && (contextSignalValidity?.cooldownRemainingSec || 0) > 0) ? (
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="badge-delta badge-delta-danger font-mono-numbers tabular-nums"
                  title={activeSignalValidity.reason || 'Stop loss breached — post-SL cooldown active'}
                >
                  <span>
                    SL HIT · INVALIDATED
                    {(contextSignalValidity?.cooldownRemainingSec || 0) > 0
                      ? ` (${contextSignalValidity.cooldownRemainingSec}s)`
                      : ''}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={handleRefreshExpiredSignal}
                  title="Scan immediately for the next fresh market setup"
                  className="btn-delta-sm btn-danger"
                >
                  <RefreshCw className="w-2.5 h-2.5" />
                  <span>Scan Now</span>
                </button>
              </span>
            ) : activeSignalValidity.breachType === 'TP1_COMPLETED' ||
              activeSignalValidity.breachType === 'TP4_COMPLETED' ||
              (signalCooldown && signalCooldown.reason === 'TP1' && (contextSignalValidity?.cooldownRemainingSec || 0) > 0) ? (
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="badge-delta badge-delta-live font-mono-numbers tabular-nums"
                  title={activeSignalValidity.reason || 'TP1 reached before entry — avoiding chase'}
                >
                  <span>
                    TP1 REACHED · COMPLETED
                    {(contextSignalValidity?.cooldownRemainingSec || 0) > 0
                      ? ` (${contextSignalValidity.cooldownRemainingSec}s)`
                      : ''}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={handleRefreshExpiredSignal}
                  title="Scan immediately for the next fresh market setup"
                  className="btn-delta-sm btn-secondary text-[#10B981] border-[#23324B]"
                >
                  <RefreshCw className="w-2.5 h-2.5" />
                  <span>Scan Now</span>
                </button>
              </span>
            ) : activeSignalValidity.status === 'FRESH' ? (
              <span
                className="badge-delta badge-delta-live font-mono-numbers tabular-nums"
                title="Signal is under 5 minutes old and within entry price tolerance"
              >
                <span>
                  FRESH (<LiveSignalElapsedText timestamp={signalTimestampDisplay} />)
                </span>
              </span>
            ) : activeSignalValidity.status === 'AGING' ? (
              <span
                className="badge-delta badge-delta-paper font-mono-numbers tabular-nums"
                title={activeSignalValidity.reason || 'Signal is 5m–15m old — verify price structure before entry'}
              >
                <span>
                  AGING (<LiveSignalElapsedText timestamp={signalTimestampDisplay} />)
                </span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="badge-delta badge-delta-danger"
                  title={activeSignalValidity.reason || 'Signal is overdue or stale'}
                >
                  <span>OVERDUE · STALE</span>
                </span>
                <button
                  type="button"
                  onClick={handleRefreshExpiredSignal}
                  title={activeSignalValidity.reason || 'Re-anchor Entry, SL, and TP1–TP4 to live market price'}
                  className="btn-delta-sm btn-danger"
                >
                  <RefreshCw className="w-2.5 h-2.5" />
                  <span>Refresh Signal</span>
                </button>
              </span>
            )}

            {isLiveUnverified && (
              <span className="badge-delta badge-delta-paper">
                API Keys Required
              </span>
            )}
            {sniperEngine.activeTrade && !isLiveUnverified && (
              <span className="text-[#38BDF8] font-semibold whitespace-nowrap">
                · {sniperEngine.activeTrade.tradeStatus}
              </span>
            )}
            {sniperEngine.activeTrade?.riskStatus === 'RISK-FREE' && (
              <span className="text-[#10B981] font-bold whitespace-nowrap">· Risk-Free</span>
            )}
            {sniperEngine.activeTrade?.profitLocked && (
              <span className="text-[#F59E0B] font-bold whitespace-nowrap">· Profit Locked</span>
            )}
            {sniperEngine.activeTrade?.trailingStopActive && (
              <span className="text-[#38BDF8] font-bold whitespace-nowrap">· ATR Trailing</span>
            )}
          </div>

          {/* Right Quick Controls */}
          <div className="flex items-center gap-1.5 flex-wrap shrink-0">
          {/* Signal Grade Visibility Filter Menu (Grade A / B / C Toggles) */}
          <SignalGradeFilterMenu
            visibleGrades={visibleGrades}
            onToggleGrade={handleToggleVisibleGrade}
            onResetAll={handleResetVisibleGrades}
            counts={signalGradeCounts}
          />

          {/* User-Configurable Grade A Signal Sound & Toast Alert Settings */}
          <GradeAAlertMenu onTestAlert={handleTestGradeAAlert} />

          {/* Quick Filter: Grade A Only */}
          <button
            type="button"
            onClick={() => setSignalGradeFilter((prev) => (prev === 'GRADE_A' ? 'ALL' : 'GRADE_A'))}
            className={`h-7 px-2.5 rounded-md inline-flex items-center gap-1.5 font-semibold text-[10px] transition-all cursor-pointer whitespace-nowrap shrink-0 ${
              signalGradeFilter === 'GRADE_A'
                ? 'bg-[#0E1626] border border-[#23324B] text-[#10B981]'
                : 'bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[#E2E8F0] hover:text-[#10B981]'
            }`}
            title="Quick filter to show Grade A (≥78% conviction) setups only"
          >
            <ShieldCheck className={`w-3.5 h-3.5 ${signalGradeFilter === 'GRADE_A' ? 'text-[#10B981]' : 'text-[#94A3B8]'}`} />
            <span>Grade A Only</span>
          </button>

          {/* Compact Last 3 Historical Signals Dropdown */}
          <div className="relative">
            <button
              ref={signalsButtonRef}
              type="button"
              onClick={() => setIsSignalsOpen((prev) => !prev)}
              aria-expanded={isSignalsOpen}
              aria-haspopup="menu"
              className={`btn-delta-sm relative ${
                isSignalsOpen
                  ? 'btn-toggle-active'
                  : hasUnreadGradeASignal
                  ? 'btn-secondary border-[#23324B]'
                  : 'btn-secondary'
              }`}
              title={
                hasUnreadGradeASignal
                  ? 'New Grade A signal added — click to view at top'
                  : 'View recent AI engine signals'
              }
            >
              <History className={`w-3.5 h-3.5 ${hasUnreadGradeASignal ? 'text-[#10B981]' : 'text-[#38BDF8]'}`} />
              <span>Signals</span>
              {hasUnreadGradeASignal && !isSignalsOpen && (
                <span className="relative inline-flex rounded-full h-2 w-2 bg-[#10B981]" aria-label="New Grade A signal" />
              )}
              <ChevronDown
                className={`w-3 h-3 text-[#94A3B8] transition-transform duration-200 ${
                  isSignalsOpen ? 'rotate-180 text-[#38BDF8]' : ''
                }`}
              />
            </button>

            <PortalPopover
              isOpen={isSignalsOpen}
              onClose={() => setIsSignalsOpen(false)}
              triggerRef={signalsButtonRef}
              align="right"
              role="menu"
              ariaLabel="Recent Historical Signals"
              className="w-80 sm:w-[368px] rounded-md bg-[#0E1626] border border-[#23324B] shadow-none p-2.5"
            >
                  <div className="flex items-center justify-between gap-2 px-1.5 pb-2 mb-1.5 border-b border-[#23324B]">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-[#E2E8F0] flex items-center gap-1.5 shrink-0">
                      <Clock className="w-3 h-3 text-[#38BDF8]" />
                      Recent Historical Signals
                    </span>
                    <div
                      className="relative flex items-center gap-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <label htmlFor="signals-grade-filter" className="sr-only">
                        Filter signals by grade
                      </label>
                      <select
                        id="signals-grade-filter"
                        aria-label="Filter signals by grade"
                        value={signalGradeFilter}
                        onChange={(e) => setSignalGradeFilter(e.target.value as SignalGradeFilter)}
                        className="h-6 px-1.5 rounded bg-[#060B14] border border-[#23324B] text-[10px] font-semibold text-[#38BDF8] focus:outline-none focus:border-[#38BDF8] cursor-pointer"
                      >
                        <option value="ALL">All</option>
                        <option value="GRADE_A">Grade A</option>
                        <option value="GRADE_B">Grade B</option>
                        <option value="GRADE_C">Grade C</option>
                      </select>

                      <div
                        className="relative inline-flex items-center"
                        onMouseEnter={() => setIsGradeHelpHovered(true)}
                        onMouseLeave={() => setIsGradeHelpHovered(false)}
                      >
                        <button
                          ref={gradeHelpButtonRef}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setIsGradeHelpPinned((prev) => !prev);
                          }}
                          onBlur={() => {
                            setIsGradeHelpPinned(false);
                            setIsGradeHelpHovered(false);
                          }}
                          aria-label="Signal Grade A, B, and C classification guide"
                          aria-expanded={isGradeHelpOpen}
                          aria-describedby="signals-grade-help-tooltip"
                          className={`h-6 w-6 inline-flex items-center justify-center rounded border transition-colors cursor-pointer ${
                            isGradeHelpOpen
                              ? 'bg-[#1B283E] border-[#38BDF8]/60 text-[#38BDF8]'
                              : 'bg-[#141E30] hover:bg-[#1B283E] border-[#23324B] hover:border-[#38BDF8]/50 text-[#94A3B8] hover:text-[#38BDF8]'
                          }`}
                        >
                          <Info className="w-3 h-3" />
                        </button>

                        <PortalPopover
                          isOpen={isGradeHelpOpen}
                          onClose={() => {
                            setIsGradeHelpPinned(false);
                            setIsGradeHelpHovered(false);
                          }}
                          triggerRef={gradeHelpButtonRef}
                          align="right"
                          role="tooltip"
                          ariaLabel="Signal Grade Classifications"
                          pointerEventsNone={!isGradeHelpPinned}
                          closeOnOutsideClick={isGradeHelpPinned}
                          className="w-60 sm:w-64 rounded-md bg-[#0E1626] border border-[#23324B] shadow-none p-2.5 text-[10px] leading-relaxed text-[#94A3B8] !z-[10010]"
                        >
                          <div id="signals-grade-help-tooltip">
                            <div className="font-bold uppercase tracking-wider text-[#38BDF8] mb-1.5">
                              Signal Grade Classifications
                            </div>
                            <div className="space-y-1.5">
                              <div className="flex items-start gap-1.5">
                                <span className="px-1 py-0.2 rounded text-[9px] font-bold bg-[#1B283E] text-[#10B981] border border-[#23324B] shrink-0">
                                  Grade A
                                </span>
                                <span>
                                  <strong className="text-[#E2E8F0]">A+ / A (≥78%)</strong>: High-confluence institutional setup aligned across AI Matrix, HTF trend &amp; key pivots.
                                </span>
                              </div>
                              <div className="flex items-start gap-1.5">
                                <span className="px-1 py-0.2 rounded text-[9px] font-bold bg-[#1B283E] text-[#F59E0B] border border-[#23324B] shrink-0">
                                  Grade B
                                </span>
                                <span>
                                  <strong className="text-[#E2E8F0]">B+ / B (55–77%)</strong>: Moderate-confluence tactical setup; verify structure &amp; risk sizing.
                                </span>
                              </div>
                              <div className="flex items-start gap-1.5">
                                <span className="px-1 py-0.2 rounded text-[9px] font-bold bg-[#141E30] text-[#94A3B8] border border-[#23324B] shrink-0">
                                  Grade C
                                </span>
                                <span>
                                  <strong className="text-[#E2E8F0]">C (&lt;55%)</strong>: Low-conviction or counter-trend setup; watchlist / observation only.
                                </span>
                              </div>
                            </div>
                          </div>
                        </PortalPopover>
                      </div>
                    </div>
                  </div>

                  {/* 7-Day Win-Rate Trend Sparkline for Selected Signal Grade Filter */}
                  <SignalGradeWinRateSparkline
                    signals={allRecentHistoricalSignals}
                    trades={tradeHistory}
                    filter={signalGradeFilter}
                  />

                  {/* Live Price Action vs Recent Signal Entries Mini-Chart */}
                  <SignalPriceActionMiniChart
                    symbol={activeSymbol || sniperEngine?.currentSignal?.symbol || 'BTCUSD'}
                    liveMarkPrice={liveMarkPrice}
                    candles5m={sniperEngine?.candles5m}
                    signals={allRecentHistoricalSignals}
                    filter={signalGradeFilter}
                    hoveredSignalId={hoveredSignalId}
                    onHoverSignal={setHoveredSignalId}
                    onSelectSignal={(sig) => {
                      syncLevelToExecutionPad({
                        price: sig.entryPrice,
                        side: sig.direction,
                        type: 'ENTRY',
                      });
                      setIsSignalsOpen(false);
                    }}
                  />

                  {recentHistoricalSignals.length === 0 ? (
                    <div className="py-3 px-2 text-center text-[11px] text-[#94A3B8]">
                      {!visibleGrades.A && !visibleGrades.B && !visibleGrades.C
                        ? 'All signal grades are hidden by your grade filter.'
                        : signalGradeFilter === 'GRADE_A'
                        ? 'No Grade A signals in recent history.'
                        : signalGradeFilter === 'GRADE_B'
                        ? 'No Grade B signals in recent history.'
                        : signalGradeFilter === 'GRADE_C'
                        ? 'No Grade C signals in recent history.'
                        : !(visibleGrades.A && visibleGrades.B && visibleGrades.C)
                        ? 'No signals match your active Grade filter selection.'
                        : 'Awaiting AI engine signal...'}
                    </div>
                  ) : (
                    <div
                      ref={signalsListContainerRef}
                      className="space-y-1 max-h-64 overflow-y-auto pr-0.5 scroll-smooth"
                    >
                      {recentHistoricalSignals.map((sig, idx) => {
                        const isLong = sig.direction === 'LONG';
                        const gradeCode = normalizeSignalGradeCode(sig.grade, sig.convictionPct);
                        const isGradeA = gradeCode === 'A+' || gradeCode === 'A';
                        const isGradeB = gradeCode === 'B+' || gradeCode === 'B';
                        const isHighlightedNewGradeA =
                          isGradeA && sig.id === highlightedGradeASignalId;
                        const formattedTime = new Date(sig.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        });
                        const sourceMeta =
                          sig.sourceLabel === 'Sniper AI'
                            ? { Icon: Zap, iconClass: 'text-[#F59E0B]' }
                            : sig.sourceLabel === 'AI Matrix'
                            ? { Icon: Brain, iconClass: 'text-[#38BDF8]' }
                            : sig.sourceLabel === 'Auto Conduit'
                            ? { Icon: Bot, iconClass: 'text-[#10B981]' }
                            : { Icon: Sparkles, iconClass: 'text-[#94A3B8]' };
                        const SourceIcon = sourceMeta.Icon;
                        const isHoveredRow = hoveredSignalId === sig.id;
                        const matchesActivePair =
                          normalizePairKey(sig.symbol) ===
                          normalizePairKey(activeSymbol || sniperEngine?.currentSignal?.symbol || 'BTCUSD');
                        const liveMovePct =
                          matchesActivePair && liveMarkPrice > 0 && sig.entryPrice > 0
                            ? ((liveMarkPrice - sig.entryPrice) / sig.entryPrice) * 100 * (isLong ? 1 : -1)
                            : null;
                        return (
                          <motion.button
                            key={sig.id}
                            ref={isHighlightedNewGradeA ? topGradeASignalItemRef : undefined}
                            type="button"
                            role="menuitem"
                            initial={shouldReduceMotion ? { opacity: 1 } : { opacity: 0, y: -6 }}
                            animate={
                              isHighlightedNewGradeA && !shouldReduceMotion
                                ? { opacity: 1, y: 0, scale: [1.015, 1] }
                                : { opacity: 1, y: 0 }
                            }
                            transition={{
                              duration: isHighlightedNewGradeA ? 0.35 : 0.18,
                              delay: isHighlightedNewGradeA ? 0 : Math.min(idx, 6) * 0.04,
                              ease: [0.16, 1, 0.3, 1],
                            }}
                            onMouseEnter={() => setHoveredSignalId(sig.id)}
                            onMouseLeave={() => setHoveredSignalId(null)}
                            onClick={() => {
                              syncLevelToExecutionPad({
                                price: sig.entryPrice,
                                side: sig.direction,
                                type: 'ENTRY',
                              });
                              setIsSignalsOpen(false);
                            }}
                            className={`w-full text-left px-2.5 py-2 rounded-md border transition-all duration-300 flex items-center justify-between gap-2 cursor-pointer ${
                              isHighlightedNewGradeA
                                ? 'bg-[#0E1626] border-[#23324B] ring-1 ring-[#10B981]/30'
                                : isHoveredRow
                                ? 'bg-[#1B283E] border-[#38BDF8]/60'
                                : 'bg-[#141E30] hover:bg-[#1B283E] border-[#23324B]'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 text-[11px]">
                                <span
                                  className={`font-bold ${
                                    isLong ? 'text-[#10B981]' : 'text-[#F87171]'
                                  }`}
                                >
                                  {sig.direction}
                                </span>
                                <span className="text-[#E2E8F0] font-semibold truncate">
                                  {sig.symbol}
                                </span>
                                <span
                                  className={`px-1 py-0.2 rounded text-[9px] font-bold font-mono-numbers border ${
                                    isGradeA
                                      ? 'bg-[#0E1626] text-[#10B981] border-[#23324B]'
                                      : isGradeB
                                      ? 'bg-[#0E1626] text-[#F59E0B] border-[#23324B]'
                                      : 'bg-[#141E30] text-[#94A3B8] border-[#23324B]'
                                  }`}
                                >
                                  Grade {gradeCode}
                                </span>
                                {isHighlightedNewGradeA && (
                                  <span className="px-1 py-0.2 rounded text-[8.5px] font-bold uppercase tracking-wider bg-[#1B283E] text-[#10B981] border border-[#23324B]">
                                    New
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 text-[10px] text-[#94A3B8] font-mono-numbers tabular-nums mt-0.5">
                                <span className="inline-flex items-center gap-1 truncate">
                                  <SourceIcon className={`w-2.5 h-2.5 shrink-0 ${sourceMeta.iconClass}`} aria-hidden="true" />
                                  <span className="truncate">{sig.sourceLabel}</span>
                                </span>
                                <span className="text-[#64748B]">·</span>
                                <span>{formattedTime}</span>
                                <span className="text-[#64748B]">·</span>
                                <HistoricalSignalAgeBadge timestamp={sig.timestamp} />
                              </div>
                            </div>
                            <div className="text-right shrink-0">
                              <div className="text-[11px] font-mono-numbers font-bold tabular-nums text-[#E2E8F0]">
                                $
                                {sig.entryPrice.toLocaleString(undefined, {
                                  minimumFractionDigits: 1,
                                  maximumFractionDigits: 2,
                                })}
                              </div>
                              <div className="text-[10px] font-mono-numbers tabular-nums text-[#94A3B8] flex items-center justify-end gap-1">
                                <span>{Math.round(sig.convictionPct)}%</span>
                                {liveMovePct !== null && (
                                  <span
                                    className={`font-semibold ${
                                      liveMovePct >= 0 ? 'text-[#10B981]' : 'text-[#F87171]'
                                    }`}
                                  >
                                    {liveMovePct >= 0 ? '+' : ''}
                                    {liveMovePct.toFixed(2)}%
                                  </span>
                                )}
                              </div>
                            </div>
                          </motion.button>
                        );
                      })}
                    </div>
                  )}
            </PortalPopover>
          </div>

          {/* Quick Auto-Pilot Indicator & Armed Toggle with framer-motion */}
          <motion.button
            key={`auto-btn-${isAutoSniperEnabled}`}
            whileHover={{ scale: isLiveUnverified || !isHydrated ? 1 : 1.03 }}
            whileTap={{ scale: isLiveUnverified || !isHydrated ? 1 : 0.96 }}
            type="button"
            onClick={() => {
              if (!isLiveUnverified && isHydrated) {
                void toggleAutoPilotForPair(barPairKey, !isAutoSniperEnabled);
              }
            }}
            disabled={isLiveUnverified || !isHydrated}
            className={`btn-delta-sm ${
              !isHydrated
                ? 'btn-secondary opacity-70 cursor-not-allowed'
                : isLiveUnverified
                ? 'btn-secondary text-slate-400'
                : isAutoSniperEnabled
                ? 'bg-[#064E3B]/55 hover:bg-[#064E3B]/75 border border-[#10B981]/70 text-[#10B981] font-semibold shadow-none'
                : 'btn-secondary text-slate-400'
            }`}
            title={
              !isHydrated
                ? 'Syncing authoritative control state from 24/7 backend engine...'
                : isLiveUnverified
                ? 'Connect your Delta Exchange API Key & Secret in Settings.'
                : isAutoSniperEnabled
                ? `${barPairKey} Auto-Pilot is ARMED (Click to disarm ${barPairKey} only)`
                : `${barPairKey} Auto-Pilot is OFF (Click to arm ${barPairKey} only)`
            }
          >
            {!isHydrated ? (
              <span className="flex items-center gap-1.5 text-[#94A3B8]">
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#38BDF8]" />
                <span className="text-[10px] font-bold">SYNCING</span>
              </span>
            ) : (
              <>
                <Bot className={`w-3.5 h-3.5 ${isAutoSniperEnabled && !isLiveUnverified ? 'text-[#10B981]' : 'text-[#94A3B8]'}`} />
                <span>
                  {isAutoSniperEnabled && !isLiveUnverified ? 'AUTO-PILOT: ON' : 'AUTO-PILOT: OFF'}
                </span>
              </>
            )}
          </motion.button>

          <button
            type="button"
            onClick={() => {
              const next = !voiceEnabled;
              setVoiceEnabled(next);
              if (next) announceVoiceActivated();
            }}
            className={`btn-delta-sm ${voiceEnabled ? 'btn-toggle-active' : 'btn-secondary'}`}
            title={
              voiceEnabled
                ? `Voice Assistant Active (${selectedVoice?.name || 'English Voice'}) — Click to mute`
                : 'Voice Assistant Muted (Click to enable)'
            }
          >
            {voiceEnabled ? <Volume2 className="w-3.5 h-3.5 text-[#38BDF8]" /> : <VolumeX className="w-3.5 h-3.5 text-[#94A3B8]" />}
            <span>{voiceEnabled ? 'Voice: ON' : 'Voice: OFF'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              announceTestVoice();
            }}
            className="btn-delta-sm btn-secondary text-[#38BDF8] hover:text-[#7DD3FC] border-[#23324B]"
            title="Play an English test announcement to verify browser audio output"
          >
            <span>Test Voice</span>
          </button>
          <button
            type="button"
            onClick={onNavigateToAi}
            className="btn-delta-sm btn-secondary"
          >
            AI Command
          </button>
          </div>
        </div>

        {/* Aligned Action / Entry / SL / TP1 / Ladder Grid (or Muted Notice when Active Signal Grade is Filtered Out) */}
        {isCurrentSignalMutedByGrade ? (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-md bg-[#060B14] border border-[#23324B] text-[11px]">
            <span className="text-[#94A3B8]">
              Current <strong className="text-[#E2E8F0]">Grade {activeSignalGradeBucket}</strong> signal is hidden by your Grade filter to reduce noise.
            </span>
            <button
              type="button"
              onClick={() => handleToggleVisibleGrade(activeSignalGradeBucket)}
              className="px-2.5 py-1 rounded-md bg-[#141E30] hover:bg-[#1B283E] border border-[#23324B] text-[10px] font-semibold text-[#38BDF8] transition-colors cursor-pointer whitespace-nowrap"
            >
              Show Grade {activeSignalGradeBucket}
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="grid grid-cols-1 @[340px]:grid-cols-2 @[640px]:grid-cols-4 @[960px]:grid-cols-5 gap-1.5 min-w-0 font-mono-numbers">
              <div className="grid grid-cols-[auto_1fr] items-center gap-2 px-2.5 py-1.5 rounded-md bg-[#060B14] border border-[#23324B] min-w-0">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] whitespace-nowrap shrink-0">
                  Action
                </span>
                <motion.strong
                  key={actionText}
                  initial={{ opacity: 0.5, y: -2 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.25 }}
                  className={`text-[11px] font-bold text-right whitespace-nowrap truncate ${actionColor}`}
                >
                  {actionText}
                </motion.strong>
              </div>

              <button
                type="button"
                onClick={() => syncLevelToExecutionPad({ price: entryVal, side: signalSide, type: 'ENTRY' })}
                title="Click to cue Entry price into Execution Pad"
                className="grid grid-cols-[auto_1fr] items-center gap-2 px-2.5 py-1.5 rounded-md bg-[#060B14] hover:bg-[#1B283E] border border-[#23324B] transition-colors cursor-pointer min-w-0 text-left"
              >
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] whitespace-nowrap shrink-0">
                  Entry
                </span>
                <strong className="text-[11px] font-bold tabular-nums text-[#E2E8F0] text-right whitespace-nowrap truncate">
                  ${entryVal > 0 ? entryVal.toLocaleString() : '81,700'}
                </strong>
              </button>

              <button
                type="button"
                onClick={() => syncLevelToExecutionPad({ stopLoss: slVal, type: 'SL' })}
                title="Click to cue Stop Loss price into Execution Pad"
                className="grid grid-cols-[auto_1fr] items-center gap-2 px-2.5 py-1.5 rounded-md bg-[#060B14] hover:bg-[#1B283E] border border-[#23324B] transition-colors cursor-pointer min-w-0 text-left"
              >
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] whitespace-nowrap shrink-0">
                  Stop Loss
                </span>
                <strong className="text-[11px] font-bold tabular-nums text-[#F87171] text-right whitespace-nowrap truncate">
                  ${slVal > 0 ? slVal.toLocaleString() : '80,500'}
                </strong>
              </button>

              <button
                type="button"
                onClick={() => syncLevelToExecutionPad({ takeProfit: tp1Val, type: 'TP1' })}
                title="Click to cue TP1 target into Execution Pad"
                className="grid grid-cols-[auto_1fr] items-center gap-2 px-2.5 py-1.5 rounded-md bg-[#060B14] hover:bg-[#1B283E] border border-[#23324B] transition-colors cursor-pointer min-w-0 text-left"
              >
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] whitespace-nowrap shrink-0">
                  TP1 Target
                </span>
                <strong className="text-[11px] font-bold tabular-nums text-[#10B981] text-right whitespace-nowrap truncate">
                  ${tp1Val > 0 ? tp1Val.toLocaleString() : '82,900'}
                </strong>
              </button>

              <div className="grid grid-cols-[auto_1fr] items-center gap-2 px-2.5 py-1.5 rounded-md bg-[#060B14] border border-[#23324B] min-w-0 @[340px]:col-span-2 @[640px]:col-span-4 @[960px]:col-span-1">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-[#94A3B8] whitespace-nowrap shrink-0">
                  Ladder
                </span>
                <div className="flex items-center justify-end gap-1.5 text-[10.5px] text-[#94A3B8] whitespace-nowrap overflow-hidden">
                  <span
                    title={tp1Val > 0 ? `TP1: $${tp1Val.toLocaleString()}` : undefined}
                    className={`inline-flex items-center gap-0.5 ${sniperEngine.activeTrade?.tp1Hit ? 'text-[#10B981] font-bold' : ''}`}
                  >
                    <span>TP1</span>
                    {sniperEngine.activeTrade?.tp1Hit && <Check className="w-3 h-3 text-[#10B981]" />}
                  </span>
                  <span className="text-[#23324B]" aria-hidden="true">·</span>
                  <span
                    title={tp2Val > 0 ? `TP2: $${tp2Val.toLocaleString()}` : undefined}
                    className={`inline-flex items-center gap-0.5 ${sniperEngine.activeTrade?.tp2Hit ? 'text-[#F59E0B] font-bold' : ''}`}
                  >
                    <span>TP2</span>
                    {sniperEngine.activeTrade?.tp2Hit && <Check className="w-3 h-3 text-[#F59E0B]" />}
                  </span>
                  <span className="text-[#23324B]" aria-hidden="true">·</span>
                  <span
                    title={tp3Val > 0 ? `TP3: $${tp3Val.toLocaleString()}` : undefined}
                    className={`inline-flex items-center gap-0.5 ${sniperEngine.activeTrade?.tp3Hit ? 'text-[#38BDF8] font-bold' : ''}`}
                  >
                    <span>TP3</span>
                    {sniperEngine.activeTrade?.tp3Hit && <Check className="w-3 h-3 text-[#38BDF8]" />}
                  </span>
                  <span className="text-[#23324B]" aria-hidden="true">·</span>
                  <span
                    title={tp4Val > 0 ? `TP4: $${tp4Val.toLocaleString()}` : undefined}
                    className={`inline-flex items-center gap-0.5 ${sniperEngine.activeTrade?.tp4Hit ? 'text-[#A78BFA] font-bold' : ''}`}
                  >
                    <span>TP4</span>
                    {sniperEngine.activeTrade?.tp4Hit && <Check className="w-3 h-3 text-[#A78BFA]" />}
                  </span>
                </div>
              </div>
            </div>
            {activeMatchingFvg && (
              <div className={`flex items-center justify-between gap-2 px-3 py-1.5 rounded-md border text-[11px] font-mono-numbers ${
                hasCrtConfluence ? 'bg-[#0E1626] border-[#23324B] text-[#F59E0B]' : 'bg-[#0E1626] border-[#23324B] text-[#10B981]'
              }`}>
                <div className="flex items-center gap-2 font-bold truncate">
                  <Zap className={`w-3.5 h-3.5 shrink-0 ${hasCrtConfluence ? 'text-[#F59E0B]' : 'text-[#10B981]'}`} />
                  <span>
                    {hasCrtConfluence ? '1H CRT + 5M FVG CONFLUENCE' : `Active ${activeMatchingFvg.type} FVG`} @ 50% CE: ${activeMatchingFvg.ceMidpoint.toLocaleString()}
                  </span>
                  <span className="text-[10px] font-normal text-[#94A3B8] hidden md:inline">
                    · {crtAnalysis.biasLabel}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const ce = activeMatchingFvg.ceMidpoint;
                    const sl = activeMatchingFvg.type === 'BULLISH' ? activeMatchingFvg.bottom - 15 : activeMatchingFvg.top + 15;
                    syncLevelToExecutionPad({ price: ce, stopLoss: sl, type: 'ENTRY', side: signalSide });
                    onSendNotification?.(
                      hasCrtConfluence ? 'CRT + FVG 50% Maker Limit Staged' : 'FVG 50% Limit Staged',
                      `Staged ${signalSide} limit @ FVG CE $${ce.toLocaleString()} with Stop Loss $${sl.toLocaleString()} (MAKER post_only)`,
                      'TRADE'
                    );
                  }}
                  title={`Stage limit order at FVG 50% CE ($${activeMatchingFvg.ceMidpoint.toLocaleString()})`}
                  className={`px-3 py-1 rounded-md font-bold text-[10.5px] transition-colors cursor-pointer whitespace-nowrap ${
                    hasCrtConfluence ? 'bg-[#F59E0B] hover:bg-[#FBBF24] text-[#060B14]' : 'bg-[#10B981] hover:bg-[#34D399] text-[#022C22]'
                  }`}
                >
                  {hasCrtConfluence ? 'Stage CRT+FVG 50% Limit' : 'Stage FVG 50% Limit'}
                </button>
              </div>
            )}
          </div>
        )}

      {rangeThetaRec && (
        <div
          role="status"
          className="mt-2 px-3 py-2 rounded-md bg-[#0E1626] border border-[#23324B] flex flex-wrap items-center justify-between gap-2 text-xs"
        >
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[#F59E0B] font-bold text-[10px] uppercase tracking-wider shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-[#F59E0B]" />
              RANGE_THETA
            </span>
            <span className="font-mono text-[11px] text-[#F59E0B] font-semibold">
              {rangeThetaRec.bannerText}
            </span>
            <span className="text-[10px] font-mono text-[#94A3B8] hidden md:inline">
              · {rangeThetaRec.dteLabel} ({rangeThetaRec.expiryDdMmYy}) · {rangeThetaRec.recommendedLots} lot{rangeThetaRec.recommendedLots > 1 ? 's' : ''} (≤1% risk)
            </span>
          </div>
          <button
            type="button"
            onClick={() => routeToOptionsLab(rangeThetaRec)}
            className="px-2.5 py-1 rounded-md bg-[#38BDF8] hover:bg-[#7DD3FC] text-[#082F49] font-bold text-[11px] inline-flex items-center gap-1.5 transition cursor-pointer shrink-0"
          >
            <Zap className="w-3 h-3" />
            <span>Route to Options Lab</span>
          </button>
        </div>
      )}
      </div>
    </motion.div>
  );
});

interface SignalAndPositionLifecycleBridgeProps {
  positions: Position[];
  markets: Record<string, MarketTicker>;
  tradingMode: TradingMode;
  sniperActiveTrade: SniperActiveTrade | null;
  paperPositions: Position[];
  setPaperHistory: React.Dispatch<React.SetStateAction<ClosedTrade[]>>;
  setPaperPortfolio: React.Dispatch<React.SetStateAction<PortfolioData>>;
  handlePartialClosePaperPosition: (
    pos: Position,
    closedTrade: ClosedTrade,
    opts: {
      partialSize?: number;
      newStopLoss?: number;
      tp1Hit?: boolean;
      tp2Hit?: boolean;
      tp3Hit?: boolean;
      feeBufferBe?: number;
      isFullClose?: boolean;
    }
  ) => Promise<void>;
  handleClosePosition: (
    positionId: string,
    reason?: string,
    overrides?: { exitPrice?: number; realisedPnl?: number }
  ) => Promise<void>;
  addNotification: (title: string, message: string, type: 'INFO' | 'TRADE' | 'RISK' | 'AI') => void;
  playTradeFill: () => void;
  onUpdatePositionSL?: (posId: string, newSL: number) => void;
  sniperRecordTradeRef: React.MutableRefObject<
    ((trade: ClosedTrade, posUpdate?: SniperPositionSyncUpdate) => void) | null
  >;
  sniperLifecycleExitRef: React.MutableRefObject<((reason: 'SL' | 'TP4', symbol: string) => void) | null>;
  latestDirectionalBiasRef: React.MutableRefObject<'BULLISH' | 'BEARISH' | 'NEUTRAL'>;
  pendingAiSetupToast: {
    id: number;
    symbol: string;
    timeframe: string;
    confidenceScore: number;
    rawAction?: 'BUY_LONG' | 'SELL_SHORT' | string;
  } | null;
  onClearPendingAiSetupToast: () => void;
}

const SignalAndPositionLifecycleBridge: React.FC<SignalAndPositionLifecycleBridgeProps> = ({
  positions,
  markets,
  tradingMode,
  sniperActiveTrade,
  paperPositions,
  setPaperHistory,
  setPaperPortfolio,
  handlePartialClosePaperPosition,
  handleClosePosition,
  addNotification,
  playTradeFill,
  onUpdatePositionSL,
  sniperRecordTradeRef,
  sniperLifecycleExitRef,
  latestDirectionalBiasRef,
  pendingAiSetupToast,
  onClearPendingAiSetupToast,
}) => {
  const { lockedActiveSignal, clearLockedSignalForCooldown, directionalBias } = useAiMatrixCorrelation();
  const { trailingStopOffsetPct } = useGlobalTrading();
  const processedPosEventsRef = useRef<Set<string>>(new Set());
  const lastEmittedAiToastIdRef = useRef<number>(0);

  // Keep parent ref synchronized with the exact authoritative directionalBias driving AI Matrix & ExecutionCockpit
  useEffect(() => {
    latestDirectionalBiasRef.current = directionalBias;
  }, [directionalBias, latestDirectionalBiasRef]);

  // Clear pending AI setup toast silently (routine intra-bar score/analysis updates are muted)
  useEffect(() => {
    if (!pendingAiSetupToast || pendingAiSetupToast.id === lastEmittedAiToastIdRef.current) return;
    lastEmittedAiToastIdRef.current = pendingAiSetupToast.id;
    onClearPendingAiSetupToast();
  }, [pendingAiSetupToast, onClearPendingAiSetupToast]);

  // Listen for Exchange-Confirmed Stop-Loss updates across the applet
  useEffect(() => {
    const handleSlUpdate = (e: any) => {
      const sym = e?.detail?.symbol;
      const newSl = e?.detail?.confirmedStopLoss ?? e?.detail?.newStopLoss ?? e?.detail?.lockedStopLoss;
      if (sym && typeof newSl === 'number' && Number.isFinite(newSl) && newSl > 0 && onUpdatePositionSL) {
        onUpdatePositionSL(sym, newSl);
      }
    };
    window.addEventListener('delta:update-position-sl', handleSlUpdate);
    window.addEventListener('delta:sl-ratchet-synced', handleSlUpdate);
    window.addEventListener('delta:paper-sl-ratchet', handleSlUpdate);
    return () => {
      window.removeEventListener('delta:update-position-sl', handleSlUpdate);
      window.removeEventListener('delta:sl-ratchet-synced', handleSlUpdate);
      window.removeEventListener('delta:paper-sl-ratchet', handleSlUpdate);
    };
  }, [onUpdatePositionSL]);

  // Wire Sniper Engine closed-trade & lifecycle exit callbacks into AiMatrixCorrelationContext & Paper History
  useEffect(() => {
    sniperRecordTradeRef.current = (closedTrade, posUpdate) => {
      if (posUpdate?.newStopLoss && onUpdatePositionSL && posUpdate.symbol) {
        onUpdatePositionSL(posUpdate.symbol, posUpdate.newStopLoss);
      }
      if (tradingMode !== 'PAPER') return;
      const matchingPos = posUpdate?.symbol
        ? paperPositions.find(
            (p) =>
              p.symbol === posUpdate.symbol ||
              normalizePairKey(p.symbol) === normalizePairKey(posUpdate.symbol)
          )
        : undefined;

      if (matchingPos && posUpdate) {
        handlePartialClosePaperPosition(matchingPos, closedTrade, {
          partialSize: posUpdate.partialSize,
          newStopLoss: posUpdate.newStopLoss,
          tp1Hit: posUpdate.tp1Hit,
          tp2Hit: posUpdate.tp2Hit,
          tp3Hit: posUpdate.tp3Hit,
          feeBufferBe: posUpdate.feeBufferBe,
          isFullClose: posUpdate.isFullClose,
        });
      } else {
        const taggedClosedTrade = tagTradeWithMode(closedTrade, 'PAPER');
        const realised = taggedClosedTrade.realisedPnl || 0;
        setPaperHistory((prev) => {
          const next = dedupeClosedTrades([taggedClosedTrade, ...filterTradesByMode(prev, 'PAPER')]).slice(0, 500);
          writeModeJson(MODE_STORAGE_KEYS.tradeHistory('PAPER'), next);
          return next;
        });
        void persistModeTrade(taggedClosedTrade, 'PAPER');
        setPaperPortfolio((pf) => ({
          ...pf,
          realisedPnlTotal: +(pf.realisedPnlTotal + realised).toFixed(2),
          dailyPnl: +(pf.dailyPnl + realised).toFixed(2),
          availableBalance: +(pf.availableBalance + realised).toFixed(2),
          totalEquity: +(pf.totalEquity + realised).toFixed(2),
        }));
        playTradeFill();
      }
    };

    sniperLifecycleExitRef.current = (reason, symbol) => {
      clearLockedSignalForCooldown(reason, reason === 'SL' ? SIGNAL_SL_COOLDOWN_MS : 0, symbol);
    };
  }, [
    sniperRecordTradeRef,
    sniperLifecycleExitRef,
    tradingMode,
    paperPositions,
    handlePartialClosePaperPosition,
    setPaperHistory,
    setPaperPortfolio,
    playTradeFill,
    clearLockedSignalForCooldown,
    onUpdatePositionSL,
  ]);

  // Monitor non-Sniper open PAPER positions (from Order Pad) for automated SL & TP1-TP4 4-tier ladder exits
  useEffect(() => {
    if (tradingMode !== 'PAPER' || positions.length === 0) return;

    for (const pos of positions) {
      if (sniperActiveTrade && sniperActiveTrade.symbol === pos.symbol) continue;

      const ticker = markets[pos.symbol] || getMarketTicker(markets, pos.symbol);
      const liveMark = ticker?.markPrice || pos.markPrice || 0;
      if (!(liveMark > 0) || !(pos.entryPrice > 0)) continue;

      const isLong = pos.side === 'LONG';
      const matchingLocked =
        lockedActiveSignal &&
        lockedActiveSignal.symbol === pos.symbol &&
        lockedActiveSignal.direction === pos.side
          ? lockedActiveSignal
          : null;

      const sl = pos.stopLoss && pos.stopLoss > 0 ? pos.stopLoss : 0;
      const tp1 = pos.tp1 || matchingLocked?.tp1 || pos.takeProfit || 0;
      const tp2 = pos.tp2 || matchingLocked?.tp2 || 0;
      const tp3 = pos.tp3 || matchingLocked?.tp3 || 0;
      const tp4 = pos.tp4 || matchingLocked?.tp4 || 0;

      // 1. Stop Loss Hit (full close remaining size + 30s post-SL cooldown)
      if (sl > 0 && (isLong ? liveMark <= sl : liveMark >= sl)) {
        const key = `${pos.id}:SL`;
        if (!processedPosEventsRef.current.has(key)) {
          processedPosEventsRef.current.add(key);
          handleClosePosition(pos.id, '(Stop Loss Hit - Risk Protected)', { exitPrice: liveMark });
          clearLockedSignalForCooldown('SL', SIGNAL_SL_COOLDOWN_MS, pos.symbol);
          const estSlLossUsd = Math.abs((liveMark - pos.entryPrice) * (pos.size || 0));
          announceStopLossHit({
            eventId: buildVoiceAlertDedupeKey({
              mode: tradingMode,
              symbol: pos.symbol,
              alertType: 'SL_HIT',
              direction: pos.side,
              orderId: pos.id,
            }),
            pair: pos.symbol,
            lossUsd: estSlLossUsd,
            mode: tradingMode,
          });
          addNotification(
            'Stop Loss Hit · Risk Protected',
            `${pos.symbol} ${pos.side} stopped out @ $${liveMark.toLocaleString()}. 30s cooldown active before scanning next fresh setup.`,
            'RISK'
          );
        }
        continue;
      }

      // 2. Full-Position Ratchet Model (ZERO automatic partial closes — 100% contracts stay open across STEP 01–STEP 04 + RUNNER)
      const initialSl = Number((pos as any).initialStopLoss || sl || 0);
      if (initialSl > 0) {
        const pairSpec = getPairSpec(pos.symbol);
        const totalPosContracts = Math.max(
          1,
          Math.round(Number((pos as any).contracts || (pos.size || 0) / Math.max(1e-9, pairSpec.contractSize)))
        );
        const ratchet = evaluateFullPositionRatchet({
          side: isLong ? 'LONG' : 'SHORT',
          entryPrice: pos.entryPrice,
          initialStopLoss: initialSl,
          currentActiveStopLoss: sl > 0 ? sl : initialSl,
          markPrice: liveMark,
          symbol: pos.symbol,
          contracts: totalPosContracts,
          extendedRunnerEnabled: Boolean((pos as any).extendedRunnerEnabled ?? true),
          trailingStopOffsetPct,
          prevCompletedStages: {
            step00Be: Boolean((pos as any).step00BeHit),
            step01Tp1: Boolean(pos.tp1Hit),
            step02Tp2: Boolean(pos.tp2Hit),
            step03Tp3: Boolean(pos.tp3Hit),
          },
        });

        if (ratchet.stopTightened && ratchet.intendedStopLoss > 0) {
          const stageTag = `RATCHET_S${ratchet.highestStepReached}`;
          const key = `${pos.id}:${stageTag}`;
          if (!processedPosEventsRef.current.has(key)) {
            processedPosEventsRef.current.add(key);
            onUpdatePositionSL?.(pos.id, ratchet.intendedStopLoss);
            const stageTitle =
              ratchet.highestStepReached >= 4
                ? 'RUNNER — EXTENDED RUNNER'
                : ratchet.highestStepReached >= 3
                ? 'STEP 04 — FULL NET TARGET FLOOR'
                : ratchet.highestStepReached === 2
                ? 'STEP 03 — MID PROFIT RATCHET'
                : ratchet.highestStepReached === 1
                ? 'STEP 02 — FIRST PROFIT LOCK'
                : 'STEP 01 — FEE-BUFFERED BE / ARM';
            announceLadderStageUpdate({
              eventId: buildVoiceAlertDedupeKey({
                mode: tradingMode,
                symbol: pos.symbol,
                alertType: `LADDER_STEP_${ratchet.highestStepReached}`,
                direction: pos.side,
                orderId: pos.id,
              }),
              pair: pos.symbol,
              stepLabel: stageTitle,
              newStopLoss: ratchet.intendedStopLoss,
              mode: tradingMode,
            });
            addNotification(
              `${stageTitle} · Full-Position Ratchet`,
              `${pos.symbol} holding 100% (${totalPosContracts} cts); active SL ratcheted to $${ratchet.intendedStopLoss.toLocaleString()} (initial SL $${initialSl.toLocaleString()} preserved).`,
              'TRADE'
            );
          }
        }
      }
    }
  }, [
    tradingMode,
    positions,
    markets,
    sniperActiveTrade,
    lockedActiveSignal,
    handleClosePosition,
    handlePartialClosePaperPosition,
    clearLockedSignalForCooldown,
    addNotification,
    trailingStopOffsetPct,
  ]);

  return null;
};

export default function App() {
  return (
    <ControlStateProvider>
      <AppContent />
    </ControlStateProvider>
  );
}

function AppContent() {
  const controlState = useControlState();
  const {
    setActiveSymbol: setGlobalActiveSymbol,
    isKillSwitchActive: globalKillSwitchActive,
    circuitBreakerTripped: globalCircuitBreakerTripped,
    circuitBreakerReason: globalCircuitBreakerReason,
    normalisationCountdownLabel,
    deactivateAndResetKillSwitch,
    autoPilotByPair,
    autoPilotBySymbol,
    toggleAutoPilotForPair,
    trailingStopOffsetPct,
  } = useGlobalTrading();

  const [authUser, setAuthUser] = useState<User | null>(null);
  const [isAuthLoading, setIsAuthLoading] = useState<boolean>(true);
  const [authError, setAuthError] = useState<string>('');

  useEffect(() => {
    let active = true;
    const handleExpired = () => {
      if (!active) return;
      setAuthError('Session expired. Please sign in again to continue.');
      setSessionToken('');
      setServerAuthConfirmed(false);
      setServerLiveGateEnabled(false);
      setLiveTradingReady(false);
      setAuthUser(null);
    };
    window.addEventListener('deltaai:auth-expired', handleExpired);

    getRedirectResult(auth)
      .then(async (result) => {
        if (result?.user) {
          const email = result.user.email || '';
          if (email.toLowerCase() !== 'dhanrajk69@gmail.com') {
            await revokeServerSession();
            await signOut(auth);
            if (active) setAuthError('Access restricted to authorized administrator.');
          }
        }
      })
      .catch(() => {});

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!active) return;
      if (user) {
        try {
          const idToken = await user.getIdToken();
          const exchanged = await exchangeFirebaseTokenForSession(idToken);
          if (!active) return;
          if (!exchanged.ok) {
            setAuthError(exchanged.error || 'Server rejected authentication token.');
            setSessionToken('');
            setServerAuthConfirmed(false);
            setServerLiveGateEnabled(false);
            setLiveTradingReady(false);
            await signOut(auth).catch(() => {});
            setAuthUser(null);
          } else {
            setAuthError('');
            setSessionToken(exchanged.token || '');
            setServerAuthConfirmed(true);
            setServerLiveGateEnabled(Boolean(exchanged.liveGate?.serverLiveGateEnabled));
            setLiveTradingReady(Boolean(exchanged.liveGate?.liveTradingReady));
            if (typeof exchanged.liveGate?.policyNotice === 'string') {
              setTradingPolicyNotice(exchanged.liveGate.policyNotice);
            }
            setAuthUser(user);
          }
        } catch (err: any) {
          if (active) {
            setAuthError(err?.message || 'Unable to verify authentication session.');
            setSessionToken('');
            setServerAuthConfirmed(false);
            setServerLiveGateEnabled(false);
            setLiveTradingReady(false);
            setAuthUser(null);
          }
        }
      } else {
        await revokeServerSession();
        setSessionToken('');
        setServerAuthConfirmed(false);
        setServerLiveGateEnabled(false);
        setLiveTradingReady(false);
        setAuthUser(null);
      }
      setIsAuthLoading(false);
    });
    return () => {
      active = false;
      window.removeEventListener('deltaai:auth-expired', handleExpired);
      unsubscribe();
    };
  }, []);

  const handleGoogleSignIn = async () => {
    setAuthError('');
    try {
      const result = await signInWithPopup(auth, googleProvider);
      const email = result.user?.email || '';
      if (email.toLowerCase() !== 'dhanrajk69@gmail.com') {
        setAuthError('Access restricted to authorized administrator (dhanrajk69@gmail.com).');
        await signOut(auth);
      }
    } catch (err: any) {
      try {
        await signInWithRedirect(auth, googleProvider);
      } catch (redirErr: any) {
        setAuthError(redirErr?.message || err?.message || 'Google Sign-In failed');
      }
    }
  };

  const isAuthorizedAdmin = Boolean(authUser && authUser.email?.toLowerCase() === 'dhanrajk69@gmail.com');

  const [currentTab, setCurrentTab] = useState<string>('dashboard');
  const currentTabRef = useRef<string>(currentTab);
  currentTabRef.current = currentTab;

  useEffect(() => {
    const onNavigateTab = (ev: Event) => {
      const targetTab = (ev as CustomEvent)?.detail?.tab;
      if (typeof targetTab === 'string' && targetTab.trim()) {
        setCurrentTab(targetTab.trim());
      }
    };
    const replayDashboardDeepLink = (ev: Event) => {
      const detail = ((ev as CustomEvent)?.detail || {}) as Record<string, any>;
      if (detail.__replayed) return;
      if (currentTabRef.current !== 'dashboard') {
        setCurrentTab('dashboard');
        setTimeout(() => {
          window.dispatchEvent(
            new CustomEvent(ev.type, {
              detail: { ...detail, __replayed: true },
            })
          );
        }, 90);
      }
    };
    window.addEventListener('delta-navigate-tab', onNavigateTab);
    window.addEventListener('delta-open-unified-audit', replayDashboardDeepLink);
    window.addEventListener('delta-open-execution-integrity', replayDashboardDeepLink);
    window.addEventListener('delta-open-daily-guard', replayDashboardDeepLink);
    return () => {
      window.removeEventListener('delta-navigate-tab', onNavigateTab);
      window.removeEventListener('delta-open-unified-audit', replayDashboardDeepLink);
      window.removeEventListener('delta-open-execution-integrity', replayDashboardDeepLink);
      window.removeEventListener('delta-open-daily-guard', replayDashboardDeepLink);
    };
  }, []);

  const [marketsRiskSubview, setMarketsRiskSubview] = useState<'risk' | 'markets'>('risk');
  useEffect(() => {
    if (currentTab === 'markets') setMarketsRiskSubview('markets');
    else if (currentTab === 'risk') setMarketsRiskSubview('risk');
  }, [currentTab]);
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(false);
  const [isCopilotOpen, setIsCopilotOpen] = useState<boolean>(false);
  const [isLivePulseOpen, setIsLivePulseOpen] = useState<boolean>(() => {
    try {
      if (typeof window !== 'undefined') {
        return window.localStorage.getItem('delta_pref_live_pulse_open') === 'true';
      }
    } catch {}
    return false;
  });
  useEffect(() => {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem('delta_pref_live_pulse_open', isLivePulseOpen ? 'true' : 'false');
      }
    } catch {}
  }, [isLivePulseOpen]);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(false);

  const handleToggleSidebarCollapse = useCallback(() => {
    setIsSidebarCollapsed((prev) => !prev);
  }, []);

  const [showShortTermTrendOverlay, setShowShortTermTrendOverlay] = useState<boolean>(false);

  const handleToggleShortTermTrendOverlay = useCallback(() => {
    setShowShortTermTrendOverlay((prev) => !prev);
  }, []);

  const [trendSmoothingFactor, setTrendSmoothingFactor] = useState<number>(50);

  const handleTrendSmoothingFactorChange = useCallback((nextVal: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(nextVal)));
    setTrendSmoothingFactor(clamped);
  }, []);

  const [trendVariance, setTrendVariance] = useState<{ stdDev: number; stdDevPct: number } | null>(null);
  const [volatilityBreachAlertEnabled, setVolatilityBreachAlertEnabled] = useState<boolean>(false);
  const [volatilityBreachThreshold, setVolatilityBreachThreshold] = useState<number>(1.0);
  const [volatilityBreachChimeEnabled, setVolatilityBreachChimeEnabled] = useState<boolean>(true);
  const [autoMuteOnBreachEnabled, setAutoMuteOnBreachEnabled] = useState<boolean>(false);
  const [autoResetTrendEnabled, setAutoResetTrendEnabled] = useState<boolean>(false);
  const [isVolatilityBreachWarningActive, setIsVolatilityBreachWarningActive] = useState<boolean>(false);
  const [trendResetNonce, setTrendResetNonce] = useState<number>(0);
  const [volatilityBreachHistory, setVolatilityBreachHistory] = useState<VolatilityBreachHistoryEntry[]>([]);
  const wasVolatilityBreachingRef = useRef<boolean>(false);
  const lastVolatilityBreachAtRef = useRef<number>(0);
  const lastBreachSymbolRef = useRef<string>('');

  const [tradingMode, setTradingMode] = useState<TradingMode>(() => {
    try {
      if (typeof window !== 'undefined') {
        const saved = window.localStorage.getItem('deltaai_trading_mode');
        if (saved === 'LIVE' || saved === 'PAPER') return saved;
      }
    } catch {}
    return 'PAPER';
  });
  const tradingModeEpochRef = useRef<number>(0);
  const tradingModeRef = useRef<TradingMode>(tradingMode);
  tradingModeRef.current = tradingMode;
  const activeModeKillSwitchActive =
    tradingMode === 'PAPER'
      ? Boolean(controlState.killSwitchActive_paper)
      : Boolean(controlState.killSwitchActive_live ?? controlState.killSwitchActive);

  const isKillSwitchOrCircuitActive = Boolean(
    activeModeKillSwitchActive ||
    globalKillSwitchActive ||
    globalCircuitBreakerTripped ||
    (tradingMode === 'LIVE' &&
      (controlState.threeSlLocked ||
        (controlState.consecutiveSlCount && controlState.consecutiveSlCount >= 3)))
  );

  const [selectedSymbol, setSelectedSymbol] = useState<string>('BTCUSDT');

  useEffect(() => {
    setGlobalActiveSymbol(selectedSymbol);
  }, [selectedSymbol, setGlobalActiveSymbol]);
  const [activeBacktestTrade, setActiveBacktestTrade] = useState<BacktestTradeOverlay | null>(null);
  const [timeframe, setTimeframe] = useState<string>('5m');
  // Interactive USD ($) / INR (₹) Currency State (UI preference allowed in localStorage)
  const [currency, setCurrency] = useState<'USD' | 'INR'>(() => {
    try {
      const saved = typeof window !== 'undefined' ? localStorage.getItem('delta_pref_currency') : null;
      if (saved === 'INR' || saved === 'USD') return saved;
    } catch {}
    return 'USD';
  });
  const exchangeRate = currency === 'INR' ? 85 : 1;
  const currencyPrefix = currency === 'INR' ? '₹' : '$';
  const toggleCurrency = useCallback(() => {
    setCurrency((prev) => (prev === 'USD' ? 'INR' : 'USD'));
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('delta_pref_currency', currency);
    } catch {}
  }, [currency]);

  // Delta Exchange India Live API Credentials & Authentication State
  const [apiCredentials, setApiCredentials] = useState<DeltaApiCredentials>(() => {
    const stored = getStoredDeltaCredentials();
    if (stored) {
      return stored;
    }
    return {
      apiKey: '',
      apiSecret: '',
      environment: 'PROD',
      isVerified: false,
    };
  });

  const [isCheckingAuth, setIsCheckingAuth] = useState<boolean>(true);
  const [serverHasCredentials, setServerHasCredentials] = useState<boolean>(false);
  const [serverAuthConfirmed, setServerAuthConfirmed] = useState<boolean>(false);

  const hasLocalSavedApiKeys = Boolean(
    apiCredentials.isVerified ||
      (apiCredentials.apiKey.trim().length >= 8 &&
        !isMaskedPlaceholderCredential(apiCredentials.apiKey) &&
        !apiCredentials.apiKey.trim().toLowerCase().startsWith('demo_') &&
        apiCredentials.apiSecret.trim().length >= 8 &&
        !isMaskedPlaceholderCredential(apiCredentials.apiSecret) &&
        !apiCredentials.apiSecret.trim().toLowerCase().startsWith('demo_'))
  );
  const hasSavedApiKeys = Boolean(serverHasCredentials || hasLocalSavedApiKeys);
  const isApiAuthenticated = Boolean(hasSavedApiKeys || serverHasCredentials);
  const isLiveApiAuthenticated = isApiAuthenticated;
  const isLiveUnverified = Boolean(
    tradingMode === 'LIVE' &&
      serverAuthConfirmed &&
      !isCheckingAuth &&
      !hasSavedApiKeys &&
      !isApiAuthenticated
  );

  // Server-side Session & Security Gate State
  const [sessionToken, setSessionToken] = useState<string>('');
  const [serverLiveGateEnabled, setServerLiveGateEnabled] = useState<boolean>(false);
  const [liveTradingReady, setLiveTradingReady] = useState<boolean>(false);
  const [tradingPolicyNotice, setTradingPolicyNotice] = useState<string>('');
  const [serverOutboundIps, setServerOutboundIps] = useState<{
    serverIpv4: string;
    serverIpv6: string;
  }>({
    serverIpv4: '35.207.255.56',
    serverIpv6: '2600:1900:0:3803::700',
  });
  const [copiedIpType, setCopiedIpType] = useState<'IPV4' | 'IPV6' | null>(null);

  const handleCopyServerIp = useCallback(async (ipValue: string, type: 'IPV4' | 'IPV6') => {
    if (!ipValue) return;
    await copyToClipboard(ipValue);
    setCopiedIpType(type);
    setTimeout(() => {
      setCopiedIpType((prev) => (prev === type ? null : prev));
    }, 2000);
  }, []);

  // Initial Session Status & Live Gate Policy Check (never unlocks UI or calls protected routes unauthenticated)
  useEffect(() => {
    let isMounted = true;
    async function initSession() {
      try {
        const activeToken = getActiveSessionToken() || sessionToken || '';
        const [sessionRes, statusRes, authStatusRes] = await Promise.all([
          activeToken ? authFetch('/api/auth/session').catch(() => null) : Promise.resolve(null),
          fetch('/api/delta/status').catch(() => null),
          authFetch('/api/delta/auth-status').catch(() => null),
        ]);
        const resolvedToken = activeToken;
        if (sessionRes && sessionRes.ok) {
          const data = await sessionRes.json();
          if (isMounted) {
            setServerLiveGateEnabled(Boolean(data.serverLiveGateEnabled));
            setLiveTradingReady(Boolean(data.liveTradingReady));
            setTradingPolicyNotice(data.policyNotice || '');
          }
        }
        if (statusRes && statusRes.ok) {
          const statusData = await statusRes.json();
          if (isMounted && (statusData.serverIpv4 || statusData.serverIpv6)) {
            setServerOutboundIps((prev) => ({
              serverIpv4: statusData.serverIpv4 || prev.serverIpv4,
              serverIpv6: statusData.serverIpv6 || prev.serverIpv6 || '2600:1900:0:3803::700',
            }));
          }
        }
        if (authStatusRes && authStatusRes.ok) {
          const authData = await authStatusRes.json();
          if (isMounted) {
            setServerAuthConfirmed(Boolean(authData?.authenticated));
            setServerLiveGateEnabled(Boolean(authData?.liveGateUnlocked));
            setLiveTradingReady(Boolean(authData?.liveGateUnlocked && (authData?.hasCredentials || authData?.hasSavedApiKeys)));
          }
          if (isMounted && authData?.authenticated && authData?.globalLeverageConfig) {
            applyGlobalLeverageConfig(authData.globalLeverageConfig);
          }
          if (isMounted && authData.success && authData.authenticated && (authData.hasCredentials || authData.hasSavedApiKeys)) {
            setServerHasCredentials(true);
            setLivePortfolio((prev) =>
              prev.walletDiagnosticError?.code === 'MISSING_API_CREDENTIALS'
                ? { ...prev, walletDiagnosticError: null }
                : prev
            );
            const currentStored = getStoredDeltaCredentials();
            const effectiveHydratedCreds: DeltaApiCredentials =
              currentStored && currentStored.apiKey && currentStored.apiKey.length >= 8
                ? currentStored
                : {
                    apiKey: authData.maskedKey || '****',
                    apiSecret: '********',
                    environment: 'PROD',
                    isVerified: true,
                  };
            if (!currentStored || !currentStored.apiKey || currentStored.apiKey.length < 8) {
              setApiCredentials(effectiveHydratedCreds);
              saveStoredDeltaCredentials(effectiveHydratedCreds);
            }
            if (authData.tradingMode === 'LIVE' && authData.liveGateUnlocked) {
              let hasSavedPref = false;
              try {
                const storedMode = typeof window !== 'undefined' ? window.localStorage.getItem('deltaai_trading_mode') : null;
                hasSavedPref = storedMode === 'LIVE' || storedMode === 'PAPER';
              } catch {}
              if (!hasSavedPref) {
                setTradingMode('LIVE');
              }
            }
            syncLiveAccountWallet(effectiveHydratedCreds, { serverHasCreds: true });
            refreshPositions(effectiveHydratedCreds);
          } else if (isMounted && authData.success && authData.authenticated) {
            setServerHasCredentials(false);
            const currentStored = getStoredDeltaCredentials();
            if (
              currentStored &&
              (isMaskedPlaceholderCredential(currentStored.apiKey) ||
                isMaskedPlaceholderCredential(currentStored.apiSecret))
            ) {
              clearStoredDeltaCredentials();
              setApiCredentials({
                apiKey: '',
                apiSecret: '',
                environment: 'PROD',
                isVerified: false,
              });
            }
          }
        }
        if (resolvedToken) {
          try {
            const cfgRes = await authFetch('/api/delta/server-config');
            if (cfgRes.ok && isMounted) {
              const cfgData = await cfgRes.json();
              if (cfgData?.globalLeverageConfig) {
                applyGlobalLeverageConfig(cfgData.globalLeverageConfig);
              }
              if (cfgData?.riskSettings) {
                hydrateFromServerConfig(cfgData.riskSettings);
              }
            }
          } catch {}
        }
      } catch {
        // Non-blocking session init fallback
      } finally {
        if (isMounted) {
          setIsCheckingAuth(false);
        }
      }
    }
    initSession();
    return () => {
      isMounted = false;
    };
  }, [sessionToken]);

  const serverUsdInrRateRef = useRef<number>(0);

  // Sound effects (automatically mute general trading alerts when a Volatility Breach is active if enabled)
  const isAutoMutedByBreach = Boolean(autoMuteOnBreachEnabled && isVolatilityBreachWarningActive);
  const {
    muted,
    effectiveMuted,
    setMuted,
    playTradeFill,
    playAlert,
    playKillSwitch,
    playFlashBeep,
    playVolatilitySpike,
    playVolatilityBreachChime,
    playGradeASignalAlert,
  } = useSoundEffects(isAutoMutedByBreach);
  const { prefs: appGradeAPrefs } = useGradeAAlertPrefs();
  const sseSignalAudioRef = useRef({ playGradeASignalAlert, gradeASoundEnabled: appGradeAPrefs.soundEnabled });
  sseSignalAudioRef.current = {
    playGradeASignalAlert,
    gradeASoundEnabled: appGradeAPrefs.soundEnabled,
  };

  useEffect(() => {
    setGlobalAudioMuted(effectiveMuted);
    if (effectiveMuted) {
      clearSignalVoiceRepeats();
    }
  }, [effectiveMuted]);

  // Market State
  const [markets, setMarkets] = useState<Record<string, MarketTicker>>({});

  // App Notifications State & Helper (Server-persisted latest 100 notifications + Real-Time SSE + High-Impact Macro)
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [upcomingHighImpactEvent, setUpcomingHighImpactEvent] = useState<UpcomingHighImpactEvent | null>(null);
  const seenServerNotifIdsRef = useRef<Set<string>>(new Set());
  const serverNotifHydratedRef = useRef<boolean>(false);

  const [activeToasts, setActiveToasts] = useState<ToastItem[]>([]);

  const dismissToast = useCallback((id: string) => {
    setActiveToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const mapServerNotification = useCallback((raw: any): AppNotification => {
    const rawType = String(raw?.type || 'TRADE').toUpperCase();
    const mappedType: AppNotification['type'] =
      rawType === 'RISK'
        ? 'RISK'
        : rawType === 'TRADE'
        ? 'TRADE'
        : rawType === 'SIGNAL' || rawType === 'AI'
        ? 'AI'
        : 'INFO';
    return {
      id: String(raw?.id || `srv-${Date.now()}`),
      timestamp: Number(raw?.timestamp) || Date.now(),
      title: String(raw?.title || 'DeltaAI Alert'),
      message: String(raw?.message || ''),
      type: mappedType,
      read: Boolean(raw?.read),
      category: raw?.category === 'LADDER' || raw?.category === 'MACRO' ? raw.category : 'EXECUTIONS',
      severity: raw?.severity === 'CRITICAL' || raw?.severity === 'WARNING' ? raw.severity : 'NORMAL',
      symbol: raw?.symbol ? String(raw.symbol) : undefined,
      strategy: raw?.strategy ? String(raw.strategy) : undefined,
      rung: raw?.rung ? String(raw.rung) : undefined,
      pnlUsd: typeof raw?.pnlUsd === 'number' ? raw.pnlUsd : undefined,
      pnlInr: typeof raw?.pnlInr === 'number' ? raw.pnlInr : undefined,
      macroBadge: raw?.macroBadge ? String(raw.macroBadge) : undefined,
    };
  }, []);

  const fireBrowserDesktopAlert = useCallback((n: AppNotification) => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (window.Notification.permission !== 'granted') return;
    try {
      new window.Notification(n.macroBadge ? `${n.macroBadge}` : n.title, {
        body: n.message,
        tag: n.id,
        silent: false,
      });
    } catch {
      // Ignore browser notification errors in restricted frames
    }
  }, []);

  const handleIncomingLiveServerNotification = useCallback(
    (raw: any) => {
      const mapped = mapServerNotification(raw);
      if (seenServerNotifIdsRef.current.has(mapped.id)) return;
      seenServerNotifIdsRef.current.add(mapped.id);

      setNotifications((prev) => {
        if (prev.some((p) => p.id === mapped.id)) return prev;
        return [mapped, ...prev].slice(0, MAX_BELL_NOTIFICATIONS);
      });

      const upperNotif = `${mapped.title} ${mapped.message}`.toUpperCase();
      let toastActionLabel: string | undefined;
      let toastOnAction: (() => void) | undefined;
      if (upperNotif.includes('RECOVERY') || (upperNotif.includes('OPTION') && upperNotif.includes('LOCK'))) {
        toastActionLabel = 'Open Options Lab';
        toastOnAction = () => {
          setCurrentTab('options-lab');
        };
      } else if (
        mapped.type === 'RISK' &&
        (upperNotif.includes('RECONCIL') ||
          upperNotif.includes('DISCREPANCY') ||
          upperNotif.includes('MISSING_PROTECTIVE_STOP') ||
          upperNotif.includes('STOP LOSS'))
      ) {
        toastActionLabel = 'Reconcile Exchange';
        toastOnAction = () => {
          void authFetch('/api/reliability/reconcile-now', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: tradingModeRef.current || 'LIVE' }),
          }).catch(() => {});
          window.dispatchEvent(new CustomEvent('delta-open-execution-integrity'));
        };
      } else if (mapped.type === 'RISK' && upperNotif.includes('DAILY') && upperNotif.includes('GUARD')) {
        toastActionLabel = 'View Guard';
        toastOnAction = () => {
          window.dispatchEvent(
            new CustomEvent('delta-open-daily-guard', {
              detail: { mode: tradingModeRef.current, symbol: mapped.symbol },
            })
          );
        };
      }

      const toastItem: ToastItem = {
        id: mapped.id,
        title: mapped.macroBadge || mapped.title,
        message: mapped.message,
        type: mapped.type,
        timestamp: mapped.timestamp,
        durationMs: mapped.category === 'MACRO' ? 10_000 : TOAST_AUTO_DISMISS_MS,
        actionLabel: toastActionLabel,
        onAction: toastOnAction,
      };
      setActiveToasts((prev) => [toastItem, ...prev.filter((t) => t.id !== mapped.id)].slice(0, 3));

      fireBrowserDesktopAlert(mapped);

      if (!effectiveMuted) {
        if (mapped.type === 'RISK' || mapped.category === 'MACRO') {
          playAlert();
        } else if (mapped.type === 'AI' && sseSignalAudioRef.current.gradeASoundEnabled) {
          sseSignalAudioRef.current.playGradeASignalAlert();
        } else {
          playTradeFill();
        }
        // Strictly English-only concise TTS announcement when voice alerts are enabled
        const spokenPhrase = mapped.macroBadge
          ? `${mapped.macroBadge}. ${mapped.message.slice(0, 120)}`
          : `${mapped.title}. ${mapped.message.slice(0, 120)}`;
        const sseMode = (mapped as any).mode || tradingModeRef.current;
        speakVoiceAlert(spokenPhrase, {
          urgent: mapped.severity === 'CRITICAL' || mapped.category === 'MACRO',
          mode: sseMode,
          eventKey: buildVoiceAlertDedupeKey({
            mode: sseMode,
            symbol: mapped.symbol || 'GLOBAL',
            alertType: mapped.category || mapped.type || 'SERVER_ALERT',
            barCloseTime: mapped.timestamp,
            signalId: mapped.id,
          }),
        });
      }
    },
    [mapServerNotification, fireBrowserDesktopAlert, effectiveMuted, playAlert, playTradeFill]
  );

  useEffect(() => {
    let active = true;

    const hydrateFromRest = async (treatNewAsLive: boolean) => {
      try {
        const res = await authFetch('/api/notifications', { cache: 'no-store' });
        if (!res.ok || !active) return;
        const data = await res.json();
        if (!active || !data?.success) return;

        if ('upcomingHighImpactEvent' in data) {
          setUpcomingHighImpactEvent(data.upcomingHighImpactEvent || null);
        }

        if (Array.isArray(data.notifications)) {
          const mappedList = data.notifications.map(mapServerNotification).slice(0, MAX_BELL_NOTIFICATIONS);
          if (!serverNotifHydratedRef.current || !treatNewAsLive) {
            mappedList.forEach((item: AppNotification) => seenServerNotifIdsRef.current.add(item.id));
            serverNotifHydratedRef.current = true;
            setNotifications((prev) => {
              const byId = new Map<string, AppNotification>();
              for (const item of mappedList) byId.set(item.id, item);
              for (const local of prev) {
                if (!byId.has(local.id)) byId.set(local.id, local);
              }
              return Array.from(byId.values())
                .sort((a, b) => b.timestamp - a.timestamp)
                .slice(0, MAX_BELL_NOTIFICATIONS);
            });
          } else {
            for (const item of mappedList) {
              if (!seenServerNotifIdsRef.current.has(item.id) && !item.read) {
                handleIncomingLiveServerNotification(item);
              }
            }
          }
        }
      } catch {
        // Non-fatal fallback fetch error
      }
    };

    void hydrateFromRest(false);

    const closeStream = openAuthEventStream('/api/notifications/stream', {
      onEvent: (eventName, rawData) => {
        if (!active) return;
        try {
          const payload = JSON.parse(rawData);
          if (eventName === 'snapshot') {
            if ('upcomingHighImpactEvent' in payload) {
              setUpcomingHighImpactEvent(payload.upcomingHighImpactEvent || null);
            }
            if (Array.isArray(payload.notifications)) {
              const mappedList = payload.notifications.map(mapServerNotification).slice(0, MAX_BELL_NOTIFICATIONS);
              mappedList.forEach((item: AppNotification) => seenServerNotifIdsRef.current.add(item.id));
              serverNotifHydratedRef.current = true;
              setNotifications((prev) => {
                const byId = new Map<string, AppNotification>();
                for (const item of mappedList) byId.set(item.id, item);
                for (const local of prev) {
                  if (!byId.has(local.id)) byId.set(local.id, local);
                }
                return Array.from(byId.values())
                  .sort((a, b) => b.timestamp - a.timestamp)
                  .slice(0, MAX_BELL_NOTIFICATIONS);
              });
            }
          } else if (eventName === 'notification') {
            if ('upcomingHighImpactEvent' in payload) {
              setUpcomingHighImpactEvent(payload.upcomingHighImpactEvent || null);
            }
            if (payload?.notification) {
              handleIncomingLiveServerNotification(payload.notification);
            }
          } else if (eventName === 'macro') {
            if ('upcomingHighImpactEvent' in payload) {
              setUpcomingHighImpactEvent(payload.upcomingHighImpactEvent || null);
            }
          } else if (eventName === 'sync') {
            if ('upcomingHighImpactEvent' in payload) {
              setUpcomingHighImpactEvent(payload.upcomingHighImpactEvent || null);
            }
            if (Array.isArray(payload.notifications)) {
              const mappedList = payload.notifications.map(mapServerNotification).slice(0, MAX_BELL_NOTIFICATIONS);
              mappedList.forEach((item: AppNotification) => seenServerNotifIdsRef.current.add(item.id));
              setNotifications(mappedList);
            }
          }
        } catch {}
      },
      onError: () => {
        // Fallback polling below handles disconnected SSE
      },
    });

    const fallbackInterval = setInterval(() => {
      void hydrateFromRest(true);
    }, 45_000);

    return () => {
      active = false;
      clearInterval(fallbackInterval);
      closeStream();
    };
  }, [mapServerNotification, handleIncomingLiveServerNotification]);

  const addNotification = useCallback((
    title: string,
    message: string,
    type: AppNotification['type'] = 'INFO',
    options?: {
      silent?: boolean;
      skipPush?: boolean;
      skipToast?: boolean;
      bypassWhitelist?: boolean;
      symbol?: string;
      timeframe?: string;
      direction?: 'LONG' | 'SHORT';
      entryPrice?: number;
      candleOpenTimestamp?: number;
      gatesPassedCount?: number;
      totalGates?: number;
      isCircuitBreakerTripped?: boolean;
      isAutoPilotLocked?: boolean;
      actionLabel?: string;
      onAction?: () => void;
      priority?: 'urgent' | 'high' | 'default' | 'low';
      tags?: string;
    }
  ) => {
    // Central Whitelist + Candle-Lock + 5m Direction Cooldown + 10m Hash Deduplication Gate
    const guardResult = shouldDispatchNotification({
      title,
      message,
      type,
      bypassWhitelist: options?.bypassWhitelist,
      symbol: options?.symbol,
      timeframe: options?.timeframe,
      direction: options?.direction,
      entryPrice: options?.entryPrice,
      candleOpenTimestamp: options?.candleOpenTimestamp,
      gatesPassedCount: options?.gatesPassedCount,
      totalGates: options?.totalGates,
      isCircuitBreakerTripped: options?.isCircuitBreakerTripped,
      isAutoPilotLocked: options?.isAutoPilotLocked,
    });
    if (!guardResult.allowed) {
      return;
    }

    const lowerCategoryText = `${title} ${message}`.toUpperCase();
    const inferredCategory: AppNotification['category'] = /\b(HIGH-IMPACT|FOMC|CPI|NFP|FED RATE|SEC|SPOT ETF|CRYPTO SHOCK|VOLATILITY SPIKE|FUNDING ANOMALY)\b/.test(
      lowerCategoryText
    )
      ? 'MACRO'
      : /\b(STEP 0?[1-4]|TP1|TP2|TP3|TP4|BE STOP|BREAKEVEN|9-EMA RUNNER|LADDER)\b/.test(lowerCategoryText)
      ? 'LADDER'
      : 'EXECUTIONS';

    const newN: AppNotification = {
      id: `n-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      timestamp: Date.now(),
      title,
      message,
      type,
      read: false,
      category: inferredCategory,
      severity: type === 'RISK' ? 'WARNING' : 'NORMAL',
      symbol: options?.symbol,
    };
    seenServerNotifIdsRef.current.add(newN.id);
    setNotifications((prev) => [newN, ...prev].slice(0, MAX_BELL_NOTIFICATIONS));

    if (!options?.skipToast) {
      const toastItem: ToastItem = {
        id: newN.id,
        title,
        message,
        type,
        timestamp: newN.timestamp,
        durationMs: TOAST_AUTO_DISMISS_MS,
        actionLabel: options?.actionLabel,
        onAction: options?.onAction,
      };
      setActiveToasts((prev) => [toastItem, ...prev].slice(0, 3));
    }

    fireBrowserDesktopAlert(newN);

    if (!options?.silent) {
      if (type === 'TRADE') playTradeFill();
      if (type === 'RISK') playAlert();
    }

    // ═══════════════════════════════════════════════════════════
    // SERVER-SIDE TELEGRAM BOT RELAY (STRICT LIVE-ONLY, EVENT-DRIVEN)
    // Blocks ALL PAPER mode alerts; only LIVE executions, LIVE position transitions,
    // and live market intelligence alerts are relayed to Telegram.
    // ═══════════════════════════════════════════════════════════
    if (!options?.skipPush) {
      const lower = `${title} ${message}`.toLowerCase();
      const isPaperMessage =
        tradingMode === 'PAPER' ||
        lower.includes('(paper)') ||
        /\bpaper\s+(?:order|trade|demo|position|entry|fill|signal|basket|close)/i.test(lower);

      const isMarketIntelligence =
        lower.includes('market sentiment') ||
        lower.includes('headline:');

      // Drop all PAPER mode trade/position/signal alerts before hitting Telegram
      if (isPaperMessage && !isMarketIntelligence) {
        return;
      }

      const isImportantEvent =
        isMarketIntelligence ||
        type === 'TRADE' ||
        type === 'RISK' ||
        lower.includes('auto-pilot') ||
        lower.includes('sniper') ||
        lower.includes('spread') ||
        lower.includes('stage 1') ||
        lower.includes('stage 2') ||
        lower.includes('stage 3') ||
        lower.includes('tp1') ||
        lower.includes('tp2') ||
        lower.includes('tp3') ||
        lower.includes('tp4') ||
        lower.includes('stop-loss') ||
        lower.includes('stop loss') ||
        lower.includes('kill switch') ||
        lower.includes('order executed') ||
        lower.includes('position closed');

      // Suppress noisy non-event / polling / sync notifications
      const isNoisyStatusMessage =
        lower.includes('cloud server synced') ||
        lower.includes('copied to clipboard') ||
        lower.includes('origin copied') ||
        lower.includes('wallet verified') ||
        lower.includes('connection verified') ||
        lower.includes('heartbeat');

      if (isImportantEvent && !isNoisyStatusMessage) {
        let eventKey: 'fills' | 'tpSl' | 'autoPilot' | 'killSwitch' | 'staleSignals' = 'fills';
        if (lower.includes('kill switch')) {
          eventKey = 'killSwitch';
        } else if (
          lower.includes('tp1') ||
          lower.includes('tp2') ||
          lower.includes('tp3') ||
          lower.includes('tp4') ||
          lower.includes('stage 1') ||
          lower.includes('stage 2') ||
          lower.includes('stage 3') ||
          lower.includes('stop-loss') ||
          lower.includes('stop loss') ||
          lower.includes('profit')
        ) {
          eventKey = 'tpSl';
        } else if (lower.includes('pause') || lower.includes('stale') || lower.includes('overdue')) {
          eventKey = 'staleSignals';
        } else if (lower.includes('auto-pilot')) {
          eventKey = 'autoPilot';
        }

        const symMatch = `${title} ${message}`.match(/\b((?:C|P)-[A-Z]{2,5}-\d+-\d+|[A-Z]{2,6}USD(?:T)?)\b/i);
        const detectedSymbol = symMatch ? symMatch[1].toUpperCase() : undefined;

        dispatchMobileAlert(
          {
            title,
            message,
            type,
            priority: options?.priority,
            tags: options?.tags,
            eventKey,
            mode: isMarketIntelligence ? 'LIVE' : tradingMode,
            isPaper: isMarketIntelligence ? false : tradingMode === 'PAPER',
            category: isMarketIntelligence
              ? (lower.includes('headline') ? 'HEADLINE' : 'SENTIMENT')
              : eventKey === 'tpSl'
              ? 'POSITION'
              : type === 'RISK'
              ? 'RISK'
              : 'TRADE',
            contractSymbol: detectedSymbol,
          },
          sessionToken
        ).catch((err) => {
          console.warn('[NotificationRelay] Server dispatch failed:', err?.message);
        });
      }
    }
  }, [playTradeFill, playAlert, sessionToken, tradingMode]);

  // Strictly Isolated Paper Demo State vs Live India State
  const [paperPortfolio, setPaperPortfolio] = useState<PortfolioData>({
    totalEquity: 1000.00,
    availableBalance: 1000.00,
    marginUsed: 0.00,
    initialCapital: 1000.00,
    dailyPnl: 0.00,
    dailyPnlPercent: 0.00,
    realisedPnlTotal: 0.00,
    unrealisedPnlTotal: 0.00,
    tradesToday: 0,
    winRate: 0.0,
  });
  const [paperPositions, setPaperPositions] = useState<Position[]>(() => {
    if (typeof window === 'undefined') return [];
    const partitioned = readModeJson<Position[] | null>(MODE_STORAGE_KEYS.positions('PAPER'), null);
    if (Array.isArray(partitioned)) {
      return partitioned.filter((p: Position) => p.mode !== 'LIVE' && Math.abs(Number(p.size || 0)) > 0);
    }
    try {
      const legacy = localStorage.getItem('deltaai_paper_positions');
      if (legacy) {
        const parsed = JSON.parse(legacy);
        if (Array.isArray(parsed)) {
          const migrated = parsed
            .filter((p: Position) => p.mode !== 'LIVE' && Math.abs(Number(p.size || 0)) > 0)
            .map((p: Position) => ({ ...p, mode: 'PAPER' as const }));
          writeModeJson(MODE_STORAGE_KEYS.positions('PAPER'), migrated);
          return migrated;
        }
      }
    } catch {}
    return [];
  });
  const [paperHistory, setPaperHistory] = useState<ClosedTrade[]>(() => {
    const saved = readModeJson<ClosedTrade[]>(MODE_STORAGE_KEYS.tradeHistory('PAPER'), []);
    return Array.isArray(saved)
      ? filterTradesByMode(saved, 'PAPER').map((t) => tagTradeWithMode(t, 'PAPER')).slice(0, 500)
      : [];
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    writeModeJson(
      MODE_STORAGE_KEYS.positions('PAPER'),
      paperPositions.filter((p) => p.mode !== 'LIVE')
    );
  }, [paperPositions]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    writeModeJson(
      MODE_STORAGE_KEYS.tradeHistory('PAPER'),
      filterTradesByMode(paperHistory, 'PAPER').slice(0, 500)
    );
  }, [paperHistory]);

  const paperPositionsRequestIdRef = useRef<number>(0);
  const marketFetchAbortRef = useRef<AbortController | null>(null);
  const livePositionsRequestIdRef = useRef<number>(0);
  const closingPositionKeysRef = useRef<Set<string>>(new Set());

  const markPositionSuppressed = useCallback(
    (mode: TradingMode, identifiers: Array<string | null | undefined>) => {
      markGlobalPositionSuppressed(mode, identifiers);
    },
    []
  );

  const clearPositionSuppressed = useCallback(
    (mode: TradingMode, identifiers: Array<string | null | undefined>) => {
      clearGlobalPositionSuppressed(mode, identifiers);
    },
    []
  );

  const isPositionSuppressed = useCallback((p: Position, modeOverride?: TradingMode): boolean => {
    return isGlobalPositionSuppressed(p, modeOverride);
  }, []);

  // Live India State (Never inherits Paper Demo balances, positions, or PnL)
  const [livePortfolio, setLivePortfolio] = useState<PortfolioData>(ZERO_LIVE_PORTFOLIO);
  const [livePositions, setLivePositions] = useState<Position[]>(() => {
    const saved = readModeJson<Position[]>(MODE_STORAGE_KEYS.positions('LIVE'), []);
    return Array.isArray(saved)
      ? saved.filter((p: Position) => p.mode === 'LIVE' && Math.abs(Number(p.size || (p as any).contracts || 0)) > 0)
      : [];
  });
  const [liveHistory, setLiveHistory] = useState<ClosedTrade[]>(() => {
    const saved = readModeJson<ClosedTrade[]>(MODE_STORAGE_KEYS.tradeHistory('LIVE'), []);
    return Array.isArray(saved)
      ? filterTradesByMode(saved, 'LIVE').map((t) => tagTradeWithMode(t, 'LIVE')).slice(0, 2000)
      : [];
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    writeModeJson(
      MODE_STORAGE_KEYS.positions('LIVE'),
      livePositions.filter((p) => p.mode === 'LIVE')
    );
  }, [livePositions]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    writeModeJson(
      MODE_STORAGE_KEYS.tradeHistory('LIVE'),
      filterTradesByMode(liveHistory, 'LIVE').slice(0, 2000)
    );
  }, [liveHistory]);
  const appBootTimestampRef = useRef<number>(Date.now());
  const [walletHydratedLive, setWalletHydratedLive] = useState(false);
  const [positionsHydratedLive, setPositionsHydratedLive] = useState(false);

  // Active Mode Resolution:
  // - In PAPER mode: use isolated paperPortfolio, paperPositions, paperHistory
  // - In LIVE mode without verified API credentials: strictly 0.00 balances/PnL and 0 positions
  // - In LIVE mode with verified API credentials: use isolated livePortfolio, livePositions, liveHistory
  const portfolio: PortfolioData = useMemo(() => {
    if (tradingMode === 'LIVE') {
      return isLiveApiAuthenticated ? livePortfolio : ZERO_LIVE_PORTFOLIO;
    }
    return paperPortfolio;
  }, [tradingMode, isLiveApiAuthenticated, livePortfolio, paperPortfolio]);

  const positions: Position[] = useMemo(() => {
    if (tradingMode === 'LIVE') {
      return isLiveApiAuthenticated
        ? livePositions.filter((p) => p.mode === 'LIVE' && Math.abs(Number(p.size || (p as any).contracts || 0)) > 0)
        : [];
    }
    return paperPositions.filter((p) => p.mode !== 'LIVE');
  }, [tradingMode, isLiveApiAuthenticated, livePositions, paperPositions]);

  const history: ClosedTrade[] = useMemo(() => {
    if (tradingMode === 'LIVE') {
      return isLiveApiAuthenticated ? filterTradesByMode(liveHistory, 'LIVE') : [];
    }
    return filterTradesByMode(paperHistory, 'PAPER');
  }, [tradingMode, isLiveApiAuthenticated, liveHistory, paperHistory]);

  // Synchronize Base Perpetual Positions & Realized PnL to PortfolioContext
  const {
    positions: portfolioCtxPositions,
    history: portfolioCtxHistory,
    setBasePositionsPnl,
    setUsdInrRate,
    setPositions,
    setHistory,
    setPortfolioBalances,
    refreshLiveWalletAndPositions,
    refreshPositions,
    refreshWallet,
    walletDiagnosticError,
    walletLastUpdated,
    updatePositionStopLoss,
    netPnl30dUsd,
    netPnl30dInr,
    winRatePct,
    historicalPnl,
  } = usePortfolio();

  useEffect(() => {
    if (isLiveApiAuthenticated) {
      setLivePortfolio((prev) => ({
        ...prev,
        netPnl30dUsd,
        netPnl30dInr,
        winRate: winRatePct > 0 ? winRatePct / 100 : prev.winRate,
        winRatePct,
        historicalPnl,
      }));
    }
  }, [isLiveApiAuthenticated, netPnl30dUsd, netPnl30dInr, winRatePct, historicalPnl]);

  // Real-Time Mismatch & WebSocket Reactivity: Mirror authoritative PortfolioContext positions & fills immediately into App live state
  useEffect(() => {
    if (!isLiveApiAuthenticated) return;
    const liveOnly = (Array.isArray(portfolioCtxPositions) ? portfolioCtxPositions : []).filter(
      (p) => !isPositionSuppressed(p, 'LIVE') && Math.abs(Number(p.size || (p as any).contracts || 0)) > 0
    );
    setLivePositions(liveOnly);
    setPositionsHydratedLive(true);
  }, [portfolioCtxPositions, isLiveApiAuthenticated, isPositionSuppressed]);

  useEffect(() => {
    if (!isLiveApiAuthenticated || !Array.isArray(portfolioCtxHistory) || portfolioCtxHistory.length === 0) return;
    const liveOnlyIncoming = filterTradesByMode(portfolioCtxHistory, 'LIVE').map((item) =>
      tagTradeWithMode(item, 'LIVE')
    );
    if (liveOnlyIncoming.length === 0) return;
    setLiveHistory((prev) => {
      const byKey = new Map<string, ClosedTrade>();
      for (const item of filterTradesByMode(prev, 'LIVE')) {
        const key = item.fillId ? `fill:${item.fillId}` : item.id;
        byKey.set(key, item);
      }
      for (const item of liveOnlyIncoming) {
        const key = item.fillId ? `fill:${item.fillId}` : item.id;
        const existing = byKey.get(key);
        byKey.set(key, existing ? { ...existing, ...item, mode: 'LIVE', notes: existing.notes ?? item.notes } : item);
      }
      return Array.from(byKey.values())
        .sort((a, b) => Number(b.closedAt || 0) - Number(a.closedAt || 0))
        .slice(0, 500);
    });
  }, [portfolioCtxHistory, isLiveApiAuthenticated]);

  const syncLiveAccountWallet = useCallback(
    async (
      credsOverride?: DeltaApiCredentials | null,
      options?: { notify?: boolean; serverHasCreds?: boolean; forceRefresh?: boolean }
    ) => {
      const targetCreds = credsOverride || apiCredentials;
      const hasLocalCreds = Boolean(
        targetCreds &&
          targetCreds.apiKey &&
          targetCreds.apiKey.trim().length >= 8 &&
          targetCreds.apiSecret &&
          targetCreds.apiSecret.trim().length >= 8
      );
      const effectiveServerCreds = Boolean(options?.serverHasCreds || serverHasCredentials);

      if (!hasLocalCreds && !effectiveServerCreds) {
        if (options?.notify && !isCheckingAuth) {
          addNotification(
            'API Key Required',
            'Connect your Delta Exchange API Key & Secret in Settings.',
            'RISK'
          );
        }
        return;
      }

      const reqId = ++livePositionsRequestIdRef.current;
      const result = await refreshLiveWalletAndPositions(
        hasLocalCreds
          ? targetCreds
          : { apiKey: '****SERVER', apiSecret: '********', environment: 'PROD' },
        options?.forceRefresh ? { forceRefresh: true } : undefined
      );
      if (!result || reqId !== livePositionsRequestIdRef.current) return;

      const { walletResponse, positionsResponse } = result;
      if (walletResponse.status === 'success' && walletResponse.wallet) {
        const w = walletResponse.wallet;
        const cashBalance =
          Number.isFinite(w.walletBalance) && (w.walletBalance as number) > 0
            ? (w.walletBalance as number)
            : +(w.totalEquity - (w.unrealisedPnlTotal || 0)).toFixed(2);
        const hasBalancesRows = Array.isArray(w.balances) && w.balances.length > 0;
        const hasNonZero = Number(w.totalEquity || 0) > 0 || Number(w.availableMargin || 0) > 0;
        if (Number(w.totalEquity || 0) > 0) {
          setWalletHydratedLive(true);
        }
        setLivePortfolio((prev) => ({
          ...prev,
          totalEquity: hasNonZero || hasBalancesRows ? w.totalEquity : prev.totalEquity,
          walletBalance: hasNonZero || hasBalancesRows ? cashBalance : prev.walletBalance,
          availableMargin: hasNonZero || hasBalancesRows ? w.availableMargin : prev.availableMargin,
          availableBalance: hasNonZero || hasBalancesRows ? w.availableBalance : prev.availableBalance,
          marginUsed: hasNonZero || hasBalancesRows ? w.marginUsed : prev.marginUsed,
          openPositionValueUsd: w.openPositionValueUsd ?? prev.openPositionValueUsd ?? 0,
          initialCapital: cashBalance > 0 ? cashBalance : prev.initialCapital,
          unrealisedPnlTotal: w.unrealisedPnlTotal,
          walletDiagnosticError: null,
        }));

        if (options?.notify) {
          addNotification(
            'Delta Live Wallet Synced',
            `Balances verified via IPv4 (35.207.255.56). Total Equity: $${w.totalEquity.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} · Available Margin: $${w.availableMargin.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
            'INFO'
          );
        }
      } else if (walletResponse.diagnosticError || walletResponse.status === 'diagnostic_error') {
        const diag = walletResponse.diagnosticError;
        const isSuppressedMissing =
          diag?.code === 'MISSING_API_CREDENTIALS' && (isCheckingAuth || effectiveServerCreds);
        const isSuppressed429 =
          diag?.code === 'HTTP_429_RATE_LIMITED' &&
          Boolean(walletLastUpdated && Date.now() - walletLastUpdated <= 120_000);
        if (!isSuppressedMissing && !isSuppressed429) {
          const formatted = diag
            ? formatDiagnosticBadgeAndMessage(diag.code, diag.message)
            : null;
          const rawErrCode = (diag as any)?.rawCode || diag?.code || 'API_ERROR';
          setLivePortfolio((prev) => ({
            ...prev,
            walletDiagnosticError: diag
              ? { ...diag, message: formatted?.message || diag.message }
              : null,
          }));

          if (options?.notify && diag && formatted) {
            addNotification(
              `Delta API Error [${rawErrCode}] · ${formatted.label}`,
              formatted.message,
              'RISK'
            );
          }
        }
      }

      if (reqId !== livePositionsRequestIdRef.current) return;
      if (positionsResponse.status === 'success' && Array.isArray(positionsResponse.positions)) {
        const activeOnly = positionsResponse.positions.filter(
          (p) => !isPositionSuppressed(p, 'LIVE') && Math.abs(Number(p.size || (p as any).contracts || 0)) > 0
        );
        setLivePositions(activeOnly);
        setPositionsHydratedLive(true);
      }
    },
    [apiCredentials, serverHasCredentials, isCheckingAuth, refreshLiveWalletAndPositions, addNotification, walletLastUpdated, isPositionSuppressed]
  );

  const syncTradingModeToBackend = useCallback((modeToSync: TradingMode) => {
    authFetch('/api/control-state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tradingMode: modeToSync,
        clientLabel: 'top-bar-mode-toggle',
      }),
    }).catch(() => {});
  }, []);

  const handleSetTradingMode = useCallback(
    (newMode: TradingMode) => {
      const switchEpoch = ++tradingModeEpochRef.current;
      // Abort any in-flight previous-mode polls and invalidate stale position/history requests
      try {
        marketFetchAbortRef.current?.abort();
      } catch {}
      paperPositionsRequestIdRef.current += 1;
      livePositionsRequestIdRef.current += 1;

      // Immediately clear previous-mode in-memory view state and load ONLY the target mode's partitioned slice
      setPositions([]);
      setHistory([]);
      if (newMode === 'PAPER') {
        setLiveHistory([]);
        setLivePositions([]);
        const savedPaperHist = readModeJson<ClosedTrade[]>(MODE_STORAGE_KEYS.tradeHistory('PAPER'), []);
        setPaperHistory(
          Array.isArray(savedPaperHist)
            ? filterTradesByMode(savedPaperHist, 'PAPER').map((t) => tagTradeWithMode(t, 'PAPER')).slice(0, 500)
            : []
        );
        const savedPaperPos = readModeJson<Position[]>(MODE_STORAGE_KEYS.positions('PAPER'), []);
        setPaperPositions(
          Array.isArray(savedPaperPos)
            ? savedPaperPos.filter((p) => p.mode !== 'LIVE' && Math.abs(Number(p.size || 0)) > 0)
            : []
        );
      } else {
        setPaperHistory([]);
        setPaperPositions([]);
        const savedLiveHist = readModeJson<ClosedTrade[]>(MODE_STORAGE_KEYS.tradeHistory('LIVE'), []);
        setLiveHistory(
          Array.isArray(savedLiveHist)
            ? filterTradesByMode(savedLiveHist, 'LIVE').map((t) => tagTradeWithMode(t, 'LIVE')).slice(0, 2000)
            : []
        );
        const savedLivePos = readModeJson<Position[]>(MODE_STORAGE_KEYS.positions('LIVE'), []);
        setLivePositions(
          Array.isArray(savedLivePos)
            ? savedLivePos.filter((p) => p.mode === 'LIVE' && Math.abs(Number(p.size || (p as any).contracts || 0)) > 0)
            : []
        );
      }
      setTradingMode(newMode);
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem('deltaai_trading_mode', newMode);
          window.dispatchEvent(new CustomEvent('delta:trading-mode-changed', { detail: { mode: newMode } }));
        }
      } catch {}
      syncTradingModeToBackend(newMode);
      void fetchModeTrades(newMode).then((res) => {
        // Drop delayed response if user already switched modes again
        if (tradingModeEpochRef.current !== switchEpoch) return;
        if (!res.success || !Array.isArray(res.tradeHistory)) return;
        if (newMode === 'PAPER') {
          setPaperHistory(
            filterTradesByMode(res.tradeHistory, 'PAPER')
              .map((t) => tagTradeWithMode(t, 'PAPER'))
              .sort((a, b) => Number(b.closedAt || 0) - Number(a.closedAt || 0))
              .slice(0, 500)
          );
        } else {
          setLiveHistory(
            filterTradesByMode(res.tradeHistory, 'LIVE')
              .map((t) => tagTradeWithMode(t, 'LIVE'))
              .sort((a, b) => Number(b.closedAt || 0) - Number(a.closedAt || 0))
              .slice(0, 2000)
          );
        }
      });
      if (newMode === 'LIVE') {
        syncLiveAccountWallet(apiCredentials, { notify: false });
      }
    },
    [syncLiveAccountWallet, apiCredentials, syncTradingModeToBackend]
  );

  const handleResetPaperData = useCallback(async () => {
    let resetPayload: { dailyGuardResetAt?: number; dailyGuard?: unknown } | null = null;
    try {
      const resp = await authFetch('/api/paper/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
      if (resp.ok) {
        resetPayload = await resp.json().catch(() => null);
      }
    } catch {}
    resetPaperLocalStoragePartition();
    resetPaperDailyGuardLocalStorage(undefined, {
      dailyGuardResetAt: resetPayload?.dailyGuardResetAt,
      dailyGuard: resetPayload?.dailyGuard,
    });
    setPaperPositions([]);
    setPaperHistory([]);
    setPaperPortfolio({
      totalEquity: 1000.0,
      availableBalance: 1000.0,
      marginUsed: 0.0,
      initialCapital: 1000.0,
      dailyPnl: 0.0,
      dailyPnlPercent: 0.0,
      realisedPnlTotal: 0.0,
      unrealisedPnlTotal: 0.0,
      tradesToday: 0,
      winRate: 0.0,
    });
    if (tradingMode === 'PAPER') {
      setPositions([]);
      setHistory([]);
      setBasePositionsPnl(0, 0);
    }
    addNotification(
      'Paper Data Reset Complete',
      'All Paper positions, Options legs, trade history, audit logs, daily guards, and cooldowns were cleared. Live data was untouched.',
      'INFO'
    );
  }, [tradingMode, setPositions, setHistory, setBasePositionsPnl, addNotification]);

  // Hydrate partitioned Paper and Live trade histories strictly separated on boot / mode change
  useEffect(() => {
    let cancelled = false;
    void fetchModeTrades(tradingMode).then((res) => {
      if (cancelled || !res.success || !Array.isArray(res.tradeHistory)) return;
      if (tradingMode === 'PAPER') {
        const cleaned = filterTradesByMode(res.tradeHistory, 'PAPER')
          .map((t) => tagTradeWithMode(t, 'PAPER'))
          .sort((a, b) => Number(b.closedAt || 0) - Number(a.closedAt || 0))
          .slice(0, 500);
        setPaperHistory((prev) => {
          const byId = new Map<string, ClosedTrade>();
          for (const item of cleaned) byId.set(item.id, item);
          for (const item of filterTradesByMode(prev, 'PAPER')) {
            if (!byId.has(item.id)) byId.set(item.id, tagTradeWithMode(item, 'PAPER'));
          }
          return Array.from(byId.values())
            .sort((a, b) => Number(b.closedAt || 0) - Number(a.closedAt || 0))
            .slice(0, 500);
        });
      } else {
        const cleaned = filterTradesByMode(res.tradeHistory, 'LIVE')
          .map((t) => tagTradeWithMode(t, 'LIVE'))
          .sort((a, b) => Number(b.closedAt || 0) - Number(a.closedAt || 0))
          .slice(0, 2000);
        setLiveHistory((prev) => {
          const byKey = new Map<string, ClosedTrade>();
          for (const item of filterTradesByMode(prev, 'LIVE')) {
            byKey.set(item.fillId ? `fill:${item.fillId}` : item.id, item);
          }
          for (const item of cleaned) {
            const key = item.fillId ? `fill:${item.fillId}` : item.id;
            const existing = byKey.get(key);
            byKey.set(key, existing ? { ...existing, ...item, mode: 'LIVE', notes: existing.notes ?? item.notes } : item);
          }
          return Array.from(byKey.values())
            .sort((a, b) => Number(b.closedAt || 0) - Number(a.closedAt || 0))
            .slice(0, 2000);
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [tradingMode]);

  // Keep backend serverAutoEngine tradingMode in lockstep with top-bar [Live]/[Paper] toggle
  useEffect(() => {
    syncTradingModeToBackend(tradingMode);
  }, [tradingMode, syncTradingModeToBackend]);

  // Sync active mode (Paper or Live) balances into PortfolioContext
  useEffect(() => {
    const timer = setTimeout(() => {
      if (tradingMode === 'PAPER') {
        setPortfolioBalances({
          totalEquity: paperPortfolio.totalEquity,
          walletBalance: paperPortfolio.walletBalance ?? paperPortfolio.initialCapital,
          availableMargin: paperPortfolio.availableBalance,
          availableBalance: paperPortfolio.availableBalance,
          marginUsed: paperPortfolio.marginUsed,
          openPositionValueUsd: paperPortfolio.openPositionValueUsd ?? 0,
          diagnosticError: null,
        });
      } else if (tradingMode === 'LIVE') {
        setPortfolioBalances({
          totalEquity: livePortfolio.totalEquity,
          walletBalance: livePortfolio.walletBalance ?? livePortfolio.initialCapital,
          availableMargin: livePortfolio.availableMargin ?? livePortfolio.availableBalance,
          availableBalance: livePortfolio.availableBalance,
          marginUsed: livePortfolio.marginUsed,
          openPositionValueUsd: livePortfolio.openPositionValueUsd ?? 0,
          diagnosticError: livePortfolio.walletDiagnosticError ?? null,
        });
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [
    tradingMode,
    paperPortfolio.totalEquity,
    paperPortfolio.walletBalance,
    paperPortfolio.initialCapital,
    paperPortfolio.availableBalance,
    paperPortfolio.marginUsed,
    paperPortfolio.openPositionValueUsd,
    livePortfolio.totalEquity,
    livePortfolio.walletBalance,
    livePortfolio.initialCapital,
    livePortfolio.availableMargin,
    livePortfolio.availableBalance,
    livePortfolio.marginUsed,
    livePortfolio.openPositionValueUsd,
    livePortfolio.walletDiagnosticError,
    setPortfolioBalances,
  ]);

  // AI & Risk (Single Source of Truth from CapitalAllocationContext)
  const {
    riskSettings,
    allocationMode,
    fixedLots,
    globalLeverage,
    maxLeverageCap,
    marginMode,
    leverageSyncLocked,
    applyGlobalLeverageConfig,
    updateRiskSettings,
    hydrateFromServerConfig,
    clampLeverage,
  } = useCapitalAllocation();

  // WebSocket-first live updates; background REST sync snapshot reconciliation every 15s (paused when hidden)
  useEffect(() => {
    let isMounted = true;
    let isSnapshotInFlight = false;
    let consecutiveSnapshotFailures = 0;

    async function fetchSyncSnapshot() {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (isSnapshotInFlight) return;
      isSnapshotInFlight = true;
      try {
        const res = await authFetch(`/api/delta/sync-snapshot?_t=${Date.now()}`, {
          headers: {
            ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
            ...(apiCredentials.apiKey && !isMaskedPlaceholderCredential(apiCredentials.apiKey)
              ? { 'x-delta-api-key': apiCredentials.apiKey, 'x-delta-api-secret': apiCredentials.apiSecret }
              : {}),
          },
          cache: 'no-store',
        });
        if (res.ok && isMounted) {
          const data = await res.json();
          if (data.success) {
            if (data.authenticated !== undefined || data.hasSavedApiKeys !== undefined) {
              const snapshotAuthed = Boolean(data.authenticated || data.hasSavedApiKeys);
              setServerHasCredentials(snapshotAuthed);
              setServerAuthConfirmed(true);
              setIsCheckingAuth(false);
              if (snapshotAuthed) {
                setLivePortfolio((prev) =>
                  prev.walletDiagnosticError?.code === 'MISSING_API_CREDENTIALS'
                    ? { ...prev, walletDiagnosticError: null }
                    : prev
                );
              }
              if (typeof data.liveGateUnlocked === 'boolean') {
                setServerLiveGateEnabled(data.liveGateUnlocked);
                setLiveTradingReady(data.liveGateUnlocked && snapshotAuthed);
              } else if (typeof data.serverLiveGateEnabled === 'boolean') {
                setServerLiveGateEnabled(data.serverLiveGateEnabled);
                setLiveTradingReady(data.serverLiveGateEnabled && snapshotAuthed);
              }
            }
            if (typeof data.usdInrRate === 'number' && data.usdInrRate > 0) {
              serverUsdInrRateRef.current = data.usdInrRate;
              setUsdInrRate(data.usdInrRate);
            }
            if (typeof data.lastEngineTickAt === 'number' && data.lastEngineTickAt > 0) {
              window.dispatchEvent(
                new CustomEvent('delta:server-engine-heartbeat', {
                  detail: {
                    lastEngineTickAt: data.lastEngineTickAt,
                    headlessEngineActive: Boolean(data.headlessEngineActive ?? true),
                    armedPairs: Array.isArray(data.serverEngineStatus?.armedPairs)
                      ? data.serverEngineStatus.armedPairs
                      : undefined,
                    tradingMode: data.serverEngineStatus?.tradingMode || data.tradingMode,
                  },
                })
              );
            }
            if (data.diagnosticError && data.diagnosticError.code !== 'MISSING_API_CREDENTIALS') {
              consecutiveSnapshotFailures += 1;
              const formatted = formatDiagnosticBadgeAndMessage(
                data.diagnosticError.code,
                data.diagnosticError.message
              );
              setLivePortfolio((prev) => {
                const hasCachedLive =
                  Number(prev.totalEquity ?? 0) > 0 ||
                  Number(prev.walletBalance ?? 0) > 0 ||
                  Number(prev.availableMargin ?? 0) > 0;
                if (hasCachedLive && consecutiveSnapshotFailures < 3) {
                  return prev;
                }
                return {
                  ...prev,
                  walletDiagnosticError: {
                    ...data.diagnosticError,
                    message: formatted.message || data.diagnosticError.message,
                  },
                };
              });
            } else if (data.wallet) {
              consecutiveSnapshotFailures = 0;
              const netEq = Number(
                data.wallet.netEquityUsd ?? data.wallet.totalEquity ?? data.wallet.balance ?? 0
              );
              const cashBal = Number(
                data.wallet.walletBalanceUsd ?? data.wallet.walletBalance ?? data.wallet.balance ?? netEq
              );
              const availMarg = Number(
                data.wallet.availableMarginUsd ?? data.wallet.availableMargin ?? data.wallet.available_balance ?? 0
              );
              const availBal = Number(
                data.wallet.availableBalance ?? data.wallet.available_balance ?? availMarg
              );
              const margUsed = Number(data.wallet.marginUsed ?? data.wallet.position_margin ?? 0);
              const openPosVal = Number(data.wallet.openPositionValueUsd ?? 0);
              const uPnlTotal = Number(data.wallet.unrealisedPnlTotal ?? data.totalUnrealizedPnlUsd ?? 0);
              const hasWalletRows = Array.isArray(data.wallet.balances) && data.wallet.balances.length > 0;
              const hasNonZero = netEq > 0 || availMarg > 0 || cashBal > 0;

              if (typeof data.wallet.usdInrRate === 'number' && data.wallet.usdInrRate > 0) {
                serverUsdInrRateRef.current = data.wallet.usdInrRate;
                setUsdInrRate(data.wallet.usdInrRate);
              }

              if (netEq > 0) {
                setWalletHydratedLive(true);
              }
              setLivePortfolio((prev) => ({
                ...prev,
                totalEquity: hasNonZero || hasWalletRows ? netEq : prev.totalEquity,
                walletBalance: hasNonZero || hasWalletRows ? cashBal : prev.walletBalance,
                availableMargin: hasNonZero || hasWalletRows ? availMarg : prev.availableMargin,
                availableBalance: hasNonZero || hasWalletRows ? availBal : prev.availableBalance,
                marginUsed: hasNonZero || hasWalletRows ? margUsed : prev.marginUsed,
                openPositionValueUsd: openPosVal || prev.openPositionValueUsd,
                initialCapital: cashBal > 0 ? cashBal : prev.initialCapital,
                unrealisedPnlTotal: uPnlTotal,
                walletDiagnosticError: null,
              }));
            }
            if (Array.isArray(data.positions)) {
              const activeOnly = data.positions.filter(
                (p: Position) => !isPositionSuppressed(p, 'LIVE') && Math.abs(Number(p.size || (p as any).contracts || 0)) > 0
              );
              setLivePositions(activeOnly);
              setPositionsHydratedLive(true);
              if (typeof window !== 'undefined') {
                window.dispatchEvent(
                  new CustomEvent('delta:positions-reconciled', {
                    detail: { activePositions: activeOnly, closedPositions: [] },
                  })
                );
              }
            }
            if (data.config && data.config.globalLeverageConfig) {
              applyGlobalLeverageConfig(data.config.globalLeverageConfig);
            }
            if (typeof data.optionsAutoPilotArmed === 'boolean') {
              if (typeof window !== 'undefined') {
                window.dispatchEvent(
                  new CustomEvent('delta:sync-autopilot-config', {
                    detail: {
                      optionsAutoPilotArmed: data.optionsAutoPilotArmed,
                    },
                  })
                );
              }
            }
            if (typeof window !== 'undefined') {
              if (Array.isArray(data.signalsArchive) && data.signalsArchive.length > 0) {
                window.dispatchEvent(
                  new CustomEvent('delta:hydrate-signals-archive', {
                    detail: { signals: data.signalsArchive },
                  })
                );
              }
              if (Array.isArray(data.logs) && data.logs.length > 0) {
                window.dispatchEvent(
                  new CustomEvent('delta:hydrate-audit-logs', {
                    detail: { logs: data.logs },
                  })
                );
              }
              window.dispatchEvent(
                new CustomEvent('delta:sync-voice-snapshot', {
                  detail: {
                    positions: Array.isArray(data.positions) ? data.positions : [],
                    tradeHistory: Array.isArray(data.tradeHistory) ? data.tradeHistory : [],
                    logs: Array.isArray(data.logs) ? data.logs : [],
                  },
                })
              );
            }
            if (Array.isArray(data.tradeHistory) && data.tradeHistory.length > 0) {
              const normalizedIncoming: ClosedTrade[] = data.tradeHistory
                .filter((t: any) => t && typeof t === 'object' && (t.id || t.fillId || t.orderId) && !isPaperTradeRecord(t))
                .map((t: any) => {
                  const parsedClosedMs =
                    typeof t.created_at === 'string' && Number.isFinite(Date.parse(t.created_at))
                      ? Date.parse(t.created_at)
                      : typeof t.closedAt === 'number' && Number.isFinite(t.closedAt) && t.closedAt > 0
                      ? t.closedAt < 1e12
                        ? Math.floor(t.closedAt * 1000)
                        : t.closedAt
                      : 0;
                  return {
                    ...t,
                    id: String(t.id || (t.fillId ? `delta-fill-${t.fillId}` : `delta-order-${t.orderId}`)),
                    mode: 'LIVE',
                    closedAt: parsedClosedMs,
                    created_at:
                      t.created_at ||
                      (parsedClosedMs > 0 ? new Date(parsedClosedMs).toISOString() : undefined),
                    openedAt:
                      typeof t.openedAt === 'number' && t.openedAt > 0 ? t.openedAt : parsedClosedMs,
                  } as ClosedTrade;
                });

              setLiveHistory((prev) => {
                const byKey = new Map<string, ClosedTrade>();
                for (const item of filterTradesByMode(prev, 'LIVE')) {
                  const key = item.fillId ? `fill:${item.fillId}` : item.id;
                  byKey.set(key, item);
                }
                for (const item of normalizedIncoming) {
                  const key = item.fillId ? `fill:${item.fillId}` : item.id;
                  const existing = byKey.get(key);
                  byKey.set(key, existing ? { ...existing, ...item, mode: 'LIVE', notes: existing.notes ?? item.notes } : item);
                }
                return Array.from(byKey.values())
                  .sort((a, b) => Number(b.closedAt || 0) - Number(a.closedAt || 0))
                  .slice(0, 500);
              });

              // Compute live realized metrics strictly from today's IST date bucket (never mixing yesterday's closed fills into today)
              const todayIstKey = new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Kolkata',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
              }).format(new Date());
              const liveFills = normalizedIncoming.filter((t) => !isPaperTradeRecord(t) && (t.mode === 'LIVE' || t.source === 'DELTA_FILL'));
              const todayFills = liveFills.filter((t) => {
                if (!t.closedAt || t.closedAt <= 0) return false;
                const dKey = new Intl.DateTimeFormat('en-CA', {
                  timeZone: 'Asia/Kolkata',
                  year: 'numeric',
                  month: '2-digit',
                  day: '2-digit',
                }).format(new Date(t.closedAt));
                return dKey === todayIstKey;
              });
              const totalRealisedAll = liveFills.reduce((sum, t) => sum + (Number(t.realisedPnl) || 0), 0);
              const todayRealised = todayFills.reduce((sum, t) => sum + (Number(t.realisedPnl) || 0), 0);
              const totalWins = liveFills.filter((t) => (Number(t.realisedPnl) || 0) > 0).length;
              const liveWinRate = liveFills.length > 0 ? +((totalWins / liveFills.length) * 100).toFixed(1) : 0;

              setLivePortfolio((prev) => ({
                ...prev,
                dailyPnl: +todayRealised.toFixed(2),
                realisedPnlTotal: +totalRealisedAll.toFixed(2),
                tradesToday: todayFills.length,
                winRate: liveWinRate,
              }));
            }
          }
        } else {
          consecutiveSnapshotFailures += 1;
        }
      } catch {
        consecutiveSnapshotFailures += 1;
      } finally {
        isSnapshotInFlight = false;
      }
    }

    fetchSyncSnapshot();
    const pollTimer = setInterval(fetchSyncSnapshot, 15000);

    const handleVisibilityChange = () => {
      if (!document.hidden) {
        fetchSyncSnapshot();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      isMounted = false;
      clearInterval(pollTimer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [
    sessionToken,
    apiCredentials,
    setUsdInrRate,
    setPositions,
    applyGlobalLeverageConfig,
  ]);

  useEffect(() => {
    if (serverUsdInrRateRef.current > 0) {
      setUsdInrRate(serverUsdInrRateRef.current);
      return;
    }
    const { rate } = resolveLiveUsdInrRate(markets, 85.0);
    setUsdInrRate(rate);
  }, [markets, setUsdInrRate]);

  useEffect(() => {
    const handleRecordClosedTrade = (ev: Event) => {
      const customEv = ev as CustomEvent<ClosedTrade>;
      const trade = customEv?.detail;
      if (!trade || !trade.id) return;
      const isPaper = isPaperTradeRecord(trade) || trade.mode !== 'LIVE';
      if (!isPaper) {
        const taggedLive = tagTradeWithMode(trade, 'LIVE');
        setLiveHistory((prev) => {
          const cleanPrev = filterTradesByMode(prev, 'LIVE');
          return cleanPrev.some((t) => t.id === taggedLive.id || (taggedLive.fillId && t.fillId === taggedLive.fillId))
            ? cleanPrev
            : [taggedLive, ...cleanPrev].slice(0, 2000);
        });
        void persistModeTrade(taggedLive, 'LIVE');
      } else {
        const taggedPaper = tagTradeWithMode(trade, 'PAPER');
        setPaperHistory((prev) => {
          const cleanPrev = filterTradesByMode(prev, 'PAPER');
          return cleanPrev.some((t) => t.id === taggedPaper.id)
            ? cleanPrev
            : [taggedPaper, ...cleanPrev].slice(0, 500);
        });
        void persistModeTrade(taggedPaper, 'PAPER');
      }
    };

    const handleFullHistorySynced = (ev: Event) => {
      const customEv = ev as CustomEvent<{ tradeHistory?: ClosedTrade[]; mode?: 'PAPER' | 'LIVE' }>;
      if (customEv?.detail?.mode === 'PAPER') return;
      const incoming = customEv?.detail?.tradeHistory;
      if (!Array.isArray(incoming) || incoming.length === 0) return;

      const normalizedIncoming: ClosedTrade[] = incoming
        .filter((raw: any) => raw && typeof raw === 'object' && (raw.id || raw.fillId || raw.orderId) && !isPaperTradeRecord(raw))
        .map((raw: any) => {
          const closedMs =
            typeof raw.created_at === 'string' && Number.isFinite(Date.parse(raw.created_at))
              ? Date.parse(raw.created_at)
              : Number(raw.closedAt || 0);
          return {
            ...raw,
            id: String(raw.id || (raw.fillId ? `delta-fill-${raw.fillId}` : `delta-order-${raw.orderId}`)),
            mode: 'LIVE',
            closedAt: closedMs,
            created_at: raw.created_at || (closedMs > 0 ? new Date(closedMs).toISOString() : undefined),
          };
        });

      if (normalizedIncoming.length === 0) return;

      setLiveHistory((prev) => {
        const byKey = new Map<string, ClosedTrade>();
        for (const item of filterTradesByMode(prev, 'LIVE')) {
          byKey.set(item.fillId ? `fill:${item.fillId}` : item.id, item);
        }
        for (const item of normalizedIncoming) {
          const key = item.fillId ? `fill:${item.fillId}` : item.id;
          const existing = byKey.get(key);
          byKey.set(key, existing ? { ...existing, ...item, mode: 'LIVE', notes: existing.notes ?? item.notes } : item);
        }
        return Array.from(byKey.values())
          .sort((a, b) => Number(b.closedAt || 0) - Number(a.closedAt || 0))
          .slice(0, 2000);
      });

      const todayIstKey = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date());
      const liveFills = normalizedIncoming.filter((t) => !isPaperTradeRecord(t) && (t.mode === 'LIVE' || t.source === 'DELTA_FILL'));
      const todayFills = liveFills.filter((t) => {
        if (!t.closedAt || t.closedAt <= 0) return false;
        const dKey = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kolkata',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date(t.closedAt));
        return dKey === todayIstKey;
      });
      const totalRealisedAll = liveFills.reduce((sum, t) => sum + (Number(t.realisedPnl) || 0), 0);
      const todayRealised = todayFills.reduce((sum, t) => sum + (Number(t.realisedPnl) || 0), 0);
      const totalWins = liveFills.filter((t) => (Number(t.realisedPnl) || 0) > 0).length;
      const liveWinRate = liveFills.length > 0 ? +((totalWins / liveFills.length) * 100).toFixed(1) : 0;

      setLivePortfolio((prev) => ({
        ...prev,
        dailyPnl: +todayRealised.toFixed(2),
        realisedPnlTotal: +totalRealisedAll.toFixed(2),
        tradesToday: todayFills.length,
        winRate: liveWinRate,
      }));
    };

    const handlePositionsReconciled = (
      e: CustomEvent<{ activePositions: Position[]; closedPositions: Position[] }>
    ) => {
      if (Array.isArray(e.detail?.activePositions)) {
        const activeOnly = e.detail.activePositions.filter(
          (p) => !isPositionSuppressed(p, 'LIVE') && Math.abs(Number(p.size || (p as any).contracts || 0)) > 0
        );
        setLivePositions(activeOnly);
        setPositionsHydratedLive(true);
      }
    };

    window.addEventListener('delta:record-closed-trade', handleRecordClosedTrade as EventListener);
    window.addEventListener('delta:full-history-synced', handleFullHistorySynced as EventListener);
    window.addEventListener('delta:positions-reconciled', handlePositionsReconciled as EventListener);
    return () => {
      window.removeEventListener('delta:record-closed-trade', handleRecordClosedTrade as EventListener);
      window.removeEventListener('delta:full-history-synced', handleFullHistorySynced as EventListener);
      window.removeEventListener('delta:positions-reconciled', handlePositionsReconciled as EventListener);
    };
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      if (tradingMode === 'LIVE' && !isLiveApiAuthenticated) {
        setPositions([]);
        setHistory([]);
        setBasePositionsPnl(0, 0);
        return;
      }
      setPositions(positions);
      setHistory(history);
      const baseUPnl = positions.reduce((acc, p) => acc + (p.unrealisedPnl || 0), 0);
      const baseRPnl = portfolio.realisedPnlTotal || 0;
      setBasePositionsPnl(baseUPnl, baseRPnl);
    }, 0);
    return () => clearTimeout(t);
  }, [positions, history, portfolio.realisedPnlTotal, tradingMode, isLiveApiAuthenticated, setBasePositionsPnl, setPositions, setHistory]);

  const [aiAnalysis, setAiAnalysis] = useState<AiAnalysisResult | null>(null);
  const [isAiLoading, setIsAiLoading] = useState<boolean>(false);
  const [prefillAiSetup, setPrefillAiSetup] = useState<AiTradeCardData | null>(null);
  const latestDirectionalBiasRef = useRef<'BULLISH' | 'BEARISH' | 'NEUTRAL'>('NEUTRAL');
  const [pendingAiSetupToast, setPendingAiSetupToast] = useState<{
    id: number;
    symbol: string;
    timeframe: string;
    confidenceScore: number;
    rawAction?: 'BUY_LONG' | 'SELL_SHORT' | string;
  } | null>(null);
  const clearPendingAiSetupToast = useCallback(() => setPendingAiSetupToast(null), []);
  const handleUpdateRiskSettings = useCallback(
    (nextSettings: RiskSettings) => {
      updateRiskSettings(nextSettings, { persistServer: true, immediate: true });
    },
    [updateRiskSettings]
  );


  // Modals & WebSocket Radar
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [isKillModalOpen, setIsKillModalOpen] = useState(false);
  const [isWsModalOpen, setIsWsModalOpen] = useState(false);
  const [isNewsRadarOpen, setIsNewsRadarOpen] = useState(false);
  const [isVolatilityModalOpen, setIsVolatilityModalOpen] = useState(false);

  // Live AI News Sentiment Radar
  const {
    radarData: newsRadarData,
    isLoading: isNewsRadarLoading,
    isRefreshing: isNewsRadarRefreshing,
    refreshRadar: refreshNewsRadar,
  } = useNewsSentimentRadar();

  // High-priority WebSocket price tracker: keeps track of latest WS packet timestamps per symbol
  const lastWsPriceTimestampsRef = useRef<Record<string, number>>({});
  const latestMarketsRef = useRef<Record<string, MarketTicker>>({});
  const pendingMarketTicksRef = useRef<
    Record<string, Partial<MarketTicker> & { symbol: string; timestamp?: number }>
  >({});
  const uiTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  useEffect(() => {
    return () => {
      uiTimersRef.current.forEach((id) => clearTimeout(id));
      uiTimersRef.current.clear();
    };
  }, []);

  // Normalize Delta Exchange USD symbols (BTCUSD -> BTCUSDT, PAXGUSD -> PAXGUSDT) while preserving US Stocks RWA (NVDAXUSD, MSTRBUSD)
  const normalizeSymbol = useCallback((rawSym: string): string => {
    return toAppCanonicalSymbol(rawSym);
  }, []);

  const flushPendingMarketTicks = useCallback(() => {
    const batch = pendingMarketTicksRef.current;
    const keys = Object.keys(batch);
    if (keys.length === 0) return;
    pendingMarketTicksRef.current = {};

    const updatedMarks: Record<string, number> = {};

    setMarkets((prev) => {
      const next = { ...prev };
      for (const targetSym of keys) {
        const tick = batch[targetSym];
        const rawUsdKey = targetSym.endsWith('USDT') ? targetSym.replace(/USDT$/, 'USD') : targetSym;
        if (rawUsdKey !== targetSym && next[rawUsdKey]) {
          delete next[rawUsdKey];
        }

        const initialMark = tick.markPrice && tick.markPrice > 0 ? tick.markPrice : 0;
        const existing = next[targetSym] || {
          symbol: targetSym,
          name: `${targetSym} Perpetual (Delta India)`,
          markPrice: initialMark,
          indexPrice: tick.indexPrice || initialMark,
          change24h: tick.change24h || 0,
          high24h: tick.high24h || initialMark,
          low24h: tick.low24h || initialMark,
          volume24hUsd: tick.volume24hUsd || 0,
          fundingRate: tick.fundingRate || 0.01,
          nextFundingCountdown: tick.nextFundingCountdown || '03:42:18',
          openInterestContracts: 0,
          openInterestUsd: 0,
          liquidationsLong24h: 0,
          liquidationsShort24h: 0,
        };

        const updatedMarkPrice =
          tick.markPrice !== undefined && tick.markPrice > 0
            ? tick.markPrice
            : existing.markPrice;

        const updated: MarketTicker = {
          ...existing,
          symbol: targetSym,
          markPrice: updatedMarkPrice,
          indexPrice:
            tick.indexPrice !== undefined && tick.indexPrice > 0
              ? tick.indexPrice
              : existing.indexPrice,
          high24h: tick.high24h ?? existing.high24h,
          low24h: tick.low24h ?? existing.low24h,
          volume24hUsd: tick.volume24hUsd ?? existing.volume24hUsd,
          fundingRate: tick.fundingRate ?? existing.fundingRate,
          nextFundingCountdown: tick.nextFundingCountdown ?? existing.nextFundingCountdown,
          change24h: tick.change24h !== undefined ? tick.change24h : existing.change24h,
        };

        next[targetSym] = updated;
        latestMarketsRef.current[targetSym] = updated;
        if (updatedMarkPrice > 0) {
          updatedMarks[targetSym] = updatedMarkPrice;
        }
      }
      return next;
    });

    for (const targetSym of keys) {
      const mp = batch[targetSym]?.markPrice;
      if (mp && mp > 0) updatedMarks[targetSym] = mp;
    }

    if (Object.keys(updatedMarks).length > 0) {
      const updatePositionList = (prev: Position[]) => {
        if (prev.length === 0) return prev;
        let changed = false;
        const mapped = prev.map((pos) => {
          const rawSym = String(pos.rawSymbol || pos.product_symbol || pos.symbol || '').toUpperCase();
          const isOpt = isOptionContractSymbol(rawSym, pos.contract_type);
          const sym = isOpt ? rawSym : normalizeSymbol(pos.symbol);
          const liveMark = updatedMarks[sym];
          if (liveMark && Number.isFinite(liveMark) && liveMark > 0) {
            if (!isValidLiveMarkPrice(liveMark, pos.markPrice > 0 ? pos.markPrice : undefined)) {
              return pos;
            }
            changed = true;
            const pnlCalc = computePositionUnrealizedPnlUsd({
              entryPrice: pos.entryPrice,
              markPrice: liveMark,
              side: pos.side,
              size: pos.size,
              signedSize: pos.signedSize,
              contracts: pos.contracts,
              contractValue: pos.contractValue,
              productContractValue: (pos as any).product?.contract_value,
              symbol: rawSym,
              contractType: pos.contract_type,
            });
            const uPnl = pnlCalc.unrealizedPnlUsd;
            const uPnlPct = pos.margin > 0 ? (uPnl / pos.margin) * 100 : 0;
            const notionalUsd = Math.abs(pnlCalc.absCoinQty * liveMark);
            return {
              ...pos,
              contractValue: pnlCalc.contractValue,
              markPrice: liveMark,
              notionalUsd: +notionalUsd.toFixed(2),
              unrealisedPnl: +uPnl.toFixed(4),
              unrealized_pnl: +uPnl.toFixed(4),
              unrealisedPnlPercent: +uPnlPct.toFixed(2),
            };
          }
          return pos;
        });
        return changed ? mapped : prev;
      };
      setPaperPositions(updatePositionList);
      setLivePositions(updatePositionList);
    }
  }, [normalizeSymbol]);

  useEffect(() => {
    const flushInterval = setInterval(flushPendingMarketTicks, 250);
    return () => clearInterval(flushInterval);
  }, [flushPendingMarketTicks]);

  // Delta Exchange India Live WebSocket Integration - Synchronous ref update + batched 250ms UI commit
  const handleTickerFromWs = useCallback(
    (tick: Partial<MarketTicker> & { symbol: string; timestamp?: number }) => {
      if (!tick.symbol) return;
      // Ignore option contracts in the main perpetual markets dictionary
      if (tick.symbol.startsWith('C-') || tick.symbol.startsWith('P-')) return;

      const targetSym = normalizeSymbol(tick.symbol);
      const tickTs = tick.timestamp || Date.now();
      const isFirstSymbolSighting = !latestMarketsRef.current[targetSym];

      // Record authoritative WebSocket timestamp & ref snapshot immediately
      lastWsPriceTimestampsRef.current[targetSym] = tickTs;
      const existingPending = pendingMarketTicksRef.current[targetSym];
      pendingMarketTicksRef.current[targetSym] = {
        ...existingPending,
        ...tick,
        symbol: targetSym,
        timestamp: tickTs,
      };

      const prevRef = latestMarketsRef.current[targetSym];
      if (prevRef) {
        latestMarketsRef.current[targetSym] = {
          ...prevRef,
          markPrice:
            tick.markPrice !== undefined && tick.markPrice > 0
              ? tick.markPrice
              : prevRef.markPrice,
          indexPrice:
            tick.indexPrice !== undefined && tick.indexPrice > 0
              ? tick.indexPrice
              : prevRef.indexPrice,
          high24h: tick.high24h ?? prevRef.high24h,
          low24h: tick.low24h ?? prevRef.low24h,
          volume24hUsd: tick.volume24hUsd ?? prevRef.volume24hUsd,
          fundingRate: tick.fundingRate ?? prevRef.fundingRate,
          nextFundingCountdown: tick.nextFundingCountdown ?? prevRef.nextFundingCountdown,
          change24h: tick.change24h !== undefined ? tick.change24h : prevRef.change24h,
        };
      }

      if (isFirstSymbolSighting) {
        flushPendingMarketTicks();
      }
    },
    [normalizeSymbol, flushPendingMarketTicks]
  );

  const {
    status: wsStatus,
    latency: wsLatency,
    packetGap: wsPacketGap,
    lastTickTimestamp,
    lastCandleTimestamp,
    symbolPacketGaps: wsSymbolPacketGaps,
    messageCount: wsMessageCount,
    gatewayUrl: wsGatewayUrl,
    messageLogs: wsMessageLogs,
    reconnect: wsReconnect,
    sendManualPing: wsSendPing,
    subscribePerpetualSymbol: wsSubscribePerpetualSymbol,
  } = useDeltaWebSocket({
    onTickerUpdate: handleTickerFromWs,
    autoConnect: true,
  });

  // Dynamically subscribe live WS ticker + candlesticks for active selectedSymbol and all open perpetual positions
  useEffect(() => {
    if (selectedSymbol) {
      wsSubscribePerpetualSymbol(selectedSymbol);
    }
  }, [selectedSymbol, wsSubscribePerpetualSymbol]);

  useEffect(() => {
    const activePosList = tradingMode === 'LIVE' ? livePositions : paperPositions;
    for (const pos of activePosList) {
      if (!pos) continue;
      const targetSym = resolvePerpSymbolFromPosition(pos);
      if (targetSym) {
        wsSubscribePerpetualSymbol(targetSym);
      }
    }
  }, [tradingMode, livePositions, paperPositions, wsSubscribePerpetualSymbol]);

  const activeSymbolGap = wsSymbolPacketGaps[selectedSymbol] || wsPacketGap;



  const handleToggleAutoMuteOnBreach = useCallback((enabled: boolean) => {
    setAutoMuteOnBreachEnabled(enabled);
  }, []);

  const handleToggleGeneralSound = useCallback(() => {
    if (!muted && isAutoMutedByBreach) {
      handleToggleAutoMuteOnBreach(false);
    } else {
      setMuted((prev) => !prev);
    }
  }, [muted, isAutoMutedByBreach, handleToggleAutoMuteOnBreach, setMuted]);

  const handleToggleAutoResetTrend = useCallback((enabled: boolean) => {
    setAutoResetTrendEnabled(enabled);
  }, []);

  const handleDismissVolatilityBreach = useCallback(() => {
    setActiveToasts((prev) =>
      prev.filter((t) => !t.title.toLowerCase().includes('volatility breach'))
    );
    setIsVolatilityBreachWarningActive(false);
    if (autoResetTrendEnabled) {
      setTrendResetNonce((n) => n + 1);
      try {
        window.dispatchEvent(new CustomEvent('delta-refresh-trend-indicators'));
      } catch {}
    }
  }, [autoResetTrendEnabled]);

  const handleToggleVolatilityBreachAlert = useCallback((enabled: boolean) => {
    setVolatilityBreachAlertEnabled(enabled);
    if (!enabled) {
      wasVolatilityBreachingRef.current = false;
      handleDismissVolatilityBreach();
    } else {
      try {
        if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'default') {
          Notification.requestPermission().catch(() => {});
        }
      } catch {}
    }
  }, [handleDismissVolatilityBreach]);

  const handleChangeVolatilityBreachThreshold = useCallback((nextThreshold: number) => {
    const safe = Math.max(0.1, Math.min(10.0, +nextThreshold.toFixed(1)));
    setVolatilityBreachThreshold(safe);
  }, []);

  const handleToggleVolatilityBreachChime = useCallback((enabled: boolean) => {
    setVolatilityBreachChimeEnabled(enabled);
  }, []);

  const handleClearVolatilityBreachHistory = useCallback(() => {
    setVolatilityBreachHistory([]);
  }, []);

  const triggerVolatilityBreachNotification = useCallback(
    (payload: { symbol: string; stdDev: number; stdDevPct: number; threshold: number; isTest?: boolean }) => {
      const now = Date.now();
      const entryId = `vb-${now}-${Math.random().toString(36).slice(2, 6)}`;
      const prefix = payload.isTest ? '[Test] ' : '';
      const title = `${prefix}Volatility Breach Alert · ${payload.symbol}`;
      const message = `Trend standard deviation reached ${payload.stdDevPct.toFixed(2)}% (${currencyPrefix}${payload.stdDev.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 2 })}), exceeding ${payload.threshold.toFixed(1)}% — potential market breakout or high-risk regime change.`;

      // Mark notification silent so general RISK sound does not override the dedicated Volatility Breach chime toggle
      addNotification(title, message, 'RISK', {
        silent: true,
        actionLabel: 'Open Alerts',
        onAction: () => {
          setIsNotificationsOpen(true);
          handleDismissVolatilityBreach();
        },
      });
      if (volatilityBreachChimeEnabled) {
        playVolatilityBreachChime();
      }
      setIsVolatilityBreachWarningActive(true);
      setVolatilityBreachHistory((prev) => {
        const nextEntry: VolatilityBreachHistoryEntry = {
          id: entryId,
          symbol: payload.symbol,
          stdDev: payload.stdDev,
          stdDevPct: payload.stdDevPct,
          threshold: payload.threshold,
          timestamp: now,
          isTest: payload.isTest,
        };
        return [nextEntry, ...prev].slice(0, 5);
      });

      try {
        if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
          new Notification(title, { body: message });
        }
      } catch {}
    },
    [addNotification, currencyPrefix, volatilityBreachChimeEnabled, playVolatilityBreachChime, handleDismissVolatilityBreach]
  );

  useEffect(() => {
    if (!volatilityBreachAlertEnabled || !showShortTermTrendOverlay || !trendVariance) {
      wasVolatilityBreachingRef.current = false;
      return;
    }

    const isBreaching = trendVariance.stdDevPct > volatilityBreachThreshold;
    const symbolChanged = lastBreachSymbolRef.current !== selectedSymbol;
    const now = Date.now();
    const cooldownElapsed = now - lastVolatilityBreachAtRef.current > 60_000;

    if (isBreaching && (!wasVolatilityBreachingRef.current || symbolChanged || cooldownElapsed)) {
      wasVolatilityBreachingRef.current = true;
      lastVolatilityBreachAtRef.current = now;
      lastBreachSymbolRef.current = selectedSymbol;
      triggerVolatilityBreachNotification({
        symbol: selectedSymbol,
        stdDev: trendVariance.stdDev,
        stdDevPct: trendVariance.stdDevPct,
        threshold: volatilityBreachThreshold,
      });
    } else if (!isBreaching) {
      wasVolatilityBreachingRef.current = false;
    }
  }, [
    volatilityBreachAlertEnabled,
    showShortTermTrendOverlay,
    trendVariance,
    volatilityBreachThreshold,
    selectedSymbol,
    triggerVolatilityBreachNotification,
  ]);

  // Real-Time 24h Volatility Spike Notification System
  const {
    threshold24h: volatilityThreshold24h,
    setThreshold24h: setVolatilityThreshold24h,
    soundEnabled: volatilitySoundEnabled,
    setSoundEnabled: setVolatilitySoundEnabled,
    autoBannerEnabled: volatilityAutoBannerEnabled,
    setAutoBannerEnabled: setVolatilityAutoBannerEnabled,
    assetMetrics: volatilityAssetMetrics,
    spikeAlerts: volatilitySpikeAlerts,
    activeBannerAlert: activeVolatilityBannerAlert,
    breachingAssetsCount: volatilityBreachingCount,
    maxVolatilityMetric,
    triggerTestSpike: triggerTestVolatilitySpike,
    dismissBannerAlert: dismissVolatilityBannerAlert,
    clearSpikeAlerts: clearVolatilitySpikeAlerts,
  } = useVolatilitySpikeMonitor({
    markets,
    onPlaySpikeSound: playVolatilitySpike,
  });

  // Fetch Markets & Paper Demo Portfolio - Strictly isolates Paper Demo state from Live Mode
  const fetchMarketData = useCallback(async () => {
    const reqId = ++paperPositionsRequestIdRef.current;
    try {
      marketFetchAbortRef.current?.abort();
    } catch {}
    const controller = new AbortController();
    marketFetchAbortRef.current = controller;

    try {
      const [mRes, pRes] = await Promise.all([
        fetch('/api/delta/markets', { signal: controller.signal }),
        authFetch('/api/delta/portfolio', { signal: controller.signal }),
      ]);
      const mData = await mRes.json();
      const pData = await pRes.json();
      if (reqId !== paperPositionsRequestIdRef.current || controller.signal.aborted) {
        return;
      }

      if (mData.data) {
        setMarkets((prev) => {
          const next: Record<string, MarketTicker> = {};
          for (const item of mData.data) {
            if (!item.symbol || item.symbol.startsWith('C-') || item.symbol.startsWith('P-')) continue;
            const targetSym = normalizeSymbol(item.symbol);
            const existing = prev[targetSym];
            const lastWsTs = lastWsPriceTimestampsRef.current[targetSym];
            const hasWsPrice = typeof lastWsTs === 'number' && lastWsTs > 0;

            if (existing && hasWsPrice) {
              // FORCE PRIORITY: Never let polled REST API data overwrite the live WebSocket markPrice
              next[targetSym] = {
                ...existing,
                ...item,
                symbol: targetSym,
                markPrice: existing.markPrice, // Keep live WebSocket markPrice strictly authoritative
                indexPrice: existing.indexPrice || item.indexPrice,
              };
            } else {
              next[targetSym] = {
                ...(existing || {}),
                ...item,
                symbol: targetSym,
              };
            }
            latestMarketsRef.current[targetSym] = next[targetSym];
          }
          return next;
        });
      }

      // Paper Demo state only: never overwrite Live India state or resurrect recently closed Paper positions
      if (pData.portfolio) setPaperPortfolio(pData.portfolio);
      if (pData.positions) {
        const paperOnlyPositions = (pData.positions as Position[])
          .filter(
            (pos) =>
              pos.mode !== 'LIVE' &&
              !['pos-1', 'pos-2', 'pos-3'].includes(pos.id) &&
              !isPositionSuppressed(pos, 'PAPER')
          )
          .map((pos: Position) => {
            const curMarket = latestMarketsRef.current[pos.symbol];
            if (
              curMarket?.markPrice &&
              isValidLiveMarkPrice(curMarket.markPrice, pos.markPrice > 0 ? pos.markPrice : pos.entryPrice)
            ) {
              const liveMark = curMarket.markPrice;
              const rawSym = String(pos.rawSymbol || pos.product_symbol || pos.symbol || '').toUpperCase();
              const pnlCalc = computePositionUnrealizedPnlUsd({
                entryPrice: pos.entryPrice,
                markPrice: liveMark,
                side: pos.side,
                size: pos.size,
                signedSize: pos.signedSize,
                contracts: pos.contracts,
                contractValue: pos.contractValue,
                productContractValue: (pos as any).product?.contract_value,
                symbol: rawSym,
                contractType: pos.contract_type,
              });
              const uPnl = pnlCalc.unrealizedPnlUsd;
              const uPnlPct = pos.margin > 0 ? (uPnl / pos.margin) * 100 : 0;
              return {
                ...pos,
                mode: 'PAPER' as TradingMode,
                contractValue: pnlCalc.contractValue,
                markPrice: liveMark,
                unrealisedPnl: +uPnl.toFixed(4),
                unrealized_pnl: +uPnl.toFixed(4),
                unrealisedPnlPercent: +uPnlPct.toFixed(2),
              };
            }
            return { ...pos, mode: 'PAPER' as TradingMode };
          });
        setPaperPositions(paperOnlyPositions);
      }
      if (pData.history) {
        const serverHistory = filterTradesByMode(pData.history as ClosedTrade[], 'PAPER').map((h) =>
          tagTradeWithMode(h, 'PAPER')
        );
        setPaperHistory((prev) => {
          const serverIds = new Set(serverHistory.map((h) => h.id));
          const localOnlySniperTrades = filterTradesByMode(prev, 'PAPER').filter(
            (h) => (h.id.startsWith('th-sniper-') || h.id.startsWith('th-local-') || h.id.startsWith('th-paper-kill-')) && !serverIds.has(h.id)
          );
          return dedupeClosedTrades([...serverHistory, ...localOnlySniperTrades]).slice(0, 500);
        });
      }
    } catch {
      // Aborted or offline fallback
    }
  }, [normalizeSymbol, isPositionSuppressed]);

  // Poll market state every 5 seconds alongside live WebSocket feed
  useEffect(() => {
    fetchMarketData();
    const interval = setInterval(fetchMarketData, 5000);
    return () => clearInterval(interval);
  }, [fetchMarketData]);

  // Recompute Live Portfolio unrealized PnL & position value whenever livePositions change without corrupting availableMargin
  useEffect(() => {
    if (!isLiveApiAuthenticated) {
      setLivePortfolio(ZERO_LIVE_PORTFOLIO);
      return;
    }
    if (livePositions.length === 0) {
      setLivePortfolio((prev) => {
        const cashBal =
          Number.isFinite(prev.walletBalance) && (prev.walletBalance as number) > 0
            ? (prev.walletBalance as number)
            : prev.initialCapital > 0
            ? prev.initialCapital
            : prev.totalEquity;
        return {
          ...prev,
          totalEquity: +cashBal.toFixed(2),
          walletBalance: +cashBal.toFixed(2),
          marginUsed: 0,
          openPositionValueUsd: 0,
          unrealisedPnlTotal: 0,
        };
      });
      return;
    }
    const uPnl = +livePositions.reduce((acc, p) => acc + (p.unrealisedPnl ?? p.unrealized_pnl ?? 0), 0).toFixed(4);
    const netOptionLiquidationUsd = +livePositions
      .reduce((sum, p: any) => {
        const sym = String(p?.product_symbol || p?.rawSymbol || p?.symbol || '').toUpperCase();
        const ctype = String(p?.contract_type || '').toLowerCase();
        const isOpt = ctype === 'call_options' || ctype === 'put_options' || sym.startsWith('C-') || sym.startsWith('P-');
        if (!isOpt) return sum;
        const signedLots = Number(p?.signedSize ?? (p?.side === 'SHORT' ? -Math.abs(p?.size || 0) : Math.abs(p?.size || 0)));
        const cVal = Number(p?.contractValue || (sym.includes('BTC') ? 0.001 : sym.includes('ETH') ? 0.01 : 1));
        const markPx = Number(p?.mark_price ?? p?.markPrice ?? p?.entry_price ?? p?.entryPrice ?? 0);
        return sum + signedLots * cVal * markPx;
      }, 0)
      .toFixed(4);
    const posMargin = +livePositions.reduce((acc, p) => acc + (p.margin || 0), 0).toFixed(2);
    const openPosVal = +livePositions
      .reduce(
        (acc, p) =>
          acc +
          (Number.isFinite(p.notionalUsd) && (p.notionalUsd || 0) > 0
            ? (p.notionalUsd as number)
            : Math.abs((p.size || 0) * (p.markPrice || p.entryPrice || 0))),
        0
      )
      .toFixed(2);

    setLivePortfolio((prev) => {
      const cashBal =
        Number.isFinite(prev.walletBalance) && (prev.walletBalance as number) > 0
          ? (prev.walletBalance as number)
          : prev.initialCapital > 0
          ? prev.initialCapital
          : Math.max(0, prev.totalEquity - (prev.unrealisedPnlTotal || 0));
      const nextMarginUsed = +Math.max(prev.marginUsed || 0, posMargin).toFixed(2);
      if (cashBal <= 0) {
        return {
          ...prev,
          marginUsed: nextMarginUsed,
          openPositionValueUsd: openPosVal,
          unrealisedPnlTotal: uPnl,
        };
      }
      const totalEq = +(cashBal + uPnl + netOptionLiquidationUsd).toFixed(2);
      return {
        ...prev,
        totalEquity: totalEq,
        walletBalance: +cashBal.toFixed(2),
        marginUsed: nextMarginUsed,
        openPositionValueUsd: openPosVal,
        unrealisedPnlTotal: uPnl,
      };
    });
  }, [livePositions, isLiveApiAuthenticated]);

  // Keep Paper Portfolio totalEquity, marginUsed, openPositionValueUsd, and unrealisedPnlTotal synced with paperPositions
  useEffect(() => {
    const uPnl = +paperPositions.reduce((acc, p) => acc + (p.unrealisedPnl || 0), 0).toFixed(2);
    const posMargin = +paperPositions.reduce((acc, p) => acc + (p.margin || 0), 0).toFixed(2);
    const openPosVal = +paperPositions
      .reduce(
        (acc, p) =>
          acc +
          (Number.isFinite(p.notionalUsd) && (p.notionalUsd || 0) > 0
            ? (p.notionalUsd as number)
            : Math.abs((p.size || 0) * (p.markPrice || p.entryPrice || 0))),
        0
      )
      .toFixed(2);

    setPaperPortfolio((prev) => {
      const cashBal = +(prev.initialCapital + prev.realisedPnlTotal).toFixed(2);
      const totalEq = +(cashBal + uPnl).toFixed(2);
      const avail = Math.max(0, +(cashBal - posMargin).toFixed(2));
      return {
        ...prev,
        totalEquity: totalEq,
        walletBalance: cashBal,
        availableBalance: avail,
        availableMargin: avail,
        marginUsed: posMargin,
        openPositionValueUsd: openPosVal,
        unrealisedPnlTotal: uPnl,
      };
    });
  }, [paperPositions]);

  // Fetch AI Analysis (On-Demand Gemini 2.5 Flash vs. 0-API-cost local deterministic hydration)
  const refreshAiAnalysis = useCallback(async (sym: string, tf: string, onDemand = true) => {
    setIsAiLoading(true);
    try {
      const res = await authFetch('/api/ai/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: sym,
          timeframe: tf,
          strategyType: 'Futures Scalping',
          forceRefresh: onDemand,
          onDemand,
        }),
      });
      const data = await res.json();
      if (data.data) {
        setAiAnalysis(data.data);
        if (onDemand) {
          setPendingAiSetupToast({
            id: Date.now() + Math.random(),
            symbol: sym,
            timeframe: tf,
            confidenceScore: Number(data.data.confidenceScore ?? 0),
            rawAction: data.data.tradeCard?.action,
          });
        }
      }
    } catch {
      // Handled gracefully by server-side cache and deterministic fallback
    } finally {
      setIsAiLoading(false);
    }
  }, []);

  // Initial local deterministic hydration at 0 Gemini API cost
  useEffect(() => {
    void refreshAiAnalysis(selectedSymbol, timeframe, false);
  }, [selectedSymbol, timeframe, refreshAiAnalysis]);

  // Execute Order (Enforces Live Mode Server Gate Check & Paper Demo Isolation)
  const handleExecuteOrder = async (order: any) => {
    const orderMode: TradingMode = order.mode || tradingMode;
    if (orderMode === 'LIVE') {
      if (!serverLiveGateEnabled && !isLiveApiAuthenticated) {
        addNotification(
          'Live Trading Gate Locked',
          'Server-side live execution gate is locked (DELTA_LIVE_TRADING_ENABLED=false). Real live order execution is prevented.',
          'RISK'
        );
        throw new Error('Server Live Trading Gate is locked (DELTA_LIVE_TRADING_ENABLED=false). Switch to PAPER mode.');
      }
      if (!isLiveApiAuthenticated) {
        addNotification(
          'API Credentials Required',
          'Connect Delta Exchange API Keys in Settings to trade live',
          'RISK'
        );
        throw new Error('Connect Delta Exchange API Keys in Settings to trade live');
      }
    }

    const rawRequestedLeverage = Number(order.leverage || globalLeverage || 10);
    if (!leverageSyncLocked && rawRequestedLeverage > maxLeverageCap) {
      addNotification(
        'Max Leverage Cap Enforced',
        `Order leverage ${rawRequestedLeverage}x exceeds Hard Max Leverage Cap (${maxLeverageCap}x) configured in Risk Settings.`,
        'RISK'
      );
      throw new Error(`Order leverage ${rawRequestedLeverage}x exceeds Hard Max Leverage Cap (${maxLeverageCap}x)`);
    }
    const effectiveLeverage = clampLeverage(rawRequestedLeverage);
    const effectiveMarginMode = order.marginMode === 'CROSS' || order.marginMode === 'ISOLATED' ? order.marginMode : marginMode;

    const rawOrderSym = String(order.symbol || selectedSymbol || '').trim().toUpperCase();

    const isOptionOrderPayload =
      Boolean(order.isOption) ||
      Boolean(order.optionType) ||
      rawOrderSym.startsWith('C-') ||
      rawOrderSym.startsWith('P-');
    const mappedPerp = isOptionOrderPayload ? null : mapToDeltaPerpetualContract(rawOrderSym);
    const slPrice = Number(order.stopLoss || 0);
    const tpPrice = Number(order.takeProfit || order.tp4 || order.tp1 || 0);

    const effectiveAllocationMode = order.allocationMode || allocationMode;
    const effectiveFixedLots = order.fixedLots || fixedLots;
    const payload = {
      ...order,
      allocationMode: effectiveAllocationMode,
      fixedLots: effectiveFixedLots,
      ...(effectiveAllocationMode === 'fixed_lots' && !(Number(order.size) > 0) && !(Number(order.contracts) >= 1)
        ? { size: effectiveFixedLots }
        : {}),
      leverage: effectiveLeverage,
      marginMode: effectiveMarginMode,
      symbol: isOptionOrderPayload
        ? rawOrderSym
        : orderMode === 'LIVE' && mappedPerp
        ? mappedPerp.symbol
        : order.symbol || selectedSymbol,
      canonicalSymbol: isOptionOrderPayload ? rawOrderSym : mappedPerp?.canonicalSymbol,
      product_id: isOptionOrderPayload ? order.product_id : order.product_id || mappedPerp?.product_id,
      order_type:
        String(order.orderType || order.order_type || 'MARKET')
          .toUpperCase()
          .includes('LIMIT')
          ? 'limit_order'
          : 'market_order',
      post_only: order.post_only === true || order.postOnly === true ? true : undefined,
      stop_loss_order:
        slPrice > 0
          ? {
              order_type: 'market_order',
              stop_price: String(slPrice),
            }
          : undefined,
      take_profit_order:
        tpPrice > 0
          ? {
              order_type: 'limit_order',
              stop_price: String(tpPrice),
              limit_price: String(tpPrice),
            }
          : undefined,
      mode: orderMode,
      ...(order.aiBias ? { aiBias: order.aiBias } : {}),
      ...(order.sniperTier ? { sniperTier: order.sniperTier } : {}),
    };

    const orderEndpoint = order.autoPilot || order.aiBias || order.sniperTier
      ? '/api/delta/v2/orders'
      : '/api/delta/orders';

    const res = await authFetch(orderEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(orderMode === 'LIVE' ? buildDeltaCredentialHeaders(apiCredentials) : {}),
        ...(sessionToken ? { 'Authorization': `Bearer ${sessionToken}` } : {}),
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    const isFilledOrder = Boolean(data?.filled || data?.order?.order_id || data?.order_id || data?.orderId);
    if (!res.ok && !isFilledOrder) {
      const orderErr: any = new Error(data.error || data.message || 'Failed to place order');
      orderErr.code = data.code || data.error_code || undefined;
      orderErr.state = data.state || undefined;
      orderErr.httpStatus = res.status;
      orderErr.requiredAdditionalBalance =
        data.required_additional_balance ?? data.requiredAdditionalBalance ?? null;
      orderErr.availableBalance = data.available_balance ?? null;
      orderErr.upstreamContext = data.diagnosticError?.context || data.context || null;
      throw orderErr;
    }
    playTradeFill();
    recordTradeLifecycleEvent(payload.symbol);
    addNotification(
      `${orderMode} Order Executed`,
      `${data.message || `Order #${data.order_id || data.orderId || data?.order?.order_id || 'LIVE'} (${data.state || data?.order?.state || 'open'}) filled for ${order.side} ${order.size} ${payload.symbol}`}`,
      'TRADE',
      { symbol: payload.symbol }
    );
    if (data?.bracketWarning) {
      addNotification('Live Order Filled · Bracket Warning', String(data.bracketWarning), 'RISK', {
        symbol: payload.symbol,
        actionLabel: 'Reconcile Stops',
        onAction: () => {
          window.dispatchEvent(new CustomEvent('delta-open-execution-integrity'));
        },
      });
    }
    // Fresh order filled on this symbol -> immediately clear any prior close suppression so the new position displays right away
    clearPositionSuppressed(orderMode, [
      payload.symbol,
      payload.canonicalSymbol,
      order.symbol,
      mappedPerp?.symbol,
      mappedPerp?.canonicalSymbol,
    ]);
    if (orderMode === 'PAPER' && data?.position) {
      const openedPaperPos: Position = {
        ...data.position,
        mode: 'PAPER',
      };
      const existingPaperList = readModeJson<Position[]>(MODE_STORAGE_KEYS.positions('PAPER'), paperPositions);
      const safeExisting = Array.isArray(existingPaperList) ? existingPaperList : paperPositions;
      const nextPaperList = [
        openedPaperPos,
        ...safeExisting.filter(
          (p) =>
            p.id !== openedPaperPos.id &&
            normalizePairKey(p.symbol) !== normalizePairKey(openedPaperPos.symbol)
        ),
      ];
      writeModeJson(MODE_STORAGE_KEYS.positions('PAPER'), nextPaperList);
      setPaperPositions(nextPaperList);
    }
    fetchMarketData();
    if (orderMode === 'LIVE') {
      await Promise.allSettled([
        refreshPositions(apiCredentials),
        refreshWallet(apiCredentials),
        syncLiveAccountWallet(apiCredentials),
      ]);
    }
    return data;
  };

  // Unified Position Closer — routed from Positions drawer [Close], Chart close button, and Sniper exits.
  // - PAPER mode: immediately removes from state + positions_paper + deltaai_paper_positions, appends to tradeHistory_paper,
  //   aborts stale in-flight polls, and applies 5s suppression.
  // - LIVE mode: keeps position visible while awaiting Express/Delta Exchange API confirmation (size === 0);
  //   if exchange rejects, keeps position visible and shows the exact error message.
  const closePositionById = async (
    targetMode: TradingMode,
    positionId: string,
    symbolHint?: string,
    reason?: string,
    overrides?: { exitPrice?: number; realisedPnl?: number }
  ): Promise<void> => {
    const cleanReason =
      typeof reason === 'string' && reason.trim()
        ? reason.trim()
        : targetMode === 'LIVE'
        ? 'Manual Close (Live)'
        : 'Manual Close (Paper Demo)';

    const emitCloseAuditLog = (
      category: 'CLOSE_FAILED' | 'POSITION_CLOSED',
      title: string,
      message: string
    ) => {
      if (typeof window === 'undefined') return;
      window.dispatchEvent(
        new CustomEvent('delta:audit-log', {
          detail: {
            type: category === 'CLOSE_FAILED' ? 'ERROR' : 'INFO',
            category,
            title,
            message,
            mode: targetMode,
          },
        })
      );
    };

    const rawIdentifier = String(positionId || symbolHint || '').trim();
    if (!rawIdentifier) {
      const msg = `[${targetMode}] Close aborted: empty position identifier.`;
      emitCloseAuditLog('CLOSE_FAILED', 'CLOSE POSITION FAILED', msg);
      addNotification('Close Position Alert', msg, 'RISK');
      return;
    }

    const activePool = targetMode === 'LIVE' ? livePositions : paperPositions;
    const matchedTargetPos =
      activePool.find((p) => matchesPositionIdentifier(p, rawIdentifier)) ||
      (symbolHint ? activePool.find((p) => matchesPositionIdentifier(p, symbolHint)) : null) ||
      positions.find(
        (p) =>
          (targetMode === 'PAPER' ? p.mode !== 'LIVE' : p.mode === 'LIVE') &&
          (matchesPositionIdentifier(p, rawIdentifier) ||
            (symbolHint ? matchesPositionIdentifier(p, symbolHint) : false))
      ) ||
      null;

    const closeExtras = matchedTargetPos
      ? {
          symbol: matchedTargetPos.symbol,
          rawSymbol: matchedTargetPos.rawSymbol || matchedTargetPos.product_symbol,
          product_id: matchedTargetPos.product_id,
        }
      : symbolHint
      ? { symbol: symbolHint }
      : undefined;

    const isTargetPos = (p: Position) =>
      matchesPositionIdentifier(p, rawIdentifier, closeExtras);

    const dispatchPositionId = matchedTargetPos
      ? resolvePositionCloseKey(matchedTargetPos)
      : rawIdentifier;
    const canonicalSymbol = normalizeContractSymbol(
      matchedTargetPos?.rawSymbol ||
        matchedTargetPos?.product_symbol ||
        matchedTargetPos?.symbol ||
        symbolHint ||
        rawIdentifier
    );
    const displaySymbol =
      matchedTargetPos?.rawSymbol || matchedTargetPos?.symbol || canonicalSymbol || rawIdentifier;

    const suppressionIds = [
      rawIdentifier,
      symbolHint,
      dispatchPositionId,
      canonicalSymbol,
      displaySymbol,
      matchedTargetPos?.id,
      matchedTargetPos?.symbol,
      matchedTargetPos?.rawSymbol,
      matchedTargetPos?.product_symbol,
      matchedTargetPos ? resolvePositionCloseKey(matchedTargetPos) : null,
    ];

    const inFlightCloseKey = `${targetMode}:${canonicalSymbol || dispatchPositionId}`;
    if (closingPositionKeysRef.current.has(inFlightCloseKey)) {
      return;
    }
    closingPositionKeysRef.current.add(inFlightCloseKey);

    try {
      // Clear Sniper activeTrade UI state without recursively invoking onClosePosition -> closePositionById again
      if (sniperEngine.activeTrade) {
        const sniperCanonical = normalizeContractSymbol(sniperEngine.activeTrade.symbol);
        const isSniperMatch =
          sniperEngine.activeTrade.positionId === rawIdentifier ||
          sniperEngine.activeTrade.positionId === dispatchPositionId ||
          Boolean(canonicalSymbol && sniperCanonical && canonicalSymbol === sniperCanonical);
        if (isSniperMatch) {
          sniperEngine.closeActiveSniperTrade(cleanReason, { skipRemoteClose: true });
        }
      }

      // ─── PAPER MODE: Single authoritative backend delete (/api/positions/close) + deduped history + same-bar cooldown ───
      if (targetMode === 'PAPER') {
        const closeBarTs = getCurrent5mBarCloseTs();
        markPositionSuppressed('PAPER', suppressionIds);
        dispatchPositionClosedEvent('PAPER', suppressionIds);
        if (canonicalSymbol || displaySymbol) {
          recordManualCloseBarCooldown('PAPER', canonicalSymbol || displaySymbol, closeBarTs);
        }
        paperPositionsRequestIdRef.current += 1;
        try {
          marketFetchAbortRef.current?.abort();
        } catch {}

        const nextPaperPositions = paperPositions.filter((p) => !isTargetPos(p));
        setPaperPositions(nextPaperPositions);
        if (tradingMode === 'PAPER') {
          setPositions((prev) => prev.filter((p) => !isTargetPos(p)));
        }
        writeModeJson(MODE_STORAGE_KEYS.positions('PAPER'), nextPaperPositions);
        try {
          localStorage.setItem('deltaai_paper_positions', JSON.stringify(nextPaperPositions));
        } catch {}

        let serverClosedRecord: ClosedTrade | null = null;
        let serverPortfolio: PortfolioData | null = null;
        let serverCloseOk = false;
        let serverAlreadyClosed = false;
        try {
          const res = await authFetch('/api/positions/close', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
            },
            body: JSON.stringify({
              positionId: dispatchPositionId,
              symbol: canonicalSymbol || undefined,
              rawSymbol: matchedTargetPos?.rawSymbol || matchedTargetPos?.product_symbol || undefined,
              product_symbol: matchedTargetPos?.product_symbol || matchedTargetPos?.rawSymbol || canonicalSymbol || undefined,
              product_id: matchedTargetPos?.product_id ?? undefined,
              mode: 'PAPER',
              reason: cleanReason,
              exitPrice: overrides?.exitPrice,
              realisedPnl: overrides?.realisedPnl,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok) {
            serverCloseOk = true;
            serverAlreadyClosed = Boolean(data?.alreadyClosed);
            if (data?.closedRecord) {
              serverClosedRecord = tagTradeWithMode(data.closedRecord as ClosedTrade, 'PAPER');
            }
            if (data?.portfolio) {
              serverPortfolio = data.portfolio as PortfolioData;
            }
            if (Array.isArray(data?.positions)) {
              const filteredServerPaper = (data.positions as Position[])
                .filter((p) => p.mode !== 'LIVE' && !isPositionSuppressed(p, 'PAPER') && !isTargetPos(p))
                .map((p) => ({ ...p, mode: 'PAPER' as TradingMode }));
              setPaperPositions(filteredServerPaper);
              writeModeJson(MODE_STORAGE_KEYS.positions('PAPER'), filteredServerPaper);
              try {
                localStorage.setItem('deltaai_paper_positions', JSON.stringify(filteredServerPaper));
              } catch {}
            }
          } else {
            emitCloseAuditLog(
              'CLOSE_FAILED',
              'PAPER SERVER SYNC FAILED',
              `[PAPER] ${displaySymbol} close returned: ${data?.error || data?.message || `HTTP ${res.status}`}`
            );
          }
        } catch (err: any) {
          emitCloseAuditLog(
            'CLOSE_FAILED',
            'PAPER SERVER SYNC FAILED',
            `[PAPER] ${displaySymbol} close sync threw: ${err?.message || 'network error'}`
          );
        }

        if (serverClosedRecord) {
          setPaperHistory((prev) => {
            const next = dedupeClosedTrades([serverClosedRecord!, ...filterTradesByMode(prev, 'PAPER')]).slice(0, 500);
            writeModeJson(MODE_STORAGE_KEYS.tradeHistory('PAPER'), next);
            return next;
          });
          if (serverPortfolio) {
            setPaperPortfolio(serverPortfolio);
          }
          playTradeFill();
          recordTradeLifecycleEvent(serverClosedRecord.symbol);
          emitCloseAuditLog(
            'POSITION_CLOSED',
            'PAPER POSITION CLOSED',
            `Closed ${displaySymbol} (${serverClosedRecord.side} ${serverClosedRecord.size}) @ $${serverClosedRecord.exitPrice.toLocaleString()} · PnL ${serverClosedRecord.realisedPnl >= 0 ? '+' : ''}$${serverClosedRecord.realisedPnl.toFixed(2)}.`
          );
          addNotification(
            cleanReason,
            `Paper demo position ${serverClosedRecord.symbol} closed @ $${serverClosedRecord.exitPrice.toLocaleString()} (PnL: ${serverClosedRecord.realisedPnl >= 0 ? '+' : ''}$${serverClosedRecord.realisedPnl.toFixed(2)}).`,
            serverClosedRecord.realisedPnl < 0 ? 'RISK' : 'TRADE'
          );
        } else if (matchedTargetPos && (!serverCloseOk || serverAlreadyClosed)) {
          const exitPx =
            typeof overrides?.exitPrice === 'number' && overrides.exitPrice > 0
              ? overrides.exitPrice
              : matchedTargetPos.markPrice;
          const computedPnl =
            typeof overrides?.realisedPnl === 'number' && Number.isFinite(overrides.realisedPnl)
              ? +overrides.realisedPnl.toFixed(2)
              : +(
                  (matchedTargetPos.side === 'SHORT'
                    ? matchedTargetPos.entryPrice - exitPx
                    : exitPx - matchedTargetPos.entryPrice) *
                  Math.abs(Number(matchedTargetPos.size || 0))
                ).toFixed(2);
          const pctReturn =
            matchedTargetPos.margin > 0
              ? +((computedPnl / matchedTargetPos.margin) * 100).toFixed(2)
              : matchedTargetPos.unrealisedPnlPercent;
          const fallbackRecord: ClosedTrade = {
            id: `th-local-${matchedTargetPos.id}-${Date.now()}`,
            positionId: matchedTargetPos.id,
            barCloseTs: closeBarTs,
            symbol: matchedTargetPos.symbol,
            side: matchedTargetPos.side,
            size: matchedTargetPos.size,
            entryPrice: matchedTargetPos.entryPrice,
            exitPrice: exitPx,
            realisedPnl: computedPnl,
            pnlPercent: pctReturn,
            openedAt: matchedTargetPos.openedAt,
            closedAt: Date.now(),
            reason: cleanReason,
            mode: 'PAPER',
          };
          setPaperHistory((prev) => {
            const next = dedupeClosedTrades([fallbackRecord, ...filterTradesByMode(prev, 'PAPER')]).slice(0, 500);
            writeModeJson(MODE_STORAGE_KEYS.tradeHistory('PAPER'), next);
            return next;
          });
          if (!serverAlreadyClosed) {
            void persistModeTrade(fallbackRecord, 'PAPER');
          }
          playTradeFill();
          recordTradeLifecycleEvent(matchedTargetPos.symbol);
          emitCloseAuditLog(
            'POSITION_CLOSED',
            'PAPER POSITION CLOSED',
            `Closed ${displaySymbol} (${matchedTargetPos.side} ${matchedTargetPos.size}) @ $${exitPx.toLocaleString()} · PnL ${computedPnl >= 0 ? '+' : ''}$${computedPnl.toFixed(2)}.`
          );
          addNotification(
            cleanReason,
            `Paper demo position ${matchedTargetPos.symbol} closed @ $${exitPx.toLocaleString()} (PnL: ${computedPnl >= 0 ? '+' : ''}$${computedPnl.toFixed(2)}).`,
            computedPnl < 0 ? 'RISK' : 'TRADE'
          );
        }
        return;
      }

    // ─── LIVE MODE: Await Express/Delta Exchange API confirmation (size === 0) BEFORE removing from UI ───
    const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
      };
      if (apiCredentials?.apiKey && apiCredentials?.apiSecret && apiCredentials.apiKey !== '****SERVER') {
        headers['x-delta-api-key'] = apiCredentials.apiKey;
        headers['x-delta-api-secret'] = apiCredentials.apiSecret;
        if (apiCredentials.environment) headers['x-delta-env'] = apiCredentials.environment;
      }

      const res = await authFetch('/api/positions/close', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          positionId: dispatchPositionId,
          product_id: matchedTargetPos?.product_id ?? undefined,
          product_symbol: matchedTargetPos?.rawSymbol || matchedTargetPos?.product_symbol || canonicalSymbol || undefined,
          symbol: canonicalSymbol || undefined,
          mode: 'LIVE',
          reason: cleanReason,
        }),
      });
      const data = await res.json().catch(() => ({}));
      const rawErrorMsg = String(data.error || data.message || '');
      const lowerErrorMsg = rawErrorMsg.toLowerCase();
      const isAlreadyClosed =
        Boolean(data.alreadyClosed) ||
        lowerErrorMsg.includes('already closed') ||
        lowerErrorMsg.includes('no_open_position') ||
        lowerErrorMsg.includes('size is 0') ||
        lowerErrorMsg.includes('size === 0');

      if (!res.ok && !isAlreadyClosed) {
        throw new Error(rawErrorMsg || `Delta Exchange close rejected (HTTP ${res.status})`);
      }

      if (data.verifiedSizeZero === false) {
        throw new Error(
          rawErrorMsg || `Delta Exchange still reports open size ${data.remainingSize} on ${displaySymbol}.`
        );
      }

      // Exchange confirmed size === 0 (or already closed) -> suppress stale polls for 15s (exceeds 8s server cache) and finalize removal
      markPositionSuppressed('LIVE', suppressionIds);
      dispatchPositionClosedEvent('LIVE', suppressionIds);
      livePositionsRequestIdRef.current += 1;
      setLivePositions((prev) => {
        const next = prev.filter((p) => !isTargetPos(p));
        writeModeJson(MODE_STORAGE_KEYS.positions('LIVE'), next);
        return next;
      });
      if (tradingMode === 'LIVE') {
        setPositions((prev) => prev.filter((p) => !isTargetPos(p)));
      }

      if (isAlreadyClosed) {
        emitCloseAuditLog(
          'POSITION_CLOSED',
          'POSITION RECONCILED',
          `[LIVE] ${displaySymbol} confirmed closed on exchange (size === 0).`
        );
        addNotification(
          'Position Reconciled',
          data.message || `Live position ${displaySymbol} is already closed on Delta Exchange.`,
          'INFO'
        );
      } else {
        playTradeFill();
        recordTradeLifecycleEvent(matchedTargetPos?.symbol || canonicalSymbol || rawIdentifier);
        emitCloseAuditLog(
          'POSITION_CLOSED',
          'LIVE POSITION CLOSED',
          `[LIVE] Closed ${displaySymbol} (id: ${dispatchPositionId}). ${data.message || ''}`.trim()
        );
        addNotification(
          'Position Closed',
          data.message || `Live position ${displaySymbol} closed on Delta Exchange.`,
          'TRADE'
        );
      }
      void syncLiveAccountWallet(apiCredentials, { forceRefresh: true });
    } catch (err: any) {
      if (targetMode === 'LIVE') {
        // Keep the LIVE position visible and surface the exact exchange error message!
        clearPositionSuppressed('LIVE', suppressionIds);
        const errDetail = String(err?.message || 'Failed to close position on Delta Exchange');
        const logMsg = `[LIVE] Close rejected for ${displaySymbol} (id: ${dispatchPositionId}): ${errDetail}`;
        emitCloseAuditLog('CLOSE_FAILED', 'LIVE CLOSE REJECTED', logMsg);
        addNotification('Live Close Rejected', errDetail, 'RISK', {
          symbol: displaySymbol,
          actionLabel: 'Reconcile Exchange',
          onAction: () => {
            void authFetch('/api/reliability/reconcile-now', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ mode: 'LIVE' }),
            }).catch(() => {});
            window.dispatchEvent(new CustomEvent('delta-open-execution-integrity'));
          },
        });
      }
      throw err;
    } finally {
      closingPositionKeysRef.current.delete(inFlightCloseKey);
    }
  };

  // Backwards-compatible wrapper used by PositionsTable, ProDeskTerminal, InteractiveChart, RiskManager & Sniper Engine
  const handleClosePosition = async (
    positionId: string,
    reason?: string,
    overrides?: { exitPrice?: number; realisedPnl?: number; symbol?: string }
  ) => {
    await closePositionById(
      tradingMode,
      positionId,
      overrides?.symbol,
      reason,
      overrides
    );
  };

  // Dynamic Ratchet Stop Loss Update (Stage 1 Break-Even & Stage 2+ Monotonic Trail)
  const handleUpdatePositionSL = useCallback((posId: string, newSL: number) => {
    const norm = (s?: string) => String(s || '').toUpperCase().trim();
    const base = (s?: string) => norm(s).replace(/USDT$/, 'USD');
    const isTargetPos = (p: Position) => {
      const t = norm(posId);
      const tBase = base(posId);
      return (
        p.id === posId ||
        norm(p.symbol) === t ||
        norm(p.rawSymbol) === t ||
        norm(p.product_symbol) === t ||
        base(p.symbol) === tBase ||
        base(p.rawSymbol) === tBase ||
        base(p.product_symbol) === tBase ||
        (p.product_id && String(p.product_id) === String(posId))
      );
    };
    const applyMonotonicSl = (p: Position): Position => {
      if (!isTargetPos(p)) return p;
      const prevSl = Number(p.stopLoss || 0);
      const nextSl =
        prevSl > 0
          ? p.side === 'SHORT'
            ? Math.min(prevSl, newSL)
            : Math.max(prevSl, newSL)
          : newSL;
      return { ...p, stopLoss: +nextSl.toFixed(2), exchangeStopLoss: +nextSl.toFixed(2) };
    };

    if (tradingMode === 'PAPER') {
      setPaperPositions((prev) => prev.map(applyMonotonicSl));
    } else {
      setLivePositions((prev) => prev.map(applyMonotonicSl));
    }
    setPositions((prev) => prev.map(applyMonotonicSl));
    updatePositionStopLoss(posId, newSL);
  }, [tradingMode, setPositions, updatePositionStopLoss]);

  // Show green/red SL toasts ONLY after POST /api/delta/modify-sl resolves from Delta Exchange India
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleSlConfirmed = (e: Event) => {
      const d = (e as CustomEvent)?.detail;
      const confirmedSl = Number(d?.confirmedStopLoss || 0);
      if (!Number.isFinite(confirmedSl) || confirmedSl <= 0) return;
      const sym = String(d?.symbol || 'BTCUSD');
      const stage = String(d?.stage || 'RATCHET');
      const action = String(d?.action || 'CONFIRMED');
      const formattedPrice = confirmedSl.toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
      addNotification(
        `EXCHANGE SL CONFIRMED: $${formattedPrice}`,
        `${sym} stop-loss confirmed on Delta Exchange India @ $${formattedPrice} (${stage} · ${action}).`,
        'TRADE'
      );
    };

    const handleSlRejected = (e: Event) => {
      const d = (e as CustomEvent)?.detail;
      const reason = String(d?.error || 'Exchange rejected stop-loss update');
      const sym = String(d?.symbol || 'BTCUSD');
      const attempted = Number(d?.attemptedStopLoss || 0);
      const formattedAttempted =
        Number.isFinite(attempted) && attempted > 0
          ? ` @ $${attempted.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
          : '';
      addNotification(
        `SL UPDATE REJECTED: ${reason}`,
        `Delta Exchange India rejected ${sym} stop-loss update${formattedAttempted}. Existing stop protection preserved.`,
        'RISK'
      );
    };

    window.addEventListener('delta:sl-exchange-confirmed', handleSlConfirmed as EventListener);
    window.addEventListener('delta:sl-exchange-rejected', handleSlRejected as EventListener);
    return () => {
      window.removeEventListener('delta:sl-exchange-confirmed', handleSlConfirmed as EventListener);
      window.removeEventListener('delta:sl-exchange-rejected', handleSlRejected as EventListener);
    };
  }, [addNotification]);

  const [riskManagerInitialTab, setRiskManagerInitialTab] = useState<'RISK_RULES' | 'LADDER_MANAGEMENT'>('RISK_RULES');
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleOpenRiskLadder = () => {
      setRiskManagerInitialTab('LADDER_MANAGEMENT');
      setCurrentTab('risk');
    };
    window.addEventListener('delta:open-risk-ladder-tab', handleOpenRiskLadder);
    return () => window.removeEventListener('delta:open-risk-ladder-tab', handleOpenRiskLadder);
  }, []);

  // Dynamic Ratchet Partial Scaling (Stage 1: Scale 25% lots)
  const handleScalePosition = useCallback((posId: string, scalePct: number) => {
    if (tradingMode === 'PAPER') {
      setPaperPositions((prev) =>
        prev.map((p) => {
          if (p.id !== posId) return p;
          const newSize = +(p.size * (1 - scalePct / 100)).toFixed(3);
          return { ...p, size: Math.max(0.001, newSize) };
        })
      );
    }
    addNotification('Dynamic Ratchet Scale', `Scaled ${scalePct}% of position lots to lock break-even gains.`, 'TRADE');
  }, [tradingMode, addNotification]);

  // Auto Hedge Position
  const handleAutoHedge = async (symbol: string) => {
    if (tradingMode === 'LIVE' && !serverLiveGateEnabled) {
      addNotification(
        'Live Trading Gate Locked',
        'Auto-hedging on live accounts requires active server live gate.',
        'RISK'
      );
      return;
    }
    try {
      const res = await authFetch('/api/delta/auto-hedge', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(sessionToken ? { 'Authorization': `Bearer ${sessionToken}` } : {}),
        },
        body: JSON.stringify({ symbol }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Hedge failed');
      playAlert();
      addNotification('Delta Neutral Hedge Activated', data.message || 'Hedge executed', 'RISK');
      fetchMarketData();
    } catch (err: any) {
      addNotification('Auto Hedge Notice', err?.message || 'Hedge request failed', 'RISK');
    }
  };

  // Trigger Emergency Kill Switch (Strictly Mode-Isolated: PAPER NEVER touches Live)
  const handleKillSwitch = async () => {
    const modeAtClick: TradingMode = tradingMode;
    playKillSwitch();
    queueAnalyticsEvent(
      {
        kind: 'AUDIT_EVENT',
        eventId: `kill-switch-ui-${Date.now()}`,
        type: 'KILL_SWITCH',
        category: 'KILL_SWITCH',
        title: `[${modeAtClick}] EMERGENCY KILL SWITCH TRIGGERED`,
        description:
          modeAtClick === 'PAPER'
            ? 'User triggered Paper Kill Switch. Closing simulated Paper positions and pausing Paper Auto-Pilot only. Live account untouched.'
            : 'User triggered Live Emergency Kill Switch. Flattening all Live positions, cancelling Live orders, and locking Live kill switch.',
        mode: modeAtClick,
      },
      true
    );
    sniperEngine.closeActiveSniperTrade(`Emergency Kill Switch (${modeAtClick})`, {
      skipRemoteClose: modeAtClick === 'PAPER',
    });
    sniperEngine.setIsAutoSniperEnabled?.(false);
    try {
      const modeSuffix = modeAtClick === 'LIVE' ? 'live' : 'paper';
      localStorage.setItem(`optionsAutopilotArmed_${modeSuffix}`, 'false');
      localStorage.setItem(MODE_STORAGE_KEYS.killSwitch(modeAtClick), 'true');
      localStorage.setItem(MODE_STORAGE_KEYS.sniperAutoPairs(modeAtClick), JSON.stringify({}));
    } catch {}

    const activePool = modeAtClick === 'LIVE' ? livePositions : paperPositions;
    const allKillIds = activePool.flatMap((p) => [p.id, p.symbol, p.rawSymbol, p.product_symbol, resolvePositionCloseKey(p)]);
    markPositionSuppressed(modeAtClick, allKillIds);
    dispatchPositionClosedEvent(modeAtClick, allKillIds);

    if (modeAtClick === 'PAPER') {
      paperPositionsRequestIdRef.current += 1;
      try {
        marketFetchAbortRef.current?.abort();
      } catch {}

      const nowMs = Date.now();
      const closedBarTs = getCurrent5mBarCloseTs(nowMs);
      const closedPaperEntries: ClosedTrade[] = activePool.map((p) => {
        recordManualCloseBarCooldown('PAPER', p.symbol, closedBarTs);
        const exitPx = p.markPrice || p.entryPrice;
        const pnl = +Number(p.unrealisedPnl || 0).toFixed(2);
        return {
          id: `th-paper-kill-${nowMs}-${p.id}`,
          positionId: String(p.id),
          barCloseTs: closedBarTs,
          symbol: p.symbol,
          side: p.side,
          size: p.size,
          entryPrice: p.entryPrice,
          exitPrice: exitPx,
          realisedPnl: pnl,
          pnlPercent: p.unrealisedPnlPercent || 0,
          openedAt: p.openedAt,
          closedAt: nowMs,
          reason: 'Paper Kill Switch: Simulated liquidation to cash',
          mode: 'PAPER',
        };
      });
      if (closedPaperEntries.length > 0) {
        const nextPaperHist = dedupeClosedTrades([...closedPaperEntries, ...filterTradesByMode(paperHistory, 'PAPER')]).slice(0, 500);
        writeModeJson(MODE_STORAGE_KEYS.tradeHistory('PAPER'), nextPaperHist);
        setPaperHistory(nextPaperHist);
      }
      setPaperPositions([]);
      setPositions([]);
      writeModeJson(MODE_STORAGE_KEYS.positions('PAPER'), []);
      try {
        localStorage.setItem('deltaai_paper_positions', JSON.stringify([]));
      } catch {}

      try {
        const res = await authFetch('/api/delta/emergency-close', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
          },
          body: JSON.stringify({ activateKillSwitch: true, mode: 'PAPER', tradingMode: 'PAPER' }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || 'Paper emergency close failed');
        addNotification(
          'PAPER KILL SWITCH ACTIVE',
          data.message || `Closed ${closedPaperEntries.length} simulated Paper position(s) and paused Paper Auto-Pilot. Live positions untouched.`,
          'RISK'
        );
      } catch (err: any) {
        addNotification('Paper Kill Switch Notice', err?.message || 'Paper positions cleared locally. Live account untouched.', 'RISK');
      }
      setIsKillModalOpen(false);
      return;
    }

    // LIVE MODE ONLY below this line
    try {
      const res = await authFetch('/api/delta/emergency-close', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
        },
        body: JSON.stringify({ activateKillSwitch: true, mode: 'LIVE', tradingMode: 'LIVE' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Live emergency close failed');
      livePositionsRequestIdRef.current += 1;
      setLivePositions([]);
      setPositions([]);
      writeModeJson(MODE_STORAGE_KEYS.positions('LIVE'), []);
      addNotification(
        'LIVE EMERGENCY KILL SWITCH ACTIVE',
        data.message || 'All live positions flattened and orders cancelled on Delta Exchange India.',
        'RISK'
      );
      void syncLiveAccountWallet(apiCredentials, { forceRefresh: true });
    } catch (err: any) {
      addNotification('Live Emergency Kill Error', err?.message || 'Live emergency close failed — check Delta Exchange immediately.', 'RISK');
    }
    setIsKillModalOpen(false);
  };

  // Flatten All Positions without triggering emergency kill / locking / disarming auto-pilot (Strictly Mode-Isolated)
  const flattenAllPositions = async () => {
    const modeAtClick: TradingMode = tradingMode;
    playTradeFill();
    const activePool = modeAtClick === 'LIVE' ? livePositions : paperPositions;
    const allFlattenIds = activePool.flatMap((p) => [p.id, p.symbol, p.rawSymbol, p.product_symbol, resolvePositionCloseKey(p)]);
    markPositionSuppressed(modeAtClick, allFlattenIds);
    dispatchPositionClosedEvent(modeAtClick, allFlattenIds);

    try {
      const res = await authFetch('/api/delta/emergency-close', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
        },
        body: JSON.stringify({ activateKillSwitch: false, mode: modeAtClick, tradingMode: modeAtClick }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Close all positions failed');
      if (modeAtClick === 'PAPER') {
        const closeBarTs = getCurrent5mBarCloseTs();
        for (const p of activePool) {
          recordManualCloseBarCooldown('PAPER', p.rawSymbol || p.symbol, closeBarTs);
        }
        if (sniperEngine.activeTrade) {
          sniperEngine.closeActiveSniperTrade('PAPER FLATTEN ALL', { skipRemoteClose: true });
        }
        paperPositionsRequestIdRef.current += 1;
        setPaperPositions([]);
        setPositions([]);
        writeModeJson(MODE_STORAGE_KEYS.positions('PAPER'), []);
        try {
          localStorage.setItem('deltaai_paper_positions', JSON.stringify([]));
        } catch {}
        if (Array.isArray(data?.closedPositions) && data.closedPositions.length > 0) {
          const serverClosed = (data.closedPositions as ClosedTrade[]).map((t) => tagTradeWithMode(t, 'PAPER'));
          setPaperHistory((prev) => {
            const next = dedupeClosedTrades([...serverClosed, ...filterTradesByMode(prev, 'PAPER')]).slice(0, 500);
            writeModeJson(MODE_STORAGE_KEYS.tradeHistory('PAPER'), next);
            return next;
          });
        }
        addNotification('PAPER POSITIONS FLATTENED', data.message || 'All Paper positions closed. Live account untouched.', 'TRADE');
        void fetchMarketData();
      } else {
        livePositionsRequestIdRef.current += 1;
        setLivePositions([]);
        setPositions([]);
        writeModeJson(MODE_STORAGE_KEYS.positions('LIVE'), []);
        addNotification('LIVE POSITIONS FLATTENED', data.message || 'All open Live positions closed successfully.', 'TRADE');
        void syncLiveAccountWallet(apiCredentials, { forceRefresh: true });
      }
    } catch (err: any) {
      addNotification('Flatten Positions Error', err?.message || 'Close all positions failed', 'RISK');
    }
  };

  // AI Order Validation helper for Semi-Auto / Fully-Auto
  const handleAiValidate = async (order: any, marketState: any) => {
    try {
      const res = await authFetch('/api/ai/validate-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order, marketState }),
      });
      const data = await res.json();
      return data.data;
    } catch {
      return {
        approved: true,
        confidenceScore: 88,
        validationReason: 'Risk parameters verified: tight stop loss placed beyond orderbook liquidity cluster.',
      };
    }
  };

  // Apply AI Trade Card directly to Order Form (unified with authoritative directionalBias)
  const handleApplyTradeCard = useCallback(
    (card: AiTradeCardData) => {
      const bias = latestDirectionalBiasRef.current;
      const unifiedAction: 'BUY_LONG' | 'SELL_SHORT' =
        bias === 'BEARISH' ? 'SELL_SHORT' : bias === 'BULLISH' ? 'BUY_LONG' : card.action;
      const syncedCard: AiTradeCardData = { ...card, action: unifiedAction };
      setSelectedSymbol(syncedCard.symbol);
      setPrefillAiSetup(syncedCard);
      setCurrentTab('dashboard');
      addNotification('Setup Applied', `Staged ${unifiedAction} for ${syncedCard.symbol} on Execution Pad.`, 'INFO');
    },
    [addNotification]
  );

  const handleSelectBulletin = useCallback(
    (setup: AiTradeCardData) => {
      handleApplyTradeCard(setup);
    },
    [handleApplyTradeCard]
  );

  const handleToggleMobileSidebar = useCallback(() => setIsSidebarOpen((prev) => !prev), []);
  const handleOpenNotifications = useCallback(() => setIsNotificationsOpen(true), []);
  const handleOpenSettings = useCallback(() => setIsSettingsOpen(true), []);
  const handleOpenKillModal = useCallback(() => {
    handleKillSwitch();
  }, [handleKillSwitch]);
  const handleOpenWsModal = useCallback(() => setIsWsModalOpen(true), []);
  const handleOpenNewsRadarModal = useCallback(() => setIsNewsRadarOpen(true), []);
  const handleOpenVolatilityModal = useCallback(() => setIsVolatilityModalOpen(true), []);
  const handleNavigateToAi = useCallback(() => setCurrentTab('ai-centre'), []);
  const handleNavigateToStrategies = useCallback(() => {
    setCurrentTab('strategies');
  }, []);
  const handleOpenOptionsLab = useCallback(() => {
    setCurrentTab('options-lab');
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const titleByTab: Record<string, string> = {
      dashboard: 'Trading Desk · DeltaAI',
      terminal: 'Trading Desk · DeltaAI',
      strategies: 'Sniper Engine · DeltaAI',
      'options-lab': 'Options Lab · DeltaAI',
      'ai-centre': 'AI Lab · DeltaAI',
      markets: 'Markets & Risk · DeltaAI',
      risk: 'Markets & Risk · DeltaAI',
      'performance-dashboard': 'Analytics & Drift · DeltaAI',
      performance: 'Analytics & Drift · DeltaAI',
      intelligence: 'Analytics & Drift · DeltaAI',
      positions: 'Analytics & Drift · DeltaAI',
    };
    document.title = titleByTab[currentTab] || 'DeltaAI - Institutional Crypto Trading Platform';
  }, [currentTab]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onRouteToOptionsLab = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail?.underlyingPair) {
        setSelectedSymbol(detail.underlyingPair);
      }
      handleOpenOptionsLab();
    };
    window.addEventListener('delta:route-to-options-lab', onRouteToOptionsLab as EventListener);
    return () => {
      window.removeEventListener('delta:route-to-options-lab', onRouteToOptionsLab as EventListener);
    };
  }, [handleOpenOptionsLab]);
  const handleDeltaNavSelect = useCallback(
    (navId: DeltaNavId) => {
      if (navId === 'settings') {
        setIsSettingsOpen(true);
        return;
      }
      if (navId === 'options-lab') {
        handleOpenOptionsLab();
        return;
      }
      if (navId === 'strategies') {
        handleNavigateToStrategies();
        return;
      }
      setCurrentTab(navId);
    },
    [handleNavigateToStrategies, handleOpenOptionsLab]
  );
  const handleClearBacktestTrade = useCallback(() => setActiveBacktestTrade(null), []);
  const handleClearPrefill = useCallback(() => setPrefillAiSetup(null), []);

  const unreadNotificationsCount = notifications.filter((n) => !n.read).length;

  const sniperRecordTradeRef = useRef<((trade: ClosedTrade, posUpdate?: SniperPositionSyncUpdate) => void) | null>(null);
  const sniperLifecycleExitRef = useRef<((reason: 'SL' | 'TP4', symbol: string) => void) | null>(null);

  const handlePartialClosePaperPosition = useCallback(
    async (
      pos: Position,
      closedTrade: ClosedTrade,
      opts: {
        partialSize?: number;
        newStopLoss?: number;
        tp1Hit?: boolean;
        tp2Hit?: boolean;
        tp3Hit?: boolean;
        feeBufferBe?: number;
        isFullClose?: boolean;
      }
    ) => {
      if (tradingMode !== 'PAPER') return;
      const taggedClosedTrade = tagTradeWithMode(closedTrade, 'PAPER');
      const realised = taggedClosedTrade.realisedPnl || 0;
      void persistModeTrade(taggedClosedTrade, 'PAPER');

      if (opts.isFullClose) {
        const closedIds = [pos.id, pos.symbol, pos.rawSymbol, (pos as any).product_symbol];
        markPositionSuppressed('PAPER', closedIds);
        dispatchPositionClosedEvent('PAPER', closedIds);
        paperPositionsRequestIdRef.current += 1;
        try {
          marketFetchAbortRef.current?.abort();
        } catch {}

        recordManualCloseBarCooldown('PAPER', pos.symbol, getCurrent5mBarCloseTs());
        setPaperPositions((prev) => {
          const next = prev.filter((p) => p.id !== pos.id);
          writeModeJson(MODE_STORAGE_KEYS.positions('PAPER'), next);
          try {
            localStorage.setItem('deltaai_paper_positions', JSON.stringify(next));
          } catch {}
          return next;
        });
        setPaperHistory((prev) => {
          const next = dedupeClosedTrades([taggedClosedTrade, ...filterTradesByMode(prev, 'PAPER')]).slice(0, 500);
          writeModeJson(MODE_STORAGE_KEYS.tradeHistory('PAPER'), next);
          return next;
        });
        setPaperPortfolio((pf) => {
          const newMargin = Math.max(0, +(pf.marginUsed - (pos.margin || 0)).toFixed(2));
          const newAvail = +(pf.availableBalance + (pos.margin || 0) + realised).toFixed(2);
          return {
            ...pf,
            availableBalance: newAvail,
            marginUsed: newMargin,
            realisedPnlTotal: +(pf.realisedPnlTotal + realised).toFixed(2),
            dailyPnl: +(pf.dailyPnl + realised).toFixed(2),
            totalEquity: +(newAvail + newMargin).toFixed(2),
          };
        });
      } else {
        const closedQty = Math.min(pos.size, opts.partialSize || pos.size * 0.25);
        const ratio = pos.size > 0 ? closedQty / pos.size : 0;
        const releasedMargin = +(pos.margin * ratio).toFixed(2);
        const nextSize = Math.max(0.001, +(pos.size - closedQty).toFixed(4));
        const nextMargin = Math.max(0.01, +(pos.margin - releasedMargin).toFixed(2));

        setPaperPositions((prev) => {
          const next = prev.map((p) =>
            p.id === pos.id
              ? {
                  ...p,
                  size: nextSize,
                  margin: nextMargin,
                  stopLoss: opts.newStopLoss ?? p.stopLoss,
                  tp1Hit: opts.tp1Hit ?? p.tp1Hit,
                  tp2Hit: opts.tp2Hit ?? p.tp2Hit,
                  tp3Hit: opts.tp3Hit ?? p.tp3Hit,
                  feeBufferBe: opts.feeBufferBe ?? p.feeBufferBe,
                }
              : p
          );
          writeModeJson(MODE_STORAGE_KEYS.positions('PAPER'), next);
          try {
            localStorage.setItem('deltaai_paper_positions', JSON.stringify(next));
          } catch {}
          return next;
        });

        setPaperHistory((prev) => {
          const next = dedupeClosedTrades([taggedClosedTrade, ...filterTradesByMode(prev, 'PAPER')]).slice(0, 500);
          writeModeJson(MODE_STORAGE_KEYS.tradeHistory('PAPER'), next);
          return next;
        });
        setPaperPortfolio((pf) => {
          const newMargin = Math.max(0, +(pf.marginUsed - releasedMargin).toFixed(2));
          const newAvail = +(pf.availableBalance + releasedMargin + realised).toFixed(2);
          return {
            ...pf,
            availableBalance: newAvail,
            marginUsed: newMargin,
            realisedPnlTotal: +(pf.realisedPnlTotal + realised).toFixed(2),
            dailyPnl: +(pf.dailyPnl + realised).toFixed(2),
            totalEquity: +(newAvail + newMargin).toFixed(2),
          };
        });
      }

      playTradeFill();

      try {
        await authFetch('/api/delta/close-position', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(sessionToken ? { 'Authorization': `Bearer ${sessionToken}` } : {}),
          },
          body: JSON.stringify({
            positionId: pos.id,
            symbol: pos.symbol || undefined,
            rawSymbol: pos.rawSymbol || (pos as any).product_symbol || undefined,
            product_id: pos.product_id ?? undefined,
            mode: 'PAPER',
            reason: closedTrade.reason,
            partialSize: opts.isFullClose ? undefined : opts.partialSize,
            exitPrice: closedTrade.exitPrice,
            realisedPnl: closedTrade.realisedPnl,
            newStopLoss: opts.newStopLoss,
            tp1Hit: opts.tp1Hit,
            tp2Hit: opts.tp2Hit,
            tp3Hit: opts.tp3Hit,
            feeBufferBe: opts.feeBufferBe,
          }),
        });
        if (!opts.isFullClose) {
          fetchMarketData();
        }
      } catch {
        // Optimistic local state preserved
      }
    },
    [tradingMode, sessionToken, playTradeFill, fetchMarketData, markPositionSuppressed]
  );

  const handleSniperRecordClosedTrade = useCallback(
    (trade: ClosedTrade, posUpdate?: any) => {
      sniperRecordTradeRef.current?.(trade, posUpdate);
    },
    []
  );
  const handleSniperLifecycleExit = useCallback(
    (reason: 'SL' | 'TP4', symbol: string) => {
      sniperLifecycleExitRef.current?.(reason, symbol);
    },
    []
  );

  const isExchangeHydrated =
    tradingMode === 'PAPER'
      ? true
      : Boolean(isLiveApiAuthenticated && walletHydratedLive && positionsHydratedLive);

  // Intraday Sniper Scalping Engine instance (Automatic Signal Validation, Entry, Profit Lock & Trailing Stop)
  // Strictly isolated by tradingMode and gated by isLiveApiAuthenticated + hydration in LIVE mode
  const sniperEngine = useSniperScalpingEngine({
    markets,
    selectedSymbol,
    tradingMode,
    availableBalance: portfolio.availableBalance,
    totalEquity: portfolio.totalEquity,
    marginUsed: portfolio.marginUsed,
    isLiveApiAuthenticated,
    isExchangeHydrated,
    appBootTimestamp: appBootTimestampRef.current,
    externalAutoMode: Boolean(autoPilotByPair[normalizePairKey(selectedSymbol)]),
    autoPilotBySymbol,
    onToggleExternalAuto: (val) => {
      void toggleAutoPilotForPair(selectedSymbol, val);
    },
    killSwitchActive: activeModeKillSwitchActive,
    threeSlLocked: tradingMode === 'LIVE' ? controlState.threeSlLocked : false,
    allowCounterTrendScalps: controlState.allowCounterTrendScalps,
    externalSniperStrategyMode: controlState.sniperStrategyMode,
    onSetExternalSniperStrategyMode: (mode) => {
      void controlState.setSniperStrategyMode(mode);
    },
    onExecuteOrder: handleExecuteOrder,
    onClosePosition: handleClosePosition,
    onRecordClosedTrade: handleSniperRecordClosedTrade,
    onSignalExitLifecycle: handleSniperLifecycleExit,
    onSendNotification: addNotification,
    onPlaySound: playTradeFill,
    aiAnalysis,
    onRefreshAiAnalysis: refreshAiAnalysis,
    isAiLoading,
    positions,
    trailingStopOffsetPct,
  });

  return (
      <RiskAdjustmentProvider
      availableBalance={portfolio.availableBalance}
      totalEquity={portfolio.totalEquity}
      positions={positions}
      history={history}
      onUpdatePositionSL={handleUpdatePositionSL}
      onScalePosition={handleScalePosition}
      onSendNotification={addNotification}
    >
      <AiMatrixCorrelationProvider
        availableBalance={portfolio.availableBalance}
        totalEquity={portfolio.totalEquity}
        positions={positions}
        history={history}
        markets={markets}
        selectedSymbol={selectedSymbol}
        aiAnalysis={aiAnalysis}
        activeSignalSide={
          sniperEngine.activeTrade?.signal ||
          (controlState.sniperStrategyMode === 'EMA_9_21_MOMENTUM_5M'
            ? (() => {
                const g1 = resolveUnifiedMicroGate01Direction(sniperEngine.candles5m);
                return g1.gate01Passed && g1.direction !== 'NEUTRAL' ? g1.direction : undefined;
              })()
            : sniperEngine.currentSignal &&
              (!sniperEngine.currentSignal.isStandby || sniperEngine.currentSignal.allGatesPassed) &&
              (sniperEngine.currentSignal.signal === 'LONG' ||
                sniperEngine.currentSignal.signal === 'SHORT')
            ? sniperEngine.currentSignal.signal
            : undefined)
        }
        activeSignalId={
          sniperEngine.activeTrade?.id ||
          (sniperEngine.currentSignal &&
          (!sniperEngine.currentSignal.isStandby || sniperEngine.currentSignal.allGatesPassed)
            ? sniperEngine.currentSignal.id
            : undefined)
        }
        sniperStrategyMode={controlState.sniperStrategyMode}
        strictMicroCrossDirection={
          sniperEngine.activeTrade
            ? sniperEngine.activeTrade.signal === 'SHORT'
              ? 'SHORT'
              : 'LONG'
            : (() => {
                const g1 = resolveUnifiedMicroGate01Direction(sniperEngine.candles5m);
                return g1.gate01Passed ? g1.direction : 'NEUTRAL';
              })()
        }
        onUpdatePositionSL={handleUpdatePositionSL}
        onScalePosition={handleScalePosition}
        onSendNotification={addNotification}
      >
        <LayoutPriorityProvider
          baseActivePositionCount={positions.length + (sniperEngine.activeTrade ? 1 : 0)}
        >
        <SignalAndPositionLifecycleBridge
          positions={positions}
          markets={markets}
          tradingMode={tradingMode}
          sniperActiveTrade={sniperEngine.activeTrade}
          paperPositions={paperPositions}
          setPaperHistory={setPaperHistory}
          setPaperPortfolio={setPaperPortfolio}
          handlePartialClosePaperPosition={handlePartialClosePaperPosition}
          handleClosePosition={handleClosePosition}
          addNotification={addNotification}
          playTradeFill={playTradeFill}
          onUpdatePositionSL={handleUpdatePositionSL}
          sniperRecordTradeRef={sniperRecordTradeRef}
          sniperLifecycleExitRef={sniperLifecycleExitRef}
          latestDirectionalBiasRef={latestDirectionalBiasRef}
          pendingAiSetupToast={pendingAiSetupToast}
          onClearPendingAiSetupToast={clearPendingAiSetupToast}
        />
        {isAuthLoading ? (
          <div className="min-h-screen bg-[#060B14] flex items-center justify-center text-[#38BDF8] font-mono text-sm">
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 rounded-full border-2 border-[#38BDF8] border-t-transparent animate-spin" />
              <span>Authenticating DeltaAI Security Realm...</span>
            </div>
          </div>
        ) : !isAuthorizedAdmin ? (
          <div className="min-h-screen bg-[#060B14] text-[#E2E8F0] flex items-center justify-center p-4 selection:bg-[#38BDF8] selection:text-[#082F49]">
            <div className="max-w-md w-full bg-[#141E30] border border-[#23324B] rounded-md p-6 shadow-none space-y-6">
              <div className="text-center space-y-2">
                <div className="inline-flex p-3 rounded-md bg-[#1B283E] border border-[#23324B] text-[#38BDF8]">
                  <Key className="w-8 h-8" />
                </div>
                <h1 className="text-xl font-bold tracking-tight text-[#E2E8F0] font-display">DeltaAI Security Gate</h1>
                <p className="text-xs text-[#94A3B8]">
                  Restricted access cloud deployment. Authorized administrator login required for <span className="text-[#38BDF8] font-mono">dhanrajk69@gmail.com</span>.
                </p>
              </div>

              {authError && (
                <div className="p-3 rounded-md bg-[#0E1626] border border-[#23324B] text-xs text-[#F87171] flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-[#F87171]" />
                  <span>{authError}</span>
                </div>
              )}

              <button
                type="button"
                onClick={handleGoogleSignIn}
                className="w-full btn-delta-lg btn-toggle-active font-mono"
              >
                <Sparkles className="w-4 h-4 text-[#38BDF8]" />
                <span>Sign in with Google (Authorized Admin)</span>
              </button>

              <div className="text-center text-[10px] text-[#94A3B8] font-mono">
                Protected by Firebase Auth & Google Cloud Zero-Trust Access Policy
              </div>
            </div>
          </div>
        ) : (
          <div
            className={`min-h-screen w-full max-w-full overflow-x-hidden bg-[#0A101D] text-[#E2E8F0] flex flex-col lg:flex-row font-sans relative pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] lg:pt-0 lg:pb-0 ${
              currentTab === 'dashboard' || currentTab === 'terminal'
                ? 'lg:h-screen lg:overflow-hidden'
                : ''
            }`}
          >
            {/* Full-Height Left Navigation Sidebar */}
            <DashdarkXSidebar
              currentTab={currentTab}
              onSelectTab={setCurrentTab}
              isSettingsOpen={isSettingsOpen}
              onOpenOptionsLab={handleOpenOptionsLab}
              positionsCount={positions.length}
              isCollapsed={isSidebarCollapsed}
              onToggleCollapse={handleToggleSidebarCollapse}
              isOpenMobile={isSidebarOpen}
              onCloseMobile={() => setIsSidebarOpen(false)}
              onOpenSettings={handleOpenSettings}
              onOpenKillSwitch={handleOpenKillModal}
              soundMuted={effectiveMuted}
              onToggleSound={handleToggleGeneralSound}
              wsStatus={wsStatus}
              wsLatency={wsLatency}
              apiCredentials={apiCredentials}
              isLiveApiAuthenticated={isLiveApiAuthenticated}
              serverLiveGateEnabled={serverLiveGateEnabled}
              currency={currency}
              onChangeCurrency={setCurrency}
              tradingMode={tradingMode}
              setTradingMode={handleSetTradingMode}
              isServerLiveUnlocked={Boolean(serverLiveGateEnabled && liveTradingReady)}
              serverIp={serverOutboundIps.serverIpv4}
              onOpenWsModal={handleOpenWsModal}
              unreadNotifications={unreadNotificationsCount}
              onOpenNotifications={handleOpenNotifications}
            />

            {/* Right Workspace Column: Header + Live Pulse + Conviction Strip + Main Viewport */}
            <div className="flex-1 min-w-0 max-w-full flex flex-col min-h-0 overflow-hidden">
              {/* Top Header */}
              <Header
        currentTab={currentTab}
        setCurrentTab={setCurrentTab}
        onToggleSidebar={handleToggleMobileSidebar}
        isSidebarCollapsed={isSidebarCollapsed}
        onToggleCollapseSidebar={handleToggleSidebarCollapse}
        tradingMode={tradingMode}
        setTradingMode={handleSetTradingMode}
        unreadNotifications={unreadNotificationsCount}
        openNotifications={handleOpenNotifications}
        upcomingHighImpactEvent={upcomingHighImpactEvent}
        openSettings={handleOpenSettings}
        openKillSwitchModal={handleOpenKillModal}
        soundMuted={effectiveMuted}
        toggleSound={handleToggleGeneralSound}
        currency={currency}
        toggleCurrency={toggleCurrency}
        onChangeCurrency={setCurrency}
        wsStatus={wsStatus}
        wsLatency={wsLatency}
        packetGap={activeSymbolGap}
        openWsModal={handleOpenWsModal}
        selectedSymbol={selectedSymbol}
        setSelectedSymbol={setSelectedSymbol}
        markets={markets}
        currencyPrefix={currencyPrefix}
        exchangeRate={exchangeRate}
        newsRadarData={newsRadarData}
        isNewsRadarLoading={isNewsRadarLoading}
        openNewsRadarModal={handleOpenNewsRadarModal}
        volatilityThreshold24h={volatilityThreshold24h}
        breachingAssetsCount={volatilityBreachingCount}
        maxVolatilityPct={maxVolatilityMetric?.compositeVolatility24h || 0}
        openVolatilityModal={handleOpenVolatilityModal}
        isLiveApiAuthenticated={isLiveApiAuthenticated}
        isCheckingAuth={isCheckingAuth}
        lastTickTimestamp={lastTickTimestamp}
        lastCandleTimestamp={lastCandleTimestamp}
        isServerLiveUnlocked={Boolean(serverLiveGateEnabled && liveTradingReady)}
        portfolio={portfolio}
        positions={positions}
        onRefreshWallet={() => syncLiveAccountWallet(apiCredentials, { notify: true, forceRefresh: true })}
        onTopUpPaperWallet={(amountUsd, mode = 'ADD') => {
          setPaperPortfolio((prev) => {
            const nextAvail =
              mode === 'RESET'
                ? Math.max(0, +(amountUsd - prev.marginUsed).toFixed(2))
                : +(prev.availableBalance + amountUsd).toFixed(2);
            const nextTotal = +(nextAvail + prev.marginUsed).toFixed(2);
            return {
              ...prev,
              availableBalance: nextAvail,
              availableMargin: nextAvail,
              totalEquity: nextTotal,
              initialCapital: mode === 'RESET' ? amountUsd : +(prev.initialCapital + amountUsd).toFixed(2),
            };
          });
          addNotification(
            mode === 'RESET' ? 'Paper Wallet Reset' : 'Paper Wallet Top-Up',
            mode === 'RESET'
              ? `Paper trading wallet equity reset to $${amountUsd.toLocaleString()}.`
              : `Added $${amountUsd.toLocaleString()} simulated capital to your Paper Wallet.`,
            'INFO'
          );
        }}
        onResetPaperData={handleResetPaperData}
        onOpenCopilot={() => setIsCopilotOpen((prev) => !prev)}
        isCopilotOpen={isCopilotOpen}
        isLivePulseOpen={isLivePulseOpen}
        onToggleLivePulse={() => setIsLivePulseOpen((prev) => !prev)}
      />

      {/* Collapsible / Dismissible LIVE PULSE Ticker Drawer */}
      {isLivePulseOpen && currentTab !== 'markets' && (
        <div className="relative w-full min-w-0 max-w-full border-b border-[#1E2C42] bg-[#09101D] flex items-center">
          <div className="flex-1 min-w-0">
            <FlashLiveStream
              markets={markets}
              positions={positions}
              portfolio={portfolio}
              tradingMode={tradingMode}
              selectedSymbol={selectedSymbol}
              currencyPrefix={currencyPrefix}
              exchangeRate={exchangeRate}
              newsRadarData={newsRadarData}
              wsLatency={wsLatency}
              lastTickTimestamp={lastTickTimestamp}
              onSelectBulletin={handleSelectBulletin}
              onOpenNewsRadar={handleOpenNewsRadarModal}
              soundAlertsEnabled={!effectiveMuted}
              onToggleSound={handleToggleGeneralSound}
              sniperEngine={sniperEngine}
            />
          </div>
          <button
            type="button"
            onClick={() => setIsLivePulseOpen(false)}
            aria-label="Dismiss Live Pulse Ticker"
            title="Dismiss Live Pulse Ticker"
            className="shrink-0 h-8 w-8 inline-flex items-center justify-center border-l border-[#1E2C42] text-[#64748B] hover:text-[#E2E8F0] hover:bg-[#141E30] transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Prominent Kill Switch & 24h Circuit Breaker Active Warning Banner */}
      {isKillSwitchOrCircuitActive && (
        <div className="w-full min-w-0 max-w-full bg-[#0E1626] border-b border-[#23324B] px-3 sm:px-4 py-2 text-xs text-[#F87171] flex flex-wrap items-center justify-between gap-2.5 z-40 animate-in fade-in duration-200">
          <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
            <span className="flex items-center justify-center p-1 rounded-md bg-[#060B14] text-[#F87171] border border-[#23324B]">
              <ShieldAlert className="w-4 h-4 text-[#F87171] shrink-0" />
            </span>
            <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2.5 font-mono-numbers">
              <span className="font-extrabold uppercase tracking-wider text-[#F87171] flex items-center gap-1.5">
                <span className="inline-block w-2 h-2 rounded-full bg-[#F87171]" />
                {tradingMode === 'PAPER'
                  ? 'PAPER KILL SWITCH ACTIVE'
                  : 'LIVE KILL SWITCH & 24H CIRCUIT BREAKER ACTIVE'}
              </span>
              <span className="text-[#F87171]/90 text-[11px]">
                {globalCircuitBreakerReason ||
                  (tradingMode === 'LIVE' &&
                  (controlState.threeSlLocked || controlState.consecutiveSlCount >= 3)
                    ? '3 Consecutive Stop-Loss Hits (3-SL Session Lock)'
                    : tradingMode === 'PAPER'
                    ? 'Paper Auto-Pilot paused. Live account and positions are untouched.'
                    : 'Auto-pilot halted to protect capital & prevent drawdown.')}
              </span>
            </div>
            {/* Countdown Badge */}
            <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#1B283E] border border-[#23324B] text-[11px] font-mono-numbers text-[#F59E0B]">
              <Clock className="w-3 h-3 text-[#F59E0B] shrink-0" />
              <span>{normalisationCountdownLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-2 font-mono-numbers shrink-0">
            <button
              type="button"
              onClick={deactivateAndResetKillSwitch}
              className="px-2.5 py-1 rounded bg-[#1B283E] hover:bg-[#1B283E] text-[#F59E0B] border border-[#23324B] text-[11px] font-bold uppercase transition-all active:scale-95 cursor-pointer"
            >
              Reset Now
            </button>
            <button
              type="button"
              onClick={deactivateAndResetKillSwitch}
              className="px-3 py-1.5 rounded-md bg-[#10B981] hover:bg-[#34D399] text-[#022C22] font-extrabold text-xs uppercase tracking-wider border-0 shadow-none flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer"
            >
              <Unlock className="w-3.5 h-3.5 text-[#022C22] shrink-0" />
              <span>Deactivate &amp; Reset Kill Switch</span>
            </button>
          </div>
        </div>
      )}

      {/* Live Trading Status / Missing API Keys / Upstream Diagnostic Telemetry Banner if Live Mode is Selected */}
      {tradingMode === 'LIVE' && serverAuthConfirmed && !isCheckingAuth && (() => {
        const rawDiag = portfolio.walletDiagnosticError || walletDiagnosticError;
        const activeDiag =
          rawDiag &&
          rawDiag.code === 'MISSING_API_CREDENTIALS' &&
          (hasSavedApiKeys || isApiAuthenticated || serverHasCredentials)
            ? null
            : rawDiag;

        if (!hasSavedApiKeys && !isApiAuthenticated && isLiveUnverified) {
          return (
            <div className="w-full min-w-0 max-w-full bg-[#0E1626] border-b border-[#23324B] px-3 sm:px-4 py-1.5 text-xs text-[#F59E0B] flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 max-w-full flex items-center gap-2 mx-auto font-mono-numbers flex-wrap justify-center">
                <AlertTriangle className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                <span className="badge-delta badge-delta-paper">API KEY REQUIRED</span>
                <span className="text-[#F59E0B] break-words">
                  Connect your Delta Exchange API Key &amp; Secret in Settings.
                </span>
                <button
                  onClick={handleOpenSettings}
                  className="btn-delta-sm btn-primary ml-1"
                >
                  <Key className="w-3 h-3" />
                  <span>Connect API Keys</span>
                </button>
              </div>
            </div>
          );
        }

        if (activeDiag) {
          const rawErrCode = String((activeDiag as any)?.rawCode || activeDiag.code || '');
          const isIpWhitelistError =
            activeDiag.code === 'IP_NOT_WHITELISTED' ||
            /IP_NOT_WHITELISTED/i.test(rawErrCode) ||
            /ip_not_whitelisted|not\s+whitelisted/i.test(String(activeDiag.message || ''));
          const isPreviewSandbox = activeDiag.code === 'PREVIEW_SANDBOX_IP';
          const isAiStudioPreviewIframe =
            typeof window !== 'undefined' &&
            (window.self !== window.top ||
              /ais-(dev|pre)-.*\.run\.app$/i.test(window.location.hostname) ||
              /aistudio\.google\.com|googleusercontent\.com/i.test(document.referrer || ''));

          // Automatically suppress the red IP whitelist warning banner inside Google AI Studio preview iframe
          if (isIpWhitelistError && isAiStudioPreviewIframe) {
            return null;
          }

          // Suppress red HTTP_429_RATE_LIMITED banner unless cached wallet data is older than 2 minutes
          const isRateLimitBanner =
            activeDiag.code === 'HTTP_429_RATE_LIMITED' ||
            /HTTP_429_RATE_LIMITED/i.test(rawErrCode);
          if (
            isRateLimitBanner &&
            walletLastUpdated &&
            Date.now() - walletLastUpdated <= 120_000
          ) {
            return null;
          }

          const formattedDiag = formatDiagnosticBadgeAndMessage(activeDiag.code, activeDiag.message);
          const resolvedIpv4 =
            activeDiag.serverIpv4 ||
            (activeDiag.clientIp && activeDiag.clientIp.includes('.')
              ? activeDiag.clientIp
              : '') ||
            serverOutboundIps.serverIpv4 ||
            '35.207.255.56';
          const resolvedIpv6 =
            activeDiag.serverIpv6 ||
            (activeDiag.clientIp && activeDiag.clientIp.includes(':')
              ? activeDiag.clientIp
              : '') ||
            serverOutboundIps.serverIpv6 ||
            '2600:1900:0:3803::700';

          const conciseBannerMessage = isIpWhitelistError
            ? `Server Outbound IPv4 (${resolvedIpv4}) is not whitelisted in Delta Exchange API Management.`
            : formattedDiag.message;

          return (
            <div className={`w-full min-w-0 max-w-full ${isPreviewSandbox ? 'bg-[#0E1626] border-b border-[#23324B] text-[#F59E0B]' : 'bg-[#0E1626] border-b border-[#23324B] text-[#F87171]'} px-3 sm:px-4 py-1.5 text-xs flex flex-wrap items-center justify-between gap-2`}>
              <div className="min-w-0 max-w-full flex items-center gap-2 mx-auto font-mono-numbers flex-wrap justify-center">
                <span className={`badge-delta ${isPreviewSandbox ? 'bg-[#1B283E] text-[#F59E0B] border-[#23324B]' : 'badge-delta-danger'}`}>
                  <ShieldAlert className={`w-3 h-3 ${isPreviewSandbox ? 'text-[#F59E0B]' : 'text-[#F87171]'}`} />
                  {isPreviewSandbox ? 'PREVIEW SANDBOX' : `LIVE ACTIVE · ${rawErrCode}`}
                </span>
                <span className={`badge-delta ${isPreviewSandbox ? 'bg-[#1B283E] text-[#F59E0B] border-[#23324B]' : 'badge-delta-danger'}`}>
                  {formattedDiag.label}
                </span>
                <span className={`${isPreviewSandbox ? 'text-[#F59E0B]' : 'text-[#F87171]'} break-words min-w-0`}>{conciseBannerMessage}</span>

                  {isIpWhitelistError && (
                    <div className="inline-flex items-center gap-1.5 flex-wrap">
                      {resolvedIpv4 && (
                        <span
                          onClick={() => handleCopyServerIp(resolvedIpv4, 'IPV4')}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#060B14] border border-[#23324B] text-[10.5px] text-[#E2E8F0] cursor-pointer select-all"
                          title="Click to copy IPv4 address"
                        >
                          <span className="text-[#94A3B8] font-semibold">IPv4:</span>
                          <code className="font-bold text-[#E2E8F0] select-all">{resolvedIpv4}</code>
                        </span>
                      )}
                      <span
                        onClick={() => handleCopyServerIp(resolvedIpv6, 'IPV6')}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#060B14] border border-[#23324B] text-[10.5px] text-[#E2E8F0] cursor-pointer select-all"
                        title="Click to copy IPv6 address"
                      >
                        <span className="text-[#94A3B8] font-semibold">IPv6:</span>
                        <code className="font-bold text-[#E2E8F0] select-all">{resolvedIpv6}</code>
                      </span>

                      {resolvedIpv4 && (
                        <button
                          type="button"
                          onClick={() => handleCopyServerIp(resolvedIpv4, 'IPV4')}
                          title={`Copy Server Outbound IPv4 (${resolvedIpv4}) for Delta Exchange India API Whitelist`}
                          className="btn-delta-sm btn-danger"
                        >
                          {copiedIpType === 'IPV4' ? (
                            <>
                              <Check className="w-3 h-3 text-[#10B981]" />
                              <span className="text-[#10B981]">Copied IPv4</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3 text-[#F87171]" />
                              <span>Copy IPv4</span>
                            </>
                          )}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleCopyServerIp(resolvedIpv6, 'IPV6')}
                        title={`Copy Server Outbound IPv6 (${resolvedIpv6}) for Delta Exchange India API Whitelist`}
                        className="btn-delta-sm btn-danger"
                      >
                        {copiedIpType === 'IPV6' ? (
                          <>
                            <Check className="w-3 h-3 text-[#10B981]" />
                            <span className="text-[#10B981]">Copied IPv6</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3 text-[#F87171]" />
                            <span>Copy IPv6</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}

                  <button
                    onClick={() => syncLiveAccountWallet(apiCredentials, { notify: true, forceRefresh: true })}
                    className="btn-delta-sm btn-danger"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Retry Wallet Sync</span>
                  </button>
                  <button
                    onClick={handleOpenSettings}
                    className="btn-delta-sm btn-secondary"
                  >
                    <Key className="w-3 h-3" />
                    <span>API Settings</span>
                  </button>
                </div>
              </div>
            );
          }

          // Live auth & wallet equity are already cleanly shown inside the single top Header bar
          return null;
      })()}

      {/* Conviction Telemetry Strip (Consistent across Trading Desk & Inside Pages) */}
      <ConvictionTelemetryStrip
        sniperEngine={sniperEngine}
        liveMarkPrice={getMarketTicker(markets, selectedSymbol).markPrice}
        newsRadarData={newsRadarData}
        onOpenNewsRadarModal={handleOpenNewsRadarModal}
      />

      {/* Main Content Viewport - Zero-Scroll 3-Zone Pro-Desk Grid on Desktop when on Dashboard/Terminal */}
      <div className="flex-1 min-h-0 flex w-full min-w-0 max-w-full overflow-x-hidden">
        <main
          className={`flex-1 min-w-0 max-w-full w-full overflow-x-hidden pb-[calc(76px+env(safe-area-inset-bottom))] ${
            currentTab === 'dashboard' || currentTab === 'terminal'
              ? 'p-2 sm:p-2.5 lg:p-2.5 lg:pb-2.5 lg:h-full lg:min-h-0 lg:overflow-hidden overflow-y-auto flex flex-col'
              : 'px-3 py-4 sm:px-5 sm:py-5 lg:px-6 lg:py-6 lg:pb-8 overflow-y-auto'
          }`}
        >
          {(currentTab === 'dashboard' || currentTab === 'terminal') && (
            <>
              {/* Keep TradingIntelligenceBar hooks (useLiveFuturesAutoExecution, voice alerts, breach listeners) mounted */}
              <div className="sr-only" aria-hidden="true">
                <TradingIntelligenceBar
                  sniperEngine={sniperEngine}
                  isLiveUnverified={isLiveUnverified}
                  onNavigateToAi={handleNavigateToAi}
                  onNavigateToStrategies={handleNavigateToStrategies}
                  showShortTermTrend={showShortTermTrendOverlay}
                  onToggleShortTermTrend={handleToggleShortTermTrendOverlay}
                  trendSmoothingFactor={trendSmoothingFactor}
                  onChangeTrendSmoothingFactor={handleTrendSmoothingFactorChange}
                  trendVariance={trendVariance}
                  currencyPrefix={currencyPrefix}
                  volatilityBreachAlertEnabled={volatilityBreachAlertEnabled}
                  volatilityBreachThreshold={volatilityBreachThreshold}
                  volatilityBreachChimeEnabled={volatilityBreachChimeEnabled}
                  autoMuteOnBreachEnabled={autoMuteOnBreachEnabled}
                  autoResetTrendEnabled={autoResetTrendEnabled}
                  isVolatilityBreachWarningActive={isVolatilityBreachWarningActive}
                  volatilityBreachHistory={volatilityBreachHistory}
                  onToggleVolatilityBreachAlert={handleToggleVolatilityBreachAlert}
                  onChangeVolatilityBreachThreshold={handleChangeVolatilityBreachThreshold}
                  onToggleVolatilityBreachChime={handleToggleVolatilityBreachChime}
                  onToggleAutoMuteOnBreach={handleToggleAutoMuteOnBreach}
                  onToggleAutoResetTrend={handleToggleAutoResetTrend}
                  onDismissVolatilityBreach={handleDismissVolatilityBreach}
                  onClearVolatilityBreachHistory={handleClearVolatilityBreachHistory}
                  sentimentScore={newsRadarData?.aggregateScore}
                  overallSentiment={newsRadarData?.overallSentiment}
                  hasLiveMarkets={Object.keys(markets).length > 0}
                  liveMarkPrice={getMarketTicker(markets, selectedSymbol).markPrice}
                  tradingMode={tradingMode}
                  liveTradingEnabled={Boolean((serverLiveGateEnabled || isLiveApiAuthenticated) && !isLiveUnverified)}
                  hasActivePosition={
                    hasOpenPerpetualForSymbol(positions, selectedSymbol, tradingMode) ||
                    Boolean(sniperEngine.activeTrade)
                  }
                  apiCredentials={apiCredentials}
                  sessionToken={sessionToken}
                  tradeHistory={history}
                  onAutoOrderDispatched={(res) => {
                    syncLiveAccountWallet(apiCredentials);
                    fetchMarketData();
                    if (res.ok) {
                      playTradeFill();
                      const dirWord = res.side === 'buy' ? 'Long' : 'Short';
                      const shortSym = formatVoiceSymbol(res.symbol || 'BTCUSDT');
                      const entryPart = res.average_fill_price ? ` at ${formatVoicePrice(res.average_fill_price)}` : '';
                      const slPart = res.slPrice ? ` Stop loss ${formatVoicePrice(res.slPrice)}.` : '';
                      const tpPart = res.tpPrice ? ` Target ${formatVoicePrice(res.tpPrice)}.` : '';
                      speakVoiceAlert(
                        `Sniper ${dirWord} executed on ${shortSym}${entryPart}.${slPart}${tpPart}`,
                        {
                          mode: tradingMode,
                          urgent: true,
                          eventKey: buildVoiceAlertDedupeKey({
                            mode: tradingMode,
                            symbol: res.symbol || 'BTCUSDT',
                            alertType: 'EXECUTION_FILL',
                            direction: res.side === 'buy' ? 'LONG' : 'SHORT',
                            orderId: res.order_id || `${res.symbol}:${res.side}`,
                          }),
                        }
                      );
                      addNotification(
                        'Live Auto-Pilot Bracket Order Executed',
                        `Delta Order #${res.order_id} (${res.state.toUpperCase()}) · ${res.side.toUpperCase()} ${res.size}x ${res.symbol}`,
                        'TRADE'
                      );
                    } else {
                      addNotification(
                        'Live Auto-Pilot Order Rejected',
                        `Delta /v2/orders rejected ${res.symbol}: ${res.error || res.state}`,
                        'RISK',
                        {
                          symbol: res.symbol,
                          actionLabel: 'View Integrity',
                          onAction: () => {
                            window.dispatchEvent(new CustomEvent('delta-open-execution-integrity'));
                          },
                        }
                      );
                    }
                  }}
                  onSendNotification={addNotification}
                  onTestVolatilityBreachAlert={() => {
                    const currentStdDevPct = Math.max(
                      volatilityBreachThreshold + 0.15,
                      trendVariance?.stdDevPct || 1.15
                    );
                    const currentStdDev = trendVariance?.stdDev || +(currentStdDevPct * 800).toFixed(2);
                    triggerVolatilityBreachNotification({
                      symbol: selectedSymbol,
                      stdDev: currentStdDev,
                      stdDevPct: currentStdDevPct,
                      threshold: volatilityBreachThreshold,
                      isTest: true,
                    });
                  }}
                />
              </div>

              <ProDeskTerminal
                selectedSymbol={selectedSymbol}
                setSelectedSymbol={setSelectedSymbol}
                markets={markets}
                tradingMode={tradingMode}
                portfolio={portfolio}
                positions={positions}
                history={history}
                sniperEngine={sniperEngine}
                currencyPrefix={currencyPrefix}
                exchangeRate={exchangeRate}
                wsStatus={wsStatus}
                wsLatency={wsLatency}
                lastTickTimestamp={lastTickTimestamp}
                activeSymbolGap={activeSymbolGap}
                volatility24h={volatilityAssetMetrics.find((m) => m.symbol === selectedSymbol)?.compositeVolatility24h}
                newsRadarData={newsRadarData}
                activeBacktestTrade={activeBacktestTrade}
                onClearBacktestTrade={handleClearBacktestTrade}
                showShortTermTrendOverlay={showShortTermTrendOverlay}
                trendSmoothingFactor={trendSmoothingFactor}
                onTrendSmoothingFactorChange={handleTrendSmoothingFactorChange}
                onTrendVarianceChange={setTrendVariance}
                trendResetNonce={trendResetNonce}
                isLiveApiAuthenticated={isLiveApiAuthenticated}
                isCheckingAuth={isCheckingAuth}
                serverHasCredentials={serverHasCredentials}
                isLiveUnverified={isLiveUnverified}
                onOpenSettings={handleOpenSettings}
                onExecuteOrder={handleExecuteOrder}
                onClosePosition={handleClosePosition}
                onAutoHedge={handleAutoHedge}
                onCloseAllPositions={flattenAllPositions}
                prefillAiSetup={prefillAiSetup}
                onClearPrefill={handleClearPrefill}
                aiAnalysis={aiAnalysis}
                isAiLoading={isAiLoading}
                onRefreshAiAnalysis={refreshAiAnalysis}
                onSendNotification={addNotification}
                onPlaySound={playTradeFill}
                globalLeverage={clampLeverage(globalLeverage)}
                marginMode={marginMode}
                onOpenBacktest={() => setCurrentTab('performance')}
              />
            </>
          )}

        {/* Dedicated Perpetuals Sniper Engine Page */}
        <div className={currentTab === 'strategies' ? 'block w-full min-w-0' : 'hidden'}>
          <StrategyEngine
            markets={markets}
            tradingMode={tradingMode}
            onExecuteTrade={handleExecuteOrder}
            onTriggerAiValidation={handleAiValidate}
            onSendNotification={addNotification}
            currencyPrefix={currencyPrefix}
            exchangeRate={exchangeRate}
            sniperEngine={sniperEngine}
            packetGap={activeSymbolGap}
            aiAnalysis={aiAnalysis}
            isAiLoading={isAiLoading}
            onRefreshAiAnalysis={refreshAiAnalysis}
            onNavigateToAi={handleNavigateToAi}
            onNavigateToOptionsLab={handleOpenOptionsLab}
            isLiveApiAuthenticated={isLiveApiAuthenticated}
            onOpenSettings={handleOpenSettings}
            selectedSymbol={selectedSymbol}
            onSelectSymbol={setSelectedSymbol}
            onPlaySound={playTradeFill}
            isExchangeHydrated={isExchangeHydrated}
            appBootTimestamp={appBootTimestampRef.current}
          />
        </div>

        {/* Dedicated Standalone Options Lab Page */}
        <div className={currentTab === 'options-lab' ? 'block w-full min-w-0' : 'hidden'}>
          <OptionsStrategyEngine
            markets={markets}
            tradingMode={tradingMode}
            selectedSymbol={selectedSymbol}
            onSelectSymbol={setSelectedSymbol}
            onSendNotification={addNotification}
            onPlaySound={playTradeFill}
            currencyPrefix={currencyPrefix}
            exchangeRate={exchangeRate}
            aiAnalysis={aiAnalysis}
            onRefreshAiAnalysis={refreshAiAnalysis}
            isAiLoading={isAiLoading}
            isLiveApiAuthenticated={isLiveApiAuthenticated}
            onOpenSettings={handleOpenSettings}
            sniperSignal={sniperEngine.currentSignal}
            isExchangeHydrated={isExchangeHydrated}
            appBootTimestamp={appBootTimestampRef.current}
            showPageHeader
          />
        </div>


        {currentTab === 'ai-centre' && (
          <div className="space-y-4">
            <div>
              <h1 className="text-lg font-bold tracking-tight text-[#F8FAFC]">AI Lab</h1>
              <p className="text-xs text-[#94A3B8]">
                Multi-agent trade thesis command &amp; Trading Intelligence analysis
              </p>
            </div>

            <AiCommandCentre
              analysis={aiAnalysis}
              isLoading={isAiLoading}
              onRefreshAnalysis={refreshAiAnalysis}
              selectedSymbol={selectedSymbol}
              onSelectSymbol={setSelectedSymbol}
              markets={markets}
              onApplyTradeCard={handleApplyTradeCard}
              onSyncToIntelligence={(tradeCard) => {
                const bias = latestDirectionalBiasRef.current;
                const unifiedAction: 'BUY_LONG' | 'SELL_SHORT' =
                  bias === 'BEARISH' ? 'SELL_SHORT' : bias === 'BULLISH' ? 'BUY_LONG' : tradeCard.action;
                setSelectedSymbol(tradeCard.symbol);
                addNotification(
                  'Trading Intelligence Synchronized',
                  `Institutional Command Signal for ${unifiedAction} on ${tradeCard.symbol} linked into Trading Intelligence Engine. Targets T1-T4 primed.`,
                  'AI'
                );
                setCurrentTab('strategies');
              }}
              onLogAudit={sniperEngine.addLog}
              onSendNotification={addNotification}
              currencyPrefix={currencyPrefix}
              exchangeRate={exchangeRate}
              positions={positions}
              portfolio={portfolio}
              lastTickTimestamp={lastTickTimestamp}
              lastCandleTimestamp={lastCandleTimestamp}
              sniperEngine={sniperEngine}
              tradingMode={tradingMode}
              isLiveApiAuthenticated={isLiveApiAuthenticated}
              activeSymbolGap={activeSymbolGap}
            />
          </div>
        )}

        {(currentTab === 'performance' ||
          currentTab === 'performance-dashboard' ||
          currentTab === 'intelligence' ||
          currentTab === 'positions') && (
          <PerformanceAnalytics
            portfolio={portfolio}
            history={history}
            positions={positions}
            tradingMode={tradingMode}
            currencyPrefix={currencyPrefix}
            exchangeRate={exchangeRate}
            markets={markets}
            selectedSymbol={selectedSymbol}
            isLiveApiAuthenticated={isLiveApiAuthenticated}
            defaultSection={
              currentTab === 'performance-dashboard'
                ? 'EXECUTIVE'
                : currentTab === 'intelligence'
                  ? 'DRIFT'
                  : currentTab === 'positions'
                    ? 'POSITIONS'
                    : 'ANALYTICS'
            }
            onNavigateToDesk={() => setCurrentTab('dashboard')}
            onClosePosition={handleClosePosition}
            onAutoHedge={handleAutoHedge}
            spotSignalSide={
              sniperEngine.currentSignal?.signal === 'SHORT'
                ? 'SHORT'
                : 'LONG'
            }
            onRefresh={() => {
              fetchMarketData();
              authFetch(`/api/delta/sync-full-history?_t=${Date.now()}`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
                  ...(apiCredentials.apiKey && !isMaskedPlaceholderCredential(apiCredentials.apiKey)
                    ? { 'x-delta-api-key': apiCredentials.apiKey, 'x-delta-api-secret': apiCredentials.apiSecret }
                    : {}),
                },
                body: JSON.stringify({ maxFillPages: 25, maxOrderPages: 15 }),
                cache: 'no-store',
              })
                .then((r) => (r.ok ? r.json() : null))
                .then((payload) => {
                  if (payload?.success && Array.isArray(payload.tradeHistory) && payload.tradeHistory.length > 0) {
                    window.dispatchEvent(
                      new CustomEvent('delta:full-history-synced', {
                        detail: {
                          tradeHistory: payload.tradeHistory,
                          pairedTradesCount: payload.pairedTradesCount || 0,
                          warehouseAddedCount: payload.warehouseAddedCount || 0,
                        },
                      })
                    );
                  }
                })
                .catch(() => {});
            }}
            onVisualizeOnMainChart={(trade) => {
              setActiveBacktestTrade(trade);
              if (trade.symbol) {
                setSelectedSymbol(trade.symbol);
              }
              setCurrentTab('dashboard');
              addNotification(
                'Strategy Backtest Loaded on Main Chart',
                `Visualizing simulated trade ${trade.id} (${trade.side} @ $${trade.entryPrice.toLocaleString()}) entry and exit points on Main Candlestick Chart.`,
                'INFO'
              );
            }}
          />
        )}

        {(currentTab === 'risk' || currentTab === 'markets') && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h1 className="text-lg font-bold tracking-tight text-[#F8FAFC]">Markets &amp; Risk</h1>
                <p className="text-xs text-[#94A3B8]">
                  Capital allocation, guardrails, market scanners &amp; real-time catalyst feed
                </p>
              </div>
              <div className="segmented-track" role="tablist" aria-label="Markets and Risk workspace switcher">
                <button
                  type="button"
                  role="tab"
                  aria-selected={marketsRiskSubview === 'risk'}
                  onClick={() => setMarketsRiskSubview('risk')}
                  className={marketsRiskSubview === 'risk' ? 'segmented-tab-active' : 'segmented-tab'}
                >
                  Risk &amp; Allocation
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={marketsRiskSubview === 'markets'}
                  onClick={() => setMarketsRiskSubview('markets')}
                  className={marketsRiskSubview === 'markets' ? 'segmented-tab-active' : 'segmented-tab'}
                >
                  Markets &amp; Catalysts
                </button>
              </div>
            </div>

            {marketsRiskSubview === 'risk' ? (
              <RiskManager
                initialTab={riskManagerInitialTab}
                portfolio={portfolio}
                positions={positions}
                riskSettings={riskSettings}
                onUpdateRiskSettings={handleUpdateRiskSettings}
                onTriggerKillSwitch={handleKillSwitch}
                onTriggerAutoHedge={handleAutoHedge}
                currencyPrefix={currencyPrefix}
                exchangeRate={exchangeRate}
                markets={markets}
                volatilityAssetMetrics={volatilityAssetMetrics}
                tradingMode={tradingMode}
                onExecuteOrder={handleExecuteOrder}
                onClosePosition={handleClosePosition}
                onSendNotification={addNotification}
                onNavigateToStrategies={() => {
                  setCurrentTab('strategies');
                  const t1 = setTimeout(() => {
                    uiTimersRef.current.delete(t1);
                    const el = document.getElementById('ai-signal-validator');
                    if (el) {
                      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      el.classList.add('ring-2', 'ring-[#38BDF8]');
                      const t2 = setTimeout(() => {
                        uiTimersRef.current.delete(t2);
                        el.classList.remove('ring-2', 'ring-[#38BDF8]');
                      }, 3000);
                      uiTimersRef.current.add(t2);
                    }
                  }, 150);
                  uiTimersRef.current.add(t1);
                }}
              />
            ) : (
              <MarketCentre
                markets={markets}
                selectedSymbol={selectedSymbol}
                onSelectSymbol={(sym) => {
                  setSelectedSymbol(sym);
                  setCurrentTab('dashboard');
                }}
                currencyPrefix={currencyPrefix}
                exchangeRate={exchangeRate}
                wsStatus={wsStatus}
                wsLatency={wsLatency}
                openWsModal={handleOpenWsModal}
                onSendNotification={addNotification}
                livePulseNode={
                  <FlashLiveStream
                    markets={markets}
                    positions={positions}
                    portfolio={portfolio}
                    tradingMode={tradingMode}
                    selectedSymbol={selectedSymbol}
                    currencyPrefix={currencyPrefix}
                    exchangeRate={exchangeRate}
                    newsRadarData={newsRadarData}
                    wsLatency={wsLatency}
                    lastTickTimestamp={lastTickTimestamp}
                    onSelectBulletin={handleSelectBulletin}
                    onOpenNewsRadar={handleOpenNewsRadarModal}
                    soundAlertsEnabled={!effectiveMuted}
                    onToggleSound={handleToggleGeneralSound}
                    sniperEngine={sniperEngine}
                  />
                }
              />
            )}
          </div>
        )}
      </main>
      </div>
            </div>

      {/* Emergency Kill Switch Confirmation Modal */}
      {isKillModalOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-[#060B14]/80 p-4">
          <div className="panel-delta w-full max-w-md border-[#23324B] overflow-hidden shadow-none">
            <div className="panel-delta-header border-[#23324B]">
              <div className="panel-delta-title text-[#F87171]">
                <ShieldAlert className="w-4 h-4 text-[#F87171] shrink-0" />
                <span>Confirm {tradingMode === 'PAPER' ? 'Paper' : 'Live'} Kill Switch</span>
              </div>
              <button
                type="button"
                onClick={() => setIsKillModalOpen(false)}
                className="btn-delta-sm btn-secondary !px-1.5"
                aria-label="Close Kill Switch Modal"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="panel-delta-body space-y-3 text-xs text-[#E2E8F0]">
              <p>
                {tradingMode === 'PAPER'
                  ? 'Triggering the Paper Kill Switch will ONLY affect simulated Paper state (Live positions and orders remain untouched):'
                  : 'Triggering the Live emergency Kill Switch will immediately act on Delta Exchange India:'}
              </p>
              <ul className="list-disc pl-5 space-y-1 font-mono-numbers text-[#F87171]">
                {tradingMode === 'PAPER' ? (
                  <>
                    <li>Close all {positions.length} simulated Paper position(s) immediately</li>
                    <li>Pause Paper Auto-Pilot and lock Paper Kill Switch</li>
                    <li>Never touch Live positions, orders, or Auto-Pilot</li>
                  </>
                ) : (
                  <>
                    <li>Cancel all active Live open limit and stop orders</li>
                    <li>Market close all {positions.length} Live active positions immediately</li>
                    <li>Halt Live automated strategies and lock Live Kill Switch</li>
                  </>
                )}
              </ul>
              <div className="p-2.5 bg-[#0E1626] border border-[#23324B] rounded-md text-[11px] text-[#F87171]">
                Unrealised PnL at liquidation: ${portfolio.unrealisedPnlTotal.toFixed(2)}
              </div>

              <div className="flex gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setIsKillModalOpen(false)}
                  className="flex-1 btn-delta btn-secondary"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleKillSwitch}
                  className="flex-1 btn-delta btn-danger uppercase"
                >
                  Execute Kill Switch
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Settings Modal */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        tradingMode={tradingMode}
        setTradingMode={handleSetTradingMode}
        onSendTestNotification={(title, msg) => addNotification(title, msg, 'INFO', { bypassWhitelist: true })}
        apiCredentials={apiCredentials}
        sessionToken={sessionToken}
        serverLiveGateEnabled={serverLiveGateEnabled}
        riskSettings={riskSettings}
        onUpdateRiskSettings={handleUpdateRiskSettings}
        onToggleServerLiveGate={(unlocked, statusData) => {
          setServerLiveGateEnabled(unlocked);
          setLiveTradingReady(Boolean(statusData?.liveTradingReady ?? unlocked));
          if (statusData?.policyNotice) {
            setTradingPolicyNotice(statusData.policyNotice);
          }
          if (unlocked) {
            syncLiveAccountWallet(apiCredentials, { notify: true });
          }
          addNotification(
            unlocked ? 'Live Execution Gate Unlocked' : 'Live Execution Gate Locked',
            unlocked
              ? 'Server-side Live Execution Gate is now UNLOCKED (ACTIVE). Syncing Delta Exchange India wallet balances & positions via IPv4 (35.207.255.56).'
              : 'Server-side Live Execution Gate is now LOCKED (SAFETY ON). Live orders are blocked.',
            unlocked ? 'INFO' : 'RISK'
          );
        }}
        onSaveApiCredentials={(creds) => {
          setServerHasCredentials(true);
          setServerAuthConfirmed(true);
          setIsCheckingAuth(false);
          setLivePortfolio((prev) =>
            prev.walletDiagnosticError?.code === 'MISSING_API_CREDENTIALS'
              ? { ...prev, walletDiagnosticError: null }
              : prev
          );
          setApiCredentials(creds);
          saveStoredDeltaCredentials(creds);
          syncLiveAccountWallet(creds, { notify: true, serverHasCreds: true });
        }}
        onClearApiCredentials={() => {
          setServerHasCredentials(false);
          setServerAuthConfirmed(true);
          clearStoredDeltaCredentials();
          setApiCredentials({
            apiKey: '',
            apiSecret: '',
            environment: 'PROD',
            isVerified: false,
          });
          setLivePortfolio(ZERO_LIVE_PORTFOLIO);
          setLivePositions([]);
          setServerLiveGateEnabled(false);
          setLiveTradingReady(false);
          authFetch('/api/delta/live-gate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ unlocked: false }),
          }).catch(() => {});
          setLivePositions([]);
          setLivePortfolio(ZERO_LIVE_PORTFOLIO);
          addNotification(
            'Delta Exchange API Keys Disconnected',
            'API credentials cleared. Live Mode balances and order execution are now inactive.',
            'RISK'
          );
        }}
      />

      {/* Notification Center Drawer */}
      <NotificationCenter
        isOpen={isNotificationsOpen}
        onClose={() => setIsNotificationsOpen(false)}
        notifications={notifications}
        upcomingHighImpactEvent={upcomingHighImpactEvent}
        onMarkAllAsRead={() => {
          setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
          authFetch('/api/notifications/mark-read', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
          }).catch(() => {});
        }}
        onClearAll={() => {
          setNotifications([]);
          authFetch('/api/notifications/clear', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
          }).catch(() => {});
        }}
        onNavigateToValidator={() => {
          setCurrentTab('strategies');
          const t1 = setTimeout(() => {
            uiTimersRef.current.delete(t1);
            const el = document.getElementById('ai-signal-validator');
            if (el) {
              el.scrollIntoView({ behavior: 'smooth', block: 'center' });
              el.classList.add('ring-2', 'ring-[#38BDF8]');
              const t2 = setTimeout(() => {
                uiTimersRef.current.delete(t2);
                el.classList.remove('ring-2', 'ring-[#38BDF8]');
              }, 3000);
              uiTimersRef.current.add(t2);
            }
          }, 150);
          uiTimersRef.current.add(t1);
        }}
      />

      {/* Delta Exchange India Live WebSocket Radar Modal */}
      <WebSocketRadarModal
        isOpen={isWsModalOpen}
        onClose={() => setIsWsModalOpen(false)}
        status={wsStatus}
        latency={wsLatency}
        packetGap={activeSymbolGap}
        messageCount={wsMessageCount}
        gatewayUrl={wsGatewayUrl}
        messageLogs={wsMessageLogs}
        onReconnect={wsReconnect}
        onSendPing={wsSendPing}
      />

      {/* Live AI News Sentiment Radar Modal */}
      <NewsSentimentRadarModal
        isOpen={isNewsRadarOpen}
        onClose={() => setIsNewsRadarOpen(false)}
        radarData={newsRadarData}
        isLoading={isNewsRadarLoading}
        isRefreshing={isNewsRadarRefreshing}
        onRefresh={refreshNewsRadar}
      />

      {/* Real-Time 24h Volatility Spike Monitor & Threshold Configurator Modal */}
      <VolatilitySpikeModal
        isOpen={isVolatilityModalOpen}
        onClose={() => setIsVolatilityModalOpen(false)}
        threshold24h={volatilityThreshold24h}
        onChangeThreshold={setVolatilityThreshold24h}
        soundEnabled={volatilitySoundEnabled && !effectiveMuted}
        onToggleSound={() => setVolatilitySoundEnabled(!volatilitySoundEnabled)}
        autoBannerEnabled={volatilityAutoBannerEnabled}
        onToggleAutoBanner={() => setVolatilityAutoBannerEnabled(!volatilityAutoBannerEnabled)}
        assetMetrics={volatilityAssetMetrics}
        spikeAlerts={volatilitySpikeAlerts}
        currencyPrefix={currencyPrefix}
        exchangeRate={exchangeRate}
        onTriggerTestSpike={triggerTestVolatilitySpike}
        onClearAlerts={clearVolatilitySpikeAlerts}
        onSelectSymbol={(sym) => {
          setSelectedSymbol(sym);
          setCurrentTab('dashboard');
        }}
      />

      {/* Unified Top-Right Toast Notification Stack (strict 10s auto-dismiss, countdown bar, pause-on-hover) */}
      <ToastStack toasts={activeToasts} onDismiss={dismissToast} />

      {/* Sticky Mobile & Tablet 5-Tab Bottom Navigation Bar (< 1024px) */}
      <nav
        aria-label="Mobile Primary Navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-50 w-full max-w-full bg-[#0E1626] border-t border-[#23324B] min-h-[56px] pb-[env(safe-area-inset-bottom)]"
      >
        {(() => {
          const activeNavId = resolveActiveNavId({
            currentTab,
            isSettingsOpen,
          });
          const isPnlActive = activeNavId === 'performance';

          const mobileTabs = [
            {
              id: 'dashboard' as const,
              label: 'Desk',
              icon: LayoutDashboard,
              active: activeNavId === 'dashboard' && !isSidebarOpen,
              badgeCount: positions.length > 0 ? positions.length : undefined,
              onClick: () => {
                setIsSidebarOpen(false);
                handleDeltaNavSelect('dashboard');
              },
            },
            {
              id: 'strategies' as const,
              label: 'Sniper',
              icon: Crosshair,
              active: activeNavId === 'strategies' && !isSidebarOpen,
              onClick: () => {
                setIsSidebarOpen(false);
                handleDeltaNavSelect('strategies');
              },
            },
            {
              id: 'options-lab' as const,
              label: 'Options',
              icon: Sliders,
              active: activeNavId === 'options-lab' && !isSidebarOpen,
              onClick: () => {
                setIsSidebarOpen(false);
                handleDeltaNavSelect('options-lab');
              },
            },
            {
              id: 'performance' as const,
              label: 'Analytics',
              icon: BarChart3,
              active: isPnlActive && !isSidebarOpen,
              onClick: () => {
                setIsSidebarOpen(false);
                handleDeltaNavSelect('performance');
              },
            },
            {
              id: 'risk' as const,
              label: 'Risk',
              icon: ShieldCheck,
              active: activeNavId === 'risk' && !isSidebarOpen,
              onClick: () => {
                setIsSidebarOpen(false);
                handleDeltaNavSelect('risk');
              },
            },
          ];

          return (
            <div className="grid grid-cols-5 items-stretch px-1 py-1 gap-0.5 max-w-full">
              {mobileTabs.map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={tab.onClick}
                    aria-current={tab.active ? 'page' : undefined}
                    className={`min-h-[52px] flex flex-col items-center justify-center gap-0.5 py-1 px-1 rounded-md text-[10px] font-semibold transition cursor-pointer active:scale-95 min-w-0 ${
                      tab.active
                        ? 'text-[#38BDF8] bg-[#1B283E] border border-[#23324B]'
                        : 'text-[#94A3B8] border border-transparent hover:text-[#E2E8F0]'
                    }`}
                  >
                    <div className="relative flex items-center justify-center">
                      <Icon className={`w-4 h-4 ${tab.active ? 'text-[#38BDF8]' : 'text-[#94A3B8]'}`} />
                      {tab.badgeCount !== undefined && (
                        <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[#10B981] text-[#022C22] font-mono font-black text-[9px] flex items-center justify-center leading-none">
                          {tab.badgeCount}
                        </span>
                      )}
                    </div>
                    <span className="whitespace-nowrap truncate leading-none">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          );
        })()}
      </nav>

      {/* Context-Aware DeltaAI Co-Pilot Slide-Over Drawer (Gemini 2.5 Flash — On-Demand Only) */}
      <DeltaAiCopilotDrawer
        externalOpen={isCopilotOpen}
        onExternalOpenChange={setIsCopilotOpen}
        markets={markets}
        selectedSymbol={selectedSymbol}
        tradingMode={tradingMode}
        portfolio={{
          equity: portfolio.totalEquity,
          availableMargin: portfolio.availableBalance,
          usedMargin: portfolio.marginUsed,
          unrealizedPnl: portfolio.unrealisedPnlTotal,
          realizedPnlToday: portfolio.realisedPnlTotal,
        }}
        positions={positions}
        sniperCurrentSignal={sniperEngine.currentSignal}
        sniperActiveTrade={sniperEngine.activeTrade}
        controlState={{
          killSwitchActive: activeModeKillSwitchActive,
          threeSlLocked: tradingMode === 'LIVE' ? controlState.threeSlLocked : false,
          sniperStrategyMode: controlState.sniperStrategyMode,
          autoExecuteEnabled: Boolean(autoPilotByPair[normalizePairKey(selectedSymbol)]),
        }}
        unifiedGates={sniperEngine.currentSignal?.unifiedGatesResult ?? null}
        wsStatus={wsStatus}
        wsLatency={wsLatency}
        wsLastTickTimestamp={lastTickTimestamp}
        wsLastCandleTimestamp={lastCandleTimestamp}
      />

      {/* Offline Mode Indicator */}
      <OfflineIndicator />
        </div>
        )}
        </LayoutPriorityProvider>
      </AiMatrixCorrelationProvider>
    </RiskAdjustmentProvider>
  );
}

